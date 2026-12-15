import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { alertThrottleKey, type EngineAlertEmailPayload } from './engine-alert-email.js';
import {
  installProcessFaultHandlers,
  processFaultAlert,
  UNCAUGHT_EXCEPTION_ALERT_KIND,
  UNHANDLED_REJECTION_ALERT_KIND,
} from './process-fault-handlers.js';

function harness(notify?: (alert: EngineAlertEmailPayload) => Promise<void>) {
  const target = new EventEmitter();
  const alerts: EngineAlertEmailPayload[] = [];
  const exits: number[] = [];
  const remove = installProcessFaultHandlers({
    target: target as unknown as NodeJS.Process,
    notify:
      notify ??
      (async (alert) => {
        alerts.push(alert);
      }),
    exit: (code) => exits.push(code),
    graceMs: 20,
  });
  return { target, alerts, exits, remove };
}

test('an unhandled rejection alerts under its own bucket and the process carries on', async () => {
  const h = harness();
  h.target.emit('unhandledRejection', new Error('lost promise'));
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(h.alerts.length, 1);
  assert.equal(h.alerts[0]?.alert_kind, UNHANDLED_REJECTION_ALERT_KIND);
  assert.equal(h.alerts[0]?.severity, 'warning');
  assert.equal(h.alerts[0]?.error, 'lost promise');
  assert.deepEqual(h.exits, [], 'a rejection does not exit');
  h.remove();
  assert.equal(h.target.listenerCount('unhandledRejection'), 0);
});

test('an uncaught exception alerts, then exits 1 once the alert is out', async () => {
  const h = harness();
  h.target.emit('uncaughtException', new Error('sync blowup'), 'uncaughtException');
  // A second fault while exiting is not a second alert or a second exit.
  h.target.emit('uncaughtException', new Error('again'), 'uncaughtException');
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(h.exits, [1]);
  assert.equal(h.alerts.length, 1);
  assert.equal(h.alerts[0]?.alert_kind, UNCAUGHT_EXCEPTION_ALERT_KIND);
  assert.equal(h.alerts[0]?.severity, 'critical');
  h.remove();
});

test('an uncaught exception still exits when the alert email hangs', async () => {
  const h = harness(() => new Promise<void>(() => {}));
  h.target.emit('uncaughtException', new Error('sync blowup'), 'uncaughtException');
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(h.exits, [], 'waits for the alert first');
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.deepEqual(h.exits, [1]);
  h.remove();
});

test('the two process faults throttle apart from each other and from infra alerts', () => {
  const keys = new Set([
    alertThrottleKey(processFaultAlert(UNHANDLED_REJECTION_ALERT_KIND, new Error('a'))),
    alertThrottleKey(processFaultAlert(UNCAUGHT_EXCEPTION_ALERT_KIND, new Error('a'))),
    alertThrottleKey({ severity: 'warning', alert_kind: 'infra' }),
    alertThrottleKey({ severity: 'critical', alert_kind: 'infra' }),
  ]);
  assert.equal(keys.size, 4);
});

test('a non-error rejection reason is named by type, never serialized', () => {
  const alert = processFaultAlert(UNHANDLED_REJECTION_ALERT_KIND, {
    move: { from: 'e2', to: 'e4' },
    hiddenPieces: ['secret'],
  });
  assert.equal(alert.error, 'non-error rejection: object');
  assert.ok(!JSON.stringify(alert).includes('secret'));
  assert.ok(!JSON.stringify(alert).includes('e4'));
});
