// The profile's left column: one row per game played, then the puzzle rows. On
// a phone the same entries become a compact grid under the header.

import { canonicalVariantOrderIndex, type GameSpecId } from '@mistboard/game';
import { t } from './i18n/catalog.js';
import { currentLocale, type Locale, localizedHref } from './i18n/locale.js';
import {
  el,
  gamesCountLabel,
  gameVariantLabel,
  profileIcon,
  ratingChange,
  ratingText,
  variantMark,
} from './profile-dom.js';
import type { ProfileGamesVariant } from './profile-games-tools.js';
import {
  activityVariantMiniId,
  DEFAULT_LEADERBOARD_TIME_CLASS,
  type ProfileBucketRating,
  type ProfilePuzzleModes,
  type ProfilePuzzleRating,
  type ProfileRatingVariant,
  type ProfileVariantActivity,
  preferredBucketForVariant,
  profileVariantLabel,
  timeClassLabel,
} from './profile-model.js';
import { isCorrespondenceRatedModeEnabled } from './rated-flag.js';
import type { UiIconName } from './ui-icon.js';
import type { VariantMiniId } from './variant-mini-boards.js';
import { VARIANTS, variantMiniIdForRating } from './variants.js';

// What an account that has never played shows, so the column is never blank.
const FIRST_GAMES: readonly ProfileRatingVariant[] = ['xiangqi', 'jieqi', 'banqi'];
const NO_VALUE = '–';
const UNRATED_ROWS_SHOWN = 7;
const CHIPS_SHOWN = 6;
const LONG_NAME = 13;

type RailEntry = {
  group: 'rated' | 'unrated' | 'puzzles';
  key: string;
  name: string;
  pace?: string;
  mark: () => Element | null;
  // The figure that leads the row; null for a game with no rating, which shows
  // only its games count, and a dash for something never tried.
  value: string | null;
  change?: number | null;
  count?: string;
  second?: string;
  title?: string;
  empty?: boolean;
  variant?: ProfileGamesVariant;
  onSelect?: () => void;
  href?: string;
};

export type ProfileRailHandle = {
  rail: HTMLElement;
  chips: HTMLElement;
  // The game the Games list is filtered to, or null when it is not showing one.
  select(variant: ProfileGamesVariant | null): void;
};

export function buildProfileRail(opts: {
  ratings: readonly ProfileBucketRating[];
  activity: readonly ProfileVariantActivity[];
  puzzleRatings: readonly ProfilePuzzleRating[];
  puzzleModes: ProfilePuzzleModes | null;
  puzzleStreak: { current: number; best: number } | null;
  locale?: Locale;
  onVariant: (variant: ProfileGamesVariant) => void;
  onPuzzles: (variant: string) => void;
}): ProfileRailHandle {
  const locale = opts.locale ?? currentLocale();
  const rated: RailEntry[] = [];
  const unrated: RailEntry[] = [];
  for (const game of playedGames(opts.ratings, opts.activity)) {
    const bucket = game.bucket;
    const isRated = bucket?.eloRating != null && bucket.ratedGamesPlayed > 0;
    const entry: RailEntry = {
      group: isRated ? 'rated' : 'unrated',
      key: game.variant,
      name: profileVariantLabel(game.variant, locale),
      mark: () => variantMark(game.miniId, 40),
      value: null,
      count: gamesCountLabel(game.games, locale),
      variant: game.variant,
      onSelect: () => opts.onVariant(game.variant),
    };
    if (isRated) {
      entry.value = ratingText({ value: bucket.eloRating!, provisional: bucket.provisional });
      entry.change = bucket.recentChange;
      // The pace is named only when it is not the default one.
      if (bucket.timeClass !== DEFAULT_LEADERBOARD_TIME_CLASS) {
        entry.pace = timeClassLabel(bucket.timeClass, locale);
      }
      const correspondence = correspondenceBucket(opts.ratings, bucket);
      if (correspondence) {
        entry.second = `${timeClassLabel('correspondence', locale)} ${ratingText({
          value: correspondence.eloRating!,
          provisional: correspondence.provisional,
        })}`;
      }
    }
    (isRated ? rated : unrated).push(entry);
  }
  if (rated.length === 0 && unrated.length === 0) {
    for (const variant of FIRST_GAMES) {
      unrated.push({
        group: 'unrated',
        key: variant,
        name: profileVariantLabel(variant, locale),
        mark: () => variantMark(variantMiniIdForRating(variant), 40),
        value: NO_VALUE,
        title: t('profile.notPlayedYet', {}, locale),
        empty: true,
      });
    }
  }
  const puzzles = puzzleEntries(opts, locale);

  const rail = el('aside', 'pf-rail');
  rail.setAttribute('aria-label', t('profile.ratings', {}, locale));
  rail.append(...rated.map((entry) => buildRow(entry)));
  if (rated.length > 0 && unrated.length > 0) rail.append(el('hr'));
  const rows = unrated.map((entry) => buildRow(entry));
  rail.append(...rows);
  const extra = rows.slice(UNRATED_ROWS_SHOWN);
  if (extra.length > 0) {
    rail.append(
      buildMore(
        'pf-rail-more',
        extra,
        t(
          extra.length === 1 ? 'profile.moreGamesOne' : 'profile.moreGamesMany',
          { count: extra.length },
          locale,
        ),
        locale,
      ),
    );
  }
  rail.append(el('hr'), ...puzzles.map((entry) => buildRow(entry)));

  // A puzzle rating sits among the ratings on a phone; its dash, and the puzzle
  // modes, end the grid, behind "N more" when there are many games.
  const ranked = puzzles.filter((entry, index) => index === 0 && !entry.empty);
  const chipEntries = [...rated, ...ranked, ...unrated, ...puzzles.slice(ranked.length)];
  const chips = el('div', 'pf-chips', ...chipEntries.map(buildChip));
  if (chipEntries.length > CHIPS_SHOWN) {
    const hidden = ([...chips.children] as HTMLElement[]).slice(CHIPS_SHOWN - 1);
    chips.append(
      buildMore(
        'pf-chip pf-chip-more',
        hidden,
        t('profile.moreRows', { count: hidden.length }, locale),
        locale,
      ),
    );
  }

  return {
    rail,
    chips,
    select: (variant) => {
      for (const host of [rail, chips]) {
        for (const button of host.querySelectorAll<HTMLElement>('[data-variant]')) {
          const pressed = button.dataset.variant === variant;
          button.setAttribute('aria-pressed', String(pressed));
          if (pressed) button.hidden = false;
        }
      }
    },
  };
}

// Every game the player has finished at least once, most played first. A
// variant holds one bucket per pace; the row stands for the pace it leads with.
function playedGames(
  ratings: readonly ProfileBucketRating[],
  activity: readonly ProfileVariantActivity[],
): {
  variant: ProfileGamesVariant;
  games: number;
  miniId: VariantMiniId | null;
  bucket?: ProfileBucketRating;
}[] {
  const variants = [...new Set(ratings.map((bucket) => bucket.variant))];
  // A rating pool's id is not always its game's id ('jungle_flip').
  const order = (id: string) => {
    const def = VARIANTS.find((variant) => variant.id === id);
    return canonicalVariantOrderIndex(def?.gameSpecId ?? (id as GameSpecId));
  };
  return [
    ...variants.flatMap((variant) => {
      const bucket = preferredBucketForVariant([...ratings], variant);
      const games = Math.max(
        0,
        ...ratings
          .filter((entry) => entry.variant === variant)
          .map((entry) => Math.max(entry.totalGamesPlayed, entry.ratedGamesPlayed)),
      );
      return bucket && games > 0
        ? [{ variant, games, bucket, miniId: variantMiniIdForRating(variant) ?? null }]
        : [];
    }),
    ...activity
      .filter((entry) => entry.totalGamesPlayed > 0)
      .map((entry) => ({
        variant: entry.variant,
        games: entry.totalGamesPlayed,
        miniId: activityVariantMiniId(entry.variant),
      })),
  ].sort((a, b) => b.games - a.games || order(a.variant) - order(b.variant));
}

// A player rated both live and by correspondence shows both figures.
function correspondenceBucket(
  ratings: readonly ProfileBucketRating[],
  shown: ProfileBucketRating,
): ProfileBucketRating | undefined {
  if (shown.timeClass === 'correspondence' || !isCorrespondenceRatedModeEnabled()) return undefined;
  return ratings.find(
    (bucket) =>
      bucket.variant === shown.variant &&
      bucket.timeClass === 'correspondence' &&
      bucket.eloRating != null &&
      bucket.ratedGamesPlayed > 0,
  );
}

function puzzleEntries(
  opts: {
    puzzleRatings: readonly ProfilePuzzleRating[];
    puzzleModes: ProfilePuzzleModes | null;
    puzzleStreak: { current: number; best: number } | null;
    onPuzzles: (variant: string) => void;
  },
  locale: Locale,
): RailEntry[] {
  const entries: RailEntry[] = opts.puzzleRatings.map((rating, index) => ({
    group: 'puzzles',
    key: `puzzles-${rating.variant}`,
    name:
      index === 0
        ? t('nav.puzzles', {}, locale)
        : t('profile.chartPuzzles', { variant: gameVariantLabel(rating.variant, locale) }, locale),
    mark: () => profileIcon('puzzle-rating'),
    value: ratingText({ value: rating.rating, provisional: rating.provisional }),
    count: t('profile.puzzleSolved', { count: rating.solved }, locale),
    title: index === 0 ? dayStreakLabel(opts.puzzleStreak, locale) : undefined,
    onSelect: () => opts.onPuzzles(rating.variant),
  }));
  if (entries.length === 0) {
    entries.push({
      group: 'puzzles',
      key: 'puzzles',
      name: t('nav.puzzles', {}, locale),
      mark: () => profileIcon('puzzle-rating'),
      value: NO_VALUE,
      title: t('profile.noPuzzlesYet', {}, locale),
      empty: true,
      href: localizedHref('/puzzles', locale),
    });
  }
  for (const mode of profilePuzzleModeRows(opts.puzzleModes, locale)) {
    if (mode.score == null) continue;
    entries.push({
      group: 'puzzles',
      key: mode.id,
      name: mode.name,
      mark: () => profileIcon(mode.icon),
      value: String(mode.score),
      count: mode.count,
      href: mode.href ?? undefined,
    });
  }
  return entries;
}

// Days in a row with a puzzle solved. It rides on the Puzzles row and never has
// one of its own.
function dayStreakLabel(
  streak: { current: number; best: number } | null,
  locale: Locale,
): string | undefined {
  if (!streak || streak.best <= 0) return undefined;
  const days = (count: number) =>
    count === 1
      ? t('profile.streakDaysOne', {}, locale)
      : t('profile.streakDays', { count }, locale);
  return streak.current > 0
    ? t('profile.streakCurrent', { days: days(streak.current), best: days(streak.best) }, locale)
    : t('profile.streakLapsed', { best: days(streak.best) }, locale);
}

export type ProfilePuzzleModeRow = {
  id: 'storm' | 'streak';
  icon: UiIconName;
  name: string;
  /** null for a mode with no run yet, which has no row. */
  score: number | null;
  count: string;
  href: string | null;
};

// Puzzle Storm and Puzzle Streak bests, in that order.
export function profilePuzzleModeRows(
  modes: ProfilePuzzleModes | null,
  locale: Locale,
): ProfilePuzzleModeRow[] {
  if (!modes) return [];
  const runs = (count: number) =>
    t(count === 1 ? 'profile.puzzleRunOne' : 'profile.puzzleRunMany', { count }, locale);
  return [
    {
      id: 'storm',
      icon: 'puzzle-storm',
      name: t('profile.puzzleStorm', {}, locale),
      score: modes.storm.runs > 0 ? modes.storm.best : null,
      count: runs(modes.storm.runs),
      href: localizedHref('/puzzles?mode=storm', locale),
    },
    {
      id: 'streak',
      icon: 'puzzle-streak',
      name: t('profile.puzzleStreakMode', {}, locale),
      score: modes.streak.runs > 0 ? modes.streak.best : null,
      count: runs(modes.streak.runs),
      href: localizedHref('/puzzles?mode=streak', locale),
    },
  ];
}

// A button when it changes this page, a link when it leaves it, and plain text
// for a game the player has never tried.
function buildHost(entry: RailEntry, className: string): HTMLElement {
  const classes = entry.empty ? `${className} ${className}-empty` : className;
  let host: HTMLElement;
  if (entry.onSelect) {
    const button = el('button', classes);
    button.type = 'button';
    button.addEventListener('click', entry.onSelect);
    host = button;
  } else if (entry.href) {
    const link = el('a', classes);
    link.href = entry.href;
    host = link;
  } else {
    host = el('div', classes);
  }
  host.dataset.entry = entry.key;
  if (entry.variant) {
    host.dataset.variant = entry.variant;
    host.setAttribute('aria-pressed', 'false');
  }
  const title = [entry.name, entry.pace, entry.second, entry.title].filter(Boolean).join(' · ');
  if (title !== entry.name || entry.name.length > LONG_NAME) host.title = title;
  return host;
}

function buildRow(entry: RailEntry): HTMLElement {
  const row = buildHost(entry, 'pf-row');
  const name = el(
    'span',
    entry.name.length > LONG_NAME ? 'pf-row-name pf-row-name-long' : 'pf-row-name',
    entry.name,
  );
  if (entry.pace) name.append(' ', el('span', 'pf-row-pace', entry.pace));
  const stats = el('span', 'pf-row-stats');
  if (entry.value != null) stats.append(el('b', '', entry.value));
  const change = ratingChange(entry.change);
  if (change) stats.append(change);
  if (entry.count) stats.append(el('span', '', entry.count));
  const text = el('span', 'pf-row-text', name, stats);
  if (entry.second) text.append(el('span', 'pf-row-stats', entry.second));
  const mark = entry.mark();
  if (mark) row.append(mark);
  row.append(text);
  return row;
}

function buildChip(entry: RailEntry): HTMLElement {
  const chip = buildHost(entry, 'pf-chip');
  const mark = entry.mark();
  if (mark) chip.append(mark);
  chip.append(el('span', '', el('b', '', entry.value ?? entry.count ?? NO_VALUE), entry.name));
  return chip;
}

function buildMore(
  className: string,
  hidden: readonly HTMLElement[],
  label: string,
  locale: Locale,
): HTMLButtonElement {
  const more = el('button', className, label);
  more.type = 'button';
  more.setAttribute('aria-expanded', 'false');
  const set = (open: boolean) => {
    for (const row of hidden) row.hidden = !open;
    more.setAttribute('aria-expanded', String(open));
    more.textContent = open ? t('profile.showFewer', {}, locale) : label;
  };
  set(false);
  more.addEventListener('click', () => set(more.getAttribute('aria-expanded') !== 'true'));
  return more;
}
