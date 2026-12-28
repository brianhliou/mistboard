import { GAME_SPECS } from '@mistboard/game/game-specs';
import { describe, expect, it } from 'vitest';
import { variantTileName, variantTileRank } from './variant-tile.js';

const LIVE = GAME_SPECS.filter((spec) => spec.runtimeStatus === 'live').map((spec) => spec.id);

describe('small game tiles', () => {
  it('orders the games as the homepage does and leaves the rest after them', () => {
    const order = ['jieqi', 'dark-xiangqi', 'banqi', 'xiangqi', 'gomoku', 'jungle'].sort(
      (a, b) => variantTileRank(a) - variantTileRank(b),
    );
    expect(order).toEqual(['xiangqi', 'jieqi', 'gomoku', 'jungle', 'banqi', 'dark-xiangqi']);
  });

  it('gives every live game a name and a rank of its own', () => {
    const ranks = LIVE.map((id) => variantTileRank(id));
    expect(new Set(ranks).size).toBe(ranks.length);
    for (const id of LIVE) expect(variantTileName(id, 'en'), id).not.toBe('');
  });
});
