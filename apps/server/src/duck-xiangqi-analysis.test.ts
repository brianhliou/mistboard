// The analysis of a finished Duck Xiangqi game: which engine makes it, that one
// engine's stored analysis is never served as the other's, whose side the scores
// are on, and that Misty's net has to load. Both engines here are scripted
// stand-ins speaking the real ones' UCI.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import {
  applyDuckXiangqiTurn,
  createInitialDuckXiangqiState,
  type DuckXiangqiGameState,
  type DuckXiangqiTurn,
  getDuckXiangqiLegalTurns,
} from '@mistboard/game';
import {
  analyzeDuckXiangqiPostgame,
  type DuckXiangqiAnalysisCache,
  resolveDuckXiangqiAnalysis,
} from './duck-xiangqi-analysis.js';
import { duckXiangqiAnalysisKeyInUse } from './duck-xiangqi-engines.js';
import {
  MISTY_DUCK_ANALYSIS_ENGINE_ID,
  MISTY_DUCK_ANALYSIS_NODES,
} from './duck-xiangqi-misty-engine.js';
import type { SweepPlyEval } from './game-analysis-sweep.js';

const MISTY_BIN = 'MISTBOARD_MISTY_DUCK_ENGINE_PATH';
const MISTY_NET = 'MISTBOARD_MISTY_DUCK_NET';
const FAIRY_BIN = 'MISTBOARD_FSF_DUCK_XIANGQI_PATH';

/** Puts both stand-ins on the box. Each answers every search with `score`, from
 *  the side to move, and logs what it was asked. */
function install(t: TestContext, opts: { score?: string; netLoads?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'duck-analysis-'));
  const saved = [MISTY_BIN, MISTY_NET, FAIRY_BIN].map((name) => [name, process.env[name]] as const);
  t.after(() => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });
  const net = join(dir, 'secret.dxnn');
  writeFileSync(net, 'fixture net');
  const engine = (name: string) => {
    const path = join(dir, name);
    const log = join(dir, `${name}.log`);
    writeFileSync(
      path,
      `#!/bin/sh
while read -r line; do
  echo "$line" >> '${log}'
  case "$line" in
    uci) echo 'option name Eval type string default hce'
      echo 'option name Hash type spin default 128 min 1 max 4096'
      echo 'option name Use NNUE type check default true'
      echo 'option name VariantPath type string default <empty>'
      echo 'option name UCI_Variant type combo default duckxiangqi var duckxiangqi'; echo uciok ;;
    'setoption name Eval value net:'*) echo "info string ${opts.netLoads === false ? 'bad Eval' : 'Eval'} net:\${line#*net:}" ;;
    isready) echo readyok ;;
    go*) echo 'info depth 8 score ${opts.score ?? 'cp 40'} nodes 9 nps 9 time 1 pv b3e3,e3h9 h8e8,e8d5'; echo 'bestmove a4a5,a5e6' ;;
    quit) exit 0 ;;
  esac
done
`,
    );
    chmodSync(path, 0o755);
    const lines = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []);
    return { path, lines };
  };
  const misty = engine('misty');
  const fairy = engine('fairy');
  process.env[MISTY_BIN] = misty.path;
  process.env[MISTY_NET] = net;
  process.env[FAIRY_BIN] = fairy.path;
  return { net, misty, fairy };
}

const asked = (lines: string[]) => lines.filter((line) => /^(go|position) /.test(line));
const game = (turns: readonly DuckXiangqiTurn[]) => ({
  timeline: turns.map((move) => ({ type: 'move-played', move })),
});
const TWO_TURNS: DuckXiangqiTurn[] = [
  { from: 'b3', to: 'e3', duckTo: 'h9' },
  { from: 'h8', to: 'e8', duckTo: 'd5' },
];

function memoryCache(rows: Array<[engineId: string, plies: SweepPlyEval[]]> = []) {
  const store = new Map(rows);
  const cache: DuckXiangqiAnalysisCache = {
    get: async (_room, engineId) => store.get(engineId) ?? null,
    save: async (_room, engineId, _depth, plies) => void store.set(engineId, plies),
  };
  return { cache, store };
}

/** A game that ends when `winner` captures the general: seeded random turns. */
function gameWonBy(winner: 'red' | 'black'): DuckXiangqiTurn[] {
  let seed = 7;
  const random = (n: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return seed % n;
  };
  for (;;) {
    let state: DuckXiangqiGameState = createInitialDuckXiangqiState('fixture');
    const turns: DuckXiangqiTurn[] = [];
    while (state.status.type === 'playing' && turns.length < 200) {
      const legal = [...getDuckXiangqiLegalTurns(state)];
      const turn = legal.find((one) => one.duckTo === null) ?? legal[random(legal.length)]!;
      turns.push(turn);
      state = applyDuckXiangqiTurn(state, turn);
    }
    if (
      state.status.type === 'finished' &&
      state.status.winner === winner &&
      turns.at(-1)?.duckTo === null
    )
      return turns;
  }
}

test('Misty analyses the game where her files are installed, on her net and her node budget', async (t) => {
  const { net, misty, fairy } = install(t);
  const result = await analyzeDuckXiangqiPostgame(game(TWO_TURNS));
  assert.equal(result.engineId, MISTY_DUCK_ANALYSIS_ENGINE_ID);
  assert.match(result.engineId, /^misty-duck-xiangqi-analysis@.+\+nodes-1500000$/);
  assert.ok(misty.lines().includes(`setoption name Eval value net:${net}`));
  assert.deepEqual(asked(misty.lines()), [
    'position startpos',
    `go nodes ${MISTY_DUCK_ANALYSIS_NODES}`,
    'position startpos moves b3e3,e3h9',
    `go nodes ${MISTY_DUCK_ANALYSIS_NODES}`,
    'position startpos moves b3e3,e3h9 h8e8,e8d5',
    `go nodes ${MISTY_DUCK_ANALYSIS_NODES}`,
  ]);
  assert.equal(misty.lines().filter((line) => line === 'uci').length, 1, 'one process a game');
  assert.deepEqual(fairy.lines(), []);
  // The better turn is the first of the line its score belongs to, not a later
  // bestmove, and is keyed as the review tree keys a turn.
  assert.equal(result.plies[0]?.best, 'b3e3@h9');
  assert.equal(result.plies[0]?.pv?.[0], 'b3e3@h9');
  // Nothing about the net but its version tag leaves the server.
  assert.doesNotMatch(JSON.stringify(result), /secret|dxnn/);
});

test('without her binary or her net the Fairy-Stockfish pass runs, under its own id', async (t) => {
  const { net, misty, fairy } = install(t);
  for (const [name, value] of [
    [MISTY_NET, `${net}.missing`],
    [MISTY_BIN, `${misty.path}.missing`],
  ] as const) {
    process.env[MISTY_NET] = net;
    process.env[MISTY_BIN] = misty.path;
    process.env[name] = value;
    const result = await analyzeDuckXiangqiPostgame(game(TWO_TURNS));
    assert.match(result.engineId, /^fairy-stockfish-duck-xiangqi-analysis@/, name);
    assert.equal(result.plies.length, 3);
  }
  assert.deepEqual(misty.lines(), []);
  assert.ok(fairy.lines().includes('go depth 8'));
});

test('scores are stored from the side of Red, whoever is to move', async (t) => {
  install(t, { score: 'cp 40' });
  const cp = await analyzeDuckXiangqiPostgame(game(TWO_TURNS));
  assert.deepEqual(
    cp.plies.map((ply) => ply.cp),
    [40, -40, 40],
  );
});

test('a mate is stored from the side of Red too', async (t) => {
  install(t, { score: 'mate 2' });
  const mate = await analyzeDuckXiangqiPostgame(game(TWO_TURNS));
  assert.deepEqual(
    mate.plies.map((ply) => ply.mate),
    [2, -2, 2],
  );
});

test('the position after a captured general is scored from the result, without the engine', async (t) => {
  const { misty } = install(t);
  for (const [winner, score] of [
    ['red', 30_000],
    ['black', -30_000],
  ] as const) {
    const before = asked(misty.lines()).length / 2;
    const turns = gameWonBy(winner);
    const { plies } = await analyzeDuckXiangqiPostgame(game(turns));
    assert.equal(plies.length, turns.length + 1);
    assert.equal(plies.at(-1)?.cp, score, winner);
    assert.equal(plies.at(-1)?.best, null);
    assert.equal(asked(misty.lines()).length / 2 - before, turns.length);
  }
});

test('a game Fairy-Stockfish graded is not shown as hers, and is analysed again when asked for', async (t) => {
  const { net } = install(t);
  process.env[MISTY_NET] = `${net}.missing`;
  const fairyId = duckXiangqiAnalysisKeyInUse().engineId;
  process.env[MISTY_NET] = net;
  const old: SweepPlyEval[] = [{ ply: 0, cp: 999, mate: null, best: 'a4a5@e6' }];
  const { cache, store } = memoryCache([[fairyId, old]]);

  // Opening the page only reads, and there is nothing of hers to read.
  const opened = { cache, computeIfMissing: false };
  assert.equal(await resolveDuckXiangqiAnalysis('dkx_old', game(TWO_TURNS), opened), null);

  const requested = await resolveDuckXiangqiAnalysis('dkx_old', game(TWO_TURNS), { cache });
  assert.equal(requested?.engineId, MISTY_DUCK_ANALYSIS_ENGINE_ID);
  assert.equal(requested?.plies[0]?.cp, 40);
  const reopened = await resolveDuckXiangqiAnalysis('dkx_old', game(TWO_TURNS), opened);
  assert.deepEqual(reopened, requested);
  // The old row stays where it was, and serves only a box without her files.
  assert.deepEqual(store.get(fairyId), old);
  process.env[MISTY_NET] = `${net}.missing`;
  const without = await resolveDuckXiangqiAnalysis('dkx_old', game(TWO_TURNS), opened);
  assert.equal(without?.engineId, fairyId);
});

test('a net that does not load fails the analysis and stores nothing under either engine', async (t) => {
  const { misty, fairy } = install(t, { netLoads: false });
  const { cache, store } = memoryCache();
  await assert.rejects(resolveDuckXiangqiAnalysis('dkx_net', game(TWO_TURNS), { cache }));
  assert.equal(store.size, 0);
  assert.deepEqual(asked(misty.lines()), []);
  assert.deepEqual(fairy.lines(), []);
});
