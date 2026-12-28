// Persistence for the weekly email (weekly-email.ts). A delivery is reserved
// here before the provider is called, so a write that fails can only cost an
// email, never repeat one.
import { getPool } from './persistence-db.js';

export type WeeklyEmailRecipient = {
  userId: string;
  email: string;
  locale: string | null;
  lastUsedLocale: string | null;
};

// Opt-in: only a stored JSON true counts. A missing key, null or anything else
// is not consent, so there is no COALESCE here to get wrong. The account rules
// are the unread-message email's (persistence-inbox-email.ts).
const ELIGIBLE = `u.account_preferences->'weeklyEmail' = 'true'::jsonb
       AND u.email_verified_at IS NOT NULL AND NULLIF(btrim(u.email), '') IS NOT NULL
       AND u.play_disabled_at IS NULL AND u.closed_at IS NULL`;

// A trial names one account. It must be an admin too, so a handle that ever
// changed hands cannot receive one. NULL is everyone who asked.
const inAudience = (param: string) =>
  `(${param}::text IS NULL OR (u.handle = ${param} AND u.account_role = 'admin'))`;

/** The next players still owed this issue, oldest account id first. */
export async function listWeeklyEmailRecipients(query: {
  issueId: string;
  now: Date;
  limit: number;
  onlyHandle: string | null;
}): Promise<WeeklyEmailRecipient[]> {
  const { rows } = await getPool().query<{
    id: string;
    email: string;
    locale: string | null;
    last_used_locale: string | null;
  }>(
    `SELECT u.id, u.email, u.locale, u.last_used_locale
     FROM users u
     LEFT JOIN weekly_email_deliveries d ON d.user_id = u.id AND d.issue_id = $1
     WHERE ${ELIGIBLE}
       AND ${inAudience('$4')}
       AND (d.user_id IS NULL OR d.retry_at <= $2::timestamptz)
     ORDER BY u.id
     LIMIT $3`,
    [query.issueId, query.now, query.limit, query.onlyHandle],
  );
  return rows.map((row) => ({
    userId: row.id,
    email: row.email,
    locale: row.locale,
    lastUsedLocale: row.last_used_locale,
  }));
}

// Eligibility is read again in the same statement that records the send, so a
// player who stopped after the list was made gets nothing. False: do not send.
export async function reserveWeeklyEmail(
  issueId: string,
  userId: string,
  at: Date,
  onlyHandle: string | null,
): Promise<boolean> {
  const { rowCount } = await getPool().query(
    `INSERT INTO weekly_email_deliveries AS d (issue_id, user_id, reserved_at)
     SELECT $1, u.id, $3::timestamptz FROM users u WHERE u.id = $2 AND ${ELIGIBLE}
       AND ${inAudience('$4')}
     ON CONFLICT (issue_id, user_id) DO UPDATE
       SET reserved_at = EXCLUDED.reserved_at, retry_at = NULL
       WHERE d.retry_at <= EXCLUDED.reserved_at`,
    [issueId, userId, at, onlyHandle],
  );
  return (rowCount ?? 0) > 0;
}

/** The provider refused the email, so nothing went out: allow another try at retryAt. */
export async function releaseWeeklyEmail(
  issueId: string,
  userId: string,
  retryAt: Date,
): Promise<void> {
  await getPool().query(
    `UPDATE weekly_email_deliveries SET retry_at = $3 WHERE issue_id = $1 AND user_id = $2`,
    [issueId, userId, retryAt],
  );
}
