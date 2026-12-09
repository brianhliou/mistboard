import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PLAYER_TITLES } from './persistence-titles.js';

// The title vocabulary, pinned. The xiangqi half is the WXF ladder X-prefixed;
// every title outside it is listed here on purpose with the reason, so a new
// one needs a line in this table, not only an entry in the list. 'xnm'
// ("Xiangqi National Master") matched no WXF title and was renamed to 'xfm'
// (decided 2026-12-08, migration 223).
const WXF_TITLES: Record<string, string> = {
  xgm: 'WXF International Grandmaster (IGM)',
  xim: 'WXF International Master (IM)',
  xfm: 'WXF Federation Master (FM)',
};
const DELIBERATE_NON_WXF_XIANGQI_TITLES: Record<string, string> = {
  xwgm: "women's grandmaster grade; not on the WXF list we encode",
  xwim: "women's master grade; not on the WXF list we encode",
};
const FIDE_TITLES = ['gm', 'im', 'fm', 'cm', 'wgm', 'wim', 'wfm', 'wcm'];
const RETIRED_TITLES = ['xnm'];

// Both checkouts run this: tsx from src/, node from dist/; each sits one level
// under apps/server.
const serverRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(serverRoot, '../..');

test('player titles are the WXF ladder, the documented extras and FIDE', () => {
  assert.deepEqual(
    [...PLAYER_TITLES],
    [...Object.keys(WXF_TITLES), ...Object.keys(DELIBERATE_NON_WXF_XIANGQI_TITLES), ...FIDE_TITLES],
  );
  for (const retired of RETIRED_TITLES) {
    assert.equal((PLAYER_TITLES as readonly string[]).includes(retired), false, retired);
  }
});

// The newest migration that sets users_title_check holds the live CHECK lists.
function latestTitleCheckMigration(): { name: string; sql: string } {
  const dir = join(serverRoot, 'migrations');
  const name = readdirSync(dir)
    .filter((file) => file.endsWith('.sql'))
    .sort()
    .filter((file) =>
      /ADD CONSTRAINT users_title_check/.test(readFileSync(join(dir, file), 'utf8')),
    )
    .at(-1);
  assert.ok(name, 'no migration sets users_title_check');
  return { name, sql: readFileSync(join(dir, name), 'utf8') };
}

function quotedList(source: string): string[] {
  return [...source.matchAll(/'([a-z]+)'/g)].map((match) => match[1]!);
}

test('the database CHECK lists and the web mirror match the server vocabulary', () => {
  const { name, sql } = latestTitleCheckMigration();
  const checks = [...sql.matchAll(/ADD CONSTRAINT (\w+_title_check) CHECK \(([\s\S]*?)\n\);/g)];
  assert.deepEqual(
    checks.map((match) => match[1]),
    ['users_title_check', 'title_verification_requests_title_check'],
    name,
  );
  for (const check of checks) {
    assert.deepEqual(quotedList(check[2]!), [...PLAYER_TITLES], `${name} ${check[1]}`);
  }

  const web = readFileSync(join(repoRoot, 'apps/web/src/player-titles.ts'), 'utf8');
  const webList = /export const PLAYER_TITLES = \[([\s\S]*?)\] as const;/.exec(web);
  assert.ok(webList, 'web PLAYER_TITLES not found');
  const webTitles = quotedList(webList[1]!.replace(/\/\/.*$/gm, ''));
  assert.deepEqual(webTitles, [...PLAYER_TITLES]);
});
