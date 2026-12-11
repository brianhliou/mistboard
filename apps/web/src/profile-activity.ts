// The profile's Activity tab: the latest finished game, then one block per day
// saying what the player did (games by variant, puzzles, studies, forum posts).
// The days come from the public /activity read. Follow edges are private, so
// the owner's own follows arrive separately and only on the owner's page.

import { browserTimeZone } from './browser-time-zone.js';
import { localizedBotName, terminationReason, terminationVariant } from './game-display.js';
import { type I18nKey, t } from './i18n/catalog.js';
import { currentLocale, LOCALE_META, type Locale, localizedHref } from './i18n/locale.js';
import { buildTitleBadge } from './player-titles.js';
import {
  el,
  gameVariantLabel,
  profileIcon,
  ratingChange,
  sentenceWith,
  variantMark,
} from './profile-dom.js';
import {
  type ProfileFollowDay,
  type ProfileFollowEntry,
  profileFollowDays,
} from './profile-follows.js';
import { buildProfileGamePanelRow } from './profile-games-panel.js';
import type { UserProfile } from './profile-model.js';
import { variantMiniIdForRawVariant } from './variants.js';

type Outcome = 'win' | 'draw' | 'loss';

export type ProfileActivityGames = {
  variant: string;
  games: number;
  wins: number;
  draws: number;
  losses: number;
  rating: { timeClass: string; value: number; change: number } | null;
  versus: {
    result: Outcome;
    termination: string;
    // Null for a guest or a hidden seat.
    name: string | null;
    handle: string | null;
    title: string | null;
    rating: number | null;
  }[];
  moreVersus: number;
  bots: { name: string; games: number }[];
};

export type ProfileActivityDay = {
  day: string;
  games: ProfileActivityGames[];
  puzzles: {
    variant: string;
    solved: number;
    failed: number;
    rating: { value: number; change: number } | null;
  }[];
  studies: { id: string; name: string }[];
  forumTopics: { id: string; slug: string; title: string; posts: number }[];
};

export type ProfileActivityPage = { days: ProfileActivityDay[]; nextBefore: string | null };

// Past this many games in a day, the rest share one line.
const GAMES_PER_DAY = 4;
const LATEST_GAME_BOARD_PX = 256;

export async function fetchProfileActivity(
  handle: string,
  before: string | null = null,
): Promise<ProfileActivityPage> {
  const query = new URLSearchParams({ tz: browserTimeZone() });
  if (before) query.set('before', before);
  const response = await fetch(`/api/users/${encodeURIComponent(handle)}/activity?${query}`);
  if (!response.ok) throw new Error(`profile activity failed: ${response.status}`);
  const page = (await response.json()) as Partial<ProfileActivityPage>;
  if (!Array.isArray(page.days)) throw new Error('profile activity: unexpected response');
  return { days: page.days, nextBefore: page.nextBefore ?? null };
}

export function buildProfileActivity(
  profile: UserProfile,
  locale: Locale = currentLocale(),
  opts: {
    load?: (before: string | null) => Promise<ProfileActivityPage>;
    follows?: Promise<ProfileFollowEntry[]> | null;
    // Puzzle pools that are not shown on profiles.
    hiddenPuzzleVariants?: ReadonlySet<string>;
  } = {},
): HTMLElement {
  const { handle } = profile.user;
  const load = opts.load ?? ((before: string | null) => fetchProfileActivity(handle, before));
  const panel = el('section', 'pf-activity-panel');

  const latest = profile.games[0];
  if (latest) {
    panel.append(
      el(
        'div',
        'pf-latest',
        buildProfileGamePanelRow(latest, { size: LATEST_GAME_BOARD_PX, latest: true, locale }),
      ),
    );
  }

  const feed = el('div', 'pf-activity');
  feed.setAttribute('aria-busy', 'true');
  let footer = el('div', 'pf-activity-footer', note('profile.loading', locale));
  panel.append(feed, footer);
  // A new element each time: the old one pushed down by the days above it would
  // count as the page jumping.
  const setFooter = (...children: HTMLElement[]) => {
    const next = el('div', 'pf-activity-footer', ...children);
    footer.replaceWith(next);
    footer = next;
  };

  let before: string | null = null;
  const loadNext = async (): Promise<void> => {
    try {
      const [page, follows] = await Promise.all([load(before), opts.follows ?? []]);
      const days = withFollows(page, before, follows);
      for (const day of days) {
        const section = buildDay(day, locale, opts.hiddenPuzzleVariants ?? new Set());
        if (section) feed.append(section);
      }
      before = page.nextBefore;
      if (before) {
        const more = el('button', 'pf-activity-more', t('profile.earlierActivity', {}, locale));
        more.type = 'button';
        more.addEventListener('click', () => {
          more.disabled = true;
          more.textContent = t('profile.loadingMore', {}, locale);
          void loadNext();
        });
        setFooter(more);
      } else if (feed.childElementCount === 0) {
        setFooter(note('profile.noActivity', locale));
      } else {
        setFooter();
      }
    } catch (err) {
      console.warn(err);
      const retry = el('button', 'pf-activity-more', t('profile.puzzleHistoryRetry', {}, locale));
      retry.type = 'button';
      retry.addEventListener('click', () => {
        setFooter(note('profile.loading', locale));
        void loadNext();
      });
      setFooter(note('profile.activityFailed', locale), retry);
    } finally {
      feed.removeAttribute('aria-busy');
    }
  };
  void loadNext();
  return panel;
}

function note(key: I18nKey, locale: Locale): HTMLElement {
  return el('p', 'pf-activity-note', t(key, {}, locale));
}

type DayWithFollows = ProfileActivityDay & { follows: ProfileFollowDay[] };

// The owner's follows joined to a page of days. Only days inside the page's
// span take part: an older follow waits for the page it belongs to.
function withFollows(
  page: ProfileActivityPage,
  before: string | null,
  entries: readonly ProfileFollowEntry[],
): DayWithFollows[] {
  const days = new Map<string, DayWithFollows>(
    page.days.map((day) => [day.day, { ...day, follows: [] }]),
  );
  for (const follow of profileFollowDays([...entries], localDay)) {
    if (before && follow.day >= before) continue;
    if (page.nextBefore && follow.day < page.nextBefore) continue;
    const day = days.get(follow.day) ?? {
      day: follow.day,
      games: [],
      puzzles: [],
      studies: [],
      forumTopics: [],
      follows: [],
    };
    day.follows.push(follow);
    days.set(follow.day, day);
  }
  return [...days.values()].sort((a, b) => b.day.localeCompare(a.day));
}

function localDay(iso: string): string {
  const date = new Date(iso);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

// The server already grouped by the viewer's day, so the date prints as named.
function dayLabel(day: string, locale: Locale): string {
  return new Intl.DateTimeFormat(LOCALE_META[locale].dateLocale, {
    dateStyle: 'medium',
    timeZone: 'UTC',
  }).format(new Date(`${day}T00:00:00.000Z`));
}

function buildDay(
  day: DayWithFollows,
  locale: Locale,
  hiddenPuzzleVariants: ReadonlySet<string>,
): HTMLElement | null {
  const shown =
    day.games.length > GAMES_PER_DAY ? day.games.slice(0, GAMES_PER_DAY - 1) : day.games;
  const rest = day.games.slice(shown.length);
  const entries = [
    ...shown.map((games) => gamesEntry(games, locale)),
    ...(rest.length > 0 ? [otherGamesEntry(rest, locale)] : []),
    ...day.puzzles
      .filter((puzzles) => !hiddenPuzzleVariants.has(puzzles.variant))
      .map((puzzles) => puzzlesEntry(puzzles, locale)),
    ...(day.studies.length > 0 ? [studiesEntry(day.studies, locale)] : []),
    ...(day.forumTopics.length > 0 ? [forumEntry(day.forumTopics, locale)] : []),
    ...day.follows.map((follow) => followEntry(follow, locale)),
  ];
  if (entries.length === 0) return null;
  const heading = el('h2', 'pf-day-name');
  const time = el('time', '', dayLabel(day.day, locale));
  time.dateTime = day.day;
  heading.append(time);
  return el('section', 'pf-day', heading, el('div', 'pf-entries', ...entries));
}

function buildEntry(opts: {
  kind: string;
  orb: Node | string;
  title: (Node | string)[];
  lines?: HTMLElement[];
  tally?: HTMLElement | null;
}): HTMLElement {
  const orb = el('span', 'pf-orb', opts.orb);
  orb.setAttribute('aria-hidden', 'true');
  const body = el('div', 'pf-entry-body', el('div', 'pf-entry-title', ...opts.title));
  const entry = el('div', 'pf-entry', orb, body);
  entry.dataset.kind = opts.kind;
  if (opts.lines && opts.lines.length > 0) {
    body.append(el('div', 'pf-entry-lines', ...opts.lines));
  }
  if (opts.tally) entry.append(opts.tally);
  return entry;
}

function variantOrb(variant: string): Node {
  return variantMark(variantMiniIdForRawVariant(variant), 27) ?? profileIcon('challenge-friend');
}

function ratingNote(rating: { value: number; change: number } | null): HTMLElement[] {
  if (!rating) return [];
  const change = ratingChange(rating.change);
  return [
    el('span', 'pf-entry-rating', String(Math.round(rating.value)), ...(change ? [change] : [])),
  ];
}

function tally(parts: { count: number; label: string; tone: Outcome }[]): HTMLElement | null {
  const present = parts.filter((part) => part.count > 0);
  if (present.length === 0) return null;
  return el(
    'div',
    'pf-tally',
    ...present.map((part) =>
      el('span', '', el('b', `pf-tally-${part.tone}`, String(part.count)), part.label),
    ),
  );
}

function resultTally(
  games: { wins: number; draws: number; losses: number },
  locale: Locale,
): HTMLElement | null {
  const label = (count: number, one: I18nKey, many: I18nKey) =>
    t(count === 1 ? one : many, {}, locale);
  return tally([
    {
      count: games.wins,
      label: label(games.wins, 'profile.tallyWinOne', 'profile.tallyWinMany'),
      tone: 'win',
    },
    {
      count: games.draws,
      label: label(games.draws, 'profile.tallyDrawOne', 'profile.tallyDrawMany'),
      tone: 'draw',
    },
    {
      count: games.losses,
      label: label(games.losses, 'profile.tallyLossOne', 'profile.tallyLossMany'),
      tone: 'loss',
    },
  ]);
}

function gamesEntry(games: ProfileActivityGames, locale: Locale): HTMLElement {
  const lines = games.versus.map((game) => versusLine(game, games.variant, locale));
  if (games.moreVersus > 0) {
    lines.push(
      el(
        'div',
        '',
        t(
          games.moreVersus === 1 ? 'profile.moreAgainstOne' : 'profile.moreAgainstMany',
          { count: games.moreVersus },
          locale,
        ),
      ),
    );
  }
  if (games.bots.length > 0) {
    lines.push(el('div', '', botNames(games.bots, locale).join(', ')));
  }
  return buildEntry({
    kind: 'games',
    orb: variantOrb(games.variant),
    title: [
      t(
        games.games === 1 ? 'profile.activityPlayedOne' : 'profile.activityPlayedMany',
        { count: games.games, variant: gameVariantLabel(games.variant, locale) },
        locale,
      ),
      ...ratingNote(games.rating),
    ],
    lines,
    tally: resultTally(games, locale),
  });
}

// A ladder climbed in one day reads as one name: "Misty Level 1–4, 6", not six.
// A bot met at one level keeps its own count.
function botNames(bots: ProfileActivityGames['bots'], locale: Locale): string[] {
  const ladders = new Map<string, { level: number; name: string; games: number }[]>();
  for (const bot of bots) {
    const match = /^(.*\S)\s+[Ll]evel\s+(\d+)$/.exec(bot.name);
    const ladder = match?.[1] ?? bot.name;
    const rung = { level: Number(match?.[2] ?? 0), name: bot.name, games: bot.games };
    const rungs = ladders.get(ladder);
    if (rungs) rungs.push(rung);
    else ladders.set(ladder, [rung]);
  }
  return [...ladders].map(([ladder, rungs]) =>
    rungs.length === 1
      ? times(localizedBotName(rungs[0]!.name, locale), rungs[0]!.games)
      : `${ladder} ${t('bots.levelName', { level: levelRuns(rungs.map((rung) => rung.level)) }, locale)}`,
  );
}

// 1, 2, 3, 5 reads "1–3, 5".
function levelRuns(levels: number[]): string {
  const runs: [number, number][] = [];
  for (const level of [...levels].sort((a, b) => a - b)) {
    const run = runs.at(-1);
    if (run && level === run[1] + 1) run[1] = level;
    else runs.push([level, level]);
  }
  return runs
    .map(([from, to]) => (from === to ? `${from}` : `${from}${to === from + 1 ? ', ' : '–'}${to}`))
    .join(', ');
}

function times(name: string, count: number): string {
  return count === 1 ? name : `${name} ×${count}`;
}

const AGAINST_KEY: Record<Outcome, I18nKey> = {
  win: 'profile.wonAgainst',
  draw: 'profile.drewAgainst',
  loss: 'profile.lostAgainst',
};

// Stands in for the opponent while the sentence is translated, so the linked
// name lands where each language wants it.
const NAME_SLOT = '\u0000';

function versusLine(
  game: ProfileActivityGames['versus'][number],
  variant: string,
  locale: Locale,
): HTMLElement {
  const name = game.name ?? t('watch.guest', {}, locale);
  const who = el('span', 'pf-entry-player');
  const badge = buildTitleBadge(game.title, locale);
  if (badge) who.append(badge, ' ');
  if (game.handle) {
    const link = el('a', '', name);
    link.href = localizedHref(`/@/${encodeURIComponent(game.handle)}`, locale);
    who.append(link);
  } else {
    who.append(el('b', '', name));
  }
  if (game.rating != null) who.append(` ${Math.round(game.rating)}`);
  const sentence = t(
    AGAINST_KEY[game.result],
    {
      reason: terminationReason(game.termination, terminationVariant(variant), locale),
      name: NAME_SLOT,
    },
    locale,
  );
  return el('div', '', ...sentenceWith(sentence, NAME_SLOT, who));
}

function otherGamesEntry(rest: readonly ProfileActivityGames[], locale: Locale): HTMLElement {
  const sum = (pick: (games: ProfileActivityGames) => number) =>
    rest.reduce((total, games) => total + pick(games), 0);
  return buildEntry({
    kind: 'games',
    orb: `+${rest.length}`,
    title: [t('profile.otherKinds', { games: sum((g) => g.games), kinds: rest.length }, locale)],
    lines: [
      el(
        'div',
        '',
        rest.map((games) => times(gameVariantLabel(games.variant, locale), games.games)).join(', '),
      ),
    ],
    tally: resultTally(
      { wins: sum((g) => g.wins), draws: sum((g) => g.draws), losses: sum((g) => g.losses) },
      locale,
    ),
  });
}

function puzzlesEntry(puzzles: ProfileActivityDay['puzzles'][number], locale: Locale): HTMLElement {
  const count = puzzles.solved;
  return buildEntry({
    kind: 'puzzles',
    orb: profileIcon('puzzle-rating'),
    title: [
      t(
        count === 1 ? 'profile.solvedOne' : 'profile.solvedMany',
        { count, variant: gameVariantLabel(puzzles.variant, locale) },
        locale,
      ),
      ...ratingNote(puzzles.rating),
    ],
    tally: tally([
      { count, label: t('profile.tallySolved', {}, locale), tone: 'win' },
      { count: puzzles.failed, label: t('profile.tallyMissed', {}, locale), tone: 'loss' },
    ]),
  });
}

function studiesEntry(studies: ProfileActivityDay['studies'], locale: Locale): HTMLElement {
  const count = studies.length;
  return buildEntry({
    kind: 'studies',
    orb: profileIcon('profile-study'),
    title: [
      t(
        count === 1 ? 'profile.studiesCreatedOne' : 'profile.studiesCreatedMany',
        { count },
        locale,
      ),
    ],
    lines: studies.map((study) => linkLine(`/study/${study.id}`, study.name, locale)),
  });
}

function forumEntry(topics: ProfileActivityDay['forumTopics'], locale: Locale): HTMLElement {
  const count = topics.reduce((total, topic) => total + topic.posts, 0);
  return buildEntry({
    kind: 'forum',
    orb: profileIcon('forum-topic'),
    title: [
      t(count === 1 ? 'profile.forumPostedOne' : 'profile.forumPostedMany', { count }, locale),
    ],
    lines: topics.map((topic) =>
      linkLine(
        `/forum/t/${encodeURIComponent(topic.id)}/${encodeURIComponent(topic.slug)}`,
        topic.title,
        locale,
      ),
    ),
  });
}

function linkLine(href: string, label: string, locale: Locale): HTMLElement {
  const link = el('a', '', label);
  link.href = localizedHref(href, locale);
  return el('div', '', link);
}

function followEntry(follow: ProfileFollowDay, locale: Locale): HTMLElement {
  const count = follow.names.length;
  const following = follow.direction === 'following';
  const title =
    count === 1
      ? t(
          following ? 'profile.activityFollowedOne' : 'profile.activityFollowerOne',
          { name: follow.names[0]! },
          locale,
        )
      : t(
          following ? 'profile.activityFollowedMany' : 'profile.activityFollowerMany',
          { count },
          locale,
        );
  return buildEntry({
    kind: 'follows',
    orb: profileIcon('profile-follow'),
    title: [title],
    lines: count > 1 ? [el('div', '', follow.names.join(', '))] : [],
  });
}
