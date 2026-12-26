import type { Locale } from '../../i18n/locale.js';
import type { XiangqiReplaySpec } from '../../xiangqi-replay.js';
import { textCard } from '../text-card.js';
import type { Article } from '../types.js';

// DRAFT. The final of the 2026 Taiwan Champion tournament (fourth edition),
// Chen Kuo Hsin against Zhuang Wen-ru, six games on 2026-08-31. The moves are
// the ones in the study, read from videos; the channels are credited in the
// source note. Turning points are Pikafish's (pikafish.ref, CC0 net) at 5M nodes
// for every position and 20M for the ones a sentence rests on.
// No notation or percentages in the prose: the board carries the moves.
// Each diagram's startPly is the position after that ply.
//
// Sources, all read 2026-12-25:
// - Ten invited eight-dan players, fourth edition, 29 to 31 August, Keelung:
//   https://www.lifetoutiao.news/351703/ (2026-08-23).
// - A third title brings ninth dan; Chen holds two:
//   the Yahoo News Taiwan report of 2026-08-20 linked in the intro.
// - Two points a win: https://twpowernews.com/news_pagein.php?iType=1010&n_id=252313
//   (2023). First to seven, faster games after a level six, 30 minutes plus 10
//   seconds, and the 2025 semifinal: https://focusnews.com.tw/2025/09/663364/.
//   Both describe earlier editions. The 2026 time control is on the videos, and
//   the running scores in their titles fit two points a win.
// Left out because no source settles it: the 2026 prize as paid, and whether the
// ninth dan was awarded. Game 3's video starts after the opening, so its move
// numbers are not the game's and the prose uses none of them.

const STUDY = 'rsTsFsvB';
const EVENT = '2026 Taiwan Champion final';

const GAME_2: XiangqiReplaySpec = {
  iccs: 'h2e2 h9g7 h0g2 b9c7 i0h0 i9h9 c3c4 g6g5 b0c2 b7b3 c2d4 b3g3 a0b0 a9b9 b2b6 g5g4 f0e1 h7h4 e3e4 h9h5 g2e3 g7f5 d4c2 f5e3 c2e3 g4f4 e4e5 e6e5 h0h4 h5h4 e3f5 c9e7 f5h4 f4g4 h4i6 b9b8 b0b3 e5e4 g0i2 g3e3 i2g4 b8g8 g4i2 f9e8 b6b4 g8g3 b3d3 g3i3 i6g7 i3h3 e0f0 h3f3 e2f2 f3g3 g7f5 e3f3 f0e0 g3h3 b4e4 c7e6 d3d6 e6f4 d6g6 g9i7 g6h6 f3f5 h6f6 f5f2 f6f4 h3h0 e1f0 f2b2 i2g4 h0h6 e4e1 b2b8 g4e2 i7g9 f4f3 b8a8 f3g3 h6f6 e1b1 e8f9 b1b9 e7c9 g3g9 a8a3 g9g3 a3a5 g3e3 f9e8 e2g0 f6f8 e3e6 e9f9 d0e1 f8f5 e6e8 a5a0 e1d0 f5d5 f0e1 d5g5 e8d8 g5g0 e1f0 g0f0 e0e1 f0d0 d8d9 d0d9 b9d9 c9a7 d9a9 a0a5',
  red: 'Chen Kuo Hsin',
  black: 'Zhuang Wen-ru',
  event: EVENT,
  resultText: '1/2-1/2',
};

const GAME_4: XiangqiReplaySpec = {
  iccs: 'g0e2 h9g7 g3g4 c6c5 h0g2 b9c7 b0a2 g9e7 a0a1 a9a8 b2c2 a8f8 a1b1 b7a7 c3c4 f8f5 f0e1 g6g5 g4g5 f5g5 a2c3 c5c4 c3e4 g5b5 b1c1 e6e5 c2c7 e5e4 c7g7 a7g7 e3e4 c4d4 g2e3 d4e4 e3g4 g7g5 h2h4 h7h8 h4e4 h8e8 e4d4 e8g8 d4e4 g8e8 e4e8 f9e8 c1c6 a6a5 c6a6 i6i5',
  red: 'Zhuang Wen-ru',
  black: 'Chen Kuo Hsin',
  event: EVENT,
  resultText: '1/2-1/2',
};

const GAME_6: XiangqiReplaySpec = {
  iccs: 'h2e2 h9g7 g3g4 c6c5 h0g2 i9h9 i0h0 b9c7 b2c2 a6a5 a0a1 c7b5 b0a2 c9e7 a1d1 a9a6 h0h6 h7i7 h6h9 g7h9 e3e4 b5a3 c2c1 a5a4 g2h4 b7b4 h4g6 i7g7 d1h1 h9i7 c1g1 c5c4 e4e5 i7g6 g1g6 e6e5 g6g9 f9e8 e2e7 e8d7 h1h7 g7g8 g4g5 c4d4 h7h8 g8g7 g5g6 g7g0 g9g0 a6g6 g0i0 g6e6 h8h9 e9e8 e7g7 d4d3 h9h5 e8d8 g7g8 b4e4 g8i8 e4e3 a2c1 a3c2 h5h8 d7e8 i0g0 d8d7 h8h7 e8f7 h7f7 e6e7 g0g7 d3d2 g7e7 e3e7 f0e1 d2d1 e0f0 d1c1 f7f2',
  red: 'Chen Kuo Hsin',
  black: 'Zhuang Wen-ru',
  event: EVENT,
  resultText: '1-0',
};

const THUMB = (locale: Locale): string =>
  textCard(
    {
      palette: 'xiangqi',
      eyebrow: 'XIANGQI',
      lead: 'TAIWAN CHAMPION',
      tagline: 'THE FINAL IN SIX GAMES',
      footer: 'KEELUNG 2026',
      ariaLabel: 'A card reading Taiwan Champion, the final in six games, Keelung 2026',
    },
    locale,
  );

const game = (label: string, chapter: string): string => `[${label}](/study/${STUDY}/${chapter})`;
const video = (label: string, id: string): string =>
  `[${label}](https://www.youtube.com/watch?v=${id})`;

type Tone = 'good' | 'bad' | 'neutral';
const WON: Tone = 'good';
const DREW: Tone = 'neutral';
// One row per game, from Chen's side of the board: [game, Chen's colour, points
// after the game (Chen first), result, tone]. The tone colours the last cell.
const GAMES: [string, string, string, string, Tone][] = [
  [game('Game 1', 'fyb2SvkL'), 'Black', '1-1', 'Draw', DREW],
  [game('Game 2', 'XcuVeirP'), 'Red', '2-2', 'Draw', DREW],
  [game('Game 3', 'AdPe3sFF'), 'Red', '3-3', 'Draw', DREW],
  [game('Game 4', 'NYSAFG7O'), 'Black', '4-4', 'Draw', DREW],
  [game('Game 5', '5DkxNQBm'), 'Black', '5-5', 'Draw', DREW],
  [game('Game 6', 'lH4zKlgx'), 'Red', '7-5', 'Won', WON],
];

export const taiwanChampion2026FinalArticle: Article = {
  slug: 'taiwan-champion-2026-final',
  kind: 'article',
  publisher: 'mistboard',
  game: 'xiangqi',
  boardFamily: 'xiangqi',
  homeRow: 'deep-dives',
  title: 'How Chen Kuo Hsin won the 2026 Taiwan Champion final',
  cardTitle: 'Taiwan Champion 2026',
  seoTitle: '2026 Taiwan Champion xiangqi final: all six games',
  summary:
    'Chen Kuo Hsin and Zhuang Wen-ru drew five games in one day, and Chen won the sixth and the 2026 Taiwan Champion title. All six games, with the moves that decided them.',
  showSummaryOnPage: false,
  status: 'draft',
  updatedAt: '2026-12-26',
  contactNote: true,
  thumbnail: { kind: 'svg', svg: THUMB },
  audience:
    'English-speaking xiangqi and chess players who want to know how the 2026 Taiwan Champion final was won, and which of its six games to look at.',
  readNext: ['meng-fanrui-2026-national-title'],
  tldr: [
    'Chen Kuo Hsin beat Zhuang Wen-ru in the sixth game of the final, after five draws on the same day.',
    'In five of the six games one player had a real chance to win. Four of those chances were lost.',
    'Chen was winning game two for 20 moves, until one chariot move gave it back.',
  ],
  intro: [
    {
      kind: 'paragraph',
      text: 'Taiwan Champion is a xiangqi tournament for ten invited players, held this year for the fourth time. The last two play a match of up to six games for the title. A chess player will know the idea from the world championship, which is also settled by a match.',
    },
    {
      kind: 'paragraph',
      text: "This year that match was Chen Kuo Hsin against Zhuang Wen-ru, played on 31 August in Keelung, in the north of Taiwan. For Chen it was a chance at a third title. Under the event's rules a third title brings promotion to ninth dan, the highest grade, [a newspaper wrote before it began](https://tw.news.yahoo.com/%E8%B1%A1%E6%A3%8B%E6%A3%8B%E7%8E%8B%E8%B3%BD-%E4%B9%9D%E6%AE%B5%E6%A3%8B%E7%8E%8B%E7%88%AD%E9%9C%B8%E6%88%B0-123900621.html).",
    },
    {
      kind: 'paragraph',
      text: 'Zhuang had already stopped Chen once. A year earlier they met in the semifinal of the same event, and [Zhuang won three games in a row](https://focusnews.com.tw/2025/09/663364/).',
    },
  ],
  sections: [
    {
      heading: 'How the final works',
      blocks: [
        {
          kind: 'list',
          items: [
            'Each player has Red three times. Red moves first, like White in chess.',
            'Each player gets **30 minutes** a game, plus 10 seconds a move.',
            'A win is worth **two points** and a draw is worth one.',
            'The first to **seven points** is champion. If six games leave it level, they play faster games until someone wins.',
          ],
        },
      ],
    },
    {
      heading: 'The six games',
      blocks: [
        {
          kind: 'table',
          headers: ['Game', 'Chen had', 'Score', 'Result'],
          rows: GAMES.map(([g, colour, score, result]) => [g, colour, score, result]),
          rowTones: GAMES.map((row) => row[4]),
          sideColumn: { column: 1, sides: GAMES.map((row) => (row[1] === 'Red' ? 'red' : 'black')) },
          compact: true,
        },
        {
          kind: 'paragraph',
          text: "The score is in points, with Chen's first. After five draws it was 5-5, so a win in game six would end the match and a draw would send it to faster games. Each game in the table opens in a study, where you can play through it with an engine's analysis.",
        },
        {
          kind: 'paragraph',
          text: 'The table makes the first five games look quiet. Game one was. In each of the next four, one player got a real chance to win and did not take it.',
        },
      ],
    },
    {
      heading: 'Game two: Chen lets a win go',
      blocks: [
        {
          kind: 'paragraph',
          text: 'Chen had Red. Zhuang made two mistakes in a row, on moves 11 and 12, and from there Chen was winning. By move 17 Chen was a cannon up for two pawns. On move 33 it was still a won game.',
        },
        {
          kind: 'paragraph',
          text: "The board below is the position before that move. Chen moved the chariot one point to the right, offering to trade it for Zhuang's. Zhuang took a horse with the cannon instead. Chen could not take the cannon back without losing the chariot.",
        },
        {
          kind: 'xq-replay',
          study: `${STUDY}/XcuVeirP`,
          spec: { ...GAME_2, startPly: 64, perspective: 'red' },
          caption: "Game 2. Chen has Red. The position before Red's 33rd move.",
        },
        {
          kind: 'paragraph',
          text: 'The engine finds that every other reply loses for Zhuang. This one made the game level, and it was drawn 25 moves later.',
        },
      ],
    },
    {
      heading: "Games three to five: Zhuang's chances",
      blocks: [
        {
          kind: 'paragraph',
          text: `After that it was Zhuang who had the chances, one in each of the next three games. In ${game('game three', 'AdPe3sFF')} Zhuang was clearly better soon after the opening, and then two moves with the same soldier let Chen level it.`,
        },
        {
          kind: 'paragraph',
          text: "Game four turned on a single moment, the one on the board below. Chen's chariot has just offered a trade. The engine takes the trade or jumps the horse forward, and either way Zhuang is clearly better. Zhuang moved the chariot aside instead, and the game was level again.",
        },
        {
          kind: 'xq-replay',
          study: `${STUDY}/NYSAFG7O`,
          spec: { ...GAME_4, startPly: 24, perspective: 'red' },
          caption: "Game 4. Zhuang has Red. The position before Red's 13th move.",
        },
        {
          kind: 'paragraph',
          text: `${game('Game five', '5DkxNQBm')} went the same way. Chen slipped on move 16, Zhuang's next move let the chance go, and the game was drawn.`,
        },
      ],
    },
    {
      heading: 'Game six: the chance that was taken',
      blocks: [
        {
          kind: 'paragraph',
          text: 'Game six was close to level for 16 moves. Then Zhuang took a horse with a horse, and Chen took back. It looks like an even trade. The engine takes a pawn with a cannon instead, and stays level. After the trade Chen had the better position for the rest of the game.',
        },
        {
          kind: 'xq-replay',
          study: `${STUDY}/lH4zKlgx`,
          spec: { ...GAME_6, startPly: 33, perspective: 'red' },
          caption: "Game 6. Zhuang has Black. The position before Black's 17th move.",
        },
        {
          kind: 'paragraph',
          text: "Zhuang still had two ways back. On move 26 Chen moved a cannon to the corner and most of the lead was gone, but Zhuang's reply gave it back at once.",
        },
        {
          kind: 'paragraph',
          text: "Two moves later Chen's other cannon went wrong as well, and the board below is where that led. The engine finds a cannon move here for Zhuang, and with it a draw is the likely result. Zhuang moved the general one point to the side instead, and after that the engine finds no defence.",
        },
        {
          kind: 'xq-replay',
          study: `${STUDY}/lH4zKlgx`,
          spec: { ...GAME_6, startPly: 57, perspective: 'red' },
          caption: "Game 6. Zhuang has Black. The position before Black's 29th move.",
        },
        {
          kind: 'paragraph',
          text: "Zhuang played on until Chen's 41st move and then resigned.",
        },
      ],
    },
    {
      heading: 'What the six games show',
      blocks: [
        {
          kind: 'paragraph',
          text: "Zhuang had chances in three games and Chen in two. Zhuang's in games four and five lasted a single move. Chen's in game two lasted 20 moves and still got away. In game six Chen let the lead shrink twice more, and this time Zhuang did not find the way back.",
        },
        {
          kind: 'paragraph',
          text: "By that newspaper's count this is Chen's third title, the one that brings ninth dan. We have not found a report of the promotion, so we can't say whether it has been made.",
        },
        {
          kind: 'note',
          label: 'Where the games come from',
          text: `The moves were read by Mistboard from videos on two YouTube channels. 愛昱 (Ai Yu) filmed ${video('game 1', '5di4DbAk6ZY')}. 北辰胤 (Beichen Yin) filmed games ${video('2', 'GWyuQtmTHEM')}, ${video('3', 'HLiPXafLqR4')}, ${video('4', 'q57jY1nQHa8')}, ${video('5', 'KA6FZ1W7DCE')} and ${video('6', 'E3qzh2LLSqg')}. The opening of game 2 comes from [unchange's commentary](https://www.youtube.com/watch?v=XzQbShIxi28). The video of game 3 starts after the opening, so its record does too. The rules of the final are from reports on earlier editions, and the running score in this year's videos fits them. The analysis in the study is from the Pikafish engine.`,
        },
        {
          kind: 'cta',
          buttons: [
            { label: 'Open the study', href: `/study/${STUDY}`, emphasis: 'primary' },
            { label: 'Learn the rules', href: '/rules/xiangqi', emphasis: 'secondary' },
          ],
          layout: 'single-row',
        },
      ],
    },
  ],
};
