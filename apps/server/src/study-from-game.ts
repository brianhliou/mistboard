// "New study from this game" for the hidden-deal variants (#1363).
//
// A study chapter of a finished game may carry its full deal (the finished-game
// study exception, 2026-11-15), and this module is the only server path that
// writes one from a played game. It reads the deal from the stored room-created
// event, and only after finalizedTenantGame confirms the game finished and was
// persisted; no client flag, clock or in-memory projection authorizes it. The
// deal goes straight into a private study the caller owns. Nothing here is
// served by the game's own read surfaces: live rooms, reconnect streams,
// replays and the PGN/JSON exports carry exactly what they did before.
//
// Each variant needs a writer: a dealt FEN of the starting position plus the
// game's moves in the study's own move grammar, checked by replaying them on
// the study's rules against the game's own position after every move. A
// variant without one gets no button (STUDY_FROM_GAME_WRITERS is fail-closed),
// and study-from-game.test.ts fails when a hidden-deal study variant lacks one.
import { isDeepStrictEqual } from 'node:util';
import {
  applyBanqiMove,
  applyFFQBanqiReplayMove,
  applyJieqiMove,
  applyJungleFlipMove,
  applyThreeKingdomsBanqiMove,
  BANQI_SPEC_ID,
  BANQI_STUDY_MOVE_OPTIONS,
  type BanqiMove,
  banqiStateToDealtFen,
  createInitialFFQBanqiReplayState,
  FFQ_BANQI_FACE_UP_SQUARES,
  FFQ_BANQI_PUBLIC_REPLAY,
  FFQ_BANQI_SPEC_ID,
  type FFQBanqiReplayIdentity,
  type FFQBanqiReplayMove,
  type FFQBanqiReplayState,
  ffqBanqiReplayMoveToUci,
  getFFQBanqiPlayerView,
  JIEQI_SPEC_ID,
  type JieqiMove,
  JUNGLE_FLIP_SPEC_ID,
  type JungleFlipMove,
  jieqiStateToDealtFen,
  jungleFlipStateToDealtFen,
  parseBanqiFen,
  parseJieqiFen,
  parseJungleFlipFen,
  parseThreeKingdomsBanqiFen,
  THREE_KINGDOMS_BANQI_SPEC_ID,
  type ThreeKingdomsBanqiMove,
  threeKingdomsBanqiStateToDealtFen,
} from '@mistboard/game';
import { banqiTenant } from './banqi-tenant.js';
import { ffqBanqiTenant } from './ffq-banqi-tenant.js';
import {
  type FinalizedGameStore,
  type FinalizedTenantGame,
  finalizedTenantGame,
} from './finalized-tenant-game.js';
import { DEFAULT_SITE_HOST } from './game-export-shared.js';
import { isInternalEngineTestLog } from './internal-engine-test.js';
import { jieqiTenant } from './jieqi-tenant.js';
import { jungleFlipTenant } from './jungle-flip-tenant.js';
import type { RecentEveGameRecord } from './persistence.js';
import * as persistence from './persistence.js';
import { postgamePlayers } from './routes/lib.js';
import { threeKingdomsBanqiTenant } from './three-kingdoms-banqi-tenant.js';
import { applyTenantEvent, replayTenantEvents } from './variant-tenant/runtime.js';
import type { TenantGameStateLike, VariantTenant } from './variant-tenant/tenant.js';

export type StudyTreeNode = { uci: string; children: StudyTreeNode[] };
export type StudyFromGameTree = {
  version: 1;
  root: { children: StudyTreeNode[] };
  rootFen?: string;
  replay?: string;
  initialRevealed?: unknown[];
};

export type StudyFromGameRefusal = 'not_found' | 'no_site_deal' | 'replay_mismatch';
export type StudyFromGameResult =
  | {
      ok: true;
      variant: string;
      name: string;
      tags: { red?: string; black?: string; date: string; site: string };
      tree: StudyFromGameTree;
    }
  | { ok: false; error: StudyFromGameRefusal };

export type StudyFromGameWriter = {
  /** Review page of a finished game, for the chapter's source link. */
  gameRoute: string;
  /** Name of the study when a seat has no name (a guest game). */
  fallbackName: string;
  build(roomId: string, store: FinalizedGameStore): Promise<StudyFromGameResult>;
};

const liveStore: FinalizedGameStore = {
  getGameSummary: (roomId) => persistence.getGameSummary(roomId),
  loadRoomEvents: (roomId) => persistence.loadRoomEvents(roomId),
};
let store: FinalizedGameStore = liveStore;

/** Tests only: read games from a fixture store, or pass null to restore the
 *  database. */
export function setStudyFromGameStoreForTests(next: FinalizedGameStore | null): void {
  store = next ?? liveStore;
}

/** The mainline as a chain of nodes, the shape a study chapter stores. */
export function mainlineTree(tokens: readonly string[]): StudyTreeNode[] {
  let children: StudyTreeNode[] = [];
  for (let i = tokens.length - 1; i >= 0; i -= 1) children = [{ uci: tokens[i]!, children }];
  return children;
}

// Seat names as the postgame page shows them: a private seat reads
// 'Anonymous', never its handle, so a study made public later names no one
// the game did not. games.white_name / black_name (first and second mover) are
// the last fallback, as in the exports.
//
// The `red` tag is the first seat and `black` the second, as everywhere a study
// reads them. In the flip variants that is the order of play and not the colour:
// the page takes the colour from the opening flip on the board.
function chapterMeta(
  writer: Pick<StudyFromGameWriter, 'gameRoute' | 'fallbackName'>,
  colors: readonly string[],
  game: RecentEveGameRecord,
) {
  const players = postgamePlayers(game.participants ?? [], {
    whiteName: game.whiteName,
    blackName: game.blackName,
  });
  const nameOf = (index: number) => {
    const seat = players.find((player) => player.color === colors[index]);
    return (seat?.name ?? (index === 0 ? game.whiteName : game.blackName))?.trim();
  };
  const first = nameOf(0);
  const second = nameOf(1);
  return {
    name: first && second ? `${first} vs ${second}` : writer.fallbackName,
    tags: {
      ...(first ? { red: first } : {}),
      ...(second ? { black: second } : {}),
      date: game.endedAt.toISOString().slice(0, 10),
      site: `${DEFAULT_SITE_HOST}${writer.gameRoute}/${game.roomId}`,
    },
  };
}

/** A game whose deal the site did not make (an imported game, an engine
 * canary) has no deal of ours to put in a study. */
function hasSiteDeal(finalized: FinalizedTenantGame<string, unknown, unknown, string>): boolean {
  const created = finalized.events[0];
  return (
    created?.type === 'room-created' &&
    created.setup !== undefined &&
    created.origin === undefined &&
    created.internalEngineTest === undefined &&
    finalized.game.mode !== 'imported' &&
    !isInternalEngineTestLog(finalized.events)
  );
}

type SquareMove = { from: string; to: string };

/** Writer for a variant whose study roots at a dealt FEN and plays moves as
 * `${from}${to}` (a flip names its square twice). */
function dealtFenWriter<
  Kind extends string,
  C extends string,
  M extends SquareMove,
  State extends TenantGameStateLike<C> & { board: unknown },
  View,
  Spec extends string,
>(options: {
  tenant: VariantTenant<Kind, C, M, State, View, Spec>;
  variant: string;
  gameRoute: string;
  fallbackName: string;
  dealtFen(state: State): string;
  /** The study's own root: null when the FEN does not parse as a full deal. */
  parse(fen: string): State | null;
  /** The study's own move rule: null when it refuses the move. */
  apply(state: State, move: M): State | null;
}): StudyFromGameWriter {
  const { tenant } = options;
  return {
    gameRoute: options.gameRoute,
    fallbackName: options.fallbackName,
    async build(roomId, store) {
      const finalized = await finalizedTenantGame(tenant, options.variant, roomId, store);
      if (!finalized) return { ok: false, error: 'not_found' };
      if (!hasSiteDeal(finalized as FinalizedTenantGame<string, unknown, unknown, string>))
        return { ok: false, error: 'no_site_deal' };
      let projection = replayTenantEvents(tenant, finalized.events.slice(0, 1));
      const rootFen = options.dealtFen(projection.state);
      // Jieqi spells a never-determined identity '?': not a deal.
      if (rootFen.includes('?')) return { ok: false, error: 'no_site_deal' };
      let study = options.parse(rootFen);
      if (!study || !isDeepStrictEqual(study.board, projection.state.board))
        return { ok: false, error: 'replay_mismatch' };
      const tokens: string[] = [];
      for (const event of finalized.events.slice(1)) {
        projection = applyTenantEvent(tenant, projection, event);
        if (event.type !== 'move-played') continue;
        // Every flip turns up what the game turned up, move by move.
        const next: State | null = options.apply(study, event.move);
        if (!next || !isDeepStrictEqual(next.board, projection.state.board))
          return { ok: false, error: 'replay_mismatch' };
        study = next;
        tokens.push(`${event.move.from}${event.move.to}`);
      }
      return {
        ok: true,
        variant: options.variant,
        ...chapterMeta(options, options.tenant.colors, finalized.game),
        tree: { version: 1, rootFen, root: { children: mainlineTree(tokens) } },
      };
    },
  };
}

const banqiWriter = dealtFenWriter({
  tenant: banqiTenant,
  variant: BANQI_SPEC_ID,
  gameRoute: '/banqi/game',
  fallbackName: 'Banqi game',
  dealtFen: banqiStateToDealtFen,
  parse(fen) {
    const parsed = parseBanqiFen(fen);
    return parsed.ok && !parsed.sampled ? parsed.state : null;
  },
  apply(state, move: BanqiMove) {
    const next = applyBanqiMove(state, move, BANQI_STUDY_MOVE_OPTIONS);
    return next === state ? null : next;
  },
});

// Jieqi: a study-only path. The PGN and JSON exports keep their masked form;
// only this chapter, of a finished site game, carries the deal.
const jieqiWriter = dealtFenWriter({
  tenant: jieqiTenant,
  variant: JIEQI_SPEC_ID,
  gameRoute: '/jieqi/game',
  fallbackName: 'Jieqi game',
  dealtFen: jieqiStateToDealtFen,
  parse(fen) {
    const parsed = parseJieqiFen(fen);
    return parsed.ok && !parsed.sampled ? parsed.state : null;
  },
  apply(state, move: JieqiMove) {
    const piece = state.board[move.from];
    if (!piece || piece.unknown) return null;
    const next = applyJieqiMove(state, move);
    return next === state ? null : next;
  },
});

const jungleFlipWriter = dealtFenWriter({
  tenant: jungleFlipTenant,
  variant: JUNGLE_FLIP_SPEC_ID,
  gameRoute: '/jungle-flip/game',
  fallbackName: 'Flip Jungle game',
  dealtFen: jungleFlipStateToDealtFen,
  parse(fen) {
    const parsed = parseJungleFlipFen(fen);
    return parsed.ok && !parsed.sampled ? parsed.state : null;
  },
  apply(state, move: JungleFlipMove) {
    const next = applyJungleFlipMove(state, move);
    return next === state ? null : next;
  },
});

// Three Kingdoms banqi: a dealt root under the finished-game study exception;
// its PGN and JSON exports stay on the public replay (#1002).
const threeKingdomsBanqiWriter = dealtFenWriter({
  tenant: threeKingdomsBanqiTenant,
  variant: THREE_KINGDOMS_BANQI_SPEC_ID,
  gameRoute: '/three-kingdoms-banqi/game',
  fallbackName: 'Three Kingdoms Banqi game',
  dealtFen: threeKingdomsBanqiStateToDealtFen,
  parse(fen) {
    const parsed = parseThreeKingdomsBanqiFen(fen);
    return parsed.ok && !parsed.sampled ? parsed.state : null;
  },
  apply(state, move: ThreeKingdomsBanqiMove) {
    const next = applyThreeKingdomsBanqiMove(state, move);
    return next === state ? null : next;
  },
});

// Fanfanqi: no dealt root. Its study is the public replay (#1002): the four
// opening identities, then each move with what its flip turned up or the
// covered piece it took, both public in FFQ. The backs still on the board
// stay anonymous, so every reveal matches the game and nothing else leaves it.
const ffqBanqiWriter: StudyFromGameWriter = {
  gameRoute: '/ffq-banqi/game',
  fallbackName: 'Fanfanqi game',
  async build(roomId, store) {
    const finalized = await finalizedTenantGame(ffqBanqiTenant, FFQ_BANQI_SPEC_ID, roomId, store);
    if (!finalized) return { ok: false, error: 'not_found' };
    if (!hasSiteDeal(finalized as FinalizedTenantGame<string, unknown, unknown, string>))
      return { ok: false, error: 'no_site_deal' };
    let projection = replayTenantEvents(ffqBanqiTenant, finalized.events.slice(0, 1));
    const publicBoard = () => getFFQBanqiPlayerView(projection.state, 'observer').board;
    const initialRevealed: FFQBanqiReplayIdentity[] = [];
    for (const square of FFQ_BANQI_FACE_UP_SQUARES) {
      const piece = publicBoard()[square];
      if (!piece || piece.faceDown) return { ok: false, error: 'replay_mismatch' };
      initialRevealed.push({ color: piece.color, role: piece.role });
    }
    const tokens: string[] = [];
    try {
      let study: FFQBanqiReplayState = createInitialFFQBanqiReplayState('study', initialRevealed);
      if (!isDeepStrictEqual(study.board, publicBoard()))
        return { ok: false, error: 'replay_mismatch' };
      for (const event of finalized.events.slice(1)) {
        if (event.type !== 'move-played') {
          projection = applyTenantEvent(ffqBanqiTenant, projection, event);
          continue;
        }
        const { from, to } = event.move;
        const target = projection.state.board[to];
        const flip = from === to;
        const move: FFQBanqiReplayMove = { from, to };
        if (target?.faceDown) {
          const identity = { color: target.color, role: target.role };
          if (flip) move.revealed = identity;
          else move.capturedHidden = identity;
        }
        projection = applyTenantEvent(ffqBanqiTenant, projection, event);
        study = applyFFQBanqiReplayMove(study, move);
        if (!isDeepStrictEqual(study.board, publicBoard()))
          return { ok: false, error: 'replay_mismatch' };
        tokens.push(ffqBanqiReplayMoveToUci(move));
      }
    } catch {
      // The public replay throws on any move it cannot account for.
      return { ok: false, error: 'replay_mismatch' };
    }
    return {
      ok: true,
      variant: FFQ_BANQI_SPEC_ID,
      ...chapterMeta(ffqBanqiWriter, ffqBanqiTenant.colors, finalized.game),
      tree: {
        version: 1,
        replay: FFQ_BANQI_PUBLIC_REPLAY,
        initialRevealed,
        root: { children: mainlineTree(tokens) },
      },
    };
  },
};

/** Keyed by game spec id. A variant missing here has no study-from-game path:
 * the lookup refuses it rather than falling back to another variant's writer. */
export const STUDY_FROM_GAME_WRITERS: Readonly<Record<string, StudyFromGameWriter>> = {
  [BANQI_SPEC_ID]: banqiWriter,
  [FFQ_BANQI_SPEC_ID]: ffqBanqiWriter,
  [JIEQI_SPEC_ID]: jieqiWriter,
  [JUNGLE_FLIP_SPEC_ID]: jungleFlipWriter,
  [THREE_KINGDOMS_BANQI_SPEC_ID]: threeKingdomsBanqiWriter,
};

export function studyFromGameWriter(variant: string): StudyFromGameWriter | null {
  return Object.hasOwn(STUDY_FROM_GAME_WRITERS, variant) ? STUDY_FROM_GAME_WRITERS[variant]! : null;
}

export async function buildStudyFromGame(
  variant: string,
  roomId: string,
): Promise<StudyFromGameResult> {
  const writer = studyFromGameWriter(variant);
  if (!writer) return { ok: false, error: 'not_found' };
  return writer.build(roomId, store);
}
