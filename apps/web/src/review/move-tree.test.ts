// DOM coverage for the branching move-tree renderer: mainline cells, an inlined
// variation, current-node highlight, and the jump callback. Uses the real
// xiangqi adapter so the tree is built from a legal game.

import {
  applyStandardXiangqiMove,
  createInitialXiangqiState,
  getStandardXiangqiLegalMoves,
} from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pinXiangqiNotation } from '../xiangqi-notation.js';
import { createGameTree, ROOT_PATH, type TreePath } from './game-tree.js';
import { createMoveTree, pathKey } from './move-tree.js';
import { xiangqiTreeAdapter } from './xiangqi-tree-adapter.js';

function seededTree() {
  const s0 = createInitialXiangqiState('fixture');
  const first = getStandardXiangqiLegalMoves(s0);
  const m1 = first[0]!;
  const altFirst = first[1]!;
  const s1 = applyStandardXiangqiMove(s0, m1);
  const m2 = getStandardXiangqiLegalMoves(s1)[0]!;
  const tree = createGameTree(xiangqiTreeAdapter, [m1, m2]);
  // Add an alternative first move → a variation off the root.
  tree.addMove(ROOT_PATH, altFirst);
  return { tree, m1, m2, altFirst };
}

// These tests locate cells by from-to text; pin coordinate labels so the
// reader's notation default (algebraic) does not become the subject.
beforeEach(() => pinXiangqiNotation('coordinate'));
afterEach(() => pinXiangqiNotation(null));

describe('createMoveTree', () => {
  it('renders mainline cells and an inlined variation', () => {
    const { tree, m1, m2, altFirst } = seededTree();
    const moveTree = createMoveTree(tree, { onJump: () => {} });
    const text = moveTree.el.textContent ?? '';
    expect(text).toContain(`${m1.from}-${m1.to}`);
    expect(text).toContain(`${m2.from}-${m2.to}`);
    // The alternative first move renders as a variation block, in parentheses.
    expect(moveTree.el.querySelector('.move-tree__variation')).not.toBeNull();
    expect(text).toContain(`${altFirst.from}-${altFirst.to}`);
  });

  it('interleaves a root variation right after move 1, splitting the two-ply row', () => {
    // seededTree: mainline [m1 (white 1), m2 (black 1)] + altFirst as an
    // alternative to move 1 (a root variation). The variation must render BETWEEN
    // move 1 and black's reply — not dumped after the whole mainline — and move 1's
    // row splits so black's reply resumes on its own "1…" row.
    const { tree, m2, altFirst } = seededTree();
    const moveTree = createMoveTree(tree, { onJump: () => {} });
    const rows = [...(moveTree.el.querySelector('.review-move-list__rows')?.children ?? [])];

    // [0] mainline row for move 1, [1] the variation breakout, [2] black's "1…" row.
    expect(rows[0]?.classList.contains('review-move-list__row')).toBe(true);
    expect(rows[1]?.classList.contains('move-tree__variation')).toBe(true);
    expect(rows[1]?.textContent).toContain(`${altFirst.from}-${altFirst.to}`);
    // The variation is NOT the last element (it is not dumped at the bottom).
    expect(rows.indexOf(rows[1]!)).toBeLessThan(rows.length - 1);
    // Black's reply resumes on a later row, marked as a continuation ("…").
    const blackRow = rows.find(
      (r) =>
        r.classList.contains('review-move-list__row') &&
        r.textContent?.includes(`${m2.from}-${m2.to}`),
    );
    expect(blackRow).toBeTruthy();
    expect(blackRow?.querySelector('.review-move-list__number')?.textContent).toContain('…');
  });

  it('highlights the current node and fires onJump with its path', () => {
    const { tree, m1 } = seededTree();
    let jumped: TreePath | null = null;
    const moveTree = createMoveTree(tree, { onJump: (path) => (jumped = path) });

    const firstMovePath: TreePath = [tree.root.children[0]!.id];
    moveTree.setCurrent(firstMovePath);
    const current = moveTree.el.querySelector('.review-move-list__move--current');
    expect(current?.textContent).toContain(`${m1.from}-${m1.to}`);

    (current as HTMLButtonElement).click();
    expect(jumped).not.toBeNull();
    expect(pathKey(jumped!)).toBe(pathKey(firstMovePath));
  });

  it('setCurrent moves the current class from the old cell to the new one (#608)', () => {
    const { tree } = seededTree();
    const moveTree = createMoveTree(tree, { onJump: () => {} });
    const currentCells = () => [
      ...moveTree.el.querySelectorAll('.review-move-list__move--current'),
    ];
    const first = tree.root.children[0]!;
    const second = first.children[0]!;
    const firstCell = () => moveTree.el.querySelectorAll<HTMLElement>('.move-tree__move')[0];

    moveTree.setCurrent([first.id]);
    expect(currentCells()).toHaveLength(1);
    const before = currentCells()[0];

    // A step touches only the old and the new cell, not every cell in the list:
    // a long game has thousands, and toggling each one was part of the step cost.
    const tokenList = Object.getPrototypeOf(moveTree.el.classList) as DOMTokenList;
    const add = vi.spyOn(tokenList, 'add');
    const remove = vi.spyOn(tokenList, 'remove');
    const toggle = vi.spyOn(tokenList, 'toggle');
    moveTree.setCurrent([first.id, second.id]);
    const calls = add.mock.calls.length + remove.mock.calls.length + toggle.mock.calls.length;
    add.mockRestore();
    remove.mockRestore();
    toggle.mockRestore();
    expect(calls).toBeLessThanOrEqual(2);

    expect(currentCells()).toHaveLength(1);
    expect(currentCells()[0]).not.toBe(before);
    expect(before?.classList.contains('review-move-list__move--current')).toBe(false);

    // A path with no cell clears the mark; a rebuild starts clean and the next
    // setCurrent marks the fresh cell.
    moveTree.setCurrent([...ROOT_PATH]);
    expect(currentCells()).toHaveLength(0);
    moveTree.setCurrent([first.id]);
    moveTree.rebuild();
    expect(currentCells()).toHaveLength(0);
    moveTree.setCurrent([first.id]);
    expect(currentCells()).toEqual([firstCell()]);
  });

  it('offers promote/delete on a right-clicked move', () => {
    const { tree, altFirst } = seededTree();
    let promoted: TreePath | null = null;
    const moveTree = createMoveTree(tree, {
      onJump: () => {},
      onPromote: (path) => (promoted = path),
      onDelete: () => {},
    });
    const label = `${altFirst.from}-${altFirst.to}`;
    const cell = [...moveTree.el.querySelectorAll('.review-move-list__move')].find((c) =>
      c.textContent?.includes(label),
    );
    cell?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
    const menu = document.querySelector('.move-tree__menu');
    expect(menu).not.toBeNull();
    const promote = [...menu!.querySelectorAll('button')].find(
      (b) => b.textContent === 'Promote to mainline',
    );
    promote?.click();
    expect(promoted).not.toBeNull();
    expect(pathKey(promoted!)).toBe(pathKey(tree.pathTo(tree.root.children[1]!)));
    document.querySelector('.move-tree__menu')?.remove();
  });

  it('leaves a bare analysis tree visually empty', () => {
    const tree = createGameTree(xiangqiTreeAdapter);
    const moveTree = createMoveTree(tree, { onJump: () => {} });
    expect(moveTree.el.querySelector('.review-move-list__rows')?.childElementCount).toBe(0);
    expect(moveTree.el.textContent).not.toContain('No moves');
  });

  it('keeps the eval on a chance ply that also carries a luck badge', () => {
    // The three slots read orthogonally: glyph = decision quality, luck = the reveal's variance,
    // eval = the objective value of the position that resulted. A reveal shows all three. Pin
    // against the old rule (eval suppressed wherever a luck badge rendered), which also made eval
    // visibility track auth state, since the decomposition only runs for signed-in viewers.
    const { tree, m1 } = seededTree();
    const moveTree = createMoveTree(tree, { onJump: () => {} });
    const key = pathKey([tree.root.children[0]!.id]);
    moveTree.annotate(
      new Map([[key, { eval: '+2.0', luck: '🎲 +11%', luckTone: 'lucky' as const }]]),
    );
    const cell = [...moveTree.el.querySelectorAll('.review-move-list__move')].find((c) =>
      c.textContent?.includes(`${m1.from}-${m1.to}`),
    );
    expect(cell?.querySelector('.review-move-list__luck')?.textContent).toBe('🎲 +11%');
    expect(cell?.querySelector('.review-move-list__eval')?.textContent).toBe('+2.0');
    // The badge names its move, so the luck card can open for it from any ply.
    expect(cell?.querySelector<HTMLElement>('.review-move-list__luck')?.dataset.luckPath).toBe(key);
    // Moves without luck have no empty slot or margin beside their label.
    expect(moveTree.el.querySelectorAll('.review-move-list__luck')).toHaveLength(1);
    const keyed = [...moveTree.el.querySelectorAll<HTMLElement>('.review-move-list__luck')].filter(
      (badge) => badge.dataset.luckPath !== undefined,
    );
    expect(keyed).toHaveLength(1);
    moveTree.annotate(new Map([[key, { eval: '+2.0' }]]));
    expect(moveTree.el.querySelector('.review-move-list__luck')).toBeNull();
    expect(moveTree.el.querySelector('.review-move-list__eval')?.textContent).toBe('+2.0');
  });

  it('shows a local engine eval where no analysis eval is, and repaints it in place', () => {
    const { tree } = seededTree();
    const first = tree.root.children[0]!;
    const second = first.children[0]!;
    const local = new Map<string, { text: string; title?: string }>([
      [first.id, { text: '+0.3', title: 'Depth 12' }],
    ]);
    const moveTree = createMoveTree(tree, {
      onJump: () => {},
      localEval: (node) => local.get(node.id) ?? null,
    });
    const firstPath = tree.pathTo(first);
    const secondPath = tree.pathTo(second);
    const evalOf = (path: TreePath) => {
      const label = (path === firstPath ? first : second).label;
      return [...moveTree.el.querySelectorAll('.review-move-list__move')]
        .find((c) => c.querySelector('.review-move-list__san')?.textContent === label)
        ?.querySelector<HTMLElement>('.review-move-list__eval');
    };

    expect(evalOf(firstPath)?.textContent).toBe('+0.3');
    expect(evalOf(firstPath)?.title).toBe('Depth 12');
    expect(evalOf(firstPath)?.classList.contains('review-move-list__eval--local')).toBe(true);
    expect(evalOf(secondPath)?.textContent).toBe('');

    // A deeper result lands: the same cell updates without a rebuild.
    const cell = evalOf(secondPath);
    local.set(second.id, { text: '-0.1' });
    moveTree.refreshEval(secondPath);
    expect(evalOf(secondPath)).toBe(cell);
    expect(evalOf(secondPath)?.textContent).toBe('-0.1');

    // A whole-game analysis eval wins over the local one, unmarked.
    moveTree.annotate(new Map([[pathKey(firstPath), { eval: '+1.5', evalTitle: 'Server' }]]));
    expect(evalOf(firstPath)?.textContent).toBe('+1.5');
    expect(evalOf(firstPath)?.title).toBe('Server');
    expect(evalOf(firstPath)?.classList.contains('review-move-list__eval--local')).toBe(false);
    expect(evalOf(secondPath)?.textContent).toBe('-0.1');
  });

  it('lets a strictly deeper local eval take the slot from an analysis eval', () => {
    const { tree } = seededTree();
    const first = tree.root.children[0]!;
    const firstPath = tree.pathTo(first);
    const local = new Map<string, { text: string; title?: string; depth?: number }>();
    const moveTree = createMoveTree(tree, {
      onJump: () => {},
      localEval: (node) => local.get(node.id) ?? null,
    });
    const evalEl = () =>
      [...moveTree.el.querySelectorAll('.review-move-list__move')]
        .find((c) => c.querySelector('.review-move-list__san')?.textContent === first.label)
        ?.querySelector<HTMLElement>('.review-move-list__eval');
    moveTree.annotate(new Map([[pathKey(firstPath), { eval: '+1.5', evalDepth: 18 }]]));

    // Equal depth: the analysis keeps it.
    local.set(first.id, { text: '+0.4', title: 'Depth 18', depth: 18 });
    moveTree.refreshEval(firstPath);
    expect(evalEl()?.textContent).toBe('+1.5');
    expect(evalEl()?.classList.contains('review-move-list__eval--local')).toBe(false);

    // Deeper: the local result replaces it, marked local.
    local.set(first.id, { text: '+0.6', title: 'Depth 24', depth: 24 });
    moveTree.refreshEval(firstPath);
    expect(evalEl()?.textContent).toBe('+0.6');
    expect(evalEl()?.title).toBe('Depth 24');
    expect(evalEl()?.classList.contains('review-move-list__eval--local')).toBe(true);

    // An analysis eval with no depth (a rule verdict) is never replaced.
    moveTree.annotate(
      new Map([[pathKey(firstPath), { eval: '#1', evalTitle: 'Perpetual check' }]]),
    );
    expect(evalEl()?.textContent).toBe('#1');
    expect(evalEl()?.title).toBe('Perpetual check');
  });

  it('renders an annotated advice comment row before the move variations', () => {
    const { tree, m1 } = seededTree();
    const moveTree = createMoveTree(tree, { onJump: () => {} });
    const key = pathKey([tree.root.children[0]!.id]);
    moveTree.annotate(
      new Map([
        [
          key,
          {
            suffix: '??',
            suffixClass: 'blunder',
            comment: 'Blunder. h3-e3 was best.',
            commentClass: 'blunder',
          },
        ],
      ]),
    );
    const rows = [...(moveTree.el.querySelector('.review-move-list__rows')?.children ?? [])];
    const comment = moveTree.el.querySelector('.move-tree__comment');
    expect(comment?.textContent).toBe('Blunder. h3-e3 was best.');
    expect(comment?.classList.contains('move-tree__comment--blunder')).toBe(true);
    // Comment sits right after the judged move's row and BEFORE its variation
    // (seededTree attaches a root variation to move 1).
    const commentIndex = rows.findIndex((r) => r.classList.contains('move-tree__comment'));
    const variationIndex = rows.findIndex((r) => r.classList.contains('move-tree__variation'));
    expect(commentIndex).toBeGreaterThan(0);
    expect(variationIndex).toBe(commentIndex + 1);
    // The judged move's own row still precedes both.
    expect(rows[commentIndex - 1]?.textContent).toContain(`${m1.from}-${m1.to}`);
  });

  it('renders a root comment as an intro row above move 1', () => {
    const { tree, m1 } = seededTree();
    const moveTree = createMoveTree(tree, { onJump: () => {} });
    moveTree.annotate(
      new Map([['', { comment: 'The famous composition, red to move.', commentClass: 'user' }]]),
    );
    const rows = [...(moveTree.el.querySelector('.review-move-list__rows')?.children ?? [])];
    expect(rows[0]?.classList.contains('move-tree__comment')).toBe(true);
    expect(rows[0]?.classList.contains('move-tree__comment--user')).toBe(true);
    expect(rows[0]?.textContent).toBe('The famous composition, red to move.');
    expect(rows[1]?.textContent).toContain(`${m1.from}-${m1.to}`);
  });

  it('appends a terminal result block when a result is supplied', () => {
    const { tree } = seededTree();
    const moveTree = createMoveTree(tree, {
      onJump: () => {},
      result: { score: '0-1', label: 'Black wins by Checkmate' },
    });
    const rows = moveTree.el.querySelector('.review-move-list__rows');
    const result = rows?.querySelector('.move-tree__result');
    expect(result).not.toBeNull();
    expect(result?.querySelector('.move-tree__result-score')?.textContent).toBe('0-1');
    expect(result?.querySelector('.move-tree__result-label')?.textContent).toBe(
      'Black wins by Checkmate',
    );
    // It is the LAST element of the scrollable list.
    expect(rows?.lastElementChild).toBe(result);
  });

  it('brings the result into view with the last move, and only with it', () => {
    const { tree, m1 } = seededTree();
    const moveTree = createMoveTree(tree, {
      onJump: () => {},
      result: { score: '1-0', label: 'Red is victorious' },
    });
    document.body.append(moveTree.el);
    const rows = moveTree.el.querySelector<HTMLElement>('.review-move-list__rows')!;
    rows.style.overflowY = 'auto';
    Object.defineProperty(rows, 'scrollHeight', { value: 400 });
    Object.defineProperty(rows, 'clientHeight', { value: 100 });
    // Every row sits on the bottom edge; the result runs 60px below it.
    const spy = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this === rows) return { top: 0, bottom: 100, width: 50, height: 100 } as DOMRect;
        const isResult = this.classList.contains('move-tree__result');
        return (
          isResult
            ? { top: 100, bottom: 160, width: 50, height: 60 }
            : { top: 80, bottom: 100, width: 50, height: 20 }
        ) as DOMRect;
      });
    let path: TreePath = ROOT_PATH;
    let node = tree.root;
    while (node.children[0]) {
      node = node.children[0];
      path = [...path, node.id];
    }
    moveTree.setCurrent(path.slice(0, 1));
    expect(path.length).toBeGreaterThan(1);
    expect(rows.scrollTop, `${m1.from}-${m1.to} alone`).toBe(0);
    moveTree.setCurrent(path);
    expect(rows.scrollTop).toBe(60);
    spy.mockRestore();
    moveTree.el.remove();
  });
});
