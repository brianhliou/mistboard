// The gamebook guess-the-move state machine, against the real xiangqi kernel: a
// correct move advances past the learner's move + the auto opponent reply; a wrong
// (but legal) move is 'bad' then retry returns to 'play'; the line ends at the tip;
// and a play node's authored hint surfaces. Coach text lives on the node the learner
// is AT (the prompt for the move to find).

import {
  applyStandardXiangqiMove,
  createInitialXiangqiState,
  getStandardXiangqiLegalMoves,
  parseStandardXiangqiFen,
  type XiangqiGameState,
  type XiangqiMove,
} from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import { createGameTree, ROOT_PATH } from './game-tree.js';
import { createGamebookSession, type GamebookConfig } from './gamebook-play.js';
import { deserializeTree, type SerializedNode } from './tree-serialize.js';
import { xiangqiTreeAdapter } from './xiangqi-tree-adapter.js';

function build() {
  const s0 = createInitialXiangqiState('fixture');
  const first = getStandardXiangqiLegalMoves(s0);
  const m1 = first[0]!;
  const altFirst = first[1]!;
  const s1 = applyStandardXiangqiMove(s0, m1);
  const m2 = getStandardXiangqiLegalMoves(s1)[0]!;
  const s2 = applyStandardXiangqiMove(s1, m2);
  const m3 = getStandardXiangqiLegalMoves(s2)[0]!;
  const tree = createGameTree(xiangqiTreeAdapter, [m1, m2, m3]);
  return { tree, m1, m2, m3, altFirst };
}

const config = (): GamebookConfig<XiangqiMove, XiangqiGameState> => ({
  moveKey: xiangqiTreeAdapter.moveKey,
  isLegal: xiangqiTreeAdapter.isLegal,
  learner: 'red',
  sideToMove: (truth) => (truth.status.type === 'playing' ? truth.status.turn : null),
  comment: (node) => node.annotations?.comments?.[0]?.text,
  hint: (node) => node.annotations?.gamebook?.hint,
  deviation: (node) => node.annotations?.gamebook?.deviation,
});

describe('gamebook session', () => {
  it('advances on a correct move, auto-plays the opponent reply, and ends at the tip', () => {
    const { tree, m1, m3 } = build();
    const session = createGamebookSession(tree, config());
    expect(session.view().feedback).toBe('play'); // red to move at the start

    expect(session.attempt(m1)).toBe('good');
    // black's reply is auto-played → red to move again at ply 2.
    expect(session.view().feedback).toBe('play');
    expect(session.node().ply).toBe(2);

    expect(session.attempt(m3)).toBe('good');
    expect(session.view().feedback).toBe('end');
  });

  it('marks a wrong (legal) move bad, then retry returns to play', () => {
    const { tree, altFirst } = build();
    const session = createGamebookSession(tree, config());
    expect(session.attempt(altFirst)).toBe('bad');
    expect(session.view().feedback).toBe('bad');
    session.retry();
    expect(session.view().feedback).toBe('play');
  });

  it('keeps the board live after a wrong move: the next attempt is the retry', () => {
    const { tree, altFirst, m1 } = build();
    const session = createGamebookSession(tree, config());
    expect(session.attempt(altFirst)).toBe('bad');
    expect(session.view().awaitingMove).toBe(true);
    expect(session.attempt(altFirst)).toBe('bad');
    expect(session.attempt(m1)).toBe('good');
    expect(session.view().feedback).not.toBe('bad');
  });

  it('surfaces the current play node hint and resets to the top', () => {
    const { tree, m1 } = build();
    tree.annotateAt(ROOT_PATH, { gamebook: { hint: 'Open the cannon.' } });
    const session = createGamebookSession(tree, config());
    expect(session.view().hint).toBe('Open the cannon.');
    session.attempt(m1);
    expect(session.node().ply).toBe(2);
    session.reset();
    expect(session.node().ply).toBe(0);
    expect(session.view().hint).toBe('Open the cannon.');
  });
});

it('settles an opponent-first tree onto the learner with the recorded last move, including reset', () => {
  const { tree, m1 } = build();
  const session = createGamebookSession(tree, { ...config(), learner: 'black' });
  for (let i = 0; i < 2; i++) {
    expect(session.node()).toBe(tree.root.children[0]);
    expect(session.view().awaitingMove).toBe(true);
    const view = xiangqiTreeAdapter.project(session.node().truth)[0]!.view;
    expect(view.status).toMatchObject({ type: 'playing', turn: 'black' });
    expect(view.lastMove).toMatchObject(m1);
    session.reset();
  }
});

// Either soldier mates on f10. The lesson has to pick one as its line.
it('accepts an authored alternative to the finishing move, and no other side line', () => {
  const step = (uci: string, ...children: SerializedNode[]): SerializedNode => ({ uci, children });
  const rootFen = '3ak4/4aPP2/b8/9/9/9/9/9/9/4K4 r - - 0 1';
  const root = parseStandardXiangqiFen(rootFen);
  if (!root.ok) throw new Error(root.error);
  const line = step('g9g10', step('a8c6', step('g10f10'), step('f9f10')));
  const serialized = {
    version: 1 as const,
    rootFen,
    root: { children: [line, step('f9f10', step('e9f10'))] },
  };
  for (const last of ['g10f10', 'f9f10']) {
    const session = createGamebookSession(
      deserializeTree(xiangqiTreeAdapter, serialized, root.state),
      config(),
    );
    const move = (uci: string) => session.node().children.find((c) => c.id === uci)!.move!;
    expect(session.attempt(move('f9f10'))).toBe('bad');
    expect(session.attempt(move('g9g10'))).toBe('good');
    const finish = move(last);
    expect(session.attempt(finish)).toBe('good');
    expect(session.node().move).toEqual(finish);
    expect(session.view().feedback).toBe('end');
  }
});
