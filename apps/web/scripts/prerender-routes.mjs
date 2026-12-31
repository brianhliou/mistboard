import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

// Locale groups are declared once in the route table, for rendering and lookup.
// A variant row is in every locale only for the variants its `localizedVariants`
// catalog lists (xiangqi alone when the row names none); the rest stay English.
export function expandPrerenderRoutes(table, catalogs) {
  return table.flatMap((row) => {
    const variants = row.variants ? catalogs[row.variants] : [null];
    if (!variants) throw new Error(`Missing prerender variant catalog: ${row.variants}`);
    const localized = row.localizedVariants ? catalogs[row.localizedVariants] : ['xiangqi'];
    if (!localized) throw new Error(`Missing prerender variant catalog: ${row.localizedVariants}`);
    return variants.flatMap((variant) => {
      const locales = !variant || localized.includes(variant) ? row.locales : ['en'];
      // metaByLocale is the xiangqi board's copy; another variant takes its own
      // from metaByVariant, else the catalog keys. A localized variant must have
      // its copy in every locale, so a zh page never falls back to English.
      const metaByLocale =
        variant && variant !== 'xiangqi' ? row.metaByVariant?.[variant] : row.metaByLocale;
      // A row with a headExport asks its module for the words instead.
      if (variant && variant !== 'xiangqi' && locales.length > 1 && !row.headExport)
        for (const locale of locales)
          if (!metaByLocale?.[locale])
            throw new Error(`Missing prerender meta for ${variant} in ${locale}`);
      return locales.map((locale) => {
        const prefix = locale === 'en' ? '' : `/${locale.toLowerCase()}`;
        return {
          ...row,
          locale,
          locales,
          metaByLocale,
          variant,
          route: prefix + row.route.replace(':variant', variant ?? ''),
          file: (prefix ? `${prefix.slice(1)}/` : '') + row.file.replace(':variant', variant ?? ''),
        };
      });
    });
  });
}

// Under country/, which the sitemap walk (prerender-sitemap.mjs) does not enter:
// a country copy shares its page's URL, and a shorter copy recorded in the page's
// place would drop the page from the sitemap.
const countryFile = (file, country) => `country/${country.toLowerCase()}/${file}`;

// A row whose content depends on the visitor's country names those countries
// (/videos: no YouTube cards in mainland China). Each gets its own baked file at
// the same URL; the server picks it, and everyone else gets the row's own file.
export function prerenderBakeRows(rows) {
  return rows.flatMap((row) => [
    row,
    ...(row.countries ?? []).map((country) => ({
      ...row,
      country,
      file: countryFile(row.file, country),
      aliasFiles: undefined,
    })),
  ]);
}

export function prerenderRouteManifest(rows, prebuilt = []) {
  const routes = [
    ...prebuilt,
    ...rows.map(({ route, file, kind, fallback, countries }) => ({
      route,
      file,
      ...(kind ? { kind } : {}),
      ...(fallback ? { fallback } : {}),
      ...(countries
        ? {
            countryFiles: Object.fromEntries(
              countries.map((country) => [country, countryFile(file, country)]),
            ),
          }
        : {}),
    })),
  ];
  const paths = routes.map(({ route }) => route);
  if (new Set(paths).size !== paths.length) throw new Error('Duplicate prerender route');
  return { version: 1, routes };
}

export function prerenderAlternateLinks(row, host) {
  if (row.locales.length < 2) return '';
  const path = row.route.replace(/^\/zh-han[st](?=\/|$)/, '');
  return [
    ...row.locales.map(
      (locale) =>
        `<link rel="alternate" hreflang="${locale}" href="${host}${locale === 'en' ? '' : `/${locale.toLowerCase()}`}${path}">`,
    ),
    `<link rel="alternate" hreflang="x-default" href="${host}${path}">`,
  ].join('');
}

// Check the final files, including article translation groups written outside
// the route table. A declared alternate must have an emitted canonical page.
export async function prerenderAlternateProblems(distDir, host) {
  const pages = [];
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'assets' && !entry.name.startsWith('.')) await walk(file);
      } else if (entry.name.endsWith('.html')) {
        pages.push({ file: relative(distDir, file), html: await readFile(file, 'utf8') });
      }
    }
  };
  await walk(distDir);
  const links = (html, rel) =>
    [...html.matchAll(/<link\b[^>]*>/g)]
      .map(([tag]) => ({
        rel: tag.match(/\brel="([^"]+)"/)?.[1],
        href: tag.match(/\bhref="([^"]+)"/)?.[1],
        lang: tag.match(/\bhreflang="([^"]+)"/)?.[1],
      }))
      .filter((link) => link.rel === rel && link.href);
  const canonicalUrls = new Set(
    pages.flatMap(({ html }) =>
      links(html, 'canonical').map(({ href }) => new URL(href, host).href),
    ),
  );
  return pages.flatMap(({ file, html }) =>
    links(html, 'alternate')
      .filter(({ lang }) => lang)
      .filter(({ href }) => !canonicalUrls.has(new URL(href, host).href))
      .map(({ href }) => `${file}: alternate ${href} has no emitted canonical page`),
  );
}
