import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as analytics from './analytics.js';
import { buildSeekLauncher, buildStartForm, renderSharedOpenSeeks } from './correspondence.js';
import { setRatedModeEnabled } from './rated-flag.js';
import { setResolvedAdmin } from './signed-in-state.js';

// The /correspondence Start a game form's Casual/Rated control. Rated correspondence is
// held behind the server's MISTBOARD_CORRESPONDENCE_RATED_ENABLED (off by default), so
// the control is absent until /api/server-status says otherwise.
// The form is laid out as the Play a game panel: one labelled row per choice.
function setupRow(form: HTMLElement, id: string, label: string): HTMLElement | undefined {
  const row = form.querySelector<HTMLElement>(`.landing-setup-row[data-setup-section="${id}"]`);
  return row?.querySelector('.landing-setup-row-label')?.firstChild?.textContent === label
    ? row
    : undefined;
}

function gameTypeField(form: HTMLElement): HTMLElement | undefined {
  return setupRow(form, 'gameType', 'Rating');
}

function postedBody(form: HTMLElement, fetchMock: ReturnType<typeof vi.fn>) {
  form.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }));
  const init = fetchMock.mock.calls[0]?.[1] as RequestInit | undefined;
  return JSON.parse(String(init?.body)) as { rated?: boolean };
}

// The page's posts and accepts report surface `correspondence`; the homepage
// play panel's Correspondence tab passes `home` (2026-12-02).
describe('correspondence analytics surface', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', { configurable: true, value: memoryStorage() });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  };

  it.each([
    [undefined, 'correspondence'],
    ['home', 'home'],
  ] as const)('a post with surface %s reports %s', async (surface, expected) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ seek: { id: 'mine' } }, { status: 201 })),
    );
    const posted = vi.spyOn(analytics, 'trackCorrespondenceSeekPosted');
    const onPosted = vi.fn();
    const launcher = buildSeekLauncher(surface ? { onPosted, surface } : { onPosted });
    document.body.append(launcher.tile);
    launcher.dialog.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    expect(posted).toHaveBeenCalledWith(expect.objectContaining({ surface: expected }));
    expect(onPosted).toHaveBeenCalledWith(launcher);
  });

  it.each([
    [undefined, 'correspondence'],
    ['home', 'home'],
  ] as const)('an accept with surface %s reports %s', async (surface, expected) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ url: '#room' })),
    );
    const accepted = vi.spyOn(analytics, 'trackCorrespondenceSeekAccepted');
    const host = document.createElement('div');
    document.body.append(host);
    renderSharedOpenSeeks(
      host,
      {
        status: 'ok',
        seeks: [
          { id: 's1', gameSpecId: 'xiangqi', daysPerMove: 3, rated: false, isMine: false },
        ] as never,
      },
      surface ? { signedIn: true, surface } : { signedIn: true },
    );
    host.querySelector<HTMLButtonElement>('button.is-accept')!.click();
    await flush();
    expect(accepted).toHaveBeenCalledWith(expect.objectContaining({ surface: expected }));
  });
});

describe('correspondence Start a game: Casual/Rated', () => {
  // The last pick is remembered in browser storage, so every test starts from a
  // player who never chose.
  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', { configurable: true, value: memoryStorage() });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setRatedModeEnabled(false);
  });

  it('is absent while rated correspondence is held, and the seek posts casual', () => {
    setRatedModeEnabled(true); // live rated on, correspondence rated held
    const panel = buildStartForm(() => {});
    expect(gameTypeField(panel)?.hidden).toBe(true);
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);
    expect('rated' in postedBody(panel, fetchMock)).toBe(false);
  });

  it('appears when the server enables it, and Rated posts rated', () => {
    const panel = buildStartForm(() => {});
    expect(gameTypeField(panel)?.hidden).toBe(true);
    setRatedModeEnabled(true, true);
    const field = gameTypeField(panel);
    expect(field?.hidden).toBe(false);
    [...(field?.querySelectorAll('button') ?? [])].find((b) => b.textContent === 'Rated')?.click();
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);
    expect(postedBody(panel, fetchMock).rated).toBe(true);
  });

  // Decided 2026-11-12: rated is a choice the player makes, so with rated
  // correspondence on, a form nobody touched still posts casual.
  it('posts casual unless the player picks Rated, with rated correspondence on', () => {
    setRatedModeEnabled(true, true);
    for (const gameSpecId of ['jieqi', 'xiangqi']) {
      const panel = buildStartForm(() => {}, { gameSpecId });
      expect(gameTypeField(panel)?.hidden).toBe(false);
      const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
      vi.stubGlobal('fetch', fetchMock);
      expect(postedBody(panel, fetchMock).rated).not.toBe(true);
    }
  });

  // Decided 2026-11-12: once the player picks, the form opens on their last pick.
  it('opens on the last pick, and a forced Casual on an unratable variant is not saved', () => {
    setRatedModeEnabled(true, true);
    const pick = (panel: HTMLElement, label: string) =>
      [...(gameTypeField(panel)?.querySelectorAll('button') ?? [])]
        .find((b) => b.textContent === label)
        ?.click();
    const opensOn = (panel: HTMLElement) =>
      gameTypeField(panel)?.querySelector('button.selected')?.textContent;

    pick(
      buildStartForm(() => {}, { gameSpecId: 'jieqi' }),
      'Rated',
    );
    const again = buildStartForm(() => {}, { gameSpecId: 'jieqi' });
    expect(opensOn(again)).toBe('Rated');
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);
    expect(postedBody(again, fetchMock).rated).toBe(true);

    // Gomoku rates by correspondence since 2026-12-01, so it opens on the pick too.
    expect(opensOn(buildStartForm(() => {}, { gameSpecId: 'gomoku' }))).toBe('Rated');
    // FFQ banqi has no rating pool: it opens on Casual, and that does not overwrite the pick.
    vi.stubEnv('VITE_FFQ_BANQI_ENABLED', 'true');
    expect(opensOn(buildStartForm(() => {}, { gameSpecId: 'ffq-banqi' }))).toBe('Casual');
    vi.unstubAllEnvs();
    expect(opensOn(buildStartForm(() => {}, { gameSpecId: 'xiangqi' }))).toBe('Rated');

    pick(
      buildStartForm(() => {}, { gameSpecId: 'xiangqi' }),
      'Casual',
    );
    expect(opensOn(buildStartForm(() => {}, { gameSpecId: 'jieqi' }))).toBe('Casual');
  });

  it('offers Gomoku with Black/White sides, Casual by default and Rated on request (2026-12-01)', () => {
    setRatedModeEnabled(true, true);
    const panel = buildStartForm(() => {}, { gameSpecId: 'gomoku' });
    const picker = panel.querySelector<HTMLSelectElement>('select');
    expect([...picker!.options].some((option) => option.value === 'gomoku')).toBe(true);
    expect(picker?.value).toBe('gomoku');
    const ratedButton = [...gameTypeField(panel)!.querySelectorAll('button')].find(
      (button) => button.textContent === 'Rated',
    );
    expect(ratedButton?.disabled).toBe(false);
    expect(gameTypeField(panel)?.querySelector('button.selected')?.textContent).toBe('Casual');
    expect([...panel.querySelectorAll('button')].map((button) => button.textContent)).toEqual(
      expect.arrayContaining(['Black', 'White']),
    );
    const casualFetch = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', casualFetch);
    const casual = postedBody(panel, casualFetch);
    expect(casual).toMatchObject({ gameSpecId: 'gomoku' });
    expect(casual.rated).not.toBe(true);
    ratedButton?.click();
    const ratedFetch = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', ratedFetch);
    expect(postedBody(panel, ratedFetch)).toMatchObject({ gameSpecId: 'gomoku', rated: true });
  });
});

describe('correspondence Start a game: prefill', () => {
  it('opens set to the terms a link carries', () => {
    const panel = buildStartForm(() => {}, {
      gameSpecId: 'xiangqi',
      daysPerMove: 7,
      preferredColor: 'second',
    });
    expect(panel.id).toBe('start');
    expect(panel.querySelector<HTMLSelectElement>('select')?.value).toBe('xiangqi');
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);
    const body = postedBody(panel, fetchMock) as Record<string, unknown>;
    expect(body).toMatchObject({ gameSpecId: 'xiangqi', daysPerMove: 7, preferredColor: 'second' });
    vi.unstubAllGlobals();
  });
});

describe('correspondence Start a game: the Play a game layout', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('picks the variant from its tile and keeps the select and the sides in step', () => {
    const panel = buildStartForm(() => {}, { gameSpecId: 'xiangqi' });
    const select = panel.querySelector<HTMLSelectElement>('select');
    const tile = (id: string) =>
      panel.querySelector<HTMLButtonElement>(`.landing-variant-card[data-game-spec="${id}"]`);
    expect(tile('xiangqi')?.classList.contains('selected')).toBe(true);
    tile('gomoku')?.click();
    expect(select?.value).toBe('gomoku');
    expect(tile('gomoku')?.getAttribute('aria-checked')).toBe('true');
    expect(tile('xiangqi')?.classList.contains('selected')).toBe(false);
    const sides = [...(setupRow(panel, 'side', 'You play')?.querySelectorAll('button') ?? [])];
    expect(sides.map((button) => button.textContent)).toEqual(['Black', 'Random', 'White']);
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);
    expect(postedBody(panel, fetchMock)).toMatchObject({ gameSpecId: 'gomoku' });
  });

  it('labels the day options with a days per move hint and posts the picked days', () => {
    const panel = buildStartForm(() => {});
    const row = setupRow(panel, 'time', 'Time control');
    expect(row?.querySelector('.landing-setup-row-hint')?.textContent).toBe('days per move');
    [...(row?.querySelectorAll('button') ?? [])].find((b) => b.textContent === '7')?.click();
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);
    expect(postedBody(panel, fetchMock)).toMatchObject({ daysPerMove: 7 });
  });
});

describe('correspondence Start a game: opponent', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('offers Anyone and A link only; a player is challenged from their profile', () => {
    const panel = buildStartForm(() => {});
    const field = setupRow(panel, 'opponent', 'Opponent');
    const labels = [...(field?.querySelectorAll('button') ?? [])].map((b) => b.textContent);
    expect(labels).toEqual(['Anyone', 'A link']);
    expect(panel.textContent).not.toContain('A player');
    expect(panel.querySelector('input[type="text"]')).toBeNull();
  });

  it('posts a link seek as private with no target', () => {
    const panel = buildStartForm(() => {});
    [...panel.querySelectorAll('button')].find((b) => b.textContent === 'A link')?.click();
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);
    const body = postedBody(panel, fetchMock) as Record<string, unknown>;
    expect(body.visibility).toBe('private');
    expect('targetHandle' in body).toBe(false);
  });
});

describe('correspondence Start a game: restricted banqi', () => {
  afterEach(() => {
    setResolvedAdmin(undefined);
    setRatedModeEnabled(false);
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('uses each tenant room gate for picker visibility; FFQ posts only casual, Three Kingdoms only when picked', () => {
    const offered = () =>
      [...buildStartForm(() => {}).querySelector('select')!.options].map((option) => option.value);
    vi.stubEnv('VITE_FFQ_BANQI_ENABLED', 'false');
    vi.stubEnv('VITE_THREE_KINGDOMS_BANQI_ENABLED', 'true');
    setResolvedAdmin(false);
    expect(offered()).not.toContain('ffq-banqi');
    // Three Kingdoms launched (casual): offered to everyone.
    expect(offered()).toContain('three-kingdoms-banqi');
    setResolvedAdmin(true);
    expect(offered()).not.toContain('ffq-banqi');
    vi.stubEnv('VITE_FFQ_BANQI_ENABLED', 'true');
    expect(offered()).toContain('ffq-banqi');
    setResolvedAdmin(false);
    expect(offered()).toContain('ffq-banqi');
    setRatedModeEnabled(true, true);
    for (const gameSpecId of ['ffq-banqi', 'three-kingdoms-banqi']) {
      const panel = buildStartForm(() => {}, { gameSpecId, rated: true });
      expect(panel.querySelector('select')?.value).toBe(gameSpecId);
      const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
      vi.stubGlobal('fetch', fetchMock);
      const body = postedBody(panel, fetchMock);
      expect(body).toMatchObject({ gameSpecId });
      // A link that asks for rated gets it on Three Kingdoms (2026-12-01); FFQ has no pool.
      if (gameSpecId === 'ffq-banqi') expect(body.rated).not.toBe(true);
      else expect(body.rated).toBe(true);
    }
    const tk = buildStartForm(() => {}, { gameSpecId: 'three-kingdoms-banqi' });
    const tkRated = [...gameTypeField(tk)!.querySelectorAll('button')].find(
      (button) => button.textContent === 'Rated',
    );
    expect(tkRated?.disabled).toBe(false);
    tkRated?.click();
    const tkFetch = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', tkFetch);
    expect(postedBody(tk, tkFetch)).toMatchObject({
      gameSpecId: 'three-kingdoms-banqi',
      rated: true,
    });
  });
});

describe('correspondence Start a game: Chinese checkers (#1232)', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', { configurable: true, value: memoryStorage() });
  });
  afterEach(() => {
    setRatedModeEnabled(false);
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('is offered as a launched game, opens on Casual, and posts rated only when Rated is picked', () => {
    const offered = () =>
      [...buildStartForm(() => {}).querySelector('select')!.options].map((option) => option.value);
    // Launched: correspondence-eligible like every public spec, so the picker
    // offers it from the shared list; the server flag still refuses the seek.
    vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'false');
    expect(offered()).toContain('chinese-checkers');
    vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'true');
    expect(offered()).toContain('chinese-checkers');
    setRatedModeEnabled(true, true);
    const panel = buildStartForm(() => {}, { gameSpecId: 'chinese-checkers' });
    expect(panel.querySelector('select')?.value).toBe('chinese-checkers');
    // Casual until the player picks (the shared sticky rule, unchanged).
    expect(gameTypeField(panel)?.querySelector('button.selected')?.textContent).toBe('Casual');
    const sides = [...(setupRow(panel, 'side', 'You play')?.querySelectorAll('button') ?? [])];
    expect(sides.map((button) => button.textContent)).toEqual(['Red', 'Random', 'Blue']);
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);
    const casual = postedBody(panel, fetchMock);
    expect(casual).toMatchObject({ gameSpecId: 'chinese-checkers' });
    expect(casual.rated).not.toBe(true);

    const ratedPanel = buildStartForm(() => {}, { gameSpecId: 'chinese-checkers' });
    const ratedButton = [...gameTypeField(ratedPanel)!.querySelectorAll('button')].find(
      (button) => button.textContent === 'Rated',
    );
    expect(ratedButton?.disabled).toBe(false);
    ratedButton?.click();
    const ratedFetch = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', ratedFetch);
    expect(postedBody(ratedPanel, ratedFetch)).toMatchObject({
      gameSpecId: 'chinese-checkers',
      rated: true,
    });
  });
});

describe('correspondence Start a game: Go 9x9 (#1231)', () => {
  afterEach(() => {
    setResolvedAdmin(undefined);
    setRatedModeEnabled(false);
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('offers Go only to an admin while its flag is off, and posts it rated when asked', () => {
    const offered = () =>
      [...buildStartForm(() => {}).querySelector('select')!.options].map((option) => option.value);
    vi.stubEnv('VITE_GO_ENABLED', 'false');
    setResolvedAdmin(false);
    expect(offered()).not.toContain('go');
    // A go deep link from a non-admin falls back to the default variant.
    expect(buildStartForm(() => {}, { gameSpecId: 'go' }).querySelector('select')?.value).not.toBe(
      'go',
    );
    setResolvedAdmin(true);
    expect(offered()).toContain('go');
    setRatedModeEnabled(true, true);
    const panel = buildStartForm(() => {}, { gameSpecId: 'go', rated: true });
    expect(panel.querySelector('select')?.value).toBe('go');
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);
    const body = postedBody(panel, fetchMock);
    expect(body).toMatchObject({ gameSpecId: 'go', rated: true });
  });
});

// The test DOM has no browser storage; give each test an empty one.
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
