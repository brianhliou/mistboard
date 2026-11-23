// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { alignLoopbackHost, readSeatTokenForRoom, writeSeatTokenForRoom } from './live-state.js';

describe('seat tokens survive a reload', () => {
  const token = 'a'.repeat(40);
  beforeEach(() => {
    // The runtime's own storage is not reliably present under vitest.
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, String(value)),
      removeItem: (key: string) => void values.delete(key),
    };
    Object.defineProperty(window, 'localStorage', { configurable: true, value: storage });
  });

  it('keeps every playable seat, the Chinese checkers blue seat included (#1232)', () => {
    for (const seat of ['white', 'black', 'red', 'blue'] as const) {
      writeSeatTokenForRoom(`room_${seat}`, { seat, token });
      expect(readSeatTokenForRoom(`room_${seat}`)).toEqual({ seat, token });
    }
  });

  it('drops a token stored for a seat no game has', () => {
    window.localStorage.setItem(
      'mistboard.seatToken.room_x',
      JSON.stringify({ seat: 'green', token }),
    );
    expect(readSeatTokenForRoom('room_x')).toBeNull();
  });
});

describe('alignLoopbackHost (dev socket URL)', () => {
  it('follows a page on 127.0.0.1 so the session cookie rides the socket', () => {
    expect(alignLoopbackHost('ws://localhost:3021', '127.0.0.1')).toBe('ws://127.0.0.1:3021');
  });

  it('follows a page on localhost the other way', () => {
    expect(alignLoopbackHost('ws://127.0.0.1:3021', 'localhost')).toBe('ws://localhost:3021');
  });

  it('keeps a path and leaves a matching host alone', () => {
    expect(alignLoopbackHost('ws://localhost:3021/ws', '127.0.0.1')).toBe('ws://127.0.0.1:3021/ws');
    expect(alignLoopbackHost('ws://localhost:3021', 'localhost')).toBe('ws://localhost:3021');
  });

  it('never rewrites a non-loopback socket', () => {
    expect(alignLoopbackHost('wss://ws.mistboard.com', '127.0.0.1')).toBe('wss://ws.mistboard.com');
    expect(alignLoopbackHost('wss://ws.mistboard.com', '192.168.1.20')).toBe(
      'wss://ws.mistboard.com',
    );
  });

  it('follows a LAN page so an opted-in phone can connect to the API socket', () => {
    expect(alignLoopbackHost('ws://127.0.0.1:3021', '192.168.1.20')).toBe('ws://192.168.1.20:3021');
    expect(alignLoopbackHost('ws://localhost:3021/ws', 'brians-mac.local')).toBe(
      'ws://brians-mac.local:3021/ws',
    );
  });
});
