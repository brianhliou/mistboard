import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type AuthUser, readCachedUser } from './account-nav.js';
import { defaultAccountPreferences, normalizeAccountPreferences } from './account-preferences.js';
import { t } from './i18n/catalog.js';
import { currentLocale } from './i18n/locale.js';
import { weeklyEmailChoice, weeklyEmailOffer } from './weekly-email.js';

const DISMISSED_KEY = 'mistboard:weekly-email-offer-dismissed';
let place = 0;
const spot = () => `spot-${++place}`;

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

function user(weeklyEmail?: unknown, emailVerified = true): AuthUser {
  return {
    id: 'u1',
    email: 'u1@example.com',
    emailVerified,
    handle: 'u1',
    handleChangedAt: null,
    displayName: 'u1',
    displayNameChangedAt: null,
    accountRole: 'player',
    locale: null,
    ...(weeklyEmail === undefined
      ? {}
      : { accountPreferences: { weeklyEmail } as AuthUser['accountPreferences'] }),
  };
}

const accept = (offer: HTMLElement) =>
  offer.querySelector<HTMLButtonElement>('button.weekly-email-offer-accept');
const text = (offer: HTMLElement) => offer.querySelector('.weekly-email-offer-text')?.textContent;

function stubSave(respond: () => Promise<Response>) {
  const bodies: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe('/api/account/preferences');
      expect(init?.method).toBe('PATCH');
      bodies.push(JSON.parse(String(init?.body)));
      return respond();
    }),
  );
  return bodies;
}

const saved = async () =>
  new Response(
    JSON.stringify({ user: { accountPreferences: { weeklyEmail: true, inboxEmail: false } } }),
  );

describe('weekly email', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', memoryStorage());
    window.history.replaceState(null, '', '/blog/some-article');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('is off unless the account says exactly true', () => {
    expect(defaultAccountPreferences.weeklyEmail).toBe(false);
    for (const value of [null, {}, { weeklyEmail: 'true' }, { weeklyEmail: 1 }]) {
      expect(normalizeAccountPreferences(value).weeklyEmail).toBe(false);
    }
    expect(normalizeAccountPreferences({ weeklyEmail: true }).weeklyEmail).toBe(true);
  });

  it('labels the tick box and points it at its explanation', () => {
    const { wrap, input } = weeklyEmailChoice(false);
    expect(input.checked).toBe(false);
    expect(input.closest('label')?.textContent).toBe(
      'Send me one email a week: a classical problem, something new to try and an open game.',
    );
    expect(wrap.querySelector(`#${input.getAttribute('aria-describedby')}`)?.textContent).toBe(
      'Stop it any time. Sign-in codes and emails about your own games are separate.',
    );
  });

  it('is offered only to a verified player who does not get it', () => {
    expect(weeklyEmailOffer(user(), spot())).not.toBeNull();
    expect(weeklyEmailOffer(user(false), spot())).not.toBeNull();
    expect(weeklyEmailOffer(user(true), spot())).toBeNull();
    expect(weeklyEmailOffer(user(false, false), spot())).toBeNull();
    expect(weeklyEmailOffer(null, spot())).toBeNull();
  });

  it('turns on with one press and says so in place, through a page rebuild', async () => {
    const bodies = stubSave(saved);
    const here = spot();
    const offer = weeklyEmailOffer(user(false), here)!;
    accept(offer)!.click();
    accept(offer)!.click();
    await vi.waitFor(() => expect(text(offer)).toBe(t('account.weeklyEmailOfferDone')));
    expect(bodies).toEqual([{ weeklyEmail: true }]);
    expect(offer.querySelector('button')).toBeNull();
    // The rest of the page now knows, and keeps the player's other choices.
    expect(readCachedUser()?.accountPreferences).toMatchObject({
      weeklyEmail: true,
      inboxEmail: false,
    });
    expect(weeklyEmailOffer(readCachedUser(), here)).toBe(offer);
    expect(weeklyEmailOffer(readCachedUser(), spot())).toBeNull();
  });

  it('says when it did not save, and can be pressed again', async () => {
    const bodies = stubSave(async () => new Response('{}', { status: 500 }));
    const offer = weeklyEmailOffer(user(false), spot())!;
    accept(offer)!.click();
    await vi.waitFor(() => expect(text(offer)).toBe(t('account.weeklyEmailOfferFailed')));
    expect(accept(offer)?.disabled).toBe(false);
    accept(offer)!.click();
    await vi.waitFor(() => expect(bodies).toHaveLength(2));
  });

  it('says where to find it once dismissed, then goes, for good on the account', () => {
    vi.useFakeTimers();
    const bodies = stubSave(saved);
    const here = spot();
    const offer = weeklyEmailOffer(user(), here)!;
    document.body.append(offer);
    offer.querySelector<HTMLButtonElement>('.weekly-email-offer-dismiss')!.click();
    expect(text(offer)).toBe(t('account.weeklyEmailOfferDismissed'));
    expect(offer.querySelector('button')).toBeNull();
    expect(bodies).toEqual([{ weeklyEmailOfferDismissed: true }]);
    // A page rebuild keeps the note; nothing else is offered meanwhile.
    expect(weeklyEmailOffer(user(), here)).toBe(offer);
    vi.advanceTimersByTime(5900);
    expect(document.querySelector('.weekly-email-offer')).toBe(offer);
    vi.advanceTimersByTime(3000);
    expect(document.querySelector('.weekly-email-offer')).toBeNull();
    expect(weeklyEmailOffer(user(), here)).toBeNull();
    expect(window.localStorage.getItem(DISMISSED_KEY)).toBe('1');
    expect(weeklyEmailOffer(user(false), spot())).toBeNull();
    expect(weeklyEmailOffer(null, spot(), { signedOut: 'register' })).toBeNull();
  });

  it('is not offered on another device after a "No thanks" on the account', () => {
    const player = user();
    player.accountPreferences = normalizeAccountPreferences({ weeklyEmailOfferDismissed: true });
    expect(weeklyEmailOffer(player, spot())).toBeNull();
  });

  it('gives a signed-out reader a way to register and come back, where asked to', () => {
    const offer = weeklyEmailOffer(null, spot(), { signedOut: 'register' })!;
    expect(accept(offer)).toBeNull();
    const href = offer.querySelector('a')!.getAttribute('href')!;
    const url = new URL(href, 'https://mistboard.com');
    expect(url.pathname).toBe('/account');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      tab: 'register',
      referrer: '/blog/some-article',
      source: 'weekly-email',
    });
    expect(currentLocale()).toBe('en');
  });
});
