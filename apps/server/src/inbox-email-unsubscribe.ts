import {
  emailActionSecret,
  oneClickUnsubscribe,
  signEmailActionToken,
  verifyEmailActionToken,
} from './email-action-token.js';

export const DM_EMAIL_UNSUBSCRIBE_PATH = '/api/inbox/email/unsubscribe';
const PURPOSE = 'inbox-email-unsubscribe.v1';

export const dmEmailUnsubscribeSecret = emailActionSecret;

export function signDmEmailUnsubscribeToken(userId: string, secret: string | undefined): string {
  if (!secret?.trim()) throw new Error('inbox_email_unsubscribe_unconfigured');
  return signEmailActionToken(PURPOSE, userId, secret);
}

export function verifyDmEmailUnsubscribeToken(
  token: string | null,
  secret: string | undefined,
): string | null {
  return verifyEmailActionToken(PURPOSE, token, secret);
}

/** Only unsubscribe metadata: this API never accepts or renders message text. */
export function dmEmailUnsubscribe(
  userId: string,
  env: Record<string, string | undefined> = process.env,
): { url: string; headers: Record<string, string> } {
  const token = signDmEmailUnsubscribeToken(userId, dmEmailUnsubscribeSecret(env));
  return oneClickUnsubscribe(DM_EMAIL_UNSUBSCRIBE_PATH, token, env);
}
