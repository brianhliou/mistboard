// Standard (open-information) Xiangqi — the 9x10 rules engine for ordinary
// Chinese chess. This is the open-info sibling of the Fog-of-War kernel in
// variants-xiangqi.ts and shares its types, coordinate system, initial state,
// and repetition digest.
//
// The critical difference from the FoW kernel: standard play is CHECK-AWARE.
// A move that leaves your own general in check is illegal, generals may not
// face each other across an empty file (flying-general), and the game ends on
// checkmate/stalemate rather than on a literal general capture. We therefore
// drive move generation through elephantops's CHECKED API (`Xiangqi.fromSetup`
// + `position.dests`), NOT the FoW kernel's `setupUnchecked` + `pseudoDests`
// path (which deliberately ignores check — see variants-xiangqi.ts L269-276).
//
// Terminal semantics (xiangqi, not chess):
//   - checkmate  → the side that delivered mate WINS.
//   - stalemate  → the side with NO legal move LOSES (opposite of chess). This
//     is exactly how elephantops's outcome()/isStalemate() score it: both
//     checkmate and stalemate return { winner: opposite(sideToMove) }.
//   - 3-fold repetition / no-progress clock → draw, EXCEPT when the repetition
//     was manufactured by one side's perpetual check (and, in rooms stamped
//     'wxf-v1' or 'wxf-v2', one side's perpetual chase): see
//     xiangqiRepetitionLoss below.
//     applyStandardXiangqiMove keeps returning 'repetition' so it stays a pure
//     function of the position counts; applyStandardXiangqiRuledMove, which the
//     room and the bots' guard use, reclassifies it as a loss for the checking
//     side ('chasing') or the chasing side ('perpetual-chase'), or, under
//     'wxf-v2', lets the game go on when the other side made the repetition.

import type { Square as EoSquare } from 'elephantops';
import { makeSquare as eoMakeSquare, parseSquare as eoParseSquare } from 'elephantops/util';
import { Xiangqi as EoXiangqi } from 'elephantops/xiangqi';
import { checkSubjectColor } from './check-subject.js';
import {
  ARBITER_ADJUDICATED_DRAWS,
  boardToEoBoard,
  createInitialXiangqiState,
  eoToRole,
  positionRepetitionKey,
  type XiangqiBoard,
  type XiangqiColor,
  type XiangqiGameState,
  type XiangqiGameStatus,
  type XiangqiMove,
  type XiangqiSquare,
} from './variants-xiangqi.js';
import { xiangqiChaseNext, xiangqiChaseStart, xiangqiNewChaseTargets } from './xiangqi-chase.js';

// The stamp belongs only to standard xiangqi. The shared/Fog state and its
// constructor retain their original semantics. Missing or unknown stamps are
// legacy rules, including for stored puzzles and older client payloads.
export type StandardXiangqiGameState = XiangqiGameState & {
  progressClockLimit?: number;
  adjudicationRule?: StandardXiangqiAdjudicationRule;
};
export const DEFAULT_STANDARD_PROGRESS_CLOCK_LIMIT = 120;

// The repetition rule a room was created under. 'wxf-v1' (from 2026-12-15):
// a sole perpetual checker loses, then a sole perpetual chaser loses (WXF
// rules, xiangqi-chase.ts). Unstamped rooms keep the earlier rule, where only
// a perpetual check loses, so a finished game always replays to its result.
//
// 'wxf-v2' (from 2026-12-30) judges the same two faults, but a side can lose by
// them only on its own move (WXF 17.3.G: at the third repetition the offending
// side is told to change, and loses if it repeats again). A third occurrence
// the other side completes lets the game go on. Draws are unchanged.
export const STANDARD_XIANGQI_WXF_RULE = 'wxf-v1';
export const STANDARD_XIANGQI_OWN_MOVE_RULE = 'wxf-v2';
export type StandardXiangqiAdjudicationRule =
  | typeof STANDARD_XIANGQI_WXF_RULE
  | typeof STANDARD_XIANGQI_OWN_MOVE_RULE;

export function standardXiangqiAdjudicationRule(
  value: unknown,
): StandardXiangqiAdjudicationRule | null {
  const stamp =
    typeof value === 'object' && value !== null && 'adjudicationRule' in value
      ? value.adjudicationRule
      : null;
  return stamp === STANDARD_XIANGQI_WXF_RULE || stamp === STANDARD_XIANGQI_OWN_MOVE_RULE
    ? stamp
    : null;
}

export function standardXiangqiProgressClockLimit(value: unknown): 60 | 120 {
  return typeof value === 'object' &&
    value !== null &&
    'progressClockLimit' in value &&
    value.progressClockLimit === 120
    ? 120
    : 60;
}

export function createInitialStandardXiangqiState(id: string): StandardXiangqiGameState {
  return {
    ...createInitialXiangqiState(id),
    progressClockLimit: DEFAULT_STANDARD_PROGRESS_CLOCK_LIMIT,
  };
}

// Stored setup is the replay/reconnect source of truth. Undefined means a game
// created before the correction, never a request to use today's default.
export function createStandardXiangqiStateFromSetup(
  id: string,
  setup?: unknown,
): StandardXiangqiGameState {
  const rule = standardXiangqiAdjudicationRule(setup);
  return {
    ...createInitialXiangqiState(id),
    progressClockLimit: standardXiangqiProgressClockLimit(setup),
    ...(rule ? { adjudicationRule: rule } : {}),
  };
}

export type StandardXiangqiApplyMoveOptions = {
  progressClockLimit?: number;
};

// Open-information player view. Both players see the full truth board; the
// legal-move list is populated only for the side to move.
export type StandardXiangqiPlayerView = {
  id: string;
  perspective: XiangqiColor;
  board: XiangqiBoard;
  legalMoves: XiangqiMove[];
  status: XiangqiGameStatus;
  moveNumber: number;
  lastMove?: XiangqiMove;
  progressClockLimit?: number;
  adjudicationRule?: StandardXiangqiAdjudicationRule;
};

// ── elephantops boundary (CHECKED path) ─────────────────────────────────────

// Lift a playing state into a validated elephantops Xiangqi position. Unlike
// the FoW kernel we go through `fromSetup`, which enforces the flying-general
// rule and rejects self-check setups. An invalid setup here is a programming
// error (the server only ever holds legal positions), so we throw.
function positionFromStandardState(state: XiangqiGameState): EoXiangqi {
  if (state.status.type !== 'playing') {
    throw new Error('positionFromStandardState requires a playing state');
  }
  const setup = {
    board: boardToEoBoard(state.board),
    turn: state.status.turn,
    halfmoves: state.progressClock,
    fullmoves: state.moveNumber,
  };
  // Result.unwrap() returns the position or throws the PositionError.
  return EoXiangqi.fromSetup(setup).unwrap();
}

// ── Legal move generation (check-filtered) ──────────────────────────────────

export function getStandardXiangqiLegalMoves(state: XiangqiGameState): XiangqiMove[] {
  if (state.status.type !== 'playing') return [];
  const position = positionFromStandardState(state);
  const ctx = position.ctx();
  const moves: XiangqiMove[] = [];
  for (const [sqEo, piece] of position.board) {
    if (piece.color !== position.turn) continue;
    const from = eoMakeSquare(sqEo as EoSquare);
    for (const toEo of position.dests(sqEo as EoSquare, ctx)) {
      moves.push({ from, to: eoMakeSquare(toEo) });
    }
  }
  return moves;
}

export function getStandardXiangqiLegalMovesFrom(
  state: XiangqiGameState,
  from: XiangqiSquare,
): XiangqiMove[] {
  if (state.status.type !== 'playing') return [];
  const position = positionFromStandardState(state);
  const fromEo = eoParseSquare(from);
  if (fromEo === undefined) return [];
  const piece = position.board.get(fromEo);
  if (!piece || piece.color !== state.status.turn) return [];
  const moves: XiangqiMove[] = [];
  for (const toEo of position.dests(fromEo)) {
    moves.push({ from, to: eoMakeSquare(toEo) });
  }
  return moves;
}

export function isStandardXiangqiLegalMove(state: XiangqiGameState, move: XiangqiMove): boolean {
  if (state.status.type !== 'playing') return false;
  const position = positionFromStandardState(state);
  const fromEo = eoParseSquare(move.from);
  const toEo = eoParseSquare(move.to);
  if (fromEo === undefined || toEo === undefined) return false;
  const piece = position.board.get(fromEo);
  if (!piece || piece.color !== state.status.turn) return false;
  return position.dests(fromEo).has(toEo);
}

// ── Apply move + terminal detection ─────────────────────────────────────────
// Order: checkmate > stalemate > 3-fold repetition > progress-clock. A literal
// general capture cannot arise under check-filtered legal play (the mover can
// never leave its own general capturable, and the opponent must always resolve
// a check), so there is no 'general-captured' branch here.

export function applyStandardXiangqiMove(
  state: StandardXiangqiGameState,
  move: XiangqiMove,
  opts: StandardXiangqiApplyMoveOptions = {},
): StandardXiangqiGameState {
  if (state.status.type !== 'playing') return state;
  const mover = state.status.turn;

  const position = positionFromStandardState(state);
  const fromEo = eoParseSquare(move.from);
  const toEo = eoParseSquare(move.to);
  if (fromEo === undefined || toEo === undefined) return state;
  const movingPiece = position.board.get(fromEo);
  if (!movingPiece || movingPiece.color !== mover) return state;
  // Reject illegal moves — return state unchanged (kernel convention).
  if (!position.dests(fromEo).has(toEo)) return state;

  // Read capture BEFORE play() mutates the board (drives the progress clock).
  const wasCapture = state.board[move.to] !== undefined;

  position.play({ from: fromEo, to: toEo });

  const newBoard: XiangqiBoard = {};
  for (const [sqEo, piece] of position.board) {
    newBoard[eoMakeSquare(sqEo as EoSquare)] = {
      color: piece.color,
      role: eoToRole(piece.role),
    };
  }
  const nextTurn = position.turn;
  const newMoveNumber = position.fullmoves;
  const newProgressClock = wasCapture ? 0 : state.progressClock + 1;

  // Position-count bookkeeping (3-fold repetition) reuses the kernel digest.
  const nextStateForKey: XiangqiGameState = {
    ...state,
    board: newBoard,
    status: { type: 'playing', turn: nextTurn },
    moveNumber: newMoveNumber,
    progressClock: newProgressClock,
    lastMove: move,
  };
  const repKey = positionRepetitionKey(nextStateForKey);
  const newPositionCounts = { ...state.positionCounts };
  newPositionCounts[repKey] = (newPositionCounts[repKey] ?? 0) + 1;

  const limit = opts.progressClockLimit ?? standardXiangqiProgressClockLimit(state);
  const ctx = position.ctx();
  let nextStatus: XiangqiGameStatus = { type: 'playing', turn: nextTurn };
  if (position.isCheckmate(ctx)) {
    // Side to move (nextTurn) is mated → the mover wins.
    nextStatus = { type: 'finished', winner: mover, reason: 'checkmate' };
  } else if (position.isStalemate(ctx)) {
    // Xiangqi: the side with no legal move LOSES → the mover wins.
    nextStatus = { type: 'finished', winner: mover, reason: 'stalemate' };
  } else if ((newPositionCounts[repKey] ?? 0) >= 3) {
    nextStatus = { type: 'finished', winner: null, reason: 'repetition' };
  } else if (newProgressClock >= limit) {
    nextStatus = { type: 'finished', winner: null, reason: 'progress-clock' };
  }

  return {
    ...state,
    board: newBoard,
    status: nextStatus,
    moveNumber: newMoveNumber,
    progressClock: newProgressClock,
    lastMove: move,
    positionCounts: newPositionCounts,
    moveLog: [...(state.moveLog ?? []), move],
  };
}

/** Restore the next mover when replaying a record past Mistboard's automatic
 * draw ruling. Mate, stalemate and explicit game endings remain terminal.
 * Read the last mover from the resulting board, so FEN-seeded Black-first
 * lines work without callers maintaining their own ply parity. */
export function resumeAdjudicatedDraw(state: XiangqiGameState): XiangqiGameState {
  if (
    state.status.type !== 'finished' ||
    !ARBITER_ADJUDICATED_DRAWS.has(state.status.reason) ||
    !state.lastMove
  )
    return state;
  const mover = state.board[state.lastMove.to]?.color;
  return mover
    ? { ...state, status: { type: 'playing', turn: mover === 'red' ? 'black' : 'red' } }
    : state;
}

/** Apply a checked move in a stored record, without deciding its result from
 * repetition or the no-capture clock. Imported results belong to the source;
 * live play and Mistboard result adjudication use applyStandardXiangqiMove.
 * As in the kernel, an illegal move returns the original object unchanged. */
export function applyXiangqiRecordMove(
  state: XiangqiGameState,
  move: XiangqiMove,
): XiangqiGameState {
  const playing = resumeAdjudicatedDraw(state);
  const next = applyStandardXiangqiMove(playing, move);
  return next === playing ? state : resumeAdjudicatedDraw(next);
}

// ── Check detection ─────────────────────────────────────────────────────────

// Is `color`'s general currently attacked? Reads through elephantops's checked
// position, so the flying-general rule counts as an attack exactly as it does
// for legality.
export function isStandardXiangqiGeneralInCheck(
  state: XiangqiGameState,
  color: XiangqiColor,
): boolean {
  return isStandardXiangqiGeneralInCheckOnBoard(state.board, color, state);
}

// ── Perpetual-check adjudication ────────────────────────────────────────────

// The headline chasing case: "you cannot perpetual-check your way out of a lost
// game." Every real xiangqi ruleset (AXF/WXF/CXA) scores perpetual check as a
// LOSS for the checking side, where plain chess would allow a repetition draw.
//
// Replays the move list; if the three-fold repetition that ended the game was
// reached by ONE side giving check on every one of its moves in the repeating
// cycle (and the other side not), that side is the perpetual checker and loses.
// Mutual perpetual check and check-free repetitions stay draws, matching the
// published rules. Returns the losing colour, or null to keep the draw.
//
// This is the whole rule for rooms created before the WXF chase rule (no
// stamp), and the first step of xiangqiRepetitionLoss for stamped
// rooms, which then also judges perpetual chase.
export function xiangqiPerpetualCheckLoser(
  moves: readonly XiangqiMove[],
  initialState: XiangqiGameState = createInitialXiangqiState('adjudicate'),
): XiangqiColor | null {
  let state = initialState;
  const plies: XiangqiRepetitionPly[] = [];
  for (const move of moves) {
    if (state.status.type !== 'playing') break;
    const mover = state.status.turn;
    if (!isStandardXiangqiLegalMove(state, move)) return null; // desync — do not adjudicate
    state = applyStandardXiangqiMove(state, move);
    const opponent: XiangqiColor = mover === 'red' ? 'black' : 'red';
    const gaveCheck = isStandardXiangqiGeneralInCheckOnBoard(state.board, opponent, state);
    // Key with the opponent to move, so it is comparable regardless of whether
    // this ply finished the game.
    const key = positionRepetitionKey({
      ...state,
      status: { type: 'playing', turn: opponent },
    });
    plies.push({ mover, gaveCheck, key });
  }
  return perpetualCheckLoserOfPlies(plies);
}

/** One ply of a repetition judgment: who moved, whether the move gave check,
 *  and the repetition key of the position it reached (opponent to move). */
export type XiangqiRepetitionPly = { mover: XiangqiColor; gaveCheck: boolean; key: string };

/** The window judgment behind xiangqiPerpetualCheckLoser, over plies the caller
 *  has already replayed. Split out so a reader that replays a record past
 *  Mistboard's draw ruling (applyXiangqiRecordMove) can ask the same question
 *  of the same window; the rule itself is unchanged. */
export function perpetualCheckLoserOfPlies(
  plies: readonly XiangqiRepetitionPly[],
): XiangqiColor | null {
  // Judge every move from the first of the three occurrences through the last,
  // as Pikafish and Fairy-Stockfish do: a side loses only if it checked on all
  // of its moves across the whole repetition, not just the final lap.
  const window = repetitionWindow(plies);
  if (!window) return null;
  const cycle = plies.slice(window.start, window.end);
  const perpetualBy = (color: XiangqiColor): boolean => {
    const own = cycle.filter((ply) => ply.mover === color);
    return own.length > 0 && own.every((ply) => ply.gaveCheck);
  };
  const redPerpetual = perpetualBy('red');
  const blackPerpetual = perpetualBy('black');
  if (redPerpetual && !blackPerpetual) return 'red';
  if (blackPerpetual && !redPerpetual) return 'black';
  return null;
}

// ── WXF repetition judgment (perpetual check, then perpetual chase) ────────

export type XiangqiRepetitionLoss = {
  loser: XiangqiColor;
  /** 'chasing' is the stored reason for a perpetual check loss (kept from the
   *  first rule); 'perpetual-chase' is a perpetual chase loss. */
  reason: 'chasing' | 'perpetual-chase';
};

/**
 * Judge a three-fold repetition. Perpetual check first: a sole perpetual
 * checker loses and mutual perpetual check draws. Then, in a stamped room, a
 * sole perpetual chaser loses (xiangqi-chase.ts); both or neither draws. A move
 * that gives check never counts as a chase, so a side that alternates check and
 * chase is not a perpetual chaser (WXF 20.2). Returns null to keep the draw.
 * Names who is at fault, not whether the game ends: under 'wxf-v2' the loss
 * waits for that side's own move (applyStandardXiangqiRuledMove).
 */
export function xiangqiRepetitionLoss(
  moves: readonly XiangqiMove[],
  initialState: XiangqiGameState,
  rule: StandardXiangqiAdjudicationRule | null,
): XiangqiRepetitionLoss | null {
  let state = initialState;
  const plies: XiangqiRepetitionPly[] = [];
  const boards: XiangqiBoard[] = [state.board];
  for (const move of moves) {
    // A 'wxf-v2' game may have gone on past an earlier third occurrence.
    if (rule === STANDARD_XIANGQI_OWN_MOVE_RULE) state = resumeAdjudicatedDraw(state);
    if (state.status.type !== 'playing') break;
    const mover = state.status.turn;
    if (!isStandardXiangqiLegalMove(state, move)) return null; // desync: do not adjudicate
    state = applyStandardXiangqiMove(state, move);
    const opponent: XiangqiColor = mover === 'red' ? 'black' : 'red';
    const gaveCheck = isStandardXiangqiGeneralInCheckOnBoard(state.board, opponent, state);
    const key = positionRepetitionKey({ ...state, status: { type: 'playing', turn: opponent } });
    plies.push({ mover, gaveCheck, key });
    boards.push(state.board);
  }
  const window = repetitionWindow(plies);
  if (!window) return null;
  const cycle = plies.slice(window.start, window.end);
  const perpetualCheck = (color: XiangqiColor): boolean => {
    const own = cycle.filter((ply) => ply.mover === color);
    return own.length > 0 && own.every((ply) => ply.gaveCheck);
  };
  const redChecks = perpetualCheck('red');
  const blackChecks = perpetualCheck('black');
  if (redChecks || blackChecks) {
    if (redChecks && blackChecks) return null;
    return { loser: redChecks ? 'red' : 'black', reason: 'chasing' };
  }
  if (rule === null) return null;

  let position = xiangqiChaseStart(boards[window.start]!);
  const common: Partial<Record<XiangqiColor, Set<string>>> = {};
  for (let i = window.start; i < window.end; i++) {
    const ply = plies[i]!;
    const next = xiangqiChaseNext(position, boards[i + 1]!, moves[i]!);
    // A move made while in check answers the check and is never a chase, even
    // when the piece that blocks or steps away also attacks a piece, such as a
    // chariot that blocks a cannon check and so attacks the cannon (stored game
    // xq_3ac18e2c). WXF leaves this case to the arbiter; Fairy-Stockfish would
    // call it a chase, Pikafish keeps it a draw, and Mistboard follows the draw
    // (decided 2026-12-15).
    const answeredCheck = i > 0 && plies[i - 1]!.gaveCheck;
    const chased =
      ply.gaveCheck || answeredCheck
        ? new Set<string>()
        : xiangqiNewChaseTargets(position, next, ply.mover);
    const prior = common[ply.mover];
    common[ply.mover] = prior ? new Set([...prior].filter((id) => chased.has(id))) : chased;
    position = next;
  }
  const redChases = (common.red?.size ?? 0) > 0;
  const blackChases = (common.black?.size ?? 0) > 0;
  if (redChases === blackChases) return null;
  return { loser: redChases ? 'red' : 'black', reason: 'perpetual-chase' };
}

/** The plies of the repetition that ended the line, as [start, end) indexes:
 *  from the move after the first of the three occurrences through the move
 *  that made the last. When the first occurrence is the starting position it
 *  is not a ply, so the window then starts at 0. */
function repetitionWindow(
  plies: readonly XiangqiRepetitionPly[],
): { start: number; end: number } | null {
  if (plies.length === 0) return null;
  const repeatedKey = plies[plies.length - 1]!.key;
  const occurrences = plies.flatMap((ply, i) => (ply.key === repeatedKey ? [i] : []));
  if (occurrences.length < 2) return null;
  return {
    start: occurrences.length >= 3 ? occurrences.at(-3)! + 1 : 0,
    end: occurrences.at(-1)! + 1,
  };
}

/**
 * applyStandardXiangqiMove plus the repetition ruling: a three-fold repetition
 * that one side forced by perpetual check (every room) or perpetual chase
 * (stamped rooms) is a loss for that side instead of a draw. Under 'wxf-v2' the
 * loss needs that side's own move: when the other side made the third
 * occurrence, the game goes on, still under the no-capture clock, and the side
 * at fault varies or loses on its next move. The room and the bots' move guard
 * both use this, so a bot is judged by the same rule.
 * `initialState` is where `state.moveLog` starts; it defaults to the standard
 * opening position carrying the state's own stamp.
 */
export function applyStandardXiangqiRuledMove(
  state: StandardXiangqiGameState,
  move: XiangqiMove,
  initialState: XiangqiGameState = createStandardXiangqiStateFromSetup(state.id, state),
): StandardXiangqiGameState {
  if (state.status.type !== 'playing') return state;
  const mover = state.status.turn;
  const rule = standardXiangqiAdjudicationRule(state);
  const next = applyStandardXiangqiMove(state, move);
  if (next.status.type !== 'finished' || next.status.reason !== 'repetition') return next;
  const loss = xiangqiRepetitionLoss(next.moveLog ?? [], initialState, rule);
  if (!loss) return next;
  if (rule === STANDARD_XIANGQI_OWN_MOVE_RULE && loss.loser !== mover) {
    // The kernel reads the clock only after repetition, so read it here.
    return {
      ...next,
      status:
        next.progressClock >= standardXiangqiProgressClockLimit(next)
          ? { type: 'finished', winner: null, reason: 'progress-clock' }
          : { type: 'playing', turn: loss.loser },
    };
  }
  return {
    ...next,
    status: {
      type: 'finished',
      winner: loss.loser === 'red' ? 'black' : 'red',
      reason: loss.reason,
    },
  };
}

// Check detection against a board that may already belong to a finished state
// (the classifier inspects positions after the game-ending ply).
function isStandardXiangqiGeneralInCheckOnBoard(
  board: XiangqiBoard,
  color: XiangqiColor,
  reference: Pick<XiangqiGameState, 'progressClock' | 'moveNumber'> = {
    progressClock: 0,
    moveNumber: 1,
  },
): boolean {
  const position = EoXiangqi.fromSetup({
    board: boardToEoBoard(board),
    turn: color,
    halfmoves: reference.progressClock,
    fullmoves: reference.moveNumber,
  });
  return position.isOk ? position.unwrap().isCheck() : false;
}

/**
 * The point of the general the board should show in check, or null: the side
 * facing the move (checkSubjectColor) when the standard rules say its general
 * is attacked. Reads only the board, so a client view is enough.
 */
export function standardXiangqiCheckedGeneral(
  board: XiangqiBoard,
  status: XiangqiGameStatus,
): XiangqiSquare | null {
  const color = checkSubjectColor(status);
  if (!color) return null;
  const general = generalSquareOf(board, color);
  if (!general) return null;
  return isStandardXiangqiGeneralInCheckOnBoard(board, color) ? general : null;
}

// ── Why a move is refused (the board's explanation bubble) ──────────────────

/**
 * Why the check rule refuses a move its piece's own movement allows:
 * - 'in-check': the general is in check now and the move does not stop it;
 * - 'generals-facing': the move would leave the two generals facing each other
 *   on an open file;
 * - 'exposes-general': the move would leave the mover's general in check.
 */
export type StandardXiangqiCheckRefusal = 'in-check' | 'generals-facing' | 'exposes-general';

/**
 * The reason a piece of the side to move cannot go where its movement rule
 * lets it, read from the board alone (open information, so a client view is
 * enough). With `to`, judges that one destination; without it, judges the
 * piece as a whole and answers only when it has moves by its movement rule
 * and none of them is legal. Returns null when the move (or some move of the
 * piece) is legal, when the piece has no move by its movement rule at all
 * (blocked in), when the piece is not the side to move's, or when the board
 * is not a valid playing position. States the rule only: it never says which
 * piece gives the check or what to play instead.
 */
export function standardXiangqiCheckRefusal(
  board: XiangqiBoard,
  turn: XiangqiColor,
  from: XiangqiSquare,
  to?: XiangqiSquare,
): StandardXiangqiCheckRefusal | null {
  const parsed = EoXiangqi.fromSetup({
    board: boardToEoBoard(board),
    turn,
    halfmoves: 0,
    fullmoves: 1,
  });
  if (!parsed.isOk) return null;
  const position = parsed.unwrap();
  const fromEo = eoParseSquare(from);
  if (fromEo === undefined) return null;
  const piece = position.board.get(fromEo);
  if (!piece || piece.color !== turn) return null;
  const pseudo = position.pseudoDests(piece, fromEo);
  const inCheck = position.isCheck();
  // One pseudo-legal destination: null when legal, else the rule it breaks.
  const judge = (toEo: EoSquare): StandardXiangqiCheckRefusal | null => {
    const after = position.clone();
    after.board.take(fromEo);
    after.board.set(toEo, piece);
    const facing = after.isFacingKings();
    const check = after.isCheck();
    if (!facing && !check) return null;
    if (inCheck) return 'in-check';
    return facing ? 'generals-facing' : 'exposes-general';
  };
  if (to !== undefined) {
    const toEo = eoParseSquare(to);
    if (toEo === undefined || !pseudo.has(toEo)) return null;
    return judge(toEo);
  }
  let reason: StandardXiangqiCheckRefusal | null = null;
  for (const toEo of pseudo) {
    const refused = judge(toEo);
    if (refused === null) return null;
    // A check outranks facing generals: it is the rule the player more often
    // has not seen. Facing alone is named only when every move breaks it.
    if (reason === null || refused !== 'generals-facing') reason = refused;
  }
  return reason;
}

function generalSquareOf(board: XiangqiBoard, color: XiangqiColor): XiangqiSquare | null {
  for (const [square, piece] of Object.entries(board)) {
    if (piece?.color === color && piece.role === 'general') return square as XiangqiSquare;
  }
  return null;
}

// ── Open-information player view ─────────────────────────────────────────────

export function getStandardXiangqiPlayerView(
  state: XiangqiGameState,
  color: XiangqiColor,
): StandardXiangqiPlayerView {
  const legalMoves =
    state.status.type === 'playing' && state.status.turn === color
      ? getStandardXiangqiLegalMoves(state)
      : [];
  const adjudicationRule = standardXiangqiAdjudicationRule(state);
  return {
    id: state.id,
    perspective: color,
    // Open info: the whole truth board is shared with both players.
    board: { ...state.board },
    legalMoves,
    status: state.status,
    moveNumber: state.moveNumber,
    lastMove: state.lastMove,
    progressClockLimit: standardXiangqiProgressClockLimit(state),
    ...(adjudicationRule ? { adjudicationRule } : {}),
  };
}
