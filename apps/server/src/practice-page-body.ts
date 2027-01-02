// The anonymous practice shelf, from the same single resolving read as /api/practice.
import { PRACTICE_LEAD, PRACTICE_SECTIONS, practiceCatalogSlugs } from '@mistboard/game';
import type { BoardLocale } from './board-text-copy.js';
import { dataCopy } from './data-page-body.js';
import * as persistence from './persistence.js';
import type { PracticeStudySummary } from './persistence-studies.js';
import { escapeHtml } from './study-page-body.js';

const LOCALES: Record<string, BoardLocale> = {
  '/practice': 'en',
  '/zh-hans/practice': 'zh-Hans',
  '/zh-hant/practice': 'zh-Hant',
};
const LOCALE_PREFIX: Record<BoardLocale, string> = {
  en: '',
  'zh-Hans': '/zh-hans',
  'zh-Hant': '/zh-hant',
};
const LEVELS = [
  ['start', 'practice.level.start'],
  ['harder', 'practice.level.harder'],
] as const;

export function practicePageBody(
  studies: readonly PracticeStudySummary[],
  locale: BoardLocale,
): string {
  const copy = (key: Parameters<typeof dataCopy>[1], params?: Parameters<typeof dataCopy>[2]) =>
    escapeHtml(dataCopy(locale, key, params));
  const bySlug = new Map(studies.map((study) => [study.slug, study]));
  const sets = PRACTICE_SECTIONS.flatMap((section) => section.cards).flatMap((card) => {
    const study = bySlug.get(card.slug);
    if (!study) return [];
    const overlay = study.i18n[locale] as { name?: unknown } | undefined;
    const name =
      typeof overlay?.name === 'string' && overlay.name.trim()
        ? overlay.name
        : study.name || card.title;
    const total = study.exercises.length;
    const hold = study.exercises.filter((exercise) => exercise.hold).length;
    return [{ card, study, name, total, hold, win: total - hold }];
  });
  const sum = (field: 'total' | 'hold' | 'win') => sets.reduce((n, set) => n + set[field], 0);
  const total = sum('total');
  const counts =
    total > 0
      ? ` ${copy('practice.leadCounts', { sets: sets.length, total, win: sum('win'), hold: sum('hold') })}`
      : '';
  const progress =
    total > 0 ? `<p>${copy('practice.solvedOfTotal', { solved: 0, total })}</p>` : '';
  const lead = sets.some((set) => PRACTICE_LEAD.path.startsWith(`/practice/${set.card.slug}/`))
    ? `<p>${copy('practice.claim')} ${copy('practice.claimRest')}</p>`
    : '';
  const shelf = LEVELS.map(([level, label]) => {
    const items = sets
      .filter((set) => set.card.level === level)
      .map(
        ({ study, name, win, hold }) =>
          `<li><a href="/study/${encodeURIComponent(study.id)}">${escapeHtml(name)}</a><p>${copy('practice.winHold', { win, hold })}</p></li>`,
      );
    return items.length
      ? `<section><h2>${copy(label)}</h2><ul>${items.join('')}</ul></section>`
      : '';
  }).join('');
  const prefix = LOCALE_PREFIX[locale];
  const links = `<p><a href="${prefix}/blog/xiangqi-endgames">${copy('practice.fullTable')}</a></p><p><a href="/editor/xiangqi">${copy('practice.ownPosition')}</a></p>`;
  return `<main><h1>${copy('practice.section.endgames')}</h1><p>${copy('practice.lead')}${counts}</p>${progress}${lead}${shelf || `<p>${copy('practice.empty')}</p>`}${links}</main>`;
}

export async function practiceRouteBody(
  pathname: string,
  load: typeof persistence.getPracticeStudiesBySlug = persistence.getPracticeStudiesBySlug,
): Promise<string | null> {
  const locale = LOCALES[pathname.replace(/\/+$/, '')];
  if (!locale) return null;
  // No cache, just like /api/practice. No progress/private reader query.
  return practicePageBody(await load(practiceCatalogSlugs()), locale);
}
