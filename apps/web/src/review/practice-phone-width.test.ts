import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

test('a set exercise fills the phone column, so the move row scrolls inside it', () => {
  // The column centres its children: an auto width grows with the move row, and
  // the page slides sideways after a few moves.
  const css = readFileSync('src/review/practice.css', 'utf8');
  const phone = css.slice(css.indexOf('@media (max-width: 600px)'));
  const rule = phone.match(/\.gamebook\.practice:not\(\.practice--single\) \{[^}]*\}/)?.[0];
  expect(rule).toMatch(/^\s*width: 100%;$/m);
});
