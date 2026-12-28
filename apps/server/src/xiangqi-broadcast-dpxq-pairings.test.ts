import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { validateXiangqiBroadcastBoard } from '@mistboard/game';
import {
  dpxqPairingBoard,
  pairingSourceBoardId,
  parseDpxqRoundPage,
  parseDpxqRoundTime,
  resultFromDpxqScore,
  roundPageUrl,
} from './xiangqi-broadcast-dpxq-pairings.js';

// Real round pages of the 2024 Asian individual championship (dpxq tours 9503
// men, 9509 women), converted to UTF-8 and trimmed to the pairings table.
function fixture(name: string): string {
  return readFileSync(fileURLToPath(new URL(`../fixtures/dpxq/${name}`, import.meta.url)), 'utf-8');
}

test('round page URLs: the bare page is the latest round, _n is round n', () => {
  assert.equal(roundPageUrl('9503'), 'http://www.dpxq.com/hldcg/round_9503.html');
  assert.equal(roundPageUrl('9503', 3), 'http://www.dpxq.com/hldcg/round_9503_3.html');
});

test('a round page yields every table with players, federations and result', () => {
  const page = parseDpxqRoundPage(fixture('round_9503_1-asian-2024-men-r01.html'));
  assert.ok(page);
  assert.equal(page.roundNumber, 1);
  // The page names how many rounds are paired (最新对阵(7)).
  assert.equal(page.roundCount, 7);
  assert.equal(page.pairings.length, 15);
  assert.deepEqual(
    page.pairings.map((pairing) => pairing.table),
    Array.from({ length: 15 }, (_, index) => index + 1),
  );
  assert.deepEqual(page.pairings[0], {
    roundNumber: 1,
    table: 1,
    red: { name: '黎德志', federation: '西马' },
    black: { name: '庄宏明', federation: '菲律宾' },
    result: '0-1',
    recordIds: [],
    // The title states the day only (比赛时间2024年12月3日).
    playedAt: '2024-12-03T00:00:00+08:00',
  });
  assert.equal(page.playedAt, '2024-12-03T00:00:00+08:00');
  assert.equal(page.pairings[1]!.result, '1/2-1/2');
  // Non-Chinese names come through as written.
  assert.equal(page.pairings[2]!.black.name, 'Wajono Jong');
});

test('a table that played a slow game and a playoff yields both games, not the aggregate', () => {
  const page = parseDpxqRoundPage(fixture('round_9503-asian-2024-men-r07.html'));
  assert.ok(page);
  assert.equal(page.roundNumber, 7);
  // 15 tables, the final's aggregate row replaced by its two games.
  assert.equal(page.pairings.length, 16);
  const [slow, rapid, next] = page.pairings;
  assert.deepEqual(slow, {
    roundNumber: 7,
    table: 1,
    game: 1,
    kind: 'standard',
    red: { name: '黄学谦', federation: '中国香港' },
    black: { name: '刘柏宏', federation: '中国' },
    result: '1/2-1/2',
    recordIds: ['128342'],
    playedAt: '2024-12-05T00:00:00+08:00',
  });
  assert.equal(rapid!.game, 2);
  assert.equal(rapid!.kind, 'rapid');
  assert.equal(rapid!.red.name, '刘柏宏');
  assert.equal(rapid!.result, '1-0');
  assert.deepEqual(rapid!.recordIds, ['128343']);
  assert.equal(next!.table, 2);
  assert.equal(next!.game, undefined);
});

test("the women's round page reads the same way", () => {
  const page = parseDpxqRoundPage(fixture('round_9509-asian-2024-women-r07.html'));
  assert.ok(page);
  assert.equal(page.pairings.length, 6);
  assert.equal(page.pairings[1]!.red.name, 'Ni Kadek Sugianingsih');
  assert.equal(page.pairings[1]!.result, '0-1');
});

test('a team league numbers its tables per match, so each game is keyed by its match', () => {
  // 2026 women's league (dpxq 12776) round 1: five team matches, tables 1-3
  // each, and two level matches add playoff tables (4, and 4-6). Keyed by
  // round and table alone, its 19 games collapsed into six boards.
  const page = parseDpxqRoundPage(fixture('round_12776_1-womens-league-2026-r01.html'));
  assert.ok(page);
  assert.equal(page.roundNumber, 1);
  assert.equal(page.roundCount, 10);
  assert.equal(page.pairings.length, 19);
  assert.equal(new Set(page.pairings.map(pairingSourceBoardId)).size, 19);
  assert.deepEqual(
    page.pairings.map((pairing) => pairing.match),
    [1, 1, 1, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 4, 4, 5, 5, 5],
  );
  assert.deepEqual(
    page.pairings.map((pairing) => pairing.table),
    [1, 2, 3, 1, 2, 3, 1, 2, 3, 4, 1, 2, 3, 4, 5, 6, 1, 2, 3],
  );
  const first = page.pairings[0]!;
  assert.equal(first.red.name, '刘钰');
  assert.equal(first.black.name, '黄蕾蕾');
  assert.equal(first.matchName, '河北体彩队-上海荣棋象棋队');
  assert.equal(pairingSourceBoardId(first), 'r01m01t01');
  // Match 4 (常州 v 杭州燃气) is the one whose playoff tables the old key
  // stored over the other matches' boards.
  assert.equal(pairingSourceBoardId(page.pairings[15]!), 'r01m04t06');
  assert.equal(page.pairings[15]!.red.name, '赵冠芳');
  assert.equal(page.pairings[11]!.matchName, '常州明都枫泽队-杭州燃气集团队');

  const board = dpxqPairingBoard({
    tourSlug: '2026-womens-xiangqi-league',
    roundId: '2026-womens-xiangqi-league-r01',
    pairing: page.pairings[4]!,
    sourceUrl: roundPageUrl('12776', 1),
  });
  assert.equal(board.sourceBoardId, 'r01m02t02');
  // Board numbers run down the page, so a round reads match by match.
  assert.equal(board.boardNumber, 5);
  assert.deepEqual(board.details, { match: '龙江体彩象棋队-成都队', table: 2 });
  assert.equal(validateXiangqiBroadcastBoard(board).ok, true);
});

test('an individual event keeps its round-and-table key', () => {
  const page = parseDpxqRoundPage(fixture('round_9503_1-asian-2024-men-r01.html'));
  assert.ok(page);
  assert.ok(page.pairings.every((pairing) => pairing.match === undefined));
  assert.equal(pairingSourceBoardId(page.pairings[2]!), 'r01t03');
});

test('a page with nothing paired yet, or a team layout, is no pairings', () => {
  // dpxq's page for a tour before round 1: 第00轮 and no table.
  assert.equal(
    parseDpxqRoundPage(
      '<title>2026年第21届亚洲象棋个人锦标赛男子组第00轮对阵</title><div id="tourTitle"></div>',
    ),
    null,
  );
  assert.equal(parseDpxqRoundPage('<title>第03轮</title><table id="table_tuanti"></table>'), null);
});

test('scores read as results; an unplayed row stays open', () => {
  assert.equal(resultFromDpxqScore('2 + 0'), '1-0');
  assert.equal(resultFromDpxqScore('0 - 2'), '0-1');
  assert.equal(resultFromDpxqScore('1 = 1'), '1/2-1/2');
  assert.equal(resultFromDpxqScore(''), '*');
  assert.equal(resultFromDpxqScore('VS'), '*');
});

test('a bye row is not a board', () => {
  const html = `<title>第02轮</title><table id="table_geren">
    <tr class="th"><td>台次</td><td>团体</td><td>姓名</td><td>结果</td><td>姓名</td><td>团体</td><td>棋谱</td></tr>
    <tr><td>1</td><td>中国</td><td>甲</td><td>2 + 0</td><td>乙</td><td>越南</td><td></td></tr>
    <tr><td>2</td><td>中国</td><td>丙</td><td></td><td>轮空</td><td></td><td></td></tr>
    <tr><td>3</td><td>轮空</td><td>NO</td><td>0 - 2</td><td>乔·哈比卜·汉娜 Joe Habib Hanna</td><td>黎巴嫩</td><td></td></tr>
  </table>`;
  const page = parseDpxqRoundPage(html);
  assert.equal(page?.pairings.length, 1);
});

test('a pairing becomes a valid board with no moves, keyed by round and table', () => {
  const page = parseDpxqRoundPage(fixture('round_9503-asian-2024-men-r07.html'));
  assert.ok(page);
  assert.equal(pairingSourceBoardId(page.pairings[0]!), 'r07t01g1');
  assert.equal(pairingSourceBoardId(page.pairings[2]!), 'r07t02');
  const board = dpxqPairingBoard({
    tourSlug: 'asian-2024-men',
    roundId: 'asian-2024-men-r07',
    pairing: page.pairings[2]!,
    sourceUrl: roundPageUrl('9503', 7),
  });
  assert.equal(board.id, 'asian-2024-men-asian-2024-men-r07-r07t02');
  assert.equal(board.boardNumber, 2);
  assert.equal(board.status, 'complete');
  assert.deepEqual(board.moves, []);
  assert.deepEqual(board.details, { table: 2, playedAt: '2024-12-05T00:00:00+08:00' });
  assert.equal(validateXiangqiBroadcastBoard(board).ok, true);

  const unplayed = dpxqPairingBoard({
    tourSlug: 'asian-2024-men',
    roundId: 'asian-2024-men-r07',
    pairing: { ...page.pairings[2]!, result: '*' },
    sourceUrl: roundPageUrl('9503', 7),
  });
  assert.equal(unplayed.status, 'scheduled');
  assert.equal(validateXiangqiBroadcastBoard(unplayed).ok, true);
});

test("a round page's 比赛时间 is the round's date, its time when the page gives one", () => {
  // The 2026 league's round 12 page: the info row has the time, the title the day.
  const page =
    '<title>…第12轮对阵，结果，棋谱，比赛时间2026年10月28日 - 象棋棋谱仓库</title>' +
    '<td style="text-align:left;">比赛时间：2026-10-28 13:00</td>';
  assert.equal(parseDpxqRoundTime(page), '2026-10-28T13:00:00+08:00');
  assert.equal(
    parseDpxqRoundTime('<title>第1轮，比赛时间2024年12月3日 - 东萍</title>'),
    '2024-12-03T00:00:00+08:00',
  );
  assert.equal(parseDpxqRoundTime('<td>比赛时间：2026-3-7</td>'), '2026-03-07T00:00:00+08:00');
  // The page's keywords name the field with no date after it.
  assert.equal(parseDpxqRoundTime('<meta content="比赛结果,比赛时间,象棋" />'), undefined);
  assert.equal(parseDpxqRoundTime('<td>比赛时间：2026-13-40 13:00</td>'), undefined);
});
