import {
  buildChallengeBoard,
  buildChallengeTerms,
  buildTargetStatus,
  type ChallengeView,
  canShareChallenge,
  challengeShareLink,
  copyChallengeLink,
  shareChallengeLink,
  withdrawChallenge,
} from './challenge-accept.js';
import { t } from './i18n/catalog.js';
import { currentLocale, type Locale } from './i18n/locale.js';
import { buildSetupDialog, type SetupDialog } from './setup-dialog.js';

// What the sender sees after a challenge goes out: they stay where they were
// (a profile, a hover card, Recent opponents) and this sheet confirms it. The
// shared setup dialog frame (setup-dialog.ts): a centred card on a desktop, a
// sheet from the bottom edge on a phone. It holds what /challenge/:id gives
// its creator (the terms, the board, whether we emailed them, Copy link,
// Share, Withdraw) without a raw link field; that page still opens from the
// email and from the sender's list of open challenges.

export type SentChallenge = {
  id: string;
  gameSpecId: string;
  daysPerMove: number;
  preferredColor: 'first' | 'second' | 'random';
  rated: boolean;
  targetHandle: string;
  targetName?: string;
};

export function openChallengeSentDialog(sent: SentChallenge, locale?: Locale): SetupDialog {
  const lang = locale ?? currentLocale();
  document.querySelector<HTMLDialogElement>('dialog[data-challenge-sent]')?.remove();

  const name = `@${sent.targetHandle}`;
  const view: ChallengeView = {
    id: sent.id,
    gameSpecId: sent.gameSpecId,
    daysPerMove: sent.daysPerMove,
    preferredColor: sent.preferredColor,
    visibility: 'private',
    challengerName: null,
    isMine: true,
    canAccept: false,
    canDecline: false,
    expired: false,
    rated: sent.rated,
    targetName: sent.targetName ?? null,
    targetHandle: sent.targetHandle,
  };
  const link = challengeShareLink(sent.id);

  const panel = document.createElement('section');
  panel.className =
    'correspondence-panel correspondence-seek landing-setup-dialog--open challenge-sent';
  const header = document.createElement('div');
  header.className = 'landing-setup-header';
  const heading = document.createElement('h2');
  heading.className = 'landing-setup-title';
  // The handle wraps as one piece: "@player-" then "jwxxs" on the next line
  // reads as two names. It breaks inside only when it is wider than the line.
  const handle = document.createElement('span');
  handle.className = 'challenge-sent-name';
  handle.textContent = name;
  const [before = '', after = ''] = t('challenge.sentTitle', { name: '\u0000' }, lang).split(
    '\u0000',
  );
  heading.append(before, handle, after);
  header.append(heading);

  const summary = document.createElement('div');
  summary.className = 'challenge-sent-summary';
  const side = sent.preferredColor === 'second' ? 'second' : 'first';
  const board = buildChallengeBoard(sent.gameSpecId, side, 'challenge-board challenge-sent-board');
  const text = document.createElement('div');
  text.className = 'challenge-sent-text';
  text.append(buildChallengeTerms(view));
  summary.append(board, text);

  // Shown only when the browser refuses the clipboard, so a manual copy is
  // still one long-press away.
  const fallback = document.createElement('input');
  fallback.className = 'challenge-share-link challenge-sent-fallback';
  fallback.readOnly = true;
  fallback.value = link;
  fallback.hidden = true;
  fallback.setAttribute('aria-label', t('challenge.copyLink', {}, lang));
  fallback.addEventListener('focus', () => fallback.select());

  const actions = document.createElement('div');
  actions.className = 'landing-setup-actions setup-dialog-actions challenge-sent-actions';

  const shareRow = document.createElement('div');
  shareRow.className = 'challenge-sent-share';
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'landing-setup-start';
  copy.dataset.challengeCopy = '';
  copy.textContent = t('challenge.copyLink', {}, lang);
  const copyLink = (): Promise<void> =>
    copyChallengeLink(link, (copied) => {
      if (copied) {
        copy.textContent = t('challenge.copied', {}, lang);
        return;
      }
      fallback.hidden = false;
      fallback.focus();
      fallback.select();
    });
  copy.addEventListener('click', () => void copyLink());
  shareRow.append(copy);
  if (canShareChallenge()) {
    const share = document.createElement('button');
    share.type = 'button';
    share.className = 'challenge-sent-secondary';
    share.dataset.challengeShare = '';
    share.textContent = t('challenge.share', {}, lang);
    share.addEventListener('click', () => void shareChallengeLink(link, copyLink));
    shareRow.append(share);
  }
  shareRow.classList.toggle('has-share', shareRow.childElementCount > 1);

  const status = document.createElement('p');
  status.className = 'correspondence-form-status is-error';
  status.setAttribute('role', 'status');
  status.hidden = true;

  const footer = document.createElement('div');
  footer.className = 'challenge-sent-footer';
  const withdraw = document.createElement('button');
  withdraw.type = 'button';
  withdraw.className = 'challenge-sent-withdraw';
  withdraw.dataset.withdrawChallenge = '';
  withdraw.textContent = t('challenge.withdrawChallenge', {}, lang);
  const done = document.createElement('button');
  done.type = 'button';
  done.className = 'challenge-sent-secondary challenge-sent-done';
  done.dataset.setupDialogCancel = '';
  done.textContent = t('challenge.done', {}, lang);
  footer.append(withdraw, done);

  actions.append(shareRow, fallback, status, footer);
  panel.append(header, summary, actions);

  withdraw.addEventListener('click', () => {
    withdraw.disabled = true;
    status.hidden = true;
    void withdrawChallenge(sent.id).then((gone) => {
      if (!gone) {
        status.textContent = t('challenge.couldNotCancel', {}, lang);
        status.hidden = false;
        withdraw.disabled = false;
        return;
      }
      heading.textContent = t('challenge.withdrawnByYou', {}, lang);
      const note = document.createElement('p');
      note.className = 'challenge-subhead';
      note.textContent = t('challenge.withdrawnByYouBody', { name }, lang);
      text.replaceChildren(note);
      shareRow.remove();
      fallback.remove();
      withdraw.remove();
      done.focus();
    });
  });

  const setup = buildSetupDialog(panel, { className: 'challenge-sent-dialog', locale: lang });
  const { dialog } = setup;
  dialog.dataset.challengeSent = '';
  dialog.addEventListener('close', () => dialog.remove());

  // Whether we emailed them is decided by the server on create (#1057); the
  // creator's read of the challenge says which.
  void fetch(`/api/correspondence/seeks/${encodeURIComponent(sent.id)}`)
    .then(async (res) => (res.ok ? ((await res.json()) as ChallengeView) : null))
    .then((read) => {
      if (!read || !withdraw.isConnected) return;
      const line = buildTargetStatus({ ...view, ...read });
      if (line) text.append(line);
    })
    .catch(() => {});

  document.body.append(dialog);
  setup.open();
  copy.focus();
  return setup;
}
