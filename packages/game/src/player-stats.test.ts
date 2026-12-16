import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  filterBoards,
  filterFromSearch,
  openingsOf,
  opponentsOf,
  parseOpening,
  pointsOf,
  recordByColour,
  recordOf,
  type StatBoard,
  searchFromFilter,
} from './player-stats.js';

const cao = { name: '曹岩磊', nameEn: 'Cao Yanlei', slug: 'cao-yanlei' };
const meng = { name: '孟辰', nameEn: 'Meng Chen', slug: 'meng-chen' };
const guest = { name: '某人', nameEn: null, slug: null };

const boards: StatBoard[] = [
  { colour: 'red', outcome: 'win', opponent: cao, opening: 'C70 五七炮对屏风马进３卒' },
  { colour: 'red', outcome: 'draw', opponent: meng, opening: 'C70 五七炮对屏风马进３卒' },
  { colour: 'red', outcome: 'loss', opponent: cao, opening: 'A60 过宫炮局' },
  { colour: 'black', outcome: 'draw', opponent: cao, opening: 'E40 对兵局' },
  { colour: 'black', outcome: 'win', opponent: guest, opening: null },
  // A response from before the field existed.
  { colour: 'black', outcome: 'loss', opponent: meng },
];

describe('player stats', () => {
  it('counts the record overall and by colour', () => {
    const r = recordByColour(boards);
    assert.deepEqual(r.all, { games: 6, wins: 2, draws: 2, losses: 2 });
    assert.deepEqual(r.red, { games: 3, wins: 1, draws: 1, losses: 1 });
    assert.deepEqual(r.black, { games: 3, wins: 1, draws: 1, losses: 1 });
    assert.equal(pointsOf(r.all), 3);
  });

  it('lists opponents by games, keyed by slug, else by name', () => {
    const rows = opponentsOf(boards);
    assert.deepEqual(
      rows.map((o) => [o.key, o.record.games, pointsOf(o.record)]),
      [
        ['cao-yanlei', 3, 1.5],
        ['meng-chen', 2, 0.5],
        ['某人', 1, 1],
      ],
    );
  });

  it('reads the ECCO code off the opening', () => {
    assert.deepEqual(parseOpening('C70 五七炮对屏风马进３卒'), {
      code: 'C70',
      name: '五七炮对屏风马进３卒',
    });
    assert.deepEqual(parseOpening('E45 对兵互进右马局 红边炮'), {
      code: 'E45',
      name: '对兵互进右马局 红边炮',
    });
    assert.deepEqual(parseOpening('中炮对屏风马'), { code: null, name: '中炮对屏风马' });
    assert.equal(parseOpening('  '), null);
    assert.equal(parseOpening(undefined), null);
  });

  it('groups openings by colour, most played first, leaving out unnamed games', () => {
    assert.deepEqual(
      openingsOf(boards, 'red').map((o) => [o.key, o.record.games, o.record.wins]),
      [
        ['C70', 2, 1],
        ['A60', 1, 0],
      ],
    );
    assert.deepEqual(
      openingsOf(boards, 'black').map((o) => [o.key, o.record.games]),
      [['E40', 1]],
    );
  });

  it('filters the games by colour, opponent and opening together', () => {
    assert.equal(filterBoards(boards, { opponent: 'cao-yanlei' }).length, 3);
    assert.equal(filterBoards(boards, { opponent: 'cao-yanlei', colour: 'red' }).length, 2);
    assert.equal(filterBoards(boards, { opening: 'C70' }).length, 2);
    assert.deepEqual(recordOf(filterBoards(boards, { opponent: '某人' })), {
      games: 1,
      wins: 1,
      draws: 0,
      losses: 0,
    });
    assert.equal(filterBoards(boards, {}).length, 6);
  });

  it('round-trips the filter through the URL, dropping values the games lack', () => {
    const search = searchFromFilter({ colour: 'red', opponent: 'cao-yanlei', opening: 'C70' });
    assert.equal(search, '?colour=red&vs=cao-yanlei&opening=C70');
    assert.deepEqual(filterFromSearch(search, boards), {
      colour: 'red',
      opponent: 'cao-yanlei',
      opening: 'C70',
    });
    assert.deepEqual(filterFromSearch('?colour=blue&vs=nobody&opening=B99', boards), {});
    assert.equal(searchFromFilter({}), '');
  });
});
