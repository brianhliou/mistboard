import type { OutgoingHttpHeaders, ServerResponse } from 'node:http';
import { promisify } from 'node:util';
import { brotliCompress, gzip, constants as zlibConstants } from 'node:zlib';

const brotli = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

// Pages smaller than this go out as they are: a compressed frame would save
// less than the header bytes it costs.
const MIN_COMPRESS_BYTES = 1024;

export type HtmlEncoding = 'br' | 'gzip' | null;

/** The encoding to send an HTML page in, from the request's Accept-Encoding.
 *  Brotli first, then gzip; an explicit q=0 refuses one. */
export function pickHtmlEncoding(acceptEncoding: string | string[] | undefined): HtmlEncoding {
  const header = Array.isArray(acceptEncoding) ? acceptEncoding.join(',') : acceptEncoding;
  if (!header) return null;
  const accepted = new Set<string>();
  for (const part of header.split(',')) {
    const [rawName, ...params] = part.trim().split(';');
    const name = rawName.trim().toLowerCase();
    if (!name) continue;
    const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    if (q && Number(q.slice(2)) === 0) continue;
    accepted.add(name);
  }
  if (accepted.has('br')) return 'br';
  if (accepted.has('gzip')) return 'gzip';
  return null;
}

/**
 * Send an HTML page, compressed when the client asks for it.
 *
 * Every page used to go out as plain text: the home page is 129 KB raw and
 * about 21 KB in brotli. Cloudflare compresses for the visitor, but it fetched
 * the full 129 KB from the Railway origin on every load (HTML is not cached at
 * the edge), and the direct path (socket.mistboard.com, the same-origin socket
 * fallback host, a proxy-off day) sent it raw to the browser. Measured
 * 2026-12-12 in docs-private/perf/latency-campaign-2026-12.
 *
 * A response with no request attached (unit-test fakes) or a client that sends
 * no Accept-Encoding gets the page as before.
 */
export async function sendHtml(
  response: ServerResponse,
  status: number,
  html: string,
  headers: OutgoingHttpHeaders = {},
): Promise<void> {
  const head: OutgoingHttpHeaders = {
    'content-type': 'text/html; charset=utf-8',
    ...headers,
  };
  const request = (response as ServerResponse & { req?: { headers?: Record<string, unknown> } })
    .req;
  const encoding = pickHtmlEncoding(
    request?.headers?.['accept-encoding'] as string | string[] | undefined,
  );
  const body = Buffer.from(html, 'utf-8');
  if (!encoding || body.length < MIN_COMPRESS_BYTES) {
    response.writeHead(status, head);
    response.end(html);
    return;
  }
  let compressed: Buffer;
  try {
    compressed =
      encoding === 'br'
        ? await brotli(body, {
            params: {
              // Quality 5 compresses the home page within ~15% of max quality
              // at a few milliseconds of CPU, off the event loop.
              [zlibConstants.BROTLI_PARAM_QUALITY]: 5,
              [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
              [zlibConstants.BROTLI_PARAM_SIZE_HINT]: body.length,
            },
          })
        : await gzipAsync(body, { level: 6 });
  } catch {
    response.writeHead(status, head);
    response.end(html);
    return;
  }
  // A client may have gone away while the page compressed.
  if (response.headersSent || response.writableEnded || response.destroyed) return;
  response.writeHead(status, {
    ...head,
    'content-encoding': encoding,
    'content-length': String(compressed.length),
    vary: 'Accept-Encoding',
  });
  response.end(compressed);
}
