import { GO_SPEC_ID } from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enabledLandingVariantGameSpecs, openLandingSetupDialog } from './landing-play.js';
import { setResolvedAdmin } from './signed-in-state.js';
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
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const selectedSpec = (): string | null | undefined =>
  document
    .querySelector('.landing-setup-dialog [data-game-spec][aria-checked="true"]')
    ?.getAttribute('data-game-spec');
const goCard = (): Element | null =>
  document.querySelector(`.landing-setup-dialog [data-game-spec="${GO_SPEC_ID}"]`);

describe('Go 9x9 setup: bot only', () => {
  it('lists Go under Computer and nowhere else', () => {
    expect(enabledLandingVariantGameSpecs('pve', 'en').map((e) => e.gameSpecId)).toContain(
      GO_SPEC_ID,
    );
    for (const mode of ['lobby', 'pvp'] as const) {
      expect(enabledLandingVariantGameSpecs(mode, 'en').map((e) => e.gameSpecId)).not.toContain(
        GO_SPEC_ID,
      );
    }
  });

  it.each(['lobby', 'pvp'] as const)('switching from Computer to %s drops Go', (mode) => {
    openLandingSetupDialog({
      mode: 'pve',
      initialGameSpecId: GO_SPEC_ID,
      engines: [],
      modeSwitcher: true,
    });
    expect(selectedSpec()).toBe(GO_SPEC_ID);
    document
      .querySelector<HTMLButtonElement>(`.landing-setup-mode-switcher [data-play-mode="${mode}"]`)!
      .click();
    expect(document.querySelectorAll('.landing-setup-dialog')).toHaveLength(1);
    expect(goCard()).toBeNull();
    expect(selectedSpec()).not.toBe(GO_SPEC_ID);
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
