// Pull the Modal games of the KataGo guard match into the local results files.
//
// The Modal run (mistboard-engine lab/modal_jungle_katago_guard.py) writes one
// <run>/games/game-<i>.json per finished game to the Volume
// jungle-katago-guard-match, each a jungle-katago-guard-match.mjs row plus
// "source": "modal". This prints the coordinator's status.json (games done and
// running, actual and projected spend), appends every game of each run not
// already in that run's results file (by game index), then prints each tally.
//
//   node scripts/jungle-katago-guard-match-fetch.mjs [results dir]
//
// Runs and files (in the results dir, default
// docs-private/engine-track/jungle-katago-guard-match-2026-12-16 in the main
// checkout): guard2-v1000 -> results-guard2.jsonl, guard2-v150 ->
// results-guard2-v150.jsonl, guard3-v150 -> results-guard3-v150.jsonl,
// guard5-v150 (the engine scores repetition itself, #1452) ->
// results-guard5-v150.jsonl. results.jsonl (the 14 pre-fix local games) is
// never touched. Needs the modal CLI logged in to the workspace.

import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const VOLUME = 'jungle-katago-guard-match';
const RUNS = {
  'guard2-v1000': 'results-guard2.jsonl',
  'guard2-v150': 'results-guard2-v150.jsonl',
  'guard3-v150': 'results-guard3-v150.jsonl',
  'guard5-v150': 'results-guard5-v150.jsonl',
};
const outDir = resolve(
  process.argv[2] ??
    join(
      homedir(),
      'projects/mistboard/docs-private/engine-track/jungle-katago-guard-match-2026-12-16',
    ),
);
const summary = join(
  dirname(fileURLToPath(import.meta.url)),
  'jungle-katago-guard-match-summary.mjs',
);

const tmp = mkdtempSync(join(tmpdir(), 'katago-guard-'));
try {
  try {
    execFileSync('modal', ['volume', 'get', VOLUME, 'status.json', tmp], { stdio: 'ignore' });
    console.log(readFileSync(join(tmp, 'status.json'), 'utf8'));
  } catch {
    console.log('(no status.json on the volume yet)');
  }

  for (const [run, file] of Object.entries(RUNS)) {
    const results = join(outDir, file);
    const have = new Set();
    if (existsSync(results)) {
      for (const line of readFileSync(results, 'utf8').split('\n')) {
        if (line.trim()) have.add(JSON.parse(line).game);
      }
    }
    let added = 0;
    try {
      // `modal volume get VOL <run>/games <dir>` lands the files under <dir>/games,
      // so each run gets its own directory.
      const runTmp = join(tmp, run);
      mkdirSync(runTmp);
      execFileSync('modal', ['volume', 'get', VOLUME, `${run}/games`, runTmp], {
        stdio: 'ignore',
      });
      const dir = [join(runTmp, 'games'), join(runTmp, run, 'games')].find((d) => existsSync(d));
      const rows = dir
        ? readdirSync(dir)
            .filter((f) => /^game-\d+\.json$/.test(f))
            .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')))
            .sort((a, b) => a.game - b.game)
        : [];
      for (const row of rows) {
        if (have.has(row.game)) continue;
        appendFileSync(results, `${JSON.stringify(row)}\n`);
        have.add(row.game);
        added += 1;
      }
    } catch {
      // No game of this run has finished yet.
    }
    console.log(`${run}: added ${added} Modal games; ${have.size} games in ${results}`);
    if (have.size) execFileSync(process.execPath, [summary, results], { stdio: 'inherit' });
    console.log('');
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
