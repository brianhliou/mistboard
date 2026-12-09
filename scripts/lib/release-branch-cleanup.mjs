import { spawnSync } from 'node:child_process';

const CANDIDATE_BRANCH_RE = /^release\/[a-f0-9]{40}$/;

export function isReleaseCandidateBranch(branch) {
  return typeof branch === 'string' && CANDIDATE_BRANCH_RE.test(branch);
}

function defaultRunGit(args, cwd) {
  return spawnSync('git', args, { cwd, encoding: 'utf8' });
}

// Best-effort cleanup of a remote release/<sha> candidate branch after main
// has been pushed. Never throws so a transient remote error cannot fail a
// completed production release.
export function deleteRemoteCandidateBranch({
  remote = 'origin',
  branch,
  cwd,
  runGit = defaultRunGit,
  log = console.log,
  warn = console.warn,
}) {
  if (!isReleaseCandidateBranch(branch)) {
    return { deleted: false, skipped: true, reason: 'not a release/<sha> candidate branch' };
  }
  const result = runGit(['push', remote, '--delete', branch], cwd);
  if (result.error) {
    const detail = result.error.message;
    warn(`warn: could not delete ${remote}/${branch}: ${detail}`);
    return { deleted: false, branch, error: detail };
  }
  if (result.status === 0) {
    log(`cleanup: deleted ${remote}/${branch}`);
    return { deleted: true, branch };
  }
  const stderr = (result.stderr ?? '').trim();
  if (/remote ref does not exist/i.test(stderr)) {
    log(`cleanup: ${remote}/${branch} already absent`);
    return { deleted: false, alreadyAbsent: true, branch };
  }
  const detail = stderr || `exit ${result.status}`;
  warn(`warn: could not delete ${remote}/${branch}: ${detail}`);
  return { deleted: false, branch, error: detail };
}
