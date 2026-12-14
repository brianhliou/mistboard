// Profile flair: the canonical allowlist of cosmetic icon keys an account may
// set (122_user_flair.sql). The server owns this list because it gates the
// write; apps/web/src/flair.ts mirrors it with the rendering metadata, and
// apps/web/src/flair-sync.test.ts fails the build if the two drift.
//
// Every family but the zodiac is drawn from art the site already ships:
//   zodiac-<animal>             the twelve Chinese zodiac animals, the one family
//                               with art of its own (public/flair/zodiac/*.webp, #1429)
//   variant-*                   the final variant markers (public/variant-markers/final/*.png)
//   piece-<ink>-<role>          xiangqi pieces in the Traditional set (the first piece
//                               flair; existing accounts store these keys, so they keep
//                               their unprefixed names)
//   piece-<set>-<ink>-<role>    xiangqi pieces in every other board piece set
//   jungle-<ink>-<role>         the Jungle animal tokens
//   chess-<ink>-<role>          the chess pieces (the one chess set the site ships)
//
// Deliberately a closed list rather than free text or an upload. A fixed
// allowlist cannot carry a slur, a URL, or an image that needs moderating, so
// flair ships with no moderation surface at all; that is the whole reason it
// is shaped this way.
//
// Every key must also pass the column's shape CHECK in 122_user_flair.sql
// (lowercase, digits and hyphens, at most 40 characters); flair.test.ts holds
// the list to it.

import { canonicalVariantOrderIndex, type GameSpecId } from '@mistboard/game';

// Variant flair: one key per variant marker, `variant-<spec id>`. Membership is
// this closed list; ORDER is not hand-kept. It is sorted by the site's shelf
// order (canonicalVariantOrderIndex, the order behind CANONICAL_VARIANT_ORDER),
// so a new variant takes its shelf place here and in the picker without a
// second ordering to maintain. Retired variants (Fortress, Atomic) sort after
// the shelf and stay on the list: accounts that wear them keep a valid,
// rendered flair, and re-saving the profile with it still passes parseFlair.
// The web picker stops offering a variant that is not public
// (flairOfferedInPicker in apps/web/src/flair.ts).
//
// The web mirror is derived from the marker art (FINAL_VARIANT_MARKERS), so a
// public or retired variant with a marker and no key here fails
// flair-sync.test.ts; variant-parity.test.ts requires the key absent for a
// hidden live spec. Chinese Checkers and Go joined with their launches.
const VARIANT_FLAIR_SPEC_IDS = [
  'xiangqi',
  'jieqi',
  'banqi',
  'ffq-banqi',
  'three-kingdoms-banqi',
  'duck-xiangqi',
  'crazyhouse-xiangqi',
  'dark-xiangqi',
  'dark-chess',
  'jungle',
  'jungle-flip',
  'chinese-checkers',
  'xiangqi-mahjong',
  'go',
  'gomoku',
  'fortress-xiangqi',
  'atomic-xiangqi',
] as const satisfies readonly GameSpecId[];

type VariantFlairKey = `variant-${(typeof VARIANT_FLAIR_SPEC_IDS)[number]}`;

const VARIANT_FLAIR_KEYS: readonly VariantFlairKey[] = [...VARIANT_FLAIR_SPEC_IDS]
  .sort((a, b) => canonicalVariantOrderIndex(a) - canonicalVariantOrderIndex(b))
  .map((id) => `variant-${id}` as const);

const XIANGQI_INKS = ['red', 'black'] as const;
const XIANGQI_ROLES = [
  'general',
  'advisor',
  'elephant',
  'horse',
  'chariot',
  'cannon',
  'soldier',
] as const;

// The board settings' piece-set order (XIANGQI_PIECE_SETS in
// apps/web/src/xiangqi-piece-sets.ts), which is also the picker's order.
// 'traditional' is the set whose keys carry no set segment.
const XIANGQI_FLAIR_SETS = [
  'international',
  'traditional',
  'simplified',
  'lacquer',
  'wood',
  'book',
  'brush',
  'clerical',
  '2dhanzi',
  'animal-dobutsu',
] as const;

// The zodiac in its traditional order, which is also the picker's order.
const ZODIAC_ANIMALS = [
  'rat',
  'ox',
  'tiger',
  'rabbit',
  'dragon',
  'snake',
  'horse',
  'goat',
  'monkey',
  'rooster',
  'dog',
  'pig',
] as const;

const JUNGLE_INKS = ['red', 'black'] as const;
const JUNGLE_ROLES = ['rat', 'cat', 'dog', 'wolf', 'leopard', 'tiger', 'lion', 'elephant'] as const;

const CHESS_INKS = ['white', 'black'] as const;
const CHESS_ROLES = ['king', 'queen', 'rook', 'bishop', 'knight', 'pawn'] as const;

type XiangqiInk = (typeof XIANGQI_INKS)[number];
type XiangqiRole = (typeof XIANGQI_ROLES)[number];
type PrefixedXiangqiSet = Exclude<(typeof XIANGQI_FLAIR_SETS)[number], 'traditional'>;

export type FlairKey =
  | `zodiac-${(typeof ZODIAC_ANIMALS)[number]}`
  | VariantFlairKey
  | `piece-${XiangqiInk}-${XiangqiRole}`
  | `piece-${PrefixedXiangqiSet}-${XiangqiInk}-${XiangqiRole}`
  | `jungle-${(typeof JUNGLE_INKS)[number]}-${(typeof JUNGLE_ROLES)[number]}`
  | `chess-${(typeof CHESS_INKS)[number]}-${(typeof CHESS_ROLES)[number]}`;

function pieceKeys(prefix: string, inks: readonly string[], roles: readonly string[]): FlairKey[] {
  return inks.flatMap((ink) => roles.map((role) => `${prefix}-${ink}-${role}` as FlairKey));
}

// Picker order: the zodiac, variants, then each xiangqi set (red then black),
// then Jungle, then chess.
export const FLAIR_KEYS: readonly FlairKey[] = [
  ...ZODIAC_ANIMALS.map((animal) => `zodiac-${animal}` as const),
  ...VARIANT_FLAIR_KEYS,
  ...XIANGQI_FLAIR_SETS.flatMap((set) =>
    pieceKeys(set === 'traditional' ? 'piece' : `piece-${set}`, XIANGQI_INKS, XIANGQI_ROLES),
  ),
  ...pieceKeys('jungle', JUNGLE_INKS, JUNGLE_ROLES),
  ...pieceKeys('chess', CHESS_INKS, CHESS_ROLES),
];

const FLAIR_KEY_SET: ReadonlySet<string> = new Set<string>(FLAIR_KEYS);

export function isFlairKey(value: unknown): value is FlairKey {
  return typeof value === 'string' && FLAIR_KEY_SET.has(value);
}

// Parses a client-supplied flair field. Returns the key, or null for "clear my
// flair" (explicit null, or the empty string a cleared <select> sends).
// Returns undefined for anything else, which callers must treat as a 400
// rather than as a clear — silently clearing on a typo'd key would let a stale
// client wipe the field it meant to set.
export function parseFlair(value: unknown): FlairKey | null | undefined {
  if (value === null || value === '') return null;
  if (isFlairKey(value)) return value;
  return undefined;
}
