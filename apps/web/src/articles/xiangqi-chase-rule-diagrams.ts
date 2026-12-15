// Board diagrams for the perpetual check and chase article. Five positions are
// transcribed by hand from the illustrated rulings in the WXF World Xiangqi
// Rules (April 2018, Chapter 5); the sixth (the idle draw) is constructed,
// because the rulebook defines idle moves but draws no board for them. Each
// FEN is parsed by the standard xiangqi kernel (a misread position fails to
// parse) and its printed cycle replayed move by move (an illegal move throws
// at module load). The test pins what each caption and paragraph claims.
// Sources: docs-private/research/xiangqi-chase-rule-2026-11.md.
import {
  applyStandardXiangqiMove,
  parseStandardXiangqiFen,
  type XiangqiGameState,
  type XiangqiSquare,
} from '@mistboard/game';
import { XQ_BOARD_H, XQ_BOARD_W, xqBoardSvg, xqHalfBoardThumbnailSvg, xqSvg } from './diagrams.js';

export type ChaseRuleCase = {
  id: string;
  /** The WXF 2018 diagram number and its printed page; null for a constructed position. */
  wxfDiagram: number | null;
  wxfPage: number | null;
  fen: string;
  /** Moves played once before the repeating cycle starts, from-to coordinates. */
  lead?: string[];
  /** One full cycle in from-to coordinates, in the printed order. */
  cycle: string[];
  /** The lead and the cycle in WXF notation as the rulebook prints them. */
  printed: string[];
  /** The board's heading, when it is neither a WXF diagram nor a constructed example. */
  label?: string;
};

// Diagram 1 (p. 40): a lone chariot checks on h10 and h9; the general steps
// between f10 and f9. Ruling: Red must vary or lose (Article 20.1).
export const PERPETUAL_CHECK_CASE: ChaseRuleCase = {
  id: 'wxf-1',
  wxfDiagram: 1,
  wxfPage: 40,
  fen: 'c2a1k3/2c1a2R1/b6P1/8p/9/9/9/9/4K4/9 w',
  cycle: ['h9h10', 'f10f9', 'h10h9', 'f9f10'],
  printed: ['R2+1', 'K6+1', 'R2-1', 'K6-1'],
};

// Diagram 33 (p. 56): the h7 chariot attacks the cannon on i1, then on h1,
// and nothing black can recapture on either point. Ruling: Red must vary or
// lose (Articles 20.3, 20.6).
export const UNPROTECTED_CHASE_CASE: ChaseRuleCase = {
  id: 'wxf-33',
  wxfDiagram: 33,
  wxfPage: 56,
  fen: '4kab2/4a4/4b4/3rc2R1/9/9/4n4/4B4/4A4/4KAB1c w',
  cycle: ['h7i7', 'i1h1', 'i7h7', 'h1i1'],
  printed: ['R2=1', 'C9=8', 'R1=2', 'C8=9'],
};

// Diagram 12 (p. 45): the cannon on e6 pins the e9 advisor, the only guard of
// the d8 cannon, so the c8 chariot now threatens it; then the cannon checks
// from f6. Ruling: alternate check and chase, a draw if neither varies
// (Article 20.2, Chapter 5 § 7).
export const CHECK_AND_CHASE_CASE: ChaseRuleCase = {
  id: 'wxf-12',
  wxfDiagram: 12,
  wxfPage: 45,
  fen: '2bak3r/2R1a2C1/2Rcb4/2N2P3/5C2p/9/9/4p4/4p2p1/5K3 w',
  cycle: ['f6e6', 'e10f10', 'e6f6', 'f10e10'],
  printed: ['C4=5', 'K5=6', 'C5=4', 'K6=5'],
};

// Constructed: two closed camps, each side shuffling an advisor. No move
// checks, threatens or offers anything (idle, Article 19.7), so a repetition
// is a draw.
export const IDLE_CASE: ChaseRuleCase = {
  id: 'idle',
  wxfDiagram: null,
  wxfPage: null,
  fen: '2bakab2/9/6n2/p3p3p/9/9/P3P3P/2N6/9/2BAKAB2 w',
  cycle: ['f1e2', 'f10e9', 'e2f1', 'e9f10'],
  printed: ['A4+5', 'A6+5', 'A5-4', 'A5-6'],
};

// Diagram 29 (p. 54): a chariot attacks a cannon on h2 and i2; the g2 chariot
// protects it. Ruling: allowed, a draw if neither side varies (Article 20.6).
export const PROTECTED_CHASE_CASE: ChaseRuleCase = {
  id: 'wxf-29',
  wxfDiagram: 29,
  wxfPage: 54,
  fen: '2b1ka3/4a4/4b4/9/9/9/9/4B3R/4A1rc1/4KA3 w',
  cycle: ['i3h3', 'h2i2', 'h3i3', 'i2h2'],
  printed: ['R1=2', 'C8=9', 'R2=1', 'C9=8'],
};

// Diagram 48 (p. 64): a chariot and a horse, neither protected, attack each
// other on every move as they circle. Ruling: mutual perpetual chase, a draw
// (Chapter 5 § 17). The position after Red's fourth move comes back after
// Red's eighth.
export const MUTUAL_CHASE_CASE: ChaseRuleCase = {
  id: 'wxf-48',
  wxfDiagram: 48,
  wxfPage: 64,
  fen: '3akc3/4a4/9/9/3n5/1R7/9/9/4A4/4KAB2 w',
  lead: ['b5b6', 'd6c4', 'b6c6', 'c4e5', 'c6c5', 'e5d7', 'c5d5'],
  cycle: ['d7f6', 'd5d6', 'f6e4', 'd6e6', 'e4c5', 'e6e5', 'c5d7', 'e5d5'],
  printed: [
    'R8+1',
    'H4+3',
    'R8=7',
    'H3-5',
    'R7-1',
    'H5-4',
    'R7=6',
    'H4+6',
    'R6+1',
    'H6+5',
    'R6=5',
    'H5-3',
    'R5-1',
    'H3-4',
    'R5=6',
  ],
};

// From a game on Mistboard that ended in a repetition draw: Black, a horse
// against a chariot and a crossed soldier, attacks the chariot on c5 from a4,
// the chariot steps to b5, and the horse returns to c3 to attack it there. Under
// the WXF rules a horse may not chase a chariot forever (Article 20.6), so Black
// would have to vary or lose. The FEN is the position after Red's 65th move.
export const HORSE_CHASE_GAME_CASE: ChaseRuleCase = {
  id: 'mistboard-horse-chase',
  wxfDiagram: null,
  wxfPage: null,
  label: 'A GAME ON MISTBOARD',
  fen: '2baka3/9/b8/9/4P4/2R6/9/B1nA5/9/2B1KA3 b',
  cycle: ['c3a4', 'c5b5', 'a4c3', 'b5c5'],
  printed: ['H3-1', 'R7=8', 'H1+3', 'R8=7'],
};

// From a game on Mistboard that ended in a repetition draw: Red's cannon checks
// from a10 through the d10 advisor, Black's chariot blocks on b10 and so attacks
// the unprotected cannon, the cannon drops back to a7, and the chariot returns
// to b7 to attack it there. Red checks on every other move, and Black's chariot
// attacks the cannon on every move, half of them answers to a check. The WXF
// text does not settle whether those answers are chases; Fairy-Stockfish's
// chased() counts them (Black loses), Pikafish's detect_chases() returns a draw
// for any cycle with a check in it, and Mistboard scores it a draw. The FEN is
// the position after Black's 26th move (ply 52), the first of the final three.
export const CHECK_BLOCK_CHASE_GAME_CASE: ChaseRuleCase = {
  id: 'mistboard-check-block-chase',
  wxfDiagram: null,
  wxfPage: null,
  label: 'A GAME ON MISTBOARD',
  fen: '3akab2/9/4b3n/Cr2p1p2/p7p/6P2/P3P2cP/2R1B1N2/9/3AKAB2 w',
  cycle: ['a7a10', 'b7b10', 'a10a7', 'b10b7'],
  printed: ['C9+3', 'R2-3', 'C9-3', 'R2+3'],
};

export const CHASE_RULE_CASES: readonly ChaseRuleCase[] = [
  PERPETUAL_CHECK_CASE,
  UNPROTECTED_CHASE_CASE,
  CHECK_AND_CHASE_CASE,
  IDLE_CASE,
  PROTECTED_CHASE_CASE,
  MUTUAL_CHASE_CASE,
];

export function chaseCaseStart(c: ChaseRuleCase): XiangqiGameState {
  const parsed = parseStandardXiangqiFen(c.fen, c.id);
  if (!parsed.ok) throw new Error(`chase diagram ${c.id}: ${parsed.error}`);
  return parsed.state;
}

const TOKEN = /^([a-i](?:10|[1-9]))([a-i](?:10|[1-9]))$/;

export function chaseCaseMove(token: string): { from: XiangqiSquare; to: XiangqiSquare } {
  const m = TOKEN.exec(token);
  if (!m) throw new Error(`chase diagram: bad token ${token}`);
  return { from: m[1] as XiangqiSquare, to: m[2] as XiangqiSquare };
}

/** The lead, then `cycles` full cycles, as from-to tokens. */
export function chaseCaseTokens(c: ChaseRuleCase, cycles = 1): string[] {
  return [...(c.lead ?? []), ...Array.from({ length: cycles }, () => c.cycle).flat()];
}

/** Plays the lead and `cycles` cycles from the diagram, throwing on any
 *  illegal move. Returns the start and every position after it. */
export function playChaseCase(c: ChaseRuleCase, cycles = 1): XiangqiGameState[] {
  const states: XiangqiGameState[] = [chaseCaseStart(c)];
  for (const token of chaseCaseTokens(c, cycles)) {
    const s = states.at(-1)!;
    const next = applyStandardXiangqiMove(s, chaseCaseMove(token));
    if (next === s) throw new Error(`chase diagram ${c.id}: illegal ${token}`);
    states.push(next);
  }
  return states;
}

// Replay once at load so a bad transcription fails the build, not a reader.
for (const c of [...CHASE_RULE_CASES, HORSE_CHASE_GAME_CASE, CHECK_BLOCK_CHASE_GAME_CASE]) playChaseCase(c);

const BOARD_BLOCK_H = XQ_BOARD_H + 52;

function arrowsFor(c: ChaseRuleCase, plies: number) {
  return chaseCaseTokens(c).slice(0, plies).map(chaseCaseMove);
}

/** Arrows whose move is a one-point step, straight or diagonal. Such an arrow
 *  runs from the piece's centre to just short of the next point, so most of it
 *  sits under the piece and its head alone shows. */
export function oneStepArrows(c: ChaseRuleCase, plies = 2): { from: XiangqiSquare; to: XiangqiSquare }[] {
  return arrowsFor(c, plies).filter(({ from, to }) => {
    const df = Math.abs(from.charCodeAt(0) - to.charCodeAt(0));
    const dr = Math.abs(Number(from.slice(1)) - Number(to.slice(1)));
    return Math.max(df, dr) === 1;
  });
}

/** A board of the case: the first `plies` moves as arrows, a capture ring on
 *  each of `rings`, and a move dot on the landing point of every one-point
 *  step, so a step whose arrow is mostly hidden under its piece still reads. */
function caseBoard(c: ChaseRuleCase, plies = 2, rings: XiangqiSquare[] = []) {
  return () =>
    xqSvg(
      XQ_BOARD_W,
      BOARD_BLOCK_H,
      xqBoardSvg({
        state: chaseCaseStart(c),
        x: 0,
        y: 0,
        label: c.label ?? (c.wxfDiagram === null ? 'EXAMPLE POSITION' : `WXF DIAGRAM ${c.wxfDiagram}`),
        perspective: 'red',
        arrows: arrowsFor(c, plies),
        dots: [
          ...rings.map((square) => ({ square, capture: true })),
          ...oneStepArrows(c, plies).map(({ to }) => ({ square: to })),
        ],
      }),
    );
}

export const CHASE_PERPETUAL_CHECK_BOARD = caseBoard(PERPETUAL_CHECK_CASE);
export const CHASE_UNPROTECTED_BOARD = caseBoard(UNPROTECTED_CHASE_CASE, 2, ['i1' as XiangqiSquare]);
export const CHASE_CHECK_AND_CHASE_BOARD = caseBoard(CHECK_AND_CHASE_CASE, 2, ['d8' as XiangqiSquare]);
export const CHASE_IDLE_BOARD = caseBoard(IDLE_CASE);
export const CHASE_PROTECTED_BOARD = caseBoard(PROTECTED_CHASE_CASE, 2, ['h2' as XiangqiSquare]);
export const CHASE_MUTUAL_BOARD = caseBoard(MUTUAL_CHASE_CASE, 2);
export const CHASE_HORSE_GAME_BOARD = caseBoard(HORSE_CHASE_GAME_CASE, 2, ['c5' as XiangqiSquare]);
export const CHASE_CHECK_BLOCK_GAME_BOARD = caseBoard(CHECK_BLOCK_CHASE_GAME_CASE, 2);

// Card art: Red's half of Diagram 29, the chariot's first attack and the
// protected cannon it attacks. (Diagram 18's half put the c5 soldier under the
// date pill: article-card-thumbnails.test.ts.)
export const CHASE_RULE_THUMBNAIL = (): string =>
  xqHalfBoardThumbnailSvg({
    state: chaseCaseStart(PROTECTED_CHASE_CASE),
    half: 'bottom',
    perspective: 'red',
    arrows: arrowsFor(PROTECTED_CHASE_CASE, 1),
    dots: [{ square: 'h2' as XiangqiSquare, capture: true }],
    ariaLabel: 'A red chariot attacks a black cannon on h2 that a black chariot protects',
  });
