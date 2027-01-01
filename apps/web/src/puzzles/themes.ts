/** Theme preferences, the grouped theme catalogue, its picker and the themes page. */
import {
  isXiangqiTrainingTagId,
  PRACTICE_LEAD,
  PRACTICE_SECTIONS,
  PRACTICE_TOTALS,
  XIANGQI_ENDGAME_MAX_PIECES,
  XIANGQI_OPENING_MAX_PLY,
  XIANGQI_TRAINING_TAGS,
  type XiangqiMotif,
  type XiangqiTrainingTagGroup,
  type XiangqiTrainingTagId,
} from '@mistboard/game';
import { type I18nKey, t } from '../i18n/catalog.js';
import { localizedHref } from '../i18n/locale.js';
import { practiceBoard } from '../practice-board.js';
import { renderPuzzleMenuLayout } from './puzzle-menu.js';
import { themeIconMarkup } from './theme-icons.js';

export type PuzzleThemeCount = XiangqiMotif & { count: number };
/** Any tag the trainer filters by: a kill pattern, mate-in-N, phase, goal or length. */
export type PuzzleThemeId = XiangqiTrainingTagId;
/** What the server counts: the kill patterns with their glossary, and every tag's count. */
export type PuzzleThemeOptions = {
  motifs: readonly PuzzleThemeCount[];
  tagCounts: Readonly<Partial<Record<PuzzleThemeId, number>>>;
};
export type PuzzleThemeSettings = {
  id: PuzzleThemeId | null;
  options: PuzzleThemeOptions;
  onChange: (id: PuzzleThemeId | null) => Promise<void>;
};

export type PuzzleThemeEntry = {
  id: PuzzleThemeId;
  name: string;
  description: string;
  count: number;
  /** Set on kill patterns, whose card carries the hanzi · pinyin line. */
  motif?: XiangqiMotif;
};
export type PuzzleThemeGroup = {
  group: XiangqiTrainingTagGroup;
  heading: string;
  entries: PuzzleThemeEntry[];
};

/**
 * A mate pattern is listed only once it has this many puzzles: below it a
 * drill repeats itself within minutes. Mates, phases, goals and lengths are
 * listed at any count above zero.
 */
export const PUZZLE_THEME_MIN_PATTERN_COUNT = 20;

const THEME_STORAGE_KEY = 'mistboard:puzzles:theme';

const GROUP_ORDER: readonly XiangqiTrainingTagGroup[] = [
  'motif',
  'mate',
  'phase',
  'goal',
  'length',
];
const GROUP_HEADING: Record<XiangqiTrainingTagGroup, I18nKey> = {
  motif: 'puzzle.themeGroupMotif',
  mate: 'puzzle.themeGroupMate',
  phase: 'puzzle.themeGroupPhase',
  goal: 'puzzle.themeGroupGoal',
  length: 'puzzle.themeGroupLength',
};

export function parsePuzzleTheme(value: string | null): PuzzleThemeId | null {
  return value && isXiangqiTrainingTagId(value) ? value : null;
}

export function loadPuzzleTheme(): PuzzleThemeId | null {
  try {
    return parsePuzzleTheme(window.localStorage?.getItem(THEME_STORAGE_KEY) ?? null);
  } catch {
    return null;
  }
}

export function savePuzzleTheme(id: PuzzleThemeId | null): void {
  try {
    window.localStorage?.setItem(THEME_STORAGE_KEY, id ?? '');
  } catch {
    // Training works when storage is unavailable.
  }
}

/** The tags a summary can be drilled by; an older server sends motifs only. */
export function puzzleSummaryTags(puzzle: {
  motifs?: readonly string[];
  tags?: readonly string[];
}): readonly string[] {
  return puzzle.tags ?? puzzle.motifs ?? [];
}

function tagDescription(id: (typeof XIANGQI_TRAINING_TAGS)[number]['id']): string {
  const count =
    id === 'opening'
      ? XIANGQI_OPENING_MAX_PLY / 2
      : id === 'endgame'
        ? XIANGQI_ENDGAME_MAX_PIECES
        : 0;
  return t(`puzzle.tagDesc.${id}` as I18nKey, { count });
}

/**
 * The catalogue as the themes page and the Settings picker show it, in
 * lichess's order: mate patterns (those at the minimum, most puzzles first),
 * then mates, phases, goals and lengths. Empty entries and groups are left
 * out; `keep` stays listed whatever its count, so a saved choice still shows.
 */
export function puzzleThemeGroups(
  options: PuzzleThemeOptions,
  keep: PuzzleThemeId | null = null,
): PuzzleThemeGroup[] {
  const countOf = (id: PuzzleThemeId, fallback = 0) => options.tagCounts[id] ?? fallback;
  const motifs = options.motifs
    .map((motif) => ({ motif, count: countOf(motif.id, motif.count) }))
    .filter(({ motif, count }) => count >= PUZZLE_THEME_MIN_PATTERN_COUNT || motif.id === keep)
    .sort((a, b) => b.count - a.count)
    .map(
      ({ motif, count }): PuzzleThemeEntry => ({
        id: motif.id,
        // The catalogue holds each pattern's name and gloss per locale: the
        // English label and gloss, the hanzi and a Chinese gloss in zh.
        name: t(`puzzle.motifName.${motif.id}` as I18nKey),
        description: t(`puzzle.motifDesc.${motif.id}` as I18nKey),
        count,
        motif,
      }),
    );
  const byGroup = new Map<XiangqiTrainingTagGroup, PuzzleThemeEntry[]>([['motif', motifs]]);
  for (const tag of XIANGQI_TRAINING_TAGS) {
    const count = countOf(tag.id);
    if (count === 0 && tag.id !== keep) continue;
    const entries = byGroup.get(tag.group) ?? [];
    entries.push({
      id: tag.id,
      name: t(`puzzle.tagName.${tag.id}` as I18nKey),
      description: tagDescription(tag.id),
      count,
    });
    byGroup.set(tag.group, entries);
  }
  return GROUP_ORDER.flatMap((group) => {
    const entries = byGroup.get(group) ?? [];
    return entries.length > 0 ? [{ group, heading: t(GROUP_HEADING[group]), entries }] : [];
  });
}

export function puzzleThemesLink(): HTMLAnchorElement {
  const link = document.createElement('a');
  link.href = '/puzzles/themes';
  link.textContent = t('puzzle.browseThemes');
  return link;
}

/**
 * The puzzle page's themes card, lichess's theme box: a header that reads as a
 * link back to the themes page ("‹ Puzzle themes"), what the chosen theme
 * drills (the mix when none is chosen), and the picker to change it. Once the
 * puzzle is over the sidebar appends the puzzle's own themes under a divider.
 */
export function puzzleThemeCard(settings: PuzzleThemeSettings): HTMLElement {
  const card = document.createElement('section');
  card.className = 'puzzle-left-card puzzle-theme-card';
  card.dataset.puzzleThemeCard = 'true';
  const heading = document.createElement('h2');
  const back = document.createElement('a');
  back.className = 'puzzle-theme-card__back';
  back.href = '/puzzles/themes';
  const chevron = document.createElement('span');
  chevron.className = 'puzzle-theme-card__chevron';
  chevron.setAttribute('aria-hidden', 'true');
  chevron.textContent = '‹';
  back.append(chevron, t('puzzle.themesTitle'));
  heading.append(back);
  const description = document.createElement('p');
  description.className = 'puzzle-theme-card__description';
  description.textContent = puzzleThemeDescription(settings);
  card.append(heading, description, puzzleThemePicker(settings));
  return card;
}

/** What the chosen theme drills, in the themes page's words. */
function puzzleThemeDescription(settings: PuzzleThemeSettings): string {
  if (!settings.id) return t('puzzle.themeMixDesc');
  for (const group of puzzleThemeGroups(settings.options, settings.id)) {
    const entry = group.entries.find((candidate) => candidate.id === settings.id);
    if (entry) return entry.description;
  }
  return t('puzzle.themeMixDesc');
}

export function puzzleThemePicker(settings: PuzzleThemeSettings, phone = false): HTMLLabelElement {
  const field = document.createElement('label');
  field.className = phone ? 'puzzle-pm-row' : 'puzzle-field';
  if (phone) field.dataset.puzzleMenuRow = 'theme';
  const label = document.createElement('span');
  label.className = phone ? 'puzzle-pm-row__label' : '';
  label.textContent = t('puzzle.themeField');
  const select = document.createElement('select');
  select.className = 'puzzle-select';
  if (phone) select.dataset.puzzleMenu = 'theme';
  else select.dataset.puzzleTheme = 'true';
  const all = document.createElement('option');
  all.value = '';
  all.textContent = t('puzzle.allThemes');
  select.append(all);
  for (const group of puzzleThemeGroups(settings.options, settings.id)) {
    const optgroup = document.createElement('optgroup');
    optgroup.label = group.heading;
    for (const entry of group.entries) {
      const option = document.createElement('option');
      option.value = entry.id;
      option.textContent = `${entry.name} (${entry.count})`;
      option.disabled = entry.count === 0;
      optgroup.append(option);
    }
    select.append(optgroup);
  }
  select.value = settings.id ?? '';
  select.addEventListener('change', () => {
    void settings.onChange(parsePuzzleTheme(select.value));
  });
  field.append(label, select);
  return field;
}

/*
 * Every row wears its theme's own icon (theme-icons.ts): generated art painted
 * as a mask over the row's text colour, like the variant markers, no text or
 * hanzi, so the set reads the same in any locale and any font. A theme with no
 * art (a rare pattern) wears its group's line icon.
 */
const TAG_GROUP = new Map<string, XiangqiTrainingTagGroup>(
  XIANGQI_TRAINING_TAGS.map((tag) => [tag.id, tag.group]),
);

function themeIcon(id: PuzzleThemeId | 'mix'): HTMLElement {
  const group = id === 'mix' ? 'mix' : (TAG_GROUP.get(id) ?? 'motif');
  const { markup, own } = themeIconMarkup(id, group);
  const icon = document.createElement('span');
  icon.className = 'puzzle-theme-icon';
  icon.dataset.iconGroup = group;
  if (own) icon.dataset.iconTheme = id;
  icon.setAttribute('aria-hidden', 'true');
  icon.innerHTML = markup;
  return icon;
}

const formatCount = (count: number) => new Intl.NumberFormat('en-US').format(count);

/**
 * One catalogue row, as lichess draws it: the icon, the name with its count
 * after it, the description under. The whole row is the link.
 */
function themeRow(
  key: PuzzleThemeId | 'mix',
  href: string,
  name: string,
  count: number | null,
  description: string,
): HTMLElement {
  const card = document.createElement('article');
  card.className = 'puzzle-theme-entry';
  // The mix is every puzzle, not a theme: it carries no theme-card id.
  if (key !== 'mix') card.dataset.puzzleThemeCard = key;
  const link = document.createElement('a');
  link.className = 'puzzle-theme-entry__link';
  link.href = href;
  const body = document.createElement('span');
  body.className = 'puzzle-theme-body';
  const heading = document.createElement('h3');
  heading.append(name);
  if (count !== null) {
    const counter = document.createElement('span');
    counter.className = 'puzzle-theme-count';
    counter.textContent = formatCount(count);
    counter.title =
      count === 1
        ? t('puzzle.themeCountOne')
        : t('puzzle.themeCount', { count: formatCount(count) });
    heading.append(' ', counter);
  }
  const text = document.createElement('p');
  text.className = 'puzzle-theme-description';
  text.textContent = description;
  // Every locale shows the catalogue's own name: English in en, the hanzi in
  // zh. English copy assumes a reader who reads no Chinese (2026-10-10), so
  // there is no hanzi or pinyin line under an English name.
  body.append(heading, text);
  link.append(themeIcon(key), body);
  card.append(link);
  return card;
}

function themeCard(entry: PuzzleThemeEntry): HTMLElement {
  return themeRow(
    entry.id,
    `/puzzles?theme=${encodeURIComponent(entry.id)}`,
    entry.name,
    entry.count,
    entry.description,
  );
}

/**
 * Every xiangqi puzzle carries exactly one phase tag, so the phases sum to
 * the corpus; null from an older server that sends no tag counts.
 */
export function puzzleThemeTotal(options: PuzzleThemeOptions): number | null {
  const total = XIANGQI_TRAINING_TAGS.filter((tag) => tag.group === 'phase').reduce(
    (sum, tag) => sum + (options.tagCounts[tag.id] ?? 0),
    0,
  );
  return total > 0 ? total : null;
}

/** Lichess's "Recommended" block: one wide row that trains on everything. */
function recommendedSection(options: PuzzleThemeOptions): HTMLElement {
  const section = document.createElement('section');
  section.className = 'puzzle-themes-group puzzle-themes-recommended';
  section.dataset.puzzleThemeRecommended = 'true';
  const heading = document.createElement('h2');
  heading.textContent = t('puzzle.themeGroupRecommended');
  const grid = document.createElement('div');
  grid.className = 'puzzle-themes-grid';
  grid.append(
    themeRow(
      'mix',
      // An empty theme clears a saved one: plain /puzzles reopens the last drill.
      '/puzzles?theme=',
      t('puzzle.themeMixName'),
      puzzleThemeTotal(options),
      t('puzzle.themeMixDesc'),
    ),
  );
  section.append(heading, grid);
  return section;
}

/**
 * Below the phases, where a reader looking for endgames is: a puzzle is one
 * tactic, this is the whole ending. Drawn unlike the theme rows because it opens
 * a different kind of page.
 */
function practiceRow(): HTMLElement {
  const link = document.createElement('a');
  link.className = 'puzzle-themes-practice';
  link.href = localizedHref('/practice');
  const text = document.createElement('div');
  const heading = document.createElement('h3');
  heading.textContent = t('puzzle.themePractice');
  const description = document.createElement('p');
  description.textContent = t('puzzle.themePracticeDesc', PRACTICE_TOTALS);
  text.append(heading, description);
  const open = document.createElement('span');
  open.className = 'puzzle-themes-practice__open';
  open.textContent = t('puzzle.themePracticeOpen');
  const chariots = PRACTICE_SECTIONS[0]?.cards.find((card) => card.slug === 'endgames-chariot');
  link.append(
    practiceBoard(chariots?.board ?? PRACTICE_LEAD.board, 'red', 'puzzle-themes-practice__board'),
    text,
    open,
  );
  return link;
}

export function renderPuzzleThemesIndex(options: PuzzleThemeOptions): HTMLElement {
  const main = document.createElement('main');
  main.className = 'puzzle-themes-index';
  const title = document.createElement('h1');
  title.className = 'site-section-heading puzzle-themes-title';
  title.textContent = t('puzzle.themesTitle');
  main.append(title, recommendedSection(options));
  for (const group of puzzleThemeGroups(options)) {
    const section = document.createElement('section');
    section.className = 'puzzle-themes-group';
    section.dataset.puzzleThemeGroup = group.group;
    const heading = document.createElement('h2');
    heading.textContent = group.heading;
    const grid = document.createElement('div');
    grid.className = 'puzzle-themes-grid';
    grid.append(...group.entries.map(themeCard));
    section.append(heading, grid);
    main.append(section);
    if (group.group === 'phase') main.append(practiceRow());
  }
  return renderPuzzleMenuLayout('themes', main);
}
