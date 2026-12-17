// "Flip the board" on every chapter embed (#1258): study, line and broadcast
// embeds all mount through the chapter card, so one chapter per variant on the
// real boards proves the item is there and that the board turns over.
import { createInitialJungleFlipState, jungleFlipStateToDealtFen } from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ENDGAME_ROOT_FEN } from '../articles/banqi-endgame-diagrams.js';
import type { StudyChapterPayload, StudyTreeNode } from '../study-chapter-spec.js';
import { CHAPTER_EMBED_VARIANTS, mountEmbedStudy } from './embed-study-page.js';

const TAGS = { red: 'Ann', black: 'Bo', event: 'Flip test' };

/** A short mainline as the study tree stores it. */
function chainTree(tokens: readonly string[]): StudyTreeNode {
  let children: StudyTreeNode[] = [];
  for (const uci of [...tokens].reverse()) children = [{ uci, children }];
  return { children };
}

const JIEQI_ROOT =
  'xxxxkxxxx/9/1x5x1/x1x1x1x1x/9/9/X1X1X1X1X/1X5X1/9/XXXXKXXXX w ' +
  'R2A2C2P5N2B2r2a2c2p5n2b2 0 1 prnabpbrccppanpCNPNAPAPBRPPRCB';

/** One chapter per chapter-embed variant. A variant added to the embed fails
 *  the coverage test until it has a line here. */
const CHAPTERS: Record<string, Omit<StudyChapterPayload, 'id' | 'name'>> = {
  xiangqi: { variant: 'xiangqi', tags: TAGS, root: { root: chainTree(['h3e3', 'h8e8']) } },
  'dark-xiangqi': {
    variant: 'dark-xiangqi',
    tags: TAGS,
    root: { root: chainTree(['e4e5', 'a7a6']) },
  },
  'duck-xiangqi': {
    variant: 'duck-xiangqi',
    tags: TAGS,
    root: { root: { children: [{ uci: 'b3b5@d9', children: [{ uci: 'b8b6@a8' }] }] } },
  },
  'atomic-xiangqi': {
    variant: 'atomic-xiangqi',
    tags: TAGS,
    root: { root: chainTree(['h3e3', 'h8e8']) },
  },
  'fortress-xiangqi': { variant: 'fortress-xiangqi', tags: TAGS, root: { root: { children: [] } } },
  'crazyhouse-xiangqi': {
    variant: 'crazyhouse-xiangqi',
    tags: TAGS,
    root: { root: chainTree(['h3e3', 'h8e8']) },
  },
  jieqi: { variant: 'jieqi', tags: TAGS, root: { rootFen: JIEQI_ROOT, root: { children: [] } } },
  banqi: {
    variant: 'banqi',
    tags: TAGS,
    root: { rootFen: ENDGAME_ROOT_FEN, root: { children: [] } },
  },
  jungle: {
    variant: 'jungle',
    tags: TAGS,
    root: {
      rootFen: 't5l/1c3d1/e1w1p1r/7/7/7/R1P1W1E/1D3C1/L5T r 0 1',
      root: chainTree(['a1b1', 'a9b9']),
    },
  },
  'jungle-flip': {
    variant: 'jungle-flip',
    tags: TAGS,
    root: {
      rootFen: jungleFlipStateToDealtFen(createInitialJungleFlipState('t')),
      root: chainTree(['a1a1', 'd4d4']),
    },
  },
  chess: { variant: 'chess', tags: TAGS, root: { root: chainTree(['e2e4', 'e7e5']) } },
  'dark-chess': { variant: 'dark-chess', tags: TAGS, root: { root: chainTree(['e2e4', 'e7e5']) } },
  gomoku: {
    variant: 'gomoku',
    tags: { black: 'Ann', white: 'Bo' },
    root: { root: chainTree(['h8', 'h9']) },
  },
  go: {
    variant: 'go',
    tags: { black: 'Ann', white: 'Bo' },
    root: { root: chainTree(['E5', 'C3']) },
  },
  // Drawn only while its build flag is on (#1232); the test turns it on.
  'chinese-checkers': {
    variant: 'chinese-checkers',
    tags: TAGS,
    root: { root: chainTree(['e4-d5', 'c10-d9']) },
  },
  'three-kingdoms-banqi': {
    variant: 'three-kingdoms-banqi',
    root: { replay: 'three-kingdoms-banqi-public-v1', root: chainTree(['@a1:R', '@b1:s']) },
  },
  'ffq-banqi': {
    variant: 'ffq-banqi',
    tags: TAGS,
    root: {
      replay: 'ffq-banqi-public-v1',
      initialRevealed: [
        { color: 'red', role: 'cannon' },
        { color: 'black', role: 'horse' },
        { color: 'red', role: 'soldier' },
        { color: 'black', role: 'advisor' },
      ],
      root: chainTree(['c1a1x:g', '@a0:S']),
    },
  },
};

/** Boards whose renderer draws one orientation by design, as on /watch and in
 *  the room: a deal with no sides (banqi, Three Kingdoms banqi, flip jungle)
 *  and the gomoku and Go A1-bottom-left grids. Their cards offer no flip
 *  (decided 2026-11-29). Every other board must draw differently once flipped. */
const FIXED_BOARDS = new Set(['banqi', 'three-kingdoms-banqi', 'jungle-flip', 'gomoku', 'go']);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  document.body.innerHTML = '';
});

function flipItem(root: HTMLElement): HTMLButtonElement | undefined {
  return [...root.querySelectorAll<HTMLButtonElement>('.embed-card-menu-item')].find(
    (item) => item.textContent === 'Flip board',
  );
}

const seatOrder = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>('.embed-card-seat')].map((s) => s.dataset.seat);
// The board's drawing without the per-mount ids a renderer may stamp on it.
const boardDrawing = (root: HTMLElement) =>
  (root.querySelector('.embed-board')?.innerHTML ?? '').replace(/id="[^"]*"|url\(#[^)]*\)/g, '');

describe('Flip the board on every chapter embed', () => {
  it('has a chapter for every chapter-embed variant', () => {
    expect([...CHAPTER_EMBED_VARIANTS].filter((v) => !(v in CHAPTERS))).toEqual([]);
  });

  it.each([...CHAPTER_EMBED_VARIANTS])(
    '%s: the card menu turns the board over',
    async (variant) => {
      const chapter = { id: 'flip', name: 'Flip', ...CHAPTERS[variant]! } as StudyChapterPayload;
      if (variant === 'chinese-checkers') vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'true');
      vi.stubGlobal('fetch', async (url: string) => ({
        ok: true,
        status: 200,
        json: async () =>
          url.endsWith('/decisions')
            ? { decisions: [] }
            : { study: { id: 's' }, chapters: [chapter] },
      }));
      const root = document.createElement('div');
      document.body.append(root);
      await mountEmbedStudy(root, { studyId: 's', chapterId: 'flip' });
      expect(root.querySelector('.embed-board svg'), `${variant}: no board`).not.toBeNull();
      const seats = seatOrder(root);
      const drawing = boardDrawing(root);
      const item = flipItem(root);
      if (FIXED_BOARDS.has(variant)) {
        expect(item, `${variant}: a fixed board offers "Flip board"`).toBeUndefined();
        return;
      }
      expect(item, `${variant}: no "Flip board" item in the card menu`).toBeDefined();
      item!.click();
      await vi.waitFor(() => expect(seatOrder(root)).toEqual([...seats].reverse()));
      expect(boardDrawing(root), `${variant}: the board did not turn over`).not.toBe(drawing);
      // Flipping back restores the first drawing exactly.
      flipItem(root)!.click();
      await vi.waitFor(() => expect(seatOrder(root)).toEqual(seats));
      expect(boardDrawing(root)).toBe(drawing);
    },
  );
});

// The xiangqi board names its bottom seat by move order, so a chapter that
// starts with Black to move had Red's name over the board and Black's under it.
describe('seat names on a chapter that starts with Black to move', () => {
  it('keeps Red under a red-side board and Black over it', async () => {
    const chapter = {
      id: 'black-first',
      name: 'Black first',
      variant: 'xiangqi',
      tags: TAGS,
      root: {
        rootFen: '2baka3/9/b8/9/4P4/2R6/9/B1nA5/9/2B1KA3 b - - 0 1',
        root: chainTree(['c3a4', 'c5b5']),
      },
    } as StudyChapterPayload;
    vi.stubGlobal('fetch', async (url: string) => ({
      ok: true,
      status: 200,
      json: async () =>
        url.endsWith('/decisions')
          ? { decisions: [] }
          : { study: { id: 's' }, chapters: [chapter] },
    }));
    const root = document.createElement('div');
    document.body.append(root);
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'black-first' });
    const names = [...root.querySelectorAll<HTMLElement>('.embed-card-seat')].map((s) =>
      s.textContent?.trim(),
    );
    expect(names).toEqual(['Bo', 'Ann']);
  });
});
