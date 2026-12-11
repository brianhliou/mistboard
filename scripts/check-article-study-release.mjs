#!/usr/bin/env node
// Check that the studies of every scheduled article turn public with it.
//
//   npm run prod:db -- --read-only node scripts/check-article-study-release.mjs
//   DATABASE_URL=... npm run studies:check-release            # any other database
//   ... -- --refs <file>    # skip the extraction step
//   ... -- --json           # verdicts as JSON on stdout
//
// The workflow. A study an article embeds is made before the article goes live,
// and a public study shows at once in the homepage's "Latest studies". So make
// it with `npm run study:edit` as unlisted with a `releaseAt` equal to the
// article's moment (its publishedAt at 16:00 UTC, articles/publish-time.ts): the
// embed works from the start, and the study turns public as the article does,
// with no job to run. Moving an article's date means moving `releaseAt` too,
// and this check is what notices when someone forgot.
//
// It reads the database, not the API, because a release time is never public. It
// writes nothing. For each article with status published and a moment ahead of
// now, it takes the studies any served version embeds or links, and fails on one
// that is public already, unlisted with no release time, released at another
// moment, private, or missing. Only studies owned by @mistboard and made in the
// 60 days before the article count, so a link to an old public study is fine, and
// so is a study an already live article uses. Rules: lib/article-study-release.mjs.
//
// Known limit: a recent @mistboard study that was published on its own and is
// then linked from a scheduled article is reported as public early.
//
// Exit 0 ok, 1 a study out of step, 2 could not check. Not wired into
// release:prod or CI.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import pg from 'pg';
import {
  FAILING_RELEASE_VERDICTS,
  judgeStudyReleases,
  scheduledStudies,
} from './lib/article-study-release.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Run the web test that walks the served articles and writes their study ids. */
function extractRefs() {
  const dir = mkdtempSync(join(tmpdir(), 'article-study-refs-'));
  const out = join(dir, 'refs.json');
  // The extractor is a test run; it gets no route to the database under check.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(PG|DATABASE_)/.test(key)),
  );
  try {
    const result = spawnSync(
      'npm',
      [
        'run',
        'test:unit',
        '--workspace',
        '@mistboard/web',
        '--',
        'src/article-study-embeds-dump.test.ts',
      ],
      { cwd: repoRoot, encoding: 'utf8', env: { ...env, ARTICLE_STUDY_REFS_OUT: out } },
    );
    if (result.status !== 0) {
      process.stderr.write(result.stdout ?? '');
      process.stderr.write(result.stderr ?? '');
      throw new Error(`article study extraction failed (exit ${result.status})`);
    }
    return JSON.parse(readFileSync(out, 'utf8'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The stored row of each study, keyed by id; an id with no row is left out. */
async function readStudies(databaseUrl, ids) {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const { rows } = await client.query(
      `SELECT s.id, s.name, s.visibility, s.release_at, s.created_at, u.handle
         FROM studies s JOIN users u ON u.id = s.owner_id
        WHERE s.id = ANY($1::text[])`,
      [ids],
    );
    return Object.fromEntries(
      rows.map((row) => [
        row.id,
        {
          owner: row.handle,
          name: row.name,
          visibility: row.visibility,
          releaseAt: row.release_at,
          createdAt: row.created_at,
        },
      ]),
    );
  } finally {
    await client.end();
  }
}

async function main() {
  const { values } = parseArgs({
    options: { refs: { type: 'string' }, json: { type: 'boolean', default: false } },
  });
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error(
      'DATABASE_URL is not set. For production, run this through the tunnel:\n' +
        '  npm run prod:db -- --read-only node scripts/check-article-study-release.mjs',
    );
  }
  const articles = values.refs ? JSON.parse(readFileSync(values.refs, 'utf8')) : extractRefs();
  if (!Array.isArray(articles) || articles.length === 0) {
    throw new Error('no published articles found, so nothing was checked');
  }
  const now = Date.now();
  const ids = scheduledStudies(articles, now).map((s) => s.studyId);
  const verdicts = judgeStudyReleases(articles, await readStudies(databaseUrl, ids), now);
  const failing = verdicts.filter((v) => FAILING_RELEASE_VERDICTS.has(v.verdict));

  if (values.json) {
    process.stdout.write(`${JSON.stringify(verdicts, null, 1)}\n`);
  } else {
    const scheduled = articles.filter((a) => a.liveAt !== null && Date.parse(a.liveAt) > now);
    const count = (kind) => verdicts.filter((v) => v.verdict === kind).length;
    console.log(
      `${scheduled.length} scheduled articles, ${verdicts.length} studies: ` +
        `${count('ok')} ok, ${count('out-of-scope')} out of scope, ${failing.length} failing`,
    );
    for (const v of failing) {
      const name = v.name ? ` "${v.name}"` : '';
      console.log(
        `  ${v.verdict}  ${v.slug} (live ${v.liveAt})  study ${v.studyId}${name}: ${v.why}`,
      );
    }
  }
  return failing.length > 0 ? 1 : 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 2;
  },
);
