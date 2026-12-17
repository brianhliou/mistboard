// Standalone analysis boards for every non-xiangqi catalog variant: an
// interactive board branching into a tree, with the variant's in-browser engine
// where one exists. The heavy board/review stacks stay code-split: each case
// dynamic-imports its own review module. Xiangqi keeps its dedicated module
// (xiangqi-analysis.ts) for its multi-format move import.
//
// URL contract (the same anatomy as /analysis/xiangqi):
//   ?fen=    the start position. Perfect-info variants take the same FEN their
//            study chapters take (parsed with the same parser, invalid degrades
//            to the standard start). Hidden-deal variants take a DEALT fen
//            (dealt-fen.ts): the public engine fen plus a sixth field pinning
//            the identities under the face-down tiles. A public five-field paste
//            is accepted and its deal sampled once; a bare URL mints a random
//            deal, and so does an unreadable fen, which the import panel says
//            in its error line (#1308). In every case the URL is then rewritten (replaceState) to the
//            canonical dealt fen, so a reload or a shared link reproduces the
//            exact deal, not a fresh one. Gomoku is perfect-info but deals too:
//            a bare URL draws a dealt opening (the live games' pool) and pins
//            its two-field fen the same way.
//   ?moves=  coordinate moves from that position, `from-to` tokens separated by
//            whitespace or commas (a flip is `a1-a1`). Unparsable tokens in a
//            link are dropped; the moves box instead stops at the first one and
//            names it. The tree truncates at the first illegal move itself.
//
// Two spellings of one position, deliberately: the FEN box under the board
// shows the PUBLIC engine fen (spoiler-free, what a player would type from a
// real game, what the engine is fed), while the URL carries the dealt fen (the
// exact-reproduction artifact). The box never leaks a hidden identity; the URL
// never forgets one. "Copy with hidden pieces" under the box copies the dealt
// fen of the current node, and the Board editor link carries it too: the deal
// on this board is the author's own. Neither exists on a real game's review.
//
// CSS here is the union the variants' postgame surfaces import; the JS chunks
// are what matter for weight, and those stay per-variant.

import './game-shell.css';
import './live-xiangqi.css';
import './landing.css';
import './game-route.css';
import './dark-xiangqi-postgame.css';
import './drop-reserve.css';
import { type NormalizeStartFenResult, normalizeStartFen } from '@mistboard/game';
import { type AnalysisVariantId, analysisVariantLabel } from './analysis-catalog.js';
import { type AnalysisMountHandle, mountAnalysisInPlace } from './analysis-in-place.js';
import { chineseCheckersEnabled } from './feature-flags.js';
import { ffqBanqiOffered } from './ffq-banqi-access.js';
import { variantDisplayLabel } from './game-display.js';
import { goOffered } from './go-access.js';
import { gomokuOffered } from './gomoku-access.js';
import { t } from './i18n/catalog.js';
import { localizedHref } from './i18n/locale.js';
import { analysisLocalEngine } from './review/engine/analysis-engine-pref.js';
import { editorHref } from './review/position-links.js';
import type { AnalysisSource, TreeReviewConfig } from './review/tree-review.js';
import { buildNav } from './site-shell.js';
import { xmjAnalysisOffered } from './xiangqi-mahjong-analysis-access.js';

type VariantAnalysisId = Exclude<AnalysisVariantId, 'xiangqi'>;

/** Synthetic game id for the analysis truth state (state identity only, no room). */
const ANALYSIS_GAME_ID = 'analysis';

/** The slice of a tree adapter the URL ingress needs: parse a token against the
 *  position it is played from, then advance so the next token parses in context. */
type MoveCodec<Move, Truth> = {
  fromUci(uci: string, parentTruth: Truth): Move | null;
  isLegal(truth: Truth, move: Move): boolean;
  applyMove(truth: Truth, move: Move): Truth;
  toEngineUci(move: Move): string;
};

type ParseResult<Truth> = { ok: true; state: Truth } | { ok: false; error: string };

/** Resolve the root position from `?fen=`: a parsed position, or `fallback()`
 *  (a fresh random deal) when the parameter is absent or invalid. `custom` is
 *  true only when a fen actually seeded the root; `error` is set when a fen was
 *  given and could not be read, for the import panel to show (#1308). */
function seedRoot<Truth>(
  fenParam: string | null,
  parse: (fen: string) => ParseResult<Truth>,
  fallback: () => Truth,
): { truth: Truth; custom: boolean; error?: string } {
  const parsed = fenParam ? parse(fenParam) : null;
  if (parsed?.ok) return { truth: parsed.state, custom: true };
  if (parsed) {
    return {
      truth: fallback(),
      custom: false,
      error: t('analysis.invalidFenParam', { error: parsed.error }),
    };
  }
  return { truth: fallback(), custom: false };
}

/** `?moves=` tokens to moves. The dash and a check mark are cosmetic (`a1-b1+`
 *  is the UCI `a1b1`), so they are stripped before the adapter's own parser
 *  runs: the import box is filled from the move labels, which carry + and #.
 *  A shared link is read leniently (an unreadable token is dropped); the
 *  import box reads strictly through `readMoveTokens`. Exported for tests. */
export function movesFromParam<Move, Truth>(
  raw: string | null,
  codec: MoveCodec<Move, Truth>,
  rootTruth: Truth,
): Move[] {
  return readMoveTokens(raw, codec, rootTruth, false).moves;
}

/** The first token the adapter could not read: its 1-based number in the
 *  paste and its text as typed. */
type UnreadableToken = { number: number; token: string };

/** Read `from-to` tokens in context. With `strict`, stop at the first token the
 *  adapter cannot read and name it, so a paste never imports a shorter line
 *  than the one typed without saying so. */
function readMoveTokens<Move, Truth>(
  raw: string | null,
  codec: MoveCodec<Move, Truth>,
  rootTruth: Truth,
  strict: boolean,
): { moves: Move[]; unreadable?: UnreadableToken } {
  if (!raw) return { moves: [] };
  const moves: Move[] = [];
  let truth = rootTruth;
  let legalSoFar = true;
  const tokens = raw.split(/[\s,]+/).filter(Boolean);
  for (const [index, token] of tokens.entries()) {
    const move = codec.fromUci(token.replace(/[-+#]/g, ''), truth);
    if (!move) {
      if (strict) return { moves, unreadable: { number: index + 1, token } };
      continue;
    }
    moves.push(move);
    // Keep parsing in context while the line is legal; after the first illegal
    // move the tree truncates anyway, so the stale context only affects tokens
    // that will never be played.
    if (legalSoFar && codec.isLegal(truth, move)) truth = codec.applyMove(truth, move);
    else legalSoFar = false;
  }
  return { moves };
}

/** `from-to` token for the URL: the adapter's UCI with a dash after the from
 *  square (keeps any promotion suffix; a drop with no from square passes through). */
function moveToken<Move, Truth>(move: Move, codec: MoveCodec<Move, Truth>): string {
  const uci = codec.toEngineUci(move);
  const from = (move as { from?: unknown }).from;
  if (typeof from === 'string' && uci.startsWith(from)) return `${from}-${uci.slice(from.length)}`;
  return uci;
}

/** Mirror the line on screen into `?moves=` (replaceState, no history entry), so
 *  the address bar is the share link for the current position. An empty line
 *  drops the param, which keeps a fresh board's URL clean. */
function syncLineToUrl<Move, Truth>(codec: MoveCodec<Move, Truth>): (moves: Move[]) => void {
  return (moves) => {
    const url = new URL(window.location.href);
    if (moves.length === 0) url.searchParams.delete('moves');
    else url.searchParams.set('moves', moves.map((move) => moveToken(move, codec)).join(' '));
    if (url.toString() !== window.location.href) {
      window.history.replaceState(window.history.state, '', url.toString());
    }
  };
}

/** The line still playable from `truth`, move by move: the position after the
 *  last move, or null at the first move that is not legal there. */
function legalFrom<Move, Truth>(
  codec: MoveCodec<Move, Truth>,
  truth: Truth,
  moves: readonly Move[],
): Truth | null {
  let at = truth;
  for (const move of moves) {
    if (!codec.isLegal(at, move)) return null;
    at = codec.applyMove(at, move);
  }
  return at;
}

/** Underboard FEN + moves boxes. Both submit through `navigate` with the
 *  shareable URL (one history entry, the board re-seeded from it in place), so
 *  an imported line or position always has a link and Back returns to the
 *  board before it. The FEN box goes through normalizeStartFen: same
 *  validation and the same canonical spelling as a study chapter's start
 *  position.
 *
 *  A pasted line is read from the root. When it is not legal there but is
 *  legal from the position on screen (the line mirrored in `?moves=`), it
 *  continues that line instead. Anything else imports from the root as typed,
 *  and the tree stops at its first illegal move. */
function makeImportPanel<Move, Truth>(
  id: VariantAnalysisId,
  codec: MoveCodec<Move, Truth>,
  rootTruth: Truth,
  navigate: (url: URL) => void,
  normalize: (fen: string) => NormalizeStartFenResult = (fen) => normalizeStartFen(id, fen),
): NonNullable<TreeReviewConfig<Move, Truth>['importPanel']> {
  const tokens = (moves: readonly Move[]): string =>
    moves.map((move) => moveToken(move, codec)).join(' ');
  return {
    onImport: (text) => {
      const trimmed = text.trim();
      if (!trimmed) return t('analysis.pasteGameToImport');
      const url = new URL(window.location.href);
      const { moves, unreadable } = readMoveTokens(trimmed, codec, rootTruth, true);
      const fromRoot = !unreadable && moves.length > 0 && legalFrom(codec, rootTruth, moves);
      if (!fromRoot) {
        const line = movesFromParam(url.searchParams.get('moves'), codec, rootTruth);
        const here = line.length > 0 ? legalFrom(codec, rootTruth, line) : null;
        if (here !== null) {
          const more = readMoveTokens(trimmed, codec, here, true);
          if (!more.unreadable && more.moves.length > 0 && legalFrom(codec, here, more.moves)) {
            url.searchParams.set('moves', tokens([...line, ...more.moves]));
            navigate(url);
            return null;
          }
        }
      }
      if (unreadable) return t('analysis.unreadableMove', unreadable);
      if (moves.length === 0) return t('analysis.pasteGameToImport');
      url.searchParams.set('moves', tokens(moves));
      navigate(url);
      return null;
    },
    onImportFen: (fen) => {
      const trimmed = fen.trim();
      if (!trimmed) return t('analysis.pasteFenToSet');
      const normalized = normalize(trimmed);
      if (!normalized.ok) return normalized.error;
      const url = new URL(window.location.href);
      url.searchParams.delete('moves');
      url.searchParams.set('fen', normalized.fen);
      navigate(url);
      return null;
    },
  };
}

/** The dealt variants' import panel: the FEN and moves boxes, the hint on what
 *  `X` and the pool mean, the error for an unreadable `?fen=`, and the copy
 *  of the current node's dealt fen. Free analysis board only. */
function dealtImportPanel<Move, Truth>(
  id: VariantAnalysisId,
  codec: MoveCodec<Move, Truth>,
  rootTruth: Truth,
  error: string | undefined,
  dealtFen: (truth: Truth) => string,
  navigate: (url: URL) => void,
  normalize?: (fen: string) => NormalizeStartFenResult,
): NonNullable<TreeReviewConfig<Move, Truth>['importPanel']> {
  return {
    ...makeImportPanel(id, codec, rootTruth, navigate, normalize),
    hint: t('analysis.dealtFenHint'),
    initialError: error,
    dealtFen,
  };
}

/** Pin the canonical dealt fen in the URL without a navigation, so the deal on
 *  screen is the deal a reload or a copied link reproduces. */
function pinFenInUrl(fenParam: string | null, canonical: string): void {
  if (fenParam === canonical) return;
  const url = new URL(window.location.href);
  url.searchParams.set('fen', canonical);
  window.history.replaceState(window.history.state, '', url.toString());
}

/** The five public fields of a dealt fen (every dealt writer is its public
 *  writer plus the sixth `hidden` field). */
function publicFields(dealtFen: string): string {
  return dealtFen.trim().split(/\s+/).slice(0, 5).join(' ');
}

/** Shuffle's visibility test on a dealt variant (#1309): the root is the game's
 *  own full start (every set piece face-down where the game deals it, nothing
 *  flipped, moved or removed) exactly when its public position is the public
 *  position of a freshly minted start. Every deal of the start shares one
 *  public position, so any fresh start is the reference. Exported for tests. */
export function dealShuffleOffered(rootDealtFen: string, startDealtFen: string): boolean {
  return publicFields(rootDealtFen) === publicFields(startDealtFen);
}

type ReviewHandle = { destroy(): void };
type ShuffleDeal<Truth> = {
  offered(rootTruth: Truth): boolean;
  onShuffle(): void;
  hint?: string;
};

/** Every deal of the start shares one public position: offered while the root
 *  is that position, and a re-deal is a fresh start. */
function defaultReshuffle<Truth>(start: () => Truth, dealtFen: (truth: Truth) => string) {
  const reference = dealtFen(start());
  return {
    offered: (truth: Truth) => dealShuffleOffered(dealtFen(truth), reference),
    redeal: (_root: Truth) => start(),
  };
}

/** Mount a dealt variant's free board so its Shuffle button can re-deal it in
 *  place (#1309): a fresh start from `start()` (or the variant's own re-deal),
 *  the URL's fen re-pinned to the new deal (replaceState, no history entry),
 *  `?moves=` dropped, and the review re-mounted under a fresh nav (the study
 *  page swaps chapters the same way). The deal lives only in this page's state
 *  and its URL. Exported for tests. */
export function mountDealtAnalysis<Truth>(args: {
  root: HTMLElement;
  fenParam: string | null;
  movesParam: string | null;
  seeded: { truth: Truth; custom: boolean; error?: string };
  start: () => Truth;
  dealtFen: (truth: Truth) => string;
  nav: () => HTMLElement;
  /** Hover text of the Reshuffle button, when the variant's deal reads
   *  differently from "mix the pieces" (jieqi deals what is under them). */
  shuffleHint?: string;
  /** A variant whose start is not one public position (Fanfanqi deals four
   *  tiles face up) says when its root is a full start and re-deals only what
   *  is face-down on it. Default: dealShuffleOffered against `start()`, and a
   *  fresh `start()`. */
  reshuffle?: { offered(rootTruth: Truth): boolean; redeal(rootTruth: Truth): Truth };
  mount: (
    seed: { truth: Truth; custom: boolean; error?: string; movesParam: string | null },
    shuffleDeal: ShuffleDeal<Truth>,
  ) => ReviewHandle;
}): ReviewHandle {
  const { root, start, dealtFen, mount } = args;
  const reshuffle = args.reshuffle ?? defaultReshuffle(start, dealtFen);
  let handle: ReviewHandle | null = null;
  let rootTruth = args.seeded.truth;
  const shuffleDeal: ShuffleDeal<Truth> = {
    hint: args.shuffleHint,
    offered: (truth) => reshuffle.offered(truth),
    onShuffle: () => {
      const truth = reshuffle.redeal(rootTruth);
      rootTruth = truth;
      const url = new URL(window.location.href);
      url.searchParams.set('fen', dealtFen(truth));
      url.searchParams.delete('moves');
      window.history.replaceState(window.history.state, '', url.toString());
      handle?.destroy();
      root.replaceChildren(args.nav());
      handle = mount({ truth, custom: false, movesParam: null }, shuffleDeal);
      // The pressed button went with the old board; keep the keyboard on the
      // new one so a reader can shuffle again.
      root.querySelector<HTMLButtonElement>('.review-import__button--shuffle')?.focus();
    },
  };
  pinFenInUrl(args.fenParam, dealtFen(args.seeded.truth));
  handle = mount({ ...args.seeded, movesParam: args.movesParam }, shuffleDeal);
  // Shuffle swaps the board under this handle, so tear down whichever is up.
  return { destroy: () => handle?.destroy() };
}

export async function mountVariantAnalysisPage(
  root: HTMLElement,
  id: VariantAnalysisId,
  picker: HTMLElement,
): Promise<void> {
  // Xiangqi Mahjong's game is launched but its analysis board is admin-only
  // (xmjAnalysisOffered): anyone else gets the site's normal not-found page,
  // as an unknown URL does, rather than a page that reads like a broken build
  // (decided 2026-12-15).
  if (id === 'xiangqi-mahjong' && !xmjAnalysisOffered()) {
    const { mountNotFound } = await import('./pages-static.js');
    root.classList.remove('analysis-route');
    mountNotFound(root);
    document.title = `${t('notFound.heading')} · Mistboard`;
    return;
  }

  root.classList.add('landing-page');
  root.replaceChildren(buildNav());

  // Guard the mount itself, including callers that bypass the catalog loader.
  // This roomless board reads no game data; protected replays still go through
  // the server's independent gomokuAdmits check. Fanfanqi's board is behind
  // its own build flag (ffqBanqiOffered) the same way; it reads no game either.
  // Chinese Checkers's board is behind chineseCheckersEnabled(), and Go's
  // behind goOffered(), its kill switch.
  if (
    (id === 'gomoku' && !gomokuOffered()) ||
    (id === 'ffq-banqi' && !ffqBanqiOffered()) ||
    (id === 'chinese-checkers' && !chineseCheckersEnabled()) ||
    (id === 'go' && !goOffered())
  ) {
    const main = document.createElement('main');
    main.className = 'game-shell';
    const heading = document.createElement('h1');
    heading.textContent = t('replay.variantUnavailable', { variant: variantDisplayLabel(id) });
    const detail = document.createElement('p');
    detail.textContent = t('replay.routeNotEnabled');
    main.append(heading, detail);
    root.append(main);
    return;
  }

  // An import pushes one history entry and re-seeds the board from the new
  // URL in place; Back and Forward re-seed the same way (no reload, so the
  // engine's on/off state and the rest of the page survive).
  await mountAnalysisInPlace(root, (navigate) => seedVariantBoard(root, id, picker, navigate))
    .ready;
}

/** Mount `id`'s board from the current URL (?fen=, ?moves=) under a fresh nav,
 *  and hand back its teardown. */
async function seedVariantBoard(
  root: HTMLElement,
  id: VariantAnalysisId,
  picker: HTMLElement,
  navigate: (url: URL) => void,
): Promise<AnalysisMountHandle | null> {
  const label = analysisVariantLabel(id);
  root.replaceChildren(buildNav());
  const params = new URLSearchParams(window.location.search);
  const fenParam = params.get('fen');
  const movesParam = params.get('moves');

  const base = {
    reviewSurface: 'analysis' as const,
    phoneAnalysisBar: { variantName: label },
    pageClassName: `${id}-review`,
    ariaLabel: `${label} analysis`,
    title: `${label} analysis`,
    boardAriaLabel: `${label} board`,
    // The variant dropdown is the ENTIRE left rail (lichess analysis): it rides
    // the metaCard slot, replacing the title/summary info card.
    metaCard: picker,
    // No roomless whole-game sweep yet outside xiangqi (the only client
    // analysis-source builder); the live engine panel still runs where the
    // variant has an in-browser engine.
    analysis: null as AnalysisSource | null,
    // One remembered on/off for the local engine across the analysis boards
    // (Go, Gomoku and Chinese checkers keep their own key and override it).
    localEngine: analysisLocalEngine(),
  };
  const summaryFor = (custom: boolean): string => (custom ? 'Custom position' : 'Play a move');
  // A fresh random deal for the hidden-deal variants (the same bag the
  // server draws from). Reached by the bare route and by the "New deal" item.
  // localizedHref keeps a Chinese reader on the zh URL of the same board.
  const newDeal = (): void => window.location.assign(localizedHref(`/analysis/${id}`));

  switch (id) {
    case 'gomoku': {
      const [
        { mountGomokuReview },
        { makeGomokuTreeAdapter },
        { addGomokuNewOpeningButton, createGomokuImportPanel, readGomokuAnalysisGame },
        {
          createGomokuRoomState,
          dealGomokuOpening,
          GOMOKU_DEALT_OPENINGS,
          gomokuFen,
          parseGomokuFen,
        },
      ] = await Promise.all([
        import('./review/gomoku-review.js'),
        import('./review/gomoku-tree-adapter.js'),
        import('./gomoku-analysis-import.js'),
        import('@mistboard/game'),
      ]);
      const gameParam = params.get('game');
      const game = gameParam !== null ? readGomokuAnalysisGame(gameParam) : null;
      if (gameParam !== null && !game) {
        const main = document.createElement('main');
        main.className = 'game-shell';
        main.append(picker, createGomokuImportPanel(t('analysis.invalidGomokuJson')));
        root.append(main);
        return null;
      }
      const title = t('analysis.pageTitle', { variant: variantDisplayLabel(id) });
      const importPanel = createGomokuImportPanel();
      const shared = {
        ...base,
        phoneAnalysisBar: { variantName: label, importPanel },
        title,
        ariaLabel: title,
        boardAriaLabel: t('live.gomokuBoard'),
        urlPly: true,
        underboardNote: importPanel,
      };
      // Recorded games keep the opening and ALL placements in ?game=. Only
      // ?ply= changes on navigation; a side line never replaces the mainline.
      if (game) {
        return mountGomokuReview(root, {
          ...shared,
          summary: t('analysis.playAMove'),
          opening: game.opening,
          moves: game.moves,
        });
      }
      // Otherwise the root is a position (#1298): ?fen= when it parses, else a
      // fresh deal from the pool live games are dealt from. A ?moves= link with
      // no fen predates dealt roots and was played on an empty board, so it
      // keeps that root. The canonical fen is pinned in the URL either way, so
      // a reload or a copied link reproduces this exact opening.
      const parsed = fenParam ? parseGomokuFen(fenParam, ANALYSIS_GAME_ID) : null;
      const fen = parsed?.ok
        ? gomokuFen(parsed.state)
        : gomokuFen(
            createGomokuRoomState(ANALYSIS_GAME_ID, movesParam ? undefined : dealGomokuOpening()),
          );
      // Rooted on the parse of the pinned fen, so the first mount and a reload
      // build the same tree root.
      const rooted = parseGomokuFen(fen, ANALYSIS_GAME_ID);
      if (!rooted.ok) throw new Error(`gomoku: canonical fen failed to parse: ${rooted.error}`);
      const truth = rooted.state;
      pinFenInUrl(fenParam, fen);
      const codec = makeGomokuTreeAdapter(truth);
      const syncLine = syncLineToUrl(codec);
      // Only on an untouched opening from the pool (a reload pins it in ?fen=,
      // so the pool is asked, not the URL): a link that carries moves or a
      // set-up position is someone's line, not a deal to swap.
      const dealt =
        !movesParam &&
        GOMOKU_DEALT_OPENINGS.some(
          ({ stones, turn }) =>
            gomokuFen(createGomokuRoomState(ANALYSIS_GAME_ID, { stones, turn })) === fen,
        );
      const newOpening = dealt ? addGomokuNewOpeningButton(importPanel, newDeal) : null;
      return mountGomokuReview(root, {
        ...shared,
        summary: summaryFor(parsed?.ok === true),
        root: { truth, fen },
        moves: movesFromParam(movesParam, codec, truth),
        // A won position has no side to move and no FEN of its own; the editor
        // still opens it, with the side whose turn it would have been.
        boardEditorHref: ({ board, status }) => {
          const turn =
            status.type === 'playing'
              ? status.turn
              : 'winner' in status && status.winner === 'black'
                ? 'white'
                : 'black';
          return editorHref(id, gomokuFen({ board, status: { type: 'playing', turn } }));
        },
        onLineChange: movesParam
          ? undefined
          : (line) => {
              syncLine(line);
              // New opening stands only on the untouched deal, like Reshuffle.
              if (line.length > 0) newOpening?.remove();
            },
      });
    }
    case 'chinese-checkers': {
      // The analysis board (#1232): the start position, or a ?fen= position
      // (the kernel position string the board editor writes), both sides
      // moved by hand, the search in a worker.
      const [
        { chineseCheckersReviewPosition, mountChineseCheckersReview },
        { makeChineseCheckersTreeAdapter },
        { CHINESE_CHECKERS_DEFAULT_RULES, chineseCheckersRoomStateFromPosition },
      ] = await Promise.all([
        import('./review/chinese-checkers-review.js'),
        import('./review/chinese-checkers-tree-adapter.js'),
        import('@mistboard/game'),
      ]);
      // Today's rules, the starting-corner deadline included. A set-up
      // position is move 1 for both sides (the string carries no ply), so
      // the deadline counts from it, as in a study chapter.
      const codec = makeChineseCheckersTreeAdapter(CHINESE_CHECKERS_DEFAULT_RULES);
      const custom = fenParam
        ? chineseCheckersRoomStateFromPosition(
            ANALYSIS_GAME_ID,
            fenParam,
            CHINESE_CHECKERS_DEFAULT_RULES,
          )
        : null;
      const customFen = custom ? chineseCheckersReviewPosition(custom) : null;
      if (customFen) pinFenInUrl(fenParam, customFen);
      else if (fenParam) {
        // An unreadable position opens the start, so the link stops naming it.
        const url = new URL(window.location.href);
        url.searchParams.delete('fen');
        window.history.replaceState(window.history.state, '', url.toString());
      }
      const title = t('analysis.pageTitle', { variant: variantDisplayLabel(id) });
      return mountChineseCheckersReview(root, {
        ...base,
        analysisBoard: true,
        rules: CHINESE_CHECKERS_DEFAULT_RULES,
        title,
        ariaLabel: title,
        boardAriaLabel: t('live.chineseCheckersBoard'),
        summary: custom ? summaryFor(true) : t('analysis.playAMove'),
        root: custom && customFen ? { truth: custom, fen: customFen } : undefined,
        moves: movesFromParam(movesParam, codec, custom ?? codec.initialTruth()),
        onLineChange: syncLineToUrl(codec),
        // A won position keeps its board and side to move; the editor opens
        // it and says why it cannot be analysed.
        boardEditorHref: (node) => editorHref(id, chineseCheckersReviewPosition(node)),
      });
    }
    case 'go': {
      // The analysis board (#1231): an empty 9x9 or a ?fen= position (the
      // kernel's position string, as the editor and "Analyse from here" write
      // it), both sides moved by hand, the Go bot's own search in a worker.
      const [
        { goPlayablePosition, mountGoReview },
        { makeGoTreeAdapter },
        { goPosition, parseGoPosition },
      ] = await Promise.all([
        import('./review/go-review.js'),
        import('./review/go-tree-adapter.js'),
        import('@mistboard/game'),
      ]);
      const parsed = fenParam ? parseGoPosition(fenParam) : null;
      // A position both players passed in opens ready to play on.
      const start = parsed?.ok ? goPlayablePosition(parsed.state) : undefined;
      const codec = makeGoTreeAdapter(start);
      const rootTruth = codec.initialTruth();
      const title = t('analysis.pageTitle', { variant: variantDisplayLabel(id) });
      return mountGoReview(root, {
        ...base,
        analysisBoard: true,
        title,
        ariaLabel: title,
        boardAriaLabel: t('live.goBoard'),
        summary: summaryFor(start !== undefined),
        root: start ? { truth: start, fen: goPosition(start) } : undefined,
        moves: movesFromParam(movesParam, codec, rootTruth),
        importPanel: makeImportPanel(id, codec, rootTruth, navigate),
        onLineChange: syncLineToUrl(codec),
        boardEditorHref: (truth) => editorHref(id, goPosition(goPlayablePosition(truth))),
      });
    }
    case 'banqi': {
      // The board SVG's fills live in a page-level installed <style>, not the
      // imported CSS files — without the installer the board renders black.
      // Same contract as the postgame pages (banqi/jieqi/fortress below).
      const [
        { mountBanqiReview },
        { makeBanqiTreeAdapter },
        { banqiStateToDealtFen, createBanqiDeal, createInitialBanqiState, parseBanqiFen },
        { installBanqiBoardStyles },
      ] = await Promise.all([
        import('./review/banqi-review.js'),
        import('./review/banqi-tree-adapter.js'),
        import('@mistboard/game'),
        import('./live-banqi-render.js'),
      ]);
      installBanqiBoardStyles();
      const start = () => createInitialBanqiState(ANALYSIS_GAME_ID, createBanqiDeal(Math.random));
      const codec = makeBanqiTreeAdapter(ANALYSIS_GAME_ID, null);
      return mountDealtAnalysis({
        root,
        fenParam,
        movesParam,
        seeded: seedRoot(
          fenParam,
          (fen) => parseBanqiFen(fen, { gameId: ANALYSIS_GAME_ID, rng: Math.random }),
          start,
        ),
        start,
        dealtFen: banqiStateToDealtFen,
        nav: buildNav,
        mount: ({ truth, custom, error, movesParam: moves }, shuffleDeal) =>
          mountBanqiReview(root, ANALYSIS_GAME_ID, null, {
            ...base,
            summary: summaryFor(custom),
            root: { truth, fen: banqiStateToDealtFen(truth) },
            moves: movesFromParam(moves, codec, truth),
            importPanel: {
              ...dealtImportPanel(id, codec, truth, error, banqiStateToDealtFen, navigate),
              shuffleDeal,
            },
            onLineChange: syncLineToUrl(codec),
            // The free board only: its deal is the author's own, so the editor
            // link carries it (the six-field form, #1308). No real game's review
            // sets this hook.
            boardEditorHref: (node) => editorHref(id, banqiStateToDealtFen(node)),
            newDeal,
          }),
      });
    }
    case 'three-kingdoms-banqi': {
      // Banqi's contract (styles installer, dealt fen pinned, New deal, the
      // Board editor with the deal, #1308), with the in-browser
      // MistyThreeKingdomsBanqi fed the public engine FEN only (the
      // presentation's engine block). The tree is rooted at a deal minted here
      // or a fen from the URL; nothing is read from any game.
      const [
        { mountThreeKingdomsBanqiReview },
        { makeThreeKingdomsBanqiTreeAdapter },
        {
          createInitialThreeKingdomsBanqiState,
          parseThreeKingdomsBanqiFen,
          threeKingdomsBanqiStateToDealtFen,
        },
        { installBanqiBoardStyles },
      ] = await Promise.all([
        import('./review/three-kingdoms-banqi-review.js'),
        import('./review/three-kingdoms-banqi-tree-adapter.js'),
        import('@mistboard/game'),
        import('./live-banqi-render.js'),
      ]);
      installBanqiBoardStyles();
      const start = () => createInitialThreeKingdomsBanqiState(ANALYSIS_GAME_ID, Math.random);
      const codec = makeThreeKingdomsBanqiTreeAdapter();
      return mountDealtAnalysis({
        root,
        fenParam,
        movesParam,
        seeded: seedRoot(
          fenParam,
          (fen) => parseThreeKingdomsBanqiFen(fen, { gameId: ANALYSIS_GAME_ID, rng: Math.random }),
          start,
        ),
        start,
        dealtFen: threeKingdomsBanqiStateToDealtFen,
        nav: buildNav,
        mount: ({ truth, custom, error, movesParam: moves }, shuffleDeal) =>
          mountThreeKingdomsBanqiReview(root, {
            ...base,
            summary: summaryFor(custom),
            root: { truth, fen: threeKingdomsBanqiStateToDealtFen(truth) },
            moves: movesFromParam(moves, codec, truth),
            importPanel: {
              ...dealtImportPanel(
                id,
                codec,
                truth,
                error,
                threeKingdomsBanqiStateToDealtFen,
                navigate,
              ),
              shuffleDeal,
            },
            onLineChange: syncLineToUrl(codec),
            // The free board only, as banqi's: the six-field form.
            boardEditorHref: (node) => editorHref(id, threeKingdomsBanqiStateToDealtFen(node)),
            newDeal,
          }),
      });
    }
    case 'ffq-banqi': {
      // Three Kingdoms' contract (styles installer, dealt fen pinned, Shuffle,
      // New deal). The tree is rooted at
      // a deal minted here or a fen from the URL; nothing is read from any game.
      // The URL carries the twelve-field dealt fen; the FEN box shows the
      // eleven public fields.
      const [
        { mountFFQBanqiAnalysisReview },
        { makeFFQBanqiAnalysisTreeAdapter },
        {
          createInitialFFQBanqiState,
          FFQ_BANQI_FACE_UP_SQUARES,
          ffqBanqiStateToDealtFen,
          ffqBanqiStateToFen,
          parseFFQBanqiFen,
        },
        { installBanqiBoardStyles },
      ] = await Promise.all([
        import('./review/ffq-banqi-review.js'),
        import('./review/ffq-banqi-analysis-tree-adapter.js'),
        import('@mistboard/game'),
        import('./live-banqi-render.js'),
      ]);
      installBanqiBoardStyles();
      const start = () => createInitialFFQBanqiState(ANALYSIS_GAME_ID, Math.random);
      const parse = (fen: string) =>
        parseFFQBanqiFen(fen, { gameId: ANALYSIS_GAME_ID, rng: Math.random });
      // Not a start-fen variant (no study chapter starts from a Fanfanqi
      // position), so the import box reads its own grammar: a dealt paste keeps
      // its deal, a public one is sampled on load and then pinned.
      const normalize = (fen: string) => {
        const parsed = parse(fen);
        if (!parsed.ok) return parsed;
        return {
          ok: true as const,
          fen: parsed.sampled
            ? ffqBanqiStateToFen(parsed.state)
            : ffqBanqiStateToDealtFen(parsed.state),
        };
      };
      const codec = makeFFQBanqiAnalysisTreeAdapter();
      return mountDealtAnalysis({
        root,
        fenParam,
        movesParam,
        seeded: seedRoot(fenParam, parse, start),
        start,
        dealtFen: ffqBanqiStateToDealtFen,
        // The start deals four tiles face up, so no two starts share a public
        // position: a full start is one where nothing has happened (ply 0, no
        // captures, only the dealt four face up). Reshuffle keeps those four
        // and draws the covered tiles from the pool again.
        reshuffle: {
          offered: (truth) =>
            truth.ply === 0 &&
            truth.captures.length === 0 &&
            truth.board.every(
              (piece, index) =>
                piece !== null &&
                piece.faceDown !== (FFQ_BANQI_FACE_UP_SQUARES as readonly number[]).includes(index),
            ),
          redeal: (truth) => {
            const sampled = parse(ffqBanqiStateToFen(truth));
            if (!sampled.ok) throw new Error(`ffq banqi: reshuffle failed: ${sampled.error}`);
            return sampled.state;
          },
        },
        nav: buildNav,
        mount: ({ truth, custom, error, movesParam: moves }, shuffleDeal) =>
          mountFFQBanqiAnalysisReview(root, {
            ...base,
            summary: summaryFor(custom),
            root: { truth, fen: ffqBanqiStateToDealtFen(truth) },
            moves: movesFromParam(moves, codec, truth),
            importPanel: {
              ...dealtImportPanel(
                id,
                codec,
                truth,
                error,
                ffqBanqiStateToDealtFen,
                navigate,
                normalize,
              ),
              shuffleDeal,
            },
            onLineChange: syncLineToUrl(codec),
            newDeal,
            boardEditorHref: (node) => editorHref(id, ffqBanqiStateToDealtFen(node)),
          }),
      });
    }
    case 'jungle': {
      const [
        { mountJungleReview },
        { jungleTreeAdapter },
        { jungleStateToEngineFen, parseJungleFen },
      ] = await Promise.all([
        import('./review/jungle-review.js'),
        import('./review/jungle-tree-adapter.js'),
        import('@mistboard/game'),
      ]);
      const parsed = fenParam ? parseJungleFen(fenParam, ANALYSIS_GAME_ID) : null;
      const rootTruth = parsed?.ok ? parsed.state : jungleTreeAdapter.initialTruth();
      return mountJungleReview(root, {
        ...base,
        summary: summaryFor(parsed?.ok === true),
        root: parsed?.ok
          ? { truth: parsed.state, fen: jungleStateToEngineFen(parsed.state) }
          : undefined,
        moves: movesFromParam(movesParam, jungleTreeAdapter, rootTruth),
        importPanel: makeImportPanel(id, jungleTreeAdapter, rootTruth, navigate),
        onLineChange: syncLineToUrl(jungleTreeAdapter),
        boardEditorHref: (node) => editorHref(id, jungleStateToEngineFen(node)),
      });
    }
    case 'jungle-flip': {
      const [
        { mountJungleFlipReview },
        { makeJungleFlipTreeAdapter },
        {
          createInitialJungleFlipState,
          createJungleFlipDeal,
          jungleFlipStateToDealtFen,
          parseJungleFlipFen,
        },
      ] = await Promise.all([
        import('./review/jungle-flip-review.js'),
        import('./review/jungle-flip-tree-adapter.js'),
        import('@mistboard/game'),
      ]);
      const start = () =>
        createInitialJungleFlipState(ANALYSIS_GAME_ID, createJungleFlipDeal(Math.random));
      const codec = makeJungleFlipTreeAdapter(ANALYSIS_GAME_ID, null);
      return mountDealtAnalysis({
        root,
        fenParam,
        movesParam,
        seeded: seedRoot(
          fenParam,
          (fen) => parseJungleFlipFen(fen, { gameId: ANALYSIS_GAME_ID, rng: Math.random }),
          start,
        ),
        start,
        dealtFen: jungleFlipStateToDealtFen,
        nav: buildNav,
        mount: ({ truth, custom, error, movesParam: moves }, shuffleDeal) =>
          mountJungleFlipReview(root, ANALYSIS_GAME_ID, null, {
            ...base,
            summary: summaryFor(custom),
            root: { truth, fen: jungleFlipStateToDealtFen(truth) },
            moves: movesFromParam(moves, codec, truth),
            importPanel: {
              ...dealtImportPanel(id, codec, truth, error, jungleFlipStateToDealtFen, navigate),
              shuffleDeal,
            },
            onLineChange: syncLineToUrl(codec),
            boardEditorHref: (node) => editorHref(id, jungleFlipStateToDealtFen(node)),
            newDeal,
          }),
      });
    }
    case 'fortress-xiangqi': {
      const [
        { mountFortressXiangqiReview },
        { fortressXiangqiTreeAdapter },
        { fortressXiangqiEngineFen, parseFortressXiangqiFen },
        { installFortressXiangqiBoardStyles },
      ] = await Promise.all([
        import('./review/fortress-xiangqi-review.js'),
        import('./review/fortress-xiangqi-tree-adapter.js'),
        import('@mistboard/game'),
        import('./fortress-xiangqi-render.js'),
      ]);
      installFortressXiangqiBoardStyles();
      const parsed = fenParam ? parseFortressXiangqiFen(fenParam) : null;
      const rootTruth = parsed?.ok ? parsed.state : fortressXiangqiTreeAdapter.initialTruth();
      return mountFortressXiangqiReview(root, {
        ...base,
        summary: summaryFor(parsed?.ok === true),
        root: parsed?.ok
          ? { truth: parsed.state, fen: fortressXiangqiEngineFen(parsed.state) }
          : undefined,
        moves: movesFromParam(movesParam, fortressXiangqiTreeAdapter, rootTruth),
        importPanel: makeImportPanel(id, fortressXiangqiTreeAdapter, rootTruth, navigate),
        onLineChange: syncLineToUrl(fortressXiangqiTreeAdapter),
        boardEditorHref: (node) => editorHref(id, fortressXiangqiEngineFen(node)),
      });
    }
    case 'jieqi': {
      const [
        { mountJieqiReview },
        { makeJieqiTreeAdapter },
        {
          createInitialJieqiState,
          createJieqiDeal,
          JIEQI_ADJUDICATION_RULE,
          jieqiStateToDealtFen,
          parseJieqiFen,
        },
        { installJieqiBoardStyles },
      ] = await Promise.all([
        import('./review/jieqi-review.js'),
        import('./review/jieqi-tree-adapter.js'),
        import('@mistboard/game'),
        import('./live-jieqi-render.js'),
      ]);
      installJieqiBoardStyles();
      const start = () => createInitialJieqiState(ANALYSIS_GAME_ID, createJieqiDeal(Math.random));
      const codec = makeJieqiTreeAdapter(ANALYSIS_GAME_ID, null);
      return mountDealtAnalysis({
        root,
        shuffleHint: t('analysis.shuffleDealHintJieqi'),
        fenParam,
        movesParam,
        seeded: seedRoot(
          fenParam,
          (fen) => parseJieqiFen(fen, { gameId: ANALYSIS_GAME_ID, rng: Math.random }),
          start,
        ),
        start,
        dealtFen: jieqiStateToDealtFen,
        nav: buildNav,
        mount: ({ truth, custom, error, movesParam: moves }, shuffleDeal) =>
          mountJieqiReview(root, ANALYSIS_GAME_ID, null, {
            ...base,
            // FEN compositions keep their local rules; only engine analysis opts
            // into the current rule without a persisted game's stamp or history.
            engineRule: JIEQI_ADJUDICATION_RULE,
            summary: summaryFor(custom),
            root: { truth, fen: jieqiStateToDealtFen(truth) },
            moves: movesFromParam(moves, codec, truth),
            importPanel: {
              ...dealtImportPanel(id, codec, truth, error, jieqiStateToDealtFen, navigate),
              shuffleDeal,
            },
            onLineChange: syncLineToUrl(codec),
            boardEditorHref: (node) => editorHref(id, jieqiStateToDealtFen(node)),
            newDeal,
          }),
      });
    }
    case 'dark-xiangqi': {
      const [
        { mountDarkXiangqiReview },
        { darkXiangqiTreeAdapter },
        { parseStandardXiangqiFen, standardXiangqiFen },
      ] = await Promise.all([
        import('./review/dark-xiangqi-review.js'),
        import('./review/dark-xiangqi-tree-adapter.js'),
        import('@mistboard/game'),
      ]);
      // Fog relaxes the legality bar: a general may stand en prise, because the
      // side that left it there could not see the threat (same as the study
      // dispatch in review/study-review.ts).
      const parsed = fenParam
        ? parseStandardXiangqiFen(fenParam, ANALYSIS_GAME_ID, { allowExposedGeneral: true })
        : null;
      const rootTruth = parsed?.ok ? parsed.state : darkXiangqiTreeAdapter.initialTruth();
      return mountDarkXiangqiReview(root, {
        ...base,
        summary: summaryFor(parsed?.ok === true),
        root: parsed?.ok
          ? { truth: parsed.state, fen: standardXiangqiFen(parsed.state) }
          : undefined,
        moves: movesFromParam(movesParam, darkXiangqiTreeAdapter, rootTruth),
        importPanel: makeImportPanel(id, darkXiangqiTreeAdapter, rootTruth, navigate),
        onLineChange: syncLineToUrl(darkXiangqiTreeAdapter),
        boardEditorHref: (node) => editorHref(id, standardXiangqiFen(node)),
      });
    }
    case 'dark-chess': {
      const [
        { mountDarkChessReview },
        { darkChessTreeAdapter },
        { darkChessFen, parseDarkChessFen },
      ] = await Promise.all([
        import('./review/dark-chess-review.js'),
        import('./review/dark-chess-tree-adapter.js'),
        import('@mistboard/game'),
      ]);
      const parsed = fenParam ? parseDarkChessFen(fenParam, ANALYSIS_GAME_ID) : null;
      const rootTruth = parsed?.ok ? parsed.state : darkChessTreeAdapter.initialTruth();
      return mountDarkChessReview(root, {
        ...base,
        summary: summaryFor(parsed?.ok === true),
        root: parsed?.ok ? { truth: parsed.state, fen: darkChessFen(parsed.state) } : undefined,
        moves: movesFromParam(movesParam, darkChessTreeAdapter, rootTruth),
        importPanel: makeImportPanel(id, darkChessTreeAdapter, rootTruth, navigate),
        onLineChange: syncLineToUrl(darkChessTreeAdapter),
        boardEditorHref: (node) => editorHref(id, darkChessFen(node)),
      });
    }
    case 'duck-xiangqi': {
      // This board had NO "Board editor" hand-off until 2026-09-10: the duck is
      // not a piece, so the editor's model had nowhere to keep it and there was
      // no /editor/duck-xiangqi route. The model now carries the duck in its own
      // field (editor/editor-model.ts), so the hand-off is the ordinary one, and
      // it carries the SEVEN-field FEN: the seventh field is the duck, and an
      // editor link that dropped it would open a different position.
      const [
        { mountDuckXiangqiReview },
        { duckXiangqiTreeAdapter },
        { duckXiangqiFen, parseDuckXiangqiFen },
      ] = await Promise.all([
        import('./review/duck-xiangqi-review.js'),
        import('./review/duck-xiangqi-tree-adapter.js'),
        import('@mistboard/game'),
      ]);
      // The seventh FEN field carries the duck, so a pasted position keeps it;
      // a six-field paste reads as "the duck is not on the board yet".
      const parsed = fenParam ? parseDuckXiangqiFen(fenParam, ANALYSIS_GAME_ID) : null;
      const rootTruth = parsed?.ok ? parsed.state : duckXiangqiTreeAdapter.initialTruth();
      return mountDuckXiangqiReview(root, {
        ...base,
        summary: summaryFor(parsed?.ok === true),
        root: parsed?.ok ? { truth: parsed.state, fen: duckXiangqiFen(parsed.state) } : undefined,
        moves: movesFromParam(movesParam, duckXiangqiTreeAdapter, rootTruth),
        importPanel: makeImportPanel(id, duckXiangqiTreeAdapter, rootTruth, navigate),
        onLineChange: syncLineToUrl(duckXiangqiTreeAdapter),
        boardEditorHref: (node) => editorHref(id, duckXiangqiFen(node)),
      });
    }
    case 'atomic-xiangqi': {
      // The standard xiangqi FEN grammar (the kernel writes and reads the same
      // spelling), so the editor hand-off is the ordinary one.
      const [
        { mountAtomicXiangqiReview },
        { atomicXiangqiTreeAdapter },
        { atomicXiangqiFen, atomicXiangqiStateFromFen },
      ] = await Promise.all([
        import('./review/atomic-xiangqi-review.js'),
        import('./review/atomic-xiangqi-tree-adapter.js'),
        import('@mistboard/game'),
      ]);
      const parsed = fenParam ? atomicXiangqiStateFromFen(fenParam, ANALYSIS_GAME_ID) : null;
      const rootTruth = parsed ?? atomicXiangqiTreeAdapter.initialTruth();
      return mountAtomicXiangqiReview(root, {
        ...base,
        summary: summaryFor(parsed !== null),
        root: parsed ? { truth: parsed, fen: atomicXiangqiFen(parsed) } : undefined,
        moves: movesFromParam(movesParam, atomicXiangqiTreeAdapter, rootTruth),
        importPanel: makeImportPanel(id, atomicXiangqiTreeAdapter, rootTruth, navigate),
        onLineChange: syncLineToUrl(atomicXiangqiTreeAdapter),
        boardEditorHref: (node) => editorHref(id, atomicXiangqiFen(node)),
      });
    }
    case 'crazyhouse-xiangqi': {
      // Fairy-Stockfish's crazyhousexiangqi FEN, pocket in brackets, so a
      // pasted position keeps its hands. The editor has no hands (it writes an
      // empty pocket), so the hand-off carries the board and the turn.
      const [
        { mountCrazyhouseXiangqiReview },
        { crazyhouseXiangqiTreeAdapter },
        { crazyhouseXiangqiFen, parseCrazyhouseXiangqiFen },
      ] = await Promise.all([
        import('./review/crazyhouse-xiangqi-review.js'),
        import('./review/crazyhouse-xiangqi-tree-adapter.js'),
        import('@mistboard/game'),
      ]);
      const parsed = fenParam ? parseCrazyhouseXiangqiFen(fenParam, ANALYSIS_GAME_ID) : null;
      const rootTruth = parsed?.ok ? parsed.state : crazyhouseXiangqiTreeAdapter.initialTruth();
      return mountCrazyhouseXiangqiReview(root, {
        ...base,
        summary: summaryFor(parsed?.ok === true),
        root: parsed?.ok
          ? { truth: parsed.state, fen: crazyhouseXiangqiFen(parsed.state) }
          : undefined,
        moves: movesFromParam(movesParam, crazyhouseXiangqiTreeAdapter, rootTruth),
        importPanel: makeImportPanel(id, crazyhouseXiangqiTreeAdapter, rootTruth, navigate),
        onLineChange: syncLineToUrl(crazyhouseXiangqiTreeAdapter),
        boardEditorHref: (node) => editorHref(id, crazyhouseXiangqiFen(node)),
      });
    }
    case 'xiangqi-mahjong': {
      // One hand, both seats the reader's, from a fresh deal (slice 1: no deal
      // or moves in the link, no import panel). "New deal" reloads the bare
      // route and is offered only before the first move.
      const [
        { mountXmjAnalysisReview },
        { XMJ_TAI_TABLE, xmjAnalysisDeal, xmjHandToText, xmjShuffle },
      ] = await Promise.all([
        import('./review/xiangqi-mahjong-analysis-review.js'),
        import('@mistboard/game'),
      ]);
      const deal = xmjAnalysisDeal(
        xmjShuffle(Math.random),
        Math.random() < 0.5 ? 0 : 1,
        XMJ_TAI_TABLE,
      );
      if (!deal) throw new Error('xiangqi mahjong analysis: the shuffle is not a full wall');
      return mountXmjAnalysisReview(
        root,
        {
          ...base,
          summary: summaryFor(false),
          root: { truth: deal, fen: xmjHandToText(deal) },
          moves: [],
        },
        { onNewDeal: newDeal },
      );
    }
    default: {
      // Fail-closed: a new catalog member must get its own case, never another
      // variant's board.
      const exhaustive: never = id;
      throw new Error(`unsupported analysis variant: ${String(exhaustive)}`);
    }
  }
}
