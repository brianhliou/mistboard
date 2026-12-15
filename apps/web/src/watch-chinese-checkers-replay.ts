// The watch replay for two-player Chinese checkers (#1232): /watch, the
// homepage viewer, the /games cards, the correspondence inbox and game embeds.
// Gomoku's adapter (watch-gomoku-replay.ts) is the model: fixed seats (first =
// Red, who moves first; second = Blue) and turns read from the positions, not
// the red/black tenant replay's parity. The record carries no per-ply view
// (history.truth is time and clocks only), so the positions are the replay of
// the timeline's moves from the start, as the review does; a record whose moves
// do not replay, or replay to a different count, is refused. Perfect
// information: every position is the whole board, the same for any watcher.
import { chineseCheckersFlipFor, renderChineseCheckersBoardSvg } from '@mistboard/board-render';
import {
  applyChineseCheckersRoomMove,
  CHINESE_CHECKERS_HOLE_COUNT,
  CHINESE_CHECKERS_SPEC_ID,
  type ChineseCheckersMove,
  type ChineseCheckersPlayerView,
  type ChineseCheckersSide,
  chineseCheckersHoleName,
  chineseCheckersRulesAsServed,
  compactPaceLabel,
  createChineseCheckersRoomState,
  formatChineseCheckersMove,
  getChineseCheckersPlayerView,
} from '@mistboard/game';
import { terminationLabel } from './game-display.js';
import { t } from './i18n/catalog.js';
import { currentLocale } from './i18n/locale.js';
import './live-chinese-checkers.css';
import { seatNameEl } from './profile-link.js';
import { anchorForPly, offsetsFromTimestamps, positionAt } from './recorded-playback.js';
import type { ReplayClockReadout, ReplayHandle } from './replay.js';
import { createPane } from './replay-board.js';
import { createGameHeaderStrip } from './replay-meta.js';
import { seatDiscEl } from './seat-disc.js';
import {
  clockRemainingMs,
  readTenantWebClock,
  type TenantWebClock,
} from './variant-tenant/clock-projection.js';
import type { TenantWatchReplayOptions, WatchPostgameMeta } from './watch-tenant-replay.js';
import { formatClock } from './web-utils.js';

type Frame = { ply: number; at: number; clock?: TenantWebClock<ChineseCheckersSide> };

/** Both /api/chinese-checkers/games/:id and the live watch builder use this
 *  contract (chinese-checkers-postgame.ts reads the same record). */
export type ChineseCheckersWatchPayload = Omit<WatchPostgameMeta, 'game' | 'timeline'> & {
  game: WatchPostgameMeta['game'] & {
    roomId: string;
    variant: typeof CHINESE_CHECKERS_SPEC_ID;
    players?: Array<{ color: string; name: string }>;
  };
  history: { truth: Frame[] };
  /** The position the record ends on; its `rules` are the ones the game was
   *  played under (a game recorded before the starting-corner deadline has
   *  none). */
  view?: { rules?: unknown };
  timeline: Array<{
    type: string;
    at: number;
    color?: ChineseCheckersSide;
    move?: ChineseCheckersMove;
    ply?: number;
  }>;
};

export type ChineseCheckersWatchReplayOptions = TenantWatchReplayOptions;
type Seat = 'first' | 'second';
const COLORS = ['red', 'blue'] as const;
const sideFor = (color: ChineseCheckersSide): Seat => (color === 'red' ? 'first' : 'second');

type Loaded = { payload: ChineseCheckersWatchPayload; views: ChineseCheckersPlayerView[] };

/** Check a record and replay its moves: one position per ply, 0 the start.
 *  Null for anything that is not a whole Chinese checkers record. */
export function chineseCheckersWatchPositions(value: unknown): Loaded | null {
  const payload = value as ChineseCheckersWatchPayload | null;
  if (
    payload?.game?.variant !== CHINESE_CHECKERS_SPEC_ID ||
    !payload.state ||
    !Array.isArray(payload.timeline) ||
    !Array.isArray(payload.history?.truth) ||
    payload.history.truth.length === 0 ||
    !payload.history.truth.every(
      (frame, index) => frame?.ply === index && Number.isFinite(frame.at),
    )
  )
    return null;
  const moves = payload.timeline.flatMap((event) =>
    event?.type === 'move-played' && event.move ? [event.move] : [],
  );
  if (moves.length !== payload.history.truth.length - 1) return null;
  // The served rules, never today's defaults; rules the kernel refuses refuse
  // the record.
  let rules: ReturnType<typeof chineseCheckersRulesAsServed>;
  try {
    rules = chineseCheckersRulesAsServed(
      payload.view?.rules as Parameters<typeof chineseCheckersRulesAsServed>[0],
    );
  } catch {
    return null;
  }
  let state = createChineseCheckersRoomState(payload.game.roomId, rules);
  const views = [getChineseCheckersPlayerView(state, 'red', true)];
  for (const move of moves) {
    const next = applyChineseCheckersRoomMove(state, move);
    if (!next.ok) return null;
    state = next.state;
    views.push(getChineseCheckersPlayerView(state, 'red', true));
  }
  if (views.some((view) => view.board.length !== CHINESE_CHECKERS_HOLE_COUNT)) return null;
  return { payload, views };
}

export async function mountChineseCheckersWatchReplay(
  root: HTMLElement,
  initialRoomId: string,
  options: ChineseCheckersWatchReplayOptions = {},
): Promise<ReplayHandle> {
  const locale = options.locale ?? currentLocale();
  const compact = options.compact === true;
  let roomId = initialRoomId;
  let payload: ChineseCheckersWatchPayload | null = null;
  let views: ChineseCheckersPlayerView[] = [];
  let ply = 0;
  // The embed card's flip turns the board over from the side `pov` names:
  // 'white' is the first seat (Red), as on every other watch board.
  const povColor = (pov: 'white' | 'truth' | 'black' | undefined): ChineseCheckersSide =>
    (pov === 'black') !== (options.flipped === true) ? 'blue' : 'red';
  let orientation: ChineseCheckersSide = povColor(options.pov);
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
  let controls: {
    first: HTMLButtonElement;
    prev: HTMLButtonElement;
    play: HTMLButtonElement;
    next: HTMLButtonElement;
    last: HTMLButtonElement;
  } | null = null;

  const pane = createPane(compact ? '' : t('watch.truth', {}, locale), 'truth', false);
  pane.boardEl.classList.add('cc-live-board');
  pane.boardEl.setAttribute('aria-label', t('live.chineseCheckersBoard', {}, locale));
  const layout = document.createElement('div');
  layout.className = 'replay-layout replay-layout-solo cc-watch-layout';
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
  const view = (): ChineseCheckersPlayerView | null => views[ply] ?? null;
  const ended = (): boolean => !!payload && payload.game.result !== 'in-progress';
  const atEnd = (): boolean => ended() && ply === maxPly();
  const toMove = (): Seat | null => {
    const status = view()?.status;
    return !atEnd() && status?.type === 'playing' ? sideFor(status.turn) : null;
  };
  const colorName = (color: ChineseCheckersSide): string =>
    t(color === 'red' ? 'setup.red' : 'setup.blue', {}, locale);
  const resultLabel = (): string => {
    switch (payload?.game.result) {
      case 'red-wins':
        return t('watch.colorWins', { color: colorName('red') }, locale);
      case 'blue-wins':
        return t('watch.colorWins', { color: colorName('blue') }, locale);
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
    const left = (color: ChineseCheckersSide): number =>
      at === null || atEnd() ? clock.remainingMs[color] : clockRemainingMs(clock, color, at);
    return {
      first: left('red'),
      second: left('blue'),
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

  const render = (): void => {
    const current = view();
    if (!payload || !current || destroyed) return;
    // The default look with flat marbles, as the review board draws it.
    pane.boardEl.innerHTML = renderChineseCheckersBoardSvg({
      board: current.board,
      piecesPerSide: current.rules.piecesPerSide,
      flip: chineseCheckersFlipFor(orientation),
      lastMovePath: current.lastMove?.path ?? null,
      title: t('live.chineseCheckersBoard', {}, locale),
    });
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
      // "black" on every board; Red is first here.
      const text =
        (color === 'red' ? supplied?.first : supplied?.second) ??
        payload.game.players?.find((player) => player.color === color)?.name ??
        (color === 'red' ? meta?.whiteName : meta?.blackName) ??
        colorName(color);
      const decoration = compact
        ? color === 'red'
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
    // The header's result chips are drawn for red, black and draw; Blue takes
    // the second seat's chip.
    const kind =
      payload.game.result === 'red-wins'
        ? 'red'
        : payload.game.result === 'blue-wins'
          ? 'black'
          : 'draw';
    chip.className = `replay-game-header-result-chip replay-game-header-result-${kind}`;
    chip.textContent = resultLabel();
    header.result.append(chip);
    if (ended()) {
      const detail = document.createElement('span');
      detail.className = 'replay-game-header-result-detail';
      detail.textContent = t(
        'watch.byReason',
        { reason: terminationLabel(payload.game.termination, CHINESE_CHECKERS_SPEC_ID, locale) },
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
      const response = await fetch(`/api/chinese-checkers/games/${encodeURIComponent(id)}`, {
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
    const loaded = chineseCheckersWatchPositions(value);
    if (!loaded) {
      if (options.onLoadError?.()) return;
      payload = null;
      views = [];
      const notice = document.createElement('p');
      notice.className = 'watch-empty';
      notice.textContent = t('watch.gameLoadFailed', {}, locale);
      root.replaceChildren(notice);
      return;
    }
    payload = loaded.payload;
    views = loaded.views;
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
    const moves = payload.timeline.filter((event) => event.type === 'move-played' && event.move);
    const started = payload.game.startedAt;
    const startedAt = typeof started === 'string' ? Date.parse(started) : (started ?? null);
    offsets = offsetsFromTimestamps(
      startedAt,
      moves.map((move) => move.at),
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
  const played = () =>
    (payload?.timeline ?? []).filter(
      (event): event is typeof event & { move: ChineseCheckersMove } =>
        event.type === 'move-played' && event.move !== undefined,
    );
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
    // The timeline's moves are plies 1..n in order (the replay checked the count).
    moveEntries: () =>
      played().map((event, index) => ({
        ply: index + 1,
        label: formatChineseCheckersMove(event.move),
      })),
    playedMoves: () =>
      played().map((event, index) => ({
        ply: index + 1,
        // Both holes: the embed matches a stored best move against the move played.
        from: chineseCheckersHoleName(event.move.from),
        to: chineseCheckersHoleName(event.move.to),
      })),
    moveSoundAtPly: (at) => (at >= 1 && at <= maxPly() ? 'move' : null),
    gameResult: () => payload?.game.result ?? null,
    availablePovs: () => ['truth'],
    setPov,
    bottomSeat: () => sideFor(orientation),
    clockAtPly,
  };
}
