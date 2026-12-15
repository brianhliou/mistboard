import assert from 'node:assert/strict';
import type { ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import test from 'node:test';
import { loadLogoMarkHref } from './og-image.js';
import { pngSize } from './og-raster.js';
import {
  RIVALRY_CARD_COLORS,
  renderRivalryOgSvg,
  rivalryCardFootnote,
  rivalryOgImagePath,
  serveRivalryOgImage,
} from './og-rivalry.js';
import type { RivalryScoreResponse } from './routes/rivalry.js';

const WEB_PUBLIC = resolve(import.meta.dirname, '../../web/public');

function fixture(
  score: RivalryScoreResponse['score'],
  handles: [string, string] = ['conan', 'bo'],
): RivalryScoreResponse {
  return {
    players: [
      { handle: handles[0], displayName: 'Conan', title: null, flair: null },
      { handle: handles[1], displayName: 'Bo', title: null, flair: null },
    ],
    viewerSide: null,
    score,
    firstGameAt: null,
    lastGameAt: null,
  };
}

test('the rivalry card carries both handles, the score in player colours, and the game count', async () => {
  const logoHref = await loadLogoMarkHref(WEB_PUBLIC);
  const svg = renderRivalryOgSvg({
    rivalry: fixture({ a: 13, b: 9, draws: 2, total: 24 }),
    logoHref,
  });
  assert.match(svg, /<rect width="1200" height="630" fill="#eeeae3"\/>/);
  assert.ok(svg.includes(`<image href="${logoHref}"`), 'the raster mark is on the card');
  assert.match(svg, />MISTBOARD</);
  assert.match(svg, />@conan<\/text>/);
  assert.match(svg, />@bo<\/text>/);
  assert.match(svg, new RegExp(`fill="${RIVALRY_CARD_COLORS.a}"[^>]*>13</text>`));
  assert.match(svg, new RegExp(`fill="${RIVALRY_CARD_COLORS.b}"[^>]*>9</text>`));
  assert.match(svg, />24 games · 2 draws<\/text>/);
  assert.doesNotMatch(svg, /—/);
});

test('the rivalry card escapes handles and shrinks a long one to fit its half', () => {
  const long = 'a'.repeat(40);
  const svg = renderRivalryOgSvg({
    rivalry: fixture({ a: 0, b: 0, draws: 0, total: 0 }, [long, 'x<&"y']),
    logoHref: 'data:image/png;base64,',
  });
  assert.ok(svg.includes('@x&lt;&amp;&quot;y'));
  assert.doesNotMatch(svg, /x<&/);
  const size = Number(svg.match(new RegExp(`font-size="(\\d+)" font-weight="800">@${long}<`))?.[1]);
  assert.ok(size > 0 && size * 0.6 * (long.length + 1) <= 500, `long handle at ${size}px`);
  assert.match(svg, />No games yet<\/text>/);
});

test('the footnote counts games and draws in the singular and plural', () => {
  assert.equal(rivalryCardFootnote({ a: 1, b: 0, draws: 0, total: 1 }), '1 game');
  assert.equal(rivalryCardFootnote({ a: 1, b: 1, draws: 1, total: 3 }), '3 games · 1 draw');
  assert.equal(rivalryCardFootnote({ a: 0, b: 0, draws: 0, total: 0 }), 'No games yet');
});

// Cards are served immutable, so a new result must be a new URL.
test('the card path changes with the score', () => {
  const before = rivalryOgImagePath('conan', 'bo', { a: 13, b: 9, draws: 2, total: 24 });
  const after = rivalryOgImagePath('conan', 'bo', { a: 14, b: 9, draws: 2, total: 25 });
  assert.match(before, /^\/og\/rivalry\/conan\/bo\.png\?v=\d+&s=13-9-2$/);
  assert.notEqual(before, after);
});

type Captured = { status: number; headers: Record<string, string>; body: Buffer };
function capture(responses: Captured[]): ServerResponse {
  const entry: Captured = { status: 0, headers: {}, body: Buffer.alloc(0) };
  responses.push(entry);
  return {
    headersSent: false,
    writeHead(status: number, headers: Record<string, string>) {
      entry.status = status;
      entry.headers = headers;
      return this;
    },
    end(body?: Buffer) {
      if (body) entry.body = body;
    },
  } as unknown as ServerResponse;
}

test('/og/rivalry/:a/:b.png serves a 2x PNG, caches it, and sends an unknown pair to the site card', async () => {
  const responses: Captured[] = [];
  const reads: string[] = [];
  const load = async (a: string, b: string) => {
    reads.push(`${a}/${b}`);
    return a === 'conan' ? fixture({ a: 13, b: 9, draws: 2, total: 24 }) : null;
  };
  await serveRivalryOgImage('conan', 'bo', capture(responses), WEB_PUBLIC, load);
  await serveRivalryOgImage('conan', 'bo', capture(responses), WEB_PUBLIC, load);
  await serveRivalryOgImage('ghost', 'bo', capture(responses), WEB_PUBLIC, load);
  const [first, second, missing] = responses;
  assert.equal(first?.status, 200);
  assert.equal(first?.headers['content-type'], 'image/png');
  assert.deepEqual(pngSize(first!.body), { width: 2400, height: 1260 });
  assert.equal(first?.headers['x-og-cache'], 'MISS');
  assert.equal(second?.headers['x-og-cache'], 'HIT');
  assert.equal(missing?.status, 302);
  assert.equal(missing?.headers.location, '/og-image.png');
  assert.deepEqual(reads, ['conan/bo', 'conan/bo', 'ghost/bo']);
});
