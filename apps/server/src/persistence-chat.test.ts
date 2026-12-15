import type { IncomingMessage, ServerResponse } from 'node:http';
import pg from 'pg';
import {
  activeChatTimeout,
  addChatLine,
  blockUser,
  CHAT_ROOM_LOBBY,
  countRecentChatLinesByUser,
  countRecentMatchingChatLinesByUser,
  createAccountSession,
  createChatReport,
  createChatTimeout,
  createUser,
  hideChatLine,
  isRoomSeatUser,
  listChatLines,
  listChatReports,
  pruneChatLines,
  resolveChatReport,
  upsertRoomSeatToken,
} from './persistence.js';
import { getPool } from './persistence-db.js';
import {
  assert,
  definePersistenceTests,
  sha256,
  TEST_DATABASE_URL,
  test,
} from './persistence-test-support.js';
import { tryHandle as tryHandleChatRoute } from './routes/chat.js';
import { translationMissLimiterByAccount } from './routes/translation-service.js';

type ResponseCapture = {
  body: string;
  headers: Record<string, string | string[]>;
  status: number | null;
};

definePersistenceTests('chat', () => {
  test('lines append, list oldest-first, and prune to the retention cap', async () => {
    const now = new Date('2026-07-02T06:00:00Z');
    await makeUser('chat_user_ana', 'chatana', now);

    for (let i = 0; i < 5; i += 1) {
      await addChatLine({
        id: `chln_test_${i}`,
        room: CHAT_ROOM_LOBBY,
        authorId: 'chat_user_ana',
        bodyText: `line ${i}`,
        now: new Date(now.getTime() + i * 1000),
      });
    }

    const lines = await listChatLines(CHAT_ROOM_LOBBY, 100);
    assert.equal(lines.length, 5);
    assert.equal(lines[0]?.bodyText, 'line 0');
    assert.equal(lines[4]?.bodyText, 'line 4');
    assert.equal(lines[0]?.authorHandle, 'chatana');

    await pruneChatLines(CHAT_ROOM_LOBBY, 2);
    const pruned = await listChatLines(CHAT_ROOM_LOBBY, 100);
    assert.deepEqual(
      pruned.map((line) => line.bodyText),
      ['line 3', 'line 4'],
    );

    assert.equal(
      await countRecentChatLinesByUser('chat_user_ana', new Date(now.getTime() - 1000)),
      2,
    );
  });

  test('timeout hides the offender lines and blocks until expiry', async () => {
    const now = new Date('2026-07-02T07:00:00Z');
    await makeUser('chat_user_bo', 'chatbo', now);
    await makeUser('chat_user_admin', 'chatadmin', now);

    await addChatLine({
      id: 'chln_bad_1',
      room: CHAT_ROOM_LOBBY,
      authorId: 'chat_user_bo',
      bodyText: 'something rude',
      now,
    });

    const missing = await createChatTimeout({
      id: 'chto_missing',
      room: CHAT_ROOM_LOBBY,
      targetHandle: 'nobody-here',
      durationMs: 15 * 60 * 1000,
      createdById: 'chat_user_admin',
      now,
    });
    assert.deepEqual(missing, { ok: false, error: 'unknown_user' });

    const result = await createChatTimeout({
      id: 'chto_1',
      room: CHAT_ROOM_LOBBY,
      targetHandle: 'CHATBO',
      durationMs: 15 * 60 * 1000,
      reason: 'insults',
      createdById: 'chat_user_admin',
      now,
    });
    assert.equal(result.ok, true);

    // The offender's lines vanish from the public list; the timeout holds
    // inside the window and expires after it.
    const visible = await listChatLines(CHAT_ROOM_LOBBY, 100);
    assert.equal(
      visible.some((line) => line.bodyText === 'something rude'),
      false,
    );
    assert.notEqual(await activeChatTimeout(CHAT_ROOM_LOBBY, 'chat_user_bo', now), null);
    assert.equal(
      await activeChatTimeout(
        CHAT_ROOM_LOBBY,
        'chat_user_bo',
        new Date(now.getTime() + 16 * 60 * 1000),
      ),
      null,
    );
  });

  test('single-line hide removes one line and is idempotent', async () => {
    const now = new Date('2026-07-02T08:00:00Z');
    await makeUser('chat_user_cara', 'chatcara', now);
    await makeUser('chat_user_mod', 'chatmod', now);

    await addChatLine({
      id: 'chln_hide_1',
      room: CHAT_ROOM_LOBBY,
      authorId: 'chat_user_cara',
      bodyText: 'borderline',
      now,
    });
    assert.equal(await hideChatLine({ lineId: 'chln_hide_1', hiddenById: 'chat_user_mod' }), true);
    assert.equal(await hideChatLine({ lineId: 'chln_hide_1', hiddenById: 'chat_user_mod' }), false);
    const lines = await listChatLines(CHAT_ROOM_LOBBY, 100);
    assert.equal(
      lines.some((line) => line.id === 'chln_hide_1'),
      false,
    );
  });

  test('reports deduplicate per reporter and can be resolved by admins', async () => {
    const now = new Date('2026-07-02T09:00:00Z');
    await makeUser('chat_user_reported', 'chatreported', now);
    await makeUser('chat_user_reporter', 'chatreporter', now);
    await makeUser('chat_user_report_admin', 'chatreportadmin', now);

    await addChatLine({
      id: 'chln_report_1',
      room: CHAT_ROOM_LOBBY,
      authorId: 'chat_user_reported',
      bodyText: 'borderline',
      moderationStatus: 'flagged',
      moderationReason: 'profanity',
      now,
    });

    const self = await createChatReport({
      id: 'chrpt_self',
      lineId: 'chln_report_1',
      reporterId: 'chat_user_reported',
      reason: 'self',
      now,
    });
    assert.deepEqual(self, { ok: false, error: 'self_report' });

    const created = await createChatReport({
      id: 'chrpt_1',
      lineId: 'chln_report_1',
      reporterId: 'chat_user_reporter',
      reason: 'spam',
      now,
    });
    assert.equal(created.ok, true);
    if (!created.ok) throw new Error('expected report creation');
    assert.equal(created.openReportsForLine, 1);
    assert.equal(created.report.lineAuthorHandle, 'chatreported');
    assert.equal(created.report.reporterHandle, 'chatreporter');
    assert.equal(created.report.moderationStatus, 'flagged');

    const duplicate = await createChatReport({
      id: 'chrpt_2',
      lineId: 'chln_report_1',
      reporterId: 'chat_user_reporter',
      reason: 'again',
      now,
    });
    assert.deepEqual(duplicate, { ok: false, error: 'already_reported' });

    const open = await listChatReports({ status: 'open', limit: 10 });
    assert.equal(
      open.some((report) => report.id === 'chrpt_1'),
      true,
    );

    assert.equal(
      await resolveChatReport({
        reportId: 'chrpt_1',
        status: 'resolved',
        resolvedById: 'chat_user_report_admin',
        note: 'handled',
        now,
      }),
      true,
    );
    assert.equal(
      (await listChatReports({ status: 'open', limit: 10 })).some(
        (report) => report.id === 'chrpt_1',
      ),
      false,
    );
  });

  test('recent matching line counter supports duplicate-message throttling', async () => {
    const now = new Date('2026-07-02T10:00:00Z');
    await makeUser('chat_user_echo', 'chatecho', now);
    await addChatLine({
      id: 'chln_echo_1',
      room: CHAT_ROOM_LOBBY,
      authorId: 'chat_user_echo',
      bodyText: 'Same line',
      now,
    });
    await addChatLine({
      id: 'chln_echo_2',
      room: CHAT_ROOM_LOBBY,
      authorId: 'chat_user_echo',
      bodyText: 'same line',
      now: new Date(now.getTime() + 1000),
    });

    assert.equal(
      await countRecentMatchingChatLinesByUser({
        userId: 'chat_user_echo',
        bodyText: ' same line ',
        since: new Date(now.getTime() - 1000),
      }),
      2,
    );
  });

  test('chat routes: flag off answers chat_disabled, flag on gates posting', async () => {
    // Flag off (default in the test env): every chat path is a 404.
    const disabled = captureResponse();
    const handled = await tryHandleChatRoute(
      {},
      { method: 'GET', headers: {} } as unknown as IncomingMessage,
      disabled,
      '/api/chat/lobby',
      new URL('http://test.local/api/chat/lobby'),
    );
    assert.equal(handled, true);
    assert.equal(disabled.status, 404);
    assert.equal(JSON.parse(disabled.body).error, 'chat_disabled');

    // Flag on: anonymous read works, anonymous post is refused.
    process.env.MISTBOARD_LOBBY_CHAT_ENABLED = 'true';
    try {
      const read = captureResponse();
      await tryHandleChatRoute(
        {},
        { method: 'GET', headers: {} } as unknown as IncomingMessage,
        read,
        '/api/chat/lobby',
        new URL('http://test.local/api/chat/lobby'),
      );
      assert.equal(read.status, 200);
      const payload = JSON.parse(read.body);
      assert.equal(Array.isArray(payload.lines), true);
      assert.equal(payload.canPost, false);
      assert.equal(payload.viewerHandle, null);
      // People only (2026-10-17): no derived activity rows ride along.
      assert.equal('events' in payload, false);
      assert.deepEqual(Object.keys(payload).sort(), [
        'canPost',
        'canReport',
        'isAdmin',
        'lines',
        'viewerHandle',
      ]);

      // An open release drain rides on the lobby read as one notice (#651),
      // and only there: a game room's read carries none.
      const draining = {
        drainDeadlineMs: () => 1_900_000_000_000,
        restartPhase: () => 'pending' as const,
      };
      const drainRead = captureResponse();
      await tryHandleChatRoute(
        draining,
        { method: 'GET', headers: {} } as unknown as IncomingMessage,
        drainRead,
        '/api/chat/lobby',
        new URL('http://test.local/api/chat/lobby'),
      );
      assert.deepEqual(JSON.parse(drainRead.body).notice, {
        id: 'drain-1900000000000',
        kind: 'server_restart',
        phase: 'pending',
        restartAt: 1_900_000_000_000,
      });
      const gameRead = captureResponse();
      await tryHandleChatRoute(
        draining,
        { method: 'GET', headers: {} } as unknown as IncomingMessage,
        gameRead,
        '/api/chat/game/xq_drain_room',
        new URL('http://test.local/api/chat/game/xq_drain_room'),
      );
      assert.equal(gameRead.status, 200);
      assert.equal('notice' in JSON.parse(gameRead.body), false);

      const post = captureResponse();
      await tryHandleChatRoute(
        {},
        { method: 'POST', headers: {} } as unknown as IncomingMessage,
        post,
        '/api/chat/lobby',
        new URL('http://test.local/api/chat/lobby'),
      );
      assert.equal(post.status, 401);
    } finally {
      delete process.env.MISTBOARD_LOBBY_CHAT_ENABLED;
    }
  });

  test('translate: signed-in readers only, lines they are served only, once per language', async (t) => {
    const now = new Date();
    await makeUser('chat_tr_reader', 'trreader', now);
    await makeUser('chat_tr_author', 'trauthor', now);
    await makeUser('chat_tr_blocked', 'trblocked', now);
    await blockUser({ actorId: 'chat_tr_reader', targetHandle: 'trblocked' });
    const cookie = await makeSessionCookie('chat_tr_reader');
    const add = (id: string, room: string, authorId: string, bodyText: string) =>
      addChatLine({ id, room, authorId, bodyText, now });
    await add('chln_tr_ok', CHAT_ROOM_LOBBY, 'chat_tr_author', '你好，有人下棋吗');
    await add('chln_tr_same_text', CHAT_ROOM_LOBBY, 'chat_tr_author', '你好，有人下棋吗');
    await add('chln_tr_new', CHAT_ROOM_LOBBY, 'chat_tr_author', '再来一局');
    await add('chln_tr_gg', CHAT_ROOM_LOBBY, 'chat_tr_author', 'gg');
    await add('chln_tr_hidden', CHAT_ROOM_LOBBY, 'chat_tr_author', '这一行被删除了');
    await add('chln_tr_blocked', CHAT_ROOM_LOBBY, 'chat_tr_blocked', '这一行来自被屏蔽的人');
    await add('chln_tr_player', 'player:bq_private', 'chat_tr_author', '这是对局双方的私聊');
    await hideChatLine({ lineId: 'chln_tr_hidden', hiddenById: 'chat_tr_author', now });

    // Every model call goes through this stub; nothing reaches the provider.
    const model = t.mock.method(
      globalThis,
      'fetch',
      async () =>
        new Response(
          JSON.stringify({
            id: 'msg_stub',
            type: 'message',
            role: 'assistant',
            model: 'stub',
            content: [{ type: 'text', text: '<seg id="1">Hi, anyone playing?</seg>' }],
            stop_reason: 'end_turn',
            usage: { input_tokens: 1, output_tokens: 1 },
          }),
          { headers: { 'content-type': 'application/json' } },
        ),
    );
    const env = setEnv({
      MISTBOARD_LOBBY_CHAT_ENABLED: 'true',
      MISTBOARD_FORUM_TRANSLATION_ENABLED: 'true',
      ANTHROPIC_API_KEY: 'present-for-the-flag-check',
    });
    const translate = (lineId: string, options: { as?: string | null; locale?: string } = {}) =>
      callChat(
        'POST',
        '/api/chat/lobby/translate',
        options.as === undefined ? cookie : options.as,
        {
          lineId,
          locale: options.locale ?? 'en',
        },
      );
    const offered = async (as: string | null) =>
      (
        (await callChat('GET', '/api/chat/lobby', as)).json.lines as {
          id: string;
          canTranslate?: boolean;
        }[]
      )
        .filter((line) => line.canTranslate)
        .map((line) => line.id)
        .sort();
    try {
      // Guests are refused and offered nothing.
      const guest = await translate('chln_tr_ok', { as: null });
      assert.deepEqual([guest.status, guest.json], [401, { error: 'not_signed_in' }]);
      assert.deepEqual(await offered(null), []);

      // Removed, from a blocked author, from another room, or never there.
      for (const id of ['chln_tr_hidden', 'chln_tr_blocked', 'chln_tr_player', 'chln_missing']) {
        const refused = await translate(id);
        assert.deepEqual([refused.status, refused.json], [404, { error: 'not_found' }], id);
      }
      assert.deepEqual(await offered(cookie), [
        'chln_tr_gg',
        'chln_tr_new',
        'chln_tr_ok',
        'chln_tr_same_text',
      ]);

      // Nothing to translate, and a locale the site does not have.
      assert.equal((await translate('chln_tr_gg')).status, 409);
      assert.equal((await translate('chln_tr_ok', { locale: 'zh-Hans' })).status, 409);
      assert.equal((await translate('chln_tr_ok', { locale: 'fr' })).status, 400);
      assert.equal(model.mock.callCount(), 0);

      // The first ask pays; the next one, and the same words on another line, do not.
      const first = await translate('chln_tr_ok');
      assert.equal(first.status, 200);
      assert.deepEqual(first.json, { text: 'Hi, anyone playing?', cached: false, locale: 'en' });
      assert.equal((await translate('chln_tr_ok')).json.cached, true);
      assert.equal((await translate('chln_tr_same_text')).json.cached, true);
      assert.equal(model.mock.callCount(), 1);

      // Out of allowance: a new line is refused, a stored one still opens.
      while (translationMissLimiterByAccount.check('acct:chat_tr_reader')) {
        // spend what is left
      }
      const limited = await translate('chln_tr_new');
      assert.deepEqual([limited.status, limited.json], [429, { error: 'rate_limited' }]);
      assert.equal((await translate('chln_tr_ok')).status, 200);
      assert.equal(model.mock.callCount(), 1);

      // A line removed after it was translated is closed again.
      await hideChatLine({ lineId: 'chln_tr_ok', hiddenById: 'chat_tr_author', now });
      assert.equal((await translate('chln_tr_ok')).status, 404);

      // The forum's switch turns chat translation off too.
      process.env.MISTBOARD_FORUM_TRANSLATION_ENABLED = 'false';
      assert.equal((await translate('chln_tr_same_text')).status, 503);
      assert.deepEqual(await offered(cookie), []);
    } finally {
      env.restore();
    }
  });

  test("a line's title and flair ride the room read and the post reply only for an open, non-private author (#1238)", async () => {
    delete process.env.MISTBOARD_LOBBY_CHAT_ENABLED;
    const now = new Date('2026-07-02T10:00:00Z');
    const room = 'game:xq_identity_room';
    const authors = [
      ['chat_user_titled', 'chattitled', 'xgm', 'zodiac-tiger', 'public', false],
      ['chat_user_private', 'chatprivate', 'xim', 'variant-xiangqi', 'private', false],
      ['chat_user_closed', 'chatclosed', 'xfm', 'zodiac-ox', 'public', true],
      ['chat_user_plain', 'chatplain', null, null, 'public', false],
    ] as const;
    for (const [i, [id, handle, title, flair, visibility, closed]] of authors.entries()) {
      await makeUser(id, handle, now);
      await getPool().query(
        `UPDATE users SET title = $2, flair = $3, profile_visibility = $4,
                closed_at = CASE WHEN $5 THEN now() ELSE NULL END
         WHERE id = $1`,
        [id, title, flair, visibility, closed],
      );
      await addChatLine({
        id: `chln_identity_${i}`,
        room,
        authorId: id,
        bodyText: `from ${handle}`,
        now: new Date(now.getTime() + i * 1000),
      });
    }

    const lines = await listChatLines(room, 100);
    assert.deepEqual(
      lines.map((line) => [line.bodyText, line.authorTitle, line.authorFlair]),
      [
        ['from chattitled', 'xgm', 'zodiac-tiger'],
        ['from chatprivate', null, null],
        ['from chatclosed', null, null],
        ['from chatplain', null, null],
      ],
    );

    const read = await callChat('GET', '/api/chat/game/xq_identity_room', null);
    assert.equal(read.status, 200);
    assert.deepEqual(
      (read.json.lines as { text: string; title: unknown; flair: unknown }[]).map((line) => [
        line.text,
        line.title,
        line.flair,
      ]),
      [
        ['from chattitled', 'xgm', 'zodiac-tiger'],
        ['from chatprivate', null, null],
        ['from chatclosed', null, null],
        ['from chatplain', null, null],
      ],
    );

    // The poster's own reply carries the same gate, so a private poster's line
    // does not show a badge that the next poll takes away.
    const titledPost = await callChat(
      'POST',
      '/api/chat/game/xq_identity_room',
      await makeSessionCookie('chat_user_titled'),
      { text: 'titled again' },
    );
    assert.equal(titledPost.status, 201);
    const titledLine = titledPost.json.line as { title: unknown; flair: unknown };
    assert.equal(titledLine.title, 'xgm');
    assert.equal(titledLine.flair, 'zodiac-tiger');
    const privatePost = await callChat(
      'POST',
      '/api/chat/game/xq_identity_room',
      await makeSessionCookie('chat_user_private'),
      { text: 'private again' },
    );
    assert.equal(privatePost.status, 201);
    const privateLine = privatePost.json.line as { title: unknown; flair: unknown };
    assert.equal(privateLine.title, null);
    assert.equal(privateLine.flair, null);
  });

  test('game chat route reads from a per-game persistent room without the lobby flag', async () => {
    delete process.env.MISTBOARD_LOBBY_CHAT_ENABLED;
    const now = new Date('2026-07-02T11:00:00Z');
    await makeUser('chat_user_review', 'chatreview', now);
    await addChatLine({
      id: 'chln_game_room_1',
      room: 'game:xq_review_room',
      authorId: 'chat_user_review',
      bodyText: 'review room line',
      now,
    });
    await addChatLine({
      id: 'chln_other_game_room_1',
      room: 'game:xq_other_room',
      authorId: 'chat_user_review',
      bodyText: 'other room line',
      now,
    });

    const read = captureResponse();
    const handled = await tryHandleChatRoute(
      {},
      { method: 'GET', headers: {} } as unknown as IncomingMessage,
      read,
      '/api/chat/game/xq_review_room',
      new URL('http://test.local/api/chat/game/xq_review_room'),
    );

    assert.equal(handled, true);
    assert.equal(read.status, 200);
    const payload = JSON.parse(read.body);
    assert.deepEqual(
      payload.lines.map((line: { text: string }) => line.text),
      ['review room line'],
    );
    assert.equal(payload.canPost, false);
  });

  test('study chat route reads from a per-study room isolated from game rooms', async () => {
    delete process.env.MISTBOARD_LOBBY_CHAT_ENABLED;
    const now = new Date('2026-07-02T11:00:00Z');
    await makeUser('chat_user_study', 'chatstudy', now);
    await addChatLine({
      id: 'chln_study_room_1',
      room: 'study:st_review_study',
      authorId: 'chat_user_study',
      bodyText: 'study room line',
      now,
    });
    // Same id under the game prefix must not bleed into the study room.
    await addChatLine({
      id: 'chln_study_room_2',
      room: 'game:st_review_study',
      authorId: 'chat_user_study',
      bodyText: 'game room line',
      now,
    });

    const read = captureResponse();
    const handled = await tryHandleChatRoute(
      {},
      { method: 'GET', headers: {} } as unknown as IncomingMessage,
      read,
      '/api/chat/study/st_review_study',
      new URL('http://test.local/api/chat/study/st_review_study'),
    );

    assert.equal(handled, true);
    assert.equal(read.status, 200);
    const payload = JSON.parse(read.body);
    assert.deepEqual(
      payload.lines.map((line: { text: string }) => line.text),
      ['study room line'],
    );
    assert.equal(payload.canPost, false);
  });

  test('broadcast chat is one room per event, and only an event that exists has one', async () => {
    delete process.env.MISTBOARD_LOBBY_CHAT_ENABLED;
    const now = new Date('2026-07-02T11:30:00Z');
    const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    try {
      await client.query(
        `INSERT INTO xiangqi_broadcast_tours (slug, name, payload) VALUES ('chat-tour', '联赛', '{}')`,
      );
    } finally {
      await client.end();
    }
    await makeUser('chat_user_relay', 'chatrelay', now);
    await addChatLine({
      id: 'chln_broadcast_room_1',
      room: 'broadcast:chat-tour',
      authorId: 'chat_user_relay',
      bodyText: 'relay room line',
      now,
    });

    const read = captureResponse();
    await tryHandleChatRoute(
      {},
      { method: 'GET', headers: {} } as unknown as IncomingMessage,
      read,
      '/api/chat/broadcast/chat-tour',
      new URL('http://test.local/api/chat/broadcast/chat-tour'),
    );
    assert.equal(read.status, 200);
    assert.deepEqual(
      JSON.parse(read.body).lines.map((line: { text: string }) => line.text),
      ['relay room line'],
    );

    const unknown = captureResponse();
    await tryHandleChatRoute(
      {},
      { method: 'GET', headers: {} } as unknown as IncomingMessage,
      unknown,
      '/api/chat/broadcast/no-such-tour',
      new URL('http://test.local/api/chat/broadcast/no-such-tour'),
    );
    assert.equal(unknown.status, 404);
  });

  test('player chat room is seat-gated and never bleeds into the spectator room', async () => {
    delete process.env.MISTBOARD_LOBBY_CHAT_ENABLED;
    const now = new Date('2026-07-02T12:00:00Z');
    await makeUser('chat_user_seat', 'chatseat', now);
    await makeUser('chat_user_watch', 'chatwatch', now);
    await upsertRoomSeatToken('bq_seat_room', {
      seat: 'red',
      clientId: 'client_seat',
      tokenHash: 'a'.repeat(64),
      userId: 'chat_user_seat',
      userHandle: 'chatseat',
      userDisplayName: 'chatseat',
      issuedAt: now,
      lastSeenAt: now,
    });
    await addChatLine({
      id: 'chln_player_room_1',
      room: 'player:bq_seat_room',
      authorId: 'chat_user_seat',
      bodyText: 'good luck',
      now,
    });

    // The seated account is a member; a spectator account is not.
    assert.equal(await isRoomSeatUser('bq_seat_room', 'chat_user_seat'), true);
    assert.equal(await isRoomSeatUser('bq_seat_room', 'chat_user_watch'), false);

    // Anonymous read of the player room is refused outright — the gate is
    // fail-closed, so a refusal returns no lines at all.
    const refused = captureResponse();
    const handled = await tryHandleChatRoute(
      {},
      { method: 'GET', headers: {} } as unknown as IncomingMessage,
      refused,
      '/api/chat/player/bq_seat_room',
      new URL('http://test.local/api/chat/player/bq_seat_room'),
    );
    assert.equal(handled, true);
    assert.equal(refused.status, 401);
    assert.equal(JSON.parse(refused.body).error, 'not_signed_in');

    // The spectator room for the same game (what the review page reads) does not
    // carry the players' line.
    const spectator = captureResponse();
    await tryHandleChatRoute(
      {},
      { method: 'GET', headers: {} } as unknown as IncomingMessage,
      spectator,
      '/api/chat/game/bq_seat_room',
      new URL('http://test.local/api/chat/game/bq_seat_room'),
    );
    assert.equal(spectator.status, 200);
    assert.deepEqual(JSON.parse(spectator.body).lines, []);
  });
});

async function makeUser(id: string, handle: string, now: Date): Promise<void> {
  await createUser({
    id,
    email: `${handle}@example.com`,
    emailVerifiedAt: now,
    handle,
    displayName: handle,
    now,
  });
}

async function makeSessionCookie(userId: string): Promise<string> {
  const token = `tok_${userId}`;
  await createAccountSession({
    id: `sess_${userId}`,
    userId,
    tokenHash: sha256(token),
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  });
  return `mistboard_session=sess_${userId}.${token}`;
}

async function callChat(
  method: string,
  path: string,
  cookie: string | null,
  body?: Record<string, unknown>,
): Promise<{ status: number | null; json: Record<string, unknown> }> {
  const request = {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    async *[Symbol.asyncIterator]() {
      if (body) yield Buffer.from(JSON.stringify(body));
    },
  } as unknown as IncomingMessage;
  const response = captureResponse();
  await tryHandleChatRoute({}, request, response, path, new URL(path, 'http://test.local'));
  return { status: response.status, json: JSON.parse(response.body) };
}

function setEnv(values: Record<string, string>): { restore: () => void } {
  const prior = Object.keys(values).map((key) => [key, process.env[key]] as const);
  Object.assign(process.env, values);
  return {
    restore() {
      for (const [key, value] of prior) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    },
  };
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
