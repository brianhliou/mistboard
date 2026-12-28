import {
  applyFFQBanqiMove,
  applyGomokuRoomMove,
  applyThreeKingdomsBanqiMove,
  CHINESE_CHECKERS_DEFAULT_RULES,
  chineseCheckersKernelState,
  chineseCheckersPosition,
  createChineseCheckersRoomState,
  createGomokuRoomState,
  createInitialFFQBanqiState,
  FFQ_BANQI_FACE_UP_SQUARES,
  type FFQBanqiState,
  ffqBanqiStateToDealtFen,
  ffqBanqiStateToFen,
  formatChineseCheckersMove,
  GOMOKU_DEALT_OPENINGS,
  GOMOKU_OPENINGS,
  type GomokuOpening,
  getChineseCheckersLegalMoves,
  getThreeKingdomsBanqiLegalMoves,
  gomokuFen,
  normalizeStartFen,
  parseFFQBanqiFen,
  parseGomokuFen,
  parseGoPosition,
  parseThreeKingdomsBanqiFen,
  threeKingdomsBanqiStateToEngineFen,
} from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ANALYSIS_VARIANTS, type AnalysisVariantId } from './analysis-catalog.js';
import { seededRng } from './editor/editor-deal.js';
import { EDITOR_SPECS } from './editor/editor-specs.js';
import { ffqBanqiOffered } from './ffq-banqi-access.js';
import {
  createGomokuImportPanel,
  gomokuAnalysisHref,
  parseGomokuExport,
  readGomokuAnalysisGame,
} from './gomoku-analysis-import.js';
import { ensureLocaleCatalog, t } from './i18n/catalog.js';
import type { Locale } from './i18n/locale.js';
import * as ceval from './review/engine/ceval.js';
import { setResolvedAdmin } from './signed-in-state.js';
import {
  dealShuffleOffered,
  mountDealtAnalysis,
  mountVariantAnalysisPage,
} from './variant-analysis.js';

// The /analysis/<variant> ingress for the seven non-xiangqi boards (jsdom; the
// wasm engines never load here). The contract under test is the URL:
//   - a hidden-deal variant always ends up with a six-field DEALT fen in ?fen=
//     (a bare route mints one, a public paste is sampled once and pinned, a
//     dealt fen is honoured verbatim), while the FEN box shows the PUBLIC fen;
//   - ?moves= seeds the tree; an invalid ?fen= shows a fresh board and, on a
//     dealt variant, an error in the import panel (#1308);
//   - FEN-capable boards carry the editable FEN + moves import block; the gated
//     Gomoku tree board deliberately has no FEN importer (its board editor, #1372,
//     reads one).

type VariantId = Exclude<AnalysisVariantId, 'xiangqi'>;

const DEALT = ['banqi', 'jieqi', 'jungle-flip'] as const satisfies readonly VariantId[];
type DealtId = (typeof DEALT)[number];

// Public five-field starts (no hidden field) and a matching hidden field whose
// first-in-board-order tile (or, for jieqi, the a1 home square) is pinned.
const PUBLIC_START: Record<DealtId, string> = {
  banqi: 'XXXXXXXX/XXXXXXXX/XXXXXXXX/XXXXXXXX - G1A2E2R2H2C2S5g1a2e2r2h2c2s5 0 1',
  jieqi:
    'xxxxkxxxx/9/1x5x1/x1x1x1x1x/9/9/X1X1X1X1X/1X5X1/9/XXXXKXXXX w R2A2C2P5N2B2r2a2c2p5n2b2 0 1',
  'jungle-flip': 'XXXX/XXXX/XXXX/XXXX - R1C1D1W1P1T1L1E1r1c1d1w1p1t1l1e1 0 0',
};
const PINNED_HIDDEN: Record<DealtId, string> = {
  // a4 (first square in board order) is the red general.
  banqi: 'GAAEERRHHCCSSSSSgaaeerrhhccsssss',
  // Black home squares first (rank 10, 8, 7), then red (rank 4, 3, 1): a1 is a horse.
  jieqi: 'rnbaabnrccpppppPPPPPCCNRABABRN',
  // a4 (first square in board order) is the red rat.
  'jungle-flip': 'RCDWPTLErcdwptle',
};
// A mid-game PUBLIC fen with revealed pieces, to prove the placement is honoured.
const PUBLIC_MIDGAME: Record<DealtId, string> = {
  banqi: 'G2X4/8/8/3XX2S r R1s2 3 12',
  jieqi: '4k4/9/9/9/9/9/9/9/9/X3K3R w R1 0 1',
  'jungle-flip': 'RXXX/XXXX/XXXX/XXXc r C1D1W1P1T1L1E1r1d1w1p1t1l1e1 0 3',
};

function picker(): HTMLElement {
  const el = document.createElement('div');
  el.className = 'analysis-variant-picker';
  return el;
}

async function mountAt(id: VariantId, query = ''): Promise<HTMLElement> {
  window.history.replaceState(null, '', `/analysis/${id}${query}`);
  const root = document.createElement('div');
  document.body.append(root);
  await mountVariantAnalysisPage(root, id, picker());
  return root;
}

const urlFen = (): string | null => new URLSearchParams(window.location.search).get('fen');
const lineInUrl = (): string | null => new URLSearchParams(window.location.search).get('moves');
const fenBox = (root: HTMLElement): HTMLInputElement =>
  root.querySelector<HTMLInputElement>('.review-import input')!;
const clickSquare = (root: HTMLElement, square: string): void => {
  const hit = root.querySelector(`[data-square="${square}"]`);
  if (!hit) throw new Error(`square ${square} not found`);
  hit.dispatchEvent(new MouseEvent('click', { bubbles: true }));
};
const menuItem = (root: HTMLElement, label: string): HTMLButtonElement | undefined =>
  [...root.querySelectorAll<HTMLButtonElement>('.move-nav-menu__item')].find(
    (b) => b.textContent?.trim() === label,
  );

/** The first action on each dealt variant's bare-route root (all face-down): a
 *  flip for the two symmetric variants, a dark piece's first step for jieqi. */
const FIRST_MOVE: Record<(typeof DEALT)[number], { clicks: string[]; token: string }> = {
  banqi: { clicks: ['a1'], token: 'a1-a1' },
  'jungle-flip': { clicks: ['a1'], token: 'a1-a1' },
  jieqi: { clicks: ['a1', 'a2'], token: 'a1-a2' },
};

afterEach(() => {
  window.dispatchEvent(new Event('pagehide'));
  window.localStorage?.clear?.();
  setResolvedAdmin(undefined);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

describe('Jieqi standalone rule selection', () => {
  it.each([
    '',
    PUBLIC_START.jieqi,
    `${PUBLIC_START.jieqi} ${PINNED_HIDDEN.jieqi}`,
    PUBLIC_MIDGAME.jieqi,
    `${PUBLIC_START.jieqi.replace(' 0 1', ' 85 1')} ${PINNED_HIDDEN.jieqi}`,
  ])('uses jqe-v1 only for the engine without game provenance, including FEN %s', async (fen) => {
    vi.spyOn(ceval, 'cevalSupported').mockReturnValue(true);
    const evaluate = vi.fn(async (_request: ceval.CevalRequest) => ({
      depth: 0,
      seldepth: 0,
      nodes: 0,
      nps: 0,
      lines: [],
    }));
    vi.spyOn(ceval, 'createCeval').mockReturnValue({
      variant: 'jieqi',
      preload: async () => {},
      evaluate,
      stop: vi.fn(),
      dispose: vi.fn(),
    });
    const root = await mountAt('jieqi', fen ? `?fen=${encodeURIComponent(fen)}` : '');
    root.querySelector<HTMLButtonElement>('.engine-panel__switch')!.click();
    await vi.waitFor(() => expect(evaluate).toHaveBeenCalled());
    expect(evaluate.mock.lastCall![0]).toMatchObject({ jieqiRule: 'jqe-v1', movesUci: [] });
    expect(evaluate.mock.lastCall![0].initialFen?.split(' ')).toHaveLength(5);
    if (fen.includes(' 85 ')) {
      // A quiet move from clock 85 must remain playable locally. A terminal
      // position has no side to move and cannot issue another engine request.
      clickSquare(root, 'i4');
      clickSquare(root, 'i5');
      expect(fenBox(root).value.split(' ')[1]).toBe('b');
      await vi.waitFor(() => expect(evaluate).toHaveBeenCalledTimes(2));
      expect(evaluate.mock.lastCall![0].jieqiRule).toBe('jqe-v1');
      expect(evaluate.mock.lastCall![0].initialFen?.split(' ')[3]).toBe('86');
    }
  });
});

// Go 9x9 (#1231): the board behind goOffered(), both sides moved by hand, the
// line mirrored into ?moves=, a ?fen= position from the editor or "Analyse
// from here", and the engine fed the kernel position string.
describe('Go analysis board', () => {
  const clickPoint = (root: HTMLElement, point: number): void => {
    const hit = root.querySelector(`[data-go-point="${point}"]`);
    if (!hit) throw new Error(`point ${point} not found`);
    hit.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  };
  // Points count from the bottom left, row by row: E5 is the centre, 40.
  const E5 = 40;
  const stones = (root: HTMLElement) => root.querySelectorAll('.go-stone').length;
  const movesParam = (): string | null => new URLSearchParams(window.location.search).get('moves');

  it('refuses the direct mount for a non-admin with the flag off', async () => {
    vi.stubEnv('VITE_GO_ENABLED', 'false');
    setResolvedAdmin(false);
    const root = await mountAt('go');
    expect(root.textContent).toMatch(/Go unavailable/i);
    expect(root.querySelector('.review-shell')).toBeNull();
  });

  it('plays both sides by hand and mirrors the line into ?moves=', async () => {
    vi.stubEnv('VITE_GO_ENABLED', 'true');
    const root = await mountAt('go');
    expect(stones(root)).toBe(0);
    clickPoint(root, E5);
    expect(stones(root)).toBe(1);
    clickPoint(root, E5 + 1);
    expect(stones(root)).toBe(2);
    expect(movesParam()).toBe('E5 F5');
    // A ?moves= line opens at its end.
    const seeded = await mountAt('go', '?moves=E5 F5 E4');
    expect(stones(seeded)).toBe(3);
  });

  it('opens a ?fen= position, ready to play on even after two passes', async () => {
    vi.stubEnv('VITE_GO_ENABLED', 'true');
    const counted = '9/9/9/9/4B4/9/9/9/9 w 2 0,0 7';
    const parsed = parseGoPosition(counted);
    expect(parsed.ok && parsed.state.phase).toBe('scoring');
    const root = await mountAt('go', `?fen=${encodeURIComponent(counted)}`);
    expect(stones(root)).toBe(1);
    clickPoint(root, E5 + 1);
    expect(stones(root)).toBe(2);
    // A stone with no liberties is no position: the board opens empty.
    const refused = await mountAt(
      'go',
      `?fen=${encodeURIComponent('9/9/9/9/9/9/9/B8/WB7 b 0 0,0 7')}`,
    );
    expect(stones(refused)).toBe(0);
  });

  it('opens the position on the board in the editor, and reads it back', async () => {
    vi.stubEnv('VITE_GO_ENABLED', 'true');
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
    const editorFen = (root: HTMLElement) => {
      menuItem(root, 'Board editor')!.click();
      const href = new URL(String(assign.mock.lastCall![0]), 'http://x');
      expect(href.pathname).toBe('/editor/go');
      return href.searchParams.get('fen')!;
    };
    const root = await mountAt('go', '?moves=E5 F5 E4');
    const fen = editorFen(root);
    expect(fen).toBe('9/9/9/9/4BW3/4B4/9/9/9 w 0 0,0 7');
    expect(normalizeStartFen('go', fen)).toEqual({ ok: true, fen });
    const spec = EDITOR_SPECS.go;
    expect([...spec.fromFen(fen)!.board.keys()].sort()).toEqual(['e4', 'e5', 'f5']);
    const back = await mountAt('go', `?fen=${encodeURIComponent(fen)}`);
    expect(stones(back)).toBe(3);
    expect(editorFen(back)).toBe(fen);
  });

  it('feeds the engine the kernel position string and draws its best point', async () => {
    vi.stubEnv('VITE_GO_ENABLED', 'true');
    vi.spyOn(ceval, 'cevalSupported').mockReturnValue(true);
    const evaluate = vi.fn(async (request: ceval.CevalRequest) => {
      const update = {
        depth: 1,
        seldepth: 1,
        nodes: 2_000,
        nps: 30_000,
        lines: [{ multipv: 1, depth: 1, scoreCp: 200, mate: null, pvUci: ['D4'] }],
      };
      request.onUpdate?.(update);
      return update;
    });
    vi.spyOn(ceval, 'createCeval').mockReturnValue({
      variant: 'go',
      preload: async () => {},
      evaluate,
      stop: vi.fn(),
      dispose: vi.fn(),
    });
    const root = await mountAt('go');
    root.querySelector<HTMLButtonElement>('.engine-panel__switch')!.click();
    await vi.waitFor(() => expect(evaluate).toHaveBeenCalled());
    expect(evaluate.mock.lastCall![0].initialFen).toBe('9/9/9/9/9/9/9/9/9 b 0 0,0 7');
    // The panel reads the score from the side to move: Black here.
    await vi.waitFor(() => expect(root.textContent).toContain('B 60%'));
    clickPoint(root, E5);
    await vi.waitFor(() => expect(evaluate).toHaveBeenCalledTimes(2));
    expect(evaluate.mock.lastCall![0].initialFen).toBe('9/9/9/9/4B4/9/9/9/9 w 0 0,0 7');
    // The same score is White's after Black's move.
    await vi.waitFor(() => expect(root.textContent).toContain('W 60%'));
  });
});

// Chinese checkers (#1232): the flag-gated board, both sides moved by hand
// through the kernel, the line mirrored into ?moves=, the engine fed the kernel
// position string.
describe('Chinese checkers analysis board', () => {
  const start = chineseCheckersKernelState(
    createChineseCheckersRoomState('t', CHINESE_CHECKERS_DEFAULT_RULES),
  );
  const clickHole = (root: HTMLElement, hole: number): void => {
    const hit = root.querySelector(`[data-hole="${hole}"]`);
    if (!hit) throw new Error(`hole ${hole} not found`);
    hit.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  };
  const movesParam = (): string | null => new URLSearchParams(window.location.search).get('moves');

  it('refuses the direct mount with the flag off', async () => {
    vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'false');
    const root = await mountAt('chinese-checkers');
    expect(root.textContent).toMatch(/Chinese checkers unavailable/i);
    expect(root.querySelector('.review-shell')).toBeNull();
    expect(root.querySelector('[data-hole]')).toBeNull();
  });

  it('plays both sides through the kernel and mirrors the line into ?moves=', async () => {
    vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'true');
    const root = await mountAt('chinese-checkers');
    const red = getChineseCheckersLegalMoves(start)[0]!;
    // An illegal destination (the marble's own neighbour across the board) does
    // nothing: the kernel lights only legal holes, so a stray tap is ignored.
    clickHole(root, red.from);
    const blueHole = start.board.findIndex((side) => side === 'blue');
    clickHole(root, blueHole);
    expect(movesParam()).toBeNull();
    clickHole(root, red.from);
    clickHole(root, red.to);
    const redToken = formatChineseCheckersMove(red);
    expect(movesParam()).toBe(redToken);
    // Blue is now to move on the same board.
    const afterRed = getChineseCheckersLegalMoves({
      ...start,
      board: start.board.map((side, hole) =>
        hole === red.from ? null : hole === red.to ? 'red' : side,
      ),
      turn: 'blue',
      ply: 1,
    });
    const blue = afterRed[0]!;
    clickHole(root, blue.from);
    clickHole(root, blue.to);
    expect(movesParam()).toBe(`${redToken} ${formatChineseCheckersMove(blue)}`);
    const tree = root.querySelector('.move-tree, .review-move-list')?.textContent ?? '';
    expect(tree).toContain(redToken);
    expect(tree).toContain(formatChineseCheckersMove(blue));
  });

  it('seeds ?moves= in either spelling and drops what the kernel refuses', async () => {
    vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'true');
    const red = getChineseCheckersLegalMoves(start)[0]!;
    const token = formatChineseCheckersMove(red);
    const root = await mountAt('chinese-checkers', `?moves=${token.replace('-', '')}`);
    expect(root.querySelector('.review-move-list')?.textContent).toContain(token);
    const refused = await mountAt('chinese-checkers', `?moves=${token} ${token}`);
    const list = refused.querySelector('.review-move-list')?.textContent ?? '';
    expect(list.split(token).length - 1).toBe(1);
  });

  it('feeds the engine the kernel position string and restarts it after a move', async () => {
    vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'true');
    vi.spyOn(ceval, 'cevalSupported').mockReturnValue(true);
    const evaluate = vi.fn(async (_request: ceval.CevalRequest) => ({
      depth: 6,
      seldepth: 6,
      nodes: 20_000,
      nps: 1_000_000,
      lines: [{ multipv: 1, depth: 6, scoreCp: 40, mate: null, pvUci: ['m4-k8'] }],
    }));
    vi.spyOn(ceval, 'createCeval').mockReturnValue({
      variant: 'chinesecheckers',
      preload: async () => {},
      evaluate,
      stop: vi.fn(),
      dispose: vi.fn(),
    });
    const root = await mountAt('chinese-checkers');
    root.querySelector<HTMLButtonElement>('.engine-panel__switch')!.click();
    await vi.waitFor(() => expect(evaluate).toHaveBeenCalled());
    // The position string, then the ply it is reached at, the starting-corner
    // deadline and the win rule (#1232), so the engine counts moves from the
    // root and scores a win as the game does.
    expect(evaluate.mock.lastCall![0]).toMatchObject({
      initialFen: `${chineseCheckersPosition(start)} 0 50 all-pieces-home`,
      movesUci: [],
    });
    const red = getChineseCheckersLegalMoves(start)[0]!;
    clickHole(root, red.from);
    clickHole(root, red.to);
    await vi.waitFor(() => expect(evaluate).toHaveBeenCalledTimes(2));
    expect(evaluate.mock.lastCall![0].initialFen?.split(' ').slice(-4)).toEqual([
      'b',
      '1',
      '50',
      'all-pieces-home',
    ]);
  });

  it("draws the engine's first move while the engine is on, and nothing once it is off", async () => {
    vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'true');
    vi.spyOn(ceval, 'cevalSupported').mockReturnValue(true);
    const best = formatChineseCheckersMove(getChineseCheckersLegalMoves(start)[0]!);
    // The panel draws what the search streams, so the stub streams its line.
    const evaluate = vi.fn(async (request: ceval.CevalRequest) => {
      const update = {
        depth: 6,
        seldepth: 6,
        nodes: 20_000,
        nps: 1_000_000,
        lines: [{ multipv: 1, depth: 6, scoreCp: 40, mate: null, pvUci: [best] }],
      };
      request.onUpdate?.(update);
      return update;
    });
    vi.spyOn(ceval, 'createCeval').mockReturnValue({
      variant: 'chinesecheckers',
      preload: async () => {},
      evaluate,
      stop: vi.fn(),
      dispose: vi.fn(),
    });
    const root = await mountAt('chinese-checkers');
    const arrow = () => root.querySelector('.cc-arrows .xq-arrow--pv1');
    expect(arrow()).toBeNull();
    const toggle = root.querySelector<HTMLButtonElement>('.engine-panel__switch')!;
    toggle.click();
    await vi.waitFor(() => expect(arrow()).not.toBeNull());
    toggle.click();
    await vi.waitFor(() => expect(arrow()).toBeNull());
  });

  // The board editor hand-off: ?fen= is the kernel position string, and the
  // position counts its moves from 1, so the starting-corner deadline is a
  // full 50 moves away for both sides.
  const ENDGAME = '1/2/3/4/5/6/3R3/2R3/B4/4/3/2/1 b';

  function stubEngine() {
    vi.spyOn(ceval, 'cevalSupported').mockReturnValue(true);
    const evaluate = vi.fn(async (_request: ceval.CevalRequest) => ({
      depth: 1,
      seldepth: 1,
      nodes: 1,
      nps: 1,
      lines: [],
    }));
    vi.spyOn(ceval, 'createCeval').mockReturnValue({
      variant: 'chinesecheckers',
      preload: async () => {},
      evaluate,
      stop: vi.fn(),
      dispose: vi.fn(),
    });
    return evaluate;
  }

  it('roots the board on a ?fen= position at move 1, and keeps it in the link', async () => {
    vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'true');
    const evaluate = stubEngine();
    const root = await mountAt('chinese-checkers', `?fen=${encodeURIComponent(ENDGAME)}`);
    expect(urlFen()).toBe(ENDGAME);
    root.querySelector<HTMLButtonElement>('.engine-panel__switch')!.click();
    await vi.waitFor(() => expect(evaluate).toHaveBeenCalled());
    expect(evaluate.mock.lastCall![0]).toMatchObject({
      initialFen: `${ENDGAME} 0 50 all-pieces-home`,
      movesUci: [],
    });
  });

  it('an unreadable ?fen= opens the start and drops the position from the link', async () => {
    vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'true');
    const evaluate = stubEngine();
    // Eleven Red pieces: the kernel refuses it.
    const eleven = 'B/BB/BBB/BBBB/5/6/3R3/6/5/RRRR/RRR/RR/R r';
    const root = await mountAt('chinese-checkers', `?fen=${encodeURIComponent(eleven)}`);
    expect(urlFen()).toBeNull();
    root.querySelector<HTMLButtonElement>('.engine-panel__switch')!.click();
    await vi.waitFor(() => expect(evaluate).toHaveBeenCalled());
    expect(evaluate.mock.lastCall![0].initialFen).toBe(
      `${chineseCheckersPosition(start)} 0 50 all-pieces-home`,
    );
  });

  it('opens the position on the board in the editor, and the editor reads it back', async () => {
    vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'true');
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
    const editorFen = (root: HTMLElement) => {
      menuItem(root, 'Board editor')!.click();
      const href = new URL(String(assign.mock.lastCall![0]), 'http://x');
      expect(href.pathname).toBe('/editor/chinese-checkers');
      return href.searchParams.get('fen')!;
    };
    const red = getChineseCheckersLegalMoves(start)[0]!;
    const root = await mountAt('chinese-checkers', `?moves=${formatChineseCheckersMove(red)}`);
    const fen = editorFen(root);
    expect(fen.endsWith(' b')).toBe(true);
    expect(normalizeStartFen('chinese-checkers', fen)).toEqual({ ok: true, fen });
    const spec = EDITOR_SPECS['chinese-checkers'];
    expect(spec.toFen(spec.fromFen(fen)!)).toBe(fen);
    // And back: the editor's position opens as the analysis root.
    const back = await mountAt('chinese-checkers', `?fen=${encodeURIComponent(fen)}`);
    expect(editorFen(back)).toBe(fen);
  });
});

describe('Gomoku direct analysis mount', () => {
  it('refuses the lower-level mount when the admin gate is closed', async () => {
    vi.stubEnv('VITE_GOMOKU_ENABLED', 'false');
    setResolvedAdmin(false);
    const root = await mountAt('gomoku');
    expect(root.textContent).toContain('Gomoku unavailable');
    expect(root.querySelector('.review-shell')).toBeNull();
  });

  it('admits a flagged viewer with a board editor link, without study or FEN-import capabilities', async () => {
    vi.stubEnv('VITE_GOMOKU_ENABLED', 'true');
    setResolvedAdmin(false);
    const root = await mountAt('gomoku');
    expect(root.querySelector('.gomoku-live-board')).not.toBeNull();
    expect(root.querySelector('.review-import textarea')).not.toBeNull();
    expect(root.querySelector('.review-import input')).toBeNull();
    expect(menuItem(root, 'Study')).toBeUndefined();
    expect(menuItem(root, 'Flip board')).toBeUndefined();
  });

  it('opens the position on the board in the editor, and reads it back (#1372)', async () => {
    vi.stubEnv('VITE_GOMOKU_ENABLED', 'true');
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
    const editorFen = (root: HTMLElement) => {
      menuItem(root, 'Board editor')!.click();
      const href = new URL(String(assign.mock.lastCall![0]), 'http://x');
      expect(href.pathname).toBe('/editor/gomoku');
      return href.searchParams.get('fen')!;
    };
    const root = await mountAt('gomoku', '?moves=a1 b1 c3');
    const fen = editorFen(root);
    expect(fen.endsWith(' w')).toBe(true);
    expect(normalizeStartFen('gomoku', fen)).toEqual({ ok: true, fen });
    const spec = EDITOR_SPECS.gomoku;
    expect([...spec.fromFen(fen)!.board.keys()].sort()).toEqual(['a1', 'b1', 'c3']);
    const back = await mountAt(
      'gomoku',
      `?fen=${encodeURIComponent(spec.toFen(spec.fromFen(fen)!))}`,
    );
    expect(
      [...back.querySelectorAll('[data-piece-square]')]
        .map((stone) => stone.getAttribute('data-piece-square'))
        .sort(),
    ).toEqual(['a1', 'b1', 'c3']);
    expect(editorFen(back)).toBe(fen);
  });

  it('a won Gomoku board still opens in the editor, with the side after the winner to move', async () => {
    vi.stubEnv('VITE_GOMOKU_ENABLED', 'true');
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
    const root = await mountAt('gomoku', '?moves=a1 a3 b1 b3 c1 c3 d1 d3 e1');
    menuItem(root, 'Board editor')!.click();
    const fen = new URL(String(assign.mock.lastCall![0]), 'http://x').searchParams.get('fen')!;
    expect(fen.endsWith(' w')).toBe(true);
    expect(EDITOR_SPECS.gomoku.fromFen(fen)!.board.size).toBe(9);
  });

  it('seeds canonical placements into the empty-root tree and truncates an illegal placement', async () => {
    vi.stubEnv('VITE_GOMOKU_ENABLED', 'false');
    setResolvedAdmin(true);
    const root = await mountAt('gomoku', '?moves=a1 b1 a1 c1');
    expect(
      [...root.querySelectorAll('[data-piece-square]')].map((stone) =>
        stone.getAttribute('data-piece-square'),
      ),
    ).toEqual(['a1', 'b1']);
    expect(root.querySelector('.review-move-list')?.textContent).toContain('b1');
    root.querySelector<HTMLButtonElement>('[data-replay="first"]')!.click();
    expect(root.querySelectorAll('[data-piece-square]')).toHaveLength(0);
  });

  it('uses the phone analysis tools without a flip and keeps the JSON form accessible', async () => {
    vi.stubEnv('VITE_GOMOKU_ENABLED', 'true');
    const root = await mountAt('gomoku', '?moves=a1 b1');
    const button = (action: string) =>
      root.querySelector<HTMLButtonElement>(`[data-analysis-bar="${action}"]`)!;
    expect(root.classList.contains('has-analysis-phone-bar')).toBe(true);
    expect(root.querySelector('[data-analysis-bar="flip"]')).toBeNull();
    expect(button('next').disabled).toBe(true);
    button('back').click();
    expect(root.querySelectorAll('[data-piece-square]')).toHaveLength(1);
    expect(button('next').disabled).toBe(false);
    button('back').click();
    expect(button('back').disabled).toBe(true);
    button('next').click();
    expect(root.querySelectorAll('[data-piece-square]')).toHaveLength(1);

    const form = root.querySelector<HTMLElement>('.review-import')!;
    const home = form.parentElement;
    const variantPicker = root.querySelector('.analysis-variant-picker');
    const textarea = form.querySelector('textarea')!;
    textarea.value = '{broken';
    button('tools').click();
    const sheet = root.querySelector<HTMLElement>('.analysis-tools-sheet')!;
    expect(sheet.hidden).toBe(false);
    expect(sheet.contains(form)).toBe(true);
    expect(sheet.contains(variantPicker)).toBe(true);
    expect(sheet.textContent).not.toContain('Flip board');
    form.querySelector('button')!.click();
    expect(form.querySelector('[role="alert"]')?.textContent).toContain('Invalid Gomoku JSON');
    expect(window.location.search).toContain('moves=');
    root.querySelector<HTMLButtonElement>('.analysis-tools-sheet__close')!.click();
    expect(sheet.hidden).toBe(true);
    expect(form.parentElement).toBe(home);
    expect(textarea.value).toBe('{broken');
  });

  it('imports a JSON export without losing its opening or mainline on navigation and side lines', async () => {
    vi.stubEnv('VITE_GOMOKU_ENABLED', 'false');
    setResolvedAdmin(true);
    const opening = GOMOKU_OPENINGS.find((entry) => entry.stones.length === 3)!;
    const exported = {
      schema_version: '1.1',
      variant: 'gomoku',
      opening,
      ply_count: 3,
      plies: ['a1', 'b1', 'a2'].map((uci, i) => ({
        ply: i + 1,
        mover: i % 2 ? 'black' : 'white',
        uci,
      })),
    };
    const root = await mountAt('gomoku');
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
    const textarea = root.querySelector<HTMLTextAreaElement>('.review-import textarea')!;
    expect(textarea).not.toBeNull();
    textarea.value = JSON.stringify(exported);
    root.querySelector<HTMLButtonElement>('.review-import button')!.click();
    expect(assign).toHaveBeenCalledOnce();
    const url = new URL(String(assign.mock.calls[0]![0]), window.location.origin);
    const encodedGame = url.searchParams.get('game');
    url.searchParams.set('ply', '1');
    const arrived = await mountAt('gomoku', url.search);
    expect(arrived.querySelectorAll('[data-piece-square]')).toHaveLength(4);
    clickSquare(arrived, 'c1');
    expect(arrived.querySelector('[data-piece-square="c1"]')).not.toBeNull();
    expect(arrived.querySelector('.review-move-list')?.textContent).toContain('b1');
    arrived.querySelector<HTMLButtonElement>('[data-replay="first"]')!.click();
    arrived.querySelector<HTMLButtonElement>('[data-replay="latest"]')!.click();
    expect(arrived.querySelector('[data-piece-square="a2"]')).not.toBeNull();
    expect(arrived.querySelector('[data-piece-square="c1"]')).toBeNull();
    expect(new URLSearchParams(window.location.search).get('game')).toBe(encodedGame);
    // A reload after navigation still has all three recorded placements.
    const reloaded = await mountAt('gomoku', window.location.search);
    expect(reloaded.querySelector('.review-move-list')?.textContent).toContain('a2');
    expect(reloaded.querySelectorAll('[data-piece-square]')).toHaveLength(6);
  });

  it.each(['{broken', JSON.stringify({ variant: 'xiangqi', plies: [] })])(
    'rejects invalid JSON without navigating: %s',
    async (json) => {
      vi.stubEnv('VITE_GOMOKU_ENABLED', 'false');
      setResolvedAdmin(true);
      const root = await mountAt('gomoku');
      const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
      const textarea = root.querySelector<HTMLTextAreaElement>('.review-import textarea')!;
      expect(textarea).not.toBeNull();
      const dealt = root.querySelectorAll('[data-piece-square]').length;
      textarea.value = json;
      root.querySelector<HTMLButtonElement>('.review-import button')!.click();
      expect(root.querySelector('[role="alert"]')?.textContent).toContain('Invalid Gomoku JSON');
      expect(assign).not.toHaveBeenCalled();
      // The board keeps its dealt opening: nothing was imported.
      expect(root.querySelectorAll('[data-piece-square]')).toHaveLength(dealt);
    },
  );

  it('refuses a corrupt game handoff instead of replacing it with an empty board', async () => {
    vi.stubEnv('VITE_GOMOKU_ENABLED', 'false');
    setResolvedAdmin(true);
    const root = await mountAt('gomoku', '?game=%7Bbroken');
    expect(root.querySelector('.gomoku-live-board')).toBeNull();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('Invalid Gomoku JSON');
    expect(root.querySelector('.review-import textarea')).not.toBeNull();
  });
});

describe('Gomoku analysis starts from a dealt opening (#1298)', () => {
  const stonesOn = (root: HTMLElement): string[] =>
    [...root.querySelectorAll('[data-piece-square]')]
      .map((stone) => stone.getAttribute('data-piece-square')!)
      .sort();
  const poolSquares = (opening: GomokuOpening): string[] =>
    opening.stones.map((stone) => stone.square).sort();
  const admin = () => {
    vi.stubEnv('VITE_GOMOKU_ENABLED', 'false');
    setResolvedAdmin(true);
  };

  it('a bare route deals a live-game opening and pins its canonical fen', async () => {
    admin();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const root = await mountAt('gomoku');
    const dealt = GOMOKU_DEALT_OPENINGS[0]!;
    expect(stonesOn(root)).toEqual(poolSquares(dealt));
    const pinned = urlFen()!;
    expect(pinned).toBe(gomokuFen(createGomokuRoomState('analysis', dealt)));
    expect(normalizeStartFen('gomoku', pinned)).toEqual({ ok: true, fen: pinned });
    // Dealt openings put Black to move, like a live game's first turn.
    expect(pinned.split(' ')[1]).toBe('b');
  });

  it('every bare mount lands on some dealt-pool opening', async () => {
    admin();
    const root = await mountAt('gomoku');
    const squares = stonesOn(root);
    expect(
      GOMOKU_DEALT_OPENINGS.some((entry) => poolSquares(entry).join() === squares.join()),
    ).toBe(true);
  });

  it('a reload of the URL reproduces the dealt board and the line played on it', async () => {
    admin();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const first = await mountAt('gomoku');
    const pinned = urlFen()!;
    clickSquare(first, 'a1');
    const squares = stonesOn(first);
    document.body.replaceChildren();
    // A different deal would come out of a bare route now; the pinned fen wins.
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const reloaded = await mountAt('gomoku', window.location.search);
    expect(stonesOn(reloaded)).toEqual(squares);
    expect(urlFen()).toBe(pinned);
    expect(new URLSearchParams(window.location.search).get('moves')).toBe('a1');
  });

  it('honours a pasted ?fen=, side to move included', async () => {
    admin();
    const fen = '15/15/15/15/15/15/15/7B7/6W1W6/7B7/15/15/15/15/15 w';
    const root = await mountAt('gomoku', `?fen=${encodeURIComponent(fen)}`);
    expect(stonesOn(root)).toEqual(['g7', 'h6', 'h8', 'i7']);
    // The page shows no side-to-move text since #1312; the pinned fen carries it.
    expect(urlFen()).toBe(fen);
  });

  it('seeds ?moves= on top of a ?fen= root and keeps both in the URL', async () => {
    admin();
    const fen = gomokuFen(createGomokuRoomState('analysis', GOMOKU_DEALT_OPENINGS[0]!));
    const root = await mountAt('gomoku', `?fen=${encodeURIComponent(fen)}&moves=a1 b1`);
    expect(stonesOn(root)).toEqual([...poolSquares(GOMOKU_DEALT_OPENINGS[0]!), 'a1', 'b1'].sort());
    expect(urlFen()).toBe(fen);
    expect(new URLSearchParams(window.location.search).get('moves')).toBe('a1 b1');
  });

  it('mirrors a placement into ?moves= and keeps the fen pin at the root', async () => {
    admin();
    const root = await mountAt('gomoku');
    const pinned = urlFen()!;
    const moves = (): string | null => new URLSearchParams(window.location.search).get('moves');
    expect(moves()).toBeNull();
    clickSquare(root, 'a1');
    expect(moves()).toBe('a1');
    root.querySelector<HTMLButtonElement>('[data-replay="first"]')!.click();
    expect(moves()).toBeNull();
    expect(urlFen()).toBe(pinned);
  });

  it('degrades an invalid ?fen= to a fresh deal', async () => {
    admin();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const root = await mountAt('gomoku', '?fen=not-a-fen');
    expect(stonesOn(root)).toEqual(poolSquares(GOMOKU_DEALT_OPENINGS[0]!));
    expect(parseGomokuFen(urlFen()!, 'x').ok).toBe(true);
  });

  it('a legacy ?moves= link without a fen keeps its empty-board root', async () => {
    admin();
    await mountAt('gomoku', '?moves=a1 b1');
    expect(urlFen()).toBe('15/15/15/15/15/15/15/15/15/15/15/15/15/15/15 b');
  });

  it('offers New opening under the board, which keeps the reader on their locale', async () => {
    admin();
    const root = await mountAt('gomoku');
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
    const button = root.querySelector<HTMLButtonElement>('.review-import__button--new-opening')!;
    expect(button.textContent).toBe('New opening');
    expect(button.title).toBe('Deal another opening');
    // Moved out of the board menu.
    expect(menuItem(root, 'New deal')).toBeUndefined();
    expect(menuItem(root, 'New opening')).toBeUndefined();
    button.click();
    expect(assign).toHaveBeenLastCalledWith('/analysis/gomoku');
    window.history.replaceState(null, '', `/zh-hant/analysis/gomoku${window.location.search}`);
    button.click();
    expect(assign).toHaveBeenLastCalledWith('/zh-hant/analysis/gomoku');
  });

  it('New opening is absent on a set-up position and on a link that carries moves', async () => {
    admin();
    const sel = '.review-import__button--new-opening';
    const custom = await mountAt('gomoku', '?fen=15/15/15/15/15/15/15/7B7/15/15/15/15/15/15/15 w');
    expect(custom.querySelector(sel)).toBeNull();
    const legacy = await mountAt('gomoku', '?moves=a1 b1');
    expect(legacy.querySelector(sel)).toBeNull();
  });

  it('a recorded ?game= keeps its own opening, with no fen pin and no New deal', async () => {
    admin();
    const opening = GOMOKU_DEALT_OPENINGS[1]!;
    const href = gomokuAnalysisHref({
      opening: { stones: opening.stones, turn: opening.turn },
      moves: [],
    });
    const root = await mountAt('gomoku', new URL(href, 'http://x').search);
    expect(stonesOn(root)).toEqual(poolSquares(opening));
    expect(urlFen()).toBeNull();
    expect(menuItem(root, 'New deal')).toBeUndefined();
  });
});

describe('hidden-deal analysis boards', () => {
  for (const id of DEALT) {
    describe(id, () => {
      it('mints a deal on the bare route and pins it as a six-field fen', async () => {
        const root = await mountAt(id);
        expect(root.querySelector('.review-move-list')).not.toBeNull();
        const pinned = urlFen();
        expect(pinned, 'dealt fen in URL').not.toBeNull();
        const fields = pinned!.split(' ');
        expect(fields).toHaveLength(6);
        // The FEN box shows the PUBLIC form: the same position minus the deal.
        expect(fenBox(root).value).toBe(fields.slice(0, 5).join(' '));
        // Pinned means canonical: normalizing it changes nothing.
        expect(normalizeStartFen(id, pinned!)).toEqual({ ok: true, fen: pinned });
      });

      it('renders a public fen and gains the sixth field', async () => {
        const publicFen = PUBLIC_MIDGAME[id];
        const root = await mountAt(id, `?fen=${encodeURIComponent(publicFen)}`);
        const pinned = urlFen()!;
        expect(pinned.split(' ')).toHaveLength(6);
        // The public prefix is the writer's canonical spelling of the paste
        // (jieqi's writer lists every pool entry, zeros included).
        const canonical = normalizeStartFen(id, publicFen);
        const publicCanonical = canonical.ok ? canonical.fen.split(' ').slice(0, 5).join(' ') : '';
        expect(pinned.split(' ').slice(0, 5).join(' ')).toBe(publicCanonical);
        expect(fenBox(root).value).toBe(publicCanonical);
        const board = root.querySelector('.review-board-host')!;
        if (id === 'banqi') {
          expect(board.querySelector('[aria-label="red general"]')).not.toBeNull();
          expect(board.querySelector('[aria-label="red soldier"]')).not.toBeNull();
          expect(board.innerHTML).toContain('banqi-back');
        } else if (id === 'jieqi') {
          expect(board.querySelector('[aria-label="red chariot"]')).not.toBeNull();
          expect(board.querySelector('[aria-label="red hidden piece"]')).not.toBeNull();
        }
      });

      it('a dealt fen reveals exactly the pinned identity', async () => {
        const dealt = `${PUBLIC_START[id]} ${PINNED_HIDDEN[id]}`;
        const root = await mountAt(id, `?fen=${encodeURIComponent(dealt)}`);
        // Honoured verbatim: no re-sampling.
        expect(urlFen()).toBe(dealt);
        const board = root.querySelector('.review-board-host')!;
        if (id === 'jieqi') {
          // No flip in jieqi: the dark piece on a1 reveals when it moves.
          clickSquare(root, 'a1');
          clickSquare(root, 'a2');
          expect(root.querySelector('.move-tree')?.textContent).toContain('a1-a2');
          expect(board.querySelector('[aria-label="red horse"]')).not.toBeNull();
          expect(fenBox(root).value).toContain('/N8/');
        } else {
          clickSquare(root, 'a4');
          expect(root.querySelector('.move-tree')?.textContent).toContain('a4');
          if (id === 'banqi') {
            expect(board.querySelector('[aria-label="red general"]')).not.toBeNull();
            expect(fenBox(root).value.startsWith('GXXXXXXX/')).toBe(true);
          } else {
            expect(fenBox(root).value.startsWith('RXXX/')).toBe(true);
          }
        }
      });

      it('seeds the move list from ?moves=', async () => {
        const dealt = `${PUBLIC_START[id]} ${PINNED_HIDDEN[id]}`;
        const moves = id === 'jieqi' ? 'a1-a2' : 'a4-a4';
        const root = await mountAt(
          id,
          `?fen=${encodeURIComponent(dealt)}&moves=${encodeURIComponent(moves)}`,
        );
        const label = id === 'jieqi' ? 'a1-a2' : 'a4';
        expect(root.querySelector('.move-tree')?.textContent).toContain(label);
        expect(root.querySelector('.review-move-list__move--current')?.textContent).toContain(
          label,
        );
        expect(root.textContent).not.toMatch(/Truncated import/i);
        // The seed survives the URL pin (fen stays, moves stays).
        expect(urlFen()).toBe(dealt);
        expect(new URLSearchParams(window.location.search).get('moves')).toBe(moves);
      });

      it('mirrors the line on screen into ?moves= as it is played', async () => {
        const root = await mountAt(id);
        const moves = (): string | null => new URLSearchParams(window.location.search).get('moves');
        expect(moves()).toBeNull();
        for (const square of FIRST_MOVE[id].clicks) clickSquare(root, square);
        expect(moves()).toBe(FIRST_MOVE[id].token);
        // Stepping back to the root clears it again; the fen pin stays.
        root
          .querySelector<HTMLButtonElement>('.review-controls [aria-label="First move"]')
          ?.click();
        expect(moves()).toBeNull();
        expect(urlFen()!.split(' ')).toHaveLength(6);
      });

      it('an invalid ?fen= says so in the panel and shows a fresh deal', async () => {
        const root = await mountAt(id, '?fen=not-a-fen');
        expect(root.querySelector('.review-move-list')).not.toBeNull();
        expect(urlFen()!.split(' ')).toHaveLength(6);
        // Not a silent fallback (#1308): the import panel's error line names it.
        const error = root.querySelector('.review-import__error')?.textContent ?? '';
        expect(error).toMatch(
          /^This link's FEN could not be read \(.+\), so a fresh deal is shown\.$/,
        );
      });

      it('a readable ?fen= shows no error', async () => {
        const root = await mountAt(id, `?fen=${encodeURIComponent(PUBLIC_START[id])}`);
        expect(root.querySelector('.review-import__error')?.textContent).toBe('');
      });

      it('copies the dealt fen of the node on screen; the box stays public', async () => {
        const dealt = `${PUBLIC_START[id]} ${PINNED_HIDDEN[id]}`;
        const root = await mountAt(id, `?fen=${encodeURIComponent(dealt)}`);
        const writeText = vi.fn(async (_text: string) => {});
        Object.defineProperty(navigator, 'clipboard', {
          value: { writeText },
          configurable: true,
        });
        const copy = root.querySelector<HTMLButtonElement>('.review-import__button--dealt')!;
        expect(copy.textContent).toBe('Copy with hidden pieces');
        expect(copy.title).toMatch(/under every face-down piece/);
        copy.click();
        expect(writeText).toHaveBeenLastCalledWith(dealt);
        await vi.waitFor(() => expect(copy.textContent).toBe('Copied'));
        expect(fenBox(root).value.split(' ')).toHaveLength(5);
        // After a move it copies that node's deal, not the root's.
        for (const square of FIRST_MOVE[id].clicks) clickSquare(root, square);
        copy.click();
        const after = String(writeText.mock.calls.at(-1)?.[0]);
        expect(after.split(' ')).toHaveLength(6);
        expect(after).not.toBe(dealt);
        expect(after.startsWith(`${fenBox(root).value} `)).toBe(true);
      });

      it('offers New deal and Board editor, not Analyse from here', async () => {
        const root = await mountAt(id);
        const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
        expect(menuItem(root, 'Analyse from here')).toBeUndefined();
        menuItem(root, 'New deal')!.click();
        expect(assign).toHaveBeenLastCalledWith(`/analysis/${id}`);
        menuItem(root, 'Board editor')!.click();
        const href = String(assign.mock.calls.at(-1)?.[0]);
        expect(href.startsWith(`/editor/${id}?fen=`)).toBe(true);
        // The free board's editor link carries the deal (#1308, 2026-12-02):
        // the board is the author's own, so the editor gets the same six fields
        // the URL pins. A real game's review never builds this link.
        const fen = new URL(href, 'http://x').searchParams.get('fen')!;
        expect(fen.split(' ')).toHaveLength(6);
        expect(fen).toBe(urlFen());
      });

      it('New deal keeps a Chinese reader on the zh board', async () => {
        const root = await mountAt(id);
        const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
        window.history.replaceState(null, '', `/zh-hant/analysis/${id}${window.location.search}`);
        menuItem(root, 'New deal')!.click();
        expect(assign).toHaveBeenLastCalledWith(`/zh-hant/analysis/${id}`);
      });
    });
  }

  it('the FEN box pins a public paste as a dealt fen on Enter; the moves box keeps the fen', async () => {
    const root = await mountAt('banqi');
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
    const entries = window.history.length;
    const box = fenBox(root);
    box.value = PUBLIC_MIDGAME.banqi;
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    // Applied in place: one history entry, no reload.
    await vi.waitFor(() => expect(fenBox(root).value).toBe(PUBLIC_MIDGAME.banqi));
    expect(assign).not.toHaveBeenCalled();
    expect(window.history.length).toBe(entries + 1);
    expect(window.location.pathname).toBe('/analysis/banqi');
    const pinned = urlFen()!;
    expect(pinned.split(' ')).toHaveLength(6);
    expect(pinned.startsWith(`${PUBLIC_MIDGAME.banqi} `)).toBe(true);
    expect(new URLSearchParams(window.location.search).has('moves')).toBe(false);
    // A bad paste is reported inline, not navigated.
    fenBox(root).value = 'nonsense';
    fenBox(root).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(root.querySelector('.review-import__error')?.textContent).toMatch(/ranks|FEN/i);
    expect(window.history.length).toBe(entries + 1);

    const movesBox = root.querySelector<HTMLTextAreaElement>('.review-share__field--moves')!;
    // An unreadable token stops the import (covered under "import block"), so
    // the line here is all readable.
    movesBox.value = 'a4-a4,';
    movesBox.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await vi.waitFor(() => expect(lineInUrl()).toBe('a4-a4'));
    expect(urlFen()).toBe(pinned);
  });
});

// Three Kingdoms Banqi (#1299): banqi's hidden-deal contract on a board with no
// engine. The position editor came with #1308. Nothing here reads a game: the
// deal is minted on the page or comes from ?fen=.
describe('three kingdoms banqi analysis board', () => {
  const id = 'three-kingdoms-banqi' as const;
  const START = 'XXXX1XXXX/XXXX1XXXX/9/XXXX1XXXX/XXXX1XXXX - G1A2E2R2H2C2S5g1a2e2r2h2c2s5 0 1';

  it('mints a legal dealt start and pins it as a six-field fen', async () => {
    const root = await mountAt(id);
    expect(root.querySelector('.review-move-list')).not.toBeNull();
    const pinned = urlFen()!;
    const fields = pinned.split(' ');
    expect(fields).toHaveLength(6);
    expect(fenBox(root).value).toBe(fields.slice(0, 5).join(' '));
    expect(normalizeStartFen(id, pinned)).toEqual({ ok: true, fen: pinned });
    const parsed = parseThreeKingdomsBanqiFen(pinned);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    // A fresh deal: every tile face down and the only legal moves are flips
    // (from === to), one per tile.
    expect(parsed.state.status.type).toBe('playing');
    const legal = getThreeKingdomsBanqiLegalMoves(parsed.state);
    expect(legal.length).toBe(32);
    expect(legal.every((move) => move.from === move.to)).toBe(true);
  });

  it('a flip from the dealt start branches the tree and reaches ?moves=', async () => {
    const root = await mountAt(id);
    clickSquare(root, 'a1');
    expect(new URLSearchParams(window.location.search).get('moves')).toBe('a1-a1');
    expect(root.querySelector('.move-tree')?.textContent).toContain('a1');
    // The FEN box follows the flipped tile: rank 1 is no longer all face down.
    expect(fenBox(root).value.split(' ')[0]!.endsWith('/XXXX1XXXX')).toBe(false);
    expect(urlFen()!.split(' ')).toHaveLength(6);
  });

  it('honours a dealt fen and its ?moves= verbatim', async () => {
    const minted = await mountAt(id);
    const dealt = urlFen()!;
    minted.remove();
    const root = await mountAt(id, `?fen=${encodeURIComponent(dealt)}&moves=a1-a1`);
    expect(urlFen()).toBe(dealt);
    expect(root.querySelector('.review-move-list__move--current')?.textContent).toContain('a1');
    expect(root.textContent).not.toMatch(/Truncated import/i);
  });

  it('an invalid ?fen= says so in the panel and shows a fresh deal', async () => {
    const root = await mountAt(id, '?fen=not-a-fen');
    expect(root.querySelector('.review-move-list')).not.toBeNull();
    expect(urlFen()!.split(' ')).toHaveLength(6);
    expect(root.querySelector('.review-import__error')?.textContent).toMatch(/could not be read/);
    expect(root.querySelector('.review-import__button--dealt')).not.toBeNull();
  });

  it('a public start fen is sampled once and pinned', async () => {
    const root = await mountAt(id, `?fen=${encodeURIComponent(START)}`);
    const pinned = urlFen()!;
    expect(pinned.split(' ')).toHaveLength(6);
    expect(pinned.startsWith(`${START} `)).toBe(true);
    expect(fenBox(root).value).toBe(START);
  });

  it('mounts the MistyThreeKingdomsBanqi engine panel, fed the public engine FEN only', async () => {
    vi.spyOn(ceval, 'cevalSupported').mockReturnValue(true);
    const evaluate = vi.fn(async (_request: ceval.CevalRequest) => ({
      depth: 0,
      seldepth: 0,
      nodes: 0,
      nps: 0,
      lines: [],
    }));
    const createCeval = vi.spyOn(ceval, 'createCeval').mockReturnValue({
      variant: 'three-kingdoms-banqi',
      preload: async () => {},
      evaluate,
      stop: vi.fn(),
      dispose: vi.fn(),
    });
    const minted = await mountAt(id);
    const dealt = urlFen()!;
    minted.remove();
    // The link carries the deal (sixth field); the engine must never see it.
    const root = await mountAt(id, `?fen=${encodeURIComponent(dealt)}&moves=a1-a1`);
    expect(root.querySelector('.engine-panel')).not.toBeNull();
    root.querySelector<HTMLButtonElement>('.engine-panel__switch')!.click();
    await vi.waitFor(() => expect(evaluate).toHaveBeenCalled());
    expect(createCeval).toHaveBeenCalledWith('three-kingdoms-banqi');
    const parsed = parseThreeKingdomsBanqiFen(dealt);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const flipped = applyThreeKingdomsBanqiMove(parsed.state, { from: 'a1', to: 'a1' });
    const sent = evaluate.mock.lastCall![0];
    expect(sent.initialFen).toBe(threeKingdomsBanqiStateToEngineFen(flipped));
    // Nine fields: the public board, seat, first ink, scores, clock, move
    // number, the covered pool as counts and the last move.
    expect(sent.initialFen?.split(' ')).toHaveLength(9);
    expect(sent.initialFen?.split(' ')[0]).toMatch(/X/);
    expect(JSON.stringify(evaluate.mock.calls)).not.toContain(dealt.split(' ')[5]!);
  });

  it('offers New deal and a Board editor with the deal', async () => {
    const root = await mountAt(id);
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
    expect(menuItem(root, 'Analyse from here')).toBeUndefined();
    menuItem(root, 'New deal')!.click();
    expect(assign).toHaveBeenLastCalledWith(`/analysis/${id}`);
    menuItem(root, 'Board editor')!.click();
    const href = new URL(String(assign.mock.calls.at(-1)?.[0]), 'http://x');
    expect(href.pathname).toBe(`/editor/${id}`);
    expect(href.searchParams.get('fen')).toBe(urlFen());
    expect(urlFen()!.split(' ')).toHaveLength(6);
  });
});

// Fanfanqi (#1300): banqi's dealt-root model on an index board. The URL carries
// the twelve-field dealt fen; the FEN box shows the eleven public fields.
describe('fanfanqi analysis board', () => {
  const id = 'ffq-banqi' as const;
  // a1 is board index 0: covered on every start (the four face-up tiles are
  // fixed squares elsewhere).
  const deal = createInitialFFQBanqiState('t', 1300);
  const DEALT_FEN = ffqBanqiStateToDealtFen(deal);
  const afterFlip = (state: FFQBanqiState, index: number) =>
    applyFFQBanqiMove(state, { from: index, to: index });
  const enable = () => vi.stubEnv('VITE_FFQ_BANQI_ENABLED', 'true');

  it('refuses the mount while the build flag is off, and the gate is the shared one', async () => {
    vi.stubEnv('VITE_FFQ_BANQI_ENABLED', 'false');
    expect(ffqBanqiOffered()).toBe(false);
    const root = await mountAt(id);
    expect(root.textContent).toMatch(/unavailable/i);
    expect(root.querySelector('.review-shell')).toBeNull();
    expect(urlFen()).toBeNull();
    enable();
    expect(ffqBanqiOffered()).toBe(true);
  });

  it('mints a dealt start, pins it as twelve fields and shows the eleven public ones', async () => {
    enable();
    const root = await mountAt(id);
    expect(root.querySelector('.review-move-list')).not.toBeNull();
    const pinned = urlFen()!;
    const fields = pinned.split(' ');
    expect(fields).toHaveLength(12);
    expect(fenBox(root).value).toBe(fields.slice(0, 11).join(' '));
    const parsed = parseFFQBanqiFen(pinned);
    expect(parsed.ok && parsed.sampled).toBe(false);
    if (!parsed.ok) return;
    expect(parsed.state.ply).toBe(0);
    expect(parsed.state.board.filter((piece) => piece && !piece.faceDown)).toHaveLength(
      FFQ_BANQI_FACE_UP_SQUARES.length,
    );
  });

  it('a flip resolves from the deal in the link: the FEN box shows the dealt piece', async () => {
    enable();
    const root = await mountAt(id, `?fen=${encodeURIComponent(DEALT_FEN)}`);
    expect(urlFen()).toBe(DEALT_FEN);
    clickSquare(root, 'a1');
    expect(new URLSearchParams(window.location.search).get('moves')).toBe('a1-a1');
    expect(fenBox(root).value).toBe(ffqBanqiStateToFen(afterFlip(deal, 0)));
    // The fen pin stays at the root.
    expect(urlFen()).toBe(DEALT_FEN);
  });

  it('branches: back to the start, a second flip makes a side line beside the first', async () => {
    enable();
    const root = await mountAt(id, `?fen=${encodeURIComponent(DEALT_FEN)}`);
    clickSquare(root, 'a1');
    root.querySelector<HTMLButtonElement>('.review-controls [aria-label="First move"]')!.click();
    clickSquare(root, 'a2');
    const tree = root.querySelector('.move-tree')?.textContent ?? '';
    expect(tree).toContain('a1');
    expect(tree).toContain('a2');
    expect(new URLSearchParams(window.location.search).get('moves')).toBe('a2-a2');
    expect(fenBox(root).value).toBe(ffqBanqiStateToFen(afterFlip(deal, 1)));
  });

  it('round-trips a link: the dealt fen and ?moves= rebuild the same position', async () => {
    enable();
    const first = await mountAt(id, `?fen=${encodeURIComponent(DEALT_FEN)}`);
    clickSquare(first, 'a1');
    const link = window.location.search;
    const shown = fenBox(first).value;
    first.remove();
    const root = await mountAt(id, link);
    expect(urlFen()).toBe(DEALT_FEN);
    expect(root.querySelector('.review-move-list__move--current')?.textContent).toContain('a1');
    expect(fenBox(root).value).toBe(shown);
    expect(root.textContent).not.toMatch(/Truncated import/i);
  });

  it('a public fen is sampled once and pinned; an invalid one says so', async () => {
    enable();
    const pub = ffqBanqiStateToFen(deal);
    const root = await mountAt(id, `?fen=${encodeURIComponent(pub)}`);
    expect(urlFen()!.startsWith(`${pub} `)).toBe(true);
    expect(urlFen()!.split(' ')).toHaveLength(12);
    expect(fenBox(root).value).toBe(pub);
    root.remove();
    const bad = await mountAt(id, '?fen=not-a-fen');
    expect(urlFen()!.split(' ')).toHaveLength(12);
    expect(bad.querySelector('.review-import__error')?.textContent).toMatch(/could not be read/);
  });

  it('Reshuffle keeps the four face-up tiles and re-deals the covered ones', async () => {
    enable();
    const root = await mountAt(id, `?fen=${encodeURIComponent(DEALT_FEN)}`);
    const button = root.querySelector<HTMLButtonElement>('.review-import__button--shuffle')!;
    expect(button.hidden).toBe(false);
    vi.spyOn(Math, 'random').mockImplementation(seededRng(1300));
    button.click();
    const after = urlFen()!.split(' ');
    expect(after).toHaveLength(12);
    expect(after.slice(0, 11)).toEqual(DEALT_FEN.split(' ').slice(0, 11));
    expect(after[11]).not.toBe(DEALT_FEN.split(' ')[11]);
    clickSquare(root, 'a1');
    expect(root.querySelector<HTMLButtonElement>('.review-import__button--shuffle')!.hidden).toBe(
      true,
    );
  });

  it('mounts the MistyFFQ engine panel, fed the public FEN only; only the editor link carries the deal', async () => {
    enable();
    vi.spyOn(ceval, 'cevalSupported').mockReturnValue(true);
    const evaluate = vi.fn(async (_request: ceval.CevalRequest) => ({
      depth: 0,
      seldepth: 0,
      nodes: 0,
      nps: 0,
      lines: [],
    }));
    const createCeval = vi.spyOn(ceval, 'createCeval').mockReturnValue({
      variant: 'ffq-banqi',
      preload: async () => {},
      evaluate,
      stop: vi.fn(),
      dispose: vi.fn(),
    });
    // The link carries the deal (twelfth field); the engine must never see it.
    const root = await mountAt(id, `?fen=${encodeURIComponent(DEALT_FEN)}`);
    expect(root.querySelector('.engine-panel')).not.toBeNull();
    root.querySelector<HTMLButtonElement>('.engine-panel__switch')!.click();
    await vi.waitFor(() => expect(evaluate).toHaveBeenCalled());
    expect(createCeval).toHaveBeenCalledWith('ffq-banqi');
    const sent = evaluate.mock.lastCall![0];
    expect(sent.initialFen).toBe(ffqBanqiStateToFen(deal));
    expect(sent.initialFen?.split(' ')).toHaveLength(11);
    expect(JSON.stringify(evaluate.mock.calls)).not.toContain(DEALT_FEN.split(' ')[11]!);
    expect(menuItem(root, 'New deal')).toBeDefined();
    // The board is the reader's own deal, so the editor opens it whole (#1372).
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
    menuItem(root, 'Board editor')!.click();
    const href = new URL(String(assign.mock.lastCall![0]), 'http://x');
    expect(href.pathname).toBe(`/editor/${id}`);
    expect(href.searchParams.get('fen')).toBe(DEALT_FEN);
    const spec = EDITOR_SPECS[id];
    expect(spec.toFen(spec.fromFen(DEALT_FEN)!)).toBe(DEALT_FEN);
  });
});

// Shuffle (#1309): on the untouched full start of a dealt variant, re-deal the
// hidden pieces in place. Same public position, new identities, and the URL,
// the dealt copy and the editor link all follow the new deal.
describe('Shuffle on the dealt analysis boards', () => {
  const ALL = [...DEALT, 'three-kingdoms-banqi'] as const;
  const shuffleButton = (root: HTMLElement): HTMLButtonElement | null =>
    root.querySelector<HTMLButtonElement>('.review-import__button--shuffle');
  const firstMove = (id: (typeof ALL)[number]): string[] =>
    id === 'three-kingdoms-banqi' ? ['a1'] : FIRST_MOVE[id].clicks;

  for (const id of ALL) {
    it(`${id}: shown on the full start, re-deals in place with the same public position`, async () => {
      const root = await mountAt(id);
      const button = shuffleButton(root)!;
      expect(button.hidden).toBe(false);
      expect(button.textContent).toBe('Reshuffle');
      expect(button.title).toBe(
        id === 'jieqi'
          ? 'Deal again what is under the face-down pieces'
          : 'Mix the face-down pieces again',
      );
      const before = urlFen()!;
      // Injected randomness: the re-deal draws from a seeded stream.
      vi.spyOn(Math, 'random').mockImplementation(seededRng(1309));
      button.click();
      const after = urlFen()!;
      expect(after.split(' ')).toHaveLength(6);
      expect(after.split(' ').slice(0, 5)).toEqual(before.split(' ').slice(0, 5));
      expect(after.split(' ')[5]).not.toBe(before.split(' ')[5]);
      expect(normalizeStartFen(id, after)).toEqual({ ok: true, fen: after });
      // One board, re-mounted on the new deal: the box is still public, the
      // dealt copy and the editor link carry the new deal.
      expect(root.querySelectorAll('.review-move-list')).toHaveLength(1);
      expect(root.querySelectorAll('.review-import')).toHaveLength(1);
      expect(fenBox(root).value).toBe(after.split(' ').slice(0, 5).join(' '));
      const writeText = vi.fn(async (_text: string) => {});
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      root.querySelector<HTMLButtonElement>('.review-import__button--dealt')!.click();
      expect(writeText).toHaveBeenLastCalledWith(after);
      const editor = root.querySelector<HTMLAnchorElement>('.review-import__editor-link')!;
      expect(new URL(editor.href, 'http://x').searchParams.get('fen')).toBe(after);
      // Same seed, same deal: the shuffle is the injected stream's, nothing else.
      const shuffled = after;
      window.history.replaceState(null, '', `/analysis/${id}?fen=${encodeURIComponent(before)}`);
      root.remove();
      const again = await mountAt(id, `?fen=${encodeURIComponent(before)}`);
      vi.spyOn(Math, 'random').mockImplementation(seededRng(1309));
      shuffleButton(again)!.click();
      expect(urlFen()).toBe(shuffled);
    });

    it(`${id}: gone once a move is played, and stays gone on the root of that line`, async () => {
      const root = await mountAt(id);
      for (const square of firstMove(id)) clickSquare(root, square);
      expect(shuffleButton(root)!.hidden).toBe(true);
      root.querySelector<HTMLButtonElement>('.review-controls [aria-label="First move"]')?.click();
      expect(shuffleButton(root)!.hidden).toBe(true);
    });
  }

  it('a shuffle drops ?moves= and re-mounts without them', async () => {
    const dealt = `${PUBLIC_START.banqi} ${PINNED_HIDDEN.banqi}`;
    const root = await mountAt('banqi', `?fen=${encodeURIComponent(dealt)}`);
    window.history.replaceState(
      null,
      '',
      `${window.location.pathname}${window.location.search}&moves=a4-a4`,
    );
    shuffleButton(root)!.click();
    expect(new URLSearchParams(window.location.search).has('moves')).toBe(false);
    expect(root.querySelector('.move-tree')?.textContent ?? '').not.toContain('a4');
  });

  it('absent on a seeded line and on any position that is not the full start', async () => {
    const dealt = `${PUBLIC_START.banqi} ${PINNED_HIDDEN.banqi}`;
    const withMoves = await mountAt('banqi', `?fen=${encodeURIComponent(dealt)}&moves=a4-a4`);
    expect(shuffleButton(withMoves)!.hidden).toBe(true);
    withMoves.remove();
    for (const id of DEALT) {
      const root = await mountAt(id, `?fen=${encodeURIComponent(PUBLIC_MIDGAME[id])}`);
      expect(shuffleButton(root)!.hidden, id).toBe(true);
      root.remove();
    }
  });

  it('a perfect-info board has no Shuffle', async () => {
    const root = await mountAt('jungle');
    expect(shuffleButton(root)).toBeNull();
  });
});

describe('dealShuffleOffered', () => {
  const START = `${PUBLIC_START.banqi} ${PINNED_HIDDEN.banqi}`;
  it('offers any deal of the full start', () => {
    const other = `${PUBLIC_START.banqi} ${[...PINNED_HIDDEN.banqi].reverse().join('')}`;
    expect(dealShuffleOffered(other, START)).toBe(true);
    expect(dealShuffleOffered(PUBLIC_START.banqi, START)).toBe(true);
  });
  // Planted bad cases: each is one step off the start and must not be offered.
  it('refuses a start with one tile removed', () => {
    const removed = 'XXXXXXX1/XXXXXXXX/XXXXXXXX/XXXXXXXX r G1A2E2R2H2C2S5g1a2e2r2h2c2s4 0 1';
    expect(dealShuffleOffered(removed, START)).toBe(false);
  });
  it('refuses a start with one piece face-up', () => {
    const flipped = 'GXXXXXXX/XXXXXXXX/XXXXXXXX/XXXXXXXX r A2E2R2H2C2S5g1a2e2r2h2c2s5 0 1';
    expect(dealShuffleOffered(flipped, START)).toBe(false);
  });
  it('refuses a jieqi start whose dark piece has moved', () => {
    const jieqiStart = PUBLIC_START.jieqi;
    const moved =
      'xxxxkxxxx/9/1x5x1/x1x1x1x1x/9/9/X1X1X1X1X/1X5X1/X8/1XXXKXXXX b R2A2C2P5N2B2r2a2c2p5n2b2 0 1';
    expect(dealShuffleOffered(moved, jieqiStart)).toBe(false);
  });
});

describe('mountDealtAnalysis', () => {
  it('destroys the old board and re-mounts the new deal with no moves', () => {
    window.history.replaceState(null, '', '/analysis/banqi?fen=a&moves=x');
    const root = document.createElement('div');
    document.body.append(root);
    const mounts: { truth: string; movesParam: string | null }[] = [];
    const destroy = vi.fn();
    let shuffle: (() => void) | null = null;
    let deals = 0;
    mountDealtAnalysis<string>({
      root,
      fenParam: 'a',
      movesParam: 'x',
      seeded: { truth: 'p 1 2 3 4 h1', custom: true },
      start: () => `p 1 2 3 4 h${++deals + 1}`,
      dealtFen: (truth) => truth,
      nav: () => document.createElement('nav'),
      mount: (seed, shuffleDeal) => {
        mounts.push({ truth: seed.truth, movesParam: seed.movesParam });
        shuffle = shuffleDeal.onShuffle;
        expect(shuffleDeal.offered(seed.truth)).toBe(true);
        return { destroy };
      },
    });
    expect(mounts).toEqual([{ truth: 'p 1 2 3 4 h1', movesParam: 'x' }]);
    expect(urlFen()).toBe('p 1 2 3 4 h1');
    shuffle!();
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(mounts.at(-1)).toEqual({ truth: 'p 1 2 3 4 h3', movesParam: null });
    expect(urlFen()).toBe('p 1 2 3 4 h3');
    expect(new URLSearchParams(window.location.search).has('moves')).toBe(false);
    expect(root.firstElementChild?.tagName).toBe('NAV');
  });
});

describe('perfect-info analysis boards', () => {
  it('jungle roots the tree at a ?fen= position without rewriting the URL', async () => {
    // Red elephant on a1, black rat on g9: nothing like the start position.
    const fen = '6r/7/7/7/7/7/7/7/E6 r 0 1';
    const root = await mountAt('jungle', `?fen=${encodeURIComponent(fen)}`);
    const canonical = normalizeStartFen('jungle', fen);
    expect(canonical.ok).toBe(true);
    expect(fenBox(root).value).toBe(canonical.ok ? canonical.fen : '');
    expect(urlFen()).toBe(fen);
    expect(root.querySelectorAll('[data-piece-square]').length).toBe(2);
    expect(menuItem(root, 'Board editor')).toBeDefined();
    expect(menuItem(root, 'New deal')).toBeUndefined();
  });

  it('jungle seeds ?moves= from the ?fen= root', async () => {
    const fen = '6r/7/7/7/7/7/7/7/E6 r 0 1';
    const root = await mountAt('jungle', `?fen=${encodeURIComponent(fen)}&moves=a1-a2 g9-g8`);
    expect(root.querySelector('.move-tree')?.textContent).toContain('a1-a2');
    expect(root.querySelector('.move-tree')?.textContent).toContain('g9-g8');
    expect(root.textContent).not.toMatch(/Truncated import/i);
    // The moves box shows the line on the board, numbered (#1291).
    const movesBox = root.querySelector<HTMLTextAreaElement>('.review-share__field--moves');
    expect(movesBox?.value).toMatch(/^1\. \S+ \S+$/);
    expect(movesBox?.value).toContain('a1-a2');
  });

  it('jungle degrades an invalid ?fen= to the standard start', async () => {
    const root = await mountAt('jungle', '?fen=garbage');
    expect(root.querySelector('.review-move-list')).not.toBeNull();
    expect(root.querySelectorAll('[data-piece-square]').length).toBe(16);
  });

  it('a perfect-info board has no hidden pieces to copy', async () => {
    const root = await mountAt('jungle');
    expect(root.querySelector('.review-import')).not.toBeNull();
    expect(root.querySelector('.review-import__button--dealt')).toBeNull();
  });
});

// An import applies in place: one pushed history entry and the board re-seeded
// from the new URL, no reload, so the engine and the rest of the page survive.
// A line not legal from the root but legal from the position on screen
// continues the line on screen.
describe('analysis import in place', () => {
  // Red elephant on a1, black rat on g9.
  const fen = '6r/7/7/7/7/7/7/7/E6 r 0 1';
  const query = `?fen=${encodeURIComponent(fen)}&moves=a1-a2 g9-g8`;
  const paste = (root: HTMLElement, text: string): void => {
    const box = root.querySelector<HTMLTextAreaElement>('.review-import textarea')!;
    box.value = text;
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  };
  const popped = (): Promise<void> =>
    new Promise((resolve) => {
      window.addEventListener('popstate', () => resolve(), { once: true });
      window.history.back();
    });

  it('a line legal from the root replaces the board without a reload; Back restores it', async () => {
    const root = await mountAt('jungle', query);
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
    const entries = window.history.length;
    paste(root, 'a1-b1 g9-f9');
    await vi.waitFor(() =>
      expect(root.querySelector('.move-tree')?.textContent).toContain('a1-b1'),
    );
    expect(assign).not.toHaveBeenCalled();
    expect(window.history.length).toBe(entries + 1);
    expect(lineInUrl()).toBe('a1-b1 g9-f9');
    expect(urlFen()).toBe(fen);
    expect(root.querySelectorAll('.move-tree')).toHaveLength(1);
    await popped();
    await vi.waitFor(() =>
      expect(root.querySelector('.move-tree')?.textContent).toContain('a1-a2'),
    );
    expect(lineInUrl()).toBe('a1-a2 g9-g8');
    expect(root.querySelector('.move-tree')?.textContent).not.toContain('a1-b1');
  });

  it('a line legal only from the position on screen continues it', async () => {
    const root = await mountAt('jungle', query);
    paste(root, 'a2-a3');
    await vi.waitFor(() => expect(lineInUrl()).toBe('a1-a2 g9-g8 a2-a3'));
    expect(root.querySelector('.review-import__error')).toBeNull();
    await vi.waitFor(() =>
      expect(root.querySelector('.move-tree')?.textContent).toContain('a2-a3'),
    );
  });
});

// /analysis/duck-xiangqi had no position editor behind it until 2026-09-10 (the
// duck is not a piece, so the editor's model could not hold it). It has one now,
// and the hand-off must carry the SEVENTH FEN field: an editor link that dropped
// the duck would open a different position.
describe('duck xiangqi analysis board', () => {
  const DUCK_ON_E6 = 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1 e6';

  it('mounts the duck presentation and hands off to the board editor', async () => {
    const root = await mountAt('duck-xiangqi');
    // The duck presentation, not another xiangqi-family board: its own board
    // host class and its own duck layer.
    expect(root.querySelector('.duck-xiangqi-live-board'), 'duck board host').not.toBeNull();
    expect(root.querySelector('.dkx-live-duck'), 'duck layer').not.toBeNull();
    expect(root.querySelectorAll('[data-piece-square]').length).toBe(32);
    expect(root.querySelector('.review-move-list')).not.toBeNull();
    expect(menuItem(root, 'Board editor'), 'editor hand-off').toBeDefined();
    expect(menuItem(root, 'New deal')).toBeUndefined();
  });

  it('keeps the duck from the seventh fen field', async () => {
    const root = await mountAt('duck-xiangqi', `?fen=${encodeURIComponent(DUCK_ON_E6)}`);
    // The seventh field is part of the position, so it survives the round trip
    // onto the board (a six-field paste would put the duck nowhere).
    expect(root.querySelector('[data-duck-square="e6"]'), 'duck on e6').not.toBeNull();
    expect(normalizeStartFen('duck-xiangqi', DUCK_ON_E6)).toEqual({ ok: true, fen: DUCK_ON_E6 });
    // A perfect-info board leaves ?fen= as shared: no deal to pin.
    expect(urlFen()).toBe(DUCK_ON_E6);
    // The FEN box stays empty on an engine-less board (tree-review fills it from
    // the engine presentation); the box is still editable, applying on Enter.
    expect(fenBox(root).readOnly).toBe(false);
  });

  it('a two-phase turn reaches the tree as one move and one ?moves= token', async () => {
    const root = await mountAt('duck-xiangqi');
    // Phase one: the piece move alone changes nothing the tree can see.
    clickSquare(root, 'c4');
    clickSquare(root, 'c5');
    expect(urlFen()).toBeNull();
    expect(new URLSearchParams(window.location.search).get('moves')).toBeNull();
    // Phase two completes the turn.
    clickSquare(root, 'e6');
    expect(new URLSearchParams(window.location.search).get('moves')).toBe('c4-c5@e6');
    expect(root.querySelector('.move-tree')?.textContent).toContain('c4-c5@e6');
  });

  it('seeds ?moves= from a duck-carrying line', async () => {
    const root = await mountAt('duck-xiangqi', '?moves=c4-c5@e6 c7-c6@e5');
    const tree = root.querySelector('.move-tree')?.textContent ?? '';
    expect(tree).toContain('c4-c5@e6');
    expect(tree).toContain('c7-c6@e5');
    expect(root.textContent).not.toMatch(/Truncated import/i);
  });
});

describe('Xiangqi Mahjong analysis board', () => {
  it.each([undefined, false])('shows the normal not-found page for admin=%s', async (admin) => {
    setResolvedAdmin(admin);
    document.title = 'Xiangqi Mahjong analysis · Mistboard';
    const root = await mountAt('xiangqi-mahjong');
    expect(root.classList.contains('not-found-route')).toBe(true);
    expect(root.querySelector('.not-found-heading')?.textContent).toBe('Page not found');
    expect(document.title).toBe('Page not found · Mistboard');
    expect(root.textContent).not.toContain('unavailable');
    expect(root.textContent).not.toContain('not enabled in this build');
    expect(root.querySelector('.xmj-table')).toBeNull();
    expect(root.querySelector('.review-shell')).toBeNull();
  });

  // A random deal is a finished hand about once in 200 (103 of 20,000), and
  // there the first tap only raises the tile, so the shuffle is fixed here.
  it.each([
    ['an ordinary hand', 1, false],
    ['a hand that has already won', 854, true],
  ])(
    'deals one hand face up for an admin, with New deal only before the first move: %s',
    async (_name, seed, won) => {
      setResolvedAdmin(true);
      let step = seed;
      vi.spyOn(Math, 'random').mockImplementation(() => {
        step = (step * 48_271) % 2_147_483_647;
        return step / 2_147_483_647;
      });
      const root = await mountAt('xiangqi-mahjong');
      expect(root.querySelector('[data-xmj-selfdraw]') !== null).toBe(won);
      expect(root.querySelector('.xmj-table')).not.toBeNull();
      // Both racks face up; no import panel, no hand count and no turn line.
      expect(root.querySelectorAll('.xmj-tile--back')).toHaveLength(0);
      expect(root.querySelector('.review-import')).toBeNull();
      expect(root.textContent).not.toMatch(/Hand \d+ of|Your turn/);
      const deal = root.querySelector<HTMLElement>('.xmj-analysis-deal');
      expect(deal?.hidden).toBe(false);
      expect(deal?.textContent).toBe('New deal');

      // The dealer discards: one row in the move list, and New deal goes.
      const acting = root
        .querySelector<HTMLElement>('.xmj-table')
        ?.closest<HTMLElement>('[data-xmj-acting]')?.dataset.xmjActing;
      expect(acting === 'east' || acting === 'west').toBe(true);
      root
        .querySelector<HTMLElement>(`.xmj-seat[data-xmj-seat="${acting}"] [data-xmj-tile]`)!
        .click();
      const rows = () => root.querySelectorAll('.review-move-list__row--single').length;
      if (won) {
        expect(rows()).toBe(0);
        root.querySelector<HTMLElement>('.xmj-tile--armed')!.click();
      }
      expect(rows()).toBeGreaterThan(0);
      expect(root.querySelector('.review-move-list')?.textContent).toContain(
        acting === 'east' ? 'East' : 'West',
      );
      expect(deal?.hidden).toBe(true);
      // Nothing went into the link (slice 1 keeps no deal or moves there).
      expect(window.location.search).toBe('');
    },
  );

  it('flips which seat sits at the foot', async () => {
    setResolvedAdmin(true);
    const root = await mountAt('xiangqi-mahjong');
    const foot = () => root.querySelector('.xmj-seat--self')?.getAttribute('data-xmj-seat') ?? null;
    expect(foot()).toBe('east');
    menuItem(root, 'Flip board')!.click();
    expect(foot()).toBe('west');
  });
});

describe('import block', () => {
  // Xiangqi Mahjong's board has no import yet (#1300 slice 2).
  const ids = ANALYSIS_VARIANTS.map((variant) => variant.id).filter(
    (id): id is Exclude<VariantId, 'gomoku' | 'xiangqi-mahjong' | 'chinese-checkers'> =>
      id !== 'xiangqi' && id !== 'gomoku' && id !== 'xiangqi-mahjong' && id !== 'chinese-checkers',
  );
  for (const id of ids) {
    it(`${id} carries an editable FEN box and a moves import`, async () => {
      if (id === 'ffq-banqi') vi.stubEnv('VITE_FFQ_BANQI_ENABLED', 'true');
      if (id === 'go') vi.stubEnv('VITE_GO_ENABLED', 'true');
      const root = await mountAt(id);
      expect(root.querySelector('.review-import')).not.toBeNull();
      expect(fenBox(root).readOnly).toBe(false);
      // Both boxes apply on Enter (#1291): no standing Set position button,
      // and the Import button waits for the moves box to take focus.
      expect(root.textContent).not.toContain('Set position');
      const importButton = root.querySelector<HTMLButtonElement>('.review-import__button--moves');
      expect(importButton?.textContent).toBe('Import moves');
      expect(importButton?.hidden).toBe(true);
    });
  }

  // A paste with a token the board cannot read used to drop it and import the
  // rest, so a player got a shorter line than the one typed and no word why.
  it.each(['en', 'zh-Hans', 'zh-Hant'] as const)(
    'banqi moves import stops at an unreadable token and names it in %s',
    async (locale: Locale) => {
      vi.stubGlobal('localStorage', {
        getItem: (key: string) => (key === 'mistboard.locale' ? locale : null),
        setItem: () => {},
        removeItem: () => {},
        clear: () => {},
      });
      await ensureLocaleCatalog(locale);
      const root = await mountAt('banqi', `?fen=${encodeURIComponent(PUBLIC_START.banqi)}`);
      const assign = vi.fn();
      vi.spyOn(window.location, 'assign').mockImplementation(assign);
      const box = root.querySelector<HTMLTextAreaElement>('.review-import textarea')!;
      box.value = 'a1-a1 zz9 b1-b1';
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      const error = root.querySelector('.review-import__error')?.textContent ?? '';
      expect(error).toBe(t('analysis.unreadableMove', { number: 2, token: 'zz9' }, locale));
      expect(error).toContain('zz9');
      expect(error).toContain('2');
      if (locale !== 'en') expect(error).not.toContain('could not');
      // Nothing was applied: no navigation to a shortened line.
      expect(assign).not.toHaveBeenCalled();
    },
  );
});

function exported(
  opening: GomokuOpening = { stones: [], turn: 'black' },
  tokens = ['a1', 'b1', 'a2'],
) {
  return {
    schema_version: '1.1',
    game_id: 'gmk_import',
    variant: 'gomoku',
    // Same recording fields as buildTenantGamePublicationJson; no evaluations
    // or player metadata are needed to reproduce the game in analysis.
    opening,
    ply_count: tokens.length,
    plies: tokens.map((uci, i) => ({
      ply: i + 1,
      mover: i % 2 === 0 ? opening.turn : opening.turn === 'black' ? 'white' : 'black',
      uci,
      san: null,
      black_clock_ms_after: null,
      white_clock_ms_after: null,
    })),
  };
}

describe('Gomoku JSON import and handoff model', () => {
  it.each([0, 3, 4, 5])('replays a %i-stone opening and every exported placement', (count) => {
    const opening =
      count === 0
        ? ({ stones: [], turn: 'black' } as const)
        : GOMOKU_OPENINGS.find((entry) => entry.stones.length === count)!;
    const game = parseGomokuExport(JSON.stringify(exported(opening)))!;
    expect(game).not.toBeNull();
    expect(game.opening).toEqual({ stones: opening.stones, turn: opening.turn });
    expect(game.moves).toEqual([{ to: 'a1' }, { to: 'b1' }, { to: 'a2' }]);
    let state = createGomokuRoomState('test', game.opening);
    for (const move of game.moves) state = applyGomokuRoomMove(state, move);
    expect(state.ply).toBe(count + 3);
    const url = new URL(gomokuAnalysisHref(game, 1), 'https://mistboard.test');
    expect(url.searchParams.get('ply')).toBe('1');
    expect(readGomokuAnalysisGame(url.searchParams.get('game')!)).toEqual(game);
  });

  it('accepts an empty export, and a five on the last placement', () => {
    expect(parseGomokuExport(JSON.stringify(exported(undefined, [])))?.moves).toEqual([]);
    const moves = ['a1', 'a2', 'b1', 'b2', 'c1', 'c2', 'd1', 'd2', 'e1'];
    expect(parseGomokuExport(JSON.stringify(exported(undefined, moves)))?.moves).toHaveLength(9);
    expect(parseGomokuExport(JSON.stringify(exported(undefined, [...moves, 'e2'])))).toBeNull();
  });

  const invalid: Array<[string, (data: ReturnType<typeof exported>) => unknown]> = [
    ['wrong variant', (data) => ({ ...data, variant: 'xiangqi' })],
    ['unsupported version', (data) => ({ ...data, schema_version: '2' })],
    ['missing opening', (data) => ({ ...data, opening: undefined })],
    ['null opening', (data) => ({ ...data, opening: null })],
    ['unsupported rule', (data) => ({ ...data, opening: { ...data.opening, rule: 'renju' } })],
    [
      'invalid opening square',
      (data) => ({
        ...data,
        opening: { stones: [{ square: 'p1', color: 'black' }], turn: 'white' },
      }),
    ],
    [
      'invalid opening color',
      (data) => ({ ...data, opening: { stones: [{ square: 'h8', color: 'red' }], turn: 'white' } }),
    ],
    [
      'duplicate opening stones',
      (data) => ({
        ...data,
        opening: {
          stones: [
            { square: 'h8', color: 'black' },
            { square: 'h8', color: 'white' },
          ],
          turn: 'black',
        },
      }),
    ],
    ['wrong opening turn', (data) => ({ ...data, opening: { stones: [], turn: 'white' } })],
    ['wrong count', (data) => ({ ...data, ply_count: 2 })],
    ['missing plies', (data) => ({ ...data, plies: null })],
    ['invalid ply', (data) => ({ ...data, plies: [{ ...data.plies[0], ply: 2 }], ply_count: 1 })],
    [
      'wrong mover',
      (data) => ({ ...data, plies: [{ ...data.plies[0], mover: 'white' }], ply_count: 1 }),
    ],
    [
      'out-of-bounds move',
      (data) => ({ ...data, plies: [{ ...data.plies[0], uci: 'a16' }], ply_count: 1 }),
    ],
    [
      'non-string move',
      (data) => ({ ...data, plies: [{ ...data.plies[0], uci: {} }], ply_count: 1 }),
    ],
    ['duplicate placement', () => exported(undefined, ['a1', 'a1'])],
    [
      'opening already has five',
      (data) => ({
        ...data,
        opening: {
          stones: ['a1', 'b1', 'c1', 'd1', 'e1'].flatMap((square, i) => [
            { square, color: 'black' },
            { square: `${String.fromCharCode(97 + i)}3`, color: 'white' },
          ]),
          turn: 'black',
        },
      }),
    ],
    [
      'placement on opening',
      () => exported({ stones: [{ square: 'a1', color: 'black' }], turn: 'white' }),
    ],
  ];
  it.each(invalid)('rejects the whole export: %s', (_name, mutate) => {
    expect(parseGomokuExport(JSON.stringify(mutate(exported())))).toBeNull();
  });
  it.each(['', '{broken', 'null', '[]', 'true', '42'])('rejects non-export input %s', (text) => {
    expect(parseGomokuExport(text)).toBeNull();
    expect(readGomokuAnalysisGame(text)).toBeNull();
  });
  it('rejects corrupt compact handoffs and clamps selection to the complete game', () => {
    const game = parseGomokuExport(JSON.stringify(exported()))!;
    expect(readGomokuAnalysisGame(JSON.stringify({ ...game, moves: ['a1', 'a1'] }))).toBeNull();
    for (const [input, expected] of [
      [-1, 0],
      [999, 3],
      [Number.NaN, 3],
    ]) {
      expect(
        new URL(gomokuAnalysisHref(game, input), 'https://mistboard.test').searchParams.get('ply'),
      ).toBe(String(expected));
    }
  });

  it.each(['en', 'zh-Hans', 'zh-Hant'] as const)(
    'translates JSON import, hint and validation in %s',
    async (locale: Locale) => {
      vi.stubGlobal('localStorage', {
        getItem: (key: string) => (key === 'mistboard.locale' ? locale : null),
      });
      await ensureLocaleCatalog(locale);
      const panel = createGomokuImportPanel();
      const input = panel.querySelector('textarea')!;
      expect(input.placeholder).toBe(t('analysis.gomokuJsonPlaceholder', {}, locale));
      expect(panel.querySelector('.review-import__hint')?.textContent).toBe(
        t('analysis.gomokuJsonHint', {}, locale),
      );
      expect(panel.querySelector('button')?.textContent).toBe(t('analysis.importJson', {}, locale));
      input.value = '{broken';
      panel.querySelector('button')!.click();
      expect(panel.querySelector('[role="alert"]')?.textContent).toBe(
        t('analysis.invalidGomokuJson', {}, locale),
      );
      if (locale !== 'en') expect(panel.textContent).not.toContain('Invalid');
    },
  );
});
