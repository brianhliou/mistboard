// Homepage Mistboard TV controller: a CHANNEL that keeps running while nobody
// is looking.
//
// The channel model (Brian, 2026-09-26). On every sync (boot, each live poll,
// the tab becoming visible, a pool update, an air reaching its end) the board
// asks "what is on now?":
//
//   1. A featured LIVE game: follow it live (moves arrive via a short poll of
//      /api/watch/live). When it leaves the feed, freeze on its final position.
//   2. Else a DELAYED AIR that is on now: show it, joined at the ply it is on
//      now. Only a variant that can never be shown live airs (fog; the server's
//      canServeLiveBoard is false, carried to the client as
//      ShowcaseEntry.delayedAir, and a missing field means NOT airable). A game's
//      air starts when it ended and lasts as long as the game did, played at
//      the recorded timing, so a fog game that ended three minutes before the
//      visitor arrived is three minutes into its air. An air already on the
//      board keeps it until its window closes; otherwise the newest-ended game
//      whose window contains now goes on.
//   3. Else FREEZE on the most recently finished game's final position.
//
// A live-capable variant (xiangqi, jieqi, banqi, ...) is NEVER aired after the
// fact: it had its turn on the live board, and one that finished while the tab
// was hidden simply appears frozen. An air's playback is anchored to the wall
// clock inside the renderer (ply shown = f(now - air start)), so a hidden tab
// that comes back shows the right ply, or the right later state, and never a
// stalled mid-air. Fog games can never appear live: the server's visibility
// policy is fail-closed.

import type { GameEvent } from '@mistboard/game';
import { maybeGameSpecForId } from '@mistboard/game/game-specs';
import { reloadForChunkLoadError } from './chunk-load-recovery.js';
import { cardSeatName } from './current-games-model.js';
import type { FlairKey } from './flair.js';
import {
  liveMatchupNames,
  liveMatchupPlayers,
  type SeatNames,
  variantDisplayLabel,
  withSeatDecorations,
} from './game-display.js';
import { t } from './i18n/catalog.js';
import type { PlayerTitle } from './player-titles.js';
import { nameDecorationTarget } from './profile-link.js';
import type { GameMeta, ReplayHandle } from './replay.js';
import { renderWatchReplayFailure, renderWatchReplaySkeleton } from './replay-skeleton.js';
import { mountShowcaseBoard } from './showcase-board.js';
import type { ShowcaseEntry } from './showcase-cycler.js';
import { showcaseRendererKindForSpec } from './showcase-dispatch.js';
import { seatInkFamily } from './variant-seat-label.js';

const LIVE_POLL_MS = 4_000;
// A live poll that has not answered by now is abandoned. Without a bound, one
// hung request (a deploy swapping containers) stopped polling for good: the
// next poll is only scheduled after the fetch settles, so the board stayed
// "live" with the mover's clock ticking down until the tab was hidden and shown.
export const LIVE_POLL_TIMEOUT_MS = 8_000;
// Consecutive failed polls (error status, network error, timeout) after which a
// followed live game is treated as gone and handed off, as if the feed had
// answered featured:null. One failure is a blip; three is ~20 s of no answer.
export const LIVE_POLL_MAX_FAILURES = 3;
// A live game that ends on the board keeps its final position (last move and
// result) at least this long before anything else goes on. Until 2026-11-29 a
// poll that featured another game mounted it at once, so the finishing move
// and the result were never seen.
export const LIVE_TV_FINISH_HOLD_MS = 5_000;
// A board mount (renderer chunk import, postgame load, first paint) that has not
// landed by now is abandoned. Every mount runs on one serial chain, so on
// 2026-12-14 one chunk import stalled on a phone's cellular link held the chain
// for good: every later live poll queued behind it and the skeleton never left.
export const MOUNT_TIMEOUT_MS = 12_000;

// A delayed air: `entry` goes on at `startMs` (when it ended) and stays on until
// `endMs` (as long again as the game lasted).
export type AirWindow = { entry: ShowcaseEntry; startMs: number; endMs: number };

function timestampMs(value: string | undefined): number {
  const parsed = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

// The air window of a pool entry, or null when it may not air: not flagged
// airable by the server (fail closed), or missing/inconsistent timestamps.
export function airWindowFor(entry: ShowcaseEntry): AirWindow | null {
  if (entry.delayedAir !== true) return null;
  const endedAt = timestampMs(entry.endedAt);
  const startedAt = timestampMs(entry.startedAt);
  if (!Number.isFinite(endedAt) || !Number.isFinite(startedAt) || startedAt > endedAt) {
    return null;
  }
  return { entry, startMs: endedAt, endMs: endedAt + (endedAt - startedAt) };
}

// Whether the homepage board may show a game of this spec. Fog games stay off
// the homepage (decided 2026-11-15): their delayed air drew a dark board that
// read as broken. A spec with no watch renderer of its own resolves to the
// chessground fallback ('chess'), which drew an empty 8x8 chess board for a
// live Fanfanqi game (2026-11-15), so it is refused too: an unregistered or
// unknown spec fails closed and the board keeps its last game or skeleton.
export function homepageTvAdmits(specId: string): boolean {
  if (showcaseRendererKindForSpec(specId) === 'chess') return false;
  const spec = maybeGameSpecForId(specId === 'fog' ? 'dark-chess' : specId);
  return spec !== null && spec.visibility !== 'dark';
}

export type LandingTvMode = 'live' | 'replay' | 'frozen';

type LiveFeatured = {
  roomId: string;
  gameSpecId: string;
  ply: number;
  // handle/title/flair: a member seat's linkable identity and its decorations,
  // all three sent only under the server's linkable-handle gate (#1083).
  players?: Array<{
    color: string;
    name: string | null;
    isEngine: boolean;
    handle?: string | null;
    title?: PlayerTitle | null;
    flair?: FlairKey | null;
  }>;
  payload?: Record<string, unknown>;
};

export type LandingTvOptions = {
  metadataByRoomId: Record<string, GameMeta>;
  namesByRoomId: Record<string, SeatNames>;
  loaderForId: (roomId: string) => Promise<GameEvent[]>;
  // Fired when the board commits to a game/mode, so the caller can update the
  // out-of-board caption ("Xiangqi · live" / "recent · 2h ago").
  onGameChange?: (info: { roomId: string; specId: string; mode: LandingTvMode }) => void;
  // Polling stops for good once this reports false (landing unmounted).
  isConnected: () => boolean;
  // Which /api/watch/live channel to follow. The homepage follows 'top' (the
  // cross-channel election); the TV embed can pin one variant's channel.
  channel?: string;
  // Which specs this board may show, from the live feed and the finished pool
  // alike; the rest are dropped as if absent. The homepage passes
  // homepageTvAdmits; the TV embed shows its whole channel.
  admitSpec?: (specId: string) => boolean;
};

export type LandingTvController = {
  // The completed-games showcase pool. It is a breadth interleave across
  // variants, NOT recency order, so "the newest" always compares endedAt, never
  // pool position. Every update re-asks what is on now (see the header).
  // `jumpNow` marks a BASELINE refresh (the first real pool replacing the static
  // fallback): whatever the fallback put on the board gives way. A live game is
  // never cut by pool updates.
  updateCompletedPool(entries: ShowcaseEntry[], opts?: { jumpNow?: boolean }): void;
  /** Settles once a game is first on the board, or the first tune-in failed; never rejects. */
  firstBoard: Promise<void>;
  destroy(): void;
};

export async function mountLandingTv(
  root: HTMLElement,
  initialPool: ShowcaseEntry[],
  options: LandingTvOptions,
): Promise<LandingTvController> {
  let destroyed = false;
  let handle: ReplayHandle | null = null;
  let handleKind: string | null = null;
  // Whether the mounted handle was created live / autoplaying — a handle is
  // only reused across games when both match (the flags are baked at mount).
  let handleLive = false;
  let handleAutoplay = false;
  let mode: LandingTvMode | null = null;
  let currentRoomId: string | null = null;
  let currentSpecId: string | null = null;
  const admits = options.admitSpec ?? (() => true);
  let completedPool = initialPool.filter((entry) => admits(entry.specId));
  // The delayed air on the board (mode 'replay'), kept until its window closes.
  let airing: AirWindow | null = null;
  // When the frozen game on the board finished, so a pool update only replaces it
  // with a NEWER finished game (a live game that just ended is not in the pool yet).
  let shownFinishedAtMs = Number.NEGATIVE_INFINITY;
  // Airs whose game failed to load: skipped for the rest of the session so a broken
  // payload cannot re-mount every poll.
  const failedAirRoomIds = new Set<string>();
  // Games the board has moved away from. A finished game never comes back once
  // the board left it (the pool fallback and airs skip these), so the board
  // cannot flip between a finished game's end and a live game that went quiet.
  // A live game may still return through the feed: the server decides that.
  const leftRoomIds = new Set<string>();
  // The just-ended live game holds the board until then (LIVE_TV_FINISH_HOLD_MS).
  let finishHoldUntilMs = Number.NEGATIVE_INFINITY;
  const holdingFinish = (): boolean => Date.now() < finishHoldUntilMs;
  // Latest live payload per featured room; the loadPostgameOverride below reads
  // it, and clearing it makes the override fall back to the real finished-game
  // endpoint (the live→finished handoff).
  let livePayload: { roomId: string; payload: Record<string, unknown> } | null = null;
  let shownLivePly = -1;
  // Set by the live handle's onLoadError. Only the live->frozen handoff can
  // trip it: while following, loadPostgameOverride always answers.
  let liveLoadFailed = false;
  let pollTimer: number | null = null;
  // One poll at a time: a visibility change while a poll is in flight must not
  // start a second loop beside it (each would keep rescheduling itself).
  let pollInFlight = false;
  let failedPolls = 0;

  // Serializes every mount/load: poll ticks, pool swaps, and onGameEnd all
  // funnel through here so re-mounts can't interleave.
  let chain: Promise<void> = Promise.resolve();
  const enqueue = (task: () => Promise<void>): void => {
    chain = chain
      .then(() => (destroyed ? undefined : task()))
      .catch((err) => {
        console.warn('[landing-tv] step failed', err);
        reloadForChunkLoadError(err);
      });
  };

  // Settles when the first game is on the board (every notify follows a mount)
  // or the first tune-in failed.
  let boardShown: () => void = () => undefined;
  const firstBoard = new Promise<void>((settle) => {
    boardShown = settle;
  });

  const notify = (roomId: string, specId: string, nextMode: LandingTvMode): void => {
    boardShown();
    if (currentRoomId !== null && currentRoomId !== roomId) leftRoomIds.add(currentRoomId);
    mode = nextMode;
    currentRoomId = roomId;
    currentSpecId = specId;
    options.onGameChange?.({ mode: nextMode, roomId, specId });
  };

  const loadPostgameOverride = async (
    roomId: string,
  ): Promise<{ ok: true; postgame: unknown } | { ok: false }> => {
    if (livePayload && livePayload.roomId === roomId) {
      return { ok: true, postgame: livePayload.payload };
    }
    return { ok: false };
  };

  const destroyHandle = (): void => {
    handle?.destroy();
    handle = null;
    handleKind = null;
  };

  // Bumped by every fresh mount and by a late landing (below): a mount that
  // finishes under an older number painted a slot someone else now owns.
  let mountEpoch = 0;

  // A mount abandoned at MOUNT_TIMEOUT_MS that lands after all. It painted over
  // the slot when it loaded, and its teardown empties it, so whatever the board
  // was showing is gone: tear that down too, put the skeleton back, and forget
  // the mode so the next poll's step mounts the channel's game again.
  const onLateMount = (late: ReplayHandle): void => {
    late.destroy();
    if (destroyed) return;
    mountEpoch += 1;
    destroyHandle();
    mode = null;
    airing = null;
    renderWatchReplaySkeleton(root);
  };

  // Mount (or re-mount) the board for a game. Same renderer kind reloads in
  // place; a different kind tears down and re-mounts, pinning the panel height
  // so the page doesn't jump across the swap (cycler behavior, kept).
  const mountGame = async (
    entry: { roomId: string; specId: string; pov: 'white' | 'black' },
    mountOptions: {
      autoplay: boolean;
      live: boolean;
      onGameEnd?: () => void;
      airStartMs?: number;
      onLoadError?: () => boolean;
    },
  ): Promise<void> => {
    const kind = showcaseRendererKindForSpec(entry.specId);
    // Reuse the mounted handle only when its baked flags match; live and
    // autoplay are mount-time options, so a mismatch needs a fresh mount.
    if (
      handle &&
      handleKind === kind &&
      handleLive === mountOptions.live &&
      handleAutoplay === mountOptions.autoplay &&
      !mountOptions.live &&
      !mountOptions.onGameEnd
    ) {
      await handle.loadGame(entry.roomId);
      return;
    }
    // Pin whatever holds the slot now (the last board, or the first-paint
    // skeleton) so the mount never paints a frame of an empty, zero-height slot.
    const priorHeight = root.offsetHeight;
    destroyHandle();
    const epoch = ++mountEpoch;
    if (priorHeight > 0) root.style.minHeight = `${priorHeight}px`;
    // The seat discs' dark ink is blue for the Jungle family (seat-disc-ink.css).
    // Re-stamped per mount, since one root shows every variant in turn.
    const inkFamily = seatInkFamily(entry.specId);
    if (inkFamily) root.dataset.seatInkFamily = inkFamily;
    else delete root.dataset.seatInkFamily;
    let timer: number | null = null;
    try {
      const mounting = mountShowcaseBoard(root, entry.specId, entry.roomId, {
        metadataByRoomId: options.metadataByRoomId,
        seatDiscs: true,
        reservesInSeats: true,
        seatScores: true,
        namesByRoomId: options.namesByRoomId,
        loaderForId: options.loaderForId,
        pov: entry.pov,
        autoplay: mountOptions.autoplay,
        ...(mountOptions.onGameEnd ? { onGameEnd: mountOptions.onGameEnd } : {}),
        ...(mountOptions.airStartMs !== undefined ? { airStartMs: mountOptions.airStartMs } : {}),
        ...(mountOptions.onLoadError ? { onLoadError: mountOptions.onLoadError } : {}),
        // The live handle keeps its last frame on any load failure rather than
        // wiping to an error: normal following never sees one (the override
        // always answers), and the live→frozen handoff drives its finished-game
        // load through THIS handle, so an idle/unpersisted game freezes in place.
        ...(mountOptions.live
          ? {
              live: true,
              loadPostgameOverride,
              onLoadError: () => {
                liveLoadFailed = true;
                return true;
              },
            }
          : {}),
      });
      // A mount that never settles (a chunk import or postgame fetch stalled on a
      // weak link) would hold the serial chain for good. Past MOUNT_TIMEOUT_MS it
      // is abandoned: the step fails, the chain moves on, and the next poll's
      // step tries again (a chunk that landed meanwhile is cached, so the retry
      // is quick). If the abandoned mount lands after all, onLateMount drops it.
      const next = await new Promise<ReplayHandle>((resolve, reject) => {
        timer = window.setTimeout(() => {
          timer = null;
          mounting.then(onLateMount, () => undefined);
          reject(new Error(`board mount timed out after ${MOUNT_TIMEOUT_MS} ms (${entry.roomId})`));
        }, MOUNT_TIMEOUT_MS);
        mounting.then(resolve, reject);
      });
      if (destroyed) {
        next.destroy();
        return;
      }
      if (epoch !== mountEpoch) {
        // A late landing wiped the slot while this mount ran: this board may be
        // painted over or gone. Drop it; the next poll's step mounts afresh.
        next.destroy();
        renderWatchReplaySkeleton(root);
        throw new Error(`board mount superseded by a late mount (${entry.roomId})`);
      }
      handle = next;
      handleKind = kind;
      handleLive = mountOptions.live;
      handleAutoplay = mountOptions.autoplay;
    } catch (err) {
      // The board this mount replaced is already torn down, so nothing is on
      // it: forget the mode, or a sync would keep "frozen on this game" and
      // never mount it again.
      mode = null;
      airing = null;
      throw err;
    } finally {
      if (timer !== null) window.clearTimeout(timer);
      root.style.minHeight = '';
    }
  };

  const jumpToEnd = (glideFrom?: number): void => {
    if (!handle?.jumpToPly || !handle.plyCount) return;
    const end = handle.plyCount();
    if (glideFrom !== undefined && end - glideFrom === 1 && end > 0) {
      // One new move: paint the previous position, then step so the piece glides.
      handle.jumpToPly(end - 1);
    }
    handle.jumpToPly(end);
  };

  // First/second seat names from the featured players (first mover by seat
  // colour, else seat order: liveMatchupNames). A null name is
  // a guest seat (live frames carry no privacy redaction), so it reads "Guest",
  // matching what the finished record will say. A member seat's title and flair
  // ride beside its name, in the same first/second order.
  const registerLiveNames = (featured: LiveFeatured): void => {
    if (options.namesByRoomId[featured.roomId]) return;
    const players = featured.players ?? [];
    const names = liveMatchupNames(players, t('watch.guest'), featured.gameSpecId);
    const pair = liveMatchupPlayers(players, featured.gameSpecId);
    if (names && pair) {
      // The board is narrow: "Misty Three Kingdoms Banqi Level 3" reads "Misty
      // Level 3", as on the game cards (the variant is on the strip above).
      const variant = variantDisplayLabel(featured.gameSpecId);
      options.namesByRoomId[featured.roomId] = withSeatDecorations(
        { first: cardSeatName(names.first, variant), second: cardSeatName(names.second, variant) },
        nameDecorationTarget(pair[0]),
        nameDecorationTarget(pair[1]),
      );
    }
  };

  const showLive = async (featured: LiveFeatured): Promise<void> => {
    if (featured.payload) {
      livePayload = { payload: featured.payload, roomId: featured.roomId };
    }
    registerLiveNames(featured);
    const following = mode === 'live' && currentRoomId === featured.roomId;
    if (!following) {
      if (!featured.payload) return; // need a payload to mount; next poll carries one
      await mountGame(
        { pov: 'white', roomId: featured.roomId, specId: featured.gameSpecId },
        { autoplay: false, live: true },
      );
      airing = null;
      jumpToEnd();
      shownLivePly = featured.ply;
      notify(featured.roomId, featured.gameSpecId, 'live');
      return;
    }
    if (featured.ply > shownLivePly && featured.payload && handle) {
      const from = shownLivePly === featured.ply - 1 ? (handle.plyCount?.() ?? 0) : undefined;
      await handle.loadGame(featured.roomId);
      jumpToEnd(from);
      shownLivePly = featured.ply;
    }
  };

  // The live game left the feed (finished, went idle past the fresh window, or
  // the server restarted). Try to upgrade the live board to the real finished
  // replay by reloading through the SAME live handle: clearing livePayload makes
  // its override answer {ok:false}, so the load falls through to the finished-game
  // endpoint. That endpoint 404s whenever the game isn't retrievable as finished
  // yet (idle-but-still-playing, unpersisted, or gone after a restart); the live
  // handle's onLoadError then keeps the last frame instead of wiping the board to
  // "This game could not be loaded." Re-mounting a fresh finished handle (the old
  // approach) could not do this: destroy() clears root before the failing load
  // runs, so a 404 left an empty error box.
  //
  // A failed load means the game never became a retrievable finished game, so
  // its last live frame is a dead position and the hero hands back to the pool.
  // Keeping that frame is only right when there is no completed game to fall
  // back to that the board has not already left.
  //
  // `next` is the live game the feed now features instead. The ended game still
  // gets its final position first, held LIVE_TV_FINISH_HOLD_MS before `next`
  // goes on. A failed load means the followed game is still playing (the server
  // passed it over as inactive), so `next` goes on at once.
  const finishLiveHandoff = async (next?: LiveFeatured): Promise<void> => {
    const roomId = currentRoomId;
    const specId = currentSpecId;
    if (!roomId || !specId) return;
    livePayload = null;
    if (!handle) {
      // No live handle to reuse (shouldn't happen while mode === 'live'): fall
      // back to the pool rather than leaving a blank board. syncChannel notifies
      // for the game it actually mounts.
      mode = 'frozen';
      await syncChannel({ rebaseline: true });
      return;
    }
    liveLoadFailed = false;
    await handle.loadGame(roomId);
    if (liveLoadFailed && next) {
      await showLive(next);
      return;
    }
    if (liveLoadFailed && newestFinished()) {
      mode = 'frozen';
      await syncChannel({ rebaseline: true });
      return;
    }
    jumpToEnd();
    // It just ended, so nothing in the pool is newer; the next poll's sync decides
    // whether an air goes on instead. A dead frame (the load failed and no pool
    // game is left to show) gives way to the first new game the pool gets.
    shownFinishedAtMs = liveLoadFailed ? Number.NEGATIVE_INFINITY : Date.now();
    if (!liveLoadFailed) {
      finishHoldUntilMs = shownFinishedAtMs + LIVE_TV_FINISH_HOLD_MS;
      // The next poll lands as the hold ends, so the next game is not a full
      // poll interval late.
      if (pollTimer !== null) schedulePoll(LIVE_TV_FINISH_HOLD_MS);
    }
    notify(roomId, specId, 'frozen');
  };

  // A featured live game from the poll. Following one game while the feed
  // features another hands the followed one off first (its final position, then
  // the hold); a hold in progress keeps the board.
  const onFeatured = async (featured: LiveFeatured): Promise<void> => {
    if (mode === 'live' && currentRoomId !== null && currentRoomId !== featured.roomId) {
      await finishLiveHandoff(featured);
      return;
    }
    if (holdingFinish()) return;
    await showLive(featured);
  };

  // When a pool entry finished; entries without endedAt (bundled demos) sort last.
  const finishedAtMs = (entry: ShowcaseEntry): number => {
    const parsed = timestampMs(entry.endedAt);
    return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
  };

  // The most recently finished game in the pool (pool head on a tie, which is
  // also what an all-demo pool with no finish times falls back to).
  const newestFinished = (): ShowcaseEntry | null => {
    let best: ShowcaseEntry | null = null;
    for (const entry of completedPool) {
      if (leftRoomIds.has(entry.roomId)) continue;
      if (!best || finishedAtMs(entry) > finishedAtMs(best)) best = entry;
    }
    return best;
  };

  // The delayed air that is on now: the one on the board while its window is open,
  // else the newest-ended airable game whose window contains `now`.
  const onAirNow = (now: number): AirWindow | null => {
    if (airing && mode === 'replay' && airing.startMs <= now && now < airing.endMs) {
      return airing;
    }
    let best: AirWindow | null = null;
    for (const entry of completedPool) {
      if (failedAirRoomIds.has(entry.roomId) || leftRoomIds.has(entry.roomId)) continue;
      const window = airWindowFor(entry);
      if (!window || now < window.startMs || now >= window.endMs) continue;
      if (!best || window.startMs > best.startMs) best = window;
    }
    return best;
  };

  // Put an air on the board, joined at the ply it is on now (the renderer derives
  // the ply from airStartMs and the wall clock, and keeps doing so every tick).
  const showAir = async (air: AirWindow): Promise<void> => {
    const target = air.entry;
    let loadFailed = false;
    try {
      await mountGame(target, {
        autoplay: true,
        live: false,
        airStartMs: air.startMs,
        onGameEnd: () => {
          // Every move is out; the board holds the final position (result marks)
          // until the window closes and a sync moves on.
          if (!destroyed) enqueue(() => syncChannel());
        },
        onLoadError: () => {
          loadFailed = true;
          return false;
        },
      });
    } catch (err) {
      console.warn('[landing-tv] air failed to load', target.roomId, err);
      reloadForChunkLoadError(err);
      loadFailed = true;
    }
    if (loadFailed) {
      failedAirRoomIds.add(target.roomId);
      airing = null;
      mode = null;
      await freezeOnNewest(true);
      return;
    }
    airing = air;
    notify(target.roomId, target.specId, 'replay');
  };

  // Freeze on the most recently finished game's final position. A frozen board
  // keeps its game unless the pool holds a newer one (or `rebaseline` says the
  // board is showing a fallback that must give way).
  const freezeOnNewest = async (rebaseline = false): Promise<void> => {
    const target = newestFinished();
    if (!target) return;
    if (mode === 'replay' && currentRoomId === target.roomId) {
      // The air that just closed is the newest game: settle on its final position
      // in place (the renderer stops playing and parks on the last ply).
      airing = null;
      jumpToEnd();
      shownFinishedAtMs = finishedAtMs(target);
      notify(target.roomId, target.specId, 'frozen');
      return;
    }
    if (mode === 'frozen' && currentRoomId === target.roomId) return;
    if (
      !rebaseline &&
      mode === 'frozen' &&
      currentRoomId !== null &&
      shownFinishedAtMs >= finishedAtMs(target)
    ) {
      return;
    }
    airing = null;
    await mountGame(target, { autoplay: false, live: false });
    jumpToEnd();
    shownFinishedAtMs = finishedAtMs(target);
    notify(target.roomId, target.specId, 'frozen');
  };

  // "What is on now?" for everything but the live game, which the poll decides.
  const syncChannel = async (opts: { rebaseline?: boolean } = {}): Promise<void> => {
    if (destroyed || mode === 'live' || holdingFinish()) return;
    const air = onAirNow(Date.now());
    if (air) {
      // Already airing it: the renderer is wall-anchored, nothing to re-mount.
      if (mode === 'replay' && currentRoomId === air.entry.roomId) return;
      await showAir(air);
      return;
    }
    await freezeOnNewest(opts.rebaseline === true);
  };

  const stopPolling = (): void => {
    if (pollTimer !== null) {
      window.clearTimeout(pollTimer);
      pollTimer = null;
    }
  };

  const schedulePoll = (delayMs = LIVE_POLL_MS): void => {
    if (destroyed) return;
    stopPolling();
    pollTimer = window.setTimeout(() => void pollLive(), delayMs);
  };

  const fetchLive = async (url: string): Promise<Response> => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), LIVE_POLL_TIMEOUT_MS);
    try {
      return await fetch(url, { signal: controller.signal });
    } finally {
      window.clearTimeout(timer);
    }
  };

  const pollLive = async (): Promise<void> => {
    if (destroyed || pollInFlight) return;
    if (!options.isConnected()) {
      stopPolling();
      return;
    }
    if (document.visibilityState === 'hidden') {
      schedulePoll();
      return;
    }
    pollInFlight = true;
    let answered = false;
    try {
      const following = mode === 'live' && currentRoomId !== null;
      const channel = encodeURIComponent(options.channel ?? 'top');
      const query = following
        ? `?channel=${channel}&room=${encodeURIComponent(currentRoomId!)}&ply=${shownLivePly}`
        : `?channel=${channel}`;
      const resp = await fetchLive(`/api/watch/live${query}`);
      if (resp.ok) {
        const data = (await resp.json()) as { featured: LiveFeatured | null };
        answered = true;
        // A featured game this board may not show reads as no live game.
        const featured = data.featured && admits(data.featured.gameSpecId) ? data.featured : null;
        if (featured) {
          enqueue(() => onFeatured(featured));
        } else if (mode === 'live') {
          enqueue(() => finishLiveHandoff());
        } else {
          enqueue(() => syncChannel());
        }
      }
    } catch {
      // Network failure or timeout: counted below.
    } finally {
      pollInFlight = false;
    }
    if (answered) {
      failedPolls = 0;
    } else {
      failedPolls += 1;
      // A blip keeps whatever is on the board. A run of failures while following
      // means the server cannot vouch for the game any more (it restarted, or is
      // unreachable): stop presenting it as live, the same handoff a featured:null
      // answer runs, so its clock stops counting down.
      if (failedPolls >= LIVE_POLL_MAX_FAILURES && mode === 'live') {
        failedPolls = 0;
        enqueue(() => finishLiveHandoff());
      }
    }
    schedulePoll(holdingFinish() ? finishHoldUntilMs - Date.now() : LIVE_POLL_MS);
  };

  // Hidden tabs skip the fetch (see pollLive), so poll immediately when the
  // tab comes back instead of waiting out the current interval. The poll's sync
  // then puts on whatever the channel is showing NOW.
  const onVisibilityChange = (): void => {
    if (destroyed || document.visibilityState !== 'visible') return;
    stopPolling();
    void pollLive();
  };
  document.addEventListener('visibilitychange', onVisibilityChange);

  // Boot: tune in (an air on now, else the last game's final position), then
  // start watching for live games.
  enqueue(async () => {
    try {
      await syncChannel();
    } catch (err) {
      renderWatchReplayFailure(root);
      boardShown();
      throw err;
    }
  });
  void pollLive();

  return {
    firstBoard,
    updateCompletedPool: (entries, opts) => {
      if (destroyed) return;
      completedPool = entries.filter((entry) => admits(entry.specId));
      if (mode === 'live') return; // live wins; the poll hands off when it ends
      const rebaseline = opts?.jumpNow === true;
      enqueue(() => syncChannel({ rebaseline }));
    },
    destroy: () => {
      destroyed = true;
      stopPolling();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      destroyHandle();
    },
  };
}
