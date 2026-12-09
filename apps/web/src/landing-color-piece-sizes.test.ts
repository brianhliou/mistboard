import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Side-picker piece art is sized twice: the stacked desktop option and the
// phone setup row. A kind sized only for desktop rises out of its button on a
// phone (the xiangqi general, 2026-11-05).
const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'landing-play.css'), 'utf8');

function pieceKinds(source: string, prefix: string): Set<string> {
  const kinds = new Set<string>();
  const pattern = new RegExp(`${prefix}\\.landing-color-piece\\.([a-z-]+)\\s*[,{]`, 'g');
  for (const match of source.matchAll(pattern)) kinds.add(match[1]!);
  return kinds;
}

function rules(source: string): { selectors: string[]; body: string }[] {
  const out: { selectors: string[]; body: string }[] = [];
  const stripped = source.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const match of stripped.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = match[1]!
      .split(',')
      .map((s) => s.replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    out.push({ selectors, body: match[2]! });
  }
  return out;
}

function declaration(body: string, name: string): string | undefined {
  return new RegExp(`(?:^|;|\\s)${name}\\s*:\\s*([^;]+);`).exec(body)?.[1]?.trim();
}

function customProperty(source: string, selector: string, name: string): string | undefined {
  let value: string | undefined;
  for (const rule of rules(source)) {
    if (!rule.selectors.includes(selector)) continue;
    value = declaration(rule.body, name) ?? value;
  }
  return value;
}

// The width each kind ends up with in the setup dialog's side picker, single
// side and Random alike, from the last dialog-scoped rule that sizes it;
// 'mixed' when the single and Random figures end up different.
function dialogSideSizes(source: string): Record<string, string> {
  const single = new Map<string, string>();
  const random = new Map<string, string>();
  for (const rule of rules(source)) {
    const width = declaration(rule.body, 'width');
    if (!width) continue;
    for (const selector of rule.selectors) {
      if (!selector.startsWith('.landing-setup-dialog .landing-setup-row')) continue;
      const kind = /\.landing-color-piece\.([a-z-]+)$/.exec(selector)?.[1];
      if (!kind) continue;
      if (/\.landing-color-glyph\.random /.test(selector)) random.set(kind, width);
      else if (/\.landing-color-glyph /.test(selector)) {
        single.set(kind, width);
        random.set(kind, width);
      } else single.set(kind, width);
    }
  }
  const sizes: Record<string, string> = {};
  for (const [kind, width] of [...single].sort(([a], [b]) => a.localeCompare(b))) {
    sizes[kind] = random.get(kind) === width ? width : 'mixed';
  }
  return sizes;
}

describe('side-picker piece sizes', () => {
  it('every piece kind has a phone setup-row size', () => {
    const desktop = pieceKinds(css, '(?:^|\\n)');
    const phone = pieceKinds(css, '\\.landing-setup-row ');
    expect([...desktop].sort()).toEqual(['chess', 'jungle', 'stone', 'xiangqi']);
    expect([...desktop].filter((kind) => !phone.has(kind))).toEqual([]);
  });

  it('the setup dialog draws every side figure, Random pair included, at one size', () => {
    expect(dialogSideSizes(css)).toEqual({
      chess: 'var(--setup-side-piece)',
      jungle: 'var(--setup-side-piece)',
      stone: 'var(--setup-side-stone)',
      xiangqi: 'var(--setup-side-piece)',
    });
    // Desktop panel and phone sheet sizes: larger than the old 34px / 28px.
    expect(customProperty(css, '.landing-setup-dialog', '--setup-side-piece')).toBe('40px');
    expect(
      customProperty(css, '.landing-setup-dialog.landing-setup-sheet', '--setup-side-piece'),
    ).toBe('36px');
  });

  it('catches a later rule that shrinks Random back to its own size', () => {
    const planted = `${css}\n.landing-setup-dialog .landing-setup-row .landing-color-option .landing-color-glyph.random .landing-color-piece.xiangqi {\n  width: 22px;\n  height: 22px;\n}\n`;
    expect(dialogSideSizes(planted).xiangqi).toBe('mixed');
  });

  it('catches a kind with no phone size', () => {
    const planted = `${css}\n.landing-color-piece.planted {\n  width: 44px;\n}\n`;
    const phone = pieceKinds(planted, '\\.landing-setup-row ');
    expect(pieceKinds(planted, '(?:^|\\n)').has('planted')).toBe(true);
    expect(phone.has('planted')).toBe(false);
  });
});
