import assert from 'node:assert/strict';
import test from 'node:test';
import { gameIdsFromReportText, REPORT_GAME_LINKS_MAX } from './player-report-links.js';

const hosts = new Set(['mistboard.com', 'www.mistboard.com']);
const ids = (text: string) => gameIdsFromReportText(text, hosts);

test('every form of a game address on this site gives its game id', () => {
  for (const [text, id] of [
    ['https://mistboard.com/game/abc-123', 'abc-123'],
    ['http://www.mistboard.com/game/abc-123?ply=12#board', 'abc-123'],
    ['https://mistboard.com/xiangqi/game/xq_1f2e', 'xq_1f2e'],
    ['https://mistboard.com/zh-hans/jieqi/game/jieqi_9/', 'jieqi_9'],
    ['https://mistboard.com/zh-hant/game/abc', 'abc'],
    ['https://mistboard.com/room/xq_1f2e', 'xq_1f2e'],
    ['mistboard.com/xiangqi/game/xq_1', 'xq_1'],
    ['/xiangqi/game/xq_1', 'xq_1'],
    ['see (https://mistboard.com/game/abc), move 12.', 'abc'],
    ['他用了引擎：https://mistboard.com/game/abc。请看', 'abc'],
    ['HTTPS://MISTBOARD.COM/game/aBc', 'aBc'],
  ] as const) {
    assert.deepEqual(ids(text), [id], text);
  }
});

test('other hosts, lookalikes and pages that are not a played game are ignored', () => {
  for (const text of [
    'https://example.com/game/abc',
    'example.com/game/abc',
    '//example.com/game/abc',
    'https://mistboard.com.example.com/game/abc',
    'https://mistboard.com@example.com/game/abc',
    'https://example.com/?next=/game/abc',
    'https://example.com/?next=https://example.org/game/abc',
    'notmistboard.com/game/abc',
    'ftp://mistboard.com/game/abc',
    'https://mistboard.com/historical-xiangqi/game/h-1',
    'https://mistboard.com/@/someone',
    'https://mistboard.com/games',
    'he played badly and/or slowly',
    '',
  ]) {
    assert.deepEqual(ids(text), [], text);
  }
});

test('a repeated game counts once and the list is capped', () => {
  assert.deepEqual(ids('/game/a /game/b https://mistboard.com/game/a'), ['a', 'b']);
  const many = Array.from({ length: 50 }, (_, i) => `/game/g${i}`).join('\n');
  assert.equal(ids(many).length, REPORT_GAME_LINKS_MAX);
});

test('a hostile text is read in linear time', () => {
  const started = performance.now();
  ids(`${'a.'.repeat(1500)}${'-'.repeat(1500)}`);
  assert.ok(performance.now() - started < 500);
});
