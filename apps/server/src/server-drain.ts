import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  censusDeployGate,
  countDeployGatingRooms,
  type DeployGateCensus,
  type DrainCreate,
  mergeDeployGateCensus,
} from './deploy-gate.js';
import { recordRoomLifecycleAuditSafe } from './room-lifecycle-audit.js';
import { readJsonBody, writeJson } from './routes/lib.js';
import { clientIpForRateLimit, isDrainToken, isProductionLikeRuntime } from './server-policy.js';
import type { Room } from './server-types.js';
import {
  variantTenantActiveGameCount,
  variantTenantBroadcast,
  variantTenantDeployGateCensus,
} from './variant-tenant/registry.js';

export type { DrainCreate };

export type DrainController = {
  activeGameCount(): number;
  deployGateCensus(): DeployGateCensus;
  drainDeadlineMs(): number | null;
  restartPhase(): DrainPhase | null;
  // How the open window treats new games: 'hold' refuses them until live
  // games finish (the old drain), 'resume' only announces the restart and
  // lets every game through, relying on the shutdown pause (#1301).
  restartMode(): DrainMode | null;
  handleRequest(
    request: IncomingMessage,
    response: ServerResponse,
    pathname: string,
  ): Promise<void>;
  // A drain window is open (the "Update pending" / "restarting now" banner is
  // up). Not the same question as whether a create is refused: see
  // refusesCreate.
  isDraining(): boolean;
  // Whether a create of this kind gets 503 server_draining right now. Every
  // create route asks this, not isDraining (#559).
  refusesCreate(create?: DrainCreate): boolean;
  // A request the drain turned away (a 503 on a create route). Counted into the
  // drain's summary so a release that blocked players shows how many. clientKey
  // is the per-IP rate-limit key (clientIpForRateLimit): a client retrying
  // through the 503 (#478) sends many requests, so the summary also counts
  // distinct clients. The key stays in memory; only the count is written.
  noteRefusedCreate(pathname: string, clientKey: string): void;
  // SIGTERM arrived. Closes the open drain's summary as 'shutdown', or records
  // that the server went down with no drain at all.
  finalizeOnShutdown(): Promise<void>;
  // A POST the server is answering. The shutdown waits for the ones already in
  // flight before it returns, so a create that passed refusesCreate lands its
  // room before the pause walk (#1301).
  trackRequest(response: ServerResponse): void;
};

export type DrainControllerOptions = {
  drainWindowDefaultMs: number;
  drainWindowMaxMs: number;
  rooms: Map<string, Room>;
  // How long the shutdown waits for in-flight POSTs. Bounded well inside the
  // process's shutdown grace (10s by default), which also covers the pause walk
  // and the persistence flush.
  inFlightShutdownWaitMs?: number;
};

type DrainState = {
  phase: DrainPhase | null;
  mode: DrainMode | null;
  restartAt: number | null;
  // When the window stops on its own if no restart came. For a hold drain it
  // is restartAt. A restart notice counts down to the expected restart, which
  // a slow build can overrun, so it stays up RESUME_NOTICE_SLACK_MS longer.
  expiresAt: number | null;
  // Who asked for this drain. Set from the activating request so a cancel from
  // a DIFFERENT automated release cannot take it away: two sessions releasing
  // at once, where the first fails before pushing and runs its cleanup, used to
  // cancel the second session's drain and let it deploy into live games.
  owner: string | null;
};

// One drain from activation to its end, summarized as a single
// 'drain_summary' audit row. Everything else about a drain is a point event;
// this is the row that answers "what did that deploy cost players".
type DrainSession = {
  activatedAt: number;
  mode: DrainMode;
  windowMs: number;
  owner: string | null;
  activeGamesAtStart: number;
  peakActiveGames: number;
  committedAt: number | null;
  refusedCreates: number;
  refusedByRoute: Record<string, number>;
  refusedClientKeys: Set<string>;
  lapseTimer: ReturnType<typeof setTimeout> | null;
};

export type DrainOutcome = 'cancelled' | 'lapsed' | 'shutdown';

export type DrainSummaryPayload = {
  outcome: DrainOutcome;
  mode: DrainMode;
  activatedAt: number;
  endedAt: number;
  durationMs: number;
  windowMs: number;
  owner: string | null;
  committed: boolean;
  commitWaitMs: number | null;
  activeGamesAtStart: number;
  peakActiveGames: number;
  activeGamesAtEnd: number;
  refusedCreates: number;
  // Distinct clients behind refusedCreates. Absent from summaries written
  // before 2026-12-13.
  refusedClients: number;
  refusedByRoute: Record<string, number>;
};

// Route key for the refused-create tally: the path with ids collapsed, so the
// payload stays a handful of keys however many rooms were asked for.
export function refusedRouteKey(pathname: string): string {
  return pathname
    .split('/')
    .map((segment) => (/\d/.test(segment) && segment.length > 8 ? ':id' : segment))
    .join('/');
}

export function drainSummaryPayload(
  session: Omit<DrainSession, 'lapseTimer'>,
  outcome: DrainOutcome,
  endedAt: number,
  activeGamesAtEnd: number,
): DrainSummaryPayload {
  return {
    outcome,
    mode: session.mode,
    activatedAt: session.activatedAt,
    endedAt,
    durationMs: endedAt - session.activatedAt,
    windowMs: session.windowMs,
    owner: session.owner,
    committed: session.committedAt !== null,
    commitWaitMs: session.committedAt === null ? null : session.committedAt - session.activatedAt,
    activeGamesAtStart: session.activeGamesAtStart,
    peakActiveGames: Math.max(session.peakActiveGames, activeGamesAtEnd),
    activeGamesAtEnd,
    refusedCreates: session.refusedCreates,
    refusedClients: session.refusedClientKeys.size,
    refusedByRoute: session.refusedByRoute,
  };
}

export type DrainPhase = 'pending' | 'restarting';
export type DrainMode = 'hold' | 'resume';

// How long a restart notice outlives its countdown before it clears itself.
// The countdown is the release's estimate of the deploy (push to new revision,
// about four minutes on 2026-11-30 to 12-02); a slow build overruns it, and
// the notice should still be up when the restart lands.
export const RESUME_NOTICE_SLACK_MS = 5 * 60_000;

const drainRateLimit = 10;
const drainRateWindowMs = 60_000;

export function createDrainController(options: DrainControllerOptions): DrainController {
  const drainState: DrainState = {
    phase: null,
    mode: null,
    restartAt: null,
    expiresAt: null,
    owner: null,
  };
  const drainRateBuckets = new Map<string, number[]>();
  let session: DrainSession | null = null;
  let shuttingDown = false;
  const inFlight = new Set<Promise<void>>();
  const inFlightShutdownWaitMs = options.inFlightShutdownWaitMs ?? 3_000;

  function trackRequest(response: ServerResponse): void {
    let done: Promise<void> | null = null;
    done = new Promise<void>((resolve) => {
      response.once('close', () => {
        if (done) inFlight.delete(done);
        resolve();
      });
    });
    inFlight.add(done);
  }

  async function waitForInFlight(): Promise<void> {
    const pending = [...inFlight];
    if (pending.length === 0) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const bound = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), inFlightShutdownWaitMs);
      timer.unref?.();
    });
    const outcome = await Promise.race([Promise.all(pending).then(() => 'done' as const), bound]);
    if (timer) clearTimeout(timer);
    if (outcome === 'timeout') {
      console.warn(
        JSON.stringify({
          level: 'warn',
          kind: 'shutdown_in_flight_requests_timeout',
          pending: inFlight.size,
          waitedMs: inFlightShutdownWaitMs,
          at: Date.now(),
        }),
      );
    }
  }

  async function closeSession(outcome: DrainOutcome, endedAt: number): Promise<void> {
    const closing = session;
    if (!closing) return;
    session = null;
    if (closing.lapseTimer) clearTimeout(closing.lapseTimer);
    const payload = drainSummaryPayload(closing, outcome, endedAt, activeGameCount());
    console.log(JSON.stringify({ level: 'info', kind: 'drain_summary', ...payload, at: endedAt }));
    await recordRoomLifecycleAuditSafe({ kind: 'drain_summary', atMs: endedAt, payload });
  }

  // The deadline passed with no restart: the drain stops refusing games on its
  // own (isDraining reads the clock), but nothing told the clients, so every
  // open tab kept its "Update pending" banner until a reload. Say so, and
  // close the summary as lapsed.
  function armLapse(forSession: DrainSession, expiresAt: number): void {
    forSession.lapseTimer = setTimeout(
      () => {
        if (session !== forSession) return;
        clearDrainState();
        broadcastDrainCancel(options.rooms);
        void closeSession('lapsed', Date.now());
      },
      Math.max(0, expiresAt - Date.now()),
    );
    forSession.lapseTimer.unref?.();
  }

  function noteRefusedCreate(pathname: string, clientKey: string): void {
    if (!session) return;
    session.refusedCreates += 1;
    session.refusedClientKeys.add(clientKey);
    const key = refusedRouteKey(pathname);
    session.refusedByRoute[key] = (session.refusedByRoute[key] ?? 0) + 1;
  }

  async function finalizeOnShutdown(): Promise<void> {
    // From here on every create is refused, drain or not. The shutdown pauses
    // the rooms that exist when it starts; a room created after that walk
    // would keep a running clock into the restart. The refusal is the same
    // 503 server_draining the client already retries through (#478).
    shuttingDown = true;
    // A create that passed the gate just before this line is still awaiting
    // its insert. Without a hold (#1301) that is a normal moment, not a rare
    // one: wait for the POSTs already in flight, bounded, so their rooms exist
    // when the caller walks the rooms to pause them.
    await waitForInFlight();
    if (session) {
      await closeSession('shutdown', Date.now());
      return;
    }
    // No drain open: a plain push, a crash-restart, or Railway moving the
    // container. Worth its own row, since nothing held the deploy for games.
    const activeGames = activeGameCount();
    console.log(
      JSON.stringify({
        level: 'warn',
        kind: 'shutdown_without_drain',
        activeGames,
        at: Date.now(),
      }),
    );
    await recordRoomLifecycleAuditSafe({
      kind: 'shutdown_without_drain',
      atMs: Date.now(),
      payload: { activeGames, rooms: options.rooms.size },
    });
  }

  function clearDrainState(): void {
    drainState.phase = null;
    drainState.mode = null;
    drainState.restartAt = null;
    drainState.expiresAt = null;
    drainState.owner = null;
  }

  function isDraining(): boolean {
    return drainState.expiresAt !== null && drainState.expiresAt > Date.now();
  }

  // Creates are refused only while the drain is still waiting for live games.
  // Once the count has reached zero and the restart is committed (the
  // "restarting now" notice), the remaining minutes are the build of the
  // pushed commit, and refusing creates then protected nobody (#559 step 1).
  // A game made in that window is an ordinary live room: the shutdown pauses
  // it with every other room and the new build resumes it, and the release
  // does not look at the count again after the commit.
  //
  // A resumable PvE create is let through for the whole drain (step 2).
  //
  // A restart notice (mode 'resume', #1301) refuses only a bot game the
  // restart cannot resume (create.nonResumablePve): every other live room is
  // paused at shutdown and resumed on the new build, so the release no longer
  // waits for games and players can start one up to the moment of the stop.
  function refusesCreate(create: DrainCreate = {}): boolean {
    if (shuttingDown) return true;
    if (!isDraining()) return false;
    if (drainState.mode === 'resume') return create.nonResumablePve === true;
    if (drainState.phase === 'restarting') return false;
    return create.resumablePve !== true;
  }

  function drainDeadlineMs(): number | null {
    return isDraining() ? drainState.restartAt : null;
  }

  function restartPhase(): DrainPhase | null {
    return isDraining() ? drainState.phase : null;
  }

  function restartMode(): DrainMode | null {
    return isDraining() ? drainState.mode : null;
  }

  // Number of rooms a deploy would actually interrupt, across the chess map AND
  // every registered variant tenant. Used by safe deploys and
  // /api/server-status to gate deploys behind a drain window. Without the
  // tenant sum, a live DMX game is invisible to the gate and a
  // deploy can land mid-game.
  //
  // The predicate lives in deploy-gate.ts, shared with the tenant side. This
  // half used to count any unpaused playing room, so a chess correspondence
  // game or an abandoned open tab pinned the count above zero indefinitely.
  // Since safe-deploy BLOCKS when its window expires with games still active,
  // that made releases impossible rather than merely slow.
  function activeGameCount(): number {
    const count = variantTenantActiveGameCount() + countDeployGatingRooms(options.rooms.values());
    // safe-deploy reads this through /api/server-status every 30s, so the
    // open drain's peak is sampled on the same beat the release watches.
    if (session && count > session.peakActiveGames) session.peakActiveGames = count;
    return count;
  }

  // The same walk, keeping what was skipped and why, so a stalled deploy (or a
  // gate that reads suspiciously empty) is diagnosable from /api/server-status
  // instead of by guessing. Aggregate counts only: no room ids, no seats.
  function deployGateCensus(): DeployGateCensus {
    const now = Date.now();
    return mergeDeployGateCensus(
      censusDeployGate(options.rooms.values(), now),
      variantTenantDeployGateCensus(now),
    );
  }

  function drainRateAllowed(ip: string): boolean {
    const now = Date.now();
    const bucket = drainRateBuckets.get(ip) ?? [];
    const fresh = bucket.filter((t) => now - t < drainRateWindowMs);
    if (fresh.length >= drainRateLimit) {
      drainRateBuckets.set(ip, fresh);
      return false;
    }
    fresh.push(now);
    drainRateBuckets.set(ip, fresh);
    return true;
  }

  async function handleRequest(
    request: IncomingMessage,
    response: ServerResponse,
    pathname: string,
  ): Promise<void> {
    if (request.method !== 'POST') {
      writeJson(response, 405, { error: 'method_not_allowed' });
      return;
    }
    const ip = clientIpForRateLimit(request);
    if (!drainRateAllowed(ip)) {
      writeJson(response, 429, { error: 'rate_limited' });
      return;
    }
    // Token check: only validate in production-like runtimes so local dev
    // doesn't require setting MISTBOARD_DRAIN_TOKEN.
    if (isProductionLikeRuntime() && !isDrainToken(bearerToken(request))) {
      writeJson(response, 401, { error: 'unauthorized' });
      return;
    }

    if (pathname === '/admin/drain/cancel') {
      const cancelBody = await readJsonBody(request);
      const claimant = typeof cancelBody.owner === 'string' ? cancelBody.owner : null;
      // A caller that names an owner is an automated release cleaning up after
      // itself, and it may only cancel its own drain. A caller that names none
      // is a human at a terminal (the documented `/admin/drain/cancel` escape
      // hatch), who is allowed to cancel anything: the point of an escape hatch
      // is that it opens when the automation is what went wrong.
      const owner = drainState.owner;
      if (claimant !== null && owner !== null && claimant !== owner) {
        writeJson(response, 409, { error: 'drain_owned_by_another', owner });
        return;
      }
      const wasActive = isDraining();
      const hadDrain = drainState.phase !== null;
      const cancelledAt = Date.now();
      const restartAt = drainState.restartAt;
      const phase = drainState.phase;
      const mode = drainState.mode;
      clearDrainState();
      if (hadDrain) broadcastDrainCancel(options.rooms);
      await recordRoomLifecycleAuditSafe({
        kind: 'drain_cancelled',
        atMs: cancelledAt,
        payload: {
          wasActive,
          hadDrain,
          phase,
          mode,
          restartAt,
          owner,
          claimant,
          rooms: options.rooms.size,
          activeGames: activeGameCount(),
        },
      });
      console.log(
        JSON.stringify({
          level: 'info',
          kind: 'drain_cancelled',
          owner,
          claimant,
          override: claimant === null && owner !== null,
          at: cancelledAt,
        }),
      );
      await closeSession('cancelled', cancelledAt);
      writeJson(response, 200, { ok: true, draining: false });
      return;
    }

    const body = await readJsonBody(request);
    if (body.phase === 'restarting') {
      if (!isDraining()) {
        writeJson(response, 409, { error: 'drain_not_active' });
        return;
      }
      const idempotent = drainState.phase === 'restarting';
      const activeGames = activeGameCount();
      // A repeat commit stays a 200: once committed, creates are open again,
      // so games made since are expected and paused at shutdown like any
      // other. Re-checking the count here would turn them into a 409 and put
      // a committed release back into a wait for games it already let in.
      // A restart notice never waited for the count, so it commits as is.
      if (!idempotent && activeGames !== 0 && drainState.mode !== 'resume') {
        writeJson(response, 409, { error: 'active_games_remaining', activeGames });
        return;
      }
      drainState.phase = 'restarting';
      if (!idempotent) broadcastRestartNow(options.rooms, drainState.mode);
      const committedAt = Date.now();
      if (session && session.committedAt === null) session.committedAt = committedAt;
      await recordRoomLifecycleAuditSafe({
        kind: 'drain_restart_committed',
        atMs: committedAt,
        payload: {
          restartAt: drainState.restartAt,
          rooms: options.rooms.size,
          activeGames,
          idempotent,
        },
      });
      console.log(
        JSON.stringify({
          level: 'info',
          kind: 'drain_restart_committed',
          restartAt: drainState.restartAt,
          idempotent,
          at: committedAt,
        }),
      );
      writeJson(response, 200, {
        ok: true,
        draining: true,
        phase: drainState.phase,
        restartAt: drainState.restartAt,
        idempotent,
        // What the hold cost so far, for the release's own end-of-run line:
        // creates are refused only before the commit, so these are final.
        commitWaitMs:
          session?.committedAt != null ? session.committedAt - session.activatedAt : null,
        refusedCreates: session ? session.refusedCreates : null,
        refusedClients: session ? session.refusedClientKeys.size : null,
      });
      return;
    }

    // /admin/drain: idempotent activation. If already draining, return the
    // existing deadline rather than extending it.
    if (isDraining()) {
      writeJson(response, 200, {
        ok: true,
        draining: true,
        phase: drainState.phase,
        mode: drainState.mode,
        restartAt: drainState.restartAt,
        owner: drainState.owner,
        idempotent: true,
      });
      return;
    }

    const mode: DrainMode = body.mode === 'resume' ? 'resume' : 'hold';
    if (body.mode !== undefined && body.mode !== 'resume' && body.mode !== 'hold') {
      writeJson(response, 400, { error: 'invalid_mode' });
      return;
    }

    const requestedWindowMs =
      typeof body.windowMs === 'number'
        ? body.windowMs
        : typeof body.windowMinutes === 'number'
          ? body.windowMinutes * 60_000
          : options.drainWindowDefaultMs;
    if (!Number.isFinite(requestedWindowMs) || requestedWindowMs <= 0) {
      writeJson(response, 400, { error: 'invalid_window' });
      return;
    }
    const windowMs = Math.min(requestedWindowMs, options.drainWindowMaxMs);
    const activatedAt = Date.now();
    drainState.phase = 'pending';
    drainState.mode = mode;
    drainState.restartAt = activatedAt + windowMs;
    drainState.expiresAt =
      mode === 'resume' ? drainState.restartAt + RESUME_NOTICE_SLACK_MS : drainState.restartAt;
    drainState.owner = typeof body.owner === 'string' ? body.owner : null;
    // A lapsed-but-unclosed session cannot exist (the lapse timer closes it),
    // so any session here is stale state from a drain that ended some other
    // way; close it before opening the next.
    await closeSession('lapsed', activatedAt);
    const activeAtStart = activeGameCount();
    session = {
      activatedAt,
      mode,
      windowMs,
      owner: drainState.owner,
      activeGamesAtStart: activeAtStart,
      peakActiveGames: activeAtStart,
      committedAt: null,
      refusedCreates: 0,
      refusedByRoute: {},
      refusedClientKeys: new Set(),
      lapseTimer: null,
    };
    armLapse(session, drainState.expiresAt);
    broadcastDrainSchedule(options.rooms, drainState.restartAt, mode);
    await recordRoomLifecycleAuditSafe({
      kind: 'drain_activated',
      atMs: activatedAt,
      payload: {
        mode,
        windowMs,
        restartAt: drainState.restartAt,
        requestedWindowMs,
        owner: drainState.owner,
        rooms: options.rooms.size,
        activeGames: activeGameCount(),
      },
    });
    console.log(
      JSON.stringify({
        level: 'info',
        kind: 'drain_activated',
        mode,
        windowMs,
        restartAt: drainState.restartAt,
        at: activatedAt,
      }),
    );
    writeJson(response, 200, {
      ok: true,
      draining: true,
      phase: drainState.phase,
      mode,
      restartAt: drainState.restartAt,
      owner: drainState.owner,
      idempotent: false,
    });
  }

  return {
    activeGameCount,
    deployGateCensus,
    drainDeadlineMs,
    finalizeOnShutdown,
    trackRequest,
    handleRequest,
    isDraining,
    noteRefusedCreate,
    refusesCreate,
    restartMode,
    restartPhase,
  };
}

function bearerToken(request: IncomingMessage): string | undefined {
  const authorization = Array.isArray(request.headers.authorization)
    ? request.headers.authorization[0]
    : request.headers.authorization;
  return authorization?.startsWith('Bearer ') ? authorization.slice('Bearer '.length) : undefined;
}

// Broadcast restart phase changes to every connected WS client, both chess
// rooms and every registered variant tenant's rooms. Stand-alone messages
// avoid waking every game's snapshot-broadcast path.
// `mode` rides along only for a restart notice. A client that predates it
// reads the message as the old pending drain, which is the safe reading.
function broadcastDrainSchedule(
  rooms: Map<string, Room>,
  restartAt: number,
  mode: DrainMode,
): void {
  const message = JSON.stringify({
    type: 'server_restart_scheduled',
    phase: 'pending',
    restartAt,
    ...(mode === 'resume' ? { mode } : {}),
  });
  sendDrainMessage(rooms, message);
}

function broadcastRestartNow(rooms: Map<string, Room>, mode: DrainMode | null): void {
  sendDrainMessage(
    rooms,
    JSON.stringify({
      type: 'server_restart_scheduled',
      phase: 'restarting',
      ...(mode === 'resume' ? { mode } : {}),
    }),
  );
}

function broadcastDrainCancel(rooms: Map<string, Room>): void {
  sendDrainMessage(rooms, JSON.stringify({ type: 'server_restart_cancelled' }));
}

function sendDrainMessage(rooms: Map<string, Room>, message: string): void {
  for (const room of rooms.values()) {
    for (const client of room.clients) {
      try {
        client.socket.send(message);
      } catch {
        /* socket closed */
      }
    }
  }
  variantTenantBroadcast(message);
}
