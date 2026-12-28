/**
 * Correspondence deadline-warning email (C2). Each tick, the room_deadlines
 * sweeper hands the approaching, un-warned games to sweepDeadlineWarnings; this
 * module decides whether the per-game lead has been reached, sends the warning
 * through the shared Resend helper, and marks the row so it sends once per
 * deadline. The candidate query honors the account's deadline-email preference;
 * the turn nudge is deferred, and per-ply email is never done.
 */

import { DAY_MS } from '@mistboard/game';
import { sendCorrespondenceNotificationEmail } from './correspondence-notification-email.js';
import { logger } from './obs.js';
import * as persistence from './persistence.js';
import type { DeadlineWarningCandidate } from './persistence-room-deadlines.js';
import { correspondenceDeadlineEmail, playerEmailLanguage } from './player-email.js';
import { transactionalEmailConfigured } from './send-email.js';

const fromAddress = process.env.MISTBOARD_AUTH_EMAIL_FROM ?? process.env.RESEND_FROM_EMAIL;

export const correspondenceDeadlineWarningEnabled = transactionalEmailConfigured && !!fromAddress;

// Warn this far ahead of forfeit, but never more than a third of the per-move
// allowance — so a 1-day game warns ~8h out, not the instant the move starts
// (which would be per-move spam). 3- and 7-day games warn a full day out.
export const WARNING_MAX_LEAD_MS = DAY_MS;
export function deadlineWarningLeadMs(allowanceMs: number): number {
  return Math.min(WARNING_MAX_LEAD_MS, Math.round(allowanceMs / 3));
}

export type DeadlineWarningDeps = {
  // Defaults to the env-derived flag; injectable so the orchestration logic is
  // testable without configuring a provider.
  enabled: boolean;
  listCandidates: (now: Date, maxLeadMs: number) => Promise<DeadlineWarningCandidate[]>;
  send: (candidate: DeadlineWarningCandidate, remainingMs: number) => Promise<boolean>;
  markWarned: (roomId: string, at: Date) => Promise<void>;
};

// Warnings the provider accepted whose "warned" write then failed, by room, with
// the deadline they were for. The pass runs every minute, so the next ones retry
// the write, never the email.
const acceptedUnmarked = new Map<string, number>();

export async function sweepDeadlineWarnings(
  now: Date,
  deps: Partial<DeadlineWarningDeps> = {},
): Promise<void> {
  if (!(deps.enabled ?? correspondenceDeadlineWarningEnabled)) return;
  const listCandidates = deps.listCandidates ?? persistence.listDeadlineWarningCandidates;
  const send = deps.send ?? sendDeadlineWarningEmail;
  const markWarned = deps.markWarned ?? persistence.markRoomDeadlineWarned;

  let candidates: DeadlineWarningCandidate[];
  try {
    candidates = await listCandidates(now, WARNING_MAX_LEAD_MS);
  } catch (err) {
    logger.error(
      { kind: 'deadline_warning_list_failure', error: (err as Error).message, at: now.getTime() },
      'deadline warning list failure',
    );
    return;
  }

  for (const candidate of candidates) {
    const remainingMs = candidate.dueAt.getTime() - now.getTime();
    // Already-due rows are the timeout pass's job; rows not yet inside this
    // game's lead window wait for a later sweep.
    if (remainingMs <= 0 || remainingMs > deadlineWarningLeadMs(candidate.allowanceMs)) continue;
    try {
      // Mark only after a successful send, so a transient email failure retries
      // next sweep instead of silently dropping the load-bearing warning.
      const deadline = candidate.dueAt.getTime();
      if (acceptedUnmarked.get(candidate.roomId) !== deadline) {
        if (!(await send(candidate, remainingMs))) continue;
        acceptedUnmarked.set(candidate.roomId, deadline);
      }
      await markWarned(candidate.roomId, now);
      acceptedUnmarked.delete(candidate.roomId);
    } catch (err) {
      logger.error(
        {
          kind: 'deadline_warning_room_failure',
          room_id: candidate.roomId,
          error: (err as Error).message,
          at: now.getTime(),
        },
        'deadline warning room failure',
      );
    }
  }
}

async function sendDeadlineWarningEmail(
  candidate: DeadlineWarningCandidate,
  remainingMs: number,
): Promise<boolean> {
  if (!fromAddress) return false;
  // Before the opening moves the sweeper aborts the room (lifecycle
  // tenantAbortPhaseFor), so the copy says "forfeited, or cancelled": plain
  // "forfeited" would be untrue for exactly the recipient most likely to read
  // it, someone who never played a move.
  const email = correspondenceDeadlineEmail(
    {
      roomId: candidate.roomId,
      gameSpecId: candidate.gameSpecId,
      opponentName: candidate.opponentName,
      allowanceMs: candidate.allowanceMs,
      remainingMs,
    },
    playerEmailLanguage({
      locale: candidate.recipientLocale,
      lastUsedLocale: candidate.recipientLastUsedLocale,
    }),
  );
  const result = await sendCorrespondenceNotificationEmail(
    {
      from: fromAddress,
      to: [candidate.recipientEmail],
      subject: email.subject,
      text: email.text,
      html: email.html,
    },
    {
      kind: 'deadline-warning',
      userId: candidate.recipientUserId,
      roomIds: [candidate.roomId],
      onceKey: `deadline-warning/${candidate.roomId}/${candidate.dueAt.getTime()}`,
    },
  );
  if (!result.ok) {
    logger.error(
      {
        kind: 'deadline_warning_email_failure',
        room_id: candidate.roomId,
        status_code: result.statusCode,
        error: result.error,
      },
      'deadline warning email failure',
    );
    return false;
  }
  logger.info(
    { kind: 'deadline_warning_email_sent', room_id: candidate.roomId },
    'deadline warning email sent',
  );
  return true;
}
