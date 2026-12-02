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

type ReadoutRouteDependencies = {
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

const READOUT_PATHS = [
  '/api/admin/readouts/generate',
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

export async function readoutGenerateForApi(
  ctx: HttpApiContext,
  body: Record<string, unknown>,
  deps: ReadoutRouteDependencies = defaultDependencies,
): Promise<{ status: number; payload: Record<string, unknown> }> {
  const now = deps.now();
  const trigger =
    body.trigger === undefined || body.trigger === 'auto'
      ? await deps.autoTrigger(now)
      : parseTrigger(body.trigger);
  if (!trigger) return { status: 400, payload: { error: 'invalid_trigger' } };
  if (body.dryRun !== undefined && typeof body.dryRun !== 'boolean') {
    return { status: 400, payload: { error: 'invalid_dry_run' } };
  }
  const result = await deps.generate({
    trigger,
    now,
    dryRun: body.dryRun === true,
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
      dryRun: body.dryRun === true,
    })
    .catch(() => ({ send: false, reason: 'delivery-failed' as const }));
  return {
    status: 200,
    payload: {
      report: result.report,
      markdown: renderMistboardReadoutMarkdown(result.report),
      reused: result.reused,
      emailed: emailed.send,
      // Unlike the legacy emailed flag, this explicit contract is only set
      // after the provider accepts the message. Older servers omit it, so the
      // workflow keeps its GitHub fallback during a rolling deployment.
      emailDelivery: { accepted: emailed.send, reason: emailed.reason },
    },
  };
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
    const result = await readoutGenerateForApi(ctx, body);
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
