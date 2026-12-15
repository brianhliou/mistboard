import './friend-link-block.css';
import { t } from './i18n/catalog.js';
import { tagShareUrl } from './share-link-tags.js';

// The creator's waiting state in a live friend room (#1436), on phone and
// desktop, in the tenant rooms and the Fog Chess shell: one instruction line,
// the link itself as text (selectable, so a browser with no clipboard still
// gets it), Copy link, and Share only where the browser has a share sheet
// (as on the challenge card, challenge-accept.ts).

export function friendInviteLink(href: string = window.location.href): string {
  return tagShareUrl(href, 'invite');
}

function copyText(url: string, done: (copied: boolean) => void): Promise<void> {
  if (!navigator.clipboard?.writeText) {
    done(false);
    return Promise.resolve();
  }
  return navigator.clipboard.writeText(url).then(
    () => done(true),
    () => done(false),
  );
}

/**
 * The waiting block. `instruction: false` leaves the instruction line to a
 * notice that already shows it (the tenant room's status notice).
 */
export function buildFriendLinkBlock(
  url: string = friendInviteLink(),
  options: { instruction?: boolean } = {},
): HTMLElement {
  const block = document.createElement('div');
  block.className = 'friend-link-block';
  block.setAttribute('data-friend-link', '');

  const instruction = document.createElement('p');
  instruction.className = 'friend-link-instruction';
  instruction.textContent = t('live.friendLinkInstruction');

  const link = document.createElement('input');
  link.type = 'text';
  link.readOnly = true;
  link.className = 'friend-link-url';
  link.value = url;
  link.setAttribute('aria-label', t('live.copyLink'));
  link.addEventListener('focus', () => link.select());

  const buttons = document.createElement('div');
  // Not a .room-actions-row: the phone room reads a row of buttons there as
  // its one-button waiting band (title, button beside it, body hidden), which
  // left the link 165px wide and hid the instruction.
  buttons.className = 'friend-link-buttons';
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'primary';
  copy.textContent = t('live.copyLink');
  const doCopy = () =>
    copyText(url, (copied) => {
      if (!copied) {
        // No clipboard: select the link so the player can copy it by hand.
        link.focus();
        link.select();
        return;
      }
      copy.textContent = t('live.linkCopied');
      setTimeout(() => {
        copy.textContent = t('live.copyLink');
      }, 2000);
    });
  copy.addEventListener('click', () => void doCopy());
  buttons.append(copy);

  if (typeof navigator.share === 'function') {
    const share = document.createElement('button');
    share.type = 'button';
    share.textContent = t('live.shareLink');
    share.addEventListener('click', () => {
      void navigator.share({ url }).catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        return doCopy();
      });
    });
    buttons.append(share);
  }

  if (options.instruction !== false) block.append(instruction);
  block.append(link, buttons);
  return block;
}
