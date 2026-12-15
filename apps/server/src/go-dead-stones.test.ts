import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyGoRoomMove,
  canonicalGoRoomMove,
  createGoRoomState,
  type GoBotDecision,
  type GoColor,
  type GoRoomMove,
  type GoRoomState,
  type GoState,
  playGoMove,
  proposeGoDeadStones,
} from '@mistboard/game';
import { holdGoDeadRead, readGoDeadStones, takeGoDeadRead } from './go-dead-stones.js';
import { GoKatagoProvider, type GtpSpawner } from './go-katago-engine.js';
import { type GoEvent, goTenant } from './go-tenant.js';
import { goBotMoveForDecision, goBotScoringMove, goStampedProposal } from './server-go-bots.js';
import { createTenantRuntimeRoomFromEvents } from './variant-tenant/runtime.js';

const RULES_OK =
  '{"friendlyPassOk":true,"hasButton":false,"ko":"POSITIONAL","scoring":"AREA","suicide":false,"tax":"NONE","whiteHandicapBonus":"N"}';

const at = (x: number, y: number) => y * 9 + x;
const G7 = at(6, 6);

/** A GTP child answering `final_status_list dead` with `dead(call)`: vertex
 * text, 'hang' (never answers) or 'refuse'. Every command is logged. */
function fakeKatago(dead: (call: number) => string) {
  const commands: string[] = [];
  let reads = 0;
  const spawner: GtpSpawner = (_net, handlers) => {
    let alive = true;
    // A real child's stdout keeps the event loop alive while a command is out;
    // without this stand-in Node 22 ends the file during a 'hang'. Capped at 10s.
    let busy: NodeJS.Timeout | undefined;
    const setBusy = (active: boolean) => {
      clearTimeout(busy);
      busy = active && alive ? setTimeout(() => {}, 10_000) : undefined;
    };
    const emit = (text: string) =>
      setImmediate(() => {
        if (alive) handlers.onData(text);
      });
    return {
      write(text) {
        for (const command of text.split('\n').filter(Boolean)) {
          if (!alive) return;
          commands.push(command);
          if (command === 'kata-get-rules') emit(`= ${RULES_OK}\n\n`);
          else if (command === 'final_status_list dead') {
            reads += 1;
            const reply = dead(reads);
            if (reply === 'hang') continue;
            emit(reply === 'refuse' ? '? cannot score\n\n' : `= ${reply}\n\n`);
          } else emit('= \n\n');
        }
      },
      kill() {
        alive = false;
        setBusy(false);
        setImmediate(() => handlers.onExit('killed'));
      },
      setActive: setBusy,
    };
  };
  return {
    provider: new GoKatagoProvider(new Set(['small', 'large']), spawner),
    commands,
    get reads() {
      return reads;
    },
  };
}

const pass: GoBotDecision = {
  move: { type: 'pass' },
  resign: false,
  info: { reason: 'search', playouts: 1, winRate: 0.5, pv: [], elapsedMs: 1 },
};

/** A room and its event log, played through the tenant's own canonical move
 * (the live path) for the human and goBotMoveForDecision for the bot. */
class Table {
  state: GoRoomState;
  readonly events: GoEvent[] = [];
  constructor(
    readonly id: string,
    readonly bot: GoColor = 'white',
  ) {
    this.state = createGoRoomState(id);
  }
  log(move: GoRoomMove, color: GoColor) {
    this.state = applyGoRoomMove(this.state, move);
    this.events.push({ type: 'move-played', at: this.events.length, roomId: this.id, color, move });
    return move;
  }
  human(move: GoRoomMove) {
    const human = this.bot === 'white' ? 'black' : 'white';
    const canonical = goTenant.rules.canonicalMove?.(this.state, move, human);
    assert.ok(canonical, `refused ${JSON.stringify(move)}`);
    return this.log(canonical, human);
  }
  async botPass(provider: GoKatagoProvider | null, capMs?: number) {
    const move = await goBotMoveForDecision(this.state, this.bot, pass, { provider, capMs });
    assert.ok(move);
    return this.log(move, this.bot);
  }
  botPlace(point: number) {
    const move = canonicalGoRoomMove(this.state, { type: 'place', point }, this.bot);
    assert.ok(move);
    return this.log(move, this.bot);
  }
}

/** Black C3 and a lone white G7 the estimate keeps alive. */
function opened(id: string): Table {
  const table = new Table(id);
  table.human({ type: 'place', point: at(2, 2) });
  table.botPlace(G7);
  return table;
}

/** The position play ends in if both sides pass from here. */
function closed(state: GoRoomState): GoState {
  let go = state.go;
  while (go.phase === 'play') {
    const played = playGoMove(go, { type: 'pass' });
    assert.ok(played.ok);
    go = played.state;
  }
  return go;
}

/** One more human stone, so the bot is to move and may pass first. */
function botToMove(table: Table): Table {
  table.human({ type: 'place', point: at(8, 0) });
  return table;
}

function estimateAfterPasses(state: GoRoomState): number[] {
  return proposeGoDeadStones(state.id, closed(state));
}

test('the bot passing last stamps both reads agreed, from the position after both passes', async () => {
  const table = opened('go_dead_a');
  table.human({ type: 'pass' });
  const estimate = estimateAfterPasses(table.state);
  assert.ok(!estimate.includes(G7));
  // The two reads disagree on C3: only G7 is stamped.
  const fake = fakeKatago((call) => (call === 1 ? 'G7 C3' : 'g7'));
  const move = await table.botPass(fake.provider);
  assert.deepEqual(move, { type: 'pass', dead: [G7] });
  assert.equal(table.state.go.phase, 'scoring');
  // Synced without the final pass, read, then the final pass and read again.
  assert.deepEqual(fake.commands.slice(-6), [
    'play W G7',
    'play B pass',
    'kata-set-param maxTime 0.4',
    'final_status_list dead',
    'play W pass',
    'final_status_list dead',
  ]);
});

test('the bot passing first holds the read, and the human pass back stamps it without waiting', async () => {
  const table = botToMove(opened('go_dead_b'));
  const fake = fakeKatago(() => 'G7');
  const first = await table.botPass(fake.provider);
  assert.deepEqual(first, { type: 'pass' });
  assert.equal(fake.reads, 2, 'read before the bot pass went out');
  // The read was of the position after the human passes back.
  assert.equal(fake.commands.at(-2), 'play B pass');
  const ended = table.human({ type: 'pass' });
  assert.deepEqual(ended, { type: 'pass', dead: [G7] });
});

test('a held read is not stamped on any other position', async () => {
  const table = botToMove(opened('go_dead_b_other'));
  await table.botPass(fakeKatago(() => 'G7').provider);
  // The human plays on instead of passing back; later two passes end play
  // with no engine read: the old read must not leak into them.
  table.human({ type: 'place', point: at(4, 4) });
  table.botPlace(at(6, 2));
  table.human({ type: 'pass' });
  const estimate = estimateAfterPasses(table.state);
  assert.deepEqual(await table.botPass(null), { type: 'pass', dead: estimate });
  assert.ok(!estimate.includes(G7));
  // And a read held for one position is dropped, not used, by another.
  const other = botToMove(opened('go_dead_b_key'));
  other.log(canonicalGoRoomMove(other.state, { type: 'pass' }, 'white')!, 'white');
  const right = estimateAfterPasses(other.state);
  holdGoDeadRead(other.id, closed(table.state), [G7]);
  assert.deepEqual(other.human({ type: 'pass' }), { type: 'pass', dead: right });
  holdGoDeadRead(other.id, closed(table.state), [G7]);
  assert.equal(takeGoDeadRead(other.id, closed(other.state)), null);
  assert.equal(takeGoDeadRead(other.id, closed(table.state)), null, 'consumed by the miss');
});

test('every failed read falls back to the estimate and the bad read is never stamped', async () => {
  const cases: [string, (call: number) => string, number?][] = [
    ['garbage', () => 'G7 !!'],
    ['a point with no stone', () => 'G7 E5'],
    ['off the board', () => 'G7 Z9'],
    ['refused', (call) => (call === 1 ? 'G7' : 'refuse')],
    ['timeout', (call) => (call === 1 ? 'G7' : 'hang'), 60],
  ];
  for (const [name, reply, capMs] of cases) {
    for (const order of ['bot last', 'bot first'] as const) {
      const table = opened(`go_dead_fail_${name.replace(/\W/g, '')}_${order[4]}`);
      const fake = fakeKatago(reply);
      let ended: GoRoomMove;
      if (order === 'bot last') {
        table.human({ type: 'pass' });
        const estimate = estimateAfterPasses(table.state);
        ended = await table.botPass(fake.provider, capMs);
        assert.deepEqual(ended, { type: 'pass', dead: estimate }, `${name}, ${order}`);
      } else {
        botToMove(table);
        const estimate = estimateAfterPasses(table.state);
        await table.botPass(fake.provider, capMs);
        ended = table.human({ type: 'pass' });
        assert.deepEqual(ended, { type: 'pass', dead: estimate }, `${name}, ${order}`);
      }
      assert.ok(
        ended.type === 'pass' && !ended.dead?.includes(G7),
        `${name}, ${order}: G7 stamped`,
      );
    }
  }
});

test('no engine configured, or a game between two people, stamps the estimate', async () => {
  const table = opened('go_dead_none');
  table.human({ type: 'pass' });
  const estimate = estimateAfterPasses(table.state);
  assert.deepEqual(await table.botPass(null), { type: 'pass', dead: estimate });

  const people = new Table('go_dead_people');
  people.human({ type: 'place', point: at(2, 2) });
  people.state = applyGoRoomMove(people.state, { type: 'place', point: G7 });
  people.human({ type: 'pass' });
  const second = goTenant.rules.canonicalMove?.(people.state, { type: 'pass' }, 'white');
  assert.deepEqual(second, { type: 'pass', dead: estimateAfterPasses(people.state) });
  // An ineligible position, or one play has not ended in, is never sent.
  const fake = fakeKatago(() => 'G7');
  const ended = table.state.go;
  assert.equal(ended.phase, 'scoring');
  const odd = { ...ended, rules: { ...ended.rules, komi: 7.25 } };
  assert.equal(await readGoDeadStones(odd, { provider: fake.provider }), null);
  assert.equal(await readGoDeadStones(people.state.go, { provider: fake.provider }), null);
  assert.equal(fake.reads, 0);
  assert.deepEqual(await readGoDeadStones(ended, { provider: fake.provider }), [G7]);
});

test('after a resume the next end of play takes a fresh read', async () => {
  const table = opened('go_dead_resume');
  const fake = fakeKatago((call) => (call <= 2 ? 'G7' : 'C3'));
  table.human({ type: 'pass' });
  assert.deepEqual(await table.botPass(fake.provider), { type: 'pass', dead: [G7] });
  table.human({ type: 'resume' });
  table.human({ type: 'place', point: at(4, 4) });
  // Bot first this time: read held, human's pass stamps it.
  assert.deepEqual(await table.botPass(fake.provider), { type: 'pass' });
  assert.deepEqual(table.human({ type: 'pass' }), { type: 'pass', dead: [at(2, 2)] });
  assert.equal(fake.reads, 4);
  assert.deepEqual(goStampedProposal(table.events), [at(2, 2)]);
});

test('the bot accepts its own engine proposal, even one that counts its stone dead', async () => {
  const table = opened('go_dead_accept');
  table.human({ type: 'pass' });
  await table.botPass(fakeKatago(() => 'G7').provider);
  const proposal = goStampedProposal(table.events);
  assert.deepEqual(proposal, [G7]);
  assert.deepEqual(goBotScoringMove(table.state, 'white', proposal), {
    type: 'accept',
    by: 'white',
    dead: [G7],
  });
  // Planted: against the estimate instead it would resume a count it proposed.
  assert.deepEqual(goBotScoringMove(table.state, 'white'), { type: 'resume', by: 'white' });
  // Marking the human's stone dead as well only helps the bot: accept.
  const more = applyGoRoomMove(table.state, { type: 'toggle-dead', point: at(2, 2), by: 'black' });
  assert.deepEqual(goBotScoringMove(more, 'white', proposal), {
    type: 'accept',
    by: 'white',
    dead: more.scoring!.dead,
  });
});

test('a stored game replays to its logged engine proposal, never a fresh estimate', async () => {
  const table = opened('go_dead_replay');
  table.human({ type: 'pass' });
  await table.botPass(fakeKatago(() => 'G7').provider);
  assert.notDeepEqual(proposeGoDeadStones(table.state.id, table.state.go), [G7]);
  const events: GoEvent[] = JSON.parse(
    JSON.stringify([
      { type: 'room-created', at: 0, roomId: table.id, gameSpecId: goTenant.gameSpecId },
      { type: 'seat-assigned', at: 0, roomId: table.id, clientId: 'h', seat: 'black' },
      { type: 'seat-assigned', at: 0, roomId: table.id, clientId: 'go-bot-level-1', seat: 'white' },
      ...table.events,
    ]),
  );
  const hydrated = createTenantRuntimeRoomFromEvents(goTenant, events);
  assert.ok(hydrated.ok, hydrated.ok ? '' : hydrated.error);
  assert.deepEqual(hydrated.room.projection.state.scoring?.dead, [G7]);
});
