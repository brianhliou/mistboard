// The watch replay for Go 9x9 (#1231): /watch, the homepage viewer, the /games
// cards, the correspondence inbox and game embeds. Gomoku's adapter
// (watch-gomoku-replay.ts) is the model: fixed seats (first = Black, who moves
// first; second = White), and turns read from the positions. The record's moves
// are the stones and passes in order, so the positions are their replay from
// the empty board, as the review does; a record that does not replay, or
// replays to a different count, is refused. A scored game shows its agreed
// dead stones and territory on the final position. Perfect information: every
// position is the whole board, the same for any watcher. The board has no
// bottom, so a flip turns the seat rows over and leaves the stones alone.
import {
  compactPaceLabel,
  createGoState,
  formatGoMove,
  formatGoPoint,
  GO_SPEC_ID,
  type GoBoardSize,
  type GoColor,
  type GoMoveRecord,
  type GoState,
  parseGoPoint,
  playGoMove,
  resumeGoPlay,
} from '@mistboard/game';
import { terminationLabel } from './game-display.js';
import {
  type GoBoardMarker,
  goBoardSvgWithMarkers,
  installGoBoardCss,
} from './go-board-markers.js';
import './go-live.css';
import { t } from './i18n/catalog.js';
import { currentLocale } from './i18n/locale.js';
import { seatNameEl } from './profile-link.js';
import { anchorForPly, offsetsFromTimestamps, positionAt } from './recorded-playback.js';
import type { ReplayBoardOverlay, ReplayClockReadout, ReplayHandle } from './replay.js';
import { createPane } from './replay-board.js';
import { createGameHeaderStrip } from './replay-meta.js';
import { goScoringView } from './review/go-tree-adapter.js';
import type { MoveGlyphTone } from './review/move-glyph.js';
import { seatDiscEl } from './seat-disc.js';
import {
  clockRemainingMs,
  readTenantWebClock,
  type TenantWebClock,
} from './variant-tenant/clock-projection.js';
import type { TenantWatchReplayOptions, WatchPostgameMeta } from './watch-tenant-replay.js';
import { formatClock } from './web-utils.js';

type Frame = { ply: number; at: number; clock?: TenantWebClock<GoColor> };
type Seat = 'first' | 'second';

/** Both /api/go/games/:id and the live watch builder use this contract
 *  (go-postgame.ts reads the same record). */
export type GoWatchPayload = Omit<WatchPostgameMeta, 'game' | 'timeline' | 'state'> & {
  state: WatchPostgameMeta['state'] & { status?: { type: string; turn?: GoColor } };
  game: WatchPostgameMeta['game'] & {
    roomId: string;
    variant: typeof GO_SPEC_ID;
    players?: Array<{ color: string; name: string }>;
  };
  go: {
    size: GoBoardSize;
    komi: number;
    moves: GoMoveRecord[];
    /** The agreed dead stones and the margin, on a game that ended by score. */
    dead: number[] | null;
    score: { margin: number } | null;
  };
  history: { truth: Frame[] };
  timeline: Array<{ type: string; at: number; color?: GoColor; ply?: number }>;
};

export type GoWatchReplayOptions = TenantWatchReplayOptions;

const COLORS = ['black', 'white'] as const;
const sideFor = (color: GoColor): Seat => (color === 'black' ? 'first' : 'second');

type Loaded = {
  payload: GoWatchPayload;
  states: GoState[];
  /** Stones removed by each move, by ply (0 is the start). */
  captured: number[];
};

/** Check a record and replay its moves: one position per ply, 0 the start.
 *  Null for anything that is not a whole Go record. */
export function goWatchPositions(value: unknown): Loaded | null {
  const payload = value as GoWatchPayload | null;
  if (
    payload?.game?.variant !== GO_SPEC_ID ||
    !payload.state ||
    !Array.isArray(payload.timeline) ||
    !Array.isArray(payload.go?.moves) ||
    !Array.isArray(payload.history?.truth) ||
    payload.history.truth.length !== payload.go.moves.length + 1 ||
    !payload.history.truth.every(
      (frame, index) => frame?.ply === index && Number.isFinite(frame.at),
    )
  )
    return null;
  let state: GoState;
  try {
    state = createGoState({ size: payload.go.size, komi: payload.go.komi });
  } catch {
    return null;
  }
  const states = [state];
  const captured = [0];
  for (const move of payload.go.moves) {
    // A move after two passes resumed play, as the review replays it.
    const resumed = state.phase === 'scoring' ? resumeGoPlay(state) : null;
    if (resumed?.ok) state = resumed.state;
    if (move?.color !== state.turn) return null;
    const next = playGoMove(state, move);
    if (!next.ok) return null;
    state = next.state;
    states.push(state);
    captured.push(next.captured.length);
  }
  return { payload, states, captured };
}

export async function mountGoWatchReplay(
  root: HTMLElement,
  initialRoomId: string,
  options: GoWatchReplayOptions = {},
): Promise<ReplayHandle> {
  const locale = options.locale ?? currentLocale();
  const compact = options.compact === true;
  let roomId = initialRoomId;
  let payload: GoWatchPayload | null = null;
  let states: GoState[] = [];
  let captured: number[] = [];
  let ply = 0;
  // The embed card's flip turns the seats over from the side `pov` names:
  // 'white' is the first seat (Black here), as on every other watch board.
  const povColor = (pov: 'white' | 'truth' | 'black' | undefined): GoColor =>
    (pov === 'black') !== (options.flipped === true) ? 'white' : 'black';
  let orientation: GoColor = povColor(options.pov);
  let paused = true;
  let destroyed = false;
  let loadSeq = 0;
  let interval: number | null = null;
  let endTimer: number | null = null;
  let anchor: number | null = null;
  let offsets: number[] = [0];
  let airStart = options.airStartMs;
  let lastNotified = '';
  let endFired = false;
  let overlayAtPly: ((ply: number) => ReplayBoardOverlay) | null = null;
  let controls: {
    first: HTMLButtonElement;
    prev: HTMLButtonElement;
    play: HTMLButtonElement;
    next: HTMLButtonElement;
    last: HTMLButtonElement;
  } | null = null;

  const pane = createPane(compact ? '' : t('watch.truth', {}, locale), 'truth', false);
  pane.boardEl.classList.add('go-live-board');
  installGoBoardCss();
  pane.boardEl.setAttribute('aria-label', t('live.goBoard', {}, locale));
  const layout = document.createElement('div');
  layout.className = 'replay-layout replay-layout-solo go-watch-layout';
  const progress = document.createElement('div');
  progress.className = 'replay-ply-line';
  const seatNameClass = compact ? 'showcase-seat-name' : 'replay-clock-side';
  const rows = COLORS.map((color) => {
    const row = document.createElement('div');
    row.className = compact ? 'showcase-seat' : 'replay-clock-row';
    row.dataset.seat = sideFor(color);
    const name: HTMLElement = document.createElement('span');
    name.className = seatNameClass;
    const clock = document.createElement('span');
    clock.className = compact ? 'showcase-seat-clock' : 'replay-clock-time';
    if (options.seatDiscs) row.append(seatDiscEl(color));
    row.append(name, clock);
    return { color, row, name, clock };
  });

  const maxPly = (): number => (payload?.history.truth.length ?? 1) - 1;
  const frame = (): Frame | null => payload?.history.truth[ply] ?? null;
  const position = (): GoState | null => states[ply] ?? null;
  const ended = (): boolean => !!payload && payload.game.result !== 'in-progress';
  const atEnd = (): boolean => ended() && ply === maxPly();
  const toMove = (): Seat | null => {
    const current = position();
    if (!payload || !current || atEnd()) return null;
    // Once both players have passed, the live room says who owes an answer.
    const turn = (ply === maxPly() && payload.state.status?.turn) || current.turn;
    return sideFor(turn);
  };
  const colorName = (color: GoColor): string =>
    t(color === 'black' ? 'setup.black' : 'setup.white', {}, locale);
  const winLabel = (color: GoColor): string => {
    const score = payload?.go.score;
    return score
      ? t(
          'result.goWinsByMargin',
          { color: colorName(color), margin: String(score.margin) },
          locale,
        )
      : t('watch.colorWins', { color: colorName(color) }, locale);
  };
  const resultLabel = (): string => {
    switch (payload?.game.result) {
      case 'black-wins':
        return winLabel('black');
      case 'white-wins':
        return winLabel('white');
      case 'in-progress':
        return t('watch.inProgress', {}, locale);
      default:
        return t('result.draw', {}, locale);
    }
  };

  const clockAtPly = (): ReplayClockReadout | null => {
    const current = frame();
    if (!payload || !current) return null;
    const live = options.live && !ended() && ply === maxPly();
    const clock = readTenantWebClock(live ? payload.state.clock : current.clock, COLORS);
    if (!clock) return null;
    // As Gomoku: scrubbing reads the filed values, live follow projects the
    // server anchor, recorded autoplay projects through this frame's think.
    let at: number | null = live ? Date.now() : null;
    if (!live && anchor !== null && ply < maxPly()) {
      const elapsed = Math.max(
        0,
        Math.min(Date.now() - anchor - offsets[ply]!, offsets[ply + 1]! - offsets[ply]!),
      );
      at = current.at + elapsed;
    }
    const left = (color: GoColor): number =>
      at === null || atEnd() ? clock.remainingMs[color] : clockRemainingMs(clock, color, at);
    return {
      first: left('black'),
      second: left('white'),
      toMove: toMove(),
      initialMs: payload.game.initialMs ?? payload.state.timeControl?.initialMs ?? null,
    };
  };

  const paintClocks = (): void => {
    const clocks = clockAtPly();
    for (const { color, row, clock } of rows) {
      const side = sideFor(color);
      const won = payload?.game.result === `${color}-wins`;
      const mark = payload?.game.result === 'draw' ? '½' : won ? '1' : '0';
      clock.textContent = compact && atEnd() ? mark : clocks ? formatClock(clocks[side]) : '';
      clock.classList.toggle('showcase-seat-result', compact && atEnd());
      row.classList.toggle('result-win', atEnd() && won);
      row.classList.toggle('active', toMove() === side);
    }
  };

  /** The caller's rings and verdict badge on the shown position. */
  const overlayMarkers = (boardSize: GoBoardSize): GoBoardMarker[] => {
    const overlay = overlayAtPly?.(ply);
    if (!overlay) return [];
    const marks: GoBoardMarker[] = [];
    for (const { square, ...ring } of overlay.rings ?? []) {
      const point = parseGoPoint(square, boardSize);
      if (point !== null) marks.push({ ...ring, point });
    }
    for (const glyph of overlay.glyphs) {
      const point = parseGoPoint(glyph.square, boardSize);
      if (point === null || glyph.kind !== 'glyph') continue;
      const tone = glyph.className.replace('xq-marker--', '') as MoveGlyphTone;
      marks.push({ kind: 'glyph', point, text: glyph.text, tone });
    }
    return marks;
  };

  const render = (): void => {
    const current = position();
    if (!payload || !current || destroyed) return;
    const last = current.moves.at(-1);
    pane.boardEl.innerHTML = goBoardSvgWithMarkers(
      {
        size: current.size,
        board: current.board,
        lastMove: last?.type === 'place' ? last.point : null,
        scoring: atEnd() && payload.go.score ? goScoringView(current, payload.go.dead ?? []) : null,
      },
      { includeStyle: false, label: t('live.goBoard', {}, locale) },
      overlayMarkers(current.size),
    );
    paintClocks();
    progress.textContent = atEnd()
      ? t(
          'watch.plyProgressResult',
          { current: ply, total: maxPly(), result: resultLabel() },
          locale,
        )
      : t('watch.plyProgress', { current: ply, total: maxPly() }, locale);
    if (controls) {
      controls.first.disabled = controls.prev.disabled = ply === 0;
      controls.next.disabled = controls.last.disabled = ply === maxPly();
      controls.play.textContent = paused
        ? `▶ ${t('watch.play', {}, locale)}`
        : `⏸ ${t('watch.pause', {}, locale)}`;
    }
    const notification = `${ply}/${maxPly()}`;
    if (notification !== lastNotified) {
      lastNotified = notification;
      options.onPlyChange?.(ply, maxPly());
    }
  };

  const arrange = (): void => {
    const bottom = rows.find((seat) => seat.color === orientation)!;
    const top = rows.find((seat) => seat.color !== orientation)!;
    if (compact) layout.replaceChildren(top.row, pane.el, bottom.row);
  };
  const stop = (): void => {
    if (interval !== null) window.clearInterval(interval);
    if (endTimer !== null) window.clearTimeout(endTimer);
    interval = endTimer = anchor = null;
  };
  const finishPlayback = (): void => {
    stop();
    if (endFired) return;
    endTimer = window.setTimeout(
      () => {
        endTimer = null;
        if (destroyed || paused) return;
        if (options.onGameEnd) {
          endFired = true;
          options.onGameEnd();
        } else {
          ply = 0;
          render();
          start();
        }
      },
      options.onGameEnd ? 4_000 : 2_600,
    );
  };
  const tick = (): void => {
    if (destroyed) return;
    if (anchor !== null) {
      const next = Math.min(positionAt(offsets, Date.now() - anchor).ply, maxPly());
      if (next !== ply) {
        ply = next;
        render();
      }
      if (ply === maxPly()) {
        finishPlayback();
        return;
      }
    }
    paintClocks();
  };
  const start = (): void => {
    stop();
    if (destroyed || !payload) return;
    if (!paused && !options.live) {
      if (atEnd() && airStart === undefined) {
        finishPlayback();
        return;
      }
      anchor =
        typeof airStart === 'number' && Number.isFinite(airStart)
          ? airStart
          : anchorForPly(offsets, ply, Date.now());
      airStart = undefined;
    }
    if (anchor !== null || (options.live && !ended() && ply === maxPly() && payload.state.clock)) {
      interval = window.setInterval(tick, 100);
      tick();
    }
  };
  function jumpToPly(next: number): void {
    if (destroyed || !Number.isFinite(next)) return;
    paused = true;
    stop();
    ply = Math.max(0, Math.min(Math.trunc(next), maxPly()));
    render();
    start();
  }
  const togglePlay = (): void => {
    paused = !paused;
    start();
    render();
  };
  const setPov = (pov: 'white' | 'truth' | 'black'): void => {
    orientation = povColor(pov);
    arrange();
    render();
  };

  const build = (): void => {
    if (!payload) return;
    for (const seat of rows) {
      const { color } = seat;
      const supplied = options.namesByRoomId?.[roomId];
      const meta = options.metadataByRoomId?.[roomId];
      // The shared metadata names the first seat "white" and the second
      // "black" on every board; Black is first here.
      const text =
        (color === 'black' ? supplied?.first : supplied?.second) ??
        payload.game.players?.find((player) => player.color === color)?.name ??
        (color === 'black' ? meta?.whiteName : meta?.blackName) ??
        colorName(color);
      const decoration = compact
        ? color === 'black'
          ? supplied?.firstProfile
          : supplied?.secondProfile
        : null;
      if (decoration || seat.name.childElementCount > 0) {
        const next = seatNameEl(text, decoration, seatNameClass);
        seat.name.replaceWith(next);
        seat.name = next;
      } else {
        seat.name.textContent = text;
      }
    }
    controls = null;
    if (compact) {
      arrange();
      root.replaceChildren(layout);
      return;
    }
    const header = createGameHeaderStrip();
    header.title.textContent = t(
      payload.game.mode === 'pve'
        ? 'watch.humanVsEngine'
        : payload.game.mode === 'eve'
          ? 'watch.engineVsEngine'
          : 'watch.humanVsHuman',
      {},
      locale,
    );
    const chip = document.createElement('span');
    const kind =
      payload.game.result === 'black-wins'
        ? 'black'
        : payload.game.result === 'white-wins'
          ? 'white'
          : 'draw';
    chip.className = `replay-game-header-result-chip replay-game-header-result-${kind}`;
    chip.textContent = resultLabel();
    header.result.append(chip);
    // A scored result's chip already says how the game ended.
    if (ended() && !payload.go.score) {
      const detail = document.createElement('span');
      detail.className = 'replay-game-header-result-detail';
      detail.textContent = t(
        'watch.byReason',
        { reason: terminationLabel(payload.game.termination, GO_SPEC_ID, locale) },
        locale,
      );
      header.result.append(detail);
    }
    const initial = payload.game.initialMs ?? payload.state.timeControl?.initialMs;
    const increment = payload.game.incrementMs ?? payload.state.timeControl?.incrementMs ?? 0;
    header.meta.textContent = [
      t('watch.plyCount', { count: maxPly() }, locale),
      initial == null ? t('watch.untimed', {}, locale) : compactPaceLabel(initial, increment),
      t(payload.game.rated ? 'play.rated' : 'play.casual', {}, locale),
    ].join(' · ');
    header.whiteCell.append(rows[0]!.row);
    header.blackCell.append(rows[1]!.row);
    layout.replaceChildren(pane.el);
    const bar = document.createElement('div');
    bar.className = 'replay-control-bar';
    const button = (symbol: string, label: string, click: () => void): HTMLButtonElement => {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'replay-button';
      el.textContent = symbol;
      el.setAttribute('aria-label', label);
      el.onclick = click;
      bar.append(el);
      return el;
    };
    controls = {
      first: button('|<', t('watch.firstMove', {}, locale), () => jumpToPly(0)),
      prev: button('<', t('watch.previousMove', {}, locale), () => jumpToPly(ply - 1)),
      play: button('', t('watch.playPause', {}, locale), togglePlay),
      next: button('>', t('watch.nextMove', {}, locale), () => jumpToPly(ply + 1)),
      last: button('>|', t('watch.lastMove', {}, locale), () => jumpToPly(maxPly())),
    };
    root.replaceChildren(header.el, layout, bar, progress);
  };

  const fetchFinished = async (id: string): Promise<unknown> => {
    try {
      const response = await fetch(`/api/go/games/${encodeURIComponent(id)}`, {
        credentials: 'same-origin',
      });
      return response.ok ? await response.json() : null;
    } catch {
      return null;
    }
  };
  const loadGame: ReplayHandle['loadGame'] = async (id, loadOptions) => {
    if (destroyed) return;
    const seq = ++loadSeq;
    const sameLiveGame = options.live && payload !== null && roomId === id;
    const following = ply === maxPly();
    const previousPly = ply;
    stop();
    const overridden = await options
      .loadPostgameOverride?.(id)
      .catch(() => ({ ok: false as const }));
    const value = overridden?.ok ? overridden.postgame : await fetchFinished(id);
    if (destroyed || seq !== loadSeq) return;
    const loaded = goWatchPositions(value);
    if (!loaded) {
      if (options.onLoadError?.()) return;
      payload = null;
      states = [];
      captured = [];
      const notice = document.createElement('p');
      notice.className = 'watch-empty';
      notice.textContent = t('watch.gameLoadFailed', {}, locale);
      root.replaceChildren(notice);
      return;
    }
    payload = loaded.payload;
    states = loaded.states;
    captured = loaded.captured;
    roomId = id;
    // A static card (followEnd: the /games "Just finished" tiles) opens on the
    // final position, as the other watch boards do.
    const wanted =
      loadOptions?.initialPly ??
      (sameLiveGame && !following ? previousPly : options.live || options.followEnd ? maxPly() : 0);
    ply = Number.isFinite(wanted) ? Math.max(0, Math.min(Math.trunc(wanted), maxPly())) : 0;
    paused = !(loadOptions?.startAutoplay ?? options.autoplay ?? true);
    endFired = false;
    lastNotified = '';
    const started = payload.game.startedAt;
    const startedAt = typeof started === 'string' ? Date.parse(started) : (started ?? null);
    offsets = offsetsFromTimestamps(
      startedAt,
      payload.history.truth.slice(1).map((frame) => frame.at),
    );
    while (offsets.length <= maxPly()) offsets.push(offsets.at(-1)! + 1_100);
    build();
    render();
    start();
  };

  const onKeydown = (event: KeyboardEvent): void => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const target = event.target;
    if (
      target instanceof Element &&
      target.closest('input, textarea, select, button, [contenteditable]')
    )
      return;
    switch (event.key) {
      case 'ArrowLeft':
        jumpToPly(ply - 1);
        break;
      case 'ArrowRight':
        jumpToPly(ply + 1);
        break;
      case 'Home':
        jumpToPly(0);
        break;
      case 'End':
        jumpToPly(maxPly());
        break;
      case ' ':
        togglePlay();
        break;
      default:
        return;
    }
    event.preventDefault();
  };
  const onVisibility = (): void => {
    if (document.visibilityState === 'visible') tick();
  };
  if (!compact) window.addEventListener('keydown', onKeydown);
  document.addEventListener('visibilitychange', onVisibility);
  await loadGame(initialRoomId);
  const moves = (): GoMoveRecord[] => payload?.go.moves ?? [];
  const size = (): GoBoardSize => payload?.go.size ?? 9;
  return {
    activeSampleId: () => roomId,
    loadGame,
    destroy: () => {
      destroyed = true;
      loadSeq += 1;
      stop();
      if (!compact) window.removeEventListener('keydown', onKeydown);
      document.removeEventListener('visibilitychange', onVisibility);
      root.replaceChildren();
    },
    updateLoopPool: () => {},
    jumpToPly,
    plyCount: maxPly,
    setBoardOverlay: (next) => {
      overlayAtPly = next;
      render();
    },
    moveEntries: () =>
      moves().map((move, index) => ({ ply: index + 1, label: formatGoMove(move, size()) })),
    playedMoves: () =>
      moves().map((move, index) => ({
        ply: index + 1,
        ...(move.type === 'place' ? { to: formatGoPoint(move.point, size()) } : {}),
      })),
    moveSoundAtPly: (at) =>
      at >= 1 && at <= maxPly() ? (captured[at]! > 0 ? 'capture' : 'move') : null,
    gameResult: () => payload?.game.result ?? null,
    availablePovs: () => ['truth'],
    setPov,
    bottomSeat: () => sideFor(orientation),
    clockAtPly,
  };
}
