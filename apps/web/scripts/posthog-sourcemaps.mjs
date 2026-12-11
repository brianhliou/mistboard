import { execFileSync } from 'node:child_process';
import { readdir, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import posthog from '@posthog/rollup-plugin';
import { resolveReleaseId } from '../../../scripts/posthog-sourcemap-cli.mjs';

export const POSTHOG_PROJECT_ID = '413256';
export const POSTHOG_HOST = 'https://us.posthog.com';
// Recognised by the CLI wrapper: this non-secret value forces --dry-run.
export const OFFLINE_UPLOAD_KEY = 'mistboard-offline-sourcemap-build';
export const RELEASE_NAME = 'mistboard-web';
// The plugin's one-line warning when its release lookup comes back empty. Ours
// always does (see posthog-sourcemap-cli.mjs), and the release still reaches
// every exception through the HTML shell, so the warning would mislead.
const NO_RELEASE_WARNING = '[posthog-rollup-plugin] no release could be resolved';

export async function removeSourceMaps(directory) {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  for (const entry of entries) {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) await removeSourceMaps(path);
    else if (entry.name.endsWith('.map')) await rm(path);
  }
}

/** Build-only integration; never loads env files or bundles the upload key. */
export function posthogSourcemaps({
  command,
  env = process.env,
  cwd = process.cwd(),
  cliBinaryPath = fileURLToPath(
    new URL('../../../scripts/posthog-sourcemap-cli.mjs', import.meta.url),
  ),
  resolveRelease = (releaseArgs, cliEnv) => resolveReleaseId(releaseArgs, { env: cliEnv }),
} = {}) {
  if (command !== 'build') return [];
  const production =
    env.RAILWAY_ENVIRONMENT === 'production' || env.RAILWAY_ENVIRONMENT_NAME === 'production';
  const key = env.POSTHOG_CLI_API_KEY?.trim();
  if (production && (!key || key === OFFLINE_UPLOAD_KEY)) {
    throw new Error(
      'Production source-map upload requires POSTHOG_CLI_API_KEY on the Railway web service. Use a PostHog personal API key, not the public project key.',
    );
  }
  let version = env.RAILWAY_GIT_COMMIT_SHA;
  if (!version) {
    try {
      version = execFileSync('git', ['rev-parse', 'HEAD'], {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      throw new Error('Source-map release requires a Git checkout or RAILWAY_GIT_COMMIT_SHA.');
    }
  }
  if (!/^[a-f0-9]{40}$/i.test(version)) {
    throw new Error('Source-map release must identify the exact 40-character Git revision.');
  }
  // Event release mode: each chunk id is derived from the chunk's own code, so an
  // unchanged chunk keeps its id, its file name and its uploaded symbol set
  // across builds and releases (#1352). The upload leaves symbol sets unbound to a
  // release and overwrites one whose map changed. The release id would normally be
  // written into every chunk too, renaming all of them each release; the CLI
  // wrapper withholds it, and the shell plugin below sets it once in index.html.
  // (Symbol-set mode can't keep ids stable: it binds each id to the release that
  // first uploaded it, and refuses a changed map under an existing id.)
  const plugin = posthog({
    projectId: POSTHOG_PROJECT_ID,
    host: POSTHOG_HOST,
    personalApiKey: key || OFFLINE_UPLOAD_KEY,
    cliBinaryPath,
    logLevel: 'error',
    sourcemaps: {
      enabled: true,
      releaseName: RELEASE_NAME,
      releaseVersion: version,
      releaseMode: 'event',
      deleteAfterUpload: true,
    },
  });
  const render = plugin.renderChunk.handler;
  let rendering = 0;
  let warn;
  plugin.renderChunk = {
    ...plugin.renderChunk,
    handler(...args) {
      if (rendering++ === 0) {
        warn = console.warn;
        console.warn = (...message) => {
          if (!String(message[0]).startsWith(NO_RELEASE_WARNING)) warn.apply(console, message);
        };
      }
      const done = () => {
        if (--rendering === 0) console.warn = warn;
      };
      try {
        return Promise.resolve(render.apply(this, args)).finally(done);
      } catch (error) {
        done();
        throw error;
      }
    },
  };
  // Upstream retains maps on upload failure and only warns on deletion failure.
  // Here neither path may leave maps in deployable dist, including CSS maps.
  const upload = plugin.writeBundle.handler;
  plugin.writeBundle = {
    ...plugin.writeBundle,
    async handler(options, bundle) {
      const directory = resolve(cwd, options.dir);
      try {
        await upload.call(this, options, bundle);
      } finally {
        await removeSourceMaps(directory);
      }
    },
  };
  let releaseId;
  const releaseShell = {
    name: 'mistboard-posthog-release',
    apply: 'build',
    buildStart() {
      releaseId = undefined;
    },
    // index.html is not content-hashed and every page is built from it, so it
    // carries the release: the SDK reads globalThis._posthogReleaseId when it
    // captures an exception. Offline builds resolve no release and add nothing.
    transformIndexHtml() {
      releaseId ??= resolveRelease(['--release-name', RELEASE_NAME, '--release-version', version], {
        ...env,
        POSTHOG_CLI_API_KEY: key || OFFLINE_UPLOAD_KEY,
        POSTHOG_CLI_HOST: POSTHOG_HOST,
        POSTHOG_CLI_PROJECT_ID: POSTHOG_PROJECT_ID,
        POSTHOG_RELEASE_MODE: 'event',
      });
      if (!releaseId) return [];
      return [
        {
          tag: 'script',
          children: `globalThis._posthogReleaseId=${JSON.stringify(releaseId)};`,
          injectTo: 'head-prepend',
        },
      ];
    },
  };
  return [plugin, releaseShell];
}
