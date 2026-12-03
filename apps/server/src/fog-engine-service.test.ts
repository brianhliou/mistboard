// The fog-only engine service process (fog-engine-main.ts): it boots with no
// database, answers /health with process memory, keeps the engine routes behind
// the bearer token, and exits cleanly on SIGTERM.
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { engineServicePoolSize } from './engine-service.js';
import { fogEngineToken, startFogEngineService } from './fog-engine-service.js';
import { warmupLiveEnginePools } from './live-engine-warmup.js';
import {
  cgroupMemory,
  descendantPids,
  type ProcFs,
  parentPidFromStat,
  statusKbField,
  treeMemory,
} from './process-memory.js';

const here = dirname(fileURLToPath(import.meta.url));
const TOKEN = 'fog-test-token';

test('the fog engine process starts without DATABASE_URL and serves /health with memory', async () => {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    MISTBOARD_INTERNAL_ENGINE_TOKEN: TOKEN,
    MISTBOARD_ENGINE_SERVICE_HOST: '127.0.0.1',
    MISTBOARD_ENGINE_SERVICE_PORT: '0',
    // The real warmup needs the private engine checkout; boot without it.
    MISTBOARD_ENGINE_WARMUP_DISABLED: '1',
  };
  assert.equal(env.DATABASE_URL, undefined);
  // Run the TypeScript entry from src or the compiled one from dist, whichever
  // this test is running as.
  const entry = join(here, here.endsWith('dist') ? 'fog-engine-main.js' : 'fog-engine-main.ts');
  const args = entry.endsWith('.ts') ? ['--import', 'tsx', entry] : [entry];
  const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout?.on('data', (chunk) => {
    output += String(chunk);
  });
  child.stderr?.on('data', (chunk) => {
    output += String(chunk);
  });
  try {
    const ready = await waitForLine(child, () => output, 'fog_engine_service_ready', 30_000);
    assert.equal(ready.database, 'none');
    const base = `http://127.0.0.1:${ready.port}`;

    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200);
    const body = (await health.json()) as {
      ok: boolean;
      service: string;
      memory: { node: { rssBytes: number; maxRssBytes: number }; uptimeSeconds: number };
    };
    assert.equal(body.ok, true);
    assert.equal(body.service, 'fog-engine');
    assert.ok(body.memory.node.rssBytes > 0);
    assert.ok(body.memory.node.maxRssBytes >= body.memory.node.rssBytes / 2);

    const open = await fetch(`${base}/internal/engine/capacity`);
    assert.equal(open.status, 401, 'engine routes need the bearer token');
    const authed = await fetch(`${base}/internal/engine/capacity`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    assert.equal(authed.status, 200);

    assert.doesNotMatch(output, /postgres|DATABASE_URL|migrat/i);
    child.kill('SIGTERM');
    const [code] = (await once(child, 'exit')) as [number | null];
    assert.equal(code, 0);
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
  }
});

test('the fog engine service refuses to start with no token', async () => {
  let warmed = false;
  await assert.rejects(
    startFogEngineService({
      env: { MISTBOARD_ENGINE_SERVICE_PORT: '0' },
      warmup: async () => {
        warmed = true;
      },
      log: () => {},
    }),
    /MISTBOARD_FOG_ENGINE_TOKEN or MISTBOARD_INTERNAL_ENGINE_TOKEN/,
  );
  assert.equal(warmed, false);
  assert.equal(fogEngineToken({ MISTBOARD_INTERNAL_ENGINE_TOKEN: ' ' }), null);
  assert.equal(
    fogEngineToken({ MISTBOARD_FOG_ENGINE_TOKEN: 'fog', MISTBOARD_INTERNAL_ENGINE_TOKEN: 'x' }),
    'fog',
  );
});

test('a failed warmup never binds the port', async () => {
  const logs: string[] = [];
  await assert.rejects(
    startFogEngineService({
      env: {
        MISTBOARD_INTERNAL_ENGINE_TOKEN: TOKEN,
        MISTBOARD_ENGINE_SERVICE_HOST: '127.0.0.1',
        MISTBOARD_ENGINE_SERVICE_PORT: '0',
      },
      warmup: async () => {
        throw new Error('engine warmup failed for python-v2-v1.6: self-test');
      },
      log: (kind) => logs.push(kind),
    }),
    /engine warmup failed/,
  );
  assert.deepEqual(logs, []);
});

test('with MISTBOARD_PYTHON_POOL_SIZE unset, boot still starts every Python pool turns will use', async () => {
  const previous = process.env.MISTBOARD_PYTHON_POOL_SIZE;
  delete process.env.MISTBOARD_PYTHON_POOL_SIZE;
  const started: Array<{ engineId: string; defaultSize: number | undefined }> = [];
  const logs: string[] = [];
  try {
    const service = await startFogEngineService({
      env: {
        MISTBOARD_INTERNAL_ENGINE_TOKEN: TOKEN,
        MISTBOARD_ENGINE_SERVICE_HOST: '127.0.0.1',
        MISTBOARD_ENGINE_SERVICE_PORT: '0',
      },
      // The real warmup, with only the pool spawn stubbed: an unset env used to
      // skip it ("pooling-disabled"), leaving the first turn to load the workers.
      warmup: (log, options) =>
        warmupLiveEnginePools(log, {
          ...options,
          getPool: async (engineId, poolOptions) => {
            started.push({ engineId, defaultSize: poolOptions.defaultSize });
            return poolOptions.defaultSize === undefined ? null : {};
          },
        }),
      log: (kind) => logs.push(kind),
    });
    await service.close();
  } finally {
    if (previous === undefined) delete process.env.MISTBOARD_PYTHON_POOL_SIZE;
    else process.env.MISTBOARD_PYTHON_POOL_SIZE = previous;
  }
  assert.deepEqual(
    started.map((entry) => entry.engineId).sort(),
    ['python-fdx-v1.2', 'python-v2-v1.6'],
    'both fog engines (Fog Chess Misty and Fog Xiangqi) warm at boot',
  );
  for (const entry of started) assert.equal(entry.defaultSize, engineServicePoolSize());
  assert.ok(!logs.includes('engine_warmup_skipped'), logs.join(','));
  assert.deepEqual(logs.slice(-2), ['engine_warmup_complete', 'fog_engine_service_ready']);
});

// ── process-memory parsers ───────────────────────────────────────────────────

function fakeProcFs(files: Record<string, string>): ProcFs {
  return {
    listPids: () =>
      Object.keys(files)
        .map((path) => /^\/proc\/(\d+)\/stat$/.exec(path)?.[1])
        .filter((pid): pid is string => pid !== undefined)
        .map(Number),
    read: (path) => files[path] ?? null,
  };
}

function status(rssKb: number, hwmKb: number): string {
  return `Name:\tpython3\nVmHWM:\t ${hwmKb} kB\nVmRSS:\t ${rssKb} kB\n`;
}

test('process tree memory sums the node process and every descendant', () => {
  const fs = fakeProcFs({
    '/proc/100/stat': '100 (node) S 1 100 100 0',
    '/proc/100/status': status(100_000, 120_000),
    // A comm with spaces and a paren must not shift the ppid field.
    '/proc/200/stat': '200 (python3 worker) x) S 100 200 200 0',
    '/proc/200/status': status(900_000, 1_000_000),
    '/proc/300/stat': '300 (stockfish) S 200 300 300 0',
    '/proc/300/status': status(50_000, 60_000),
    // Not ours.
    '/proc/400/stat': '400 (sshd) S 1 400 400 0',
    '/proc/400/status': status(7_000, 7_000),
  });
  assert.equal(parentPidFromStat('200 (python3 worker) x) S 100 200 200 0'), 100);
  assert.deepEqual(descendantPids(100, fs).sort(), [200, 300]);
  assert.deepEqual(treeMemory(100, fs), {
    processes: 3,
    rssBytes: (100_000 + 900_000 + 50_000) * 1024,
    hwmSumBytes: (120_000 + 1_000_000 + 60_000) * 1024,
  });
  assert.equal(treeMemory(999, fs), null, 'no /proc (macOS) reports null');
  assert.equal(statusKbField('VmRSS:\t 12 kB\n', 'VmHWM'), null);
});

test('cgroup memory reads v2, falls back to v1, and treats no limit as null', () => {
  assert.deepEqual(
    cgroupMemory(
      fakeProcFs({
        '/sys/fs/cgroup/memory.current': '2147483648\n',
        '/sys/fs/cgroup/memory.peak': '7600000000\n',
        '/sys/fs/cgroup/memory.max': 'max\n',
      }),
    ),
    { currentBytes: 2147483648, peakBytes: 7600000000, limitBytes: null },
  );
  assert.deepEqual(
    cgroupMemory(
      fakeProcFs({
        '/sys/fs/cgroup/memory/memory.usage_in_bytes': '1000',
        '/sys/fs/cgroup/memory/memory.max_usage_in_bytes': '5000',
        '/sys/fs/cgroup/memory/memory.limit_in_bytes': '9223372036854771712',
      }),
    ),
    { currentBytes: 1000, peakBytes: 5000, limitBytes: null },
  );
  assert.equal(cgroupMemory(fakeProcFs({})), null);
});

async function waitForLine(
  child: ChildProcess,
  output: () => string,
  kind: string,
  timeoutMs: number,
): Promise<Record<string, unknown> & { port: number; database: string }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const line of output().split('\n')) {
      if (!line.includes(`"kind":"${kind}"`)) continue;
      return JSON.parse(line) as Record<string, unknown> & { port: number; database: string };
    }
    if (child.exitCode !== null) {
      assert.fail(`fog engine process exited ${child.exitCode} before ${kind}:\n${output()}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`no ${kind} line within ${timeoutMs}ms:\n${output()}`);
}
