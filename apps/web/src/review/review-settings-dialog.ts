// The board menu's settings (#1290): a centred dialog opened from the gear in
// the ☰ header, grouped as engine display, move list and board. Every setting
// in it already exists elsewhere (a ☰ row, the `a` key, the site's appearance
// panel); the dialog is one place to set them, and each change applies at once,
// so there is no Save step. The caller lists only the settings its surface can
// honour, and a section with none is left out.

import '../confirm-dialog.css';
import './review-settings-dialog.css';
import { t } from '../i18n/catalog.js';

export type ReviewSetting = {
  /** Stable hook for tests and CSS: `data-review-setting`. */
  id: string;
  label: string;
  checked(): boolean;
  onChange(on: boolean): void;
};

export type ReviewSettingsSection = {
  title: string;
  settings: ReviewSetting[];
};

/** True when there is anything to show, so the gear is not a dead control. */
export function hasReviewSettings(sections: readonly ReviewSettingsSection[]): boolean {
  return sections.some((section) => section.settings.length > 0);
}

export function openReviewSettingsDialog(
  sections: readonly ReviewSettingsSection[],
): HTMLDialogElement {
  const existing = document.querySelector<HTMLDialogElement>('dialog[data-review-settings]');
  existing?.close();
  existing?.remove();

  const dialog = document.createElement('dialog');
  dialog.dataset.reviewSettings = '';
  dialog.className = 'confirm-dialog review-settings-dialog';
  const titleId = 'review-settings-dialog-title';
  dialog.setAttribute('aria-labelledby', titleId);

  const title = document.createElement('h2');
  title.className = 'confirm-dialog-title';
  title.id = titleId;
  title.textContent = t('review.settingsTitle');
  dialog.append(title);

  for (const section of sections) {
    if (section.settings.length === 0) continue;
    const group = document.createElement('fieldset');
    group.className = 'review-settings-dialog__section';
    const legend = document.createElement('legend');
    legend.className = 'review-settings-dialog__heading';
    legend.textContent = section.title;
    group.append(legend);
    for (const setting of section.settings) {
      const row = document.createElement('label');
      row.className = 'review-settings-dialog__row';
      row.dataset.reviewSetting = setting.id;
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = setting.checked();
      input.addEventListener('change', () => setting.onChange(input.checked));
      const text = document.createElement('span');
      text.textContent = setting.label;
      row.append(input, text);
      group.append(row);
    }
    dialog.append(group);
  }

  const actions = document.createElement('div');
  actions.className = 'confirm-dialog-actions';
  const done = document.createElement('button');
  done.type = 'button';
  done.className = 'confirm-dialog-confirm';
  done.textContent = t('review.settingsDone');
  done.addEventListener('click', () => dialog.close());
  actions.append(done);
  dialog.append(actions);

  // A click on the backdrop closes it, as the site's other dialogs do.
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener('close', () => dialog.remove());

  document.body.append(dialog);
  dialog.showModal();
  dialog.querySelector<HTMLInputElement>('input')?.focus();
  return dialog;
}
