import { createHmac, timingSafeEqual } from 'node:crypto';

// Signed links that act on one account from an email, with no session. The
// purpose is part of what is signed, so a token made for one action never
// authorizes another.

function validUserId(value: string): boolean {
  return value.length > 0 && value.length <= 200 && !/[^A-Za-z0-9_-]/.test(value);
}

// Reuse only the configured server secret, never live-engine's dev fallback.
export function emailActionSecret(
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  const secret = env.MISTBOARD_ENGINE_SECRET;
  return secret?.trim() ? secret : undefined;
}

function mac(purpose: string, payload: string, secret: string): Buffer {
  return createHmac('sha256', secret).update(`${purpose}.${payload}`).digest();
}

export function signEmailActionToken(purpose: string, userId: string, secret: string): string {
  if (!secret.trim()) throw new Error('email_action_unconfigured');
  if (!validUserId(userId)) throw new Error('invalid_user_id');
  const payload = Buffer.from(userId).toString('base64url');
  // Deliberately long-lived: stopping from an old email must still work.
  // The claim contains only the account id, never an address or message text.
  return `${payload}.${mac(purpose, payload, secret).toString('base64url')}`;
}

export function verifyEmailActionToken(
  purpose: string,
  token: string | null,
  secret: string | undefined,
): string | null {
  if (!secret?.trim() || !token || token.length > 320) return null;
  const parts = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!parts || parts[0] !== token) return null;
  const payload = parts[1]!;
  const signature = parts[2]!;
  const supplied = Buffer.from(signature, 'base64url');
  if (supplied.toString('base64url') !== signature) return null;
  if (!timingSafeEqual(supplied, mac(purpose, payload, secret))) return null;
  const userId = Buffer.from(payload, 'base64url').toString('utf8');
  if (!validUserId(userId) || Buffer.from(userId).toString('base64url') !== payload) return null;
  return userId;
}

/** The stop link and the RFC 8058 one-click headers that carry the same link. */
export function oneClickUnsubscribe(
  path: string,
  token: string,
  env: Record<string, string | undefined> = process.env,
): { url: string; headers: Record<string, string> } {
  let host: URL;
  try {
    host = new URL(env.MISTBOARD_HOST ?? 'https://mistboard.com');
  } catch {
    throw new Error('invalid_email_public_host');
  }
  if (host.protocol !== 'https:' || host.username || host.password) {
    throw new Error('invalid_email_public_host');
  }
  const url = new URL(path, host);
  url.searchParams.set('t', token);
  return {
    url: url.href,
    headers: {
      'List-Unsubscribe': `<${url.href}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  };
}
