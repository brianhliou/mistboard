import { GO_SPEC_ID } from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enabledLandingVariantGameSpecs, openLandingSetupDialog } from './landing-play.js';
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

// Go is offered against the bot and between two people by invite link (#1231).
// It has no lobby, so it is never in Find opponent, and naming a player (a
// live friend challenge, which needs a lobby) is hidden while Go is picked.
describe('Go 9x9 setup: computer and invite link', () => {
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
