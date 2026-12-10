import './variant-tenant/register-tenants.js';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CRAWLER_STUDY, crawlerFixtureSources } from './crawler-content-fixtures.js';
import { DATA_DOWNLOAD_FIXTURE } from './data-page-fixtures.js';
import { serveSpaShellWithRoutePreloads, serveStudyPage } from './server-static-pages.js';
import { dataPageDatasetLd, licenseUrl } from './structured-data.js';

const host = 'https://mistboard.test';
const shell =
  '<html lang="en"><head><title>Default</title></head><body><div id="app"></div></body></html>';

function capture() {
  const response = {
    body: '',
    writeHead() {},
    end(body: string) {
      response.body = body;
    },
  };
  return response as unknown as ServerResponse & { body: string };
}

async function staticDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'mistboard-structured-data-'));
  await writeFile(join(dir, 'index.html'), shell);
  return dir;
}

/** Every JSON-LD document in the page head, parsed as a crawler would. */
function jsonLd(html: string): Record<string, unknown>[] {
  const head = html.slice(0, html.indexOf('</head>'));
  return [...head.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(
    (match) => JSON.parse(match[1] ?? '') as Record<string, unknown>,
  );
}

function ofType(html: string, type: string): Record<string, unknown>[] {
  return jsonLd(html).filter((doc) => doc['@type'] === type);
}

function crumbs(html: string): [string, string][] {
  const lists = ofType(html, 'BreadcrumbList');
  assert.equal(lists.length, 1, 'one BreadcrumbList');
  const items = lists[0]?.itemListElement as { position: number; name: string; item: string }[];
  assert.deepEqual(
    items.map((entry) => entry.position),
    items.map((_, index) => index + 1),
  );
  return items.map((entry) => [entry.name, entry.item]);
}

async function study(params: {
  chapterId?: string;
  localeSlug?: 'en' | 'zh-hans' | 'zh-hant';
  visibility?: 'public' | 'unlisted';
}): Promise<string> {
  const response = capture();
  await serveStudyPage({
    response,
    staticDir: await staticDir(),
    publicHost: host,
    studyId: CRAWLER_STUDY.id,
    ...(params.chapterId ? { chapterId: params.chapterId } : {}),
    ...(params.localeSlug ? { localeSlug: params.localeSlug } : {}),
    getStudy: async () => ({ ...CRAWLER_STUDY, visibility: params.visibility ?? 'public' }),
  });
  return response.body;
}

async function shellPage(pathname: string, search = ''): Promise<string> {
  const response = capture();
  await serveSpaShellWithRoutePreloads({
    ...crawlerFixtureSources(),
    response,
    staticDir: await staticDir(),
    pathname,
    search,
    publicHost: host,
  });
  return response.body;
}

test('study page: Home > Study > study, and the chapter on a chapter page', async () => {
  assert.deepEqual(crumbs(await study({})), [
    ['Mistboard', `${host}/`],
    ['Study', `${host}/study`],
    ['Study classical xiangqi compositions', `${host}/study/CrawlerStudy`],
  ]);
  assert.deepEqual(crumbs(await study({ chapterId: 'CrawlerChapter' })), [
    ['Mistboard', `${host}/`],
    ['Study', `${host}/study`],
    ['Study classical xiangqi compositions', `${host}/study/CrawlerStudy`],
    ['Seven Stars', `${host}/study/CrawlerStudy/CrawlerChapter`],
  ]);
});

test('study page: zh names and URLs in the page locale', async () => {
  assert.deepEqual(crumbs(await study({ localeSlug: 'zh-hant' })), [
    ['Mistboard', `${host}/zh-hant`],
    ['研習', `${host}/zh-hant/study`],
    ['象棋經典研習排局', `${host}/zh-hant/study/CrawlerStudy`],
  ]);
  assert.deepEqual(crumbs(await study({ localeSlug: 'zh-hans' })).slice(1, 3), [
    ['研习', `${host}/zh-hans/study`],
    ['象棋经典研习排局', `${host}/zh-hans/study/CrawlerStudy`],
  ]);
});

test('an unlisted study gets no breadcrumb (planted: the public gate holds)', async () => {
  assert.deepEqual(jsonLd(await study({ visibility: 'unlisted' })), []);
});

test('player page: Home > Xiangqi players > player, in each locale', async () => {
  assert.deepEqual(crumbs(await shellPage('/players/crawler-player')), [
    ['Mistboard', `${host}/`],
    ['Xiangqi players', `${host}/players`],
    ['Meng Fanrui (孟繁睿)', `${host}/players/crawler-player`],
  ]);
  assert.deepEqual(crumbs(await shellPage('/zh-hans/players/crawler-player')), [
    ['Mistboard', `${host}/zh-hans`],
    ['象棋棋手', `${host}/zh-hans/players`],
    ['孟繁睿', `${host}/zh-hans/players/crawler-player`],
  ]);
});

test('/data: a Dataset with the stated license and the files the page lists', async () => {
  const html = await shellPage('/data');
  const datasets = ofType(html, 'Dataset');
  assert.equal(datasets.length, 1);
  const dataset = datasets[0]!;
  assert.equal(dataset.name, 'Game data · Mistboard');
  assert.match(String(dataset.description), /CC BY 4\.0/);
  assert.equal(dataset.url, `${host}/data`);
  assert.equal(dataset.license, 'https://creativecommons.org/licenses/by/4.0/');
  assert.deepEqual(dataset.creator, {
    '@type': 'Organization',
    name: 'Mistboard',
    url: `${host}/`,
  });
  const distribution = dataset.distribution as Record<string, unknown>[];
  assert.ok(distribution.length > 0);
  for (const download of distribution) {
    assert.equal(download['@type'], 'DataDownload');
    assert.equal(download.encodingFormat, 'application/gzip');
    const path = String(download.contentUrl).replace(host, '');
    // Nothing beyond the page: every file the Dataset names is linked in the body.
    assert.ok(html.includes(`href="${path}"`), `${path} is linked on /data`);
  }
  assert.deepEqual(
    distribution.map((d) => d.contentUrl),
    DATA_DOWNLOAD_FIXTURE.months.flatMap((m) => m.files.map((f) => `${host}${f.path}`)),
  );
  assert.equal(ofType(html, 'BreadcrumbList').length, 0);
});

test('/data Dataset: no license it cannot name, so no Dataset (planted)', () => {
  assert.equal(licenseUrl('CC BY 4.0'), 'https://creativecommons.org/licenses/by/4.0/');
  assert.equal(licenseUrl('CC-BY-4.0'), 'https://creativecommons.org/licenses/by/4.0/');
  assert.equal(licenseUrl('CC BY-SA 4.0'), null);
  assert.equal(
    dataPageDatasetLd(host, { ...DATA_DOWNLOAD_FIXTURE, license: 'All rights reserved' }, 'en'),
    null,
  );
});

test('other shell routes carry no structured data of ours', async () => {
  assert.deepEqual(jsonLd(await shellPage('/stats')), []);
});
