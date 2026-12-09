import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import test from 'node:test';
import {
  CORRESPONDENCE_CARD_COPY,
  CORRESPONDENCE_HOST_PHOTO,
  loadHostPhotoHref,
  renderCorrespondenceOgSvg,
  serveCorrespondenceOgImage,
} from './og-correspondence.js';
import { loadLogoMarkHref } from './og-image.js';
import { pngSize } from './og-raster.js';

const WEB_PUBLIC = resolve(import.meta.dirname, '../../web/public');

// The card is the page's own host photo, the one /correspondence draws, byte
// for byte: no second copy of the photo, no redrawn face.
test('the correspondence card embeds the host photo the page shows', async () => {
  const photoHref = await loadHostPhotoHref(WEB_PUBLIC);
  const jpg = await readFile(resolve(WEB_PUBLIC, CORRESPONDENCE_HOST_PHOTO));
  assert.equal(photoHref, `data:image/jpeg;base64,${jpg.toString('base64')}`);
  const svg = renderCorrespondenceOgSvg({
    photoHref,
    logoHref: await loadLogoMarkHref(WEB_PUBLIC),
  });
  assert.ok(svg.includes(`<image href="${photoHref}"`), 'the photo is on the card');
  assert.match(svg, /clip-path="url\(#host-photo\)"/);
});

// A site card, not a game card: paper, the raster mark, the wordmark, the
// offer in words, and no em dash in the copy.
test('the correspondence card is a site card that states the offer', async () => {
  const logoHref = await loadLogoMarkHref(WEB_PUBLIC);
  const svg = renderCorrespondenceOgSvg({ photoHref: 'data:image/jpeg;base64,', logoHref });
  assert.match(svg, /<rect width="1200" height="630" fill="#eeeae3"\/>/);
  assert.ok(svg.includes(`<image href="${logoHref}"`), 'the raster mark is on the card');
  assert.match(svg, />MISTBOARD</);
  for (const line of [...CORRESPONDENCE_CARD_COPY.headline, ...CORRESPONDENCE_CARD_COPY.lines]) {
    assert.ok(svg.includes(`>${line}</text>`), line);
    assert.doesNotMatch(line, /—/);
  }
  assert.ok(CORRESPONDENCE_CARD_COPY.headline.join(' ').includes('Brian H. Liou'));
  assert.ok(CORRESPONDENCE_CARD_COPY.lines.join(' ').includes('every 2 days'));
});

test('/og/correspondence.png serves a 2x PNG and caches it', async () => {
  type Captured = { status: number; headers: Record<string, string>; body: Buffer };
  const responses: Captured[] = [];
  const capture = () => {
    const entry: Captured = { status: 0, headers: {}, body: Buffer.alloc(0) };
    responses.push(entry);
    return {
      headersSent: false,
      writeHead(status: number, headers: Record<string, string>) {
        entry.status = status;
        entry.headers = headers;
        return this;
      },
      end(body: Buffer) {
        entry.body = body;
      },
    } as unknown as ServerResponse;
  };
  await serveCorrespondenceOgImage(capture(), WEB_PUBLIC);
  await serveCorrespondenceOgImage(capture(), WEB_PUBLIC);
  const [first, second] = responses;
  assert.equal(first?.status, 200);
  assert.equal(first?.headers['content-type'], 'image/png');
  assert.deepEqual(pngSize(first!.body), { width: 2400, height: 1260 });
  assert.equal(first?.headers['x-og-cache'], 'MISS');
  assert.equal(second?.headers['x-og-cache'], 'HIT');
});
