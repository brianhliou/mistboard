import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';

const SRC = resolve(import.meta.dirname);

// Rounding a starting clock to minutes called 0:30 both "0" and "1", and 1:30
// "2", on six surfaces that each wrote their own label (#1375). One function
// writes it now: startClockLabel / compactPaceLabel in @mistboard/game.
const ROUNDED_MINUTES = /Math\.(round|floor|ceil)\([^\n]*initial(Ms)?\b[^\n]*\/ ?60_?000\)/;

test('the guard catches the spelling it replaced', () => {
  // Blind spot: a rounding split over two statements.
  expect('Math.round(initial / 60_000)').toMatch(ROUNDED_MINUTES);
  expect('Math.round((initialMs ?? 0) / 60000)').toMatch(ROUNDED_MINUTES);
  expect('Math.max(1, Math.round(tc.initialMs / 60_000))').toMatch(ROUNDED_MINUTES);
});

test('no surface rounds a starting clock to minutes', () => {
  const offenders = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
    .filter((file) => ROUNDED_MINUTES.test(readFileSync(join(SRC, file), 'utf8')));
  expect(offenders).toEqual([]);
});
