import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildChallengeCard, type ChallengeView } from './challenge-accept.js';

// Decided 2026-12-13: pages that talk about the site author as a person keep
// his name; anything that names his account as a player (seek cards, seats,
// opponent labels, refusals, accept text) shows the account name like any
// other user's. The name may appear in source only in the files below.
const REPO = join(import.meta.dirname, '..', '..', '..');
const NAME = 'Brian H. Liou';
const ALLOWED = new Set([
  // News items, including the old "Play Brian H. Liou" entry, and their zh.
  'apps/web/src/announcements.ts',
  'apps/web/src/announcement-i18n.ts',
  // The /play-brian page, its meta and its share card.
  'apps/server/src/server-static-pages.ts',
  'apps/server/src/og-correspondence.ts',
  // The host card's title, "Play Brian H. Liou" (HOST_NAME).
  'apps/web/src/correspondence-host.ts',
  // Author credits: the about bio and thanks credits, the club organizer
  // line, designer credits and article bylines.
  'apps/web/src/i18n/catalogs/content.ts',
  'apps/web/src/i18n/catalogs/content.zh-hans.ts',
  'apps/web/src/i18n/catalogs/content.zh-hant.ts',
  'apps/web/src/club-washington-page.ts',
  'apps/web/src/article-i18n.ts',
  'apps/web/src/articles/site-author.ts',
  // Designer credits on the play pages of the variants designed here.
  'apps/web/src/play/copy/crazyhouse-xiangqi.ts',
  'apps/web/src/play/copy/duck-xiangqi.ts',
  'apps/web/src/play/copy/fog-xiangqi.ts',
  // History: 225 set the account's display name, 239 set it back.
  'apps/server/migrations/225_consolidate_brian_accounts.sql',
  'apps/server/migrations/239_host_account_name_is_handle.sql',
  // A third-party licence file naming its author.
  'apps/web/public/engine/pikafish-jieqi/jieqi-net-LICENSE',
]);
const ALLOWED_DIRS = ['apps/web/src/articles/content/'];
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', '.vite', 'coverage']);

function isTest(path: string): boolean {
  return /\.test\.[cm]?[jt]sx?$/.test(path);
}

function filesUnder(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) filesUnder(path, out);
    else out.push(path);
  }
  return out;
}

function strayNameFiles(paths: Array<{ rel: string; text: string }>): string[] {
  return paths
    .filter(({ rel }) => !isTest(rel))
    .filter(({ rel }) => !ALLOWED.has(rel) && !ALLOWED_DIRS.some((dir) => rel.startsWith(dir)))
    .filter(({ text }) => text.includes(NAME))
    .map(({ rel }) => rel);
}

describe('where the site author is named as a person', () => {
  it('appears in source only in the allowlisted person pages and credits', () => {
    const files = filesUnder(join(REPO, 'apps')).flatMap((path) => {
      if (/\.(png|jpe?g|webp|gif|ico|wasm|nnue|bin|woff2?|ttf|mp3|mp4)$/.test(path)) return [];
      return [{ rel: relative(REPO, path), text: readFileSync(path, 'utf8') }];
    });
    expect(files.length).toBeGreaterThan(500);
    expect(strayNameFiles(files)).toEqual([]);
  });

  it('catches the name planted on a player surface', () => {
    expect(
      strayNameFiles([
        { rel: 'apps/web/src/seek-card.ts', text: `const name = '${NAME}';` },
        { rel: 'apps/web/src/seek-card.test.ts', text: `expect(x).not.toBe('${NAME}')` },
        { rel: 'apps/web/src/announcements.ts', text: `Play ${NAME}` },
      ]),
    ).toEqual(['apps/web/src/seek-card.ts']);
  });
});

describe('a standing host seek the viewer cannot take', () => {
  const VIEW: ChallengeView = {
    id: 'host-standing-xiangqi',
    gameSpecId: 'xiangqi',
    daysPerMove: 3,
    preferredColor: 'random',
    visibility: 'public',
    challengerName: 'brianhliou',
    isMine: false,
    isHostStanding: true,
    canAccept: false,
    canDecline: false,
    expired: false,
  };

  it('names the account and the per-player cap of two', () => {
    const card = buildChallengeCard({ ...VIEW, hostPlayerLimit: true });
    expect(card.textContent).toContain(
      'You already have 2 games going with brianhliou. Finish one to start another.',
    );
  });

  it('names the account on the host-full and variant-active lines', () => {
    expect(buildChallengeCard({ ...VIEW, hostFull: true }).textContent).toContain(
      'brianhliou has 30 games going',
    );
    expect(buildChallengeCard({ ...VIEW, hostSpecActive: true }).textContent).toContain(
      'You already have an active Xiangqi game with brianhliou.',
    );
  });
});
