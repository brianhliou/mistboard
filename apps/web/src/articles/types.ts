// Article-schema types for the articles content modules. These are pure type
// declarations relocated from articles-data.ts; the public type surface is
// re-exported through the articles-data.ts barrel.

import type { BoardSpec, CompositionLayout } from '@mistboard/board-render';
import type { LiveBoardsOptions, SteppedBoardsOptions } from '@mistboard/board-render/interactive';
import type {
  BanqiDeal,
  BanqiSeat,
  GameSpecId,
  JungleColor,
  JungleFlipDeal,
  Square,
} from '@mistboard/game';
import type { AtomicXiangqiReplaySpec } from '../atomic-xiangqi-replay.js';
import type { ChessReplaySpec } from '../chess-replay.js';
import type { CrazyhouseXiangqiReplaySpec } from '../crazyhouse-xiangqi-replay.js';
import type { DuckXiangqiReplaySpec } from '../duck-xiangqi-replay.js';
import type { FortressXiangqiReplaySpec } from '../fortress-xiangqi-replay.js';
import type { StepGameSetModule } from '../article-game-set.js';
import type { HordeXiangqiReplaySpec } from '../horde-xiangqi-replay.js';
import type { Locale } from '../i18n/locale.js';
import type { JieqiReplaySpec } from '../jieqi-replay.js';
import type { PlayerTitle } from '../player-titles.js';
import type { XiangqiReplaySpec } from '../xiangqi-replay.js';
import type { ContentLanguage } from './language-pairs.js';

export type ParagraphBlock = { kind: 'paragraph'; text: string };

export type SubHeadingBlock = { kind: 'sub-heading'; text: string };

// An editorial note set apart from the body: a corrections invitation, a
// sourcing remark. One short paragraph with the same inline markdown as a
// paragraph ([text](href), **bold**, `code`), drawn as a quiet bordered aside.
/** An aside that qualifies the article rather than advancing it: the as-of
 *  date and versions, a correction, a caveat on the evidence. `label` is a
 *  two-to-four-word name shown above it ("As of October 24, 2026"). */
export type NoteBlock = { kind: 'note'; text: string; label?: string };

// Inline SVG composition of 1, 2, or 3 boards. Renderer wraps the composer
// output in an <svg> with the given canvas dimensions and background.
export type StaticBoardsBlock = {
  kind: 'static-boards';
  layout: CompositionLayout;
  boards: BoardSpec[];
  canvasWidth: number;
  canvasHeight: number;
  boardSize: number;
  boardY: number;
  gap?: number;
  labelY?: number;
  labelFill?: string;
  labelFontSize?: number;
  labelLetterSpacing?: number;
  background?: string;
  caption?: string;
};

// Mount-point for a registered interactive widget. The renderer creates a
// container, applies the widget's mount function, and tracks the teardown.
// Widget kinds are added as their implementations land.
export type InteractiveBlock = {
  kind: 'interactive';
  widget: 'stepper';
  spec: SteppedBoardsOptions;
  caption?: string;
};

// Static chessground figure — one or more themed boards in a fixed layout,
// no stepping UI. Picks up the user's board palette and fog style from the
// live theme, same as the stepper widget. Use for snapshot illustrations.
export type LiveBoardsBlock = {
  kind: 'live-boards';
  spec: LiveBoardsOptions;
  caption?: string;
};

// Client-side game replay: one board stepped through a move list. The move
// record ships as a compact ICCS string; positions render on demand.
export type XiangqiReplayBlock = {
  kind: 'xq-replay';
  spec: XiangqiReplaySpec;
  caption?: string;
  /** Element id for the figure, so a page that links out of the game (a
   *  practice link's way back) can return the reader to it with #id. */
  id?: string;
  /** `<studyId>/<chapterId>` of a public study chapter holding this same game
   *  and its annotations: the page shows that chapter's embed (engine chart,
   *  notes, free analysis) at the spec's `startPly`, titled with its event,
   *  instead of the inline stepper. The spec stays as the page's own record,
   *  which its claim tests, line evals and translations read. */
  study?: string;
};

// Chess analogue of XiangqiReplayBlock: the game ships as a compact UCI string
// and each position renders on demand on a chessground board.
export type ChessReplayBlock = {
  kind: 'chess-replay';
  spec: ChessReplaySpec;
  caption?: string;
};

// Jieqi analogue: a 9x10 board stepped through a move list + hidden deal, each
// position replayed through the real kernel; dark pieces flip on first move.
export type JieqiReplayBlock = {
  kind: 'jieqi-replay';
  spec: JieqiReplaySpec;
  caption?: string;
};

// Banqi analogue: an 8x4 board stepped through a move list + hidden deal, each
// position replayed through the real kernel; tiles flip on first turn-over.
// The spec lives here (not in banqi-replay.ts) because banqi-replay.ts imports
// the article diagram builders; keeping the spec out of it breaks the
// diagrams -> types -> banqi-replay import cycle.
export type BanqiReplaySpec = {
  red: string;
  black: string;
  event: string;
  // Short result line shown under the players (e.g. "Red wins by resignation · 49 moves").
  outcome?: string;
  // Shown on the final ply. The kernel reports the real result; this overrides
  // the narrative text there.
  resultText: string;
  // The 32-tile deal in ALL_BANQI_SQUARES order — reveals follow it.
  deal: BanqiDeal;
  // Space-separated from+to tokens (files a-h, ranks 1-4); a flip is from==to.
  moves: string;
  perspective?: BanqiSeat;
};

export type BanqiReplayBlock = {
  kind: 'banqi-replay';
  spec: BanqiReplaySpec;
  caption?: string;
};

// Jungle (Dou Shou Qi) analogue: a 7x9 board stepped through a move list, each
// position replayed through the real jungle kernel. Perfect-information, so
// there is no deal — just the moves. The spec lives here (not in jungle-replay.ts)
// to match the banqi spec placement and keep the article-block union in one file.
export type JungleReplaySpec = {
  red: string;
  black: string;
  event: string;
  // Short result line shown under the players (e.g. "Red wins by reaching the den · 69 moves").
  outcome?: string;
  // Shown on the final ply; overrides the kernel's plain result text there.
  resultText: string;
  // Space-separated from+to tokens (files a-g, ranks 1-9); replayed via applyJungleMove.
  moves: string;
  perspective?: JungleColor;
};

export type JungleReplayBlock = {
  kind: 'jungle-replay';
  spec: JungleReplaySpec;
  caption?: string;
};

// Flip Jungle (翻翻兽棋) analogue of the banqi replay: a 4x4 board stepped
// through a move list + hidden deal, each position replayed through the real
// flip-jungle kernel; tiles flip to their dealt animal on first turn-over and
// equal ranks trade off the board.
export type JungleFlipReplaySpec = {
  red: string;
  black: string;
  event: string;
  // Short result line shown under the players (e.g. "Black wins by elimination · 36 moves").
  outcome?: string;
  // Shown on the final ply; overrides the kernel's plain result text there.
  resultText: string;
  // The 16-tile deal in board-index order — reveals follow it.
  deal: JungleFlipDeal;
  // Space-separated from+to tokens (files a-d, ranks 1-4); a flip is from==to.
  moves: string;
};

export type JungleFlipReplayBlock = {
  kind: 'jungle-flip-replay';
  spec: JungleFlipReplaySpec;
  caption?: string;
};

// Mini Xiangqi analogue of XiangqiReplayBlock: a 7x7 board stepped through a
// Drop Mini Xiangqi analogue: a 7x7 board plus both reserves, stepped through
// Fortress Xiangqi analogue: the 7x8 corner-palace board plus both reserves,
// stepped through board moves and drops against the real kernel.
export type FortressXiangqiReplayBlock = {
  kind: 'fortress-xiangqi-replay';
  spec: FortressXiangqiReplaySpec;
  caption?: string;
};

// Crazyhouse Xiangqi analogue: the 9x10 board plus both hands, stepped through
// board moves and drops (Fairy-Stockfish tokens) against the real kernel.
export type CrazyhouseXiangqiReplayBlock = {
  kind: 'crazyhouse-xiangqi-replay';
  spec: CrazyhouseXiangqiReplaySpec;
  caption?: string;
};

// Duck Xiangqi analogue: the 9x10 board plus the shared duck, stepped through a
// turn list against the real kernel. A token carries BOTH halves of a turn
// (`b1c3@c8`) because a turn is a piece move and a duck placement; the duck half
// is absent only on the general capture that ends the game.
export type DuckXiangqiReplayBlock = {
  kind: 'duck-xiangqi-replay';
  spec: DuckXiangqiReplaySpec;
  caption?: string;
};

// Atomic Xiangqi analogue: a UCI move list stepped through the atomic kernel,
// so every explosion is the kernel's, drawn with the live board's aftermath
// discs and detonation. The standard xq-replay would leave the blown-up pieces
// on the board.
export type AtomicXiangqiReplayBlock = {
  kind: 'atomic-xiangqi-replay';
  spec: AtomicXiangqiReplaySpec;
  caption?: string;
};

// Horde Xiangqi analogue: a general-less red side of soldiers (standard or
// veteran) against the army, stepped through a game record against the rule
// kernel with the horde configuration. The standard xq-replay rejects the
// position and the veteran's move.
export type HordeXiangqiReplayBlock = {
  kind: 'horde-xiangqi-replay';
  spec: HordeXiangqiReplaySpec;
  caption?: string;
};

export type CtaButton = {
  label: string;
  href: string;
  emphasis?: 'primary' | 'secondary';
  external?: boolean;
};

export type CtaBlock = {
  kind: 'cta';
  buttons: CtaButton[];
  layout?: 'single-row';
};

// Raw inline SVG — for hand-coded diagrams (timelines, axis plots, family
// trees, etc.) that don't fit the board renderer. Author provides the
// complete <svg>...</svg> string; the renderer wraps it in a <figure>
// with an optional caption.
export type RawSvgBlock = {
  kind: 'raw-svg';
  // A string is baked once (chess timelines, axis plots). A render thunk is
  // re-run when the xiangqi appearance picker changes (piece set) and reflects
  // the active board theme via CSS — the xiangqi-diagram equivalent of how
  // chess diagrams restyle through chessground sprites + board-theme CSS.
  svg: string | (() => string);
  caption?: string;
  // Extra class on the <figure>, for per-diagram sizing (e.g. the shogi rules
  // page caps its full board vs. its compact per-piece move diagrams).
  className?: string;
  /**
   * Click (or Enter) expands the figure to a full-screen overlay. For dense
   * figures that are legible at column width but not readable there. The
   * artwork is inline SVG, so the expanded copy is the same nodes larger, not
   * an upscaled raster.
   */
  zoomable?: boolean;
};

// One SVG whose CSS keyframes play a short sequence (a tile claimed, then a
// discard). It plays once, when the figure first scrolls into view, then holds
// its last frame; a Replay button runs it again. The SVG's keyframes must use
// fill-mode `both` and its un-animated state must be the end frame, so a
// paused or finished animation reads correctly. Under prefers-reduced-motion
// the figure shows `reducedSvg` instead (static before and after frames) and
// no button.
export type AnimatedSvgBlock = {
  kind: 'animated-svg';
  // A thunk is re-run on a piece-set change, like a raw-svg block's.
  svg: string | (() => string);
  reducedSvg: string | (() => string);
  caption?: string;
};

// Two or three raw-SVG figures on one row (stacking on narrow screens). Rules
// pages teach by contrast — leap across vs leap along, tiger vs lion from the
// same square — and a contrast only lands when both cases are on screen at
// once. Each item is a RawSvgBlock payload; the renderer builds the same
// <figure> for each, so per-item captions and sizing classes work unchanged.
export type SvgRowBlock = {
  kind: 'svg-row';
  items: Array<{ svg: string | (() => string); caption?: string; className?: string }>;
  caption?: string;
  className?: string;
};

export type RawSvgStepperStep = {
  // String, or a render thunk re-run on xiangqi appearance change (see RawSvgBlock).
  svg: string | (() => string);
  narrative?: string;
  /** The move that led to this step ("Cxb10"). When every step after the first
   *  names one, the card's rail is a score sheet and the narrative is the
   *  note under the move. */
  move?: string;
  /** The squares the move into this step went from and to, from the generator's
   *  own move data (never parsed from `move`). The card glides the piece slot
   *  keyed by these squares (board-piece-slot.ts); from === to (a flip) and a
   *  step without one only repaint. Needs the block's `gameSpecId`. */
  motion?: { from: string; to: string };
};

export type RawSvgStepperBlock = {
  kind: 'raw-svg-stepper';
  steps: RawSvgStepperStep[];
  /** The variant the board shows, whose visibility decides whether a step may
   *  glide: only 'open' and 'hidden-identity' do. A fog board, an unknown id or
   *  none at all stays static. An article-only open variant (Benedict, Anti
   *  Xiangqi) names the board it is drawn on. */
  gameSpecId?: GameSpecId;
  header?: { players: string; event: string }; // optional title above the frame (engine-game style)
  /** Seat rows above and below the board, as in the study embed. */
  seats?: {
    first: { name: string; ink: string | null };
    second: { name: string; ink: string | null };
  };
  /** The result foot under the score sheet. */
  result?: string;
  caption?: string;
};

// Many games behind one step card with a picker. The records load on demand
// (`load`, a dynamic import, so they get their own chunk); they carry template
// keys and arguments, and `strings` holds the English templates here in the
// article, where the translator reaches them.
export type StepGameSetBlock = {
  kind: 'step-game-set';
  load: () => Promise<StepGameSetModule>;
  strings: Record<string, string>;
  title?: string;
  caption?: string;
};

// Code/data block — for inline source snippets, captured payloads, or any
// monospace content. `text` is rendered verbatim inside <pre><code>; the
// renderer escapes it. Use `language` for syntax-highlighting hints (the
// current renderer just sets a data attribute; styling does the rest).
// `maxHeight` caps the visible region so very long payloads scroll
// instead of dominating the page.
export type CodeBlock = {
  kind: 'code';
  text: string;
  language?: string;
  caption?: string;
  maxHeight?: number;
};

// One of the site's own embeds (/embed/puzzle/:id, /embed/analysis?fen=...,
// /embed/game/:id, /embed/study/...) framed at column width. The same frame a
// forum post or a third-party page gets, so a puzzle in an article is the real
// trainer: solvable, graded, and it names its pattern after the solve. Use
// this over a replay stepper whenever the reader should be able to play.
export type EmbedBlock = {
  kind: 'embed';
  /** Site-relative embed path, e.g. `/embed/puzzle/xq-mined-...`. */
  path: string;
  /** Frame title, for assistive tech and the tab the frame can open into. */
  title: string;
  caption?: string;
  /** Frame aspect as [width, height]; defaults to the embed contract's 760x700. */
  aspect?: [number, number];
  /** A study or line embed opens on the start position with the score sheet,
   *  its comments and the result covered, so the reader tries the problem
   *  first; a button or the first step forward reveals them. Rides to the
   *  frame as `?solution=hidden`. */
  hideSolution?: boolean;
};

/** A third-party video player with a watch-page fallback below it. Store the
 *  Bilibili BV id, not an arbitrary iframe URL. */
export type BilibiliBlock = {
  kind: 'bilibili';
  bvid: string;
  title: string;
  caption?: string;
};

/**
 * A data table. Added for articles whose argument IS the numbers (opening
 * statistics, engine comparisons), where prose or a code block would bury the
 * comparison the reader came for. Cells are plain strings so a column can hold
 * "79.1%" or "17 of 17" without the block needing to know about units.
 */
// A question-and-answer list. Rendered as a definition list AND lifted into
// FAQPage JSON-LD by the prerender, which is the point: an FAQ block that only
// looks like an FAQ is decoration, while one search engines can parse is a shot
// at the answer box on exactly the informational queries a new player types.
//
// Answers are plain text, not rich text. Schema.org wants an answer that stands
// alone, and a sentence whose meaning depends on a link the crawler will not
// follow is a worse answer for having had one.
export type FaqBlock = {
  kind: 'faq';
  items: { question: string; answer: string }[];
};

// A dated sequence drawn as a vertical line with one marker per entry. `date`
// is an ISO day (YYYY-MM-DD) for a fixed date, which the renderer formats and
// compares with today so a passed entry reads as done; any other string
// ("Later") is shown as written and stays open. `text` is rich text.
export type TimelineBlock = {
  kind: 'timeline';
  items: { date: string; title: string; text?: string }[];
};

// A bulleted (or, with `ordered`, numbered) list. Each item is one line of
// rich text, the same inline markdown as a paragraph.
export type ListBlock = { kind: 'list'; ordered?: boolean; items: string[] };

// Standalone images shown side by side (stacked on a phone), each with an
// optional dark-theme twin. For a few small pictures read together, such as
// two badge cards, where one combined screenshot would carry a background.
export type ImageRowBlock = {
  kind: 'image-row';
  items: { src: string; darkSrc?: string; alt: string; width?: number }[];
  caption?: string;
};

export type TableBlock = {
  kind: 'table';
  headers: string[];
  rows: string[][];
  caption?: string;
  /** Emphasise a row (a result worth reading twice). Zero-indexed into `rows`. */
  highlightRows?: number[];
  /** A tone per row, in `rows` order, for a table of results: the row's last
   *  cell is coloured and the row gets a bar on its left edge, so wins, draws
   *  and losses read without parsing a score. */
  rowTones?: ('good' | 'bad' | 'neutral')[];
  /** The first column names each row (a piece, a rule): set bold and kept on
   *  one line, so the prose columns do the wrapping. */
  keyColumn?: boolean;
  /** Cells wrap instead of the table scrolling sideways. Tables default to
   *  nowrap, which suits numbers; a table of names and events does not fit a
   *  phone column on one line per cell. */
  wrap?: boolean;
  /** On a phone: tight gutters (10px instead of 28px) and 13px text, for a
   *  short-celled table (a record by event: name, dates, W, D, L) that must
   *  fit a phone column with no cell on two lines and no sideways scroll. */
  compact?: boolean;
  /** A small board leading each row (an endgame table's positions), one per
   *  row in `rows` order. `svg` is a diagram thunk like a raw-svg block's, so it
   *  follows the reader's piece set and board layout; `label` is the diagram's
   *  accessible name. On a phone the table becomes one card per row: the board
   *  on the left, the cells stacked beside it. */
  rowDiagrams?: TableRowDiagram[];
  /** Emphasise a column (the hand that decided a match). Zero-indexed into
   *  `headers` and each row's cells. */
  highlightColumns?: number[];
  /** Columns kept on one line in a `wrap` table (a ban length, an amount, an
   *  event name), so the even split of the width never breaks a short value
   *  and only the prose columns wrap. Desktop only: on a phone they wrap rather
   *  than scroll the table sideways. Zero-indexed into `headers`. */
  nowrapColumns?: number[];
  /** A column that says which side a player had: each cell gets a small square
   *  in that side's colour ahead of its text, so the side reads at a glance and
   *  survives translation of the word. `sides` is one per row, in `rows` order. */
  sideColumn?: { column: number; sides: ('red' | 'black')[] };
};

export type TableRowDiagram = { svg: () => string; label: string };

// A raster figure in an article body (product screenshots, photos). `src` is a
// path under apps/web/public, same convention as ImageArticleThumbnail; the SVG
// blocks stay the default for anything drawable.
export type ImageFigureBlock = {
  kind: 'image-figure';
  src: string;
  // The same figure taken in the dark theme (a site screenshot). When set, the
  // reader sees whichever matches their site theme, not their OS setting.
  darkSrc?: string;
  alt: string;
  caption?: string;
  // A credit that must carry a link (a photo used on condition of a credit
  // and a link, like the xiangqiqipu.com portraits): rendered after the
  // caption as "Photo: <a href>text</a>", opening in a new tab.
  credit?: { text: string; href: string };
  // 'article-figure-full' lets the image fill the column instead of the
  // default 560px cap.
  className?: string;
};

export type ArticleBlock =
  | ParagraphBlock
  | NoteBlock
  | TableBlock
  | FaqBlock
  | TimelineBlock
  | ListBlock
  | ImageRowBlock
  | ImageFigureBlock
  | SubHeadingBlock
  | StaticBoardsBlock
  | InteractiveBlock
  | LiveBoardsBlock
  | CtaBlock
  | RawSvgBlock
  | AnimatedSvgBlock
  | SvgRowBlock
  | RawSvgStepperBlock
  | StepGameSetBlock
  | XiangqiReplayBlock
  | ChessReplayBlock
  | FortressXiangqiReplayBlock
  | CrazyhouseXiangqiReplayBlock
  | DuckXiangqiReplayBlock
  | HordeXiangqiReplayBlock
  | AtomicXiangqiReplayBlock
  | JieqiReplayBlock
  | BanqiReplayBlock
  | JungleReplayBlock
  | JungleFlipReplayBlock
  | CodeBlock
  | EmbedBlock
  | BilibiliBlock;

// `blocks` is the structured body. `paragraphs` is the legacy outline body
// that still carries `[VISUAL: ...]` markers — sections are migrated to
// `blocks` as they get their real visuals.
export type ArticleSection = {
  heading: string;
  paragraphs?: string[];
  blocks?: ArticleBlock[];
};

// Single-board art rendered on the articles index card. No labels, no
// caption — the card itself supplies title and summary. Use a position
// that reads at a glance: a clear fog pattern, a recognisable setup, or
// a moment from the article.
export type BoardArticleThumbnail = {
  kind?: 'board';
  pieces: BoardSpec['pieces'];
  fogSquares?: BoardSpec['fogSquares'];
  splitFogSquares?: {
    left: Square[];
    right: Square[];
  };
  orientation?: BoardSpec['orientation'];
};

export type SvgArticleThumbnail = {
  kind: 'svg';
  // String is baked once; a render thunk re-runs on xiangqi appearance change so
  // the index/announcement card tracks the picked piece set (board theme is CSS),
  // and takes the reader's locale, so a card whose art carries words can set them
  // in the language of the page it sits on. A thunk that ignores the argument is
  // still valid.
  svg: string | ((locale: Locale) => string);
};

export type ImageArticleThumbnail = {
  kind: 'image';
  // Path under apps/web/public (served at site root). Avoid folders that shadow
  // a client route (e.g. '/blog'): use '/article-thumbs/misty.jpg'.
  src: string;
  alt?: string;
  // CSS object-position for the cover crop, when the subject is off centre:
  // a portrait in a landscape card keeps the face with 'center 12%'.
  position?: string;
};

export type ArticleThumbnail = BoardArticleThumbnail | SvgArticleThumbnail | ImageArticleThumbnail;

export type ArticleDataset = {
  name: string;
  description: string;
  /** Site path of the file, e.g. /article-data/<name>.csv. */
  contentPath: string;
  encodingFormat: 'text/csv';
  /**
   * The license URL, only when the page states one or the site decided it
   * (chess960: CC BY 4.0, decided 2026-12-08, matching /data). Never inferred.
   */
  license?: string;
};

type ArticleBase = {
  slug: string;
  // Public article URLs may use a reader-facing name while the game keeps a
  // stable protocol/database id (for example fog-chess -> dark-chess).
  gameSpecId?: GameSpecId;
  // Rules articles: the game is live on Mistboard today (drives the
  // playable / not-yet grouping in the variant rail). Omit when the page
  // is a reference for a game we do not host yet.
  playableOnMistboard?: boolean;
  title: string;
  /**
   * The homepage card's title when `title` does not fit there on one line
   * (about 186px of 12.5px Roboto, the card's width on a wide desktop).
   * `home-card-titles.test.ts` measures every card and fails on a title that
   * would wrap. A translated article needs this string in both zh dictionaries.
   */
  cardTitle?: string;
  /**
   * Document <title> when it should differ from the on-page h1, which `title`
   * still drives. Exists because a variant's brand name and its search name can
   * be different words: Fog Chess is what we call it, "fog of war chess" is what
   * players type, and the page ranked 8th for the former and 26th for the latter.
   * Set this to serve search without renaming the variant on the page.
   */
  seoTitle?: string;
  /**
   * Extra JSON-LD nodes emitted alongside the Article node, each in its own
   * script tag. A thunk because the payload is usually derived from the same
   * data the page renders, and a second hand-written copy would drift from it.
   *
   * Exists for pages whose subject IS a list: "every xiangqi champion" is a
   * list query, and an ItemList is the difference between ranking for the
   * question and being the answer to it.
   */
  structuredData?: () => Record<string, unknown>[];
  /**
   * Downloadable data files the article publishes (a CSV of its numbers). Each
   * becomes a schema.org Dataset beside the Article node (#1353), so the file
   * can be found as data and not only as a link inside prose. A test fails
   * when an article links an /article-data CSV without declaring it here.
   */
  datasets?: ArticleDataset[];
  /**
   * BCP-47 language of the article's own prose, when it is not English. The
   * three interface locales are settled and closed (en / zh-Hans / zh-Hant),
   * but content in a language was never gated: a page can be written in a
   * language the UI does not speak. Setting this stamps <html lang>, the
   * hreflang self-reference, and JSON-LD inLanguage, without which the page
   * would declare itself English and rank for nothing in its own language.
   *
   * A page with this set has no zh variants: it is not a translation of an
   * English original, it is its own document.
   */
  sourceLang?: ContentLanguage;
  summary: string;
  /**
   * Guest byline. Set when someone other than Mistboard wrote the piece: a
   * verified titled player sends prose, we edit it and publish it under their
   * name. Absent on a Mistboard-published article means the site author wrote
   * it, and the byline names them (SITE_AUTHOR in articles/site-author.ts).
   * `handle` links to the player's profile when they have an account here;
   * `title` renders their verified badge beside the name.
   */
  author?: {
    displayName: string;
    handle?: string;
    title?: PlayerTitle;
  };
  showSummaryOnPage?: boolean;
  // false keeps an indexed page out of the listings (rules rail and index,
  // article index, homepage cards) while its URL and search presence stay:
  // guest pages (shogi4) and rules pages deliberately de-ranked from the rail
  // (chess). Hiding a whole variant from public surfaces, or
  // an unindexed rules page, is variant-public-surfaces.ts instead.
  showInIndex?: boolean;
  // true serves the page by URL only: off every listing (index, homepage rows,
  // related ring) like showInIndex: false, out of /blog/feed.xml and the
  // sitemap, and stamped `noindex, follow` in every language. For a post whose
  // subject is gone but whose inbound links should still land (the Atomic
  // Xiangqi launch post, retired 2026-10-11). The server's
  // NON_INDEXED_ARTICLE_SLUGS must carry the same slug (articles-meta-sync.test.ts).
  noindex?: boolean;
  // Which homepage row the card sits in. Unset is the general row, so a new
  // article lands on the homepage with no second edit; 'deep-dives' moves it to
  // the row beneath (player pages and game deep dives).
  homeRow?: 'deep-dives';
  // A page about a person (the player articles): one gray line below the
  // article panel, "Corrections or rights requests: contact us.", the same
  // small print the player pages carry, linked to /contact about this article.
  contactNote?: boolean;
  status: 'outline' | 'draft' | 'published';
  audience: string;
  // ISO-8601 dates (YYYY-MM-DD). When present, rendered in the article meta.
  publishedAt?: string;
  // Set only for a change a returning reader would want to know about: a
  // corrected number, a new section, a rule change. A move, a reformat, a new
  // thumbnail or a translation is not an update. `content-fingerprints.json`
  // catches reader-text edits that forgot to bump it (articles-fingerprint.test.ts).
  updatedAt?: string;
  // One sentence on what changed on `updatedAt`, shown under the dates. Required
  // whenever `updatedAt` differs from `publishedAt` (articles.test.ts). Stays
  // English on translations; the label around it is localized.
  updateNote?: string;
  tldr?: string[];
  // How the numbers in a data post were measured, one line per step, rendered
  // as a "How we measured this" box under the TL;DR. Only restate what the
  // article's own text already says; this box adds no new numbers.
  method?: string[];
  intro?: ArticleBlock[];
  // Card art, drawn in the 16:10 card media under a date pill (top left) and a
  // star (top right). Half a xiangqi board goes through xqHalfBoardThumbnailSvg
  // (articles/diagrams.ts): five whole ranks cut mid-river, corners checked
  // against the tags. Judge any new card with `npm run articles:cards`.
  thumbnail?: ArticleThumbnail;
  // Which appearance family this article's diagrams belong to. Drives the
  // Settings board/piece pickers while the article is open (xiangqi diagrams
  // react to the xiangqi pickers). Defaults to chess when unset.
  boardFamily?: 'chess' | 'xiangqi';
  sections: ArticleSection[];
};

export type Article = ArticleBase &
  (
    | {
        kind: 'rules';
        /** One short line under the game's name on /rules. */
        tagline?: string;
        /** The play row's two buttons, shown under the header and again as the
         *  page's last block. Unset: "Play {game}" and "Play a friend" at the
         *  top only. 'computer-and-friend': "Play the computer" and "Play a
         *  friend", with the closing section's button row replaced by the
         *  same row, so the two cannot drift apart. */
        playButtons?: 'computer-and-friend';
      }
    | {
        kind: 'article';
        // Explicit so the official-only view stays fail-closed when community
        // authors are introduced later.
        publisher: 'mistboard' | 'community';
        // Author-chosen "Read next" slugs, in order. The footer defaults to a
        // date ring of posts with the same `topic`, which is too coarse to tell
        // variants apart; a platform page whose neighbours by date are
        // unrelated variants can name its own. Missing or unlisted slugs are skipped and the ring
        // fills the rest.
        readNext?: string[];
        // Who the post is written for. 'engineering' is a post about how the
        // site, a bot, an engine, a solver or the puzzle miner was built or
        // measured, or a bug in one; unset is a post for players (how to play,
        // rules, history, players, results). Drives the /blog?topic= chips
        // (ARTICLE_TOPICS in articles.ts), so a reader can keep one kind.
        topic?: 'engineering';
        // Shown in the Featured row above the dated list on the unfiltered
        // /blog, in ascending order of this number. For evergreen posts that
        // search keeps sending readers to; the post still lists by date below.
        // Unset on every post means no Featured row.
        pinned?: number;
        // The game a post is about, when it belongs to one variant (not a
        // cross-game or site-wide post). Read next ranks same-game posts ahead
        // of other games within the same topic; a xiangqi deep dive
        // (`homeRow: 'deep-dives'`) stays stricter and shows only xiangqi
        // player posts. Every deep dive must name its game (articles.test.ts).
        game?:
          | 'xiangqi'
          | 'jieqi'
          | 'banqi'
          | 'jungle'
          | 'duck-xiangqi'
          | 'gomoku'
          | 'fog';
      }
  );
