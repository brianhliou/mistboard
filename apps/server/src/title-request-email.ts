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
 * Player copy is in the player's language (playerEmailLanguage); the zh copy
 * reuses the /verify-title page's own strings. No em dashes (site copy rule).
 */

import { emailPublicHost } from './email-layout.js';
import { feedbackInbox } from './feedback-notify.js';
import { logger } from './obs.js';
import {
  type PlayerTitle,
  type TitleRequestRecipient,
  titleRequestRecipient,
} from './persistence-titles.js';
import {
  composePlayerEmail,
  type EmailLocale,
  type PlayerLanguageHints,
  playerEmailLanguage,
} from './player-email.js';
import {
  type SendTransactionalEmailResult,
  sendTransactionalEmail,
  type TransactionalEmail,
  transactionalEmailConfigured,
} from './send-email.js';

// The address the site publishes for questions (apps/web/src/contribute-page.ts,
// docs/broadcast-push-api.md). Replies to a decision email go here.
export const TITLE_EMAIL_REPLY_TO = 'contact@mistboard.com';

// Full names, matching the web catalogs' title.* strings (a test compares them).
export const TITLE_FULL_NAMES: Record<PlayerTitle, Record<EmailLocale, string>> = {
  xgm: { en: 'Xiangqi Grandmaster', 'zh-Hans': '象棋特级大师', 'zh-Hant': '象棋特級大師' },
  xim: { en: 'Xiangqi International Master', 'zh-Hans': '象棋国际大师', 'zh-Hant': '象棋國際大師' },
  xfm: { en: 'Xiangqi Federation Master', 'zh-Hans': '象棋棋联大师', 'zh-Hant': '象棋棋聯大師' },
  xwgm: {
    en: 'Xiangqi Woman Grandmaster',
    'zh-Hans': '象棋女子特级大师',
    'zh-Hant': '象棋女子特級大師',
  },
  xwim: {
    en: 'Xiangqi Woman International Master',
    'zh-Hans': '象棋女子国际大师',
    'zh-Hant': '象棋女子國際大師',
  },
  gm: { en: 'Grandmaster', 'zh-Hans': '国际象棋特级大师', 'zh-Hant': '西洋棋特級大師' },
  im: { en: 'International Master', 'zh-Hans': '国际象棋国际大师', 'zh-Hant': '西洋棋國際大師' },
  fm: { en: 'FIDE Master', 'zh-Hans': '国际象棋棋联大师', 'zh-Hant': '西洋棋棋聯大師' },
  cm: { en: 'Candidate Master', 'zh-Hans': '国际象棋候补大师', 'zh-Hant': '西洋棋候補大師' },
  wgm: {
    en: 'Woman Grandmaster',
    'zh-Hans': '国际象棋女子特级大师',
    'zh-Hant': '西洋棋女子特級大師',
  },
  wim: {
    en: 'Woman International Master',
    'zh-Hans': '国际象棋女子国际大师',
    'zh-Hant': '西洋棋女子國際大師',
  },
  wfm: {
    en: 'Woman FIDE Master',
    'zh-Hans': '国际象棋女子棋联大师',
    'zh-Hant': '西洋棋女子棋聯大師',
  },
  wcm: {
    en: 'Woman Candidate Master',
    'zh-Hans': '国际象棋女子候补大师',
    'zh-Hant': '西洋棋女子候補大師',
  },
};

export function titleFullNameEn(title: PlayerTitle): string {
  return TITLE_FULL_NAMES[title].en;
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

type DecisionCopy = {
  approvedSubject: (name: string) => string;
  approvedBody: (name: string, abbr: string) => string;
  viewProfile: string;
  rejectedSubject: (name: string) => string;
  rejectedHeadline: (name: string) => string;
  rejectedBody: (name: string, abbr: string) => string[];
  resubmit: string;
  reason: string;
};

const DECISION_COPY: Record<EmailLocale, DecisionCopy> = {
  en: {
    approvedSubject: (name) => `Your ${name} title is verified`,
    approvedBody: (name, abbr) =>
      `We checked your request and your ${name} (${abbr}) title is now verified. The badge now shows next to your name.`,
    viewProfile: 'See your profile',
    rejectedSubject: (name) => `Your ${name} title request`,
    rejectedHeadline: (name) => `We could not verify your ${name} title`,
    rejectedBody: (name, abbr) => [
      `We could not verify your ${name} (${abbr}) title from what was sent.`,
      'If you have more to show, reply to this email or submit a new request.',
    ],
    resubmit: 'Submit again',
    reason: 'You got this email because you asked Mistboard to verify a title.',
  },
  'zh-Hans': {
    approvedSubject: (name) => `你的${name}头衔已通过认证`,
    approvedBody: (name, abbr) => `你的${name}（${abbr}）头衔已通过认证。徽章已显示在你的名字旁。`,
    viewProfile: '查看资料',
    rejectedSubject: (name) => `你的${name}头衔申请`,
    rejectedHeadline: (name) => `你的${name}头衔申请未通过`,
    rejectedBody: (name, abbr) => [
      `根据你提交的材料，我们无法认证你的${name}（${abbr}）头衔。`,
      '你可以补充更充分的材料后重新提交，也可以直接回复这封邮件。',
    ],
    resubmit: '重新提交申请',
    reason: '你收到这封邮件，是因为你在 Mistboard 申请了头衔认证。',
  },
  'zh-Hant': {
    approvedSubject: (name) => `你的${name}頭銜已通過認證`,
    approvedBody: (name, abbr) => `你的${name}（${abbr}）頭銜已通過認證。徽章已顯示在你的名字旁。`,
    viewProfile: '查看個人資料',
    rejectedSubject: (name) => `你的${name}頭銜申請`,
    rejectedHeadline: (name) => `你的${name}頭銜申請未通過`,
    rejectedBody: (name, abbr) => [
      `根據你提交的資料，我們無法認證你的${name}（${abbr}）頭銜。`,
      '你可以補充更充分的資料後重新提交，也可以直接回覆這封電子郵件。',
    ],
    resubmit: '重新提交申請',
    reason: '你收到這封電子郵件，是因為你在 Mistboard 申請了頭銜認證。',
  },
};

export function titleDecisionMessage(
  notice: TitleDecisionNotice,
  recipient: { email: string; handle: string } & PlayerLanguageHints,
  options: { from: string; host?: string },
): TransactionalEmail {
  const host = hostOf(options.host);
  const abbr = notice.title.toUpperCase();
  const email = composePlayerEmail(playerEmailLanguage(recipient), (locale) => {
    const copy = DECISION_COPY[locale];
    const name = TITLE_FULL_NAMES[notice.title][locale];
    const footer = { reason: copy.reason, manage: null };
    return notice.decision === 'approved'
      ? {
          subject: copy.approvedSubject(name),
          layout: {
            lang: locale,
            headline: copy.approvedSubject(name),
            paragraphs: [copy.approvedBody(name, abbr)],
            button: {
              label: copy.viewProfile,
              url: `${host}/@/${encodeURIComponent(recipient.handle)}`,
            },
            footer,
          },
        }
      : {
          subject: copy.rejectedSubject(name),
          layout: {
            lang: locale,
            headline: copy.rejectedHeadline(name),
            paragraphs: copy.rejectedBody(name, abbr),
            button: { label: copy.resubmit, url: `${host}/verify-title` },
            footer,
          },
        };
  });
  return {
    from: options.from,
    to: [recipient.email],
    subject: email.subject,
    text: email.text,
    html: email.html,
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
