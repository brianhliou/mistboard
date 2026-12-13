import type { Color, PieceRole } from '@mistboard/game';
import { type CapturedLook, currentCapturedLook } from './captured-look.js';
import { sortCaptureRoles } from './captures.js';
import './captured-looks.css';

export type CaptureRowInput = {
  capturedColor: Color;
  capturedRoles: PieceRole[];
};

export function captureRow(
  capturedRoles: PieceRole[],
  capturedColor: Color,
  look: CapturedLook = currentCapturedLook(),
): HTMLDivElement | null {
  return combinedCaptureRow([{ capturedRoles, capturedColor }], look);
}

export function combinedCaptureRow(
  inputs: CaptureRowInput[],
  look: CapturedLook = currentCapturedLook(),
): HTMLDivElement | null {
  const row = document.createElement('div');
  row.className = 'captures-row';
  if (look !== 'current') row.dataset.capturedLook = look;
  for (const input of inputs) {
    appendCaptureGroups(row, input.capturedRoles, input.capturedColor, look);
  }
  return row.children.length > 0 ? row : null;
}

function appendCaptureGroups(
  row: HTMLDivElement,
  capturedRoles: PieceRole[],
  capturedColor: Color,
  look: CapturedLook,
): void {
  for (const group of groupedCaptureRoles(capturedRoles)) {
    if (look === 'a') row.append(captureStackEl(group.role, capturedColor, group.count));
    else if (look === 'b') row.append(captureTallyEl(group.role, capturedColor, group.count));
    else row.append(capturePieceEl(group.role, capturedColor, group.count));
  }
}

function groupedCaptureRoles(
  capturedRoles: PieceRole[],
): Array<{ role: PieceRole; count: number }> {
  const groups: Array<{ role: PieceRole; count: number }> = [];
  for (const role of sortCaptureRoles(capturedRoles)) {
    const last = groups.at(-1);
    if (last?.role === role) {
      last.count += 1;
    } else {
      groups.push({ role, count: 1 });
    }
  }
  return groups;
}

function groupLabel(role: PieceRole, color: Color, count: number): string {
  return count > 1 ? `${color} ${role} x${count}` : `${color} ${role}`;
}

// Builds a chessground-styled piece sprite for capture rows. The outer span
// carries the cg-wrap class so chessground.cburnett.css applies its
// background-image rules; the inner <piece> element matches chessground's
// .role.color selector.
function capturePieceEl(role: PieceRole, color: Color, count: number): HTMLSpanElement {
  const wrap = bareCapturePiece(role, color);
  if (count > 1) wrap.classList.add('has-count');
  wrap.setAttribute('aria-label', groupLabel(role, color, count));
  if (count > 1) {
    const badge = document.createElement('span');
    badge.className = 'captures-count-badge';
    badge.textContent = String(count);
    badge.setAttribute('aria-hidden', 'true');
    wrap.append(badge);
  }
  return wrap;
}

function bareCapturePiece(role: PieceRole, color: Color): HTMLSpanElement {
  const wrap = document.createElement('span');
  wrap.className = 'captures-piece cg-wrap';
  const piece = document.createElement('piece');
  piece.className = `${color} ${role}`;
  wrap.append(piece);
  return wrap;
}

// Look A: every captured piece is drawn, and repeats of a role overlap as a
// stack (lichess style) instead of carrying a count badge.
function captureStackEl(role: PieceRole, color: Color, count: number): HTMLSpanElement {
  const stack = document.createElement('span');
  stack.className = 'captures-stack';
  stack.dataset.count = String(count);
  stack.setAttribute('role', 'img');
  stack.setAttribute('aria-label', groupLabel(role, color, count));
  for (let i = 0; i < count; i += 1) {
    const piece = bareCapturePiece(role, color);
    piece.setAttribute('aria-hidden', 'true');
    stack.append(piece);
  }
  return stack;
}

// Look B: one glyph per role on a shared tray, with a muted "×2" for repeats.
function captureTallyEl(role: PieceRole, color: Color, count: number): HTMLSpanElement {
  const group = document.createElement('span');
  group.className = 'captures-group';
  group.setAttribute('role', 'img');
  group.setAttribute('aria-label', groupLabel(role, color, count));
  const piece = bareCapturePiece(role, color);
  piece.setAttribute('aria-hidden', 'true');
  group.append(piece);
  if (count > 1) {
    const tally = document.createElement('span');
    tally.className = 'captures-tally';
    tally.textContent = `×${count}`;
    tally.setAttribute('aria-hidden', 'true');
    group.append(tally);
  }
  return group;
}
