#!/usr/bin/env node
// The official plugin passes its key through env, never argv. Capture CLI
// output too, so a server/authentication error cannot echo it into build logs.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const cli = require.resolve('@posthog/cli/run-posthog-cli.js');
// Shape of a release id we will write into the HTML shell: an id, nothing that
// could close a string or a script element.
const RELEASE_ID = /^[A-Za-z0-9-]{8,64}$/;

function cliEnv(inputEnv) {
  const env = { ...inputEnv };
  const offline = env.POSTHOG_CLI_API_KEY === 'mistboard-offline-sourcemap-build';
  delete env.POSTHOG_CLI_DOTENV_FILE;
  env.POSTHOG_CLI_DRY_RUN = offline ? 'true' : 'false';
  env.RUST_LOG = 'posthog_cli=error';
  return { env, offline };
}

function httpStatus(stderr) {
  return /\b(?:401|403|429|500|502|503)\b/.exec(stderr ?? '')?.[0];
}

export function runSourceMapCli(
  args,
  { env: inputEnv = process.env, spawn = spawnSync, log = console.log, error = console.error } = {},
) {
  // In event release mode the plugin asks for the release to write into every
  // chunk, which would rename every chunk on every release. Answer with no
  // release, so chunks carry only their content-addressed id; the release id
  // goes into the HTML shell instead (resolveReleaseId, posthog-sourcemaps.mjs).
  if (args[0] === 'release' && args[1] === 'resolve') return 0;
  const { env, offline } = cliEnv(inputEnv);
  const result = spawn(process.execPath, [cli, ...args], {
    env,
    stdio: ['inherit', 'pipe', 'pipe'],
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
    timeout: 10 * 60_000,
  });
  if (result.status !== 0) {
    // Only controlled status fields are printable; never stderr or env values.
    const http = httpStatus(result.stderr);
    error(`PostHog source-map upload failed${http ? ` (HTTP ${http})` : ''}.`);
    return result.status || 1;
  }
  log(
    offline
      ? 'PostHog source maps: offline build verified; no artifacts uploaded.'
      : 'PostHog source maps: private upload complete.',
  );
  return 0;
}

/**
 * Resolves (creating if needed) the PostHog release this build belongs to and
 * returns its id, the same row the event-mode upload lands on. Undefined for an
 * offline build, where the CLI's dry run skips the release step.
 */
export function resolveReleaseId(
  releaseArgs,
  { env: inputEnv = process.env, spawn = spawnSync } = {},
) {
  const { env, offline } = cliEnv(inputEnv);
  const result = spawn(process.execPath, [cli, 'release', 'resolve', ...releaseArgs], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    maxBuffer: 1024 * 1024,
    timeout: 2 * 60_000,
  });
  if (result.status !== 0) {
    const http = httpStatus(result.stderr);
    throw new Error(`PostHog release resolve failed${http ? ` (HTTP ${http})` : ''}.`);
  }
  if (offline) return undefined;
  const id = (result.stdout ?? '').trim();
  if (!RELEASE_ID.test(id))
    throw new Error('PostHog release resolve returned no usable release id.');
  return id;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = runSourceMapCli(process.argv.slice(2));
}
