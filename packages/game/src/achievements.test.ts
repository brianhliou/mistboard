import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ACHIEVEMENT_AWARD_IDS,
  ACHIEVEMENT_FAMILIES,
  ACHIEVEMENT_ID_PATTERN,
  ACHIEVEMENTS,
  type AchievementCounts,
  type AchievementFact,
  type AchievementFacts,
  achievementCountersFor,
  achievementFactsFor,
  achievementFamiliesForTrigger,
  achievementFamilyProgress,
  achievementLevelId,
  achievementsForTrigger,
  BOT_LADDER_FAMILIES,
  BOT_LADDERS,
  botLadderForGameSpec,
  botLadderMetalForRung,
  botLadderRungForEngine,
  collapseAchievementNotifications,
  getAchievementDefinition,
  getAchievementFamily,
  getAchievementLevel,
  isPublicGameSpec,
  matchBotLadderParticipant,
  nextBotLadderRung,
  qualifyAchievementLevels,
  qualifyAchievements,
  qualifyBotLadderLevels,
  recordBotLadderWinFact,
} from './index.js';

const AT = new Date('2026-10-01T12:00:00Z');

test('ids are unique ledger slugs and keys sit in the profile i18n namespace', () => {
  const ids = ACHIEVEMENTS.map((definition) => definition.id);
  assert.equal(new Set(ids).size, ids.length, `duplicate id in ${ids.join(', ')}`);
  for (const definition of ACHIEVEMENTS) {
    assert.match(definition.id, ACHIEVEMENT_ID_PATTERN);
    assert.match(definition.titleKey, /^profile\.achievement[A-Z]\w+$/);
    assert.equal(definition.descriptionKey, `${definition.titleKey}Desc`);
    assert.equal(definition.hintKey, `${definition.titleKey}Hint`);
    assert.ok(['standard', 'badge'].includes(definition.tier), `${definition.id} tier`);
    assert.ok(definition.triggers.length > 0, `${definition.id} has no trigger`);
    assert.ok(definition.facts.length > 0, `${definition.id} reads no fact`);
  }
});

test('single achievements stay free of bot-ladder badges (bot ladders are families)', () => {
  for (const definition of ACHIEVEMENTS) {
    assert.doesNotMatch(definition.id, /bot|ladder|level/);
  }
});

test('fog legacy badges are the approved exceptions for the retired fog bots', () => {
  assert.deepEqual(
    ACHIEVEMENTS.filter((definition) => definition.tier !== 'standard').map((d) => d.id),
    ['fog-chess-legacy', 'fog-xiangqi-legacy'],
  );
});

test('fog legacy badges award independently through game end and the backfill', () => {
  const chess: AchievementFacts = {
    firstFogChessMistyWin: { at: AT, sourceKind: 'game', sourceId: 'fog-chess-win' },
  };
  const xiangqi: AchievementFacts = {
    firstFogXiangqiMistyWin: { at: AT, sourceKind: 'game', sourceId: 'fog-xiangqi-win' },
  };
  const chessAward = {
    achievementId: 'fog-chess-legacy',
    awardedAt: AT,
    sourceKind: 'game',
    sourceId: 'fog-chess-win',
  };
  const xiangqiAward = {
    achievementId: 'fog-xiangqi-legacy',
    awardedAt: AT,
    sourceKind: 'game',
    sourceId: 'fog-xiangqi-win',
  };
  for (const [facts, expected] of [
    [chess, [chessAward]],
    [xiangqi, [xiangqiAward]],
    [{ ...chess, ...xiangqi }, [chessAward, xiangqiAward]],
  ] as const) {
    assert.deepEqual(qualifyAchievements(facts, achievementsForTrigger('game_end')), expected);
    assert.deepEqual(qualifyAchievements(facts), expected);
    assert.deepEqual(qualifyAchievements(facts, achievementsForTrigger('puzzle_attempt')), []);
  }
});

test('no facts, no awards', () => {
  assert.deepEqual(qualifyAchievements({}), []);
});

test('each first-event fact awards its achievement at the event, pointing at its source', () => {
  const facts: AchievementFacts = {
    firstGame: { at: AT, sourceKind: 'game', sourceId: 'room-1' },
    firstSolvedPuzzle: { at: AT, sourceKind: 'puzzle', sourceId: 'xq-12' },
  };
  assert.deepEqual(qualifyAchievements(facts), [
    { achievementId: 'first-game', awardedAt: AT, sourceKind: 'game', sourceId: 'room-1' },
    { achievementId: 'first-puzzle', awardedAt: AT, sourceKind: 'puzzle', sourceId: 'xq-12' },
  ]);
});

test('a pvp game alone does not award first-rated, and a rated one does', () => {
  const pvp: AchievementFacts = {
    firstGame: { at: AT, sourceKind: 'game', sourceId: 'r' },
    firstPvpGame: { at: AT, sourceKind: 'game', sourceId: 'r' },
  };
  const ids = (facts: AchievementFacts) => qualifyAchievements(facts).map((a) => a.achievementId);
  assert.deepEqual(ids(pvp), ['first-game', 'first-pvp']);
  assert.deepEqual(ids({ ...pvp, firstRatedGame: { at: AT, sourceKind: 'game', sourceId: 'r' } }), [
    'first-game',
    'first-pvp',
    'first-rated',
  ]);
});

test('a trigger re-evaluates only its own definitions and derives only their facts', () => {
  const forum = achievementsForTrigger('forum_post');
  assert.deepEqual(
    forum.map((definition) => definition.id),
    ['first-forum-post'],
  );
  assert.deepEqual(achievementFactsFor(forum), ['firstForumPost']);
  assert.deepEqual(achievementFactsFor(achievementsForTrigger('game_end')), [
    'firstGame',
    'firstPvpGame',
    'firstRatedGame',
    'firstFogChessMistyWin',
    'firstFogXiangqiMistyWin',
  ]);
  // The backfill: every definition, every fact once.
  assert.equal(achievementsForTrigger().length, ACHIEVEMENTS.length);
  const all = achievementFactsFor(achievementsForTrigger());
  assert.equal(new Set(all).size, all.length);
  // A forum fact never awards through the game-end definitions.
  assert.deepEqual(
    qualifyAchievements(
      { firstForumPost: { at: AT, sourceKind: 'forum_post', sourceId: 'p' } },
      achievementsForTrigger('game_end'),
    ),
    [],
  );
});

test('lookup is fail-closed for unknown ids', () => {
  assert.equal(getAchievementDefinition('first-game')?.category, 'play');
  assert.equal(getAchievementDefinition('top-bot-xiangqi'), null);
});

test('families: ids, keys and levels are well formed, thresholds strictly ascending', () => {
  const singleIds = new Set<string>(ACHIEVEMENTS.map((definition) => definition.id));
  const metals = ['bronze', 'silver', 'gold', 'platinum'];
  for (const family of ACHIEVEMENT_FAMILIES) {
    assert.ok(!singleIds.has(family.id), `${family.id} collides with a single`);
    assert.match(family.titleKey, /^profile\.achievement[A-Z]\w+$/);
    assert.equal(family.descriptionKey, `${family.titleKey}Desc`);
    assert.equal(family.hintKey, `${family.titleKey}Hint`);
    assert.ok(family.triggers.length > 0, `${family.id} has no trigger`);
    assert.ok(family.levels.length > 0, `${family.id} has no levels`);
    if (family.kind === 'counter') {
      assert.ok(family.levels.length <= metals.length);
    }
    family.levels.forEach((level, index) => {
      assert.ok(Number.isInteger(level.threshold) && level.threshold > 0);
      if (index > 0) assert.ok(level.threshold > family.levels[index - 1]!.threshold);
      if (family.kind === 'counter') {
        assert.equal(level.metal, metals[index], `${family.id} level ${index + 1} metal`);
      } else {
        assert.ok(metals.includes(level.metal), `${family.id} rung ${index + 1} metal`);
      }
      assert.match(achievementLevelId(family.id, level.threshold), ACHIEVEMENT_ID_PATTERN);
    });
    assert.equal(
      family.levels.at(-1)?.metal,
      'platinum',
      `${family.id} top level reaches platinum`,
    );
  }
  assert.equal(new Set(ACHIEVEMENT_AWARD_IDS).size, ACHIEVEMENT_AWARD_IDS.length);
});

test('wins levels up at 10 / 50 / 100 / 500, bronze to platinum', () => {
  const wins = getAchievementFamily('wins');
  assert.deepEqual(
    wins?.levels.map((level) => [level.threshold, level.metal]),
    [
      [10, 'bronze'],
      [50, 'silver'],
      [100, 'gold'],
      [500, 'platinum'],
    ],
  );
  assert.deepEqual(
    achievementFamiliesForTrigger('game_end')
      .filter((family) => family.kind === 'counter')
      .map((family) => family.id),
    ['wins'],
  );
  assert.equal(
    achievementFamiliesForTrigger('game_end').filter((family) => family.kind === 'bot-ladder')
      .length,
    BOT_LADDERS.length,
  );
  assert.deepEqual(achievementFamiliesForTrigger('forum_post'), []);
  assert.deepEqual(
    [...achievementCountersFor(ACHIEVEMENT_FAMILIES)],
    [['wins', [10, 50, 100, 500]]],
  );
});

test('level ids resolve to their family and level, and nothing else does', () => {
  const level = getAchievementLevel('wins:100');
  assert.equal(level?.family.id, 'wins');
  assert.equal(level?.index, 2);
  assert.equal(level?.level.metal, 'gold');
  for (const id of ['wins', 'wins:11', 'first-game', 'losses:10', ':10', 'arena:x:1']) {
    assert.equal(getAchievementLevel(id), null, id);
  }
});

const fact = (sourceId: string): AchievementFact => ({ at: AT, sourceKind: 'game', sourceId });

test('a count below the first threshold awards nothing; each crossing awards its own level', () => {
  assert.deepEqual(qualifyAchievementLevels({} satisfies AchievementCounts), []);
  assert.deepEqual(qualifyAchievementLevels({ wins: { count: 9, reached: {} } }), []);
  const at10 = qualifyAchievementLevels({ wins: { count: 10, reached: { 10: fact('g10') } } });
  assert.deepEqual(
    at10.map((award) => [award.achievementId, award.sourceId]),
    [['wins:10', 'g10']],
  );
  // A jump (a backfill) crosses several levels at once, each dated at its own game.
  const jump = qualifyAchievementLevels({
    wins: { count: 143, reached: { 10: fact('g10'), 50: fact('g050'), 100: fact('g0100') } },
  });
  assert.deepEqual(
    jump.map((award) => [award.achievementId, award.sourceId]),
    [
      ['wins:10', 'g10'],
      ['wins:50', 'g050'],
      ['wins:100', 'g0100'],
    ],
  );
});

test('progress: level held, count, and the next threshold (null at the top)', () => {
  const wins = getAchievementFamily('wins')!;
  assert.deepEqual(achievementFamilyProgress(wins, new Set(), 3), {
    id: 'wins',
    level: 0,
    count: 3,
    nextThreshold: 10,
  });
  assert.deepEqual(
    achievementFamilyProgress(wins, new Set(['wins:10', 'wins:50', 'wins:100']), 143),
    { id: 'wins', level: 3, count: 143, nextThreshold: 500 },
  );
  assert.equal(
    achievementFamilyProgress(wins, new Set(ACHIEVEMENT_AWARD_IDS), 612).nextThreshold,
    null,
  );
});

test('bot ladders cover every public live variant and exclude retired/unlaunched specs', () => {
  assert.equal(BOT_LADDER_FAMILIES.length, BOT_LADDERS.length);
  for (const ladder of BOT_LADDERS) {
    assert.equal(isPublicGameSpec(ladder.gameSpecId), true, `${ladder.gameSpecId} must be public`);
    assert.ok(ladder.rungs.length >= 1);
    assert.equal(ladder.rungs.at(-1)?.metal, 'platinum');
    const engineIds = ladder.rungs.map((r) => r.engineId);
    assert.equal(new Set(engineIds).size, engineIds.length, `duplicate engineId in ${ladder.id}`);
  }
  for (const excluded of [
    'chinese-checkers',
    'fortress-xiangqi',
    'atomic-xiangqi',
    'mahjong',
    'chess',
  ]) {
    assert.equal(botLadderForGameSpec(excluded), null, `${excluded} must stay off bot ladders`);
  }
  // Legacy fog alias maps cleanly to dark-chess.
  assert.equal(botLadderForGameSpec('fog')?.id, 'bot-ladder-dark-chess');
});

test('bot ladder metal progression scales cleanly for short and full ladders', () => {
  assert.equal(botLadderMetalForRung(1, 1), 'platinum');
  assert.deepEqual(
    [1, 2, 3, 4].map((r) => botLadderMetalForRung(r, 4)),
    ['bronze', 'silver', 'gold', 'platinum'],
  );
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6, 7, 8, 9].map((r) => botLadderMetalForRung(r, 9)),
    ['bronze', 'bronze', 'silver', 'silver', 'gold', 'gold', 'platinum', 'platinum', 'platinum'],
  );
});

test('nextBotLadderRung advances up the ladder and excludes off-ladder bots', () => {
  // General Blunder is off-ladder.
  assert.equal(botLadderRungForEngine('xiangqi', 'fairy-stockfish-xiangqi-worst'), null);
  assert.equal(nextBotLadderRung('xiangqi', 'fairy-stockfish-xiangqi-worst'), null);

  const xqL4 = nextBotLadderRung('xiangqi', 'fairy-stockfish-xiangqi-level-4');
  assert.equal(xqL4?.current.rung, 4);
  assert.equal(xqL4?.next?.rung, 5);
  assert.equal(xqL4?.next?.engineId, 'fairy-stockfish-xiangqi-level-5');

  const xqL8 = nextBotLadderRung('xiangqi', 'fairy-stockfish-xiangqi-level-8');
  assert.equal(xqL8?.next?.rung, 9);
  assert.equal(xqL8?.next?.engineId, 'pikafish-xiangqi-level-8');
  assert.equal(xqL8?.next?.name, 'Pikafish');

  const xqTop = nextBotLadderRung('xiangqi', 'pikafish-xiangqi-level-8');
  assert.equal(xqTop?.current.rung, 9);
  assert.equal(xqTop?.next, null);

  // Single-bot ladder has no next rung.
  const fog = nextBotLadderRung('dark-chess', 'python-v2-v1.6');
  assert.equal(fog?.current.rung, 1);
  assert.equal(fog?.next, null);
});

test('matchBotLadderParticipant resolves engine_id, Misty multi-level, and legacy bot rows', () => {
  // Multi-level Misty uses engine_id, never bare subject_id 'misty'.
  assert.equal(
    matchBotLadderParticipant({
      variant: 'banqi',
      botSubjectType: 'bot',
      botSubjectId: 'misty',
      botEngineId: null,
    }),
    null,
  );
  assert.equal(
    matchBotLadderParticipant({
      variant: 'banqi',
      botSubjectType: 'bot',
      botSubjectId: 'misty',
      botEngineId: 'misty-banqi',
    })?.rung.rung,
    7,
  );
  // Single-bot Misty matches even without engine_id.
  assert.equal(
    matchBotLadderParticipant({
      variant: 'fog',
      botSubjectType: 'bot',
      botSubjectId: 'misty',
      botEngineId: null,
    })?.ladder.id,
    'bot-ladder-dark-chess',
  );
  // FFQ re-levelled old L8 counts as classical L7.
  assert.equal(
    matchBotLadderParticipant({
      variant: 'ffq-banqi',
      botSubjectType: 'bot',
      botSubjectId: 'misty',
      botEngineId: 'misty-ffq-banqi-level-8',
    })?.rung.rung,
    7,
  );
});

test('skipping levels awards rungs 1..N with earliest qualifying dates, and notifications collapse to highest rung', () => {
  const jan1 = new Date('2026-11-01T10:00:00Z');
  const jan2 = new Date('2026-11-02T10:00:00Z');
  const jan3 = new Date('2026-11-03T10:00:00Z');

  // Beat Level 5 first (Jan 1), then Level 2 (Jan 2), then Level 7 (Jan 3).
  const wins: Record<string, Record<number, AchievementFact>> = {};
  recordBotLadderWinFact(wins, 'bot-ladder-xiangqi', 5, {
    at: jan1,
    sourceKind: 'game',
    sourceId: 'xq_l5',
  });
  recordBotLadderWinFact(wins, 'bot-ladder-xiangqi', 2, {
    at: jan2,
    sourceKind: 'game',
    sourceId: 'xq_l2',
  });
  recordBotLadderWinFact(wins, 'bot-ladder-xiangqi', 7, {
    at: jan3,
    sourceKind: 'game',
    sourceId: 'xq_l7',
  });

  const awards = qualifyBotLadderLevels(wins);
  assert.deepEqual(
    awards.map((a) => [a.achievementId, a.sourceId, a.awardedAt.toISOString()]),
    [
      ['bot-ladder-xiangqi:1', 'xq_l5', jan1.toISOString()],
      ['bot-ladder-xiangqi:2', 'xq_l5', jan1.toISOString()],
      ['bot-ladder-xiangqi:3', 'xq_l5', jan1.toISOString()],
      ['bot-ladder-xiangqi:4', 'xq_l5', jan1.toISOString()],
      ['bot-ladder-xiangqi:5', 'xq_l5', jan1.toISOString()],
      ['bot-ladder-xiangqi:6', 'xq_l7', jan3.toISOString()],
      ['bot-ladder-xiangqi:7', 'xq_l7', jan3.toISOString()],
    ],
  );

  // Collapse simultaneous levels into ONE notification for the highest rung reached.
  const collapsed = collapseAchievementNotifications([
    ...awards,
    { achievementId: 'first-game', awardedAt: jan2, sourceKind: 'game' as const, sourceId: 'g1' },
  ]);
  assert.deepEqual(
    collapsed.map((row) => row.achievementId),
    ['bot-ladder-xiangqi:7', 'first-game'],
  );
});
