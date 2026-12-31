import { describe, expect, it } from 'vitest';
import { nextRoomHref, playPagePath, playPageRoomId, roomIdFromPath } from './room-url.js';

const at = (url: string) => new URL(url, 'https://mistboard.com') as unknown as Location;

describe('a play page and its room', () => {
  it('knows a play page from the index, a room and everything else', () => {
    expect(playPagePath(at('/play/jieqi'))).toBe('/play/jieqi');
    expect(playPagePath(at('/zh-hans/play/jieqi/?room=jq_1'))).toBe('/zh-hans/play/jieqi');
    for (const other of ['/play', '/', '/room/jq_1', '/rules/jieqi', '/play/jieqi/more']) {
      expect(playPagePath(at(other)), other).toBeNull();
    }
  });

  it('reads the room a play page has open, and only there', () => {
    expect(playPageRoomId(at('/play/jieqi?room=jq_1'))).toBe('jq_1');
    expect(playPageRoomId(at('/play/jieqi'))).toBeNull();
    expect(playPageRoomId(at('/room/jq_1?room=jq_2'))).toBeNull();
  });

  it('keeps the next game on the page it started from', () => {
    expect(nextRoomHref('/room/jq_2', at('/zh-hant/play/jieqi?room=jq_1'))).toBe(
      '/zh-hant/play/jieqi?room=jq_2',
    );
    expect(nextRoomHref('/room/jq_2', at('/room/jq_1'))).toBe('/room/jq_2');
    // Something that is not a room is left alone.
    expect(nextRoomHref('/?play=lobby', at('/play/jieqi'))).toBe('/?play=lobby');
  });

  it('reads a room address', () => {
    expect(roomIdFromPath('/room/jq_1/')).toBe('jq_1');
    expect(roomIdFromPath('/rooms')).toBeNull();
  });
});
