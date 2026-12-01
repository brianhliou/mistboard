import type { XiangqiReplaySpec } from '../../xiangqi-replay.js';
import type { Article } from '../types.js';

// DRAFT. Meng Fanrui's 17 knockout games at the 2026 National Xiangqi
// Individual Championship. Records from 01xq.com; every percentage is
// Pikafish's expected score for Meng (pikafish.ref, CC0 net, 1.5M nodes a
// position), read from the pass behind the study
// (scripts/variant-lab/rules-page-games/meng-knockout-2026.ts). The study and
// its chapter ids are local only until it is applied on prod; each diagram's
// startPly is the position after that ply. Left out on purpose until a source
// settles them: who had red in round of 16 game 1 (01xq and Sohu disagree),
// how round of 16 game 2 ended, the slow-game time control, and any ruling in
// final game 2.

const STUDY = 'TCrRZrg9';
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

const FINAL_4: XiangqiReplaySpec = {
  iccs: 'h2e2 h9g7 h0g2 i9h9 i0h0 g6g5 h0h6 b9c7 c3c4 h7i7 h6g6 i7i8 b0c2 d9e8 b2a2 a9b9 a0b0 i8g8 g6f6 g7h5 b0b6 g5g4 f6g6 h5g7 g6f6 g4g3 g2e1 g9e7 c2d4 h9h4 d4e6 b7a7 b6b9 c7b9 e6f4 a7a3 a2a6 b9a7 f6f8 g8g9 e1c2 a3c3 c2a3 g3f3 g0i2 f3e3 e2a2 c3d3 f4d5 h4h5 d5e3 h5e5 a3c2 d3c3 d0e1 e5a5 a6b6 c3c0 a2a1 c0a0 b6b7 g7e6 f8f5 c6c5 b7b4 c5c4 a1a7 a5a7 e3c4 a7b7 f5a5 a0c0 c4d6 b7b6 d6e4 e6c5 e4d2 g9g5 a5a3 c0b0 d2f3 b0b3 f3g5',
  red: 'Wang Yubo',
  black: 'Meng Fanrui',
  event: EVENT,
  resultText: '1/2-1/2',
};

const game = (label: string, chapter: string): string => `[${label}](/study/${STUDY}/${chapter})`;

export const mengFanrui2026NationalTitleArticle: Article = {
  slug: 'meng-fanrui-2026-national-title',
  kind: 'article',
  publisher: 'mistboard',
  game: 'xiangqi',
  boardFamily: 'xiangqi',
  homeRow: 'deep-dives',
  title: 'How Meng Fanrui won the national title: 17 games, two comebacks',
  seoTitle: 'Meng Fanrui, 2026 national xiangqi champion: all 17 knockout games',
  summary:
    "Meng Fanrui's 17 knockout games at the 2026 national individual championship in Changchun, round by round, with Pikafish's read of each turning point.",
  showSummaryOnPage: false,
  status: 'draft',
  thumbnail: {
    kind: 'image',
    src: '/article-thumbs/meng-fanrui-2025-face.jpg',
    alt: 'Meng Fanrui in glasses and a black jacket at the board.',
  },
  audience:
    "English-speaking xiangqi players following China's national championship who want the champion's games and where each one turned.",
  readNext: ['meng-fanrui'],
  tldr: [
    'He lost game 1 in two of his five ties, the final included, and won game 2 both times.',
    'Three of the five ties went to tiebreaks, and one was decided by a single blitz game.',
    'In the last game he stood better and took the draw that made him champion.',
  ],
  intro: [
    {
      kind: 'paragraph',
      text: 'The 2026 National Xiangqi Individual Championship was played in Changchun from 21 to 29 November. Its last stage was a knockout of 32 players. Each tie was two slow games; a tie still level went to two rapid games at 10 minutes plus 5 seconds a move, then to one blitz game at 5 plus 3.',
    },
    {
      kind: 'paragraph',
      text: 'Meng Fanrui played 17 games in five rounds and won the title. Wang Yubo, his opponent in the final, was second, Cheng Yudong third and Zhao Panwei fourth. All 17 games are in one study, with marks and engine lines from Pikafish. The percentages below are its expected score for Meng. The game records are from 01xq.com.',
    },
  ],
  sections: [
    {
      heading: 'Seventeen games in five rounds',
      blocks: [
        {
          kind: 'table',
          headers: ['Game', 'Play', 'Red', 'Black', 'Result'],
          rows: [
            [game('Round of 32, game 1', '0prJVnjV'), 'slow', 'Yang Hui', 'Meng Fanrui', '0-1'],
            [game('Round of 32, game 2', 'IeSApbGy'), 'slow', 'Meng Fanrui', 'Yang Hui', '1-0'],
            [game('Round of 16, game 1', 'WzahNLHg'), 'slow', 'Lu Weitao', 'Meng Fanrui', '1-0'],
            [game('Round of 16, game 2', 'gJn83n02'), 'slow', 'Meng Fanrui', 'Lu Weitao', '1-0'],
            [game('Round of 16, game 3', 'NcxrDXI3'), 'rapid', 'Lu Weitao', 'Meng Fanrui', '½-½'],
            [game('Round of 16, game 4', '2IPP9hW3'), 'rapid', 'Meng Fanrui', 'Lu Weitao', '½-½'],
            [game('Round of 16, game 5', 'm9J0iKlk'), 'blitz', 'Meng Fanrui', 'Lu Weitao', '1-0'],
            [game('Quarterfinal, game 1', 'WuzTQXfs'), 'slow', 'Meng Fanrui', 'Cao Yanlei', '½-½'],
            [game('Quarterfinal, game 2', 'zLFVxaPk'), 'slow', 'Cao Yanlei', 'Meng Fanrui', '½-½'],
            [game('Quarterfinal, game 3', 'htkEb6I0'), 'rapid', 'Cao Yanlei', 'Meng Fanrui', '0-1'],
            [game('Quarterfinal, game 4', '07BpRoAJ'), 'rapid', 'Meng Fanrui', 'Cao Yanlei', '1-0'],
            [game('Semifinal, game 1', 'f9K0XtDb'), 'slow', 'Cheng Yudong', 'Meng Fanrui', '½-½'],
            [game('Semifinal, game 2', 'WTYo3uCB'), 'slow', 'Meng Fanrui', 'Cheng Yudong', '1-0'],
            [game('Final, game 1', '03uStHjN'), 'slow', 'Wang Yubo', 'Meng Fanrui', '1-0'],
            [game('Final, game 2', 'icHkLsUC'), 'slow', 'Meng Fanrui', 'Wang Yubo', '1-0'],
            [game('Final, game 3', 'nfc12H9u'), 'rapid', 'Meng Fanrui', 'Wang Yubo', '1-0'],
            [game('Final, game 4', 'qJmEVJZ3'), 'rapid', 'Wang Yubo', 'Meng Fanrui', '½-½'],
          ],
          compact: true,
        },
        {
          kind: 'paragraph',
          text: 'He beat Yang Hui 2-0, then needed every tiebreak game against Lu Weitao. Cao Yanlei drew both slow games and lost both rapid ones. Cheng Yudong went out 1.5 to 0.5, and the final against Wang Yubo went to rapid games after one win each.',
        },
      ],
    },
    {
      heading: 'Round of 16: Lu Weitao took him to a blitz game',
      blocks: [
        {
          kind: 'paragraph',
          text: "Lu won the first game. Meng's chariot and advisor moves on moves 26 to 28 took him from level to 11%, and Lu's horse to e4 on move 31 gave most of it back. Meng went wrong again on moves 33 and 38, and after 38...Kf10 he was lost.",
        },
        {
          kind: 'paragraph',
          text: 'That left Meng needing to win game 2. It ran to 97 moves, the longest of his 17 games. Between moves 69 and 80 Pikafish had the ending level four times, and each time Lu let him back in. The last was 80...Hxf3+, after which Red was winning for good. Meng won the game.',
        },
        {
          kind: 'xq-replay',
          study: `${STUDY}/gJn83n02`,
          spec: { ...R16_2, startPly: 160, perspective: 'red' },
          caption: "Meng Fanrui vs Lu Weitao, round of 16, game 2, after black's 80th move.",
        },
        {
          kind: 'paragraph',
          text: 'Both rapid games were drawn, and Pikafish marks no mistake in either. In the blitz game the position was close to even when Lu played 49...Ae9, which dropped him to 5.9%. Meng let some of it go with 50.Ca9, from 94% to 70%, and Lu missed the chance with 50...Hf6. Three moves later the game was over.',
        },
        {
          kind: 'xq-replay',
          study: `${STUDY}/m9J0iKlk`,
          spec: { ...R16_5, startPly: 100, perspective: 'red' },
          caption: "Meng Fanrui vs Lu Weitao, round of 16, game 5 (blitz), after black's 50th move.",
        },
      ],
    },
    {
      heading: 'Cao Yanlei and Cheng Yudong: six games without a loss',
      blocks: [
        {
          kind: 'paragraph',
          text: 'The quarterfinal against Cao Yanlei opened with two short draws, 26 and 25 moves, with no marks from Pikafish in either. Meng then won both rapid games, the first with black in 44 moves and the second with red in 43.',
        },
        {
          kind: 'paragraph',
          text: "Against Cheng Yudong he drew the first game with black. In the second Cheng's horse move 26...Hf6 put Meng on 94%, and 27.Ca7 gave most of it back. The game stayed about level for ten moves, until 37...Rg7, after which Pikafish finds no defence for Black.",
        },
        {
          kind: 'xq-replay',
          study: `${STUDY}/WTYo3uCB`,
          spec: { ...SF_2, startPly: 74, perspective: 'red' },
          caption: "Meng Fanrui vs Cheng Yudong, semifinal, game 2, after black's 37th move.",
        },
      ],
    },
    {
      heading: 'The final: a game down to Wang Yubo, then two wins and a draw',
      blocks: [
        {
          kind: 'paragraph',
          text: "Wang won the first game with red. He was at 85% when 15.Hg3 let Meng back to 36%, and Meng's reply, 15...Hf7, lost: it left him at 3.3%.",
        },
        {
          kind: 'xq-replay',
          study: `${STUDY}/03uStHjN`,
          spec: { ...FINAL_1, startPly: 30, perspective: 'black' },
          caption: "Wang Yubo vs Meng Fanrui, final, game 1, after black's 15th move.",
        },
        {
          kind: 'paragraph',
          text: "For the second time in the event Meng needed a win to stay in. Wang's chariot check 23...Rg1+ took Meng from 52% to 89%. He stayed at or above that for the rest of the game and won on move 40. He won the first rapid game in 33 moves.",
        },
        {
          kind: 'paragraph',
          text: "A draw in the last game was enough. Meng, with black, was better from about move 30. After Wang's 41.Hf4 Pikafish had him at 99.9%, and 41...Cb4 let most of that go, down to 56%. The game was drawn after Red's next move, with Meng still slightly ahead, and the title was his.",
        },
        {
          kind: 'xq-replay',
          study: `${STUDY}/qJmEVJZ3`,
          spec: { ...FINAL_4, startPly: 82, perspective: 'black' },
          caption: "Wang Yubo vs Meng Fanrui, final, game 4 (rapid), after black's 41st move.",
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
