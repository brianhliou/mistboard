/**
 * Banqi review, study and finished-game pages on desktop: the three columns end
 * on one bottom line (#1446). The line is the underboard panel's bottom edge
 * (the About / Computer analysis / Share tabs under the board), or the left
 * column's own bottom when that is lower (a long chapter list). The right
 * column's move table ends on it (its playback row hangs below), and the left
 * column's chat grows down to it, unless the reader has dragged the chat to a
 * height of their own. The table is never shorter than the board. CSS cannot
 * read another column's height, so this measures and hands banqi-review.css
 * `--banqi-rail-align` (table height) and `--banqi-chat-fill` (chat height) on
 * the cluster. With no left column beside the board (stacked layouts, a page
 * without one) both are removed and the CSS falls back to growing the table
 * with the moves down to the viewport.
 */

export const BANQI_RAIL_ALIGN_VAR = '--banqi-rail-align';
export const BANQI_CHAT_FILL_VAR = '--banqi-chat-fill';

export interface BanqiRailAlignInput {
  /** Bottom of the left column's content, in px from the same origin as tableTop. */
  leftBottom: number;
  /** Top of the right column's move table. */
  tableTop: number;
  /** The board's height: the table is never shorter than this. */
  boardHeight: number;
}

/** The shared bottom line: the underboard panel's bottom, unless the left
 *  column at its own height already ends lower. */
export function banqiBottomLine(leftBottom: number, underboardBottom: number): number {
  return Number.isFinite(underboardBottom) ? Math.max(leftBottom, underboardBottom) : leftBottom;
}

/** The move table height that puts the table's bottom on the line (the
 *  playback row hangs below it), floored at the board height. */
export function banqiAlignedTableHeight(input: BanqiRailAlignInput): number {
  const aligned = input.leftBottom - input.tableTop;
  return Math.round(Math.max(input.boardHeight, aligned));
}

/** The left column's own content height. The grid stretches the column to its
 *  row, and that row grows with the right column, so its stretched box would
 *  feed the table's height back into itself. Lay it out at its content height
 *  for the read, then restore the inline value. */
function leftContentBottom(left: HTMLElement): number {
  const previous = left.style.alignSelf;
  left.style.alignSelf = 'start';
  const rect = left.getBoundingClientRect();
  left.style.alignSelf = previous;
  return rect.height > 0 ? rect.bottom : Number.NaN;
}

/** Start keeping the table aligned under `root`; returns the teardown. */
export function attachBanqiRailAlign(root: HTMLElement): () => void {
  if (typeof ResizeObserver === 'undefined' || typeof window === 'undefined') return () => {};
  const shell =
    root.closest<HTMLElement>('.review-shell') ?? root.querySelector<HTMLElement>('.review-shell');
  const cluster = shell?.querySelector<HTMLElement>('.review-shell__cluster');
  const left = cluster?.querySelector<HTMLElement>(':scope > .review-shell__left');
  const right = cluster?.querySelector<HTMLElement>(':scope > .review-shell__right');
  const table = right?.querySelector<HTMLElement>('.review-rail-main');
  if (!cluster || !left || !right || !table) return () => {};
  const center = cluster.querySelector<HTMLElement>(':scope > .review-shell__center');
  const desktop = window.matchMedia('(min-width: 800px)');

  const setVar = (name: string, value: string | null) => {
    if (value === null) cluster.style.removeProperty(name);
    else if (cluster.style.getPropertyValue(name) !== value) cluster.style.setProperty(name, value);
  };
  const clear = () => {
    setVar(BANQI_RAIL_ALIGN_VAR, null);
    setVar(BANQI_CHAT_FILL_VAR, null);
  };
  const update = () => {
    // A study chapter swap replaces the right column under a kept shell; a
    // stale observer must not touch the next mount's value.
    if (!table.isConnected) return;
    const tableRect = table.getBoundingClientRect();
    const leftRect = left.getBoundingClientRect();
    // Beside the board only: on the stacked layouts the left column sits under
    // the board (or is hidden), and the fallback rule applies.
    const beside =
      desktop.matches &&
      leftRect.width > 0 &&
      leftRect.right <= tableRect.left &&
      leftRect.top < tableRect.bottom;
    if (!beside) {
      clear();
      return;
    }
    // Read the left column with the chat at its own height: drop the fill for
    // the read and set it again below, all before the next frame paints.
    cluster.style.removeProperty(BANQI_CHAT_FILL_VAR);
    const leftBottom = leftContentBottom(left);
    if (!Number.isFinite(leftBottom)) {
      clear();
      return;
    }
    const underboard = center?.querySelector<HTMLElement>('.review-underboard-panel');
    const underboardRect = underboard?.getBoundingClientRect();
    const line = banqiBottomLine(
      leftBottom,
      underboardRect && underboardRect.height > 0 ? underboardRect.bottom : Number.NaN,
    );
    // The chat takes the gap, unless the reader chose its height by hand.
    const chat = left.querySelector<HTMLElement>('.review-spectator-chat');
    const manual = chat?.classList.contains('review-spectator-chat--manual-height') ?? true;
    // Sized from its own top, so a border under it in the column cannot leave
    // it a pixel short of the line.
    const chatRect = chat && !manual ? chat.getBoundingClientRect() : null;
    if (chatRect && chatRect.height > 0 && line - chatRect.bottom >= 1) {
      cluster.style.setProperty(BANQI_CHAT_FILL_VAR, `${Math.round(line - chatRect.top)}px`);
    }
    const boardHeight = Number.parseFloat(getComputedStyle(table).minHeight) || 0;
    const height = banqiAlignedTableHeight({
      leftBottom: line,
      tableTop: tableRect.top,
      boardHeight,
    });
    setVar(BANQI_RAIL_ALIGN_VAR, `${height}px`);
  };

  let frame = 0;
  const schedule = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      update();
    });
  };

  // The column itself (window width, breakpoints), its groups and what they
  // hold (a chapter list loading, the chat resized by hand).
  const resize = new ResizeObserver(schedule);
  const observed = new WeakSet<Element>();
  const observe = (el: Element) => {
    if (observed.has(el)) return;
    observed.add(el);
    resize.observe(el);
  };
  const observeLeft = () => {
    observe(left);
    for (const group of left.children) {
      observe(group);
      for (const child of group.children) observe(child);
    }
  };
  observeLeft();
  // The underboard sets the line (its tabs, the tallest tab body).
  const underboardEl = center?.querySelector('.review-underboard-panel');
  if (underboardEl) observe(underboardEl);
  // Groups mounted later (the deferred chat) join the observation.
  const mutations = new MutationObserver(() => {
    observeLeft();
    schedule();
  });
  mutations.observe(left, { childList: true, subtree: true });
  desktop.addEventListener('change', schedule);
  update();

  return () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    resize.disconnect();
    mutations.disconnect();
    desktop.removeEventListener('change', schedule);
    clear();
  };
}
