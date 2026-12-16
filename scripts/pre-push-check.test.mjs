/**
 * Gate-classifier pins for the pre-push planner, driven through the script's
 * own `--plan --files` mode so the tests exercise exactly what the hook runs.
 * The docs gate skips CI-equivalent checks, so a file that DOES trigger the
 * hosted CI path filters (apps/**, packages/**, scripts/**) must never land in
 * it, markdown or not.
 */

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const script = join(scriptsDir, 'pre-push-check.mjs');
const hook = join(scriptsDir, '..', '.githooks', 'pre-push');

function plan(files) {
  return execFileSync(process.execPath, [script, '--plan', '--files', ...files], {
    cwd: join(scriptsDir, '..'),
    encoding: 'utf8',
  });
}

test('markdown outside CI-watched trees takes the docs gate', () => {
  const output = plan(['docs/persistence.md', 'README.md', 'docs/file-map.md']);
  assert.match(output, /pre-push: docs gate/);
});

test('markdown under apps/ is not docs-only (CI path filters run for apps/**)', () => {
  const output = plan(['apps/web/src/learn-xiangqi/AUTHORING.md']);
  assert.match(output, /pre-push: targeted gate/);
});

test('markdown under packages/ is not docs-only', () => {
  const output = plan(['packages/game/README.md']);
  assert.match(output, /pre-push: broad gate/);
});

test('targeted gate runs drift, lint, and i18n:check before verify', () => {
  const output = plan(['apps/web/src/main.ts']);
  assert.match(output, /pre-push: targeted gate/);
  const drift = output.indexOf('npm run check:drift');
  const lint = output.indexOf('npm run lint');
  const i18n = output.indexOf('npm run i18n:check');
  const verify = output.indexOf('npm run verify');
  assert.ok(drift >= 0 && lint > drift && i18n > lint && verify > i18n, output);
});

test('broad gate defers to ci:quick (which runs check:drift first)', () => {
  const output = plan(['scripts/build.mjs']);
  assert.match(output, /pre-push: broad gate/);
  assert.match(output, /npm run ci:quick/);
});

test('Railway deploy config takes the broad gate, legacy files and IaC alike (#980)', () => {
  for (const file of ['.railway/web.json', '.railway/railway.ts', 'railway.web.json']) {
    assert.match(plan([file]), /pre-push: broad gate/, file);
  }
});

test('unwatched files still get the drift check', () => {
  const output = plan(['.gitignore']);
  assert.match(output, /pre-push: unmapped gate/);
  assert.match(output, /npm run check:drift/);
});

test('--json prints the same plan as data, for the release gate to reuse', () => {
  // scripts/release-prod.mjs asks this classifier for its local gate instead of
  // running ci:quick every time. If the shape changes, that gate silently falls
  // back to the full suite, which is the slow path this replaced.
  const raw = execFileSync(
    process.execPath,
    [script, '--plan', '--json', '--files', 'apps/web/src/articles/content/banqi.ts'],
    { cwd: join(scriptsDir, '..'), encoding: 'utf8' },
  );
  const parsed = JSON.parse(raw);
  assert.equal(parsed.kind, 'targeted');
  assert.ok(Array.isArray(parsed.commands) && parsed.commands.length > 0);
  assert.deepEqual(parsed.commands[0], ['npm', 'run', 'check:drift']);
  assert.equal(typeof parsed.reason, 'string');

  const broad = JSON.parse(
    execFileSync(
      process.execPath,
      [script, '--plan', '--json', '--files', 'packages/game/src/variants-banqi.ts'],
      { cwd: join(scriptsDir, '..'), encoding: 'utf8' },
    ),
  );
  assert.equal(broad.kind, 'broad');
  assert.deepEqual(broad.commands, [['npm', 'run', 'ci:quick']]);
});

// The release gate passes the committed change set with --files. Without a base,
// the targeted plan ended in `verify --changed`, which re-reads the working tree:
// a release tree is clean, so verify saw 0 files and ran no tests (2026-10-02,
// b40cb193 shipped a broken web test that only hosted CI caught). With --base,
// verify diffs the same range the release is about to push.
test('--base makes the targeted plan verify the committed range', () => {
  const base = '0123456789abcdef0123456789abcdef01234567';
  const parsed = JSON.parse(
    execFileSync(
      process.execPath,
      [script, '--plan', '--json', '--base', base, '--files', 'apps/web/src/main.ts'],
      { cwd: join(scriptsDir, '..'), encoding: 'utf8' },
    ),
  );
  assert.equal(parsed.kind, 'targeted');
  assert.deepEqual(parsed.commands.at(-1), ['npm', 'run', 'verify', '--', '--since', base]);
});

test('the git hook blocks direct pushes to main in favor of the release path', () => {
  const env = { ...process.env };
  delete env.MISTBOARD_RELEASE_PUSH;
  delete env.SKIP_PREPUSH;
  const result = spawnSync(hook, ['origin', 'unused'], {
    cwd: join(scriptsDir, '..'),
    encoding: 'utf8',
    env,
    input: `refs/heads/main ${'1'.repeat(40)} refs/heads/main ${'2'.repeat(40)}\n`,
  });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /direct pushes to main are disabled/);
  assert.match(result.stdout, /npm run release:prod -- --push/);
  assert.match(result.stdout, /SKIP_PREPUSH=1/);
});

test('SKIP_PREPUSH=1 is an escape hatch past the direct-push block', () => {
  const env = { ...process.env };
  delete env.MISTBOARD_RELEASE_PUSH;
  env.SKIP_PREPUSH = '1';
  const result = spawnSync(hook, ['origin', 'unused'], {
    cwd: join(scriptsDir, '..'),
    encoding: 'utf8',
    env,
    input: `refs/heads/main ${'1'.repeat(40)} refs/heads/main ${'2'.repeat(40)}\n`,
  });
  // The bypass skips the "disabled" block and hands off to the path-aware gate
  // (which then runs against the given refs); it must not print the block.
  assert.doesNotMatch(result.stdout, /direct pushes to main are disabled/);
});
