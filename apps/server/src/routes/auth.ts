import { randomBytes, randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { normalizeEmail } from './../account-identity.js';
import {
  accountSessionCookie,
  accountSessionIdleWindowMs,
  accountSessionsFromRequest,
  authEmailDeliveryEnabled,
  currentAccountUserWithRenewal,
  devAuthCodesEnabled,
  emailLoginCodeTtlMs,
  ensureUserForEmail,
  expiredAccountSessionCookie,
  hashEmailCode,
  hashSecret,
  legacyHostOnlyAccountSessionEviction,
  notePageVisit,
  pageLocaleHeader,
  publicUser,
  randomEmailLoginCode,
  sendEmailLoginCode,
  shouldSuggestUsername,
} from './../account-session.js';
import { captureServerEvent, clientIpForAnalytics } from './../analytics-server.js';
import { clientIpForRateLimit, createAuthRateLimiter } from './../auth-rate-limit.js';
import { emailDomainAcceptsMail } from './../email-domain.js';
import { authCounters, logger } from './../obs.js';
import * as persistence from './../persistence.js';
import { parsePuzzleDeviceId } from './../persistence-puzzle-quality.js';
import { emailLocale } from './../player-email.js';
import { isProductionLikeRuntime } from './../server-policy.js';
import { readJsonBody, requireMethod, requirePersistence, writeJson } from './lib.js';

// Per-IP rate limits, defense-in-depth alongside the per-challenge attempt cap.
// confirm is the brute-force surface (code guessing); start mints challenges,
// so a tighter bound there blunts the mint-many-challenges amplification.
// Module-scoped so the windows persist across requests for the process.
const authConfirmRateWindowMs = 10 * 60 * 1000;
const authConfirmRatePerWindow = 10;
const authStartRateWindowMs = 10 * 60 * 1000;
// 5 per ten minutes in a real runtime. Raised OUTSIDE production only, where
// this limiter is guarding nothing: dev returns the login code in the HTTP
// response and sends no email, so there is neither a secret to brute force nor
// an inbox to flood. What it does block locally is any script that signs in
// twice inside the window, which is every seeder (seed-duck-xiangqi-games-study,
// seed-fortress-xiangqi-games-study, the study-i18n scripts).
//
// Gated on isProductionLikeRuntime() rather than devAuthCodesEnabled: that flag
// can be forced on in a production-like runtime with MISTBOARD_DEV_AUTH_CODES,
// and an env var must not be able to relax a live rate limiter.
//
// NOT exemptible by account, and that is not an oversight. This check runs
// before the request body is read, so the server does not yet know who is
// asking - and even after reading it, the email is an unauthenticated CLAIM.
// Keying an exemption off it would hand unlimited code-minting to anyone who
// types an admin's address, which is the one address most worth attacking.
const authStartRatePerWindow = isProductionLikeRuntime() ? 5 : 200;
const authStartEmailRatePerWindow = 3;
const authStartResendCooldownMs = 30 * 1000;
const authRateBucketRetentionMs = 24 * 60 * 60 * 1000;
const confirmRateLimiter = createAuthRateLimiter(authConfirmRatePerWindow, authConfirmRateWindowMs);
const startRateLimiter = createAuthRateLimiter(authStartRatePerWindow, authStartRateWindowMs);

export async function tryHandle(
  _ctx: unknown,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
): Promise<boolean> {
  if (pathname === '/api/auth/me') {
    if (!requireMethod(request, response, 'GET')) return true;
    // Every page load asks this route, so it is where a session slides
    // (#1317): at most once a day it renews the row and re-issues the cookie
    // with the matching Max-Age, on a response no cache may keep.
    const resolved = await currentAccountUserWithRenewal(request);
    if (!resolved) {
      writeJson(response, 200, { user: null });
      return true;
    }
    const { user, renewedCookie } = resolved;
    const pageLocale = request.headers[pageLocaleHeader];
    if (pageLocale !== undefined) await notePageVisit(user, pageLocale);
    // The allowlisted variants (139) this account can take a seat at. The
    // client paints its play menu from this, so an account is offered exactly
    // the tables the seat check would let it sit at. Admins need no store; a
    // player's grants do, and an in-memory server simply has none to report.
    const variantGrants =
      user.accountRole === 'admin' || persistence.isInitialized()
        ? await persistence.playableAllowlistedSpecs(user)
        : [];
    writeJson(
      response,
      200,
      { user: { ...publicUser(user), variantGrants } },
      renewedCookie
        ? {
            'cache-control': 'private, no-store',
            'set-cookie': withLegacyEviction(renewedCookie),
          }
        : {},
    );
    return true;
  }

  if (pathname === '/api/auth/email/start') {
    if (!requireMethod(request, response, 'POST')) return true;
    if (!requirePersistence(response)) return true;
    const clientIp = clientIpForRateLimit(request);
    if (!startRateLimiter.check(clientIp)) {
      authCounters.recordStart('rate_limited');
      writeJson(response, 429, { error: 'rate_limited' });
      return true;
    }
    if (!authEmailDeliveryEnabled && !devAuthCodesEnabled) {
      authCounters.recordStart('rejected');
      writeJson(response, 503, { error: 'email_delivery_not_configured' });
      return true;
    }
    const body = await readJsonBody(request);
    const email = normalizeEmail(typeof body.email === 'string' ? body.email : null);
    if (!email) {
      authCounters.recordStart('rejected');
      writeJson(response, 400, { error: 'invalid_email' });
      return true;
    }
    const now = new Date();
    await persistence.pruneAuthRateLimitBuckets(
      new Date(now.getTime() - authRateBucketRetentionMs),
    );
    const ipAllowed = await persistence.consumeAuthRateLimitBucket({
      limit: authStartRatePerWindow,
      now,
      scope: 'email-start-ip',
      subjectHash: hashSecret(`auth-rate:email-start-ip:${clientIp}`),
      windowMs: authStartRateWindowMs,
    });
    if (!ipAllowed) {
      authCounters.recordStart('rate_limited');
      writeJson(response, 429, { error: 'rate_limited' });
      return true;
    }
    const emailAllowed = await persistence.consumeAuthRateLimitBucket({
      cooldownMs: authStartResendCooldownMs,
      limit: authStartEmailRatePerWindow,
      now,
      scope: 'email-start-email',
      subjectHash: hashSecret(`auth-rate:email-start-email:${email}`),
      windowMs: authStartRateWindowMs,
    });
    if (!emailAllowed) {
      authCounters.recordStart('rate_limited');
      writeJson(response, 429, { error: 'rate_limited' });
      return true;
    }
    if (authEmailDeliveryEnabled && !(await emailDomainAcceptsMail(email.split('@')[1]!))) {
      authCounters.recordStart('rejected');
      void captureServerEvent({
        event: 'auth_email_domain_rejected',
        distinctId: randomUUID(),
        properties: { reason: 'no_mail_records' },
      });
      writeJson(response, 400, { error: 'email_cannot_receive' });
      return true;
    }
    const loginId = randomUUID();
    // Challenge IDs also identify durable requests, independently of challenge
    // cleanup, failed sends, expiry, or a later request superseding this one.
    // Delivery bookkeeping is best-effort; database errors may contain email
    // addresses, so warnings include only the write name and request identity.
    try {
      await persistence.recordLoginEmailRequest({ requestId: loginId, email, requestedAt: now });
    } catch {
      logger.warn(
        {
          kind: 'login_email_bookkeeping_failed',
          write: 'recordLoginEmailRequest',
          requestId: loginId,
        },
        'Login email bookkeeping failed',
      );
    }
    // This check depends only on delivery evidence, never account existence.
    // Preserve rate-limit consumption and request accounting even when blocked.
    let blocked = false;
    try {
      blocked = (await persistence.getEmailDeliveryAddress(email))?.blocked ?? false;
    } catch {
      logger.warn(
        { kind: 'login_email_delivery_lookup_failed' },
        'Login email delivery lookup failed',
      );
    }
    if (blocked) {
      authCounters.recordStart('rejected');
      writeJson(response, 422, { error: 'login_email_unreceivable' });
      return true;
    }
    const code = randomEmailLoginCode();
    const expiresAt = new Date(now.getTime() + emailLoginCodeTtlMs);
    await persistence.createEmailLoginChallenge({
      id: loginId,
      email,
      codeHash: hashEmailCode('login', loginId, code),
      expiresAt,
    });
    if (authEmailDeliveryEnabled) {
      const delivery = await sendEmailLoginCode(
        email,
        code,
        emailLocale(typeof body.locale === 'string' ? body.locale : null),
      );
      if (!delivery.ok) {
        await persistence.deleteEmailLoginChallenge(loginId);
        authCounters.recordStart('delivery_failed');
        writeJson(response, 502, { error: 'email_delivery_failed' });
        return true;
      }
      if (delivery.providerEmailId) {
        try {
          await persistence.correlateLoginEmailRequest(loginId, delivery.providerEmailId);
        } catch {
          logger.warn(
            {
              kind: 'login_email_bookkeeping_failed',
              write: 'correlateLoginEmailRequest',
              requestId: loginId,
            },
            'Login email bookkeeping failed',
          );
        }
      }
    }
    await persistence.supersedeEmailLoginChallenges(email, loginId, now);
    authCounters.recordStart(authEmailDeliveryEnabled ? 'sent' : 'dev-response');
    writeJson(response, 202, {
      loginId,
      email,
      expiresAt: expiresAt.toISOString(),
      resendAvailableAt: new Date(now.getTime() + authStartResendCooldownMs).toISOString(),
      delivery: authEmailDeliveryEnabled ? 'email' : 'dev-response',
      ...(devAuthCodesEnabled ? { devCode: code } : {}),
    });
    return true;
  }

  if (pathname === '/api/auth/email/confirm') {
    if (!requireMethod(request, response, 'POST')) return true;
    if (!requirePersistence(response)) return true;
    const clientIp = clientIpForRateLimit(request);
    if (!confirmRateLimiter.check(clientIp)) {
      authCounters.recordConfirm('rate_limited');
      writeJson(response, 429, { error: 'rate_limited' });
      return true;
    }
    const body = await readJsonBody(request);
    const loginId = typeof body.loginId === 'string' ? body.loginId.trim() : '';
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    if (!loginId || !code) {
      authCounters.recordConfirm('rejected');
      writeJson(response, 400, { error: 'invalid_login_code' });
      return true;
    }
    const now = new Date();
    const ipAllowed = await persistence.consumeAuthRateLimitBucket({
      limit: authConfirmRatePerWindow,
      now,
      scope: 'email-confirm-ip',
      subjectHash: hashSecret(`auth-rate:email-confirm-ip:${clientIp}`),
      windowMs: authConfirmRateWindowMs,
    });
    if (!ipAllowed) {
      authCounters.recordConfirm('rate_limited');
      writeJson(response, 429, { error: 'rate_limited' });
      return true;
    }
    const challenge = await persistence.consumeEmailLoginChallenge(
      loginId,
      hashEmailCode('login', loginId, code),
      now,
    );
    if (!challenge) {
      authCounters.recordConfirm('rejected');
      writeJson(response, 400, { error: 'invalid_login_code' });
      return true;
    }

    const account = await ensureUserForEmail(challenge.email, now);
    if ('closed' in account) {
      authCounters.recordConfirm('rejected');
      writeJson(response, 403, { error: 'account_closed' });
      return true;
    }
    const { user, isNew } = account;
    const sessionId = randomUUID();
    const sessionToken = randomBytes(32).toString('base64url');
    const expiresAt = new Date(now.getTime() + accountSessionIdleWindowMs);
    await persistence.createAccountSession({
      id: sessionId,
      userId: user.id,
      tokenHash: hashSecret(sessionToken),
      expiresAt,
      userAgent: sessionUserAgent(request),
      deviceId: parsePuzzleDeviceId(request.headers['x-mistboard-device-id']),
      createdAt: now,
    });
    await notePageVisit(user, body.locale);
    try {
      await persistence.completeLoginEmailRequest(loginId, now);
    } catch {
      logger.warn(
        {
          kind: 'login_email_bookkeeping_failed',
          write: 'completeLoginEmailRequest',
          requestId: loginId,
        },
        'Login email bookkeeping failed',
      );
    }
    authCounters.recordConfirm('success');
    // The server owns signup_completed (analytics-server.ts): the browser's
    // copy missed ad-blocked signups, so the web no longer fires it. Same
    // distinct id as the browser's identify(), so the person merges.
    if (isNew) {
      void captureServerEvent({
        event: 'signup_completed',
        distinctId: user.id,
        properties: { handle: user.handle, method: 'email_code' },
        ip: clientIpForAnalytics(request),
      });
    }
    writeJson(
      response,
      200,
      {
        user: publicUser(user),
        isNewUser: isNew,
        suggestUsername: !isNew && shouldSuggestUsername(user),
      },
      {
        // Issue the canonical cookie and, when a Domain is configured, evict any
        // legacy host-only `mistboard_session` duplicate so the browser stops
        // sending two cookies of the same name (one of which would be stale).
        'set-cookie': withLegacyEviction(accountSessionCookie(sessionId, sessionToken, expiresAt)),
      },
    );
    return true;
  }

  if (pathname === '/api/auth/logout') {
    if (!requireMethod(request, response, 'POST')) return true;
    if (persistence.isInitialized()) {
      const now = new Date();
      // Revoke every candidate, not just the first cookie: a host-only and a
      // Domain-scoped `mistboard_session` can coexist, and leaving the live one
      // behind would keep the account signed in after an explicit logout.
      for (const session of accountSessionsFromRequest(request)) {
        await persistence.revokeAccountSession(session.sessionId, hashSecret(session.token), now);
      }
    }
    writeJson(
      response,
      200,
      { ok: true },
      {
        // Clear the canonical (Domain-scoped) cookie and any legacy host-only
        // duplicate so neither lingers in the browser after sign-out.
        'set-cookie': withLegacyEviction(expiredAccountSessionCookie()),
      },
    );
    return true;
  }

  return false;
}

function sessionUserAgent(request: IncomingMessage): string | null {
  const userAgent = request.headers['user-agent'];
  return typeof userAgent === 'string' ? userAgent.trim().slice(0, 500) || null : null;
}

// Pairs a canonical session cookie with the legacy host-only eviction when one
// applies, yielding a single string (no duplicate) or a two-element Set-Cookie
// array the HTTP layer emits as separate headers.
function withLegacyEviction(canonical: string): string | string[] {
  const eviction = legacyHostOnlyAccountSessionEviction();
  return eviction ? [canonical, eviction] : canonical;
}
