import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Site chrome drew the brand green from hard-coded near-duplicates (#237960,
// the link hsl spelled out, rgba(31, 111, 91, a) tints) instead of the tokens in
// app-base.css, so a dark-mode or brand change missed them (2026-12-16). They now
// read --site-accent, --site-accent-fill, --site-link or a color-mix of
// --site-brand-accent. This fails if one of those literals comes back.
//
// Allowed, with an exact count per file so a new use in the same file still fails:
// board marks (selection, move dots, hover target, 3D select) follow the board,
// which keeps its colours in both site themes; the promotion picker and the clock
// flash paint fixed light fields; app-base.css defines --site-link itself.
// apps/web/src/articles is skipped (hand-aligned literals).

const SRC = resolve(__dirname);

const LITERALS: [string, RegExp][] = [
  ['#237960', /#237960\b/gi],
  ['hsl(165, 58%, 32%)', /hsl\(\s*165\s*,\s*58%\s*,\s*32%\s*\)/gi],
  ['rgba(31, 111, 91, a)', /rgba\(\s*31\s*,\s*111\s*,\s*91\s*,/gi],
];

const ALLOWED: Record<string, number> = {
  'app-base.css hsl(165, 58%, 32%)': 1,
  'styles.css rgba(31, 111, 91, a)': 6,
  'board-interactions.css rgba(31, 111, 91, a)': 2,
  'live-xiangqi.css rgba(31, 111, 91, a)': 4,
  'live-banqi-board.css rgba(31, 111, 91, a)': 4,
  'board-select-3d.css rgba(31, 111, 91, a)': 1,
  'notation-trainer/notation-trainer.css rgba(31, 111, 91, a)': 1,
  'editor/editor.css rgba(31, 111, 91, a)': 1,
  'game-shell.css rgba(31, 111, 91, a)': 2,
};

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'articles' ? [] : cssFiles(path);
    return entry.name.endsWith('.css') ? [path] : [];
  });
}

function literalCounts(file: string, source: string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const [name, pattern] of LITERALS) {
    const n = source.match(pattern)?.length ?? 0;
    if (n > 0) counts[`${file} ${name}`] = n;
  }
  return counts;
}

function offenders(counts: Record<string, number>): string[] {
  return Object.entries(counts)
    .filter(([key, n]) => n > (ALLOWED[key] ?? 0))
    .map(([key, n]) => `${key} x${n} (allowed ${ALLOWED[key] ?? 0})`);
}

describe('brand green literals stay on tokens', () => {
  it('catches a planted chrome literal and an extra tint in an allowed file', () => {
    expect(offenders(literalCounts('puzzles.css', '.x {\n  background: #237960;\n}'))).toEqual([
      'puzzles.css #237960 x1 (allowed 0)',
    ]);
    const extraTint =
      'a{fill:rgba(31,111,91,0.3)}b{fill:rgba(31, 111, 91, 0.3)}c{fill:rgba(31,111,91,.1)}';
    expect(offenders(literalCounts('editor/editor.css', extraTint))).toEqual([
      'editor/editor.css rgba(31, 111, 91, a) x3 (allowed 1)',
    ]);
  });

  it('no stylesheet under apps/web/src uses them outside the allowlist', () => {
    const counts: Record<string, number> = {};
    for (const path of cssFiles(SRC)) {
      Object.assign(counts, literalCounts(relative(SRC, path), readFileSync(path, 'utf8')));
    }
    expect(offenders(counts)).toEqual([]);
    // An allowlist entry that no longer matches is stale: trim it when its use goes.
    for (const key of Object.keys(ALLOWED)) expect(counts[key], key).toBe(ALLOWED[key]);
  });
});
