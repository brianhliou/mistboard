// The profile Games tab's filters (lichess: the games filter): a variant
// select, a result switch, an opponent search and a date range, all held in the
// page URL (/@/handle?variant=jieqi&result=win&vs=bob&from=2026-11-01&to=2026-11-30).
// The rating rail's rows set the same variant.
//
// The server is the source of truth: the filters are query parameters of
// /api/users/:handle/games, because the list is paginated and a filter cannot
// be a narrowing of the page in hand.

import type { RatingVariant } from '@mistboard/game';
import { type I18nKey, t } from './i18n/catalog.js';
import type { Locale } from './i18n/locale.js';

// Profile filters include casual activity without widening any rated surface.
export type ProfileGamesVariant = RatingVariant | 'ffq-banqi';

export type ProfileGameResult = 'win' | 'loss' | 'draw';

export type ProfileGamesFilter = {
  variant: ProfileGamesVariant | null;
  result: ProfileGameResult | null;
  vs: string | null;
  /** First day the game ended on, YYYY-MM-DD in the viewer's zone, inclusive. */
  from: string | null;
  /** Last day the game ended on, YYYY-MM-DD in the viewer's zone, inclusive. */
  to: string | null;
};

export const NO_PROFILE_GAMES_FILTER: ProfileGamesFilter = {
  variant: null,
  result: null,
  vs: null,
  from: null,
  to: null,
};

const RESULTS: readonly ProfileGameResult[] = ['win', 'loss', 'draw'];
const HANDLE = /^[a-zA-Z0-9_-]{1,40}$/;
const FILTER_KEYS = ['variant', 'result', 'vs', 'from', 'to'] as const;

export function hasProfileGamesFilter(filter: ProfileGamesFilter): boolean {
  return FILTER_KEYS.some((key) => filter[key] !== null);
}

/** A real calendar day as YYYY-MM-DD, or null (2026-02-30 is not one). */
export function profileGamesDay(value: string | null | undefined): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value) ? value : null;
}

/** The two bounds in order: a range typed backwards is the same range. */
function orderedDays(
  from: string | null,
  to: string | null,
): Pick<ProfileGamesFilter, 'from' | 'to'> {
  return from && to && from > to ? { from: to, to: from } : { from, to };
}

/** The filter a profile URL holds. Anything malformed is dropped, never
 *  guessed at: `isVariant` is the rail's own list of pools. */
export function profileGamesFilterFromSearch(
  search: string,
  isVariant: (value: string) => value is ProfileGamesVariant,
): ProfileGamesFilter {
  const params = new URLSearchParams(search);
  const variant = params.get('variant') ?? '';
  const result = params.get('result') ?? '';
  const vs = (params.get('vs') ?? '').trim();
  return {
    variant: isVariant(variant) ? variant : null,
    result: (RESULTS as readonly string[]).includes(result) ? (result as ProfileGameResult) : null,
    vs: HANDLE.test(vs) ? vs : null,
    ...orderedDays(profileGamesDay(params.get('from')), profileGamesDay(params.get('to'))),
  };
}

/** The query a filter adds to the page URL. The API read adds the zone the
 *  days are read in (profileGamesApiParams). */
export function profileGamesFilterParams(filter: ProfileGamesFilter): URLSearchParams {
  const params = new URLSearchParams();
  for (const key of FILTER_KEYS) {
    const value = filter[key];
    if (value) params.set(key, value);
  }
  return params;
}

/** The query for /api/users/:handle/games: the filter, plus the browser's time
 *  zone when a date bound is set, so a day means the viewer's day (the list's
 *  day headers are local too). The page URL leaves the zone out. */
export function profileGamesApiParams(
  filter: ProfileGamesFilter,
  timeZone: string | undefined = browserTimeZone(),
): URLSearchParams {
  const params = profileGamesFilterParams(filter);
  if ((filter.from || filter.to) && timeZone) params.set('tz', timeZone);
  return params;
}

function browserTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

/** The current page URL with the filter written in and nothing else changed. */
export function profileUrlWithFilter(href: string, filter: ProfileGamesFilter): string {
  const url = new URL(href);
  for (const key of FILTER_KEYS) url.searchParams.delete(key);
  for (const [key, value] of profileGamesFilterParams(filter)) url.searchParams.set(key, value);
  return `${url.pathname}${url.search}${url.hash}`;
}

const RESULT_LABEL: Record<ProfileGameResult | 'all', I18nKey> = {
  all: 'profile.filterAll',
  win: 'profile.filterWins',
  loss: 'profile.filterLosses',
  draw: 'profile.filterDraws',
};

export type ProfileGamesToolbar = {
  el: HTMLElement;
  /** Re-sync the controls after the filter changed elsewhere (the rail). */
  sync(filter: ProfileGamesFilter): void;
  /** Offer these handles as opponent suggestions. */
  suggestOpponents(handles: Iterable<string>): void;
};

function labelledField(className: string, text: string, control: HTMLElement): HTMLLabelElement {
  const label = document.createElement('label');
  label.className = className;
  const span = document.createElement('span');
  span.textContent = text;
  label.append(span, control);
  return label;
}

/**
 * Variant select, result switch, opponent search and date range, in one row
 * above the list. `onChange` gets the whole next filter. `variants` are the
 * variants the player has games in, in rail order.
 */
export function buildProfileGamesToolbar(opts: {
  handle: string;
  filter: ProfileGamesFilter;
  locale: Locale;
  variants: readonly ProfileGamesVariant[];
  variantLabel(variant: ProfileGamesVariant): string;
  onChange(next: ProfileGamesFilter): void;
}): ProfileGamesToolbar {
  const { locale } = opts;
  let filter = opts.filter;
  const bar = document.createElement('div');
  bar.className = 'profile-games-tools';

  const variantSelect = document.createElement('select');
  variantSelect.className = 'profile-games-variant-select';
  const allOption = document.createElement('option');
  allOption.value = '';
  allOption.textContent = t('profile.filterAllVariants', {}, locale);
  variantSelect.append(allOption);
  const variantIds = new Set<string>();
  const addVariant = (variant: ProfileGamesVariant) => {
    if (variantIds.has(variant)) return;
    variantIds.add(variant);
    const el = document.createElement('option');
    el.value = variant;
    el.textContent = opts.variantLabel(variant);
    variantSelect.append(el);
  };
  for (const variant of opts.variants) addVariant(variant);
  variantSelect.addEventListener('change', () => {
    const variant = (variantSelect.value || null) as ProfileGamesVariant | null;
    if (variant === filter.variant) return;
    opts.onChange({ ...filter, variant });
  });
  const variantField = labelledField(
    'profile-games-variant',
    t('profile.filterVariant', {}, locale),
    variantSelect,
  );

  const results = document.createElement('div');
  results.className = 'profile-games-results';
  results.setAttribute('role', 'group');
  results.setAttribute('aria-label', t('profile.filterResult', {}, locale));
  const resultButtons = new Map<ProfileGameResult | 'all', HTMLButtonElement>();
  for (const value of ['all', ...RESULTS] as const) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'profile-games-result';
    button.dataset.result = value;
    button.textContent = t(RESULT_LABEL[value], {}, locale);
    button.addEventListener('click', () => {
      const result = value === 'all' ? null : value;
      if (result === filter.result) return;
      opts.onChange({ ...filter, result });
    });
    resultButtons.set(value, button);
    results.append(button);
  }

  const opponent = document.createElement('form');
  opponent.className = 'profile-games-opponent';
  opponent.setAttribute('role', 'search');
  const input = document.createElement('input');
  input.type = 'search';
  input.className = 'profile-games-opponent-input';
  input.placeholder = t('profile.filterOpponentPlaceholder', {}, locale);
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.maxLength = 40;
  const listId = `profile-opponents-${opts.handle}`;
  const datalist = document.createElement('datalist');
  datalist.id = listId;
  input.setAttribute('list', listId);
  opponent.append(
    labelledField('profile-games-opponent-label', t('profile.filterOpponent', {}, locale), input),
    datalist,
  );
  const applyOpponent = () => {
    const value = input.value.trim().replace(/^@/, '');
    const vs = HANDLE.test(value) ? value : null;
    if (vs?.toLowerCase() === filter.vs?.toLowerCase()) return;
    opts.onChange({ ...filter, vs });
  };
  opponent.addEventListener('submit', (event) => {
    event.preventDefault();
    applyOpponent();
  });
  // Picking a suggestion or clearing the field (the search input's own x)
  // applies at once; typing waits for Enter.
  input.addEventListener('change', applyOpponent);
  input.addEventListener('search', applyOpponent);

  // Native date inputs: the phone's own date wheel, no picker to maintain.
  const dates = document.createElement('div');
  dates.className = 'profile-games-dates';
  const dateInput = () => {
    const el = document.createElement('input');
    el.type = 'date';
    el.className = 'profile-games-date-input';
    return el;
  };
  const fromInput = dateInput();
  const toInput = dateInput();
  const applyDates = () => {
    const next = orderedDays(profileGamesDay(fromInput.value), profileGamesDay(toInput.value));
    if (next.from === filter.from && next.to === filter.to) return;
    opts.onChange({ ...filter, ...next });
  };
  fromInput.addEventListener('change', applyDates);
  toInput.addEventListener('change', applyDates);
  dates.append(
    labelledField('profile-games-date', t('profile.filterFrom', {}, locale), fromInput),
    labelledField('profile-games-date', t('profile.filterTo', {}, locale), toInput),
  );

  bar.append(variantField, results, opponent, dates);

  const sync = (next: ProfileGamesFilter) => {
    filter = next;
    // A variant from the URL or the rail that the player has no games in
    // still shows as selected rather than reading as "All variants".
    if (filter.variant) addVariant(filter.variant);
    variantSelect.value = filter.variant ?? '';
    for (const [value, button] of resultButtons) {
      button.setAttribute('aria-pressed', String((filter.result ?? 'all') === value));
    }
    if (document.activeElement !== input) input.value = filter.vs ?? '';
    fromInput.value = filter.from ?? '';
    toInput.value = filter.to ?? '';
    // Each bound limits the other's picker, so a backwards range is hard to pick.
    toInput.min = filter.from ?? '';
    fromInput.max = filter.to ?? '';
  };
  sync(filter);

  return {
    el: bar,
    sync,
    suggestOpponents(handles) {
      const known = new Set(Array.from(datalist.options, (option) => option.value.toLowerCase()));
      for (const handle of handles) {
        if (known.has(handle.toLowerCase())) continue;
        known.add(handle.toLowerCase());
        const option = document.createElement('option');
        option.value = handle;
        datalist.append(option);
      }
    },
  };
}
