import {
  emailActionSecret,
  oneClickUnsubscribe,
  signEmailActionToken,
  verifyEmailActionToken,
} from './email-action-token.js';

export const WEEKLY_EMAIL_STOP_PATH = '/api/weekly-email/unsubscribe';
export const WEEKLY_EMAIL_RESTART_PATH = '/api/weekly-email/restart';

// Two purposes and two paths: a mail provider's one-click POST goes to the stop
// path with a stop token, and neither can turn the email back on.
const PURPOSES = {
  stop: 'weekly-email-stop.v1',
  restart: 'weekly-email-restart.v1',
} as const;

export type WeeklyEmailAction = keyof typeof PURPOSES;

export function signWeeklyEmailToken(
  action: WeeklyEmailAction,
  userId: string,
  secret: string | undefined,
): string {
  if (!secret?.trim()) throw new Error('weekly_email_links_unconfigured');
  return signEmailActionToken(PURPOSES[action], userId, secret);
}

export function verifyWeeklyEmailToken(
  action: WeeklyEmailAction,
  token: string | null,
  secret: string | undefined,
): string | null {
  return verifyEmailActionToken(PURPOSES[action], token, secret);
}

export function weeklyEmailUnsubscribe(
  userId: string,
  env: Record<string, string | undefined> = process.env,
): { url: string; headers: Record<string, string> } {
  const token = signWeeklyEmailToken('stop', userId, emailActionSecret(env));
  return oneClickUnsubscribe(WEEKLY_EMAIL_STOP_PATH, token, env);
}
