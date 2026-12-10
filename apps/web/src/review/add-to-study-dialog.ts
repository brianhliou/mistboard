// "Add to study": where a game or a line goes when the reader keeps it. A new
// study on top, then the reader's own studies of the same variant (a study holds
// one variant, and the server refuses a chapter of another). One click on a row
// saves and opens the result; there is no second confirm.

import '../confirm-dialog.css';
import './add-to-study-dialog.css';
import { loginHrefForCurrentPage } from '../auth-redirect.js';
import { t } from '../i18n/catalog.js';
import type { StudyVariantId } from '../study-catalog.js';
import { localizedStudyName } from '../study-i18n.js';
import {
  fetchOwnStudies,
  type OwnStudy,
  type StudyExportResult,
  studyExportMessage,
} from './study-export.js';

/** A list longer than this gets a name filter above it. */
const FILTER_FROM = 8;

export interface AddToStudyOptions {
  variant: StudyVariantId;
  /** Save into the picked study, or into a new one when `studyId` is null. */
  save(studyId: string | null): Promise<StudyExportResult>;
  /** Leave for the saved chapter. */
  open(result: { id: string; chapterId?: string }): void;
}

export function openAddToStudyDialog(options: AddToStudyOptions): HTMLDialogElement {
  document.querySelector<HTMLDialogElement>('dialog[data-add-to-study]')?.remove();

  const dialog = document.createElement('dialog');
  dialog.dataset.addToStudy = '';
  dialog.className = 'confirm-dialog add-to-study';

  const title = document.createElement('h2');
  title.className = 'confirm-dialog-title';
  title.id = 'add-to-study-title';
  title.textContent = t('review.addToStudy');
  dialog.setAttribute('aria-labelledby', title.id);

  const message = document.createElement('p');
  message.className = 'add-to-study__message';
  message.setAttribute('role', 'status');

  const fresh = row(t('study.newStudy'), t('review.addToStudyPrivate'), () => void save(null));
  fresh.classList.add('add-to-study__row--new');

  const own = document.createElement('div');
  own.className = 'add-to-study__own';
  own.append(note(t('study.loadingList')));

  const actions = document.createElement('div');
  actions.className = 'confirm-dialog-actions';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.textContent = t('study.cancel');
  cancel.addEventListener('click', () => dialog.close());
  actions.append(cancel);

  dialog.append(title, fresh, own, message, actions);
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener('close', () => dialog.remove());

  let pending = false;
  async function save(studyId: string | null): Promise<void> {
    if (pending) return;
    setPending(true);
    message.replaceChildren();
    const result = await options
      .save(studyId)
      .catch((): StudyExportResult => ({ ok: false, reason: 'failed' }));
    // Closed while saving: the chapter is kept, the reader stays where they are.
    if (!dialog.isConnected) return;
    if (result.ok) {
      options.open(result);
      return;
    }
    setPending(false);
    if (result.reason === 'unauthenticated') showSignIn();
    else message.textContent = studyExportMessage(result.reason);
  }

  function setPending(next: boolean): void {
    pending = next;
    for (const button of dialog.querySelectorAll<HTMLButtonElement>('.add-to-study__row'))
      button.disabled = next;
  }

  /** Signed out, nothing here can be saved: the one useful control is the door. */
  function showSignIn(): void {
    fresh.remove();
    own.remove();
    message.textContent = studyExportMessage('unauthenticated');
    if (actions.querySelector('a')) return;
    const link = document.createElement('a');
    link.className = 'add-to-study__sign-in';
    link.href = loginHrefForCurrentPage();
    link.textContent = t('review.addToStudySignInLink');
    actions.append(link);
  }

  void fetchOwnStudies().then((result) => {
    if (!dialog.isConnected) return;
    if (!result.ok) {
      if (result.reason === 'unauthenticated') showSignIn();
      // A new study is still on offer, so a failed list is a note, not a dead end.
      else own.replaceChildren(note(t('review.addToStudyListFailed')));
      return;
    }
    const matching = result.studies.filter((study) => study.variant === options.variant);
    own.replaceChildren(...studyList(matching, (id) => void save(id)));
    if (matching.length < result.studies.length) own.append(note(t('review.addToStudyOneVariant')));
    if (pending) setPending(true);
  });

  document.body.append(dialog);
  dialog.showModal();
  fresh.focus();
  return dialog;
}

function studyList(studies: OwnStudy[], pick: (id: string) => void): HTMLElement[] {
  if (studies.length === 0) return [];
  const heading = document.createElement('h3');
  heading.className = 'add-to-study__heading';
  heading.textContent = t('study.indexMine');
  const list = document.createElement('div');
  list.className = 'add-to-study__list';
  const rows = studies.map((study) => {
    const name = localizedStudyName(study.name, study.i18n) || t('study.untitled');
    const chapters =
      study.chapterCount === 1
        ? t('study.chapterCountOne')
        : t('study.chapterCount', { count: study.chapterCount });
    return { name: name.toLowerCase(), element: row(name, chapters, () => pick(study.id)) };
  });
  list.append(...rows.map((entry) => entry.element));
  if (studies.length <= FILTER_FROM) return [heading, list];

  const filter = document.createElement('input');
  filter.type = 'search';
  filter.className = 'add-to-study__filter';
  filter.placeholder = t('study.searchByName');
  filter.setAttribute('aria-label', t('study.searchByName'));
  const none = document.createElement('p');
  none.className = 'add-to-study__message';
  none.setAttribute('role', 'status');
  filter.addEventListener('input', () => {
    const query = filter.value.trim().toLowerCase();
    for (const entry of rows) entry.element.hidden = !entry.name.includes(query);
    list.hidden = rows.every((entry) => entry.element.hidden);
    none.textContent = list.hidden ? t('study.emptySearch', { query: filter.value.trim() }) : '';
  });
  return [heading, filter, list, none];
}

function row(name: string, detail: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'add-to-study__row';
  const nameEl = document.createElement('span');
  nameEl.className = 'add-to-study__name';
  nameEl.textContent = name;
  const detailEl = document.createElement('span');
  detailEl.className = 'add-to-study__detail';
  detailEl.textContent = detail;
  button.append(nameEl, detailEl);
  button.addEventListener('click', onClick);
  return button;
}

function note(text: string): HTMLParagraphElement {
  const element = document.createElement('p');
  element.className = 'add-to-study__note';
  element.textContent = text;
  return element;
}
