import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { gameSpecForId } from '@mistboard/game';
import './gomoku-registration.js';
import { clearBotDirectoryCache } from './bot-directory-cache.js';
import { loadBotRatingPins, stampBotRatingSourceRef } from './bot-rating-provenance.js';
import { listBotRatingSnapshots, promoteBotRatingSnapshots } from './bot-rating-snapshots.js';
import { mistyLevelForEngine } from './first-party-bots.js';
import { JUNGLE_PLAYABLE_MISTY_TIERS } from './jungle-engine.js';
import {
  getGameSummary,
  getPublicBotProfile,
  listPublicBots,
  recordGameEnd,
} from './persistence.js';
import { SEAT_WIN_RESULT } from './persistence-counted-games.js';
import type { GameParticipantColor } from './persistence-games.js';
import {
  assert,
  definePersistenceTests,
  pg,
  TEST_DATABASE_URL,
  test,
} from './persistence-test-support.js';
import { tryHandle as tryHandleBotsRoute } from './routes/bots.js';
import { XMJ_BOT_CLIENT_ID } from './server-xiangqi-mahjong-bots.js';
import { buildTenantGameSummary } from './variant-tenant/events.js';
import { appendTenantRuntimeEvent } from './variant-tenant/runtime.js';
import { createXiangqiMahjongRoom, xiangqiMahjongRooms } from './xiangqi-mahjong-registration.js';
import { xiangqiMahjongTenant } from './xiangqi-mahjong-tenant.js';

type ResponseCapture = {
  body: string;
  headers: Record<string, string | string[]>;
  status: number | null;
};

definePersistenceTests('bot profiles', () => {
  test('reattributes historical Three Kingdoms and FFQ seats to Misty in bot API records', async (t) => {
    const variants = ['three-kingdoms-banqi', 'ffq-banqi'] as const;
    for (const variant of variants) {
      const spec = gameSpecForId(variant);
      const previous = spec.publicSurface;
      spec.publicSurface = 'casual';
      t.after(() => {
        spec.publicSurface = previous;
      });
    }
    await insertBotProfile('misty', 'Misty', 'public', {
      supportedGameSpecIds: ['dark-chess', 'ffq-banqi'],
    });
    const seed = async (
      id: string,
      variant: string,
      engineId: string,
      subjectType: 'engine-version' | 'bot' | 'guest' = 'engine-version',
      visibility: 'public' | 'private' = 'public',
    ) =>
      recordGameEnd(id, {
        variant,
        mode: 'pve',
        result: 'black-wins',
        termination: 'resignation',
        plyCount: 20,
        startedAt: new Date('2026-11-16T00:00:00Z'),
        endedAt: new Date('2026-11-16T00:10:00Z'),
        whiteClient: 'human',
        blackClient: engineId,
        whiteName: 'Guest',
        blackName: 'Old engine',
        corpusId: null,
        rated: false,
        visibility,
        participants: [
          { color: 'red', displayName: 'Guest', subjectType: 'guest', subjectId: null, visibility },
          {
            color: 'black',
            displayName: 'Old engine',
            subjectType,
            subjectId: subjectType === 'bot' ? 'misty' : engineId,
            engineId: subjectType === 'bot' ? engineId : null,
            engineVersion: '0.2.0',
            visibility,
          },
        ],
      });
    for (const variant of variants) {
      for (let level = 1; level <= 8; level += 1) {
        await seed(`${variant}-${level}`, variant, `misty-${variant}-level-${level}`);
      }
    }
    await seed('tk-unnumbered', variants[0], 'misty-three-kingdoms-banqi');
    await seed('ffq-already-bot', variants[1], 'misty-ffq-banqi-level-4', 'bot');
    await seed(
      'private-tk',
      variants[0],
      'misty-three-kingdoms-banqi-level-1',
      'engine-version',
      'private',
    );
    await seed('human-id', variants[0], 'misty-three-kingdoms-banqi-level-1', 'guest');
    await seed('wrong-variant', variants[0], 'misty-ffq-banqi-level-1');
    await seed('unknown-tier', variants[1], 'misty-ffq-banqi-level-9');

    const migration = readFileSync(
      new URL('../migrations/207_misty_three_kingdoms_ffq_attribution.sql', import.meta.url),
      'utf8',
    );
    const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    try {
      // Model a correctly attributed FFQ row written before level snapshots.
      await client.query(
        "UPDATE game_participants SET bot_level = NULL WHERE game_id = 'ffq-already-bot'",
      );
      await client.query(migration);
      const snapshot = async () =>
        (await client.query('SELECT * FROM game_participants ORDER BY game_id, color')).rows;
      const once = await snapshot();
      await client.query(migration);
      assert.deepEqual(await snapshot(), once, 'the backfill is idempotent');
      for (const variant of variants) {
        for (let level = 1; level <= 8; level += 1) {
          const row = once.find(
            (row) => row.game_id === `${variant}-${level}` && row.color === 'black',
          );
          assert.ok(row);
          assert.equal(row.subject_type, 'bot');
          assert.equal(row.subject_id, 'misty');
          assert.equal(row.engine_id, `misty-${variant}-level-${level}`);
          assert.equal(row.engine_version, '0.2.0');
          assert.equal(row.display_name, `Misty Level ${level}`);
          assert.equal(row.bot_level, level);
          assert.equal(row.visibility, 'public');
        }
      }
      const historic = once.find((row) => row.game_id === 'tk-unnumbered' && row.color === 'black');
      assert.equal(historic?.subject_id, 'misty');
      assert.equal(historic?.engine_id, 'misty-three-kingdoms-banqi');
      assert.equal(historic?.bot_level, null);
      assert.equal(
        once.find((row) => row.game_id === 'ffq-already-bot' && row.color === 'black')?.bot_level,
        4,
      );
      const privateSeat = once.find((row) => row.game_id === 'private-tk' && row.color === 'black');
      assert.equal(privateSeat?.subject_id, 'misty');
      assert.equal(privateSeat?.visibility, 'private');
      for (const id of ['human-id', 'wrong-variant', 'unknown-tier']) {
        const row = once.find((row) => row.game_id === id && row.color === 'black');
        assert.equal(row?.subject_type, id === 'human-id' ? 'guest' : 'engine-version');
        assert.equal(row?.display_name, 'Old engine');
      }
    } finally {
      await client.end();
    }
    const expected = { games: 9, wins: 9, losses: 0, draws: 0 };
    const profile = await getPublicBotProfile('misty');
    const listed = (await listPublicBots()).find((bot) => bot.id === 'misty');
    for (const variant of variants) {
      assert.deepEqual(profile?.recordsByGameSpecId[variant], expected);
      assert.deepEqual(listed?.recordsByGameSpecId[variant], expected);
      assert.equal(profile?.gamesByGameSpecId[variant]?.length, 9);
    }
    const response = await routeGet('/api/bots/misty');
    assert.equal(response.status, 200);
    const bot = JSON.parse(response.body).bot;
    for (const variant of variants) {
      assert.deepEqual(bot.recordsByGameSpecId[variant], expected);
      assert.equal(bot.gamesByGameSpecId[variant].length, 9);
    }
    // The moved seats keep their levels, so /bots splits these games by level
    // as it does Banqi's: one win at each level, the second Level 4 win on the
    // already-attributed FFQ seat, and the unnumbered TK engine apart. FFQ's
    // eight-level rungs were re-levelled (#1331): old L5-L8 count under no
    // level, since today's L7 searches 1M nodes.
    const win = (level: number | null, games = 1) => ({
      level,
      games,
      wins: games,
      losses: 0,
      draws: 0,
    });
    const levels = [1, 2, 3, 4, 5, 6, 7, 8];
    const expectedLevels = {
      'three-kingdoms-banqi': [...levels.map((level) => win(level)), win(null)],
      'ffq-banqi': [win(1), win(2), win(3), win(4, 2), win(null, 4)],
    };
    for (const variant of variants) {
      assert.deepEqual(profile?.levelRecordsByGameSpecId[variant], expectedLevels[variant]);
      assert.deepEqual(listed?.levelRecordsByGameSpecId[variant], expectedLevels[variant]);
      assert.deepEqual(bot.levelRecordsByGameSpecId[variant], expectedLevels[variant]);
    }
  });

  test("a Fanfanqi level record counts only games at the level's current strength (#1331)", async (t) => {
    const spec = gameSpecForId('ffq-banqi');
    const previous = spec.publicSurface;
    spec.publicSurface = 'casual';
    t.after(() => {
      spec.publicSurface = previous;
    });
    await insertBotProfile('misty', 'Misty', 'public', {
      supportedGameSpecIds: ['dark-chess', 'ffq-banqi'],
    });
    const seed = (id: string, engineId: string, result: 'black-wins' | 'white-wins') =>
      recordGameEnd(id, {
        variant: 'ffq-banqi',
        mode: 'pve',
        result,
        termination: 'resignation',
        plyCount: 20,
        startedAt: new Date('2026-11-20T00:00:00Z'),
        endedAt: new Date('2026-11-20T00:10:00Z'),
        whiteClient: 'human',
        blackClient: engineId,
        whiteName: 'Guest',
        blackName: 'Misty',
        corpusId: null,
        rated: false,
        visibility: 'public',
        participants: [
          {
            color: 'red',
            displayName: 'Guest',
            subjectType: 'guest',
            subjectId: null,
            visibility: 'public',
          },
          {
            color: 'black',
            displayName: 'Misty',
            subjectType: 'bot',
            subjectId: 'misty',
            engineId,
            engineVersion: '0.1.0',
            visibility: 'public',
          },
        ],
      });
    await seed('ffq-old-7', 'misty-ffq-banqi-level-7', 'white-wins');
    await seed('ffq-old-8', 'misty-ffq-banqi-level-8', 'black-wins');
    await seed('ffq-new-7', 'misty-ffq-banqi-classical-level-7', 'black-wins');
    // Rows written before the re-level stored the old ladder's level.
    const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    try {
      await client.query(
        `UPDATE game_participants
            SET bot_level = substring(engine_id FROM '-level-([1-8])$')::smallint
          WHERE game_id IN ('ffq-old-7', 'ffq-old-8') AND color = 'black'`,
      );
    } finally {
      await client.end();
    }
    const listed = (await listPublicBots()).find((bot) => bot.id === 'misty');
    const profile = await getPublicBotProfile('misty');
    const expected = [
      // The new Level 7.
      { level: 7, games: 1, wins: 1, losses: 0, draws: 0 },
      // The old 25k-node Level 7 and 50k-node Level 8 count under no level.
      { level: null, games: 2, wins: 1, losses: 1, draws: 0 },
    ];
    assert.deepEqual(listed?.levelRecordsByGameSpecId['ffq-banqi'], expected);
    assert.deepEqual(profile?.levelRecordsByGameSpecId['ffq-banqi'], expected);
    // The variant total still counts every game.
    assert.deepEqual(profile?.recordsByGameSpecId['ffq-banqi'], {
      games: 3,
      wins: 2,
      losses: 1,
      draws: 0,
    });
  });

  test('unlists retired Rapfi from /api/bots while preserving finished strongest games', async (t) => {
    const previousFlag = process.env.MISTBOARD_GOMOKU_ENABLED;
    const spec = gameSpecForId('gomoku');
    const previousSurface = spec.publicSurface;
    t.after(() => {
      if (previousFlag === undefined) delete process.env.MISTBOARD_GOMOKU_ENABLED;
      else process.env.MISTBOARD_GOMOKU_ENABLED = previousFlag;
      spec.publicSurface = previousSurface;
    });
    process.env.MISTBOARD_GOMOKU_ENABLED = 'true';
    spec.publicSurface = 'casual';
    const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    try {
      for (const file of ['191_rapfi_bot_profiles.sql', '205_rapfi_strongest_bot.sql']) {
        await client.query(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
      }
      await recordGameEnd('gmk_retired_rapfi', {
        variant: 'gomoku',
        mode: 'pve',
        result: 'black-wins',
        termination: 'resignation',
        plyCount: 20,
        startedAt: new Date('2026-11-17T00:00:00Z'),
        endedAt: new Date('2026-11-17T00:10:00Z'),
        whiteClient: 'human',
        blackClient: 'rapfi-strongest',
        whiteName: 'Guest',
        blackName: 'Rapfi',
        corpusId: null,
        visibility: 'public',
        participants: [
          {
            color: 'white',
            displayName: 'Guest',
            subjectType: 'guest',
            subjectId: null,
            visibility: 'public',
          },
          {
            color: 'black',
            displayName: 'Rapfi',
            subjectType: 'bot',
            subjectId: 'rapfi',
            engineId: 'rapfi-strongest',
            visibility: 'public',
          },
        ],
      });
      const historical = await getGameSummary('gmk_retired_rapfi');
      assert.equal(
        historical?.participants.find((seat) => seat.color === 'black')?.displayName,
        'Rapfi',
      );
      const ladderBefore = (
        await client.query("SELECT * FROM bot_profiles WHERE id <> 'rapfi' ORDER BY id")
      ).rows;
      const profileBefore = (
        await client.query(
          "SELECT display_name, active_engine_id FROM bot_profiles WHERE id = 'rapfi'",
        )
      ).rows;
      assert.ok(
        JSON.parse((await routeGet('/api/bots')).body).bots.some(
          (bot: { id: string }) => bot.id === 'rapfi',
        ),
      );
      const migration = readFileSync(
        new URL('../migrations/206_unlist_rapfi_bot.sql', import.meta.url),
        'utf8',
      );
      await client.query(migration);
      assert.equal(
        (await client.query(migration)).rowCount,
        0,
        'rerunning the migration changes nothing',
      );
      assert.deepEqual(
        (await client.query("SELECT * FROM bot_profiles WHERE id <> 'rapfi' ORDER BY id")).rows,
        ladderBefore,
      );
      assert.deepEqual(
        (
          await client.query(
            "SELECT display_name, active_engine_id FROM bot_profiles WHERE id = 'rapfi'",
          )
        ).rows,
        profileBefore,
      );
      assert.equal(
        (await client.query("SELECT visibility FROM bot_profiles WHERE id = 'rapfi'")).rows[0]
          ?.visibility,
        'unlisted',
      );
      // A deploy restarts the server, which empties the directory cache.
      clearBotDirectoryCache();
      const response = await routeGet('/api/bots');
      assert.equal(response.status, 200);
      const bots = JSON.parse(response.body).bots;
      assert.ok(!bots.some((bot: { id: string }) => bot.id === 'rapfi'));
      assert.deepEqual(
        bots.map((bot: { id: string }) => bot.id).sort(),
        Array.from({ length: 8 }, (_, i) => `rapfi-level-${i + 1}`),
      );
      assert.equal((await routeGet('/api/bots/rapfi')).status, 404);
      assert.equal(await getPublicBotProfile('rapfi'), null);
      assert.deepEqual(await getGameSummary('gmk_retired_rapfi'), historical);
      const player = historical?.participants.find((seat) => seat.color === 'black');
      assert.equal(player?.subjectId, 'rapfi');
      // Summaries never expose engine ids; the stored seat keeps its provenance.
      assert.equal(
        (
          await client.query(
            "SELECT engine_id FROM game_participants WHERE game_id = 'gmk_retired_rapfi' AND color = 'black'",
          )
        ).rows[0]?.engine_id,
        'rapfi-strongest',
      );
    } finally {
      await client.end();
    }
  });

  test('splits Misty records by stored level without attributing unlabelled games to a level', async () => {
    await insertBotProfile('misty', 'Misty', 'public', {
      gameSpecId: 'jungle-flip',
      supportedGameSpecIds: ['jungle-flip', 'banqi', 'jungle'],
    });
    const seed = async (
      id: string,
      variant: string,
      engineId: string | null,
      result: 'black-wins' | 'white-wins' | 'draw',
      overrides: Partial<Parameters<typeof recordGameEnd>[1]> = {},
    ) =>
      recordGameEnd(id, {
        variant,
        mode: 'pve',
        result,
        termination: result === 'draw' ? 'draw' : 'king-captured',
        plyCount: 20,
        startedAt: new Date('2026-11-01T00:00:00Z'),
        endedAt: new Date('2026-11-01T00:10:00Z'),
        whiteClient: 'human',
        blackClient: engineId,
        whiteName: 'Guest',
        blackName: 'Misty',
        corpusId: null,
        visibility: 'public',
        participants: [
          {
            color: 'white',
            displayName: 'Guest',
            subjectType: 'guest',
            subjectId: null,
            visibility: 'public',
          },
          {
            color: 'black',
            displayName: 'Misty',
            subjectType: 'bot',
            subjectId: 'misty',
            engineId,
            visibility: 'public',
          },
        ],
        ...overrides,
      });
    await seed('level-1-win', 'jungle-flip', 'misty-jungle-flip-level-1', 'black-wins');
    await seed('level-8-loss', 'jungle-flip', 'misty-jungle-flip-level-8', 'white-wins');
    let listed = (await listPublicBots()).find((bot) => bot.id === 'misty');
    const records = (bot: typeof listed) => bot?.levelRecordsByGameSpecId;
    assert.deepEqual(records(listed)?.['jungle-flip'], [
      { level: 1, games: 1, wins: 1, losses: 0, draws: 0 },
      { level: 8, games: 1, wins: 0, losses: 1, draws: 0 },
    ]);
    await seed('no-level', 'jungle-flip', null, 'draw');
    await seed('legacy-alias', 'jungle-flip', 'misty-jungle-flip', 'draw');
    // A stored row without a level keeps it when the game is recorded again
    // with the same engine id, and is reported apart from the numbered levels.
    const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    try {
      await client.query(
        "UPDATE game_participants SET bot_level = NULL WHERE game_id = 'legacy-alias'",
      );
    } finally {
      await client.end();
    }
    await seed('legacy-alias', 'jungle-flip', 'misty-jungle-flip', 'draw');
    await seed('current-alias', 'banqi', 'misty-banqi', 'black-wins');
    // Classical Jungle records its level too; its full-strength id is Level 7.
    await seed('jungle-level-3', 'jungle', 'misty-jungle-classical-level-3', 'white-wins');
    await seed('jungle-level-7', 'jungle', 'misty-jungle-level-2', 'black-wins');
    await seed('too-short', 'jungle-flip', 'misty-jungle-flip-level-1', 'black-wins', {
      plyCount: 1,
    });
    await seed('eve', 'jungle-flip', 'misty-jungle-flip-level-1', 'black-wins', { mode: 'eve' });
    await seed('private', 'jungle-flip', 'misty-jungle-flip-level-1', 'black-wins', {
      visibility: 'private',
    });
    await seed('internal', 'jungle-flip', 'misty-jungle-flip-level-1', 'black-wins', {
      corpusId: 'internal-banqi-provider',
    });
    await seed('prelaunch', 'jungle-flip', 'misty-jungle-flip-level-1', 'black-wins', {
      endedAt: new Date('2026-01-01'),
    });
    listed = (await listPublicBots()).find((bot) => bot.id === 'misty');
    const profile = await getPublicBotProfile('misty');
    assert.deepEqual(profile?.levelRecordsByGameSpecId, records(listed));
    assert.deepEqual(records(listed)?.['jungle-flip'], [
      { level: 1, games: 1, wins: 1, losses: 0, draws: 0 },
      { level: 8, games: 1, wins: 0, losses: 1, draws: 0 },
      { level: null, games: 2, wins: 0, losses: 0, draws: 2 },
    ]);
    assert.deepEqual(records(listed)?.banqi, [
      { level: 7, games: 1, wins: 1, losses: 0, draws: 0 },
    ]);
    assert.deepEqual(records(listed)?.jungle, [
      { level: 3, games: 1, wins: 0, losses: 1, draws: 0 },
      { level: 7, games: 1, wins: 1, losses: 0, draws: 0 },
    ]);
    for (const [variant, levels] of Object.entries(records(listed) ?? {})) {
      const sum = { games: 0, wins: 0, losses: 0, draws: 0 };
      for (const row of levels)
        for (const key of ['games', 'wins', 'losses', 'draws'] as const) sum[key] += row[key];
      assert.deepEqual(sum, listed?.recordsByGameSpecId[variant]);
    }
  });

  test('the level migration backfills numbered Misty ids and the Level 7 aliases', async () => {
    const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    try {
      // Shadow the real tables on this connection; the migration sees the
      // pre-column schema without changing any public table or landed SQL.
      await client.query(`CREATE TEMP TABLE games (room_id text, variant text);
        CREATE TEMP TABLE game_participants (game_id text, subject_type text, subject_id text, engine_id text);
        INSERT INTO games VALUES ('flip', 'jungle-flip'), ('banqi', 'banqi');
        INSERT INTO game_participants VALUES
          ('flip', 'bot', 'misty', 'misty-jungle-flip-level-1'),
          ('flip', 'bot', 'misty', 'misty-jungle-flip-level-7'),
          ('banqi', 'bot', 'misty', 'misty-banqi-level-8'),
          ('flip', 'bot', 'misty', 'misty-jungle-flip'),
          ('banqi', 'bot', 'misty', 'misty-banqi'),
          ('flip', 'bot', 'misty', NULL),
          ('banqi', 'bot', 'misty', 'misty-jungle-flip-level-1'),
          ('flip', 'bot', 'another-bot', 'misty-jungle-flip-level-1');`);
      await client.query(
        readFileSync(
          new URL('../migrations/204_game_participants_bot_level.sql', import.meta.url),
          'utf8',
        ),
      );
      const { rows } = await client.query<{ bot_level: number | null }>(
        'SELECT bot_level FROM game_participants ORDER BY bot_level NULLS LAST',
      );
      assert.deepEqual(
        rows.map((row) => row.bot_level),
        [1, 7, 7, 7, 8, null, null, null],
      );
    } finally {
      await client.end();
    }
  });

  test('the Jungle level migration labels Misty seats by the server map, full strength as Level 7', async () => {
    await insertBotProfile('misty', 'Misty', 'public', {
      gameSpecId: 'jungle',
      supportedGameSpecIds: ['jungle', 'banqi'],
    });
    const seed = async (
      id: string,
      variant: string,
      engineId: string | null,
      subjectId = 'misty',
    ) =>
      recordGameEnd(id, {
        variant,
        mode: 'pve',
        result: 'black-wins',
        termination: 'king-captured',
        plyCount: 20,
        startedAt: new Date('2026-11-01T00:00:00Z'),
        endedAt: new Date('2026-11-01T00:10:00Z'),
        whiteClient: 'human',
        blackClient: engineId,
        whiteName: 'Guest',
        blackName: 'Misty',
        corpusId: null,
        visibility: 'public',
        participants: [
          {
            color: 'white',
            displayName: 'Guest',
            subjectType: 'guest',
            subjectId: null,
            visibility: 'public',
          },
          {
            color: 'black',
            displayName: 'Misty',
            subjectType: 'bot',
            subjectId,
            engineId,
            visibility: 'public',
          },
        ],
      });
    for (const tier of JUNGLE_PLAYABLE_MISTY_TIERS) await seed(tier.id, 'jungle', tier.id);
    await seed('retired-l1', 'jungle', 'misty-jungle-level-1');
    await seed('retired-l3', 'jungle', 'misty-jungle-level-3');
    await seed('no-engine', 'jungle', null);
    await seed('kept-level', 'jungle', 'misty-jungle-level-2');
    await seed('other-variant', 'banqi', 'misty-jungle-level-2');
    await seed('other-bot', 'jungle', 'misty-jungle-level-2', 'katago');
    const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    try {
      // Model seats finished before Jungle joined the level table, and one
      // whose level was already stored and must not be overwritten.
      await client.query(
        "UPDATE game_participants SET bot_level = NULL WHERE color = 'black' AND game_id <> 'kept-level'",
      );
      await client.query(
        "UPDATE game_participants SET bot_level = 3 WHERE color = 'black' AND game_id = 'kept-level'",
      );
      const migration = readFileSync(
        new URL('../migrations/211_misty_jungle_bot_level.sql', import.meta.url),
        'utf8',
      );
      await client.query(migration);
      const snapshot = async () =>
        new Map(
          (
            await client.query<{ game_id: string; bot_level: number | null }>(
              "SELECT game_id, bot_level FROM game_participants WHERE color = 'black'",
            )
          ).rows.map((row) => [row.game_id, row.bot_level]),
        );
      const once = await snapshot();
      await client.query(migration);
      assert.deepEqual(await snapshot(), once, 'the backfill is idempotent');
      // The same level the finish write stores today, for every playable rung.
      for (const tier of JUNGLE_PLAYABLE_MISTY_TIERS) {
        assert.equal(once.get(tier.id), mistyLevelForEngine('jungle', tier.id), tier.id);
      }
      // The full-strength id names a 2 but is Level 7.
      assert.equal(once.get('misty-jungle-level-2'), 7);
      for (const id of ['retired-l1', 'retired-l3', 'no-engine', 'other-variant', 'other-bot']) {
        assert.equal(once.get(id), null, id);
      }
      assert.equal(once.get('kept-level'), 3);
    } finally {
      await client.end();
    }
    const win = (level: number | null, games = 1) => ({
      level,
      games,
      wins: games,
      losses: 0,
      draws: 0,
    });
    const listed = (await listPublicBots()).find((bot) => bot.id === 'misty');
    assert.deepEqual(listed?.levelRecordsByGameSpecId.jungle, [
      win(1),
      win(2),
      win(3, 2),
      win(4),
      win(5),
      win(6),
      win(7),
      win(null, 3),
    ]);
  });

  test('splits a multi-variant bot record and recent games per game spec', async () => {
    // The pikafish bug (2026-09-04): one aggregate GROUP BY bot id meant the
    // profile could only ever show lifetime numbers, and the flat games list
    // was "most recent N across all variants" -- which for pikafish was 100%
    // jieqi, so the xiangqi view showed an all-jieqi list.
    await insertBotProfile('multi-bot', 'Multi Bot', 'public', {
      gameSpecId: 'xiangqi',
      supportedGameSpecIds: ['xiangqi', 'jieqi', 'banqi'],
    });

    const endGame = async (
      roomId: string,
      variant: string,
      result: 'black-wins' | 'white-wins' | 'draw',
      endedAt: Date,
    ) => {
      await recordGameEnd(roomId, {
        variant,
        mode: 'pve',
        result,
        termination: result === 'draw' ? 'draw' : 'king-captured',
        plyCount: 20,
        startedAt: new Date('2026-06-01T00:00:00Z'),
        endedAt,
        whiteClient: 'human-client',
        blackClient: 'python-v2-v1.5',
        whiteName: null,
        blackName: 'Multi Bot',
        corpusId: null,
        rated: false,
        visibility: 'public',
        initialMs: 180_000,
        incrementMs: 2_000,
        participants: [
          {
            color: 'white',
            displayName: 'Guest',
            subjectType: 'guest',
            subjectId: null,
            visibility: 'public',
          },
          {
            color: 'black',
            displayName: 'Multi Bot',
            subjectType: 'bot',
            subjectId: 'multi-bot',
            visibility: 'public',
          },
        ],
      });
    };

    // The bot plays black. Two xiangqi (1 win, 1 loss), three jieqi (2 wins,
    // 1 draw), no banqi. The jieqi games are the MOST RECENT, reproducing the
    // shape that hid xiangqi behind a global row cap.
    await endGame('mb-xq-1', 'xiangqi', 'black-wins', new Date('2026-06-01T01:00:00Z'));
    await endGame('mb-xq-2', 'xiangqi', 'white-wins', new Date('2026-06-01T02:00:00Z'));
    await endGame('mb-jq-1', 'jieqi', 'black-wins', new Date('2026-06-01T03:00:00Z'));
    await endGame('mb-jq-2', 'jieqi', 'black-wins', new Date('2026-06-01T04:00:00Z'));
    await endGame('mb-jq-3', 'jieqi', 'draw', new Date('2026-06-01T05:00:00Z'));

    const profile = await getPublicBotProfile('multi-bot');

    // The lifetime figures are unchanged -- the /bots directory card reads them.
    assert.equal(profile?.gamesTotal, 5);
    assert.deepEqual(profile?.record, { games: 5, wins: 3, losses: 1, draws: 1 });

    // ...and each variant now carries its own, including a supported variant
    // with no games at all, which must be a real 0-0-0 and not a missing key.
    assert.deepEqual(profile?.recordsByGameSpecId, {
      xiangqi: { games: 2, wins: 1, losses: 1, draws: 0 },
      jieqi: { games: 3, wins: 2, losses: 0, draws: 1 },
      banqi: { games: 0, wins: 0, losses: 0, draws: 0 },
    });

    // The per-variant lists are partitioned server-side, so xiangqi is NOT
    // empty even though every one of the most recent games is jieqi.
    assert.deepEqual(
      profile?.gamesByGameSpecId.xiangqi?.map((game) => game.roomId),
      ['mb-xq-2', 'mb-xq-1'],
    );
    assert.deepEqual(
      profile?.gamesByGameSpecId.jieqi?.map((game) => game.roomId),
      ['mb-jq-3', 'mb-jq-2', 'mb-jq-1'],
    );
    assert.deepEqual(profile?.gamesByGameSpecId.banqi, []);

    // The flat list is still newest-first across variants; this is exactly the
    // list a client-side filter would wrongly narrow.
    assert.deepEqual(
      profile?.games.slice(0, 3).map((game) => game.roomId),
      ['mb-jq-3', 'mb-jq-2', 'mb-jq-1'],
    );
  });

  test('every Xiangqi Mahjong bot seat lands on the misty profile, stored rows included', async () => {
    // The 2026-10-28 bug: a room made with no botId (the setup dialog, a rematch)
    // stored its bot seat as subject_id 'misty-xiangqi-mahjong', an id with no
    // bot profile, so /bot/misty showed 4 of Misty's 12 games. Two games through
    // the live paths, one row stored before the fix and corrected by migration
    // 178: all three must count for misty.
    process.env.MISTBOARD_XIANGQI_MAHJONG_ENABLED = 'true';
    await insertBotProfile('misty', 'Misty', 'public', {
      gameSpecId: 'dark-chess',
      supportedGameSpecIds: ['dark-chess', 'xiangqi-mahjong'],
    });
    const timeControl = { initialMs: 300_000, incrementMs: 5_000 };
    for (const botId of [undefined, 'misty']) {
      const created = await createXiangqiMahjongRoom(timeControl, 'east', {
        engineId: XMJ_BOT_CLIENT_ID,
        seat: 'west',
        ...(botId ? { botId } : {}),
      });
      assert.ok(created.ok, `room created (botId ${botId})`);
      if (!created.ok) return;
      const room = created.room;
      try {
        const at = Date.now();
        appendTenantRuntimeEvent(xiangqiMahjongTenant, room, {
          type: 'seat-assigned',
          at,
          roomId: room.id,
          clientId: 'human-east',
          seat: 'east',
        });
        appendTenantRuntimeEvent(xiangqiMahjongTenant, room, {
          type: 'seat-resigned',
          at: at + 1,
          roomId: room.id,
          color: 'east',
        });
        // Long enough to count: the bot page counts only games where both sides moved.
        await recordGameEnd(room.id, {
          ...buildTenantGameSummary(xiangqiMahjongTenant, room),
          plyCount: 20,
        });
      } finally {
        xiangqiMahjongRooms.delete(room.id);
      }
    }
    const live = await getPublicBotProfile('misty');
    assert.equal(
      live?.recordsByGameSpecId['xiangqi-mahjong']?.games,
      2,
      'both live paths count for misty with no backfill',
    );
    // A seat written before the fix.
    await recordGameEnd('xmj_before-fix', {
      variant: 'xiangqi-mahjong',
      mode: 'pve',
      result: SEAT_WIN_RESULT.west,
      termination: 'resignation',
      plyCount: 20,
      startedAt: new Date('2026-10-20T00:00:00Z'),
      endedAt: new Date('2026-10-20T00:10:00Z'),
      whiteClient: null,
      blackClient: null,
      whiteName: null,
      blackName: null,
      corpusId: null,
      rated: false,
      visibility: 'public',
      participants: [
        {
          color: 'east',
          displayName: 'Guest',
          subjectType: 'guest',
          subjectId: null,
          visibility: 'public',
        },
        {
          color: 'west',
          displayName: 'Misty',
          subjectType: 'bot',
          subjectId: 'misty-xiangqi-mahjong',
          engineId: XMJ_BOT_CLIENT_ID,
          visibility: 'public',
        },
      ],
    });
    const migration = readFileSync(
      new URL('../migrations/178_xiangqi_mahjong_misty_seat_identity.sql', import.meta.url),
      'utf8',
    );
    const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    try {
      await client.query(migration);
      // Idempotent: a second run changes nothing.
      const rerun = await client.query(migration);
      assert.equal(rerun.rowCount, 0);
      const { rows } = await client.query<{ subject_id: string; engine_id: string | null }>(
        `SELECT subject_id, engine_id FROM game_participants
          WHERE game_id LIKE 'xmj_%' AND subject_type = 'bot'`,
      );
      assert.equal(rows.length, 3);
      for (const row of rows) {
        assert.deepEqual(row, { subject_id: 'misty', engine_id: XMJ_BOT_CLIENT_ID });
      }
    } finally {
      await client.end();
    }

    const expected = { games: 3, wins: 3, losses: 0, draws: 0 };
    const profile = await getPublicBotProfile('misty');
    assert.deepEqual(profile?.recordsByGameSpecId['xiangqi-mahjong'], expected);
    const listed = (await listPublicBots()).find((bot) => bot.id === 'misty');
    assert.deepEqual(listed?.recordsByGameSpecId['xiangqi-mahjong'], expected);
  });

  test('counts the bot a win and a loss at every seat colour, the mahjong winds included', async () => {
    // The Misty Xiangqi Mahjong bug (2026-10-28): the bot record's win check
    // knew only white, black and red, so four Misty wins from the west seat
    // read 0-4-0. One bot per colour, each with one won and one lost game, so a
    // failure names the colour.
    const colors = Object.keys(SEAT_WIN_RESULT) as GameParticipantColor[];

    // Every colour the database accepts is a key of SEAT_WIN_RESULT, and every
    // winning result it maps to is a result the database accepts. A migration
    // that widens game_participants_color_check without the check fails here.
    const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    let dbColors: string[];
    let dbResults: string[];
    try {
      const { rows } = await client.query<{ name: string; def: string }>(
        `SELECT conname AS name, pg_get_constraintdef(oid) AS def
           FROM pg_constraint
          WHERE conname IN ('game_participants_color_check', 'games_result_check')`,
      );
      const quoted = (name: string) =>
        [...(rows.find((row) => row.name === name)?.def ?? '').matchAll(/'([^']+)'/g)].map(
          (match) => match[1]!,
        );
      dbColors = quoted('game_participants_color_check');
      dbResults = quoted('games_result_check');
    } finally {
      await client.end();
    }
    assert.deepEqual([...colors].sort(), [...dbColors].sort());
    for (const result of Object.values(SEAT_WIN_RESULT)) {
      assert.ok(dbResults.includes(result), `${result} is a result the database accepts`);
    }

    for (const [index, color] of colors.entries()) {
      const botId = `seat-${color}`;
      const opponent = colors[(index + 1) % colors.length]!;
      await insertBotProfile(botId, `Seat ${color}`, 'public', {
        gameSpecId: 'xiangqi',
        supportedGameSpecIds: ['xiangqi'],
      });
      for (const [suffix, result] of [
        ['won', SEAT_WIN_RESULT[color]],
        ['lost', SEAT_WIN_RESULT[opponent]],
      ] as const) {
        await recordGameEnd(`${botId}-${suffix}`, {
          variant: 'xiangqi',
          mode: 'pve',
          result,
          termination: 'king-captured',
          plyCount: 20,
          startedAt: new Date('2026-06-01T00:00:00Z'),
          endedAt: new Date('2026-06-01T01:00:00Z'),
          whiteClient: 'human-client',
          blackClient: 'engine',
          whiteName: null,
          blackName: botId,
          corpusId: null,
          rated: false,
          visibility: 'public',
          participants: [
            {
              color: opponent,
              displayName: 'Guest',
              subjectType: 'guest',
              subjectId: null,
              visibility: 'public',
            },
            {
              color,
              displayName: botId,
              subjectType: 'bot',
              subjectId: botId,
              visibility: 'public',
            },
          ],
        });
      }
    }

    const expected = { games: 2, wins: 1, losses: 1, draws: 0 };
    const bots = await listPublicBots();
    for (const color of colors) {
      const botId = `seat-${color}`;
      const listed = bots.find((bot) => bot.id === botId);
      assert.deepEqual(listed?.record, expected, `${color} seat: directory lifetime record`);
      assert.deepEqual(
        listed?.recordsByGameSpecId,
        { xiangqi: expected },
        `${color} seat: directory per-variant record`,
      );
      const profile = await getPublicBotProfile(botId);
      assert.deepEqual(profile?.record, expected, `${color} seat: profile lifetime record`);
      assert.deepEqual(
        profile?.recordsByGameSpecId,
        { xiangqi: expected },
        `${color} seat: profile per-variant record`,
      );
    }
  });

  test('the directory lists each bot its own per-variant record, summing to lifetime', async () => {
    // /bots shows a bot that plays several games one row per variant, so the
    // directory payload carries the same per-variant split the profile does, for
    // every bot from one batched query. Two bots share variants here: a grouping
    // that forgot the bot id would hand each the other's games.
    await insertBotProfile('dir-a', 'Dir A', 'public', {
      gameSpecId: 'xiangqi',
      supportedGameSpecIds: ['xiangqi', 'jieqi', 'banqi'],
    });
    await insertBotProfile('dir-b', 'Dir B', 'public', {
      gameSpecId: 'jieqi',
      supportedGameSpecIds: ['jieqi'],
    });

    const endGame = async (
      roomId: string,
      botId: string,
      variant: string,
      result: 'black-wins' | 'white-wins' | 'draw',
      visibility: 'public' | 'private' = 'public',
    ) => {
      await recordGameEnd(roomId, {
        variant,
        mode: 'pve',
        result,
        termination: result === 'draw' ? 'draw' : 'king-captured',
        plyCount: 20,
        startedAt: new Date('2026-06-01T00:00:00Z'),
        endedAt: new Date('2026-06-01T01:00:00Z'),
        whiteClient: 'human-client',
        blackClient: 'engine',
        whiteName: null,
        blackName: botId,
        corpusId: null,
        rated: false,
        visibility,
        participants: [
          {
            color: 'white',
            displayName: 'Guest',
            subjectType: 'guest',
            subjectId: null,
            visibility,
          },
          {
            color: 'black',
            displayName: botId,
            subjectType: 'bot',
            subjectId: botId,
            visibility: 'public',
          },
        ],
      });
    };

    // Dir A (black): xiangqi win + loss, jieqi draw; a private jieqi win that
    // no public surface counts. Dir B: two jieqi wins.
    await endGame('dir-a-xq-1', 'dir-a', 'xiangqi', 'black-wins');
    await endGame('dir-a-xq-2', 'dir-a', 'xiangqi', 'white-wins');
    await endGame('dir-a-jq-1', 'dir-a', 'jieqi', 'draw');
    await endGame('dir-a-jq-private', 'dir-a', 'jieqi', 'black-wins', 'private');
    await endGame('dir-b-jq-1', 'dir-b', 'jieqi', 'black-wins');
    await endGame('dir-b-jq-2', 'dir-b', 'jieqi', 'black-wins');

    const bots = await listPublicBots();
    const a = bots.find((bot) => bot.id === 'dir-a');
    const b = bots.find((bot) => bot.id === 'dir-b');

    assert.deepEqual(a?.recordsByGameSpecId, {
      xiangqi: { games: 2, wins: 1, losses: 1, draws: 0 },
      jieqi: { games: 1, wins: 0, losses: 0, draws: 1 },
      banqi: { games: 0, wins: 0, losses: 0, draws: 0 },
    });
    assert.deepEqual(b?.recordsByGameSpecId, {
      jieqi: { games: 2, wins: 2, losses: 0, draws: 0 },
    });

    for (const bot of [a, b]) {
      const rows = Object.values(bot?.recordsByGameSpecId ?? {});
      const sum = (key: 'games' | 'wins' | 'losses' | 'draws') =>
        rows.reduce((total, row) => total + row[key], 0);
      assert.deepEqual(
        { games: sum('games'), wins: sum('wins'), losses: sum('losses'), draws: sum('draws') },
        bot?.record,
        `${bot?.id} per-variant rows sum to its lifetime record`,
      );
    }

    // The profile reads the same aggregate, so the two pages agree.
    const profile = await getPublicBotProfile('dir-a');
    assert.deepEqual(profile?.recordsByGameSpecId, a?.recordsByGameSpecId);
  });

  test('lists public bot profiles with public recent games', async () => {
    await insertBotProfile('test-bot', 'Test Bot', 'public');
    await insertBotProfile('private-bot', 'Private Bot', 'private');
    await insertBotRatingSnapshot('test-bot', {
      rating: 1812,
      ratingDeviation: 92,
      games: 48,
      source: 'eve-anchor',
      sourceRef: 'eve-report-2026-01-01',
      published: true,
      createdAt: new Date('2026-01-01T00:02:00Z'),
    });
    await insertBotRatingSnapshot('test-bot', {
      rating: 1675,
      ratingDeviation: 110,
      games: 16,
      source: 'eve-anchor',
      sourceRef: 'banqi-report-2026-01-01',
      published: true,
      createdAt: new Date('2026-01-01T00:02:30Z'),
      gameSpecId: 'banqi',
      timeClass: 'rapid',
    });
    await insertBotRatingSnapshot('test-bot', {
      rating: 2200,
      ratingDeviation: 80,
      games: 64,
      source: 'manual',
      sourceRef: 'draft-calibration',
      published: false,
      createdAt: new Date('2026-01-01T00:03:00Z'),
    });

    const startedAt = new Date('2026-06-01T00:00:00Z');
    const publicEndedAt = new Date('2026-06-01T00:04:00Z');
    const privateEndedAt = new Date('2026-06-01T00:05:00Z');

    await recordGameEnd('test-bot-public-game', {
      variant: 'dark-chess',
      mode: 'pve',
      result: 'black-wins',
      termination: 'king-captured',
      plyCount: 20,
      startedAt,
      endedAt: publicEndedAt,
      whiteClient: 'human-client',
      blackClient: 'python-v2-v1.5',
      whiteName: null,
      blackName: 'Test Bot',
      corpusId: null,
      rated: false,
      visibility: 'public',
      initialMs: 180_000,
      incrementMs: 2_000,
      participants: [
        {
          color: 'white',
          displayName: 'Guest',
          subjectType: 'guest',
          subjectId: null,
          visibility: 'public',
        },
        {
          color: 'black',
          displayName: 'Test Bot',
          subjectType: 'bot',
          subjectId: 'test-bot',
          visibility: 'public',
        },
      ],
    });

    await recordGameEnd('test-bot-private-game', {
      variant: 'dark-chess',
      mode: 'pve',
      result: 'black-wins',
      termination: 'king-captured',
      plyCount: 22,
      startedAt,
      endedAt: privateEndedAt,
      whiteClient: 'human-client-2',
      blackClient: 'python-v2-v1.5',
      whiteName: null,
      blackName: 'Test Bot',
      corpusId: null,
      rated: false,
      visibility: 'private',
      participants: [
        {
          color: 'white',
          displayName: 'Guest',
          subjectType: 'guest',
          subjectId: null,
          visibility: 'private',
        },
        {
          color: 'black',
          displayName: 'Test Bot',
          subjectType: 'bot',
          subjectId: 'test-bot',
          visibility: 'public',
        },
      ],
    });

    const bots = await listPublicBots();
    assert.deepEqual(
      bots.map((bot) => bot.id),
      ['test-bot'],
    );
    assert.equal(bots[0]?.gamesTotal, 1);
    assert.deepEqual(bots[0]?.record, {
      games: 1,
      wins: 1,
      losses: 0,
      draws: 0,
    });
    assert.equal(bots[0]?.rating?.rating, 1812);
    assert.equal(bots[0]?.rating?.ratingDeviation, 92);
    assert.equal(bots[0]?.rating?.games, 48);
    assert.equal(bots[0]?.rating?.source, 'eve-anchor');
    assert.equal(bots[0]?.rating?.sourceRef, 'eve-report-2026-01-01');
    assert.equal(bots[0]?.rating?.provisional, false);
    assert.deepEqual(
      bots[0]?.ratings.map((rating) => [rating.gameSpecId, rating.timeClass, rating.rating]),
      [
        ['banqi', 'rapid', 1675],
        ['dark-chess', 'blitz', 1812],
      ],
    );
    assert.equal(bots[0]?.play.engineId, 'python-v2-v1.5');

    const profile = await getPublicBotProfile('test-bot');
    assert.equal(profile?.gamesTotal, 1);
    assert.deepEqual(profile?.record, {
      games: 1,
      wins: 1,
      losses: 0,
      draws: 0,
    });
    assert.equal(profile?.rating?.rating, 1812);
    assert.equal(profile?.ratings.length, 2);
    assert.equal(profile?.games.length, 1);
    assert.equal(profile?.games[0]?.roomId, 'test-bot-public-game');
    assert.equal(profile?.games[0]?.playerColor, 'black');
    assert.equal(profile?.games[0]?.participants[1]?.subjectType, 'bot');
    assert.equal(profile?.games[0]?.participants[1]?.subjectId, 'test-bot');

    assert.equal(await getPublicBotProfile('private-bot'), null);
  });

  test('a rating from a level’s old search stays off the public pages until re-measured (#1434)', async () => {
    const botId = 'fairy-stockfish-level-2';
    const rate = (gameSpecId: string, rating: number, sourceRef: string, day: number) =>
      insertBotRatingSnapshot(botId, {
        rating,
        ratingDeviation: 40,
        games: 36,
        source: 'eve-anchor',
        sourceRef,
        published: true,
        createdAt: new Date(Date.UTC(2026, 8, day)),
        gameSpecId,
      });
    const read = async () => {
      const listed = (await listPublicBots()).find((bot) => bot.id === botId);
      const profile = await getPublicBotProfile(botId);
      assert.deepEqual(listed?.ratings, profile?.ratings);
      assert.deepEqual(listed?.rating, profile?.rating);
      return {
        rating: profile?.rating?.rating ?? null,
        ratings: profile?.ratings.map((rating) => [rating.gameSpecId, rating.rating]),
      };
    };
    await insertBotProfile(botId, 'Fairy-Stockfish level 2', 'public', {
      gameSpecId: 'xiangqi',
      supportedGameSpecIds: ['xiangqi', 'duck-xiangqi'],
    });
    await rate('xiangqi', 1713, 'eve-anchor-2026-09-02', 2);
    await rate('duck-xiangqi', 1724, 'eve-anchor-2026-09-02', 2);
    // The duck number stays on its own row and never becomes the headline.
    assert.deepEqual(await read(), { rating: null, ratings: [['duck-xiangqi', 1724]] });

    const pins = loadBotRatingPins(['fairy-stockfish-xiangqi-level-2']);
    await rate('xiangqi', 1790, stampBotRatingSourceRef('calibration', pins), 3);
    assert.deepEqual(await read(), {
      rating: 1790,
      ratings: [
        ['duck-xiangqi', 1724],
        ['xiangqi', 1790],
      ],
    });
  });

  test('/api/bots serves its directory from the minute cache (#1475)', async () => {
    await insertBotProfile('route-bot', 'Route Bot', 'public');
    const ids = async () =>
      (JSON.parse((await routeGet('/api/bots')).body) as { bots: Array<{ id: string }> }).bots.map(
        (bot) => bot.id,
      );
    assert.deepEqual(await ids(), ['route-bot']);
    // A bot listed after the first read waits for the cache window, not the
    // next request: the directory query is not rerun per call.
    await insertBotProfile('late-bot', 'Late Bot', 'public');
    assert.deepEqual(await ids(), ['route-bot']);
    clearBotDirectoryCache();
    assert.deepEqual(await ids(), ['late-bot', 'route-bot']);
  });

  test('bot API routes expose public directory and profile payloads', async () => {
    await insertBotProfile('route-bot', 'Route Bot', 'public');
    await insertBotProfile('hidden-variant-bot', 'Hidden Variant Bot', 'public', {
      gameSpecId: 'dark-mini-xiangqi',
    });

    const listResponse = await routeGet('/api/bots');
    assert.equal(listResponse.status, 200);
    const listPayload = JSON.parse(listResponse.body) as { bots: Array<{ id: string }> };
    assert.deepEqual(
      listPayload.bots.map((bot) => bot.id),
      ['route-bot'],
    );

    const profileResponse = await routeGet('/api/bots/route-bot');
    assert.equal(profileResponse.status, 200);
    const profilePayload = JSON.parse(profileResponse.body) as { bot: { id: string } };
    assert.equal(profilePayload.bot.id, 'route-bot');

    const invalidResponse = await routeGet('/api/bots/bad%2Fid');
    assert.equal(invalidResponse.status, 400);

    const missingResponse = await routeGet('/api/bots/missing-bot');
    assert.equal(missingResponse.status, 404);

    const hiddenVariantResponse = await routeGet('/api/bots/hidden-variant-bot');
    assert.equal(hiddenVariantResponse.status, 404);
  });

  test('bot games route pages one variant past the profile cap (#550)', async () => {
    // The profile payload carries only the newest 10 games per variant; the
    // bot page had no way to reach older ones. This route is its "Load more".
    await insertBotProfile('pager-bot', 'Pager Bot', 'public', {
      supportedGameSpecIds: ['dark-chess', 'banqi'],
    });
    await insertBotProfile('private-pager-bot', 'Private Pager Bot', 'private');
    for (let index = 1; index <= 12; index += 1) {
      const hour = String(index).padStart(2, '0');
      await endBotGame('pager-bot', `pg-dc-${hour}`, 'dark-chess', `2026-06-01T${hour}:00:00Z`);
    }
    // Newer than every dark-chess game, so a missing variant filter would
    // put it on the page.
    await endBotGame('pager-bot', 'pg-bq-1', 'banqi', '2026-06-01T13:00:00Z');
    await endBotGame('private-pager-bot', 'pg-private-1', 'dark-chess', '2026-06-01T01:00:00Z');

    const page = await routeGet('/api/bots/pager-bot/games?variant=dark-chess&offset=10&limit=15');
    assert.equal(page.status, 200);
    const payload = JSON.parse(page.body) as {
      games: Array<{ roomId: string; variant: string; playerColor: string }>;
    };
    assert.deepEqual(
      payload.games.map((game) => game.roomId),
      ['pg-dc-02', 'pg-dc-01'],
    );
    assert.equal(payload.games[0]?.playerColor, 'black');

    const first = await routeGet('/api/bots/pager-bot/games?variant=dark-chess&offset=0&limit=3');
    assert.deepEqual(
      (JSON.parse(first.body) as { games: Array<{ roomId: string }> }).games.map(
        (game) => game.roomId,
      ),
      ['pg-dc-12', 'pg-dc-11', 'pg-dc-10'],
    );

    assert.equal((await routeGet('/api/bots/pager-bot/games')).status, 400);
    assert.equal((await routeGet('/api/bots/pager-bot/games?variant=no-such')).status, 400);
    // A spec on no public surface is not listed on a public bot page.
    assert.equal((await routeGet('/api/bots/pager-bot/games?variant=chess')).status, 404);
    assert.equal(
      (await routeGet('/api/bots/private-pager-bot/games?variant=dark-chess')).status,
      404,
    );
    assert.equal((await routeGet('/api/bots/missing-bot/games?variant=dark-chess')).status, 404);
  });

  test('bot cursor survives a newer finish and orders tied timestamps (#630)', async () => {
    await insertBotProfile('cursor-bot', 'Cursor Bot', 'public');
    for (const id of ['03', '02', '01', '00']) {
      await endBotGame(
        'cursor-bot',
        `cursor-${id}`,
        'dark-chess',
        id === '00' ? '2026-06-01T00:00:00Z' : '2026-06-01T01:00:00Z',
      );
    }
    const base = '/api/bots/cursor-bot/games?variant=dark-chess&limit=2';
    const first = JSON.parse((await routeGet(base)).body).games as Array<{
      roomId: string;
      endedAt: string;
    }>;
    assert.deepEqual(
      first.map((game) => game.roomId),
      ['cursor-03', 'cursor-02'],
    );
    await endBotGame('cursor-bot', 'cursor-04', 'dark-chess', '2026-06-01T02:00:00Z');
    const last = first[first.length - 1];
    const before = encodeURIComponent(JSON.stringify([last.endedAt, last.roomId]));
    const second = JSON.parse((await routeGet(`${base}&offset=99&before=${before}`)).body)
      .games as Array<{ roomId: string }>;
    assert.deepEqual(
      [...first, ...second].map((game) => game.roomId),
      ['cursor-03', 'cursor-02', 'cursor-01', 'cursor-00'],
    );
    assert.equal((await routeGet(`${base}&before=bad`)).status, 400);
  });

  test('bot rating snapshot audit query separates latest, public, and history views', async () => {
    await insertBotProfile('audit-bot', 'Audit Bot', 'public');
    await insertBotRatingSnapshot('audit-bot', {
      rating: 1800,
      ratingDeviation: 95,
      games: 24,
      source: 'eve-anchor',
      sourceRef: 'published-report',
      published: true,
      createdAt: new Date('2026-01-01T00:00:00Z'),
    });
    await insertBotRatingSnapshot('audit-bot', {
      rating: 1900,
      ratingDeviation: 88,
      games: 30,
      source: 'manual',
      sourceRef: 'draft-report',
      published: false,
      createdAt: new Date('2026-01-02T00:00:00Z'),
    });

    const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    try {
      const latest = await listBotRatingSnapshots(client, { botId: 'audit-bot' });
      assert.equal(latest.length, 1);
      assert.equal(latest[0]?.rating, 1900);
      assert.equal(latest[0]?.published, false);
      assert.equal(latest[0]?.publishedAt, null);

      const published = await listBotRatingSnapshots(client, {
        botId: 'audit-bot',
        visibility: 'published',
      });
      assert.equal(published.length, 1);
      assert.equal(published[0]?.rating, 1800);
      assert.equal(published[0]?.published, true);
      assert.equal(published[0]?.publishedAt?.toISOString(), '2026-01-01T00:00:00.000Z');

      const history = await listBotRatingSnapshots(client, {
        botId: 'audit-bot',
        history: true,
      });
      assert.deepEqual(
        history.map((snapshot) => snapshot.rating),
        [1900, 1800],
      );
    } finally {
      await client.end();
    }
  });

  test('bot rating promotion publishes an exact draft snapshot for public bot pages', async () => {
    await insertBotProfile('promote-bot', 'Promote Bot', 'public');
    await insertBotRatingSnapshot('promote-bot', {
      rating: 1700,
      ratingDeviation: 120,
      games: 10,
      source: 'eve-anchor',
      sourceRef: 'old-report',
      published: true,
      createdAt: new Date('2026-01-03T00:00:00Z'),
    });
    const draftId = await insertBotRatingSnapshot('promote-bot', {
      rating: 1850,
      ratingDeviation: 82,
      games: 40,
      source: 'eve-anchor',
      sourceRef: 'reviewed-report',
      published: false,
      createdAt: new Date('2026-01-01T00:00:00Z'),
    });

    const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
    try {
      const promoted = await promoteBotRatingSnapshots(pool, {
        snapshotId: draftId,
        at: new Date('2026-01-04T00:00:00Z'),
      });
      assert.equal(promoted.length, 1);
      assert.equal(promoted[0]?.snapshotId, draftId);
      assert.equal(promoted[0]?.published, true);
      assert.equal(promoted[0]?.publishedAt?.toISOString(), '2026-01-04T00:00:00.000Z');
    } finally {
      await pool.end();
    }

    const bots = await listPublicBots();
    assert.equal(bots[0]?.id, 'promote-bot');
    assert.equal(bots[0]?.rating?.rating, 1850);
  });
});

async function routeGet(path: string): Promise<ResponseCapture> {
  const response = captureResponse();
  const parsedUrl = new URL(path, 'http://localhost');
  const handled = await tryHandleBotsRoute(
    {},
    { method: 'GET', headers: {} } as unknown as IncomingMessage,
    response,
    parsedUrl.pathname,
    parsedUrl,
  );
  assert.equal(handled, true);
  return response;
}

// One completed public PvE game with the bot in the black seat.
async function endBotGame(
  botId: string,
  roomId: string,
  variant: string,
  endedAt: string,
): Promise<void> {
  await recordGameEnd(roomId, {
    variant,
    mode: 'pve',
    result: 'black-wins',
    termination: 'king-captured',
    plyCount: 20,
    startedAt: new Date('2026-06-01T00:00:00Z'),
    endedAt: new Date(endedAt),
    whiteClient: 'human-client',
    blackClient: 'python-v2-v1.5',
    whiteName: null,
    blackName: botId,
    corpusId: null,
    rated: false,
    visibility: 'public',
    initialMs: 180_000,
    incrementMs: 2_000,
    participants: [
      {
        color: 'white',
        displayName: 'Guest',
        subjectType: 'guest',
        subjectId: null,
        visibility: 'public',
      },
      {
        color: 'black',
        displayName: botId,
        subjectType: 'bot',
        subjectId: botId,
        visibility: 'public',
      },
    ],
  });
}

function captureResponse(): ServerResponse & ResponseCapture {
  const capture = {
    body: '',
    headers: {} as Record<string, string | string[]>,
    status: null as number | null,
    writeHead(status: number, headers?: Record<string, string | string[]>) {
      capture.status = status;
      capture.headers = headers ?? {};
      return capture;
    },
    end(chunk?: string) {
      capture.body += chunk ?? '';
      return capture;
    },
  };
  return capture as unknown as ServerResponse & ResponseCapture;
}

async function insertBotProfile(
  id: string,
  displayName: string,
  visibility: 'private' | 'unlisted' | 'public',
  opts: { gameSpecId?: string; supportedGameSpecIds?: string[] } = {},
): Promise<void> {
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  const defaultGameSpecId = opts.gameSpecId ?? 'dark-chess';
  try {
    await client.query(
      `INSERT INTO bot_profiles
         (id, display_name, bio, owner_type, active_engine_id, default_game_spec_id,
          supported_game_spec_ids, play_initial_ms, play_increment_ms, visibility)
       VALUES ($1, $2, '', 'system', 'python-v2-v1.5', $3,
               $5, 180000, 2000, $4)`,
      [
        id,
        displayName,
        defaultGameSpecId,
        visibility,
        opts.supportedGameSpecIds ?? [defaultGameSpecId],
      ],
    );
  } finally {
    await client.end();
  }
}

async function insertBotRatingSnapshot(
  botId: string,
  opts: {
    rating: number;
    ratingDeviation: number | null;
    games: number;
    source: 'manual' | 'eve-anchor' | 'import';
    sourceRef: string | null;
    published: boolean;
    createdAt: Date;
    gameSpecId?: string;
    timeClass?: 'bullet' | 'blitz' | 'rapid';
  },
): Promise<number> {
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO bot_rating_snapshots
         (bot_id, game_spec_id, time_class, rating, rating_deviation, games,
          source, source_ref, published, published_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9,
               CASE WHEN $9::boolean THEN $10::timestamptz ELSE NULL::timestamptz END, $10)
       RETURNING id::text`,
      [
        botId,
        opts.gameSpecId ?? 'dark-chess',
        opts.timeClass ?? 'blitz',
        opts.rating,
        opts.ratingDeviation,
        opts.games,
        opts.source,
        opts.sourceRef,
        opts.published,
        opts.createdAt,
      ],
    );
    return Number(rows[0]?.id ?? 0);
  } finally {
    await client.end();
  }
}
