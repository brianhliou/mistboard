// The review board's local-engine widget (fills mountReviewLayout's `enginePanel`
// slot). Owns a ceval handle, a lichess-style head (on/off switch, headline eval,
// engine name + status), and up to MultiPV principal-variation lines. Position is
// pushed in via setPosition() from the postgame's ply navigation; scores are
// normalised to the first ink's POV (Red, or Black in Gomoku), regardless of turn.
// Before a flip game binds ink ownership, the same seat is labelled P1 instead.
import { track } from '../../analytics.js';
import { t } from '../../i18n/catalog.js';
import { menuGlyphMarkup } from '../../menu-glyph.js';
import {
  type CevalEffort,
  type CevalEngineLabel,
  type CevalHandle,
  type CevalLine,
  type CevalLoadProgress,
  type CevalRequest,
  type CevalUpdate,
  type CevalVariant,
  cevalEngineName,
  cevalEngineUrl,
  cevalSupported,
  cevalSupportsInfinite,
  createCeval,
  searchMsForEffort,
} from './ceval.js';
import '../../seat-disc-ink.css';
import './engine-panel.css';
import {
  readEngineSearchMs,
  readEngineSetting,
  writeEngineSearchMs,
  writeEngineSetting,
} from './engine-settings-pref.js';
import { engineUnsupportedCopy } from './engine-unsupported-copy.js';
import type { EvalBar } from './eval-bar.js';
import {
  formatChineseCheckersEval,
  formatEval,
  formatGoEval,
  formatMistyEval,
} from './eval-format.js';
import { formatGomokuEval } from './gomoku-eval-format.js';
import { usesMistyScoreScale } from './misty-ceval.js';
import { rapfiCevalPosition } from './rapfi-ceval.js';

export interface EnginePanel {
  el: HTMLElement;
  /** Push the current position. Without `initialFen` the moves replay from the
   *  standard start position; pass `initialFen` to analyse a mid-game base
   *  position (e.g. a puzzle) with `movesUci` applied on top. `searchable`
   *  is false for a terminal position whose engine has no move to search.
   *  `noProgressLimit` is the game's no-progress draw limit, for engines that score it.
   *  `jieqiRule` selects the public Jieqi rule; omit for standalone analysis.
   *  `terminalWinner` names the side that has won a position whose side to move
   *  has no legal move (on the panel's score axis, Red first): the bar fills for
   *  it as a forced mate would, since no engine searches a finished position.
   *  `ply` is the position's ply as the move list counts it (0 = nothing
   *  played); given, the lines are numbered from it like the move list
   *  ("3. X Y 4. Z", "3... Y 4. Z"), whatever formats the moves (#1278). */
  setPosition(
    movesUci: string[],
    initialFen?: string,
    searchable?: boolean,
    noProgressLimit?: number,
    jieqiRule?: CevalRequest['jieqiRule'],
    terminalWinner?: Side | null,
    ply?: number,
  ): void;
  /** Drive the best-move arrow setting (the board menu's row, the `a`
   *  shortcut). Fires onShowArrowsChange when it changes. */
  setShowArrows(next: boolean): void;
  /** Switch the engine on or off from outside the head (retro mode needs a
   *  search to grade a try). Fires onToggle like a click would; a no-op when
   *  the engine is unsupported in this browser or already in that state. */
  setOn(next: boolean): void;
  /** Search another position once with the panel's own settings and return its
   *  best line, painting nothing. For when the panel's search is over: it shares
   *  the engine, so a new position on the panel cuts it off (null). */
  readLine?(input: EnginePanelEval['input']): Promise<CevalLine | null>;
  /** Switch threat mode (#1284) as the head's Threat button does (the `x`
   *  shortcut): on also switches the engine on. A no-op where the position has
   *  no threat to show or the side to move is in check. */
  toggleThreat?(): void;
  /** Whether this browser can run the local engine at all (#276). When false
   *  the panel's `el` is hidden: there is no engine row to show. */
  supported: boolean;
  dispose(): void;
}

export interface EnginePanelOptions {
  /** Whether this variant's board can paint engine action indicators. Defaults true for
   *  direct consumers; generic review surfaces pass their explicit capability. */
  arrowsSupported?: boolean;
  variant: CevalVariant;
  /** Lines to show before the reader picks a number (a stored choice wins). */
  multiPv?: number;
  /** Starting search depth, read as the search time its effort became
   *  (searchMsForEffort); a stored search time wins. */
  maxDepth?: number;
  /** Prettify a PV move for display; defaults to the raw engine UCI. */
  formatPvMove?: (uci: string) => string;
  /** Format a whole PV from the analysed position, in the reader's notation
   *  (#1278). Returning a line also numbers it ("12. X Y 13. Z"), from the
   *  position's `ply` when setPosition was given one and from the line's own
   *  startPly otherwise; returning null, or omitting the hook, falls back to
   *  formatPvMove per move, numbered from `ply` when there is one. */
  formatPvLine?: (pvUci: readonly string[], position: EnginePvPosition) => EnginePvLine | null;
  /** A window event after which the lines are re-rendered in place (the
   *  reader changed notation). */
  relabelEvent?: string;
  /** Optional on-board eval bar to drive in lockstep with the panel. */
  evalBar?: EvalBar;
  /** Fires with the latest MultiPV lines on every engine update, and with null
   *  whenever the output clears — toggle off, or a position change before new
   *  results arrive. Drives the on-board PV arrows. */
  onLines?: (lines: CevalLine[] | null, meta?: EngineLinesMeta) => void;
  /** Fires when the engine fails to load or a search dies: the position on
   *  screen gets no (more) lines from it. */
  onFailed?: () => void;
  /** Threat mode (#1284): what the other side would play if it were its turn.
   *  Asked on every setPosition, for the position just set: the same position
   *  with the side to move switched, `{ inCheck: true }` when the side to move
   *  is in check (the button stays, disabled, and says why), or null where the
   *  surface has no threat mode (no button). Omit for no threat mode at all. */
  threat?: () => EngineThreat | null;
  /** Fires with the best line's score on every engine update (#1281), on the
   *  panel's score axis and with the request it answers, so the owner can keep
   *  the deepest result per position. Not fired while the panel scores from the
   *  first player's seat (a flip game before its colours are bound). */
  onEval?: (result: EnginePanelEval) => void;
  /** Initial state of the best-move arrow setting. The OWNER renders the
   *  control (the board menu's row) and decides what it gates (the review
   *  surface also hides its whole-game best-move arrow). */
  showArrows?: boolean;
  /** Fires when the toggle changes, by click or via setShowArrows(). */
  onShowArrowsChange?: (enabled: boolean) => void;
  /** Fires when the local engine is switched on or off. The review surface pairs
   *  its whole-game analysis arrow WITH the local engine: the server's best-move
   *  arrow shows only while the engine is on, so a board with the engine off
   *  carries no derived ink at all. */
  onToggle?: (on: boolean) => void;
  /** How much of a line, from its first move, a click can play on the board
   *  (#1279). Asked only for lines painted for the position on screen. Omit,
   *  or omit onPlayPv, and every line stays plain text. */
  pvPlayable?: (pvUci: readonly string[]) => EnginePvPlayable;
  /** Play a line on the board: the moves from its first through the one clicked. */
  onPlayPv?: (pvUci: readonly string[]) => void;
  /** A mouse pointer rests on a playable move (#1286): the line from its first
   *  move through the hovered one, or null when it leaves. Only moves a click
   *  could play are ever passed, so a hidden-piece line never goes past the
   *  move that turns a piece up. Touch and pen pointers never fire it. */
  onPvHover?: (pvUci: readonly string[] | null) => void;
}

/** How the lines passed to onLines were searched. */
export interface EngineLinesMeta {
  /** Searched with the side to move switched (#1284): the other side's threat,
   *  never a line to play from the position on screen. */
  readonly threat: boolean;
  /** Nodes (visits, for KataGo) behind the lines so far. */
  readonly nodes: number;
  /** The search is over: these lines are its answer, and no more will come for
   *  this position unless the reader asks for a deeper one. */
  readonly final: boolean;
}

/** The threat search for a position (#1284): the engine FEN with the other
 *  side to move, or why there is none to run. */
export type EngineThreat = { readonly fen: string } | { readonly inCheck: true };

/** One update's best score, Red POV (Black in Gomoku), and what was searched. */
export interface EnginePanelEval {
  readonly depth: number;
  readonly cp: number | null;
  readonly mate: number | null;
  readonly input: {
    readonly movesUci: readonly string[];
    readonly initialFen?: string;
    readonly noProgressLimit?: number;
    readonly jieqiRule?: CevalRequest['jieqiRule'];
  };
}

/** The part of a line a click can play (#1279). */
export interface EnginePvPlayable {
  /** Moves from the line's start a click can play (0 = none). */
  readonly length: number;
  /** The last playable move turns a hidden piece face up, so the moves after
   *  it depend on a piece nobody has seen: they stay text, and say so. */
  readonly stopsAtReveal: boolean;
}

const NOT_PLAYABLE: EnginePvPlayable = { length: 0, stopsAtReveal: false };

/** The position a PV starts from: the request the panel sent the engine. */
export interface EnginePvPosition {
  readonly movesUci: readonly string[];
  readonly initialFen?: string;
  /** Its ply as the move list counts it, when the caller knows it. */
  readonly ply?: number;
}

/** A formatted PV: its moves, and the ply of the position it starts from
 *  (0 = the first side to move at move 1). Without a ply (from the line or
 *  from setPosition) the line is unnumbered: a surface whose move list numbers
 *  its own way leaves the line without numbers rather than disagree. */
export interface EnginePvLine {
  readonly startPly?: number;
  readonly moves: readonly string[];
}

/** Moves a collapsed row formats (it is clipped to one line anyway). */
const PV_MOVES_COLLAPSED = 8;
/** Moves an expanded row shows, wrapped. */
const PV_MOVES_EXPANDED = 16;

type Side = 'red' | 'black';
type ScorePerspective = 'bound' | 'first-player';

const DEBOUNCE_MS = 150;
/** Search time stops on the slider, in ms; `null` is unlimited (#1285). */
export const SEARCH_TIME_TICKS: readonly (number | null)[] = [
  1_000,
  2_000,
  3_000,
  5_000,
  8_000,
  12_000,
  20_000,
  30_000,
  60_000,
  null,
];
/** The search time a new reader starts on: the old Standard effort's band. */
const DEFAULT_SEARCH_MS = 5_000;
/** The server's encoding of an already-decided position (mate 0), which
 *  formatEval renders as '#' and the gauge fills completely. */
const DECIDED_CP = 30000;

// Switch-knob glyphs (✕ off / ✓ on), inline so the head renders without
// icon-font or asset dependencies. Lucide paths (MIT). The settings gear is a
// generated glyph (menu-glyph.ts).
const KNOB_OFF_ICON =
  '<svg class="engine-panel__knob-off" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>';
const KNOB_ON_ICON =
  '<svg class="engine-panel__knob-on" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';

export function createEnginePanel(opts: EnginePanelOptions): EnginePanel {
  const supported = cevalSupported(opts.variant);
  // A handle that picks its engine at run time (a flagged engine with a
  // fallback) renames the panel once it has loaded: syncEngineIdentity.
  let engineName = cevalEngineName(opts.variant);
  // Mutable so the settings popover can retune them live; each choice is kept
  // in this browser (engine-settings-pref.ts).
  let multiPv = clampLines(readEngineSetting('lines') ?? opts.multiPv ?? 3);
  const timeTicks = cevalSupportsInfinite(opts.variant)
    ? SEARCH_TIME_TICKS
    : SEARCH_TIME_TICKS.filter((ms) => ms !== null);
  let searchMs: number | null = nearestTick(timeTicks, initialSearchMs(opts.maxDepth));
  let showArrows = opts.showArrows ?? true;
  const formatMove = opts.formatPvMove ?? ((uci: string) => uci);
  // Rows the reader opened, by MultiPV rank; cleared when the position changes.
  const expandedRows = new Set<number>();
  // The last update painted, so a notation change or an expand toggle can
  // repaint it without waiting for the engine.
  let lastPainted: {
    update: CevalUpdate;
    side: Side;
    position: EnginePvPosition;
    serial: number;
    threat: boolean;
  } | null = null;
  // Bumped by every setPosition. Lines painted under an older serial stay on
  // screen until fresh ones stream in, but belong to a position the board has
  // left, so none of their moves can be played (#1279).
  let positionSerial = 0;
  // What a click can play of each line at this position, by its moves.
  const playableCache = new Map<string, EnginePvPlayable>();
  const linesPlayable = Boolean(opts.pvPlayable && opts.onPlayPv);
  // The playable move a mouse rests on (#1286), by its line and place in it,
  // so a repaint mid-search keeps the hover; and the line last sent for it.
  let hovered: { multipv: number; index: number } | null = null;
  let hoverSent: string | null = null;

  const el = document.createElement('section');
  el.className = 'engine-panel';
  el.dataset.engineSupported = supported ? 'true' : 'false';
  // Black moves first in both: the first seat's ink is Black's.
  if (opts.variant === 'gomoku' || opts.variant === 'go') {
    el.dataset.seatInkFamily = 'gomoku';
    if (opts.evalBar) opts.evalBar.el.dataset.seatInkFamily = 'gomoku';
  }

  // Lichess ceval head anatomy: [switch] [big eval] [name / status] … [gear].
  const head = document.createElement('div');
  head.className = 'engine-panel__head';
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'engine-panel__switch';
  toggle.setAttribute('role', 'switch');
  toggle.setAttribute('aria-checked', 'false');
  toggle.setAttribute('aria-label', t('engine.toggleLocal'));
  const knob = document.createElement('span');
  knob.className = 'engine-panel__switch-knob';
  knob.innerHTML = KNOB_OFF_ICON + KNOB_ON_ICON;
  toggle.append(knob);
  const evalLabel = document.createElement('strong');
  evalLabel.className = 'engine-panel__eval';
  evalLabel.textContent = '–';
  const id = document.createElement('div');
  id.className = 'engine-panel__id';
  const nameLabel = document.createElement('div');
  nameLabel.className = 'engine-panel__name';
  const engineUrl = cevalEngineUrl(opts.variant);
  let nameText: HTMLElement;
  if (engineUrl) {
    // Credit the engine where it works (Pikafish: its home page).
    const link = document.createElement('a');
    link.className = 'engine-panel__name-link';
    link.href = engineUrl;
    link.target = '_blank';
    link.rel = 'noreferrer noopener';
    nameText = link;
  } else {
    nameText = document.createElement('span');
  }
  nameText.classList.add('engine-panel__name-text');
  nameText.textContent = engineName;
  // What the engine evaluates with (#1282): "· NNUE 11 MB", "· Classical",
  // "· Search only". Filled from the handle once one exists.
  const engineDetail = document.createElement('span');
  engineDetail.className = 'engine-panel__name-detail';
  nameLabel.append(nameText, engineDetail);
  const sub = document.createElement('div');
  sub.className = 'engine-panel__sub';
  // The depth line's row: Go deeper sits before the text, as on Lichess.
  const subRow = document.createElement('div');
  subRow.className = 'engine-panel__sub-row';
  subRow.append(sub);
  id.append(nameLabel, subRow);
  const gear = document.createElement('button');
  gear.type = 'button';
  gear.className = 'engine-panel__gear';
  gear.setAttribute('aria-label', t('engine.settings'));
  gear.setAttribute('aria-expanded', 'false');
  gear.innerHTML = menuGlyphMarkup('gear', 16);
  // Go deeper (#1283): once a timed search finishes, carry on at this position
  // with no time limit. Hidden for an engine that cannot search unbounded.
  const deeperButton = document.createElement('button');
  deeperButton.type = 'button';
  deeperButton.className = 'engine-panel__deeper';
  deeperButton.textContent = '+';
  deeperButton.setAttribute('aria-label', t('engine.goDeeper'));
  deeperButton.title = t('engine.goDeeper');
  deeperButton.hidden = true;
  subRow.prepend(deeperButton);
  // Threat (#1284): search the position as if the other side were to move, to
  // show what it threatens. A target icon beside the gear, shown only where the
  // owner offers it.
  const threatButton = document.createElement('button');
  threatButton.type = 'button';
  threatButton.className = 'engine-panel__threat';
  threatButton.innerHTML = menuGlyphMarkup('target', 16);
  threatButton.setAttribute('aria-pressed', 'false');
  threatButton.setAttribute('aria-keyshortcuts', 'x');
  threatButton.hidden = true;
  // A thin bar along the head's bottom edge: how much of the search time a
  // timed search has used. Moved by engine reports only, never on its own.
  const progress = document.createElement('div');
  progress.className = 'engine-panel__progress';
  progress.setAttribute('aria-hidden', 'true');
  progress.hidden = true;
  const progressFill = document.createElement('span');
  progressFill.className = 'engine-panel__progress-fill';
  progress.append(progressFill);
  head.append(toggle, evalLabel, id, threatButton, gear, progress);

  // Settings dropdown (lichess ceval menu): labelled slider rows for MultiPV,
  // search time, and the threads and memory the engine can honour. Out of flow,
  // so it overlays the PV lines / move list below the head instead of pushing
  // them down. Retuning re-runs the current search if the engine is on. The
  // best-move arrow setting lives in the board menu (☰), as on lichess (#1285).
  const settings = document.createElement('div');
  settings.className = 'engine-panel__settings';
  settings.hidden = true;
  const multiPvRow = sliderRow(
    t('engine.multipleLines'),
    { min: 1, max: 5, step: 1, value: multiPv },
    (value) => `${value} / 5`,
    (value) => {
      multiPv = value;
      writeEngineSetting('lines', value);
      if (on) evaluateNow();
    },
  );
  const searchTimeRow = sliderRow(
    t('engine.searchTime'),
    { min: 0, max: timeTicks.length - 1, step: 1, value: timeTicks.indexOf(searchMs) },
    (value) => searchTimeLabel(tickAt(timeTicks, value)),
    (value) => {
      searchMs = tickAt(timeTicks, value);
      writeEngineSearchMs(searchMs);
      // A new limit ends a go-deeper run: the search starts again under it.
      goingDeeper = false;
      if (on) evaluateNow();
    },
  );
  searchTimeRow.dataset.engineSetting = 'searchTime';
  // Threads and Memory rows exist only once a handle says it honours them.
  let threadsRow: HTMLElement | null = null;
  let hashRow: HTMLElement | null = null;
  let threads: number | undefined;
  let hashMb: number | undefined;
  let resourceSettings: CevalHandle['settings'];
  settings.append(multiPvRow, searchTimeRow);
  gear.addEventListener('click', () => {
    // The rows for threads and memory come from the engine's handle, so make it
    // (no download: a handle loads on preload) before the menu first opens.
    if (settings.hidden) ensureHandle();
    settings.hidden = !settings.hidden;
    gear.setAttribute('aria-expanded', settings.hidden ? 'false' : 'true');
  });

  const lines = document.createElement('ol');
  lines.className = 'engine-panel__lines';
  if (linesPlayable && opts.onPvHover) {
    // Delegated, on the list that outlives every repaint (#1286). Gaps and
    // move numbers inside a line, and the gaps around and between rows, keep
    // the last hover, so the board does not blink between two moves or two
    // lines; anything else in the list (a score, a toggle) drops it.
    lines.addEventListener('pointerover', (event) => {
      if (event.pointerType !== 'mouse') return;
      const target = event.target instanceof Element ? event.target : null;
      const move = target?.closest<HTMLElement>('.engine-panel__pv-move');
      if (move?.classList.contains('engine-panel__pv-move--playable')) {
        const multipv = Number(move.closest<HTMLElement>('.engine-panel__line')?.dataset.multipv);
        const index = Number(move.dataset.pvIndex);
        setHover(Number.isFinite(multipv) && Number.isFinite(index) ? { multipv, index } : null);
      } else if (
        move ||
        !(
          target?.closest('.engine-panel__line-pv') ||
          target === lines ||
          target?.classList.contains('engine-panel__line')
        )
      ) {
        setHover(null);
      }
    });
    lines.addEventListener('pointerleave', () => setHover(null));
  }

  // Block wrapper so the absolutely-positioned settings dropdown anchors to the
  // head's bottom edge (as a direct flex child its static position would be the
  // panel's top, covering the head).
  const top = document.createElement('div');
  top.className = 'engine-panel__top';
  top.append(head, settings);
  el.append(top, lines);

  let handle: CevalHandle | null = null;
  let on = false;
  let currentMoves: string[] = [];
  let currentFen: string | undefined;
  let currentSearchable = true;
  let currentNoProgressLimit: number | undefined;
  let currentJieqiRule: CevalRequest['jieqiRule'];
  let currentTerminalWinner: Side | null = null;
  let currentPly: number | undefined;
  // Side to move at the base position: startpos is Red, but an initialFen (a
  // mid-game puzzle position) may hand the engine a Black-to-move base. Read it
  // from the FEN's turn token so the eval normalises scores to the right POV.
  // A '-' token is the unbound first-player seat in Banqi and Flip Jungle.
  let currentBaseSide: Side = 'red';
  let currentPerspective: ScorePerspective = 'bound';
  let debounceId: ReturnType<typeof setTimeout> | undefined;
  // Bumped by every new search and every stop, so a finished search reports
  // only while it is still the one on screen.
  let searchGeneration = 0;
  // Bumped only when the engine is switched on or off, so the download count
  // keeps updating while the reader steps through moves (a position change
  // bumps searchGeneration).
  let loadGeneration = 0;
  // The reader pressed Go deeper at this position: the search runs with no
  // limit until the position, the search time or the switch changes.
  let goingDeeper = false;
  // Threat mode (#1284): what the owner offers at this position, and whether
  // the reader has it on. Any position change switches it off.
  let threatOffer: EngineThreat | null = null;
  let threatOn = false;
  // The position threat mode was switched on for, so a repaint of the same
  // position (a relabel, a menu change) keeps it while a step away ends it.
  let positionKey = '';

  function threatFen(): string | null {
    return threatOn && threatOffer && 'fen' in threatOffer ? threatOffer.fen : null;
  }

  function syncThreatButton(): void {
    const inCheck = threatOffer !== null && 'inCheck' in threatOffer;
    threatButton.hidden = !supported || threatOffer === null;
    threatButton.disabled = inCheck;
    threatButton.setAttribute('aria-pressed', threatOn ? 'true' : 'false');
    threatButton.classList.toggle('engine-panel__threat--on', threatOn);
    // The reason sits on the control itself: a disabled button says why.
    const label = inCheck ? t('engine.threatInCheck') : t('engine.showThreat');
    threatButton.title = label;
    threatButton.setAttribute('aria-label', label);
    el.classList.toggle('engine-panel--threat', threatOn);
  }

  // An unlimited search that stopped on its own (MistyFFQ ends once more budget
  // would not change its answer): the status drops "analyzing".
  let searchEnded = false;

  function unlimited(): boolean {
    return searchMs === null || goingDeeper;
  }

  // Fraction of the limit used, or null to hide the bar (no timed search).
  function setProgress(fraction: number | null): void {
    progress.hidden = fraction === null;
    const clamped = Math.max(0, Math.min(1, fraction ?? 0));
    progressFill.style.width = `${Math.round(clamped * 1000) / 10}%`;
  }

  function setDeeperShown(shown: boolean): void {
    deeperButton.hidden = !shown;
  }

  function sideToMove(moves: string[]): Side {
    const flipped = moves.length % 2 === 1;
    if (!flipped) return currentBaseSide;
    return currentBaseSide === 'red' ? 'black' : 'red';
  }

  function syncToggle(): void {
    toggle.setAttribute('aria-checked', on ? 'true' : 'false');
    toggle.classList.toggle('engine-panel__switch--on', on);
    el.classList.toggle('engine-panel--on', on);
    // Off-state status line, lichess-style: where the engine would run.
    if (supported && !on) sub.textContent = t('engine.inLocalBrowser');
  }

  function clearOutput(): void {
    evalLabel.textContent = '–';
    evalLabel.removeAttribute('title');
    lines.replaceChildren();
    lastPainted = null;
    setHover(null);
    opts.evalBar?.reset();
    opts.onLines?.(null);
    setProgress(null);
    setDeeperShown(false);
  }

  // A position with no search to run. One with no legal move has a winner the
  // caller can name: fill the bar for it the way a forced mate does (the
  // server's mate-0 score, which reads '#'), rather than leaving it level and dim.
  function showGameOver(): void {
    clearOutput();
    sub.textContent = t('engine.gameOver');
    if (!currentTerminalWinner) {
      opts.evalBar?.setIdle(true);
      return;
    }
    const cp = currentTerminalWinner === 'red' ? DECIDED_CP : -DECIDED_CP;
    evalLabel.textContent = formatEval(cp, null);
    opts.evalBar?.setEval(cp, null);
    opts.evalBar?.setIdle(false);
  }

  function render(
    update: CevalUpdate,
    side: Side,
    position: EnginePvPosition,
    serial: number,
    threat: boolean,
  ): void {
    lastPainted = { update, side, position, serial, threat };
    const firstPlayer = currentPerspective === 'first-player';
    const best = update.lines[0];
    if (best) {
      const { cp, mate } = redPov(best, side);
      const display = formatScore(opts.variant, cp, mate);
      evalLabel.textContent = firstPlayer ? `P1 ${display}` : display;
      if (firstPlayer) evalLabel.title = t('engine.firstPlayerPerspective');
      else if (opts.variant === 'gomoku') evalLabel.title = formatGomokuEval(cp, mate);
      else evalLabel.removeAttribute('title');
      // A threat score is for a position nobody is in: the bar keeps the
      // real position's eval.
      if (!threat) opts.evalBar?.setEval(cp, mate, handle?.winK);
    }
    const status = update.depth
      ? `${t('engine.depth', { depth: update.depth })}${update.nps ? ` · ${formatKnps(update.nps)}` : ''}`
      : t('engine.thinking');
    const nodes =
      opts.variant === 'gomoku' && update.nodes
        ? ` · ${t('engine.nodes', { nodes: update.nodes })}`
        : '';
    const activeStatus =
      unlimited() && !searchEnded ? `${status}${nodes} · ${t('engine.analyzing')}` : status + nodes;
    sub.textContent = topFlipsTied(update.lines)
      ? `${activeStatus} · Top flips tied`
      : activeStatus;
    paintLines();
    opts.onLines?.(update.lines, { threat, nodes: update.nodes, final: searchEnded });
  }

  function paintLines(): void {
    if (!lastPainted) return;
    const { update, side, position, serial, threat } = lastPainted;
    // A threat line is the other side's move from a position that is not on
    // the board: nothing in it can be played from here.
    const live = serial === positionSerial && !threat;
    const firstPlayer = currentPerspective === 'first-player';
    lines.replaceChildren(
      ...update.lines.map((line) => {
        const expanded = expandedRows.has(line.multipv);
        const count = expanded ? PV_MOVES_EXPANDED : PV_MOVES_COLLAPSED;
        const shown = line.pvUci.slice(0, count);
        return renderLine(line, side, opts.variant, firstPlayer, {
          moves: formatPvMoves(shown, position),
          playable: live ? playableOf(shown) : NOT_PLAYABLE,
          onPlay: (index) => {
            // The board may have moved on since this row was painted.
            if (!live || serial !== positionSerial) return;
            if (index >= playableOf(shown).length) return;
            opts.onPlayPv?.(shown.slice(0, index + 1));
          },
          expanded,
          onToggle: () => {
            if (expandedRows.has(line.multipv)) expandedRows.delete(line.multipv);
            else expandedRows.add(line.multipv);
            paintLines();
          },
        });
      }),
    );
    // A deeper search rewrites the line under a resting pointer: follow it.
    syncHover();
  }

  function setHover(next: { multipv: number; index: number } | null): void {
    hovered = next;
    syncHover();
  }

  // Mark the hovered move and send its line, when it changed. Only a move a
  // click could play from the position on screen is sent (#1286).
  function syncHover(): void {
    if (!opts.onPvHover) return;
    let pv: readonly string[] | null = null;
    let index = -1;
    if (hovered && lastPainted && lastPainted.serial === positionSerial && !lastPainted.threat) {
      const line = lastPainted.update.lines.find((l) => l.multipv === hovered?.multipv);
      if (line) {
        const count = expandedRows.has(line.multipv) ? PV_MOVES_EXPANDED : PV_MOVES_COLLAPSED;
        const shown = line.pvUci.slice(0, count);
        if (hovered.index < playableOf(shown).length) {
          pv = shown.slice(0, hovered.index + 1);
          index = hovered.index;
        }
      }
    }
    for (const span of lines.querySelectorAll<HTMLElement>('.engine-panel__pv-move')) {
      const row = span.closest<HTMLElement>('.engine-panel__line');
      span.classList.toggle(
        'engine-panel__pv-move--hovered',
        pv !== null &&
          row?.dataset.multipv === String(hovered?.multipv) &&
          span.dataset.pvIndex === String(index),
      );
    }
    const key = pv ? pv.join(' ') : null;
    if (key === hoverSent) return;
    hoverSent = key;
    opts.onPvHover(pv);
  }

  // One numbering for every variant: the variant formats the moves (a whole
  // line, or move by move), and the move list's ply numbers them, so a line
  // reads like the rows of the move list beside it.
  function formatPvMoves(pvUci: readonly string[], position: EnginePvPosition): PvMoveText[] {
    const formatted = pvUci.length ? opts.formatPvLine?.(pvUci, position) : null;
    const moves = formatted?.moves ?? pvUci.map(formatMove);
    const startPly = position.ply ?? formatted?.startPly;
    return startPly === undefined
      ? moves.map((text) => ({ prefix: '', text }))
      : numberPvMoveTexts(moves, startPly);
  }

  // How much of a line (the moves on screen) a click can play from the
  // position on screen; the caller walks the rules, once per line per position.
  function playableOf(pvUci: readonly string[]): EnginePvPlayable {
    if (!linesPlayable || pvUci.length === 0) return NOT_PLAYABLE;
    const key = pvUci.join(' ');
    let playable = playableCache.get(key);
    if (!playable) {
      const asked = opts.pvPlayable?.(pvUci) ?? NOT_PLAYABLE;
      const length = Math.max(0, Math.min(pvUci.length, Math.trunc(asked.length) || 0));
      playable = { length, stopsAtReveal: asked.stopsAtReveal && length < pvUci.length };
      playableCache.set(key, playable);
    }
    return playable;
  }

  // The reader changed notation: repaint the lines on screen in the new one.
  function onRelabel(): void {
    if (on) paintLines();
  }
  if (opts.relabelEvent) window.addEventListener(opts.relabelEvent, onRelabel);

  // The engine a handle reports after loading: its name, and no "Multiple
  // lines" row for an engine that reports one line.
  function syncEngineIdentity(): void {
    if (!handle) return;
    if (handle.engineName && handle.engineName !== engineName) {
      engineName = handle.engineName;
      nameText.textContent = engineName;
    }
    syncEngineDetail();
    multiPvRow.hidden = handle.maxMultiPv === 1;
    syncResourceRows();
  }

  function ensureHandle(): CevalHandle | null {
    if (!supported) return null;
    if (!handle) {
      handle = createCeval(opts.variant);
      syncEngineDetail();
      syncResourceRows();
    }
    return handle;
  }

  // Threads and Memory rows for the engine answering (a fallback engine can
  // offer different ones), each starting on the stored choice or the
  // engine's default.
  function syncResourceRows(): void {
    const offer = handle?.settings;
    if (offer === resourceSettings) return;
    resourceSettings = offer;
    threadsRow?.remove();
    hashRow?.remove();
    threadsRow = null;
    hashRow = null;
    threads = undefined;
    hashMb = undefined;
    if (offer?.threads) {
      const { max } = offer.threads;
      threads = Math.min(max, Math.max(1, readEngineSetting('threads') ?? offer.threads.default));
      threadsRow = sliderRow(
        t('engine.threads'),
        { min: 1, max, step: 1, value: threads },
        (value) => `${value} / ${max}`,
        (value) => {
          threads = value;
          writeEngineSetting('threads', value);
          if (on) evaluateNow();
        },
      );
      threadsRow.dataset.engineSetting = 'threads';
      settings.append(threadsRow);
    }
    if (offer?.hashMb) {
      const options = offer.hashMb.options;
      const stored = readEngineSetting('hashMb') ?? offer.hashMb.default;
      const index = Math.max(0, options.filter((mb) => mb <= stored).length - 1);
      hashMb = options[index];
      hashRow = sliderRow(
        t('engine.memory'),
        { min: 0, max: options.length - 1, step: 1, value: index },
        (value) => `${options[value] ?? options[0]} MB`,
        (value) => {
          hashMb = options[value] ?? options[0];
          writeEngineSetting('hashMb', hashMb);
          if (on) evaluateNow();
        },
      );
      hashRow.dataset.engineSetting = 'memory';
      settings.append(hashRow);
    }
  }

  function syncEngineDetail(): void {
    const label = handle?.engineLabel;
    engineDetail.textContent = label ? ` · ${formatEngineLabel(label)}` : '';
  }

  function evaluateNow(): void {
    if (!on || !supported || !currentSearchable) return;
    ensureHandle();
    // Threat mode searches the position on screen, whole, with the other side
    // to move (#1284). Its lines number from that FEN, not the move list's ply,
    // and its score is never kept: it belongs to no position in the game.
    const flippedFen = threatFen();
    const threat = flippedFen !== null;
    const moves = threat ? [] : currentMoves;
    const fen = flippedFen ?? currentFen;
    const side: Side = threat
      ? flippedFen.split(' ')[1] === 'b'
        ? 'black'
        : 'red'
      : sideToMove(moves);
    const position: EnginePvPosition = {
      movesUci: moves,
      initialFen: fen,
      ...(currentPly !== undefined && !threat ? { ply: currentPly } : {}),
    };
    const generation = ++searchGeneration;
    const input: EnginePanelEval['input'] = {
      movesUci: moves,
      ...(fen !== undefined ? { initialFen: fen } : {}),
      ...(currentNoProgressLimit !== undefined ? { noProgressLimit: currentNoProgressLimit } : {}),
      ...(currentJieqiRule !== undefined ? { jieqiRule: currentJieqiRule } : {}),
    };
    const bound = currentPerspective !== 'first-player' && !threat;
    const serial = positionSerial;
    // The limit this search runs to: the search time, or none.
    const limitMs = unlimited() ? null : searchMs;
    const startedAt = Date.now();
    const reportProgress = (): void => {
      if (limitMs !== null) setProgress((Date.now() - startedAt) / limitMs);
    };
    sub.textContent = t('engine.loading');
    if (!threat) opts.evalBar?.setLoading();
    setDeeperShown(false);
    searchEnded = false;
    setProgress(limitMs === null ? null : 0);
    void handle!
      .evaluate({
        movesUci: moves,
        initialFen: fen,
        ...(currentNoProgressLimit !== undefined
          ? { noProgressLimit: currentNoProgressLimit }
          : {}),
        ...(currentJieqiRule !== undefined ? { jieqiRule: currentJieqiRule } : {}),
        multiPv,
        ...(limitMs === null ? { effort: 'infinite' as const } : { searchMs: limitMs }),
        ...(threads !== undefined ? { threads } : {}),
        ...(hashMb !== undefined ? { hashMb } : {}),
        onUpdate: (update) => {
          if (generation !== searchGeneration || !on) return;
          render(update, side, position, serial, threat);
          reportProgress();
          const best = update.lines[0];
          if (bound && best && opts.onEval) {
            const { cp, mate } = redPov(best, side);
            if (cp !== null || mate !== null) {
              opts.onEval({ depth: best.depth || update.depth, cp, mate, input });
            }
          }
        },
      })
      .then((final) => {
        syncEngineIdentity();
        // A search that finished with no line at all had no legal move to
        // search: the position is over, though the caller did not say so (a
        // variant without canEvaluatePosition, a mate the rules see only as
        // "no moves"). Say so instead of leaving "thinking…" up for good.
        if (generation !== searchGeneration || !on) return;
        if (final.lines.some((line) => line.pvUci.length > 0)) {
          // The timed search reached its limit (or ended sooner on its own).
          if (limitMs !== null) {
            setProgress(1);
            setDeeperShown(cevalSupportsInfinite(opts.variant));
            opts.onLines?.(final.lines, { threat, nodes: final.nodes, final: true });
          } else {
            // An unlimited search that came back is finished: stop saying it runs.
            searchEnded = true;
            if (lastPainted) {
              render(
                lastPainted.update,
                lastPainted.side,
                lastPainted.position,
                lastPainted.serial,
                lastPainted.threat,
              );
            }
          }
          return;
        }
        // The other side having no move is not this position's result.
        if (threat) {
          setProgress(null);
          return;
        }
        showGameOver();
      })
      .catch((err: unknown) => {
        if (generation !== searchGeneration || !on) return;
        reportEngineFailure('search', err);
        setProgress(null);
        sub.textContent = engineFailureText('engine.error', err);
        if (!threat) opts.onFailed?.();
      });
  }

  function goDeeper(): void {
    if (!on || !currentSearchable || unlimited() || !cevalSupportsInfinite(opts.variant)) return;
    goingDeeper = true;
    evaluateNow();
  }
  deeperButton.addEventListener('click', goDeeper);

  function setThreat(next: boolean): void {
    if (next && (!supported || !threatOffer || !('fen' in threatOffer))) return;
    if (threatOn === next && (!next || on)) return;
    threatOn = next;
    syncThreatButton();
    if (next && !on) {
      // Switching threat on starts the engine; its first search reads threatOn.
      turnOn();
      return;
    }
    if (!on) return;
    // The lines on screen answer the other question: drop them, and their
    // arrows, before the new search streams in.
    goingDeeper = false;
    searchGeneration += 1;
    handle?.stop();
    clearTimeout(debounceId);
    lines.replaceChildren();
    lastPainted = null;
    setHover(null);
    opts.onLines?.(null);
    if (currentSearchable) evaluateNow();
  }
  threatButton.addEventListener('click', () => setThreat(!threatOn));

  function setPosition(
    movesUci: string[],
    initialFen?: string,
    searchable: boolean = true,
    noProgressLimit?: number,
    jieqiRule?: CevalRequest['jieqiRule'],
    terminalWinner: Side | null = null,
    ply?: number,
  ): void {
    currentMoves = [...movesUci];
    currentPly = ply !== undefined && Number.isInteger(ply) && ply >= 0 ? ply : undefined;
    // Threat mode is for the position it was switched on at: any step away
    // ends it (#1284). The same position set again keeps it.
    const key = `${initialFen ?? ''}|${movesUci.join(' ')}`;
    if (key !== positionKey) threatOn = false;
    positionKey = key;
    threatOffer = opts.threat?.() ?? null;
    if (!threatOffer || !('fen' in threatOffer)) threatOn = false;
    syncThreatButton();
    // A new position starts every row collapsed again.
    expandedRows.clear();
    currentTerminalWinner = terminalWinner;
    currentFen = initialFen;
    currentNoProgressLimit = noProgressLimit;
    currentJieqiRule = jieqiRule;
    currentSearchable = searchable;
    // The shared score axis is the first seat: Black in Gomoku, Red in xiangqi.
    currentBaseSide =
      opts.variant === 'gomoku' && searchable
        ? rapfiCevalPosition({ initialFen, movesUci: [] }).turn === 2
          ? 'black'
          : 'red'
        : opts.variant === 'go'
          ? // A Go position names the side to move b or w; Black is the first seat.
            initialFen?.split(' ')[1] === 'w'
            ? 'black'
            : 'red'
          : initialFen?.split(' ')[1] === 'b'
            ? 'black'
            : 'red';
    currentPerspective = isUnboundFlipPosition(opts.variant, initialFen) ? 'first-player' : 'bound';
    opts.evalBar?.setNeutral(currentPerspective === 'first-player');
    // Lines still on screen were searched for the position just left: repaint
    // them as plain text so no click plays them from the wrong place.
    positionSerial += 1;
    playableCache.clear();
    // A hover belongs to the position it was made on: the next line under a
    // resting pointer waits for the pointer to move (#1286).
    hovered = null;
    if (linesPlayable && on) paintLines();
    else syncHover();
    // Go deeper belongs to the position it was pressed on.
    goingDeeper = false;
    setDeeperShown(false);
    setProgress(null);
    if (!on || !supported) return;
    searchGeneration += 1;
    handle?.stop();
    // The panel keeps its last PV text until fresh results stream in, but
    // on-board arrows for a position we already left would be misleading —
    // clear them immediately and let the next update redraw.
    opts.onLines?.(null);
    clearTimeout(debounceId);
    if (!currentSearchable) {
      searchGeneration += 1;
      handle?.stop();
      showGameOver();
      return;
    }
    opts.evalBar?.setIdle(false);
    debounceId = setTimeout(evaluateNow, DEBOUNCE_MS);
  }

  // One event per stage per panel: a crashed engine fails every later search
  // the same way, and stepping through a game must not send one per move. An
  // engine that died for good rejects the next load with the same error, which
  // is the same failure and not a second event.
  const reportedFailures = new Set<EngineFailureStage>();
  let lastReported: unknown = null;
  function reportEngineFailure(stage: EngineFailureStage, err: unknown): void {
    if (reportedFailures.has(stage) || (err && err === lastReported)) return;
    reportedFailures.add(stage);
    lastReported = err;
    track('engine_failed', {
      stage,
      variant: opts.variant,
      engine: handle?.engineName ?? engineName,
      ...engineFailureReason(err),
    });
  }

  function turnOn(): void {
    const engine = ensureHandle();
    if (!engine) return;
    on = true;
    opts.onToggle?.(true);
    syncToggle();
    if (!currentSearchable) {
      showGameOver();
      return;
    }
    opts.evalBar?.setIdle(false);
    sub.textContent = t('engine.loading');
    const generation = ++searchGeneration;
    const load = ++loadGeneration;
    void engine
      .preload((progress) => {
        // Pikafish's CC0 net is about 11 MB; the first open of a xiangqi board is a real
        // download, and a bare "loading…" for ten seconds reads as a hang. Keyed
        // to the load, not the search: stepping to another move mid-download
        // must not freeze the count.
        if (on && load === loadGeneration)
          sub.textContent = formatLoadProgress(handle?.engineName ?? engineName, progress);
      })
      .then(() => {
        syncEngineIdentity();
        if (!on || load !== loadGeneration) return;
        // A position change during the download already queued its search.
        if (generation === searchGeneration) evaluateNow();
      })
      .catch((err: unknown) => {
        reportEngineFailure('load', err);
        if (on && load === loadGeneration) {
          sub.textContent = engineFailureText('engine.unavailable', err);
          opts.onFailed?.();
        }
      });
  }

  function turnOff(): void {
    on = false;
    goingDeeper = false;
    threatOn = false;
    syncThreatButton();
    opts.onToggle?.(false);
    syncToggle();
    searchGeneration += 1;
    loadGeneration += 1;
    clearTimeout(debounceId);
    handle?.stop();
    clearOutput();
    opts.evalBar?.setIdle(true);
  }

  function onVisibilityChange(): void {
    if (!on || !unlimited()) return;
    if (document.hidden) {
      searchGeneration += 1;
      handle?.stop();
      setProgress(null);
      sub.textContent = t('engine.pausedInactive');
      return;
    }
    evaluateNow();
  }

  if (!supported) {
    toggle.disabled = true;
    // Hide the whole row where the engine cannot run (#576): a disabled switch
    // with an apology is a control the reader can never use. The copy below
    // stays on the hidden node for anyone inspecting why it is absent.
    el.hidden = true;
    // Do NOT promise a reload. The threaded engine needs cross-origin isolation,
    // which these routes request with COEP: require-corp (#276). Until
    // 2026-10-14 it was credentialless, which WebKit ignores, so no iPhone,
    // iPad or Safari page could isolate however often it reloaded; under
    // require-corp the browsers left here are ones too old to isolate at all
    // (iOS/Safari before 15.2), so name the requirement. Every iPhone/iPad
    // browser is WebKit, so the copy names the OS there, not Safari
    // (engine-unsupported-copy.ts).
    sub.textContent = engineUnsupportedCopy({
      userAgent: navigator.userAgent,
      maxTouchPoints: navigator.maxTouchPoints ?? 0,
    });
  } else {
    toggle.addEventListener('click', () => (on ? turnOff() : turnOn()));
  }
  syncToggle();
  syncThreatButton();
  clearOutput();
  // The panel starts engine-off; the eval bar reads inactive until turnOn.
  opts.evalBar?.setIdle(true);
  document.addEventListener('visibilitychange', onVisibilityChange);

  return {
    el,
    setPosition,
    setShowArrows(next: boolean) {
      if (opts.arrowsSupported === false) return;
      if (showArrows === next) return;
      showArrows = next;
      opts.onShowArrowsChange?.(next);
    },
    setOn(next: boolean) {
      if (!supported || on === next) return;
      if (next) turnOn();
      else turnOff();
    },
    async readLine(input) {
      if (!on || !handle || unlimited() || searchMs === null) return null;
      const generation = searchGeneration;
      try {
        const { lines: read } = await handle.evaluate({
          ...input,
          movesUci: [...input.movesUci],
          multiPv,
          searchMs,
          ...(threads !== undefined ? { threads } : {}),
          ...(hashMb !== undefined ? { hashMb } : {}),
          onUpdate: () => {},
        });
        return generation === searchGeneration ? (read[0] ?? null) : null;
      } catch {
        return null;
      }
    },
    toggleThreat() {
      setThreat(!threatOn);
    },
    supported,
    dispose() {
      on = false;
      searchGeneration += 1;
      clearTimeout(debounceId);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (opts.relabelEvent) window.removeEventListener(opts.relabelEvent, onRelabel);
      handle?.dispose();
    },
  };
}

function effortForInitialDepth(maxDepth: number): CevalEffort {
  if (maxDepth <= 14) return 'quick';
  if (maxDepth <= 18) return 'standard';
  if (maxDepth <= 22) return 'deep';
  return 'max';
}

/** The search time to start on: the stored one, else the caller's starting
 *  depth as the time its effort became, else 5 s. */
function initialSearchMs(maxDepth: number | undefined): number | null {
  const stored = readEngineSearchMs();
  if (stored !== undefined) return stored;
  if (maxDepth !== undefined) return searchMsForEffort(effortForInitialDepth(maxDepth));
  return DEFAULT_SEARCH_MS;
}

/** The tick closest to a search time; unlimited stays unlimited where the
 *  slider has it, else becomes the longest finite tick. */
export function nearestTick(
  ticks: readonly (number | null)[],
  searchMs: number | null,
): number | null {
  if (searchMs === null) return ticks.includes(null) ? null : longestTick(ticks);
  let best: number | null = DEFAULT_SEARCH_MS;
  let bestGap = Number.POSITIVE_INFINITY;
  for (const tick of ticks) {
    if (tick === null) continue;
    const gap = Math.abs(tick - searchMs);
    if (gap < bestGap) {
      best = tick;
      bestGap = gap;
    }
  }
  return best;
}

/** The tick at a slider index; `null` (unlimited) is a tick, not a miss. */
function tickAt(ticks: readonly (number | null)[], index: number): number | null {
  const tick = ticks[index];
  return tick === undefined ? DEFAULT_SEARCH_MS : tick;
}

function longestTick(ticks: readonly (number | null)[]): number {
  return Math.max(...ticks.filter((tick): tick is number => tick !== null));
}

function clampLines(lines: number): number {
  return Math.min(5, Math.max(1, Math.round(lines)));
}

function searchTimeLabel(searchMs: number | null): string {
  if (searchMs === null) return '∞';
  return t('engine.searchTimeSeconds', { seconds: Math.round(searchMs / 1000) });
}

// One settings row: label · range slider · live value readout. The readout
// tracks every drag tick ('input'); the engine only retunes on commit
// ('change') so a drag doesn't restart the search per notch.
function sliderRow(
  label: string,
  range: { min: number; max: number; step: number; value: number },
  format: (value: number) => string,
  onChange: (value: number) => void,
): HTMLElement {
  const row = document.createElement('label');
  row.className = 'engine-panel__setting';
  const name = document.createElement('span');
  name.className = 'engine-panel__setting-label';
  name.textContent = label;
  const slider = document.createElement('input');
  slider.type = 'range';
  slider.min = String(range.min);
  slider.max = String(range.max);
  slider.step = String(range.step);
  slider.value = String(range.value);
  const value = document.createElement('span');
  value.className = 'engine-panel__setting-value';
  value.textContent = format(range.value);
  slider.addEventListener('input', () => {
    value.textContent = format(Number(slider.value));
  });
  slider.addEventListener('change', () => onChange(Number(slider.value)));
  row.append(name, slider, value);
  return row;
}

/** Number a formatted PV from the ply it starts at: "12. X Y 13. Z", or
 *  "12... Y 13. Z Y" when the second side moves first. */
export function numberPvMoves(moves: readonly string[], startPly: number): string {
  return numberPvMoveTexts(moves, startPly)
    .map((move) => move.prefix + move.text)
    .join(' ');
}

/** One move of a printed line: the move number before it ("12. ", "12... "
 *  or nothing) and the move itself, kept apart so only the move is a target. */
interface PvMoveText {
  readonly prefix: string;
  readonly text: string;
}

function numberPvMoveTexts(moves: readonly string[], startPly: number): PvMoveText[] {
  return moves.map((text, index) => {
    const ply = startPly + index;
    const moveNumber = Math.floor(ply / 2) + 1;
    if (ply % 2 === 0) return { prefix: `${moveNumber}. `, text };
    return { prefix: index === 0 ? `${moveNumber}... ` : '', text };
  });
}

function renderLine(
  line: CevalLine,
  side: Side,
  variant: CevalVariant,
  neutral: boolean,
  pvRow: {
    moves: readonly PvMoveText[];
    playable: EnginePvPlayable;
    onPlay: (index: number) => void;
    expanded: boolean;
    onToggle: () => void;
  },
): HTMLElement {
  const li = document.createElement('li');
  li.className = 'engine-panel__line';
  li.dataset.multipv = String(line.multipv);
  li.classList.toggle('engine-panel__line--expanded', pvRow.expanded);
  const { cp, mate } = redPov(line, side);
  const score = document.createElement('span');
  score.className = `engine-panel__line-eval ${neutral ? 'is-even' : evalTone(cp, mate, variant)}`;
  score.textContent = formatScore(variant, cp, mate);
  const pv = document.createElement('span');
  pv.className = 'engine-panel__line-pv';
  // The row reads as one string ("12. X Y 13. Z"); each move is its own span
  // so a playable one can take a click, and numbers and spaces stay text.
  const { length, stopsAtReveal } = pvRow.playable;
  pvRow.moves.forEach((move, index) => {
    if (index > 0) pv.append(' ');
    if (move.prefix) pv.append(move.prefix);
    const span = document.createElement('span');
    span.className = 'engine-panel__pv-move';
    span.dataset.pvIndex = String(index);
    span.textContent = move.text;
    if (index < length) {
      span.classList.add('engine-panel__pv-move--playable');
      span.title = t('engine.playLineTo');
      span.addEventListener('click', (event) => {
        event.stopPropagation();
        pvRow.onPlay(index);
      });
    } else if (stopsAtReveal) {
      span.classList.add('engine-panel__pv-move--past-reveal');
      span.title = t('engine.pvPastReveal');
    }
    pv.append(span);
  });
  li.append(score, pv);
  if (line.pvUci.length > 0) {
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'engine-panel__line-toggle';
    toggle.setAttribute('aria-expanded', pvRow.expanded ? 'true' : 'false');
    const label = t(pvRow.expanded ? 'engine.collapseLine' : 'engine.expandLine');
    toggle.setAttribute('aria-label', label);
    toggle.title = label;
    toggle.textContent = pvRow.expanded ? '\u25BE' : '\u25B8';
    toggle.addEventListener('click', pvRow.onToggle);
    li.append(toggle);
  }
  return li;
}

// Chip tone by who's ahead (Red POV), matching the on-board eval bar's palette:
// Red-ahead reads light, Black-ahead dark, near-even neutral.
function evalTone(cp: number | null, mate: number | null, variant: CevalVariant): string {
  const scale = usesMistyScoreScale(variant) || variant === 'go' ? 1000 : 100;
  const value = mate != null ? (mate > 0 ? 1 : -1) : (cp ?? 0) / scale;
  if (value > 0.15) return 'is-red';
  if (value < -0.15) return 'is-black';
  return 'is-even';
}

/** A score as the panel headline writes it (no "P1" prefix): the move list's
 *  local evals reuse it so the two always read the same (#1281). */
export function formatScore(variant: CevalVariant, cp: number | null, mate: number | null): string {
  // Gomoku's short form ("W in 7") keeps the headline one width as a lead
  // turns into a forced win; the words go in the headline's tooltip.
  if (variant === 'gomoku') return formatGomokuEval(cp, mate, { compact: true });
  if (variant === 'chinesecheckers') return formatChineseCheckersEval(cp, mate);
  if (variant === 'go') return formatGoEval(cp, mate) || '–';
  return usesMistyScoreScale(variant) ? formatMistyEval(cp, mate) : formatEval(cp, mate);
}

function isUnboundFlipPosition(variant: CevalVariant, fen?: string): boolean {
  if (variant !== 'banqi' && variant !== 'jungleflip') return false;
  return fen?.trim().split(/\s+/)[1] === '-';
}

function topFlipsTied(lines: readonly CevalLine[]): boolean {
  if (lines.length < 2) return false;
  const first = lines[0];
  if (!first || !isFlip(first.pvUci[0])) return false;
  return lines.every(
    (line) => isFlip(line.pvUci[0]) && line.scoreCp === first.scoreCp && line.mate === first.mate,
  );
}

function isFlip(uci?: string): boolean {
  return uci != null && uci.length >= 4 && uci.slice(0, 2) === uci.slice(2, 4);
}

function redPov(line: CevalLine, side: Side): { cp: number | null; mate: number | null } {
  const sign = side === 'red' ? 1 : -1;
  return {
    cp: line.scoreCp == null ? null : line.scoreCp * sign,
    mate: line.mate == null ? null : line.mate * sign,
  };
}

function formatKnps(nps: number): string {
  return nps >= 1000 ? `${Math.round(nps / 1000)}k nps` : `${nps} nps`;
}

/** The header's evaluation label: "NNUE 11 MB", "NNUE 580 KB", "NNUE" (a net
 *  built into the engine), "Neural net 12 MB" (KataGo's), "Classical" or
 *  "Search only". */
export function formatEngineLabel(label: CevalEngineLabel): string {
  switch (label.kind) {
    case 'nnue':
      return label.netBytes
        ? t('engine.labelNnueSize', { size: formatNetSize(label.netBytes) })
        : t('engine.labelNnue');
    case 'net':
      return label.netBytes
        ? t('engine.labelNetSize', { size: formatNetSize(label.netBytes) })
        : t('engine.labelNet');
    case 'classical':
      return t('engine.labelClassical');
    case 'search':
      return t('engine.labelSearch');
  }
}

/** Decimal units, as the load progress counts them: 11 MB, 580 KB. */
export function formatNetSize(bytes: number): string {
  if (bytes >= 1_000_000) return `${Math.round(bytes / 1_000_000)} MB`;
  return `${Math.max(1, Math.round(bytes / 1_000))} KB`;
}

type EngineFailureStage = 'load' | 'search';

/** A reason code for an engine failure, from its error alone: never the
 *  message itself, which can quote engine output about the position (#1418). */
export function engineFailureReason(err: unknown): { reason: string; source: string } {
  const message = err instanceof Error ? err.message : String(err ?? '');
  const source = /^([\w-]+):/.exec(message)?.[1] ?? 'unknown';
  let reason = 'other';
  if (/timed out|did not start/i.test(message)) reason = 'timeout';
  else if (message.startsWith('ceval_unsupported')) reason = 'unsupported';
  else if (/worker error|crash/i.test(message)) reason = 'crashed';
  else if (/load engine script|global missing/i.test(message)) reason = 'script_load';
  else if (/init failed/i.test(message)) reason = 'init_failed';
  return { reason, source };
}

/** The panel line for a failed engine. A crash's own text is a WebAssembly
 *  trap, which tells a player nothing, so it reads as what to do next. */
function engineFailureText(key: 'engine.error' | 'engine.unavailable', err: unknown): string {
  if (engineFailureReason(err).reason === 'crashed') return t('engine.crashed');
  return t(key, { error: (err as Error).message ?? t('engine.failed') });
}

/** `loading Pikafish · 6 / 11 MB` while a large engine asset downloads. */
export function formatLoadProgress(engineName: string, progress: CevalLoadProgress): string {
  const mb = (bytes: number) => `${Math.round(bytes / 1_000_000)}`;
  const amount =
    progress.total > 0
      ? `${mb(progress.loaded)} / ${mb(progress.total)} MB`
      : `${mb(progress.loaded)} MB`;
  return `loading ${engineName} · ${amount}`;
}
