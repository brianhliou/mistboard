import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ADMIN_ONLY_STUDY_SPEC_IDS,
  ATOMIC_XIANGQI_SPEC_ID,
  BANQI_SPEC_ID,
  CANONICAL_VARIANT_ORDER,
  CHINESE_CHECKERS_SPEC_ID,
  CORRESPONDENCE_ELIGIBLE_SPEC_IDS,
  CORRESPONDENCE_RESTRICTED_SPEC_IDS,
  CRAZYHOUSE_XIANGQI_SPEC_ID,
  canonicalVariantOrderIndex,
  DARK_CHESS_SPEC_ID,
  DARK_XIANGQI_SPEC_ID,
  DUCK_XIANGQI_SPEC_ID,
  deriveLaunchLists,
  FFQ_BANQI_SPEC_ID,
  FLAG_GATED_STUDY_SPEC_IDS,
  FORTRESS_XIANGQI_SPEC_ID,
  GAME_SPECS,
  GO_SPEC_ID,
  GOMOKU_SPEC_ID,
  gameSpecForId,
  gameSpecForLegacyLiveRoom,
  isAdminOnlyStudySpecId,
  isCorrespondenceAllowlistedSpec,
  isCorrespondenceRatedSpec,
  isFlagGatedStudySpecId,
  isGameSpecId,
  isPublicGameSpec,
  isRatedPoolBase,
  isRetiredGameSpec,
  isStudyEligibleSpecId,
  JIEQI_SPEC_ID,
  JUNGLE_FLIP_SPEC_ID,
  JUNGLE_SPEC_ID,
  legacyLiveRoomForGameSpec,
  MAHJONG_SPEC_ID,
  maybeGameSpecForId,
  PLAYTEST_GAME_SPEC_IDS,
  publicSpecPredicate,
  RATED_POOL_BASES,
  type RatingVariant,
  RETIRED_GAME_SPEC_IDS,
  ratingPoolForSpec,
  STUDY_ELIGIBLE_SPEC_IDS,
  THREE_KINGDOMS_BANQI_SPEC_ID,
  XIANGQI_MAHJONG_SPEC_ID,
  XIANGQI_SPEC_ID,
} from './game-specs.js';
import { hasStartFen } from './start-fen.js';
import { FFQ_BANQI_RULES } from './variants-ffq-banqi.js';

test('canonical display order contains exactly the current public variant shelf', () => {
  assert.deepEqual(CANONICAL_VARIANT_ORDER, [
    XIANGQI_SPEC_ID,
    JIEQI_SPEC_ID,
    BANQI_SPEC_ID,
    FFQ_BANQI_SPEC_ID,
    THREE_KINGDOMS_BANQI_SPEC_ID,
    DUCK_XIANGQI_SPEC_ID,
    CRAZYHOUSE_XIANGQI_SPEC_ID,
    DARK_XIANGQI_SPEC_ID,
    DARK_CHESS_SPEC_ID,
    JUNGLE_SPEC_ID,
    JUNGLE_FLIP_SPEC_ID,
    CHINESE_CHECKERS_SPEC_ID,
    XIANGQI_MAHJONG_SPEC_ID,
    GOMOKU_SPEC_ID,
  ]);
});

test('Banqi, Fanfanqi, Three Kingdoms Banqi sort in that order on the public shelf', () => {
  assert.equal(CANONICAL_VARIANT_ORDER.includes(FFQ_BANQI_SPEC_ID), true);
  assert.ok(canonicalVariantOrderIndex(JIEQI_SPEC_ID) < canonicalVariantOrderIndex(BANQI_SPEC_ID));
  assert.ok(
    canonicalVariantOrderIndex(BANQI_SPEC_ID) < canonicalVariantOrderIndex(FFQ_BANQI_SPEC_ID),
  );
  assert.ok(
    canonicalVariantOrderIndex(FFQ_BANQI_SPEC_ID) <
      canonicalVariantOrderIndex(THREE_KINGDOMS_BANQI_SPEC_ID),
  );
  const publicByIndex = [...CANONICAL_VARIANT_ORDER].sort(
    (a, b) => canonicalVariantOrderIndex(a) - canonicalVariantOrderIndex(b),
  );
  assert.deepEqual(publicByIndex, [...CANONICAL_VARIANT_ORDER]);
});

test('Gomoku is a public casual, rated freestyle placement game', () => {
  const spec = gameSpecForId(GOMOKU_SPEC_ID);
  assert.equal(spec.publicName, 'Gomoku');
  assert.equal(spec.family, 'gomoku');
  assert.equal(spec.board, 'gomoku-15x15');
  assert.equal(spec.movement, 'gomoku-freestyle');
  assert.equal(spec.objective, 'five-in-a-row');
  assert.equal(spec.setup, 'empty');
  assert.equal(spec.visibility, 'open');
  assert.equal(spec.reserves, 'none');
  assert.equal(spec.dropPolicy, 'none');
  assert.equal(spec.runtimeStatus, 'live');
  assert.equal(spec.publicSurface, 'casual');
  assert.equal(spec.rated, true);
  assert.equal(spec.legacyLiveRoom, undefined);
  assert.equal(isPublicGameSpec(spec.id), true);
  assert.equal(ratingPoolForSpec(spec.id), 'gomoku');
  assert.equal(isRatedPoolBase('gomoku'), true);
  assert.equal(CANONICAL_VARIANT_ORDER.includes(spec.id), true);
  assert.equal(CORRESPONDENCE_ELIGIBLE_SPEC_IDS.includes(spec.id), true);
  assert.equal(isCorrespondenceAllowlistedSpec(spec.id), false);
  // Rated correspondence since 2026-12-01.
  assert.equal(isCorrespondenceRatedSpec(spec.id), true);
  assert.equal(isStudyEligibleSpecId(spec.id), true);
});

test('Gomoku is allowlisted while hidden and takes its shelf place only at launch', () => {
  assert.ok(PLAYTEST_GAME_SPEC_IDS.includes(GOMOKU_SPEC_ID));
  const hidden = deriveLaunchLists(
    publicSpecPredicate(
      GAME_SPECS.map((spec) =>
        spec.id === GOMOKU_SPEC_ID ? { ...spec, publicSurface: 'hidden' as const } : spec,
      ),
    ),
  );
  assert.ok(hidden.allowlisted.includes(GOMOKU_SPEC_ID));
  assert.ok(!hidden.canonicalVariantOrder.includes(GOMOKU_SPEC_ID));
  assert.ok(hidden.correspondenceAllowlisted.includes(GOMOKU_SPEC_ID));
  assert.ok(!hidden.correspondenceEligible.includes(GOMOKU_SPEC_ID));

  const launched = deriveLaunchLists(
    publicSpecPredicate(
      GAME_SPECS.map((spec) =>
        spec.id === GOMOKU_SPEC_ID ? { ...spec, publicSurface: 'casual' as const } : spec,
      ),
    ),
  );
  assert.ok(!launched.allowlisted.includes(GOMOKU_SPEC_ID));
  assert.deepEqual(launched.canonicalVariantOrder, [
    ...hidden.canonicalVariantOrder,
    GOMOKU_SPEC_ID,
  ]);
  assert.deepEqual(
    launched.correspondenceEligible.filter((id) => id !== GOMOKU_SPEC_ID),
    hidden.correspondenceEligible,
  );
  assert.ok(launched.correspondenceEligible.includes(GOMOKU_SPEC_ID));
  assert.ok(!launched.correspondenceAllowlisted.includes(GOMOKU_SPEC_ID));
});

test('current dark chess maps to the flagship chess spec', () => {
  const spec = gameSpecForId(DARK_CHESS_SPEC_ID);

  assert.equal(spec.publicName, 'Fog Chess');
  assert.equal(spec.family, 'chess');
  assert.equal(spec.board, 'chess-8x8');
  assert.equal(spec.movement, 'orthodox-chess');
  assert.equal(spec.objective, 'king-capture');
  assert.equal(spec.visibility, 'dark');
  assert.equal(spec.setup, 'standard');
  assert.equal(spec.reserves, 'none');
  assert.equal(spec.dropPolicy, 'none');
  assert.equal(spec.ratingPoolBase, 'fog');
  assert.equal(spec.publicSurface, 'casual');
  assert.equal(spec.runtimeStatus, 'live');
  assert.deepEqual(spec.legacyLiveRoom, { variant: 'dark-chess' });
});

test('Dark Xiangqi is a live separate family without live-room mapping', () => {
  const spec = gameSpecForId(DARK_XIANGQI_SPEC_ID);

  assert.equal(spec.publicName, 'Fog Xiangqi');
  assert.equal(spec.family, 'xiangqi');
  assert.equal(spec.board, 'xiangqi-9x10');
  assert.equal(spec.movement, 'xiangqi');
  assert.equal(spec.objective, 'general-capture');
  assert.equal(spec.visibility, 'dark');
  assert.equal(spec.setup, 'standard');
  assert.equal(spec.reserves, 'none');
  assert.equal(spec.dropPolicy, 'none');
  assert.equal(spec.ratingPoolBase, 'dark_xiangqi');
  assert.equal(spec.rated, true);
  assert.equal(spec.publicSurface, 'casual');
  assert.equal(spec.runtimeStatus, 'live');
  assert.equal(spec.legacyLiveRoom, undefined);
});

test('Jieqi is an xiangqi-family spec on its own hidden-identity axis', () => {
  const spec = gameSpecForId(JIEQI_SPEC_ID);

  assert.equal(spec.publicName, 'Jieqi');
  assert.equal(spec.family, 'xiangqi');
  assert.equal(spec.board, 'xiangqi-9x10');
  assert.equal(spec.movement, 'xiangqi');
  // Jieqi is the first checkmate + hidden-identity spec: identities hidden,
  // positions public (distinct from the fog 'dark' specs).
  assert.equal(spec.objective, 'checkmate');
  assert.equal(spec.visibility, 'hidden-identity');
  assert.equal(spec.setup, 'jieqi-deal');
  assert.equal(spec.reserves, 'none');
  assert.equal(spec.dropPolicy, 'none');
  assert.equal(spec.ratingPoolBase, 'jieqi');
  assert.equal(spec.publicSurface, 'casual');
  assert.equal(spec.runtimeStatus, 'live');
  assert.equal(spec.legacyLiveRoom, undefined);
});

test('Banqi is an xiangqi-family hidden-identity spec on the 8x4 board', () => {
  const spec = gameSpecForId(BANQI_SPEC_ID);

  assert.equal(spec.publicName, 'Banqi');
  assert.equal(spec.family, 'xiangqi');
  assert.equal(spec.board, 'banqi-8x4');
  assert.equal(spec.movement, 'banqi');
  // Banqi wins by leaving the opponent with no legal move (the general is not
  // royal), and like jieqi hides identities on a public board.
  assert.equal(spec.objective, 'last-mover');
  assert.equal(spec.visibility, 'hidden-identity');
  assert.equal(spec.setup, 'banqi-deal');
  assert.equal(spec.reserves, 'none');
  assert.equal(spec.dropPolicy, 'none');
  assert.equal(spec.ratingPoolBase, 'banqi');
  assert.equal(spec.publicSurface, 'casual');
  assert.equal(spec.runtimeStatus, 'live');
  assert.equal(spec.legacyLiveRoom, undefined);
});

test('composite specs are composed from rule modules', () => {
  const fortress = gameSpecForId(FORTRESS_XIANGQI_SPEC_ID);
  assert.equal(fortress.reserves, 'crazyhouse');
  assert.notEqual(fortress.dropPolicy, 'none');
});

test('FFQ banqi has canonical metadata matching its distinct kernel rules', () => {
  assert.equal(FFQ_BANQI_SPEC_ID, 'ffq-banqi');
  const spec = maybeGameSpecForId('ffq-banqi');
  assert.ok(spec, 'FFQ banqi must be a canonical spec');
  assert.deepEqual(spec, {
    id: 'ffq-banqi',
    publicName: 'Fanfanqi',
    family: 'xiangqi',
    board: `banqi-${FFQ_BANQI_RULES.board.width}x${FFQ_BANQI_RULES.board.height}`,
    movement: 'ffq-banqi',
    objective: 'hp-depletion',
    visibility: 'hidden-identity',
    setup: 'ffq-banqi-deal',
    reserves: 'none',
    dropPolicy: 'none',
    ratingPoolBase: 'ffq_banqi',
    rated: true,
    publicSurface: 'casual',
    runtimeStatus: 'live',
  });
  assert.equal(isGameSpecId(spec.id), true);
  assert.equal(gameSpecForId(FFQ_BANQI_SPEC_ID), spec);
  assert.equal(legacyLiveRoomForGameSpec(spec.id), null);
});

test('FFQ banqi is public, rated in its own pool live and by correspondence (2026-12-12), with observed studies', () => {
  const spec = maybeGameSpecForId('ffq-banqi');
  assert.ok(spec);
  assert.equal(isPublicGameSpec(spec.id), true);
  assert.equal(CANONICAL_VARIANT_ORDER.includes(spec.id), true);
  assert.equal(isRetiredGameSpec(spec.id), false);
  // Its own pool, never merged with plain banqi.
  assert.equal(ratingPoolForSpec(spec.id), 'ffq_banqi');
  assert.notEqual(ratingPoolForSpec(spec.id), ratingPoolForSpec(BANQI_SPEC_ID));
  assert.equal(isRatedPoolBase(spec.ratingPoolBase), true);
  assert.equal(CORRESPONDENCE_ELIGIBLE_SPEC_IDS.includes(spec.id), false);
  assert.equal(isCorrespondenceAllowlistedSpec(spec.id), false);
  assert.equal(isCorrespondenceRatedSpec(spec.id), true);
  assert.equal(isStudyEligibleSpecId(spec.id), true);
  assert.equal(isAdminOnlyStudySpecId(spec.id), false);
  assert.equal(hasStartFen(spec.id), false, 'the observer FEN is not an import format');
});

test('game spec ids are unique and discoverable', () => {
  const ids = GAME_SPECS.map((spec) => spec.id);
  assert.equal(new Set(ids).size, ids.length);

  assert.equal(isGameSpecId('dark-chess'), true);
  assert.equal(isGameSpecId('dark-xiangqi'), true);
  assert.equal(isGameSpecId('banqi'), true);
  assert.equal(isGameSpecId('not-a-spec'), false);
  assert.equal(maybeGameSpecForId('not-a-spec'), null);
});

test('legacy live-room inputs map to Fog Chess, the only chess-shell spec left', () => {
  assert.equal(gameSpecForLegacyLiveRoom({ variant: 'dark-chess' }).id, DARK_CHESS_SPEC_ID);
  assert.equal(gameSpecForLegacyLiveRoom({ variant: 'chess' }).id, DARK_CHESS_SPEC_ID);
  assert.equal(gameSpecForLegacyLiveRoom({ variant: 'unknown' }).id, DARK_CHESS_SPEC_ID);
});

test('current live specs can be converted back to the existing room wire shape', () => {
  assert.deepEqual(legacyLiveRoomForGameSpec(DARK_CHESS_SPEC_ID), { variant: 'dark-chess' });
  assert.equal(legacyLiveRoomForGameSpec(DARK_XIANGQI_SPEC_ID), null);
});

test('RATED_POOL_BASES derives from the rated flag and matches the RatingVariant union', () => {
  // The runtime set is exactly the ratingPoolBase of every `rated: true` spec.
  const fromFlag = GAME_SPECS.filter((spec) => spec.rated).map((spec) => spec.ratingPoolBase);
  assert.deepEqual([...RATED_POOL_BASES].sort(), [...fromFlag].sort());

  // The compile-time RatingVariant union must match the runtime set. This Record
  // literal forces every union member to appear exactly once (a missing or extra
  // member is a compile error); comparing its keys to RATED_POOL_BASES guards the
  // type, the `rated` flags, and the user_ratings CHECK migration against drift.
  const unionMembers: Record<RatingVariant, true> = {
    fog: true,
    dark_xiangqi: true,
    jieqi: true,
    banqi: true,
    jungle: true,
    jungle_flip: true,
    three_kingdoms_banqi: true,
    fortress_xiangqi: true,
    xiangqi: true,
    duck_xiangqi: true,
    atomic_xiangqi: true,
    crazyhouse_xiangqi: true,
    xiangqi_mahjong: true,
    gomoku: true,
    chinese_checkers: true,
    go: true,
    ffq_banqi: true,
  };
  assert.deepEqual(Object.keys(unionMembers).sort(), [...RATED_POOL_BASES].sort());
});

test('Three Kingdoms Banqi has its own rating pool, live and correspondence (2026-12-01)', () => {
  assert.equal(ratingPoolForSpec(THREE_KINGDOMS_BANQI_SPEC_ID), 'three_kingdoms_banqi');
  assert.equal(isRatedPoolBase('three_kingdoms_banqi'), true);
  assert.equal(isCorrespondenceRatedSpec(THREE_KINGDOMS_BANQI_SPEC_ID), true);
});

test('Chinese checkers is launched with its own rating pool, rated live and by correspondence (#1232)', () => {
  assert.equal(ratingPoolForSpec(CHINESE_CHECKERS_SPEC_ID), 'chinese_checkers');
  assert.equal(isRatedPoolBase('chinese_checkers'), true);
  assert.equal(isPublicGameSpec(CHINESE_CHECKERS_SPEC_ID), true);
  assert.equal(isCorrespondenceRatedSpec(CHINESE_CHECKERS_SPEC_ID), true);
  assert.ok(CORRESPONDENCE_ELIGIBLE_SPEC_IDS.includes(CHINESE_CHECKERS_SPEC_ID));
});

test('Go has its own rating pool, rated live and by correspondence while hidden (#1231)', () => {
  assert.equal(ratingPoolForSpec(GO_SPEC_ID), 'go');
  assert.equal(isRatedPoolBase('go'), true);
  assert.equal(isPublicGameSpec(GO_SPEC_ID), false);
  assert.equal(isCorrespondenceRatedSpec(GO_SPEC_ID), true);
});

test('ratingPoolForSpec is rated for launched pools and null for casual-only specs', () => {
  assert.equal(ratingPoolForSpec(DARK_CHESS_SPEC_ID), 'fog');
  assert.equal(ratingPoolForSpec(JIEQI_SPEC_ID), 'jieqi');
  assert.equal(ratingPoolForSpec(BANQI_SPEC_ID), 'banqi');
  assert.equal(ratingPoolForSpec(DARK_XIANGQI_SPEC_ID), 'dark_xiangqi');
  assert.equal(ratingPoolForSpec(JUNGLE_SPEC_ID), 'jungle');
  assert.equal(ratingPoolForSpec(JUNGLE_FLIP_SPEC_ID), 'jungle_flip');
  assert.equal(ratingPoolForSpec(ATOMIC_XIANGQI_SPEC_ID), 'atomic_xiangqi');
  assert.equal(ratingPoolForSpec(CRAZYHOUSE_XIANGQI_SPEC_ID), 'crazyhouse_xiangqi');
  assert.equal(isRatedPoolBase('jieqi'), true);
  assert.equal(isRatedPoolBase('jungle'), true);
  assert.equal(isRatedPoolBase('jungle_flip'), true);
  assert.equal(isRatedPoolBase('dark_xiangqi'), true);
  assert.equal(isRatedPoolBase('not-a-pool'), false);
});

test('every study-eligible spec is a real spec that can be rooted at a position', () => {
  for (const id of STUDY_ELIGIBLE_SPEC_IDS) {
    assert.ok(maybeGameSpecForId(id), `${id} is not a real game spec`);
    assert.equal(isStudyEligibleSpecId(id), true);
    // Fanfanqi persists its four public setup observations and observed
    // outcomes. The other variants pin their start through a FEN.
    assert.equal(
      hasStartFen(id),
      id !== FFQ_BANQI_SPEC_ID,
      `${id} has an unexpected study root format`,
    );
  }
  // The hidden-deal variants are IN now, and they are the reason the assertion
  // above exists rather than a hardcoded list.
  for (const id of [BANQI_SPEC_ID, JIEQI_SPEC_ID, JUNGLE_FLIP_SPEC_ID]) {
    assert.equal(isStudyEligibleSpecId(id), true, `${id} should be study-eligible`);
  }
  // Study-only chess (2026-09-20): eligible for a chapter, never for a room.
  assert.equal(isStudyEligibleSpecId('chess'), true);
  assert.equal(isStudyEligibleSpecId('not-a-variant'), false);
  assert.equal(isStudyEligibleSpecId(''), false);
});

// The retired set is derived from the entries' own runtimeStatus, so this is
// the one list of what is going (docs-private/variant-retirement-plan.md, #396).
test('retired specs: Fortress, Atomic Xiangqi and Mahjong, hidden but still resolvable', () => {
  // Closed to new games, kept so finished games stay readable.
  assert.deepEqual(
    [...RETIRED_GAME_SPEC_IDS],
    [FORTRESS_XIANGQI_SPEC_ID, MAHJONG_SPEC_ID, ATOMIC_XIANGQI_SPEC_ID],
  );
  for (const id of RETIRED_GAME_SPEC_IDS) {
    assert.equal(gameSpecForId(id).publicSurface, 'hidden', id);
    assert.equal(gameSpecForId(id).runtimeStatus, 'retired', id);
    assert.equal(isRetiredGameSpec(id), true, id);
    assert.ok(!CANONICAL_VARIANT_ORDER.includes(id), id);
    assert.ok(!CORRESPONDENCE_ELIGIBLE_SPEC_IDS.includes(id), id);
  }
  for (const id of [XIANGQI_SPEC_ID, DARK_CHESS_SPEC_ID, JIEQI_SPEC_ID, BANQI_SPEC_ID]) {
    assert.equal(isRetiredGameSpec(id), false, id);
  }
  assert.equal(isRetiredGameSpec('no-such-spec'), false);
});

test('rated correspondence requires eligibility and an active pool, with no per-variant exception', () => {
  // The one predicate the seek route, the rating bucket and the web Rated toggle share.
  // Gomoku and Three Kingdoms Banqi joined on 2026-12-01: nothing is carved out by id.
  // A restricted spec that is not allowlisted (Chinese checkers behind its flag,
  // #1232) counts as offered; its seek route keeps the flag gate.
  for (const spec of GAME_SPECS) {
    const offered =
      CORRESPONDENCE_ELIGIBLE_SPEC_IDS.includes(spec.id) ||
      (CORRESPONDENCE_RESTRICTED_SPEC_IDS.includes(spec.id) &&
        !isCorrespondenceAllowlistedSpec(spec.id));
    const expected = offered && ratingPoolForSpec(spec.id) !== null;
    assert.equal(isCorrespondenceRatedSpec(spec.id), expected, spec.id);
  }
  assert.equal(isCorrespondenceRatedSpec(XIANGQI_SPEC_ID), true);
  assert.equal(isCorrespondenceRatedSpec(DARK_CHESS_SPEC_ID), true);
  assert.equal(isCorrespondenceRatedSpec(GOMOKU_SPEC_ID), true);
  assert.equal(isCorrespondenceRatedSpec(THREE_KINGDOMS_BANQI_SPEC_ID), true);
  // A live-rated spec that is not correspondence-eligible is not rated by correspondence.
  if (!CORRESPONDENCE_ELIGIBLE_SPEC_IDS.includes(JIEQI_SPEC_ID)) {
    assert.equal(isCorrespondenceRatedSpec(JIEQI_SPEC_ID), false);
  }
  assert.equal(isCorrespondenceRatedSpec('not-a-spec'), false);
  assert.equal(isCorrespondenceRatedSpec(null), false);
  assert.equal(isCorrespondenceRatedSpec(undefined), false);
});

test('Xiangqi Mahjong is not played by correspondence, publicly or by allowlist', () => {
  // Brian, 2026-10-25: held out at launch; the tenant's correspondence binding stays.
  assert.equal(CORRESPONDENCE_ELIGIBLE_SPEC_IDS.includes(XIANGQI_MAHJONG_SPEC_ID), false);
  assert.equal(isCorrespondenceAllowlistedSpec(XIANGQI_MAHJONG_SPEC_ID), false);
  assert.equal(isCorrespondenceRatedSpec(XIANGQI_MAHJONG_SPEC_ID), false);
});

test('admin-only study variants are study-eligible and not yet launched', () => {
  assert.deepEqual(ADMIN_ONLY_STUDY_SPEC_IDS, [GO_SPEC_ID]);
  for (const id of ADMIN_ONLY_STUDY_SPEC_IDS) {
    assert.equal(isStudyEligibleSpecId(id), true, `${id} is admin-only but has no study board`);
    // A launch flips publicSurface; this fails until the same change lets
    // everyone at the variant's studies by dropping the id from the list.
    assert.equal(
      isPublicGameSpec(id),
      false,
      `${id} launched but its studies are still admin-only`,
    );
    // The list queries splice the ids into SQL as literals.
    assert.match(id, /^[a-z0-9-]+$/);
  }
  assert.equal(isAdminOnlyStudySpecId(THREE_KINGDOMS_BANQI_SPEC_ID), false);
  assert.equal(isAdminOnlyStudySpecId(BANQI_SPEC_ID), false);
  assert.equal(isAdminOnlyStudySpecId('three-kingdoms-banqi '), false);
});

test('Gomoku studies are public and position-rooted', () => {
  assert.equal(isStudyEligibleSpecId(GOMOKU_SPEC_ID), true);
  assert.equal(hasStartFen(GOMOKU_SPEC_ID), true);
  assert.equal(isPublicGameSpec(GOMOKU_SPEC_ID), true);
  assert.equal(isAdminOnlyStudySpecId(GOMOKU_SPEC_ID), false);
});

test('Go studies are admin-only until launch and position-rooted', () => {
  assert.equal(isStudyEligibleSpecId(GO_SPEC_ID), true);
  assert.equal(hasStartFen(GO_SPEC_ID), true);
  assert.equal(isPublicGameSpec(GO_SPEC_ID), false);
  assert.equal(isAdminOnlyStudySpecId(GO_SPEC_ID), true);
});

test('Chinese checkers studies are position-rooted and, since launch, not flag-gated (#1232)', () => {
  assert.equal(isStudyEligibleSpecId(CHINESE_CHECKERS_SPEC_ID), true);
  assert.equal(hasStartFen(CHINESE_CHECKERS_SPEC_ID), true);
  assert.equal(isPublicGameSpec(CHINESE_CHECKERS_SPEC_ID), true);
  assert.equal(isAdminOnlyStudySpecId(CHINESE_CHECKERS_SPEC_ID), false);
  assert.equal(isFlagGatedStudySpecId(CHINESE_CHECKERS_SPEC_ID), false);
  // The list is the unlaunched ones only: every launched study variant is ungated.
  for (const id of STUDY_ELIGIBLE_SPEC_IDS) {
    assert.equal(isFlagGatedStudySpecId(id), false, `${id} is not flag-gated`);
  }
  for (const id of FLAG_GATED_STUDY_SPEC_IDS) {
    assert.ok(isStudyEligibleSpecId(id), `${id} is gated but not study-eligible`);
    assert.equal(isPublicGameSpec(id), false, `${id} is public but still flag-gated`);
    assert.match(id, /^[a-z0-9-]+$/);
  }
  assert.equal(isFlagGatedStudySpecId('chinese-checkers '), false);
});

test('hidden banqi correspondence derives a restricted set, separate from grants and public play', () => {
  // Go 9x9 (#1231) joins as an admin-only restricted spec; it has a rating
  // pool, so its correspondence may be rated. FFQ banqi is restricted as
  // tenant-gated and rated in its own pool since 2026-12-12. Chinese checkers
  // (#1232) left this set at its launch.
  assert.deepEqual(CORRESPONDENCE_RESTRICTED_SPEC_IDS, [FFQ_BANQI_SPEC_ID, GO_SPEC_ID]);
  for (const id of CORRESPONDENCE_RESTRICTED_SPEC_IDS) {
    assert.equal(CORRESPONDENCE_ELIGIBLE_SPEC_IDS.includes(id), false);
    assert.equal(isCorrespondenceRatedSpec(id), true, id);
    assert.equal(isCorrespondenceAllowlistedSpec(id), false);
  }
  assert.ok(CORRESPONDENCE_ELIGIBLE_SPEC_IDS.includes(THREE_KINGDOMS_BANQI_SPEC_ID));
  assert.equal(isCorrespondenceAllowlistedSpec(THREE_KINGDOMS_BANQI_SPEC_ID), false);
  assert.equal(isCorrespondenceRatedSpec(THREE_KINGDOMS_BANQI_SPEC_ID), true);
  // Exercise the pre-launch policy independently of TK's current public state.
  const hidden = deriveLaunchLists((id) =>
    id === THREE_KINGDOMS_BANQI_SPEC_ID ? false : isPublicGameSpec(id),
  );
  assert.ok(hidden.correspondenceRestricted.includes(THREE_KINGDOMS_BANQI_SPEC_ID));
  assert.ok(!hidden.correspondenceEligible.includes(THREE_KINGDOMS_BANQI_SPEC_ID));
});
