import { describe, expect, it } from 'vitest';
import * as diagrams from './banqi-rules-diagrams.js';

// Every diagram asks the kernel for its marks and throws if the kernel
// disagrees with what the diagram claims to show; rendering them all is the
// test that the rules page draws no rule the engine would refuse.
describe('banqi rules diagrams', () => {
  const thunks = Object.entries(diagrams).filter(
    (entry): entry is [string, () => string] =>
      typeof entry[1] === 'function' && /^BANQI_/.test(entry[0]),
  );

  it('exports the diagrams the rules page uses', () => {
    expect(thunks.map(([name]) => name)).toEqual(
      expect.arrayContaining([
        'BANQI_RANK_LADDER',
        'BANQI_SETUP',
        'BANQI_STEP',
        'BANQI_RANK_CAPTURE',
        'BANQI_SOLDIER_TAKES_GENERAL',
        'BANQI_GENERAL_CANNOT_TAKE_SOLDIER',
        'BANQI_CANNON_SCREEN',
        'BANQI_CANNON_NO_SCREEN',
        'BANQI_CANNON_FRIENDLY_SCREEN',
        'BANQI_CANNON_AS_TARGET',
        'BANQI_SOLDIER_CANNOT_TAKE_CANNON',
      ]),
    );
  });

  for (const [name, thunk] of thunks) {
    it(`${name} renders and the kernel agrees with it`, () => {
      const svg = thunk();
      expect(svg.startsWith('<svg')).toBe(true);
    });
  }

  it('a move diagram marks exactly the destinations the kernel allows', () => {
    const svg = diagrams.BANQI_CANNON_NO_SCREEN();
    // Three step hints, no capture ring: the adjacent chariot is not a target.
    expect(svg.match(/<circle class="banqi-hint"/g)?.length).toBe(3);
    expect(svg).not.toMatch(/<circle class="banqi-hint-capture"/);
    const screen = diagrams.BANQI_CANNON_SCREEN();
    expect(screen.match(/<circle class="banqi-hint-capture"/g)?.length).toBe(1);
  });

  it('the cannon capture pair: the after board is the kernel playing the arrowed move', () => {
    const { board, move } = diagrams.BANQI_CANNON_CAPTURE_EXAMPLE;
    const after = diagrams.banqiRulesAfterState(board, move);
    // The cannon jumped the face-down tile on d2 and took the general on g2,
    // three squares past the screen: rank does not matter to a cannon.
    expect(after.board.g2).toEqual({ color: 'red', role: 'cannon', faceDown: false });
    expect(after.board.b2).toBeUndefined();
    expect(after.board.d2?.faceDown).toBe(true);
    expect(after.captures).toEqual([{ owner: 'black', role: 'general' }]);
    expect(after.lastMove).toEqual(move);
    const svg = diagrams.BANQI_CANNON_SCREEN_AFTER();
    // The jumped tile is drawn face-down, and both ends of the move are tinted.
    expect(svg).toContain('banqi-back');
    expect(svg).toContain('banqi-lastmove-from');
    expect(svg).toContain('banqi-lastmove-to');
  });

  it('refuses an after board for a move the kernel does not allow', () => {
    // A cannon with no screen cannot take the chariot beside it.
    expect(() =>
      diagrams.banqiRulesAfterState(
        { b2: { color: 'red', role: 'cannon' }, c2: { color: 'black', role: 'chariot' } },
        { from: 'b2', to: 'c2' },
      ),
    ).toThrow(/illegal b2c2/);
  });

  it('renders every rules figure on the page', async () => {
    const { banqiArticle } = await import('./articles/content/banqi.js');
    let figures = 0;
    for (const section of banqiArticle.sections) {
      for (const block of section.blocks ?? []) {
        const svgs =
          block.kind === 'raw-svg'
            ? [block.svg]
            : block.kind === 'svg-row'
              ? block.items.map((item) => item.svg)
              : [];
        for (const svg of svgs) {
          expect(typeof svg === 'function' ? svg() : svg).toContain('<svg');
          figures += 1;
        }
      }
    }
    expect(figures).toBeGreaterThanOrEqual(13);
  });
});

describe('banqi replay board (the study embed)', () => {
  it('keeps unflipped tiles face-down instead of showing the deal', async () => {
    const { mountBanqiReplayBoard } = await import('./banqi-replay-board.js');
    const { banqiPieceLetter, createBanqiDeal, createInitialBanqiState, banqiStateToDealtFen } =
      await import('@mistboard/game');
    let n = 0.37;
    const deal = createBanqiDeal(() => {
      n = (n * 9301 + 49297) % 233280;
      return n / 233280;
    });
    const start = createInitialBanqiState('t', deal);
    const rootFen = banqiStateToDealtFen(start);
    const host = document.createElement('div');
    const board = mountBanqiReplayBoard(host, { rootFen, moves: ['b2b2', 'c2c2'] }, {});
    // At the start every tile is face-down: no piece glyph, thirty-two discs.
    expect(host.querySelectorAll('.banqi-back').length).toBe(32);
    board.jumpToPly(2);
    expect(host.querySelectorAll('.banqi-back').length).toBe(30);
    // Each flip is labelled with the piece the deal put under it.
    const dealt = (sq: 'b2' | 'c2') => banqiPieceLetter(start.board[sq]!);
    expect(board.moveEntries().map((entry) => entry.label)).toEqual([
      `b2(${dealt('b2')})`,
      `c2(${dealt('c2')})`,
    ]);
    board.destroy();
  });
});
