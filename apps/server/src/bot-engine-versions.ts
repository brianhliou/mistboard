// The engine build a public bot runs, as the /bots card and /bot/:id show it.
//
// Every value is read from the constant the server already pins that engine with
// (the `*_ENGINE_REF` short shas that key analysis caches and configHashes, the
// `*_ENGINE_VERSION` strings the binaries self-report, the Misty registry entry),
// so a bumped pin moves the page with it. Values with no server constant
// of their own (Rapfi and the stock Fairy-Stockfish release) are
// pinned to their pin files by bot-engine-versions.test.ts. An engine with no
// recorded version (the in-process xiangqi mahjong bot) returns null and the page
// shows nothing; a version is never guessed.

import { GO_KATAGO_LEVELS, goBotLevelForEngineId, isRapfiEngineId } from '@mistboard/game';
import { ATOMIC_XIANGQI_FSF_ENGINE_REF } from './atomic-xiangqi-fsf-engine.js';
import { BANQI_ENGINE_VERSION } from './banqi-engine.js';
import { DUCK_XIANGQI_FSF_ENGINE_REF } from './duck-xiangqi-fsf-engine.js';
import {
  MISTY_DUCK_ENGINE_VERSION,
  MISTY_DUCK_NET_VERSION,
  mistyDuckEngineTierFor,
} from './duck-xiangqi-misty-engine.js';
import { loadEngine } from './engines/registry.js';
import { ffqBanqiEngineVersion } from './ffq-banqi-engine.js';
import {
  ABJCHESS_JIEQI_ENGINE_VERSION,
  JIEQI_ABJCHESS_ENGINE_ID,
  JIEQI_JQE_ENGINE_ID,
  JQE_JIEQI_ENGINE_VERSION,
  PIKAFISH_JIEQI_ENGINE_REF,
} from './jieqi-engine.js';
import { JUNGLE_RUST_ENGINE_VERSION, jungleRustTierFor } from './jungle-engine.js';
import { JUNGLE_FLIP_ENGINE_VERSION } from './jungle-flip-engine.js';
import { KATAGO_JUNGLE_ENGINE_ID, KATAGO_JUNGLE_ENGINE_VERSION } from './jungle-katago-engine.js';
import { threeKingdomsBanqiEngineVersion } from './three-kingdoms-banqi-engine.js';
import { XIANGQI_FSF_ENGINE_REF } from './xiangqi-fsf-engine.js';
import { PIKAFISH_XIANGQI_VERSION } from './xiangqi-pikafish-engine.js';

export { PIKAFISH_XIANGQI_VERSION } from './xiangqi-pikafish-engine.js';

// The stock Fairy-Stockfish largeboard release behind Fortress and Crazyhouse
// Xiangqi (scripts/fetch-fairy-stockfish-largeboard.sh downloads tag fairy_sf_14).
export const FAIRY_STOCKFISH_RELEASE_VERSION = '14';

// Native Rapfi's rapfi.ref source commit; the pin test catches build drift.
const RAPFI_ENGINE_REF = '1387d113';

// The release tag of katago-go.ref, which the pin test reads back.
const KATAGO_GO_VERSION = 'v1.18.2';

// "v1.18.2 · b10c128": KataGo's release and the net the Go level plays with;
// null for the levels our own search serves.
function goKatagoVersion(engineId: string): string | null {
  const level = goBotLevelForEngineId(engineId);
  const net = level === null ? undefined : GO_KATAGO_LEVELS[level]?.net;
  if (!net) return null;
  const name = {
    small: 'b6c96',
    large: 'b10c128',
    kata9x9: 'kata9x9-b18c384nbt',
    human: 'b18c384nbt-humanv0',
  }[net];
  return `${KATAGO_GO_VERSION} · ${name}`;
}

// "abj-20261031-net-20261030" -> "AB-JChess-20261031 (net 20261030)": the release
// as its author tags it, and the net, since either one changes its play.
function abJchessVersion(): string | null {
  const match = /^abj-(.+?)-net-(.+)$/.exec(ABJCHESS_JIEQI_ENGINE_VERSION);
  return match ? `AB-JChess-${match[1]} (net ${match[2]})` : null;
}

// "jqe-331a6e61-net-it014" -> "331a6e61 · it014": source commit and net, since
// either one changes its play.
function jqeVersion(): string | null {
  const match = /^jqe-([0-9a-f]+)-net-(.+)$/.exec(JQE_JIEQI_ENGINE_VERSION);
  return match ? `${match[1]} · ${match[2]}` : null;
}

// "animalchess2025-f7743af9-b10c384-20260228-guard2" -> "f7743af9 · b10c384":
// the KataGomo commit and Kouza's net. The optional tail names what the server
// tells the engine beyond the position; it changes play, not the build shown.
function katagoVersion(): string | null {
  const match = /^[a-z0-9]+-([0-9a-f]{8})-(b\d+c\d+)-\d{8}(?:-[a-z0-9]+)?$/.exec(
    KATAGO_JUNGLE_ENGINE_VERSION,
  );
  return match ? `${match[1]} · ${match[2]}` : null;
}

// Misty's dark-chess and fog-xiangqi builds are registry entries carrying their
// own version ("Misty 1.6" is config.version '1.6').
function registryVersion(engineId: string): string | null {
  try {
    const { config } = loadEngine(engineId);
    return config.kind === 'python-subprocess' ? String(config.version) : null;
  } catch {
    return null;
  }
}

/** The version string for one engine id, or null when none is recorded. */
export function botEngineVersion(engineId: string): string | null {
  const ffqVersion = ffqBanqiEngineVersion(engineId);
  if (ffqVersion) return ffqVersion;
  if (engineId === 'rapfi-level-8') return `${RAPFI_ENGINE_REF} · strongest-20261117`;
  const threeKingdomsVersion = threeKingdomsBanqiEngineVersion(engineId);
  if (threeKingdomsVersion) return threeKingdomsVersion;
  if (isRapfiEngineId(engineId)) return RAPFI_ENGINE_REF;
  if (engineId.startsWith('pikafish-xiangqi-')) return PIKAFISH_XIANGQI_VERSION;
  if (engineId.startsWith('pikafish-jieqi-')) return PIKAFISH_JIEQI_ENGINE_REF;
  if (engineId.startsWith('fairy-stockfish-xiangqi-')) return XIANGQI_FSF_ENGINE_REF;
  if (engineId.startsWith('fairy-stockfish-duck-xiangqi-')) return DUCK_XIANGQI_FSF_ENGINE_REF;
  if (mistyDuckEngineTierFor(engineId)) {
    return `${MISTY_DUCK_ENGINE_VERSION} · net ${MISTY_DUCK_NET_VERSION}`;
  }
  if (engineId.startsWith('fairy-stockfish-atomic-xiangqi-')) return ATOMIC_XIANGQI_FSF_ENGINE_REF;
  if (
    engineId.startsWith('fairy-stockfish-fortress-xiangqi-') ||
    engineId.startsWith('fairy-stockfish-crazyhouse-xiangqi-')
  ) {
    return FAIRY_STOCKFISH_RELEASE_VERSION;
  }
  if (engineId.startsWith('go-bot-level-')) return goKatagoVersion(engineId);
  if (engineId === JIEQI_ABJCHESS_ENGINE_ID) return abJchessVersion();
  if (engineId === JIEQI_JQE_ENGINE_ID) return jqeVersion();
  if (engineId === KATAGO_JUNGLE_ENGINE_ID) return katagoVersion();
  if (engineId === 'misty-banqi' || engineId.startsWith('misty-banqi-level-'))
    return BANQI_ENGINE_VERSION;
  // The dropped 100K rung retains its historical build; every live tier is 0.6.0.
  if (engineId === 'misty-jungle-flip-level-7') return '0.5.1';
  if (engineId.startsWith('misty-jungle-flip')) return JUNGLE_FLIP_ENGINE_VERSION;
  if (jungleRustTierFor(engineId)) return JUNGLE_RUST_ENGINE_VERSION;
  if (engineId.startsWith('python-')) return registryVersion(engineId);
  return null;
}
