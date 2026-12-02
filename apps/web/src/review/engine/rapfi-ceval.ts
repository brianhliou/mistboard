import { applyGomokuMove, parseGomokuMove } from '@mistboard/game';
import {
  parseRapfiOutput,
  RAPFI_WORKER_URL,
  type RapfiCandidate,
  type RapfiPosition,
  rapfiCommands,
} from '../../engine/rapfi.js';
import { rapfiPositionState } from '../../engine/rapfi-candidates.js';
import type {
  CevalEffort,
  CevalHandle,
  CevalLoadProgress,
  CevalRequest,
  CevalUpdate,
} from './ceval-types.js';
import { requestEffort } from './ceval-types.js';
import { RAPFI_DATA_BYTES } from './engine-net-bytes.js';

const BUDGETS: Record<Exclude<CevalEffort, 'infinite'>, { nodes: number; timeMs: number }> = {
  quick: { nodes: 5_000, timeMs: 1_000 },
  standard: { nodes: 20_000, timeMs: 2_000 },
  deep: { nodes: 100_000, timeMs: 3_000 },
  max: { nodes: 500_000, timeMs: 5_000 },
};

/** Gomoku's engine position dialect. Placement coordinates share the kernel's
 * a1 bottom-left orientation; JSON preserves a dealt root and its turn. */
export function rapfiCevalPosition(
  req: Pick<CevalRequest, 'initialFen' | 'movesUci'>,
): RapfiPosition {
  const root: RapfiPosition = req.initialFen ? JSON.parse(req.initialFen) : { turn: 1, stones: [] };
  if (!root || !Array.isArray(root.stones) || root.stones.some((stone) => !stone))
    throw new Error('Invalid Rapfi position');
  let state = rapfiPositionState(root);
  const stones = root.stones.map((stone) => ({ ...stone }));
  let turn = root.turn;
  for (const uci of req.movesUci) {
    const move = parseGomokuMove(uci);
    if (!move) throw new Error('Invalid Gomoku placement');
    const next = applyGomokuMove(state, move);
    if (next === state) throw new Error('Illegal Gomoku placement');
    stones.push({ x: uci.charCodeAt(0) - 97, y: Number(uci.slice(1)) - 1, player: turn });
    state = next;
    turn = turn === 1 ? 2 : 1;
  }
  return { turn, stones };
}

function budget(req: CevalRequest): { nodes: number; timeMs: number } {
  if (req.maxDepth !== undefined) {
    if (!Number.isSafeInteger(req.maxDepth) || req.maxDepth < 1)
      throw new Error('Invalid Rapfi depth effort');
    return BUDGETS[
      req.maxDepth <= 14
        ? 'quick'
        : req.maxDepth <= 18
          ? 'standard'
          : req.maxDepth <= 22
            ? 'deep'
            : 'max'
    ];
  }
  // Defend against programmatic infinite requests as well as hiding the UI endpoint.
  // A search time picks its effort's node and time budget, so a search stays
  // bounded (stopping a running Rapfi search reloads the worker).
  const effort = requestEffort(req);
  return BUDGETS[effort === 'infinite' ? 'max' : effort];
}

function updateFor(candidates: RapfiCandidate[]): CevalUpdate {
  const ranked = [...candidates].sort((a, b) => b.eval - a.eval || a.pvIndex - b.pvIndex);
  return {
    depth: Math.max(0, ...ranked.map((c) => c.depth)),
    seldepth: Math.max(0, ...ranked.map((c) => c.seldepth)),
    nodes: Math.max(0, ...ranked.map((c) => c.totalNodes)),
    nps:
      ranked.reduce((latest, c) => (c.totalNodes > latest.totalNodes ? c : latest), ranked[0])
        ?.speed ?? 0,
    lines: ranked.map((candidate, index) => {
      const forced = candidate.forcedFive;
      // Preserve Rapfi's winrate on the gauge's existing sigmoid(cp / 320).
      // These are display units, not chess pawns or a calibrated rating model.
      const p = Math.max(1e-6, Math.min(1 - 1e-6, candidate.winrate));
      const sign = forced?.result === 'loss' ? -1 : 1;
      return {
        multipv: index + 1,
        depth: candidate.depth,
        scoreCp: forced
          ? forced.plies === 0
            ? sign * 30000
            : null
          : Math.round(320 * Math.log(p / (1 - p))),
        mate: forced && forced.plies > 0 ? sign * Math.ceil(forced.plies / 2) : null,
        pvUci: candidate.pv.map(({ x, y }) => `${String.fromCharCode(97 + x)}${y + 1}`),
      };
    }),
  };
}

/** The engine's move with no score: what Rapfi gives for a position it does not
 * search (#1302). An off-board or occupied move yields no line. */
function moveOnly(move: { x: number; y: number }, position: RapfiPosition): CevalUpdate {
  const legal =
    move.x >= 0 &&
    move.x < 15 &&
    move.y >= 0 &&
    move.y < 15 &&
    !position.stones.some((s) => s.x === move.x && s.y === move.y);
  return {
    depth: 0,
    seldepth: 0,
    nodes: 0,
    nps: 0,
    lines: legal
      ? [
          {
            multipv: 1,
            depth: 0,
            scoreCp: null,
            mate: null,
            pvUci: [`${String.fromCharCode(97 + move.x)}${move.y + 1}`],
          },
        ]
      : [],
  };
}

/** The load fails after this long with no download progress (#1297): a slow
 * connection may take minutes over 40 MB, a dead one never sends a byte. */
export const RAPFI_LOAD_STALL_MS = 30_000;
/** After the download: compile the WASM, unpack the data and run the warm-up
 * search, which loads the net. No progress is reported while it runs. */
export const RAPFI_WARM_UP_MS = 60_000;

/** Rapfi sendCommand is synchronous inside its classic worker. Terminating that
 * worker is the only way to cancel a running search. A load is never
 * terminated by stop(): the next position reuses it (#1297). Each search owns
 * a generation; queued messages cannot cross positions. */
export class RapfiCeval implements CevalHandle {
  readonly variant = 'gomoku';
  readonly engineLabel = { kind: 'nnue', netBytes: RAPFI_DATA_BYTES } as const;
  private worker: Worker | null = null;
  private loading: Promise<void> | null = null;
  private cancelLoad: ((error: Error) => void) | null = null;
  private progressListeners = new Set<(progress: CevalLoadProgress) => void>();
  private receive: ((message: { type: string; line?: string; elapsedMs?: number }) => void) | null =
    null;
  private rejectSearch: ((error: Error) => void) | null = null;
  private loadTimer: ReturnType<typeof setTimeout> | undefined;
  private searchTimer: ReturnType<typeof setTimeout> | undefined;
  /** Commands were posted and their `done` has not arrived: the worker is busy. */
  private searching = false;
  private generation = 0;

  preload(onProgress?: (progress: CevalLoadProgress) => void): Promise<void> {
    if (!this.loading) this.loading = this.spawn();
    const loading = this.loading;
    if (!onProgress) return loading;
    this.progressListeners.add(onProgress);
    return loading.finally(() => this.progressListeners.delete(onProgress));
  }

  private spawn(): Promise<void> {
    const worker = new Worker(RAPFI_WORKER_URL);
    this.worker = worker;
    return new Promise<void>((resolve, reject) => {
      let ready = false;
      this.cancelLoad = reject;
      const watch = (ms: number) => {
        clearTimeout(this.loadTimer);
        this.loadTimer = setTimeout(
          () => this.fail(new Error('Rapfi initialization timed out')),
          ms,
        );
      };
      watch(RAPFI_LOAD_STALL_MS);
      worker.onmessage = ({ data }) => {
        if (this.worker !== worker || !data || typeof data !== 'object') return;
        if (data.type === 'error') this.fail(new Error(data.error ?? 'Rapfi worker failed'));
        else if (data.type === 'progress') {
          if (ready) return;
          watch(RAPFI_LOAD_STALL_MS);
          const progress = { loaded: Number(data.loaded) || 0, total: Number(data.total) || 0 };
          for (const listener of [...this.progressListeners]) listener(progress);
        } else if (data.type === 'warming') {
          if (!ready) watch(RAPFI_WARM_UP_MS);
        } else if (data.type === 'ready') {
          if (ready) return;
          ready = true;
          clearTimeout(this.loadTimer);
          this.cancelLoad = null;
          resolve();
        } else if (this.searching) this.receive?.(data);
      };
      worker.onerror = (event) => {
        if (this.worker === worker) this.fail(new Error(event.message));
      };
      worker.postMessage({ type: 'init' });
    });
  }

  async evaluate(req: CevalRequest): Promise<CevalUpdate> {
    // Invalidate before awaiting a preload: even a stopped initialization must
    // never start a delayed search when its ready message arrives.
    if (this.receive || this.rejectSearch) this.stop();
    const generation = ++this.generation;
    const position = rapfiCevalPosition(req);
    const count = req.multiPv ?? 3;
    const plan = rapfiCommands(position, { ...budget(req), candidateCount: count });
    // Snapshot caller-owned data before the first async boundary.
    const onUpdate = req.onUpdate;
    return new Promise<CevalUpdate>((resolve, reject) => {
      // Register before preload: failures and cancellation between ready and
      // the next microtask still belong to this request.
      this.rejectSearch = reject;
      const output: string[] = [];
      // Rapfi answers an empty board with the centre at once and prints no PV
      // (#1302): the bare `x,y` move line is then the whole analysis.
      let bestMove: { x: number; y: number } | null = null;
      let latest: CevalUpdate = updateFor([]);
      const legalCount = Math.min(count, 225 - position.stones.length);
      const validCandidates = () => {
        const seen = new Set<string>();
        return parseRapfiOutput(output)
          .filter((candidate) => {
            const key = `${candidate.move.x},${candidate.move.y}`;
            if (
              seen.has(key) ||
              position.stones.some((s) => s.x === candidate.move.x && s.y === candidate.move.y)
            )
              return false;
            seen.add(key);
            return true;
          })
          .slice(0, legalCount);
      };
      this.receive = (message) => {
        if (generation !== this.generation) return;
        if (message.type === 'line' && typeof message.line === 'string') {
          if (/^(ERROR|UNKNOWN)\b/.test(message.line)) {
            this.fail(new Error(message.line));
            return;
          }
          if (message.line.startsWith('INFO ')) output.push(message.line);
          const move = /^(\d+),(\d+)$/.exec(message.line);
          if (move) bestMove = { x: Number(move[1]), y: Number(move[2]) };
          if (message.line === 'INFO PV DONE') {
            const candidates = validCandidates();
            if (candidates.length === legalCount) {
              latest = updateFor(candidates);
              onUpdate?.(latest);
            }
          }
        } else if (message.type === 'done') {
          if (
            typeof message.elapsedMs !== 'number' ||
            !Number.isFinite(message.elapsedMs) ||
            message.elapsedMs < 0 ||
            message.elapsedMs > plan.timeMs + 250
          ) {
            this.fail(new Error('Rapfi search timed out'));
            return;
          }
          clearTimeout(this.searchTimer);
          this.searching = false;
          this.receive = null;
          this.rejectSearch = null;
          if (!latest.lines.length) latest = updateFor(validCandidates());
          if (!latest.lines.length && bestMove) latest = moveOnly(bestMove, position);
          if (!latest.lines.length) {
            reject(new Error('Rapfi returned no analysis'));
            return;
          }
          onUpdate?.(latest);
          resolve(latest);
        }
      };
      try {
        void this.preload()
          .then(() => {
            if (generation !== this.generation || !this.worker) return;
            this.searchTimer = setTimeout(
              () => this.fail(new Error('Rapfi search timed out')),
              plan.timeMs + 250,
            );
            this.searching = true;
            this.worker.postMessage({ type: 'commands', commands: plan.lines });
          })
          .catch((error: unknown) => {
            if (generation === this.generation)
              this.fail(error instanceof Error ? error : new Error(String(error)));
          });
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private fail(error: Error): void {
    ++this.generation;
    const reject = this.rejectSearch;
    const cancelLoad = this.cancelLoad;
    this.release();
    cancelLoad?.(error);
    reject?.(error);
  }

  private release(): void {
    clearTimeout(this.loadTimer);
    clearTimeout(this.searchTimer);
    if (this.worker) {
      this.worker.onmessage = null;
      this.worker.onerror = null;
      this.worker.terminate();
    }
    this.worker = null;
    this.loading = null;
    this.cancelLoad = null;
    this.receive = null;
    this.rejectSearch = null;
    this.searching = false;
  }

  /** Halt the current search. A running search can only be cancelled by
   * terminating its worker; a search still waiting on the load is dropped and
   * the load carries on, so the next position does not download again. */
  stop(): void {
    ++this.generation;
    if (this.searching) {
      this.release();
      return;
    }
    clearTimeout(this.searchTimer);
    this.receive = null;
    this.rejectSearch = null;
  }

  dispose(): void {
    ++this.generation;
    const cancelLoad = this.cancelLoad;
    this.release();
    this.progressListeners.clear();
    cancelLoad?.(new DOMException('Rapfi stopped', 'AbortError'));
  }
}
