import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser } from './site-shell.js';

vi.mock('./challenge-dialog.js', () => ({ openChallengeDialog: vi.fn() }));

const { mountCorrespondence } = await import('./correspondence.js');
const { setInlineSignInFormLoaderForTest } = await import('./inline-sign-in.js');

// #1321: a signed-out player signs in over /correspondence. A success draws the
// page again for the account in place; a cancel leaves the signed-out page.

let signedIn = false;
let gamesReads = 0;

function stubFetch(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = String(typeof input === 'object' && 'url' in input ? input.url : input);
      const path = url.split('?')[0] ?? url;
      if (path === '/api/correspondence/games') {
        gamesReads += 1;
        return signedIn
          ? new Response(JSON.stringify({ games: [], yourMoveCount: 0 }), { status: 200 })
          : new Response('{}', { status: 401 });
      }
      if (path === '/api/correspondence/seeks')
        return new Response(JSON.stringify({ seeks: [] }), { status: 200 });
      return new Response('{}', { status: 404 });
    }),
  );
}

function stubSignInForm(
  _source: unknown,
  onAuth: (user: AuthUser) => void,
  onSession: (user: AuthUser) => void,
): HTMLElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'stub-sign-in';
  button.addEventListener('click', () => {
    const user = { id: 'user-inline', handle: 'inline' } as AuthUser;
    signedIn = true;
    onSession(user);
    onAuth(user);
  });
  return button;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

function plainClick(el: Element): MouseEvent {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
  el.dispatchEvent(event);
  return event;
}

describe('correspondence inline sign-in (#1321)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setInlineSignInFormLoaderForTest(null);
    document.body.replaceChildren();
    signedIn = false;
    gamesReads = 0;
  });

  it('signs in over the page and redraws it for the account, with no navigation', async () => {
    window.history.replaceState(null, '', '/correspondence');
    stubFetch();
    setInlineSignInFormLoaderForTest(async () => ({ buildInlineLoginForm: stubSignInForm }));
    const root = document.createElement('div');
    document.body.append(root);
    await mountCorrespondence(root);
    await settle();
    expect(root.querySelector('.correspondence-shell.is-signed-out')).not.toBeNull();
    const signIn = () =>
      [...root.querySelectorAll<HTMLAnchorElement>('a.correspondence-ghost')].find((a) =>
        a.href.includes('/account'),
      );
    expect(signIn()).toBeDefined();

    // Cancel: the signed-out page stays, nothing is read again.
    expect(plainClick(signIn()!).defaultPrevented).toBe(true);
    expect(document.querySelector('.inline-sign-in-dialog')?.getAttribute('data-source')).toBe(
      'correspondence',
    );
    await vi.waitFor(() => expect(document.querySelector('.stub-sign-in')).not.toBeNull());
    document.querySelector<HTMLButtonElement>('.inline-sign-in-close')!.click();
    await settle();
    expect(root.querySelector('.correspondence-shell.is-signed-out')).not.toBeNull();
    expect(gamesReads).toBe(1);

    // Success: the page is drawn again, signed in, at the same URL.
    plainClick(signIn()!);
    await vi.waitFor(() => expect(document.querySelector('.stub-sign-in')).not.toBeNull());
    document.querySelector<HTMLButtonElement>('.stub-sign-in')!.click();
    await settle();
    expect(document.querySelector('.inline-sign-in-overlay')).toBeNull();
    expect(gamesReads).toBe(2);
    expect(root.querySelector('.correspondence-shell.is-signed-out')).toBeNull();
    expect(root.querySelector('.correspondence-shell')).not.toBeNull();
    expect(window.location.pathname).toBe('/correspondence');
  });
});
