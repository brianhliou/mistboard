import { attachBoardResizeGrip, restoreBoardScale } from './board-resize.js';
import { createGameTable } from './game-table.js';
import { attachAbortCountdownBubble } from './live-abort-bubble.js';
import { attachRoomInfoSheet } from './live-room-sheet.js';
import './live-lifecycle-effects.css';
import type { LiveRefs } from './live-state.js';
import './seat-disc-ink.css';
import './review/review-shell.css';
import './live-review.css';
import { buildLiveRoomChat } from './review/spectator-chat.js';
import { buildNav } from './site-shell.js';

export function setLiveLayoutGameSpec(target: HTMLElement, gameSpecId: string | null): void {
  // The chess stack (fog chess) has no tenant route class; give it
  // one so it can carry uniboard tokens (aspect / capture-strip chrome) like
  // every other variant.
  target.classList.toggle('live-route--chess', gameSpecId === null || gameSpecId === 'dark-chess');
  target.classList.toggle(
    'live-route--xiangqi',
    gameSpecId === 'dark-xiangqi' ||
      gameSpecId === 'xiangqi' ||
      gameSpecId === 'atomic-xiangqi' ||
      gameSpecId === 'crazyhouse-xiangqi',
  );
  target.classList.toggle('live-route--duck-xiangqi', gameSpecId === 'duck-xiangqi');
  target.classList.toggle('live-route--fortress-xiangqi', gameSpecId === 'fortress-xiangqi');
  target.classList.toggle('live-route--jieqi', gameSpecId === 'jieqi');
  // Three Kingdoms banqi takes banqi's room layout whole (a short horizontal
  // board, the tally under it, the three columns as one band); its own class
  // only re-states the board's aspect (live-xiangqi.css). FFQ rotates its
  // numeric board onto the standard banqi renderer and uses that layout too.
  target.classList.toggle(
    'live-route--banqi',
    gameSpecId === 'banqi' || gameSpecId === 'three-kingdoms-banqi' || gameSpecId === 'ffq-banqi',
  );
  target.classList.toggle(
    'live-route--three-kingdoms-banqi',
    gameSpecId === 'three-kingdoms-banqi',
  );
  // Fanfanqi's seat panel under the board (banqi-seat-panel.css).
  target.classList.toggle('live-route--ffq-banqi', gameSpecId === 'ffq-banqi');
  target.classList.toggle('live-route--jungle', gameSpecId === 'jungle');
  target.classList.toggle('live-route--jungle-flip', gameSpecId === 'jungle-flip');
  target.classList.toggle('live-route--mahjong', gameSpecId === 'mahjong');
  target.classList.toggle('live-route--gomoku', gameSpecId === 'gomoku');
  target.classList.toggle('live-route--go', gameSpecId === 'go');
  target.classList.toggle('live-route--chinese-checkers', gameSpecId === 'chinese-checkers');
  target.classList.toggle('live-route--xiangqi-mahjong', gameSpecId === 'xiangqi-mahjong');
}

// Static room chrome only. Live game decisions stay in live-render.ts.
export function createLiveLayout(
  target: HTMLDivElement,
  options: {
    debugRequested: boolean;
    roomId: string;
    /** Inside a page that owns the nav and the left panel (/play/<game>). */
    embedded?: boolean;
  },
): LiveRefs {
  target.innerHTML = `
    <main class="shell${options.debugRequested ? ' debug-shell' : ''}">
      ${
        options.debugRequested
          ? `
      <section class="topbar">
        <div>
          <h1>Fog Debug</h1>
          <p data-room-meta>Connecting</p>
        </div>
      </section>`
          : '<p data-room-meta hidden></p>'
      }

      <section class="play-grid">
        <div class="review-shell__cluster live-review__cluster">
          <aside class="side-panel meta-panel review-shell__rail review-shell__left" aria-label="Game info">
            ${options.embedded ? '<div data-page-panel></div>' : ''}
            <section class="panel-section"${options.embedded ? ' hidden' : ''}>
              <div data-game-info></div>
            </section>
            ${options.embedded ? '' : '<div data-live-room-chat></div>'}
          </aside>
          <div class="review-shell__center">
          <div class="board-shell">
            <div class="board-stage">
              <div data-board-status class="board-status">
                <div class="board-status__inner">
                  <span data-board-status-spinner class="board-status__spinner" aria-hidden="true"></span>
                  <p data-board-status-label class="board-status__label"></p>
                </div>
              </div>
              <div data-board class="board" aria-label="chess board"></div>
              <div data-board-paused class="board-paused" hidden role="status" aria-live="polite">
                <div class="board-paused__badge">
                  <strong data-board-paused-title>Game paused</strong>
                  <span data-board-paused-body>Server is restarting — your game will resume shortly</span>
                </div>
              </div>
              <div data-promotion class="promotion-picker" hidden></div>
            </div>
          </div>
          </div>
          <aside data-game-table-host class="side-panel moves-panel review-shell__rail review-shell__right" aria-label="Game table"></aside>
        </div>
        <section data-dev-views-section class="debug-page" hidden>
          <div class="debug-header">
            <h2>Debug Views</h2>
          </div>
          <div data-dev-views class="debug-views"></div>
        </section>
      </section>
    </main>
  `;

  const gameTableHost = target.querySelector<HTMLElement>('[data-game-table-host]');
  if (!gameTableHost) throw new Error('missing game table host');
  const gameTable = createGameTable();
  gameTableHost.append(gameTable.el);

  // A play page has no chat (a bot answers none) and keeps its own panel in the
  // left rail, on phones too, so the room's info sheet stays out of it.
  if (!options.embedded) {
    const chatHost = target.querySelector<HTMLElement>('[data-live-room-chat]');
    if (!chatHost) throw new Error('missing live room chat host');
    chatHost.replaceWith(buildLiveRoomChat(options.roomId));

    const cluster = target.querySelector<HTMLElement>('.live-review__cluster');
    const metaPanel = target.querySelector<HTMLElement>('.meta-panel');
    if (cluster && metaPanel) attachRoomInfoSheet(cluster, metaPanel, gameTable.refs.gameControls);
  }

  // The room rides the shared site nav (brand + Watch/Leaderboard + Learn +
  // account), prepended as an element so its dropdown and mobile toggle wire
  // up; account-nav.ts hydrates it via its body MutationObserver like every
  // other page. Previously this was a hand-rolled static string that drifted
  // (no Learn menu, no mobile toggle) — converging keeps one nav source.
  if (!options.embedded) target.prepend(buildNav());

  // Board zoom: restore the user's persisted scale and hang the drag grip off
  // the board-stage corner (board-stage width == board width in the room).
  restoreBoardScale();
  const boardStage = target.querySelector<HTMLElement>('.board-stage');
  if (boardStage) {
    attachBoardResizeGrip(boardStage, boardStage);
    // Phone room: the abort countdown shows over the board, not as a line.
    attachAbortCountdownBubble(gameTable.refs.gameControls, boardStage);
  }

  const roomMeta = target.querySelector<HTMLParagraphElement>('[data-room-meta]');
  const gameInfo = target.querySelector<HTMLDivElement>('[data-game-info]');
  const board = target.querySelector<HTMLDivElement>('[data-board]');
  const boardPaused = target.querySelector<HTMLDivElement>('[data-board-paused]');
  const boardStatus = target.querySelector<HTMLDivElement>('[data-board-status]');
  const {
    actionSection,
    actionStatus,
    capturesBottom,
    capturesTop,
    clockBottom,
    clockNote,
    clockTop,
    gameControls,
    gameControlsSection,
    hiddenPool,
    moveList,
    playerBottom,
    playerTop,
    replayControls,
    replayMeta,
    roomActions,
  } = gameTable.refs;
  const devViewsSection = target.querySelector<HTMLElement>('[data-dev-views-section]');
  const devViewsPanel = target.querySelector<HTMLDivElement>('[data-dev-views]');
  const promotion = target.querySelector<HTMLDivElement>('[data-promotion]');
  if (
    !roomMeta ||
    !gameInfo ||
    !board ||
    !boardPaused ||
    !boardStatus ||
    !devViewsSection ||
    !devViewsPanel ||
    !promotion
  ) {
    throw new Error('missing app region');
  }

  return {
    board,
    boardPaused,
    boardStatus,
    clockBottom,
    clockNote,
    clockTop,
    actionSection,
    actionStatus,
    capturesBottom,
    capturesTop,
    devViews: devViewsPanel,
    devViewsSection,
    gameInfo,
    hiddenPool,
    moveList,
    playerBottom,
    playerTop,
    promotion,
    replayControls,
    replayMeta,
    roomActions,
    roomMeta,
    gameControls,
    gameControlsSection,
  };
}
