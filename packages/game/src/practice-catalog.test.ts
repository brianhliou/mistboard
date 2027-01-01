import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  endgamePracticeName,
  PRACTICE_HARD_BOARDS,
  PRACTICE_LEAD,
  PRACTICE_OFF_PAGE_SLUGS,
  PRACTICE_SECTIONS,
  PRACTICE_TOTALS,
  practiceCatalogSlugs,
  XIANGQI_ENDGAME_PRACTICE_NAMES,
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

test('the totals quoted on other pages are what the page holds', () => {
  const onPage = new Set(practiceCatalogSlugs());
  const sets = xiangqiEndgamePracticeSets().filter((set) => onPage.has(set.slug));
  assert.deepEqual(PRACTICE_TOTALS, {
    positions: sets.reduce((sum, set) => sum + set.chapters.length, 0),
    sets: sets.length,
  });
});

test('the lead position is the draw its link opens', () => {
  const route = xiangqiEndgamePracticeRouteFromPath(PRACTICE_LEAD.path);
  assert.equal(route?.chapter.fen, PRACTICE_LEAD.board);
  assert.equal(route?.chapter.orientation, PRACTICE_LEAD.orientation);
  assert.match(route?.chapter.goal ?? '', /^draw/);
});

test('the Hard marks are the last three chariot wins', () => {
  const chariot = xiangqiEndgamePracticeSets().find((set) => set.slug === 'endgames-chariot');
  const wins = chariot?.chapters.filter((chapter) => chapter.goal === 'mate') ?? [];
  assert.deepEqual(
    wins.slice(-3).map((chapter) => chapter.fen),
    PRACTICE_HARD_BOARDS,
  );
});

test('every exercise has a name that says how it ends, and no name is left over', () => {
  const chapters = xiangqiEndgamePracticeSets().flatMap((set) => set.chapters);
  assert.deepEqual(
    Object.keys(XIANGQI_ENDGAME_PRACTICE_NAMES).sort(),
    chapters.map((chapter) => chapter.id).sort(),
  );
  for (const chapter of chapters) {
    const name = endgamePracticeName(chapter.id);
    const win = chapter.goal === 'mate';
    assert.match(name.en, win ? /\bbeats?\b/ : /\bholds?\b/, chapter.id);
    assert.doesNotMatch(name.en, /\p{Script=Han}/u, chapter.id);
    assert.ok(name.en.length <= 60, `${chapter.id}: ${name.en.length} characters`);
    for (const lang of ['zh-Hans', 'zh-Hant'] as const) {
      assert.match(name[lang], win ? /胜|勝/ : /守和/, `${chapter.id} ${lang}`);
    }
  }
});
