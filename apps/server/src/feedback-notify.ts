import {
  sendTransactionalEmail,
  type TransactionalEmail,
  transactionalEmailConfigured,
} from './send-email.js';

// MISTBOARD_FEEDBACK_FROM lets feedback use a dedicated sender (e.g.
// feedback@mistboard.com) without disturbing the auth-email From. Falls back
// to the auth From so existing deploys keep working with no env change.
const fromAddress =
  process.env.MISTBOARD_FEEDBACK_FROM ??
  process.env.MISTBOARD_AUTH_EMAIL_FROM ??
  process.env.RESEND_FROM_EMAIL;
const feedbackTo = process.env.MISTBOARD_FEEDBACK_TO;

export const feedbackEmailEnabled = transactionalEmailConfigured && !!fromAddress && !!feedbackTo;

// The owner's feedback inbox and the From it is mailed from, for other operator
// alerts that land in the same inbox (title-request-email.ts). Null when unset.
export const feedbackInbox: { from: string; to: string } | null = feedbackEmailEnabled
  ? { from: fromAddress as string, to: feedbackTo as string }
  : null;

export interface FeedbackEmailPayload {
  id: string;
  message: string;
  email: string | null;
  path: string | null;
  userId: string | null;
  userAgent: string | null;
  accountHandle: string | null;
  accountEmail: string | null;
}

const SUBJECT_MESSAGE_CHARS = 60;

// The first line of the message, so the inbox list says what it is about and a
// reply ("Re: ...") reads well to the person who wrote it.
function subjectFor(message: string): string {
  const line = [...(message.trim().split(/[\r\n]/)[0] ?? '').replace(/\s+/g, ' ')];
  const shown =
    line.length > SUBJECT_MESSAGE_CHARS
      ? `${line.slice(0, SUBJECT_MESSAGE_CHARS).join('').trimEnd()}…`
      : line.join('');
  return `Mistboard feedback: ${shown}`;
}

/**
 * The email is answered by pressing Reply, so everything in it may be quoted
 * back to its writer: their message comes first, the facts we need to look into
 * it go under the signature mark, and nothing in it is internal.
 */
export function buildFeedbackEmail(
  payload: FeedbackEmailPayload,
  inbox: { from: string; to: string },
): TransactionalEmail {
  const isUserLane = payload.userId !== null;
  // Logged-in lane: trust the verified account email for reply_to.
  // Anonymous lane: trust the optional user-supplied email (already
  // shape-validated upstream); skip reply_to if none was provided.
  const replyTo = isUserLane ? payload.accountEmail : payload.email;
  const writer = isUserLane && payload.accountHandle ? `@${payload.accountHandle}` : 'Guest';
  const address = /<([^<>]+)>\s*$/.exec(inbox.from)?.[1] ?? inbox.from.trim();

  const lines = [
    payload.message,
    '',
    // The signature delimiter: mail apps fold what follows it.
    '-- ',
    `${writer} wrote this on ${payload.path ? `mistboard.com${payload.path}` : 'Mistboard'}`,
    ...(replyTo ? [] : ['No email address was given, so a reply to this email reaches nobody.']),
    ...(isUserLane && payload.accountHandle
      ? [`Chat: https://mistboard.com/inbox/${encodeURIComponent(payload.accountHandle)}`]
      : []),
    `Browser: ${payload.userAgent ?? 'unknown'}`,
    `Ref: ${payload.id}`,
  ];

  return {
    from: `"${writer} (Mistboard)" <${address}>`,
    to: [inbox.to],
    subject: subjectFor(payload.message),
    text: lines.join('\n'),
    ...(replyTo ? { replyTo } : {}),
  };
}

export async function sendFeedbackNotification(payload: FeedbackEmailPayload): Promise<void> {
  if (!feedbackInbox) return;

  const result = await sendTransactionalEmail(buildFeedbackEmail(payload, feedbackInbox));
  if (!result.ok) {
    console.error(
      JSON.stringify({
        level: 'error',
        kind: 'feedback_delivery_failure',
        provider: 'resend',
        ...(result.statusCode !== undefined ? { status: result.statusCode } : {}),
        ...(result.error !== undefined ? { error: result.error } : {}),
        at: Date.now(),
      }),
    );
  }
}
