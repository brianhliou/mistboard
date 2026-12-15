// Admin-only switch and daily summary for the fair-play scorer (decided
// 2026-12-13: build the monitoring before the scorer is switched on).
//
//   GET  /api/admin/fair-play/switch    the switch state
//   POST /api/admin/fair-play/switch    {"mode": "off" | "timing" | "full"}
//   GET  /api/admin/fair-play/summary   last 1 and 7 days, and the switch
//
// Session-admin gated (open in local dev, like every /api/admin route). The
// summary carries counts, handles and wait times: no moves, positions, deals
// or analysis.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { currentAccountUser } from '../account-session.js';
import {
  type FairPlaySwitchState,
  isFairPlayMode,
  readFairPlaySwitch,
  writeFairPlaySwitch,
} from '../fair-play-switch.js';
import { loadFairPlayAdminSummary } from '../persistence-fair-play-admin.js';
import {
  readJsonBody,
  requireAdminSession,
  requireMethod,
  requirePersistence,
  writeJson,
} from './lib.js';

type ApiResult = { status: number; payload: Record<string, unknown> };

export function wireSwitch(state: FairPlaySwitchState) {
  return {
    mode: state.mode,
    effectiveMode: state.effectiveMode,
    hardKilled: state.hardKilled,
    changedAt: state.changedAt?.toISOString() ?? null,
    onSince: state.onSince?.toISOString() ?? null,
  };
}

export async function setFairPlaySwitchForApi(
  body: Record<string, unknown>,
  adminId: string | null,
  write: typeof writeFairPlaySwitch = writeFairPlaySwitch,
): Promise<ApiResult> {
  if (!isFairPlayMode(body.mode)) return { status: 400, payload: { error: 'invalid_mode' } };
  const state = await write(body.mode, adminId);
  return { status: 200, payload: { switch: wireSwitch(state) } };
}

export async function tryHandle(
  _ctx: unknown,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
): Promise<boolean> {
  if (pathname === '/api/admin/fair-play/switch') {
    if (!requireMethod(request, response, 'GET', 'POST')) return true;
    if (!(await requireAdminSession(request, response))) return true;
    if (!requirePersistence(response)) return true;
    if (request.method === 'POST') {
      // Null in local dev, where the admin gate is open without a session.
      const admin = await currentAccountUser(request);
      const result = await setFairPlaySwitchForApi(await readJsonBody(request), admin?.id ?? null);
      writeJson(response, result.status, result.payload);
      return true;
    }
    writeJson(response, 200, { switch: wireSwitch(await readFairPlaySwitch()) });
    return true;
  }
  if (pathname === '/api/admin/fair-play/summary') {
    if (!requireMethod(request, response, 'GET')) return true;
    if (!(await requireAdminSession(request, response))) return true;
    if (!requirePersistence(response)) return true;
    const summary = await loadFairPlayAdminSummary(await readFairPlaySwitch());
    writeJson(response, 200, { summary });
    return true;
  }
  return false;
}
