// The share card for /@/<a>/vs/<b> (#1428): two handles and the score between
// them. The site card's family (paper, ink, the brand-green bar, the raster
// mark), with each player in the colour the page gives them. The score is the
// one an anonymous visitor reads on the page: every game but a private one
// (public, link and unlisted games count), because anyone the link is sent to
// sees the card. persistence-rivalry.test.ts pins card and page to one total.

import type { ServerResponse } from 'node:http';
import { loadLogoMarkHref, logoMarkImage, paperBackground, SITE_CARD_INK } from './og-image.js';
import { escapeXml, OG_FONT, OG_HEIGHT, OG_WIDTH } from './og-primitives.js';
import { createPngCache, redirectToDefault, svgToPng, writePng } from './og-raster.js';
import { loadPublicRivalryScore, type RivalryScoreResponse } from './routes/rivalry.js';

/** Bump when the card's look or copy changes, so scrapers refetch. */
export const RIVALRY_OG_IMAGE_VERSION = 1;

/** The card's path. The score rides in the query so a new game is a new URL:
 *  cards are served immutable, and a scraper would otherwise keep the old one. */
export function rivalryOgImagePath(
  handleA: string,
  handleB: string,
  score: RivalryScoreResponse['score'],
): string {
  return `/og/rivalry/${encodeURIComponent(handleA)}/${encodeURIComponent(handleB)}.png?v=${RIVALRY_OG_IMAGE_VERSION}&s=${score.a}-${score.b}-${score.draws}`;
}

// The page's per-player colours (apps/web/src/rivalry.css --rv-a / --rv-b,
// light theme), never seat or win/loss colours.
export const RIVALRY_CARD_COLORS = { a: '#2b79b6', b: '#d16f1a' } as const;
const MUTED_INK = '#6b675e';

/** "24 games · 2 draws", "1 game", "No games yet". */
export function rivalryCardFootnote(score: RivalryScoreResponse['score']): string {
  if (score.total === 0) return 'No games yet';
  const games = `${score.total} ${score.total === 1 ? 'game' : 'games'}`;
  if (score.draws === 0) return games;
  return `${games} · ${score.draws} ${score.draws === 1 ? 'draw' : 'draws'}`;
}

// A handle shrinks to fit its half of the card: Noto Sans Bold runs about
// 0.6 em a character, and a handle may be 40 long (about 16px then, never
// into the score).
function handleFontSize(text: string, room: number): number {
  return Math.min(60, Math.floor(room / (text.length * 0.6)));
}

export function renderRivalryOgSvg(params: {
  rivalry: Pick<RivalryScoreResponse, 'players' | 'score'>;
  logoHref: string;
}): string {
  const { players, score } = params.rivalry;
  const brandSize = 52;
  const brandX = 64;
  const brandY = 52;
  // Names on one row, each centred on its half; the score under them, split on
  // its colon so each number sits towards its player and a three-digit score
  // never runs into a name.
  const colA = OG_WIDTH / 4;
  const colB = (OG_WIDTH * 3) / 4;
  const handleY = 262;
  const handleRoom = 500;
  const scoreY = 476;
  const handles = players.map((player) => `@${player.handle}`);
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${OG_WIDTH}" height="${OG_HEIGHT}" viewBox="0 0 ${OG_WIDTH} ${OG_HEIGHT}">`,
    paperBackground(OG_WIDTH, OG_HEIGHT),
    logoMarkImage(params.logoHref, brandX, brandY, brandSize),
    `<text x="${brandX + brandSize + 18}" y="${brandY + brandSize * 0.7}" fill="${SITE_CARD_INK}" font-family="${OG_FONT}" font-size="30" font-weight="800" letter-spacing="6">MISTBOARD</text>`,
  ];
  for (const [index, x] of [colA, colB].entries()) {
    const side = index === 0 ? 'a' : 'b';
    const text = handles[index] ?? '';
    const size = handleFontSize(text, handleRoom);
    parts.push(
      `<text x="${x}" y="${handleY}" text-anchor="middle" fill="${SITE_CARD_INK}" font-family="${OG_FONT}" font-size="${size}" font-weight="800">${escapeXml(text)}</text>`,
      `<rect x="${x - 70}" y="${handleY + 26}" width="140" height="10" rx="5" fill="${RIVALRY_CARD_COLORS[side]}"/>`,
    );
  }
  const scoreFont = `font-family="${OG_FONT}" font-size="150" font-weight="800"`;
  parts.push(
    `<text x="${OG_WIDTH / 2 - 44}" y="${scoreY}" text-anchor="end" fill="${RIVALRY_CARD_COLORS.a}" ${scoreFont}>${score.a}</text>`,
    `<text x="${OG_WIDTH / 2}" y="${scoreY - 12}" text-anchor="middle" fill="${SITE_CARD_INK}" ${scoreFont}>:</text>`,
    `<text x="${OG_WIDTH / 2 + 44}" y="${scoreY}" text-anchor="start" fill="${RIVALRY_CARD_COLORS.b}" ${scoreFont}>${score.b}</text>`,
    `<text x="${OG_WIDTH / 2}" y="560" text-anchor="middle" fill="${MUTED_INK}" font-family="${OG_FONT}" font-size="32" font-weight="600">${escapeXml(rivalryCardFootnote(score))}</text>`,
    `</svg>`,
  );
  return parts.join('');
}

const cache = createPngCache(128);

type ScoreLoader = (handleA: string, handleB: string) => Promise<RivalryScoreResponse | null>;

/** /og/rivalry/:a/:b.png. A pair the page would 404 gets the site card. */
export async function serveRivalryOgImage(
  handleA: string,
  handleB: string,
  response: ServerResponse,
  staticDir: string,
  load: ScoreLoader = loadPublicRivalryScore,
): Promise<void> {
  const rivalry = await load(handleA, handleB);
  if (!rivalry) {
    redirectToDefault(response);
    return;
  }
  const [a, b] = rivalry.players;
  const { score } = rivalry;
  const key = `rivalry:v${RIVALRY_OG_IMAGE_VERSION}:${staticDir}:${a.handle}:${b.handle}:${score.a}-${score.b}-${score.draws}`;
  const cached = cache.get(key);
  if (cached) {
    writePng(response, cached, 'HIT');
    return;
  }
  const png = await svgToPng(
    renderRivalryOgSvg({ rivalry, logoHref: await loadLogoMarkHref(staticDir) }),
  );
  cache.set(key, png);
  writePng(response, png, 'MISS');
}
