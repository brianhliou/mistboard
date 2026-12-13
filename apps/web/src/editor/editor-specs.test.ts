import {
  CHINESE_CHECKERS_HOLE_COUNT,
  CHINESE_CHECKERS_HOLES,
  chineseCheckersPosition,
  createChineseCheckersGame,
  normalizeStartFen,
} from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import { EDITOR_VARIANT_IDS } from './editor-catalog.js';
import { enPassantCandidates } from './editor-chess.js';
import { fullSetLimit, overFullSet } from './editor-deal.js';
import {
  cloneModel,
  DUCK_SUBJECT,
  type EditorBoard,
  type EditorModel,
  type PlacementGrammar,
  readPlacement,
  writePlacement,
} from './editor-model.js';
import { EDITOR_SPECS, faceDownCounts, poolRows } from './editor-specs.js';

// The registry-driven conformance test for the editor: every EDITOR variant
// (the subset of the analysis catalog the editor covers, editor-catalog.ts) has
// a spec whose start position the variant's own parser accepts, spelled exactly
// the way the variant's writer spells it. The dealt variants whose undealt start
// the editor can write (banqi, three-kingdoms-banqi, jieqi, jungle-flip) also get
// structural pool checks, and their canonical spelling is the six-field DEALT fen
// (dealt-fen.ts): the editor's public five fields plus a sampled hidden field,
// which the editor keeps on read and writes back (#1308; editor-deal.test.ts has
// the deal itself). Fanfanqi has no undealt start (four pieces open face-up), so
// its start FEN is already the dealt one, spelled the same by its own parser.

const DEALT = new Set(['banqi', 'three-kingdoms-banqi', 'jieqi', 'jungle-flip']);

// Specs whose fromFen goes through the VARIANT KERNEL rather than the lenient
// shared readPlacement. Duck Xiangqi has to: the duck rides a seventh field and
// only duck-xiangqi-fen.ts knows that grammar. The consequence is that its
// fromFen also inherits the kernel's legality bar, so a position the kernel
// refuses (no generals, facing generals, a duck on an occupied point) does not
// load at all instead of loading and failing validation on the page.
const KERNEL_PARSED = new Set(['duck-xiangqi']);

function boardEntries(board: EditorBoard): [string, unknown][] {
  return [...board.entries()].sort(([a], [b]) => a.localeCompare(b));
}

function fieldCount(fen: string): number {
  return fen.trim().split(/\s+/).length;
}

function poolTotal(model: EditorModel, spec: (typeof EDITOR_SPECS)[keyof typeof EDITOR_SPECS]) {
  return poolRows(model, spec).reduce((sum, row) => sum + row.pool, 0);
}

describe('editor specs', () => {
  for (const id of EDITOR_VARIANT_IDS) {
    const spec = EDITOR_SPECS[id];

    it(`${id}: the start position round-trips through fromFen/toFen`, () => {
      const start = spec.start();
      const fen = spec.toFen(start);
      const back = spec.fromFen(fen);
      expect(back, 'fromFen reads its own output').not.toBeNull();
      expect(boardEntries(back!.board)).toEqual(boardEntries(start.board));
      expect(back!.turn).toBe(start.turn);
      expect(spec.toFen(back!)).toBe(fen);
    });

    it(`${id}: an empty board still serialises`, () => {
      const model: EditorModel = {
        board: new Map(),
        turn: spec.colors[0],
        flipped: false,
        captured: new Map(),
      };
      const fen = spec.toFen(model);
      // A board with its own point list (Chinese checkers' diamond) opens on
      // its first row's width, not the grid's.
      if (!spec.squares) expect(fen.startsWith(String(spec.grammar.files))).toBe(true);
      if (KERNEL_PARSED.has(id)) {
        // Writable but not readable back, and deliberately so: the editor spells
        // an empty board (Clear board has to produce something) while the kernel
        // refuses a position with no generals. Fail-closed is the right side to
        // land on for a read.
        expect(spec.fromFen(fen)).toBeNull();
        return;
      }
      expect(spec.fromFen(fen)?.board.size).toBe(0);
    });

    it(`${id}: fromFen rejects the wrong board shape`, () => {
      expect(spec.fromFen('')).toBeNull();
      expect(spec.fromFen('8/8/8 w - - 0 1')).toBeNull();
      expect(spec.fromFen('hello world')).toBeNull();
    });

    if (DEALT.has(id)) {
      it(`${id}: the start FEN has five fields and the pool matches the face-down tiles`, () => {
        const start = spec.start();
        const fen = spec.toFen(start);
        expect(fieldCount(fen)).toBe(5);
        // Jieqi keeps its two generals face-up; the banqi-style deals are all dark.
        const faceUp = [...start.board.values()].filter((piece) => !piece.faceDown).length;
        expect(faceUp).toBe(id === 'jieqi' ? 2 : 0);
        expect(faceDownCounts(start).total).toBe(start.board.size - faceUp);
        expect(poolTotal(start, spec)).toBe(faceDownCounts(start).total);
      });

      it(`${id}: a revealed piece leaves the pool, a captured one leaves it too`, () => {
        const start = spec.start();
        const before = poolTotal(start, spec);
        const [square] = [...start.board.keys()];
        const role = spec.dealt!.roles[0]!;
        start.board.set(square!, { faceDown: false, color: spec.colors[0], role });
        expect(poolTotal(start, spec)).toBe(before - 1);
        start.captured.set(`${spec.colors[1]}:${role}`, 1);
        expect(poolTotal(start, spec)).toBe(before - 2);
        // The pool field in the FEN reflects both, and reading it back recovers
        // the captured count (what is neither on the board nor in the pool).
        const back = spec.fromFen(spec.toFen(start));
        expect(back?.captured.get(`${spec.colors[1]}:${role}`)).toBe(1);
      });
    }

    it(`${id}: the variant's parser accepts the start and returns the same spelling`, () => {
      const start = spec.start();
      const fen = spec.toFen(start);
      const result = (spec.normalize ?? ((text: string) => normalizeStartFen(id, text)))(fen);
      expect(result.ok, result.ok ? '' : result.error).toBe(true);
      if (!result.ok) return;
      if (DEALT.has(id)) {
        // Canonical = the editor's public fen + one sampled hidden field.
        expect(fieldCount(result.fen)).toBe(6);
        expect(result.fen.startsWith(`${fen} `)).toBe(true);
      } else {
        expect(result.fen).toBe(fen);
      }
      const back = spec.fromFen(result.fen);
      expect(back).not.toBeNull();
      // The sixth field survives the read (#1308): before, the editor dropped
      // it and handed back the five public fields, losing the deal.
      expect(spec.toFen(back!)).toBe(DEALT.has(id) ? result.fen : fen);
    });
  }

  it('banqi: the opening writes turn "-" and the full pool', () => {
    const spec = EDITOR_SPECS.banqi;
    expect(spec.toFen(spec.start())).toBe(
      'XXXXXXXX/XXXXXXXX/XXXXXXXX/XXXXXXXX - G1A2E2R2H2C2S5g1a2e2r2h2c2s5 0 1',
    );
  });

  it('jieqi: generals are face-up, every home square is dark, pool is written in full', () => {
    const spec = EDITOR_SPECS.jieqi;
    expect(spec.toFen(spec.start())).toBe(
      'xxxxkxxxx/9/1x5x1/x1x1x1x1x/9/9/X1X1X1X1X/1X5X1/9/XXXXKXXXX w R2A2C2P5N2B2r2a2c2p5n2b2 0 1',
    );
    const model = spec.start();
    expect(spec.placementProblem('e5', { faceDown: true, color: 'red' }, model)).not.toBeNull();
    expect(spec.placementProblem('a1', { faceDown: true, color: 'red' }, model)).toBeNull();
    expect(spec.placementProblem('a1', { faceDown: true, color: 'black' }, model)).not.toBeNull();
    expect(
      spec.placementProblem('e5', { faceDown: false, color: 'red', role: 'soldier' }, model),
    ).toBeNull();
  });

  it('jungle-flip: the opening writes turn "-", one of each animal per ink, and ply 0', () => {
    const spec = EDITOR_SPECS['jungle-flip'];
    expect(spec.toFen(spec.start())).toBe(
      'XXXX/XXXX/XXXX/XXXX - R1C1D1W1P1T1L1E1r1c1d1w1p1t1l1e1 0 0',
    );
  });

  it('gomoku: the start is an empty board with Black to play, and stones round-trip', () => {
    const spec = EDITOR_SPECS.gomoku;
    const empty = Array.from({ length: 15 }, () => '15').join('/');
    expect(spec.toFen(spec.start())).toBe(`${empty} b`);
    const model = spec.start();
    model.board.set('h8', { faceDown: false, color: 'black', role: 'stone' });
    model.board.set('a15', { faceDown: false, color: 'white', role: 'stone' });
    model.board.set('o1', { faceDown: false, color: 'black', role: 'stone' });
    model.turn = 'white';
    const fen = spec.toFen(model);
    expect(fen.endsWith(' w')).toBe(true);
    const result = normalizeStartFen('gomoku', fen);
    expect(result).toEqual({ ok: true, fen });
    expect(boardEntries(spec.fromFen(fen)!.board)).toEqual(boardEntries(model.board));
    // The editor can draw a finished five; the game's own parser refuses it.
    for (const file of 'abcde')
      model.board.set(`${file}3`, { faceDown: false, color: 'black', role: 'stone' });
    expect(normalizeStartFen('gomoku', spec.toFen(model)).ok).toBe(false);
  });

  describe('chinese-checkers', () => {
    const spec = EDITOR_SPECS['chinese-checkers'];
    const piece = (color: 'red' | 'blue') => ({ faceDown: false, color, role: 'piece' }) as const;

    it('starts from the kernel start, spelled the kernel way, with Red to move', () => {
      const game = createChineseCheckersGame();
      expect(spec.toFen(spec.start())).toBe(chineseCheckersPosition(game));
      expect(spec.toFen(spec.start())).toBe('B/BB/BBB/BBBB/5/6/7/6/5/RRRR/RRR/RR/R r');
      expect(spec.start().turn).toBe('red');
      expect(spec.start().board.size).toBe(20);
    });

    it('offers exactly the 49 holes as squares, every one with a centre on the board', () => {
      expect(spec.squares).toHaveLength(CHINESE_CHECKERS_HOLE_COUNT);
      expect(new Set(spec.squares)).toEqual(new Set(CHINESE_CHECKERS_HOLES.map((h) => h.name)));
      const box = spec.geometry.viewBox(false);
      for (const square of spec.squares ?? []) {
        const { x, y } = spec.geometry.center(square, false);
        expect(x).toBeGreaterThan(box.minX);
        expect(x).toBeLessThan(box.minX + box.width);
        expect(y).toBeGreaterThan(box.minY);
        expect(y).toBeLessThan(box.minY + box.height);
      }
      // Holes are named on the hex axes, so the diamond's south corner is g1
      // and a1, a grid corner, is not a point.
      expect(spec.squares).toContain('g1');
      expect(spec.squares).not.toContain('a1');
    });

    it('writes an empty board as runs of empty holes, and reads Blue to move', () => {
      const empty = spec.toFen({ ...spec.start(), board: new Map() });
      expect(empty).toBe('1/2/3/4/5/6/7/6/5/4/3/2/1 r');
      const model = spec.start();
      model.turn = 'blue';
      const fen = spec.toFen(model);
      expect(fen.endsWith(' b')).toBe(true);
      expect(spec.fromFen(fen)?.turn).toBe('blue');
    });

    it('reads any piece count leniently and leaves the count to the kernel', () => {
      const model = spec.start();
      // An eleventh Red piece in the middle: readable, refused by the game.
      model.board.set('d7', piece('red'));
      const fen = spec.toFen(model);
      expect(spec.fromFen(fen)?.board.size).toBe(21);
      const result = normalizeStartFen('chinese-checkers', fen);
      expect(result.ok).toBe(false);
      // An empty side is refused too.
      const lonely = spec.toFen({ ...spec.start(), board: new Map([['d7', piece('red')]]) });
      expect(normalizeStartFen('chinese-checkers', lonely).ok).toBe(false);
    });

    it('accepts an endgame the kernel accepts, spelled the same', () => {
      const model = spec.toFen({
        ...spec.start(),
        board: new Map([
          ['d7', piece('red')],
          ['e8', piece('red')],
          ['c5', piece('blue')],
        ]),
      });
      const result = normalizeStartFen('chinese-checkers', model);
      expect(result).toEqual({ ok: true, fen: model });
    });

    it('rejects a rank that runs past its row, and letters the game does not use', () => {
      expect(spec.fromFen('B/BB/BBB/BBBB/5/6/7/6/5/RRRR/RRR/RR/RR r')).toBeNull();
      expect(spec.fromFen('B/BB/BBB/BBBB/5/6/7/6/5/RRRR/RRR/RR/X r')).toBeNull();
      expect(spec.fromFen('B/BB/BBB/BBBB/5/6/7/6/5/RRRR/RRR/RR r')).toBeNull();
    });

    it('caps each side at ten pieces in the palette', () => {
      const model = spec.start();
      expect(fullSetLimit(model, spec, { color: 'red', role: 'piece' })).toEqual({
        identity: { color: 'red', role: 'piece' },
        count: 10,
        max: 10,
      });
      model.board.delete('g1');
      expect(fullSetLimit(model, spec, { color: 'red', role: 'piece' })).toBeNull();
      model.board.set('g1', piece('red'));
      model.board.set('d7', piece('red'));
      expect(overFullSet(model, spec)).toEqual({
        identity: { color: 'red', role: 'piece' },
        count: 11,
        max: 10,
      });
    });
  });

  it('go: the start is an empty 9x9 with Black to play, and stones round-trip on Go points', () => {
    const spec = EDITOR_SPECS.go;
    const empty = Array.from({ length: 9 }, () => '9').join('/');
    expect(spec.toFen(spec.start())).toBe(`${empty} b 0 0,0 7`);
    const model = spec.start();
    model.board.set('e5', { faceDown: false, color: 'black', role: 'stone' });
    // Go names its columns A to J without I, so the right edge is j.
    model.board.set('j9', { faceDown: false, color: 'white', role: 'stone' });
    model.board.set('a1', { faceDown: false, color: 'black', role: 'stone' });
    model.turn = 'white';
    const fen = spec.toFen(model);
    expect(fen).toBe('8W/9/9/9/4B4/9/9/9/B8 w 0 0,0 7');
    expect(normalizeStartFen('go', fen)).toEqual({ ok: true, fen });
    expect(boardEntries(spec.fromFen(fen)!.board)).toEqual(boardEntries(model.board));
    expect(spec.fromFen(fen)!.turn).toBe('white');
  });

  it('go: the editor can draw a stone with no liberties; the game refuses it', () => {
    const spec = EDITOR_SPECS.go;
    const model = spec.start();
    model.board.set('a1', { faceDown: false, color: 'white', role: 'stone' });
    model.board.set('a2', { faceDown: false, color: 'black', role: 'stone' });
    model.board.set('b1', { faceDown: false, color: 'black', role: 'stone' });
    const fen = spec.toFen(model);
    // Any point takes a stone: the position as a whole is judged on load.
    expect(
      spec.placementProblem('a1', { faceDown: false, color: 'white', role: 'stone' }, model),
    ).toBeNull();
    const result = normalizeStartFen('go', fen);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('no liberties');
    // A malformed placement does not load at all.
    expect(spec.fromFen('9/9/9 b')).toBeNull();
    expect(spec.fromFen('9/9/9/9/9/9/9/9/X8 b')).toBeNull();
  });

  it('fortress-xiangqi: a pocket on the placement field is dropped, not rejected', () => {
    const spec = EDITOR_SPECS['fortress-xiangqi'];
    const withPocket = 'rnceakq/pp1p1pp/7/7/7/7/PP1P1PP/QKAECNR[Rr] w - - 0 1';
    const model = spec.fromFen(withPocket);
    expect(model).not.toBeNull();
    expect(spec.toFen(model!)).toBe('rnceakq/pp1p1pp/7/7/7/7/PP1P1PP/QKAECNR w - - 0 1');
  });

  it('dark-chess: the start is the standard chess start with all four castling rights', () => {
    const spec = EDITOR_SPECS['dark-chess'];
    expect(spec.toFen(spec.start())).toBe(
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    );
    expect(spec.start().chess).toEqual({
      castling: { K: true, Q: true, k: true, q: true },
      epSquare: null,
    });
  });

  it('dark-chess: castling rights round-trip and chessops spells them the same way', () => {
    const spec = EDITOR_SPECS['dark-chess'];
    const fen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w Qk - 0 1';
    const model = spec.fromFen(fen)!;
    expect(model.chess).toEqual({
      castling: { K: false, Q: true, k: true, q: false },
      epSquare: null,
    });
    expect(spec.toFen(model)).toBe(fen);
    const result = normalizeStartFen('dark-chess', fen);
    expect(result.ok, result.ok ? '' : result.error).toBe(true);
    if (result.ok) expect(result.fen).toBe(fen);
  });

  it('dark-chess: a model without extras writes no rights, and malformed fields read as none', () => {
    const spec = EDITOR_SPECS['dark-chess'];
    const bare: EditorModel = {
      board: spec.start().board,
      turn: 'white',
      flipped: false,
      captured: new Map(),
    };
    expect(spec.toFen(bare).split(' ').slice(2, 4)).toEqual(['-', '-']);
    for (const text of [
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w HAha - 0 1',
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq z9 0 1',
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w',
    ]) {
      const model = spec.fromFen(text);
      expect(model, text).not.toBeNull();
      expect(model!.chess!.epSquare).toBeNull();
      expect(model!.chess!.castling.K).toBe(text.includes('KQkq'));
    }
  });

  it('dark-chess: a right the board cannot honour is dropped on read and on write', () => {
    const spec = EDITOR_SPECS['dark-chess'];
    // White king on e2: K and Q cannot stand, k and q can.
    const read = spec.fromFen('rnbqkbnr/pppppppp/8/8/8/8/PPPPKPPP/RNBQ1BNR b KQkq - 0 1')!;
    expect(read.chess!.castling).toEqual({ K: false, Q: false, k: true, q: true });
    expect(spec.toFen(read).split(' ')[2]).toBe('kq');
    // The same by moving the king after the fact: the FEN follows the board.
    const start = spec.start();
    start.board.delete('e1');
    start.board.set('e2', { faceDown: false, color: 'white', role: 'king' });
    expect(spec.toFen(start).split(' ')[2]).toBe('kq');
    // And a rook leaving its corner takes only its own side's right.
    const rook = spec.start();
    rook.board.delete('a8');
    expect(spec.toFen(rook).split(' ')[2]).toBe('KQk');
  });

  // The duck is the one thing on any of these boards that is not a piece. Every
  // assertion here is about it surviving a place where a piece map would drop it.
  describe('duck-xiangqi', () => {
    const spec = EDITOR_SPECS['duck-xiangqi'];
    const START = 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1';

    it('starts with the duck OFF the board, and that round-trips', () => {
      const start = spec.start();
      // Off the board is a real state, not a missing one: the duck enters as the
      // second half of Red's first turn, so the opening has no duck on it.
      expect(start.duck).toEqual({ square: null });
      expect(spec.toFen(start)).toBe(`${START} -`);
      const back = spec.fromFen(`${START} -`);
      expect(back?.duck).toEqual({ square: null });
      expect(spec.toFen(back!)).toBe(`${START} -`);
    });

    it('a duck on the board rides the seventh field and comes back', () => {
      const model = spec.start();
      model.duck!.square = 'e6';
      const fen = spec.toFen(model);
      expect(fen.split(/\s+/)).toHaveLength(7);
      expect(fen.split(/\s+/)[6]).toBe('e6');
      const back = spec.fromFen(fen)!;
      expect(back.duck).toEqual({ square: 'e6' });
      // And the board came back whole beside it.
      expect(boardEntries(back.board)).toEqual(boardEntries(model.board));
      expect(spec.toFen(back)).toBe(fen);
    });

    it('a six-field paste reads as the duck not yet on the board', () => {
      expect(spec.fromFen(START)?.duck).toEqual({ square: null });
    });

    it('the duck is never a palette entry, and its brush is colourless', () => {
      for (const color of spec.colors) {
        expect(spec.palette(color).map((entry) => entry.labelKey)).not.toContain('editor.duck');
      }
      expect(spec.tileEntry).toBeNull();
      expect(spec.duckEntry?.role).toBe('duck');
      expect(spec.duckEntry?.svg()).toContain('<svg');
    });

    it('the duck cannot go on an occupied point, and a piece cannot go on the duck', () => {
      const model = spec.start();
      // a1 holds a red chariot in the start position.
      expect(spec.placementProblem('a1', DUCK_SUBJECT, model)?.key).toBe('editor.duckOnPiece');
      expect(spec.placementProblem('e6', DUCK_SUBJECT, model)).toBeNull();
      model.duck!.square = 'e6';
      expect(
        spec.placementProblem('e6', { faceDown: false, color: 'red', role: 'cannon' }, model)?.key,
      ).toBe('editor.pieceOnDuck');
      expect(
        spec.placementProblem('e5', { faceDown: false, color: 'red', role: 'cannon' }, model),
      ).toBeNull();
    });

    it('the kernel refuses a FEN whose duck shares a point with a piece', () => {
      expect(spec.fromFen(`${START} e1`)).toBeNull();
      // And one whose generals face down a clear file, with no duck to block it.
      expect(spec.fromFen('4k4/9/9/9/9/9/9/9/9/4K4 w - - 0 1 -')).toBeNull();
      // The same position IS legal with the duck standing between them, which is
      // the clearest proof the seventh field is part of the position.
      expect(spec.fromFen('4k4/9/9/9/9/9/9/9/9/4K4 w - - 0 1 e5')?.duck).toEqual({ square: 'e5' });
    });

    it('cloneModel copies the duck rather than sharing it', () => {
      const model = spec.start();
      model.duck!.square = 'e6';
      const copy = cloneModel(model);
      copy.duck!.square = 'e7';
      expect(model.duck).toEqual({ square: 'e6' });
      expect(copy.duck).toEqual({ square: 'e7' });
      // And a model with no duck field keeps none.
      expect(cloneModel(EDITOR_SPECS.xiangqi.start()).duck).toBeUndefined();
    });
  });

  it('dark-chess: en passant candidates follow the side to move and round-trip', () => {
    const spec = EDITOR_SPECS['dark-chess'];
    // White pawn on e4 with e2 and e3 empty; black to move -> e3 is the one square.
    const model = spec.fromFen('4k3/8/8/8/4P3/8/8/4K3 b - - 0 1')!;
    expect(enPassantCandidates(model.board, 'black')).toEqual(['e3']);
    // The same board with white to move offers nothing (no black pawn on rank 5).
    expect(enPassantCandidates(model.board, 'white')).toEqual([]);
    model.chess!.epSquare = 'e3';
    const fen = spec.toFen(model);
    expect(fen).toBe('4k3/8/8/8/4P3/8/8/4K3 b - e3 0 1');
    const result = normalizeStartFen('dark-chess', fen);
    expect(result.ok, result.ok ? '' : result.error).toBe(true);
    if (result.ok) expect(result.fen).toBe(fen);
    expect(spec.fromFen(fen)!.chess!.epSquare).toBe('e3');
    // A blocked origin or landing square rules the file out.
    const blocked = spec.fromFen('4k3/8/8/8/3PP3/3P4/4N3/4K3 b - - 0 1')!;
    expect(enPassantCandidates(blocked.board, 'black')).toEqual([]);
    // Mirrored for black's double step with white to move.
    const black = spec.fromFen('4k3/8/8/2p5/8/8/8/4K3 w - - 0 1')!;
    expect(enPassantCandidates(black.board, 'white')).toEqual(['c6']);
    // A stale ep square (wrong side to move) is dropped on read.
    expect(spec.fromFen('4k3/8/8/8/4P3/8/8/4K3 w - e3 0 1')!.chess!.epSquare).toBeNull();
  });
});

describe('placement grammar', () => {
  const grammar: PlacementGrammar = {
    files: 3,
    ranks: 2,
    roleChar: { king: 'K', pawn: 'P' },
    upper: 'white',
    lower: 'black',
    faceDown: 'coloured',
    square: (file, rank) => `${'abc'[file]}${rank}`,
  };

  it('writes ranks top-down with run-length empties and reads them back', () => {
    const board: EditorBoard = new Map([
      ['a2', { faceDown: false, color: 'black', role: 'king' }],
      ['c1', { faceDown: false, color: 'white', role: 'pawn' }],
      ['b1', { faceDown: true, color: 'black' }],
    ]);
    const text = writePlacement(board, grammar);
    expect(text).toBe('k2/1xP');
    expect(boardEntries(readPlacement(text, grammar)!)).toEqual(boardEntries(board));
  });

  it('rejects ranks that run long or short and unknown letters', () => {
    expect(readPlacement('kkkk/3', grammar)).toBeNull();
    expect(readPlacement('k1/3', grammar)).toBeNull();
    expect(readPlacement('q2/3', grammar)).toBeNull();
    expect(readPlacement('3', grammar)).toBeNull();
  });

  it('never writes X for a grammar without face-down pieces', () => {
    const plain: PlacementGrammar = { ...grammar, faceDown: undefined };
    expect(readPlacement('x2/3', plain)).toBeNull();
  });
});
