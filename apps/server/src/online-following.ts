// Rows for GET /api/relations/online-following (the header Friends menu): the
// viewer's follow set intersected with the in-memory presence map.
//
// Pure so the visibility and payload-shape rules are unit-tested without a
// database. The rules:
// - Private profiles never appear, even to their followers (the same gate as
//   /api/players/online).
// - A row carries exactly handle, displayName, title, flair, rating, record,
//   playing, roomUrl and game. roomUrl is set only for a friend seated in a
//   playing room, and is the room's page path: a spectator who opens it gets
//   the room's public view (roomViewPolicy), so nothing about the position is
//   added here. game is that room's variant and time control (what its page
//   header already shows), and null whenever roomUrl is.
// - record is the viewer's own W/D/L against the friend (persistence-friends.ts),
//   flair is gated like every flair read (null for a private profile, which
//   never reaches this list anyway).

import type { FlairKey } from './flair.js';
import type { LinkedRoomGame } from './live-room-stats.js';
import type { BestRatingEntry } from './persistence.js';
import type { PlayerTitle } from './persistence-titles.js';
import type { PresenceEntry } from './presence.js';

export type OnlineFollowingRow = {
  handle: string;
  displayName: string;
  title: PlayerTitle | null;
  flair: FlairKey | null;
  rating: BestRatingEntry | null;
  record: OnlineFollowingRecord | null;
  playing: boolean;
  roomUrl: string | null;
  game: LinkedRoomGame | null;
};

export type OnlineFollowingRecord = { wins: number; draws: number; losses: number };

export function onlineFollowingEntries(
  presence: readonly PresenceEntry[],
  following: ReadonlySet<string>,
): PresenceEntry[] {
  return presence
    .filter((entry) => following.has(entry.userId) && entry.profileVisibility !== 'private')
    .sort((a, b) => a.handle.localeCompare(b.handle));
}

export function onlineFollowingRows(
  listed: readonly PresenceEntry[],
  stats: {
    playingUserIds: ReadonlySet<string>;
    playingRoomByUserId: ReadonlyMap<string, string>;
    linkedRoomGames?: ReadonlyMap<string, LinkedRoomGame>;
  },
  ratings: ReadonlyMap<string, BestRatingEntry>,
  extras: {
    records?: ReadonlyMap<string, OnlineFollowingRecord>;
    flairs?: ReadonlyMap<string, FlairKey>;
  } = {},
): OnlineFollowingRow[] {
  return listed.map((entry) => {
    const playing = stats.playingUserIds.has(entry.userId);
    const roomId = playing ? stats.playingRoomByUserId.get(entry.userId) : undefined;
    const record = extras.records?.get(entry.userId);
    const game = roomId ? stats.linkedRoomGames?.get(roomId) : undefined;
    return {
      handle: entry.handle,
      displayName: entry.displayName,
      title: entry.title,
      flair: extras.flairs?.get(entry.userId) ?? null,
      rating: ratings.get(entry.userId) ?? null,
      record: record ? { wins: record.wins, draws: record.draws, losses: record.losses } : null,
      playing,
      roomUrl: roomId ? `/room/${encodeURIComponent(roomId)}` : null,
      game: game ? { gameSpecId: game.gameSpecId, timeControl: game.timeControl } : null,
    };
  });
}
