// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  attachBanqiRailAlign,
  BANQI_RAIL_ALIGN_VAR,
  banqiAlignedTableHeight,
} from './banqi-rail-align.js';

// #1446: on desktop the Banqi move table plus its playback row ends on the left
// column's bottom line, never shorter than the board.

describe('banqiAlignedTableHeight', () => {
  it('ends the table and playback row on a 620px left column', () => {
    // Left column from 0 to 620; the table starts at 0 and the playback row
    // (12px gap plus a 34px row) sits under it.
    const height = banqiAlignedTableHeight({
      leftBottom: 620,
      tableTop: 0,
      tail: 46,
      boardHeight: 300,
    });
    expect(height).toBe(574);
    expect(0 + height + 46).toBe(620);
  });

  it('never goes below the board height', () => {
    expect(
      banqiAlignedTableHeight({ leftBottom: 620, tableTop: 0, tail: 46, boardHeight: 600 }),
    ).toBe(600);
    // A left column shorter than the board still gives the board height.
    expect(
      banqiAlignedTableHeight({ leftBottom: 200, tableTop: 0, tail: 46, boardHeight: 300 }),
    ).toBe(300);
  });

  it('measures from where the table starts', () => {
    expect(
      banqiAlignedTableHeight({ leftBottom: 711, tableTop: 91, tail: 46, boardHeight: 300 }),
    ).toBe(574);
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
  function mountShell(leftContent: number | null, boardHeight = 300) {
    const root = document.createElement('div');
    root.innerHTML = `
      <div class="review-shell banqi-review">
        <div class="review-shell__cluster">
          ${leftContent === null ? '' : '<aside class="review-shell__left"><div class="review-rail-group"><div class="chat"></div></div></aside>'}
          <div class="review-shell__center"></div>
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
    const cluster = root.querySelector<HTMLElement>('.review-shell__cluster')!;
    return { root, cluster, left, tableBox };
  }

  it('sets the table height from the left column content, not its stretched box', () => {
    const { root, cluster, left } = mountShell(620);
    const detach = attachBanqiRailAlign(root);
    expect(cluster.style.getPropertyValue(BANQI_RAIL_ALIGN_VAR)).toBe('574px');
    // The measurement restores the column's own alignment.
    expect(left?.style.alignSelf).toBe('');
    detach();
  });

  it('floors the table at the board height', () => {
    const { root, cluster } = mountShell(620, 600);
    const detach = attachBanqiRailAlign(root);
    expect(cluster.style.getPropertyValue(BANQI_RAIL_ALIGN_VAR)).toBe('600px');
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
