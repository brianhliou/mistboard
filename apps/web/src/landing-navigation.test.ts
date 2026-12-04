import { afterEach, describe, expect, it, vi } from 'vitest';
import { track } from './analytics.js';
import {
  landingNavigationKind,
  landingRoomTenantForUrl,
  prepareRoomTransition,
} from './landing.js';

vi.mock('./analytics.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./analytics.js')>()),
  track: vi.fn(),
}));

// A correspondence seek posted from the homepage navigates to /correspondence
// through the landing's room navigator. Swapped in as a room, it mounted the
// live shell with no room ("Access rejected"); only room URLs swap in place.
describe('landing navigation kind', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each(['false', 'true'])('routes FFQ directly to its live client with flag=%s', (flag) => {
    vi.stubEnv('VITE_FFQ_BANQI_ENABLED', flag);
    for (const url of ['/room/ffq_public', '/?room=ffq_public']) {
      expect(landingNavigationKind(url)).toBe('room');
      expect(landingRoomTenantForUrl(url)?.gameSpecId ?? null).toBe(
        flag === 'true' ? 'ffq-banqi' : null,
      );
    }
  });
  it('loads plain pages normally', () => {
    expect(landingNavigationKind('/correspondence')).toBe('page');
    expect(landingNavigationKind('/correspondence?seek=1')).toBe('page');
    expect(landingNavigationKind('/puzzles')).toBe('page');
  });

  it('swaps room URLs in place', () => {
    expect(landingNavigationKind('/room/xq_abc123')).toBe('room');
    expect(landingNavigationKind('/room/tkb_d52a34fc')).toBe('room');
    expect(landingNavigationKind('/?room=xq_abc123')).toBe('room');
  });
});

// Pageviews are manual (capture_pageview: false). The homepage's in-place swap
// to a room pushed the room URL with no pageview, so the room visit was missing
// from every path breakdown.
describe('landing to room swap', () => {
  it('counts a pageview for the room URL', () => {
    window.history.replaceState(null, '', '/');
    const root = document.createElement('div');
    const teardown = vi.fn();
    prepareRoomTransition(root, '/room/xq_abc123?utm_source=x', teardown, 'Xiangqi');
    expect(teardown).toHaveBeenCalledOnce();
    expect(window.location.pathname).toBe('/room/xq_abc123');
    expect(vi.mocked(track)).toHaveBeenCalledExactlyOnceWith('$pageview', {
      path: '/room/xq_abc123',
    });
    expect(document.title).toBe('Xiangqi · Mistboard');
  });
});
