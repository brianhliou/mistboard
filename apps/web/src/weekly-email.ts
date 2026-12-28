// The opt-in weekly email on the web: the tick box, the save, and the offer.
// Off for everyone until they press something here (account-preferences.ts).
import './weekly-email.css';
import { type AuthUser, setAccountNavUser } from './account-nav.js';
import {
  type AccountPreferences,
  normalizeAccountPreferences,
  replaceAccountPreferences,
} from './account-preferences.js';
import { track } from './analytics.js';
import { registerHrefForCurrentPage } from './auth-redirect.js';
import { t } from './i18n/catalog.js';
import { currentLocale, type Locale } from './i18n/locale.js';
import { noticeReadMs } from './live-banqi-chase-bubble.js';

const DISMISSED_KEY = 'mistboard:weekly-email-offer-dismissed';
// The fade in weekly-email.css.
const LEAVING_MS = 400;

export function wantsWeeklyEmail(user: Pick<AuthUser, 'accountPreferences'>): boolean {
  return normalizeAccountPreferences(user.accountPreferences).weeklyEmail;
}

/** Saves the choice and returns the account as it now is. Throws if not saved. */
export async function saveWeeklyEmail<User extends Pick<AuthUser, 'accountPreferences'>>(
  user: User,
  on: boolean,
): Promise<User> {
  const resp = await fetch('/api/account/preferences', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    // Finishes even if the page moves on, as sign-in does right after.
    keepalive: true,
    body: JSON.stringify({ weeklyEmail: on }),
  });
  if (!resp.ok) throw new Error(`weekly email save failed: ${resp.status}`);
  const data = (await resp.json()) as { user?: { accountPreferences?: AccountPreferences } };
  const accountPreferences = normalizeAccountPreferences(data.user?.accountPreferences);
  replaceAccountPreferences(accountPreferences);
  return { ...user, accountPreferences };
}

/** The tick box with its explanation, for the username step and settings. */
export function weeklyEmailChoice(
  checked: boolean,
  locale: Locale = currentLocale(),
): { wrap: HTMLElement; input: HTMLInputElement } {
  const wrap = document.createElement('div');
  wrap.className = 'weekly-email-choice';
  const label = document.createElement('label');
  label.className = 'weekly-email-choice-label';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.name = 'weeklyEmail';
  input.checked = checked;
  const text = document.createElement('span');
  text.textContent = t('account.weeklyEmailLabel', {}, locale);
  label.append(input, text);
  const help = document.createElement('span');
  help.className = 'weekly-email-choice-help';
  help.id = 'weekly-email-help';
  help.textContent = t('account.weeklyEmailHelp', {}, locale);
  input.setAttribute('aria-describedby', help.id);
  wrap.append(label, help);
  return { wrap, input };
}

function offerDismissed(): boolean {
  try {
    return window.localStorage?.getItem(DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

// The offer on screen, by the place it was drawn for. A page that rebuilds its
// panels gets the same element back, so a save under way or the confirmation
// after it is not lost.
let current: { place: string; element: HTMLElement } | null = null;

/**
 * A line with one button that turns the weekly email on and says so in place.
 * Null when there is nothing to offer: already on, no verified address, or
 * dismissed, on this device or on this account. A signed-out reader (`user` null) gets a link to
 * register when `signedOut` is 'register', and nothing otherwise.
 *
 * `place` names one spot on one page, such as a solved puzzle.
 */
export function weeklyEmailOffer(
  user: AuthUser | null,
  place: string,
  { signedOut = 'none' }: { signedOut?: 'none' | 'register' } = {},
): HTMLElement | null {
  if (current?.place === place) return current.element;
  if (offerDismissed()) return null;
  if (user && normalizeAccountPreferences(user.accountPreferences).weeklyEmailOfferDismissed) {
    return null;
  }
  if (user ? !user.emailVerified || wantsWeeklyEmail(user) : signedOut === 'none') return null;

  const offer = document.createElement('section');
  offer.className = 'weekly-email-offer';
  offer.setAttribute('aria-label', t('account.weeklyEmailTitle'));
  const text = document.createElement('p');
  text.className = 'weekly-email-offer-text';
  text.setAttribute('aria-live', 'polite');
  text.textContent = t('account.weeklyEmailOffer');
  const actions = document.createElement('div');
  actions.className = 'weekly-email-offer-actions';
  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.className = 'weekly-email-offer-dismiss';
  dismiss.textContent = t('account.weeklyEmailOfferDismiss');
  dismiss.addEventListener('click', () => {
    try {
      window.localStorage?.setItem(DISMISSED_KEY, '1');
    } catch {
      // Without storage it goes for now and may come back.
    }
    track('weekly_email_offer', { action: 'dismissed' });
    if (user) rememberDismissal();
    actions.remove();
    text.textContent = t('account.weeklyEmailOfferDismissed');
    // Says where to find it later, for as long as it takes to read, then goes.
    window.setTimeout(() => {
      offer.classList.add('weekly-email-offer--leaving');
      window.setTimeout(() => {
        if (current?.element === offer) current = null;
        // The host may have wrapped it; an event lets it take its wrapper away.
        offer.dispatchEvent(new CustomEvent('weekly-email-offer-closed', { bubbles: true }));
        offer.remove();
      }, LEAVING_MS);
    }, noticeReadMs(text.textContent));
  });
  actions.append(user ? acceptButton(user, text, actions) : registerLink(), dismiss);
  offer.append(text, actions);
  current = { place, element: offer };
  return offer;
}

// Kept on the account too, so a "No thanks" on a laptop holds on a phone. If
// the save fails this device still remembers.
function rememberDismissal(): void {
  void fetch('/api/account/preferences', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    keepalive: true,
    body: JSON.stringify({ weeklyEmailOfferDismissed: true }),
  }).catch(() => undefined);
}

function acceptButton(user: AuthUser, text: HTMLElement, actions: HTMLElement): HTMLElement {
  const accept = document.createElement('button');
  accept.type = 'button';
  accept.className = 'weekly-email-offer-accept';
  accept.textContent = t('account.weeklyEmailOfferAccept');
  accept.addEventListener('click', async () => {
    if (accept.disabled) return;
    accept.disabled = true;
    try {
      const saved = await saveWeeklyEmail(user, true);
      text.textContent = t('account.weeklyEmailOfferDone');
      actions.remove();
      setAccountNavUser(saved);
      track('weekly_email_offer', { action: 'accepted' });
    } catch {
      text.textContent = t('account.weeklyEmailOfferFailed');
      accept.disabled = false;
    }
  });
  return accept;
}

function registerLink(): HTMLElement {
  const link = document.createElement('a');
  link.className = 'weekly-email-offer-accept';
  link.href = registerHrefForCurrentPage(undefined, 'weekly-email');
  link.textContent = t('account.weeklyEmailOfferRegister');
  return link;
}
