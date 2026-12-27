import './message-host.css';
import { loginHrefWithReferrer } from './auth-redirect.js';
import { buildHostPhoto, HOST_NAME } from './correspondence-host.js';
import { t } from './i18n/catalog.js';
import { currentLocale, type Locale, localizedHref } from './i18n/locale.js';

// The direct line to the site's author, on /contact and /about: his account's
// profile and a message to it. The /contact form stays the official channel;
// this is an ordinary message between two accounts.
export const HOST_HANDLE = 'brianhliou';
const HOST_INBOX_PATH = `/inbox/${HOST_HANDLE}`;

export type MessageHostRow = {
  el: HTMLElement;
  /** Call when the viewer is known; until then the inbox itself asks for a sign-in. */
  applyViewer: (viewer: { handle: string } | null) => void;
};

export function buildMessageHostRow(locale: Locale = currentLocale()): MessageHostRow {
  const el = document.createElement('div');
  el.className = 'message-host';

  const name = document.createElement('strong');
  name.className = 'message-host-name';
  name.textContent = HOST_NAME;
  const body = document.createElement('p');
  body.className = 'message-host-body';
  body.textContent = t('contact.hostBody', {}, locale);

  const message = document.createElement('a');
  message.className = 'message-host-button';
  // Signed out, the inbox sends the visitor to sign in and back to this chat.
  message.href = HOST_INBOX_PATH;
  message.textContent = t('contact.hostMessage', {}, locale);
  const profile = document.createElement('a');
  profile.className = 'message-host-profile';
  profile.href = localizedHref(`/@/${HOST_HANDLE}`, locale);
  profile.textContent = t('contact.hostProfile', {}, locale);
  const actions = document.createElement('div');
  actions.className = 'message-host-actions';
  actions.append(message, profile);

  const text = document.createElement('div');
  text.className = 'message-host-text';
  text.append(name, body, actions);
  el.append(buildHostPhoto(48, 'message-host-photo'), text);

  const applyViewer = (viewer: { handle: string } | null): void => {
    message.href = viewer ? HOST_INBOX_PATH : loginHrefWithReferrer(HOST_INBOX_PATH, locale);
    message.textContent = t(
      viewer ? 'contact.hostMessage' : 'contact.hostSignInToMessage',
      {},
      locale,
    );
    // He cannot message himself.
    message.hidden = viewer?.handle.toLowerCase() === HOST_HANDLE;
  };
  return { el, applyViewer };
}
