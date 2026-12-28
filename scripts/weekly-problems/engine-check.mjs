/**
 * Second opinion on the weekly problems from a local Pikafish, at the root.
 *
 * The exact solver proves a listed position; this catches a position that is
 * wrong in a way a proof of itself cannot show (a mis-set side to move, a
 * corrupt record where Red is losing). Run by hand after editing the list:
 *
 *   MISTBOARD_PIKAFISH_XIANGQI_PATH=<binary> MISTBOARD_PIKAFISH_XIANGQI_NET=<net> \
 *     node scripts/weekly-problems/engine-check.mjs [--write]
 *
 * One thread. `--write` records each verdict in the data file.
 */
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const FILE = fileURLToPath(new URL('../data/weekly-problems.json', import.meta.url));
const NODES = 2_000_000;
const LINES = 3;

const bin = process.env.MISTBOARD_PIKAFISH_XIANGQI_PATH;
const net = process.env.MISTBOARD_PIKAFISH_XIANGQI_NET;
if (!bin || !net) throw new Error('set MISTBOARD_PIKAFISH_XIANGQI_PATH and _NET');

const engine = spawn(bin, [], { cwd: dirname(bin) });
const output = readline.createInterface({ input: engine.stdout })[Symbol.asyncIterator]();
const send = (line) => engine.stdin.write(`${line}\n`);
async function until(prefix) {
  const lines = [];
  for (;;) {
    const { value, done } = await output.next();
    if (done) throw new Error('the engine exited');
    lines.push(value);
    if (value.startsWith(prefix)) return lines;
  }
}

/** The engine counts ranks from 0, the studies from 1. */
const siteMove = (uci) => uci.replace(/([a-i])(\d)/g, (_, f, r) => `${f}${Number(r) + 1}`);

send('uci');
await until('uciok');
for (const [name, value] of [
  ['Threads', 1],
  ['Hash', 128],
  ['EvalFile', net],
  ['MultiPV', LINES],
]) {
  send(`setoption name ${name} value ${value}`);
}

const data = JSON.parse(readFileSync(FILE, 'utf8'));
let bad = 0;
for (const problem of data.problems) {
  send('ucinewgame');
  send(`position fen ${problem.fen.replace(/ r /, ' w ')}`);
  send(`go nodes ${NODES}`);
  const best = new Map();
  for (const line of await until('bestmove')) {
    const m = / multipv (\d+) score (mate|cp) (-?\d+) .* pv (\S+)/.exec(line);
    if (m && !/bound/.test(line)) {
      best.set(Number(m[1]), { move: siteMove(m[4]), [m[2]]: Number(m[3]) });
    }
  }
  const [first, second] = [best.get(1), best.get(2)];
  const agrees =
    first?.move === problem.solution[0] &&
    first?.mate === problem.mateIn &&
    !(second?.mate > 0 && second.mate <= problem.mateIn);
  if (!agrees) bad += 1;
  console.log(agrees ? 'ok  ' : 'BAD ', problem.id, JSON.stringify(first), JSON.stringify(second));
  problem.verification.engine = {
    engine: `Pikafish, net ${basename(net)}, ${NODES} nodes, one thread`,
    best: first,
    second: second ?? null,
    agrees,
  };
}
engine.kill();
if (process.argv.includes('--write')) writeFileSync(FILE, `${JSON.stringify(data, null, 2)}\n`);
process.exit(bad ? 1 : 0);
