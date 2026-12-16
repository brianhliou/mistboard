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
  /** Repetition draws whose final cycle was a one-sided perpetual chase under
   *  the WXF rules, so the chaser would have lost. */
  chaseWouldLose: number;
  /** Repetition draws still waiting on a ruling, counted neither way. The prose
   *  says "N, possibly N+u" while this is above zero. */
  chaseUndecided: number;
  /** Of chaseWouldLose, the games where a person playing a bot, and behind, chased. */
  chaseByPersonAgainstBot: number;
  /** Of chaseWouldLose, the games where the bot chased the person. */
  chaseByBot: number;
  /** Of the person's chases, those that chased a chariot or cannon with a horse. */
  chaseByHorse: number;
  /** How far behind the chasing people were, in centipawns by Pikafish, least and most. */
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
  chaseWouldLose: 5,
  // The one open draw (xq_3ac18e2c: a chariot that blocks a cannon's check and
  // attacks the cannon) was ruled a draw on Mistboard on 2026-12-15: a move
  // that answers a check is never a chase. It stays out of chaseWouldLose.
  chaseUndecided: 0,
  chaseByPersonAgainstBot: 4,
  chaseByBot: 1,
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

/** The chase count as the prose prints it, with any undecided games as an upper
 *  bound: "5" or "5, possibly 6,". The trailing comma closes the aside. */
export function chaseFlipCount(r: XiangqiRepetitionRecord): string {
  if (r.chaseUndecided === 0) return count(r.chaseWouldLose);
  return `${count(r.chaseWouldLose)}, possibly ${count(r.chaseWouldLose + r.chaseUndecided)},`;
}

/** Centipawns as pawns to one decimal: 263 -> "2.6". */
export const pawns = (cp: number): string => (cp / 100).toFixed(1);
