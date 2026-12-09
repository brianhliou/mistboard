// Start-position FEN, one entry point per variant.
//
// A study chapter (and, later, an analysis board) may be rooted at a hand-set
// position instead of the variant's standard start. The position travels as a
// FEN string, so every surface that offers the box needs two things: is this
// FEN legal for THIS variant, and what is its canonical spelling. Both live
// here, behind a fail-closed dispatch, so the study dialog, the chapter dialog,
// and anything added later cannot drift apart or silently accept a FEN the
// board could not replay.
//
// This module deliberately returns only STRINGS. Rebuilding the position into a
// variant state is the caller's job (review/study-review.ts does it per board),
// because each variant's state type is its own — a shared return type would have
// to be `unknown` and would lose exactly the safety the dispatch is for.
//
// Membership is not a product call: a variant is here once it HAS a parser. The
// hidden-deal variants (banqi, jieqi, jungle-flip,
// three-kingdoms-banqi) qualify through their DEALT
// FEN (dealt-fen.ts): the placement plus the unrevealed pool is a complete public
// description, and the hidden assignment under the face-down tiles is sampled
// ONCE here and pinned in the sixth field. So their canonical spelling is always
// the six-field dealt form, and a stored root replays the same deal every time.
// (Studies still pin their own eligibility list, STUDY_ELIGIBLE_SPEC_IDS, which
// does not follow this one.)

import { banqiStateToDealtFen, parseBanqiFen } from './banqi-fen.js';
import { duckXiangqiFen, parseDuckXiangqiFen } from './duck-xiangqi-fen.js';
import {
  ATOMIC_XIANGQI_SPEC_ID,
  BANQI_SPEC_ID,
  CHESS_SPEC_ID,
  CHINESE_CHECKERS_SPEC_ID,
  CRAZYHOUSE_XIANGQI_SPEC_ID,
  DARK_CHESS_SPEC_ID,
  DARK_XIANGQI_SPEC_ID,
  DUCK_XIANGQI_SPEC_ID,
  FORTRESS_XIANGQI_SPEC_ID,
  type GameSpecId,
  GO_SPEC_ID,
  GOMOKU_SPEC_ID,
  JIEQI_SPEC_ID,
  JUNGLE_FLIP_SPEC_ID,
  JUNGLE_SPEC_ID,
  THREE_KINGDOMS_BANQI_SPEC_ID,
  XIANGQI_SPEC_ID,
} from './game-specs.js';
import { jieqiStateToDealtFen, parseJieqiFen } from './jieqi-fen.js';
import { jungleStateToEngineFen, parseJungleFen } from './jungle-fen.js';
import { jungleFlipStateToDealtFen, parseJungleFlipFen } from './jungle-flip-fen.js';
import {
  parseThreeKingdomsBanqiFen,
  threeKingdomsBanqiStateToDealtFen,
} from './three-kingdoms-banqi-fen.js';
import { darkChessFen, parseDarkChessFen, parseStandardChessFen } from './variants.js';
import { createBanqiDeal, createInitialBanqiState } from './variants-banqi.js';
import {
  chineseCheckersPosition,
  parseChineseCheckersPosition,
} from './variants-chinese-checkers.js';
import { crazyhouseXiangqiFen, parseCrazyhouseXiangqiFen } from './variants-crazyhouse-xiangqi.js';
import { fortressXiangqiEngineFen, parseFortressXiangqiFen } from './variants-fortress-xiangqi.js';
import { goPosition, parseGoPosition } from './variants-go.js';
import { gomokuFen, parseGomokuFen } from './variants-gomoku.js';
import { createInitialJieqiState, createJieqiDeal } from './variants-jieqi.js';
import { createInitialJungleFlipState, createJungleFlipDeal } from './variants-jungle-flip.js';
import { createInitialThreeKingdomsBanqiState } from './variants-three-kingdoms-banqi.js';
import { parseStandardXiangqiFen, standardXiangqiFen } from './xiangqi-position.js';

/** Specs whose start position can be given as a FEN. */
export const START_FEN_SPEC_IDS: readonly GameSpecId[] = [
  XIANGQI_SPEC_ID,
  JUNGLE_SPEC_ID,
  FORTRESS_XIANGQI_SPEC_ID,
  DARK_XIANGQI_SPEC_ID,
  DARK_CHESS_SPEC_ID,
  BANQI_SPEC_ID,
  JIEQI_SPEC_ID,
  JUNGLE_FLIP_SPEC_ID,
  THREE_KINGDOMS_BANQI_SPEC_ID,
  DUCK_XIANGQI_SPEC_ID,
  ATOMIC_XIANGQI_SPEC_ID,
  CRAZYHOUSE_XIANGQI_SPEC_ID,
  CHESS_SPEC_ID,
  GOMOKU_SPEC_ID,
  GO_SPEC_ID,
  // The kernel's own position string (variants-chinese-checkers.ts): ranks top
  // down, R/B and runs of empty holes, then the side to move. One format for
  // the board, the engine and a study root (#1232).
  CHINESE_CHECKERS_SPEC_ID,
];

export function hasStartFen(spec: string): boolean {
  return (START_FEN_SPEC_IDS as readonly string[]).includes(spec);
}

/** The start position a NEW document of this variant should open at, as a
 *  canonical FEN.
 *
 *  For the deterministic variants this is just their standard opening, and a
 *  caller could equally have stored nothing. For the dealt three it is a FRESH
 *  DEAL, and storing it is the whole point: a banqi, jieqi or flip jungle
 *  document that records only moves replays into a different game every time it
 *  is opened, because there is no standard start to replay from.
 *
 *  `rng` is injected so a caller can seed it; tests pass a fixed generator. */
export function initialStartFen(spec: string, rng: () => number = Math.random): string | null {
  switch (spec) {
    case BANQI_SPEC_ID:
      return banqiStateToDealtFen(createInitialBanqiState('start', createBanqiDeal(rng)));
    case JIEQI_SPEC_ID:
      return jieqiStateToDealtFen(createInitialJieqiState('start', createJieqiDeal(rng)));
    case JUNGLE_FLIP_SPEC_ID:
      return jungleFlipStateToDealtFen(
        createInitialJungleFlipState('start', createJungleFlipDeal(rng)),
      );
    case THREE_KINGDOMS_BANQI_SPEC_ID:
      return threeKingdomsBanqiStateToDealtFen(createInitialThreeKingdomsBanqiState('start', rng));
    // Deterministic variants need no stored root: replaying from their standard
    // opening reproduces the document exactly.
    default:
      return null;
  }
}

/** Whether a variant's start is a random deal, so a document of it is only
 *  reconstructable from a stored root FEN. */
export function startIsDealt(spec: string): boolean {
  return (
    spec === BANQI_SPEC_ID ||
    spec === JIEQI_SPEC_ID ||
    spec === JUNGLE_FLIP_SPEC_ID ||
    spec === THREE_KINGDOMS_BANQI_SPEC_ID
  );
}

export type NormalizeStartFenResult = { ok: true; fen: string } | { ok: false; error: string };

/** Validate a pasted start position and return its canonical spelling — the form
 *  the variant's own writer produces, so a stored rootFen always round-trips.
 *  Unknown or FEN-less specs are refused rather than defaulted. */
export function normalizeStartFen(spec: string, fen: string): NormalizeStartFenResult {
  switch (spec) {
    case GO_SPEC_ID: {
      // A position string (goPosition): a study chapter starts from a game in
      // play, never a finished one.
      const parsed = parseGoPosition(fen);
      return parsed.ok ? { ok: true, fen: goPosition(parsed.state) } : parsed;
    }
    case GOMOKU_SPEC_ID: {
      const parsed = parseGomokuFen(fen);
      return parsed.ok ? { ok: true, fen: gomokuFen(parsed.state) } : parsed;
    }
    case CHINESE_CHECKERS_SPEC_ID: {
      const parsed = parseChineseCheckersPosition(fen);
      return parsed.ok ? { ok: true, fen: chineseCheckersPosition(parsed.state) } : parsed;
    }
    case XIANGQI_SPEC_ID: {
      const parsed = parseStandardXiangqiFen(fen);
      return parsed.ok ? { ok: true, fen: standardXiangqiFen(parsed.state) } : parsed;
    }
    case DARK_XIANGQI_SPEC_ID: {
      // Same board and same writer as standard xiangqi; only the legality bar
      // moves, because under fog a general may stand en prise.
      const parsed = parseStandardXiangqiFen(fen, 'fen-import', { allowExposedGeneral: true });
      return parsed.ok ? { ok: true, fen: standardXiangqiFen(parsed.state) } : parsed;
    }
    case ATOMIC_XIANGQI_SPEC_ID: {
      // Standard board, standard array, standard spelling: the explosion is a
      // rule about captures, not about positions, so a xiangqi-legal position
      // is an atomic-legal one. The standard parser's bar (no exposed general,
      // no facing) is the right one.
      const parsed = parseStandardXiangqiFen(fen);
      return parsed.ok ? { ok: true, fen: standardXiangqiFen(parsed.state) } : parsed;
    }
    case CRAZYHOUSE_XIANGQI_SPEC_ID: {
      // The standard board with both hands in brackets, Fairy-Stockfish's
      // spelling. The parser's bar: every piece on a point it could stand on,
      // no more of a role than the two sets hold, no general in hand.
      const parsed = parseCrazyhouseXiangqiFen(fen);
      return parsed.ok ? { ok: true, fen: crazyhouseXiangqiFen(parsed.state) } : parsed;
    }
    case JUNGLE_SPEC_ID: {
      const parsed = parseJungleFen(fen);
      return parsed.ok ? { ok: true, fen: jungleStateToEngineFen(parsed.state) } : parsed;
    }
    case FORTRESS_XIANGQI_SPEC_ID: {
      const parsed = parseFortressXiangqiFen(fen);
      return parsed.ok ? { ok: true, fen: fortressXiangqiEngineFen(parsed.state) } : parsed;
    }
    // Duck Xiangqi's canonical spelling is the SEVEN-field form: the duck's point
    // is part of the position (it blocks, screens and breaks the general file), so
    // a six-field paste is read as "the duck is not on the board yet" and
    // normalized to a trailing '-'. See duck-xiangqi-fen.ts.
    case DUCK_XIANGQI_SPEC_ID: {
      const parsed = parseDuckXiangqiFen(fen);
      return parsed.ok ? { ok: true, fen: duckXiangqiFen(parsed.state) } : parsed;
    }
    case DARK_CHESS_SPEC_ID: {
      const parsed = parseDarkChessFen(fen);
      return parsed.ok ? { ok: true, fen: darkChessFen(parsed.state) } : parsed;
    }
    // Same board, same writer, the full legality bar (no opposite check).
    case CHESS_SPEC_ID: {
      const parsed = parseStandardChessFen(fen);
      return parsed.ok ? { ok: true, fen: darkChessFen(parsed.state) } : parsed;
    }
    // Hidden-deal variants: the canonical spelling is the six-field DEALT fen.
    // A public five-field paste samples its hidden identities here, once; the
    // dealt form then round-trips deterministically.
    case BANQI_SPEC_ID: {
      const parsed = parseBanqiFen(fen);
      return parsed.ok ? { ok: true, fen: banqiStateToDealtFen(parsed.state) } : parsed;
    }
    case THREE_KINGDOMS_BANQI_SPEC_ID: {
      const parsed = parseThreeKingdomsBanqiFen(fen);
      return parsed.ok
        ? { ok: true, fen: threeKingdomsBanqiStateToDealtFen(parsed.state) }
        : parsed;
    }
    case JIEQI_SPEC_ID: {
      const parsed = parseJieqiFen(fen);
      return parsed.ok ? { ok: true, fen: jieqiStateToDealtFen(parsed.state) } : parsed;
    }
    case JUNGLE_FLIP_SPEC_ID: {
      const parsed = parseJungleFlipFen(fen);
      return parsed.ok ? { ok: true, fen: jungleFlipStateToDealtFen(parsed.state) } : parsed;
    }
    default:
      return { ok: false, error: 'That variant cannot start from a pasted position.' };
  }
}
