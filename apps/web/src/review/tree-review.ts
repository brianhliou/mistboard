// Variant-neutral tree-based review controller: the interactive board + eval
// gauge + captured material + local engine panel + branching move tree +
// whole-game analysis (advantage chart / accuracy summary / move glyphs / move
// advice), mounted on the shared review scaffold.
//
// This is the generalisation of the standard-xiangqi review surface: the RULES
// seam was already generic (VariantTreeAdapter<Move,Truth,View> in game-tree.ts);
// this file generalises the PRESENTATION seam. Everything xiangqi-specific — the
// board factory, move animation, engine FEN, PV formatting, arrow/marker
// mappers, board geometry/class names, the appearance re-render event — is
// injected as a `TreePresentation` bundle. mountXiangqiReview (xiangqi-review.ts)
// is now a thin wrapper that builds the xiangqi bundle and delegates here; other
// variants (jungle, banqi, jieqi, fortress-xiangqi, dark-*) will ride the same
// controller with their own bundle.
//
// The two xiangqi callers still differ only in ingress + metadata; the board,
// tree, engine, and analysis machinery is identical. The board is INTERACTIVE
// (play a move → it branches the tree, promote/delete variations).

import '../seat-disc-ink.css';
import './seat-labels.css';
import { openAddToStudyDialog } from './add-to-study-dialog.js';
import type { AnalysisJobPollOptions, AnalysisJobStatus } from './analysis-job-poll.js';
import { analysisJobFailure, analysisJobLabel } from './analysis-job-status.js';
import './analysis-job-status.css';
import './review-import-panel.css';
import { winPercent, winPercentK } from '@mistboard/game';
import { track } from '../analytics.js';
import { ASSESSMENT_GLYPH } from '../assessment-glyphs.js';
import { pieceAnimationDurationMs } from '../board-anim.js';
import { glideChangedPieces, snapshotPieceSlots } from '../board-diff-glide.js';
import { t } from '../i18n/catalog.js';
import { localizedHref } from '../i18n/locale.js';
import { isPlainLinkClick, openInlineSignIn } from '../inline-sign-in.js';
import { type ProfileTarget, playerNameEl } from '../profile-link.js';
import type { ShowcaseClockPair } from '../showcase-clock.js';
import type { StudyVariantId } from '../study-catalog.js';
import { displayComment } from '../study-i18n.js';
import { formatClock } from '../web-utils.js';
import {
  type AdvantageChart,
  type AdvantageChartMark,
  createAdvantageChart,
} from './advantage-chart.js';
import {
  type AnalysisMark,
  analysisMarks,
  betterFromPly,
  type DecisionOverlay,
  type MarkArrowMove,
  type MarkBetter,
  type MarkGrade,
} from './analysis-marks.js';
import {
  type AnalysisPhoneBar,
  collapseOnPhone,
  createAnalysisPhoneBar,
  revealCurrentMove,
  type ToolsGroup,
} from './analysis-phone-bar.js';
import { createAnalysisSummary, type SummaryJudgment } from './analysis-summary.js';
import { createAnnotationEditor } from './annotations-editor.js';
import { createReviewEngineToggle, type ReviewEngineToggle } from './review-engine-toggle.js';
import { attachChatUnread, createReviewInfoSheet } from './review-info-sheet.js';
import {
  createPhoneAnalysisSlot,
  type PhoneAnalysisContent,
  type PhoneAnalysisSlot,
} from './review-phone-analysis.js';
import { studyMoveNote } from './study-judgment-note.js';
// Brush colours for the node's user-drawn shapes. Imported here, not only
// from the editor: the board draws shapes on surfaces that hide the panel.
import '../variant-tenant/board-annotations.css';
import { boardCoordinatesEnabled } from '../display-preferences.js';
import { seatDiscEl } from '../seat-disc.js';
import { setBoardCoordinatesPreference } from '../theme.js';
import {
  alternativesEnabled,
  setAlternativesEnabled,
  trimAlternatives,
} from './alternatives-pref.js';
import { choiceGapText } from './choice-gap.js';
import {
  type CevalHandle,
  type CevalLine,
  type CevalRequest,
  type CevalVariant,
  createCeval,
} from './engine/ceval.js';
import { readEngineArrowsEnabled, writeEngineArrowsEnabled } from './engine/engine-arrow-pref.js';
import {
  isPlayedPoorJudgment,
  mergePlayedPoorMoveArrows,
  mergePlayedPoorMoveMarkers,
  type PlayedPoorJudgment,
} from './engine/engine-arrows.js';
import {
  createEnginePanel,
  type EnginePanelEval,
  type EnginePvLine,
  type EnginePvPlayable,
  type EnginePvPosition,
  type EngineThreat,
  formatScore,
} from './engine/engine-panel.js';
import { createEvalBar } from './engine/eval-bar.js';
import { advantageSymbol, formatEval } from './engine/eval-format.js';
import {
  type LocalEvalInput,
  localEvalKey,
  sharedLocalEvalStore,
} from './engine/local-eval-store.js';
import { pvMoveListLabels } from './engine/pv-move-list-labels.js';
import {
  formatRuleEvalShort,
  formatRuleEvalTitle,
  ruleOwnMoveNote,
  ruleRecordNote,
} from './engine/rule-eval-format.js';
import { installFaceDownPeek } from './face-down-faces.js';
import {
  type GameAnalysis,
  type GamePhases,
  type MovePraise,
  mergeDecisionAnalysis,
  type PlyEval,
  regradeBestPlayed,
  withPraise,
  withRuleVerdicts,
} from './game-analysis.js';
import {
  createGameTree,
  type GameTree,
  type GameTreeNode,
  type NodeShape,
  ROOT_PATH,
  type TreePath,
  treeRootPly,
  type VariantTreeAdapter,
} from './game-tree.js';
import { attachGradeGlyphCard, attachGradeMarkCard } from './grade-mark-card.js';
import { defaultFormatBestMove } from './move-advice.js';
import { type MoveGlyphTone, moveGlyphTone, refreshMoveGlyphs } from './move-glyph.js';
import { createMoveTimesChart } from './move-times-chart.js';
import {
  createMoveTree,
  type MoveTree,
  type MoveTreeAnnotation,
  type MoveTreeLocalEval,
  numberedLineText,
  pathKey,
} from './move-tree.js';
import {
  createRetro,
  type RetroController,
  type RetroGrading,
  type RetroHost,
  type RetroSide,
} from './retro.js';
import { createRetroPanel, type RetroPanel, retroReviewLabel } from './retro-panel.js';
import {
  createReplayModeSection,
  createReviewAutoplay,
  REPLAY_SPEEDS,
  type ReplaySpeed,
  type ReviewAutoplay,
  replayDelayMs,
} from './review-autoplay.js';
import { createReviewControls, REVIEW_MENU_ICONS, type ReviewMenuItem } from './review-controls.js';
import { createReviewForkPicker } from './review-fork-picker.js';
import {
  createReviewScaffold,
  installReviewKeyboard,
  type ReviewSurface,
} from './review-layout.js';
import {
  type ReviewInk,
  type ReviewSeat,
  type ReviewSeatColors,
  reviewColorForSeat,
} from './review-seat-colors.js';
import type { ReviewSettingsSection } from './review-settings-dialog.js';
import { seatStripDisplayInk, seatStripInks, UNBOUND_SEAT_INK } from './seat-strip-ink.js';
import {
  addGameToStudy,
  addTreeToStudy,
  createStudyFromGame,
  createStudyFromTree,
} from './study-export.js';
import { createStudyMoveNote } from './study-move-note.js';
import { deserializeTree, type SerializedTree, serializeTree } from './tree-serialize.js';
import { actionRow, underboardPanel } from './underboard-tabs.js';

/** Widths where a study's move list is the one-row phone strip (study.css). */
const STUDY_PHONE_QUERY = '(max-width: 600px)';
/** The longest one read of the retro box's own engine may take; on a slow phone
 *  it is graded on the depth it got to. */
const RETRO_READ_MAX_MS = 3_000;

/** With the live engine ON but before its first lines arrive, a completed
 *  whole-game analysis still knows the best move at every mainline ply — draw
 *  it as a single arrow. Flip to false to keep that state arrow-free. */
const SHOW_ANALYSIS_BEST_ARROW = true;

/** NAG code → move-list suffix for user-authored glyphs (annotations-editor set). */
const GLYPH_LABEL: Record<number, string> = { 1: '!', 2: '?', 3: '!!', 4: '??', 5: '!?', 6: '?!' };

/**
 * NAG code → the judgment class that colours the glyph.
 *
 * A stored glyph used to render in the muted default ink while the SAME
 * judgment on an analysed game rendered in the palette, so a study of annotated
 * games showed six grades of move in one grey. The colours are the shared
 * palette (move-list.css, policed by review/glyph-palette.test.ts): a verdict
 * must not change colour depending on which surface drew it.
 */
const GLYPH_JUDGMENT: Record<number, string> = {
  1: 'great',
  2: 'mistake',
  3: 'brilliant',
  4: 'blunder',
  5: 'speculative',
  6: 'inaccuracy',
};

/**
 * NAG code → positional assessment, the verdict that CLOSES a line rather than
 * grading a move.
 *
 * These are the standard PGN assessment NAGs, and they are deliberately kept
 * apart from GLYPH_LABEL: `??` says the move was a blunder, `-+` says the
 * position after it is lost, and they render in different slots because they
 * answer different questions. An engine line in a study ends with one of these
 * the way an opening book ends a line with its verdict.
 */
const GLYPH_ASSESSMENT = ASSESSMENT_GLYPH;

/** The board handle the controller drives: render a view for a perspective, and
 *  swap the arrow / marker overlays. Arrow/Marker are OPAQUE to the controller —
 *  it only carries them from the presentation's engine/shape builders into the
 *  board. A variant's concrete interactive board satisfies this structurally. */
export interface TreeBoardHandle<View, Color, Arrow, Marker> {
  render(view: View | null, perspective: Color): void;
  setArrows(arrows: readonly Arrow[]): void;
  setMarkers(markers: readonly Marker[]): void;
}

/** What the controller hands a variant's board factory. The interaction policies
 *  (which view drives legality, whose seat plays, whether input is enabled) and
 *  the move / draw sinks are owned by the controller; the factory wires them into
 *  the variant's own interactive board. */
export interface TreeBoardFactoryOptions<Move, View, Color> {
  board: HTMLElement;
  getInteractionView: () => View | null;
  getPerspective: () => Color;
  seatFor: (view: View) => Color | null;
  enabled: () => boolean;
  onMove: (move: Move, view: View) => void;
  onDrawShape?: (orig: string, dest: string | null, opts: { alt: boolean }) => void;
  /** Aborted when the review unmounts: the factory tears down anything it attached
   *  outside the board host (a hover card on document.body, page-wide listeners). */
  signal?: AbortSignal;
}

/** The injected, variant-specific presentation bundle. Arrow/Marker are OPAQUE to
 *  the controller (it only passes them from the engine/shape builders into the
 *  board handle), so they stay free type params. */
export interface EnginePresentation<Move, Truth, Arrow, Marker> {
  /** Which ceval engine the local engine panel loads. */
  panelVariant: CevalVariant;
  /** How the panel is fed each position. `'moves'` (default): replay engine UCI from the
   *  start position — the Fairy-Stockfish variants. `'fen'`: hand the engine the per-node
   *  FEN with no move list — the Misty and PikaJieQi backends. Hidden-information
   *  variants must redact that FEN to the as-played info-state. */
  positionMode?: 'moves' | 'fen';
  /** Engine FEN for a truth state. Drives the Share tab, and — when positionMode is
   *  `'fen'` — the per-node position fed to the engine panel. */
  fen(truth: Truth): string;
  /** Whether the local engine can search this truth. FEN-per-position engines
   *  expect at least one legal root move, so terminal positions are suppressed. */
  canEvaluatePosition?(truth: Truth): boolean;
  /** The side that has won `truth` because its side to move has no legal move,
   *  on the engine panel's score axis ('red' is the first ink), else null. Read
   *  from the position, never the recorded result. Such a position is not
   *  searched; the eval bar fills for the winner as a forced mate would. */
  terminalWinner?(truth: Truth): 'red' | 'black' | null;
  /** The no-progress draw limit `truth` is played under, for a `'fen'` engine whose
   *  search scores that draw (banqi: 60, or 40 for a game created before 2026-10-17). */
  noProgressLimit?(truth: Truth): number;
  /** Public Jieqi rule for this position. Legacy games must select `legacy`
   *  explicitly; omitting the hook uses the engine's standalone-analysis default. */
  jieqiRule?(truth: Truth): CevalRequest['jieqiRule'];
  /** Spell a PV move (engine UCI) for the engine panel where the move list's
   *  own labels cannot: past a move the rules cannot replay, and on every move
   *  of a hidden-piece variant (one with `pvStopsAfter`), whose lines are
   *  guesses at pieces the board has not turned up. Every other line is
   *  spelled by the tree adapter's moveLabel, so it reads in the move list's
   *  notation (pvMoveListLabels); there is deliberately no per-variant
   *  override for it. */
  formatPvMove(uci: string): string;
  /** Decode the engine's UCI dialect into the board/tree move dialect. Omit when
   *  the tree adapter's fromUci already consumes the same coordinates. Hidden
   *  variants use this for their 0-indexed engine ranks. */
  moveFromEngineUci?(uci: string, truth: Truth): Move | null;
  /** Hidden-piece variants: true for a move that turns a face-down piece up.
   *  Clicking an engine line plays it through such a move and no further
   *  (#1279): the engine searched past it on a guess at the piece, while the
   *  board turns up the real one, so the rest of the line is not this game's. */
  pvStopsAfter?(truth: Truth, move: Move): boolean;
  /** Positive glyph (`!!` / `!`) for a mainline move the whole-game analysis left unjudged,
   *  by the variant's own rules (xiangqi: @mistboard/game xiangqi-move-classification).
   *  `pv` is the engine's line from the position AFTER the move, in the engine's UCI dialect,
   *  for the variant to decode. Omit for no positive glyphs. */
  praiseMove?(input: {
    before: Truth;
    move: Move;
    winBefore: number;
    winAfter: number;
    playedBest: boolean;
    pv: readonly string[];
    /** Mover-POV win% of the engine's SECOND-best move at this position, from the
     *  same search as `winBefore`. Null when the sweep stored no runner-up. */
    secondBestWin: number | null;
    /** Mover-POV win% two plies back (before the opponent's last move), so a rule
     *  can ask whether there was anything to punish. Null at the first move. */
    winTwoPliesAgo: number | null;
    /** The engine's line after the opponent ACCEPTS a piece this move offered and
     *  the main line declined, starting after the capture. Empty when the offer
     *  was taken in the main line, or when no piece was offered. */
    pvAfterCapture: readonly string[];
  }): MovePraise | null;
  /** Whether a whole-game eval's mate score is a rule verdict rather than a checkmate
   *  (xiangqi: the engine scoring a perpetual-check repetition as "mate 1"; @mistboard/game
   *  xiangqiRuleMate). `history` is the mainline moves before the evaluated position, from
   *  `root`. Tags evals the server sweep did not (rows cached before the tag). Omit for a
   *  variant whose engine reports no such verdicts. */
  ruleVerdict?(input: {
    root: Truth;
    history: readonly Move[];
    entry: PlyEval;
  }): PlyEval['rule'] | null;
  /** For a game played here whose repetition rule waits for the offender's own move (set with
   *  ruleVerdictsEnforced false): whether a final position is that loss. The move that made it
   *  keeps its grade, and the ungraded moves say why play went on. */
  ruleWaitsForOwnMove?: { lostBy(truth: Truth): boolean };
  /** On-board arrows for live MultiPV lines. Omit while a board renderer has no
   *  overlay capability; the engine panel then hides its arrow setting. */
  engineArrowsFromLines?(lines: CevalLine[]): Arrow[];
  /** On-board point markers for engine actions without travel, such as a flip
   *  or a reserve drop. Paired with bestMoveMarker below. */
  engineMarkersFromLines?(lines: CevalLine[]): Marker[];
  /** Single best-move arrow from a whole-game analysis ply. Paired with
   *  engineArrowsFromLines as one board-overlay capability. */
  bestMoveArrow?(best: string | null | undefined): Arrow[];
  /** Single best-action marker from a whole-game analysis ply. */
  bestMoveMarker?(best: string | null | undefined): Marker[];
  /** Some boards keep all engine ink off when local analysis is off. */
  showStoredBestWhenOff?: boolean;
  /** A chance ply's ranked alternatives (engine UCI, best first, mover-POV win%) as arrows,
   *  weighted by how much each concedes to the best. Omit and a judged chance ply draws
   *  only its top alternative, through bestMoveArrow. Never a line: one move each. */
  candidateArrows?(moves: readonly MarkArrowMove[]): Arrow[];
  /** Threat mode (#1284): the engine panel's Threat button and `x` search the
   *  position with the other side to move and draw that line in red. Omit and
   *  the surface has no threat mode (only standard xiangqi has one so far). */
  threat?: {
    /** The engine FEN of `truth` with the side to move switched, or null when
     *  the side to move is in check (the button stays, disabled, saying so). */
    fen(truth: Truth): string | null;
    /** The threat line as board arrows, in the threat ink. */
    arrowsFromLines(lines: readonly CevalLine[]): Arrow[];
  };
}

export interface TreePresentation<Move, Truth, View, Color, Arrow, Marker> {
  /** Rules seam: the concrete VariantTreeAdapter (already generic). */
  adapter: VariantTreeAdapter<Move, Truth, View>;
  /** A page with no local engine (`engine: null`) can still draw the stored
   *  analysis's better move on the position it was missed from, as an engine page
   *  does with its engine off. Ignored when `engine` is set. */
  storedBest?: {
    bestMoveArrow?(best: string | null | undefined): Arrow[];
    bestMoveMarker?(best: string | null | undefined): Marker[];
    candidateArrows?(moves: readonly MarkArrowMove[]): Arrow[];
  };
  /**
   * Whether the eval track's `best` may be quoted as advice ("X was best").
   * Default true. FALSE for imperfect-information variants: there the eval is
   * Stockfish on the REVEALED truth, a fair record of what a move cost but NOT
   * advice the mover could have acted on. Quoting it grades the player against
   * information they never had, and contradicts the belief-relative recommendation
   * the decision layer renders directly beneath it. Those variants let their own
   * decision layer name the better move.
   */
  quoteEvalBestMove?: boolean;
  /** Show, under each chance ply in the move list, how close the played choice came to the
   *  decision layer's best (review/choice-gap.ts). Off unless the variant opts in. */
  moveListChoiceGap?: boolean;
  /** Omit centipawn loss for variants whose scores do not represent material. */
  hideAcpl?: boolean;
  /** False for a variant whose scores have no calibrated win-chance curve: the
   *  stored analysis then shows its scores (move list, chart) and no move
   *  grades, accuracy or summary, since the grade thresholds are win-chance
   *  drops on a curve that does not describe its scores. Default true. */
  gradeMoves?: boolean;
  /** False when the moves are a record whose event did not play under our repetition rules
   *  (a broadcast, an archive, an imported or pasted game): a move that walks into a
   *  rule-verdict eval (PlyEval.rule) is then left ungraded with a note instead of read as a
   *  blunder. Default true: in a game played here the rule decided the result. */
  ruleVerdictsEnforced?: boolean;
  /** Client-engine hooks (local ceval panel + eval gauge + engine arrows + Share
   *  FEN). Null for variants with no client engine: the panel and gauge are then
   *  omitted and the board carries no eval affordance. */
  engine: EnginePresentation<Move, Truth, Arrow, Marker> | null;
  /** How this variant writes a position as FEN, for the Share card and the
   *  import block. Serialising a position belongs to the VARIANT, not to the
   *  engine: `engine.fen` is the older home for it, and while it was the only
   *  one every engine-less board had a permanently blank FEN box, which makes
   *  "Set position" a one-way door. Supply this and the box fills whether or not
   *  there is an engine. Falls back to `engine.fen` when omitted. */
  fen?: (truth: Truth) => string;
  /** Whether a stored move-list score is meaningful for this resulting position. */
  moveEvalVisible?(truth: Truth): boolean;
  /** How this variant writes a whole-game eval (move list, chart readout, phone
   *  readout). Omitted = the signed shared format, "+1.2" / "#5". */
  formatEval?(cp: number | null, mate: number | null): string;
  /** The assessment glyph (=, ⩲, ±, +−) closing a grafted engine line, from
   *  the whole-game eval before the move. Omitted = the chess bands. */
  advantageSymbol?(cp: number | null, mate: number | null): string;
  /** Format a whole-game-analysis best move (server `evals[].best`, in the ANALYSIS
   *  engine's UCI dialect) for the "… was best" advice line. Omit to use the default
   *  xiangqi/FSF formatter (correct for xiangqi/fortress/jungle, whose display coords
   *  match the engine dialect). Hidden-info variants (banqi/jungle-flip) whose engine
   *  UCI differs from the board coords (0-indexed rank, flip = from===to) supply their
   *  own so the advice reads e.g. "b3 flip" instead of a raw "B2-B2". */
  formatBestMove?: (uci: string) => string;
  /** Class on the board host element (e.g. 'dxq-postgame__board xiangqi-live-board'). */
  boardHostClassName: string;
  /** Class on the board wrapper section (e.g. 'dxq-postgame__board-wrap review-board-host'). */
  boardWrapClassName: string;
  /** aria-label for the board host when the config supplies none. */
  defaultBoardAriaLabel: string;
  /** Board width/height ratio for the scaffold's board-box sizing. May depend on appearance. */
  boardAspect: number | (() => number);
  /** Column count for the scaffold's board-box sizing. */
  boardCols: number;
  /** Optional hard cap on the rendered board WIDTH (px). Wide/short boards (e.g. the
   *  8x4 banqi board) otherwise stretch to the full column width; a cap keeps them at
   *  a sane size, matching the linear layout's boardMaxPx. Omit for square-ish boards. */
  boardMaxPx?: number;
  /** Short boards can show existing continuations below the board on phones. */
  phoneForkPicker?: boolean;
  /** With no client engine, keep the eval gauge's track as an empty spacer so the
   *  three columns land where an engine page's do (Three Kingdoms beside banqi). */
  reserveGaugeTrack?: boolean;
  /** Window event whose fire forces a full re-render (variants that render pieces
   *  inline as SVG need this on a piece-set change; variants that pick up their set
   *  via CSS omit it). */
  appearanceEvent?: string | readonly string[];
  /** Placement boards keep their coordinates and chrome in one orientation. */
  fixedOrientation?: boolean;
  /** Board orientation for a flipped/unflipped state. */
  perspective(flipped: boolean): Color;
  /** The interactive seat for a view (the side to move, on a review board that
   *  plays both sides). Null = nobody interactive. */
  seatFor(view: View): Color | null;
  /** Build the variant's interactive board, wired to the controller's policies/sinks. */
  createBoard(
    opts: TreeBoardFactoryOptions<Move, View, Color>,
  ): TreeBoardHandle<View, Color, Arrow, Marker>;
  /** The small board an engine line's hovered move is shown on (#1286): the
   *  same drawing as the main board, taking no input. Omit to build it with
   *  createBoard; supply it when a second createBoard call would disturb the
   *  first (a factory that keeps one board's state in a closure). */
  createPreviewBoard?(
    opts: TreeBoardFactoryOptions<Move, View, Color>,
  ): TreeBoardHandle<View, Color, Arrow, Marker>;
  /** Glide the piece for `move` on the board host (reverse = a replay back-step).
   *  A forward step also passes the shown view before and after the move, for a
   *  variant whose move turns a piece over (jieqi). */
  animateMove(
    boardEl: HTMLElement,
    move: Move,
    perspective: Color,
    opts?: { reverse?: boolean; before?: View | null; after?: View | null },
  ): void;
  /** False: the engine-line hover board redraws when the hover jumps to
   *  another line or several moves along one, instead of gliding every piece
   *  that differs (#1286). For boards whose pieces never move (gomoku). */
  linePreviewGlides?: boolean;
  /** A user-drawn annotation arrow shape → board arrow. */
  shapeToArrow(shape: NodeShape): Arrow;
  /** A user-drawn annotation circle shape → board marker. */
  shapeToMarker(shape: NodeShape): Marker;
  /** Played poor-move arrow for a mainline move judged inaccuracy/mistake/blunder,
   *  painted underneath the engine/stored best-move arrow on the position the move
   *  was played from. Omit for variants that draw no best-move arrows. */
  playedPoorMoveArrow?(move: Move, judgment: PlayedPoorJudgment): Arrow[];
  /** Played poor-move point marker for moves without travel (drops, flips),
   *  paired with playedPoorMoveArrow. */
  playedPoorMoveMarker?(move: Move, judgment: PlayedPoorJudgment): Marker[];
  /** Badge for the move-annotation glyph on `move`'s destination point (the
   *  '??' / '?' / '?!' the move list shows for the same move, plus user NAGs).
   *  The variant owns this because only it can turn its Move into a square.
   *  Return null when the move has no drawable destination; OMIT the hook
   *  entirely for variants that show no on-board glyphs. */
  moveGlyphMarker?(move: Move, glyph: { text: string; tone: MoveGlyphTone }): Marker | null;
  /** On-board mark for a chance move's LUCK (a jieqi reveal or face-down capture): the badge
   *  pinned to the board. `before` is the truth the move was played from (the draw odds live
   *  there). Called only for mainline moves the decision layer scored. Omit the hook, or
   *  return null, to draw nothing. */
  moveLuckMarker?(move: Move, info: { luck: number; before: Truth }): Marker | null;
  /** Wire the move list's luck badges ("🎲 -7%") to the variant's luck card. `luckAt` maps a
   *  badge's path key (its data-luck-path) to the scored chance move it labels, from the same
   *  marks the badge text is built from. Called once per mount; detach on `signal`. Omit for
   *  variants whose badges open nothing. */
  moveListLuck?(opts: {
    list: HTMLElement;
    luckAt(key: string): { move: Move; luck: number; before: Truth } | null;
    signal: AbortSignal;
  }): void;
  /** Game-phase segmentation over the mainline truths (index 0 = start position):
   *  drives the advantage chart's Opening/Middlegame/Endgame dividers and the
   *  summary's per-phase accuracy. Omit for variants without a phase heuristic —
   *  the chart and summary then skip the phase chrome. */
  gamePhases?(mainlineTruths: readonly Truth[]): GamePhases;
  /** Captures beside a player, read only from the displayed projection. `owner`
   *  is the ink of that player's opponent (the pieces the player took). The
   *  root view is the baseline for open variants without a capture ledger. */
  seatCaptures?(host: HTMLElement, view: View, rootView: View, owner: string): void;
  /** Fill the "still face-down" panel under the board, for the variants dealt
   *  face-down (`TreeReviewConfig.hiddenPoolPanel`). Both views are the masked
   *  ones the board draws, so the panel cannot say more than the board does. */
  hiddenPool?(host: HTMLElement, view: View, rootView: View): void;
  /** Flip variants only: the ink the first-mover seat plays in this view, null
   *  before the opening flip. Read when a surface sets `seatInkBindsOnFlip` with no
   *  `seatColors`: a study's lines can open with different flips, so the ink belongs
   *  to the position on the board and not to the page. */
  firstSeatInk?(view: View): ReviewSeat | null;
  /** The word for a seat's ink where the variant brands it (Jungle's second ink is
   *  Blue). Null or absent takes the ink's own word. */
  seatInkLabel?(ink: string): string | null;
  /** Optional right-rail material rows (lichess mat-top / mat-bot). The factory
   *  receives the two host rows and returns a per-render updater called with the
   *  displayed node's truth, the tree root's truth (the diff baseline — a
   *  FEN-seeded root must not read as "captures"), and the flip state. Omit for
   *  variants without a material display. */
  material?(hosts: {
    top: HTMLElement;
    bottom: HTMLElement;
  }): (truth: Truth, rootTruth: Truth, flipped: boolean) => void;
  /** Window event whose fire means adapter.moveLabel now renders differently
   *  (a notation display-mode change): the tree relabels and the move list
   *  rebuilds. Omit for variants with a single fixed notation. */
  labelsEvent?: string;
  /** Opt into "Learn from your mistakes" (review/retro.ts). Omit for variants
   *  whose review has no retry loop (chance moves, fog, no local engine). */
  retro?: {
    /** The board squares a move travels, to draw the played mistake as a
     *  warning arrow. Null for a move with no origin (a placed stone, a piece
     *  dropped from hand): it is drawn at its one point by
     *  `playedPoorMoveMarker` instead. */
    moveSquares(move: Move): { orig: string; dest: string } | null;
    /** What the played mistake did besides its travel, ringed beside the arrow
     *  (Duck Xiangqi: the point the duck was put on, which can be the whole
     *  mistake). */
    moveMarkers?(move: Move): NodeShape[];
    /** How the browser engine grades a try, where xiangqi's way does not fit
     *  its scores or what it reports. */
    grading?: RetroGrading;
    /** Who won at a finished position, null for a draw. A finished position
     *  with no result the rules can read (two passes in Go, before the count)
     *  is undefined and never counts as a better move. Omit where the move that
     *  ends the game can only have won it. */
    winner?(view: View): Color | null | undefined;
    /** The seats' names in the prompts, where they are not the disc's ink (the
     *  Jungle family's second side is called Blue). */
    sideInks?: ReviewSeatColors;
  };
  /** 'single': the move list gives each move its own numbered row instead of
   *  pairing plies into red/black columns, for a game whose seats do not take
   *  strict turns (Xiangqi Mahjong). Omit for the default pairs. */
  moveListLayout?: 'pairs' | 'single';
}

export type AnalysisSource = {
  /** Request-button label ('Request computer analysis' / 'Analyse the whole game'). */
  requestLabel: string;
  /** When present, the request control is a link and never enters progress state. */
  requestHref?: string;
  /** Cached result that never computes (server path). Optional. */
  fetchCached?(options?: AnalysisJobPollOptions): Promise<GameAnalysis | null>;
  /** Compute the whole-game analysis; report progress when known. */
  run(
    onProgress: (done: number, total: number) => void,
    signal?: AbortSignal,
    onStatus?: (status: AnalysisJobStatus) => void,
  ): Promise<GameAnalysis>;
};

// The decision-overlay types and the per-move marks now live in analysis-marks.ts, the
// one place both this review and the game embed read their glyphs and advice from.
// Re-exported so existing importers keep their path.
export type {
  DecisionCandidate,
  DecisionMoveInfo,
  DecisionOverlay,
  DecisionPlayerSummary,
} from './analysis-marks.js';
export { decisionBestQuote } from './analysis-marks.js';

/** The heavier, opt-in decision-vs-luck tier (jieqi). Fetched/computed alongside the basic
 *  analysis; `run` is triggered right after the basic analysis compute (the decomposition needs
 *  it), or on a cache miss when the analysis itself loaded from cache (a game analysed before
 *  the decomposition existed would otherwise wedge on the pending note forever).
 *  null/undefined disables the affordance entirely for variants without chance moves. */
export type DecisionSource = {
  fetchCached?(options?: AnalysisJobPollOptions): Promise<DecisionOverlay | null>;
  /** Whether run() is allowed to compute. The POST is account-gated server-side, so signed-out
   *  viewers set false and get the base (reveals-ungraded) summary instead of a doomed 401. */
  canRun: boolean;
  run(options?: AnalysisJobPollOptions): Promise<DecisionOverlay>;
};

/** One player's bar on a broadcast board. The elements are moved into the bar
 *  on every paint rather than rebuilt, so the photo never reloads. */
export type SeatCard = {
  name: string;
  portrait: HTMLElement;
  title: HTMLElement | null;
  rating: HTMLElement | null;
};

export type TreeReviewConfig<Move, Truth = never, Arrow = unknown> = {
  /** Shared scaffold role. Postgame is the default; standalone analysis and
   *  studies opt into their distinct roles at their route-level mount. */
  reviewSurface?: ReviewSurface;
  /** The viewer's played seat in analysis slots (red = first seat, black = second).
   *  Null/omitted hides retro on game reviews; analysis always uses the bottom side. */
  retroSide?: RetroSide | null;
  /** A game review whose whole game every reader already sees (open information)
   *  may offer "Learn from your mistakes" to anyone, for either side: the button
   *  names the side, `retroSide` (the viewer's own seat) is the default and Red
   *  otherwise, and the done card offers the other side. Hidden-information
   *  reviews leave it unset, so a reader never practises a side whose moves the
   *  review would not show them. */
  retroBothSides?: boolean;
  /** Keep a study's existing shell and left rail while replacing its review. */
  reuseShell?: HTMLElement;
  /** Synchronize an external chapter chart with the board cursor. */
  onPlyChange?: (ply: number) => void;
  /** The standalone analysis page's phone chrome (analysis-phone-bar.ts): an
   *  engine row under the move strip and a labelled bottom bar with its More
   *  sheet below 600px. Off for embeds and every other surface. */
  phoneAnalysisBar?: {
    variantName: string;
    /** Variant-specific import form, lent to More while it is open. */
    importPanel?: HTMLElement;
  };
  /** A played game's phone review (review-info-sheet.ts): below 600px the meta
   *  card and `details` (the chat) leave the rail for a sheet opened from the
   *  bar's ☰, with the advantage chart, the analysis summary and the engine
   *  card (#619), and the move list becomes a one-row strip. Needs `metaCard`;
   *  enabled by default for game reviews with a meta card, off for embeds. */
  phoneInfoSheet?: boolean;
  /** Root the tree at a hand-set position (a FEN-seeded composition) instead of
   *  the variant's standard start. `truth` seeds the tree root; `fen` is the
   *  canonical FEN persisted with a serialized tree (SerializedTree.rootFen).
   *  The engine derives its own base FEN from the root truth. */
  root?: { truth: Truth; fen: string };
  pageClassName?: string;
  /** Board and moves only, inside a host page's column (review-shell.ts). */
  embedded?: boolean;
  ariaLabel: string;
  /** Info-card eyebrow when no meta card ('Analysis' / 'Game review'). */
  eyebrow?: string;
  title: string;
  summary: string;
  boardAriaLabel?: string;
  /** Optional left-rail actions row. */
  actions?: HTMLElement;
  /** Left-rail details panel. Optional. */
  details?: HTMLElement;
  /** Lichess-style game meta card; replaces the plain title/summary card. */
  metaCard?: HTMLElement;
  /** A panel at the top of the moves box (review-layout.ts `railTop`): a live
   *  broadcast's relay engine lines. */
  railTop?: HTMLElement;
  /** Canonical moves in order. Any illegal-from-here move truncates the mainline to
   *  the legal prefix (a notice is surfaced). Empty = a fresh board at the start.
   *  Ignored when `initialTree` is set. */
  moves: Move[];
  /** Load a persisted study tree (with its annotations + variations) instead of
   *  seeding from `moves`. When set, the tree is rebuilt from this blob by replay. */
  initialTree?: SerializedTree;
  /** Where the board sits on mount. 'end' (default) suits a game you just
   *  finished or imported: the result is the thing you came for. 'start' suits a
   *  study, which is a document meant to be read forward. Opening a 60-ply
   *  annotated game on its final position asks the reader to rewind before they
   *  can begin. */
  initialPosition?: 'start' | 'end';
  /** Keep the reader's place in the URL as `?ply=N` (a mainline position),
   *  and open on it: a link to "the blunder at move 34" for the creators who
   *  cover broadcast games (#454). Off by default. */
  urlPly?: boolean;
  /** Which way the board faces on mount. False (default) puts the first player
   *  at the bottom. A study chapter passes its stored orientation here: a black
   *  repertoire read from red's side asks the reader to mentally mirror every
   *  line, and the Flip button only fixes it until the next chapter remounts. */
  initialFlipped?: boolean;
  /** Optional viewer preference. Without it, local analysis starts off. */
  localEngine?: { enabled: boolean; onToggle(enabled: boolean): void };
  /** Fired after any tree mutation (move, annotation, promote, delete). The study
   *  page uses it to autosave; the analysis/postgame pages ignore it. */
  onChange?: () => void;
  /** Show gamebook (lesson) authoring fields — per-node hint + deviation — in the
   *  annotation editor. The study page sets this for a gamebook chapter's owner. */
  gamebookEditing?: boolean;
  /** Study-level lesson controls shown in the under-board Lesson tab. The study
   *  page supplies the enable/preview controls; the annotation editor adds the
   *  current position's hint/deviation fields when gamebook mode is active. */
  annotationLessonControls?: HTMLElement;
  /**
   * Refuse moves on the board, and say why.
   *
   * A practice chapter's move tree is never read -- the engine supplies the
   * opposition -- so a live board there invites input, autosaves it, and then
   * ignores it. Three bad properties at once, and it put a stray move into a
   * published exercise the day it shipped.
   */
  boardReadOnly?: { reason: string; action?: { label: string; onClick(): void } };
  /** Tab the under-board panel opens on. */
  initialUnderboardTab?: string;
  /** Tab the reader chose earlier on this surface; wins over the initial tab
   *  when this panel has it. */
  preferredUnderboardTab?: string;
  /** Fired when the reader switches the under-board tab (not for the tab the
   *  panel opens on). */
  onUnderboardTabChosen?(id: string): void;
  /** Practice-mode dock for the same under-board tab. */
  annotationPracticeControls?: HTMLElement;
  /** Show the study annotation controls (glyph picker + comment box + clear-shapes)
   *  in the under-board authoring dock. Only editable studies set this; the
   *  postgame/analysis surfaces are read-only and omit it. Board shape-drawing
   *  still works. */
  annotationEditing?: boolean;
  /** Whole-game analysis source; null disables the analysis affordance. */
  analysis: AnalysisSource | null;
  /** Extra content above whole-game analysis in the Computer analysis tab.
   *  Enables the tab without `analysis` and stays there on phones, outside the
   *  stored-analysis strip, through analysis loads and content replacements. */
  analysisExtra?: HTMLElement;
  /** Optional decision-vs-luck overlay for chance-move games (jieqi). When set, reveal plies get
   *  a decision-quality glyph + per-move luck readout, and the summary gains a two-number
   *  (decisions / luck) block. Absent for deterministic variants. */
  decisions?: DecisionSource | null;
  /** Per-ply elapsed milliseconds (index 0 = ply 1). When present, a "Move times"
   *  underboard tab renders a per-move bar chart. Only real games supply it. */
  moveTimes?: number[];
  /** Analysis slot playing recorded ply 1; dealt roots can start with the second side. */
  firstMover?: 'red' | 'black';
  /** Remaining clocks per ply for the Move times clock overlay (series[0] = the
   *  start, series[p] = after ply p; `first` = the first analysis slot). Absent = untimed,
   *  and the bars draw alone. Build it with `reviewMoveClocks`. */
  moveClocks?: ShowcaseClockPair[];
  /** Real player names — label the accuracy summary and crosstable stub. Absent =
   *  the side's displayed ink is used. */
  players?: { red?: string; black?: string };
  /** Where each seat strip's name links, keyed like `players` (so `red` is the
   *  first-mover slot, which is White on the chess boards). Absent or null for a
   *  seat with no page, which renders as plain text. */
  playerProfiles?: { red?: ProfileTarget | null; black?: ProfileTarget | null };
  /** A muted line after each seat strip's name, keyed like `players`: the
   *  team for a broadcast game, where lichess puts title and rating. */
  seatDetails?: { red?: string; black?: string };
  /**
   * Draw the names as strips above and below the board. OPT-IN, and separate
   * from `players` on purpose: every game-review surface already passes
   * `players` for the accuracy summary and crosstable, and already shows the
   * pairing in its own meta card, so keying the strips off `players` rendered
   * them twice on every game page. Only a surface with no other place to name
   * the seats -- a study chapter -- asks for these.
   */
  seatLabels?: boolean;
  /** Broadcast boards only (#1374): the bars carry the player's photo, title
   *  and rating, keyed like `players`, and stand taller to fit them.
   *  Unset, the bars are the plain strips every other surface has. */
  seatCards?: { red: SeatCard; black: SeatCard };
  /** Visual ink bound to the first/second analysis seats. Flip variants set this
   *  after the opening reveal; analysis ownership remains keyed by seat. */
  seatColors?: ReviewSeatColors;
  /** True for variants whose seats are move-order slots until an opening flip binds
   *  their ink (Banqi, Flip Jungle). With no `seatColors` yet, the seat strips render
   *  a neutral disc rather than naming a colour nobody owns, until the view itself
   *  names the first seat's ink (`TreePresentation.firstSeatInk`). */
  seatInkBindsOnFlip?: boolean;
  /** Show which pieces are still face-down, right under the board. Study chapters
   *  only; drawn by the variants that define `TreePresentation.hiddenPool`. */
  hiddenPoolPanel?: boolean;
  /** Show the "Crosstable" underboard tab. */
  showCrosstable?: boolean;
  /** Lazy head-to-head body for the Crosstable tab (review/crosstable.ts). */
  crosstable?: { load(): Promise<HTMLElement> };
  /** Prebuilt provenance panel (source / event / date / flags …). When present, a
   *  "Game info" underboard tab renders it. The historical-library caller supplies
   *  it; played/analysis surfaces leave it undefined. */
  provenance?: HTMLElement;
  /** A caller-labelled info panel rendered as the FIRST underboard tab. The study
   *  surface uses it for the study's own description + favorite + errata, so those
   *  live under the board instead of crowding the left rail. */
  aboutTab?: { label: string; body: HTMLElement };
  /** A block shown in full at the foot of the underboard, outside the tabs, so
   *  no tab choice hides it. The study surface puts its description here. */
  underboardNote?: HTMLElement;
  /** Extra rows for the Share & export tab. The study surface puts its PGN
   *  download here, with the other ways of getting the content out. */
  shareExtra?: HTMLElement[];
  /** Opening-explorer panel for surfaces with a game corpus behind them. Kept
   *  fully opaque here (an element plus a per-node setter) so this controller
   *  stays variant-neutral: the caller owns the variant types and the lookup. */
  explorer?: {
    el: HTMLElement;
    /** The menu row's label when the pane is not an opening book. */
    label?: string;
    /** Where the pane sits: over the foot of the move list (the default), or
     *  below the rail box, for a board too short to leave the move list any
     *  room to share (banqi's 4x8). */
    placement?: 'rail' | 'below-rail';
    setTruth(truth: Truth): void;
    /** Called with whether the explorer panel is open. */
    setActive(active: boolean): void;
    /** Register the handler that plays a move the reader clicked in the table. */
    onPlayMove(handler: (move: Move) => void): void;
    /** Register the handler for hovering a move in the table: it hands back a
     *  ready-built board arrow (or null on leave). The caller builds it with the
     *  standard hover arrow (review/hover-arrow.ts): the engine arrow's shape in
     *  a book or result ink. */
    onHoverMove(handler: (arrow: Arrow | null) => void): void;
  };
  /** Game result appended to the move list as a terminal block (lichess: "0-1"
   *  over the termination line). Postgame surfaces supply it; the analysis board
   *  (no finished game) omits it. */
  result?: { score: string; label: string };
  /** Always-visible FEN + moves-import block under the underboard panel (the
   *  lichess.org/analysis anatomy). `onImport` receives the pasted game text and
   *  returns an error message to display, or null when it navigated/re-mounted.
   *  Only the analysis board supplies it; played/historical games keep these
   *  fields in the Share & export tab. */
  importPanel?: {
    onImport(text: string): string | null;
    /** Accept a pasted FEN and re-mount from that position. When present the FEN
     *  box turns editable (Enter, or leaving it changed, submits); absent =
     *  the box stays a read-only mirror of the current node. */
    onImportFen?(fen: string): string | null;
    /** One sentence under the fields explaining the FEN this board expects (the
     *  dealt variants explain `X` and the pool). Absent = no hint line. */
    hint?: string;
    /** Shown in the panel's error line from the first render: the analysis
     *  board says so when the `?fen=` it was opened with could not be read. */
    initialError?: string;
    /** The free analysis board of a dealt variant only (#1308): the node's
     *  DEALT fen, hidden identities included, for a "Copy with hidden pieces"
     *  button under the FEN box. The box itself stays public. No real game's
     *  review supplies an import panel, so none can offer this. */
    dealtFen?(truth: Truth): string;
    /** The free analysis board of a dealt variant only (#1309): a "Shuffle"
     *  button beside "Copy with hidden pieces" that deals the hidden pieces
     *  again. It is shown only while no move has been played and `offered`
     *  says the root is the game's full face-down start; anywhere else it is
     *  absent, not disabled. `onShuffle` re-mounts the board on a new deal. */
    shuffleDeal?: { offered(rootTruth: Truth): boolean; onShuffle(): void; hint?: string };
  };
  /** Enable "Add to study" in the control-bar menu and the Share & export tab:
   *  the current tree as a new study, or as a chapter of one the reader has. Absent = the item is omitted (the study page itself omits it —
   *  you are already in a study).
   *  `fromGame` names a finished hidden-deal game: the server builds the
   *  chapter from the stored deal and moves (#1363), since this board holds
   *  only what the players saw. */
  studyExport?: {
    variant: StudyVariantId;
    name: string;
    fromGame?: { gameId: string };
    /** Chapter tags saved with a tree (StudyExportRequest.tags). */
    tags?: Record<string, string>;
  };
  /** Persist the board's CURRENT facing as the chapter's default, for an owner.
   *  Sits under Flip board in the same menu because that is where an author
   *  looks when they think about orientation, and the pair reads as what it is:
   *  flip for now, or keep it. Omitted for readers and non-study surfaces. */
  saveDefaultOrientation?: (flipped: boolean) => Promise<string | null>;
  /** Enable the menu's "Clear moves" action: drop every move back to the root
   *  position, keeping a FEN-seeded root. Only the analysis board sets it; wiping
   *  the moves of a game that was actually played is meaningless. */
  allowClearMoves?: boolean;
  /** Enable the menu's Reveal/Hide identities toggle, for an identity-hidden
   *  variant whose review board is masked as-played (jieqi). The ADAPTER owns what
   *  revealing means — this only carries the flag back to it and re-renders — so a
   *  variant opts in by supplying the setter its own projection reads. */
  revealHidden?: { setRevealed(next: boolean): void };
  /** A finished game's review of a flip variant (banqi, Three Kingdoms banqi,
   *  Flip Jungle, jieqi; #824): show what each still-face-down piece was, as a
   *  ghost face on hover (desktop) and from the menu's Reveal identities (every
   *  device). The variant mount wires the identities (withFaceDownReview in
   *  face-down-faces.ts); the controller only adds the hover. Postgame only: a
   *  study or the analysis board never shows more than the game showed. */
  showFaceDown?: boolean;
  /** Menu action "Analyse from here": continue the CURRENT position on the
   *  standalone analysis board. Returns the href for the node's truth. A dealt
   *  variant pins its exact deal in that URL (the dealt FEN), so the analysis
   *  board continues THIS game's reveals rather than a fresh deal. Postgame
   *  surfaces set it; the analysis board itself omits it. */
  analyseFromHere?: (truth: Truth) => string;
  /** Menu action "Board editor": open the editor at the current position.
   *  Returns the href for the node's truth. Only the analysis board sets it; a
   *  dealt variant's free board passes its own deal (the dealt FEN, #1308),
   *  which no real game's review ever does. */
  boardEditorHref?: (truth: Truth) => string;
  /** Menu action "Practice with the computer": play the CURRENT position out
   *  against the engine (/practice/position). Returns the href for the node's
   *  truth. Only variants the practice page plays set it. */
  /** Null where there is nothing to practise (the game's final position): the
   *  row hides itself each time the menu opens on such a node. */
  practiceFromHere?: (truth: Truth) => string | null;
  /** Menu action "New deal": re-deal a hidden-deal analysis board (a fresh random
   *  deal). Only the dealt variants' analysis surfaces set it. */
  newDeal?: () => void;
  /** Fired after every render with the moves from the root to the CURRENT node
   *  (the line on screen, variations included). The analysis surfaces mirror it
   *  into the URL (`?moves=`), so the address bar is always the share link for
   *  the position being looked at (lichess keeps its `#ply` the same way). */
  onLineChange?: (moves: Move[]) => void;
};

/** Handle returned by mountTreeReview: lets a caller snapshot the current tree
 *  (to persist it — "save as study", autosave). */
export interface TreeReviewHandle {
  serialize(): SerializedTree;
  /** Navigate the recorded mainline from an external chart. */
  jumpToPly(ply: number): void;
  /** The move-list text of the mainline move that reached a ply ("a4-a5"), or
   *  '' past the end; an external chart's readout shows it after the number. */
  mainlineMoveLabel(ply: number): string;
  /** Stop everything the mount started: page-wide listeners, the layout's
   *  resize work, the local engine's worker, a whole-game sweep in flight. A
   *  surface that swaps reviews without a page load (a broadcast board opened
   *  in place, a finished board repainting) calls this before the next mount,
   *  or each mount leaves a Pikafish worker running behind it. */
  destroy(): void;
}

/** Keyboard listener is document-wide; on re-mount (import re-seeds) abort the
 *  previous one so handlers don't stack. */
let keyboardAbort: AbortController | null = null;

export function mountTreeReview<Move, Truth, View, Color, Arrow, Marker>(
  root: HTMLElement,
  presentation: TreePresentation<Move, Truth, View, Color, Arrow, Marker>,
  config: TreeReviewConfig<Move, Truth, Arrow>,
): TreeReviewHandle {
  const evalText = presentation.formatEval ?? formatEval;
  /** One whole-game eval as the move list, chart and phone readout write it: a rule
   *  verdict in words, never as the "#1" its mate score would format to. */
  const entryEvalText = (entry: Pick<PlyEval, 'cp' | 'mate' | 'rule'>): string =>
    entry.rule ? formatRuleEvalShort(entry.rule) : evalText(entry.cp, entry.mate);
  const ruleVerdictNote = (rule: PlyEval['rule']): string =>
    presentation.engine?.ruleWaitsForOwnMove ? ruleOwnMoveNote(rule) : ruleRecordNote();
  type Node = GameTreeNode<Move, Truth>;
  type Tree = GameTree<Move, Truth, View>;
  const { adapter } = presentation;

  // One signal for everything this mount starts; destroy() aborts it.
  const mountAbort = new AbortController();
  // A study prints its authored notes inside the move list, each under its move
  // (lichess). The phone strip is one sideways row with no room for prose, so
  // there the moves carry a marker and the note shows in the slot below it.
  const studyPhoneQuery =
    config.reviewSurface === 'study' && typeof window.matchMedia === 'function'
      ? window.matchMedia(STUDY_PHONE_QUERY)
      : null;
  const studyNotesInline = (): boolean =>
    config.reviewSurface === 'study' && !studyPhoneQuery?.matches;
  const tree: Tree = config.initialTree
    ? deserializeTree(adapter, config.initialTree, config.root?.truth)
    : createGameTree(adapter, config.moves, config.root?.truth);
  // Plies before the root, as the root position's own move number counts them
  // (#1307): a board opened at move 15 numbers its moves and engine lines from
  // 15. Display only; every tree index and parity check keeps node.ply.
  const rootPly = treeRootPly(adapter, tree.root.truth);
  /** The ply a node is numbered by in the move list, engine lines and labels. */
  const shownPly = (node: Node): number => node.ply + rootPly;
  // A custom root repositions the engine too: 'moves' engines replay UCIs from
  // this base instead of the variant's startpos.
  const engineBaseFen =
    config.root && presentation.engine ? presentation.engine.fen(tree.root.truth) : undefined;
  const recordedPath = tree.mainlinePath();
  const mainlineLen = recordedPath.length;
  const notifyChange = (): void => config.onChange?.();

  const defaultPath: TreePath = config.initialPosition === 'start' ? [] : tree.last();
  let currentPath: TreePath = defaultPath;
  // Replay mode (review-autoplay.ts), built with the ☰ menu; declared here
  // because every cursor move reports to it (afterNavigate).
  let replayAutoplay: ReviewAutoplay | null = null;
  if (config.urlPly) {
    const ply = plyFromUrl();
    if (ply !== null) currentPath = tree.mainlinePath().slice(0, Math.min(ply, mainlineLen));
  }
  // `?flip=1` opens the review from the second seat's side: the crosstable links
  // a row's games that way, so a click reads as "this game from their side".
  // An explicit initialFlipped (the study's chapter orientation) still wins.
  let flipped = presentation.fixedOrientation ? false : (config.initialFlipped ?? flippedFromUrl());

  const currentNode = (): Node => tree.nodeAt(currentPath) ?? tree.root;
  const orientation = (): Color => presentation.perspective(flipped);

  const uciTo = (node: Node): string[] => {
    const line: string[] = [];
    for (let n: Node | null = node; n?.parent; n = n.parent) {
      if (n.move) line.unshift(adapter.toEngineUci(n.move));
    }
    return line;
  };
  const movesTo = (node: Node): Move[] => {
    const line: Move[] = [];
    for (let n: Node | null = node; n?.parent; n = n.parent) {
      if (n.move) line.unshift(n.move);
    }
    return line;
  };

  // ── Boards + gauge column. Captures live in fixed-height player rows;
  // drop reserves retain their dedicated rail pockets.
  //
  // adapter.project() returns ONE view (open variants) or N (fog: truth +
  // per-POV). The primary-tier view is the INTERACTIVE analysis board; any
  // secondaries are read-only projections re-rendered on every navigation
  // (click-to-promote enlarges one, but input stays on the truth board). A
  // single-view variant builds exactly one board and renders as before.
  const projectionShape = adapter.project(tree.root.truth);
  const multiBoard = projectionShape.length > 1;

  // Play a move on the interactive board → branch the tree and follow it.
  const handleMove = (move: Move): boolean => {
    const next = tree.addMove(currentPath, move);
    if (!next) return false;
    currentPath = next;
    moveTree.rebuild();
    render();
    notifyChange();
    afterNavigate();
    return true;
  };
  // Clicking a move in the opening explorer plays it, same as playing it on the
  // board: the explorer is a navigation surface, not a readout.
  config.explorer?.onPlayMove(handleMove);
  // Hovering a move previews it as an arrow (the caller built its look: the
  // standard hover arrow, review/hover-arrow.ts). The explorer pane also hosts
  // the xiangqi tablebase table, which previews through this same slot.
  let explorerHoverArrow: Arrow | null = null;
  config.explorer?.onHoverMove((arrow) => {
    explorerHoverArrow = arrow;
    paintOverlays();
  });

  // Right-drag draws an annotation shape on the CURRENT node (toggle: re-drawing
  // the same shape removes it). Green by default, red with a modifier held.
  const handleDrawShape = (orig: string, dest: string | null, { alt }: { alt: boolean }): void => {
    const brush = alt ? 'red' : 'green';
    const shape: NodeShape =
      !dest || dest === orig
        ? { kind: 'circle', brush, orig }
        : { kind: 'arrow', brush, orig, dest };
    const same = (s: NodeShape): boolean =>
      s.kind === shape.kind &&
      s.orig === shape.orig &&
      s.dest === shape.dest &&
      s.brush === shape.brush;
    const existing = currentNode().annotations?.shapes ?? [];
    const nextShapes = existing.some(same)
      ? existing.filter((s) => !same(s))
      : [...existing, shape];
    tree.annotateAt(currentPath, { shapes: nextShapes });
    paintOverlays();
    annotationEditor?.setAnnotations(currentNode().annotations);
    notifyChange();
  };

  type BoardSlot = {
    key: string;
    wrap: HTMLElement;
    boardEl: HTMLElement;
    handle: TreeBoardHandle<View, Color, Arrow, Marker>;
    primary: boolean;
  };
  // The view for a board key at the current node (re-projected per navigation).
  const viewForKey = (key: string): View | null =>
    adapter.project(currentNode().truth).find((v) => v.key === key)?.view ?? null;

  // Fog variants project N views (truth + each seat's fogged POV). The review
  // surface standardizes on ONE interactive board plus a segmented perspective
  // toggle beneath it (Red | Truth | Black) — the same control the watch page
  // uses — instead of a dominant truth board flanked by two small read-only POV
  // boards. Open variants project a single truth view: one board, no toggle. The
  // board keys fog off enabled() (showFog: !enabled()), so a single instance
  // renders the fully-revealed truth or a fogged POV as `currentPov` flips.
  const primaryProjection =
    projectionShape.find((pv) => pv.tier === 'primary') ?? projectionShape[0]!;
  const truthKey = primaryProjection.key;
  // Which projected view the single board currently shows. Input (branching the
  // tree) is live only on the truth view; POV views are read-only projections.
  let currentPov = truthKey;

  const wrap = document.createElement('section');
  wrap.className = presentation.boardWrapClassName;
  const boardEl = document.createElement('div');
  boardEl.className = presentation.boardHostClassName;
  const boardAriaLabel = config.boardAriaLabel ?? presentation.defaultBoardAriaLabel;
  boardEl.setAttribute('aria-label', boardAriaLabel);

  // Seat labels: thin strips above and below the board naming who has which
  // side. `config.players` alone was not enough -- it only ever reached the
  // crosstable and the accuracy summary, both of which need an analysis a study
  // chapter does not have, so a chapter of a real game had no way to say who
  // had Red except its own title, which cannot follow a flip.
  //
  // The strips are laid out by ORIENTATION, so flipping the board moves the
  // names with it: the side at the bottom is always the one facing the reader.
  const seatNames = config.seatLabels ? (config.players ?? {}) : undefined;
  // The caller's binding wins (a finished game has one opening flip). Otherwise
  // the displayed position says which ink its first seat plays.
  const seatColorsIn = (view: View | null): ReviewSeatColors | undefined => {
    if (config.seatColors || !config.seatInkBindsOnFlip || !view) return config.seatColors;
    const first = presentation.firstSeatInk?.(view);
    if (!first) return undefined;
    return { red: first, black: first === 'red' ? 'black' : 'red' };
  };
  const topSeat = seatNames ? document.createElement('div') : null;
  const bottomSeat = seatNames ? document.createElement('div') : null;
  const hiddenPoolEl =
    config.hiddenPoolPanel && presentation.hiddenPool ? document.createElement('div') : null;
  if (hiddenPoolEl) hiddenPoolEl.className = 'hidden-pool review-hidden-pool';
  function paintHiddenPool(view: View | null): void {
    if (!hiddenPoolEl) return;
    const rootView = adapter.project(tree.root.truth).find((pv) => pv.key === currentPov)?.view;
    if (view && rootView) presentation.hiddenPool?.(hiddenPoolEl, view, rootView);
    else hiddenPoolEl.replaceChildren();
  }
  function paintSeats(view: View | null = viewForKey(currentPov)): void {
    if (!topSeat || !bottomSeat || !seatNames) return;
    const rootView = presentation.seatCaptures
      ? adapter.project(tree.root.truth).find((pv) => pv.key === currentPov)?.view
      : undefined;
    // Clocks belong to the played line, even after a variation is promoted.
    const onRecordedLine = currentPath.every((id, i) => recordedPath[i] === id);
    const clocks = onRecordedLine ? config.moveClocks?.[currentNode().ply] : undefined;
    // `perspective(false)` is the variant's unflipped side, which is Red for
    // every red/black variant and White for chess. Comparing against it avoids
    // hardcoding an ink name in the shared controller.
    const bottomIsRed = orientation() === presentation.perspective(false);
    const near = bottomIsRed ? seatNames.red : seatNames.black;
    const far = bottomIsRed ? seatNames.black : seatNames.red;
    // The INK each slot renders as, in two steps. `perspective()` gives the
    // variant's own side id -- an ink already for chess ('white') and the xiangqi
    // family ('red'), but a move-order SEAT for the flip variants, whose colour is
    // only decided by the opening reveal. seatStripDisplayInk finishes the job by
    // routing that seat through the same `seatColors` mapping the meta card, the
    // advantage chart and the move-time bars all use, so the strips can no longer
    // contradict them.
    const { top: topSeat_, bottom: bottomSeat_ } = seatStripInks(presentation.perspective, flipped);
    const seatColors = seatColorsIn(view);
    const toInk = (seat: Color): string =>
      seatStripDisplayInk(
        // seatColors names analysis slots, whereas perspective gives the board
        // side. On a Black-first board, physical Black is the FIRST slot.
        seatColors ? (seat === presentation.perspective(false) ? 'red' : 'black') : String(seat),
        seatColors,
        config.seatInkBindsOnFlip ?? false,
      );
    const topInk = toInk(topSeat_);
    const bottomInk = toInk(bottomSeat_);
    const profiles = config.playerProfiles;
    const nearProfile = bottomIsRed ? profiles?.red : profiles?.black;
    const farProfile = bottomIsRed ? profiles?.black : profiles?.red;
    const details = config.seatDetails;
    const nearDetail = bottomIsRed ? details?.red : details?.black;
    const farDetail = bottomIsRed ? details?.black : details?.red;
    const cards = config.seatCards;
    const nearCard = bottomIsRed ? cards?.red : cards?.black;
    const farCard = bottomIsRed ? cards?.black : cards?.red;
    // A nameless seat falls back to a word. Before the flip binds, no colour word
    // is true, so it falls back to the move order instead of picking a side.
    const inkWord = (ink: string, isFirstMover: boolean): string => {
      if (ink === UNBOUND_SEAT_INK) return isFirstMover ? t('setup.first') : t('setup.second');
      const branded = presentation.seatInkLabel?.(ink);
      if (branded) return branded;
      if (ink === 'red') return t('setup.red');
      if (ink === 'black') return t('setup.black');
      if (ink === 'white') return t('setup.white');
      if (ink === 'blue') return t('setup.blue');
      return `${ink.charAt(0).toUpperCase()}${ink.slice(1)}`;
    };
    // The server names a nameless guest seat with the English literal 'Guest'
    // (a placeholder, not a name); every other name is shown as sent.
    const displayName = (name: string | undefined): string | undefined =>
      name === 'Guest' ? t('watch.guest') : name;
    const paint = (
      el: HTMLElement,
      name: string | undefined,
      profile: ProfileTarget | null | undefined,
      ink: string,
      isFirstMover: boolean,
      slot: 'top' | 'bottom',
      detail: string | undefined,
      card: SeatCard | undefined,
    ): void => {
      el.className = `review-seat review-seat--${slot} review-seat--${ink}`;
      el.replaceChildren();
      const disc = seatDiscEl(ink === UNBOUND_SEAT_INK ? null : ink, 'review-seat__disc');
      // A seat with no name falls back to its ink word, which names nobody, so
      // the link is bound to the resolved name rather than the slot.
      const shown = card?.name ?? displayName(name);
      const label = shown
        ? playerNameEl(shown, profile ?? null, 'review-seat__name')
        : playerNameEl(inkWord(ink, isFirstMover), null, 'review-seat__name');
      const muted = shown && detail ? document.createElement('span') : null;
      if (muted) {
        muted.className = 'review-seat__detail';
        muted.textContent = detail ?? '';
      }
      if (card) {
        // Two lines: the name has the first to itself, so a long team or a full
        // row of captures never pushes it out.
        const lines = document.createElement('div');
        lines.className = 'review-seat__lines';
        const first = document.createElement('div');
        first.className = 'review-seat__line';
        first.append(disc, ...(card.title ? [card.title] : []), label);
        lines.append(first);
        if (card.rating || muted) {
          const second = document.createElement('div');
          second.className = 'review-seat__line review-seat__line--sub';
          second.append(...[card.rating, muted].filter((part) => part !== null));
          lines.append(second);
        }
        el.append(card.portrait, lines);
      } else {
        // The team sits with the name it qualifies; the captures follow it.
        el.append(disc, label, ...(muted ? [muted] : []));
      }
      if (presentation.seatCaptures) {
        const material = document.createElement('div');
        material.className = 'review-seat__material review-material-row';
        const owner = slot === 'top' ? bottomInk : topInk;
        if (view && rootView) presentation.seatCaptures(material, view, rootView, owner);
        el.append(material);
      }
      if (clocks) {
        const clock = document.createElement('span');
        clock.className = 'review-seat__clock';
        clock.textContent = formatClock(isFirstMover ? clocks.first : clocks.second);
        el.append(clock);
      }
    };
    // The first-mover SEAT is the one `perspective(false)` names, whatever ink it
    // ended up with; it is the bottom strip exactly when the board is unflipped.
    paint(topSeat, far, farProfile, topInk, !bottomIsRed, 'top', farDetail, farCard);
    paint(bottomSeat, near, nearProfile, bottomInk, bottomIsRed, 'bottom', nearDetail, nearCard);
  }
  if (topSeat && bottomSeat) {
    // Absolute rows keep the board's measured geometry independent of material;
    // reserved margins keep names, clocks and captures clear of adjacent UI.
    wrap.classList.add('review-board-wrap--seated');
    if (presentation.seatCaptures) wrap.classList.add('review-board-wrap--captures');
    if (config.seatCards) wrap.classList.add('review-board-wrap--cards');
    paintSeats();
    wrap.append(boardEl, topSeat, bottomSeat);
  } else {
    wrap.append(boardEl);
  }
  // Say WHY the board refuses input, next to the board that is refusing it. A
  // silently dead board reads as a bug; a labelled one reads as a mode, and the
  // action beside it is the way out of that mode.
  if (config.boardReadOnly) {
    wrap.classList.add('review-board-wrap--read-only');
    const notice = document.createElement('div');
    notice.className = 'review-board-readonly';
    const why = document.createElement('span');
    why.textContent = config.boardReadOnly.reason;
    notice.append(why);
    if (config.boardReadOnly.action) {
      const act = document.createElement('button');
      act.type = 'button';
      act.className = 'review-board-readonly__action';
      act.textContent = config.boardReadOnly.action.label;
      act.addEventListener('click', config.boardReadOnly.action.onClick);
      notice.append(act);
    }
    wrap.append(notice);
  }
  const interactive = presentation.createBoard({
    board: boardEl,
    signal: mountAbort.signal,
    getInteractionView: () => viewForKey(currentPov),
    getPerspective: orientation,
    // A read-only board offers no seat, so nothing is draggable in the first
    // place rather than being draggable and silently refused.
    seatFor: (view) => (config.boardReadOnly ? null : presentation.seatFor(view)),
    // Only the truth view plays moves; POV views are read-only (and fogged).
    enabled: () => !config.boardReadOnly && currentPov === truthKey,
    onMove: (move) => {
      if (config.boardReadOnly) return;
      if (currentPov === truthKey) handleMove(move);
    },
    onDrawShape: (orig, dest, opts) => {
      if (currentPov === truthKey) handleDrawShape(orig, dest, opts);
    },
  });
  if (config.showFaceDown) installFaceDownPeek(boardEl, mountAbort.signal);
  const primarySlot: BoardSlot = {
    key: truthKey,
    wrap,
    boardEl,
    handle: interactive,
    primary: true,
  };
  // One board reaches the scaffold — the board-stage renders it exactly as a
  // single-view (open) variant; the POV toggle carries the other perspectives.
  const boardSlots: BoardSlot[] = [primarySlot];

  // The perspective toggle: a segmented control under the board that swaps which
  // projected view the single board shows. Built once for fog (multi-view)
  // variants and synced on every render; absent for single-view variants.
  const povToggle = multiBoard ? buildPovToggle() : null;
  if (povToggle) {
    // The row goes under the bottom seat bar, which stays flush with the board
    // (seat-labels.css).
    wrap.classList.add('review-board-wrap--pov');
    wrap.append(povToggle.el);
  }

  function buildPovToggle(): { el: HTMLElement; sync: () => void } {
    const secondaries = projectionShape.filter((pv) => pv.key !== truthKey);
    // Truth in the MIDDLE (Red | Truth | Black), matching the watch-page toggle;
    // fall back to truth-first if a variant ever projects other than two POVs.
    const ordered =
      secondaries.length === 2
        ? [secondaries[0]!, primaryProjection, secondaries[1]!]
        : [primaryProjection, ...secondaries];
    const group = document.createElement('div');
    group.className = 'review-pov';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Board perspective');
    const buttons: HTMLButtonElement[] = [];
    const sync = (): void => {
      for (const button of buttons) {
        const active = button.dataset.pov === currentPov;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', active ? 'true' : 'false');
      }
    };
    for (const pv of ordered) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'review-pov__button';
      button.dataset.pov = pv.key;
      // Compact single word: the projection label is "Red's view" — strip the
      // possessive so the segmented control stays terse (truth reads "Truth").
      button.textContent =
        pv.shortLabel ?? (pv.key === truthKey ? pv.label : pv.label.replace(/['’]s view$/i, ''));
      button.setAttribute('aria-pressed', pv.key === currentPov ? 'true' : 'false');
      button.addEventListener('click', () => {
        if (currentPov === pv.key) return;
        currentPov = pv.key;
        render();
      });
      buttons.push(button);
      group.append(button);
    }
    return { el: group, sync };
  }

  // No client engine → no eval gauge (and no engine panel below).
  const evalBar = presentation.engine ? createEvalBar() : null;
  const gaugeSpacer = () => {
    const spacer = document.createElement('div');
    spacer.className = 'review-shell__gauge-spacer';
    return spacer;
  };

  // ── Engine (live, current node) ──
  // On-board PV arrows: live MultiPV lines win; with the engine off (or between
  // a ply change and the first fresh update) fall back to the whole-game
  // analysis' best move for the current mainline node; otherwise no arrows.
  // NOTE: declared before createEnginePanel — its constructor clears output,
  // which fires onLines(null) → paintOverlays() synchronously.
  let gameAnalysis: GameAnalysis | null = null;
  // Phase segmentation computed once per analysis load (variant-supplied heuristic).
  let gamePhases: GamePhases | undefined;
  // Decision-vs-luck overlay (jieqi). Reveal plies get a decision glyph (merged into the move
  // list) + a per-move luck readout (the advice line) + a two-number summary block.
  let decisionOverlay: DecisionOverlay | null = null;
  let engineLines: CevalLine[] | null = null;
  // Threat mode's lines (#1284): the other side's best line from the position
  // on the board. Never engineLines, so Space, retro and the phone row never
  // treat them as a move to play here.
  let threatLines: CevalLine[] | null = null;
  let threatActive = false;
  // The analysis page's phone chrome; built after the controls, but the engine
  // callbacks below reach it, so it is declared with the engine state.
  let phoneBar: AnalysisPhoneBar | null = null;
  // The phone game review's engine bar and Engine button (#619); built with the
  // controls, reached from the engine callbacks like phoneBar.
  let reviewEngine: ReviewEngineToggle | null = null;
  // Retro mode ("Learn from your mistakes"), open or not. Declared up here with
  // the engine state because the engine panel's constructor fires onLines
  // synchronously, and that callback reads it.
  let retro: RetroController<Node> | null = null;
  let retroPanel: RetroPanel | null = null;
  // Whether the local engine is switched on. Two arrow sources key off it:
  //  - engine ON: the local engine's lines (or, until they arrive, the stored best
  //    move for the position on the board). The local engine wins outright.
  //  - engine OFF: on the position a JUDGED mainline move was played from, the
  //    better move the stored analysis named (the eval track's best move, or a
  //    reveal's ranked alternatives), so "?? h5-h0 was best." is also on the board
  //    where h5-h0 could have been played. The judged move's own position carries
  //    its glyph badge instead. Positions whose next move was fine, sidelines, and
  //    variants that will not quote their eval's best move draw nothing.
  let engineOn = false;
  const engineOverlaysSupported = Boolean(
    (presentation.engine?.engineArrowsFromLines || presentation.engine?.engineMarkersFromLines) &&
      (presentation.engine.bestMoveArrow || presentation.engine.bestMoveMarker),
  );
  // Best-move arrows (the board menu's row / `a`, #1285). Gates both derived
  // overlay sources below, so turning it off means no engine ink on the board; the user's
  // own drawn shapes are unaffected (they are appended in paintOverlays).
  let showEngineArrows = readEngineArrowsEnabled();
  // One engine line on a phone's analysis board or game review (#1312): the
  // stored line count and the desktop card keep every line, but the board
  // draws only the best one there, matching the one-line engine row.
  function overlayLines<T>(lines: readonly T[]): T[] {
    const phone = (phoneBar || reviewEngine) && window.matchMedia?.('(max-width: 600px)').matches;
    return phone ? lines.slice(0, 1) : [...lines];
  }
  // Engine PV / analysis-best arrows and markers for the current node (transient, derived),
  // with the played poor-move arrow/marker painted underneath when the next mainline move
  // was judged poor and the board is drawing its better move.
  function engineOverlays(): { arrows: Arrow[]; markers: Marker[] } {
    const engine = presentation.engine;
    const none: { arrows: Arrow[]; markers: Marker[] } = { arrows: [], markers: [] };
    let base: { arrows: Arrow[]; markers: Marker[] };
    if (!engine) {
      base = storedBestOverlays();
    } else {
      if (!engineOverlaysSupported || !showEngineArrows) return none;
      if (retro?.hideEngineOutput()) return none;
      if (threatActive || (threatLines?.length && engine.threat)) {
        return threatLines?.length && engine.threat
          ? { arrows: engine.threat.arrowsFromLines(threatLines), markers: [] }
          : none;
      }
      base = none;
      if (engineLines?.length) {
        base = {
          arrows: engine.engineArrowsFromLines
            ? engine.engineArrowsFromLines(overlayLines(engineLines))
            : [],
          markers: engine.engineMarkersFromLines
            ? engine.engineMarkersFromLines(overlayLines(engineLines))
            : [],
        };
      } else if (SHOW_ANALYSIS_BEST_ARROW && engineOn && gameAnalysis) {
        const node = currentNode();
        if (mainlineNodes()[node.ply] === node) {
          const best = gameAnalysis.evals.find((entry) => entry.ply === node.ply)?.best;
          base = {
            arrows: engine.bestMoveArrow ? engine.bestMoveArrow(best) : [],
            markers: engine.bestMoveMarker ? engine.bestMoveMarker(best) : [],
          };
        }
      } else if (!engineOn && engine.showStoredBestWhenOff !== false) {
        const better = markedBetter();
        if (better) {
          const top = better.kind === 'move' ? better.uci : better.moves[0]?.uci;
          base = {
            arrows:
              better.kind === 'candidates' && engine.candidateArrows
                ? engine.candidateArrows(better.moves)
                : engine.bestMoveArrow
                  ? engine.bestMoveArrow(top)
                  : [],
            markers:
              better.kind === 'move' && engine.bestMoveMarker
                ? engine.bestMoveMarker(better.uci)
                : [],
          };
        }
      }
    }
    if (base.arrows.length === 0 && base.markers.length === 0) return base;
    const poor = markedPoorNext();
    if (!poor) return base;
    const poorArrows = presentation.playedPoorMoveArrow?.(poor.move, poor.judgment) ?? [];
    const poorMarkers = presentation.playedPoorMoveMarker?.(poor.move, poor.judgment) ?? [];
    return {
      arrows: mergePlayedPoorMoveArrows(poorArrows, base.arrows),
      markers: mergePlayedPoorMoveMarkers(poorMarkers, base.markers),
    };
  }
  /** The better move(s) the stored analysis names FROM the current position: the
   *  alternatives to the next mainline move, when that move was judged and retro is not
   *  hiding the answer. Null otherwise (lichess: the arrow is the best move from the
   *  position on the board, so the marked move's own position carries only its badge). */
  function markedBetter(): MarkBetter | null {
    const node = currentNode();
    if (mainlineNodes()[node.ply] !== node) return null;
    if (retro?.hidesPly(node.ply + 1)) return null;
    return betterFromPly(analysisMarkByPly, node.ply);
  }
  /** The played poor mainline move FROM the current position (ply + 1), when that move
   *  was judged poor and the board is allowed to show its better move (not hidden by
   *  retro, not withheld by quoteEvalBestMove: false). */
  function markedPoorNext(): { move: Move; judgment: PlayedPoorJudgment } | null {
    if (!markedBetter()) return null;
    const node = currentNode();
    const next = mainlineNodes()[node.ply + 1];
    const judgment = analysisMarkByPly.get(node.ply + 1)?.grade?.judgment;
    if (!next?.move || !judgment) return null;
    // The colour of the mark the list shows, which an author's own "?!" replaces.
    const shown = annotationByPathKey.get(pathKey(tree.pathTo(next)))?.suffixClass;
    return { move: next.move, judgment: isPlayedPoorJudgment(shown) ? shown : judgment };
  }
  /** The engine-off better-move ink for a page with no local engine: the same
   *  marked move an engine page draws while its engine is off. */
  function storedBestOverlays(): { arrows: Arrow[]; markers: Marker[] } {
    const stored = presentation.storedBest;
    const none = { arrows: [], markers: [] };
    if (!stored || !showEngineArrows || retro?.hideEngineOutput()) return none;
    const better = markedBetter();
    if (!better) return none;
    if (better.kind === 'candidates' && stored.candidateArrows) {
      return { arrows: stored.candidateArrows(better.moves), markers: [] };
    }
    const top = better.kind === 'move' ? better.uci : better.moves[0]?.uci;
    return {
      arrows: stored.bestMoveArrow?.(top) ?? [],
      markers: better.kind === 'move' ? (stored.bestMoveMarker?.(better.uci) ?? []) : [],
    };
  }
  // The move-list annotation map (glyph suffix / eval / advice per node), kept so
  // the board badge can read the SAME entry the list renders instead of deriving
  // its own judgment. Rebuilt by refreshMoveTreeAnnotations.
  let annotationByPathKey = new Map<string, MoveTreeAnnotation>();
  // Per-ply marks from the stored analysis (analysis-marks.ts), rebuilt with the map
  // above; the engine-off better-move arrows read it.
  let analysisMarkByPly = new Map<number, AnalysisMark>();
  /** Path key → the scored chance move behind each move-list luck badge (moveListLuck). */
  let luckByPathKey = new Map<string, { move: Move; luck: number; before: Truth }>();
  /** Path key → the mainline ply of each graded move, for the grade card. */
  let gradePlyByPathKey = new Map<string, number>();

  /** What the grade card says for the move at `key`: the engine's grade, read when the card
   *  opens. Null for an ungraded move, and for one whose glyph is the user's own (an
   *  authored "?" replaces the engine's and has no numbers behind it). Retro keeps the
   *  better move back until the reader has found it, as the advice line does. */
  function gradeAt(key: string): MarkGrade | null {
    const ply = gradePlyByPathKey.get(key);
    const mark = ply === undefined ? undefined : analysisMarkByPly.get(ply);
    if (ply === undefined || !mark?.grade) return null;
    const shown = annotationByPathKey.get(key);
    if (shown?.suffix !== mark.suffix || shown?.suffixClass !== mark.suffixClass) return null;
    if (!retro?.hidesPly(ply)) return mark.grade;
    const { best: _hidden, ...rest } = mark.grade;
    return rest;
  }

  /** Badge for the glyph on the move that LED to the current node (so it sits on
   *  the piece that just moved). Empty at the root, for variants without the
   *  hook, and for glyphs whose symbol we have no tone for. */
  function glyphMarkers(): Marker[] {
    const build = presentation.moveGlyphMarker;
    const node = currentNode();
    if (!build || !node.move) return [];
    const entry = annotationByPathKey.get(pathKey(currentPath));
    const tone = moveGlyphTone(entry?.suffix, entry?.suffixClass);
    if (!entry?.suffix || !tone) return [];
    const marker = build(node.move, { text: entry.suffix, tone });
    return marker ? [marker] : [];
  }

  /** Luck mark for the reveal that LED to the current node (mainline only: the decision
   *  layer scores the game as played, so a variation's reveal has no luck number). */
  function luckMarkers(): Marker[] {
    const build = presentation.moveLuckMarker;
    const node = currentNode();
    if (!build || !node.move || !node.parent) return [];
    const luck = analysisMarkByPly.get(node.ply)?.luck;
    if (luck === undefined || mainlineNodes()[node.ply] !== node) return [];
    const marker = build(node.move, { luck, before: node.parent.truth });
    return marker ? [marker] : [];
  }

  /** Retro mode: the mistake that was played, drawn as a red arrow on the
   *  position it was played from (lichess showBadNode, paleRed). */
  function retroArrows(): Arrow[] {
    const bad = retro?.showBadNode();
    const squares = bad?.move ? presentation.retro?.moveSquares(bad.move) : null;
    if (!squares) return [];
    return [
      presentation.shapeToArrow({
        kind: 'arrow',
        brush: 'red',
        orig: squares.orig,
        dest: squares.dest,
      }),
    ];
  }

  /** The rest of the same mistake: what the variant rings beside the arrow, or,
   *  where the move has no origin to draw an arrow from, a ring on the point the
   *  stone or dropped piece landed on. */
  function retroMarkers(): Marker[] {
    const bad = retro?.showBadNode();
    if (!bad?.move) return [];
    if (presentation.retro?.moveSquares(bad.move)) {
      return (presentation.retro.moveMarkers?.(bad.move) ?? []).map(presentation.shapeToMarker);
    }
    const judgment = analysisMarkByPly.get(bad.ply)?.grade?.judgment ?? 'mistake';
    return presentation.playedPoorMoveMarker?.(bad.move, judgment) ?? [];
  }

  /** The endpoints of a board arrow, for boards whose arrows carry `from`/`to`
   *  squares (every board renderer does); null for any that do not. */
  function arrowEnds(arrow: Arrow): { from: string; to: string } | null {
    const candidate = arrow as { from?: unknown; to?: unknown };
    return typeof candidate.from === 'string' && typeof candidate.to === 'string'
      ? { from: candidate.from, to: candidate.to }
      : null;
  }

  // Paint BOTH the derived engine arrows and the node's user-drawn shapes. User
  // arrows layer over engine arrows; user circles ride the marker overlay.
  function paintOverlays(): void {
    const shapes = currentNode().annotations?.shapes ?? [];
    const userArrows = shapes.filter((s) => s.kind === 'arrow').map(presentation.shapeToArrow);
    // Explorer-hover hint on top: it points at a candidate the reader is
    // considering, so it sits over engine ink and the user's own shapes.
    const hover = explorerHoverArrow ? [explorerHoverArrow] : [];
    // A drawn arrow on the same move as an engine arrow already says it: drop the
    // engine one so the board shows one arrow, not two stacked widths.
    const drawn = new Set(
      shapes.filter((s) => s.kind === 'arrow').map((s) => `${s.orig}>${s.dest ?? s.orig}`),
    );
    const engine = engineOverlays();
    const derived = engine.arrows.filter((arrow) => {
      const ends = arrowEnds(arrow);
      return !ends || !drawn.has(`${ends.from}>${ends.to}`);
    });
    interactive.setArrows([...derived, ...retroArrows(), ...userArrows, ...hover]);
    // Glyph first so a user's own circle on the same point draws over it: the
    // annotation they just made should not be hidden by a derived badge.
    // Luck under the glyph: when a reveal carries both, the verdict badge stays on top.
    interactive.setMarkers([
      ...engine.markers,
      ...retroMarkers(),
      ...luckMarkers(),
      ...glyphMarkers(),
      ...shapes.filter((s) => s.kind === 'circle').map(presentation.shapeToMarker),
    ]);
    refreshMoveGlyphs(boardEl);
  }

  // The local engine's deepest result per position, for the move list (#1281).
  // Kept in this browser only (memory plus localStorage), never sent to the
  // server. An open retro session neither records nor shows them: while the
  // reader solves, an eval beside a move would hand them the answer.
  const localEvals = presentation.engine && evalBar ? sharedLocalEvalStore() : null;
  const localEvalVariant = presentation.engine?.panelVariant;
  function localEvalFor(node: Node): MoveTreeLocalEval | null {
    if (!localEvals || !localEvalVariant || !node.parent || retro) return null;
    if (presentation.moveEvalVisible?.(node.truth) === false) return null;
    const input = engineInputFor(node);
    const stored = input ? localEvals.get(localEvalKey(localEvalVariant, input)) : undefined;
    if (!stored) return null;
    return {
      text: formatScore(localEvalVariant, stored.cp, stored.mate),
      title: t('engine.depth', { depth: stored.depth }),
      depth: stored.depth,
    };
  }
  function recordLocalEval(result: EnginePanelEval): void {
    if (!localEvals || !localEvalVariant || retro) return;
    const key = localEvalKey(localEvalVariant, result.input);
    if (!localEvals.record(key, result)) return;
    // The stream answers the position on the board; repaint just that move.
    const input = engineInputFor(currentNode());
    if (input && localEvalKey(localEvalVariant, input) === key) {
      moveTree.refreshEval(currentPath);
    }
  }

  const enginePanel =
    presentation.engine && evalBar
      ? createEnginePanel({
          variant: presentation.engine.panelVariant,
          formatPvMove: presentation.engine.formatPvMove,
          formatPvLine: presentation.engine.pvStopsAfter ? undefined : formatPvLineAsMoveList,
          relabelEvent: presentation.labelsEvent,
          evalBar,
          onLines: (lines, meta) => {
            const threat = meta?.threat === true;
            threatActive = threat;
            engineLines = !threat && lines?.length ? lines : null;
            threatLines = threat && lines?.length ? lines : null;
            // The retro grader reads the same stream the panel renders; it may
            // navigate (a verdict jumps back), so it runs before the repaint.
            // Threat lines grade nothing (threat mode is off while retro is open).
            if (!threat) retro?.onEngineLines(lines, meta);
            phoneBar?.syncEngine();
            reviewEngine?.sync();
            paintOverlays();
          },
          onFailed: () => retro?.onEngineFailed(),
          onEval: recordLocalEval,
          onToggle: (on) => {
            engineOn = on;
            if (!on) threatActive = false;
            config.localEngine?.onToggle(on);
            phoneBar?.setEngineOn(on);
            reviewEngine?.setOn(on);
            paintOverlays();
            // The engine bar above the board and the engine card under the
            // move list come and go with it; give the board what is left. Phone
            // only: wider screens keep the board as it was.
            if ((reviewEngine || phoneBar) && window.matchMedia?.('(max-width: 600px)').matches) {
              scaffold.refit();
            }
          },
          arrowsSupported: engineOverlaysSupported,
          showArrows: showEngineArrows,
          onShowArrowsChange: (enabled) => {
            showEngineArrows = enabled;
            writeEngineArrowsEnabled(enabled);
            paintOverlays();
          },
          pvPlayable: (pvUci) => playablePv(pvUci).playable,
          onPlayPv: (pvUci) => {
            playEngineLine(pvUci);
          },
          onPvHover: (pvUci) => showLinePreview(pvUci),
          ...(presentation.engine.threat ? { threat: () => threatFor(currentNode()) } : {}),
        })
      : null;

  /** The threat search the panel offers at `node` (#1284): none while retro
   *  mode is open (its grader reads the engine's lines) or the board shows a
   *  seat's view rather than the position itself. */
  function threatFor(node: Node): EngineThreat | null {
    const hook = presentation.engine?.threat;
    if (!hook || retro || currentPov !== truthKey) return null;
    const fen = hook.fen(node.truth);
    return fen === null ? { inCheck: true } : { fen };
  }

  // ── Engine lines on the board (#1279) ──
  // A click on a move in an engine line plays the line from the position on
  // screen through that move, as Space plays the first one. Only moves the
  // rules accept from that position are offered, and a hidden-piece variant's
  // line stops at the move that turns a piece up (pvStopsAfter).
  const decodeEngineMove = (uci: string, truth: Truth): Move | null => {
    const engine = presentation.engine;
    return engine?.moveFromEngineUci
      ? engine.moveFromEngineUci(uci, truth)
      : adapter.fromUci(uci, truth);
  };
  // The panel's lines in the move list's notation: each move spelled by the
  // adapter's moveLabel from the position on screen, so a notation change
  // (labelsEvent) reaches the lines exactly as it reaches the move list.
  // Null, so the panel spells per move, when the lines are not the position
  // on screen's (a seat's view, or a stale ply).
  function formatPvLineAsMoveList(
    pvUci: readonly string[],
    position: EnginePvPosition,
  ): EnginePvLine | null {
    if (currentPov !== truthKey) return null;
    const node = currentNode();
    const startPly = shownPly(node);
    if (position.ply !== undefined && position.ply !== startPly) return null;
    return {
      startPly,
      moves: pvMoveListLabels(pvUci, node.truth, {
        decode: decodeEngineMove,
        isLegal: (truth, move) => adapter.isLegal(truth, move),
        applyMove: (truth, move) => adapter.applyMove(truth, move),
        moveLabel: (move, parent) => adapter.moveLabel(move, parent),
        fallback: (uci) => presentation.engine?.formatPvMove(uci) ?? uci,
      }),
    };
  }
  const playablePv = (pvUci: readonly string[]): { playable: EnginePvPlayable; moves: Move[] } => {
    const moves: Move[] = [];
    const none = { playable: { length: 0, stopsAtReveal: false }, moves };
    // The same doors the board keeps: a read-only board, a seat's fogged view,
    // and retro's hidden engine output play nothing.
    if (config.boardReadOnly || currentPov !== truthKey || !engineOn) return none;
    if (retro?.hideEngineOutput()) return none;
    let truth = currentNode().truth;
    let stopsAtReveal = false;
    for (const [index, uci] of pvUci.entries()) {
      const move = decodeEngineMove(uci, truth);
      if (!move || !adapter.isLegal(truth, move)) break;
      moves.push(move);
      if (presentation.engine?.pvStopsAfter?.(truth, move)) {
        stopsAtReveal = index + 1 < pvUci.length;
        break;
      }
      truth = adapter.applyMove(truth, move);
    }
    return { playable: { length: moves.length, stopsAtReveal }, moves };
  };
  const playEngineLine = (pvUci: readonly string[]): boolean => {
    const { moves } = playablePv(pvUci);
    if (moves.length === 0 || moves.length < pvUci.length) return false;
    let path = currentPath;
    for (const move of moves) {
      const next = tree.addMove(path, move);
      if (!next) break;
      path = next;
    }
    if (path === currentPath) return false;
    currentPath = path;
    moveTree.rebuild();
    render();
    notifyChange();
    afterNavigate();
    return true;
  };

  // ── Engine line preview (#1286) ──
  // A mouse resting on a playable move in an engine line shows, on a small
  // board below the panel, the position after the line through that move,
  // drawn by the variant's own board. It takes the same moves a click would
  // play (playablePv), so a hidden-piece line is never shown past the move
  // that turns a piece up. While it is up, every change of hover glides it.
  let linePreview: {
    root: HTMLElement;
    host: HTMLElement;
    board: TreeBoardHandle<View, Color, Arrow, Marker>;
  } | null = null;
  let linePreviewView: View | null = null;
  let linePreviewShown: { pv: readonly string[]; moves: readonly Move[] } | null = null;
  const ensureLinePreview = () => {
    if (linePreview) return linePreview;
    const root = document.createElement('div');
    root.className = 'review-line-preview';
    root.hidden = true;
    root.setAttribute('aria-hidden', 'true');
    root.inert = true;
    const host = document.createElement('div');
    host.className = [presentation.boardHostClassName, 'review-line-preview__board']
      .filter(Boolean)
      .join(' ');
    root.append(host);
    enginePanel?.el.append(root);
    const factoryOpts: TreeBoardFactoryOptions<Move, View, Color> = {
      board: host,
      signal: mountAbort.signal,
      getInteractionView: () => linePreviewView,
      getPerspective: orientation,
      // Nothing on it is a seat and nothing plays; enabled keeps a fog
      // board from fogging the truth view it is handed.
      seatFor: () => null,
      enabled: () => true,
      onMove: () => {},
    };
    const board = presentation.createPreviewBoard
      ? presentation.createPreviewBoard(factoryOpts)
      : presentation.createBoard(factoryOpts);
    linePreview = { root, host, board };
    return linePreview;
  };
  // Below the panel, or above it when the window has no room below. Fixed, so
  // the rail's overflow does not clip it.
  const placeLinePreview = (): void => {
    if (!linePreview || linePreview.root.hidden || !enginePanel) return;
    const panel = enginePanel.el.getBoundingClientRect();
    const box = linePreview.root.getBoundingClientRect();
    const gap = 6;
    const below = panel.bottom + gap;
    const top =
      below + box.height <= window.innerHeight || panel.top - gap - box.height < 0
        ? below
        : panel.top - gap - box.height;
    linePreview.root.style.left = `${Math.round(panel.left)}px`;
    linePreview.root.style.top = `${Math.round(top)}px`;
  };
  const hideLinePreview = (): void => {
    linePreviewShown = null;
    linePreviewView = null;
    if (linePreview) linePreview.root.hidden = true;
  };
  const showLinePreview = (pvUci: readonly string[] | null): void => {
    if (!pvUci || pvUci.length === 0) {
      hideLinePreview();
      return;
    }
    // Checked again here, not taken on the panel's word: only a line a click
    // would play in full is shown.
    const { moves } = playablePv(pvUci);
    if (moves.length !== pvUci.length) {
      hideLinePreview();
      return;
    }
    const truths: Truth[] = [currentNode().truth];
    for (const move of moves) truths.push(adapter.applyMove(truths[truths.length - 1]!, move));
    const viewOf = (truth: Truth): View | null =>
      adapter.project(truth).find((v) => v.key === truthKey)?.view ?? null;
    const preview = ensureLinePreview();
    const previous = linePreviewShown;
    const view = viewOf(truths[truths.length - 1]!);
    const wasHidden = preview.root.hidden;
    // One move further along the same line glides it in with the variant's own
    // move animation (its turn-overs and last-move marks ride along); one move
    // back glides it out. Any other change while the board is up (another
    // line, a jump of several moves) glides every piece that differs from
    // where it was drawn to where it now stands. The first showing is instant.
    const samePrefix = (short: readonly string[], long: readonly string[]) =>
      short.every((uci, i) => long[i] === uci);
    const stepIn =
      previous !== null &&
      pvUci.length === previous.pv.length + 1 &&
      samePrefix(previous.pv, pvUci);
    const stepOut =
      previous !== null &&
      pvUci.length + 1 === previous.pv.length &&
      samePrefix(pvUci, previous.pv);
    const drawnBefore =
      !wasHidden &&
      previous !== null &&
      !stepIn &&
      !stepOut &&
      presentation.linePreviewGlides !== false
        ? snapshotPieceSlots(preview.host)
        : null;
    linePreviewView = view;
    linePreviewShown = { pv: [...pvUci], moves };
    preview.board.render(view, orientation());
    preview.root.hidden = false;
    placeLinePreview();
    if (wasHidden || !previous) return;
    if (drawnBefore) {
      glideChangedPieces(preview.host, drawnBefore, pieceAnimationDurationMs());
      return;
    }
    if (stepIn) {
      presentation.animateMove(preview.host, moves[moves.length - 1]!, orientation(), {
        before: viewOf(truths[truths.length - 2]!),
        after: view,
      });
    } else if (stepOut) {
      const last = previous.moves[previous.moves.length - 1];
      if (last) {
        presentation.animateMove(preview.host, last, orientation(), {
          reverse: true,
          before: viewOf(adapter.applyMove(truths[truths.length - 1]!, last)),
          after: view,
        });
      }
    }
  };
  window.addEventListener('scroll', placeLinePreview, {
    capture: true,
    passive: true,
    signal: mountAbort.signal,
  });
  window.addEventListener('resize', placeLinePreview, { signal: mountAbort.signal });

  // ── Move tree (right-click a move to promote/delete its branch) ──
  const isPrefix = (prefix: TreePath, of: TreePath): boolean =>
    of.length >= prefix.length && prefix.every((id, i) => of[i] === id);
  const moveTree: MoveTree = createMoveTree(tree, {
    onJump: (path) => go(path),
    onPromote: (path) => {
      adoptCompLine(path);
      tree.promoteToMainline(path);
      moveTree.rebuild();
      render();
      notifyChange();
    },
    onDelete: (path) => {
      if (isPrefix(path, currentPath)) currentPath = path.slice(0, -1);
      tree.deleteAt(path);
      moveTree.rebuild();
      render();
      notifyChange();
    },
    result: config.result,
    plyOffset: rootPly,
    localEval: localEvalFor,
    layout: presentation.moveListLayout,
  });
  presentation.moveListLuck?.({
    list: moveTree.el,
    luckAt: (key) => luckByPathKey.get(key) ?? null,
    signal: mountAbort.signal,
  });
  // The grade card: the board badge and the move list's glyph open it, each for its own move.
  const detachGradeBoard = attachGradeMarkCard(boardEl, () => gradeAt(pathKey(currentPath)));
  const detachGradeList = attachGradeGlyphCard(moveTree.el, gradeAt);
  mountAbort.signal.addEventListener(
    'abort',
    () => {
      detachGradeBoard();
      detachGradeList();
    },
    { once: true },
  );

  // ── Computer-injected refutation lines (lichess "computer variations") ──
  // Nodes grafted from the whole-game analysis' best-play PVs at every judged
  // move. They are real, clickable tree branches, but ephemeral: excluded from a
  // serialized study unless the user explicitly promotes (adopts) the line.
  const compKeys = new Set<string>();
  // Assessment glyph closing each grafted variation, keyed by its terminal node.
  // The best line's value is the eval BEFORE the played move (that eval IS what
  // best play reaches), so the whole line resolves to one verdict at its end.
  const compAssessmentByKey = new Map<string, string>();
  // Raised 10 -> 24 on 2026-08-27. The server stores 32; grafting only 10 meant
  // the best-play branch ended five moves a side in, which reads as a shallow
  // engine rather than a display cap.
  const MAX_INJECTED_PV_PLIES = 24;

  function injectBestLines(analysis: GameAnalysis): void {
    // Same rule as the "… was best" sentence: a variant that will not QUOTE the
    // truth eval's best move must not GRAFT it either. Suppressing only the text
    // left the line behind with nothing to explain it, which read worse than
    // before — the omniscient recommendation was still on screen, just mute.
    if (presentation.quoteEvalBestMove === false) return;
    // Which parser turns an analysis PV token into a move. A variant whose
    // analysis-engine UCI diverges from the board's move dialect (banqi,
    // jungle-flip, jieqi, jungle) ships its own `moveFromEngineUci`; it is the
    // SAME parser the engine panel and the best-move arrow already trust, so the
    // lines grafted here are drawn from a decoder the surface relies on
    // elsewhere. Until 2026-08-22 those variants were skipped entirely (a bare
    // adapter.fromUci would have grafted wrong moves) and kept only the textual
    // advice row.
    const decodeUci = presentation.engine?.moveFromEngineUci;
    const nodes = mainlineNodes();
    const evalByPly = new Map(analysis.evals.map((entry) => [entry.ply, entry]));
    let injected = false;
    for (const move of analysis.moves) {
      if (!move.judgment) continue;
      const before = evalByPly.get(move.ply - 1);
      const parent = nodes[move.ply - 1];
      if (!before || !parent) continue;
      const pv = before.pv?.length ? before.pv : before.best ? [before.best] : [];
      if (pv.length === 0) continue;
      let path = tree.pathTo(parent);
      let grafted = false;
      let first = true;
      for (const uci of pv.slice(0, MAX_INJECTED_PV_PLIES)) {
        const at = tree.nodeAt(path);
        if (!at) break;
        const pvMove = decodeUci ? decodeUci(uci, at.truth) : adapter.fromUci(uci, at.truth);
        if (!pvMove) break;
        // The refutation REPLACES the played move; when the "best" line opens
        // with the move actually played there is nothing to graft. Compared as
        // move KEYS rather than raw tokens: a dialect variant's PV token is not
        // the node id, so a token comparison would never match and would graft
        // the played move back onto itself as a "variation".
        if (first) {
          first = false;
          if (adapter.moveKey(pvMove) === nodes[move.ply]?.id) break;
        }
        const isNew = !at.children.some((child) => child.id === adapter.moveKey(pvMove));
        const next = tree.addMove(path, pvMove);
        if (!next) break;
        if (isNew) {
          compKeys.add(pathKey(next));
          injected = true;
          grafted = true;
        }
        path = next;
      }
      // The verdict rides the last move of the line, book-style.
      if (grafted) {
        compAssessmentByKey.set(
          pathKey(path),
          (presentation.advantageSymbol ?? advantageSymbol)(before.cp, before.mate),
        );
      }
    }
    if (injected) moveTree.rebuild();
  }

  // A judged chance move ("?! c6-b8 was best." on a reveal) gets its top-ranked
  // alternative as a ONE-move branch, so the move the advice names can be clicked
  // like a quiet move's refutation. Never a line: past a reveal nothing is
  // knowable (see MarkBetter), so the branch stops at the move itself.
  function injectCandidateMoves(marks: ReadonlyMap<number, AnalysisMark>): void {
    const decodeUci = presentation.engine?.moveFromEngineUci;
    const nodes = mainlineNodes();
    let injected = false;
    for (const [ply, mark] of marks) {
      if (mark.better?.kind !== 'candidates') continue;
      const top = mark.better.moves[0]?.uci;
      const parent = nodes[ply - 1];
      if (!top || !parent) continue;
      const pvMove = decodeUci ? decodeUci(top, parent.truth) : adapter.fromUci(top, parent.truth);
      if (!pvMove || adapter.moveKey(pvMove) === nodes[ply]?.id) continue;
      if (parent.children.some((child) => child.id === adapter.moveKey(pvMove))) continue;
      const next = tree.addMove(tree.pathTo(parent), pvMove);
      if (!next) continue;
      compKeys.add(pathKey(next));
      injected = true;
    }
    if (injected) moveTree.rebuild();
  }

  // Promoting a computer line is an explicit adoption: clear the comp flags on the
  // connected line (ancestors and descendants) so a saved study keeps it.
  function adoptCompLine(path: TreePath): void {
    const key = pathKey(path);
    for (const k of [...compKeys]) {
      if (k === key || key.startsWith(`${k}/`) || k.startsWith(`${key}/`)) compKeys.delete(k);
    }
  }

  // ── Control bar (below the move box): nav + a menu overlay. ──
  // Every item here DOES something. Four permanently-muted placeholders (Board
  // editor, Learn from your mistakes, Continue from here, Settings) were cut
  // 2026-07-23 because each needed a surface or an API that did not exist, and a
  // menu that is mostly greyed out reads as a broken product, not a roadmap.
  // Board editor came back 2026-08-27 WITH its route (/editor/<variant>, via
  // `boardEditorHref`), alongside "Analyse from here" (`analyseFromHere`, the
  // position-input vertical: a postgame node continues on /analysis with its
  // exact deal). Learn-from-mistakes came back 2026-09-01 as the bar between
  // the two players in the accuracy summary (where lichess puts it), not as a
  // menu item: it needs the analysis, and the summary only exists once the
  // analysis does. Continue-from-here (create a live game from a FEN) and
  // Settings are still absent. Re-add an item WITH its implementation, not
  // ahead of it.
  // Ranked alternatives are opt-in (see alternatives-pref): the glyph and the
  // advice line already name the best move, so the win% table is a second layer
  // the reader asks for rather than one they scroll past.
  let showAlternatives = alternativesEnabled();
  const menuItems: ReviewMenuItem[] = presentation.fixedOrientation
    ? []
    : [{ label: t('review.flipBoard'), icon: REVIEW_MENU_ICONS.flip, onClick: () => flipBoard() }];
  if (config.saveDefaultOrientation && !presentation.fixedOrientation) {
    menuItems.push({
      label: t('review.setDefaultView'),
      icon: REVIEW_MENU_ICONS.pinView,
      onClick: () => {
        void config.saveDefaultOrientation?.(flipped);
      },
    });
  }
  // The phone More sheet's groups (#1312) by slice: study and clear are This
  // analysis, the position hand-offs are Position, the rest Display.
  const analysisItemsFrom = menuItems.length;
  if (config.studyExport) {
    menuItems.push({
      label: t('review.addToStudy'),
      icon: REVIEW_MENU_ICONS.study,
      onClick: addToStudy,
    });
  }
  if (config.allowClearMoves) {
    menuItems.push({
      label: t('review.clearMoves'),
      icon: REVIEW_MENU_ICONS.clear,
      onClick: () => clearMoves(),
    });
  }
  const positionItemsFrom = menuItems.length;
  // Position hand-offs: each is a plain navigation with the CURRENT node's
  // position in the URL, so the target page has everything it needs on load.
  const analyseFromHere = config.analyseFromHere;
  if (analyseFromHere) {
    menuItems.push({
      label: t('review.analyseFromHere'),
      icon: REVIEW_MENU_ICONS.analyse,
      onClick: () => window.location.assign(analyseFromHere(currentNode().truth)),
    });
  }
  const boardEditorHref = config.boardEditorHref;
  let editorItem: ReviewMenuItem | null = null;
  if (boardEditorHref) {
    editorItem = {
      label: t('review.boardEditor'),
      icon: REVIEW_MENU_ICONS.editor,
      onClick: () => window.location.assign(boardEditorHref(currentNode().truth)),
    };
    menuItems.push(editorItem);
  }
  const practiceFromHere = config.practiceFromHere;
  if (practiceFromHere) {
    menuItems.push({
      label: t('review.practiceFromHere'),
      icon: REVIEW_MENU_ICONS.practice,
      dataset: { reviewPractice: '' },
      onClick: () => {
        const href = practiceFromHere(currentNode().truth);
        if (href) window.location.assign(href);
      },
    });
  }
  const newDeal = config.newDeal;
  if (newDeal) {
    menuItems.push({
      label: t('review.newDeal'),
      icon: REVIEW_MENU_ICONS.newDeal,
      onClick: () => newDeal(),
    });
  }
  const toolsGroups = new Map<ReviewMenuItem, ToolsGroup>([
    ...menuItems
      .slice(analysisItemsFrom, positionItemsFrom)
      .map((item) => [item, 'analysis'] as const),
    ...menuItems.slice(positionItemsFrom).map((item) => [item, 'position'] as const),
  ]);
  // Spoiler control for a masked board. The default stays masked: the review's job
  // is to show the game as it was played, and what the loser could not see is the
  // whole subject. Revealing is a deliberate second look, so it lives a click deep
  // in the menu rather than on the bar.
  if (config.revealHidden) {
    let hiddenRevealed = false;
    menuItems.push({
      label: () => (hiddenRevealed ? t('review.hideIdentities') : t('review.revealIdentities')),
      icon: REVIEW_MENU_ICONS.reveal,
      onClick: () => {
        hiddenRevealed = !hiddenRevealed;
        config.revealHidden?.setRevealed(hiddenRevealed);
        render();
      },
    });
  }
  // Best-move arrows live in the board menu, as on lichess (#1285), not the
  // engine's settings: one row wherever the engine can draw them (the `a` key
  // does the same).
  if (enginePanel && engineOverlaysSupported) {
    const panel = enginePanel;
    menuItems.push({
      label: () => (showEngineArrows ? t('review.hideEngineArrows') : t('review.showEngineArrows')),
      icon: REVIEW_MENU_ICONS.arrows,
      dataset: { reviewMenu: 'engine-arrows' },
      onClick: () => panel.setShowArrows(!showEngineArrows),
    });
  }
  // Only offered where there is something to show — a variant whose analysis
  // carries no candidate sets never gets a dead menu row.
  if (config.decisions) {
    menuItems.push({
      label: () => (showAlternatives ? t('review.hideAlternatives') : t('review.showAlternatives')),
      icon: REVIEW_MENU_ICONS.analyse,
      onClick: () => {
        showAlternatives = !showAlternatives;
        setAlternativesEnabled(showAlternatives);
        refreshMoveTreeAnnotations();
      },
    });
  }
  // Phone game review (#655, #619): the game card, the analysis summary and the
  // underboard's Move times and Share & export move to a Game info sheet, and
  // the chat to a Chat sheet, each opened from its own ☰ row, so the page is
  // the board, the analysis strip, the bar and a move strip. Those blocks are
  // built further down; a sheet reads them only when it opens, and skips any
  // that never reached the page.
  const phoneReview = Boolean(
    (config.phoneInfoSheet ?? (config.reviewSurface ?? 'game') === 'game') &&
      config.metaCard &&
      !config.embedded,
  );
  // The Game info sheet shows only these underboard tabs; the chart is on the
  // page and the rest stay with the wide layout (review-info-sheet.css).
  const SHEET_TABS = ['times', 'share'];
  let tabBeforeSheet: HTMLElement | null = null;
  const gameSheet = phoneReview
    ? createReviewInfoSheet({
        signal: mountAbort.signal,
        kind: 'game',
        label: t('underboard.gameInfo'),
        icon: REVIEW_MENU_ICONS.info,
        blocks: () => [
          config.metaCard,
          config.actions,
          analysisSummaryEl,
          underboardEl,
          explorerBelowRail ? config.explorer?.el : undefined,
        ],
        // Open on a tab the sheet shows, and hand the wide layout its tab back.
        onOpen: () => {
          const active = underboardEl.querySelector<HTMLElement>('.review-underboard-tab--active');
          if (active && SHEET_TABS.includes(active.dataset.tab ?? '')) return;
          tabBeforeSheet = active;
          underboardEl
            .querySelector<HTMLElement>(SHEET_TABS.map((id) => `[data-tab="${id}"]`).join(','))
            ?.click();
        },
        onClose: () => {
          tabBeforeSheet?.click();
          tabBeforeSheet = null;
        },
      })
    : null;
  // `details` (the chat, behind any truncation notice) is built further down
  // from config.details; the sheet lends it on open.
  const chatSheet =
    phoneReview && config.details
      ? createReviewInfoSheet({
          signal: mountAbort.signal,
          kind: 'chat',
          label: t('chat.title'),
          blocks: () => [details],
          onOpen: () => chatUnread?.clear(),
        })
      : null;
  // Phone game review (#619): an Engine analysis toggle row in ☰ and the
  // engine bar above the board (review-engine-toggle.ts), on variants whose
  // engine runs in this browser.
  if (phoneReview && enginePanel?.supported) {
    reviewEngine = createReviewEngineToggle({ signal: mountAbort.signal, engine: enginePanel });
    reviewEngine.setOn(engineOn);
    menuItems.push(reviewEngine.menuItem);
  }
  if (gameSheet) menuItems.push(gameSheet.menuItem);
  if (chatSheet) menuItems.push(chatSheet.menuItem);
  // The gear in the ☰ header opens these (#1290). Each is a setting the page
  // already honours (the arrows and alternatives rows above, the site's
  // coordinates preference), so the dialog only gathers them; a section this
  // surface cannot honour is empty and left out.
  const settings: ReviewSettingsSection[] = [
    {
      title: t('review.settingsEngine'),
      settings:
        enginePanel && engineOverlaysSupported
          ? [
              {
                id: 'engine-arrows',
                label: t('review.settingBestMoveArrows'),
                checked: () => showEngineArrows,
                onChange: (on) => enginePanel.setShowArrows(on),
              },
            ]
          : [],
    },
    {
      title: t('review.settingsMoveList'),
      settings: config.decisions
        ? [
            {
              id: 'alternatives',
              label: t('review.settingAlternatives'),
              checked: () => showAlternatives,
              onChange: (on) => {
                showAlternatives = on;
                setAlternativesEnabled(on);
                refreshMoveTreeAnnotations();
              },
            },
          ]
        : [],
    },
    {
      title: t('review.settingsBoard'),
      settings: [
        {
          id: 'coordinates',
          label: t('prefs.coordinates'),
          checked: () => boardCoordinatesEnabled(),
          onChange: (on) => setBoardCoordinatesPreference(on),
        },
      ],
    },
  ];
  // Replay mode (lichess autoplay): Fast and Slow always, Real time on a game
  // with a real clock (timed and not correspondence: reviewMoveClocks returns
  // no series otherwise), By eval loss once the whole-game analysis exists.
  // Lichess shows the block only past four plies.
  const realtimeOffered = Boolean(config.moveTimes?.length && config.moveClocks);
  const replaySpeeds = (): ReplaySpeed[] =>
    mainlineNodes().length <= 4
      ? []
      : REPLAY_SPEEDS.filter((speed) =>
          speed === 'realtime'
            ? realtimeOffered
            : speed === 'eval-loss'
              ? gameAnalysis !== null
              : true,
        );
  let closeReviewMenu = (): void => {};
  const autoplay = createReviewAutoplay({
    signal: mountAbort.signal,
    step: () => {
      if (retro?.preventGoingToNextMove()) return false;
      const next = tree.stepForward(currentPath);
      if (pathKey(next) === pathKey(currentPath)) return false;
      go(next);
      return true;
    },
    restart: () => go(ROOT_PATH),
    delayFor: (speed) => {
      const node = currentNode();
      const mainline = mainlineNodes();
      return replayDelayMs(speed, {
        onMainline: mainline[node.ply] === node,
        ply: node.ply,
        mainlinePlies: mainline.length - 1,
        ...(config.moveTimes ? { moveTimes: config.moveTimes } : {}),
        evalAt: (ply) => gameAnalysis?.evals.find((entry) => entry.ply === ply),
      });
    },
    onChange: () => replayMode.sync(),
  });
  replayAutoplay = autoplay;
  const replayMode = createReplayModeSection({
    autoplay,
    speeds: replaySpeeds,
    onPick: () => closeReviewMenu(),
  });
  const controls = createReviewControls({
    signal: mountAbort.signal,
    menuContent: replayMode.el,
    onMenuToggle: (open) => {
      if (!open) return;
      replayMode.sync();
      if (practiceFromHere) {
        const hide = practiceFromHere(currentNode().truth) === null;
        for (const row of document.querySelectorAll<HTMLElement>('[data-review-practice]')) {
          row.hidden = hide;
        }
      }
    },
    // The book tool appears only when a corpus is behind it (see review-controls).
    ...(config.explorer
      ? {
          onToggleExplorer: (open: boolean) => config.explorer?.setActive(open),
          ...(config.explorer.label ? { explorerLabel: config.explorer.label } : {}),
        }
      : {}),
    onFirst: () => go(ROOT_PATH),
    onPrevious: () => go(tree.stepBack(currentPath)),
    onNext: () => {
      if (retro?.preventGoingToNextMove()) return;
      go(tree.stepForward(currentPath));
    },
    onLast: () => go(lineEnd(currentPath)),
    menuItems,
    settings,
  });
  closeReviewMenu = controls.closeMenu;
  // A chat line from someone else, with the Chat sheet closed, marks ☰ and
  // the Chat row until the sheet opens (review-info-sheet.ts).
  const chatUnread =
    chatSheet && config.details
      ? attachChatUnread({
          signal: mountAbort.signal,
          chat: config.details,
          bar: controls.el,
          isOpen: () => chatSheet.isOpen(),
        })
      : null;

  // Computer-injected refutation lines stay out of the persisted blob unless the
  // user adopted them via promote (adoptCompLine clears their flags). Shared by
  // the returned handle (study autosave) and the menu's Study action.
  function serializeCurrentTree(): SerializedTree {
    return serializeTree(tree, adapter, {
      skip: (node) => compKeys.has(pathKey(tree.pathTo(node))),
      rootFen: config.root?.fen,
      replay: config.initialTree?.replay,
      initialRevealed: config.initialTree?.initialRevealed,
    });
  }

  // Drop every move, keeping a FEN-seeded root position. Deleting the root's
  // children one at a time (rather than rebuilding the controller) preserves the
  // root truth and the mounted board.
  function clearMoves(): void {
    if (tree.root.children.length === 0) return;
    while (tree.root.children[0]) tree.deleteAt(tree.pathTo(tree.root.children[0]));
    compKeys.clear();
    compAssessmentByKey.clear();
    moveTree.rebuild();
    go(ROOT_PATH);
    notifyChange();
  }

  // "Add to study": a new private study, or the next chapter of one the reader
  // has. Naming and visibility live on the study page.
  function addToStudy(): void {
    const target = config.studyExport;
    if (!target) return;
    openAddToStudyDialog({
      variant: target.variant,
      save: (studyId) => {
        if (target.fromGame) {
          const request = { gameId: target.fromGame.gameId, name: target.name };
          return studyId ? addGameToStudy(studyId, request) : createStudyFromGame(request);
        }
        const request = {
          variant: target.variant,
          name: target.name,
          tree: serializeCurrentTree(),
          ...(target.tags ? { tags: target.tags } : {}),
        };
        return studyId ? addTreeToStudy(studyId, request) : createStudyFromTree(request);
      },
      open: ({ id, chapterId }) => {
        window.location.href = localizedHref(`/study/${id}${chapterId ? `/${chapterId}` : ''}`);
      },
    });
  }

  // ── Whole-game analysis (mainline) → underboard chart + summary + glyphs ──
  const underboardBody = document.createElement('div');
  underboardBody.className = 'review-underboard-panel__body';
  const analysisContentHost = config.analysisExtra ? document.createElement('div') : underboardBody;
  if (config.analysisExtra) underboardBody.append(config.analysisExtra, analysisContentHost);
  // Phone game review (#619): the request control or the chart lives in a
  // strip under the board at 600px and under, in this tab body above it.
  // Without the strip, the tab body is the only home, as before.
  let phoneAnalysis: PhoneAnalysisSlot | null = null;
  if (phoneReview && config.analysis) {
    phoneAnalysis = createPhoneAnalysisSlot({
      signal: mountAbort.signal,
      wideHost: analysisContentHost,
      onScrub: (fraction) => {
        const nodes = mainlineNodes();
        const target = nodes[Math.round(fraction * Math.max(1, nodes.length - 1))];
        if (target && target !== currentNode()) go(tree.pathTo(target));
      },
      onLayout: () => scaffold.refit(),
    });
  }
  const setAnalysisContent = (content: PhoneAnalysisContent): void => {
    if (phoneAnalysis) phoneAnalysis.setContent(content);
    else analysisContentHost.replaceChildren(...(content ? [content.el] : []));
  };
  // Live-FEN share input, refreshed on every navigation (see render()).
  const shareFenInput = document.createElement('input');
  const shareMovesInput = document.createElement('textarea');
  // The Share link follows the position when the URL does (urlPly).
  const shareUrlInput = document.createElement('input');
  // FEN + moves-import block below the underboard tools (analysis board only);
  // its FEN mirrors the current node, its moves box prefills with the current
  // line but never clobbers in-progress typing (see render()).
  const importPanel = config.importPanel
    ? createImportPanel(config.importPanel, {
        editorLink: config.boardEditorHref !== undefined,
        dealtCopy: config.importPanel.dealtFen !== undefined,
        shuffle: config.importPanel.shuffleDeal?.onShuffle,
        shuffleHint: config.importPanel.shuffleDeal?.hint,
      })
    : null;
  // Authored comment for the current node. A study prints its notes in the move
  // list on wide screens, so this slot is used only on the phone strip; other
  // reviews keep their underboard panel. Move cells there carry a marker.
  const studyNote =
    config.reviewSurface === 'study' ? createStudyMoveNote(root, mountAbort.signal) : null;
  const commentPanelEl = studyNote?.el ?? document.createElement('section');
  if (!studyNote) commentPanelEl.className = 'review-comment-panel';
  commentPanelEl.hidden = true;
  commentPanelEl.setAttribute('aria-live', 'polite');
  const analysisSummaryEl = document.createElement('div');
  analysisSummaryEl.className = 'review-analysis-summary-slot';
  // Chance-variant (jieqi) caption slot under the accuracy summary: a "Grading reveals…" placeholder
  // until the decomposition loads, then a one-line luck caption. Kept as a persistent child so
  // applyAnalysis/applyDecisions can re-attach it without re-creating the node.
  const decisionSummaryEl = document.createElement('div');
  decisionSummaryEl.className = 'review-decision-summary';
  // Judged-move advice ("Blunder. h3-e3 was best.") renders INLINE in the move
  // list (move-tree comment rows), lichess-style — there is no separate advice
  // line under the list on the tree surface.
  const formatBestForAdvice = presentation.formatBestMove ?? defaultFormatBestMove;
  let chart: AdvantageChart | null = null;

  function updateCommentPanel(): void {
    // A study's root comment is the chapter introduction, often several hundred
    // characters; it renders in the About tab, so this slot only ever holds a
    // note about one move (the longest measured on the site is ~106 characters).
    const authoredComment =
      config.reviewSurface === 'study' && currentPath.length === 0
        ? ''
        : (studyMoveNote(currentNode())?.text ?? '');
    if (studyNote) {
      const hasNotes = (node: typeof tree.root): boolean =>
        Boolean(node.parent && displayComment(node.annotations?.comments?.[0])?.trim()) ||
        node.children.some(hasNotes);
      const wasHidden = commentPanelEl.hidden;
      // Wide screens read the note under its move in the list: no slot at all.
      if (studyNotesInline()) studyNote.update('', false);
      else studyNote.update(authoredComment, hasNotes(tree.root));
      if (wasHidden !== commentPanelEl.hidden) scaffold.refit();
    } else {
      commentPanelEl.textContent = authoredComment;
      commentPanelEl.hidden = !authoredComment;
    }
  }

  // ── Accuracy summary (rail) ──
  // One renderer for every path that shows the summary (base analysis, the jieqi
  // decision merge, its unavailable fallback, retro open/close), so the live
  // judgment rows and the Learn button are wired exactly once.
  type SummaryView = { analysis: GameAnalysis; hideAcpl?: boolean; trailing?: HTMLElement };
  let summaryView: SummaryView | null = null;
  function renderSummary(view?: SummaryView): void {
    if (view) summaryView = view;
    if (!summaryView) return;
    const summary = createAnalysisSummary(summaryView.analysis, config.players, {
      hideAcpl: presentation.hideAcpl || summaryView.hideAcpl,
      seatColors: config.seatColors,
      phases: gamePhases,
      onJudgment: { hover: markJudgment, jump: jumpToJudgment },
      ...(retroSupported
        ? {
            onLearn: toggleRetro,
            learnActive: retro !== null,
            ...(retroAnySide ? { learnLabel: retroSideLabel(retro?.side ?? retroNextSide) } : {}),
          }
        : {}),
    });
    analysisSummaryEl.replaceChildren(
      ...[summary, summaryView.trailing].filter((el): el is HTMLElement => !!el),
    );
  }
  /** Mainline plies of one side carrying one judgment, in game order. */
  function judgedPlies(side: 'red' | 'black', judgment: SummaryJudgment): number[] {
    return (summaryView?.analysis.moves ?? [])
      .filter((move) => move.mover === side && move.judgment === judgment)
      .map((move) => move.ply)
      .sort((a, b) => a - b);
  }
  // Hover a count → those plies light up on the chart (lichess christmasTree).
  function markJudgment(side: 'red' | 'black', judgment: SummaryJudgment | null): void {
    const marks: AdvantageChartMark[] = judgment
      ? judgedPlies(side, judgment).map((ply) => ({ ply, tone: judgment }))
      : [];
    chart?.setMarks(marks);
  }
  // Click a count → the next such ply after the current one, wrapping, so
  // repeated clicks cycle through them (lichess jumpToGlyphSymbol).
  function jumpToJudgment(side: 'red' | 'black', judgment: SummaryJudgment): void {
    const plies = judgedPlies(side, judgment);
    if (plies.length === 0) return;
    const from = currentNode().ply;
    const ply = plies.find((candidate) => candidate > from) ?? plies[0]!;
    const target = mainlineNodes()[ply];
    if (target) go(tree.pathTo(target));
  }

  // ── Learn from your mistakes (retro mode) ──
  // The variant opts in with a move→squares mapping, and the flow needs a local
  // engine to grade a free try. Only a game's player retries their own seat;
  // an analysis line belongs to its reader, and a study does not offer retro.
  const analysisSurface = config.reviewSurface === 'analysis';
  // A game review open to every reader offers either side (retroBothSides).
  const retroAnySide = !analysisSurface && config.retroBothSides === true;
  const retroSupported = Boolean(
    presentation.retro &&
      presentation.engine &&
      config.reviewSurface !== 'study' &&
      (analysisSurface || retroAnySide || config.retroSide != null),
  );
  /** The side the Learn button opens: the viewer's own seat, else Red, until
   *  the reader picks the other side from the done card. */
  let retroNextSide: RetroSide = config.retroSide ?? 'red';
  let retroEngine: CevalHandle | null = null;
  let retroReads: Promise<unknown> = Promise.resolve();
  /** The colour a side is called in the prompts. */
  function retroInk(side: RetroSide): ReviewInk {
    return reviewColorForSeat(side, presentation.retro?.sideInks ?? config.seatColors);
  }
  /** "Review Red's mistakes": the Learn button names its side when either may be chosen. */
  function retroSideLabel(side: RetroSide): string {
    return retroReviewLabel(retroInk(side));
  }
  /** "12. h3-e3" / "12… h8-e8": the move-tree's own numbering, reused by the
   *  chart readout and the retro prompts so one move reads the same everywhere. */
  function plyMoveLabel(node: Node): string {
    const ply = shownPly(node);
    const number = ply % 2 === 1 ? `${(ply + 1) / 2}.` : `${ply / 2}…`;
    return `${number} ${node.label}`;
  }
  /** On the analysis board the reader practises whichever side they face. */
  function bottomSide(): RetroSide {
    return orientation() === presentation.perspective(false) ? 'red' : 'black';
  }
  function openRetro(side: RetroSide): void {
    if (
      !retroSupported ||
      !gameAnalysis ||
      (!analysisSurface && !retroAnySide && side !== config.retroSide)
    ) {
      return;
    }
    const analysis = gameAnalysis;
    const retroWinner = presentation.retro?.winner;
    const truthView = (node: Node): View | undefined =>
      adapter.project(node.truth).find((v) => v.key === truthKey)?.view;
    closeRetroEngine();
    retroNextSide = side;
    retro = null;
    retroPanel?.el.remove();
    retroPanel = null;
    const host: RetroHost<Node> = {
      analysis,
      mainline: mainlineNodes,
      pathTo: (node) => tree.pathTo(node),
      currentPath: () => currentPath,
      currentNode,
      go,
      deleteAt: (path) => {
        tree.deleteAt(path);
        moveTree.rebuild();
        moveTree.setCurrent(currentPath);
        notifyChange();
      },
      isCompNode: (node) => compKeys.has(pathKey(tree.pathTo(node))),
      // The seat policy already knows a finished position: nobody is to move.
      isTerminal: (node) => {
        const view = truthView(node);
        return view ? presentation.seatFor(view) === null : false;
      },
      ...(retroWinner
        ? {
            finishedWinPercent: (node: Node, mover: RetroSide) => {
              const view = truthView(node);
              const winner = view ? retroWinner(view) : undefined;
              if (winner === undefined) return 0;
              if (winner === null) return 50;
              const slot: RetroSide = winner === presentation.perspective(false) ? 'red' : 'black';
              return slot === mover ? 100 : 0;
            },
          }
        : {}),
      grading: presentation.retro?.grading,
      engine: enginePanel
        ? {
            supported: enginePanel.supported,
            ensureOn: () => enginePanel.setOn(true),
            readLine: async (node: Node) => {
              const input = engineInputFor(node);
              return input ? ((await enginePanel.readLine?.(input)) ?? null) : null;
            },
            readToDepth: retroReadToDepth,
          }
        : null,
      redraw: syncRetro,
    };
    const controller = createRetro<Move, Truth>(host, side);
    retro = controller;
    retroPanel = createRetroPanel(controller, {
      labelFor: plyMoveLabel,
      discInk: reviewColorForSeat(side, config.seatColors),
      sideInk: retroInk(side),
      otherInk: retroInk(side === 'red' ? 'black' : 'red'),
      onClose: closeRetro,
      onFlip:
        analysisSurface || retroAnySide
          ? () => {
              // Look at the game from the other side, then start on its mistakes.
              const other: RetroSide = side === 'red' ? 'black' : 'red';
              if (analysisSurface || bottomSide() !== other) flipBoard();
              openRetro(other);
            }
          : undefined,
    });
    // The box rises over the bottom of the move list, on the board's bottom
    // line (lichess puts its retro box at the foot of the tools column).
    scaffold.railFooter.append(retroPanel.el);
    renderSummary();
    syncRetro();
  }
  /** The retro box's own engine (RetroGrading.ownReadDepth), apart from the
   *  panel's so neither cuts the other's search short. One worker, so reads
   *  queue. */
  function retroReadToDepth(node: Node, depth: number): Promise<CevalLine | null> {
    const input = engineInputFor(node);
    const variant = presentation.engine?.panelVariant;
    if (!input || !variant) return Promise.resolve(null);
    retroEngine ??= createCeval(variant);
    const engine = retroEngine;
    const read = retroReads.then(async () => {
      const { lines } = await engine.evaluate({
        ...input,
        movesUci: [...input.movesUci],
        effort: 'standard',
        maxDepth: depth,
        searchMs: RETRO_READ_MAX_MS,
      });
      return lines[0] ?? null;
    });
    retroReads = read.catch(() => null);
    return read;
  }
  function closeRetroEngine(): void {
    retroEngine?.dispose();
    retroEngine = null;
    retroReads = Promise.resolve();
  }
  function closeRetro(): void {
    closeRetroEngine();
    retro = null;
    retroPanel?.el.remove();
    retroPanel = null;
    enginePanel?.el.classList.remove('engine-panel--retro-hidden');
    renderSummary();
    refreshMoveTreeAnnotations(); // hidden refutation lines come back
    moveTree.setCurrent(currentPath);
  }
  function toggleRetro(): void {
    if (retro) closeRetro();
    else {
      // A board that never turns has no "side they face": the last one picked.
      const side =
        analysisSurface && !presentation.fixedOrientation
          ? bottomSide()
          : analysisSurface || retroAnySide
            ? retroNextSide
            : config.retroSide;
      if (side == null) return;
      // On a phone the button sits in the Game info sheet, which covers the
      // board the exercise is about to use.
      gameSheet?.close();
      openRetro(side);
    }
  }
  /** The panel, the engine readout and the move-list hiding all read retro
   *  state; refresh them together after any retro transition. */
  function syncRetro(): void {
    syncRetroChrome();
    refreshMoveTreeAnnotations();
    moveTree.setCurrent(currentPath);
  }
  function syncRetroChrome(): void {
    retroPanel?.update();
    enginePanel?.el.classList.toggle(
      'engine-panel--retro-hidden',
      retro?.hideEngineOutput() ?? false,
    );
    paintOverlays();
  }

  // ── Study annotation controls (glyph picker + comment editor) ──
  // Only editable studies show them; the read-only postgame/analysis surfaces omit
  // the panel entirely (board shape-drawing still works either way).
  const annotationEditor = config.annotationEditing
    ? createAnnotationEditor({
        onGlyph: (code) => {
          tree.annotateAt(currentPath, { glyphs: code === null ? [] : [code] });
          refreshMoveTreeAnnotations();
          render();
          notifyChange();
        },
        onComment: (text) => {
          // Per-keystroke write; deliberately no render() — a full render resets
          // the editor textarea and drops the caret. The move-tree refresh alone
          // is safe (it never touches the editor) and keeps the inline comment
          // row live while typing.
          tree.annotateAt(currentPath, { comments: text.trim() ? [{ text }] : [] });
          refreshMoveTreeAnnotations();
          moveTree.setCurrent(currentPath); // the rebuild dropped the highlight
          updateCommentPanel();
          notifyChange();
        },
        onClearShapes: () => {
          tree.annotateAt(currentPath, { shapes: [] });
          paintOverlays();
          annotationEditor?.setAnnotations(currentNode().annotations);
          notifyChange();
        },
        gamebook: config.gamebookEditing,
        lessonControls: config.annotationLessonControls,
        practiceControls: config.annotationPracticeControls,
        onGamebook: (patch) => {
          tree.annotateAt(currentPath, {
            gamebook: {
              hint: patch.hint?.trim() || undefined,
              deviation: patch.deviation?.trim() || undefined,
              // The editor writes the base text only; translations ride along.
              ...(currentNode().annotations?.gamebook?.i18n
                ? { i18n: currentNode().annotations?.gamebook?.i18n }
                : {}),
            },
          });
          notifyChange();
        },
      })
    : null;
  // Move times scrubs like the advantage chart: same move labels, same jump.
  const moveTimesChart =
    config.moveTimes && config.moveTimes.length > 0
      ? createMoveTimesChart(config.moveTimes, {
          firstMover: config.firstMover,
          seatColors: config.seatColors,
          // The advantage chart's phase split, from the same variant heuristic
          // (it reads only the positions, so it needs no analysis).
          ...(presentation.gamePhases
            ? { phases: presentation.gamePhases(mainlineNodes().map((node) => node.truth)) }
            : {}),
          ...(config.moveClocks ? { clocks: config.moveClocks } : {}),
          moveLabel: (ply) => {
            const node = mainlineNodes()[ply];
            return node?.parent ? plyMoveLabel(node) : null;
          },
          onJump: (ply) => {
            const target = mainlineNodes()[ply];
            if (target) go(tree.pathTo(target));
          },
        })
      : null;
  // Readers look for the study action beside the other ways to take the game away, not only in the menu.
  const shareExtra = config.studyExport
    ? [
        actionRow(t('review.menuStudy'), t('review.addToStudy'), addToStudy),
        ...(config.shareExtra ?? []),
      ]
    : config.shareExtra;
  // The panel reports the tab it opens on too; only later switches are the
  // reader's choice.
  let underboardMounted = false;
  const underboardEl = underboardPanel(underboardBody, {
    hasAnalysis: Boolean(config.analysis || config.analysisExtra),
    about: config.aboutTab,
    tools: annotationEditor?.tabs,
    provenance: config.provenance,
    ...(config.initialUnderboardTab ? { initialTabId: config.initialUnderboardTab } : {}),
    ...(config.preferredUnderboardTab ? { preferredTabId: config.preferredUnderboardTab } : {}),
    onTabChange: (id) => {
      if (underboardMounted) config.onUnderboardTabChosen?.(id);
    },
    ...(moveTimesChart ? { moveTimesChart } : {}),
    seatColors: config.seatColors,
    players: config.showCrosstable ? (config.players ?? {}) : undefined,
    ...(config.crosstable ? { crosstable: config.crosstable } : {}),
    // No engine = no FEN for this variant (the fog reviews): drop the row.
    ...(presentation.engine ? { shareFenInput } : {}),
    shareMovesInput,
    gameUrl: typeof window !== 'undefined' ? window.location.href : '',
    ...(config.urlPly ? { shareUrlInput } : {}),
    shareExtra,
  });
  underboardMounted = true;

  // The tree truncates an illegal seed to the legal prefix; surface a notice.
  // This used to be `config.details ?? notice`, which meant any variant supplying
  // its own left-rail panel could never show it — dark-chess always does, so a
  // truncated fog game rendered as a SHORT GAME with no explanation, which reads
  // as corruption rather than as a bad import. A truncation is a data problem the
  // reader has to see, so it now wins and the variant's panel follows it. The
  // wrapper is display:contents so the rail lays out exactly as before.
  const truncated = !config.initialTree && mainlineLen < config.moves.length;
  const details = ((): HTMLElement | undefined => {
    if (!truncated) return config.details;
    const notice = truncationNotice(mainlineLen);
    if (!config.details) return notice;
    const stack = document.createElement('div');
    stack.style.display = 'contents';
    stack.append(notice, config.details);
    return stack;
  })();

  // Material rows (variant opt-in): create the hosts before the scaffold so
  // they land in the rail's mat-top/mat-bot slots; render() drives the updater.
  let materialUpdate: ((truth: Truth, rootTruth: Truth, flipped: boolean) => void) | null = null;
  let materialTop: HTMLElement | undefined;
  let materialBottom: HTMLElement | undefined;
  if (presentation.material) {
    materialTop = document.createElement('div');
    materialBottom = document.createElement('div');
    materialUpdate = presentation.material({ top: materialTop, bottom: materialBottom });
  }

  const explorerBelowRail = config.explorer?.placement === 'below-rail';
  const scaffold = createReviewScaffold(root, {
    signal: mountAbort.signal,
    reuseShell: config.reuseShell,
    embedded: config.embedded,
    reviewSurface: config.reviewSurface ?? 'game',
    ariaLabel: config.ariaLabel,
    pageClassName: config.pageClassName,
    eyebrow: config.eyebrow ?? 'Analysis',
    title: config.title,
    summary: config.summary,
    actions: config.actions,
    details,
    metaCard: config.metaCard,
    boards: boardSlots.map((slot) => ({
      key: slot.key,
      el: slot.wrap,
      tier: slot.primary ? ('primary' as const) : ('secondary' as const),
    })),
    boardAspect: resolveBoardAspect(presentation.boardAspect),
    boardCols: presentation.boardCols,
    boardMaxPx: presentation.boardMaxPx,
    boardNote: hiddenPoolEl ?? undefined,
    underboard: composeUnderboard(
      studyNote ? undefined : commentPanelEl,
      // A played game always has Share & export (and usually Move times), so the
      // panel shows for those too; the analysis board keeps its own gate.
      config.analysis ||
        config.analysisExtra ||
        config.provenance ||
        config.showCrosstable ||
        config.aboutTab ||
        config.moveTimes ||
        config.shareExtra
        ? underboardEl
        : undefined,
      importPanel?.el,
      config.underboardNote,
    ),
    underboardOverflows: true,
    phoneOneScreen: phoneReview || Boolean(config.phoneAnalysisBar) || Boolean(studyNote),
    enginePanel: enginePanel?.el,
    railTop: config.railTop,
    moves: moveTree.el,
    railPanel: explorerBelowRail ? undefined : config.explorer?.el,
    railBelow: explorerBelowRail ? config.explorer?.el : undefined,
    navigation: controls.el,
    dockNavigationMenu: controls.dockMenu,
    navigationNote: studyNote?.el,
    analysisSummary: analysisSummaryEl,
    gauge: evalBar?.el ?? (presentation.reserveGaugeTrack ? gaugeSpacer() : undefined),
    materialTop,
    materialBottom,
    showBoardMaterial: Boolean(presentation.material),
    onPromote: () => render(),
  });

  // Crossing the phone breakpoint moves the study notes between the list and
  // the slot under the strip.
  studyPhoneQuery?.addEventListener(
    'change',
    () => {
      refreshMoveTreeAnnotations();
      moveTree.setCurrent(currentPath);
      updateCommentPanel();
      scaffold.refit();
    },
    { signal: mountAbort.signal },
  );

  if (phoneReview) {
    const sheets = [gameSheet, chatSheet].filter((sheet) => sheet !== null);
    root.append(...sheets.map((sheet) => sheet.sheet));
    root.classList.add('has-review-info-sheet');
    mountAbort.signal.addEventListener(
      'abort',
      () => {
        for (const sheet of sheets) {
          sheet.close();
          sheet.sheet.remove();
        }
        root.classList.remove('has-review-info-sheet');
      },
      { once: true },
    );
    // The analysis strip right under the board's bottom player row, and the
    // engine bar above the board (review-phone-analysis.ts, engine-bar.ts).
    // Both are display: none above 600px. The strip goes before the phone
    // spacer, not after it: the spare height then sits above the bar and the
    // moves, which stay docked at the bottom (#1027), instead of between the
    // board and its chart (#1334).
    const stageEl = scaffold.stage.el;
    if (phoneAnalysis) stageEl.after(phoneAnalysis.el);
    // The engine line sits under the move strip, its row kept while the engine
    // is off, so switching it on moves nothing (#1312; the analysis board's
    // rule, review-info-sheet.css).
    if (reviewEngine) {
      const railMain = root.querySelector('.review-rail-main');
      if (railMain) railMain.append(reviewEngine.bar);
      else stageEl.before(reviewEngine.bar);
    }
  }

  // Phone analysis chrome (#576, #1312): the engine row under the move strip
  // and the labelled bottom bar with its More sheet. CSS shows it below 600px only; the arrow strip and
  // the engine card it stands in for stay in the DOM for wider screens.
  if (config.phoneAnalysisBar && !config.embedded) {
    const flipItem = presentation.fixedOrientation ? undefined : menuItems[0];
    phoneBar = createAnalysisPhoneBar({
      signal: mountAbort.signal,
      engine: enginePanel,
      variantName: config.phoneAnalysisBar.variantName,
      onFlip: presentation.fixedOrientation ? undefined : () => flipBoard(),
      onBack: () => go(tree.stepBack(currentPath)),
      onNext: () => {
        if (retro?.preventGoingToNextMove()) return;
        go(tree.stepForward(currentPath));
      },
      // Flip has its own button on the bar; the sheet carries the rest.
      toolsItems: () => controls.menuItems.filter((item) => item !== flipItem),
      // The phone sheet reaches the editor from the link under its FEN field,
      // so the Board editor row is left out when that link is there.
      toolsGroup: (item) =>
        item === editorItem && importPanel?.editorLink
          ? null
          : (toolsGroups.get(item) ?? 'display'),
      importPanel: config.phoneAnalysisBar.importPanel ?? importPanel?.el ?? null,
      metaCard: config.metaCard ?? null,
    });
    const stageEl = scaffold.stage.el;
    // The engine line sits under the move strip, so switching the engine on
    // never moves the board (decided 2026-12-03).
    const railMain = root.querySelector('.review-rail-main');
    if (railMain) railMain.append(phoneBar.engineBar);
    else stageEl.after(phoneBar.engineBar);
    // An empty strip says what to do; CSS shows it only on a phone, only while
    // the rows are empty (#1312).
    const movesHint = document.createElement('p');
    movesHint.className = 'analysis-moves-hint';
    movesHint.textContent = t('analysis.emptyMovesHint');
    moveTree.el.querySelector('.review-move-list__rows')?.after(movesHint);
    if (config.explorer?.el) collapseOnPhone(config.explorer.el, mountAbort.signal);
    root.append(phoneBar.bar, phoneBar.sheet);
    root.classList.add('has-analysis-phone-bar');
    const { bar, sheet } = phoneBar;
    mountAbort.signal.addEventListener(
      'abort',
      () => {
        root.classList.remove('has-analysis-phone-bar');
        bar.remove();
        sheet.remove();
        movesHint.remove();
      },
      { once: true },
    );
  }

  const forkPicker =
    presentation.phoneForkPicker && !config.embedded
      ? createReviewForkPicker((path) => {
          if (retro?.preventGoingToNextMove()) return;
          go(path);
        })
      : null;
  if (forkPicker) {
    // Below the face-down panel, so a fork never pushes the panel off the board.
    (hiddenPoolEl ?? scaffold.stage.el).after(forkPicker.el);
    mountAbort.signal.addEventListener('abort', () => forkPicker.el.remove(), { once: true });
  }

  function go(path: TreePath): void {
    closeVariationPicker();
    const fromPath = currentPath;
    currentPath = path;
    render();
    animateStep(fromPath, path);
    afterNavigate();
  }

  /** Every cursor move (go or a played move) reaches retro mode, which may
   *  change state on it (grade a try, notice the reader browsed away). */
  function afterNavigate(): void {
    replayAutoplay?.onNavigate();
    if (!retro) return;
    retro.onNavigate();
    syncRetroChrome();
  }

  // ── Variation picker (keyboard grammar for branch points) ─────────────────
  // Right-arrow on a node with several continuations opens a chooser over the
  // board: up/down select (mainline preselected), right/enter descend, left or
  // escape cancel. Mouse clicks on moves are untouched — this is arrow-key-only
  // navigation for the tree.
  let variationPicker: { index: number; el: HTMLElement } | null = null;

  function closeVariationPicker(): void {
    if (!variationPicker) return;
    variationPicker.el.remove();
    variationPicker = null;
  }

  function renderVariationPicker(): void {
    if (!variationPicker) return;
    const options = currentNode().children;
    const rows = options.map((child, i) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'review-var-picker__row';
      if (i === variationPicker!.index) row.classList.add('is-selected');
      const label = document.createElement('span');
      label.className = 'review-var-picker__label';
      label.textContent = child.label;
      row.append(label);
      if (i === 0) {
        const tag = document.createElement('span');
        tag.className = 'review-var-picker__tag';
        tag.textContent = 'main line';
        row.append(tag);
      }
      const snippet = studyMoveNote(child)?.text;
      if (snippet) {
        const note = document.createElement('span');
        note.className = 'review-var-picker__snippet';
        note.textContent = snippet.length > 90 ? `${snippet.slice(0, 90)}…` : snippet;
        row.append(note);
      }
      row.addEventListener('click', (event) => {
        event.stopPropagation();
        go(tree.pathTo(child)); // go() closes the picker
      });
      return row;
    });
    const title = document.createElement('div');
    title.className = 'review-var-picker__title';
    title.textContent = 'Choose a line';
    variationPicker.el.replaceChildren(title, ...rows);
  }

  function openVariationPicker(): void {
    if (currentNode().children.length < 2) return;
    const el = document.createElement('div');
    el.className = 'review-var-picker';
    el.setAttribute('role', 'menu');
    boardSlots[0]!.wrap.append(el);
    variationPicker = { index: 0, el };
    renderVariationPicker();
  }

  function stepForwardAction(): void {
    // Solving a retro position: the way forward is a try on the board, not the
    // played mistake (lichess preventGoingToNextMove).
    if (retro?.preventGoingToNextMove()) return;
    if (variationPicker) {
      const child = currentNode().children[variationPicker.index];
      if (child) go(tree.pathTo(child)); // go() closes the picker
      return;
    }
    const node = currentNode();
    if (node.children.length > 1) {
      openVariationPicker();
      return;
    }
    go(tree.stepForward(currentPath));
  }

  function movePickerSelection(delta: number): boolean {
    if (!variationPicker) return false;
    const count = currentNode().children.length;
    variationPicker.index = Math.min(count - 1, Math.max(0, variationPicker.index + delta));
    renderVariationPicker();
    return true;
  }
  // Adjacent tree steps glide (pieceAnimation pref, no-op at duration 0):
  // stepping INTO a child animates that node's move; stepping back to the
  // parent reverse-animates it. Multi-ply jumps (first/last/tree clicks to a
  // distant node) render discretely. Moves the user plays on the board go
  // through onMove, not go(), so own input never double-animates.
  function animateStep(fromPath: TreePath, toPath: TreePath): void {
    if (toPath.length === fromPath.length + 1 && isPrefix(fromPath, toPath)) {
      const move = tree.nodeAt(toPath)?.move;
      const from = tree.nodeAt(fromPath);
      const before = from
        ? (adapter.project(from.truth).find((v) => v.key === currentPov)?.view ?? null)
        : null;
      if (move) {
        presentation.animateMove(boardEl, move, orientation(), {
          before,
          after: viewForKey(currentPov),
        });
      }
      return;
    }
    if (fromPath.length === toPath.length + 1 && isPrefix(toPath, fromPath)) {
      const from = tree.nodeAt(fromPath);
      const move = from?.move;
      if (move) {
        presentation.animateMove(boardEl, move, orientation(), {
          reverse: true,
          before: viewForKey(currentPov),
          after: adapter.project(from.truth).find((v) => v.key === currentPov)?.view ?? null,
        });
      }
    }
  }
  function flipBoard(): void {
    if (presentation.fixedOrientation) return;
    flipped = !flipped;
    // The names travel with the board: whoever is at the bottom is the side the
    // reader is looking from.
    render();
  }
  function lineEnd(path: TreePath): TreePath {
    let p = path;
    for (;;) {
      const next = tree.stepForward(p);
      if (pathKey(next) === pathKey(p)) return p;
      p = next;
    }
  }
  function mainlineNodes(): Node[] {
    const nodes: Node[] = [tree.root];
    let n = tree.root;
    while (n.children[0]) {
      n = n.children[0];
      nodes.push(n);
    }
    return nodes;
  }

  /** What the browser engine is asked to search at `node`. One builder for the
   *  panel request and the local-eval key, so a stored eval is found again for
   *  exactly the position it scored (#1281). */
  function engineInputFor(node: Node): LocalEvalInput | null {
    const engine = presentation.engine;
    if (!engine) return null;
    const jieqiRule = engine.jieqiRule?.(node.truth);
    if (engine.positionMode === 'fen') {
      const noProgressLimit = engine.noProgressLimit?.(node.truth);
      return {
        movesUci: [],
        initialFen: engine.fen(node.truth),
        ...(noProgressLimit !== undefined ? { noProgressLimit } : {}),
        ...(jieqiRule !== undefined ? { jieqiRule } : {}),
      };
    }
    return {
      movesUci: uciTo(node),
      ...(engineBaseFen !== undefined ? { initialFen: engineBaseFen } : {}),
      ...(jieqiRule !== undefined ? { jieqiRule } : {}),
    };
  }

  function render(): void {
    const node = currentNode();
    // Re-project once per navigation and render the single board from the view
    // the POV toggle currently selects (open = always the truth view; fog =
    // truth or a fogged seat POV). The board keys fog off enabled().
    const projection = adapter.project(node.truth);
    const view = projection.find((v) => v.key === currentPov)?.view ?? null;
    interactive.render(view, orientation());
    // A line preview belongs to the position it was hovered on (#1286).
    hideLinePreview();
    povToggle?.sync();
    evalBar?.setFlipped(flipped);
    materialUpdate?.(node.truth, tree.root.truth, flipped);
    paintSeats(view);
    paintHiddenPool(view);

    // Order matters: setPosition fires onLines(null) synchronously when the
    // engine is on (stale-arrow clear); the explicit paintOverlays below then
    // repaints for the new node (engine/analysis arrows + the node's user shapes),
    // covering the engine-off case where setPosition fires no onLines.
    // `'fen'` engines (Misty and PikaJieQi) take a per-node FEN with no move list;
    // `'moves'` engines (Fairy-Stockfish) replay engine UCI from the start position.
    // Either way the node's ply numbers the engine lines like the move list (#1278).
    const input = enginePanel ? engineInputFor(node) : null;
    if (enginePanel && input) {
      const terminalWinner = presentation.engine?.terminalWinner?.(node.truth) ?? null;
      const searchable =
        !terminalWinner && (presentation.engine?.canEvaluatePosition?.(node.truth) ?? true);
      enginePanel.setPosition(
        [...input.movesUci],
        input.initialFen,
        searchable,
        input.noProgressLimit,
        input.jieqiRule,
        terminalWinner,
        shownPly(node),
      );
    }
    paintOverlays();
    annotationEditor?.setAnnotations(node.annotations);
    updateCommentPanel();
    moveTree.setCurrent(currentPath);
    if (forkPicker) {
      const hadFork = !forkPicker.el.hidden;
      forkPicker.update(
        node.children.map((child) => ({ label: child.label, path: tree.pathTo(child) })),
      );
      // The one-screen phone fit includes the picker between board and moves.
      if (hadFork || !forkPicker.el.hidden) scaffold.refit();
    }
    controls.setBounds({ atStart: currentPath.length === 0, atEnd: node.children.length === 0 });
    if (phoneBar) {
      const seat = view ? presentation.seatFor(view) : null;
      // Flip variants return move-order seats; other boards return actual ink.
      phoneBar.sync({
        sideToMove:
          seat == null
            ? null
            : inkWord(
                seatStripDisplayInk(
                  String(seat),
                  config.seatInkBindsOnFlip ? seatColorsIn(view) : undefined,
                  config.seatInkBindsOnFlip ?? false,
                ),
              ),
        atStart: currentPath.length === 0,
        atEnd: node.children.length === 0,
        editorHref: config.boardEditorHref ? config.boardEditorHref(node.truth) : null,
      });
      phoneBar.revealCurrentMove(moveTree.el);
    }
    // The phone game review's move strip (#619) keeps the current move in view.
    if (phoneReview) revealCurrentMove(moveTree.el);
    // Opening statistics follow the board like every other per-node panel.
    config.explorer?.setTruth(node.truth);
    // Live-refresh the Share tab's FEN + move export for the current node/line.
    const fenOf = presentation.fen ?? presentation.engine?.fen;
    if (fenOf) shareFenInput.value = fenOf(node.truth);
    shareMovesInput.value = uciTo(node).join(' ');
    if (config.urlPly) {
      writePlyToUrl(tree.mainlinePath(), currentPath, defaultPath);
      if (typeof window !== 'undefined') shareUrlInput.value = window.location.href;
    }
    // The import block mirrors the same live state: FEN of the current node, and
    // the current line, numbered, in display notation. The panel keeps a box
    // the reader is typing in.
    if (importPanel) {
      importPanel.sync({
        fen: fenOf?.(node.truth),
        line: numberedLineText(lineNodes(node).map((n) => ({ ply: shownPly(n), label: n.label }))),
        dealt: config.importPanel?.dealtFen?.(node.truth),
      });
      // The editor link follows the current node, like the menu item does.
      if (importPanel.editorLink && config.boardEditorHref) {
        importPanel.editorLink.href = config.boardEditorHref(node.truth);
      }
      // Shuffle stands only on an untouched full start: no move in the tree
      // (so the board is on the root) and the root is the game's own opening.
      const shuffleDeal = config.importPanel?.shuffleDeal;
      if (importPanel.shuffle && shuffleDeal) {
        importPanel.shuffle.hidden = !(
          tree.root.children.length === 0 && shuffleDeal.offered(tree.root.truth)
        );
      }
    }
    chart?.setPly(node.ply);
    // The phone strip's eval chip: the current move's whole-game eval, on the
    // main line only (a side line has none of its own).
    if (phoneAnalysis) {
      const point =
        gameAnalysis && mainlineNodes()[node.ply] === node
          ? gameAnalysis.evals.find((entry) => entry.ply === node.ply)
          : undefined;
      phoneAnalysis.setEval(gameAnalysis ? (point ? entryEvalText(point) : '–') : null);
    }
    moveTimesChart?.setPly(node.ply);
    config.onPlyChange?.(node.ply);
    config.onLineChange?.(movesTo(node));
  }

  /** The moves from the root down to `node` (the current line, display notation). */
  function lineNodes(node: Node): Node[] {
    const line: Node[] = [];
    for (let n: Node | null = node; n?.parent; n = n.parent) line.unshift(n);
    return line;
  }

  /** Mainline plies whose played move IS the analysis engine's best move for the position before
   *  it. The engine reports `best` in its OWN UCI dialect, so resolving this needs the position it
   *  was reported for — only available here, against the tree. Those plies must not be judged:
   *  otherwise a two-search eval drift renders as "Mistake. b1-b2 was best." on the move b1-b2. */
  function bestPlayedPlies(analysis: GameAnalysis): Set<number> {
    const decode = presentation.engine?.moveFromEngineUci;
    const nodes = mainlineNodes();
    const plies = new Set<number>();
    for (const entry of analysis.evals) {
      const parent = nodes[entry.ply];
      const played = nodes[entry.ply + 1];
      if (!entry.best || !parent || !played) continue;
      const move = decode
        ? decode(entry.best, parent.truth)
        : adapter.fromUci(entry.best, parent.truth);
      if (move && adapter.moveKey(move) === played.id) plies.add(entry.ply + 1);
    }
    return plies;
  }

  /** Positive verdicts for the unjudged mainline plies, from the variant's praiseMove rule.
   *  Runs after the best-played regrade so a praised move is never also an error. */
  function praiseByPly(analysis: GameAnalysis): Map<number, MovePraise> {
    const praise = presentation.engine?.praiseMove;
    const out = new Map<number, MovePraise>();
    if (!praise) return out;
    const nodes = mainlineNodes();
    const evalByPly = new Map(analysis.evals.map((entry) => [entry.ply, entry]));
    const bestPlayed = new Set(analysis.bestPlayedPlies);
    const chance = new Set(analysis.chancePlies);
    const winK = winPercentK(analysis.engineId);
    for (const move of analysis.moves) {
      if (move.judgment !== null || chance.has(move.ply)) continue;
      const parent = nodes[move.ply - 1];
      const played = nodes[move.ply];
      const before = evalByPly.get(move.ply - 1);
      const after = evalByPly.get(move.ply);
      if (!parent || !played?.move || !before || !after) continue;
      const redBefore = winPercent(before.cp, before.mate, winK);
      const redAfter = winPercent(after.cp, after.mate, winK);
      // Every win% handed to a rule is the MOVER's, so a rule never has to know
      // which seat it is looking at.
      const toMover = (red: number): number => (move.mover === 'red' ? red : 100 - red);
      // The runner-up lives on the position the move was played FROM, and comes
      // out of the same search as `winBefore` — that is what makes their gap a
      // comparison rather than a difference between two searches.
      const secondBest = before.second;
      // Two plies back is the position before the OPPONENT's last move, i.e. the
      // eval this move may be punishing.
      const twoAgo = evalByPly.get(move.ply - 2);
      let verdict: MovePraise | null = null;
      try {
        verdict = praise({
          before: parent.truth,
          move: played.move,
          winBefore: toMover(redBefore),
          winAfter: toMover(redAfter),
          playedBest: bestPlayed.has(move.ply),
          pv: after.pv ?? [],
          secondBestWin: secondBest
            ? toMover(winPercent(secondBest.cp, secondBest.mate, winK))
            : null,
          winTwoPliesAgo: twoAgo ? toMover(winPercent(twoAgo.cp, twoAgo.mate, winK)) : null,
          pvAfterCapture: after.offerLine?.pv ?? [],
        });
      } catch {
        verdict = null; // a rule that cannot read the position praises nothing
      }
      if (verdict) out.set(move.ply, verdict);
    }
    return out;
  }

  /** Tag the rule-verdict evals the server left untagged (rows cached before it tagged
   *  them), then re-grade a record without the rule (see ruleVerdictsEnforced). */
  function withRuleTags(raw: GameAnalysis): GameAnalysis {
    const judge = presentation.engine?.ruleVerdict;
    let evals = raw.evals;
    const nodes = mainlineNodes();
    if (judge && evals.some((entry) => entry.mate != null && !entry.rule)) {
      const root = nodes[0]?.truth;
      const moves: Move[] = [];
      for (const node of nodes.slice(1)) {
        if (node.move === undefined || node.move === null) break;
        moves.push(node.move);
      }
      if (root !== undefined) {
        evals = evals.map((entry) => {
          if (entry.rule || entry.mate == null || entry.ply > moves.length) return entry;
          const rule = judge({ root, history: moves.slice(0, entry.ply), entry });
          return rule ? { ...entry, rule } : entry;
        });
      }
    }
    const end = nodes.at(-1)?.truth;
    const lostByRule =
      end !== undefined && (presentation.engine?.ruleWaitsForOwnMove?.lostBy(end) ?? false);
    return withRuleVerdicts(
      raw,
      evals,
      presentation.ruleVerdictsEnforced !== false,
      lostByRule ? nodes.length - 1 : null,
    );
  }

  function applyAnalysis(untagged: GameAnalysis): void {
    const graded = presentation.gradeMoves !== false;
    const raw = withRuleTags(untagged);
    // Ungraded after the rule tags, which may regrade.
    const analysis = graded
      ? (() => {
          const regraded = regradeBestPlayed(raw, bestPlayedPlies(raw));
          return withPraise(regraded, praiseByPly(regraded));
        })()
      : ungradedAnalysis(raw);
    gameAnalysis = analysis;
    // Graft the best-play refutation lines into the tree BEFORE the annotation
    // rebuild so comments and variations land in one pass.
    injectBestLines(analysis);
    const nodes = mainlineNodes();
    // Phase segmentation (variant-supplied heuristic): chart dividers + the
    // summary's per-phase accuracy share one computation.
    gamePhases = presentation.gamePhases
      ? presentation.gamePhases(nodes.map((node) => node.truth))
      : undefined;
    chart = createAdvantageChart(analysis.evals, {
      seatColors: config.seatColors,
      formatScore: (cp, mate, entry) => (entry ? entryEvalText(entry) : evalText(cp, mate)),
      winK: winPercentK(analysis.engineId),
      phases: gamePhases,
      phaseLabels: {
        opening: t('summary.opening'),
        middlegame: t('summary.middlegame'),
        endgame: t('summary.endgame'),
      },
      // Names the ply under the pointer in the chart's hover readout, in the same
      // "5. b1-c3" / "5… c7-c6" form the move tree numbers its rows with, so the
      // two readings of one move agree.
      moveLabel: (ply) => {
        const node = nodes[ply];
        return node?.parent ? plyMoveLabel(node) : null; // ply 0 is the start, not a move
      },
      onJump: (ply) => {
        const target = nodes[ply];
        if (target) go(tree.pathTo(target));
      },
    });
    chart.setPly(currentNode().ply);
    setAnalysisContent({ kind: 'chart', el: chart.el });
    // Chance variants (jieqi) grade every move luck-free once the decomposition loads; the base
    // summary would exclude reveals and read as a misleading clean sheet, so hold a placeholder
    // until applyDecisions folds the decomposition in. Deterministic variants show the base now.
    if (config.decisions) {
      decisionSummaryEl.replaceChildren(decisionPendingNote());
      analysisSummaryEl.replaceChildren(decisionSummaryEl);
    } else if (graded) {
      renderSummary({ analysis });
    } else {
      analysisSummaryEl.replaceChildren();
    }
    refreshMoveTreeAnnotations(); // rebuilds the tree DOM (engine glyphs + user glyphs)
    render(); // re-highlight + re-apply move advice
    scaffold.refit(); // the underboard grew; re-fit the board
  }

  function applyDecisions(overlay: DecisionOverlay): void {
    decisionOverlay = overlay;
    // Fold the decomposition into the headline summary: reveals are now graded luck-free (best-vs-
    // played pool means), quiet moves on their realized swing, so accuracy + the mistake/blunder
    // counts finally reflect the player's CHOICES rather than the dice. ACPL is hidden (it can't be
    // luck-stripped). Per-reveal luck lives on the moves + the chart band, not a separate number.
    if (gameAnalysis) {
      gameAnalysis = {
        ...gameAnalysis,
        chancePlies: [...new Set([...gameAnalysis.chancePlies, ...overlay.byPly.keys()])],
      };
      const decisionByPly = new Map(
        [...overlay.byPly].map(
          ([ply, info]) => [ply, { accuracy: info.accuracy, judgment: info.judgment }] as const,
        ),
      );
      const merged = mergeDecisionAnalysis(gameAnalysis, decisionByPly);
      renderSummary({
        analysis: { ...gameAnalysis, ...merged },
        hideAcpl: true,
        trailing: decisionSummaryEl,
      });
      // The luck legend ("Accuracy grades your choices; 🎲 marks the luck of each
      // reveal.") used to sit here. Removed 2026-08-22: the 🎲 badges and the
      // luck-free accuracy carry the story without a caption under the summary.
      // Per-seat luck and decision-loss totals were shown here; removed 2026-11-15:
      // the per-move 🎲 luck carries it, and the totals read as clutter.
      decisionSummaryEl.replaceChildren();
    }
    // The advantage chart's "if reveals ran average" ghost line is intentionally NOT drawn for now:
    // after the last tile flips the gap freezes and the ghost just shadows the real line for the
    // rest of the game, which reads as confusing rather than informative. The per-move luck (🎲
    // badges) and the luck-free accuracy already carry the decision-vs-luck story. The chart's
    // setLuckOverlay() is kept intact so a future, better-signposted treatment can re-enable it.
    if (gameAnalysis) {
      injectCandidateMoves(
        analysisMarks({
          analysis: gameAnalysis,
          decisions: overlay,
          quoteEvalBestMove: presentation.quoteEvalBestMove !== false,
          formatBestMove: formatBestForAdvice,
        }),
      );
    }
    refreshMoveTreeAnnotations();
    render();
  }

  // The decomposition is off (compute failed, or this viewer can't request one): show the base
  // summary with a caption saying reveals are ungraded, replacing the pending note. The base
  // accuracy covers only non-reveal moves, so the caption keeps it from reading as a clean sheet.
  function showDecisionsUnavailable(): void {
    if (!gameAnalysis) return;
    renderSummary({ analysis: gameAnalysis, trailing: decisionSummaryEl });
    decisionSummaryEl.replaceChildren(revealsUngradedCaption());
  }

  // Build the move-list annotation map from BOTH the engine judgment (mainline, if
  // analysed) and the user's authored glyphs (whole tree). User glyphs win on any
  // node where both exist (R6 — the two glyph sources are kept distinct).
  function refreshMoveTreeAnnotations(): void {
    const byPathKey = new Map<string, MoveTreeAnnotation>();
    // The glyph, the advice and the better move per ply come from analysisMarks, the same
    // function the game embed reads, so a "??" here is a "??" in a frame. This layer adds
    // only what is review-only: the per-move eval, retro hiding, luck badges, the
    // alternatives block, and the mapping from ply to tree node.
    analysisMarkByPly =
      gameAnalysis || decisionOverlay
        ? analysisMarks({
            analysis: gameAnalysis ?? { moves: [], evals: [] },
            decisions: decisionOverlay,
            quoteEvalBestMove: presentation.quoteEvalBestMove !== false,
            formatBestMove: formatBestForAdvice,
          })
        : new Map();
    luckByPathKey = new Map();
    gradePlyByPathKey = new Map();
    if (gameAnalysis || decisionOverlay) {
      const nodes = mainlineNodes();
      const evalByPly = new Map((gameAnalysis?.evals ?? []).map((entry) => [entry.ply, entry]));
      const rulePlies = new Set(gameAnalysis?.rulePlies ?? []);
      for (const [ply, mark] of analysisMarkByPly) {
        const node = nodes[ply];
        if (!node) continue;
        const entry = evalByPly.get(ply);
        // Retro mode: a mistake the reader has not solved yet keeps its glyph but
        // loses the "… was best" text and its refutation line, or the move list
        // would hand them the answer (lichess hideComputerLine).
        const hidden = retro?.hidesPly(ply) ?? false;
        // Judged moves carry their advice INLINE in the move list (lichess:
        // "Blunder. h3-e3 was best." right under the move, ahead of the grafted
        // refutation line). A reveal ply's glyph and word come from the DECISION
        // layer (it is a chance move), and its LUCK shows inline as a badge: every
        // reveal gets a luck readout, never graded. Chance plies get the ranked
        // alternatives instead of a refutation line: past a reveal nothing is
        // knowable, so a LINE would be a fiction while a ranked SET is exactly what
        // the server scored. The top alternative alone is grafted as a one-move
        // branch (injectCandidateMoves) so the advice's move can be clicked.
        const luck = mark.luck;
        const nodeKey = pathKey(tree.pathTo(node));
        if (luck !== undefined && node.move && node.parent) {
          luckByPathKey.set(nodeKey, { move: node.move, luck, before: node.parent.truth });
        }
        if (mark.grade) gradePlyByPathKey.set(nodeKey, ply);
        const evalShown = entry && presentation.moveEvalVisible?.(node.truth) !== false;
        // A move that walked into a rule verdict nobody was held to (a record's event never
        // applied it, or our rule waits for the offender's own move): left ungraded
        // (computeGameAnalysis), with the reason where the grade would have been.
        const ruleNote = entry?.rule && rulePlies.has(ply) && !mark.comment;
        // A graded move already says what was best in its advice row.
        const choiceGap =
          presentation.moveListChoiceGap && !mark.comment
            ? choiceGapText(decisionOverlay?.byPly.get(ply))
            : null;
        byPathKey.set(nodeKey, {
          suffix: mark.suffix,
          suffixClass: mark.suffixClass,
          eval: evalShown ? entryEvalText(entry) : undefined,
          ...(evalShown && entry.rule
            ? { evalTitle: formatRuleEvalTitle(entry.mate, entry.rule) }
            : {}),
          // A deeper local search may take the eval slot; a rule verdict never yields.
          ...(evalShown && !entry.rule && gameAnalysis ? { evalDepth: gameAnalysis.depth } : {}),
          comment: hidden ? undefined : ruleNote ? ruleVerdictNote(entry.rule) : mark.comment,
          commentClass: mark.commentClass,
          ...(luck === undefined
            ? {}
            : {
                luck: `🎲 ${luck > 0 ? '+' : ''}${luck}%`,
                luckTone: luck > 0 ? 'lucky' : luck < 0 ? 'unlucky' : 'even',
              }),
          ...(showAlternatives && mark.candidates?.length
            ? { candidates: trimAlternatives(mark.candidates) }
            : {}),
          ...(choiceGap ? { choiceGap } : {}),
        });
        if (hidden) {
          const parent = nodes[ply - 1];
          const line = parent?.children.find((child) => compKeys.has(pathKey(tree.pathTo(child))));
          if (line) {
            const key = pathKey(tree.pathTo(line));
            byPathKey.set(key, { ...byPathKey.get(key), hideLine: true });
          }
        }
      }
    }
    // Verdict glyph on each grafted refutation line's terminal move.
    for (const [key, assessment] of compAssessmentByKey) {
      byPathKey.set(key, { ...byPathKey.get(key), assessment });
    }
    applyUserAnnotations(tree.root, byPathKey);
    annotationByPathKey = byPathKey;
    moveTree.annotate(byPathKey);
    // The board badge reads this map, so it has to repaint when the map changes
    // (analysis landing, or the user authoring a glyph) and not only on a ply move.
    paintOverlays();
  }

  function applyUserAnnotations(node: Node, map: Map<string, MoveTreeAnnotation>): void {
    // A node may carry both kinds at once: a move graded `?` whose resulting
    // position is `-+`. They are read from the whole array rather than slot
    // zero so the second one is not silently dropped.
    const codes = node.annotations?.glyphs ?? [];
    const judged = codes.find((code) => GLYPH_LABEL[code] !== undefined);
    const assessed = codes.find((code) => GLYPH_ASSESSMENT[code] !== undefined);
    if ((judged !== undefined || assessed !== undefined) && node.parent) {
      const key = pathKey(tree.pathTo(node));
      const prev = map.get(key);
      map.set(key, {
        ...prev,
        ...(judged !== undefined
          ? { suffix: GLYPH_LABEL[judged], suffixClass: GLYPH_JUDGMENT[judged] }
          : {}),
        // A server-analysis assessment already on this key wins: it was measured
        // this session against the live position, where a stored one is whatever
        // the author last wrote down.
        ...(assessed !== undefined && !prev?.assessment
          ? { assessment: GLYPH_ASSESSMENT[assessed] }
          : {}),
      });
    }
    // Authored comments reach EVERY viewer, not just the owner's editor box. A
    // study on a wide screen prints each one under its move; the author's text
    // wins over derived engine advice on the same node. The root's text is the chapter introduction,
    // which the About tab already shows, so the list skips it. Elsewhere, and on
    // the phone strip, the move cell carries a small bubble marker and the text
    // shows in the comment panel when the cursor reaches the node.
    if (studyNotesInline()) {
      const note = node.parent ? studyMoveNote(node) : null;
      if (note) {
        const key = pathKey(tree.pathTo(node));
        map.set(key, {
          ...map.get(key),
          comment: note.text,
          commentClass: note.judgment ?? 'user',
        });
      }
    } else if (node.annotations?.comments?.[0]?.text && node.parent) {
      const key = pathKey(tree.pathTo(node));
      map.set(key, { ...map.get(key), commentMarker: true });
    }
    for (const child of node.children) applyUserAnnotations(child, map);
  }

  let analysisControl: HTMLButtonElement | HTMLAnchorElement | null = null;
  let analysisLabel: HTMLElement | null = null;
  let decisionsRunning = false;
  const decisionSource = config.decisions ?? null;
  const analysisSource = config.analysis;
  // Route callers may replace the review DOM without retaining destroy().
  // Detaching this shell stops browser reads, never the server computation.
  const reviewShell = root.querySelector('.review-shell');
  if ((analysisSource || decisionSource) && reviewShell) {
    let wasConnected = reviewShell.isConnected;
    const observer = new MutationObserver(() => {
      if (reviewShell.isConnected) wasConnected = true;
      else if (wasConnected) mountAbort.abort();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    mountAbort.signal.addEventListener('abort', () => observer.disconnect(), { once: true });
  }

  function showAnalysisStatus(status: AnalysisJobStatus): void {
    if (mountAbort.signal.aborted || !analysisSource) return;
    if (!(analysisControl instanceof HTMLButtonElement))
      renderAnalysisRequest(analysisSource, undefined, true);
    if (analysisControl instanceof HTMLButtonElement && !analysisControl.disabled)
      analysisControl.disabled = true;
    const label = analysisJobLabel(status);
    if (analysisLabel && analysisLabel.textContent !== label) analysisLabel.textContent = label;
  }
  const analysisOptions = (): AnalysisJobPollOptions => ({
    signal: mountAbort.signal,
    onStatus: showAnalysisStatus,
  });

  function renderAnalysisRequest(
    source: AnalysisSource,
    error?: unknown,
    pending = false,
    runFailed = false,
    example?: HTMLElement | null,
  ): void {
    if (mountAbort.signal.aborted) return;
    if (mainlineLen < 1) {
      setAnalysisContent(null);
      return;
    }
    // A signed-out viewer of a game known to have no analysis sees an example of
    // one above the link. The two arrive together, so the link never moves under
    // the pointer; if the example cannot load, the link stands alone as before.
    if (source.requestHref && !pending && !error && example === undefined) {
      void import('./example-analysis.js')
        .then(({ createExampleAnalysis }) => createExampleAnalysis())
        .catch(() => null)
        .then((el) => {
          if (mountAbort.signal.aborted) return;
          if (el) track('signin_prompt_shown', { prompt: 'example-analysis' });
          renderAnalysisRequest(source, undefined, false, false, el);
          scaffold.refit();
        });
      return;
    }
    // A signed-out viewer (requestHref set) cannot run analysis, so a failed
    // read still offers sign-in; Retry is for viewers who can request it.
    const failed = Boolean(error) && !source.requestHref;
    const control =
      source.requestHref && !pending
        ? document.createElement('a')
        : document.createElement('button');
    if (control instanceof HTMLButtonElement) {
      control.type = 'button';
      control.disabled = pending;
    }
    control.className = 'xiangqi-review__analyse';
    const icon = document.createElement('span');
    icon.className = 'xiangqi-review__analyse-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML =
      '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><rect x="1" y="8" width="3" height="6" rx="0.6"/><rect x="6.5" y="4" width="3" height="10" rx="0.6"/><rect x="12" y="1" width="3" height="13" rx="0.6"/></svg>';
    const label = document.createElement('span');
    // A run that failed says so; a failed read of saved work only offers a retry.
    label.textContent = failed
      ? t(runFailed ? 'replay.analysisFailed' : 'replay.analysisRetry')
      : example
        ? t('replay.signInToSeeAnalysis')
        : source.requestLabel;
    control.replaceChildren(icon, label);
    analysisControl = control;
    analysisLabel = label;
    if (control instanceof HTMLAnchorElement && source.requestHref) {
      control.href = source.requestHref;
      // Sign in over the finished game (#1321); on success the link turns into
      // the request button in place, so the review, its move and its board stay.
      control.addEventListener('click', (event) => {
        if (example) track('signin_prompt_clicked', { prompt: 'example-analysis' });
        if (!isPlainLinkClick(event)) return;
        event.preventDefault();
        openInlineSignIn({
          source: 'post-game',
          fallbackHref: control.href,
          onSignedIn: () => {
            if (mountAbort.signal.aborted) return;
            renderAnalysisRequest({
              ...source,
              requestHref: undefined,
              requestLabel: t('replay.requestComputerAnalysis'),
            });
          },
        });
      });
    } else if (control instanceof HTMLButtonElement)
      control.addEventListener('click', () => {
        control.disabled = true;
        label.textContent = t('replay.analysingWholeGame');
        void (async () => {
          // Retry first discovers saved/in-flight work. An unavailable status does
          // not authorize new work; only a confirmed miss (or failed job) can POST.
          let cached: GameAnalysis | null = null;
          if (error && source.fetchCached) {
            try {
              cached = await source.fetchCached(analysisOptions());
            } catch (readError) {
              if (
                !(
                  readError instanceof Error &&
                  /_analysis_(failed|engine_unavailable)$/.test(readError.message)
                )
              )
                throw readError;
            }
          }
          if (mountAbort.signal.aborted) return;
          if (!cached && source.requestHref) {
            renderAnalysisRequest(source);
            return;
          }
          const analysis =
            cached ??
            (await source.run(
              (done, total) => {
                if (!mountAbort.signal.aborted)
                  label.textContent = t('replay.analysingProgress', { done, total });
              },
              mountAbort.signal,
              showAnalysisStatus,
            ));
          if (mountAbort.signal.aborted) return;
          applyAnalysis(analysis);
          if (decisionSource) await loadCachedDecisions(true);
        })().catch((failure) => {
          if (!mountAbort.signal.aborted) renderAnalysisRequest(source, failure, false, true);
        });
      });
    const box = document.createElement('div');
    box.className = 'review-analysis-request';
    box.setAttribute('role', 'status');
    box.append(control);
    if (error) {
      const note = document.createElement('p');
      note.className = 'review-analysis-job-note';
      note.setAttribute('role', 'alert');
      note.textContent = analysisJobFailure(error);
      box.append(note);
    }
    if (!example) {
      setAnalysisContent({ kind: 'request', el: box });
      return;
    }
    // Beside the live region, not in it: the example is not a status to announce.
    const prompt = document.createElement('div');
    prompt.className = 'review-analysis-request';
    prompt.append(example, box);
    setAnalysisContent({ kind: 'request', el: prompt });
  }

  function showDecisionStatus(status: AnalysisJobStatus): void {
    if (mountAbort.signal.aborted) return;
    const label = analysisJobLabel(status, true);
    const current = decisionSummaryEl.firstElementChild;
    if (
      decisionSummaryEl.childElementCount === 1 &&
      current?.getAttribute('role') === 'status' &&
      current.textContent === label
    )
      return;
    const note = decisionPendingNote();
    note.setAttribute('role', 'status');
    note.textContent = label;
    decisionSummaryEl.replaceChildren(note);
  }
  function decisionFailure(error: unknown): void {
    if (mountAbort.signal.aborted) return;
    showDecisionsUnavailable(); // keep graph and ordinary-move grades
    const note = document.createElement('p');
    note.className = 'review-analysis-job-note';
    note.setAttribute('role', 'alert');
    note.textContent = analysisJobFailure(error);
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'review-analysis-job-retry';
    retry.textContent = t('replay.revealsRetry');
    retry.addEventListener('click', () => {
      void loadCachedDecisions(true);
    });
    decisionSummaryEl.append(note, retry);
  }
  async function loadCachedDecisions(explicitRetry = false): Promise<void> {
    if (!decisionSource || decisionsRunning || mountAbort.signal.aborted) return;
    decisionsRunning = true;
    const options: AnalysisJobPollOptions = {
      signal: mountAbort.signal,
      onStatus: showDecisionStatus,
    };
    try {
      let overlay: DecisionOverlay | null = null;
      try {
        overlay = (await decisionSource.fetchCached?.(options)) ?? null;
      } catch (error) {
        if (
          !(
            explicitRetry &&
            error instanceof Error &&
            /_analysis_(failed|engine_unavailable)$/.test(error.message)
          )
        )
          throw error;
      }
      if (!overlay && decisionSource.canRun) {
        showDecisionStatus({ status: 'pending', state: 'queued' });
        overlay = await decisionSource.run(options);
      }
      if (mountAbort.signal.aborted) return;
      if (overlay) applyDecisions(overlay);
      else showDecisionsUnavailable();
    } catch (error) {
      decisionFailure(error);
    } finally {
      decisionsRunning = false;
    }
  }

  if (analysisSource) {
    if (analysisSource.fetchCached) {
      void analysisSource
        .fetchCached(analysisOptions())
        .then((cached) => {
          if (mountAbort.signal.aborted) return;
          if (cached) {
            applyAnalysis(cached);
            void loadCachedDecisions();
          } else renderAnalysisRequest(analysisSource);
        })
        .catch((error) => {
          if (!mountAbort.signal.aborted) renderAnalysisRequest(analysisSource, error);
        });
    } else renderAnalysisRequest(analysisSource);
  }

  if (decisionSource && !analysisSource) void loadCachedDecisions();

  // Paint any user glyphs carried by a loaded study tree into the move list (the
  // analysis/postgame paths seed no glyphs, so this is a harmless no-op there).
  refreshMoveTreeAnnotations();
  render();
  if (config.localEngine?.enabled) enginePanel?.setOn(true);
  scaffold.refit();
  // The module-level handle is the backstop for a surface that re-mounts
  // without calling destroy(): the next mount still aborts the last one's
  // page-wide listeners.
  keyboardAbort?.abort();
  keyboardAbort = mountAbort;
  // Some variants render pieces as inline SVG, so a piece-set change needs a
  // re-render (a board that picks up its set via CSS does not, and omits the
  // event). Reuse the per-mount abort signal so a re-mount drops the stale
  // listener rather than stacking.
  if (presentation.appearanceEvent) {
    const events = Array.isArray(presentation.appearanceEvent)
      ? presentation.appearanceEvent
      : [presentation.appearanceEvent];
    const onAppearance = () => {
      render();
      scaffold.setBoardAspect(resolveBoardAspect(presentation.boardAspect));
    };
    for (const eventName of events) {
      window.addEventListener(eventName, onAppearance, { signal: keyboardAbort.signal });
    }
  }
  if (presentation.labelsEvent) {
    window.addEventListener(
      presentation.labelsEvent,
      () => {
        // Node labels are cached at creation; recompute them all, then rebuild
        // the move list (rebuild drops the highlight, so re-mark the path) and
        // re-render so the import box's display-notation mirror follows.
        tree.relabel();
        // A study's graded note quotes the better move by its label.
        refreshMoveTreeAnnotations();
        moveTree.rebuild();
        moveTree.setCurrent(currentPath);
        render();
      },
      { signal: keyboardAbort.signal },
    );
  }
  installReviewKeyboard(
    {
      // With the picker open, left cancels it in place; up/down move the
      // selection instead of jumping to the ends of the game.
      stepBack: () => {
        if (variationPicker) {
          closeVariationPicker();
          return;
        }
        go(tree.stepBack(currentPath));
      },
      stepForward: () => stepForwardAction(),
      toStart: () => {
        if (movePickerSelection(-1)) return;
        go(ROOT_PATH);
      },
      toEnd: () => {
        if (movePickerSelection(1)) return;
        go(tree.mainlinePath());
      },
      flip: () => flipBoard(),
      escape: () => closeVariationPicker(),
      // Only meaningful where an engine panel exists to hold the checkbox.
      toggleArrows:
        enginePanel && engineOverlaysSupported
          ? () => enginePanel.setShowArrows(!showEngineArrows)
          : undefined,
      // `x`: threat mode, where the variant has one (#1284).
      toggleThreat:
        enginePanel?.toggleThreat && presentation.engine?.threat
          ? () => enginePanel.toggleThreat?.()
          : undefined,
      // Space follows the current local engine's first PV move. setPosition()
      // clears engineLines synchronously on every navigation, so a held/stale
      // result can never race ahead through a second position.
      playBestMove: () => {
        if (!engineOn) return false;
        const uci = engineLines?.[0]?.pvUci[0];
        const engine = presentation.engine;
        if (!uci || !engine) return false;
        const move = engine.moveFromEngineUci
          ? engine.moveFromEngineUci(uci, currentNode().truth)
          : adapter.fromUci(uci, currentNode().truth);
        return move ? handleMove(move) : false;
      },
    },
    keyboardAbort.signal,
  );

  return {
    serialize: serializeCurrentTree,
    jumpToPly(ply) {
      go(tree.mainlinePath().slice(0, Math.max(0, Math.trunc(ply))));
    },
    mainlineMoveLabel(ply) {
      const path = tree.mainlinePath();
      const at = Math.trunc(ply);
      if (at < 1 || at > path.length) return '';
      return tree.nodeAt(path.slice(0, at))?.label ?? '';
    },
    destroy() {
      mountAbort.abort();
      closeRetroEngine();
      enginePanel?.dispose();
    },
  };
}

/** The analysis with every grade taken off (presentation.gradeMoves false): no
 *  judgment, praise or win-chance loss on any move, so no glyph, advice or
 *  grafted refutation is drawn from it. Scores and best moves stay. */
function ungradedAnalysis(analysis: GameAnalysis): GameAnalysis {
  return {
    ...analysis,
    moves: analysis.moves.map(({ winLoss: _winLoss, praise: _praise, ...move }) => ({
      ...move,
      judgment: null,
    })),
    bestPlayedPlies: [],
  };
}

function resolveBoardAspect(aspect: number | (() => number)): number {
  return typeof aspect === 'function' ? aspect() : aspect;
}

/** Stack the under-board pieces (comment panel, tools panel, FEN/import block)
 *  into one region; pass through a single element alone; undefined when none. */
function flippedFromUrl(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('flip') === '1';
}

function composeUnderboard(...parts: Array<HTMLElement | undefined>): HTMLElement | undefined {
  const present = parts.filter((el): el is HTMLElement => !!el);
  if (present.length === 0) return undefined;
  if (present.length === 1) return present[0];
  const stack = document.createElement('div');
  stack.className = 'review-underboard-stack';
  stack.append(...present);
  return stack;
}

/** The lichess.org/analysis FEN + moves boxes (#1291): the FEN of the current
 *  position over the current line, numbered. Both apply on Enter; there are no
 *  standing buttons. The controller's render() calls `sync` on every move, and
 *  the panel never writes over a box the reader is typing in. The import
 *  handlers are variant-supplied. With an onImportFen handler the FEN box is
 *  editable (Enter, or leaving the box with a changed value, applies it);
 *  without one it stays a read-only mirror. The moves box applies on plain
 *  Enter (Shift+Enter is a newline) or its Import button, shown only while the
 *  box has focus, for touch keyboards whose Enter is a newline. */
export function createImportPanel(
  handlers: {
    onImport(text: string): string | null;
    onImportFen?(fen: string): string | null;
    hint?: string;
    initialError?: string;
  },
  options: {
    editorLink: boolean;
    dealtCopy?: boolean;
    shuffle?: () => void;
    shuffleHint?: string;
  },
): {
  el: HTMLElement;
  fenInput: HTMLInputElement;
  movesInput: HTMLTextAreaElement;
  editorLink: HTMLAnchorElement | null;
  dealtCopy: HTMLButtonElement | null;
  /** The dealt boards' Shuffle button (#1309); the caller sets `hidden`. */
  shuffle: HTMLButtonElement | null;
  /** Mirror the board: the current node's FEN (when the variant has one) and
   *  its line as numbered text. A focused box keeps what the reader typed.
   *  `dealt` is what the dealt-copy button copies. */
  sync(state: { fen?: string; line: string; dealt?: string }): void;
} {
  const { onImport, onImportFen, hint, initialError } = handlers;
  // One grid for both rows (label | field); the Import button and the foot
  // row hang under the field column (review-import-panel.css).
  const el = document.createElement('section');
  el.className = 'review-import review-import--apply-on-enter';

  const error = document.createElement('span');
  error.className = 'review-import__error';
  error.setAttribute('role', 'alert');
  if (initialError) error.textContent = initialError;

  const fenLabel = document.createElement('label');
  fenLabel.className = 'review-share__label review-import__label';
  fenLabel.textContent = t('analysis.fen');
  const fenInput = document.createElement('input');
  fenInput.className = 'review-share__field review-import__field';
  fenInput.id = 'review-import-fen';
  fenLabel.htmlFor = fenInput.id;
  fenInput.readOnly = !onImportFen;
  fenInput.spellcheck = false;
  fenInput.setAttribute('aria-label', t('analysis.currentPositionFen'));
  fenInput.addEventListener('focus', () => fenInput.select());
  el.append(fenLabel, fenInput);
  // The dealt variants' free board: copy this position with every hidden
  // identity spelled out (the six-field dealt FEN). Under the FEN box, and
  // labelled for what it gives away.
  let dealtCopy: HTMLButtonElement | null = null;
  let dealtValue = '';
  // Shuffle and the dealt copy share one row under the FEN box: both act on
  // the deal, and a second grid row for one small button would push the moves
  // box down only on the start position.
  const dealRow = options.dealtCopy || options.shuffle ? document.createElement('div') : null;
  if (dealRow) {
    dealRow.className = 'review-import__deal-row';
    el.append(dealRow);
  }
  let shuffle: HTMLButtonElement | null = null;
  if (options.shuffle && dealRow) {
    const onShuffle = options.shuffle;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'review-share__copy review-import__button review-import__button--shuffle';
    button.textContent = t('analysis.shuffleDeal');
    button.title = options.shuffleHint ?? t('analysis.shuffleDealHint');
    button.hidden = true;
    button.addEventListener('click', () => onShuffle());
    dealRow.append(button);
    shuffle = button;
  }
  if (options.dealtCopy && dealRow) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'review-share__copy review-import__button review-import__button--dealt';
    const idle = t('analysis.copyDealtFen');
    button.textContent = idle;
    button.title = t('analysis.copyDealtFenHint');
    button.addEventListener('click', async () => {
      const value = dealtValue;
      try {
        await navigator.clipboard.writeText(value);
      } catch {
        // No clipboard: show it in the box, selected, for a manual copy.
        fenInput.value = value;
        fenInput.focus();
        fenInput.select();
        return;
      }
      button.textContent = t('analysis.copiedDealtFen');
      setTimeout(() => (button.textContent = idle), 1200);
    });
    dealRow.append(button);
    dealtCopy = button;
  }
  // What the board last wrote into each box. A box applies only when the
  // reader changed it, so focusing and leaving (or Enter on) the mirrored
  // value never re-mounts the board.
  let syncedFen = '';
  let syncedLine = '';
  if (onImportFen) {
    const submitFen = (): void => {
      const value = fenInput.value;
      if (value === syncedFen) return;
      const failure = onImportFen(value);
      error.textContent = failure ?? '';
      // Applied: the board now stands on it, so a following blur is a no-op.
      if (failure === null) syncedFen = value;
    };
    fenInput.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.isComposing) return;
      event.preventDefault();
      submitFen();
    });
    fenInput.addEventListener('blur', submitFen);
  }

  const movesLabel = document.createElement('label');
  movesLabel.className = 'review-share__label review-import__label review-import__label--moves';
  movesLabel.textContent = t('replay.moves');
  const movesInput = document.createElement('textarea');
  movesInput.className = 'review-share__field review-share__field--moves review-import__field';
  movesInput.id = 'review-import-moves';
  movesLabel.htmlFor = movesInput.id;
  movesInput.rows = 2;
  movesInput.spellcheck = false;
  movesInput.placeholder = t('analysis.pasteGamePlaceholder');
  movesInput.setAttribute('aria-label', t('analysis.movesToImport'));
  const importButton = document.createElement('button');
  importButton.type = 'button';
  importButton.className = 'review-share__copy review-import__button review-import__button--moves';
  importButton.textContent = t('analysis.importMoves');
  importButton.hidden = true;
  const submitMoves = (): void => {
    const value = movesInput.value;
    if (value === syncedLine) return;
    const failure = onImport(value);
    error.textContent = failure ?? '';
    if (failure === null) syncedLine = value;
  };
  movesInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    submitMoves();
  });
  importButton.addEventListener('click', submitMoves);
  // Pressing the button must not blur the box first: the blur would hide the
  // button before its click lands (a tap on touch, a mouse click on desktop).
  importButton.addEventListener('pointerdown', (event) => event.preventDefault());
  importButton.addEventListener('mousedown', (event) => event.preventDefault());
  // Shown while focus is in the box or on the button itself (Tab reaches it).
  const syncImportButton = (): void => {
    const active = document.activeElement;
    importButton.hidden = active !== movesInput && active !== importButton;
  };
  movesInput.addEventListener('focus', syncImportButton);
  importButton.addEventListener('focus', syncImportButton);
  // On blur the next element is not focused yet; look once focus has landed.
  const deferSyncImportButton = (): void => {
    setTimeout(syncImportButton, 0);
  };
  movesInput.addEventListener('blur', deferSyncImportButton);
  importButton.addEventListener('blur', deferSyncImportButton);
  el.append(movesLabel, movesInput, importButton);

  // Foot: the error (when any), the variant's FEN hint, and the way out for
  // anyone who would rather place pieces than type them.
  const foot = document.createElement('div');
  foot.className = 'review-import__foot';
  foot.append(error);
  if (hint) {
    const hintEl = document.createElement('span');
    hintEl.className = 'review-import__hint';
    hintEl.textContent = hint;
    foot.append(hintEl);
  }
  let editorLink: HTMLAnchorElement | null = null;
  if (options.editorLink) {
    editorLink = document.createElement('a');
    editorLink.className = 'review-import__editor-link';
    editorLink.textContent = t('analysis.openBoardEditor');
    foot.append(editorLink);
  }
  el.append(foot);
  const sync = (state: { fen?: string; line: string; dealt?: string }): void => {
    if (state.dealt !== undefined) dealtValue = state.dealt;
    if (state.fen !== undefined && document.activeElement !== fenInput) {
      fenInput.value = state.fen;
      syncedFen = state.fen;
    }
    const active = document.activeElement;
    if (active !== movesInput && active !== importButton) {
      movesInput.value = state.line;
      syncedLine = state.line;
    }
  };
  return { el, fenInput, movesInput, editorLink, dealtCopy, shuffle, sync };
}

/** The side-to-move word for the phone info row; null where no colour word is
 *  true yet (a flip variant's seat before the first reveal binds it). */
function inkWord(ink: string): string | null {
  if (ink === 'red') return t('setup.red');
  if (ink === 'black') return t('setup.black');
  if (ink === 'white') return t('setup.white');
  if (ink === 'blue') return t('setup.blue');
  return null;
}

function truncationNotice(legal: number): HTMLElement {
  const panel = document.createElement('section');
  panel.className = 'dxq-postgame__panel';
  const heading = document.createElement('h2');
  heading.textContent = 'Truncated import';
  const body = document.createElement('p');
  body.textContent = `Move ${legal + 1} is illegal from that position; showing the first ${legal} legal ${legal === 1 ? 'move' : 'moves'}.`;
  panel.append(heading, body);
  return panel;
}

// Shown in the accuracy slot for a chance variant (jieqi) while the decision decomposition is still
// computing — the base accuracy would exclude reveals and read as a false clean sheet, so we wait.
function decisionPendingNote(): HTMLElement {
  const note = document.createElement('div');
  note.className = 'review-decision-summary__pending';
  note.textContent = 'Grading reveals…';
  return note;
}

// Fallback caption when the decomposition never loaded: the base accuracy skips reveal plies,
// so say so rather than letting the summary read as a full luck-free grade.
function revealsUngradedCaption(): HTMLElement {
  const cap = document.createElement('div');
  cap.className = 'review-decision-summary__caption';
  cap.textContent = 'Reveals are not graded on this game; accuracy covers the other moves.';
  return cap;
}

/** `?ply=N` from the page URL, or null when absent or not a whole number. */
export function plyFromUrl(): number | null {
  if (typeof window === 'undefined') return null;
  const raw = new URLSearchParams(window.location.search).get('ply');
  if (raw === null || !/^\d+$/.test(raw)) return null;
  return Number(raw);
}

/** Mirror the position into `?ply=`: a mainline position other than the one
 *  the page opens on gets its ply; the opening position or a side variation
 *  (which a ply cannot name) drops it. replaceState, so Back leaves the game. */
export function writePlyToUrl(mainline: TreePath, current: TreePath, opening: TreePath): void {
  if (typeof window === 'undefined') return;
  const onMainline = current.every((id, index) => mainline[index] === id);
  const atOpening =
    current.length === opening.length && current.every((id, index) => opening[index] === id);
  const url = new URL(window.location.href);
  if (onMainline && !atOpening) url.searchParams.set('ply', String(current.length));
  else url.searchParams.delete('ply');
  const next = `${url.pathname}${url.search}${url.hash}`;
  if (next !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
    window.history.replaceState(window.history.state, '', next);
  }
}
