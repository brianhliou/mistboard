// The nightly fair-play scan (#1459). Once a day, over the last 24 hours, it
// looks for play no person produces and files each finding into the admin
// reports queue (/reports) for a person to judge. It never locks an account,
// hides a game or changes a rating: a finding is a report, nothing more.
// Decided 2026-12-20: control automation on the server; no player-run bot
// accounts.
//
// Three signals, each judged per account:
//   overlapping_games  3+ timed games live at the same moment.
//   fast_moves         median think time under 400 ms over 40+ of its own
//                      moves, in variants with no premove.
//   fast_puzzles       5+ puzzle solves under MIN_HUMAN_SESSION_SECONDS after
//                      the puzzle opened (the pace floor from #1457).
// Only signed-in seats are read: engines sit as engine-version participants,
// never as accounts, and accounts flagged stats_excluded_at (the operator's own
// and QA accounts) are left out, as every aggregate leaves them out.
import { randomUUID } from 'node:crypto';
import { FAIR_PLAY_PREMOVE_VARIANTS } from './fair-play-game-score.js';
import type { FairPlayMove } from './fair-play-summary.js';
import type { ScanReportInput, ScanSignal } from './persistence-player-reports.js';
import { MIN_HUMAN_SESSION_SECONDS } from './persistence-puzzle-quality.js';

export const SCAN_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Live games at one moment that no one person plays. Starting value, set
 * 2026-12-20 (#1459). */
export const OVERLAP_MIN_GAMES = 3;

/** Own moves the think-time median needs, and the median under which no
 * person sees the reply and clicks (the fast-reply line in
 * fair-play-game-score.ts). Starting values, set 2026-12-20 (#1459). */
export const FAST_MOVES_MIN = 40;
export const FAST_MOVES_MEDIAN_MS = 400;

/** Puzzle solves under the pace floor a night takes to report. One or two can
 * be a mate in one seen at a glance; five is a loop. Starting value, set
 * 2026-12-20 (#1459). */
export const FAST_PUZZLES_MIN = 5;

/** The opening is played from memory and a reply forced by the rules needs no
 * thought; neither says anything about how long the player thinks. */
const OPENING_PLIES = 10;

/** Games named in one report: enough to open a few, short enough to read. */
const REPORT_GAMES_MAX = 10;

export type ScanSeat = {
  gameId: string;
  variant: string;
  startedAt: Date;
  endedAt: Date;
  accountId: string;
  color: string;
  plyCount: number;
  /** Replayed moves, or null when the log was not read or cannot replay. */
  moves: FairPlayMove[] | null;
};

export type ScanPuzzlePace = {
  accountId: string;
  solves: number;
  fastSolves: number;
};

export type ScanFinding = Omit<ScanReportInput, 'id' | 'now'>;

/** Whether a seat's think times are read at all. */
export function thinkTimeVariant(variant: string): boolean {
  return !FAIR_PLAY_PREMOVE_VARIANTS.has(variant);
}

/** The most games live at one moment, and which. A game that ends at the
 * instant another starts does not overlap it. */
export function peakOverlap(seats: readonly ScanSeat[]): { count: number; gameIds: string[] } {
  const marks = seats.flatMap((seat) => [
    { at: seat.startedAt.getTime(), start: true, gameId: seat.gameId },
    { at: seat.endedAt.getTime(), start: false, gameId: seat.gameId },
  ]);
  // Ends before starts at the same instant.
  marks.sort((a, b) => a.at - b.at || Number(a.start) - Number(b.start));
  const live = new Set<string>();
  let best: string[] = [];
  for (const mark of marks) {
    if (mark.start) live.add(mark.gameId);
    else live.delete(mark.gameId);
    if (live.size > best.length) best = [...live];
  }
  return { count: best.length, gameIds: best };
}

/** The seat's own think times: its clock's loss on each of its moves past the
 * opening with more than one legal reply. */
export function seatThinkTimes(seat: ScanSeat): number[] {
  if (!seat.moves || !thinkTimeVariant(seat.variant)) return [];
  const color = moverColor(seat.color, seat.moves);
  const times: number[] = [];
  for (const [ply, move] of seat.moves.entries()) {
    if (ply < OPENING_PLIES || move.color !== color) continue;
    if (typeof move.spentMs !== 'number' || move.legalMoves.length <= 1) continue;
    times.push(move.spentMs);
  }
  return times;
}

/** Some older games store the first seat as 'white' where the moves say
 * 'red'; the first seat is the first mover. */
function moverColor(seatColor: string, moves: readonly FairPlayMove[]): string {
  if (seatColor !== 'white' || moves.some((move) => move.color === 'white')) return seatColor;
  return moves[0]?.color ?? seatColor;
}

export function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function utc(date: Date): string {
  return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/** Every finding in one night's inputs, at most one per account and signal. */
export function scanFindings(
  seats: readonly ScanSeat[],
  puzzles: readonly ScanPuzzlePace[],
): ScanFinding[] {
  const findings: ScanFinding[] = [];
  const byAccount = new Map<string, ScanSeat[]>();
  for (const seat of seats) {
    byAccount.set(seat.accountId, [...(byAccount.get(seat.accountId) ?? []), seat]);
  }
  for (const [accountId, own] of byAccount) {
    const overlap = peakOverlap(own);
    if (overlap.count >= OVERLAP_MIN_GAMES) {
      const inPeak = own.filter((seat) => overlap.gameIds.includes(seat.gameId));
      const from = new Date(Math.max(...inPeak.map((seat) => seat.startedAt.getTime())));
      findings.push({
        reportedId: accountId,
        signal: 'overlapping_games',
        details:
          `Nightly scan: ${overlap.count} timed games live at the same time, ` +
          `all of them in play at ${utc(from)}. ` +
          `A report to judge, not a verdict; nothing was locked or changed.`,
        gameIds: overlap.gameIds.slice(0, REPORT_GAMES_MAX),
      });
    }

    const timed = own
      .map((seat) => ({ seat, times: seatThinkTimes(seat) }))
      .filter((entry) => entry.times.length > 0);
    const times = timed.flatMap((entry) => entry.times);
    const typical = median(times);
    if (times.length >= FAST_MOVES_MIN && typical !== null && typical < FAST_MOVES_MEDIAN_MS) {
      const fastest = timed
        .map((entry) => ({ gameId: entry.seat.gameId, ms: median(entry.times)! }))
        .sort((a, b) => a.ms - b.ms);
      findings.push({
        reportedId: accountId,
        signal: 'fast_moves',
        details:
          `Nightly scan: median think time ${Math.round(typical)} ms over ${times.length} of ` +
          `its own moves in ${timed.length} game${timed.length === 1 ? '' : 's'} ` +
          `(variants with no premove; opening and forced moves left out). ` +
          `The line is ${FAST_MOVES_MEDIAN_MS} ms. A report to judge, not a verdict; ` +
          `nothing was locked or changed.`,
        gameIds: fastest.slice(0, REPORT_GAMES_MAX).map((entry) => entry.gameId),
      });
    }
  }
  for (const pace of puzzles) {
    if (pace.fastSolves < FAST_PUZZLES_MIN) continue;
    findings.push({
      reportedId: pace.accountId,
      signal: 'fast_puzzles',
      details:
        `Nightly scan: ${pace.fastSolves} of ${pace.solves} puzzle solves came under ` +
        `${MIN_HUMAN_SESSION_SECONDS} s after the puzzle opened. ` +
        `A report to judge, not a verdict; nothing was locked or changed.`,
      gameIds: [],
    });
  }
  return findings;
}

export type ScanDependencies = {
  /** Timed seats of signed-in, counted accounts in games that ended in the
   * window. `replay` says which seats need their moves read. */
  loadSeats: (
    since: Date,
    until: Date,
    replay: (seats: readonly ScanSeat[]) => Set<string>,
  ) => Promise<ScanSeat[]>;
  loadPuzzlePace: (since: Date, until: Date, minFast: number) => Promise<ScanPuzzlePace[]>;
  fileReport: (input: ScanReportInput) => Promise<boolean>;
};

export type ScanResult = {
  since: string;
  until: string;
  dryRun: boolean;
  seats: number;
  accounts: number;
  /** Findings by signal, filed or not. Counts only: the scheduled run prints
   * this to a public workflow log, so no account id or handle is in it. */
  found: Record<ScanSignal, number>;
  filed: number;
  alreadyOpen: number;
};

/** Accounts whose seats could reach FAST_MOVES_MIN own moves, so only their
 * logs are replayed. */
export function seatsToReplay(seats: readonly ScanSeat[]): Set<string> {
  const plies = new Map<string, number>();
  for (const seat of seats) {
    if (!thinkTimeVariant(seat.variant)) continue;
    plies.set(seat.accountId, (plies.get(seat.accountId) ?? 0) + seat.plyCount);
  }
  const keys = new Set<string>();
  for (const seat of seats) {
    if (!thinkTimeVariant(seat.variant)) continue;
    // Its own moves are half the plies, so fewer than twice the minimum can
    // never reach it.
    if ((plies.get(seat.accountId) ?? 0) >= 2 * FAST_MOVES_MIN) keys.add(seatKey(seat));
  }
  return keys;
}

export function seatKey(seat: Pick<ScanSeat, 'gameId' | 'color'>): string {
  return `${seat.gameId}\u0000${seat.color}`;
}

export async function runFairPlayNightlyScan(
  deps: ScanDependencies,
  options: { now: Date; dryRun: boolean },
): Promise<ScanResult> {
  const until = options.now;
  const since = new Date(until.getTime() - SCAN_WINDOW_MS);
  const seats = await deps.loadSeats(since, until, seatsToReplay);
  const puzzles = await deps.loadPuzzlePace(since, until, FAST_PUZZLES_MIN);
  const findings = scanFindings(seats, puzzles);
  const found: Record<ScanSignal, number> = {
    overlapping_games: 0,
    fast_moves: 0,
    fast_puzzles: 0,
  };
  let filed = 0;
  let alreadyOpen = 0;
  for (const finding of findings) {
    found[finding.signal] += 1;
    if (options.dryRun) continue;
    if (await deps.fileReport({ ...finding, id: randomUUID(), now: options.now })) filed += 1;
    else alreadyOpen += 1;
  }
  return {
    since: since.toISOString(),
    until: until.toISOString(),
    dryRun: options.dryRun,
    seats: seats.length,
    accounts: new Set(seats.map((seat) => seat.accountId)).size,
    found,
    filed,
    alreadyOpen,
  };
}
