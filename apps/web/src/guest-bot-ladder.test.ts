import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  clearGuestBotLadderUnlocks,
  markGuestBotLadderUnlocksSeen,
  readGuestBotLadderUnlocks,
  recordGuestBotLadderWin,
} from './guest-bot-ladder.js';
import {
  clearGuestNotificationBells,
  mountGuestNotificationBell,
  refreshGuestNotificationBells,
} from './notification-nav.js';

const KEY = 'mistboard.guestBotLadder.v1';

function siteNav(): HTMLElement {
  const nav = document.createElement('nav');
  nav.className = 'site-nav';
  nav.innerHTML = '<div class="site-nav-utilities"><div data-account-nav></div></div>';
  document.body.append(nav);
  return nav;
}

const rows = (root: ParentNode) =>
  Array.from(root.querySelectorAll<HTMLAnchorElement>('.notif-nav-panel .notif-nav-item'), (a) => ({
    label: a.querySelector('.notif-nav-label')?.textContent,
    detail: a.querySelector('.notif-nav-detail')?.textContent ?? null,
    href: a.getAttribute('href'),
    dot: a.querySelector('.notif-nav-dot') !== null,
  }));

describe('guest bot ladder (session only)', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    clearGuestNotificationBells();
    window.sessionStorage.clear();
    document.body.replaceChildren();
  });

  it('keeps the highest rung per variant and reports only a rise', () => {
    expect(recordGuestBotLadderWin('xiangqi', 'fairy-stockfish-xiangqi-level-3', 1000)).toBe(true);
    expect(recordGuestBotLadderWin('xiangqi', 'fairy-stockfish-xiangqi-level-2', 2000)).toBe(false);
    expect(recordGuestBotLadderWin('xiangqi', 'fairy-stockfish-xiangqi-level-3', 3000)).toBe(false);
    expect(readGuestBotLadderUnlocks()).toEqual([
      { gameSpecId: 'xiangqi', rungIndex: 2, seen: false, at: 1000 },
    ]);
    // Not a ladder bot, or no variant: nothing stored.
    expect(recordGuestBotLadderWin('xiangqi', 'not-a-ladder-bot', 4000)).toBe(false);
    expect(recordGuestBotLadderWin(undefined, 'fairy-stockfish-xiangqi-level-3', 4000)).toBe(false);

    markGuestBotLadderUnlocksSeen();
    expect(readGuestBotLadderUnlocks()[0]?.seen).toBe(true);
    // A higher rung is a new unseen unlock.
    expect(recordGuestBotLadderWin('xiangqi', 'fairy-stockfish-xiangqi-level-4', 5000)).toBe(true);
    expect(readGuestBotLadderUnlocks()).toEqual([
      { gameSpecId: 'xiangqi', rungIndex: 3, seen: false, at: 5000 },
    ]);
    clearGuestBotLadderUnlocks();
    expect(window.sessionStorage.getItem(KEY)).toBeNull();
    expect(readGuestBotLadderUnlocks()).toEqual([]);
  });

  it('ignores a tampered or out-of-range record', () => {
    window.sessionStorage.setItem(
      KEY,
      JSON.stringify({ ladders: { xiangqi: { rung: 99 }, 'no-such-variant': { rung: 1 } } }),
    );
    expect(readGuestBotLadderUnlocks()).toEqual([]);
    window.sessionStorage.setItem(KEY, '{not json');
    expect(readGuestBotLadderUnlocks()).toEqual([]);
  });

  // At 390px the bar needs 425px with the bell, the wordmark and "Sign in", and
  // the overflow widened every page. No layout under jsdom, so the class and the
  // rule it switches on are asserted.
  it('marks the bar while the guest bell shows, so phones drop the wordmark', () => {
    const nav = siteNav();
    mountGuestNotificationBell(nav);
    expect(nav.classList.contains('site-nav--guest-bell')).toBe(false);
    recordGuestBotLadderWin('xiangqi', 'fairy-stockfish-xiangqi-level-2', 1000);
    refreshGuestNotificationBells();
    expect(nav.classList.contains('site-nav--guest-bell')).toBe(true);
    clearGuestNotificationBells();
    expect(nav.classList.contains('site-nav--guest-bell')).toBe(false);

    const css = readFileSync(
      ['src/site-shell.css', 'apps/web/src/site-shell.css']
        .map((candidate) => resolve(process.cwd(), candidate))
        .find((candidate) => existsSync(candidate)) as string,
      'utf8',
    );
    expect(css).toMatch(
      /@media \(max-width: 479px\) \{\s*\.site-nav\.site-nav--guest-bell \.site-nav-brand \.site-nav-brand-name \{\s*display: none;/,
    );
  });

  it('shows no guest bell until a ladder win, then a trophy row, the next bot and sign-in', () => {
    const nav = siteNav();
    mountGuestNotificationBell(nav);
    expect(nav.querySelector('[data-guest-notification-nav]')).toBeNull();

    recordGuestBotLadderWin('xiangqi', 'fairy-stockfish-xiangqi-level-3', 1000);
    refreshGuestNotificationBells();
    const bell = nav.querySelector<HTMLElement>('[data-guest-notification-nav]');
    expect(bell).not.toBeNull();
    // Placed before the account slot, like the account bell.
    expect(bell?.nextElementSibling?.hasAttribute('data-account-nav')).toBe(true);
    // Idempotent under account-nav's MutationObserver.
    mountGuestNotificationBell(nav);
    expect(nav.querySelectorAll('[data-guest-notification-nav]')).toHaveLength(1);

    const badge = nav.querySelector<HTMLElement>('.notif-nav-badge');
    expect(badge?.hidden).toBe(false);
    expect(badge?.textContent).toBe('1');
    expect(rows(nav)).toEqual([
      {
        label: 'Xiangqi Bot Ladder: Level 3 cleared',
        detail: 'Challenge Fairy-Stockfish Level 4 →',
        href: '/?play=computer&gameSpecId=xiangqi&engineId=fairy-stockfish-xiangqi-level-4',
        dot: true,
      },
    ]);
    const footer = nav.querySelector<HTMLAnchorElement>('.notif-nav-footer a');
    expect(footer?.textContent).toBe('Sign in to save your bot ladder progress');
    expect(footer?.getAttribute('href')).toBe('/account?tab=login&referrer=%2F');

    // Opening reads it: the badge clears and the record is marked seen.
    nav.querySelector<HTMLButtonElement>('.notif-nav-trigger')?.click();
    expect(badge?.hidden).toBe(true);
    expect(readGuestBotLadderUnlocks()[0]?.seen).toBe(true);
  });

  it('the top rung reads as mastered and links to the variant without a next bot', () => {
    recordGuestBotLadderWin('xiangqi', 'pikafish-xiangqi-level-8', 1000);
    const nav = siteNav();
    mountGuestNotificationBell(nav);
    expect(rows(nav)).toEqual([
      {
        label: 'Xiangqi Bot Ladder mastered',
        detail: null,
        href: '/?play=computer&gameSpecId=xiangqi',
        dot: true,
      },
    ]);
  });
});
