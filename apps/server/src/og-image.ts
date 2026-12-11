import { promises as fs } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import {
  ARTICLE_OG_POSITIONS,
  type ArticleOgPosition,
  BROWN_PALETTE,
  boardToPieces,
  type PieceOnBoard,
  renderBoardComposition,
  SERVER_FOG_TRIPTYCH,
  type XiangqiOgPiece,
  xiangqiChampionTimelineSvg,
  xiangqiWorldTitleTimelineSvg,
} from '@mistboard/board-render';
import {
  applyGameEvent,
  applyGomokuRoomMove,
  createGomokuRoomState,
  createInitialXiangqiState,
  type GameEvent,
  getGomokuPlayerView,
  getPlayerView as getXiangqiPlayerView,
  initialGameProjection,
  maybeGameSpecForId,
  parseStandardXiangqiFen,
  tileColor,
  tilePiece,
  type XmjPiece,
  type XmjTile,
} from '@mistboard/game';
import type { ArticleZhTitles } from './article-meta.js';
import { ARTICLE_OG_FITS, isArticleThumbSlug, renderArticleThumbnail } from './article-thumb.js';
import { SKILL_VS_LUCK_OG_SERIES } from './banqi-luck-og-data.js';
import { gomokuEnabled } from './feature-flags.js';
import {
  CARD_ASPECT_FRAMES,
  type CardAspect,
  type CardPieceSet,
  loadCardArt,
  renderBoardAspectCard,
  renderBoardCard,
  xiangqiFigureSvg,
} from './og-card-board.js';
import { type PositionOgBoard, type PositionOgVariant, resolvePositionOg } from './og-position.js';
import { escapeXml, OG_FONT, OG_HEIGHT, OG_WIDTH } from './og-primitives.js';
import {
  createPngCache,
  type PngCache,
  redirectToDefault,
  svgToPng,
  writePng,
} from './og-raster.js';
import * as persistence from './persistence.js';
import { studyHasAdminOnlyChapter } from './study-admin-only.js';

export {
  createPngCache,
  escapeXml,
  OG_FONT,
  OG_HEIGHT,
  OG_WIDTH,
  type PngCache,
  redirectToDefault,
  svgToPng,
  writePng,
};
// v5 (2026-09-12): the shared board card (one board, seats beside it) in place
// of the two-fog-view frame.
// v6 (2026-10-15): the piece look of 2026-10-14: one dark ring on both sides, pieces at 98% of the point gap (banqi 92%), no shadow, full-size face-down backs, Jungle rounded squares.
// v7 (2026-10-15): the international pieces with smooth edges, one line width on the straight figures.
export const GAME_OG_IMAGE_VERSION = 7;

// Bounded LRU of rendered per-game PNGs. Each card is rendered once on first
// scraper fetch, then served from here (and from the scraper/CDN cache, via the
// immutable Cache-Control header) — so this rarely sees repeat traffic per
// game. The cap keeps memory bounded regardless of how many distinct games get
// shared: at ~100-150 KB per PNG, 1000 entries is ~100-150 MB worst case.
// Eviction is simplest-possible LRU: a Map keeps insertion order, so reads
// re-insert (mark as recent) and writes drop the oldest key when over cap.
const MAX_CACHE_ENTRIES = 1000;

const cache = createPngCache(MAX_CACHE_ENTRIES);

function cacheGet(key: string): Buffer | undefined {
  return cache.get(key);
}

function cacheSet(key: string, png: Buffer): void {
  cache.set(key, png);
}

/** The fog chess game card (chess-stack rooms, /game/:id): the final position
 *  on the chess board with the two seats beside it, through the shared board
 *  card like every other variant. A finished game reveals in full, so there is
 *  no fog to draw. Falls back to a pairing-only card when the log will not
 *  replay, so a shared link always resolves to some image. */
export async function serveGameOgImage(roomId: string, response: ServerResponse): Promise<void> {
  const cacheKey = `game:v${GAME_OG_IMAGE_VERSION}:${roomId}`;
  const cached = cacheGet(cacheKey);
  if (cached) {
    writePng(response, cached, 'HIT');
    return;
  }

  const game = await persistence.getGameSummary(roomId);
  if (!game?.result) {
    redirectToDefault(response);
    return;
  }

  let svg: string;
  try {
    const pieces = await reconstructFinalPieces(roomId);
    svg = pieces ? renderChessGameCard(game, pieces) : renderStubSvg(game);
  } catch {
    svg = renderStubSvg(game);
  }
  const png = await svgToPng(svg);
  cacheSet(cacheKey, png);
  writePng(response, png, 'MISS');
}

// Replay the completed event log to the final position. Game OG images are
// only served for completed games, so this does not expose live hidden
// information.
async function reconstructFinalPieces(roomId: string): Promise<PieceOnBoard[] | null> {
  const events = await persistence.loadRoom(roomId);
  if (!events || events.length === 0) return null;

  let projection = initialGameProjection(events[0]?.roomId ?? roomId);
  let pliesApplied = 0;
  for (const event of events as GameEvent[]) {
    projection = applyGameEvent(projection, event);
    if (event.type === 'move-played') {
      pliesApplied += 1;
    }
  }
  if (pliesApplied === 0) return null;
  return boardToPieces(projection.state.board);
}

function chessSeatScore(result: string, seat: 'white' | 'black'): string | undefined {
  if (result === 'draw') return '½';
  if (result === 'white-wins' || result === 'black-wins') {
    return result.startsWith(seat) ? '1' : '0';
  }
  return undefined;
}

export function renderChessGameCard(game: persistence.GameRecord, pieces: PieceOnBoard[]): string {
  const board: PositionOgBoard = { kind: 'chess', pieces };
  return renderBoardCard(board, new Map(), {
    players: {
      top: {
        name: displayNameForColor(game, 'black'),
        ink: 'black',
        score: chessSeatScore(game.result, 'black'),
      },
      bottom: {
        name: displayNameForColor(game, 'white'),
        ink: 'white',
        score: chessSeatScore(game.result, 'white'),
      },
      variant: 'Fog Chess',
    },
  });
}

function truncateName(name: string): string {
  return name.length > 24 ? `${name.slice(0, 23)}…` : name;
}

function displayNameForColor(game: persistence.GameRecord, color: 'white' | 'black'): string {
  return (
    game.participants.find((participant) => participant.color === color)?.displayName ??
    (color === 'white' ? game.whiteName : game.blackName) ??
    (color === 'white' ? 'White' : 'Black')
  );
}

// Per-article share card: the article's thumbnail position (the same one the
// /blog list shows, via ARTICLE_OG_POSITIONS) rendered green/solid, with
// the article title below. Title is passed in by the route handler, which owns
// the slug→title map. Falls back to the default card if the slug has no
// thumbnail position.
//
// Articles whose card is not a single chess position (other games, image art,
// compositions) get a custom renderer here, checked before the single-board map.
type ArticleOgContext = { staticDir: string };
const CUSTOM_ARTICLE_OG_SVGS: Record<
  string,
  (title: string, ctx: ArticleOgContext) => Promise<string> | string
> = {
  'server-enforced-fog': renderServerFogOgSvg,
  'skill-vs-luck': renderSkillVsLuckOgSvg,
  shogi4: renderShogi4OgSvg,
  'xiangqi-mahjong-32': renderXiangqiMahjongOgSvg,
  misty: renderMistyOgSvg,
  'yin-sheng': playerFaceOgSvg('article-thumbs/yin-sheng-2022-face.jpg'),
  'cao-yanlei': playerFaceOgSvg('article-thumbs/cao-yanlei-2024-face.jpg'),
  'lai-ly-huynh': playerFaceOgSvg('article-thumbs/lai-ly-huynh-2026-face.jpg'),
  'tony-fung-ga-zen': playerFaceOgSvg('article-thumbs/tony-fung-2023-face.jpg'),
  'tang-dan': playerFaceOgSvg('player-photos/tang-dan.jpg', { width: 300, height: 380 }),
  'zuo-wenjing': playerFaceOgSvg('article-thumbs/zuo-wenjing-2023-face.jpg'),
  'xiangqi-champions': renderChampionsOgSvg,
  'xiangqi-world-championship': renderWorldTitleOgSvg,
  'how-puzzle-mining-works': renderPuzzleMiningOgSvg,
  'banqi-statistics': renderBanqiStatsOgSvg,
  'one-thousand-games': renderOneThousandGamesOgSvg,
  'ten-thousand-games': renderTenThousandGamesOgSvg,
};

// Banqi's start is 32 face-down tiles, which at thumbnail size reads as a
// pattern rather than a game (Brian, 2026-10-11). The card shows a game under
// way instead: 13 tiles face up (both inks, both generals), 5 captured squares
// empty, 14 still face down; the pool is what is left to turn, and the parser
// checks it adds up. Red to move, with captures on the board.
export const BANQI_RULES_CARD_FEN =
  'XXrX1XHX/XgXS1cXX/X1GXsAX1/CXRhS1aX r A1E1R1H1C1S2a1e1r1c1s3 4 21';

// The Pikafish page shows no position of its own, so its card is the one a
// xiangqi player knows on sight: the Central Cannon with the rook across the
// river against the Screen Horses (五九炮过河车对屏风马平炮兑车), after Red's
// tenth move, 车九平八. Replayed legally from the start by the kernel in
// og-image.test.ts, so the FEN cannot drift into an impossible board.
export const PIKAFISH_CARD_MOVES =
  '炮二平五 马8进7 马二进三 车9平8 车一平二 马2进3 兵七进一 卒7进1 车二进六 炮8平9 ' +
  '车二平三 炮9退1 马八进七 士4进5 炮八平九 炮9平7 车三平四 马7进8 车九平八';
export const PIKAFISH_CARD_FEN =
  'r1b1kabr1/4a1c2/1cn6/p1p1pR2p/6pn1/2P6/P3P1P1P/C1N1C1N2/9/1RBAKAB2 b - - 19 10';

// No card shows a start position: a start reads as a pattern at thumbnail size,
// and a game under way invites the click (Brian, 2026-10-11). Each card below is
// a mid-game reached by a line og-image.test.ts replays move by move through the
// variant's kernel and checks for legality, so no FEN can drift into an
// impossible board. Xiangqi lines are in Chinese notation; the rest are kernel
// squares (files a.., ranks from 1 on Red's side), `x@y` naming a duck's square
// or a drop, and a square repeated (`b3b3`) a flip.

// Same Direction Cannons, Straight Rook against Horizontal Rook (顺炮直车对横车),
// played on by Pikafish to Black's 16th move: rooks across the river, a knight
// on the rib, a rook exchange already made.
export const XIANGQI_CARD_MOVES =
  '炮二平五 炮8平5 马二进三 马8进7 车一平二 车9进1 马八进七 车9平4 兵七进一 车4进5 ' +
  '相七进九 炮2平3 车二进五 马2进1 兵三进一 车1平2 马三进四 车4平3 车九平七 车2进6 ' +
  '马四进六 车2退2 仕六进五 士6进5 炮五平四 卒1进1 炮四进一 炮5进4 马七进五 车3平5';
export const XIANGQI_CARD_FEN =
  '2bak1b2/4a4/n1c3n2/2p1p1p1p/pr1N3R1/2P3P2/P3rC2P/BC7/4A4/2R1KAB2 r - - 0 16';

// Central Cannon against Reverse Palcorner Horses (中炮对反宫马), played on by
// Pikafish: a cannon each deep in the other camp. The card fogs it as Red sees it.
export const FOG_XIANGQI_CARD_MOVES =
  '炮二平五 马2进3 马二进三 炮8平6 车一平二 马8进7 兵三进一 卒3进1 马八进九 象7进5 ' +
  '炮八平六 车1平2 车九平八 炮2进4 马九退七 炮2退1 兵九进一 士6进5 车八进三 车9平6 ' +
  '马七进九 炮2平4 车八进六 马3退2 炮五进四 炮6进6';
export const FOG_XIANGQI_CARD_FEN =
  '1nbakr3/4a4/4b1n2/p3C1p1p/2p6/P2c2P2/2P1P3P/N2C2N2/5c3/2BAKABR1 r - - 1 14';

// A central-cannon opening on a shuffled deal (og-image.test.ts holds it): eight
// pieces turned face up, three captures, the rest still face down.
export const JIEQI_CARD_MOVES = 'h3e3 h8e8 h1g3 h10g8 c4c5 c7c6 c5c6 b8b1 a1b1 i10i9';
export const JIEQI_CARD_FEN =
  'xxxxkxx2/8r/4p1a2/x3x1x1x/2R6/9/X3X1X1X/1X2B1P2/9/1CXXKXX1X w R1A2C0P4N2B1r1a1c2p2n2b2 1 6';

// Fairy-Stockfish self-play: both treasures out of the corner, a knight
// exchanged and sitting in Red's hand, Red's rook in Black's half.
export const FORTRESS_XIANGQI_CARD_MOVES =
  'e1e4 b7b6 e4f4 d8f6 f2f3 b8c6 f1e3 c6e5 g1e1 c8c5 e3d5 a8c8 b2b3 g7g6 d5c3 e5c4 ' +
  'e1e4 c5b5 a1b2 c4d6 c3d5 g8g7 b3b4 b5a5 e4e7 c8c5 d5e3 c5c7 a2a3 c7b7 f4d4 a5g5 ' +
  'f3f4 f8g8 e7e6 g5c5 f4f5 g8f8 d4g4 g7g8 g4f4 d6c4 e3c4 g6g5';
export const FORTRESS_XIANGQI_CARD_FEN =
  '4akq/pr1p1p1/1p2Re1/2c2Pp/1PN2C1/P6/1Q1P2P/1KAE3[N] w - - 0 23';

// Central cannon against Screen Horses, then Fairy-Stockfish self-play: Red's
// cannon has taken a horse and the duck sits in front of Black's cannons.
export const DUCK_XIANGQI_CARD_MOVES =
  'h3e3@e6 h10g8@e5 h1g3@d5 b10c8@e6 i1h1@g6 d10e9@h3 b1c3@i8 b8b6@h5 ' +
  'b3b5@g6 h8h6@h2 b5g5@g6 i10i8@h3 g5g8@h8 h6c6@c5';
export const DUCK_XIANGQI_CARD_FEN =
  'r1b1kab2/4a4/2n3C1r/p1p1p1p1p/1cc6/9/P1P1P1P1P/2N1C1N2/9/R1BAKABR1 w - - 1 8 c5';

// A central-cannon opening, then Fairy-Stockfish self-play: a horse capture on
// g5 blew both horses and Red's soldier off the board, and the gaps show it.
export const ATOMIC_XIANGQI_CARD_MOVES =
  'h3e3 h10g8 h1g3 i10h10 i1h1 b10c8 a1a2 a10a9 h1h7 g8e9 g4g5 e9f7 ' +
  'e3f3 a9d9 b3d3 e10e9 g3f5 f7g5 d3d5 d9d6 a2f2 h8f8';
export const ATOMIC_XIANGQI_CARD_FEN =
  '2ba1abr1/4k4/1cn2c3/p1p1p1pRp/3r5/3C5/P1P1P3P/5C3/5R3/1NBAKAB2 w - - 4 12';

// A central-cannon opening, then Fairy-Stockfish self-play: advisors dropped
// out of hand onto open squares, a soldier dropped and recaptured.
export const CRAZYHOUSE_XIANGQI_CARD_MOVES =
  'h3e3 h10g8 h1g3 i10h10 b1c3 b10c8 a1d1 h10f10 i1h1 h8h10 g3e2 h10i10 A@f4 i10i4 ' +
  'e3f3 A@f7 f4e3 f7e8 A@f4 A@f7 b3b5 i4i6 b5g5 g8e9 g5i5 P@b3 i5i7 b3c3 e2c3 i6e6';
export const CRAZYHOUSE_XIANGQI_CARD_FEN =
  'r3kr3/4n4/1cn1a4/p1p1pap1C/4c4/9/P1P1PAP2/2N1AC3/9/3RK2R1[BBPPnbb] w - - 1 16';

// Elephants up the land files, leopards traded in the centre, Red's rat in the
// water, and Black's rat beside Red's elephant: the one piece that can take it.
export const JUNGLE_CARD_MOVES =
  'g3g4 a7a6 c3d3 e7d7 d3d4 d7d6 g4g5 a6a5 d4d5 d6d5 e3d3 g7g6 a3a4 b8b7 a4b4 c7d7 g1g2 g9g8';
export const JUNGLE_CARD_FEN = 't6/5dl/1c1w3/6r/e2p2E/1R5/3W3/1D3CT/L6 r 8 10';

// On a shuffled deal (og-image.test.ts holds it): six tiles turned, a lion
// taking a cat, the wolves trading off, nine tiles still face down.
export const JUNGLE_FLIP_CARD_MOVES = 'b3b3 a3a3 b3a3 d3d3 c3c3 d3c3 d2d2 c2c2 b2b2';
export const JUNGLE_FLIP_CARD_FEN = 'XXXX/L3/XDre/XXXX b R1C1P1T1E1d1p1t1l1 0 9';

type ArticleCardBoard = Parameters<typeof renderBoardCard>[0];

// The horizontal-five example from /rules/gomoku, replayed through the kernel
// so the existing card renderer gets the same terminal evidence as the board.
function gomokuRulesCardBoard(): Extract<ArticleCardBoard, { kind: 'gomoku' }> {
  let state = createGomokuRoomState('gomoku-rules-card');
  for (const to of ['e8', 'a1', 'f8', 'c1', 'g8', 'e1', 'h8', 'g1', 'i8'] as const) {
    state = applyGomokuRoomMove(state, { to });
  }
  const { board, lastMove, winningLine } = getGomokuPlayerView(state, 'black');
  return { kind: 'gomoku', position: { board, lastMove, winningLine } };
}

// Source: en-passant-under-fog.ts WITH_EP, fogFor(WITH_EP, 'black').
// Store only Black's visible pieces, never the full FEN behind the fog.
const EN_PASSANT_ARTICLE_BOARD: ArticleCardBoard = {
  kind: 'chess',
  orientation: 'black',
  pieces: [
    { file: 5, rank: 3, color: 'black', role: 'pawn' },
    { file: 6, rank: 3, color: 'white', role: 'pawn' },
    { file: 4, rank: 5, color: 'black', role: 'pawn' },
    { file: 7, rank: 6, color: 'black', role: 'pawn' },
    { file: 5, rank: 7, color: 'black', role: 'king' },
  ],
  fogSquares: [
    'a1',
    'a2',
    'a3',
    'a4',
    'a5',
    'a6',
    'a7',
    'a8',
    'b1',
    'b2',
    'b3',
    'b4',
    'b5',
    'b6',
    'b7',
    'b8',
    'c1',
    'c2',
    'c3',
    'c4',
    'c5',
    'c6',
    'c7',
    'c8',
    'd1',
    'd2',
    'd3',
    'd4',
    'd5',
    'd6',
    'd7',
    'd8',
    'e1',
    'e2',
    'e3',
    'e4',
    'e5',
    'f1',
    'f2',
    'f5',
    'f6',
    'g1',
    'g2',
    'g5',
    'g6',
    'h1',
    'h2',
    'h3',
    'h4',
    'h8',
  ],
};

// Pages whose card is a position on the site board (og-card-board.ts), keyed by
// the ARTICLE_META slug. Mostly rules pages; an article whose subject is a board
// game gets one too. The fog xiangqi card shows Red's view of its game: the
// kernel decides what Red can see, never a hand list. These slugs used to be
// 'dark-*' and the cards silently vanished at the dark->fog rename (2026-09-12
// audit); the key here MUST be the live slug. `localized` opts into zh captions
// (ARTICLE_OG_ZH_SLUGS). Xiangqi boards also use the traditional piece set.
// Every entry supplies a FEN or a board: there is no start-position default.
const BOARD_POSITION_CARDS: Record<
  string,
  ({ variant: PositionOgVariant; fen: string; redFog?: boolean } | { board: ArticleCardBoard }) & {
    localized?: true;
    /** Full article headline, wrapped; existing rules and Pikafish keep their layout. */
    wrapTitle?: true;
    orientation?: 'black';
  }
> = {
  xiangqi: { variant: 'xiangqi', fen: XIANGQI_CARD_FEN, localized: true },
  'fog-xiangqi': {
    variant: 'dark-xiangqi',
    fen: FOG_XIANGQI_CARD_FEN,
    redFog: true,
    localized: true,
  },
  jieqi: { variant: 'jieqi', fen: JIEQI_CARD_FEN, localized: true },
  banqi: { variant: 'banqi', fen: BANQI_RULES_CARD_FEN, localized: true },
  'fortress-xiangqi': {
    variant: 'fortress-xiangqi',
    fen: FORTRESS_XIANGQI_CARD_FEN,
    localized: true,
  },
  'duck-xiangqi': { variant: 'duck-xiangqi', fen: DUCK_XIANGQI_CARD_FEN, localized: true },
  // Unlisted, but a rules link is still shared.
  'atomic-xiangqi': { variant: 'atomic-xiangqi', fen: ATOMIC_XIANGQI_CARD_FEN, localized: true },
  'crazyhouse-xiangqi': {
    variant: 'crazyhouse-xiangqi',
    fen: CRAZYHOUSE_XIANGQI_CARD_FEN,
    localized: true,
  },
  jungle: { variant: 'jungle', fen: JUNGLE_CARD_FEN },
  'jungle-flip': { variant: 'jungle-flip', fen: JUNGLE_FLIP_CARD_FEN },
  pikafish: { variant: 'xiangqi', fen: PIKAFISH_CARD_FEN, localized: true },
  // Source: shortest-stalemate-xiangqi.ts BLACK_STALEMATE_SVG, final ply 21.
  'shortest-stalemate-xiangqi': {
    variant: 'xiangqi',
    fen: '1Cbakabn1/4r2R1/4c4/4C4/2R6/9/2P1P1P1P/8N/9/1NBAKAB2 b - - 0 11',
    localized: true,
    wrapTitle: true,
  },
  // Source: helpmates-in-xiangqi.ts HELPMATE_THUMBNAIL, introMate().
  'helpmates-in-xiangqi': {
    variant: 'xiangqi',
    fen: '1nbakab1r/r3n4/2c2N3/2p5p/9/9/9/9/9/3K5 b - - 4 3',
    localized: true,
    wrapTitle: true,
  },
  // Source: jieqi-puzzle-search.ts JIEQI_PUZZLE_THUMBNAIL / lotteryDealt,
  // public fields only: X/x remain backs, with no sixth-field deal to expose.
  'jieqi-puzzle-search': {
    variant: 'jieqi',
    fen: 'x3k3x/9/5R3/4p4/4bnb1p/5N3/8X/2P2A1P1/4C4/4K3X b R0A0C0P0N0B2r0a0c0p1n1b0 0 28',
    orientation: 'black',
    localized: true,
    wrapTitle: true,
  },
  // Source: xiangqi-endgames.ts THUMBNAIL_STATE, chariot-vs-horse-two-elephants-fortress.
  'xiangqi-endgames': {
    variant: 'xiangqi',
    fen: '4k4/9/4n3b/4R4/6b2/9/9/9/4K4/9 r - - 0 1',
    localized: true,
    wrapTitle: true,
  },
  // Source: duck-xiangqi-tree-diagrams.ts duckTreeThumbnailSvg / h3-e3,
  // before choosing a duck destination (the thumbnail has no duck on it).
  'duck-xiangqi-game-tree': {
    variant: 'duck-xiangqi',
    fen: 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C2C4/9/RNBAKABNR b - - 0 1 -',
    localized: true,
    wrapTitle: true,
  },
  'en-passant-under-fog': { board: EN_PASSANT_ARTICLE_BOARD, localized: true, wrapTitle: true },
  // Source: most-played-move.ts KINGS_GAMBIT_D6, White at the bottom.
  'most-played-move': {
    variant: 'dark-chess',
    fen: 'rnbqkbnr/ppp2ppp/3p4/4p3/4PP2/8/PPPP2PP/RNBQKBNR w KQkq - 0 3',
    localized: true,
    wrapTitle: true,
  },
  // Source: chess960-starting-positions.ts SP_783, QRKNRNBB. The sole
  // deliberate start-position exception: the article ranks starting positions.
  'chess960-starting-positions': {
    variant: 'dark-chess',
    fen: 'qrknrnbb/pppppppp/8/8/8/8/PPPPPPPP/QRKNRNBB w - - 0 1',
    localized: true,
    wrapTitle: true,
  },
  // Source: lichess-analysis-accuracy.ts ZHIGALKO_QD7, Black at the bottom.
  'lichess-analysis-accuracy': {
    variant: 'dark-chess',
    fen: '2rr2k1/p1q1bppp/bp2pn2/4B3/1Pp5/6P1/PQ1NPPBP/3RR1K1 b - - 0 20',
    orientation: 'black',
    localized: true,
    wrapTitle: true,
  },
  // The jieqi rules card's middlegame: the thumbnail is a shuffled start, and a
  // card never shows one. Backs carry no role, as on the rules card.
  'jieqi-openings': { variant: 'jieqi', fen: JIEQI_CARD_FEN, localized: true, wrapTitle: true },
  'khai-cuoc-co-up': { variant: 'jieqi', fen: JIEQI_CARD_FEN, wrapTitle: true },
  // Source: riverbank-cannon-diagrams.ts RB_THUMBNAIL / ARRIVED after b3-b5.
  'riverbank-cannon': {
    variant: 'xiangqi',
    fen: 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/1C7/P1P1P1P1P/7C1/9/RNBAKABNR b - - 1 1',
    localized: true,
    wrapTitle: true,
  },
  // Source: dou-shou-qi-engine.ts first example, xzzhAld5/QP3lG9Cf ply 88;
  // replayed from the public study and visually matched to thumbnail.png.
  'dou-shou-qi-engine': {
    variant: 'jungle',
    fen: '7/3d3/1cep3/t2E3/2R1r2/3T3/L6/2D2l1/4W2 r 14 45',
    localized: true,
    wrapTitle: true,
  },
  // Source: jungle-den-term.ts POSITION_FEN, matching its image thumbnail.
  'jungle-den-term': {
    variant: 'jungle',
    fen: '6l/1tc2d1/3ep2/3T3/7/1R2r2/1PL1W2/3DCE1/7 b 0 20',
    localized: true,
    wrapTitle: true,
  },
  gomoku: { board: gomokuRulesCardBoard(), localized: true },
};

/** The page languages a card has its own version for, as route prefixes. */
export const ARTICLE_OG_LANGS = ['zh-hans', 'zh-hant'] as const;
export type ArticleOgLang = (typeof ARTICLE_OG_LANGS)[number];

export function isArticleOgLang(value: string): value is ArticleOgLang {
  return (ARTICLE_OG_LANGS as readonly string[]).includes(value);
}

/** Slugs whose card has a zh version per script (`?lang=zh-hans|zh-hant`):
 *  the board captioned with the page's own zh title. Xiangqi-family cards use
 *  the traditional (hanzi) set, as the site does by default (memory
 *  piece_set_default_by_locale_settled); one card URL per page language lets
 *  the card follow. Every one has published zh titles (og-image.test.ts).
 *  Mirrored by the web build (apps/web/src/article-og-image.ts); og-image.test.ts
 *  pins the two. */
export const ARTICLE_OG_ZH_SLUGS: readonly string[] = Object.entries(BOARD_POSITION_CARDS)
  .filter(([, entry]) => entry.localized)
  .map(([slug]) => slug);

// ARTICLE_OG_POSITIONS (board-render) is keyed by the chess positions' original
// names, which the web's article thumbnails still use; the page slugs moved to
// 'fog-*' in the dark->fog rename and the cards went missing for two months.
// The slug->key hop lives here so the shared map does not have to move.
const ARTICLE_POSITION_KEY: Record<string, string> = {
  'fog-chess': 'dark-chess',
  'fog-chess-concepts': 'dark-chess-concepts',
};

/** Bumped when the article card's LOOK changes. Article image URLs carried no
 *  version before v2, so scrapers hold the old cards under the bare URL; the
 *  page meta now appends ?v= (server-static-pages.ts). */
//  v3 (2026-09-25): Chinese characters in a title render (Noto Sans SC in
//  og-raster.ts); the player cards had shown them as empty boxes.
//  v5 (2026-10-11): banqi shows a game under way, not 32 face-down tiles, and
//  its outline meets the board's rounded corner; a rules title with "Rules"
//  mid-title (banqi, jieqi, jungle, flip jungle) no longer gets a second one;
//  pikafish gets a board card instead of the site card. The ?lang= and
//  ?aspect= URLs are new with v5, so no older URL ever named them.
//  v6 (2026-10-15): the piece look of 2026-10-14: one dark ring on both sides, pieces at 98% of the point gap (banqi 92%), no shadow, full-size face-down backs, Jungle rounded squares.
//  v7 (2026-10-15): the international pieces with smooth edges, one line width on the straight figures.
//  v8: articles without a dedicated card use their thumbnail art, centre-cropped.
export const ARTICLE_OG_IMAGE_VERSION = 8;

/** The page's wide card URL (og:image), as the server-rendered article shell
 *  writes it. A zh page (`langPrefix` zh-hans / zh-hant) of a slug with a zh
 *  card gets its own script's. The prerender writes the same URLs from the web
 *  mirror. */
export function articleOgImageUrl(host: string, slug: string, langPrefix?: string): string {
  const base = `${host}/og/article/${encodeURIComponent(slug)}.png?v=${ARTICLE_OG_IMAGE_VERSION}`;
  const lang = langPrefix?.toLowerCase();
  return lang && isArticleOgLang(lang) && ARTICLE_OG_ZH_SLUGS.includes(slug)
    ? `${base}&lang=${lang}`
    : base;
}

/** Slugs whose card is hand-drawn (a chart, a timeline, a photo, an art
 *  composition) and has no board to re-frame, so it has no aspect versions: the
 *  Article JSON-LD keeps its one wide card. Mirrored by the web build
 *  (apps/web/src/article-og-image.ts); og-image.test.ts pins the two. */
export const ARTICLE_OG_WIDE_ONLY_SLUGS: readonly string[] = Object.keys(CUSTOM_ARTICLE_OG_SVGS);

/** The board a page's position card shows, or null when the slug has none. */
export function positionCardBoard(slug: string): ArticleCardBoard | null {
  const entry = BOARD_POSITION_CARDS[slug];
  if (!entry) return null;
  if ('board' in entry) return entry.board;
  const resolved = resolvePositionOg(entry.variant, entry.fen);
  if (!resolved) return null;
  let board = resolved.board;
  if (entry.redFog && board.kind === 'intersection') {
    const parsed = parseStandardXiangqiFen(entry.fen, 'og-card');
    if (!parsed.ok) return null;
    const state = parsed.state;
    const visible = new Set(
      getXiangqiPlayerView(state, 'red').visibleSquares.map((square) => square as string),
    );
    const fog: Array<{ file: number; rank: number }> = [];
    for (let file = 0; file < board.files; file += 1) {
      for (let rank = 1; rank <= board.ranks; rank += 1) {
        if (!visible.has(`${String.fromCharCode(97 + file)}${rank}`)) fog.push({ file, rank });
      }
    }
    const shown = (at: { file: number; rank: number }) =>
      visible.has(`${String.fromCharCode(97 + at.file)}${at.rank}`);
    board = {
      ...board,
      pieces: board.pieces.filter(shown),
      extras: board.extras.filter(shown),
      fog,
    };
  }
  if (entry.orientation && (board.kind === 'intersection' || board.kind === 'chess')) {
    board = { ...board, orientation: entry.orientation };
  }
  return board;
}

/** A single chess position article's board. */
function articlePositionBoard(position: ArticleOgPosition): PositionOgBoard {
  return {
    kind: 'chess',
    pieces: position.pieces,
    ...(position.fogSquares ? { fogSquares: position.fogSquares } : {}),
    ...(position.orientation ? { orientation: position.orientation } : {}),
  };
}

/** The site card re-framed for an aspect: logo and wordmark, centred, no
 *  tagline (it is what a crop or a 150px thumbnail loses first). What an
 *  article with no card of its own offers in its JSON-LD, the same as its
 *  og:image falls back to the wide site card. */
export function renderDefaultOgAspectSvg(logoHref: string, aspect: CardAspect): string {
  const { width, height } = CARD_ASPECT_FRAMES[aspect];
  const logoSize = Math.round(height * 0.4);
  const wordmarkSize = 56;
  const gap = 64;
  const top = (height - (logoSize + gap + wordmarkSize * 0.72)) / 2;
  const logo = logoMarkImage(logoHref, (width - logoSize) / 2, top, logoSize);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    paperBackground(width, height),
    logo,
    `<text x="${width / 2}" y="${top + logoSize + gap + wordmarkSize * 0.72}" text-anchor="middle" fill="${SITE_CARD_INK}" font-family="${OG_FONT}" font-size="${wordmarkSize}" font-weight="800" letter-spacing="8">MISTBOARD</text>`,
    `</svg>`,
  ].join('');
}

/** The wide card's title. Page H1s drift on the word "Rules" (some rules
 *  pages carry it, some don't); the card says it once, so a shared rules link
 *  always reads as one. A title that already has it anywhere keeps its own
 *  ("Banqi Rules (Chinese Dark Chess)" had become "... Dark Chess) Rules"). */
export function articleCardTitle(kind: 'rules' | 'article', title: string): string {
  return kind === 'rules' && !/\bRules\b/.test(title) ? `${title} Rules` : title;
}

/** A zh card's title: the page's published zh title up to its full-width
 *  colon. Several zh titles carry a search subtitle after it ("暗棋規則：玩法
 *  詳解與免費線上對弈"); the card keeps the name ("暗棋規則"), as the English
 *  card keeps "Banqi Rules (Chinese Dark Chess)". A head that adds "and how to
 *  play" for search ("暗棋規則與玩法", #1349) drops it too, so the card name
 *  stays one line at full size. Every zh rules title already says 规则 / 規則,
 *  so no suffix is added. */
export function articleCardTitleZh(title: string): string {
  const head = title
    .split('：')[0]!
    .trim()
    .replace(/(規則|规则)[與与]玩法$/u, '$1');
  return head || title;
}

export async function serveArticleOgImage(params: {
  slug: string;
  title: string;
  kind: 'rules' | 'article';
  response: ServerResponse;
  staticDir: string;
  /** One of the JSON-LD shapes; absent for the wide og:image card. The route
   *  rejects any other value before it gets here. */
  aspect?: CardAspect;
  /** A zh page's card: hanzi pieces and the page's zh title. Only a slug in
   *  ARTICLE_OG_ZH_SLUGS with published zh titles has one; any other slug
   *  answers 404 rather than its English card under a URL that promised zh. */
  lang?: ArticleOgLang;
  /** The article's published zh titles (ARTICLE_META), read when `lang` is set. */
  zhTitles?: ArticleZhTitles;
}): Promise<void> {
  const { slug, kind, response, staticDir, aspect, lang } = params;
  // Rules remain directly readable for review, but their hidden playtest card
  // must not be served (including from cache) without the server's opt-in.
  if (slug === 'gomoku' && !gomokuEnabled()) {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('Gomoku rules card is disabled');
    return;
  }
  const zhTitle = lang ? params.zhTitles?.[lang] : undefined;
  if (lang && (!ARTICLE_OG_ZH_SLUGS.includes(slug) || !zhTitle)) {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    response.end(`no ${lang} card for ${slug}: it has no localized board or no ${lang} page`);
    return;
  }
  const pieceSet: CardPieceSet = lang ? 'traditional' : 'international';
  const custom = CUSTOM_ARTICLE_OG_SVGS[slug];
  const position = ARTICLE_OG_POSITIONS[ARTICLE_POSITION_KEY[slug] ?? slug];
  const boardCard = BOARD_POSITION_CARDS[slug];
  if (aspect) {
    await serveArticleAspectImage({
      slug,
      aspect,
      custom,
      position,
      response,
      staticDir,
      pieceSet,
    });
    return;
  }
  const key = `article:v${ARTICLE_OG_IMAGE_VERSION}:${slug}:${lang ?? 'en'}`;
  const cached = cacheGet(key);
  if (cached) {
    writePng(response, cached, 'HIT');
    return;
  }
  if (!custom && !position && !boardCard) {
    let png: Buffer | null = null;
    try {
      if (isArticleThumbSlug(slug)) {
        const source = await fs.readFile(
          resolve(staticDir, 'thumb', 'article', `${slug}.svg`),
          'utf8',
        );
        png = await renderArticleThumbnail(source, staticDir, 'og', ARTICLE_OG_FITS[slug]);
      }
    } catch {
      // Missing art and failed renders must remain a usable share link.
      png = null;
    }
    if (!png) {
      redirectToDefault(response);
      return;
    }
    cacheSet(key, png);
    writePng(response, png, 'MISS');
    return;
  }
  const wrapTitle = boardCard?.wrapTitle;
  const title = zhTitle
    ? wrapTitle
      ? zhTitle
      : articleCardTitleZh(zhTitle)
    : articleCardTitle(kind, params.title);
  const art = await loadCardArt(staticDir);
  const board = positionCardBoard(slug);
  const svg = custom
    ? await custom(title, { staticDir })
    : board
      ? renderBoardCard(board, art, { title: [title], wrapTitle }, pieceSet)
      : renderArticleOgSvg(title, position!);
  const png = await svgToPng(svg);
  cacheSet(key, png);
  writePng(response, png, 'MISS');
}

/** An aspect card: the page's board re-framed, or the site card re-framed for a
 *  page with no card of its own. A hand-drawn card has none and 404s rather
 *  than standing in a wide image under an aspect URL. */
async function serveArticleAspectImage(params: {
  slug: string;
  aspect: CardAspect;
  custom: unknown;
  position: ArticleOgPosition | undefined;
  response: ServerResponse;
  staticDir: string;
  pieceSet: CardPieceSet;
}): Promise<void> {
  const { slug, aspect, response, staticDir, pieceSet } = params;
  if (params.custom) {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    response.end(`no ${aspect} card for ${slug}: its card has no board to re-frame`);
    return;
  }
  const board =
    positionCardBoard(slug) ?? (params.position ? articlePositionBoard(params.position) : null);
  // Cards with no board share one site card per aspect.
  const key = `article:v${ARTICLE_OG_IMAGE_VERSION}:${aspect}:${board ? `${slug}:${pieceSet}` : '(site)'}`;
  const cached = cacheGet(key);
  if (cached) {
    writePng(response, cached, 'HIT');
    return;
  }
  const svg = board
    ? renderBoardAspectCard(board, await loadCardArt(staticDir), aspect, pieceSet)
    : renderDefaultOgAspectSvg(await loadLogoMarkHref(staticDir), aspect);
  const png = await svgToPng(svg);
  cacheSet(key, png);
  writePng(response, png, 'MISS');
}

/** Bumped when the study card's LOOK changes, so scrapers holding an old PNG
 *  under the immutable Cache-Control re-fetch. Content changes need no bump: a
 *  chapter's diagram is its start position, which does not move.
 *
 *  v2: titles wrap to two lines instead of truncating at 24 characters. v1 cards
 *  are already at the CDN edge and in scraper caches under `?v=1` with a
 *  one-year immutable max-age, so without this bump every card that was fetched
 *  while v1 was live would keep showing the cut-off title indefinitely. */
//  v3 (2026-09-12): the live board and the site's default piece set, board at
//  full height with the title beside it (og-card-board.ts). */
//  v4 (2026-09-25): Chinese study and chapter titles render instead of boxes.
//  v6 (2026-10-15): the piece look of 2026-10-14: one dark ring on both sides, pieces at 98% of the point gap (banqi 92%), no shadow, full-size face-down backs, Jungle rounded squares.
//  v7 (2026-10-15): the international pieces with smooth edges, one line width on the straight figures.
export const STUDY_OG_IMAGE_VERSION = 7;

// Per-composition share card: the chapter's own starting diagram plus its name.
// A 排局 IS its diagram, so a link to one composition should preview that
// composition rather than the site's generic card. Chapters that begin from the
// standard opening (the game volumes) render the standard start.
//
// Only xiangqi chapters render a board; other variants fall back to the default
// card rather than guessing a renderer, per the fail-closed dispatch rule.
/** The chapter a study's share card may draw, or null for the default card.
 *  Unlisted and private studies get no generated card: an OG image is a public
 *  artifact served without auth, so rendering one would publish a non-public
 *  study's position to anyone who guessed the id. A study with an admin-only
 *  chapter (an unreleased variant) gets none either, whichever chapter is
 *  asked for: a crawler is never an admin. Only xiangqi chapters have a card. */
export function studyOgChapter<C extends { id: string; ordinal: number; variant: string }>(
  study: { visibility: string; chapters: readonly C[] } | null,
  chapterId?: string,
): C | null {
  if (study?.visibility !== 'public' || studyHasAdminOnlyChapter(study)) return null;
  const chapters = [...study.chapters].sort((a, b) => a.ordinal - b.ordinal);
  const chapter = chapterId ? chapters.find((c) => c.id === chapterId) : chapters[0];
  return chapter?.variant === 'xiangqi' ? chapter : null;
}

export async function serveStudyOgImage(params: {
  studyId: string;
  chapterId?: string;
  response: ServerResponse;
  /** The web build, for the piece art. Absent (tests) = glyph fallback. */
  staticDir?: string;
}): Promise<void> {
  const { chapterId, response, studyId } = params;
  const key = `study:v${STUDY_OG_IMAGE_VERSION}:${studyId}:${chapterId ?? ''}`;
  const cached = cacheGet(key);
  if (cached) {
    writePng(response, cached, 'HIT');
    return;
  }

  const study = await persistence.getStudyById(studyId).catch(() => null);
  const chapter = studyOgChapter(study, chapterId);
  if (!chapter) {
    redirectToDefault(response);
    return;
  }
  const pieces = studyChapterOgPieces(chapter.root);
  if (!pieces) {
    redirectToDefault(response);
    return;
  }

  // The caption column beside a 9x10 board is ~530px: about 22 half-width
  // characters a line at the card's title size, three lines at most.
  const lines = fitStudyTitleLines(chapter.name, 22, 3);
  const art = params.staticDir ? await loadCardArt(params.staticDir) : new Map();
  const board: PositionOgBoard = {
    kind: 'intersection',
    files: 9,
    ranks: 10,
    riverBetweenRanks: [5, 6],
    palaces: [
      { fileLo: 3, fileHi: 5, rankLo: 1, rankHi: 3 },
      { fileLo: 3, fileHi: 5, rankLo: 8, rankHi: 10 },
    ],
    pieces,
    extras: [],
  };
  const svg = renderBoardCard(board, art, { title: lines });
  const png = await svgToPng(svg);
  cacheSet(key, png);
  writePng(response, png, 'MISS');
}

// Composition titles are sentences, not names: "Small opposing cannons give up
// the elephant to trap the chariot" is 63 characters, and 50 of the 52 published
// chapter titles exceed the 24-char cap `truncateName` applies to player names on
// the game card. That cap is right there (two names share the canvas) and wrong
// here (one title owns it), so the study card wraps to two lines instead.
//
// Width is measured in half-widths because a CJK title occupies roughly twice
// the advance per character, and these titles come in both scripts.
const STUDY_TITLE_LINE_HALFWIDTHS = 46;
const STUDY_TITLE_MAX_LINES = 2;

function halfWidths(text: string): number {
  let total = 0;
  for (const ch of text) {
    // Rough but sufficient: CJK ideographs, kana, and full-width forms are wide.
    total += /[ᄀ-ᅟ⺀-꓏ꥠ-꥿가-힣豈-﫿︐-︙︰-﹯＀-｠￠-￦]/.test(ch) ? 2 : 1;
  }
  return total;
}

/** Wrap a title into at most two lines, breaking on spaces where the script has
 *  them and on characters where it does not (CJK). Overflow past the last line is
 *  ellipsized, so a pathological title degrades instead of overrunning the card. */
export function fitStudyTitleLines(
  title: string,
  perLine = STUDY_TITLE_LINE_HALFWIDTHS,
  maxLines = STUDY_TITLE_MAX_LINES,
): string[] {
  const trimmed = title.trim();
  if (!trimmed) return [''];
  if (halfWidths(trimmed) <= perLine) return [trimmed];

  const tokens = trimmed.includes(' ') ? trimmed.split(/\s+/) : Array.from(trimmed);
  const joiner = trimmed.includes(' ') ? ' ' : '';
  const lines: string[] = [];
  let current = '';
  for (const token of tokens) {
    const candidate = current ? `${current}${joiner}${token}` : token;
    if (halfWidths(candidate) <= perLine) {
      current = candidate;
      continue;
    }
    if (current) lines.push(current);
    current = token;
    if (lines.length === maxLines) break;
  }
  if (lines.length < maxLines && current) lines.push(current);

  if (lines.length === maxLines) {
    // Anything that did not fit is dropped, so mark the truncation.
    const consumed = lines.join(joiner);
    if (consumed.length < trimmed.length) {
      const last = lines[maxLines - 1]!;
      lines[maxLines - 1] = `${trimTo(last, perLine - 1, joiner)}…`;
    }
  }
  return lines;
}

function trimTo(line: string, perLine: number, joiner: string): string {
  let out = line;
  while (halfWidths(out) > perLine && out.length > 0) {
    out =
      joiner === ' ' ? out.slice(0, out.lastIndexOf(' ')) || out.slice(0, -1) : out.slice(0, -1);
  }
  return out;
}

/** A chapter's start position as OG pieces: its hand-set `rootFen` when it has
 *  one (every composition does), otherwise the standard xiangqi start (the game
 *  volumes begin from the normal opening). Returns null on an unparseable FEN so
 *  the caller falls back to the default card rather than rendering a wrong board. */
export function studyChapterOgPieces(root: unknown): XiangqiOgPiece[] | null {
  const rootFen =
    root && typeof root === 'object' && typeof (root as { rootFen?: unknown }).rootFen === 'string'
      ? (root as { rootFen: string }).rootFen
      : undefined;
  let board: Record<string, { color: 'red' | 'black'; role: XiangqiOgPiece['role'] } | undefined>;
  // PRESENT-but-unparseable (including empty) is a failure, not an absence. A
  // chapter that carries a rootFen is a composition, so falling through to the
  // standard start would publish a board the study does not hold.
  if (rootFen !== undefined) {
    const parsed = parseStandardXiangqiFen(rootFen, 'og-card');
    if (!parsed.ok) return null;
    board = parsed.state.board as typeof board;
  } else {
    board = createInitialXiangqiState('og-card').board as typeof board;
  }
  return Object.entries(board).flatMap(([square, piece]) =>
    piece ? [{ ...xqOgCoord(square), color: piece.color, role: piece.role }] : [],
  );
}

// One footer line carries both brand and title (muted brand, bright title),
// so the hero gets the rest of the canvas.
function ogFooterLine(title: string, y: number): string {
  return `<text x="${OG_WIDTH / 2}" y="${y}" text-anchor="middle" font-family="${FONT}" font-size="34"><tspan fill="#9ca3af" font-weight="600" letter-spacing="1">MISTBOARD</tspan><tspan fill="#5b6470">  ·  </tspan><tspan fill="#f3f4f6" font-weight="700">${escapeXml(title)}</tspan></text>`;
}

// Reads a file from the built web bundle as a data URI, so card SVGs can
// embed site assets (piece art, article art) without resvg needing network
// or filesystem access at raster time.
async function fileDataUri(staticDir: string, relPath: string, mime: string): Promise<string> {
  const buf = await fs.readFile(resolve(staticDir, relPath));
  return `data:${mime};base64,${buf.toString('base64')}`;
}

// Shogi4 start-position art. Geometry mirrors SHOGI4_RULES_THUMBNAIL in
// apps/web/src/shogi4-rules-diagrams.ts (generated from the shogi4 repo's
// gen_rules_diagrams.py); if that art regenerates differently, update this
// list with it. Images rotate 180° around their own center for the far side.
const SHOGI4_CARD_PIECES: Array<{ href: string; x: number; y: number; rotated?: boolean }> = [
  { href: 'shogi4/pieces/crane.png', x: 11.2, y: 193.2 },
  { href: 'shogi4/pieces/fox.png', x: 71.2, y: 193.2 },
  { href: 'shogi4/pieces/raccoon.png', x: 131.2, y: 193.2 },
  { href: 'shogi4/pieces/tapir.png', x: 191.2, y: 193.2 },
  { href: 'shogi4/pieces/carp.png', x: 11.2, y: 133.2 },
  { href: 'shogi4/pieces/dark/carp.png', x: 191.2, y: 73.2, rotated: true },
  { href: 'shogi4/pieces/dark/tapir.png', x: 11.2, y: 13.2, rotated: true },
  { href: 'shogi4/pieces/dark/raccoon.png', x: 71.2, y: 13.2, rotated: true },
  { href: 'shogi4/pieces/dark/fox.png', x: 131.2, y: 13.2, rotated: true },
  { href: 'shogi4/pieces/pheasant.png', x: 191.2, y: 13.2, rotated: true },
];

async function renderShogi4OgSvg(title: string, ctx: ArticleOgContext): Promise<string> {
  const boardSize = 500;
  const boardY = 36;
  const boardX = (OG_WIDTH - boardSize) / 2;
  const pieceSize = 57.6;
  const uris = new Map<string, string>();
  for (const piece of SHOGI4_CARD_PIECES) {
    if (!uris.has(piece.href)) {
      uris.set(piece.href, await fileDataUri(ctx.staticDir, piece.href, 'image/png'));
    }
  }
  const inner: string[] = [
    `<rect x="10" y="12" width="240" height="240" rx="9" fill="#f4ead2" stroke="#c9b07f" stroke-width="2"/>`,
  ];
  for (const i of [0, 1, 2]) {
    const offset = 70 + i * 60;
    inner.push(
      `<line x1="${offset}" y1="13" x2="${offset}" y2="251" stroke="#ddcca6" stroke-width="1"/>`,
    );
    inner.push(
      `<line x1="11" y1="${offset + 2}" x2="249" y2="${offset + 2}" stroke="#ddcca6" stroke-width="1"/>`,
    );
  }
  for (const piece of SHOGI4_CARD_PIECES) {
    const rotate = piece.rotated
      ? ` transform="rotate(180 ${piece.x + pieceSize / 2} ${piece.y + pieceSize / 2})"`
      : '';
    inner.push(
      `<image href="${uris.get(piece.href)}" x="${piece.x}" y="${piece.y}" width="${pieceSize}" height="${pieceSize}"${rotate}/>`,
    );
  }
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${OG_WIDTH}" height="${OG_HEIGHT}" viewBox="0 0 ${OG_WIDTH} ${OG_HEIGHT}">`,
    `<rect width="${OG_WIDTH}" height="${OG_HEIGHT}" fill="#0f1115"/>`,
    `<svg x="${boardX}" y="${boardY}" width="${boardSize}" height="${boardSize}" viewBox="0 0 262 262">${inner.join('')}</svg>`,
    ogFooterLine(title, boardY + boardSize + 48),
    `</svg>`,
  ].join('');
}

// Xiangqi Mahjong's card is a winning hand on the table's tiles (ivory face,
// jade backing; apps/web/src/xiangqi-mahjong-tile-svg.ts at 4x), drawn as
// vectors at output size with the piece art picked for that size. The hand is
// the rules page's worked example (XMJ32_WORKED): red Chariot, Horse, Cannon
// with the two Generals as the pair; og-image.test.ts runs it through
// xmjWinShape so the card cannot show a hand the game would not call a win.
export const XMJ_OG_HAND: readonly (readonly XmjTile[])[] = [
  ['rR', 'rH', 'rC'],
  ['rK', 'bK'],
];
const XMJ_OG_GROUP_LABELS = ['set', 'pair'] as const;
const XMJ_OG_ROLES: Readonly<Record<XmjPiece, string>> = {
  K: 'general',
  A: 'advisor',
  E: 'elephant',
  R: 'chariot',
  H: 'horse',
  C: 'cannon',
  P: 'soldier',
};

function xmjOgTile(
  art: Awaited<ReturnType<typeof loadCardArt>>,
  tile: XmjTile,
  x: number,
  y: number,
  scale: number,
): string {
  const w = 44 * scale;
  const h = 58 * scale;
  const rx = 6 * scale;
  const depth = 5 * scale;
  const pieceSize = 52 * scale;
  const ink = tileColor(tile) === 'r' ? 'red' : 'black';
  const role = XMJ_OG_ROLES[tilePiece(tile)];
  return [
    `<rect x="${x}" y="${y + depth}" width="${w}" height="${h}" rx="${rx}" fill="#22684f"/>`,
    `<rect x="${x}" y="${y + depth - scale}" width="${w}" height="${h}" rx="${rx}" fill="#2f8a70"/>`,
    `<rect x="${x}" y="${y + scale}" width="${w}" height="${h}" rx="${rx}" fill="#ded3b8"/>`,
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="#fbf7ec" stroke="#ded3b8" stroke-width="${scale}"/>`,
    `<path d="M${x + scale} ${y + h * 0.6}H${x + w - scale}V${y + h - rx}a${rx - scale} ${rx - scale} 0 0 1-${rx - scale} ${rx - scale}H${x + rx}a${rx - scale} ${rx - scale} 0 0 1-${rx - scale}-${rx - scale}Z" fill="#efe7d2" fill-opacity="0.7"/>`,
    `<path d="M${x + rx} ${y + 1.5 * scale}H${x + w - rx}" stroke="#fff" stroke-opacity="0.9" stroke-width="${scale}"/>`,
    xiangqiFigureSvg(art, ink, role, x + (w - pieceSize) / 2, y + (h - pieceSize) / 2, pieceSize),
  ].join('');
}

async function renderXiangqiMahjongOgSvg(title: string, ctx: ArticleOgContext): Promise<string> {
  const art = await loadCardArt(ctx.staticDir);
  const scale = 4;
  const tileW = 44 * scale;
  const tileGap = 6 * scale;
  const groupGap = 22 * scale;
  const tileY = 132;
  const tileBottom = tileY + (58 + 5) * scale;
  const tiles = XMJ_OG_HAND.flat().length;
  const width =
    tiles * tileW + (tiles - XMJ_OG_HAND.length) * tileGap + (XMJ_OG_HAND.length - 1) * groupGap;
  let x = (OG_WIDTH - width) / 2;
  const parts: string[] = [];
  XMJ_OG_HAND.forEach((group, index) => {
    const groupX = x;
    for (const tile of group) {
      parts.push(xmjOgTile(art, tile, x, tileY, scale));
      x += tileW + tileGap;
    }
    x += groupGap - tileGap;
    const groupEnd = x - groupGap;
    const bracketY = tileBottom + 22;
    parts.push(
      `<path d="M${groupX + 4} ${bracketY - 10}V${bracketY}H${groupEnd - 4}V${bracketY - 10}" fill="none" stroke="#5b6470" stroke-width="3"/>`,
      `<text x="${(groupX + groupEnd) / 2}" y="${bracketY + 38}" text-anchor="middle" font-family="${FONT}" font-size="28" fill="#9ca3af">${XMJ_OG_GROUP_LABELS[index]}</text>`,
    );
  });
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${OG_WIDTH}" height="${OG_HEIGHT}" viewBox="0 0 ${OG_WIDTH} ${OG_HEIGHT}">`,
    `<rect width="${OG_WIDTH}" height="${OG_HEIGHT}" fill="#0f1115"/>`,
    ...parts,
    ogFooterLine(title, 36 + 500 + 48),
    `</svg>`,
  ].join('');
}

function xqOgCoord(square: string): { file: number; rank: number } {
  return { file: square.charCodeAt(0) - 97, rank: Number(square.slice(1)) };
}

// Misty's card is the article's art rather than a board: the image centered
// like a board tile, title below.
async function renderMistyOgSvg(title: string, ctx: ArticleOgContext): Promise<string> {
  const artSize = 500;
  const artY = 36;
  const artX = (OG_WIDTH - artSize) / 2;
  const uri = await fileDataUri(ctx.staticDir, 'article-thumbs/misty.jpg', 'image/jpeg');
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${OG_WIDTH}" height="${OG_HEIGHT}" viewBox="0 0 ${OG_WIDTH} ${OG_HEIGHT}">`,
    `<rect width="${OG_WIDTH}" height="${OG_HEIGHT}" fill="#0f1115"/>`,
    `<clipPath id="misty-art"><rect x="${artX}" y="${artY}" width="${artSize}" height="${artSize}" rx="10"/></clipPath>`,
    `<image href="${uri}" x="${artX}" y="${artY}" width="${artSize}" height="${artSize}" preserveAspectRatio="xMidYMid slice" clip-path="url(#misty-art)"/>`,
    ogFooterLine(title, artY + artSize + 48),
    `</svg>`,
  ].join('');
}

// A player page's card is the player: the same face crop the index card uses,
// landscape, title below. Same shape as Misty's card with a wider frame,
// because a face crop is 3:2 and a square would cut the sides off it. One
// renderer for every player page; the face crop is the only thing that varies.
// `whole` is a small portrait with no landscape crop (a 300x380 photo): drawn
// whole at its own pixel size, centred in the frame, never cropped or upscaled.
function playerFaceOgSvg(facePath: string, whole?: { width: number; height: number }) {
  return async (title: string, ctx: ArticleOgContext): Promise<string> => {
    const artW = whole?.width ?? 660;
    const artH = 420;
    const artY = 36;
    const artX = (OG_WIDTH - artW) / 2;
    const imgH = whole?.height ?? artH;
    const imgY = artY + (artH - imgH) / 2;
    const uri = await fileDataUri(ctx.staticDir, facePath, 'image/jpeg');
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${OG_WIDTH}" height="${OG_HEIGHT}" viewBox="0 0 ${OG_WIDTH} ${OG_HEIGHT}">`,
      `<rect width="${OG_WIDTH}" height="${OG_HEIGHT}" fill="#0f1115"/>`,
      `<clipPath id="player-face-art"><rect x="${artX}" y="${imgY}" width="${artW}" height="${imgH}" rx="10"/></clipPath>`,
      `<image href="${uri}" x="${artX}" y="${imgY}" width="${artW}" height="${imgH}" preserveAspectRatio="xMidYMid slice" clip-path="url(#player-face-art)"/>`,
      ogFooterLine(title, artY + artH + 48),
      `</svg>`,
    ].join('');
  };
}

// The skill-vs-luck card is the article's thesis in one image: the exhibit
// game as played against the same game with every flip at its average tile.
// Series are generated from the mined game (banqi-luck-og-data.ts).
/**
 * The champions article's card is its chart: the shape (a green cascade turning
 * red from 2005) is the one thing that survives being viewed at feed size, and
 * it is the only image on the page a reader would recognise later.
 *
 * Row labels are dropped: 22 names at card scale are illegible, and the card
 * has the title for identification. The generator is the same one the article
 * figure uses, called with an explicit palette because there is no stylesheet
 * out here.
 */
/**
 * The champions card and the world title card are the same card with a
 * different chart and a different eyebrow. Sharing the body is the same
 * decision as sharing the chart renderer: they are a pair, and two copies is
 * how a pair stops matching.
 */
function renderTimelineOgSvg(title: string, eyebrow: string, chart: string): string {
  // The generator emits a full <svg>; strip its wrapper and place the content
  // on the card canvas rather than nesting one root inside another.
  const inner = chart.replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '');
  const viewBox = chart.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/);
  const cw = Number(viewBox?.[1] ?? 920);
  const ch = Number(viewBox?.[2] ?? 500);
  const margin = 56;
  const availW = OG_WIDTH - margin * 2;
  const availH = 452;
  const scale = Math.min(availW / cw, availH / ch);
  const dx = (OG_WIDTH - cw * scale) / 2;
  const dy = 84;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${OG_WIDTH}" height="${OG_HEIGHT}" viewBox="0 0 ${OG_WIDTH} ${OG_HEIGHT}">`,
    `<rect width="${OG_WIDTH}" height="${OG_HEIGHT}" fill="#0f1115"/>`,
    `<text x="${margin}" y="58" font-family="${FONT}" font-size="26" fill="#9ba39a" font-weight="700">${eyebrow}</text>`,
    `<g transform="translate(${dx.toFixed(1)} ${dy}) scale(${scale.toFixed(4)})">${inner}</g>`,
    ogFooterLine(title, dy + ch * scale + 62),
    `</svg>`,
  ].join('');
}

const OG_TIMELINE_PALETTE = {
  bar: '#5da271',
  barBanned: '#c96f62',
  text: '#f4f6ef',
  muted: '#9ba39a',
  border: '#3a4048',
};

function renderChampionsOgSvg(title: string): string {
  return renderTimelineOgSvg(
    title,
    '57 CHAMPIONSHIPS \u00b7 22 WINNERS \u00b7 1956-2025',
    xiangqiChampionTimelineSvg({
      labels: false,
      legend: false,
      credit: false,
      palette: OG_TIMELINE_PALETTE,
    }),
  );
}

function renderWorldTitleOgSvg(title: string): string {
  return renderTimelineOgSvg(
    title,
    '19 CHAMPIONSHIPS \u00b7 11 WINNERS \u00b7 1990-2025',
    xiangqiWorldTitleTimelineSvg({
      labels: false,
      legend: false,
      credit: false,
      palette: OG_TIMELINE_PALETTE,
    }),
  );
}

// The puzzle-mining card is the article's thesis as one bar: of every blunder
// the miner finds, most are thrown away, and the reasons they are thrown away
// are what a puzzle is. Same shares and same red/green vocabulary as the
// article's own thumbnail (PUZZLE_MINING_THUMBNAIL), so the two surfaces read
// as one picture.
//
// "MATE NOT REACHED", never "no mate": the band is candidates whose engine
// score was a MATE score that the line then failed to deliver inside the ply
// cap, so the claim could not be verified. It is not "candidates without a
// mate" -- an ordinary winning eval skips that check entirely and ships as a
// winning-advantage puzzle, which is 640 of the 1,605 served. The short label
// read as the second thing and misled a reader who knew the corpus.
const PUZZLE_MINING_OG_BANDS: [label: string, share: number, fill: string][] = [
  ['NEAR-TIE', 35, '#c96f62'],
  ['TOO SHORT', 32, '#cf8479'],
  ['MATE NOT REACHED', 12, '#d69a91'],
  ['NOT UNIQUE', 9, '#ddb0a9'],
  ['PUZZLE', 12, '#5da271'],
];

// Legend metrics. Approximate advance width for Noto Sans semibold at 24px
// with 1.2 tracking; the legend is centred as a whole, so a few px of drift
// moves the block rather than colliding anything.
const PM_LEGEND_CHAR_W = 15.4;
const PM_LEGEND_SWATCH = 22;
const PM_LEGEND_GAP = 14;
const PM_LEGEND_PAD = 40;

function renderPuzzleMiningOgSvg(title: string): string {
  const barX = 80;
  const barY = 150;
  const barW = OG_WIDTH - barX * 2;
  const barH = 190;
  const legendY = 440;

  const bands: { label: string; share: number; fill: string; x: number; w: number }[] = [];
  let cursor = barX;
  for (const [label, share, fill] of PUZZLE_MINING_OG_BANDS) {
    const w = (share / 100) * barW;
    bands.push({ label, share, fill, x: cursor, w });
    cursor += w;
  }

  const rects = bands
    .map(
      (b) =>
        `<rect x="${b.x.toFixed(1)}" y="${barY}" width="${b.w.toFixed(1)}" height="${barH}" fill="${b.fill}"/>`,
    )
    .join('');
  const shares = bands
    .map(
      (b) =>
        `<text x="${(b.x + b.w / 2).toFixed(1)}" y="${barY + barH / 2 + 14}" text-anchor="middle" font-family="${FONT}" font-size="38" font-weight="700" fill="#171a1f">${b.share}%</text>`,
    )
    .join('');

  // Laid out sequentially rather than positioned per band: a label's place no
  // longer depends on how wide its band is, so the 9% band cannot squeeze its
  // own name into its neighbour. Centring by band centre is what broke here.
  const widths = bands.map(
    (b) => PM_LEGEND_SWATCH + PM_LEGEND_GAP + b.label.length * PM_LEGEND_CHAR_W,
  );
  const legendTotal = widths.reduce((sum, n) => sum + n, 0) + PM_LEGEND_PAD * (bands.length - 1);
  let legendX = (OG_WIDTH - legendTotal) / 2;
  const legend: string[] = [];
  bands.forEach((b, i) => {
    legend.push(
      `<rect x="${legendX.toFixed(1)}" y="${legendY - 19}" width="${PM_LEGEND_SWATCH}" height="${PM_LEGEND_SWATCH}" rx="4" fill="${b.fill}"/>`,
      `<text x="${(legendX + PM_LEGEND_SWATCH + PM_LEGEND_GAP).toFixed(1)}" y="${legendY}" font-family="${FONT}" font-size="24" font-weight="600" letter-spacing="1.2" fill="#c8ccd2">${b.label}</text>`,
    );
    legendX += (widths[i] ?? 0) + PM_LEGEND_PAD;
  });

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${OG_WIDTH}" height="${OG_HEIGHT}" viewBox="0 0 ${OG_WIDTH} ${OG_HEIGHT}">`,
    `<rect width="${OG_WIDTH}" height="${OG_HEIGHT}" fill="#0f1115"/>`,
    `<defs><clipPath id="pm-og-bar"><rect x="${barX}" y="${barY}" width="${barW}" height="${barH}" rx="12"/></clipPath></defs>`,
    `<g clip-path="url(#pm-og-bar)">${rects}</g>`,
    shares,
    legend.join(''),
    ogFooterLine(title, 578),
    `</svg>`,
  ].join('');
}

// The banqi statistics card: one row of the article's lead-safety grid, the
// move-30 cut, which is the finding the post is quoted for. Four numbers is
// what a share card can carry; the grid's other three rows are the article's
// job. Numbers are the move-30 row of LEAD_SAFETY in
// apps/web/src/articles/articles/banqi-statistics-diagrams.ts (the server cannot
// import the web bundle); change them together.
const BANQI_STATS_OG_ROW: ReadonlyArray<{ bucket: string; pct: number }> = [
  { bucket: '1-9', pct: 59 },
  { bucket: '10-19', pct: 81 },
  { bucket: '20-39', pct: 89 },
  { bucket: '40+', pct: 100 },
];

function renderBanqiStatsOgSvg(title: string): string {
  const cellW = 236;
  const gap = 24;
  const totalW = cellW * BANQI_STATS_OG_ROW.length + gap * (BANQI_STATS_OG_ROW.length - 1);
  const left = (OG_WIDTH - totalW) / 2;
  const top = 214;
  const cellH = 188;
  const cells = BANQI_STATS_OG_ROW.flatMap(({ bucket, pct }, i) => {
    const x = left + i * (cellW + gap);
    // One hue, opacity carrying the rate, exactly as the in-article grid does.
    const alpha = (0.14 + (Math.max(pct - 40, 0) / 60) * 0.7).toFixed(2);
    return [
      `<rect x="${x}" y="${top}" width="${cellW}" height="${cellH}" rx="14" fill="#5da271" fill-opacity="${alpha}"/>`,
      `<text x="${x + cellW / 2}" y="${top + 104}" text-anchor="middle" font-family="${FONT}" font-size="72" font-weight="700" fill="#f3f4f6">${pct}%</text>`,
      `<text x="${x + cellW / 2}" y="${top + 150}" text-anchor="middle" font-family="${FONT}" font-size="30" font-weight="600" fill="#cbd5cf">${bucket} pts</text>`,
    ];
  });
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${OG_WIDTH}" height="${OG_HEIGHT}" viewBox="0 0 ${OG_WIDTH} ${OG_HEIGHT}">`,
    `<rect width="${OG_WIDTH}" height="${OG_HEIGHT}" fill="#0f1115"/>`,
    `<text x="${OG_WIDTH / 2}" y="104" text-anchor="middle" font-family="${FONT}" font-size="30" font-weight="600" letter-spacing="2" fill="#5da271">200 ENGINE GAMES, TAIWANESE RULES</text>`,
    `<text x="${OG_WIDTH / 2}" y="168" text-anchor="middle" font-family="${FONT}" font-size="46" font-weight="700" fill="#f3f4f6">How often the material leader wins</text>`,
    ...cells,
    `<text x="${OG_WIDTH / 2}" y="${top + cellH + 52}" text-anchor="middle" font-family="${FONT}" font-size="30" fill="#9ca3af">points ahead after move 30</text>`,
    ogFooterLine(title, OG_HEIGHT - 44),
    `</svg>`,
  ].join('');
}

// The milestone card: the number, what it counts, and the footer. Text only,
// on the default card's ground, so it reads at thumbnail size in any feed.
// The footer says thanks instead of repeating the title the hero already says.
function renderOneThousandGamesOgSvg(): string {
  return renderGamesMilestoneOgSvg('1,000');
}

function renderTenThousandGamesOgSvg(): string {
  return renderGamesMilestoneOgSvg('10,000');
}

function renderGamesMilestoneOgSvg(games: string): string {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${OG_WIDTH}" height="${OG_HEIGHT}" viewBox="0 0 ${OG_WIDTH} ${OG_HEIGHT}">`,
    `<rect width="${OG_WIDTH}" height="${OG_HEIGHT}" fill="#0f1115"/>`,
    `<text x="${OG_WIDTH / 2}" y="330" text-anchor="middle" font-family="${FONT}" font-size="230" font-weight="700" letter-spacing="-6" fill="#f3f4f6">${games}</text>`,
    `<text x="${OG_WIDTH / 2}" y="420" text-anchor="middle" font-family="${FONT}" font-size="44" font-weight="600" letter-spacing="6" fill="#5da271">GAMES PLAYED</text>`,
    ogFooterLine('Thank you for playing', OG_HEIGHT - 44),
    `</svg>`,
  ].join('');
}

function renderSkillVsLuckOgSvg(title: string): string {
  const { win, ghost } = SKILL_VS_LUCK_OG_SERIES;
  const plotX = 80;
  const plotY = 120;
  const plotW = OG_WIDTH - plotX * 2;
  const plotH = 360;
  const x = (i: number) => plotX + (i / (win.length - 1)) * plotW;
  const y = (w: number) => plotY + ((100 - w) / 100) * plotH;
  const pts = (series: number[]) =>
    series.map((w, i) => `${x(i).toFixed(1)},${y(w).toFixed(1)}`).join(' ');
  const band = `${pts(win)} ${[...ghost.keys()]
    .reverse()
    .map((i) => `${x(i).toFixed(1)},${y(ghost[i]!).toFixed(1)}`)
    .join(' ')}`;
  const SOLID = '#5da271';
  const GHOST = '#e1e6da';
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${OG_WIDTH}" height="${OG_HEIGHT}" viewBox="0 0 ${OG_WIDTH} ${OG_HEIGHT}">`,
    `<rect width="${OG_WIDTH}" height="${OG_HEIGHT}" fill="#0f1115"/>`,
    `<line x1="${plotX}" y1="68" x2="${plotX + 44}" y2="68" stroke="${SOLID}" stroke-width="6"/>`,
    `<text x="${plotX + 56}" y="76" font-family="${FONT}" font-size="26" fill="${SOLID}" font-weight="700">THE GAME AS PLAYED</text>`,
    `<line x1="${plotX + 360}" y1="68" x2="${plotX + 404}" y2="68" stroke="#9ca3af" stroke-width="5" stroke-dasharray="14 10"/>`,
    `<text x="${plotX + 416}" y="76" font-family="${FONT}" font-size="26" fill="#9ca3af" font-weight="600">IF EVERY FLIP RAN AVERAGE</text>`,
    `<line x1="${plotX}" y1="${y(50).toFixed(1)}" x2="${plotX + plotW}" y2="${y(50).toFixed(1)}" stroke="#3a4048" stroke-width="2"/>`,
    `<polygon points="${band}" fill="${SOLID}" fill-opacity="0.16"/>`,
    `<polyline points="${pts(ghost)}" fill="none" stroke="${GHOST}" stroke-opacity="0.55" stroke-width="4" stroke-dasharray="14 10"/>`,
    `<polyline points="${pts(win)}" fill="none" stroke="${SOLID}" stroke-width="6"/>`,
    ogFooterLine(title, plotY + plotH + 74),
    `</svg>`,
  ].join('');
}

// The server-enforced-fog card is the article's thesis in one image: the same
// position as White sees it, as the server holds it, and as Black sees it.
function renderServerFogOgSvg(title: string): string {
  const boardSize = 360;
  const boardY = 96;
  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${OG_WIDTH}" height="${OG_HEIGHT}" viewBox="0 0 ${OG_WIDTH} ${OG_HEIGHT}">`,
  );
  parts.push(`<rect width="${OG_WIDTH}" height="${OG_HEIGHT}" fill="#0f1115"/>`);
  parts.push(
    renderBoardComposition({
      layout: 'triptych',
      canvasWidth: OG_WIDTH,
      boardY,
      boardSize,
      gap: 36,
      labelY: 72,
      labelFill: '#e1e6da',
      labelFontSize: 20,
      palette: BROWN_PALETTE,
      fogStyle: 'solid',
      boards: [
        {
          pieces: SERVER_FOG_TRIPTYCH.pieces,
          fogSquares: SERVER_FOG_TRIPTYCH.whiteFog,
          orientation: 'white',
          label: "WHITE'S VIEW",
        },
        {
          pieces: SERVER_FOG_TRIPTYCH.pieces,
          orientation: 'white',
          label: 'CANONICAL TRUTH',
        },
        {
          pieces: SERVER_FOG_TRIPTYCH.pieces,
          fogSquares: SERVER_FOG_TRIPTYCH.blackFog,
          orientation: 'white',
          label: "BLACK'S VIEW",
        },
      ],
    }),
  );
  parts.push(ogFooterLine(title, boardY + boardSize + 60));
  parts.push(`</svg>`);
  return parts.join('');
}

function renderArticleOgSvg(title: string, position: ArticleOgPosition): string {
  return renderBoardCard(articlePositionBoard(position), new Map(), { title: [title] });
}

/** The card for a finished game whose board is not drawn: its name, and the
 *  pairing for the chess games, whose seats are White and Black. A four-seat
 *  mahjong room reaches this card too and has no such pair. */
export function renderStubSvg(game: persistence.GameRecord): string {
  // Rows from before game ids were stored say 'fog'.
  const spec = maybeGameSpecForId(game.variant === 'fog' ? 'dark-chess' : game.variant);
  const label = spec ? `${spec.publicName} replay` : 'Game replay';
  const pairing =
    spec?.board === 'chess-8x8'
      ? `
  <text x="600" y="316" text-anchor="middle" fill="#e1e6da" font-family="${FONT}" font-size="40" font-weight="800">${escapeXml(truncateName(displayNameForColor(game, 'white')))} vs ${escapeXml(truncateName(displayNameForColor(game, 'black')))}</text>`
      : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${OG_WIDTH}" height="${OG_HEIGHT}" viewBox="0 0 ${OG_WIDTH} ${OG_HEIGHT}">
  <rect width="${OG_WIDTH}" height="${OG_HEIGHT}" fill="#0f1115"/>
  <rect x="84" y="64" width="1032" height="534" fill="none" stroke="#253023"/>
  <text x="600" y="170" text-anchor="middle" fill="#f4f6ef" font-family="${FONT}" font-size="56" font-weight="900" letter-spacing="8">MISTBOARD</text>
  <text x="600" y="214" text-anchor="middle" fill="#9ba39a" font-family="${FONT}" font-size="24" font-weight="700">${escapeXml(label)}</text>${pairing}
</svg>`;
}

// ── Default OG card: brand mark ───────────────────────────────────────────────
//
// The mark is logo-mark.png, the art the header, favicon and PWA icons draw,
// never a vector copy. logo.svg and favicon.svg were hand-drawn copies whose
// cloud was three circles and some rectangles, redrawn once (ec4c9a3b) and
// still off; both were deleted 2026-10-11 so nothing reaches for them again.
// Brian: "every so often this SVG slop comes out. The cloud looks wrong."

/** logo-mark.png as a data URI, for an <image> on a card. */
export async function loadLogoMarkHref(staticDir: string): Promise<string> {
  const png = await fs.readFile(resolve(staticDir, 'logo-mark.png'));
  return `data:image/png;base64,${png.toString('base64')}`;
}

// The raster's greys (frame 53, tiles 65-69 before the 2026-10-14 re-cut) sat
// too close to the card's blue-black (Brian, 2026-10-11: "a bit too grey and
// not enough pop"), so a gamma curve darkens them while the whites stay white.
// The cards moved to a light background on 2026-10-31 and kept the curve. The 10-11 fix also eroded the alpha to drop a pale ring left by
// cutting the PNG out of white; the 10-14 re-cut of logo-mark.png cleaned that
// edge, darkened the greys by gamma 1.25 and drew a deliberate light rim, so
// the card no longer erodes (it would eat the rim) and applies only the rest
// of its 1.6 curve: 1.25 x 1.28 = 1.6.
const LOGO_MARK_GAMMA = 1.28;

export function logoMarkImage(href: string, x: number, y: number, size: number): string {
  const tone = ['R', 'G', 'B']
    .map((c) => `<feFunc${c} type="gamma" exponent="${LOGO_MARK_GAMMA}"/>`)
    .join('');
  return [
    `<filter id="logo-mark" color-interpolation-filters="sRGB">`,
    `<feComponentTransfer>${tone}</feComponentTransfer>`,
    `</filter>`,
    `<image href="${href}" x="${x}" y="${y}" width="${size}" height="${size}" filter="url(#logo-mark)"/>`,
  ].join('');
}

// The site cards sit on the site's own light background, the dark mark on
// paper as in the header, with a brand-green bar on the bottom edge. Brian,
// 2026-10-31, on the dark card with a glow behind the mark: "it does look a
// bit weird or cheap"; he picked this over a flat dark and a brand-green card.
export const SITE_CARD_PAPER = '#eeeae3';
export const SITE_CARD_INK = '#34322d';
export const SITE_CARD_ACCENT = '#1f6f5b';

export function paperBackground(width: number, height: number): string {
  const bar = Math.round(height * 0.022);
  return [
    `<rect width="${width}" height="${height}" fill="${SITE_CARD_PAPER}"/>`,
    `<rect x="0" y="${height - bar}" width="${width}" height="${bar}" fill="${SITE_CARD_ACCENT}"/>`,
  ].join('');
}
//
// Logo, wordmark, tagline. Brian picked this over board-collage variants
// (2026-06-10); per-game boards live on the article cards instead. The logo
// is passed in by the bake script as a data URI of apps/web/public/logo-mark.png
// (loadLogoMarkHref) so this module needs no filesystem access. Re-run
// `npm run og:default --workspace @mistboard/server` to re-bake
// `apps/web/public/og-image.png`, then bump the ?v= on the og:image meta in
// apps/web/index.html so scrapers refetch.

const FONT = OG_FONT;

export function renderDefaultOgSvg(
  logoHref: string,
  copy: { wordmark: string; lines: string[]; note?: string } = {
    wordmark: 'MISTBOARD',
    lines: ["Chinese chess and the world's", 'classic strategy games.'],
  },
): string {
  const logoSize = 180;
  const logoY = 92;
  const logo = logoMarkImage(logoHref, (OG_WIDTH - logoSize) / 2, logoY, logoSize);
  const wordmarkY = logoY + logoSize + 84;
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${OG_WIDTH}" height="${OG_HEIGHT}" viewBox="0 0 ${OG_WIDTH} ${OG_HEIGHT}">`,
    paperBackground(OG_WIDTH, OG_HEIGHT),
    logo,
    `<text x="${OG_WIDTH / 2}" y="${wordmarkY}" text-anchor="middle" fill="${SITE_CARD_INK}" font-family="${FONT}" font-size="64" font-weight="800" letter-spacing="8">${escapeXml(copy.wordmark)}</text>`,
  ];
  let y = wordmarkY + 66;
  for (const line of copy.lines) {
    parts.push(
      `<text x="${OG_WIDTH / 2}" y="${y}" text-anchor="middle" fill="${SITE_CARD_INK}" font-family="${FONT}" font-size="38" font-weight="600">${escapeXml(line)}</text>`,
    );
    y += 50;
  }
  if (copy.note) {
    parts.push(
      `<text x="${OG_WIDTH / 2}" y="${y + 8}" text-anchor="middle" fill="#7a766c" font-family="${FONT}" font-size="30" font-weight="600">${escapeXml(copy.note)}</text>`,
    );
  }
  parts.push(`</svg>`);
  return parts.join('');
}
