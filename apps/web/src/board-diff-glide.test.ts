import { afterEach, describe, expect, it, vi } from 'vitest';
import { glideChangedPieces, pieceSlotKey, snapshotPieceSlots } from './board-diff-glide.js';

// A board drawn as keyed slots, glided from one drawing to the next with no
// move to go by (#1286). happy-dom has no layout: a slot's box is placed from
// its square, and animate() records who was asked to move.

const animated: Element[] = [];

function stubMotion(): void {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const square = /^([a-z])(\d+)$/.exec(this.getAttribute('data-piece-square') ?? '');
    const x = square ? (square[1]!.charCodeAt(0) - 97) * 10 : 0;
    const y = square ? (10 - Number(square[2])) * 10 : 0;
    const size = square ? 10 : 0;
    return { left: x, top: y, width: size, height: size } as DOMRect;
  });
  Object.defineProperty(Element.prototype, 'animate', {
    configurable: true,
    writable: true,
    value(this: Element) {
      animated.push(this);
      return new EventTarget();
    },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  delete (Element.prototype as { animate?: unknown }).animate;
  animated.length = 0;
  document.body.replaceChildren();
});

function board(slots: string): HTMLElement {
  const host = document.createElement('div');
  host.innerHTML = `<svg viewBox="0 0 100 100"><g>${slots}</g></svg>`;
  document.body.append(host);
  return host;
}
const tile = (square: string, inner: string, cls = 'slot') =>
  `<g class="${cls}" data-piece-square="${square}">${inner}</g>`;
const redraw = (host: HTMLElement, slots: string) => {
  host.querySelector('g')!.innerHTML = slots;
};
const glided = () => animated.map((el) => el.getAttribute('data-piece-square')).sort();

describe('glide every piece that differs between two drawings', () => {
  it('a piece keys by what it looks like, wherever it stands', () => {
    const host = board(
      tile('a1', '<circle cx="5" cy="95" r="4" class="red"/>', 'slot slot--selected') +
        tile('c3', '<circle cx="25" cy="75" r="4" class="red"/>') +
        tile('d4', '<circle cx="35" cy="65" r="4" class="black"/>') +
        tile(
          'e5',
          '<circle cx="45" cy="55" r="4" class="red"/><text class="facedown-face">R</text>',
        ),
    );
    const [a1, c3, d4, e5] = [...host.querySelectorAll('[data-piece-square]')];
    expect(pieceSlotKey(a1!)).toBe(pieceSlotKey(c3!));
    expect(pieceSlotKey(c3!)).not.toBe(pieceSlotKey(d4!));
    // A ghost face over a face-down tile never makes it a different piece.
    expect(pieceSlotKey(e5!)).toBe(pieceSlotKey(c3!));
  });

  it('a slot that is its own drawing keys by its colour', () => {
    const host = board(
      '<circle data-piece-square="a1" class="stone stone--black" cx="5" cy="95"/>' +
        '<circle data-piece-square="b1" class="stone stone--white" cx="15" cy="95"/>' +
        '<circle data-piece-square="c1" class="stone stone--black" cx="25" cy="95"/>',
    );
    const [a1, b1, c1] = [...host.querySelectorAll('[data-piece-square]')];
    expect(pieceSlotKey(a1!)).toBe(pieceSlotKey(c1!));
    expect(pieceSlotKey(a1!)).not.toBe(pieceSlotKey(b1!));
  });

  it('pieces that moved glide, pieces that stayed do not, new ones appear', () => {
    stubMotion();
    const horse = '<use href="#horse-1"/>';
    const host = board(tile('a1', horse) + tile('h1', '<use href="#king-1"/>'));
    const before = snapshotPieceSlots(host);
    expect(before[0]!.key).not.toBe(before[1]!.key);
    redraw(
      host,
      tile('b3', '<use href="#horse-2"/>') +
        tile('h1', '<use href="#king-2"/>') +
        tile('e5', '<rect/>'),
    );
    expect(glideChangedPieces(host, before, 200)).toBe(1);
    expect(glided()).toEqual(['b3']);
  });

  it('two occupied squares never trade pieces that look alike', () => {
    stubMotion();
    const back = '<circle r="4" class="back"/>';
    const host = board(tile('a1', '<text>R</text>') + tile('b1', back));
    const before = snapshotPieceSlots(host);
    // a1 turned back down, b1 turned up: no tile slides from b1 to a1.
    redraw(host, tile('a1', back) + tile('b1', '<text>K</text>'));
    expect(glideChangedPieces(host, before, 200)).toBe(0);
  });

  it('no glide at duration 0', () => {
    stubMotion();
    const host = board(tile('a1', '<rect/>'));
    const before = snapshotPieceSlots(host);
    redraw(host, tile('c3', '<rect/>'));
    expect(glideChangedPieces(host, before, 0)).toBe(0);
    expect(animated).toEqual([]);
  });
});
