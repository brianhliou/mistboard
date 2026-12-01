import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FeaturedGame } from './game-display.js';
import { buildProfileGameRow } from './profile-ui.js';
import { webVariantTenants } from './variant-tenant/registry.js';

function game(overrides: Partial<FeaturedGame> = {}): FeaturedGame {
  return {
    roomId: 'room_1',
    variant: 'dark-chess',
    mode: 'pvp',
    rated: false,
    result: 'white-wins',
    termination: 'resignation',
    plyCount: 12,
    whiteName: null,
    blackName: null,
    corpusId: null,
    endedAt: '2026-06-07T12:00:00.000Z',
    participants: [
      {
        color: 'white',
        displayName: 'Alice',
        subjectType: 'user',
        subjectId: 'u_alice',
        visibility: 'public',
      },
      {
        color: 'black',
        displayName: 'Bob',
        subjectType: 'user',
        subjectId: 'u_bob',
        visibility: 'public',
      },
    ],
    playerColor: 'white',
    ...overrides,
  };
}

describe('profile game rows', () => {
  it('puts full names on opponent and neutral pairing name elements', () => {
    const fullName = 'Misty Three Kingdoms Banqi Level 7';
    const fixture = game({
      variant: 'three-kingdoms-banqi',
      participants: [
        {
          color: 'white',
          displayName: 'Ann',
          subjectType: 'user',
          subjectId: 'ann',
          visibility: 'public',
        },
        {
          color: 'black',
          displayName: 'MistyThreeKingdomsBanqi level 7',
          subjectType: 'engine-version',
          subjectId: 'misty-three-kingdoms-banqi-level-7',
          visibility: 'public',
        },
      ],
    });
    const opponent = buildProfileGameRow(fixture).querySelector<HTMLElement>(
      '.profile-game-opponent-name',
    );
    expect(opponent?.title).toBe(fullName);
    const names = buildProfileGameRow(fixture, { neutral: true }).querySelectorAll<HTMLElement>(
      '.profile-game-opponent-name',
    );
    expect([...names].map((name) => name.title)).toEqual(['Ann', fullName]);
  });
  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('loads the shared bot summary when a bot opponent name is hovered', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          bot: {
            id: 'misty',
            displayName: 'Misty',
            bio: 'Searches hidden positions.',
            ownerType: 'system',
            defaultGameSpecId: 'dark-chess',
            activeEngineId: 'misty-v1',
            supportedGameSpecIds: ['dark-chess'],
            gamesTotal: 12,
            record: { games: 12, wins: 8, losses: 3, draws: 1 },
            rating: null,
          },
        }),
        { headers: { 'content-type': 'application/json' }, status: 200 },
      ),
    );
    const row = buildProfileGameRow(
      game({
        participants: [
          {
            color: 'white',
            displayName: 'Alice',
            subjectType: 'user',
            subjectId: 'u_alice',
            visibility: 'public',
          },
          {
            color: 'black',
            displayName: 'Misty',
            subjectType: 'bot',
            subjectId: 'misty',
            visibility: 'public',
          },
        ],
      }),
    );
    document.body.append(row);

    // The card hangs off the NAME, not the whole 'vs X' span: the name is also
    // the profile link, so hover target and click target are the same element.
    row.querySelector('.profile-game-opponent-name')?.dispatchEvent(new MouseEvent('mouseenter'));
    await vi.advanceTimersByTimeAsync(220);

    expect(fetchMock).toHaveBeenCalledWith('/api/bots/misty');
    expect(document.querySelector('.profile-summary-card-popover')?.textContent).toContain('Misty');
  });

  it('renders a banqi row vs the engine (not "vs White") and routes to the banqi surface', () => {
    // Regression: banqi names sides red/black, and a black player's opponent is
    // red. The opponent-colour resolver used to fall through to 'white', which
    // has no participant, so the row showed the literal seat "vs White" instead
    // of the engine. The href also fell through to /game/:id, whose chess-family
    // replay reducer 403s on banqi events.
    const row = buildProfileGameRow(
      game({
        roomId: 'bq_profile',
        variant: 'banqi',
        result: 'black-wins',
        participants: [
          {
            color: 'red',
            displayName: 'MistyBanqi - Strongest',
            subjectType: 'engine-version',
            subjectId: 'python-banqi-v1.0',
            visibility: 'private',
          },
          {
            color: 'black',
            displayName: 'dev-testing',
            subjectType: 'user',
            subjectId: 'u_dev',
            visibility: 'private',
          },
        ],
        playerColor: 'black',
      }),
    );

    const link = row.querySelector('a');
    expect(link?.getAttribute('href')).toBe('/banqi/game/bq_profile');
    expect(row.textContent).toContain('Win');
    expect(row.textContent).toContain('vs MistyBanqi - Strongest');
    expect(row.textContent).not.toContain('vs White');
    expect(row.textContent).toContain('Banqi');
    expect(row.textContent).toContain('Black');
  });

  it('renders a Flip Jungle row vs the engine (not "vs White") and routes to the flip-jungle surface', () => {
    // Regression (prod, 2026-07-03): Flip Jungle names sides red/black, so a
    // black player's opponent is red. profileGameHref/opponentColor were
    // hand-maintained switches that never listed jungle-flip, so the row showed
    // the literal seat "vs White" and the href fell through to /game/:id, whose
    // chess-family replay reducer 403s on jungle-flip events. Both now resolve
    // through the variant registry + spec family.
    const row = buildProfileGameRow(
      game({
        roomId: 'jgf_profile',
        variant: 'jungle-flip',
        result: 'red-wins',
        participants: [
          {
            color: 'red',
            displayName: 'MistyJungleFlip',
            subjectType: 'engine-version',
            subjectId: 'container-jungle-flip-v1',
            visibility: 'private',
          },
          {
            color: 'black',
            displayName: 'dev-testing',
            subjectType: 'user',
            subjectId: 'u_dev',
            visibility: 'private',
          },
        ],
        playerColor: 'black',
      }),
    );

    const link = row.querySelector('a');
    expect(link?.getAttribute('href')).toBe('/jungle-flip/game/jgf_profile');
    expect(row.textContent).toContain('vs Misty Flip Jungle');
    expect(row.textContent).not.toContain('vs White');
    expect(row.textContent).toContain('Flip Jungle');
    expect(row.textContent).toContain('Black');
  });

  it('routes jieqi profile rows to the jieqi surface', () => {
    const row = buildProfileGameRow(
      game({
        roomId: 'jq_profile',
        variant: 'jieqi',
        result: 'red-wins',
        participants: [
          {
            color: 'red',
            displayName: 'Red Player',
            subjectType: 'user',
            subjectId: 'red-user',
            visibility: 'private',
          },
          {
            color: 'black',
            displayName: 'PikaJieQi',
            subjectType: 'engine-version',
            subjectId: 'python-jieqi-v1.0',
            visibility: 'private',
          },
        ],
        playerColor: 'red',
      }),
    );

    expect(row.querySelector('a')?.getAttribute('href')).toBe('/jieqi/game/jq_profile');
    expect(row.textContent).toContain('vs PikaJieQi');
  });

  it('keeps chess profile rows on the chess game route', () => {
    const row = buildProfileGameRow(game());
    expect(row.querySelector('a')?.getAttribute('href')).toBe('/game/room_1');
    expect(row.textContent).toContain('Fog Chess');
    expect(row.textContent).toContain('White');
  });

  // Xiangqi mahjong seats are east/west, which only alternate the deal. The row
  // scored an east win as a loss (it compared against 'white-wins'), named the
  // opponent "White" and showed a "White" side pill.
  it('scores and names a xiangqi mahjong row by player, never by seat', () => {
    const seats = (result: string, playerColor: 'east' | 'west') =>
      buildProfileGameRow(
        game({
          roomId: 'xmj_profile',
          variant: 'xiangqi-mahjong',
          result,
          termination: 'checkmate',
          playerColor,
          participants: [
            {
              color: 'east',
              displayName: 'brianhliou',
              subjectType: 'user',
              subjectId: 'u_brian',
              visibility: 'public',
            },
            {
              color: 'west',
              displayName: 'Misty',
              subjectType: 'bot',
              subjectId: null,
              visibility: 'public',
            },
          ],
        }),
      );
    const won = seats('east-wins', 'east');
    expect(won.querySelector('.profile-game-outcome')?.textContent).toBe('Win');
    expect(won.textContent).toContain('vs Misty');
    expect(won.querySelector('.profile-game-side')).toBeNull();
    expect(won.textContent).not.toMatch(/White|Black|East|West/);
    expect(seats('west-wins', 'east').querySelector('.profile-game-outcome')?.textContent).toBe(
      'Loss',
    );
    expect(seats('west-wins', 'west').textContent).toContain('vs brianhliou');
  });

  // #1232: Red against Blue. Before this a Blue seat was scored on white-wins (so
  // every Blue win read as a loss), labelled White, and paired against a
  // non-existent Black seat, so its opponent read "vs Black".
  it('scores, names and links a Chinese checkers row by its Red and Blue seats', () => {
    const row = (result: string, playerColor: 'red' | 'blue') =>
      buildProfileGameRow(
        game({
          roomId: 'ccp_profile',
          variant: 'chinese-checkers',
          result,
          playerColor,
          participants: [
            {
              color: 'red',
              displayName: 'Ada',
              subjectType: 'user',
              subjectId: 'u_ada',
              visibility: 'public',
            },
            {
              color: 'blue',
              displayName: 'Bea',
              subjectType: 'user',
              subjectId: 'u_bea',
              visibility: 'public',
            },
          ],
        }),
      );
    const blueWon = row('blue-wins', 'blue');
    expect(blueWon.querySelector('.profile-game-outcome')?.textContent).toBe('Win');
    expect(blueWon.querySelector('.profile-game-side')?.textContent).toBe('Blue');
    expect(blueWon.textContent).toContain('vs Ada');
    expect(blueWon.querySelector('.profile-game-variant')?.textContent).toBe('Chinese Checkers');
    expect(blueWon.querySelector('.profile-game-row-open')?.getAttribute('href')).toBe(
      '/chinese-checkers/game/ccp_profile',
    );
    const redLost = row('blue-wins', 'red');
    expect(redLost.querySelector('.profile-game-outcome')?.textContent).toBe('Loss');
    expect(redLost.querySelector('.profile-game-side')?.textContent).toBe('Red');
    expect(redLost.textContent).toContain('vs Bea');
    expect(row('red-wins', 'red').querySelector('.profile-game-outcome')?.textContent).toBe('Win');
    // Planted: a Blue seat on a Red win is a loss, not a draw or a win.
    expect(row('red-wins', 'blue').querySelector('.profile-game-outcome')?.textContent).toBe(
      'Loss',
    );
    expect(blueWon.textContent).not.toMatch(/White|Black/);
  });

  it('draws a game played under earlier rules as a tagged row with no link', () => {
    const base = game();
    const row = buildProfileGameRow(
      game({
        roomId: 'chx_old',
        variant: 'crazyhouse-xiangqi',
        unavailable: 'old-rules',
        participants: base.participants?.map((seat) =>
          seat.color === 'black' ? { ...seat, handle: 'bob' } : seat,
        ),
      }),
    );
    const shell = row.querySelector('.profile-game-row');
    expect(row.querySelector('.profile-game-row-open')).toBeNull();
    expect(row.querySelector('[href*="chx_old"]')).toBeNull();
    expect(shell?.getAttribute('aria-disabled')).toBe('true');
    expect(shell?.classList.contains('profile-game-row-unavailable')).toBe(true);
    const tag = row.querySelector('.profile-game-unavailable');
    expect(tag?.textContent).toBe('Old rules');
    expect(tag?.getAttribute('title')).toBe(
      'Played under earlier rules; can no longer be replayed',
    );
    // The opponent link is the opponent's page, not the game's, and stays.
    expect(row.querySelector('a.profile-game-opponent-name')?.getAttribute('href')).toBe('/@/bob');
    // No em dash in user-facing copy.
    expect(row.innerHTML).not.toContain('—');
  });

  it('draws a variant with no game page as an Unsupported row with no link', () => {
    const row = buildProfileGameRow(
      game({ roomId: 'mj_table', variant: 'mahjong', unavailable: 'unsupported-variant' }),
    );
    expect(row.querySelector('.profile-game-row-open')).toBeNull();
    expect(row.querySelector('.profile-game-row')?.getAttribute('aria-disabled')).toBe('true');
    expect(row.querySelector('.profile-game-unavailable')?.textContent).toBe('Unsupported');
  });

  it('leaves an openable row linked and untagged', () => {
    const row = buildProfileGameRow(game());
    expect(row.querySelector('.profile-game-row-open')?.getAttribute('href')).toBe('/game/room_1');
    expect(row.querySelector('.profile-game-row')?.hasAttribute('aria-disabled')).toBe(false);
    expect(row.querySelector('.profile-game-unavailable')).toBeNull();
  });

  // Registry-driven conformance: every variant tenant that owns a postgame
  // surface must route its profile rows there, never to the dark-chess
  // /game/:id (whose chess-family replay reducer 403s on a non-chess event
  // log). This is the lock that a hand-maintained switch lacked, so a newly
  // launched variant can't silently regress to "vs White" / a 403 postgame.
  // A tenant whose finished room is its page (Xiangqi Mahjong) links the room
  // even with a review page, which its room opens.
  const tenantsWithPostgame = webVariantTenants().filter(
    (tenant) => tenant.gameRouteBase && !tenant.finishedGameOpensRoom,
  );
  it('links a xiangqi mahjong row to its room, not its review page', () => {
    const row = buildProfileGameRow(game({ roomId: 'xmj_done', variant: 'xiangqi-mahjong' }));
    expect(row.querySelector('.profile-game-row-open')?.getAttribute('href')).toBe(
      '/room/xmj_done',
    );
  });
  it.each(tenantsWithPostgame.map((tenant) => [tenant.gameSpecId, tenant] as const))(
    'routes %s profile rows to its own postgame surface',
    (_specId, tenant) => {
      const roomId = `${tenant.roomIdPrefix}conformance`;
      const row = buildProfileGameRow(game({ roomId, variant: tenant.gameSpecId }));
      expect(row.querySelector('a')?.getAttribute('href')).toBe(
        `${tenant.gameRouteBase}/${roomId}`,
      );
    },
  );
});
