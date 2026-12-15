import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { originalPositionFor, TraceMap } from '@jridgewell/trace-mapping';
import { build } from 'vite';
import { posthogSourcemaps, removeSourceMaps } from '../apps/web/scripts/posthog-sourcemaps.mjs';
import { resolveReleaseId, runSourceMapCli } from './posthog-sourcemap-cli.mjs';

const SHA = '0123456789012345678901234567890123456789';

// Stands in for scripts/posthog-sourcemap-cli.mjs. `release resolve` answers
// with no release, as the wrapper does, unless leakRelease plants the failure
// the wrapper exists to prevent: a fresh release id written into every chunk.
async function fakeCli(cli, captured, { fail = false, leakRelease = false } = {}) {
  await writeFile(
    cli,
    `#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
if (process.argv[2] === 'release') {
  if (${leakRelease}) process.stdout.write(randomUUID());
  process.exit(0);
}
let input = ''; for await (const chunk of process.stdin) input += chunk;
const files = input.trim().split('\\n').filter(Boolean);
await writeFile(${JSON.stringify(join(captured, 'request.json'))}, JSON.stringify({
  args: process.argv.slice(2), project: process.env.POSTHOG_CLI_PROJECT_ID,
  host: process.env.POSTHOG_CLI_HOST
}));
for (const file of files) {
  const out = join(${JSON.stringify(captured)}, basename(file));
  await writeFile(out, await readFile(file));
  await writeFile(out + '.map', await readFile(file + '.map'));
}
process.exit(${fail ? 1 : 0});
`,
    { mode: 0o755 },
  );
}

const ENV = {
  RAILWAY_ENVIRONMENT_NAME: 'production',
  RAILWAY_GIT_COMMIT_SHA: SHA,
  POSTHOG_CLI_API_KEY: 'test-only-upload-key',
};
const noRelease = () => undefined;

async function fixture(t, { fail = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'mistboard-sourcemaps-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const entry = join(root, 'fixture.ts');
  const outDir = join(root, 'dist');
  const captured = join(root, 'private-upload');
  const cli = join(root, 'upload.mjs');
  await mkdir(captured);
  await writeFile(
    entry,
    'export function mappingProbe() {\n  throw new Error("Mistboard source-map check");\n}\nmappingProbe();\n',
  );
  await fakeCli(cli, captured, { fail });
  const run = () =>
    build({
      configFile: false,
      root,
      logLevel: 'silent',
      plugins: posthogSourcemaps({
        command: 'build',
        env: ENV,
        cwd: root,
        cliBinaryPath: cli,
        resolveRelease: noRelease,
      }),
      build: {
        outDir,
        emptyOutDir: true,
        sourcemap: 'hidden',
        minify: true,
        lib: { entry, name: 'MappingProbe', formats: ['iife'], fileName: () => 'fixture.js' },
      },
    });
  return { root, outDir, captured, run };
}

test('the actual Vite/PostHog build maps a compressed error to its original TS line', async (t) => {
  const f = await fixture(t);
  await f.run();
  const code = await readFile(join(f.outDir, 'fixture.js'), 'utf8');
  const capturedCode = await readFile(join(f.captured, 'fixture.js'), 'utf8');
  const sourceMap = JSON.parse(await readFile(join(f.captured, 'fixture.js.map'), 'utf8'));
  assert.equal(code, capturedCode, 'nothing rewrites the final JS after upload');
  assert.match(code, /chunkId=/);
  assert.match(code, /_posthogChunkIds/);
  assert.doesNotMatch(code, /sourceMappingURL|test-only-upload-key/);
  assert.ok(sourceMap.mappings.length > 0);
  assert.ok(sourceMap.sourcesContent.some((s) => s.includes('mappingProbe')));
  let thrown;
  try {
    vm.runInNewContext(code, {}, { filename: 'fixture.js' });
  } catch (error) {
    thrown = error;
  }
  assert.match(thrown.message, /Mistboard source-map check/);
  const location = /fixture\.js:(\d+):(\d+)/.exec(thrown.stack);
  assert.ok(location, 'the generated stack names its compressed file position');
  const original = originalPositionFor(new TraceMap(sourceMap), {
    line: Number(location[1]),
    column: Number(location[2]) - 1,
  });
  assert.match(original.source, /fixture\.ts$/);
  assert.equal(original.line, 2, 'the mapping identifies the actual throw statement');
  assert.deepEqual(await readdir(f.outDir), ['fixture.js']);
  const request = JSON.parse(await readFile(join(f.captured, 'request.json'), 'utf8'));
  assert.equal(request.project, '413256');
  assert.equal(request.host, 'https://us.posthog.com');
  assert.deepEqual(request.args, [
    'sourcemap',
    'upload',
    '--stdin',
    '--release-name',
    'mistboard-web',
    '--release-version',
    SHA,
    '--release-mode',
    'event',
  ]);
});

// An app build with code splitting: index.html, an entry, two lazy pages and the
// module they share. Each build writes to its own dist and upload capture.
async function appFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'mistboard-stable-chunks-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    join(root, 'index.html'),
    '<!doctype html><html><head><title>t</title></head><body><script type="module" src="/main.ts"></script></body></html>',
  );
  await writeFile(join(root, 'shared.ts'), 'export const greet = (n: string) => "hello " + n;\n');
  await writeFile(
    join(root, 'page.ts'),
    "import { greet } from './shared';\nexport function page() { return greet('page'); }\n",
  );
  await writeFile(
    join(root, 'other.ts'),
    "import { greet } from './shared';\nexport function other() { return greet('other'); }\n",
  );
  await writeFile(
    join(root, 'main.ts'),
    "import('./page').then((m) => console.log(m.page()));\nimport('./other').then((m) => console.log(m.other()));\n",
  );
  let n = 0;
  const run = async ({ leakRelease = false, resolveRelease = noRelease } = {}) => {
    n += 1;
    const outDir = join(root, `dist-${n}`);
    const captured = join(root, `upload-${n}`);
    const cli = join(root, `cli-${n}.mjs`);
    await mkdir(captured);
    await fakeCli(cli, captured, { leakRelease });
    await build({
      configFile: false,
      root,
      logLevel: 'silent',
      plugins: posthogSourcemaps({
        command: 'build',
        env: ENV,
        cwd: root,
        cliBinaryPath: cli,
        resolveRelease,
      }),
      build: { outDir, emptyOutDir: true, sourcemap: 'hidden', minify: true },
    });
    const chunks = (await readdir(join(outDir, 'assets'))).filter((f) => f.endsWith('.js')).sort();
    return { outDir, captured, chunks };
  };
  return { root, run };
}

test('an unchanged tree gives every chunk the same file name in the next build (#1352)', async (t) => {
  const app = await appFixture(t);
  const first = await app.run();
  const second = await app.run();
  assert.equal(first.chunks.length, 4, 'entry, two lazy pages and their shared chunk');
  assert.deepEqual(second.chunks, first.chunks);

  // Planted failure: a per-build id in every chunk (the release id the CLI
  // wrapper withholds, or symbol-set mode's random chunk id) renames them all.
  const leaked = await app.run({ leakRelease: true });
  assert.ok(leaked.chunks.every((c) => !first.chunks.includes(c)));
});

test('editing one module renames its own chunk and the chunks that import it, not the rest', async (t) => {
  const app = await appFixture(t);
  const before = await app.run();
  await writeFile(
    join(app.root, 'page.ts'),
    "import { greet } from './shared';\nexport function page() { return greet('changed page'); }\n",
  );
  const after = await app.run();
  const renamed = after.chunks.filter((c) => !before.chunks.includes(c));
  assert.deepEqual(
    renamed.map((c) => c.replace(/-[\w-]{8}\.js$/, '')),
    ['index', 'page'],
    'the page chunk, and the entry whose import names it',
  );
  assert.equal(after.chunks.length - renamed.length, 2, 'other and shared keep their names');
});

test('the id in each built chunk is the id uploaded with its source map', async (t) => {
  const app = await appFixture(t);
  const { outDir, captured, chunks } = await app.run();
  const ids = new Set();
  for (const chunk of chunks) {
    const built = await readFile(join(outDir, 'assets', chunk), 'utf8');
    const uploaded = await readFile(join(captured, chunk), 'utf8');
    const map = JSON.parse(await readFile(join(captured, `${chunk}.map`), 'utf8'));
    assert.equal(built, uploaded, `${chunk} deploys exactly as uploaded`);
    const runtimeId = /_posthogChunkIds\[\w+\]="([^"]+)"/.exec(built)?.[1];
    const uploadId = /^\/\/# chunkId=(\S+)$/m.exec(built)?.[1];
    assert.ok(runtimeId, `${chunk} registers a chunk id at runtime`);
    assert.equal(runtimeId, uploadId, `${chunk}: runtime id matches the id the CLI uploads`);
    assert.ok(map.mappings.length > 0);
    assert.doesNotMatch(built, /_posthogReleaseId/, 'no release id inside a hashed chunk');
    ids.add(runtimeId);
  }
  assert.equal(ids.size, chunks.length, 'one id per chunk');
});

test('the release id goes into index.html only, and offline builds add none', async (t) => {
  const app = await appFixture(t);
  const releaseId = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
  const calls = [];
  const withRelease = await app.run({
    resolveRelease: (args, env) => {
      calls.push({ args, mode: env.POSTHOG_RELEASE_MODE });
      return releaseId;
    },
  });
  const html = await readFile(join(withRelease.outDir, 'index.html'), 'utf8');
  assert.ok(html.includes(`<script>globalThis._posthogReleaseId="${releaseId}";</script>`));
  assert.ok(html.indexOf('_posthogReleaseId') < html.indexOf('type="module"'));
  assert.deepEqual(calls, [
    { args: ['--release-name', 'mistboard-web', '--release-version', SHA], mode: 'event' },
  ]);
  const offline = await app.run();
  assert.deepEqual(offline.chunks, withRelease.chunks, 'the release never renames a chunk');
  assert.doesNotMatch(
    await readFile(join(offline.outDir, 'index.html'), 'utf8'),
    /_posthogReleaseId/,
  );
});

test('a refused upload fails the build and still removes deployable source maps', async (t) => {
  const f = await fixture(t, { fail: true });
  await assert.rejects(f.run());
  assert.deepEqual(await readdir(f.outDir), ['fixture.js']);
});

test('production requires an upload key; dev serving never requires one', () => {
  assert.throws(
    () => posthogSourcemaps({ command: 'build', env: { RAILWAY_ENVIRONMENT_NAME: 'production' } }),
    /requires POSTHOG_CLI_API_KEY/,
  );
  assert.deepEqual(
    posthogSourcemaps({ command: 'serve', env: { RAILWAY_ENVIRONMENT_NAME: 'production' } }),
    [],
  );
});

test('invalid release metadata cannot be attributed to the wrong revision', () => {
  assert.throws(
    () => posthogSourcemaps({ command: 'build', env: { RAILWAY_GIT_COMMIT_SHA: 'main' } }),
    /exact 40-character Git revision/,
  );
});

test('CLI failures cannot echo credentials, and a real upload cannot inherit dry-run mode', () => {
  const messages = [];
  const secret = 'not-a-real-key-for-output-safety-test';
  const status = runSourceMapCli(['sourcemap', 'upload', '--stdin'], {
    env: {
      POSTHOG_CLI_API_KEY: secret,
      POSTHOG_CLI_DRY_RUN: 'true',
      POSTHOG_CLI_DOTENV_FILE: '/do-not-read',
    },
    spawn(_bin, args, options) {
      assert.ok(!args.some((a) => a.includes(secret)));
      assert.equal(options.env.POSTHOG_CLI_DRY_RUN, 'false');
      assert.equal(options.env.POSTHOG_CLI_DOTENV_FILE, undefined);
      return { status: 1, stderr: `HTTP 401 rejected ${secret}`, stdout: secret };
    },
    log: (m) => messages.push(m),
    error: (m) => messages.push(m),
  });
  assert.equal(status, 1);
  assert.deepEqual(messages, ['PostHog source-map upload failed (HTTP 401).']);
});

test('the upload wrapper withholds the release from chunks without spawning the CLI', () => {
  const status = runSourceMapCli(['release', 'resolve', '--release-name', 'x'], {
    spawn() {
      throw new Error('must not spawn');
    },
    log() {
      throw new Error('must print nothing: stdout is read as the release id');
    },
  });
  assert.equal(status, 0);
});

test('release lookup: offline gives none, a real id is returned, failures never echo output', () => {
  const secret = 'not-a-real-key-for-output-safety-test';
  const spawnWith = (result, check) => (_bin, args, options) => {
    check?.(args, options);
    return result;
  };
  assert.equal(
    resolveReleaseId(['--release-name', 'mistboard-web'], {
      env: { POSTHOG_CLI_API_KEY: 'mistboard-offline-sourcemap-build' },
      spawn: spawnWith({ status: 0, stdout: '' }, (args, options) => {
        assert.deepEqual(args.slice(1, 3), ['release', 'resolve']);
        assert.equal(options.env.POSTHOG_CLI_DRY_RUN, 'true');
      }),
    }),
    undefined,
  );
  assert.equal(
    resolveReleaseId([], {
      env: { POSTHOG_CLI_API_KEY: secret, POSTHOG_CLI_DRY_RUN: 'true' },
      spawn: spawnWith({ status: 0, stdout: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b\n' }, (_a, o) =>
        assert.equal(o.env.POSTHOG_CLI_DRY_RUN, 'false'),
      ),
    }),
    '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b',
  );
  assert.throws(
    () =>
      resolveReleaseId([], {
        env: { POSTHOG_CLI_API_KEY: secret },
        spawn: spawnWith({ status: 0, stdout: '"</script><b>' }),
      }),
    /no usable release id/,
  );
  assert.throws(
    () =>
      resolveReleaseId([], {
        env: { POSTHOG_CLI_API_KEY: secret },
        spawn: spawnWith({ status: 1, stderr: `HTTP 401 rejected ${secret}`, stdout: secret }),
      }),
    (error) => error.message === 'PostHog release resolve failed (HTTP 401).',
  );
});

test('privacy cleanup includes nested CSS maps and leaves regular assets intact', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'mistboard-map-cleanup-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'nested'));
  await writeFile(join(root, 'nested', 'theme.css.map'), '{}');
  await writeFile(join(root, 'nested', 'theme.css'), 'body{}');
  await removeSourceMaps(root);
  assert.deepEqual(await readdir(join(root, 'nested')), ['theme.css']);
});
