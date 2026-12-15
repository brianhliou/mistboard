import { GO_SPEC_ID } from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  enabledLandingVariantGameSpecs,
  landingPlayDeepLinkAccepts,
  landingVariantSupportsRated,
  maybeOpenPlayDeepLink,
  openLandingSetupDialog,
} from './landing-play.js';
import { setResolvedAdmin, setResolvedSignedIn } from './signed-in-state.js';
import { finishedGameHref } from './variant-tenant/registry.js';

beforeEach(() => {
  const values = new Map<string, string>();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
      clear: () => values.clear(),
    },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('{}', { status: 200 })),
  );
  vi.stubEnv('VITE_GO_ENABLED', 'false');
  setResolvedAdmin(true);
});
afterEach(() => {
  document.body.replaceChildren();
  setResolvedAdmin(undefined);
  setResolvedSignedIn(undefined);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const selectedSpec = (): string | null | undefined =>
  document
    .querySelector('.landing-setup-dialog [data-game-spec][aria-checked="true"]')
    ?.getAttribute('data-game-spec');
const signIn = (): void => setResolvedSignedIn(true);
const challengeSection = (): HTMLElement | null | undefined =>
  document
    .querySelector('.landing-setup-dialog [data-send-to="player"]')
    ?.closest<HTMLElement>('.landing-setup-section');
const goCard = (): Element | null =>
  document.querySelector(`.landing-setup-dialog [data-game-spec="${GO_SPEC_ID}"]`);

// With the build flag off (prod), an admin's playtest offers Go against the bot
// and between two people by invite link (#1231). Its lobby opens only with the
// flag, so it is never in Find opponent, and naming a player (a live friend
// challenge, which needs the lobby) is hidden while Go is picked.
describe('Go 9x9 setup, flag off, admin: computer and invite link', () => {
  it('lists Go under Computer and Play a friend, never Find opponent', () => {
    for (const mode of ['pve', 'pvp'] as const) {
      expect(enabledLandingVariantGameSpecs(mode, 'en').map((e) => e.gameSpecId)).toContain(
        GO_SPEC_ID,
      );
    }
    expect(enabledLandingVariantGameSpecs('lobby', 'en').map((e) => e.gameSpecId)).not.toContain(
      GO_SPEC_ID,
    );
  });

  it('switching from Computer to Find opponent drops Go', () => {
    openLandingSetupDialog({
      mode: 'pve',
      initialGameSpecId: GO_SPEC_ID,
      engines: [],
      modeSwitcher: true,
    });
    expect(selectedSpec()).toBe(GO_SPEC_ID);
    document
      .querySelector<HTMLButtonElement>('.landing-setup-mode-switcher [data-play-mode="lobby"]')!
      .click();
    expect(document.querySelectorAll('.landing-setup-dialog')).toHaveLength(1);
    expect(goCard()).toBeNull();
    expect(selectedSpec()).not.toBe(GO_SPEC_ID);
  });

  it('switching from Computer to Play a friend keeps Go', () => {
    openLandingSetupDialog({
      mode: 'pve',
      initialGameSpecId: GO_SPEC_ID,
      engines: [],
      modeSwitcher: true,
    });
    document
      .querySelector<HTMLButtonElement>('.landing-setup-mode-switcher [data-play-mode="pvp"]')!
      .click();
    expect(goCard()).not.toBeNull();
    expect(selectedSpec()).toBe(GO_SPEC_ID);
  });

  it('a friend game of Go offers the invite link, not a named player', () => {
    signIn();
    openLandingSetupDialog({ mode: 'pvp', initialGameSpecId: GO_SPEC_ID, engines: [] });
    expect(selectedSpec()).toBe(GO_SPEC_ID);
    expect(challengeSection()?.hidden).toBe(true);
    // Planted: the same signed-in dialog on another variant shows the picker.
    document.body.replaceChildren();
    openLandingSetupDialog({ mode: 'pvp', initialGameSpecId: 'xiangqi', engines: [] });
    expect(selectedSpec()).toBe('xiangqi');
    expect(challengeSection()?.hidden).toBe(false);
    // Picking Go in the open dialog hides it again.
    goCard()!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(selectedSpec()).toBe(GO_SPEC_ID);
    expect(challengeSection()?.hidden).toBe(true);
  });
});

// Without the flag and without an admin session, no door opens on Go.
describe('Go 9x9 setup, flag off, not an admin: absent', () => {
  beforeEach(() => setResolvedAdmin(false));

  it('no link and no picker names it', () => {
    for (const mode of ['pve', 'lobby', 'pvp'] as const) {
      expect(landingPlayDeepLinkAccepts(GO_SPEC_ID, mode)).toBe(false);
      expect(enabledLandingVariantGameSpecs(mode, 'en').map((e) => e.gameSpecId)).not.toContain(
        GO_SPEC_ID,
      );
    }
  });
});

async function flushPromises(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

// With the build flag on (a dev pair), Go has Find opponent like Chinese
// checkers: a lobby link opens Online setup and posts a casual seek, a seek
// may be rated, and a friend game may name a player.
describe('Go 9x9 setup, flag on: Computer, Find opponent and Play a friend', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_GO_ENABLED', 'true');
    setResolvedAdmin(false);
  });
  afterEach(() => window.history.replaceState(null, '', '/'));

  it('accepts every link and is listed in every picker', () => {
    for (const mode of ['pve', 'lobby', 'pvp'] as const) {
      expect(landingPlayDeepLinkAccepts(GO_SPEC_ID, mode)).toBe(true);
      expect(enabledLandingVariantGameSpecs(mode, 'en').map((e) => e.gameSpecId)).toContain(
        GO_SPEC_ID,
      );
    }
    expect(landingVariantSupportsRated(GO_SPEC_ID)).toBe(true);
  });

  it('a lobby link opens Find opponent on Go and posts a casual seek', async () => {
    const fetchSpy = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify({ status: 'waiting', ticket: 't', requests: [] }), {
          status: 200,
        }),
    );
    vi.stubGlobal('fetch', fetchSpy);
    window.history.replaceState(null, '', `/?play=lobby&gameSpecId=${GO_SPEC_ID}`);
    maybeOpenPlayDeepLink([]);
    expect(document.querySelectorAll('.landing-setup-dialog')).toHaveLength(1);
    expect(selectedSpec()).toBe(GO_SPEC_ID);
    document
      .querySelector<HTMLButtonElement>('.landing-setup-start')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushPromises();
    const post = fetchSpy.mock.calls.find(
      ([input, init]) => String(input) === '/api/lobby' && init?.method === 'POST',
    );
    expect(post).toBeDefined();
    const body = JSON.parse(String(post?.[1]?.body));
    expect(body.gameSpecId).toBe(GO_SPEC_ID);
    expect(body.rated).not.toBe(true);
  });

  it('a signed-in friend game of Go may name a player', () => {
    signIn();
    openLandingSetupDialog({ mode: 'pvp', initialGameSpecId: GO_SPEC_ID, engines: [] });
    expect(selectedSpec()).toBe(GO_SPEC_ID);
    expect(challengeSection()?.hidden).toBe(false);
  });
});

// The dialog links no variant's rules, so Go's admin-only page is not linked
// from it either; the room's variant link is the way there.
describe('Go 9x9 setup: no rules link', () => {
  it('links no rules page while Go is picked', () => {
    openLandingSetupDialog({ mode: 'pve', initialGameSpecId: GO_SPEC_ID, engines: [] });
    expect(selectedSpec()).toBe(GO_SPEC_ID);
    const dialog = document.querySelector('.landing-setup-dialog');
    expect(dialog).not.toBeNull();
    expect(dialog?.querySelector('a[href*="/rules/"]')).toBeNull();
  });
});

// A finished Go game links to its review page (admin only, like the room).
// Without a route of its own a finished game's link from the profile or the
// bell went to /game/go_..., the chess shell, which read as Page not found.
describe('Go 9x9: a finished game', () => {
  it('links to its review page', () => {
    expect(finishedGameHref('go_finished1', GO_SPEC_ID)).toBe('/go/game/go_finished1');
  });
});
