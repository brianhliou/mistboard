// Picture cards: the index-card thumbnails of eight posts, one template per
// kind of article (picture-cards.ts, photo-board-card.ts). Each post's
// `thumbnail` is the card exported here; they live in one module, not in the
// posts, so the tests can walk all of them, and so a card can read its post's
// data file without the post importing itself.
//
// Every number here comes from the post's own data or text.
import type { Locale } from '../i18n/locale.js';
import { JIEQI_SIX_FLIPS_BOARD, xqStaticView, xqVisionDemoState } from './diagrams.js';
import matchJson from './content/ab-jchess-vs-jqe-match.json' with { type: 'json' };
import { MISTY_MEMORY } from './content/misty-memory-data.js';
import { photoBoardCardSvg } from './photo-board-card.js';
import {
  bigNumberCardSvg,
  PICTURE_PALETTES,
  portraitMosaicCardSvg,
  screenshotCollageCardSvg,
  tiltedBoardCardSvg,
} from './picture-cards.js';
import type { ArticleThumbnail } from './types.js';

export type ArticlePictureCard = {
  slug: string;
  /** The kind of article, and so the template. */
  type: 'player-or-game' | 'players' | 'data' | 'variant' | 'engineering' | 'product';
  template: string;
  thumbnail: ArticleThumbnail;
};

const svg = (draw: (locale: Locale) => string): ArticleThumbnail => ({ kind: 'svg', svg: draw });

const MATCH = matchJson.total;

const nf = new Intl.NumberFormat('en-US');

export const MENG_FANRUI_2026_TITLE_CARD: ArticlePictureCard = {
  slug: 'meng-fanrui-2026-national-title',
  type: 'player-or-game',
  template: 'photo + position',
  // Semifinal, game 2 (study chapter XrZ5msr8), Meng has Red against Cheng
  // Yudong; the moment the post's replay opens on (startPly 73). Cheng's
  // 37th move, his chariot one step sideways h7-g7 (01xq h6g6), lost the
  // game: Pikafish (pikafish.ref, CC0 net, 20M nodes, MultiPV 3, game
  // history on) gives Black's best, the horse e9-f10 (e8f9), -0.21 for
  // Black (WDL 2/980/18, a draw) and h7-g7 -3.38 (0/0/1000). Meng's 38th,
  // from 4RC3/3ka1c2/4n1N2/6r1p/4p4/9/4P2cP/4B4/9/3AKAB2 w - - 0 38: the
  // chariot takes the advisor with check e10-e9 (e9e8), the horse on g8
  // guarding it: +3.30 for Red (WDL 1000/0/0). The second-best move, the
  // cannon f10-f9 (f9f8), is -0.78 (0/753/247): a margin of 4.08 and the
  // only winning move. The 5M-node pass behind the study agrees (exp_red
  // 0.505, 1.000, 1.000 at plies 73 to 75).
  // The card shows the position AFTER Meng's move, Black to move: the
  // chariot on e9, the advisor gone, the move marked as every board on the
  // site marks a last move (the wash on e10, the band round the chariot),
  // and a green "!" badge on the chariot itself, the review board's colour
  // for a good move, drawn as the review board draws it (fixed at the upper
  // right, at the card's scale; it meets the cannon on f10, as it would on
  // the site). No arrow, no ring; Cheng's chariot step is left off the card.
  thumbnail: svg((locale) =>
    photoBoardCardSvg(
      {
        id: 'meng-2026-semi-2',
        photo: { src: '/player-photos/meng-fanrui-2026-champion.jpg', width: 350, height: 500 },
        fen: '5C3/3kR1c2/4n1N2/6r1p/4p4/9/4P2cP/4B4/9/3AKAB2 b - - 0 38',
        perspective: 'red',
        lastMove: { from: 'e10', to: 'e9' },
        grade: '!',
        palette: 'crimson',
        ariaLabel:
          "Meng Fanrui with the national trophy beside the semifinal's second game, his chariot having just taken Cheng Yudong's advisor with check",
      },
      locale,
    ),
  ),
};

export const XIANGQI_CHAMPIONS_CARD: ArticlePictureCard = {
  slug: 'xiangqi-champions',
  type: 'players',
  template: 'portrait mosaic',
  // The champions with a permitted portrait and no sanction; Wang Yubo, the
  // latest, large.
  thumbnail: svg(() =>
    portraitMosaicCardSvg({
      id: 'champions-mosaic',
      lead: { src: '/player-photos/wang-yubo.jpg', width: 273, height: 333, sticker: '2025' },
      others: [
        { src: '/player-photos/liu-dahua.jpg', width: 287, height: 329 },
        { src: '/player-photos/li-laiqun.jpg', width: 237, height: 312 },
        { src: '/player-photos/lu-qin.jpg', width: 280, height: 344 },
        { src: '/player-photos/xu-tianhong.jpg', width: 227, height: 292 },
        { src: '/player-photos/tao-hanming.jpg', width: 299, height: 378 },
        { src: '/player-photos/yu-youhua.jpg', width: 246, height: 319 },
      ],
      columns: 3,
      palette: PICTURE_PALETTES.navyGold,
      ariaLabel: 'Portraits of national xiangqi champions, Wang Yubo, the 2025 champion, largest',
    }),
  ),
};

export const AB_JCHESS_VS_JQE_CARD: ArticlePictureCard = {
  slug: 'ab-jchess-vs-jqe',
  type: 'data',
  template: 'big number + bars',
  thumbnail: svg((locale) =>
    bigNumberCardSvg(
      {
        id: 'abj-jqe-match',
        palette: PICTURE_PALETTES.jade,
        label: 'AB-JChess vs jqe',
        number: `+${MATCH.pentaElo}`,
        unit: 'Elo',
        bars: {
          kind: 'stack',
          parts: [
            { value: MATCH.wins, label: String(MATCH.wins), color: '#f7d774', ink: '#1e4d44' },
            { value: MATCH.draws, label: String(MATCH.draws), color: '#8fb8ad', ink: '#1e4d44' },
            { value: MATCH.losses, label: String(MATCH.losses), color: '#0f2e28', ink: '#f6f1e4' },
          ],
        },
        ariaLabel: `AB-JChess ${MATCH.pentaElo} Elo ahead of jqe: ${MATCH.wins} wins, ${MATCH.draws} draws, ${MATCH.losses} losses in ${MATCH.games} games`,
      },
      locale,
    ),
  ),
};

export const FLIP_JUNGLE_SKILL_CEILING_CARD: ArticlePictureCard = {
  slug: 'flip-jungle-skill-ceiling',
  type: 'data',
  template: 'big number + bars',
  // 23% is the games the 512-times search still loses.
  thumbnail: svg((locale) =>
    bigNumberCardSvg(
      {
        id: 'flip-jungle-ceiling',
        palette: PICTURE_PALETTES.saffron,
        label: 'Flip Jungle, 512× search',
        number: '23%',
        bars: { kind: 'share', value: 0.23, label: 'games lost' },
        ariaLabel: '512 times the search still loses 23% of its games',
      },
      locale,
    ),
  ),
};

export const JIEQI_PLATFORM_CARD: ArticlePictureCard = {
  slug: 'jieqi-platform',
  type: 'variant',
  template: 'tilted board',
  // Red's half after Red's 10th move of the rules-page sample game: three
  // Black pieces turned up among Red's face-down ones (ringed).
  thumbnail: svg(() =>
    tiltedBoardCardSvg({
      id: 'jieqi-platform-tilt',
      palette: PICTURE_PALETTES.cobalt,
      state: xqVisionDemoState(
        'jieqi-platform-tilt',
        Object.fromEntries(Object.entries(JIEQI_SIX_FLIPS_BOARD).map(([sq, cell]) => [sq, cell!.piece])),
      ),
      view: xqStaticView('jieqi-platform-tilt-view', JIEQI_SIX_FLIPS_BOARD),
      crop: { files: [0, 8], ranks: [1, 5] },
      rings: ['b4', 'e4', 'h3'],
      ariaLabel: "Red's half of a jieqi board, face-down pieces and three Black pieces turned up among them",
    }),
  ),
};

export const MISTY_MEMORY_CARD: ArticlePictureCard = {
  slug: 'misty-memory',
  type: 'engineering',
  template: 'big number + bars (before and after)',
  thumbnail: svg((locale) =>
    bigNumberCardSvg(
      {
        id: 'misty-memory-bars',
        palette: PICTURE_PALETTES.slate,
        label: 'Fog bot memory',
        bars: {
          kind: 'pair',
          max: MISTY_MEMORY.budgetGb * 1000,
          rows: [
            { value: MISTY_MEMORY.heaviestBeforeMb, label: `${nf.format(MISTY_MEMORY.heaviestBeforeMb)} MB`, color: '#ff7a59' },
            { value: MISTY_MEMORY.heaviestAfterMb, label: `${nf.format(MISTY_MEMORY.heaviestAfterMb)} MB`, color: '#6fd6b0' },
          ],
        },
        ariaLabel: `Misty's heaviest game, ${MISTY_MEMORY.heaviestBeforeMb} MB of memory before the fixes and ${MISTY_MEMORY.heaviestAfterMb} MB after`,
      },
      locale,
    ),
  ),
};

export const UNSTYLED_FIRST_PAINT_CARD: ArticlePictureCard = {
  slug: 'unstyled-first-paint',
  type: 'engineering',
  template: 'screenshot collage',
  // Still frames from the article's recordings (a card never animates): the
  // players page before any style (frame 1) and the rules page with its
  // header styled and its body still bare (frame 2).
  thumbnail: svg(() =>
    screenshotCollageCardSvg({
      id: 'unstyled-collage',
      palette: PICTURE_PALETTES.violet,
      shots: [
        { src: '/article-thumbs/unstyled-first-paint-players-still.jpg', width: 960, height: 600, w: 150, h: 94, x: 156, y: 12, rotate: 7 },
        // The rules page's first paint, close enough to read: a bare list of links.
        {
          src: '/article-thumbs/unstyled-first-paint-rules-still.jpg',
          width: 960,
          height: 600,
          w: 236,
          h: 150,
          x: 30,
          y: 36,
          rotate: -4,
          zoom: { scale: 0.78, origin: [196, 80] },
        },
      ],
      ariaLabel: 'Two site pages caught before their styles loaded',
    }),
  ),
};

export const XIANGQI_ONLINE_CARD: ArticlePictureCard = {
  slug: 'xiangqi-online',
  type: 'product',
  template: 'screenshot collage',
  thumbnail: svg(() =>
    screenshotCollageCardSvg({
      id: 'xiangqi-online-collage',
      palette: PICTURE_PALETTES.tomato,
      // One screenshot: the whole review board with both player bars and
      // the engine column beside it, so no piece is cut at the frame's
      // edge. 1142x866 source pixels in a 232x176 frame (scale 0.203: a source
      // pixel is drawn at 0.25 CSS px on a 400 px card). The board's full
      // height is what sets the scale; a wider frame would only add the
      // page's empty margin.
      shots: [
        {
          src: '/article-thumbs/xiangqi-online-review.png',
          width: 1153,
          height: 1123,
          w: 232,
          h: 176,
          x: 44,
          y: 11,
          rotate: -3,
          zoom: { scale: 0.2032, origin: [6, 8] },
        },
      ],
      ariaLabel: 'A game review board on Mistboard',
    }),
  ),
};

export const ARTICLE_PICTURE_CARDS: readonly ArticlePictureCard[] = [
  MENG_FANRUI_2026_TITLE_CARD,
  XIANGQI_CHAMPIONS_CARD,
  AB_JCHESS_VS_JQE_CARD,
  FLIP_JUNGLE_SKILL_CEILING_CARD,
  JIEQI_PLATFORM_CARD,
  MISTY_MEMORY_CARD,
  UNSTYLED_FIRST_PAINT_CARD,
  XIANGQI_ONLINE_CARD,
];
