// Study chapter -> board dispatch. A study chapter is variant-generic below this
// line (the serialized tree carries UCIs only), but each variant needs its own
// tree-review stack to render and replay it, so this module is the fail-closed
// switch from a chapter's `variant` to that stack. Same shape as
// variant-analysis.ts: every case dynamic-imports its own review module so the
// study page does not ship five board stacks.
//
// Every variant pins its start through a standard position, a persisted deal,
// or an observed public opening. Saved lines never replay against a fresh deal.

import type { StudyVariantId } from '../study-catalog.js';
import './../game-route.css';
import './../dark-xiangqi-postgame.css';
import type { DecisionOverlay } from './analysis-marks.js';
import type { GameAnalysis } from './game-analysis.js';
import { storedStudyAnalysisSource } from './study-analysis.js';
import type { TreeReviewConfig, TreeReviewHandle } from './tree-review.js';

/** The study page's slice of TreeReviewConfig: no `moves` (a study always seeds
 *  from `initialTree`), no whole-game `analysis` request (a chapter's analysis
 *  is produced server-side and arrives as `storedAnalysis`), and a composition start
 *  given as a FEN string — resolving it to a truth state is the variant branch's
 *  job, since each variant's state type is its own and a shared one would have to
 *  be `unknown`. A FEN that no longer parses degrades to the standard start
 *  rather than blanking the page, the same posture the page takes toward a
 *  corrupt tree blob. */
export type StudyReviewConfig = Omit<
  TreeReviewConfig<never>,
  // `explorer` is variant-typed (its handlers carry the concrete Move/Arrow); a
  // never/unknown-typed one from this generic-erased config would not assign to
  // a concrete variant's mount. Dropped here because the variant branch builds
  // its own (xiangqi studies DO get the explorer, just not via this config).
  // The position hand-offs are Truth-typed too (they read the current node's
  // state); a study has no continue-elsewhere affordance, so they are dropped
  // rather than threaded through as `never`. `onLineChange` is Move-typed and
  // only the analysis surfaces mirror the line into the URL (a study chapter's
  // URL is the chapter, not the line).
  | 'moves'
  | 'root'
  | 'analysis'
  | 'decisions'
  | 'explorer'
  | 'analyseFromHere'
  | 'boardEditorHref'
  | 'practiceFromHere'
  | 'onLineChange'
> & {
  /** SerializedTree.rootFen — the chapter's hand-set start, if it has one. */
  rootFen?: string;
  storedDecisions?: Promise<DecisionOverlay | null> | null;
  /** The chapter's stored engine analysis, already cut to the mainline prefix
   *  it covers (review/study-analysis.ts). Awaited alongside the board chunk;
   *  null or absent leaves the page exactly as it is without one: no analysis
   *  tab, no request button. */
  storedAnalysis?: Promise<GameAnalysis | null> | null;
  /** A Go chapter's `dead` tag: the finished position's dead stones ("C3 D4"). */
  goDead?: string;
  /** Draw the seat strips, with their captures, on a chapter that names no
   *  players. Only variants that list captures get them. Xiangqi and Jungle have
   *  no capture ledger (the strips compare the board with the chapter's root), so a
   *  position set up with pieces missing keeps its plain board: the strips would
   *  say nothing had been taken. A dealt position counts its missing pieces.
   *  The flip variants also list what is still face-down, under the board. */
  captureStrips?: boolean;
};

const XIANGQI_PIECES = 32;
const JUNGLE_PIECES = 16;

function pieceCount(board: Readonly<Partial<Record<string, unknown>>>): number {
  return Object.values(board).filter(Boolean).length;
}

export async function mountStudyReview(
  variant: StudyVariantId,
  root: HTMLElement,
  config: StudyReviewConfig,
): Promise<TreeReviewHandle> {
  const { rootFen, storedAnalysis, storedDecisions, goDead, captureStrips, ...rest } = config;
  // Spread into the mounts that define `seatCaptures`. Only ever turns the strips
  // on: a chapter with names already carries `seatLabels` in `rest`.
  const strips = captureStrips ? { seatLabels: true, hiddenPoolPanel: true } : {};
  // Each case awaits this only after its own chunk import has started, so the
  // analysis fetch and the board chunk load side by side.
  const baseReady = Promise.resolve(storedAnalysis ?? null).then((analysis) => ({
    ...rest,
    moves: [],
    analysis: analysis ? storedStudyAnalysisSource(analysis) : null,
  }));
  // Stand-in game id for the dealt adapters, which key their deal recovery on
  // one. A study chapter has no game behind it: the deal comes from rootFen.
  const STUDY_GAME_ID = 'study';
  // `fen` is what the engine and the share surfaces read back, so it is always
  // the CANONICAL spelling the parser produced, never the raw stored string.

  switch (variant) {
    case 'xiangqi': {
      const [{ mountXiangqiReview }, { parseStandardXiangqiFen, standardXiangqiFen }] =
        await Promise.all([import('./xiangqi-review.js'), import('@mistboard/game')]);
      const parsed = rootFen ? parseStandardXiangqiFen(rootFen) : null;
      return mountXiangqiReview(root, {
        ...(await baseReady),
        // Imported chapters can contain played records that continue past an
        // arbiter-adjudicated draw. Preserve those moves when rebuilding the tree.
        record: true,
        // The opening explorer IS on here (default). It was off until 2026-08-26
        // to leave the hand-specced study layout untouched; the call was made
        // when a study author reported the site had no game database, while the
        // 10k-game explorer sat one flag away from their board. The panel is
        // lazy and closed until opened, so the layout only changes for a reader
        // who asks for it.
        root: parsed?.ok
          ? { truth: parsed.state, fen: standardXiangqiFen(parsed.state) }
          : undefined,
        ...(parsed?.ok && pieceCount(parsed.state.board) < XIANGQI_PIECES ? {} : strips),
      });
    }
    case 'jungle': {
      const [{ mountJungleReview }, { parseJungleFen, jungleStateToEngineFen }] = await Promise.all(
        [import('./jungle-review.js'), import('@mistboard/game')],
      );
      const parsed = rootFen ? parseJungleFen(rootFen) : null;
      return mountJungleReview(root, {
        ...(await baseReady),
        root: parsed?.ok
          ? { truth: parsed.state, fen: jungleStateToEngineFen(parsed.state) }
          : undefined,
        ...(parsed?.ok && pieceCount(parsed.state.board) < JUNGLE_PIECES ? {} : strips),
      });
    }
    case 'fortress-xiangqi': {
      const [
        { mountFortressXiangqiReview },
        { installFortressXiangqiBoardStyles },
        { parseFortressXiangqiFen, fortressXiangqiEngineFen },
      ] = await Promise.all([
        import('./fortress-xiangqi-review.js'),
        import('./../fortress-xiangqi-render.js'),
        import('@mistboard/game'),
      ]);
      // The board SVG's fills live in a page-level installed <style>, not the
      // imported CSS files — without the installer the board renders black.
      installFortressXiangqiBoardStyles();
      const parsed = rootFen ? parseFortressXiangqiFen(rootFen) : null;
      return mountFortressXiangqiReview(root, {
        ...(await baseReady),
        root: parsed?.ok
          ? { truth: parsed.state, fen: fortressXiangqiEngineFen(parsed.state) }
          : undefined,
      });
    }
    case 'dark-xiangqi': {
      const [{ mountDarkXiangqiReview }, { parseStandardXiangqiFen, standardXiangqiFen }] =
        await Promise.all([import('./dark-xiangqi-review.js'), import('@mistboard/game')]);
      // Fog relaxes the legality bar: a general may stand en prise, because the
      // side that left it there could not see the threat.
      const parsed = rootFen
        ? parseStandardXiangqiFen(rootFen, 'fen-import', { allowExposedGeneral: true })
        : null;
      return mountDarkXiangqiReview(root, {
        ...(await baseReady),
        root: parsed?.ok
          ? { truth: parsed.state, fen: standardXiangqiFen(parsed.state) }
          : undefined,
      });
    }
    // Duck Xiangqi's start is deterministic, but its root FEN is NOT optional
    // extra detail: a chapter composed from a mid-game position has the duck
    // somewhere, and the duck decides every piece's move set. The seventh field
    // of its FEN carries it (duck-xiangqi-fen.ts), so a chapter with no rootFen
    // opens at the standard start with the duck off the board, which is the
    // right answer rather than a fallback.
    case 'duck-xiangqi': {
      const [{ mountDuckXiangqiReview }, { duckXiangqiFen, parseDuckXiangqiFen }] =
        await Promise.all([import('./duck-xiangqi-review.js'), import('@mistboard/game')]);
      const parsed = rootFen ? parseDuckXiangqiFen(rootFen) : null;
      return mountDuckXiangqiReview(root, {
        ...(await baseReady),
        root: parsed?.ok ? { truth: parsed.state, fen: duckXiangqiFen(parsed.state) } : undefined,
      });
    }
    case 'atomic-xiangqi': {
      const [{ mountAtomicXiangqiReview }, { atomicXiangqiFen, atomicXiangqiStateFromFen }] =
        await Promise.all([import('./atomic-xiangqi-review.js'), import('@mistboard/game')]);
      // Standard board and spelling: a xiangqi FEN is an atomic position.
      const parsed = rootFen ? atomicXiangqiStateFromFen(rootFen, STUDY_GAME_ID) : null;
      return mountAtomicXiangqiReview(root, {
        ...(await baseReady),
        root: parsed ? { truth: parsed, fen: atomicXiangqiFen(parsed) } : undefined,
      });
    }
    case 'crazyhouse-xiangqi': {
      const [
        { mountCrazyhouseXiangqiReview },
        { crazyhouseXiangqiFen, parseCrazyhouseXiangqiFen },
      ] = await Promise.all([import('./crazyhouse-xiangqi-review.js'), import('@mistboard/game')]);
      // Fairy-Stockfish's spelling, both hands in the pocket brackets.
      const parsed = rootFen ? parseCrazyhouseXiangqiFen(rootFen, STUDY_GAME_ID) : null;
      return mountCrazyhouseXiangqiReview(root, {
        ...(await baseReady),
        root: parsed?.ok
          ? { truth: parsed.state, fen: crazyhouseXiangqiFen(parsed.state) }
          : undefined,
      });
    }
    case 'dark-chess': {
      const [{ mountDarkChessReview }, { parseDarkChessFen, darkChessFen }] = await Promise.all([
        import('./dark-chess-review.js'),
        import('@mistboard/game'),
      ]);
      const parsed = rootFen ? parseDarkChessFen(rootFen) : null;
      return mountDarkChessReview(root, {
        ...(await baseReady),
        root: parsed?.ok ? { truth: parsed.state, fen: darkChessFen(parsed.state) } : undefined,
      });
    }
    case 'chess': {
      const [{ mountChessReview }, { parseStandardChessFen, darkChessFen }] = await Promise.all([
        import('./chess-review.js'),
        import('@mistboard/game'),
      ]);
      const parsed = rootFen ? parseStandardChessFen(rootFen) : null;
      return mountChessReview(root, {
        ...(await baseReady),
        root: parsed?.ok ? { truth: parsed.state, fen: darkChessFen(parsed.state) } : undefined,
      });
    }
    // The dealt three. A chapter of these variants is only reconstructable from
    // its stored SerializedTree.rootFen: `deal` is null because there is no game
    // behind a study, so the six-field FEN's last field IS the deal. A chapter
    // with no rootFen would mount a fresh random deal and replay the author's
    // moves into a different game, so the mount is refused instead.
    case 'banqi': {
      const [
        { mountBanqiReview },
        { installBanqiBoardStyles },
        { parseBanqiFen, banqiStateToDealtFen },
      ] = await Promise.all([
        import('./banqi-review.js'),
        import('./../live-banqi-render.js'),
        import('@mistboard/game'),
      ]);
      // Same trap as fortress above: the board SVG's fills live in a page-level
      // installed <style>, so without this the board paints solid black.
      installBanqiBoardStyles();
      const parsed = rootFen ? parseBanqiFen(rootFen) : null;
      if (!parsed?.ok) throw new Error('banqi study chapter needs a dealt root position');
      const overlay = await storedDecisions;
      return mountBanqiReview(root, STUDY_GAME_ID, null, {
        ...(await baseReady),
        ...strips,
        // The flip decisions copied from the chapter's source game: the 🎲 luck
        // per flip and the flip grades, as on the game's own review.
        decisions: overlay
          ? { canRun: false, fetchCached: async () => overlay, run: async () => overlay }
          : null,
        seatInkBindsOnFlip: true,
        root: { truth: parsed.state, fen: banqiStateToDealtFen(parsed.state) },
      });
    }
    case 'jieqi': {
      const [
        { mountJieqiReview },
        { installJieqiBoardStyles },
        { parseJieqiFen, jieqiStateToDealtFen, JIEQI_ADJUDICATION_RULE },
      ] = await Promise.all([
        import('./jieqi-review.js'),
        import('./../live-jieqi-render.js'),
        import('@mistboard/game'),
      ]);
      installJieqiBoardStyles();
      const parsed = rootFen ? parseJieqiFen(rootFen) : null;
      if (!parsed?.ok) throw new Error('jieqi study chapter needs a dealt root position');
      const overlay = await storedDecisions;
      return mountJieqiReview(root, STUDY_GAME_ID, null, {
        ...(await baseReady),
        ...strips,
        // Analyse under the current engine rule without changing which moves
        // the chapter can load and persist under its original local rules.
        engineRule: JIEQI_ADJUDICATION_RULE,
        decisions: overlay
          ? { canRun: false, fetchCached: async () => overlay, run: async () => overlay }
          : null,
        revealLuckOnly: true,
        // Hover faces like the finished-game review: the chapter's root carries no
        // identity its own Reveal identities does not already show.
        showFaceDown: true,
        root: { truth: parsed.state, fen: jieqiStateToDealtFen(parsed.state) },
      });
    }
    case 'jungle-flip': {
      const [{ mountJungleFlipReview }, { parseJungleFlipFen, jungleFlipStateToDealtFen }] =
        await Promise.all([import('./jungle-flip-review.js'), import('@mistboard/game')]);
      const parsed = rootFen ? parseJungleFlipFen(rootFen) : null;
      if (!parsed?.ok) throw new Error('flip jungle study chapter needs a dealt root position');
      return mountJungleFlipReview(root, STUDY_GAME_ID, null, {
        ...(await baseReady),
        ...strips,
        seatInkBindsOnFlip: true,
        root: { truth: parsed.state, fen: jungleFlipStateToDealtFen(parsed.state) },
      });
    }
    case 'gomoku': {
      const [{ mountGomokuReview }, { gomokuFen, parseGomokuFen }] = await Promise.all([
        import('./gomoku-review.js'),
        import('@mistboard/game'),
      ]);
      const parsed = rootFen ? parseGomokuFen(rootFen, STUDY_GAME_ID) : null;
      return mountGomokuReview(root, {
        ...(await baseReady),
        root: parsed?.ok ? { truth: parsed.state, fen: gomokuFen(parsed.state) } : undefined,
      });
    }
    case 'go': {
      const [{ mountGoReview }, { parseGoDeadTag }, { goPosition, parseGoPosition }] =
        await Promise.all([
          import('./go-review.js'),
          import('./go-tree-adapter.js'),
          import('@mistboard/game'),
        ]);
      const parsed = rootFen ? parseGoPosition(rootFen) : null;
      const start = parsed?.ok ? parsed.state : undefined;
      return mountGoReview(root, {
        ...(await baseReady),
        root: start ? { truth: start, fen: goPosition(start) } : undefined,
        dead: parseGoDeadTag(goDead, start?.size ?? 9),
      });
    }
    case 'chinese-checkers': {
      // Kill switch (#1232): the server hides every Chinese checkers study while
      // its flag is off; the board refuses too, so a stale page cannot mount one.
      const { chineseCheckersEnabled } = await import('./../feature-flags.js');
      if (!chineseCheckersEnabled()) throw new Error('unsupported study variant: chinese-checkers');
      const [
        { mountChineseCheckersReview, chineseCheckersReviewPosition },
        { chineseCheckersRoomStateFromPosition, CHINESE_CHECKERS_DEFAULT_RULES },
      ] = await Promise.all([import('./chinese-checkers-review.js'), import('@mistboard/game')]);
      // The kernel's own position string is the root; its room state re-spells
      // it canonically for the engine.
      const parsed = rootFen ? chineseCheckersRoomStateFromPosition(STUDY_GAME_ID, rootFen) : null;
      return mountChineseCheckersReview(root, {
        ...(await baseReady),
        // A study is worked on by hand: both sides move on the board and the
        // engine panel runs, as on the analysis board.
        analysisBoard: true,
        // Today's rules; a chapter's deadline counts from its root.
        rules: CHINESE_CHECKERS_DEFAULT_RULES,
        root: parsed ? { truth: parsed, fen: chineseCheckersReviewPosition(parsed) } : undefined,
      });
    }
    case 'three-kingdoms-banqi': {
      const [
        { mountThreeKingdomsBanqiReview, mountThreeKingdomsBanqiPublicReplayReview },
        { installBanqiBoardStyles },
        {
          parseThreeKingdomsBanqiFen,
          threeKingdomsBanqiStateToDealtFen,
          THREE_KINGDOMS_BANQI_PUBLIC_REPLAY,
        },
      ] = await Promise.all([
        import('./three-kingdoms-banqi-review.js'),
        import('./../live-banqi-render.js'),
        import('@mistboard/game'),
      ]);
      // The face-down backs and hit targets are styled by banqi's installed sheet.
      installBanqiBoardStyles();
      if (config.initialTree?.replay !== undefined) {
        if (
          config.initialTree.replay !== THREE_KINGDOMS_BANQI_PUBLIC_REPLAY ||
          rootFen ||
          config.initialTree.rootFen
        ) {
          throw new Error('Invalid Three Kingdoms banqi public replay root.');
        }
        return mountThreeKingdomsBanqiPublicReplayReview(root, {
          ...(await baseReady),
          ...strips,
          seatInkBindsOnFlip: true,
        });
      }
      const parsed = rootFen
        ? parseThreeKingdomsBanqiFen(rootFen, { gameId: STUDY_GAME_ID })
        : null;
      if (!parsed?.ok) {
        throw new Error('three kingdoms banqi study chapter needs a dealt root position');
      }
      return mountThreeKingdomsBanqiReview(root, {
        ...(await baseReady),
        ...strips,
        seatInkBindsOnFlip: true,
        root: { truth: parsed.state, fen: threeKingdomsBanqiStateToDealtFen(parsed.state) },
      });
    }
    case 'ffq-banqi': {
      const [{ mountFFQBanqiReview }, { installBanqiBoardStyles }, { validateFFQBanqiReplayTree }] =
        await Promise.all([
          import('./ffq-banqi-review.js'),
          import('./../live-banqi-render.js'),
          import('@mistboard/game'),
        ]);
      if (rootFen !== undefined) throw new Error('Fanfanqi study needs a public replay root.');
      validateFFQBanqiReplayTree(config.initialTree);
      installBanqiBoardStyles();
      const overlay = await storedDecisions;
      return mountFFQBanqiReview(root, [], {
        ...(await baseReady),
        ...strips,
        decisions: overlay
          ? { canRun: false, fetchCached: async () => overlay, run: async () => overlay }
          : null,
      });
    }
    default: {
      // Fail-closed: a new catalog member must get its own case, never another
      // variant's board.
      const exhaustive: never = variant;
      throw new Error(`unsupported study variant: ${String(exhaustive)}`);
    }
  }
}
