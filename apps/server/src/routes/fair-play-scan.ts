// POST /api/admin/readouts/fair-play-scan  (scheduled workflow or admin)
//
// The nightly fair-play scan (#1459): files the last 24 hours' findings into
// the /reports queue. It sits under /api/admin/readouts so the scheduled
// readout workflow's OIDC token (audience https://mistboard.com/api/admin/readouts)
// is the credential, as for the readout itself; an admin session may also run
// it by hand. The response is counts only: the workflow prints it to a public
// log.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { runFairPlayNightlyScan, type ScanDependencies } from '../fair-play-nightly-scan.js';
import {
  authorizeGithubReadoutBearer,
  type MistboardReadoutTokenVerifier,
  verifyGithubReadoutToken,
} from '../mistboard-readout-oidc.js';
import * as persistence from '../persistence.js';
import { loadScanPuzzlePace, loadScanSeats } from '../persistence-fair-play-nightly-scan.js';
import { createScanReport } from '../persistence-player-reports.js';
import { isHttpAdminSession, readJsonBody, writeJson } from './lib.js';

export const FAIR_PLAY_SCAN_PATH = '/api/admin/readouts/fair-play-scan';

export type FairPlayScanRouteDependencies = ScanDependencies & {
  verifyToken: MistboardReadoutTokenVerifier;
  isAdmin: (request: IncomingMessage) => Promise<boolean>;
  persistenceReady: () => boolean;
  now: () => Date;
};

const defaultDependencies: FairPlayScanRouteDependencies = {
  loadSeats: loadScanSeats,
  loadPuzzlePace: loadScanPuzzlePace,
  fileReport: createScanReport,
  verifyToken: verifyGithubReadoutToken,
  isAdmin: isHttpAdminSession,
  persistenceReady: () => persistence.isInitialized(),
  now: () => new Date(),
};

const NO_STORE = { 'cache-control': 'no-store' };

export async function tryHandle(
  _ctx: unknown,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  _parsedUrl?: URL,
  deps: FairPlayScanRouteDependencies = defaultDependencies,
): Promise<boolean> {
  if (pathname !== FAIR_PLAY_SCAN_PATH) return false;
  if ((request.method ?? 'GET') !== 'POST') {
    writeJson(response, 405, { error: 'method_not_allowed' }, { allow: 'POST', ...NO_STORE });
    return true;
  }
  const authorized =
    (await authorizeGithubReadoutBearer(request.headers.authorization, deps.verifyToken)) ||
    (await deps.isAdmin(request));
  if (!authorized) {
    writeJson(response, 401, { error: 'unauthorized' }, NO_STORE);
    return true;
  }
  if (!deps.persistenceReady()) {
    writeJson(response, 503, { error: 'persistence_disabled' }, NO_STORE);
    return true;
  }
  const body = await readJsonBody(request);
  if (body.dryRun !== undefined && typeof body.dryRun !== 'boolean') {
    writeJson(response, 400, { error: 'invalid_dry_run' }, NO_STORE);
    return true;
  }
  const result = await runFairPlayNightlyScan(deps, {
    now: deps.now(),
    dryRun: body.dryRun === true,
  });
  writeJson(response, 200, result, NO_STORE);
  return true;
}
