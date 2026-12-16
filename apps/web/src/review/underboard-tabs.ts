// Lichess analyse underboard: a tab strip (Computer analysis / Move times /
// Crosstable / Share & export) over a shared body. The "Computer analysis" body is
// supplied by the caller (the live advantage chart / request button); the other
// tab bodies are built here from plain data (per-ply times, player names, a live
// FEN/URL/move export). Tabs with no data are omitted.
//
// This module is variant-neutral: every body is a pure DOM builder over generic
// inputs (number[], { red, black }, input elements, strings), so the standard-
// xiangqi tree surface and the generalized tree controller share it unchanged.

import { t } from '../i18n/catalog.js';
import { tagShareUrl } from '../share-link-tags.js';
import { createMoveTimesChart, type MoveTimesChart } from './move-times-chart.js';
import type { ReviewSeatColors } from './review-seat-colors.js';

/** The tallest the tab bodies grow, in px; taller content scrolls inside. */
export const UNDERBOARD_PANEL_CAP = 160;

export type UnderboardOptions = {
  /** Include the "Computer analysis" tab. False for surfaces with no whole-game
   *  analysis (e.g. the historical library), so they don't lead with an empty chart. */
  hasAnalysis?: boolean;
  /** Prebuilt provenance panel → a "Game info" tab. */
  provenance?: HTMLElement;
  /** A caller-labelled info tab, shown FIRST. The study surface uses it for the
   *  study's own description + favorite + errata, moving them off the left rail. */
  about?: { label: string; body: HTMLElement };
  /** Caller-owned tool tabs inserted after About and before analysis/share.
   *  Studies use these for the current move's comment, glyphs, and lesson
   *  authoring controls. */
  tools?: Array<{ id: string; label: string; body: HTMLElement }>;
  /** Prebuilt opening-explorer panel → an "Opening explorer" tab. Present only
   *  on surfaces with a corpus behind them (standard xiangqi today). */
  explorer?: HTMLElement;
  /** Per-ply elapsed milliseconds (index 0 = ply 1). Present + non-empty → a
   *  "Move times" tab renders a per-move bar chart. */
  moveTimes?: number[];
  /** A prebuilt Move times chart (the tree review's, wired to the board for its
   *  cursor, hover readout and click-to-jump). Wins over `moveTimes`. */
  moveTimesChart?: MoveTimesChart;
  /** Visual ink for first/second-seat move bars in flip variants. */
  seatColors?: ReviewSeatColors;
  /** Present = show the Crosstable tab; the names label its stub. */
  players?: { red?: string; black?: string };
  /** Lazy Crosstable body: called once, the first time the tab is shown; its
   *  result replaces the loading placeholder. Absent = the tab keeps a stub. */
  crosstable?: { load(): Promise<HTMLElement> };
  /** Live-FEN share input, refreshed by the caller on every navigation. Absent
   *  when the variant has no engine FEN (the fog reviews), so the row is
   *  omitted rather than shown empty. */
  shareFenInput?: HTMLInputElement;
  /** The Share link's field, when its caller keeps it current (a review that
   *  mirrors the position into the URL). */
  shareUrlInput?: HTMLInputElement;
  /** Live move-export textarea, refreshed by the caller on every navigation. */
  shareMovesInput: HTMLTextAreaElement;
  gameUrl: string;
  /** Extra rows for the Share & export tab, appended after FEN/Share/Moves. The
   *  study surface uses this for its PGN download, which belongs with the other
   *  ways of getting the content out and is NOT owner-gated. */
  shareExtra?: HTMLElement[];
  /** Fired with the newly shown tab id, including the initial one. Lets a tab
   *  body defer work until it is actually on screen — the explorer only queries
   *  its corpus while visible, instead of on every navigation for every reader
   *  who never opens it. */
  onTabChange?(id: string): void;
  /** Tab to open on first render. Defaults to the first tab. A surface uses this
   *  when the panel holds the only control that surface needs: a practice
   *  chapter opens on Lesson, because its board is read-only and Preview is the
   *  action the author actually came for. Ignored if the id is not present. */
  initialTabId?: string;
  /** Tab the reader last chose on this surface (a study keeps it across its
   *  chapters). Tried before `initialTabId`; ignored if this panel lacks it. */
  preferredTabId?: string;
};

type UnderboardTab = { id: string; label: string; body: HTMLElement };

export function underboardPanel(analysisBody: HTMLElement, opts: UnderboardOptions): HTMLElement {
  const tabDefs: UnderboardTab[] = [];
  if (opts.about) {
    tabDefs.push({ id: 'about', label: opts.about.label, body: opts.about.body });
  }
  if (opts.tools) tabDefs.push(...opts.tools);
  if (opts.hasAnalysis) {
    tabDefs.push({ id: 'analysis', label: t('underboard.computerAnalysis'), body: analysisBody });
  }
  if (opts.explorer) {
    tabDefs.push({ id: 'explorer', label: t('underboard.explorer'), body: opts.explorer });
  }
  if (opts.provenance) {
    tabDefs.push({ id: 'info', label: t('underboard.gameInfo'), body: opts.provenance });
  }
  const moveTimesChart =
    opts.moveTimesChart ??
    (opts.moveTimes && opts.moveTimes.length > 0
      ? createMoveTimesChart(opts.moveTimes, { seatColors: opts.seatColors })
      : null);
  if (moveTimesChart) {
    tabDefs.push({ id: 'times', label: t('underboard.moveTimes'), body: moveTimesChart.el });
  }
  if (opts.players) {
    tabDefs.push({
      id: 'crosstable',
      label: t('underboard.crosstable'),
      body: crosstableBody(opts.players, Boolean(opts.crosstable)),
    });
  }
  tabDefs.push({
    id: 'share',
    label: t('underboard.shareExport'),
    body: shareExportBody(
      opts.shareFenInput,
      opts.shareMovesInput,
      opts.gameUrl,
      opts.shareExtra,
      opts.shareUrlInput,
    ),
  });

  const panel = document.createElement('section');
  panel.className = 'review-underboard-panel';
  const tabs = document.createElement('div');
  tabs.className = 'review-underboard-tabs';
  const bodies = document.createElement('div');
  bodies.className = 'review-underboard-bodies';

  const buttons = new Map<string, HTMLButtonElement>();
  let crosstableLoaded = false;

  /**
   * Tab bodies have very different natural heights, so switching tabs reflowed
   * the whole page: the board column and the rail beside it are aligned to this
   * panel, and every click moved them.
   *
   * The floor only ever GROWS, and only from a body that has actually rendered.
   * A fixed min-height would be a guess that is wrong on some viewport, and
   * stacking every body to take the max would force lazy tabs (the crosstable)
   * to load and would size the panel to its tallest content forever. Growing to
   * the tallest tab the reader has actually opened settles after a click or two
   * and never shrinks under them mid-session.
   */
  let heightFloor = 0;
  // scrollHeight, not the box: a body is held to max-height: the floor, so its
  // box never reports more than the floor it is trying to raise.
  const naturalHeight = (el: HTMLElement): number =>
    Math.max(el.getBoundingClientRect().height, el.scrollHeight);
  // Capped, like lichess's fixed 240px panel: a taller body (Share & export)
  // scrolls inside the panel rather than push the underboard so far down that
  // board and charts no longer fit one screen. Not where a tab is for reading
  // or writing (a study's About text, its annotation tools): clipping those
  // mid-line costs more than the height saves.
  const cap = opts.about || opts.tools?.length ? Number.POSITIVE_INFINITY : UNDERBOARD_PANEL_CAP;
  const raiseFloor = (measured: number): void => {
    const height = Math.min(measured, cap);
    if (height <= heightFloor) return;
    heightFloor = height;
    bodies.style.minHeight = `${Math.round(heightFloor)}px`;
    // The chart tabs fill the floor (review-shell.css) rather than sit at their
    // natural height above an empty third of the card.
    bodies.style.setProperty('--underboard-floor', `${Math.round(heightFloor)}px`);
  };

  /**
   * Measure EVERY body once at mount rather than learning heights a click at a
   * time. Growing-on-visit still left the first visit to a taller tab (Share &
   * export is the tall one) moving the page, which is the jar this exists to
   * stop. Each body is briefly unhidden off-screen, measured, and restored.
   */
  const measureAll = (): void => {
    for (const def of tabDefs) {
      if (!def.body.hidden) {
        raiseFloor(naturalHeight(def.body));
        continue;
      }
      const { position, visibility, left } = def.body.style;
      def.body.style.position = 'absolute';
      def.body.style.visibility = 'hidden';
      def.body.style.left = '-9999px';
      def.body.hidden = false;
      raiseFloor(naturalHeight(def.body));
      def.body.hidden = true;
      def.body.style.position = position;
      def.body.style.visibility = visibility;
      def.body.style.left = left;
    }
  };

  // A body whose content arrives later (the lazy crosstable, a populated share
  // input) can outgrow the mount-time floor, so keep raising it on visit too.
  const holdHeight = (body: HTMLElement): void => {
    requestAnimationFrame(() => raiseFloor(naturalHeight(body)));
  };

  const show = (id: string): void => {
    if (id === 'crosstable' && opts.crosstable && !crosstableLoaded) {
      crosstableLoaded = true;
      const body = tabDefs.find((def) => def.id === 'crosstable')?.body;
      void opts.crosstable.load().then((el) => body?.replaceChildren(el));
    }
    for (const def of tabDefs) {
      const active = def.id === id;
      def.body.hidden = !active;
      buttons.get(def.id)?.classList.toggle('review-underboard-tab--active', active);
      if (active) holdHeight(def.body);
    }
    opts.onTabChange?.(id);
  };
  for (const def of tabDefs) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'review-underboard-tab';
    // The tab's id, so the phone game review can keep only the tabs its
    // Game info sheet shows (#619).
    button.dataset.tab = def.id;
    button.textContent = def.label;
    button.addEventListener('click', () => show(def.id));
    buttons.set(def.id, button);
    tabs.append(button);
    def.body.classList.add('review-underboard-panel__body');
    bodies.append(def.body);
  }
  panel.append(tabs, bodies);
  const has = (id: string | undefined): id is string =>
    id !== undefined && tabDefs.some((def) => def.id === id);
  const initial = has(opts.preferredTabId)
    ? opts.preferredTabId
    : has(opts.initialTabId)
      ? opts.initialTabId
      : tabDefs[0]!.id;
  show(initial);
  // After the panel is in the document, so the bodies have a width to wrap at.
  requestAnimationFrame(measureAll);
  return panel;
}

function crosstableBody(players: { red?: string; black?: string }, lazy: boolean): HTMLElement {
  const body = document.createElement('div');
  const note = document.createElement('p');
  note.className = 'review-underboard-empty';
  if (lazy) {
    note.textContent = t('underboard.crosstableLoading');
    body.append(note);
    return body;
  }
  const names = players.red && players.black ? `${players.red} vs ${players.black}` : '';
  note.textContent = names
    ? `Head-to-head record for ${names} is coming soon.`
    : 'Head-to-head record is coming soon.';
  body.append(note);
  return body;
}

function shareExportBody(
  fenInput: HTMLInputElement | undefined,
  movesInput: HTMLTextAreaElement,
  gameUrl: string,
  extra?: readonly HTMLElement[],
  sharedUrlInput?: HTMLInputElement,
): HTMLElement {
  const body = document.createElement('div');
  const grid = document.createElement('div');
  grid.className = 'review-share';

  if (fenInput) {
    fenInput.className = 'review-share__field';
    fenInput.readOnly = true;
    grid.append(shareRow('FEN', fenInput));
  }

  const urlInput = sharedUrlInput ?? document.createElement('input');
  urlInput.className = 'review-share__field';
  urlInput.readOnly = true;
  if (!urlInput.value) urlInput.value = gameUrl;
  grid.append(shareRow('Share', urlInput, { shareUrl: true }));

  // The long moves block goes last, as lichess puts its PGN: the panel has a
  // fixed height and scrolls, so the short actions above stay in view.
  if (extra) grid.append(...extra);
  movesInput.className = 'review-share__field review-share__field--moves';
  movesInput.readOnly = true;
  movesInput.rows = 2;
  grid.append(shareRow('Moves', movesInput));

  body.append(grid);
  return body;
}

export function shareRow(
  label: string,
  field: HTMLInputElement | HTMLTextAreaElement,
  options: { shareUrl?: boolean } = {},
): HTMLElement {
  const row = document.createElement('div');
  row.className = 'review-share__row';
  const name = document.createElement('span');
  name.className = 'review-share__label';
  name.textContent = label;
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'review-share__copy review-share__copy--joined';
  // Only URLs opt into native sharing. FEN, moves and embed code stay copy-only.
  const nativeShare = options.shareUrl && typeof navigator.share === 'function';
  const actionLabel = nativeShare ? 'Share' : 'Copy';
  copy.textContent = actionLabel;
  copy.addEventListener('click', async () => {
    // Keep fallback copying tied to the position requested by this click. A
    // URL row hands out the campaign-tagged link (#1223); text rows copy as is.
    const value = options.shareUrl ? tagShareUrl(field.value, 'review') : field.value;
    if (nativeShare) {
      try {
        // Call directly from the click to preserve transient user activation,
        // reading the field now because navigating the review changes its URL.
        await navigator.share({ url: value });
        return;
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(value);
      copy.textContent = 'Copied';
      setTimeout(() => (copy.textContent = actionLabel), 1200);
    } catch {
      // Clipboard access can be absent or denied, including after a share sheet
      // closes. Leave the field ready for a manual copy without claiming success.
      if (options.shareUrl) field.value = value;
      field.focus();
      field.select();
    }
  });
  // The field and its button are one rounded control, the button at its end.
  const control = document.createElement('div');
  control.className = 'review-share__control';
  control.append(field, copy);
  row.append(name, control);
  return row;
}

/** The Embed row: one action that copies the iframe code for a creator's page,
 *  with the code itself one click away ("Show code") for anyone who wants to
 *  edit it first. The textarea is built by the caller, already filled. */
export function embedRow(code: HTMLTextAreaElement): HTMLElement {
  const row = document.createElement('div');
  row.className = 'review-share__row review-share__row--embed';
  const name = document.createElement('span');
  name.className = 'review-share__label';
  name.textContent = t('underboard.embed');
  const group = document.createElement('div');
  group.className = 'review-share__downloads';
  const action = document.createElement('button');
  action.type = 'button';
  action.className = 'review-share__copy';
  const actionLabel = t('underboard.embedAction');
  action.textContent = actionLabel;
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'review-share__reveal';
  toggle.textContent = t('underboard.embedShowCode');
  toggle.setAttribute('aria-expanded', 'false');
  const codeBox = document.createElement('div');
  codeBox.className = 'review-share__embed-code';
  codeBox.hidden = true;
  code.classList.add('review-share__field', 'review-share__field--moves');
  code.readOnly = true;
  codeBox.append(code);
  action.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(code.value);
      action.textContent = t('underboard.copied');
      setTimeout(() => (action.textContent = actionLabel), 1200);
    } catch {
      // No clipboard: show the code, selected, for a manual copy.
      codeBox.hidden = false;
      toggle.textContent = t('underboard.embedHideCode');
      toggle.setAttribute('aria-expanded', 'true');
      code.focus();
      code.select();
    }
  });
  toggle.addEventListener('click', () => {
    codeBox.hidden = !codeBox.hidden;
    toggle.textContent = codeBox.hidden
      ? t('underboard.embedShowCode')
      : t('underboard.embedHideCode');
    toggle.setAttribute('aria-expanded', String(!codeBox.hidden));
  });
  group.append(action, toggle);
  row.append(name, group, codeBox);
  return row;
}

/** A Share & export row holding one action, dressed like the Download links. */
export function actionRow(label: string, text: string, onClick: () => void): HTMLElement {
  const row = document.createElement('div');
  row.className = 'review-share__row';
  const name = document.createElement('span');
  name.className = 'review-share__label';
  name.textContent = label;
  const group = document.createElement('div');
  group.className = 'review-share__downloads';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'review-share__copy';
  button.textContent = text;
  button.addEventListener('click', onClick);
  group.append(button);
  row.append(name, group);
  return row;
}

export type DownloadLink = { text: string; href: string; filename: string };

/** A Share & export row of file downloads (lichess "Download PGN"): the row label
 *  plus one link per format, dressed like the Copy buttons beside them. Postgame
 *  surfaces pass the result through `shareExtra`, so the downloads sit with the
 *  other ways of getting the game out instead of in a stray row under the board. */
export function downloadRow(links: readonly DownloadLink[]): HTMLElement {
  const row = document.createElement('div');
  row.className = 'review-share__row review-share__row--downloads';
  const name = document.createElement('span');
  name.className = 'review-share__label';
  name.textContent = t('underboard.download');
  const group = document.createElement('div');
  group.className = 'review-share__downloads';
  for (const link of links) {
    const anchor = document.createElement('a');
    anchor.className = 'review-share__copy review-share__download';
    anchor.href = link.href;
    anchor.textContent = link.text;
    anchor.setAttribute('download', link.filename);
    // A file, never a page: crawlers stay off it (robots.txt carries the rule, #1348).
    anchor.rel = 'nofollow';
    group.append(anchor);
  }
  row.append(name, group);
  return row;
}
