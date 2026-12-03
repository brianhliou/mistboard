import { DARK_CHESS_SPEC_ID, DARK_XIANGQI_SPEC_ID, XIANGQI_SPEC_ID } from '@mistboard/game';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FOG_ENGINE_PREWAKE_URL,
  prewakeFogEngineForSetup,
  resetFogEnginePrewakeForTests,
} from './fog-engine-prewake';

describe('prewakeFogEngineForSetup', () => {
  beforeEach(() => resetFogEnginePrewakeForTests());

  it('asks the server to wake the fog engine when a fog variant is picked against the computer', () => {
    const fetch = vi.fn(async () => new Response(null, { status: 202 }));
    expect(prewakeFogEngineForSetup('pve', DARK_CHESS_SPEC_ID, { fetch, now: () => 0 })).toBe(true);
    expect(fetch).toHaveBeenCalledWith(FOG_ENGINE_PREWAKE_URL, { method: 'POST', keepalive: true });
  });

  it('stays quiet for other variants and for games between people', () => {
    const fetch = vi.fn(async () => new Response(null, { status: 202 }));
    expect(prewakeFogEngineForSetup('pve', XIANGQI_SPEC_ID, { fetch })).toBe(false);
    expect(prewakeFogEngineForSetup('pvp', DARK_CHESS_SPEC_ID, { fetch })).toBe(false);
    expect(prewakeFogEngineForSetup('lobby', DARK_XIANGQI_SPEC_ID, { fetch })).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('asks at most once every two minutes, across both fog variants', () => {
    const fetch = vi.fn(async () => new Response(null, { status: 202 }));
    let now = 0;
    expect(prewakeFogEngineForSetup('pve', DARK_CHESS_SPEC_ID, { fetch, now: () => now })).toBe(
      true,
    );
    now = 60_000;
    expect(prewakeFogEngineForSetup('pve', DARK_XIANGQI_SPEC_ID, { fetch, now: () => now })).toBe(
      false,
    );
    now = 120_000;
    expect(prewakeFogEngineForSetup('pve', DARK_XIANGQI_SPEC_ID, { fetch, now: () => now })).toBe(
      true,
    );
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('swallows a failed request and a missing fetch', async () => {
    const fetch = vi.fn(async () => {
      throw new TypeError('offline');
    });
    expect(prewakeFogEngineForSetup('pve', DARK_CHESS_SPEC_ID, { fetch, now: () => 0 })).toBe(true);
    await Promise.resolve();
    resetFogEnginePrewakeForTests();
    const broken = (() => {
      throw new Error('no fetch');
    }) as unknown as typeof globalThis.fetch;
    expect(() =>
      prewakeFogEngineForSetup('pve', DARK_CHESS_SPEC_ID, { fetch: broken }),
    ).not.toThrow();
  });
});
