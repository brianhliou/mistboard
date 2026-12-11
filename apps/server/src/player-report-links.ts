// Game links in a player report (#1186). The reporter pastes links into free
// text; this reads the game ids out of them. Nothing here fetches anything:
// the caller looks the ids up in the database.
//
// A link counts when it is a path on this site ("/game/abc") or a URL whose
// host is ours, with or without the scheme. Every other host is ignored, and
// so is a path that follows one ("evil.example/game/abc").

import { emailPublicHost } from './email-layout.js';
import { isProductionLikeRuntime } from './server-policy.js';

// More links than this in one report add nothing; it bounds the lookup.
export const REPORT_GAME_LINKS_MAX = 20;

// Characters a pasted link never continues through, including the Chinese
// punctuation a sentence puts right after it.
const LINK_CHARS = String.raw`[^\s<>"'\x60(),;，。、；（）]`;
const LINK_PATTERN = new RegExp(
  [
    String.raw`https?:\/\/${LINK_CHARS}+`,
    String.raw`(?<![\w.:\/@%-])(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?\/${LINK_CHARS}+`,
    String.raw`(?<![\w.:\/@%?#=&-])\/[a-z]${LINK_CHARS}+`,
  ].join('|'),
  'gi',
);

// /game/:id, /<variant>/game/:id and /room/:id, with or without a locale
// prefix. /historical-xiangqi/game/:id is the archive of other people's games,
// and its ids belong to no account.
const GAME_PATH =
  /^(?:\/zh-han[st])?(?:\/room|\/game|\/(?!historical-xiangqi\/)[a-z0-9-]+\/game)\/([A-Za-z0-9_-]{1,120})/;

const LOCAL_HOSTS = ['localhost', '127.0.0.1'];

export function ownSiteHosts(): ReadonlySet<string> {
  const hosts = new Set(['mistboard.com', 'www.mistboard.com']);
  try {
    hosts.add(new URL(emailPublicHost).hostname.toLowerCase());
  } catch {
    // A malformed MISTBOARD_HOST leaves the two public names.
  }
  // A dev pair serves the site from localhost.
  if (!isProductionLikeRuntime()) for (const host of LOCAL_HOSTS) hosts.add(host);
  return hosts;
}

export function gameIdsFromReportText(
  text: string,
  hosts: ReadonlySet<string> = ownSiteHosts(),
): string[] {
  const ids = new Set<string>();
  for (const [link] of text.matchAll(LINK_PATTERN)) {
    const path = ownPath(link, hosts);
    const id = path === null ? null : GAME_PATH.exec(path)?.[1];
    if (id) ids.add(id);
    if (ids.size >= REPORT_GAME_LINKS_MAX) break;
  }
  return [...ids];
}

function ownPath(link: string, hosts: ReadonlySet<string>): string | null {
  if (link.startsWith('/')) return link;
  try {
    const url = new URL(/^https?:\/\//i.test(link) ? link : `https://${link}`);
    return hosts.has(url.hostname.toLowerCase()) ? url.pathname : null;
  } catch {
    return null;
  }
}
