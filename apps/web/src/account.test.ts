import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type TestUser = {
  id: string;
  email: string;
  emailVerified: boolean;
  handle: string;
  handleChangedAt: string | null;
  displayName: string;
  displayNameChangedAt: string | null;
  bio: string;
  location: string;
  profileLinks: string[];
  displayPreferences: {
    pieceAnimation?: 'none' | 'fast' | 'normal' | 'slow';
  };
  accountPreferences: {
    clockTenths: 'never' | 'low-time' | 'always';
    lowTimeSound: boolean;
    premoves: boolean;
    confirmGameActions: boolean;
    inboxBell: boolean;
    inboxEmail: boolean;
    correspondenceBell: boolean;
    correspondenceDeadlineEmail: boolean;
    weeklyEmail?: boolean;
  };
  accountRole: 'player' | 'admin';
  locale: 'en' | 'zh-Hans' | 'zh-Hant' | null;
  dmPolicy: 'never' | 'friends' | 'always';
};

describe('account page auth flow', () => {
  it('creates, copies and revokes a broadcast token; remounting never redisplays its value', async () => {
    window.history.replaceState(null, '', '/account/settings/account');
    const tokens: unknown[] = [];
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const token = {
      id: 'bpt_12345678',
      label: '<Clock>',
      createdAt: '2026-11-13T00:00:00Z',
      lastUsedAt: null,
      revokedAt: null,
    };
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/auth/me') return jsonResponse({ user: testUser('misty') });
      if (init?.method === 'POST') {
        expect(JSON.parse(String(init.body))).toEqual({ label: '<Clock>' });
        tokens.push(token);
        return jsonResponse({ token: 'synthetic-one-time-value', metadata: token }, 201);
      }
      if (init?.method === 'DELETE') return jsonResponse({ revoked: true });
      return jsonResponse({ grants: [{ tourSlug: 'test', name: '<Test>', tokens }] });
    });
    vi.stubGlobal('fetch', fetch);
    const { mountAccountSettings } = await import('./account.js');
    const root = document.querySelector<HTMLElement>('#app')!;
    await mountAccountSettings(root);
    await flushDom();
    const section = root.querySelector<HTMLElement>('.account-broadcast-push')!;
    const input = section.querySelector<HTMLInputElement>('input')!;
    input.value = '<Clock>';
    section
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flushDom();
    expect(section.textContent).toContain('It will not be shown again.');
    expect(section.querySelector('code')?.textContent).toBe('synthetic-one-time-value');
    expect(section.querySelector('script')).toBeNull();
    [...section.querySelectorAll('button')].find((b) => b.textContent === 'Copy')!.click();
    await flushDom();
    expect(writeText).toHaveBeenCalledWith('synthetic-one-time-value');
    await mountAccountSettings(root);
    await flushDom();
    expect(root.textContent).not.toContain('synthetic-one-time-value');
    expect(root.textContent).toContain('<Clock>');
    [...root.querySelectorAll('button')].find((b) => b.textContent === 'Revoke')!.click();
    await flushDom();
    expect(root.textContent).toContain('Revoked');
    expect(fetch).toHaveBeenCalledWith('/api/account/broadcast-push/test/bpt_12345678', {
      method: 'DELETE',
    });
  });

  it.each([false, true])('shows Broadcast push only with a grant (%s)', async (granted) => {
    window.history.replaceState(null, '', '/account/settings/account');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === '/api/auth/me') return jsonResponse({ user: testUser('misty') });
        if (String(input) === '/api/account/broadcast-push')
          return jsonResponse({
            grants: granted ? [{ tourSlug: 'test', name: 'Clock test', tokens: [] }] : [],
          });
        throw new Error('unexpected fetch');
      }),
    );
    const { mountAccountSettings } = await import('./account.js');
    await mountAccountSettings(document.querySelector<HTMLElement>('#app') as HTMLElement);
    await flushDom();
    expect(document.body.textContent?.includes('Broadcast push')).toBe(granted);
    if (granted) expect(document.body.textContent).toContain('Clock test');
  });
  beforeEach(() => {
    vi.resetModules();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: memoryStorage(),
    });
    window.sessionStorage.clear();
    window.history.replaceState(null, '', '/account?tab=login');
    document.body.innerHTML = '<div id="app"></div>';
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it.each([
    '/?play=friend&variant=jieqi&tc=5m5&rated=1&side=black',
    '/?play=lobby&variant=banqi&tc=corr&days=7&rated=1&side=random',
  ])('#1111 sign-in returns to the complete play setup: %s', async (referrer) => {
    window.history.replaceState(
      null,
      '',
      `/account?tab=login&referrer=${encodeURIComponent(referrer)}`,
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === '/api/auth/me') return jsonResponse({ user: null });
        if (String(input) === '/api/auth/email/start')
          return jsonResponse(authStartData('login-setup', '12345678'), 202);
        if (String(input) === '/api/auth/email/confirm')
          return jsonResponse({ user: testUser('setup-player'), isNewUser: false });
        throw new Error(`unexpected fetch: ${input}`);
      }),
    );
    const { mountAccount } = await import('./account.js');
    await mountAccount(document.querySelector<HTMLElement>('#app')!);
    document.querySelector<HTMLInputElement>('input[name="email"]')!.value = 'player@example.com';
    submitAccountForm();
    await flushDom();
    submitAccountForm();
    await flushDom();
    expect(window.location.pathname + window.location.search).toBe(referrer);
  });

  it('confirms a sign-in with the language of the page', async () => {
    window.history.replaceState(null, '', '/zh-hans/account?tab=login');
    const confirmed: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === '/api/auth/me') return jsonResponse({ user: null });
        if (String(input) === '/api/auth/email/start')
          return jsonResponse(authStartData('login-lang', '12345678'), 202);
        if (String(input) === '/api/auth/email/confirm') {
          confirmed.push(JSON.parse(String(init?.body)));
          return jsonResponse({ user: testUser('misty'), isNewUser: false });
        }
        throw new Error(`unexpected fetch: ${input}`);
      }),
    );
    const { mountAccount } = await import('./account.js');
    await mountAccount(document.querySelector<HTMLElement>('#app')!);
    document.querySelector<HTMLInputElement>('input[name="email"]')!.value = 'player@example.com';
    submitAccountForm();
    await flushDom();
    submitAccountForm();
    await flushDom();
    expect(confirmed).toEqual([{ loginId: 'login-lang', code: '12345678', locale: 'zh-Hans' }]);
  });

  it.each([' 12345678\n', '1234 5678', 'code: 1234567890'])(
    'cleans pasted and typed login codes before keeping the first eight digits: %j',
    async (pasted) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) =>
          String(input) === '/api/auth/me'
            ? jsonResponse({ user: null })
            : jsonResponse(authStartData('paste-code'), 202),
        ),
      );
      const { mountAccount } = await import('./account.js');
      await mountAccount(document.querySelector<HTMLElement>('#app')!);
      document.querySelector<HTMLInputElement>('input[name="email"]')!.value = 'player@example.com';
      submitAccountForm();
      await flushDom();
      const code = document.querySelector<HTMLInputElement>('input[name="code"]')!;
      expect(code.hasAttribute('maxlength')).toBe(false);
      expect(code.inputMode).toBe('numeric');
      expect(code.autocomplete).toBe('one-time-code');
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', pasted);
      code.dispatchEvent(new ClipboardEvent('paste', { clipboardData, cancelable: true }));
      expect(code.value).toBe('12345678');
      code.value = pasted;
      code.dispatchEvent(new Event('input'));
      expect(code.value).toBe('12345678');
      document.querySelectorAll<HTMLButtonElement>('.account-auth-reset')[1]!.click();
    },
  );

  it.each(['player-abc12', 'chosen-name'])(
    'offers a pre-filled username after signup and saves Continue as %s',
    async (chosen) => {
      const user = testUser('player-abc12');
      const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === '/api/auth/me') return jsonResponse({ user: null });
        if (String(input) === '/api/auth/email/start')
          return jsonResponse(authStartData('new-user', '12345678'), 202);
        if (String(input) === '/api/auth/email/confirm')
          return jsonResponse({ user, isNewUser: true });
        if (String(input) === '/api/account/profile') {
          expect(JSON.parse(String(init?.body))).toEqual({
            handle: chosen,
            usernamePromptHandled: true,
          });
          return jsonResponse({ user: testUser(chosen) });
        }
        throw new Error(`unexpected fetch: ${input}`);
      });
      vi.stubGlobal('fetch', fetch);
      const { mountAccount } = await import('./account.js');
      await mountAccount(document.querySelector<HTMLElement>('#app')!);
      document.querySelector<HTMLInputElement>('input[name="email"]')!.value = 'player@example.com';
      submitAccountForm();
      await flushDom();
      submitAccountForm();
      await flushDom();
      expect(window.location.pathname).toBe('/account');
      expect(document.querySelector('h1')?.textContent).toBe('Choose your username');
      const handle = document.querySelector<HTMLInputElement>('input[name="handle"]')!;
      expect(handle.value).toBe('player-abc12');
      expect(document.querySelector('.account-username-dismiss')).toBeNull();
      handle.value = chosen;
      submitAccountForm();
      await flushDom();
      expect(
        fetch.mock.calls.filter(([input]) => String(input) === '/api/account/profile'),
      ).toHaveLength(1);
      expect(window.location.pathname).toBe('/');
    },
  );

  it.each(['handle_taken', 'invalid_handle'])(
    'keeps the username step open on %s',
    async (error) => {
      const { t } = await import('./i18n/catalog.js');
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          if (String(input) === '/api/auth/me') return jsonResponse({ user: null });
          if (String(input) === '/api/auth/email/start')
            return jsonResponse(authStartData('username-error', '12345678'), 202);
          if (String(input) === '/api/auth/email/confirm')
            return jsonResponse({ user: testUser('player-abc12'), isNewUser: true });
          return jsonResponse({ error }, 400);
        }),
      );
      const { mountAccount } = await import('./account.js');
      await mountAccount(document.querySelector<HTMLElement>('#app')!);
      document.querySelector<HTMLInputElement>('input[name="email"]')!.value = 'player@example.com';
      submitAccountForm();
      await flushDom();
      submitAccountForm();
      await flushDom();
      const handle = document.querySelector<HTMLInputElement>('input[name="handle"]')!;
      handle.value = error === 'invalid_handle' ? 'admin' : 'taken-name';
      submitAccountForm();
      await flushDom();
      expect(document.querySelector('.account-status')?.textContent).toBe(
        t(error === 'handle_taken' ? 'account.handleTaken' : 'account.invalidHandle'),
      );
      expect(window.location.pathname).toBe('/account');
      expect(handle.getAttribute('aria-invalid')).toBe('true');
      expect(document.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(
        false,
      );
    },
  );

  it('allows dismissing the server-selected legacy username suggestion before redirecting', async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/auth/me') return jsonResponse({ user: null });
      if (String(input) === '/api/auth/email/start')
        return jsonResponse(authStartData('legacy-user', '12345678'), 202);
      if (String(input) === '/api/auth/email/confirm')
        return jsonResponse({
          user: testUser('legacy-user'),
          isNewUser: false,
          suggestUsername: true,
        });
      expect(String(input)).toBe('/api/account/profile');
      expect(JSON.parse(String(init?.body))).toEqual({ usernamePromptHandled: true });
      return jsonResponse({ user: testUser('legacy-user') });
    });
    vi.stubGlobal('fetch', fetch);
    const { mountAccount } = await import('./account.js');
    await mountAccount(document.querySelector<HTMLElement>('#app')!);
    document.querySelector<HTMLInputElement>('input[name="email"]')!.value =
      'legacy-user@example.com';
    submitAccountForm();
    await flushDom();
    submitAccountForm();
    await flushDom();
    const handle = document.querySelector<HTMLInputElement>('input[name="handle"]')!;
    handle.value = 'unsaved-edit';
    document.querySelector<HTMLButtonElement>('.account-username-dismiss')!.click();
    await flushDom();
    expect(window.location.pathname).toBe('/');
  });

  // The weekly email tick box on the username step. `stored` is what the account
  // already has; `reply` is what the server does with the save.
  async function usernameStep(options: {
    stored?: boolean;
    suggestion?: boolean;
    reply?: () => Promise<Response>;
  }) {
    const account = (): TestUser => {
      const user = testUser('weekly-user');
      if (options.stored !== undefined) user.accountPreferences.weeklyEmail = options.stored;
      return user;
    };
    const saves: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/auth/me') return jsonResponse({ user: null });
        if (url === '/api/auth/email/start')
          return jsonResponse(authStartData('weekly-login', '12345678'), 202);
        if (url === '/api/auth/email/confirm')
          return jsonResponse({
            user: account(),
            isNewUser: !options.suggestion,
            suggestUsername: options.suggestion,
          });
        if (url === '/api/account/profile') return jsonResponse({ user: account() });
        if (url === '/api/account/preferences') {
          const body = JSON.parse(String(init?.body));
          saves.push(body);
          if (options.reply) return options.reply();
          const user = account();
          Object.assign(user.accountPreferences, body);
          return jsonResponse({ user });
        }
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );
    const { mountAccount } = await import('./account.js');
    await mountAccount(document.querySelector<HTMLElement>('#app')!);
    document.querySelector<HTMLInputElement>('input[name="email"]')!.value = 'weekly@example.com';
    submitAccountForm();
    await flushDom();
    submitAccountForm();
    await flushDom();
    const box = document.querySelector<HTMLInputElement>('input[name="weeklyEmail"]')!;
    return { saves, box };
  }

  it('leaves the weekly email box empty on signup, and an empty box saves nothing', async () => {
    const { saves, box } = await usernameStep({});
    expect(box.type).toBe('checkbox');
    expect(box.checked).toBe(false);
    submitAccountForm();
    await flushDom();
    expect(saves).toEqual([]);
    expect(window.location.pathname).toBe('/');
  });

  it.each(['continue', 'not now'])('saves a ticked weekly email box on %s', async (way) => {
    const { saves, box } = await usernameStep({ suggestion: way === 'not now' });
    box.checked = true;
    if (way === 'not now') {
      document.querySelector<HTMLButtonElement>('.account-username-dismiss')!.click();
    } else submitAccountForm();
    await flushDom();
    expect(saves).toEqual([{ weeklyEmail: true }]);
    expect(window.location.pathname).toBe('/');
    const { readCachedUser } = await import('./account-nav.js');
    expect(readCachedUser()?.accountPreferences?.weeklyEmail).toBe(true);
  });

  it('shows an account that gets the weekly email a ticked box and leaves it on', async () => {
    const { saves, box } = await usernameStep({ stored: true, suggestion: true });
    expect(box.checked).toBe(true);
    document.querySelector<HTMLButtonElement>('.account-username-dismiss')!.click();
    await flushDom();
    expect(saves).toEqual([]);
    expect(window.location.pathname).toBe('/');
  });

  it.each([
    ['a server error', async () => jsonResponse({ error: 'x' }, 500)],
    ['no network', async () => Promise.reject(new TypeError('offline'))],
  ])('signs in anyway when the weekly email box meets %s', async (_label, reply) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { saves, box } = await usernameStep({ reply });
    box.checked = true;
    submitAccountForm();
    await flushDom();
    expect(saves).toHaveLength(1);
    expect(window.location.pathname).toBe('/');
  });

  it('signs in after four seconds when the weekly email save never answers', async () => {
    const { box } = await usernameStep({ reply: () => new Promise<Response>(() => {}) });
    vi.useFakeTimers();
    try {
      box.checked = true;
      submitAccountForm();
      await vi.advanceTimersByTimeAsync(3900);
      expect(window.location.pathname).toBe('/account');
      await vi.advanceTimersByTimeAsync(200);
      expect(window.location.pathname).toBe('/');
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives the weekly email its own settings row, off until asked for', async () => {
    window.history.replaceState(null, '', '/account/settings/notifications');
    const user = testUser('misty');
    const saves: unknown[] = [];
    let fail = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === '/api/auth/me') return jsonResponse({ user });
        if (String(input) !== '/api/account/preferences') throw new Error(`unexpected ${input}`);
        if (fail) return jsonResponse({}, 500);
        const body = JSON.parse(String(init?.body));
        saves.push(body);
        Object.assign(user.accountPreferences, body);
        return jsonResponse({ user });
      }),
    );
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { mountAccountSettings } = await import('./account.js');
    await mountAccountSettings(document.querySelector<HTMLElement>('#app')!);
    await flushDom();
    const row = document.querySelector<HTMLElement>('.weekly-email-settings')!;
    expect(row.closest('table')).toBeNull();
    expect(row.querySelector('.account-preference-title')?.textContent).toBe('Weekly email');
    const box = row.querySelector<HTMLInputElement>('input[name="weeklyEmail"]')!;
    expect(box.checked).toBe(false);
    for (const on of [true, false]) {
      box.checked = on;
      box.dispatchEvent(new Event('change', { bubbles: true }));
      await flushDom();
    }
    expect(saves).toEqual([{ weeklyEmail: true }, { weeklyEmail: false }]);
    expect(row.textContent).toContain('Preference saved.');
    expect(row.textContent).toContain('Stop it any time.');
    fail = true;
    box.checked = true;
    box.dispatchEvent(new Event('change', { bubbles: true }));
    await flushDom();
    expect(box.checked).toBe(false);
  });

  it.each([true, false])(
    'tracks the complete auth funnel without private properties (new=%s)',
    async (isNewUser) => {
      const user = testUser('private-handle');
      window.history.replaceState(
        null,
        '',
        '/account?tab=login&source=rated-toggle&referrer=%2F%3Femail%3Dprivate%40example.com%26code%3D87654321',
      );
      const fetch = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
        if (String(input) === '/api/auth/me') return jsonResponse({ user: null });
        if (String(input) === '/api/auth/email/start')
          return jsonResponse(authStartData('login-private', '87654321'), 202);
        if (String(input) === '/api/auth/email/confirm') return jsonResponse({ user, isNewUser });
        throw new Error(`unexpected fetch: ${input}`);
      });
      vi.stubGlobal('fetch', fetch);
      const analytics = await import('./analytics.js');
      const track = vi.spyOn(analytics, 'track');
      const { mountAccount } = await import('./account.js');
      await mountAccount(document.querySelector<HTMLElement>('#app')!);
      document.querySelector<HTMLInputElement>('input[name="email"]')!.value =
        'private@example.com';
      submitAccountForm();
      await flushDom();
      submitAccountForm();
      await flushDom();
      const events = track.mock.calls.filter(([event]) =>
        ['auth_opened', 'auth_code_sent', 'auth_signed_in'].includes(event),
      );
      expect(events).toEqual([
        ['auth_opened', { source: 'rated-toggle', path: '/' }],
        ['auth_code_sent', { source: 'rated-toggle' }],
        ['auth_signed_in', { source: 'rated-toggle', is_new_account: isNewUser }],
      ]);
      expect(JSON.stringify(events.map(([, props]) => props))).not.toMatch(
        /@|87654321|private|email|handle|loginId/,
      );
      const confirm = fetch.mock.calls.find(
        ([input]) => String(input) === '/api/auth/email/confirm',
      );
      expect(
        new Headers((confirm?.[1] as RequestInit)?.headers).get('x-mistboard-device-id'),
      ).toBeTruthy();
    },
  );

  it.each([
    ['gmial.com', 'gmail.com'],
    ['gmail.con', 'gmail.com'],
    ['yaho.de', 'yahoo.de'],
    ['hotmial.com', 'hotmail.com'],
    ['googlemial.com', 'googlemail.com'],
    ['outlok.com', 'outlook.com'],
    ['lve.com', 'live.com'],
    ['iclod.com', 'icloud.com'],
    ['q.com', 'qq.com'],
    ['163.con', '163.com'],
    ['126.con', '126.com'],
    ['snia.com', 'sina.com'],
    ['gmx.ed', 'gmx.de'],
    ['web.ed', 'web.de'],
    ['proton.em', 'proton.me'],
    ['yaho.co.uk', 'yahoo.co.uk'],
    ['yaho.com.tw', 'yahoo.com.tw'],
  ])('suggests %s as %s while preserving the local part', async (domain, expected) => {
    const { suggestEmailDomain } = await import('./email-domain-suggestion.js');
    expect(suggestEmailDomain(` Name+tag@${domain.toUpperCase()} `)).toBe(`Name+tag@${expected}`);
  });

  it.each([
    'player@gmail.com',
    'player@yahoo.de',
    'player@proton.me',
    'player@custom.example',
    'player@unrelated.org',
    'player@hotmail.co.uk',
    'player',
    'player@',
    '@gmail.con',
    'player@@gmial.com',
    'player name@gmial.com',
  ])('does not suggest a correction for %s', async (email) => {
    const { suggestEmailDomain } = await import('./email-domain-suggestion.js');
    expect(suggestEmailDomain(email)).toBeNull();
  });

  it('counts shown and accepted suggestions without recording the address', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ user: null })),
    );
    const analytics = await import('./analytics.js');
    const track = vi.spyOn(analytics, 'track');
    const { mountAccount } = await import('./account.js');
    await mountAccount(document.querySelector<HTMLElement>('#app') as HTMLElement);
    const email = document.querySelector<HTMLInputElement>('input[name="email"]')!;
    email.value = 'private-player@gmial.com';
    email.dispatchEvent(new Event('input'));
    email.dispatchEvent(new Event('change'));
    document.querySelector<HTMLButtonElement>('.account-auth-email-suggestion')?.click();
    expect(
      track.mock.calls.filter(
        ([event]) => event !== 'auth_opened' && event !== 'auth_email_focused',
      ),
    ).toEqual([
      ['auth_email_domain_suggestion_shown', { suggested_domain: 'gmail.com' }],
      ['auth_email_domain_suggestion_accepted', { suggested_domain: 'gmail.com' }],
    ]);
    email.value = 'player@custom.example';
    email.dispatchEvent(new Event('input'));
    expect(
      document.querySelector<HTMLButtonElement>('.account-auth-email-suggestion')?.hidden,
    ).toBe(true);
  });

  it.each([
    ['en', '/account', 'Did you mean misty@gmail.com?'],
    ['zh-Hans', '/zh-hans/account', '你是否想输入 misty@gmail.com？'],
    ['zh-Hant', '/zh-hant/account', '你是否想輸入 misty@gmail.com？'],
  ])('offers an optional localized domain correction in %s', async (_locale, path, copy) => {
    window.history.replaceState(null, '', path);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ user: null })),
    );
    const { mountAccount } = await import('./account.js');
    await mountAccount(document.querySelector<HTMLElement>('#app') as HTMLElement);
    const email = document.querySelector<HTMLInputElement>('input[name="email"]')!;
    email.value = 'misty@gmial.com';
    email.dispatchEvent(new Event('input'));
    const suggestion = document.querySelector<HTMLButtonElement>('.account-auth-email-suggestion');
    expect(suggestion?.hidden).toBe(false);
    expect(suggestion?.textContent).toBe(copy);
    expect(suggestion?.type).toBe('button');
    suggestion?.click();
    expect(email.value).toBe('misty@gmail.com');
    expect(suggestion?.hidden).toBe(true);
    expect(document.activeElement).toBe(email);
    // The session read and the offer's games count; the suggestion itself
    // sends nothing.
    expect(vi.mocked(fetch).mock.calls.map(([url]) => String(url))).toEqual([
      '/api/auth/me',
      '/api/live-stats',
    ]);
  });

  it('allows submitting a suggested domain unchanged', async () => {
    const requests: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === '/api/auth/me') return jsonResponse({ user: null });
        requests.push(JSON.parse(String(init?.body)));
        return jsonResponse(authStartData('login-typo'), 202);
      }),
    );
    const { mountAccount } = await import('./account.js');
    await mountAccount(document.querySelector<HTMLElement>('#app') as HTMLElement);
    const email = document.querySelector<HTMLInputElement>('input[name="email"]')!;
    email.value = 'misty@gmial.com';
    email.dispatchEvent(new Event('input'));
    submitAccountForm();
    await flushDom();
    expect(requests).toEqual([{ email: 'misty@gmial.com', locale: 'en' }]);
    expect(document.querySelector<HTMLElement>('.account-auth-code-stage')?.hidden).toBe(false);
  });

  it.each([
    ['/account', "This address can't receive email. Check the spelling."],
    ['/zh-hans/account', '此地址无法接收邮件。请检查拼写。'],
    ['/zh-hant/account', '此地址無法接收郵件。請檢查拼寫。'],
  ])('localizes a domain rejection at %s', async (path, copy) => {
    window.history.replaceState(null, '', path);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) =>
        String(input) === '/api/auth/me'
          ? jsonResponse({ user: null })
          : jsonResponse({ error: 'email_cannot_receive' }, 400),
      ),
    );
    const { mountAccount } = await import('./account.js');
    await mountAccount(document.querySelector<HTMLElement>('#app') as HTMLElement);
    const email = document.querySelector<HTMLInputElement>('input[name="email"]')!;
    email.value = 'misty@no-mail.test';
    submitAccountForm();
    await flushDom();
    expect(document.querySelector('.account-status')?.textContent).toBe(copy);
    expect(email.getAttribute('aria-invalid')).toBe('true');
  });

  it.each([
    ['en', '/account'],
    ['zh-Hans', '/zh-hans/account'],
    ['zh-Hant', '/zh-hant/account'],
  ])(
    'sends the selected %s locale when requesting and resending a login code',
    async (locale, path) => {
      window.history.replaceState(null, '', path);
      const requests: unknown[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url === '/api/auth/me') return jsonResponse({ user: null });
          if (url === '/api/auth/email/start') {
            requests.push(JSON.parse(String(init?.body)));
            return jsonResponse(
              {
                ...authStartData(`login-${requests.length}`),
                resendAvailableAt: new Date(Date.now() - 1_000).toISOString(),
              },
              202,
            );
          }
          throw new Error(`unexpected fetch: ${url}`);
        }),
      );
      const { mountAccount } = await import('./account.js');
      await mountAccount(document.querySelector<HTMLElement>('#app') as HTMLElement);
      const email = document.querySelector<HTMLInputElement>('input[name="email"]');
      if (email) email.value = 'misty@example.com';
      submitAccountForm();
      await flushDom();
      document.querySelector<HTMLButtonElement>('.account-auth-resend')?.click();
      await flushDom();
      document.querySelectorAll<HTMLButtonElement>('.account-auth-reset')[1]?.click();
      expect(requests).toEqual([
        { email: 'misty@example.com', locale },
        { email: 'misty@example.com', locale },
      ]);
    },
  );

  it.each([
    [
      '/account',
      'This address cannot receive our email. Check the spelling or use another email address.',
    ],
    ['/zh-hans/account', '此邮箱地址无法接收我们的邮件。请检查拼写或使用其他邮箱地址。'],
    ['/zh-hant/account', '此信箱地址無法接收我們的郵件。請檢查拼寫或使用其他信箱地址。'],
  ])(
    'shows localized delivery recovery guidance at %s and allows correcting the address',
    async (path, message) => {
      window.history.replaceState(null, '', path);
      const fetch = vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === '/api/auth/me') return jsonResponse({ user: null });
        if (String(input) === '/api/auth/email/start')
          return jsonResponse({ error: 'login_email_unreceivable' }, 422);
        throw new Error(`unexpected fetch: ${input}`);
      });
      vi.stubGlobal('fetch', fetch);
      const { mountAccount } = await import('./account.js');
      await mountAccount(document.querySelector<HTMLElement>('#app') as HTMLElement);
      const email = document.querySelector<HTMLInputElement>('input[name="email"]')!;
      email.value = 'blocked@example.com';
      submitAccountForm();
      await flushDom();
      expect(document.querySelector('.account-status')?.textContent).toBe(message);
      expect(document.querySelector('.account-status')?.getAttribute('data-state')).toBe('error');
      expect(email.readOnly).toBe(false);
      expect(email.getAttribute('aria-invalid')).toBe('true');
      expect(document.querySelector<HTMLElement>('.account-auth-code-stage')?.hidden).toBe(true);
      expect(document.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(
        false,
      );
      email.value = 'corrected@example.com';
      submitAccountForm();
      await flushDom();
      expect(
        fetch.mock.calls.filter(([input]) => String(input) === '/api/auth/email/start'),
      ).toHaveLength(2);
    },
  );

  it('updates the top nav after confirming a login code in-page', async () => {
    const user = testUser('misty');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/me') return jsonResponse({ user: null });
        if (url === '/api/auth/email/start') {
          return jsonResponse(authStartData('login-1', '12345678'), 202);
        }
        if (url === '/api/auth/email/confirm') {
          return jsonResponse({ user, isNewUser: false });
        }
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );

    const { initializeAccountNav } = await import('./account-nav.js');
    const { mountAccount } = await import('./account.js');

    initializeAccountNav();
    await mountAccount(document.querySelector<HTMLElement>('#app') as HTMLElement);
    await flushDom();

    expect(document.querySelector('.site-nav-link-signin')?.textContent).toBe('Sign in');

    const email = document.querySelector<HTMLInputElement>('input[name="email"]');
    email?.setAttribute('value', 'misty@example.com');
    if (email) email.value = 'misty@example.com';
    submitAccountForm();
    await flushDom();

    expect(document.querySelector<HTMLButtonElement>('button[type="submit"]')?.textContent).toBe(
      'Confirm',
    );

    submitAccountForm();
    await flushDom();

    expect(document.querySelector('.account-nav-trigger')?.textContent).toBe('misty');
    expect(document.querySelector('.site-nav-link-signin')).toBeNull();
    expect(window.location.pathname).toBe('/');
    expect(document.querySelector('h1')?.textContent).toBe('Join Mistboard, free');
  });

  it('shows local setup guidance when the auth API is unavailable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/me') return jsonResponse({ user: null });
        if (url === '/api/auth/email/start') throw new TypeError('fetch failed');
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );

    const analytics = await import('./analytics.js');
    const track = vi.spyOn(analytics, 'track');
    const { initializeAccountNav } = await import('./account-nav.js');
    const { mountAccount } = await import('./account.js');

    initializeAccountNav();
    await mountAccount(document.querySelector<HTMLElement>('#app') as HTMLElement);
    await flushDom();

    const email = document.querySelector<HTMLInputElement>('input[name="email"]');
    if (email) email.value = 'misty@example.com';
    submitAccountForm();
    await flushDom();

    expect(document.querySelector('.account-status')?.textContent).toContain(
      'Auth server unavailable',
    );
    // #1418: the failure is reported with a reason code, not the address.
    const failed = track.mock.calls.filter(([event]) => event === 'auth_failed');
    expect(failed).toEqual([
      ['auth_failed', expect.objectContaining({ stage: 'start', reason: 'auth_request_failed' })],
    ]);
    expect(JSON.stringify(failed)).not.toContain('misty');
    expect(email?.getAttribute('aria-invalid')).toBe('true');
    expect(document.querySelector('.account-status')?.getAttribute('data-state')).toBe('error');
  });

  it('reports a refused login code with its reason code, never the code or address (#1418)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/me') return jsonResponse({ user: null });
        if (url === '/api/auth/email/start')
          return jsonResponse(authStartData('login-9', '13572468'), 202);
        if (url === '/api/auth/email/confirm')
          return jsonResponse({ error: 'invalid_login_code' }, 400);
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );
    const analytics = await import('./analytics.js');
    const track = vi.spyOn(analytics, 'track');
    const { mountAccount } = await import('./account.js');
    await mountAccount(document.querySelector<HTMLElement>('#app') as HTMLElement);
    document.querySelector<HTMLInputElement>('input[name="email"]')!.value = 'secret@example.com';
    submitAccountForm();
    await flushDom();
    submitAccountForm();
    await flushDom();

    const failed = track.mock.calls.filter(([event]) => event === 'auth_failed');
    expect(failed).toEqual([
      ['auth_failed', expect.objectContaining({ stage: 'confirm', reason: 'invalid_login_code' })],
    ]);
    expect(JSON.stringify(failed)).not.toMatch(/secret|13572468|login-9/);
  });

  it('turns an auth error into a reason code and nothing else', async () => {
    const { authFailureReason } = await import('./account.js');
    expect(authFailureReason(new Error('rate_limited'))).toBe('rate_limited');
    expect(authFailureReason(new Error('confirm failed: 502'))).toBe('auth_http_502');
    expect(authFailureReason(new Error('Bad address misty@example.com'))).toBe('other');
    expect(authFailureReason('nope')).toBe('other');
  });

  it('localizes the Traditional Chinese register flow', async () => {
    window.history.replaceState(null, '', '/zh-hant/account?tab=register');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/me') return jsonResponse({ user: null });
        if (url === '/api/auth/email/start') {
          return jsonResponse(authStartData('login-1'), 202);
        }
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );

    const { mountAccount } = await import('./account.js');

    await mountAccount(document.querySelector<HTMLElement>('#app') as HTMLElement);
    await flushDom();

    expect(document.querySelector('.account-auth-tabs')).toBeNull();
    expect(document.querySelector('h1')?.textContent).toBe('免費加入 Mistboard');
    expect(document.querySelector('.account-copy .account-auth-offer-wide')?.textContent).toBe(
      '輸入信箱，我們會寄送驗證碼。不需要密碼。',
    );
    expect(document.querySelector<HTMLInputElement>('input[name="email"]')?.placeholder).toBe(
      '信箱地址',
    );
    expect(document.querySelector('.account-auth-field-label')?.textContent).toBe('信箱地址');
    expect(
      document.querySelector('.account-auth-field-help .account-auth-offer-wide')?.textContent,
    ).toBe('已有帳號？同一組驗證碼就能登入。');
    expect(document.querySelector('.account-auth-offer-title')?.textContent).toBe(
      '每下一局，都更進一步。',
    );
    expect(document.querySelectorAll('.account-auth-principles li')).toHaveLength(3);
    expect(document.querySelector<HTMLDetailsElement>('.account-auth-principles')?.open).toBe(true);
    expect(document.querySelector('.account-auth-principles')?.textContent).toContain(
      '帳號讓計分對局保持可信',
    );
    expect(document.querySelector<HTMLButtonElement>('button[type="submit"]')?.textContent).toBe(
      '寄送驗證碼',
    );
    expect(document.querySelector('.account-legal')?.textContent).toContain(
      '建立帳號即表示你同意我們的 條款 與 隱私。',
    );

    const email = document.querySelector<HTMLInputElement>('input[name="email"]');
    if (email) email.value = 'misty@example.com';
    submitAccountForm();
    await flushDom();

    expect(document.querySelector<HTMLButtonElement>('button[type="submit"]')?.textContent).toBe(
      '確認',
    );
    expect(document.querySelector('.account-auth-code-prompt')?.textContent).toBe(
      '請輸入寄送至 misty@example.com 的 8 位數驗證碼。',
    );
    expect(document.querySelector('.account-auth-code-timing')?.textContent).toMatch(
      /(?:9:|10:00)/,
    );
    expect(email?.readOnly).toBe(true);
    expect(document.querySelector<HTMLElement>('.account-auth-email-stage')?.hidden).toBe(true);
    expect(document.querySelector<HTMLElement>('.account-auth-code-stage')?.hidden).toBe(false);

    document.querySelectorAll<HTMLButtonElement>('.account-auth-reset')[1]?.click();

    expect(email?.readOnly).toBe(false);
    expect(document.querySelector<HTMLElement>('.account-auth-email-stage')?.hidden).toBe(false);
    expect(document.querySelector<HTMLElement>('.account-auth-code-stage')?.hidden).toBe(true);
    expect(document.querySelector<HTMLButtonElement>('button[type="submit"]')?.textContent).toBe(
      '寄送驗證碼',
    );
  });

  it('replaces the active challenge when a new code is requested', async () => {
    let starts = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/me') return jsonResponse({ user: null });
        if (url === '/api/auth/email/start') {
          starts += 1;
          return jsonResponse(
            {
              ...authStartData(`login-${starts}`),
              resendAvailableAt: new Date(Date.now() - 1_000).toISOString(),
            },
            202,
          );
        }
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );

    const { mountAccount } = await import('./account.js');
    await mountAccount(document.querySelector<HTMLElement>('#app') as HTMLElement);
    await flushDom();

    const email = document.querySelector<HTMLInputElement>('input[name="email"]');
    if (email) email.value = 'misty@example.com';
    submitAccountForm();
    await flushDom();

    const resend = document.querySelector<HTMLButtonElement>('.account-auth-resend');
    expect(resend?.disabled).toBe(false);
    resend?.click();
    await flushDom();

    expect(starts).toBe(2);
    expect(document.querySelector('.account-status')?.textContent).toBe('A new code was sent.');
    document.querySelectorAll<HTMLButtonElement>('.account-auth-reset')[1]?.click();
  });

  it('shows a specific message when code requests are rate limited', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/me') return jsonResponse({ user: null });
        if (url === '/api/auth/email/start') {
          return jsonResponse({ error: 'rate_limited' }, 429);
        }
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );

    const { mountAccount } = await import('./account.js');
    await mountAccount(document.querySelector<HTMLElement>('#app') as HTMLElement);
    await flushDom();

    const email = document.querySelector<HTMLInputElement>('input[name="email"]');
    if (email) email.value = 'misty@example.com';
    submitAccountForm();
    await flushDom();

    expect(document.querySelector('.account-status')?.textContent).toBe(
      'Too many attempts. Try again in a few minutes.',
    );
  });

  it('uses the centered auth flow for signed-out settings deep links', async () => {
    window.history.replaceState(null, '', '/account/settings/privacy');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/me') return jsonResponse({ user: null });
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );

    const { mountAccountSettings } = await import('./account.js');

    await mountAccountSettings(document.querySelector<HTMLElement>('#app') as HTMLElement);
    await flushDom();

    const shell = document.querySelector<HTMLElement>('main.account-shell');
    expect(shell?.classList.contains('account-settings-shell')).toBe(false);
    expect(document.querySelector('.account-settings-rail')).toBeNull();
    expect(document.querySelector('h1')?.textContent).toBe('Sign in or create an account');
  });

  it('renders display preferences separately from the appearance menu', async () => {
    window.history.replaceState(null, '', '/account/settings/display');
    const user = testUser('misty');
    const requests: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/auth/me') return jsonResponse({ user });
        if (url === '/api/account/display-preferences') {
          requests.push(JSON.parse(String(init?.body)) as unknown);
          return jsonResponse({
            user: { ...user, displayPreferences: { pieceAnimation: 'fast' } },
          });
        }
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );

    const { displayPreferenceStorageKey } = await import('./display-preferences.js');
    const { mountAccountSettings } = await import('./account.js');

    await mountAccountSettings(document.querySelector<HTMLElement>('#app') as HTMLElement);
    await flushDom();

    expect(document.querySelector('.account-settings-rail-link.active')?.textContent).toBe(
      'Display',
    );
    expect(document.querySelector('h1')?.textContent).toBe('Display');
    expect(document.querySelector('.account-settings-panel .appearance-menu')).toBeNull();
    expect(document.querySelector('[name="pieceAnimation"]')).not.toBeNull();
    expect(document.querySelector('[name="playerRatings"]')).toBeNull();
    const touchConfirmation = document.querySelector<HTMLInputElement>(
      '[name="confirmMovesOnTouch"]',
    );
    expect(touchConfirmation?.checked).toBe(true);
    touchConfirmation!.click();
    expect(
      JSON.parse(window.localStorage.getItem(displayPreferenceStorageKey) ?? '{}')
        .confirmMovesOnTouch,
    ).toBe(false);
    expect(
      [...document.querySelectorAll('.account-settings-rail-link')].map((link) => link.textContent),
    ).toEqual([
      'Edit profile',
      'Display',
      'Chess clock',
      'Game behavior',
      'Privacy',
      'Notifications',
      'Change username',
      'Email and sign-in',
      'Security',
      'Mistboard Patron',
      'Close account',
    ]);
    expect(document.querySelectorAll('.account-settings-rail-separator')).toHaveLength(4);
    // The Patron link is a plain way out to /patron, never a settings section.
    const patronLink = [
      ...document.querySelectorAll<HTMLAnchorElement>('.account-settings-rail-link'),
    ].find((link) => link.textContent === 'Mistboard Patron');
    expect(patronLink?.getAttribute('href')).toBe('/patron');
    expect(patronLink?.classList.contains('active')).toBe(false);

    const animation = document.querySelector<HTMLInputElement>(
      'input[name="pieceAnimation"][value="fast"]',
    );
    if (!animation) throw new Error('missing fast piece animation option');
    animation.checked = true;
    animation.dispatchEvent(new Event('change', { bubbles: true }));
    await flushDom();

    const stored = JSON.parse(window.localStorage.getItem(displayPreferenceStorageKey) ?? '{}') as {
      pieceAnimation?: string;
    };
    expect(stored.pieceAnimation).toBe('fast');
    expect(requests).toEqual([{ pieceAnimation: 'fast' }]);
    expect(document.querySelector('.account-preference-help')?.textContent).toBe(
      'Display preference saved.',
    );
  });

  it('syncs clock and game behavior preferences to the account and local cache', async () => {
    window.history.replaceState(null, '', '/account/settings/behavior');
    const user = testUser('misty');
    const requests: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/auth/me') return jsonResponse({ user });
        if (url === '/api/account/preferences') {
          const body = JSON.parse(String(init?.body)) as Partial<TestUser['accountPreferences']>;
          requests.push(body);
          Object.assign(user.accountPreferences, body);
          return jsonResponse({ user });
        }
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );

    const { accountPreferencesStorageKey } = await import('./account-preferences.js');
    const { mountAccountSettings } = await import('./account.js');
    const root = document.querySelector<HTMLElement>('#app') as HTMLElement;
    await mountAccountSettings(root);
    await flushDom();

    expect(document.querySelector('h1')?.textContent).toBe('Game behavior');
    const premovesOff = document.querySelector<HTMLInputElement>(
      'input[name="premoves"][value="false"]',
    );
    if (!premovesOff) throw new Error('missing premoves preference');
    premovesOff.checked = true;
    premovesOff.dispatchEvent(new Event('change', { bubbles: true }));
    await flushDom();

    window.history.replaceState(null, '', '/account/settings/clock');
    await mountAccountSettings(root);
    await flushDom();
    const tenthsAlways = document.querySelector<HTMLInputElement>(
      'input[name="clockTenths"][value="always"]',
    );
    if (!tenthsAlways) throw new Error('missing clock tenths preference');
    tenthsAlways.checked = true;
    tenthsAlways.dispatchEvent(new Event('change', { bubbles: true }));
    await flushDom();

    expect(requests).toEqual([{ premoves: false }, { clockTenths: 'always' }]);
    expect(
      JSON.parse(window.localStorage.getItem(accountPreferencesStorageKey) ?? '{}'),
    ).toMatchObject({ premoves: false, clockTenths: 'always' });
  });

  it('saves and reloads incoming live invite permission in Privacy, separately from the bell', async () => {
    window.history.replaceState(null, '', '/account/settings/privacy');
    const user = testUser('misty');
    const requests: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === '/api/account/preferences') {
          const body = JSON.parse(String(init?.body));
          requests.push(body);
          Object.assign(user.accountPreferences, body);
        }
        return jsonResponse({ user });
      }),
    );
    const { mountAccountSettings } = await import('./account.js');
    const root = document.querySelector<HTMLElement>('#app')!;
    await mountAccountSettings(root);
    const off = root.querySelector<HTMLInputElement>('input[name="liveInvites"][value="false"]');
    expect(off).not.toBeNull();
    expect(root.textContent).toContain('Muting the challenge bell does not block invitations');
    off!.checked = true;
    off!.dispatchEvent(new Event('change', { bubbles: true }));
    await flushDom();
    expect(requests).toEqual([{ liveInvites: false }]);
    await mountAccountSettings(root);
    expect(
      root.querySelector<HTMLInputElement>('input[name="liveInvites"][value="false"]')?.checked,
    ).toBe(true);
  });

  it('renders notification channels as a matrix and saves each available switch', async () => {
    window.history.replaceState(null, '', '/account/settings/notifications');
    const user = testUser('misty');
    const requests: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/auth/me') return jsonResponse({ user });
        if (url === '/api/account/preferences') {
          const body = JSON.parse(String(init?.body)) as Partial<TestUser['accountPreferences']>;
          requests.push(body);
          Object.assign(user.accountPreferences, body);
          return jsonResponse({ user });
        }
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );

    const { mountAccountSettings } = await import('./account.js');
    await mountAccountSettings(document.querySelector<HTMLElement>('#app') as HTMLElement);
    await flushDom();

    expect(document.querySelector('h1')?.textContent).toBe('Notifications');
    expect(
      [...document.querySelectorAll('.account-notification-settings thead th')].map(
        (heading) => heading.textContent,
      ),
    ).toEqual(['', 'Bell', 'Email']);
    // Direct messages offer both channels; four rows are bell-only and three email-only.
    expect(document.querySelectorAll('.account-notification-unavailable')).toHaveLength(7);
    expect(
      [...document.querySelectorAll<HTMLInputElement>('.account-notification-settings input')].map(
        (input) => input.name,
      ),
    ).toEqual([
      'inboxBell',
      'inboxEmail',
      'correspondenceBell',
      'challengesBell',
      'forumBell',
      'followersBell',
      'correspondenceStartEmail',
      'correspondenceDeadlineEmail',
      'correspondenceTurnDigest',
    ]);

    const deadlineEmail = document.querySelector<HTMLInputElement>(
      'input[name="correspondenceDeadlineEmail"]',
    );
    if (!deadlineEmail) throw new Error('missing correspondence deadline email preference');
    deadlineEmail.checked = false;
    deadlineEmail.dispatchEvent(new Event('change', { bubbles: true }));
    await flushDom();

    expect(requests).toEqual([{ correspondenceDeadlineEmail: false }]);
    expect(deadlineEmail.checked).toBe(false);

    // The game-start email is a second, independent opt-out: muting the
    // deadline warning must not have muted it too.
    const startEmail = document.querySelector<HTMLInputElement>(
      'input[name="correspondenceStartEmail"]',
    );
    if (!startEmail) throw new Error('missing correspondence start email preference');
    expect(startEmail.checked).toBe(true);
    startEmail.checked = false;
    startEmail.dispatchEvent(new Event('change', { bubbles: true }));
    await flushDom();

    expect(requests).toEqual([
      { correspondenceDeadlineEmail: false },
      { correspondenceStartEmail: false },
    ]);
  });

  it('saves and reloads the direct-message email switch independently of the bell', async () => {
    window.history.replaceState(null, '', '/account/settings/notifications');
    const user = testUser('misty');
    const requests: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/auth/me') return jsonResponse({ user });
        if (url === '/api/account/preferences') {
          const body = JSON.parse(String(init?.body)) as Partial<TestUser['accountPreferences']>;
          requests.push(body);
          Object.assign(user.accountPreferences, body);
          return jsonResponse({ user });
        }
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );

    const notifications = await import('./notification-nav.js');
    const refresh = vi.spyOn(notifications, 'refreshNotifications').mockResolvedValue();
    const { accountPreferencesStorageKey } = await import('./account-preferences.js');
    const { mountAccountSettings } = await import('./account.js');
    const root = document.querySelector<HTMLElement>('#app') as HTMLElement;
    await mountAccountSettings(root);
    await flushDom();
    refresh.mockClear();

    const emailSelector = 'input[name="inboxEmail"]';
    let email = document.querySelector<HTMLInputElement>(emailSelector);
    const bell = document.querySelector<HTMLInputElement>('input[name="inboxBell"]');
    if (!email || !bell) throw new Error('missing direct-message notification switches');
    expect(email.checked).toBe(true);
    expect(email.getAttribute('aria-label')).toBe('Direct messages: Email');
    expect(bell.getAttribute('aria-label')).toBe('Direct messages: Bell');
    const row = email.closest('tr');
    expect(row?.querySelector('th')?.textContent).toBe('Direct messages');
    expect(row?.children[1].contains(bell)).toBe(true);
    expect(row?.children[2].contains(email)).toBe(true);

    email.checked = false;
    email.dispatchEvent(new Event('change', { bubbles: true }));
    await flushDom();
    expect(requests).toEqual([{ inboxEmail: false }]);
    expect(bell.checked).toBe(true);
    expect(refresh).not.toHaveBeenCalled();
    expect(
      JSON.parse(window.localStorage.getItem(accountPreferencesStorageKey) ?? '{}'),
    ).toMatchObject({ inboxEmail: false, inboxBell: true });

    await mountAccountSettings(root);
    await flushDom();
    refresh.mockClear();
    email = document.querySelector<HTMLInputElement>(emailSelector);
    if (!email) throw new Error('missing reloaded direct-message email switch');
    expect(email.checked).toBe(false);
    email.checked = true;
    email.dispatchEvent(new Event('change', { bubbles: true }));
    await flushDom();
    expect(requests).toEqual([{ inboxEmail: false }, { inboxEmail: true }]);
    expect(refresh).not.toHaveBeenCalled();

    const reloadedBell = document.querySelector<HTMLInputElement>('input[name="inboxBell"]');
    if (!reloadedBell) throw new Error('missing reloaded direct-message bell switch');
    reloadedBell.checked = false;
    reloadedBell.dispatchEvent(new Event('change', { bubbles: true }));
    await flushDom();
    expect(requests).toEqual([{ inboxEmail: false }, { inboxEmail: true }, { inboxBell: false }]);
    expect(email.checked).toBe(true);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('hydrates piece animation from the signed-in account', async () => {
    window.history.replaceState(null, '', '/account/settings/display');
    const user = testUser('misty');
    user.displayPreferences.pieceAnimation = 'slow';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/me') return jsonResponse({ user });
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );

    const { displayPreferenceStorageKey } = await import('./display-preferences.js');
    const { mountAccountSettings } = await import('./account.js');
    await mountAccountSettings(document.querySelector<HTMLElement>('#app') as HTMLElement);
    await flushDom();

    expect(document.querySelector<HTMLInputElement>('input[value="slow"]')?.checked).toBe(true);
    const stored = JSON.parse(window.localStorage.getItem(displayPreferenceStorageKey) ?? '{}') as {
      pieceAnimation?: string;
    };
    expect(stored.pieceAnimation).toBe('slow');
  });

  it('imports an existing local piece animation choice into a new account preference', async () => {
    window.history.replaceState(null, '', '/account/settings/display');
    const user = testUser('misty');
    user.displayPreferences = {};
    const requests: unknown[] = [];
    const { displayPreferenceStorageKey } = await import('./display-preferences.js');
    window.localStorage.setItem(
      displayPreferenceStorageKey,
      JSON.stringify({ pieceAnimation: 'fast' }),
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/auth/me') return jsonResponse({ user });
        if (url === '/api/account/display-preferences') {
          requests.push(JSON.parse(String(init?.body)) as unknown);
          return jsonResponse({
            user: { ...user, displayPreferences: { pieceAnimation: 'fast' } },
          });
        }
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );

    const { mountAccountSettings } = await import('./account.js');
    await mountAccountSettings(document.querySelector<HTMLElement>('#app') as HTMLElement);
    await flushDom();

    expect(requests).toEqual([{ pieceAnimation: 'fast' }]);
    expect(document.querySelector<HTMLInputElement>('input[value="fast"]')?.checked).toBe(true);
  });

  it('renders privacy as the supported messaging policy without profile hiding', async () => {
    window.history.replaceState(null, '', '/account/settings/privacy');
    const user = testUser('misty');
    const requests: Array<{ body: unknown; url: string }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/auth/me') return jsonResponse({ user });
        if (url === '/api/account/preferences') {
          requests.push({ url, body: JSON.parse(String(init?.body)) as unknown });
          return jsonResponse({ user: { ...user, dmPolicy: 'friends' } });
        }
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );

    const { mountAccountSettings } = await import('./account.js');

    await mountAccountSettings(document.querySelector<HTMLElement>('#app') as HTMLElement);
    await flushDom();

    expect(document.querySelector('.account-settings-rail-link.active')?.textContent).toBe(
      'Privacy',
    );
    expect(document.querySelector('h1')?.textContent).toBe('Privacy');
    expect(document.querySelector('[name="profileVisibility"]')).toBeNull();

    expect(document.querySelector<HTMLInputElement>('input[value="always"]')?.checked).toBe(true);
    const friends = document.querySelector<HTMLInputElement>('input[value="friends"]');
    if (!friends) throw new Error('missing friends messaging policy option');
    friends.checked = true;
    friends.dispatchEvent(new Event('change', { bubbles: true }));
    await flushDom();

    expect(requests).toEqual([{ url: '/api/account/preferences', body: { dmPolicy: 'friends' } }]);
    expect(document.querySelector('.account-preference-help')?.textContent).toBe(
      'Messaging preference saved.',
    );
  });

  it('separates username from email and sign-in settings', async () => {
    window.history.replaceState(null, '', '/account/settings/username');
    const user = testUser('misty');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/me') return jsonResponse({ user });
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );

    const { mountAccountSettings } = await import('./account.js');
    const root = document.querySelector<HTMLElement>('#app') as HTMLElement;
    await mountAccountSettings(root);
    await flushDom();

    expect(document.querySelector('h1')?.textContent).toBe('Change username');
    expect(document.querySelector('input[name="handle"]')).not.toBeNull();
    expect(document.querySelector('input[name="email"]')).toBeNull();

    window.history.replaceState(null, '', '/account/settings/account');
    await mountAccountSettings(root);
    await flushDom();

    expect(document.querySelector('h1')?.textContent).toBe('Email and sign-in');
    expect([...document.querySelectorAll('dd')].map((value) => value.textContent)).toEqual([
      'misty@example.com',
      'Verified',
    ]);
    expect(document.querySelector('input[name="email"]')).not.toBeNull();
    expect(
      document.querySelector<HTMLElement>('input[name="code"]')?.closest('label')?.hidden,
    ).toBe(true);
  });

  it('drops the next username change date once that date has passed', async () => {
    const { handleHelpText } = await import('./account.js');
    const changedAt = '2026-03-01T12:00:00Z';
    const changedMs = Date.parse(changedAt);
    const day = 24 * 60 * 60 * 1000;

    const waiting = handleHelpText({ handleChangedAt: changedAt }, 'en', changedMs + 10 * day);
    expect(waiting).toMatch(/^Used in your profile URL\. Next username change: .+\.$/);

    for (const nowMs of [changedMs + 30 * day, changedMs + 31 * day, changedMs + 400 * day]) {
      const open = handleHelpText({ handleChangedAt: changedAt }, 'en', nowMs);
      expect(open).toBe('Used in your profile URL. Later username changes are limited.');
      expect(open).not.toMatch(/Next username change/);
    }
  });

  it('changes the sign-in email only after confirming its code', async () => {
    window.history.replaceState(null, '', '/account/settings/account');
    const user = testUser('misty');
    const requests: Array<{ body: unknown; url: string }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/auth/me') return jsonResponse({ user });
        if (url === '/api/account/email/start') {
          requests.push({ url, body: JSON.parse(String(init?.body)) as unknown });
          return jsonResponse({ changeId: 'change-1', devCode: '12345678' }, 202);
        }
        if (url === '/api/account/email/confirm') {
          requests.push({ url, body: JSON.parse(String(init?.body)) as unknown });
          return jsonResponse({
            user: { ...user, email: 'new-misty@example.com', emailVerified: true },
          });
        }
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );

    const { mountAccountSettings } = await import('./account.js');
    await mountAccountSettings(document.querySelector<HTMLElement>('#app') as HTMLElement);
    await flushDom();

    const email = document.querySelector<HTMLInputElement>('input[name="email"]');
    const form = document.querySelector<HTMLFormElement>('.account-email-change-form');
    if (!email || !form) throw new Error('missing email change form');
    email.value = 'new-misty@example.com';
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flushDom();

    const code = document.querySelector<HTMLInputElement>('input[name="code"]');
    expect(code?.value).toBe('12345678');
    expect(code?.closest('label')?.hidden).toBe(false);
    expect([...document.querySelectorAll('dd')][0]?.textContent).toBe('misty@example.com');

    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flushDom();

    expect(requests).toEqual([
      { url: '/api/account/email/start', body: { email: 'new-misty@example.com', locale: 'en' } },
      {
        url: '/api/account/email/confirm',
        body: { changeId: 'change-1', code: '12345678' },
      },
    ]);
    expect([...document.querySelectorAll('dd')][0]?.textContent).toBe('new-misty@example.com');
    expect(document.querySelector('.account-status')?.textContent).toContain('Email changed.');
  });

  it('lists active sessions and signs out another device', async () => {
    window.history.replaceState(null, '', '/account/settings/security');
    const user = testUser('misty');
    const requests: Array<{ method: string; url: string }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/auth/me') return jsonResponse({ user });
        if (url === '/api/account/sessions' && !init?.method) {
          return jsonResponse({
            sessions: [
              {
                id: 'session-current',
                createdAt: '2026-07-11T12:00:00.000Z',
                lastSeenAt: '2026-07-11T12:05:00.000Z',
                expiresAt: '2026-08-10T12:00:00.000Z',
                userAgent:
                  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/138.0 Safari/537.36',
                current: true,
              },
              {
                id: 'session-other',
                createdAt: '2026-07-10T12:00:00.000Z',
                lastSeenAt: '2026-07-10T13:00:00.000Z',
                expiresAt: '2026-08-09T12:00:00.000Z',
                userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Firefox/140.0',
                current: false,
              },
            ],
          });
        }
        if (url === '/api/account/sessions/session-other' && init?.method === 'DELETE') {
          requests.push({ method: init.method, url });
          return jsonResponse({ revoked: true });
        }
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );

    const { mountAccountSettings } = await import('./account.js');
    await mountAccountSettings(document.querySelector<HTMLElement>('#app') as HTMLElement);
    await flushDom();

    expect(document.querySelector('h1')?.textContent).toBe('Security');
    expect(
      [...document.querySelectorAll('.account-session-details strong')].map(
        (device) => device.textContent,
      ),
    ).toEqual(['Chrome · Mac', 'Firefox · Windows']);
    expect(document.querySelector('.account-session-current')?.textContent).toBe('Current session');
    expect(document.querySelector('.account-session-revoke-others')).not.toBeNull();

    document.querySelector<HTMLButtonElement>('.account-session-revoke')?.click();
    await flushDom();

    expect(requests).toEqual([{ method: 'DELETE', url: '/api/account/sessions/session-other' }]);
    expect(document.querySelector('[data-session-id="session-other"]')).toBeNull();
    expect(
      document.querySelector<HTMLButtonElement>('.account-session-revoke-others')?.hidden,
    ).toBe(true);
  });

  it('closes the account only after acknowledgement and email confirmation', async () => {
    window.history.replaceState(null, '', '/account/settings/close');
    const user = testUser('misty');
    const requests: Array<{ body: unknown; url: string }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/auth/me') return jsonResponse({ user });
        if (url === '/api/account/closure/start') {
          requests.push({ url, body: JSON.parse(String(init?.body)) as unknown });
          return jsonResponse({ closureId: 'closure-1', devCode: '87654321' }, 202);
        }
        if (url === '/api/account/closure/confirm') {
          requests.push({ url, body: JSON.parse(String(init?.body)) as unknown });
          return jsonResponse({ closed: true });
        }
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );

    const { mountAccountSettings } = await import('./account.js');
    await mountAccountSettings(document.querySelector<HTMLElement>('#app') as HTMLElement);
    await flushDom();

    expect(document.querySelector('h1')?.textContent).toBe('Close account');
    const acknowledgement = document.querySelector<HTMLInputElement>(
      '.account-close-acknowledgement input',
    );
    const form = document.querySelector<HTMLFormElement>('.account-close-form');
    if (!acknowledgement || !form) throw new Error('missing close account form');
    acknowledgement.checked = true;
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flushDom();

    const code = document.querySelector<HTMLInputElement>('input[name="code"]');
    expect(code?.value).toBe('87654321');
    expect(code?.closest('label')?.hidden).toBe(false);

    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flushDom();

    expect(requests).toEqual([
      { url: '/api/account/closure/start', body: { locale: 'en' } },
      {
        url: '/api/account/closure/confirm',
        body: { closureId: 'closure-1', code: '87654321' },
      },
    ]);
    expect(document.querySelector('.account-close-complete')?.textContent).toContain(
      'account has been closed',
    );
  });

  it('edits public profile details from the settings landing', async () => {
    window.history.replaceState(null, '', '/account/settings');
    const user = testUser('misty');
    const requests: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/auth/me') return jsonResponse({ user });
        if (url === '/api/account/public-profile') {
          requests.push(JSON.parse(String(init?.body)) as unknown);
          return jsonResponse({
            user: {
              ...user,
              bio: 'Xiangqi learner',
              location: 'Taipei',
              profileLinks: ['https://example.com/xiangqi'],
            },
          });
        }
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );

    const { mountAccountSettings } = await import('./account.js');
    await mountAccountSettings(document.querySelector<HTMLElement>('#app') as HTMLElement);
    await flushDom();

    expect(document.querySelector('h1')?.textContent).toBe('Edit profile');
    expect(
      document.querySelector('.account-public-profile-form a[href="/verify-title"]')?.textContent,
    ).toBe('Title verification');
    const bio = document.querySelector<HTMLTextAreaElement>('textarea[name="bio"]');
    const location = document.querySelector<HTMLInputElement>('input[name="location"]');
    const links = document.querySelector<HTMLTextAreaElement>('textarea[name="profileLinks"]');
    if (!bio || !location || !links) throw new Error('missing public profile fields');
    bio.value = 'Xiangqi learner';
    location.value = 'Taipei';
    links.value = 'https://example.com/xiangqi';
    document
      .querySelector<HTMLFormElement>('.account-public-profile-form')
      ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flushDom();

    expect(requests).toEqual([
      {
        bio: 'Xiangqi learner',
        location: 'Taipei',
        profileLinks: ['https://example.com/xiangqi'],
        // Untouched picker sends the account's current flair (none here), not
        // an omitted key: the server keeps the existing flair when the field is
        // absent, so an absent key would silently mean "leave it" rather than
        // "the user cleared it".
        flair: null,
      },
    ]);
    expect(document.querySelector('.account-status')?.textContent).toBe('Public profile saved.');
  });

  it('sends the flair the user picked, and clears it again on No flair', async () => {
    window.history.replaceState(null, '', '/account/settings');
    const user = testUser('misty');
    const requests: { flair?: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/auth/me') return jsonResponse({ user });
        if (url === '/api/account/public-profile') {
          const body = JSON.parse(String(init?.body)) as { flair?: unknown };
          requests.push(body);
          return jsonResponse({ user: { ...user, flair: body.flair ?? null } });
        }
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );

    const { mountAccountSettings } = await import('./account.js');
    await mountAccountSettings(document.querySelector<HTMLElement>('#app') as HTMLElement);
    await flushDom();

    const submit = () =>
      document
        .querySelector<HTMLFormElement>('.account-public-profile-form')
        ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

    const cannon = document.querySelector<HTMLInputElement>(
      'input[name="flair"][value="piece-red-cannon"]',
    );
    if (!cannon) throw new Error('missing flair option');
    cannon.checked = true;
    submit();
    await flushDom();

    const none = document.querySelector<HTMLInputElement>('input[name="flair"][value=""]');
    if (!none) throw new Error('missing no-flair option');
    none.checked = true;
    cannon.checked = false;
    submit();
    await flushDom();

    expect(requests.map((request) => request.flair)).toEqual(['piece-red-cannon', null]);
  });

  async function mountFlairPicker(
    flair: string | null,
    requests: { flair?: unknown }[] = [],
  ): Promise<void> {
    const user = { ...testUser('misty'), flair };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/auth/me') return jsonResponse({ user });
        if (url === '/api/account/public-profile') {
          const body = JSON.parse(String(init?.body)) as { flair?: unknown };
          requests.push(body);
          return jsonResponse({ user: { ...user, flair: body.flair ?? null } });
        }
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );
    const { mountAccountSettings } = await import('./account.js');
    await mountAccountSettings(document.querySelector<HTMLElement>('#app') as HTMLElement);
    await flushDom();
  }

  const flairTab = (id: string) =>
    document.querySelector<HTMLButtonElement>(`.account-flair-tab[data-flair-tab="${id}"]`);
  const flairPanel = (id: string) =>
    document.querySelector<HTMLElement>(`.account-flair-panel[data-flair-panel="${id}"]`);
  const flairSet = (id: string) =>
    document.querySelector<HTMLElement>(`[data-flair-group="${id}"]`);
  const selectedFlairTab = () =>
    document.querySelector<HTMLElement>('.account-flair-tab[aria-selected="true"]')?.dataset
      .flairTab;
  const visibleFlairPanels = () =>
    Array.from(document.querySelectorAll<HTMLElement>('.account-flair-panel'))
      .filter((panel) => !panel.hidden)
      .map((panel) => panel.dataset.flairPanel);

  it('puts the families behind Zodiac, Variants and Pieces tabs, one panel at a time', async () => {
    window.history.replaceState(null, '', '/account/settings');
    await mountFlairPicker('piece-lacquer-red-chariot');

    const tablist = document.querySelector('.account-flair-field [role="tablist"]');
    const tabs = Array.from(tablist?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? []);
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Zodiac', 'Variants', 'Pieces']);
    for (const tab of tabs) {
      expect(tab.type).toBe('button');
      const panel = document.getElementById(tab.getAttribute('aria-controls') ?? '');
      expect(panel?.getAttribute('role')).toBe('tabpanel');
      expect(panel?.getAttribute('aria-labelledby')).toBe(tab.id);
    }
    // "No flair" stays ahead of the tabs, outside every panel.
    const none = document.querySelector<HTMLInputElement>('input[name="flair"][value=""]');
    expect(none?.closest('.account-flair-panel')).toBeNull();
    expect(
      none && tablist && none.compareDocumentPosition(tablist) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    // Opens on the tab and set holding the current flair.
    expect(selectedFlairTab()).toBe('pieces');
    expect(flairTab('pieces')?.tabIndex).toBe(0);
    expect(flairTab('zodiac')?.tabIndex).toBe(-1);
    expect(visibleFlairPanels()).toEqual(['pieces']);
    const select = document.querySelector<HTMLSelectElement>('.account-flair-set-select');
    expect(select?.value).toBe('xiangqi-lacquer');
    const setNames = Array.from(select?.options ?? []).map((option) => option.textContent);
    expect(setNames.slice(0, 2)).toEqual(['Xiangqi: International', 'Xiangqi: Traditional']);
    expect(setNames.slice(-2)).toEqual(['Jungle Chess', 'Chess']);
    expect(flairSet('xiangqi-lacquer')?.hidden).toBe(false);
    expect(flairSet('xiangqi-international')?.hidden).toBe(true);
    expect(
      document.querySelector<HTMLInputElement>(
        'input[name="flair"][value="piece-lacquer-red-chariot"]',
      )?.checked,
    ).toBe(true);

    const lacquer = flairSet('xiangqi-lacquer');
    expect(lacquer?.getAttribute('aria-label')).toBe('Xiangqi: Lacquer');
    expect(lacquer?.querySelectorAll('input[name="flair"]')).toHaveLength(14);
    // 7 cells fit a phone; the 8-wide Jungle rows fold in half there.
    expect(lacquer?.style.getPropertyValue('--flair-per-row-narrow')).toBe('');
    const jungle = flairSet('jungle');
    expect(jungle?.style.getPropertyValue('--flair-per-row')).toBe('8');
    expect(jungle?.style.getPropertyValue('--flair-per-row-narrow')).toBe('4');

    // The set selector shows one set's pieces at a time.
    if (!select) throw new Error('missing set selector');
    select.value = 'chess';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(flairSet('chess')?.hidden).toBe(false);
    expect(flairSet('xiangqi-lacquer')?.hidden).toBe(true);
    const visibleSets = Array.from(
      flairPanel('pieces')?.querySelectorAll<HTMLElement>('[data-flair-group]') ?? [],
    ).filter((grid) => !grid.hidden);
    expect(visibleSets.map((grid) => grid.dataset.flairGroup)).toEqual(['chess']);

    // A tab click shows its panel and hides the rest.
    flairTab('variants')?.click();
    expect(selectedFlairTab()).toBe('variants');
    expect(visibleFlairPanels()).toEqual(['variants']);
  });

  it.each([
    [null, 'zodiac', 'xiangqi-international'],
    ['zodiac-dragon', 'zodiac', 'xiangqi-international'],
    ['variant-ffq-banqi', 'variants', 'xiangqi-international'],
    ['jungle-red-elephant', 'pieces', 'jungle'],
    ['chess-white-knight', 'pieces', 'chess'],
  ])('with flair %s, opens on the %s tab (piece set %s)', async (flair, tab, set) => {
    window.history.replaceState(null, '', '/account/settings');
    await mountFlairPicker(flair);
    expect(selectedFlairTab()).toBe(tab);
    expect(visibleFlairPanels()).toEqual([tab]);
    expect(document.querySelector<HTMLSelectElement>('.account-flair-set-select')?.value).toBe(set);
    if (flair) {
      expect(
        document.querySelector<HTMLInputElement>(`input[name="flair"][value="${flair}"]`)?.checked,
      ).toBe(true);
    }
  });

  it('offers the launched variants in shelf order and no retired one (#1334)', async () => {
    window.history.replaceState(null, '', '/account/settings');
    await mountFlairPicker(null);
    const offered = Array.from(
      flairPanel('variants')?.querySelectorAll<HTMLInputElement>('input[name="flair"]') ?? [],
    ).map((input) => input.value);
    const { flairPickerGroups, flairOfferedInPicker } = await import('./flair.js');
    const variantKeys = flairPickerGroups('en')
      .filter((group) => offered.some((key) => group.keys.includes(key as never)))
      .flatMap((group) => group.keys);
    // The offered row is the allowlist's own order (canonicalVariantOrderIndex)
    // minus what the picker withholds.
    expect(offered).toEqual(variantKeys.filter((key) => flairOfferedInPicker(key)));
    for (const key of [
      'variant-ffq-banqi',
      'variant-three-kingdoms-banqi',
      'variant-xiangqi-mahjong',
    ]) {
      expect(offered, key).toContain(key);
    }
    expect(offered.indexOf('variant-xiangqi')).toBeLessThan(offered.indexOf('variant-ffq-banqi'));
    for (const key of ['variant-atomic-xiangqi', 'variant-fortress-xiangqi']) {
      expect(offered, key).not.toContain(key);
    }
  });

  it('keeps a stored retired variant flair selected, and submits it unchanged (#1334)', async () => {
    window.history.replaceState(null, '', '/account/settings');
    const requests: { flair?: unknown }[] = [];
    await mountFlairPicker('variant-atomic-xiangqi', requests);
    expect(selectedFlairTab()).toBe('variants');
    const atomic = document.querySelector<HTMLInputElement>(
      'input[name="flair"][value="variant-atomic-xiangqi"]',
    );
    expect(atomic?.checked).toBe(true);
    // The other retired variant is still withheld.
    expect(
      document.querySelector('input[name="flair"][value="variant-fortress-xiangqi"]'),
    ).toBeNull();
    document
      .querySelector<HTMLFormElement>('.account-public-profile-form')
      ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flushDom();
    expect(requests.map((request) => request.flair)).toEqual(['variant-atomic-xiangqi']);
  });

  it('moves between tabs with the arrow, Home and End keys', async () => {
    window.history.replaceState(null, '', '/account/settings');
    await mountFlairPicker(null);
    const press = (target: HTMLElement | null, key: string) =>
      target?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

    press(flairTab('zodiac'), 'ArrowRight');
    expect(selectedFlairTab()).toBe('variants');
    expect(document.activeElement).toBe(flairTab('variants'));
    press(flairTab('variants'), 'ArrowRight');
    press(flairTab('pieces'), 'ArrowRight');
    expect(selectedFlairTab()).toBe('zodiac');
    press(flairTab('zodiac'), 'ArrowLeft');
    expect(selectedFlairTab()).toBe('pieces');
    expect(visibleFlairPanels()).toEqual(['pieces']);
    press(flairTab('pieces'), 'Home');
    expect(selectedFlairTab()).toBe('zodiac');
    press(flairTab('zodiac'), 'End');
    expect(selectedFlairTab()).toBe('pieces');
    expect(document.activeElement).toBe(flairTab('pieces'));
  });

  it('keeps hidden panels in the form, so a choice in another tab still submits', async () => {
    window.history.replaceState(null, '', '/account/settings');
    const requests: { flair?: unknown }[] = [];
    await mountFlairPicker('piece-lacquer-red-chariot', requests);
    const form = document.querySelector<HTMLFormElement>('.account-public-profile-form');
    if (!form) throw new Error('missing public profile form');

    // Every flair is a radio in the form, whatever is on show.
    const radios = form.querySelectorAll<HTMLInputElement>('input[type="radio"][name="flair"]');
    expect(radios.length).toBe(document.querySelectorAll('input[name="flair"]').length);
    expect(radios.length).toBeGreaterThan(100);

    // Pick in the (hidden) chess set, then move to another tab before saving.
    const knight = form.querySelector<HTMLInputElement>(
      'input[name="flair"][value="chess-white-knight"]',
    );
    if (!knight) throw new Error('missing chess flair option');
    expect(knight.closest<HTMLElement>('[data-flair-group]')?.hidden).toBe(true);
    knight.checked = true;
    knight.dispatchEvent(new Event('change', { bubbles: true }));
    flairTab('zodiac')?.click();
    expect(knight.closest<HTMLElement>('.account-flair-panel')?.hidden).toBe(true);
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flushDom();

    expect(requests.map((request) => request.flair)).toEqual(['chess-white-knight']);
    // One radio name across every tab and set, so picking in one clears the others.
    expect(document.querySelectorAll('input[name="flair"]:checked')).toHaveLength(1);
    // The preview followed the pick into the hidden set (a square chess piece).
    expect(
      document.querySelector<HTMLElement>('.account-flair-preview-avatar')?.dataset.avatarKind,
    ).toBe('flair');
  });

  it('scrolls to #flair, leads with the zodiac, and previews your avatar', async () => {
    window.history.replaceState(null, '', '/account/settings#flair');
    const user = { ...testUser('misty'), flair: 'piece-lacquer-red-chariot' };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/me') return jsonResponse({ user });
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );
    const scrolled: Element[] = [];
    const originalScroll = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };

    const { mountAccountSettings } = await import('./account.js');
    try {
      await mountAccountSettings(document.querySelector<HTMLElement>('#app') as HTMLElement);
      await flushDom();
    } finally {
      Element.prototype.scrollIntoView = originalScroll;
    }

    const field = document.getElementById('flair');
    expect(field?.classList.contains('account-flair-field')).toBe(true);
    // A link to #flair lands on the picker; the page draws late, so it scrolls itself.
    expect(scrolled).toContain(field);

    // The zodiac radios come straight after "No flair", in the traditional order.
    const values = Array.from(
      document.querySelectorAll<HTMLInputElement>('input[name="flair"]'),
    ).map((input) => input.value);
    expect(values.slice(0, 4)).toEqual(['', 'zodiac-rat', 'zodiac-ox', 'zodiac-tiger']);
    expect(
      document.querySelector('input[name="flair"][value="zodiac-dragon"]')?.closest('label')
        ?.textContent,
    ).toBe('Dragon');

    const preview = document.querySelector<HTMLElement>('.account-flair-preview-avatar');
    expect(preview?.style.getPropertyValue('--player-avatar-size')).toBe('64px');
    expect(preview?.dataset.avatarKind).toBe('piece');
    expect(document.querySelector('.account-flair-preview-handle')?.textContent).toBe('@misty');

    const dragon = document.querySelector<HTMLInputElement>(
      'input[name="flair"][value="zodiac-dragon"]',
    );
    if (!dragon) throw new Error('missing zodiac option');
    dragon.checked = true;
    dragon.dispatchEvent(new Event('change', { bubbles: true }));
    expect(preview?.dataset.avatarKind).toBe('zodiac');
    expect(preview?.querySelector('img')?.getAttribute('src')).toBe(
      '/flair/zodiac/zodiac-dragon.webp?v=1',
    );

    const none = document.querySelector<HTMLInputElement>('input[name="flair"][value=""]');
    if (!none) throw new Error('missing no-flair option');
    none.checked = true;
    none.dispatchEvent(new Event('change', { bubbles: true }));
    expect(preview?.dataset.avatarKind).toBe('letter');
  });

  it.each([
    [999, null],
    [1000, 1000],
    [23_456, 23_000],
    [23_999.5, 23_000],
    [Number.NaN, null],
    ['23456', null],
    [undefined, null],
  ])('#1449 rounds the offer games count %s down to the thousand', async (total, floor) => {
    const { offerGamesFloor } = await import('./account.js');
    expect(offerGamesFloor(total)).toBe(floor);
  });

  it.each(['login', 'register'])(
    '#1449 /account?tab=%s shows the offer: form first, then the pitch',
    async (tab) => {
      window.history.replaceState(null, '', `/account?tab=${tab}`);
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url === '/api/auth/me') return jsonResponse({ user: null });
          throw new Error(`unexpected fetch: ${url}`);
        }),
      );
      const { mountAccount } = await import('./account.js');
      await mountAccount(document.querySelector<HTMLElement>('#app') as HTMLElement);
      await flushDom();

      const panel = document.querySelector<HTMLElement>('.account-auth-panel.account-auth-offer')!;
      expect(panel).not.toBeNull();
      expect(panel.dataset.entryPoint).toBe(tab);
      // One DOM in reading order: the form comes before the pitch, so the email
      // field is the first thing on a phone; CSS puts the pitch on the left at 900px.
      const main = panel.querySelector('.account-auth-offer-main')!;
      const pitch = panel.querySelector('.account-auth-offer-pitch')!;
      expect([...panel.children]).toEqual([main, pitch]);
      expect(main.querySelector('form.account-form')).not.toBeNull();
      expect(document.querySelector('h1')?.textContent).toBe('Join Mistboard, free');
      expect(document.querySelector('.account-eyebrow')).toBeNull();
      const wide = (selector: string) =>
        document.querySelector(`${selector} .account-auth-offer-wide`)?.textContent;
      const narrow = (selector: string) =>
        document.querySelector(`${selector} .account-auth-offer-narrow`)?.textContent;
      expect(wide('.account-copy')).toBe(
        "Enter your email and we'll send you a code. No password.",
      );
      expect(narrow('.account-copy')).toBe(
        'Engine review of your games, every game saved, and your progress tracked.',
      );
      expect(wide('.account-auth-field-help')).toBe(
        'Already have an account? The same code signs you in.',
      );
      expect(narrow('.account-auth-field-help')).toBe(
        "We'll email you a code. No password. Have an account? The same code signs you in.",
      );
      expect(document.querySelector('.account-auth-field-help')?.textContent).not.toMatch(/8/);
      expect(document.querySelector('.account-auth-new-account')).toBeNull();
      expect(document.querySelector('#account-auth-email-help')).toBe(
        document.querySelector('.account-auth-field-help'),
      );

      expect(pitch.getAttribute('aria-labelledby')).toBe('account-auth-offer-title');
      expect(pitch.querySelector('#account-auth-offer-title')?.textContent).toBe(
        'Get better with every game.',
      );
      expect(pitch.querySelector('.account-auth-offer-lede')?.textContent).toBe(
        'A free account keeps your games and helps you learn from them.',
      );
      expect(
        [...pitch.querySelectorAll('.account-auth-offer-row')].map((row) => [
          row.querySelector('strong')?.textContent,
          row.querySelector('.account-auth-offer-row-copy')?.textContent,
        ]),
      ).toEqual([
        [
          'See where every game turned',
          'Ask the engine to review any game you finish. It marks the mistakes and shows the better move.',
        ],
        [
          'Keep every game',
          'Your games are saved to your profile, ready to replay, study or share.',
        ],
        [
          'Track your progress',
          'A puzzle rating, bot ladder wins that stay won, and a rating when you play people.',
        ],
      ]);
      expect(pitch.querySelector('.account-auth-offer-also')?.textContent).toBe(
        "Also with an account: your own studies, chat and the forum, challenges to friends, and an email when it's your move in a slow game.",
      );
      const markers = [...pitch.querySelectorAll('.account-auth-offer-marker')];
      expect(markers.length).toBeGreaterThanOrEqual(3);
      expect(markers.length).toBeLessThanOrEqual(6);
      // The first four show at 900px and up; the rest only in the phone's block.
      markers.forEach((marker, index) => {
        expect(marker.classList.contains('account-auth-offer-marker-narrow')).toBe(index >= 4);
      });
      // No count from a failed read.
      expect(pitch.querySelector<HTMLElement>('.account-auth-offer-count')?.hidden).toBe(true);
    },
  );

  it('#1449 shows the live games count, rounded down, from /api/live-stats', async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/auth/me') return jsonResponse({ user: null });
      if (url === '/api/live-stats') return jsonResponse({ totalCompletedGames: 23_456 });
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetch);
    const { mountAccount } = await import('./account.js');
    await mountAccount(document.querySelector<HTMLElement>('#app') as HTMLElement);
    await flushDom();
    const count = document.querySelector<HTMLElement>('.account-auth-offer-count')!;
    expect(count.hidden).toBe(false);
    expect(count.textContent).toBe('23,000+ games played on Mistboard');
    expect(count.querySelector('strong')?.textContent).toBe('23,000+ games');
    expect(fetch.mock.calls.filter(([url]) => String(url) === '/api/live-stats')).toHaveLength(1);
  });

  it('#1449 localizes the games count in zh-Hans', async () => {
    window.history.replaceState(null, '', '/zh-hans/account');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/me') return jsonResponse({ user: null });
        if (url === '/api/live-stats') return jsonResponse({ totalCompletedGames: 23_456 });
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );
    const { mountAccount } = await import('./account.js');
    await mountAccount(document.querySelector<HTMLElement>('#app') as HTMLElement);
    await flushDom();
    expect(document.querySelector('h1')?.textContent).toBe('免费加入 Mistboard');
    expect(document.querySelector('.account-auth-offer-count')?.textContent).toBe(
      'Mistboard 上已下完 23,000+ 局',
    );
  });

  it('#1449 hides the games count under a thousand', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/me') return jsonResponse({ user: null });
        if (url === '/api/live-stats') return jsonResponse({ totalCompletedGames: 940 });
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );
    const { mountAccount } = await import('./account.js');
    await mountAccount(document.querySelector<HTMLElement>('#app') as HTMLElement);
    await flushDom();
    const count = document.querySelector<HTMLElement>('.account-auth-offer-count')!;
    expect(count.hidden).toBe(true);
    expect(count.textContent).toBe('');
  });

  it.each([
    ['login', undefined, { device_class: 'desktop', layout: 'wide' }],
    ['register', undefined, { device_class: 'desktop', layout: 'wide' }],
    ['login', 'phone', { device_class: 'phone', layout: 'narrow' }],
  ] as const)(
    '#1449 tracks the first email focus once per page view (%s, %s)',
    async (tab, device, expected) => {
      window.history.replaceState(null, '', `/account?tab=${tab}`);
      if (device === 'phone') {
        vi.stubGlobal(
          'matchMedia',
          vi.fn((query: string) => ({
            matches: query === '(pointer: coarse)',
            media: query,
            addEventListener: () => {},
            removeEventListener: () => {},
          })),
        );
        vi.stubGlobal('screen', { width: 390, height: 844 });
      }
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => jsonResponse({ user: null })),
      );
      const analytics = await import('./analytics.js');
      const track = vi.spyOn(analytics, 'track');
      const { mountAccount } = await import('./account.js');
      await mountAccount(document.querySelector<HTMLElement>('#app') as HTMLElement);
      await flushDom();
      const focusEvents = () =>
        track.mock.calls.filter(([event]) => event === 'auth_email_focused');
      expect(focusEvents()).toEqual([]);
      const email = document.querySelector<HTMLInputElement>('input[name="email"]')!;
      email.dispatchEvent(new FocusEvent('focus'));
      email.dispatchEvent(new FocusEvent('blur'));
      email.dispatchEvent(new FocusEvent('focus'));
      email.focus();
      expect(focusEvents()).toEqual([
        ['auth_email_focused', { tab, ...expected, source: 'account' }],
      ]);
    },
  );

  it('#1449 keeps the plain sign-in on signed-out settings: no offer, no count read', async () => {
    window.history.replaceState(null, '', '/account/settings/privacy');
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/auth/me') return jsonResponse({ user: null });
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetch);
    const analytics = await import('./analytics.js');
    const track = vi.spyOn(analytics, 'track');
    const { mountAccountSettings } = await import('./account.js');
    await mountAccountSettings(document.querySelector<HTMLElement>('#app') as HTMLElement);
    await flushDom();
    expect(document.querySelector('.account-auth-offer')).toBeNull();
    expect(document.querySelector('.account-auth-offer-pitch')).toBeNull();
    expect(document.querySelector('.account-auth-field-help')?.textContent).toContain('8');
    expect(document.querySelector('.account-auth-new-account')).not.toBeNull();
    document.querySelector<HTMLInputElement>('input[name="email"]')?.focus();
    expect(track.mock.calls.some(([event]) => event === 'auth_email_focused')).toBe(false);
    expect(fetch.mock.calls.map(([url]) => String(url))).not.toContain('/api/live-stats');
  });

  it('#1449 switches the offer to two panels at the same 900px the event reports', async () => {
    const { AUTH_OFFER_WIDE_MIN_PX } = await import('./account.js');
    expect(AUTH_OFFER_WIDE_MIN_PX).toBe(900);
    const css = readFileSync(join(__dirname, 'account-profile.css'), 'utf8');
    const wideAt = css.indexOf(`@media (min-width: ${AUTH_OFFER_WIDE_MIN_PX}px)`);
    expect(wideAt).toBeGreaterThan(-1);
    const wide = css.slice(wideAt);
    expect(wide).toMatch(
      /\.account-auth-panel\.account-auth-offer\s*\{[^}]*grid-template-areas:\s*["']pitch main["']/,
    );
    expect(wide).toMatch(/\.account-auth-offer-narrow\s*\{[^}]*display:\s*none/);
    // Below 900px the pitch follows the form and the wide copy stays hidden.
    const narrow = css.slice(0, wideAt);
    expect(narrow).toMatch(/\.account-auth-offer-wide\s*\{[^}]*display:\s*none/);
    expect(narrow).not.toMatch(/grid-template-areas:\s*["']pitch main["']/);
  });
});

function submitAccountForm(): void {
  const form = document.querySelector<HTMLFormElement>('form.account-form');
  if (!form) throw new Error('missing account form');
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

function testUser(handle: string): TestUser {
  return {
    id: `user-${handle}`,
    email: `${handle}@example.com`,
    emailVerified: true,
    handle,
    handleChangedAt: null,
    displayName: handle,
    displayNameChangedAt: null,
    bio: '',
    location: '',
    profileLinks: [],
    displayPreferences: { pieceAnimation: 'normal' },
    accountPreferences: {
      clockTenths: 'low-time',
      lowTimeSound: true,
      premoves: true,
      confirmGameActions: true,
      inboxBell: true,
      inboxEmail: true,
      correspondenceBell: true,
      correspondenceDeadlineEmail: true,
    },
    accountRole: 'player',
    locale: null,
    dmPolicy: 'always',
  };
}

function jsonResponse(data: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  } as Response;
}

function authStartData(loginId: string, devCode?: string): Record<string, string> {
  const now = Date.now();
  return {
    loginId,
    ...(devCode ? { devCode } : {}),
    expiresAt: new Date(now + 10 * 60_000).toISOString(),
    resendAvailableAt: new Date(now + 30_000).toISOString(),
  };
}

async function flushDom(): Promise<void> {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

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
