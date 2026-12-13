// Custom time (#1375): the two sliders that stand in for the preset chips in the
// "Play a game" window's Time control row. Casual bot and invite-link games
// only; landing-play.ts decides when the row may show them, and the server
// refuses a custom pace everywhere else. A bot whose engine has a pace floor
// (the Fog bots, 5+5) gets sliders that start at that floor.
import type { TimeClass } from '@mistboard/game';
import {
  engineMinIncrementMs,
  engineMinInitialMs,
  startClockLabel,
  TIME_CONTROLS,
  timeClassForPace,
} from '@mistboard/game/time-controls';
import type { I18nKey } from './i18n/catalog.js';
import { t } from './i18n/catalog.js';
import type { Locale } from './i18n/locale.js';

export type CustomPace = { initialMs: number; incrementMs: number };

const MINUTE_MS = 60_000;

// One slider step per entry, so the spacing is even under the thumb while the
// times are fine at the short end and coarse at the long end: 1 to 60 minutes is
// one drag, and the first five minutes get as much room as the last two hours.
// Every entry is a time people play. Both lists hold every preset's numbers,
// because the sliders open on the pace that was picked, and both stay inside the
// server's room clock range (10 seconds to 180 minutes, up to 60 seconds a move).
export const CUSTOM_INITIAL_STEPS_MS: readonly number[] = [
  0.5, 1, 1.5, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 45, 60, 90, 120, 180,
].map((minutes) => minutes * MINUTE_MS);

export const CUSTOM_INCREMENT_STEPS_MS: readonly number[] = [
  0, 1, 2, 3, 5, 8, 10, 12, 15, 20, 25, 30, 45, 60,
].map((seconds) => seconds * 1_000);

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
 *  variant that offers all of the presets to a casual human game. A bot with a
 *  pace floor still takes one, above the floor (customPaceFloor). */
export function variantTakesCustomPace(offeredPresetIds: ReadonlySet<string>): boolean {
  return TIME_CONTROLS.every((preset) => offeredPresetIds.has(preset.id));
}

/** The slowest the sliders may go for this game: the engine's floor for a bot
 *  game (Fog: 5 minutes and 5 s a move, #283), no floor for a human one. The
 *  create route refuses the same paces (isAllowedEngineTimeControl). */
export function customPaceFloor(gameSpecId: string, mode: string): CustomPace {
  return mode === 'pve'
    ? {
        initialMs: engineMinInitialMs(gameSpecId),
        incrementMs: engineMinIncrementMs(gameSpecId),
      }
    : { initialMs: 0, incrementMs: 0 };
}

export type PaceSliders = {
  element: HTMLElement;
  pace(): CustomPace;
  setPace(pace: CustomPace): void;
  /** Hold both sliders at or above this pace. The pace last asked for is kept,
   *  so lowering the floor again brings it back. */
  setFloor(floor: CustomPace): void;
  /** The speed the current pace counts as, in the reader's language. */
  speedLabel(): string;
  focus(): void;
};

export function buildPaceSliders(options: {
  locale: Locale;
  initial: CustomPace;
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

  const pace = (): CustomPace => ({ initialMs: minutes.value(), incrementMs: seconds.value() });
  const speedLabel = () => {
    const { initialMs, incrementMs } = pace();
    return t(TIME_CLASS_LABEL_KEYS[timeClassForPace(initialMs, incrementMs)], {}, locale);
  };
  const sync = () => {
    const label = speedLabel();
    speed.textContent = label;
    minutes.show(startClockLabel(minutes.value()), label);
    seconds.show(String(seconds.value() / 1_000), label);
  };
  // The pace last asked for, by a drag or by setPace; a floor never overwrites it.
  let wanted: CustomPace = options.initial;
  for (const slider of [minutes, seconds]) {
    slider.input.addEventListener('input', () => {
      wanted = pace();
      sync();
      options.onChange();
    });
  }
  const setPace = (next: CustomPace) => {
    wanted = next;
    minutes.setValue(next.initialMs);
    seconds.setValue(next.incrementMs);
    sync();
  };
  const setFloor = (floor: CustomPace) => {
    const keep = wanted;
    minutes.setMin(floor.initialMs);
    seconds.setMin(floor.incrementMs);
    setPace(keep);
  };
  setPace(options.initial);

  element.append(back, minutes.element, seconds.element, speed);
  return { element, pace, setPace, setFloor, speedLabel, focus: () => minutes.input.focus() };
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

  // The first step the slider may reach. The input's own min carries it, so the
  // thumb's travel starts there; reads clamp too, for a value set before it.
  let minIndex = 0;
  const index = () => Math.max(minIndex, Number(input.value));
  return {
    element,
    input,
    value: () => steps[index()]!,
    setValue(value: number) {
      // The closest step, so a pace the list does not hold still lands near it.
      let best = minIndex;
      for (let i = minIndex + 1; i < steps.length; i++) {
        if (Math.abs(steps[i]! - value) < Math.abs(steps[best]! - value)) best = i;
      }
      input.value = String(best);
    },
    setMin(value: number) {
      const at = steps.findIndex((step) => step >= value);
      minIndex = at === -1 ? steps.length - 1 : at;
      input.min = String(minIndex);
    },
    show(value: string, speed: string) {
      shown.textContent = value;
      input.setAttribute('aria-valuetext', `${value}, ${speed}`);
      const span = steps.length - 1 - minIndex;
      track.style.setProperty('--pace-fill', String(span > 0 ? (index() - minIndex) / span : 1));
    },
  };
}
