import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The real /account form in the dialog (#1321): the funnel still names its
// entry point, a success hands back the user with no navigation, and a cancel
// leaves the page as it was.

const user = {
  id: 'user-inline',
  email: 'inline@example.com',
  emailVerified: true,
  handle: 'inline',
  handleChangedAt: null,
  displayName: 'inline',
  displayNameChangedAt: null,
  bio: '',
  location: '',
  profileLinks: [],
  displayPreferences: {},
  accountPreferences: {
    clockTenths: 'low-time',
    lowTimeSound: true,
    premoves: true,
    confirmGameActions: false,
    inboxBell: true,
    inboxEmail: false,
    correspondenceBell: true,
    correspondenceDeadlineEmail: true,
  },
  profileVisibility: 'public',
  accountRole: 'player',
  locale: null,
  dmPolicy: 'friends',
};

function jsonResponse(data: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => data } as Response;
}

function stubAuthFetch(isNewUser = false): ReturnType<typeof vi.fn> {
  const now = Date.now();
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/auth/email/start')
      return jsonResponse(
        {
          loginId: 'login-inline',
          devCode: '12345678',
          expiresAt: new Date(now + 10 * 60_000).toISOString(),
          resendAvailableAt: new Date(now + 30_000).toISOString(),
        },
        202,
      );
    if (url === '/api/auth/email/confirm') return jsonResponse({ user, isNewUser });
    return jsonResponse({});
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => {
      values.delete(key);
    },
    setItem: (key, value) => {
      values.set(key, String(value));
    },
  };
}

async function flushDom(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

function submitForm(): void {
  const form = document.querySelector<HTMLFormElement>('.inline-sign-in-dialog form.account-form');
  if (!form) throw new Error('missing inline form');
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

async function openedDialog(): Promise<HTMLElement> {
  await vi.waitFor(() =>
    expect(document.querySelector('.inline-sign-in-dialog input[name="email"]')).not.toBeNull(),
  );
  return document.querySelector<HTMLElement>('.inline-sign-in-dialog')!;
}

describe('inline sign-in', () => {
  beforeEach(() => {
    vi.resetModules();
    Object.defineProperty(window, 'localStorage', { configurable: true, value: memoryStorage() });
    window.sessionStorage.clear();
    window.history.replaceState(null, '', '/game/xiangqi/room-1');
    document.body.innerHTML = '';
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('signs in over the page, names its entry point and never navigates', async () => {
    stubAuthFetch();
    const analytics = await import('./analytics.js');
    const track = vi.spyOn(analytics, 'track');
    const { openInlineSignIn } = await import('./inline-sign-in.js');
    const onSignedIn = vi.fn();
    const onCancel = vi.fn();
    openInlineSignIn({
      source: 'post-game',
      fallbackHref: '/account?tab=login',
      onSignedIn,
      onCancel,
    });
    const dialog = await openedDialog();
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.getAttribute('aria-labelledby')).toBe('inline-sign-in-title');
    expect(document.activeElement).toBe(dialog.querySelector('input[name="email"]'));

    dialog.querySelector<HTMLInputElement>('input[name="email"]')!.value = 'inline@example.com';
    submitForm();
    await flushDom();
    submitForm();
    await flushDom();

    expect(onSignedIn).toHaveBeenCalledWith(expect.objectContaining({ id: 'user-inline' }));
    expect(onCancel).not.toHaveBeenCalled();
    expect(document.querySelector('.inline-sign-in-overlay')).toBeNull();
    expect(window.location.pathname).toBe('/game/xiangqi/room-1');
    const { isLikelySignedIn } = await import('./signed-in-state.js');
    expect(isLikelySignedIn()).toBe(true);
    expect(
      track.mock.calls.filter(([event]) =>
        ['auth_opened', 'auth_code_sent', 'auth_signed_in'].includes(event),
      ),
    ).toEqual([
      ['auth_opened', { source: 'post-game', path: '/game/:id/:id', inline: true }],
      ['auth_code_sent', { source: 'post-game', inline: true }],
      ['auth_signed_in', { source: 'post-game', is_new_account: false, inline: true }],
    ]);
  });

  it('cancels on Escape without reaching the dialog underneath, and refocuses the opener', async () => {
    stubAuthFetch();
    const { openInlineSignIn } = await import('./inline-sign-in.js');
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    const underneath = vi.fn();
    document.addEventListener('keydown', underneath);
    const onSignedIn = vi.fn();
    const onCancel = vi.fn();
    openInlineSignIn({ source: 'rated-toggle', fallbackHref: '/account', onSignedIn, onCancel });
    await openedDialog();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onSignedIn).not.toHaveBeenCalled();
    expect(document.querySelector('.inline-sign-in-overlay')).toBeNull();
    expect(document.activeElement).toBe(opener);
    // The second Escape came after the dialog closed and reaches the page again.
    expect(underneath).toHaveBeenCalledTimes(1);
    document.removeEventListener('keydown', underneath);
  });

  it('cancels from the close button and from a click outside the form', async () => {
    stubAuthFetch();
    const { openInlineSignIn } = await import('./inline-sign-in.js');
    const onCancel = vi.fn();
    openInlineSignIn({
      source: 'correspondence',
      fallbackHref: '/account',
      onSignedIn: vi.fn(),
      onCancel,
    });
    await openedDialog();
    document.querySelector<HTMLButtonElement>('.inline-sign-in-close')!.click();
    expect(onCancel).toHaveBeenCalledTimes(1);

    openInlineSignIn({
      source: 'correspondence',
      fallbackHref: '/account',
      onSignedIn: vi.fn(),
      onCancel,
    });
    await openedDialog();
    document.querySelector<HTMLElement>('.inline-sign-in-dialog')!.click();
    expect(onCancel).toHaveBeenCalledTimes(1);
    document.querySelector<HTMLElement>('.inline-sign-in-overlay')!.click();
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(document.querySelector('.inline-sign-in-overlay')).toBeNull();
  });

  it('a new account that closes the username step is still signed in', async () => {
    stubAuthFetch(true);
    const { openInlineSignIn } = await import('./inline-sign-in.js');
    const onSignedIn = vi.fn();
    const onCancel = vi.fn();
    openInlineSignIn({ source: 'rated-toggle', fallbackHref: '/account', onSignedIn, onCancel });
    const dialog = await openedDialog();
    dialog.querySelector<HTMLInputElement>('input[name="email"]')!.value = 'inline@example.com';
    submitForm();
    await flushDom();
    submitForm();
    await flushDom();
    expect(dialog.querySelector('input[name="handle"]')).not.toBeNull();
    expect(onSignedIn).not.toHaveBeenCalled();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(onSignedIn).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('a modified click on a sign-in link still follows its /account URL', async () => {
    const { signInInPlaceOnClick, setInlineSignInFormLoaderForTest } = await import(
      './inline-sign-in.js'
    );
    setInlineSignInFormLoaderForTest(() => new Promise(() => {}));
    const link = document.createElement('a');
    link.href = '/account?tab=login&source=correspondence';
    document.body.append(link);
    signInInPlaceOnClick(link, { source: 'correspondence', onSignedIn: vi.fn() });

    const modified = new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true });
    link.dispatchEvent(modified);
    expect(modified.defaultPrevented).toBe(false);
    expect(document.querySelector('.inline-sign-in-overlay')).toBeNull();

    const plain = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    link.dispatchEvent(plain);
    expect(plain.defaultPrevented).toBe(true);
    expect(document.querySelector('.inline-sign-in-overlay')).not.toBeNull();
    setInlineSignInFormLoaderForTest(null);
  });
});
