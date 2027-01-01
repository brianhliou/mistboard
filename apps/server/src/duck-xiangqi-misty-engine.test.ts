// Misty's Duck Xiangqi engine: when the level is offered, that it never plays
// without its net, and that every reply is checked by the rules kernel. The
// engine here is a scripted stand-in speaking the real one's UCI.
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { createInitialDuckXiangqiState, getDuckXiangqiLegalTurns } from '@mistboard/game';
import { botVsBotConfigFromEnv } from './bot-vs-bot-scheduler.js';
import {
  duckXiangqiEngineAvailable,
  duckXiangqiEngineVersion,
  duckXiangqiLiveEngineMove,
} from './duck-xiangqi-engines.js';
import { duckXiangqiEveAdapter } from './duck-xiangqi-eve-adapter.js';
import {
  DUCK_XIANGQI_FSF_ENGINE_VERSION,
  DUCK_XIANGQI_PLAYABLE_ENGINES,
} from './duck-xiangqi-fsf-engine.js';
import {
  MISTY_DUCK_ENGINE_VERSION,
  MISTY_DUCK_PLAYABLE_ENGINES,
  mistyDuckEngineAvailable,
  mistyDuckInit,
  mistyDuckLiveEngineMove,
  mistyDuckWarmSessionStats,
} from './duck-xiangqi-misty-engine.js';
import { duckXiangqiTenant } from './duck-xiangqi-tenant.js';
import { missingEngineBinaries } from './engine-boot-check.js';
import { legalTurnForUci, playDuckXiangqiEngineMoveIfReady } from './server-duck-xiangqi-engine.js';
import { clearTenantRuntimeTimers } from './variant-tenant/lifecycle.js';
import { appendTenantRuntimeEvent, createTenantRuntimeRoom } from './variant-tenant/runtime.js';

const LEVEL_8 = 'misty-duck-xiangqi-level-8';
const ENV = ['MISTBOARD_MISTY_DUCK_ENGINE_PATH', 'MISTBOARD_MISTY_DUCK_NET'] as const;

/** How the stand-in answers `setoption name Eval`. */
const NET_ANSWERS = {
  confirms: 'echo "info string Eval net:$net"',
  refuses: 'echo "info string bad Eval: cannot read $net"',
  silent: ':',
  'names another net': 'echo "info string Eval net:$net.old"',
};

function install(
  t: TestContext,
  answer: keyof typeof NET_ANSWERS = 'confirms',
  bestmove = 'b3e3,e3g8',
) {
  const dir = mkdtempSync(join(tmpdir(), 'misty-duck-'));
  const saved = ENV.map((name) => [name, process.env[name]] as const);
  t.after(() => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });
  const bin = join(dir, 'engine');
  const net = join(dir, 'net.dxnn');
  const log = join(dir, 'log');
  writeFileSync(net, 'fixture net');
  writeFileSync(
    bin,
    `#!/bin/sh
while read -r line; do
  echo "$line" >> '${log}'
  case "$line" in
    uci) echo 'id name misty-duck test'; echo 'option name Hash type spin default 128 min 1 max 4096'
      echo 'option name Eval type string default hce'; echo uciok ;;
    'setoption name Eval value net:'*) net=\${line#*net:}; ${NET_ANSWERS[answer]} ;;
    isready) echo readyok ;;
    go*) echo 'info depth 9 score cp 12 nodes 1500000 nps 2300000 time 650 pv ${bestmove}'; echo 'bestmove ${bestmove}' ;;
    quit) exit 0 ;;
  esac
done
`,
  );
  chmodSync(bin, 0o755);
  process.env.MISTBOARD_MISTY_DUCK_ENGINE_PATH = bin;
  process.env.MISTBOARD_MISTY_DUCK_NET = net;
  return { dir, bin, net, log };
}

test('Misty has one Duck Xiangqi level, 8, and it is not on the Fairy-Stockfish ladder', () => {
  assert.deepEqual(
    MISTY_DUCK_PLAYABLE_ENGINES.map(({ id, name, level }) => ({ id, name, level })),
    [{ id: LEVEL_8, name: 'Misty Level 8', level: 8 }],
  );
  assert.equal(duckXiangqiEngineVersion(LEVEL_8), MISTY_DUCK_ENGINE_VERSION);
  assert.equal(DUCK_XIANGQI_PLAYABLE_ENGINES.length, 8);
  assert.ok(DUCK_XIANGQI_PLAYABLE_ENGINES.every(({ id }) => id.startsWith('fairy-stockfish-')));
});

test('the level is offered only where its binary and net are both installed', (t) => {
  const { dir, bin, net } = install(t);
  assert.equal(mistyDuckEngineAvailable(LEVEL_8), true);
  assert.equal(mistyDuckEngineAvailable('misty-duck-xiangqi-level-7'), false);

  const empty = join(dir, 'empty.dxnn');
  writeFileSync(empty, '');
  // The engine reads the Eval value as one word, so a spaced path would not load.
  const spaced = join(dir, 'a net.dxnn');
  writeFileSync(spaced, 'fixture net');
  for (const badNet of [undefined, `${net}.missing`, dir, empty, spaced]) {
    if (badNet === undefined) delete process.env.MISTBOARD_MISTY_DUCK_NET;
    else process.env.MISTBOARD_MISTY_DUCK_NET = badNet;
    assert.equal(mistyDuckEngineAvailable(LEVEL_8), false, String(badNet));
  }
  process.env.MISTBOARD_MISTY_DUCK_NET = net;

  chmodSync(bin, 0o644);
  assert.equal(mistyDuckEngineAvailable(LEVEL_8), false, 'a binary that cannot run');
  process.env.MISTBOARD_MISTY_DUCK_ENGINE_PATH = join(dir, 'nowhere');
  assert.equal(mistyDuckEngineAvailable(LEVEL_8), false, 'a binary that is not there');
  // The ladder beside it does not depend on any of this.
  for (const { id } of DUCK_XIANGQI_PLAYABLE_ENGINES) {
    assert.equal(duckXiangqiEngineAvailable(id), true, id);
  }
});

test('bot-vs-bot plays the level on top of the ladder, where it is installed', (t) => {
  const { net } = install(t);
  const ladder = () =>
    botVsBotConfigFromEnv({ MISTBOARD_BOT_VS_BOT_VARIANTS: 'duck-xiangqi' }).plans[0]!.ladder;
  const fsf = DUCK_XIANGQI_PLAYABLE_ENGINES.map(({ id }) => id);
  assert.deepEqual(ladder(), [...fsf, LEVEL_8]);
  process.env.MISTBOARD_MISTY_DUCK_NET = `${net}.missing`;
  assert.deepEqual(ladder(), fsf);
});

test('a confirmed net plays, on the node budget and the time it was given, in one warm process', async (t) => {
  const { net, log } = install(t);
  const before = mistyDuckWarmSessionStats();
  const first = await mistyDuckLiveEngineMove(LEVEL_8, [], { movetimeMs: 900 });
  assert.equal(first.best, 'b3e3,e3g8');
  await mistyDuckLiveEngineMove(LEVEL_8, ['b3e3,e3g8', 'h10g8,g8a5']);
  const after = mistyDuckWarmSessionStats();
  assert.equal(after.spawned - before.spawned, 1);
  assert.equal(after.reused - before.reused, 1);

  const sent = readFileSync(log, 'utf8').trim().split('\n');
  assert.deepEqual(sent.slice(0, 5), mistyDuckInit(net).initCommands);
  assert.deepEqual(
    sent.filter((line) => /^(position|go)/.test(line)),
    [
      'position startpos',
      'go nodes 1500000 movetime 900',
      'position startpos moves b3e3,e3g8 h10g8,g8a5',
      'go nodes 1500000 movetime 4000',
    ],
  );
});

for (const answer of ['refuses', 'silent', 'names another net'] as const) {
  test(`an engine whose net answer is "${answer}" is never asked for a move`, async (t) => {
    const { log } = install(t, answer);
    await assert.rejects(
      duckXiangqiLiveEngineMove(LEVEL_8, [], { movetimeMs: 100 }),
      /did not confirm its setup: no "info string Eval net:/,
    );
    assert.doesNotMatch(readFileSync(log, 'utf8'), /^go/m);
  });
}

test('without its files a seated level refuses instead of playing something else', async (t) => {
  install(t);
  delete process.env.MISTBOARD_MISTY_DUCK_NET;
  await assert.rejects(duckXiangqiLiveEngineMove(LEVEL_8, []), /MISTBOARD_MISTY_DUCK_NET/);
});

test('the kernel referees its replies: a legal one resolves, an illegal one never plays', async (t) => {
  install(t);
  const legal = getDuckXiangqiLegalTurns(createInitialDuckXiangqiState('misty-duck'));
  const reply = await mistyDuckLiveEngineMove(LEVEL_8, [], { movetimeMs: 100 });
  assert.ok(legalTurnForUci(legal, reply.best!));

  // e1e5 is no general's move. The game must not contain it, whoever sent it.
  install(t, 'confirms', 'e1e5,e5e6');
  const illegal = await mistyDuckLiveEngineMove(LEVEL_8, [], { movetimeMs: 100 });
  assert.equal(illegal.best, 'e1e5,e5e6');
  assert.equal(legalTurnForUci(legal, illegal.best!), null);
});

/** The live loop with Misty on Red, through the default provider. */
async function playOpening(t: TestContext) {
  const saved = process.env.MISTBOARD_DUCK_XIANGQI_ENABLED;
  process.env.MISTBOARD_DUCK_XIANGQI_ENABLED = 'true';
  t.after(() => {
    if (saved === undefined) delete process.env.MISTBOARD_DUCK_XIANGQI_ENABLED;
    else process.env.MISTBOARD_DUCK_XIANGQI_ENABLED = saved;
  });
  const created = createTenantRuntimeRoom(duckXiangqiTenant, 'misty_duck', { now: Date.now() });
  assert.ok(created.ok);
  type Context = Parameters<typeof playDuckXiangqiEngineMoveIfReady>[0];
  type Room = Parameters<typeof playDuckXiangqiEngineMoveIfReady>[1];
  const room = created.room as Room;
  t.after(() => clearTenantRuntimeTimers(room));
  for (const [seat, clientId] of [
    ['red', LEVEL_8],
    ['black', 'human'],
  ] as const) {
    appendTenantRuntimeEvent(duckXiangqiTenant, room, {
      type: 'seat-assigned',
      roomId: room.id,
      at: Date.now(),
      seat,
      clientId,
    });
  }
  const appended: Array<Parameters<Context['appendEvent']>[1]> = [];
  await playDuckXiangqiEngineMoveIfReady(
    {
      appendEvent: async (_room, event) => {
        appended.push(event);
        return appendTenantRuntimeEvent(duckXiangqiTenant, room, event);
      },
      broadcastEventAppended: () => {},
    } as Context,
    room,
  );
  return { appended, decisions: JSON.stringify(room.pendingDebugArtifacts) };
}

test('in a room she plays a kernel-checked turn, recorded under her own engine version', async (t) => {
  install(t);
  const { appended, decisions } = await playOpening(t);
  assert.equal(appended.length, 1);
  const event = appended[0]!;
  assert.ok(event.type === 'move-played');
  assert.deepEqual(event.move, { from: 'b3', to: 'e3', duckTo: 'g8' });
  assert.ok(decisions.includes(MISTY_DUCK_ENGINE_VERSION));
  assert.ok(!decisions.includes(DUCK_XIANGQI_FSF_ENGINE_VERSION));
});

test('in a room an illegal reply is never played', async (t) => {
  install(t, 'confirms', 'e1e5,e5e6');
  const { appended } = await playOpening(t);
  assert.deepEqual(
    appended.map((event) => event.type),
    ['seat-resigned'],
  );
});

test('in a room an engine without its net aborts the game instead of playing it', async (t) => {
  install(t, 'refuses');
  const { appended } = await playOpening(t);
  assert.deepEqual(
    appended.map((event) => event.type),
    ['game-aborted'],
  );
});

test('it is rateable: the EvE adapter seats it through the same provider', async (t) => {
  install(t);
  assert.equal(duckXiangqiEveAdapter.tierFor(LEVEL_8)?.id, LEVEL_8);
  assert.equal(
    (
      await duckXiangqiEveAdapter.search(
        LEVEL_8,
        [],
        { movetimeMs: 100 },
        { events: [], color: 'red' },
      )
    ).best,
    'b3e3,e3g8',
  );
});

test('the boot check names a half-installed level, and ignores one never set up', (t) => {
  const { net } = install(t);
  const saved = process.env.MISTBOARD_DUCK_XIANGQI_ENABLED;
  process.env.MISTBOARD_DUCK_XIANGQI_ENABLED = 'true';
  t.after(() => {
    if (saved === undefined) delete process.env.MISTBOARD_DUCK_XIANGQI_ENABLED;
    else process.env.MISTBOARD_DUCK_XIANGQI_ENABLED = saved;
  });
  const reported = () =>
    missingEngineBinaries().some(({ binary }) => binary === 'duck-xiangqi-engine');
  assert.equal(reported(), false, 'installed');
  process.env.MISTBOARD_MISTY_DUCK_NET = `${net}.missing`;
  assert.equal(reported(), true, 'configured, net missing');
  for (const name of ENV) delete process.env[name];
  assert.equal(reported(), false, 'never configured');
});
