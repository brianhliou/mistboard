// The homepage's "Next level" button (#1450, decided 2026-12-17): under Play a
// game, only when this device's last finished game was a win against a ladder
// bot with a stronger rung above it. One click starts that game against the
// next rung at the same pace. Hidden after a loss, a draw, a game against a
// person, an off-ladder bot or the top rung (nextLevelTarget).
import { bindBotPlayControl } from './bot-play.js';
import { variantDisplayLabel } from './game-display.js';
import { t } from './i18n/catalog.js';
import { currentLocale, type Locale } from './i18n/locale.js';
import {
  type LastFinishedGame,
  lastFinishedGame,
  type NextLevelTarget,
  nextLevelTarget,
} from './last-finished-game.js';
import { buildUiIcon } from './ui-icon.js';

export function buildLandingNextLevel(
  locale: Locale = currentLocale(),
  game: LastFinishedGame | null = lastFinishedGame(),
): HTMLButtonElement | null {
  const target = nextLevelTarget(game);
  if (!target) return null;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'landing-play-action landing-play-action-dobutsu landing-next-level';
  button.dataset.nextEngineId = target.engineId;
  button.dataset.gameSpecId = target.gameSpecId;

  const icon = document.createElement('span');
  icon.className = 'landing-play-icon landing-play-icon-dobutsu';
  icon.setAttribute('aria-hidden', 'true');
  icon.append(buildUiIcon('next-level'));

  const label = document.createElement('span');
  label.className = 'landing-next-level-label';
  const title = document.createElement('span');
  title.className = 'landing-next-level-title';
  const sub = document.createElement('span');
  sub.className = 'landing-next-level-sub';
  sub.textContent = nextLevelSubline(target, locale);
  label.append(title, sub);
  button.append(icon, label);

  const idleTitle = t('play.nextLevel', {}, locale);
  title.textContent = idleTitle;
  bindBotPlayControl(
    button,
    () => ({
      engineId: target.engineId,
      gameSpecId: target.gameSpecId,
      ...(target.timeControl ? { timeControl: target.timeControl } : {}),
      preferredColor: 'random',
    }),
    {
      source: 'home-next-level',
      onStateChange: (state) => {
        title.textContent =
          state === 'pending'
            ? t('lobby.botStarting', {}, locale)
            : state === 'error'
              ? t('lobby.botStartFailed', {}, locale)
              : idleTitle;
      },
    },
  );
  return button;
}

export function nextLevelSubline(target: NextLevelTarget, locale: Locale): string {
  return t(
    'play.nextLevelTarget',
    { variant: variantDisplayLabel(target.gameSpecId, locale), bot: target.botName },
    locale,
  );
}
