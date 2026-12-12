import assert from 'node:assert/strict';
import test from 'node:test';
import { type PlayerReportNotice, sendPlayerReportEmail } from './player-report-email.js';
import type { TransactionalEmail } from './send-email.js';

const inbox = { from: 'Mistboard <site@mistboard.com>', to: 'owner@example.com' };
const notice: PlayerReportNotice = {
  reportId: 'report_1',
  reporterHandle: 'alice',
  reportedHandle: 'bob',
  reason: 'cheat',
  details: 'Every move matches. https://mistboard.com/xiangqi/game/xq_1',
  replyTo: 'alice@example.com',
};

test('the owner is told who reports whom, why, and where to review it', async () => {
  const sent: TransactionalEmail[] = [];
  const ok = await sendPlayerReportEmail(notice, {
    inbox,
    host: 'https://mistboard.com/',
    send: async (message) => {
      sent.push(message);
      return { ok: true } as never;
    },
  });
  assert.equal(ok, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.subject, '[REPORT] @alice reports @bob: cheating');
  assert.deepEqual(sent[0]?.to, ['owner@example.com']);
  assert.equal(sent[0]?.replyTo, 'alice@example.com');
  assert.equal(sent[0]?.html, undefined, 'the report text goes out as plain text only');
  for (const part of [notice.details, 'https://mistboard.com/reports', 'report_1']) {
    assert.ok(sent[0]?.text?.includes(part), part);
  }
});

test('no inbox sends nothing; a refused or throwing provider never rejects', async () => {
  let calls = 0;
  const send = async () => {
    calls += 1;
    throw new Error('provider down');
  };
  assert.equal(await sendPlayerReportEmail(notice, { inbox: null, send }), false);
  assert.equal(calls, 0);
  assert.equal(await sendPlayerReportEmail(notice, { inbox, send }), false);
  assert.equal(calls, 1);
  const refused = async () => ({ ok: false, statusCode: 500, error: 'no' }) as never;
  assert.equal(await sendPlayerReportEmail(notice, { inbox, send: refused }), false);
});
