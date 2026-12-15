// Shared one-pass scan over every live room, feeding the presence surfaces
// (/api/players/online, /api/live-stats, /api/relations/online-following).
//
// "online" counts distinct humans connected, not distinct sockets. A signed-in
// user spanning several tabs/rooms/devices shares one userId, so collapse on
// that; anonymous connections fall back to the per-room client id (already
// shared across tabs of the same room via localStorage). The u:/c: prefixes
// keep the two id spaces from colliding. Engines never enter room.clients, so
// they don't inflate this.

import { isStaleLiveRoom } from './current-games.js';
import { type DeployGateRoom, isGameInPlay } from './deploy-gate.js';
import type { HttpApiContext } from './routes/lib.js';
import { registeredVariantTenants } from './variant-tenant/registry.js';
import { isUnlistedPlaytestGame, listedOnSurface } from './watch-channels.js';

export interface LiveRoomStats {
  // Games genuinely in play, per the shared isGameInPlay predicate — NOT the
  // size of playingRoomIds below. A room stays `status: 'playing'` while paused
  // and while abandoned (the reapers cannot claim every abandoned room; see
  // variant-tenant/reaper-coverage.test.ts), so counting raw status advertised
  // dead rooms on the landing page: prod showed "7 games in play" against 0
  // players online and nothing featurable on TV.
  // A live room also drops out once its last move is older than its time
  // class's window (isStaleLiveRoom, the rule /games lists by), so the count
  // matches the page it links to. FFQ playtests never enter this public count.
  // Before that, abandoned rapid games stayed in
  // the count for up to 10 minutes after /games had dropped them at 5.
  playing: number;
  // Per game spec id: people seated in rooms counted in `playing` above, one per
  // occupied seat (several tabs on one seat count once), so a game between two
  // guests reads "2 playing" and a game against a bot "1". Spectators never
  // count. The homepage's "N playing" per variant reads it, so an
  // engine-vs-engine room (bakeoff, ladder runs) that nobody sits in does not
  // advertise a variant as busy. Zero entries are
  // absent. Legacy rooms key on the projection's variant id, which is the game
  // spec id ('dark-chess'); tenant rooms on the tenant's gameSpecId.
  playingBySpec: Record<string, number>;
  // Room ids of every room whose status is 'playing', INCLUDING the paused and
  // abandoned ones excluded from `playing` above. This is a dedupe key, not a
  // count: callers fold in durable sources (e.g. active correspondence games)
  // and must not re-add a room that is already represented here.
  playingRoomIds: Set<string>;
  onlineIdentities: Set<string>;
  playingUserIds: Set<string>;
  // Seated human -> the room a spectator can open to watch them (the friends
  // menu's Watch link). A user seated in several playing rooms gets one that
  // is genuinely in play over one that is paused or idle. A tenant room is
  // linked only while its tenant is enabled and publicly listable, so the
  // link never lands on a closed surface. The id only: what a spectator then sees is the room's own
  // public view (roomViewPolicy), so no game state rides on this map.
  playingRoomByUserId: Map<string, string>;
  // What each room in playingRoomByUserId is: its game spec id and time
  // control, for the friends menu's "playing Xiangqi 5+3" line. Both are on
  // the room's public page already; nothing about the position.
  linkedRoomGames: Map<string, LinkedRoomGame>;
  anonymousOnline: number;
}

export type LinkedRoomGame = {
  gameSpecId: string;
  timeControl: { initialMs: number; incrementMs: number; daysPerMove?: number } | null;
};

// One pass over every live room (legacy dark-chess map + all variant-tenant
// maps) collecting the connection facts the presence surfaces need.
export function collectLiveRoomStats(
  ctx: HttpApiContext,
  nowMs: number = Date.now(),
): LiveRoomStats {
  const onlineIdentities = new Set<string>();
  const playingUserIds = new Set<string>();
  const playingRoomByUserId = new Map<string, string>();
  // Users whose linked room above is genuinely in play; a later in-play room
  // never displaces one of these, and an idle one never displaces anything.
  const linkedInPlay = new Set<string>();
  const linkedRoomGames = new Map<string, LinkedRoomGame>();
  const linkRoom = (userId: string, roomId: string, inPlay: boolean, game: LinkedRoomGame) => {
    if (linkedInPlay.has(userId)) return;
    if (inPlay) {
      playingRoomByUserId.set(userId, roomId);
      linkedInPlay.add(userId);
    } else if (!playingRoomByUserId.has(userId)) {
      playingRoomByUserId.set(userId, roomId);
    } else {
      return;
    }
    linkedRoomGames.set(roomId, game);
  };
  const playingRoomIds = new Set<string>();
  const playingBySpec: Record<string, number> = {};
  let playing = 0;
  const countSpec = (specId: string, seats: number) => {
    if (seats > 0) playingBySpec[specId] = (playingBySpec[specId] ?? 0) + seats;
  };
  for (const [roomId, room] of ctx.rooms.entries()) {
    const discoverable = !isUnlistedPlaytestGame({
      roomId,
      gameSpecId: room.gameSpecId,
      timeControl: room.timeControl,
    });
    const roomPlaying = room.projection.state.status.type === 'playing';
    // EvE (engine-vs-engine) counts as a game in play: this is an activity
    // count, not a "humans playing now" count. playingUserIds below still
    // tracks only seated humans, for presence.
    let inPlay = false;
    if (roomPlaying) {
      playingRoomIds.add(roomId);
      inPlay =
        isGameInPlay(room, nowMs) &&
        !isStaleLiveRoom(room, room.timeControl, room.events ?? [], nowMs);
      if (inPlay && discoverable) playing += 1;
    }
    const seated = new Set<string>();
    for (const client of room.clients) {
      onlineIdentities.add(client.userId ? `u:${client.userId}` : `c:${client.id}`);
      if (client.seat !== 'spectator') seated.add(String(client.seat));
      if (roomPlaying && client.userId && client.seat !== 'spectator') {
        playingUserIds.add(client.userId);
        if (discoverable) {
          linkRoom(client.userId, roomId, inPlay, {
            gameSpecId: room.gameSpecId ?? room.projection.variant,
            timeControl: linkedTimeControl(room.timeControl),
          });
        }
      }
    }
    if (inPlay && discoverable) countSpec(room.projection.variant, seated.size);
  }
  for (const tenant of registeredVariantTenants()) {
    const linkable = tenant.enabled() && listedOnSurface(tenant.gameSpecId);
    for (const [roomId, room] of tenant.rooms.entries()) {
      const discoverable = !isUnlistedPlaytestGame({
        roomId,
        gameSpecId: tenant.gameSpecId,
        timeControl: room.projection?.timeControl,
      });
      const roomPlaying = room.projection?.state.status.type === 'playing';
      let inPlay = false;
      if (roomPlaying) {
        playingRoomIds.add(roomId);
        inPlay =
          isGameInPlay(room as DeployGateRoom, nowMs) &&
          !isStaleLiveRoom(
            room as DeployGateRoom,
            room.projection?.timeControl,
            room.events ?? [],
            nowMs,
          );
        if (inPlay && discoverable) playing += 1;
      }
      const seated = new Set<string>();
      for (const client of room.clients) {
        if (client.seat && client.seat !== 'spectator') seated.add(String(client.seat));
        if (client.userId) {
          onlineIdentities.add(`u:${client.userId}`);
          if (roomPlaying && client.seat && client.seat !== 'spectator') {
            playingUserIds.add(client.userId);
            if (linkable && discoverable) {
              linkRoom(client.userId, roomId, inPlay, {
                gameSpecId: tenant.gameSpecId,
                timeControl: linkedTimeControl(room.projection?.timeControl),
              });
            }
          }
        } else if (client.id) {
          onlineIdentities.add(`c:${client.id}`);
        }
      }
      // The per-variant count is public (/api/live-stats, the homepage "N
      // playing"), so an unlisted tenant's room stays out of it: a hidden
      // playtest an admin plays on prod (Three Kingdoms banqi, #684) must not
      // name itself there.
      if (inPlay && linkable && discoverable) countSpec(tenant.gameSpecId, seated.size);
    }
  }
  let anonymousOnline = 0;
  for (const identity of onlineIdentities) {
    if (identity.startsWith('c:')) anonymousOnline += 1;
  }
  return {
    playing,
    playingBySpec,
    playingRoomIds,
    onlineIdentities,
    playingUserIds,
    playingRoomByUserId,
    linkedRoomGames,
    anonymousOnline,
  };
}

function linkedTimeControl(
  timeControl: { initialMs: number; incrementMs: number; daysPerMove?: number } | null | undefined,
): LinkedRoomGame['timeControl'] {
  if (!timeControl) return null;
  return {
    initialMs: timeControl.initialMs,
    incrementMs: timeControl.incrementMs,
    ...(timeControl.daysPerMove != null ? { daysPerMove: timeControl.daysPerMove } : {}),
  };
}
