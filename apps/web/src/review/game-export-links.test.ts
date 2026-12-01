import { EMBED_DEFAULT_HEIGHT, EMBED_DEFAULT_WIDTH, GAME_IMAGE_VERSION } from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import { gameExportShareExtra, gameImageLink } from './game-export-links.js';

function rows(variant: string, roomId: string) {
  const { shareExtra } = gameExportShareExtra(variant, roomId, 'https://mistboard.com');
  const host = document.createElement('div');
  host.append(...shareExtra);
  const links = Array.from(host.querySelectorAll<HTMLAnchorElement>('.review-share__download'));
  return {
    host,
    links: links.map((link) => [
      link.textContent,
      link.getAttribute('href'),
      link.getAttribute('download'),
    ]),
    embed: host.querySelector<HTMLTextAreaElement>('textarea')?.value ?? '',
  };
}

describe('the finished game share rows', () => {
  it('downloads each export format, then the board image', () => {
    expect(rows('xiangqi', 'xq_abc').links).toEqual([
      ['PGN', '/api/games/xq_abc/export.pgn', 'mistboard-xq_abc.pgn'],
      ['JSON', '/api/games/xq_abc/export.json', 'mistboard-xq_abc.json'],
      // Versioned like the og:image URL, so a look change reaches past the CDN.
      ['Image', `/og/game/xq_abc.png?v=${GAME_IMAGE_VERSION}`, 'mistboard-xq_abc.png'],
    ]);
    // The hidden-piece variants offer PGN too since their movetext names every
    // reveal (#484); a JSON-only variant still gets its image.
    expect(rows('jieqi', 'jq_1').links.map(([text]) => text)).toEqual(['PGN', 'JSON', 'Image']);
    expect(rows('jungle', 'jgl_1').links.map(([text]) => text)).toEqual(['JSON', 'Image']);
  });

  it('downloads a finished Three Kingdoms Banqi game as its masked PGN and JSON', () => {
    expect(rows('three-kingdoms-banqi', 'tkb_1').links).toEqual([
      ['PGN', '/api/games/tkb_1/export.pgn', 'mistboard-tkb_1.pgn'],
      ['JSON', '/api/games/tkb_1/export.json', 'mistboard-tkb_1.json'],
      ['Image', `/og/game/tkb_1.png?v=${GAME_IMAGE_VERSION}`, 'mistboard-tkb_1.png'],
    ]);
  });

  it('offers the embed iframe for the game, at the site default frame size', () => {
    const { embed, host } = rows('dark-chess', 'room-9');
    expect(embed).toBe(
      `<iframe src="https://mistboard.com/embed/game/room-9" width="${EMBED_DEFAULT_WIDTH}" ` +
        `height="${EMBED_DEFAULT_HEIGHT}" style="max-width:100%;border:0" frameborder="0" ` +
        'loading="lazy" title="Fog Chess · Mistboard"></iframe>',
    );
    const labels = Array.from(
      host.querySelectorAll('.review-share__label'),
      (el) => el.textContent,
    );
    expect(labels).toEqual(['Download', 'Embed']);
  });

  it('escapes a room id into the paths it builds', () => {
    const { links, embed } = rows('xiangqi', 'a b');
    expect(links[0]?.[1]).toBe('/api/games/a%20b/export.pgn');
    expect(embed).toContain('/embed/game/a%20b"');
  });

  // Go's card (#1231) is drawn in the page's zh script; English is the absent
  // parameter, which is also what every other variant's row keeps asking for.
  it('asks for the board image in a zh page language, and English with no lang', () => {
    const base = `/og/game/go_1.png?v=${GAME_IMAGE_VERSION}`;
    expect(gameImageLink('go_1').href).toBe(base);
    expect(gameImageLink('go_1', 'en').href).toBe(base);
    expect(gameImageLink('go_1', 'zh-Hans').href).toBe(`${base}&lang=zh-hans`);
    expect(gameImageLink('go_1', 'zh-Hant').href).toBe(`${base}&lang=zh-hant`);
    expect(gameImageLink('go_1', 'zh-Hant').filename).toBe('mistboard-go_1.png');
  });
});
