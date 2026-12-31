import { expect, test } from 'vitest';
import { chapterAnnotations } from './study-chapter-annotations.js';
import { type StudyChapterPayload, studyChapterToReplaySpec } from './study-chapter-spec.js';

const chapter: StudyChapterPayload = {
  id: 'tree',
  root: {
    root: {
      children: [
        { uci: 'h3e3' },
        {
          uci: 'b1c3',
          annotations: { comments: [{ text: 'Develop the horse' }] },
          children: [
            { uci: 'h10g8', annotations: { glyphs: [16] } },
            {
              uci: 'b10c8',
              children: [
                { uci: 'h3e3', annotations: { glyphs: [10] } },
                { uci: 'h1g3' }, // Fourth level must be omitted.
              ],
            },
          ],
        },
        { uci: 'h1g3' },
      ],
    },
  },
};

test('keeps every sibling and reply with 1-based replacement plies, capped at three levels', () => {
  const result = chapterAnnotations(chapter);
  expect(result.branches?.[1]).toEqual([
    {
      moves: ['b1c3', 'h10g8'],
      verdict: '±',
      note: 'Develop the horse',
      replies: { 2: [{ moves: ['b10c8', 'h3e3'], verdict: '=' }] },
    },
    { moves: ['h1g3'] },
  ]);
  expect(studyChapterToReplaySpec(chapter)?.annotations?.byPly[1]?.branches).toEqual([
    {
      line: 'b0c2 h9g7',
      lineEval: '±',
      note: 'Develop the horse',
      replies: { 2: [{ line: 'b9c7 h2e2', lineEval: '=' }] },
    },
    { line: 'h0g2' },
  ]);
});

test('one sideline retains the exact legacy shared and xiangqi output', () => {
  const single: StudyChapterPayload = {
    id: 'single',
    root: {
      root: {
        children: [
          { uci: 'h3e3' },
          {
            uci: 'b1c3',
            annotations: { comments: [{ text: 'Horse' }] },
            children: [{ uci: 'h10g8', annotations: { glyphs: [16] } }],
          },
        ],
      },
    },
  };
  expect(chapterAnnotations(single)).toEqual({
    moves: ['h3e3'],
    glyphs: {},
    notes: {},
    assessments: {},
    shapes: {},
    lines: { 1: { moves: ['b1c3', 'h10g8'], verdict: '±', note: 'Horse' } },
  });
  expect(studyChapterToReplaySpec(single)?.annotations?.byPly).toEqual({
    1: { line: 'b0c2 h9g7', lineEval: '±', lineNote: 'Horse' },
  });
});

/** One faulted reply, with the shapes drawn on the position it was played in. */
function faulted(uci: string, nag: number, shapes: object[]): StudyChapterPayload {
  return {
    id: 'faulted',
    root: {
      root: {
        children: [
          {
            uci: 'h3e3',
            annotations: { shapes } as never,
            children: [{ uci, annotations: { glyphs: [nag] } }],
          },
        ],
      },
    },
  };
}

test('draws a faulted move faded under the better move, in its verdict colour', () => {
  const green = { orig: 'h10', dest: 'g8', brush: 'green' };
  for (const [nag, brush] of [
    [6, 'played-inaccuracy'],
    [2, 'played-mistake'],
    [4, 'played-blunder'],
  ] as const) {
    expect(chapterAnnotations(faulted('b10c8', nag, [green])).shapes[1]).toEqual([
      { orig: 'b10', dest: 'c8', brush },
      green,
    ]);
  }
});

test('leaves the drawing alone when there is nothing to set the played move against', () => {
  const green = { orig: 'h10', dest: 'g8', brush: 'green' };
  const ring = { orig: 'h10', brush: 'green' };
  // A good move, no better move drawn, the move itself already drawn, a drop.
  expect(chapterAnnotations(faulted('b10c8', 1, [green])).shapes[1]).toEqual([green]);
  expect(chapterAnnotations(faulted('b10c8', 4, [])).shapes[1]).toBeUndefined();
  expect(chapterAnnotations(faulted('b10c8', 4, [ring])).shapes[1]).toEqual([ring]);
  expect(chapterAnnotations(faulted('h10g8', 4, [green])).shapes[1]).toEqual([green]);
  expect(chapterAnnotations(faulted('N@c8', 4, [green])).shapes[1]).toEqual([green]);
});

/** One faulted move after an opening one, with sidelines from its position. */
function withSidelines(
  variant: string,
  opening: string,
  played: string,
  sidelines: { uci: string; nag?: number }[],
  shapes: object[] = [],
): StudyChapterPayload {
  return {
    id: 'sideline',
    variant,
    root: {
      root: {
        children: [
          {
            uci: opening,
            annotations: { shapes } as never,
            children: [
              { uci: played, annotations: { glyphs: [4] } },
              ...sidelines.map(({ uci, nag }) => ({
                uci,
                ...(nag ? { annotations: { glyphs: [nag] } } : {}),
              })),
            ],
          },
        ],
      },
    },
  };
}
const drawnAt1 = (...args: Parameters<typeof withSidelines>) =>
  chapterAnnotations(withSidelines(...args)).shapes[1];

test("a faulted move with no arrow drawn is set against its sideline's first move", () => {
  const pair = [
    { orig: 'b10', dest: 'c8', brush: 'played-blunder' },
    { orig: 'h10', dest: 'g8', brush: 'green' },
  ];
  expect(drawnAt1('xiangqi', 'h3e3', 'b10c8', [{ uci: 'h10g8' }])).toEqual(pair);
  // The first of several, and beside a ring the author drew.
  expect(drawnAt1('xiangqi', 'h3e3', 'b10c8', [{ uci: 'h10g8' }, { uci: 'b8e8' }])).toEqual(pair);
  const ring = { orig: 'e7', brush: 'red' };
  expect(drawnAt1('xiangqi', 'h3e3', 'b10c8', [{ uci: 'h10g8' }], [ring])).toEqual([
    pair[0],
    ring,
    pair[1],
  ]);
  // Chinese checkers writes its two holes with a hyphen.
  expect(drawnAt1('chinese-checkers', 'e4-d5', 'b11-b9', [{ uci: 'd10-f6' }])).toEqual([
    { orig: 'b11', dest: 'b9', brush: 'played-blunder' },
    { orig: 'd10', dest: 'f6', brush: 'green' },
  ]);
});

test("a hand-drawn better move keeps the chapter's own arrow, with no second one", () => {
  const blue = { orig: 'b8', dest: 'e8', brush: 'blue' };
  expect(drawnAt1('xiangqi', 'h3e3', 'b10c8', [{ uci: 'h10g8' }], [blue])).toEqual([
    { orig: 'b10', dest: 'c8', brush: 'played-blunder' },
    blue,
  ]);
});

test('a sideline that is no better move draws nothing', () => {
  // The move played, a drop, a flip, and a move the chapter faults as well.
  for (const sideline of [
    { uci: 'b10c8' },
    { uci: 'N@c8' },
    { uci: 'c8c8' },
    { uci: 'h10g8', nag: 2 },
  ]) {
    expect(drawnAt1('xiangqi', 'h3e3', 'b10c8', [sideline]), sideline.uci).toBeUndefined();
  }
  // Duck chapters: their board draws the sideline's move, with the duck's square.
  expect(drawnAt1('duck-xiangqi', 'b3e3@e6', 'b8e8@d6', [{ uci: 'h8h5@e5' }])).toBeUndefined();
});

test('a faulted flip has no arrow of its own beside the better move', () => {
  expect(drawnAt1('banqi', 'a1a1', 'd2d2', [{ uci: 'h4g4' }])).toEqual([
    { orig: 'h4', dest: 'g4', brush: 'green' },
  ]);
});

test('on a point board both moves are rings', () => {
  const played = { orig: 'g5', brush: 'played-blunder' };
  expect(drawnAt1('gomoku', 'h8', 'g5', [{ uci: 'l9' }])).toEqual([
    played,
    { orig: 'l9', brush: 'green' },
  ]);
  // The author already ringed the better point.
  const ring = { orig: 'l9', brush: 'orange' };
  expect(drawnAt1('gomoku', 'h8', 'g5', [{ uci: 'l9' }], [ring])).toEqual([played, ring]);
  expect(drawnAt1('gomoku', 'h8', 'g5', [{ uci: 'g5' }])).toBeUndefined();
  // A Go pass has no point, played or preferred.
  expect(drawnAt1('go', 'E5', 'pass', [{ uci: 'C3' }])).toEqual([{ orig: 'C3', brush: 'green' }]);
  expect(drawnAt1('go', 'E5', 'D5', [{ uci: 'pass' }])).toBeUndefined();
});
