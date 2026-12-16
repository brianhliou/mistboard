// Who is online on /player. Beside the ladders it is a column with every name;
// in a narrower window it is one line above them, "Online • kris • whiteriver
// +17 more, 31 guests", where names that do not fit are counted in the tail. The
// stylesheet decides which by the direction the names run.

import { buildChampionCrowns, type Championship } from './champion-crowns.js';
import { t } from './i18n/catalog.js';
import type { Locale } from './i18n/locale.js';
import { buildFlairAvatar } from './player-avatar.js';
import { prependTitleBadge } from './player-titles.js';
import { attachUserCard } from './user-card.js';

export type OnlinePlayerEntry = {
  handle: string;
  displayName: string;
  title?: string | null;
  // Null when unset or the profile is not linkable (#1429).
  flair?: string | null;
  playing?: boolean;
  champions?: Championship[];
};

export type OnlinePlayersResult = {
  players: OnlinePlayerEntry[];
  // Everyone online with an account; `players` is the first of them.
  count: number;
  anonymousOnline?: number;
} | null;

// The line's fixed parts, built with the page frame so the row holds its height
// before the online players land.
export function buildOnlineLine(locale: Locale): { line: HTMLElement; body: HTMLElement } {
  const line = document.createElement('div');
  line.className = 'leaderboard-online';
  const heading = document.createElement('h2');
  heading.className = 'leaderboard-online-heading';
  // The row has room for "Online"; the full heading is there for screen readers
  // and for the prerendered page, whose text the sitemap floor counts.
  const short = document.createElement('span');
  short.setAttribute('aria-hidden', 'true');
  short.textContent = t('profile.online', {}, locale);
  const full = document.createElement('span');
  full.className = 'visually-hidden';
  full.textContent = t('profile.onlinePlayers', {}, locale);
  heading.append(short, full);
  const body = document.createElement('div');
  body.className = 'leaderboard-online-body';
  line.append(heading, body);
  return { line, body };
}

// "+17 more, 31 guests", either half alone, or '' when there is nothing to add.
// `named` is how many names the line shows; with none, the guests are the whole
// line and take no plus sign.
export function onlineTailText(
  { named, more, guests }: { named: number; more: number; guests: number },
  locale: Locale,
): string {
  const guestText =
    guests > 0
      ? t(
          guests === 1 ? 'profile.onlineGuest' : 'profile.onlineGuests',
          { count: String(guests) },
          locale,
        )
      : '';
  if (more > 0) {
    const moreText = t('profile.onlineMore', { count: String(more) }, locale);
    return guestText
      ? t('profile.onlineMoreAndGuests', { more: moreText, guests: guestText }, locale)
      : moreText;
  }
  if (!guestText) return '';
  return named > 0 ? t('profile.onlinePlusGuests', { guests: guestText }, locale) : guestText;
}

// How many leading names fit in `room` pixels, with `gap` between everything on
// the line. `tail` is the tail's width while every name fits (guests only);
// dropping a name swaps in the longer "+N more" tail, which needs its own room.
// The first name always stays: it shortens with an ellipsis rather than leave
// the line nameless.
export function onlineNamesThatFit(
  widths: readonly number[],
  {
    room,
    gap,
    tail,
    tailWithMore,
  }: { room: number; gap: number; tail: number; tailWithMore: number },
): number {
  const all = widths.reduce((sum, width) => sum + width + gap, 0);
  if (all + (tail > 0 ? tail : -gap) <= room) return widths.length;
  let used = 0;
  let fit = 0;
  for (const width of widths) {
    used += width + gap;
    if (used + tailWithMore > room) break;
    fit += 1;
  }
  return Math.min(widths.length, Math.max(1, fit));
}

// The online list avatar: small enough to keep a row at about the height of
// its text, large enough to tell a zodiac animal from a piece. The ladder rows
// stay plain (decided 2026-12-14: flair there cut most names at 1280px).
const LEADERBOARD_AVATAR_PX = 20;

function buildLeaderboardAvatarSlot(): HTMLElement {
  const slot = document.createElement('span');
  slot.className = 'leaderboard-avatar-slot';
  slot.setAttribute('aria-hidden', 'true');
  return slot;
}

// One name in the list. `avatar` is the player's flair, an empty slot when
// someone else in the list shows flair (only the column shows the slot; the
// one-line list has no names to line up), or null.
function buildOnlineName(
  player: OnlinePlayerEntry,
  locale: Locale,
  avatar: HTMLElement | null,
): HTMLElement {
  const item = document.createElement('li');
  const link = document.createElement('a');
  link.href = `/@/${encodeURIComponent(player.handle)}`;
  const dot = document.createElement('span');
  dot.className = 'leaderboard-presence leaderboard-presence-online';
  dot.setAttribute('aria-hidden', 'true');
  const name = document.createElement('span');
  name.className = 'leaderboard-online-name';
  name.textContent = player.displayName;
  link.append(dot);
  if (avatar) link.append(avatar);
  prependTitleBadge(link, player.title, locale);
  link.append(name);
  const crowns = buildChampionCrowns(player.champions, { size: 16, locale });
  if (crowns) link.append(crowns);
  if (player.playing) {
    const playingMark = document.createElement('span');
    playingMark.className = 'leaderboard-online-playing';
    // Text-presentation crossed swords, so platforms don't swap in emoji.
    playingMark.textContent = '⚔︎';
    playingMark.title = t('profile.playingNow', {}, locale);
    playingMark.setAttribute('aria-label', t('profile.playingNow', {}, locale));
    link.append(playingMark);
  }
  // Same reusable hover card the header Friends menu uses.
  attachUserCard(link, player.handle, { online: true, playing: player.playing });
  item.append(link);
  return item;
}

export function renderOnlineLine(
  body: HTMLElement,
  result: OnlinePlayersResult,
  locale: Locale,
): void {
  const players = result?.players ?? [];
  const guests = result?.anonymousOnline ?? 0;
  const total = Math.max(result?.count ?? 0, players.length);

  const tail = document.createElement('p');
  tail.className = 'leaderboard-online-tail';

  if (players.length === 0) {
    // A failed fetch degrades to the empty state: the line is a soft signal,
    // not worth an error banner.
    tail.textContent =
      onlineTailText({ named: 0, more: 0, guests }, locale) ||
      t('profile.noPlayersOnline', {}, locale);
    body.replaceChildren(tail);
    return;
  }

  const list = document.createElement('ul');
  list.className = 'leaderboard-online-list';
  const avatars = players.map((player) =>
    buildFlairAvatar({
      flair: player.flair,
      handle: player.handle,
      displayName: player.displayName,
      size: LEADERBOARD_AVATAR_PX,
      locale,
    }),
  );
  const reserveAvatarSlot = avatars.some(Boolean);
  const items = players.map((player, index) =>
    buildOnlineName(
      player,
      locale,
      avatars[index] ?? (reserveAvatarSlot ? buildLeaderboardAvatarSlot() : null),
    ),
  );
  list.append(...items);
  body.replaceChildren(list, tail);

  const showTail = (named: number): void => {
    tail.textContent = onlineTailText({ named, more: total - named, guests }, locale);
    tail.hidden = tail.textContent === '';
  };
  const width = (el: HTMLElement): number => el.getBoundingClientRect().width;

  let widths: number[] = [];
  let tailWidth = 0;
  let tailWithMoreWidth = 0;
  // Natural widths, read with every name laid out. They only change with the
  // font, so a resize refits from these numbers.
  const measure = (): void => {
    body.classList.add('leaderboard-online-measuring');
    for (const item of items) item.hidden = false;
    widths = items.map(width);
    showTail(players.length);
    tailWidth = tail.hidden ? 0 : width(tail);
    // The widest "+N more" the line can need.
    tail.textContent = onlineTailText({ named: 1, more: total, guests }, locale);
    tail.hidden = false;
    tailWithMoreWidth = width(tail);
    body.classList.remove('leaderboard-online-measuring');
  };
  const refit = (): void => {
    const style = getComputedStyle(body);
    const shown =
      style.flexDirection === 'column'
        ? players.length
        : onlineNamesThatFit(widths, {
            room: width(body),
            gap: Number.parseFloat(style.columnGap) || 0,
            tail: tailWidth,
            tailWithMore: tailWithMoreWidth,
          });
    items.forEach((item, index) => {
      item.hidden = index >= shown;
    });
    showTail(shown);
  };

  measure();
  refit();
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(refit).observe(body);
  void document.fonts?.ready.then(() => {
    measure();
    refit();
  });
}
