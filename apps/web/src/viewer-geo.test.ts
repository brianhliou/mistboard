import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isBlockedForViewer, VIEWER_COUNTRY_ARRIVED_EVENT, viewerCountry } from './viewer-geo.js';

function clearCountryCookie(): void {
  document.cookie = 'mb_cc=; Max-Age=0; Path=/';
}

describe('viewer geo', () => {
  afterEach(clearCountryCookie);

  it('reads the country cookie and ignores malformed values', () => {
    expect(viewerCountry()).toBeNull();
    document.cookie = 'mb_cc=CN; Path=/';
    expect(viewerCountry()).toBe('CN');
    clearCountryCookie();
    document.cookie = 'mb_cc=china; Path=/';
    expect(viewerCountry()).toBeNull();
  });

  it('blocks only a known country on the list; unknown viewers see everything', () => {
    expect(isBlockedForViewer(['CN'])).toBe(false);
    document.cookie = 'mb_cc=US; Path=/';
    expect(isBlockedForViewer(['CN'])).toBe(false);
    expect(isBlockedForViewer(undefined)).toBe(false);
    clearCountryCookie();
    document.cookie = 'mb_cc=CN; Path=/';
    expect(isBlockedForViewer(['CN'])).toBe(true);
    expect(isBlockedForViewer([])).toBe(false);
  });
});

// The edge-cached homes set no cookie (#1336), so index.html's head asks
// /api/viewer-country for it. Runs the script as the page ships it.
describe("index.html's viewer-country request", () => {
  const html = readFileSync(resolve(__dirname, '../index.html'), 'utf8');
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map((match) => match[1])
    .find((body) => body.includes('/api/viewer-country'));

  afterEach(() => {
    clearCountryCookie();
    vi.unstubAllGlobals();
  });

  async function run(answer: unknown): Promise<{ fetched: string[]; arrived: number }> {
    const fetched: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        fetched.push(url);
        return new Response(JSON.stringify(answer), { status: 200 });
      }),
    );
    let arrived = 0;
    const count = () => {
      arrived += 1;
    };
    window.addEventListener(VIEWER_COUNTRY_ARRIVED_EVENT, count);
    new Function(script ?? '')();
    await new Promise((done) => setTimeout(done, 0));
    window.removeEventListener(VIEWER_COUNTRY_ARRIVED_EVENT, count);
    return { fetched, arrived };
  }

  it('is in the head, ahead of the app bundle', () => {
    expect(script).toBeDefined();
    const at = html.indexOf('/api/viewer-country');
    expect(at).toBeLessThan(html.indexOf('<script type="module"'));
    expect(at).toBeLessThan(html.indexOf('</head>'));
  });

  it('asks when the browser holds no country, and announces the answer', async () => {
    expect(await run({ country: 'CN' })).toEqual({
      fetched: ['/api/viewer-country'],
      arrived: 1,
    });
  });

  it('stays quiet when the server knows no country', async () => {
    expect(await run({ country: null })).toEqual({ fetched: ['/api/viewer-country'], arrived: 0 });
  });

  it('does not ask again once the cookie is there', async () => {
    document.cookie = 'mb_cc=TW; Path=/';
    expect(await run({ country: 'TW' })).toEqual({ fetched: [], arrived: 0 });
  });
});
