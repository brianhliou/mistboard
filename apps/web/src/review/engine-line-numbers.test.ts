import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AnalysisVariantId } from '../analysis-catalog.js';
import { setResolvedAdmin } from '../signed-in-state.js';
import { mountVariantAnalysisPage } from '../variant-analysis.js';
import { mountChessReview } from './chess-review.js';
import * as ceval from './engine/ceval.js';

// Every variant with a browser engine numbers its engine lines the way its
// move list numbers the moves (#1278): from the analysed node's ply, so a line
// from a position with the second player to move opens "1... x", and one
// from the first player's turn opens "2. x y". One case per engine family:
// the FSF board variants (fortress, atomic, crazyhouse), jieqi (Pikafish), the
// flip boards (banqi, flip jungle), jungle, gomoku (Rapfi) and chess.

const PV = ['m1', 'm2', 'm3'];

function stubEngine(): void {
  vi.spyOn(ceval, 'cevalSupported').mockReturnValue(true);
  vi.spyOn(ceval, 'createCeval').mockImplementation((variant) => ({
    variant,
    preload: async () => {},
    evaluate: async (request: ceval.CevalRequest) => {
      const update = {
        depth: 12,
        seldepth: 14,
        nodes: 1000,
        nps: 1_000_000,
        lines: [{ multipv: 1, depth: 12, scoreCp: 20, mate: null, pvUci: PV }],
      };
      request.onUpdate?.(update);
      return update;
    },
    stop: vi.fn(),
    dispose: vi.fn(),
  }));
}

async function firstLine(root: HTMLElement): Promise<string> {
  root.querySelector<HTMLButtonElement>('.engine-panel__switch')!.click();
  let text = '';
  await vi.waitFor(() => {
    text = root.querySelector('.engine-panel__line-pv')?.textContent ?? '';
    expect(text).not.toBe('');
  });
  return text;
}

function picker(): HTMLElement {
  const el = document.createElement('div');
  el.className = 'analysis-variant-picker';
  return el;
}

async function mountAt(id: Exclude<AnalysisVariantId, 'xiangqi'>, query: string) {
  window.history.replaceState(null, '', `/analysis/${id}${query}`);
  const root = document.createElement('div');
  document.body.append(root);
  await mountVariantAnalysisPage(root, id, picker());
  return root;
}

const dealt = (fen: string, hidden: string) => `?fen=${encodeURIComponent(`${fen} ${hidden}`)}`;
const BANQI = dealt(
  'XXXXXXXX/XXXXXXXX/XXXXXXXX/XXXXXXXX - G1A2E2R2H2C2S5g1a2e2r2h2c2s5 0 1',
  'GAAEERRHHCCSSSSSgaaeerrhhccsssss',
);
const JUNGLE_FLIP = dealt(
  'XXXX/XXXX/XXXX/XXXX - R1C1D1W1P1T1L1E1r1c1d1w1p1t1l1e1 0 0',
  'RCDWPTLErcdwptle',
);
const JIEQI = dealt(
  'xxxxkxxxx/9/1x5x1/x1x1x1x1x/9/9/X1X1X1X1X/1X5X1/9/XXXXKXXXX w R2A2C2P5N2B2r2a2c2p5n2b2 0 1',
  'rnbaabnrccpppppPPPPPCCNRABABRN',
);

afterEach(() => {
  window.dispatchEvent(new Event('pagehide'));
  setResolvedAdmin(undefined);
  vi.unstubAllEnvs();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

describe('engine lines numbered like the move list (#1278)', () => {
  it.each([
    ['fortress-xiangqi', '?moves=a2-a3'],
    ['atomic-xiangqi', '?moves=h3-e3'],
    ['crazyhouse-xiangqi', '?moves=h3-e3'],
    ['jieqi', `${JIEQI}&moves=a1-a2`],
    ['banqi', `${BANQI}&moves=a4-a4`],
    ['jungle-flip', `${JUNGLE_FLIP}&moves=a4-a4`],
    ['jungle', `?fen=${encodeURIComponent('6r/7/7/7/7/7/7/7/E6 r 0 1')}&moves=a1-a2`],
  ] as const)('%s: a line with the second player to move opens "1..."', async (id, query) => {
    stubEngine();
    const root = await mountAt(id, query);
    expect(await firstLine(root)).toMatch(/^1\.\.\. \S+ 2\. \S+ \S+$/);
  });

  it('jungle: a line with the first player to move opens "2."', async () => {
    stubEngine();
    const fen = encodeURIComponent('6r/7/7/7/7/7/7/7/E6 r 0 1');
    const root = await mountAt('jungle', `?fen=${fen}&moves=a1-a2 g9-g8`);
    expect(await firstLine(root)).toMatch(/^2\. \S+ \S+ 3\. \S+$/);
  });

  it('gomoku: a line with White to move opens "1..."', async () => {
    vi.stubEnv('VITE_GOMOKU_ENABLED', 'false');
    setResolvedAdmin(true);
    stubEngine();
    const root = await mountAt('gomoku', '?moves=h8');
    expect(await firstLine(root)).toBe('1... m1 2. m2 m3');
  });

  it('chess: a line with Black to move opens "1..."', async () => {
    stubEngine();
    const root = document.createElement('div');
    document.body.append(root);
    mountChessReview(root, {
      ariaLabel: 'Review',
      title: 'Review',
      summary: '',
      moves: [{ from: 'e2', to: 'e4' }],
      analysis: null,
      initialPosition: 'end',
    });
    expect(await firstLine(root)).toMatch(/^1\.\.\. \S+ 2\. \S+ \S+$/);
  });
});
