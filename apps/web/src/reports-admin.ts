// Unlisted admin review queue for player reports (/reports, #1186). Open
// reports grouped by the player they are about, newest activity first, each
// with its reporter, reason, text and game links, then a history of closed
// ones. Admin-gated by the /api/admin/reports endpoints (open in local dev),
// same idiom as /titles. No nav entry; internal copy stays plain English.
//
// A player reported for cheating also gets the engine-match figures beside
// their opponents' figures and the sample sizes. They are evidence to read:
// the page sets no bar, draws no conclusion and does nothing on its own.
//
// The Flagged tab (?tab=flagged) lists bot games the fair-play scorer found
// with two or more signals over their lines, by variant, each signal with its
// figure and line. A score to read, never an action: nothing is marked from it.

import './reports-admin.css';
import { variantDisplayLabel } from './game-display.js';
import { buildNav } from './site-shell.js';
import { finishedGameHref } from './variant-tenant/registry.js';

type AdminReport = {
  id: string;
  reporterHandle: string | null;
  reason: string;
  /** Set when the nightly fair-play scan filed it (#1459); no reporter then. */
  signal: string | null;
  details: string;
  games: { id: string; variant: string | null }[];
  status: string;
  closedByHandle: string | null;
  closedAt: string | null;
  createdAt: string;
};

type ReportedPlayer = {
  playerId: string;
  handle: string;
  markedAt: string | null;
  reports: AdminReport[];
};

type ClosedReport = AdminReport & { reportedHandle: string };

type EngineTotals = {
  topMoveMatch: { matches: number; samples: number; rate: number | null };
  averageLoss: { samples: number; points: number | null };
};

type MoveTimes = {
  samples: number;
  enoughData: boolean;
  averageMs: number | null;
  middleHalfMs: { low: number; high: number } | null;
  easy: { samples: number; medianMs: number | null };
  other: { samples: number; medianMs: number | null };
  enoughEasy: boolean;
};

type LikelyRange = { low: number; high: number } | null;
type SideRanges = { topMoveMatch: LikelyRange; averageLoss: LikelyRange };

type EngineSummary = {
  analyzedGames: number;
  gamesConsidered: number;
  minimum: { games: number; checked: number; gameChecked: number };
  groups: {
    variant: string;
    timeClass: string | null;
    games: number;
    analyzedGames: number;
    account: EngineTotals;
    opponents: EngineTotals;
    enoughData: { account: boolean; opponents: boolean };
    likelyRange: { account: SideRanges; opponents: SideRanges };
    /** Null for correspondence. */
    moveTimes: { account: MoveTimes; opponents: MoveTimes } | null;
  }[];
  games: {
    roomId: string;
    variant: string;
    timeClass: string | null;
    endedAt: string;
    analysisStatus: string;
    account: EngineTotals;
    enoughData: boolean;
    otherGames: EngineTotals & { enoughData: boolean };
    moveTimes: MoveTimes | null;
  }[];
};

type FlaggedSignal = { value: number | null; line: number; over: boolean };

type FlaggedGame = {
  gameId: string;
  color: string;
  accountId: string;
  handle: string | null;
  displayName: string | null;
  opponent: string | null;
  mode: string;
  variant: string;
  timeClass: string;
  endedAt: string;
  signals: Record<string, FlaggedSignal | undefined>;
  signalsOver: number;
  engineStatus: string;
  scorerVersion: number;
};

type Tab = 'reports' | 'flagged';

type FairPlayMode = 'off' | 'timing' | 'full';

type FairPlaySwitch = {
  mode: FairPlayMode;
  effectiveMode: FairPlayMode;
  hardKilled: boolean;
  changedAt: string | null;
  onSince: string | null;
};

type WaitStats = {
  from: string;
  to: string;
  jobs: number;
  dropped: number;
  medianWaitMs: number | null;
  p90WaitMs: number | null;
};

type SummaryWindow = {
  days: number;
  variants: { variant: string; scored: number; flagged: number; flagRate: number }[];
  totals: { scored: number; flagged: number; flagRate: number };
  topAccounts: {
    accountId: string;
    handle: string | null;
    displayName: string | null;
    scored: number;
    flagged: number;
  }[];
  engine: {
    queued: number;
    done: number;
    unavailable: number;
    analysesRun: number;
    analysesFailed: number;
  };
  playerWaits: WaitStats;
};

type FairPlaySummary = {
  switch: FairPlaySwitch;
  windows: SummaryWindow[];
  playerWaitsBeforeOn: WaitStats | null;
};

const MODE_LABELS: Record<FairPlayMode, string> = {
  off: 'Off',
  timing: 'Timing only',
  full: 'Timing and engine',
};

/** The scorer's signals in the order they are read, with how each figure and
 * line is written. A ratio or share as a percentage, a spread as a number. */
const SIGNAL_LABELS: [string, string, (value: number) => string, '≤' | '≥'][] = [
  ['fastVsBaseline', 'Time vs their usual', (value) => percent(value), '≤'],
  ['flatTimes', 'Spread of think times', (value) => value.toFixed(2), '≤'],
  ['fastReplies', 'Very fast replies', (value) => percent(value), '≥'],
  ['engineAgreement', 'Matches the engine', (value) => percent(value), '≥'],
];

const ENGINE_STATUS_LABELS: Record<string, string> = {
  not_needed: 'not run',
  queued: 'waiting for analysis',
  done: 'analysed',
  unavailable: 'no analysis for this game',
};

const REASON_LABELS: Record<string, string> = {
  cheat: 'Cheating',
  stall: 'Leaves or stalls games',
  boost: 'Rating manipulation',
  abuse: 'Insults or harassment',
  username: 'Offensive name or profile',
  other: 'Something else',
};

const OUTCOME_LABELS: Record<string, string> = {
  dismissed: 'Dismissed',
  handled: 'Handled',
  marked: 'Marked for cheating',
};

class AdminRequiredError extends Error {}

export async function mountReportsAdmin(root: HTMLElement): Promise<void> {
  root.replaceChildren();
  root.classList.add('reports-admin-page');

  const shell = document.createElement('main');
  shell.className = 'site-section reports-admin-shell';
  const intro = element('p', 'reports-admin-muted');
  const tabs = element('nav', 'reports-admin-tabs');
  tabs.setAttribute('aria-label', 'Report views');
  const body = element('div', '');
  shell.append(element('h1', 'site-section-heading', 'Player reports'), intro, tabs, body);
  root.append(buildNav(), shell);

  const tab = currentTab();
  tabs.append(tabLink('Reports', 'reports', tab), tabLink('Flagged', 'flagged', tab));
  intro.textContent =
    tab === 'flagged'
      ? 'Internal · admin only. Bot games with two or more fair-play signals over their lines. A score to read, never an action.'
      : 'Internal · admin only. Players send these from /report.';
  if (tab === 'flagged') await mountFlagged(body);
  else await mountReports(body);
}

function currentTab(): Tab {
  return new URLSearchParams(window.location.search).get('tab') === 'flagged'
    ? 'flagged'
    : 'reports';
}

// Plain links: each tab is its own address, loaded fresh.
function tabLink(text: string, tab: Tab, current: Tab): HTMLAnchorElement {
  const link = element('a', 'reports-admin-tab', text) as HTMLAnchorElement;
  link.href = tab === 'flagged' ? '/reports?tab=flagged' : '/reports';
  if (tab === current) link.setAttribute('aria-current', 'page');
  return link;
}

async function mountReports(host: HTMLElement): Promise<void> {
  const openHost = document.createElement('section');
  const closedHost = document.createElement('section');
  host.replaceChildren(openHost, closedHost);

  const refresh = async (notice?: string): Promise<void> => {
    openHost.replaceChildren(element('p', 'reports-admin-muted', 'Loading…'));
    closedHost.replaceChildren();
    try {
      const [open, closed] = await Promise.all([
        fetchAdmin<{ total: number; players: ReportedPlayer[] }>('/api/admin/reports?status=open'),
        fetchAdmin<{ total: number; reports: ClosedReport[] }>('/api/admin/reports?status=closed'),
      ]);
      openHost.replaceChildren(...buildOpenQueue(open.players, open.total, refresh));
      closedHost.replaceChildren(...buildHistory(closed.reports, closed.total));
      if (notice) {
        const line = element('p', 'reports-admin-notice', notice);
        line.setAttribute('role', 'status');
        openHost.prepend(line);
      }
    } catch (err) {
      openHost.replaceChildren(
        element(
          'p',
          'reports-admin-muted',
          err instanceof AdminRequiredError ? err.message : 'Loading reports failed.',
        ),
      );
    }
  };
  await refresh();
}

async function fetchAdmin<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (response.status === 403) {
    throw new AdminRequiredError('Admin access required. Sign in with an admin account.');
  }
  if (!response.ok) throw new Error(`${url} failed: ${response.status}`);
  return (await response.json()) as T;
}

// ── open reports ────────────────────────────────────────────────────────────

type Refresh = (notice?: string) => Promise<void>;

function buildOpenQueue(players: ReportedPlayer[], total: number, refresh: Refresh): HTMLElement[] {
  const shown = players.reduce((count, player) => count + player.reports.length, 0);
  const head = element(
    'h2',
    'reports-admin-section-head',
    shown < total ? `Open (newest ${shown} of ${total})` : `Open (${total})`,
  );
  if (players.length === 0) {
    return [head, element('p', 'reports-admin-muted', 'No open reports.')];
  }
  return [head, ...players.map((player) => buildPlayerGroup(player, refresh))];
}

function buildPlayerGroup(player: ReportedPlayer, refresh: Refresh): HTMLElement {
  const group = element('article', 'reports-admin-group');
  const head = element('h3', 'reports-admin-player');
  head.append(profileLink(player.handle));
  if (player.markedAt) {
    head.append(
      element(
        'span',
        'reports-admin-muted',
        ` · already marked for cheating ${formatDate(player.markedAt)}`,
      ),
    );
  }
  group.append(head, ...player.reports.map(buildReport));
  if (player.reports.some((report) => report.reason === 'cheat')) {
    group.append(buildEngineCheck(player.playerId));
  }
  group.append(buildActions(player, refresh));
  return group;
}

const SCAN_SIGNAL_LABELS: Record<string, string> = {
  overlapping_games: 'games at the same time',
  fast_moves: 'fast moves',
  fast_puzzles: 'fast puzzle solves',
};

function buildReport(report: AdminReport): HTMLElement {
  const row = element('section', 'reports-admin-report');
  const head = element('p', 'reports-admin-report-head');
  head.append(element('strong', '', REASON_LABELS[report.reason] ?? report.reason), ' · from ');
  if (report.signal) {
    head.append(`the nightly scan (${SCAN_SIGNAL_LABELS[report.signal] ?? report.signal})`);
  } else {
    head.append(report.reporterHandle ? profileLink(report.reporterHandle) : 'a deleted account');
  }
  head.append(element('span', 'reports-admin-muted', ` · ${formatDate(report.createdAt)}`));
  // The reporter's words, as text: a link in them is never made clickable.
  row.append(head, element('p', 'reports-admin-details', report.details));
  if (report.games.length > 0) row.append(buildGameLinks(report.games));
  return row;
}

function buildGameLinks(games: AdminReport['games']): HTMLElement {
  const line = element('p', 'reports-admin-games', 'Games: ');
  for (const [index, game] of games.entries()) {
    if (index > 0) line.append(', ');
    const link = document.createElement('a');
    link.href = finishedGameHref(game.id, game.variant);
    link.textContent = game.variant ? `${variantDisplayLabel(game.variant)} ${game.id}` : game.id;
    line.append(link);
  }
  return line;
}

// ── engine check ────────────────────────────────────────────────────────────

// Loads on its own: a slow or failed summary leaves the reports readable.
function buildEngineCheck(playerId: string): HTMLElement {
  const box = element('section', 'reports-admin-engine');
  const body = element('div', '');
  body.append(element('p', 'reports-admin-muted', 'Loading engine figures…'));
  box.append(element('h4', '', 'Engine check'), body);
  void fetchAdmin<EngineSummary>(
    `/api/admin/fair-play/accounts/${encodeURIComponent(playerId)}/summary`,
  ).then(
    (summary) => body.replaceChildren(...buildEngineSummary(summary)),
    () =>
      body.replaceChildren(
        element('p', 'reports-admin-muted', 'The engine figures could not be loaded.'),
      ),
  );
  return box;
}

function buildEngineSummary(summary: EngineSummary): HTMLElement[] {
  const scope = element(
    'p',
    'reports-admin-muted',
    `${summary.analyzedGames} of ${summary.gamesConsidered} games read have a stored analysis. Same games on both sides; opening, forced and already decided moves are left out. The range after each figure is where the true figure likely sits. An easy move has at most three legal choices or takes the piece that just moved; a person usually plays those faster.`,
  );
  if (summary.groups.length === 0) return [scope];
  const { table, tbody } = buildTable([
    'Games',
    'Side',
    'Matches the engine',
    'Win chance lost per move',
    'Time per move',
    'Easy and other moves',
  ]);
  for (const group of summary.groups) {
    const name = element('th', '');
    name.setAttribute('scope', 'rowgroup');
    name.setAttribute('rowspan', '2');
    name.append(
      [variantDisplayLabel(group.variant), group.timeClass].filter(Boolean).join(', '),
      element(
        'span',
        'reports-admin-muted',
        ` ${group.analyzedGames} of ${group.games} games analyzed`,
      ),
    );
    const player = document.createElement('tr');
    player.append(
      name,
      element('td', '', 'Player'),
      ...figureCells(
        group.account,
        group.enoughData.account,
        summary.minimum,
        group.likelyRange.account,
      ),
      ...timeCells(group.moveTimes?.account ?? null),
    );
    const opponents = document.createElement('tr');
    opponents.append(
      element('td', '', 'Opponents'),
      ...figureCells(
        group.opponents,
        group.enoughData.opponents,
        summary.minimum,
        group.likelyRange.opponents,
      ),
      ...timeCells(group.moveTimes?.opponents ?? null),
    );
    tbody.append(player, opponents);
  }
  const games = buildEngineGames(summary);
  return [scope, scroller(table), ...(games ? [games] : [])];
}

// Each checked game beside the player's other games of the same kind, so one
// unusual game stands out as one game.
function buildEngineGames(summary: EngineSummary): HTMLElement | null {
  const games = summary.games.filter((game) => game.account.topMoveMatch.samples > 0);
  if (games.length === 0) return null;
  const { table, tbody } = buildTable([
    'Game',
    'Matches the engine',
    'In their other games',
    'Win chance lost per move',
    'In their other games',
    'Time per move',
  ]);
  for (const game of games) {
    const name = element('th', '');
    name.setAttribute('scope', 'row');
    const link = element(
      'a',
      'site-inline-link',
      [variantDisplayLabel(game.variant), game.timeClass].filter(Boolean).join(', '),
    ) as HTMLAnchorElement;
    link.href = finishedGameHref(game.roomId, game.variant);
    name.append(link, element('span', 'reports-admin-muted', ` ${formatDate(game.endedAt)}`));
    const { topMoveMatch: match, averageLoss: loss } = game.account;
    const others = game.otherGames;
    const row = document.createElement('tr');
    row.append(
      name,
      element(
        'td',
        '',
        game.enoughData
          ? matchText(match)
          : `Not enough data (${match.samples} of ${summary.minimum.gameChecked} moves)`,
      ),
      element('td', '', others.enoughData ? matchText(others.topMoveMatch) : 'Not enough data'),
      element('td', '', game.enoughData ? lossText(loss) : 'Not enough data'),
      element('td', '', others.enoughData ? lossText(others.averageLoss) : 'Not enough data'),
      element('td', '', timeText(game.moveTimes)),
    );
    tbody.append(row);
  }
  const details = element('details', 'reports-admin-engine-games');
  details.append(element('summary', '', `Game by game (${games.length})`), scroller(table));
  return details;
}

function buildTable(headings: readonly string[]): { table: HTMLElement; tbody: HTMLElement } {
  const table = element('table', 'reports-admin-table');
  const headRow = document.createElement('tr');
  for (const text of headings) {
    const cell = element('th', '', text);
    cell.setAttribute('scope', 'col');
    headRow.append(cell);
  }
  const thead = document.createElement('thead');
  thead.append(headRow);
  const tbody = document.createElement('tbody');
  table.append(thead, tbody);
  return { table, tbody };
}

function scroller(table: HTMLElement): HTMLElement {
  const box = element('div', 'reports-admin-table-scroll');
  box.append(table);
  return box;
}

// Below the minimum sample no rate is shown at all: a short strong game would
// read as evidence.
function figureCells(
  totals: EngineTotals,
  enoughData: boolean,
  minimum: EngineSummary['minimum'],
  ranges: SideRanges,
): HTMLElement[] {
  const { topMoveMatch: match, averageLoss: loss } = totals;
  if (!enoughData) {
    const cell = element('td', 'reports-admin-muted');
    cell.setAttribute('colspan', '2');
    cell.textContent = `Not enough data: ${match.samples} moves checked. It takes ${minimum.games} games and ${minimum.checked} moves.`;
    return [cell];
  }
  const matchRange = ranges.topMoveMatch;
  const lossRange = ranges.averageLoss;
  return [
    element(
      'td',
      '',
      matchRange
        ? `${matchText(match)}, likely ${percent(matchRange.low)} to ${percent(matchRange.high)}`
        : matchText(match),
    ),
    element(
      'td',
      '',
      lossRange
        ? `${lossText(loss)}, likely ${lossRange.low.toFixed(1)} to ${lossRange.high.toFixed(1)}`
        : lossText(loss),
    ),
  ];
}

function timeCells(times: MoveTimes | null): HTMLElement[] {
  const easy =
    times?.enoughData && times.enoughEasy
      ? `${seconds(times.easy.medianMs)} on easy moves, ${seconds(times.other.medianMs)} on others`
      : times
        ? `Not enough data (${times.easy.samples} easy moves)`
        : 'Not read in correspondence';
  return [element('td', '', timeText(times)), element('td', '', easy)];
}

function timeText(times: MoveTimes | null): string {
  if (!times) return 'Not read in correspondence';
  if (!times.enoughData || !times.middleHalfMs)
    return `Not enough data (${times.samples} timed moves)`;
  const { low, high } = times.middleHalfMs;
  return `${seconds(times.averageMs)} on average, half between ${seconds(low)} and ${seconds(high)}`;
}

function seconds(ms: number | null): string {
  return ms === null ? 'none' : `${(ms / 1000).toFixed(1)}s`;
}

function percent(share: number): string {
  return `${Math.round(share * 100)}%`;
}

function matchText(match: EngineTotals['topMoveMatch']): string {
  return match.rate === null
    ? 'no moves counted'
    : `${percent(match.rate)} (${match.matches} of ${match.samples} moves)`;
}

function lossText(loss: EngineTotals['averageLoss']): string {
  return loss.points === null ? 'no moves counted' : `${loss.points.toFixed(1)} points`;
}

// ── outcomes ────────────────────────────────────────────────────────────────

function buildActions(player: ReportedPlayer, refresh: Refresh): HTMLElement {
  const actions = element('div', 'reports-admin-actions');
  const status = element('p', 'reports-admin-action-status');
  status.setAttribute('aria-live', 'polite');
  const reportIds = player.reports.map((report) => report.id);
  const base = `/api/admin/reports/${encodeURIComponent(player.playerId)}`;

  const run = async (work: () => Promise<void>): Promise<void> => {
    for (const button of actions.querySelectorAll('button')) button.disabled = true;
    try {
      await work();
    } catch (err) {
      status.textContent = err instanceof Error ? err.message : 'That did not work.';
    }
    for (const button of actions.querySelectorAll('button')) button.disabled = false;
  };

  const close = (outcome: 'dismissed' | 'handled') =>
    run(async () => {
      status.textContent = 'Saving…';
      await postOutcome(`${base}/close`, { outcome, reportIds });
      await refresh(`${reportCount(reportIds.length)} about @${player.handle} closed.`);
    });

  // The first press asks the server what a mark would do and says so; only the
  // second one marks, and the server refuses if the number has changed.
  const offerMark = () =>
    run(async () => {
      status.textContent = 'Counting refunds…';
      const preview = await fetchAdmin<{ alreadyMarked: boolean; refunds: number }>(`${base}/mark`);
      showConfirm(preview.alreadyMarked, preview.refunds);
    });

  const showConfirm = (alreadyMarked: boolean, refunds: number): void => {
    status.textContent = alreadyMarked
      ? `@${player.handle} is already marked. This closes ${reportCount(reportIds.length)} and refunds nothing.`
      : `This marks @${player.handle} for cheating, makes ${refunds} rating ${refunds === 1 ? 'refund' : 'refunds'} to opponents and closes ${reportCount(reportIds.length)}.`;
    actions.replaceChildren(
      actionButton(alreadyMarked ? 'Close as marked' : 'Confirm mark', 'danger', () =>
        run(async () => {
          const result = await postOutcome(`${base}/mark`, { reportIds, expectedRefunds: refunds });
          if (result.refundsChangedTo !== undefined) {
            showConfirm(false, result.refundsChangedTo);
            status.textContent = `The number of refunds changed. ${status.textContent}`;
            return;
          }
          await refresh(
            `${reportCount(reportIds.length)} about @${player.handle} closed as marked for cheating, ${refunds} rating ${refunds === 1 ? 'refund' : 'refunds'} made.`,
          );
        }),
      ),
      actionButton('Back', '', showOutcomes),
    );
  };

  const showOutcomes = (): void => {
    status.textContent = '';
    actions.replaceChildren(
      actionButton('Dismiss', '', () => close('dismissed')),
      actionButton('Handled', '', () => close('handled')),
      actionButton('Mark for cheating', 'danger', offerMark),
    );
  };
  showOutcomes();

  const footer = element('footer', '');
  footer.append(status, actions);
  return footer;
}

async function postOutcome(
  url: string,
  body: Record<string, unknown>,
): Promise<{ refundsChangedTo?: number }> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (response.ok) return {};
  const data = (await response.json().catch(() => null)) as {
    error?: string;
    refunds?: number;
  } | null;
  if (data?.error === 'refunds_changed' && data.refunds !== undefined) {
    return { refundsChangedTo: data.refunds };
  }
  throw new Error(
    data?.error === 'reports_not_open'
      ? 'These reports were already closed. Reload the page.'
      : `That did not work (${data?.error ?? response.status}).`,
  );
}

function actionButton(text: string, kind: '' | 'danger', press: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = kind ? `reports-admin-button-${kind}` : '';
  button.textContent = text;
  button.addEventListener('click', press);
  return button;
}

// ── history ─────────────────────────────────────────────────────────────────

function buildHistory(reports: ClosedReport[], total: number): HTMLElement[] {
  const head = element(
    'h2',
    'reports-admin-section-head',
    reports.length < total ? `Closed (newest ${reports.length} of ${total})` : `Closed (${total})`,
  );
  if (reports.length === 0) return [head, element('p', 'reports-admin-muted', 'None yet.')];
  const list = element('ul', 'reports-admin-history');
  for (const report of reports) {
    const item = document.createElement('li');
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.append(
      element('strong', '', OUTCOME_LABELS[report.status] ?? report.status),
      ` · @${report.reportedHandle} · ${REASON_LABELS[report.reason] ?? report.reason}`,
      element(
        'span',
        'reports-admin-muted',
        ` · ${report.closedAt ? formatDate(report.closedAt) : ''} by ${report.closedByHandle ? `@${report.closedByHandle}` : 'unknown'}`,
      ),
    );
    details.append(summary, buildReport(report));
    item.append(details);
    list.append(item);
  }
  return [head, list];
}

// ── flagged games ───────────────────────────────────────────────────────────

async function mountFlagged(host: HTMLElement): Promise<void> {
  host.replaceChildren(element('p', 'reports-admin-muted', 'Loading…'));
  const scorer = element('section', 'reports-admin-scorer');
  const list = element('div', '');
  try {
    const { games } = await fetchAdmin<{ games: FlaggedGame[] }>('/api/admin/fair-play/flagged');
    list.replaceChildren(...buildFlagged(games));
  } catch (err) {
    host.replaceChildren(
      element(
        'p',
        'reports-admin-muted',
        err instanceof AdminRequiredError ? err.message : 'Loading flagged games failed.',
      ),
    );
    return;
  }
  host.replaceChildren(scorer, list);
  await mountScorerSummary(scorer);
}

// ── scorer switch and summary ───────────────────────────────────────────────

async function mountScorerSummary(host: HTMLElement, notice?: string): Promise<void> {
  try {
    const { summary } = await fetchAdmin<{ summary: FairPlaySummary }>(
      '/api/admin/fair-play/summary',
    );
    host.replaceChildren(...buildScorerSummary(summary, host, notice));
  } catch (err) {
    host.replaceChildren(
      element(
        'p',
        'reports-admin-muted',
        err instanceof AdminRequiredError ? err.message : 'Loading the scorer summary failed.',
      ),
    );
  }
}

function buildScorerSummary(
  summary: FairPlaySummary,
  host: HTMLElement,
  notice?: string,
): HTMLElement[] {
  const state = summary.switch;
  const head = element('h2', 'reports-admin-section-head', 'Fair play scorer');
  const status = element(
    'p',
    'reports-admin-scorer-state',
    `Switch: ${MODE_LABELS[state.mode]}. ${
      state.changedAt ? `Changed ${formatDate(state.changedAt)}.` : 'Never changed.'
    } ${state.onSince ? `Last switched on ${formatDate(state.onSince)}.` : 'Never switched on.'}`,
  );
  const parts: HTMLElement[] = [head, status];
  if (state.hardKilled) {
    parts.push(
      element(
        'p',
        'reports-admin-scorer-killed',
        'The server kill switch is set, so the scorer does not run whatever this switch says.',
      ),
    );
  }
  const controls = element('div', 'reports-admin-actions');
  controls.setAttribute('role', 'group');
  controls.setAttribute('aria-label', 'Scorer switch');
  for (const mode of ['off', 'timing', 'full'] as const) {
    const button = actionButton(MODE_LABELS[mode], '', () => {
      for (const other of controls.querySelectorAll('button')) other.disabled = true;
      void setScorerMode(mode)
        .then(() => mountScorerSummary(host, `Switched to ${MODE_LABELS[mode]}.`))
        .catch((err: unknown) =>
          mountScorerSummary(host, err instanceof Error ? err.message : 'That did not work.'),
        );
    });
    button.setAttribute('aria-pressed', String(state.mode === mode));
    button.disabled = state.mode === mode;
    controls.append(button);
  }
  parts.push(controls);
  if (notice) parts.push(element('p', 'reports-admin-muted', notice));
  for (const span of summary.windows) parts.push(buildSummaryWindow(span));
  parts.push(buildBeforeWaits(summary));
  return parts;
}

async function setScorerMode(mode: FairPlayMode): Promise<void> {
  const response = await fetch('/api/admin/fair-play/switch', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode }),
  });
  if (response.ok) return;
  const data = (await response.json().catch(() => null)) as { error?: string } | null;
  throw new Error(`That did not work (${data?.error ?? response.status}).`);
}

function buildSummaryWindow(span: SummaryWindow): HTMLElement {
  const section = element('section', 'reports-admin-scorer-window');
  section.append(element('h3', '', span.days === 1 ? 'Last day' : `Last ${span.days} days`));
  const { table, tbody } = buildTable(['Variant', 'Scored', 'Flagged', 'Rate']);
  for (const row of span.variants) {
    const tr = document.createElement('tr');
    tr.append(
      element('td', '', variantDisplayLabel(row.variant)),
      element('td', '', String(row.scored)),
      element('td', '', String(row.flagged)),
      element('td', '', percent(row.flagRate)),
    );
    tbody.append(tr);
  }
  const total = document.createElement('tr');
  total.className = 'reports-admin-scorer-total';
  total.append(
    element('td', '', 'All'),
    element('td', '', String(span.totals.scored)),
    element('td', '', String(span.totals.flagged)),
    element('td', '', percent(span.totals.flagRate)),
  );
  tbody.append(total);
  section.append(scroller(table));

  if (span.topAccounts.length > 0) {
    const accounts = buildTable(['Account', 'Scored', 'Flagged']);
    for (const account of span.topAccounts) {
      const tr = document.createElement('tr');
      const name = element('td', '');
      name.append(
        account.handle ? profileLink(account.handle) : (account.displayName ?? 'a deleted account'),
      );
      tr.append(
        name,
        element('td', '', String(account.scored)),
        element('td', '', String(account.flagged)),
      );
      accounts.tbody.append(tr);
    }
    accounts.table.classList.add('reports-admin-scorer-accounts');
    section.append(scroller(accounts.table));
  } else {
    section.append(element('p', 'reports-admin-muted', 'No account flagged.'));
  }

  const engine = span.engine;
  section.append(
    element(
      'p',
      'reports-admin-muted',
      `Engine: ${engine.queued} waiting, ${engine.done} analysed, ${engine.unavailable} with no analysis. The scorer ran ${engine.analysesRun} analyses, ${engine.analysesFailed} failed.`,
    ),
    element('p', 'reports-admin-muted', `Player analysis waits: ${waitLine(span.playerWaits)}`),
  );
  return section;
}

function buildBeforeWaits(summary: FairPlaySummary): HTMLElement {
  const before = summary.playerWaitsBeforeOn;
  if (!before) {
    return element(
      'p',
      'reports-admin-muted',
      'Player analysis waits before the switch went on: none yet, the switch has never been on.',
    );
  }
  return element(
    'p',
    'reports-admin-muted',
    `Player analysis waits in the 7 days before the switch went on: ${waitLine(before)} Waits were not recorded before this release, so the first week reads short.`,
  );
}

function waitLine(stats: WaitStats): string {
  if (stats.jobs === 0) {
    return stats.dropped > 0 ? `no jobs ran, ${stats.dropped} refused.` : 'no jobs recorded.';
  }
  return `${stats.jobs} jobs, median ${seconds(stats.medianWaitMs)}, 90% within ${seconds(stats.p90WaitMs)}, ${stats.dropped} refused.`;
}

function buildFlagged(games: FlaggedGame[]): HTMLElement[] {
  if (games.length === 0) {
    return [element('p', 'reports-admin-muted', 'No flagged games.')];
  }
  const byVariant = new Map<string, FlaggedGame[]>();
  for (const game of games) {
    byVariant.set(game.variant, [...(byVariant.get(game.variant) ?? []), game]);
  }
  const sections: HTMLElement[] = [];
  for (const [variant, list] of byVariant) {
    const section = element('section', 'reports-admin-flagged');
    section.append(
      element(
        'h2',
        'reports-admin-section-head',
        `${variantDisplayLabel(variant)} (${list.length})`,
      ),
      ...list.map(buildFlaggedGame),
    );
    sections.push(section);
  }
  return sections;
}

function buildFlaggedGame(game: FlaggedGame): HTMLElement {
  const row = element('article', 'reports-admin-group');
  const head = element('h3', 'reports-admin-player');
  head.append(game.handle ? profileLink(game.handle) : (game.displayName ?? 'a deleted account'));
  const link = element('a', 'site-inline-link', 'Open the game') as HTMLAnchorElement;
  link.href = finishedGameHref(game.gameId, game.variant);
  const meta = element(
    'p',
    'reports-admin-muted',
    `${game.timeClass} · against ${game.opponent ?? 'unknown'} · ${formatDate(game.endedAt)} · engine: ${ENGINE_STATUS_LABELS[game.engineStatus] ?? game.engineStatus} · `,
  );
  meta.append(link);
  const { table, tbody } = buildTable(['Signal', 'Figure', 'Line', 'Over']);
  for (const [name, label, format, compare] of SIGNAL_LABELS) {
    const signal = game.signals[name];
    if (!signal) continue;
    const tr = document.createElement('tr');
    if (signal.over) tr.className = 'reports-admin-signal-over';
    tr.append(
      element('td', '', label),
      element('td', '', signal.value === null ? 'not enough data' : format(signal.value)),
      element('td', '', `${compare} ${format(signal.line)}`),
      element('td', '', signal.over ? 'yes' : 'no'),
    );
    tbody.append(tr);
  }
  row.append(head, meta, scroller(table));
  return row;
}

// ── shared ──────────────────────────────────────────────────────────────────

function reportCount(count: number): string {
  return count === 1 ? '1 report' : `${count} reports`;
}

function profileLink(handle: string): HTMLAnchorElement {
  const link = document.createElement('a');
  link.href = `/@/${encodeURIComponent(handle)}`;
  link.textContent = `@${handle}`;
  return link;
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}
