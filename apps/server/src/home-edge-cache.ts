// The logged-out homes are cached at Cloudflare's edge (#1336, decided
// 2026-12-12; tracking #1408).
//
// /, /zh-hans and /zh-hant are static files baked at build
// (apps/web/scripts/prerender-articles.mjs): no per-request injection, no
// signed-in markup, locale from the path alone, and every live part (games,
// counts, lobby, the account) is fetched by the client. So one copy serves
// every logged-out visitor, and an edge copy turns a China first byte of ~900 ms
// (p75, through the Railway origin) into an edge hit.
//
// The edge holds it five minutes (s-maxage); a browser revalidates each time
// (max-age=0), so a deploy's purge reaches it at once. The page sets no cookie:
// the country cookie comes from /api/viewer-country instead (viewer-country.ts).
// A request carrying the session cookie gets a private, uncacheable answer. The
// Cloudflare cache rule also bypasses on that cookie, so this is the origin's
// half of the same rule and either side alone keeps a signed-in page out of the
// shared cache. The rule and the purge-on-deploy step are on #1336.

import type { IncomingMessage } from 'node:http';
import { accountSessionCookieName } from './account-session.js';

export const EDGE_CACHED_HOME_PATHS: ReadonlySet<string> = new Set(['/', '/zh-hans', '/zh-hant']);

export const LOGGED_OUT_HOME_CACHE_CONTROL =
  'public, max-age=0, s-maxage=300, stale-while-revalidate=60';
export const SIGNED_IN_HOME_CACHE_CONTROL = 'private, no-cache';

// Any session cookie counts, valid or not: the edge rule cannot tell either, and
// a stale cookie costing one uncached page is the safe way round.
export function carriesAccountSession(request: Pick<IncomingMessage, 'headers'>): boolean {
  for (const part of (request.headers.cookie ?? '').split(';')) {
    if (part.trim().split('=', 1)[0] === accountSessionCookieName) return true;
  }
  return false;
}

export type HomeCachePolicy = 'edge' | 'private' | null;

// 'edge' for a logged-out request for a home, 'private' for a signed-in one,
// null for any other path.
export function homeCachePolicy(
  request: Pick<IncomingMessage, 'headers'>,
  pathname: string,
): HomeCachePolicy {
  if (!EDGE_CACHED_HOME_PATHS.has(pathname)) return null;
  return carriesAccountSession(request) ? 'private' : 'edge';
}

export function homeCacheControl(policy: Exclude<HomeCachePolicy, null>): string {
  return policy === 'edge' ? LOGGED_OUT_HOME_CACHE_CONTROL : SIGNED_IN_HOME_CACHE_CONTROL;
}
