// KataGo-AnimalChess vs MistyJungle again, through the served KataGo path with
// its repetition guard (agent/jungle-katago-history, 81fdb8a43).
//
// The 2026-09-21 match (82-0-118, mistboard-engine/lab/jungle-katago-2026-09-21/,
// harness scripts/variant-lab/jungle-katago-match.ts) drove KataGo over GTP
// directly, so KataGo never knew a third occurrence draws. This rerun keeps that
// match's settings and changes only the KataGo move: it comes from
// katagoJungleMove (apps/server/src/jungle-katago-engine.ts) with the game state,
// so the guard applies.
//
//   Same:  start position every game, colours alternate (KataGo red when the
//          game index is even), MistyJungle 0.0.6 at `go nodes 5000000
//          movetime 60000` fed `position fen ... reps ...`, KataGo at 1,000
//          visits, the mistboard kernel as referee, 600-ply cap, an illegal or
//          absent proposal forfeits.
//   Moved: KataGo runs the seat's per-move exchange (clear_board, clear_cache,
//          the repetition rule, setfen of the position after the last capture,
//          a `play` per stage since, two kata-genmove_analyze stages; #1452
//          needs a binary built with katago-jungle.patch) rather than a
//          game-long GTP session with tree reuse; maxTime per stage is set from
//          --movetime-cap (default 121 s, so ~60 s a stage and the visit
//          budget binds, as in the original, which had no time cap).
//
// Usage (from this worktree; env picks the binaries, see the report):
//   MISTBOARD_KATAGO_JUNGLE_CONFIG_PATH=... npx tsx scripts/jungle-katago-guard-match.mjs \
//     --misty <jungle-engine 0.0.6> --from 0 --to 200 --streams 4 --stream 0 --out results.jsonl
//
// A stream plays the indices i in [from, to) with i % streams === stream, so
// several processes can share one results file (one appended line per game, a
// rerun skips indices already present).

import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  applyJungleMove,
  createInitialJungleState,
  engineUciToJungleMove,
  getJungleLegalMoves,
  isJungleLegalMove,
  jungleMoveToEngineUci,
  jungleRepSeedFens,
  jungleStateToEngineFen,
} from '@mistboard/game';
import {
  closeKatagoJungleSession,
  katagoJungleMove,
} from '../apps/server/src/jungle-katago-engine.ts';

function parseArgs(argv) {
  const args = {
    misty: '',
    nodes: 5_000_000,
    visits: 1000,
    movetimeCap: 121_000,
    from: 0,
    to: 200,
    streams: 1,
    stream: 0,
    maxPlies: 600,
    out: '',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => argv[++i] ?? '';
    if (a === '--misty') args.misty = next();
    else if (a === '--nodes') args.nodes = Number(next());
    else if (a === '--visits') args.visits = Number(next());
    else if (a === '--movetime-cap') args.movetimeCap = Number(next());
    else if (a === '--from') args.from = Number(next());
    else if (a === '--to') args.to = Number(next());
    else if (a === '--streams') args.streams = Number(next());
    else if (a === '--stream') args.stream = Number(next());
    else if (a === '--max-plies') args.maxPlies = Number(next());
    else if (a === '--out') args.out = next();
    else throw new Error(`unknown arg ${a}`);
  }
  if (!args.misty || !args.out) throw new Error('--misty and --out are required');
  return args;
}

class Misty {
  #proc;
  #buf = '';
  #waiter = null;
  constructor(binary) {
    this.#proc = spawn(binary, [], { stdio: ['pipe', 'pipe', 'inherit'] });
    this.#proc.stdout.setEncoding('utf8');
    this.#proc.stdout.on('data', (chunk) => {
      this.#buf += chunk;
      let nl = this.#buf.indexOf('\n');
      while (nl >= 0) {
        const line = this.#buf.slice(0, nl).replace(/\r$/, '');
        this.#buf = this.#buf.slice(nl + 1);
        const w = this.#waiter;
        if (w) {
          w.lines.push(line);
          if (w.done(line)) {
            this.#waiter = null;
            w.resolve(w.lines);
          }
        }
        nl = this.#buf.indexOf('\n');
      }
    });
  }
  #request(cmds, done) {
    return new Promise((res) => {
      this.#waiter = { done, resolve: res, lines: [] };
      for (const cmd of cmds) this.#proc.stdin.write(`${cmd}\n`);
    });
  }
  async init() {
    const lines = await this.#request(['uci'], (l) => l === 'uciok');
    return lines.find((l) => l.startsWith('id name'))?.slice(8) ?? 'MistyJungle';
  }
  async newGame() {
    await this.#request(['ucinewgame', 'isready'], (l) => l === 'readyok');
  }
  async bestMove(state, history, nodes) {
    const reps = jungleRepSeedFens(history);
    const pos = `position fen ${jungleStateToEngineFen(state)}${reps.length ? ` reps ${reps.join(';')}` : ''}`;
    const lines = await this.#request([pos, `go nodes ${nodes} movetime 60000`], (l) =>
      l.startsWith('bestmove'),
    );
    const bm = lines.find((l) => l.startsWith('bestmove')).split(/\s+/)[1];
    return engineUciToJungleMove(bm);
  }
  quit() {
    this.#proc.stdin.write('quit\n');
    this.#proc.stdin.end();
  }
}

async function katagoMove(state, history, mover, args) {
  const fen = jungleStateToEngineFen(state);
  // The game so far: the engine replays it since the last capture (#1452).
  const opts = { visits: args.visits, movetimeCapMs: args.movetimeCap, state, history };
  try {
    return await katagoJungleMove(fen, mover, opts);
  } catch (err) {
    // A timeout or dead process: the session killed it; one retry on a fresh one.
    console.error(`katago move failed (${err.message}); retrying once`);
    return await katagoJungleMove(fen, mover, opts);
  }
}

async function playGame(index, misty, args) {
  const red = index % 2 === 0 ? 'katago' : 'misty';
  const black = red === 'katago' ? 'misty' : 'katago';
  const seatOf = (c) => (c === 'red' ? red : black);
  let state = createInitialJungleState(`katago-guard-match-${index}`);
  const history = [state];
  const moves = [];
  const guard = [];
  let katagoMoves = 0;
  let katagoMs = 0;
  const t0 = Date.now();
  await misty.newGame();
  let reason = '';
  let result = 'draw';
  while (state.status.type === 'playing') {
    const mover = state.status.turn;
    const seat = seatOf(mover);
    let move;
    if (seat === 'katago') {
      const r = await katagoMove(state, history, mover, args);
      katagoMoves += 1;
      katagoMs += r.elapsedMs;
      if (r.repetition) {
        guard.push({ ply: moves.length, ...r.repetition, played: r.best, winChance: r.winChance });
      }
      move = r.best ? engineUciToJungleMove(r.best) : null;
    } else {
      move = await misty.bestMove(state, history, args.nodes);
    }
    if (!move || !isJungleLegalMove(state, move)) {
      result = mover === 'red' ? 'black' : 'red';
      reason = `${seat} proposed ${move ? jungleMoveToEngineUci(move) : 'nothing'}: illegal (${getJungleLegalMoves(state).length} legal)`;
      break;
    }
    const next = applyJungleMove(state, move);
    if (!next) throw new Error('kernel refused a move it called legal');
    state = next;
    history.push(state);
    moves.push(jungleMoveToEngineUci(move));
    if (state.status.type === 'playing' && moves.length >= args.maxPlies) {
      reason = `max plies ${args.maxPlies}`;
      break;
    }
  }
  if (state.status.type === 'finished') {
    result = state.status.winner ?? 'draw';
    reason = state.status.reason ?? 'finished';
  }
  const winner = result === 'draw' ? null : seatOf(result);
  return {
    game: index,
    red,
    black,
    result,
    reason,
    winner,
    plies: moves.length,
    moves,
    guardFired: guard.length,
    guard,
    katagoMoves,
    katagoSecPerMove: katagoMoves ? Math.round(katagoMs / katagoMoves) / 1000 : null,
    seconds: Math.round((Date.now() - t0) / 100) / 10,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const outPath = resolve(args.out);
  mkdirSync(dirname(outPath), { recursive: true });
  const done = new Set();
  if (existsSync(outPath)) {
    for (const line of readFileSync(outPath, 'utf8').split('\n')) {
      if (line.trim()) done.add(JSON.parse(line).game);
    }
  }
  const misty = new Misty(resolve(args.misty));
  console.log(
    `misty: ${await misty.init()} (go nodes ${args.nodes}) | katago ${args.visits} visits, cap ${args.movetimeCap} ms | stream ${args.stream}/${args.streams} games [${args.from},${args.to}) | out ${outPath}`,
  );
  for (let i = args.from; i < args.to; i += 1) {
    if (done.has(i) || i % args.streams !== args.stream) continue;
    const rec = await playGame(i, misty, args);
    appendFileSync(outPath, `${JSON.stringify(rec)}\n`);
    console.log(
      `game ${i} red=${rec.red} ${rec.result} (${rec.reason}, ${rec.plies} plies, guard ${rec.guardFired}, ${rec.seconds}s, katago ${rec.katagoSecPerMove}s/move)`,
    );
  }
  misty.quit();
  closeKatagoJungleSession();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
