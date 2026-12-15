import type { GameSpecId } from '@mistboard/game';
import { canonicalVariantOrderIndex } from '@mistboard/game/game-specs';
import { DAYS_PER_MOVE_OPTIONS, DEFAULT_DAYS_PER_MOVE } from '@mistboard/game/time-controls';
import './landing-play.css';
import './setup-dialog.css';
import {
  type CorrespondenceGameType,
  rememberCorrespondenceGameType,
  storedCorrespondenceGameType,
} from './correspondence-game-type.js';
import {
  correspondenceRatedAvailable,
  correspondenceSpecIdsFor,
  type SeekPreferredColor,
} from './correspondence-model.js';
import { firstMoverColorName, secondMoverColorName, variantDisplayLabel } from './game-display.js';
import { t } from './i18n/catalog.js';
import type { Locale } from './i18n/locale.js';
import { isCorrespondenceRatedModeEnabled, onRatedModeChange } from './rated-flag.js';
import {
  buildSetupRowSection,
  colorOptionButton,
  landingGameSpecCapabilities,
  type SetupColorPreference,
  type SetupSection,
  startOptionButton,
  updateColorOptionButton,
  variantCardButton,
} from './setup-panel-parts.js';
import { renderVariantMarker } from './variant-markers.js';
import { webVariantOfferedInMenu } from './variant-tenant/registry.js';
import { variantMiniIdForGameSpec } from './variants.js';

// The one setup dialog for a correspondence game: Post a seek, Play the host,
// and Challenge a player all build their dialog from these parts, so the
// title, the rows (the Play a game panel's open layout, landing-play.css), the
// spacing, the button row and the phone sheet cannot drift apart. The frame,
// heading and phone sheet are styled in setup-dialog.css.

// A choice drawn as one of the Play a game panel's option groups (landing-play.css):
// a bordered track whose picked option is a green tint with a green ring.
export type OptionGroup<T extends string> = {
  root: HTMLElement;
  value: () => T;
  button: (value: T) => HTMLButtonElement | undefined;
  // Select a value programmatically (no onChange), and disable one option.
  select: (value: T) => void;
  setDisabled: (value: T, disabled: boolean) => void;
};

export function buildOptionGroup<T extends string>(
  className: string,
  label: string,
  options: readonly { value: T; button: HTMLButtonElement }[],
  initial: T,
  onChange?: (value: T) => void,
): OptionGroup<T> {
  const group = document.createElement('div');
  group.className = className;
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', label);
  // As many equal columns as options (the shared rule is two).
  group.style.gridTemplateColumns = `repeat(${options.length}, minmax(0, 1fr))`;
  let current = initial;
  const buttons = new Map<T, HTMLButtonElement>();
  const paint = (): void => {
    for (const [value, button] of buttons) {
      const on = value === current;
      button.classList.toggle('selected', on);
      button.setAttribute('aria-checked', String(on));
    }
  };
  for (const { value, button } of options) {
    button.dataset.value = value;
    button.addEventListener('click', () => {
      if (current === value) return;
      current = value;
      paint();
      onChange?.(current);
    });
    buttons.set(value, button);
    group.append(button);
  }
  paint();
  return {
    root: group,
    value: () => current,
    button: (value) => buttons.get(value),
    select: (value) => {
      if (!buttons.has(value)) return;
      current = value;
      paint();
    },
    setDisabled: (value, disabled) => {
      const button = buttons.get(value);
      if (button) button.disabled = disabled;
    },
  };
}

/** Correspondence variants this account is offered, in the canonical shelf order
 *  Play a game uses, so the tiles sit where the homepage puts them. */
export function correspondenceSetupSpecIds(): string[] {
  return [...correspondenceSpecIdsFor(webVariantOfferedInMenu)].sort(
    (a, b) =>
      canonicalVariantOrderIndex(a as GameSpecId) - canonicalVariantOrderIndex(b as GameSpecId),
  );
}

// The side a seek asks for, as the piece colour the Play a game side buttons draw.
export function seekSideColor(
  preference: SeekPreferredColor,
  gameSpecId: string,
): SetupColorPreference {
  if (preference === 'random') return 'random';
  const capabilities = landingGameSpecCapabilities(gameSpecId as GameSpecId);
  return preference === 'first' ? capabilities.firstColor : capabilities.secondColor;
}

export function seekSideLabel(preference: SeekPreferredColor, gameSpecId: string): string {
  if (preference === 'first') return firstMoverColorName(gameSpecId);
  if (preference === 'second') return secondMoverColorName(gameSpecId);
  return t('correspondence.sideRandom');
}

export type SeekVariantPicker = { root: HTMLElement; value: () => string };

// The variant, as Play a game picks it: a grid of its tiles, and for a phone one
// row over a native select (its own picker sheet).
export function buildSeekVariantPicker(
  specIds: readonly string[],
  initial: string,
  locale: Locale,
  onChange: (specId: string) => void,
): SeekVariantPicker {
  let current = initial;
  const section = document.createElement('div');
  section.className = 'correspondence-seek-variant';
  const grid = document.createElement('div');
  grid.className = 'landing-variant-grid';
  grid.setAttribute('role', 'radiogroup');
  grid.setAttribute('aria-label', t('correspondence.variantLabel'));
  const cards = new Map<string, HTMLButtonElement>();
  const row = document.createElement('label');
  row.className = 'landing-variant-row correspondence-seek-variant-row';
  const rowThumb = document.createElement('span');
  rowThumb.className = 'landing-variant-row-thumb';
  rowThumb.setAttribute('aria-hidden', 'true');
  const rowName = document.createElement('span');
  rowName.className = 'landing-variant-row-name';
  const rowChevron = document.createElement('span');
  rowChevron.className = 'landing-variant-row-chevron';
  rowChevron.setAttribute('aria-hidden', 'true');
  rowChevron.textContent = '›';
  const select = document.createElement('select');
  select.className = 'correspondence-seek-variant-select';
  select.setAttribute('aria-label', t('correspondence.variantLabel'));
  const paint = (): void => {
    for (const [specId, card] of cards) {
      const on = specId === current;
      card.classList.toggle('selected', on);
      card.setAttribute('aria-checked', String(on));
    }
    const label = variantDisplayLabel(current);
    rowName.textContent = label;
    const miniId = variantMiniIdForGameSpec(current as GameSpecId);
    rowThumb.innerHTML = miniId ? renderVariantMarker(miniId, { size: 100, label }) : '';
  };
  const set = (specId: string): void => {
    if (!specIds.includes(specId) || specId === current) return;
    current = specId;
    select.value = specId;
    paint();
    onChange(specId);
  };
  for (const specId of specIds) {
    const card = variantCardButton(specId as GameSpecId, variantDisplayLabel(specId), locale);
    card.addEventListener('click', () => set(specId));
    cards.set(specId, card);
    grid.append(card);
    const option = document.createElement('option');
    option.value = specId;
    option.textContent = variantDisplayLabel(specId);
    select.append(option);
  }
  select.value = current;
  select.addEventListener('change', () => set(select.value));
  row.append(rowThumb, rowName, rowChevron, select);
  section.append(grid, row);
  paint();
  return { root: section, value: () => current };
}

// The side, as Play a game asks it: buttons drawing the variant's own pieces,
// first mover first. relabel() redraws them for a new variant.
export function buildSeekSidePicker(
  initial: SeekPreferredColor,
  variant: () => string,
): OptionGroup<SeekPreferredColor> & { relabel: () => void } {
  const choices: readonly SeekPreferredColor[] = ['first', 'random', 'second'];
  const group = buildOptionGroup<SeekPreferredColor>(
    'landing-start-options three',
    t('setup.youPlay'),
    choices.map((value) => ({
      value,
      button: colorOptionButton(
        seekSideColor(value, variant()),
        seekSideLabel(value, variant()),
        false,
      ),
    })),
    initial,
  );
  const relabel = (): void => {
    for (const value of choices) {
      const button = group.button(value);
      if (!button) continue;
      updateColorOptionButton(
        button,
        seekSideColor(value, variant()),
        seekSideLabel(value, variant()),
        variant() as GameSpecId,
      );
    }
  };
  relabel();
  return { ...group, relabel };
}

export type CorrespondenceTerms = {
  rows: {
    variant: SetupSection;
    days: SetupSection;
    side: SetupSection;
    gameType: SetupSection;
  };
  variant: () => string;
  daysPerMove: () => number;
  side: () => SeekPreferredColor;
  /** Rated was picked and this variant can be rated right now. */
  rated: () => boolean;
  /** Stops following the rated switch; for a dialog that is thrown away. */
  dispose: () => void;
};

/** The rows every correspondence setup asks: the game, days per move, the
 *  side, and Casual or Rated. The caller orders them and may add its own. */
export function buildCorrespondenceTerms(options: {
  locale: Locale;
  specIds?: readonly string[];
  initialVariant?: string | null;
  initialDays?: number | null;
  initialSide?: SeekPreferredColor | null;
  initialRated?: boolean | null;
  onVariantChange?: (specId: string) => void;
}): CorrespondenceTerms {
  const specIds = options.specIds ?? correspondenceSetupSpecIds();
  let currentVariant = options.initialVariant ?? specIds[0] ?? 'xiangqi';
  if (!specIds.includes(currentVariant)) currentVariant = specIds[0] ?? currentVariant;
  const variant = buildSeekVariantPicker(specIds, currentVariant, options.locale, (specId) => {
    currentVariant = specId;
    side.relabel();
    syncRated();
    options.onVariantChange?.(specId);
  });

  // Days per move: bare numbers under a "days per move" hint, as Play a game
  // shows correspondence.
  const dayChoices = DAYS_PER_MOVE_OPTIONS.map(String);
  const initialDays = String(options.initialDays ?? DEFAULT_DAYS_PER_MOVE);
  const days = buildOptionGroup<string>(
    'landing-time-presets landing-correspondence-presets',
    t('correspondence.daysPerMoveLabel'),
    dayChoices.map((value) => ({ value, button: startOptionButton(value, false) })),
    dayChoices.includes(initialDays) ? initialDays : String(DEFAULT_DAYS_PER_MOVE),
  );

  // Casual or Rated (2026-10-02). Rated writes the variant's own correspondence rating,
  // never a live one. Offered only where correspondenceRatedAvailable says so; anywhere
  // else Rated is shown disabled and the game is casual. It opens on the player's
  // last pick, Casual until they make one (correspondence-game-type.ts); a forced
  // Casual is not saved.
  let wantedGameType: CorrespondenceGameType =
    options.initialRated === true ? 'rated' : storedCorrespondenceGameType();
  const rated = buildOptionGroup<CorrespondenceGameType>(
    'landing-start-options',
    t('setup.gameType'),
    [
      { value: 'casual', button: startOptionButton(t('play.casual'), false) },
      { value: 'rated', button: startOptionButton(t('play.rated'), false) },
    ],
    wantedGameType,
    (value) => {
      wantedGameType = value;
      rememberCorrespondenceGameType(value);
    },
  );

  const side = buildSeekSidePicker(options.initialSide ?? 'random', () => currentVariant);

  const rows = {
    variant: buildSetupRowSection('variant', t('correspondence.variantLabel'), variant.root, () =>
      variantDisplayLabel(currentVariant),
    ),
    days: buildSetupRowSection('time', t('setup.timeControl'), days.root, () => days.value(), {
      hint: t('setup.dayUnits'),
    }),
    side: buildSetupRowSection('side', t('setup.youPlay'), side.root, () =>
      seekSideLabel(side.value(), currentVariant),
    ),
    gameType: buildSetupRowSection('gameType', t('setup.gameType'), rated.root, () =>
      t(rated.value() === 'rated' ? 'play.rated' : 'play.casual'),
    ),
  };
  rows.variant.wrapper.hidden = specIds.length < 2;

  const ratedAvailable = (): boolean =>
    correspondenceRatedAvailable(currentVariant, isCorrespondenceRatedModeEnabled());
  const syncRated = (): void => {
    // The whole row is absent while rated correspondence is held (flag off).
    rows.gameType.wrapper.hidden = !isCorrespondenceRatedModeEnabled();
    const available = ratedAvailable();
    rated.setDisabled('rated', !available);
    rated.select(available ? wantedGameType : 'casual');
  };
  syncRated();
  const dispose = onRatedModeChange(syncRated);

  return {
    rows,
    variant: () => currentVariant,
    daysPerMove: () => Number(days.value()),
    side: () => side.value(),
    rated: () => rated.value() === 'rated' && ratedAvailable(),
    dispose: () => {
      dispose();
    },
  };
}

/** The panel inside a setup dialog: the Play a game panel's open layout with
 *  its title, and an empty form the caller fills. */
export function buildSetupPanel(
  title: string,
  options: { className?: string; header?: HTMLElement } = {},
): { panel: HTMLElement; header: HTMLElement; heading: HTMLHeadingElement; form: HTMLFormElement } {
  const panel = document.createElement('section');
  panel.className = `correspondence-panel correspondence-seek landing-setup-dialog--open${
    options.className ? ` ${options.className}` : ''
  }`;
  const header = options.header ?? document.createElement('div');
  header.classList.add('landing-setup-header');
  const heading = document.createElement('h2');
  heading.className = 'landing-setup-title';
  heading.textContent = title;
  if (!options.header) header.append(heading);
  const form = document.createElement('form');
  form.className = 'correspondence-seek-form';
  form.noValidate = true;
  panel.append(header, form);
  return { panel, header, heading, form };
}

export type SetupActions = {
  root: HTMLElement;
  submit: HTMLButtonElement;
  status: HTMLParagraphElement;
  cancel: HTMLButtonElement;
  showStatus: (text: string, isError: boolean) => void;
};

/** The button row: one solid accent button, the status line under it, and a
 *  quiet Cancel. Cancel shows only inside a setup dialog, which wires it. */
export function buildSetupActions(submitLabel: string, locale?: Locale): SetupActions {
  const root = document.createElement('div');
  root.className = 'landing-setup-actions setup-dialog-actions';
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.className = 'landing-setup-start';
  submit.textContent = submitLabel;
  const status = document.createElement('p');
  status.className = 'correspondence-form-status';
  status.setAttribute('role', 'status');
  status.hidden = true;
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'setup-dialog-cancel';
  cancel.dataset.setupDialogCancel = '';
  cancel.textContent = t('challenge.cancel', {}, locale);
  cancel.hidden = true;
  root.append(submit, status, cancel);
  return {
    root,
    submit,
    status,
    cancel,
    showStatus: (text, isError) => {
      status.textContent = text;
      status.classList.toggle('is-error', isError);
      status.hidden = false;
    },
  };
}

export type SetupDialog = {
  dialog: HTMLDialogElement;
  open: () => void;
  close: () => void;
};

/** The dialog frame: a centred card on a desktop, a sheet from the bottom edge
 *  on a phone, with a close button, a backdrop click and the panel's Cancel. */
export function buildSetupDialog(
  panel: HTMLElement,
  options: { className?: string; locale?: Locale } = {},
): SetupDialog {
  const dialog = document.createElement('dialog');
  dialog.className = `correspondence-dialog correspondence-dialog--setup${
    options.className ? ` ${options.className}` : ''
  }`;
  const closeButton = document.createElement('button');
  closeButton.type = 'button';
  closeButton.className = 'correspondence-dialog-close';
  closeButton.setAttribute('aria-label', t('correspondence.dialogClose', {}, options.locale));
  closeButton.textContent = '×';
  const close = (): void => {
    if (dialog.open) dialog.close();
  };
  closeButton.addEventListener('click', close);
  for (const cancel of panel.querySelectorAll<HTMLButtonElement>('[data-setup-dialog-cancel]')) {
    cancel.hidden = false;
    cancel.addEventListener('click', close);
  }
  // The dialog has no padding of its own, so a click on it is a click on the backdrop.
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) close();
  });
  dialog.append(closeButton, panel);
  const open = (): void => {
    if (dialog.open) return;
    // showModal is missing in some test environments; an open dialog still shows the form.
    if (typeof dialog.showModal === 'function') {
      try {
        dialog.showModal();
        return;
      } catch {
        // Not connected or unsupported: fall through to a plain open dialog.
      }
    }
    dialog.setAttribute('open', '');
  };
  return { dialog, open, close };
}
