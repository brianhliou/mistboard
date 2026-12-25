import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isPlayIndexPath,
  PLAY_PAGES,
  playPageForGameSpec,
  playPageFromPath,
} from './play-pages.js';

test('every page is found by its path in each language, and by its game', () => {
  for (const page of PLAY_PAGES) {
    for (const prefix of ['', '/zh-hans', '/zh-hant']) {
      assert.equal(playPageFromPath(`${prefix}/play/${page.slug}`), page);
      assert.equal(playPageFromPath(`${prefix}/play/${page.slug}/`), page);
    }
    assert.equal(playPageForGameSpec(page.gameSpecId), page);
  }
  assert.equal(new Set(PLAY_PAGES.map(({ slug }) => slug)).size, PLAY_PAGES.length);
  assert.equal(new Set(PLAY_PAGES.map(({ gameSpecId }) => gameSpecId)).size, PLAY_PAGES.length);
});

test('a path that names no game finds none', () => {
  for (const path of [
    '/play',
    '/play/',
    '/play/chess',
    '/play/jieqi/x',
    '/rules/jieqi',
    '/vi/play/jieqi',
  ]) {
    assert.equal(playPageFromPath(path), null, path);
  }
  assert.equal(playPageForGameSpec('fortress-xiangqi'), null);
});

test('the index is /play in each language and nothing below it', () => {
  for (const path of ['/play', '/play/', '/zh-hans/play', '/zh-hant/play/']) {
    assert.equal(isPlayIndexPath(path), true, path);
  }
  for (const path of ['/', '/play/jieqi', '/player', '/zh-hans']) {
    assert.equal(isPlayIndexPath(path), false, path);
  }
});
