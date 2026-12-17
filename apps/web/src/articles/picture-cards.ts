// Picture-first card templates for the /blog index, beside the photo + position
// card (photo-board-card.ts). Each card is a picture with one hook, not the
// title restated: the title is printed under every card already. Every card
// has its own palette, the pattern of the most liked Lichess posts
// (docs-private/research/lichess-deep-dive-articles-2026-12.md).
//
// One template per kind of article:
//   portraitMosaicCardSvg   a group of players: permitted portraits, one large
//   bigNumberCardSvg        data and engine posts: the article's own number,
//                           drawn as bars from its committed data
//   tiltedBoardCardSvg      rules and variant posts: a bold, tilted crop of the
//                           variant's board, drawn by the site's renderer
//   screenshotCollageCardSvg  engineering and product posts: the site itself
//
// The cards are 320x200 (16:10, the index card's media box). Numbers and units
// are marked translate="no" so the zh pages keep them as written. The few words
// (a data card's subject label, what a bar counts) are English source looked up
// in the article dictionary for the card's locale, as text cards do, so the
// builder knows the final text and can fit it; each needs its zh entries.
// No card prints over its corners. Photos are placed no bigger than their own
// size and carry no credit on the card; the credit goes on the article page.
import type { XiangqiColor, XiangqiGameState, XiangqiPlayerView, XiangqiSquare } from '@mistboard/game';
import { translateArticleText } from '../article-i18n-runtime.js';
import type { Locale } from '../i18n/locale.js';
import { XQ_BOARD_H, XQ_BOARD_W, xqBoardSvg, xqCoord, xqPoint } from './diagrams.js';
import { CARD_HANZI_FONT, CARD_HEIGHT, CARD_LATIN_FONT, CARD_WIDTH, estimateLineWidth } from './text-card.js';

export type PictureCardPalette = {
  bg: string;
  ink: string;
  accent: string;
  /** A second accent for a two-part figure (after, draws). */
  accent2?: string;
};

/** Palettes in use, one per card on the index so neighbours differ. */
export const PICTURE_PALETTES = {
  navyGold: { bg: '#1f2a36', ink: '#fff6e0', accent: '#ffd54a' },
  jade: { bg: '#1e4d44', ink: '#f6f1e4', accent: '#f7d774', accent2: '#8fb8ad' },
  saffron: { bg: '#f2b631', ink: '#2a1d0c', accent: '#c8361d', accent2: '#fff3cf' },
  slate: { bg: '#263241', ink: '#eef2f6', accent: '#ff7a59', accent2: '#6fd6b0' },
  cobalt: { bg: '#1d3f8f', ink: '#f4f6ff', accent: '#ffcf3f' },
  violet: { bg: '#4b2a7a', ink: '#f8f0ff', accent: '#ff5d8f' },
  tomato: { bg: '#d2452f', ink: '#fff7ef', accent: '#ffe08a' },
  crimson: { bg: '#8f2132', ink: '#fff3ea', accent: '#ffd166', accent2: '#f4a9a0' },
  teal: { bg: '#0f5c63', ink: '#effaf8', accent: '#ffd166', accent2: '#7fc8c0' },
  forest: { bg: '#2f4a1e', ink: '#f3f6e8', accent: '#f4c542', accent2: '#5f7a43' },
  sand: { bg: '#ead9a8', ink: '#2b2416', accent: '#b5332b', accent2: '#5a7d4f' },
  ink: { bg: '#15181f', ink: '#f1f2f4', accent: '#4cc38a', accent2: '#8a93a6' },
  mint: { bg: '#2c7a5b', ink: '#f2fbf6', accent: '#ffe08a' },
  rose: { bg: '#a8365c', ink: '#fff2f6', accent: '#ffd166' },
} as const satisfies Record<string, PictureCardPalette>;

export type CardPhoto = { src: string; width: number; height: number };

function esc(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function root(id: string, ariaLabel: string, body: string): string {
  return `<svg class="xq-article-svg xq-picture-card" data-card="${esc(id)}" viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}" role="img" aria-label="${esc(ariaLabel)}" xmlns="http://www.w3.org/2000/svg">${body}</svg>`;
}

/** A number or unit: kept as written on every page. */
function figure(
  x: number,
  y: number,
  text: string,
  opts: { size: number; fill: string; anchor?: 'start' | 'middle' | 'end'; weight?: number },
): string {
  return `<text x="${x}" y="${y}" text-anchor="${opts.anchor ?? 'start'}" font-family="${CARD_LATIN_FONT}" font-size="${opts.size}" font-weight="${opts.weight ?? 900}" fill="${opts.fill}" translate="no">${esc(text)}</text>`;
}

const HAN = /\p{Script=Han}/u;

/** A word on a card: English source, in the page's language, shrunk to fit
 *  `maxWidth`. Not marked translate="no": it is already translated, and a
 *  derived page may still swap it through its own dictionary. */
function word(
  x: number,
  y: number,
  english: string,
  locale: Locale,
  opts: { size: number; fill: string; maxWidth: number; weight?: number; opacity?: number; className?: string },
): string {
  const zh = locale === 'zh-Hans' || locale === 'zh-Hant' ? locale : undefined;
  const text = translateArticleText(zh, english);
  const han = HAN.test(text);
  const spacing = han ? 1 : 0.2;
  const width = estimateLineWidth(text, { size: opts.size, spacing });
  const size = width > opts.maxWidth ? Math.floor(opts.size * (opts.maxWidth / width) * 10) / 10 : opts.size;
  const cls = ` class="xq-picture-card-word${opts.className ? ` ${opts.className}` : ''}"`;
  const opacity = opts.opacity !== undefined ? ` opacity="${opts.opacity}"` : '';
  return `<text${cls} x="${x}" y="${y}" font-family="${han ? CARD_HANZI_FONT : CARD_LATIN_FONT}" font-size="${size}" font-weight="${opts.weight ?? 700}" letter-spacing="${spacing}" fill="${opts.fill}"${opacity}>${esc(text)}</text>`;
}

/** A photo covering a box, cropped to it, never drawn larger than its own size. */
function coverPhoto(clipId: string, photo: CardPhoto, box: { x: number; y: number; w: number; h: number }, focusY = 0.35): string {
  const scale = Math.max(box.w / photo.width, box.h / photo.height);
  if (scale > 1) throw new Error(`${photo.src} is ${photo.width}x${photo.height}, smaller than its ${box.w}x${box.h} box`);
  const w = photo.width * scale;
  const h = photo.height * scale;
  const x = box.x + (box.w - w) / 2;
  const y = Math.min(box.y, Math.max(box.y + box.h - h, box.y + box.h * focusY - h * focusY));
  return (
    `<clipPath id="${clipId}"><rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}"/></clipPath>` +
    `<image href="${esc(photo.src)}" x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${w.toFixed(2)}" height="${h.toFixed(2)}" preserveAspectRatio="none" clip-path="url(#${clipId})"/>`
  );
}

function sticker(cx: number, cy: number, text: string, palette: PictureCardPalette, size = 15): string {
  const w = text.length * size * 0.62 + 16;
  return (
    `<g transform="rotate(-5 ${cx} ${cy})">` +
    `<rect x="${cx - w / 2}" y="${cy - size * 0.95}" width="${w}" height="${size * 1.9}" rx="4" fill="${palette.accent}" stroke="${palette.bg}" stroke-width="2"/>` +
    figure(cx, cy + size * 0.36, text, { size, fill: palette.bg, anchor: 'middle' }) +
    '</g>'
  );
}

// ---------------------------------------------------------------------------
// A group of players: the lead portrait large on the left, the rest in a grid.

export type PortraitMosaicSpec = {
  id: string;
  lead: CardPhoto & { sticker?: string };
  others: readonly CardPhoto[];
  palette: PictureCardPalette;
  /** Columns in the grid of others (rows follow). */
  columns: number;
  ariaLabel: string;
};

export function portraitMosaicCardSvg(spec: PortraitMosaicSpec): string {
  const gap = 3;
  const leadW = 150;
  const rows = Math.ceil(spec.others.length / spec.columns);
  const gridX = leadW + gap;
  const cellW = (CARD_WIDTH - gridX - gap * (spec.columns - 1)) / spec.columns;
  const cellH = (CARD_HEIGHT - gap * (rows - 1)) / rows;
  const tiles = spec.others.map((photo, i) => {
    const col = i % spec.columns;
    const row = Math.floor(i / spec.columns);
    const box = { x: gridX + col * (cellW + gap), y: row * (cellH + gap), w: cellW, h: cellH };
    return coverPhoto(`${spec.id}-tile-${i}`, photo, box, 0.3);
  });
  return root(
    spec.id,
    spec.ariaLabel,
    [
      `<rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="${spec.palette.bg}"/>`,
      coverPhoto(`${spec.id}-lead`, spec.lead, { x: 0, y: 0, w: leadW, h: CARD_HEIGHT }, 0.3),
      `<rect x="0" y="${CARD_HEIGHT - 6}" width="${leadW}" height="6" fill="${spec.palette.accent}"/>`,
      ...tiles,
      spec.lead.sticker ? sticker(leadW / 2, CARD_HEIGHT - 34, spec.lead.sticker, spec.palette, 17) : '',
    ].join(''),
  );
}

// ---------------------------------------------------------------------------
// Data and engine posts: one big figure, and the article's numbers as bars.

export type BigNumberBar =
  | { kind: 'pair'; rows: readonly { value: number; label: string; color: string }[]; max: number }
  | { kind: 'stack'; parts: readonly { value: number; label: string; color: string; ink: string }[] }
  /** `label` is a word (English source, translated): what the share counts. */
  | { kind: 'share'; value: number; label: string };

export type BigNumberSpec = {
  id: string;
  palette: PictureCardPalette;
  /** Whose number it is, small over the figure ("AB-JChess vs jqe"): a hint
   *  at the subject, not the title restated. English source, translated. */
  label?: string;
  /** The figure, as written ("+46", "23%"). Omit to let the bars carry the card. */
  number?: string;
  /** A unit set beside the figure, on its baseline ("Elo"); kept as written. */
  unit?: string;
  bars: BigNumberBar;
  ariaLabel: string;
};

/** The label's size: 12 px or more on the narrowest index card (211 px). */
export const BIG_NUMBER_LABEL_SIZE = 19;

export function bigNumberCardSvg(spec: BigNumberSpec, locale: Locale = 'en'): string {
  const p = spec.palette;
  const pad = 22;
  const out: string[] = [`<rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="${p.bg}"/>`];
  if (spec.label) {
    out.push(
      word(pad, 36, spec.label, locale, {
        size: BIG_NUMBER_LABEL_SIZE,
        fill: p.ink,
        opacity: 0.86,
        maxWidth: CARD_WIDTH - 2 * pad,
        className: 'xq-picture-card-label',
      }),
    );
  }
  const hasNumber = spec.number !== undefined;
  if (hasNumber) {
    // The unit rides in the figure's own <text>, so it sits right after the
    // number whatever the font's widths are.
    const unit = spec.unit
      ? `<tspan dx="8" font-size="30" font-weight="800" fill="${p.accent}">${esc(spec.unit)}</tspan>`
      : '';
    out.push(
      `<text x="${pad - 4}" y="${spec.label ? 118 : 112}" font-family="${CARD_LATIN_FONT}" font-size="${spec.label ? 92 : 96}" font-weight="900" fill="${p.ink}" translate="no">${esc(spec.number!)}${unit}</text>`,
    );
  }
  const bars = spec.bars;
  const barTop = hasNumber ? 138 : spec.label ? 56 : 40;
  const barW = CARD_WIDTH - 2 * pad;
  if (bars.kind === 'stack') {
    const total = bars.parts.reduce((sum, part) => sum + part.value, 0);
    let x = pad;
    const h = 40;
    for (const part of bars.parts) {
      const w = (part.value / total) * barW;
      out.push(`<rect x="${x.toFixed(2)}" y="${barTop}" width="${w.toFixed(2)}" height="${h}" fill="${part.color}"/>`);
      if (w > 34) out.push(figure(x + w / 2, barTop + h / 2 + 7, part.label, { size: 19, fill: part.ink, anchor: 'middle', weight: 800 }));
      x += w;
    }
  } else if (bars.kind === 'share') {
    const h = 34;
    const w = barW * bars.value;
    out.push(`<rect x="${pad}" y="${barTop}" width="${barW}" height="${h}" rx="4" fill="${p.accent2 ?? p.ink}"/>`);
    out.push(`<rect x="${pad}" y="${barTop}" width="${w.toFixed(2)}" height="${h}" rx="4" fill="${p.accent}"/>`);
    if (bars.label) {
      const x = pad + w + 10;
      out.push(word(x, barTop + h / 2 + 7, bars.label, locale, { size: 19, fill: p.ink, weight: 800, maxWidth: CARD_WIDTH - pad - x }));
    }
  } else {
    const h = hasNumber ? 22 : 46;
    const step = hasNumber ? 28 : 66;
    bars.rows.forEach((row, i) => {
      const y = barTop + i * step;
      const w = Math.max(4, (row.value / bars.max) * barW);
      out.push(`<rect x="${pad}" y="${y}" width="${w.toFixed(2)}" height="${h}" rx="4" fill="${row.color}"/>`);
      const inside = w > barW * 0.55;
      out.push(
        figure(inside ? pad + w - 12 : pad + w + 10, y + h / 2 + (hasNumber ? 6 : 11), row.label, {
          size: hasNumber ? 17 : 30,
          fill: inside ? p.bg : p.ink,
          anchor: inside ? 'end' : 'start',
        }),
      );
    });
  }
  return root(spec.id, spec.ariaLabel, out.join(''));
}

// ---------------------------------------------------------------------------
// Rules and variant posts: a crop of the board, tilted, on a bold ground.

export type TiltedBoardSpec = {
  id: string;
  palette: PictureCardPalette;
  state: XiangqiGameState;
  view?: XiangqiPlayerView;
  perspective?: XiangqiColor;
  /** Inclusive window in files (0 a .. 8 i) and ranks (1..10). */
  crop: { files: [number, number]; ranks: [number, number] };
  arrows?: Array<{ from: XiangqiSquare; to: XiangqiSquare }>;
  /** Squares ringed in the accent colour. */
  rings?: readonly XiangqiSquare[];
  /** Degrees; negative tilts the right side up. */
  tilt?: number;
  ariaLabel: string;
};

const BOARD_Y = 28;

export function tiltedBoardCardSvg(spec: TiltedBoardSpec): string {
  const perspective = spec.perspective ?? spec.view?.perspective ?? 'red';
  const { files, ranks } = spec.crop;
  const inside = (square: string) => {
    const { file, rank } = xqCoord(square as XiangqiSquare);
    return file >= files[0] && file <= files[1] && rank >= ranks[0] && rank <= ranks[1];
  };
  // A crop drops the pieces outside its window, so none shows as a sliver at the cut.
  const state = { ...spec.state, board: Object.fromEntries(Object.entries(spec.state.board).filter(([sq]) => inside(sq))) };
  const view = spec.view
    ? { ...spec.view, board: Object.fromEntries(Object.entries(spec.view.board).filter(([sq]) => inside(sq))) }
    : undefined;
  const a = xqPoint(files[0], ranks[0], perspective, 0, BOARD_Y);
  const b = xqPoint(files[1], ranks[1], perspective, 0, BOARD_Y);
  const one = xqPoint(1, 1, perspective, 0, BOARD_Y);
  const zero = xqPoint(0, 1, perspective, 0, BOARD_Y);
  const spacing = Math.abs(one.x - zero.x);
  const pad = spacing * 0.62;
  const win = {
    x: Math.min(a.x, b.x) - pad,
    y: Math.min(a.y, b.y) - pad,
    w: Math.abs(a.x - b.x) + 2 * pad,
    h: Math.abs(a.y - b.y) + 2 * pad,
  };
  const rings = (spec.rings ?? [])
    .map((sq) => {
      const c = xqCoord(sq);
      const pt = xqPoint(c.file, c.rank, perspective, 0, BOARD_Y);
      return `<circle cx="${pt.x}" cy="${pt.y}" r="${spacing * 0.56}" fill="none" stroke="${spec.palette.accent}" stroke-width="3.4"/>`;
    })
    .join('');
  const board = xqBoardSvg({
    state,
    view,
    x: 0,
    y: 0,
    label: '',
    perspective,
    arrows: spec.arrows,
    shroudedStyle: 'back',
    overlay: rings,
  });
  // Fit the window to 86% of the card's width, centred, then tilt it.
  const scale = (CARD_WIDTH * 0.86) / win.w;
  const drawnH = win.h * scale;
  const tx = (CARD_WIDTH - win.w * scale) / 2 - win.x * scale;
  const ty = (CARD_HEIGHT - drawnH) / 2 - win.y * scale;
  const tilt = spec.tilt ?? -6;
  const clipId = `${spec.id}-window`;
  return root(
    spec.id,
    spec.ariaLabel,
    [
      `<rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="${spec.palette.bg}"/>`,
      `<g transform="rotate(${tilt} ${CARD_WIDTH / 2} ${CARD_HEIGHT / 2})">`,
      `<rect x="${(CARD_WIDTH - win.w * scale) / 2 + 6}" y="${(CARD_HEIGHT - drawnH) / 2 + 7}" width="${(win.w * scale).toFixed(2)}" height="${drawnH.toFixed(2)}" rx="6" fill="#000" opacity="0.28"/>`,
      `<g transform="translate(${tx.toFixed(2)} ${ty.toFixed(2)}) scale(${scale.toFixed(4)})">`,
      `<clipPath id="${clipId}"><rect x="${win.x}" y="${win.y}" width="${win.w}" height="${win.h}" rx="${6 / scale}"/></clipPath>`,
      `<g clip-path="url(#${clipId})"><rect x="${win.x}" y="${win.y}" width="${win.w}" height="${win.h}" class="xq-diagram-bg"/>${board}</g>`,
      '</g></g>',
    ].join(''),
  );
}

/** For tests: the whole board's size in the renderer's units. */
export const TILTED_BOARD_UNITS = { width: XQ_BOARD_W, height: XQ_BOARD_H };

// ---------------------------------------------------------------------------
// Engineering and product posts: screenshots of the site, overlapping.

export type CollageShot = CardPhoto & {
  /** Drawn width on the card; height follows the frame's aspect. */
  w: number;
  h: number;
  x: number;
  y: number;
  rotate: number;
  /** Which part of the screenshot shows (preserveAspectRatio align). */
  align?: string;
  /** Zoom in instead of fitting: draw the screenshot at this scale (at most
   *  1, its own size), its point `origin` (source pixels) at the frame's
   *  top left. */
  zoom?: { scale: number; origin: [number, number] };
  /** Fill the card edge to edge: no frame, shadow or rounded corners. */
  bleed?: boolean;
};

export type ScreenshotCollageSpec = {
  id: string;
  palette: PictureCardPalette;
  shots: readonly CollageShot[];
  ariaLabel: string;
};

export function screenshotCollageCardSvg(spec: ScreenshotCollageSpec): string {
  const frames = spec.shots.map((shot, i) => {
    const cx = shot.x + shot.w / 2;
    const cy = shot.y + shot.h / 2;
    if (shot.zoom ? shot.zoom.scale > 1 : shot.w > shot.width || shot.h > shot.height) {
      throw new Error(`${shot.src} would be drawn larger than its ${shot.width}x${shot.height}`);
    }
    const clipId = `${spec.id}-shot-${i}`;
    const image = shot.zoom
      ? `<image href="${esc(shot.src)}" x="${(shot.x - shot.zoom.origin[0] * shot.zoom.scale).toFixed(2)}" y="${(shot.y - shot.zoom.origin[1] * shot.zoom.scale).toFixed(2)}" width="${(shot.width * shot.zoom.scale).toFixed(2)}" height="${(shot.height * shot.zoom.scale).toFixed(2)}" preserveAspectRatio="none" clip-path="url(#${clipId})"/>`
      : `<image href="${esc(shot.src)}" x="${shot.x}" y="${shot.y}" width="${shot.w}" height="${shot.h}" preserveAspectRatio="${shot.align ?? 'xMidYMin'} slice" clip-path="url(#${clipId})"/>`;
    if (shot.bleed) {
      return `<clipPath id="${clipId}"><rect x="${shot.x}" y="${shot.y}" width="${shot.w}" height="${shot.h}"/></clipPath>${image}`;
    }
    return (
      `<g transform="rotate(${shot.rotate} ${cx} ${cy})">` +
      `<rect x="${shot.x + 5}" y="${shot.y + 6}" width="${shot.w}" height="${shot.h}" rx="5" fill="#000" opacity="0.3"/>` +
      `<rect x="${shot.x - 3}" y="${shot.y - 3}" width="${shot.w + 6}" height="${shot.h + 6}" rx="6" fill="#fff"/>` +
      `<clipPath id="${clipId}"><rect x="${shot.x}" y="${shot.y}" width="${shot.w}" height="${shot.h}" rx="3"/></clipPath>` +
      image +
      '</g>'
    );
  });
  return root(
    spec.id,
    spec.ariaLabel,
    [`<rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="${spec.palette.bg}"/>`, ...frames].join(''),
  );
}
