/**
 * Local-storage persistence for the puzzles page (solved markers, seen-set
 * rotation, auto-next + rated preferences) and the visit-scoped queue rotation
 * built on the seen-set. All best-effort: puzzle play works without storage.
 */

// A deep import: the phone home page reads the solved list before the landing
// mounts, and the package barrel would carry every rules engine with it (#1404).
import { PUZZLE_NEW_PLAYER_RATING } from '@mistboard/game/puzzle-rating-defaults';
import type { PuzzleSummary } from './adapter.js';

const SOLVED_PUZZLES_STORAGE_KEY = 'mistboard:puzzles:solved';
const SEEN_PUZZLES_STORAGE_KEY = 'mistboard:puzzles:seen';
const AUTO_NEXT_STORAGE_KEY = 'mistboard:puzzles:auto-next';
const RATED_STORAGE_KEY = 'mistboard:puzzles:rated';
const DIFFICULTY_STORAGE_KEY = 'mistboard:puzzles:difficulty';
export const PUZZLE_DIFFICULTIES = ['easiest', 'easier', 'normal', 'harder', 'hardest'] as const;
export type PuzzleDifficulty = (typeof PUZZLE_DIFFICULTIES)[number];
const DIFFICULTY_OFFSETS: Record<PuzzleDifficulty, number> = {
  easiest: -600,
  easier: -300,
  normal: 0,
  harder: 300,
  hardest: 600,
};

export function parsePuzzleDifficulty(value: string | null): PuzzleDifficulty {
  return PUZZLE_DIFFICULTIES.find((level) => level === value) ?? 'normal';
}

export function loadPuzzleDifficulty(): PuzzleDifficulty {
  try {
    return parsePuzzleDifficulty(window.localStorage?.getItem(DIFFICULTY_STORAGE_KEY) ?? null);
  } catch {
    return 'normal';
  }
}

export function savePuzzleDifficulty(level: PuzzleDifficulty): void {
  try {
    window.localStorage?.setItem(DIFFICULTY_STORAGE_KEY, level);
  } catch {
    // Training works when storage is unavailable.
  }
}

/** Availability in the active variant/theme, excluding local and account history.
 * Twenty near puzzles support a short drill before the band has to widen. */
export function puzzleDifficultyAvailability(
  puzzles: readonly PuzzleSummary[],
  seen: ReadonlyMap<string, number>,
  targetRating: number,
  level: PuzzleDifficulty,
): { nearby: number; unseen: number } {
  const target = targetRating + DIFFICULTY_OFFSETS[level];
  let nearby = 0;
  let unseen = 0;
  for (const puzzle of puzzles) {
    if (seen.has(puzzle.id)) continue;
    unseen += 1;
    if (Math.abs(matchRating(puzzle) - target) <= MATCH_BANDS[0]) nearby += 1;
  }
  return { nearby, unseen };
}
// The cap bounds localStorage growth, but it MUST stay ahead of the served
// corpus or rotation quietly breaks: once eviction starts, "unseen first"
// re-serves evicted puzzles while genuinely unseen ones are still waiting. At
// 200 against 430 puzzles that was survivable; the corpus reached 1,605 on
// 2026-08-23 and the cap covered 12% of it, so a visitor hit repeats after 200
// puzzles with ~1,400 untouched.
//
// Each entry is a mined id (about 40 characters) plus a millisecond timestamp,
// about 57 bytes of JSON, so 20,000 entries is about 1.1MB against a 5MB origin
// budget. The cap was 5,000 until the live set reached 5,828 on 2026-12-21
// (#1460); revisit when the live set passes about 15,000.
const SEEN_PUZZLES_CAP = 20_000;

export function loadSolvedPuzzleIds(): Set<string> {
  try {
    const raw = window.localStorage?.getItem(SOLVED_PUZZLES_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((id): id is string => typeof id === 'string'));
  } catch {
    return new Set();
  }
}

export function saveSolvedPuzzleIds(ids: ReadonlySet<string>): void {
  try {
    window.localStorage?.setItem(SOLVED_PUZZLES_STORAGE_KEY, JSON.stringify([...ids].sort()));
  } catch {
    // Solved markers are a convenience only; puzzle play should work without storage.
  }
}

// Order puzzles for rotation: unseen first, matched to the viewer's per-variant
// rating with regular exploration and light theme diversity. Seen puzzles stay
// least- to most-recently-seen so old material eventually resurfaces.
export function rotatePuzzleOrder(
  puzzles: readonly PuzzleSummary[],
  seen: ReadonlyMap<string, number>,
  targetRatings: ReadonlyMap<string, number> = new Map(),
  difficulty: PuzzleDifficulty = 'normal',
): PuzzleSummary[] {
  const unseen: PuzzleSummary[] = [];
  const seenList: PuzzleSummary[] = [];
  for (const puzzle of puzzles) {
    if (seen.has(puzzle.id)) seenList.push(puzzle);
    else unseen.push(puzzle);
  }
  const unseenByVariant = new Map<string, PuzzleSummary[]>();
  for (const puzzle of unseen) {
    const group = unseenByVariant.get(puzzle.variant) ?? [];
    group.push(puzzle);
    unseenByVariant.set(puzzle.variant, group);
  }
  const adaptive = [...unseenByVariant.values()].flatMap((group) =>
    adaptivePuzzleOrder(
      group,
      (targetRatings.get(group[0]!.variant) ?? PUZZLE_NEW_PLAYER_RATING) +
        DIFFICULTY_OFFSETS[difficulty],
    ),
  );
  seenList.sort((a, b) => (seen.get(a.id) ?? 0) - (seen.get(b.id) ?? 0));
  return [...adaptive, ...seenList];
}

// The explore pick deliberately ignores the rating match, so that a queue is not
// a monotone run of near-identical puzzles. It used to draw uniformly from the
// whole pool, which was harmless while every puzzle carried one of four
// depth-derived ratings -- "random" and "well matched" were the same draw. Once
// puzzles got a real difficulty prior the ratings spread across 1255-2600, and
// the same line started handing a 1300-rated player a 2600 puzzle: 35% of the
// pool sits more than 500 points from that target.
//
// So explore inside a window instead. Widen it when the band is empty rather
// than giving up, because a viewer far from the bulk of the corpus should still
// get variety -- just the closest variety available, not the whole range.
const EXPLORE_WINDOWS = [300, 600, 1200] as const;

// Match on the serving rating when the server sent one (#712): the rating
// folded with solution length and what players actually did. The displayed
// rating alone was the prior for nearly every puzzle.
function matchRating(puzzle: PuzzleSummary): number {
  return puzzle.servingRating ?? puzzle.rating;
}

function exploreIndex(remaining: readonly PuzzleSummary[], targetRating: number): number {
  for (const window of EXPLORE_WINDOWS) {
    const withinBand: number[] = [];
    for (let index = 0; index < remaining.length; index += 1) {
      if (Math.abs(matchRating(remaining[index]!) - targetRating) <= window) withinBand.push(index);
    }
    if (withinBand.length > 0) {
      return withinBand[Math.floor(Math.random() * withinBand.length)]!;
    }
  }
  // Nothing anywhere near the target: fall back to the old uniform draw rather
  // than refusing to explore.
  return Math.floor(Math.random() * remaining.length);
}

// The matched pick draws at random inside a rating band around the target
// instead of taking the nearest puzzle. Nearest-first with a 0-30 jitter made
// every fresh visit open on the same few puzzles in nearly the same order: with
// an empty seen-set the queue was close to a pure function of the corpus and
// the rating. Bands widen only when the closer one is empty, so the queue
// still starts near the viewer and moves outward as the near puzzles are used.
const MATCH_BANDS = [100, 200, 400, 800] as const;

function matchedIndex(
  remaining: readonly PuzzleSummary[],
  targetRating: number,
  recentThemes: ReadonlySet<string>,
): number {
  for (const band of MATCH_BANDS) {
    const inBand: number[] = [];
    for (let index = 0; index < remaining.length; index += 1) {
      if (Math.abs(matchRating(remaining[index]!) - targetRating) <= band) inBand.push(index);
    }
    if (inBand.length === 0) continue;
    // Prefer a puzzle whose lead theme the last two did not share.
    const fresh = inBand.filter((index) => {
      const theme = remaining[index]!.themes[0];
      return !theme || !recentThemes.has(theme);
    });
    const pool = fresh.length > 0 ? fresh : inBand;
    return pool[Math.floor(Math.random() * pool.length)]!;
  }
  // Nothing within the widest band: the nearest puzzle left.
  let nearest = 0;
  for (let index = 1; index < remaining.length; index += 1) {
    if (
      Math.abs(matchRating(remaining[index]!) - targetRating) <
      Math.abs(matchRating(remaining[nearest]!) - targetRating)
    ) {
      nearest = index;
    }
  }
  return nearest;
}

function adaptivePuzzleOrder(
  puzzles: readonly PuzzleSummary[],
  targetRating: number,
): PuzzleSummary[] {
  const remaining = [...puzzles];
  const ordered: PuzzleSummary[] = [];
  while (remaining.length > 0) {
    const explore = ordered.length % 5 === 4;
    const selectedIndex = explore
      ? exploreIndex(remaining, targetRating)
      : matchedIndex(
          remaining,
          targetRating,
          new Set(ordered.slice(-2).flatMap((puzzle) => puzzle.themes.slice(0, 1))),
        );
    ordered.push(remaining.splice(selectedIndex, 1)[0]!);
  }
  return ordered;
}

export function loadSeenPuzzles(): Map<string, number> {
  try {
    const raw = window.localStorage?.getItem(SEEN_PUZZLES_STORAGE_KEY);
    if (!raw) return new Map();
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return new Map();
    const seen = new Map<string, number>();
    for (const [id, at] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof at === 'number' && Number.isFinite(at)) seen.set(id, at);
    }
    return seen;
  } catch {
    return new Map();
  }
}

export function saveSeenPuzzles(seen: ReadonlyMap<string, number>): void {
  try {
    // Keep only the most-recently-seen ids so the store stays bounded.
    const capped = [...seen.entries()].sort((a, b) => b[1] - a[1]).slice(0, SEEN_PUZZLES_CAP);
    window.localStorage?.setItem(
      SEEN_PUZZLES_STORAGE_KEY,
      JSON.stringify(Object.fromEntries(capped)),
    );
  } catch {
    // Seen markers are a convenience only; puzzle play works without storage.
  }
}

export function loadAutoNextEnabled(): boolean {
  try {
    return window.localStorage?.getItem(AUTO_NEXT_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function saveAutoNextEnabled(enabled: boolean): void {
  try {
    window.localStorage?.setItem(AUTO_NEXT_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Puzzle preferences are best-effort convenience state.
  }
}

export function loadRatedEnabled(): boolean {
  try {
    // Rated is the default; only an explicit opt-out is stored.
    return window.localStorage?.getItem(RATED_STORAGE_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function saveRatedEnabled(enabled: boolean): void {
  try {
    window.localStorage?.setItem(RATED_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Puzzle preferences are best-effort convenience state.
  }
}

// A signed-out visitor's last day of finished puzzles: enough to say how they
// are doing (the rating card) and that there is something to bring into a new
// account. What the account is credited with comes from the server's own log,
// never from here (POST /api/puzzles/guest-import).
const GUEST_PUZZLES_STORAGE_KEY = 'mistboard:puzzles:guest-recent';
const RATING_PROMPT_DISMISSED_STORAGE_KEY = 'mistboard:puzzles:rating-prompt-dismissed';
export const GUEST_PUZZLE_WINDOW_MS = 24 * 60 * 60 * 1000;
export const RATING_PROMPT_SNOOZE_MS = 30 * 24 * 60 * 60 * 1000;
// The import reads this many at most (GUEST_IMPORT_MAX_PUZZLES).
const GUEST_PUZZLES_CAP = 500;

export type GuestPuzzle = { id: string; rating: number; at: number; solved: boolean };

export function loadGuestPuzzles(now = Date.now()): GuestPuzzle[] {
  try {
    const raw = window.localStorage?.getItem(GUEST_PUZZLES_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is GuestPuzzle =>
        typeof entry === 'object' &&
        entry !== null &&
        typeof entry.id === 'string' &&
        Number.isFinite(entry.rating) &&
        typeof entry.solved === 'boolean' &&
        Number.isFinite(entry.at) &&
        now - entry.at < GUEST_PUZZLE_WINDOW_MS,
    );
  } catch {
    return [];
  }
}

/** The first outcome on a puzzle sticks, as it does for a rated attempt. */
export function recordGuestPuzzle(puzzle: Omit<GuestPuzzle, 'at'>, now = Date.now()): void {
  const recent = loadGuestPuzzles(now);
  if (recent.some((entry) => entry.id === puzzle.id)) return;
  try {
    window.localStorage?.setItem(
      GUEST_PUZZLES_STORAGE_KEY,
      JSON.stringify([...recent, { ...puzzle, at: now }].slice(-GUEST_PUZZLES_CAP)),
    );
  } catch {
    // Training works when storage is unavailable.
  }
}

export function clearGuestPuzzles(): void {
  try {
    window.localStorage?.removeItem(GUEST_PUZZLES_STORAGE_KEY);
  } catch {
    // Training works when storage is unavailable.
  }
}

export function dismissRatingPrompt(now = Date.now()): void {
  try {
    window.localStorage?.setItem(RATING_PROMPT_DISMISSED_STORAGE_KEY, String(now));
  } catch {
    // Without storage no solve is counted either, so the card never shows.
  }
}

export function isRatingPromptDismissed(now = Date.now()): boolean {
  try {
    const at = Number(window.localStorage?.getItem(RATING_PROMPT_DISMISSED_STORAGE_KEY) ?? 0);
    return at > 0 && now - at < RATING_PROMPT_SNOOZE_MS;
  } catch {
    return false;
  }
}

const WEEKLY_OFFER_STORAGE_KEY = 'mistboard:weekly-email-offer-count';

/** Today's solves and how often the weekly email line has been shown here. */
export type WeeklyOfferCount = {
  day: string;
  solves: number;
  shownToday: boolean;
  shownDays: number;
};

export function loadWeeklyOfferCount(now = new Date()): WeeklyOfferCount {
  const day = now.toDateString();
  let stored: Partial<WeeklyOfferCount> = {};
  try {
    const raw = window.localStorage?.getItem(WEEKLY_OFFER_STORAGE_KEY);
    stored = (raw && (JSON.parse(raw) as Partial<WeeklyOfferCount> | null)) || {};
  } catch {
    // Unreadable counts as never shown.
  }
  const shownDays = Number(stored.shownDays) || 0;
  if (stored.day !== day) return { day, solves: 0, shownToday: false, shownDays };
  return {
    day,
    solves: Number(stored.solves) || 0,
    shownToday: stored.shownToday === true,
    shownDays,
  };
}

/** False when this browser keeps nothing. */
export function saveWeeklyOfferCount(count: WeeklyOfferCount): boolean {
  try {
    window.localStorage.setItem(WEEKLY_OFFER_STORAGE_KEY, JSON.stringify(count));
    return true;
  } catch {
    return false;
  }
}
