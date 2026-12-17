import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// In dark mode --site-accent is a lifted green that reads as text and borders on
// the dark field, but white on it is 3.0:1 and white on the lifted
// --site-accent-strong is 1.9:1 (2026-12-16). A fill under white text takes
// var(--site-accent-fill, var(--site-accent)), and its hover
// var(--site-accent-fill-hover, ...): both resolve to the plain accent in light
// mode and to the darker fills in dark (app-base-accent-fill.test.ts).
//
// This scans every stylesheet and fails when a rule paints a plain accent
// background under white text, either in one rule or in a state rule (:hover,
// .selected, aria-pressed) whose base rule in the same file sets the white text.
// apps/web/src/articles is skipped (hand-aligned literals).
//
// Blind spots: white text set on a descendant (.x.is-current .label) or in
// another file is not paired; a background set through a custom property
// (--btn-bg: var(--site-accent)) is not followed.

const SRC = resolve(__dirname);

// file + selector of a rule left on the plain accent, with the reason.
const ALLOWED: Record<string, string> = {
  'landing-play.css .landing-play-action:hover:not(:disabled), .landing-play-action:focus-visible':
    'theme.css dark override paints it --site-accent-soft with --site-accent-strong text',
  'landing-play.css .landing-start-option.selected':
    'theme.css dark override paints it --site-accent-soft with --site-accent-strong text',
};

type Rule = { selector: string; body: string; line: number };

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'articles' ? [] : cssFiles(path);
    return entry.name.endsWith('.css') ? [path] : [];
  });
}

/** Leaf rules (selector + declarations), at-rule wrappers flattened. */
function parseRules(css: string): Rule[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
  const rules: Rule[] = [];
  const stack: { prelude: string; at: number; decls: string }[] = [];
  let buffer = '';
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === '{') {
      stack.push({ prelude: buffer.trim(), at: i, decls: '' });
      buffer = '';
    } else if (c === '}') {
      const open = stack.pop();
      if (open && !open.prelude.startsWith('@')) {
        rules.push({
          selector: open.prelude.replace(/\s+/g, ' '),
          body: open.decls + buffer,
          line: source.slice(0, open.at).split('\n').length,
        });
      }
      buffer = '';
    } else if (c === ';' && stack.length > 0) {
      stack[stack.length - 1]!.decls += `${buffer};`;
      buffer = '';
    } else {
      buffer += c;
    }
  }
  return rules;
}

function declaration(body: string, property: string): string | null {
  const pattern = new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`, 'g');
  let value: string | null = null;
  for (const match of body.matchAll(pattern)) value = match[1]!.trim();
  return value;
}

/** Replaces each call starting where `start` matches, parens balanced. */
function dropCalls(value: string, start: RegExp, mark: string): string {
  let out = value;
  for (;;) {
    const at = out.search(start);
    if (at < 0) return out;
    let depth = 0;
    let end = at;
    for (; end < out.length; end++) {
      if (out[end] === '(') depth++;
      else if (out[end] === ')' && --depth === 0) break;
    }
    out = `${out.slice(0, at)}${mark}${out.slice(end + 1)}`;
  }
}

/** What is left of a background once the fill tokens and faint tints are gone. */
function strippedBackground(value: string): string {
  const noFill = dropCalls(value, /var\(--site-accent-fill/, 'FILL');
  // A tint under half accent (a hover wash, a soft chip) is not a fill.
  return dropCalls(
    noFill,
    /color-mix\(in srgb, var\(--site-accent(?:-strong)?\) [1-4]?\d%/,
    'TINT',
  );
}

const PLAIN_ACCENT = /var\(--site-accent(?:-strong)?\s*[,)]/;
const WHITE_TEXT =
  /^(?:#fff|#ffffff|white|var\(--site-(?:brand-)?on-accent\b[^;]*)\s*(?:!important)?$/i;

function plainAccentBackground(rule: Rule): boolean {
  const background =
    declaration(rule.body, 'background') ?? declaration(rule.body, 'background-color');
  return background !== null && PLAIN_ACCENT.test(strippedBackground(background));
}

function whiteText(rule: Rule): boolean {
  const color = declaration(rule.body, 'color');
  return color !== null && WHITE_TEXT.test(color);
}

/** The element a selector names, with its states stripped. */
function element(selector: string): string {
  return selector
    .replace(/:root\[data-effective-theme="dark"\]\s*/g, '')
    .replace(/:(?:hover|focus-visible|focus|active|checked)\b/g, '')
    .replace(/:not\([^)]*\)/g, '')
    .replace(/\.(?:is-[\w-]+|selected|active|current|on)\b/g, '')
    .replace(/\[aria-[\w-]+(?:="[^"]*")?\]/g, '')
    .trim();
}

function offenders(file: string, css: string): string[] {
  const rules = parseRules(css);
  const whiteElements = new Set(
    rules.filter(whiteText).flatMap((rule) => rule.selector.split(',').map((s) => element(s))),
  );
  return rules
    .filter(plainAccentBackground)
    .filter((rule) => {
      if (whiteText(rule)) return true;
      if (declaration(rule.body, 'color') !== null) return false;
      return rule.selector.split(',').some((s) => whiteElements.has(element(s)));
    })
    .filter((rule) => !(`${file} ${rule.selector}` in ALLOWED))
    .map((rule) => `${file} ${rule.selector} (line ${rule.line})`);
}

describe('white text never sits on the plain accent', () => {
  it('catches a white label on the plain accent (planted)', () => {
    const planted = '.planted-cta {\n  background: var(--site-accent);\n  color: #fff;\n}\n';
    expect(offenders('planted.css', planted)).toEqual(['planted.css .planted-cta (line 1)']);
  });

  it('catches a hover that paints the lifted strong accent under a base white label (planted)', () => {
    const planted = [
      '.planted-btn {',
      '  background: var(--site-accent-fill, var(--site-accent));',
      '  color: var(--site-on-accent);',
      '}',
      '@media (hover: hover) {',
      '  .planted-btn:hover:not(:disabled) {',
      '    background: var(--site-accent-strong);',
      '  }',
      '}',
    ].join('\n');
    expect(offenders('planted.css', planted)).toEqual([
      'planted.css .planted-btn:hover:not(:disabled) (line 6)',
    ]);
  });

  it('passes the fill tokens and accent used as text', () => {
    const fine = [
      '.ok-cta { background: var(--site-accent-fill, var(--site-accent)); color: #fff; }',
      '.ok-cta:hover { background: var(--site-accent-fill-hover, color-mix(in srgb, var(--site-accent) 82%, white)); }',
      '.ok-link { color: var(--site-accent); border: 1px solid var(--site-accent); }',
      '.ok-chip { background: var(--site-accent-soft); color: var(--site-accent-strong); }',
    ].join('\n');
    expect(offenders('fine.css', fine)).toEqual([]);
  });

  it('holds across apps/web/src', () => {
    const found = cssFiles(SRC).flatMap((path) =>
      offenders(relative(SRC, path), readFileSync(path, 'utf8')),
    );
    expect(found).toEqual([]);
  });

  it('every allowlist entry still names a live rule', () => {
    const live = new Set(
      cssFiles(SRC).flatMap((path) =>
        parseRules(readFileSync(path, 'utf8')).map(
          (rule) => `${relative(SRC, path)} ${rule.selector}`,
        ),
      ),
    );
    expect(Object.keys(ALLOWED).filter((key) => !live.has(key))).toEqual([]);
  });
});
