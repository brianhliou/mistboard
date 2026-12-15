import { trackCorrespondenceSeekPosted } from './analytics.js';
import { targetedChallengeRequestBody } from './challenge-model.js';
import { openChallengeSentDialog } from './challenge-sent.js';
import { type FirstMoveOwedFailure, renderFirstMoveOwed } from './correspondence-first-move.js';
import { t } from './i18n/catalog.js';
import { currentLocale, type Locale } from './i18n/locale.js';
import { isCorrespondenceRatedModeEnabled } from './rated-flag.js';
import { isRatedPairNotCountedError } from './seek-accept.js';
import {
  buildCorrespondenceTerms,
  buildSetupActions,
  buildSetupDialog,
  buildSetupPanel,
} from './setup-dialog.js';
import { webVariantOfferedInMenu } from './variant-tenant/registry.js';

// The dialog to send a directed correspondence challenge to one player (from
// their profile or the hover user-card). It is the shared setup dialog
// (setup-dialog.ts), the one Post a seek and Play the host use: the game, the
// days per move, the side and Casual or Rated. It posts to
// /api/correspondence/seeks with the target's handle; the server resolves it to
// a private, directed seek. The sender stays where they are and the sent
// confirmation (challenge-sent.ts) replaces the form; the target sees it in
// their incoming challenges.
export function openChallengeDialog(opts: {
  handle: string;
  displayName?: string;
  locale?: Locale;
}): void {
  const locale = opts.locale ?? currentLocale();
  const name = opts.displayName?.trim() || opts.handle;

  document.querySelector<HTMLDialogElement>('dialog[data-challenge-dialog]')?.remove();

  const { panel, form } = buildSetupPanel(t('challenge.title', { name }, locale), {
    className: 'challenge-setup',
  });
  // Tenant-gated variants join for accounts the live menu offers them to.
  // The server independently rechecks both accounts on create and accept.
  const terms = buildCorrespondenceTerms({ locale });
  const actions = buildSetupActions(t('challenge.send', {}, locale), locale);
  const { submit, status, showStatus } = actions;

  const accordion = document.createElement('div');
  accordion.className = 'landing-setup-accordion';
  accordion.append(
    terms.rows.variant.wrapper,
    terms.rows.days.wrapper,
    terms.rows.side.wrapper,
    terms.rows.gameType.wrapper,
  );
  form.append(accordion, actions.root);

  const setup = buildSetupDialog(panel, { className: 'challenge-dialog', locale });
  const { dialog } = setup;
  dialog.dataset.challengeDialog = '';

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const gameSpecId = terms.variant();
    const daysPerMove = terms.daysPerMove();
    const preferredColor = terms.side();
    const request = targetedChallengeRequestBody(
      {
        handle: opts.handle,
        gameSpecId,
        daysPerMove,
        preferredColor,
        rated: terms.rated(),
      },
      isCorrespondenceRatedModeEnabled(),
      webVariantOfferedInMenu,
    );
    if (!request.ok) {
      showStatus(t('challenge.errorGeneric', {}, locale), true);
      return;
    }
    submit.disabled = true;
    status.hidden = true;
    void fetch('/api/correspondence/seeks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request.body),
    })
      .then(async (res) => {
        const body = (await res.json().catch(() => null)) as
          | ({
              challengeUrl?: string;
              seek?: { id?: string };
              error?: string;
            } & FirstMoveOwedFailure)
          | null;
        if (res.ok && body?.challengeUrl) {
          trackCorrespondenceSeekPosted({
            gameSpecId,
            daysPerMove,
            kind: 'direct',
            surface: 'profile',
          });
          const seekId = body.seek?.id;
          if (!seekId) {
            location.href = body.challengeUrl;
            return;
          }
          // The sender stays on the page; the confirmation takes over from the form.
          setup.close();
          openChallengeSentDialog(
            {
              id: seekId,
              gameSpecId,
              daysPerMove,
              preferredColor,
              rated: request.body.rated === true,
              targetHandle: opts.handle,
              targetName: opts.displayName,
            },
            locale,
          );
          return;
        }
        if (renderFirstMoveOwed(status, body, locale)) {
          status.classList.add('is-error');
          status.hidden = false;
        } else {
          showStatus(challengeErrorText(res.status, body?.error, name, locale), true);
        }
        submit.disabled = false;
      })
      .catch(() => {
        showStatus(t('challenge.errorGeneric', {}, locale), true);
        submit.disabled = false;
      });
  });

  dialog.addEventListener('close', () => {
    terms.dispose();
    dialog.remove();
  });

  document.body.append(dialog);
  setup.open();
  submit.focus();
}

function challengeErrorText(
  status: number,
  code: string | undefined,
  name: string,
  locale: Locale,
): string {
  if (status === 401) return t('challenge.errorSignIn', {}, locale);
  if (code === 'seek_limit_reached') return t('challenge.errorLimit', {}, locale);
  if (code === 'challenge_blocked') return t('challenge.errorBlocked', { name }, locale);
  if (isRatedPairNotCountedError(code)) return t('live.rejectedRatedCountedAccount', {}, locale);
  return t('challenge.errorGeneric', {}, locale);
}
