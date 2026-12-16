import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FLAIR_KEYS, ZODIAC_FLAIR_ART, zodiacFlairSrc } from './flair.js';

// The zodiac art and its discs.json come from the flair art pipeline; the
// bundle carries its own copy of the disc colours and versions in
// ZODIAC_FLAIR_ART, since fetching a JSON file to paint an avatar would cost a
// round trip per page. This keeps the copy honest: a re-export that moves a
// colour or bumps a version without the map, or a key with no image, fails here.
const ZODIAC_DIR = join(dirname(fileURLToPath(import.meta.url)), '../public/flair/zodiac');

type DiscEntry = { disc: string; version: number };

function readDiscs(): Record<string, DiscEntry> {
  return JSON.parse(readFileSync(join(ZODIAC_DIR, 'discs.json'), 'utf8')) as Record<
    string,
    DiscEntry
  >;
}

describe('zodiac flair art', () => {
  it('matches discs.json key for key, colour for colour, version for version', () => {
    const discs = readDiscs();
    expect(Object.keys(ZODIAC_FLAIR_ART).sort()).toEqual(Object.keys(discs).sort());
    for (const [key, art] of Object.entries(ZODIAC_FLAIR_ART)) {
      expect(art.disc, key).toBe(discs[key]?.disc);
      expect(art.version, key).toBe(discs[key]?.version);
      expect(art.disc, key).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  it('has an image for every zodiac key, and no image without a key', () => {
    for (const key of Object.keys(ZODIAC_FLAIR_ART)) {
      expect(existsSync(join(ZODIAC_DIR, `${key}.webp`)), `${key}.webp is missing`).toBe(true);
      expect(FLAIR_KEYS).toContain(key);
      expect(zodiacFlairSrc(key)).toBe(
        `/flair/zodiac/${key}.webp?v=${ZODIAC_FLAIR_ART[key]!.version}`,
      );
    }
    const images = readdirSync(ZODIAC_DIR)
      .filter((file) => file.endsWith('.webp'))
      .map((file) => file.replace(/\.webp$/, ''));
    expect(images.sort()).toEqual(Object.keys(ZODIAC_FLAIR_ART).sort());
  });

  it('fails on a planted mismatch', () => {
    // The check itself must catch a wrong colour: compare against a doctored copy.
    const doctored: Record<string, DiscEntry> = {
      ...readDiscs(),
      'zodiac-rat': { disc: '#000000', version: 1 },
    };
    const mismatched = Object.entries(ZODIAC_FLAIR_ART).filter(
      ([key, art]) => doctored[key]?.disc !== art.disc,
    );
    expect(mismatched.map(([key]) => key)).toEqual(['zodiac-rat']);
  });
});
