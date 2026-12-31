// The Go analysis engine's side of the review panel: turn a panel request into
// a kernel position, run MistyGo (`chooseGoMove`, the site's own Monte Carlo
// tree search) at a playout budget, and report the result in the panel's line
// shape. Pure and synchronous, so the worker runs it and tests call it
// directly. KataGo's browser build (katago-ceval.ts) shares the score scale.
import {
  chooseGoMove,
  createGoState,
  formatGoMove,
  type GoState,
  parseGoMove,
  parseGoPosition,
  playGoMove,
  resumeGoPlay,
} from '@mistboard/game';
import type { BudgetLadderPlan } from './budget-ladder.js';
import type { CevalEffort, CevalRequest, CevalUpdate } from './ceval-types.js';
import { requestEffort } from './ceval-types.js';

/** Playouts per effort on 9x9. The search runs about 25 to 30 thousand
 *  playouts a second in Node on a laptop, so standard answers in well under a
 *  second and max in a few; all of it is off the main thread. */
export const GO_CEVAL_PLAYOUTS: Record<Exclude<CevalEffort, 'infinite'>, number> = {
  quick: 2_000,
  standard: 8_000,
  deep: 20_000,
  max: 50_000,
};

/** A small first pass, so a line shows at once while the full budget runs. */
export const GO_CEVAL_FIRST_PASS = 500;

/** The most playouts one timed or unlimited step searches. The tree keeps
 *  about 0.6 KB a playout, so this holds the worker near 300 MB. */
export const GO_CEVAL_MAX_PLAYOUTS = 500_000;

/** A search time or unlimited request as a growing playout ladder that ends on
 *  the time (budget-ladder.ts); null for a fixed depth or a bare effort, which
 *  keep their fixed ladder (goCevalLadder). */
export function goCevalPlan(
  req: Pick<CevalRequest, 'maxDepth' | 'effort' | 'searchMs'>,
): BudgetLadderPlan | null {
  if (req.maxDepth !== undefined) return null;
  const timed = req.searchMs !== undefined && Number.isFinite(req.searchMs) && req.searchMs > 0;
  if (!timed && req.effort !== 'infinite') return null;
  return {
    first: GO_CEVAL_FIRST_PASS,
    start: GO_CEVAL_PLAYOUTS.quick,
    searchMs: timed ? (req.searchMs as number) : null,
    cap: GO_CEVAL_MAX_PLAYOUTS,
  };
}

/** Fixed, so the same position reads the same on every visit. */
const GO_CEVAL_SEED = 0x60;

/** The eval bar's curve for this engine's linear win-rate score: the logistic
 *  slope at even matches the linear one (a 1000 point swing is the whole bar). */
export const GO_CEVAL_WIN_K = 1 / 500;

/** The playout budgets one request searches, smallest first. A fixed depth
 *  maps onto the effort bands as the other node-budgeted engines do; a search
 *  time picks its effort's band; infinite is max. */
export function goCevalLadder(
  req: Pick<CevalRequest, 'maxDepth' | 'effort' | 'searchMs'>,
): number[] {
  let effort: Exclude<CevalEffort, 'infinite'>;
  if (req.maxDepth !== undefined) {
    if (!Number.isSafeInteger(req.maxDepth) || req.maxDepth < 1)
      throw new Error('Invalid Go depth effort');
    effort =
      req.maxDepth <= 14
        ? 'quick'
        : req.maxDepth <= 18
          ? 'standard'
          : req.maxDepth <= 22
            ? 'deep'
            : 'max';
  } else {
    const requested = requestEffort(req);
    effort = requested === 'infinite' ? 'max' : requested;
  }
  const playouts = GO_CEVAL_PLAYOUTS[effort];
  return playouts > GO_CEVAL_FIRST_PASS ? [GO_CEVAL_FIRST_PASS, playouts] : [playouts];
}

/** The kernel position a request names: its `initialFen` (a Go position
 *  string, `goPosition`) or the empty 9x9 board, with `movesUci` ("E5",
 *  "pass") played on top. A move after two passes resumes play first, as the
 *  review tree does. Throws on a bad position or an illegal move. */
export function goCevalState(req: Pick<CevalRequest, 'initialFen' | 'movesUci'>): GoState {
  let state: GoState;
  if (req.initialFen) {
    const parsed = parseGoPosition(req.initialFen);
    if (!parsed.ok) throw new Error(`Invalid Go position: ${parsed.error}`);
    state = parsed.state;
  } else {
    state = createGoState({ size: 9 });
  }
  for (const uci of req.movesUci) {
    const move = parseGoMove(uci, state.size);
    if (!move) throw new Error(`Invalid Go move ${uci}`);
    if (state.phase === 'scoring') {
      const resumed = resumeGoPlay(state);
      if (resumed.ok) state = resumed.state;
    }
    const played = playGoMove(state, move);
    if (!played.ok) throw new Error(`Illegal Go move ${uci}: ${played.reason}`);
    state = played.state;
  }
  return state;
}

/** A win rate (0 to 1) as the panel's integer score: linear, 0 at even,
 *  +1000 a sure win, the same scale the stored KataGo analysis writes. */
export function goWinRateToCevalCp(winRate: number): number {
  const clamped = Math.max(0, Math.min(1, winRate));
  return Math.round((clamped * 2 - 1) * 1000);
}

const EMPTY: CevalUpdate = { depth: 0, seldepth: 0, nodes: 0, nps: 0, lines: [] };

/** One search of `state` at `playouts`, in the panel's update shape. No lines
 *  once both players have passed (the position is being counted). The score
 *  is the side to move's chance of winning after the search's best move. */
export function analyseGoForCeval(
  state: GoState,
  playouts: number,
  now: () => number = () => performance.now(),
): CevalUpdate {
  if (state.phase !== 'play') return EMPTY;
  const started = now();
  const decision = chooseGoMove(state, { level: 8, seed: GO_CEVAL_SEED, maxPlayouts: playouts });
  const elapsed = Math.max(1, now() - started);
  const searched = decision.info.playouts;
  const pv = decision.info.pv.length ? decision.info.pv : [decision.move];
  return {
    depth: pv.length,
    seldepth: pv.length,
    nodes: searched,
    nps: Math.round((searched * 1000) / elapsed),
    lines: [
      {
        multipv: 1,
        depth: pv.length,
        scoreCp: goWinRateToCevalCp(decision.info.winRate),
        mate: null,
        pvUci: pv.map((move) => formatGoMove(move, state.size)),
      },
    ],
  };
}
