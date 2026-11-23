import { CHINESE_CHECKERS_SPEC_ID } from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  enabledLandingVariantGameSpecs,
  landingPlayDeepLinkAccepts,
  maybeOpenPlayDeepLink,
} from './landing-play.js';

// Chinese checkers (#1232) is unlaunched: no picker lists it, and its one door
// is the ?play=computer deep link, open only while the flag is on. It has no
// game between people, so Online and Friend never offer it.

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
});
afterEach(() => {
  document.body.replaceChildren();
  window.history.replaceState(null, '', '/');
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const dialogs = () => document.querySelectorAll('.landing-setup-dialog');
const offersChineseCheckers = (): boolean =>
  /Chinese Checkers/.test(document.querySelector('.landing-setup-dialog')?.textContent ?? '');
function openLink(play: 'computer' | 'lobby' | 'friend'): void {
  window.history.replaceState(null, '', `/?play=${play}&gameSpecId=${CHINESE_CHECKERS_SPEC_ID}`);
  maybeOpenPlayDeepLink([]);
}

describe('Chinese checkers setup, flag on: Computer only', () => {
  beforeEach(() => vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'true'));

  it('accepts a Computer link and refuses Online and Friend ones', () => {
    expect(landingPlayDeepLinkAccepts(CHINESE_CHECKERS_SPEC_ID, 'pve')).toBe(true);
    expect(landingPlayDeepLinkAccepts(CHINESE_CHECKERS_SPEC_ID, 'lobby')).toBe(false);
    expect(landingPlayDeepLinkAccepts(CHINESE_CHECKERS_SPEC_ID, 'pvp')).toBe(false);
  });

  it('is listed in no picker, Computer included, while unlaunched', () => {
    for (const mode of ['pve', 'lobby', 'pvp'] as const) {
      expect(enabledLandingVariantGameSpecs(mode, 'en').map((e) => e.gameSpecId)).not.toContain(
        CHINESE_CHECKERS_SPEC_ID,
      );
    }
  });

  it('opens Computer setup on it from its deep link', () => {
    openLink('computer');
    expect(dialogs()).toHaveLength(1);
    expect(offersChineseCheckers()).toBe(true);
  });

  it.each(['lobby', 'pvp'] as const)('switching from Computer to %s drops it', (mode) => {
    openLink('computer');
    expect(offersChineseCheckers()).toBe(true);
    document
      .querySelector<HTMLButtonElement>(`.landing-setup-dialog [data-play-mode="${mode}"]`)!
      .click();
    expect(dialogs()).toHaveLength(1);
    expect(offersChineseCheckers()).toBe(false);
  });

  it.each(['lobby', 'friend'] as const)('a %s link does not open on it', (play) => {
    openLink(play);
    expect(dialogs()).toHaveLength(1);
    expect(offersChineseCheckers()).toBe(false);
  });
});

describe('Chinese checkers setup, flag off: absent', () => {
  beforeEach(() => vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'false'));

  it('no link and no picker names it', () => {
    for (const mode of ['pve', 'lobby', 'pvp'] as const) {
      expect(landingPlayDeepLinkAccepts(CHINESE_CHECKERS_SPEC_ID, mode)).toBe(false);
      expect(enabledLandingVariantGameSpecs(mode, 'en').map((e) => e.gameSpecId)).not.toContain(
        CHINESE_CHECKERS_SPEC_ID,
      );
    }
  });

  it.each(['computer', 'lobby', 'friend'] as const)('a %s link does not open on it', (play) => {
    openLink(play);
    expect(offersChineseCheckers()).toBe(false);
  });
});
