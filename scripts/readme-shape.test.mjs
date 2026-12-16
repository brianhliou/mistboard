// The README is the repo's front page: what Mistboard is, how to run it, where
// the code and docs live, the licence. Development and release notes belong in
// CONTRIBUTING.md or docs/, where they can be kept current. This test keeps
// feature notes from piling back onto the front page (it went from 63 to 122
// lines in November 2026, one build at a time).
// Blind spots, on purpose: it cannot judge whether a short paragraph is
// branding or a dev note; it only catches length and the clearest markers of
// operations detail (release commands, environment variables, probe internals).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const MAX_LINES = 80;
const OPS_MARKERS = [
  /release:prod/,
  /\bMISTBOARD_[A-Z_]+/,
  /smoke:local|local-prod-smoke/,
  /db:seed:volume/,
  /--skip-(build|local-ci)/,
];

export function readmeProblems(text) {
  const problems = [];
  const lines = text.split('\n').length;
  if (lines > MAX_LINES) problems.push(`${lines} lines, over the ${MAX_LINES}-line cap`);
  for (const marker of OPS_MARKERS) {
    if (marker.test(text)) problems.push(`operations detail matching ${marker}`);
  }
  return problems;
}

const readme = readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../README.md'),
  'utf8',
);

test('the README stays a front page', () => {
  assert.deepEqual(
    readmeProblems(readme),
    [],
    'move development notes to CONTRIBUTING.md or docs/',
  );
});

test('a README carrying release notes or past the cap is caught', () => {
  const bloated = `${readme}\n${'filler\n'.repeat(MAX_LINES)}`;
  assert.ok(readmeProblems(bloated).some((p) => p.includes('-line cap')));
  const ops = `${readme}\n\`release:prod\` runs \`npm run smoke:local\` with MISTBOARD_DEV_LAN=1.\n`;
  assert.equal(readmeProblems(ops).length, 3);
});
