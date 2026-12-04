import {
  CHINESE_CHECKERS_DEFAULT_RULES,
  chineseCheckersKernelState,
  chineseCheckersMovePath,
  chineseCheckersRoomStateFromPosition,
  createChineseCheckersRoomState,
  formatChineseCheckersMove,
  getChineseCheckersLegalMoves,
  parseChineseCheckersMove,
} from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeChineseCheckersTreeAdapter } from './chinese-checkers-tree-adapter.js';
import { createGameTree, ROOT_PATH } from './game-tree.js';
import { mountStudyReview } from './study-review.js';
import { deserializeTree, type SerializedTree, serializeTree } from './tree-serialize.js';

// Chinese checkers studies (#1232): a chapter is rooted at the start or at a
// kernel position string, its tree replays only moves the kernel allows (hop
// chains included), and the board refuses to mount while the flag is off.

// Red to move, with a two-hop chain open: g1 over two marbles to c5 (the
// position after e3-e5 a10-b9, written by hand as a chapter root would be).
const HOP_ROOT = 'B/BB/BBB/1BBB/1B3/6/7/6/2R2/RRRR/1RR/RR/R r';

function move(text: string) {
  const parsed = parseChineseCheckersMove(text);
  if (!parsed) throw new Error(`not a move: ${text}`);
  return parsed;
}

describe('Chinese checkers study tree', () => {
  const adapter = makeChineseCheckersTreeAdapter(CHINESE_CHECKERS_DEFAULT_RULES);

  it('accepts a hop chain and refuses moves the kernel does not allow', () => {
    const truth = chineseCheckersRoomStateFromPosition('study', HOP_ROOT)!;
    expect(truth).not.toBeNull();
    const kernel = chineseCheckersKernelState(truth);
    const chain = move('g1-c5');
    expect(chineseCheckersMovePath(kernel, chain)).toHaveLength(3);
    expect(adapter.isLegal(truth, chain)).toBe(true);

    const start = createChineseCheckersRoomState('study', CHINESE_CHECKERS_DEFAULT_RULES);
    // A Blue marble while Red is to move, a jump over nothing, a step onto a
    // marble, a hole off the board.
    for (const illegal of ['a10-b9', 'e3-e7', 'e4-e3', 'z9-e5']) {
      const parsed = parseChineseCheckersMove(illegal);
      if (!parsed) continue;
      expect(adapter.isLegal(start, parsed), illegal).toBe(false);
      expect(adapter.applyMove(start, parsed)).toBe(start);
    }
    // The chain is not legal from the start, where its marbles are elsewhere.
    expect(adapter.isLegal(start, chain)).toBe(false);
  });

  it('round-trips a chapter with a hand-set root and a variation', () => {
    const root = chineseCheckersRoomStateFromPosition('study', HOP_ROOT)!;
    const tree = createGameTree(adapter, [], root);
    const main = tree.addMove(ROOT_PATH, move('g1-c5'))!;
    expect(main).not.toBeNull();
    const reply = getChineseCheckersLegalMoves(
      chineseCheckersKernelState(tree.nodeAt(main)!.truth),
    )[0]!;
    tree.addMove(main, reply);
    const alternative = getChineseCheckersLegalMoves(chineseCheckersKernelState(root)).find(
      (candidate) => formatChineseCheckersMove(candidate) !== 'g1-c5',
    )!;
    tree.addMove(ROOT_PATH, alternative);
    // An illegal move never enters the tree.
    expect(tree.addMove(ROOT_PATH, move('e3-e7'))).toBeNull();

    const saved = JSON.parse(
      JSON.stringify(serializeTree(tree, adapter, { rootFen: HOP_ROOT })),
    ) as SerializedTree;
    expect(saved.rootFen).toBe(HOP_ROOT);
    expect(saved.root.children.map((child) => child.uci)).toEqual([
      'g1-c5',
      formatChineseCheckersMove(alternative),
    ]);
    expect(saved.root.children[0]!.children[0]!.uci).toBe(formatChineseCheckersMove(reply));

    const reloaded = deserializeTree(
      adapter,
      saved,
      chineseCheckersRoomStateFromPosition('study', saved.rootFen!)!,
    );
    expect(serializeTree(reloaded, adapter, { rootFen: HOP_ROOT })).toEqual(saved);
  });

  it('drops a stored move the kernel refuses, with everything under it', () => {
    const saved: SerializedTree = {
      version: 1,
      root: {
        children: [
          { uci: 'e3-e5', children: [] },
          { uci: 'e3-e7', children: [{ uci: 'a10-b9', children: [] }] },
          { uci: 'nonsense', children: [] },
        ],
      },
    };
    const tree = deserializeTree(adapter, saved);
    expect(serializeTree(tree, adapter).root.children.map((child) => child.uci)).toEqual(['e3-e5']);
  });
});

describe('Chinese checkers study board', () => {
  beforeEach(() => {
    Object.assign(Element.prototype, {
      animate: vi.fn(() => ({ addEventListener() {}, finished: Promise.resolve() })),
      getAnimations: () => [],
    });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    delete (Element.prototype as { animate?: unknown }).animate;
    delete (Element.prototype as { getAnimations?: unknown }).getAnimations;
    document.body.replaceChildren();
  });

  const tree: SerializedTree = {
    version: 1,
    rootFen: HOP_ROOT,
    root: { children: [{ uci: 'g1-c5', children: [] }] },
  };

  it('refuses to mount while the flag is off', async () => {
    vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'false');
    await expect(
      mountStudyReview('chinese-checkers', document.createElement('div'), {
        title: '',
        summary: '',
        ariaLabel: 'Study board',
        rootFen: HOP_ROOT,
        initialTree: tree,
      }),
    ).rejects.toThrow(/chinese-checkers/);
  });

  it('mounts at the chapter root with the flag on and saves the tree unchanged', async () => {
    vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'true');
    const root = document.createElement('div');
    document.body.append(root);
    const handle = await mountStudyReview('chinese-checkers', root, {
      title: 'Hops',
      summary: '',
      ariaLabel: 'Study board',
      reviewSurface: 'study',
      rootFen: HOP_ROOT,
      initialTree: tree,
      initialPosition: 'end',
    });
    try {
      expect(root.querySelector('.cc-live-board')).not.toBeNull();
      expect(handle.serialize()).toEqual(tree);
    } finally {
      handle.destroy();
    }
  });
});
