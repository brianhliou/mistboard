// Boot-time engine-binary self-check: the deploy tripwire.
//
// Each variant's PvE / analysis engine is a binary (a Rust "Misty*" engine, Pikafish, or
// Fairy-Stockfish) fetched into the image at build time behind a flag (see railpack.json).
// If a variant is switched ON at runtime but its engine binary was never provisioned, the
// old behavior was to silently fall back to a weaker in-process engine (PvE) or silently
// serve nothing (analysis) — a fail-open that hides a broken deploy. This check runs once
// at startup, verifies every ENABLED variant's binary is actually present, and alerts
// loudly (error log + engine alert email) for any that is intended-but-missing. It is
// read-only: it never changes serving behavior, only observes and reports.

import { atomicXiangqiFsfPath } from './atomic-xiangqi-fsf-engine.js';
import { banqiEnginePath } from './banqi-engine.js';
import { duckXiangqiFsfPath } from './duck-xiangqi-fsf-engine.js';
import {
  mistyDuckEngineConfigured,
  mistyDuckEnginePath,
  mistyDuckNetPath,
} from './duck-xiangqi-misty-engine.js';
import { sendEngineAlertNotification } from './engine-alert-email.js';
import {
  atomicXiangqiEnabled,
  banqiEnabled,
  crazyhouseXiangqiEnabled,
  duckXiangqiEnabled,
  fortressXiangqiEnabled,
  goEnabled,
  jieqiEnabled,
  jungleEnabled,
  jungleFlipEnabled,
  xiangqiEnabled,
} from './feature-flags.js';
import { goKatagoFiles, goKatagoPath } from './go-katago-engine.js';
import {
  abJchessNetPath,
  abJchessPath,
  jqeEnabled,
  jqeNetPath,
  jqePath,
  pikaJieqiPath,
} from './jieqi-engine.js';
import { jungleEnginePath } from './jungle-engine.js';
import { jungleFlipEnginePath } from './jungle-flip-engine.js';
import { katagoJungleEnginePath, katagoJungleNetPath } from './jungle-katago-engine.js';
import { logger } from './obs.js';
import { fairyStockfishPath } from './uci-engine-harness.js';
import { pikafishXiangqiPath } from './xiangqi-pikafish-engine.js';

type EngineProbe = {
  /** Variant this engine serves (label for logs/alerts). */
  variant: string;
  /** The engine binary's human name (e.g. 'jungle-engine', 'pikafish'). */
  binary: string;
  /** True when the variant is switched on and therefore needs its engine present. */
  enabled: () => boolean;
  /** Resolves the binary's path; THROWS when it is not on the box. */
  resolvePath: () => string;
  /** For an engine of several files: each file found, logged when all are. */
  files?: () => Record<string, string>;
};

// One probe per variant whose engine is an external binary. Perfect-info variants
// (xiangqi/fortress via FSF/Pikafish) and the hidden-identity ones (jieqi/banqi/
// jungle-flip) and jungle all go here. The fog variants are served by the separate
// engine-worker, not a web-service binary, so they are intentionally absent.
const ENGINE_PROBES: readonly EngineProbe[] = [
  {
    variant: 'xiangqi',
    binary: 'pikafish',
    enabled: xiangqiEnabled,
    resolvePath: pikafishXiangqiPath,
  },
  {
    variant: 'fortress-xiangqi',
    binary: 'fairy-stockfish',
    enabled: fortressXiangqiEnabled,
    resolvePath: fairyStockfishPath,
  },
  {
    // The shared stock binary, like fortress: crazyhouse xiangqi is a custom
    // variants.ini over the built-in xiangqi, no patch.
    variant: 'crazyhouse-xiangqi',
    binary: 'fairy-stockfish',
    enabled: crazyhouseXiangqiEnabled,
    resolvePath: fairyStockfishPath,
  },
  {
    // Its OWN binary, not the shared Fairy-Stockfish: stock FSF cannot play this
    // variant at all (MAX_MOVES = 1024 against a 4,901-turn peak), so
    // duckXiangqiFsfPath deliberately has no fallback and this probe reports a
    // missing patched build as missing rather than as a quietly wrong engine.
    variant: 'duck-xiangqi',
    binary: 'fairy-stockfish-duck-xiangqi',
    enabled: duckXiangqiEnabled,
    resolvePath: duckXiangqiFsfPath,
  },
  {
    // Misty's level of the same game, and its net. Probed only where an operator
    // configured it: with neither variable set the level is simply not offered.
    variant: 'duck-xiangqi',
    binary: 'duck-xiangqi-engine',
    enabled: () => duckXiangqiEnabled() && mistyDuckEngineConfigured(),
    resolvePath: () => {
      mistyDuckNetPath();
      return mistyDuckEnginePath();
    },
  },
  {
    // Its own binary too: stock FSF would play a different game (chess-shaped
    // blasts, cannon shots that clear a rank), so the resolver has no fallback.
    variant: 'atomic-xiangqi',
    binary: 'fairy-stockfish-atomic-xiangqi',
    enabled: atomicXiangqiEnabled,
    resolvePath: atomicXiangqiFsfPath,
  },
  { variant: 'jieqi', binary: 'pikafish-jieqi', enabled: jieqiEnabled, resolvePath: pikaJieqiPath },
  {
    // The top slot's engine and its net (fetched from the author's release by
    // railpack.json). Missing either one hides the slot (abJchessAvailable) rather
    // than failing the jieqi ladder.
    variant: 'jieqi',
    binary: 'ab-jchess',
    enabled: jieqiEnabled,
    resolvePath: () => {
      abJchessNetPath();
      return abJchessPath();
    },
  },
  {
    // jqe, one rung under AB-JChess, binary and net from our engines release. Checked only
    // while MISTBOARD_JQE_ENABLED is on, so a held bot never pages anyone.
    variant: 'jieqi',
    binary: 'jqe',
    enabled: () => jieqiEnabled() && jqeEnabled(),
    resolvePath: () => {
      jqeNetPath();
      return jqePath();
    },
  },
  { variant: 'banqi', binary: 'banqi-engine', enabled: banqiEnabled, resolvePath: banqiEnginePath },
  {
    variant: 'jungle',
    binary: 'jungle-engine',
    enabled: jungleEnabled,
    resolvePath: jungleEnginePath,
  },
  {
    // The top jungle seat's engine and its net (fetched from Kouza's Dandelion
    // release by railpack.json). Missing either one hides the seat
    // (katagoJungleAvailable) rather than failing the jungle ladder.
    variant: 'jungle',
    binary: 'katago-jungle',
    enabled: jungleEnabled,
    resolvePath: () => {
      katagoJungleNetPath();
      return katagoJungleEnginePath();
    },
  },
  {
    variant: 'jungle-flip',
    binary: 'jungle-flip-engine',
    enabled: jungleFlipEnabled,
    resolvePath: jungleFlipEnginePath,
  },
  {
    // KataGo and its four nets (fetched from KataGo's own site by railpack.json,
    // which soft-fails). Missing a net, the levels that play on it fail closed
    // (their games abort or forfeit, decided 2026-12-13) and game review is off,
    // so this is the only signal. Present, the log names each file.
    variant: 'go',
    binary: 'katago-go',
    enabled: goEnabled,
    resolvePath: goKatagoPath,
    files: goKatagoFiles,
  },
];

export type EngineBootCheckResult = {
  checked: number;
  present: string[];
  missing: Array<{ variant: string; binary: string; error: string }>;
};

/**
 * The enabled engines this box cannot run right now, with no logging or alerting:
 * the daily readout's view of the same probes the boot check alerts on. An upstream
 * net download that soft-failed at build time (scripts/fetch-abjchess-net.sh) shows
 * up here as the AB-JChess probe for as long as the image lacks it.
 */
export function missingEngineBinaries(
  probes: readonly EngineProbe[] = ENGINE_PROBES,
): Array<{ variant: string; binary: string }> {
  const missing: Array<{ variant: string; binary: string }> = [];
  for (const probe of probes) {
    if (!probe.enabled()) continue;
    try {
      probe.resolvePath();
    } catch {
      missing.push({ variant: probe.variant, binary: probe.binary });
    }
  }
  return missing;
}

type BootLogger = {
  info: (obj: object, msg?: string) => void;
  error: (obj: object, msg?: string) => void;
};

type BootCheckDeps = {
  logger?: BootLogger;
  alert?: typeof sendEngineAlertNotification;
};

/**
 * Verify that every ENABLED variant's engine binary is present, alerting for any that is
 * intended-but-missing. Returns the tally (also useful for tests). Probes and deps are
 * injectable so the check can be unit-tested without touching the filesystem or email.
 */
export function verifyEngineBinariesAtBoot(
  probes: readonly EngineProbe[] = ENGINE_PROBES,
  deps: BootCheckDeps = {},
): EngineBootCheckResult {
  const log = deps.logger ?? logger;
  const alert = deps.alert ?? sendEngineAlertNotification;
  const present: string[] = [];
  const missing: EngineBootCheckResult['missing'] = [];

  for (const probe of probes) {
    if (!probe.enabled()) continue;
    try {
      probe.resolvePath();
      present.push(probe.variant);
      if (probe.files) {
        log.info(
          { kind: 'engine_files_present', variant: probe.variant, files: probe.files() },
          `Engine files present for '${probe.variant}': ${probe.binary} and its nets`,
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      missing.push({ variant: probe.variant, binary: probe.binary, error: message });
      log.error(
        {
          kind: 'engine_binary_missing',
          variant: probe.variant,
          binary: probe.binary,
          error: message,
        },
        `Engine binary missing for enabled variant '${probe.variant}': ${probe.binary}`,
      );
      // Fire-and-forget: sendEngineAlertNotification self-guards on config + throttles,
      // so a missing binary pages once (per throttle window) without blocking boot.
      void alert({
        severity: 'critical',
        alert_kind: 'engine_binary_missing',
        variant: probe.variant,
        binary: probe.binary,
        error: message,
      });
    }
  }

  const checked = present.length + missing.length;
  if (missing.length === 0) {
    log.info(
      { kind: 'engine_boot_check', checked, present: present.length, missing: 0 },
      `Engine boot check: all ${checked} enabled engine binaries present`,
    );
  } else {
    log.error(
      { kind: 'engine_boot_check', checked, present: present.length, missing: missing.length },
      `Engine boot check: ${missing.length} of ${checked} enabled engine binaries MISSING`,
    );
  }
  return { checked, present, missing };
}
