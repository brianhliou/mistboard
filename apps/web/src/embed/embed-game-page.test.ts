import { afterEach, describe, expect, it, vi } from 'vitest';
import { embedRailWidthPx, naturalBoxHeight } from './embed-card.js';
import {
  embedGameHeader,
  embedResultLabel,
  fitBoardWidth,
  mountEmbedGame,
  seatDiscInk,
} from './embed-game-page.js';
import { embedGameRouteFromPath, embedPlyFromSearch, embedRouteFromPath } from './embed-route.js';

// The chess replay is the heavy path; the pov test only needs to see what it
// was asked for, so it is replaced with a recorder that returns a bare handle.
const replayMounts: Array<Record<string, unknown>> = [];
vi.mock('../replay.js', () => ({
  mountReplay: async (_root: HTMLElement, _id: string, options: Record<string, unknown>) => {
    replayMounts.push(options);
    return { destroy() {}, moveEntries: () => [], plyCount: () => 0, jumpToPly() {} };
  },
}));

// The fog xiangqi board runs the real shared compact renderer, on a fixture
// adapter in place of the network one, and records which pane it draws (#1368).
// Every other tenant passes straight through.
const fogDrawn: Array<{ key: string; orientation: string }> = [];
const fogMountPovs: unknown[] = [];
vi.mock('../watch-tenant-replay.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../watch-tenant-replay.js')>();
  type View = { ply: number };
  type Postgame = import('../watch-tenant-replay.js').WatchPostgameMeta & { history: View[] };
  const postgame: Postgame = {
    game: {
      mode: 'pvp',
      result: 'red-wins',
      termination: 'resignation',
      plyCount: 1,
      rated: false,
      initialMs: null,
      incrementMs: null,
    },
    state: {},
    history: [{ ply: 0 }, { ply: 1 }],
  };
  const fogAdapter: import('../watch-tenant-replay.js').TenantWatchAdapter<
    Postgame,
    View,
    'red' | 'truth' | 'black'
  > = {
    variant: 'dark-xiangqi',
    installStyles: () => {},
    loadPostgame: async () => ({ ok: true, postgame }),
    maxPly: (game) => game.game.plyCount,
    viewEntries: () => [
      { key: 'red', label: 'Red' },
      { key: 'truth', label: 'Truth' },
      { key: 'black', label: 'Black' },
    ],
    viewAtPly: (game, _key, ply) => game.history[ply] ?? null,
    paneKind: (key) => (key === 'red' ? 'white' : key),
    renderBoard: (view, orientation, key) => {
      fogDrawn.push({ key, orientation });
      return `<svg data-ply="${view.ply}"></svg>`;
    },
    fillCaptures: () => {},
  };
  return {
    ...actual,
    mountTenantWatchReplay: ((root, roomId, options, adapter) => {
      if (adapter.variant !== 'dark-xiangqi') {
        return actual.mountTenantWatchReplay(root, roomId, options, adapter);
      }
      fogMountPovs.push(options.pov);
      return actual.mountTenantWatchReplay(root, roomId, options, fogAdapter);
    }) as typeof actual.mountTenantWatchReplay,
  };
});

function stubFetch(status: number, body: unknown) {
  vi.stubGlobal('fetch', async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('embedGameRouteFromPath', () => {
  it('matches a game path by room id and nothing else', () => {
    expect(embedGameRouteFromPath('/embed/game/abc-123_X')).toEqual({ roomId: 'abc-123_X' });
    expect(embedGameRouteFromPath('/embed/game/abc/')).not.toBeNull();
    for (const bad of ['/embed/game', '/embed/game/a/b', '/game/abc', '/embed/study/a/b']) {
      expect(embedGameRouteFromPath(bad), bad).toBeNull();
    }
  });

  it('refuses ids that are not id-shaped', () => {
    // Frameable by anyone, so the input is hostile by default.
    expect(embedGameRouteFromPath('/embed/game/../../account')).toBeNull();
    expect(embedGameRouteFromPath('/embed/game/a b')).toBeNull();
    expect(embedGameRouteFromPath(`/embed/game/${'a'.repeat(65)}`)).toBeNull();
  });
});

describe('embedRouteFromPath', () => {
  it('discriminates the embed kinds', () => {
    expect(embedRouteFromPath('/embed/study/s/c')).toEqual({
      kind: 'study',
      route: { studyId: 's', chapterId: 'c' },
    });
    expect(embedRouteFromPath('/embed/game/r')).toEqual({ kind: 'game', route: { roomId: 'r' } });
    expect(embedRouteFromPath('/embed')).toBeNull();
    expect(embedRouteFromPath('/')).toBeNull();
  });
});

describe('embedPlyFromSearch', () => {
  it('reads a non-negative integer and nothing else', () => {
    expect(embedPlyFromSearch('?ply=12')).toBe(12);
    expect(embedPlyFromSearch('?ply=0')).toBe(0);
    expect(embedPlyFromSearch('')).toBeNull();
    expect(embedPlyFromSearch('?ply=-1')).toBeNull();
    expect(embedPlyFromSearch('?ply=abc')).toBeNull();
    expect(embedPlyFromSearch('?ply=1e3')).toBeNull();
  });
});

describe('fitBoardWidth', () => {
  it('is bounded by the room beside the move sheet in the wide layout', () => {
    // 760 wide: the sheet takes 226 and the card border 2, leaving 532; the
    // height allows more.
    expect(fitBoardWidth({ width: 760, height: 900 }, 0.9, false)).toBe(532);
  });

  it('is bounded by the height when the frame is short', () => {
    // 700 tall minus two seat bars (70), the control row (35) and the card
    // border (2) = 593, times a 9:10 board = 533. The board is flush with its
    // column (no mat since 2026-12-02), so the column is 533 too.
    expect(fitBoardWidth({ width: 1200, height: 700 }, 0.9, false)).toBe(533);
  });

  it('keeps room for the move list when stacked', () => {
    // 500 tall: bars, controls and border leave 393; the stacked layout also
    // holds 112 back for the sheet under the board, so a square board gets 281.
    expect(fitBoardWidth({ width: 400, height: 500 }, 1, true)).toBe(281);
    // A tall frame is bounded by the width instead (398 = 400 minus the border).
    expect(fitBoardWidth({ width: 400, height: 700 }, 1, true)).toBe(398);
  });

  it('has naturalBoxHeight as its inverse: at that height the width binds, exactly', () => {
    // The height an embed reports to its host must be one at which the board
    // takes the whole width (no empty space under the card) and no taller.
    for (const [width, aspect, rail] of [
      [702, 0.9017, 226],
      [702, 1.818, 226],
      [702, 0.7, 276],
      [560, 1, 226],
    ] as const) {
      const full = width - 2 - rail;
      const height = naturalBoxHeight(width, aspect, false, rail);
      expect(fitBoardWidth({ width, height }, aspect, false, rail)).toBe(full);
      expect(fitBoardWidth({ width, height: height - 2 }, aspect, false, rail)).toBeLessThan(full);
    }
  });

  it('never collapses to nothing', () => {
    expect(fitBoardWidth({ width: 100, height: 100 }, 1, false)).toBe(120);
  });

  it('gives Duck Xiangqi the wider sheet its notation needs', () => {
    // A duck turn is a move and a placement in one cell (`h10-f10@e10`). At the
    // 226 floor cut for a coordinate move, most of a duck game ellipsised. The
    // board yields the difference: 760 wide leaves 482 rather than 532.
    expect(embedRailWidthPx('duck-xiangqi')).toBe(276);
    expect(embedRailWidthPx('xiangqi')).toBe(226);
    expect(embedRailWidthPx(null)).toBe(226);
    expect(fitBoardWidth({ width: 760, height: 900 }, 0.9, false, 276)).toBe(482);
    // Stacked, the sheet is under the board and the floor does not apply.
    expect(fitBoardWidth({ width: 400, height: 700 }, 1, true, 276)).toBe(398);
  });

  it('gives banqi a narrower sheet, so its wide board takes the room', () => {
    // Banqi's longest move is `c3-b3`; the 46px the sheet gives up go to the board.
    expect(embedRailWidthPx('banqi')).toBe(180);
    expect(fitBoardWidth({ width: 760, height: 900 }, 2, false, 180)).toBe(
      fitBoardWidth({ width: 760, height: 900 }, 2, false) + 46,
    );
  });
});

describe('mountEmbedGame', () => {
  it('says an unfinished or missing game is unavailable rather than looking broken', async () => {
    stubFetch(404, { error: 'not_found' });
    const root = document.createElement('div');
    await mountEmbedGame(root, { roomId: 'nope' });
    expect(root.textContent).toContain('not available');
    expect(document.documentElement.dataset.embed).toBe('game');
  });

  it('treats a private game as unavailable even when the summary answers', async () => {
    stubFetch(200, { game: { roomId: 'r', variant: 'xiangqi', visibility: 'private' } });
    const root = document.createElement('div');
    await mountEmbedGame(root, { roomId: 'r' });
    expect(root.textContent).toContain('not available');
  });

  it('says a variant with no embeddable board cannot be embedded, never mounting chess', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      urls.push(url);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          game: { roomId: 'xmj_abc', variant: 'xiangqi-mahjong', result: 'white-wins' },
        }),
      };
    });
    replayMounts.length = 0;
    const root = document.createElement('div');
    await mountEmbedGame(root, { roomId: 'xmj_abc' });
    expect(root.textContent).toContain('cannot be embedded');
    expect(replayMounts).toHaveLength(0);
    expect(urls).toEqual(['/api/games/xmj_abc']);
  });

  it('does not throw when the network fails', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new Error('offline');
    });
    const root = document.createElement('div');
    await mountEmbedGame(root, { roomId: 'r' });
    expect(root.textContent).toContain('could not be loaded');
  });
});

describe('mountEmbedGame pov on the chess stack', () => {
  const summary = { game: { roomId: 'fog', variant: 'dark-chess', result: 'black-wins' } };

  it("renders the named side's own pane and keeps it fogged at the end", async () => {
    stubFetch(200, summary);
    replayMounts.length = 0;
    const root = document.createElement('div');
    await mountEmbedGame(root, { roomId: 'fog' }, { pov: 'black' });
    const options = replayMounts[0];
    expect(options).toBeDefined();
    expect(options?.orientation).toBe('black');
    expect(options?.revealOnFinish).toBe(false);
    const panes = options?.panes as { resolver: () => string } | undefined;
    expect(panes?.resolver()).toBe('black');
  });

  it('shows the revealed truth board when no side is named, and for truth', async () => {
    for (const pov of [undefined, 'truth'] as const) {
      stubFetch(200, summary);
      replayMounts.length = 0;
      const root = document.createElement('div');
      await mountEmbedGame(root, { roomId: 'fog' }, pov ? { pov } : {});
      const options = replayMounts[0];
      expect(options?.revealOnFinish, String(pov)).toBe(true);
      expect(options?.panes, String(pov)).toBeUndefined();
      expect(options?.orientation, String(pov)).toBe('white');
    }
  });
});

describe('the fog view picker on a game embed', () => {
  it("remounts the board in the picked side's own pane, and truth revealed", async () => {
    // The pane is fixed when the board mounts, so a new view is a new mount.
    stubFetch(200, { game: { roomId: 'fog', variant: 'dark-chess', result: 'white-wins' } });
    replayMounts.length = 0;
    const root = document.createElement('div');
    await mountEmbedGame(root, { roomId: 'fog' });
    const buttons = [...root.querySelectorAll<HTMLButtonElement>('.embed-pov__button')];
    expect(buttons.map((b) => b.textContent)).toEqual(['White', 'Truth', 'Black']);
    expect(root.querySelector('.embed-pov__button.active')?.getAttribute('data-pov')).toBe('truth');
    buttons[2]!.click();
    await vi.waitFor(() => expect(replayMounts).toHaveLength(2));
    expect(replayMounts[1]?.revealOnFinish).toBe(false);
    const panes = replayMounts[1]?.panes as { resolver: () => string } | undefined;
    expect(panes?.resolver()).toBe('black');
    buttons[1]!.click();
    await vi.waitFor(() => expect(replayMounts).toHaveLength(3));
    expect(replayMounts[2]?.revealOnFinish).toBe(true);
    expect(replayMounts[2]?.panes).toBeUndefined();
  });

  // #1368: the picker said "True position" while the board, given no view,
  // drew a seat's fogged pane. Several rooms, since that pick is per room.
  it.each(['r1', 'r2', 'r3', 'r4'])(
    'opens a finished fog xiangqi game on the true position the picker shows (%s)',
    async (roomId) => {
      stubFetch(200, { game: { roomId, variant: 'dark-xiangqi', result: 'red-wins' } });
      fogDrawn.length = 0;
      fogMountPovs.length = 0;
      const root = document.createElement('div');
      await mountEmbedGame(root, { roomId });
      await vi.waitFor(() => expect(fogDrawn.length).toBeGreaterThan(0));
      expect(root.querySelector('.embed-pov__button.active')?.getAttribute('data-pov')).toBe(
        'truth',
      );
      expect(fogMountPovs).toEqual(['truth']);
      expect(fogDrawn.at(-1)).toEqual({ key: 'truth', orientation: 'red' });
    },
  );

  it('still opens a fog xiangqi embed on a named side', async () => {
    stubFetch(200, { game: { roomId: 'r1', variant: 'dark-xiangqi', result: 'red-wins' } });
    fogDrawn.length = 0;
    const root = document.createElement('div');
    await mountEmbedGame(root, { roomId: 'r1' }, { pov: 'black' });
    await vi.waitFor(() => expect(fogDrawn.length).toBeGreaterThan(0));
    expect(root.querySelector('.embed-pov__button.active')?.getAttribute('data-pov')).toBe('black');
    expect(fogDrawn.at(-1)).toEqual({ key: 'black', orientation: 'black' });
  });

  it('gives an open game no picker', async () => {
    stubFetch(200, { game: { roomId: 'open', variant: 'chess', result: 'white-wins' } });
    const root = document.createElement('div');
    await mountEmbedGame(root, { roomId: 'open' });
    expect(root.querySelector('.embed-pov')).toBeNull();
  });
});

describe('the card chrome the game embed shares with the study embed', () => {
  const game = (extra: Record<string, unknown>) =>
    ({ roomId: 'r', variant: 'xiangqi', result: 'red-wins', mode: 'pve', ...extra }) as never;

  it('names the variant and the clock above the card, or the variant alone', () => {
    expect(embedGameHeader(game({ initialMs: 600_000, incrementMs: 5_000 }))).toBe(
      'Xiangqi · 10 + 5',
    );
    expect(embedGameHeader(game({}))).toBe('Xiangqi');
  });

  it('paints each seat disc in the ink on the board, not the seat id', () => {
    // Xiangqi seats are their inks.
    expect(seatDiscInk(game({}), 'first')).toBe('red');
    expect(seatDiscInk(game({}), 'second')).toBe('black');
    // A flip variant's seats are move-order slots; the ink binds on the first
    // flip, so the same seat paints either colour.
    const flip = (firstColor: 'red' | 'black') =>
      game({ variant: 'jungle-flip', firstColor, participants: [] });
    expect(seatDiscInk(flip('black'), 'first')).toBe('black');
    expect(seatDiscInk(flip('black'), 'second')).toBe('red');
    expect(seatDiscInk(flip('red'), 'first')).toBe('red');
  });
});

describe('the result line says how the game ended', () => {
  const game = (extra: Record<string, unknown>) =>
    ({ variant: 'xiangqi', result: 'red-wins', ...extra }) as never;

  it('adds the end reason after the winner, from the labels /watch uses', () => {
    expect(embedResultLabel(game({ termination: 'timeout' }))).toBe('Red wins by timeout');
    expect(embedResultLabel(game({ termination: 'resignation' }))).toBe('Red wins by resignation');
    expect(
      embedResultLabel(game({ variant: 'chess', result: 'white-wins', termination: 'checkmate' })),
    ).toBe('White wins by checkmate');
  });

  it('keeps the bare result when the record has no reason, or the reason is the draw itself', () => {
    expect(embedResultLabel(game({}))).toBe('Red wins');
    expect(embedResultLabel(game({ result: 'draw', termination: 'draw' }))).toBe('Draw');
  });

  it('reads in Chinese for a zh reader', async () => {
    const { ensureLocaleCatalog } = await import('../i18n/catalog.js');
    for (const [locale, path] of [
      ['zh-Hans', '/zh-hans/embed/game/r'],
      ['zh-Hant', '/zh-hant/embed/game/r'],
    ] as const) {
      await ensureLocaleCatalog(locale);
      window.history.pushState(null, '', path);
      try {
        const line = embedResultLabel(game({ termination: 'timeout' }));
        expect(line, locale).toMatch(/^[^A-Za-z]+（[^A-Za-z]+）$/);
      } finally {
        window.history.pushState(null, '', '/');
      }
    }
  });
});
