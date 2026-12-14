import { spawnSync } from 'node:child_process';

// Cloudflare caches the logged-out homepage HTML at its edge (#1336: a cache
// rule on /, /zh-hans and /zh-hant for requests without the session cookie).
// After a deploy that cached page still names the previous build's assets
// until it expires, so a release purges those three URLs as soon as production
// serves the new revision.
//
// The token can only purge this zone's cache, but it is still a secret. It
// comes from CLOUDFLARE_PURGE_TOKEN or the macOS Keychain item below, goes
// straight into the Authorization header, and is never printed, logged, or put
// on a command line. Store it once, in a terminal outside Claude:
//   read -s SECRET; security add-generic-password -U -a "$USER" \
//     -s "mistboard/CLOUDFLARE_PURGE_TOKEN" -w "$SECRET"; unset SECRET
export const PURGE_TOKEN_KEYCHAIN_SERVICE = 'mistboard/CLOUDFLARE_PURGE_TOKEN';

// The zone id is not a secret: it names the zone, and the token is what
// authorizes the purge.
export const MISTBOARD_ZONE_ID = '5da6104bed1a827205701624e4c75bd3';

// Keep in step with the Cloudflare cache rule's paths.
export const EDGE_CACHED_URLS = [
  'https://mistboard.com/',
  'https://mistboard.com/zh-hans',
  'https://mistboard.com/zh-hant',
];

/** The purge token, or null when no source has one. NEVER log the return value. */
export function resolvePurgeToken({ env = process.env, readKeychain = readKeychainItem } = {}) {
  const fromEnv = env.CLOUDFLARE_PURGE_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  return readKeychain(PURGE_TOKEN_KEYCHAIN_SERVICE);
}

function readKeychainItem(service) {
  const result = spawnSync('security', ['find-generic-password', '-s', service, '-w'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  if (result.status !== 0) return null;
  const value = result.stdout.trim();
  return value === '' ? null : value;
}

const BY_HAND = 'purge / and /zh-hans, /zh-hant in the Cloudflare dashboard (Caching, Purge cache)';

/**
 * Purge the edge-cached homepage URLs. Returns one line safe to print: it never
 * contains the token. Never throws; the release is already live when this runs.
 *
 * @returns {Promise<{ok: boolean, message: string}>}
 */
export async function purgeEdgeCache({
  token,
  zoneId = MISTBOARD_ZONE_ID,
  urls = EDGE_CACHED_URLS,
  fetchImpl = fetch,
  timeoutMs = 15_000,
} = {}) {
  if (!token) {
    return {
      ok: false,
      message: `warning: edge cache not purged (no token in CLOUDFLARE_PURGE_TOKEN or the Keychain item ${PURGE_TOKEN_KEYCHAIN_SERVICE}); ${BY_HAND}`,
    };
  }
  try {
    const response = await fetchImpl(
      `https://api.cloudflare.com/client/v4/zones/${zoneId}/purge_cache`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ files: urls }),
        signal: AbortSignal.timeout(timeoutMs),
      },
    );
    const body = await response.json().catch(() => null);
    if (!response.ok || body?.success !== true) {
      const code = body?.errors?.[0]?.code;
      return {
        ok: false,
        message: `warning: edge cache purge returned ${response.status}${code ? ` (Cloudflare error ${code})` : ''}; ${BY_HAND}`,
      };
    }
    return { ok: true, message: `edge cache purged (${urls.length} homepage URLs)` };
  } catch (error) {
    const reason = error?.name === 'TimeoutError' ? 'timed out' : 'failed to connect';
    return { ok: false, message: `warning: edge cache purge ${reason}; ${BY_HAND}` };
  }
}
