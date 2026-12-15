/**
 * Player report mail (routes/player-reports.ts): each new report mails the
 * owner's feedback inbox (feedback-notify.ts), like a title request does, with
 * a link to the /reports review page.
 *
 * Fire-and-forget for the route: it never rejects, never changes what the
 * reporter sees, and does nothing where mail is not configured.
 */

import { emailPublicHost } from './email-layout.js';
import { feedbackInbox } from './feedback-notify.js';
import { logger } from './obs.js';
import type { ReportReason } from './persistence-player-reports.js';
import {
  type SendTransactionalEmailResult,
  sendTransactionalEmail,
  type TransactionalEmail,
} from './send-email.js';

const REASON_NAMES: Record<ReportReason, string> = {
  cheat: 'cheating',
  stall: 'leaving or stalling games',
  boost: 'rating manipulation',
  abuse: 'insults or harassment',
  username: 'offensive name or profile',
  other: 'something else',
};

export type PlayerReportNotice = {
  reportId: string;
  reporterHandle: string;
  reportedHandle: string;
  reason: ReportReason;
  details: string;
  // The reporter's account email when verified, so a reply reaches them.
  replyTo: string | null;
};

export type PlayerReportEmailDeps = {
  // The owner's inbox and its From, or null when feedback mail is off.
  inbox: { from: string; to: string } | null;
  host?: string;
  send: (message: TransactionalEmail) => Promise<SendTransactionalEmailResult>;
};

export function playerReportMessage(
  notice: PlayerReportNotice,
  options: { from: string; to: string; host?: string },
): TransactionalEmail {
  const host = (options.host ?? emailPublicHost).replace(/\/+$/, '');
  const reason = REASON_NAMES[notice.reason];
  return {
    from: options.from,
    to: [options.to],
    subject: `[REPORT] @${notice.reporterHandle} reports @${notice.reportedHandle}: ${reason}`,
    text: [
      `@${notice.reporterHandle} reports @${notice.reportedHandle} for ${reason}.`,
      '',
      'Description:',
      notice.details,
      '',
      `Review it: ${host}/reports`,
      '',
      '---',
      `Report: ${notice.reportId}`,
    ].join('\n'),
    ...(notice.replyTo ? { replyTo: notice.replyTo } : {}),
  };
}

/** Mail the owner about a new report. Resolves true when the provider took it. */
export async function sendPlayerReportEmail(
  notice: PlayerReportNotice,
  deps: Partial<PlayerReportEmailDeps> = {},
): Promise<boolean> {
  try {
    const inbox = deps.inbox !== undefined ? deps.inbox : feedbackInbox;
    if (!inbox) return false;
    const send = deps.send ?? ((message: TransactionalEmail) => sendTransactionalEmail(message));
    const result = await send(
      playerReportMessage(notice, { from: inbox.from, to: inbox.to, host: deps.host }),
    );
    if (result.ok) return true;
    logger.error(
      {
        kind: 'player_report_email_rejected',
        report_id: notice.reportId,
        status_code: result.statusCode,
        error: result.error,
      },
      'player report email rejected',
    );
    return false;
  } catch (err) {
    logger.error(
      {
        kind: 'player_report_email_failure',
        report_id: notice.reportId,
        error: (err as Error).message,
      },
      'player report email failure',
    );
    return false;
  }
}
