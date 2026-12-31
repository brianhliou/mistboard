import assert from 'node:assert/strict';
import test from 'node:test';
import { buildFeedbackEmail, type FeedbackEmailPayload } from './feedback-notify.js';

const inbox = { from: 'Mistboard <noreply@auth.example.com>', to: 'owner@example.com' };

const fromPlayer: FeedbackEmailPayload = {
  id: '6e45b387-0000-4000-8000-000000000000',
  message: '根本点击不了 没有反应\n第二行',
  email: null,
  path: '/contact',
  userId: 'user_secret',
  userAgent: 'VivoBrowser/32',
  accountHandle: 'alice',
  accountEmail: 'alice@example.com',
};

const fromGuest: FeedbackEmailPayload = {
  ...fromPlayer,
  userId: null,
  accountHandle: null,
  accountEmail: null,
};

test('a player: the sender and subject say who and what, and Reply answers them', () => {
  const mail = buildFeedbackEmail(fromPlayer, inbox);
  assert.equal(mail.from, '"@alice (Mistboard)" <noreply@auth.example.com>');
  assert.equal(mail.subject, 'Mistboard feedback: 根本点击不了 没有反应');
  assert.equal(mail.replyTo, 'alice@example.com');
  assert.deepEqual(mail.to, ['owner@example.com']);
  const [message, facts] = mail.text.split('\n\n-- \n');
  assert.equal(message, fromPlayer.message);
  assert.match(facts!, /^@alice wrote this on mistboard\.com\/contact$/m);
  assert.match(facts!, /^Chat: https:\/\/mistboard\.com\/inbox\/alice$/m);
  assert.match(facts!, /^Browser: VivoBrowser\/32$/m);
  assert.match(facts!, /^Ref: 6e45b387-/m);
  assert.doesNotMatch(mail.text, /user_secret|reaches nobody/);
});

test('a guest who left an email is answered there', () => {
  const mail = buildFeedbackEmail({ ...fromGuest, email: 'guest@example.com' }, inbox);
  assert.equal(mail.from, '"Guest (Mistboard)" <noreply@auth.example.com>');
  assert.equal(mail.replyTo, 'guest@example.com');
  assert.doesNotMatch(mail.text, /reaches nobody|Chat:/);
});

test('with no address to answer, the email says so', () => {
  for (const payload of [fromGuest, { ...fromPlayer, accountEmail: null }]) {
    const mail = buildFeedbackEmail(payload, inbox);
    assert.equal(mail.replyTo, undefined);
    assert.match(mail.text, /a reply to this email reaches nobody/);
  }
});

test('a bare sender address works, and a long subject is cut on a whole character', () => {
  const mail = buildFeedbackEmail(
    { ...fromPlayer, message: '😀'.repeat(80) },
    { ...inbox, from: 'noreply@auth.example.com' },
  );
  assert.equal(mail.from, '"@alice (Mistboard)" <noreply@auth.example.com>');
  assert.equal(mail.subject, `Mistboard feedback: ${'😀'.repeat(60)}…`);
});
