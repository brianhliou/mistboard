// Monthly video refresh: runs both videos:mine sweeps and comments the NEW
// candidates on one standing issue, so the library keeps growing without a
// session remembering to look.
//
//   node scripts/videos-refresh.mjs --repo OWNER/REPO --issue N
//   node scripts/videos-refresh.mjs --repo OWNER/REPO --issue N --dry-run
//
// "New" means not in the catalogue, not declined (videos:mine drops both) and
// not linked in any earlier comment on the issue. The issue is the record of
// what was reported, so there is no local state file to lose or drift. A month
// with no new candidates posts nothing. A sweep that fails posts one line
// saying so: a job that fails in silence reads the same as a quiet month.
//
// Run by launchd on the 1st of each month from the root checkout (main), so
// "catalogued" is what production serves. Needs `gh` signed in.

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PER_SHELF = 25;

const youtubeUrl = (id) => `https://www.youtube.com/watch?v=${id}`;
const bilibiliUrl = (bvid) => `https://www.bilibili.com/video/${bvid}`;

/** Every YouTube id and Bilibili bvid linked in earlier comments. */
export function reportedIds(bodies) {
  const ids = new Set();
  for (const body of bodies) {
    for (const m of body.matchAll(/youtube\.com\/watch\?v=([\w-]{11})/g)) ids.add(m[1]);
    for (const m of body.matchAll(/bilibili\.com\/video\/(BV[0-9A-Za-z]{10})/g)) ids.add(m[1]);
  }
  return ids;
}

/** Candidates from one sweep that no earlier comment has linked. */
export function newCandidates(candidates, reported) {
  return candidates.filter((row) => !reported.has(row.bvid ?? row.id));
}

function formatViews(views) {
  if (views >= 1e6) return `${(views / 1e6).toFixed(1)}M`;
  if (views >= 1e3) return `${Math.round(views / 1e3)}k`;
  return String(views ?? '?');
}

function line(row) {
  const url = row.bvid ? bilibiliUrl(row.bvid) : youtubeUrl(row.id);
  const title = row.title.replace(/[[\]]/g, '');
  const minutes = row.durationMinutes == null ? '?' : row.durationMinutes;
  const fresh = row.newChannel ? ' · new channel' : '';
  return `- [${title}](${url}) · ${row.author} · ${minutes} min · ${formatViews(row.views)} views${fresh}`;
}

/** The comment body, or null when no shelf has a new candidate. */
export function renderComment(shelves, date, limit = PER_SHELF) {
  const parts = [];
  let total = 0;
  for (const { label, rows } of shelves) {
    if (rows.length === 0) continue;
    total += rows.length;
    const shown = rows.slice(0, limit).map(line);
    const more = rows.length > limit ? [`- and ${rows.length - limit} more below the cut`] : [];
    parts.push(`### ${label} (${rows.length})`, '', ...shown, ...more, '');
  }
  if (total === 0) return null;
  return [
    `## Video candidates, ${date}`,
    '',
    `${total} new since the last comment, each list ranked by views per day. ` +
      'To add one, tag it into `apps/web/src/videos-data.ts`; to cut one for good, ' +
      '`npm run videos:mine -- --reject <id>`.',
    '',
    ...parts,
  ].join('\n');
}

export function renderFailure(date, what) {
  return `## Video candidates, ${date}\n\nThe sweep failed, so nothing was proposed this month: ${what}`;
}

function sweep(args, jsonPath) {
  const run = spawnSync(
    process.execPath,
    [join(HERE, 'videos-mine.mjs'), ...args, '--json', jsonPath],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  if (run.status !== 0) {
    const last = `${run.stderr}`.trim().split('\n').pop() || `exit ${run.status}`;
    throw new Error(`videos:mine ${args.join(' ') || '(youtube)'}: ${last}`);
  }
}

function gh(args, input) {
  return execFileSync('gh', args, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] });
}

async function main(argv = process.argv.slice(2)) {
  const flag = (name) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const repo = flag('repo');
  const issue = flag('issue');
  const dryRun = argv.includes('--dry-run');
  if (!repo || !issue)
    throw new Error('usage: videos-refresh.mjs --repo OWNER/REPO --issue N [--dry-run]');
  const date = new Date().toISOString().slice(0, 10);

  const bodies = JSON.parse(
    gh([
      'api',
      `repos/${repo}/issues/${issue}/comments`,
      '--paginate',
      '--jq',
      '[.[].body]',
    ]).replace(/\]\s*\[/g, ','),
  );
  const reported = reportedIds(bodies);

  let body;
  try {
    const dir = mkdtempSync(join(tmpdir(), 'videos-refresh-'));
    sweep([], join(dir, 'yt.json'));
    sweep(['--source', 'bilibili'], join(dir, 'bb.json'));
    const read = (name) => JSON.parse(readFileSync(join(dir, name), 'utf8')).candidates;
    body = renderComment(
      [
        { label: 'Bilibili (mainland shelf)', rows: newCandidates(read('bb.json'), reported) },
        { label: 'YouTube, English', rows: newCandidates(read('yt.en.json'), reported) },
        { label: 'YouTube, Chinese', rows: newCandidates(read('yt.zh.json'), reported) },
      ],
      date,
    );
  } catch (error) {
    body = renderFailure(date, error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }

  if (body === null) {
    console.log(`${date}: no new video candidates; nothing posted`);
    return;
  }
  if (dryRun) {
    console.log(body);
    return;
  }
  gh(['issue', 'comment', issue, '--repo', repo, '--body-file', '-'], body);
  console.log(`${date}: commented on ${repo}#${issue}`);
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
