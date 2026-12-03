import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EN_PLAY } from './i18n/catalogs/play.js';
import { pausedOverlayKeys } from './paused-overlay-copy.js';

describe('paused overlay copy (#1301)', () => {
  it('says the restart is happening while the socket is down', () => {
    expect(pausedOverlayKeys({ connected: false, pauseReason: 'shutdown' }).body).toBe(
      'live.pausedBody',
    );
  });

  it('says the server has restarted once this client is back on the new build', () => {
    expect(pausedOverlayKeys({ connected: true, pauseReason: 'shutdown' }).body).toBe(
      'live.pausedAfterRestartBody',
    );
    expect(pausedOverlayKeys({ connected: true, pauseReason: 'orphaned' }).body).toBe(
      'live.pausedAfterRestartBody',
    );
  });

  it('keeps the engine-failure sentence and does not call an admin pause a restart', () => {
    expect(pausedOverlayKeys({ connected: true, pauseReason: 'engine-error' })).toEqual({
      title: 'live.pausedEngineStopped',
      body: 'live.pausedEngineStoppedBody',
    });
    expect(pausedOverlayKeys({ connected: true, pauseReason: 'admin' }).body).toBe(
      'live.pausedBody',
    );
  });

  it('is written in every locale, with no em dashes', () => {
    // The zh catalogs stay out of the static import graph (catalog.test.ts),
    // so they are read as text.
    const lines = [(EN_PLAY as Record<string, string>)['live.pausedAfterRestartBody']];
    for (const locale of ['zh-hans', 'zh-hant']) {
      const source = readFileSync(
        join(process.cwd(), 'src', 'i18n', 'catalogs', `play.${locale}.ts`),
        'utf8',
      );
      lines.push(source.match(/'live\.pausedAfterRestartBody':\s*'([^']+)'/)?.[1] ?? '');
    }
    for (const line of lines) {
      expect(line).toBeTruthy();
      expect(line).not.toContain('\u2014');
    }
  });
});
