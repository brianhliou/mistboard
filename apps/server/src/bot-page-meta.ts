// Server-side <head> for /bot/:id, the bot profile page.
//
// The page is a client route, so until now a crawler (and every share card)
// saw the homepage title and description for it. It is also the primary
// call-to-action target of /blog/pikafish (growth lane 0): the page a
// 皮卡鱼在线 searcher lands on links here, and the link carried the wrong
// title. Same slot as the finished-game meta in serveSpaShellWithRoutePreloads:
// resolved from persistence when it is up, generic shell otherwise.

import { isPublicGameSpec, maybeGameSpecForId } from '@mistboard/game';
import type { TenantGamePageMeta } from './og-game-tenant.js';
import * as persistence from './persistence.js';
import { botPlayOptions } from './routes/bots.js';
import { SEO_TITLE_MAX, seoTextLength } from './seo-meta-length.js';

const BOT_PATH = /^\/bot\/([a-z0-9-]+)$/;

// gameSpecId -> how the game is named in a title. Only the specs a bot can
// front today; anything else falls back to the id.
const GAME_NAMES: Record<string, string> = {
  xiangqi: 'xiangqi',
  jieqi: 'jieqi',
  banqi: 'banqi',
  'dark-chess': 'fog chess',
  'dark-xiangqi': 'fog xiangqi',
  jungle: 'jungle chess',
  'jungle-flip': 'flip jungle',
  'fortress-xiangqi': 'fortress xiangqi',
  'duck-xiangqi': 'duck xiangqi',
  'atomic-xiangqi': 'atomic xiangqi',
  'crazyhouse-xiangqi': 'crazyhouse xiangqi',
  'xiangqi-mahjong': 'xiangqi mahjong',
  'ffq-banqi': 'fanfanqi',
  'three-kingdoms-banqi': 'Three Kingdoms banqi',
};

function gameNames(specIds: readonly string[]): string[] {
  // Only a public spec is named in a public title: an admin-playtest spec
  // (publicSurface 'hidden'), a retired one, and an id that is no spec at all
  // (a deleted variant still on the bot's row, such as dark-draft960) are not.
  return specIds
    .filter((id) => isPublicGameSpec(id))
    .map((id) => GAME_NAMES[id] ?? maybeGameSpecForId(id)?.publicName ?? id);
}

function gameList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** "Play Pikafish · xiangqi and jieqi bot". A bot that plays so many games
 *  that the list overruns the title ceiling (Misty listed nine, 153 characters)
 *  names its first two and says there are more. */
function botPageTitle(displayName: string, names: readonly string[]): string {
  const full = `Play ${displayName} · ${gameList(names)} bot | Mistboard`;
  if (names.length <= 2 || seoTextLength(full) <= SEO_TITLE_MAX) return full;
  return `Play ${displayName} · bot for ${names[0]}, ${names[1]} and more | Mistboard`;
}

export type BotPageSource = {
  id: string;
  displayName: string;
  bio: string;
  supportedGameSpecIds: readonly string[];
};

async function lookupBot(botId: string): Promise<BotPageSource | null> {
  if (!persistence.isInitialized()) return null;
  const bot = await persistence.getPublicBotProfile(botId).catch(() => null);
  return bot && botPlayOptions(bot).some((option) => option.playable) ? bot : null;
}

export async function botPageMeta(
  pathname: string,
  lookup: (botId: string) => Promise<BotPageSource | null> = lookupBot,
): Promise<TenantGamePageMeta | null> {
  const match = BOT_PATH.exec(pathname);
  if (!match) return null;
  const bot = await lookup(match[1]!);
  if (!bot) return null;
  const names = gameNames(bot.supportedGameSpecIds);
  const games = gameList(names);
  const bio = bot.bio.trim();
  return {
    title: botPageTitle(bot.displayName, names),
    description: bio
      ? `${bio} Free, in the browser, no account needed.`
      : `Play ${games} against ${bot.displayName} on Mistboard. Free, in the browser, no account needed.`,
    urlPath: `/bot/${bot.id}`,
    // No card of its own yet; the site card is what a share shows.
    imagePath: '/og-image.png',
  };
}
