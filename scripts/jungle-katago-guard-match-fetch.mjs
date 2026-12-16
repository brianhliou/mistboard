// Pull the Modal games of the KataGo guard match into the local results file.
//
// The Modal run (mistboard-engine lab/modal_jungle_katago_guard.py) writes one
// games/game-<i>.json per finished game to the Volume jungle-katago-guard-match,
// each a jungle-katago-guard-match.mjs row plus "source": "modal". This appends
// every game not already in the results file (by game index), prints the run's
// status.json (games done and running, committed spend), then the tally.
//
//   node scripts/jungle-katago-guard-match-fetch.mjs [results.jsonl]
//
// Default results file: docs-private/engine-track/jungle-katago-guard-match-2026-12-16/results.jsonl
// in the main checkout. Needs the modal CLI logged in to the workspace.

import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const VOLUME = 'jungle-katago-guard-match';
const results = resolve(
  process.argv[2] ??
    join(
      homedir(),
      'projects/mistboard/docs-private/engine-track/jungle-katago-guard-match-2026-12-16/results.jsonl',
    ),
);

const have = new Set();
if (existsSync(results)) {
  for (const line of readFileSync(results, 'utf8').split('\n')) {
    if (line.trim()) have.add(JSON.parse(line).game);
  }
}

const tmp = mkdtempSync(join(tmpdir(), 'katago-guard-'));
try {
  execFileSync('modal', ['volume', 'get', VOLUME, 'status.json', tmp], { stdio: 'ignore' });
  console.log(readFileSync(join(tmp, 'status.json'), 'utf8'));
} catch {
  console.log('(no status.json on the volume yet)');
}

let added = 0;
try {
  execFileSync('modal', ['volume', 'get', VOLUME, 'games', tmp], { stdio: 'ignore' });
  const dir = existsSync(join(tmp, 'games')) ? join(tmp, 'games') : tmp;
  const rows = readdirSync(dir)
    .filter((f) => /^game-\d+\.json$/.test(f))
    .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')))
    .sort((a, b) => a.game - b.game);
  for (const row of rows) {
    if (have.has(row.game)) continue;
    appendFileSync(results, `${JSON.stringify(row)}\n`);
    have.add(row.game);
    added += 1;
  }
} catch {
  console.log('(no games on the volume yet)');
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log(`added ${added} Modal games; ${have.size} games in ${results}\n`);

const summary = join(
  dirname(fileURLToPath(import.meta.url)),
  'jungle-katago-guard-match-summary.mjs',
);
execFileSync(process.execPath, [summary, results], { stdio: 'inherit' });
