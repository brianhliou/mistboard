// Descriptive evidence only: no flags, thresholds for sanctions or engine work.
// Nothing here marks an account; a person reads it and decides.
import { winPercent } from '@mistboard/game';
import { moveTimeSamples, summarizeMoveTimes } from './fair-play-move-times.js';
import type { StoredPlyEval } from './persistence-game-analysis.js';
import type { RatingTimeClass } from './rating-buckets.js';

export const FAIR_PLAY_ANALYZED_GAME_LIMIT = 40;

/** Below either of these a group's figures say nothing: one strong short game
 * matches an engine by chance. Starting values, set 2026-12-11. */
export const FAIR_PLAY_MIN_GAMES = 5;
export const FAIR_PLAY_MIN_CHECKED = 100;
const GROUP_MINIMUM = { games: FAIR_PLAY_MIN_GAMES, samples: FAIR_PLAY_MIN_CHECKED };
/** The same for a single game set beside the player's others. */
export const FAIR_PLAY_MIN_GAME_CHECKED = 20;

export type FairPlayMove = {
  color: string;
  uci: string;
  legalMoves: readonly string[];
  /** Thinking time on the clock; null or absent when the clock did not run. */
  spentMs?: number | null;
  /** The move takes the piece the opponent just moved. */
  takesLastMoved?: boolean;
};

export type FairPlaySummaryGame = {
  roomId: string;
  variant: string;
  timeClass: RatingTimeClass | null;
  rating: number | null;
  playerColor: string;
  endedAt: string;
  engineId: string | null;
  depth: number | null;
  analysis: readonly StoredPlyEval[] | null;
  moves: readonly FairPlayMove[] | null;
};

function emptyTotals() {
  return {
    topMoveMatch: { matches: 0, samples: 0, rate: null as number | null },
    // In points of win chance, 0 to 100, so every game reads on one scale.
    averageLoss: { total: 0, samples: 0, points: null as number | null },
    skipped: { opening: 0, forced: 0, decided: 0, unavailable: 0 },
  };
}

type Totals = ReturnType<typeof emptyTotals>;

function finish(totals: Totals): Totals {
  const { topMoveMatch: match, averageLoss: loss } = totals;
  match.rate = match.samples ? match.matches / match.samples : null;
  loss.points = loss.samples ? loss.total / loss.samples : null;
  return totals;
}

function add(target: Totals, source: Totals): void {
  target.topMoveMatch.matches += source.topMoveMatch.matches;
  target.topMoveMatch.samples += source.topMoveMatch.samples;
  target.averageLoss.total += source.averageLoss.total;
  target.averageLoss.samples += source.averageLoss.samples;
  for (const key of ['opening', 'forced', 'decided', 'unavailable'] as const) {
    target.skipped[key] += source.skipped[key];
  }
}

/** A position is decided when either side's win chance reaches what +5.00 means
 * on the default curve, about 86%. Engines score on different scales (500 is a
 * 75% win chance in Go and near certain in Chinese Checkers), so the cutoff is
 * a win chance and never a raw score. */
const DECIDED_WIN_PERCENT = winPercent(500, null);

function isDecided(row: StoredPlyEval, engineId: string | null): boolean {
  if (row.mate !== null) return true;
  return row.cp !== null && winPercent(Math.abs(row.cp), null, engineId) >= DECIDED_WIN_PERCENT;
}

/** Win chance for the side the stored score favours when positive. Bounded, so
 * one blunder into mate cannot swamp an account's average loss. */
function score(row: StoredPlyEval | undefined, engineId: string | null): number | null {
  if (!row || row.unstable) return null;
  if (row.mate !== null && Number.isFinite(row.mate)) return row.mate >= 0 ? 100 : 0;
  if (row.cp === null || !Number.isFinite(row.cp)) return null;
  return winPercent(row.cp, null, engineId);
}

/** The seat a positive stored score favours: the first to move. Flip games stay
 * on the Red SEAT even when that seat binds black pieces. */
export function fairPlayPositiveColor(variant: string): string {
  if (variant === 'gomoku' || variant === 'go') return 'black';
  return variant === 'dark-chess' ? 'white' : 'red';
}

export function summarizeFairPlayGame(game: FairPlaySummaryGame) {
  const account = emptyTotals();
  const opponents = emptyTotals();
  const positiveColor = fairPlayPositiveColor(game.variant);
  const analysisStatus = !game.analysis ? 'missing' : !game.moves ? 'unavailable' : 'ready';
  if (game.analysis && game.moves) {
    const byPly = new Map(game.analysis.map((row) => [row.ply, row]));
    game.moves.forEach((move, index) => {
      const totals = move.color === game.playerColor ? account : opponents;
      const before = byPly.get(index);
      const after = byPly.get(index + 1);
      if (index < 10) {
        totals.skipped.opening++;
      } else if (move.legalMoves.length <= 1) {
        totals.skipped.forced++;
      } else if (before && isDecided(before, game.engineId)) {
        totals.skipped.decided++;
      } else if (score(before, game.engineId) === null || before?.unstable || after?.unstable) {
        totals.skipped.unavailable++;
      } else {
        if (before?.best && move.legalMoves.includes(before.best)) {
          totals.topMoveMatch.samples++;
          if (move.uci === before.best) totals.topMoveMatch.matches++;
        }
        const afterScore = score(after, game.engineId);
        if (afterScore !== null) {
          const sign = move.color === positiveColor ? 1 : -1;
          const loss =
            move.uci === before?.best
              ? 0
              : Math.max(0, sign * (score(before, game.engineId)! - afterScore));
          totals.averageLoss.samples++;
          totals.averageLoss.total += loss;
        }
      }
    });
  }
  return {
    roomId: game.roomId,
    variant: game.variant,
    timeClass: game.timeClass,
    endedAt: game.endedAt,
    engineId: game.engineId,
    depth: game.depth,
    analysisStatus,
    account: finish(account),
    opponents: finish(opponents),
  };
}

type Range = { low: number; high: number } | null;

/** Two-sided 95% Student t quantile, for the few games a group usually has. */
function tQuantile(df: number): number {
  const z = 1.96;
  return z + (z ** 3 + z) / (4 * df) + (5 * z ** 5 + 16 * z ** 3 + 3 * z) / (96 * df ** 2);
}

/** Where the true figure plausibly lies (95%). The moves of one game rise and
 * fall together, so the spread is taken between games, not between moves. */
function rangeAcrossGames(parts: readonly { sum: number; samples: number }[]): Range {
  const used = parts.filter((part) => part.samples > 0);
  if (used.length < 2) return null;
  const samples = used.reduce((total, part) => total + part.samples, 0);
  const rate = used.reduce((total, part) => total + part.sum, 0) / samples;
  const squares = used.reduce((t, part) => t + (part.sum - rate * part.samples) ** 2, 0);
  const games = used.length;
  const error = Math.sqrt((games / (games - 1)) * squares) / samples;
  const reach = tQuantile(games - 1) * error;
  return { low: Math.max(0, rate - reach), high: rate + reach };
}

/** Wilson 95% range of a share, which stays honest at 0% and 100%. */
function wilsonRange(matches: number, samples: number): Range {
  if (samples === 0) return null;
  const z2 = 1.96 ** 2;
  const rate = matches / samples;
  const middle = (rate + z2 / (2 * samples)) / (1 + z2 / samples);
  const reach =
    (1.96 * Math.sqrt((rate * (1 - rate)) / samples + z2 / (4 * samples ** 2))) /
    (1 + z2 / samples);
  return { low: Math.max(0, middle - reach), high: Math.min(1, middle + reach) };
}

/** The likely ranges of one side's two figures over a group's games. A match
 * rate takes the wider of the two ranges: identical games have no spread. */
function likelyRanges(games: readonly Totals[]): { topMoveMatch: Range; averageLoss: Range } {
  const matches = games.reduce((total, game) => total + game.topMoveMatch.matches, 0);
  const samples = games.reduce((total, game) => total + game.topMoveMatch.samples, 0);
  const share = wilsonRange(matches, samples);
  const across = rangeAcrossGames(
    games.map(({ topMoveMatch: match }) => ({ sum: match.matches, samples: match.samples })),
  );
  return {
    topMoveMatch:
      share && across
        ? {
            low: Math.min(share.low, across.low),
            high: Math.min(1, Math.max(share.high, across.high)),
          }
        : share,
    averageLoss: rangeAcrossGames(
      games.map(({ averageLoss: loss }) => ({ sum: loss.total, samples: loss.samples })),
    ),
  };
}

/** Whether one side's figures rest on enough games and moves to be read. */
function readable(games: readonly Totals[]): boolean {
  const checked = games.map((game) => game.topMoveMatch.samples);
  return (
    checked.filter((samples) => samples > 0).length >= FAIR_PLAY_MIN_GAMES &&
    checked.reduce((total, samples) => total + samples, 0) >= FAIR_PLAY_MIN_CHECKED
  );
}

function total(games: readonly Totals[]): Totals {
  const totals = emptyTotals();
  for (const game of games) add(totals, game);
  return finish(totals);
}

export function summarizeFairPlayAccount(
  accountId: string,
  inputs: readonly FairPlaySummaryGame[],
) {
  const games = inputs.map(summarizeFairPlayGame);
  const times = new Map(games.map((game, index) => [game, moveTimeSamples(inputs[index]!)]));
  const keyOf = (game: (typeof games)[number]) => JSON.stringify([game.variant, game.timeClass]);
  const members = new Map<string, (typeof games)[number][]>();
  const account = emptyTotals();
  const opponents = emptyTotals();
  const groups = new Map<
    string,
    {
      variant: string;
      timeClass: RatingTimeClass | null;
      rating: number | null;
      games: number;
      analyzedGames: number;
      missingAnalysisGames: number;
      account: Totals;
      opponents: Totals;
    }
  >();
  for (const [index, game] of games.entries()) {
    const key = keyOf(game);
    members.set(key, [...(members.get(key) ?? []), game]);
    let group = groups.get(key);
    if (!group) {
      group = {
        variant: game.variant,
        timeClass: game.timeClass,
        rating: inputs[index]!.rating,
        games: 0,
        analyzedGames: 0,
        missingAnalysisGames: 0,
        account: emptyTotals(),
        opponents: emptyTotals(),
      };
      groups.set(key, group);
    }
    group.games++;
    if (game.analysisStatus === 'missing') group.missingAnalysisGames++;
    else group.analyzedGames++;
    add(group.account, game.account);
    add(group.opponents, game.opponents);
    add(account, game.account);
    add(opponents, game.opponents);
  }
  return {
    accountId,
    analyzedGameLimit: FAIR_PLAY_ANALYZED_GAME_LIMIT,
    gamesConsidered: games.length,
    analyzedGames: games.filter((game) => game.analysisStatus !== 'missing').length,
    missingAnalysisGameCount: games.filter((game) => game.analysisStatus === 'missing').length,
    missingAnalysisGames: games
      .filter((game) => game.analysisStatus === 'missing')
      .map((game) => game.roomId),
    unavailableGames: games
      .filter((game) => game.analysisStatus === 'unavailable')
      .map((game) => game.roomId),
    account: finish(account),
    opponents: finish(opponents),
    minimum: {
      games: FAIR_PLAY_MIN_GAMES,
      checked: FAIR_PLAY_MIN_CHECKED,
      gameChecked: FAIR_PLAY_MIN_GAME_CHECKED,
    },
    groups: [...groups].map(([key, group]) => {
      const own = members.get(key)!.map((game) => game.account);
      const theirs = members.get(key)!.map((game) => game.opponents);
      const timed = members.get(key)!.map((game) => times.get(game)!);
      return {
        ...group,
        account: finish(group.account),
        opponents: finish(group.opponents),
        enoughData: { account: readable(own), opponents: readable(theirs) },
        likelyRange: { account: likelyRanges(own), opponents: likelyRanges(theirs) },
        // Null for correspondence, where the time between moves is not thought.
        moveTimes:
          group.timeClass === 'correspondence'
            ? null
            : {
                account: summarizeMoveTimes(
                  timed.map((side) => side.account),
                  GROUP_MINIMUM,
                ),
                opponents: summarizeMoveTimes(
                  timed.map((side) => side.opponents),
                  GROUP_MINIMUM,
                ),
              },
      };
    }),
    // Each game beside the same player's others at the same game and time
    // control, so one unusual game stands out as one game.
    games: games.map((game) => {
      const others = members
        .get(keyOf(game))!
        .filter((other) => other !== game)
        .map((other) => other.account);
      return {
        ...game,
        enoughData: game.account.topMoveMatch.samples >= FAIR_PLAY_MIN_GAME_CHECKED,
        otherGames: { ...total(others), enoughData: readable(others) },
        moveTimes:
          game.timeClass === 'correspondence'
            ? null
            : summarizeMoveTimes([times.get(game)!.account], {
                games: 1,
                samples: FAIR_PLAY_MIN_GAME_CHECKED,
              }),
      };
    }),
  };
}
