import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  addForumPost,
  blockUser,
  createAccountSession,
  createForumTopic,
  createUser,
  hideForumPost,
  isWatchingForumTopic,
  listForumCategories,
  markForumTopicSeen,
  markNotificationsSeen,
  unwatchForumTopic,
  updateForumPost,
} from './persistence.js';
import { MAX_MENTIONS_PER_POST } from './persistence-forum-mentions.js';
import {
  assert,
  definePersistenceTests,
  pg,
  sha256,
  TEST_DATABASE_URL,
  test,
} from './persistence-test-support.js';
import {
  type NotificationHistoryPayload,
  type NotificationsPayload,
  tryHandle as tryHandleNotifications,
} from './routes/notifications.js';

const T0 = new Date('2026-08-01T00:00:00Z');
// An hour back, so every fixture post is in the past and inside the window.
const BASE_MS = Date.now() - 60 * 60 * 1000;
const at = (seconds: number) => new Date(BASE_MS + seconds * 1000);

definePersistenceTests('forum-mentions', () => {
  test('a tag reaches an account that never posted in the thread, and does not subscribe it', async () => {
    await makeUser('fm_author', 'fmauthor');
    await makeUser('fm_tagged', 'FmTagged');
    await makeUser('fm_reader', 'fmreader');
    const topicId = await makeTopic('fm_author', 'fm_topic', 'Any games tonight?', at(0));

    // Handles resolve whatever their case, as everywhere else.
    await reply('fm_author', topicId, 'fm_post', at(1), 'What do you think, @fmtagged?');
    assert.deepEqual(await bell('fm_tagged'), {
      badge: 1,
      rows: [['mention', 'fm_post', 'fmauthor', 1]],
      history: [['mention', 'fm_post', true]],
    });
    assert.deepEqual(await bell('fm_reader'), NOTHING);
    assert.equal(await isWatchingForumTopic('fm_tagged', topicId), false);

    // The next reply is nothing to do with them.
    await reply('fm_author', topicId, 'fm_post_next', at(2), 'Anyone else?');
    assert.equal((await bell('fm_tagged')).badge, 1);
    assert.equal((await bell('fm_tagged')).rows[0]?.[3], 1);

    // Opening the bell clears it; the history keeps the row, read.
    await markNotificationsSeen('fm_tagged', 'forum-replies', at(3));
    assert.deepEqual(await bell('fm_tagged'), {
      badge: 0,
      rows: [],
      history: [['mention', 'fm_post', false]],
    });
  });

  test('the opening post of a topic can tag, and reading the thread clears it without a watch', async () => {
    await makeUser('fo_author', 'foauthor');
    await makeUser('fo_tagged', 'fotagged');
    const topicId = await makeTopic('fo_author', 'fo_topic', 'Opening', at(0), 'Hello @fotagged');
    assert.equal((await bell('fo_tagged')).badge, 1);

    // A receipt from before the tag was written does not read it.
    await markForumTopicSeen({ accountId: 'fo_tagged', topicId, now: at(-1) });
    assert.equal((await bell('fo_tagged')).badge, 1);
    await markForumTopicSeen({ accountId: 'fo_tagged', topicId, now: at(1) });
    assert.deepEqual(await bell('fo_tagged'), {
      badge: 0,
      rows: [],
      history: [['mention', 'fo_topic_open', false]],
    });
    assert.equal(await isWatchingForumTopic('fo_tagged', topicId), false);

    // Answering in the thread reads it too.
    await reply('fo_author', topicId, 'fo_again', at(2), '@fotagged?');
    assert.equal((await bell('fo_tagged')).badge, 1);
    await reply('fo_tagged', topicId, 'fo_answer', at(3), 'Here.');
    assert.equal((await bell('fo_tagged')).badge, 0);
    // Stopping the watch afterwards does not bring the read tag back.
    await unwatchForumTopic({ accountId: 'fo_tagged', topicId });
    assert.equal((await bell('fo_tagged')).badge, 0);
  });

  test('one post that reaches someone by several routes adds exactly one everywhere', async () => {
    await makeUser('fd_author', 'fdauthor');
    await makeUser('fd_poster', 'fdposter');
    const topicId = await makeTopic('fd_author', 'fd_topic', 'Counting', at(0));
    // An earlier poster watches the thread.
    await reply('fd_poster', topicId, 'fd_early', at(1), 'First!');
    assert.deepEqual(await bell('fd_poster'), NOTHING);

    // Earlier poster + tagged.
    await reply('fd_author', topicId, 'fd_tag', at(2), 'Thanks @fdposter');
    assert.deepEqual(await bell('fd_poster'), {
      badge: 1,
      rows: [['mention', 'fd_tag', 'fdauthor', 1]],
      history: [['mention', 'fd_tag', true]],
    });
    await markForumTopicSeen({ accountId: 'fd_poster', topicId, now: at(3) });
    assert.equal((await bell('fd_poster')).badge, 0);

    // Earlier poster + tagged + quoted: a quote on a tie.
    await reply('fd_author', topicId, 'fd_both', at(4), '> First!\n\nIndeed @fdposter', [
      'fd_early',
    ]);
    assert.deepEqual(await bell('fd_poster'), {
      badge: 1,
      rows: [['quote', 'fd_both', 'fdauthor', 1]],
      history: [
        ['quote', 'fd_both', true],
        ['mention', 'fd_tag', false],
      ],
    });
    await markForumTopicSeen({ accountId: 'fd_poster', topicId, now: at(5) });

    // Tagged twice in one post.
    await reply('fd_author', topicId, 'fd_twice', at(6), '@fdposter hello @FDposter');
    assert.deepEqual(await bell('fd_poster'), {
      badge: 1,
      rows: [['mention', 'fd_twice', 'fdauthor', 1]],
      history: [
        ['mention', 'fd_twice', true],
        ['quote', 'fd_both', false],
        ['mention', 'fd_tag', false],
      ],
    });
    await markForumTopicSeen({ accountId: 'fd_poster', topicId, now: at(7) });
    assert.equal((await bell('fd_poster')).badge, 0);
  });

  test('two new replies where one tags: one thread on the badge, two unread, the tag named', async () => {
    await makeUser('f2_author', 'f2author');
    await makeUser('f2_poster', 'f2poster');
    const topicId = await makeTopic('f2_author', 'f2_topic', 'Two replies', at(0));
    await reply('f2_poster', topicId, 'f2_early', at(1), 'Hi.');
    await reply('f2_author', topicId, 'f2_tag', at(2), 'Hi @f2poster');
    await reply('f2_author', topicId, 'f2_plain', at(3), 'And another thing.');
    assert.deepEqual(await bell('f2_poster'), {
      badge: 1,
      rows: [['mention', 'f2_tag', 'f2author', 2]],
      history: [
        ['reply', 'f2_plain', true],
        ['mention', 'f2_tag', true],
      ],
    });

    // A quote and a tag in different unread posts: the newer one names the row.
    await reply('f2_author', topicId, 'f2_quote', at(4), '> Hi.\n\nHello', ['f2_early']);
    assert.deepEqual((await bell('f2_poster')).rows, [['quote', 'f2_quote', 'f2author', 3]]);
    await reply('f2_author', topicId, 'f2_tag_two', at(5), '@f2poster still there?');
    assert.deepEqual((await bell('f2_poster')).rows, [['mention', 'f2_tag_two', 'f2author', 4]]);
    assert.equal((await bell('f2_poster')).badge, 1);
  });

  test('nobody is told about their own tag, quoted text, or a tag by someone they block', async () => {
    await makeUser('fn_author', 'fnauthor');
    await makeUser('fn_tagged', 'fntagged');
    await makeUser('fn_closed', 'fnclosed');
    await runSql(`UPDATE users SET closed_at = now() WHERE id = 'fn_closed'`);
    const topicId = await makeTopic('fn_author', 'fn_topic', 'Silence', at(0));

    await reply(
      'fn_author',
      topicId,
      'fn_none',
      at(1),
      [
        '> somebody wrote:',
        '> ask @fntagged',
        '',
        'I am @fnauthor, not @fnclosed or @fnnobody.',
        'https://example.com/@fntagged me@fntagged mistboard.com/@/fntagged',
      ].join('\n'),
    );
    assert.deepEqual(await mentionRows('fn_none'), []);
    assert.deepEqual(await bell('fn_tagged'), NOTHING);
    assert.deepEqual(await bell('fn_author'), NOTHING);

    await reply('fn_author', topicId, 'fn_hidden', at(2), '@fntagged');
    assert.equal((await bell('fn_tagged')).badge, 1);
    await hideForumPost({
      postId: 'fn_hidden',
      moderatorAccountId: null,
      reason: null,
      now: at(3),
    });
    assert.deepEqual(await bell('fn_tagged'), NOTHING);

    await reply('fn_author', topicId, 'fn_topic_hidden', at(4), '@fntagged');
    assert.equal((await bell('fn_tagged')).badge, 1);
    await runSql(`UPDATE forum_topics SET hidden_at = now() WHERE id = $1`, [topicId]);
    assert.deepEqual(await bell('fn_tagged'), NOTHING);
    await runSql(`UPDATE forum_topics SET hidden_at = NULL WHERE id = $1`, [topicId]);
    assert.equal((await bell('fn_tagged')).badge, 1);

    assert.equal((await blockUser({ actorId: 'fn_tagged', targetHandle: 'fnauthor' })).ok, true);
    assert.deepEqual(await bell('fn_tagged'), NOTHING);
    await reply('fn_author', topicId, 'fn_blocked', at(5), '@fntagged');
    assert.deepEqual(await bell('fn_tagged'), NOTHING);
  });

  test('a post notifies the first five accounts it tags, over its whole life', async () => {
    await makeUser('fc_author', 'fcauthor');
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    for (const name of names) await makeUser(`fc_${name}`, `fc${name}`);
    const topicId = await makeTopic('fc_author', 'fc_topic', 'Roll call', at(0));
    // Unknown names, repeats and the author themselves use up none of the five.
    const tags = names.map((name) => `@fc${name}`).join(' ');
    await reply('fc_author', topicId, 'fc_post', at(1), `@fcnobody @fcauthor @fca ${tags}`);
    assert.equal(MAX_MENTIONS_PER_POST, 5);
    assert.deepEqual(await mentionRows('fc_post'), ['fc_a', 'fc_b', 'fc_c', 'fc_d', 'fc_e']);
    assert.equal((await bell('fc_e')).badge, 1);
    assert.equal((await bell('fc_f')).badge, 0);

    // Once the five have seen it, swapping in new names reaches nobody.
    for (const name of names) await markNotificationsSeen(`fc_${name}`, 'forum-replies', at(2));
    await edit('fc_author', 'fc_post', at(3), 'nobody');
    await edit('fc_author', 'fc_post', at(4), '@fcf @fcg');
    assert.equal((await bell('fc_f')).badge, 0);
    assert.equal((await bell('fc_g')).badge, 0);
  });

  test('a tag added by an edit is new when it is written, however old and read the post is', async () => {
    await makeUser('fe_author', 'feauthor');
    await makeUser('fe_poster', 'feposter');
    await makeUser('fe_other', 'feother');
    const topicId = await makeTopic('fe_author', 'fe_topic', 'Edits', at(0));
    await reply('fe_poster', topicId, 'fe_early', at(1), 'Hi.');
    await reply('fe_author', topicId, 'fe_post', at(2), 'Hello.');
    // Both the thread and the bell are read past the post.
    await markForumTopicSeen({ accountId: 'fe_poster', topicId, now: at(3) });
    for (const id of ['fe_poster', 'fe_other']) {
      await markNotificationsSeen(id, 'forum-replies', at(3));
    }

    await edit('fe_author', 'fe_post', at(4), 'Hello @feposter and @feother.');
    for (const id of ['fe_poster', 'fe_other']) {
      assert.deepEqual(await bell(id), {
        badge: 1,
        rows: [['mention', 'fe_post', 'feauthor', 1]],
        history: [['mention', 'fe_post', true]],
      });
    }

    // Read, then edited again with the tag still there: told once.
    await markForumTopicSeen({ accountId: 'fe_poster', topicId, now: at(5) });
    await edit('fe_author', 'fe_post', at(6), 'Hello, @feposter and @feother!');
    assert.equal((await bell('fe_poster')).badge, 0);
    // Taken out and put back after it was read: still told once.
    await edit('fe_author', 'fe_post', at(7), 'Hello, @feother!');
    await edit('fe_author', 'fe_post', at(8), 'Hello, @feposter and @feother!');
    assert.equal((await bell('fe_poster')).badge, 0);

    // Taken out before it was read: gone from the bell and the history.
    assert.equal((await bell('fe_other')).badge, 1);
    await edit('fe_author', 'fe_post', at(9), 'Hello, @feposter!');
    assert.deepEqual(await bell('fe_other'), NOTHING);
    // Put back, it is news again: they never saw it, even though they have
    // opened the bell in between.
    await markNotificationsSeen('fe_other', 'forum-replies', at(10));
    await edit('fe_author', 'fe_post', at(11), 'Hello, @feposter and @feother!');
    assert.equal((await bell('fe_other')).badge, 1);
  });

  test('editing a post from before tags were recorded notifies only tags the edit adds', async () => {
    await makeUser('fb_author', 'fbauthor');
    await makeUser('fb_old', 'fbold');
    await makeUser('fb_new', 'fbnew');
    await makeUser('fb_admin', 'fbadmin');
    const topicId = await makeTopic('fb_author', 'fb_topic', 'Before', at(0));
    await reply('fb_author', topicId, 'fb_post', at(1), 'With @fbold.');
    await runSql(`DELETE FROM forum_post_mentions`);

    await edit('fb_author', 'fb_post', at(2), 'With @fbold and @fbnew.');
    assert.deepEqual(await bell('fb_old'), NOTHING);
    assert.equal((await bell('fb_new')).badge, 1);

    // An admin fixing someone's post is not told about their own typing.
    const edited = await updateForumPost({
      postId: 'fb_post',
      editorAccountId: 'fb_admin',
      editorRole: 'admin',
      bodyText: 'With @fbold, @fbnew and @fbadmin.',
      now: at(3),
    });
    assert.equal(edited.ok, true);
    assert.deepEqual(await bell('fb_admin'), NOTHING);
    assert.equal((await bell('fb_new')).badge, 1);
  });
});

type BellRow = [kind: 'quote' | 'mention' | 'reply', postId: string, by: string | null, n: number];
type HistoryRow = [kind: 'quote' | 'mention' | 'reply', postId: string, unread: boolean];
type Bell = { badge: number; rows: BellRow[]; history: HistoryRow[] };
const NOTHING: Bell = { badge: 0, rows: [], history: [] };

// What the account is told, through the two routes the site reads.
async function bell(userId: string): Promise<Bell> {
  const cookie = await sessionCookie(userId);
  const counts = (await get('/api/notifications', cookie)) as NotificationsPayload;
  const history = (await get('/api/notifications/history', cookie)) as NotificationHistoryPayload;
  return {
    badge: counts.forumTopics,
    rows: counts.forumWatched.map((row): BellRow => {
      assert.ok(!(row.quote && row.mention), 'a row has one name');
      const kind = row.quote ? 'quote' : row.mention ? 'mention' : 'reply';
      const addressed = row.quote ?? row.mention;
      return [kind, addressed?.postId ?? row.firstUnreadPostId, addressed?.by ?? null, row.unread];
    }),
    history: history.items.flatMap((item): HistoryRow[] => {
      if (item.kind !== 'forum-post') return [];
      assert.ok(!(item.quotesMe && item.tagsMe), 'a row has one name');
      const kind = item.quotesMe ? 'quote' : item.tagsMe ? 'mention' : 'reply';
      return [[kind, item.postId, item.unread]];
    }),
  };
}

async function get(path: string, cookie: string): Promise<unknown> {
  let status: number | null = null;
  let body = '';
  const response = {
    writeHead(code: number) {
      status = code;
      return response;
    },
    end(chunk?: string) {
      body += chunk ?? '';
      return response;
    },
  };
  const handled = await tryHandleNotifications(
    {},
    { method: 'GET', headers: { cookie } } as unknown as IncomingMessage,
    response as unknown as ServerResponse,
    path,
  );
  assert.equal(handled, true);
  assert.equal(status, 200);
  return JSON.parse(body);
}

const cookies = new Map<string, string>();

async function sessionCookie(userId: string): Promise<string> {
  const known = cookies.get(userId);
  if (known) return known;
  const token = `tok_${userId}`;
  await createAccountSession({
    id: `sess_${userId}`,
    userId,
    tokenHash: sha256(token),
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  });
  const cookie = `mistboard_session=sess_${userId}.${token}`;
  cookies.set(userId, cookie);
  return cookie;
}

async function makeUser(id: string, handle: string): Promise<void> {
  await createUser({
    id,
    email: `${handle}@example.com`,
    emailVerifiedAt: T0,
    handle,
    displayName: handle,
    now: T0,
  });
  // 121 seeds the bell watermark with the database's now(); pin it before the
  // fixture clock so only the rules under test decide what counts.
  await runSql(`UPDATE users SET forum_replies_seen_at = $2 WHERE id = $1`, [id, T0]);
}

async function makeTopic(
  authorAccountId: string,
  id: string,
  title: string,
  now: Date,
  bodyText = 'Opening post.',
): Promise<string> {
  const category = (await listForumCategories())[0];
  assert.ok(category, 'expected a seeded forum category');
  const created = await createForumTopic({
    id,
    postId: `${id}_open`,
    categorySlug: category.slug,
    authorAccountId,
    authorRole: 'player',
    title,
    slug: id.replaceAll('_', '-'),
    bodyText,
    now,
  });
  assert.equal(created.ok, true);
  return id;
}

async function reply(
  authorAccountId: string,
  topicId: string,
  id: string,
  now: Date,
  bodyText: string,
  quotedPostIds?: string[],
): Promise<void> {
  const posted = await addForumPost({ id, topicId, authorAccountId, bodyText, now, quotedPostIds });
  assert.equal(posted.ok, true);
}

async function edit(
  editorAccountId: string,
  postId: string,
  now: Date,
  bodyText: string,
): Promise<void> {
  const edited = await updateForumPost({
    postId,
    editorAccountId,
    editorRole: 'player',
    bodyText,
    now,
  });
  assert.equal(edited.ok, true);
}

async function mentionRows(postId: string): Promise<string[]> {
  const rows = await runSql(
    `SELECT account_id FROM forum_post_mentions WHERE post_id = $1 ORDER BY account_id`,
    [postId],
  );
  return rows.map((row) => String(row.account_id));
}

async function runSql(
  sql: string,
  params: unknown[] = [],
): Promise<Array<Record<string, unknown>>> {
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  try {
    return (await client.query(sql, params)).rows;
  } finally {
    await client.end();
  }
}
