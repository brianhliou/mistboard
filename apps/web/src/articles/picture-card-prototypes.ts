// Prototype picture cards for eight posts, one or two per kind of article,
// kept beside the posts rather than wired into them: the posts' own cards and
// the tests that pin their words stay as they are until a card is picked. A
// picked card moves into its post's `thumbnail` and the pinned tests change
// with it (svg-labels.test.ts pins the champions and jieqi-platform words).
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

export type PictureCardPrototype = {
  slug: string;
  /** The kind of article, and so the template. */
  type: 'player-or-game' | 'players' | 'data' | 'variant' | 'engineering' | 'product';
  template: string;
  thumbnail: ArticleThumbnail;
};

const svg = (draw: (locale: Locale) => string): ArticleThumbnail => ({ kind: 'svg', svg: draw });

const MATCH = matchJson.total;

const nf = new Intl.NumberFormat('en-US');

export const PICTURE_CARD_PROTOTYPES: readonly PictureCardPrototype[] = [
  {
    slug: 'meng-fanrui-2026-national-title',
    type: 'player-or-game',
    template: 'photo + position',
    // Final, game 2, before Black's 23rd move (the post's replay at ply 45):
    // Wang sends his chariot to g1, the move the engine says lost the game.
    thumbnail: svg((locale) =>
      photoBoardCardSvg(
        {
          id: 'meng-2026-final-2',
          photo: { src: '/player-photos/meng-fanrui.jpg', width: 283, height: 350 },
          fen: '3k2bn1/4C4/2C1bR3/p5c1p/2p6/6r2/P1P1P3P/Nc7/4A4/2BA1K3 b - - 0 23',
          perspective: 'red',
          played: { from: 'g5', to: 'g1' },
          glyph: '??',
          palette: 'crimson',
          ariaLabel: "Meng Fanrui beside the final's second game, where Wang Yubo's chariot goes deep into the red half",
        },
        locale,
      ),
    ),
  },
  {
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
  },
  {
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
  },
  {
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
  },
  {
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
  },
  {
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
  },
  {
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
          { src: '/article-thumbs/unstyled-first-paint-players-still.webp', width: 960, height: 600, w: 150, h: 94, x: 156, y: 12, rotate: 7 },
          // The rules page's first paint, close enough to read: a bare list of links.
          {
            src: '/article-thumbs/unstyled-first-paint-rules-still.webp',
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
  },
  {
    slug: 'xiangqi-online',
    type: 'product',
    template: 'screenshot collage',
    thumbnail: svg(() =>
      screenshotCollageCardSvg({
        id: 'xiangqi-online-collage',
        palette: PICTURE_PALETTES.tomato,
        // One screenshot, zoomed into the review board's lower half (the red
        // side, the cannon just moved): 676x400 source pixels in a 284x168
        // frame, so a 400 px card still shows it below its own size.
        shots: [
          {
            src: '/article-thumbs/xiangqi-online-review.png',
            width: 1153,
            height: 1123,
            w: 284,
            h: 168,
            x: 18,
            y: 16,
            rotate: -3,
            zoom: { scale: 0.42, origin: [35, 420] },
          },
        ],
        ariaLabel: 'A game review board on Mistboard',
      }),
    ),
  },
];
