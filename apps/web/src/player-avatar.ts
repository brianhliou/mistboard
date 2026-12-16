import './player-avatar.css';

// A player's avatar: one round disc, the same builder on every surface that
// shows people in a list or a card (#1429). The site has no uploaded pictures,
// so the avatar is the player's flair, else the first letter of their name.
//
//   zodiac flair  a disc of that animal's own colour with the head filling it:
//                 the art is drawn to sit inside the circle, so it is not inset
//   round piece   a xiangqi piece or Jungle token is itself a disc, so it is
//                 the avatar, edge to edge, with no disc behind it
//   other flair   the neutral disc with the icon at about 72%, room for the
//                 piece's own ring and the mask art's margins
//   no flair      the neutral disc with the letter
//
// The display path honours the viewer's playerFlairs preference through
// buildFlairIconIfSet: with flair off, everyone is a letter. The picker's own
// preview passes `alwaysShowFlair`, because you must see what you are choosing.
//
// Sizes in use: 30px in lists, 40px where a card has room, 64px for the
// picker preview. Decorative by default (the name beside it names the player).

import {
  buildFlairIcon,
  buildFlairIconIfSet,
  flairIsRoundPiece,
  isFlairKey,
  ZODIAC_FLAIR_ART,
} from './flair.js';
import { currentLocale, type Locale } from './i18n/locale.js';

export type PlayerAvatarKind = 'zodiac' | 'piece' | 'flair' | 'letter';

export type PlayerAvatarOptions = {
  flair: unknown;
  handle?: string | null;
  displayName?: string | null;
  size?: number;
  locale?: Locale;
  alwaysShowFlair?: boolean;
};

export function playerAvatarLetter(displayName?: string | null, handle?: string | null): string {
  const source = displayName?.trim() || handle?.trim() || '?';
  return Array.from(source)[0]?.toLocaleUpperCase() ?? '?';
}

export function buildPlayerAvatar(opts: PlayerAvatarOptions): HTMLElement {
  const avatar = document.createElement('span');
  avatar.className = 'player-avatar';
  avatar.setAttribute('aria-hidden', 'true');
  avatar.style.setProperty('--player-avatar-size', `${opts.size ?? 30}px`);
  renderPlayerAvatar(avatar, opts);
  return avatar;
}

// The flair alone, for a dense list where a column of letter discs would be
// noise (the ladder and online list): null when the player has no flair, or
// the viewer turned flairs off, so the caller leaves that row plain.
export function buildFlairAvatar(
  opts: Omit<PlayerAvatarOptions, 'alwaysShowFlair'>,
): HTMLElement | null {
  const avatar = buildPlayerAvatar(opts);
  return avatar.dataset.avatarKind === 'letter' ? null : avatar;
}

// Redraw an avatar in place (the picker preview follows the radio group).
// Children the host added beside the face, such as an online dot, are kept.
export function renderPlayerAvatar(avatar: HTMLElement, opts: PlayerAvatarOptions): void {
  const locale = opts.locale ?? currentLocale();
  for (const child of Array.from(avatar.children)) {
    if (child.classList.contains('flair')) child.remove();
  }
  for (const node of Array.from(avatar.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) node.remove();
  }
  avatar.querySelector(':scope > .player-avatar-letter-text')?.remove();
  avatar.classList.remove(
    'player-avatar-zodiac',
    'player-avatar-piece',
    'player-avatar-flair',
    'player-avatar-letter',
  );
  avatar.style.removeProperty('--player-avatar-disc');

  const icon = opts.alwaysShowFlair
    ? isFlairKey(opts.flair)
      ? buildFlairIcon(opts.flair, { locale })
      : null
    : buildFlairIconIfSet(opts.flair, { locale });

  let kind: PlayerAvatarKind;
  if (icon && typeof opts.flair === 'string' && ZODIAC_FLAIR_ART[opts.flair]) {
    kind = 'zodiac';
    avatar.style.setProperty('--player-avatar-disc', ZODIAC_FLAIR_ART[opts.flair]!.disc);
    avatar.prepend(icon);
  } else if (icon && typeof opts.flair === 'string' && flairIsRoundPiece(opts.flair)) {
    kind = 'piece';
    avatar.prepend(icon);
  } else if (icon) {
    kind = 'flair';
    avatar.prepend(icon);
  } else {
    kind = 'letter';
    const letter = document.createElement('span');
    letter.className = 'player-avatar-letter-text';
    letter.textContent = playerAvatarLetter(opts.displayName, opts.handle);
    avatar.prepend(letter);
  }
  avatar.classList.add(`player-avatar-${kind}`);
  avatar.dataset.avatarKind = kind;
}
