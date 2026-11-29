import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FINISHED_SHOWN,
  type FinishedCorrespondenceGame,
  renderFinishedGames,
} from './correspondence.js';
import { buildFinishedTile, mountFinishedTileBoard } from './current-games.js';

// The board is the /games "Just finished" one: showcase-board draws it from
// the game's public event stream. Mocked here so each mount's arguments can be
// compared with the /games call.
const mountShowcaseBoard = vi.hoisted(() =>
  vi.fn(async (_root: HTMLElement, _spec: string, _room: string, _options: unknown) => ({
    destroy: () => {},
    bottomSeat: () => 'first' as const,
  })),
);
vi.mock('./showcase-board.js', () => ({ mountShowcaseBoard }));

// 2026-10-14: a lost correspondence game vanished from /correspondence, and
// only the profile said what happened. The page lists recently finished games
// with the result, how each ended and a "New" tag; from 2026-11-29 each is a
// /games "Just finished" card with its final board.

function finishedGame(
  overrides: Partial<FinishedCorrespondenceGame> = {},
): FinishedCorrespondenceGame {
  return {
    roomId: 'xq_room1',
    variant: 'xiangqi',
    mode: 'pvp',
    rated: false,
    result: 'black-wins',
    termination: 'checkmate',
    plyCount: 41,
    whiteName: null,
    blackName: null,
    corpusId: null,
    endedAt: '2026-10-13T18:00:00.000Z',
    initialMs: 86_400_000,
    incrementMs: 0,
    playerColor: 'red',
    participants: [
      {
        color: 'red',
        displayName: 'Me',
        subjectType: 'user',
        subjectId: 'u_me',
        visibility: 'public',
      },
      {
        color: 'black',
        displayName: 'Bob',
        subjectType: 'user',
        subjectId: 'u_bob',
        handle: 'bob',
        visibility: 'public',
      },
    ],
    isNew: false,
    ...overrides,
  } as FinishedCorrespondenceGame;
}

function stubFetch(games: FinishedCorrespondenceGame[], ok = true) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url === '/api/correspondence/games/finished') {
        return ok
          ? new Response(JSON.stringify({ games, windowDays: 14, historyHref: '/@/me' }), {
              status: 200,
            })
          : new Response('{}', { status: 500 });
      }
      if (url.startsWith('/api/games/')) {
        return new Response(JSON.stringify({ events: [] }), { status: 200 });
      }
      return new Response('{"ok":true}', { status: 200 });
    }),
  );
  return calls;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

async function render(
  games: FinishedCorrespondenceGame[],
  ok = true,
  mountBoard?: typeof mountFinishedTileBoard,
) {
  const calls = stubFetch(games, ok);
  const host = document.createElement('section');
  host.hidden = true;
  document.body.append(host);
  const counts: number[] = [];
  const handles: Array<{ destroy: () => void }> = [];
  await renderFinishedGames(host, (n) => counts.push(n), {
    ctx: { isConnected: () => host.isConnected, handles: handles as never },
    ...(mountBoard ? { mountBoard } : {}),
  });
  await settle();
  return { host, counts, calls, handles };
}

const seenPosts = (calls: Array<{ url: string; init?: RequestInit }>) =>
  calls.filter((call) => call.url === '/api/notifications/seen');

const cards = (host: HTMLElement) => [
  ...host.querySelectorAll<HTMLElement>('.correspondence-finished-grid > .current-game-finished'),
];

const metaLines = (card: HTMLElement | undefined) =>
  [...(card?.querySelectorAll('.correspondence-finished-meta-line') ?? [])].map(
    (line) => line.textContent ?? '',
  );

describe('correspondence: recently finished', () => {
  beforeEach(() => mountShowcaseBoard.mockClear());
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it('stays hidden with no finished games, and when the read fails', async () => {
    const empty = await render([]);
    expect(empty.host.hidden).toBe(true);
    expect(empty.host.childElementCount).toBe(0);
    expect(empty.counts).toEqual([0]);
    expect(seenPosts(empty.calls)).toHaveLength(0);

    const failed = await render([finishedGame()], false);
    expect(failed.host.hidden).toBe(true);
    expect(failed.counts).toEqual([0]);
  });

  it('a lost game: a /games card with both names and scores, the board, a footer, and a link', async () => {
    const { host, counts, handles } = await render([finishedGame()]);
    expect(host.hidden).toBe(false);
    expect(counts).toEqual([1]);
    expect(host.querySelector('h2')?.textContent).toBe('Recently finished');
    expect(host.querySelector('.correspondence-count')?.textContent).toBe('1');
    const [card] = cards(host);
    expect(card?.tagName).toBe('A');
    expect(card?.getAttribute('href')).toBe('/xiangqi/game/xq_room1');
    // The /games card face: a name row each side of the board, each with its score.
    expect([...(card?.children ?? [])].map((el) => el.className.split(' ')[0])).toEqual([
      'current-game-finished-seat',
      'current-game-board',
      'current-game-finished-seat',
      'current-game-meta',
    ]);
    const seats = [...(card?.querySelectorAll('.current-game-finished-seat') ?? [])];
    const byName = new Map(
      seats.map((seat) => [
        seat.querySelector('.current-game-finished-seat-name')?.textContent,
        seat.querySelector('.current-game-finished-score')?.textContent,
      ]),
    );
    expect(byName.get('Bob')).toBe('1');
    expect(byName.get('Me')).toBe('0');
    // The footer: result, variant and how it ended; then the date. No source
    // pill and no ply count.
    const [first, second] = metaLines(card);
    expect(first).toBe('Loss · Xiangqi · Checkmate');
    expect(second).toBe('Oct 13');
    expect(card?.textContent).not.toContain('Human vs human');
    expect(card?.textContent).not.toContain('plies');
    expect(card?.querySelector('.profile-game-new')).toBeNull();
    // The board is mounted, and the page keeps its handle for teardown.
    expect(mountShowcaseBoard).toHaveBeenCalledTimes(1);
    expect(handles).toHaveLength(1);
    // The full history is the profile.
    const foot = host.querySelector('.correspondence-finished-foot');
    expect(foot?.textContent).toContain('The last 14 days.');
    expect(foot?.querySelector('a')?.getAttribute('href')).toBe('/@/me');
  });

  it('a won game by the opponent running out of days', async () => {
    const { host } = await render([finishedGame({ result: 'red-wins', termination: 'timeout' })]);
    const [first] = metaLines(cards(host)[0]);
    expect(first).toBe('Win · Xiangqi · Timeout');
  });

  it('a rated game shows your rating after it and the change', async () => {
    const base = finishedGame();
    const participants = (base.participants ?? []).map((p) =>
      p.color === 'red' ? { ...p, ratingBefore: 1535, ratingAfter: 1523 } : p,
    );
    const { host } = await render([finishedGame({ rated: true, participants })]);
    expect(metaLines(cards(host)[0])[1]).toBe('1523 (-12) · Oct 13');
  });

  it('a game that ended since the last visit is tagged New, and the page marks it seen', async () => {
    const { host, calls } = await render([
      finishedGame({
        roomId: 'xq_new',
        isNew: true,
        termination: 'resignation',
        result: 'red-wins',
      }),
      finishedGame({ roomId: 'xq_old' }),
    ]);
    const shown = cards(host);
    expect(shown).toHaveLength(2);
    expect(shown[0]?.querySelector('.profile-game-new')?.textContent).toBe('New');
    expect(shown[1]?.querySelector('.profile-game-new')).toBeNull();
    const posts = seenPosts(calls);
    expect(posts).toHaveLength(1);
    expect(JSON.parse(String(posts[0]?.init?.body))).toEqual({ kind: 'correspondence-finished' });
  });

  it('marks nothing seen when nothing is new', async () => {
    const { calls } = await render([finishedGame()]);
    expect(seenPosts(calls)).toHaveLength(0);
  });

  it('a game the server will not open keeps its card but is not a link', async () => {
    const { host } = await render([finishedGame({ unavailable: 'old-rules' })]);
    const [card] = cards(host);
    expect(card?.hasAttribute('href')).toBe(false);
    expect(card?.getAttribute('aria-disabled')).toBe('true');
    expect(metaLines(card)[1]).toContain('Old rules');
  });

  it('shows the first few games and builds the rest with Show more, in order', async () => {
    const games = Array.from({ length: FINISHED_SHOWN + 3 }, (_, i) =>
      finishedGame({ roomId: `xq_${i}` }),
    );
    // A stand-in mount: this test is about which cards load a board and when.
    // (In vitest only the first lazy import of the mocked showcase-board is
    // the mock, so a page that mounts several real boards here would reach
    // the real renderer.)
    const mountBoard = vi.fn(
      async (_host: HTMLElement, _game: FinishedCorrespondenceGame, _isLive: () => boolean) => null,
    );
    const { host } = await render(games, true, mountBoard);
    // The count names every game, not just the ones showing.
    expect(host.querySelector('.correspondence-count')?.textContent).toBe(String(games.length));
    expect(cards(host)).toHaveLength(FINISHED_SHOWN);
    // A board loads only for a card that shows.
    expect(mountBoard.mock.calls.map((call) => call[1].roomId)).toEqual(
      games.slice(0, FINISHED_SHOWN).map((g) => g.roomId),
    );
    const more = host.querySelector<HTMLButtonElement>('.correspondence-finished-more');
    expect(more?.hidden).toBe(false);
    expect(more?.textContent).toBe('Show more');
    more?.click();
    await settle();
    expect(cards(host).map((card) => card.dataset.roomId)).toEqual(games.map((g) => g.roomId));
    expect(mountBoard).toHaveBeenCalledTimes(games.length);
    expect(more?.hidden).toBe(true);
  });

  it('a new game past the first row still shows, in its place', async () => {
    const games = Array.from({ length: FINISHED_SHOWN + 2 }, (_, i) =>
      finishedGame({ roomId: `xq_${i}`, isNew: i === FINISHED_SHOWN + 1 }),
    );
    const { host } = await render(games);
    expect(cards(host).map((card) => card.dataset.roomId)).toEqual([
      ...games.slice(0, FINISHED_SHOWN).map((g) => g.roomId),
      `xq_${FINISHED_SHOWN + 1}`,
    ]);
    host.querySelector<HTMLButtonElement>('.correspondence-finished-more')?.click();
    expect(cards(host).map((card) => card.dataset.roomId)).toEqual(games.map((g) => g.roomId));
  });

  it('needs no Show more when every game fits', async () => {
    const games = Array.from({ length: FINISHED_SHOWN }, (_, i) =>
      finishedGame({ roomId: `xq_${i}` }),
    );
    const { host } = await render(games);
    expect(cards(host)).toHaveLength(FINISHED_SHOWN);
    expect(host.querySelector<HTMLButtonElement>('.correspondence-finished-more')?.hidden).toBe(
      true,
    );
  });

  // Hidden information: the card draws exactly what /games draws for the same
  // finished game, from the same public event stream (/api/games/:id/events,
  // the same for every viewer), with the same mount options. Nothing on this
  // page builds or carries a board of its own.
  it.each(['jieqi', 'banqi'])(
    'a finished %s board is mounted exactly as /games mounts it',
    async (variant) => {
      const game = finishedGame({
        roomId: `${variant}_room`,
        variant,
        participants: [
          {
            color: 'red',
            displayName: 'Me',
            subjectType: 'user',
            subjectId: 'u_me',
            visibility: 'public',
          },
          {
            color: 'black',
            displayName: 'Bob',
            subjectType: 'user',
            subjectId: 'u_bob',
            handle: 'bob',
            visibility: 'public',
          },
        ],
      });
      const { host, calls } = await render([game]);
      expect(mountShowcaseBoard).toHaveBeenCalledTimes(1);
      const pageCall = mountShowcaseBoard.mock.calls[0] as unknown as unknown[];
      expect(host.contains(pageCall[0] as HTMLElement)).toBe(true);

      // /games: the same tile builder and the same mount, on its own host.
      mountShowcaseBoard.mockClear();
      const gamesTile = buildFinishedTile(game);
      document.body.append(gamesTile);
      const gamesHost = gamesTile.querySelector<HTMLElement>('.current-game-board');
      if (!gamesHost) throw new Error('no board host');
      await mountFinishedTileBoard(gamesHost, game, () => true);
      const gamesCall = mountShowcaseBoard.mock.calls[0] as unknown as unknown[];
      const [, pageSpec, pageRoom, pageOptions] = pageCall as [
        unknown,
        string,
        string,
        Record<string, unknown>,
      ];
      const [, gamesSpec, gamesRoom, gamesOptions] = gamesCall as [
        unknown,
        string,
        string,
        Record<string, unknown>,
      ];
      expect(pageSpec).toBe(gamesSpec);
      expect(pageRoom).toBe(gamesRoom);
      const { loaderForId: pageLoader, onLoadError: _a, ...pageRest } = pageOptions;
      const { loaderForId: gamesLoader, onLoadError: _b, ...gamesRest } = gamesOptions;
      expect(JSON.stringify(pageRest)).toBe(JSON.stringify(gamesRest));
      expect(pageLoader).toBe(gamesLoader);
      // The loader reads the public event stream and nothing else.
      await (pageLoader as (id: string) => Promise<unknown>)(game.roomId);
      expect(calls.some((call) => call.url === `/api/games/${game.roomId}/events`)).toBe(true);
      // The card face matches /games apart from this page's footer line.
      const pageCard = cards(host)[0];
      const pageFace = [...(pageCard?.children ?? [])]
        .filter((el) => !el.classList.contains('correspondence-finished-meta'))
        .map((el) => (el.classList.contains('current-game-board') ? 'board' : el.outerHTML));
      const gamesFace = [...gamesTile.children].map((el) =>
        el.classList.contains('current-game-board') ? 'board' : el.outerHTML,
      );
      expect(pageFace).toEqual(gamesFace);
    },
  );
});
