// A player's photo, title and rating, and the credit a photo must carry: the
// one lookup the player pages (xiangqi-players.ts) and the bars on broadcast
// boards (#1374) read. Its own module so a broadcast page does not load the
// player pages.
import './player-card.css';
import {
  personNameForLocale,
  personOwnScriptName,
  type XiangqiBroadcastPlayerTag,
} from '@mistboard/game';
import { type I18nKey, t } from '../i18n/catalog.js';
import { currentLocale } from '../i18n/locale.js';
import { localPersonName, localTitle } from '../xiangqi-broadcast-names.js';
import { cxaRatingsFor } from './cxa-coverage.js';
import { CXA_LISTS } from './cxa-ratings.js';
import { playerTitleFor } from './player-title.js';
import { PLAYER_PROFILES, type PlayerTitle } from './profiles.js';
import {
  type SourcedPlayerPhoto,
  XIANGQIQIPU_CREDIT,
  XIANGQIQIPU_PHOTOS,
} from './xiangqiqipu-photos.js';

const XIANGQIQIPU_SITE = 'https://www.xiangqiqipu.com/';

const SOURCED_PHOTOS: ReadonlyMap<string, SourcedPlayerPhoto> = new Map(
  XIANGQIQIPU_PHOTOS.map((photo) => [photo.slug, photo]),
);

/** A portrait from xiangqiqipu.com (players/xiangqiqipu-photos.ts), or null.
 *  The authored photo in profiles.ts wins over it. */
export function sourcedPhotoFor(slug: string): SourcedPlayerPhoto | null {
  if (PLAYER_PROFILES[slug]?.photo) return null;
  return SOURCED_PHOTOS.get(slug) ?? null;
}

/** The authored photo when we have one, else (in a list row) a sourced
 *  photo, else a tile with the surname character. A list that shows sourced
 *  photos carries one credit line for them (`sourcedPhotosCredit`); the page
 *  hero credits its own (`playerPortrait`). */
export function avatar(
  player: { slug: string; name: string; nameOwn?: string },
  size: 'row' | 'page',
): HTMLElement {
  const profile = PLAYER_PROFILES[player.slug];
  // A list row shows only xiangqiqipu photos: the list carries one credit line,
  // to that site, so an authored photo from another source (尹昇's Sohu photo)
  // would sit under the wrong credit. Authored photos stay on the player page.
  const src = size === 'row' ? sourcedPhotoFor(player.slug)?.photo : profile?.photo;
  return src ? photoEl(src, size) : tileEl(player, size);
}

type AvatarSize = 'row' | 'page' | 'bar';

function photoEl(src: string, size: AvatarSize): HTMLElement {
  const img = document.createElement('img');
  img.className = `xqp-avatar xqp-avatar-${size}`;
  img.src = src;
  img.alt = '';
  // A bar is on screen from the first paint; a list row may be far below it.
  img.loading = size === 'bar' ? 'eager' : 'lazy';
  img.decoding = 'async';
  return img;
}

function tileEl(player: { name: string; nameOwn?: string }, size: AvatarSize): HTMLElement {
  const tile = document.createElement('span');
  tile.className = `xqp-avatar xqp-avatar-${size} xqp-avatar-tile`;
  tile.textContent = Array.from(personNameForLocale(player, currentLocale()))[0] ?? '';
  tile.setAttribute('aria-hidden', 'true');
  return tile;
}

/** A credit template with the site name linked into its {source} slot; the
 *  template carries the word order. */
export function creditNodes(
  key: 'broadcast.playerPhotoCredit' | 'broadcast.playersPhotosCredit',
  source: string,
  href: string,
): (string | HTMLElement)[] {
  const link = document.createElement('a');
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener';
  link.textContent = source;
  const MARK = '\u0001';
  const [before = '', after = ''] = t(key, { source: MARK }).split(MARK);
  return [before, link, after];
}

/** The one credit line a list of players carries for the xiangqiqipu.com
 *  photos in its rows, or null when none of its players has one. */
export function sourcedPhotosCredit(players: readonly { slug: string }[]): HTMLElement | null {
  if (!players.some((p) => sourcedPhotoFor(p.slug))) return null;
  const line = document.createElement('p');
  line.className = 'xqp-photo-credit xqp-list-credit';
  line.append(
    ...creditNodes('broadcast.playersPhotosCredit', XIANGQIQIPU_CREDIT, XIANGQIQIPU_SITE),
  );
  return line;
}

const TITLE_TOOLTIP = {
  GM: 'title.xgm',
  IM: 'title.xim',
  FM: 'broadcast.titleFm',
  NM: 'broadcast.titleNm',
} as const satisfies Record<PlayerTitle, string>;

/** The title before a name. A feed may send one we have no tooltip for. */
export function titleTag(title: string | null, className = 'xqp-title'): HTMLElement | null {
  if (!title) return null;
  const tag = document.createElement('span');
  tag.className = className;
  tag.textContent = localTitle(title);
  const tooltip = TITLE_TOOLTIP[title as PlayerTitle] as I18nKey | undefined;
  if (tooltip) tag.title = t(tooltip);
  return tag;
}

type BarPhoto = {
  src: string;
  credit: string;
  /** Where the credit links; null when the record has a name but no link. */
  href: string | null;
  /** One of xiangqiqipu.com's, so two of them share one credit. */
  sourced: boolean;
};

/** The photo a broadcast bar may show: the authored one, else xiangqiqipu's.
 *  A photo with no credit on record is never shown, so the tile stands in. */
export function barPhotoFor(
  slug: string | null | undefined,
  profiles: Readonly<Record<string, { photo?: string; photoCredit?: string }>> = PLAYER_PROFILES,
): BarPhoto | null {
  if (!slug) return null;
  const authored = profiles[slug];
  if (authored?.photo) {
    const credit = authored.photoCredit?.trim();
    return credit ? { src: authored.photo, credit, href: null, sourced: false } : null;
  }
  const sourced = SOURCED_PHOTOS.get(slug);
  return sourced?.credit
    ? { src: sourced.photo, credit: sourced.credit, href: sourced.sourceUrl, sourced: true }
    : null;
}

export type PlayerBarCard = {
  /** The name alone: the title is its own element beside it. */
  name: string;
  portrait: HTMLElement;
  title: HTMLElement | null;
  rating: HTMLElement | null;
};

/** What the bar beside a broadcast board shows of a player. A title or rating
 *  we do not have is null, and the bar leaves it out. */
export function playerBarCard(
  player: XiangqiBroadcastPlayerTag,
  slug: string | null | undefined,
): PlayerBarCard {
  const photo = barPhotoFor(slug);
  const title = player.title ?? playerTitleFor({ slug, name: player.name, nameEn: player.nameEn });
  const own = personOwnScriptName(player.name, player.federation);
  return {
    name: localPersonName(player),
    portrait: photo
      ? photoEl(photo.src, 'bar')
      : tileEl({ name: player.name, ...(own ? { nameOwn: own } : {}) }, 'bar'),
    title: titleTag(title, 'review-seat__title'),
    rating: ratingTag(player.name),
  };
}

/** The last CXA rating, as on the player's page; the tooltip says which list
 *  it is from, since the series closed. */
function ratingTag(name: string): HTMLElement | null {
  const entries = cxaRatingsFor(name);
  const last = entries[entries.length - 1];
  if (!last) return null;
  const list = CXA_LISTS.find((l) => l.id === last.list);
  const tag = document.createElement('span');
  tag.className = 'review-seat__rating';
  tag.textContent = String(last.rating);
  tag.title = [
    t('broadcast.playerRatingLabel'),
    list ? t('broadcast.playerRatingLastList', { label: list.label }) : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return tag;
}

/** The credit for the photos in a board's two bars, or null when neither has
 *  one. Two xiangqiqipu photos share one credit to the site, as a list does;
 *  a single one links to the player's page there. */
export function barPhotosCredit(slugs: readonly (string | null | undefined)[]): HTMLElement | null {
  const photos = slugs.map((slug) => barPhotoFor(slug)).filter((photo) => photo !== null);
  if (photos.length === 0) return null;
  const sourced = photos.filter((photo) => photo.sourced);
  const credits: (string | HTMLElement)[][] = [];
  if (sourced.length > 1) {
    credits.push(
      creditNodes('broadcast.playersPhotosCredit', XIANGQIQIPU_CREDIT, XIANGQIQIPU_SITE),
    );
  }
  for (const photo of photos) {
    if (photo.sourced && sourced.length > 1) continue;
    credits.push(
      photo.href
        ? creditNodes('broadcast.playerPhotoCredit', photo.credit, photo.href)
        : [t('broadcast.playerPhotoCredit', { source: photo.credit })],
    );
  }
  const line = document.createElement('p');
  line.className = 'xqp-photo-credit review-photo-credit';
  credits.forEach((nodes, i) => {
    if (i > 0) line.append(' · ');
    line.append(...nodes);
  });
  return line;
}
