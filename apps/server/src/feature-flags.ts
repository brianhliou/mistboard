// Runtime feature flags, read from the environment. Single source of truth so
// server gating and the client toggle (exposed via /api/server-status) can't
// drift apart.

// The rated on-switch. Off by default — setting MISTBOARD_RATED_ENABLED=true in
// the deploy environment is the launch decision that makes rated games both
// creatable (lobby) and selectable (client toggle). Even when on, rated still
// requires a signed-in requester and is account-gated at game end.
//
// Read at call time (not a module-load const) so tests can toggle it before
// booting the server, the same way DATABASE_URL is handled.
export function ratedEnabled(): boolean {
  return process.env.MISTBOARD_RATED_ENABLED === 'true';
}

// Rated CORRESPONDENCE, on top of the switch above. Off by default (Brian,
// 2026-10-02: held until integrity tooling exists: a report button, an
// engine-match summary and a cheater mark that refunds opponents). Off means a
// rated correspondence seek is refused (never stored casual), no correspondence
// room is created rated, the client hides its Casual/Rated control, and no
// surface shows a correspondence rating. Live rated play does not read it.
export function correspondenceRatedEnabled(): boolean {
  return ratedEnabled() && process.env.MISTBOARD_CORRESPONDENCE_RATED_ENABLED === 'true';
}

// Dark Xiangqi is a rules spike, not a public/live mode. Keep every future
// server-side entry point behind this explicit opt-in so adding integration
// code cannot accidentally expose rooms in production.
export function darkXiangqiEnabled(): boolean {
  return process.env.MISTBOARD_DARK_XIANGQI_ENABLED === 'true';
}

// Standard (open-information) Xiangqi live rooms. Server-side opt-in, default
// off — ships flag-off so the tenant exists in prod without opening room
// creation. Flip to MISTBOARD_XIANGQI_ENABLED=true at launch (alongside the
// rated flag + user_ratings CHECK migration).
export function xiangqiEnabled(): boolean {
  return process.env.MISTBOARD_XIANGQI_ENABLED === 'true';
}

// Fortress Xiangqi (7x8 xiangqi-with-a-pocket) live rooms. Server-side opt-in,
// default off — the tenant exists but is not launched. Flip to `return true` at
// launch (alongside the rated flag + user_ratings CHECK migration).
export function fortressXiangqiEnabled(): boolean {
  return process.env.MISTBOARD_FORTRESS_XIANGQI_ENABLED === 'true';
}

// Duck Xiangqi (9x10 xiangqi + Duck Chess's shared blocker) live rooms.
// Server-side opt-in, default off — the tenant exists but is not launched. Flip
// to `return true` at launch, alongside the rated flag + the user_ratings CHECK
// migration for the `duck_xiangqi` pool.
export function duckXiangqiEnabled(): boolean {
  return process.env.MISTBOARD_DUCK_XIANGQI_ENABLED === 'true';
}

// Atomic Xiangqi (9x10 xiangqi, a capture is an explosion) live rooms.
// Server-side opt-in, default off. Unlisted even when on: the spec is
// publicSurface 'hidden', so this flag opens room creation for deep links and
// the rules page and nothing else. Casual only; there is no pool to rate.
export function atomicXiangqiEnabled(): boolean {
  return process.env.MISTBOARD_ATOMIC_XIANGQI_ENABLED === 'true';
}

// Hong Kong mahjong live rooms. Server-side opt-in, default off.
//
// This flag is not the only gate and is not meant to be. Mahjong is also on the
// per-account allowlist (139), so turning it on in an environment opens the
// variant to the handful of people holding a grant and to nobody else. That is
// deliberate: the hand mathematics is proven against an independent
// implementation, but the faan values were read off sources that disagree with
// each other and nobody here plays the game. Flipping this to `true` is not a
// launch.
export function mahjongEnabled(): boolean {
  return process.env.MISTBOARD_MAHJONG_ENABLED === 'true';
}

// Xiangqi mahjong (象棋麻將, 32 tiles, two players) live rooms. Server-side
// opt-in, default off. Public since 2026-10-25: its launch switch in game-specs
// removes the per-account grant requirement; this remains the runtime gate.
export function xiangqiMahjongEnabled(): boolean {
  return process.env.MISTBOARD_XIANGQI_MAHJONG_ENABLED === 'true';
}

// Crazyhouse Xiangqi (xiangqi where captured pieces change sides) live rooms.
// Server-side opt-in, default off: the runtime kill-switch for room creation.
// Launched as a public casual variant; there is no pool to rate.
export function crazyhouseXiangqiEnabled(): boolean {
  return process.env.MISTBOARD_CRAZYHOUSE_XIANGQI_ENABLED === 'true';
}

// Jieqi (full-board xiangqi with hidden identities) live rooms. Server-side
// opt-in, default off — the tenant exists but is not launched.
export function jieqiEnabled(): boolean {
  return process.env.MISTBOARD_JIEQI_ENABLED === 'true';
}

// Review reveal luck stays on by default. This also gates luck-only computation;
// viewer access belongs in jieqiLuckAllowed, independently of shared engine caches.
export function jieqiLuckEnabled(): boolean {
  return process.env.MISTBOARD_JIEQI_LUCK_ENABLED !== 'false';
}

// Banqi (8x4 Chinese Dark Chess, symmetric hidden-identity) live rooms.
// Server-side opt-in, default off — the tenant exists but is not launched. PvP
// only at first (PvE is gated on an engine, like jieqi).
export function banqiEnabled(): boolean {
  return process.env.MISTBOARD_BANQI_ENABLED === 'true';
}

// FFQ runtime kill switch. Admission remains admin-only until the final
// publicSurface launch; correspondence keeps its independent admin gate.
export function ffqBanqiEnabled(): boolean {
  return process.env.MISTBOARD_FFQ_BANQI_ENABLED === 'true';
}

// Jungle / Dou Shou Qi (斗兽棋, perfect-information 7×9 animal-rank game) live
// rooms. Server-side opt-in, default off — the tenant exists but is not launched.
// PvP-only at first (the in-process α-β bot + rated pool come later).
export function jungleEnabled(): boolean {
  return process.env.MISTBOARD_JUNGLE_ENABLED === 'true';
}

// Flip Jungle (翻翻兽棋, 4×4 flip animal chess, symmetric hidden-identity) live
// rooms. Server-side opt-in, default off — the tenant exists but is not launched.
// PvP-only at first (the belief bot comes later).
export function jungleFlipEnabled(): boolean {
  return process.env.MISTBOARD_JUNGLE_FLIP_ENABLED === 'true';
}

// Three Kingdoms Banqi runtime kill-switch, off by default. When enabled it
// admits everyone; coordinate the flag with the publicSurface launch release.
export function threeKingdomsBanqiEnabled(): boolean {
  return process.env.MISTBOARD_THREE_KINGDOMS_BANQI_ENABLED === 'true';
}

// Gomoku runtime kill-switch, off by default. It admits everyone when enabled;
// coordinate it with the publicSurface launch release, never before the flip.
export function gomokuEnabled(): boolean {
  return process.env.MISTBOARD_GOMOKU_ENABLED === 'true';
}

// Go 9x9 (#1231) runtime switch, off by default and off in prod while Go is
// admin only: only admins are admitted (go-access.ts). Listings, ratings and TV
// derive from publicSurface alone. The public launch turns both on together.
export function goEnabled(): boolean {
  return process.env.MISTBOARD_GO_ENABLED === 'true';
}

// Chinese Checkers (#1232) runtime kill switch, off by default. The spec is
// public, so listings, ratings and TV derive from publicSurface alone; this
// flag admits play. Keep it on in prod: off, the site lists a game nobody can
// start.
export function chineseCheckersEnabled(): boolean {
  return process.env.MISTBOARD_CHINESE_CHECKERS_ENABLED === 'true';
}

// Correspondence (days-per-move) dark chess on the variant-tenant stack.
// Server-side opt-in: gates room creation; existing dchx_ rooms keep routing
// if the flag flips off. Correspondence is account-gated and invite-link
// only at C1.
export function correspondenceEnabled(): boolean {
  return process.env.MISTBOARD_CORRESPONDENCE_ENABLED === 'true';
}

// The account that offers itself as a correspondence opponent on /correspondence
// ("Play Brian"), by handle. Unset or blank: the card is hidden and the host
// route answers 404. Set 2026-10-23.
export function correspondenceHostHandle(): string | null {
  const handle = process.env.MISTBOARD_CORRESPONDENCE_HOST_HANDLE?.trim().replace(/^@/, '');
  return handle ? handle : null;
}

// Automated bot-vs-bot (engine-vs-engine) game generation. Server-side opt-in,
// default off. This gates only GENERATION of EvE games (the in-server scheduler
// that tops up a backlog of xiangqi EvE tasks for the worker to drain). It is
// deliberately independent of xiangqiEnabled(), which gates whether those games
// become VISIBLE in the /watch Engines channel — so games can be pre-generated
// to warm the feed before the xiangqi launch flag flips. See #196.
export function botVsBotEnabled(): boolean {
  return process.env.MISTBOARD_BOT_VS_BOT_ENABLED === 'true';
}

// Global lobby chat on the homepage (gate-cleared 2026-07-02, ships OFF).
// This env flag is also the kill switch: flipping it off in Railway and
// redeploying disables reads and posts in one move (the widget hides itself
// when the API reports disabled).
export function lobbyChatEnabled(): boolean {
  return process.env.MISTBOARD_LOBBY_CHAT_ENABLED === 'true';
}

// Translate buttons on forum topic titles and post bodies (130). Ships OFF.
// Needs both the explicit flag and a model API key in the environment; the
// key's presence is all this reads (never its value). The flag is the kill
// switch: off in Railway and redeploy hides the buttons and 503s the route.
export function forumTranslationEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.MISTBOARD_FORUM_TRANSLATION_ENABLED === 'true' && Boolean(env.ANTHROPIC_API_KEY);
}
