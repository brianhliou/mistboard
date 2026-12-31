// The engines on Mistboard that other people wrote, one entry each. /thanks
// renders a row per entry: who made it, what it plays, and its games and rating
// summed over every bot it runs (read live from /api/bots). Adding an engine is
// one entry here, in order of games played. Licence lines stay on /source.

import { goEnabled, gomokuEnabled } from './feature-flags.js';
import type { I18nKey } from './i18n/catalog.js';

export type EngineAuthor = {
  /** Who: a person, a team, or "X by Y" when an engine has several parts. */
  name: I18nKey;
  href: string;
};

export type EngineCredit = {
  id: string;
  /** The engine's own name, untranslated. */
  engine: string;
  authors: readonly EngineAuthor[];
  /** What it does on Mistboard, one sentence. */
  body: I18nKey;
  /** The first is its main variant: its icon and the rating the row shows. */
  gameSpecIds: readonly string[];
  /** Every bot it runs; the first is the default bot page the row links to. */
  botIds: readonly string[];
  /** Public project page for browser engines without a public bot profile. */
  href?: string;
  /** Hidden engines follow the same build gate as their play surface. */
  enabled?: () => boolean;
};

const levels = (prefix: string, count: number): string[] =>
  Array.from({ length: count }, (_, i) => `${prefix}${i + 1}`);

export const PIKAFISH_JIEQI_BUILD_URL =
  'https://github.com/brianhliou/pikafish-jieqi-wasm/tree/jieqi-mistboard';
export const PIKAFISH_JIEQI_NET_LICENSE_URL = '/engine/pikafish-jieqi/jieqi-net-LICENSE';
/** Bumped with any file under /engine/ab-jchess/, which is served immutable. */
export const ABJCHESS_ENGINE_ASSET_VERSION = 'efc83867-emsdk3174-net20261030';
/** The AB-JChess browser build's notes: commit, recipe, net and source archive (#800). */
export const ABJCHESS_BROWSER_BUILD_URL = `/engine/ab-jchess/README.md?v=${ABJCHESS_ENGINE_ASSET_VERSION}`;

/** Bumped with any file under /engine/katago/, which is served immutable
 *  (scripts/engine-wasm/build-katago-wasm.sh). */
export const KATAGO_ENGINE_ASSET_VERSION = 'v1.18.2-emsdk6013-b10c128';
/** The KataGo browser build's notes: source, recipe, net and licences. */
export const KATAGO_BROWSER_BUILD_URL = `/engine/katago/README.md?v=${KATAGO_ENGINE_ASSET_VERSION}`;

export const KATAGO_REPO_URL = 'https://github.com/lightvector/KataGo';
/** The licence on KataGo's networks, its own page beside the MIT code licence. */
export const KATAGO_NETWORKS_LICENSE_URL = 'https://katagotraining.org/network_license/';

export const RAPFI_REPO_URL = 'https://github.com/dotb1ue/rapfi';
export const RAPFI_NETWORKS_LICENSE_URL = '/engine/rapfi/NETWORKS-CC0.txt';
export const RAPFI_BUILD_URL = 'https://github.com/brianhliou/rapfi-wasm';

const ENGINE_CREDITS: readonly EngineCredit[] = [
  {
    id: 'pikafish',
    engine: 'Pikafish',
    authors: [
      { name: 'thanks.pikafishAuthors', href: 'https://www.pikafish.com/' },
      { name: 'thanks.pikafishJieqiBuild', href: PIKAFISH_JIEQI_BUILD_URL },
    ],
    body: 'thanks.pikafishBody',
    gameSpecIds: ['xiangqi', 'jieqi'],
    botIds: ['pikafish', ...levels('pikafish-level-', 7)],
  },
  {
    id: 'ab-jchess',
    engine: 'AB-JChess',
    authors: [{ name: 'thanks.abJchessAuthors', href: 'https://github.com/lxsgx23/AB-JChess' }],
    body: 'thanks.abJchessBody',
    gameSpecIds: ['jieqi'],
    botIds: ['ab-jchess'],
  },
  {
    id: 'fairy-stockfish',
    engine: 'Fairy-Stockfish',
    authors: [
      {
        name: 'thanks.fairyStockfishAuthors',
        href: 'https://github.com/fairy-stockfish/Fairy-Stockfish',
      },
    ],
    body: 'thanks.fairyStockfishBody',
    gameSpecIds: ['xiangqi', 'duck-xiangqi', 'crazyhouse-xiangqi'],
    botIds: levels('fairy-stockfish-level-', 8),
  },
  {
    id: 'katago-jungle',
    engine: 'KataGo',
    authors: [
      {
        name: 'thanks.katagomoAuthor',
        href: 'https://github.com/hzyhhzy/KataGomo/tree/AnimalChess2025',
      },
      { name: 'thanks.katagoAuthor', href: 'https://github.com/lightvector/KataGo' },
      { name: 'thanks.dandelionAuthor', href: 'https://github.com/lxsgx23/Dandelion-Chess' },
    ],
    body: 'thanks.katagoBody',
    gameSpecIds: ['jungle'],
    botIds: ['katago'],
  },
  {
    id: 'rapfi',
    engine: 'Rapfi',
    authors: [
      { name: 'thanks.rapfiAuthors', href: RAPFI_REPO_URL },
      { name: 'thanks.rapfiBuildAuthor', href: RAPFI_BUILD_URL },
    ],
    body: 'thanks.rapfiBody',
    gameSpecIds: ['gomoku'],
    botIds: ['rapfi', ...levels('rapfi-level-', 8)],
    href: RAPFI_REPO_URL,
    enabled: gomokuEnabled,
  },
  {
    // KataGo plays every level (decided 2026-12-13).
    id: 'katago-go',
    engine: 'KataGo',
    authors: [{ name: 'thanks.katagoAuthor', href: KATAGO_REPO_URL }],
    body: 'thanks.katagoGoBody',
    gameSpecIds: ['go'],
    botIds: levels('go-bot-level-', 8),
    href: KATAGO_REPO_URL,
    enabled: goEnabled,
  },
];

/** The list shared by rendering and bot enrichment, including hidden-game gates. */
export function enabledEngineCredits(): readonly EngineCredit[] {
  return ENGINE_CREDITS.filter((credit) => credit.enabled?.() ?? true);
}

// Pikafish's code and home page. Its own NNUE weights carry a licence with no
// commercial use without permission. Xiangqi uses the CC0 Fairy-Stockfish net;
// jieqi uses an independent MIT net trained on jqe labels. /source and
// /champions credit the engine and its net from here.
export const PIKAFISH_REPO_URL = 'https://github.com/official-pikafish/Pikafish';
export const PIKAFISH_SITE_URL = 'https://pikafish.com/';
export const XIANGQI_CC0_NET_URL = 'https://github.com/fairy-stockfish/Fairy-Stockfish-NNUE';

// Our copies of three upstream engines, each tagged mistboard-<first 12 of the
// pin> at the exact commit we build (fairy-stockfish-*.ref, pikafish.ref,
// rapfi.ref). /source names them as where to get the exact source, beside the
// upstream credit. A pin bump needs a new tag in the fork and a new URL here;
// scripts/engine-source-offers.test.mjs fails until both move.
export const FAIRY_STOCKFISH_SOURCE_URL =
  'https://github.com/brianhliou/Fairy-Stockfish/tree/mistboard-1b5bdd40499b';
export const PIKAFISH_SOURCE_URL =
  'https://github.com/brianhliou/pikafish-jieqi-wasm/tree/mistboard-6a59ee2f7b10';
export const RAPFI_SOURCE_URL = 'https://github.com/brianhliou/rapfi/tree/mistboard-1387d1131219';
