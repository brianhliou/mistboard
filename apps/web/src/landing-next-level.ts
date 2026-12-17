// The homepage's "Next level" button (#1450, decided 2026-12-17): under Play a
// game, only when this device's last finished game was a win against a ladder
// bot with a stronger rung above it. It names the next bot and the win it
// follows, and a click opens the game setup on that bot at the same pace, so
// the player sees what they are starting before pressing Start. Hidden after a
// loss, a draw, a game against a person, an off-ladder bot or the top rung
// (nextLevelTarget).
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
  openSetup: (target: NextLevelTarget) => void,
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
  title.textContent = t('play.nextLevel', { bot: target.botName }, locale);
  const sub = document.createElement('span');
  sub.className = 'landing-next-level-sub';
  sub.textContent = nextLevelSubline(target, locale);
  label.append(title, sub);
  button.append(icon, label);

  button.addEventListener('click', () => openSetup(target));
  return button;
}

export function nextLevelSubline(target: NextLevelTarget, locale: Locale): string {
  return t(
    'play.nextLevelTarget',
    { variant: variantDisplayLabel(target.gameSpecId, locale), bot: target.beatenBotName },
    locale,
  );
}
