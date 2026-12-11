// /report?username=...: report a player (#1186). Reached from the More menu on
// a profile, so the player is already chosen; the visitor picks a reason,
// describes what happened and sends. Signed-in only. The server owns every rule
// (apps/server/src/routes/player-reports.ts); the checks here only save a round
// trip. After sending: a thank-you, with Block when the player is not blocked.

import './report-player.css';
import { type I18nKey, t } from './i18n/catalog.js';
import { currentLocale, type Locale, localizedHref } from './i18n/locale.js';
import { buildNav, buildNotice } from './site-shell.js';

// Mirror apps/server/src/routes/player-reports.ts and REPORT_DAILY_LIMIT in
// persistence-player-reports.ts.
const DETAILS_MIN = 5;
const DETAILS_MAX = 3000;
const DAILY_LIMIT = 10;

const REASONS: readonly { value: string; labelKey: I18nKey; helpKey: I18nKey }[] = [
  { value: 'cheat', labelKey: 'report.reasonCheat', helpKey: 'report.helpCheat' },
  { value: 'stall', labelKey: 'report.reasonStall', helpKey: 'report.helpStall' },
  { value: 'boost', labelKey: 'report.reasonBoost', helpKey: 'report.helpBoost' },
  { value: 'abuse', labelKey: 'report.reasonAbuse', helpKey: 'report.helpAbuse' },
  { value: 'username', labelKey: 'report.reasonUsername', helpKey: 'report.helpUsername' },
  { value: 'other', labelKey: 'report.reasonOther', helpKey: 'report.helpOther' },
];

type ReportTarget = { player: { handle: string }; blocked: boolean };

export async function mountReportPlayer(root: HTMLElement): Promise<void> {
  const locale = currentLocale();
  root.replaceChildren();
  root.classList.add('landing-page', 'report-player-route');
  const shell = document.createElement('main');
  shell.className = 'site-section report-player-shell';
  root.append(buildNav(locale), shell);

  const username = new URLSearchParams(window.location.search).get('username') ?? '';
  try {
    const response = await fetch(`/api/reports/target?${new URLSearchParams({ username })}`);
    if (response.status === 401) {
      shell.append(
        buildNotice(t('report.signInTitle', {}, locale), t('report.signInBody', {}, locale)),
      );
      return;
    }
    const data = (await response.json()) as Partial<ReportTarget> & { error?: string };
    if (response.ok && data.player) {
      renderForm(shell, { player: data.player, blocked: data.blocked === true }, locale);
      return;
    }
    const message = errorMessage(data.error, locale) ?? t('report.loadFailed', {}, locale);
    shell.append(buildNotice(t('report.heading', {}, locale), message));
  } catch {
    shell.append(buildNotice(t('report.heading', {}, locale), t('report.loadFailed', {}, locale)));
  }
}

function renderForm(shell: HTMLElement, target: ReportTarget, locale: Locale): void {
  const { handle } = target.player;
  const form = document.createElement('form');
  form.className = 'report-player-form';
  form.noValidate = true;

  const player = document.createElement('div');
  player.className = 'report-player-field';
  const playerLabel = document.createElement('span');
  playerLabel.textContent = t('report.playerLabel', {}, locale);
  const playerLink = profileLink(handle, `@${handle}`, locale);
  player.append(playerLabel, playerLink);

  const reason = document.createElement('select');
  reason.name = 'reason';
  reason.required = true;
  reason.append(option('', t('report.reasonChoose', {}, locale)));
  for (const { value, labelKey } of REASONS) reason.append(option(value, t(labelKey, {}, locale)));

  const details = document.createElement('textarea');
  details.name = 'details';
  details.required = true;
  details.rows = 8;
  details.maxLength = DETAILS_MAX;

  const help = document.createElement('p');
  help.className = 'report-player-help';
  help.id = 'report-player-help';
  details.setAttribute('aria-describedby', help.id);
  const showHelp = (): void => {
    const chosen = REASONS.find(({ value }) => value === reason.value);
    help.textContent = t(chosen?.helpKey ?? 'report.help', {}, locale);
  };
  reason.addEventListener('change', showHelp);
  showHelp();

  const status = document.createElement('p');
  status.className = 'report-player-status';
  status.setAttribute('aria-live', 'polite');

  const cancel = profileLink(handle, t('report.cancel', {}, locale), locale);
  cancel.classList.add('report-player-button');
  const send = document.createElement('button');
  send.type = 'submit';
  send.className = 'report-player-button report-player-button-main';
  send.textContent = t('report.send', {}, locale);
  const actions = document.createElement('div');
  actions.className = 'report-player-actions';
  actions.append(cancel, send);

  form.append(
    player,
    field(t('report.reasonLabel', {}, locale), reason),
    field(t('report.detailsLabel', {}, locale), details),
    help,
    status,
    actions,
  );
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const text = details.value.trim();
    if (!reason.value || text.length < DETAILS_MIN) {
      const missing = reason.value ? details : reason;
      status.textContent = errorMessage(
        reason.value ? 'details_too_short' : 'invalid_reason',
        locale,
      );
      missing.focus();
      return;
    }
    send.disabled = true;
    status.textContent = t('report.sending', {}, locale);
    try {
      const response = await fetch('/api/reports', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: handle, reason: reason.value, details: text }),
      });
      if (response.ok) {
        renderThanks(shell, target, locale);
        return;
      }
      const data = (await response.json()) as { error?: string };
      status.textContent = errorMessage(data.error, locale) ?? t('report.sendFailed', {}, locale);
    } catch {
      status.textContent = t('report.sendFailed', {}, locale);
    }
    send.disabled = false;
  });

  shell.replaceChildren(heading(t('report.heading', {}, locale)), form);
}

function renderThanks(shell: HTMLElement, target: ReportTarget, locale: Locale): void {
  const { handle } = target.player;
  const title = heading(t('report.thanksTitle', {}, locale));
  const body = document.createElement('p');
  body.textContent = t('report.thanksBody', { handle }, locale);
  const back = document.createElement('p');
  back.append(profileLink(handle, t('report.backToProfile', {}, locale), locale));
  shell.replaceChildren(title, body);

  if (!target.blocked) {
    const status = document.createElement('p');
    status.className = 'report-player-block-status';
    status.setAttribute('aria-live', 'polite');
    status.textContent = t('report.blockPrompt', {}, locale);
    const block = document.createElement('button');
    block.type = 'button';
    block.className = 'report-player-button';
    block.textContent = t('profile.block', {}, locale);
    block.addEventListener('click', async () => {
      block.disabled = true;
      try {
        const response = await fetch(`/api/users/${encodeURIComponent(handle)}/block`, {
          method: 'POST',
        });
        if (!response.ok) throw new Error(`block failed: ${response.status}`);
        status.textContent = t('report.blocked', { handle }, locale);
        block.remove();
      } catch {
        status.textContent = t('report.blockFailed', {}, locale);
        block.disabled = false;
      }
    });
    shell.append(status, block);
  }
  shell.append(back);
  // The form is gone, so the keyboard and a screen reader land on the answer.
  title.tabIndex = -1;
  title.focus();
}

// Null for an answer this page does not know.
function errorMessage(error: string | undefined, locale: Locale): string | null {
  switch (error) {
    case 'not_signed_in':
      return t('report.signInBody', {}, locale);
    case 'username_required':
      return t('report.errNoPlayer', {}, locale);
    case 'player_not_found':
      return t('report.errPlayerNotFound', {}, locale);
    case 'self_report':
      return t('report.errSelf', {}, locale);
    case 'invalid_reason':
      return t('report.errReason', {}, locale);
    case 'details_too_short':
      return t('report.errTooShort', { min: DETAILS_MIN }, locale);
    case 'details_too_long':
      return t('report.errTooLong', { max: DETAILS_MAX }, locale);
    case 'game_link_required':
      return t('report.errGameLinkRequired', {}, locale);
    case 'game_link_not_found':
      return t('report.errGameLinkNotFound', {}, locale);
    case 'already_reported':
      return t('report.errAlreadyReported', {}, locale);
    case 'daily_limit':
      return t('report.errDailyLimit', { max: DAILY_LIMIT }, locale);
    default:
      return null;
  }
}

function heading(text: string): HTMLHeadingElement {
  const element = document.createElement('h1');
  element.className = 'site-section-heading';
  element.textContent = text;
  return element;
}

function field(text: string, control: HTMLElement): HTMLLabelElement {
  const label = document.createElement('label');
  label.className = 'report-player-field';
  const caption = document.createElement('span');
  caption.textContent = text;
  label.append(caption, control);
  return label;
}

function option(value: string, text: string): HTMLOptionElement {
  const element = document.createElement('option');
  element.value = value;
  element.textContent = text;
  return element;
}

function profileLink(handle: string, text: string, locale: Locale): HTMLAnchorElement {
  const link = document.createElement('a');
  link.href = localizedHref(`/@/${encodeURIComponent(handle)}`, locale);
  link.textContent = text;
  return link;
}
