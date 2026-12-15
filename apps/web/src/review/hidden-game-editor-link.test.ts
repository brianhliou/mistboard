import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The board editor names every covered piece (#1308, #1372), so it opens only
// from boards whose deal is the author's own: the analysis board and a study. A
// review of a real game with hidden pieces must never build a link to it. The
// postgame tests of banqi, jieqi and Fanfanqi check the mounted menu; this one
// holds every hidden-information game to the rule at the source, so a new
// review that passes the option is caught before it has a mounted test.
const HIDDEN_GAME_REVIEWS = [
  'dark-chess-postgame.ts',
  'dark-xiangqi-postgame.ts',
  'live-banqi-postgame.ts',
  'live-ffq-banqi-postgame.ts',
  'live-jieqi-postgame.ts',
  'live-jungle-flip-postgame.ts',
  'live-three-kingdoms-banqi-postgame.ts',
  'xiangqi-mahjong-postgame.ts',
] as const;

const EDITOR_LINK = /boardEditorHref|\/editor\//;
const source = (file: string) => readFileSync(resolve(__dirname, '..', file), 'utf8');

describe('reviews of real hidden-piece games', () => {
  it.each(HIDDEN_GAME_REVIEWS)('%s builds no board editor link', (file) => {
    expect(source(file)).not.toMatch(EDITOR_LINK);
  });

  it('the check sees the link where there is one (planted)', () => {
    expect(source('variant-analysis.ts')).toMatch(EDITOR_LINK);
  });
});
