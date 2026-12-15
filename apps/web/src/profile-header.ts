// The profile's identity: the header line, the counts and action buttons under
// it, and the side panel (bio, links, location, join date, achievements).

import { BOT_LADDER_FAMILIES, getAchievementLevel } from '@mistboard/game';
import { buildProfileChampionships } from './champion-crowns.js';
import { correspondenceEnabled } from './feature-flags.js';
import { buildFlairIconIfSet } from './flair.js';
import { type I18nKey, t } from './i18n/catalog.js';
import { currentLocale, LOCALE_META, type Locale, localizedHref } from './i18n/locale.js';
import type { OnlinePlayersResult } from './leaderboard-online-line.js';
import { splitLinkedText } from './link-text.js';
import { buildTitleBadge, isPlayerTitle, titleFullName } from './player-titles.js';
import {
  buildProfileBadges,
  earnedAchievementCount,
  profileAchievementsHref,
} from './profile-achievements.js';
import { el, gameVariantLabel, profileIcon, variantMark } from './profile-dom.js';
import type { ProfileRelation, UserProfile } from './profile-model.js';
import { timeAgo } from './relative-time.js';
import {
  fetchRivalryScore,
  type RivalryScoreOnly,
  rivalryHref,
  rivalryViewerLine,
} from './rivalry-link.js';
import type { UiIconName } from './ui-icon.js';
import { variantMiniIdForRawVariant } from './variants.js';

export function buildProfileHeader(
  profile: UserProfile,
  locale: Locale = currentLocale(),
): HTMLElement {
  const { user } = profile;
  const header = el('header', 'pf-header');
  // Drawn offline first at its final size; hydrateProfilePresence fills it, so
  // nothing shifts when the online list lands.
  const dot = el('span', 'pf-dot');
  dot.setAttribute('aria-hidden', 'true');
  const heading = el('h1', 'pf-handle');
  // An earned title leads the handle and a chosen flair trails it, so the two
  // never read as the same kind of claim.
  const titleBadge = buildTitleBadge(user.title, locale);
  if (titleBadge) heading.append(titleBadge, ' ');
  heading.append(user.handle);
  const flair = buildFlairIconIfSet(user.flair, { locale });
  if (flair) heading.append(flair);
  header.append(dot, heading);

  if (isPlayerTitle(user.title)) {
    header.append(el('span', 'pf-tag pf-tag-title', titleFullName(user.title, locale)));
  }
  if (user.accountRole === 'admin') {
    header.append(el('span', 'pf-tag pf-tag-admin', t('profile.admin', {}, locale)));
  }
  if (user.isFounder) {
    header.append(el('span', 'pf-tag pf-tag-founder', t('profile.founder', {}, locale)));
  }
  // The patron heart is a thank-you and carries no gameplay meaning.
  if (user.patronSince) {
    const icon = el('span', 'profile-patron-icon');
    icon.setAttribute('aria-hidden', 'true');
    const patron = el('a', 'pf-tag pf-patron', icon, t('profile.patron', {}, locale));
    patron.href = '/patron';
    patron.title = t('profile.patronTitle', {}, locale);
    header.append(patron);
  }

  const crowns = buildProfileChampionships(user.champions, locale);
  const earned = [
    ...buildProfileBadges(user.handle, profile.achievements, locale),
    ...strongestBotBadges(profile, locale),
  ];
  if (crowns || earned.length > 0) {
    const badges = el('div', 'pf-badges');
    if (crowns) badges.append(crowns);
    badges.append(...earned);
    header.append(badges);
  }
  return header;
}

// One badge for each game whose strongest bot this player has beaten.
function strongestBotBadges(profile: UserProfile, locale: Locale): HTMLElement[] {
  const beaten = new Set<string>();
  for (const award of profile.achievements ?? []) {
    const held = getAchievementLevel(award.id);
    if (held?.family.kind !== 'bot-ladder') continue;
    if (held.index === held.family.levels.length - 1) beaten.add(held.family.id);
  }
  return BOT_LADDER_FAMILIES.flatMap((family) => {
    if (!family.gameSpecId || !beaten.has(family.id)) return [];
    const mark = variantMark(variantMiniIdForRawVariant(family.gameSpecId), 26);
    const badge = el('a', 'pf-badge', mark ?? profileIcon('profile-achievements'));
    badge.href = localizedHref(profileAchievementsHref(profile.user.handle), locale);
    const label = t(
      'profile.beatStrongestBot',
      { variant: gameVariantLabel(family.gameSpecId, locale) },
      locale,
    );
    badge.title = label;
    badge.setAttribute('aria-label', label);
    return [badge];
  });
}

// Fills the presence dot from the list the leaderboard uses. On any problem it
// stays neutral: the page never claims "offline".
export async function hydrateProfilePresence(
  header: HTMLElement,
  handle: string,
  online: Promise<OnlinePlayersResult>,
  locale: Locale,
): Promise<void> {
  const dot = header.querySelector<HTMLElement>('.pf-dot');
  const result = await online;
  const players = Array.isArray(result?.players) ? result.players : [];
  const me = players.find((player) => player.handle.toLowerCase() === handle.toLowerCase());
  if (!dot || !me) return;
  dot.classList.add('online');
  if (me.playing) dot.classList.add('playing');
  const label = t(me.playing ? 'profile.playingNow' : 'profile.online', {}, locale);
  dot.removeAttribute('aria-hidden');
  dot.setAttribute('role', 'img');
  dot.setAttribute('aria-label', label);
  dot.title = label;
}

// A signed-in visitor on someone else's profile sees their record against that
// player, linking to the rivalry page (#1389, #1428). It lands after the page
// draws, in the strip, so nothing above it moves; any failure leaves no line.
export async function hydrateProfileRivalry(
  strip: HTMLElement,
  profileHandle: string,
  viewer: Promise<{ handle: string } | null>,
  locale: Locale,
  load: (handle: string, other: string) => Promise<RivalryScoreOnly | null> = fetchRivalryScore,
): Promise<void> {
  const me = await viewer.catch(() => null);
  if (!me?.handle || me.handle.toLowerCase() === profileHandle.toLowerCase()) return;
  const rivalry = await load(me.handle, profileHandle);
  if (!rivalry?.viewerSide) return;
  const line = el('p', 'pf-rivalry');
  const record = rivalryViewerLine(rivalry, locale);
  if (record) {
    // "You lead Bo 13 : 9" says what it is; a label before it would repeat it.
    const link = el('a', 'pf-rivalry-link', record);
    link.href = localizedHref(rivalryHref(me.handle, profileHandle, 'profile'), locale);
    line.append(link);
  } else {
    line.append(
      el('span', 'pf-rivalry-label', t('rivalry.viewerRecord', {}, locale)),
      ' ',
      el('span', 'pf-rivalry-none', t('rivalry.viewerNone', {}, locale)),
    );
  }
  strip.classList.remove('pf-strip-empty');
  strip.append(line);
}

export type ProfileActionHooks = {
  // Owner only: opens the saved games list.
  onSavedGames?: () => void;
};

export function buildProfileStrip(
  profile: UserProfile,
  hooks: ProfileActionHooks = {},
  locale: Locale = currentLocale(),
): HTMLElement {
  const strip = el('div', 'pf-strip');
  const counts = el('div', 'pf-counts');
  // Each count opens the list it counts, searched by this player.
  const addCount = (count: number | undefined, one: string, many: string, list: string) => {
    if (!count) return;
    const link = el('a', 'pf-count', el('b', '', String(count)), count === 1 ? one : many);
    link.href = localizedHref(
      `${list}?q=${encodeURIComponent(`user:${profile.user.handle}`)}`,
      locale,
    );
    counts.append(link);
  };
  addCount(
    profile.studiesCount,
    t('profile.studyCountOne', {}, locale),
    t('profile.studyCountMany', {}, locale),
    '/study',
  );
  addCount(
    profile.forumPostsCount,
    t('profile.forumPostCountOne', {}, locale),
    t('profile.forumPostCountMany', {}, locale),
    '/forum',
  );
  if (counts.childElementCount > 0) strip.append(counts);
  const actions = buildProfileActions(profile, hooks, locale);
  if (actions) strip.append(actions);
  if (strip.childElementCount === 0) strip.classList.add('pf-strip-empty');
  return strip;
}

type Action = {
  id: string;
  icon: UiIconName;
  label: string;
  href?: string;
  run?: (button: HTMLButtonElement) => void;
};

// A signed-in visitor gets the social actions, the owner gets the editor, and a
// signed-out visitor gets no buttons at all.
export function buildProfileActions(
  profile: UserProfile,
  hooks: ProfileActionHooks = {},
  locale: Locale = currentLocale(),
): HTMLElement | null {
  const row = el('div', 'pf-actions pf-metal');
  if (profile.relation) {
    renderVisitorActions(row, profile, profile.relation, locale);
    return row;
  }
  if (!profile.isViewer) return null;
  const more: Action[] = [];
  // A held title unlocks the coach directory.
  if (isPlayerTitle(profile.user.title)) {
    more.push({
      id: 'coach',
      icon: 'profile-coach',
      label: t('profile.coachProfile', {}, locale),
      href: '/coach/edit',
    });
  }
  more.push({
    id: 'puzzle-dashboard',
    icon: 'puzzle-rating',
    label: t('puzzle.dashboardTitle', {}, locale),
    href: localizedHref('/puzzles/dashboard', locale),
  });
  if (hooks.onSavedGames) {
    more.push({
      id: 'saved-games',
      icon: 'profile-saved',
      label: t('profile.savedGamesMenu', {}, locale),
      run: hooks.onSavedGames,
    });
  }
  more.push(searchGames('profile.searchMyGames', profile, locale));
  renderActions(
    row,
    [
      {
        id: 'edit',
        icon: 'profile-edit',
        label: t('profile.editProfile', {}, locale),
        href: localizedHref('/account/settings', locale),
      },
      {
        id: 'following',
        icon: 'find-opponent',
        label: t('following.tabFollowing', {}, locale),
        href: localizedHref('/following', locale),
      },
    ],
    more,
    locale,
  );
  return row;
}

function renderVisitorActions(
  row: HTMLElement,
  profile: UserProfile,
  relation: ProfileRelation,
  locale: Locale,
): void {
  const { handle, displayName } = profile.user;
  // The answer to a follow or a block is the fresh relation, so the row is
  // redrawn from what the server says rather than from a guess.
  const mutate = async (
    button: HTMLButtonElement,
    kind: 'follow' | 'block',
    method: 'POST' | 'DELETE',
  ) => {
    button.disabled = true;
    try {
      const response = await fetch(`/api/users/${encodeURIComponent(handle)}/${kind}`, { method });
      if (!response.ok) throw new Error(`relation ${kind} failed: ${response.status}`);
      const data = (await response.json()) as { relation: ProfileRelation };
      renderVisitorActions(row, profile, data.relation, locale);
    } catch (err) {
      console.warn(err);
      button.disabled = false;
    }
  };
  const block: Action = {
    id: 'block',
    icon: 'profile-block',
    label: t(relation.blocked ? 'profile.unblock' : 'profile.block', {}, locale),
    run: (button) => void mutate(button, 'block', relation.blocked ? 'DELETE' : 'POST'),
  };
  const report: Action = {
    id: 'report',
    icon: 'profile-report',
    label: t('profile.report', {}, locale),
    href: localizedHref(`/report?${new URLSearchParams({ username: handle })}`, locale),
  };
  // A blocked player only offers Unblock and Report: following would overwrite
  // the block.
  if (relation.blocked) {
    renderActions(row, [block], [report], locale);
    return;
  }
  const main: Action[] = [];
  // The one way to challenge this player, and only where correspondence is on.
  if (correspondenceEnabled()) {
    main.push({
      id: 'challenge',
      icon: 'challenge-friend',
      label: t('challenge.button', {}, locale),
      // Loaded on the click: the dialog carries the Play a game setup sheet.
      run: () =>
        void import('./challenge-dialog.js').then((m) =>
          m.openChallengeDialog({ displayName, handle, locale }),
        ),
    });
  }
  main.push(
    {
      id: 'message',
      icon: 'profile-message',
      label: t('profile.message', {}, locale),
      href: `/inbox/${encodeURIComponent(handle)}`,
    },
    {
      id: 'follow',
      icon: 'profile-follow',
      label: t(relation.following ? 'profile.unfollow' : 'profile.follow', {}, locale),
      run: (button) => void mutate(button, 'follow', relation.following ? 'DELETE' : 'POST'),
    },
  );
  const search = searchGames('profile.searchTheirGames', profile, locale);
  renderActions(row, main, [search, block, report], locale);
}

function searchGames(key: I18nKey, profile: UserProfile, locale: Locale): Action {
  const query = new URLSearchParams({ player: profile.user.handle });
  return {
    id: 'search-games',
    icon: 'profile-search',
    label: t(key, {}, locale),
    href: localizedHref(`/games/search?${query}`, locale),
  };
}

function renderActions(
  row: HTMLElement,
  main: readonly Action[],
  more: readonly Action[],
  locale: Locale,
): void {
  row.replaceChildren(
    ...main.map((action) => el('div', 'pf-action-slot', buildAction(action, 'pf-action'))),
  );
  if (more.length === 0) return;
  const toggle = el(
    'button',
    'pf-action',
    t('profile.moreActions', {}, locale),
    el('i', 'pf-caret'),
  );
  toggle.type = 'button';
  toggle.dataset.action = 'more';
  const menu = el('div', 'pf-menu', ...more.map((action) => buildAction(action, 'pf-menu-item')));
  menu.id = 'profile-more-actions';
  toggle.setAttribute('aria-controls', menu.id);
  const slot = el('div', 'pf-action-slot', toggle);
  const onOutside = (event: Event) => {
    if (event.target instanceof Node && slot.contains(event.target)) return;
    setOpen(false);
  };
  const setOpen = (open: boolean) => {
    menu.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (open) document.addEventListener('click', onOutside);
    else document.removeEventListener('click', onOutside);
  };
  setOpen(false);
  toggle.addEventListener('click', () => setOpen(Boolean(menu.hidden)));
  menu.addEventListener('click', () => setOpen(false));
  slot.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || menu.hidden) return;
    setOpen(false);
    toggle.focus();
  });
  slot.append(menu);
  row.append(slot);
}

function buildAction(action: Action, className: string): HTMLElement {
  let node: HTMLAnchorElement | HTMLButtonElement;
  if (action.href) {
    node = el('a', className);
    node.href = action.href;
  } else {
    const button = el('button', className);
    button.type = 'button';
    button.addEventListener('click', () => action.run?.(button));
    node = button;
  }
  node.dataset.action = action.id;
  node.append(profileIcon(action.icon), action.label);
  return node;
}

export function buildProfileSide(
  profile: UserProfile,
  locale: Locale = currentLocale(),
): HTMLElement {
  const { user } = profile;
  const side = el('aside', 'pf-side');
  const text = el('div', 'pf-bio');
  side.append(text);

  const displayName = user.displayName?.trim();
  if (displayName && displayName.toLowerCase() !== user.handle.toLowerCase()) {
    text.append(el('p', 'pf-name', el('strong', '', displayName)));
  }
  const bio = user.bio?.trim();
  if (bio) text.append(el('p', 'pf-about', ...linkedBio(bio)));
  const links = user.profileLinks ?? [];
  if (links.length > 0) {
    text.append(el('div', 'pf-links', ...links.map((href) => outboundLink(href, linkLabel(href)))));
  }
  const location = user.location?.trim();
  if (location) {
    text.append(el('div', 'pf-place', profileIcon('profile-location'), el('span', '', location)));
  }
  const joined = formatJoined(user.createdAt, locale);
  if (joined) {
    text.append(el('div', 'pf-joined', `${t('profile.memberSince', {}, locale)} ${joined}`));
  }
  // From the newest finished game anyone may see, never from a sign-in time.
  const lastPlayed = profile.games[0]?.endedAt;
  if (lastPlayed) {
    text.append(
      el('div', 'pf-last-played', t('profile.lastPlayed', { when: timeAgo(lastPlayed) }, locale)),
    );
  }

  const earned = earnedAchievementCount(profile.achievements);
  side.append(
    buildBand(
      profileAchievementsHref(user.handle),
      'profile-achievements',
      t(
        earned === 1 ? 'profile.achievementsCountOne' : 'profile.achievementsCountMany',
        { count: earned },
        locale,
      ),
      t(
        profile.isViewer ? 'profile.achievementsOwnSub' : 'profile.achievementsTheirSub',
        {},
        locale,
      ),
      locale,
    ),
  );
  if (profile.isViewer && (profile.puzzleRatings?.length ?? 0) > 0) {
    side.append(
      buildBand(
        '/puzzles/dashboard',
        'puzzle-rating',
        t('puzzle.dashboardTitle', {}, locale),
        t('profile.puzzleDashboardSub', {}, locale),
        locale,
      ),
    );
  }
  return side;
}

function buildBand(
  href: string,
  icon: UiIconName,
  name: string,
  sub: string,
  locale: Locale,
): HTMLElement {
  const band = el(
    'a',
    'pf-band',
    profileIcon(icon),
    el('span', '', el('span', 'pf-band-name', name), el('span', 'pf-band-sub', sub)),
  );
  band.href = localizedHref(href, locale);
  return band;
}

function linkedBio(bio: string): (Node | string)[] {
  return splitLinkedText(bio).map((part) =>
    part.kind === 'link' ? outboundLink(part.href, part.text) : part.text,
  );
}

function outboundLink(href: string, label: string): HTMLAnchorElement {
  const link = el('a', '', label);
  link.href = href;
  link.rel = 'nofollow noopener noreferrer';
  link.target = '_blank';
  return link;
}

function linkLabel(href: string): string {
  try {
    const url = new URL(href);
    return `${url.hostname}${url.pathname === '/' ? '' : url.pathname}`;
  } catch {
    return href;
  }
}

function formatJoined(value: string | undefined, locale: Locale): string | null {
  const date = new Date(value ?? Number.NaN);
  if (!Number.isFinite(date.getTime())) return null;
  return new Intl.DateTimeFormat(LOCALE_META[locale].dateLocale, {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  }).format(date);
}
