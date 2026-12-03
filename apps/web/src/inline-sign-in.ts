// Sign in without leaving the page (#1321). The email-code form opens in a
// dialog over whatever the player was doing (the setup dialog with Rated
// picked, a finished game, the correspondence page); a success or a cancel
// closes it and hands control back to the caller, which restores its own
// state in place. No navigation either way.
//
// The form itself lives in the lazy account chunk, so this module stays small
// and pulls it only when a player actually asks to sign in. If that chunk
// cannot load (offline, a stale deploy), the old full-page route still works.

import './inline-sign-in.css';
import type { InlineAuthSource } from './auth-redirect.js';
import { t } from './i18n/catalog.js';
import { currentLocale, type Locale } from './i18n/locale.js';
import type { AuthUser } from './site-shell.js';

export type InlineSignInOptions = {
  /** The entry point the funnel events name (`source`). */
  source: InlineAuthSource;
  /** The /account URL the entry used before; only followed if the form
   *  cannot load. */
  fallbackHref: string;
  /** The player is signed in; the dialog is already gone. */
  onSignedIn: (user: AuthUser) => void;
  /** The player closed the dialog without signing in. */
  onCancel?: () => void;
  locale?: Locale;
};

type InlineFormModule = {
  buildInlineLoginForm: (
    source: InlineAuthSource,
    onAuth: (user: AuthUser) => void,
    onSession: (user: AuthUser) => void,
    locale?: Locale,
  ) => HTMLElement;
};

const loadAccountForm = (): Promise<InlineFormModule> => import('./account.js');
let loadForm: () => Promise<InlineFormModule> = loadAccountForm;

/** Tests swap the lazy account chunk for a stub form. */
export function setInlineSignInFormLoaderForTest(
  loader: (() => Promise<InlineFormModule>) | null,
): void {
  loadForm = loader ?? loadAccountForm;
}

export type InlineSignInHandle = { close: () => void };
let active: InlineSignInHandle | null = null;

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), [tabindex]:not([tabindex="-1"])';

export function openInlineSignIn(options: InlineSignInOptions): InlineSignInHandle {
  active?.close();
  const locale = options.locale ?? currentLocale();
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  const overlay = document.createElement('div');
  overlay.className = 'inline-sign-in-overlay';
  const dialog = document.createElement('div');
  dialog.className = 'inline-sign-in-dialog';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-label', t('account.continueTitle', {}, locale));
  dialog.dataset.source = options.source;
  const closeButton = document.createElement('button');
  closeButton.type = 'button';
  closeButton.className = 'inline-sign-in-close';
  closeButton.setAttribute('aria-label', t('account.inlineClose', {}, locale));
  closeButton.textContent = '×';
  const body = document.createElement('div');
  body.className = 'inline-sign-in-body';
  body.setAttribute('aria-busy', 'true');
  dialog.append(closeButton, body);
  overlay.append(dialog);
  document.body.append(overlay);
  closeButton.focus({ preventScroll: true });

  // Set once the session exists: a dialog closed during the new-account
  // username step still counts as signed in.
  let sessionUser: AuthUser | null = null;
  let settled = false;

  const teardown = (): void => {
    window.removeEventListener('keydown', onKeyDown, true);
    overlay.remove();
    if (active === handle) active = null;
    if (opener?.isConnected) opener.focus({ preventScroll: true });
  };
  const succeed = (user: AuthUser): void => {
    if (settled) return;
    settled = true;
    teardown();
    options.onSignedIn(user);
  };
  const cancel = (): void => {
    if (settled) return;
    if (sessionUser) {
      succeed(sessionUser);
      return;
    }
    settled = true;
    teardown();
    options.onCancel?.();
  };

  // Capture on window so the dialog under this one (the setup dialog closes on
  // Escape and traps Tab on a phone) never sees these keys.
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancel();
      return;
    }
    if (event.key !== 'Tab') return;
    event.stopPropagation();
    const focusable = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
      (el) => !el.closest('[hidden]'),
    );
    const first = focusable[0];
    const last = focusable.at(-1);
    if (!first || !last) return;
    const current = document.activeElement;
    if (event.shiftKey && (current === first || !dialog.contains(current))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (current === last || !dialog.contains(current))) {
      event.preventDefault();
      first.focus();
    }
  };
  window.addEventListener('keydown', onKeyDown, true);
  closeButton.addEventListener('click', cancel);
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) cancel();
  });

  const handle: InlineSignInHandle = { close: cancel };
  active = handle;

  void loadForm().then(
    ({ buildInlineLoginForm }) => {
      if (settled) return;
      const form = buildInlineLoginForm(
        options.source,
        succeed,
        (user) => {
          sessionUser = user;
        },
        locale,
      );
      body.removeAttribute('aria-busy');
      body.replaceChildren(form);
      const heading = form.querySelector<HTMLElement>('h1');
      if (heading) {
        heading.id = 'inline-sign-in-title';
        dialog.removeAttribute('aria-label');
        dialog.setAttribute('aria-labelledby', heading.id);
      }
      form.querySelector<HTMLInputElement>('input[name="email"]')?.focus({ preventScroll: true });
    },
    () => {
      if (settled) return;
      settled = true;
      teardown();
      window.location.href = options.fallbackHref;
    },
  );
  return handle;
}

/** A plain click on a sign-in link opens the form in place; a modifier click,
 *  a middle click or a new tab still follows the link's /account URL. */
export function isPlainLinkClick(event: MouseEvent): boolean {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

/** Make a sign-in link open the form in place. The link keeps its href, so a
 *  modifier click and a crawler both still reach the /account page. */
export function signInInPlaceOnClick(
  link: HTMLAnchorElement,
  options: Omit<InlineSignInOptions, 'fallbackHref'>,
): void {
  link.addEventListener('click', (event) => {
    if (!isPlainLinkClick(event)) return;
    event.preventDefault();
    openInlineSignIn({ ...options, fallbackHref: link.href });
  });
}
