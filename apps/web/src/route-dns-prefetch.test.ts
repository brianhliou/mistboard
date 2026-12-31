// The room's dns-prefetch origin, derived at build time from the socket URL the
// client bundle dials (scripts/route-dns-prefetch.mjs). The server renders it
// into the room shell (server-static-pages.test.ts covers the HTML).
import { describe, expect, it } from 'vitest';
import { socketDnsPrefetchOrigins } from '../scripts/route-dns-prefetch.mjs';

describe('socketDnsPrefetchOrigins', () => {
  it('maps the production socket URL to its https origin', () => {
    expect(socketDnsPrefetchOrigins('wss://socket.mistboard.com')).toEqual([
      'https://socket.mistboard.com',
    ]);
    expect(socketDnsPrefetchOrigins('wss://socket.mistboard.com/?')).toEqual([
      'https://socket.mistboard.com',
    ]);
    expect(socketDnsPrefetchOrigins('ws://sock.example.test:8080/ws')).toEqual([
      'http://sock.example.test:8080',
    ]);
  });

  it('gives no hint when no separate host is configured or the value is unusable', () => {
    for (const value of [undefined, null, '', '   ', 'not a url', 'javascript:alert(1)']) {
      expect(socketDnsPrefetchOrigins(value)).toEqual([]);
    }
  });

  it('gives no hint for a dev pair on loopback', () => {
    expect(socketDnsPrefetchOrigins('ws://localhost:3001')).toEqual([]);
    expect(socketDnsPrefetchOrigins('ws://127.0.0.1:3011')).toEqual([]);
  });
});
