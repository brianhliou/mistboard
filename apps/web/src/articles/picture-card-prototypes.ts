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
    thumbnail: svg(() =>
      bigNumberCardSvg({
        id: 'abj-jqe-match',
        palette: PICTURE_PALETTES.jade,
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
      }),
    ),
  },
  {
    slug: 'flip-jungle-skill-ceiling',
    type: 'data',
    template: 'big number + bars',
    thumbnail: svg(() =>
      bigNumberCardSvg({
        id: 'flip-jungle-ceiling',
        palette: PICTURE_PALETTES.saffron,
        number: '23%',
        unit: '512×',
        bars: { kind: 'share', value: 0.23, label: '' },
        ariaLabel: '512 times the search still loses 23% of its games',
      }),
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
    thumbnail: svg(() =>
      bigNumberCardSvg({
        id: 'misty-memory-bars',
        palette: PICTURE_PALETTES.slate,
        bars: {
          kind: 'pair',
          max: MISTY_MEMORY.budgetGb * 1000,
          rows: [
            { value: MISTY_MEMORY.heaviestBeforeMb, label: `${nf.format(MISTY_MEMORY.heaviestBeforeMb)} MB`, color: '#ff7a59' },
            { value: MISTY_MEMORY.heaviestAfterMb, label: `${nf.format(MISTY_MEMORY.heaviestAfterMb)} MB`, color: '#6fd6b0' },
          ],
        },
        ariaLabel: `Misty's heaviest game, ${MISTY_MEMORY.heaviestBeforeMb} MB of memory before the fixes and ${MISTY_MEMORY.heaviestAfterMb} MB after`,
      }),
    ),
  },
  {
    slug: 'unstyled-first-paint',
    type: 'engineering',
    template: 'screenshot collage',
    thumbnail: svg(() =>
      screenshotCollageCardSvg({
        id: 'unstyled-collage',
        palette: PICTURE_PALETTES.violet,
        shots: [
          { src: '/article-thumbs/unstyled-first-paint-players.webp', width: 960, height: 600, w: 150, h: 94, x: 156, y: 12, rotate: 7 },
          // The rules page's first paint, close enough to read: a bare list of links.
          {
            src: '/article-thumbs/unstyled-first-paint-rules.webp',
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
        shots: [
          { src: '/article-thumbs/xiangqi-online-broadcast.png', width: 1399, height: 962, w: 168, h: 112, x: 140, y: 12, rotate: 5 },
          { src: '/article-thumbs/xiangqi-online-analysis.png', width: 923, height: 576, w: 170, h: 106, x: 12, y: 16, rotate: -5 },
          { src: '/article-thumbs/xiangqi-online-puzzle.png', width: 904, height: 612, w: 150, h: 96, x: 88, y: 94, rotate: -1 },
        ],
        ariaLabel: 'Screenshots of analysis, a puzzle and a broadcast on Mistboard',
      }),
    ),
  },
];
