import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  PRACTICE_LEAD,
  PRACTICE_OFF_PAGE_SLUGS,
  PRACTICE_SECTIONS,
  practiceCatalogSlugs,
  XIANGQI_ENDGAME_PRACTICE_SLUGS,
  xiangqiEndgamePracticeRouteFromPath,
  xiangqiEndgamePracticeSets,
} from './index.js';

test('every catalogue slug is unique', () => {
  // A duplicate slug would resolve two cards to the same study and silently
  // drop one from the shelf, since the resolver keys a Map by slug.
  const slugs = practiceCatalogSlugs();
  assert.equal(new Set(slugs).size, slugs.length, `duplicate slug in: ${slugs.join(', ')}`);
});

test('slugs match the format the admin route accepts', () => {
  // The route validates /^[a-z0-9]+(?:-[a-z0-9]+)*$/. A catalogue entry the
  // seeder cannot actually set is a card that can never resolve.
  for (const slug of practiceCatalogSlugs()) {
    assert.match(slug, /^[a-z0-9]+(?:-[a-z0-9]+)*$/, `${slug} would be rejected as invalid_slug`);
  }
});

test('every seeded set is on the page or named as off it, in shelf order', () => {
  // The catalogue and the set definitions are two lists naming the same studies.
  // A set in neither list is a study nobody can reach; a card with no set behind
  // it resolves to nothing and drops off the shelf.
  const endgames = PRACTICE_SECTIONS.find((section) => section.id === 'endgames');
  assert.ok(endgames, 'the endgames section should exist');
  assert.deepEqual(
    [...endgames.cards.map((card) => card.slug), ...PRACTICE_OFF_PAGE_SLUGS],
    XIANGQI_ENDGAME_PRACTICE_SLUGS,
  );
});

test('every card draws a position from its own set', () => {
  const sets = new Map(xiangqiEndgamePracticeSets().map((set) => [set.slug as string, set]));
  for (const card of PRACTICE_SECTIONS.flatMap((section) => section.cards)) {
    assert.ok(card.title.trim(), `${card.slug} has no title`);
    const fens = sets.get(card.slug)?.chapters.map((chapter) => chapter.fen) ?? [];
    assert.ok(
      fens.includes(card.board),
      `${card.slug}: the card's board is not one of its exercises`,
    );
  }
});

test('the lead position is the draw its link opens', () => {
  const route = xiangqiEndgamePracticeRouteFromPath(PRACTICE_LEAD.path);
  assert.equal(route?.chapter.fen, PRACTICE_LEAD.board);
  assert.equal(route?.chapter.orientation, PRACTICE_LEAD.orientation);
  assert.match(route?.chapter.goal ?? '', /^draw/);
});
