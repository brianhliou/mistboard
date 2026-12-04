import { describe, expect, it } from 'vitest';
import { HANDLE_INPUT_PATTERN } from './account.js';

// Browsers compile an input's pattern as new RegExp(`^(?:${pattern})$`, 'v').
// An invalid pattern is ignored silently, so a broken one passes every handle.
describe('handle input pattern', () => {
  const re = () => new RegExp(`^(?:${HANDLE_INPUT_PATTERN})$`, 'v');

  it('compiles under the v flag', () => {
    expect(re).not.toThrow();
  });

  it('takes 3-24 characters of letters, digits, _ and -, with letter or digit ends', () => {
    for (const ok of ['abc', 'brian-liou', 'a_b', 'x'.repeat(24)])
      expect(re().test(ok), ok).toBe(true);
    for (const bad of ['ab', '-abc', 'abc_', 'a b', 'a.b', 'x'.repeat(25)])
      expect(re().test(bad), bad).toBe(false);
  });
});
