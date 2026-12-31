// /embed/study/:studyId/:chapterId — one study chapter, rendered alone, meant to
// be framed by someone else's page.
//
// This reads the chapter at request time rather than shipping baked moves, which
// is the whole difference between an embed and the article's replays: an article
// should not depend on a study still existing, and an embed's entire promise is
// that it shows what the study says now.
//
// The page deliberately renders nothing but the board and a source link. No nav,
// no footer, no analytics identity: it runs on a third party's page and should
// take as little of their surface, and know as little about their readers, as it
// can.

import type { BanqiGameState, BanqiMove, EmbedPov } from '@mistboard/game';
import {
  createGomokuRoomState,
  createGoState,
  createInitialJungleState,
  goResultString,
  jungleStateToEngineFen,
  parseGomokuFen,
  parseGoPosition,
  scoreGo,
} from '@mistboard/game';
import '../app-base.css';
import '../articles.css';
import { mountAtomicXiangqiReplayBoard } from '../atomic-xiangqi-replay.js';
import {
  mountBanqiReplayBoard,
  replayBanqiLine,
  replayBanqiLineFrom,
} from '../banqi-replay-board.js';
import { banqiResultLabel } from '../banqi-result-label.js';
import {
  chessChapterToReplaySpec,
  mountChessReplayBoard,
  replayChess,
} from '../chess-study-replay.js';
import {
  chineseCheckersStudyRoot,
  mountChineseCheckersReplayBoard,
  replayChineseCheckersLine,
} from '../chinese-checkers-replay-board.js';
import {
  mountCrazyhouseXiangqiReplayBoard,
  replayCrazyhouseXiangqiLine,
} from '../crazyhouse-xiangqi-replay-board.js';
import {
  mountDarkXiangqiStudyReplay,
  replayDarkXiangqiStudy,
} from '../dark-xiangqi-study-replay.js';
import { mountDuckXiangqiReplayBoard } from '../duck-xiangqi-replay.js';
import { ffqBanqiStudyLine, mountFFQBanqiStudyReplay } from '../ffq-banqi-study-replay.js';
import { isFlipSeatVariant, seatInkForVariant } from '../flip-seat-ink.js';
import {
  mountFortressXiangqiReplayBoard,
  replayFortressXiangqiLine,
} from '../fortress-xiangqi-replay-board.js';
import { goStoredEngineLines, mountGoReplayBoard, replayGoLine } from '../go-replay-board.js';
import { mountGomokuReplayBoard, replayGomokuLine } from '../gomoku-replay-board.js';
import { t } from '../i18n/catalog.js';
import { mountJieqiReplayBoard, replayJieqiLine } from '../jieqi-replay-board.js';
import { mountJungleFlipReplayBoard, replayJungleFlipLine } from '../jungle-flip-replay-board.js';
import { jungleFlipResultLabel } from '../jungle-flip-result-label.js';
import { mountJungleReplayBoard } from '../jungle-replay-board.js';
import type { BanqiBoardArrow } from '../live-banqi-render.js';
import { pageArticleLang, replayStepperCopy } from '../replay-stepper-copy.js';
import type { DecisionOverlay } from '../review/analysis-marks.js';
import { createBanqiTablebasePanel } from '../review/banqi-tablebase-panel.js';
import type { GameAnalysis } from '../review/game-analysis.js';
import { reviewResultLabel } from '../review/game-review-meta.js';
import { parseGoDeadTag } from '../review/go-tree-adapter.js';
import { hoverArrowStyle } from '../review/hover-arrow.js';
import { fetchStudyChapterAnalysis } from '../review/study-analysis.js';
import { fetchStudyChapterDecisions } from '../review/study-decisions.js';
import {
  type ChapterSideline,
  chapterAnnotations,
  playedBrushJudgment,
} from '../study-chapter-annotations.js';
import { displayEventName } from '../study-chapter-games.js';
import { type StudyChapterPayload, studyChapterToReplaySpec } from '../study-chapter-spec.js';
import { localizedChapter, localizedStudyName } from '../study-i18n.js';
import {
  mountThreeKingdomsBanqiStudyReplay,
  threeKingdomsBanqiStudyLine,
} from '../three-kingdoms-banqi-study-replay.js';
import { seatInkFamily } from '../variant-seat-label.js';
import { boardAspectForSpec } from '../watch-board-aspect.js';
import {
  mountXiangqiReplayBoard,
  resultFromFinalPosition,
  xiangqiResultLabel,
} from '../xiangqi-replay.js';
import {
  type EmbedCardOptions,
  embedColumnAspect,
  embedPovPicker,
  embedRailWidthPx,
  mountEmbedCard,
  type SolutionHiddenLabels,
} from './embed-card.js';
import type { EmbedStudyRoute } from './embed-route.js';
import { createEmbedScoreChart, embedScoreSeries } from './embed-score-chart.js';
import { embedScoreSeatColors, studyScoreSeatColors } from './embed-score-seat-colors.js';
import './embed.css';

type StudyPayload = {
  study?: { id?: string; name?: string; i18n?: unknown; visibility?: string };
  chapters?: StudyChapterPayload[];
};

function note(root: HTMLElement, message: string): void {
  const box = document.createElement('div');
  box.className = 'embed-note';
  box.textContent = message;
  root.replaceChildren(box);
}

export async function mountEmbedStudy(
  root: HTMLElement,
  route: EmbedStudyRoute,
  options: ChapterEmbedOptions = {},
): Promise<void> {
  document.body.classList.add('embed-body');
  // A hook on the ROOT, not just the body. :root in app-base.css paints the page
  // colour and a gradient, and it outranks a bare `html` selector, so the frame
  // kept its cream ground however body was styled.
  document.documentElement.dataset.embed = 'study';
  root.className = 'embed-root';
  note(root, 'Loading…');

  let payload: StudyPayload;
  try {
    const response = await fetch(`/api/studies/${encodeURIComponent(route.studyId)}`, {
      headers: { accept: 'application/json' },
    });
    if (!response.ok) {
      // A private or deleted study must read as unavailable, never as broken.
      note(root, 'This study is not available.');
      return;
    }
    payload = (await response.json()) as StudyPayload;
  } catch {
    note(root, 'This study could not be loaded.');
    return;
  }

  const stored = (payload.chapters ?? []).find((c) => c.id === route.chapterId);
  if (!stored) {
    note(root, 'This chapter is not available.');
    return;
  }
  // Names, tags and comments in the reader's language, as on the study page.
  const chapter = localizedChapter(stored);
  // A problem's chapter name and comments tend to say the answer ("Two checks
  // from one move"), so a hidden-solution frame is titled by the study and the
  // chapter's number until the reveal; the number keeps several frames on one
  // page apart. The tab title is only seen on a direct visit; it stays neutral.
  const neutralTitle = localizedStudyName(payload.study?.name ?? 'Study', payload.study?.i18n);
  const chapterNumber = (payload.chapters ?? []).indexOf(stored) + 1;
  const hidden = options.hideSolution === true;
  const decisions =
    !hidden && chapter.hasDecisions
      ? await fetchStudyChapterDecisions(
          chapter.variant ?? 'xiangqi',
          route.studyId,
          chapter.id,
          chapter.root,
        )
      : null;
  // A Go chapter's stored analysis, for what the study page draws from it: the
  // better point ringed before a judged move and the engine's line as a branch
  // (Go has no browser engine, so nothing else would show them). A hidden
  // solution keeps it off: the ring is a hint.
  const analysis =
    !hidden && chapter.hasAnalysis && chapter.variant === 'go'
      ? await fetchStudyChapterAnalysis(route.studyId, chapter.id, chapter.root)
      : null;
  options = { ...options, decisions, analysis };
  await mountChapterEmbed(
    root,
    {
      href: `/study/${encodeURIComponent(route.studyId)}/${encodeURIComponent(route.chapterId)}`,
      text: `${chapter.name ?? 'Study'} · mistboard.com`,
    },
    chapter,
    hidden
      ? {
          ...options,
          solutionHiddenLabels: {
            header: t('replay.solutionHiddenHeader', { study: neutralTitle, n: chapterNumber }),
            credit: `${neutralTitle} · mistboard.com`,
          },
        }
      : options,
  );
  if (hidden) document.title = `${neutralTitle} · Mistboard`;
}

export type EmbedCredit = { href: string; text: string };

/** Where a chapter opens: the ply, and for fog chess which seat's view. */
export type ChapterEmbedOptions = {
  decisions?: DecisionOverlay | null;
  /** The chapter's stored engine analysis, cut to the mainline it covers.
   *  Read by the Go board only. */
  analysis?: GameAnalysis | null;
  startPly?: number | null;
  pov?: EmbedPov | null;
  /** Cover the sheet and result until the reader asks (`?solution=hidden`). */
  hideSolution?: boolean;
  /** With hideSolution: the header and credit line shown until the reveal, in
   *  place of the chapter name, which often names the idea. */
  solutionHiddenLabels?: SolutionHiddenLabels;
  /** The line embed's `arrows=1`: the move played from the opening frame
   *  (`startPly`), drawn as an arrow on that frame only. Drawn by the jieqi
   *  board; the other boards ignore it. */
  openingMoveArrow?: boolean;
  /** The line embed's `arrow=<move>`: the move drawn on the opening frame in
   *  place of the one played from it. */
  openingArrowMove?: string;
  /** `?tablebase=1`: a banqi chapter shows its endgame table under the board. */
  tablebase?: boolean;
};

function solutionCardOptions(options: ChapterEmbedOptions): {
  hideSolution: boolean;
  solutionHiddenLabels?: SolutionHiddenLabels;
} {
  if (options.hideSolution !== true) return { hideSolution: false };
  return {
    hideSolution: true,
    ...(options.solutionHiddenLabels ? { solutionHiddenLabels: options.solutionHiddenLabels } : {}),
  };
}

/** The variants this card can draw. A chapter of any other variant is refused
 *  by name: the old fallthrough drew it on the xiangqi board, which is how a
 *  jungle chapter once rendered as a xiangqi position with jungle squares
 *  ringed on it. */
const XIANGQI_SIDES = ['red', 'black'] as const;

/** The side a board is oriented for once the card's "Flip the board" is
 *  applied: the other of the two when flipped, else `side` as it was. */
/** Whether a xiangqi FEN's side to move is Black ('b'). */
function blackMovesFirst(fen: string | undefined): boolean {
  return fen?.trim().split(/\s+/)[1] === 'b';
}

function turnedSide<S extends string>(sides: readonly [S, S], side: S, flipped: boolean): S {
  if (!flipped) return side;
  return side === sides[0] ? sides[1] : sides[0];
}

export const CHAPTER_EMBED_VARIANTS: ReadonlySet<string> = new Set([
  'xiangqi',
  'dark-xiangqi',
  'duck-xiangqi',
  'atomic-xiangqi',
  'fortress-xiangqi',
  'crazyhouse-xiangqi',
  'jieqi',
  'banqi',
  'jungle',
  'jungle-flip',
  'chess',
  'dark-chess',
  'gomoku',
  'go',
  'three-kingdoms-banqi',
  'ffq-banqi',
  // Unlaunched (#1232): drawn only while its build flag is on, as the study
  // page mounts it; with the flag off the card refuses it by name.
  'chinese-checkers',
]);

/**
 * One chapter payload on the embed card, whoever built it: the study page
 * after fetching a study, or the line page from a query string. Dispatches on
 * the chapter's own variant to the board that can draw it.
 */
export async function mountChapterEmbed(
  root: HTMLElement,
  credit: EmbedCredit,
  chapter: StudyChapterPayload,
  options: ChapterEmbedOptions,
): Promise<void> {
  const variant = chapter.variant ?? 'xiangqi';
  if (!CHAPTER_EMBED_VARIANTS.has(variant)) {
    note(root, `A ${variant} game cannot be framed yet.`);
    return;
  }
  if (variant === 'chess' || variant === 'dark-chess') {
    await mountChessEmbed(root, credit, chapter, options);
    return;
  }
  if (variant === 'dark-xiangqi') {
    await mountDarkXiangqiEmbed(root, credit, chapter, options);
    return;
  }
  if (variant === 'ffq-banqi') {
    await mountFFQBanqiEmbed(root, credit, chapter, options);
    return;
  }
  if (variant === 'three-kingdoms-banqi') {
    await mountThreeKingdomsBanqiEmbed(root, credit, chapter, options);
    return;
  }
  if (variant === 'banqi') {
    await mountBanqiEmbed(root, credit, chapter, options);
    return;
  }
  if (variant === 'jungle') {
    await mountJungleEmbed(root, credit, chapter, options);
    return;
  }
  if (variant === 'jungle-flip') {
    await mountJungleFlipEmbed(root, credit, chapter, options);
    return;
  }
  if (variant === 'fortress-xiangqi') {
    await mountFortressXiangqiEmbed(root, credit, chapter, options);
    return;
  }
  if (variant === 'crazyhouse-xiangqi') {
    await mountCrazyhouseXiangqiEmbed(root, credit, chapter, options);
    return;
  }
  if (variant === 'jieqi') {
    await mountJieqiEmbed(root, credit, chapter, options);
    return;
  }
  if (variant === 'gomoku') {
    await mountGomokuEmbed(root, credit, chapter, options);
    return;
  }
  if (variant === 'go') {
    await mountGoEmbed(root, credit, chapter, options);
    return;
  }
  if (variant === 'chinese-checkers') {
    await mountChineseCheckersEmbed(root, credit, chapter, options);
    return;
  }
  // Only these three share the xiangqi spec; a newly listed variant must
  // receive its own explicit dispatch rather than falling through to it.
  if (variant !== 'xiangqi' && variant !== 'duck-xiangqi' && variant !== 'atomic-xiangqi') {
    note(root, `A ${variant} game cannot be framed yet.`);
    return;
  }
  const spec = studyChapterToReplaySpec(chapter);
  if (!spec) {
    note(root, 'This chapter has no moves to show.');
    return;
  }

  // The same card a game sits in (embed-card.ts), with the study's board
  // underneath: mainline only, no sidelines or flip menu, which are the study
  // page's; the credit link is the way there. A chapter has no clocks, so the
  // seat rows' clock slots stay empty.
  const isDuck = chapter.variant === 'duck-xiangqi';
  const isAtomic = chapter.variant === 'atomic-xiangqi';
  const duckAnnotations = isDuck ? chapterAnnotations(chapter) : {};
  const copy = replayStepperCopy(pageArticleLang(), 'xiangqi');
  const xiangqiShapes = isDuck || isAtomic ? {} : { ...chapterAnnotations(chapter).shapes };
  if (options.hideSolution) delete xiangqiShapes[0];
  await mountStudyEmbedCard(root, chapter, options, {
    // A Chinese import stores its Event in Chinese; the header reads it in
    // the page's language, as the study page does (study-chapter-games.ts).
    header: spec.title
      ? `${spec.title} · ${displayEventName(spec.event)}`
      : displayEventName(spec.event),
    // The card's seats are in move order, as the board's bottomSeat counts
    // them, so a chapter set with Black to move lists Black first.
    seats: blackMovesFirst(chapter.root?.rootFen)
      ? { first: { name: spec.black, ink: 'black' }, second: { name: spec.red, ink: 'red' } }
      : { first: { name: spec.red, ink: 'red' }, second: { name: spec.black, ink: 'black' } },
    // A game record says who won in its tags; a composition says it on the
    // board, so an untagged chapter reads the result off its last position.
    result: xiangqiResultLabel(
      spec.resultText.trim() && spec.resultText.trim() !== '*'
        ? spec.resultText
        : resultFromFinalPosition(spec),
      copy,
    ),
    credit: {
      href: credit.href,
      text: credit.text,
    },
    // Duck games need the duck renderer: the xiangqi board has no way to draw
    // the duck, which lives in the seventh FEN field, so a duck chapter used
    // to render as a xiangqi position with a piece missing. Atomic games need
    // the atomic kernel, or every explosion's victims stay on the board.
    // The explicit guard above admits only these xiangqi renderers.
    aspect: boardAspectForSpec(isDuck ? 'duck-xiangqi' : 'xiangqi'),
    railWidthPx: embedRailWidthPx(isDuck ? 'duck-xiangqi' : 'xiangqi'),
    specId: isDuck ? 'duck-xiangqi' : 'xiangqi',
    // Clamped by the card against the real ply count, so an out-of-range
    // deep link opens at the end rather than on nothing.
    startPly: options.startPly ?? 0,
    ...solutionCardOptions(options),
    mountBoard: async (host, hooks) =>
      isDuck
        ? mountDuckXiangqiReplayBoard(
            host,
            {
              ...duckAnnotations,
              // A duck chapter's mainline is stored as duck turn tokens
              // (`from+to@duckTo`, the tree adapter's own spelling), in the
              // same field a xiangqi chapter uses for ICCS.
              moves: spec.iccs,
              red: spec.red,
              black: spec.black,
              event: spec.event,
              resultText: spec.resultText,
              perspective: turnedSide(XIANGQI_SIDES, 'red', hooks.flipped),
            },
            hooks,
          )
        : isAtomic
          ? mountAtomicXiangqiReplayBoard(
              host,
              {
                moves: spec.iccs,
                red: spec.red,
                black: spec.black,
                event: spec.event,
                resultText: spec.resultText,
                perspective: turnedSide(XIANGQI_SIDES, 'red', hooks.flipped),
              },
              hooks,
            )
          : mountXiangqiReplayBoard(
              host,
              {
                ...spec,
                // The chapter's drawn arrows: the engine's move on the position
                // before each judged move. A hidden solution keeps its root bare.
                shapes: xiangqiShapes,
                perspective: turnedSide(XIANGQI_SIDES, spec.perspective ?? 'red', hooks.flipped),
              },
              hooks,
            ),
  });
  document.title = `${chapter.name ?? 'Study'} · Mistboard`;
}

async function mountFFQBanqiEmbed(
  root: HTMLElement,
  credit: EmbedCredit,
  chapter: StudyChapterPayload,
  options: ChapterEmbedOptions,
): Promise<void> {
  let line: ReturnType<typeof ffqBanqiStudyLine>;
  try {
    line = ffqBanqiStudyLine(chapter);
  } catch {
    note(root, 'This chapter has no valid position to show.');
    return;
  }
  const final = line.views.at(-1)!;
  const tags = chapter.tags ?? {};
  const token = tagResultToken(tags.result) ?? statusResultToken(final.status);
  await mountStudyEmbedCard(root, chapter, options, {
    header: tags.event ?? chapter.name ?? 'Study',
    seats: {
      first: { name: tags.red ?? 'Red', ink: 'red' },
      second: { name: tags.black ?? 'Black', ink: 'black' },
    },
    result: token ? banqiResultLabel(token, 'red') : '',
    credit,
    // Two HP bands scale with the board width, 36px each at 568px.
    aspect: 568 / (312 + 72),
    railWidthPx: embedRailWidthPx('ffq-banqi'),
    specId: 'ffq-banqi',
    startPly: options.startPly ?? 0,
    ...solutionCardOptions(options),
    mountBoard: async (host, hooks) =>
      mountFFQBanqiStudyReplay(
        host,
        line,
        options.hideSolution ? null : options.decisions,
        hooks,
        turnedSide(XIANGQI_SIDES, chapter.orientation === 'black' ? 'black' : 'red', hooks.flipped),
      ),
  });
  document.title = `${chapter.name ?? 'Study'} · Mistboard`;
}

async function mountThreeKingdomsBanqiEmbed(
  root: HTMLElement,
  credit: EmbedCredit,
  chapter: StudyChapterPayload,
  options: ChapterEmbedOptions,
): Promise<void> {
  let line: ReturnType<typeof threeKingdomsBanqiStudyLine>;
  try {
    line = threeKingdomsBanqiStudyLine(chapter);
  } catch {
    note(root, 'This chapter has no valid position to show.');
    return;
  }
  const final = line.views.at(-1)!;
  const tags = chapter.tags ?? {};
  const token = tagResultToken(tags.result) ?? statusResultToken(final.status);
  await mountStudyEmbedCard(root, chapter, options, {
    header: tags.event ?? chapter.name ?? 'Study',
    seats: {
      first: {
        name: tags.red ?? 'First seat',
        ink: seatInkForVariant('three-kingdoms-banqi', 'red', final.firstColor),
      },
      second: {
        name: tags.black ?? 'Second seat',
        ink: seatInkForVariant('three-kingdoms-banqi', 'black', final.firstColor),
      },
    },
    result: token ? banqiResultLabel(token, final.firstColor) : '',
    credit,
    aspect: boardAspectForSpec('three-kingdoms-banqi'),
    railWidthPx: embedRailWidthPx('three-kingdoms-banqi'),
    specId: 'three-kingdoms-banqi',
    startPly: options.startPly ?? 0,
    ...solutionCardOptions(options),
    mountBoard: async (host, hooks) =>
      mountThreeKingdomsBanqiStudyReplay(
        host,
        line,
        options.hideSolution ? null : options.decisions,
        hooks,
        turnedSide(XIANGQI_SIDES, chapter.orientation === 'black' ? 'black' : 'red', hooks.flipped),
      ),
  });
  document.title = `${chapter.name ?? 'Study'} · Mistboard`;
}

/** All study boards share the card's under-board slot and their own move labels. */
async function mountStudyEmbedCard(
  root: HTMLElement,
  chapter: StudyChapterPayload,
  options: ChapterEmbedOptions,
  cardOptions: EmbedCardOptions,
) {
  let chart: ReturnType<typeof createEmbedScoreChart> | null = null;
  let currentPly = 0;
  const card = await mountEmbedCard(root, {
    ...cardOptions,
    mobileNotes: { rootNote: chapter.root?.root?.annotations?.comments?.[0]?.text },
    mountBoard: (host, hooks) =>
      cardOptions.mountBoard(host, {
        onPlyChange: (ply, maxPly) => {
          currentPly = ply;
          chart?.setPly(ply);
          hooks.onPlyChange(ply, maxPly);
        },
        flipped: hooks.flipped,
      }),
  });
  const series = options.hideSolution
    ? null
    : embedScoreSeries(chapter.scoreSeries, (card.handle.plyCount?.() ?? 0) + 1);
  if (series) {
    // A flip variant's series is keyed by seat; the card's first seat carries the
    // ink its replay bound (Three Kingdoms included), so use that binding.
    const variant = chapter.variant ?? 'xiangqi';
    const firstInk = cardOptions.seats.first.ink;
    const seatColors =
      isFlipSeatVariant(variant) && (firstInk === 'red' || firstInk === 'black')
        ? embedScoreSeatColors(variant, firstInk)
        : studyScoreSeatColors(variant, chapter.root);
    chart = createEmbedScoreChart(series, {
      variant,
      seatColors,
      onJump: (ply) => card.jumpToPly(ply),
      moveLabel: (ply) =>
        card.handle.moveEntries?.().find((entry) => entry.ply === ply)?.label ?? '',
    });
    chart.setPly(currentPly);
    card.setUnderBoard(chart.el);
  }
  return card;
}

async function mountDarkXiangqiEmbed(
  root: HTMLElement,
  credit: EmbedCredit,
  chapter: StudyChapterPayload,
  options: ChapterEmbedOptions,
): Promise<void> {
  const annotations = chapterAnnotations(chapter);
  if (!annotations.moves.length) {
    note(root, 'This chapter has no moves to show.');
    return;
  }
  const line = replayDarkXiangqiStudy(annotations.moves);
  const tags = chapter.tags ?? {};
  const token = tagResultToken(tags.result) ?? statusResultToken(line.states.at(-1)!.status);
  let board: ReturnType<typeof mountDarkXiangqiStudyReplay> | null = null;
  // The picker's last choice, so a flip's remount keeps the view it showed.
  let pov = options.pov ?? 'truth';
  const picker = embedPovPicker(
    pov,
    { first: t('setup.red'), second: t('setup.black') },
    (next) => {
      pov = next;
      board?.setPov(next);
    },
  );
  await mountStudyEmbedCard(root, chapter, options, {
    header: tags.event ? displayEventName(tags.event) : (chapter.name ?? 'Study'),
    headerControls: picker,
    seats: {
      first: { name: tags.red ?? t('setup.red'), ink: 'red' },
      second: { name: tags.black ?? t('setup.black'), ink: 'black' },
    },
    result: token ? reviewResultLabel(token, 'dark-xiangqi') : '',
    credit,
    aspect: boardAspectForSpec('dark-xiangqi'),
    railWidthPx: embedRailWidthPx('dark-xiangqi'),
    specId: 'dark-xiangqi',
    startPly: options.startPly ?? 0,
    ...solutionCardOptions(options),
    mountBoard: async (host, hooks) => {
      board = mountDarkXiangqiStudyReplay(
        host,
        line,
        annotations,
        chapter.orientation === 'black' ? 'black' : 'red',
        hooks,
      );
      board.setPov(pov);
      return board;
    },
  });
  document.title = `${chapter.name ?? 'Study'} · Mistboard`;
}

async function mountGomokuEmbed(
  root: HTMLElement,
  credit: EmbedCredit,
  chapter: StudyChapterPayload,
  options: ChapterEmbedOptions,
): Promise<void> {
  const rootFen = chapter.root?.rootFen;
  const parsed =
    rootFen === undefined
      ? { ok: true as const, state: createGomokuRoomState('study-embed') }
      : parseGomokuFen(rootFen, 'study-embed');
  if (!parsed.ok) {
    note(root, 'This chapter’s Gomoku position is invalid.');
    return;
  }
  const { moves, glyphs, notes, lines, assessments, shapes } = chapterAnnotations(chapter);
  // A shape drawn on the start position is a hint, often the answer's ring.
  if (options.hideSolution) delete shapes[0];
  const line = replayGomokuLine(parsed.state, moves);
  const tags = chapter.tags ?? {};
  const status = line.states.at(-1)!.status;
  const winner = status.type === 'finished' ? status.winner : null;
  const result =
    tags.result === '1-0'
      ? 'black-wins'
      : tags.result === '0-1'
        ? 'white-wins'
        : tags.result === '1/2-1/2'
          ? 'draw'
          : winner
            ? (`${winner}-wins` as const)
            : status.type === 'finished'
              ? 'draw'
              : null;
  await mountStudyEmbedCard(root, chapter, options, {
    header: tags.event ? displayEventName(tags.event) : (chapter.name ?? 'Study'),
    seats: {
      first: { name: tags.black ?? t('setup.black'), ink: 'black' },
      second: { name: tags.white ?? t('setup.white'), ink: 'white' },
    },
    inkFamily: seatInkFamily('gomoku'),
    result: result ? reviewResultLabel(result, 'gomoku') : '',
    credit,
    aspect: boardAspectForSpec('gomoku'),
    railWidthPx: embedRailWidthPx('gomoku'),
    specId: 'gomoku',
    startPly: options.startPly ?? 0,
    ...solutionCardOptions(options),
    mountBoard: async (host, hooks) =>
      mountGomokuReplayBoard(host, line, hooks, { glyphs, notes, lines, assessments, shapes }),
  });
  document.title = `${chapter.name ?? 'Study'} · Mistboard`;
}

/** A Go chapter: the game from its root (an empty 9x9 board when the chapter
 *  has none), and on its final position, the area score with the chapter's
 *  recorded dead stones. The result reads "Black wins (B+3.5)": the colour
 *  line every card uses, then the score in the notation Go players read. */
async function mountGoEmbed(
  root: HTMLElement,
  credit: EmbedCredit,
  chapter: StudyChapterPayload,
  options: ChapterEmbedOptions,
): Promise<void> {
  const rootFen = chapter.root?.rootFen;
  const parsed =
    rootFen === undefined
      ? { ok: true as const, state: createGoState({ size: 9 }) }
      : parseGoPosition(rootFen);
  if (!parsed.ok) {
    note(root, 'This chapter’s Go position is invalid.');
    return;
  }
  const { moves, glyphs, notes, lines, assessments, shapes } = chapterAnnotations(chapter);
  if (options.hideSolution) delete shapes[0];
  const line = replayGoLine(parsed.state, moves);
  // The stored analysis's lines and rings, as the study page shows them; a
  // sideline the chapter's author wrote keeps its move.
  const engine = options.analysis ? goStoredEngineLines(options.analysis, line, glyphs) : null;
  // One better point per position: where the author's sideline gave it, not the
  // analysis's as well.
  for (const [at, drawn] of Object.entries(shapes)) {
    if (!drawn.some((shape) => playedBrushJudgment(shape.brush))) continue;
    delete engine?.bestPoints[Number(at)];
    delete engine?.playedPoints[Number(at)];
  }
  const tags = chapter.tags ?? {};
  const dead = parseGoDeadTag(tags.dead, parsed.state.size);
  const final = line.states.at(-1)!;
  const scored = final.phase === 'play' ? null : scoreGo(final, dead);
  const score = scored?.ok ? scored.score : null;
  const outcome =
    tags.result === '1-0'
      ? 'black-wins'
      : tags.result === '0-1'
        ? 'white-wins'
        : tags.result === '1/2-1/2'
          ? 'draw'
          : score
            ? score.winner === null
              ? 'draw'
              : (`${score.winner}-wins` as const)
            : null;
  const result = outcome
    ? `${reviewResultLabel(outcome, 'go')}${score ? ` (${goResultString(score)})` : ''}`
    : '';
  await mountStudyEmbedCard(root, chapter, options, {
    header: tags.event ? displayEventName(tags.event) : (chapter.name ?? 'Study'),
    seats: {
      first: { name: tags.black ?? t('setup.black'), ink: 'black' },
      second: { name: tags.white ?? t('setup.white'), ink: 'white' },
    },
    inkFamily: seatInkFamily('go'),
    result,
    credit,
    aspect: boardAspectForSpec('go'),
    railWidthPx: embedRailWidthPx('go'),
    specId: 'go',
    startPly: options.startPly ?? 0,
    ...solutionCardOptions(options),
    mountBoard: async (host, hooks) =>
      mountGoReplayBoard(
        host,
        line,
        hooks,
        {
          glyphs,
          notes,
          assessments,
          shapes,
          lines: { ...engine?.lines, ...lines },
          ...(engine ? { bestPoints: engine.bestPoints, playedPoints: engine.playedPoints } : {}),
        },
        dead,
      ),
  });
  document.title = `${chapter.name ?? 'Study'} · Mistboard`;
}

async function mountChineseCheckersEmbed(
  root: HTMLElement,
  credit: EmbedCredit,
  chapter: StudyChapterPayload,
  options: ChapterEmbedOptions,
): Promise<void> {
  // Kill switch (#1232): the server hides every Chinese Checkers study while
  // its flag is off, and the card refuses one too, so a stale frame cannot
  // draw it.
  const { chineseCheckersEnabled } = await import('../feature-flags.js');
  if (!chineseCheckersEnabled()) {
    note(root, 'A chinese-checkers game cannot be framed yet.');
    return;
  }
  const start = chineseCheckersStudyRoot(chapter.root?.rootFen);
  if (!start) {
    note(root, 'This chapter’s Chinese Checkers position is invalid.');
    return;
  }
  // Perfect information, so the chapter's whole argument rides along, as on
  // the study page: glyphs and verdicts on the sheet, comments, each move's
  // first sideline (steppable) and the drawn arrows.
  const { moves, glyphs, notes, lines, assessments, shapes } = chapterAnnotations(chapter);
  if (options.hideSolution) delete shapes[0];
  const line = replayChineseCheckersLine(start, moves);
  const tags = chapter.tags ?? {};
  const status = line.states.at(-1)!.status;
  const result =
    tags.result === '1-0'
      ? 'red-wins'
      : tags.result === '0-1'
        ? 'blue-wins'
        : tags.result === '1/2-1/2'
          ? 'draw'
          : status.type === 'finished'
            ? (`${status.winner}-wins` as const)
            : null;
  await mountStudyEmbedCard(root, chapter, options, {
    header: tags.event ? displayEventName(tags.event) : (chapter.name ?? 'Study'),
    // The study tree keeps the second seat's tag as `black`; on this board it
    // plays Blue.
    seats: {
      first: { name: tags.red ?? t('setup.red'), ink: 'red' },
      second: { name: tags.black ?? t('setup.blue'), ink: 'blue' },
    },
    inkFamily: seatInkFamily('chinese-checkers'),
    result: result ? reviewResultLabel(result, 'chinese-checkers') : '',
    credit,
    aspect: boardAspectForSpec('chinese-checkers'),
    railWidthPx: embedRailWidthPx('chinese-checkers'),
    specId: 'chinese-checkers',
    startPly: options.startPly ?? 0,
    ...solutionCardOptions(options),
    mountBoard: async (host, hooks) =>
      mountChineseCheckersReplayBoard(
        host,
        line,
        { ...hooks, orientation: chapter.orientation === 'black' ? 'blue' : 'red' },
        { glyphs, notes, lines, assessments, shapes },
      ),
  });
  document.title = `${chapter.name ?? 'Study'} · Mistboard`;
}

// A banqi chapter is its own branch for the same reason as chess below: the
// xiangqi spec conversion re-spells UCI as ICCS, and a banqi token (`b2b2`, a
// flip; `a1b1`, a step) is not xiangqi UCI. The chapter's dealt root (rootFen)
// is what makes its moves replayable; without it there is nothing to show.
async function mountBanqiEmbed(
  root: HTMLElement,
  credit: EmbedCredit,
  chapter: StudyChapterPayload,
  options: ChapterEmbedOptions,
): Promise<void> {
  const rootFen = chapter.root?.rootFen;
  if (!rootFen) {
    note(root, 'This chapter has no dealt position to show.');
    return;
  }
  // The mainline with the study's marks, comments and drawn shapes, as the
  // jieqi embed reads it.
  const { moves, glyphs, notes, lines, assessments, shapes } = chapterAnnotations(chapter);
  // A shape drawn on the start position is a hint, often the answer's ring.
  if (options.hideSolution) delete shapes[0];
  const tags = chapter.tags ?? {};
  const event = tags.event ? displayEventName(tags.event) : (chapter.name ?? 'Study');
  // The tags' result is seat-keyed (1-0 is the first mover); an untagged
  // chapter (the tablebase study carries none) reads it off its last
  // position. The replayed line knows which ink the first flip bound, so the
  // label names the colour, falling back to the seat before any flip.
  const line = replayBanqiLine({ rootFen, moves });
  const final = line.states.at(-1);
  const token = tagResultToken(tags.result) ?? (final ? statusResultToken(final.status) : null);
  const result = token ? banqiResultLabel(token, final?.firstColor ?? null) : '';
  const firstInk = final?.firstColor ?? null;
  const secondInk = firstInk === null ? null : firstInk === 'red' ? 'black' : 'red';
  const inkName = (ink: 'red' | 'black'): string =>
    t(ink === 'red' ? 'replay.red' : 'replay.black');
  // The chapter's stored better lines, keyed by the mainline ply they replace.
  // With the table (?tablebase=1) the reader may play any row, and their moves
  // join as sidelines too (in place of a stored one at the same ply), so the
  // sheet lists them as a branch under the move they left from and a click on
  // any of the chapter's moves returns to it.
  const sidelines = new Map<number, ChapterSideline>(
    Object.entries(lines).map(([ply, stored]) => [Number(ply), stored]),
  );
  // What the board shows: a mainline ply, or `cursor` moves into a sideline.
  let at: { ply: number } | { atPly: number; cursor: number } = { ply: 0 };
  let board: ReturnType<typeof mountBanqiReplayBoard> | null = null;
  let card: Awaited<ReturnType<typeof mountEmbedCard>> | null = null;
  const tablebase = options.tablebase
    ? banqiEmbedTablebase({
        position: () => {
          if ('ply' in at) return { state: line.states[at.ply] ?? null, next: moves[at.ply] };
          const sideline = sidelines.get(at.atPly)?.moves ?? [];
          const from = line.states[at.atPly - 1];
          const replayed = from ? replayBanqiLineFrom(from, sideline) : null;
          return { state: replayed?.states[at.cursor] ?? null, next: sideline[at.cursor] };
        },
        previewArrow: (arrow) => board?.previewArrow(arrow),
        play: (move) => {
          const token = `${move.from}${move.to}`;
          if ('ply' in at) {
            const ply = at.ply;
            if (moves[ply] === token) return board?.jumpToPly(ply + 1);
            // Past the chapter's last move there is no move to hang a branch on.
            if (ply >= moves.length) return;
            if (sidelines.get(ply + 1)?.moves[0] === token) return card?.jumpToLine(ply + 1, 1);
            sidelines.set(ply + 1, { moves: [token] });
            return void card?.reloadLine({ atPly: ply + 1, cursor: 1 });
          }
          const { atPly, cursor } = at;
          const sideline = sidelines.get(atPly)?.moves ?? [];
          if (sideline[cursor] === token) return card?.jumpToLine(atPly, cursor + 1);
          sidelines.set(atPly, { moves: [...sideline.slice(0, cursor), token] });
          return void card?.reloadLine({ atPly, cursor: cursor + 1 });
        },
      })
    : null;
  card = await mountStudyEmbedCard(root, chapter, options, {
    header: event,
    // The seats are the first and second mover; the ink each plays is bound by
    // the first flip. Once it is (a set-up position is bound from the start),
    // an untagged seat is named by its ink, so the reader can tell who is red.
    seats: {
      first: {
        name: tags.red ?? (firstInk ? inkName(firstInk) : 'First seat'),
        ink: firstInk ?? 'red',
      },
      second: {
        name: tags.black ?? (secondInk ? inkName(secondInk) : 'Second seat'),
        ink: secondInk ?? 'black',
      },
    },
    result,
    credit: {
      href: credit.href,
      text: credit.text,
    },
    aspect: boardAspectForSpec('banqi'),
    railWidthPx: embedRailWidthPx('banqi'),
    specId: 'banqi',
    startPly: options.startPly ?? 0,
    ...solutionCardOptions(options),
    ...(tablebase ? { belowCard: tablebase.el } : {}),
    mountBoard: async (host, hooks) => {
      board = mountBanqiReplayBoard(
        host,
        {
          rootFen,
          moves,
          perspective: turnedSide(XIANGQI_SIDES, 'red', hooks.flipped),
          lines: sidelines,
          glyphs,
          notes,
          assessments,
          shapes,
          decisions: options.hideSolution ? null : options.decisions,
        },
        {
          onPlyChange: (ply, maxPly) => {
            at = { ply };
            hooks.onPlyChange(ply, maxPly);
            tablebase?.show();
          },
          onLineChange: (atPly, cursor) => {
            at = { atPly, cursor };
            tablebase?.show();
          },
        },
      );
      return board;
    },
  });
  document.title = `${chapter.name ?? 'Study'} · Mistboard`;
}

/** The endgame table under a banqi chapter's board (`?tablebase=1`): the
 *  position the board shows, with the line's next move there marked. Hovering
 *  a row draws its move on the board in the study's hover colours; clicking
 *  one plays it. The pane keeps one height (embed.css), since the card fits
 *  the board to the room it leaves. */
function banqiEmbedTablebase(hooks: {
  /** The position on the board, and the next move of the line it is on. */
  position: () => { state: BanqiGameState | null; next: string | undefined };
  previewArrow: (arrow: BanqiBoardArrow | null) => void;
  play: (move: BanqiMove) => void;
}): { el: HTMLElement; show: () => void } {
  const panel = createBanqiTablebasePanel();
  panel.onHoverMove((move, result) =>
    hooks.previewArrow(
      move ? { from: move.from, to: move.to, ...hoverArrowStyle(result ?? 'book') } : null,
    ),
  );
  panel.onPlayMove(hooks.play);
  panel.setActive(true);
  const el = document.createElement('div');
  el.className = 'embed-tablebase';
  el.append(panel.el);
  let shown = 0;
  return {
    el,
    show: () => {
      const mine = ++shown;
      const { state, next } = hooks.position();
      void panel.setState(state).then((showing) => {
        if (!showing || !next || shown !== mine) return;
        panel.el
          .querySelector(`.bq-tablebase__row[data-move="${next}"]`)
          ?.classList.add('bq-tablebase__row--line');
      });
    },
  };
}

// A jungle chapter is its own branch for the banqi reason: `a1b1` is not xiangqi
// UCI, and the xiangqi spec conversion would draw a xiangqi board under jungle
// moves (which is exactly what the first jungle study embed did, 2026-09-21).
// Open jungle is perfect information, so the root is the start position and
// the seats are the inks.
function mainlineTokens(chapter: StudyChapterPayload): string[] {
  const moves: string[] = [];
  let node = chapter.root?.root;
  while (node?.children?.length) {
    const played = node.children[0];
    if (!played?.uci) break;
    moves.push(played.uci);
    node = played;
  }
  return moves;
}

async function mountJungleEmbed(
  root: HTMLElement,
  credit: EmbedCredit,
  chapter: StudyChapterPayload,
  options: ChapterEmbedOptions,
): Promise<void> {
  // A game from the standard setup may be stored without its start position, as
  // on the study page: Jungle has one setup and nothing hidden in it.
  const rootFen =
    chapter.root?.rootFen ?? jungleStateToEngineFen(createInitialJungleState('study-embed'));
  // Jungle is perfect information, so the chapter's whole argument rides
  // along, as on the study page: glyphs on the sheet and the board, verdicts,
  // comments, each move's first sideline (steppable), and the drawn shapes.
  const { moves, glyphs, notes, lines, assessments, shapes } = chapterAnnotations(chapter);
  // A shape drawn on the start position is a hint, often the answer's arrow.
  if (options.hideSolution) delete shapes[0];
  const tags = chapter.tags ?? {};
  const event = tags.event ? displayEventName(tags.event) : (chapter.name ?? 'Study');
  const result =
    tags.result === '1-0'
      ? reviewResultLabel('red-wins', 'jungle')
      : tags.result === '0-1'
        ? reviewResultLabel('black-wins', 'jungle')
        : tags.result === '1/2-1/2'
          ? reviewResultLabel('draw', 'jungle')
          : '';
  await mountStudyEmbedCard(root, chapter, options, {
    header: event,
    seats: {
      first: { name: tags.red ?? 'Red', ink: 'red' },
      second: { name: tags.black ?? 'Blue', ink: 'blue' },
    },
    result,
    credit: {
      href: credit.href,
      text: credit.text,
    },
    aspect: boardAspectForSpec('jungle'),
    railWidthPx: embedRailWidthPx('jungle'),
    specId: 'jungle',
    startPly: options.startPly ?? 0,
    ...solutionCardOptions(options),
    mountBoard: async (host, hooks) =>
      mountJungleReplayBoard(
        host,
        {
          rootFen,
          moves,
          perspective: turnedSide(
            XIANGQI_SIDES,
            chapter.orientation === 'black' ? 'black' : 'red',
            hooks.flipped,
          ),
          glyphs,
          notes,
          lines,
          assessments,
          shapes,
        },
        hooks,
      ),
  });
  document.title = `${chapter.name ?? 'Study'} · Mistboard`;
}

type ResultToken = 'red-wins' | 'black-wins' | 'draw';

/** A chapter's result tag as a seat-keyed token (1-0 is the first mover), or
 *  null when the tag is absent or says the game did not finish. */
function tagResultToken(tag: string | undefined): ResultToken | null {
  if (tag === '1-0') return 'red-wins';
  if (tag === '0-1') return 'black-wins';
  if (tag === '1/2-1/2') return 'draw';
  return null;
}

/** The ending read off the last replayed position, for a chapter with no
 *  result tag (the engine-game studies carry none): the kernel knows a mate or
 *  a draw when the line reaches one. Null when the line stops mid-game. */
function statusResultToken(status: {
  type: string;
  winner?: 'red' | 'black' | null;
}): ResultToken | null {
  if (status.type !== 'finished') return null;
  if (status.winner === 'red') return 'red-wins';
  if (status.winner === 'black') return 'black-wins';
  return 'draw';
}

// Fortress Xiangqi is its own branch for the duck reason: a drop (`N@f4`) is
// not an ICCS move, and the board is 7x8 with both hands beside it, which the
// xiangqi board cannot draw. The chapter may carry no rootFen: the engine-game
// studies start from the standard position and store only the moves.
async function mountFortressXiangqiEmbed(
  root: HTMLElement,
  credit: EmbedCredit,
  chapter: StudyChapterPayload,
  options: ChapterEmbedOptions,
): Promise<void> {
  const line = replayFortressXiangqiLine(chapter.root?.rootFen, mainlineTokens(chapter));
  if (!line) {
    note(root, 'This chapter has no position to show.');
    return;
  }
  const tags = chapter.tags ?? {};
  const final = line.states[line.states.length - 1]!;
  const token = tagResultToken(tags.result) ?? statusResultToken(final.status);
  await mountStudyEmbedCard(root, chapter, options, {
    header: tags.event ?? chapter.name ?? 'Study',
    seats: {
      first: { name: tags.red ?? 'Red', ink: 'red' },
      second: { name: tags.black ?? 'Black', ink: 'black' },
    },
    result: token ? reviewResultLabel(token, 'fortress-xiangqi') : '',
    credit: { href: credit.href, text: credit.text },
    // The hands ride above and below the board and scale with it, so the column
    // the card sizes is taller than the board alone by both bands.
    aspect: embedColumnAspect('fortress-xiangqi'),
    railWidthPx: embedRailWidthPx('fortress-xiangqi'),
    specId: 'fortress-xiangqi',
    startPly: options.startPly ?? 0,
    ...solutionCardOptions(options),
    mountBoard: async (host, hooks) =>
      mountFortressXiangqiReplayBoard(
        host,
        line,
        { perspective: turnedSide(XIANGQI_SIDES, 'red', hooks.flipped) },
        hooks,
      ),
  });
  document.title = `${chapter.name ?? 'Study'} · Mistboard`;
}

// Crazyhouse Xiangqi is its own branch for the fortress reason: a drop (`P@e5`)
// is not an ICCS move, so the xiangqi spec conversion would end the mainline at
// the first one, and the hands need drawing beside the board. A chapter made on
// the analysis board carries no rootFen: it starts from the standard position.
async function mountCrazyhouseXiangqiEmbed(
  root: HTMLElement,
  credit: EmbedCredit,
  chapter: StudyChapterPayload,
  options: ChapterEmbedOptions,
): Promise<void> {
  const line = replayCrazyhouseXiangqiLine(chapter.root?.rootFen, mainlineTokens(chapter));
  if (!line) {
    note(root, 'This chapter has no position to show.');
    return;
  }
  const tags = chapter.tags ?? {};
  const final = line.states[line.states.length - 1]!;
  const token = tagResultToken(tags.result) ?? statusResultToken(final.status);
  await mountStudyEmbedCard(root, chapter, options, {
    header: tags.event ?? chapter.name ?? 'Study',
    seats: {
      first: { name: tags.red ?? 'Red', ink: 'red' },
      second: { name: tags.black ?? 'Black', ink: 'black' },
    },
    result: token ? reviewResultLabel(token, 'crazyhouse-xiangqi') : '',
    credit: { href: credit.href, text: credit.text },
    aspect: embedColumnAspect('crazyhouse-xiangqi'),
    railWidthPx: embedRailWidthPx('crazyhouse-xiangqi'),
    specId: 'crazyhouse-xiangqi',
    startPly: options.startPly ?? 0,
    ...solutionCardOptions(options),
    // Perfect information, so the chapter's whole argument rides along, as on
    // the jungle embed: marks, comments, verdicts, better lines and shapes.
    mountBoard: async (host, hooks) => {
      const { glyphs, notes, lines, assessments, shapes } = chapterAnnotations(chapter);
      // A shape drawn on the start position is a hint, often the answer's arrow.
      if (options.hideSolution) delete shapes[0];
      return mountCrazyhouseXiangqiReplayBoard(
        host,
        line,
        {
          perspective: turnedSide(XIANGQI_SIDES, 'red', hooks.flipped),
          glyphs,
          notes,
          lines,
          assessments,
          shapes,
        },
        hooks,
      );
    },
  });
  document.title = `${chapter.name ?? 'Study'} · Mistboard`;
}

// Jieqi is its own branch for the banqi reason: the moves only replay against
// the deal, which rides in the root's sixth FEN field; the xiangqi board would
// start every dark piece as the piece its square begins with. The seats own a
// fixed ink from move one (unlike banqi), so they are the inks. The chapter's
// argument rides along as on the jungle embed: glyphs on the sheet and the
// board, verdicts, comments, each move's first sideline (replayed against the
// same deal, steppable), the drawn shapes and the chapter's orientation.
async function mountJieqiEmbed(
  root: HTMLElement,
  credit: EmbedCredit,
  chapter: StudyChapterPayload,
  options: ChapterEmbedOptions,
): Promise<void> {
  const { moves, glyphs, notes, lines, assessments, shapes } = chapterAnnotations(chapter);
  // A shape drawn on the start position is a hint, often the answer's arrow.
  if (options.hideSolution) delete shapes[0];
  const line = replayJieqiLine(chapter.root?.rootFen, moves);
  if (!line) {
    note(root, 'This chapter has no dealt position to show.');
    return;
  }
  const tags = chapter.tags ?? {};
  const final = line.states[line.states.length - 1]!;
  const token = tagResultToken(tags.result) ?? statusResultToken(final.status);
  await mountStudyEmbedCard(root, chapter, options, {
    header: tags.event ?? chapter.name ?? 'Study',
    seats: {
      first: { name: tags.red ?? 'Red', ink: 'red' },
      second: { name: tags.black ?? 'Black', ink: 'black' },
    },
    result: token ? reviewResultLabel(token, 'jieqi') : '',
    credit: { href: credit.href, text: credit.text },
    aspect: boardAspectForSpec('jieqi'),
    railWidthPx: embedRailWidthPx('jieqi'),
    specId: 'jieqi',
    startPly: options.startPly ?? 0,
    ...solutionCardOptions(options),
    mountBoard: async (host, hooks) =>
      mountJieqiReplayBoard(
        host,
        line,
        {
          perspective: turnedSide(
            XIANGQI_SIDES,
            chapter.orientation === 'black' ? 'black' : 'red',
            hooks.flipped,
          ),
          luck: options.decisions?.byPly,
          glyphs,
          notes,
          lines,
          assessments,
          shapes,
          openingArrowPly: options.openingMoveArrow === true ? (options.startPly ?? 0) : undefined,
          openingArrowMove: options.openingArrowMove,
        },
        hooks,
      ),
  });
  document.title = `${chapter.name ?? 'Study'} · Mistboard`;
}

// Flip Jungle is banqi's shape on a 4x4: a dealt root, flips spelled as a
// self-move, and seats that are move order until the first flip binds an ink.
// The replayed line knows which ink that was, so the seat discs and the result
// name the colour on the board rather than "first seat".
async function mountJungleFlipEmbed(
  root: HTMLElement,
  credit: EmbedCredit,
  chapter: StudyChapterPayload,
  options: ChapterEmbedOptions,
): Promise<void> {
  const line = replayJungleFlipLine(chapter.root?.rootFen, mainlineTokens(chapter));
  if (!line) {
    note(root, 'This chapter has no dealt position to show.');
    return;
  }
  const tags = chapter.tags ?? {};
  const final = line.states[line.states.length - 1]!;
  const firstColor = final.firstColor ?? null;
  const token = tagResultToken(tags.result) ?? statusResultToken(final.status);
  await mountStudyEmbedCard(root, chapter, options, {
    header: tags.event ?? chapter.name ?? 'Study',
    seats: {
      first: {
        name: tags.red ?? 'First seat',
        ink: seatInkForVariant('jungle-flip', 'red', firstColor),
      },
      second: {
        name: tags.black ?? 'Second seat',
        ink: seatInkForVariant('jungle-flip', 'black', firstColor),
      },
    },
    result: token ? jungleFlipResultLabel(token, firstColor) : '',
    credit: { href: credit.href, text: credit.text },
    inkFamily: seatInkFamily('jungle-flip'),
    aspect: boardAspectForSpec('jungle-flip'),
    railWidthPx: embedRailWidthPx('jungle-flip'),
    specId: 'jungle-flip',
    startPly: options.startPly ?? 0,
    ...solutionCardOptions(options),
    mountBoard: async (host, hooks) => {
      const { glyphs, notes } = chapterAnnotations(chapter);
      return mountJungleFlipReplayBoard(host, line, hooks, {
        glyphs,
        notes,
        decisions: options.hideSolution ? null : options.decisions,
      });
    },
  });
  document.title = `${chapter.name ?? 'Study'} · Mistboard`;
}

// A chess chapter is its own branch rather than a case in the xiangqi spec
// conversion: that conversion re-spells UCI as ICCS (ranks 0-9), which reads
// "e2e4" as a legal xiangqi token and lands every chess move on the wrong
// rank. The chess board replays the tree's own UCI against the chess kernel.
//
// A fog chess chapter takes the same branch on the fog chess kernel, drawn as
// the revealed truth board: a chapter is a finished record its author chose to
// publish, shown the way a finished room and the study page's primary board
// show it. The per-seat fogged views stay the study page's.
async function mountChessEmbed(
  root: HTMLElement,
  credit: EmbedCredit,
  chapter: StudyChapterPayload,
  options: ChapterEmbedOptions,
): Promise<void> {
  const spec = chessChapterToReplaySpec(chapter);
  if (!spec) {
    note(root, 'This chapter has no moves to show.');
    return;
  }
  // Chapter tags are the lowercase whitelist routes/studies.ts stores: `red` is
  // the first mover's seat (White here), as on every other variant.
  const tags = chapter.tags ?? {};
  const event = tags.event ? displayEventName(tags.event) : (chapter.name ?? 'Study');
  // A PGN result tag reads as the localized winner line, as on every other
  // variant; a game that ended off the board (resignation, forfeit) has only
  // the tag to say how it ended. Any other tag text is shown as written.
  const tagged = tagResultToken(tags.result);
  const result = tagged
    ? reviewResultLabel(tagged === 'red-wins' ? 'white-wins' : tagged, spec.variant)
    : tags.result && tags.result !== '*'
      ? tags.result
      : spec.variant === 'dark-chess'
        ? darkChessEndingLabel(spec)
        : '';
  // A fog chess chapter carries the White / Truth / Black picker the review
  // board has, so a reader can see what each side saw at any move.
  let board: ReturnType<typeof mountChessReplayBoard> | null = null;
  // The picker's last choice, so a flip's remount keeps the view it showed.
  let pov = spec.variant === 'dark-chess' ? (options.pov ?? 'truth') : 'truth';
  const picker =
    spec.variant === 'dark-chess'
      ? embedPovPicker(pov, { first: t('setup.white'), second: t('setup.black') }, (next) => {
          pov = next;
          board?.setPov(next);
        })
      : null;
  await mountStudyEmbedCard(root, chapter, options, {
    header: event,
    ...(picker ? { headerControls: picker } : {}),
    seats: {
      first: { name: tags.red ?? 'White', ink: 'white' },
      second: { name: tags.black ?? 'Black', ink: 'black' },
    },
    result,
    credit: {
      href: credit.href,
      text: credit.text,
    },
    aspect: boardAspectForSpec('chess'),
    railWidthPx: embedRailWidthPx('chess'),
    specId: 'chess',
    startPly: options.startPly ?? 0,
    ...solutionCardOptions(options),
    mountBoard: async (host, hooks) => {
      board = mountChessReplayBoard(host, spec, hooks);
      board.setPov(pov);
      return board;
    },
  });
  document.title = `${chapter.name ?? 'Study'} · Mistboard`;
}

/** A fog chess chapter's ending read off its last position, for a chapter with
 *  no result tag (the Misty self-play studies carry none): a king capture or a
 *  kernel draw is on the board, so the card can say it. Empty when the line
 *  stops mid-game. */
function darkChessEndingLabel(spec: NonNullable<ReturnType<typeof chessChapterToReplaySpec>>) {
  const { states } = replayChess(spec);
  const status = states[states.length - 1]?.status;
  if (status?.type !== 'finished') return '';
  if (status.winner === 'white') return reviewResultLabel('white-wins', 'dark-chess');
  if (status.winner === 'black') return reviewResultLabel('black-wins', 'dark-chess');
  return reviewResultLabel('draw', 'dark-chess');
}
