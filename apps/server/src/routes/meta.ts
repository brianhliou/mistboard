import type { IncomingMessage, ServerResponse } from 'node:http';
import { getBuildInfo } from '../build-info.js';
import { countCurrentGames } from '../current-games.js';
import { buildDeployHistory, DEPLOY_HISTORY_KINDS } from '../deploy-history.js';
import { correspondenceRatedEnabled, darkXiangqiEnabled, ratedEnabled } from '../feature-flags.js';
import type { FlairKey } from '../flair.js';
import { collectLiveRoomStats, type LiveRoomStats } from '../live-room-stats.js';
import * as persistence from '../persistence.js';
import { onlinePresence, type PresenceEntry, refreshPresence } from '../presence.js';
import { getCachedPublicStats } from '../public-stats-cache.js';
import { PUBLIC_RATING_TIME_CLASS } from '../rating-buckets.js';
import { readEventLoopLagMs } from '../server-event-loop-lag.js';
import { getProxyTrustWarning, pingCorsAllowOrigin } from '../server-policy.js';
import { getCachedSiteTotals } from '../site-counters.js';
import { aggregateEnginePoolStats } from '../uci-engine-harness.js';
import {
  getVariantOrder,
  VARIANT_ORDER_WINDOW_DAYS,
  type VariantOrderResponse,
} from '../variant-order.js';
import { viewerCountryCookieUpdate, viewerCountryFromRequest } from '../viewer-country.js';
import {
  type HttpApiContext,
  isHttpAdminAuthorized,
  isHttpAdminSession,
  requireMethod,
  requirePersistence,
  writeJson,
} from './lib.js';

export async function tryHandle(
  ctx: HttpApiContext,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  parsedUrl: URL,
): Promise<boolean> {
  if (pathname === '/api/server-status') {
    if (!requireMethod(request, response, 'GET')) return true;
    writeJson(response, 200, {
      restartAt: ctx.drainDeadlineMs(),
      restartPhase: ctx.restartPhase?.() ?? null,
      // 'resume' when the window is a restart notice that refuses no game
      // (#1301); 'hold' for the old drain. Null with no window open.
      restartMode: ctx.restartMode?.() ?? null,
      activeGames: ctx.activeGameCount(),
      // Why the gate reads what it reads: `gating` is activeGames restated, and
      // the rest are the rooms a deploy is free to restart under (paused,
      // correspondence, long-idle, already finished). A release that stalls is
      // then a readable number rather than a mystery. Aggregate only.
      deployGate: ctx.deployGateCensus?.() ?? null,
      build: getBuildInfo(),
      darkXiangqiEnabled: darkXiangqiEnabled(),
      ratedEnabled: ratedEnabled(),
      correspondenceRatedEnabled: correspondenceRatedEnabled(),
      proxyTrust: getProxyTrustWarning(),
      // Web-side in-process UCI engine-pool saturation (#203): the leading signal for
      // the non-fog engine-service split, visible before it sheds load as timeouts.
      enginePools: aggregateEnginePoolStats(),
      // Open broadcast SSE streams: how many people are watching a tournament
      // right now, plus the UTC day's and the boot's peak. Runtime counters only.
      broadcastViewers: ctx.broadcastViewers?.() ?? null,
    });
    return true;
  }

  // The second path is the same answer for scripts/edge-latency-probe.mjs:
  // Globalping only probes a custom path without a token when its last part
  // starts with `globalping-` (#1494).
  if (pathname === '/api/ping' || pathname === '/api/globalping-ping') {
    if (!requireMethod(request, response, 'GET')) return true;
    // Round-trip probe for the account dropdown's connection footer. The client
    // times the request for PING; `lagMs` is the server's event-loop lag for the
    // SERVER readout. Kept trivially cheap (no DB, no allocations) and no-store
    // so it measures live latency rather than a cached response. The dropdown
    // calls it on the socket host, not the page's origin, so the site's own
    // origins may read it cross-origin (a simple GET, no preflight, no
    // credentials).
    const allowOrigin = pingCorsAllowOrigin(request.headers.origin, request.headers.host);
    writeJson(
      response,
      200,
      { now: Date.now(), lagMs: readEventLoopLagMs() },
      {
        'cache-control': 'no-store',
        vary: 'Origin',
        ...(allowOrigin ? { 'access-control-allow-origin': allowOrigin } : {}),
      },
    );
    return true;
  }

  if (pathname === '/api/viewer-country') {
    if (!requireMethod(request, response, 'GET')) return true;
    // The country cookie for a page that went out without one: the logged-out
    // homes, which the edge caches for everyone (#1336). index.html's head
    // script asks only when the browser has no mb_cc. Private and no-store,
    // since the answer is this visitor's; no database, so it lands well before
    // the app boots. Never edge-cache this route.
    const setCookie = viewerCountryCookieUpdate(request);
    writeJson(
      response,
      200,
      { country: viewerCountryFromRequest(request) },
      {
        'cache-control': 'private, no-store',
        ...(setCookie ? { 'set-cookie': setCookie } : {}),
      },
    );
    return true;
  }

  if (pathname === '/api/admin/lifecycle') {
    if (!requireMethod(request, response, 'GET')) return true;
    if (!isHttpAdminAuthorized(request)) {
      writeJson(response, 401, { error: 'unauthorized' });
      return true;
    }
    if (!requirePersistence(response)) return true;

    const limit = parseLimit(parsedUrl.searchParams.get('limit'));
    const roomId = parsedUrl.searchParams.get('roomId')?.trim() || null;
    if (roomId) {
      writeJson(response, 200, {
        timeline: await persistence.getRoomLifecycleTimeline(roomId, { auditLimit: limit }),
      });
      return true;
    }

    writeJson(response, 200, {
      audit: await persistence.listRoomLifecycleAudit({ limit }),
    });
    return true;
  }

  if (pathname === '/api/live-stats') {
    if (!requireMethod(request, response, 'GET')) return true;
    const now = Date.now();
    const stats = collectLiveRoomStats(ctx, now);
    // Active correspondence games are durable and may have nobody connected, so
    // the count takes their index as well as the rooms in memory.
    let correspondenceRoomIds: string[] = [];
    if (persistence.isInitialized()) {
      try {
        correspondenceRoomIds = await persistence.listActiveCorrespondenceRoomIds();
      } catch {
        // Best-effort; fall back to the rooms in memory.
      }
    }
    const playing = countCurrentGames(ctx, now, correspondenceRoomIds);
    // playingBySpec stays live-only: a correspondence game nobody has open is
    // in play but has no one at the board, which is what the per-variant
    // "N playing" on the homepage claims.
    // The homepage counters poll this endpoint, so the durable totals ride
    // along from a shared cache (site-counters.ts) instead of a second fetch.
    // Null without a database or before the first read succeeds.
    const totals = persistence.isInitialized() ? await getCachedSiteTotals() : null;
    writeJson(response, 200, {
      playing,
      online: stats.onlineIdentities.size,
      // The homepage "N players online" line, which links to /player: the
      // same people that page lists (publicOnlinePresence) plus its
      // "+N anonymous online" line. `online` above is the admin room-socket
      // census and counts spectating accounts only while
      // a room is open, so it is not this number.
      playersOnline: publicOnlinePresence(stats, now).length + stats.anonymousOnline,
      playingBySpec: stats.playingBySpec,
      totalCompletedGames: totals?.totalCompletedGames ?? null,
      last30dCompletedGames: totals?.last30dCompletedGames ?? null,
    });
    return true;
  }

  if (pathname === '/api/play/variant-order') {
    if (!requireMethod(request, response, 'GET')) return true;
    // Homepage play panel order (variant-order.ts). Best-effort like the
    // correspondence fold above: a failed read returns an empty order, which
    // the client treats as "keep your own", and is not cached.
    let body: VariantOrderResponse;
    try {
      body = await getVariantOrder();
    } catch {
      body = {
        order: [],
        windowDays: VARIANT_ORDER_WINDOW_DAYS,
        computedAt: new Date().toISOString(),
      };
    }
    writeJson(response, 200, body, { 'cache-control': 'public, max-age=600' });
    return true;
  }

  if (pathname === '/api/players/online') {
    if (!requireMethod(request, response, 'GET')) return true;
    const now = Date.now();
    const stats = collectLiveRoomStats(ctx);
    const visible = publicOnlinePresence(stats, now);
    const listed = visible.slice(0, ONLINE_PLAYERS_LIMIT);
    // One representative rating per player (their best blitz pool) and their
    // flair, the avatar the inbox draws (#1429). Both are decoration here, so
    // the endpoint stays available without a database. Flair is read through
    // linkableFlairs, the gate every flair read uses.
    const listedIds = listed.map((entry) => entry.userId);
    const [ratings, flairs] = persistence.isInitialized()
      ? await Promise.all([
          persistence.getBestRatings(listedIds, PUBLIC_RATING_TIME_CLASS),
          persistence.linkableFlairs(listedIds),
        ])
      : [new Map<string, persistence.BestRatingEntry>(), new Map<string, FlairKey>()];
    const champions = persistence.isInitialized() ? await persistence.getChampions() : [];
    const players = listed.map((entry) => ({
      handle: entry.handle,
      displayName: entry.displayName,
      title: entry.title,
      flair: flairs.get(entry.userId) ?? null,
      rating: ratings.get(entry.userId) ?? null,
      playing: stats.playingUserIds.has(entry.userId),
      champions: persistence.championsForUser(champions, entry.userId, entry.handle),
    }));
    writeJson(
      response,
      200,
      { players, count: visible.length, anonymousOnline: stats.anonymousOnline },
      { 'cache-control': 'no-store' },
    );
    return true;
  }

  if (pathname === '/api/stats/public') {
    if (!requireMethod(request, response, 'GET')) return true;
    if (!requirePersistence(response)) return true;
    // Cached server-side (public-stats-cache.ts): the aggregates take seconds.
    const stats = await getCachedPublicStats();
    if (!stats) {
      writeJson(response, 503, { error: 'stats_unavailable' });
      return true;
    }
    writeJson(response, 200, stats, { 'cache-control': 'public, max-age=300' });
    return true;
  }

  if (pathname === '/api/stats') {
    if (!requireMethod(request, response, 'GET')) return true;
    // Canonical durable totals (accounts/games), unlike the in-memory
    // /api/live-stats. Admin-gated two ways: the debug token for script
    // callers, and an admin session for the /metrics page, which fetches this
    // with a cookie. Token-only was a silent hole: in prod the admin page got
    // a 401 here, fell back to the public view, and dropped the account count,
    // the online count, the result breakdown and the bot-vs-bot row with no
    // error anywhere.
    if (!isHttpAdminAuthorized(request) && !(await isHttpAdminSession(request))) {
      writeJson(response, 401, { error: 'unauthorized' });
      return true;
    }
    if (!requirePersistence(response)) return true;
    writeJson(response, 200, await persistence.getSiteStats());
    return true;
  }

  if (pathname === '/api/stats/admin/variant-outcomes') {
    if (!requireMethod(request, response, 'GET')) return true;
    // Same gate as /api/stats/admin. Apart from it because it is slow: the
    // Play tab draws without it and fills the table in when it arrives.
    if (!isHttpAdminAuthorized(request) && !(await isHttpAdminSession(request))) {
      writeJson(response, 401, { error: 'unauthorized' });
      return true;
    }
    if (!requirePersistence(response)) return true;
    writeJson(response, 200, await persistence.getCurrentVariantOutcomes(), {
      'cache-control': 'no-store',
    });
    return true;
  }

  if (pathname === '/api/stats/admin') {
    if (!requireMethod(request, response, 'GET')) return true;
    // Same gate as /api/stats. The /metrics page's weekly series: human-only
    // players and games, the engagement surfaces, and the engine/corpus modes
    // kept in their own block (docs-private/metrics-roadmap.md).
    if (!isHttpAdminAuthorized(request) && !(await isHttpAdminSession(request))) {
      writeJson(response, 401, { error: 'unauthorized' });
      return true;
    }
    if (!requirePersistence(response)) return true;
    writeJson(response, 200, await persistence.getCurrentAdminMetrics(), {
      'cache-control': 'no-store',
    });
    return true;
  }

  if (pathname === '/api/admin/deploys') {
    if (!requireMethod(request, response, 'GET')) return true;
    // Same gate as /api/stats/admin: the /metrics page reads it with a cookie.
    if (!isHttpAdminAuthorized(request) && !(await isHttpAdminSession(request))) {
      writeJson(response, 401, { error: 'unauthorized' });
      return true;
    }
    if (!requirePersistence(response)) return true;
    const rows = await persistence.listRoomLifecycleAuditByKinds(
      DEPLOY_HISTORY_KINDS,
      Date.now() - DEPLOY_HISTORY_WINDOW_MS,
    );
    writeJson(
      response,
      200,
      { deploys: buildDeployHistory(rows).slice(0, DEPLOY_HISTORY_LIMIT) },
      { 'cache-control': 'no-store' },
    );
    return true;
  }

  return false;
}

const DEPLOY_HISTORY_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const DEPLOY_HISTORY_LIMIT = 30;

// Cap on the online-players listing; `count` still reports the full total.
const ONLINE_PLAYERS_LIMIT = 50;

// The public online set /player lists, sorted by handle: every non-private
// account seen within the presence TTL. Shared with /api/live-stats so the
// homepage count and the page it links to agree.
function publicOnlinePresence(stats: LiveRoomStats, now: number): PresenceEntry[] {
  // Presence is fed by session resolution (see account-session.ts), which a
  // player deep in a long game may not have hit for longer than the TTL. An
  // open room socket is live presence by definition, so re-touch every
  // connected account across the legacy room map and all tenant room maps.
  for (const identity of stats.onlineIdentities) {
    if (identity.startsWith('u:')) refreshPresence(identity.slice(2), now);
  }
  return onlinePresence(now).sort((a, b) => a.handle.localeCompare(b.handle));
}

function parseLimit(value: string | null): number {
  if (!value) return 100;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed)) return 100;
  return Math.min(Math.max(parsed, 1), 500);
}
