import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PLAYER_TEAM_ALIASES, playerTeamOf, renamedPlayerTeamKey } from './player-teams.js';

const keyOf = (federation: string, federationEn: string | null = null) =>
  playerTeamOf({ federation, federationEn })?.key;

// Sides of one federation that played each other in 2026: Germany and Malaysia
// at the World Open, New York at the North American Championship.
const SIDES_THAT_MET = [
  [
    ['德国', 'Germany'],
    ['德国一队', 'Germany First Team'],
    ['德国二队', 'Germany Second Team'],
  ],
  [
    ['马来西亚', 'Malaysia'],
    ['马来西亚一队', 'Malaysia First Team'],
    ['马来西亚二队', 'Malaysia Second Team'],
  ],
  [
    ['纽约', 'New York'],
    ['纽约2', 'New York 2'],
  ],
] as const;

// Names once on the merge list and taken off it, with the page key each keeps:
// the sides above, and names no relayed event shows to be the place's own side.
const KEPT_APART = [
  ['德国一队', 'Germany First Team', 'germany-first-team'],
  ['德国二队', 'Germany Second Team', 'germany-second-team'],
  ['马来西亚一队', 'Malaysia First Team', 'malaysia-first-team'],
  ['马来西亚二队', 'Malaysia Second Team', 'malaysia-second-team'],
  ['纽约2', 'New York 2', 'new-york-2'],
  ['杭州市棋类协会', 'Hangzhou Chess Association', 'hangzhou-chess-association'],
  ['杭州市棋类协会队', 'Hangzhou Chess Association Team', 'hangzhou-chess-association-team'],
  [
    '重庆市棋牌运动管理中心（重庆星源玻璃队）',
    'Chongqing Board Games Centre (Chongqing Xingyuan Glass Team)',
    'chongqing-board-games-centre-chongqing-xingyuan-glass-team',
  ],
  [
    '陕西省社会体育运动发展中心',
    'Shaanxi Sports Development Centre',
    'shaanxi-sports-development-centre',
  ],
  ['广州棋院队', 'Guangzhou Chess Academy Team', 'guangzhou-chess-academy-team'],
  ['安徽省棋院', 'Anhui Chess Academy', 'anhui-chess-academy'],
  ['湖北省象棋协会', 'Hubei Xiangqi Association', 'hubei-xiangqi-association'],
] as const;

describe('player teams', () => {
  it('puts the names a source prints for one side on one team', () => {
    for (const [federation, federationEn] of [
      ['河北', 'Hebei'],
      ['河北队', 'Hebei Team'],
      ['河北省体育局棋牌运动中心', 'Hebei Sports Bureau Board Games Centre'],
    ] as const) {
      assert.deepEqual(playerTeamOf({ federation, federationEn }), {
        key: 'hebei',
        name: '河北',
        nameEn: 'Hebei',
      });
    }
    assert.equal(keyOf('成都棋院', 'Chengdu Chess Academy'), 'chengdu');
    assert.equal(keyOf('成都棋院队', 'Chengdu Chess Academy Team'), 'chengdu');
    assert.equal(keyOf('广东省象棋协会', 'Guangdong Xiangqi Association'), 'guangdong');
    assert.equal(keyOf('广东省二沙体育训练中心', null), 'guangdong');
    // The cached English was wrong here ("East Malaysia Laixiya").
    assert.equal(
      playerTeamOf({ federation: '东马来西亚', federationEn: null })?.key,
      'east-malaysia',
    );
  });

  it('keeps a sponsored or private club apart from its place', () => {
    assert.equal(
      keyOf('上海金外滩象棋队', 'Shanghai Jinwaitan Xiangqi Team'),
      'shanghai-jinwaitan-xiangqi-team',
    );
    assert.equal(
      keyOf('杭州环境集团队', 'Hangzhou Environment Group Team'),
      'hangzhou-environment-group-team',
    );
    assert.equal(
      keyOf('广东东湖棋院·翔云队', 'Guangdong Donghu Chess Academy Xiangyun Team'),
      'guangdong-donghu-chess-academy-xiangyun-team',
    );
    assert.equal(
      keyOf('浙江民泰银行象棋队', 'Zhejiang Mintai Bank Xiangqi Team'),
      'zhejiang-mintai-bank-xiangqi-team',
    );
  });

  it('keeps sides of one federation that met in an event on separate teams', () => {
    for (const sides of SIDES_THAT_MET) {
      const keys = sides.map(([federation, federationEn]) => keyOf(federation, federationEn));
      assert.equal(
        new Set(keys).size,
        sides.length,
        `one page for ${sides.join(' and ')}: ${keys}`,
      );
    }
  });

  it('leaves a name taken off the merge list on its own page, redirecting nowhere', () => {
    assert.equal(KEPT_APART.length, 12);
    for (const [federation, federationEn, key] of KEPT_APART) {
      assert.deepEqual(playerTeamOf({ federation, federationEn }), {
        key,
        name: federation,
        nameEn: federationEn,
      });
      assert.equal(keyOf(federation), federation);
      assert.equal(renamedPlayerTeamKey(key), null, `${key} redirects`);
    }
  });

  it('keeps Taiwan one team, named by locale, and leaves unknown teams as they are', () => {
    const taipei = { federation: '中华台北二队', federationEn: 'Taiwan Second Team' };
    assert.deepEqual(playerTeamOf(taipei), { key: 'taiwan', name: '台灣', nameEn: 'Taiwan' });
    assert.equal(playerTeamOf(taipei, 'zh-Hans')?.name, '中华台北');
    assert.equal(keyOf('某队'), '某队');
    assert.equal(playerTeamOf({ federation: null, federationEn: null }), null);
  });

  it('sends each merged key to its team, and a team never away from itself', () => {
    assert.equal(renamedPlayerTeamKey('hebei-team'), 'hebei');
    assert.equal(renamedPlayerTeamKey('chinese-taipei'), 'taiwan');
    for (const key of ['hebei', 'taiwan', 'constructor', 'shanghai-jinwaitan-xiangqi-team'])
      assert.equal(renamedPlayerTeamKey(key), null);
    // A spelling not on the list, whose English lands on a redirected key,
    // must be on the page that key redirects to.
    assert.equal(keyOf('河北代表队', 'Hebei Team'), 'hebei');
  });

  it('claims every name and key once, so no team swallows another', () => {
    const names = PLAYER_TEAM_ALIASES.flatMap((team) => [team.name, ...team.aliases]);
    const keys = PLAYER_TEAM_ALIASES.flatMap((team) => [team.key, ...team.oldKeys]);
    assert.equal(new Set(names).size, names.length);
    assert.equal(new Set(keys).size, keys.length);
    for (const team of PLAYER_TEAM_ALIASES) {
      assert.equal(team.key, team.nameEn.toLowerCase().replace(/ /g, '-'));
      for (const key of team.oldKeys) assert.equal(renamedPlayerTeamKey(key), team.key);
    }
  });
});

it('a team page whose English name was corrected redirects, never to another redirect', () => {
  for (const [old, now] of [
    ['malaysia-yi-team', 'malaysia-first-team'],
    ['germany-yi-team', 'germany'],
  ] as const) {
    assert.equal(renamedPlayerTeamKey(old), now);
    assert.equal(renamedPlayerTeamKey(now), null);
  }
});
