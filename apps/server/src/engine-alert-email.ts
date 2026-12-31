import { sendTransactionalEmail, transactionalEmailConfigured } from './send-email.js';

export type EngineAlertEmailPayload = {
  severity: 'critical' | 'warning';
  [field: string]: string | number | undefined;
};

export type SendEngineAlertEmailResult =
  | { status: 'disabled' }
  | { status: 'throttled'; suppressed: number }
  | { status: 'sent' }
  | { status: 'failed'; error?: string; statusCode?: number };

type SendOptions = {
  fetchImpl?: typeof fetch;
  nowMs?: number;
  serviceName?: string;
  /**
   * False for a retry of one deduplicated delivery (the daily wait digest): a
   * throttled try is the same email again, not another alert, so it must not
   * count toward the next email's `suppressed_since_last_email`.
   */
  countSuppressed?: boolean;
};

const alertEmailFrom =
  process.env.MISTBOARD_ALERT_EMAIL_FROM ??
  process.env.MISTBOARD_FEEDBACK_FROM ??
  process.env.MISTBOARD_AUTH_EMAIL_FROM ??
  process.env.RESEND_FROM_EMAIL;
const alertEmailTo = parseRecipients(
  process.env.MISTBOARD_ALERT_EMAIL_TO ?? process.env.MISTBOARD_FEEDBACK_TO,
);
const alertEmailMinIntervalMs = parsePositiveInt(
  process.env.MISTBOARD_ALERT_EMAIL_MIN_INTERVAL_MS,
  10 * 60 * 1000,
);
// A warning mails at most once per kind per hour (#1471): between 2026-12-17
// and 12-21 the loop-lag and slow-API warnings sent about 110 mails, many ten
// minutes apart. Held warnings are still logged by the caller, and the next mail
// carries their count. Critical alerts keep the short interval above and are
// never held by this cooldown. In memory only: a restart resets it.
export const WARNING_ALERT_EMAIL_COOLDOWN_MS = 60 * 60 * 1000;
const warningAlertEmailCooldownMs = parsePositiveInt(
  process.env.MISTBOARD_ALERT_EMAIL_WARNING_COOLDOWN_MS,
  WARNING_ALERT_EMAIL_COOLDOWN_MS,
);

/** How long one mail of this alert holds the next of its bucket. */
export function alertEmailIntervalMs(
  alert: EngineAlertEmailPayload,
  limits: { minIntervalMs: number; warningCooldownMs: number } = {
    minIntervalMs: alertEmailMinIntervalMs,
    warningCooldownMs: warningAlertEmailCooldownMs,
  },
): number {
  return alert.severity === 'warning'
    ? Math.max(limits.minIntervalMs, limits.warningCooldownMs)
    : limits.minIntervalMs;
}

type ThrottleBucket = { lastEmailAtMs: number; intervalMs: number; suppressed: number };
const throttleBuckets = new Map<string, ThrottleBucket>();

// The key includes a room id (below), so without a bound these accumulate one entry
// per room that ever paged, for the life of the process. A bucket is dropped once
// its window has closed AND it has no suppressed count still owed to an email.
const MAX_THROTTLE_BUCKETS = 500;

function pruneThrottleBuckets(nowMs: number): void {
  for (const [key, bucket] of throttleBuckets) {
    const expired = nowMs - bucket.lastEmailAtMs >= bucket.intervalMs;
    if (expired && bucket.suppressed === 0) throttleBuckets.delete(key);
  }
  // Backstop: a pathological spread of one-off bursts can still hold entries open.
  // Evict oldest-first; a lost suppression count is cheaper than an unbounded map.
  while (throttleBuckets.size > MAX_THROTTLE_BUCKETS) {
    const oldest = [...throttleBuckets.entries()].reduce((a, b) =>
      a[1].lastEmailAtMs <= b[1].lastEmailAtMs ? a : b,
    );
    throttleBuckets.delete(oldest[0]);
  }
}

/** The alert's own kind, however the caller spelled it. */
export function alertKindOf(alert: EngineAlertEmailPayload): string {
  if (typeof alert.alert_kind === 'string') return alert.alert_kind;
  if (typeof alert.kind === 'string') return alert.kind;
  return 'engine';
}

// Throttle independently per (kind, severity, subject) so an infra alert (memory /
// loop-lag) can't be masked by an unrelated engine alert sharing the same severity.
//
// SUBJECT is in the key because the throttle is meant to stop ONE wedged room from
// paging you every retry, not to collapse separate incidents. On 2026-09-02 six
// different jieqi PvE games were resigned by the engine inside four minutes and the
// operator got ONE email describing one of them, because a flat (kind, severity)
// bucket cannot tell six failures apart from one failure repeated.
export function alertThrottleKey(alert: EngineAlertEmailPayload): string {
  const subject = typeof alert.room_id === 'string' ? alert.room_id : (alert.pool ?? '');
  return `${alertKindOf(alert)}:${alert.severity}:${subject}`;
}

export const engineAlertEmailEnabled =
  transactionalEmailConfigured && !!alertEmailFrom && alertEmailTo.length > 0;

export async function sendEngineAlertNotification(
  alert: EngineAlertEmailPayload,
  options: SendOptions = {},
): Promise<SendEngineAlertEmailResult> {
  if (!engineAlertEmailEnabled) return { status: 'disabled' };

  const nowMs = options.nowMs ?? Date.now();
  const throttleKey = alertThrottleKey(alert);
  const bucket = throttleBuckets.get(throttleKey);
  if (bucket && nowMs - bucket.lastEmailAtMs < bucket.intervalMs) {
    if (options.countSuppressed !== false) bucket.suppressed += 1;
    return { status: 'throttled', suppressed: bucket.suppressed };
  }
  // Carry the burst forward: an email that says nothing about the ones it stands in
  // for reads as a single isolated failure.
  const suppressed = bucket?.suppressed ?? 0;
  // While the mail is in flight, and after it fails, the bucket holds only the short
  // interval, so a failing provider is not retried on every tick. The warning hour
  // starts only once a mail is delivered: a failed send must not silence the kind.
  const held: ThrottleBucket = {
    lastEmailAtMs: nowMs,
    intervalMs: alertEmailMinIntervalMs,
    suppressed: 0,
  };
  throttleBuckets.set(throttleKey, held);
  pruneThrottleBuckets(nowMs);
  const outgoing: EngineAlertEmailPayload =
    suppressed > 0 ? { ...alert, suppressed_since_last_email: suppressed } : alert;

  const at = new Date(nowMs);
  const serviceName = options.serviceName ?? currentServiceName();
  const result = await sendTransactionalEmail(
    {
      from: alertEmailFrom as string,
      to: alertEmailTo,
      subject: engineAlertEmailSubject(outgoing, serviceName),
      text: engineAlertEmailText(outgoing, at, serviceName),
    },
    { fetchImpl: options.fetchImpl },
  );
  if (result.ok) {
    held.intervalMs = alertEmailIntervalMs(alert);
    return { status: 'sent' };
  }
  // Nobody read the count this mail carried; the next mail still owes it.
  held.suppressed += suppressed;
  return {
    status: 'failed',
    ...(result.statusCode !== undefined ? { statusCode: result.statusCode } : {}),
    ...(result.error !== undefined ? { error: result.error } : {}),
  };
}

export function engineAlertEmailSubject(
  alert: EngineAlertEmailPayload,
  serviceName = currentServiceName(),
): string {
  return `[Mistboard] ${alert.severity.toUpperCase()} ${alertKindOf(alert)} alert (${serviceName})`;
}

/**
 * The `kind` of the log lines the metrics tick writes for its alerts (obs.ts). Those
 * lines carry the alert's own kind in `alert_kind`, so a search needs both.
 */
export const ALERT_LOG_KINDS = {
  engine: 'engine_alert',
  infra: 'infra_alert',
  http: 'http_alert',
} as const;

const alertLogKindByAlertKind: Record<string, string> = {
  engine: ALERT_LOG_KINDS.engine,
  engine_known_failure_spike: ALERT_LOG_KINDS.engine,
  infra: ALERT_LOG_KINDS.infra,
  http_5xx_rate: ALERT_LOG_KINDS.http,
  http_api_p95: ALERT_LOG_KINDS.http,
};

/** The production log search that finds this alert's log line. */
export function alertLogSearch(alert: EngineAlertEmailPayload): string {
  const alertKind = alertKindOf(alert);
  const logKind = alertLogKindByAlertKind[alertKind];
  if (!logKind) return `kind="${alertKind}"`;
  return typeof alert.alert_kind === 'string'
    ? `kind="${logKind}" alert_kind="${alert.alert_kind}"`
    : `kind="${logKind}"`;
}

export function engineAlertEmailText(
  alert: EngineAlertEmailPayload,
  at = new Date(),
  serviceName = currentServiceName(),
): string {
  const fields = Object.entries(alert).filter(
    ([key, value]) => key !== 'severity' && value !== undefined,
  );
  const fieldLines =
    fields.length > 0
      ? fields.map(([key, value]) => `- ${key}: ${String(value)}`)
      : ['- (no fields)'];

  return [
    'Mistboard emitted an engine alert.',
    '',
    `Severity: ${alert.severity}`,
    `Service: ${serviceName}`,
    `Time: ${at.toISOString()}`,
    '',
    'Fields:',
    ...fieldLines,
    '',
    'Suggested checks:',
    // Name the kind the SERVER actually logs. A search for a kind no log line
    // carries matches nothing, so the one instruction the email gives is a dead end.
    `- Search production logs for ${alertLogSearch(alert)}${
      typeof alert.room_id === 'string' ? ` room_id="${alert.room_id}"` : ''
    }.`,
    '- Run the production engine playout smoke from apps/server/README.md.',
  ].join('\n');
}

function currentServiceName(): string {
  return (
    process.env.RAILWAY_SERVICE_NAME ?? process.env.MISTBOARD_SERVICE_NAME ?? 'unknown-service'
  );
}

function parseRecipients(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((recipient) => recipient.trim())
    .filter((recipient) => recipient.length > 0);
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : fallback;
}
