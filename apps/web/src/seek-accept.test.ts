import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildChallengeCard,
  buildClosedNotice,
  buildGoneNotice,
  buildSignedOutChallengeCard,
  type ChallengeView,
} from './challenge-accept.js';
import {
  buildHostCard,
  buildIncomingChallengeCard,
  mountCorrespondence,
} from './correspondence.js';
import { buildGamesSeekCard } from './current-games.js';
import { corrSeekRow, openLandingSetupDialog } from './landing-play.js';
import {
  buildCorrespondenceListDeadlineNotice,
  buildSeekAcceptAction,
  seekAcceptErrorText,
  seekSignInHref,
} from './seek-accept.js';
import { setResolvedSignedIn } from './signed-in-state.js';

// Open correspondence seeks are accepted in place wherever they are listed, and
// the /challenge page reads as an open seek or a challenge from `visibility`.

const seek = { id: 'seek_9', gameSpecId: 'jieqi', daysPerMove: 3, creatorName: 'Erin' };

function stubAccept(status: number, body: unknown) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('seek sign-in link', () => {
  it('uses the sign-in tab and the referrer the account page reads back', () => {
    expect(seekSignInHref('seek_9', 'en')).toBe(
      '/account?tab=login&referrer=%2Fchallenge%2Fseek_9',
    );
    const params = new URLSearchParams(seekSignInHref('a/b', 'en').split('?')[1]);
    expect(params.get('tab')).toBe('login');
    expect(params.get('referrer')).toBe('/challenge/a%2Fb');
    expect(params.has('return')).toBe(false);
  });

  it('is what a signed-out Accept links to', () => {
    const link = buildSeekAcceptAction({
      className: 'x',
      seek,
      signedIn: false,
      surface: 'games',
    });
    expect(link.tagName).toBe('A');
    expect(link.getAttribute('href')).toBe('/account?tab=login&referrer=%2Fchallenge%2Fseek_9');
  });
});

describe('accept error copy', () => {
  it('links the first move owed instead of treating the seek as closed', async () => {
    stubAccept(409, {
      error: 'first_move_owed',
      roomId: 'xq_owed',
      opponentName: '<Erin>',
    });
    const status = document.createElement('p');
    const gone = vi.fn();
    const action = buildSeekAcceptAction({
      className: 'x',
      seek,
      signedIn: true,
      surface: 'correspondence',
      status,
      onGone: gone,
    }) as HTMLButtonElement;
    action.click();
    await flush();
    expect(status.textContent).toBe(
      'Make your first move in your game against <Erin> before starting another.',
    );
    expect(status.querySelector('a')?.getAttribute('href')).toBe('/room/xq_owed');
    expect(status.querySelector('erin')).toBeNull();
    expect(action.disabled).toBe(false);
    expect(gone).not.toHaveBeenCalled();
  });

  it('reads the same for a public seek taken, withdrawn or expired', () => {
    for (const code of ['seek_taken', 'seek_not_found', 'challenge_expired']) {
      expect(seekAcceptErrorText(code, 'public', 'en')).toBe('This seek is no longer open.');
    }
  });

  it('keeps challenge wording for a private link and maps seek_not_found', () => {
    expect(seekAcceptErrorText('seek_not_found', 'private', 'en')).toBe(
      'This challenge is no longer open.',
    );
    expect(seekAcceptErrorText('seek_taken', 'private', 'en')).toBe(
      'This challenge is no longer open.',
    );
    expect(seekAcceptErrorText('challenge_expired', 'private', 'en')).toBe(
      'This challenge has expired.',
    );
    expect(seekAcceptErrorText('boom', 'public', 'en')).toBe('Could not accept. Try again.');
  });

  // Two accounts excluded from stats never play each other rated (2026-11-26).
  it('says why a rated seek between two stats-excluded accounts is refused', () => {
    for (const kind of ['public', 'private'] as const) {
      expect(seekAcceptErrorText('opponent_rated_requires_counted_account', kind, 'en')).toBe(
        'Rated games are not played between two accounts excluded from stats.',
      );
    }
  });

  it('formats host_spec_active and host_full refusals with the host username and disables retry on standing seeks', async () => {
    const hostName = 'brianhliou';
    expect(seekAcceptErrorText('host_spec_active', 'public', 'en', { hostName })).toBe(
      'You already have an active game in this variant with brianhliou. Finish it to start another.',
    );
    expect(
      seekAcceptErrorText('host_spec_active', 'public', 'en', { gameSpecId: 'xiangqi', hostName }),
    ).toBe('You already have an active Xiangqi game with brianhliou. Finish it to start another.');
    expect(seekAcceptErrorText('host_full', 'public', 'en', { limit: 30, hostName })).toBe(
      'brianhliou has 30 games going, the most at once. Try again in a few days.',
    );
    // Without a limit on the refusal, the server's cap of 30, never 15.
    expect(seekAcceptErrorText('host_full', 'public', 'en', { hostName })).toContain('30 games');
    // The per-player cap of two games with the host, named, not a generic failure.
    expect(
      seekAcceptErrorText('player_limit_reached', 'public', 'en', { limit: 2, hostName }),
    ).toBe('You already have 2 games going with brianhliou. Finish one to start another.');
    expect(seekAcceptErrorText('player_limit_reached', 'public', 'en', { hostName })).toContain(
      '2 games going',
    );

    stubAccept(409, { error: 'host_spec_active', gameSpecId: 'xiangqi' });
    const status = document.createElement('p');
    status.hidden = true;
    const gone = vi.fn();
    const button = buildSeekAcceptAction({
      seek: {
        id: 'host-standing:xiangqi',
        gameSpecId: 'xiangqi',
        daysPerMove: 3,
        creatorName: 'brianhliou',
      },
      surface: 'correspondence',
      className: 'is-accept',
      signedIn: true,
      status,
      onGone: gone,
    }) as HTMLButtonElement;
    button.click();
    await flush();
    expect(status.hidden).toBe(false);
    expect(status.textContent).toBe(
      'You already have an active Xiangqi game with brianhliou. Finish it to start another.',
    );
    expect(button.disabled).toBe(true);
    expect(gone).not.toHaveBeenCalled();
  });
});

describe('/games seek card', () => {
  it('accepts in place: POSTs accept and goes to the room, never to /challenge', async () => {
    const fetchMock = stubAccept(200, { url: '/room/abc' });
    const navigate = vi.fn();
    const card = buildGamesSeekCard(seek, { navigate, signedIn: true });
    expect(card.querySelector('a.current-game-open')).toBeNull();
    expect(card.querySelector('a[href*="/challenge/"]')).toBeNull();

    const accept = card.querySelector<HTMLButtonElement>('button.current-game-seek-accept');
    expect(accept?.textContent).toBe('Accept');
    accept?.click();
    await flush();

    expect(fetchMock).toHaveBeenCalledWith('/api/correspondence/seeks/seek_9/accept', {
      method: 'POST',
    });
    expect(navigate).toHaveBeenCalledWith('/room/abc');
    expect(navigate).not.toHaveBeenCalledWith(expect.stringContaining('/challenge/'));
  });

  it('says a taken seek is no longer open and stops offering it', async () => {
    stubAccept(404, { error: 'seek_not_found' });
    const navigate = vi.fn();
    const card = buildGamesSeekCard(seek, { navigate, signedIn: true });
    const accept = card.querySelector<HTMLButtonElement>('button.current-game-seek-accept');
    accept?.click();
    await flush();
    const status = card.querySelector<HTMLElement>('.current-game-seek-status');
    expect(status?.hidden).toBe(false);
    expect(status?.textContent).toBe('This seek is no longer open.');
    expect(accept?.disabled).toBe(true);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('sends a stale signed-in hint to sign in on a 401', async () => {
    stubAccept(401, { error: 'unauthorized' });
    const navigate = vi.fn();
    const card = buildGamesSeekCard(seek, { navigate, signedIn: true });
    card.querySelector<HTMLButtonElement>('button.current-game-seek-accept')?.click();
    await flush();
    expect(navigate).toHaveBeenCalledWith('/account?tab=login&referrer=%2Fchallenge%2Fseek_9');
  });

  it("marks Accept with the accepter's colour, or random colours, and keeps the line to the terms", () => {
    const view = (preferredColor: string) => {
      const card = buildGamesSeekCard({ ...seek, preferredColor }, { signedIn: true });
      return {
        disc: card
          .querySelector('.current-game-seek-slot .current-game-seat-disc')
          ?.getAttribute('aria-label'),
        line: card.querySelector('.current-game-line')?.textContent,
      };
    };
    // The poster moves first, so the accepter plays the second mover.
    expect(view('first')).toEqual({ disc: 'Black', line: 'Jieqi · 3 days per move' });
    expect(view('second')).toEqual({ disc: 'Red', line: 'Jieqi · 3 days per move' });
    expect(view('random')).toEqual({ disc: 'Random colors', line: 'Jieqi · 3 days per move' });
  });

  it("puts Accept in the empty seat under the board, not beside the poster's name", () => {
    const card = buildGamesSeekCard({ ...seek, preferredColor: 'random' }, { signedIn: true });
    const accept = card.querySelector('.current-game-seek-accept');
    const slot = accept?.parentElement;
    expect(slot?.classList.contains('current-game-seek-slot')).toBe(true);
    expect(slot?.parentElement).toBe(card);
    expect(slot?.previousElementSibling?.classList.contains('current-game-board')).toBe(true);
    expect(slot?.querySelector('.current-game-seat-name')).toBeNull();
    expect(card.querySelector('.is-empty-seat, .current-game-seek-actions')).toBeNull();
  });

  it("turns the board to the accepter's side when the poster picked one; random stays", () => {
    const view = (preferredColor: string) => {
      const card = buildGamesSeekCard({ ...seek, preferredColor }, { signedIn: true });
      const seats = [...card.querySelectorAll(':scope > .current-game-seat')];
      return {
        emptySeatAtBottom: seats[1]?.classList.contains('current-game-seek-slot') ?? false,
        perspective: card.querySelector<HTMLElement>('.current-game-board')?.dataset.perspective,
      };
    };
    expect(view('first')).toEqual({ emptySeatAtBottom: true, perspective: 'second' });
    expect(view('second')).toEqual({ emptySeatAtBottom: true, perspective: 'first' });
    expect(view('random')).toEqual({ emptySeatAtBottom: true, perspective: undefined });
  });

  it('keeps your own seek leading to /correspondence with no Accept', () => {
    const card = buildGamesSeekCard({ ...seek, isMine: true }, { signedIn: true });
    expect(card.querySelector('a.current-game-open')?.getAttribute('href')).toBe('/correspondence');
    expect(card.querySelector('.current-game-seek-accept')).toBeNull();
  });
});

describe('homepage lobby correspondence row', () => {
  it('joins in place instead of linking to /challenge', () => {
    const row = corrSeekRow({ ...seek, isMine: false }, 'en', { signedIn: true });
    const join = row.querySelector('.landing-lobby-join');
    expect(join?.tagName).toBe('BUTTON');
    expect(join?.textContent).toBe('Join');
    expect(row.querySelector('a[href*="/challenge/"]')).toBeNull();
  });
});

describe('/challenge page copy', () => {
  const view: ChallengeView = {
    id: 'seek_4',
    gameSpecId: 'xiangqi',
    daysPerMove: 3,
    preferredColor: 'random',
    visibility: 'public',
    challengerName: 'Erin',
    isMine: false,
    canAccept: true,
    canDecline: false,
    expired: false,
  };

  it('a public seek is someone looking for a game, not a challenge to you', () => {
    const card = buildChallengeCard(view);
    expect(card.querySelector('h1')?.textContent).toBe('Erin is looking for a game');
    expect(card.textContent).not.toContain('challenged you');
    expect(card.querySelector('.challenge-subhead')?.textContent).toContain('Xiangqi');
  });

  it('a private link keeps "challenged you"', () => {
    const card = buildChallengeCard({ ...view, visibility: 'private' });
    expect(card.querySelector('h1')?.textContent).toBe('Erin challenged you');
  });

  it('an expired public seek says it is no longer open and points to open games', () => {
    const card = buildChallengeCard({ ...view, expired: true, canAccept: false });
    expect(card.querySelector('.challenge-status')?.textContent).toBe(
      'This seek is no longer open.',
    );
    expect(card.querySelector('a[href="/games"]')?.textContent).toBe('See open games');
  });

  it('maps seek_not_found on accept to the neutral line', async () => {
    stubAccept(404, { error: 'seek_not_found' });
    const card = buildChallengeCard(view);
    card.querySelector<HTMLButtonElement>('.challenge-actions .challenge-btn')?.click();
    await flush();
    const status = card.querySelector<HTMLElement>('.challenge-status');
    expect(status?.textContent).toBe('This seek is no longer open.');
    expect(status?.textContent).not.toBe('Could not accept. Try again.');
    expect(card.querySelector('a[href="/games"]')).not.toBeNull();
  });

  it('gives the poster of a public seek Cancel, not a share link', async () => {
    const fetchMock = stubAccept(200, { ok: true });
    const host = document.createElement('div');
    const card = buildChallengeCard({ ...view, isMine: true, canAccept: false });
    host.append(card);
    expect(card.querySelector('h1')?.textContent).toBe('Your open seek');
    expect(card.querySelector('.challenge-share-link')).toBeNull();
    const cancel = [...card.querySelectorAll('button')].find((b) => b.textContent === 'Cancel');
    cancel?.click();
    await flush();
    expect(fetchMock).toHaveBeenCalledWith('/api/correspondence/seeks/seek_4', {
      method: 'DELETE',
    });
    expect(host.querySelector('h1')?.textContent).toBe('Seek cancelled');
  });

  it('keeps the share link for the poster of a private link', () => {
    const card = buildChallengeCard({
      ...view,
      isMine: true,
      canAccept: false,
      visibility: 'private',
    });
    expect(card.querySelector('h1')?.textContent).toBe('Your challenge');
    expect(card.querySelector('.challenge-share-link')).not.toBeNull();
  });

  it('a 404 reads for either kind and links to open games', () => {
    const notice = buildClosedNotice();
    expect(notice.querySelector('h1')?.textContent).toBe('This game offer is no longer open');
    expect(notice.querySelector('a[href="/games"]')?.textContent).toBe('See open games');
  });

  // #527: the 410 body names what happened to the offer.
  it('a 410 taken offer names who took it and links to watch the game', () => {
    const notice = buildGoneNotice({ reason: 'taken', roomId: 'room_9', accepterName: 'Bo' });
    expect(notice.querySelector('h1')?.textContent).toBe('Taken by Bo');
    expect(notice.querySelector('a[href="/room/room_9"]')?.textContent).toBe('Watch');
    expect(notice.querySelector('a[href="/games"]')?.textContent).toBe('See open games');
  });

  it('a 410 taken offer the viewer plays in opens the game instead', () => {
    const notice = buildGoneNotice({ reason: 'taken', roomId: 'room_9', youPlay: true });
    expect(notice.querySelector('h1')?.textContent).toBe('This game has started');
    expect(notice.querySelector('a[href="/room/room_9"]')?.textContent).toBe('Open game');
    expect(notice.querySelector('a[href="/games"]')).toBeNull();
  });

  // #1241: a taken offer whose game already finished or aborted says so and
  // links to Review (finished) or open games (aborted), never "has started".
  it('a 410 taken offer whose game finished links to Review instead of Watch', () => {
    const stranger = buildGoneNotice({
      reason: 'taken',
      roomId: 'dchx_9',
      accepterName: 'Bo',
      gameStatus: 'finished',
      gameSpecId: 'dark-chess',
    });
    expect(stranger.querySelector('h1')?.textContent).toBe('Taken by Bo');
    expect(stranger.textContent).toContain('The game has finished. You can review it.');
    expect(stranger.textContent).not.toContain('has started');
    expect(stranger.querySelector('a[href="/game/dchx_9"]')?.textContent).toBe('Review game');
    expect(stranger.querySelector('a[href="/games"]')?.textContent).toBe('See open games');

    const player = buildGoneNotice({
      reason: 'taken',
      roomId: 'xq_42',
      youPlay: true,
      gameStatus: 'finished',
      gameSpecId: 'xiangqi',
    });
    expect(player.querySelector('h1')?.textContent).toBe('This game has finished');
    expect(player.querySelector('a[href="/xiangqi/game/xq_42"]')?.textContent).toBe('Review game');
    expect(player.querySelector('a[href="/games"]')).toBeNull();
  });

  it('a 410 taken offer whose game was aborted links only to open games', () => {
    const stranger = buildGoneNotice({
      reason: 'taken',
      roomId: 'xq_43',
      accepterName: 'Bo',
      gameStatus: 'aborted',
    });
    expect(stranger.querySelector('h1')?.textContent).toBe('Taken by Bo');
    expect(stranger.textContent).toContain('aborted');
    expect(stranger.querySelector('a[href*="/room/"]')).toBeNull();
    expect(stranger.querySelector('a[href="/games"]')?.textContent).toBe('See open games');

    const player = buildGoneNotice({
      reason: 'taken',
      roomId: 'xq_43',
      youPlay: true,
      gameStatus: 'aborted',
    });
    expect(player.querySelector('h1')?.textContent).toBe('This game was aborted');
    expect(player.querySelector('a[href="/games"]')?.textContent).toBe('See open games');
  });

  it('a 410 withdrawn, declined or expired offer says so and links to open games', () => {
    for (const [reason, title] of [
      ['withdrawn', 'Withdrawn'],
      ['declined', 'Declined'],
      ['expired', 'Expired'],
    ] as const) {
      const notice = buildGoneNotice({ reason });
      expect(notice.querySelector('h1')?.textContent).toBe(title);
      expect(notice.querySelector('a[href="/games"]')?.textContent).toBe('See open games');
      expect(notice.textContent).not.toContain('\u2014');
    }
  });

  it('a 410 with no readable body falls back to the closed notice', () => {
    expect(buildGoneNotice(null).querySelector('h1')?.textContent).toBe(
      'This game offer is no longer open',
    );
    expect(
      buildGoneNotice({ reason: 'taken', accepterName: 'Bo' }).querySelector('h1')?.textContent,
    ).toBe('This game offer is no longer open');
  });
});

// #1220: these assertions inspect the rendered accept surfaces, with each
// offer's own pace. Checking only a translation helper would miss a forgotten
// Join or a directed challenge rendered through the compact homepage card.
describe('correspondence move deadline at commitment', () => {
  afterEach(() => {
    document.body.replaceChildren();
    window.history.replaceState(null, '', '/');
    setResolvedSignedIn(undefined);
    vi.unstubAllEnvs();
  });

  // The house game is casual, so its card promises the reminder email instead
  // of the forfeit line every other accept control carries.
  const locales = [
    [
      'en',
      '/',
      (days: number) =>
        `You'll have ${days} ${days === 1 ? 'day' : 'days'} for each move. Miss one and you lose the game.`,
      (days: number) =>
        `You'll have ${days} ${days === 1 ? 'day' : 'days'} for each move. We'll email you a reminder before time runs out.`,
    ],
    [
      'zh-Hans',
      '/zh-hans/',
      (days: number) => `你每步有 ${days} 天时间。超时未走就会判负。`,
      (days: number) => `你每步有 ${days} 天时间。时间快到时，我们会发邮件提醒你。`,
    ],
    [
      'zh-Hant',
      '/zh-hant/',
      (days: number) => `你每步有 ${days} 天時間。超時未走就會判負。`,
      (days: number) => `你每步有 ${days} 天時間。時間快到時，我們會寄電子郵件提醒你。`,
    ],
  ] as const;

  for (const [locale, path, copy, hostCopy] of locales) {
    it.each([1, 3, 7])(
      `renders the room's deadline beside each single accept control (${locale}, %s days)`,
      (daysPerMove) => {
        window.history.replaceState(null, '', path);
        const offer = { ...seek, daysPerMove, isMine: false };
        const challenge: ChallengeView = {
          ...offer,
          preferredColor: 'random',
          visibility: 'private',
          challengerName: 'Erin',
          isMine: false,
          canAccept: true,
          canDecline: true,
          expired: false,
        };
        const incoming = { ...challenge, createdAt: new Date().toISOString() };
        const surfaces = [
          buildIncomingChallengeCard(incoming, () => {}),
          buildIncomingChallengeCard(incoming, () => {}, { compact: true }),
          buildChallengeCard(challenge),
          buildChallengeCard({ ...challenge, visibility: 'public' }),
          buildSignedOutChallengeCard(challenge, challenge.id),
          buildHostCard({
            signedIn: true,
            isHost: false,
            canPlay: true,
            daysPerMove,
            gameSpecIds: ['xiangqi'],
            host: { handle: 'host', displayName: 'Host' },
            limits: { perPlayer: 3, total: 100 },
          }),
        ];
        for (const surface of surfaces) {
          const notice = surface.querySelector('.correspondence-deadline-notice');
          const expected = surface.classList.contains('correspondence-host') ? hostCopy : copy;
          expect(notice?.textContent, surface.className).toBe(expected(daysPerMove));
          expect(notice?.closest('button, a, dialog')).toBeNull();
          expect(surface.querySelectorAll('.correspondence-deadline-notice')).toHaveLength(1);
        }
      },
    );
  }

  const listCopy: Record<string, string> = {
    en: 'Every move has a deadline. Miss one and you lose the game.',
    'zh-Hans': '每步都有期限。超时未走就会判负。',
    'zh-Hant': '每步都有期限。超時未走就會判負。',
  };

  for (const [locale] of locales) {
    it(`a list of open seeks says the deadline once, not on every card (${locale})`, () => {
      const offers = [1, 7].map((daysPerMove, i) => ({
        ...seek,
        id: `seek_${i}`,
        daysPerMove,
        isMine: false,
      }));
      for (const offer of offers) {
        // Each card already shows its days per move; no sentence repeats it.
        expect(
          buildGamesSeekCard(offer, { signedIn: true }).querySelector(
            '.correspondence-deadline-notice',
          ),
        ).toBeNull();
        expect(
          corrSeekRow(offer, locale, { signedIn: true }).querySelector(
            '.correspondence-deadline-notice',
          ),
        ).toBeNull();
      }
      expect(buildCorrespondenceListDeadlineNotice(locale).textContent).toBe(listCopy[locale]);
    });
  }

  it('/correspondence says the deadline once, in the intro, not under the seeks', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async (url: string) =>
          new Response(
            JSON.stringify(
              url === '/api/correspondence/seeks'
                ? {
                    seeks: [1, 7].map((daysPerMove, i) => ({
                      ...seek,
                      id: `seek_${i}`,
                      daysPerMove,
                      isMine: false,
                      preferredColor: 'random',
                    })),
                  }
                : { games: [], challenges: [], seeks: [], enabled: false },
            ),
            { status: 200 },
          ),
      ),
    );
    const root = document.createElement('div');
    await mountCorrespondence(root);
    const grid = root.querySelector('.correspondence-seek-grid');
    expect(grid?.querySelectorAll('.seek-card, article').length).toBeGreaterThan(0);
    expect(grid?.querySelector('.correspondence-deadline-notice')).toBeNull();
    expect(root.querySelectorAll('.correspondence-deadline-list')).toHaveLength(0);
    const intro = root.querySelector('.correspondence-subtitle')?.textContent ?? '';
    expect(intro.endsWith(` ${listCopy.en}`)).toBe(true);
    expect(intro.split(listCopy.en)).toHaveLength(2);
  });

  // The pace chips name the days, so the setup hint only says what a miss costs, and it
  // sits under Time so the dialog keeps one height in both paces.
  it('puts the short setup deadline under Time across day changes, and units for live play', () => {
    vi.stubEnv('VITE_CORRESPONDENCE_ENABLED', 'true');
    setResolvedSignedIn(true);
    openLandingSetupDialog({
      mode: 'lobby',
      initialGameSpecId: 'jieqi',
      initialTimeMode: 'correspondence',
      initialCorrespondenceDays: 1,
      locale: 'en',
    });
    expect(
      document.querySelector('.landing-setup-actions .correspondence-deadline-notice'),
    ).toBeNull();
    const notice = document.querySelector<HTMLElement>(
      '[data-setup-section="time"] .landing-setup-row-hint',
    );
    expect(notice?.textContent).toBe('Miss a move and you lose.');
    const seven = [
      ...document.querySelectorAll<HTMLButtonElement>('.landing-correspondence-presets button'),
    ].find((button) => button.textContent?.includes('7'));
    expect(seven).toBeDefined();
    seven?.click();
    expect(notice?.textContent).toBe('Miss a move and you lose.');
    const live = document.querySelector<HTMLButtonElement>('.landing-time-mode button');
    expect(live).not.toBeNull();
    live?.click();
    expect(notice?.textContent).toBe('minutes + seconds per move');
  });

  it('does not warn on your own seek or an expired challenge without an accept control', () => {
    expect(
      buildGamesSeekCard({ ...seek, isMine: true }).querySelector(
        '.correspondence-deadline-notice',
      ),
    ).toBeNull();
    expect(
      buildChallengeCard({
        ...seek,
        preferredColor: 'random',
        visibility: 'private',
        challengerName: 'Erin',
        isMine: false,
        canAccept: false,
        canDecline: false,
        expired: true,
      }).querySelector('.correspondence-deadline-notice'),
    ).toBeNull();
  });
});
