import assert from 'node:assert/strict';
import test from 'node:test';
import {
  deleteRemoteCandidateBranch,
  isReleaseCandidateBranch,
} from './release-branch-cleanup.mjs';

const VALID_SHA = 'a'.repeat(40);
const VALID_BRANCH = `release/${VALID_SHA}`;

test('isReleaseCandidateBranch only accepts exact release/<40-hex> refs', () => {
  assert.equal(isReleaseCandidateBranch(VALID_BRANCH), true);
  assert.equal(isReleaseCandidateBranch('main'), false);
  assert.equal(isReleaseCandidateBranch('release/short'), false);
  assert.equal(isReleaseCandidateBranch(`release/${'A'.repeat(40)}`), false);
  assert.equal(isReleaseCandidateBranch(`agent/${VALID_SHA}`), false);
  assert.equal(isReleaseCandidateBranch(null), false);
});

test('deleteRemoteCandidateBranch deletes valid candidate branches on origin', () => {
  const calls = [];
  const logs = [];
  const warnings = [];
  const outcome = deleteRemoteCandidateBranch({
    remote: 'origin',
    branch: VALID_BRANCH,
    cwd: '/tmp/repo',
    runGit: (args, cwd) => {
      calls.push({ args, cwd });
      return { status: 0, stdout: '', stderr: '' };
    },
    log: (msg) => logs.push(msg),
    warn: (msg) => warnings.push(msg),
  });
  assert.deepEqual(outcome, { deleted: true, branch: VALID_BRANCH });
  assert.deepEqual(calls, [
    { args: ['push', 'origin', '--delete', VALID_BRANCH], cwd: '/tmp/repo' },
  ]);
  assert.deepEqual(logs, [`cleanup: deleted origin/${VALID_BRANCH}`]);
  assert.deepEqual(warnings, []);
});

test('deleteRemoteCandidateBranch refuses non-candidate refs without running git', () => {
  let called = false;
  const outcome = deleteRemoteCandidateBranch({
    branch: 'main',
    cwd: '/tmp/repo',
    runGit: () => {
      called = true;
      return { status: 0 };
    },
  });
  assert.equal(called, false);
  assert.equal(outcome.deleted, false);
  assert.equal(outcome.skipped, true);
});

test('deleteRemoteCandidateBranch treats already-absent remote ref as clean no-op', () => {
  const logs = [];
  const warnings = [];
  const outcome = deleteRemoteCandidateBranch({
    branch: VALID_BRANCH,
    cwd: '/tmp/repo',
    runGit: () => ({
      status: 1,
      stderr: `error: unable to delete '${VALID_BRANCH}': remote ref does not exist`,
    }),
    log: (msg) => logs.push(msg),
    warn: (msg) => warnings.push(msg),
  });
  assert.deepEqual(outcome, { deleted: false, alreadyAbsent: true, branch: VALID_BRANCH });
  assert.deepEqual(logs, [`cleanup: origin/${VALID_BRANCH} already absent`]);
  assert.deepEqual(warnings, []);
});

test('deleteRemoteCandidateBranch warns and never throws on remote failure', () => {
  const warnings = [];
  const outcome = deleteRemoteCandidateBranch({
    branch: VALID_BRANCH,
    cwd: '/tmp/repo',
    runGit: () => ({ status: 128, stderr: 'fatal: network unreachable' }),
    log: () => {},
    warn: (msg) => warnings.push(msg),
  });
  assert.deepEqual(outcome, {
    deleted: false,
    branch: VALID_BRANCH,
    error: 'fatal: network unreachable',
  });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /network unreachable/);
});
