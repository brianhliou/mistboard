/**
 * Title verification emails (routes/titles.ts).
 *
 * - A new request mails the owner's feedback inbox (the same inbox and From
 *   the /contact form uses, feedback-notify.ts), so a request is seen the day
 *   it arrives instead of waiting for someone to open /titles.
 * - An approve or reject mails the player at their account email, from the
 *   sign-in sender, with replies going to the site's contact address.
 *
 * Both are fire-and-forget for the route: they never reject, never fail the
 * API call, and do nothing where mail is not configured (local dev, tests).
 * A player whose account email was never verified gets no mail.
 *
 * Player copy is English only for now; users.locale is not read. No em dashes
 * (site copy rule).
 */

import { emailPublicHost, renderEmail } from './email-layout.js';
import { feedbackInbox } from './feedback-notify.js';
import { logger } from './obs.js';
import {
  type PlayerTitle,
  type TitleRequestRecipient,
  titleRequestRecipient,
} from './persistence-titles.js';
import {
  type SendTransactionalEmailResult,
  sendTransactionalEmail,
  type TransactionalEmail,
  transactionalEmailConfigured,
} from './send-email.js';

// The address the site publishes for questions (apps/web/src/contribute-page.ts,
// docs/broadcast-push-api.md). Replies to a decision email go here.
export const TITLE_EMAIL_REPLY_TO = 'contact@mistboard.com';

// English full names, matching the web catalog's title.* strings.
const TITLE_FULL_NAMES: Record<PlayerTitle, string> = {
  xgm: 'Xiangqi Grandmaster',
  xim: 'Xiangqi International Master',
  xfm: 'Xiangqi Federation Master',
  xwgm: 'Xiangqi Woman Grandmaster',
  xwim: 'Xiangqi Woman International Master',
  gm: 'Grandmaster',
  im: 'International Master',
  fm: 'FIDE Master',
  cm: 'Candidate Master',
  wgm: 'Woman Grandmaster',
  wim: 'Woman International Master',
  wfm: 'Woman FIDE Master',
  wcm: 'Woman Candidate Master',
};

export function titleFullNameEn(title: PlayerTitle): string {
  return TITLE_FULL_NAMES[title];
}

type Send = (message: TransactionalEmail) => Promise<SendTransactionalEmailResult>;

function hostOf(host: string | undefined): string {
  return (host ?? emailPublicHost).replace(/\/+$/, '');
}

// ── admin: a new request ─────────────────────────────────────────────────────

export type TitleRequestCreatedNotice = {
  requestId: string;
  userId: string;
  handle: string;
  // The player's account email when verified, used as reply-to so the
  // reviewer can write back to confirm the account.
  replyTo: string | null;
  title: PlayerTitle;
  evidence: string;
};

export type TitleAdminEmailDeps = {
  // The owner's inbox and its From, or null when feedback mail is off.
  inbox: { from: string; to: string } | null;
  host?: string;
  send: Send;
};

export function titleRequestAdminMessage(
  notice: TitleRequestCreatedNotice,
  options: { from: string; to: string; host?: string },
): TransactionalEmail {
  const abbr = notice.title.toUpperCase();
  const lines = [
    `@${notice.handle} requests the ${abbr} title (${titleFullNameEn(notice.title)}).`,
    '',
    'Evidence:',
    notice.evidence,
    '',
    `Review it: ${hostOf(options.host)}/titles`,
    '',
    '---',
    `User:    ${notice.userId}`,
    `Request: ${notice.requestId}`,
  ];
  return {
    from: options.from,
    to: [options.to],
    subject: `[TITLE] @${notice.handle} requests ${abbr}`,
    text: lines.join('\n'),
    ...(notice.replyTo ? { replyTo: notice.replyTo } : {}),
  };
}

/** Mail the owner about a new request. Resolves true when the provider took it. */
export async function sendTitleRequestAdminEmail(
  notice: TitleRequestCreatedNotice,
  deps: Partial<TitleAdminEmailDeps> = {},
): Promise<boolean> {
  try {
    const inbox = deps.inbox !== undefined ? deps.inbox : feedbackInbox;
    if (!inbox) return false;
    const send = deps.send ?? ((message: TransactionalEmail) => sendTransactionalEmail(message));
    const result = await send(
      titleRequestAdminMessage(notice, { from: inbox.from, to: inbox.to, host: deps.host }),
    );
    if (!result.ok) {
      logger.error(
        {
          kind: 'title_request_email_rejected',
          request_id: notice.requestId,
          status_code: result.statusCode,
          error: result.error,
        },
        'title request email rejected',
      );
      return false;
    }
    return true;
  } catch (err) {
    logger.error(
      {
        kind: 'title_request_email_failure',
        request_id: notice.requestId,
        error: (err as Error).message,
      },
      'title request email failure',
    );
    return false;
  }
}

// ── player: the decision ─────────────────────────────────────────────────────

export type TitleDecisionNotice = {
  requestId: string;
  userId: string;
  title: PlayerTitle;
  decision: 'approved' | 'rejected';
};

export type TitleDecisionEmailDeps = {
  // The sign-in sender, or null when player mail is off.
  fromAddress: string | null;
  lookupRecipient: (userId: string) => Promise<TitleRequestRecipient | null>;
  host?: string;
  send: Send;
};

export function titleDecisionMessage(
  notice: TitleDecisionNotice,
  recipient: { email: string; handle: string },
  options: { from: string; host?: string },
): TransactionalEmail {
  const host = hostOf(options.host);
  const name = titleFullNameEn(notice.title);
  const abbr = notice.title.toUpperCase();
  const footer = {
    reason: 'You got this email because you asked Mistboard to verify a title.',
    manage: null,
  };
  const approved = notice.decision === 'approved';
  const subject = approved ? `Your ${name} title is verified` : `Your ${name} title request`;
  const rendered = approved
    ? renderEmail({
        headline: `Your ${name} title is verified`,
        paragraphs: [
          `We checked your request and your ${name} (${abbr}) title is now verified. The badge now shows next to your name.`,
        ],
        button: {
          label: 'See your profile',
          url: `${host}/@/${encodeURIComponent(recipient.handle)}`,
        },
        footer,
      })
    : renderEmail({
        headline: `We could not verify your ${name} title`,
        paragraphs: [
          `We could not verify your ${name} (${abbr}) title from what was sent.`,
          'If you have more to show, reply to this email or submit a new request.',
        ],
        button: { label: 'Submit again', url: `${host}/verify-title` },
        footer,
      });
  return {
    from: options.from,
    to: [recipient.email],
    subject,
    text: rendered.text,
    html: rendered.html,
    replyTo: TITLE_EMAIL_REPLY_TO,
  };
}

/** Mail the player the decision. Resolves true when the provider took it. */
export async function sendTitleDecisionEmail(
  notice: TitleDecisionNotice,
  deps: Partial<TitleDecisionEmailDeps> = {},
): Promise<boolean> {
  try {
    const fromAddress =
      deps.fromAddress !== undefined
        ? deps.fromAddress
        : transactionalEmailConfigured
          ? (process.env.MISTBOARD_AUTH_EMAIL_FROM ?? process.env.RESEND_FROM_EMAIL ?? null)
          : null;
    if (!fromAddress) return false;
    const lookup = deps.lookupRecipient ?? titleRequestRecipient;
    const recipient = await lookup(notice.userId);
    if (!recipient?.email || !recipient.emailVerifiedAt) {
      logger.info(
        {
          kind: 'title_decision_email_skipped',
          request_id: notice.requestId,
          reason: recipient ? 'email_unverified' : 'no_account',
        },
        'title decision email skipped',
      );
      return false;
    }
    const send = deps.send ?? ((message: TransactionalEmail) => sendTransactionalEmail(message));
    const result = await send(
      titleDecisionMessage(notice, recipient, { from: fromAddress, host: deps.host }),
    );
    if (!result.ok) {
      logger.error(
        {
          kind: 'title_decision_email_rejected',
          request_id: notice.requestId,
          status_code: result.statusCode,
          error: result.error,
        },
        'title decision email rejected',
      );
      return false;
    }
    return true;
  } catch (err) {
    logger.error(
      {
        kind: 'title_decision_email_failure',
        request_id: notice.requestId,
        error: (err as Error).message,
      },
      'title decision email failure',
    );
    return false;
  }
}
