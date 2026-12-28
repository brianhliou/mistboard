/**
 * The opt-in weekly email. Content is weekly-email-issues.ts, who gets it is
 * persistence-weekly-email.ts, and this module owns when it goes out and how it
 * reads.
 *
 * Every send is reserved in the database before the provider is called, so a
 * failure after that costs at most the one email and can never repeat it.
 *
 * Called last by the correspondence deadline tick, with no separate timer.
 */
import { articleForEmail } from './article-meta.js';
import { emailActionSecret } from './email-action-token.js';
import { type EmailLang, emailPublicHost } from './email-layout.js';
import { providerRefused } from './inbox-email.js';
import { logger } from './obs.js';
import { getStudyBySlug } from './persistence-studies.js';
import * as persistence from './persistence-weekly-email.js';
import {
  composePlayerEmail,
  type PlayerEmail,
  type PlayerEmailLanguage,
  type PlayerEmailParts,
  playerEmailLanguage,
} from './player-email.js';
import { sendTransactionalEmail, transactionalEmailConfigured } from './send-email.js';
import {
  WEEKLY_EMAIL_ISSUES,
  type WeeklyEmailIssue,
  type WeeklyEmailItemText,
} from './weekly-email-issues.js';
import { weeklyEmailUnsubscribe } from './weekly-email-links.js';

/** An issue nobody sent within this long of its time is skipped for good. */
export const WEEKLY_EMAIL_WINDOW_MS = 48 * 60 * 60 * 1000;
// The provider allows two requests a second for the whole account. One a second
// leaves the other for sign-in codes and game emails sent meanwhile, and a pass
// stays under the minute between ticks.
export const WEEKLY_EMAIL_GAP_MS = 1000;
export const WEEKLY_EMAIL_BATCH = 40;
// A refused address waits this long; the window allows a handful of tries.
export const WEEKLY_EMAIL_RETRY_MS = 6 * 60 * 60 * 1000;
// Too many requests, or a key or sender the provider will not take: nothing is
// wrong with the address, so stop the pass and come back soon.
export const WEEKLY_EMAIL_BACKOFF_MS = 5 * 60 * 1000;
/** The one account a trial goes to, and only while it has the box ticked. */
export const WEEKLY_EMAIL_TRIAL_HANDLE = 'brianhliou';
const PROVIDER_CLOSED = new Set([401, 403, 429]);

type Env = Record<string, string | undefined>;

function configuredFrom(env: Env): string | undefined {
  return env.MISTBOARD_AUTH_EMAIL_FROM ?? env.RESEND_FROM_EMAIL;
}

/** Bulk mail must name a postal address, so there is no weekly email without one. */
export function weeklyEmailPostalAddress(env: Env = process.env): string | undefined {
  return env.MISTBOARD_POSTAL_ADDRESS?.replace(/\s+/g, ' ').trim() || undefined;
}

// Off unless every part is there. MISTBOARD_WEEKLY_EMAIL_ENABLED=1 is the
// switch; the rest are things the email cannot lawfully or usefully go without.
export function weeklyEmailEnabled(
  env: Env = process.env,
  transactionalConfigured: boolean = transactionalEmailConfigured,
): boolean {
  return (
    env.MISTBOARD_WEEKLY_EMAIL_ENABLED === '1' &&
    transactionalConfigured &&
    !!configuredFrom(env)?.trim() &&
    !!emailActionSecret(env) &&
    !!weeklyEmailPostalAddress(env)
  );
}

const inWindow = (now: Date, time: string): boolean => {
  const late = now.getTime() - Date.parse(time);
  return late >= 0 && late < WEEKLY_EMAIL_WINDOW_MS;
};

/** The issue to send now: approved, due, and no more than 48 hours past due. */
export function dueWeeklyIssue(
  now: Date,
  issues: readonly WeeklyEmailIssue[] = WEEKLY_EMAIL_ISSUES,
): WeeklyEmailIssue | null {
  let due: WeeklyEmailIssue | null = null;
  for (const issue of issues) {
    if (issue.approved !== true || !inWindow(now, issue.sendAt)) continue;
    // One email a week: if two are somehow due, only the newer one goes.
    if (!due || Date.parse(issue.sendAt) > Date.parse(due.sendAt)) due = issue;
  }
  return due;
}

/** One pass's work. `onlyHandle` null is everyone who asked for the email. */
export type WeeklyEmailRun = {
  issue: WeeklyEmailIssue;
  /** What the delivery is recorded under. A trial has its own, so it never
   *  uses up the real send to the same account. */
  deliveryId: string;
  onlyHandle: string | null;
  subjectPrefix: string;
};

/** The real send that is due, then any trial that is. */
export function dueWeeklyRuns(
  now: Date,
  issues: readonly WeeklyEmailIssue[] = WEEKLY_EMAIL_ISSUES,
): WeeklyEmailRun[] {
  const runs: WeeklyEmailRun[] = [];
  const issue = dueWeeklyIssue(now, issues);
  if (issue) runs.push({ issue, deliveryId: issue.id, onlyHandle: null, subjectPrefix: '' });
  for (const trialled of issues) {
    trialled.trials.forEach((time, index) => {
      if (!inWindow(now, time)) return;
      runs.push({
        issue: trialled,
        deliveryId: `${trialled.id}-trial-${index + 1}`,
        onlyHandle: WEEKLY_EMAIL_TRIAL_HANDLE,
        subjectPrefix: `[Test ${index + 1}] `,
      });
    });
  }
  return runs;
}

const ARTICLE_LANG = { en: 'en', 'zh-Hans': 'zh-hans', 'zh-Hant': 'zh-hant' } as const;
const READ_BUTTON: Record<EmailLang, string> = {
  en: 'Read the article',
  'zh-Hans': '阅读文章',
  'zh-Hant': '閱讀文章',
};

const FOOTER: Record<EmailLang, { reason: string; stop: string; note: string }> = {
  en: {
    reason: 'You get this because you asked for the weekly email on Mistboard.',
    stop: 'Stop the weekly email',
    note: 'Sign-in codes and emails about your own games still come.',
  },
  'zh-Hans': {
    reason: '你收到这封邮件，是因为你在 Mistboard 订阅了每周邮件。',
    stop: '停止每周邮件',
    note: '登录验证码和有关你自己对局的邮件仍会照常发送。',
  },
  'zh-Hant': {
    reason: '你收到這封電子郵件，是因為你在 Mistboard 訂閱了每週郵件。',
    stop: '停止每週郵件',
    note: '登入驗證碼和有關你自己對局的郵件仍會照常寄送。',
  },
};

const SIGNOFF = 'Brian';

export function weeklyIssueLink(issueId: string, path: string, lang: EmailLang): string {
  const prefix = lang === 'en' ? '' : `/${lang.toLowerCase()}`;
  const url = new URL(`${prefix}${path}`, emailPublicHost);
  url.searchParams.set('utm_source', 'mistboard');
  url.searchParams.set('utm_medium', 'email');
  url.searchParams.set('utm_campaign', `weekly-${issueId}`);
  return url.href;
}

export type WeeklyEmailInput = {
  unsubscribeUrl: string;
  postalAddress: string;
  /** Site path of the issue's problem. */
  problemPath: string;
};

/** The study the problems are played in (scripts/weekly-problems/seed.mjs). */
const PROBLEM_STUDY_SLUG = 'weekly-problems';

/** Where an issue's problem is played. Null while a reader could not open it, or
 *  would be shown the solution. */
export async function weeklyProblemPath(name: string): Promise<string | null> {
  const study = await getStudyBySlug(PROBLEM_STUDY_SLUG);
  if (!study || study.visibility === 'private') return null;
  const chapter = study.chapters.find((entry) => entry.name === name);
  return chapter?.gamebook ? `/study/${study.id}/${chapter.id}` : null;
}

export function weeklyEmail(
  issue: WeeklyEmailIssue,
  input: WeeklyEmailInput,
  language: PlayerEmailLanguage,
): PlayerEmail {
  return composePlayerEmail(language, (lang) => weeklyEmailParts(issue, input, lang));
}

function weeklyEmailParts(
  issue: WeeklyEmailIssue,
  input: WeeklyEmailInput,
  lang: EmailLang,
): PlayerEmailParts {
  const text = issue.text[lang];
  const footer = FOOTER[lang];
  const article = articleForEmail(issue.article, ARTICLE_LANG[lang]);
  if (!article) throw new Error(`weekly email ${issue.id}: no ${lang} article ${issue.article}`);
  const articleUrl = weeklyIssueLink(issue.id, article.path, lang);
  const item = (copy: WeeklyEmailItemText, path: string) => ({
    headline: copy.headline,
    paragraphs: copy.paragraphs,
    button: { label: copy.button, url: weeklyIssueLink(issue.id, path, lang) },
  });
  return {
    subject: text.subject,
    layout: {
      lang,
      ...item(text.problem, input.problemPath),
      image: {
        url: new URL(text.problem.board.path, emailPublicHost).href,
        alt: text.problem.board.alt,
        width: 340,
      },
      sections: [
        {
          hero: {
            url: new URL(`/thumb/article/${issue.article}.png`, emailPublicHost).href,
            alt: article.title,
            width: 480,
            link: articleUrl,
          },
          headline: article.title,
          paragraphs: [article.summary],
          button: { label: READ_BUTTON[lang], url: articleUrl },
        },
        item(text.play, issue.links.play),
      ],
      signoff: SIGNOFF,
      footer: {
        reason: footer.reason,
        manage: { label: footer.stop, url: input.unsubscribeUrl },
        note: footer.note,
        address: `Mistboard, ${input.postalAddress}`,
      },
    },
  };
}

export type WeeklyEmailDeps = {
  enabled: boolean;
  fromAddress: string | undefined;
  postalAddress: string | undefined;
  issues: readonly WeeklyEmailIssue[];
  problemPath: typeof weeklyProblemPath;
  listRecipients: typeof persistence.listWeeklyEmailRecipients;
  unsubscribe: typeof weeklyEmailUnsubscribe;
  send: typeof sendTransactionalEmail;
  reserve: typeof persistence.reserveWeeklyEmail;
  release: typeof persistence.releaseWeeklyEmail;
  wait: (ms: number) => Promise<void>;
};

const enabled = weeklyEmailEnabled();
const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms).unref();
  });

// A slow provider can outlast the minute tick. One pass in flight is enough; the
// reservation is what stops a second email, across instances too.
let sweeping = false;

export async function sweepWeeklyEmail(
  now: Date,
  deps: Partial<WeeklyEmailDeps> = {},
): Promise<void> {
  const from = deps.fromAddress ?? configuredFrom(process.env);
  const postalAddress = deps.postalAddress ?? weeklyEmailPostalAddress();
  if (!(deps.enabled ?? enabled) || !from || !postalAddress || sweeping) return;
  const runs = dueWeeklyRuns(now, deps.issues);
  if (runs.length === 0) return;
  const findProblem = deps.problemPath ?? weeklyProblemPath;
  const listRecipients = deps.listRecipients ?? persistence.listWeeklyEmailRecipients;
  const unsubscribe = deps.unsubscribe ?? weeklyEmailUnsubscribe;
  const send = deps.send ?? sendTransactionalEmail;
  const reserve = deps.reserve ?? persistence.reserveWeeklyEmail;
  const release = deps.release ?? persistence.releaseWeeklyEmail;
  const pause = deps.wait ?? wait;

  sweeping = true;
  try {
    for (const { issue, deliveryId, onlyHandle, subjectPrefix } of runs) {
      const problemPath = await findProblem(issue.problem);
      if (!problemPath) {
        logger.error(
          { kind: 'weekly_email_problem_missing', issue_id: deliveryId, problem: issue.problem },
          'weekly email held: its problem cannot be opened',
        );
        continue;
      }
      const recipients = await listRecipients({
        issueId: deliveryId,
        now,
        limit: WEEKLY_EMAIL_BATCH,
        onlyHandle,
      });
      for (const recipient of recipients) {
        try {
          const optOut = unsubscribe(recipient.userId);
          const email = weeklyEmail(
            issue,
            { unsubscribeUrl: optOut.url, postalAddress, problemPath },
            playerEmailLanguage(recipient),
          );
          // Wait first, so the reservation's check of the preference is the last
          // thing before the send.
          await pause(WEEKLY_EMAIL_GAP_MS);
          if (!(await reserve(deliveryId, recipient.userId, now, onlyHandle))) continue;
          const result = await send({
            from,
            to: [recipient.email],
            subject: `${subjectPrefix}${email.subject}`,
            text: email.text,
            html: email.html,
            headers: optOut.headers,
          });
          if (result.ok) continue;
          const refused = providerRefused(result.statusCode);
          const closed = PROVIDER_CLOSED.has(result.statusCode ?? 0);
          logger.error(
            {
              kind: 'weekly_email_send_failure',
              issue_id: deliveryId,
              user_id: recipient.userId,
              status_code: result.statusCode,
              will_retry: refused,
            },
            'weekly email not accepted by provider',
          );
          if (refused) {
            const delay = closed ? WEEKLY_EMAIL_BACKOFF_MS : WEEKLY_EMAIL_RETRY_MS;
            await release(deliveryId, recipient.userId, new Date(now.getTime() + delay));
          }
          if (closed) return;
        } catch (err) {
          logger.error(
            {
              kind: 'weekly_email_user_failure',
              issue_id: deliveryId,
              user_id: recipient.userId,
              error: (err as Error).message,
            },
            'weekly email user failure',
          );
        }
      }
    }
  } finally {
    sweeping = false;
  }
}
