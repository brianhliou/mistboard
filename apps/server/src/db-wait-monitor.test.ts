import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type BackendActivity,
  classifyDbWait,
  type DbProbeResult,
  sqlLabel,
} from './db-wait-monitor.js';

const session = (fields: Partial<BackendActivity>): BackendActivity => ({
  pid: 7,
  state: 'active',
  waitEventType: null,
  waitEvent: null,
  ...fields,
});
const probe = (fields: Partial<DbProbeResult> = {}): DbProbeResult => ({
  tcpMs: 1,
  queryMs: 3,
  activity: [],
  ...fields,
});
const verdict = (fields: Partial<Parameters<typeof classifyDbWait>[0]>) =>
  classifyDbWait({ tickLateMs: 0, probe: probe(), slowPids: [7], poolWaiting: 0, ...fields });

test('each kind of stall gets its own verdict', () => {
  assert.equal(verdict({ tickLateMs: 1_500 }), 'server_busy');
  assert.equal(verdict({ probe: probe({ tcpMs: null }) }), 'network');
  assert.equal(verdict({ probe: probe({ tcpMs: 1_200 }) }), 'network');
  assert.equal(verdict({ probe: probe({ queryMs: null }) }), 'no_answer');
  assert.equal(verdict({ probe: probe({ activity: [session({ state: 'idle' })] }) }), 'network');
  assert.equal(
    verdict({
      probe: probe({ activity: [session({ waitEventType: 'Client', waitEvent: 'ClientWrite' })] }),
    }),
    'sending_result',
  );
  assert.equal(
    verdict({ probe: probe({ activity: [session({ waitEventType: 'Lock' })] }) }),
    'database_lock',
  );
  assert.equal(verdict({ probe: probe({ activity: [session({})] }) }), 'database');
  assert.equal(verdict({ slowPids: [], poolWaiting: 4 }), 'pool_full');
  assert.equal(verdict({ slowPids: [] }), 'unknown');
});

test('a session whose query is not overdue says nothing about the cause', () => {
  const other = probe({ activity: [session({ pid: 8, state: 'idle' })] });
  assert.equal(verdict({ probe: other, slowPids: [7], poolWaiting: 2 }), 'pool_full');
});

test('a SQL label carries no literal', () => {
  const label = sqlLabel("SELECT *\n  FROM users WHERE email = 'a''b@example.com' AND id = $1");
  assert.equal(label, 'SELECT * FROM users WHERE email = ? AND id = $1');
  assert.ok(sqlLabel(`SELECT ${'x'.repeat(500)}`).length <= 100);
});
