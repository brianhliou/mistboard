// Glide a board from whatever it showed to whatever it shows now, with no move
// to go by (#1286 follow-up): the engine-line hover board jumps between lines
// and several moves at a time, and every piece that differs slides from where
// it was to where it now is, at once.
//
// Read before the render with `snapshotPieceSlots`, glide after it with
// `glideChangedPieces`. Pieces are the keyed `[data-piece-square]` slots every
// SVG board draws (board-anim.ts contract). A piece is known only by what its
// drawing already shows, so this reads nothing the board did not draw:
//   - the key is the slot's markup with its position taken out, which for a
//     face-down tile is the back (and whatever the back shows, its colour);
//   - a ghost face drawn over a face-down tile on a finished game's review
//     (`.facedown-face`) and the slot's own classes are left out of the key, so
//     a tile is never paired by what is under it;
//   - nothing is written to the DOM but a Web Animations transform.
// Never use it on a fog board: a fogged diff can imply a path the server hid
// (board-anim.ts). Placement boards (gomoku) should not use it either: a stone
// never moves, so nothing should slide.

import { glideSvgPiece } from './board-anim.js';

/** One drawn piece: its square, what it looks like, and its centre relative to
 *  the host's top-left in screen pixels (where it is seen, mid-glide included). */
export interface PieceSlotSnapshot {
  square: string;
  key: string;
  x: number;
  y: number;
}

// Attributes that say where a drawing is, not what it is.
const POSITION_ATTRIBUTES = new Set([
  'x',
  'y',
  'cx',
  'cy',
  'x1',
  'y1',
  'x2',
  'y2',
  'd',
  'points',
  'transform',
  'transform-origin',
  'style',
  'id',
  'data-piece-square',
]);

/** What a slot's piece looks like, wherever it stands: its markup without the
 *  position attributes, the per-render ids it refers to, the slot's own
 *  classes (selection, peek and reveal states) or any ghost face. */
export function pieceSlotKey(slot: Element): string {
  const parts: string[] = [];
  const walk = (el: Element): void => {
    if (el.classList.contains('facedown-face')) return;
    const attrs: string[] = [];
    for (const attr of Array.from(el.attributes)) {
      if (POSITION_ATTRIBUTES.has(attr.name)) continue;
      // A reference to a per-render id (`#dark-chess-live-12-clip`) keeps its
      // name without the counter.
      const value = attr.value.replace(/#[\w-]+/g, (ref) => ref.replace(/\d+/g, ''));
      attrs.push(`${attr.name}=${value}`);
    }
    attrs.sort();
    parts.push(`<${el.tagName.toLowerCase()} ${attrs.join(' ')}>`);
    for (const node of Array.from(el.childNodes)) {
      if (node.nodeType === 1) walk(node as Element);
      else if (node.nodeType === 3) {
        const text = node.textContent?.trim();
        if (text) parts.push(text);
      }
    }
    parts.push('</>');
  };
  // A slot that is itself the drawing (a gomoku stone) is keyed whole.
  if (slot.children.length === 0) walk(slot);
  else for (const child of Array.from(slot.children)) walk(child);
  return parts.join('');
}

function pieceSlots(host: ParentNode): Element[] {
  return Array.from(host.querySelectorAll('[data-piece-square]'));
}

function centreIn(host: Element, el: Element): { x: number; y: number } {
  const origin = host.getBoundingClientRect();
  const box = el.getBoundingClientRect();
  return {
    x: box.left + box.width / 2 - origin.left,
    y: box.top + box.height / 2 - origin.top,
  };
}

/** Every piece on the board as it is seen now. Call before the render. */
export function snapshotPieceSlots(host: HTMLElement): PieceSlotSnapshot[] {
  return pieceSlots(host).map((slot) => ({
    square: slot.getAttribute('data-piece-square') ?? '',
    key: pieceSlotKey(slot),
    ...centreIn(host, slot),
  }));
}

type Matrix = { a: number; b: number; c: number; d: number };

// Screen pixels to the slot's own user units: a CSS transform on an SVG
// element is in its parent's user space.
function screenToLocal(slot: Element): (dx: number, dy: number) => [number, number] {
  const parent = slot.parentNode as (Element & { getScreenCTM?: () => Matrix | null }) | null;
  const ctm = typeof parent?.getScreenCTM === 'function' ? parent.getScreenCTM() : null;
  if (ctm) {
    const det = ctm.a * ctm.d - ctm.b * ctm.c;
    if (det !== 0 && Number.isFinite(det)) {
      return (dx, dy) => [(ctm.d * dx - ctm.c * dy) / det, (-ctm.b * dx + ctm.a * dy) / det];
    }
  }
  const svg = slot.parentElement?.closest('svg') ?? null;
  const viewBox = svg
    ?.getAttribute('viewBox')
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  const width = svg?.getBoundingClientRect().width ?? 0;
  if (viewBox && viewBox.length === 4 && viewBox[2]! > 0 && width > 0) {
    const scale = viewBox[2]! / width;
    return (dx, dy) => [dx * scale, dy * scale];
  }
  return (dx, dy) => [dx, dy];
}

/**
 * After the render: pair each drawn piece with one from `before` that looks
 * the same, and glide it from where that one was. A piece still on its own
 * square keeps its pair (and finishes any glide it was in); the rest pair
 * nearest first, never as a swap of two occupied squares. A piece with no
 * pair just appears; one left over is gone.
 * Returns how many pieces glide. No-op at duration 0 (reduced motion, the
 * 'none' pref) and without Web Animations.
 */
export function glideChangedPieces(
  host: HTMLElement,
  before: readonly PieceSlotSnapshot[],
  durationMs: number,
): number {
  if (durationMs <= 0 || before.length === 0) return 0;
  const after = pieceSlots(host).map((el) => ({
    el,
    square: el.getAttribute('data-piece-square') ?? '',
    key: pieceSlotKey(el),
    ...centreIn(host, el),
  }));
  const usedBefore = new Set<number>();
  const pairs: Array<{ to: (typeof after)[number]; from: PieceSlotSnapshot }> = [];
  const open: Array<(typeof after)[number]> = [];
  for (const piece of after) {
    const index = before.findIndex(
      (old, i) => !usedBefore.has(i) && old.square === piece.square && old.key === piece.key,
    );
    if (index >= 0) {
      usedBefore.add(index);
      pairs.push({ to: piece, from: before[index]! });
    } else {
      open.push(piece);
    }
  }
  // A piece that lands where something stood and leaves a square something
  // now holds is two pieces changing places, not one moving (two banqi tiles,
  // one turned back down and the other up): those appear where they are.
  const heldBefore = new Set(before.map((old) => old.square));
  const heldAfter = new Set(after.map((piece) => piece.square));
  const candidates: Array<{ to: number; from: number; distance: number }> = [];
  open.forEach((piece, to) => {
    before.forEach((old, from) => {
      if (usedBefore.has(from) || old.key !== piece.key) return;
      if (heldBefore.has(piece.square) && heldAfter.has(old.square)) return;
      candidates.push({ to, from, distance: Math.hypot(old.x - piece.x, old.y - piece.y) });
    });
  });
  candidates.sort((p, q) => p.distance - q.distance);
  const pairedOpen = new Set<number>();
  for (const { to, from } of candidates) {
    if (pairedOpen.has(to) || usedBefore.has(from)) continue;
    pairedOpen.add(to);
    usedBefore.add(from);
    pairs.push({ to: open[to]!, from: before[from]! });
  }
  let glides = 0;
  for (const { to, from } of pairs) {
    const dx = from.x - to.x;
    const dy = from.y - to.y;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
    const [ux, uy] = screenToLocal(to.el)(dx, dy);
    glideSvgPiece(to.el, ux, uy, durationMs);
    glides += 1;
  }
  return glides;
}
