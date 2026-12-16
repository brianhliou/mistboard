// docs/ is the public, evergreen reference for contributors, and docs/README.md
// is its index. Notes written for one release, one incident or one maintainer
// belong in the private docs-private repo. This test keeps unlisted files from
// piling up again: by December 2026 the index listed 7 documents and the folder
// held 23 files, six of them maintainer runbooks.
// A file is reachable when docs/README.md links it (or a folder holding it), or
// when a reachable document names it (data records cited by their document).
// Blind spots, on purpose: it cannot tell whether an indexed document is still
// accurate, and its private markers catch only the plainest operations detail
// (a production database command, a local machine path, a link into the private
// docs).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const PRIVATE_MARKERS = [/\bprod:db\b/, /\/Users\//, /docs-private/];

function linkedFromIndex(file, index) {
  if (index.includes(`(${file})`)) return true;
  const parts = file.split('/');
  for (let i = parts.length - 1; i > 0; i--) {
    const dir = `${parts.slice(0, i).join('/')}/`;
    if (index.includes(`(${dir})`) || index.includes(`(${dir}README.md)`)) return true;
  }
  return false;
}

// files: [{ file: path relative to docs/, text }], docs/README.md excluded.
export function docsProblems(files, index) {
  const problems = [];
  const reachable = new Set(files.filter((f) => linkedFromIndex(f.file, index)).map((f) => f.file));
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of files) {
      if (reachable.has(f.file)) continue;
      // The path as the citing document would write it, so a bare README.md
      // mentioned elsewhere does not count.
      const cited = (d) => path.posix.relative(path.posix.dirname(d.file), f.file);
      if (
        files.some(
          (d) => reachable.has(d.file) && d.file.endsWith('.md') && d.text.includes(cited(d)),
        )
      ) {
        reachable.add(f.file);
        grew = true;
      }
    }
  }
  for (const f of files) {
    if (!reachable.has(f.file)) problems.push(`${f.file}: not linked from docs/README.md`);
    if (!f.file.endsWith('.md')) continue;
    for (const marker of PRIVATE_MARKERS) {
      if (marker.test(f.text))
        problems.push(`${f.file}: private operations detail matching ${marker}`);
    }
  }
  return problems;
}

const docsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../docs');

function readDocs() {
  return readdirSync(docsDir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(docsDir, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
    .filter((file) => file !== 'README.md')
    .map((file) => ({ file, text: readFileSync(path.join(docsDir, file), 'utf8') }));
}

const index = readFileSync(path.join(docsDir, 'README.md'), 'utf8');

test('every file in docs/ is reachable from the index and carries no private operations detail', () => {
  assert.deepEqual(
    docsProblems(readDocs(), index),
    [],
    'index it in docs/README.md, or move maintainer notes to docs-private',
  );
});

test('an unlisted doc, an orphaned record and a runbook are caught', () => {
  const planted = [
    ...readDocs(),
    { file: 'one-off-report.md', text: '# Report\nSee [the data](one-off-data.json).\n' },
    { file: 'one-off-data.json', text: '{}' },
    { file: 'repair.md', text: 'npm run prod:db -- node scripts/fix.mjs\n' },
    // Other docs link ../README.md; that must not vouch for a nested README.
    { file: 'bench/README.md', text: '# Bench\n' },
  ];
  const problems = docsProblems(planted, index);
  assert.ok(problems.includes('one-off-report.md: not linked from docs/README.md'));
  // Named only by an unlisted document, the record is unreachable too.
  assert.ok(problems.includes('one-off-data.json: not linked from docs/README.md'));
  assert.ok(problems.some((p) => p.startsWith('repair.md: private operations detail')));
  assert.ok(problems.includes('bench/README.md: not linked from docs/README.md'));
  assert.equal(problems.length, 5);
});
