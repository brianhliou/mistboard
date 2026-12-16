// Figures for the Misty memory post. Every length drawn here comes from
// misty-memory-data.ts (measured, counted or worked out from the engine's code,
// as noted there), and the post's test reads the figures' text, so a label cannot
// drift from the record. storageSvg is the one worked example: ten positions, at
// the real set's share of empty slots. Every other figure is to scale.
//
// House chart pattern (ten-thousand-games-chart.ts): a 440-wide viewBox keeps
// labels near 10px on a phone, max-width stops them growing on a desktop, text
// is currentColor.

import {
  EXAMPLE_NEW_RECORD,
  EXAMPLE_OLD_RECORD,
  FIXED_UPDATE_PARTS,
  HEAVY_GAMES,
  MISTY_MEMORY,
  NEW_RECORD_PARTS,
  OLD_RECORD_PARTS,
  OLD_SET_EMPTY_MILLIONS,
  ORIGINAL_UPDATE_PARTS,
  REPEATED_BYTES,
  SLOT_EXAMPLE,
} from './misty-memory-data.js';

const WIDTH = 440;
const X0 = 8;
const PLOT = WIDTH - 2 * X0;
const FONT = 'font-family="system-ui, sans-serif"';
const BEFORE = '#c2410c';
const AFTER = '#0b8a5e';
const EXTRA = '#b7791f';
const EMPTY = '#8a94a3';
const REPEATED = BEFORE;

const fmt = (n: number): string => n.toLocaleString('en-US');

function open(height: number, label: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${height}" style="display:block;width:100%;max-width:560px;margin:0 auto" role="img" aria-label="${label}">`;
}

function text(x: number, y: number, body: string, attrs = ''): string {
  // An attribute given in attrs replaces the default: a repeated attribute is
  // ignored by HTML parsing and an error in SVG files.
  const size = attrs.includes('font-size=') ? '' : 'font-size="11" ';
  const ink = /(^|\s)fill=/.test(attrs) ? '' : 'fill="currentColor" ';
  return `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" ${FONT} ${size}${ink}${attrs}>${body}</text>`;
}

function bar(x: number, y: number, w: number, h: number, fill: string, title: string): string {
  return `<rect x="${x.toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="${h}" rx="2" fill="${fill}"><title>${title}</title></rect>`;
}

function legend(y: number, items: { color: string; label: string }[]): string {
  let x = X0;
  return items
    .map(({ color, label }) => {
      const out = `<rect x="${x}" y="${y - 9}" width="10" height="10" rx="2" fill="${color}"/>${text(x + 15, y, label)}`;
      x += 15 + label.length * 6 + 18;
      return out;
    })
    .join('');
}

/** Peak memory of the four heavy games, before and after, with the budget line. Measured. */
export function peakMemoryChartSvg(): string {
  const x0 = 66;
  const limitMb = MISTY_MEMORY.budgetGb * 1000;
  const sx = (mb: number) => ((WIDTH - x0 - X0) * mb) / limitMb;
  const rowH = 44;
  const top = 42;
  const height = top + HEAVY_GAMES.length * rowH + 4;
  const limitX = x0 + sx(limitMb);
  const rows = HEAVY_GAMES.map((g, i) => {
    const y = top + i * rowH;
    return [
      text(X0, y + 21, `Game ${g.seed}`, 'font-weight="600"'),
      bar(x0, y, sx(g.beforeMb), 16, BEFORE, `Game ${g.seed} before: ${fmt(g.beforeMb)} MB`),
      text(x0 + sx(g.beforeMb) - 6, y + 12, `${fmt(g.beforeMb)} MB`, 'text-anchor="end" fill="#fff" font-weight="600"'),
      bar(x0, y + 18, sx(g.afterMb), 16, AFTER, `Game ${g.seed} after: ${fmt(g.afterMb)} MB`),
      text(x0 + sx(g.afterMb) + 5, y + 30, `${fmt(g.afterMb)} MB`),
    ].join('');
  });
  return [
    open(
      height,
      `Peak memory of the four heaviest bench games: up to ${fmt(MISTY_MEMORY.heaviestBeforeMb)} MB before, at most ${fmt(MISTY_MEMORY.heaviestAfterMb)} MB after`,
    ),
    legend(14, [
      { color: BEFORE, label: 'Before' },
      { color: AFTER, label: 'After all three fixes' },
    ]),
    `<line x1="${limitX}" y1="${top - 8}" x2="${limitX}" y2="${height - 2}" stroke="currentColor" stroke-opacity="0.55" stroke-width="1.5" stroke-dasharray="4 3"/>`,
    text(limitX, top - 12, `${MISTY_MEMORY.budgetGb} GB budget`, 'text-anchor="end" opacity="0.8"'),
    ...rows,
    '</svg>',
  ].join('');
}

/** What one full update held: the part Misty needed and three kinds of waste,
 *  above the same update after the fixes, on one scale. Worked out. */
export function whereItWentSvg(): string {
  const before = ORIGINAL_UPDATE_PARTS;
  const total = before.needed + before.extra + before.empty + before.repeated;
  const totalAfter = FIXED_UPDATE_PARTS.needed + FIXED_UPDATE_PARTS.extra;
  const sx = (mb: number) => (PLOT * mb) / total;
  const { capMillions: cap, bytesBefore, bytesAfter } = MISTY_MEMORY;
  const parts = [
    { mb: before.needed, color: AFTER, label: 'What Misty needs', what: `two lists of ${cap} million positions, ${bytesAfter} bytes each`, fix: '' },
    { mb: before.extra, color: EXTRA, label: 'Positions over the limit', what: `${cap} million too many, ${bytesBefore} bytes each`, fix: 'Fix 1' },
    { mb: before.empty, color: EMPTY, label: 'Empty slots', what: `${OLD_SET_EMPTY_MILLIONS} million spare places with nothing in them`, fix: 'Fix 2' },
    { mb: before.repeated, color: REPEATED, label: 'Repeats and padding', what: `${REPEATED_BYTES} bytes of every position, in both lists`, fix: 'Fix 3' },
  ];
  let x = X0;
  const segments = parts
    .map((p) => {
      const w = sx(p.mb);
      const out = bar(x, 20, w - 2, 30, p.color, `${p.label}: ${fmt(p.mb)} MB`);
      x += w;
      return out;
    })
    .join('');
  const rowTop = 72;
  const rowH = 35;
  const rows = parts
    .map((p, i) => {
      const y = rowTop + i * rowH;
      return [
        `<rect x="${X0}" y="${y - 10}" width="12" height="12" rx="2" fill="${p.color}"/>`,
        text(X0 + 19, y, p.label, 'font-weight="600"'),
        text(X0 + 19, y + 14, p.what, 'opacity="0.8"'),
        p.fix ? text(340, y, p.fix, 'text-anchor="end" opacity="0.75"') : '',
        text(WIDTH - X0, y, `${fmt(p.mb)} MB`, 'text-anchor="end" font-weight="600"'),
      ].join('');
    })
    .join('');
  const afterTop = rowTop + parts.length * rowH + 14;
  const neededW = sx(FIXED_UPDATE_PARTS.needed);
  return [
    open(
      afterTop + 42,
      `One update of a full list held ${fmt(total)} MB, of which Misty needed ${fmt(before.needed)} MB. After the fixes it holds ${fmt(totalAfter)} MB.`,
    ),
    text(X0, 13, `Before: ${fmt(total)} MB`, 'font-weight="700"'),
    segments,
    rows,
    text(X0, afterTop, `After: ${fmt(totalAfter)} MB`, 'font-weight="700"'),
    bar(X0, afterTop + 7, neededW - 2, 30, AFTER, `Positions Misty needs: ${fmt(FIXED_UPDATE_PARTS.needed)} MB`),
    bar(X0 + neededW, afterTop + 7, sx(FIXED_UPDATE_PARTS.extra), 30, EXTRA, `Extra positions: ${fmt(FIXED_UPDATE_PARTS.extra)} MB`),
    '</svg>',
  ].join('');
}

/** The pile of new positions just before a clear-out, before and after fix 1, to scale. */
export function pileSvg(): string {
  const { capMillions: cap, oldTrimMillions: oldTrim, newTrimMillions: newTrim } = MISTY_MEMORY;
  const sx = (millions: number) => (PLOT * millions) / oldTrim;
  const row = (y: number, name: string, trim: number, tail: string) =>
    [
      text(X0, y, name, 'font-weight="700"'),
      bar(X0, y + 7, sx(cap) - 2, 28, AFTER, `${cap} million that stay`),
      text(X0 + 8, y + 25, `the ${cap} million lowest numbers`, 'fill="#fff"'),
      bar(X0 + sx(cap), y + 7, sx(trim - cap), 28, EXTRA, `${trim - cap} million that have lost`),
      tail,
    ].join('');
  return [
    open(106, `Misty used to clear out the losing positions at twice its limit of ${cap} million. Now it does at a quarter over.`),
    row(12, 'Before: clears out at twice the limit', oldTrim, text(X0 + sx(cap) + 8, 37, 'already lost', 'fill="#fff"')),
    row(68, 'After: clears out at a quarter over', newTrim, text(X0 + sx(newTrim) + 6, 93, 'already lost')),
    '</svg>',
  ].join('');
}

/** Fix 2 as an example: the same ten positions in a hash set and in a row. */
export function storageSvg(): string {
  const { positions, oldSlots, newSlots } = SLOT_EXAMPLE;
  const step = PLOT / oldSlots;
  const size = step - 3;
  const letters = 'ABCDEFGHIJ'.slice(0, positions);
  // Where each letter sits in the set: scattered, as a hash puts them.
  const scattered = '..F.A..HC..J.BE..G.ID'.slice(0, oldSlots);
  const slot = (i: number, y: number, letter: string, fill: string) => {
    const x = X0 + i * step;
    return letter
      ? bar(x, y, size, size, fill, `Position ${letter}`) + text(x + size / 2, y + size / 2 + 4, letter, 'text-anchor="middle" fill="#fff" font-weight="600" translate="no"')
      : `<rect x="${(x + 0.5).toFixed(1)}" y="${y + 0.5}" width="${(size - 1).toFixed(1)}" height="${(size - 1).toFixed(1)}" rx="2" fill="${EMPTY}" fill-opacity="0.18" stroke="${EMPTY}" stroke-opacity="0.8"><title>Empty slot</title></rect>`;
  };
  // The row holds them in the order they came, with C arriving twice.
  const row = [...'CFAHBC'.slice(0, 6), ...'JEGID'];
  return [
    open(112, `${positions} positions took ${oldSlots} slots in a hash set. In a row they take ${newSlots}, one of them a repeat.`),
    text(X0, 12, `Before: ${oldSlots} slots for ${positions} positions`, 'font-weight="700"'),
    ...[...scattered].map((c, i) => slot(i, 20, c === '.' ? '' : c, AFTER)),
    text(X0, 68, `After: ${newSlots} slots, with no gaps`, 'font-weight="700"'),
    ...row.map((c, i) => slot(i, 76, c, i === 5 ? EXTRA : AFTER)),
    text(X0 + newSlots * step + 6, 89, 'the second C goes when Misty sorts'),
    '</svg>',
  ].join('');
}

/** The bytes of one real position before and after fix 3, one hex digit a cell and
 *  both records at the same scale. The old board field is one digit a square, so
 *  it is laid out as the board. Green is what differs between positions. */
export function exampleBytesSvg(): string {
  const { board, castling, halfmoves, moveNumber, enPassantAndTurn } = EXAMPLE_OLD_RECORD;
  const cell = 14;
  const rowH = 17;
  const top = 42;
  const gap = 12;
  const beforeX = X0;
  const afterX = 290;
  const noteX = beforeX + 8 * cell + 8;
  const boardH = board.length * rowH;
  const row = (x: number, y: number, digits: string, fills: string[]) =>
    [...digits]
      .map((d, i) =>
        d === '·' ? '' : `<rect x="${x + i * cell}" y="${y}" width="${cell - 1}" height="${rowH - 1}" fill="${fills[i]}" fill-opacity="${fills[i] === EMPTY ? 0.22 : 0.9}"/>`,
      )
      .join('') +
    `<text translate="no" x="${[...digits].map((_, i) => x + i * cell + (cell - 1) / 2).join(' ')}" y="${y + 12}" text-anchor="middle" font-family="ui-monospace, Menlo, monospace" font-size="10.5" fill="currentColor">${[...digits]
      .map((d, i) => (fills[i] === EMPTY ? d : `<tspan fill="#fff">${d}</tspan>`))
      .join('')}</text>`;
  const all = (fill: string) => Array<string>(8).fill(fill);
  const side = (d: string) => (d === '0' ? EMPTY : '123456'.includes(d) ? BEFORE : AFTER);
  const rest: [string, string[], string][] = [
    [moveNumber, all(BEFORE), 'move number'],
    [`${enPassantAndTurn}····`, [EMPTY, EMPTY, BEFORE, BEFORE, EMPTY, EMPTY, EMPTY, EMPTY], 'en passant, whose turn'],
    ['········', all(EMPTY), 'filler, never used'],
    [castling[0], all(EMPTY), 'who can castle'],
    [castling[1], all(EMPTY), ''],
    [halfmoves, all(EMPTY), 'count towards a draw'],
  ];
  const note = (x: number, y: number, body: string) => text(x, y, body, 'font-size="10.5" opacity="0.85"');
  const restTop = top + boardH + gap;
  return [
    open(
      restTop + rest.length * rowH + 4,
      `The bytes Misty stores for the board with the knight on c6. Before, ${MISTY_MEMORY.bytesBefore} bytes, with one digit for every square. After, ${MISTY_MEMORY.bytesAfter} bytes.`,
    ),
    text(beforeX, 12, `Before: ${MISTY_MEMORY.bytesBefore} bytes`, 'font-weight="700"'),
    text(afterX, 12, `After: ${MISTY_MEMORY.bytesAfter} bytes`, 'font-weight="700"'),
    note(beforeX, 30, 'the board, one digit a square'),
    note(afterX, 30, 'everything, packed'),
    ...board.map((r, i) => row(beforeX, top + i * rowH, r, [...r].map(side))),
    note(noteX, top + rowH + 4, 'Black’s pieces'),
    note(noteX, top + 4 * rowH + 4, 'empty squares'),
    note(noteX, top + 7 * rowH + 4, 'White’s pieces'),
    ...rest.map(([digits, fills, label], i) => row(beforeX, restTop + i * rowH, digits, fills) + (label ? note(noteX, restTop + i * rowH + 12, label) : '')),
    ...EXAMPLE_NEW_RECORD.map((r, i) =>
      row(afterX, top + i * rowH, r, [...r].map((_, j) => (i === EXAMPLE_NEW_RECORD.length - 1 && j >= 4 ? EMPTY : AFTER))),
    ),
    note(afterX, top + 4 * rowH + 14, 'green: where Black’s'),
    note(afterX, top + 4 * rowH + 28, 'pieces are'),
    note(afterX, top + 4 * rowH + 46, 'grey: castling and'),
    note(afterX, top + 4 * rowH + 60, 'other rules'),
    '</svg>',
  ].join('');
}

/** What one position stores before and after fix 3, one row per kind of fact, to
 *  scale. Sizes are for 16 pieces a side, as on the post's three boards. */
export function recordSvg(): string {
  const before = OLD_RECORD_PARTS;
  const after = NEW_RECORD_PARTS;
  const rows: { name: string; note: string; was: number; now: number | null; fill: string }[] = [
    { name: 'White’s pieces', note: 'Misty’s own', was: before.misty, now: null, fill: REPEATED },
    { name: 'Move number', note: 'and whose turn it is', was: before.shared, now: null, fill: REPEATED },
    { name: 'Black’s pieces', note: 'what the fog is hiding', was: before.opponent, now: after.opponent, fill: AFTER },
    { name: 'Squares with no black piece', note: 'a mark on each, saying so', was: before.otherSquares, now: after.otherSquares, fill: EMPTY },
    { name: 'Castling and other rules', note: 'mostly wasted space before', was: before.rest, now: after.rest, fill: EMPTY },
  ];
  const beforeX = 186;
  const afterX = 322;
  const px = 5.2;
  const rowH = 36;
  const top = 26;
  const totalY = top + rows.length * rowH + 14;
  const cell = (x: number, y: number, bytes: number, fill: string, title: string) =>
    bar(x, y, bytes * px, 22, fill, title) + text(x + bytes * px + 5, y + 15, String(bytes));
  return [
    open(
      totalY + 8,
      `What one position stores. Before, ${MISTY_MEMORY.bytesBefore} bytes, including White’s pieces and the move number. After, those are stored once for the whole list and a position takes ${MISTY_MEMORY.bytesAfter} bytes.`,
    ),
    text(beforeX, 12, 'Before', 'font-weight="700"'),
    // Keyed apart: the bare word "After" already translates as a move label.
    text(afterX, 12, 'After', 'font-weight="700" data-i18n-key="After the fixes"'),
    ...rows.map(({ name, note, was, now, fill }, i) => {
      const y = top + i * rowH;
      return [
        text(X0, y + 9, name, 'font-weight="700" font-size="10.5"'),
        text(X0, y + 22, note, 'opacity="0.75" font-size="10.5"'),
        cell(beforeX, y, was, fill, `${name}: ${was} bytes before`),
        now === null
          ? text(afterX, y + 15, 'once for the list')
          : cell(afterX, y, now, fill, `${name}: ${now} bytes after`),
      ].join('');
    }),
    text(X0, totalY, 'One position', 'font-weight="700"'),
    text(beforeX, totalY, `${MISTY_MEMORY.bytesBefore} bytes`, 'font-weight="700"'),
    text(afterX, totalY, `${MISTY_MEMORY.bytesAfter} bytes`, 'font-weight="700"'),
    '</svg>',
  ].join('');
}
