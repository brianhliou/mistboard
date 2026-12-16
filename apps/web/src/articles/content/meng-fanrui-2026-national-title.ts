import type { Locale } from '../../i18n/locale.js';
import type { XiangqiReplaySpec } from '../../xiangqi-replay.js';
import { textCard } from '../text-card.js';
import type { Article } from '../types.js';

// DRAFT. Meng Fanrui's 17 knockout games at the 2026 National Xiangqi
// Individual Championship. Records from 01xq.com; turning points are Pikafish's
// (pikafish.ref, CC0 net), read from the pass behind the study
// (scripts/variant-lab/rules-page-games/meng-knockout-2026.ts) and re-checked
// at 20M nodes. Written to docs-private/content/tournament-deep-dive-guide.md:
// no notation or percentages in the prose, the board carries the moves.
// The study (K27g8rzT) was applied on prod 2026-12-02; the ids are prod's.
// A note on the diagrams: // each diagram's startPly is the position after that ply.
// Before publishing, link a direct source for: Meng's age (18), Hebei's first
// individual title in 35 years (ifeng 11-28, sport.gov.cn 12-01), top seed
// (Sohu round of 16 report). Which games were rapid or blitz is read from the
// format (games 3 and 4 rapid, game 5 blitz); no source labels a single game.
// Left out until a source settles them: who had red in round of 16 game 1
// (01xq and Sohu disagree; the table follows 01xq), how round of 16 game 2
// ended, the long-game time control, and any ruling in final game 2.

const STUDY = 'K27g8rzT';
const EVENT = '2026 National Xiangqi Individual Championship';

const R16_2: XiangqiReplaySpec = {
  iccs: 'h2e2 h9g7 h0g2 i9h9 g3g4 c6c5 i0h0 b9c7 b0a2 a6a5 b2c2 c7b5 a0a1 a5a4 g2f4 c9e7 a3a4 a9a4 f4e6 h7i7 h0h9 g7h9 a1h1 h9g7 e6c5 g7e8 c5e4 e8c7 c2c1 a4d4 h1h6 c7d5 h6g6 d4d1 c3c4 b5a3 c4c5 d5f4 g6f6 f4g2 c5c6 b7b2 e4d6 d1c1 e2f2 i7i8 f0e1 c1c5 f6f8 c5c6 d6f5 d9e8 f8i8 b2b8 i8i9 g2i3 g0e2 b8c8 g4g5 i3g4 f2g2 a3c2 e3e4 g4e3 g2g3 c6h6 a2c3 e3g2 i9g9 h6h0 e2g0 g2e1 d0e1 h0g0 e1f0 g0g3 f5g3 e7g9 c0a2 e9d9 f0e1 g9e7 g5h5 e7c5 c3a4 c2b4 a4b6 c8c7 a2c4 b4c6 g3f5 c5e7 f5d6 c7d7 e4e5 c6d4 d6e4 d7d8 e5d5 d4c2 d5d6 c2e3 c4e2 e3g2 b6c8 g2f4 e2g4 e7g9 c8a7 e8f7 a7b5 d8e8 b5c7 d9e9 c7d5 f4g2 g4e2 e8e2 e1f2 e2a2 d6e6 a2a8 e4g5 f7e8 g5h7 g9i7 e6e7 e9d9 h7f6 a8c8 h5h6 g2h4 f2e1 d9e9 d5c7 i6i5 e1f2 e9d9 f2e1 d9e9 e1f2 e9d9 f6d5 h4f5 h6g6 f5d6 g6f6 d9d8 d5f4 d6e4 f4e6 d8d9 f6g6 i7g5 e7e8 f9e8 c7e8 d9e9 e8g9 e4f2 e0d0 g5e7 g9f7 e9e8 e6c7 e8f8 f7e5 c8d8 e5c6 f2d3 d0e0 d8e8 e0d0 e7c5 g6f6 e8c8 c7e6 f8e8 f6f7 i5i4 d0e0 d3c1 e0e1 c1d3 e1f1 d3b4 e6c7 e8d8 c6e5 d8d9 c7e6 b4a6 f7f8 c8d8',
  red: 'Meng Fanrui',
  black: 'Lu Weitao',
  event: EVENT,
  resultText: '1-0',
};

const R16_5: XiangqiReplaySpec = {
  iccs: 'h2e2 h9g7 g3g4 i9h9 h0g2 h7i7 b0c2 b9a7 i0i2 a9a8 b2a2 a8d8 a0b0 b7c7 i2h2 h9h2 e2h2 d8d5 b0b4 g6g5 g2f4 d5f5 h2f2 f5e5 f4e6 g7e6 f2e2 e5f5 e2e6 c7c3 c0e2 f5e5 b4e4 e5e4 e3e4 g5g4 e2g4 a6a5 e4e5 a7b5 e5d5 b5d4 c2e3 e9e8 a2e2 e8f8 e6f6 i7e7 e2e7 c9e7 g4e2 c3i3 e3g4 i3f3 e2c4 f3f4 g0e2 f8e8 f6d6 d4f3 g4f6 e8d8 d6i6 f4i4 f0e1 i4i3 i6i8 i3a3 d5d6 f3e5 c4a2 a5a4 i8i4 e5f7 i4e4 d9e8 e4d4 e8d7 d6d7 d8e8 d4e4 e7c9 e4e3 a4b4 e0f0 b4b3 e3e4 a3a6 f6d5 f7d6 e4e6 a6a5 e6c6 e8e9 d5b6 a5c5 c6c8 f9e8 c8a8 d6f5 b6c8 e9f9 d7d8 c5c7 d8e8',
  red: 'Meng Fanrui',
  black: 'Lu Weitao',
  event: EVENT,
  resultText: '1-0',
};

const QF_3: XiangqiReplaySpec = {
  iccs: 'h2e2 h9g7 h0g2 i9h9 g3g4 h7i7 c3c4 c6c5 c4c5 h9h5 c5c6 c9e7 c0a2 h5c5 b0d1 c5c6 e3e4 b9d8 g2e3 b7c7 e2e1 a9b9 i0i2 b9b3 b2g2 d8f7 g2g3 b3b5 d1b2 e6e5 e4e5 f7e5 b2c4 c7c4 a2c4 f9e8 a0a2 e5c4 a2c2 b5c5 e3c4 c5c4 c2c4 c6c4 g3b3 c4b4 b3c3 g7e6 i2f2 e6c5 c3h3 i7h7 f2f3 b4g4 g0e2 g4g2 f3e3 g2f2 e1b1 f2f4 e3c3 f4b4 b1c1 b4e4 c1c5 e4e2 f0e1 e7c5 c3g3 e2h2 i3i4 h7g7 g3c3 h2h0 e1f0 g7e7 e0e1 h0h1 e1e2 g6g5 h3i3 h1h6 c3c5 h6e6 e2d2 e7d7 i3b3 e8f9',
  red: 'Cao Yanlei',
  black: 'Meng Fanrui',
  event: EVENT,
  resultText: '0-1',
};

const SF_2: XiangqiReplaySpec = {
  iccs: 'h2e2 h9g7 h0g2 i9h9 i0h0 b9c7 g3g4 c6c5 b0a2 a9a8 b2b6 c7b5 a0a1 a8f8 a3a4 f9e8 b6g6 f8f5 h0h1 g9e7 a1f1 f5f1 h1f1 h7h3 f1f3 b5c7 a2b4 b7b5 e2c2 h3h2 c0e2 h9h6 g6a6 c7a6 a4a5 e6e5 c2a2 b5b7 a5a6 b7b5 f3f4 h2h3 c3c4 c5c4 f4c4 h6a6 g4g5 a6h6 g2f4 b5g5 b4c6 g7f5 a2a6 h6h4 a6a9 g5g8 c6e7 f5e7 c4c9 e8d7 c9c8 d9e8 c8c6 e8f9 f4e6 h4h6 c6c9 e9e8 e6g7 e8d8 c9e9 d7e8 a9f9 h6g6 e9e8 d8d7 g7e6',
  red: 'Meng Fanrui',
  black: 'Cheng Yudong',
  event: EVENT,
  resultText: '1-0',
};

const FINAL_1: XiangqiReplaySpec = {
  iccs: 'c3c4 b7c7 h2e2 c9e7 c0a2 g6g5 h0g2 h9g7 b2d2 i9h9 b0d1 b9a7 a0b0 d9e8 d1f2 a9d9 d0e1 d9d5 i0h0 g5g4 g3g4 g7h5 g2h4 h9h8 h0h3 h7f7 h3f3 h8h6 h4g2 h5f6 g2f4 d5d4 e2e6 f6g4 f2d3 g4h2 f3f2 d4f4 f2f4 h6e6 e3e4 h2g0 b0b3 f7h7 f4h4 e6e4 h4e4 h7h0 e1d0 g0f2 e0e1 f2e4 d2e2 h0h7 d3e5 e7c9 e5f7 e9d9 f7g9 h7e7 e2e7 c9e7 b3e3 e4g5 e3e7 c7d7 e1e0 a7c8 e7e5 g5f3 e5e6 d7e7 f0e1 f3g5 e6e5 g5h3 a2c0 h3f2 e0f0 f2g4 e5e6',
  red: 'Wang Yubo',
  black: 'Meng Fanrui',
  event: EVENT,
  resultText: '1-0',
};

const FINAL_2: XiangqiReplaySpec = {
  iccs: 'h2e2 h9g7 h0g2 i9h9 i0h0 b9c7 g3g4 c6c5 b0a2 c9e7 b2b6 g6g5 g4g5 e7g5 b6b1 b7b2 g2f4 h7h2 b1g1 g5e7 a0a1 a9b9 a1f1 b9b8 f4g6 h2g2 h0h9 g2g0 f0e1 g7h9 e0f0 f9e8 g1h1 b8b4 h1h7 b4g4 h7c7 g0g6 f1f5 e8f7 e2e6 d9e8 f5f7 e9d9 e6e8 g4g0 f0f1 b2b1 e1d2 d9d8 e8e9 g9i7 e9b9 g0g1 f1f0 g1g0 f0f1 g0g1 f1f0 g1g0 f0f1 g6g8 f7f9 g0g1 f1f0 g1g0 f0f1 g0g1 f1f0 g1h1 b9h9 h1h0 f0f1 h0h1 f1f0 h1h0 f0f1 g8g0 c7i7',
  red: 'Meng Fanrui',
  black: 'Wang Yubo',
  event: EVENT,
  resultText: '1-0',
};

const FINAL_4: XiangqiReplaySpec = {
  iccs: 'h2e2 h9g7 h0g2 i9h9 i0h0 g6g5 h0h6 b9c7 c3c4 h7i7 h6g6 i7i8 b0c2 d9e8 b2a2 a9b9 a0b0 i8g8 g6f6 g7h5 b0b6 g5g4 f6g6 h5g7 g6f6 g4g3 g2e1 g9e7 c2d4 h9h4 d4e6 b7a7 b6b9 c7b9 e6f4 a7a3 a2a6 b9a7 f6f8 g8g9 e1c2 a3c3 c2a3 g3f3 g0i2 f3e3 e2a2 c3d3 f4d5 h4h5 d5e3 h5e5 a3c2 d3c3 d0e1 e5a5 a6b6 c3c0 a2a1 c0a0 b6b7 g7e6 f8f5 c6c5 b7b4 c5c4 a1a7 a5a7 e3c4 a7b7 f5a5 a0c0 c4d6 b7b6 d6e4 e6c5 e4d2 g9g5 a5a3 c0b0 d2f3 b0b3 f3g5',
  red: 'Wang Yubo',
  black: 'Meng Fanrui',
  event: EVENT,
  resultText: '1/2-1/2',
};

const game = (label: string, chapter: string): string => `[${label}](/study/${STUDY}/${chapter})`;

type Tone = 'good' | 'bad' | 'neutral';
const WON: Tone = 'good';
const LOST: Tone = 'bad';
const DREW: Tone = 'neutral';
// One row per game, from Meng's side of the board: [game, opponent, Meng's
// colour, result, tone].
const GAMES: [string, string, string, string, Tone][] = [
  [game('Round of 32, game 1', 'tLUv4tS4'), 'Yang Hui', 'Black', 'Won', WON],
  [game('Round of 32, game 2', 'TKBfVNiB'), 'Yang Hui', 'Red', 'Won', WON],
  [game('Round of 16, game 1', 'pDjDuj9f'), 'Lu Weitao', 'Black', 'Lost', LOST],
  [game('Round of 16, game 2', 'wRm4vfaA'), 'Lu Weitao', 'Red', 'Won', WON],
  [game('Round of 16, game 3 (rapid)', 'zVtQ5PBj'), 'Lu Weitao', 'Black', 'Draw', DREW],
  [game('Round of 16, game 4 (rapid)', 'rZKen5pE'), 'Lu Weitao', 'Red', 'Draw', DREW],
  [game('Round of 16, game 5 (blitz)', '20H67BoQ'), 'Lu Weitao', 'Red', 'Won', WON],
  [game('Quarterfinal, game 1', 'tFumKFGV'), 'Cao Yanlei', 'Red', 'Draw', DREW],
  [game('Quarterfinal, game 2', '0lKvApow'), 'Cao Yanlei', 'Black', 'Draw', DREW],
  [game('Quarterfinal, game 3 (rapid)', 'JJtqXNEH'), 'Cao Yanlei', 'Black', 'Won', WON],
  [game('Quarterfinal, game 4 (rapid)', 't3hWWXyp'), 'Cao Yanlei', 'Red', 'Won', WON],
  [game('Semifinal, game 1', 'GLDF5qz8'), 'Cheng Yudong', 'Black', 'Draw', DREW],
  [game('Semifinal, game 2', 'XrZ5msr8'), 'Cheng Yudong', 'Red', 'Won', WON],
  [game('Final, game 1', 'vRILaVn5'), 'Wang Yubo', 'Black', 'Lost', LOST],
  [game('Final, game 2', 'i89YqBxm'), 'Wang Yubo', 'Red', 'Won', WON],
  [game('Final, game 3 (rapid)', 'vhkcttwA'), 'Wang Yubo', 'Red', 'Won', WON],
  [game('Final, game 4 (rapid)', 'EjhH9yk2'), 'Wang Yubo', 'Black', 'Draw', DREW],
];

// The same text card as the champions and world-title articles: the three are
// about titles, and the photo stays on his player page.
const THUMBNAIL = (locale?: Locale): string =>
  textCard(
    {
      palette: 'xiangqi',
      eyebrow: 'XIANGQI',
      lead: 'NATIONAL TITLE',
      tagline: 'MENG FANRUI, 18',
      footer: 'CHANGCHUN 2026',
      ariaLabel: 'A card reading National title, Meng Fanrui, 18, Changchun 2026',
    },
    locale,
  );

export const mengFanrui2026NationalTitleArticle: Article = {
  slug: 'meng-fanrui-2026-national-title',
  kind: 'article',
  publisher: 'mistboard',
  game: 'xiangqi',
  boardFamily: 'xiangqi',
  homeRow: 'deep-dives',
  title: "How Meng Fanrui, 18, won China's national xiangqi title",
  cardTitle: 'How Meng Fanrui won the title',
  seoTitle: 'Meng Fanrui, 2026 national xiangqi champion: his 17 games',
  summary:
    "Meng Fanrui won China's 2026 national xiangqi championship at 18. Twice he lost the first game of a match and had to win the next. All 17 of his knockout games, with the moves that decided them.",
  showSummaryOnPage: false,
  status: 'published',
  publishedAt: '2026-12-04',
  contactNote: true,
  thumbnail: { kind: 'svg', svg: THUMBNAIL },
  audience:
    "English-speaking xiangqi and chess players who want to know who the new Chinese champion is, why the title matters, and which of his games to look at.",
  readNext: ['meng-fanrui'],
  tldr: [
    "Meng Fanrui, 18, won China's national individual championship, a title played for since 1956.",
    'Twice he lost the first game of a match and had to win the next one or go home. He won both.',
    'One of his five matches came down to a single five-minute game.',
  ],
  intro: [
    {
      kind: 'paragraph',
      text: "China's national individual championship is the oldest big title in xiangqi. It has been played since 1956, and [the list of its winners](/blog/xiangqi-champions) is close to a list of the best players the game has had. For a chess player, the nearest thing is the old Soviet championship: a national title in the country where most of the strongest players live.",
    },
    {
      kind: 'paragraph',
      text: 'This year it was played in Changchun from 21 to 29 November, and an 18-year-old won it. Meng Fanrui came in as [the top seed](https://sohu.com/a/1106358630_123021616). His province, Hebei, had not had a champion in 35 years.',
    },
    {
      kind: 'paragraph',
      text: 'He did not win it easily. Twice he was one game from going home.',
    },
  ],
  sections: [
    {
      heading: 'How the knockout works',
      blocks: [
        {
          kind: 'paragraph',
          text: 'The last stage is a knockout of 32 players, the same idea as the chess World Cup. Players are paired off, each pair plays a short match, and the loser is out. Win five matches and you are champion.',
        },
        {
          kind: 'list',
          items: [
            'A match starts with **two long games**. Each player has Red once. Red moves first, like White in chess.',
            'If the score is 1-1, they play **two rapid games**: 10 minutes each, plus 5 seconds a move.',
            'If it is still level, **one blitz game** decides it: 5 minutes each, plus 3 seconds a move.',
          ],
        },
        {
          kind: 'paragraph',
          text: 'A whole match is played in one day. So a player who loses the first long game has a few hours to win the second, or the tournament is over for him.',
        },
      ],
    },
    {
      heading: 'His 17 games',
      blocks: [
        {
          kind: 'table',
          headers: ['Game', 'Opponent', 'Meng had', 'Result'],
          rows: GAMES.map(([g, opponent, colour, result]) => [g, opponent, colour, result]),
          rowTones: GAMES.map((row) => row[4]),
          sideColumn: { column: 2, sides: GAMES.map((row) => (row[2] === 'Red' ? 'red' : 'black')) },
          compact: true,
        },
        {
          kind: 'paragraph',
          text: 'Nine wins, six draws and two losses. Both losses were the first game of a match. Each game in the table opens in a study, where you can play through it with engine marks.',
        },
      ],
    },
    {
      heading: 'Round of 16: one loss from going out',
      blocks: [
        {
          kind: 'paragraph',
          text: `Lu Weitao plays on the same Hebei team as Meng, and he won ${game('their first game', 'pDjDuj9f')}. It was level for 25 moves. Then Meng went wrong. Lu let him back to a level game twice, and both times Meng went wrong again. He lost in 42 moves, and now he had to win the second game.`,
        },
        {
          kind: 'paragraph',
          text: 'That second game lasted 97 moves, the longest of the 17. For a long stretch it was an ending that Lu could have drawn, and a draw would have put him through. The engine finds four moments, all between moves 69 and 80, where the right move holds. Lu missed each of them. The board below starts just after the last one. From here Meng is winning.',
        },
        {
          kind: 'xq-replay',
          study: `${STUDY}/wRm4vfaA`,
          spec: { ...R16_2, startPly: 160, perspective: 'red' },
          caption: "Round of 16, game 2. Meng has Red. The position after Black's 80th move.",
        },
        {
          kind: 'paragraph',
          text: 'The match was now 1-1. Both rapid games were drawn, so it went to the blitz game: five minutes each for a place in the quarterfinals.',
        },
        {
          kind: 'paragraph',
          text: 'It was close for 48 moves. Then Lu made one advisor move that lost the game. Meng got his reply wrong and gave Lu a way back, Lu did not see it, and three moves later it was over.',
        },
        {
          kind: 'xq-replay',
          study: `${STUDY}/20H67BoQ`,
          spec: { ...R16_5, startPly: 97, perspective: 'red' },
          caption: "Round of 16, game 5, the blitz game. Meng has Red. The position before Black's 49th move.",
        },
      ],
    },
    {
      heading: 'Quarterfinal and semifinal: six games, no losses',
      blocks: [
        {
          kind: 'paragraph',
          text: 'The next two matches were calmer, and Meng was never behind in either. Cao Yanlei drew both long games with him, so the quarterfinal went to rapid games.',
        },
        {
          kind: 'paragraph',
          text: 'The first rapid game was level for 22 moves. Then Cao went wrong twice in three moves, first with a cannon and then with a chariot, and Meng, with Black, did not let him back. Meng won the second rapid game as well.',
        },
        {
          kind: 'xq-replay',
          study: `${STUDY}/JJtqXNEH`,
          spec: { ...QF_3, startPly: 44, perspective: 'black' },
          caption: "Quarterfinal, game 3, a rapid game. Meng has Black. The position before Red's 23rd move.",
        },
        {
          kind: 'paragraph',
          text: 'In the semifinal Cheng Yudong drew the first game. The second was not smooth. Meng got a winning position on move 26 and gave most of it back with his next move. The game stayed close to level for ten more moves. Then Cheng moved a chariot one step sideways, and the engine finds no defence after it. Meng was in the final.',
        },
        {
          kind: 'xq-replay',
          study: `${STUDY}/XrZ5msr8`,
          spec: { ...SF_2, startPly: 73, perspective: 'red' },
          caption: "Semifinal, game 2. Meng has Red. The position before Black's 37th move.",
        },
      ],
    },
    {
      heading: 'The final: behind again',
      blocks: [
        {
          kind: 'paragraph',
          text: 'Wang Yubo won the first game, and this time Meng was in trouble early. Two of his moves, the 10th and the 12th, took him from a level game to a nearly lost one. On move 15 Wang slipped and gave him a way back. The board below is that moment. Meng answered with a horse move that lost the game.',
        },
        {
          kind: 'xq-replay',
          study: `${STUDY}/vRILaVn5`,
          spec: { ...FINAL_1, startPly: 29, perspective: 'black' },
          caption: "Final, game 1. Meng has Black. The position before Black's 15th move.",
        },
        {
          kind: 'paragraph',
          text: 'For the second time in four days, Meng had to win the next game or lose the match.',
        },
        {
          kind: 'paragraph',
          text: 'The second game was level after 22 moves. Then Wang sent his chariot deep into the red half of the board, and the engine says that one move cost him the game. Meng kept his advantage to the end and won on move 40.',
        },
        {
          kind: 'xq-replay',
          study: `${STUDY}/i89YqBxm`,
          spec: { ...FINAL_2, startPly: 45, perspective: 'red' },
          caption: "Final, game 2. Meng has Red. The position before Black's 23rd move.",
        },
        {
          kind: 'paragraph',
          text: 'He won the first rapid game in 33 moves. Now a draw in the last game was enough.',
        },
        {
          kind: 'paragraph',
          text: 'He had Black, and from about move 30 he was the one pressing. Near the end the engine shows a move that keeps a winning position. Meng played a safer one, Wang had nothing left to try, and the game was drawn. Meng was champion.',
        },
        {
          kind: 'xq-replay',
          study: `${STUDY}/EjhH9yk2`,
          spec: { ...FINAL_4, startPly: 81, perspective: 'black' },
          caption: "Final, game 4. Meng has Black. The position before Black's 41st move.",
        },
      ],
    },
    {
      heading: 'What the 17 games show',
      blocks: [
        {
          kind: 'paragraph',
          text: 'Meng did not win this title by being ahead all week. He lost the first game of two matches out of five. What he did was win every game he had to win: both second games, and the one blitz game.',
        },
        {
          kind: 'paragraph',
          text: 'The faster the games got, the better he did. In the seven rapid and blitz games he won four, drew three and lost none.',
        },
        {
          kind: 'note',
          label: 'Where the games come from',
          text: 'The game records are from [01xq.com](https://www.01xq.com/). The marks and lines in the study are from the Pikafish engine. No source labels each game as rapid or blitz, so the table follows the format: games 3 and 4 of a match are rapid, game 5 is blitz. Card photo of Meng Fanrui: [General Administration of Sport of China](https://www.sport.gov.cn/qpzx/n27319120/c30206120/content.html).',
        },
        {
          kind: 'cta',
          buttons: [
            { label: 'Open the study', href: `/study/${STUDY}`, emphasis: 'primary' },
            { label: "Meng Fanrui's games", href: '/players/meng-fanrui', emphasis: 'secondary' },
          ],
          layout: 'single-row',
        },
      ],
    },
  ],
};
