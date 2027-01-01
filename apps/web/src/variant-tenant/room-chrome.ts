/**
 * Generic live-room chrome for variant tenants hosted in the shared live shell:
 * two-seat clocks (pregame + armed + turn flash + 100ms tick), abort/forfeit
 * countdowns, the action-status notice, game controls (abort/resign/draw with
 * an in-place confirm), and the room-action row (review / rematch / play-again / invite /
 * home). Extracted from the first web tenant room; strings and DOM structure
 * are behavior the room-chrome vitest suite pins.
 *
 * A chrome instance is created once per tenant module
 * (createTenantRoomChrome) and reads live values lazily through the
 * TenantChromeContext accessor functions, so the 100ms ticks always see
 * current state without a full re-render. Board rendering, move lists, replay
 * capture, and sounds stay tenant-owned.
 */

import {
  compactPaceLabel,
  isAllowedEngineTimeControl,
  playableEngineTimeControl,
  type RoomTimeControl,
} from '@mistboard/game';
import '../game-shell.css';
import {
  readAccountPreferences,
  shouldShowClockTenths,
  shouldShowFinalClockTenths,
} from '../account-preferences.js';
import { loginHrefForCurrentPage } from '../auth-redirect.js';
import { botFailedToMove } from '../bot-failure.js';
import { applyClockEmphasis, setClockFace } from '../clock-emphasis.js';
import { cardMistyName } from '../current-games-model.js';
import { variantSeatsHaveInk } from '../flip-seat-ink.js';
import { createFriendInviteCard, friendInviteLink } from '../friend-link-block.js';
import {
  GAME_ACTION_ICON_CHECK,
  GAME_ACTION_ICON_CROSS,
  GAME_ACTION_ICON_FLAG,
  GAME_ACTION_ICON_UNDO,
} from '../game-action-icons.js';
import { variantDisplayLabel } from '../game-display.js';
import { showBotGameInProgressIfRefused } from '../game-in-progress.js';
import {
  gameLoadingLabel,
  gameLoadingPhase,
  gameLoadingStage,
  noteLoadingStage,
  steadyLoadingPhase,
  syncLoadingReveal,
} from '../game-loading.js';
import { setNewGameHandler } from '../game-table.js';
import { type I18nKey, t } from '../i18n/catalog.js';
import { maybePlayLowTimeSound } from '../live-sound.js';
import type { LiveRefs } from '../live-state.js';
import { pausedOverlayKeys } from '../paused-overlay-copy.js';
import { createPostGameBotLadderController } from '../postgame-bot-ladder.js';
import {
  abortedGameActions,
  clearPostGameSheet,
  newOpponentHref,
  renderGameResult,
  renderPostGameActions,
  resultScore,
} from '../postgame-panel.js';
import { type ProfileIdentity, playerNameEl, profileTargetFor } from '../profile-link.js';
import { rememberBotRoomRequest } from '../pve-memory.js';
import { createGameMetaCard, seatResultScores } from '../review/game-meta-card.js';
import { postWithBrowserIdentity } from '../room-create-retry.js';
import {
  buildRoomInviteBoard,
  correspondenceHostHandle,
  loadedRoomInvitePreview,
  roomInviteHeading,
  roomInvitePreview,
} from '../room-invite-preview.js';
import { seatDiscEl } from '../seat-disc.js';
import { tagShareUrl } from '../share-link-tags.js';
import { isLikelySignedIn } from '../signed-in-state.js';
import type { VariantMiniId } from '../variant-mini-boards.js';
import { localizedRulesHref } from '../variant-public-surfaces.js';
import { seatInkFamily } from '../variant-seat-label.js';
import { variantMiniIdForRawVariant } from '../variants.js';
import { firstMoveAbortCountdownText, formatClock, formatDayClock } from '../web-utils.js';
import { capitalize, noticeBody, noticeTitle, presenceDot } from './chrome-dom.js';

// Structural slice of a variant PlayerView the chrome reads (same status shape
// as the server-side TenantGameStatus).
export type TenantWebStatus<C extends string> =
  | { type: 'playing'; turn: C }
  | { type: 'finished'; winner: C | null; reason: string }
  | { type: 'aborted'; reason: string };

export type TenantWebView<C extends string> = {
  id: string;
  status: TenantWebStatus<C>;
  moveNumber: number;
};

import { noteInAppRoomEntry } from '../room-entry.js';
import { nextRoomHref } from '../room-url.js';
import {
  clockRemainingMs,
  createClockDisplayTime,
  isClockReconnecting,
  type TenantWebClock,
} from './clock-projection.js';

// Server seat gate (apps/server variant-tenant/seat-session.ts): a rated room
// refuses a second account excluded from stats, and signing in will not help.
const RATED_COUNTED_REASON = 'rated requires counted account';

export type { TenantWebClock } from './clock-projection.js';

// Everything a tenant hands the chrome to SAY is a catalog key, never a
// string, so a tenant cannot put an English sentence in front of a zh visitor
// (#427: the room was English end to end because the contract took prose).
// Reason phrases are the in-sentence, lowercase 'result.*' words ("wins by
// {reason}"); seat labels are the shared setup.* colour and move-order words.
export type TenantReasonKey = Extract<I18nKey, `result.${string}`>;
export type TenantSeatKey = Extract<I18nKey, `setup.${string}` | `live.seat${string}`>;

/** A tenant's own game controls (WebVariantTenant.gameActions). */
export type TenantGameActions = {
  readonly kind: 'slot' | 'panel';
  readonly elements: readonly HTMLElement[];
};

export type WebVariantTenant<C extends string> = {
  // Variant name key ('variant.xiangqi.name').
  displayName: I18nKey;
  // No meta-card icon field: the chrome derives the variant marker from the
  // room's gameSpecId (variants.ts), the same lookup the picker, watch rail and
  // review page use. Tenants used to supply it, and a free-text glyph ('🦆',
  // '象') or a family marker ('xiangqi' on atomic) is what made the room the one
  // surface that showed a different icon.
  // Move order: [first mover, second mover]; also the board's default
  // top-to-bottom reading for a colors[0] viewer.
  colors: readonly C[];
  isColor(value: unknown): value is C;
  // Optional: may this seat act on this view, beyond "it is their turn"?
  //
  // The web mirror of the server's rules.seatMayAct, and it exists for the same
  // reason. Every variant here is strictly alternating, so the default is
  // status.turn === seat. Mahjong is not: a discard opens a window in which up
  // to three other seats may claim, and without this the claim buttons stay
  // dead for exactly the seats being asked to answer.
  //
  // The server decides what is actually legal; this only decides what the
  // client offers. A tenant that widens one without the other gets a button
  // that does nothing, or a legal action with no way to take it.
  seatMayAct?(view: unknown, seat: C): boolean;
  // Optional: false where a player sees hidden information before their first
  // move (the server tenant's userAbort). No Abort button; Resign is offered
  // from the first move instead, beside the no-show countdown.
  userAbort?: false;
  // Optional: false where the server tenant has no rules.finishDraw, so the room
  // offers no draw (#530). Xiangqi mahjong opts out: its result is a points
  // count. Two-seat tenants offer draws by default; a table of more than two
  // never does. The server test 'every two-seat tenant finishes a draw' names
  // the server-side exceptions, so the two stay in step.
  drawOffers?: false;
  // Optional: a bot game's own controls, Undo in the action row and New game in
  // the bar menu. The server tenant must set rules.undoAgainstBot.
  undoAgainstBot?: true;
  // Optional: the tenant's own controls in the game-controls row, asked on
  // every render. A 'slot' takes the draw control's place, before Resign (and
  // beside Abort before move two): Go's Pass. A 'panel' replaces the whole row
  // while it applies, Resign included: Go's scoring panel, which carries its
  // own Accept and Resume. Null leaves the row as it is.
  gameActions?(): TenantGameActions | null;
  // Mirrors the server tenant's ratedPregameTimeoutForfeits: in a rated room the
  // first-move countdown is a loss for the seat that owes the move, not an abort.
  ratedPregameTimeoutForfeits?: true;
  oppositeColor(color: C): C;
  enabled(): boolean;
  // Null for a variant with no review page: the finished room then offers no
  // Review game link and no Analyse handoff.
  reviewUrl(roomId: string): string | null;
  // The wire's termination reason as an in-sentence phrase key. Total by
  // construction: a tenant's default branch returns 'result.gameRules'.
  reasonPhrase(reason: string): TenantReasonKey;
  // The rejected-room body. Default: 'live.roomNotActive' with the variant name.
  rejectedBody?: I18nKey;
  // A body per WebSocket close reason, ahead of rejectedBody, for a tenant the
  // server gates by account: its 'game spec disabled' refusal is "not for this
  // account", while 'room unavailable' still means no such room.
  rejectedBodyByReason?: Readonly<Record<string, I18nKey>>;
  // The body for a visitor refused a seat at a live game whose class shows
  // spectators nothing until it ends (close reason LIVE_GAME_NO_SEAT_REASON).
  // Default: 'live.roomLiveGameSeatedOnly', which promises the full game at the
  // end; a tenant whose finished room does not reveal (mahjong: no truthView on
  // the server) overrides it with a line that makes no such promise.
  liveGameRejectedBody?: I18nKey;
  spectatorBody: I18nKey;
  selectInstruction: I18nKey;
  // Optional: how to label a seat's player. Default (chess/xiangqi/jieqi):
  // the seat's colour word (setup.red etc.), because the seat name IS the color. Banqi overrides — its seats are
  // first/second mover and the ink is bound by the opening flip, so the label is the bound
  // ink ("Red"/"Black") once flipped, else the move order ("First"/"Second"). The tenant
  // reads its own live view for this; the chrome passes only the seat.
  seatLabel?(seat: C): TenantSeatKey;
  // Optional companion to seatLabel: the INK a seat renders as, for the meta card
  // and live clock name discs. Omit when the seat name IS the color (chess/xiangqi/jieqi)
  // and the chrome passes the seat straight through. Flip variants MUST implement it:
  // their seats are move-order slots and the ink binds on the opening flip, so a raw
  // seat paints the wrong disc for every game whose first flip turns up the opposite
  // color. Return null before the flip binds; the chrome renders a neutral disc rather
  // than guessing. Defined-but-null is meaningfully different from undefined here, so
  // the chrome tests for the method instead of using `?? seat` as a fallback.
  seatInk?(seat: C): string | null;
  // Optional: name a seat by its PLAYER, for a tenant whose seat ids are not a side
  // anyone plays as. Xiangqi mahjong's east/west only alternate the deal; its table
  // says "You", the handle or the bot, so the chrome printing "West" beside it read
  // as a third party. When present it replaces the seat word everywhere the chrome
  // names a seat (player rows, "to move", the debug line), and must come with
  // finishedLine below, because "You is victorious" is not a sentence.
  seatPlayerName?(seat: C): string;
  // Optional: the whole finished-game line (meta card status, the result under the
  // move list, the notice body), already localized and capitalized. For a tenant
  // whose winner is a player name, so the line can say "You win on points" rather
  // than slot a name into the colour template. Null keeps the default line for
  // that ending (Chinese checkers words only its starting-corner deadline).
  finishedLine?(winner: C | null, reason: string): string | null;
  // Optional: hover text for that finished line (meta card status, the result
  // under the move list), for detail kept off the line so it stays on one line
  // in a ~300px card. Go keeps its point breakdown here. Null for none.
  finishedTitle?(winner: C | null, reason: string): string | null;
  // Optional: a second line under the result at the end of the move list, for
  // detail a phone player cannot hover for. Go shows its point count. Null for none.
  finishedDetail?(winner: C | null, reason: string): string | null;
  // Optional: the meta card's own status line, a lead and a muted detail after a
  // middle dot, with its hover text. Go reads "White wins by 38.5 · 63.5 to 25".
  // Null keeps finishedLine and finishedTitle there.
  finishedCardLine?(
    winner: C | null,
    reason: string,
  ): { line: string; detail: string | null; title: string | null } | null;
  // Optional: mark the side-to-move on the unarmed (pregame) clock rows, so the opening
  // "to move" is clear before the clock starts. Default off; banqi opts in because its
  // colors do not exist until the first flip, making the mover otherwise ambiguous.
  showPregameTurn?: boolean;
  // Optional: relabel the side-to-move chip ("to move") for a seat. Return null
  // for the default. Duck Xiangqi says "place duck" while a duck placement is
  // pending, so a two-action turn's second half reads in the same spot as the
  // first, with no extra element and nothing shifting.
  turnChipLabel?(seat: C): I18nKey | null;
  // Optional: short facts about a seat shown after its name on the player row
  // (already localized). Mahjong puts the dealer and the running points here on
  // a phone, where its table has no room for them.
  seatTags?(seat: C): readonly string[];
};

/** A recorded clock at one ply of a finished match (the review page). */
export type TenantRecordedClock<C extends string> = {
  remainingMs: Record<C, number>;
  // The seat whose clock ran after this ply, or null before the clock started.
  active: C | null;
  // The last ply: final times keep their tenths, and nobody is to move.
  final: boolean;
};

/**
 * A finished match replayed ply by ply in the room's own layout (the review
 * page). Nobody is present at a recording: no presence dots and no room
 * actions (rematch, new opponent, a link to the page itself). Its clocks are
 * the recorded times at the ply on show, still (a replay clock is a label,
 * never animated), or none for a match that kept no clock.
 */
export type TenantChromeRecording<C extends string> = {
  clock: TenantRecordedClock<C> | null;
};

export type TenantChromeContext<C extends string> = {
  // The room's game spec, for the meta card's rules link.
  gameSpecId?: string;
  // Live (never replay-scrubbed) view, or null before the first frame.
  view(): TenantWebView<C> | null;
  seat(): unknown;
  connectionState(): string;
  // Raw WebSocket close reason behind a 'rejected' state, or '' when the socket
  // never closed. The chrome distinguishes only the reasons that need their own
  // sentence; everything else falls back to the tenant's rejectedBody line.
  closeReason(): string;
  // Why a connected spectator holds no seat when a sign-in would give it one
  // (the hello's seatRefusal: a signed-out friend watching a waiting
  // correspondence room), or '' / absent.
  seatRefusal?(): string;
  clock(): TenantWebClock<C> | null | undefined;
  paused?(): boolean;
  timeControl():
    | { initialMs: number; incrementMs: number; daysPerMove?: number }
    | null
    | undefined;
  connectedSeats(): Partial<Record<C, boolean>>;
  // Who holds each seat (client id), empty for an unfilled seat.
  seats(): Partial<Record<C, string>>;
  // Server-resolved player names (account/bot/engine); guests absent, so
  // renderers fall back to "Guest" (or the seat label for an empty seat).
  seatDisplayNames(): Partial<Record<C, string>>;
  seatProfiles(): Partial<Record<C, ProfileIdentity>>;
  abortDeadline(): number | null;
  forfeitDeadline(): number | null;
  // 'pvp' or 'pve' as the tenant reports it. Tenant snapshots never say
  // 'correspondence' (every client narrows roomMode to pve/pvp), so a
  // correspondence room is read off timeControl().daysPerMove instead.
  roomMode(): string;
  room(): string;
  debugRequested(): boolean;
  isReplayLive(): boolean;
  // The viewer's bottom-of-board color (seat when seated, else perspective).
  orientation(): C;
  playAgainRequestBody(): Record<string, unknown>;
  // The bot this room was played against (snapshot `pveEngineId`), or null.
  // Optional so a test ctx may omit it.
  pveEngineId?(): string | null;
  // Post-game rematch block for a seated player, or null to fall back to
  // play-again. Tenant-owned because the shared control reads liveState.
  rematchControls(sendSocket: (payload: unknown) => boolean): HTMLElement | null;
  // The lobby paired this room (snapshot `lobbyMatch`): both players were already
  // waiting, so there is no invite link to share. An absent opponent is shown as
  // still connecting, and the server aborts if they never do.
  lobbyMatch(): boolean;
  // Whether the room is rated (snapshot `rated`); optional so a test ctx may omit it.
  rated?(): boolean;
  // The seat with a draw offer pending, and the viewer's own moves left before
  // it may offer again after a decline (#530). Optional so a test ctx may omit them.
  drawOffer?(): C | null;
  drawOfferCooldown?(): number;
  // Whether the server would take this seat's last move back now.
  canUndo?(): boolean;
  /** A move was taken back in this game. */
  usedUndo?(): boolean;
  // Optional suffix on the meta panel's Variant row (e.g. a time-control
  // label: "Jieqi · 5+5").
  variantDetail?(): string | null;
  // The recording on show (the review page), or null/absent in a live room.
  recording?(): TenantChromeRecording<C> | null;
};

// The instance API is fully variant-erased: every method reads through the
// tenant + context bound at creation.
export type TenantRoomChrome = {
  setRenderTarget(
    refs: LiveRefs,
    callbacks: {
      reconnectNow: () => void;
      reclaimSeat?: () => void;
      sendSocket: (payload: unknown) => boolean;
    },
  ): void;
  resetState(): void;
  resetHostPanels(): void;
  renderClocks(): void;
  tickClocks(): void;
  renderMeta(): void;
  renderRoomActions(): void;
  renderActionStatus(): void;
  renderGameControls(): void;
  // The overlay over an empty board: a spinner while the socket opens or
  // reconnects, a still label once the room has refused this connection.
  renderBoardStatus(): void;
  tickCountdowns(): void;
};

// The actions the row asks about before sending (#530).
type ConfirmAction = 'resign' | 'abort' | 'draw' | 'new-game';
const CONFIRM_PAYLOAD: Record<Exclude<ConfirmAction, 'new-game'>, { type: string }> = {
  resign: { type: 'resign' },
  abort: { type: 'abort' },
  draw: { type: 'draw:offer' },
};
const CONFIRM_PROMPT: Record<ConfirmAction, I18nKey> = {
  resign: 'live.resignTitle',
  abort: 'live.abortTitle',
  draw: 'live.offerDrawConfirm',
  'new-game': 'live.newGameConfirm',
};
const CONFIRM_LABEL: Record<ConfirmAction, I18nKey> = {
  resign: 'live.resign',
  abort: 'live.abort',
  draw: 'live.offerDraw',
  'new-game': 'live.newGame',
};
// Offer draw is the half point, as on lichess: a glyph, not a drawn mark.
const DRAW_GLYPH = '<span class="game-controls__glyph" aria-hidden="true">½</span>';

export function createTenantRoomChrome<C extends string>(
  tenant: WebVariantTenant<C>,
  ctx: TenantChromeContext<C>,
): TenantRoomChrome {
  let refs: LiveRefs | null = null;
  let sendSocket: (payload: unknown) => boolean = () => false;
  let reconnectNow: () => void = () => {};
  let reclaimSeat: () => void = () => {};
  let playAgainStatus: 'idle' | 'creating' | 'failed' = 'idle';
  // The rematch room this page already made (#825). Once it exists the button
  // is "Rematch" again and goes there: Back from the new game restored this
  // page from the back/forward cache stuck on a disabled "Creating", and a
  // second click must not open a second room.
  let playAgainUrl: string | null = null;
  // Previous active clock color across full clock renders, used to flash the
  // seated player's clock on the turn flip (mirrors the chess clock).
  let lastActiveClockColor: C | null = null;
  let clockDisplayTime = createClockDisplayTime();
  // The in-place question the player opened on the action row, and the
  // control to focus after the next rebuild of that row.
  let pendingConfirm: ConfirmAction | null = null;
  // Where New game goes once the server has ended this one.
  let leavingFor: string | null = null;
  let focusNext: string | null = null;
  const botLadder = createPostGameBotLadderController();

  function seatColor(): C | null {
    const seat = ctx.seat();
    return tenant.isColor(seat) ? seat : null;
  }

  // A seat's display label: the tenant's ink-aware override (banqi) or the seat name.
  function seatName(color: C): string {
    if (tenant.seatPlayerName) return tenant.seatPlayerName(color);
    const key = tenant.seatLabel?.(color) ?? SEAT_WORD_KEYS[color];
    return key ? t(key) : capitalize(color);
  }

  function variantName(): string {
    return t(tenant.displayName);
  }

  function reasonText(reason: string): string {
    // An agreed draw (#530) ends a game the same way in every variant.
    if (reason === 'agreement') return t('result.agreement');
    return t(tenant.reasonPhrase(reason));
  }

  // A seat's player name for chrome rows: the server-resolved name (account,
  // bot, engine) when known; "You" for the viewer's own anonymous seat
  // (matching the legacy chess clock); "Guest" for anyone else's anonymous
  // seat, the word /games and /watch already use for the same person, so a
  // spectator no longer reads "Red" in the room and "Guest" on the tile; and
  // the seat label only while the seat is empty.
  function playerName(color: C): string {
    const serverName = ctx.seatDisplayNames()[color];
    if (serverName) return serverName;
    if (color === ctx.seat()) return t('live.you');
    return ctx.seats()[color] ? t('watch.guest') : seatName(color);
  }

  function setRenderTarget(
    nextRefs: LiveRefs,
    callbacks: {
      reconnectNow: () => void;
      reclaimSeat?: () => void;
      sendSocket: (payload: unknown) => boolean;
    },
  ): void {
    refs = nextRefs;
    sendSocket = callbacks.sendSocket;
    reconnectNow = callbacks.reconnectNow;
    reclaimSeat = callbacks.reclaimSeat ?? (() => {});
  }

  function resetState(): void {
    playAgainStatus = 'idle';
    playAgainUrl = null;
    lastActiveClockColor = null;
    clockDisplayTime = createClockDisplayTime();
    pendingConfirm = null;
    focusNext = null;
    botLadder.reset();
  }

  // Hide/clear the chess-only panels of the shared live shell so a tenant room
  // never shows stale host chrome.
  function resetHostPanels(): void {
    if (!refs) return;
    refs.devViewsSection.hidden = true;
    refs.gameControlsSection.hidden = true;
    refs.promotion.hidden = true;
    refs.boardPaused.hidden = true;
    refs.capturesBottom.replaceChildren();
    refs.capturesTop.replaceChildren();
    refs.hiddenPool.replaceChildren();
    refs.clockTop.replaceChildren();
    refs.clockBottom.replaceChildren();
    refs.playerTop.replaceChildren();
    refs.playerBottom.replaceChildren();
    refs.clockNote.hidden = true;
  }

  // Renders the seat player rows (top/bottom of the boxed table, lichess round
  // anatomy) plus the two-seat clock in the shared clock slots. Top is the
  // opponent (relative to the viewer's orientation), bottom is the viewer.
  // Untimed games still get player rows, just no clocks.
  /**
   * Which of the two player panels a seat's line belongs in.
   *
   * With two seats it is move order: first mover on top. With four it cannot
   * be, because three of them would stack into the bottom box alongside the
   * viewer. Above two seats the rule becomes the one a player already expects
   * from the board: you are at the bottom, everybody else is above you.
   */
  function panelFor(color: unknown, index: number): 'top' | 'bottom' {
    if (tenant.colors.length <= 2) return index === 0 ? 'top' : 'bottom';
    return color === ctx.seat() ? 'bottom' : 'top';
  }

  /** A bot's seat in a two-seat bot room. A person's seat there has a member
   *  handle, or no server name at all (a guest reads "You" or "Guest"). */
  function isBotSeat(color: C): boolean {
    if (ctx.roomMode() !== 'pve' || tenant.colors.length !== 2 || color === ctx.seat()) {
      return false;
    }
    return Boolean(ctx.seatDisplayNames()[color]) && !ctx.seatProfiles()[color]?.handle;
  }

  /** Says a bot is a bot beside its name: "Fairy-Stockfish Level 2" alone could
   *  be a person's name to someone who never picked it (bot-stand-in.ts). */
  function appendBotBadge(playerLine: HTMLElement, color: C): void {
    if (!isBotSeat(color)) return;
    const badge = document.createElement('span');
    badge.className = 'clock-bot-badge';
    badge.textContent = t('watch.botBadge');
    playerLine.append(badge);
  }

  function appendSeatTags(playerLine: HTMLElement, color: C): void {
    for (const tag of tenant.seatTags?.(color) ?? []) {
      const el = document.createElement('span');
      el.className = 'clock-seat-tag';
      el.textContent = tag;
      playerLine.append(el);
    }
  }

  function appendSeatDisc(playerLine: HTMLElement, color: C): void {
    if (!variantSeatsHaveInk(ctx.gameSpecId)) return;
    const family = seatInkFamily(ctx.gameSpecId);
    if (family) playerLine.dataset.seatInkFamily = family;
    // A defined hook returning null means unbound, never the raw seat's ink.
    playerLine.append(
      seatDiscEl(tenant.seatInk ? tenant.seatInk(color) : color, 'clock-seat-disc'),
    );
  }

  function renderClocks(): void {
    if (!refs) return;
    refs.clockTop.replaceChildren();
    refs.clockBottom.replaceChildren();
    refs.playerTop.replaceChildren();
    refs.playerBottom.replaceChildren();
    const reconnecting = !ctx.recording?.() && isClockReconnecting(ctx.connectionState());
    const liveAt = clockDisplayTime(ctx.connectionState());
    refs.clockNote.hidden = !reconnecting;
    refs.clockNote.textContent = reconnecting ? `${t('live.statusReconnecting')}…` : '';

    const timeControl = ctx.timeControl();
    const recording = ctx.recording?.() ?? null;
    const recorded = recording?.clock ?? null;
    const clock: TenantWebClock<C> | null | undefined = recording
      ? recorded && timeControl
        ? {
            activeColor: recorded.final ? null : recorded.active,
            incrementMs: timeControl.incrementMs,
            initialMs: timeControl.initialMs,
            remainingMs: recorded.remainingMs,
            runningSince: null,
          }
        : null
      : ctx.clock();
    const view = ctx.view();
    const orientation = ctx.orientation();
    // Nobody sits at a recording, so no seat shows as present or away.
    const presence = (color: C): HTMLElement[] =>
      recording ? [] : [presenceDot(ctx.connectedSeats()[color] ?? false)];
    // The seats to render, bottom-most last.
    //
    // This was literally `[oppositeColor(orientation), orientation]`, a
    // two-seat list by construction: at a table of four it named two of the
    // four players and silently dropped the rest. Built from the tenant's own
    // seats it is the same pair for every two-seat variant and the whole table
    // for mahjong.
    const colors: C[] =
      tenant.colors.length <= 2
        ? [tenant.oppositeColor(orientation), orientation]
        : [...tenant.colors.filter((color) => color !== orientation), orientation];
    // A finished game's clock is stopped (no active side, not running) but its
    // times are final, not pregame: render them as real clocks, not dimmed.
    const ended = recording
      ? recorded?.final === true
      : view?.status.type === 'finished' || view?.status.type === 'aborted';
    const armed =
      !!clock &&
      (recording !== null || clock.activeColor !== null || clock.runningSince !== null || ended);

    if (!timeControl || !clock || !armed) {
      // Side to move before the clock arms (opt-in; clarifies the opener when seat names
      // aren't colors, e.g. banqi pre-flip).
      const pregameTurn =
        tenant.showPregameTurn && view?.status.type === 'playing' ? view.status.turn : null;
      colors.forEach((color, index) => {
        const isTurn = color === pregameTurn;
        const playerLine = document.createElement('span');
        playerLine.className = isTurn ? 'clock-player-line active' : 'clock-player-line';
        const serverName = ctx.seatDisplayNames()[color];
        // Same seat identity as the armed branch below: the dot and the 'You'
        // fallback belong to the seat, not to the clock. Before this a room read
        // "Black", dot-less, until the clock armed and the same row became "You"
        // with a dot, mid-game.
        playerLine.append(...presence(color));
        if (!recording) appendSeatDisc(playerLine, color);
        // The seat label is a placeholder for an unnamed seat, so only a
        // server-supplied name carries the seat's profile link.
        playerLine.append(
          playerNameEl(
            playerName(color),
            serverName ? profileTargetFor(ctx.seatProfiles()[color]) : null,
            'clock-name',
          ),
        );
        appendBotBadge(playerLine, color);
        appendSeatTags(playerLine, color);
        if (isTurn) {
          const toMove = document.createElement('span');
          toMove.className = 'clock-to-move';
          const chipLabel = tenant.turnChipLabel?.(color) ?? null;
          toMove.textContent = t(chipLabel ?? 'live.toMove');
          if (chipLabel) toMove.dataset.turnLabel = chipLabel;
          toMove.setAttribute('aria-hidden', 'false');
          playerLine.append(toMove);
        }
        (panelFor(color, index) === 'top' ? refs!.playerTop : refs!.playerBottom).append(
          playerLine,
        );
        if (!timeControl) return;
        const row = document.createElement('div');
        row.className = isTurn ? 'pregame active' : 'pregame';
        row.dataset.color = color;
        const time = document.createElement('strong');
        setClockText(time, clock ? clock.remainingMs[color] : timeControl.initialMs, false);
        row.append(time);
        (index === 0 ? refs!.clockTop : refs!.clockBottom).append(row);
      });
      // No pregame "clock starts after the opening moves" note (Brian,
      // 2026-10-02): the header already names the time control, and the
      // unarmed clocks say the rest.
      lastActiveClockColor = null;
      return;
    }

    const displayAt = ctx.isReplayLive() ? liveAt : (clock.runningSince ?? liveAt);
    const playing = recording ? !ended : view?.status.type === 'playing';
    const activeColor = playing ? clock.activeColor : null;
    const humanColor = seatColor();
    // Flash fires once on the turn flip into the seated player's clock; skip the
    // first armed render so the initial activation does not flash.
    const flashThisRender =
      playing &&
      humanColor !== null &&
      activeColor === humanColor &&
      lastActiveClockColor !== null &&
      lastActiveClockColor !== humanColor;
    colors.forEach((color, index) => {
      const isActive = activeColor === color;
      const row = document.createElement('div');
      row.dataset.color = color;
      row.className = isActive
        ? flashThisRender
          ? 'clock-time-row active just-activated'
          : 'clock-time-row active'
        : 'clock-time-row';
      const playerLine = document.createElement('span');
      playerLine.className = isActive ? 'clock-player-line active' : 'clock-player-line';
      playerLine.append(...presence(color));
      if (!recording) appendSeatDisc(playerLine, color);
      // playerName falls back to 'You' / the seat label when the server has no
      // name for the seat; those name nobody, so they stay plain text.
      playerLine.append(
        playerNameEl(
          playerName(color),
          ctx.seatDisplayNames()[color] ? profileTargetFor(ctx.seatProfiles()[color]) : null,
          'clock-name',
        ),
      );
      appendBotBadge(playerLine, color);
      appendSeatTags(playerLine, color);
      const toMove = document.createElement('span');
      toMove.className = 'clock-to-move';
      const chipLabel = tenant.turnChipLabel?.(color) ?? null;
      toMove.textContent = t(chipLabel ?? 'live.toMove');
      if (chipLabel) toMove.dataset.turnLabel = chipLabel;
      toMove.setAttribute('aria-hidden', isActive ? 'false' : 'true');
      playerLine.append(toMove);
      const time = document.createElement('strong');
      const remainingMs = clockRemainingMs(clock, color, displayAt);
      // A finished game's final times keep their tenths (lichess), which is
      // also what tells a 0:00 flag from a mate with 0.4 s left.
      setClockText(
        time,
        remainingMs,
        ended ? shouldShowFinalClockTenths() : shouldShowClockTenths(remainingMs, isActive),
      );
      row.append(time);
      applyClockEmphasis(row, remainingMs, isCorrespondence() ? null : timeControl.initialMs);
      const panel = panelFor(color, index);
      (panel === 'top' ? refs!.playerTop : refs!.playerBottom).append(playerLine);
      (panel === 'top' ? refs!.clockTop : refs!.clockBottom).append(row);
    });
    lastActiveClockColor = activeColor;
  }

  // A clock face. Correspondence reads in days and hours ("2d 23h", the
  // Fog Chess room's and the inbox's format), never "72:00:00" (#1058).
  function setClockText(el: HTMLElement, remainingMs: number, tenths: boolean): void {
    if (isCorrespondence()) el.textContent = formatDayClock(remainingMs);
    else setClockFace(el, formatClock(remainingMs, tenths));
  }

  // Lightweight per-tick refresh (100ms). Updates only the time text and
  // low-time emphasis on existing rows; falls back to a full clock render if
  // the rows have not been built yet.
  function tickClocks(): void {
    if (!refs) return;
    const clock = ctx.clock();
    const view = ctx.view();
    if (!clock || !ctx.timeControl() || view?.status.type !== 'playing') return;
    if (clock.activeColor === null && clock.runningSince === null) return;
    if (refs.clockTop.children.length === 0 || refs.clockBottom.children.length === 0) {
      renderClocks();
      return;
    }
    const liveAt = clockDisplayTime(ctx.connectionState());
    const displayAt = ctx.isReplayLive() ? liveAt : (clock.runningSince ?? liveAt);
    const seatedColor =
      ctx.connectionState() === 'connected' && ctx.isReplayLive() ? seatColor() : null;
    const rows = [...Array.from(refs.clockTop.children), ...Array.from(refs.clockBottom.children)];
    for (const row of rows as HTMLDivElement[]) {
      const color = row.dataset.color;
      if (!tenant.isColor(color)) continue;
      const isActive = clock.activeColor === color;
      const remainingMs = clockRemainingMs(clock, color, displayAt);
      if (color === seatedColor && view) {
        maybePlayLowTimeSound(view.id, remainingMs, ctx.timeControl()?.initialMs ?? null);
      }
      const strong = row.querySelector('strong');
      if (strong) setClockText(strong, remainingMs, shouldShowClockTenths(remainingMs, isActive));
      applyClockEmphasis(
        row,
        remainingMs,
        isCorrespondence() ? null : (ctx.timeControl()?.initialMs ?? null),
      );
    }
  }

  // The engine gave no usable move and the person won by it (bot-failure.ts).
  function botFailed(status: TenantWebView<C>['status']): boolean {
    return (
      status.type === 'finished' &&
      botFailedToMove({
        mode: ctx.roomMode(),
        status,
        viewerSeat: ctx.seat(),
        seatProfiles: ctx.seatProfiles(),
      })
    );
  }

  // "checkmate • Red is victorious": the meta card's status line, and the
  // result block's summary at the end of the move list.
  function finishedStatusLine(
    status: Extract<TenantWebView<C>['status'], { type: 'finished' }>,
  ): string {
    if (status.winner && botFailed(status))
      return t('result.colorVictorious', {
        reason: t('result.botFailedToMove'),
        color: seatName(status.winner),
      });
    // A tenant's own line is a finished sentence, often led by a handle
    // ("brianhliou wins on points"), so it is not capitalized.
    const own = tenant.finishedLine?.(status.winner, status.reason) ?? null;
    if (own !== null) return own;
    return capitalize(
      status.winner
        ? t('result.colorVictorious', {
            reason: reasonText(status.reason),
            color: seatName(status.winner),
          })
        : t('result.drawByReason', { reason: reasonText(status.reason) }),
    );
  }

  function finishedStatusTitle(
    status: Extract<TenantWebView<C>['status'], { type: 'finished' }>,
  ): string | null {
    return tenant.finishedTitle?.(status.winner, status.reason) ?? null;
  }

  // A seated player's handle and the opponent's after a two-seat game between
  // two people, for the "You lead Ana 13 : 9" subtitle (#1428). Guest and bot
  // seats carry no handle, and the server refuses any pair it does not count.
  function resultRivalryPair(): { handle: string; other: string } | null {
    if (ctx.roomMode() !== 'pvp' || tenant.colors.length !== 2) return null;
    const seat = seatColor();
    if (seat === null) return null;
    const profiles = ctx.seatProfiles();
    const handle = profiles[seat]?.handle;
    const other = profiles[tenant.oppositeColor(seat)]?.handle;
    return handle && other && handle !== other ? { handle, other } : null;
  }

  // The result at the end of the move list (postgame-panel.ts); null clears it.
  function renderResult(view: TenantWebView<C> | null): void {
    if (!refs) return;
    const status = view?.status;
    if (status?.type === 'finished') {
      const winnerIndex = status.winner ? tenant.colors.indexOf(status.winner) : null;
      renderGameResult(refs.actionSection, {
        score: tenant.colors.length === 2 ? resultScore(winnerIndex) : null,
        summary: finishedStatusLine(status),
        title: finishedStatusTitle(status),
        detail: tenant.finishedDetail?.(status.winner, status.reason) ?? null,
        rivalry: resultRivalryPair(),
      });
    } else if (status?.type === 'aborted') {
      renderGameResult(refs.actionSection, { score: null, summary: t('live.statusGameAborted') });
    } else {
      renderGameResult(refs.actionSection, null);
    }
  }

  // Lichess-style meta card: time control + mode headline, variant name, the
  // two seats as player rows (the viewer reads as "You"), and a stateful
  // bottom line (waiting / playing / result).
  function renderMeta(): void {
    if (!refs) return;
    const seat = seatColor();
    const detail = ctx.variantDetail?.() ?? null;
    const view = ctx.view();
    const status = view?.status ?? null;
    const tc = ctx.timeControl();
    // A correspondence room names its allowance; "1440+0" read as a broken clock.
    const days = tc?.daysPerMove;
    const tcLabel = !tc
      ? null
      : typeof days === 'number' && days > 0
        ? days === 1
          ? t('live.oneDayShort')
          : t('live.daysShort', { count: days })
        : compactPaceLabel(tc.initialMs, tc.incrementMs);

    let subline: string | null = null;
    let statusLine: string | null = null;
    let statusTitle: string | null = null;
    let statusDetail: string | null = null;
    const cardLine =
      status?.type === 'finished' && !botFailed(status)
        ? (tenant.finishedCardLine?.(status.winner, status.reason) ?? null)
        : null;
    if (cardLine) {
      statusLine = cardLine.line;
      statusTitle = cardLine.title;
      statusDetail = cardLine.detail;
    } else if (status?.type === 'finished') {
      // Capitalized like the result under the move list and the review card: the
      // two panels showed "points" and "Points" for the same game.
      statusLine = finishedStatusLine(status);
      statusTitle = finishedStatusTitle(status);
    } else if (status?.type === 'aborted') {
      statusLine = t('live.statusGameAborted');
    } else if (status?.type === 'playing') {
      subline = waitingForOpponent()
        ? t('live.statusWaitingForOpponent')
        : t('live.playingRightNow');
    }

    // The status line above names the winning COLOUR; these score the ROWS, so a
    // finished game says who won without a hop back to the discs. Scored on the
    // seats (status.winner is a seat), which is also what tenant.colors holds.
    const scores = seatResultScores(
      status?.type === 'finished' ? (status.winner ? `${status.winner}-wins` : 'draw') : null,
      tenant.colors,
    );

    const card = createGameMetaCard({
      markerId: roomMarkerId(ctx.gameSpecId),
      // A guest refused a rated seat never receives a snapshot, so the refusal
      // itself is what says the room is rated.
      headline: [
        tcLabel,
        ctx.rated?.() ||
        ctx.closeReason() === 'rated requires account' ||
        ctx.closeReason() === RATED_COUNTED_REASON
          ? t('live.modeRated')
          : t('live.modeCasual'),
      ],
      variantName: detail ? `${variantName()} · ${detail}` : variantName(),
      variantHref: localizedRulesHref(ctx.gameSpecId),
      variantHrefNewTab: true,
      subline,
      players: tenant.colors.map((color, index) => {
        const serverName = ctx.seatDisplayNames()[color];
        // The card's head names the game, so Misty drops it ("Misty Level 4");
        // the tooltip keeps the full name. A member seat (a handle) is a person
        // and keeps any name, as in brandSeatDisplayNames.
        const cardName =
          serverName === undefined ||
          ctx.gameSpecId === undefined ||
          ctx.seatProfiles()[color]?.handle
            ? serverName
            : cardMistyName(serverName, variantDisplayLabel(ctx.gameSpecId));
        const noDisc = !variantSeatsHaveInk(ctx.gameSpecId);
        // Beside a disc the colour is already drawn, so an anonymous seat reads
        // "You" or "Guest", not "Guest (Red)" (2026-11-24); the colour word goes
        // to screen readers through colorLabel, since the disc is aria-hidden.
        // With no disc the colour stays in the visible name.
        const anonymousName =
          color === seat
            ? noDisc
              ? t('live.youAre', { color: seatName(color) })
              : t('live.you')
            : ctx.seats()[color]
              ? noDisc
                ? t('live.guestAre', { color: seatName(color) })
                : t('watch.guest')
              : seatName(color);
        const name =
          cardName ?? (tenant.seatPlayerName ? tenant.seatPlayerName(color) : anonymousName);
        return {
          score: scores[index] ?? null,
          // The disc wants the INK, not the seat. When a server display name exists it
          // replaces the ink-aware seatLabel below, so the disc is the ONLY colour cue
          // left on the row — a raw seat here is silently wrong for half of all flip
          // games rather than merely inconsistent.
          color: tenant.seatInk ? tenant.seatInk(color) : color,
          noDisc,
          // A tenant that names its own seats (Xiangqi Mahjong) has no colour word,
          // and an empty seat's name already is the colour.
          ...(tenant.seatPlayerName || name === seatName(color)
            ? {}
            : { colorLabel: seatName(color) }),
          // Same rule as the clock rows: only a server-supplied name links.
          profile: serverName ? profileTargetFor(ctx.seatProfiles()[color]) : null,
          ...(cardName !== serverName && serverName ? { fullName: serverName } : {}),
          name,
          isEngine: isBotSeat(color),
        };
      }),
      status: statusLine,
      statusTitle,
      statusDetail,
    });
    refs.gameInfo.replaceChildren(card.el);
    if (ctx.debugRequested()) {
      refs.roomMeta.textContent = `${variantName()}${seat ? ` · Playing as ${seatName(seat)}` : ''}`;
    }
  }

  // A days-per-move room. Read off the time control the server sends with every
  // snapshot: the tenants' roomMode never says 'correspondence', so the branch
  // that keyed on it was dead in every real room (2026-10-06, a jieqi
  // correspondence game showed the invite and an 86390s countdown).
  function isCorrespondence(): boolean {
    const days = ctx.timeControl()?.daysPerMove;
    return ctx.roomMode() === 'correspondence' || (typeof days === 'number' && days > 0);
  }

  // The pregame opponent seat for a seated viewer, or null when there is no
  // pregame to wait through (not playing, past the first full move, socket
  // down, spectator).
  function pregameOpponent(): C | null {
    const view = ctx.view();
    if (view?.status.type !== 'playing' || view.moveNumber >= 2) return null;
    if (ctx.connectionState() !== 'connected') return null;
    const seat = seatColor();
    return seat === null ? null : tenant.oppositeColor(seat);
  }

  // The invite window: the opponent's seat is UNCLAIMED in a room the viewer
  // shares by link (a friend room, rated or casual). Keyed on the seat, never
  // on the occupant's connection: an opponent who holds the seat (a
  // correspondence player between moves, a friend whose tab dropped, an
  // engine) is not someone to invite. A lobby room has no link to share.
  // Correspondence seeks seat both accounts at accept, so their rooms never
  // open it; a direct correspondence invite (#1059) does, like a live one.
  function inviteWindowOpen(): boolean {
    const opponent = pregameOpponent();
    if (opponent === null || ctx.lobbyMatch()) return false;
    return !ctx.seats()[opponent];
  }

  // A lobby room whose paired opponent has not connected yet: the no-show
  // window (LOBBY_NO_SHOW_ABORT_MS), shown as "waiting", never as an invite.
  function lobbyOpponentMissing(): boolean {
    const opponent = pregameOpponent();
    if (opponent === null || !ctx.lobbyMatch()) return false;
    return ctx.connectedSeats()[opponent] !== true;
  }

  // A live room's invite window, which only a friend-link room opens: lobby
  // rooms never do, and rematch and challenge rooms seat both players up front.
  // The creator sees the invite card over the board (#1436, #1462) in place of
  // the older "Invite opponent" notice and Copy invite button, which
  // correspondence invites keep. Kept across renders so a pong or a presence
  // frame does not reset "Link copied" or reopen a card the player closed.
  // The waiting notice carries "Show invite" in place of the card's
  // instruction, so nothing but the open card sits over the board.
  const friendInviteCard = createFriendInviteCard();

  function friendInviteCardOpen(): boolean {
    return refs !== null && !ctx.recording?.() && liveFriendInviteOpen();
  }

  function syncFriendInviteCard(): void {
    const open = friendInviteCardOpen();
    friendInviteCard.sync({
      open,
      room: ctx.room(),
      host: open ? (refs?.board.closest<HTMLElement>('.board-stage') ?? null) : null,
      ...(open ? { url: friendInviteLink() } : {}),
    });
  }

  function liveFriendInviteOpen(): boolean {
    return inviteWindowOpen() && !isCorrespondence();
  }

  function waitingForOpponent(): boolean {
    return inviteWindowOpen() || lobbyOpponentMissing();
  }

  function renderRoomActions(): void {
    syncFriendInviteCard();
    if (!refs) return;
    const row = document.createElement('div');
    row.className = 'room-actions-row';
    const view = ctx.view();
    // A recording is the review itself: nothing to rematch, nobody to invite.
    if (ctx.recording?.()) {
      clearPostGameSheet(refs.roomActions);
      refs.roomActions.replaceChildren();
      return;
    }

    if (view?.status.type === 'finished') {
      // Rematch / New opponent / Review game (postgame-panel.ts). Only a seated
      // player gets the first two: a spectator used to be offered "Play again",
      // which opened a game of their own from someone else's room. A PvP seat
      // gets the tenant's mutual rematch block (jieqi: tenant-rematch.ts);
      // tenants without one (rematchControls defaults to null) get New
      // opponent and Review.
      const seat = seatColor();
      const seated = seat !== null;
      const mode = ctx.roomMode();
      const variant = tenantSpecId();
      const rematch = !seated
        ? null
        : mode === 'pvp'
          ? ctx.rematchControls(sendSocket)
          : mode === 'pve'
            ? playAgainButton()
            : null;
      const ladder = botLadder.build({
        roomId: ctx.room(),
        variant,
        mode,
        seated,
        // A win because the bot failed to move earns no level.
        playerWon:
          seated &&
          view.status.winner !== null &&
          view.status.winner === seat &&
          !botFailed(view.status),
        engineId: ctx.pveEngineId?.() ?? null,
        usedUndo: ctx.usedUndo?.() === true,
        buildChallengeBody: (nextEngineId) =>
          withPlayableClock(
            { ...playAgainBody(), mode: 'pve', engineId: nextEngineId },
            nextEngineId,
          ),
        postRoom: (body) =>
          postWithBrowserIdentity('/api/rooms', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }),
        onChange: () => renderRoomActions(),
      });
      renderPostGameActions(refs.roomActions, {
        variant,
        mode,
        seated,
        rematch,
        reviewHref: tenant.reviewUrl(ctx.room()),
        botLadderBanner: ladder.banner,
        nextBotChallenge: ladder.nextBotButton,
        guestSignInNote: ladder.guestSignInNote,
      });
      return;
    }
    clearPostGameSheet(refs.roomActions);
    refs.roomActions.replaceChildren();
    // Aborted games offer NO play-again: an instant new room after an abort
    // creates a fresh solo room where the mover can play before the opponent
    // joins. No Home button either (lichess parity): the site nav is the way
    // out, and the empty host collapses its row. A seated player in a bot game
    // gets New game, the link to the setup dialog the finished panel offers.
    if (view?.status.type === 'aborted') {
      const again =
        seatColor() !== null ? abortedGameActions(tenantSpecId(), ctx.roomMode()) : null;
      if (again) refs.roomActions.append(again);
      return;
    }
    // A guest who opened a correspondence invite (#1059) is asked to sign in
    // once the friend has sat: the game now runs for days, and only an account
    // gets an email when it is their move. The sign-in returns here and the
    // reconnect binds this seat to the account (server seat-session.ts).
    if (guestCorrespondenceSeat()) {
      refs.roomActions.append(guestCorrespondenceNotice());
      return;
    }
    // The invite link only while the opponent's seat is unclaimed in a room
    // shared by link: never in a lobby room, a bot game (the engine holds its
    // seat) or a correspondence seek game (both accounts seated at accept), and not
    // once both seats are taken, where the button used to sit in the column
    // for the whole game (Brian's playtest, 2026-10-02).
    if (!inviteWindowOpen()) return;

    // The invite card is over the board (syncFriendInviteCard); the column
    // keeps nothing for it, so it does not change height when the friend sits.
    if (liveFriendInviteOpen()) return;
    row.append(copyInviteButton());
    refs.roomActions.append(row);
  }

  // The chrome is variant-erased, so the spec id comes off the play-again body
  // the tenant already builds (tenants key it 'gameSpecId'; the chess-shell
  // shape uses 'variant'). Unknown shapes yield undefined, which fails closed
  // into no invite button.
  function tenantSpecId(): string | undefined {
    const body = ctx.playAgainRequestBody();
    if (typeof body.gameSpecId === 'string') return body.gameSpecId;
    if (typeof body.variant === 'string') return body.variant;
    return undefined;
  }

  // A seated guest in a days-per-move game whose opponent has taken a seat. A
  // guest can hold a correspondence seat only as the invite's creator; the
  // friend's seat already needs an account.
  function guestCorrespondenceSeat(): boolean {
    if (!isCorrespondence() || isLikelySignedIn()) return false;
    if (ctx.view()?.status.type !== 'playing') return false;
    const seat = seatColor();
    if (seat === null) return false;
    return Boolean(ctx.seats()[tenant.oppositeColor(seat)]);
  }

  function guestCorrespondenceNotice(): HTMLElement {
    const notice = document.createElement('div');
    notice.className = 'action-notice default correspondence-guest-notice';
    const signIn = document.createElement('a');
    signIn.href = loginHrefForCurrentPage();
    signIn.textContent = t('correspondence.signIn');
    notice.append(noticeBody(t('live.correspondenceGuestSignIn')), signIn);
    return notice;
  }

  function copyInviteButton(): HTMLButtonElement {
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'primary';
    copy.textContent = t('live.copyInvite');
    copy.addEventListener('click', () => {
      navigator.clipboard
        ?.writeText(tagShareUrl(window.location.href, 'invite'))
        .then(() => {
          copy.textContent = t('live.linkCopied');
          setTimeout(() => {
            copy.textContent = t('live.copyInvite');
          }, 2000);
        })
        .catch(() => {});
    });
    return copy;
  }

  function playAgainButton(): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = playAgainStatus === 'failed' ? 'danger' : 'primary';
    button.disabled = playAgainStatus === 'creating';
    button.textContent =
      playAgainStatus === 'creating'
        ? t('setup.creating')
        : playAgainStatus === 'failed'
          ? t('live.tryPlayAgain')
          : t('live.rematch');
    button.addEventListener('click', () => {
      void createPlayAgainRoom();
    });
    return button;
  }

  // A bot rematch swaps sides (lichess): the seat opposite this game's. The
  // tenants used to send 'random' (xiangqi, fortress, atomic, duck, crazyhouse,
  // dark xiangqi), so a rematch kept the player's colour half the time; only
  // banqi and jungle alternated, each in its own body. Seat names are the
  // preferredColor tokens for every two-seat tenant (red/black), and on the
  // flip variants they are move order, so this alternates who opens. A table
  // of four (mahjong) keeps the tenant's own body.
  function playAgainBody(): Record<string, unknown> {
    const engineId = ctx.pveEngineId?.() ?? null;
    const body = withPlayableClock(withRoomBot(ctx.playAgainRequestBody(), engineId), engineId);
    const seat = seatColor();
    if (seat === null || tenant.colors.length !== 2) return body;
    return { ...body, preferredColor: tenant.oppositeColor(seat) };
  }

  async function createPlayAgainRoom(): Promise<void> {
    if (playAgainStatus === 'creating') return;
    if (playAgainUrl) {
      noteInAppRoomEntry(playAgainUrl);
      window.location.assign(nextRoomHref(playAgainUrl));
      return;
    }
    playAgainStatus = 'creating';
    renderRoomActions();
    try {
      const body = playAgainBody();
      const response = await postWithBrowserIdentity('/api/rooms', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      // One bot game at a time (#1459): the ask links the game in progress.
      if (!response.ok && (await showBotGameInProgressIfRefused(response))) {
        playAgainStatus = 'idle';
        renderRoomActions();
        return;
      }
      if (!response.ok) throw new Error(`play-again failed: ${response.status}`);
      const data = (await response.json()) as { url?: string };
      if (!data.url) throw new Error('play-again did not return a URL');
      rememberBotRoomRequest(body);
      playAgainUrl = data.url;
      playAgainStatus = 'idle';
      renderRoomActions();
      noteInAppRoomEntry(data.url);
      window.location.assign(nextRoomHref(data.url));
    } catch (err) {
      console.warn(err);
      playAgainStatus = 'failed';
      renderRoomActions();
    }
  }

  function renderActionStatus(): void {
    if (!refs) return;
    const restoreReopenFocus = friendInviteCard.keepReopenFocus();
    refs.actionStatus.replaceChildren();
    refs.actionSection.hidden = false;
    const view = ctx.view();
    renderResult(view);
    // During normal connected play, hide the turn notice — the board, clocks,
    // and turn flash already convey whose move it is. Scrubbing the move list
    // stays hidden too: the notice used to appear for a scrubbed replay
    // ("Viewing replay"), which inserted a 70px row into the rail on every
    // step back and pushed the whole table around (2026-09-20). The scrubbed
    // state is carried by the replay controls (the "Last move" button lights
    // up) and by the board itself (a click on it jumps back to live), neither
    // of which changes the layout. The invite window ("Invite opponent") still
    // shows, and a spectator or a finished room keeps the notice as before.
    if (
      view?.status.type === 'playing' &&
      seatColor() !== null &&
      ctx.connectionState() === 'connected' &&
      !waitingForOpponent() &&
      !isCorrespondence()
    ) {
      refs.actionSection.hidden = true;
      return;
    }
    // Scrubbed off live, as anyone: the lit jump-to-latest arrow marks it.
    if (!ctx.isReplayLive() && ctx.connectionState() === 'connected') {
      refs.actionSection.hidden = true;
      return;
    }
    // A finished or aborted game says so in the result block at the end of the
    // move list; the notice would repeat it between the list and the actions.
    // Scrubbing a finished game shows no "Viewing replay" notice either: there
    // is no move to make, and the lit jump-to-latest arrow marks the state.
    // A dropped socket does not bring it back: the game is over, the result
    // is on screen, and the socket reconnects on its own. Only a refused or
    // moved session still warrants the notice.
    if (
      (view?.status.type === 'finished' || view?.status.type === 'aborted') &&
      ctx.connectionState() !== 'rejected' &&
      ctx.connectionState() !== 'displaced'
    ) {
      refs.actionSection.hidden = true;
      return;
    }
    const notice = document.createElement('div');

    if (!tenant.enabled()) {
      notice.className = 'action-notice danger';
      notice.append(
        noticeTitle(t('live.roomDisabledTitle', { variant: variantName() })),
        noticeBody(t('live.roomDisabledBody')),
      );
      refs.actionStatus.append(notice);
      return;
    }

    // Before the first board the overlay on the board says "Loading game" (or
    // "Reconnecting"); a second card here would only repeat it.
    if (gameLoadingPhase(ctx.connectionState(), view !== null) !== null) {
      refs.actionSection.hidden = true;
      return;
    }
    notice.className = `action-notice ${actionTone(view)}`;
    notice.append(noticeTitle(actionTitle(view)));
    // A signed-out invitee (#1058): who asked, the game and the pace head the
    // notice, with the variant's start board under it, before "Sign in".
    // A visitor watching the room already has the real board above the notice,
    // so a second start board would only repeat it.
    const invite = invitePreview();
    if (invite && !watchingCorrespondenceInvite()) {
      notice.classList.add('room-invite-notice');
      notice.append(buildRoomInviteBoard(invite.gameSpecId));
    }
    // The creator of a friend room: "Show invite" opens the card over the
    // board, and stands where its instruction would only repeat the card's.
    // It stays while the seat is open, card open or closed, so closing the
    // card moves nothing.
    if (friendInviteCardOpen()) {
      notice.append(friendInviteCard.reopenControl());
    } else {
      const bodyText = actionBody(view);
      if (bodyText) notice.append(noticeBody(bodyText));
    }
    // An account-gated seat (rated, correspondence): the guest gets a way in.
    // The login href carries this room as the auth referrer, so signing in
    // brings them straight back here and the reconnect seats them.
    if (
      (ctx.connectionState() === 'rejected' && accountGatedRejection()) ||
      watchingCorrespondenceInvite()
    ) {
      const signIn = document.createElement('a');
      signIn.href = loginHrefForCurrentPage();
      signIn.textContent = t('live.signInTakeSeat');
      notice.append(signIn);
    }
    // A signed-out visitor may be one of the two players on another device;
    // signing in reclaims an account seat and lands back on this room.
    if (liveGameRejection() && !isLikelySignedIn()) {
      const signIn = document.createElement('a');
      signIn.href = loginHrefForCurrentPage();
      signIn.textContent = t('live.signInIfPlayer');
      notice.append(signIn);
    }
    if (ctx.connectionState() === 'disconnected' || ctx.connectionState() === 'reconnecting') {
      const reconnect = document.createElement('button');
      reconnect.type = 'button';
      reconnect.textContent = t('live.reconnectNow');
      reconnect.addEventListener('click', () => reconnectNow());
      notice.append(reconnect);
    }
    // Another device took the seat; tabs of this browser never land here.
    if (ctx.connectionState() === 'displaced') {
      const playHere = document.createElement('button');
      playHere.type = 'button';
      playHere.dataset.playHere = '';
      playHere.textContent = t('live.playHere');
      playHere.addEventListener('click', () => reclaimSeat());
      notice.append(playHere);
    }
    refs.actionStatus.append(notice);
    restoreReopenFocus();
  }

  function actionTone(view: TenantWebView<C> | null): 'danger' | 'default' | 'pending' | 'success' {
    // Not an error: the room is fine, the game is simply not public yet, or it
    // is an invitation waiting on a sign-in.
    if (liveGameRejection() || invitePreview()) return 'default';
    if (ctx.connectionState() === 'rejected' || ctx.connectionState() === 'displaced') {
      return 'danger';
    }
    if (!view || ctx.connectionState() !== 'connected') return 'pending';
    if (!ctx.isReplayLive()) return 'default';
    if (view.status.type === 'playing' && ctx.seat() === view.status.turn) return 'success';
    return 'default';
  }

  // Seat refusals that a sign-in fixes (seat-session.ts); the same pair the
  // Fog Chess room answers with a sign-in link (live-status rejectedSignInHref).
  function accountGatedRejection(): 'rated' | 'correspondence' | null {
    if (ctx.closeReason() === 'rated requires account') return 'rated';
    if (ctx.closeReason() === 'correspondence requires account') return 'correspondence';
    return null;
  }

  // A signed-out friend watching a correspondence invite whose seat is still
  // empty: the server refused the seat only for want of an account and let them
  // watch instead (variant-tenant/ws.ts), naming the refusal on the hello. Once
  // somebody takes the seat they are an ordinary spectator.
  function watchingCorrespondenceInvite(): boolean {
    if (ctx.connectionState() !== 'connected' || ctx.seat() !== 'spectator') return false;
    if (ctx.seatRefusal?.() !== 'correspondence requires account') return false;
    const seats = ctx.seats();
    return tenant.colors.some((color) => !seats[color]);
  }

  // A full room whose class hides the board from spectators until the game
  // ends (fog, concealed hands), refused while live (server variant-tenant/ws.ts).
  function liveGameRejection(): boolean {
    return ctx.connectionState() === 'rejected' && ctx.closeReason() === LIVE_GAME_NO_SEAT_REASON;
  }

  function actionTitle(view: TenantWebView<C> | null): string {
    if (ctx.connectionState() === 'rejected') {
      const gated = accountGatedRejection();
      if (gated === 'rated' || ctx.closeReason() === RATED_COUNTED_REASON)
        return t('live.titleRatedGame');
      if (gated === 'correspondence') {
        const invite = loadedRoomInvitePreview(ctx.room());
        return invite ? roomInviteHeading(invite) : t('correspondence.heading');
      }
      if (liveGameRejection()) return t('live.titleGameInProgress');
      return ctx.closeReason() === 'play disabled'
        ? t('live.titlePlayingOff')
        : t('live.titleRoomUnavailable');
    }
    if (ctx.connectionState() === 'displaced') return t('live.statusOpenElsewhere');
    if (!view) return gameLoadingLabel('loading');
    if (watchingCorrespondenceInvite()) {
      const invite = loadedRoomInvitePreview(ctx.room());
      return invite ? roomInviteHeading(invite) : t('correspondence.heading');
    }
    if (!ctx.isReplayLive()) return t('live.titleViewingReplay');
    if (lobbyOpponentMissing()) return t('live.statusWaitingForOpponent');
    if (liveFriendInviteOpen()) return t('live.statusWaitingForOpponent');
    if (inviteWindowOpen()) return t('live.titleInviteOpponent');
    if (view.status.type === 'finished') return t('live.titleGameFinished');
    if (view.status.type === 'aborted') return t('live.statusGameAborted');
    if (ctx.seat() === view.status.turn) return t('live.statusYourMove');
    const host = hostOpponent(view);
    if (host && hostFirstMove(view) === 'host') {
      return t('correspondence.hostMovesFirstTitle', { name: host.name });
    }
    // A correspondence player between moves: whose reply the game waits on.
    const opponentName = correspondenceOpponentName(view);
    if (opponentName) return t('correspondence.waitingOnName', { name: opponentName });
    return t('puzzle.toMove', { color: seatName(view.status.turn) });
  }

  // The invite preview for a signed-out visitor refused a correspondence seat,
  // once loaded; the first call fetches it and re-renders the notice on arrival.
  function invitePreview() {
    const refused =
      ctx.connectionState() === 'rejected' && accountGatedRejection() === 'correspondence';
    if (!refused && !watchingCorrespondenceInvite()) return null;
    return roomInvitePreview(ctx.room(), () => {
      renderActionStatus();
      renderBoardStatus();
    });
  }

  // The opponent's name when the viewer is seated in a correspondence game the
  // opponent is to move in, else null.
  function correspondenceOpponentName(view: TenantWebView<C>): string | null {
    if (!isCorrespondence() || view.status.type !== 'playing') return null;
    const seat = seatColor();
    if (seat === null || seat === view.status.turn) return null;
    return ctx.seatDisplayNames()[view.status.turn as C] || null;
  }

  // Play Brian (#1058): the seated player's opponent is the site's host. Its
  // seat and display name, or null in any other room. The host handle loads
  // once; on arrival the notice and the game controls redraw.
  function hostOpponent(view: TenantWebView<C> | null): { color: C; name: string } | null {
    if (!view || !isCorrespondence() || view.status.type !== 'playing') return null;
    const seat = seatColor();
    if (seat === null) return null;
    const color = tenant.oppositeColor(seat);
    const handle = ctx.seatProfiles()[color]?.handle;
    const name = ctx.seatDisplayNames()[color];
    if (!handle || !name) return null;
    const host = correspondenceHostHandle(() => {
      renderActionStatus();
      renderGameControls();
    });
    return host && handle === host ? { color, name } : null;
  }

  // A host game's first moves say who moves and what the pace is, calmly, in
  // the status row, instead of the first-move abort countdown (that line read
  // as "this game may vanish", and on a phone it sat over the board).
  function hostFirstMove(view: TenantWebView<C> | null): 'host' | 'you' | null {
    if (view?.status.type !== 'playing' || view.moveNumber >= 2) return null;
    const host = hostOpponent(view);
    if (!host) return null;
    if (view.status.turn !== host.color) return 'you';
    // The host to move in the first full move: only the first mover has not moved yet.
    return tenant.colors[0] === host.color ? 'host' : null;
  }

  // The host is a person, not a bot, and replies within the pace: said while
  // the game waits on him, and on the visitor's first move (a phone shows the
  // status row's body, not the side column, so it is said there too).
  function hostRoomNote(view: TenantWebView<C>): string | null {
    const host = hostOpponent(view);
    const days = ctx.timeControl()?.daysPerMove;
    if (!host || typeof days !== 'number' || view.status.type !== 'playing') return null;
    const first = hostFirstMove(view);
    if (first === 'host') return t('correspondence.hostMovesFirstBody', { name: host.name });
    if (first === 'you') return t('correspondence.hostYourFirstMove', { name: host.name, days });
    if (view.status.turn !== host.color) return null;
    return t('correspondence.hostRoomNote', { name: host.name, days });
  }

  function actionBody(view: TenantWebView<C> | null): string {
    if (ctx.connectionState() === 'rejected') {
      // The per-account play lock is not a property of the room, so the tenant's
      // "this room is not active" line would send the player off to create
      // another invite that will be refused the same way. Nor is an account
      // gate: the room is fine, the guest just needs to sign in.
      const gated = accountGatedRejection();
      if (gated === 'rated') return t('live.rejectedRatedAccount');
      if (gated === 'correspondence') return t('live.rejectedCorrespondenceAccount');
      // Both seats would be stats-excluded accounts: signing in will not help,
      // so no CTA.
      if (ctx.closeReason() === RATED_COUNTED_REASON) return t('live.rejectedRatedCountedAccount');
      if (liveGameRejection())
        return t(tenant.liveGameRejectedBody ?? 'live.roomLiveGameSeatedOnly');
      if (ctx.closeReason() === 'play disabled') return t('live.roomPlayDisabled');
      const byReason = tenant.rejectedBodyByReason?.[ctx.closeReason()];
      return t(byReason ?? tenant.rejectedBody ?? 'live.roomNotActive', {
        variant: variantName(),
      });
    }
    if (ctx.connectionState() === 'displaced') return t('live.bodyOpenElsewhere');
    if (!view) return '';
    if (watchingCorrespondenceInvite()) return t('live.rejectedCorrespondenceAccount');
    if (!ctx.isReplayLive()) return t('live.roomReturnToLatest');
    if (lobbyOpponentMissing()) return t('live.roomWaitingOpponentConnect');
    if (liveFriendInviteOpen()) return t('live.friendLinkInstruction');
    if (inviteWindowOpen()) return t('live.roomInviteBody');
    if (view.status.type === 'finished') {
      if (botFailed(view.status))
        return t('result.reasonOnly', { reason: t('result.botFailedToMove') });
      const own = tenant.finishedLine?.(view.status.winner, view.status.reason) ?? null;
      if (own !== null) return `${own}.`;
      const reason = reasonText(view.status.reason);
      return view.status.winner
        ? t('result.colorWinsBy', { color: seatName(view.status.winner), reason })
        : t('result.drawBy', { reason });
    }
    if (view.status.type === 'aborted') {
      return t('live.roomAbortedBody');
    }
    if (ctx.seat() === 'spectator') return t(tenant.spectatorBody);
    if (ctx.seat() === view.status.turn) return hostRoomNote(view) ?? t(tenant.selectInstruction);
    return hostRoomNote(view) ?? t('live.roomWaitingOpponent');
  }

  // The in-game action row (#530, lichess shape): icon buttons under the move
  // list, ½ to offer a draw and a flag to resign (an X to abort before move
  // two). With the "confirm game actions" preference on, a press turns the
  // row into a one-line question in place (✗ prompt ✓) instead of a modal; an
  // opponent's offer takes the same line. The row is rebuilt on every render,
  // so the open question lives here and focus is carried across rebuilds.
  function renderGameControls(): void {
    if (!refs) return;
    const active = document.activeElement;
    const focusedAction =
      active instanceof HTMLElement && refs.gameControls.contains(active)
        ? (active.dataset.gameAction ?? null)
        : null;
    refs.gameControls.replaceChildren();
    refs.gameControlsSection.hidden = true;
    const view = ctx.view();
    const newGameHref =
      tenant.undoAgainstBot && ctx.roomMode() === 'pve' && seatColor() !== null
        ? newOpponentHref(tenantSpecId(), 'pve')
        : null;
    // The game New game was asked from is over: on to the next one.
    if (leavingFor !== null && view && view.status.type !== 'playing') {
      window.location.assign(leavingFor);
      return;
    }
    setNewGameHandler(
      refs.gameControls,
      newGameHref !== null && view?.status.type === 'playing' && mayEnd(view)
        ? () => ask('new-game')
        : null,
    );
    if (view?.status.type !== 'playing' || seatColor() === null) {
      pendingConfirm = null;
      return;
    }

    const own = tenant.gameActions?.() ?? null;
    if (own?.kind === 'panel') {
      pendingConfirm = null;
      refs.gameControls.replaceChildren(...own.elements);
      refs.gameControlsSection.hidden = own.elements.length === 0;
      return;
    }
    const slot = own?.kind === 'slot' ? own.elements : [];

    const children: HTMLElement[] = [];
    const isSideToMove = view.status.turn === ctx.seat();
    const abortPhase = view.moveNumber < 2 && tenant.userAbort !== false;
    const draw = drawState(view);
    // A question whose action stopped applying (the turn passed, an offer
    // arrived, the game moved past abort) closes on its own.
    if (pendingConfirm === 'abort' && !(abortPhase && isSideToMove)) pendingConfirm = null;
    if (pendingConfirm === 'resign' && abortPhase) pendingConfirm = null;
    if (pendingConfirm === 'draw' && draw.kind !== 'idle') pendingConfirm = null;

    // The abort countdown shows to both seats (timing only, no board state) so
    // the waiting side understands the pause. A tenant with no abort still
    // shows the no-show countdown before every seat has moved; Resign is the
    // way out there.
    // A host game says its first moves in the status row instead (hostFirstMove).
    if (view.moveNumber < 2 && ctx.abortDeadline() !== null && hostOpponent(view) === null) {
      const countdown = document.createElement('span');
      countdown.className = 'abort-countdown';
      countdown.dataset.abortCountdown = '';
      countdown.textContent = abortCountdownText(isSideToMove);
      children.push(countdown);
    }
    // Post-move-1: only the present winning seat receives forfeitDeadline, so
    // this banner always reads from the beneficiary's point of view.
    if (!abortPhase && ctx.forfeitDeadline() !== null) {
      const banner = document.createElement('span');
      banner.className = 'forfeit-countdown';
      banner.dataset.forfeitCountdown = '';
      banner.textContent = forfeitCountdownText();
      children.push(banner);
    }

    if (pendingConfirm !== null) {
      children.push(confirmQuestion(pendingConfirm));
    } else if (draw.kind === 'incoming') {
      children.push(
        questionRow({
          kind: 'draw-offer',
          prompt: t('live.opponentOffersDraw'),
          no: {
            action: 'decline',
            label: t('live.declineDraw'),
            onClick: () => sendSocket({ type: 'draw:decline' }),
          },
          yes: {
            action: 'accept',
            label: t('live.acceptDraw'),
            onClick: () => sendSocket({ type: 'draw:accept' }),
          },
        }),
      );
    } else if (abortPhase) {
      children.push(...slot);
      // Only the side to move may abort.
      if (isSideToMove) {
        children.push(
          actionButton('abort', t('live.abort'), GAME_ACTION_ICON_CROSS, () => ask('abort'), true),
        );
      }
    } else {
      children.push(...slot);
      const undo = undoControl();
      if (undo) children.push(undo);
      const drawEl = drawControl(draw);
      if (drawEl) children.push(drawEl);
      children.push(
        actionButton('resign', t('live.resign'), GAME_ACTION_ICON_FLAG, () => ask('resign'), true),
      );
    }

    refs.gameControls.replaceChildren(...children);
    refs.gameControlsSection.hidden = children.length === 0;

    const focusTarget = focusNext ?? focusedAction;
    focusNext = null;
    if (focusTarget) {
      refs.gameControls
        .querySelector<HTMLElement>(`[data-game-action="${focusTarget}"]`)
        ?.focus({ preventScroll: true });
    }
  }

  // The press on resign, abort or ½: the question in place, or the action at
  // once when the player turned confirmations off.
  function ask(action: ConfirmAction): void {
    if (!readAccountPreferences().confirmGameActions) {
      act(action);
      return;
    }
    pendingConfirm = action;
    focusNext = 'confirm-yes';
    renderGameControls();
  }

  // Before both sides have moved a game is aborted, and only by the side on move.
  function mayEnd(view: TenantWebView<C>): boolean {
    if (view.status.type !== 'playing') return false;
    return view.moveNumber >= 2 || view.status.turn === ctx.seat();
  }

  function act(action: ConfirmAction): void {
    if (action !== 'new-game') {
      sendSocket(CONFIRM_PAYLOAD[action]);
      return;
    }
    // One bot game at a time, so this one ends first: aborted before both sides
    // have moved, resigned after. The page leaves when the server says it is over.
    const view = ctx.view();
    const abort = view?.status.type === 'playing' && view.moveNumber < 2;
    if (!sendSocket({ type: abort ? 'abort' : 'resign' })) return;
    leavingFor = newOpponentHref(tenantSpecId(), 'pve');
  }

  // Taking a move back costs nothing and is asked for often: no question first.
  function undoControl(): HTMLElement | null {
    if (!tenant.undoAgainstBot || ctx.roomMode() !== 'pve') return null;
    return actionButton(
      'undo',
      t('live.undo'),
      GAME_ACTION_ICON_UNDO,
      ctx.canUndo?.() ? () => sendSocket({ type: 'undo' }) : null,
    );
  }

  function confirmQuestion(action: ConfirmAction): HTMLElement {
    const close = (refocus: string | null) => {
      pendingConfirm = null;
      focusNext = refocus;
      renderGameControls();
    };
    return questionRow({
      kind: action,
      prompt: t(CONFIRM_PROMPT[action]),
      no: { action: 'confirm-no', label: t('setup.cancel'), onClick: () => close(action) },
      yes: {
        action: 'confirm-yes',
        label: t(CONFIRM_LABEL[action]),
        onClick: () => {
          act(action);
          close(null);
        },
      },
      onEscape: () => close(action),
    });
  }

  type QuestionButton = { action: string; label: string; onClick: () => void };

  // One line: ✗, the prompt, ✓. The ✓ sits at the end of the line, where the
  // flag was, so a double press on the flag never lands on it by accident.
  function questionRow(opts: {
    kind: string;
    prompt: string;
    no: QuestionButton;
    yes: QuestionButton;
    onEscape?: () => void;
  }): HTMLElement {
    const row = document.createElement('div');
    row.className = 'game-controls__question';
    row.dataset.gameQuestion = opts.kind;
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', opts.prompt);
    const no = actionButton(opts.no.action, opts.no.label, GAME_ACTION_ICON_CROSS, opts.no.onClick);
    no.classList.add('game-controls__no');
    const prompt = document.createElement('span');
    prompt.className = 'game-controls__prompt';
    prompt.textContent = opts.prompt;
    const yes = actionButton(
      opts.yes.action,
      opts.yes.label,
      GAME_ACTION_ICON_CHECK,
      opts.yes.onClick,
    );
    yes.classList.add('game-controls__yes');
    if (opts.yes.action === 'confirm-yes') yes.dataset.confirmYes = '';
    row.append(no, prompt, yes);
    const onEscape = opts.onEscape;
    if (onEscape) {
      row.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        onEscape();
      });
    }
    return row;
  }

  // An icon button: the mark for the eye, the localized name for the pointer
  // tooltip and the screen reader.
  function actionButton(
    action: string,
    label: string,
    icon: string,
    onClick: (() => void) | null,
    danger = false,
  ): HTMLButtonElement {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = danger ? 'game-controls__action danger' : 'game-controls__action';
    el.dataset.gameAction = action;
    el.title = label;
    el.setAttribute('aria-label', label);
    el.innerHTML = icon;
    if (onClick) el.addEventListener('click', onClick);
    else el.disabled = true;
    return el;
  }

  type DrawState =
    | { kind: 'none' }
    | { kind: 'idle' }
    | { kind: 'pending' }
    | { kind: 'incoming' }
    | { kind: 'cooldown'; moves: number };

  // Draw offers (#530): person against person only, so never against a bot.
  // The server holds the rules (one offer at a time, the decline cooldown);
  // this only reads the state it sent.
  function drawState(view: TenantWebView<C>): DrawState {
    if (tenant.drawOffers === false || tenant.colors.length !== 2) return { kind: 'none' };
    if (ctx.roomMode() === 'pve') return { kind: 'none' };
    // The server refuses an offer before both sides have moved (handleDraw),
    // the same line where Abort gives way to Resign.
    if (view.moveNumber < 2) return { kind: 'none' };
    const seat = seatColor();
    if (seat === null) return { kind: 'none' };
    const offer = ctx.drawOffer?.() ?? null;
    if (offer === seat) return { kind: 'pending' };
    if (offer !== null) return { kind: 'incoming' };
    const cooldown = ctx.drawOfferCooldown?.() ?? 0;
    if (cooldown > 0) return { kind: 'cooldown', moves: cooldown };
    return { kind: 'idle' };
  }

  function drawControl(draw: DrawState): HTMLElement | null {
    if (draw.kind === 'pending') {
      // The offer is out: a quiet line where ½ was, until the other side
      // answers or a move withdraws it.
      const pending = document.createElement('span');
      pending.className = 'game-controls__pending';
      pending.dataset.drawPending = '';
      pending.textContent = t('live.drawOffered');
      return pending;
    }
    if (draw.kind === 'cooldown') {
      const blocked = actionButton('draw', t('live.offerDraw'), DRAW_GLYPH, null);
      blocked.title =
        draw.moves === 1
          ? t('live.drawOfferCooldownOne')
          : t('live.drawOfferCooldown', { moves: draw.moves });
      return blocked;
    }
    if (draw.kind === 'idle') {
      return actionButton('draw', t('live.offerDraw'), DRAW_GLYPH, () => ask('draw'));
    }
    return null;
  }

  // Driven by the 100ms tick loop so the abort/forfeit countdowns advance
  // without a full re-render. Only touches existing text; renderGameControls
  // owns creation.
  function tickCountdowns(): void {
    if (!refs) return;
    const view = ctx.view();
    const abortEl = refs.gameControls.querySelector<HTMLElement>('[data-abort-countdown]');
    if (abortEl && view?.status.type === 'playing' && view.moveNumber < 2) {
      abortEl.textContent = abortCountdownText(view.status.turn === ctx.seat());
    }
    const forfeitEl = refs.gameControls.querySelector<HTMLElement>('[data-forfeit-countdown]');
    if (forfeitEl && ctx.forfeitDeadline() !== null) {
      forfeitEl.textContent = forfeitCountdownText();
    }
  }

  function abortCountdownText(isSideToMove: boolean): string {
    const deadline = ctx.abortDeadline();
    const remaining = deadline === null ? 0 : deadline - Date.now();
    const seconds = Math.max(0, Math.ceil(remaining / 1000));
    // In a lobby room the deadline running while the opponent is away is the
    // no-show window: nobody owes a move yet, they have not arrived.
    if (lobbyOpponentMissing()) {
      return t('live.opponentNotConnectedAbortingIn', { seconds });
    }
    // A correspondence window is the day allowance: "86390s" read as noise.
    // The rule matches the copy: an unmade first move in it aborts the game
    // (pregame-timeout, sweepTenantRoomDeadline), it is not a loss.
    if (isCorrespondence()) {
      // Non-breaking: the narrow table column split "23h / 59m" across lines.
      const time = formatDayClock(remaining).replaceAll(' ', ' ');
      return isSideToMove
        ? t('live.makeFirstMoveAbortingInTime', { time })
        : t('live.waitingFirstMoveAbortingInTime', { time });
    }
    if (tenant.ratedPregameTimeoutForfeits === true && ctx.rated?.() === true) {
      return isSideToMove
        ? t('live.makeFirstMoveOrLoseIn', { seconds })
        : t('live.waitingFirstMoveWinIn', { seconds });
    }
    return firstMoveAbortCountdownText(remaining, isSideToMove);
  }

  function forfeitCountdownText(): string {
    const deadline = ctx.forfeitDeadline();
    const remaining = deadline === null ? 0 : deadline - Date.now();
    const seconds = Math.max(0, Math.ceil(remaining / 1000));
    return t('live.opponentLeftWinIn', { seconds });
  }

  // The layout ships the overlay as a spinner labelled "Connecting". A refused
  // or moved session is terminal (the socket never reopens), so it gets a still
  // label naming the state instead of a spinner that turns forever.
  function renderBoardStatus(): void {
    if (!refs) return;
    const view = ctx.view();
    const paused = ctx.paused?.() === true && view?.status.type === 'playing';
    refs.board.inert = paused;
    refs.boardPaused.hidden = !paused;
    if (paused) {
      const title = refs.boardPaused.querySelector<HTMLElement>('[data-board-paused-title]');
      const body = refs.boardPaused.querySelector<HTMLElement>('[data-board-paused-body]');
      // Tenant rooms pause only for a restart (#1301).
      const keys = pausedOverlayKeys({
        connected: ctx.connectionState() === 'connected',
        pauseReason: 'shutdown',
      });
      if (title) title.textContent = t(keys.title);
      if (body) body.textContent = t(keys.body);
    }
    refs.boardStatus.hidden = view !== null;
    if (view !== null) {
      syncLoadingReveal(refs.boardStatus, 'off');
      noteLoadingStage(refs.boardStatus, null);
      steadyLoadingPhase(refs.boardStatus, null);
      return;
    }
    const state = ctx.connectionState();
    const phase = steadyLoadingPhase(refs.boardStatus, gameLoadingPhase(state, false));
    const terminal = phase === null;
    const label = phase ? gameLoadingLabel(phase) : actionTitle(view);
    // A load shows its line only past the reveal delay; a refusal at once.
    syncLoadingReveal(refs.boardStatus, phase ? 'delayed' : 'now');
    noteLoadingStage(refs.boardStatus, phase ? gameLoadingStage(state) : null);
    // A live game refused to a non-player is not an error; every other refusal
    // keeps the danger tone the chess room uses.
    refs.boardStatus.dataset.tone =
      terminal && !liveGameRejection() && !invitePreview() ? 'danger' : 'pending';
    const labelEl = refs.boardStatus.querySelector<HTMLElement>('[data-board-status-label]');
    if (labelEl) labelEl.textContent = label;
    const spinner = refs.boardStatus.querySelector<HTMLElement>('[data-board-status-spinner]');
    if (spinner) spinner.hidden = terminal;
  }

  return {
    setRenderTarget,
    resetState,
    resetHostPanels,
    renderClocks,
    tickClocks,
    renderMeta,
    renderRoomActions,
    renderActionStatus,
    renderGameControls,
    renderBoardStatus,
    tickCountdowns,
  };
}

// The tenant WebSocket's close reason for a visitor with no seat at a live game
// whose class shows spectators nothing while it is played. Mirrors
// TENANT_LIVE_GAME_NO_SEAT_REASON in apps/server/src/variant-tenant/ws.ts.
export const LIVE_GAME_NO_SEAT_REASON = 'live game, no seat';

// Default seat labels when a tenant has no seatLabel hook: the seat name IS
// the colour (xiangqi, jieqi, fortress, duck, atomic, fog xiangqi) or the
// mahjong wind. An unmapped seat falls back to the capitalized token.
const SEAT_WORD_KEYS: Readonly<Record<string, I18nKey>> = {
  red: 'setup.red',
  black: 'setup.black',
  white: 'setup.white',
  blue: 'setup.blue',
  first: 'setup.first',
  second: 'setup.second',
  east: 'live.seatEast',
  south: 'live.seatSouth',
  west: 'live.seatWest',
  north: 'live.seatNorth',
};

/** The meta card's variant marker for a room's game spec (legacy aliases
 *  resolve through their canonical spec). Undefined for a spec that is never
 *  shown as a variant (mahjong): no icon box, never a stand-in glyph. */
export function roomMarkerId(gameSpecId: string | undefined): VariantMiniId | undefined {
  return (gameSpecId && variantMiniIdForRawVariant(gameSpecId)) || undefined;
}

/** A bot rematch plays the same bot. Four tenants (Duck Xiangqi, Flip Jungle,
 *  both mahjongs) sent a body with no bot, so the server picked its default
 *  and the home panel's Play again record, which needs a bot, kept naming an
 *  older game. The room's own engine fills the gap; a body that names a bot
 *  keeps it. */
export function withRoomBot(
  body: Record<string, unknown>,
  pveEngineId: string | null,
): Record<string, unknown> {
  if (body.mode !== 'pve' || !pveEngineId) return body;
  if (typeof body.botId === 'string' || typeof body.engineId === 'string') return body;
  return { ...body, engineId: pveEngineId };
}

/** A bot game made from a finished one keeps its clock, unless the bot it seats
 *  cannot play that clock out: an old game from before the rule (KataGo at 1+0),
 *  or a next level that needs longer a move than this one. The server would
 *  refuse it (#1484), so the seconds a move go up to the least that is enough. */
export function withPlayableClock(
  body: Record<string, unknown>,
  pveEngineId: string | null,
): Record<string, unknown> {
  const timeControl = body.timeControl as RoomTimeControl | undefined;
  const engineId = typeof body.engineId === 'string' ? body.engineId : pveEngineId;
  if (body.mode !== 'pve' || !timeControl || typeof body.gameSpecId !== 'string') return body;
  if (isAllowedEngineTimeControl(body.gameSpecId, timeControl, engineId)) return body;
  return {
    ...body,
    timeControl: playableEngineTimeControl(body.gameSpecId, timeControl, engineId),
  };
}
