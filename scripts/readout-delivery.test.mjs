import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// Execute the real workflow script with offline transports. A text check alone
// would miss an early return suppressing fallback on a rejected email.
const workflow = readFileSync(new URL('../.github/workflows/readout.yml', import.meta.url), 'utf8');
const source = workflow
  .split('          script: |\n')[1]
  .split('\n      - name: Upload redacted readout')[0]
  .split('\n')
  .map((line) => line.slice(12))
  .join('\n');
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const execute = new AsyncFunction(
  'core',
  'github',
  'context',
  'fetch',
  'require',
  'process',
  // Shadows the global inside the test only, so polls do not wait 10 s.
  'setTimeout',
  source,
);

// The server before #1455: the whole readout in the generate response.
const syncServer = (payload) => async () => ({ ok: true, status: 200, json: async () => payload });

function fixture(overrides = {}, dryRun = false, server = syncServer) {
  const comments = [];
  const calls = [];
  const payload = {
    report: {
      kind: 'mistboard-readout',
      schemaVersion: 2,
      snapshotId: 'readout_test',
      snapshotKey: 'week:test',
      verdict: 'action',
      alertKey: 'test',
      trigger: 'weekly',
      actions: [],
    },
    markdown: 'Test weekly report',
    reused: false,
    ...overrides,
  };
  const github = {
    rest: {
      issues: {
        getLabel: async () => ({}),
        listForRepo: async () => ({ data: [{ title: 'Mistboard weekly readout', number: 260 }] }),
        update: async (value) => calls.push(['update', value]),
        listComments: () => {},
        createComment: async (value) => {
          calls.push(['comment', value]);
          comments.push({ body: value.body });
        },
      },
    },
    paginate: async () => comments,
  };
  const core = {
    getIDToken: async () => 'synthetic-test-token',
    info: () => {},
    setOutput: () => {},
    summary: { addRaw: () => ({ write: async () => {} }) },
  };
  const run = () =>
    execute(
      core,
      github,
      { repo: { owner: 'test', repo: 'test' } },
      server(payload),
      () => ({ writeFileSync: () => {} }),
      { env: { DRY_RUN: String(dryRun), REQUESTED_TRIGGER: 'weekly' } },
      (resolve) => resolve(),
    );
  return { run, calls };
}
test('accepted direct email creates no duplicate GitHub notification', async () => {
  const f = fixture({ emailDelivery: { accepted: true } });
  await f.run();
  assert.equal(f.calls.length, 0);
});
test('rejected or disabled mail falls back to one deduplicated weekly comment', async () => {
  const f = fixture({ emailDelivery: { accepted: false, reason: 'delivery-failed' } });
  await f.run();
  await f.run();
  assert.equal(f.calls.filter(([name]) => name === 'comment').length, 1);
});
test('old server emailed flag is not mistaken for provider acceptance', async () => {
  const f = fixture({ emailed: true });
  await f.run();
  assert.equal(f.calls.filter(([name]) => name === 'comment').length, 1);
});
test('reused snapshots and dry runs never create another notification', async () => {
  for (const f of [fixture({ reused: true }), fixture({}, true)]) {
    await f.run();
    assert.equal(f.calls.length, 0);
  }
});

// #1455: the server answers 202 with a job id, then the status path reports
// running until the job is done or failed. `answers` are the status replies in order.
function jobServer(answers, requests) {
  return (payload) => {
    let polls = 0;
    return async (url, init) => {
      requests.push([init?.method ?? 'GET', url]);
      if (url.endsWith('/generate')) {
        assert.equal(JSON.parse(init.body).async, true);
        return {
          ok: true,
          status: 202,
          json: async () => ({ jobId: 'readout_job_1', status: 'running' }),
        };
      }
      const answer = answers[Math.min(polls, answers.length - 1)];
      polls += 1;
      if (typeof answer === 'number') return { ok: false, status: answer, json: async () => ({}) };
      const job = { jobId: 'readout_job_1', status: answer };
      if (answer === 'done') Object.assign(job, payload);
      if (answer === 'failed') job.error = 'readout_generation_failed';
      return { ok: true, status: 200, json: async () => job };
    };
  };
}

test('a readout job is polled to done and routed like a synchronous answer', async () => {
  const requests = [];
  const f = fixture(
    { emailDelivery: { accepted: false, reason: 'delivery-failed' } },
    false,
    jobServer(['running', 524, 'running', 'done'], requests),
  );
  await f.run();
  assert.equal(f.calls.filter(([name]) => name === 'comment').length, 1);
  assert.equal(requests.filter(([method]) => method === 'POST').length, 1);
  assert.match(requests.at(-1)[1], /\/generate\/status\?id=readout_job_1$/);
});

test('a failed readout job fails the run and routes nothing', async () => {
  const f = fixture({}, false, jobServer(['running', 'failed'], []));
  await assert.rejects(f.run(), /readout job readout_job_1 failed/);
  assert.equal(f.calls.length, 0);
});

test('a job lost to a restart is asked for once more, then the run fails', async () => {
  const requests = [];
  const f = fixture({}, false, jobServer([404], requests));
  await assert.rejects(f.run(), /HTTP 404/);
  assert.equal(requests.filter(([method]) => method === 'POST').length, 2);
});

test('no readout request waits long enough for Cloudflare to cut it off', () => {
  const timeouts = [...source.matchAll(/AbortSignal\.timeout\(([\d_]+)\)/g)].map((m) =>
    Number(m[1].replaceAll('_', '')),
  );
  assert.ok(timeouts.length >= 2);
  for (const ms of timeouts) assert.ok(ms <= 30_000, `a ${ms} ms request outlives Cloudflare`);
  assert.match(source, /10 \* 60_000/);
});
