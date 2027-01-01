import { achievementLevelId, getAchievementLevel } from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { recordGuestBotLadderWin } from './guest-bot-ladder.js';
import {
  mountNotificationsPage,
  type NotificationHistory,
  unreadBellCount,
} from './notifications-page.js';

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => Array.from(values.keys())[index] ?? null,
    removeItem: (key) => values.delete(key),
    setItem: (key, value) => values.set(key, value),
  };
}

// 2026-12-10 is a Thursday; local constructors keep the day groups independent
// of the machine's time zone.
const NOW = new Date(2026, 11, 10, 12, 0);
const TODAY_9 = new Date(2026, 11, 10, 9, 0).toISOString();
const YESTERDAY = new Date(2026, 11, 9, 9, 0).toISOString();
const LAST_WEEK = new Date(2026, 11, 3, 9, 0).toISOString();

const HISTORY: NotificationHistory = {
  windowDays: 30,
  waiting: { correspondenceYourMove: 2, incomingChallenges: 0, inboxUnread: 1 },
  items: [
    {
      kind: 'forum-post',
      at: TODAY_9,
      unread: true,
      postId: 'post_1',
      topicId: 'topic_1',
      title: 'Opening ideas',
      by: 'Bob',
      quotesMe: true,
      tagsMe: false,
    },
    {
      kind: 'follower',
      at: YESTERDAY,
      unread: false,
      handle: 'carol',
      displayName: 'Carol',
      followedAt: YESTERDAY,
    },
    {
      kind: 'correspondence-ended',
      at: LAST_WEEK,
      unread: false,
      roomId: 'xq_room',
      gameSpecId: 'xiangqi',
      outcome: 'won',
      termination: 'resign',
      endedAt: LAST_WEEK,
      opponent: { handle: 'dan', displayName: 'Dan' },
    },
  ],
};

function stubFetch(handler: () => Response): string[] {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${String(input)}`);
      return handler();
    }),
  );
  return calls;
}

const pageRows = (root: ParentNode, section?: string) =>
  Array.from(
    root.querySelectorAll<HTMLAnchorElement>(
      `.notifications-section${section ? `[data-section="${section}"]` : ''} .notif-nav-item`,
    ),
    (a) => ({
      label: a.querySelector('.notif-nav-label')?.textContent,
      href: a.getAttribute('href'),
      unread: a.querySelector('.notif-nav-dot') !== null,
      time: a.querySelector('time')?.getAttribute('datetime') ?? null,
      when: a.querySelector('time')?.textContent ?? null,
    }),
  );

describe('/notifications page', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', { configurable: true, value: memoryStorage() });
    window.sessionStorage.clear();
    window.history.replaceState(null, '', '/notifications');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    window.sessionStorage.clear();
    document.body.replaceChildren();
  });

  it('groups recent rows by day, newest first, with times and unread marks, and only reads', async () => {
    const calls = stubFetch(() => new Response(JSON.stringify(HISTORY), { status: 200 }));
    const root = document.createElement('div');
    document.body.append(root);
    await mountNotificationsPage(root, { now: NOW });

    expect(root.querySelector('h1')?.firstChild?.textContent).toBe('Notifications');
    expect(root.querySelector('.notifications-new-pill')?.textContent).toBe('1 new');
    expect(pageRows(root, 'waiting').map((row) => row.label)).toEqual([
      '2 games need your move',
      '1 unread message',
    ]);
    expect(
      Array.from(root.querySelectorAll('.notifications-section-title'), (h) => h.textContent),
    ).toEqual(['Waiting on you', 'Today', 'Yesterday', 'Older']);
    const recent = pageRows(root, 'new');
    expect(recent.map(({ label, unread, time, when }) => ({ label, unread, time, when }))).toEqual([
      { label: 'Bob quoted you', unread: true, time: TODAY_9, when: '3h' },
      { label: expect.stringContaining('Carol'), unread: false, time: YESTERDAY, when: '1d' },
      { label: expect.any(String), unread: false, time: LAST_WEEK, when: 'Dec 3' },
    ]);
    expect(recent[0]?.href).toBe('/forum/redirect/post/post_1');
    // Opening the page advances no watermark.
    expect(calls).toEqual(['GET /api/notifications/history']);
  });

  it('names the forum poster through i18n, and someone when the post is anonymous', async () => {
    stubFetch(
      () =>
        new Response(
          JSON.stringify({
            ...HISTORY,
            items: [
              { ...HISTORY.items[0], quotesMe: false, by: null },
              { ...HISTORY.items[0], postId: 'post_2', quotesMe: true, by: null },
              { ...HISTORY.items[0], postId: 'post_3', quotesMe: false, tagsMe: true },
            ],
          }),
          { status: 200 },
        ),
    );
    const root = document.createElement('div');
    await mountNotificationsPage(root, { now: NOW });
    expect(pageRows(root, 'new').map((row) => row.label)).toEqual([
      'Someone replied',
      'Someone quoted you',
      'Bob tagged you',
    ]);
    expect(pageRows(root, 'new')[2]?.href).toBe('/forum/redirect/post/post_3');
  });

  it('marks all as read through the bell watermarks, then clears the dots in place', async () => {
    const history: NotificationHistory = {
      ...HISTORY,
      items: [
        ...HISTORY.items,
        {
          kind: 'achievement',
          at: TODAY_9,
          unread: true,
          achievementId: 'first-game',
          awardedAt: TODAY_9,
          handle: 'me',
        },
      ],
    };
    const calls = stubFetch(() => new Response(JSON.stringify(history), { status: 200 }));
    const root = document.createElement('div');
    await mountNotificationsPage(root, { now: NOW });
    const button = root.querySelector<HTMLButtonElement>('.notifications-mark-all');
    expect(button?.textContent).toBe('Mark all as read');
    button?.click();
    await vi.waitFor(() => expect(root.querySelector('.notifications-mark-all')).toBeNull());
    const posts = calls.filter((call) => call.startsWith('POST'));
    expect(posts).toHaveLength(2);
    expect(posts.every((call) => call === 'POST /api/notifications/seen')).toBe(true);
    expect(pageRows(root, 'new').some((row) => row.unread)).toBe(false);
    expect(root.querySelector('.notifications-new-pill')).toBeNull();
  });

  it('offers no mark-all when nothing is unread', async () => {
    stubFetch(
      () =>
        new Response(
          JSON.stringify({
            ...HISTORY,
            items: HISTORY.items.map((i) => ({ ...i, unread: false })),
          }),
          { status: 200 },
        ),
    );
    const root = document.createElement('div');
    await mountNotificationsPage(root, { now: NOW });
    expect(root.querySelector('.notifications-mark-all')).toBeNull();
    expect(root.querySelector('.notifications-new-pill')).toBeNull();
  });

  it('says so when the window is empty', async () => {
    stubFetch(
      () =>
        new Response(
          JSON.stringify({
            ...HISTORY,
            waiting: { correspondenceYourMove: 0, incomingChallenges: 0, inboxUnread: 0 },
            items: [],
          }),
          { status: 200 },
        ),
    );
    const root = document.createElement('div');
    await mountNotificationsPage(root);
    expect(root.querySelectorAll('.notifications-section')).toHaveLength(0);
    expect(root.querySelector('.notifications-empty')?.textContent).toContain('30');
    expect(root.querySelector('.notifications-mark-all')).toBeNull();
  });

  it('signed out shows a sign-in notice and only this session’s guest ladder rows', async () => {
    stubFetch(() => new Response('{"error":"not_signed_in"}', { status: 401 }));
    const root = document.createElement('div');
    await mountNotificationsPage(root);
    expect(root.querySelector('.notifications-signed-out')).not.toBeNull();
    expect(
      root.querySelector<HTMLAnchorElement>('.notifications-sign-in')?.getAttribute('href'),
    ).toBe('/account?tab=login&referrer=%2Fnotifications');
    expect(root.querySelectorAll('.notifications-section')).toHaveLength(0);

    recordGuestBotLadderWin('xiangqi', 'fairy-stockfish-xiangqi-level-1', 1000);
    const again = document.createElement('div');
    await mountNotificationsPage(again);
    expect(pageRows(again).map(({ label, href, unread }) => ({ label, href, unread }))).toEqual([
      {
        label: 'Xiangqi Bot Ladder: Level 1 cleared',
        href: '/?play=computer&gameSpecId=xiangqi&engineId=fairy-stockfish-xiangqi-level-2',
        unread: true,
      },
    ]);
  });

  it('shows a load failure without crashing', async () => {
    stubFetch(() => new Response('oops', { status: 500 }));
    const root = document.createElement('div');
    await mountNotificationsPage(root);
    expect(root.querySelector('.notifications-empty')?.textContent).toBeTruthy();
    expect(root.querySelectorAll('.notif-nav-item')).toHaveLength(0);
  });
});

describe('unreadBellCount', () => {
  const award = (achievementId: string, unread = true) => ({
    kind: 'achievement' as const,
    at: TODAY_9,
    unread,
    achievementId,
    awardedAt: TODAY_9,
    handle: 'me',
  });
  const post = (postId: string, topicId: string, unread = true) => ({
    kind: 'forum-post' as const,
    at: TODAY_9,
    unread,
    postId,
    topicId,
    title: 'Opening ideas',
    by: 'Bob',
    quotesMe: false,
    tagsMe: false,
  });

  it('counts in the bell units: one per achievement family and one per forum topic', () => {
    const levels = [1, 2, 3].map((n) => achievementLevelId('bot-ladder-xiangqi', n));
    for (const id of levels) expect(getAchievementLevel(id)).not.toBeNull();
    const items: NotificationHistory['items'] = [
      ...levels.map((id) => award(id)),
      post('p1', 'topic_a'),
      post('p2', 'topic_a'),
      post('p3', 'topic_b'),
      post('p4', 'topic_c', false),
      { ...HISTORY.items[1], unread: true },
    ];
    // 7 unread rows, but the bell shows 1 family + 2 topics + 1 follower.
    expect(items.filter((item) => item.unread)).toHaveLength(7);
    expect(unreadBellCount(items)).toBe(4);
  });
});
