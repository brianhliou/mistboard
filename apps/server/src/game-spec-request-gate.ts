import { type GameSpecId, maybeGameSpecForId } from '@mistboard/game';
import {
  atomicXiangqiEnabled,
  banqiEnabled,
  chineseCheckersEnabled,
  crazyhouseXiangqiEnabled,
  darkXiangqiEnabled,
  duckXiangqiEnabled,
  fortressXiangqiEnabled,
  goEnabled,
  gomokuEnabled,
  jieqiEnabled,
  jungleEnabled,
  jungleFlipEnabled,
  mahjongEnabled,
  threeKingdomsBanqiEnabled,
  xiangqiEnabled,
  xiangqiMahjongEnabled,
} from './feature-flags.js';
import { ffqBanqiAdmits, isFFQBanqiRequest } from './ffq-banqi-access.js';
import type { UserAccount } from './persistence.js';
import { variantTenantForSpecId } from './variant-tenant/registry.js';

type GateAccount = Pick<UserAccount, 'accountRole'> | null;

// The chess stack behind this gate serves exactly this spec. parseVariantId
// (routes/lib.ts) is the source of that truth: it collapses every variant
// string to 'dark-chess', so anything the gate passes lands there.
const CHESS_STACK_SPEC_IDS = ['dark-chess'] as const satisfies readonly GameSpecId[];
type ChessStackSpecId = (typeof CHESS_STACK_SPEC_IDS)[number];
const CHESS_STACK_SPEC_ID_SET: ReadonlySet<GameSpecId> = new Set(CHESS_STACK_SPEC_IDS);

// Every spec the chess stack cannot serve. Deriving the key set from the
// GameSpecId union makes the gate fail closed at compile time: a new union
// member refuses to build until it gets an entry in GATED_GAME_SPECS below
// (or joins CHESS_STACK_SPEC_IDS).
type GatedGameSpecId = Exclude<GameSpecId, ChessStackSpecId>;

type SnakeCase<S extends string> = S extends `${infer Head}-${infer Tail}`
  ? `${Head}_${SnakeCase<Tail>}`
  : S;

// Wire error strings are the spec id in snake_case. The `_disabled` strings
// are load-bearing: variant-tenant/rooms-route.ts and the bespoke Dark (Mini)
// Xiangqi handlers match them by equality, so they must not drift.
type GateSpecEntry<Id extends GatedGameSpecId> =
  | {
      // Launch flag from ./feature-flags.js: flag off answers 404 `_disabled`;
      // flag on but the tenant registry missed answers 501 `_not_integrated`.
      enabled(accountUser: GateAccount): boolean;
      disabledError: `${SnakeCase<Id>}_disabled`;
      notIntegratedError: `${SnakeCase<Id>}_not_integrated`;
    }
  // No launch flag yet (the runtimeStatus 'future' specs):
  // every request answers 501 `_not_integrated`.
  | { notIntegratedError: `${SnakeCase<Id>}_not_integrated` };

// Entries ordered as in the GameSpecId union (packages/game/src/game-specs.ts).
const GATED_GAME_SPECS = {
  gomoku: {
    enabled: gomokuEnabled,
    disabledError: 'gomoku_disabled',
    notIntegratedError: 'gomoku_not_integrated',
  },
  // Launched (#1231); the flag stays on in prod as the kill switch. While it is
  // off an admin still reaches the tenant through its rooms route (go-access.ts
  // goAdmits), which dispatches before this gate, as Three Kingdoms banqi does.
  go: {
    enabled: goEnabled,
    disabledError: 'go_disabled',
    notIntegratedError: 'go_not_integrated',
  },
  // Registered, not built: no tenant, no route, no client. The gate rejects
  // every request for it, which is what 'gated' means at this stage.
  mahjong: {
    enabled: mahjongEnabled,
    disabledError: 'mahjong_disabled',
    notIntegratedError: 'mahjong_not_integrated',
  },
  'dark-xiangqi': {
    enabled: darkXiangqiEnabled,
    disabledError: 'dark_xiangqi_disabled',
    notIntegratedError: 'dark_xiangqi_not_integrated',
  },
  jieqi: {
    enabled: jieqiEnabled,
    disabledError: 'jieqi_disabled',
    notIntegratedError: 'jieqi_not_integrated',
  },
  banqi: {
    enabled: banqiEnabled,
    disabledError: 'banqi_disabled',
    notIntegratedError: 'banqi_not_integrated',
  },
  // Live launch admission plus a room registration; hidden until publicSurface changes.
  'ffq-banqi': {
    enabled: ffqBanqiAdmits,
    disabledError: 'ffq_banqi_disabled',
    notIntegratedError: 'ffq_banqi_not_integrated',
  },
  jungle: {
    enabled: jungleEnabled,
    disabledError: 'jungle_disabled',
    notIntegratedError: 'jungle_not_integrated',
  },
  'jungle-flip': {
    enabled: jungleFlipEnabled,
    disabledError: 'jungle_flip_disabled',
    notIntegratedError: 'jungle_flip_not_integrated',
  },
  // Hidden playtest (#628, #684). The flag is never set in prod; there an admin
  // reaches the tenant through its own create route (three-kingdoms-banqi-access.ts),
  // which dispatches before this gate.
  'three-kingdoms-banqi': {
    enabled: threeKingdomsBanqiEnabled,
    disabledError: 'three_kingdoms_banqi_disabled',
    notIntegratedError: 'three_kingdoms_banqi_not_integrated',
  },
  'fortress-xiangqi': {
    enabled: fortressXiangqiEnabled,
    disabledError: 'fortress_xiangqi_disabled',
    notIntegratedError: 'fortress_xiangqi_not_integrated',
  },
  xiangqi: {
    enabled: xiangqiEnabled,
    disabledError: 'xiangqi_disabled',
    notIntegratedError: 'xiangqi_not_integrated',
  },
  'duck-xiangqi': {
    enabled: duckXiangqiEnabled,
    disabledError: 'duck_xiangqi_disabled',
    notIntegratedError: 'duck_xiangqi_not_integrated',
  },
  'atomic-xiangqi': {
    enabled: atomicXiangqiEnabled,
    disabledError: 'atomic_xiangqi_disabled',
    notIntegratedError: 'atomic_xiangqi_not_integrated',
  },
  // Admin playtest: the flag opens room creation, the per-account allowlist
  // (persistence-variant-access.ts) decides who is seated.
  'crazyhouse-xiangqi': {
    enabled: crazyhouseXiangqiEnabled,
    disabledError: 'crazyhouse_xiangqi_disabled',
    notIntegratedError: 'crazyhouse_xiangqi_not_integrated',
  },
  // Playtest: the flag opens room creation, the per-account allowlist
  // (persistence-variant-access.ts) decides who is seated.
  'xiangqi-mahjong': {
    enabled: xiangqiMahjongEnabled,
    disabledError: 'xiangqi_mahjong_disabled',
    notIntegratedError: 'xiangqi_mahjong_not_integrated',
  },
  // Chinese Checkers (#1232): its tenant serves games only while the kill
  // switch is on; the chess stack always rejects it.
  'chinese-checkers': {
    enabled: chineseCheckersEnabled,
    disabledError: 'chinese_checkers_disabled',
    notIntegratedError: 'chinese_checkers_not_integrated',
  },
  // Study-only by design, not by omission: there is no flag to flip. Every
  // room request answers 501 and that is the intended, permanent answer.
  chess: {
    notIntegratedError: 'chess_not_integrated',
  },
} satisfies { readonly [Id in GatedGameSpecId]: GateSpecEntry<Id> };

type GateEntryUnion = (typeof GATED_GAME_SPECS)[GatedGameSpecId];
type GameSpecGateError =
  | Extract<GateEntryUnion, { disabledError: string }>['disabledError']
  | GateEntryUnion['notIntegratedError']
  | 'retired_game_spec'
  | 'unknown_game_spec';

export type GameSpecGateDecision =
  | { type: 'pass' }
  | {
      type: 'reject';
      error: GameSpecGateError;
      httpStatus: 404 | 410 | 501;
      wsCloseReason: string;
    };

// A retired spec (runtimeStatus 'retired' in packages/game) is refused before
// anything else looks at it: before the chess-stack branch and before the
// flag lookup, because a flag cannot bring a retired spec back. 410 rather
// than 404: the id is known and it is gone.
//
// The deleted Draft960 spellings are refused by name: parseVariantId would
// otherwise collapse them into a Fog Chess room, and a client that asked for
// the draft must not silently get a game without one.
const DELETED_DRAFT960_SPELLINGS: ReadonlySet<string> = new Set([
  'draft960',
  'dark-draft960',
  'fog-draft960',
]);

const REJECT_RETIRED: GameSpecGateDecision = {
  type: 'reject',
  error: 'retired_game_spec',
  httpStatus: 410,
  wsCloseReason: 'game spec retired',
};

export function gateGameSpecRequest(
  input: { gameSpecId?: unknown; variant?: unknown },
  accountUser: GateAccount = null,
): GameSpecGateDecision {
  // Either selector claims the hidden variant, even if they conflict. Do not
  // let a public canonical selector bypass a private legacy selector's policy.
  if (isFFQBanqiRequest(input)) {
    if (ffqBanqiAdmits(accountUser) && variantTenantForSpecId('ffq-banqi')) {
      return { type: 'pass' };
    }
    // Missing registration must still reject after public launch.
    return rejectGatedSpec('ffq-banqi', accountUser);
  }
  // `gameSpecId` is the canonical selector. Absent (undefined, or null from
  // URLSearchParams.get on the WS path) passes; anything else must resolve to
  // a chess-stack spec.
  if (input.gameSpecId !== undefined && input.gameSpecId !== null) {
    const spec = typeof input.gameSpecId === 'string' ? maybeGameSpecForId(input.gameSpecId) : null;
    if (!spec) {
      return {
        type: 'reject',
        error: 'unknown_game_spec',
        httpStatus: 404,
        wsCloseReason: 'unknown game spec',
      };
    }
    if (spec.runtimeStatus === 'retired') return REJECT_RETIRED;
    if (!isChessStackSpecId(spec.id)) return rejectGatedSpec(spec.id);
  }
  // The legacy `variant` field only rejects when it names a known non-chess
  // spec or a deleted Draft960 spelling. Other free strings stay with
  // parseVariantId's collapse: legacy clients send 'fog' or arbitrary values
  // and rely on landing in dark chess.
  if (typeof input.variant === 'string') {
    if (DELETED_DRAFT960_SPELLINGS.has(input.variant)) {
      return {
        type: 'reject',
        error: 'unknown_game_spec',
        httpStatus: 404,
        wsCloseReason: 'unknown game spec',
      };
    }
    const spec = maybeGameSpecForId(input.variant);
    if (spec?.runtimeStatus === 'retired') return REJECT_RETIRED;
    if (spec && !isChessStackSpecId(spec.id)) return rejectGatedSpec(spec.id);
  }
  return { type: 'pass' };
}

function isChessStackSpecId(id: GameSpecId): id is ChessStackSpecId {
  return CHESS_STACK_SPEC_ID_SET.has(id);
}

function rejectGatedSpec(
  id: GatedGameSpecId,
  accountUser: GateAccount = null,
): GameSpecGateDecision {
  const entry = GATED_GAME_SPECS[id];
  if ('enabled' in entry && !entry.enabled(accountUser)) {
    return {
      type: 'reject',
      error: entry.disabledError,
      httpStatus: 404,
      wsCloseReason: 'game spec disabled',
    };
  }
  return {
    type: 'reject',
    error: entry.notIntegratedError,
    httpStatus: 501,
    wsCloseReason: 'game spec not integrated',
  };
}
