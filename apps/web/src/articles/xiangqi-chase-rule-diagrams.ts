// Board diagrams for the perpetual check and chase article. Each position is
// transcribed by hand from the illustrated rulings in the WXF World Xiangqi
// Rules (April 2018, Chapter 5), parsed by the standard xiangqi kernel (a
// misread position fails to parse) and its printed cycle replayed move by move
// (an illegal move throws at module load). Sources, diagram by diagram:
// docs-private/research/xiangqi-chase-rule-2026-11.md § 1.4 and § 6.
import {
  applyStandardXiangqiMove,
  parseStandardXiangqiFen,
  type XiangqiGameState,
  type XiangqiSquare,
} from '@mistboard/game';
import { XQ_BOARD_H, XQ_BOARD_W, xqBoardSvg, xqHalfBoardThumbnailSvg, xqSvg } from './diagrams.js';

export type ChaseRuleCase = {
  id: string;
  /** The WXF 2018 diagram number and its printed page. */
  wxfDiagram: number;
  wxfPage: number;
  fen: string;
  /** Moves played once before the repeating cycle starts, from-to coordinates. */
  lead?: string[];
  /** One full cycle in from-to coordinates, in the printed order. */
  cycle: string[];
  /** The lead and the cycle in WXF notation as the rulebook prints them. */
  printed: string[];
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

// Diagram 18 (p. 48): a cannon attacks a chariot on d4 and d2, screened by the
// e4 soldier and the e2 advisor; the d9 chariot protects it on both points.
// Ruling: not allowed, Red must vary or lose (Article 20.6). The position after
// Red's first move comes back after Red's third.
export const CANNON_ON_PROTECTED_CHARIOT_CASE: ChaseRuleCase = {
  id: 'wxf-18',
  wxfDiagram: 18,
  wxfPage: 48,
  fen: '2bakab2/3r5/2n1c2c1/p1R1p1p2/7np/2P2CP2/P2rP3P/2N1C1N2/4A4/2B1KAB1R w',
  lead: ['f5f4'],
  cycle: ['d4d2', 'f4f2', 'd2d4', 'f2f4'],
  printed: ['C4-1', '+R+2', 'C4-2', 'R4-2', 'C4+2'],
};

// Diagram 29 (p. 54): a chariot attacks a cannon on h2 and i2; the g2 chariot
// protects it. Ruling: allowed, a draw if neither side varies (Article 20.6).
export const CHARIOT_ON_PROTECTED_CANNON_CASE: ChaseRuleCase = {
  id: 'wxf-29',
  wxfDiagram: 29,
  wxfPage: 54,
  fen: '2b1ka3/4a4/4b4/9/9/9/9/4B3R/4A1rc1/4KA3 w',
  cycle: ['i3h3', 'h2i2', 'h3i3', 'i2h2'],
  printed: ['R1=2', 'C8=9', 'R2=1', 'C9=8'],
};

// Diagram 26 (p. 52): one cannon swings along rank 7 attacking the a1 and i1
// chariots in turn, each through a soldier. Ruling: allowed, a draw (Article
// 20.4). The printed line is five red moves and four black: the position after
// Red's first move comes back after Red's fifth.
export const ONE_CHASES_TWO_CASE: ChaseRuleCase = {
  id: 'wxf-26',
  wxfDiagram: 26,
  wxfPage: 52,
  fen: '4kab2/4a4/4b4/7C1/PP5PP/9/9/4B4/4A4/r2AK1B1r w',
  lead: ['h7i7'],
  cycle: ['i1h1', 'i7a7', 'a1b1', 'a7h7', 'h1i1', 'h7b7', 'b1a1', 'b7i7'],
  printed: ['C2=1', 'R9=8', 'C1=9', 'R1=2', 'C9=2', 'R8=9', 'C2=8', 'R2=1', 'C8=1'],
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

export const CHASE_RULE_CASES: readonly ChaseRuleCase[] = [
  PERPETUAL_CHECK_CASE,
  CANNON_ON_PROTECTED_CHARIOT_CASE,
  CHARIOT_ON_PROTECTED_CANNON_CASE,
  ONE_CHASES_TWO_CASE,
  CHECK_AND_CHASE_CASE,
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
for (const c of CHASE_RULE_CASES) playChaseCase(c);

const BOARD_BLOCK_H = XQ_BOARD_H + 52;

function arrowsFor(c: ChaseRuleCase, plies: number) {
  return chaseCaseTokens(c).slice(0, plies).map(chaseCaseMove);
}

function caseBoard(c: ChaseRuleCase, plies = 2, dots: XiangqiSquare[] = []) {
  return () =>
    xqSvg(
      XQ_BOARD_W,
      BOARD_BLOCK_H,
      xqBoardSvg({
        state: chaseCaseStart(c),
        x: 0,
        y: 0,
        label: `WXF DIAGRAM ${c.wxfDiagram}`,
        perspective: 'red',
        arrows: arrowsFor(c, plies),
        dots: dots.map((square) => ({ square, capture: true })),
      }),
    );
}

export const CHASE_PERPETUAL_CHECK_BOARD = caseBoard(PERPETUAL_CHECK_CASE);
export const CHASE_CANNON_CHARIOT_BOARD = caseBoard(CANNON_ON_PROTECTED_CHARIOT_CASE, 2, ['d4' as XiangqiSquare]);
export const CHASE_CHARIOT_CANNON_BOARD = caseBoard(CHARIOT_ON_PROTECTED_CANNON_CASE, 2, ['h2' as XiangqiSquare]);
export const CHASE_ONE_CHASES_TWO_BOARD = caseBoard(ONE_CHASES_TWO_CASE, 2, ['i1' as XiangqiSquare]);
export const CHASE_CHECK_AND_CHASE_BOARD = caseBoard(CHECK_AND_CHASE_CASE, 2, ['d8' as XiangqiSquare]);

// Card art: Red's half of Diagram 29, the chariot's first attack and the
// protected cannon it attacks. (Diagram 18's half puts the c5 soldier under the
// date pill: article-card-thumbnails.test.ts.)
export const CHASE_RULE_THUMBNAIL = (): string =>
  xqHalfBoardThumbnailSvg({
    state: chaseCaseStart(CHARIOT_ON_PROTECTED_CANNON_CASE),
    half: 'bottom',
    perspective: 'red',
    arrows: arrowsFor(CHARIOT_ON_PROTECTED_CANNON_CASE, 1),
    dots: [{ square: 'h2' as XiangqiSquare, capture: true }],
    ariaLabel: 'A red chariot attacks a black cannon on h2 that a black chariot protects',
  });
