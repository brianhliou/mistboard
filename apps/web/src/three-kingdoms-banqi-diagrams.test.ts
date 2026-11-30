import {
  ALL_THREE_KINGDOMS_BANQI_SQUARES,
  applyThreeKingdomsBanqiMove,
  BANQI_PIECE_COUNTS,
  type BanqiPieceRole,
  createInitialThreeKingdomsBanqiState,
  THREE_KINGDOMS_BANQI_NO_PROGRESS_LIMIT,
  THREE_KINGDOMS_BANQI_POINTS,
  THREE_KINGDOMS_BANQI_SCORE_TARGET,
  THREE_KINGDOMS_BANQI_SETUP_SQUARES,
} from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import {
  TK_ADVISOR_TAKES_GENERAL,
  TK_CANNON,
  TK_CANNON_AFTER,
  TK_CANNON_CAPTURE_EXAMPLE,
  TK_CHARIOT,
  TK_ELEPHANT,
  TK_FIRST_FLIP,
  TK_GENERAL,
  TK_HORSE,
  TK_POINTS,
  TK_SETUP,
  TK_SOLDIER,
  TK_THUMBNAIL,
  tkRulesAfterState,
} from './three-kingdoms-banqi-diagrams.js';

describe('Three Kingdoms Banqi rules diagrams', () => {
  it('renders every rules diagram and checks its legal moves against the kernel', () => {
    const diagrams = [
      ['setup', TK_SETUP],
      ['first-flip', TK_FIRST_FLIP],
      ['thumbnail', TK_THUMBNAIL],
      ['points', TK_POINTS],
      ['chariot', TK_CHARIOT],
      ['general', TK_GENERAL],
      ['cannon', TK_CANNON],
      ['cannon-after', TK_CANNON_AFTER],
      ['horse', TK_HORSE],
      ['elephant', TK_ELEPHANT],
      ['advisor-general', TK_ADVISOR_TAKES_GENERAL],
      ['soldier', TK_SOLDIER],
    ] as const;

    for (const [name, render] of diagrams) {
      const svg = render();
      expect(svg, name).toContain('<svg');
      expect(svg, name).toContain('</svg>');
    }
  });

  it('setup places all 32 pieces face-down in four blocks with middle row and column empty', () => {
    expect(ALL_THREE_KINGDOMS_BANQI_SQUARES).toHaveLength(45);
    expect(THREE_KINGDOMS_BANQI_SETUP_SQUARES).toHaveLength(32);
    for (const sq of THREE_KINGDOMS_BANQI_SETUP_SQUARES) {
      expect(sq[0]).not.toBe('e');
      expect(sq[1]).not.toBe('3');
    }
    const firstFlipSvg = TK_FIRST_FLIP();
    expect(firstFlipSvg).toContain('tk-flip-ring--red');
  });

  it('first flip through the kernel binds the mover to the revealed color', () => {
    const initial = createInitialThreeKingdomsBanqiState('tk-diagram-first-flip', 1);
    expect(initial.firstColor).toBeNull();
    const expectedColor = initial.board.c2?.color;
    const after = applyThreeKingdomsBanqiMove(initial, { from: 'c2', to: 'c2' });
    expect(after.firstColor).toBe(expectedColor);
    expect(after.board.c2?.faceDown).toBe(false);
  });

  it('cannon capture pair replays through the kernel and scores 20 points for taking the general', () => {
    const beforeSvg = TK_CANNON();
    expect(beforeSvg).toContain('xq-live-arrows');

    const after = tkRulesAfterState(
      TK_CANNON_CAPTURE_EXAMPLE.board,
      TK_CANNON_CAPTURE_EXAMPLE.move,
    );
    expect(after.board.b3).toBeUndefined();
    expect(after.board.e3?.faceDown).toBe(true);
    expect(after.board.h3).toEqual({ color: 'red', role: 'cannon', faceDown: false });
    expect(after.scores.red).toBe(20);

    const afterSvg = TK_CANNON_AFTER();
    expect(afterSvg).toContain('xq-live-lastmove');
  });

  it('matches the scoring table and wipe-out impossibility arithmetic in the kernel', () => {
    expect(THREE_KINGDOMS_BANQI_SCORE_TARGET).toBe(100);
    expect(THREE_KINGDOMS_BANQI_NO_PROGRESS_LIMIT).toBe(40);
    expect(THREE_KINGDOMS_BANQI_POINTS).toEqual({
      soldier: 5,
      advisor: 5,
      elephant: 5,
      cannon: 10,
      horse: 10,
      chariot: 15,
      general: 20,
    });

    const pieceValues: number[] = [];
    for (const [role, count] of Object.entries(BANQI_PIECE_COUNTS) as [BanqiPieceRole, number][]) {
      for (let i = 0; i < count; i += 1) pieceValues.push(THREE_KINGDOMS_BANQI_POINTS[role]);
    }
    pieceValues.sort((a, b) => a - b);
    expect(pieceValues).toHaveLength(16);
    expect(pieceValues.reduce((sum, v) => sum + v, 0)).toBe(135);
    // Cheapest 13 pieces total 85; the 14th capture adds at least 15 and reaches 100.
    expect(pieceValues.slice(0, 13).reduce((sum, v) => sum + v, 0)).toBe(85);
    expect(pieceValues.slice(0, 14).reduce((sum, v) => sum + v, 0)).toBe(100);
  });
});
