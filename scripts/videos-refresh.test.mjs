import assert from 'node:assert/strict';
import test from 'node:test';

import { newCandidates, renderComment, renderFailure, reportedIds } from './videos-refresh.mjs';

const YT = {
  id: 'abcdefghijk',
  title: 'Xiangqi endgames [part 1]',
  author: 'Coach',
  durationMinutes: 12,
  views: 4200,
};
const BB = {
  bvid: 'BV1xx411c7mD',
  title: '揭棋入门',
  author: '象棋课堂',
  durationMinutes: 9,
  views: 120000,
};

test('a month with nothing new posts nothing', () => {
  assert.equal(renderComment([{ label: 'YouTube, English', rows: [] }], '2027-01-01'), null);
  const reported = reportedIds([
    renderComment(
      [
        { label: 'B', rows: [BB] },
        { label: 'Y', rows: [YT] },
      ],
      'x',
    ),
  ]);
  assert.deepEqual(newCandidates([YT, BB], reported), []);
});

test('only candidates no earlier comment linked are new', () => {
  const earlier = `- [old](https://www.youtube.com/watch?v=${YT.id}) · Coach`;
  const fresh = { ...YT, id: 'zyxwvutsrqp' };
  assert.deepEqual(newCandidates([YT, fresh, BB], reportedIds([earlier])), [fresh, BB]);
});

test('the comment links every new candidate and keeps link text intact', () => {
  const body = renderComment([{ label: 'YouTube, English', rows: [YT] }], '2027-01-01');
  assert.match(body, /## Video candidates, 2027-01-01/);
  assert.match(
    body,
    /\[Xiangqi endgames part 1\]\(https:\/\/www\.youtube\.com\/watch\?v=abcdefghijk\)/,
  );
  assert.match(body, /4k views/);
});

test('a long shelf is cut with a count, not dropped silently', () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({
    ...YT,
    id: `id${String(i).padStart(9, '0')}`,
  }));
  const body = renderComment([{ label: 'Y', rows }], 'x');
  assert.equal(body.match(/^- \[/gm).length, 25);
  assert.match(body, /and 5 more/);
});

test('a failed sweep says so rather than reading as a quiet month', () => {
  assert.match(renderFailure('2027-01-01', 'bilibili 412'), /sweep failed.*bilibili 412/);
});
