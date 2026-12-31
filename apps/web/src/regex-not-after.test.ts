import { mentionMatches } from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import { inlineMatches, renderBlock } from './articles.js';
import { matchesNotAfter } from './regex-not-after.js';

// The patterns as they were written with a lookbehind, which Node parses. The
// rewrites must report the same matches: text, index and every group.
const ORIGINAL_INLINE =
  /`([^`\n]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)]+)\)|(?<![*\w])\*([^*\s](?:[^*\n]*[^*\s])?)\*(?![*\w])/g;
const ORIGINAL_MENTION = /(?<![\w@/.])@([a-zA-Z0-9_-]{1,40})(?![\w-])/g;

const summary = (matches: Iterable<RegExpMatchArray>) =>
  Array.from(matches, (match) => ({ index: match.index, groups: [...match] }));

const EDGES = [
  '',
  '*a*',
  '*a* *b*',
  '*a**b*',
  '`x`*a*',
  '`x`*a*[l](h)*b*',
  '[l](/h)*a*',
  '**b***a*',
  '**b** *a*',
  'w*a* *b*',
  'w*a *b* c*',
  '5 * 3 * 2',
  '2*3*4 and *c*',
  '***a***',
  '_*a*',
  'é*a*',
  '漢*a*字',
  '.*a*.',
  '/*a*/',
  '@*a*',
  '*a\nb*',
  '\n*a*',
  '@bob',
  '@bob @carol',
  '@bob@carol',
  '@bob,@carol',
  'x@bob',
  '_@bob',
  '9@bob',
  '-@bob',
  '*@bob*',
  '@@bob',
  '@@@bob @carol',
  '/@bob',
  './@bob',
  '.@bob',
  '..@bob (@carol)',
  'é@bob',
  '漢@bob',
  `@${'a'.repeat(40)}`,
  `@${'a'.repeat(41)}`,
  '@bob-',
  '@',
  'me@example.com @x',
];

/** Deterministic strings over the characters the two patterns care about. */
function* randomStrings(count: number): Generator<string> {
  const alphabet = [...'aab0_-*****@@@/. `[]()\n漢é', '**', '](', ' *', '* '];
  let seed = 20261228;
  const next = (limit: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return (seed >>> 8) % limit;
  };
  for (let i = 0; i < count; i += 1) {
    let text = '';
    for (let left = 1 + next(18); left > 0; left -= 1) text += alphabet[next(alphabet.length)];
    yield text;
  }
}

describe('patterns rewritten without lookbehind', () => {
  it.each(EDGES)('match what the lookbehind matched in %j', (text) => {
    expect(summary(inlineMatches(text))).toEqual(summary(text.matchAll(ORIGINAL_INLINE)));
    expect(summary(mentionMatches(text))).toEqual(summary(text.matchAll(ORIGINAL_MENTION)));
  });

  it('match what the lookbehind matched in 20,000 random strings', () => {
    const totals = { inline: 0, italics: 0, mention: 0 };
    for (const text of randomStrings(20_000)) {
      const inline = summary(text.matchAll(ORIGINAL_INLINE));
      const mention = summary(text.matchAll(ORIGINAL_MENTION));
      totals.inline += inline.length;
      totals.italics += inline.filter(({ groups }) => groups[5] !== undefined).length;
      totals.mention += mention.length;
      expect(summary(inlineMatches(text)), JSON.stringify(text)).toEqual(inline);
      expect(summary(mentionMatches(text)), JSON.stringify(text)).toEqual(mention);
    }
    // The strings really exercise each pattern.
    expect(Math.min(totals.italics, totals.mention, totals.inline)).toBeGreaterThan(500);
  });

  it('keeps the text between and around tokens', () => {
    const p = renderBlock({ kind: 'paragraph', text: 'w*x* `c`*i* and *j*, 5 * 3.' });
    expect(p.innerHTML).toBe('w*x* <code>c</code><em>i</em> and <em>j</em>, 5 * 3.');
  });

  it('leaves the shared pattern untouched and ends on an empty match', () => {
    const pattern = /a?/g;
    pattern.lastIndex = 2;
    expect(summary(matchesNotAfter('ba', pattern, /z/))).toEqual(summary('ba'.matchAll(/a?/g)));
    expect(pattern.lastIndex).toBe(2);
  });
});
