// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  attachBanqiRailAlign,
  BANQI_CHAT_FILL_VAR,
  BANQI_RAIL_ALIGN_VAR,
  banqiAlignedTableHeight,
  banqiBottomLine,
} from './banqi-rail-align.js';

// #1446: on desktop the Banqi move table ends on the left column's bottom line
// (the playback row hangs below it), never shorter than the board.

describe('banqiBottomLine', () => {
  it('is the underboard bottom when the left column ends above it', () => {
    expect(banqiBottomLine(631, 686)).toBe(686);
  });

  it('is the left column bottom when that ends lower (a long chapter list)', () => {
    expect(banqiBottomLine(900, 686)).toBe(900);
  });

  it('is the left column bottom with no underboard', () => {
    expect(banqiBottomLine(631, Number.NaN)).toBe(631);
  });
});

describe('banqiAlignedTableHeight', () => {
  it('ends the table itself on a 620px left column', () => {
    // Left column from 0 to 620; the table starts at 0, so it is 620 tall and
    // the playback row sits below the line.
    const height = banqiAlignedTableHeight({ leftBottom: 620, tableTop: 0, boardHeight: 300 });
    expect(height).toBe(620);
  });

  it('never goes below the board height', () => {
    expect(banqiAlignedTableHeight({ leftBottom: 620, tableTop: 0, boardHeight: 700 })).toBe(700);
    // A left column shorter than the board still gives the board height.
    expect(banqiAlignedTableHeight({ leftBottom: 200, tableTop: 0, boardHeight: 300 })).toBe(300);
  });

  it('measures from where the table starts', () => {
    expect(banqiAlignedTableHeight({ leftBottom: 711, tableTop: 91, boardHeight: 300 })).toBe(620);
  });
});

type Box = { top: number; bottom: number; left: number; right: number };
const rect = (box: Box): DOMRect =>
  ({
    ...box,
    x: box.left,
    y: box.top,
    width: box.right - box.left,
    height: box.bottom - box.top,
    toJSON: () => box,
  }) as DOMRect;

describe('attachBanqiRailAlign', () => {
  let observers: Array<{ disconnect: ReturnType<typeof vi.fn>; targets: Element[] }>;
  let desktop: boolean;

  beforeEach(() => {
    observers = [];
    desktop = true;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        targets: Element[] = [];
        disconnect = vi.fn();
        constructor() {
          observers.push(this);
        }
        observe(el: Element) {
          this.targets.push(el);
        }
        unobserve() {}
      },
    );
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query: string) =>
        ({
          matches: desktop,
          media: query,
          addEventListener: () => {},
          removeEventListener: () => {},
        }) as unknown as MediaQueryList,
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  /** A shell laid out as on a 1440px screen: left column, board, right column.
   *  The left column is stretched to the grid row (1000px) unless laid out at
   *  its own height, which is `leftContent` tall. */
  function mountShell(
    leftContent: number | null,
    boardHeight = 300,
    opts: { underboardBottom?: number; chat?: 'auto' | 'manual' } = {},
  ) {
    const chatClass =
      opts.chat === 'manual'
        ? 'review-spectator-chat review-spectator-chat--manual-height'
        : 'review-spectator-chat';
    const root = document.createElement('div');
    root.innerHTML = `
      <div class="review-shell banqi-review">
        <div class="review-shell__cluster">
          ${leftContent === null ? '' : `<aside class="review-shell__left"><div class="review-rail-group"><div class="chat"></div></div><div class="review-rail-group">${opts.chat ? `<section class="${chatClass}"></section>` : ''}</div></aside>`}
          <div class="review-shell__center">${opts.underboardBottom === undefined ? '' : '<section class="review-underboard-panel"></section>'}</div>
          <div class="review-shell__right">
            <div class="review-rail-group">
              <div class="review-rail-mainwrap"><div class="review-rail-main"></div></div>
              <div class="review-controls"></div>
            </div>
          </div>
        </div>
      </div>`;
    document.body.append(root);
    const left = root.querySelector<HTMLElement>('.review-shell__left');
    const table = root.querySelector<HTMLElement>('.review-rail-main')!;
    const controls = root.querySelector<HTMLElement>('.review-controls')!;
    table.style.minHeight = `${boardHeight}px`;
    const tableBox = { top: 0, bottom: 500, left: 970, right: 1390 };
    if (left) {
      vi.spyOn(left, 'getBoundingClientRect').mockImplementation(() =>
        rect({
          top: 0,
          // Stretched to the row unless measured at its content height.
          bottom: left.style.alignSelf === 'start' ? (leftContent ?? 0) : 1000,
          left: 40,
          right: 375,
        }),
      );
    }
    vi.spyOn(table, 'getBoundingClientRect').mockImplementation(() => rect(tableBox));
    vi.spyOn(controls, 'getBoundingClientRect').mockImplementation(() =>
      rect({ top: tableBox.bottom + 12, bottom: tableBox.bottom + 46, left: 970, right: 1390 }),
    );
    const chat = root.querySelector<HTMLElement>('.review-spectator-chat');
    if (chat) {
      // 340px tall at its own height, ending where the left column ends.
      vi.spyOn(chat, 'getBoundingClientRect').mockImplementation(() =>
        rect({ top: (leftContent ?? 0) - 340, bottom: leftContent ?? 0, left: 40, right: 375 }),
      );
    }
    const underboard = root.querySelector<HTMLElement>('.review-underboard-panel');
    if (underboard && opts.underboardBottom !== undefined) {
      const bottom = opts.underboardBottom;
      vi.spyOn(underboard, 'getBoundingClientRect').mockImplementation(() =>
        rect({ top: bottom - 236, bottom, left: 390, right: 950 }),
      );
    }
    const cluster = root.querySelector<HTMLElement>('.review-shell__cluster')!;
    return { root, cluster, left, tableBox };
  }

  it('sets the table height from the left column content, not its stretched box', () => {
    const { root, cluster, left } = mountShell(620);
    const detach = attachBanqiRailAlign(root);
    expect(cluster.style.getPropertyValue(BANQI_RAIL_ALIGN_VAR)).toBe('620px');
    // The measurement restores the column's own alignment.
    expect(left?.style.alignSelf).toBe('');
    detach();
  });

  it('ends the table on the underboard and grows the chat to meet it', () => {
    // Planted: the left column and chat end at 631, the underboard panel at
    // 686. Aligning to the left column alone would leave the table 55px short.
    const { root, cluster } = mountShell(631, 300, { underboardBottom: 686, chat: 'auto' });
    const detach = attachBanqiRailAlign(root);
    expect(cluster.style.getPropertyValue(BANQI_RAIL_ALIGN_VAR)).toBe('686px');
    expect(cluster.style.getPropertyValue(BANQI_CHAT_FILL_VAR)).toBe('395px');
    detach();
  });

  it('leaves a chat sized by hand alone', () => {
    const { root, cluster } = mountShell(631, 300, { underboardBottom: 686, chat: 'manual' });
    const detach = attachBanqiRailAlign(root);
    expect(cluster.style.getPropertyValue(BANQI_RAIL_ALIGN_VAR)).toBe('686px');
    expect(cluster.style.getPropertyValue(BANQI_CHAT_FILL_VAR)).toBe('');
    detach();
  });

  it('follows a left column that ends below the underboard', () => {
    const { root, cluster } = mountShell(900, 300, { underboardBottom: 686, chat: 'auto' });
    const detach = attachBanqiRailAlign(root);
    expect(cluster.style.getPropertyValue(BANQI_RAIL_ALIGN_VAR)).toBe('900px');
    expect(cluster.style.getPropertyValue(BANQI_CHAT_FILL_VAR)).toBe('');
    detach();
  });

  it('floors the table at the board height', () => {
    const { root, cluster } = mountShell(620, 700);
    const detach = attachBanqiRailAlign(root);
    expect(cluster.style.getPropertyValue(BANQI_RAIL_ALIGN_VAR)).toBe('700px');
    detach();
  });

  it('falls back to the CSS rule with no left column', () => {
    const { root, cluster } = mountShell(null);
    const detach = attachBanqiRailAlign(root);
    expect(cluster.style.getPropertyValue(BANQI_RAIL_ALIGN_VAR)).toBe('');
    detach();
  });

  it('falls back to the CSS rule below 800px', () => {
    desktop = false;
    const { root, cluster } = mountShell(620);
    const detach = attachBanqiRailAlign(root);
    expect(cluster.style.getPropertyValue(BANQI_RAIL_ALIGN_VAR)).toBe('');
    detach();
  });

  it('observes the left column and disconnects on teardown', () => {
    const { root, cluster, left } = mountShell(620);
    const detach = attachBanqiRailAlign(root);
    expect(observers).toHaveLength(1);
    expect(observers[0]?.targets).toContain(left);
    detach();
    expect(observers[0]?.disconnect).toHaveBeenCalled();
    expect(cluster.style.getPropertyValue(BANQI_RAIL_ALIGN_VAR)).toBe('');
  });
});
