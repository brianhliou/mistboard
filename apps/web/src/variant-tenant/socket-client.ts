/**
 * Generic live-room WebSocket client — the single connection state machine for
 * every live surface: the self-contained tenant clients (Dark Xiangqi,
 * jieqi, banqi) and, since the P2 web convergence, the chess/DMX liveState shell
 * (live-socket.ts is now a thin frame-application adapter over this client).
 *
 * Owns everything connection-shaped and tenant-agnostic: the connection state
 * machine (connecting/connected/disconnected/reconnecting/displaced/rejected
 * with the server's close-code semantics), exponential-backoff reconnects with
 * send-triggered recovery, the staged reconnect-notice tiers, the seat-token
 * subprotocol attach + persistence on hello, rematch:redirect token hand-off +
 * navigation, event-appended sequence-gap detection with snapshot:request
 * resync, pong latency tracking with throttled latency-sample reporting, the
 * server-restart drain banner messages, and the ping loop. Frame APPLICATION
 * stays tenant-owned through the apply* hooks; `render` is invoked after every
 * state change exactly where the pre-extraction clients re-rendered.
 */

import { track } from '../analytics.js';
import { createCorrespondenceRoom } from '../correspondence-room.js';
import {
  clientIdForRoom,
  deviceIdForBrowser,
  isTokenSeat,
  resolveWebSocketBaseUrls,
  SOCKET_HOST_SESSION_KEY,
  seatTokenForRoom,
  writeSeatTokenForRoom,
} from '../live-state.js';
import {
  clearRestartingBanner,
  restartBannerModeFrom,
  setRestartBanner,
} from '../restart-banner.js';

export type TenantConnectionState =
  | 'connecting'
  | 'connected'
  | 'disconnected'
  | 'reconnecting'
  | 'displaced'
  | 'rejected';

// How prominently a mid-game reconnect is surfaced. A dropped socket reconnects
// on its own in well under a second most of the time, so the UI is staged
// rather than flashing a full notice on every blip: 'none' = stay silent during
// the grace window, 'dot' = a subtle own-presence cue, 'banner' = the full
// notice once retries have genuinely been failing. The two timers are anchored
// to the *first* drop of an outage (startNoticeTiers is a no-op while a window
// is already open), so reconnect churn doesn't keep resetting the clock.
export type TenantNoticeTier = 'none' | 'dot' | 'banner';

// The generic slice of a hello/snapshot/event-appended frame the client reads;
// tenants cast to their full frame type inside the apply hooks.
export type TenantSocketFrame = {
  type: 'hello' | 'snapshot' | 'event-appended';
  clientId?: string;
  seatToken?: string;
  seat?: unknown;
  seq?: number;
  // Hello only: why a spectator holds no seat when signing in would give it one
  // (a signed-out friend watching a waiting correspondence room).
  seatRefusal?: string;
};

type TenantServerMessage =
  | TenantSocketFrame
  | { type: 'pong'; at: number; serverAt?: number }
  | { type: 'rematch:state' }
  | { type: 'rematch:redirect'; url: string; roomId: string; seat: unknown; seatToken: string }
  | {
      type: 'server_restart_scheduled';
      phase?: 'pending' | 'restarting';
      restartAt?: number;
      mode?: 'hold' | 'resume';
    }
  | { type: 'server_restart_cancelled' };

export type TenantSocketClientOptions = {
  room: string;
  // Full socket URL override for shells that carry extra query params (dev
  // flags, variant, gameSpecId). Default: base URL + room + stored client id.
  socketUrl?: string;
  // The same, as an ordered host list (primary first, then the fallback
  // origin); takes precedence over socketUrl. Default: every base URL from
  // resolveWebSocketBaseUrls with the same query.
  socketUrls?: string[];
  // Tenant frame application. The client has already handled clientId capture,
  // seat-token persistence, sequence bookkeeping, and the connected flip.
  applyHello(frame: TenantSocketFrame): void;
  applySnapshot(frame: TenantSocketFrame): void;
  applyEvent(frame: TenantSocketFrame): void;
  onRematchState?(message: Record<string, unknown>): void;
  // Tenant-specific server messages the core does not recognize (hello / snapshot
  // / event-appended / pong / rematch / restart), e.g. a drop-rejected bounce.
  // Called before the trailing re-render.
  onServerMessage?(message: { type: string; [key: string]: unknown }): void;
  // Full re-render, called after every connection/frame state change.
  render(): void;
  // The room's game spec for the failure events (socket_dropped and the rest);
  // read when an event fires, since a shell may learn it from the hello.
  gameSpecId?(): string | null | undefined;
  // The move being sent was already decided on another board (the first move
  // against the host, play-host-pending.ts): it goes out without the
  // correspondence Confirm step, which needs a board to press it on.
  skipMoveConfirm?: boolean;
};

export type TenantSocketClient = {
  connect(): void;
  // Tear down timers, listeners, and the socket; used when a shell re-boots
  // into a fresh client. Terminal — create a new client to reconnect.
  close(): void;
  // User-initiated retry: resets the backoff and reconnects immediately.
  // No-op in the displaced/rejected states.
  reconnectNow(): void;
  // "Play here": the seat moved to another device (4000 'duplicate session');
  // reconnect with this browser's id and token, which takes it back and moves
  // the other device to this same state. No-op unless displaced.
  reclaim(): void;
  send(payload: unknown): boolean;
  startPing(intervalMs?: number): void;
  connection(): TenantConnectionState;
  noticeTier(): TenantNoticeTier;
  closeReason(): string;
  // The hello's seat refusal for an admitted spectator, '' otherwise.
  seatRefusal?(): string;
  clientId(): string;
  latencyMs(): number | null;
  reconnectAttempt(): number;
};

const RECONNECT_NOTICE_GRACE_MS = 1_500;
const RECONNECT_NOTICE_ESCALATE_MS = 5_000;
const LATENCY_SAMPLE_INTERVAL_MS = 60_000;

// A socket that has not opened by this point is treated as a failed open and
// closed. A healthy path opens in well under a second; a browser left to its
// own devices takes 20 s or more to give up on a black-holed host, which is
// longer than a player waits before reloading (measured 2026-09-12: 97 s,
// once, then gone).
export const SOCKET_OPEN_TIMEOUT_MS = 6_000;
// Failed opens on the current host before the client moves to the next one.
// Two, not one: a deploy restart closes every socket at once and the primary
// is back within a second, which one failed open cannot tell apart from a
// host this browser will never reach.
export const SOCKET_FALLBACK_AFTER_FAILED_OPENS = 2;
// Except on a page's first dial: a client that has never opened a socket and
// whose dial to the primary hangs for the whole open timeout moves to the
// fallback after that one. A restart refuses fast (1006 within a second); a
// hang is the slow path seen in China, where the primary stalled 12 to 18 s
// before opening (#1410, read 2026-12-13). Leaving the fallback still takes
// two failures, so a tab does not bounce between hosts every 6 s.
export const SOCKET_FIRST_DIAL_TIMEOUTS_TO_FALLBACK = 1;

export function createTenantSocketClient(options: TenantSocketClientOptions): TenantSocketClient {
  let socketUrls = options.socketUrls ?? (options.socketUrl ? [options.socketUrl] : []);
  if (socketUrls.length === 0) {
    const socketParams = new URLSearchParams({ room: options.room });
    socketParams.set('client', clientIdForRoom(options.room));
    const deviceId = deviceIdForBrowser();
    if (deviceId) socketParams.set('device', deviceId);
    socketUrls = resolveWebSocketBaseUrls().map((base) => `${base}?${socketParams}`);
  }
  // Which entry of socketUrls this client dials. Starts on the fallback when
  // an earlier room in this tab already had to move there.
  let hostIndex =
    socketUrls.length > 1 && readSessionHost() === 'fallback' ? socketUrls.length - 1 : 0;
  let failedOpens = 0;
  // Whether any socket of this client has opened; until one has, every dial
  // is still the page's first attempt to reach the room.
  let everOpened = false;
  // The dial in flight, until it opens or fails, so a dial replaced before
  // either is reported too.
  let pendingDial: { socket: WebSocket; url: string; dialedAt: number } | null = null;
  let reportedFirstOpen = false;

  let socket: WebSocket | null = null;
  let openTimer: number | null = null;
  let reconnectTimer: number | null = null;
  let reconnectAttempt = 0;
  let lastSeq: number | null = null;
  let clientId = '';
  let connectionState: TenantConnectionState = 'connecting';
  let closeReason = '';
  let seatRefusal = '';
  let noticeTier: TenantNoticeTier = 'none';
  let noticeTierTimers: number[] = [];
  let latencyMs: number | null = null;
  // The last few pong round trips, for the lag a move reports (#1411).
  const recentRttMs: number[] = [];
  let lastLatencySampleSentAt = 0;
  let pingTimer: number | null = null;
  let closed = false;
  // Nothing dials until the page calls connect(): a friend-link visitor's page
  // holds it behind the Join button (#1436), and a send, a wake or a reconnect
  // before then would claim the seat early.
  let started = false;
  // Failure reporting (#1418). An outage opens when a socket that delivered a
  // state frame closes and ends at the next state frame; one socket_dropped
  // and one socket_reconnected per outage, however many redials it took.
  let deliveredState = false;
  let connectedAt = 0;
  let outage: { at: number; cause: SocketDropCause } | null = null;
  let reportedDroppedMove = false;
  let unloading = false;
  let restartScheduled = false;
  const correspondence = createCorrespondenceRoom(options.room, sendImmediately, options.render);

  function connect(): void {
    if (closed) return;
    correspondence.reset();
    if (reconnectTimer) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (socket) {
      const previous = socket;
      socket = null;
      previous.removeEventListener('message', onMessage);
      previous.close();
      // A redial (the player's retry, a reclaim) replacing a dial that had
      // not opened yet: report it, but it says nothing about the host.
      if (pendingDial?.socket === previous) {
        recordFailedOpen(pendingDial.url, pendingDial.dialedAt, { abandoned: true });
      }
    }
    pendingDial = null;
    connectionState = clientId ? 'reconnecting' : 'connecting';
    options.render();

    const socketUrl = socketUrls[hostIndex];
    const token = seatTokenForRoom(options.room);
    const next = token
      ? new WebSocket(socketUrl, [`mistboard-seat.${token}`])
      : new WebSocket(socketUrl);
    socket = next;
    let opened = false;
    const dialedAt = Date.now();
    pendingDial = { socket: next, url: socketUrl, dialedAt };
    clearOpenTimer();
    openTimer = window.setTimeout(() => {
      openTimer = null;
      if (socket !== next || opened) return;
      // Detach before closing so the close event below does not count the
      // same failure twice.
      socket = null;
      pendingDial = null;
      next.removeEventListener('message', onMessage);
      next.close();
      connectionState = 'disconnected';
      startNoticeTiers();
      options.render();
      recordFailedOpen(socketUrl, dialedAt, { timedOut: true });
      scheduleReconnect();
    }, SOCKET_OPEN_TIMEOUT_MS);
    deliveredState = false;
    next.addEventListener('message', onMessage);
    next.addEventListener('open', () => {
      if (socket !== next) return;
      opened = true;
      everOpened = true;
      pendingDial = null;
      failedOpens = 0;
      clearOpenTimer();
      recordFirstOpen(socketUrl, dialedAt);
      // An open socket needs no pending teardown, whatever armed one.
      if (reconnectTimer) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      // The backoff resets on the server's first state frame, not here: a
      // server that accepts the upgrade and then closes (a room it cannot
      // serve) would otherwise be redialed every 750ms forever (#1056).
      // After a drop, an open transport still holds the old room snapshot.
      // Keep every shell's clocks frozen until a state frame restores it.
      if (!clientId) {
        connectionState = 'connected';
        clearNoticeTiers();
      }
      options.render();
    });
    next.addEventListener('close', (event) => {
      if (socket !== next) return;
      correspondence.reset();
      clearOpenTimer();
      pendingDial = null;
      closeReason = event.reason;
      // Another device took the seat. Tabs of this browser share its client
      // id and never get this; the player can take it back with reclaim().
      if (event.code === 4000 && event.reason === 'duplicate session') {
        connectionState = 'displaced';
        socket = null;
        clearNoticeTiers();
        recordTerminal('socket_displaced', event.code, event.reason);
        options.render();
        return;
      }
      if (event.code === 1008) {
        connectionState = 'rejected';
        socket = null;
        clearNoticeTiers();
        recordTerminal('socket_rejected', event.code, event.reason);
        options.render();
        return;
      }
      if (deliveredState) recordDrop(event.code, event.reason);
      connectionState = 'disconnected';
      startNoticeTiers();
      options.render();
      if (!opened) {
        recordFailedOpen(socketUrl, dialedAt, { code: event.code, reason: event.reason });
      }
      scheduleReconnect();
    });
    next.addEventListener('error', () => {
      if (socket !== next) return;
      connectionState = 'disconnected';
      startNoticeTiers();
      options.render();
    });
  }

  function clearOpenTimer(): void {
    if (openTimer !== null) {
      window.clearTimeout(openTimer);
      openTimer = null;
    }
  }

  // The first socket this page opens, once per client: how long the dial took
  // (DNS, TCP, TLS and the upgrade; a WebSocket has no resource-timing entry)
  // and when, from navigation start, the socket came up. dnsHint says whether
  // the page carried a dns-prefetch link (the room shell does since
  // 2026-12-12), so the dial time can be compared with and without it. Later
  // reconnects are not reported: the name is resolved by then.
  function recordFirstOpen(url: string, dialedAt: number): void {
    if (reportedFirstOpen) return;
    reportedFirstOpen = true;
    track('socket_opened', {
      host: hostOf(url),
      hostIndex,
      dialMs: Date.now() - dialedAt,
      sinceNavigationMs: Math.round(globalThis.performance?.now?.() ?? 0),
      dnsHint: document.querySelector('link[rel="dns-prefetch"]') !== null,
    });
  }

  // A socket that closed or timed out without ever opening. Every one is
  // reported (host, how long it took, how it ended), because before 2026-09-12
  // the only trace of a player who could not reach the socket host was an
  // unmoved seat row. After enough of them on one host the client moves to
  // the next on the shortest backoff rather than the escalated one: the
  // player has already sat through the failures. The last host wraps to the
  // first: a tab that fell back during an outage on its own side (asleep,
  // offline) must not stay pinned to the fallback for its whole life. A dial
  // that failed while the browser reports no network says nothing about the
  // host, so it is reported (online: false) but moves nothing. Read 2026-12-13
  // (#1407): one tab left on a finished room logged 1,626 fallback failures
  // over two weeks, most a few ms long and arriving in bursts after the
  // machine woke, while players on a working network fell back fine. A page's
  // first dial that hangs to the open timeout on the primary moves at once
  // (SOCKET_FIRST_DIAL_TIMEOUTS_TO_FALLBACK). A dial abandoned for a redial
  // before it opened or failed is reported and counts toward nothing.
  function recordFailedOpen(
    url: string,
    dialedAt: number,
    how: { timedOut?: boolean; code?: number; reason?: string; abandoned?: boolean },
  ): void {
    const offline = browserOffline();
    const counts = !offline && !how.abandoned;
    if (counts) failedOpens += 1;
    const host = hostOf(url);
    track('socket_connect_failed', {
      host,
      hostIndex,
      failedOpens,
      elapsedMs: Date.now() - dialedAt,
      timedOut: how.timedOut ?? false,
      code: how.code ?? null,
      reason: how.reason ?? '',
      abandoned: how.abandoned ?? false,
      firstDial: !everOpened,
      online: !offline,
      hidden: document.visibilityState === 'hidden',
    });
    if (!counts) return;
    if (socketUrls.length < 2) return;
    const onLastHost = hostIndex === socketUrls.length - 1;
    const threshold =
      how.timedOut && !everOpened && !onLastHost
        ? SOCKET_FIRST_DIAL_TIMEOUTS_TO_FALLBACK
        : SOCKET_FALLBACK_AFTER_FAILED_OPENS;
    if (failedOpens < threshold) return;
    hostIndex = (hostIndex + 1) % socketUrls.length;
    failedOpens = 0;
    writeSessionHost(hostIndex === socketUrls.length - 1 ? 'fallback' : null);
    track('socket_host_fallback', { from: host, to: hostOf(socketUrls[hostIndex]) });
    reconnectAttempt = 0;
  }

  function analyticsBase(): Record<string, unknown> {
    return {
      gameSpecId: options.gameSpecId?.() ?? null,
      online: !browserOffline(),
      hidden: document.visibilityState === 'hidden',
    };
  }

  // A socket that had delivered the room's state closed. The cause says
  // whether it was a failure at all: a page being left or reloaded (a
  // stale-chunk reload after a deploy included) and a server restart the
  // server announced are expected, so a dashboard counts only 'network'.
  function recordDrop(code: number, reason: string): void {
    deliveredState = false;
    if (outage) return;
    const cause: SocketDropCause = unloading
      ? 'page_unload'
      : restartScheduled || code === 1001 || code === 1012
        ? 'server_restart'
        : browserOffline()
          ? 'offline'
          : document.visibilityState === 'hidden'
            ? 'background'
            : 'network';
    outage = { at: Date.now(), cause };
    track('socket_dropped', {
      ...analyticsBase(),
      cause,
      code,
      reason: closeReasonCode(reason),
      connectedMs: connectedAt > 0 ? Date.now() - connectedAt : null,
      host: hostOf(socketUrls[hostIndex] ?? ''),
    });
  }

  function recordReconnected(): void {
    if (!outage) return;
    const { at, cause } = outage;
    outage = null;
    track('socket_reconnected', {
      ...analyticsBase(),
      cause,
      outageMs: Date.now() - at,
      attempts: reconnectAttempt,
      host: hostOf(socketUrls[hostIndex] ?? ''),
    });
  }

  function recordTerminal(
    name: 'socket_displaced' | 'socket_rejected',
    code: number,
    reason: string,
  ): void {
    deliveredState = false;
    const outageMs = outage ? Date.now() - outage.at : null;
    outage = null;
    track(name, { ...analyticsBase(), code, reason: closeReasonCode(reason), outageMs });
  }

  // A move the client could not send. One per outage: the player clicking
  // again while the socket is down is the same failure.
  function recordDroppedMove(payload: unknown, why: string): void {
    if ((payload as { type?: unknown } | null)?.type !== 'move') return;
    if (reportedDroppedMove) return;
    reportedDroppedMove = true;
    track('move_send_dropped', {
      ...analyticsBase(),
      why,
      connection: connectionState,
      outageMs: outage ? Date.now() - outage.at : null,
    });
  }

  function onPageHide(): void {
    unloading = true;
  }

  function onPageShow(): void {
    unloading = false;
  }

  function close(): void {
    correspondence.close();
    closed = true;
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('online', onWake);
    window.removeEventListener('pagehide', onPageHide);
    window.removeEventListener('pageshow', onPageShow);
    clearOpenTimer();
    if (reconnectTimer) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (pingTimer !== null) {
      window.clearInterval(pingTimer);
      pingTimer = null;
    }
    clearNoticeTiers();
    if (socket) {
      const previous = socket;
      socket = null;
      previous.removeEventListener('message', onMessage);
      previous.close();
    }
  }

  function startNoticeTiers(): void {
    if (noticeTierTimers.length > 0) return;
    noticeTier = 'none';
    noticeTierTimers.push(
      window.setTimeout(() => {
        if (connectionState === 'connected') return;
        noticeTier = 'dot';
        options.render();
      }, RECONNECT_NOTICE_GRACE_MS),
      window.setTimeout(() => {
        if (connectionState === 'connected') return;
        noticeTier = 'banner';
        options.render();
      }, RECONNECT_NOTICE_ESCALATE_MS),
    );
  }

  function clearNoticeTiers(): void {
    for (const timer of noticeTierTimers) window.clearTimeout(timer);
    noticeTierTimers = [];
    noticeTier = 'none';
  }

  function scheduleReconnect(): void {
    if (closed || !started) return;
    if (connectionState === 'displaced' || connectionState === 'rejected') return;
    if (reconnectTimer) return;
    reconnectAttempt += 1;
    connectionState = 'reconnecting';
    options.render();
    const delay = tenantReconnectDelayMs(reconnectAttempt);
    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, delay);
  }

  function reconnectNow(): void {
    if (closed || !started) return;
    if (connectionState === 'displaced' || connectionState === 'rejected') return;
    reconnectAttempt = 0;
    connect();
  }

  function reclaim(): void {
    if (closed) return;
    if (connectionState !== 'displaced') return;
    reconnectAttempt = 0;
    closeReason = '';
    connect();
  }

  function onVisibilityChange(): void {
    if (document.visibilityState === 'visible') onWake();
  }

  function onWake(): void {
    // online and visibilitychange can arrive together; leave an in-flight
    // handshake alone, as well as a healthy connection.
    if (connectionState === 'connecting' && socket === null) return;
    if (socket?.readyState === WebSocket.CONNECTING) return;
    if (connectionState === 'connected' && socket?.readyState === WebSocket.OPEN) return;
    reconnectNow();
  }

  function send(rawPayload: unknown): boolean {
    const payload = withMoveLag(rawPayload, smoothedLagMs(recentRttMs));
    if (!closed && connectionState === 'connected' && socket?.readyState === WebSocket.OPEN) {
      const intercepted = options.skipMoveConfirm ? undefined : correspondence.intercept(payload);
      if (intercepted !== undefined) return intercepted;
    }
    return sendImmediately(payload);
  }

  function sendImmediately(payload: unknown): boolean {
    if (closed) {
      recordDroppedMove(payload, 'closed');
      return false;
    }
    if (connectionState === 'displaced' || connectionState === 'rejected') {
      recordDroppedMove(payload, connectionState);
      return false;
    }
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      recordDroppedMove(
        payload,
        socket?.readyState === WebSocket.CONNECTING ? 'dial_in_flight' : 'socket_not_open',
      );
      // A dial still in flight belongs to its open timer: the ping loop runs
      // from the first dial, and a reconnect armed here closed a slow dial
      // unreported every 5 s, so a primary that took 12 s to open never got
      // to time out and fall back (#1410). The payload is dropped, as any
      // send before open always was.
      if (socket?.readyState === WebSocket.CONNECTING && openTimer !== null) return false;
      // A send against a closed socket is the cheapest disconnect detector we
      // have (e.g. the ping loop, or a move clicked after a silent drop), so
      // it kicks off recovery rather than failing inert.
      scheduleReconnect();
      return false;
    }
    socket.send(JSON.stringify(payload));
    return true;
  }

  function onMessage(event: MessageEvent<string>): void {
    const message = JSON.parse(event.data) as TenantServerMessage;
    if (message.type === 'pong') {
      latencyMs = Math.max(0, Date.now() - message.at);
      recentRttMs.push(latencyMs);
      if (recentRttMs.length > LAG_RTT_SAMPLES) recentRttMs.shift();
      maybeSendLatencySample(latencyMs);
      // No re-render: the value feeds the latency-sample telemetry and is
      // never on screen (the account dropdown's PING times the socket host
      // itself). Rendering on every 5s ping is pure churn.
      return;
    }
    if (message.type === 'server_restart_scheduled') {
      restartScheduled = true;
      setRestartBanner(
        message.phase ?? 'pending',
        message.restartAt,
        restartBannerModeFrom(message.mode),
      );
      return;
    }
    if (message.type === 'server_restart_cancelled') {
      restartScheduled = false;
      setRestartBanner(null);
      return;
    }
    if (message.type === 'rematch:state') {
      options.onRematchState?.(message as unknown as Record<string, unknown>);
      options.render();
      return;
    }
    if (message.type === 'rematch:redirect') {
      if (isTokenSeat(message.seat)) {
        writeSeatTokenForRoom(message.roomId, { seat: message.seat, token: message.seatToken });
      }
      window.location.assign(message.url);
      return;
    }

    if (message.type === 'hello' || message.type === 'snapshot') {
      if (!deliveredState) connectedAt = Date.now();
      deliveredState = true;
      reportedDroppedMove = false;
      // The restart the server announced is over once it answers again.
      restartScheduled = false;
      recordReconnected();
    }
    if (message.type === 'hello') {
      correspondence.update(message);
      reconnectAttempt = 0;
      clearRestartingBanner();
      connectionState = 'connected';
      clearNoticeTiers();
      clientId = message.clientId ?? clientId;
      seatRefusal = typeof message.seatRefusal === 'string' ? message.seatRefusal : '';
      if (message.seatToken && isTokenSeat(message.seat)) {
        writeSeatTokenForRoom(options.room, { seat: message.seat, token: message.seatToken });
      }
      options.applyHello(message);
      lastSeq = null;
    } else if (message.type === 'snapshot') {
      correspondence.update(message);
      reconnectAttempt = 0;
      connectionState = 'connected';
      clearNoticeTiers();
      options.applySnapshot(message);
      lastSeq = null;
    } else if (message.type === 'event-appended') {
      // Gap detection: a missed delta means resync from a fresh snapshot.
      if (lastSeq !== null && message.seq !== undefined && message.seq !== lastSeq + 1) {
        send({ type: 'snapshot:request' });
        return;
      }
      connectionState = 'connected';
      clearNoticeTiers();
      correspondence.update(message);
      options.applyEvent(message);
      if (message.seq !== undefined) lastSeq = message.seq;
    } else {
      options.onServerMessage?.(message as unknown as { type: string; [key: string]: unknown });
    }
    options.render();
    correspondence.render();
  }

  function maybeSendLatencySample(rttMs: number): void {
    const now = Date.now();
    if (lastLatencySampleSentAt !== 0 && now - lastLatencySampleSentAt < LATENCY_SAMPLE_INTERVAL_MS)
      return;
    lastLatencySampleSentAt = now;
    send({ type: 'latency-sample', rttMs });
  }

  function startPing(intervalMs = 5_000): void {
    if (closed) return;
    if (pingTimer !== null) return;
    pingTimer = window.setInterval(() => send({ type: 'ping', at: Date.now() }), intervalMs);
  }

  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('online', onWake);
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('pageshow', onPageShow);

  return {
    connect() {
      started = true;
      connect();
    },
    close,
    reconnectNow,
    reclaim,
    send,
    startPing,
    connection: () => connectionState,
    noticeTier: () => noticeTier,
    closeReason: () => closeReason,
    seatRefusal: () => seatRefusal,
    clientId: () => clientId,
    latencyMs: () => latencyMs,
    reconnectAttempt: () => reconnectAttempt,
  };
}

// Lag compensation (#1411): every move message carries `lagMs`, the median of
// the last few ping round trips. It is the full round trip on purpose: the
// player loses one leg seeing the opponent's move and the other sending their
// own. The server caps what it credits (LAG_COMPENSATION in packages/game), so
// this is a claim, never a grant.
const LAG_RTT_SAMPLES = 5;

export function smoothedLagMs(samples: readonly number[]): number | null {
  const usable = samples.filter((ms) => Number.isFinite(ms) && ms >= 0).sort((a, b) => a - b);
  if (usable.length === 0) return null;
  const mid = Math.floor(usable.length / 2);
  const median = usable.length % 2 === 1 ? usable[mid]! : (usable[mid - 1]! + usable[mid]!) / 2;
  return Math.round(median);
}

export function withMoveLag(payload: unknown, lagMs: number | null): unknown {
  if (lagMs === null || typeof payload !== 'object' || payload === null) return payload;
  if ((payload as { type?: unknown }).type !== 'move') return payload;
  return { ...payload, lagMs };
}

// Exponential backoff capped at 10s: 750ms, 1.5s, 3s, 6s, 10s, 10s, ...
export function tenantReconnectDelayMs(attempt: number): number {
  return Math.min(10_000, 750 * 2 ** Math.min(attempt - 1, 4));
}

// Why an established socket closed, as socket_dropped reports it. Only
// 'network' is a failure; the rest are the page or the server going away on
// purpose, or the browser's own state.
export type SocketDropCause =
  | 'page_unload'
  | 'server_restart'
  | 'offline'
  | 'background'
  | 'network';

// The server's close reasons are short fixed phrases ('room aborted', 'rate
// limit'); anything else is cut so an event never carries free text.
function closeReasonCode(reason: string): string {
  return /^[\w .:-]{0,64}$/.test(reason) ? reason : 'other';
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

// True only when the browser positively reports no network. A true from
// navigator.onLine can be wrong while offline, so only false is acted on, and
// only to leave the host choice alone: the client still redials either way.
function browserOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function readSessionHost(): string | null {
  try {
    return window.sessionStorage.getItem(SOCKET_HOST_SESSION_KEY);
  } catch {
    return null;
  }
}

function writeSessionHost(value: string | null): void {
  try {
    if (value === null) window.sessionStorage.removeItem(SOCKET_HOST_SESSION_KEY);
    else window.sessionStorage.setItem(SOCKET_HOST_SESSION_KEY, value);
  } catch {
    // Storage unavailable: the fallback still holds for this client.
  }
}
