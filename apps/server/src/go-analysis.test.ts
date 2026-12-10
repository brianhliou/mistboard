import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { test } from 'node:test';
import type { GoMoveRecord } from '@mistboard/game';
import type { AnalysisProgress } from './game-analysis-kernel.js';
import { VacuousAnalysisError } from './game-analysis-sweep.js';
import {
  analyzeGoPostgame,
  currentGoAnalysisEngineId,
  GO_ANALYSIS_CONFIG_LINES,
  type GoAnalysisProcess,
  goAnalysisEngineId,
  goAnalysisRow,
  resolveGoAnalysis,
} from './go-analysis.js';
import type { GoKatagoConfig } from './go-katago-engine.js';
import type { StoredPlyEval } from './persistence-game-analysis.js';

const config: GoKatagoConfig = {
  binary: '/opt/katago',
  nets: { small: '/nets/kata1-b6c96.txt.gz', large: '/nets/kata1-b10c128-s1.bin.gz' },
  configFile: '/opt/katago-go-gtp.cfg',
};

// E5 (40), D5 (39), pass, pass.
const moves: GoMoveRecord[] = [
  { type: 'place', point: 40, color: 'black' },
  { type: 'place', point: 39, color: 'white' },
  { type: 'pass', color: 'black' },
  { type: 'pass', color: 'white' },
];

type Reply = (query: { id: string; analyzeTurns: number[] }, turn: number) => unknown;
const reply: Reply = (query, turn) => ({
  id: query.id,
  turnNumber: turn,
  rootInfo: { winrate: 0.25 + turn * 0.1, scoreLead: -6 + turn * 1.234, visits: 100 },
  moveInfos: [
    { move: 'C3', order: 1, pv: ['C3'] },
    { move: turn === 4 ? 'pass' : 'g7', order: 0, pv: ['G7', 'pass'] },
  ],
});

function fakeKatago(
  answer: Reply = reply,
  options: { order?: 'reverse'; exitEarly?: boolean } = {},
) {
  const queries: { id: string; analyzeTurns: number[]; moves: string[][]; komi: number }[] = [];
  const spawns: { binary: string; args: string[] }[] = [];
  const kills: string[] = [];
  const spawnProcess = (binary: string, args: string[]): GoAnalysisProcess => {
    spawns.push({ binary, args });
    const child = new EventEmitter() as EventEmitter & GoAnalysisProcess;
    const stdout = new PassThrough();
    let pending = '';
    const exit = (code: number | null, signal: string | null) => {
      stdout.end();
      queueMicrotask(() => child.emit('exit', code, signal));
    };
    const stdin = new Writable({
      write(chunk, _encoding, done) {
        pending += chunk.toString();
        const lines = pending.split('\n');
        pending = lines.pop() ?? '';
        for (const line of lines) {
          const query = JSON.parse(line);
          queries.push(query);
          if (options.exitEarly) {
            stdout.write(`${JSON.stringify(answer(query, query.analyzeTurns[0]))}\n`);
            exit(1, null);
            continue;
          }
          const turns = [...query.analyzeTurns];
          if (options.order === 'reverse') turns.reverse();
          stdout.write(`${JSON.stringify({ warning: 'unused config key', field: 'x' })}\n`);
          for (const turn of turns) {
            // A killed process prints nothing more.
            if (stdout.writableEnded) break;
            stdout.write(`${JSON.stringify(answer(query, turn))}\n`);
          }
        }
        done();
      },
      final(done) {
        exit(0, null);
        done();
      },
    });
    Object.assign(child, {
      pid: undefined,
      stdin,
      stdout,
      kill: (signal: string) => {
        kills.push(signal);
        exit(null, signal);
        return true;
      },
    });
    return child;
  };
  return { spawnProcess, queries, spawns, kills };
}

test('the engine id names the review net, the visits and the thread cap', () => {
  assert.equal(
    goAnalysisEngineId('/nets/kata1-b10c128-s1.bin.gz', 100),
    'katago-go-analysis@2+kata1-b10c128-s1+v100+threads4',
  );
  assert.equal(
    currentGoAnalysisEngineId(config),
    'katago-go-analysis@2+kata1-b10c128-s1+v25+threads4',
  );
  assert.equal(
    currentGoAnalysisEngineId({ ...config, analysisNet: '/n/kata9x9-b18c384nbt-20231025.bin.gz' }),
    'katago-go-analysis@2+kata9x9-b18c384nbt-20231025+v25+threads4',
  );
  assert.equal(
    currentGoAnalysisEngineId({ ...config, nets: { small: '/n/kata1-b6c96.txt.gz' } }),
    'katago-go-analysis@2+kata1-b6c96+v25+threads4',
  );
  assert.equal(currentGoAnalysisEngineId(null), null);
});

test('the analysis config caps KataGo at four search threads and four NN threads', () => {
  assert.ok(GO_ANALYSIS_CONFIG_LINES.includes('numAnalysisThreads = 1'));
  assert.ok(GO_ANALYSIS_CONFIG_LINES.includes('numSearchThreadsPerAnalysisThread = 4'));
  assert.ok(GO_ANALYSIS_CONFIG_LINES.includes('numEigenThreadsPerModel = 4'));
  assert.ok(GO_ANALYSIS_CONFIG_LINES.includes('reportAnalysisWinratesAs = BLACK'));
});

test('a reply becomes a Black-POV row with the score lead and the best move', () => {
  assert.deepEqual(goAnalysisRow(reply({ id: 'q', analyzeTurns: [] }, 2) as never), {
    ply: 2,
    cp: Math.round((2 * 0.45 - 1) * 1000),
    mate: null,
    best: 'G7',
    pv: ['G7', 'pass'],
    scoreLead: -3.53,
  });
  assert.equal(goAnalysisRow({ turnNumber: 1 }), null);
});

test('one query reads every position of the game, one row per ply in order', async () => {
  const katago = fakeKatago(reply, { order: 'reverse' });
  const result = await analyzeGoPostgame(
    { size: 9, komi: 7.5, moves },
    { config, spawnProcess: katago.spawnProcess },
  );
  assert.equal(katago.spawns.length, 1);
  assert.equal(katago.spawns[0]?.binary, '/opt/katago');
  assert.deepEqual(katago.spawns[0]?.args.slice(0, 3), [
    'analysis',
    '-model',
    '/nets/kata1-b10c128-s1.bin.gz',
  ]);
  assert.equal(katago.queries.length, 1);
  assert.deepEqual(katago.queries[0]?.moves, [
    ['B', 'E5'],
    ['W', 'D5'],
    ['B', 'pass'],
    ['W', 'pass'],
  ]);
  assert.equal(katago.queries[0]?.komi, 7.5);
  assert.deepEqual(katago.queries[0]?.analyzeTurns, [0, 1, 2, 3, 4]);
  assert.deepEqual(
    result.plies.map((row) => row.ply),
    [0, 1, 2, 3, 4],
  );
  assert.equal(result.plies[4]?.best, 'pass');
  assert.equal(result.depth, 0);
  assert.equal(result.engineId, 'katago-go-analysis@2+kata1-b10c128-s1+v25+threads4');
});

test('a resumed analysis asks only for the positions after its checkpoint', async () => {
  const katago = fakeKatago();
  const saved: AnalysisProgress<StoredPlyEval>[] = [];
  const first = goAnalysisRow(reply({ id: 'q', analyzeTurns: [] }, 0) as never)!;
  const second = goAnalysisRow(reply({ id: 'q', analyzeTurns: [] }, 1) as never)!;
  const result = await analyzeGoPostgame(
    { size: 9, komi: 7.5, moves },
    {
      config,
      spawnProcess: katago.spawnProcess,
      progress: {
        load: async () => ({ nextIndex: 2, items: [first, second] }),
        save: async (progress) => {
          saved.push(progress);
        },
      },
    },
  );
  assert.deepEqual(katago.queries[0]?.analyzeTurns, [2, 3, 4]);
  assert.equal(result.plies.length, 5);
  assert.equal(saved.at(-1)?.nextIndex, 5);
});

test('an illegal record never starts KataGo', async () => {
  const katago = fakeKatago();
  await assert.rejects(
    analyzeGoPostgame(
      {
        size: 9,
        komi: 7.5,
        moves: [
          { type: 'place', point: 40, color: 'black' },
          { type: 'place', point: 40, color: 'white' },
        ],
      },
      { config, spawnProcess: katago.spawnProcess },
    ),
    /Illegal Go analysis move at ply 1/,
  );
  assert.equal(katago.spawns.length, 0);
});

test('without KataGo there is no analysis and nothing is spawned or cached', async () => {
  const katago = fakeKatago();
  await assert.rejects(
    analyzeGoPostgame(
      { size: 9, komi: 7.5, moves },
      { config: null, spawnProcess: katago.spawnProcess },
    ),
    /go_analysis_unconfigured/,
  );
  let reads = 0;
  const resolved = await resolveGoAnalysis(
    'go_none',
    { size: 9, komi: 7.5, moves },
    {
      get: async () => {
        reads += 1;
        return null;
      },
      save: async () => {
        throw new Error('must not save');
      },
    },
    undefined,
    true,
    null,
  );
  assert.equal(resolved, null);
  assert.equal(reads, 0);
  assert.equal(katago.spawns.length, 0);
});

test('a KataGo error line fails the analysis and kills the process', async () => {
  const katago = fakeKatago((query) => ({ id: query.id, error: 'bad komi' }));
  await assert.rejects(
    analyzeGoPostgame({ size: 9, komi: 7.5, moves }, { config, spawnProcess: katago.spawnProcess }),
    /KataGo analysis error: bad komi/,
  );
  assert.deepEqual(katago.kills, ['SIGKILL']);
});

test('KataGo exiting before the last position fails the analysis', async () => {
  const katago = fakeKatago(reply, { exitEarly: true });
  await assert.rejects(
    analyzeGoPostgame({ size: 9, komi: 7.5, moves }, { config, spawnProcess: katago.spawnProcess }),
    /KataGo analysis exited: 1/,
  );
});

test('a cached analysis is served without starting KataGo; a fresh one is saved once', async () => {
  const store = new Map<string, StoredPlyEval[]>();
  const cache = {
    get: async (room: string, engine: string, depth: number) =>
      store.get(`${room}|${engine}|${depth}`) ?? null,
    save: async (room: string, engine: string, depth: number, plies: StoredPlyEval[]) => {
      store.set(`${room}|${engine}|${depth}`, plies);
    },
  };
  const katago = fakeKatago();
  const analyze: typeof analyzeGoPostgame = (inputs, options) =>
    analyzeGoPostgame(inputs, { ...options, spawnProcess: katago.spawnProcess });
  const inputs = { size: 9 as const, komi: 7.5, moves };
  assert.equal(await resolveGoAnalysis('go_a', inputs, cache, analyze, false, config), null);
  const computed = await resolveGoAnalysis('go_a', inputs, cache, analyze, true, config);
  assert.equal(computed?.plies.length, 5);
  assert.equal(store.size, 1);
  const again = await resolveGoAnalysis('go_a', inputs, cache, analyze, true, config);
  assert.deepEqual(again?.plies, computed?.plies);
  assert.equal(katago.spawns.length, 1);
});

test('a series with no read at all is never cached', async () => {
  let saves = 0;
  const vacuous: typeof analyzeGoPostgame = async () => ({
    engineId: 'katago-go-analysis@2+x+v25+threads4',
    depth: 0,
    plies: [{ ply: 0, cp: null, mate: null, best: null, scoreLead: 0 }],
  });
  await assert.rejects(
    resolveGoAnalysis(
      'go_v',
      { size: 9, komi: 7.5, moves: [] },
      {
        get: async () => null,
        save: async () => {
          saves += 1;
        },
      },
      vacuous,
      true,
      config,
    ),
    VacuousAnalysisError,
  );
  assert.equal(saves, 0);
});
