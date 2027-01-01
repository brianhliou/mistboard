import { boardFen, mountBoard } from '@mistboard/board-render/interactive';
import {
  type Color,
  compactPaceLabel,
  type GameEvent,
  type Move,
  type PlayerView,
  type Square,
} from '@mistboard/game';
import type { Api } from 'chessground/api';
import type { Config } from 'chessground/config';
import type { DrawShape } from 'chessground/draw';
import type * as cg from 'chessground/types';
import { readAccountPreferences } from './account-preferences.js';
import {
  analyticsTimeClass,
  classifyTimeControl,
  createGameLifecycleTracker,
  gameSpecAnalyticsProps,
  pairingAnalyticsProps,
  roomModeAnalyticsProps,
} from './analytics.js';
import { chessgroundAnimation } from './board-anim.js';
import { renderCorrespondenceRoom } from './correspondence-room.js';
import {
  gameLoadingLabel,
  gameLoadingPhase,
  gameLoadingStage,
  noteLoadingStage,
  steadyLoadingPhase,
  syncLoadingReveal,
} from './game-loading.js';
import { setReplayAnalysisHref } from './game-table.js';
import { type I18nKey, t } from './i18n/catalog.js';
import {
  boardHighlightClasses,
  boardResultClass,
  castlingKingDestinationFromView,
  legalDests,
  squareFileIndex,
} from './live-board.js';
import { flippedBottom } from './live-board-flip.js';
import { renderCaptures as renderCaptureRows } from './live-captures.js';
import {
  renderClocks as renderClockRows,
  resetClockState,
  tickClockTimers as tickClockRows,
} from './live-clocks.js';
import { renderDevViews as renderDevViewRows } from './live-dev-views.js';
import {
  renderGameControls as renderGameControlRows,
  updateAbortCountdown as updateGameControlCountdown,
} from './live-game-controls.js';
import { maybePlayGameStartSound } from './live-game-start-sound.js';
import { createLiveLayout, setLiveLayoutGameSpec } from './live-layout.js';
import { createLiveLifecycleEffects, type LiveLifecycleEffects } from './live-lifecycle-effects.js';
import { renderReplay, resetMoveListState } from './live-move-list.js';
import {
  captureFogView,
  currentReplayIndex,
  initReplay,
  isLive,
  replayPlyAt,
  resetReplayState,
} from './live-replay.js';
import {
  liveFriendInviteCard,
  liveFriendInviteOpen,
  renderRoomActions as renderRoomActionRows,
  shouldShowPostGameRoomActions as shouldShowPostGameRoomActionRows,
} from './live-room-actions.js';
import { initLiveSound, playSound, resetLiveSoundState, soundForOwnMove } from './live-sound.js';
import {
  isPlayableSeat,
  type LiveRefs,
  liveState,
  type PendingPromotion,
  type PromotionRole,
} from './live-state.js';
import {
  actionBody,
  actionTitle,
  actionTone,
  boardStatusLabel,
  boardStatusTone,
  connectionNoticeMode,
  liveBotFailedToMove,
  modeLabel,
  preBoardLoading,
  reasonPhraseLabel,
  rejectedInviteHeading,
  rejectedSignInHref,
  seatLabel,
} from './live-status.js';
import { roomTabAlerts } from './live-tab-alerts.js';
import { currentCaptures, currentView } from './live-view.js';
import { pausedOverlayKeys } from './paused-overlay-copy.js';
import { renderGameResult, resultScore } from './postgame-panel.js';
import { createGameMetaCard, seatResultScores } from './review/game-meta-card.js';
import { loadedRoomInvitePreview, roomInvitePreview } from './room-invite-preview.js';
import type { VariantMiniId } from './variant-mini-boards.js';
import { localizedRulesHref } from './variant-public-surfaces.js';
import { activeLiveShellTenant, liveShellTenants } from './variant-tenant/live-shell.js';
import { installSelectionClickAway } from './variant-tenant/selection-click-away.js';
import { variantMiniIdForRawVariant } from './variants.js';
import { escapeHtml, isColor } from './web-utils.js';

// ── Constants ─────────────────────────────────────────────────────────────────

const promotionRoles: PromotionRole[] = ['queen', 'rook', 'bishop', 'knight'];

// ── Module-scope render-only state ────────────────────────────────────────────

let refs!: LiveRefs;
let sendSocket: (payload: unknown) => boolean = () => false;
let reconnectNow: () => void = () => {};
let reclaimSeat: () => void = () => {};
let ground: Api | null = null;
// Which game the board's current right-click annotations belong to.
let drawShapeGameId: string | null = null;
let pendingPromotion: PendingPromotion | null = null;
let orientation: Color = 'white';
let lifecycleEffects: LiveLifecycleEffects | null = null;

const lifecycleTracker = createGameLifecycleTracker();

// ── Init ──────────────────────────────────────────────────────────────────────

export function initRender(
  target: HTMLDivElement,
  callbacks: {
    sendSocket: (payload: unknown) => boolean;
    reconnectNow: () => void;
    reclaimSeat?: () => void;
  },
): void {
  sendSocket = callbacks.sendSocket;
  reconnectNow = callbacks.reconnectNow;
  reclaimSeat = callbacks.reclaimSeat ?? (() => {});
  resetReplayState();
  for (const tenant of liveShellTenants()) tenant.resetReplayState();
  initReplay({
    onStateChange: () => {
      reconcileInteractionState();
      render();
    },
  });
  lifecycleTracker.reset();
  resetMoveListState();
  resetClockState();
  refs = createLiveLayout(target, {
    debugRequested: liveState.debugRequested,
    roomId: liveState.room,
  });
  const boardStage = refs.board.closest<HTMLElement>('.board-stage');
  if (!boardStage) throw new Error('missing board stage');
  lifecycleEffects?.destroy();
  lifecycleEffects = createLiveLifecycleEffects(boardStage);
  installSelectionClickAway({
    roots: () => [refs.board, refs.promotion],
    hasSelection: () => pendingPromotion === null && ground !== null,
    clearSelection: () => ground?.selectSquare(null),
  });
  initLiveSound();
  resetLiveSoundState();
}

// ── Main render ───────────────────────────────────────────────────────────────

export function render(): void {
  setLiveLayoutGameSpec(refs.board.closest('#app') ?? document.body, liveState.gameSpecId);
  const shellTenant = activeLiveShellTenant();
  updateLifecycleEffects(shellTenant?.isReplayLive() ?? isLive());
  if (shellTenant) {
    destroyChessBoardForAlternateRenderer();
    captureFogView();
    shellTenant.render(refs, { sendSocket, reconnectNow, reclaimSeat });
    return;
  }
  captureFogView();
  updateTabAlerts();
  const view = currentView();
  trackGameLifecycle(view);
  // For seated players, lock orientation to their own seat regardless of what
  // the view's perspective field says — fog history views can carry a stale or
  // mismatched perspective if the server state was captured before the seat was
  // confirmed. Spectators fall back to the view's perspective.
  const nextOrientation = isColor(liveState.seat) ? liveState.seat : (view?.perspective ?? 'white');
  // The viewer's flip (live-board-flip.ts) turns the board, not the seat.
  orientation = flippedBottom(nextOrientation);

  if (liveState.debugRequested) refs.roomMeta.innerHTML = roomMetaHtml();
  renderBoardStatus(view);

  renderActionStatus(view);
  renderGameInfo(view);
  renderClockRows(refs, view);
  renderCaptureRows(refs, view);
  renderRoomActionRows(refs, { sendSocket });
  renderGameControlRows(refs, view, sendSocket);
  renderDevViewRows(refs);
  renderReplay(refs);
  renderBoard(view);
  renderBoardResult(view);
  renderPromotion();
  renderCorrespondenceRoom(liveState.room, isLive());
}

function updateLifecycleEffects(replayIsLive: boolean): void {
  const view = liveState.state;
  if (!lifecycleEffects || !view) return;
  const seated = isPlayableSeat(liveState.seat);
  const opponentConnected =
    seated &&
    Object.entries(liveState.connectedSeats).some(
      ([color, connected]) => color !== liveState.seat && connected === true,
    );
  const correspondence =
    liveState.roomMode === 'correspondence' || liveState.timeControl?.daysPerMove !== undefined;
  const ready =
    !correspondence &&
    (liveState.solo || liveState.roomMode !== 'pvp' || view.moveNumber >= 2 || opponentConnected);
  const effect = lifecycleEffects.update({
    gameId: view.id,
    status: view.status.type,
    moveNumber: view.moveNumber,
    ready,
    seated,
    isLive: replayIsLive,
    seat: seated ? liveState.seat : null,
    winner: view.status.type === 'finished' ? view.status.winner : null,
  });
  maybePlayGameStartSound(effect, view.id);
}

// A hidden tab's title and notifications (#1436), from the live position,
// never a replay one: a live two-player game only, not correspondence or PvE.
function updateTabAlerts(): void {
  const view = liveState.state;
  if (!view || !liveState.room) return;
  const seat = liveState.seat;
  const seated =
    isPlayableSeat(seat) &&
    !liveState.solo &&
    liveState.roomMode === 'pvp' &&
    liveState.timeControl?.daysPerMove === undefined;
  roomTabAlerts().update({
    roomId: liveState.room,
    gameSpecId: liveState.gameSpecId ?? view.variant,
    friendLink: liveState.pairing === 'friend-link',
    seated,
    opponentPresent: Object.entries(liveState.connectedSeats).some(
      ([color, connected]) => color !== seat && connected === true,
    ),
    myTurn: view.status.type === 'playing' && view.status.turn === seat,
    finished: view.status.type !== 'playing',
  });
}

function trackGameLifecycle(view: PlayerView | null): void {
  if (!view || !isLive()) return;
  const statusType = view.status.type;
  const baseProps = {
    gameId: view.id,
    variant: view.variant,
    ...gameSpecAnalyticsProps({ variant: view.variant }),
    rated: liveState.rated,
    ...roomModeAnalyticsProps(liveState.roomMode),
    ...pairingAnalyticsProps(liveState.roomMode, liveState.pairing),
    initialMs: view.clock?.initialMs ?? null,
    incrementMs: view.clock?.incrementMs ?? null,
    time_class: analyticsTimeClass(view.clock, {
      correspondence: liveState.roomMode === 'correspondence',
    }),
  };
  const outcome =
    view.status.type === 'playing'
      ? null
      : {
          winner: view.status.type === 'finished' ? view.status.winner : null,
          reason: view.status.reason,
          moveNumber: view.moveNumber,
        };
  lifecycleTracker.update({
    statusType,
    baseProps,
    seat: liveState.seat,
    outcome,
    ownMoveCount: seatOwnMoveCount(liveState.events, liveState.seat),
    moveNumber: view.moveNumber,
  });
}

// How many moves the seat has had accepted, from the event log the server sent
// it (fog included: a seat always receives its own move-played events), so a
// click the server rejected never counts. Feeds game_first_move.
export function seatOwnMoveCount(events: readonly GameEvent[], seat: unknown): number {
  if (!isColor(seat)) return 0;
  return events.filter((event) => event.type === 'move-played' && event.color === seat).length;
}

function renderActionStatus(view: PlayerView | null): void {
  const restoreReopenFocus = liveFriendInviteCard().keepReopenFocus();
  refs.actionStatus.replaceChildren();
  refs.actionSection.hidden = false;
  renderResult(view);
  renderAnalysisLink(view);
  // While the player is mid-game we keep this panel hidden and let the board +
  // clocks carry the state. A reconnect only un-hides it once it has escalated
  // to the 'banner' tier; below that the own-seat presence dot is the signal, so
  // a sub-second blip never pops (and re-collapses) the panel. See
  // connectionNoticeMode().
  const showBanner = connectionNoticeMode() === 'banner';
  // The creator of a friend room while the seat is open (#1462): "Waiting for
  // opponent" and "Show invite", which opens the invite card over the board.
  // It stays, card open or closed, so closing the card moves nothing; the
  // card holds the instruction, so the notice does not repeat it.
  if (!showBanner && isLive() && liveFriendInviteOpen(view)) {
    const notice = document.createElement('div');
    notice.className = 'action-notice default';
    const title = document.createElement('strong');
    title.textContent = t('live.statusWaitingForOpponent');
    notice.append(title, liveFriendInviteCard().reopenControl());
    refs.actionStatus.append(notice);
    restoreReopenFocus();
    return;
  }
  if (view?.status.type === 'playing' && isLive() && isColor(liveState.seat) && !showBanner) {
    refs.actionSection.hidden = true;
    return;
  }
  // Before the first board the overlay on the board says "Loading game"; a
  // second card here would only repeat it.
  if (preBoardLoading(view)) {
    refs.actionSection.hidden = true;
    return;
  }
  // A finished or aborted game says so in the result block at the end of the
  // move list; the notice would repeat it between the list and the actions.
  // A dropped socket does not bring it back (the game is over and reconnects on
  // its own); only a refused or moved session does.
  if (
    (view?.status.type === 'finished' || view?.status.type === 'aborted') &&
    liveState.connectionState !== 'rejected' &&
    liveState.connectionState !== 'displaced'
  ) {
    refs.actionSection.hidden = true;
    return;
  }
  const notice = document.createElement('div');
  const tone = actionTone(view);
  notice.className = `action-notice ${tone}`;

  // A signed-out invitee to a correspondence room (#1058): start the preview
  // fetch; once it lands the title names who asked. No start board here: the
  // room's own covered board already sits above the notice, so a second
  // labelled tile would only repeat it (tenant rooms keep theirs).
  if (
    liveState.connectionState === 'rejected' &&
    liveState.closeReason === 'correspondence requires account'
  ) {
    roomInvitePreview(liveState.room, render);
  }
  const invite = rejectedInviteHeading() ? loadedRoomInvitePreview(liveState.room) : null;
  if (invite) notice.className = 'action-notice default room-invite-notice';

  const title = document.createElement('strong');
  title.textContent = actionTitle(view);
  notice.append(title);
  const bodyText = actionBody(view);
  if (bodyText) {
    const body = document.createElement('span');
    body.textContent = bodyText;
    notice.append(body);
  }

  if (
    showBanner &&
    (liveState.connectionState === 'disconnected' || liveState.connectionState === 'reconnecting')
  ) {
    const reconnect = document.createElement('button');
    reconnect.type = 'button';
    reconnect.textContent = t('live.reconnectNow');
    reconnect.addEventListener('click', reconnectNow);
    notice.append(reconnect);
  }

  // Another device took the seat; tabs of this browser never land here.
  if (showBanner && liveState.connectionState === 'displaced') {
    const playHere = document.createElement('button');
    playHere.type = 'button';
    playHere.dataset.playHere = '';
    playHere.textContent = t('live.playHere');
    playHere.addEventListener('click', () => reclaimSeat());
    notice.append(playHere);
  }

  if (showBanner && liveState.connectionState === 'rejected') {
    const signInHref = rejectedSignInHref();
    if (signInHref) {
      const signIn = document.createElement('a');
      signIn.href = signInHref;
      signIn.textContent = t('live.signInTakeSeat');
      notice.append(signIn);
    }
  }

  refs.actionStatus.append(notice);
}

// "Checkmate • White is victorious": the meta card's status line, and the
// result block's summary at the end of the move list. The reason goes through
// the same keyed phrases as live-status.
function finishedStatusLine(status: Extract<PlayerView['status'], { type: 'finished' }>): string {
  const reason = liveBotFailedToMove(status)
    ? t('result.botFailedToMove')
    : reasonPhraseLabel(status.reason);
  return status.winner
    ? t('result.colorVictorious', {
        color: status.winner === 'white' ? t('setup.white') : t('setup.black'),
        reason: `${reason.charAt(0).toUpperCase()}${reason.slice(1)}`,
      })
    : t('result.drawByReason', { reason });
}

// The toolbar microscope: the review at the move on screen, finished games only.
function renderAnalysisLink(view: PlayerView | null): void {
  if (view?.status.type !== 'finished' && liveState.state?.status.type !== 'finished') {
    setReplayAnalysisHref(refs.actionSection, null);
    return;
  }
  const index = currentReplayIndex();
  const ply = liveState.state?.variant === 'dark-chess' ? replayPlyAt(index) : index;
  const base = `/game/${encodeURIComponent(liveState.room)}`;
  setReplayAnalysisHref(refs.actionSection, isLive() ? base : `${base}?ply=${ply}`);
}

// A seated player's handle and the opponent's after a game between two people,
// for the "You lead Ana 13 : 9" subtitle (#1428). A guest or bot seat has no
// handle, and the server refuses any pair it does not count.
function resultRivalryPair(): { handle: string; other: string } | null {
  if (liveState.roomMode !== 'pvp' && liveState.roomMode !== 'correspondence') return null;
  if (!isColor(liveState.seat)) return null;
  const opponent = liveState.seat === 'white' ? 'black' : 'white';
  const handle = liveState.seatProfiles[liveState.seat]?.handle;
  const other = liveState.seatProfiles[opponent]?.handle;
  return handle && other && handle !== other ? { handle, other } : null;
}

// The result at the end of the move list (postgame-panel.ts); null clears it.
function renderResult(view: PlayerView | null): void {
  const status = view?.status;
  if (status?.type === 'finished') {
    renderGameResult(refs.actionSection, {
      score: resultScore(status.winner === null ? null : status.winner === 'white' ? 0 : 1),
      summary: finishedStatusLine(status),
      rivalry: resultRivalryPair(),
    });
  } else if (status?.type === 'aborted') {
    renderGameResult(refs.actionSection, { score: null, summary: t('live.statusGameAborted') });
  } else {
    renderGameResult(refs.actionSection, null);
  }
}

// Lichess-style meta card (mirrors the tenant room-chrome renderMeta): time
// control + mode headline, variant name, seats as player rows, stateful
// bottom line. Degraded-connection detail moves to a small trailing row.
function renderGameInfo(view: PlayerView | null): void {
  const fmt = formatLabel(view);
  const timeLabel = timeControlLabel(view);
  const modeEntry = modeDetailEntry();
  const status = view?.status ?? null;

  let subline: string | null = null;
  let statusLine: string | null = null;
  if (status?.type === 'finished') {
    statusLine = finishedStatusLine(status);
  } else if (status?.type === 'aborted') {
    statusLine = t('live.statusGameAborted');
  } else if (status?.type === 'playing') {
    subline = t('live.playingRightNow');
  }

  // The status line above names the winning COLOUR; these score the ROWS, so a
  // finished game reads without a hop back to the discs.
  const seats = ['white', 'black'] as const;
  const scores = seatResultScores(
    status?.type === 'finished' ? (status.winner ? `${status.winner}-wins` : 'draw') : null,
    seats,
  );

  const card = createGameMetaCard({
    // Same finalized marker the picker/watch/review surfaces use.
    markerId: metaMarkerId(view) ?? undefined,
    headline: [timeLabel, modeEntry ? modeEntry[1] : t('live.modeCasual')],
    variantName: fmt,
    variantHref: localizedRulesHref(
      view?.variant ?? liveState.state?.variant ?? liveState.variantRequested ?? 'dark-chess',
    ),
    variantHrefNewTab: true,
    subline,
    players: seats.map((color, index) => {
      const colorName = color === 'white' ? t('setup.white') : t('setup.black');
      // The disc beside the name shows the colour, so the viewer's own seat
      // reads "You", with the colour word kept for screen readers.
      return liveState.seat === color
        ? { color, name: t('live.you'), colorLabel: colorName, score: scores[index] ?? null }
        : { color, name: colorName, score: scores[index] ?? null };
    }),
    status: statusLine,
  });
  refs.gameInfo.replaceChildren(card.el);
  // Connection only surfaces when degraded; a green-path "Connected" row is noise.
  // The wrapper carries the .game-info styling the row expects (the region
  // itself no longer has it, so it can't mangle the meta card).
  if (liveState.connectionState !== 'connected') {
    const connLabel = connectionDetailLabel();
    if (connLabel) {
      const wrap = document.createElement('div');
      wrap.className = 'game-info';
      wrap.append(infoItem(t('live.connectionLabel'), connLabel));
      refs.gameInfo.append(wrap);
    }
  }
}

// Marker for the meta card's icon box. Mirrors formatLabel's variant resolution
// (view → snapshot → requested).
function metaMarkerId(view: PlayerView | null): VariantMiniId | null {
  const variant = view?.variant ?? liveState.state?.variant ?? liveState.variantRequested;
  return variantMiniIdForRawVariant(variant ?? 'dark-chess');
}

function formatLabel(view: PlayerView | null): string {
  const variant = view?.variant ?? liveState.state?.variant ?? liveState.variantRequested;
  return variant === 'dark-chess' ? t('live.variantFogChess') : capitalize(variant ?? 'dark chess');
}

function timeControlLabel(view: PlayerView | null): string | null {
  // Day-scale rooms label by their per-move allowance; minutes+increment and
  // the live time classes are meaningless at days cadence.
  const daysPerMove = liveState.timeControl?.daysPerMove;
  if (typeof daysPerMove === 'number' && daysPerMove > 0) {
    const days =
      daysPerMove === 1
        ? t('live.oneDayPerMove')
        : t('live.daysPerMoveCount', { count: daysPerMove });
    return t('live.perMoveCorrespondence', { days });
  }
  let initialMs: number | null = null;
  let incrementMs: number | null = null;
  if (view?.clock) {
    initialMs = view.clock.initialMs;
    incrementMs = view.clock.incrementMs;
  } else {
    const roomCreated = liveState.events.find(
      (e): e is Extract<GameEvent, { type: 'room-created' }> => e.type === 'room-created',
    );
    if (roomCreated?.timeControl) {
      initialMs = roomCreated.timeControl.initialMs;
      incrementMs = roomCreated.timeControl.incrementMs;
    }
  }
  if (initialMs === null || incrementMs === null) return null;
  const compact = compactPaceLabel(initialMs, incrementMs);
  const klass = classifyTimeControl(initialMs, incrementMs);
  return klass
    ? t('live.timeControlWithClass', { control: compact, timeClass: t(TIME_CLASS_KEYS[klass]) })
    : compact;
}

const TIME_CLASS_KEYS: Record<ReturnType<typeof classifyTimeControl>, I18nKey> = {
  blitz: 'live.timeClassBlitz',
  bullet: 'live.timeClassBullet',
  classical: 'live.timeClassClassical',
  rapid: 'live.timeClassRapid',
};

function modeDetailLabel(): string {
  if (liveState.solo) return t('live.modeSoloDev');
  if (liveState.roomMode === 'pve') {
    const engine = liveState.pveEngineName ?? t('live.engineFallbackName');
    return t('live.modeVsEngine', { engine });
  }
  if (liveState.roomMode === 'eve') return t('live.modeEngineVsEngine');
  if (liveState.roomMode === 'imported') return t('live.modeImportedGame');
  if (liveState.roomMode === 'manual') return t('live.modeManualSetup');
  return liveState.rated ? t('live.modeRated') : t('live.modeCasual');
}

function modeDetailEntry(): [string, string] | null {
  if (liveState.roomMode === 'pve') return null;
  return [t('live.modeLabel'), modeDetailLabel()];
}

function connectionDetailLabel(): string | null {
  switch (liveState.connectionState) {
    // First load: the board overlay already says "Loading game".
    case 'connecting':
      return null;
    case 'reconnecting':
      return t('live.statusReconnecting');
    case 'disconnected':
      return t('live.connDisconnected');
    case 'displaced':
      return t('live.statusOpenElsewhere');
    case 'rejected':
      return t('live.connRejected');
    default:
      return null;
  }
}

export function updateAbortCountdown(): void {
  updateGameControlCountdown(refs);
}

// ── Room actions ──────────────────────────────────────────────────────────────

export function shouldShowPostGameRoomActions(view: PlayerView | null): boolean {
  return shouldShowPostGameRoomActionRows(view);
}

export function tickClockTimers(view: PlayerView | null): void {
  tickClockRows(refs, view);
}

// ── Board ─────────────────────────────────────────────────────────────────────

function renderBoard(view: PlayerView | null): void {
  const moveColor = activeMoveColor();
  const ownSeat = isColor(liveState.seat) ? liveState.seat : null;
  const paused = liveState.paused === true && view?.status.type === 'playing';
  // Displaced/rejected are terminal: the socket is closed and will not
  // reconnect, so any move the board accepts can never be sent or reconciled
  // against the true game. Lock the board to view-only in these states.
  const connectionLost =
    liveState.connectionState === 'displaced' || liveState.connectionState === 'rejected';
  const canInteractWithOwnPieces =
    !connectionLost &&
    isLive() &&
    view?.status.type === 'playing' &&
    !paused &&
    (liveState.solo || ownSeat !== null) &&
    pendingPromotion === null;
  const boardIsLive = canInteractWithOwnPieces && moveColor !== null;
  const movableColor = boardIsLive ? moveColor : ownSeat;
  const premovesEnabled = readAccountPreferences().premoves;
  if (!premovesEnabled) ground?.cancelPremove();
  const dests = view ? legalDests(view) : new Map<cg.Key, cg.Key[]>();
  // Chessground wipes state.drawable.shapes on any set() carrying a fen, and this
  // config always carries one, so the board must hand its own arrows/circles back
  // or every render erases them. Client-only: nothing reaches the server.
  const shapeGame = drawShapeGameOf(view);
  const keepShapes = shapeGame !== null && shapeGame === drawShapeGameId;
  drawShapeGameId = shapeGame;
  refs.board.classList.toggle('finished-board', view?.status.type === 'finished');
  refs.board.classList.toggle('paused-board', paused);
  renderPausedOverlay(paused);
  const config = {
    // Rebuilt on every render, so a pieceAnimation pref change applies live.
    // Fog chess (dark-chess) forces animation off: a glide would imply a
    // hidden origin/destination the server redacted.
    animation: chessgroundAnimation({ fog: view?.variant === 'dark-chess' }),
    autoCastle: true,
    coordinates: false,
    coordinatesOnSquares: false,
    drawable: { shapes: keepShapes && ground ? [...ground.state.drawable.shapes] : [] },
    fen: view ? boardFen(view.board) : '8/8/8/8/8/8/8/8',
    highlight: {
      custom: view ? boardHighlightClasses(view, orientation) : new Map(),
      lastMove: true,
    },
    lastMove: view?.lastMove ? ([view.lastMove.from, view.lastMove.to] as cg.Key[]) : undefined,
    movable: {
      color: movableColor ?? undefined,
      dests,
      free: false,
      rookCastle: true,
      showDests: true,
      events: {
        after: (from: cg.Key, to: cg.Key) => sendBoardMove(from, to),
      },
    },
    orientation,
    premovable: {
      castle: true,
      customDests: dests,
      enabled: shouldEnablePremoves({
        preferenceEnabled: premovesEnabled,
        canInteractWithOwnPieces,
        boardIsLive,
        hasSeat: ownSeat !== null,
      }),
      showDests: true,
    },
    selectable: { enabled: canInteractWithOwnPieces },
    draggable: { enabled: true, showGhost: true },
    turnColor: view?.status.type === 'playing' ? view.status.turn : undefined,
    viewOnly: false,
  } satisfies Config;

  if (ground) {
    ground.set(config);
    ensureDragGhostElement();
    maybePlayPremove();
    return;
  }

  ground = mountBoard(refs.board, config);
  liveState.ground = ground;
  installInkPreservation();
  ensureDragGhostElement();
  maybePlayPremove();
}

// Chessground erases every drawn shape on the first left press of a move
// (draw.clear, from drag.start). Its `eraseOnClick` flag only narrows that to
// empty squares, so there is no config that turns it off outright — and we want
// it off outright: a shape goes away when the player re-draws it, and not
// because they played a move. So mirror the ink just before the press and put it
// back straight after.
//
// pointerdown always precedes mousedown, and this mousedown listener sits on the
// wrapper while chessground's sits on the inner <cg-board>, so ours runs after
// its clear within the same event. Nothing paints in between, so there is no
// flash.
function installInkPreservation(): void {
  let inkBeforePress: DrawShape[] = [];
  refs.board.addEventListener('pointerdown', (event) => {
    if (event.button === 0 && ground) inkBeforePress = [...ground.state.drawable.shapes];
  });
  refs.board.addEventListener('mousedown', () => {
    if (!ground || inkBeforePress.length === 0) return;
    if (ground.state.drawable.shapes.length === 0) ground.setShapes(inkBeforePress);
    inkBeforePress = [];
  });
}

/** Which game owns the board's right-click annotations: they are per-game
 *  working memory, kept across turns inside one playing game and dropped when it
 *  ends or a rematch swaps in a new id. Null means nothing to carry. */
export function drawShapeGameOf(view: PlayerView | null): string | null {
  return view?.status.type === 'playing' ? view.id : null;
}

export function shouldEnablePremoves(input: {
  preferenceEnabled: boolean;
  canInteractWithOwnPieces: boolean;
  boardIsLive: boolean;
  hasSeat: boolean;
}): boolean {
  return (
    input.preferenceEnabled && input.canInteractWithOwnPieces && !input.boardIsLive && input.hasSeat
  );
}

function ensureDragGhostElement(): void {
  if (!ground || refs.board.querySelector('piece.ghost')) return;
  ground.redrawAll();
}

function maybePlayPremove(): void {
  if (
    !ground ||
    !readAccountPreferences().premoves ||
    activeMoveColor() === null ||
    pendingPromotion !== null
  ) {
    return;
  }
  ground.playPremove();
}

function renderPausedOverlay(paused: boolean): void {
  refs.boardPaused.hidden = !paused;
  if (!paused) return;
  const title = refs.boardPaused.querySelector<HTMLElement>('[data-board-paused-title]');
  const body = refs.boardPaused.querySelector<HTMLElement>('[data-board-paused-body]');
  const keys = pausedOverlayKeys({
    connected: liveState.connectionState === 'connected',
    pauseReason: liveState.pauseReason,
  });
  if (title) title.textContent = t(keys.title);
  if (body) body.textContent = t(keys.body);
}

function renderBoardResult(view: PlayerView | null): void {
  const nextClass = boardResultClass(view);
  for (const className of ['king-celebrating-white', 'king-celebrating-black']) {
    refs.board.classList.toggle(className, className === nextClass);
  }
}

// ── Interaction state ─────────────────────────────────────────────────────────

export function reconcileInteractionState(): void {
  const shellTenant = activeLiveShellTenant();
  if (shellTenant) {
    shellTenant.reconcileInteractionState();
    return;
  }
  const view = currentView();
  if (!isLive() || !view || view.status.type !== 'playing') {
    pendingPromotion = null;
    ground?.cancelMove();
    ground?.cancelPremove();
    return;
  }

  if (pendingPromotion && !promotionMovesFor(pendingPromotion.from, pendingPromotion.to).length) {
    pendingPromotion = null;
    ground?.cancelMove();
    ground?.cancelPremove();
  }
}

function sendBoardMove(from: cg.Key, to: cg.Key): void {
  const view = currentView();
  const fromSquare = from as Square;
  const toSquare = to as Square;
  const promotions = promotionMovesFor(fromSquare, toSquare);
  if (promotions.length > 1) {
    pendingPromotion = {
      color: view?.board[fromSquare]?.color ?? activeMoveColor() ?? 'white',
      from: fromSquare,
      moves: promotions,
      to: toSquare,
    };
    renderBoard(view);
    renderPromotion();
    return;
  }

  const move = promotions[0] ?? bestMove(fromSquare, toSquare);
  if (!move) {
    renderBoard(view);
    return;
  }
  submitBoardMove(move, view);
}

function submitBoardMove(move: Move, view: PlayerView | null): void {
  if (!sendSocket({ type: 'move', ...move })) return;
  playSound(soundForOwnMove(view, move));
}

// Dev-only hook for browser-driven verification (synthetic chessground events
// are rejected because trustAllEvents is off). Remove or wall behind a stricter
// guard before flipping production builds.
if (import.meta.env.DEV) {
  (window as unknown as { __mbDev?: object }).__mbDev = {
    move: (from: Square, to: Square, promotion?: PromotionRole) =>
      submitBoardMove({ from, to, ...(promotion ? { promotion } : {}) }, currentView()),
    view: () => currentView(),
    captures: () => currentCaptures(),
    events: () => liveState.events,
    render: () => render(),
  };
}

function bestMove(from: Square, to: Square) {
  return movesFor(from, to)[0];
}

function promotionMovesFor(from: Square, to: Square): Move[] {
  return movesFor(from, to).filter((move) => move.promotion);
}

function movesFor(from: Square, to: Square): Move[] {
  const view = currentView();
  if (!view) return [];
  const castlingAlias = view.legalMoves.filter(
    (move) => move.from === from && castlingKingDestinationFromView(view, move) === to,
  );
  if (castlingAlias.length > 0) return castlingAlias;
  return view.legalMoves.filter((move) => move.from === from && move.to === to);
}

// ── Promotion picker ──────────────────────────────────────────────────────────

function renderPromotion(): void {
  refs.promotion.replaceChildren();
  refs.promotion.hidden = pendingPromotion === null;
  refs.promotion.onclick = null;
  if (!pendingPromotion) return;

  refs.promotion.className = `promotion-picker cg-wrap ${pendingPromotion.color}`;
  refs.promotion.setAttribute('aria-label', t('live.choosePromotionPiece'));
  refs.promotion.onclick = (event) => {
    if (event.target !== refs.promotion) return;
    pendingPromotion = null;
    refs.promotion.hidden = true;
    renderBoard(currentView());
  };

  const fileIndex = squareFileIndex(pendingPromotion.to);
  const visualFile = orientation === 'white' ? fileIndex : 7 - fileIndex;
  const startsAtTop = pendingPromotion.color === orientation;

  for (const [index, role] of promotionRoles.entries()) {
    const move = pendingPromotion.moves.find((candidate) => candidate.promotion === role);
    if (!move) continue;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'promotion-choice';
    button.title = role;
    button.setAttribute('aria-label', `Promote to ${role}`);
    button.style.left = `${visualFile * 12.5}%`;
    button.style.top = `${(startsAtTop ? index : 7 - index) * 12.5}%`;
    button.append(promotionLabel(role, pendingPromotion.color));
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      pendingPromotion = null;
      refs.promotion.hidden = true;
      submitBoardMove(move, currentView());
    });
    refs.promotion.append(button);
  }
}

function promotionLabel(role: PromotionRole, color: Color): HTMLElement {
  const label = document.createElement('piece');
  label.className = `promotion-piece ${role} ${color}`;
  label.setAttribute('aria-hidden', 'true');
  return label;
}

// ── View helpers ──────────────────────────────────────────────────────────────

function activeMoveColor(): Color | null {
  const status = currentView()?.status;
  if (status?.type !== 'playing') return null;
  if (liveState.solo) return status.turn;
  return liveState.seat === status.turn ? liveState.seat : null;
}

// ── Labels ────────────────────────────────────────────────────────────────────

function roomMetaHtml(): string {
  const mode = escapeHtml(modeLabel());
  const seat = isColor(liveState.seat)
    ? ` · Playing as ${escapeHtml(seatLabel(liveState.seat))}`
    : liveState.seat === 'spectator'
      ? ' · Spectating'
      : '';
  const replayLabel = isLive() ? '' : ' · replay';
  return `${mode}${seat}${replayLabel}`;
}

function renderBoardStatus(view: PlayerView | null): void {
  refs.boardStatus.hidden = view !== null;
  refs.boardStatus.dataset.tone = boardStatusTone();
  const phase = steadyLoadingPhase(
    refs.boardStatus,
    gameLoadingPhase(liveState.connectionState, view !== null),
  );
  const label = refs.boardStatus.querySelector<HTMLParagraphElement>('[data-board-status-label]');
  if (label) label.textContent = phase ? gameLoadingLabel(phase) : boardStatusLabel();
  const spinner = refs.boardStatus.querySelector<HTMLSpanElement>('[data-board-status-spinner]');
  if (spinner) spinner.hidden = phase === null;
  // A load shows its line only past the reveal delay; a refusal at once.
  syncLoadingReveal(refs.boardStatus, view !== null ? 'off' : phase ? 'delayed' : 'now');
  noteLoadingStage(
    refs.boardStatus,
    phase
      ? gameLoadingStage(liveState.connectionState, {
          hasClientId: Boolean(liveState.clientId),
          reconnectAttempt: liveState.reconnectAttempt,
        })
      : null,
  );
}

// ── Small utilities ───────────────────────────────────────────────────────────

function capitalize(value: string): string {
  return `${value.slice(0, 1).toUpperCase()}${value.slice(1)}`;
}

function infoItem(label: string, value: string): HTMLDivElement {
  const item = document.createElement('div');
  const key = document.createElement('span');
  const val = document.createElement('strong');
  key.textContent = label;
  val.textContent = value;
  item.append(key, val);
  return item;
}

function destroyChessBoardForAlternateRenderer(): void {
  if (!ground) return;
  ground.destroy();
  ground = null;
  drawShapeGameId = null;
  liveState.ground = null;
}
