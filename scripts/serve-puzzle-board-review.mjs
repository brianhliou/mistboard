#!/usr/bin/env node
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
// Local-only review notes. No production connection or corpus mutation route.
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: { dir: { type: 'string' }, port: { type: 'string', default: '8937' } },
});
if (!values.dir) throw new Error('--dir REVIEW_DIRECTORY required');
const directory = resolve(values.dir),
  port = Number(values.port);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid local port');
const data = JSON.parse(readFileSync(join(directory, 'data.json'), 'utf8'));
const puzzles = new Map(data.cases.map((c) => [c.id, c.puzzleHash]));
const notesFile = join(directory, 'user-reviews.json');
let notes = existsSync(notesFile) ? JSON.parse(readFileSync(notesFile, 'utf8')) : {};
const mime = {
  'index.html': 'text/html; charset=utf-8',
  'app.js': 'text/javascript; charset=utf-8',
  'style.css': 'text/css; charset=utf-8',
  'data.json': 'application/json',
  'assistant-reviews.json': 'application/json',
};
const origins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
function json(response, status, body) {
  response.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(JSON.stringify(body));
}
const server = createServer(async (request, response) => {
  try {
    if (!origins.has(`http://${request.headers.host}`))
      return json(response, 403, { error: 'Invalid local host' });
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
    if (pathname === '/api/reviews') {
      if (request.method === 'GET') return json(response, 200, notes);
      if (!['POST', 'DELETE'].includes(request.method))
        return json(response, 405, { error: 'Method not allowed' });
      if (request.headers.origin && !origins.has(request.headers.origin))
        return json(response, 403, { error: 'Cross-origin writes refused' });
      if (!request.headers['content-type']?.startsWith('application/json'))
        return json(response, 415, { error: 'JSON required' });
      let body = '',
        length = 0;
      for await (const chunk of request) {
        length += chunk.length;
        if (length > 8192) {
          json(response, 413, { error: 'Note too large' });
          return;
        }
        body += chunk;
      }
      const value = JSON.parse(body);
      if (
        !value ||
        typeof value.id !== 'string' ||
        !puzzles.has(value.id) ||
        value.puzzleHash !== puzzles.get(value.id)
      )
        return json(response, 409, { error: 'Puzzle content no longer matches this review' });
      if (request.method === 'DELETE') {
        const next = { ...notes };
        delete next[value.id];
        notes = next;
      } else {
        if (
          !['', 'keep', 'retire', 'shorten', 'deepen', 'curate'].includes(value.verdict) ||
          typeof value.note !== 'string' ||
          value.note.length > 5000
        )
          return json(response, 400, { error: 'Invalid review note' });
        notes = {
          ...notes,
          [value.id]: {
            puzzleHash: value.puzzleHash,
            verdict: value.verdict,
            note: value.note,
            updatedAt: new Date().toISOString(),
          },
        };
      }
      writeFileSync(`${notesFile}.tmp`, `${JSON.stringify(notes, null, 2)}\n`);
      renameSync(`${notesFile}.tmp`, notesFile);
      return json(response, 200, notes);
    }
    if (request.method !== 'GET' && request.method !== 'HEAD')
      return json(response, 405, { error: 'Method not allowed' });
    const file = pathname === '/' ? 'index.html' : pathname.slice(1);
    if (!Object.hasOwn(mime, file)) return json(response, 404, { error: 'Not found' });
    const content = readFileSync(join(directory, file));
    response.writeHead(200, {
      'Content-Type': mime[file],
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(request.method === 'HEAD' ? undefined : content);
  } catch (error) {
    json(response, error instanceof SyntaxError ? 400 : 500, {
      error: 'Local review request failed',
    });
  }
});
server.listen(port, '127.0.0.1', () =>
  console.log(`Puzzle board review: http://127.0.0.1:${port}/ · PID ${process.pid}`),
);
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => server.close(() => process.exit(0)));
