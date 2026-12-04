// Content-language pairs: an English article and its page in a language the
// interface does not speak (Vietnamese, and Brazilian Portuguese since #1325).
// The zh renderings are URL-prefixed copies of ONE article, so their relation
// is derived; a content-language page is a SEPARATE article at its own slug,
// so nothing derives the relation between /blog/jieqi-platform and
// /blog/co-up. It has to be declared, or the pages compete instead of
// reinforcing each other.
//
// One list, two readers: prerender-articles.mjs turns each pair into the
// hreflang alternates of the whole group, and articles.ts draws a visible
// link from each content-language page to its English partner. Those pages
// stay out of the blog index by design (isArticleListedInThisEnv); the sitemap
// includes them for discovery alongside the reciprocal hreflang alternates.

export type ContentLanguage = 'vi' | 'pt';

export type CrossLanguagePair = { en: string } & Partial<Record<ContentLanguage, string>>;

export const CROSS_LANGUAGE_PAIRS: readonly CrossLanguagePair[] = [
  { en: 'jieqi-platform', vi: 'co-up' },
  { en: 'jieqi-openings', vi: 'khai-cuoc-co-up' },
  { en: 'jieqi', vi: 'luat-co-up' },
  { en: 'pikafish', vi: 'choi-co-tuong-voi-may', pt: 'xadrez-chines-contra-o-computador' },
  { en: 'lai-ly-huynh', vi: 'lai-ly-huynh-co-tuong' },
  { en: 'xiangqi', vi: 'luat-co-tuong', pt: 'regras-do-xadrez-chines' },
  { en: 'xiangqi-endgames', vi: 'tan-cuoc-co-tuong' },
  { en: 'meng-fanrui', vi: 'manh-phon-due-co-tuong' },
];

/** Each language's own name for itself: the label a reader of that language
 *  looks for, so it is never translated. */
export const LANGUAGE_ENDONYMS: Record<'en' | ContentLanguage, string> = {
  en: 'English',
  vi: 'Tiếng Việt',
  pt: 'Português',
};

export type LanguagePartner = { lang: 'en' | ContentLanguage; slug: string };

/** The other pages of `slug`'s pair, English first; empty when it has none. */
export function languagePartnersOf(slug: string): LanguagePartner[] {
  const pair = CROSS_LANGUAGE_PAIRS.find((p) => Object.values(p).includes(slug));
  if (!pair) return [];
  return (Object.entries(pair) as [LanguagePartner['lang'], string][])
    .filter(([, partnerSlug]) => partnerSlug !== slug)
    .map(([lang, partnerSlug]) => ({ lang, slug: partnerSlug }));
}
