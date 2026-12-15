import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHINESE_CHECKERS_DEFAULT_RULES,
  createFFQBanqiSetup,
  createInitialJungleState,
  createThreeKingdomsBanqiSetup,
  formatChineseCheckersMove,
  GAME_SPECS,
  getJungleLegalMoves,
  jieqiHomeSquares,
  jungleMoveToEngineUci,
  ratingPoolForSpec,
  STANDARD_BANQI_DEAL,
  STANDARD_JIEQI_DEAL,
  STANDARD_JUNGLE_FLIP_DEAL,
} from '@mistboard/game';
import {
  FAIR_PLAY_TIMING_EXCLUDED,
  FAIR_PLAY_UNCHECKED_GAMES,
  fairPlayMovesFromEvents,
  fairPlayTimingMovesFromEvents,
} from './fair-play-game-inputs.js';
import { fairPlayPositiveColor, summarizeFairPlayAccount } from './fair-play-summary.js';

const roomId = 'fp_game';
function events(variant: string, move: unknown, setup?: unknown, color = 'red') {
  const second = color !== 'red' ? 'white' : variant === 'chinese-checkers' ? 'blue' : 'black';
  return [
    { type: 'room-created', roomId, at: 1, gameSpecId: variant, ...(setup ? { setup } : {}) },
    { type: 'move-played', roomId, at: 2, color, move },
    { type: 'seat-resigned', roomId, at: 3, color: second },
  ];
}

type Case = { variant: string; move: unknown; uci: string; setup?: unknown; color?: string };

function firstMoveCases(): Case[] {
  const jungleMove = getJungleLegalMoves(createInitialJungleState(roomId))[0]!;
  const ccMove = { from: 8, to: 12 };
  return [
    { variant: 'xiangqi', move: { from: 'h3', to: 'e3' }, uci: 'h2e2' },
    { variant: 'jieqi', move: { from: 'b3', to: 'b10' }, setup: STANDARD_JIEQI_DEAL, uci: 'b2b9' },
    { variant: 'banqi', move: { from: 'a1', to: 'a1' }, setup: STANDARD_BANQI_DEAL, uci: 'a0a0' },
    {
      variant: 'jungle-flip',
      move: { from: 'a1', to: 'a1' },
      setup: STANDARD_JUNGLE_FLIP_DEAL,
      uci: 'a0a0',
    },
    { variant: 'jungle', move: jungleMove, uci: jungleMoveToEngineUci(jungleMove) },
    { variant: 'fortress-xiangqi', move: { from: 'a2', to: 'a3' }, uci: 'a2a3' },
    { variant: 'atomic-xiangqi', move: { from: 'h3', to: 'e3' }, uci: 'h3e3' },
    {
      variant: 'three-kingdoms-banqi',
      move: { from: 'a1', to: 'a1' },
      setup: createThreeKingdomsBanqiSetup(() => 0.42),
      uci: 'a1a1',
    },
    { variant: 'gomoku', move: { to: 'a1' }, color: 'black', uci: 'a1' },
    { variant: 'go', move: { type: 'place', point: 40 }, color: 'black', uci: 'E5' },
    {
      variant: 'chinese-checkers',
      move: ccMove,
      uci: formatChineseCheckersMove(ccMove, CHINESE_CHECKERS_DEFAULT_RULES),
    },
    { variant: 'crazyhouse-xiangqi', move: { from: 'h3', to: 'e3' }, uci: 'h3e3' },
    { variant: 'duck-xiangqi', move: { from: 'h3', to: 'e3', duckTo: 'e6' }, uci: 'h3e3@e6' },
  ];
}

test('finished variant replays use each stored engine dialect and the kernel legal set', () => {
  for (const c of firstMoveCases()) {
    const moves = fairPlayMovesFromEvents(
      c.variant,
      events(c.variant, c.move, c.setup, c.color),
      roomId,
    );
    assert.ok(moves, c.variant);
    assert.equal(moves.length, 1, c.variant);
    assert.equal(moves[0]!.uci, c.uci, c.variant);
    assert.ok(moves[0]!.legalMoves.includes(c.uci), c.variant);
    assert.ok(moves[0]!.legalMoves.length > 1, c.variant);
  }
});

test('every rated game has a case here or a stated reason it cannot be checked', () => {
  const cased = new Set([...firstMoveCases().map((c) => c.variant), 'dark-chess']);
  const rated = GAME_SPECS.filter((spec) => ratingPoolForSpec(spec.id) !== null).map((s) => s.id);
  assert.ok(rated.includes('go') && rated.includes('chinese-checkers'));
  for (const id of rated) {
    const reason = FAIR_PLAY_UNCHECKED_GAMES[id];
    assert.equal(cased.has(id), reason === undefined, `${id}: one of a case or a reason`);
  }
});

test('a positive stored score favours the seat that moves first', () => {
  for (const c of firstMoveCases()) {
    assert.equal(fairPlayPositiveColor(c.variant), c.color ?? 'red', c.variant);
  }
  assert.equal(fairPlayPositiveColor('dark-chess'), 'white');
});

test('Go counts stones and passes only, so marking dead stones never shifts a later move', () => {
  const at = 1;
  const move = (color: string, played: unknown) => ({
    type: 'move-played',
    roomId,
    at,
    color,
    move: played,
  });
  const log = [
    { type: 'room-created', roomId, at, gameSpecId: 'go' },
    move('black', { type: 'place', point: 40 }),
    move('white', { type: 'place', point: 20 }),
    move('black', { type: 'pass' }),
    move('white', { type: 'pass', dead: [] }),
    move('white', { type: 'toggle-dead', point: 20, by: 'white' }),
    move('black', { type: 'resume', by: 'black' }),
    move('black', { type: 'place', point: 41 }),
    { type: 'seat-resigned', roomId, at, color: 'white' },
  ];
  const moves = fairPlayMovesFromEvents('go', log, roomId);
  assert.deepEqual(
    moves?.map((m) => [m.color, m.uci]),
    [
      ['black', 'E5'],
      ['white', 'C3'],
      ['black', 'pass'],
      ['white', 'pass'],
      ['black', 'F5'],
    ],
  );
  assert.ok(moves!.every((m) => m.legalMoves.includes('pass')));
});

test('a move’s time is what its clock lost, with the first moves and a pause left out', () => {
  const clock = (active: string | null, since: number | null, red = 300_000, black = 300_000) => ({
    activeColor: active,
    incrementMs: 2000,
    initialMs: 300_000,
    remainingMs: { red, black },
    runningSince: since,
  });
  const move = (at: number, color: string, from: string, to: string) => ({
    type: 'move-played',
    roomId,
    at,
    color,
    move: { from, to },
  });
  const log = [
    { type: 'room-created', roomId, at: 0, gameSpecId: 'xiangqi' },
    { type: 'clock-started', roomId, at: 0, clock: clock(null, null) },
    move(60_000, 'red', 'a1', 'a2'),
    move(90_000, 'black', 'a10', 'a9'),
    move(97_000, 'red', 'h3', 'h10'),
    // Black thinks 3s, the server restarts for an hour, then 4s more.
    {
      type: 'clock-paused',
      roomId,
      at: 100_000,
      reason: 'shutdown',
      activeColor: 'black',
      clock: clock(null, null, 297_000, 299_000),
    },
    {
      type: 'clock-resumed',
      roomId,
      at: 3_700_000,
      reason: 'players-returned',
      clock: clock('black', 3_700_000, 297_000, 299_000),
    },
    move(3_704_000, 'black', 'i10', 'h10'),
    { type: 'seat-resigned', roomId, at: 3_705_000, color: 'red' },
  ];
  const moves = fairPlayMovesFromEvents('xiangqi', log, roomId);
  assert.deepEqual(
    moves?.map((m) => [m.uci, m.spentMs, m.takesLastMoved]),
    [
      ['a0a1', null, false],
      ['a9a8', null, false],
      ['h2h9', 7000, false],
      ['i9h9', 7000, true],
    ],
  );
});

test('the turn after Go’s scoring phase has no time, and the next one does', () => {
  const move = (at: number, color: string, played: unknown) => ({
    type: 'move-played',
    roomId,
    at: at * 1000,
    color,
    move: played,
  });
  const log = [
    { type: 'room-created', roomId, at: 0, gameSpecId: 'go' },
    {
      type: 'clock-started',
      roomId,
      at: 0,
      clock: {
        activeColor: null,
        incrementMs: 0,
        initialMs: 300_000,
        remainingMs: { black: 300_000, white: 300_000 },
        runningSince: null,
      },
    },
    move(1, 'black', { type: 'place', point: 40 }),
    move(2, 'white', { type: 'place', point: 20 }),
    move(5, 'black', { type: 'pass' }),
    move(9, 'white', { type: 'pass', dead: [] }),
    move(39, 'black', { type: 'resume', by: 'black' }),
    move(44, 'black', { type: 'place', point: 41 }),
    move(50, 'white', { type: 'place', point: 21 }),
    { type: 'seat-resigned', roomId, at: 51_000, color: 'white' },
  ];
  assert.deepEqual(
    fairPlayMovesFromEvents('go', log, roomId)?.map((m) => m.spentMs),
    [null, null, 3000, 4000, null, 6000],
  );
});

test('legacy and tenant fog logs use the same White/Black move dialect', () => {
  for (const created of [{ variant: 'dark-chess' }, { gameSpecId: 'dark-chess' }]) {
    const log = [
      { type: 'room-created', roomId, at: 1, ...created },
      { type: 'move-played', roomId, at: 2, color: 'white', move: { from: 'e2', to: 'e4' } },
      { type: 'seat-resigned', roomId, at: 3, color: 'black' },
    ];
    const moves = fairPlayMovesFromEvents('dark-chess', log, roomId);
    assert.ok(moves);
    assert.equal(moves[0]!.uci, 'e2e4');
    assert.equal(moves[0]!.color, 'white');
  }
});

test('live, invalid, missing-deal, wrong-variant and unsupported logs cannot become samples', () => {
  const log = events('xiangqi', { from: 'h3', to: 'e3' });
  assert.equal(fairPlayMovesFromEvents('xiangqi', log.slice(0, -1), roomId), null);
  assert.equal(
    fairPlayMovesFromEvents('xiangqi', events('xiangqi', { from: 'e1', to: 'e10' }), roomId),
    null,
  );
  assert.equal(
    fairPlayMovesFromEvents('banqi', events('banqi', { from: 'a1', to: 'a1' }), roomId),
    null,
  );
  assert.equal(fairPlayMovesFromEvents('jungle', log, roomId), null);
  assert.equal(fairPlayMovesFromEvents('dark-xiangqi', [], roomId), null);
  assert.throws(() => fairPlayMovesFromEvents('unknown', log, roomId), /unknown game spec/);
});

test('Jieqi dark-captured and never-revealed identities cannot affect the entire summary payload', () => {
  const black = [...STANDARD_JIEQI_DEAL.black];
  const home = jieqiHomeSquares('black');
  const a = home.indexOf('b10');
  const b = home.indexOf('c10');
  [black[a], black[b]] = [black[b]!, black[a]!];
  const payloads = [STANDARD_JIEQI_DEAL, { red: [...STANDARD_JIEQI_DEAL.red], black }].map(
    (setup) => {
      const log = [
        { type: 'room-created', roomId, at: 1, gameSpecId: 'jieqi', setup },
        { type: 'move-played', roomId, at: 2, color: 'red', move: { from: 'b3', to: 'b10' } },
        { type: 'move-played', roomId, at: 3, color: 'black', move: { from: 'a10', to: 'b10' } },
        { type: 'seat-resigned', roomId, at: 4, color: 'red' },
      ];
      const before = JSON.stringify(log);
      const moves = fairPlayMovesFromEvents('jieqi', log, roomId);
      assert.ok(moves);
      assert.equal(JSON.stringify(log), before);
      return JSON.stringify(
        summarizeFairPlayAccount('user', [
          {
            roomId,
            variant: 'jieqi',
            timeClass: 'blitz',
            rating: 1500,
            playerColor: 'red',
            endedAt: new Date(4).toISOString(),
            engineId: 'fixture-analysis@1',
            depth: 16,
            moves,
            analysis: [0, 1, 2].map((ply) => ({ ply, cp: 0, mate: null, best: null })),
          },
        ]),
      );
    },
  );
  assert.equal(payloads[0], payloads[1]);
  assert.doesNotMatch(
    payloads[0]!,
    /"(?:deal|setup|board|moves|legalMoves|pv|best)":|horse|elephant/,
  );
});

test('the timing screen replays Fog xiangqi and FFQ banqi, and the engine check still does not', () => {
  const deal = createFFQBanqiSetup(() => 0.37);
  const cases = [
    {
      variant: 'dark-xiangqi',
      log: events('dark-xiangqi', { from: 'h3', to: 'e3' }),
      code: 'h3e3',
    },
    { variant: 'ffq-banqi', log: events('ffq-banqi', { from: 5, to: 5 }, deal), code: '5-5' },
  ];
  for (const c of cases) {
    const moves = fairPlayTimingMovesFromEvents(c.variant, c.log, roomId);
    assert.ok(moves, c.variant);
    assert.equal(moves.length, 1, c.variant);
    assert.equal(moves[0]!.uci, c.code, c.variant);
    assert.ok(moves[0]!.legalMoves.includes(c.code), c.variant);
    assert.ok(moves[0]!.legalMoves.length > 1, c.variant);
    // No stored analysis in this dialect: the engine check keeps saying no.
    assert.equal(fairPlayMovesFromEvents(c.variant, c.log, roomId), null, c.variant);
  }
  // Without its stored deal an FFQ log never replays on a stand-in deal.
  assert.equal(
    fairPlayTimingMovesFromEvents('ffq-banqi', events('ffq-banqi', { from: 5, to: 5 }), roomId),
    null,
  );
  // An illegal move or an unfinished log is still no sample.
  assert.equal(
    fairPlayTimingMovesFromEvents(
      'dark-xiangqi',
      events('dark-xiangqi', { from: 'e1', to: 'e10' }),
      roomId,
    ),
    null,
  );
  assert.equal(
    fairPlayTimingMovesFromEvents(
      'dark-xiangqi',
      events('dark-xiangqi', { from: 'h3', to: 'e3' }).slice(0, -1),
      roomId,
    ),
    null,
  );
  // Every other variant reads the same moves for timing as for the engine check.
  const xq = events('xiangqi', { from: 'h3', to: 'e3' });
  assert.deepEqual(
    fairPlayTimingMovesFromEvents('xiangqi', xq, roomId),
    fairPlayMovesFromEvents('xiangqi', xq, roomId),
  );
});

test('Xiangqi Mahjong is left out of the timing screen with a stated reason', () => {
  assert.match(FAIR_PLAY_TIMING_EXCLUDED['xiangqi-mahjong'] ?? '', /draws, discards and claim/);
  assert.equal(fairPlayTimingMovesFromEvents('xiangqi-mahjong', [{}, {}], roomId), null);
});
