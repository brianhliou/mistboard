import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { isSecurityTxtRequest, SECURITY_TXT_PATH, securityTxt } from './security-txt.js';
import { createHttpRequestHandler } from './server-http.js';

function fields(text: string): Array<[string, string]> {
  return text
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.startsWith('#'))
    .map((line) => {
      const colon = line.indexOf(':');
      return [line.slice(0, colon), line.slice(colon + 1).trim()];
    });
}

test('security.txt carries the RFC 9116 fields, with the public support address', () => {
  const text = securityTxt('https://mistboard.com/', new Date('2026-12-12T17:00:00Z'));
  const parsed = fields(text);
  const contacts = parsed.filter(([name]) => name === 'Contact').map(([, value]) => value);
  assert.deepEqual(contacts, [
    'mailto:contact@mistboard.com',
    'https://github.com/brianhliou/mistboard/security/advisories/new',
  ]);
  // Exactly one Expires, as the RFC requires.
  assert.deepEqual(
    parsed.filter(([name]) => name === 'Expires').map(([, value]) => value),
    ['2027-12-11T00:00:00.000Z'],
  );
  assert.equal(parsed.find(([name]) => name === 'Preferred-Languages')?.[1], 'en');
  assert.equal(
    parsed.find(([name]) => name === 'Canonical')?.[1],
    'https://mistboard.com/.well-known/security.txt',
  );
  assert.ok(text.endsWith('\n'));
});

test('Expires stays in the future and under a year out on any day', () => {
  for (const iso of ['2026-12-12T00:00:00Z', '2027-02-28T23:59:59Z', '2028-02-29T12:00:00Z']) {
    const now = new Date(iso);
    const expires = Date.parse(
      fields(securityTxt('https://mistboard.com', now)).find(([n]) => n === 'Expires')![1],
    );
    const days = (expires - now.getTime()) / 86_400_000;
    assert.ok(days > 300 && days < 365, `${iso}: ${days}`);
  }
});

test('only the exact well-known path matches', () => {
  assert.equal(isSecurityTxtRequest(SECURITY_TXT_PATH), true);
  assert.equal(isSecurityTxtRequest('/security.txt'), false);
  assert.equal(isSecurityTxtRequest('/.well-known/security.txt/'), false);
});

test('the server serves /.well-known/security.txt as text/plain', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-security-txt-'));
  const server = createServer(
    createHttpRequestHandler({
      staticDir,
      publicHost: 'https://mistboard.com',
      databaseRequired: false,
      persistenceErrors: [],
      drainController: { isDraining: () => false },
    } as unknown as Parameters<typeof createHttpRequestHandler>[0]),
  );
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const response = await fetch(`${base}/.well-known/security.txt`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'text/plain; charset=utf-8');
    const body = await response.text();
    assert.match(body, /^Contact: mailto:contact@mistboard\.com$/m);
    assert.match(body, /^Expires: \d{4}-\d{2}-\d{2}T00:00:00\.000Z$/m);
    assert.match(body, /^Canonical: https:\/\/mistboard\.com\/\.well-known\/security\.txt$/m);
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
});
