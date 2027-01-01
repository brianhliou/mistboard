import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyFFQBanqiMove,
  type BanqiSquare,
  banqiPieceLetter,
  createFFQBanqiDeal,
  createFFQBanqiStateFromSetup,
  createInitialJungleFlipState,
  FFQ_BANQI_FACE_UP_SQUARES,
  type FFQBanqiMove,
  type FFQBanqiReplayIdentity,
  ffqBanqiPlyReveal,
  ffqBanqiReplayMoveToUci,
  getFFQBanqiLegalMoves,
  type JieqiSquare,
  jungleFlipPieceLetter,
  jungleFlipStateToDealtFen,
} from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ENDGAME_LINE, ENDGAME_ROOT_FEN } from '../articles/banqi-endgame-diagrams.js';
import { duckXiangqiGhostSvg } from '../duck-xiangqi-board.js';
import { ffqBanqiStudyLine, mountFFQBanqiStudyReplay } from '../ffq-banqi-study-replay.js';
import { JUNGLE_ART } from '../jungle-art.js';
import { jieqiMarkerSvg } from '../live-jieqi-render.js';
import { ffqBanqiDecisionOverlay } from '../review/ffq-banqi-decisions.js';
import { STUDY_VARIANTS } from '../study-catalog.js';
import type { StudyChapterPayload, StudyTreeNode } from '../study-chapter-spec.js';
import { threeKingdomsBanqiStudyLine } from '../three-kingdoms-banqi-study-replay.js';
import { xiangqiMarkerSvg } from '../xiangqi-board.js';
import { embedStudyRouteFromPath } from './embed-route.js';
import { CHAPTER_EMBED_VARIANTS, mountEmbedStudy } from './embed-study-page.js';

/** Study variants the embed card deliberately refuses by name, each with why.
 *  Chinese Checkers left this list for a flag gate (#1232): the card draws it
 *  only while VITE_CHINESE_CHECKERS_ENABLED is on (tests at the end). */
const EMBED_REFUSED_STUDY_VARIANTS: Readonly<Record<string, string>> = {};

const CHAPTER = {
  id: 'Ue0EgpS7',
  name: '1956 · The first national championship',
  orientation: 'red',
  tags: { red: 'Li Yiting', black: 'Yang Guanlin', event: '1956', result: '1-0' },
  root: {
    root: {
      children: [
        { uci: 'h3e3', annotations: { glyphs: [6] }, children: [{ uci: 'h8e8' }] },
        { uci: 'b1c3' },
      ],
    },
  },
};

/** A mainline as the study tree stores it: each move the first child of the last. */
function chainTree(tokens: readonly string[]): { children: unknown[] } {
  let children: unknown[] = [];
  for (const uci of [...tokens].reverse()) children = [{ uci, children }];
  return { children };
}

// Prod study NUVBVjFf chapter qh5eSTC9 (fortress), the full mainline.
const FORTRESS_GAME_1 = (
  'd1b3 c8c6 e1d1 a7a6 f2f3 a6a5 f3f4 a5a4 f1e3 a8a5 f4f5 a5c5 d1f1 c5c3 f5g5 d8f6 e3f5 ' +
  'c6b6 f5d4 d7d6 g5f5 d6d5 d4b5 c3c5 f5f6 c5b5 f6e6 N@f4 E@d1 d5d4 e6d6 b5c5 g2g3 f7f6 ' +
  'd6e6 g8f7 e6f6 f7f6 f1f6 P@c2 d1f3 d4d3 d2d3 f4d3 Q@d1 P@c3 P@a5 c5a5 d1c2 c3c2 P@d2 ' +
  'c2d2 f6d6 P@c2 g1f1 a5c5 d6d2 c2d2 P@b5 c5b5 P@a6 b6b3 b2b3 d2c2 a1b2 c2b2 c1b2 P@c2 ' +
  'f3d1 P@f2 b1a1 c2b2 f1f2 d3f2 C@f1 f2d1 P@f6 e8f7 f6f7 f8f7 A@b1 C@e1 P@c1 d1c3 f1f6 b2b1'
).split(' ');

// Prod study wd6c7qvG chapter AMY9DrPj (jieqi): the dealt root and the mainline.
const JIEQI_GAME_18_ROOT =
  'xxxxkxxxx/9/1x5x1/x1x1x1x1x/9/9/X1X1X1X1X/1X5X1/9/XXXXKXXXX w ' +
  'R2A2C2P5N2B2r2a2c2p5n2b2 0 1 prnabpbrccppanpCNPNAPAPBRPPRCB';
const JIEQI_GAME_18 = (
  'i4i5 a7a6 g4g5 g7g6 c4c5 h8h1 i1h1 c7c6 c5d3 g6i5 d3e5 c10e8 e5c6 b8b1 a1b1 a6a5 c6e7 ' +
  'a5a4 h3h9 i10i9 b3b9 i9h9 e4e5 i5g4 f1e2 h9h1 e2e3 h1g1 e1e2 b10d9 g5h7 g1d1 h7f8 e10e9 ' +
  'e7c8 e9f9 c8d10 a10d10 b1b2 d9d2'
).split(' ');

/** Where a glyph badge sits on a jieqi board: its disc's centre and label. */
function badgeAt(board: Element | null | undefined, selector: string) {
  const disc = board?.querySelector(`${selector} circle`);
  return {
    cx: disc?.getAttribute('cx'),
    cy: disc?.getAttribute('cy'),
    text: board?.querySelector(selector)?.textContent,
  };
}

/** The badge the jieqi board's own marker renderer pins on `square`. */
function expectedBadge(square: string, text: string, perspective: 'red' | 'black') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.innerHTML = jieqiMarkerSvg(
    { square: square as JieqiSquare, kind: 'glyph', text, className: 'probe' },
    perspective,
  );
  return badgeAt(svg, '.probe');
}

// The shipped banqi tablebase files (public/tablebase/banqi/v1).
const PUBLIC = resolve(dirname(fileURLToPath(import.meta.url)), '../../public');

function stubFetch(status: number, body: unknown) {
  vi.stubGlobal('fetch', async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('study embed phone notes', () => {
  const rootNote = 'Start with the cannon. Keep the central file clear.';
  const moveNote =
    'The cannon controls the central file. The horse can develop next, while the rook stays behind the soldiers. Do not advance the central soldier until the pieces can support it.';
  const lineNote = 'Develop the other cannon instead.';

  async function mount(hideSolution = false) {
    stubFetch(200, {
      chapters: [
        {
          ...CHAPTER,
          root: {
            root: {
              annotations: { comments: [{ text: rootNote }] },
              children: [
                {
                  uci: 'h3e3',
                  annotations: { comments: [{ text: moveNote }] },
                  children: [{ uci: 'h8e8' }],
                },
                {
                  uci: 'b3e3',
                  annotations: { comments: [{ text: lineNote }] },
                },
              ],
            },
          },
        },
      ],
    });
    const root = document.createElement('div');
    await mountEmbedStudy(root, { studyId: 'phone', chapterId: CHAPTER.id }, { hideSolution });
    return root;
  }

  it('shows the complete current note outside the move scroller and follows navigation', async () => {
    const root = await mount();
    const note = root.querySelector<HTMLElement>('.embed-card-current-note');
    expect(note).not.toBeNull();
    expect(note!.closest('.embed-card-rail')).toBeNull();
    expect(note!.textContent).toBe(rootNote);
    // This move has a sideline; Next still follows the game.
    root.querySelector<HTMLButtonElement>('[aria-label="Next move"]')!.click();
    expect(note!.textContent).toBe(moveNote);
    expect(note!.hidden).toBe(false);
    root.querySelector<HTMLButtonElement>('[data-ply="2"]')!.click();
    expect(note!.hidden).toBe(true);
    expect(note!.textContent).toBe('');
    root.querySelector<HTMLButtonElement>('.review-move-list__line-move')!.click();
    expect(note!.textContent).toBe(lineNote);
    root.querySelector<HTMLButtonElement>('[data-ply="1"]')!.click();
    expect(note!.textContent).toBe(moveNote);
    // Desktop retains the original inline notes and branches.
    expect(root.querySelector('.review-move-list__note')?.textContent).toBe(moveNote);
  });

  it('keeps root and move notes out of the new pane until the solution is revealed', async () => {
    const root = await mount(true);
    const note = root.querySelector<HTMLElement>('.embed-card-current-note');
    expect(note).not.toBeNull();
    expect(note!.hidden).toBe(true);
    expect(note!.textContent).toBe('');
    root.querySelector<HTMLButtonElement>('.embed-card-solution-show')!.click();
    expect(note!.textContent).toBe(rootNote);
    // This move has a sideline; Next still follows the game.
    root.querySelector<HTMLButtonElement>('[aria-label="Next move"]')!.click();
    expect(note!.textContent).toBe(moveNote);
  });
});

describe('xiangqi study embed for a Chinese reader', () => {
  const faultedChapter = {
    id: 'Fault',
    name: 'Game 6',
    i18n: { 'zh-Hans': { name: '第六局', tags: { red: '庄子郡', event: '决赛' } } },
    variant: 'xiangqi',
    tags: { red: 'Red Player', black: 'Black Player', event: 'Final', result: '1/2-1/2' },
    root: {
      root: {
        children: [
          {
            uci: 'h3e3',
            annotations: { shapes: [{ kind: 'arrow', orig: 'h10', dest: 'g8', brush: 'green' }] },
            children: [
              {
                uci: 'b10c8',
                annotations: {
                  glyphs: [4],
                  comments: [
                    { text: 'This gives it away.', i18n: { 'zh-Hans': '这步送掉了胜势。' } },
                  ],
                },
              },
              { uci: 'h10g8' },
            ],
          },
        ],
      },
    },
  };

  async function mountFault(): Promise<HTMLElement> {
    stubFetch(200, { study: { id: 's', name: 'Final' }, chapters: [faultedChapter] });
    const root = document.createElement('div');
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'Fault' }, { startPly: 1 });
    return root;
  }

  it('shows the labels, names and notes in Chinese', async () => {
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => (key === 'mistboard.locale' ? 'zh-Hans' : null),
      setItem: () => {},
      removeItem: () => {},
    });
    const text = (await mountFault()).textContent ?? '';
    for (const zh of ['更好的走法', '庄子郡', '这步送掉了胜势。', '和棋'])
      expect(text).toContain(zh);
    for (const en of ['better was', 'Draw', 'Red Player', 'This gives it away.']) {
      expect(text).not.toContain(en);
    }
    // A name with no translation keeps its original.
    expect(text).toContain('Black Player');
  });

  it('keeps the original words for an English reader', async () => {
    const text = (await mountFault()).textContent ?? '';
    for (const en of ['better was', 'Draw', 'Red Player', 'This gives it away.']) {
      expect(text).toContain(en);
    }
  });

  it('draws the faulted move under the better move', async () => {
    const root = await mountFault();
    const arrows = [...root.querySelectorAll('.xq-arrow--draw')].map((el) =>
      el.getAttribute('class'),
    );
    expect(arrows).toHaveLength(2);
    expect(arrows[0]).toContain('xq-shape--played-blunder');
    expect(arrows[1]).toContain('xq-shape--green');
  });
});

async function mountAnnotatedDuck({ sideline = true, shapes = true } = {}) {
  const chapter = {
    id: 'DuckMarks',
    name: 'Duck alternatives',
    variant: 'duck-xiangqi',
    root: {
      root: {
        children: [
          {
            uci: 'b3e3@e6',
            ...(shapes
              ? {
                  annotations: {
                    shapes: [
                      { orig: 'h8', dest: 'h5', brush: 'blue' },
                      { orig: 'a7', brush: 'red' },
                    ],
                  },
                }
              : {}),
            children: [
              {
                uci: 'b8e8@d6',
                annotations: { glyphs: [4, 19], comments: [{ text: 'A missed duck placement.' }] },
              },
              ...(sideline
                ? [
                    {
                      uci: 'h8h5@e5',
                      annotations: { comments: [{ text: 'The engine line.' }] },
                      children: [{ uci: 'a4a5@f5', annotations: { glyphs: [17] } }],
                    },
                  ]
                : []),
            ],
          },
        ],
      },
    },
  };
  stubFetch(200, { study: { id: 's' }, chapters: [chapter] });
  const root = document.createElement('div');
  await mountEmbedStudy(root, { studyId: 's', chapterId: chapter.id }, { startPly: 1 });
  return root;
}

describe('Duck study embed annotations', () => {
  it('pins the ply N glyph on the moved piece destination, not the duck', async () => {
    const root = await mountAnnotatedDuck();
    // This move has a sideline; Next still follows the game.
    root.querySelector<HTMLButtonElement>('[aria-label="Next move"]')!.click();
    const expected = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    expected.innerHTML = xiangqiMarkerSvg(
      { square: 'e8', kind: 'glyph', text: '??', className: 'probe' },
      'red',
    );
    expect(badgeAt(root.querySelector('.embed-board'), '.xq-marker--blunder')).toEqual(
      badgeAt(expected, '.probe'),
    );
    expect(root.querySelector('.embed-board .xq-marker--glyph')).not.toBeNull();
    expect(root.querySelector('.dkx-duck-ghost-token')).toBeNull();
  });

  it('lists the first sideline under ply N with verdicts and steps both turn halves', async () => {
    const root = await mountAnnotatedDuck();
    const branch = root.querySelector<HTMLElement>('.review-move-list__branch[data-at-ply="2"]');
    const moves = [...branch!.querySelectorAll<HTMLButtonElement>('.review-move-list__line-move')];
    expect(moves.map((m) => m.textContent)).toEqual(['h8-h5@e5', 'a4-a5@f5']);
    expect(branch!.querySelector('.review-move-list__note--line')?.textContent).toBe(
      'The engine line.',
    );
    expect(branch!.querySelector('.review-move-list__line-verdict')?.textContent).toBe('∓');
    expect(
      [...root.querySelectorAll('.review-move-list__move .review-move-list__eval')].map(
        (e) => e.textContent,
      ),
    ).toEqual(['', '−+']);
    moves[0]!.click();
    expect(root.querySelector('.embed-card-status')?.textContent).toBe('1+1');
    expect(root.querySelector('[data-piece-square="h5"]')).not.toBeNull();
    expect(root.querySelector('[data-duck-square="e5"]')).not.toBeNull();
    expect(root.querySelector('[data-piece-square="e3"]')).not.toBeNull();
    expect(root.querySelector('.dkx-duck-ghost-token')).toBeNull();
    root.querySelector<HTMLButtonElement>('[aria-label="Next move"]')!.click();
    expect(root.querySelector('.embed-card-status')?.textContent).toBe('1+2');
    expect(root.querySelector('[data-piece-square="a5"]')).not.toBeNull();
    expect(root.querySelector('[data-duck-square="f5"]')).not.toBeNull();
    const prev = root.querySelector<HTMLButtonElement>('[aria-label="Previous move"]')!;
    prev.click();
    prev.click();
    expect(root.querySelector('.embed-card-status')?.textContent).toBe('1 / 2');
    expect(root.querySelector('.dkx-duck-ghost-token')).not.toBeNull();
  });

  it('previews the alternative arrow and duck before ply N without stored shapes', async () => {
    const root = await mountAnnotatedDuck({ shapes: false });
    const arrows = [...root.querySelectorAll('.xq-live-arrows .xq-arrow')];
    expect(arrows.map((a) => a.getAttribute('class'))).toEqual([
      'xq-arrow xq-arrow--played-blunder',
      'xq-arrow xq-arrow--best',
    ]);
    const arrow = root.querySelector('.xq-live-arrows .xq-arrow--best');
    expect(arrow).not.toBeNull();
    const ghost = root.querySelector('[data-ghost-duck-square="e5"]');
    expect(ghost).not.toBeNull();
    const expected = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    expected.innerHTML = duckXiangqiGhostSvg('e5', 'red', 'intersection', undefined);
    expect(ghost!.querySelector('.dkx-duck-ghost-token')?.outerHTML).toBe(
      expected.firstElementChild?.outerHTML,
    );
    expect(ghost!.querySelector('.dkx-duck-ghost-token')?.getAttribute('style')).toContain(
      'opacity:0.45',
    );
    const ring = ghost!.querySelector('.dkx-duck-ghost-ring');
    expect(ring?.classList.contains('xq-arrow--best')).toBe(true);
    expect(ring?.getAttribute('stroke-dasharray')).toBeTruthy();
    expect(root.querySelector('.dkx-duck-ghost')?.getAttribute('pointer-events')).toBe('none');
    expect(
      root.querySelector('.embed-board')!.innerHTML.indexOf('data-ghost-duck-square'),
    ).toBeLessThan(root.querySelector('.embed-board')!.innerHTML.indexOf('class="xq-live-arrows"'));
  });

  it('matches the ghost ring to the stored alternative arrow and keeps position shapes', async () => {
    const root = await mountAnnotatedDuck();
    expect(root.querySelectorAll('.xq-live-arrows .xq-shape--blue')).toHaveLength(1);
    expect(root.querySelector('.xq-live-markers .xq-shape--red')).not.toBeNull();
    expect(
      root
        .querySelector('[data-ghost-duck-square="e5"] .dkx-duck-ghost-ring')
        ?.classList.contains('xq-shape--blue'),
    ).toBe(true);
    root.querySelector<HTMLButtonElement>('[aria-label="Previous move"]')!.click();
    expect(root.querySelector('.xq-live-arrows')?.children).toHaveLength(0);
    expect(root.querySelector('.dkx-duck-ghost-token')).toBeNull();
  });

  it('draws position shapes without inventing a ghost when there is no sideline', async () => {
    const root = await mountAnnotatedDuck({ sideline: false });
    expect(root.querySelector('.xq-live-arrows .xq-shape--blue')).not.toBeNull();
    expect(root.querySelector('.dkx-duck-ghost-token')).toBeNull();
    expect(root.querySelector('.review-move-list__line-move')).toBeNull();
  });
});

describe('embedStudyRouteFromPath', () => {
  it('matches a study chapter path and nothing else', () => {
    expect(embedStudyRouteFromPath('/embed/study/abc/def')).toEqual({
      studyId: 'abc',
      chapterId: 'def',
    });
    expect(embedStudyRouteFromPath('/embed/study/abc/def/')).not.toBeNull();
    for (const bad of ['/embed/study/abc', '/embed/study', '/study/abc/def', '/embed/game/a/b']) {
      expect(embedStudyRouteFromPath(bad), bad).toBeNull();
    }
  });

  it('refuses ids that are not id-shaped', () => {
    // The route is frameable by anyone, so its inputs are hostile by default.
    expect(embedStudyRouteFromPath('/embed/study/../../etc/passwd')).toBeNull();
    expect(embedStudyRouteFromPath('/embed/study/a b/c')).toBeNull();
  });
});

describe('mountEmbedStudy', () => {
  it('renders the chapter as a board with a link back to the source', async () => {
    stubFetch(200, { study: { id: 's' }, chapters: [CHAPTER] });
    const root = document.createElement('div');
    document.body.append(root);
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'Ue0EgpS7' });

    // The shared card, the same one a game sits in: seat rows with discs in
    // the seats' inks, the board, the step controls, the score sheet, and a
    // pinned result in words rather than the tag.
    expect(root.querySelector('.embed-card')).not.toBeNull();
    expect(root.querySelector('.embed-board svg')).not.toBeNull();
    const seats = Array.from(root.querySelectorAll<HTMLElement>('.embed-card-seat'));
    expect(seats.map((s) => s.dataset.seat)).toEqual(['second', 'first']);
    expect(seats.map((s) => s.querySelector('.embed-card-seat-name')?.textContent)).toEqual([
      'Yang Guanlin',
      'Li Yiting',
    ]);
    expect(seats.map((s) => s.querySelector('.embed-seat-disc')?.className)).toEqual([
      'embed-seat-disc seat-disc seat-disc--black',
      'embed-seat-disc seat-disc seat-disc--red',
    ]);
    // A chapter has no clocks; the slots stay empty rather than reading 0:00.
    expect(seats.every((s) => s.querySelector('.embed-card-seat-clock')?.textContent === '')).toBe(
      true,
    );
    expect(root.querySelector('.embed-card-header')?.textContent).toBe('1956');
    expect(root.querySelector('.embed-card-result')?.textContent).toBe('Red wins');
    // The mainline in the shared score sheet, with the chapter's glyph as a suffix.
    const moves = Array.from(root.querySelectorAll('button.review-move-list__move'));
    expect(moves.length).toBe(2);
    expect(root.querySelector('.review-move-list__suffix')?.textContent?.trim()).toBe('?!');
    expect(root.querySelector('.embed-card-status')?.textContent).toBe('0 / 2');
    // The sideline hung off move one (the chapter's second child) is under its
    // row as a branch, every move a button. The embed used to drop it, so a
    // chapter arguing that a move was wrong showed the mark and not the
    // argument.
    const branch = root.querySelector<HTMLElement>('.review-move-list__branch');
    expect(branch?.dataset.atPly).toBe('1');
    const lineMoves = Array.from(branch?.querySelectorAll('.review-move-list__line-move') ?? []);
    expect(lineMoves.map((m) => m.textContent)).toEqual(['Hc3']);
    // Clicking into the line shows that position and marks the step; the
    // status reads as "ply before the line + steps into it".
    (lineMoves[0] as HTMLButtonElement).click();
    expect(lineMoves[0]?.classList.contains('review-move-list__line-move--current')).toBe(true);
    expect(root.querySelector('.embed-card-status')?.textContent).toBe('0+1');
    // Stepping back out of a one-move line lands on the position it left from.
    root.querySelector<HTMLButtonElement>('[aria-label="Previous move"]')?.click();
    expect(root.querySelector('.embed-card-status')?.textContent).toBe('0 / 2');
    expect(lineMoves[0]?.classList.contains('review-move-list__line-move--current')).toBe(false);
    const credit = root.querySelector<HTMLAnchorElement>('.embed-credit');
    expect(credit?.getAttribute('href')).toBe('/study/s/Ue0EgpS7');
    // It opens out of the frame it is living in.
    expect(credit?.getAttribute('target')).toBe('_blank');
    expect(credit?.getAttribute('rel')).toBe('noopener');
    root.remove();
  });

  it("shows a chess chapter's sideline, verdicts and comments, not the mainline alone", async () => {
    // Shaped like the club-move study: rooted after 1.e4 e5 2.f4 d6, the
    // mainline is the club's 3.Nf3?! played out to a verdict, the sideline the
    // engine's 3.d3! with its own verdict and comment. The embed on the post
    // showed the ?! and nothing else.
    const chess = {
      id: 'DIavcvsA',
      name: '1.e4 e5 2.f4 d6: 3.Nf3?!',
      variant: 'chess',
      orientation: 'white',
      tags: { red: 'White', black: 'Black', event: 'Lichess database' },
      root: {
        rootFen: 'rnbqkbnr/ppp2ppp/3p4/4p3/4PP2/8/PPPP2PP/RNBQKBNR w KQkq - 0 3',
        root: {
          annotations: { comments: [{ text: '1.e4 e5 2.f4 d6.' }] },
          children: [
            {
              uci: 'g1f3',
              annotations: { glyphs: [6], comments: [{ text: 'The club move: 85% of games.' }] },
              children: [
                { uci: 'e5f4', children: [{ uci: 'd2d4', annotations: { glyphs: [15] } }] },
              ],
            },
            {
              uci: 'd2d3',
              annotations: { glyphs: [1], comments: [{ text: 'd3: +0.25 at 20M nodes.' }] },
              children: [{ uci: 'g8f6', annotations: { glyphs: [10] } }],
            },
          ],
        },
      },
    };
    stubFetch(200, { study: { id: 's' }, chapters: [chess] });
    const root = document.createElement('div');
    document.body.append(root);
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'DIavcvsA' });
    const moves = Array.from(root.querySelectorAll('button.review-move-list__move'));
    expect(
      moves.map((m) =>
        `${m.querySelector('.review-move-list__san')?.textContent ?? ''}${m.querySelector('.review-move-list__suffix')?.textContent ?? ''}`.trim(),
      ),
    ).toEqual(['Nf3 ?!', 'exf4', 'd4']);
    // The played move's comment, then the sideline as SAN with its verdict and
    // its own comment.
    const branch = root.querySelector<HTMLElement>('.review-move-list__branch');
    expect(branch?.dataset.atPly).toBe('1');
    expect(branch?.querySelector('.review-move-list__note')?.textContent).toBe(
      'The club move: 85% of games.',
    );
    const line = Array.from(branch?.querySelectorAll('.review-move-list__line-move') ?? []);
    expect(line.map((m) => m.textContent)).toEqual(['d3', 'Nf6']);
    // Numbered like the game: the line replaces White's third move.
    expect(
      Array.from(branch?.querySelectorAll('.review-move-list__line-number') ?? []).map(
        (n) => n.textContent,
      ),
    ).toEqual(['3.']);
    expect(branch?.querySelector('.review-move-list__line-verdict')?.textContent).toBe('=');
    // The mainline plays the club move out to a verdict too (NAG 15 on 4.d4):
    // it sits in the last move's eval slot, where the study's tree view puts it.
    expect(
      Array.from(
        root.querySelectorAll('button.review-move-list__move .review-move-list__eval'),
      ).map((e) => e.textContent),
    ).toEqual(['', '', '⩱']);
    expect(branch?.querySelector('.review-move-list__note--line')?.textContent).toBe(
      'd3: +0.25 at 20M nodes.',
    );
    // Stepping into the line and along it, then out of the front of it.
    (line[1] as HTMLButtonElement).click();
    expect(root.querySelector('.embed-card-status')?.textContent).toBe('0+2');
    root.querySelector<HTMLButtonElement>('[aria-label="Previous move"]')?.click();
    expect(root.querySelector('.embed-card-status')?.textContent).toBe('0+1');
    root.querySelector<HTMLButtonElement>('[aria-label="Previous move"]')?.click();
    expect(root.querySelector('.embed-card-status')?.textContent).toBe('0 / 3');
    root.remove();
  });

  it('reads a composition result off its final position when the chapter has no result tag', async () => {
    // Helpmate 1 of the helpmates study: Black first, Red's second move mates.
    const line = ['d8e8', 'g7f7', 'd4d8', 'f7e7'];
    let node: { uci?: string; children: unknown[] } = { children: [] };
    const top = node;
    for (const uci of line) {
      const next = { uci, children: [] };
      node.children.push(next);
      node = next;
    }
    const composition = {
      id: 'hm1',
      name: 'A general and one soldier',
      variant: 'xiangqi',
      orientation: 'red',
      root: { version: 1, rootFen: '9/4a4/3k1a2b/6P2/9/4p3c/3r5/9/4K4/9 b - - 0 1', root: top },
    };
    stubFetch(200, { study: { id: 's' }, chapters: [composition] });
    const root = document.createElement('div');
    document.body.append(root);
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'hm1' });
    expect(root.querySelector('.embed-card-result')?.textContent).toBe('Red wins');
    root.remove();
  });

  it('leaves the result empty when an untagged line stops short of an ending', async () => {
    const top = { children: [{ uci: 'h3e3', children: [] }] };
    const opening = {
      id: 'o1',
      name: 'Central cannon',
      variant: 'xiangqi',
      orientation: 'red',
      root: { version: 1, root: top },
    };
    stubFetch(200, { study: { id: 's' }, chapters: [opening] });
    const root = document.createElement('div');
    document.body.append(root);
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'o1' });
    expect(root.querySelector('.embed-card-result')?.textContent ?? '').toBe('');
    root.remove();
  });

  for (const result of ['1-0', undefined]) {
    it(`draws a duck chapter with the DUCK board with result ${result ?? 'untagged'}`, async () => {
      // The xiangqi board cannot render the duck: it lives in the seventh FEN
      // field and has no piece to stand for it. Before the dispatch, a duck
      // chapter came out as a xiangqi position with the duck simply absent.
      const duckChapter = {
        id: 'Duck1234',
        name: 'Game 6',
        orientation: 'red',
        variant: 'duck-xiangqi',
        tags: { red: 'Fairy-Stockfish', black: 'Fairy-Stockfish', event: 'self-play', result },
        root: { root: { children: [{ uci: 'b3b5@d9', children: [{ uci: 'b8b6@a8' }] }] } },
      };
      stubFetch(200, { study: { id: 's' }, chapters: [duckChapter] });
      const root = document.createElement('div');
      document.body.append(root);

      await mountEmbedStudy(root, { studyId: 's', chapterId: 'Duck1234' });

      // Asserted on a marker the DUCK renderer emits and the xiangqi board never
      // does. Not on the duck piece itself: the card opens at ply 0, and the duck
      // is not on the board until the second half of Red's first turn, so a duck
      // token would be a false negative here.
      expect(root.innerHTML).toContain('dkx-');

      // And writes the turn in the grammar every other duck surface uses. The
      // replay module had its own spelling, `b3-b5, duck d9`, which is wider than
      // a cell in the sheet beside the board: every duck turn in an embedded
      // study rendered as `b3-b5, d…`.
      const moves = Array.from(root.querySelectorAll('.review-move-list__move')).map((el) =>
        el.textContent?.trim(),
      );
      expect(moves).toEqual(['b3-b5@d9', 'b8-b6@a8']);
      root.remove();
    });
  }

  it("lists a duck chapter's glyphs and comments under their moves", async () => {
    // The duck board's move list carried labels only, so an annotated duck
    // study embedded in an article showed none of its marks.
    const duckChapter = {
      id: 'DuckAnn1',
      name: 'Annotated',
      orientation: 'red',
      variant: 'duck-xiangqi',
      tags: { red: 'Red seat', black: 'Black seat' },
      root: {
        root: {
          children: [
            {
              uci: 'b3b5@d9',
              children: [
                {
                  uci: 'b8b6@a8',
                  annotations: { glyphs: [6], comments: [{ text: 'The engine preferred h8h4.' }] },
                },
              ],
            },
          ],
        },
      },
    };
    stubFetch(200, { study: { id: 's' }, chapters: [duckChapter] });
    const root = document.createElement('div');
    document.body.append(root);

    await mountEmbedStudy(root, { studyId: 's', chapterId: 'DuckAnn1' });

    const suffixes = Array.from(root.querySelectorAll('.review-move-list__suffix')).map((el) =>
      el.textContent?.trim(),
    );
    expect(suffixes).toEqual(['?!']);
    expect(root.querySelector('.review-move-list__note')?.textContent).toBe(
      'The engine preferred h8h4.',
    );
    root.remove();
  });

  it('renders an untagged atomic chapter without inferring its result with standard rules', async () => {
    const chapter = {
      id: 'Atomic12',
      name: 'Atomic opening',
      variant: 'atomic-xiangqi',
      root: { root: chainTree(['g1e3', 'b10c8', 'h3h5', 'c7c6', 'b3b7']) },
    };
    stubFetch(200, { study: { id: 's' }, chapters: [chapter] });
    const root = document.createElement('div');
    document.body.append(root);
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'Atomic12' });
    expect(root.querySelector('.embed-board svg')).not.toBeNull();
    expect(root.querySelectorAll('.review-move-list__move')).toHaveLength(5);
    expect(root.querySelector('.embed-card-result')?.textContent ?? '').toBe('');
    root.remove();
  });

  it('draws a jungle chapter on the JUNGLE board, not the xiangqi one', async () => {
    // The first jungle study embed (2026-09-21) fell through to the xiangqi
    // branch: a 7x9 game drawn on a 9x10 xiangqi start position with the jungle
    // move squares ringed on it. A jungle chapter's root is a jungle FEN and its
    // tokens are kernel coordinates; the xiangqi conversion cannot read either.
    const jungleChapter = {
      id: 'Jngl1234',
      name: 'Game 67',
      orientation: 'red',
      variant: 'jungle',
      tags: { red: 'MistyJungle', black: 'KataGo-AnimalChess', event: 'match', result: '0-1' },
      root: {
        rootFen: 't5l/1c3d1/e1w1p1r/7/7/7/R1P1W1E/1D3C1/L5T r 0 1',
        root: {
          children: [{ uci: 'a1b1', children: [{ uci: 'a9b9', children: [{ uci: 'b1c1' }] }] }],
        },
      },
    };
    stubFetch(200, { study: { id: 's' }, chapters: [jungleChapter] });
    const root = document.createElement('div');
    document.body.append(root);

    await mountEmbedStudy(root, { studyId: 's', chapterId: 'Jngl1234' });

    // The jungle renderer names its squares in jungle coordinates; a xiangqi
    // board has no g9 and no a1-based 7x9 grid.
    expect(root.innerHTML).toContain('data-piece-square="g9"');
    expect(root.innerHTML).not.toContain('data-piece-square="i10"');
    const moves = Array.from(root.querySelectorAll('.review-move-list__move')).map((el) =>
      el.textContent?.trim(),
    );
    expect(moves).toEqual(['a1-b1', 'a9-b9', 'b1-c1']);
    root.remove();
  });

  it('draws a jungle chapter stored without its start position from the standard setup', async () => {
    const chapter = {
      id: 'JnglBare',
      name: 'From move one',
      orientation: 'red',
      variant: 'jungle',
      root: { root: chainTree(['a1b1', 'a9b9']) },
    };
    stubFetch(200, { study: { id: 's' }, chapters: [chapter] });
    const root = document.createElement('div');
    document.body.append(root);
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'JnglBare' });

    expect(root.textContent).not.toContain('no position to show');
    expect(root.innerHTML).toContain('data-piece-square="g9"');
    expect(root.querySelector('.embed-card-status')?.textContent).toBe('0 / 2');
    root.remove();
  });

  it("shows a jungle chapter's comments, glyph and KataGo sideline, and opens on the turning ply", async () => {
    // Shaped like the KataGo post's study: the played move carries a ?? and the
    // story's comment; KataGo's alternative hangs off the same position as the
    // second child, with its own comment. The jungle embed drew the mainline
    // alone, so the post's readers never saw the argument (Brian, 2026-10-02).
    const jungleChapter = {
      id: 'Jngl5678',
      name: 'Game 67, read by KataGo',
      orientation: 'black',
      variant: 'jungle',
      tags: { red: 'MistyJungle', black: 'KataGo-AnimalChess', event: 'match', result: '0-1' },
      root: {
        rootFen: 't5l/1c3d1/e1w1p1r/7/7/7/R1P1W1E/1D3C1/L5T r 0 1',
        root: {
          children: [
            {
              uci: 'a1b1',
              children: [
                {
                  uci: 'a9b9',
                  annotations: {
                    shapes: [{ kind: 'arrow', brush: 'green', orig: 'b1', dest: 'c1' }],
                  },
                  children: [
                    {
                      uci: 'g1g2',
                      annotations: {
                        glyphs: [4, 19],
                        comments: [{ text: '?? The turning point, by KataGo.' }],
                      },
                      children: [{ uci: 'g9g8' }],
                    },
                    {
                      uci: 'b1c1',
                      annotations: { comments: [{ text: "KataGo's line." }] },
                      children: [{ uci: 'b9c9', annotations: { glyphs: [17] } }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      },
    };
    stubFetch(200, { study: { id: 's' }, chapters: [jungleChapter] });
    const root = document.createElement('div');
    document.body.append(root);
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'Jngl5678' }, { startPly: 3 });

    // Opens on the turning ply, the move marked and its comment under it, and
    // the glyph pinned on the board where the move landed, as the review board
    // pins it.
    expect(root.querySelector('.embed-card-status')?.textContent).toBe('3 / 4');
    const badge = root.querySelector('.jungle-replay-board .xq-marker--blunder');
    expect(badge?.textContent).toContain('??');
    expect(root.querySelector('.jungle-replay-board')?.innerHTML).toContain('g2');
    const moves = Array.from(root.querySelectorAll('button.review-move-list__move'));
    expect(
      moves.map((m) =>
        `${m.querySelector('.review-move-list__san')?.textContent ?? ''}${m.querySelector('.review-move-list__suffix')?.textContent ?? ''}`.trim(),
      ),
    ).toEqual(['a1-b1', 'a9-b9', 'g1-g2 ??', 'g9-g8']);
    const branch = root.querySelector<HTMLElement>('.review-move-list__branch');
    expect(branch?.dataset.atPly).toBe('3');
    expect(branch?.querySelector('.review-move-list__note')?.textContent).toBe(
      '?? The turning point, by KataGo.',
    );
    expect(branch?.querySelector('.review-move-list__note--line')?.textContent).toBe(
      "KataGo's line.",
    );
    // The position verdict after the played move, and the line's closing verdict.
    expect(
      Array.from(
        root.querySelectorAll('button.review-move-list__move .review-move-list__eval'),
      ).map((e) => e.textContent),
    ).toEqual(['', '', '−+', '']);
    expect(branch?.querySelector('.review-move-list__line-verdict')?.textContent).toBe('∓');
    // KataGo's line beside the played move, steppable on the board and back.
    const line = Array.from(branch?.querySelectorAll('.review-move-list__line-move') ?? []);
    expect(line.map((m) => m.textContent)).toEqual(['b1-c1', 'b9-c9']);
    (line[1] as HTMLButtonElement).click();
    expect(root.querySelector('.embed-card-status')?.textContent).toBe('2+2');
    expect(root.innerHTML).toContain('data-piece-square="c9"');
    root.querySelector<HTMLButtonElement>('[aria-label="Previous move"]')?.click();
    root.querySelector<HTMLButtonElement>('[aria-label="Previous move"]')?.click();
    expect(root.querySelector('.embed-card-status')?.textContent).toBe('2 / 4');
    // The chapter's arrow on the position the line leaves from, in the review's
    // brush class; none on the next position, which has no shapes.
    expect(root.querySelector('.jungle-board-arrows .xq-shape--green')).not.toBeNull();
    expect(root.querySelector('.jungle-replay-board .xq-marker--blunder')).toBeNull();
    // The chapter's orientation: KataGo (black) at the bottom.
    const seats = Array.from(root.querySelectorAll('.embed-card-seat'));
    expect(seats.at(-1)?.querySelector('.embed-card-seat-name')?.textContent).toBe(
      'KataGo-AnimalChess',
    );
    root.remove();
  });

  it('draws a fortress chapter on the FORTRESS board with both hands, drops included', async () => {
    // Prod study NUVBVjFf, chapter qh5eSTC9, as stored: no rootFen (the
    // standard start), no tags, FSF UCI with the treasure dropped as `Q@`.
    const fortressChapter = {
      id: 'qh5eSTC9',
      name: 'Game 1: Black mates on move 43',
      orientation: 'red',
      variant: 'fortress-xiangqi',
      tags: {},
      root: { root: chainTree(FORTRESS_GAME_1) },
    };
    stubFetch(200, { study: { id: 's' }, chapters: [fortressChapter] });
    const root = document.createElement('div');
    document.body.append(root);

    await mountEmbedStudy(root, { studyId: 's', chapterId: 'qh5eSTC9' }, { startPly: 999 });

    // The fortress renderer's board, 7x8: a g8 square exists, no xiangqi i10.
    const board = root.querySelector('.embed-board');
    expect(board?.querySelector('svg.fxq-board')).not.toBeNull();
    expect(board?.innerHTML).not.toContain('data-piece-square="i10"');
    // Both hands, every droppable role a slot.
    const hands = Array.from(root.querySelectorAll<HTMLElement>('.fxq-embed-hand'));
    expect(hands.map((h) => h.dataset.owner)).toEqual(['black', 'red']);
    expect(hands[0]?.querySelectorAll('.drop-mini-reserve-piece')).toHaveLength(7);
    const moves = Array.from(root.querySelectorAll('.review-move-list__move')).map((el) =>
      el.textContent?.trim(),
    );
    expect(moves).toHaveLength(86);
    expect(moves[0]).toBe('d1-b3');
    expect(moves[27]).toBe('N@f4');
    // The treasure's drop letter, the one spelling the article's tokens differ on.
    expect(moves[44]).toBe('T@d1');
    // No result tag: the mate is read off the final position.
    expect(root.querySelector('.embed-card-status')?.textContent).toBe('86 / 86');
    expect(root.querySelector('.embed-card-result')?.textContent).toBe('Black wins');
    const seats = Array.from(root.querySelectorAll<HTMLElement>('.embed-card-seat'));
    expect(seats.map((s) => s.querySelector('.embed-card-seat-name')?.textContent)).toEqual([
      'Black',
      'Red',
    ]);
    root.remove();
  });

  it('stops a fortress line at the first token the kernel refuses', async () => {
    const tokens = [...FORTRESS_GAME_1.slice(0, 4), 'a1a8', ...FORTRESS_GAME_1.slice(4, 8)];
    stubFetch(200, {
      study: { id: 's' },
      chapters: [
        {
          id: 'FxqBad01',
          name: 'broken',
          variant: 'fortress-xiangqi',
          tags: { result: '1-0' },
          root: { root: chainTree(tokens) },
        },
      ],
    });
    const root = document.createElement('div');
    document.body.append(root);
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'FxqBad01' }, { startPly: 999 });
    expect(root.querySelectorAll('.review-move-list__move')).toHaveLength(4);
    expect(root.querySelector('.embed-card-status')?.textContent).toBe('4 / 4');
    // A tag, when the chapter has one, is the result.
    expect(root.querySelector('.embed-card-result')?.textContent).toBe('Red wins');
    root.remove();
  });

  it('draws a crazyhouse chapter on the xiangqi board with both pockets, drops included', async () => {
    // As the analysis board stores one: no rootFen (the standard start, the
    // advisors and elephants in hand), FSF UCI with drops as `N@e5`.
    const tokens = ['h3h10', 'i10h10', 'N@e5', 'A@e9', 'e5f7', 'B@c8'];
    stubFetch(200, {
      study: { id: 's' },
      chapters: [
        {
          id: 'Chx00001',
          name: 'A drop line',
          orientation: 'red',
          variant: 'crazyhouse-xiangqi',
          tags: {},
          root: { root: chainTree(tokens) },
        },
      ],
    });
    const root = document.createElement('div');
    document.body.append(root);
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'Chx00001' });

    // Both hands as the game room's pockets, top is the far side's.
    const hands = Array.from(root.querySelectorAll<HTMLElement>('.chx-embed-hand'));
    expect(hands.map((h) => h.dataset.owner)).toEqual(['black', 'red']);
    expect(hands.every((h) => h.classList.contains('drop-pocket'))).toBe(true);
    const held = (hand: HTMLElement | undefined) =>
      Array.from(hand?.querySelectorAll<HTMLElement>('.drop-mini-reserve-piece') ?? [])
        .filter((tile) => !tile.classList.contains('is-empty'))
        .map(
          (tile) =>
            `${tile.dataset.role}${tile.querySelector('.captures-count-badge')?.textContent ?? ''}`,
        );
    // The start: every role a slot, two advisors and two elephants held a side.
    expect(hands[0]?.querySelectorAll('.drop-mini-reserve-piece')).toHaveLength(6);
    expect(held(hands[1])).toEqual(['elephant2', 'advisor2']);
    expect(root.querySelector('.embed-board svg')).not.toBeNull();
    expect(root.querySelector('.embed-board')?.innerHTML).not.toContain('data-piece-square="e5"');

    const moves = Array.from(root.querySelectorAll('.review-move-list__move')).map((el) =>
      el.textContent?.trim(),
    );
    expect(moves).toEqual(['h3-h10', 'i10-h10', 'N@e5', 'A@e9', 'e5-f7', 'E@c8']);

    // Step to the drop: the horse leaves red's hand and stands on e5.
    const next = root.querySelector<HTMLButtonElement>('[aria-label="Next move"]');
    next?.click();
    next?.click();
    expect(held(hands[1])).toEqual(['horse', 'elephant2', 'advisor2']);
    expect(held(hands[0])).toEqual(['cannon', 'elephant2', 'advisor2']);
    next?.click();
    expect(root.querySelector('.embed-card-status')?.textContent).toBe('3 / 6');
    expect(root.querySelector('.embed-board')?.innerHTML).toContain('data-piece-square="e5"');
    expect(held(hands[1])).toEqual(['elephant2', 'advisor2']);
    // No result tag and the line stops mid-game: no result.
    expect(root.querySelector('.embed-card-result')?.textContent).toBe('');
    root.remove();
  });

  it("lists a crazyhouse chapter's glyphs and comments under their moves", async () => {
    // The crazyhouse board's move list carried labels only, so the rules
    // page's annotated study showed none of its marks.
    stubFetch(200, {
      study: { id: 's' },
      chapters: [
        {
          id: 'ChxAnn01',
          name: 'Annotated',
          orientation: 'red',
          variant: 'crazyhouse-xiangqi',
          tags: {},
          root: {
            root: {
              children: [
                {
                  uci: 'h3h10',
                  children: [
                    {
                      uci: 'i10h10',
                      children: [
                        {
                          uci: 'N@e5',
                          annotations: {
                            glyphs: [2],
                            comments: [{ text: 'The engine would drop an elephant.' }],
                          },
                          children: [],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          },
        },
      ],
    });
    const root = document.createElement('div');
    document.body.append(root);
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'ChxAnn01' });

    const suffixes = Array.from(root.querySelectorAll('.review-move-list__suffix')).map((el) =>
      el.textContent?.trim(),
    );
    expect(suffixes).toEqual(['?']);
    expect(root.querySelector('.review-move-list__note')?.textContent).toBe(
      'The engine would drop an elephant.',
    );
    root.remove();
  });

  it.each([
    { kind: 'board move', ply: 1, glyph: 6, square: 'h10', text: '?!', tone: 'inaccuracy' },
    { kind: 'drop', ply: 3, glyph: 2, square: 'e5', text: '?', tone: 'mistake' },
  ] as const)(
    'pins a crazyhouse $kind grade to its destination point',
    async ({ ply, glyph, square, text, tone }) => {
      stubFetch(200, {
        study: { id: 's' },
        chapters: [
          {
            id: 'ChxGrade',
            variant: 'crazyhouse-xiangqi',
            root: {
              root: {
                children: [
                  {
                    uci: 'h3h10',
                    annotations: { glyphs: ply === 1 ? [glyph] : [] },
                    children: [
                      {
                        uci: 'i10h10',
                        children: [
                          { uci: 'N@e5', annotations: { glyphs: ply === 3 ? [glyph] : [] } },
                        ],
                      },
                    ],
                  },
                ],
              },
            },
          },
        ],
      });
      const root = document.createElement('div');
      document.body.append(root);
      await mountEmbedStudy(root, { studyId: 's', chapterId: 'ChxGrade' }, { startPly: ply });

      const board = () => root.querySelector('.chx-embed-board-svg');
      const selector = `.xq-marker--${tone}`;
      const expected = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      expected.innerHTML = xiangqiMarkerSvg(
        { square, kind: 'glyph', text, className: `xq-marker--${tone}` },
        'red',
      );
      const assertGrade = () => {
        expect(root.querySelector('.embed-card-status')?.textContent).toBe(`${ply} / 3`);
        expect(board()?.querySelectorAll('.xq-marker--glyph')).toHaveLength(1);
        expect(badgeAt(board(), selector)).toEqual(badgeAt(expected, selector));
        expect(root.querySelector('.review-move-list__suffix')?.textContent?.trim()).toBe(text);
      };
      assertGrade();

      // Backward navigation clears the badge on an ungraded position; stepping
      // forward restores the same grade at the same point, including a drop.
      const previous = root.querySelector<HTMLButtonElement>('[aria-label="Previous move"]')!;
      previous.click();
      expect(board()?.querySelector('.xq-marker')).toBeNull();
      root.querySelector<HTMLButtonElement>('[aria-label="Next move"]')!.click();
      assertGrade();
      for (let step = 0; step < ply; step++) previous.click();
      expect(root.querySelector('.embed-card-status')?.textContent).toBe('0 / 3');
      expect(board()?.querySelector('.xq-marker')).toBeNull();
      root.remove();
    },
  );

  it('shows the stored better line of a crazyhouse chapter, its arrow, and + on checks', async () => {
    // Red holds a horse after the trade; the better drop lands on f8 with check.
    const chapter = {
      id: 'ChxLine1',
      name: 'Annotated',
      orientation: 'red',
      variant: 'crazyhouse-xiangqi',
      tags: {},
      root: {
        root: {
          children: [
            {
              uci: 'h3h10',
              children: [
                {
                  uci: 'i10h10',
                  annotations: {
                    shapes: [{ kind: 'arrow', brush: 'green', orig: 'b1', dest: 'c3' }],
                  },
                  children: [
                    { uci: 'N@e5', annotations: { glyphs: [2] } },
                    { uci: 'N@f8', children: [{ uci: 'e10e9', annotations: { glyphs: [18] } }] },
                  ],
                },
              ],
            },
          ],
        },
      },
    };
    stubFetch(200, { study: { id: 's' }, chapters: [chapter] });
    const root = document.createElement('div');
    document.body.append(root);
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'ChxLine1' }, { startPly: 2 });

    const board = root.querySelector<HTMLElement>('.chx-embed-board-svg')!;
    expect(board.querySelectorAll('.xq-shape--green')).toHaveLength(1);
    const branch = root.querySelector<HTMLElement>('.review-move-list__branch')!;
    expect(branch.dataset.atPly).toBe('3');
    expect(branch.textContent).toContain('N@f8+');
    expect(branch.textContent).toContain('e10-e9');

    // A click on the line's move puts it on the board; Next then walks the line.
    const first = [...branch.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('N@f8+'),
    )!;
    first.click();
    expect(board.querySelector('[data-piece-square="f8"]')).not.toBeNull();
    expect(board.querySelector('.xq-shape--green')).toBeNull();
    root.querySelector<HTMLButtonElement>('[aria-label="Next move"]')!.click();
    expect(board.querySelector('[data-piece-square="e9"]')).not.toBeNull();
    root.remove();
  });

  it('stops a crazyhouse line at the first token the kernel refuses', async () => {
    // A horse dropped while none is held, then legal moves after it.
    const tokens = ['h3h10', 'i10h10', 'R@e5', 'h10h1'];
    stubFetch(200, {
      study: { id: 's' },
      chapters: [
        {
          id: 'ChxBad01',
          name: 'broken',
          variant: 'crazyhouse-xiangqi',
          tags: { result: '0-1' },
          root: { root: chainTree(tokens) },
        },
      ],
    });
    const root = document.createElement('div');
    document.body.append(root);
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'ChxBad01' }, { startPly: 999 });
    expect(root.querySelectorAll('.review-move-list__move')).toHaveLength(2);
    expect(root.querySelector('.embed-card-status')?.textContent).toBe('2 / 2');
    expect(root.querySelector('.embed-card-result')?.textContent).toBe('Black wins');
    root.remove();
  });

  it('draws a jieqi chapter from its dealt root, dark pieces dark until they move', async () => {
    // Prod study wd6c7qvG, chapter AMY9DrPj, as stored: the deal rides in the
    // root's sixth FEN field, no tags.
    const jieqiChapter = {
      id: 'AMY9DrPj',
      name: 'Game 18: Black mates on move 20',
      orientation: 'red',
      variant: 'jieqi',
      tags: {},
      root: { rootFen: JIEQI_GAME_18_ROOT, root: chainTree(JIEQI_GAME_18) },
    };
    stubFetch(200, { study: { id: 's' }, chapters: [jieqiChapter] });
    const root = document.createElement('div');
    document.body.append(root);

    await mountEmbedStudy(root, { studyId: 's', chapterId: 'AMY9DrPj' });

    const board = root.querySelector('.embed-board');
    expect(board?.querySelector('svg.jieqi-board')).not.toBeNull();
    const hidden = () => board?.querySelectorAll('[aria-label$="hidden piece"]').length ?? 0;
    // The start: every piece but the generals face down.
    expect(hidden()).toBe(30);
    root.querySelector<HTMLButtonElement>('[aria-label="Next move"]')?.click();
    // i4i5 moved a dark piece: after the flip removes its temporary back,
    // it shows what the deal made it (happy-dom 21 now runs WAAPI animations).
    await vi.waitFor(() => expect(hidden()).toBe(29));
    expect(board?.querySelector('[data-piece-square="i5"]')?.innerHTML).not.toContain(
      'hidden piece',
    );
    const moves = Array.from(root.querySelectorAll('.review-move-list__move')).map((el) =>
      el.textContent?.trim(),
    );
    expect(moves).toHaveLength(40);
    expect(moves[11]).toBe('c10-e8');
    const toEnd = [...root.querySelectorAll<HTMLButtonElement>('.embed-card-menu-item')].find(
      (item) => item.textContent === 'Jump to the end',
    );
    toEnd?.click();
    expect(root.querySelector('.embed-card-status')?.textContent).toBe('40 / 40');
    expect(root.querySelector('.embed-card-result')?.textContent).toBe('Black wins');
    root.remove();
  });

  it.each([
    {
      variant: 'jungle',
      move: 'a1b1',
      family: 'jungle',
      first: 'red',
      rootFen: 't5l/1c3d1/e1w1p1r/7/7/7/R1P1W1E/1D3C1/L5T r 0 1',
    },
    { variant: 'chess', move: 'e2e4', family: 'chess', first: 'white', rootFen: undefined },
  ])(
    'gives an embedded $variant score chart its own seat family',
    async ({ variant, move, family, first, rootFen }) => {
      stubFetch(200, {
        study: { id: 's' },
        chapters: [
          {
            id: 'chapter1',
            name: 'Seat inks',
            variant,
            root: { rootFen, root: { children: [{ uci: move, children: [] }] } },
            scoreSeries: {
              side: 'red',
              series: [{ name: 'Engine', color: 'a', values: [0.7, 0.3] }],
            },
          },
        ],
      });
      const root = document.createElement('div');
      document.body.append(root);
      await mountEmbedStudy(root, { studyId: 's', chapterId: 'chapter1' });
      const chart = root.querySelector<HTMLElement>('.embed-score-chart');
      expect(chart?.dataset.seatInkFamily).toBe(family);
      expect(chart?.querySelector(`.advantage-chart__area--${first}`)).not.toBeNull();
      expect(chart?.querySelector('.advantage-chart__area--black')).not.toBeNull();
      root.remove();
    },
  );

  it('draws the regenerated Duck Xiangqi rules-game chart across all 120 complete turns', async () => {
    const plan = JSON.parse(
      readFileSync(
        resolve(
          dirname(fileURLToPath(import.meta.url)),
          '../../../../scripts/variant-lab/rules-page-games/plans/duck-xiangqi.plan.json',
        ),
        'utf8',
      ),
    );
    const { tree, ...chapter } = plan.create.chapter;
    stubFetch(200, {
      study: { id: 'Hkwqd2kn' },
      chapters: [{ ...chapter, id: 'ZlZFbv0q', root: tree }],
    });
    const root = document.createElement('div');
    document.body.append(root);
    try {
      await mountEmbedStudy(root, { studyId: 'Hkwqd2kn', chapterId: 'ZlZFbv0q' });
      const chart = root.querySelector<HTMLElement>('.embed-score-chart');
      expect(chart).not.toBeNull();
      expect(chart?.querySelector('polyline')?.getAttribute('points')?.split(' ')).toHaveLength(
        121,
      );
      expect(chart?.textContent).toContain('Fairy-StockfishWin chance for Red');
      expect(chart?.dataset.ply).toBe('0');

      root.querySelector<HTMLButtonElement>('[aria-label="Next move"]')?.click();
      expect(chart?.dataset.ply).toBe('1');
      expect(root.querySelector('[data-duck-square="d9"]')).not.toBeNull();

      const plot = chart!.querySelector<HTMLElement>('.embed-score-chart__plot')!;
      plot.getBoundingClientRect = () =>
        ({ left: 0, top: 0, width: 400, height: 60, right: 400, bottom: 60 }) as DOMRect;
      plot.dispatchEvent(new MouseEvent('click', { clientX: 400, bubbles: true }));
      expect(chart?.dataset.ply).toBe('120');
      expect(root.querySelector('.embed-card-status')?.textContent).toBe('120 / 120');
      expect(root.querySelector('.embed-card-result')?.textContent).toBe('Black wins');
    } finally {
      root.remove();
    }
  });

  it("draws a jieqi chapter's score series under the board, its cursor on the board's ply", async () => {
    // 40 plies, so 41 positions: index 0 the deal, index n after ply n.
    const ab = Array.from({ length: 41 }, (_, i) => 0.5 - i * 0.01);
    const jqe = Array.from({ length: 41 }, (_, i) => 0.5 - i * 0.005);
    const jieqiChapter = {
      id: 'AMY9DrPj',
      name: 'Game 18',
      orientation: 'red',
      variant: 'jieqi',
      tags: { red: 'AB-JChess', black: 'jqe' },
      root: { rootFen: JIEQI_GAME_18_ROOT, root: chainTree(JIEQI_GAME_18) },
      scoreSeries: {
        side: 'red',
        series: [
          { name: 'AB-JChess', color: 'a', values: ab },
          { name: 'jqe', color: 'b', values: jqe },
        ],
      },
    };
    stubFetch(200, { study: { id: 's' }, chapters: [jieqiChapter] });
    const root = document.createElement('div');
    document.body.append(root);

    await mountEmbedStudy(root, { studyId: 's', chapterId: 'AMY9DrPj' });

    const chart = root.querySelector<HTMLElement>('.embed-score-chart');
    expect(chart).not.toBeNull();
    // In the board column, under the bottom seat row, above the step controls.
    expect(chart?.parentElement?.classList.contains('embed-card-board')).toBe(true);
    expect(chart?.previousElementSibling?.classList.contains('embed-card-seat')).toBe(true);
    expect(chart?.nextElementSibling?.classList.contains('embed-card-controls')).toBe(true);
    const lines = [...(chart?.querySelectorAll('polyline.embed-score-chart__line') ?? [])];
    expect(lines.map((l) => l.getAttribute('data-series'))).toEqual(['AB-JChess', 'jqe']);
    expect(lines[0]?.getAttribute('stroke')).toBe('var(--eval-compare-a, #1f7a8c)');
    expect(lines[1]?.getAttribute('stroke')).toBe('var(--eval-compare-b, #d9822b)');
    expect(lines[0]?.getAttribute('points')?.split(' ')).toHaveLength(41);
    expect(chart?.querySelector('.embed-score-chart__legend')?.textContent).toBe(
      'AB-JChessjqeWin chance for Red',
    );
    const ply = () => chart?.dataset.ply;
    const cursorX = () => chart?.querySelector('.embed-score-chart__cursor')?.getAttribute('x1');
    expect(ply()).toBe('0');
    const startX = cursorX();

    // The step button, the arrow keys and the move list all move the cursor.
    root.querySelector<HTMLButtonElement>('[aria-label="Next move"]')?.click();
    expect(ply()).toBe('1');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    expect(ply()).toBe('2');
    expect(cursorX()).not.toBe(startX);
    root.querySelectorAll<HTMLButtonElement>('button.review-move-list__move')[11]?.click();
    expect(ply()).toBe('12');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'End' }));
    expect(ply()).toBe('40');

    // A click on the graph jumps the board to the ply under it.
    const plot = chart!.querySelector<HTMLElement>('.embed-score-chart__plot')!;
    plot.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 400, height: 60, right: 400, bottom: 60 }) as DOMRect;
    plot.dispatchEvent(new MouseEvent('click', { clientX: 100, bubbles: true }));
    expect(root.querySelector('.embed-card-status')?.textContent).toBe('10 / 40');
    expect(ply()).toBe('10');
    // Hovering reads both series at that ply; leaving puts the cursor back.
    plot.dispatchEvent(new MouseEvent('pointermove', { clientX: 200, bubbles: true }));
    // The readout names what the numbers are, then one row per engine, each
    // name in its line's ink.
    const tip = chart?.querySelector('.embed-score-chart__tip');
    // The heading names the move as well as its number: the 20th, Black's 10th.
    const twentieth = root
      .querySelectorAll('button.review-move-list__move')[19]
      ?.querySelector('.review-move-list__san')?.textContent;
    expect(twentieth).toBeTruthy();
    expect(tip?.querySelector('.review-chart-tip__move')?.textContent).toBe(`10... ${twentieth}`);
    expect(tip?.querySelector('.review-chart-tip__value')?.textContent).toBe('Win chance for Red');
    const rows = [...(tip?.querySelectorAll('.embed-score-chart__tip-row') ?? [])];
    expect(rows.map((r) => r.textContent)).toEqual(['AB-JChess30%', 'jqe40%']);
    expect(
      rows.map((r) => r.querySelector('.embed-score-chart__tip-name')?.getAttribute('style')),
    ).toEqual(['color: var(--eval-compare-a, #1f7a8c)', 'color: var(--eval-compare-b, #d9822b)']);
    expect(chart?.querySelector('.embed-score-chart__mid-label')?.textContent).toBe('50%');
    expect(ply()).toBe('20');
    plot.dispatchEvent(new MouseEvent('pointerleave'));
    expect(ply()).toBe('10');
    root.remove();
  });

  it('draws no score graph for a chapter without series, or with series that do not fit its line', async () => {
    const chapter = (scoreSeries?: unknown) => ({
      id: 'AMY9DrPj',
      name: 'Game 18',
      orientation: 'red',
      variant: 'jieqi',
      tags: {},
      root: { rootFen: JIEQI_GAME_18_ROOT, root: chainTree(JIEQI_GAME_18) },
      ...(scoreSeries === undefined ? {} : { scoreSeries }),
    });
    const stale = {
      side: 'red',
      // 40 values for 41 positions: a tree edit after the series was set.
      series: [{ name: 'AB-JChess', color: 'a', values: Array(40).fill(0.5) }],
    };
    const badColor = {
      side: 'red',
      series: [{ name: 'x', color: 'url(evil)', values: Array(41).fill(0.5) }],
    };
    for (const value of [undefined, stale, badColor]) {
      stubFetch(200, { study: { id: 's' }, chapters: [chapter(value)] });
      const root = document.createElement('div');
      document.body.append(root);
      await mountEmbedStudy(root, { studyId: 's', chapterId: 'AMY9DrPj' });
      expect(root.querySelector('.embed-board svg.jieqi-board')).not.toBeNull();
      expect(root.querySelector('.embed-score-chart')).toBeNull();
      // The frame is exactly today's: header, card, credit.
      expect(
        [...(root.querySelector('.embed-frame')?.children ?? [])].map((el) => el.classList[0]),
      ).toEqual(['embed-card-header', 'embed-card', 'embed-credit']);
      root.remove();
    }
  });

  it("draws a gomoku chapter's two engine lines under the board, with numbered stones and its glyphs", async () => {
    const moves = ['h8', 'h9', 'i8', 'i9', 'j8'];
    const tree = chainTree(moves) as { children: { annotations?: unknown; children: unknown[] }[] };
    // The fourth move gets a blunder glyph and a comment.
    let node = tree.children[0]!;
    for (let i = 1; i < 4; i += 1) node = node.children[0] as typeof node;
    node.annotations = { glyphs: [4], comments: [{ text: 'Misses the four.' }] };
    const chapter = {
      id: 'GmkTitle',
      name: 'Game 1',
      orientation: 'red',
      variant: 'gomoku',
      tags: { black: 'KataGomo', white: 'Rapfi' },
      root: { root: tree },
      scoreSeries: {
        side: 'red',
        series: [
          { name: 'Rapfi', color: 'a', values: [0.5, 0.45, 0.4, 0.35, 0.2, 1] },
          { name: 'KataGomo', color: 'b', values: [0.4, 0.3, 0.3, 0.3, 0.1, 1] },
        ],
      },
    };
    stubFetch(200, { study: { id: 's' }, chapters: [chapter] });
    const root = document.createElement('div');
    document.body.append(root);

    await mountEmbedStudy(root, { studyId: 's', chapterId: 'GmkTitle' }, { startPly: 4 });

    const chart = root.querySelector<HTMLElement>('.embed-score-chart');
    expect(chart?.parentElement?.classList.contains('embed-card-board')).toBe(true);
    const lines = [...(chart?.querySelectorAll('polyline.embed-score-chart__line') ?? [])];
    expect(lines.map((l) => l.getAttribute('data-series'))).toEqual(['Rapfi', 'KataGomo']);
    // Gomoku's red seat is Black, the first mover.
    expect(chart?.querySelector('.embed-score-chart__legend')?.textContent).toBe(
      'RapfiKataGomoWin chance for Black',
    );
    expect(chart?.dataset.ply).toBe('4');
    const numbers = Object.fromEntries(
      [...root.querySelectorAll('.gomoku-move-number')].map((n) => [
        n.closest('[data-square]')?.getAttribute('data-square'),
        n.textContent,
      ]),
    );
    expect(numbers).toEqual({ h8: '1', h9: '2', i8: '3', i9: '4' });
    expect(root.querySelector('.gomoku-glyph')?.getAttribute('data-square')).toBe('i9');
    expect(root.textContent).toContain('Misses the four.');
  });

  it('draws a Go chapter: captures, passes, the scored final position and a Black-first chart', async () => {
    // Black A2, White A1, Black B1 takes A1; White E5 (a blunder glyph), both
    // pass. The dead tag marks E5, so Black owns all 81 points, less 7 komi.
    const moves = ['A2', 'A1', 'B1', 'E5', 'pass', 'pass'];
    const tree = chainTree(moves) as { children: { annotations?: unknown; children: unknown[] }[] };
    let node = tree.children[0]!;
    for (let i = 1; i < 4; i += 1) node = node.children[0] as typeof node;
    node.annotations = { glyphs: [4], comments: [{ text: 'Best was C3, 12.0 points better.' }] };
    const chapter = {
      id: 'GoGame',
      name: 'Example game',
      orientation: 'black',
      variant: 'go',
      tags: { black: 'Go Bot Level 7', white: 'Go Bot Level 8', dead: 'E5' },
      root: { root: tree },
      scoreSeries: {
        side: 'red',
        series: [{ name: 'KataGo', color: 'a', values: [0.5, 0.55, 0.5, 0.6, 0.9, 0.9, 0.9] }],
      },
    };
    stubFetch(200, { study: { id: 's' }, chapters: [chapter] });
    const root = document.createElement('div');
    document.body.append(root);

    await mountEmbedStudy(root, { studyId: 's', chapterId: 'GoGame' }, { startPly: 3 });

    const board = root.querySelector<HTMLElement>('.go-replay-board');
    expect(board?.dataset.ply).toBe('3');
    // A1 was taken by B1.
    expect(root.querySelector('[data-go-stone="0"]')).toBeNull();
    expect(root.querySelector('[data-go-stone="1"]')?.classList).toContain('go-stone--black');
    const chart = root.querySelector<HTMLElement>('.embed-score-chart');
    expect(chart?.querySelector('.embed-score-chart__legend')?.textContent).toBe(
      'KataGoWin chance for Black',
    );
    expect(root.textContent).toContain('Best was C3, 12.0 points better.');
    expect(root.textContent).toContain('pass');
    expect(root.textContent).toContain('Black wins (B+74)');
    expect(root.textContent).toContain('Go Bot Level 7');
  });

  it.each([
    { hideSolution: false, rings: [39, 60] },
    { hideSolution: true, rings: [] },
  ])(
    "rings one better point, the author's, on a Go position the analysis judged too (hidden: $hideSolution)",
    async ({ hideSolution, rings }) => {
      const chapter = {
        id: 'GoAuthor',
        variant: 'go',
        hasAnalysis: true,
        root: {
          root: {
            children: [{ uci: 'D5', annotations: { glyphs: [4] } }, { uci: 'G7' }],
          },
        },
      };
      const analysis = {
        engineId: 'katago-go9-analysis@test',
        depth: 1000,
        rootFen: null,
        moves: ['D5'],
        plies: [
          { ply: 0, cp: 0, mate: null, best: 'C3', pv: ['C3'], scoreLead: 0 },
          { ply: 1, cp: -900, mate: null, best: 'pass', pv: ['pass'], scoreLead: -20 },
        ],
      };
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) =>
          Response.json(
            String(input).endsWith('/analysis')
              ? analysis
              : { study: { id: 's' }, chapters: [chapter] },
          ),
        ),
      );
      const root = document.createElement('div');
      document.body.append(root);
      await mountEmbedStudy(
        root,
        { studyId: 's', chapterId: 'GoAuthor' },
        { startPly: 0, hideSolution },
      );
      expect(
        [...root.querySelectorAll('.go-ring')].map((el) => Number(el.getAttribute('data-go-ring'))),
      ).toEqual(rings);
      root.remove();
    },
  );

  it("rings the engine's better point and plays its line from a Go chapter's stored analysis (#1231)", async () => {
    // Black E5, White D5 (a blunder: KataGo preferred C3, then G7 D4), both pass.
    const E5 = 40;
    const C3 = 20; // points count from A1
    const G7 = 60;
    const D4 = 30;
    const moves = ['E5', 'D5', 'pass', 'pass'];
    const tree = chainTree(moves) as { children: { annotations?: unknown; children: unknown[] }[] };
    (tree.children[0]!.children[0] as { annotations?: unknown }).annotations = { glyphs: [4] };
    const chapter = {
      id: 'GoLines',
      name: 'Example game',
      orientation: 'black',
      variant: 'go',
      hasAnalysis: true,
      tags: { black: 'Go Bot Level 7', white: 'Go Bot Level 8' },
      root: { root: tree },
    };
    const analysis = {
      engineId: 'katago-go9-analysis@test',
      depth: 1000,
      rootFen: null,
      moves,
      plies: [
        { ply: 0, cp: 0, mate: null, best: 'E5', pv: ['E5'], scoreLead: 0 },
        { ply: 1, cp: 0, mate: null, best: 'C3', pv: ['C3', 'G7', 'D4'], scoreLead: 0 },
        { ply: 2, cp: 900, mate: null, best: 'pass', pv: ['pass'], scoreLead: 20 },
        { ply: 3, cp: 900, mate: null, best: 'pass', pv: ['pass'], scoreLead: 20 },
        { ply: 4, cp: 900, mate: null, best: null, scoreLead: 20 },
      ],
    };
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const body = url.endsWith('/analysis')
        ? analysis
        : { study: { id: 's' }, chapters: [chapter] };
      return { ok: true, status: 200, json: async () => body };
    });
    vi.stubGlobal('fetch', fetchSpy);
    const root = document.createElement('div');
    document.body.append(root);

    await mountEmbedStudy(root, { studyId: 's', chapterId: 'GoLines' }, { startPly: 1 });

    expect(fetchSpy).toHaveBeenCalledWith('/api/studies/s/chapters/GoLines/analysis');
    const board = () => root.querySelector<HTMLElement>('.go-replay-board');
    const rings = () =>
      [...(board()?.querySelectorAll('.go-ring--best') ?? [])].map((el) =>
        Number(el.getAttribute('data-go-ring')),
      );
    const stones = () =>
      [...(board()?.querySelectorAll('[data-go-stone]') ?? [])]
        .map((el) => Number(el.getAttribute('data-go-stone')))
        .sort((a, b) => a - b);
    // The position D5 was played from carries the ring on C3.
    expect(board()?.dataset.ply).toBe('1');
    expect(rings()).toEqual([C3]);
    // D5 = 39, the point played, faded under it.
    expect(
      [...(board()?.querySelectorAll('.go-ring') ?? [])].map((el) => [
        el.getAttribute('class'),
        Number(el.getAttribute('data-go-ring')),
      ]),
    ).toEqual([
      ['go-ring go-ring--played', 39],
      ['go-ring go-ring--best', C3],
    ]);
    // The engine's line hangs off D5 as a branch, every move clickable.
    const branch = [...root.querySelectorAll<HTMLElement>('.review-move-list__branch')].find(
      (b) => b.dataset.atPly === '2',
    );
    const line = [...(branch?.querySelectorAll<HTMLElement>('.review-move-list__line-move') ?? [])];
    expect(line.map((m) => m.textContent)).toEqual(['C3', 'G7', 'D4']);
    line[2]!.click();
    expect(root.querySelector('.embed-card-status')?.textContent).toBe('1+3');
    expect(stones()).toEqual([C3, D4, E5, G7]);
    line[0]!.click();
    expect(stones()).toEqual([C3, E5]);
    // Back on the mainline, the judged move's own position shows no ring.
    [...root.querySelectorAll<HTMLButtonElement>('button.review-move-list__move')]
      .find((m) => m.querySelector('.review-move-list__san')?.textContent === 'D5')
      ?.click();
    expect(board()?.dataset.ply).toBe('2');
    expect(rings()).toEqual([]);
    expect(stones()).toEqual([D4 + 9, E5]);
    root.remove();
  });

  it("shows a jieqi chapter's glyphs, comments, verdicts, sidelines and shapes, not the mainline alone", async () => {
    // The opening of prod game 18 (wd6c7qvG / AMY9DrPj) annotated the way the
    // study page shows a chapter: a ?! with a verdict and comment, a ?, a
    // sideline off each with a closing verdict, and an arrow and ring on the
    // position before the branch. The jieqi embed drew the mainline alone.
    const [m1, m2, m3, m4, m5, m6] = JIEQI_GAME_18;
    const jieqiChapter = {
      id: 'JqAnn123',
      name: 'Game 18, annotated',
      orientation: 'black',
      variant: 'jieqi',
      tags: { red: 'Red seat', black: 'Black seat' },
      root: {
        rootFen: JIEQI_GAME_18_ROOT,
        root: {
          children: [
            {
              uci: m1,
              children: [
                {
                  uci: m2,
                  annotations: {
                    shapes: [
                      { brush: 'green', orig: 'c4', dest: 'c5' },
                      { brush: 'red', orig: 'e4' },
                    ],
                  },
                  children: [
                    {
                      uci: m3,
                      annotations: {
                        glyphs: [6, 16],
                        comments: [{ text: 'Red loosens the flank.' }],
                      },
                      children: [
                        {
                          uci: m4,
                          annotations: { glyphs: [2] },
                          children: [{ uci: m5, children: [{ uci: m6 }] }],
                        },
                        // A sideline the kernel refuses past its first move
                        // (e1e9 is no general's move) ends there.
                        { uci: 'c7c6', children: [{ uci: 'e1e9' }] },
                      ],
                    },
                    {
                      uci: 'c4c5',
                      annotations: { comments: [{ text: 'The quiet pawn.' }] },
                      children: [{ uci: 'c7c6', annotations: { glyphs: [10] } }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      },
    };
    stubFetch(200, { study: { id: 's' }, chapters: [jieqiChapter] });
    const root = document.createElement('div');
    document.body.append(root);
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'JqAnn123' }, { startPly: 3 });

    // Opens on the ?! move, its badge pinned on the square it landed on (g5),
    // drawn by the jieqi board's own marker renderer in the chapter's
    // orientation.
    expect(root.querySelector('.embed-card-status')?.textContent).toBe('3 / 6');
    const board = () => root.querySelector('.jieqi-embed-board');
    const badge = board()?.querySelector('.xq-marker--inaccuracy');
    expect(badge?.textContent).toContain('?!');
    expect(badgeAt(board(), '.xq-marker--inaccuracy')).toEqual(expectedBadge('g5', '?!', 'black'));
    const moves = Array.from(root.querySelectorAll('button.review-move-list__move'));
    expect(
      moves.map((m) =>
        `${m.querySelector('.review-move-list__san')?.textContent ?? ''}${m.querySelector('.review-move-list__suffix')?.textContent ?? ''}`.trim(),
      ),
    ).toEqual(['i4-i5', 'a7-a6', 'g4-g5 ?!', 'g7-g6 ?', 'c4-c5', 'h8-h1']);
    // The verdict on the ?! move's own position, in the sheet's eval slot.
    expect(
      Array.from(
        root.querySelectorAll('button.review-move-list__move .review-move-list__eval'),
      ).map((e) => e.textContent),
    ).toEqual(['', '', '±', '', '', '']);
    const branches = Array.from(root.querySelectorAll<HTMLElement>('.review-move-list__branch'));
    const branch = branches.find((b) => b.dataset.atPly === '3');
    expect(branch?.querySelector('.review-move-list__note')?.textContent).toBe(
      'Red loosens the flank.',
    );
    expect(branch?.querySelector('.review-move-list__note--line')?.textContent).toBe(
      'The quiet pawn.',
    );
    expect(branch?.querySelector('.review-move-list__line-verdict')?.textContent).toBe('=');
    // The refused sideline stops at the kernel's last accepted move.
    const refused = branches.find((b) => b.dataset.atPly === '4');
    expect(
      Array.from(refused?.querySelectorAll('.review-move-list__line-move') ?? []).map(
        (m) => m.textContent,
      ),
    ).toEqual(['c7-c6']);

    // The sideline, steppable on the board from the position before the ?! move
    // and back: c4c5 and c7c6 move dark pawns, which then show their dealt
    // identity, as on the mainline.
    const line = Array.from(branch?.querySelectorAll('.review-move-list__line-move') ?? []);
    expect(line.map((m) => m.textContent)).toEqual(['c4-c5', 'c7-c6']);
    expect(board()?.querySelector('[data-piece-square="c5"]')).toBeNull();
    (line[1] as HTMLButtonElement).click();
    expect(root.querySelector('.embed-card-status')?.textContent).toBe('2+2');
    expect(board()?.querySelector('[data-piece-square="c5"]')).not.toBeNull();
    expect(board()?.querySelector('[data-piece-square="c6"]')).not.toBeNull();
    expect(board()?.querySelector('[data-piece-square="c6"]')?.innerHTML).not.toContain(
      'hidden piece',
    );
    expect(board()?.querySelector('.xq-marker--inaccuracy')).toBeNull();
    root.querySelector<HTMLButtonElement>('[aria-label="Previous move"]')?.click();
    root.querySelector<HTMLButtonElement>('[aria-label="Previous move"]')?.click();
    expect(root.querySelector('.embed-card-status')?.textContent).toBe('2 / 6');
    expect(board()?.querySelector('[data-piece-square="c5"]')).toBeNull();
    // The chapter's arrow and ring on the position the line leaves from, in the
    // review's brush classes.
    expect(board()?.querySelector('.jieqi-board-arrows .xq-shape--green')).not.toBeNull();
    expect(board()?.querySelector('.jieqi-board-markers .xq-shape--red')).not.toBeNull();
    // The ? on g7-g6 badges its own landing square one step on.
    // Both moves have a sideline; Next still follows the game.
    root.querySelector<HTMLButtonElement>('[aria-label="Next move"]')?.click();
    root.querySelector<HTMLButtonElement>('[aria-label="Next move"]')?.click();
    expect(root.querySelector('.embed-card-status')?.textContent).toBe('4 / 6');
    expect(badgeAt(board(), '.xq-marker--mistake')).toEqual(expectedBadge('g6', '?', 'black'));
    expect(board()?.querySelector('.jieqi-board-arrows .xq-shape--green')).toBeNull();
    // The chapter's orientation: black at the bottom.
    const seats = Array.from(root.querySelectorAll('.embed-card-seat'));
    expect(seats.at(-1)?.querySelector('.embed-card-seat-name')?.textContent).toBe('Black seat');
    root.remove();
  });

  it('refuses a jieqi chapter whose root carries no deal', async () => {
    // A five-field FEN would have the parser sample identities: a board of
    // pieces that were never there.
    const publicFen = JIEQI_GAME_18_ROOT.split(' ').slice(0, 5).join(' ');
    stubFetch(200, {
      study: { id: 's' },
      chapters: [
        {
          id: 'JqNoDeal',
          name: 'no deal',
          variant: 'jieqi',
          root: { rootFen: publicFen, root: chainTree(JIEQI_GAME_18.slice(0, 4)) },
        },
      ],
    });
    const root = document.createElement('div');
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'JqNoDeal' });
    expect(root.textContent).toBe('This chapter has no dealt position to show.');
    expect(root.querySelector('svg')).toBeNull();
  });

  it('draws a jieqi chapter whose deal marks unrevealed pieces unknown', async () => {
    // Prod study 3RQbr51i chapter OCePocLG: an engine match import names every
    // piece that turned over and writes ? for the rest (a10 is one). Refusing
    // the ? left every chapter of that study blank.
    const partialRoot =
      'xxxxkxxxx/9/1x5x1/x1x1x1x1x/9/9/X1X1X1X1X/1X5X1/9/XXXXKXXXX w ' +
      'R2A2C2P5N2B2r2a2c2p5n2b2 0 1 ?pnbcar?c???npaCP??PRR?ABNCPPP';
    const moves = 'b1c3 i7i6 a4a5 b10a8 a5e5 g10e8'.split(' ');
    const chapter = (id: string, tokens: string[]) => ({
      id,
      name: id,
      variant: 'jieqi',
      root: { rootFen: partialRoot, root: chainTree(tokens) },
    });
    // The second chapter moves a10, a piece the deal never names: the line
    // ends before it rather than turning over a sampled identity.
    stubFetch(200, {
      study: { id: 's' },
      chapters: [chapter('JqPartl1', moves), chapter('JqPartl2', ['b1c3', 'a10a9'])],
    });
    const root = document.createElement('div');
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'JqPartl1' });
    expect(root.textContent).not.toContain('no dealt position');
    const a10 = root.querySelector('[data-piece-square="a10"]');
    // Face down, and nothing on the board names what it is.
    expect(a10?.innerHTML).toContain('black hidden piece');
    expect(root.querySelector('.embed-card-status')?.textContent).toContain('6');
    root.remove();

    const stopped = document.createElement('div');
    await mountEmbedStudy(stopped, { studyId: 's', chapterId: 'JqPartl2' });
    expect(stopped.querySelector('.embed-card-status')?.textContent).toContain('1');
    expect(stopped.querySelector('.embed-card-status')?.textContent).not.toContain('2');
    stopped.remove();
  });

  it('draws a flip jungle chapter face down until each tile is flipped', async () => {
    // No flip jungle study exists on prod yet; this is the shape the study
    // builder writes (scripts/banqi-study.ts): the dealt root, seat-keyed
    // result tag, flips as self-moves. The fourth token re-flips a tile that
    // is already face up, which the kernel refuses, so the line ends at three.
    const start = createInitialJungleFlipState('t');
    const flipChapter = {
      id: 'Flip1234',
      name: 'Game 1',
      orientation: 'red',
      variant: 'jungle-flip',
      tags: { red: 'MistyFlip A', black: 'MistyFlip B', event: 'self-play', result: '1-0' },
      root: {
        rootFen: jungleFlipStateToDealtFen(start),
        root: chainTree(['a1a1', 'd4d4', 'b2b2', 'a1a1', 'c3c3']),
      },
    };
    stubFetch(200, { study: { id: 's' }, chapters: [flipChapter] });
    const root = document.createElement('div');
    document.body.append(root);

    await mountEmbedStudy(root, { studyId: 's', chapterId: 'Flip1234' });

    const board = root.querySelector('.embed-board');
    const faceDown = () =>
      (board?.innerHTML ?? '').split(`fill="${JUNGLE_ART.faceDown.fill}"`).length - 1;
    expect(board?.querySelector('[data-piece-square="d4"]')).not.toBeNull();
    expect(board?.innerHTML).not.toContain('data-piece-square="e5"');
    expect(faceDown()).toBe(16);
    const moves = Array.from(root.querySelectorAll('.review-move-list__move')).map((el) =>
      el.textContent?.trim(),
    );
    // Each flip names the animal the deal put under it.
    const dealt = (sq: 'a1' | 'd4' | 'b2') => `${sq}(${jungleFlipPieceLetter(start.board[sq]!)})`;
    expect(moves).toEqual([dealt('a1'), dealt('d4'), dealt('b2')]);
    const toEnd = [...root.querySelectorAll<HTMLButtonElement>('.embed-card-menu-item')].find(
      (item) => item.textContent === 'Jump to the end',
    );
    toEnd?.click();
    expect(faceDown()).toBe(13);
    // The first flip bound the first seat's ink: the discs and the result
    // name the colour on the board, not the seat.
    const firstInk = start.board.a1?.color;
    const seats = Array.from(root.querySelectorAll<HTMLElement>('.embed-card-seat'));
    expect(seats.map((s) => s.querySelector('.embed-card-seat-name')?.textContent)).toEqual([
      'MistyFlip B',
      'MistyFlip A',
    ]);
    expect(seats[1]?.querySelector('.embed-seat-disc')?.className).toBe(
      `embed-seat-disc seat-disc seat-disc--${firstInk}`,
    );
    expect(root.querySelector('.embed-card')?.getAttribute('data-seat-ink-family')).toBe('jungle');
    expect(root.querySelector('.embed-card-result')?.textContent).toBe(
      firstInk === 'red' ? 'Red wins' : 'Blue wins',
    );
    root.remove();
  });

  it('reads an untagged banqi chapter’s winner off its last position', async () => {
    // The tablebase study carries no result tag: its line ends on red's
    // chariot taking black's last piece, and the result foot says so.
    const chapter = (id: string, moves: readonly string[]) => ({
      id,
      name: 'The long win',
      orientation: 'red',
      variant: 'banqi',
      root: { rootFen: ENDGAME_ROOT_FEN, root: chainTree([...moves]) },
    });
    const line = ENDGAME_LINE.map((move) => `${move.from}${move.to}`);
    stubFetch(200, {
      study: { id: 's' },
      chapters: [chapter('BqWin123', line), chapter('BqMid123', line.slice(0, 3))],
    });
    const won = document.createElement('div');
    await mountEmbedStudy(won, { studyId: 's', chapterId: 'BqWin123' });
    expect(won.querySelectorAll('.review-move-list__move')).toHaveLength(67);
    expect(won.querySelector('.embed-card-result')?.textContent).toBe('Red wins');
    const mid = document.createElement('div');
    await mountEmbedStudy(mid, { studyId: 's', chapterId: 'BqMid123' });
    expect(mid.querySelector('.embed-card-result')?.textContent).toBe('');
  });

  it("lists a banqi chapter's glyphs and comments under their moves", async () => {
    // The banqi embed walked the mainline by hand and dropped every node's
    // annotations, so an annotated banqi study showed a bare move list.
    const [first, second, third] = ENDGAME_LINE.map((move) => `${move.from}${move.to}`);
    const chapter = {
      id: 'BqAnn123',
      name: 'Annotated',
      orientation: 'red',
      variant: 'banqi',
      root: {
        rootFen: ENDGAME_ROOT_FEN,
        root: {
          children: [
            {
              uci: first,
              children: [
                {
                  uci: second,
                  annotations: { glyphs: [4], comments: [{ text: 'The draw cost 12 points.' }] },
                  children: [{ uci: third }],
                },
              ],
            },
          ],
        },
      },
    };
    stubFetch(200, { study: { id: 's' }, chapters: [chapter] });
    const root = document.createElement('div');
    document.body.append(root);

    await mountEmbedStudy(root, { studyId: 's', chapterId: 'BqAnn123' });

    expect(root.querySelectorAll('.review-move-list__move')).toHaveLength(3);
    const suffixes = Array.from(root.querySelectorAll('.review-move-list__suffix')).map((el) =>
      el.textContent?.trim(),
    );
    expect(suffixes).toEqual(['??']);
    expect(root.querySelector('.review-move-list__note')?.textContent).toBe(
      'The draw cost 12 points.',
    );
    root.remove();
  });

  it('shows the stored better line of a banqi chapter and steps through it', async () => {
    const [first, second] = ENDGAME_LINE.map((move) => `${move.from}${move.to}`);
    const chapter = {
      id: 'BqLine12',
      name: 'Annotated',
      orientation: 'red',
      variant: 'banqi',
      root: {
        rootFen: ENDGAME_ROOT_FEN,
        root: {
          children: [
            { uci: first, annotations: { glyphs: [4] }, children: [{ uci: second }] },
            {
              uci: 'c1d1',
              annotations: { glyphs: [18], comments: [{ text: 'Keeps the win.' }] },
            },
          ],
        },
      },
    };
    stubFetch(200, { study: { id: 's' }, chapters: [chapter] });
    const root = document.createElement('div');
    document.body.append(root);
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'BqLine12' });

    const branch = root.querySelector<HTMLElement>('.review-move-list__branch');
    expect(branch?.dataset.atPly).toBe('1');
    expect(branch?.textContent).toContain('c1-d1');
    expect(branch?.querySelector('.review-move-list__note--line')?.textContent).toBe(
      'Keeps the win.',
    );
    [...branch!.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent?.includes('c1-d1'))!
      .click();
    expect(root.querySelector('.embed-card-status')?.textContent).toBe('0+1');
    root.remove();
  });

  it('tablebase=1 puts the table under a banqi board: the line’s move is marked, a hovered row is an arrow, and any other row starts a sideline under the move it left', async () => {
    const line = ENDGAME_LINE.map((move) => `${move.from}${move.to}`);
    const body = {
      study: { id: 's' },
      chapters: [
        {
          id: 'BqWin123',
          name: 'The long win',
          orientation: 'red',
          variant: 'banqi',
          root: { rootFen: ENDGAME_ROOT_FEN, root: chainTree(line) },
        },
      ],
    };
    // The study read answers JSON; the table files come off disk.
    vi.stubGlobal('fetch', async (url: string) => {
      if (String(url).includes('/tablebase/banqi/')) {
        const bytes = readFileSync(`${PUBLIC}${String(url)}`);
        const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        return { ok: true, status: 200, arrayBuffer: async () => buffer };
      }
      return { ok: true, status: 200, json: async () => body };
    });
    const plain = document.createElement('div');
    await mountEmbedStudy(plain, { studyId: 's', chapterId: 'BqWin123' });
    expect(plain.querySelector('.embed-tablebase')).toBeNull();

    const root = document.createElement('div');
    document.body.append(root);
    await mountEmbedStudy(
      root,
      { studyId: 's', chapterId: 'BqWin123' },
      { startPly: 0, tablebase: true },
    );
    const pane = root.querySelector<HTMLElement>('.embed-tablebase');
    expect(pane).not.toBeNull();
    await vi.waitFor(() => expect(pane?.querySelectorAll('.bq-tablebase__row')).toHaveLength(9));
    const marked = [...(pane?.querySelectorAll<HTMLElement>('.bq-tablebase__row--line') ?? [])];
    expect(marked.map((row) => row.dataset.move)).toEqual([line[0]]);
    expect(marked[0]?.dataset.result).toBe('win');
    expect(pane?.querySelector('.bq-tablebase__mover')?.textContent).toBe('Red to move');
    // A set-up position binds the inks from the start, so the seats say which is which.
    expect(
      [...root.querySelectorAll('.embed-card-seat-name')].map((name) => name.textContent),
    ).toEqual(['Black', 'Red']);
    // Hovering a row draws its move on the board; leaving clears it.
    const arrows = () =>
      root.querySelectorAll(
        '.banqi-board-arrows path, .banqi-board-arrows line, .banqi-board-arrows g > *',
      ).length;
    expect(arrows()).toBe(0);
    marked[0]?.dispatchEvent(new MouseEvent('mouseenter'));
    expect(arrows()).toBeGreaterThan(0);
    marked[0]?.dispatchEvent(new MouseEvent('mouseleave'));
    expect(arrows()).toBe(0);
    // Clicking the line's row steps the card forward one move; the table
    // follows and marks the next one.
    marked[0]?.click();
    await vi.waitFor(() =>
      expect(
        [...root.querySelectorAll<HTMLElement>('.bq-tablebase__row--line')].map(
          (row) => row.dataset.move,
        ),
      ).toEqual([line[1]]),
    );
    expect(root.querySelector('.embed-card-status')?.textContent).toMatch(/^1 \//);
    expect(pane?.querySelector('.bq-tablebase__mover')?.textContent).toBe('Black to move');
    const current = () =>
      root.querySelector('.review-move-list__line-move--current')?.textContent ?? null;

    // Any other row plays too: the chapter's moves stay on the sheet, and the
    // reader's hang under the move they left from as a sideline.
    const other = [...root.querySelectorAll<HTMLElement>('.bq-tablebase__row')].find(
      (row) => row.dataset.move !== line[1],
    );
    const otherMove = other?.dataset.move ?? '';
    other?.click();
    await vi.waitFor(() =>
      expect(root.querySelectorAll('.review-move-list__line-move')).toHaveLength(1),
    );
    expect(root.querySelectorAll('.review-move-list__move')).toHaveLength(line.length);
    expect(current()).toBe(`${otherMove.slice(0, 2)}-${otherMove.slice(2)}`);
    expect(root.querySelector('.embed-card-result')?.textContent).toBe('Red wins');
    // The table answers the new position, and a row there extends the sideline.
    await vi.waitFor(() =>
      expect(root.querySelectorAll('.bq-tablebase__row').length).toBeGreaterThan(0),
    );
    expect(root.querySelector('.bq-tablebase__row--line')).toBeNull();
    root.querySelector<HTMLElement>('.bq-tablebase__row')?.click();
    await vi.waitFor(() =>
      expect(root.querySelectorAll('.review-move-list__line-move')).toHaveLength(2),
    );
    // Back a step stays in the sideline, and the table marks the move ahead.
    root.querySelector<HTMLButtonElement>('[aria-label="Previous move"]')?.click();
    await vi.waitFor(() =>
      expect(root.querySelectorAll('.bq-tablebase__row--line')).toHaveLength(1),
    );
    expect(current()).toBe(`${otherMove.slice(0, 2)}-${otherMove.slice(2)}`);

    // Any of the chapter's own moves returns to it.
    root.querySelectorAll<HTMLElement>('.review-move-list__move')[0]?.click();
    await vi.waitFor(() =>
      expect(
        [...root.querySelectorAll<HTMLElement>('.bq-tablebase__row--line')].map(
          (row) => row.dataset.move,
        ),
      ).toEqual([line[1]]),
    );
    expect(current()).toBeNull();
    expect(root.querySelectorAll('.review-move-list__line-move')).toHaveLength(2);
    root.remove();
  });

  it('draws a fog chess chapter on the truth board through castling to the king capture', async () => {
    // A fog chess chapter used to be refused ("A dark-chess game cannot be
    // framed yet."). It is a finished record, so the embed shows the revealed
    // truth board, like a finished room and the study page's primary board.
    // White castles in the kernel's spelling of the stored king-to-g1 move and
    // Black in the king-onto-rook spelling: both must replay (#451). The game
    // ends the way only fog chess can: Bxg8 takes the king, which the standard
    // chess kernel would refuse as a move at all.
    const line = [
      'e2e4',
      'e7e5',
      'g1f3',
      'g8f6',
      'f1c4',
      'f8e7',
      'e1g1',
      'e8h8',
      'c4f7',
      'a7a6',
      'f7g8',
    ];
    const tree = line.reduceRight<{ uci?: string; children?: unknown[] }>(
      (child, uci) => ({ uci, children: child.uci ? [child] : [] }),
      {},
    );
    const fogChapter = {
      id: 'Fog12345',
      name: 'Seed 1: White wins in 6 moves',
      orientation: 'red',
      variant: 'dark-chess',
      tags: {},
      root: {
        root: {
          children: [
            {
              ...tree,
              annotations: { comments: [{ text: 'Both sides open in the fog.' }] },
            },
          ],
        },
      },
    };
    stubFetch(200, { study: { id: 's' }, chapters: [fogChapter] });
    const root = document.createElement('div');
    document.body.append(root);

    await mountEmbedStudy(root, { studyId: 's', chapterId: 'Fog12345' }, { startPly: 99 });

    expect(root.textContent).not.toContain('cannot be framed');
    expect(root.querySelector('.embed-board svg')).not.toBeNull();
    const moves = Array.from(root.querySelectorAll('button.review-move-list__move')).map((m) =>
      m.querySelector('.review-move-list__san')?.textContent?.trim(),
    );
    expect(moves).toHaveLength(line.length);
    expect(moves[6]).toBe('O-O');
    expect(moves[7]).toBe('O-O');
    expect(moves[10]).toBe('Bxg8');
    // An out-of-range link clamps to the last ply: the king capture.
    expect(root.querySelector('.embed-card-status')?.textContent).toBe('11 / 11');
    // No result tag on the chapter: the ending is read off the final position.
    expect(root.querySelector('.embed-card-result')?.textContent).toBe('White wins');
    expect(root.querySelector('.review-move-list__note')?.textContent).toBe(
      'Both sides open in the fog.',
    );
    // The truth board: no fog square anywhere, at the end or mid-game, where
    // either seat's own view would shroud most of the other side's pieces.
    expect(root.querySelector('.embed-board')?.innerHTML).not.toContain('dark-chess-fog-square');
    const seats = Array.from(root.querySelectorAll<HTMLElement>('.embed-card-seat'));
    expect(seats.map((s) => s.querySelector('.embed-card-seat-name')?.textContent)).toEqual([
      'Black',
      'White',
    ]);
    // Stepping works from the end.
    root.querySelector<HTMLButtonElement>('[aria-label="Previous move"]')?.click();
    expect(root.querySelector('.embed-card-status')?.textContent).toBe('10 / 11');
    expect(root.querySelector('.embed-board')?.innerHTML).not.toContain('dark-chess-fog-square');
    root.remove();
  });

  it('reads a fog chess result tag as the winner line, for a game that ended off the board', async () => {
    // Misty's resignation and forfeit games stop mid-position: nothing on the
    // board says who won, so the chapter's 1-0 tag must, and it must read as a
    // localized line rather than the raw PGN token.
    const line = ['e2e4', 'e7e5', 'g1f3'];
    const tree = line.reduceRight<{ uci?: string; children?: unknown[] }>(
      (child, uci) => ({ uci, children: child.uci ? [child] : [] }),
      {},
    );
    const chapter = (id: string, result: string) => ({
      id,
      name: 'Misty wins as White by resignation',
      orientation: 'red',
      variant: 'dark-chess',
      tags: { result },
      root: { root: { children: [tree] } },
    });
    for (const [id, tag, label] of [
      ['Res10000', '1-0', 'White wins'],
      ['Res01000', '0-1', 'Black wins'],
    ] as const) {
      stubFetch(200, { study: { id: 's' }, chapters: [chapter(id, tag)] });
      const root = document.createElement('div');
      document.body.append(root);
      await mountEmbedStudy(root, { studyId: 's', chapterId: id }, {});
      expect(root.querySelector('.embed-card-result')?.textContent).toBe(label);
      root.remove();
    }
  });

  it('gives a fog chess chapter a White / Truth / Black picker that fogs the board', async () => {
    // A reader of a fog game wants to see what each side saw: the picker swaps
    // the truth board for a seat's fogged view, and `?pov=` can open on one.
    const line = ['e2e4', 'e7e5', 'g1f3'];
    const tree = line.reduceRight<{ uci?: string; children?: unknown[] }>(
      (child, uci) => ({ uci, children: child.uci ? [child] : [] }),
      {},
    );
    const chapter = {
      id: 'Fog00001',
      name: 'Misty against itself',
      orientation: 'red',
      variant: 'dark-chess',
      root: { root: { children: [tree] } },
    };
    stubFetch(200, { study: { id: 's' }, chapters: [chapter] });
    const root = document.createElement('div');
    document.body.append(root);
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'Fog00001' }, { startPly: 3 });
    const buttons = [...root.querySelectorAll<HTMLButtonElement>('.embed-pov__button')];
    expect(buttons.map((b) => b.dataset.pov)).toEqual(['white', 'truth', 'black']);
    expect(root.querySelector('.embed-pov__button.active')?.getAttribute('data-pov')).toBe('truth');
    expect(root.querySelectorAll('.dark-chess-fog-square')).toHaveLength(0);
    const bottomSeatName = () =>
      root.querySelector('.embed-card-board')?.lastElementChild?.previousElementSibling
        ?.textContent;
    expect(bottomSeatName()).toContain('White');
    buttons[2]!.click();
    const fogged = root.querySelectorAll('.dark-chess-fog-square').length;
    expect(fogged).toBeGreaterThan(0);
    // Black's view turns the board to Black, and its seat row moves under it.
    expect(bottomSeatName()).toContain('Black');
    expect(root.querySelector('.embed-pov__button.active')?.getAttribute('data-pov')).toBe('black');
    buttons[1]!.click();
    expect(root.querySelectorAll('.dark-chess-fog-square')).toHaveLength(0);
    expect(bottomSeatName()).toContain('White');
    root.remove();

    stubFetch(200, { study: { id: 's' }, chapters: [chapter] });
    const opened = document.createElement('div');
    document.body.append(opened);
    await mountEmbedStudy(opened, { studyId: 's', chapterId: 'Fog00001' }, { pov: 'white' });
    expect(opened.querySelector('.embed-pov__button.active')?.getAttribute('data-pov')).toBe(
      'white',
    );
    expect(opened.querySelectorAll('.dark-chess-fog-square').length).toBeGreaterThan(0);
    opened.remove();
  });

  it('gives an open chess chapter no view picker', async () => {
    stubFetch(200, {
      study: { id: 's' },
      chapters: [
        {
          id: 'Open0001',
          name: 'Open',
          orientation: 'red',
          variant: 'chess',
          root: { root: { children: [{ uci: 'e2e4', children: [] }] } },
        },
      ],
    });
    const root = document.createElement('div');
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'Open0001' }, { pov: 'black' });
    expect(root.querySelector('.embed-pov')).toBeNull();
    expect(root.querySelectorAll('.dark-chess-fog-square')).toHaveLength(0);
  });

  it('refuses a chapter of a variant it cannot draw, by name', async () => {
    stubFetch(200, {
      study: { id: 's' },
      chapters: [{ ...CHAPTER, id: 'Unknown1', variant: 'made-up-chess' }],
    });
    const root = document.createElement('div');
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'Unknown1' });
    expect(root.textContent).toBe('A made-up-chess game cannot be framed yet.');
    expect(root.querySelector('svg')).toBeNull();
  });

  it('dispatches only study variants, including public Gomoku', () => {
    // Every renderer belongs to the study catalog; unknown variants get no board.
    const studyIds = new Set<string>(STUDY_VARIANTS.map((v) => v.id));
    for (const variant of CHAPTER_EMBED_VARIANTS) {
      expect(studyIds.has(variant), variant).toBe(true);
    }
    expect(studyIds.has('gomoku')).toBe(true);
    expect(CHAPTER_EMBED_VARIANTS.has('gomoku')).toBe(true);
    expect(CHAPTER_EMBED_VARIANTS.has('dark-chess')).toBe(true);
    expect(CHAPTER_EMBED_VARIANTS.has('made-up-chess')).toBe(false);
  });

  it('draws every study variant, or records why the embed refuses it', () => {
    // The other direction. Fog chess was a study variant with no embed branch,
    // so the Misty write-up's embedded chapter showed the refusal (1477f52d).
    // A new study variant now fails here until it gets a board or a line in
    // EMBED_REFUSED_STUDY_VARIANTS.
    const missing = STUDY_VARIANTS.map((v) => v.id).filter(
      (id) => !CHAPTER_EMBED_VARIANTS.has(id) && !(id in EMBED_REFUSED_STUDY_VARIANTS),
    );
    expect(
      missing,
      missing
        .map(
          (id) =>
            `study variant '${id}' has no embed board: add it to CHAPTER_EMBED_VARIANTS in apps/web/src/embed/embed-study-page.ts, or to EMBED_REFUSED_STUDY_VARIANTS in embed-study-page.test.ts with the reason`,
        )
        .join('\n'),
    ).toEqual([]);
    const stale = Object.keys(EMBED_REFUSED_STUDY_VARIANTS).filter(
      (id) => CHAPTER_EMBED_VARIANTS.has(id) || !STUDY_VARIANTS.some((v) => v.id === id),
    );
    expect(
      stale,
      `EMBED_REFUSED_STUDY_VARIANTS names variants the embed now draws or no study holds: ${stale.join(', ')}; delete those lines`,
    ).toEqual([]);
  });

  it('opens on the ply the link names, not always move one', async () => {
    // ?ply=N was parsed but only ever reached the GAME embed, so a study
    // chapter linked to make a point about one move always opened on move
    // one and the reader had to go find it.
    stubFetch(200, { study: { id: 's' }, chapters: [CHAPTER] });
    const root = document.createElement('div');
    document.body.append(root);

    await mountEmbedStudy(root, { studyId: 's', chapterId: 'Ue0EgpS7' }, { startPly: 2 });

    // The card writes the position it is showing as "ply / max".
    expect(root.querySelector('.embed-frame')).not.toBeNull();
    expect(root.textContent).toContain('2 / ');
    root.remove();
  });

  it('says a private or missing study is unavailable rather than looking broken', async () => {
    stubFetch(404, { error: 'not_found' });
    const root = document.createElement('div');
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'c' });
    expect(root.textContent).toContain('not available');
    expect(root.querySelector('.xq-replay')).toBeNull();
  });

  it('handles a chapter that is not in the study', async () => {
    stubFetch(200, { study: { id: 's' }, chapters: [CHAPTER] });
    const root = document.createElement('div');
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'nope' });
    expect(root.textContent).toContain('chapter is not available');
  });

  it('handles a chapter with no moves', async () => {
    stubFetch(200, {
      study: { id: 's' },
      chapters: [{ id: 'empty', name: 'Empty', root: { root: { children: [] } } }],
    });
    const root = document.createElement('div');
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'empty' });
    expect(root.textContent).toContain('no moves');
  });

  it('does not throw when the network fails', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new Error('offline');
    });
    const root = document.createElement('div');
    await expect(mountEmbedStudy(root, { studyId: 's', chapterId: 'c' })).resolves.toBeUndefined();
    expect(root.textContent).toContain('could not be loaded');
  });
});

describe('Gomoku study embeds', () => {
  const empty = `${Array(15).fill('15').join('/')} b`;
  const dealt = `${['B13W', ...Array(6).fill('15'), '7W7', ...Array(6).fill('15'), 'W13B'].join('/')} w`;
  const chapter = (rootFen: string | undefined, moves: string[] = ['a2', 'o14']) => ({
    id: 'Gomoku01',
    name: 'Gomoku position',
    variant: 'gomoku',
    orientation: 'black',
    root: { ...(rootFen === undefined ? {} : { rootFen }), root: chainTree(moves) },
  });
  for (const [name, rootFen, count, firstInk] of [
    ['absent empty', undefined, 0, 'black'],
    ['explicit empty', empty, 0, 'black'],
    ['dealt White-to-move', dealt, 5, 'white'],
  ] as const) {
    it(`steps from the ${name} root, preserving colours and root-relative plies`, async () => {
      const payload = { study: { id: 's' }, chapters: [chapter(rootFen)] };
      const original = JSON.stringify(payload);
      stubFetch(200, payload);
      const root = document.createElement('div');
      document.body.append(root);
      await mountEmbedStudy(root, { studyId: 's', chapterId: 'Gomoku01' });
      expect(root.querySelectorAll('.gomoku-stone')).toHaveLength(count);
      expect(root.querySelector('.embed-card-status')?.textContent).toBe('0 / 2');
      expect(root.querySelectorAll('.gomoku-move-number')).toHaveLength(0);
      expect(root.querySelector('.gomoku-ghost')).toBeNull();
      expect(
        [...root.querySelectorAll('.embed-card-seat-name')].map((el) => el.textContent),
      ).toEqual(['White', 'Black']);
      if (count) {
        expect(root.querySelector('[data-square="a15"] .gomoku-stone--black')).not.toBeNull();
        expect(root.querySelector('[data-square="a1"] .gomoku-stone--white')).not.toBeNull();
      }
      root.querySelector<HTMLButtonElement>('[aria-label="Next move"]')!.click();
      expect(root.querySelector('.embed-card-status')?.textContent).toBe('1 / 2');
      expect(root.querySelector(`[data-square="a2"] .gomoku-stone--${firstInk}`)).not.toBeNull();
      expect(root.querySelector('[data-square="a2"] .gomoku-move-number')?.textContent).toBe('1');
      root.querySelector<HTMLButtonElement>('[aria-label="Next move"]')!.click();
      expect(root.querySelectorAll('.gomoku-stone')).toHaveLength(count + 2);
      expect(root.querySelector('[data-square="o14"] .gomoku-move-number')?.textContent).toBe('2');
      const previous = root.querySelector<HTMLButtonElement>('[aria-label="Previous move"]')!;
      previous.click();
      expect(root.querySelectorAll('.gomoku-stone')).toHaveLength(count + 1);
      previous.click();
      expect(root.querySelectorAll('.gomoku-stone')).toHaveLength(count);
      expect(root.querySelectorAll('.gomoku-move-number')).toHaveLength(0);
      expect(JSON.stringify(payload)).toBe(original);
      root.remove();
    });
  }

  it('shows a chapter glyph on the sheet and beside its stone, and the comment under its move', async () => {
    const annotated = chapter(dealt);
    annotated.root.root = {
      children: [
        {
          uci: 'a2',
          annotations: { glyphs: [4], comments: [{ text: 'White blocks too late.' }] },
          children: [{ uci: 'o14', children: [] }],
        },
      ],
    } as never;
    stubFetch(200, { chapters: [annotated] });
    const root = document.createElement('div');
    document.body.append(root);
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'Gomoku01' });
    expect(root.querySelector('.review-move-list__suffix')?.textContent?.trim()).toBe('??');
    expect(root.querySelector('.review-move-list__note')?.textContent).toBe(
      'White blocks too late.',
    );
    // No badge before the move, one beside a2 on it, none once the next move is shown.
    expect(root.querySelector('.gomoku-glyph')).toBeNull();
    const next = root.querySelector<HTMLButtonElement>('[aria-label="Next move"]')!;
    next.click();
    const badge = root.querySelector('.gomoku-glyph[data-square="a2"]');
    expect(badge?.querySelector('.xq-marker--blunder')).not.toBeNull();
    expect(badge?.textContent).toContain('??');
    next.click();
    expect(root.querySelector('.gomoku-glyph')).toBeNull();
    root.remove();
  });

  it('opens a dealt root without moves and clamps a deep link to the legal prefix', async () => {
    for (const [moves, total] of [
      [[], 0],
      [['a2', 'a2', 'o14'], 1],
    ] as const) {
      stubFetch(200, { chapters: [chapter(dealt, [...moves])] });
      const root = document.createElement('div');
      await mountEmbedStudy(root, { studyId: 's', chapterId: 'Gomoku01' }, { startPly: 99 });
      expect(root.querySelector('.embed-card-status')?.textContent).toBe(
        total ? `${total} / ${total}` : '',
      );
      expect(root.querySelectorAll('.gomoku-stone')).toHaveLength(5 + total);
    }
  });

  it('refuses invalid roots and unknown variants without drawing any board', async () => {
    for (const value of [
      chapter('not a fen'),
      chapter(''),
      { ...chapter(empty), variant: 'future-gomoku' },
    ]) {
      stubFetch(200, { chapters: [value] });
      const root = document.createElement('div');
      await mountEmbedStudy(root, { studyId: 's', chapterId: 'Gomoku01' });
      expect(root.querySelector('svg')).toBeNull();
      expect(root.textContent).toMatch(/position.*invalid|cannot be framed/);
    }
  });
});

describe('jieqi study luck', () => {
  it('fetches offline luck and shows a badge and board die without analysis', async () => {
    const fetcher = vi.fn(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () =>
        url.endsWith('/decisions')
          ? {
              engineId: 'offline',
              source: 'match',
              decisions: [{ ply: 1, mover: 'red', playedWin: 50, realizedWin: 62 }],
            }
          : {
              study: { id: 'study' },
              chapters: [
                {
                  id: 'chapter',
                  name: 'Luck',
                  variant: 'jieqi',
                  hasDecisions: true,
                  root: { rootFen: JIEQI_GAME_18_ROOT, root: chainTree(JIEQI_GAME_18.slice(0, 2)) },
                },
              ],
            },
    }));
    vi.stubGlobal('fetch', fetcher);
    const root = document.createElement('div');
    document.body.append(root);
    await mountEmbedStudy(root, { studyId: 'study', chapterId: 'chapter' }, { startPly: 1 });
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      '/api/studies/study',
      '/api/studies/study/chapters/chapter/decisions',
    ]);
    expect(root.querySelector('.review-move-list__luck')?.textContent).toBe('🎲 +12%');
    expect(root.querySelector('.luck-mark[data-luck-square="i5"]')).not.toBeNull();
    expect(root.querySelector('.review-move-list__suffix')).toBeNull();
    root
      .querySelector<HTMLElement>('.review-move-list__luck')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await vi.waitFor(() => expect(document.querySelector('.luck-card')).not.toBeNull());
    // Ply 0 and the unscored second move carry no die.
    root.querySelector<HTMLButtonElement>('.embed-card-controls button')?.click();
    expect(root.querySelector('.luck-mark')).toBeNull();
    root.querySelector<HTMLButtonElement>('.review-move-list__move[data-ply="2"]')!.click();
    expect(root.querySelector('.luck-mark')).toBeNull();
    root.remove();
  });
});

describe('Fog Xiangqi study embed', () => {
  // Black ignores the attack on its general on ply 10, then Red captures it.
  // Standard xiangqi rejects that continuation; fog has no check rule.
  const moves = 'e4e5 a7a6 e5e6 a6a5 e6e7 a5a4 e7e8 a4a3 e8e9 a3b3 e9e10'.split(' ');
  function chapter(scoreLength?: number): StudyChapterPayload {
    const root = chainTree(moves) as StudyTreeNode;
    root.children![0]!.annotations = {
      glyphs: [1],
      comments: [{ text: 'Advance toward the general.' }],
    };
    return {
      id: 'fog',
      variant: 'dark-xiangqi',
      name: 'General capture',
      root: { root },
      ...(scoreLength === undefined
        ? {}
        : {
            scoreSeries: {
              side: 'red',
              series: [{ name: 'Engine', color: 'a', values: Array(scoreLength).fill(0.6) }],
            },
          }),
    };
  }
  async function mount(payload = chapter(), options = {}) {
    stubFetch(200, { chapters: [payload] });
    const root = document.createElement('div');
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'fog' }, options);
    return root;
  }

  it('renders every ply through the general capture with the whole board by default', async () => {
    const root = await mount();
    expect(root.querySelectorAll('.review-move-list__move[data-ply]')).toHaveLength(moves.length);
    expect(root.querySelectorAll('.xq-piece')).toHaveLength(32);
    expect(root.querySelector('.xq-live-fog')?.children).toHaveLength(0);
    for (let ply = 1; ply <= moves.length; ply++) {
      root.querySelector<HTMLButtonElement>('[aria-label="Next move"]')!.click();
      expect(root.querySelector('.embed-card-status')?.textContent).toBe(
        `${ply} / ${moves.length}`,
      );
    }
    expect(root.querySelector('[aria-label="black general"]')).toBeNull();
    expect(root.querySelector('.embed-card-result')?.textContent).toContain('Red wins');
    root.querySelector<HTMLButtonElement>('[aria-label="Previous move"]')!.click();
    expect(root.querySelector('[aria-label="black general"]')).not.toBeNull();
  });

  it('lists glyphs and comments under their own moves', async () => {
    const root = await mount();
    expect(
      root.querySelector('[data-ply="1"] .review-move-list__suffix')?.textContent?.trim(),
    ).toBe('!');
    expect(
      root.querySelector('.review-move-list__branch[data-at-ply="1"] .review-move-list__note')
        ?.textContent,
    ).toBe('Advance toward the general.');
  });

  it('draws matching scores under the board and synchronizes the chart and stepper', async () => {
    const root = await mount(chapter(moves.length + 1), { startPly: 2 });
    const chart = root.querySelector<HTMLElement>('.embed-score-chart')!;
    expect(chart).not.toBeNull();
    expect(chart.parentElement?.classList.contains('embed-card-board')).toBe(true);
    expect(chart.dataset.ply).toBe('2');
    root.querySelector<HTMLButtonElement>('[aria-label="Next move"]')!.click();
    expect(chart.dataset.ply).toBe('3');
    const plot = chart.querySelector<HTMLElement>('.embed-score-chart__plot')!;
    plot.getBoundingClientRect = () => ({ left: 0, width: 200 }) as DOMRect;
    plot.dispatchEvent(new MouseEvent('click', { clientX: 200, bubbles: true }));
    expect(root.querySelector('.embed-card-status')?.textContent).toBe(
      `${moves.length} / ${moves.length}`,
    );
  });

  it('omits a mismatched score series while still rendering the full replay', async () => {
    const root = await mount(chapter(moves.length));
    expect(root.querySelectorAll('.review-move-list__move[data-ply]')).toHaveLength(moves.length);
    expect(root.querySelector('.embed-score-chart')).toBeNull();
  });

  it('switches Red, Black and whole-board views using the chapter mainline only', async () => {
    const root = await mount(chapter(), { startPly: 2 });
    expect(root.querySelector('.embed-pov')).not.toBeNull();
    const truth = root.querySelector('.embed-board')!.innerHTML;
    for (const pov of ['white', 'black']) {
      root.querySelector<HTMLButtonElement>(`[data-pov="${pov}"]`)!.click();
      expect(root.querySelector('.xq-live-fog')?.children.length).toBeGreaterThan(0);
      expect(root.querySelector('.embed-board')!.innerHTML).not.toBe(truth);
      expect(root.querySelector('.embed-card-status')?.textContent).toBe(`2 / ${moves.length}`);
    }
    root.querySelector<HTMLButtonElement>('[data-pov="truth"]')!.click();
    expect(root.querySelector('.embed-board')!.innerHTML).toBe(truth);
  });
});

describe('shared study embed analysis', () => {
  const banqiRoot = '8/8/8/XX6 r H1s1 0 1 Hs';
  const decisions = [
    {
      ply: 1,
      mover: 'red',
      bestWin: 70,
      playedWin: 50,
      realizedWin: 62,
      playedRank: 2,
      candidates: [
        { move: 'b0b0', win: 70 },
        { move: 'a0a0', win: 50, played: true },
      ],
    },
  ];
  for (const [variant, moves, rootFen] of [
    ['banqi', ['a1a1', 'b1b1'], banqiRoot],
    ['duck-xiangqi', ['b3b5@d9', 'b8b6@a8'], undefined],
    ['xiangqi', ['h3e3', 'h8e8'], undefined],
  ] as const) {
    it(`draws ${variant} scores with board labels, navigation, hidden and stale guards`, async () => {
      const chapter = {
        id: 'chart',
        name: 'Scores',
        variant,
        root: { ...(rootFen ? { rootFen } : {}), root: chainTree(moves) },
        scoreSeries: {
          side: 'red',
          series: [{ name: 'Engine', color: 'a', values: [0.5, 0.6, 0.4] }],
        },
      };
      const root = document.createElement('div');
      document.body.append(root);
      stubFetch(200, { chapters: [chapter] });
      await mountEmbedStudy(root, { studyId: 's', chapterId: 'chart' }, { startPly: 1 });
      const chart = root.querySelector<HTMLElement>('.embed-score-chart')!;
      expect(chart).not.toBeNull();
      expect(chart.parentElement?.classList.contains('embed-card-board')).toBe(true);
      expect(chart.dataset.ply).toBe('1');
      const plot = chart.querySelector<HTMLElement>('.embed-score-chart__plot')!;
      plot.getBoundingClientRect = () => ({ left: 0, width: 200 }) as DOMRect;
      plot.dispatchEvent(new MouseEvent('pointermove', { clientX: 200, bubbles: true }));
      const label = root.querySelector(
        '.review-move-list__move[data-ply="2"] .review-move-list__san',
      )?.textContent;
      expect(label).toBeTruthy();
      expect(chart.querySelector('.review-chart-tip__move')?.textContent).toBe(`1... ${label}`);
      plot.dispatchEvent(new MouseEvent('click', { clientX: 200, bubbles: true }));
      expect(root.querySelector('.embed-card-status')?.textContent).toBe('2 / 2');
      root.querySelector<HTMLButtonElement>('[aria-label="Previous move"]')!.click();
      expect(chart.dataset.ply).toBe('1');
      root.remove();
      for (const [payload, options] of [
        [chapter, { hideSolution: true }],
        [
          {
            ...chapter,
            scoreSeries: {
              side: 'red',
              series: [{ name: 'Stale', color: 'a', values: [0.5, 0.6] }],
            },
          },
          {},
        ],
      ] as const) {
        stubFetch(200, { chapters: [payload] });
        const hidden = document.createElement('div');
        await mountEmbedStudy(hidden, { studyId: 's', chapterId: 'chart' }, options);
        expect(hidden.querySelector('.embed-score-chart')).toBeNull();
      }
    });
  }
  it('reads Banqi study decisions using the finished-game luck card and choice grading', async () => {
    const fetcher = vi.fn(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () =>
        url.endsWith('/decisions')
          ? { engineId: 'offline', source: 'fixture', decisions }
          : {
              chapters: [
                {
                  id: 'luck',
                  variant: 'banqi',
                  hasDecisions: true,
                  root: { rootFen: banqiRoot, root: chainTree(['a1a1', 'b1b1']) },
                },
              ],
            },
    }));
    vi.stubGlobal('fetch', fetcher);
    const root = document.createElement('div');
    document.body.append(root);
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'luck' }, { startPly: 1 });
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      '/api/studies/s',
      '/api/studies/s/chapters/luck/decisions',
    ]);
    expect(root.querySelector('.review-move-list__luck')?.textContent).toBe('🎲 +12%');
    expect(root.querySelector('.review-move-list__suffix')?.textContent).toContain('?');
    expect(root.textContent).toContain('b1 flip was best');
    expect(root.querySelector('.luck-mark[data-luck-square="a1"]')).not.toBeNull();
    root
      .querySelector<HTMLElement>('.review-move-list__luck')!
      .dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
    await vi.waitFor(() => expect(document.querySelector('.luck-card--open')).not.toBeNull());
    expect(
      [...document.querySelectorAll('.luck-card--open')].some((card) =>
        card.textContent?.includes('Horse'),
      ),
    ).toBe(true);
    root.querySelector<HTMLButtonElement>('[aria-label="Previous move"]')!.click();
    expect(root.querySelector('.luck-mark')).toBeNull();
    root.remove();
  });
});

describe('Three Kingdoms study embed', () => {
  const chapter: StudyChapterPayload = {
    id: 'tk',
    name: 'Public flips',
    variant: 'three-kingdoms-banqi',
    hasDecisions: true,
    root: {
      replay: 'three-kingdoms-banqi-public-v1',
      root: {
        children: [
          {
            uci: '@a1:R',
            annotations: { comments: [{ text: 'The first public flip.' }] },
            children: [{ uci: '@b1:s', children: [{ uci: 'a1b1', children: [] }] }],
          },
        ],
      },
    },
    scoreSeries: {
      side: 'red',
      series: [{ name: 'Stored', color: 'a', values: [0.5, 0.62, 0.6, 0.7] }],
    },
  };
  it('renders the server-admitted chapter, stepping masked boards with grades, luck and the shared chart', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url);
      return {
        ok: true,
        status: 200,
        json: async () =>
          url.endsWith('/decisions')
            ? {
                decisions: [
                  {
                    ply: 1,
                    mover: 'red',
                    bestWin: 70,
                    playedWin: 50,
                    realizedWin: 62,
                    playedRank: 2,
                    candidates: [
                      { move: 'b1b1', win: 70 },
                      { move: 'a1a1', win: 50, played: true },
                    ],
                  },
                ],
              }
            : { study: { id: 's' }, chapters: [chapter] },
      };
    });
    const root = document.createElement('div');
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'tk' });
    expect(root.querySelector('.tk-banqi-live-board svg')).not.toBeNull();
    expect(root.querySelector('.embed-note')).toBeNull();
    expect(root.querySelector('.embed-score-chart')?.getAttribute('data-ply')).toBe('0');
    expect(root.textContent).toContain('Blunder. b1 flip was best.');
    expect(root.textContent).toContain('The first public flip.');
    expect(root.querySelector('.review-move-list__luck')).not.toBeNull();
    const initial = root.querySelector('.embed-board')!.innerHTML;
    expect(initial).not.toMatch(/horse|soldier|chariot/);
    root.querySelector<HTMLButtonElement>('[aria-label="Next move"]')!.click();
    expect(root.querySelector('.embed-score-chart')?.getAttribute('data-ply')).toBe('1');
    expect(root.querySelector('.embed-board .xq-marker--blunder')).not.toBeNull();
    root.querySelector<HTMLButtonElement>('[aria-label="Previous move"]')!.click();
    expect(root.querySelector('.embed-board')!.innerHTML).toBe(initial);
    expect(calls).toEqual(['/api/studies/s', '/api/studies/s/chapters/tk/decisions']);
    expect(JSON.stringify(chapter)).not.toMatch(/rootFen|capturedRole|deal|seed|"role"/);
  });
  it('serializes the whole public replay without identities on any covered tile', () => {
    const line = threeKingdomsBanqiStudyLine(chapter);
    const serialized = JSON.stringify(line);
    expect(serialized).not.toMatch(/rootFen|deal|seed|capturedRole/);
    const payload = JSON.parse(serialized);
    expect(payload.views).toHaveLength(4);
    for (const view of payload.views)
      for (const tile of Object.values(view.board))
        if ((tile as { faceDown: boolean }).faceDown) expect(tile).toEqual({ faceDown: true });
    expect(payload.views[0].board.a1).toEqual({ faceDown: true });
    expect(payload.views[1].board.a1).toEqual({ faceDown: false, color: 'red', role: 'chariot' });
    expect(payload.views[1].board.b1).toEqual({ faceDown: true });
    expect(payload.views[2].board.b1).toEqual({ faceDown: false, color: 'black', role: 'soldier' });
  });
  it('replays all 78 recorded plies without exposing any covered identity', () => {
    const fixture = JSON.parse(
      readFileSync('../../packages/game/fixtures/three-kingdoms-banqi-78.json', 'utf8'),
    );
    const moves = fixture.plies.map(
      (ply: { uci: string; revealed?: Parameters<typeof banqiPieceLetter>[0] }) =>
        ply.revealed ? `${ply.uci}:${banqiPieceLetter(ply.revealed)}` : ply.uci,
    );
    const line = threeKingdomsBanqiStudyLine({
      ...chapter,
      root: { replay: 'three-kingdoms-banqi-public-v1', root: chainTree(moves) as StudyTreeNode },
    });
    expect(line.played).toHaveLength(78);
    expect(line.views.at(-1)?.status).toEqual({
      type: 'finished',
      winner: 'black',
      reason: 'score',
    });
    for (const view of JSON.parse(JSON.stringify(line.views)))
      for (const tile of Object.values(view.board))
        if ((tile as { faceDown: boolean }).faceDown) expect(tile).toEqual({ faceDown: true });
  });
  it('refuses unresolved, inconsistent or mixed public/dealt replay roots', () => {
    for (const root of [
      {},
      { replay: 'three-kingdoms-banqi-public-v1', rootFen: 'secret' },
      { replay: 'three-kingdoms-banqi-public-v1', root: { children: [{ uci: 'a1a1' }] } },
      { replay: 'three-kingdoms-banqi-public-v1', root: { children: [{ uci: '@e3:R' }] } },
    ])
      expect(() =>
        threeKingdomsBanqiStudyLine({ ...chapter, root: root as StudyChapterPayload['root'] }),
      ).toThrow();
  });
  it('relies on server refusal and never reads decisions for an unavailable study', async () => {
    const fetcher = vi.fn(async () => ({ ok: false, status: 404 }));
    vi.stubGlobal('fetch', fetcher);
    const root = document.createElement('div');
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'tk' });
    expect(root.textContent).toBe('This study is not available.');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe('Fanfanqi study embed', () => {
  const chapter: StudyChapterPayload = {
    id: 'ffq',
    name: 'Public cannon capture',
    variant: 'ffq-banqi',
    hasDecisions: true,
    tags: { red: 'Alice', black: 'Bob', result: '1-0' },
    root: {
      replay: 'ffq-banqi-public-v1',
      initialRevealed: [
        { color: 'red', role: 'cannon' },
        { color: 'black', role: 'horse' },
        { color: 'red', role: 'soldier' },
        { color: 'black', role: 'advisor' },
      ],
      root: {
        children: [
          {
            uci: 'c1a1x:g',
            annotations: { comments: [{ text: 'The captured general is public.' }] },
            children: [{ uci: '@a0:S', children: [] }],
          },
        ],
      },
    },
    scoreSeries: {
      side: 'red',
      series: [{ name: 'Stored', color: 'a', values: [0.5, 0.62, 0.6] }],
    },
  };
  const row = {
    ply: 1,
    mover: 'red',
    bestWin: 70,
    playedWin: 50,
    realizedWin: 62,
    playedRank: 2,
    candidates: [
      { move: 'b0b0', win: 70 },
      { move: 'c1a1', win: 50, played: true },
    ],
  };
  it('steps HP, grades, notes, pool-mean luck and the chart using only study GETs', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push(url);
      expect(init?.method ?? 'GET').toBe('GET');
      return {
        ok: true,
        status: 200,
        json: async () =>
          url.endsWith('/decisions')
            ? { decisions: [row] }
            : { study: { id: 's' }, chapters: [chapter] },
      };
    });
    const root = document.createElement('div');
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'ffq' });
    expect(root.querySelector('.ffq-banqi-study-board svg')).not.toBeNull();
    expect(root.querySelector('.embed-note')).toBeNull();
    expect(root.textContent).toContain('Blunder. a2 flip was best.');
    expect(root.textContent).toContain('The captured general is public.');
    expect(root.querySelector('.review-move-list__luck')?.textContent).toBe('🎲 +12%');
    expect(root.querySelector('.embed-score-chart')?.getAttribute('data-ply')).toBe('0');
    expect([...root.querySelectorAll('progress')].map((p) => p.value)).toEqual([60, 60]);
    const initial = root.querySelector('.embed-board')!.innerHTML;
    root.querySelector<HTMLButtonElement>('[aria-label="Next move"]')!.click();
    expect(root.querySelector('.embed-score-chart')?.getAttribute('data-ply')).toBe('1');
    expect([...root.querySelectorAll('progress')].map((p) => p.value)).toEqual([30, 60]);
    expect(root.querySelector('.embed-board .xq-marker--blunder')).not.toBeNull();
    // The scored covered capture draws its die on the square it landed on.
    expect(root.querySelectorAll('.embed-board .luck-mark')).toHaveLength(1);
    expect(root.querySelector('.embed-board .luck-mark')?.getAttribute('data-luck-square')).toBe(
      ffqBanqiStudyLine(chapter).played[0]!.to,
    );
    root.querySelector<HTMLButtonElement>('[aria-label="Previous move"]')!.click();
    expect(root.querySelector('.embed-board')!.innerHTML).toBe(initial);
    expect(root.querySelector('.embed-board .luck-mark')).toBeNull();
    expect(calls).toEqual(['/api/studies/s', '/api/studies/s/chapters/ffq/decisions']);
  });
  it('animates a forward step and a flip, never a step back or a jump', async () => {
    stubFetch(200, { study: { id: 's' }, chapters: [{ ...chapter, hasDecisions: false }] });
    const root = document.createElement('div');
    document.body.append(root);
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'ffq' });
    const [capture, flip] = ffqBanqiStudyLine(chapter).played;
    expect(capture!.from).not.toBe(capture!.to);
    expect(flip!.from).toBe(flip!.to);
    // The squares whose pieces a click set animating on the board.
    const animated = (click: () => void): string[] => {
      const proto = Element.prototype as unknown as { animate: (...args: unknown[]) => unknown };
      const original = proto.animate;
      expect(typeof original).toBe('function');
      const squares: string[] = [];
      proto.animate = function (this: Element, ...args: unknown[]) {
        if (this.closest('.ffq-banqi-study-board')) {
          squares.push(
            this.closest('[data-piece-square]')?.getAttribute('data-piece-square') ?? '',
          );
        }
        return original.apply(this, args);
      };
      try {
        click();
      } finally {
        proto.animate = original;
      }
      return squares;
    };
    const button = (label: string) =>
      root.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
    const toEnd = [...root.querySelectorAll<HTMLButtonElement>('.embed-card-menu-item')].find(
      (item) => item.textContent === 'Jump to the end',
    )!;
    // The capture glides onto its square; the flip turns over in place.
    expect(animated(() => button('Next move').click())).toContain(capture!.to);
    expect(animated(() => button('Next move').click())).toContain(flip!.to);
    expect(root.querySelector('.embed-card-status')?.textContent).toBe('2 / 2');
    expect(animated(() => button('Previous move').click())).toEqual([]);
    expect(animated(() => button('Previous move').click())).toEqual([]);
    expect(animated(() => toEnd.click())).toEqual([]);
    expect(root.querySelector('.embed-card-status')?.textContent).toBe('2 / 2');
    root.remove();
  });
  it('keeps hidden solutions free of decisions, grades and score charts', async () => {
    const fetcher = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ chapters: [chapter] }),
    }));
    vi.stubGlobal('fetch', fetcher);
    const root = document.createElement('div');
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'ffq' }, { hideSolution: true });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(root.querySelector('.embed-score-chart')).toBeNull();
    expect(root.querySelector('.review-move-list__luck')).toBeNull();
    expect(root.querySelector('.xq-marker--blunder')).toBeNull();
  });
  it('stops sidelines before flips and covered captures, retaining only the public deterministic prefix', () => {
    const root = structuredClone(chapter.root!);
    root.root!.children!.push({ uci: '@b0:H', children: [] });
    const first = root.root!.children![0]!;
    first.children![0]!.uci = '@d1:h';
    // From ply three the red cannon can capture the covered a3 across a2.
    first.children![0]!.children = [
      {
        uci: '@a0:S',
        children: [
          { uci: '@b0:H', children: [] },
          {
            uci: 'd1c1',
            children: [{ uci: '@b0:H', annotations: { glyphs: [14] }, children: [] }],
          },
        ],
      },
      { uci: 'a1a3x:s', children: [] },
    ];
    const line = ffqBanqiStudyLine({ ...chapter, root });
    expect([...line.lines.keys()]).toEqual([4]);
    expect(line.lines.get(4)?.played).toEqual([{ from: 'b4', to: 'b3' }]);
    expect(line.annotations.lines[4]?.moves).toEqual(['d1c1']);
    expect(line.annotations.lines[4]?.verdict).toBeUndefined();
    expect(line.annotations.lines[1]).toBeUndefined();
    expect(line.annotations.lines[3]).toBeUndefined();
    const host = document.createElement('div');
    const hooks = { onPlyChange: vi.fn() };
    const board = mountFFQBanqiStudyReplay(host, line, null, hooks, 'black');
    board.jumpToLine!(4, 100);
    expect(
      host.querySelectorAll('progress')[0]?.closest('[data-side]')?.getAttribute('data-side'),
    ).toBe('red');
    expect(board.bottomSeat?.()).toBe('second');
    expect(board.moveEntries?.()[3]?.line?.moves).toEqual(line.lines.get(4)?.labels);
    // No decisions, no die, even on the mainline flip.
    board.jumpToPly!(4);
    expect(host.querySelector('.luck-mark')).toBeNull();
    board.destroy();
    expect(host.innerHTML).toBe('');

    // A scored mainline flip draws its die on the flipped tile; its sideline draws none.
    const decisions = ffqBanqiDecisionOverlay({
      decisions: [
        {
          ply: 4,
          mover: 'black',
          bestWin: 70,
          playedWin: 50,
          realizedWin: 62,
          playedRank: 1,
          candidates: [{ move: 'b0b0', win: 50, played: true }],
        },
      ],
    } as Parameters<typeof ffqBanqiDecisionOverlay>[0]);
    const scored = mountFFQBanqiStudyReplay(host, line, decisions, hooks, 'black');
    scored.jumpToPly!(3);
    expect(host.querySelector('.luck-mark')).toBeNull();
    scored.jumpToPly!(4);
    expect(host.querySelectorAll('.luck-mark')).toHaveLength(1);
    expect(host.querySelector('.luck-mark')?.getAttribute('data-luck-square')).toBe(
      line.played[3]!.to,
    );
    scored.jumpToLine!(4, 1);
    expect(host.querySelector('.luck-mark')).toBeNull();
    scored.destroy();
  });
  it('serializes complete chapter and embed payloads identically when remaining covered deal pieces swap; planted leaks fail', () => {
    const deal = createFFQBanqiDeal(800);
    let truth = createFFQBanqiStateFromSetup('test', { deal });
    const moves: FFQBanqiMove[] = [];
    while (truth.status.type === 'playing' && moves.length < 100) {
      const legal = getFFQBanqiLegalMoves(truth);
      const move =
        legal.find((m) => m.from !== m.to && truth.board[m.to]) ??
        legal.find((m) => m.from === m.to) ??
        legal[0]!;
      moves.push(move);
      truth = applyFFQBanqiMove(truth, move);
    }
    expect(truth.status).toEqual({ type: 'finished', winner: 'red', reason: 'hp' });
    expect(truth.captures.some((c) => c.wasFaceDown)).toBe(true);
    const i = truth.board.findIndex((p) => p?.faceDown);
    const j = truth.board.findIndex(
      (p, n) => p?.faceDown && n !== i && JSON.stringify(deal[n]) !== JSON.stringify(deal[i]),
    );
    expect(i).toBeGreaterThanOrEqual(0);
    expect(j).toBeGreaterThanOrEqual(0);
    const other = [...deal];
    [other[i], other[j]] = [other[j]!, other[i]!];
    expect(other).not.toEqual(deal);
    const payload = (setup: typeof deal) => {
      let state = createFFQBanqiStateFromSetup('test', { deal: setup });
      const initialRevealed = FFQ_BANQI_FACE_UP_SQUARES.map((i) => {
        const p = state.board[i]!;
        return { color: p.color, role: p.role };
      });
      const tokens = moves.map((move) => {
        const reveal = ffqBanqiPlyReveal(state, move);
        const token = ffqBanqiReplayMoveToUci({
          ...move,
          ...(reveal.revealed ? { revealed: reveal.revealed as FFQBanqiReplayIdentity } : {}),
          ...(reveal.capturedHidden
            ? { capturedHidden: reveal.capturedHidden as FFQBanqiReplayIdentity }
            : {}),
        });
        state = applyFFQBanqiMove(state, move);
        return token;
      });
      const publicChapter = {
        ...chapter,
        root: {
          replay: 'ffq-banqi-public-v1' as const,
          initialRevealed,
          root: chainTree(tokens) as StudyTreeNode,
        },
      };
      const line = ffqBanqiStudyLine(publicChapter);
      const host = document.createElement('div');
      const board = mountFFQBanqiStudyReplay(host, line, null, { onPlyChange: () => {} }, 'red');
      const frames = line.views.map((_, ply) => {
        board.jumpToPly!(ply);
        return host.innerHTML;
      });
      const entries = board.moveEntries?.();
      board.destroy();
      return {
        chapter: publicChapter,
        decisions: [row],
        embed: { ...line, lines: [...line.lines], entries, frames },
      };
    };
    const check = (a: unknown, b: unknown) => {
      const serialized = JSON.stringify(a);
      expect(serialized).toBe(JSON.stringify(b));
      expect(serialized).not.toMatch(/rootFen|deal|seed|capturedHidden/);
      JSON.parse(serialized, (_key, value) => {
        if (value?.faceDown) expect(value).toEqual({ faceDown: true });
        return value;
      });
    };
    const a = payload(deal),
      b = payload(other);
    check(a, b);
    expect(a.embed.views.at(-1)?.captured).toContainEqual({ owner: 'black', role: 'general' });
    expect(a.embed.views.at(-1)?.status.type).toBe('finished');
    expect(a.embed.hp.at(-1)?.black).toBeLessThanOrEqual(0);
    const leak = (value: typeof a, setup: typeof deal) => ({ ...value, hiddenPiece: setup[i] });
    expect(() => check(leak(a, deal), leak(b, other))).toThrow();
    const covered = Object.keys(a.embed.views[0]!.board).find(
      (s) => a.embed.views[0]!.board[s as BanqiSquare]?.faceDown,
    )!;
    const planted = structuredClone(a);
    Object.assign(planted.embed.views[0]!.board[covered as BanqiSquare]!, { role: 'general' });
    expect(() => check(planted, planted)).toThrow();
  });
  it('refuses unknown, unresolved, dealt or structurally leaking roots', async () => {
    for (const root of [
      {},
      { ...chapter.root, replay: 'unknown' },
      { ...chapter.root, rootFen: 'secret' },
      { ...chapter.root, hiddenRole: 'general' },
      { ...chapter.root, root: { children: [{ uci: 'c1a1', children: [] }] } },
      { ...chapter.root, root: { children: [{ uci: '@c1:R', children: [] }] } },
    ]) {
      expect(() =>
        ffqBanqiStudyLine({ ...chapter, root: root as StudyChapterPayload['root'] }),
      ).toThrow();
    }
    stubFetch(200, { chapters: [{ ...chapter, root: {} }] });
    const host = document.createElement('div');
    await mountEmbedStudy(host, { studyId: 's', chapterId: 'ffq' });
    expect(host.textContent).toBe('This chapter has no valid position to show.');
  });
});

it('Flip Jungle rules-game embed draws its chart, stored grades and a luck die for every flip', async () => {
  const plans = resolve(
    dirname(fileURLToPath(import.meta.url)),
    '../../../../scripts/variant-lab/rules-page-games/plans',
  );
  const plan = JSON.parse(readFileSync(resolve(plans, 'jungle-flip.plan.json'), 'utf8'));
  const luck = JSON.parse(readFileSync(resolve(plans, 'jungle-flip.luck.json'), 'utf8'));
  const { tree, ...chapterSpec } = plan.create.chapter;
  const chapter = { ...chapterSpec, id: 'vUJ3Yodx', root: tree, hasDecisions: true };
  // Plant a stored grade as well: this strong self-play game may earn no marks.
  chapter.root.root.children[0].annotations = { glyphs: [2] };
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (path: string) => {
    calls.push(path);
    return {
      ok: true,
      status: 200,
      json: async () => (path.endsWith('/decisions') ? luck : { chapters: [chapter] }),
    };
  });
  const root = document.createElement('div');
  document.body.append(root);
  await mountEmbedStudy(root, { studyId: '7d1IkHPE', chapterId: chapter.id });
  expect(calls).toEqual([
    '/api/studies/7d1IkHPE',
    '/api/studies/7d1IkHPE/chapters/vUJ3Yodx/decisions',
  ]);
  expect(root.querySelector('.embed-score-chart')).not.toBeNull();
  expect(root.querySelectorAll('.review-move-list__move[data-ply]')).toHaveLength(55);
  expect(root.querySelectorAll('.review-move-list__luck')).toHaveLength(16);
  expect(root.querySelector('.review-move-list__move[data-ply="1"]')?.textContent).toContain('?');
  expect(root.querySelectorAll('.review-move-list__note').length).toBeGreaterThan(0);
  root.querySelector<HTMLButtonElement>('[aria-label="Next move"]')!.click();
  expect(root.querySelector('.luck-mark[data-luck-square="d3"]')).not.toBeNull();
  const board = root.querySelector('.embed-board')!.innerHTML;
  expect(board).not.toContain(chapter.root.rootFen.split(' ').at(-1));
  root.remove();
  calls.length = 0;
  const hidden = document.createElement('div');
  await mountEmbedStudy(
    hidden,
    { studyId: '7d1IkHPE', chapterId: chapter.id },
    { hideSolution: true },
  );
  expect(calls).toEqual(['/api/studies/7d1IkHPE']);
  expect(hidden.querySelector('.review-move-list__luck')).toBeNull();
  expect(hidden.querySelector('.embed-score-chart')).toBeNull();
});

describe('Chinese Checkers study embed (#1232)', () => {
  // The opening of the rules-page showcase game (scripts/data/chinese-checkers-study.json):
  // Red's ?! and Blue's ? graded, a sideline off Red's hop chain g2-c6, and
  // the analysis arrow on the position before it.
  const ccChapter = {
    id: 'Cchk1234',
    name: 'Level 7 wins in 68 moves',
    orientation: 'red',
    variant: 'chinese-checkers',
    tags: { red: 'Level 6', black: 'Level 7', event: 'Showcase', result: '0-1' },
    scoreSeries: {
      side: 'red',
      series: [{ name: 'Analysis', color: 'a', values: [0.5, 0.48, 0.5, 0.46, 0.47] }],
    },
    root: {
      root: {
        children: [
          {
            uci: 'e4-d5',
            annotations: { glyphs: [6] },
            children: [
              {
                uci: 'c10-d9',
                annotations: {
                  glyphs: [2],
                  shapes: [{ kind: 'arrow', brush: 'green', orig: 'g2', dest: 'c6' }],
                },
                children: [
                  { uci: 'g2-c6', children: [{ uci: 'a12-e8' }] },
                  { uci: 'e3-c5', annotations: { comments: [{ text: 'The other route.' }] } },
                ],
              },
            ],
          },
        ],
      },
    },
  };

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('refuses the chapter by name while the build flag is off', async () => {
    vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', '');
    stubFetch(200, { study: { id: 's' }, chapters: [ccChapter] });
    const root = document.createElement('div');
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'Cchk1234' });
    expect(root.textContent).toBe('A chinese-checkers game cannot be framed yet.');
    expect(root.querySelector('svg')).toBeNull();
  });

  it('draws the chapter on the Chinese Checkers board with both sides graded', async () => {
    vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'true');
    stubFetch(200, { study: { id: 's' }, chapters: [ccChapter] });
    const root = document.createElement('div');
    document.body.append(root);
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'Cchk1234' });

    expect(root.querySelector('.embed-board svg.cc-board')).not.toBeNull();
    const seats = Array.from(root.querySelectorAll<HTMLElement>('.embed-card-seat'));
    expect(seats.map((s) => s.querySelector('.embed-card-seat-name')?.textContent)).toEqual([
      'Level 7',
      'Level 6',
    ]);
    expect(seats.map((s) => s.querySelector('.embed-seat-disc')?.className)).toEqual([
      'embed-seat-disc seat-disc seat-disc--blue',
      'embed-seat-disc seat-disc seat-disc--red',
    ]);
    expect(root.querySelector('.embed-card-result')?.textContent).toBe('Blue wins');
    const moves = Array.from(root.querySelectorAll('.review-move-list__move')).map((el) =>
      el.textContent?.replace(/\s+/g, ''),
    );
    // The sheet's "…" resumes Blue's move after the sideline.
    expect(moves).toEqual(['e4-d5?!', 'c10-d9?', 'g2-c6', '…', 'a12-e8']);
    // The sideline off move 3 is on the sheet and steps on the board.
    const lineMove = root.querySelector<HTMLButtonElement>('.review-move-list__line-move');
    expect(lineMove?.textContent).toBe('e3-c5');

    // Step to the position after Blue's move: the analysis arrow traces the
    // hop chain g2-c6; one more step draws that chain as the last move.
    root.querySelector<HTMLButtonElement>('[data-ply="2"]')!.click();
    expect(root.querySelector('.cc-arrows .cc-arrow-chain')).not.toBeNull();
    // Blue's c10-d9 was a step: a last-move trace with no hop dots.
    expect(root.querySelectorAll('.cc-last-hop')).toHaveLength(0);
    root.querySelector<HTMLButtonElement>('[data-ply="3"]')!.click();
    expect(root.querySelectorAll('.cc-last-hop').length).toBeGreaterThan(0);
    expect(root.querySelector('.cc-arrows')).toBeNull();
    lineMove!.click();
    expect(root.querySelector('.cc-last-from')).not.toBeNull();
    // Red's chances, with Blue's lead in Blue's ink.
    expect(root.querySelector('.advantage-chart__area--blue')).not.toBeNull();
    root.remove();
  });

  it('turns the board for a chapter oriented to Blue', async () => {
    vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'true');
    stubFetch(200, { study: { id: 's' }, chapters: [{ ...ccChapter, orientation: 'black' }] });
    const root = document.createElement('div');
    document.body.append(root);
    await mountEmbedStudy(root, { studyId: 's', chapterId: 'Cchk1234' });
    const seats = Array.from(root.querySelectorAll<HTMLElement>('.embed-card-seat'));
    // Blue's seat sits under the board.
    expect(seats.map((s) => s.querySelector('.embed-card-seat-name')?.textContent)).toEqual([
      'Level 6',
      'Level 7',
    ]);
    root.remove();
  });
});
