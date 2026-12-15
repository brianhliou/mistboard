// How repetition endings go on Mistboard, for the perpetual check and chase
// article. Read from the production database on 2026-12-15: counted finished
// games of standard xiangqi (a person against a bot or against another person,
// test accounts excluded), replayed move by move with the game kernel. The
// article reads every number from here; xiangqi-perpetual-check-and-chase.test.ts
// fails if its prose and this record disagree.

export type XiangqiRepetitionRecord = {
  /** The day the numbers were read. */
  readOn: string;
  finishedGames: number;
  humanVsBot: number;
  humanVsHuman: number;
  /** Games that ended in a draw by threefold repetition. */
  repetitionDraws: number;
  /** Games a side lost for perpetual check (the referee's existing rule). */
  perpetualCheckLosses: number;
  /** Repetition draws whose final cycle was a perpetual check by one side. */
  drawsHidingPerpetualCheck: number;
  /** Rated games that ended by repetition or perpetual check. */
  ratedRepetitionEndings: number;
  /** Repetition draws whose final cycle was a one-sided perpetual chase. */
  chaseWouldLose: number;
  /** Of those, the games where the chaser was a person playing a bot. */
  chaseByPersonAgainstBot: number;
  /** Of those, the games where the chaser chased a chariot or cannon with a horse. */
  chaseByHorse: number;
  /** How far behind the chasers were, in centipawns by Pikafish, best and worst. */
  chaserBehindCentipawns: readonly [number, number];
};

export const XIANGQI_REPETITION_RECORD: XiangqiRepetitionRecord = {
  readOn: '2026-12-15',
  finishedGames: 4872,
  humanVsBot: 4597,
  humanVsHuman: 275,
  repetitionDraws: 47,
  perpetualCheckLosses: 24,
  drawsHidingPerpetualCheck: 0,
  ratedRepetitionEndings: 0,
  chaseWouldLose: 4,
  chaseByPersonAgainstBot: 4,
  chaseByHorse: 4,
  chaserBehindCentipawns: [263, 552],
};

/** "December 2026", for the as-of line. */
export function repetitionRecordAsOf(r: XiangqiRepetitionRecord): string {
  return new Date(`${r.readOn}T00:00:00Z`).toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** A count as the article prints it: 4,872. */
export const count = (n: number): string => n.toLocaleString('en-US');

/** Centipawns as pawns to one decimal: 263 -> "2.6". */
export const pawns = (cp: number): string => (cp / 100).toFixed(1);
