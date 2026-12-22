/**
 * Throttle behaviour for engine alert emails.
 *
 * Lives in its own file because `engine-alert-email.ts` and `send-email.ts` read
 * their config at module load: the env has to be set before the first import, and
 * node's test runner gives each file its own process.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

process.env.RESEND_API_KEY = 'test-key-not-a-secret';
process.env.MISTBOARD_ALERT_EMAIL_FROM = 'ops@example.test';
process.env.MISTBOARD_ALERT_EMAIL_TO = 'oncall@example.test';
process.env.MISTBOARD_ALERT_EMAIL_MIN_INTERVAL_MS = '600000';

const { alertEmailIntervalMs, sendEngineAlertNotification, WARNING_ALERT_EMAIL_COOLDOWN_MS } =
  await import('./engine-alert-email.js');

function captureSends(): { bodies: string[]; fetchImpl: typeof fetch } {
  const bodies: string[] = [];
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    bodies.push(String(init?.body ?? ''));
    return new Response('{}', { status: 200 });
  }) as unknown as typeof fetch;
  return { bodies, fetchImpl };
}

const failure = (roomId: string) =>
  ({
    severity: 'critical',
    alert_kind: 'engine_unreachable',
    variant: 'jieqi',
    room_id: roomId,
  }) as const;

test('six failing rooms inside the window page six times, not once', async () => {
  const { bodies, fetchImpl } = captureSends();
  const t0 = Date.parse('2026-09-02T02:50:00.000Z');
  for (let i = 0; i < 6; i += 1) {
    const result = await sendEngineAlertNotification(failure(`jq_room_${i}`), {
      fetchImpl,
      // All six inside one 10-minute window, as they were in production.
      nowMs: t0 + i * 30_000,
    });
    assert.equal(result.status, 'sent');
  }
  assert.equal(bodies.length, 6);
  for (let i = 0; i < 6; i += 1) assert.ok(bodies[i]?.includes(`jq_room_${i}`));
});

test('one room retrying is still throttled, and the next email carries the count', async () => {
  const { bodies, fetchImpl } = captureSends();
  const t0 = Date.parse('2026-09-02T03:10:00.000Z');
  const room = 'jq_flapping';

  assert.equal(
    (await sendEngineAlertNotification(failure(room), { fetchImpl, nowMs: t0 })).status,
    'sent',
  );
  for (let i = 1; i <= 4; i += 1) {
    const result = await sendEngineAlertNotification(failure(room), {
      fetchImpl,
      nowMs: t0 + i * 10_000,
    });
    assert.deepEqual(result, { status: 'throttled', suppressed: i });
  }
  assert.equal(bodies.length, 1, 'the burst sent exactly one email');

  // Past the window: the next email must admit what it stood in for.
  const after = await sendEngineAlertNotification(failure(room), {
    fetchImpl,
    nowMs: t0 + 700_000,
  });
  assert.equal(after.status, 'sent');
  assert.equal(bodies.length, 2);
  assert.match(String(bodies[1]), /suppressed_since_last_email: 4/);
});

// #1471: loop-lag and slow-API warnings sent about 110 mails in four days, many
// ten minutes apart. A warning now mails at most once per kind per hour.
const MINUTE = 60_000;
const loopLag = (severity: 'warning' | 'critical') =>
  ({ severity, alert_kind: 'infra', loop_lag_p99_ms: 900, loop_lag_limit_ms: 400 }) as const;

test('a warning mails once per kind per hour, and the next mail counts the held ones', async () => {
  const { bodies, fetchImpl } = captureSends();
  const t0 = Date.parse('2026-12-18T04:00:00.000Z');
  const send = (atMs: number) =>
    sendEngineAlertNotification(loopLag('warning'), { fetchImpl, nowMs: atMs });

  assert.equal((await send(t0)).status, 'sent');
  // Past the old ten-minute interval but inside the hour: held, not mailed.
  assert.deepEqual(await send(t0 + 11 * MINUTE), { status: 'throttled', suppressed: 1 });
  assert.deepEqual(await send(t0 + 35 * MINUTE), { status: 'throttled', suppressed: 2 });
  assert.deepEqual(await send(t0 + 59 * MINUTE), { status: 'throttled', suppressed: 3 });
  assert.equal(bodies.length, 1, 'one mail inside the hour');

  // A warning of another kind keeps its own hour.
  const slowApi = { severity: 'warning', alert_kind: 'http_api_p95', api_requests: 200 } as const;
  assert.equal(
    (await sendEngineAlertNotification(slowApi, { fetchImpl, nowMs: t0 + 20 * MINUTE })).status,
    'sent',
  );

  const after = await send(t0 + 61 * MINUTE);
  assert.equal(after.status, 'sent');
  assert.equal(bodies.length, 3);
  assert.match(String(bodies[2]), /suppressed_since_last_email: 3/);
  assert.match(String(bodies[2]), /WARNING infra alert/);
});

test('a critical alert inside the warning hour is still mailed', async () => {
  const { bodies, fetchImpl } = captureSends();
  const t0 = Date.parse('2026-12-19T04:00:00.000Z');
  assert.equal(
    (await sendEngineAlertNotification(loopLag('warning'), { fetchImpl, nowMs: t0 })).status,
    'sent',
  );
  assert.equal(
    (
      await sendEngineAlertNotification(loopLag('critical'), {
        fetchImpl,
        nowMs: t0 + 5 * MINUTE,
      })
    ).status,
    'sent',
  );
  // The hourly cooldown never holds a critical: a second one 20 minutes on mails.
  assert.equal(
    (
      await sendEngineAlertNotification(loopLag('critical'), {
        fetchImpl,
        nowMs: t0 + 25 * MINUTE,
      })
    ).status,
    'sent',
  );
  assert.equal(bodies.length, 3);
  assert.match(String(bodies[1]), /CRITICAL infra alert/);
});

test('a failed warning mail does not start the hour; the next alert tries again', async () => {
  const attempts: string[] = [];
  let failNext = true;
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    attempts.push(String(init?.body ?? ''));
    if (failNext) {
      failNext = false;
      return new Response('{"message":"provider down"}', { status: 503 });
    }
    return new Response('{}', { status: 200 });
  }) as unknown as typeof fetch;
  const slowApi = {
    severity: 'warning',
    alert_kind: 'http_api_p95',
    pool: 'failing-provider',
  } as const;
  const t0 = Date.parse('2026-12-20T04:00:00.000Z');
  const send = (atMs: number) => sendEngineAlertNotification(slowApi, { fetchImpl, nowMs: atMs });

  assert.equal((await send(t0)).status, 'failed');
  // The short interval still guards a failing provider from a retry every tick.
  assert.deepEqual(await send(t0 + 5 * MINUTE), { status: 'throttled', suppressed: 1 });
  // Inside the hour but past the short interval: a second send attempt.
  assert.equal((await send(t0 + 15 * MINUTE)).status, 'sent');
  assert.equal(attempts.length, 2);
  assert.match(String(attempts[1]), /suppressed_since_last_email: 1/);
  // A delivered mail does start the hour.
  assert.deepEqual(await send(t0 + 40 * MINUTE), { status: 'throttled', suppressed: 1 });
  assert.equal(attempts.length, 2);
});

test('the cooldown is an hour for warnings only', () => {
  const limits = { minIntervalMs: 10 * MINUTE, warningCooldownMs: WARNING_ALERT_EMAIL_COOLDOWN_MS };
  assert.equal(WARNING_ALERT_EMAIL_COOLDOWN_MS, 60 * MINUTE);
  assert.equal(alertEmailIntervalMs(loopLag('warning'), limits), 60 * MINUTE);
  assert.equal(alertEmailIntervalMs(loopLag('critical'), limits), 10 * MINUTE);
  // A longer configured interval is never shortened by the cooldown.
  assert.equal(
    alertEmailIntervalMs(loopLag('warning'), { ...limits, minIntervalMs: 90 * MINUTE }),
    90 * MINUTE,
  );
});
