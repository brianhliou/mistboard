import {
  buildHostPhoto,
  type HostInfo,
  hostDisplayName,
  hostRefusalText,
} from './correspondence-host.js';
import { t } from './i18n/catalog.js';
import type { Locale } from './i18n/locale.js';
import { startOptionButton } from './setup-panel-parts.js';

/** Whether the Play row shows: Online, by correspondence, the host offer on, and
 *  the viewer is not the host and shares at least one variant with him. */
export function landingHostRowVisible(state: {
  mode: string;
  timeMode: 'realtime' | 'correspondence';
  info: HostInfo | null;
  offeredSpecIds: readonly string[];
}): boolean {
  return (
    state.mode === 'lobby' &&
    state.timeMode === 'correspondence' &&
    state.info !== null &&
    state.info.isHost !== true &&
    state.offeredSpecIds.length > 0
  );
}

/** The Play row of Find opponent by correspondence: Anyone (an open seek, what
 *  this dialog posts) or the site's author, whose game is picked in his own
 *  window (play-host-dialog.ts). */
export function buildLandingHostOpponent(options: {
  locale: Locale;
  onPlayHost(info: HostInfo): void;
}) {
  const { locale } = options;
  let info: HostInfo | null = null;

  const section = document.createElement('div');
  section.className = 'landing-setup-section';
  section.hidden = true;
  section.style.display = 'none';
  const choices = document.createElement('div');
  choices.className = 'landing-start-options landing-host-opponent';
  choices.setAttribute('role', 'group');
  choices.setAttribute('aria-label', t('setup.playWith', {}, locale));
  const anyone = startOptionButton(t('setup.playAnyone', {}, locale), true);
  anyone.dataset.playWith = 'anyone';
  const host = startOptionButton('', false);
  host.dataset.playWith = 'host';
  host.setAttribute('aria-haspopup', 'dialog');
  for (const button of [anyone, host]) {
    button.removeAttribute('role');
    button.removeAttribute('aria-checked');
  }
  anyone.setAttribute('aria-current', 'true');
  choices.append(anyone, host);
  section.append(choices);

  // A capped offer still shows the author, disabled, with the reason on the button.
  const refusal = (): string | null =>
    info && info.canPlay === false && info.isHost !== true ? (info.reason ?? 'host_full') : null;

  const renderHost = () => {
    const photo = buildHostPhoto(24, 'landing-host-opponent-photo');
    const text = document.createElement('span');
    text.className = 'landing-host-opponent-text';
    const name = document.createElement('span');
    name.className = 'landing-start-option-text';
    name.textContent = info ? hostDisplayName(info) : '';
    text.append(name);
    const reason = refusal();
    if (reason && info) {
      const hint = document.createElement('small');
      hint.className = 'landing-setup-option-hint';
      hint.textContent =
        reason === 'host_spec_active'
          ? t('setup.hostAllSpecsActiveShort', {}, locale)
          : reason === 'player_limit_reached'
            ? t('setup.hostPlayerLimitShort', { limit: info.limits.perPlayer ?? 1 }, locale)
            : t('setup.hostFullShort', {}, locale);
      text.append(hint);
      host.title = hostRefusalText(reason, info, undefined, locale);
    } else {
      host.removeAttribute('title');
    }
    host.replaceChildren(photo, text);
    host.disabled = reason !== null;
    host.classList.toggle('landing-host-opponent-capped', reason !== null);
  };
  host.addEventListener('click', () => {
    if (info && !host.disabled) options.onPlayHost(info);
  });
  renderHost();

  return {
    section,
    setInfo(next: HostInfo | null) {
      info = next;
      renderHost();
    },
    info: () => info,
    summary: () => t('setup.playAnyone', {}, locale),
  };
}
