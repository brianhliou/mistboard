// Tally a jungle-katago-guard-match.mjs results file: KataGo W/L/D and score,
// by colour, draws by end reason, and how often the repetition guard fired.
//
//   node scripts/jungle-katago-guard-match-summary.mjs <results.jsonl>

import { readFileSync } from 'node:fs';

const path = process.argv[2];
if (!path) throw new Error('usage: jungle-katago-guard-match-summary.mjs <results.jsonl>');
const rows = readFileSync(path, 'utf8')
  .split('\n')
  .filter((l) => l.trim())
  .map((l) => JSON.parse(l));

const tally = (rs) => {
  const w = rs.filter((r) => r.winner === 'katago').length;
  const l = rs.filter((r) => r.winner === 'misty').length;
  const d = rs.length - w - l;
  const score = rs.length ? (w + d / 2) / rs.length : 0;
  return `${w}W-${l}L-${d}D of ${rs.length}, KataGo score ${score.toFixed(3)}`;
};
const count = (items) => {
  const m = new Map();
  for (const x of items) m.set(x, (m.get(x) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
};

console.log(`KataGo v Misty: ${tally(rows)}`);
console.log(`  KataGo red:   ${tally(rows.filter((r) => r.red === 'katago'))}`);
console.log(`  KataGo black: ${tally(rows.filter((r) => r.black === 'katago'))}`);
console.log('Ends:');
for (const [reason, n] of count(rows.map((r) => `${r.winner ?? 'draw'} by ${r.reason}`))) {
  console.log(`  ${n}  ${reason}`);
}
const fired = rows.filter((r) => r.guardFired > 0);
const events = rows.flatMap((r) => r.guard ?? []);
console.log(
  `Guard: fired in ${fired.length} of ${rows.length} games, ${events.length} times ` +
    `(${count(events.map((e) => e.outcome))
      .map(([o, n]) => `${o} ${n}`)
      .join(', ')})`,
);
console.log(`  games where it fired: ${tally(fired)}`);
console.log(`  games where it did not: ${tally(rows.filter((r) => !(r.guardFired > 0)))}`);
const secs = rows.map((r) => r.seconds).sort((a, b) => a - b);
const plies = rows.map((r) => r.plies).sort((a, b) => a - b);
if (rows.length) {
  console.log(
    `Median plies ${plies[Math.floor(plies.length / 2)]}, median game ${Math.round(secs[Math.floor(secs.length / 2)])} s`,
  );
}
