import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { getBuildInfo } from '../build-info.js';
import { missingEngineBinaries } from '../engine-boot-check.js';
import {
  type MistboardReadoutTrigger,
  renderMistboardReadoutMarkdown,
} from '../mistboard-readout.js';
import {
  authorizeGithubReadoutBearer,
  type MistboardReadoutTokenVerifier,
  verifyGithubReadoutToken,
} from '../mistboard-readout-oidc.js';
import * as persistence from '../persistence.js';
import {
  generateMistboardReadout,
  latestMistboardReadout,
  listMistboardReadoutSummaries,
  mistboardReadoutById,
  resolveAutoReadoutTrigger,
} from '../persistence-mistboard-readout.js';
import { sendReadoutEmail } from '../readout-email.js';
import { buildReadoutSummary } from '../readout-email-render.js';
import { defaultXiangqiBroadcastFetch } from '../xiangqi-broadcast-fetch.js';
import { type HttpApiContext, isHttpAdminSession, readJsonBody, writeJson } from './lib.js';

export type ReadoutRouteDependencies = {
  verifyToken: MistboardReadoutTokenVerifier;
  generate: typeof generateMistboardReadout;
  latest: typeof latestMistboardReadout;
  list: typeof listMistboardReadoutSummaries;
  email: typeof sendReadoutEmail;
  // What `auto` resolves to: the weekly while the last completed Monday week
  // has none stored, else the daily.
  autoTrigger: (now: Date) => Promise<'weekly' | 'daily'>;
  now: () => Date;
  // The serving box's own engine probes; the readout runs in this process, so
  // it sees exactly what a player's room would.
  missingEngines: typeof missingEngineBinaries;
};

const defaultDependencies: ReadoutRouteDependencies = {
  verifyToken: verifyGithubReadoutToken,
  generate: generateMistboardReadout,
  latest: latestMistboardReadout,
  list: listMistboardReadoutSummaries,
  email: sendReadoutEmail,
  autoTrigger: (now) => resolveAutoReadoutTrigger(now),
  now: () => new Date(),
  missingEngines: missingEngineBinaries,
};

const READOUT_JOB_STATUS_PATH = '/api/admin/readouts/generate/status';

const READOUT_PATHS = [
  '/api/admin/readouts/generate',
  READOUT_JOB_STATUS_PATH,
  '/api/admin/readouts/latest',
  '/api/admin/readouts/history',
  '/api/admin/readouts/snapshot',
] as const;

// The field is optional on the report: a context without the census (tests,
// older snapshots) leaves it out rather than reporting a peak of zero.
function broadcastViewersRuntime(ctx: HttpApiContext): { broadcastViewersPeak?: number } {
  const stats = ctx.broadcastViewers?.();
  return stats ? { broadcastViewersPeak: stats.peakToday } : {};
}

type ReadoutGenerateRequest = { trigger: MistboardReadoutTrigger; dryRun: boolean; now: Date };

async function parseGenerateRequest(
  body: Record<string, unknown>,
  deps: ReadoutRouteDependencies,
): Promise<ReadoutGenerateRequest | { error: 'invalid_trigger' | 'invalid_dry_run' }> {
  const now = deps.now();
  const trigger =
    body.trigger === undefined || body.trigger === 'auto'
      ? await deps.autoTrigger(now)
      : parseTrigger(body.trigger);
  if (!trigger) return { error: 'invalid_trigger' };
  if (body.dryRun !== undefined && typeof body.dryRun !== 'boolean') {
    return { error: 'invalid_dry_run' };
  }
  return { trigger, dryRun: body.dryRun === true, now };
}

/** The whole readout in one response. Kept for callers that can wait; the
 *  scheduled workflow sends `async: true` and polls instead (#1455). */
export async function readoutGenerateForApi(
  ctx: HttpApiContext,
  body: Record<string, unknown>,
  deps: ReadoutRouteDependencies = defaultDependencies,
): Promise<{ status: number; payload: Record<string, unknown> }> {
  const request = await parseGenerateRequest(body, deps);
  if ('error' in request) return { status: 400, payload: { error: request.error } };
  return { status: 200, payload: await runReadoutGeneration(ctx, request, deps) };
}

async function runReadoutGeneration(
  ctx: HttpApiContext,
  { trigger, dryRun, now }: ReadoutGenerateRequest,
  deps: ReadoutRouteDependencies,
): Promise<Record<string, unknown>> {
  const result = await deps.generate({
    trigger,
    now,
    dryRun,
    dpxqIndexFetch: defaultXiangqiBroadcastFetch,
    runtime: {
      revision: getBuildInfo().revision,
      activeGames: ctx.activeGameCount?.() ?? 0,
      databaseRequired: ctx.databaseRequired,
      persistence: persistence.isInitialized() ? 'enabled' : 'disabled',
      persistenceErrors: ctx.persistenceHealth?.() ?? { count1m: 0, lastAt: null },
      ...broadcastViewersRuntime(ctx),
      missingEngines: deps.missingEngines(),
    },
  });
  // Fire and forget, like the engine alerts: a mail provider having a bad day
  // must not fail the readout that is already stored.
  const emailed = await deps
    .email({
      report: result.report,
      reused: result.reused,
      previousAlertKey: result.previousAlertKey,
      dryRun,
    })
    .catch(() => ({ send: false, reason: 'delivery-failed' as const }));
  return {
    report: result.report,
    markdown: renderMistboardReadoutMarkdown(result.report),
    reused: result.reused,
    emailed: emailed.send,
    // Unlike the legacy emailed flag, this explicit contract is only set
    // after the provider accepts the message. Older servers omit it, so the
    // workflow keeps its GitHub fallback during a rolling deployment.
    emailDelivery: { accepted: emailed.send, reason: emailed.reason },
  };
}

// Background generation (#1455). A full readout takes a minute or more, and
// Cloudflare drops an origin response after about 100 s (HTTP 524), so the
// workflow asks for a job, gets 202 at once and polls the status path.
//
// Jobs live in this process only: the web service is one instance and the run
// is daily. A restart mid-run loses the job (its poll gets 404) and rolls back
// the snapshot transaction, so nothing half-written is left; the workflow then
// asks once more. Two snapshots for one trigger and day are prevented twice:
// here a second ask while one is running joins it, and in the database the
// generation lock plus the snapshot key turn any later ask into a reuse.
type ReadoutJob = {
  id: string;
  key: string;
  trigger: MistboardReadoutTrigger;
  dryRun: boolean;
  status: 'running' | 'done' | 'failed';
  startedAt: Date;
  finishedAt: Date | null;
  result: Record<string, unknown> | null;
  /** Settles when the job does; never rejects. */
  settled: Promise<void>;
};

export type ReadoutJobRegistry = Map<string, ReadoutJob>;

export function createReadoutJobRegistry(): ReadoutJobRegistry {
  return new Map();
}

const readoutJobs = createReadoutJobRegistry();
const FINISHED_JOB_RETENTION_MS = 6 * 60 * 60 * 1000;

function readoutJobView(job: ReadoutJob): Record<string, unknown> {
  return {
    jobId: job.id,
    status: job.status,
    trigger: job.trigger,
    dryRun: job.dryRun,
    startedAt: job.startedAt.toISOString(),
    finishedAt: job.finishedAt?.toISOString() ?? null,
    ...(job.status === 'done' ? job.result : {}),
    ...(job.status === 'failed' ? { error: 'readout_generation_failed' } : {}),
  };
}

export async function startReadoutJob(
  ctx: HttpApiContext,
  body: Record<string, unknown>,
  deps: ReadoutRouteDependencies = defaultDependencies,
  registry: ReadoutJobRegistry = readoutJobs,
): Promise<{ status: number; payload: Record<string, unknown>; settled?: Promise<void> }> {
  const request = await parseGenerateRequest(body, deps);
  if ('error' in request) return { status: 400, payload: { error: request.error } };
  for (const [id, job] of registry) {
    if (
      job.finishedAt &&
      request.now.getTime() - job.finishedAt.getTime() > FINISHED_JOB_RETENTION_MS
    )
      registry.delete(id);
  }
  const key = `${request.trigger}:${request.dryRun ? 'dry-run' : 'store'}`;
  const running = [...registry.values()].find((job) => job.key === key && job.status === 'running');
  if (running) {
    return {
      status: 202,
      payload: { ...readoutJobView(running), joined: true },
      settled: running.settled,
    };
  }
  const job: ReadoutJob = {
    id: `readout_job_${randomUUID()}`,
    key,
    trigger: request.trigger,
    dryRun: request.dryRun,
    status: 'running',
    startedAt: request.now,
    finishedAt: null,
    result: null,
    settled: Promise.resolve(),
  };
  registry.set(job.id, job);
  job.settled = runReadoutGeneration(ctx, request, deps).then(
    (result) => {
      job.status = 'done';
      job.result = result;
      job.finishedAt = deps.now();
    },
    (error: unknown) => {
      job.status = 'failed';
      job.finishedAt = deps.now();
      console.warn(
        `[readout] background generation ${job.id} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    },
  );
  return { status: 202, payload: { ...readoutJobView(job), joined: false }, settled: job.settled };
}

export function readoutJobStatusForApi(
  id: string,
  registry: ReadoutJobRegistry = readoutJobs,
): { status: number; payload: Record<string, unknown> } {
  const job = registry.get(id);
  if (!job) return { status: 404, payload: { error: 'job_not_found' } };
  return { status: 200, payload: readoutJobView(job) };
}

export async function tryHandle(
  ctx: HttpApiContext,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  parsedUrl: URL,
): Promise<boolean> {
  if (!(READOUT_PATHS as readonly string[]).includes(pathname)) return false;

  const method = pathname.endsWith('/generate') ? 'POST' : 'GET';
  if ((request.method ?? 'GET') !== method) {
    writeJson(
      response,
      405,
      { error: 'method_not_allowed' },
      { allow: method, 'cache-control': 'no-store' },
    );
    return true;
  }
  // Generation stays workflow-only: it writes a snapshot and can send mail, so
  // the OIDC identity of the scheduled run is the only thing that may ask for
  // one. Reads also accept an admin session, which is what the /readouts page
  // authenticates with.
  const authorized =
    (await authorizeGithubReadoutBearer(
      request.headers.authorization,
      defaultDependencies.verifyToken,
    )) ||
    (method === 'GET' && (await isHttpAdminSession(request)));
  if (!authorized) {
    writeJson(response, 401, { error: 'unauthorized' }, { 'cache-control': 'no-store' });
    return true;
  }
  if (!persistence.isInitialized()) {
    writeJson(response, 503, { error: 'persistence_disabled' }, { 'cache-control': 'no-store' });
    return true;
  }

  const triggerParam = parsedUrl.searchParams.get('trigger');
  const trigger =
    triggerParam === null
      ? undefined
      : triggerParam === 'weekly' || triggerParam === 'daily' || triggerParam === 'manual'
        ? triggerParam
        : null;
  if (trigger === null) {
    writeJson(response, 400, { error: 'invalid_trigger' }, { 'cache-control': 'no-store' });
    return true;
  }
  if (pathname === READOUT_JOB_STATUS_PATH) {
    const id = parsedUrl.searchParams.get('id') ?? '';
    if (!/^readout_job_[a-zA-Z0-9-]{1,64}$/.test(id)) {
      writeJson(response, 400, { error: 'invalid_job_id' }, { 'cache-control': 'no-store' });
      return true;
    }
    const result = readoutJobStatusForApi(id);
    writeJson(response, result.status, result.payload, { 'cache-control': 'no-store' });
    return true;
  }
  if (pathname.endsWith('/snapshot')) {
    const id = parsedUrl.searchParams.get('id') ?? '';
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
      writeJson(response, 400, { error: 'invalid_snapshot_id' }, { 'cache-control': 'no-store' });
      return true;
    }
    const report = await mistboardReadoutById(id);
    writeJson(
      response,
      report ? 200 : 404,
      report
        ? {
            report,
            markdown: renderMistboardReadoutMarkdown(report),
            summary: buildReadoutSummary(report),
          }
        : { error: 'not_found' },
      { 'cache-control': 'no-store' },
    );
    return true;
  }

  if (pathname.endsWith('/history')) {
    const limit = Number.parseInt(parsedUrl.searchParams.get('limit') ?? '', 10);
    const summaries = await defaultDependencies.list(undefined, {
      limit: Number.isFinite(limit) ? limit : undefined,
      trigger,
    });
    writeJson(response, 200, { readouts: summaries }, { 'cache-control': 'no-store' });
    return true;
  }

  if (pathname.endsWith('/latest')) {
    const report = await defaultDependencies.latest(undefined, { trigger });
    writeJson(
      response,
      report ? 200 : 404,
      report
        ? {
            report,
            markdown: renderMistboardReadoutMarkdown(report),
            summary: buildReadoutSummary(report),
          }
        : { error: 'not_found' },
      { 'cache-control': 'no-store' },
    );
    return true;
  }

  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(request);
  } catch {
    writeJson(response, 400, { error: 'invalid_request_body' }, { 'cache-control': 'no-store' });
    return true;
  }
  try {
    const result =
      body.async === true
        ? await startReadoutJob(ctx, body)
        : await readoutGenerateForApi(ctx, body);
    writeJson(response, result.status, result.payload, { 'cache-control': 'no-store' });
  } catch {
    writeJson(
      response,
      500,
      { error: 'readout_generation_failed' },
      { 'cache-control': 'no-store' },
    );
  }
  return true;
}

function parseTrigger(value: unknown): MistboardReadoutTrigger | null {
  if (value === 'daily' || value === 'weekly' || value === 'manual') return value;
  return null;
}
