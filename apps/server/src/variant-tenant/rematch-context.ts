import { isUserIdFairPlayMarked } from '../fair-play.js';
/**
 * The rematch context every tenant gets by default (rematch.ts): the new room is
 * made by the tenant registration's own lobby factory, the same one a lobby
 * match uses, so each variant's room rules (a fresh deal for jieqi, banqi and
 * flip jungle, a fresh fog for Fog Xiangqi) apply without any rematch code of
 * its own. Built from the registry by room id, so nothing has to be forwarded
 * through each registration's attachWebSocket.
 *
 * Until 2026-10-14 this was jieqi's own context (jieqi-registration.ts), the
 * only tenant opted in; every other tenant's PvP finished room showed New
 * opponent and no Rematch.
 */

import {
  clockPolicyKindFor,
  isCustomLivePace,
  isRatedTimeControl,
  type RoomTimeControl,
} from '@mistboard/game';
import { ratedEnabled } from '../feature-flags.js';
import { logger } from '../obs.js';
import * as persistence from '../persistence.js';
import { lookupStatsExcluded } from '../rated-stats-excluded.js';
import { lobbyTakesCustomPace } from '../routes/lib.js';
import { persistenceRecordForTenantSeatToken } from './events.js';
import { variantTenantForRoomId } from './registry.js';
import type { TenantRematchClient, TenantRematchContext } from './rematch.js';
import { mintTenantSeatToken } from './seat-session.js';
import type { TenantGameStateLike, TenantRuntimeRoom, TenantSeatTokenState } from './tenant.js';

/**
 * Whether a rated game may rematch rated: the room was rated and both seats are
 * accounts (rematch.ts checks those), and a new rated room would be granted
 * today: the rated switch, a lobby that offers rated, and a rated pace. A rated
 * pace is a rated preset or, where the lobby takes one (#1398), a custom live
 * pace, rated in the class its estimated length falls in (bucketForGame).
 */
export function rematchStaysRated(
  rated: boolean,
  lobbySupportsRated: boolean,
  timeControl: RoomTimeControl | undefined,
  lobbyTakesCustom = false,
): boolean {
  return (
    rated &&
    lobbySupportsRated &&
    ratedEnabled() &&
    timeControl !== undefined &&
    (isRatedTimeControl(timeControl) ||
      (lobbyTakesCustom &&
        timeControl.daysPerMove === undefined &&
        isCustomLivePace(timeControl.initialMs, timeControl.incrementMs)))
  );
}

export function registeredTenantRematchContext<
  Kind extends string,
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  Spec extends string,
  Client extends TenantRematchClient<C>,
>(
  roomId: string,
  send: (client: Client, payload: unknown) => void,
): TenantRematchContext<Kind, C, M, State, Spec, Client> | null {
  const registration = variantTenantForRoomId(roomId);
  if (!registration) return null;
  const lobby = registration.lobby;
  // The lobby factory, else the invite-only tenant's own (always casual).
  const roomFactory = lobby
    ? (timeControl: RoomTimeControl | undefined, rated: boolean) =>
        lobby.createRoom(
          timeControl,
          rematchStaysRated(
            rated,
            lobby.supportsRated,
            timeControl,
            lobbyTakesCustomPace(registration),
          ),
        )
    : registration.rematchRoom
      ? (timeControl: RoomTimeControl | undefined) =>
          registration.rematchRoom!.createRoom(timeControl)
      : null;
  if (!roomFactory) return null;
  type Room = TenantRuntimeRoom<Kind, C, M, State, Spec>;
  return {
    send,
    createRoom: async (timeControl, rated) => {
      try {
        const created = await roomFactory(timeControl, rated);
        const room = registration.rooms.get(created.id);
        if (!room) return { ok: false, error: 'room_not_live' };
        return { ok: true, room: room as unknown as Room };
      } catch (err) {
        logger.warn(
          { kind: `${registration.errorPrefix}_rematch_create_failed`, roomId, err },
          'rematch room creation failed',
        );
        return { ok: false, error: 'create_failed' };
      }
    },
    buildRoomUrl: (id) => `/room/${encodeURIComponent(id)}`,
    accountMayPlay: async (userId) => {
      if (persistence.isInitialized() && (await persistence.isUserIdPlayDisabled(userId))) {
        return false;
      }
      // Pre-issued rematch tokens bypass new-seat admission. Recheck the
      // variant grant here too, before creating a room for either account.
      return persistence.mayPlayVariantByUserId(userId, registration.gameSpecId);
    },
    accountMayRate: async (userId) =>
      !persistence.isInitialized() || !(await isUserIdFairPlayMarked(userId)),
    accountStatsExcluded: lookupStatsExcluded,
    issueSeatToken: async (room, seat, identity) => {
      if (clockPolicyKindFor(room.projection.timeControl) === 'days-per-move') {
        if (!registration.issueCorrespondenceSeatToken)
          throw new Error('correspondence rematch seating unavailable');
        return registration.issueCorrespondenceSeatToken(room as never, seat, identity) as Promise<{
          rawToken: string;
          state: TenantSeatTokenState<C>;
        }>;
      }
      const minted = mintTenantSeatToken(room, seat, identity);
      if (persistence.isInitialized()) {
        await persistence.upsertRoomSeatToken(
          room.id,
          persistenceRecordForTenantSeatToken(minted.state),
        );
      }
      return minted;
    },
  };
}
