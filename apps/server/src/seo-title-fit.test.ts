import assert from 'node:assert/strict';
import test from 'node:test';
import { broadcastBoardTitle, broadcastRoundTitle, broadcastTourTitle } from './og-broadcast.js';
import { SEO_TITLE_MAX, seoTextLength } from './seo-meta-length.js';
import { cutToWidth, EVENT_NAME_STEPS, fitTitle } from './seo-title-fit.js';

const fits = (title: string) => seoTextLength(title) <= SEO_TITLE_MAX;

test('cutToWidth cuts at a word, or at a character when there is none', () => {
  assert.equal(cutToWidth('short', 10), 'short');
  assert.equal(cutToWidth('one two three four', 12), 'one two…');
  // A cut that lands on a space keeps the whole word before it.
  assert.equal(cutToWidth('one two three', 8), 'one two…');
  // Chinese has no spaces: cut by width, two to a character.
  assert.equal(cutToWidth('亚洲象棋锦标赛男子团体', 9), '亚洲象棋…');
});

test('fitTitle tries every frame, then the steps, then cuts', () => {
  const frames = [(n: string) => `${n} | Long suffix here`, (n: string) => `${n} | S`];
  assert.equal(fitTitle('Name', frames), 'Name | Long suffix here');
  const long = 'x'.repeat(60);
  assert.equal(fitTitle(long, frames), `${long} | S`);
  const longer = `${'word '.repeat(20)}tail`;
  const stepped = fitTitle(longer, frames, [() => 'stepped']);
  assert.equal(stepped, 'stepped | S');
  const cut = fitTitle(longer, frames);
  assert.ok(fits(cut) && cut.endsWith('… | S'), cut);
});

// The longest real event names on the 2026-12-08 prod crawl (#1351).
const LONGEST_EVENT =
  '2014 Zhongjun Huangjinhaian Cup 18th Asian Xiangqi Championship Women Individual';

test('a long event title drops " broadcast", then the sponsor cup (#1351)', () => {
  // Planted failure: the prod title was 102 wide.
  assert.ok(!fits(`${LONGEST_EVENT} | Mistboard broadcast`));
  assert.equal(
    broadcastTourTitle({
      name: '2014年中骏·黄金海岸杯第18届亚洲象棋锦标赛 女子个人',
      nameEn: LONGEST_EVENT,
    }),
    '2014 18th Asian Xiangqi Championship Women Individual | Mistboard',
  );
  assert.equal(
    broadcastTourTitle({
      name: 'x',
      nameEn: '2017 Chenluoping Cup 15th World Xiangqi Championship Women',
    }),
    '2017 Chenluoping Cup 15th World Xiangqi Championship Women | Mistboard',
  );
  // A short name keeps the whole frame.
  assert.equal(
    broadcastTourTitle({ name: 'x', nameEn: '2026 58th National Xiangqi Championship' }),
    '2026 58th National Xiangqi Championship | Mistboard broadcast',
  );
});

test('a long round title keeps the division that tells two events apart (#1351)', () => {
  const round = (name: string, event: string) => broadcastRoundTitle({ name }, { name: event });
  assert.equal(
    round('Round 10', LONGEST_EVENT),
    'Round 10 · 2014 Asian Championship Women Individual | Mistboard',
  );
  assert.equal(
    round('Round 7', LONGEST_EVENT),
    'Round 7 · 2014 Asian Xiangqi Championship Women Individual | Mistboard',
  );
  for (const group of ['A', 'B']) {
    assert.equal(
      round(
        'Round 1',
        `2012 Chenluoping Cup 17th Asian Xiangqi Championship Women Preliminary Group ${group}`,
      ),
      `Round 1 · 2012 Asian Championship Women Prelim Group ${group} | Mistboard`,
    );
  }
  assert.equal(
    round('Round 1', '2026 58th National Xiangqi Individual Championship Women'),
    'Round 1 · 2026 National Individual Championship Women | Mistboard',
  );
  assert.equal(
    round('Round 3', '2023 19th Asian Games Xiangqi Competition Women Individual'),
    'Round 3 · 2023 Asian Games Xiangqi Women Individual | Mistboard',
  );
  // Nothing left to drop: cut at a word.
  assert.equal(
    round('Round 10', '2026 Guangdong Ten Tigers VS Chongqing Top Ten Xiangqi Team Match'),
    'Round 10 · 2026 Guangdong Ten Tigers VS Chongqing Top Ten… | Mistboard',
  );
  // A name that fits is untouched.
  assert.equal(round('Round 1', '亚洲个人赛'), 'Round 1 · 亚洲个人赛 | Mistboard');
});

test('every crawled event and round title fits the ceiling (#1351)', () => {
  const events = [
    LONGEST_EVENT,
    '2012 Chenluoping Cup 17th Asian Xiangqi Championship Women Preliminary Group B',
    '2023 Princess Sirindhorn Cup 21st Asian Xiangqi Championship Women Individual',
    '2013 Yonghong Dekun Cup 16th Asian Xiangqi Individual Championship Women',
    '2026 Guangdong Ten Tigers VS Beijing Top Ten Xiangqi Challenge',
    '2026 32nd Five Rams Cup National Xiangqi Champions Tournament',
    '2025 1st North American Five Rams Cup Champion Invitational',
    "2026 National Xiangqi Women's Division A League Qualifier",
    '2026 Chunqiu Dayie Cup Xiangqi Masters Challenge',
  ];
  for (const name of events) {
    assert.ok(fits(broadcastTourTitle({ name })), name);
    for (const round of ['Round 10', 'Stage 2, Round 10', 'Semifinal', 'Game 15']) {
      const title = broadcastRoundTitle({ name: round }, { name });
      assert.ok(fits(title), title);
      assert.ok(title.startsWith(`${round} · `), title);
    }
  }
});

test('the Chinese event names lose their sponsor cup the same way (#1351)', () => {
  const zh = (name: string) =>
    fitTitle(
      name,
      [(n) => `${n} · 象棋赛事直播 | Mistboard`, (n) => `${n} | Mistboard`],
      EVENT_NAME_STEPS,
    );
  // 106 wide on prod with the suffix.
  assert.equal(
    zh('2014年中骏·黄金海岸杯第18届亚洲象棋锦标赛 男子团体'),
    '2014年中骏·黄金海岸杯第18届亚洲象棋锦标赛 男子团体 | Mistboard',
  );
  assert.equal(
    zh('2026年第58届全国象棋个人赛 女子组'),
    '2026年第58届全国象棋个人赛 女子组 · 象棋赛事直播 | Mistboard',
  );
  const longer = '2014年中骏·黄金海岸杯第18届亚洲象棋锦标赛 男子团体 第一阶段预赛';
  assert.equal(zh(longer), '2014年第18届亚洲象棋锦标赛 男子团体 第一阶段预赛 | Mistboard');
});

test('a broadcast game title drops the event, then the round', () => {
  const board = {
    red: { name: '孟繁睿', nameEn: 'Meng Fanrui' },
    black: { name: '尹昇', nameEn: 'Yin Sheng' },
  };
  assert.equal(
    broadcastBoardTitle(board, { name: 'Round 1' }, { name: '2026 National League' }),
    'Meng Fanrui vs Yin Sheng · Round 1 · 2026 National League | Mistboard',
  );
  assert.equal(
    broadcastBoardTitle(board, { name: 'Round 1' }, { name: LONGEST_EVENT }),
    'Meng Fanrui vs Yin Sheng · Round 1 | Mistboard',
  );
});
