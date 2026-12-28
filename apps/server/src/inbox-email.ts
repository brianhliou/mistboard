/** Unread DM notices (#913). Eligibility and delivery watermarks live in
 * persistence-inbox-email.ts; no query or renderer in this path reads DM text.
 *
 * One email, then silence until the player opens a page again. Each email is
 * reserved in the database before the provider is called, so any failure after
 * that costs at most the one email and can never repeat it.
 *
 * Called by the correspondence deadline tick, with no separate timer. */
import { dmEmailUnsubscribe, dmEmailUnsubscribeSecret } from './inbox-email-unsubscribe.js';
import { logger } from './obs.js';
import * as persistence from './persistence-inbox-email.js';
import { inboxNoticeEmail, playerEmailLanguage } from './player-email.js';
import { sendTransactionalEmail, transactionalEmailConfigured } from './send-email.js';

const fromAddress = process.env.MISTBOARD_AUTH_EMAIL_FROM ?? process.env.RESEND_FROM_EMAIL;

// Off unless MISTBOARD_DM_EMAIL_ENABLED=1: the unsubscribe key reuses a secret
// prod already has, so without this switch the deploy that ships the code
// would also start mailing players. Turning it on is a non-secret env change.
export function inboxEmailEnabled(
  env: Record<string, string | undefined> = process.env,
  transactionalConfigured: boolean = transactionalEmailConfigured,
): boolean {
  const from = env.MISTBOARD_AUTH_EMAIL_FROM ?? env.RESEND_FROM_EMAIL;
  return (
    env.MISTBOARD_DM_EMAIL_ENABLED === '1' &&
    transactionalConfigured &&
    !!from &&
    !!dmEmailUnsubscribeSecret(env)
  );
}

const enabled = inboxEmailEnabled();

export type InboxEmailDeps = {
  enabled: boolean;
  fromAddress: string | undefined;
  listCandidates: typeof persistence.listInboxEmailCandidates;
  unsubscribe: typeof dmEmailUnsubscribe;
  send: typeof sendTransactionalEmail;
  reserve: typeof persistence.reserveInboxEmail;
  release: typeof persistence.releaseInboxEmail;
};

// How long a refused email waits before the next attempt. The message ages out
// of the seven-day window, so a dead address is tried a few dozen times at most.
export const INBOX_EMAIL_RETRY_MS = 6 * 60 * 60 * 1000;

// Only a 4xx says for certain that no email went out. A timeout, a dropped
// connection or a 5xx may follow an accepted email, so those keep the
// reservation: missing one email is better than sending two.
export function providerRefused(statusCode: number | undefined): boolean {
  return statusCode !== undefined && statusCode >= 400 && statusCode < 500 && statusCode !== 408;
}

// A slow provider can outlast the minute tick. One pass in flight is enough; the
// reservation is what stops a second email, across instances too.
let sweeping = false;

export async function sweepInboxEmails(
  now: Date,
  deps: Partial<InboxEmailDeps> = {},
): Promise<void> {
  const from = deps.fromAddress ?? fromAddress;
  if (!(deps.enabled ?? enabled) || !from || sweeping) return;
  const listCandidates = deps.listCandidates ?? persistence.listInboxEmailCandidates;
  const unsubscribe = deps.unsubscribe ?? dmEmailUnsubscribe;
  const send = deps.send ?? sendTransactionalEmail;
  const reserve = deps.reserve ?? persistence.reserveInboxEmail;
  const release = deps.release ?? persistence.releaseInboxEmail;

  sweeping = true;
  try {
    let candidates: persistence.InboxEmailCandidate[];
    try {
      candidates = await listCandidates({ now });
    } catch (err) {
      logger.error(
        { kind: 'inbox_email_list_failure', error: (err as Error).message, at: now.getTime() },
        'inbox email list failure',
      );
      return;
    }
    for (const candidate of candidates) {
      try {
        const optOut = unsubscribe(candidate.userId);
        // Project identity explicitly. The renderer never receives a message
        // body, preview, message identity, or the persistence row itself.
        const email = inboxNoticeEmail(
          {
            senderHandle: candidate.senderHandle,
            senderName: candidate.senderName,
            unsubscribeUrl: optOut.url,
          },
          playerEmailLanguage(candidate),
        );
        const reservation = await reserve(candidate.userId, candidate.messageId, now);
        if (!reservation) continue;
        const result = await send({
          from,
          to: [candidate.email],
          subject: email.subject,
          text: email.text,
          html: email.html,
          headers: optOut.headers,
        });
        if (result.ok) continue;
        const refused = providerRefused(result.statusCode);
        logger.error(
          {
            kind: 'inbox_email_send_failure',
            user_id: candidate.userId,
            status_code: result.statusCode,
            will_retry: refused,
          },
          'inbox email not accepted by provider',
        );
        if (refused) await release(reservation, new Date(now.getTime() + INBOX_EMAIL_RETRY_MS));
      } catch (err) {
        logger.error(
          {
            kind: 'inbox_email_user_failure',
            user_id: candidate.userId,
            error: (err as Error).message,
            at: now.getTime(),
          },
          'inbox email user failure',
        );
      }
    }
  } finally {
    sweeping = false;
  }
}
