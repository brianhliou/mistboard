import { describe, expect, it } from 'vitest';
import { fitStudyNoteExcerpt } from './study-move-note.js';

function noteBox(boxHeight: number, textHeight: number) {
  const box = document.createElement('button');
  box.style.padding = '4px 12px';
  const excerpt = document.createElement('span');
  excerpt.style.lineHeight = '24px';
  excerpt.textContent = 'A move note.';
  box.append(excerpt);
  document.body.append(box);
  Object.defineProperty(box, 'clientHeight', { value: boxHeight });
  Object.defineProperty(excerpt, 'scrollHeight', { value: textHeight });
  return excerpt;
}

describe('fitStudyNoteExcerpt', () => {
  it('ends a note too long for its box on the last whole line that fits', () => {
    // 234px box, 8px padding: 226px of room holds 9 lines of 24px, the 10th
    // would be sliced in half.
    const excerpt = noteBox(234, 240);
    fitStudyNoteExcerpt(excerpt);
    expect(excerpt.classList.contains('study-move-note__excerpt--clamped')).toBe(true);
    expect(excerpt.style.getPropertyValue('--study-note-lines')).toBe('9');
  });

  it('leaves a note that fits unclamped, and releases a stale clamp', () => {
    const excerpt = noteBox(234, 120);
    excerpt.classList.add('study-move-note__excerpt--clamped');
    excerpt.style.setProperty('--study-note-lines', '3');
    fitStudyNoteExcerpt(excerpt);
    expect(excerpt.classList.contains('study-move-note__excerpt--clamped')).toBe(false);
    expect(excerpt.style.getPropertyValue('--study-note-lines')).toBe('');
  });

  it('keeps at least one line in the smallest box', () => {
    const excerpt = noteBox(30, 240);
    fitStudyNoteExcerpt(excerpt);
    expect(excerpt.style.getPropertyValue('--study-note-lines')).toBe('1');
  });
});
