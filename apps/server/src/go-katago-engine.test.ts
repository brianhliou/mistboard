import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createGoState,
  type GoBotDecision,
  type GoKatagoNet,
  type GoMove,
  type GoState,
  goKatagoLevelSpec,
  goKatagoLooseSpec,
  parseGoMove,
  playGoMove,
  resumeGoPlay,
} from '@mistboard/game';
import type { GoSearchOptions } from './go-bot-search-worker.js';
import { readGoDeadStones } from './go-dead-stones.js';
import {
  GO_KATAGO_IMAGE_ENV,
  GO_KATAGO_TOP_THREADS_OVERRIDE,
  type GoBotSearch,
  GoKatagoProvider,
  GoKatagoSession,
  GoKatagoUnavailableError,
  type GtpSpawner,
  goKatagoPath,
  goKatagoProcessArgs,
  resolveGoKatagoConfig,
  searchGoBotMove,
  warmGoDeadRead,
  warmGoKatago,
} from './go-katago-engine.js';
import { goBotMoveBudget } from './server-go-bots.js';

const RULES_OK =
  '{"friendlyPassOk":true,"hasButton":false,"ko":"POSITIONAL","scoring":"AREA","suicide":false,"tax":"NONE","whiteHandicapBonus":"N"}';

type Behaviour = string | 'hang' | 'crash';

/** A GTP child that answers like KataGo 1.18 and logs every command. */
function fakeKatago(
  options: {
    rules?: string;
    /** Milliseconds before the rules reply, as a slow net load; per net when
     * a record. */
    startMs?: number | Partial<Record<GoKatagoNet, number>>;
    genmove?: (call: number) => Behaviour;
    refuse?: (command: string) => boolean;
  } = {},
) {
  const commands: string[] = [];
  let spawns = 0;
  let kills = 0;
  let genmoves = 0;
  const nets: string[] = [];
  const spawner: GtpSpawner = (net, handlers) => {
    spawns += 1;
    nets.push(net);
    let alive = true;
    // A real child's stdout keeps the event loop alive while a command is out
    // (refStream). Without a stand-in, Node 22 ends the file mid-'hang' because
    // the deadline timer is unref'd. Capped so a broken test cannot hold the run.
    let busy: NodeJS.Timeout | undefined;
    const setBusy = (active: boolean) => {
      clearTimeout(busy);
      busy = active && alive ? setTimeout(() => {}, 10_000) : undefined;
    };
    const emit = (text: string) =>
      setImmediate(() => {
        if (alive) handlers.onData(text);
      });
    const die = (reason: string) => {
      if (!alive) return;
      alive = false;
      setBusy(false);
      setImmediate(() => handlers.onExit(reason));
    };
    const answer = (command: string) => {
      if (command === 'kata-get-rules') {
        const reply = `= ${options.rules ?? RULES_OK}\n\n`;
        const startMs =
          typeof options.startMs === 'number' ? options.startMs : options.startMs?.[net];
        if (!startMs) return emit(reply);
        return void setTimeout(() => {
          if (alive) handlers.onData(reply);
        }, startMs);
      }
      if (command.startsWith('kata-genmove_analyze')) {
        genmoves += 1;
        const behaviour = options.genmove?.(genmoves) ?? 'E5';
        if (behaviour === 'hang') return;
        if (behaviour === 'crash') return die('exited 1');
        // KataGo's analyze reply: an info line, then the move. Split across
        // two chunks, as a pipe may.
        const info = `info move ${behaviour} visits 30 winrate 0.5 pv ${behaviour} rootInfo visits ${30 + genmoves} utility 0.1 winrate 0.625 currentPlayer B`;
        emit(`=\n${info.slice(0, 20)}`);
        return emit(`${info.slice(20)}\nplay ${behaviour}\n\n`);
      }
      if (options.refuse?.(command)) return emit('? illegal move\n\n');
      emit('= \n\n');
    };
    return {
      write(text) {
        for (const command of text.split('\n').filter(Boolean)) {
          if (!alive) return;
          commands.push(command);
          answer(command);
        }
      },
      kill() {
        if (alive) kills += 1;
        die('killed');
      },
      setActive: setBusy,
    };
  };
  return {
    spawner,
    commands,
    nets,
    get spawns() {
      return spawns;
    },
    get kills() {
      return kills;
    },
  };
}

function play(state: GoState, ...moves: string[]): GoState {
  let next = state;
  for (const text of moves) {
    if (next.phase === 'scoring') {
      const resumed = resumeGoPlay(next);
      assert.ok(resumed.ok);
      next = resumed.state;
    }
    const move = parseGoMove(text, 9) as GoMove;
    const played = playGoMove(next, move);
    assert.ok(played.ok, `${text} is legal`);
    next = played.state;
  }
  return next;
}

const empty = () => createGoState({ size: 9, komi: 7.5 });
/** Right after a pass no level plays a random move, so KataGo is always asked. */
const afterPass = (...moves: string[]) => play(empty(), ...moves, 'pass');
/** Two loose small-net specs (the retired levels the ladder still rebuilds),
 * for a process shared by specs that differ in every key. */
const looseSpec = (level: 4 | 6) => goKatagoLooseSpec(level === 4 ? 4 : 2.5);
/** A KataGo level that could not move: no TypeScript stand-in (2026-12-13). */
const failedClosed = (pattern: RegExp) => (error: unknown) =>
  error instanceof GoKatagoUnavailableError && pattern.test(error.message);
const spec = (level: 4 | 5 | 6 | 7 | 8) => {
  const found = goKatagoLevelSpec(level);
  assert.ok(found);
  return { ...found, randomMove: 0 };
};

const tsDecision: GoBotDecision = {
  move: { type: 'place', point: 0 },
  resign: true,
  info: { reason: 'search', playouts: 7, winRate: 0.1, pv: [], elapsedMs: 1 },
};

function fakeSearch() {
  const calls: { state: GoState; options: GoSearchOptions }[] = [];
  const search: GoBotSearch = async (state, options) => {
    calls.push({ state, options });
    return tsDecision;
  };
  return { search, calls };
}

const bothNets = (spawner: GtpSpawner) =>
  new GoKatagoProvider(new Set(['small', 'large']), spawner);

test('the session asserts the kernel rules once, then keeps the process warm', async () => {
  const fake = fakeKatago({ genmove: (call) => (call === 1 ? 'E5' : 'c3') });
  const session = new GoKatagoSession('small', fake.spawner);
  assert.deepEqual((await session.genmove(empty(), spec(6), 1_000)).move, {
    type: 'place',
    point: 40,
  });
  // Lower case is still a vertex: C3 is point 20.
  assert.deepEqual((await session.genmove(play(empty(), 'E5', 'D4'), spec(5), 1_000)).move, {
    type: 'place',
    point: 20,
  });
  assert.equal(fake.spawns, 1);
  assert.deepEqual(fake.commands.slice(0, 3), [
    'boardsize 9',
    'kata-set-rules chinese-ogs',
    'kata-get-rules',
  ]);
  assert.equal(fake.commands.filter((command) => command === 'kata-get-rules').length, 1);
  session.close();
});

test('rules that differ from the kernel fail closed, with no TypeScript move', async () => {
  const fake = fakeKatago({ rules: RULES_OK.replace('POSITIONAL', 'SIMPLE') });
  const session = new GoKatagoSession('small', fake.spawner);
  await assert.rejects(session.genmove(empty(), spec(6), 1_000), /rules differ.*ko="SIMPLE"/);
  assert.equal(fake.kills, 1);

  const ts = fakeSearch();
  await assert.rejects(
    searchGoBotMove(
      afterPass(),
      { level: 6, seed: 1, timeMs: 500 },
      { provider: bothNets(fakeKatago({ rules: 'not json' }).spawner), search: ts.search },
    ),
    failedClosed(/rules/),
  );
  assert.equal(ts.calls.length, 0);
});

test('a refused rules command also fails closed', async () => {
  const fake = fakeKatago({ refuse: (command) => command.startsWith('kata-set-rules') });
  const session = new GoKatagoSession('small', fake.spawner);
  await assert.rejects(session.genmove(empty(), spec(6), 1_000), /refused: illegal move/);
});

test('every move replays the canonical position from an empty board, passes and resumes included', async () => {
  const fake = fakeKatago({ genmove: () => 'C3' });
  const session = new GoKatagoSession('large', fake.spawner);
  // Two passes end play; a stone afterwards resumes it, as replayGoMoves does.
  const resumed = play(empty(), 'E5', 'pass', 'pass', 'D4');
  await session.genmove(resumed, spec(8), 1_000);
  const sync = fake.commands.slice(3, 9);
  assert.deepEqual(sync, [
    'clear_board',
    'komi 7.5',
    'play B E5',
    'play W pass',
    'play B pass',
    'play W D4',
  ]);
  assert.ok(fake.commands.includes('kata-genmove_analyze b rootInfo true maxmoves 1'));

  // A second game on the same warm process starts again from clear_board:
  // nothing left from the first game is trusted.
  fake.commands.length = 0;
  await session.genmove(play(empty(), 'G7'), spec(7), 1_000);
  assert.deepEqual(fake.commands.slice(0, 3), ['clear_board', 'komi 7.5', 'play B G7']);
  assert.ok(fake.commands.includes('kata-genmove_analyze w rootInfo true maxmoves 1'));
  session.close();
});

test('levels sharing a process set every search key before each genmove', async () => {
  const fake = fakeKatago();
  const session = new GoKatagoSession('small', fake.spawner);
  await session.genmove(empty(), looseSpec(4), 1_000);
  await session.genmove(play(empty(), 'A1'), looseSpec(6), 1_000);
  const params = fake.commands.filter((command) => command.startsWith('kata-set-param'));
  const keys = (from: number) => params.slice(from, from + 6).map((line) => line.split(' ')[1]);
  for (const from of [0, 6]) {
    assert.deepEqual(keys(from), [
      'maxVisits',
      'chosenMoveTemperature',
      'chosenMoveTemperatureEarly',
      'chosenMovePrune',
      'chosenMoveTemperatureOnlyBelowProb',
      'maxTime',
    ]);
  }
  assert.ok(
    params.includes(
      `kata-set-param chosenMoveTemperature ${looseSpec(6).params.chosenMoveTemperature}`,
    ),
  );
  assert.equal(params.filter((line) => line.includes('humanSL')).length, 0);
  session.close();
});

test("human levels share one process and none inherits the last move's profile or pass rule", async () => {
  const fake = fakeKatago({ genmove: () => 'G3' });
  const provider = new GoKatagoProvider(new Set(['small', 'large', 'human']), fake.spawner);
  const move = async (state: GoState, level: 4 | 5) => {
    fake.commands.length = 0;
    await searchGoBotMove(state, { level, seed: 0, timeMs: 1_000 }, { provider });
    return fake.commands.filter((command) => command.startsWith('kata-set-param humanSL'));
  };
  const human = (profile: string, prop: 0 | 1) => [
    `kata-set-param humanSLProfile ${profile}`,
    `kata-set-param humanSLChosenMoveProp ${prop}`,
    'kata-set-param humanSLChosenMoveIgnorePass true',
  ];
  const profile = (level: 4 | 5) => {
    const found = spec(level);
    assert.equal(found.net, 'human');
    return found.human.profile;
  };
  assert.deepEqual(await move(empty(), 5), human(profile(5), 1));
  // The opponent passed: this one move is the main net's.
  assert.deepEqual(await move(afterPass('E5'), 4), human(profile(4), 0));
  // The next move, another level, is the human policy's again.
  assert.deepEqual(await move(play(empty(), 'C3', 'D4'), 5), human(profile(5), 1));
  assert.deepEqual(fake.nets, ['human']);
  provider.close();
});

test('a server without the human net cannot play 4 and 5, and starts nothing for them', async () => {
  const fake = fakeKatago();
  const provider = new GoKatagoProvider(new Set(['small', 'large']), fake.spawner);
  const ts = fakeSearch();
  for (const level of [4, 5] as const) {
    assert.equal(provider.specFor(empty(), level), null);
    await assert.rejects(
      searchGoBotMove(empty(), { level, seed: 0, timeMs: 1_000 }, { provider, search: ts.search }),
      failedClosed(new RegExp(`no net for Go level ${level}`)),
    );
  }
  assert.equal(ts.calls.length, 0);
  assert.equal(fake.spawns, 0);
  provider.close();
});

test('the human process loads the human model beside the small net', () => {
  const config = {
    binary: '/k/katago',
    configFile: '/k/go.cfg',
    nets: { small: '/k/b6.gz', large: '/k/b10.gz', human: '/k/human.bin.gz' },
  };
  assert.deepEqual(goKatagoProcessArgs(config, 'human'), [
    'gtp',
    '-model',
    '/k/b6.gz',
    '-config',
    '/k/go.cfg',
    '-human-model',
    '/k/human.bin.gz',
  ]);
  assert.deepEqual(goKatagoProcessArgs(config, 'small'), [
    'gtp',
    '-model',
    '/k/b6.gz',
    '-config',
    '/k/go.cfg',
  ]);
  assert.throws(
    () => goKatagoProcessArgs({ ...config, nets: { small: '/k/b6.gz' } }, 'human'),
    /human net is not configured/,
  );
  // Level 8's 9x9 net searches on four threads; overrides join, not replace.
  const top = { ...config, nets: { ...config.nets, kata9x9: '/k/kata9x9.bin.gz' } };
  assert.deepEqual(goKatagoProcessArgs({ ...top, overrides: 'searchRandSeed=x' }, 'kata9x9'), [
    'gtp',
    '-model',
    '/k/kata9x9.bin.gz',
    '-config',
    '/k/go.cfg',
    '-override-config',
    `${GO_KATAGO_TOP_THREADS_OVERRIDE},searchRandSeed=x`,
  ]);
  assert.ok(!goKatagoProcessArgs(top, 'large').join(' ').includes('numSearchThreads'));
});

test('level 8 answers a pass inside its kill limit, at every clock', async () => {
  // KataGo can run four full searches before passing back (prod games of
  // 2027-01-01: 18 s at 30+20, past the 16 s kill).
  const clocks = [
    { initialMs: 3 * 60_000, incrementMs: 2_000 },
    { initialMs: 10 * 60_000, incrementMs: 5_000 },
    { initialMs: 30 * 60_000, incrementMs: 20_000 },
    { initialMs: null, incrementMs: 0 },
  ];
  for (const { initialMs, incrementMs } of clocks) {
    const clock = { initialMs, incrementMs, remainingMs: initialMs, correspondence: false };
    const budget = goBotMoveBudget(clock, { roomId: 'go_x', ply: 40, engineId: 'x', level: 8 });
    const fake = fakeKatago();
    const session = new GoKatagoSession('kata9x9', fake.spawner);
    const seconds = async (state: GoState) => {
      await session.genmove(state, spec(8), budget.limitMs, false, budget.searchMs);
      const line = fake.commands.filter((command) => command.includes(' maxTime ')).at(-1);
      return Number(line?.split(' ').at(-1));
    };
    const search = await seconds(play(empty(), 'A1'));
    const answer = await seconds(afterPass('A1'));
    session.close();
    assert.ok(search * 1000 > budget.searchMs * 0.7, 'an ordinary move keeps its full search');
    assert.ok(
      4 * answer * 1000 < budget.limitMs / 2,
      `${initialMs}: 4 x ${answer} s against ${budget.limitMs} ms`,
    );
  }
});

test('a move reports the visits KataGo searched and its win rate for the side to move', async () => {
  const fake = fakeKatago({ genmove: () => 'D4' });
  const session = new GoKatagoSession('kata9x9', fake.spawner);
  assert.deepEqual(await session.genmove(empty(), spec(8), 1_000), {
    move: { type: 'place', point: 30 },
    search: { visits: 31, winRate: 0.625 },
  });
  session.close();
  const provider = new GoKatagoProvider(new Set(['kata9x9']), fake.spawner);
  const decision = await provider.decide(empty(), spec(8), { level: 8, seed: 1, timeMs: 1_000 });
  assert.equal(decision.info.playouts, 32);
  assert.equal(decision.info.winRate, 0.625);
  provider.close();
});

test('a process slower to start than one move keeps starting and serves the next move', async () => {
  const fake = fakeKatago({ startMs: 300 });
  const session = new GoKatagoSession('human', fake.spawner);
  await assert.rejects(session.genmove(empty(), spec(4), 100), /still starting/);
  assert.equal(fake.kills, 0, 'the start is not killed with the move');
  assert.deepEqual((await session.genmove(empty(), spec(4), 1_000)).move, {
    type: 'place',
    point: 40,
  });
  assert.equal(fake.spawns, 1);
  session.close();
});

test("warming starts only the level's own process, and a failed start is not thrown", async () => {
  const fake = fakeKatago();
  const provider = new GoKatagoProvider(new Set(['small', 'large', 'human']), fake.spawner);
  await warmGoKatago(1, provider);
  assert.deepEqual(fake.nets, ['human'], 'level 1 starts only the human net');
  await warmGoKatago(4, provider);
  await warmGoKatago(5, provider);
  assert.deepEqual(fake.nets, ['human'], 'levels 1 to 5 share it');
  await searchGoBotMove(empty(), { level: 4, seed: 0, timeMs: 1_000 }, { provider });
  assert.equal(fake.spawns, 1, 'the first human move finds it running');
  provider.close();

  await warmGoKatago(4, null);
  const broken = fakeKatago({ rules: RULES_OK.replace('POSITIONAL', 'SIMPLE') });
  await warmGoKatago(4, new GoKatagoProvider(new Set(['small', 'human']), broken.spawner));
  const slow = fakeKatago({ startMs: 300 });
  const slowProvider = new GoKatagoProvider(new Set(['small', 'human']), slow.spawner);
  assert.equal(slowProvider.loadState(4), 'stopped');
  const warming = warmGoKatago(4, slowProvider);
  assert.equal(slowProvider.loadState(4), 'starting');
  assert.equal(await warming, true, 'a slow load is waited out');
  assert.equal(slowProvider.loadState(4), 'up');
  assert.equal(slowProvider.loadState(8), null, 'no net for the level');
  slowProvider.close();
});

/** A position two passes closed, as the dead-stone read gets it. */
const ended = () => play(empty(), 'E5', 'C3', 'pass', 'pass');
const deadReads = (fake: { commands: string[] }) =>
  fake.commands.filter((command) => command === 'final_status_list dead').length;

test('the dead-stone read runs on a warm small net when large is cold, inside the cap', async () => {
  // Large loads slower than the whole cap, as on prod (1.3 s against 1.5 s).
  const fake = fakeKatago({ startMs: { large: 400 } });
  const provider = bothNets(fake.spawner);
  // No level plays small (2026-12-13); it is up for an earlier read.
  await provider.session('small').warm();
  assert.deepEqual(fake.nets, ['small']);
  const started = Date.now();
  const dead = await readGoDeadStones(ended(), { provider, capMs: 200 });
  assert.deepEqual(dead, [], 'the read landed rather than falling back');
  assert.ok(Date.now() - started < 200);
  assert.deepEqual(fake.nets, ['small'], 'large was never started');
  assert.equal(deadReads(fake), 2);
  provider.close();
});

test('a warm large net still takes the read, and an idle small one beats a busy large one', async () => {
  const fake = fakeKatago({ genmove: (call) => (call === 2 ? 'hang' : 'E5') });
  const provider = bothNets(fake.spawner);
  await warmGoKatago(7, provider);
  await provider.session('small').warm();
  assert.equal(provider.deadReadNet(), 'large');
  assert.deepEqual(await readGoDeadStones(ended(), { provider, capMs: 200 }), []);
  assert.deepEqual(fake.nets, ['large', 'small'], 'nothing new started');

  await searchGoBotMove(afterPass(), { level: 7, seed: 0, timeMs: 1_000 }, { provider });
  // Another room's search holds large; the read goes to small, not behind it.
  const search = searchGoBotMove(afterPass(), { level: 7, seed: 0, timeMs: 300 }, { provider });
  assert.equal(provider.deadReadNet(), 'small');
  assert.deepEqual(await readGoDeadStones(ended(), { provider, capMs: 100 }), []);
  // The hung search fails closed; too little of its limit is left to retry.
  await assert.rejects(search, failedClosed(/timed out/));
  provider.close();
});

test('with both nets cold the read starts small only, and a first pass warms it ahead', async () => {
  const fake = fakeKatago({ startMs: { small: 50, large: 400 } });
  const provider = bothNets(fake.spawner);
  assert.equal(provider.deadReadNet(), 'small');
  assert.deepEqual(await readGoDeadStones(ended(), { provider, capMs: 200 }), []);
  assert.deepEqual(fake.nets, ['small'], 'the cheaper net, never large');
  provider.close();

  // The pre-warm at the human's pass: starts small, never waits on it, and
  // the read then finds it up or starting rather than starting a second one.
  const warmed = fakeKatago({ startMs: { small: 100 } });
  const ahead = bothNets(warmed.spawner);
  const started = Date.now();
  warmGoDeadRead(ahead);
  assert.ok(Date.now() - started < 50, 'the warm never blocks the caller');
  assert.equal(ahead.session('small').status(), 'starting');
  assert.deepEqual(await readGoDeadStones(ended(), { provider: ahead, capMs: 200 }), []);
  assert.deepEqual(warmed.nets, ['small']);
  // With a net already up the warm starts nothing.
  await warmGoKatago(7, ahead);
  warmGoDeadRead(ahead);
  assert.deepEqual(warmed.nets, ['small', 'large']);
  warmGoDeadRead(null);
  ahead.close();

  // A server with only large still reads on it.
  const largeOnly = new GoKatagoProvider(new Set(['large']), fakeKatago().spawner);
  assert.equal(largeOnly.deadReadNet(), 'large');
  assert.equal(new GoKatagoProvider(new Set(['human']), fakeKatago().spawner).deadReadNet(), null);
  largeOnly.close();
});

test('an idle process is stopped, and the next move starts it again', async () => {
  const fake = fakeKatago();
  const provider = new GoKatagoProvider(new Set(['small', 'human']), fake.spawner, 60);
  const move = () => searchGoBotMove(empty(), { level: 4, seed: 0, timeMs: 1_000 }, { provider });
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  // Moves closer together than the idle time keep it up.
  for (let i = 0; i < 4; i += 1) {
    await move();
    await pause(25);
  }
  assert.deepEqual([fake.spawns, fake.kills], [1, 0]);
  await pause(150);
  assert.equal(fake.kills, 1, 'stopped once idle');
  await warmGoKatago(4, provider);
  await move();
  assert.equal(fake.spawns, 2);
  provider.close();
});

test('a human level that fills its own eye is asked again of the main net', async () => {
  // Black to move with an eye at E5.
  const eye = play(empty(), 'D5', 'J9', 'F5', 'J8', 'E4', 'J7', 'E6', 'J6');
  const ask = async (level: 5 | 8, replies: string[]) => {
    const fake = fakeKatago({ genmove: (call) => replies[call - 1]! });
    const provider = new GoKatagoProvider(
      new Set(['small', 'large', 'human', 'kata9x9']),
      fake.spawner,
    );
    const decision = await searchGoBotMove(eye, { level, seed: 0, timeMs: 1_000 }, { provider });
    provider.close();
    const props = fake.commands.filter((line) => line.includes('humanSLChosenMoveProp'));
    return { move: decision.move, props: props.map((line) => line.split(' ').at(-1)) };
  };
  assert.deepEqual(await ask(5, ['E5', 'C3']), {
    move: { type: 'place', point: 20 },
    props: ['1', '0'],
  });
  // The main net wanting the point too settles it: no third question.
  assert.deepEqual(await ask(5, ['E5', 'E5']), {
    move: { type: 'place', point: 40 },
    props: ['1', '0'],
  });
  assert.deepEqual((await ask(5, ['C3'])).props, ['1']);
  // Levels 6 to 8 search, so their move stands.
  assert.deepEqual((await ask(8, ['E5'])).move, { type: 'place', point: 40 });
});

test('an illegal or unparsable reply fails the move without killing the warm process', async () => {
  // E5 is occupied after E5: the kernel says occupied.
  const fake = fakeKatago({ genmove: (call) => (call === 1 ? 'E5' : call === 2 ? 'Z9' : 'D4') });
  const session = new GoKatagoSession('small', fake.spawner);
  const occupied = play(empty(), 'E5');
  await assert.rejects(
    session.genmove(occupied, spec(5), 1_000),
    /illegal in the kernel: occupied/,
  );
  await assert.rejects(session.genmove(occupied, spec(5), 1_000), /unparsed vertex "Z9"/);
  assert.deepEqual((await session.genmove(occupied, spec(5), 1_000)).move, {
    type: 'place',
    point: 30,
  });
  assert.equal(fake.spawns, 1);

  const ts = fakeSearch();
  const provider = bothNets(fakeKatago({ genmove: () => 'E5' }).spawner);
  await assert.rejects(
    searchGoBotMove(
      afterPass('E5', 'D4'),
      { level: 6, seed: 0, timeMs: 500 },
      { provider, search: ts.search },
    ),
    failedClosed(/occupied/),
  );
  assert.equal(ts.calls.length, 0);
  provider.close();
});

test('a position KataGo refuses is never guessed past', async () => {
  const fake = fakeKatago({ refuse: (command) => command === 'play B E5' });
  const session = new GoKatagoSession('small', fake.spawner);
  await assert.rejects(session.genmove(play(empty(), 'E5'), spec(5), 1_000), /refused "play B E5"/);
  session.close();
});

test('a resign reply is a failed move, never a TypeScript one', async () => {
  const ts = fakeSearch();
  const provider = bothNets(fakeKatago({ genmove: () => 'resign' }).spawner);
  await assert.rejects(
    searchGoBotMove(
      afterPass(),
      { level: 7, seed: 0, timeMs: 500 },
      { provider, search: ts.search },
    ),
    failedClosed(/KataGo resigned/),
  );
  assert.equal(ts.calls.length, 0);
  provider.close();
});

test('a failed move is retried once on the warm process before failing closed', async () => {
  // The first genmove crashes the process; the retry respawns it and plays.
  const fake = fakeKatago({ genmove: (call) => (call === 1 ? 'crash' : 'D4') });
  const provider = bothNets(fake.spawner);
  const ts = fakeSearch();
  const decision = await searchGoBotMove(
    afterPass(),
    { level: 7, seed: 0, timeMs: 1_000 },
    { provider, search: ts.search },
  );
  assert.deepEqual(decision.move, { type: 'place', point: 30 });
  assert.equal(decision.info.reason, 'search');
  assert.equal(fake.spawns, 2);
  assert.equal(ts.calls.length, 0);
  provider.close();

  // Twice failed is closed, both errors named.
  const twice = fakeKatago({ genmove: () => 'crash' });
  const broken = bothNets(twice.spawner);
  await assert.rejects(
    searchGoBotMove(afterPass(), { level: 7, seed: 0, timeMs: 1_000 }, { provider: broken }),
    failedClosed(/exited 1; retry: .*exited 1/),
  );
  assert.equal(twice.spawns, 2);
  broken.close();
});

test('no retry when too little of the limit is left', async () => {
  const fake = fakeKatago({ genmove: (call) => (call === 1 ? 'hang' : 'D4') });
  const provider = bothNets(fake.spawner);
  // The hang eats the whole limit: one genmove, then fail closed.
  await assert.rejects(
    searchGoBotMove(afterPass(), { level: 7, seed: 0, timeMs: 200 }, { provider }),
    failedClosed(/timed out/),
  );
  assert.equal(fake.commands.filter((command) => command.startsWith('kata-genmove')).length, 1);
  provider.close();
});

test('a genmove past its deadline is killed and the next move respawns', async () => {
  const fake = fakeKatago({ genmove: (call) => (call === 1 ? 'hang' : 'D4') });
  const session = new GoKatagoSession('large', fake.spawner);
  const started = Date.now();
  await assert.rejects(session.genmove(empty(), spec(7), 150), /timed out/);
  assert.ok(Date.now() - started < 1_000);
  assert.equal(fake.kills, 1);
  assert.deepEqual((await session.genmove(empty(), spec(7), 1_000)).move, {
    type: 'place',
    point: 30,
  });
  assert.equal(fake.spawns, 2);
  session.close();
});

test('a request whose deadline passes while queued is dropped, not sent', async () => {
  const fake = fakeKatago({ genmove: (call) => (call === 1 ? 'hang' : 'D4') });
  const session = new GoKatagoSession('small', fake.spawner);
  const first = session.genmove(empty(), spec(6), 200);
  const second = session.genmove(empty(), spec(6), 50);
  await assert.rejects(first, /timed out/);
  await assert.rejects(second, /deadline passed in queue/);
  assert.equal(fake.commands.filter((command) => command.startsWith('kata-genmove')).length, 1);
  session.close();
});

test('a crashed process fails the move and restarts on the next one', async () => {
  const fake = fakeKatago({ genmove: (call) => (call === 1 ? 'crash' : 'D4') });
  const session = new GoKatagoSession('small', fake.spawner);
  await assert.rejects(session.genmove(empty(), spec(6), 1_000), /exited 1/);
  assert.deepEqual((await session.genmove(empty(), spec(6), 1_000)).move, {
    type: 'place',
    point: 30,
  });
  assert.equal(fake.spawns, 2);
  // The restarted process asserts the rules again.
  assert.equal(fake.commands.filter((command) => command === 'kata-get-rules').length, 2);
  session.close();
});

test('a reply that is not GTP kills the process', async () => {
  const session = new GoKatagoSession('small', (_net, handlers) => {
    return {
      write() {
        setImmediate(() => handlers.onData('garbage\n\n'));
      },
      kill() {},
      setActive() {},
    };
  });
  await assert.rejects(session.genmove(empty(), spec(6), 1_000), /garbled reply "garbage"/);
});

test('a spawn the transport refuses fails closed', async () => {
  const ts = fakeSearch();
  const provider = bothNets(() => {
    throw new Error('ENOENT');
  });
  await assert.rejects(
    searchGoBotMove(
      afterPass(),
      { level: 6, seed: 3, timeMs: 500 },
      { provider, search: ts.search },
    ),
    failedClosed(/ENOENT/),
  );
  assert.equal(ts.calls.length, 0);
});

test('a KataGo move is reported as a search with no resign', async () => {
  const provider = bothNets(fakeKatago({ genmove: () => 'pass' }).spawner);
  const ts = fakeSearch();
  const decision = await searchGoBotMove(
    afterPass('E5'),
    { level: 7, seed: 0, timeMs: 500 },
    { provider, search: ts.search },
  );
  assert.equal(ts.calls.length, 0);
  assert.deepEqual(decision.move, { type: 'pass' });
  assert.equal(decision.resign, false);
  assert.equal(decision.info.reason, 'search');
  // The visits KataGo reported searching, not the level's configured cap.
  assert.equal(decision.info.playouts, 31);
  assert.equal(decision.info.winRate, 0.625);
  provider.close();
});

test('a served level always asks the engine', async () => {
  const fake = fakeKatago();
  const provider = bothNets(fake.spawner);
  for (let seed = 0; seed < 40; seed += 1) {
    const decision = await searchGoBotMove(empty(), { level: 6, seed, timeMs: 500 }, { provider });
    assert.equal(decision.info.reason, 'search');
  }
  assert.equal(fake.commands.filter((command) => command.startsWith('kata-genmove')).length, 40);
  provider.close();
});

// No level in the table has a random share; the ladder script still rebuilds
// the retired random-move levels with one, to play them against the table.
test("a trial spec's random move is drawn without asking the engine", async () => {
  const fake = fakeKatago();
  const provider = bothNets(fake.spawner);
  const level4 = goKatagoLevelSpec(4);
  assert.ok(level4);
  const trial = { ...level4, randomMove: 0.5 };
  let random = 0;
  for (let seed = 0; seed < 40; seed += 1) {
    const decision = await provider.decide(empty(), trial, { level: 4, seed, timeMs: 500 });
    if (decision.info.reason === 'random-move') random += 1;
    assert.equal(decision.resign, false);
  }
  assert.ok(random > 0 && random < 40, `random moves ${random} of 40`);
  assert.equal(
    fake.commands.filter((command) => command.startsWith('kata-genmove')).length,
    40 - random,
  );
  provider.close();
});

test('only a set-up position stays TypeScript; a level with no net fails closed', async () => {
  const fake = fakeKatago();
  const provider = new GoKatagoProvider(new Set(['small']), fake.spawner);
  const ts = fakeSearch();
  for (const level of [1, 2, 3, 7, 8] as const) {
    await assert.rejects(
      searchGoBotMove(empty(), { level, seed: 0, timeMs: 500 }, { provider, search: ts.search }),
      failedClosed(/no net/),
    );
  }
  const handicap = { ...empty(), root: empty().root.replace(/^9/, '4B4') };
  assert.notEqual(handicap.root, empty().root);
  for (const level of [1, 6] as const) {
    await searchGoBotMove(
      handicap,
      { level, seed: 0, timeMs: 500 },
      { provider, search: ts.search },
    );
  }
  assert.equal(ts.calls.length, 2);
  assert.equal(fake.spawns, 0);
});

test('with no env set nothing spawns: every level fails closed, and a set-up start is the TypeScript search, unchanged', async () => {
  assert.equal(resolveGoKatagoConfig({}), null);
  assert.equal(resolveGoKatagoConfig({ MISTBOARD_KATAGO_NET_SMALL: '/n.gz' }), null);
  assert.equal(resolveGoKatagoConfig({ MISTBOARD_KATAGO_PATH: '/bin/katago' }), null);
  const ts = fakeSearch();
  for (const level of [1, 2, 3, 4, 5, 6, 7, 8] as const) {
    await assert.rejects(
      searchGoBotMove(
        play(empty(), 'E5'),
        { level, seed: 11, timeMs: 2_000 },
        { provider: null, search: ts.search },
      ),
      failedClosed(/no binary or nets/),
    );
  }
  assert.equal(ts.calls.length, 0);
  const handicap = { ...empty(), root: empty().root.replace(/^9/, '4B4') };
  const options = { level: 2 as const, seed: 11, timeMs: 2_000 };
  const decision = await searchGoBotMove(handicap, options, { provider: null, search: ts.search });
  // The very decision, resign included, from the very arguments.
  assert.equal(decision, tsDecision);
  assert.equal(ts.calls.at(-1)?.state, handicap);
  assert.equal(ts.calls.at(-1)?.options, options);
});

test('env paths resolve only when they exist', () => {
  const env = {
    MISTBOARD_KATAGO_PATH: '/k/katago',
    MISTBOARD_KATAGO_NET_SMALL: '/k/b6.gz',
    MISTBOARD_KATAGO_NET_LARGE: '/k/b10.gz',
  };
  assert.equal(
    resolveGoKatagoConfig(env, (path) => path !== '/k/b10.gz'),
    null,
  );
  const both = resolveGoKatagoConfig(env, () => true);
  assert.deepEqual(both?.nets, { small: '/k/b6.gz', large: '/k/b10.gz' });
  assert.match(both?.configFile ?? '', /katago-go-gtp\.cfg$/);
  assert.equal(both?.analysisNet, undefined);
  const small = resolveGoKatagoConfig({ ...env, MISTBOARD_KATAGO_NET_LARGE: ' ' }, () => true);
  assert.deepEqual(small?.nets, { small: '/k/b6.gz' });
});

test('with nothing set, the production image serves its own files, all or none', () => {
  const image = Object.values(GO_KATAGO_IMAGE_ENV) as string[];
  const config = resolveGoKatagoConfig({}, (path) => image.includes(path));
  assert.equal(config?.binary, '/app/bin/katago-go');
  assert.deepEqual(config?.nets, {
    small: '/app/bin/katago-go-small.txt.gz',
    large: '/app/bin/katago-go-large.txt.gz',
    human: '/app/bin/katago-go-human.bin.gz',
    kata9x9: '/app/bin/katago-go-analysis.bin.gz',
  });
  assert.equal(config?.analysisNet, '/app/bin/katago-go-analysis.bin.gz');
  assert.equal(
    goKatagoPath({}, (path) => image.includes(path)),
    '/app/bin/katago-go',
  );
  // Planted: any one file missing turns the engine off, and the probe names it.
  for (const gone of image) {
    const exists = (path: string) => image.includes(path) && path !== gone;
    assert.equal(resolveGoKatagoConfig({}, exists), null, gone);
    assert.throws(
      () => goKatagoPath({}, exists),
      (error: Error) => error.message.includes(gone),
    );
  }
});

test('the human net needs the small net and must exist when set', () => {
  const env = {
    MISTBOARD_KATAGO_PATH: '/k/katago',
    MISTBOARD_KATAGO_NET_SMALL: '/k/b6.gz',
    MISTBOARD_KATAGO_NET_HUMAN: '/k/human.bin.gz',
  };
  assert.deepEqual(resolveGoKatagoConfig(env, () => true)?.nets, {
    small: '/k/b6.gz',
    human: '/k/human.bin.gz',
  });
  assert.equal(
    resolveGoKatagoConfig(env, (path) => path !== '/k/human.bin.gz'),
    null,
  );
  // Without its main net the human model is left out, and 4 and 5 cannot be played.
  const largeOnly = resolveGoKatagoConfig(
    { ...env, MISTBOARD_KATAGO_NET_SMALL: '', MISTBOARD_KATAGO_NET_LARGE: '/k/b10.gz' },
    () => true,
  );
  assert.deepEqual(largeOnly?.nets, { large: '/k/b10.gz' });
});

test('the review net is optional, must exist when set, and is level 8 net', () => {
  const env = {
    MISTBOARD_KATAGO_PATH: '/k/katago',
    MISTBOARD_KATAGO_NET_LARGE: '/k/b10.gz',
    MISTBOARD_KATAGO_NET_ANALYSIS: '/k/kata9x9.bin.gz',
  };
  const all = resolveGoKatagoConfig(env, () => true);
  assert.equal(all?.analysisNet, '/k/kata9x9.bin.gz');
  assert.deepEqual(all?.nets, { large: '/k/b10.gz', kata9x9: '/k/kata9x9.bin.gz' });
  assert.equal(
    resolveGoKatagoConfig(env, (path) => path !== '/k/kata9x9.bin.gz'),
    null,
  );
  // A review net alone does not configure the bot.
  assert.equal(
    resolveGoKatagoConfig(
      { MISTBOARD_KATAGO_PATH: '/k/katago', MISTBOARD_KATAGO_NET_ANALYSIS: '/k/kata9x9.bin.gz' },
      () => true,
    ),
    null,
  );
});
