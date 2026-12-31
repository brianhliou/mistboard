// Bot levels per variant, as a player's setup dialog sees them.
//
// /api/bots lists one play option per bot per variant: a levelled bot shows only
// its default level there (Misty on Three Kingdoms Banqi shows level 4). The
// level picker reads /api/engines/playable, which carries one roster per
// levelled variant. Read levels from that, never from /api/bots.

// Roster key in /api/engines/playable -> game spec id. A key missing here is
// reported by rosterLevelsBySpec as unknown instead of being dropped.
export const ROSTER_SPEC_IDS = {
  banqiEngines: 'banqi',
  ffqBanqiEngines: 'ffq-banqi',
  jungleEngines: 'jungle',
  jungleFlipEngines: 'jungle-flip',
  threeKingdomsBanqiEngines: 'three-kingdoms-banqi',
};

// `engines` is the legacy chess-stack picker, not a per-variant level roster.
// `duckXiangqiEngines` lists only Misty's level, beside a Fairy-Stockfish ladder
// that needs no roster; its length is not the variant's level count.
const IGNORED_KEYS = new Set(['engines', 'duckXiangqiEngines']);

export function rosterLevelsBySpec(body) {
  const levels = new Map();
  const unknownKeys = [];
  for (const [key, value] of Object.entries(body ?? {})) {
    if (!Array.isArray(value) || IGNORED_KEYS.has(key)) continue;
    const specId = ROSTER_SPEC_IDS[key];
    if (!specId) {
      unknownKeys.push(key);
      continue;
    }
    levels.set(specId, value.length);
  }
  return { levels, unknownKeys };
}

// names: bots /api/bots will seat for the variant. levelCount: roster size, or
// undefined when the variant has no roster.
export function pveLabel(names, levelCount) {
  if (names.length === 0) return '—';
  const who = names.length > 2 ? `${names.length} bots` : names.join('/');
  return levelCount > 1 ? `pve: ${who}, ${levelCount} levels` : `pve: ${who}`;
}
