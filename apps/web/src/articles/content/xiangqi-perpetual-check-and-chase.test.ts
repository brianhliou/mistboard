// The "How often it happens here" section states Mistboard's own repetition
// numbers. They live in xiangqi-perpetual-check-and-chase-data.ts; these checks
// hold the record to itself and fail if the section's prose states a number the
// record does not produce, or leaves one out, so neither can drift unseen.

import { describe, expect, it } from 'vitest';
import { xiangqiPerpetualCheckAndChaseArticle as article } from './xiangqi-perpetual-check-and-chase.js';
import {
  chaseFlipCount,
  XIANGQI_REPETITION_RECORD as R,
  type XiangqiRepetitionRecord,
} from './xiangqi-perpetual-check-and-chase-data.js';

const HEADING = 'How often it happens here';

function sectionText(): string {
  const section = article.sections?.find((s) => s.heading === HEADING);
  if (!section) throw new Error(`no section "${HEADING}"`);
  return (section.blocks ?? [])
    .map((b) => (b.kind === 'paragraph' ? b.text : 'caption' in b && typeof b.caption === 'string' ? b.caption : ''))
    .join('\n');
}

// The numbers the section must print, formatted here and not through the data
// module's helpers, so a mistake in those helpers does not hide itself.
function expectedNumbers(r: XiangqiRepetitionRecord): string[] {
  const n = (x: number) => x.toLocaleString('en-US');
  return [
    r.readOn.slice(0, 4),
    n(r.finishedGames),
    n(r.humanVsHuman),
    n(r.repetitionDraws),
    n(r.perpetualCheckLosses),
    n(r.chaseWouldLose),
    ...(r.chaseUndecided > 0 ? [n(r.chaseWouldLose + r.chaseUndecided)] : []),
    n(r.chaseByPersonAgainstBot),
    (r.chaserBehindCentipawns[0] / 100).toFixed(1),
    (r.chaserBehindCentipawns[1] / 100).toFixed(1),
  ];
}

// "one" is left out: "a perpetual check by one side" is not a count. That is a
// known blind spot, as are the zero claims ("None of", "no rated game"), which
// the words test below pins to the record instead.
const SPELLED =
  /\b(two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|dozen|hundred|thousand)\b/gi;

/** Numbers in `text` the record does not produce, and record numbers the text
 *  leaves out. Rulebook articles in parentheses, "(20.6)", and board points,
 *  "a4", are not counts. A spelled-out count bypasses the record, so it is
 *  reported too. */
function numberMismatches(text: string, r: XiangqiRepetitionRecord) {
  const stripped = text.replace(/\((?:\d+\.\d+(?:, )?)+\)/g, '').replace(/\b[a-i](?:10|[1-9])\b/g, '');
  const found: string[] = stripped.match(/\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?/g) ?? [];
  const expected = expectedNumbers(r);
  return {
    unexpected: found.filter((x) => !expected.includes(x)),
    missing: expected.filter((x) => !found.includes(x)),
    spelled: stripped.match(SPELLED) ?? [],
  };
}

describe('xiangqi perpetual check and chase: Mistboard numbers', () => {
  it('the record adds up', () => {
    expect(R.humanVsBot + R.humanVsHuman).toBe(R.finishedGames);
    expect(R.chaseWouldLose + R.chaseUndecided).toBeLessThanOrEqual(R.repetitionDraws);
    expect(R.chaseByPersonAgainstBot + R.chaseByBot).toBe(R.chaseWouldLose);
    expect(R.chaseByHorse).toBeLessThanOrEqual(R.chaseByPersonAgainstBot);
    expect(R.drawsHidingPerpetualCheck).toBeLessThanOrEqual(R.repetitionDraws);
    expect(R.chaserBehindCentipawns[0]).toBeLessThanOrEqual(R.chaserBehindCentipawns[1]);
  });

  it('the section comes right before the chess comparison', () => {
    const headings = (article.sections ?? []).map((s) => s.heading);
    expect(headings.indexOf(HEADING)).toBe(headings.indexOf('Compared with chess') - 1);
  });

  it('every number the section prints comes from the record, and none is left out', () => {
    expect(numberMismatches(sectionText(), R)).toEqual({ unexpected: [], missing: [], spelled: [] });
  });

  it('the claims in words match the record', () => {
    const text = sectionText();
    // "the rest against a bot"
    expect(text).toMatch(/the rest against a bot/);
    // "None of the draws hid a perpetual check by one side"
    expect(text).toMatch(/None of the draws hid a perpetual check/);
    expect(R.drawsHidingPerpetualCheck).toBe(0);
    // "no rated game has ever ended by repetition"
    expect(text).toMatch(/no rated game has ever ended by repetition/);
    expect(R.ratedRepetitionEndings).toBe(0);
    // "fewer than perpetual check already decides", true even if the
    // undecided games all turn out to be losses.
    expect(text).toMatch(/fewer than perpetual check already decides/);
    expect(R.chaseWouldLose + R.chaseUndecided).toBeLessThan(R.perpetualCheckLosses);
    // "N, possibly M," appears exactly while a game waits on a ruling.
    expect(/possibly/.test(text)).toBe(R.chaseUndecided > 0);
    // "In 4 of them, a person playing a bot ... chasing a chariot or cannon with a horse"
    expect(text).toMatch(/of them, a person playing a bot was losing/);
    expect(R.chaseByHorse).toBe(R.chaseByPersonAgainstBot);
    // "In the other, the bot chased a person's unprotected cannon"
    expect(text).toMatch(/In the other, the bot chased/);
    expect(R.chaseByBot).toBe(1);
    // The as-of line names the month the numbers were read.
    expect(text).toMatch(/^As of December 2026,/);
    expect(R.readOn.slice(0, 7)).toBe('2026-12');
  });

  // Planted failures: the check must catch a hand-edited number in the prose,
  // a number the record changed under unchanged prose, and a spelled-out count.
  it('catches prose and record that disagree', () => {
    const text = sectionText();
    expect(numberMismatches(text.replace('4,872', '4,827'), R)).toMatchObject({
      unexpected: ['4,827'],
      missing: ['4,872'],
    });
    expect(numberMismatches(text, { ...R, repetitionDraws: 48 })).toMatchObject({
      unexpected: ['47', '47'],
      missing: ['48'],
    });
    expect(numberMismatches(text.replace('Only 47', 'Only forty-seven'), R).spelled).toEqual(['forty', 'seven']);
    expect(numberMismatches(`${text} Four more.`, R).spelled).toEqual(['Four']);
    expect(numberMismatches(`${text} One more.`, R).spelled).toEqual([]);
    // The undecided game is ruled on, but stale prose still says "possibly 6".
    expect(R.chaseUndecided).toBe(0);
    const stale = text.replace('turned 5 of', 'turned 5, possibly 6, of');
    expect(stale).not.toBe(text);
    expect(numberMismatches(stale, R).unexpected).toEqual(['6']);
  });

  it('prints the chase count with the undecided games as an upper bound', () => {
    expect(chaseFlipCount({ ...R, chaseWouldLose: 5, chaseUndecided: 1 })).toBe('5, possibly 6,');
    expect(chaseFlipCount({ ...R, chaseWouldLose: 5, chaseUndecided: 0 })).toBe('5');
  });

  // Visible in every run, never failing: the count still waits on a ruling.
  if (R.chaseUndecided > 0) {
    it.todo(`${R.chaseUndecided} chase draw(s) wait on a ruling; settle chaseUndecided in the data module`);
  }
});
