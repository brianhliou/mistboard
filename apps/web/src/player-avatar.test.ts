import { beforeEach, describe, expect, it } from 'vitest';
import { writeDisplayPreference } from './display-preferences.js';
import { ZODIAC_FLAIR_ART } from './flair.js';
import {
  buildFlairAvatar,
  buildPlayerAvatar,
  playerAvatarLetter,
  renderPlayerAvatar,
} from './player-avatar.js';

describe('buildPlayerAvatar', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: memoryStorage(),
    });
  });

  it('puts zodiac flair on its own colour disc, the picture filling it', () => {
    const avatar = buildPlayerAvatar({ flair: 'zodiac-dragon', handle: 'ming', size: 40 });
    expect(avatar.dataset.avatarKind).toBe('zodiac');
    expect(avatar.classList.contains('player-avatar-zodiac')).toBe(true);
    expect(avatar.style.getPropertyValue('--player-avatar-disc')).toBe(
      ZODIAC_FLAIR_ART['zodiac-dragon']!.disc,
    );
    expect(avatar.style.getPropertyValue('--player-avatar-size')).toBe('40px');
    const img = avatar.querySelector('img');
    expect(img?.getAttribute('src')).toBe('/flair/zodiac/zodiac-dragon.webp?v=1');
    expect(img?.getAttribute('alt')).toBe('');
    expect(avatar.getAttribute('aria-hidden')).toBe('true');
  });

  it('lets a round piece be the disc itself', () => {
    const avatar = buildPlayerAvatar({ flair: 'piece-red-chariot', handle: 'ming' });
    expect(avatar.dataset.avatarKind).toBe('piece');
    expect(avatar.classList.contains('player-avatar-piece')).toBe(true);
    expect(avatar.style.getPropertyValue('--player-avatar-disc')).toBe('');
    expect(avatar.querySelector('.flair[data-flair="piece-red-chariot"]')).not.toBeNull();
  });

  it('puts flair that is not round on the neutral disc', () => {
    const avatar = buildPlayerAvatar({ flair: 'chess-white-knight', handle: 'ming' });
    expect(avatar.dataset.avatarKind).toBe('flair');
    expect(avatar.classList.contains('player-avatar-flair')).toBe(true);
    expect(avatar.style.getPropertyValue('--player-avatar-disc')).toBe('');
    expect(avatar.style.getPropertyValue('--player-avatar-size')).toBe('30px');
  });

  it('falls back to the first letter with no flair, or an unknown one', () => {
    const none = buildPlayerAvatar({ flair: null, displayName: 'qiao', handle: 'q' });
    expect(none.dataset.avatarKind).toBe('letter');
    expect(none.textContent).toBe('Q');
    expect(none.querySelector('.flair')).toBeNull();
    const unknown = buildPlayerAvatar({ flair: 'zodiac-cat', handle: 'lin' });
    expect(unknown.textContent).toBe('L');
    expect(playerAvatarLetter('', '')).toBe('?');
  });

  it('shows the letter for everyone when the viewer turned flairs off', () => {
    writeDisplayPreference('playerFlairs', false);
    const avatar = buildPlayerAvatar({ flair: 'zodiac-tiger', displayName: 'Hu' });
    expect(avatar.dataset.avatarKind).toBe('letter');
    expect(avatar.textContent).toBe('H');
    expect(avatar.style.getPropertyValue('--player-avatar-disc')).toBe('');
    // The picker preview shows the choice whatever the preference.
    const preview = buildPlayerAvatar({
      flair: 'zodiac-tiger',
      displayName: 'Hu',
      alwaysShowFlair: true,
    });
    expect(preview.dataset.avatarKind).toBe('zodiac');
  });

  it('builds a flair-only avatar for dense lists: nothing for no flair or flairs off', () => {
    expect(
      buildFlairAvatar({ flair: 'zodiac-ox', handle: 'niu', size: 20 })?.dataset.avatarKind,
    ).toBe('zodiac');
    expect(
      buildFlairAvatar({ flair: 'piece-black-cannon', handle: 'pao' })?.dataset.avatarKind,
    ).toBe('piece');
    expect(buildFlairAvatar({ flair: null, handle: 'plain' })).toBeNull();
    expect(buildFlairAvatar({ flair: 'zodiac-cat', handle: 'plain' })).toBeNull();
    writeDisplayPreference('playerFlairs', false);
    expect(buildFlairAvatar({ flair: 'zodiac-ox', handle: 'niu' })).toBeNull();
  });

  it('redraws in place, keeping what the host added beside the face', () => {
    const avatar = buildPlayerAvatar({ flair: null, displayName: 'Bo' });
    const dot = document.createElement('span');
    dot.className = 'dot';
    avatar.append(dot);
    renderPlayerAvatar(avatar, { flair: 'zodiac-pig', displayName: 'Bo' });
    expect(avatar.dataset.avatarKind).toBe('zodiac');
    expect(avatar.querySelectorAll('.flair')).toHaveLength(1);
    expect(avatar.textContent).toBe('');
    expect(avatar.querySelector('.dot')).toBe(dot);
    renderPlayerAvatar(avatar, { flair: 'chess-white-knight', displayName: 'Bo' });
    expect(avatar.dataset.avatarKind).toBe('flair');
    expect(avatar.classList.contains('player-avatar-zodiac')).toBe(false);
    expect(avatar.style.getPropertyValue('--player-avatar-disc')).toBe('');
    expect(avatar.querySelectorAll('.flair')).toHaveLength(1);
    renderPlayerAvatar(avatar, { flair: null, displayName: 'Bo' });
    expect(avatar.textContent).toBe('B');
    expect(avatar.querySelector('.flair')).toBeNull();
    expect(avatar.querySelector('.dot')).toBe(dot);
  });
});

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
