// Every number the Misty memory post states, with where it came from. The
// post's prose is typed by hand; misty-memory.test.ts fails when it states a
// number this module does not hold, so a changed number is changed here first.
//
// Source records (all public):
//   PR   = brianhliou/misty#18, "Belief store memory fixes and a memory bench
//          (Fan W.)", merged 2026-11-29. It carries fwanggg/misty #1-#4 unchanged.
//   FW1  = fwanggg/misty#1 (the bench), FW2 = #2 (fix 1), FW4 = #4 (fix 3,
//          results with all three fixes on).
//   CODE = mistboard-engine fow_rust/src/lib.rs at the merged commit.

/** The four heaviest bench games, peak resident memory in MB before and after
 *  all three fixes. FW4 results table ("orig" and "allfix" columns). */
export const HEAVY_GAMES: readonly { seed: number; beforeMb: number; afterMb: number }[] = [
  { seed: 1, beforeMb: 3_776, afterMb: 817 }, // FW4 table, seed 1
  { seed: 17, beforeMb: 3_235, afterMb: 663 }, // FW4 table, seed 17
  { seed: 20, beforeMb: 5_954, afterMb: 889 }, // FW4 table, seed 20
  { seed: 25, beforeMb: 7_017, afterMb: 937 }, // FW4 table, seed 25; summary line "max peak RSS 7016.5 MB ... 937.1 MB"
];

export const MISTY_MEMORY = {
  /** Heaviest game before, MB. FW4 seed 25 (7016.5 MB rounded). */
  heaviestBeforeMb: 7_017,
  /** Heaviest game after, MB. FW4 seed 25 (937.1 MB rounded). */
  heaviestAfterMb: 937,
  /** The headline "about 7 GB": 7,017 MB rounded to whole GB. */
  headlineBeforeGb: 7,
  /** The headline "under 1 GB": every after value in HEAVY_GAMES is below 1,000 MB. */
  headlineAfterUnderGb: 1,
  /** The memory budget for the fog bots' server, GB. /blog/fog-future ("stays under 8 GB of memory in its deepest games"). */
  budgetGb: 8,
  /** Games in the bench, one per fixed seed. FW1 "28 seeds". */
  benchGames: 28,
  /** Memory of the VM the bench ran on, GB. FW1 "8 GB VM, 4 vCPU". */
  benchVmGb: 8,
  /** Games that stayed small. FW1: the other 24 peaked between 70 MB and 1.7 GB. */
  smallGames: 24,
  smallLowMb: 70,
  smallHighGb: 1.7,
  /** The four heavy games all went past this many GB. FW1: lowest of them 3,235 MB. */
  heavyFloorGb: 3,
  /** Peak memory was read this often, seconds. FW1 "reads VmHWM every 0.2 s". */
  sampleEverySeconds: 0.2,
  /** Misty release the bench plays. FW1 "Misty v1.6". */
  mistyVersion: '1.6',
  /** Fog Chess belief cap, millions of positions. /blog/fog-future (16 million in Fog Chess). */
  capMillions: 16,
  /** Before fix 1 the list could grow to twice the cap. FW2 "2K is 32M worlds at K = 16M"; CODE default low watermark 2K. */
  oldTrimMillions: 32,
  /** Bytes per stored position before fix 3. FW4 "56-byte PackedPos". */
  bytesBefore: 56,
  /** Bytes per stored position after fix 3. FW4 "16-byte OppRec"; CODE `struct OppRec { hi: u64, lo: u64 }`. */
  bytesAfter: 16,
  /** Slowest move got this much slower in the capped games, seconds. FW4: seed 20
   *  49.99 -> 64.03 (+14.04), seed 25 57.15 -> 64.65 (+7.50). */
  slowerLowSeconds: 7,
  slowerHighSeconds: 14,
  /** The merged pull request. PR. */
  prNumber: 18,
} as const;
