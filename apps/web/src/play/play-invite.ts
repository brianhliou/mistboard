import type { PlayPage } from '@mistboard/game/play-pages';
import { variantDefaultTimeControl } from '@mistboard/game/time-controls';
import { track } from '../analytics.js';
import { t } from '../i18n/catalog.js';
import { type Locale, localizedHref } from '../i18n/locale.js';
import type { LandingGameSpecId } from '../landing-play.js';

// "Invite a friend" on a play page: one press makes a casual friend room for the
// page's game, at the game's usual clock with the sides drawn at random, and
// opens it on the room's own invite card (friend-link-block.ts: the link, Copy,
// Share, the QR code). The room is made by the homepage's flow
// (landing-play.ts inviteFriendFromPlay), which loads on the press: the page is
// about a game against the computer and must not carry it until it is asked for.

/** A fresh, idle action. The page takes it out while a game against the
 *  computer is opening or on: createRoomFromPlay never leaves the page once its
 *  status line is gone, so a slow invite cannot walk away from that game. */
export function buildPlayInvite(page: PlayPage, locale: Locale): HTMLElement {
  const el = document.createElement('div');
  el.className = 'play-invite';

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'play-invite__button';
  button.textContent = t('lobby.panelInviteFriend', {}, locale);

  const note = document.createElement('p');
  note.className = 'play-invite__note';
  const change = document.createElement('a');
  change.href = localizedHref(`/?play=friend&gameSpecId=${page.gameSpecId}&side=random`, locale);
  change.textContent = t('play.page.inviteOptions', {}, locale);
  change.addEventListener('click', () =>
    track('play_page_link', { slug: page.slug, cta: 'friend-setup', from: 'panel' }),
  );
  note.append(t('lobby.personInviteNote', {}, locale), ' ', change);

  const status = document.createElement('p');
  status.className = 'play-invite__status';
  status.setAttribute('role', 'status');

  button.addEventListener('click', () => {
    if (button.disabled) return;
    button.disabled = true;
    status.textContent = '';
    const { initialMs, incrementMs } = variantDefaultTimeControl(page.gameSpecId);
    import('../landing-play.js').then(
      ({ inviteFriendFromPlay }) => {
        // A game against the computer began while the code was on its way.
        if (!status.isConnected) return;
        return inviteFriendFromPlay(
          button,
          status,
          {
            gameSpecId: page.gameSpecId as LandingGameSpecId,
            rated: false,
            timeControl: { initialMs, incrementMs },
            preferredColor: 'random',
          },
          locale,
          undefined,
          'play-page-friend',
        );
      },
      () => {
        status.textContent = t('play.page.failed', {}, locale);
        button.disabled = false;
      },
    );
  });

  el.append(button, note, status);
  return el;
}
