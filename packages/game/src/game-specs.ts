import type { VariantId } from './types.js';

export type GameFamilyId =
  | 'chess'
  | 'xiangqi'
  | 'jungle'
  | 'mahjong'
  | 'gomoku'
  | 'go'
  | 'chinese-checkers';
export type BoardGeometryId =
  | 'chess-8x8'
  | 'xiangqi-9x10'
  | 'banqi-8x4'
  | 'banqi-4x8'
  | 'jungle-7x9'
  | 'jungle-flip-4x4'
  | 'three-kingdoms-banqi-9x5'
  | 'gomoku-15x15'
  // Go on the 9x9 board, the only size offered (#1231); stones sit on points.
  | 'go-9x9'
  // Two-player Chinese checkers: the 121-hole six-pointed star.
  | 'chinese-checkers-star-121'
  | 'xiangqi-7x8'
  // Mahjong has no board. This dimension names the material instead: the 144
  // tiles, being the 136 core plus eight flowers. Forcing a geometry here would
  // be a fiction, and the honest alternative is to say what is actually shared.
  | 'mahjong-144'
  // Xiangqi mahjong: 32 tiles, no board at all.
  | 'xiangqi-mahjong-32';
export type MovementRulesId =
  // Freestyle: place a stone on an empty intersection; stones never move.
  | 'gomoku-freestyle'
  // Go: place a stone on an empty point; groups with no liberty are removed;
  // suicide and positional superko are illegal (variants-go.ts).
  | 'go'
  // Chinese checkers: one step to an adjacent hole, or a chain of hops over
  // single pieces of either colour.
  | 'chinese-checkers-hops'
  // Draw, discard, and claim out of turn. Nothing moves on a board.
  | 'mahjong-hk'
  | 'xiangqi-mahjong'
  | 'orthodox-chess'
  | 'xiangqi'
  | 'banqi'
  // FFQ: banqi's rank ladder with capture-only cannons and friendly covered captures.
  | 'ffq-banqi'
  | 'jungle'
  | 'jungle-flip'
  // Banqi's piece geometry on 9x5 with no rank ladder (any piece takes any
  // face-up enemy) and a capture-points score (variants-three-kingdoms-banqi.ts).
  | 'three-kingdoms-banqi'
  | 'fortress-xiangqi'
  // Duck Xiangqi: standard xiangqi geometry plus a shared, uncapturable duck
  // that moves every turn. Its own movement id because the duck is an ordinary
  // blocking piece for every xiangqi geometry at once - it screens for cannons,
  // blocks the horse's leg and the elephant's eye, and breaks a general file.
  | 'duck-xiangqi'
  // Atomic Xiangqi: standard xiangqi geometry, and a capture is an explosion
  // that takes the capturer, the target and the four orthogonal neighbours
  // (soldiers survive; a cannon's shot takes only its target). Its own
  // movement id because the capture rule changes what every piece can legally
  // do: a capture beside your own general is not a move.
  | 'atomic-xiangqi'
  // Crazyhouse Xiangqi: xiangqi geometry with advisors and elephants free on
  // their own half, and a captured piece joins the capturer's hand to be
  // dropped back. Its own movement id because a turn may be a drop.
  | 'crazyhouse-xiangqi';
// 'last-mover': win by leaving the opponent with no legal move (banqi). The
// general is NOT royal — capturing it does not end the game (the opponent flips
// or plays on) — so this subsumes "all pieces captured" and stalemate alike.
export type ObjectiveRulesId =
  // Five or more consecutive stones in any of the four line directions.
  | 'five-in-a-row'
  // Go: area scoring (stones plus surrounded points) with komi, after two
  // passes and agreement on dead stones.
  | 'area-score'
  // Chinese checkers: move all your pieces into the opposite corner (the
  // kernel's 'all-pieces-home' rule, the default since 2026-12-04; the old
  // filled-target rule stays a kernel parameter only).
  | 'all-pieces-home'
  | 'king-capture'
  | 'general-capture'
  | 'checkmate'
  | 'last-mover'
  // FFQ banqi: deplete the opponent's HP; no legal move also loses.
  | 'hp-depletion'
  // 'den-or-race': win by moving a piece into the opponent's den OR capturing all
  // their pieces (Jungle / Dou Shou Qi). No royal piece; perfect information.
  | 'den-or-race'
  // Mahjong: assemble four sets and a pair from a concealed hand. No royal
  // piece, no capture, and no position to win on.
  | 'four-sets-and-a-pair'
  // Xiangqi mahjong: five tiles, one set and a pair.
  | 'one-set-and-a-pair'
  // Three Kingdoms banqi: first to 100 capture points; the 40-ply no-progress
  // count settles it on score; no legal move loses.
  | 'score-target';
// 'open' = perfect-information; 'dark' is
// fog of war (positions hidden); 'hidden-identity' is jieqi/banqi (positions
// public, piece identities hidden until revealed).
// 'concealed-hands' is mahjong: there are no positions to hide, so the
// distinction is per-seat rather than per-square. Every seat's tiles are
// private to that seat, the wall is private to everyone, and discards and
// claimed sets are public the moment they are made.
export type VisibilityRulesId = 'dark' | 'open' | 'hidden-identity' | 'concealed-hands';
export type SetupRulesId =
  | 'empty'
  | 'standard'
  // Chinese checkers: fifteen pieces each in opposite corners.
  | 'chinese-checkers-15'
  | 'double-fischer-random'
  | 'jieqi-deal'
  | 'banqi-deal'
  // FFQ: fixed Red/Black seats, with squares 6, 15, 16 and 25 face up.
  | 'ffq-banqi-deal'
  | 'jungle-standard'
  | 'jungle-flip-deal'
  | 'three-kingdoms-banqi-deal'
  | 'fortress-standard'
  // Crazyhouse Xiangqi: xiangqi's array without advisors and elephants, which
  // start in each side's hand.
  | 'defenders-in-hand'
  | 'mahjong-deal'
  // Xiangqi mahjong: eight pre-shuffled walls, one per hand of the match.
  | 'xiangqi-mahjong-deal';
export type ReserveRulesId = 'none' | 'crazyhouse';
export type DropPolicyId =
  | 'none'
  | 'any-legal-square'
  | 'not-enemy-palace'
  // Fortress Xiangqi flagship: attackers (chariot/horse/cannon/soldier/treasure)
  // parachute anywhere incl. the enemy half; defenders (advisor/elephant) drop
  // only where they may legally stand (palace / own half).
  | 'attacker-anywhere-defender-home'
  // Crazyhouse Xiangqi: a piece drops on any empty point (advisors and
  // elephants on their own half, everything else anywhere), check and mate
  // allowed.
  | 'standing-point'
  | 'seen-squares-only';
export type GameSpecSurface = 'hidden' | 'beta' | 'casual' | 'rated';
/**
 * `live`: built and served (offered or hidden, per publicSurface). `future`: an
 * id reserved ahead of a serving runtime (a rules kernel may exist).
 * `retired`: was launched, is closed to new
 * games. Every create path refuses it (the request gate's 410
 * `retired_game_spec`, and createTenantRuntimeRoom as the backstop), every
 * listing omits it, and `npm run variants` lists it only under `--all`. Its
 * tenant stays registered on both sides, so a game in progress finishes and
 * every finished game still replays, exports and embeds; its rules page stays
 * up by URL, unlisted and unindexed. Deleting a retired variant's code is a
 * separate, later job (docs-private/variant-retirement-plan.md, #396); a
 * deleted variant has no spec at all.
 */
export type GameSpecRuntimeStatus = 'live' | 'future' | 'retired';

export type RatingPoolBaseId =
  // Migration 188 added Gomoku to the user_ratings CHECK.
  // Allowlisted: rated, off every public rating surface.
  | 'gomoku'
  // Reserved metadata only, like ffq_banqi: Go is casual against the bot and
  // has no user_ratings CHECK entry, RatingVariant or RATED_POOL_BASES slot.
  | 'go'
  | 'fog'
  | 'dark_xiangqi'
  | 'jieqi'
  | 'banqi'
  | 'jungle'
  | 'jungle_flip'
  // Migration 195 adds the live Three Kingdoms Banqi pool.
  | 'three_kingdoms_banqi'
  // Reserved metadata only; excluded from RatingVariant and RATED_POOL_BASES.
  | 'ffq_banqi'
  | 'fortress_xiangqi'
  | 'mahjong_hk'
  // Migration 168 added it to the user_ratings CHECK.
  | 'xiangqi_mahjong'
  | 'xiangqi'
  // Owes a user_ratings CHECK migration adding 'duck_xiangqi' before it is rated.
  | 'duck_xiangqi'
  // Migration 147 added it to the user_ratings CHECK.
  | 'atomic_xiangqi'
  // Migration 158 added it to the user_ratings CHECK.
  | 'crazyhouse_xiangqi'
  // Migration 220 added it to the user_ratings CHECK (#1232).
  | 'chinese_checkers';

export type GameSpecId =
  // Freestyle Gomoku, with runtime admission controlled by the server flag.
  | 'gomoku'
  // Go 9x9 against the bot (#1231). Hidden and behind MISTBOARD_GO_ENABLED: not
  // launched, on no listing, refused by the request gate while the flag is off.
  // Rules: packages/game/src/variants-go.ts; bot: go-bot.ts.
  | 'go'
  | 'dark-chess'
  | 'dark-xiangqi'
  | 'jieqi'
  | 'banqi'
  // Fanfanqi: public casual live play with hidden identities and HP scoring.
  | 'ffq-banqi'
  | 'jungle'
  | 'jungle-flip'
  // Three Kingdoms banqi (三國暗棋, #628): banqi's pieces on a 9x5 board, scored to
  // 100. Rated human PvP; runtime flags remain kill-switches. Rules engine:
  // packages/game/src/variants-three-kingdoms-banqi.ts.
  | 'three-kingdoms-banqi'
  | 'fortress-xiangqi'
  // Duck Xiangqi: Duck Chess's shared blocker on the xiangqi board. Rules engine:
  // packages/game/src/variants-duck-xiangqi.ts. Design notes and the balance
  // measurement: docs-private/duck-xiangqi/.
  | 'duck-xiangqi'
  // Atomic Xiangqi: Atomic Chess's explosion on the xiangqi board, with the
  // cannon-shot rules the variant lab arrived at. Rules engine:
  // packages/game/src/variants-atomic-xiangqi.ts. Design decisions and the
  // engine measurements: docs-private/variant-lab/atomic-xiangqi/. Unlisted:
  // reachable by URL and from its rules page only.
  | 'atomic-xiangqi'
  // Crazyhouse Xiangqi: xiangqi where a captured piece joins the capturer's
  // hand and may be dropped back, and the advisors and elephants start in
  // hand. Rules engine: packages/game/src/variants-crazyhouse-xiangqi.ts;
  // engine: stock Fairy-Stockfish with apps/server/src/crazyhouse-xiangqi.ini.
  // Design and measurements: docs-private/drop-game-lab/fullboard/
  // (s9-hand-free-check).
  | 'crazyhouse-xiangqi'
  // Standard (open-information) Xiangqi — ordinary 9x10 Chinese chess. The
  // open-info sibling of Dark Xiangqi; check-aware legality + checkmate via the
  // elephantops CHECKED path (packages/game/src/variants-xiangqi-standard.ts).
  | 'xiangqi'
  // Hong Kong mahjong. Playable behind a server flag AND a per-account grant;
  // runtimeStatus is 'future' because nothing is built behind it yet.
  | 'mahjong'
  // Xiangqi mahjong (象棋麻將), the 32-tile two-player Taiwan game.
  | 'xiangqi-mahjong'
  // Two-player Chinese checkers (#1232). Unlaunched: publicSurface 'hidden',
  // reachable only with MISTBOARD_CHINESE_CHECKERS_ENABLED (server) and
  // VITE_CHINESE_CHECKERS_ENABLED (web). Bot, invite, lobby and correspondence;
  // games between people may be rated. Rules engine: packages/game/src/variants-chinese-checkers.ts.
  | 'chinese-checkers'
  // Standard chess, STUDY-ONLY (set 2026-09-20). Exists so chess studies can be
  // written, reviewed and embedded (the shallow-labels puzzles on the blog);
  // never playable here: no tenant on either side, the request gate answers
  // 501, no rules page, no menu entry. Kernel: standardChessVariant
  // (packages/game/src/variants.ts), the same one Fog Chess builds on.
  | 'chess';
export type GameSpecLookupId = GameSpecId;

export type GameSpec = {
  id: GameSpecId;
  publicName: string;
  family: GameFamilyId;
  board: BoardGeometryId;
  movement: MovementRulesId;
  objective: ObjectiveRulesId;
  visibility: VisibilityRulesId;
  setup: SetupRulesId;
  reserves: ReserveRulesId;
  dropPolicy: DropPolicyId;
  ratingPoolBase: RatingPoolBaseId;
  publicSurface: GameSpecSurface;
  runtimeStatus: GameSpecRuntimeStatus;
  // Active rating pool flag: true ⇒ this spec's ratingPoolBase is one of the
  // currently-rated pools (RATED_POOL_BASES derives from this). Casual-only
  // specs omit it. Gated globally by MISTBOARD_RATED_ENABLED regardless.
  rated?: boolean;
  legacyLiveRoom?: {
    variant: VariantId;
  };
};

export const DARK_CHESS_SPEC_ID = 'dark-chess' satisfies GameSpecId;
export const DARK_XIANGQI_SPEC_ID = 'dark-xiangqi' satisfies GameSpecId;
export const JIEQI_SPEC_ID = 'jieqi' satisfies GameSpecId;
export const BANQI_SPEC_ID = 'banqi' satisfies GameSpecId;
export const FFQ_BANQI_SPEC_ID = 'ffq-banqi' satisfies GameSpecId;
export const MAHJONG_SPEC_ID = 'mahjong' satisfies GameSpecId;
export const XIANGQI_MAHJONG_SPEC_ID = 'xiangqi-mahjong' satisfies GameSpecId;
export const JUNGLE_SPEC_ID = 'jungle' satisfies GameSpecId;
export const JUNGLE_FLIP_SPEC_ID = 'jungle-flip' satisfies GameSpecId;
export const THREE_KINGDOMS_BANQI_SPEC_ID = 'three-kingdoms-banqi' satisfies GameSpecId;
export const FORTRESS_XIANGQI_SPEC_ID = 'fortress-xiangqi' satisfies GameSpecId;
export const XIANGQI_SPEC_ID = 'xiangqi' satisfies GameSpecId;
export const DUCK_XIANGQI_SPEC_ID = 'duck-xiangqi' satisfies GameSpecId;
export const ATOMIC_XIANGQI_SPEC_ID = 'atomic-xiangqi' satisfies GameSpecId;
export const CRAZYHOUSE_XIANGQI_SPEC_ID = 'crazyhouse-xiangqi' satisfies GameSpecId;
export const CHESS_SPEC_ID = 'chess' satisfies GameSpecId;
export const GOMOKU_SPEC_ID = 'gomoku' satisfies GameSpecId;
export const GO_SPEC_ID = 'go' satisfies GameSpecId;
export const CHINESE_CHECKERS_SPEC_ID = 'chinese-checkers' satisfies GameSpecId;

// Specs that may be played by correspondence (days-per-move), in display order. The
// SINGLE source of truth shared by the server's fail-closed allowlist
// (CORRESPONDENCE_ELIGIBLE_SPECS builds its Set from this) and the web variant pickers, so
// the two can never drift. This is a product decision, not a capability: the list was
// hidden-info-only under fork-6, then opened to perfect-info xiangqi on 2026-07-04 (casual
// -only at the time) — see the comment on CORRESPONDENCE_ELIGIBLE_SPECS. A new member also
// needs a tenant that supplies both a seek factory and a deadline sweeper
// (correspondence-eligibility.test.ts). Whether a member may also be RATED by
// correspondence is isCorrespondenceRatedSpec below.
//
// Every launched two-player variant since 2026-10-02 (Brian: "all of them should
// support it"). Xiangqi and Fog Chess keep the first two places (the original
// pair, and the pickers' default); the rest follow CANONICAL_VARIANT_ORDER.
// Mahjong (four seats, account-allowlisted), Xiangqi Mahjong (below) and
// study-only chess stay out.
//
// This is the list of specs that CAN be played by correspondence. Which of them
// are public (CORRESPONDENCE_ELIGIBLE_SPEC_IDS) and which only admit allowlisted
// accounts (CORRESPONDENCE_ALLOWLISTED_SPEC_IDS) is decided by each spec's
// publicSurface, the launch switch: both lists are derived below GAME_SPECS.
const CORRESPONDENCE_PLAYABLE_SPEC_IDS: readonly GameSpecId[] = [
  XIANGQI_SPEC_ID,
  DARK_CHESS_SPEC_ID,
  JIEQI_SPEC_ID,
  BANQI_SPEC_ID,
  DUCK_XIANGQI_SPEC_ID,
  CRAZYHOUSE_XIANGQI_SPEC_ID,
  DARK_XIANGQI_SPEC_ID,
  JUNGLE_SPEC_ID,
  JUNGLE_FLIP_SPEC_ID,
  GOMOKU_SPEC_ID,
  FFQ_BANQI_SPEC_ID,
  THREE_KINGDOMS_BANQI_SPEC_ID,
  // Go 9x9 (#1231): casual only, and restricted while its spec is hidden, so
  // only admin accounts are offered it (correspondence-access.ts goAdmits).
  GO_SPEC_ID,
  // Chinese checkers (#1232): restricted while its spec is hidden, so only a
  // server with MISTBOARD_CHINESE_CHECKERS_ENABLED admits it; rated allowed.
  CHINESE_CHECKERS_SPEC_ID,
  // Xiangqi Mahjong is held out at launch (Brian, 2026-10-25: "let's not support
  // correspondence for this variant yet"). Its tenant keeps the correspondence
  // binding and its tests, so opening it again is adding XIANGQI_MAHJONG_SPEC_ID here.
];

// Specs that may ALSO be played by correspondence, but only by accounts the
// per-account variant allowlist admits (variant_access_grants, migration 139), and
// only casual: the correspondence-playable specs still on the playtest allowlist.
// Kept apart from CORRESPONDENCE_ELIGIBLE_SPEC_IDS on purpose: that list is public
// (the /correspondence copy names it, anonymous pickers offer it) and feeds
// isCorrespondenceRatedSpec, and an allowlisted playtest variant must be neither.
// The server admits a seek, challenge or accept on one of these only when every
// account involved holds the grant (routes/correspondence-seeks.ts); the web
// pickers offer it only to a signed-in account that looks granted. Derived below
// GAME_SPECS (deriveLaunchLists).
export function isCorrespondenceAllowlistedSpec(id: string | null | undefined): boolean {
  return !!id && CORRESPONDENCE_ALLOWLISTED_SPEC_IDS.includes(id as GameSpecId);
}

// Specs a study chapter may hold, in display order. The SINGLE source of truth
// shared by the server's fail-closed route allowlist (routes/studies.ts) and the
// web study catalog, so a chapter the API accepts always has a board to render it.
// Membership is a CAPABILITY, not a product call: a variant qualifies once it has
// a tree-review stack (adapter + presentation in apps/web/src/review/) AND a
// reproducible start position. Hidden-deal variants persist their deal or
// public opening observations instead of replaying against a fresh deal.
export const STUDY_ELIGIBLE_SPEC_IDS: readonly GameSpecId[] = [
  XIANGQI_SPEC_ID,
  JIEQI_SPEC_ID,
  BANQI_SPEC_ID,
  FFQ_BANQI_SPEC_ID,
  // Three Kingdoms banqi (#628): a tree-review stack (review/three-kingdoms-banqi-
  // review.ts) and a dealt FEN (three-kingdoms-banqi-fen.ts) pinning the deal in
  // the chapter root. Launched studies are public, like the casual game.
  THREE_KINGDOMS_BANQI_SPEC_ID,
  // Duck Xiangqi qualifies on the same two counts as the rest: it has a
  // tree-review stack (review/duck-xiangqi-tree-adapter.ts + -review.ts) and a
  // deterministic start position spellable as a FEN (duck-xiangqi-fen.ts, whose
  // seventh field carries the duck). Slotted at its canonical position, not
  // appended: study-catalog.test.ts asserts the picker built from this list is
  // sorted by canonicalVariantOrderIndex.
  DUCK_XIANGQI_SPEC_ID,
  // Crazyhouse Xiangqi: a tree-review stack (review/crazyhouse-xiangqi-tree-
  // adapter.ts + -review.ts) and the standard start; a chapter's rootFen
  // carries both hands in the pocket brackets.
  CRAZYHOUSE_XIANGQI_SPEC_ID,
  DARK_XIANGQI_SPEC_ID,
  DARK_CHESS_SPEC_ID,
  JUNGLE_SPEC_ID,
  JUNGLE_FLIP_SPEC_ID,
  // Gomoku: the tree review accepts a canonical position, including a dealt
  // opening and either side to move. Public since launch; no admin-only gate.
  GOMOKU_SPEC_ID,
  // Go 9x9 (#1231): a tree-review stack (review/go-review.ts) and a position
  // string (goPosition) for its start. Unlaunched, so it sorts with the
  // unlisted specs and its studies are admin-only (ADMIN_ONLY_STUDY_SPEC_IDS).
  GO_SPEC_ID,
  // Chinese checkers (#1232): a tree-review stack (review/chinese-checkers-
  // review.ts) and the kernel's position string as its start. Unlaunched, so
  // FLAG_GATED_STUDY_SPEC_IDS below hides every study of it while its flag is
  // off. Off the shelf, so it sorts after the shelf like the retired ones.
  CHINESE_CHECKERS_SPEC_ID,
  // Retired 2026-10-11 (Fortress; Atomic, which has a tree-review stack over the
  // standard board and start): off the canonical order, so at the tail. They
  // stay eligible so existing chapters keep loading; the picker no longer
  // offers them for a new one.
  FORTRESS_XIANGQI_SPEC_ID,
  ATOMIC_XIANGQI_SPEC_ID,
  // Standard chess: a tree-review stack (review/chess-tree-adapter.ts +
  // chess-review.ts) and an ordinary chess FEN. The only spec that is
  // study-eligible without a play route; see the GameSpecId comment.
  CHESS_SPEC_ID,
];

/** Fail-closed membership test for {@link STUDY_ELIGIBLE_SPEC_IDS} — narrows an
 *  untrusted request string (or a persisted chapter's variant column). */
export function isStudyEligibleSpecId(value: string): value is GameSpecId {
  return (STUDY_ELIGIBLE_SPEC_IDS as readonly string[]).includes(value);
}

// Study-eligible specs whose studies only an admin may create, open or list
// until the variant's public launch (#628). The server refuses everyone else
// (routes/studies.ts: 403 on create, 404 on every read, filtered out of every
// list, the sitemap and the share cards); the create picker offers them only
// to an admin. A launch removes the id here in the same change that flips its
// publicSurface: game-specs.test.ts fails while an id is both listed here and
// public. The ids are plain [a-z0-9-] slugs, which the list queries rely on.
export const ADMIN_ONLY_STUDY_SPEC_IDS: readonly GameSpecId[] = [GO_SPEC_ID];

export function isAdminOnlyStudySpecId(value: string): boolean {
  return (ADMIN_ONLY_STUDY_SPEC_IDS as readonly string[]).includes(value);
}

// Study-eligible specs of an unlaunched variant that sits behind its own
// feature flag (#1232). While the flag is off a study of one does not exist
// for anyone, admins included: refused on create, 404 on every read, absent
// from every list, the sitemap and the share cards. Which flag belongs to which
// id, and whether it is on, is the server's and the web client's to say
// (their feature-flags.ts); this list only names the ids so every surface
// checks the same set. Plain [a-z0-9-] slugs, which the list queries rely on.
export const FLAG_GATED_STUDY_SPEC_IDS: readonly GameSpecId[] = [CHINESE_CHECKERS_SPEC_ID];

export function isFlagGatedStudySpecId(value: string): boolean {
  return (FLAG_GATED_STUDY_SPEC_IDS as readonly string[]).includes(value);
}

// Single source of truth for variant DISPLAY order across every surface: the
// play-menu picker, the leaderboard/profile grids, the Mistboard TV watch rail,
// and the /rules rail. Only the current public product shelf is ranked here.
// Internal, retired, and deep-link-only specs remain valid GAME_SPECS but sort
// after the live shelf. The xiangqi family leads in popularity/product order,
// Fog Xiangqi bridges directly into Fog Chess, and the two Jungle games close
// the shelf together. This is the shelf in order; CANONICAL_VARIANT_ORDER
// (derived below GAME_SPECS) is the part of it whose spec is public.
const VARIANT_SHELF_ORDER: readonly GameSpecId[] = [
  // The Chinese-chess pillar first, in play order (2026-09-17 read: jieqi is
  // 59% of counted human games, xiangqi and banqi next), then the originals
  // (re-cut 2026-10-02 by Brian on 28 days of games started: duck 63, fog
  // xiangqi 36, fortress 16, atomic 9). Duck leads; crazyhouse and fortress sit
  // side by side so neither gets a placement edge until the 2026-10-30 read
  // decides between them; then atomic, then fog xiangqi, which bridges to fog
  // chess; then the rest of the games. Fortress and Atomic Xiangqi were retired
  // 2026-10-11 (Brian), which settled that read early: both are off the shelf
  // and sort with the unlisted specs.
  XIANGQI_SPEC_ID,
  JIEQI_SPEC_ID,
  // Banqi leads its family; Fanfanqi follows until it shows its own pull
  // (decided 2026-11-14, reversing the 2026-11-11 order).
  BANQI_SPEC_ID,
  FFQ_BANQI_SPEC_ID,
  // Keep the launched banqi family together.
  THREE_KINGDOMS_BANQI_SPEC_ID,
  DUCK_XIANGQI_SPEC_ID,
  CRAZYHOUSE_XIANGQI_SPEC_ID,
  DARK_XIANGQI_SPEC_ID,
  DARK_CHESS_SPEC_ID,
  JUNGLE_SPEC_ID,
  JUNGLE_FLIP_SPEC_ID,
  // Xiangqi Mahjong precedes Gomoku, the newest family on the public shelf.
  XIANGQI_MAHJONG_SPEC_ID,
  // Gomoku closes the public shelf after Xiangqi Mahjong.
  GOMOKU_SPEC_ID,
  // Study-only chess is deliberately absent: it is on no shelf, and an unlisted
  // spec sorts last, which is where the study picker should offer it.
];

/** Sort index for {@link CANONICAL_VARIANT_ORDER}; unlisted specs sort to the end. */
// Ranks by the whole shelf, not only its public part, so a shelf spec still in
// playtest sorts in its place for the admins who see it. Public specs keep the
// same relative order; anything off the shelf sorts after it.
export function canonicalVariantOrderIndex(id: GameSpecId): number {
  const index = VARIANT_SHELF_ORDER.indexOf(id);
  return index === -1 ? VARIANT_SHELF_ORDER.length : index;
}

export const GAME_SPECS: readonly GameSpec[] = [
  {
    // Standard chess, study-only. Registered so the fail-closed dispatch can
    // see it and studies can hold it; 'hidden' + no tenant + a bare gate entry
    // is what keeps it off every play surface. Not rated, never will be here.
    id: CHESS_SPEC_ID,
    publicName: 'Chess',
    family: 'chess',
    board: 'chess-8x8',
    movement: 'orthodox-chess',
    objective: 'checkmate',
    visibility: 'open',
    setup: 'standard',
    reserves: 'none',
    dropPolicy: 'none',
    // Nominal: no pool exists and `rated` is deliberately absent, so nothing
    // reads this. Shares Fog Chess's base rather than minting one that would
    // need a user_ratings CHECK migration for a game that cannot be played.
    ratingPoolBase: 'fog',
    publicSurface: 'hidden',
    runtimeStatus: 'live',
  },
  {
    id: DARK_CHESS_SPEC_ID,
    publicName: 'Fog Chess',
    family: 'chess',
    board: 'chess-8x8',
    movement: 'orthodox-chess',
    objective: 'king-capture',
    visibility: 'dark',
    setup: 'standard',
    reserves: 'none',
    dropPolicy: 'none',
    ratingPoolBase: 'fog',
    rated: true,
    publicSurface: 'casual',
    runtimeStatus: 'live',
    legacyLiveRoom: { variant: 'dark-chess' },
  },
  {
    // Fortress Xiangqi: "xiangqi with a pocket." 7x8 board, opposite-corner
    // palaces, faithful xiangqi movement plus the one new Treasure piece, and
    // crazyhouse drops (both-side attacker drops + the chasing rule).
    // Rules engine: packages/game/src/variants-fortress-xiangqi.ts.
    // Flagship of the 2026-07-03 xiangqi pivot (project_xiangqi_pivot_track):
    // promoted to a live public variant. Runtime kill-switch is the server flag
    // MISTBOARD_FORTRESS_XIANGQI_ENABLED (flip on to open room creation).
    id: FORTRESS_XIANGQI_SPEC_ID,
    publicName: 'Fortress',
    family: 'xiangqi',
    board: 'xiangqi-7x8',
    movement: 'fortress-xiangqi',
    objective: 'checkmate',
    visibility: 'open',
    setup: 'fortress-standard',
    reserves: 'crazyhouse',
    dropPolicy: 'attacker-anywhere-defender-home',
    ratingPoolBase: 'fortress_xiangqi',
    // Rating-ready like Dark Xiangqi / Banqi / Jieqi: the pool lights up the
    // moment the global rated flag flips.
    rated: true,
    // Retired 2026-10-11 (Brian): closed to new games, unlisted everywhere.
    // Finished games replay, the rules page is up by URL (noindex), and the
    // rating rows stay in the database, hidden from every listing.
    publicSurface: 'hidden',
    runtimeStatus: 'retired',
  },
  {
    // Standard (open-information) Xiangqi — ordinary 9x10 Chinese chess. The
    // open-info sibling of Dark Xiangqi: identical board/movement/setup, but
    // perfect information and check-aware (checkmate/stalemate terminal, not a
    // literal general capture). Rules engine:
    // packages/game/src/variants-xiangqi-standard.ts.
    id: XIANGQI_SPEC_ID,
    publicName: 'Xiangqi',
    family: 'xiangqi',
    board: 'xiangqi-9x10',
    movement: 'xiangqi',
    objective: 'checkmate',
    visibility: 'open',
    setup: 'standard',
    reserves: 'none',
    dropPolicy: 'none',
    ratingPoolBase: 'xiangqi',
    // Rating-ready (like Dark Xiangqi / Jieqi / Banqi): pool lights up when the
    // global rated flag flips. Ships flag-off, PvP-first, casual until then.
    rated: true,
    publicSurface: 'casual',
    runtimeStatus: 'live',
  },
  {
    id: DARK_XIANGQI_SPEC_ID,
    publicName: 'Fog Xiangqi',
    family: 'xiangqi',
    board: 'xiangqi-9x10',
    movement: 'xiangqi',
    objective: 'general-capture',
    visibility: 'dark',
    setup: 'standard',
    reserves: 'none',
    dropPolicy: 'none',
    ratingPoolBase: 'dark_xiangqi',
    // Rating-ready (like Banqi/Jieqi): the pool exists so it lights up the moment
    // the global rated flag flips. Launches PvP-first, casual until then.
    rated: true,
    publicSurface: 'casual',
    runtimeStatus: 'live',
  },
  {
    id: JIEQI_SPEC_ID,
    publicName: 'Jieqi',
    family: 'xiangqi',
    board: 'xiangqi-9x10',
    movement: 'xiangqi',
    objective: 'checkmate',
    visibility: 'hidden-identity',
    setup: 'jieqi-deal',
    reserves: 'none',
    dropPolicy: 'none',
    ratingPoolBase: 'jieqi',
    rated: true,
    publicSurface: 'casual',
    runtimeStatus: 'live',
  },
  {
    // Banqi (半棋 / Chinese Dark Chess): an 8x4 half-xiangqi board with the
    // xiangqi piece set, all face-down at start. Symmetric hidden-identity (both
    // seats see the same masked board; only the deal is hidden). Win by leaving
    // the opponent with no legal move — the general is not royal. Rules engine:
    // packages/game/src/variants-banqi.ts.
    id: BANQI_SPEC_ID,
    publicName: 'Banqi',
    family: 'xiangqi',
    board: 'banqi-8x4',
    movement: 'banqi',
    objective: 'last-mover',
    visibility: 'hidden-identity',
    setup: 'banqi-deal',
    reserves: 'none',
    dropPolicy: 'none',
    ratingPoolBase: 'banqi',
    rated: true,
    publicSurface: 'casual',
    runtimeStatus: 'live',
  },
  {
    // Public casual live play: fixed inks, four initial reveals, 60 HP,
    // capture-only cannons, 30-ply draw and four consecutive chases.
    // Ratings, public correspondence, studies and exports remain closed.
    id: FFQ_BANQI_SPEC_ID,
    publicName: 'Fanfanqi',
    family: 'xiangqi',
    board: 'banqi-4x8',
    movement: 'ffq-banqi',
    objective: 'hp-depletion',
    visibility: 'hidden-identity',
    setup: 'ffq-banqi-deal',
    reserves: 'none',
    dropPolicy: 'none',
    ratingPoolBase: 'ffq_banqi',
    publicSurface: 'casual',
    runtimeStatus: 'live',
  },
  {
    // Hong Kong Old Style (清章). Four seats, one human against three bots.
    // Parked for good (Brian, 2026-11-06): it never went public, so retiring it
    // takes nothing from a public player. Its tenant stays so a table in
    // progress finishes; a finished table never had a page.
    id: MAHJONG_SPEC_ID,
    publicName: 'Mahjong',
    family: 'mahjong',
    board: 'mahjong-144',
    movement: 'mahjong-hk',
    objective: 'four-sets-and-a-pair',
    visibility: 'concealed-hands',
    setup: 'mahjong-deal',
    reserves: 'none',
    dropPolicy: 'none',
    ratingPoolBase: 'mahjong_hk',
    publicSurface: 'hidden',
    runtimeStatus: 'retired',
  },
  {
    // Xiangqi mahjong (象棋麻將): the 32 xiangqi pieces as tiles, two players,
    // five-tile hands of one set and a pair, a six-hand match. Public for
    // search (Brian, 2026-10-25). Imports nothing from the HK mahjong package.
    // Rated (Brian, 2026-10-15): the rated unit is the whole match, since the
    // room finishes when the match does. Migration 168 added the pool to the
    // user_ratings CHECK. The pool stays off the leaderboard and profiles while
    // the spec is allowlisted (persistence-variant-access.ts).
    //
    // LAUNCH SWITCH: publicSurface below. 'hidden' keeps it a playtest
    // (allowlisted accounts only); 'casual' launches it, and every list that
    // names a public variant follows (deriveLaunchLists below, the server's
    // allowlist, rating pools, indexing and /stats, the web shelf, rules page,
    // leaderboard and profile). launch-switch.test.ts checks they agree. The
    // env gates (MISTBOARD_ / VITE_XIANGQI_MAHJONG_ENABLED) stay separate.
    id: XIANGQI_MAHJONG_SPEC_ID,
    publicName: 'Xiangqi Mahjong',
    family: 'mahjong',
    board: 'xiangqi-mahjong-32',
    movement: 'xiangqi-mahjong',
    objective: 'one-set-and-a-pair',
    visibility: 'concealed-hands',
    setup: 'xiangqi-mahjong-deal',
    reserves: 'none',
    dropPolicy: 'none',
    ratingPoolBase: 'xiangqi_mahjong',
    publicSurface: 'casual',
    runtimeStatus: 'live',
    rated: true,
  },
  {
    // Duck Xiangqi: W. D. Troyka's... no - Dr Tim Paulden's Duck Chess (2016),
    // applied to the 9x10 xiangqi board. A turn is a legal xiangqi move, then the
    // shared duck moves to any other empty point. The duck can never be captured
    // and is an ordinary blocking piece for every xiangqi geometry: it screens
    // for cannons, blocks the horse's leg and the elephant's eye, and breaks a
    // flying-general file.
    //
    // No check (you win by CAPTURING the general), the generals may still never
    // be left facing, stalemate is a LOSS (xiangqi's answer, the opposite of Duck
    // Chess's "fowling" rule), and 60 moves without a capture is a draw.
    //
    // Rules engine: packages/game/src/variants-duck-xiangqi.ts.
    // Design decisions D1-D9 and the balance measurement: docs-private/duck-xiangqi/.
    id: DUCK_XIANGQI_SPEC_ID,
    publicName: 'Duck Xiangqi',
    family: 'xiangqi',
    board: 'xiangqi-9x10',
    movement: 'duck-xiangqi',
    objective: 'general-capture',
    visibility: 'open',
    setup: 'standard',
    reserves: 'none',
    // The duck is not a drop: it has no reserve and is neither player's piece.
    dropPolicy: 'none',
    ratingPoolBase: 'duck_xiangqi',
    // Rating-ready like fortress: the pool lights up the moment the global
    // rated flag flips. Migration 142 added 'duck_xiangqi' to the user_ratings
    // CHECK, which is what makes this honest -- before it, a rated game failed
    // at the point of WRITING the result rather than of creating the game.
    rated: true,
    publicSurface: 'casual',
    runtimeStatus: 'live',
  },
  {
    // Atomic Xiangqi: a capture removes the capturer, the captured piece and
    // every piece on the four orthogonally adjacent points; soldiers survive a
    // blast; a cannon's capture removes only the cannon and its target. Check,
    // facing, stalemate and the sixty-ply clock are xiangqi's; perpetual check
    // loses, and for that law a blast threat on the general is check.
    //
    // Rules engine: packages/game/src/variants-atomic-xiangqi.ts. Why these
    // rules and not the plain port: docs-private/variant-lab/atomic-xiangqi/.
    //
    // Unlisted 2026-10-06 while the rules were reworked, then retired
    // 2026-10-11 (Brian): closed to new games, deep links and correspondence
    // included. Not in the play menu, News, rules rails, the rules index or the
    // sitemap, and no bot profile or Mistboard TV names it. Still reachable by
    // URL: the rules page (unindexed), the design articles, and every finished
    // game's replay. Rating rows stay in the database, hidden.
    id: ATOMIC_XIANGQI_SPEC_ID,
    publicName: 'Atomic Xiangqi',
    family: 'xiangqi',
    board: 'xiangqi-9x10',
    movement: 'atomic-xiangqi',
    objective: 'checkmate',
    visibility: 'open',
    setup: 'standard',
    reserves: 'none',
    dropPolicy: 'none',
    ratingPoolBase: 'atomic_xiangqi',
    publicSurface: 'hidden',
    runtimeStatus: 'retired',
    // Rating-ready like duck and fortress: the pool lights up under the global
    // rated flag. Migration 147 added 'atomic_xiangqi' to the user_ratings
    // CHECK, which is what makes this honest; before it, a rated game failed
    // at the point of WRITING the result rather than of creating the game.
    rated: true,
  },
  {
    // Crazyhouse Xiangqi: xiangqi, plus a captured piece goes to the
    // capturer's hand, and on your turn you may instead drop a piece from hand
    // onto any empty point (advisors and elephants: own half). They start
    // in hand and move anywhere on their own half; a drop may check and mate.
    // Checkmate, stalemate and the perpetual-check law are xiangqi's;
    // repetition counts the hands.
    //
    // Rules engine: packages/game/src/variants-crazyhouse-xiangqi.ts, tied to
    // the engine by fixtures/crazyhouse-xiangqi-parity.json.
    //
    // Public variant (launched from the admin-only playtest), rated through
    // Find opponent like every lobby variant; friend links and PvE stay casual.
    id: CRAZYHOUSE_XIANGQI_SPEC_ID,
    publicName: 'Crazyhouse Xiangqi',
    family: 'xiangqi',
    board: 'xiangqi-9x10',
    movement: 'crazyhouse-xiangqi',
    objective: 'checkmate',
    visibility: 'open',
    setup: 'defenders-in-hand',
    reserves: 'crazyhouse',
    dropPolicy: 'standing-point',
    ratingPoolBase: 'crazyhouse_xiangqi',
    publicSurface: 'casual',
    runtimeStatus: 'live',
    // Migration 158 added 'crazyhouse_xiangqi' to the user_ratings CHECK,
    // which is what makes this honest (the duck and atomic recipe).
    rated: true,
  },
  {
    // Jungle / Dou Shou Qi (斗兽棋): perfect-information 7×9 animal-rank game. Eight
    // ranked animals; win by entering the opponent's den or capturing all pieces.
    // Rated human PvP (own pool); PvE bot games stay unrated. Rules engine:
    // packages/game/src/variants-jungle.ts.
    id: JUNGLE_SPEC_ID,
    publicName: 'Jungle Chess',
    family: 'jungle',
    board: 'jungle-7x9',
    movement: 'jungle',
    objective: 'den-or-race',
    visibility: 'open',
    setup: 'jungle-standard',
    reserves: 'none',
    dropPolicy: 'none',
    ratingPoolBase: 'jungle',
    rated: true,
    publicSurface: 'casual',
    runtimeStatus: 'live',
  },
  {
    // Flip Jungle (翻翻兽棋): the 4x4 flip derivative of Dou Shou Qi. Symmetric
    // hidden-identity (both seats see the same masked board; only the deal is hidden),
    // like banqi. Equal-rank = 同归于尽 mutual destruction. Win by leaving the opponent
    // with no legal move. Rated human PvP (own pool); PvE bot games stay unrated.
    // Rules engine: packages/game/src/variants-jungle-flip.ts.
    id: JUNGLE_FLIP_SPEC_ID,
    publicName: 'Flip Jungle',
    family: 'jungle',
    board: 'jungle-flip-4x4',
    movement: 'jungle-flip',
    objective: 'last-mover',
    visibility: 'hidden-identity',
    setup: 'jungle-flip-deal',
    reserves: 'none',
    dropPolicy: 'none',
    ratingPoolBase: 'jungle_flip',
    rated: true,
    publicSurface: 'casual',
    runtimeStatus: 'live',
  },
  {
    // Three Kingdoms banqi: banqi's 32 pieces on 9x5 points, first to 100.
    // Rated human PvP and correspondence; PvE remains casual.
    id: THREE_KINGDOMS_BANQI_SPEC_ID,
    publicName: 'Three Kingdoms Banqi',
    family: 'xiangqi',
    board: 'three-kingdoms-banqi-9x5',
    movement: 'three-kingdoms-banqi',
    objective: 'score-target',
    visibility: 'hidden-identity',
    setup: 'three-kingdoms-banqi-deal',
    reserves: 'none',
    dropPolicy: 'none',
    ratingPoolBase: 'three_kingdoms_banqi',
    rated: true,
    publicSurface: 'casual',
    runtimeStatus: 'live',
  },
  {
    // Public freestyle Gomoku with rated live PvP. Server and build-time flags remain kill-switches.
    id: GOMOKU_SPEC_ID,
    publicName: 'Gomoku',
    family: 'gomoku',
    board: 'gomoku-15x15',
    movement: 'gomoku-freestyle',
    objective: 'five-in-a-row',
    visibility: 'open',
    setup: 'empty',
    reserves: 'none',
    dropPolicy: 'none',
    ratingPoolBase: 'gomoku',
    publicSurface: 'casual',
    runtimeStatus: 'live',
    rated: true,
  },
  {
    // Go 9x9 against the bot (#1231): built and served, not launched. Hidden
    // keeps it off every shelf, menu, sitemap and listing; the server serves it
    // only while MISTBOARD_GO_ENABLED is 'true'. Never rated (no `rated`, and its
    // pool base is reserved like ffq_banqi), never correspondence, no study.
    // Kernel defaults only: area scoring, komi 7.5.
    id: GO_SPEC_ID,
    publicName: 'Go',
    family: 'go',
    board: 'go-9x9',
    movement: 'go',
    objective: 'area-score',
    visibility: 'open',
    setup: 'empty',
    reserves: 'none',
    dropPolicy: 'none',
    ratingPoolBase: 'go',
    publicSurface: 'hidden',
    runtimeStatus: 'live',
  },
  {
    // Unlaunched (#1232): 'hidden' keeps it off every listing, and its own
    // flags admit play. No shelf slot, no playtest list. Studies are flag-gated
    // (FLAG_GATED_STUDY_SPEC_IDS). Rated live and correspondence play write its
    // own pool, which stays off every public rating surface while the spec is
    // hidden. Correspondence is restricted while hidden.
    id: CHINESE_CHECKERS_SPEC_ID,
    publicName: 'Chinese Checkers',
    family: 'chinese-checkers',
    board: 'chinese-checkers-star-121',
    movement: 'chinese-checkers-hops',
    objective: 'all-pieces-home',
    visibility: 'open',
    setup: 'chinese-checkers-15',
    reserves: 'none',
    dropPolicy: 'none',
    ratingPoolBase: 'chinese_checkers',
    publicSurface: 'hidden',
    runtimeStatus: 'live',
    rated: true,
  },
] as const;

const gameSpecsById = new Map<GameSpecId, GameSpec>(GAME_SPECS.map((spec) => [spec.id, spec]));
const gameSpecIds = new Set<string>(GAME_SPECS.map((spec) => spec.id));

/** Specs that were built and are not coming back. Derived from GAME_SPECS so
 *  there is one place that says it: the entry's runtimeStatus. */
export const RETIRED_GAME_SPEC_IDS: readonly GameSpecId[] = GAME_SPECS.filter(
  (spec) => spec.runtimeStatus === 'retired',
).map((spec) => spec.id);

const RETIRED_GAME_SPEC_ID_SET: ReadonlySet<string> = new Set(RETIRED_GAME_SPEC_IDS);

/** True for a retired spec id (and for a legacy alias that resolves to one). */
export function isRetiredGameSpec(value: string | null | undefined): boolean {
  if (!value) return false;
  if (RETIRED_GAME_SPEC_ID_SET.has(value)) return true;
  const spec = maybeGameSpecForId(value);
  return spec !== null && spec.runtimeStatus === 'retired';
}

export function isGameSpecId(value: string | null | undefined): value is GameSpecId {
  return typeof value === 'string' && gameSpecIds.has(value);
}

export function gameSpecForId(id: GameSpecLookupId): GameSpec {
  const canonicalId = canonicalGameSpecId(id);
  if (!canonicalId) throw new Error(`unknown game spec id: ${JSON.stringify(id)}`);
  const spec = gameSpecsById.get(canonicalId);
  if (!spec) throw new Error(`unknown game spec id: ${JSON.stringify(id)}`);
  return spec;
}

export function maybeGameSpecForId(value: string | null | undefined): GameSpec | null {
  const canonicalId = canonicalGameSpecId(value);
  return canonicalId ? gameSpecForId(canonicalId) : null;
}

function canonicalGameSpecId(value: string | null | undefined): GameSpecId | null {
  return isGameSpecId(value) ? value : null;
}

// --- Launch: one switch per spec, every list derived from it ---

/** A spec is public when its publicSurface is anything but 'hidden'. This is
 *  the launch switch: the server's existing gates (bot pages, bot-vs-bot, the
 *  bots API) already read publicSurface, and every list below derives from it,
 *  so launching a variant is one edit to its GAME_SPECS entry. */
export function isPublicGameSpec(id: string | null | undefined): boolean {
  const spec = maybeGameSpecForId(id);
  return spec !== null && spec.publicSurface !== 'hidden';
}

/** The predicate isPublicGameSpec over a different spec list: tests flip a
 *  spec's switch in a copy of GAME_SPECS and derive every list from it. */
export function publicSpecPredicate(
  specs: readonly Pick<GameSpec, 'id' | 'publicSurface'>[],
): (id: string) => boolean {
  const publicIds = new Set<string>(
    specs.filter((spec) => spec.publicSurface !== 'hidden').map((spec) => spec.id),
  );
  return (id) => publicIds.has(id);
}

/** Live specs whose games are a playtest while hidden: an account holding a
 *  variant_access_grants row (migration 139) may play them before launch.
 *  Hidden specs outside this list (study-only chess) admit nobody. */
export const PLAYTEST_GAME_SPEC_IDS: readonly GameSpecId[] = [
  MAHJONG_SPEC_ID,
  XIANGQI_MAHJONG_SPEC_ID,
  GOMOKU_SPEC_ID,
  THREE_KINGDOMS_BANQI_SPEC_ID,
];

export type LaunchLists = {
  /** CANONICAL_VARIANT_ORDER: the shelf's public specs, in shelf order. */
  readonly canonicalVariantOrder: readonly GameSpecId[];
  /** CORRESPONDENCE_ELIGIBLE_SPEC_IDS: correspondence for everyone. */
  readonly correspondenceEligible: readonly GameSpecId[];
  /** CORRESPONDENCE_ALLOWLISTED_SPEC_IDS: correspondence for granted accounts. */
  readonly correspondenceAllowlisted: readonly GameSpecId[];
  /** Restricted correspondence specs, admitted by their existing tenant access policy. */
  readonly correspondenceRestricted: readonly GameSpecId[];
  /** ALLOWLISTED_GAME_SPEC_IDS: playable only with a per-account grant. */
  readonly allowlisted: readonly GameSpecId[];
};

/** Every launch-dependent list, from one predicate. Pure, so a test can derive
 *  the launched state without editing GAME_SPECS. */
export function deriveLaunchLists(isPublic: (id: GameSpecId) => boolean): LaunchLists {
  const allowlisted = PLAYTEST_GAME_SPEC_IDS.filter((id) => !isPublic(id));
  return {
    canonicalVariantOrder: VARIANT_SHELF_ORDER.filter(isPublic),
    // FFQ correspondence follows its tenant runtime gate, including the kill
    // switch after launch. Restricted means tenant-gated, not insider-only.
    correspondenceEligible: CORRESPONDENCE_PLAYABLE_SPEC_IDS.filter(
      (id) => id !== FFQ_BANQI_SPEC_ID && isPublic(id),
    ),
    correspondenceRestricted: CORRESPONDENCE_PLAYABLE_SPEC_IDS.filter(
      (id) => id === FFQ_BANQI_SPEC_ID || !isPublic(id),
    ),
    correspondenceAllowlisted: CORRESPONDENCE_PLAYABLE_SPEC_IDS.filter((id) =>
      allowlisted.includes(id),
    ),
    allowlisted,
  };
}

const LAUNCH_LISTS = deriveLaunchLists(isPublicGameSpec);

// Specs that may be played by correspondence (days-per-move), in display order. The
// SINGLE source of truth shared by the server's fail-closed allowlist
// (CORRESPONDENCE_ELIGIBLE_SPECS builds its Set from this) and the web variant pickers, so
// the two can never drift. See CORRESPONDENCE_PLAYABLE_SPEC_IDS for the order and the
// history. Whether a member may also be RATED by correspondence is
// isCorrespondenceRatedSpec below.
export const CORRESPONDENCE_ELIGIBLE_SPEC_IDS: readonly GameSpecId[] =
  LAUNCH_LISTS.correspondenceEligible;

/** See isCorrespondenceAllowlistedSpec. */
export const CORRESPONDENCE_ALLOWLISTED_SPEC_IDS: readonly GameSpecId[] =
  LAUNCH_LISTS.correspondenceAllowlisted;

/** Hidden correspondence variants. This includes grant-based and admin playtests. */
export const CORRESPONDENCE_RESTRICTED_SPEC_IDS: readonly GameSpecId[] =
  LAUNCH_LISTS.correspondenceRestricted;

/** Display order of the public shelf (see VARIANT_SHELF_ORDER). */
export const CANONICAL_VARIANT_ORDER: readonly GameSpecId[] = LAUNCH_LISTS.canonicalVariantOrder;

/** Specs only an account with a variant grant may play (the server's
 *  ALLOWLISTED_GAME_SPEC_IDS, persistence-variant-access.ts). */
export const ALLOWLISTED_PLAYTEST_SPEC_IDS: readonly GameSpecId[] = LAUNCH_LISTS.allowlisted;

export type LegacyLiveRoomSpecInput = {
  variant?: VariantId | string | null;
};

// Every legacy (chess-shell) live room is Fog Chess: Draft960, the only other
// resident, was deleted 2026-09-12 (#396) with no prod game to replay.
export function gameSpecForLegacyLiveRoom(_input: LegacyLiveRoomSpecInput): GameSpec {
  return gameSpecForId(DARK_CHESS_SPEC_ID);
}

export function legacyLiveRoomForGameSpec(id: GameSpecId): GameSpec['legacyLiveRoom'] | null {
  return gameSpecForId(id).legacyLiveRoom ?? null;
}

// --- Rating pools (single source of truth: the `rated` flag on each spec) ---

// The compile-time shadow of the active rated-pool set. Keep this union in sync
// with the `rated: true` specs; the game-specs test guards that they agree, and
// the union must match the user_ratings CHECK constraint (latest migration).
export type RatingVariant = Extract<
  RatingPoolBaseId,
  | 'fog'
  | 'dark_xiangqi'
  | 'jieqi'
  | 'banqi'
  | 'jungle'
  | 'jungle_flip'
  | 'three_kingdoms_banqi'
  | 'fortress_xiangqi'
  // Standard Xiangqi pool. Owes a user_ratings CHECK migration adding 'xiangqi'
  // before the global rated flag + MISTBOARD_XIANGQI_ENABLED are both on.
  | 'xiangqi'
  | 'duck_xiangqi'
  | 'atomic_xiangqi'
  | 'crazyhouse_xiangqi'
  // Migration 168. Allowlisted: rated, but off every public rating surface.
  | 'xiangqi_mahjong'
  // Migration 188. Private while the spec is allowlisted.
  | 'gomoku'
  // Migration 220 (#1232). Private while the spec is hidden.
  | 'chinese_checkers'
>;

// The active rated-pool set, derived from the `rated` flag. This is the ONE
// runtime list; server bucketing + web leaderboard/profile all derive from it,
// so a new rated variant is just a `rated: true` spec flag + a CHECK migration.
export const RATED_POOL_BASES: readonly RatingVariant[] = GAME_SPECS.flatMap((spec) =>
  spec.rated ? [spec.ratingPoolBase as RatingVariant] : [],
);

const RATED_POOL_BASE_SET = new Set<string>(RATED_POOL_BASES);

export function isRatedPoolBase(value: string | null | undefined): value is RatingVariant {
  return value != null && RATED_POOL_BASE_SET.has(value);
}

// The active rating pool for a spec, or null when the spec is casual-only.
// Callers fail closed on null (the game is simply not rated).
export function ratingPoolForSpec(id: GameSpecId): RatingVariant | null {
  const pool = gameSpecForId(id).ratingPoolBase;
  return isRatedPoolBase(pool) ? pool : null;
}

// Rated correspondence (decided 2026-10-02): a correspondence seek or challenge may be
// casual or rated, and a rated one writes the variant's pool under its OWN
// 'correspondence' time class, never a live one. THE single predicate every surface
// asks (seek create, accept, the rating bucket, the web Rated toggle): a spec qualifies
// when it is correspondence-eligible AND has an active rating pool, with no per-variant
// exceptions (Gomoku and Three Kingdoms Banqi joined on 2026-12-01). A restricted
// spec that is not on the grant allowlist (Chinese checkers while hidden, #1232)
// qualifies too: its own flag already decides who may play it, and its pool stays
// off public rating surfaces while it is hidden. A granted playtest never rates.
// The rating write is generic over pools and seat colors,
// and the tenant seek factory carries `rated` into the room (createTenantCorrespondence
// GameForSeek), which correspondence-eligibility.test.ts proves for every spec this
// returns true for. A casual-only spec (no pool) is cleanly excluded.
export function isCorrespondenceRatedSpec(id: string | null | undefined): boolean {
  if (!id) return false;
  const specId = id as GameSpecId;
  const offered =
    CORRESPONDENCE_ELIGIBLE_SPEC_IDS.includes(specId) ||
    (CORRESPONDENCE_RESTRICTED_SPEC_IDS.includes(specId) &&
      !CORRESPONDENCE_ALLOWLISTED_SPEC_IDS.includes(specId));
  if (!offered) return false;
  const spec = maybeGameSpecForId(id);
  return spec !== null && ratingPoolForSpec(spec.id) !== null;
}
