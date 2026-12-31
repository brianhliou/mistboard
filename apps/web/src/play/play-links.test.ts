import { PLAY_PAGES } from '@mistboard/game/play-pages';
import { describe, expect, it } from 'vitest';
import { askedLevel, playPageHref } from './play-links.js';

describe('links to a game against the computer', () => {
  it("open the game's own page, in the reader's language", () => {
    for (const { gameSpecId, slug } of PLAY_PAGES) {
      const link = `/?play=computer&gameSpecId=${gameSpecId}`;
      expect(playPageHref(link, 'en')).toBe(`/play/${slug}`);
      expect(playPageHref(link, 'zh-Hans')).toBe(`/zh-hans/play/${slug}`);
    }
  });

  it('keep the level they name', () => {
    const link = '/?play=computer&gameSpecId=xiangqi&engineId=pikafish-xiangqi-level-8';
    const href = playPageHref(link, 'zh-Hant');
    expect(href).toBe('/zh-hant/play/xiangqi?engineId=pikafish-xiangqi-level-8');
    expect(askedLevel(new URL(href, 'https://mistboard.com'))).toBe('pikafish-xiangqi-level-8');
  });

  it('leave every other link alone', () => {
    for (const link of [
      '/?play=computer',
      '/?play=friend&gameSpecId=banqi',
      '/?play=lobby&gameSpecId=banqi',
      // No page for this one: the dialog answers.
      '/?play=computer&gameSpecId=fortress-xiangqi',
      '/rules/banqi',
      'https://example.com/?play=computer&gameSpecId=banqi',
    ]) {
      expect(playPageHref(link, 'en'), link).toBe(link);
    }
  });
});
