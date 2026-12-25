import './game-in-progress.css';
import { maybeGameSpecForId } from '@mistboard/game/game-specs';
import { variantDisplayLabel } from './game-display.js';
import { t } from './i18n/catalog.js';
import { currentLocale, type Locale, localizedHref, stripLocalePrefix } from './i18n/locale.js';
import { playPageRoomId } from './room-url.js';
import { isLikelySignedIn, isSignedIn } from './signed-in-state.js';

// "Game in progress" (#1456): the viewer's unfinished live games (real time or
// against a bot), so a player who navigated away can get back to the board. It
// shows on the homepage under the Play panel and in the Play menu, and is
// hidden when there is nothing to go back to.
//
// The server knows a signed-in account's seats. A guest's seats live in this
// browser (`mistboard.seatToken.<roomId>`, written by live-state.ts), so the
// request names those rooms and seats; the tokens themselves never leave
// localStorage. One request per page load, shared by the card and the menu,
// and none at all for a visitor with no seat and no sign-in.

export type GameInProgressOpponent = {
  name: string | null;
  isEngine: boolean;
  botId: string | null;
};

export type GameInProgress = {
  roomId: string;
  url: string;
  gameSpecId: string;
  opponents: GameInProgressOpponent[];
  yourTurn: boolean;
};

type GuestSeat = { roomId: string; seat: string; at: number };

const SEAT_TOKEN_PREFIX = 'mistboard.seatToken.';
const MAX_GUEST_ROOMS = 20;
const MAX_CARD_GAMES = 4;
const MAX_MENU_GAMES = 3;
// The card and the menu render in the same page build; a navigation later
// asks again.
const CACHE_MS = 5_000;
const ROOM_ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;
const TOKEN_SEATS = new Set(['white', 'black', 'red', 'blue']);

function browserStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** The rooms this browser holds a seat token for, newest first, at most 20. */
export function storedGuestSeats(storage: Storage | null = browserStorage()): GuestSeat[] {
  if (!storage) return [];
  const seats: GuestSeat[] = [];
  try {
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (!key?.startsWith(SEAT_TOKEN_PREFIX)) continue;
      const roomId = key.slice(SEAT_TOKEN_PREFIX.length);
      if (!ROOM_ID_PATTERN.test(roomId)) continue;
      const parsed = JSON.parse(storage.getItem(key) ?? 'null') as {
        seat?: unknown;
        token?: unknown;
        at?: unknown;
      } | null;
      if (typeof parsed?.seat !== 'string' || !TOKEN_SEATS.has(parsed.seat)) continue;
      if (typeof parsed.token !== 'string') continue;
      seats.push({ at: typeof parsed.at === 'number' ? parsed.at : 0, roomId, seat: parsed.seat });
    }
  } catch {
    // Unreadable storage or a corrupt entry: ask with what was read so far.
  }
  return seats.sort((a, b) => b.at - a.at).slice(0, MAX_GUEST_ROOMS);
}

/** The request URL, or null when there is nothing to ask about. */
export function gamesInProgressUrl(seats: readonly GuestSeat[], signedIn: boolean): string | null {
  if (seats.length === 0 && !signedIn) return null;
  if (seats.length === 0) return '/api/games/in-progress';
  const rooms = seats.map(({ roomId, seat }) => `${roomId}:${seat}`).join(',');
  return `/api/games/in-progress?rooms=${encodeURIComponent(rooms)}`;
}

// Entries the client can draw: a room link, a variant it knows (an unknown id
// is skipped, never shown under another variant's name) and opponents.
export function sanitizeGamesInProgress(body: unknown): GameInProgress[] {
  const games = (body as { games?: unknown } | null)?.games;
  if (!Array.isArray(games)) return [];
  return games.filter(
    (game): game is GameInProgress =>
      typeof game?.roomId === 'string' &&
      typeof game.url === 'string' &&
      game.url.startsWith('/room/') &&
      typeof game.gameSpecId === 'string' &&
      maybeGameSpecForId(game.gameSpecId) !== null &&
      Array.isArray(game.opponents) &&
      typeof game.yourTurn === 'boolean',
  );
}

let cached: { at: number; games: Promise<GameInProgress[]> } | null = null;

export function resetGamesInProgressCache(): void {
  cached = null;
}

/** The viewer's games in progress; one request shared by every caller on a page build. */
export function loadGamesInProgress(now = Date.now()): Promise<GameInProgress[]> {
  if (cached && now - cached.at < CACHE_MS) return cached.games;
  const url = gamesInProgressUrl(storedGuestSeats(), isSignedIn() || isLikelySignedIn());
  const games = url
    ? fetch(url, { credentials: 'same-origin' })
        .then((resp) => (resp.ok ? resp.json() : null))
        .then(sanitizeGamesInProgress)
        .catch(() => [])
    : Promise.resolve([]);
  cached = { at: now, games };
  return games;
}

/** The room id in a /room/<id> path (any locale prefix), else null. */
export function roomIdFromPath(pathname: string): string | null {
  const match = stripLocalePrefix(pathname).match(/^\/room\/([^/?#]+)/);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

/** The room a play page has open, which its path does not name. */
function openPlayPageRoom(): string | null {
  return typeof window === 'undefined' ? null : playPageRoomId(window.location);
}

/** Every game except the one on the current page. */
export function gamesToOffer(
  games: readonly GameInProgress[],
  pathname = typeof window === 'undefined' ? '/' : window.location.pathname,
): GameInProgress[] {
  const here = roomIdFromPath(pathname) ?? openPlayPageRoom();
  return games.filter((game) => game.roomId !== here);
}

/** "vs Alice" (or "vs Alice, Bo" at a three-seat table). */
export function gameInProgressOpponentLabel(game: GameInProgress, locale?: Locale): string {
  const names = game.opponents.map(
    (opponent) => opponent.name ?? t('correspondence.opponentFallback', {}, locale),
  );
  return t('correspondence.vsOpponent', { name: names.join(', ') }, locale);
}

/** "Xiangqi" or "Xiangqi · Your turn". */
export function gameInProgressMeta(game: GameInProgress, locale?: Locale): string {
  const parts = [variantDisplayLabel(game.gameSpecId, locale)];
  if (game.yourTurn) parts.push(t('live.inProgress.yourTurn', {}, locale));
  return parts.join(' · ');
}

/** Draws the card; hidden when there is nothing to offer. */
export function renderGameInProgress(
  box: HTMLElement,
  games: readonly GameInProgress[],
  pathname?: string,
): void {
  const offered = gamesToOffer(games, pathname);
  box.hidden = offered.length === 0;
  if (offered.length === 0) {
    box.replaceChildren();
    return;
  }
  const locale = currentLocale();
  const head = document.createElement('div');
  head.className = 'landing-gip-head';
  head.textContent = t(
    offered.length === 1 ? 'live.inProgress.title' : 'live.inProgress.titlePlural',
    {},
    locale,
  );
  if (offered.length > 1) {
    const count = document.createElement('span');
    count.className = 'landing-gip-count';
    count.textContent = String(offered.length);
    head.append(' ', count);
  }
  const list = document.createElement('ul');
  list.className = 'landing-gip-list';
  for (const game of offered.slice(0, MAX_CARD_GAMES)) {
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.className = 'landing-gip-game hover-row';
    if (game.yourTurn) link.classList.add('is-your-turn');
    link.href = localizedHref(game.url, locale);
    const who = document.createElement('span');
    who.className = 'landing-gip-name';
    who.textContent = gameInProgressOpponentLabel(game, locale);
    const meta = document.createElement('span');
    meta.className = 'landing-gip-meta';
    meta.textContent = gameInProgressMeta(game, locale);
    const text = document.createElement('span');
    text.className = 'landing-gip-text';
    text.append(who, meta);
    const resume = document.createElement('span');
    resume.className = 'landing-gip-resume';
    resume.textContent = t('live.inProgress.resumeButton', {}, locale);
    link.append(text, resume);
    item.append(link);
    list.append(item);
  }
  box.replaceChildren(head, list);
}

/** The homepage card. `hydrate: false` (prerender) leaves it empty and hidden. */
export function buildLandingGameInProgress(options: { hydrate?: boolean } = {}): HTMLElement {
  const box = document.createElement('section');
  box.className = 'landing-game-in-progress landing-gip-home';
  box.hidden = true;
  if (options.hydrate === false) return box;
  void loadGamesInProgress().then((games) => renderGameInProgress(box, games));
  return box;
}

/** Adds the games to the Play menu's panel, after its fixed items. */
export function appendPlayMenuGamesInProgress(
  panel: HTMLElement,
  games: readonly GameInProgress[],
  options: { linkClass?: string; locale?: Locale; pathname?: string } = {},
): void {
  const locale = options.locale ?? currentLocale();
  for (const old of panel.querySelectorAll('.site-nav-game-in-progress')) old.remove();
  for (const game of gamesToOffer(games, options.pathname).slice(0, MAX_MENU_GAMES)) {
    const link = document.createElement('a');
    link.className = `${options.linkClass ?? 'site-nav-link'} site-nav-game-in-progress`;
    if (game.yourTurn) link.classList.add('is-your-turn');
    link.href = localizedHref(game.url, locale);
    // One text child: the phone menu's links are flex rows, which would set
    // "Resume Banqi" and "Your turn" side by side as separate columns.
    const label = document.createElement('span');
    label.textContent = t(
      'live.inProgress.resume',
      { variant: variantDisplayLabel(game.gameSpecId, locale) },
      locale,
    );
    link.title = gameInProgressOpponentLabel(game, locale);
    if (game.yourTurn) {
      const turn = document.createElement('span');
      turn.className = 'site-nav-game-in-progress-turn';
      turn.textContent = t('live.inProgress.yourTurn', {}, locale);
      label.append(' · ', turn);
    }
    link.append(label);
    panel.append(link);
  }
}

/** The Play menu's entries (desktop dropdown panel, or the phone menu's Play section). */
export function hydratePlayMenuGamesInProgress(
  panel: HTMLElement,
  options: { linkClass?: string; locale?: Locale } = {},
): void {
  void loadGamesInProgress().then((games) => appendPlayMenuGamesInProgress(panel, games, options));
}

// The desktop popup: the same card, fixed in the page's bottom-right corner on
// every page but a game room, so the way back is in view without opening a
// menu. Hidden on narrow screens (CSS), where the homepage card and the phone
// menu carry it. Its close button hides the games it showed until a new one
// starts; the Play menu keeps them.
const POPUP_ID = 'game-in-progress-popup';
const DISMISSED_KEY = 'mistboard.gameInProgress.dismissed';
const ANNOUNCED_KEY = 'mistboard.gameInProgress.announced';
const MAX_REMEMBERED = 20;

function storedRoomIds(key: string, storage: Storage | null): Set<string> {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(key) ?? '[]');
    return new Set(Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

function rememberRoomIds(key: string, roomIds: readonly string[], storage: Storage | null): void {
  if (!storage) return;
  const kept = [...roomIds, ...storedRoomIds(key, storage)];
  try {
    storage.setItem(key, JSON.stringify([...new Set(kept)].slice(0, MAX_REMEMBERED)));
  } catch {
    // Storage full or blocked: the popup just comes back next page.
  }
}

export function dismissedGameRoomIds(storage: Storage | null = browserStorage()): Set<string> {
  return storedRoomIds(DISMISSED_KEY, storage);
}

/** The games the popup would show here: not this room, not closed, your turn first. */
export function popupGames(
  games: readonly GameInProgress[],
  pathname: string,
  storage: Storage | null,
): GameInProgress[] {
  if (roomIdFromPath(pathname)) return [];
  const dismissed = dismissedGameRoomIds(storage);
  return (
    gamesToOffer(games, pathname)
      .filter((game) => !dismissed.has(game.roomId))
      // A game waiting on the player's move leads.
      .sort((a, b) => Number(b.yourTurn) - Number(a.yourTurn))
  );
}

/** Builds the popup, or null when it has nothing to show on this page. */
export function buildGameInProgressPopup(
  games: readonly GameInProgress[],
  options: { pathname?: string; storage?: Storage | null } = {},
): HTMLElement | null {
  const pathname = options.pathname ?? window.location.pathname;
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  const shown = popupGames(games, pathname, storage);
  if (shown.length === 0) return null;
  const popup = document.createElement('aside');
  popup.id = POPUP_ID;
  popup.className = 'landing-game-in-progress game-in-progress-popup';
  renderGameInProgress(popup, shown, pathname);
  const locale = currentLocale();
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'game-in-progress-popup-close';
  close.textContent = '×';
  close.setAttribute('aria-label', t('live.inProgress.dismiss', {}, locale));
  close.title = t('live.inProgress.dismiss', {}, locale);
  close.addEventListener('click', () => {
    rememberRoomIds(
      DISMISSED_KEY,
      shown.map((game) => game.roomId),
      storage,
    );
    popup.remove();
  });
  popup.querySelector('.landing-gip-head')?.append(close);
  return popup;
}

// The first page after leaving a game asks in the middle of the screen, once
// per game: a live clock keeps running while the player is away. "Not now"
// (or Escape, or a click outside) drops it to the corner popup.
export function buildGameInProgressDialog(
  games: readonly GameInProgress[],
  options: { pathname?: string; storage?: Storage | null; onClose?: () => void } = {},
): HTMLElement | null {
  const pathname = options.pathname ?? window.location.pathname;
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  const shown = popupGames(games, pathname, storage);
  if (shown.length === 0) return null;
  return gameInProgressDialogShell(shown, { onClose: options.onClose, pathname });
}

// The centered panel both asks share: the card's rows, an optional lead line
// under the heading, and "Not now" (or Escape, or a click outside) to close.
function gameInProgressDialogShell(
  games: readonly GameInProgress[],
  options: { pathname: string; lead?: string; onClose?: () => void },
): HTMLElement {
  const locale = currentLocale();
  const overlay = document.createElement('div');
  overlay.className = 'gip-dialog-overlay';
  const panel = document.createElement('div');
  panel.className = 'landing-game-in-progress gip-dialog';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  renderGameInProgress(panel, games, options.pathname);
  const head = panel.querySelector<HTMLElement>('.landing-gip-head');
  if (head) {
    head.id = 'gip-dialog-heading';
    panel.setAttribute('aria-labelledby', head.id);
  }
  if (options.lead) {
    const lead = document.createElement('p');
    lead.className = 'gip-dialog-lead';
    lead.id = 'gip-dialog-lead';
    lead.textContent = options.lead;
    panel.setAttribute('aria-describedby', lead.id);
    if (head) head.after(lead);
    else panel.prepend(lead);
  }
  const notNow = document.createElement('button');
  notNow.type = 'button';
  notNow.className = 'gip-dialog-not-now';
  notNow.textContent = t('live.inProgress.notNow', {}, locale);
  panel.append(notNow);
  overlay.append(panel);
  const close = () => {
    document.removeEventListener('keydown', onKey);
    overlay.remove();
    options.onClose?.();
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape') close();
  };
  notNow.addEventListener('click', close);
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) close();
  });
  document.addEventListener('keydown', onKey);
  return overlay;
}

/** The stable code the room create route answers a second bot game with (#1459). */
export const BOT_GAME_IN_PROGRESS_ERROR = 'bot_game_in_progress';

/**
 * The live bot game a refused create names (409 `bot_game_in_progress`), or
 * null for any other answer. Reads a clone, so the caller can still read the
 * body for its own error handling.
 */
export async function readBotGameInProgress(response: Response): Promise<GameInProgress | null> {
  if (response.status !== 409) return null;
  try {
    const body = (await response.clone().json()) as { error?: unknown; game?: unknown } | null;
    if (body?.error !== BOT_GAME_IN_PROGRESS_ERROR) return null;
    return sanitizeGamesInProgress({ games: [body.game] })[0] ?? null;
  } catch {
    return null;
  }
}

/**
 * The centered ask for a refused bot game: one bot game at a time, with the
 * game in progress to resume. Shown even on that game's own page, since the
 * player asked for a new game there.
 */
export function buildBotGameInProgressDialog(
  game: GameInProgress,
  options: { onClose?: () => void } = {},
): HTMLElement {
  const overlay = gameInProgressDialogShell([game], {
    lead: t('live.inProgress.botLimit', {}, currentLocale()),
    onClose: options.onClose,
    pathname: '/',
  });
  // Above the setup panel it answers, which shares the base layer.
  overlay.classList.add('gip-dialog-overlay--refusal');
  return overlay;
}

/**
 * When `response` refuses a second bot game, shows the ask and resolves true;
 * the caller then stops its create flow (no retry, no generic error).
 */
export async function showBotGameInProgressIfRefused(
  response: Response,
  options: { onClose?: () => void } = {},
): Promise<boolean> {
  const game = await readBotGameInProgress(response);
  if (!game) return false;
  document.querySelector('.gip-dialog-overlay')?.remove();
  const dialog = buildBotGameInProgressDialog(game, options);
  document.body.append(dialog);
  const focus: FocusOptions & { focusVisible?: boolean } = {
    preventScroll: true,
    focusVisible: false,
  };
  dialog.querySelector<HTMLElement>('.landing-gip-game')?.focus(focus);
  return true;
}

/** True when a game here has not had its centered ask yet; records that it has. */
export function takeGameInProgressAnnouncement(
  games: readonly GameInProgress[],
  pathname: string,
  storage: Storage | null = browserStorage(),
): boolean {
  const shown = popupGames(games, pathname, storage);
  const announced = storedRoomIds(ANNOUNCED_KEY, storage);
  const fresh = shown.some((game) => !announced.has(game.roomId));
  if (fresh)
    rememberRoomIds(
      ANNOUNCED_KEY,
      shown.map((game) => game.roomId),
      storage,
    );
  return fresh;
}

/** Adds the centered ask, or else the corner popup, once per page load. */
export function mountGameInProgressPopup(): void {
  if (document.getElementById(POPUP_ID)) return;
  if (roomIdFromPath(window.location.pathname) || openPlayPageRoom()) return;
  void loadGamesInProgress().then((games) => {
    if (document.getElementById(POPUP_ID) || document.querySelector('.gip-dialog-overlay')) return;
    const mountCorner = () => {
      const popup = buildGameInProgressPopup(games);
      if (popup) document.body.append(popup);
    };
    // Phones keep the homepage card and the menu link; the ask is desktop only.
    const desktop = window.matchMedia?.('(min-width: 940px)').matches ?? false;
    if (desktop && takeGameInProgressAnnouncement(games, window.location.pathname)) {
      const dialog = buildGameInProgressDialog(games, { onClose: mountCorner });
      if (dialog) {
        document.body.append(dialog);
        // Enter resumes at once; the ring shows only once the keyboard is used.
        const focus: FocusOptions & { focusVisible?: boolean } = {
          preventScroll: true,
          focusVisible: false,
        };
        dialog.querySelector<HTMLElement>('.landing-gip-game')?.focus(focus);
        return;
      }
    }
    mountCorner();
  });
}
