// Every study variant pins a move's annotation glyph ('??', '!', a user NAG) to
// the board, not only to the move list. A Chinese checkers study showed '?!' and
// '??' in its list while its board drew nothing: the presentation had no
// moveGlyphMarker hook and the board's setMarkers was empty, and no test asked.
//
// One case per study variant, keyed by StudyVariantId so a new study variant
// fails to compile until it has one. Each chapter is a single move carrying NAG
// 4 ('??'), mounted through the study dispatch at its last move. The move list
// showing '??' proves the move replayed; the board must then draw the badge.
import { readFileSync } from 'node:fs';
import {
  banqiPieceLetter,
  banqiStateToDealtFen,
  createInitialBanqiState,
  createInitialDuckXiangqiState,
  createInitialFortressXiangqiState,
  createInitialJieqiState,
  createInitialJungleFlipState,
  fortressXiangqiMoveToFsfUci,
  getBanqiLegalMoves,
  getDuckXiangqiLegalTurns,
  getFortressXiangqiLegalMoves,
  getJieqiLegalMoves,
  getJungleFlipLegalMoves,
  jieqiStateToDealtFen,
  jungleFlipStateToDealtFen,
} from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StudyVariantId } from '../study-catalog.js';
import { duckXiangqiTurnKey } from './duck-xiangqi-tree-adapter.js';
import { mountStudyReview, type StudyReviewConfig } from './study-review.js';
import type { TreeReviewHandle } from './tree-review.js';
import type { SerializedTree } from './tree-serialize.js';

const BLUNDER = 4; // NAG 4 is '??'

/** One move, glyphed, with whatever root the variant needs. */
function oneMove(uci: string, rest: Omit<SerializedTree, 'version' | 'root'> = {}): SerializedTree {
  return {
    version: 1,
    ...rest,
    root: { children: [{ uci, annotations: { glyphs: [BLUNDER] }, children: [] }] },
  };
}

const firstToken = (move: { from: string; to: string }) => `${move.from}${move.to}`;

const banqiStart = createInitialBanqiState('t');
const jieqiStart = createInitialJieqiState('t');
const flipStart = createInitialJungleFlipState('t');
const tkFixture = JSON.parse(
  readFileSync('../../packages/game/fixtures/three-kingdoms-banqi-78.json', 'utf8'),
) as { plies: { uci: string; revealed?: Parameters<typeof banqiPieceLetter>[0] }[] };
const tkFirst = tkFixture.plies[0]!;

const CASES: Record<StudyVariantId, SerializedTree> = {
  xiangqi: oneMove('h3e3'),
  jieqi: oneMove(firstToken(getJieqiLegalMoves(jieqiStart)[0]!), {
    rootFen: jieqiStateToDealtFen(jieqiStart),
  }),
  banqi: oneMove(firstToken(getBanqiLegalMoves(banqiStart)[0]!), {
    rootFen: banqiStateToDealtFen(banqiStart),
  }),
  'ffq-banqi': oneMove('c1a1x:G', {
    replay: 'ffq-banqi-public-v1',
    initialRevealed: [
      { color: 'red', role: 'cannon' },
      { color: 'black', role: 'horse' },
      { color: 'red', role: 'soldier' },
      { color: 'black', role: 'advisor' },
    ],
  }),
  'three-kingdoms-banqi': oneMove(
    tkFirst.revealed ? `${tkFirst.uci}:${banqiPieceLetter(tkFirst.revealed)}` : tkFirst.uci,
    { replay: 'three-kingdoms-banqi-public-v1' },
  ),
  'duck-xiangqi': oneMove(
    duckXiangqiTurnKey(getDuckXiangqiLegalTurns(createInitialDuckXiangqiState('t'))[0]!),
  ),
  'crazyhouse-xiangqi': oneMove('h3e3'),
  'dark-xiangqi': oneMove('h3e3'),
  'dark-chess': oneMove('e2e4'),
  jungle: oneMove('a3a4'),
  'jungle-flip': oneMove(firstToken(getJungleFlipLegalMoves(flipStart)[0]!), {
    rootFen: jungleFlipStateToDealtFen(flipStart),
  }),
  'chinese-checkers': oneMove('e4-d5'),
  go: oneMove('E5'),
  gomoku: oneMove('h8'),
  'fortress-xiangqi': oneMove(
    fortressXiangqiMoveToFsfUci(
      getFortressXiangqiLegalMoves(createInitialFortressXiangqiState('t'))[0]!,
    ),
  ),
  'atomic-xiangqi': oneMove('h3e3'),
  chess: oneMove('e2e4'),
};

let handle: TreeReviewHandle | null = null;
beforeEach(() => {
  vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'true');
  vi.stubEnv('VITE_GO_ENABLED', 'true');
  vi.stubEnv('VITE_DARK_XIANGQI_ENABLED', 'true');
});
afterEach(() => {
  handle?.destroy();
  handle = null;
  document.body.replaceChildren();
  vi.unstubAllEnvs();
});

describe('study board glyph conformance', () => {
  it.each(Object.entries(CASES) as [StudyVariantId, SerializedTree][])(
    '%s: the board badges the move the list marks ??',
    async (variant, tree) => {
      const root = document.createElement('div');
      document.body.append(root);
      handle = await mountStudyReview(variant, root, {
        title: 'Study',
        summary: '',
        ariaLabel: 'Study board',
        reviewSurface: 'study',
        initialTree: tree,
        initialPosition: 'end',
        rootFen: tree.rootFen,
      } as StudyReviewConfig);
      const listed = [...root.querySelectorAll('.review-move-list__suffix')].map((el) =>
        el.textContent?.trim(),
      );
      // The move replayed and the list states the verdict.
      expect(listed).toContain('??');
      const badges = [...root.querySelectorAll('.xq-marker--glyph')];
      expect(badges.map((badge) => badge.textContent?.trim())).toEqual(['??']);
      expect(badges[0]!.classList.contains('xq-marker--blunder')).toBe(true);
    },
  );
});
