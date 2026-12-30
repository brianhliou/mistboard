// "Match unless the character before it is one of these", without a regex
// lookbehind. Safari only parses lookbehind from 16.4, and on an older one the
// pattern is a syntax error that stops the whole module, so the page never
// starts. web-builtin-floor.test.ts keeps lookbehind out of shipped code.

/**
 * Every match of the global `pattern` in `text`, skipping a match that starts
 * right after a character in `before`. `guarded` limits the check to some
 * matches, for a pattern where one alternative carries it: that alternative
 * must be the pattern's last, so that nothing else could have matched there.
 *
 * A skipped match is retried one character later, as a leading lookbehind
 * would, and the character before is only looked at, never consumed: `index`
 * and `match[0]` are the token's own, and tokens may touch.
 */
export function matchesNotAfter(
  text: string,
  pattern: RegExp,
  before: RegExp,
  guarded: (match: RegExpExecArray) => boolean = () => true,
): RegExpExecArray[] {
  // A copy, as matchAll makes: the shared pattern's lastIndex stays untouched.
  const scan = new RegExp(pattern.source, pattern.flags);
  const matches: RegExpExecArray[] = [];
  for (let match = scan.exec(text); match; match = scan.exec(text)) {
    if (match.index > 0 && guarded(match) && before.test(text.charAt(match.index - 1))) {
      scan.lastIndex = match.index + 1;
      continue;
    }
    matches.push(match);
    if (match[0] === '') scan.lastIndex += 1;
  }
  return matches;
}
