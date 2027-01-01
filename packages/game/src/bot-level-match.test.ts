import assert from 'node:assert/strict';
import test from 'node:test';
import { type BotLevelScore, matchedBotLevelIndex } from './bot-level-match.js';

const score = (wins: number, losses: number, draws = 0): BotLevelScore => ({ wins, draws, losses });
/** An eight-level ladder with results at the named levels; answers a level. */
const level = (results: Record<number, BotLevelScore>): number | null => {
  const index = matchedBotLevelIndex(Array.from({ length: 8 }, (_, i) => results[i + 1]));
  return index === null ? null : index + 1;
};

test('no results, or a single game, match nothing', () => {
  assert.equal(level({}), null);
  assert.equal(level({ 2: score(1, 0) }), null);
  assert.equal(matchedBotLevelIndex([]), null);
});

test('the level a player scores 40% against is theirs', () => {
  assert.equal(level({ 5: score(7, 3), 6: score(4, 6) }), 6);
  assert.equal(level({ 6: score(4, 6) }), 6);
  // Level 5 untried: the close match stands.
  assert.equal(level({ 4: score(8, 2), 6: score(4, 6) }), 6);
});

test('an even score is a match, and draws are half', () => {
  assert.equal(level({ 3: score(5, 5) }), 3);
  assert.equal(level({ 3: score(0, 0, 4) }), 3);
});

test('a player who beats a level moves up one, and stops at the top', () => {
  assert.equal(level({ 2: score(2, 0) }), 3);
  assert.equal(level({ 8: score(6, 4) }), 8);
});

test('heavy losses to the top level do not send a player back there', () => {
  assert.equal(level({ 3: score(8, 2), 8: score(0, 10) }), 4);
  assert.equal(level({ 3: score(4, 6), 8: score(0, 10) }), 3);
});

test('a player who has only lost badly starts halfway down', () => {
  assert.equal(level({ 8: score(0, 5) }), 4);
  assert.equal(level({ 2: score(0, 5) }), 1);
  assert.equal(level({ 1: score(0, 5) }), 1);
});
