// JSON-LD for the server-rendered pages (#1353): BreadcrumbList on study and
// player pages, Dataset on /data. The prerendered article and rules pages build
// theirs in apps/web/src/article-structured-data.ts.
//
// Every value here is already on the page it describes: a breadcrumb names the
// page's own title and its section, and the /data Dataset links only the files
// the page lists. Nothing reads a game, so no hidden-information state can
// leak through it.
import type { BoardLocale } from './board-text-copy.js';
import { DATA_PAGE_COPY } from './data-page-copy.js';
import type { DataFileFormat, DataListing } from './game-data-files.js';
import type { StudyChapterRecord, StudyWithChapters } from './persistence-studies.js';
import { localizedField, type StudyPageLocale } from './study-page-body.js';

export type JsonLd = Record<string, unknown>;
export type Crumb = { name: string; url: string };

export const CC_BY_4_URL = 'https://creativecommons.org/licenses/by/4.0/';

export function breadcrumbListLd(crumbs: readonly Crumb[]): JsonLd {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: crumbs.map((crumb, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: crumb.name,
      item: crumb.url,
    })),
  };
}

export type PathCrumb = { name: string; path: string };

/** A BreadcrumbList from site paths, made absolute on `host`. */
export function pathBreadcrumbLd(host: string, crumbs: readonly PathCrumb[]): JsonLd {
  return breadcrumbListLd(
    crumbs.map((crumb) => ({ name: crumb.name, url: `${host}${crumb.path}` })),
  );
}

/** One script tag per document, `<` escaped so no value can close the tag. */
export function jsonLdScripts(docs: readonly JsonLd[]): string {
  return docs
    .map(
      (doc) =>
        `<script type="application/ld+json">${JSON.stringify(doc).replace(/</g, '\\u003c')}</script>`,
    )
    .join('');
}

/** The home page of a locale prefix ('' , '/zh-hans', '/zh-hant'). */
export function localizedHomeUrl(host: string, localePath: string): string {
  return localePath ? `${host}${localePath}` : `${host}/`;
}

/** Home > Studies > study (> chapter, on a chapter page). */
export function studyBreadcrumbLd(params: {
  host: string;
  study: StudyWithChapters;
  chapter?: StudyChapterRecord | null;
  locale: StudyPageLocale;
  localePath: string;
}): JsonLd {
  const { host, study, chapter, locale, localePath } = params;
  const studyUrl = `${host}${localePath}/study/${encodeURIComponent(study.id)}`;
  const crumbs: Crumb[] = [
    { name: 'Mistboard', url: localizedHomeUrl(host, localePath) },
    { name: DATA_PAGE_COPY[locale]['nav.studies'], url: `${host}${localePath}/study` },
    { name: localizedField(study.name, study.i18n, locale, 'name'), url: studyUrl },
  ];
  if (chapter) {
    crumbs.push({
      name: localizedField(chapter.name, chapter.i18n, locale, 'name'),
      url: `${studyUrl}/${encodeURIComponent(chapter.id)}`,
    });
  }
  return breadcrumbListLd(crumbs);
}

const GZIP = 'application/gzip';

/** The URL of a license the site names in words ('CC BY 4.0'), or null. */
export function licenseUrl(name: string): string | null {
  return name
    .replace(/[\s-]+/g, ' ')
    .trim()
    .toUpperCase() === 'CC BY 4.0'
    ? CC_BY_4_URL
    : null;
}

const FORMAT_NAME: Record<DataFileFormat, string> = { jsonl: 'JSON lines', pgn: 'PGN' };

/**
 * The /data page as a Dataset: the license it states (CC BY 4.0), and a
 * DataDownload per closed month's file of every human game, the same files the
 * page lists. The files are gzipped JSON lines, so the encoding says gzip and
 * each download's name carries the inner format.
 */
export function dataPageDatasetLd(
  host: string,
  listing: DataListing,
  locale: BoardLocale,
): JsonLd | null {
  // Only a license we can name by URL; any other value gets no Dataset rather
  // than a guessed one.
  const license = licenseUrl(listing.license);
  if (!license) return null;
  const copy = DATA_PAGE_COPY[locale];
  const files = listing.months.flatMap((month) =>
    month.files.map((file) => ({
      '@type': 'DataDownload',
      name: `${file.fileName} (${FORMAT_NAME[file.format]}, ${month.month})`,
      encodingFormat: GZIP,
      contentUrl: `${host}${file.path}`,
    })),
  );
  const months = listing.months.map((month) => month.month).sort();
  return {
    '@context': 'https://schema.org',
    '@type': 'Dataset',
    name: `${copy['data.heading']} · Mistboard`,
    description: copy['data.subtitle'],
    url: `${host}/data`,
    license,
    isAccessibleForFree: true,
    creator: { '@type': 'Organization', name: 'Mistboard', url: `${host}/` },
    ...(months.length > 0 ? { temporalCoverage: `${months[0]}/${months[months.length - 1]}` } : {}),
    distribution: files,
  };
}
