// The share card for /correspondence (#1357): the house correspondence offer.
// It is the site card's family (paper, ink, the brand-green bar, the raster
// mark) because the page is a site page, not a game: no board, the host's
// photo in the circle the page draws it in, and the offer in words beside it.
// The photo is the one the page shows (HOST_PHOTO in
// apps/web/src/correspondence-host.ts), from the 400px copy so it stays sharp
// at the card's 2x size; the page keeps its 192px file.

import { promises as fs } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import {
  loadLogoMarkHref,
  logoMarkImage,
  paperBackground,
  SITE_CARD_ACCENT,
  SITE_CARD_INK,
} from './og-image.js';
import { escapeXml, OG_FONT, OG_HEIGHT, OG_WIDTH } from './og-primitives.js';
import { svgToPng, writePng } from './og-raster.js';

/** Bump when the card's look or copy changes, so scrapers refetch. */
export const CORRESPONDENCE_OG_IMAGE_VERSION = 1;
export const CORRESPONDENCE_OG_IMAGE_PATH = `/og/correspondence.png?v=${CORRESPONDENCE_OG_IMAGE_VERSION}`;

/** The host photo, relative to the built web bundle. */
export const CORRESPONDENCE_HOST_PHOTO = 'brand/brian-h-liou-400.jpg';

/** The words on the card. The page's own title and description say the same. */
export const CORRESPONDENCE_CARD_COPY = {
  headline: ['Play Brian H. Liou', 'by correspondence'],
  lines: ['One move every 2 days.', 'Xiangqi or a variant.'],
} as const;

const MUTED_INK = '#6b675e';

export function renderCorrespondenceOgSvg(params: { photoHref: string; logoHref: string }): string {
  const bar = Math.round(OG_HEIGHT * 0.022);
  const midY = (OG_HEIGHT - bar) / 2;
  const photoSize = 256;
  const photoX = 142;
  const photoY = midY - photoSize / 2;
  const cx = photoX + photoSize / 2;
  const cy = midY;
  const r = photoSize / 2;

  const textX = 474;
  const brandSize = 52;
  const headlineSize = 62;
  const headlineLead = 74;
  const lineSize = 36;
  const lineLead = 48;
  const blockHeight = brandSize + 44 + headlineLead * 2 + 22 + lineLead * 2;
  const top = midY - blockHeight / 2;
  const brandY = top;
  let y = brandY + brandSize + 44 + headlineSize * 0.78;

  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${OG_WIDTH}" height="${OG_HEIGHT}" viewBox="0 0 ${OG_WIDTH} ${OG_HEIGHT}">`,
    paperBackground(OG_WIDTH, OG_HEIGHT),
    `<clipPath id="host-photo"><circle cx="${cx}" cy="${cy}" r="${r}"/></clipPath>`,
    `<image href="${params.photoHref}" x="${photoX}" y="${photoY}" width="${photoSize}" height="${photoSize}" preserveAspectRatio="xMidYMid slice" clip-path="url(#host-photo)"/>`,
    `<circle cx="${cx}" cy="${cy}" r="${r - 3}" fill="none" stroke="${SITE_CARD_ACCENT}" stroke-width="6"/>`,
    logoMarkImage(params.logoHref, textX, brandY, brandSize),
    `<text x="${textX + brandSize + 18}" y="${brandY + brandSize * 0.7}" fill="${SITE_CARD_INK}" font-family="${OG_FONT}" font-size="30" font-weight="800" letter-spacing="6">MISTBOARD</text>`,
  ];
  for (const line of CORRESPONDENCE_CARD_COPY.headline) {
    parts.push(
      `<text x="${textX}" y="${y}" fill="${SITE_CARD_INK}" font-family="${OG_FONT}" font-size="${headlineSize}" font-weight="800">${escapeXml(line)}</text>`,
    );
    y += headlineLead;
  }
  y += 22 - headlineLead + lineLead;
  for (const line of CORRESPONDENCE_CARD_COPY.lines) {
    parts.push(
      `<text x="${textX}" y="${y}" fill="${MUTED_INK}" font-family="${OG_FONT}" font-size="${lineSize}" font-weight="600">${escapeXml(line)}</text>`,
    );
    y += lineLead;
  }
  parts.push(`</svg>`);
  return parts.join('');
}

/** The host photo as a data URI, for the card's <image>. */
export async function loadHostPhotoHref(staticDir: string): Promise<string> {
  const jpg = await fs.readFile(resolve(staticDir, CORRESPONDENCE_HOST_PHOTO));
  return `data:image/jpeg;base64,${jpg.toString('base64')}`;
}

export async function renderCorrespondenceOgPng(staticDir: string): Promise<Buffer> {
  const [photoHref, logoHref] = await Promise.all([
    loadHostPhotoHref(staticDir),
    loadLogoMarkHref(staticDir),
  ]);
  return svgToPng(renderCorrespondenceOgSvg({ photoHref, logoHref }));
}

// One card, so one cached render per bundle (prod has one; tests use several).
const cache = new Map<string, Buffer>();

/** /og/correspondence.png */
export async function serveCorrespondenceOgImage(
  response: ServerResponse,
  staticDir: string,
): Promise<void> {
  const cached = cache.get(staticDir);
  if (cached) {
    writePng(response, cached, 'HIT');
    return;
  }
  const png = await renderCorrespondenceOgPng(staticDir);
  cache.set(staticDir, png);
  writePng(response, png, 'MISS');
}
