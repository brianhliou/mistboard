// The rivalry page (#1428): two accounts' games against each other, read into
// a score, a running-score line, insight cards, top moments, top games and
// milestones. Pure: the route (routes/rivalry.ts) loads the rows and the boards;
// every decision about what a card says lives here so it is testable without
// Postgres.
//
// Seats. `a` is the account the URL names first (/@/a/vs/b) and `b` the other.
// Every outcome, score and series value is from a's side; the page turns that
// into "you" and "they" when the viewer is one of the two.
//
// Hidden information. A game row carries only what any finished game's list
// row carries (variant, pace, result, date, length). Analysis-derived numbers
// (accuracy, first mistake, swings) come only from perfect-information variants
// whose stored eval is the first seat's (ANALYSIS_VARIANTS). Moment boards are
// drawn by the route through the public share-card projection, so a face-down
// piece never gains an identity here.
//
// Small samples. An insight slice (a variant, a pace, an opening pairing) under
// MIN_SLICE_GAMES games is dropped here, so the page never shows a card built on
// two games.

import type { FinalBoard } from '@mistboard/board-render';
import {
  CHESS_SPEC_ID,
  gameAccuracy,
  moveJudgment,
  winPercent,
  XIANGQI_SPEC_ID,
} from '@mistboard/game';
import { type CrosstableSeat, crosstableSeatForColor } from './crosstable.js';
import type { FlairKey } from './flair.js';
import { GAME_TIME_CLASSES, type GameTimeClass } from './persistence-counted-games.js';
import type { RivalryAnalysisRow, RivalryGameRow } from './persistence-rivalry.js';
import type { PlayerTitle } from './persistence-titles.js';
import type { ProfileGameOpening } from './profile-game-openings.js';

export const MIN_SLICE_GAMES = 5;
export const RIVALRY_GAME_LIMIT = 100;
const TOP_GAMES = 3;
const MILESTONE_COUNTS = [10, 25, 50, 100, 250, 500, 1000] as const;
// A moment worth naming: a swing is a blunder by lila's bar, a comeback starts
// from a position the winner was losing.
const SWING_MIN_DROP = 15;
const COMEBACK_MAX_WIN = 25;
const STREAK_HEADLINE_MIN = 3;
// Analysis needs an eval for nearly every position to judge the game.
const ANALYSIS_MIN_COVERAGE = 0.9;

// Variants whose stored analysis is the first seat's eval with the first seat
// moving first: the only ones read for accuracy, mistakes and swings.
export const ANALYSIS_VARIANTS: ReadonlySet<string> = new Set([XIANGQI_SPEC_ID, CHESS_SPEC_ID]);

const FAST_CLASSES: ReadonlySet<GameTimeClass> = new Set(['bullet', 'blitz']);
const SLOW_CLASSES: ReadonlySet<GameTimeClass> = new Set(['rapid', 'classical', 'correspondence']);

export type RivalrySide = 'a' | 'b';
export type RivalryOutcome = RivalrySide | 'draw';

export type RivalryPlayer = {
  handle: string;
  displayName: string;
  title: PlayerTitle | null;
  flair: FlairKey | null;
};

export type RivalryScore = { a: number; b: number; draws: number; total: number };

export type RivalryAccuracy = { a: number; b: number };

export type RivalryGame = {
  roomId: string;
  variant: string;
  timeClass: GameTimeClass;
  outcome: RivalryOutcome;
  endedAt: string;
  plies: number;
  /** a's seat: 'white' is the first seat, whatever the variant calls it. */
  aSeat: CrosstableSeat | null;
  reviewUrl: string | null;
  accuracy: RivalryAccuracy | null;
};

export type RivalrySeriesPoint = { endedAt: string; diff: number };

export type RivalrySlice<K extends string = string> = { key: K } & RivalryScore;

export type RivalryOpeningSlice = RivalryScore & {
  /** Opening slug (xiangqi-opening-names.ts), named by red's first move. */
  opening: string;
  /** Who played red in these games. */
  red: RivalrySide;
};

export type RivalryFirstMistake = {
  /** Analysed games the card read. */
  games: number;
  /** Average move number of each player's first mistake, among the games they made one. */
  a: number | null;
  b: number | null;
  /** Games in which each made no mistake at all. */
  aClean: number;
  bClean: number;
};

export type RivalryMomentKind = 'swing' | 'comeback' | 'longest';

export type RivalryMoment = {
  kind: RivalryMomentKind;
  roomId: string;
  variant: string;
  endedAt: string;
  outcome: RivalryOutcome;
  aSeat: CrosstableSeat | null;
  /** The position the moment shows: after this many plies. */
  ply: number;
  /** Move number of that ply (two plies a move). */
  move: number;
  /** swing: who gave it away; comeback: who came back; longest: null. */
  by: RivalrySide | null;
  /** swing: win% points given up; comeback: the winner's lowest win%. */
  value: number | null;
  reviewUrl: string | null;
  board: FinalBoard | null;
};

export type RivalryTopGame = {
  roomId: string;
  variant: string;
  endedAt: string;
  outcome: RivalryOutcome;
  accuracy: RivalryAccuracy;
  reviewUrl: string | null;
};

export type RivalryMilestones = {
  games: number;
  variants: number;
  firstGameAt: string | null;
  longestStreak: { a: number; b: number };
  currentStreak: { who: RivalrySide; length: number } | null;
  /** The game that brought the count to each round number reached. */
  marks: Array<{ count: number; endedAt: string; roomId: string }>;
};

export type RivalryHeadline =
  | { kind: 'clock-split'; slow: RivalrySide; fast: RivalrySide }
  | { kind: 'variant-split'; a: string; b: string }
  | { kind: 'streak'; who: RivalrySide; length: number }
  | { kind: 'lead'; who: RivalrySide; margin: number }
  | { kind: 'level' };

export type RivalryResponse = {
  players: [RivalryPlayer, RivalryPlayer];
  viewerSide: RivalrySide | null;
  score: RivalryScore;
  firstGameAt: string | null;
  lastGameAt: string | null;
  /** Newest first, capped at RIVALRY_GAME_LIMIT; `score.total` is the whole count. */
  games: RivalryGame[];
  series: RivalrySeriesPoint[];
  byVariant: RivalrySlice[];
  byClock: RivalrySlice<GameTimeClass>[];
  openings: RivalryOpeningSlice[];
  firstMistake: RivalryFirstMistake | null;
  moments: RivalryMoment[];
  topGames: RivalryTopGame[];
  milestones: RivalryMilestones;
  headline: RivalryHeadline | null;
};

export type RivalryInput = {
  players: [RivalryPlayer, RivalryPlayer];
  viewerSide: RivalrySide | null;
  /** Oldest first. */
  games: readonly RivalryGameRow[];
  analyses: ReadonlyMap<string, RivalryAnalysisRow>;
  openings: ReadonlyMap<string, ProfileGameOpening | undefined>;
  reviewUrl: (roomId: string, variant: string) => string | null;
};

/** One analysed game, from the first seat's side. */
export type GameAnalysisSummary = {
  accuracy: { first: number; second: number };
  /** Ply of each seat's first mistake (or blunder); null when none. */
  firstMistake: { first: number | null; second: number | null };
  /** The single largest win% drop, by the seat that made it. */
  biggestDrop: { ply: number; seat: 'first' | 'second'; drop: number } | null;
  /** Each seat's lowest win% (its own side), with the ply it stood there. */
  low: { first: { ply: number; win: number }; second: { ply: number; win: number } };
};

/** Judge one game from its stored analysis; null when the evals do not cover it. */
export function summarizeGameAnalysis(
  plies: readonly { ply: number; cp: number | null; mate: number | null }[],
  engineId: string,
  plyCount: number,
): GameAnalysisSummary | null {
  if (plyCount < 2) return null;
  const byPly = new Map(plies.map((row) => [row.ply, row]));
  let covered = 0;
  for (let ply = 0; ply <= plyCount; ply += 1) if (byPly.has(ply)) covered += 1;
  if (covered / (plyCount + 1) < ANALYSIS_MIN_COVERAGE || !byPly.has(0)) return null;
  // First-seat win% after each ply; a missing row repeats the one before.
  const firstWins: number[] = [];
  for (let ply = 0; ply <= plyCount; ply += 1) {
    const row = byPly.get(ply);
    firstWins.push(row ? winPercent(row.cp, row.mate, engineId) : (firstWins[ply - 1] ?? 50));
  }
  const accuracy = gameAccuracy(firstWins);
  const firstMistake: GameAnalysisSummary['firstMistake'] = { first: null, second: null };
  let biggestDrop: GameAnalysisSummary['biggestDrop'] = null;
  const low = {
    first: { ply: 0, win: firstWins[0]! },
    second: { ply: 0, win: 100 - firstWins[0]! },
  };
  for (let ply = 1; ply <= plyCount; ply += 1) {
    const seat = ply % 2 === 1 ? 'first' : 'second';
    const pov = (win: number) => (seat === 'first' ? win : 100 - win);
    const before = pov(firstWins[ply - 1]!);
    const after = pov(firstWins[ply]!);
    const judgment = moveJudgment(before, after);
    if ((judgment === 'mistake' || judgment === 'blunder') && firstMistake[seat] === null) {
      firstMistake[seat] = ply;
    }
    const drop = before - after;
    if (drop > 0 && (!biggestDrop || drop > biggestDrop.drop)) biggestDrop = { ply, seat, drop };
    const firstWin = firstWins[ply]!;
    if (firstWin < low.first.win) low.first = { ply, win: firstWin };
    if (100 - firstWin < low.second.win) low.second = { ply, win: 100 - firstWin };
  }
  return { accuracy, firstMistake, biggestDrop, low };
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function moveOf(ply: number): number {
  return Math.max(1, Math.ceil(ply / 2));
}

function outcomeOf(row: RivalryGameRow): RivalryOutcome {
  return row.winner ?? 'draw';
}

function emptyScore(): RivalryScore {
  return { a: 0, b: 0, draws: 0, total: 0 };
}

function tally(score: RivalryScore, outcome: RivalryOutcome): void {
  score.total += 1;
  if (outcome === 'draw') score.draws += 1;
  else score[outcome] += 1;
}

/** a's points minus b's, a draw worth half to each. */
function margin(score: RivalryScore): number {
  return score.a - score.b;
}

function leaderOf(score: RivalryScore): RivalrySide | null {
  const lead = margin(score);
  return lead > 0 ? 'a' : lead < 0 ? 'b' : null;
}

type Judged = {
  row: RivalryGameRow;
  aSeat: CrosstableSeat | null;
  summary: GameAnalysisSummary;
  /** Which of a and b held the first seat. */
  first: RivalrySide;
};

function sideOfSeat(first: RivalrySide, seat: 'first' | 'second'): RivalrySide {
  if (seat === 'first') return first;
  return first === 'a' ? 'b' : 'a';
}

function accuracyFor(judged: Judged): RivalryAccuracy {
  const { first, second } = judged.summary.accuracy;
  return judged.first === 'a'
    ? { a: round1(first), b: round1(second) }
    : { a: round1(second), b: round1(first) };
}

export function buildRivalry(input: RivalryInput): RivalryResponse {
  const { games: rows } = input;
  const score = emptyScore();
  const series: RivalrySeriesPoint[] = [];
  const variants = new Map<string, RivalryScore>();
  const clocks = new Map<GameTimeClass, RivalryScore>();
  const openingSlices = new Map<string, RivalryOpeningSlice>();
  const judged = new Map<string, Judged>();
  let diff = 0;

  for (const row of rows) {
    const outcome = outcomeOf(row);
    tally(score, outcome);
    if (outcome === 'a') diff += 1;
    else if (outcome === 'b') diff -= 1;
    series.push({ endedAt: row.endedAt.toISOString(), diff });
    const variantScore = variants.get(row.variant) ?? emptyScore();
    tally(variantScore, outcome);
    variants.set(row.variant, variantScore);
    const clockScore = clocks.get(row.timeClass) ?? emptyScore();
    tally(clockScore, outcome);
    clocks.set(row.timeClass, clockScore);

    const opening = row.variant === XIANGQI_SPEC_ID ? input.openings.get(row.roomId) : undefined;
    if (opening?.name && (row.aColor === 'red' || row.aColor === 'black')) {
      const red: RivalrySide = row.aColor === 'red' ? 'a' : 'b';
      const key = `${opening.name}|${red}`;
      const slice = openingSlices.get(key) ?? { opening: opening.name, red, ...emptyScore() };
      tally(slice, outcome);
      openingSlices.set(key, slice);
    }

    const aSeat = crosstableSeatForColor(row.variant, row.aColor);
    const analysis = input.analyses.get(row.roomId);
    if (analysis && aSeat && ANALYSIS_VARIANTS.has(row.variant)) {
      const summary = summarizeGameAnalysis(analysis.plies, analysis.engineId, row.plyCount);
      if (summary) {
        judged.set(row.roomId, { row, aSeat, summary, first: aSeat === 'white' ? 'a' : 'b' });
      }
    }
  }

  const gameOf = (row: RivalryGameRow): RivalryGame => {
    const judgedGame = judged.get(row.roomId);
    return {
      roomId: row.roomId,
      variant: row.variant,
      timeClass: row.timeClass,
      outcome: outcomeOf(row),
      endedAt: row.endedAt.toISOString(),
      plies: row.plyCount,
      aSeat: crosstableSeatForColor(row.variant, row.aColor),
      reviewUrl: input.reviewUrl(row.roomId, row.variant),
      accuracy: judgedGame ? accuracyFor(judgedGame) : null,
    };
  };

  const enough = (slice: RivalryScore) => slice.total >= MIN_SLICE_GAMES;
  const byVariant = [...variants]
    .map(([key, slice]) => ({ key, ...slice }))
    .filter(enough)
    .sort((x, y) => y.total - x.total || x.key.localeCompare(y.key));
  const byClock = GAME_TIME_CLASSES.flatMap((key) => {
    const slice = clocks.get(key);
    return slice && enough(slice) ? [{ key, ...slice }] : [];
  });
  const openings = [...openingSlices.values()]
    .filter(enough)
    .sort(
      (x, y) =>
        y.total - x.total || x.opening.localeCompare(y.opening) || x.red.localeCompare(y.red),
    );

  const milestones = buildMilestones(rows);
  return {
    players: input.players,
    viewerSide: input.viewerSide,
    score,
    firstGameAt: rows[0]?.endedAt.toISOString() ?? null,
    lastGameAt: rows.at(-1)?.endedAt.toISOString() ?? null,
    games: rows.slice(-RIVALRY_GAME_LIMIT).reverse().map(gameOf),
    series,
    byVariant,
    byClock,
    openings,
    firstMistake: buildFirstMistake([...judged.values()]),
    moments: buildMoments(rows, judged, input.reviewUrl),
    topGames: buildTopGames([...judged.values()], input.reviewUrl),
    milestones,
    headline: buildHeadline(score, clocks, byVariant, milestones.currentStreak),
  };
}

function buildFirstMistake(judged: readonly Judged[]): RivalryFirstMistake | null {
  if (judged.length < MIN_SLICE_GAMES) return null;
  const moves: Record<RivalrySide, number[]> = { a: [], b: [] };
  for (const game of judged) {
    for (const seat of ['first', 'second'] as const) {
      const ply = game.summary.firstMistake[seat];
      if (ply !== null) moves[sideOfSeat(game.first, seat)].push(moveOf(ply));
    }
  }
  const average = (list: number[]) =>
    list.length > 0 ? round1(list.reduce((sum, move) => sum + move, 0) / list.length) : null;
  return {
    games: judged.length,
    a: average(moves.a),
    b: average(moves.b),
    aClean: judged.length - moves.a.length,
    bClean: judged.length - moves.b.length,
  };
}

// Up to three moments, each a different game where possible: the biggest swing,
// the deepest comeback, the longest game. Ties go to the newer game.
function buildMoments(
  rows: readonly RivalryGameRow[],
  judged: ReadonlyMap<string, Judged>,
  reviewUrl: RivalryInput['reviewUrl'],
): RivalryMoment[] {
  const moments: RivalryMoment[] = [];
  const used = new Set<string>();
  const moment = (
    kind: RivalryMomentKind,
    row: RivalryGameRow,
    ply: number,
    by: RivalrySide | null,
    value: number | null,
  ): RivalryMoment => {
    const base = reviewUrl(row.roomId, row.variant);
    return {
      kind,
      roomId: row.roomId,
      variant: row.variant,
      endedAt: row.endedAt.toISOString(),
      outcome: outcomeOf(row),
      aSeat: crosstableSeatForColor(row.variant, row.aColor),
      ply,
      move: moveOf(ply),
      by,
      value: value === null ? null : Math.round(value),
      reviewUrl: base && ply > 0 ? `${base}?ply=${ply}` : base,
      board: null,
    };
  };

  let swing: Judged | null = null;
  for (const game of judged.values()) {
    const drop = game.summary.biggestDrop;
    if (!drop || drop.drop < SWING_MIN_DROP) continue;
    if (!swing || drop.drop >= (swing.summary.biggestDrop?.drop ?? 0)) swing = game;
  }
  if (swing?.summary.biggestDrop) {
    const drop = swing.summary.biggestDrop;
    moments.push(
      moment('swing', swing.row, drop.ply, sideOfSeat(swing.first, drop.seat), drop.drop),
    );
    used.add(swing.row.roomId);
  }

  let comeback: { game: Judged; ply: number; win: number; winner: RivalrySide } | null = null;
  for (const game of judged.values()) {
    const winner = game.row.winner;
    if (!winner || used.has(game.row.roomId)) continue;
    const seat = winner === game.first ? 'first' : 'second';
    const low = game.summary.low[seat];
    if (low.win > COMEBACK_MAX_WIN) continue;
    if (!comeback || low.win <= comeback.win)
      comeback = { game, ply: low.ply, win: low.win, winner };
  }
  if (comeback) {
    moments.push(
      moment('comeback', comeback.game.row, comeback.ply, comeback.winner, comeback.win),
    );
    used.add(comeback.game.row.roomId);
  }

  let longest: RivalryGameRow | null = null;
  for (const row of rows) {
    if (used.has(row.roomId)) continue;
    if (!longest || row.plyCount >= longest.plyCount) longest = row;
  }
  if (longest) moments.push(moment('longest', longest, longest.plyCount, null, longest.plyCount));
  return moments;
}

// The best-played games: both players' accuracy averaged, highest first.
function buildTopGames(
  judged: readonly Judged[],
  reviewUrl: RivalryInput['reviewUrl'],
): RivalryTopGame[] {
  return judged
    .map((game) => ({ game, accuracy: accuracyFor(game) }))
    .sort(
      (x, y) =>
        y.accuracy.a + y.accuracy.b - (x.accuracy.a + x.accuracy.b) ||
        y.game.row.endedAt.getTime() - x.game.row.endedAt.getTime(),
    )
    .slice(0, TOP_GAMES)
    .map(({ game, accuracy }) => ({
      roomId: game.row.roomId,
      variant: game.row.variant,
      endedAt: game.row.endedAt.toISOString(),
      outcome: outcomeOf(game.row),
      accuracy,
      reviewUrl: reviewUrl(game.row.roomId, game.row.variant),
    }));
}

function buildMilestones(rows: readonly RivalryGameRow[]): RivalryMilestones {
  const longestStreak = { a: 0, b: 0 };
  let current: { who: RivalrySide; length: number } | null = null;
  const marks: RivalryMilestones['marks'] = [];
  rows.forEach((row, index) => {
    const count = index + 1;
    if ((MILESTONE_COUNTS as readonly number[]).includes(count)) {
      marks.push({ count, endedAt: row.endedAt.toISOString(), roomId: row.roomId });
    }
    const winner = row.winner;
    if (!winner) {
      current = null;
      return;
    }
    current =
      current?.who === winner
        ? { who: winner, length: current.length + 1 }
        : { who: winner, length: 1 };
    longestStreak[winner] = Math.max(longestStreak[winner], current.length);
  });
  return {
    games: rows.length,
    variants: new Set(rows.map((row) => row.variant)).size,
    firstGameAt: rows[0]?.endedAt.toISOString() ?? null,
    longestStreak,
    currentStreak: current,
    marks,
  };
}

// One line from the cards, the most specific that holds: a split by pace, then
// a split by game, then a running streak, then who leads.
function buildHeadline(
  score: RivalryScore,
  clocks: ReadonlyMap<GameTimeClass, RivalryScore>,
  byVariant: readonly RivalrySlice[],
  streak: RivalryMilestones['currentStreak'],
): RivalryHeadline | null {
  if (score.total === 0) return null;
  if (score.total >= MIN_SLICE_GAMES) {
    const fast = emptyScore();
    const slow = emptyScore();
    for (const [timeClass, slice] of clocks) {
      const into = FAST_CLASSES.has(timeClass) ? fast : SLOW_CLASSES.has(timeClass) ? slow : null;
      if (!into) continue;
      into.a += slice.a;
      into.b += slice.b;
      into.draws += slice.draws;
      into.total += slice.total;
    }
    const fastLeader = enoughLeader(fast);
    const slowLeader = enoughLeader(slow);
    if (fastLeader && slowLeader && fastLeader !== slowLeader) {
      return { kind: 'clock-split', slow: slowLeader, fast: fastLeader };
    }
    const best = (side: RivalrySide) =>
      byVariant
        .filter((slice) => leaderOf(slice) === side)
        .sort((x, y) => Math.abs(margin(y)) - Math.abs(margin(x)))[0];
    const aBest = best('a');
    const bBest = best('b');
    if (aBest && bBest) return { kind: 'variant-split', a: aBest.key, b: bBest.key };
  }
  if (streak && streak.length >= STREAK_HEADLINE_MIN) {
    return { kind: 'streak', who: streak.who, length: streak.length };
  }
  const leader = leaderOf(score);
  return leader
    ? { kind: 'lead', who: leader, margin: Math.abs(margin(score)) }
    : { kind: 'level' };
}

function enoughLeader(score: RivalryScore): RivalrySide | null {
  return score.total >= MIN_SLICE_GAMES ? leaderOf(score) : null;
}
