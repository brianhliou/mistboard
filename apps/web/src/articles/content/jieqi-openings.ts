import { JIEQI_RULES_THUMBNAIL, JIEQI_START_ROW, JIEQI_TESTED_OPENINGS } from '../diagrams.js';
import type { Article } from '../types.js';
import runJson from './jieqi-openings-run.json' with { type: 'json' };

// Rewritten 2026-12-29. The first version (2026-09-04) reported what strong players
// believe; this one sets those beliefs beside 69,594 engine games.
//
// Every measured number in the prose is read from jieqi-openings-run.json, built by
// docs-private analysis/jieqi-openings-2026-12/article_data.py from the raw games.
// jieqi-openings.test.ts checks the claims the words make about those numbers.

type Role = 'soldier' | 'chariot' | 'cannon' | 'horse' | 'elephant' | 'advisor';
const O = runJson.openings;
const MORE = runJson.moreThinking;
const score = (v: number[]): string => `${v[0]!.toFixed(1)}%`;
const games = runJson.games.toLocaleString('en-US');
const ROLES: [Role, string, string][] = [
  ['soldier', 'Soldier', '33%'],
  ['chariot', 'Chariot', '13%'],
  ['cannon', 'Cannon', '13%'],
  ['horse', 'Horse', '13%'],
  ['elephant', 'Elephant', '13%'],
  ['advisor', 'Advisor', '13%'],
];
const RANKED: [string, string, keyof typeof O][] = [
  ['Edge soldier, a4-a5', 'Poor. An edge horse is stuck.', 'edgeSoldier'],
  ['Soldier push, c4-c5', 'Standard. No bad reveal.', 'soldierPush'],
  ['Elephant, c1-e3', 'Not on the list', 'elephant'],
  ['Central soldier, e4-e5', 'Risky. Exposed in the middle.', 'centralSoldier'],
  ['Horse, h1-g3', 'Not on the list', 'horse'],
  ['Crossed cannon, h3-h7', 'Good on a soldier, bad on a horse.', 'crossedCannon'],
  ['Cannon capture, b3-b10', 'Losing, when both cannons do it.', 'cannonCapture'],
];

export const jieqiOpeningsArticle: Article = {
  slug: 'jieqi-openings',
  kind: 'article',
  publisher: 'mistboard',
  game: 'jieqi',
  boardFamily: 'xiangqi',
  title: `Jieqi Openings, Tested on ${games} Engine Games`,
  cardTitle: 'Jieqi Openings, Tested',
  seoTitle: 'Jieqi Openings: The Best First Move, Tested',
  summary: `Seven jieqi first moves, played out by two strong engines over ${games} games and set beside the ranking experienced Chinese players give.`,
  showSummaryOnPage: false,
  status: 'published',
  publishedAt: '2026-09-04',
  updatedAt: '2027-01-02',
  updateNote:
    'Added a second run of the top two first moves, with four times the thinking. The edge soldier still leads.',
  audience:
    'Jieqi and xiangqi players who want to know what the first move is worth, and English speakers who cannot read the Chinese discussions.',
  thumbnail: { kind: 'svg', svg: JIEQI_RULES_THUMBNAIL },
  tldr: [
    `The edge soldier move scored best for Red, ${score(O.edgeSoldier.both)}. The soldier push that strong players recommend came second with ${score(O.soldierPush.both)}.`,
    `Capturing with a cannon on move one scored worst, ${score(O.cannonCapture.both)}.`,
    `The piece that turns up matters more than the move. After the edge soldier move Red scored ${score(O.edgeSoldier.flip.chariot)} with a chariot and ${score(O.edgeSoldier.flip.advisor)} with an advisor.`,
    'Two engines played these games against themselves, so the scores may not carry over to games between people.',
  ],
  intro: [
    {
      kind: 'paragraph',
      text: 'Jieqi has no opening book. Chinese players have argued for years over a ranking of five first moves. We found no published games that test it.',
    },
    {
      kind: 'paragraph',
      text: `We had two strong jieqi engines, [AB-JChess and jqe](/blog/ab-jchess-vs-jqe), play out seven first moves on about 5,000 shuffles each, ${games} games in all. The players’ favorite held up, and so did their warning about the cannons. But a move they put near the bottom came out on top.`,
    },
    {
      kind: 'raw-svg',
      svg: JIEQI_START_ROW,
      caption:
        'Every piece but the two generals starts face-down and shuffled. Neither player knows their own.',
    },
  ],
  sections: [
    {
      heading: 'A first move is also a lottery ticket',
      blocks: [
        {
          kind: 'paragraph',
          text: 'A face-down piece moves as the piece that belongs on its point. On a cannon point it moves and captures like a cannon, once. Then it turns over and plays as itself. The [rules page](/rules/jieqi) has the rest.',
        },
        {
          kind: 'paragraph',
          text: 'So the first move spends one of those single uses and draws a piece at random. Strong players rank openings by both: how much the point was worth while the piece was hidden, and how bad the worst draw is.',
        },
      ],
    },
    {
      heading: 'The edge soldier comes first',
      blocks: [
        {
          kind: 'raw-svg',
          svg: JIEQI_TESTED_OPENINGS,
          caption: 'The seven first moves, from Red’s side. The long arrow is the cannon capture.',
        },
        {
          kind: 'table',
          wrap: true,
          headers: ['First move', 'What players say', 'AB-JChess', 'jqe'],
          highlightRows: [0],
          rows: RANKED.map(([move, verdict, key]) => [
            move,
            verdict,
            score(O[key].abj),
            score(O[key].jqe),
          ]),
        },
        {
          kind: 'paragraph',
          text: `The last two columns are Red’s score with each engine playing both sides, counting a draw as half. Each is good to about ${O.edgeSoldier.abj[1]!.toFixed(1)} points either way. The verdicts come from a player with more than four hundred games, writing in the largest jieqi thread on Zhihu.`,
        },
        {
          kind: 'paragraph',
          text: `Players mark the edge soldier down because a horse that turns up there is stuck on the side of the board. When a horse did turn up there, Red still scored ${score(O.edgeSoldier.flip.horse)}.`,
        },
        {
          kind: 'paragraph',
          text: `Its lead over the soldier push is small: ${O.edgeSoldier.gapToPush.both[0]!.toFixed(1)} points, give or take ${O.edgeSoldier.gapToPush.both[1]!.toFixed(1)}. We replayed the top two on ${MORE.deals.toLocaleString('en-US')} of the same shuffles with four times the thinking, and the edge soldier still led by ${MORE.edgeSoldierGapToPush.both[0]!.toFixed(1)} points, give or take ${MORE.edgeSoldierGapToPush.both[1]!.toFixed(1)}. With AB-JChess alone the two are too close to separate. Either move is a sound choice, and both beat the crossed cannon with both engines.`,
        },
      ],
    },
    {
      heading: 'Soldier push or crossed cannon',
      blocks: [
        {
          kind: 'paragraph',
          text: 'One highly rated player went further and compared the top two on the list for every piece that could turn up. Their verdict was the soldier push every time except on an advisor.',
        },
        {
          kind: 'table',
          compact: true,
          wrap: true,
          headers: ['What turns up', 'Odds', 'Soldier push', 'Crossed cannon'],
          rows: ROLES.map(([role, label, odds]) => [
            label,
            odds,
            score(O.soldierPush.flip[role]),
            score(O.crossedCannon.flip[role]),
          ]),
        },
        {
          kind: 'paragraph',
          text: 'That is a good call for something worked out by hand. The push is clearly better with a chariot, a cannon or a horse, and the advisor really is the exception. The engines disagree on one point: with a soldier, the likeliest draw, the two moves come out level. The elephant leans toward the push, within the margin of error.',
        },
      ],
    },
    {
      heading: 'Why the cannon capture fails',
      blocks: [
        {
          kind: 'paragraph',
          text: `A cannon point can jump the black cannon on move one and take the piece on the horse point behind it. The piece that lands on b10 now stands next to Black’s chariot point. If it turns up as a chariot, Black takes it at once. That happened in every one of those games, and Red scored ${score(O.cannonCapture.flip.chariot)}.`,
        },
        {
          kind: 'paragraph',
          text: `If a soldier turns up, Red has little to lose and scored ${score(O.cannonCapture.flip.soldier)}. With any other piece Red came out level or a little behind. We tested one capture, while the players’ warning is about doing it with both cannons.`,
        },
      ],
    },
    {
      heading: 'The draw matters more than the move',
      blocks: [
        {
          kind: 'paragraph',
          text: `The best and worst openings are ${(O.edgeSoldier.both[0]! - O.cannonCapture.both[0]!).toFixed(1)} points apart. The best and worst draws after the edge soldier move are ${(O.edgeSoldier.flip.chariot[0]! - O.edgeSoldier.flip.advisor[0]!).toFixed(1)} apart.`,
        },
        {
          kind: 'table',
          compact: true,
          wrap: true,
          headers: ['Red turns up', 'Red’s score', 'AB-JChess replies', 'jqe replies'],
          rows: ROLES.map(([role, label]) => [
            label,
            score(O.edgeSoldier.flip[role]),
            O.edgeSoldier.replies[role].abj.move,
            O.edgeSoldier.replies[role].jqe.move,
          ]),
        },
        {
          kind: 'paragraph',
          text: 'Black’s reply depends on what Red turned up. Against a soldier or an advisor both engines push the far edge soldier, and against a cannon both play b10-a8, which blocks its line to the chariot point. They part ways only on the chariot.',
        },
        {
          kind: 'paragraph',
          text: `Black’s own first draw can cancel Red’s start. When Black turned up a chariot, Red’s score after the edge soldier move fell to ${score(runJson.blackFlipAfterEdgeSoldier.chariot)}. When it was an advisor, Red scored ${score(runJson.blackFlipAfterEdgeSoldier.advisor)}.`,
        },
        {
          kind: 'paragraph',
          text: `Players also have advice for Black when the soldier push turns up a chariot: develop a horse and race for a chariot of your own. Both engines pushed the central soldier instead, ${O.soldierPush.replies.chariot.abj.move}, every time. Neither found a cure. Red scored ${score(O.soldierPush.flip.chariot)}.`,
        },
      ],
    },
    {
      heading: 'Advice we did not test',
      blocks: [
        {
          kind: 'paragraph',
          text: 'Two more beliefs from the same players are worth knowing, with no games behind them here. A chariot is worth about two cannons, because no fixed guard stands in front of a jieqi general. And once three of your chariots, horses or cannons are out and active, stop turning pieces over and attack, since a quiet flip hands your opponent a free move.',
        },
      ],
    },
    {
      heading: 'How far to trust this',
      blocks: [
        {
          kind: 'paragraph',
          text: `Each engine played both sides at ${runJson.nodesPerMove.toLocaleString('en-US')} positions a move, and every opening was played on the same shuffles. An engine at that setting gives the same reply to the same position every time, so a quiet opening met one defense for each piece that turned up. A better defense could change the order, most easily at the top, where the gaps are small.`,
        },
        {
          kind: 'paragraph',
          text: 'Engines also never tire or run short of time, and people do. A move that needs careful play for a long time may do worse on a five-minute clock.',
        },
      ],
    },
    {
      heading: 'Sources',
      blocks: [
        {
          kind: 'paragraph',
          text: 'The players’ ranking, the piece-by-piece comparison and the advice for Black come from [What do you make of Tiantian Xiangqi’s jieqi mode?](https://www.zhihu.com/question/53501615), the largest jieqi discussion we have found. The piece values come from [Notes on Jieqi, Part 1](https://zhuanlan.zhihu.com/p/347466882). Both are in Chinese.',
        },
        {
          kind: 'paragraph',
          text: 'The engines are [AB-JChess](https://github.com/lxsgx23/AB-JChess) by Huorongrong and Laoxu (Kouza), in its October 31, 2026 release, and [jqe](https://github.com/devinokeefe/jieqi). Both are open source.',
        },
        {
          kind: 'cta',
          buttons: [
            { label: 'Play Jieqi', href: '/?play=computer&gameSpecId=jieqi', emphasis: 'primary' },
            { label: 'AB-JChess vs jqe', href: '/blog/ab-jchess-vs-jqe', emphasis: 'secondary' },
          ],
        },
      ],
    },
  ],
};
