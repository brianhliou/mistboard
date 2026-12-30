// Custom time (#1375): the two sliders that stand in for the preset chips in the
// "Play a game" window's Time control row. Casual bot and invite-link games
// only; landing-play.ts decides when the row may show them, and the server
// refuses a custom pace everywhere else. The Fog bots take 5+5 and 10+5 only
// (#1431), so a Fog bot game never shows them.
import type { TimeClass } from '@mistboard/game';
import {
  CUSTOM_INCREMENT_STEPS_MS,
  CUSTOM_INITIAL_STEPS_MS,
  engineIncrementFloor,
  startClockLabel,
  TIME_CONTROLS,
  timeClassForPace,
} from '@mistboard/game/time-controls';
import type { I18nKey } from './i18n/catalog.js';
import { t } from './i18n/catalog.js';
import type { Locale } from './i18n/locale.js';

export type CustomPace = { initialMs: number; incrementMs: number };

// The sliders' steps live with the clocks (@mistboard/game), where the rule that
// decides which of them a bot can play reads them too.
export { CUSTOM_INCREMENT_STEPS_MS, CUSTOM_INITIAL_STEPS_MS };

const TIME_CLASS_LABEL_KEYS: Record<TimeClass, I18nKey> = {
  bullet: 'live.timeClassBullet',
  blitz: 'live.timeClassBlitz',
  rapid: 'live.timeClassRapid',
  classical: 'live.timeClassClassical',
};

/** A stored custom pace, or undefined for anything the sliders cannot show. */
export function normalizeStoredCustomPace(value: unknown): CustomPace | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { initialMs, incrementMs } = value as Record<string, unknown>;
  if (typeof initialMs !== 'number' || typeof incrementMs !== 'number') return undefined;
  return CUSTOM_INITIAL_STEPS_MS.includes(initialMs) &&
    CUSTOM_INCREMENT_STEPS_MS.includes(incrementMs)
    ? { initialMs, incrementMs }
    : undefined;
}

/** Whether a variant's casual bot and invite games take a custom pace: every
 *  variant that offers all of the presets to a casual human game. A bot limited
 *  to some presets (Fog, engineTimeControlIds) takes none; landing-play.ts
 *  checks that apart. */
export function variantTakesCustomPace(offeredPresetIds: ReadonlySet<string>): boolean {
  return TIME_CONTROLS.every((preset) => offeredPresetIds.has(preset.id));
}

export type PaceSliders = {
  element: HTMLElement;
  pace(): CustomPace;
  setPace(pace: CustomPace): void;
  /** Reads `floor` again: call it when the opponent or the variant changes. */
  refresh(): void;
  /** The speed the current pace counts as, in the reader's language. */
  speedLabel(): string;
  focus(): void;
};

/** The least seconds a move the sliders may show, and the line that says why. */
export type PaceFloor = { incrementMs: number; reason: string };

/**
 * The floor under the sliders for a game against this bot: the seconds a move
 * it needs at this starting clock (engineIncrementFloor, the rule the server
 * refuses by), named after the bot. Null when it plays the clock as it is.
 */
export function botPaceFloor(
  bot: { gameSpecId: string; engineId: string | undefined; name: string },
  initialMs: number,
  locale: Locale,
): PaceFloor | null {
  const floor = engineIncrementFloor(bot.gameSpecId, bot.engineId, initialMs);
  if (!floor) return null;
  // "1 second", "5 minutes". Chinese has no plural: the short form is the everyday
  // one (1秒, not 1秒钟), set without the space Intl gives it in zh-Hant.
  const amount = (value: number, unit: 'second' | 'minute') =>
    locale === 'en'
      ? new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'long' }).format(value)
      : new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'short' })
          .format(value)
          .replace(/\s/g, '');
  const seconds = amount(floor.incrementMs / 1_000, 'second');
  const reason =
    floor.untilInitialMs === null
      ? t('setup.botNeedsSeconds', { bot: bot.name, seconds }, locale)
      : t(
          'setup.botNeedsSecondsUnder',
          { bot: bot.name, seconds, minutes: amount(floor.untilInitialMs / 60_000, 'minute') },
          locale,
        );
  return { incrementMs: floor.incrementMs, reason };
}

let floorNoteCount = 0;

export function buildPaceSliders(options: {
  locale: Locale;
  initial: CustomPace;
  /** The least seconds a move at this starting clock, or null for no floor. The
   *  seconds slider is moved up to it and the line under the sliders says why. */
  floor?(initialMs: number): PaceFloor | null;
  onChange(): void;
  onBack(): void;
}): PaceSliders {
  const { locale } = options;
  const element = document.createElement('div');
  element.className = 'landing-pace-sliders';
  element.setAttribute('role', 'group');
  element.setAttribute('aria-label', t('setup.customTime', {}, locale));

  const back = document.createElement('button');
  back.type = 'button';
  back.className = 'landing-pace-back';
  back.setAttribute('aria-label', t('setup.customBack', {}, locale));
  back.title = t('setup.customBack', {}, locale);
  const chevron = document.createElement('span');
  chevron.setAttribute('aria-hidden', 'true');
  chevron.textContent = '‹';
  back.append(chevron);
  back.addEventListener('click', () => options.onBack());

  const minutes = buildStepSlider(t('setup.customMinutes', {}, locale), CUSTOM_INITIAL_STEPS_MS);
  const seconds = buildStepSlider(t('setup.customSeconds', {}, locale), CUSTOM_INCREMENT_STEPS_MS);

  const speed = document.createElement('span');
  speed.className = 'landing-pace-speed';
  // The sliders' own value text already says it.
  speed.setAttribute('aria-hidden', 'true');

  // Says why the seconds slider will not go lower. It stays in the page while
  // empty, so a screen reader hears it when it fills; the slider names it too.
  const floorNote = document.createElement('p');
  floorNote.className = 'landing-pace-floor';
  floorNote.id = `landing-pace-floor-${++floorNoteCount}`;
  floorNote.setAttribute('role', 'status');
  seconds.input.setAttribute('aria-describedby', floorNote.id);

  const pace = (): CustomPace => ({ initialMs: minutes.value(), incrementMs: seconds.value() });
  const speedLabel = () => {
    const { initialMs, incrementMs } = pace();
    return t(TIME_CLASS_LABEL_KEYS[timeClassForPace(initialMs, incrementMs)], {}, locale);
  };
  const sync = () => {
    const floor = options.floor?.(minutes.value()) ?? null;
    if (floor && seconds.value() < floor.incrementMs) seconds.setValue(floor.incrementMs);
    const reason = floor && seconds.value() === floor.incrementMs ? floor.reason : '';
    if (floorNote.textContent !== reason) floorNote.textContent = reason;
    const label = speedLabel();
    speed.textContent = label;
    minutes.show(startClockLabel(minutes.value()), label);
    seconds.show(String(seconds.value() / 1_000), label);
  };
  for (const slider of [minutes, seconds]) {
    slider.input.addEventListener('input', () => {
      sync();
      options.onChange();
    });
  }
  const setPace = (next: CustomPace) => {
    minutes.setValue(next.initialMs);
    seconds.setValue(next.incrementMs);
    sync();
  };
  setPace(options.initial);

  element.append(back, minutes.element, seconds.element, speed, floorNote);
  return {
    element,
    pace,
    setPace,
    refresh: sync,
    speedLabel,
    focus: () => minutes.input.focus(),
  };
}

function buildStepSlider(name: string, steps: readonly number[]) {
  const element = document.createElement('label');
  element.className = 'landing-pace-slider';
  const heading = document.createElement('span');
  heading.className = 'landing-pace-slider-name';
  heading.textContent = name;
  const shown = document.createElement('b');
  shown.className = 'landing-pace-slider-value';
  // The input carries the value for a screen reader; without this the label
  // would read it as part of the slider's name.
  shown.setAttribute('aria-hidden', 'true');
  const head = document.createElement('span');
  head.className = 'landing-pace-slider-head';
  head.append(heading, shown);

  const input = document.createElement('input');
  input.type = 'range';
  input.min = '0';
  input.max = String(steps.length - 1);
  input.step = '1';
  const track = document.createElement('span');
  track.className = 'landing-pace-track';
  track.append(input);
  element.append(head, track);

  return {
    element,
    input,
    value: () => steps[Number(input.value)]!,
    setValue(value: number) {
      // The closest step, so a pace the list does not hold still lands near it.
      let best = 0;
      for (let i = 1; i < steps.length; i++) {
        if (Math.abs(steps[i]! - value) < Math.abs(steps[best]! - value)) best = i;
      }
      input.value = String(best);
    },
    show(value: string, speed: string) {
      shown.textContent = value;
      input.setAttribute('aria-valuetext', `${value}, ${speed}`);
      track.style.setProperty('--pace-fill', String(Number(input.value) / (steps.length - 1)));
    },
  };
}
