// Every number the Misty memory post states, with where it came from. The
// post's prose is typed by hand; misty-memory.test.ts fails when it states a
// number this module does not hold, so a changed number is changed here first.
//
// Source records (all public):
//   PR   = brianhliou/misty#18, "Belief store memory fixes and a memory bench
//          (Fan W.)", merged 2026-11-29. It carries fwanggg/misty #1-#4 unchanged.
//   FW1  = fwanggg/misty#1 (the bench), FW2 = #2 (fix 1), FW4 = #4 (fix 3,
//          results with all three fixes on).
//   FW3  = fwanggg/misty#3 (fix 2).
//   CODE = mistboard-engine fow_rust/src/lib.rs at the merged commit
//          (`struct PackedPos`, `split_packed`, `struct OppRec`).
//
// The figures in misty-memory-figures.ts draw from this module too, and the
// test reads their text, so a number on a chart obeys the same rule.

/** The four heaviest bench games, before and after all three fixes.
 *  FW1 baseline table (plies, max |P|, cap fires) and FW4 results table
 *  (peak RSS MB, mean and max move seconds, same moves). */
export type HeavyGame = {
  seed: number;
  /** Half-moves in the game. FW1/FW4 "identical (N plies)". */
  plies: number;
  beforeMb: number;
  afterMb: number;
  /** Times the 16 million cap fired. FW1 "cap fires". */
  capFires: number;
  /** Misty's mean and slowest move, seconds. FW4 "mean move s", "max move s". */
  meanMoveBefore: number;
  meanMoveAfter: number;
  maxMoveBefore: number;
  maxMoveAfter: number;
};

export const HEAVY_GAMES: readonly HeavyGame[] = [
  // FW4 table, seed 1
  { seed: 1, plies: 111, beforeMb: 3_776, afterMb: 817, capFires: 0, meanMoveBefore: 5.33, meanMoveAfter: 4.55, maxMoveBefore: 36.83, maxMoveAfter: 21.13 },
  // FW4 table, seed 17
  { seed: 17, plies: 91, beforeMb: 3_235, afterMb: 663, capFires: 0, meanMoveBefore: 3.08, meanMoveAfter: 3.03, maxMoveBefore: 18.53, maxMoveAfter: 17.04 },
  // FW4 table, seed 20
  { seed: 20, plies: 107, beforeMb: 5_954, afterMb: 889, capFires: 4, meanMoveBefore: 6.23, meanMoveAfter: 6.05, maxMoveBefore: 49.99, maxMoveAfter: 64.03 },
  // FW4 table, seed 25; summary line "max peak RSS 7016.5 MB ... 937.1 MB"
  { seed: 25, plies: 111, beforeMb: 7_017, afterMb: 937, capFires: 9, meanMoveBefore: 5.82, meanMoveAfter: 6.38, maxMoveBefore: 57.15, maxMoveAfter: 64.65 },
];

/** Fix 1 on its own (FW2 table), the heavy seeds. seed 25 ran out of memory. */
export const FIX1_ALONE = {
  seed1AfterMb: 3_941,
  seed20AfterMb: 5_330,
  /** Seed 25 was killed at this half-move, at this peak. FW2 "OOM-killed at ply 108 (6,778 MB, 8 GB VM)". */
  seed25KilledAtPly: 108,
  seed25KilledMb: 6_778,
} as const;

/** The 56-byte record, field by field. CODE `struct PackedPos`: board [u64; 4],
 *  castling u64, halfmoves u32, fullmoves u32, ep u8, turn_white bool, padded
 *  to a multiple of 8 (56 - 50 = 6). */
export const PACKED_FIELDS: readonly { label: string; bytes: number }[] = [
  { label: 'board', bytes: 32 },
  { label: 'castling', bytes: 8 },
  { label: 'halfmove clock', bytes: 4 },
  { label: 'move number', bytes: 4 },
  { label: 'en passant', bytes: 1 },
  { label: 'side to move', bytes: 1 },
  { label: 'padding', bytes: 6 },
];

/** The board field spends 4 bits on each of the 64 squares, both sides' pieces
 *  together. CODE `board: [u64; 4]` read as nibbles in `split_packed`. */
export const BOARD_BITS_PER_SQUARE = 4;

/** The 16-byte record, in bits. CODE `split_packed`: one bit per square, plus 3
 *  role bits for each opponent piece (at most 16, so at most 112 bits), then 2
 *  bits of corner castling, 10 of halfmove clock, 4 of en passant file. */
export const OPP_RECORD_BITS = {
  squares: 64,
  roleBits: 3,
  maxOpponentPieces: 16,
  boardMaxBits: 112,
  castleBits: 2,
  halfmoveBits: 10,
  epBits: 4,
  total: 128,
} as const;

/** What the 56 bytes held, for a position with all 16 pieces a side (the three
 *  boards in the post). The board field's 32 bytes are 4 bits a square, so 8
 *  bytes are Misty's pieces, 8 the opponent's and 16 empty squares. */
export const OLD_RECORD_PARTS = { misty: 8, opponent: 8, otherSquares: 16, shared: 5, rest: 19 } as const;

/** What the 16 bytes hold for the same position. An opponent's piece still takes
 *  4 bits (its square's bit and 3 for the piece), every other square 1 bit, and
 *  castling, clock and en passant 16 bits. */
export const NEW_RECORD_PARTS = { opponent: 8, otherSquares: 6, rest: 2 } as const;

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
   *  49.99 -> 64.03 (+14.04), seed 25 57.15 -> 64.65 (+7.50, shown as 57 -> 65). */
  slowerLowSeconds: 8,
  slowerHighSeconds: 14,
  /** After fix 1 the list is trimmed at a quarter over the cap: 1.25 x 16 = 20 million. FW2 "K + K/4". */
  newTrimMillions: 20,
  /** Tests comparing every switch with the original. FW2-FW4 "45 passed". */
  testsPassed: 45,
  /** The fog-future bar, seconds: mean move under 10, no move over 30. /blog/fog-future. */
  barMeanSeconds: 10,
  barMaxSeconds: 30,
  /** Search iterations per move on the bench. FW1 "--iters 150". */
  searchIterations: 150,
  /** Processors on the bench VM. FW1 "8 GB VM, 4 vCPU". */
  benchVcpus: 4,
  /** Mean move over the four heavy games, seconds. FW4 "orig: mean move 5.22 s",
   *  "allfix: mean move 5.10 s". */
  meanMoveAllBefore: 5.22,
  meanMoveAllAfter: 5.1,
  /** The merged pull request. PR. */
  prNumber: 18,
} as const;

/** Real games on the fog bots' server, read 2026-12-29 (docs-private
 *  shako-fog-trial/RUNBOOK.md Log). Every Fog Chess game from the
 *  service start, 2026-12-24 01:54 UTC, ran in two worker processes (992 and 28
 *  turns). Their VmHWM was 991,836 and 233,260 kB, read as the bench reads it
 *  (kB / 1024, Stockfish not counted). One turn, in the first, went past the
 *  cap: 16,596,299 positions. */
export const REAL_GAMES = {
  fromDay: 24,
  toDay: 29,
  games: 64,
  longestPlies: 89,
  peakMb: 969,
} as const;

/** One full list of records at the cap, MB (10^6 bytes): positions x bytes.
 *  Derived, not measured: the arithmetic behind the record figure. */
export const LIST_MB_BEFORE = MISTY_MEMORY.capMillions * MISTY_MEMORY.bytesBefore;
export const LIST_MB_AFTER = MISTY_MEMORY.capMillions * MISTY_MEMORY.bytesAfter;

/** Misty's list (playing White) through the Italian opening, counted 2026-12-10
 *  by running the engine's own belief code (`PEnumState`, no cap) over the moves
 *  1.e4 e5 2.Nf3 Nc6 3.Bc4 Bc5 4.c3 Nf6 5.d3 d6 6.O-O O-O. The test recounts the
 *  first three moves with the site's own rules. */
export const LIST_GROWTH: readonly { white: string; black: string; afterWhite: number; afterBlack: number }[] = [
  { white: 'e4', black: 'e5', afterWhite: 1, afterBlack: 1 },
  { white: 'Nf3', black: 'Nc6', afterWhite: 1, afterBlack: 19 },
  { white: 'Bc4', black: 'Bc5', afterWhite: 18, afterBlack: 258 },
  { white: 'c3', black: 'Nf6', afterWhite: 185, afterBlack: 2_154 },
  { white: 'd3', black: 'd6', afterWhite: 1_018, afterBlack: 8_910 },
  { white: 'O-O', black: 'O-O', afterWhite: 8_910, afterBlack: 59_371 },
];

/** The hash set the original update filled (CODE `DashSet<PackedPos>`, dashmap
 *  6.2.1). It splits into 4 shards per processor, and each shard doubles its
 *  slots when it is 7/8 full; a slot is the record plus 1 control byte. On the
 *  bench's 4 processors that is 16 shards. Checked 2026-12-10 by filling the same
 *  set with 56-byte records and reading the allocator: 3,825 MB at 32 million and
 *  1,912 MB at 20 million, unchanged after trimming each to half. */
export function hashSetMb(millions: number): number {
  const shards = MISTY_MEMORY.benchVcpus * 4;
  let slots = 4;
  while ((slots * 7) / 8 < (millions * 1_000_000) / shards) slots *= 2;
  return Math.round((shards * slots * (MISTY_MEMORY.bytesBefore + 1)) / 1_000_000);
}

/** The old list and the new positions in one opponent-move update at the cap,
 *  MB, after each fix in turn. Worked out, not measured: positions x bytes, with
 *  the hash set's slots counted for the first two. CODE `opp_move_core`,
 *  `opp_move_bottomk_append`. */
export const UPDATE_MEMORY: readonly { step: string; change: string; oldListMb: number; newPositionsMb: number }[] = [
  { step: 'Original', change: 'cut back at 32 million, with gaps', oldListMb: LIST_MB_BEFORE, newPositionsMb: hashSetMb(MISTY_MEMORY.oldTrimMillions) },
  { step: 'Fix 1', change: 'cut back at 20 million', oldListMb: LIST_MB_BEFORE, newPositionsMb: hashSetMb(MISTY_MEMORY.newTrimMillions) },
  { step: 'Fix 2', change: 'no gaps', oldListMb: LIST_MB_BEFORE, newPositionsMb: MISTY_MEMORY.newTrimMillions * MISTY_MEMORY.bytesBefore },
  { step: 'Fix 3', change: '16 bytes a position', oldListMb: LIST_MB_AFTER, newPositionsMb: MISTY_MEMORY.newTrimMillions * MISTY_MEMORY.bytesAfter },
];

/** The records alone for a set of 32 million, MB: what the 3,825 MB set held. */
export const OLD_SET_DATA_MB = MISTY_MEMORY.oldTrimMillions * MISTY_MEMORY.bytesBefore;

/** Slots in the original hash set at 32 million positions (see hashSetMb): more
 *  than half are empty. */
export const OLD_SET_SLOTS_MILLIONS = Math.round(
  (hashSetMb(MISTY_MEMORY.oldTrimMillions) * 1_000_000) / (MISTY_MEMORY.bytesBefore + 1) / 1_000_000,
);

/** What the original update held at its fullest, MB, split by whether Misty
 *  needed it. Worked out from UPDATE_MEMORY, not measured.
 *    needed   two full lists (old and new) at 16 bytes a position
 *    extra    positions past 16 million, thrown away at the next cut (fix 1)
 *    empty    the hash set beyond its records (fix 2); 32 MB of it is the set's
 *             one control byte per record, the rest is empty slots
 *    repeated the 40 bytes a position in both lists that fix 3 removed: shared
 *             facts, empty squares and padding */
export const NEEDED_MB = 2 * LIST_MB_AFTER;
export const ORIGINAL_UPDATE_PARTS = {
  needed: NEEDED_MB,
  extra: (MISTY_MEMORY.oldTrimMillions - MISTY_MEMORY.capMillions) * MISTY_MEMORY.bytesBefore,
  empty: hashSetMb(MISTY_MEMORY.oldTrimMillions) - OLD_SET_DATA_MB,
  repeated: 2 * (LIST_MB_BEFORE - LIST_MB_AFTER),
} as const;

/** The same update after all three fixes: the two lists plus the 4 million
 *  positions the pile may still hold past 16 million. */
export const FIXED_UPDATE_PARTS = {
  needed: NEEDED_MB,
  extra: (MISTY_MEMORY.newTrimMillions - MISTY_MEMORY.capMillions) * MISTY_MEMORY.bytesAfter,
} as const;

/** Bytes each old record spent on shared facts, empty squares and padding that
 *  the new one doesn't: 56 - 16. */
export const REPEATED_BYTES = MISTY_MEMORY.bytesBefore - MISTY_MEMORY.bytesAfter;

/** Empty slots in the old set at its fullest, millions: 67 million slots less
 *  32 million positions. */
export const OLD_SET_EMPTY_MILLIONS = OLD_SET_SLOTS_MILLIONS - MISTY_MEMORY.oldTrimMillions;

/** The small storage example in fix 2. Ten positions in 21 slots is the old
 *  set's own share of empty slots (32 of 67 million full); the test checks it.
 *  The new row is reserved once at its full size (CODE `reserve_for`, 22.5 million
 *  at the cap), so it never doubles; it holds repeats until the next cut. */
export const SLOT_EXAMPLE = { positions: 10, oldSlots: 21, repeats: 1, newSlots: 11 } as const;

/** One list of 82 million positions, GB, at each record size: positions x bytes,
 *  worked out, not measured. 82 million is the largest list recorded in a game
 *  against a person (/blog/fog-future). */
export const BIG_GAME = {
  millions: 82,
  gbBefore: Math.round((82 * MISTY_MEMORY.bytesBefore) / 100) / 10,
  gbAfter: Math.round((82 * MISTY_MEMORY.bytesAfter) / 100) / 10,
} as const;

/** A position in Fog Chess with this many possibilities, billions: pawns locked
 *  after eight moves, both sides shuffling behind them. Obscuro paper
 *  (arXiv 2506.01242) Appendix E.1, "approximately M = 2 x 10^9 ways", which it
 *  gives as a lower bound on the largest list. */
export const PAPER_LIST_BILLIONS = 2;

/** Stockfish runs beside Misty as its own program and is left out of every peak
 *  above. FW1 bench/run_bench.py, "Stockfish is ~250 MB". */
export const STOCKFISH_MB = 250;

/** Railway's price for a gigabyte held for a month, dollars, as of 2026-11-07,
 *  and the 8 GB one capped game needed. /blog/fog-future § What memory costs. */
export const PRICE = { perGbMonth: 10, perOldGameMonth: 80 } as const;

/** Sleeps in our test of the fog engine on a Shako VM, 2026-12-08/09. The engine
 *  process survived every one (same pid). Record: the private probe note
 *  shako-fog-engine-probe-2026-12-08.md. One wake in three paid about 4.6 s extra
 *  on its first move, so the post gives wake time from the later test below. */
export const SHAKO_TEST_SLEEPS = 3;

/** Wake test, 2026-12-12 05:23-06:48 UTC: rounds 20 minutes apart, both fog
 *  engine services woken by fog-engine-probe.mjs from the Railway web container,
 *  time to the first healthy answer (Shako over the internet to Helsinki, Railway
 *  over its internal network). Only the five rounds whose sleep and restore show
 *  in the Shako VM's event log count; Railway's service was 34-44 s old at each
 *  answer, so it had restarted. Record: the private note
 *  research/shako-railway-wake-2026-12-12.md. */
export const WAKE_TEST = {
  tries: 5,
  shakoMs: { min: 674, max: 715 },
  railwayMs: { min: 42_828, max: 61_990 },
} as const;

/** The KNIGHT C6 board as Misty stores it, in hex. Printed 2026-12-11 by the
 *  engine's own `pack` and `split_packed` (public misty, PR 19 head) for
 *  r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3, and decoded
 *  back to the same position. `board` is the 32-byte board field, one digit a
 *  square (0 empty, 1-6 White's pawn to king, 7-c Black's), drawn rank 8 first
 *  with the a-file on the left. Padding bytes hold nothing, so they are dots.
 *  misty-memory.test.ts works both records out again from the site's board. */
export const EXAMPLE_OLD_RECORD = {
  board: ['a09bc98a', '77770777', '00800000', '00007000', '00001000', '00000200', '11110111', '42356304'],
  castling: ['81000000', '00000081'],
  halfmoves: '00000002',
  moveNumber: '00000003',
  enPassantAndTurn: '0001',
} as const;
export const EXAMPLE_NEW_RECORD = ['00000000', '0502432a', 'fb6d9332', '9999c020'] as const;

/** Real fog games run on engine-worker. The three flags were set there on
 *  2026-12-13 at 20:45 PST and it redeployed at 20:48 (the private release note
 *  releases/2026-12-13-1700.md). The post gives the day: "Since December 13". */
export const REAL_GAMES_FLAGS_ON = { date: '2026-12-13', day: 13 } as const;
