// Player reports (#1186).
//
//   GET  /api/reports/target?username=...       (auth)  who the form is about
//   POST /api/reports                           (auth)  file {username, reason, details}
//   GET  /api/admin/reports?status=...          (admin) open queue / closed history
//   GET  /api/admin/reports/:playerId/mark      (admin) what a mark would refund
//   POST /api/admin/reports/:playerId/close     (admin) {outcome, reportIds}
//   POST /api/admin/reports/:playerId/mark      (admin) {reportIds, expectedRefunds}
//
// Every rule lives here and in persistence-player-reports.ts; the /report form
// mirrors them for convenience. An answer to the reporter speaks only about the
// reporter's own reports, never about anyone else's, and nothing here is
// readable by the reported player. Each new report mails the owner
// (player-report-email.ts) without the request waiting for it.

import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { currentAccountUser } from './../account-session.js';
import { logger } from './../obs.js';
import { findUserByHandle } from './../persistence-accounts.js';
import {
  type ClosePlayerReportsResult,
  closePlayerReports,
  createPlayerReport,
  listPlayerReports,
  markFromPlayerReports,
  type PlayerReport,
  previewFairPlayMark,
  REPORT_REASONS,
  type ReportReason,
  reportableGameIds,
} from './../persistence-player-reports.js';
import { viewerRelationForHandle } from './../persistence-relations.js';
import { type PlayerReportNotice, sendPlayerReportEmail } from './../player-report-email.js';
import { gameIdsFromReportText } from './../player-report-links.js';
import {
  readJsonBody,
  requireAdminSession,
  requireMethod,
  requirePersistence,
  writeJson,
} from './lib.js';

export const REPORT_DETAILS_MIN = 5;
export const REPORT_DETAILS_MAX = 3000;

// These say something happened in a game, so they name the game.
const GAME_LINK_REASONS: ReadonlySet<ReportReason> = new Set(['cheat', 'stall', 'boost']);

const REPORT_IDS_MAX = 500;

// Injectable so the rules run in a test without Postgres (routes/titles.ts).
export type PlayerReportsPersistence = {
  findPlayer: (handle: string) => Promise<{ id: string; handle: string } | null>;
  viewerRelationForHandle: typeof viewerRelationForHandle;
  reportableGameIds: typeof reportableGameIds;
  createPlayerReport: typeof createPlayerReport;
  listPlayerReports: typeof listPlayerReports;
  previewFairPlayMark: typeof previewFairPlayMark;
  closePlayerReports: typeof closePlayerReports;
  markFromPlayerReports: typeof markFromPlayerReports;
};

const defaultPersistence: PlayerReportsPersistence = {
  findPlayer: findUserByHandle,
  viewerRelationForHandle,
  reportableGameIds,
  createPlayerReport,
  listPlayerReports,
  previewFairPlayMark,
  closePlayerReports,
  markFromPlayerReports,
};

export type PlayerReportsNotifier = (notice: PlayerReportNotice) => Promise<unknown>;

type ApiResult = { status: number; payload: Record<string, unknown> };

type Reporter = {
  id: string;
  handle: string;
  email?: string | null;
  emailVerifiedAt?: Date | null;
};

const refuse = (status: number, error: string): ApiResult => ({ status, payload: { error } });

// ── player: the form ────────────────────────────────────────────────────────

// Bots and engines are not accounts, so a bot's name is simply not found.
async function resolveTarget(
  reporter: Reporter,
  username: unknown,
  deps: PlayerReportsPersistence,
): Promise<{ id: string; handle: string } | ApiResult> {
  const handle = typeof username === 'string' ? username.trim().replace(/^@/, '') : '';
  if (!handle) return refuse(400, 'username_required');
  const player = await deps.findPlayer(handle);
  if (!player) return refuse(404, 'player_not_found');
  if (player.id === reporter.id) return refuse(400, 'self_report');
  return { id: player.id, handle: player.handle };
}

export async function reportTargetForApi(
  reporter: Reporter,
  username: string | null,
  deps: PlayerReportsPersistence = defaultPersistence,
): Promise<ApiResult> {
  const target = await resolveTarget(reporter, username, deps);
  if ('status' in target) return target;
  const relation = await deps.viewerRelationForHandle(reporter.id, target.handle);
  return {
    status: 200,
    payload: { player: { handle: target.handle }, blocked: relation?.blocked ?? false },
  };
}

export async function submitPlayerReportForApi(
  reporter: Reporter,
  body: Record<string, unknown>,
  deps: PlayerReportsPersistence = defaultPersistence,
  now: Date = new Date(),
  notify: PlayerReportsNotifier = sendPlayerReportEmail,
): Promise<ApiResult> {
  const target = await resolveTarget(reporter, body.username, deps);
  if ('status' in target) return target;
  const reason = REPORT_REASONS.find((known) => known === body.reason);
  if (!reason) return refuse(400, 'invalid_reason');
  // Postgres text cannot hold a NUL. Length is counted in characters, the way
  // the table's CHECK counts it.
  const details =
    typeof body.details === 'string' ? body.details.replaceAll('\u0000', '').trim() : '';
  const length = [...details].length;
  if (length < REPORT_DETAILS_MIN) return refuse(400, 'details_too_short');
  if (length > REPORT_DETAILS_MAX) return refuse(400, 'details_too_long');

  const linked = gameIdsFromReportText(details);
  const gameIds = await deps.reportableGameIds(target.id, linked);
  if (GAME_LINK_REASONS.has(reason) && gameIds.length === 0) {
    return refuse(400, linked.length === 0 ? 'game_link_required' : 'game_link_not_found');
  }

  const id = `report_${randomUUID()}`;
  const created = await deps.createPlayerReport({
    id,
    reporterId: reporter.id,
    reportedId: target.id,
    reason,
    details,
    gameIds,
    now,
  });
  if (!created.ok) return refuse(created.error === 'daily_limit' ? 429 : 409, created.error);
  notifyWithoutWaiting(() =>
    notify({
      reportId: id,
      reporterHandle: reporter.handle,
      reportedHandle: target.handle,
      reason,
      details,
      replyTo: reporter.email && reporter.emailVerifiedAt ? reporter.email : null,
    }),
  );
  return { status: 200, payload: { ok: true } };
}

// The stored report is the durable outcome; the mail is not. A throw or a
// rejection is logged and dropped.
function notifyWithoutWaiting(run: () => Promise<unknown>): void {
  const log = (err: unknown) =>
    logger.error(
      {
        kind: 'player_report_notify_failure',
        error: (err as Error)?.message ?? String(err),
      },
      'player report notify failure',
    );
  try {
    run().catch(log);
  } catch (err) {
    log(err);
  }
}

// ── admin ───────────────────────────────────────────────────────────────────

export async function adminListPlayerReportsForApi(
  statusParam: string | null,
  deps: PlayerReportsPersistence = defaultPersistence,
): Promise<ApiResult> {
  const view = statusParam ?? 'open';
  if (view === 'closed') {
    const { reports, total } = await deps.listPlayerReports('closed');
    return {
      status: 200,
      payload: {
        total,
        reports: reports.map((report) => ({
          ...serializeReport(report),
          reportedHandle: report.reportedHandle,
        })),
      },
    };
  }
  if (view !== 'open') return refuse(400, 'invalid_status');
  const { reports, total } = await deps.listPlayerReports('open');
  return { status: 200, payload: { total, players: groupByPlayer(reports) } };
}

// Reports arrive newest first, so a player's place is their newest report's.
function groupByPlayer(reports: readonly PlayerReport[]): Record<string, unknown>[] {
  const groups = new Map<string, PlayerReport[]>();
  for (const report of reports) {
    const group = groups.get(report.reportedId);
    if (group) group.push(report);
    else groups.set(report.reportedId, [report]);
  }
  return [...groups.values()].map((group) => ({
    playerId: group[0]!.reportedId,
    handle: group[0]!.reportedHandle,
    markedAt: group[0]!.reportedMarkedAt?.toISOString() ?? null,
    reports: group.map(serializeReport),
  }));
}

export async function adminMarkPreviewForApi(
  playerId: string,
  deps: PlayerReportsPersistence = defaultPersistence,
): Promise<ApiResult> {
  const preview = await deps.previewFairPlayMark(playerId);
  return preview ? { status: 200, payload: preview } : refuse(404, 'player_not_found');
}

export async function adminClosePlayerReportsForApi(
  playerId: string,
  body: Record<string, unknown>,
  closedBy: string | null,
  deps: PlayerReportsPersistence = defaultPersistence,
  now: Date = new Date(),
): Promise<ApiResult> {
  const outcome = body.outcome;
  // A mark has its own endpoint because it also refunds games.
  if (outcome !== 'dismissed' && outcome !== 'handled') return refuse(400, 'invalid_outcome');
  const reportIds = parseReportIds(body.reportIds);
  if (!reportIds) return refuse(400, 'invalid_report_ids');
  return closeResult(
    await deps.closePlayerReports({ reportedId: playerId, reportIds, outcome, closedBy, now }),
  );
}

export async function adminMarkFromReportsForApi(
  playerId: string,
  body: Record<string, unknown>,
  closedBy: string | null,
  deps: PlayerReportsPersistence = defaultPersistence,
  now: Date = new Date(),
): Promise<ApiResult> {
  const reportIds = parseReportIds(body.reportIds);
  if (!reportIds) return refuse(400, 'invalid_report_ids');
  // The number the admin read before confirming.
  const expectedRefunds = body.expectedRefunds;
  if (typeof expectedRefunds !== 'number' || !Number.isInteger(expectedRefunds)) {
    return refuse(400, 'expected_refunds_required');
  }
  return closeResult(
    await deps.markFromPlayerReports({
      reportedId: playerId,
      reportIds,
      closedBy,
      now,
      expectedRefunds,
    }),
  );
}

function closeResult(result: ClosePlayerReportsResult): ApiResult {
  const { ok, ...payload } = result;
  return { status: ok ? 200 : 409, payload };
}

function parseReportIds(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > REPORT_IDS_MAX) return null;
  return value.every((id): id is string => typeof id === 'string') ? value : null;
}

function serializeReport(report: PlayerReport): Record<string, unknown> {
  return {
    id: report.id,
    reporterHandle: report.reporterHandle,
    reason: report.reason,
    signal: report.signal,
    details: report.details,
    games: report.games,
    status: report.status,
    closedByHandle: report.closedByHandle,
    closedAt: report.closedAt?.toISOString() ?? null,
    createdAt: report.createdAt.toISOString(),
  };
}

// ── dispatch ────────────────────────────────────────────────────────────────

export async function tryHandle(
  _ctx: unknown,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  parsedUrl: URL,
): Promise<boolean> {
  const isTarget = pathname === '/api/reports/target';
  if (isTarget || pathname === '/api/reports') {
    if (!requireMethod(request, response, isTarget ? 'GET' : 'POST')) return true;
    if (!requirePersistence(response)) return true;
    const user = await currentAccountUser(request);
    if (!user) {
      writeJson(response, 401, { error: 'not_signed_in' });
      return true;
    }
    const result = isTarget
      ? await reportTargetForApi(user, parsedUrl.searchParams.get('username'))
      : await submitPlayerReportForApi(user, await readJsonBody(request));
    writeJson(response, result.status, result.payload);
    return true;
  }

  if (pathname === '/api/admin/reports') {
    if (!requireMethod(request, response, 'GET')) return true;
    if (!(await requireAdminSession(request, response))) return true;
    if (!requirePersistence(response)) return true;
    const result = await adminListPlayerReportsForApi(parsedUrl.searchParams.get('status'));
    writeJson(response, result.status, result.payload);
    return true;
  }

  const playerMatch = pathname.match(/^\/api\/admin\/reports\/([^/]+)\/(mark|close)$/);
  if (playerMatch) {
    const isMark = playerMatch[2] === 'mark';
    const isPreview = isMark && request.method === 'GET';
    if (!isPreview && !requireMethod(request, response, 'POST')) return true;
    if (!(await requireAdminSession(request, response))) return true;
    if (!requirePersistence(response)) return true;
    const playerId = decodeURIComponent(playerMatch[1]!);
    if (isPreview) {
      const preview = await adminMarkPreviewForApi(playerId);
      writeJson(response, preview.status, preview.payload);
      return true;
    }
    // Null in local dev, where the admin gate is open without a session.
    const admin = await currentAccountUser(request);
    const run = isMark ? adminMarkFromReportsForApi : adminClosePlayerReportsForApi;
    const result = await run(playerId, await readJsonBody(request), admin?.id ?? null);
    writeJson(response, result.status, result.payload);
    return true;
  }

  return false;
}
