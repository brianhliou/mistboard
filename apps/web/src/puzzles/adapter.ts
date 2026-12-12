/**
 * Shared puzzle-session model + the per-variant board-adapter contract.
 *
 * The puzzles page splits along the same seam as the live tenants
 * (variant-tenant/live-client.ts) and the /watch TV renderer
 * (watch-tenant-replay.ts): a variant-agnostic session/panel core (puzzles.ts)
 * drives a small per-variant PuzzleBoardAdapter that owns board painting,
 * click/drag interaction, move animation, and replay move application. Adding
 * a puzzle variant = one adapter module + a registry entry
 * (puzzles/registry.ts); the core never dispatches on variant ids.
 *
 * The session model is deliberately structural ('red' | 'black' colors,
 * string squares, {from,to}/{drop,to} moves) so the core compiles without
 * importing any variant's concrete state types; adapters narrow to their own
 * types at the boundary, exactly like the live tenants do.
 */

import { deepCloneJson, type XiangqiMotifId, type XiangqiTrainingTagId } from '@mistboard/game';
import type { PuzzleAttemptMode } from '../analytics.js';
import { type I18nKey, t } from '../i18n/catalog.js';
import type { VariantMiniId } from '../variant-mini-boards.js';
import type { PuzzleVariant } from './variant-ids.js';

// Every puzzle variant plays red vs black (Jungle included).
export type PuzzleColor = 'red' | 'black';

// A board move or a reserve drop; adapters narrow the strings to their own
// square/role literal types at the boundary.
export type PuzzleMove = { from: string; to: string } | { drop: string; to: string };

// The minimal status shape shared by every variant's GameState. Narrowing on
// status.type === 'playing' exposes the turn; the core never reads more.
export type PuzzleStatus =
  | { type: 'playing'; turn: PuzzleColor }
  | { type: 'finished' }
  | { type: 'aborted' };

// Structural supertype of every variant's GameState: the core only needs the
// square->piece board map (for the capture-sound piece count), the status, and
// the optional mined setup move. Adapters cast to their concrete state.
export type PuzzleState = {
  board: object;
  status: PuzzleStatus;
  lastMove?: PuzzleMove;
};

export type PuzzleGoal =
  | { type: 'checkmate'; winner?: PuzzleColor }
  | { type: 'win'; winner?: PuzzleColor }
  | { type: 'winning-advantage'; winner?: PuzzleColor; centipawns?: number };

export type PuzzleSummary = {
  id: string;
  variant: PuzzleVariant;
  title: string;
  sideToMove: PuzzleColor | null;
  goal: PuzzleGoal;
  themes: string[];
  /** Named kill patterns (杀法) by id, standard-xiangqi mates only. */
  motifs: XiangqiMotifId[];
  /**
   * Derived trainer tags (motifs, mate-in-N, phase, goal, length) and stored
   * player provenance. Older servers may send only motifs.
   */
  tags?: (XiangqiTrainingTagId | `player:${string}`)[];
  solutionPlyCount: number;
  rating: number;
  ratingProvisional: boolean;
  /** What the queue matches against (#712): the rating folded with solution
   *  length and observed outcomes. Sent on list responses; display stays
   *  `rating`. */
  servingRating?: number;
  // Attribution for the "From game" card (standard-xiangqi mined puzzles).
  // `attribution` is the credit a source such as DPXQ requires back to its
  // original game page (#712). `hosted` (detail only) means the server holds
  // the game and its page serves it, so the card links there; the names are
  // then the game row's. The `*En` fields are English forms of the Chinese
  // event and names, shown on English pages.
  sourceGame?: {
    gameId: string;
    ply: number;
    event?: string;
    eventEn?: string;
    playedOn?: string;
    result?: string;
    redName?: string;
    blackName?: string;
    redNameEn?: string;
    blackNameEn?: string;
    attribution?: { name: string; url: string };
    hosted?: boolean;
    // An online platform's game: the server sends no event, players or link.
    online?: boolean;
  };
  /** Archive credit for a position-only puzzle; there is no hosted game. */
  credit?: {
    name: string;
    event: string;
    red: string;
    black: string;
    url: string;
    /** The game's board on the site, when its event is a broadcast here. */
    boardId?: string;
    /** The year the game was played, when the archive dates it. */
    year?: number;
    eventEn?: string;
    redEn?: string;
    blackEn?: string;
  };
};

// The opponent's setup move (initial.lastMove) with the piece it captured,
// sent only where the server could derive it exactly (standard xiangqi with a
// stored source game, #664). Lets the trainer open one move earlier.
export type PuzzleSetupMove = {
  from: string;
  to: string;
  captured: { color: PuzzleColor; role: string } | null;
};

export type PuzzleDetail = PuzzleSummary & {
  initial: PuzzleState;
  setupMove?: PuzzleSetupMove;
  // The source game's moves before the setup move, from its opening position
  // (standard xiangqi with a stored, listed source game). Never past the
  // puzzle's start: the server cuts it there.
  history?: PuzzleMove[];
  // The full line, solver moves on even plies (#1401): sent by the detail
  // route so the page grades a move at the click (puzzles/local-grade.ts).
  // Absent on Storm and Streak boards, which wait for the server's verdict.
  solution?: PuzzleMove[];
};

export type FeedbackKind = 'neutral' | 'good' | 'bad' | 'pending';

export type PuzzleSession = {
  // Per-session identity: a late response must keep the mode of its own board.
  mode?: PuzzleAttemptMode;
  // Ended/disposed timed boards ignore input and outstanding responses.
  locked?: boolean;
  // Fresh for every puzzle view and never reused across puzzles. This lets the
  // server aggregate anonymous quality outcomes without a cross-puzzle identity.
  qualitySessionId: string;
  // A past session chip reopened on the trainer page: attempts go out unrated
  // and without the quality id, so neither the rating nor the quality cohort
  // (#156) sees it, and the chip keeps its first result.
  practice?: boolean;
  puzzle: PuzzleDetail;
  state: PuzzleState;
  playedMoves: PuzzleMove[];
  solverMoves: PuzzleMove[];
  viewPly: number;
  selectedSquare: string | null;
  selectedDrop: string | null;
  draggingFrom: string | null;
  feedback: { kind: FeedbackKind; text: string };
  submitting: boolean;
  // True once the full solution line is played (attempt.complete, graded at
  // the click or by the server).
  // Tracked on the session because winning-advantage puzzles complete mid-game:
  // their final state is still 'playing', so board status alone cannot signal
  // "solved" (and the next-puzzle CTA would never appear).
  solved: boolean;
  // Persistent (unlike feedback, which piece-selects reset to 'neutral'): set on
  // the first wrong move OR the first reveal/hint. Drives the always-visible
  // advance-to-next CTA + fail action row so a retry/select can't hide the way
  // out. The user may keep trying moves, take a hint, view the solution, or move
  // on — lichess "you failed this puzzle" semantics.
  failed: boolean;
  // The full solution has been fetched and played out; solving is locked (the
  // board becomes a replay of the answer). Distinct from `solved` (which shows
  // the Success panel) — a reveal is a give-up, not a win.
  revealed: boolean;
  // One-shot flag: focus the next-puzzle button on the render right after a
  // solve, so Enter or Space advances without reaching for the mouse.
  focusNext: boolean;
  // The viewer's "did you like this puzzle?" thumb vote, if any. Kept on the
  // session so the selected-button feedback survives renderSession() rebuilds
  // (the solved panel is rebuilt from scratch on every render). Voting shows
  // feedback in place and does NOT advance to the next puzzle.
  vote: 'up' | 'down' | null;
  // The position one move before `initial` while the opening glide of the
  // opponent's setup move is pending (#664): painted instead of the live state,
  // with input blocked, until the glide hands over (null from then on, or from
  // the start when animation is off or the variant cannot rebuild it exactly).
  setupIntro: PuzzleState | null;
  // The source game's moves before the setup move, shown greyed at the top of
  // the move list and steppable read-only (viewPly < 0, see firstPuzzleViewPly).
  // Absent where the list starts at the setup move: no history sent, a variant
  // without historyStart, or an embed.
  history?: PuzzleMove[];
  // Post-completion engine analysis (adapters that expose createAnalysis).
  // Created lazily the first time a completed puzzle renders, then persists
  // across renderSession() rebuilds so the engine toggle + eval + arrows
  // survive a full re-render. Disposed when the session is replaced.
  analysis?: PuzzleAnalysisController | null;
  // Local post-completion exploration, separate from the graded solution.
  exploration?: { rootPly: number; moves: PuzzleMove[]; cursor: number } | null;
  solutionPlaybackCancelled?: boolean;
  // The miss that ended the attempt, kept when the board then plays the line
  // out (Puzzle Streak's game over): the move list marks it beside the move
  // that was right at that ply. `ply` indexes playedMoves.
  wrongMove?: { ply: number; move: PuzzleMove } | null;
  // Every wrong try on the regular page, which does not end the attempt: the
  // move list keeps each as a ✗ row at its ply while the solver retries.
  wrongTries?: { ply: number; move: PuzzleMove }[];
  // The ply the solution line took over from (a reveal, or Streak's miss):
  // moves from here on were shown, not found, and read as such in the list.
  revealedFromPly?: number | null;
  // A wrong try held on the board under its ✗ for a moment before it glides
  // back (lichess): the position after the miss, painted instead of the live
  // one, with input blocked until the take-back.
  wrongPreview?: { state: PuzzleState; move: PuzzleMove } | null;
  // The solver's move while the server checks it: painted at once from the
  // client's own rules, with no verdict and input blocked, so the piece lands
  // on release instead of after the attempt round trip.
  pendingMove?: { state: PuzzleState; move: PuzzleMove } | null;
  // The scripted reply's ply while it waits under the solver's ✓: kept out of
  // the move list until it glides, so the list never shows it before the board.
  pendingReplyPly?: number | null;
  // The attempt records still going out, chained so the server books them in
  // the order they were played while the board runs ahead on local verdicts.
  attemptQueue?: Promise<unknown> | null;
  // Bumped when a server verdict replaced the local one: records queued after
  // it were for a line that no longer stands and are not sent.
  attemptEpoch?: number;
  // When the mated general's slash first showed, so a repaint mid-animation
  // keeps its phase; cleared when the board leaves the mate so a step back
  // onto it replays the slash.
  mateSlashAt?: number | null;
};

export type PuzzleNavigation = {
  index: number;
  total: number;
  hasPrevious: boolean;
  hasNext: boolean;
  goPrevious: () => void;
  goNext: () => void;
};

// A lichess-style local-engine surface shown once a puzzle is finished
// (solved, failed, or revealed): an on/off toggle, eval + principal-variation
// lines, and the engine's candidate moves drawn as arrows on the puzzle board.
export type PuzzleAnalysisController = {
  // The engine control bar + PV lines. Placed at the TOP of the move list so the
  // puzzle mirrors the analysis/review board's analyse table.
  engineEl: HTMLElement;
  // The "Open in analysis board" link. Placed on its own, below the scrub
  // controls (centered), so it reads as a jump-out affordance, not engine chrome.
  openLinkEl: HTMLElement;
  // Re-point the engine at the currently displayed (replay-aware) position and
  // (re-)apply the engine arrows to the freshly rebuilt board host. Called
  // after each render with the state the board just painted.
  refresh(session: PuzzleSession, displayState: PuzzleState, boardHost: HTMLElement): void;
  dispose(): void;
};

// Everything an adapter's paint/interaction code needs from the core. The
// callbacks route through the shared session machinery (attempt submission,
// re-render) so adapters never import the core module (no cycle).
export type PuzzleBoardContext = {
  session: PuzzleSession;
  /** Replay-aware state to paint: the live state, or the scrubbed reconstruction. */
  displayState: PuzzleState;
  renderSession: () => void;
  /** Submit a candidate solution move through the shared attempt path. */
  submitMove: (move: PuzzleMove) => Promise<void>;
  /** Local legal moves after completion; never books a puzzle attempt. */
  exploreMove?: (move: PuzzleMove) => void;
  /** Verdict badges for the painted position: ✓ on a found solver move, ✗ on
   *  a wrong try held before its take-back. Adapters pin each at `square`. */
  moveMarks: readonly PuzzleMoveMark[];
};

export type PuzzleMoveMark = { square: string; verdict: 'right' | 'wrong' };

/**
 * The per-variant contract. One adapter per GameSpecId with puzzles; the core
 * resolves adapters through puzzles/registry.ts (fail-closed: an unknown
 * variant throws, it never falls back to another variant's board).
 */
export type PuzzleBoardAdapter = {
  /** The GameSpecId this adapter serves (mirrors its registry key). */
  variant: string;
  /** Catalog key for the display name (variant picker, info card, "From set X").
   *  A key, not a literal: the name has to follow the visitor's locale. */
  labelKey: I18nKey;
  /** Variant marker id for the info-card icon. */
  markerId: VariantMiniId;
  /** Install the variant's board CSS once per puzzles mount. */
  installStyles?: () => void;
  /** Paint the interactive board (+ reserves) into the host and wire click/drag. */
  paintBoard(board: HTMLElement, ctx: PuzzleBoardContext): void;
  /**
   * Glide a board move on the mounted board. Called AFTER the render painted
   * the final position; drop moves never reach here (they stay discrete).
   */
  animateMove(
    board: HTMLElement,
    session: PuzzleSession,
    move: { from: string; to: string },
    opts: { reverse?: boolean },
  ): void;
  /** Apply a puzzle move to a state (replay/scrub reconstruction). */
  applyMove(state: PuzzleState, move: PuzzleMove): PuzzleState;
  /** Move-list label for one ply. */
  moveLabel(move: PuzzleMove): string;
  /**
   * OPTIONAL position-aware labels for the whole list: the setup move (the
   * mined blunder, whose pre-move board the client never holds) and the
   * played line from `puzzle.initial`. Variants with a piece-naming notation
   * supply this; the list falls back to `moveLabel` per ply without it.
   */
  moveLabels?(
    puzzle: PuzzleDetail,
    played: readonly PuzzleMove[],
  ): { setup: string | null; played: string[] };
  /**
   * OPTIONAL: the exact position one ply before `puzzle.initial` (the setup
   * move taken back, any capture restored), or null when it cannot be rebuilt
   * exactly. Omit for a variant whose setup move must not animate (hidden
   * information, or no capture record); the trainer then shows `initial` at once.
   */
  preSetupState?(puzzle: PuzzleDetail): PuzzleState | null;
  /**
   * OPTIONAL: the source game's opening position, from which `puzzle.history`
   * replays to the board before the setup move, or null when this puzzle has
   * none. Omit for a variant without stored source games.
   */
  historyStart?(puzzle: PuzzleDetail): PuzzleState | null;
  /** OPTIONAL position-aware labels for `history`, played from historyStart. */
  historyLabels?(puzzle: PuzzleDetail, history: readonly PuzzleMove[]): string[];
  /** Side icon SVG for the feedback panel (the variant's "general"). */
  sideIconSvg(puzzle: PuzzleDetail): string;
  /** Post-completion engine analysis; omit when the variant has no client engine. */
  createAnalysis?: () => PuzzleAnalysisController;
};

// ── Pure session helpers (shared by the core and every adapter) ──────────────

// The board shows the live position the solver can move from: not a scrubbed
// replay, and not the pre-setup position of the opening glide.
export function isReplayLive(session: PuzzleSession): boolean {
  return (
    !session.locked &&
    session.setupIntro === null &&
    !session.wrongPreview &&
    !session.pendingMove &&
    session.viewPly >= session.playedMoves.length
  );
}

// The replay cursor's floor. viewPly 0 is `initial` (the setup move just
// played) and N > 0 is after the solution's Nth ply; with the source game's
// history shown, -1 is the board before the setup move, -k the board after the
// game's (H + 1 - k)th move, and -(H + 1) the game's opening position.
export function firstPuzzleViewPly(session: PuzzleSession): number {
  const length = session.history?.length ?? 0;
  return length > 0 ? -(length + 1) : 0;
}

export function activeTurn(session: PuzzleSession): PuzzleColor {
  return session.state.status.type === 'playing'
    ? session.state.status.turn
    : (session.puzzle.sideToMove ?? 'red');
}

export function isSessionSolved(session: PuzzleSession): boolean {
  // `solved` mirrors the server's attempt.complete. Checking board status alone
  // missed winning-advantage puzzles, whose solution line ends while the game
  // is still in progress; a finished board still counts for mate/win lines.
  return session.solved || session.state.status.type === 'finished';
}

// The puzzle outcome is locked: solved, or the solution was revealed (a give-up
// that plays the answer out). A bare wrong move does NOT count — the trainer
// keeps solving open (retry / hint / view-solution), so the analysis engine
// stays hidden to avoid spoiling a still-open attempt.
export function isPuzzleComplete(session: PuzzleSession): boolean {
  return isSessionSolved(session) || session.revealed;
}

export function clonePuzzleState<State extends PuzzleState>(state: State): State {
  return deepCloneJson(state);
}

export function oppositePuzzleColor(color: PuzzleColor): PuzzleColor {
  return color === 'red' ? 'black' : 'red';
}

export function colorLabel(color: PuzzleColor | null): string {
  if (color === 'black') return t('setup.black');
  return t('setup.red');
}

export function puzzleGoalLabel(puzzle: Pick<PuzzleSummary, 'goal' | 'solutionPlyCount'>): string {
  if (puzzle.goal.type === 'checkmate')
    return t('puzzle.mateIn', { count: Math.ceil(puzzle.solutionPlyCount / 2) });
  if (puzzle.goal.type === 'win')
    return t('puzzle.winIn', { count: Math.ceil(puzzle.solutionPlyCount / 2) });
  return t('puzzle.winning');
}

/** The bound defines a mating task: show it before grading slower wins. */
export function puzzleSolvePrompt(
  puzzle: Pick<PuzzleSummary, 'goal' | 'solutionPlyCount' | 'sideToMove'>,
): string {
  const color = colorLabel(puzzle.sideToMove);
  return puzzle.goal.type === 'checkmate'
    ? t('puzzle.goalToMove', { goal: puzzleGoalLabel(puzzle), color })
    : t('puzzle.toMove', { color });
}

export function dropRoleLabel(role: string): string {
  return `${role[0]?.toUpperCase() ?? ''}${role.slice(1)}`;
}
