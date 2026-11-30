import {
  DEFAULT_JUNGLE_PROGRESS_CLOCK_LIMIT,
  DEFAULT_JUNGLE_REPETITION_DRAW_COUNT,
} from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import * as diagrams from './jungle-rules-diagrams.js';

// Every diagram asks getJungleLegalMovesFrom for its marks, and after-move
// diagrams replay through applyJungleMove so the rules page cannot draw a move
// the engine would refuse.
describe('jungle rules diagrams', () => {
  const svgs = Object.entries(diagrams).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string' && /^JUNGLE_/.test(entry[0]),
  );

  it('exports the vanilla Jungle diagrams the rules page uses', () => {
    expect(svgs.map(([name]) => name)).toEqual(
      expect.arrayContaining([
        'JUNGLE_START_BOARD',
        'JUNGLE_STEP',
        'JUNGLE_NO_WATER',
        'JUNGLE_RAT_ENTERS_WATER',
        'JUNGLE_RAT_SHORELINE',
        'JUNGLE_LION_LEAP_ACROSS',
        'JUNGLE_LION_LEAP_CAPTURE',
        'JUNGLE_LION_LEAP_CAPTURE_AFTER',
        'JUNGLE_TIGER_LEAP',
        'JUNGLE_TIGER_LEAP_ACROSS',
        'JUNGLE_RAT_BLOCKS',
        'JUNGLE_RANK_LADDER',
        'JUNGLE_RAT_ELEPHANT',
        'JUNGLE_ELEPHANT_STUCK',
        'JUNGLE_TRAP',
        'JUNGLE_OWN_TRAP',
        'JUNGLE_DEN_ENTRY',
        'JUNGLE_DEN_ENTRY_AFTER',
      ]),
    );
  });

  for (const [name, svg] of svgs) {
    it(`${name} renders a standalone SVG`, () => {
      expect(svg.startsWith('<svg')).toBe(true);
    });
  }

  it('the lion river-leap capture pair: the after board is the kernel playing the arrowed jump', () => {
    const { board, move } = diagrams.JUNGLE_LION_LEAP_CAPTURE_EXAMPLE;
    const after = diagrams.jungleRulesAfterState(board, move);
    expect(after.board.b7).toEqual({ color: 'red', role: 'lion' });
    expect(after.board.b3).toBeUndefined();
    expect(after.lastMove).toEqual(move);
    expect(diagrams.JUNGLE_LION_LEAP_CAPTURE).toContain('jungle-capture-target');
    expect(diagrams.JUNGLE_LION_LEAP_CAPTURE_AFTER).toContain('jungle-last-move-to');
  });

  it('the den-entry pair: stepping into the enemy den ends the game as den-entered', () => {
    const { board, move } = diagrams.JUNGLE_DEN_ENTRY_EXAMPLE;
    const after = diagrams.jungleRulesAfterState(board, move);
    expect(after.board.d9).toEqual({ color: 'red', role: 'wolf' });
    expect(after.board.d8).toBeUndefined();
    expect(after.status).toEqual({ type: 'finished', winner: 'red', reason: 'den-entered' });
    expect(diagrams.JUNGLE_DEN_ENTRY_AFTER).toContain('jungle-last-move-to');
  });

  it('an animal on an enemy trap still captures out of the trap by its normal rank', () => {
    // d8 is Black's trap; Red's wolf on d8 can still capture Black's dog on c8.
    const after = diagrams.jungleRulesAfterState(
      { d8: { color: 'red', role: 'wolf' }, c8: { color: 'black', role: 'dog' } },
      { from: 'd8', to: 'c8' },
    );
    expect(after.board.c8).toEqual({ color: 'red', role: 'wolf' });
    expect(after.board.d8).toBeUndefined();
  });

  it('refuses an after board for moves the kernel rejects', () => {
    // Elephant cannot enter water (d4 -> c4).
    expect(() =>
      diagrams.jungleRulesAfterState(
        { d4: { color: 'red', role: 'elephant' } },
        { from: 'd4', to: 'c4' },
      ),
    ).toThrow(/illegal d4c4/);

    // Rat in water blocks a lion river leap (b3 -> b7 with black rat on b5).
    expect(() =>
      diagrams.jungleRulesAfterState(
        { b3: { color: 'red', role: 'lion' }, b5: { color: 'black', role: 'rat' } },
        { from: 'b3', to: 'b7' },
      ),
    ).toThrow(/illegal b3b7/);

    // Elephant cannot capture rat (a3 -> b3).
    expect(() =>
      diagrams.jungleRulesAfterState(
        { a3: { color: 'red', role: 'elephant' }, b3: { color: 'black', role: 'rat' } },
        { from: 'a3', to: 'b3' },
      ),
    ).toThrow(/illegal a3b3/);
  });

  it('keeps the elephant-stuck, own-trap and shoreline diagrams free of capture marks', () => {
    expect(diagrams.JUNGLE_ELEPHANT_STUCK).not.toContain('jungle-capture-target');
    expect(diagrams.JUNGLE_OWN_TRAP).not.toContain('jungle-capture-target');
    expect(diagrams.JUNGLE_RAT_SHORELINE).not.toContain('jungle-capture-target');
    expect(diagrams.JUNGLE_RAT_ELEPHANT).toContain('jungle-capture-target');
    expect(diagrams.JUNGLE_TRAP).toContain('jungle-capture-target');
  });

  it('renders every rules figure on the page and matches the kernel draw limits', async () => {
    const { jungleArticle } = await import('./articles/content/jungle.js');
    let figures = 0;
    const allText: string[] = [];
    for (const section of jungleArticle.sections) {
      for (const block of section.blocks ?? []) {
        if (block.kind === 'raw-svg') {
          expect(typeof block.svg === 'function' ? block.svg() : block.svg).toContain('<svg');
          figures += 1;
        } else if (block.kind === 'svg-row') {
          for (const item of block.items) {
            expect(typeof item.svg === 'function' ? item.svg() : item.svg).toContain('<svg');
            figures += 1;
          }
        } else if (block.kind === 'table') {
          for (const row of block.rows) allText.push(row.join(' '));
        } else if (block.kind === 'faq') {
          for (const item of block.items) allText.push(item.answer);
        }
      }
    }
    expect(figures).toBeGreaterThanOrEqual(14);
    expect(DEFAULT_JUNGLE_PROGRESS_CLOCK_LIMIT).toBe(200);
    expect(DEFAULT_JUNGLE_REPETITION_DRAW_COUNT).toBe(3);
    expect(allText.join('\n')).toContain(`${DEFAULT_JUNGLE_PROGRESS_CLOCK_LIMIT} plies`);
  });
});
