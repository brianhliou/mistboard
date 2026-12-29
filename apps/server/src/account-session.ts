import { createHash, createHmac, randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { isHistoricalEmailHandle, randomFallbackHandle } from './account-identity.js';
import { logger } from './obs.js';
import * as persistence from './persistence.js';
import {
  composePlayerEmail,
  type EmailLocale,
  type PlayerEmail,
  type PlayerEmailLanguage,
} from './player-email.js';
import { touchPresence } from './presence.js';
import {
  type SendTransactionalEmailResult,
  sendTransactionalEmail,
  transactionalEmailConfigured,
} from './send-email.js';
import { isProductionLikeRuntime } from './server-policy.js';

export const accountSessionCookieName = 'mistboard_session';
// Sessions slide (#1317): sign-in and every renewal set the expiry to this
// idle window from now, so only a session unused for the whole window expires.
export const accountSessionIdleWindowMs = 90 * 24 * 60 * 60 * 1000;
// A session renews at most once per interval, so steady use writes no new
// expiry (and re-issues no cookie) on most requests.
export const accountSessionRenewIntervalMs = 24 * 60 * 60 * 1000;
export const emailLoginCodeTtlMs = 10 * 60 * 1000;
export const devAuthCodesEnabled =
  !isProductionLikeRuntime() || process.env.MISTBOARD_DEV_AUTH_CODES === 'true';
const authEmailFrom = process.env.MISTBOARD_AUTH_EMAIL_FROM ?? process.env.RESEND_FROM_EMAIL;
export const authEmailDeliveryEnabled = transactionalEmailConfigured && !!authEmailFrom;

export async function currentAccountUser(
  request: IncomingMessage,
): Promise<persistence.UserAccount | null> {
  return (await resolveCurrentAccount(request, false))?.user ?? null;
}

// Like currentAccountUser, but also slides the session's expiry when its last
// renewal is more than a day old. Returns the cookie to re-issue with the new
// Max-Age when it renewed, so the browser and the row agree. Only a route that
// sends that cookie on a private, uncached response may call this: a renewed
// row without its cookie would expire in the browser first.
export async function currentAccountUserWithRenewal(
  request: IncomingMessage,
): Promise<{ user: persistence.UserAccount; renewedCookie: string | null } | null> {
  const resolved = await resolveCurrentAccount(request, true);
  if (!resolved) return null;
  return {
    user: resolved.user,
    renewedCookie: resolved.renewed
      ? accountSessionCookie(resolved.sessionId, resolved.token, resolved.expiresAt)
      : null,
  };
}

async function resolveCurrentAccount(
  request: IncomingMessage,
  renew: boolean,
): Promise<{
  user: persistence.UserAccount;
  sessionId: string;
  token: string;
  expiresAt: Date;
  renewed: boolean;
} | null> {
  if (!persistence.isInitialized()) return null;
  const now = new Date();
  const renewal = renew ? accountSessionRenewal(now) : null;
  // A request can carry more than one `mistboard_session` cookie: a legacy
  // host-only cookie (from before MISTBOARD_COOKIE_DOMAIN) coexists with the
  // newer Domain-scoped one, and the browser sends both. First-match parsing
  // could pick the dead one and report the user as signed out. Resolve every
  // candidate and take the first that maps to a live session.
  for (const session of accountSessionsFromRequest(request)) {
    const resolved = await persistence.resolveAccountSession(
      session.sessionId,
      hashSecret(session.token),
      now,
      renewal,
    );
    if (resolved) {
      // Presence feed: every authed HTTP request and both WS upgrade paths
      // resolve through here, so this one touch powers /api/players/online.
      touchPresence(resolved.user, now.getTime());
      return { ...resolved, sessionId: session.sessionId, token: session.token };
    }
  }
  return null;
}

// Sent by the web app with /api/auth/me on a page load, and by nothing else:
// background polls of a forgotten tab must not read as the player being back.
export const pageLocaleHeader = 'x-mistboard-page-locale';

/** Best effort: failing to note a visit never fails the request that carried it. */
export async function notePageVisit(
  user: persistence.UserAccount,
  pageLocale: unknown,
): Promise<void> {
  try {
    await persistence.recordAccountPageVisit(user, pageLocale);
  } catch (err) {
    logger.warn(
      { kind: 'page_visit_write_failed', user_id: user.id, error: (err as Error).message },
      'page visit write failed',
    );
  }
}

// The expiry a session renews to at `now`, and the expiry below which it is
// due: a session renewed within the last interval has an expiry later than
// now + window - interval and is left alone.
export function accountSessionRenewal(now: Date): persistence.AccountSessionRenewal {
  return {
    expiresAt: new Date(now.getTime() + accountSessionIdleWindowMs),
    renewBefore: new Date(
      now.getTime() + accountSessionIdleWindowMs - accountSessionRenewIntervalMs,
    ),
  };
}

export async function ensureUserForEmail(
  email: string,
  now: Date,
): Promise<{ user: persistence.UserAccount; isNew: boolean } | { closed: true }> {
  const existing = await persistence.findUserByEmail(email);
  if (existing)
    return { user: await persistence.markUserEmailVerified(existing.id, now), isNew: false };
  if (await persistence.closedAccountExistsForEmailHash(hashSecret(email))) return { closed: true };

  // Every attempt is independent of the private email address, including
  // collision retries. Public profiles must never disclose an email stem.
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const handle = randomFallbackHandle();
    try {
      const user = await persistence.createUser({
        id: `user_${randomUUID()}`,
        email,
        emailVerifiedAt: now,
        handle,
        // Single-username model: display name always mirrors the handle.
        displayName: handle,
        now,
      });
      return { user, isNew: true };
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const raced = await persistence.findUserByEmail(email);
      if (raced)
        return { user: await persistence.markUserEmailVerified(raced.id, now), isNew: false };
      if (await persistence.closedAccountExistsForEmailHash(hashSecret(email))) {
        return { closed: true };
      }
    }
  }
  throw new Error('failed to allocate user handle');
}

export function shouldSuggestUsername(user: persistence.UserAccount): boolean {
  return !user.usernamePromptDismissedAt && isHistoricalEmailHandle(user.handle, user.email);
}

export function publicUser(user: persistence.UserAccount): Record<string, unknown> {
  return {
    id: user.id,
    email: user.email,
    emailVerified: !!user.emailVerifiedAt,
    handle: user.handle,
    handleChangedAt: user.handleChangedAt?.toISOString() ?? null,
    displayName: user.displayName,
    displayNameChangedAt: user.displayNameChangedAt?.toISOString() ?? null,
    bio: user.bio,
    location: user.location,
    profileLinks: user.profileLinks,
    displayPreferences: user.displayPreferences,
    accountPreferences: user.accountPreferences,
    accountRole: user.accountRole,
    // Play lock (126). Exposed so the client can explain a refusal it would
    // otherwise render as a generic error; the server never trusts it back.
    playDisabled: user.playDisabledAt !== null,
    // Stats exclusion: the owner's and test accounts. The client uses it only
    // to tag its own browser as internal in PostHog, so the owner's visits stay
    // out of the dashboards the way their games stay out of /stats.
    statsExcluded: (user.statsExcludedAt ?? null) !== null,
    flair: user.flair,
    locale: user.locale,
    dmPolicy: user.dmPolicy,
    // Patron program: entitlement is server-derived (patron_since is only set by
    // the Stripe webhook). isPatron drives the cosmetic badge; the client never
    // asserts it. stripe_customer_id is intentionally NOT exposed.
    isPatron: user.patronSince !== null,
    patronSince: user.patronSince?.toISOString() ?? null,
  };
}

export function randomEmailLoginCode(): string {
  return String(randomInt(0, 100_000_000)).padStart(8, '0');
}

export async function sendEmailLoginCode(
  email: string,
  code: string,
  language?: PlayerEmailLanguage,
): Promise<SendTransactionalEmailResult> {
  return sendAccountEmailCode(email, code, 'login', language);
}

export async function sendEmailChangeCode(
  email: string,
  code: string,
  language?: PlayerEmailLanguage,
): Promise<SendTransactionalEmailResult> {
  return sendAccountEmailCode(email, code, 'email-change', language);
}

export async function sendAccountClosureCode(
  email: string,
  code: string,
  language?: PlayerEmailLanguage,
): Promise<SendTransactionalEmailResult> {
  return sendAccountEmailCode(email, code, 'account-closure', language);
}

type AccountCodePurpose = 'account-closure' | 'email-change' | 'login';

const ACCOUNT_CODE_COPY: Record<
  EmailLocale,
  {
    purposes: Record<AccountCodePurpose, { subject: string; headline: string; intro: string }>;
    instructions: string;
    footer: string;
  }
> = {
  en: {
    purposes: {
      login: {
        subject: 'Your Mistboard login code',
        headline: 'Your login code',
        intro: 'Your Mistboard login code is',
      },
      'email-change': {
        subject: 'Confirm your new Mistboard email',
        headline: 'Your email-change code',
        intro: 'Your Mistboard email-change code is',
      },
      'account-closure': {
        subject: 'Confirm closing your Mistboard account',
        headline: 'Your account-closure code',
        intro: 'Your Mistboard account-closure code is',
      },
    },
    instructions: 'Enter it on Mistboard to continue. The code expires in 10 minutes.',
    footer: 'If you did not request this code, you can ignore this email.',
  },
  'zh-Hans': {
    purposes: {
      login: {
        subject: '你的 Mistboard 登录验证码',
        headline: '你的登录验证码',
        intro: '你的 Mistboard 登录验证码是',
      },
      'email-change': {
        subject: '确认你的 Mistboard 新邮箱',
        headline: '你的邮箱变更验证码',
        intro: '你的 Mistboard 邮箱变更验证码是',
      },
      'account-closure': {
        subject: '确认关闭你的 Mistboard 账号',
        headline: '你的账号关闭验证码',
        intro: '你的 Mistboard 账号关闭验证码是',
      },
    },
    instructions: '请在 Mistboard 输入此验证码以继续。验证码将在 10 分钟后过期。',
    footer: '如果你没有请求此验证码，可以忽略这封邮件。',
  },
  'zh-Hant': {
    purposes: {
      login: {
        subject: '你的 Mistboard 登入驗證碼',
        headline: '你的登入驗證碼',
        intro: '你的 Mistboard 登入驗證碼是',
      },
      'email-change': {
        subject: '確認你的 Mistboard 新信箱',
        headline: '你的信箱變更驗證碼',
        intro: '你的 Mistboard 信箱變更驗證碼是',
      },
      'account-closure': {
        subject: '確認關閉你的 Mistboard 帳號',
        headline: '你的帳號關閉驗證碼',
        intro: '你的 Mistboard 帳號關閉驗證碼是',
      },
    },
    instructions: '請在 Mistboard 輸入此驗證碼以繼續。驗證碼將在 10 分鐘後過期。',
    footer: '如果你沒有請求此驗證碼，可以忽略這封郵件。',
  },
};

// Login uses the page's locale; authenticated changes prefer it and fall back
// to the account's language. No settings link: nobody can opt out of a code they
// asked for.
export function accountCodeEmail(
  code: string,
  purpose: AccountCodePurpose,
  language: PlayerEmailLanguage = 'en',
): PlayerEmail {
  return composePlayerEmail(language, (locale) => {
    const copy = ACCOUNT_CODE_COPY[locale];
    const { subject, headline, intro } = copy.purposes[purpose];
    return {
      subject,
      layout: {
        lang: locale,
        preheader: `${intro} ${code}.`,
        headline,
        code,
        paragraphs: [copy.instructions],
        footer: { reason: copy.footer, manage: null },
      },
    };
  });
}

async function sendAccountEmailCode(
  email: string,
  code: string,
  purpose: AccountCodePurpose,
  language?: PlayerEmailLanguage,
): Promise<SendTransactionalEmailResult> {
  if (!authEmailDeliveryEnabled || !authEmailFrom) return { ok: false };
  const { subject, text, html } = accountCodeEmail(code, purpose, language);
  const result = await sendTransactionalEmail({
    from: authEmailFrom,
    to: [email],
    subject,
    text,
    html,
  });
  if (result.ok) return result;
  console.error(
    JSON.stringify({
      level: 'error',
      kind: 'email_delivery_failure',
      provider: 'resend',
      ...(result.statusCode !== undefined ? { status: result.statusCode } : {}),
      ...(result.error !== undefined ? { error: result.error } : {}),
      at: Date.now(),
    }),
  );
  return { ok: false };
}

/** For long random values (session tokens) and rate-limit keys. Never for an
 *  emailed code: see hashEmailCode. */
export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

export type EmailCodeKind = 'login' | 'account-closure' | 'email-change';

// Drawn at process start and held only in memory. A code outlives neither its
// ten minutes nor a restart, after which the player asks for a new one. More
// than one web instance would need a shared key: set MISTBOARD_EMAIL_CODE_KEY.
const emailCodeKey: string | Buffer =
  process.env.MISTBOARD_EMAIL_CODE_KEY?.trim() || randomBytes(32);

/** The stored form of an emailed code, keyed and tied to its own request. */
export function hashEmailCode(
  kind: EmailCodeKind,
  challengeId: string,
  code: string,
  key: string | Buffer = emailCodeKey,
): string {
  return createHmac('sha256', key)
    .update(JSON.stringify(['email-code.v1', kind, challengeId, code]))
    .digest('hex');
}

// Every `mistboard_session` candidate in the request, in header order. Plural
// because a host-only and a Domain-scoped cookie of the same name can coexist
// (see currentAccountUser); callers must consider all of them, not just the
// first, or a stale duplicate shadows the live session.
export function accountSessionsFromRequest(
  request: IncomingMessage,
): Array<{ sessionId: string; token: string }> {
  const sessions: Array<{ sessionId: string; token: string }> = [];
  for (const value of cookieValues(request, accountSessionCookieName)) {
    const [sessionId, token] = value.split('.', 2);
    if (sessionId && token) sessions.push({ sessionId, token });
  }
  return sessions;
}

function cookieValues(request: IncomingMessage, name: string): string[] {
  const header = request.headers.cookie;
  if (!header) return [];
  const values: string[] = [];
  for (const part of header.split(';')) {
    const [rawKey, ...rawValue] = part.trim().split('=');
    if (rawKey !== name) continue;
    try {
      values.push(decodeURIComponent(rawValue.join('=')));
    } catch {
      // Skip a malformed encoding; other candidates may still be valid.
    }
  }
  return values;
}

export function accountSessionCookie(sessionId: string, token: string, expiresAt: Date): string {
  const maxAgeSeconds = Math.floor((expiresAt.getTime() - Date.now()) / 1000);
  const value = encodeURIComponent(`${sessionId}.${token}`);
  return cookieWithAttributes(`${accountSessionCookieName}=${value}`, [
    `Max-Age=${maxAgeSeconds}`,
    `Expires=${expiresAt.toUTCString()}`,
  ]);
}

export function expiredAccountSessionCookie(): string {
  return cookieWithAttributes(`${accountSessionCookieName}=`, [
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ]);
}

// When a Domain is configured, the canonical cookie is Domain-scoped, but a
// legacy host-only `mistboard_session` (issued before MISTBOARD_COOKIE_DOMAIN
// existed) can still sit alongside it and shadow it on parse. This expires that
// host-only duplicate — same attributes minus Domain, so it targets the
// host-only entry specifically. Returns null when no Domain is set, since the
// canonical cookie is already host-only and there is no duplicate to evict.
// Emit it next to the canonical set-cookie on login and the expiry on logout so
// the pair collapses to one over a user's next auth action.
export function legacyHostOnlyAccountSessionEviction(): string | null {
  if (!accountSessionCookieDomain()) return null;
  const attrs = [
    `${accountSessionCookieName}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ];
  if (isProductionLikeRuntime()) attrs.push('Secure');
  return attrs.join('; ');
}

// When set (prod), scopes the session cookie to the registrable domain (e.g.
// `mistboard.com`) instead of host-only, so it is also sent to same-site
// subdomains. This is what lets the live-game WebSocket run on a separate,
// non-proxied host (e.g. `play.mistboard.com`, DNS-only/direct-to-origin for
// low latency) while still resolving the logged-in account from the cookie on
// the cross-origin upgrade — cross-origin WS handshakes carry no cookies unless
// the cookie's Domain covers the socket host. Unset in dev/localhost (a Domain
// would not match `localhost` and the cookie would be silently dropped).
function accountSessionCookieDomain(): string | null {
  const domain = process.env.MISTBOARD_COOKIE_DOMAIN?.trim();
  return domain ? domain : null;
}

function cookieWithAttributes(prefix: string, extra: string[]): string {
  const attrs = [prefix, 'Path=/', 'HttpOnly', 'SameSite=Lax', ...extra];
  const domain = accountSessionCookieDomain();
  if (domain) attrs.push(`Domain=${domain}`);
  if (isProductionLikeRuntime()) attrs.push('Secure');
  return attrs.join('; ');
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: string }).code === '23505'
  );
}
