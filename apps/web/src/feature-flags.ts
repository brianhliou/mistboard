// Client build-time gates for hidden or prelaunch surfaces. Most dev defaults
// stay on for local parity with launched variants; parked surfaces use explicit
// opt-in only so they do not reappear in active product UI by accident.

export function darkXiangqiEnabled(): boolean {
  return import.meta.env.DEV || import.meta.env.VITE_DARK_XIANGQI_ENABLED === 'true';
}

// Standard (open-information) Xiangqi (9x10) play surface. Always on in dev for
// local parity; in prod/staging it stays hidden until the build opts in. The
// server gates room creation independently (MISTBOARD_XIANGQI_ENABLED), so an
// off web flag never strands a live room.
export function xiangqiEnabled(): boolean {
  return import.meta.env.DEV || import.meta.env.VITE_XIANGQI_ENABLED === 'true';
}

// Fortress Xiangqi (7x8 xiangqi-with-a-pocket). Launched: always on (the server
// MISTBOARD_FORTRESS_XIANGQI_ENABLED flag remains the runtime kill-switch for
// room creation).
export function fortressXiangqiEnabled(): boolean {
  return true;
}

// Duck Xiangqi renderer. The SERVER flag gates whether rooms can be created at
// all; this one only gates the client build, so it stays on and the tenant is
// hidden by its registry surface + the server flag.
// Hong Kong mahjong. Off by default, and the flag is only half the gate: the
// variant is also on the per-account allowlist server-side, so turning this on
// renders the table for people who hold a grant and for nobody else.
export function mahjongEnabled(): boolean {
  return import.meta.env.VITE_MAHJONG_ENABLED === 'true';
}

// Xiangqi mahjong (the 32-tile, two-player game). Off by default and gated
// exactly like Hong Kong mahjong: the server flag, plus the per-account
// allowlist, so turning this on renders the table only for grant holders.
export function xiangqiMahjongEnabled(): boolean {
  return import.meta.env.VITE_XIANGQI_MAHJONG_ENABLED === 'true';
}

// Three Kingdoms Banqi build-time play gate, off by default. Public content
// follows publicSurface; coordinate the flag with the launch release.
export function threeKingdomsBanqiEnabled(): boolean {
  return import.meta.env.VITE_THREE_KINGDOMS_BANQI_ENABLED === 'true';
}

// Gomoku build-time play gate, off by default, including in dev. Public
// listings derive from publicSurface; coordinate this flag with the launch.
export function gomokuEnabled(): boolean {
  return import.meta.env.VITE_GOMOKU_ENABLED === 'true';
}

// Go 9x9 (#1231) build-time switch, off in prod while Go is admin only. Off by
// default; dev.mjs mirrors the server flag (on in dev through the product
// profile) into it. With it off only an admin is offered Go (go-access.ts), and
// the server's goAdmits is the gate. The public launch turns it on.
export function goEnabled(): boolean {
  return import.meta.env.VITE_GO_ENABLED === 'true';
}

// Chinese Checkers (#1232) build-time kill switch. The spec is public; this
// flag shows its play surfaces and pages. Off by default; dev.mjs mirrors the
// server flag (on in dev through the product profile) into it.
export function chineseCheckersEnabled(): boolean {
  return import.meta.env.VITE_CHINESE_CHECKERS_ENABLED === 'true';
}

// jqe, the jieqi bot above AB-JChess. Off by default and never on in dev: the
// server holds the engine behind MISTBOARD_JQE_ENABLED until its author's OK, and
// this build flag only adds it to the jieqi picker and the landing ladder.
export function jqeEnabled(): boolean {
  return import.meta.env.VITE_JQE_ENABLED === 'true';
}

// AB-JChess as the browser's jieqi analysis engine (#800), on by default since
// 2026-11-27, with PikaJieQi as the fallback when it cannot start. A build with
// VITE_ABJCHESS_CEVAL_ENABLED=false puts PikaJieQi back for everyone;
// `?engine=pikajieqi` does it for one page and `?engine=abjchess` forces it on.
export function abjchessCevalEnabled(search: string = pageSearch()): boolean {
  const engine = new URLSearchParams(search).get('engine');
  if (engine === 'abjchess') return true;
  if (engine === 'pikajieqi') return false;
  return import.meta.env.VITE_ABJCHESS_CEVAL_ENABLED !== 'false';
}

function pageSearch(): string {
  return typeof location === 'undefined' ? '' : location.search;
}

// Crazyhouse Xiangqi renderer. Launched: always on, like fortress and atomic
// (the server MISTBOARD_CRAZYHOUSE_XIANGQI_ENABLED flag remains the runtime
// kill-switch for room creation).
export function crazyhouseXiangqiEnabled(): boolean {
  return true;
}

export function duckXiangqiEnabled(): boolean {
  return true;
}

// Atomic Xiangqi renderer. Same split as duck: the SERVER flag gates room
// creation, this only gates the client build, and the variant is hidden by its
// registry surface (no menu entry) plus the server flag.
export function atomicXiangqiEnabled(): boolean {
  return true;
}

// Identity-hidden jieqi (揭棋) play surface. Always on in dev for convenience
// (like correspondence); in prod/staging it is hidden unless the
// build opts in.
export function jieqiEnabled(): boolean {
  return import.meta.env.DEV || import.meta.env.VITE_JIEQI_ENABLED === 'true';
}

// Banqi (8x4 Chinese Dark Chess, symmetric hidden-identity) play surface. Always
// on in dev for convenience; in prod/staging it is hidden unless the build opts
// in; mirrors the jieqi gate.
export function banqiEnabled(): boolean {
  return import.meta.env.DEV || import.meta.env.VITE_BANQI_ENABLED === 'true';
}

// Fanfanqi stays off unless the build sets this flag, even in dev. The server
// has its own flag; this one only enables the renderer when routed.
export function ffqBanqiEnabled(): boolean {
  return import.meta.env.VITE_FFQ_BANQI_ENABLED === 'true';
}

// Jungle / Dou Shou Qi (perfect-information 7×9 animal-rank game) play surface.
// Launched: always on (the server MISTBOARD_JUNGLE_ENABLED flag remains the runtime
// kill-switch for room creation).
export function jungleEnabled(): boolean {
  return true;
}

// Flip Jungle (翻翻兽棋, 4×4 flip animal chess) play surface. Launched: always on
// (the server MISTBOARD_JUNGLE_FLIP_ENABLED flag remains the runtime kill-switch).
export function jungleFlipEnabled(): boolean {
  return true;
}

// Correspondence (days-per-move) entry points. Launched: on by default, with
// MISTBOARD_CORRESPONDENCE_ENABLED on the server as the runtime kill-switch
// (same shape as the launched variants above). The web side only decides
// whether the entry points are OFFERED, so a build that ships ahead of the
// server flag degrades rather than breaks: the seek route answers 404
// correspondence_disabled and the lobby tab falls back to its coming-soon line.
// VITE_CORRESPONDENCE_ENABLED=false still hides the surface for a build.
export function correspondenceEnabled(): boolean {
  return import.meta.env.VITE_CORRESPONDENCE_ENABLED !== 'false';
}

// The coordinate + notation trainer (/learn/coordinates). Built and tested, but
// PARKED: it is not linked from the nav, not in the sitemap, and the server
// drops it from isClientRoute so a prod direct hit lands on the branded 404
// shell. On in dev so the code stays reachable and cannot rot silently.
// Read #327 before unparking: the site offers four notations and the drill
// covers two, and an ICCS reader would be taught every rank off by one.
export function coordinateTrainerEnabled(): boolean {
  return import.meta.env.DEV || import.meta.env.VITE_COORDINATE_TRAINER_ENABLED === 'true';
}
