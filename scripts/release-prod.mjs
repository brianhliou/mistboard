#!/usr/bin/env node
// Push a production release only through the safe CI -> deploy -> smoke order.

import { spawn, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, hostname, tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { tsImport } from 'tsx/esm/api';
import { printGateSummary, runCiChecks, runGateCommand, skippedCommand } from './ci-checks.mjs';
import {
  assertAgentBranchesAccountedFor,
  readUnshippedAgentBranches,
} from './lib/agent-branches.mjs';
import { findReusableBatchCi } from './lib/batch-ci.mjs';
import { resolveBlogDeployHook, triggerBlogDeployHook } from './lib/blog-deploy-hook.mjs';
import {
  assertChangelogCommitMatches,
  assertEntriesAreNew,
  currentMonth,
  findExistingEntries,
  insertChangelogEntries,
  parseChangelogArg,
  previewInsertion,
} from './lib/changelog-entry.mjs';
import { retryHostedCi, waitForExactCi } from './lib/ci-flake-retry.mjs';
import { ciOutcome, classifyJobs } from './lib/ci-run-verdict.mjs';
import { describeDrainToken } from './lib/drain-token.mjs';
import { purgeEdgeCache, resolvePurgeToken } from './lib/edge-cache-purge.mjs';
import { formatEnginePin, readEngineHead } from './lib/engine-head.mjs';
import { withGateLock } from './lib/gate-lock.mjs';
import { captureGateStamp, readGateStamp, writeGateStamp } from './lib/gate-stamp.mjs';
import { keepAwakeForRelease } from './lib/keep-awake.mjs';
import { deleteRemoteCandidateBranch } from './lib/release-branch-cleanup.mjs';
import { formatHeldLines, heldSummary, postFailureDrainAction } from './lib/release-drain.mjs';
import {
  acquireReleaseLock,
  DEFAULT_LOCK_TIMEOUT_MS,
  defaultLockPath,
  describeHolder,
  lockInfo,
  readLock,
  releaseOnExit,
} from './lib/release-lock.mjs';
import {
  DEFAULT_SHIP_WINDOW_HOURS,
  describeShipWindow,
  evaluateShipWindow,
  lastProdPush,
  parseExtraShipReason,
  parseReleaseLog,
  parseWindowHours,
} from './lib/ship-window.mjs';
import {
  DEFAULT_TEST_DATABASE_URL,
  isDatabaseReachable,
  needsPersistenceGate,
  persistenceGateWarning,
} from './persistence-gate.mjs';
import { primaryWorktreeRoot } from './worktree-role.mjs';

const DEFAULT_BASE_URL = 'https://mistboard.com';
const DEFAULT_CI_WORKFLOW = 'ci.yml';
const DEFAULT_REMOTE = 'origin';
const DEFAULT_SMOKE = 'full';
const DEFAULT_TARGET_BRANCH = 'main';
// 35 min, matching wait-prod-revision: Railway builder-queue latency alone
// reached ~15.5 min on 2026-07-16 (#239), so 15 min false-failed a healthy
// release while the deploy was still queued.
const DEFAULT_TIMEOUT_MS = 2_100_000;
// The restart notice's countdown: push to new production revision took 200 to
// 254 s in the releases of 2026-11-30 to 12-02 (releases.jsonl). The server
// keeps the notice up a few minutes past it in case the deploy runs long.
const RESTART_NOTICE_MS = 240_000;
const GITHUB_POLL_MS = 10_000;
// Prefixes whose changes never need the engine/DXQ smoke tier. Declared
// with the other top constants: resolveSmokeTier runs mid-release-flow, so a
// declaration after the top-level call site sits in the temporal dead zone
// (function hoisting masks it until the first web-safe release).
const WEB_SAFE_PREFIXES = ['apps/web/', 'docs/', 'scripts/', '.github/'];
// Carve-outs from the scripts/ web-safe prefix: build.mjs and start.mjs are
// Railway watch paths (.railway/web.json) that shape the SERVER build/boot, so
// a diff touching them must keep the full engine tier. Same TDZ note as above.
const SERVER_SHAPING_SCRIPTS = new Set(['scripts/build.mjs', 'scripts/start.mjs']);
const CI_TRIGGER_PATTERNS = [
  '.github/workflows/ci.yml',
  'apps/**',
  'packages/**',
  'scripts/**',
  'package.json',
  'package-lock.json',
  'tsconfig*.json',
  'docker-compose.yml',
  'railway*.json',
  '.railway/**',
  'railpack.json',
];
const VALID_SMOKE_TIERS = new Set(['full', 'web', 'lite', 'none']);

// Every child is spawned with an explicit cwd. Before the push that is the
// checkout the release runs from; after it, the control worktree (see
// enterPostPushWorkdir). A child spawned without a cwd inherits ours, and if
// that directory is gone the spawn itself dies with "process.cwd failed".
const releaseRoot = process.cwd();
let workdir = releaseRoot;
// The control worktree, once the post-push steps have moved into it (see
// enterPostPushWorkdir); null while they run from releaseRoot. Kept apart from
// `workdir` so an adopted tip can fast-forward it again (settleExpectedRevision).
let controlWorktree = null;

const options = parseArgsOrExit(process.argv.slice(2));
if (options.help) {
  printHelp();
  process.exit(0);
}

// The Mac slept mid-release on 2026-11-28 and the drain wait never returned.
// caffeinate -w ties the assertion to this process; skipped off macOS.
keepAwakeForRelease();

const startedAt = performance.now();
const release = {
  ciRequired: false,
  ciReason: null,
  // Identifies this release run to production's drain endpoint, so the cleanup
  // on our failure path cancels OUR drain and not a concurrent release's.
  drainOwner: `release-${hostname()}-${process.pid}-${Date.now().toString(36)}`,
  drainCommitted: false,
  drainStarted: false,
  drainRequired: false,
  // Where safe-deploy writes what the hold cost ({commitWaitMs, refusedCreates}),
  // and that cost once read: the "new games held" line and the release record.
  drainResultFile: path.join(tmpdir(), `mistboard-release-drain-${process.pid}.json`),
  drainHold: null,
  deployRequired: false,
  headRevision: null,
  candidateBranch: null,
  // The revision production is expected to serve, which the revision wait, the
  // smoke tier and --expect-revision all track. It is headRevision until
  // another session's push supersedes ours during the hosted CI wait and the
  // release adopts the new tip (see waitForGithubCi); headRevision then stays
  // the commit this release pushed, for the summary.
  expectedRevision: null,
  // Every tip adopted during the CI wait, oldest first.
  adopted: [],
  planReason: null,
  productionRevision: null,
  pushCompleted: false,
  // When the push reached the remote (ISO), the ship window's anchor for the
  // next release (scripts/lib/ship-window.mjs). Null until the push succeeds.
  pushedAt: null,
  // The ship-window guard's decision for this run, or null when it did not run.
  shipWindow: null,
  targetRevision: null,
  // The record this release appends to the release log at exit: every timed
  // stage with its duration, the gate it chose, the smoke tier, the CI run.
  // Until 2026-09-23 the only record of a release was the session transcript.
  startedAtIso: new Date().toISOString(),
  stages: [],
  gate: null,
  smokeTier: null,
  ciRunUrl: null,
  ciTestedRevision: null,
  reusedCiRun: null,
  ciReruns: [],
  // The commit the --changelog lines link (HEAD when the release started), and
  // the changelog commit made on top of it; null without --changelog.
  featureRevision: null,
  changelogCommit: null,
  changelogPlanned: false,
  // How long this release queued behind another for the machine-wide lock.
  lockWaitMs: null,
  lockWaited: false,
};

// Module state the run below reads. It must be declared ABOVE the run block:
// the functions are hoisted and callable from it, a `const` is not, and one
// declared further down throws "Cannot access before initialization" the
// first time a rare path reaches it (release-prod-structure.test.mjs).
// confirmAncestor's answers, keyed pushed..tip.
const ancestryCache = new Map();
// The ship-window guard's estimate of whether this --push deploys, computed
// once before the lock (see shipWindowApplies).
let shipDeployEstimate = null;
// readRemoteTip's answer: undefined until read, then { revision, committedAt } or null.
let remoteTipCache;

try {
  if (options.gateOnly) {
    // Local refs only: the caller updates origin/main when assembling the
    // batch. Permit uncommitted fixes, with no release lock or mutations.
    const base = git(['rev-parse', '--verify', `${options.remote}/${options.targetBranch}`]);
    const head = git(['rev-parse', '--verify', options.head]);
    const changed = unique([
      ...readChangedFiles({ base, head }),
      ...git(['diff', '--name-only', 'HEAD']).split('\n').filter(Boolean),
      ...git(['ls-files', '--others', '--exclude-standard']).split('\n').filter(Boolean),
    ]);
    await runLocalGate(localGateFor(changed, base, true), changed);
    process.exit(0);
  }
  if (options.rehearse) {
    await timedStage('argument and changelog validation', () => {
      ensureCleanWorktree();
      enforceAgentBranchAccounting();
      if (options.changelog.length > 0) checkChangelogPreconditions();
    });
  } else {
    if (!options.plan) ensureCleanWorktree();
    if (options.push || options.plan) enforceAgentBranchAccounting();
    if (options.changelog.length > 0) checkChangelogPreconditions();
  }
  // One release at a time on this machine, taken before anything reads or
  // fetches origin/main: a release that queued finds main moved by the one it
  // waited for, and the catch-up below has to see that move.
  if (options.rehearse) {
    await timedStage('ship window before lock', () =>
      enforceShipWindow('before the release lock', { onRefuse: 'throw' }),
    );
    await timedStage('release lock', takeReleaseLock);
    await timedStage('ship window after lock', () =>
      enforceShipWindow('after taking the release lock', { onRefuse: 'throw' }),
    );
    await timedStage('main ancestry check', catchUpBeforeGate);
  } else if (options.push && !options.plan) {
    // The ship window, checked before the lock and again once it is held (the
    // release this one queued behind may have pushed meanwhile). Both run
    // before the catch-up merge and the --changelog commit, so a refusal
    // leaves the branch, CHANGELOG.md and the lock as they were.
    enforceShipWindow('before the release lock');
    await takeReleaseLock();
    enforceShipWindow('after taking the release lock');
    catchUpBeforeGate();
    enforceAgentBranchAccounting();
    release.headRevision = git(['rev-parse', '--verify', options.head]);
    release.reusedCiRun = findReusableBatchRun() ?? (await recoverFailedBatchRun());
    if (!release.reusedCiRun) {
      if (!options.extraShip) {
        throw new Error(
          'release refused: run npm run batch:ci -- <worktree> and obtain green hosted CI for this batch tree before --push',
        );
      }
      console.log(`batch:ci requirement bypassed for --extra-ship: ${options.extraShip}`);
    }
  }
  if (options.push || options.plan) printEnginePin();
  if (options.changelog.length > 0 && !options.plan) commitChangelog();
  release.headRevision = git(['rev-parse', '--verify', options.head]);
  release.expectedRevision = release.headRevision;
  release.targetRevision = readRemoteTargetRevision();

  if (options.plan) {
    runPlanModeAndExit();
  }

  console.log(`# production release`);
  console.log(`head: ${release.headRevision}`);
  console.log(`target: ${options.remote}/${options.targetBranch}`);
  console.log(`target_head: ${release.targetRevision ?? 'unknown'}`);
  console.log(`push: ${options.push ? 'yes' : 'no'}`);
  console.log(`smoke: ${options.smoke}`);

  const plan = options.rehearse
    ? await timedStage('production deploy plan', () =>
        runPlan({ headRevision: release.headRevision }),
      )
    : runPlan({ headRevision: release.headRevision });
  release.deployRequired = plan.deployRequired;
  release.planReason = plan.reason;
  release.productionRevision = plan.productionRevision;
  // Backstop: the early guard estimated no deploy from this branch's own diff,
  // but the plan against production says this push deploys (the merged-in main
  // carried something undeployed). Check the window now, before the gate.
  if ((options.push || options.rehearse) && release.deployRequired && release.shipWindow === null) {
    enforceShipWindow('after the deploy plan', { force: true, onRefuse: 'throw' });
  }

  const ciPlan = planHostedCi({
    baseRevision: release.targetRevision,
    headRevision: release.headRevision,
  });
  if (release.changelogPlanned) {
    ciPlan.changedFiles = unique([...ciPlan.changedFiles, 'CHANGELOG.md']);
  }
  if (options.push || options.rehearse) {
    ciPlan.ciRequired = true;
    ciPlan.reason = 'release_candidate_requires_ci';
  }
  release.ciRequired = ciPlan.ciRequired;
  release.ciReason = ciPlan.reason;
  printHostedCiPlan(ciPlan);

  // Drain only when production is actually serving live games. An empty pool
  // needs no drain, so a routine deploy stays token-free and can run
  // unattended; a deploy that would interrupt live games still requires the
  // token and drains first. When the active-game count can't be read, fail
  // safe and require the drain.
  if ((options.push || options.rehearse) && release.deployRequired) {
    const liveGames = await fetchActiveGameCount();
    if (liveGames === null) {
      release.drainRequired = true;
      console.log('production drain: required (could not read active game count; failing safe)');
    } else if (liveGames > 0) {
      release.drainRequired = true;
      console.log(`production drain: required (${liveGames} active game(s) in progress)`);
    } else {
      console.log('production drain: not required (0 active games)');
    }
    // Precondition only: keeps a release from running ci:quick and then dying
    // at the drain step.
    if (release.drainRequired) requireUsableDrainToken(liveGames);
  }

  const batchCheckedRevision = release.headRevision;
  if (options.localCi) {
    const gate = localGateFor(ciPlan.changedFiles, release.targetRevision, options.fullCi);
    if (options.rehearse) {
      await timedStage('local release gate', () => runLocalGate(gate, ciPlan.changedFiles));
    } else {
      await runLocalGate(gate, ciPlan.changedFiles);
    }
    if (release.deployRequired) {
      runTimed('local production smokes', [
        'npm',
        'run',
        'release:local-smoke',
        '--',
        // Build the launched browser surfaces as well as the server: a normal
        // local build can omit their VITE flags, even after a broad gate.
        '--revision',
        release.headRevision,
      ]);
    }
  } else {
    console.log('skip: local gate (--skip-local-ci)');
  }

  if (options.rehearse) {
    await timedStage('final main check', catchUpWithMain);
    printRehearsalSummary();
    process.exit(0);
  }

  if (options.push) {
    catchUpWithMain();
    enforceAgentBranchAccounting();
    if (release.headRevision !== batchCheckedRevision) {
      release.reusedCiRun = findReusableBatchRun() ?? (await recoverFailedBatchRun());
      if (!release.reusedCiRun && !options.extraShip) {
        throw new Error(
          'release refused: main changed the batch tree; run npm run batch:ci -- <worktree> again before --push',
        );
      }
    }
    release.candidateBranch = `release/${release.reusedCiRun?.headSha ?? release.headRevision}`;
    if (!release.reusedCiRun) {
      runTimed(
        'git push release candidate',
        pushCommand(release.headRevision, release.candidateBranch),
      );
    }
    // Include games that started during the local gate in the drain that
    // overlaps hosted CI.
    if (release.deployRequired && !release.drainRequired) {
      const liveGames = await fetchActiveGameCount();
      if (liveGames !== 0) {
        release.drainRequired = true;
        requireUsableDrainToken(liveGames);
      }
    }
    // Announce a pending drain without waiting for zero or committing the
    // restart. Games finish while hosted CI runs on the candidate branch.
    // Only for --drain-hold: by default nothing is held, and the restart
    // notice goes out just before the push (#1301).
    if (release.drainRequired && options.drainHold) {
      release.drainStarted = true;
      runTimed('production drain start', [
        'node',
        'scripts/safe-deploy.mjs',
        '--yes',
        '--start-only',
        ...safeDeployBaseArgs(),
      ]);
    }
  }

  if (release.reusedCiRun) {
    release.ciRunUrl = release.reusedCiRun.url;
    release.ciTestedRevision = release.reusedCiRun.headSha;
    console.log(
      `hosted CI reused: ${release.ciRunUrl ?? release.ciTestedRevision} (release tree matches except CHANGELOG.md)`,
    );
  } else if (release.ciRequired && options.ciWait) {
    const verified = await timedStage('hosted CI wait', () =>
      waitForGithubCi({
        headRevision: release.headRevision,
        branch: release.candidateBranch ?? options.targetBranch,
        exact: options.push,
      }),
    );
    release.ciTestedRevision = verified.revision;
    if (verified.tip !== release.headRevision) settleExpectedRevision(verified);
  } else if (!release.ciRequired) {
    console.log(`skip: hosted CI wait (${release.ciReason})`);
  } else {
    console.log('skip: hosted CI wait (--skip-ci-wait)');
  }

  if (options.push) {
    // Never merge or adopt a different tree after CI. A normal (non-forced)
    // push also rejects a non-fast-forward race after this check.
    const remote = readRemoteTargetRevision();
    if (remote !== release.targetRevision && remote !== release.headRevision) {
      throw new Error(
        'main moved during candidate CI; re-run the release to test a fresh candidate',
      );
    }
    enforceAgentBranchAccounting();
    // Games may have started during CI when the initial pool was empty.
    // Re-read immediately before the push that actually deploys.
    if (release.deployRequired && !release.drainRequired) {
      const liveGames = await fetchActiveGameCount();
      if (liveGames !== 0) {
        release.drainRequired = true;
        console.log(
          `production drain: required at push (${
            liveGames === null
              ? 'could not read active game count; failing safe'
              : `${liveGames} active game(s) started during the release`
          })`,
        );
        requireUsableDrainToken(liveGames);
      }
    }
    if (release.drainRequired && !options.drainHold) {
      // Default (#1301): no game is held. Connected players get a short
      // countdown; shutdown pauses every live room and the new build resumes
      // them. A failed release cancels the notice like a drain.
      release.drainStarted = true;
      runTimed('production restart notice', [
        'node',
        'scripts/safe-deploy.mjs',
        '--yes',
        '--announce',
        '--window-ms',
        String(RESTART_NOTICE_MS),
        ...safeDeployBaseArgs(),
      ]);
      release.drainHold = { mode: 'resume', heldMs: 0, commitWaitMs: null, refusedCreates: 0 };
    } else if (release.drainRequired) {
      release.drainStarted = true;
      runTimed('production drain', [
        'node',
        'scripts/safe-deploy.mjs',
        '--yes',
        '--commit',
        '--result-file',
        release.drainResultFile,
        ...safeDeployBaseArgs(),
      ]);
      release.drainCommitted = true;
    } else if (release.deployRequired) {
      console.log('skip: production drain (0 active games)');
    } else {
      console.log(`skip: production drain (${release.planReason})`);
    }
    runTimed('git push release head', pushCommand(release.headRevision));
    release.pushCompleted = true;
    release.pushedAt = new Date().toISOString();
    enterPostPushWorkdir();
  } else {
    console.log('skip: git push (pass --push to publish the current commit)');
  }

  if (release.pushCompleted && release.candidateBranch) {
    deleteRemoteCandidateBranch({
      remote: options.remote,
      branch: release.candidateBranch,
      cwd: workdir,
    });
  }

  if (release.deployRequired) {
    runTimed('production revision wait', prodWaitCommand(release.expectedRevision));
    await purgeHomepageEdgeCache();
  } else {
    console.log(
      `skip: exact revision wait; production is not expected to serve ${shortRevision(
        release.expectedRevision,
      )} (${release.planReason})`,
    );
  }

  await runSmoke({
    deployRequired: release.deployRequired,
    headRevision: release.expectedRevision,
  });

  announceNews({ deployRequired: release.deployRequired });

  submitIndexNow({ deployRequired: release.deployRequired });

  await rebuildBlog({ deployRequired: release.deployRequired });

  const elapsedMs = Math.round(performance.now() - startedAt);
  console.log(`release: ok in ${formatDuration(elapsedMs)}${adoptionSummary()}`);
  reportDrainHold();
  writeReleaseRecord({ elapsedMs, outcome: 'ok' });
} catch (error) {
  await cancelDrainAfterFailure();
  reportDrainHold();
  const elapsedMs = Math.round(performance.now() - startedAt);
  console.error(`release: failed after ${formatDuration(elapsedMs)}${adoptionSummary()}`);
  console.error(error instanceof Error ? error.message : String(error));
  if (options.rehearse) printRehearsalSummary(error);
  writeReleaseRecord({
    elapsedMs,
    outcome: 'failed',
    error: (error instanceof Error ? error.message : String(error)).split('\n')[0].slice(0, 300),
  });
  process.exit(1);
}

// A bad flag is a usage error, not a crash: one line, exit 2.
function parseArgsOrExit(args) {
  try {
    return parseArgs(args);
  } catch (error) {
    console.error(`release-prod: ${error instanceof Error ? error.message : String(error)}`);
    if (args.includes('--rehearse')) {
      console.error('# rehearsal stage summary\nargument and changelog validation: failed');
    }
    process.exit(2);
  }
}

function parseArgs(args) {
  const parsed = {
    baseUrl: null,
    changelog: [],
    changelogSummary: null,
    ciWait: true,
    extraShip: null,
    ciWorkflow: DEFAULT_CI_WORKFLOW,
    // The old drain: hold new games until live ones finish, then restart.
    // Off by default since #1301; kept as the fallback.
    drainHold: false,
    head: 'HEAD',
    help: false,
    localCi: true,
    lockTimeoutMs: DEFAULT_LOCK_TIMEOUT_MS,
    fullCi: false,
    gateReuse: true,
    gateOnly: false,
    plan: false,
    planBase: null,
    planFiles: [],
    push: false,
    rehearse: false,
    remote: DEFAULT_REMOTE,
    smoke: DEFAULT_SMOKE,
    shipWindowHours: DEFAULT_SHIP_WINDOW_HOURS,
    smokeExplicit: false,
    targetBranch: DEFAULT_TARGET_BRANCH,
    timeoutMs: DEFAULT_TIMEOUT_MS,
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--base') {
      parsed.baseUrl = requiredValue(args, ++index, arg);
    } else if (arg === '--changelog') {
      parsed.changelog.push(parseChangelogArg(requiredValue(args, ++index, arg)));
    } else if (arg === '--changelog-file') {
      const file = requiredValue(args, ++index, arg);
      const lines = readFileSync(file, 'utf8').split(/\r?\n/);
      for (const [lineNumber, line] of lines.entries()) {
        if (!line.trim()) continue;
        try {
          parsed.changelog.push(parseChangelogArg(line));
        } catch (error) {
          throw new Error(`${file}:${lineNumber + 1}: ${error.message}`);
        }
      }
    } else if (arg === '--changelog-summary') {
      parsed.changelogSummary = requiredValue(args, ++index, arg);
    } else if (arg === '--ci-workflow') {
      parsed.ciWorkflow = requiredValue(args, ++index, arg);
    } else if (arg === '--extra-ship') {
      // A string, never a bare flag: requiredValue rejects a missing or
      // flag-shaped value, parseExtraShipReason a blank one.
      const value = args[index + 1];
      index += 1;
      parsed.extraShip = parseExtraShipReason(value);
    } else if (arg === '--head') {
      parsed.head = requiredValue(args, ++index, arg);
    } else if (arg === '--ship-window-hours') {
      parsed.shipWindowHours = parseWindowHours(requiredValue(args, ++index, arg));
    } else if (arg === '--plan' || arg === '--dry-run') {
      parsed.plan = true;
    } else if (arg === '--lock-timeout-ms') {
      parsed.lockTimeoutMs = parsePositiveInteger(requiredValue(args, ++index, arg), arg);
    } else if (arg === '--plan-base') {
      parsed.planBase = requiredValue(args, ++index, arg);
      parsed.plan = true;
    } else if (arg === '--plan-file') {
      parsed.planFiles.push(requiredValue(args, ++index, arg));
      parsed.plan = true;
    } else if (arg === '--push') {
      parsed.push = true;
    } else if (arg === '--rehearse') {
      parsed.rehearse = true;
    } else if (arg === '--remote') {
      parsed.remote = requiredValue(args, ++index, arg);
    } else if (arg === '--skip-ci-wait') {
      parsed.ciWait = false;
    } else if (arg === '--drain-hold') {
      parsed.drainHold = true;
    } else if (arg === '--full-ci') {
      parsed.fullCi = true;
    } else if (arg === '--no-gate-reuse') {
      parsed.gateReuse = false;
    } else if (arg === '--gate-only') {
      parsed.gateOnly = true;
    } else if (arg === '--skip-local-ci') {
      parsed.localCi = false;
    } else if (arg === '--smoke') {
      parsed.smoke = requiredValue(args, ++index, arg);
      parsed.smokeExplicit = true;
      if (!VALID_SMOKE_TIERS.has(parsed.smoke)) {
        throw new Error(`--smoke must be one of: ${Array.from(VALID_SMOKE_TIERS).join(', ')}`);
      }
    } else if (arg === '--target-branch') {
      parsed.targetBranch = requiredValue(args, ++index, arg);
    } else if (arg === '--timeout-ms') {
      parsed.timeoutMs = parsePositiveInteger(requiredValue(args, ++index, arg), arg);
    } else if (arg === '--help' || arg === '-h') {
      parsed.help = true;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }

  if (
    parsed.rehearse &&
    !parsed.help &&
    (parsed.push || parsed.plan || parsed.gateOnly || !parsed.localCi || !parsed.ciWait)
  ) {
    throw new Error(
      '--rehearse cannot be combined with --push, plan, --gate-only, --skip-local-ci or --skip-ci-wait',
    );
  }
  if (
    parsed.gateOnly &&
    !parsed.help &&
    (parsed.push ||
      parsed.plan ||
      parsed.changelog.length > 0 ||
      !parsed.localCi ||
      parsed.extraShip !== null)
  ) {
    throw new Error(
      '--gate-only cannot be combined with push, plan, changelog, extra-ship or skip-local-ci',
    );
  }
  if (parsed.changelog.length > 0 && !parsed.help) {
    if (parsed.head !== 'HEAD') {
      throw new Error('--changelog commits on top of HEAD; it cannot be combined with --head');
    }
    if (!parsed.push && !parsed.plan && !parsed.rehearse) {
      throw new Error('--changelog needs --push, --rehearse, or --dry-run to preview it');
    }
  }
  if (parsed.changelogSummary !== null && parsed.changelog.length === 0) {
    throw new Error('--changelog-summary needs at least one --changelog');
  }
  if (
    parsed.extraShip !== null &&
    !parsed.push &&
    !parsed.plan &&
    !parsed.rehearse &&
    !parsed.help
  ) {
    throw new Error(
      '--extra-ship bypasses the ship window for a --push: pass --push, or --dry-run',
    );
  }
  if (parsed.push && !parsed.ciWait && !parsed.help) {
    throw new Error(
      '--push cannot be combined with --skip-ci-wait; candidates must pass hosted CI',
    );
  }

  return parsed;
}

function ensureCleanWorktree() {
  const status = git(['status', '--porcelain']);
  if (status.trim() === '') return;
  throw new Error(
    ['release requires a clean worktree; commit or stash first.', 'Dirty paths:', status].join(
      '\n',
    ),
  );
}

function runPlan({ headRevision }) {
  const args = ['scripts/prod-smoke-plan.mjs', '--base-from-prod', '--head', headRevision];
  if (options.baseUrl) args.push('--base-url', options.baseUrl);
  const output = runCapture('production deploy plan', ['node', ...args]);
  const plan = parsePlan(output);

  console.log(output.trim());
  console.log('');
  return plan;
}

function parsePlan(output) {
  const fields = new Map();
  for (const line of output.split('\n')) {
    const index = line.indexOf(':');
    if (index === -1) continue;
    const key = line.slice(0, index).trim();
    const value = line.slice(index + 1).trim();
    fields.set(key, value);
  }

  const deployRequiredLine = output.match(/prod-smoke-plan: deploy_required=(true|false)/);
  if (!deployRequiredLine) {
    throw new Error('prod-smoke-plan output did not include deploy_required');
  }

  return {
    deployRequired: deployRequiredLine[1] === 'true',
    headRevision: fields.get('head_revision') ?? null,
    productionRevision: fields.get('production_revision') ?? null,
    reason: fields.get('reason') ?? 'unknown',
  };
}

function planHostedCi({ baseRevision, headRevision }) {
  if (!baseRevision) {
    return {
      changedFiles: [],
      ciRequired: true,
      matched: [],
      reason: 'target_revision_unknown_conservative',
      unmatched: [],
    };
  }

  if (revisionMatches(baseRevision, headRevision)) {
    return {
      changedFiles: [],
      ciRequired: false,
      matched: [],
      reason: 'target_already_at_head',
      unmatched: [],
    };
  }

  let changedFiles = [];
  try {
    changedFiles = readChangedFiles({ base: baseRevision, head: headRevision });
  } catch (error) {
    return {
      changedFiles: [],
      ciRequired: true,
      matched: [],
      reason: `changed_files_unknown_conservative: ${
        error instanceof Error ? error.message : String(error)
      }`,
      unmatched: [],
    };
  }

  return classifyCiFiles(changedFiles);
}

function classifyCiFiles(changedFiles) {
  const matched = [];
  const unmatched = [];
  for (const file of changedFiles) {
    const pattern = CI_TRIGGER_PATTERNS.find((candidate) => matchesPathPattern(file, candidate));
    if (pattern) matched.push({ file, pattern });
    else unmatched.push(file);
  }

  return {
    changedFiles,
    ciRequired: matched.length > 0,
    matched,
    reason: matched.length > 0 ? 'matched_ci_workflow_path' : 'no_ci_workflow_path_match',
    unmatched,
  };
}

// --plan: dry-run the release planning (deploy plan, hosted CI plan, resolved
// smoke tier) without ci:quick, push, waits, or smokes. --plan-base <rev>
// swaps the tier/CI diff base to an arbitrary revision, and --plan-file <path>
// (repeatable) injects a synthetic changed-file list, so the tier classifier
// can be validated by EXECUTING its real code path against any diff shape.
function runPlanModeAndExit() {
  console.log('# release plan (dry run)');
  console.log(`head: ${release.headRevision}`);
  console.log(`target: ${options.remote}/${options.targetBranch}`);
  console.log(`target_head: ${release.targetRevision ?? 'unknown'}`);
  const lock = readLock(defaultLockPath());
  console.log(
    `release lock: ${lock.exists ? `held by ${describeHolder(lock.holder)}` : 'free'} (not taken in a dry run)`,
  );
  if (options.changelog.length > 0) {
    const planned = planChangelog(release.headRevision);
    console.log('');
    console.log(`# changelog (dry run: CHANGELOG.md is not written, nothing is committed)`);
    if (planned.reused) console.log('changelog: reuse committed lines');
    else {
      console.log(previewInsertion(planned.before, planned.after));
      console.log(`commit: ${planned.message}`);
    }
  }

  const changedOverride = planChangedFiles();
  if (changedOverride === null) {
    const plan = runPlan({ headRevision: release.headRevision });
    release.deployRequired = plan.deployRequired;
    release.planReason = plan.reason;
    release.productionRevision = plan.productionRevision;
  } else {
    const source = options.planFiles.length > 0 ? 'plan-file list' : `${options.planBase}..head`;
    console.log(`plan_diff: ${source} (${changedOverride.length} file(s))`);
  }

  const ciPlan = changedOverride
    ? classifyCiFiles(changedOverride)
    : planHostedCi({ baseRevision: release.targetRevision, headRevision: release.headRevision });
  if (options.push) {
    ciPlan.ciRequired = true;
    ciPlan.reason = 'release_candidate_requires_ci';
    console.log(`candidate_branch: release/${release.headRevision}`);
  }
  printHostedCiPlan(ciPlan);

  const tier = resolveSmokeTier(release.headRevision, changedOverride);
  console.log(`smoke_tier: ${tier}`);

  // What the ship-window guard would decide for a --push of this head now.
  console.log('');
  console.log('# ship window (dry run)');
  // The same deploy estimate and window read a --push makes before the lock.
  const verdict = readShipWindow();
  printShipWindow(verdict);
  const would = !shipWindowApplies()
    ? 'not guarded (this push would not restart production)'
    : verdict.decision === 'allow'
      ? 'allow'
      : verdict.decision === 'bypass'
        ? `bypass (--extra-ship: ${options.extraShip})`
        : 'refuse (pass --extra-ship "<reason>" for a production bug)';
  console.log(`ship_window: ${would}`);

  // What --push would decide about batch CI. It refuses without a green
  // batch:ci run for this tree, and a dry run that skipped this check passed
  // a batch the release then refused at the ship time (2026-11-18 12:30).
  console.log('');
  console.log('# batch CI (dry run)');
  if (changedOverride !== null) {
    console.log('batch_ci: not checked (synthetic diff)');
    process.exit(0);
  }
  const batchRun = findReusableBatchRun();
  if (batchRun) {
    console.log(`batch_ci: reuse ${batchRun.headSha ?? ''} ${batchRun.url ?? ''}`.trimEnd());
    process.exit(0);
  }
  if (options.extraShip) {
    console.log(`batch_ci: bypass (--extra-ship: ${options.extraShip})`);
    process.exit(0);
  }
  console.log(
    'batch_ci: refuse (no green batch:ci run for this tree; run npm run batch:ci -- <worktree> before --push)',
  );
  process.exit(1);
}

// The changed-file list a --plan run should classify, or null to use the real
// production-revision diff (which needs the network round trip to prod).
function planChangedFiles() {
  if (options.planFiles.length > 0) return options.planFiles.map(normalizePath);
  if (options.planBase) {
    const base = git(['rev-parse', '--verify', options.planBase]);
    return git(['diff', '--name-only', `${base}..${release.headRevision}`])
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
  }
  return null;
}

/**
 * The local gate, chosen by what changed. It used to be ci:quick every time:
 * the whole repo's suite for an article edit, 8-12 minutes, which is long
 * enough on a busy day for main to move and the push to be rejected (three
 * attempts on 2026-09-22). The path rules live in scripts/pre-push-check.mjs
 * and are asked for as data rather than copied, so the release gate and the
 * pre-push gate cannot drift apart. This is the ONLY local gate on the release
 * path, because the push goes out with --no-verify.
 *
 * Falls back to ci:quick whenever the classifier cannot be trusted: --full-ci,
 * an unreadable diff or base, or a change set large enough that argv is the
 * wrong channel for it.
 *
 * The base revision goes with the file list: the targeted plan ends in
 * `verify --since <base>`, and without a base it fell back to `verify --changed`,
 * which reads the working tree. A release tree is clean, so that verified 0 files
 * and ran no tests (2026-10-02, b40cb193 shipped a red web test to hosted CI).
 */
function localGateFor(changedFiles, baseRevision, fullCi) {
  const snapshot = captureGateStamp({ root: workdir });
  const reuseStages = options.gateReuse ? readGateStamp(snapshot) : [];
  const plan = localGatePlanFor(changedFiles, baseRevision, fullCi);
  return { ...plan, snapshot, reuseStages };
}

function localGatePlanFor(changedFiles, baseRevision, fullCi) {
  const FULL = { kind: 'full', reason: 'ci:quick', commands: [['npm', 'run', 'ci:quick']] };
  if (fullCi) return { ...FULL, reason: '--full-ci' };
  if (!Array.isArray(changedFiles) || changedFiles.length === 0) {
    return { ...FULL, reason: 'no readable change set' };
  }
  if (!baseRevision) return { ...FULL, reason: 'no base revision for the change set' };
  if (changedFiles.length > 400) {
    return { ...FULL, reason: `${changedFiles.length} changed files` };
  }
  const result = spawnSync(
    'node',
    [
      'scripts/pre-push-check.mjs',
      '--plan',
      '--json',
      '--base',
      baseRevision,
      '--files',
      ...changedFiles,
    ],
    { encoding: 'utf8' },
  );
  if (result.status !== 0 || !result.stdout) {
    return { ...FULL, reason: 'could not read the path plan' };
  }
  try {
    const plan = JSON.parse(result.stdout);
    if (!Array.isArray(plan.commands) || plan.commands.length === 0) {
      return { ...FULL, reason: `${plan.kind} plan had no commands` };
    }
    return { kind: plan.kind, reason: plan.reason, commands: plan.commands };
  } catch {
    return { ...FULL, reason: 'could not parse the path plan' };
  }
}

function printHostedCiPlan({ changedFiles, ciRequired, matched, reason, unmatched }) {
  console.log('# hosted CI plan');
  console.log(`hosted_ci_required=${ciRequired ? 'true' : 'false'}`);
  console.log(`reason: ${reason}`);
  console.log(`changed_count: ${changedFiles.length}`);
  console.log(`matched_count: ${matched.length}`);
  printList(
    'matched',
    matched.map((entry) => `${entry.file} -> ${entry.pattern}`),
  );
  printList('unmatched', unmatched);
  console.log('');
}

/**
 * For --push, require a completed successful run on the exact candidate
 * branch and SHA. Verification mode can follow main as described below.
 * Wait for hosted CI to pass on `headRevision`, or on whatever main's tip
 * becomes while we wait. Resolves to `{ revision, tip, adopted }`: the
 * revision whose run passed, the newest tip of main confirmed to contain it
 * (equal to `revision` unless a run-less descendant landed meanwhile), and the
 * tips adopted on the way (empty when the pushed commit's own run passed).
 *
 * Another session can win the push race at any point in the several minutes
 * this wait runs for, and the moment it does, ci.yml's cancel-in-progress kills
 * the run we are watching. Until 2026-09-22 that failed the release (eleven
 * times in September, each a five-minute re-run from the new main). Now, when
 * the new tip CONTAINS the pushed commit and has a run of its own, the release
 * adopts it: the tip's run tests a tree with our change in it and Railway
 * deploys the tip, so following it is the same verification with no re-run,
 * and the only revision wait that can end. Adoption can repeat (the adopted
 * tip is just as exposed to the next push), and every adoption spends the one
 * deadline set here: a release does not earn more time by being overtaken.
 * The decision rules, including the tips that must NOT be adopted, live in
 * lib/ci-run-verdict.mjs.
 */
async function waitForGithubCi({ headRevision, branch = options.targetBranch, exact = false }) {
  if (exact) {
    const run = await waitForExactCi({
      readRun: () => {
        const found = findGithubRun(headRevision, branch);
        if (found?.url) release.ciRunUrl = found.url;
        return found;
      },
      retry: (run) =>
        retryHostedCi({ root: workdir, run, record: (entry) => release.ciReruns.push(entry) }),
      timeoutMs: options.timeoutMs,
      pollMs: GITHUB_POLL_MS,
      wait: sleep,
    });
    console.log(`hosted CI passed: ${run.url ?? headRevision}`);
    return { revision: headRevision, tip: headRevision, adopted: [] };
  }
  const deadline = Date.now() + options.timeoutMs;
  let revision = headRevision;
  const adopted = [];
  let run = null;
  let attempt = 0;

  console.log(`# hosted CI wait`);
  while (Date.now() <= deadline) {
    attempt += 1;
    run = findGithubRun(revision, branch);
    if (run?.url) release.ciRunUrl = run.url;
    // Checked every poll, not once (see above).
    const superseded = supersededBy(revision);
    const isAncestor = superseded ? confirmAncestor(revision, superseded) : false;
    const tipRun = superseded && isAncestor === true ? findGithubRun(superseded) : null;
    // Jobs are read while the run is still in progress too: the verdict passes
    // as soon as every required job is green (lib/ci-run-verdict.mjs), instead
    // of after the aggregator and issue jobs have each queued for a runner.
    const verdict =
      run && (run.status === 'completed' || run.status === 'in_progress') ? jobVerdict(run) : null;
    const decision = ciOutcome({
      run,
      verdict,
      headRevision: revision,
      superseded,
      isAncestor,
      tipRun,
    });
    if (decision.outcome === 'pass') {
      console.log(decision.message);
      const tip = superseded && isAncestor === true ? superseded : revision;
      return { revision, tip, adopted };
    }
    if (decision.outcome === 'fail') {
      // Tagged so the caller can tell a red run, which production deploys
      // anyway, from a wait that never ended.
      throw Object.assign(new Error(decision.message), { ciRed: { revision, adopted } });
    }
    if (decision.outcome === 'adopt') {
      console.log(`attempt ${attempt}: ${decision.message}`);
      console.log(
        `adopt: pushed ${shortRevision(headRevision)}, main is now ` +
          `${shortRevision(decision.adoptRevision)} which contains it; following ` +
          `${shortRevision(decision.adoptRevision)}'s run with the same deadline`,
      );
      adopted.push(decision.adoptRevision);
      revision = decision.adoptRevision;
      run = null;
      continue;
    }
    console.log(`attempt ${attempt}: ${decision.message}`);

    if (Date.now() + GITHUB_POLL_MS > deadline) break;
    await sleep(GITHUB_POLL_MS);
  }

  throw new Error(
    `timed out waiting for ${options.ciWorkflow} on ${revision}${
      adopted.length > 0 ? ` (adopted after pushing ${headRevision})` : ''
    }; last run=${run ? `${run.status}/${run.conclusion ?? 'none'} ${run.url ?? ''}` : 'not found'}`,
  );
}

// Whether `pushed` is an ancestor of `tip`, the commit another session moved
// main to. True: the tip's run tests a tree containing our change and
// production will serve the tip, so the release can follow it. False: history
// was rewritten and nothing on main covers what we pushed. Null: not knowable on
// this poll (the fetch failed, or main moved again between the ls-remote and
// the fetch so the tip is not local yet); the caller polls again, inside the
// same deadline.
//
// The tip is fetched, never assumed local: it is another session's commit and
// this checkout has never seen it. The fetch lands in the shared .git, which is
// what lets the control worktree fast-forward to the tip afterwards.
function confirmAncestor(pushed, tip) {
  const key = `${pushed}..${tip}`;
  if (ancestryCache.has(key)) return ancestryCache.get(key);
  const gitHere = (args) =>
    spawnSync('git', args, { cwd: workdir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const fetched = gitHere([
    'fetch',
    '--quiet',
    options.remote,
    `refs/heads/${options.targetBranch}`,
  ]);
  if (fetched.status !== 0) {
    console.log(
      `warn: could not fetch ${options.remote} ${options.targetBranch} (${firstLine(fetched.stderr)})`,
    );
    return null;
  }
  if (gitHere(['cat-file', '-e', `${tip}^{commit}`]).status !== 0) return null;
  const ancestry = gitHere(['merge-base', '--is-ancestor', pushed, tip]);
  if (ancestry.status !== 0 && ancestry.status !== 1) {
    console.log(
      `warn: could not compare ${shortRevision(pushed)} with ${shortRevision(tip)} (${firstLine(
        ancestry.stderr,
      )})`,
    );
    return null;
  }
  const result = ancestry.status === 0;
  ancestryCache.set(key, result);
  return result;
}

// Main moved past the pushed commit to `tip`, which contains it. Decide which
// revision production will serve, since the revision wait and the smokes'
// --expect-revision are pinned to one SHA and time out on any other: Railway
// deploys a push only when it touches a watch pattern (.railway/web.json), so
// the tip is served when the pushed..tip diff matches one, and the pushed
// commit stays served when it does not (a docs-only or scripts-only push). The
// same classifier as the deploy plan answers it, against the same config. An
// unreadable answer keeps the tip, which is what a push that cancelled our run
// (apps/**, packages/**) deploys nearly always.
//
// The control worktree follows the tip when the post-push steps run from there
// (enterPostPushWorkdir fast-forwarded it to the pushed commit; the tip is a
// descendant, fetched by confirmAncestor). A refused fast-forward is a warning:
// the smokes then run from the pushed commit's scripts, as before adoption.
function settleExpectedRevision({ tip, adopted }) {
  release.adopted = adopted;
  const deploys = tipDeploysOver(release.headRevision, tip);
  release.expectedRevision = deploys === false ? release.headRevision : tip;
  console.log(
    `release: main moved to ${tip} (${adopted.length > 0 ? `adopted ${adopted.map(shortRevision).join(' -> ')}` : 'no run of its own'}); ` +
      (deploys === false
        ? `production keeps serving ${shortRevision(release.headRevision)}, the newer commits match no Railway watch pattern`
        : `production is expected to serve ${shortRevision(tip)}, not ${shortRevision(release.headRevision)}${deploys === null ? ' (watch-pattern read failed; assuming the tip deploys)' : ''}`),
  );
  if (!controlWorktree) return;
  const reason = bringControlWorktreeTo(controlWorktree, tip);
  if (reason) {
    console.log(
      `warn: control worktree ${controlWorktree} stays behind the adopted tip (${reason}); post-push steps keep running from it`,
    );
  }
}

// Whether the base..head diff matches a Railway web watch pattern, read from
// the deploy planner so the two can never disagree. Null when it cannot be read.
function tipDeploysOver(base, head) {
  try {
    const output = runCapture(
      'adopted tip deploy plan',
      ['node', 'scripts/prod-smoke-plan.mjs', '--base', base, '--head', head],
      { quiet: true },
    );
    return parsePlan(output).deployRequired;
  } catch (error) {
    console.log(
      `warn: could not classify ${shortRevision(base)}..${shortRevision(head)} (${error.message})`,
    );
    return null;
  }
}

function adoptionSummary() {
  if (release.adopted.length === 0) return '';
  return ` (pushed ${shortRevision(release.headRevision)}, followed ${release.adopted
    .map(shortRevision)
    .join(' -> ')}; production serves ${shortRevision(release.expectedRevision)})`;
}

// Read a run's per-job conclusions. The decision made from them, including when
// a cancelled job may be forgiven, lives in lib/ci-run-verdict.mjs.
function jobVerdict(run) {
  const runId = run.databaseId;
  if (!runId) return { blocking: [], forgiven: [], succeeded: 0 };
  let jobs;
  try {
    const output = runCapture(
      'gh run view',
      ['gh', 'run', 'view', String(runId), '--json', 'jobs'],
      { quiet: true },
    );
    jobs = JSON.parse(output).jobs;
    if (!Array.isArray(jobs)) throw new Error('not an array');
  } catch (error) {
    // Fall back to trusting the badge: a lookup failure must not turn a red run
    // green. Zero `succeeded` fails the guard above, so the release still stops.
    console.log(`warn: could not read job conclusions (${error.message})`);
    return { blocking: [], forgiven: [], succeeded: 0 };
  }
  return classifyJobs(jobs);
}

// The branch tip, when it is no longer the revision being released. Null means
// this release still owns main.
//
// Polled on every CI-wait tick, so it fails soft: a transient ls-remote failure
// must not kill a release that is otherwise fine. Reading null just restores the
// behaviour this check was added to improve on, and says so out loud.
function supersededBy(headRevision) {
  let remote;
  try {
    remote = readRemoteTargetRevision();
  } catch (error) {
    console.log(
      `warn: could not read ${options.remote} ${options.targetBranch} (${error.message})`,
    );
    return null;
  }
  if (!remote || revisionMatches(remote, headRevision)) return null;
  return remote;
}

// The ci.yml push run for one revision, or null when GitHub lists none.
function findGithubRun(revision, branch = options.targetBranch) {
  return (
    listGithubRuns(revision, branch).find((candidate) => candidate.headSha === revision) ?? null
  );
}

function findReusableBatchRun() {
  try {
    return findReusableBatchCi({
      root: workdir,
      headRevision: release.headRevision,
      findRun: findGithubRun,
      listRuns: listBatchRuns,
    });
  } catch (error) {
    console.log(`warn: could not reuse batch CI (${error.message}); batch:ci evidence unavailable`);
    return null;
  }
}

// Recover only an existing first-attempt failure. Missing evidence never
// starts a fresh candidate run at ship time; batch:ci is still required.
async function recoverFailedBatchRun() {
  try {
    const candidate = findReusableBatchCi({
      root: workdir,
      headRevision: release.headRevision,
      findRun: findGithubRun,
      listRuns: listBatchRuns,
      acceptRun: (run) =>
        run.status === 'completed' && run.conclusion === 'failure' && run.attempt === 1,
    });
    if (!candidate) return null;
    return await waitForExactCi({
      readRun: () => findGithubRun(candidate.headSha, `release/${candidate.headSha}`),
      retry: (run) =>
        retryHostedCi({ root: workdir, run, record: (entry) => release.ciReruns.push(entry) }),
      timeoutMs: options.timeoutMs,
      pollMs: GITHUB_POLL_MS,
      wait: sleep,
    });
  } catch (error) {
    console.log(`batch:ci recovery refused: ${error.message}`);
    return null;
  }
}

function listBatchRuns() {
  const output = runCapture(
    'gh batch runs',
    [
      'gh',
      'run',
      'list',
      '--workflow',
      options.ciWorkflow,
      '--event',
      'push',
      '--json',
      'databaseId,status,conclusion,headSha,headBranch,url,attempt',
      '--limit',
      '100',
    ],
    { quiet: true },
  );
  const runs = JSON.parse(output);
  if (!Array.isArray(runs)) throw new Error('batch CI runs is not an array');
  return runs.filter(
    (run) => /^[a-f0-9]{40}$/.test(run.headSha) && run.headBranch === `release/${run.headSha}`,
  );
}

function listGithubRuns(headRevision, branch = options.targetBranch) {
  const args = [
    'run',
    'list',
    '--workflow',
    options.ciWorkflow,
    '--branch',
    branch,
    '--commit',
    headRevision,
    '--event',
    'push',
    '--json',
    'databaseId,status,conclusion,headSha,url,attempt',
    '--limit',
    '10',
  ];
  const output = runCapture('gh run list', ['gh', ...args], { quiet: true });
  try {
    const parsed = JSON.parse(output);
    if (!Array.isArray(parsed)) throw new Error('not an array');
    return parsed;
  } catch (error) {
    throw new Error(`could not parse gh run list JSON: ${error.message}`);
  }
}

async function runLocalGate(gate, changedFiles) {
  // Normal pushes already hold release.lock. Keep gate.lock across inline CI
  // and persistence; child npm wrappers inherit MISTBOARD_GATE_LOCK_HELD=1.
  return withGateLock('release:prod local gate', () => runLocalGateStages(gate, changedFiles), {
    worktree: workdir,
  });
}

async function runLocalGateStages(gate, changedFiles) {
  release.gate = { kind: gate.kind, reason: gate.reason };
  console.log(`local gate: ${gate.kind} (${gate.reason})`);
  const results = [];
  let buildSucceeded = false;
  let loopbackSucceeded = true;
  for (const command of gate.commands) {
    if (command.join(' ') === 'npm run ci:quick') {
      const ci = await runCiChecks({
        summarize: false,
        run: runLocalCommand,
        reuseStages: gate.reuseStages,
        stamp: false,
      });
      results.push(...ci.results);
      buildSucceeded = ci.buildSucceeded;
      loopbackSucceeded = ci.loopbackSucceeded;
    } else {
      const result = runGateCommand(command, runLocalCommand, undefined, gate.reuseStages);
      results.push(result);
      // A targeted verify command owns its build internally. On failure we
      // cannot prove it built, so persistence must not consume that dist.
      if (command[2] === 'verify' || command[2] === 'build') {
        buildSucceeded = result.status === 'passed';
      }
    }
  }
  // ci:quick excludes persistence, and the push skips the pre-push hook.
  // Append it even after unrelated failures, using the real build verdict.
  const persistent = await runReleasePersistenceGate(changedFiles, {
    buildSucceeded,
    loopbackSucceeded,
    reuseStages: gate.reuseStages,
  });
  if (persistent) results.push(persistent);
  if (results.some((result) => result.reused)) console.log(`reused gate ${gate.snapshot.path}`);
  printGateSummary('release gate', results);
  writeGateStamp(gate.snapshot, 'release', results, { root: workdir });
  if (results.some((result) => result.status === 'failed')) {
    throw new Error('local release gate failed; nothing pushed');
  }
}

function runLocalCommand(command) {
  runTimed(`local ${command.slice(2).join(' ')}`, command);
  return { status: 0 };
}

async function runReleasePersistenceGate(
  changedFiles,
  { buildSucceeded, loopbackSucceeded, reuseStages },
) {
  if (!needsPersistenceGate(changedFiles)) return;
  const command = ['npm', 'run', 'test:persistent'];
  if (!buildSucceeded) return skippedCommand(command, 'build failed');
  if (!loopbackSucceeded) return skippedCommand(command, 'loopback preflight failed');
  if (reuseStages.some((stage) => stage.name === command.join(' ') && stage.ok === true)) {
    return runGateCommand(command, runLocalCommand, undefined, reuseStages);
  }
  if (process.env.MISTBOARD_SKIP_PREPUSH_DB === '1') {
    return skippedCommand(command, 'MISTBOARD_SKIP_PREPUSH_DB=1');
  }
  const databaseUrl = process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL;
  if (await isDatabaseReachable(databaseUrl)) {
    return runGateCommand(command, runLocalCommand);
  }
  console.warn(persistenceGateWarning('release'));
  return skippedCommand(command, 'Postgres unavailable; hosted CI covers persistence');
}

function readChangedFiles({ base, head }) {
  const output = git(['diff', '--name-only', '--diff-filter=ACDMRTUXB', `${base}..${head}`]);
  if (!output) return [];
  return unique(output.split('\n').map(normalizePath));
}

function prodWaitCommand(headRevision) {
  const command = [
    'npm',
    'run',
    'prod:wait-revision',
    '--',
    '--expect-revision',
    headRevision,
    '--timeout-ms',
    String(options.timeoutMs),
  ];
  if (options.baseUrl) command.push('--base', options.baseUrl);
  return command;
}

// Main moved while the local gate ran. In the 30 days to 2026-09-22, 30 of
// 148 failed release attempts were pushes rejected as non-fast-forward, each
// retried by hand (merge, re-gate, push) at about five minutes. Before the
// push, read the remote once more: when it moved and this checkout is on
// HEAD, merge it in, re-run the path-aware gate on this release's own
// changes, and push the merge commit. One pass, since a second move during a
// 20-second re-gate is rare and the push still rejects it as before. A merge
// conflict aborts the merge and fails the release naming the branch to merge,
// because resolving it is a person's call.
//
// The re-gate is the targeted plan for the diff against the moved main (the
// merged-in commits passed hosted CI on their own). When that plan would be
// ci:quick again, only lint and typecheck run here: they catch what a merge
// breaks (a type that moved, a format the merge re-wrapped), and hosted CI
// runs everything on the merge commit before the release calls it done.
function catchUpWithMain() {
  if (options.head !== 'HEAD') return;
  const remote = readRemoteTargetRevision();
  if (!remote || !release.targetRevision || revisionMatches(remote, release.targetRevision)) {
    return;
  }
  if (options.rehearse) {
    throw new Error('main moved during the gate; re-run --rehearse against the new main');
  }
  git(['fetch', '--quiet', options.remote, `refs/heads/${options.targetBranch}`]);
  const contained = spawnSync('git', ['merge-base', '--is-ancestor', remote, 'HEAD'], {
    cwd: workdir,
    stdio: 'ignore',
  });
  if (contained.status === 0) {
    release.targetRevision = remote;
    return;
  }
  console.log(
    `main moved during the gate: ${shortRevision(release.targetRevision)} -> ${shortRevision(
      remote,
    )}; merging it in before the push`,
  );
  mergeRemoteTip(remote, 'during the gate');
  release.headRevision = git(['rev-parse', '--verify', 'HEAD']);
  release.expectedRevision = release.headRevision;
  release.targetRevision = remote;
  release.adopted = [];
  const changed = readChangedFiles({ base: remote, head: release.headRevision });
  const gate = localGateFor(changed, remote, false);
  const commands =
    gate.kind === 'full' || gate.kind === 'broad'
      ? [
          ['npm', 'run', 'lint'],
          ['npm', 'run', 'typecheck'],
        ]
      : gate.commands;
  console.log(
    `re-gate after merge: ${gate.kind} (${gate.reason})${
      commands === gate.commands ? '' : ', trimmed to lint + typecheck; hosted CI covers the rest'
    }`,
  );
  for (const command of commands) {
    runTimed(`local ${command.slice(2).join(' ')} (after merge)`, command);
  }
  if (options.localCi && release.deployRequired) {
    // The merge changed the code after the first smoke. Rebuild both apps and
    // prove this revision too; a smoke of the earlier SHA cannot gate the push.
    runTimed('local production smokes (after merge)', [
      'npm',
      'run',
      'release:local-smoke',
      '--',
      '--revision',
      release.headRevision,
    ]);
  }
}

// Merge the moved main into HEAD. A conflict aborts the merge and fails the
// release naming the branch to merge, because resolving it is a person's call.
function mergeRemoteTip(remote, when) {
  const merge = spawnSync('git', ['merge', '--no-edit', remote], {
    cwd: workdir,
    stdio: 'inherit',
  });
  if (merge.status !== 0) {
    spawnSync('git', ['merge', '--abort'], { cwd: workdir, stdio: 'ignore' });
    throw new Error(
      `main moved to ${shortRevision(remote)} ${when} and merging it conflicts; ` +
        `run git merge ${options.remote}/${options.targetBranch}, resolve, and re-run the release`,
    );
  }
}

// Wait for any other release on this machine to finish (scripts/lib/release-lock.mjs).
// Held to the end of this process, smokes included: the second push is what
// cancels the first's hosted CI, and a deploy mid-smoke tests the wrong SHA.
async function takeReleaseLock() {
  const startedAt = new Date().toISOString();
  const begun = performance.now();
  const handle = await acquireReleaseLock({
    file: defaultLockPath(),
    info: lockInfo({
      worktree: releaseRoot,
      branch: git(['rev-parse', '--abbrev-ref', 'HEAD']),
      head: git(['rev-parse', '--verify', 'HEAD']),
    }),
    timeoutMs: options.lockTimeoutMs,
  });
  releaseOnExit(handle, process, cancelDrainAfterFailure);
  release.lockWaitMs = Math.round(performance.now() - begun);
  release.lockWaited = handle.waited;
  if (handle.waited) {
    recordStage({ label: 'release lock wait', startedAt, ms: release.lockWaitMs, ok: true });
  }
  console.log(`release lock: held by this release (${handle.file})`);
}

// Before the gate, HEAD must contain origin/main or the push is rejected as
// non-fast-forward after the whole gate has run. The common cause is the lock:
// the release this one queued behind has just moved main. Merge it in here, so
// the local gate below tests the merged tree. (catchUpWithMain handles the
// rarer move DURING the gate.) Only for HEAD; --head <ref> is pushed as given.
function catchUpBeforeGate() {
  if (options.head !== 'HEAD') return;
  const remote = readRemoteTargetRevision();
  if (!remote) return;
  git(['fetch', '--quiet', options.remote, `refs/heads/${options.targetBranch}`]);
  const contained = spawnSync('git', ['merge-base', '--is-ancestor', remote, 'HEAD'], {
    cwd: workdir,
    stdio: 'ignore',
  });
  if (contained.status === 0) return;
  if (options.rehearse) {
    throw new Error(
      'main moved: merge it before --rehearse so the tested tree is current; rehearsal never changes HEAD',
    );
  }
  console.log(
    `${options.remote}/${options.targetBranch} is at ${shortRevision(remote)}, which HEAD does not contain${
      release.lockWaited ? ' (it moved while this release queued)' : ''
    }; merging it in before the gate`,
  );
  mergeRemoteTip(remote, release.lockWaited ? 'while this release queued' : 'before the release');
}

// A retry reuses a complete set of lines already committed on HEAD. Edited
// changelogs, partial overlap, or a changelog HEAD needing new lines still
// refuse before the lock or any writes.
function checkChangelogPreconditions() {
  if (git(['status', '--porcelain', '--', 'CHANGELOG.md']) !== '') {
    throw new Error('--changelog: CHANGELOG.md has uncommitted edits; commit or drop them first');
  }
  const source = git(['show', 'HEAD:CHANGELOG.md']);
  const subject = git(['log', '-1', '--format=%s', 'HEAD']);
  const touched = git(['diff-tree', '--no-commit-id', '--name-only', '-r', '--root', 'HEAD'])
    .split('\n')
    .filter(Boolean);
  if (
    /^docs\(changelog\)/.test(subject) ||
    (touched.length === 1 && touched[0] === 'CHANGELOG.md')
  ) {
    const parent = git(['show', 'HEAD^:CHANGELOG.md']);
    assertChangelogCommitMatches(parent, source, options.changelog);
    return;
  }
  if (changelogAlreadyPresent(source)) return;
  const shortHash = git(['rev-parse', '--short=8', 'HEAD']);
  if (source.includes(`/commit/${shortHash})`)) {
    throw new Error(`--changelog: CHANGELOG.md already links ${shortHash}`);
  }
  release.featureRevision = git(['rev-parse', '--verify', 'HEAD']);
}

function changelogAlreadyPresent(source) {
  // Duplicate arguments are invalid even when every line is already present.
  assertEntriesAreNew('', options.changelog);
  if (findExistingEntries(source, options.changelog).length === options.changelog.length) {
    return true;
  }
  assertEntriesAreNew(source, options.changelog);
  return false;
}

// The insertion and commit message for --changelog, computed without writing.
function planChangelog(featureRevision) {
  const before = readFileSync(path.join(releaseRoot, 'CHANGELOG.md'), 'utf8');
  if (changelogAlreadyPresent(before)) return { before, after: before, reused: true };
  const shortHash = git(['rev-parse', '--short=8', featureRevision]);
  const after = insertChangelogEntries(before, {
    month: currentMonth(),
    entries: options.changelog,
    shortHash,
  });
  const subject = git(['log', '-1', '--format=%s', featureRevision]);
  const summary = options.changelogSummary ?? subject.replace(/^[a-z]+(\([^)]*\))?!?:\s*/i, '');
  return {
    before,
    after,
    shortHash,
    message: `docs(changelog): link ${summary} to its landed commit`,
  };
}

// Write the --changelog lines, prove the file still parses, and commit them on
// top of the feature commit, so one push carries both and the line ships in
// the same release instead of a second, Railway-skipped one. Runs after the
// lock and the catch-up merge, so the edit lands on the newest CHANGELOG.md
// and cannot conflict with a line the previous release added.
function commitChangelog() {
  const file = path.join(releaseRoot, 'CHANGELOG.md');
  const planned = planChangelog(release.featureRevision);
  if (planned.reused) {
    console.log('changelog: reuse committed lines');
    return;
  }
  // Re-checked here: the catch-up merge may have brought in a line for it.
  if (planned.before.includes(`/commit/${planned.shortHash})`)) {
    throw new Error(`--changelog: CHANGELOG.md on main already links ${planned.shortHash}`);
  }
  console.log('# changelog');
  console.log(previewInsertion(planned.before, planned.after));
  writeFileSync(file, planned.after);
  const restore = () => writeFileSync(file, planned.before);
  if (options.rehearse) process.once('exit', restore);
  try {
    runTimed('changelog grammar test', [
      'npm',
      'run',
      'test:unit',
      '--workspace',
      '@mistboard/web',
      '--',
      'src/changelog-data.test.ts',
    ]);
  } catch (error) {
    restore();
    throw new Error(`changelog grammar test failed; CHANGELOG.md restored (${error.message})`);
  } finally {
    if (options.rehearse) {
      restore();
      process.removeListener('exit', restore);
    }
  }
  if (options.rehearse) {
    release.changelogPlanned = true;
    console.log('changelog: rehearsed and restored; nothing committed');
    return;
  }
  // SKIP_PRECOMMIT: the hook's Biome pass does not cover Markdown and its
  // typecheck cannot see a CHANGELOG.md edit; the grammar test above is this
  // file's gate, and the release's local gate runs right after.
  const commit = spawnSync(
    'git',
    ['commit', '--quiet', '-m', planned.message, '--', 'CHANGELOG.md'],
    {
      cwd: workdir,
      stdio: 'inherit',
      env: { ...process.env, SKIP_LESSON_HINT: '1', SKIP_PRECOMMIT: '1' },
    },
  );
  if (commit.status !== 0) {
    writeFileSync(file, planned.before);
    throw new Error('changelog commit failed; CHANGELOG.md restored');
  }
  release.changelogCommit = git(['rev-parse', '--verify', 'HEAD']);
  console.log(
    `changelog: committed ${shortRevision(release.changelogCommit)} linking ${planned.shortHash}`,
  );
}

function pushCommand(headRevision, branch = options.targetBranch) {
  const command = ['env', 'MISTBOARD_RELEASE_PUSH=1'];
  if (branch === options.targetBranch && release.candidateBranch) {
    command.push(`MISTBOARD_RELEASE_CI_VERIFIED=${headRevision}`);
  }
  command.push('git', 'push');
  command.push(options.remote, `${headRevision}:refs/heads/${branch}`);
  return command;
}

async function runSmoke({ deployRequired, headRevision }) {
  const smoke = resolveSmokeTier(headRevision);
  release.smokeTier = smoke;
  if (smoke === 'none') {
    console.log('skip: prod smoke (--smoke none)');
    return;
  }

  // Tiers nest (full > web > lite): every tier opens with the lite checks and
  // the correspondence gate checks. They are a couple seconds of read-only
  // GETs, fail fastest, and this keeps their coverage (watch shell, zh-hans
  // page, correspondence gating) on every release, not only explicit --smoke
  // lite runs.
  runTimed('prod lite smoke', npmCommand('prod:smoke:lite', baseArgs()));
  runTimed('prod correspondence smoke', [
    'node',
    'scripts/prod-correspondence-smoke.mjs',
    ...baseArgs(),
  ]);
  if (smoke === 'lite') return;

  const revisionArgs = deployRequired ? ['--expect-revision', headRevision] : [];
  runTimed('prod web smoke', npmCommand('prod:smoke', [...baseArgs(), ...revisionArgs]));
  // Headless check that the in-browser analysis engines actually load + return
  // a search (FSF on /analysis/xiangqi, MistyBanqi on a finished banqi review
  // page) — the class of failure the fetch-based smokes cannot see (they
  // verify serving/isolation, not a real run).
  runTimed('prod ceval smoke', npmCommand('prod:smoke:ceval', baseArgs()));
  // The browser smoke validates the native bot's reply against the kernel and
  // checks the room UI. Read this checkout's SOURCE launch switch (dist may
  // be stale after the post-push cwd change). A hidden deploy must never open
  // a gated route.
  const { isPublicGameSpec } = await tsImport(
    path.join(workdir, 'packages/game/src/game-specs.ts'),
    import.meta.url,
  );
  if (isPublicGameSpec('gomoku')) {
    runTimed('prod Gomoku browser bot smoke', npmCommand('prod:smoke:gomoku-browser', baseArgs()));
  } else {
    console.log('skip: prod Gomoku browser bot smoke (publicSurface hidden)');
  }
  // The /practice catalogue is DATA, and its failure mode is silent: a chapter
  // that loses its practice flag stops being an exercise while the card's count
  // stays truthful, so nothing on the page looks wrong. Cheap (a handful of
  // public GETs) and it runs after the deploy like every other smoke, so a
  // finding is an alarm rather than a gate on shipping code.
  // Invoked by absolute path from the RELEASE checkout, not as an npm script
  // from `workdir`. Post-push steps run from the control worktree (see
  // enterPostPushWorkdir), which is whatever commit that tree happens to sit
  // on -- so a release that ADDS a script cannot run it by name in its own
  // smoke phase. This one did exactly that on 2026-09-06 and died on
  // `Missing script: "prod:smoke:practice"` after a green deploy. The audit
  // only makes HTTP calls, so the working directory is irrelevant to it and
  // the path is the whole fix.
  runTimed('prod practice catalogue', [
    'node',
    path.join(releaseRoot, 'scripts/check-practice-catalog.mjs'),
    ...baseArgs(),
  ]);
  if (smoke !== 'full') return;

  // The engine-family smokes are independent (separate rooms, separate engines)
  // and dominated by engine-turn latency, so run them concurrently: wall clock
  // is the slowest one, not the sum.
  //
  // One row per variant that offers PvE in production. That list used to be
  // four, and the five it was missing included jieqi — whose live engine broke
  // on 2026-09-02 and resigned six real games before anyone knew, because
  // nothing here ever asked it for a move. scripts/pve-smoke-coverage.test.ts
  // fails the build if a PvE variant is added without landing in this list.
  // Retired variants (Fortress and Atomic Xiangqi, 2026-10-11) take no new
  // games, so a smoke that starts one can only fail; they are EXEMPT there.
  await runParallelSmokes([
    {
      label: 'prod Gomoku smoke',
      tag: 'gomoku',
      command: npmCommand('prod:smoke:gomoku', baseArgs()),
    },
    {
      label: 'prod engine smoke',
      tag: 'engines',
      command: npmCommand('prod:smoke:engines', baseArgs()),
    },
    {
      label: 'prod Duck smoke',
      tag: 'duck',
      command: npmCommand('prod:smoke:duck', baseArgs()),
    },
    {
      label: 'prod Duck Misty L8 smoke',
      tag: 'duck-misty',
      command: npmCommand('prod:smoke:duck-misty', baseArgs()),
    },
    {
      label: 'prod Crazyhouse Xiangqi smoke',
      tag: 'crazyhouse',
      command: npmCommand('prod:smoke:crazyhouse', baseArgs()),
    },
    { label: 'prod DXQ smoke', tag: 'dxq', command: npmCommand('prod:smoke:dxq', baseArgs()) },
    {
      label: 'prod Jieqi smoke',
      tag: 'jieqi',
      command: npmCommand('prod:smoke:jieqi', baseArgs()),
    },
    {
      label: 'prod Xiangqi smoke',
      tag: 'xiangqi',
      command: npmCommand('prod:smoke:xiangqi', baseArgs()),
    },
    {
      label: 'prod Banqi smoke',
      tag: 'banqi',
      command: npmCommand('prod:smoke:banqi', baseArgs()),
    },
    {
      label: 'prod Three Kingdoms Banqi smoke',
      tag: 'three-kingdoms-banqi',
      command: npmCommand('prod:smoke:three-kingdoms-banqi', baseArgs()),
    },
    { label: 'prod Go smoke', tag: 'go', command: npmCommand('prod:smoke:go', baseArgs()) },
    {
      label: 'prod Fanfanqi smoke',
      tag: 'ffq-banqi',
      command: npmCommand('prod:smoke:ffq-banqi', baseArgs()),
    },
    {
      label: 'prod Jungle smoke',
      tag: 'jungle',
      command: npmCommand('prod:smoke:jungle', baseArgs()),
    },
    {
      label: 'prod Flip Jungle smoke',
      tag: 'jungle-flip',
      command: npmCommand('prod:smoke:jungle-flip', baseArgs()),
    },
    {
      label: 'prod Xiangqi Pikafish L8 smoke',
      tag: 'xiangqi-pikafish',
      command: npmCommand('prod:smoke:xiangqi-pikafish', baseArgs()),
    },
    {
      label: 'prod Xiangqi General Blunder smoke',
      tag: 'xiangqi-worst',
      command: npmCommand('prod:smoke:xiangqi-worst', baseArgs()),
    },
    {
      label: 'prod Jieqi AB-JChess smoke',
      tag: 'jieqi-abjchess',
      command: npmCommand('prod:smoke:jieqi-abjchess', baseArgs()),
    },
    {
      label: 'prod Jieqi jqe smoke',
      tag: 'jieqi-jqe',
      command: npmCommand('prod:smoke:jieqi-jqe', baseArgs()),
    },
    {
      label: 'prod Jungle KataGo smoke',
      tag: 'jungle-katago',
      command: npmCommand('prod:smoke:jungle-katago', baseArgs()),
    },
  ]);
}

// Run smokes concurrently with captured output. Each smoke's full output is
// printed as one prefixed block when all have settled (deterministic order, no
// interleaving), and every failure's output is repeated in the thrown report.
async function runParallelSmokes(smokes) {
  console.log(`\n# engine-family smokes (${smokes.length} in parallel)`);
  for (const smoke of smokes) console.log(`$ ${quoteCommand(smoke.command)}`);
  const results = await Promise.all(smokes.map(runSmokeProcess));
  for (const result of results) {
    recordStage({
      label: result.label,
      startedAt: result.startedAt,
      ms: result.elapsedMs,
      ok: result.ok,
    });
  }

  for (const result of results) {
    const verdict = result.ok
      ? 'ok'
      : `FAILED (${result.signal ? `signal ${result.signal}` : `exit ${result.status}`})`;
    console.log(`\n== ${result.label}: ${verdict} in ${formatDuration(result.elapsedMs)}`);
    process.stdout.write(prefixLines(result.output, result.tag));
  }

  const failed = results.filter((result) => !result.ok);
  if (failed.length > 0) {
    const report = failed
      .map((result) => `--- ${result.label} output ---\n${result.output.trimEnd()}`)
      .join('\n');
    throw new Error(
      `${failed.length}/${results.length} engine-family smokes failed: ${failed
        .map((result) => result.label)
        .join(', ')}\n${report}`,
    );
  }
}

function runSmokeProcess({ label, tag, command }) {
  return new Promise((resolve) => {
    const startedAtIso = new Date().toISOString();
    const startedAt = performance.now();
    const child = spawn(command[0], command.slice(1), {
      cwd: workdir,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk;
    });
    child.stderr.on('data', (chunk) => {
      output += chunk;
    });
    const settle = (ok, status, signal) =>
      resolve({
        label,
        tag,
        ok,
        status,
        signal,
        output,
        startedAt: startedAtIso,
        elapsedMs: Math.round(performance.now() - startedAt),
      });
    child.on('error', (error) => {
      output += `\nspawn error: ${error.message}`;
      settle(false, null, null);
    });
    child.on('close', (status, signal) => settle(status === 0 && !signal, status, signal));
  });
}

function prefixLines(output, tag) {
  const trimmed = output.replace(/\n+$/, '');
  if (trimmed === '') return `  [${tag}] (no output)\n`;
  return `${trimmed
    .split('\n')
    .map((line) => `  [${tag}] ${line}`)
    .join('\n')}\n`;
}

// Diff-aware default: the engine/DXQ smokes exist for server-behavior
// changes. When the whole prod diff stays inside web-safe prefixes (web app,
// docs, release tooling), the default 'full' tier drops to 'web'. An explicit
// --smoke always wins, and any doubt (no prod revision to diff against, files
// outside the safe set) keeps 'full'. --plan passes changedOverride so the
// classifier can be exercised against arbitrary diff shapes.
function resolveSmokeTier(headRevision, changedOverride = null) {
  if (options.smokeExplicit || options.smoke !== 'full') return options.smoke;
  let changed = changedOverride;
  if (changed === null) {
    const base = release.productionRevision;
    if (!base) return 'full';
    try {
      changed = git(['diff', '--name-only', `${base}..${headRevision}`])
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
    } catch {
      return 'full';
    }
  }
  if (changed.length === 0) return 'full';
  const unsafe = changed.filter((file) => !isWebSafePath(file));
  if (unsafe.length > 0) {
    printList('smoke: full tier kept by non-web-safe paths', unsafe);
    return 'full';
  }
  console.log(
    'smoke: full -> web (prod diff stays in web-safe paths; pass --smoke full to override)',
  );
  return 'web';
}

function isWebSafePath(file) {
  // Carve-out first: scripts/build.mjs + start.mjs live under the web-safe
  // scripts/ prefix but shape the SERVER build/boot (Railway watch paths).
  if (SERVER_SHAPING_SCRIPTS.has(file)) return false;
  return file.endsWith('.md') || WEB_SAFE_PREFIXES.some((prefix) => file.startsWith(prefix));
}

function baseArgs() {
  return options.baseUrl ? ['--base', options.baseUrl] : [];
}

function safeDeployBaseArgs() {
  return [
    ...(options.baseUrl ? ['--base-url', options.baseUrl] : []),
    '--owner',
    release.drainOwner,
  ];
}

// safe-deploy resolves the token itself from the same two sources, so the value
// never crosses this process's argv or output; this only checks it is usable.
// describeDrainToken separates "never stored" from "stored but this process
// cannot read it" — remedies that share nothing. The old message named only the
// first, which on 2026-09-09 sent a session to the Railway dashboard for an
// answer the lookup already had.
function requireUsableDrainToken(liveGames) {
  const token = describeDrainToken();
  if (!token.ok) {
    throw new Error(
      `A drain token is required for this deploy (${
        liveGames === null ? 'active game count unreadable' : `${liveGames} active game(s)`
      }), and it is not usable here (${token.status}). ${token.detail}`,
    );
  }
}

// Read production's live-game count so the release can decide whether a drain
// is actually needed. Returns null (fail-safe -> drain) on any read failure.
async function fetchActiveGameCount() {
  const base = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, '');
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    let body;
    try {
      const response = await fetch(`${base}/api/server-status`, { signal: controller.signal });
      if (!response.ok) return null;
      body = await response.json();
    } finally {
      clearTimeout(timer);
    }
    return typeof body?.activeGames === 'number' ? body.activeGames : null;
  } catch {
    return null;
  }
}

function npmCommand(script, args = []) {
  if (args.length === 0) return ['npm', 'run', script];
  return ['npm', 'run', script, '--', ...args];
}

function runTimed(label, command) {
  const startedAt = new Date().toISOString();
  const begun = performance.now();
  console.log(`# ${label}`);
  console.log(`started_at: ${startedAt}`);
  // Check the command itself: time-command forwards a child's signal to
  // itself, but Node ignores SIGPIPE and can exit zero after printing failed.
  // Completion flags must follow the command's actual exit-status check.
  try {
    run(command);
    const ms = Math.round(performance.now() - begun);
    recordStage({ label, startedAt, ms, ok: true });
    console.log(`${label}: ok in ${formatDuration(ms)}`);
  } catch (error) {
    const ms = Math.round(performance.now() - begun);
    recordStage({ label, startedAt, ms, ok: false });
    console.log(`${label}: failed in ${formatDuration(ms)}`);
    throw error;
  }
}

// An async stage that has its own logging (the CI wait), timed the same way.
async function timedStage(label, work) {
  const startedAt = new Date().toISOString();
  const begun = performance.now();
  try {
    const result = await work();
    recordStage({ label, startedAt, ms: Math.round(performance.now() - begun), ok: true });
    return result;
  } catch (error) {
    recordStage({ label, startedAt, ms: Math.round(performance.now() - begun), ok: false });
    throw error;
  }
}

function recordStage(stage) {
  release.stages.push(stage);
}

// One JSON line per release attempt, passed or failed, so "where does a
// release spend its minutes" is a query (npm run release:profile) rather than
// an afternoon of transcript parsing. Never fails the release: a record that
// cannot be written is a warning.
function writeReleaseRecord({ elapsedMs, outcome, error = null }) {
  if (options.plan || options.gateOnly || options.rehearse) return;
  const logPath = releaseLogPath();
  const record = {
    v: 1,
    source: 'release',
    startedAt: release.startedAtIso,
    endedAt: new Date().toISOString(),
    elapsedMs,
    outcome,
    ...(error ? { error } : {}),
    head: release.headRevision,
    candidateBranch: release.candidateBranch,
    expectedRevision: release.expectedRevision,
    adopted: release.adopted,
    targetRevision: release.targetRevision,
    productionRevisionBefore: release.productionRevision,
    deployRequired: release.deployRequired,
    ciRequired: release.ciRequired,
    ciRunUrl: release.ciRunUrl,
    ciTestedRevision: release.ciTestedRevision,
    ciReruns: release.ciReruns,
    changelogCommit: release.changelogCommit,
    lockWaitMs: release.lockWaitMs,
    gate: release.gate,
    smokeTier: release.smokeTier,
    push: options.push,
    pushCompleted: release.pushCompleted,
    pushedAt: release.pushedAt,
    ...(options.extraShip ? { extraShip: options.extraShip } : {}),
    shipWindow: release.shipWindow,
    drain: release.drainHold,
    stages: release.stages,
    hostname: hostname(),
    cwd: releaseRoot,
  };
  try {
    mkdirSync(path.dirname(logPath), { recursive: true });
    appendFileSync(logPath, `${JSON.stringify(record)}\n`);
    console.log(`release record: ${logPath}`);
  } catch (writeError) {
    console.warn(
      `warn: could not write the release record to ${logPath} (${
        writeError instanceof Error ? writeError.message : String(writeError)
      })`,
    );
  }
}

function printRehearsalSummary(error = null) {
  console.log('# rehearsal stage summary');
  for (const stage of release.stages) {
    console.log(`${stage.label}: ${stage.ok ? 'ok' : 'failed'} (${formatDuration(stage.ms)})`);
  }
  console.log(
    error ? `rehearsal: failed (${error.message})` : 'rehearsal: ok; stopped before remote writes',
  );
}

function releaseLogPath() {
  return (
    process.env.MISTBOARD_RELEASE_LOG ||
    path.join(homedir(), '.local', 'share', 'mistboard', 'releases.jsonl')
  );
}

// The ship window (scripts/lib/ship-window.mjs): a --push that deploys is
// refused while the last production push is younger than --ship-window-hours
// (default 2), unless --extra-ship "<reason>" names the production bug it
// fixes; the reason lands in this run's release record. A refusal exits 3
// before anything is written (onRefuse 'exit'); the post-plan backstop throws
// instead, because by then a --changelog commit may exist and the failure
// path has to report it.
function enforceShipWindow(when, { force = false, onRefuse = 'exit' } = {}) {
  // Re-read the remote each check: main may have moved while the lock queued.
  remoteTipCache = undefined;
  if (!force && !shipWindowApplies()) return;
  const verdict = readShipWindow();
  release.shipWindow = {
    decision: verdict.decision,
    checked: when,
    windowHours: verdict.windowHours,
    lastPushAt: verdict.last ? new Date(verdict.last.at).toISOString() : null,
    lastPushSource: verdict.last?.source ?? null,
    lastPushCwd: verdict.last?.cwd ?? null,
    opensAt: verdict.opensAt === null ? null : new Date(verdict.opensAt).toISOString(),
  };
  printShipWindow(verdict);
  if (verdict.decision === 'allow') return;
  if (verdict.decision === 'bypass') {
    console.log(`ship window: bypassed by --extra-ship (${options.extraShip}); logged`);
    return;
  }
  const message =
    `release refused ${when}: production was pushed less than ${verdict.windowHours}h ago. ` +
    'Park this work (commit it on its branch) and batch it into the next ship, or pass ' +
    '--extra-ship "<reason>" when it fixes a production bug.';
  if (onRefuse === 'throw') {
    throw new Error(
      `${message}${
        release.changelogCommit
          ? ` The changelog commit ${shortRevision(release.changelogCommit)} stays on this branch; ` +
            're-run later without --changelog.'
          : ''
      }`,
    );
  }
  console.error(message);
  process.exit(3);
}

function printShipWindow(verdict) {
  const parked = verdict.decision === 'allow' ? [] : readParkedWork();
  for (const line of describeShipWindow(verdict, { now: Date.now(), parked })) {
    console.log(line);
  }
}

// Whether this --push deploys, estimated before the lock from what the branch
// adds over the remote main (the exact plan against production runs later,
// after the catch-up merge; the backstop above covers a disagreement). An
// estimate that cannot be made assumes a deploy.
function shipWindowApplies() {
  if (shipDeployEstimate === null) {
    try {
      const tip = readRemoteTip()?.revision;
      const head = git(['rev-parse', '--verify', options.head]);
      const base = tip ? git(['merge-base', tip, head]) : null;
      if (base && revisionMatches(base, head)) {
        shipDeployEstimate = {
          deployRequired: false,
          reason: 'head is already on the remote main',
        };
      } else {
        const args = ['node', 'scripts/prod-smoke-plan.mjs', '--head', head];
        if (base) args.push('--base', base);
        const plan = parsePlan(runCapture('ship-window deploy estimate', args, { quiet: true }));
        shipDeployEstimate = { deployRequired: plan.deployRequired, reason: plan.reason };
      }
    } catch (error) {
      shipDeployEstimate = {
        deployRequired: true,
        reason: `estimate failed, assuming a deploy (${firstLine(
          error instanceof Error ? error.message : String(error),
        )})`,
      };
    }
    if (!shipDeployEstimate.deployRequired) {
      console.log(`ship window: not guarded (no deploy expected: ${shipDeployEstimate.reason})`);
    }
  }
  return shipDeployEstimate.deployRequired;
}

function readShipWindow() {
  let text = '';
  try {
    text = readFileSync(releaseLogPath(), 'utf8');
  } catch {}
  return evaluateShipWindow({
    now: Date.now(),
    last: lastProdPush({
      records: parseReleaseLog(text),
      tip: readRemoteTip(),
      containsRevision: (head, tip) => {
        // readRemoteTip already fetched main. A definite non-ancestor proves
        // an old false-success record never landed; unknown keeps the guard.
        const result = spawnSync('git', ['merge-base', '--is-ancestor', head, tip], {
          cwd: workdir,
          stdio: 'ignore',
        });
        return result.status === 0 ? true : result.status === 1 ? false : null;
      },
    }),
    windowHours: options.shipWindowHours,
    extraShip: options.extraShip,
  });
}

// The remote main's tip and its committer date, the signal for a push from
// outside this script. Cached for the run's pre-push checks (remoteTipCache);
// null (with a warning) when the remote cannot be read, leaving the log as the
// only source.
function readRemoteTip() {
  if (remoteTipCache !== undefined) return remoteTipCache;
  try {
    const revision = readRemoteTargetRevision();
    if (!revision) {
      remoteTipCache = null;
      return null;
    }
    git(['fetch', '--quiet', options.remote, `refs/heads/${options.targetBranch}`]);
    const committedAt = Date.parse(git(['log', '-1', '--format=%cI', revision]));
    remoteTipCache = { revision, committedAt };
  } catch (error) {
    console.warn(
      `warn: ship window could not read ${options.remote}/${options.targetBranch} (${firstLine(
        error instanceof Error ? error.message : String(error),
      )}); judging from the release log alone`,
    );
    remoteTipCache = null;
  }
  return remoteTipCache;
}

function enforceAgentBranchAccounting() {
  assertAgentBranchesAccountedFor({
    root: workdir,
    head: options.head,
    base: `${options.remote}/${options.targetBranch}`,
  });
}

function printEnginePin() {
  try {
    const pin = readFileSync(path.join(workdir, 'engine.ref'), 'utf8').split(/\r?\n/, 1)[0].trim();
    console.log(formatEnginePin(pin, readEngineHead()));
  } catch {
    console.log('engine_pin: unknown (could not read engine.ref)');
  }
}

// The ship-window reminder uses the same branch inventory as the release gate.
function readParkedWork() {
  try {
    const base = readRemoteTip()?.revision ?? `${options.remote}/${options.targetBranch}`;
    return readUnshippedAgentBranches({ root: workdir, head: options.head, base });
  } catch {
    return [];
  }
}

// Once the push lands the branch reads as merged, and a merged task worktree
// is fair game for a sweep: on 2026-09-03 one was removed between the
// revision wait and the smokes, and the smoke spawn died on a cwd that no
// longer existed, with the release already on production. Nothing after the
// push needs THIS checkout (the CI wait reads the remote, the revision wait
// and the smokes read production), only the repo's scripts and the network,
// so the rest of the release runs from the control worktree, which holds the
// shared .git directory and cannot be swept.
//
// "The repo's scripts" means the RELEASE's scripts: the smokes are read from
// the checkout they run in, so a release that adds one (a new variant's PvE
// smoke, 2026-09-16) fails its own gate if the control worktree is behind.
// The control worktree is fast-forwarded to the pushed revision first; when it
// cannot be (another session's dirty tree, a different branch checked out),
// the release stays in its own checkout and says so, trading the rarer sweep
// hazard for a gate that tests what was shipped.
function enterPostPushWorkdir() {
  let primary;
  try {
    primary = primaryWorktreeRoot(releaseRoot);
  } catch (error) {
    console.log(`warn: could not resolve the control worktree (${error.message}); staying put`);
    return;
  }
  if (path.resolve(primary) === path.resolve(releaseRoot)) return;
  const reason = bringControlWorktreeTo(primary, release.headRevision);
  if (reason) {
    console.log(
      `warn: control worktree ${primary} is not at the release revision (${reason}); post-push steps stay in ${releaseRoot}, do not sweep it until the release ends`,
    );
    return;
  }
  workdir = primary;
  controlWorktree = primary;
  console.log(
    `post-push steps run from ${primary}: this task worktree reads as merged now and may be swept`,
  );
}

/**
 * Fast-forward the control worktree to `revision`. Returns null when it is
 * there (already, or after the merge), otherwise a short reason it was left
 * alone. Never touches a tree with tracked modifications or one that is not
 * on the target branch: those belong to another session.
 */
function bringControlWorktreeTo(primary, revision) {
  const gitAt = (args) =>
    spawnSync('git', ['-C', primary, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  const head = gitAt(['rev-parse', '--verify', 'HEAD']);
  if (head.status !== 0) return 'HEAD unreadable';
  if (head.stdout.trim() === revision) return null;
  const branch = gitAt(['rev-parse', '--abbrev-ref', 'HEAD']);
  if (branch.status !== 0 || branch.stdout.trim() !== options.targetBranch) {
    return `on ${branch.stdout.trim() || '?'}, not ${options.targetBranch}`;
  }
  const dirty = gitAt(['status', '--porcelain', '--untracked-files=no']);
  if (dirty.status !== 0) return 'status unreadable';
  if (dirty.stdout.trim() !== '') return 'tracked files modified';
  const merge = gitAt(['merge', '--ff-only', revision]);
  if (merge.status !== 0)
    return `fast-forward refused: ${(merge.stderr || '').trim().split('\n')[0]}`;
  console.log(`control worktree ${primary} fast-forwarded to ${revision.slice(0, 8)}`);
  return null;
}

function run(command) {
  console.log(`\n$ ${quoteCommand(command)}`);
  const result = spawnSync(command[0], command.slice(1), { cwd: workdir, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.signal) throw new Error(`${command[0]} exited with signal ${result.signal}`);
  if (result.status !== 0) {
    throw Object.assign(new Error(`${command[0]} exited with ${result.status}`), {
      exitCode: result.status ?? 1,
    });
  }
}

// The megaphone, after the deploy is proven: announce-tweet.mjs reads the
// LIVE /feed.xml and posts each entry the ledger has not seen, so a release
// that adds a News entry tweets it here (mistboard#433). Only when a deploy
// happened (a no-deploy release changes no feed) and the release machine has
// the credentials file; a failed post is a warning and the release stays ok,
// since the site is already up and the post can be retried by hand.
//
// OFF BY DEFAULT since 2026-09-22 (Brian): the account is not launched, and a
// post that mirrors the feed entry verbatim is not the post we want to launch
// with. The channel wants its own shape first: images, and a human approval
// step before anything goes out. Until that exists a release says so and
// posts nothing, the ledger is left alone, and `npm run news:tweet -- --post`
// still sends by hand. Set MISTBOARD_ANNOUNCE_TWEET=1 to re-arm the release
// leg; delete this gate when the approval flow lands.
function announceNews({ deployRequired }) {
  if (process.env.MISTBOARD_ANNOUNCE_TWEET !== '1') {
    console.log(
      'skip: news tweet (the X leg is off until the channel has its own format and an approval step; MISTBOARD_ANNOUNCE_TWEET=1 re-arms it, or run `npm run news:tweet -- --post` by hand)',
    );
    return;
  }
  if (!deployRequired) {
    console.log('skip: news tweet (no deploy)');
    return;
  }
  if (!existsSync(path.join(homedir(), '.config', 'mistboard', 'x.env'))) {
    console.log('skip: news tweet (no ~/.config/mistboard/x.env on this machine)');
    return;
  }
  const command = ['node', 'scripts/announce-tweet.mjs', '--post', '--max', '3'];
  console.log(`\n$ ${quoteCommand(command)}`);
  const result = spawnSync(command[0], command.slice(1), { cwd: workdir, stdio: 'inherit' });
  if (result.status !== 0) {
    console.error(
      'warning: news tweet failed; the release is live, run `npm run news:tweet -- --post` by hand',
    );
  }
}

// Tell Bing which sitemap URLs changed, across pages, studies, players and
// broadcasts. The local state compares lastmod and refreshes undated URLs
// after 30 days; unavailable state seeds without a backlog submission.
// A failed batch stays pending for the next release. Failure is a warning:
// the pages are live either way.
function submitIndexNow({ deployRequired }) {
  if (!deployRequired) {
    console.log('skip: indexnow (no deploy)');
    return;
  }
  const command = ['node', 'scripts/indexnow-submit.mjs', '--changed'];
  console.log(`\n$ ${quoteCommand(command)}`);
  const result = spawnSync(command[0], command.slice(1), { cwd: workdir, stdio: 'inherit' });
  if (result.status !== 0) {
    console.error('warning: indexnow submission failed; re-run `npm run indexnow -- --changed`');
  }
}

// Cloudflare holds the logged-out homepage HTML at its edge (#1336), and that
// copy names the previous build's assets until it expires. Purge it once
// production serves the new revision, before the smokes read the page. A
// failure is a warning naming the by-hand step; the release is already live.
async function purgeHomepageEdgeCache() {
  const { ok, message } = await purgeEdgeCache({ token: resolvePurgeToken() });
  (ok ? console.log : console.error)(message);
}

// brianhliou.com's home page lists our newest articles from /feed.xml at its
// build, so every deploying release asks Vercel to rebuild it. Every deploy,
// not only one that adds an article: a dated article reaches the feed at the
// first ship after its 09:00, which no diff names, and a rebuild that finds
// nothing new costs one Jekyll build. A failure is a warning.
async function rebuildBlog({ deployRequired }) {
  if (!deployRequired) {
    console.log('skip: brianhliou.com rebuild (no deploy)');
    return;
  }
  const { ok, message } = await triggerBlogDeployHook({ hookUrl: resolveBlogDeployHook() });
  (ok || message.startsWith('skip:') ? console.log : console.error)(message);
}

// A committed drain shows every player "Server restarting now" until the
// server restarts, the drain is cancelled, or its window lapses. A release that
// fails after the push may never get that restart (hosted CI red, or the
// revision wait gave up), so it cancels its own drain on those paths too, not
// only before the push (2026-10-16 21:46Z: the banner stayed up 11 minutes).
async function cancelDrainAfterFailure() {
  const productionRevision =
    release.drainStarted && release.pushCompleted ? await fetchProductionRevision() : null;
  const action = postFailureDrainAction({
    drainStarted: release.drainStarted,
    drainCommitted: release.drainCommitted,
    pushCompleted: release.pushCompleted,
    productionRevision,
    expectedRevision: release.expectedRevision,
  });
  if (action === 'none') return;
  if (action === 'none-deployed') {
    console.error('production already serves the pushed revision; its restart ended the drain');
    return;
  }
  console.error(
    action === 'cancel-before-push'
      ? 'release stopped before push completed; cancelling production drain'
      : 'release failed after the push without seeing the deploy land; cancelling production ' +
          'drain so the restart banner clears (a deploy that lands later still pauses and resumes rooms)',
  );
  const command = ['node', 'scripts/safe-deploy.mjs', '--cancel', '--yes', ...safeDeployBaseArgs()];
  const result = spawnSync(command[0], command.slice(1), { cwd: workdir, stdio: 'inherit' });
  if (result.status !== 0) {
    console.error('warning: automatic drain cancellation failed; cancel /admin/drain manually');
  }
}

// Production's build revision, or null when it cannot be read.
async function fetchProductionRevision() {
  const base = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, '');
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(`${base}/api/server-status`, { signal: controller.signal });
      if (!response.ok) return null;
      const body = await response.json();
      return typeof body?.build?.revision === 'string' ? body.build.revision : null;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

// How long this release kept players from starting games, printed at the end
// of every run that drained and kept in the release record.
function reportDrainHold() {
  const stage = release.stages.find((entry) => entry.label === 'production drain');
  if (!stage) return;
  let result = null;
  try {
    if (existsSync(release.drainResultFile)) {
      result = JSON.parse(readFileSync(release.drainResultFile, 'utf8'));
      rmSync(release.drainResultFile, { force: true });
    }
  } catch {
    result = null;
  }
  const hold = heldSummary({
    drainStageMs: stage.ms,
    commitWaitMs: result?.commitWaitMs,
    refusedCreates: result?.refusedCreates,
  });
  release.drainHold = {
    mode: 'hold',
    heldMs: hold.heldMs,
    commitWaitMs: result?.commitWaitMs ?? null,
    refusedCreates: hold.refusedCreates,
  };
  for (const line of formatHeldLines(hold)) {
    if (line.startsWith('WARN')) console.warn(line);
    else console.log(line);
  }
}

function runCapture(label, command, { quiet = false } = {}) {
  if (!quiet) console.log(`\n$ ${quoteCommand(command)}`);
  const result = spawnSync(command[0], command.slice(1), {
    cwd: workdir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error) throw result.error;
  if (result.signal) throw new Error(`${label} exited with signal ${result.signal}`);
  if (result.status !== 0) {
    const detail = [result.stdout, result.stderr].filter(Boolean).join('\n').trim();
    throw new Error(`${label} failed with exit ${result.status}${detail ? `\n${detail}` : ''}`);
  }
  if (result.stderr && !quiet) process.stderr.write(result.stderr);
  return result.stdout;
}

function git(args) {
  return runCapture('git', ['git', ...args], { quiet: true }).trim();
}

function readRemoteTargetRevision() {
  const output = git(['ls-remote', options.remote, `refs/heads/${options.targetBranch}`]);
  const [revision] = output.split(/\s+/);
  return revision || null;
}

function matchesPathPattern(file, pattern) {
  const normalized = normalizePath(pattern);
  if (normalized.endsWith('/**')) {
    const prefix = normalized.slice(0, -'/**'.length);
    return file === prefix || file.startsWith(`${prefix}/`);
  }
  if (!normalized.includes('*')) return file === normalized;
  return globToRegex(normalized).test(file);
}

function globToRegex(pattern) {
  let source = '';
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char !== '*') {
      source += escapeRegex(char);
      continue;
    }

    if (pattern[index + 1] === '*') {
      if (pattern[index + 2] === '/') {
        source += '(?:.*/)?';
        index += 2;
      } else {
        source += '.*';
        index += 1;
      }
    } else {
      source += '[^/]*';
    }
  }
  return new RegExp(`^${source}$`);
}

function revisionMatches(left, right) {
  return left === right || left.startsWith(right) || right.startsWith(left);
}

function shortRevision(revision) {
  return revision.slice(0, 12);
}

function firstLine(output) {
  return (output || '').trim().split('\n')[0] || 'no output';
}

function printList(label, values) {
  if (values.length === 0) return;
  console.log(`${label}:`);
  for (const value of values.slice(0, 30)) console.log(`  ${value}`);
  if (values.length > 30) console.log(`  ... ${values.length - 30} more`);
}

function normalizePath(file) {
  return file
    .replaceAll('\\', '/')
    .replace(/^\.?\//, '')
    .trim();
}

function unique(values) {
  return Array.from(new Set(values.filter(Boolean))).sort();
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function quoteCommand(command) {
  return command.map((part) => (part.includes(' ') ? JSON.stringify(part) : part)).join(' ');
}

function formatDuration(ms) {
  if (ms < 1_000) return `${ms}ms`;
  const seconds = ms / 1_000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = Math.round(seconds % 60);
  return `${minutes}m ${remainingSeconds}s`;
}

function requiredValue(args, index, flag) {
  const value = args[index];
  if (!value || value.startsWith('--')) throw new Error(`${flag} requires a value`);
  return value;
}

function parsePositiveInteger(value, flag) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${flag} must be a positive integer`);
  }
  return parsed;
}

function printHelp() {
  console.log(`Usage:
  npm run release:prod -- --push
  npm run release:prod -- --gate-only
  npm run release:prod -- --push --smoke lite
  npm run release:prod -- --push --changelog "Playing: Flip board in a live game"
  npm run release:prod -- --rehearse --changelog-file /tmp/release-lines.txt
  node scripts/release-prod.mjs --dry-run --changelog "Fixed: ..." --plan-file CHANGELOG.md
  npm run release:prod -- --skip-local-ci --smoke web
  node scripts/release-prod.mjs --plan
  node scripts/release-prod.mjs --plan-base <rev> [--head <rev>]
  node scripts/release-prod.mjs --plan-file apps/web/src/main.ts --plan-file scripts/build.mjs

Order:
  agent branch accounting -> ship window -> release lock -> ship window again -> merge in origin/main if HEAD lacks it -> require prior green batch CI -> --changelog commit -> local ci:quick -> --extra-ship candidate when not reused -> start pending drain -> exact candidate hosted CI when not reused -> drain to zero and announce restart -> fast-forward main -> production revision wait when deploying -> smoke

Batch preparation:
  npm run batch:ci -- <worktree> pushes the clean batch HEAD and waits for CI.
  --push requires that green batch tree before creating its changelog commit.
  --extra-ship bypasses only this precondition; candidate CI still must pass.
  Listed flaky tests get at most one failed-job re-run, recorded in ciReruns.
  A completed green run can cover the same HEAD or its direct parent when
  only CHANGELOG.md differs. Identical trees under other SHAs can also reuse CI.
  All other tree changes require another batch:ci run before release.

Branch accounting:
  Local agent/* work outside both --head and origin/main must be merged or
  parked: npm run branch:park -- <branch> "<reason>". agent/ship-* is exempt;
  branches contained in another agent/ship-* tip are listed as in that batch.
  Marks are local git config, shared across worktrees. branch:unpark removes a
  mark; branch:parked lists reasons and dates. Dry runs refuse with exit 1 too.

Options:
  --push                   Push --head to release/<sha>, wait for green hosted
                           CI, then fast-forward origin/main to that exact SHA.
                           Drain during CI only when games are live (token:
                           MISTBOARD_DRAIN_TOKEN, else the keychain); an empty
                           pool deploys token-free. Without this, assume it is
                           already pushed.
  --head <ref>             Commit/ref to release, default HEAD.
  --rehearse              Run pre-push validation, ship-window checks, deploy/CI
                           planning, local gate and local production smokes.
                           Holds the release lock until exit. Tests proposed
                           changelog lines, then restores the file; no commit,
                           push, drain, hosted CI wait or release log entry.
                           If main moved, merge it first; HEAD stays unchanged.
                           Incompatible with --push, plan, --gate-only and
                           either skip flag. Gate reuse and --full-ci apply.
  --changelog "<Heading>: <line>"
                           Add a CHANGELOG.md line for HEAD (repeatable): under
                           the current ## YYYY-MM and ### <Heading> (created
                           in canonical order if missing), ending in HEAD's
                           commit link, committed on top as
                           "docs(changelog): link <summary> to its landed
                           commit" so the same push carries it. Headings:
                           Playing, Learning and puzzles, Watching and review,
                           Community, Site, Removed, Fixed, Technical. No em
                           dashes, no trailing period, no link of your own.
                           Runs the changelog grammar test before committing.
                           Needs --push, --rehearse, or --dry-run to preview.
                           Retrying a changelog HEAD requires exactly its added
                           lines (any order); differing lines print a diff.
  --changelog-file <path>  Read one "<Heading>: <line>" per nonblank line using
                           the same validation as --changelog. Repeatable and
                           combinable with --changelog; expanded in flag order.
  --changelog-summary <t>  The <summary> in that commit message. Default: HEAD's
                           subject without its type(scope): prefix.
  --extra-ship "<reason>"  Bypass the ship window for a production bug. The
                           reason is required and lands in this run's line of
                           ~/.local/share/mistboard/releases.jsonl (extraShip).
  --ship-window-hours <n>  The ship window, default ${DEFAULT_SHIP_WINDOW_HOURS}: a --push that
                           deploys is refused (exit 3, before the lock, the
                           catch-up merge or the --changelog commit) while the
                           last production push is younger than this. The last
                           push is read from the release log (a push that
                           succeeded counts even if the release then failed)
                           and from the remote tip's committer date when no
                           logged release pushed it. The refusal lists the
                           parked agent/* branches to batch into the next ship.
                           --dry-run prints what the guard would decide.
  --lock-timeout-ms <ms>   How long --push/--rehearse queues behind another release on
                           this machine before failing, default ${DEFAULT_LOCK_TIMEOUT_MS}.
                           Lock file: ~/.local/share/mistboard/release.lock
                           (MISTBOARD_RELEASE_LOCK overrides); a dead holder's
                           lock is taken over.
  --plan, --dry-run        Dry run: print the deploy plan, hosted CI plan, and
                           resolved smoke tier, then exit. No ci, push, or smoke.
                           With --changelog, also prints the lines it would
                           insert and the commit message.
  --plan-base <rev>        Plan mode with the tier/CI diff taken from <rev>..head
                           instead of the live production revision. Implies --plan.
  --plan-file <path>       Plan mode with an injected changed-file list (repeat
                           the flag per file). Implies --plan.
  --target-branch <name>   Production branch to push/wait, default ${DEFAULT_TARGET_BRANCH}.
  --remote <name>          Git remote for --push, default ${DEFAULT_REMOTE}.
  --smoke <tier>           Smoke tier: full, web, lite, none. Default ${DEFAULT_SMOKE}.
  --skip-local-ci          Do not run the local gate before push.
  --full-ci                Force ci:quick as the local gate, whatever changed.
  --no-gate-reuse          Run every selected gate stage, ignoring saved green results.
  --gate-only              Run the same full local gate as --push --full-ci,
                           including persistence when the diff requires it.
                           Uses local origin/main..HEAD (honors --remote,
                           --target-branch and --head); update the local ref
                           before assembling the batch. Includes uncommitted
                           and untracked paths when selecting persistence.
                           No lock, changelog, network planning, release record,
                           drain, push, hosted CI wait or production smoke.
  --skip-ci-wait           Skip hosted CI in verification mode; forbidden with --push.
  --drain-hold             Fallback: hold new games during the release (the old
                           drain) and restart only once live games finish or
                           the window lapses. By default a release with live
                           games holds nothing: it sends connected players a
                           ${RESTART_NOTICE_MS / 60_000}-minute restart notice just before the push, and
                           shutdown pauses every live room for the new build to
                           resume.
  --ci-workflow <file>     GitHub CI workflow to wait for, default ${DEFAULT_CI_WORKFLOW}.
  --base <url>             Production base URL, default ${DEFAULT_BASE_URL}.
  --timeout-ms <ms>        Timeout for hosted CI and revision wait, default ${DEFAULT_TIMEOUT_MS}.

Use --push instead of a standalone git push when you want this command to own
the release order. A deploying push requires a drain token only when production
is serving live games (it sends a restart notice and lets shutdown pause the
games for the new build to resume; with --drain-hold it drains them first and
stops if they do not finish inside the drain window); with an empty pool the
deploy runs token-free. The
drain is a restart notice unless --drain-hold is passed. The
token is read from MISTBOARD_DRAIN_TOKEN, or from the macOS keychain when that
is unset, so an unattended release never needs it typed into a shell.
For docs-only or other non-deploy commits, the planner skips
the exact-revision wait because production is not expected to serve that SHA,
but every --push still requires green candidate CI. Hooks remain enabled; the
main pre-push hook recognizes the exact SHA verified by hosted CI, so it does
not repeat the local gate while production is drained. Failed or timed-out CI
leaves main untouched and cancels the pending drain. Candidate refs are retained
for inspection. If main moves during candidate CI, re-run to test a fresh tree.

In verification mode (without --push), if another session pushes to main during
the hosted CI wait, ci.yml cancels the
run for the pushed commit. When the new tip contains that commit and has a run
of its own, the release adopts the tip whatever its own run was doing: it waits
for the tip's run instead, expects production to serve the tip (unless the
newer commits match no Railway watch pattern, when production keeps serving the
pushed commit), and runs the smokes against that, all inside the original
--timeout-ms (adoption can repeat; the summary names the chain). A job of the
pushed commit's own that failed still fails the release, and so does a tip
that does not contain the pushed commit, since no run covers what was pushed.`);
}
