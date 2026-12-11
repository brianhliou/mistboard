import { afterEach, describe, expect, it, vi } from 'vitest';
import { crawlerCharCount, crawlerContentText } from '../../../scripts/lib/crawler-text.mjs';
import {
  buildOnlineLine,
  onlineNamesThatFit,
  onlineTailText,
  renderOnlineLine,
} from './leaderboard-online-line.js';
import { renderLeaderboardShellForPrerender } from './profile.js';

describe('onlineTailText', () => {
  it('names the players and guests the line leaves out', () => {
    expect(onlineTailText({ named: 5, more: 17, guests: 31 }, 'en')).toBe('+17 more, 31 guests');
    expect(onlineTailText({ named: 5, more: 17, guests: 0 }, 'en')).toBe('+17 more');
    expect(onlineTailText({ named: 5, more: 0, guests: 31 }, 'en')).toBe('+31 guests');
    expect(onlineTailText({ named: 5, more: 0, guests: 1 }, 'en')).toBe('+1 guest');
    expect(onlineTailText({ named: 5, more: 0, guests: 0 }, 'en')).toBe('');
  });

  it('gives the guests alone no plus sign', () => {
    expect(onlineTailText({ named: 0, more: 0, guests: 3 }, 'en')).toBe('3 guests');
  });

  it('reads as one phrase in Chinese', () => {
    expect(onlineTailText({ named: 5, more: 17, guests: 31 }, 'zh-Hans')).toBe(
      '另有 17 位玩家，31 位访客',
    );
    expect(onlineTailText({ named: 5, more: 0, guests: 31 }, 'zh-Hant')).toBe('另有 31 位訪客');
  });
});

describe('onlineNamesThatFit', () => {
  const line = { gap: 10, tail: 50, tailWithMore: 90 };

  it('keeps every name when they fit beside the tail', () => {
    // 3 x (60 + 10) + 50 = 260.
    expect(onlineNamesThatFit([60, 60, 60], { ...line, room: 260 })).toBe(3);
  });

  it('drops names until the longer tail fits too', () => {
    // One pixel short: two names (140) and the "+N more" tail (90) take 230.
    expect(onlineNamesThatFit([60, 60, 60], { ...line, room: 259 })).toBe(2);
    expect(onlineNamesThatFit([60, 60, 60], { ...line, room: 229 })).toBe(1);
  });

  it('needs no trailing gap when there is no tail', () => {
    expect(onlineNamesThatFit([60, 60, 60], { ...line, tail: 0, room: 200 })).toBe(3);
    expect(onlineNamesThatFit([60, 60, 60], { ...line, tail: 0, room: 199 })).toBe(1);
  });

  it('always keeps the first name', () => {
    expect(onlineNamesThatFit([600, 60], { ...line, room: 200 })).toBe(1);
  });
});

describe('renderOnlineLine', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  const players = ['Ann', 'Bo', 'Cy', 'Di', 'Eve', 'Flo'].map((displayName) => ({
    handle: displayName.toLowerCase(),
    displayName,
  }));
  // Names are 100px, the tail 120px and the line itself `room`.
  const render = (
    room: number,
    result: Parameters<typeof renderOnlineLine>[1],
    direction = 'row',
  ) => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const width = this.tagName === 'LI' ? 100 : this.tagName === 'P' ? 120 : room;
      return { width } as DOMRect;
    });
    const { line, body } = buildOnlineLine('en');
    body.style.flexDirection = direction;
    document.body.append(line);
    renderOnlineLine(body, result, 'en');
    return {
      shown: [...line.querySelectorAll<HTMLElement>('li')]
        .filter((item) => !item.hidden)
        .map((item) => item.textContent),
      tail: line.querySelector<HTMLElement>('.leaderboard-online-tail'),
    };
  };

  it('counts the names that do not fit in a tail that stays visible', () => {
    const { shown, tail } = render(450, { players, count: 6, anonymousOnline: 31 });
    expect(shown).toEqual(['Ann', 'Bo', 'Cy']);
    expect(tail?.hidden).toBe(false);
    expect(tail?.textContent).toBe('+3 more, 31 guests');
  });

  it('names everyone in a column, however narrow', () => {
    const { shown, tail } = render(120, { players, count: 8, anonymousOnline: 31 }, 'column');
    expect(shown).toHaveLength(6);
    expect(tail?.textContent).toBe('+2 more, 31 guests');
  });

  it('counts players beyond the ones the server named', () => {
    const { shown, tail } = render(5000, { players, count: 40, anonymousOnline: 0 });
    expect(shown).toHaveLength(6);
    expect(tail?.textContent).toBe('+34 more');
  });

  it('shows no tail when everyone is named and there are no guests', () => {
    const { shown, tail } = render(5000, { players, count: 6, anonymousOnline: 0 });
    expect(shown).toHaveLength(6);
    expect(tail?.hidden).toBe(true);
  });

  it('says who is there when nobody is signed in', () => {
    expect(render(450, { players: [], count: 0, anonymousOnline: 3 }).tail?.textContent).toBe(
      '3 guests',
    );
    document.body.innerHTML = '';
    expect(render(450, null).tail?.textContent).toBe('No players online.');
  });
});

describe('the prerendered leaderboard', () => {
  // prerender-sitemap.mjs drops a page under 150 characters from the sitemap
  // without failing the build, so a shortened heading can unlist /player.
  it('keeps enough text to stay in the sitemap', () => {
    const text = crawlerContentText(renderLeaderboardShellForPrerender());
    expect(text).toContain('Online players');
    expect(crawlerCharCount(text)).toBeGreaterThanOrEqual(150);
  });
});
