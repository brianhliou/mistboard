import { darkChessVariant, type GameState } from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import { svgTextLabels } from '../svg-labels.js';
import type { Article, ArticleBlock } from '../types.js';
import { mistyMemoryArticle } from './misty-memory.js';
import {
  BIG_GAME,
  BOARD_BITS_PER_SQUARE,
  EXAMPLE_NEW_RECORD,
  EXAMPLE_OLD_RECORD,
  FIX1_ALONE,
  FIXED_UPDATE_PARTS,
  HEAVY_GAMES,
  LIST_MB_AFTER,
  hashSetMb,
  LIST_GROWTH,
  LIST_MB_BEFORE,
  MISTY_MEMORY,
  NEW_RECORD_PARTS,
  OLD_RECORD_PARTS,
  SHAKO_TEST_SLEEPS,
  WAKE_TEST,
  REAL_GAMES_FLAGS_ON,
  OLD_SET_DATA_MB,
  OLD_SET_EMPTY_MILLIONS,
  OLD_SET_SLOTS_MILLIONS,
  OPP_RECORD_BITS,
  ORIGINAL_UPDATE_PARTS,
  PACKED_FIELDS,
  PAPER_LIST_BILLIONS,
  PRICE,
  REAL_GAMES,
  REPEATED_BYTES,
  SLOT_EXAMPLE,
  STOCKFISH_MB,
  UPDATE_MEMORY,
} from './misty-memory-data.js';
import { exampleBytesSvg, storageSvg } from './misty-memory-figures.js';

const svgOf = (svg: string | (() => string)): string => (typeof svg === 'function' ? svg() : svg);

// Every word a reader sees in one block: prose, table cells, captions, figure
// labels and tooltips, stepper narratives, board labels and buttons.
function blockText(b: ArticleBlock): string[] {
  const caption = 'caption' in b && typeof b.caption === 'string' ? [b.caption] : [];
  switch (b.kind) {
    case 'paragraph':
      return [b.text];
    case 'list':
      return b.items;
    case 'table':
      return [...b.headers, ...b.rows.flat(), ...caption];
    case 'raw-svg':
      return [...svgTextLabels(svgOf(b.svg)), ...caption];
    case 'raw-svg-stepper':
      return [...b.steps.flatMap((s) => [...svgTextLabels(svgOf(s.svg)), s.narrative ?? '']), ...caption];
    case 'cta':
      return b.buttons.map((btn) => btn.label);
    default:
      return [JSON.stringify(b).match(/"label":"[^"]*"/g)?.join(' ') ?? '', ...caption];
  }
}

// What a reader sees, without link targets: title, summary, TL;DR, headings and
// every block.
function readerText(article: Article): string {
  const blocks = [...(article.intro ?? []), ...(article.sections ?? []).flatMap((s) => s.blocks ?? [])];
  const headings = (article.sections ?? []).map((s) => s.heading ?? '');
  return [article.title, article.summary, ...(article.tldr ?? []), ...headings, ...blocks.flatMap(blockText)]
    .join('\n')
    .replace(/\]\([^)]*\)/g, ']');
}

// Every number token in the text: digits with thousands commas or a decimal
// point kept whole, so "1.7" is one number and "7,017" is one number.
function numbersIn(text: string): string[] {
  // Chess squares ("e4", "Nc6") are not numbers.
  const prose = text.replace(/\b[KQRBN]?[a-h][1-8]\b/gi, '');
  return (prose.match(/\d+(?:[.,]\d+)*/g) ?? []).map((n) => n.replace(/[.,]$/, ''));
}

// Worked out from the data module here, not through the article, so the two
// are compared rather than one quoted back to itself. Move times are charted in
// whole seconds, so their roundings are allowed too; the fixes are named 1 to 3.
function allowedNumbers(): Set<string> {
  const values: (number | string)[] = [
    ...Object.values(MISTY_MEMORY),
    ...Object.values(OPP_RECORD_BITS),
    ...PACKED_FIELDS.map((f) => f.bytes),
    BOARD_BITS_PER_SQUARE,
    ...Object.values(OLD_RECORD_PARTS),
    ...Object.values(NEW_RECORD_PARTS),
    LIST_MB_BEFORE,
    LIST_MB_AFTER,
    OLD_SET_DATA_MB,
    OLD_SET_SLOTS_MILLIONS,
    ...Object.values(ORIGINAL_UPDATE_PARTS),
    ...Object.values(FIXED_UPDATE_PARTS),
    ...Object.values(PRICE),
    PAPER_LIST_BILLIONS,
    ...Object.values(SLOT_EXAMPLE),
    ...Object.values(BIG_GAME),
    ...Object.values(REAL_GAMES),
    OLD_SET_EMPTY_MILLIONS,
    REPEATED_BYTES,
    STOCKFISH_MB,
    REAL_GAMES_FLAGS_ON.day,
    Math.round(WAKE_TEST.railwayMs.min / 1000),
    Math.round(WAKE_TEST.railwayMs.max / 1000),
    MISTY_MEMORY.newTrimMillions - MISTY_MEMORY.capMillions,
    Math.round(MISTY_MEMORY.meanMoveAllAfter),
    ...UPDATE_MEMORY.flatMap((r) => [r.oldListMb, r.newPositionsMb, r.oldListMb + r.newPositionsMb]),
    ...LIST_GROWTH.flatMap((m, i) => [i + 1, m.afterWhite, m.afterBlack]),
    ...HEAVY_GAMES.flatMap((g) => [
      g.seed,
      g.plies,
      g.beforeMb,
      g.afterMb,
      g.capFires,
      Math.round(g.maxMoveBefore),
      Math.round(g.maxMoveAfter),
    ]),
    1,
    2,
    3,
  ];
  return new Set(values.map((v) => (typeof v === 'number' ? v.toLocaleString('en-US') : v)));
}

function strayNumbers(text: string): string[] {
  const allowed = allowedNumbers();
  return numbersIn(text).filter((n) => !allowed.has(n));
}

describe('misty-memory numbers', () => {
  it('states no number the data module does not hold', () => {
    expect(strayNumbers(readerText(mistyMemoryArticle))).toEqual([]);
  });

  it('states the headline numbers', () => {
    const found = new Set(numbersIn(readerText(mistyMemoryArticle)));
    for (const n of [
      MISTY_MEMORY.heaviestBeforeMb,
      MISTY_MEMORY.heaviestAfterMb,
      MISTY_MEMORY.benchGames,
      MISTY_MEMORY.bytesBefore,
      MISTY_MEMORY.bytesAfter,
      MISTY_MEMORY.slowerLowSeconds,
      MISTY_MEMORY.slowerHighSeconds,
    ]) {
      expect(found.has(n.toLocaleString('en-US')), `missing ${n}`).toBe(true);
    }
  });

  it('catches a planted wrong number', () => {
    const planted = `${readerText(mistyMemoryArticle)}\nThe heaviest game reached 7,018 MB and 1.8 GB.`;
    expect(strayNumbers(planted)).toEqual(['7,018', '1.8']);
  });

  it('reads the figures, so a wrong number on a chart is caught', () => {
    const text = readerText(mistyMemoryArticle);
    expect(text).toContain('4,721 MB');
    expect(text).toContain('7,017 MB');
    const planted = `${text}\n${svgTextLabels('<svg><text>7,107 MB</text></svg>').join(' ')}`;
    expect(strayNumbers(planted)).toEqual(['7,107']);
  });

  it('draws no figure tag with a repeated attribute, which the browser would ignore', () => {
    const repeated = (svg: string) =>
      (svg.match(/<[a-z][^>]*>/gi) ?? []).filter((tag) => {
        const names = [...tag.matchAll(/\s([a-z-]+)="/g)].map((m) => m[1]);
        return new Set(names).size !== names.length;
      });
    expect(repeated('<svg><text fill="a" fill="b">x</text></svg>')).toHaveLength(1);
    const blocks = [...(mistyMemoryArticle.intro ?? []), ...(mistyMemoryArticle.sections ?? []).flatMap((s) => s.blocks ?? [])];
    const svgs = blocks.flatMap((b) =>
      b.kind === 'raw-svg' ? [svgOf(b.svg)] : b.kind === 'raw-svg-stepper' ? b.steps.map((st) => svgOf(st.svg)) : [],
    );
    expect(svgs.length).toBe(6);
    expect(svgs.flatMap(repeated)).toEqual([]);
  });

  it('keeps the Shako passage to what we saw and what we hope to do', () => {
    const text = readerText(mistyMemoryArticle);
    expect(SHAKO_TEST_SLEEPS).toBe(3);
    expect(text).toContain('The machine slept three times');
    expect(text).toContain('Later on, we’d like to try them on Shako too.');
    expect(text).toContain('For now, the bots you play here stay where they are.');
    // Shako is prepaid and we never added a card, so the post says whose credit it was.
    expect(text).toContain('using credit Shako gave us');
    expect(text).not.toMatch(/(hosted|running|runs) on Shako/i);
  });

  it('gives the wake times from the recorded test', () => {
    const text = readerText(mistyMemoryArticle);
    expect(WAKE_TEST.tries).toBe(5);
    expect(text).toContain('woke it five more times');
    expect(WAKE_TEST.shakoMs.max).toBeLessThan(1000);
    expect(text).toContain('it answered in under a second every time');
    const railwayS = `${Math.round(WAKE_TEST.railwayMs.min / 1000)} to ${Math.round(WAKE_TEST.railwayMs.max / 1000)} seconds`;
    expect(railwayS).toBe('43 to 62 seconds');
    expect(text).toContain(`took ${railwayS} to answer`);
  });

  it('derives the record arithmetic from the byte counts', () => {
    expect(PACKED_FIELDS.reduce((sum, f) => sum + f.bytes, 0)).toBe(MISTY_MEMORY.bytesBefore);
    expect(OPP_RECORD_BITS.total / 8).toBe(MISTY_MEMORY.bytesAfter);
    expect(OPP_RECORD_BITS.boardMaxBits).toBe(
      OPP_RECORD_BITS.squares + OPP_RECORD_BITS.roleBits * OPP_RECORD_BITS.maxOpponentPieces,
    );
    expect(
      OPP_RECORD_BITS.boardMaxBits + OPP_RECORD_BITS.castleBits + OPP_RECORD_BITS.halfmoveBits + OPP_RECORD_BITS.epBits,
    ).toBe(OPP_RECORD_BITS.total);
    expect(OPP_RECORD_BITS.squares * BOARD_BITS_PER_SQUARE).toBe((PACKED_FIELDS.find((f) => f.label === 'board')?.bytes ?? 0) * 8);
    expect(MISTY_MEMORY.newTrimMillions).toBe(MISTY_MEMORY.capMillions * 1.25);
    expect(MISTY_MEMORY.oldTrimMillions).toBe(MISTY_MEMORY.capMillions * 2);
  });

  it('splits each update into parts that add back up to it', () => {
    const sum = (o: object) => Object.values(o).reduce((a: number, b: number) => a + b, 0);
    const total = (i: number) => UPDATE_MEMORY[i]!.oldListMb + UPDATE_MEMORY[i]!.newPositionsMb;
    expect(sum(ORIGINAL_UPDATE_PARTS)).toBe(total(0));
    expect(sum(FIXED_UPDATE_PARTS)).toBe(total(3));
    // "More than half were empty".
    expect(OLD_SET_SLOTS_MILLIONS).toBe(67);
    expect(OLD_SET_SLOTS_MILLIONS).toBeGreaterThan(2 * MISTY_MEMORY.oldTrimMillions);
    expect(PRICE.perOldGameMonth).toBe(PRICE.perGbMonth * MISTY_MEMORY.budgetGb);
    expect(Math.round(MISTY_MEMORY.meanMoveAllBefore)).toBe(Math.round(MISTY_MEMORY.meanMoveAllAfter));
  });

  it('keeps the storage example true to the full set', () => {
    const { positions, oldSlots, repeats, newSlots } = SLOT_EXAMPLE;
    expect(newSlots).toBe(positions + repeats);
    expect(positions / oldSlots).toBeCloseTo(MISTY_MEMORY.oldTrimMillions / OLD_SET_SLOTS_MILLIONS, 2);
    // The letters are translate="no" (a bare "D" is a draw in the zh dictionary).
    const letters = [...storageSvg().matchAll(/<text\b[^>]*translate="no"[^>]*>([A-J])<\/text>/g)].map((m) => m[1]);
    expect(letters).toHaveLength(positions + newSlots);
    expect(new Set(letters.slice(0, positions)).size).toBe(positions);
    expect(new Set(letters.slice(positions)).size).toBe(positions);
  });

  it('keeps the real-game peak under the headline 1 GB', () => {
    expect(Math.round(991_836 / 1024)).toBe(REAL_GAMES.peakMb);
    expect(REAL_GAMES.peakMb).toBeLessThan(1000);
    expect(readerText(mistyMemoryArticle)).toContain(`${REAL_GAMES.peakMb} MB`);
  });

  it('backs the closing section with the record', () => {
    expect(BIG_GAME).toEqual({ millions: 82, gbBefore: 4.6, gbAfter: 1.3 });
    // "Only about one time in five".
    expect(Math.round(BIG_GAME.millions / MISTY_MEMORY.capMillions)).toBe(5);
    // "An eighth of the memory": both the heaviest game and one full update.
    const sum = (o: object) => Object.values(o).reduce((a: number, b: number) => a + b, 0);
    expect(Math.round(sum(ORIGINAL_UPDATE_PARTS) / sum(FIXED_UPDATE_PARTS))).toBe(8);
    expect(MISTY_MEMORY.heaviestBeforeMb / MISTY_MEMORY.heaviestAfterMb).toBeGreaterThan(7.4);
    // "On its own this saved little": no heavy game fell by more than about a tenth.
    const game = (seed: number) => HEAVY_GAMES.find((g) => g.seed === seed)!.beforeMb;
    expect(FIX1_ALONE.seed20AfterMb / game(20)).toBeGreaterThan(0.89);
    expect(FIX1_ALONE.seed1AfterMb / game(1)).toBeGreaterThan(0.89);
  });

  it('splits both records into parts that add back up to them', () => {
    const sum = (o: object) => Object.values(o).reduce((a: number, b: number) => a + b, 0);
    expect(sum(OLD_RECORD_PARTS)).toBe(MISTY_MEMORY.bytesBefore);
    expect(sum(NEW_RECORD_PARTS)).toBe(MISTY_MEMORY.bytesAfter);
    // All 16 pieces a side, as on the three boards: 4 bits a piece before and after.
    const { maxOpponentPieces: pieces, roleBits, squares } = OPP_RECORD_BITS;
    expect((pieces * BOARD_BITS_PER_SQUARE) / 8).toBe(OLD_RECORD_PARTS.opponent);
    expect((pieces * (1 + roleBits)) / 8).toBe(NEW_RECORD_PARTS.opponent);
    expect((squares - pieces) / 8).toBe(NEW_RECORD_PARTS.otherSquares);
    const field = (label: string) => PACKED_FIELDS.find((f) => f.label === label)!.bytes;
    expect(OLD_RECORD_PARTS.misty + OLD_RECORD_PARTS.opponent + OLD_RECORD_PARTS.otherSquares).toBe(field('board'));
    expect(OLD_RECORD_PARTS.shared).toBe(field('move number') + field('side to move'));
  });

  // The engine printed these bytes; here the site's own board is put through the
  // two layouts in the engine's source, so a mistyped digit fails.
  it('draws the bytes the engine stores for the knight c6 board', () => {
    let state = darkChessVariant.createInitialState('bytes');
    for (const [from, to] of [['e2', 'e4'], ['e7', 'e5'], ['g1', 'f3'], ['b8', 'c6']] as const) {
      state = darkChessVariant.applyMove(state, { from, to } as Parameters<typeof darkChessVariant.applyMove>[1]);
    }
    const roles = ['pawn', 'knight', 'bishop', 'rook', 'queen', 'king'];
    const board = state.board as Record<string, { color: string; role: string } | undefined>;
    const code = (sq: number) => {
      const piece = board[`${'abcdefgh'[sq % 8]}${Math.floor(sq / 8) + 1}`];
      return piece ? roles.indexOf(piece.role) + 1 + (piece.color === 'white' ? 0 : 6) : 0;
    };
    const ranks = [7, 6, 5, 4, 3, 2, 1, 0].map((r) => [0, 1, 2, 3, 4, 5, 6, 7].map((f) => code(r * 8 + f).toString(16)).join(''));
    expect(EXAMPLE_OLD_RECORD.board).toEqual(ranks);

    let bits = '';
    for (let group = 0; group < 4; group++) {
      for (let i = 15; i >= 0; i--) {
        const c = code(group * 16 + i);
        bits += c > 6 ? `1${(c - 6).toString(2).padStart(3, '0')}` : '0';
      }
    }
    // Both of Black's castling rights, the count of quiet moves, no en passant.
    expect(state.halfmoveClock).toBe(2);
    bits += `11${(2).toString(2).padStart(10, '0')}0000`;
    expect(bits).toHaveLength(MISTY_MEMORY.bytesAfter * 8);
    const hex = (bits.match(/.{4}/g) ?? []).map((n) => Number.parseInt(n, 2).toString(16)).join('');
    expect(EXAMPLE_NEW_RECORD.join('')).toBe(hex);

    // The figure draws exactly those digits, plus the old record's other fields.
    const drawn = [...exampleBytesSvg().matchAll(/<text translate="no"[^>]*>(.*?)<\/text>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, ''));
    const { castling, halfmoves, moveNumber, enPassantAndTurn } = EXAMPLE_OLD_RECORD;
    const before = [...ranks, moveNumber, `${enPassantAndTurn}····`, '········', ...castling, halfmoves];
    expect(drawn).toEqual([...before, ...EXAMPLE_NEW_RECORD]);
    expect(before.join('')).toHaveLength(MISTY_MEMORY.bytesBefore * 2);
  });

  it('counts the hash set the way the allocator did', () => {
    expect(hashSetMb(32)).toBe(3_825);
    expect(hashSetMb(20)).toBe(1_913);
    expect(hashSetMb(32)).toBeGreaterThan(2 * OLD_SET_DATA_MB);
  });

  // The engine counted the table; the site's own rules recount its first three
  // moves here, so the two agree on what White can tell apart.
  it('recounts the start of the list with the site rules', () => {
    const from = darkChessVariant.createInitialState('count');
    const step = (s: GameState, uci: string) =>
      darkChessVariant.applyMove(s, { from: uci.slice(0, 2), to: uci.slice(2, 4) } as Parameters<typeof darkChessVariant.applyMove>[1]);
    const seen = (s: GameState) => {
      const v = darkChessVariant.getPlayerView(s, 'white');
      return JSON.stringify([[...v.visibleSquares].sort(), Object.entries(v.board).sort()]);
    };
    // The engine stores an en passant square only when a pawn could capture
    // there; the site stores one after every two-step push. White has no pawn on
    // its fifth rank in these moves, so the engine stores none, and the key
    // leaves it out.
    const key = (s: GameState) => {
      const onFifth = Object.entries(s.board).some(([sq, p]) => sq[1] === '5' && p?.color === 'white' && p.role === 'pawn');
      if (onFifth) throw new Error('en passant is possible here: compare it');
      return JSON.stringify([Object.entries(s.board).sort(), s.castlingRights, s.halfmoveClock]);
    };
    const unique = (list: GameState[]) => [...new Map(list.map((s) => [key(s), s])).values()];
    let truth = from;
    let list = [from];
    const sizes: number[] = [];
    for (const [white, black] of [['e2e4', 'e7e5'], ['g1f3', 'b8c6'], ['f1c4', 'f8c5']] as const) {
      truth = step(truth, white);
      list = unique(list.map((s) => step(s, white)).filter((s) => seen(s) === seen(truth)));
      sizes.push(list.length);
      truth = step(truth, black);
      const view = seen(truth);
      list = unique(
        list.flatMap((s) => darkChessVariant.getLegalMoves(s, 'black').map((m) => darkChessVariant.applyMove(s, m))).filter((s) => seen(s) === view),
      );
      sizes.push(list.length);
    }
    expect(sizes).toEqual(LIST_GROWTH.slice(0, 3).flatMap((m) => [m.afterWhite, m.afterBlack]));
  });

  it('keeps the slower-move range consistent with the games', () => {
    const capped = HEAVY_GAMES.filter((g) => g.capFires > 0);
    // The gap between the rounded times the post shows (50 to 64, 57 to 65). FW4 rounds down: "7–14 s slower".
    const slower = capped.map((g) => Math.round(g.maxMoveAfter) - Math.round(g.maxMoveBefore)).sort((a, b) => a - b);
    expect(slower).toEqual([MISTY_MEMORY.slowerLowSeconds, MISTY_MEMORY.slowerHighSeconds]);
    const uncapped = HEAVY_GAMES.filter((g) => g.capFires === 0);
    expect(uncapped.every((g) => g.maxMoveAfter < g.maxMoveBefore)).toBe(true);
  });

  it('keeps the headline consistent with the table', () => {
    const heaviest = HEAVY_GAMES.reduce((a, b) => (b.beforeMb > a.beforeMb ? b : a));
    expect(heaviest.beforeMb).toBe(MISTY_MEMORY.heaviestBeforeMb);
    expect(Math.max(...HEAVY_GAMES.map((g) => g.afterMb))).toBe(MISTY_MEMORY.heaviestAfterMb);
    expect(Math.round(MISTY_MEMORY.heaviestBeforeMb / 1000)).toBe(MISTY_MEMORY.headlineBeforeGb);
    expect(HEAVY_GAMES.every((g) => g.afterMb < MISTY_MEMORY.headlineAfterUnderGb * 1000)).toBe(true);
  });
});
