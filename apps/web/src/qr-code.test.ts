import { describe, expect, it } from 'vitest';
import { encodeQr, qrPenalty, qrSvg } from './qr-code.js';

// Reference matrices from the `qrcode` npm package (byte mode, level M, its own
// mask choice), generated once for #1462 and pasted here: '#' is a dark module.
// Both encoders pick the same mask for these inputs.

const ROOM_URL =
  'https://mistboard.com/room/xq_b7e6dbaf-2132-44b0-8248-77330744dc5f?utm_source=qr&utm_medium=qr&utm_campaign=friend-invite';

// Version 7 (45 x 45), mask 2: a QR of a real invite link, 121 characters.
const ROOM_URL_MATRIX = [
  '#######..##......#.......#.#######..#.#######',
  '#.....#....#.#.####...#####....##..#..#.....#',
  '#.###.#.###.###.###..#.#.#..###.##.#..#.###.#',
  '#.###.#.##..#.#.#####.##.#.#..##...##.#.###.#',
  '#.###.#.##.##......#######.#..###.###.#.###.#',
  '#.....#.##.#.##..##.#...#.####.#.#....#.....#',
  '#######.#.#.#.#.#.#.#.#.#.#.#.#.#.#.#.#######',
  '........#....##.###.#...#####.#.#.#.#........',
  '#.#####......####.#.#######..#.#...##.#####..',
  '##..#...#.#.####..#.#.#..#..###.#..##...#####',
  '.#...##..##.##.#..#.#..##.##.....#######.#.#.',
  '..####..##...###.###...##..###.###.#...####..',
  '..#...#..........##..##...#......###..#.....#',
  '#........##...######..#.......##.#..##.#.####',
  '#..####...##..#.##############.##.###.#...##.',
  '....#..#..##.....#.#...#.#.##.#.#.##.##.####.',
  '.###..##.#..#..#..##..##.#.#.###..#..###.....',
  '..#.#...#.#..#.#.#..#.##.#.####.#..###.##.#.#',
  '####.####.###..###.##.#.####.#....##.##....#.',
  '.......##..##.#.###....####.###.#.##.####.#..',
  '....#####.##.#.#..#######.##..##....#####..#.',
  '###.#...#....#..##.##...##...###...##...#####',
  '.####.#.####.#.###..#.#.#.#.#...#.###.#.#.#..',
  '.#.##...#..######...#...###########.#...###.#',
  '...######.#..#...#.#######...###...#######...',
  '#.###..#..#.#...#.######...##.##...###...##.#',
  '.######.#..#.....##.#.....#.##.#..#.##.#.###.',
  '.##.#..#.###.#.###.##.####.###..##.#.#....##.',
  '.#..###...#...##.#.###.......##.....#.#.##..#',
  '#..###...###...#.####.#.#..####.##....#...###',
  '.##.#.#..###..#.#...#....###......#.#..#.#.#.',
  '.#.........#.#.#.......###..#.#.##.##.##..##.',
  '###.####.##..#.###.#...##......#..#.#...##.##',
  '#..###.#....#...#..#####.#...##....#.#...####',
  '....#.#####....####....##.##...#.##.##.......',
  '.####...#.####......######.##.#.##.##.#..##..',
  '#..##.###..#.###....#####..#...#.#..######.#.',
  '........###.#####..##...#..#..##...##...###.#',
  '#######..#.#......###.#.#.##.#...####.#.#.##.',
  '#.....#.#.#..##..#..#...######.###.##...#####',
  '#.###.#.##..##....#.########.###..########.##',
  '#.###.#.########...##..###.#.####....#.######',
  '#.###.#.###..##......###.##..#.##.####.....#.',
  '#.....#......#####..#.#...#.######.#.#...##..',
  '#######.#..#.###.#......#.........##.##....#.',
];

// Version 2 (25 x 25), mask 2.
const HOME_MATRIX = [
  '#######...#.##....#######',
  '#.....#..###.###..#.....#',
  '#.###.#.#.#.#..##.#.###.#',
  '#.###.#.##..####..#.###.#',
  '#.###.#.#.###...#.#.###.#',
  '#.....#.#.####.#..#.....#',
  '#######.#.#.#.#.#.#######',
  '........###.#.#..........',
  '#.#####...#######.#####..',
  '..#.#..##.####..#..#...#.',
  '..#..###..#..####..#.#.##',
  '##..#.....###.##.####...#',
  '...##.##.#.#.###.##.#.###',
  '#.......#.#.##..##.#.#.#.',
  '#.#..###.#....###.####.##',
  '#...##.####.#.#.##.##...#',
  '#.##.####...##..#####.#..',
  '........###..#.##...##...',
  '#######...#####.#.#.#.###',
  '#.....#.#..#..#.#...##...',
  '#.###.#.####...######.###',
  '#.###.#.###.##.####.#####',
  '#.###.#.#.#..###.#...##.#',
  '#.....#.....##.#######..#',
  '#######.##..#.#...#######',
];

const rows = (modules: boolean[][]) =>
  modules.map((row) => row.map((dark) => (dark ? '#' : '.')).join(''));

describe('encodeQr', () => {
  it('matches a reference encoder on an invite link of the real length', () => {
    const code = encodeQr(ROOM_URL, 'M');
    expect(code.version).toBe(7);
    expect(code.size).toBe(45);
    expect(code.mask).toBe(2);
    expect(rows(code.modules)).toEqual(ROOM_URL_MATRIX);
  });

  it('matches a reference encoder on a short link', () => {
    const code = encodeQr('https://mistboard.com/', 'M');
    expect(code.version).toBe(2);
    expect(rows(code.modules)).toEqual(HOME_MATRIX);
  });

  it('takes the smallest version that holds the text, and refuses text past version 40', () => {
    // Level M byte capacity: version 1 holds 14 bytes, version 2 holds 26.
    expect(encodeQr('a'.repeat(14), 'M').version).toBe(1);
    expect(encodeQr('a'.repeat(15), 'M').version).toBe(2);
    expect(encodeQr('a'.repeat(2331), 'M').version).toBe(40);
    expect(() => encodeQr('a'.repeat(2332), 'M')).toThrow(/too long/);
  });

  it('keeps the finder patterns and the dark module in every mask', () => {
    for (let mask = 0; mask < 8; mask++) {
      const code = encodeQr(ROOM_URL, 'M', mask);
      const r = rows(code.modules);
      expect(r[0]!.slice(0, 7)).toBe('#######');
      expect(r[1]!.slice(0, 7)).toBe('#.....#');
      expect(r[3]!.slice(0, 7)).toBe('#.###.#');
      expect(r[0]!.slice(-7)).toBe('#######');
      expect(r[code.size - 1]!.slice(0, 7)).toBe('#######');
      expect(code.modules[code.size - 8]![8]).toBe(true);
    }
  });

  it('picks the mask with the lowest penalty', () => {
    const chosen = encodeQr(ROOM_URL, 'M');
    const best = Math.min(
      ...Array.from({ length: 8 }, (_, m) => qrPenalty(encodeQr(ROOM_URL, 'M', m).modules)),
    );
    expect(qrPenalty(chosen.modules)).toBe(best);
  });
});

describe('qrSvg', () => {
  it('draws dark modules on a white square that includes the quiet zone', () => {
    const code = encodeQr(ROOM_URL, 'M');
    const svg = qrSvg(code, 'QR code');
    expect(svg.getAttribute('viewBox')).toBe('0 0 53 53');
    expect(svg.getAttribute('aria-label')).toBe('QR code');
    const rect = svg.querySelector('rect');
    expect(rect?.getAttribute('fill')).toBe('#fff');
    expect(rect?.getAttribute('width')).toBe('53');
    expect(svg.querySelector('path')?.getAttribute('fill')).toBe('#000');
    // The path's runs cover exactly the dark modules, offset by the quiet zone.
    const drawn = new Set<string>();
    for (const [, x, y, run] of (svg.querySelector('path')?.getAttribute('d') ?? '').matchAll(
      /M(\d+) (\d+)h(\d+)v1h-\d+z/g,
    )) {
      for (let k = 0; k < Number(run); k++) drawn.add(`${Number(x) - 4 + k},${Number(y) - 4}`);
    }
    const dark = new Set<string>();
    code.modules.forEach((row, y) => {
      row.forEach((on, x) => {
        if (on) dark.add(`${x},${y}`);
      });
    });
    expect(drawn).toEqual(dark);
  });
});
