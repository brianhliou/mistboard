import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { contrastRatio } from './xiangqi-board-color.js';

// Dark-mode primary buttons carried white on the lifted accent
// hsl(165, 44%, 45%) = #40a58c, 3.0:1 (correspondence audit, 2026-12-08). The
// fill now has its own dark token; this reads it out of the stylesheet and holds
// the label to WCAG AA for normal text, then checks the buttons use it.

const css = (file: string) => readFileSync(resolve(__dirname, file), 'utf8');
const AA = 4.5;
const WHITE = '#ffffff';

function darkToken(name: string): string {
  const block = css('app-base.css').match(
    /:root\[data-effective-theme="dark"\]\s*\{([\s\S]*?)\n\}/,
  );
  const value = block?.[1]?.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6});`))?.[1];
  if (!value) throw new Error(`no dark --${name} hex in app-base.css`);
  return value;
}

describe('dark-mode primary button fill', () => {
  it('the old lifted accent is the failure this guards (planted)', () => {
    expect(contrastRatio('#40a58c', WHITE)).toBeLessThan(AA);
  });

  it('holds white labels at 4.5:1, at rest and on hover', () => {
    expect(contrastRatio(darkToken('site-accent-fill'), WHITE)).toBeGreaterThanOrEqual(AA);
    expect(contrastRatio(darkToken('site-accent-fill-hover'), WHITE)).toBeGreaterThanOrEqual(AA);
  });

  it('is dark-only, so light mode keeps the brand accent', () => {
    const light = css('app-base.css').split(':root[data-effective-theme="dark"]')[0]!;
    expect(light).not.toMatch(/--site-accent-fill\s*:/);
  });

  it.each([
    ['correspondence.css', '.correspondence-btn {'],
    ['site-shell.css', '.site-nav-link-register {'],
    ['styles.css', '.landing-setup-start {'],
  ])('%s %s fills with it', (file, selector) => {
    const source = css(file);
    const start = source.indexOf(`\n${selector}`);
    expect(start).toBeGreaterThanOrEqual(0);
    const rule = source.slice(start, source.indexOf('}', start));
    expect(rule).toMatch(/background:\s*var\(--site-accent-fill,/);
  });
});
