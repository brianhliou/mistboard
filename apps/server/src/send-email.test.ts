import assert from 'node:assert/strict';
import test from 'node:test';
import { dmEmailUnsubscribe } from './inbox-email-unsubscribe.js';

// Placeholder only; all provider calls are replaced below.
process.env.RESEND_API_KEY = 're_placeholder_for_tests';
const { senderWithDisplayName, sendTransactionalEmail } = await import('./send-email.js');
const message = {
  from: 'Mistboard <play@example.com>',
  to: ['player@example.com'],
  subject: 'Test mail',
  text: 'Test body',
  html: '<p>Test body</p>',
  replyTo: 'reply@example.com',
};

test('transactional email preserves the accepted Resend ID and request fields', async () => {
  const result = await sendTransactionalEmail(message, {
    fetchImpl: async (url, init) => {
      assert.equal(url, 'https://api.resend.com/emails');
      assert.equal(init?.method, 'POST');
      assert.deepEqual(JSON.parse(String(init?.body)), {
        from: message.from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
        reply_to: message.replyTo,
      });
      return Response.json({ id: 'resend-login-1' });
    },
  });
  assert.deepEqual(result, { ok: true, providerEmailId: 'resend-login-1' });
});

test('a bare From address is sent under the Mistboard name; a named one is kept', async () => {
  assert.equal(
    senderWithDisplayName('noreply@auth.mistboard.com'),
    'Mistboard <noreply@auth.mistboard.com>',
  );
  assert.equal(senderWithDisplayName(' play@example.com '), 'Mistboard <play@example.com>');
  assert.equal(
    senderWithDisplayName('Mistboard <play@example.com>'),
    'Mistboard <play@example.com>',
  );
  assert.equal(senderWithDisplayName('Club <club@example.com>'), 'Club <club@example.com>');
  let sentFrom = '';
  await sendTransactionalEmail(
    { ...message, from: 'noreply@auth.mistboard.com' },
    {
      fetchImpl: async (_url, init) => {
        sentFrom = JSON.parse(String(init?.body)).from;
        return Response.json({ id: 'resend-bare-1' });
      },
    },
  );
  assert.equal(sentFrom, 'Mistboard <noreply@auth.mistboard.com>');
});

test('transactional email never propagates an ID from a rejected send', async () => {
  assert.deepEqual(
    await sendTransactionalEmail(message, {
      fetchImpl: async () => Response.json({ id: 'not-accepted' }, { status: 429 }),
    }),
    { ok: false, statusCode: 429 },
  );
  assert.deepEqual(
    await sendTransactionalEmail(message, {
      fetchImpl: async () => {
        throw new Error('network_failure');
      },
    }),
    { ok: false, error: 'network_failure' },
  );
});

test('transactional email passes notification tags to Resend', async () => {
  const tags = [{ name: 'kind', value: 'deadline-warning' }];
  const result = await sendTransactionalEmail(
    { ...message, tags },
    {
      fetchImpl: async (_url, init) => {
        assert.deepEqual(JSON.parse(String(init?.body)).tags, tags);
        return Response.json({ id: 'resend-warning-1' });
      },
    },
  );
  assert.deepEqual(result, { ok: true, providerEmailId: 'resend-warning-1' });
});

test('transactional email passes both RFC 8058 headers to the provider payload', async () => {
  const { headers } = dmEmailUnsubscribe('user_123', {
    MISTBOARD_ENGINE_SECRET: 'test-only-provider-signing-key',
    MISTBOARD_HOST: 'https://mistboard.example',
  });
  const result = await sendTransactionalEmail(
    { ...message, headers },
    {
      fetchImpl: async (_url, init) => {
        const payload = JSON.parse(String(init?.body));
        assert.deepEqual(payload.headers, headers);
        assert.equal(payload.reply_to, message.replyTo);
        // These are provider email headers, not HTTP transport headers.
        assert.equal(new Headers(init?.headers).has('List-Unsubscribe'), false);
        return Response.json({ id: 'resend-dm-1' });
      },
    },
  );
  assert.deepEqual(result, { ok: true, providerEmailId: 'resend-dm-1' });
});

test('transactional email preserves acceptance without inventing IDs from missing or malformed bodies', async () => {
  for (const body of ['{}', 'null', '{"id":12}', '{"id":"  "}', 'not json']) {
    assert.deepEqual(
      await sendTransactionalEmail(message, { fetchImpl: async () => new Response(body) }),
      { ok: true },
    );
  }
});

test('transactional email without configuration never calls the provider', async () => {
  delete process.env.RESEND_API_KEY;
  const modulePath = './send-email.js?unconfigured';
  const unconfigured = await import(modulePath);
  assert.deepEqual(
    await unconfigured.sendTransactionalEmail(message, {
      fetchImpl: async () => {
        throw new Error('must_not_send');
      },
    }),
    { ok: false, error: 'not_configured' },
  );
});

test('only a key already used counts as sent; a send still in progress does not', async () => {
  const answer = (name: string) =>
    sendTransactionalEmail(
      { ...message, idempotencyKey: 'warning/1' },
      { fetchImpl: async () => Response.json({ name }, { status: 409 }) },
    );
  assert.deepEqual(await answer('invalid_idempotent_request'), { ok: true });
  assert.deepEqual(await answer('concurrent_idempotent_requests'), { ok: false, statusCode: 409 });
});
