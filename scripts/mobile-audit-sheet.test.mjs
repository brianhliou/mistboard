import assert from 'node:assert/strict';
import { test } from 'node:test';

import { markUnchanged, renderSheet } from './lib/mobile-audit-sheet.mjs';

const base = 'https://mistboard.com';

function row(overrides = {}) {
  return {
    page: 'home',
    device: 'iphone',
    url: '/',
    verdict: 'warn',
    findings: [{ severity: 'warn', rule: 'tiny-text', detail: '2 runs' }],
    shotFile: 'iphone-home.jpg',
    shotHeight: 1992,
    viewportWidth: 390,
    viewportHeight: 664,
    ...overrides,
  };
}

test('one card per page on the chosen device, in run order', () => {
  const html = renderSheet({
    base,
    startedAt: 's',
    device: 'iphone',
    results: [row(), row({ page: 'forum' }), row({ page: 'home', device: 'android' })],
  });
  assert.equal(html.match(/<article/g).length, 2);
  assert.ok(html.indexOf('<h2>home</h2>') < html.indexOf('<h2>forum</h2>'));
});

test('the fold mark sits at the viewport height as a share of the shot', () => {
  const html = renderSheet({ base, startedAt: 's', results: [row()] });
  assert.match(html, /class="fold" style="top: 33\.333%"/);
});

test('no fold mark when the page is shorter than one screen', () => {
  const html = renderSheet({ base, startedAt: 's', results: [row({ shotHeight: 600 })] });
  assert.doesNotMatch(html, /class="fold"/);
});

test('fails list before warns, and a skipped page still gets a card', () => {
  const html = renderSheet({
    base,
    startedAt: 's',
    results: [
      row({
        findings: [
          { severity: 'warn', rule: 'w', detail: '' },
          { severity: 'fail', rule: 'f', detail: '' },
        ],
      }),
      { page: 'review', device: 'iphone', skipped: 'no URL resolved' },
    ],
  });
  assert.ok(html.indexOf('<b>f</b>') < html.indexOf('<b>w</b>'));
  assert.match(html, /no URL resolved/);
});

test('reviewer notes and page text are escaped', () => {
  const html = renderSheet({
    base,
    startedAt: 's',
    results: [row({ findings: [{ severity: 'warn', rule: 'x', detail: '<img onerror=1>' }] })],
    notes: { home: 'Play <b>first</b>' },
  });
  assert.match(html, /Play &lt;b&gt;first&lt;\/b&gt;/);
  assert.doesNotMatch(html, /<img onerror/);
});

test('a compared sheet pairs each screen with its baseline, changed first', () => {
  const after = markUnchanged(
    [row({ layout: 'a' }), row({ page: 'forum', shotFile: 'iphone-forum.jpg', layout: 'b2' })],
    [
      row({ layout: 'a', shotFile: 'before-iphone-home.jpg' }),
      row({ page: 'forum', layout: 'b1', shotFile: 'before-iphone-forum.jpg' }),
    ],
  );
  const html = renderSheet({
    base: 'http://127.0.0.1:3360',
    startedAt: 's',
    results: after,
    beforeBase: base,
    beforeResults: [
      row({ shotFile: 'before-iphone-home.jpg' }),
      row({ page: 'forum', shotFile: 'before-iphone-forum.jpg' }),
    ],
  });
  assert.match(html, /<title>Before and after<\/title>/);
  assert.ok(html.indexOf('<h2>forum') < html.indexOf('<h2>home'), 'changed screen leads');
  assert.match(html, /shots\/before-iphone-forum\.jpg[\s\S]*shots\/iphone-forum\.jpg/);
  assert.match(html, /<h2>home <span class="badge same">unchanged/);
  assert.match(html, /<h2>forum <span class="badge diff">changed/);
});

// Planted failure: a screen whose fingerprint is missing on either side must
// show as changed. If this passes as unchanged, a crashed fingerprint would
// hide every screen from review.
test('a missing fingerprint never counts as unchanged', () => {
  const [both, oneSide] = markUnchanged(
    [row({ layout: null }), row({ page: 'forum', layout: 'x' })],
    [row({ layout: null }), row({ page: 'forum', layout: undefined })],
  );
  assert.equal(both.unchanged, false);
  assert.equal(oneSide.unchanged, false);
});

test('a page missing from the baseline run still gets an after shot', () => {
  const html = renderSheet({
    base,
    startedAt: 's',
    results: [row()],
    beforeBase: base,
    beforeResults: [],
  });
  assert.match(html, /not in the baseline run/);
  assert.match(html, /shots\/iphone-home\.jpg/);
});

test('a desktop shot carries no phone verdict line', () => {
  const html = renderSheet({
    base,
    startedAt: 's',
    results: [row({ device: 'desktop', verdict: 'shot', findings: [], viewportWidth: 1280 })],
  });
  assert.match(html, /<title>Desktop screens<\/title>/);
  assert.doesNotMatch(html, /No rule findings/);
});

// A compared run: home unchanged and clean on two devices, forum unchanged
// with a warn, review changed and clean. Shots named per page for counting.
function comparedRun(extra = {}) {
  const clean = { verdict: 'pass', findings: [] };
  const after = markUnchanged(
    [
      row({ ...clean, layout: 'h', shotFile: 'iphone-home.jpg' }),
      row({ page: 'forum', layout: 'f', shotFile: 'iphone-forum.jpg' }),
      row({ ...clean, page: 'review', layout: 'r2', shotFile: 'iphone-review.jpg' }),
      row({ ...clean, page: 'home', device: 'desktop', layout: 'd', shotFile: 'desktop-home.jpg' }),
    ],
    [
      row({ layout: 'h' }),
      row({ page: 'forum', layout: 'f' }),
      row({ page: 'review', layout: 'r1' }),
      row({ page: 'home', device: 'desktop', layout: 'd' }),
    ],
  );
  return renderSheet({
    base: 'http://127.0.0.1:3360',
    startedAt: 's',
    results: after,
    beforeBase: base,
    beforeResults: [
      row({ shotFile: 'before-iphone-home.jpg' }),
      row({ page: 'forum', shotFile: 'before-iphone-forum.jpg' }),
      row({ page: 'review', shotFile: 'before-iphone-review.jpg' }),
      row({ page: 'home', device: 'desktop', shotFile: 'before-desktop-home.jpg' }),
    ],
    ...extra,
  });
}

const imgs = (html, page) =>
  (html.match(new RegExp(`<img src="shots/(before-)?[a-z]+-${page}\\.jpg"`, 'g')) ?? []).length;
const hiddenLine = (html) => html.match(/<p class="hidden-list">([^<]*)<\/p>/)?.[1] ?? '';

test('an unchanged screen with no findings gets no card, only a name in the not-shown line', () => {
  const html = comparedRun();
  assert.equal(imgs(html, 'home'), 0);
  assert.doesNotMatch(html, /<h2>home/);
  assert.equal(hiddenLine(html), 'Unchanged, not shown: home (iphone), home (desktop)');
  assert.ok(
    html.indexOf('<p class="hidden-list">') > html.indexOf('Dashed line') &&
      html.indexOf('<p class="hidden-list">') < html.indexOf('<main'),
    'listed after the summary, above the cards',
  );
  assert.match(html, /4 pages, 1 changed, 0 fail, 1 warn/, 'summary still counts every row');
});

test('an unchanged screen with a warn keeps a card with its after shot only', () => {
  const html = comparedRun();
  assert.match(html, /<h2>forum <span class="badge same">unchanged/);
  assert.equal(imgs(html, 'forum'), 1);
  assert.match(html, /<img src="shots\/iphone-forum\.jpg"/);
  assert.match(html, /Unchanged from before\./);
  assert.match(html, /<b>tiny-text<\/b>/);
});

test('showUnchanged restores the full pair for every screen', () => {
  const html = comparedRun({ showUnchanged: true });
  assert.equal(imgs(html, 'home'), 4);
  assert.equal(imgs(html, 'forum'), 2);
  assert.equal(hiddenLine(html), '');
  assert.doesNotMatch(html, /Unchanged from before/);
});

// Planted failure: a changed screen with no findings must never be collapsed
// into the not-shown line. If it is, the one screen a review exists for is
// the one it hides.
test('a changed screen is never listed as not shown', () => {
  const html = comparedRun();
  assert.doesNotMatch(hiddenLine(html), /review/);
  assert.equal(imgs(html, 'review'), 2);
  assert.match(html, /<h2>review <span class="badge diff">changed/);
});

test('a sheet without a baseline shows every screen as before', () => {
  const html = renderSheet({
    base,
    startedAt: 's',
    results: [row({ verdict: 'pass', findings: [], unchanged: true })],
  });
  assert.equal(imgs(html, 'home'), 1);
  assert.doesNotMatch(html, /<p class="hidden-list">/);
});
