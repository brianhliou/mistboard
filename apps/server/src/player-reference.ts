// The CXA reference data behind the player pages' server-side meta (#458).
// The lists and title tags are authored in the web app (apps/web/src/players/),
// which the server cannot import; the web prerender writes each player's latest
// entry to dist/players-reference.json and this module reads it. dist is fixed
// for the life of a deploy, but the file is re-read after a minute like
// article-schedule.json, so a test or a local rebuild is picked up without a
// restart. A missing or malformed file reads as empty: the pages keep their
// archive facts and lose only the official-list line. The authored profile
// facts (born, profile link, photo credits) ride the same file (#1442).

import { promises as fs } from 'node:fs';
import { resolve } from 'node:path';

export type PlayerPointsEntry = {
  points: number;
  rank: number;
  group: 'men' | 'women';
  /** Size of the list the rank is out of, when known. */
  of: number | null;
  listDate: string | null;
};

export type PlayerRatingEntry = {
  rating: number;
  rank: number | null;
  of: number | null;
  listLabel: string;
};

/** Mirror of PlayerTitle in apps/web/src/players/profiles.ts (the server cannot
 *  import web code); a tag not listed here is dropped when the file is read. */
export type PlayerTitleTag = 'GM' | 'IM' | 'FM' | 'NM';

/** The authored facts a player page shows (apps/web/src/players/profiles.ts). */
export type PlayerProfileFacts = {
  born?: string;
  profileHref?: string;
  /** Credit under an authored photo. */
  photoCredit?: string;
};

/** Credit under a photo from xiangqiqipu.com (players/xiangqiqipu-photos.ts),
 *  for a player with no authored photo. */
export type PlayerPhotoCredit = { credit: string; sourceUrl: string };

export type PlayerReference = {
  points: Readonly<Record<string, PlayerPointsEntry>>;
  ratings: Readonly<Record<string, PlayerRatingEntry>>;
  titlesByName: Readonly<Record<string, PlayerTitleTag>>;
  titlesBySlug: Readonly<Record<string, PlayerTitleTag>>;
  /** The match-fixing rulings' sentence per named player, by archive name. */
  sanctions: Readonly<Record<string, string>>;
  /** By slug. */
  profiles?: Readonly<Record<string, PlayerProfileFacts>>;
  /** By slug. */
  photoCredits?: Readonly<Record<string, PlayerPhotoCredit>>;
};

export const EMPTY_PLAYER_REFERENCE: PlayerReference = {
  points: {},
  ratings: {},
  titlesByName: {},
  titlesBySlug: {},
  sanctions: {},
  profiles: {},
  photoCredits: {},
};

const CACHE_MS = 60_000;
const cache = new Map<string, { readAt: number; reference: PlayerReference }>();

function record<T>(value: unknown): Record<string, T> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, T>)
    : {};
}

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value : undefined;

function profiles(value: unknown): Record<string, PlayerProfileFacts> {
  return Object.fromEntries(
    Object.entries(record<unknown>(value)).map(([slug, entry]) => {
      const raw = record<unknown>(entry);
      const facts: PlayerProfileFacts = {};
      const born = text(raw.born);
      const profileHref = text(raw.profileHref);
      const photoCredit = text(raw.photoCredit);
      if (born) facts.born = born;
      // A site path only: the href goes into the page as it is.
      if (profileHref?.startsWith('/') && !profileHref.startsWith('//'))
        facts.profileHref = profileHref;
      if (photoCredit) facts.photoCredit = photoCredit;
      return [slug, facts];
    }),
  );
}

function photoCredits(value: unknown): Record<string, PlayerPhotoCredit> {
  return Object.fromEntries(
    Object.entries(record<unknown>(value)).flatMap(([slug, entry]) => {
      const raw = record<unknown>(entry);
      const credit = text(raw.credit);
      const sourceUrl = text(raw.sourceUrl);
      return credit && sourceUrl?.startsWith('https://') ? [[slug, { credit, sourceUrl }]] : [];
    }),
  );
}

function titles(value: unknown): Record<string, PlayerTitleTag> {
  return Object.fromEntries(
    Object.entries(record<unknown>(value)).filter(
      (entry): entry is [string, PlayerTitleTag] =>
        typeof entry[1] === 'string' && Object.hasOwn(TITLE_WORDS, entry[1]),
    ),
  );
}

export function parsePlayerReference(json: string): PlayerReference {
  const raw = record<unknown>(JSON.parse(json));
  return {
    points: record<PlayerPointsEntry>(raw.points),
    ratings: record<PlayerRatingEntry>(raw.ratings),
    titlesByName: titles(raw.titlesByName),
    titlesBySlug: titles(raw.titlesBySlug),
    sanctions: record<string>(raw.sanctions),
    profiles: profiles(raw.profiles),
    photoCredits: photoCredits(raw.photoCredits),
  };
}

export async function readPlayerReference(
  staticDir: string,
  now: number = Date.now(),
): Promise<PlayerReference> {
  const hit = cache.get(staticDir);
  if (hit && now - hit.readAt < CACHE_MS) return hit.reference;
  const reference = await fs
    .readFile(resolve(staticDir, 'players-reference.json'), 'utf-8')
    .then(parsePlayerReference)
    .catch(() => EMPTY_PLAYER_REFERENCE);
  cache.set(staticDir, { readAt: now, reference });
  return reference;
}

/** The title tag the web page shows (players/player-title.ts): authored on the
 *  profile first, else the tag the web bake worked out for the name. */
export function referenceTitle(
  reference: PlayerReference,
  player: { slug: string; name: string },
): PlayerTitleTag | null {
  return reference.titlesBySlug[player.slug] ?? reference.titlesByName[player.name] ?? null;
}

export const TITLE_WORDS: Readonly<Record<PlayerTitleTag, string>> = {
  GM: 'Grandmaster',
  IM: 'International master',
  FM: 'Federation master',
  NM: 'National master',
};
