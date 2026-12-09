#!/usr/bin/env node
// Write a games jsonl of N games split equally across rungs, plus the
// classification rows for exactly those games (lib/games.mjs says why equal).
//
//   node scripts/aws-mine/sample.mjs --games <local-games.jsonl> \
//     --classification <game-classifications.jsonl> --rungs 4-10 --total 1000 \
//     --out <dir> [--seed 1]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from './lib/config.mjs';
import { eligibleGames, parseRungs, stratifiedSample } from './lib/games.mjs';

const args = parseArgs(process.argv.slice(2));
for (const name of ['games', 'classification', 'rungs', 'total', 'out'])
  if (!args[name]) throw new Error(`--${name} is required`);
const rungs = parseRungs(args.rungs);
const eligible = eligibleGames({
  gamesFile: resolve(args.games),
  classificationFile: resolve(args.classification),
  rungs,
});
const { games, counts } = stratifiedSample(eligible, {
  total: Number(args.total),
  seed: Number(args.seed ?? 1),
});
const ids = new Set(games.map((g) => g.id));
const classification = readFileSync(resolve(args.classification), 'utf8')
  .split('\n')
  .filter(
    (line) => line.trim() && ids.has(JSON.parse(line).id) && JSON.parse(line).source === 'dpxq',
  );
const out = resolve(args.out);
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'games.jsonl'), games.map((g) => `${g.line}\n`).join(''));
writeFileSync(join(out, 'classification.jsonl'), classification.map((l) => `${l}\n`).join(''));
const summary = {
  total: games.length,
  rungs: args.rungs,
  seed: Number(args.seed ?? 1),
  perRung: counts,
  eligiblePerRung: Object.fromEntries(
    [...rungs].map((r) => [r, eligible.filter((g) => g.rung === r).length]),
  ),
  sources: { games: resolve(args.games), classification: resolve(args.classification) },
};
writeFileSync(join(out, 'sample.json'), `${JSON.stringify(summary, null, 2)}\n`);
console.log(JSON.stringify(summary));
