import assert from 'node:assert/strict';
import test from 'node:test';
import { translateXiangqiEventNameStrict, type XiangqiBroadcastPlayerTag } from '@mistboard/game';
import {
  FEDERATION_PLAYER_NAMES,
  FEDERATION_PLAYER_TRADITIONAL_NAMES,
  romanizeXiangqiPlayerName,
  splitPrintedLatinName,
  TRADITIONAL_SCRIPT_REGIONS,
  translatedXiangqiBroadcastBoard,
  translatedXiangqiBroadcastPlayerTag,
  translatedXiangqiBroadcastRound,
  translatedXiangqiBroadcastTour,
  translateXiangqiBroadcastSnapshot,
  translateXiangqiEventName,
  translateXiangqiMatchName,
  translateXiangqiRoundLabel,
  translateXiangqiTeamName,
  xiangqiPlayerOwnScriptName,
} from './xiangqi-broadcast-translate.js';

// Every player name ingested with the 2026 national team championship tour.
const TOUR_PLAYERS = [
  '徐腾飞',
  '周开薪',
  '崔革',
  '孟繁睿',
  '曹岩磊',
  '李小龙',
  '李成蹊',
  '储般若',
  '蔡佑广',
  '高飞',
  '赵玮',
  '吴魏',
  '申嘉伟',
  '杨应东',
  '彭国庆',
  '孟辰',
  '李彦阳',
  '唐丹',
  '董毓男',
  '张婷',
  '沈思凡',
  '刘钰',
  '周博靓',
  '周雨霏',
  '傅安欣',
];

const LATIN_NAME = /^[A-Z][a-z]+(?: [A-Z][a-z]+)*$/;

// Minimal shapes for the translation helpers (the real types add more fields).
type Named = { name: string; nameEn?: string };
type PlayerPair = { red: Named; black: Named };

test('translateXiangqiEventName translates the real 2026 team championship name', () => {
  assert.equal(
    translateXiangqiEventName('2026全国象棋团体赛'),
    '2026 National Xiangqi Team Championship',
  );
});

// A Vietnamese event name is Latin script with diacritics: the pinyin pass
// used to drop each accented letter ("Cup Kim Long Motor l n I").
test('translateXiangqiEventName leaves Latin-script names whole and uses an override', () => {
  assert.equal(translateXiangqiEventName('Cup Kim Long Motor lần I'), '1st Kim Long Motor Cup');
  assert.equal(translateXiangqiEventName('Giải Cờ tướng Đà Nẵng'), undefined);
  assert.equal(translateXiangqiRoundLabel('Vòng 1'), undefined);
});

test('translateXiangqiEventName handles ordinals, cups, groups, and year markers', () => {
  assert.equal(
    translateXiangqiEventName('第21届五羊杯全国象棋冠军赛'),
    '21st Five Rams Cup National Xiangqi Champions Tournament',
  );
  assert.equal(
    translateXiangqiEventName('2004年将军杯全国象棋甲级联赛'),
    '2004 Jiangjun Cup National Xiangqi Division A League',
  );
  assert.equal(
    translateXiangqiEventName('2026全国象棋团体赛女子组'),
    '2026 National Xiangqi Team Championship Women',
  );
  assert.equal(translateXiangqiEventName('世界象棋锦标赛'), 'World Xiangqi Championship');
});

test('translateXiangqiEventName names the 2026 spring invitationals', () => {
  assert.equal(
    translateXiangqiEventName('2026年“春丘大叶杯”象棋大师十番棋战'),
    '2026 Chunqiu Dayie Cup Xiangqi Masters Ten-Game Match',
  );
  assert.equal(
    translateXiangqiEventName('2026年“春丘大叶杯”象棋大师擂台赛'),
    '2026 Chunqiu Dayie Cup Xiangqi Masters Challenge',
  );
});

test('translateXiangqiEventName names the 2026 exhibitions and opens', () => {
  assert.equal(
    translateXiangqiEventName('2026年广东十虎VS年轻大师联队对抗赛'),
    '2026 Guangdong Ten Tigers VS Young Masters Team Match',
  );
  assert.equal(
    translateXiangqiEventName('2026年首届“天长杯”全国象棋公开赛'),
    '2026 1st Tianchang Cup National Xiangqi Open',
  );
  // dpxq files the World Open's groups as their own tours; a bare 团体 was
  // romanized as "Tuanti" (2026-11-12).
  assert.equal(
    translateXiangqiEventName('2026年第五届世界象棋公开赛 女子团体'),
    "2026 5th World Xiangqi Open Women's Team",
  );
  assert.equal(
    translateXiangqiEventName('2026年第五届世界象棋公开赛男子团体'),
    "2026 5th World Xiangqi Open Men's Team",
  );
});

// The dpxq archive events whose titles kept pinyin on the 2026-11-27 import
// list ("Shineiyundonghui", "Qitianbeimeiguo"). Where the study page's strict
// reading gives a name (it refuses an unglossed sponsor such as 陈罗平杯), it
// agrees with the broadcast title.
const DPXQ_ARCHIVE_EVENT_NAMES: ReadonlyArray<readonly [string, string]> = [
  ['2003年第11届亚洲象棋名手邀请赛 男子组', '2003 11th Asian Xiangqi Masters Invitational Men'],
  ['2003年第11届亚洲象棋名手邀请赛 女子组', '2003 11th Asian Xiangqi Masters Invitational Women'],
  ['2007年第02届亚洲室内运动会 男子个人', '2007 2nd Asian Indoor Games Men Individual'],
  ['2007年第02届亚洲室内运动会 男子快棋', '2007 2nd Asian Indoor Games Men Rapid'],
  ['2007年第02届亚洲室内运动会 男子团体', "2007 2nd Asian Indoor Games Men's Team"],
  ['2007年第02届亚洲室内运动会 女子个人', '2007 2nd Asian Indoor Games Women Individual'],
  ['2008年第01届世界智力运动会 男子个人', '2008 1st World Mind Sports Games Men Individual'],
  ['2008年第01届世界智力运动会 男子快棋', '2008 1st World Mind Sports Games Men Rapid'],
  ['2008年第01届世界智力运动会 男子团体', "2008 1st World Mind Sports Games Men's Team"],
  ['2008年第01届世界智力运动会 女子个人', '2008 1st World Mind Sports Games Women Individual'],
  ['2008年第01届世界智力运动会 女子团体', "2008 1st World Mind Sports Games Women's Team"],
  [
    '2009年布条王兵临城下杯第14届亚洲象棋个人赛 男子组',
    '2009 14th Asian Xiangqi Individual Championship Men',
  ],
  [
    '2009年布条王兵临城下杯第14届亚洲象棋个人赛 女子组',
    '2009 14th Asian Xiangqi Individual Championship Women',
  ],
  ['2009年第03届亚洲室内运动会 男子快棋', '2009 3rd Asian Indoor Games Men Rapid'],
  ['2009年第03届亚洲室内运动会 男子团体', "2009 3rd Asian Indoor Games Men's Team"],
  [
    '2010年第16届广州亚运会象棋比赛 男子组',
    '2010 16th Guangzhou Asian Games Xiangqi Competition Men',
  ],
  [
    '2010年第16届广州亚运会象棋比赛 女子组',
    '2010 16th Guangzhou Asian Games Xiangqi Competition Women',
  ],
  [
    '2012年陈罗平杯第17届亚洲象棋锦标赛 女子预赛B组',
    '2012 Chenluoping Cup 17th Asian Xiangqi Championship Women Preliminary Group B',
  ],
  ['2012年第02届世界智力运动会 男子个人', '2012 2nd World Mind Sports Games Men Individual'],
  ['2019年第一届美洲象棋大师锦标赛', '2019 1st Americas Xiangqi Masters Championship'],
  [
    '2019年魔力红杯第16届世界象棋锦标赛 女子决赛',
    '2019 Molihong Cup 16th World Xiangqi Championship Women Final',
  ],
  [
    '2023年第19届亚运会象棋比赛 男子个人',
    '2023 19th Asian Games Xiangqi Competition Men Individual',
  ],
  ['2023年第19届亚运会象棋比赛 混合团体', '2023 19th Asian Games Xiangqi Competition Mixed Team'],
  [
    '2023年第19届亚运会象棋比赛 女子个人',
    '2023 19th Asian Games Xiangqi Competition Women Individual',
  ],
  ['2023年云尚杯第九届北美象棋锦标赛', '2023 Yunshang Cup 9th North American Xiangqi Championship'],
  [
    '2024年第四届奇天杯美国象棋团体赛 成人',
    '2024 4th Qitian Cup US Xiangqi Team Championship Adult',
  ],
  [
    '2025年第一届“北美五羊杯”冠军邀请赛',
    '2025 1st North American Five Rams Cup Champion Invitational',
  ],
  ['2026年第五届“奇天杯”美国象棋团体邀请赛', '2026 5th Qitian Cup US Xiangqi Team Invitational'],
  // Not flagged on the list, but a run-together sponsor all the same
  // ("Shilintonggongzhu Cup").
  [
    '2023年诗琳通公主杯第21届亚洲象棋锦标赛 男子团体',
    "2023 Princess Sirindhorn Cup 21st Asian Xiangqi Championship Men's Team",
  ],
];

test('dpxq archive event names read as English, with no pinyin left over', () => {
  for (const [zh, en] of DPXQ_ARCHIVE_EVENT_NAMES) {
    assert.equal(translateXiangqiEventName(zh), en, zh);
    const strict = translateXiangqiEventNameStrict(zh);
    if (strict !== undefined) assert.equal(strict, en, zh);
  }
  // The terms themselves are glossed, not romanized: a strict reading with no
  // sponsor in it accounts for every character.
  assert.equal(
    translateXiangqiEventNameStrict('2008年第01届世界智力运动会 女子团体'),
    "2008 1st World Mind Sports Games Women's Team",
  );
});

test('translateXiangqiEventName always yields fully Latin output for CJK input', () => {
  for (const name of ['象棋直播室', '测试联赛', '赛事测试杯']) {
    const translated = translateXiangqiEventName(name);
    assert.ok(translated, `expected a translation for ${name}`);
    // biome-ignore lint/suspicious/noControlCharactersInRegex: ASCII means the full 0x00-0x7F range.
    assert.match(translated, /^[\x00-\x7F]+$/, `expected Latin-only output for ${name}`);
  }
});

test('translateXiangqiEventName returns undefined for ASCII input', () => {
  assert.equal(translateXiangqiEventName('WXF Xiangqi Broadcast'), undefined);
  assert.equal(translateXiangqiEventName('2026 Test Cup'), undefined);
  assert.equal(translateXiangqiEventName(''), undefined);
});

test('translateXiangqiRoundLabel maps numbered rounds with Arabic and Chinese numerals', () => {
  for (let n = 3; n <= 9; n += 1) {
    assert.equal(translateXiangqiRoundLabel(`第${n}轮`), `Round ${n}`);
  }
  assert.equal(translateXiangqiRoundLabel('第03轮'), 'Round 3');
  assert.equal(translateXiangqiRoundLabel('第十一轮'), 'Round 11');
  assert.equal(translateXiangqiRoundLabel('第二十一轮'), 'Round 21');
  assert.equal(translateXiangqiRoundLabel('第2台'), 'Board 2');
});

test('translateXiangqiRoundLabel maps stage labels and combinations', () => {
  assert.equal(translateXiangqiRoundLabel('决赛'), 'Final');
  assert.equal(translateXiangqiRoundLabel('半决赛'), 'Semifinal');
  assert.equal(translateXiangqiRoundLabel('四分之一决赛'), 'Quarterfinal');
  assert.equal(translateXiangqiRoundLabel('8强'), 'Quarterfinal');
  assert.equal(translateXiangqiRoundLabel('预赛'), 'Preliminary');
  assert.equal(translateXiangqiRoundLabel('附加赛'), 'Playoff');
  assert.equal(translateXiangqiRoundLabel('加赛'), 'Tiebreak');
  assert.equal(translateXiangqiRoundLabel('快棋'), 'Rapid');
  assert.equal(translateXiangqiRoundLabel('慢棋'), 'Classical');
  assert.equal(translateXiangqiRoundLabel('半决赛第2局'), 'Semifinal Game 2');
});

test('translateXiangqiRoundLabel maps a staged round, dropping leading zeros', () => {
  // 2026 Chunqiu Dayie Cup (春秋大业杯) labels its rounds by stage.
  assert.equal(translateXiangqiRoundLabel('第2阶段第09轮'), 'Stage 2, Round 9');
  assert.equal(translateXiangqiRoundLabel('第1阶段第1轮'), 'Stage 1, Round 1');
  assert.equal(translateXiangqiRoundLabel('第二阶段第十轮'), 'Stage 2, Round 10');
  assert.equal(translateXiangqiRoundLabel('第2阶段'), 'Stage 2');
});

test('translateXiangqiRoundLabel returns undefined for ASCII input', () => {
  assert.equal(translateXiangqiRoundLabel('Round 1'), undefined);
  assert.equal(translateXiangqiRoundLabel('WXF Round'), undefined);
});

test('romanizeXiangqiPlayerName romanizes every 2026 team championship player', () => {
  for (const name of TOUR_PLAYERS) {
    const romanized = romanizeXiangqiPlayerName(name);
    assert.ok(romanized, `expected a romanization for ${name}`);
    assert.match(romanized, LATIN_NAME, `expected Surname Given shape for ${name}: ${romanized}`);
  }
});

test('romanizeXiangqiPlayerName produces the expected exact spellings', () => {
  assert.equal(romanizeXiangqiPlayerName('徐腾飞'), 'Xu Tengfei');
  assert.equal(romanizeXiangqiPlayerName('唐丹'), 'Tang Dan');
  assert.equal(romanizeXiangqiPlayerName('高飞'), 'Gao Fei');
  assert.equal(romanizeXiangqiPlayerName('孟繁睿'), 'Meng Fanrui');
});

test('romanizeXiangqiPlayerName prefers established spellings for famous players', () => {
  assert.equal(romanizeXiangqiPlayerName('王天一'), 'Wang Tianyi');
  assert.equal(romanizeXiangqiPlayerName('郑惟桐'), 'Zheng Weitong');
  assert.equal(romanizeXiangqiPlayerName('吕钦'), 'Lu Qin');
  assert.equal(romanizeXiangqiPlayerName('许银川'), 'Xu Yinchuan');
});

test('romanizeXiangqiPlayerName handles compound surnames and surname polyphones', () => {
  assert.equal(romanizeXiangqiPlayerName('欧阳明'), 'Ouyang Ming');
  assert.equal(romanizeXiangqiPlayerName('司马懿'), 'Sima Yi');
  // 单 reads shan as a surname, 解 reads xie.
  assert.equal(romanizeXiangqiPlayerName('单霞丽'), 'Shan Xiali');
  assert.equal(romanizeXiangqiPlayerName('解小明'), 'Xie Xiaoming');
});

test('romanizeXiangqiPlayerName keeps team qualifiers as separate words', () => {
  assert.equal(romanizeXiangqiPlayerName('广东 许银川'), 'Guangdong Xu Yinchuan');
  assert.equal(romanizeXiangqiPlayerName('河北 高飞'), 'Hebei Gao Fei');
});

test('DPXQ pairs retain both players in broadcast and player-page names', () => {
  for (const name of ['卢玄斌 谢汶谕', '卢玄斌　谢汶谕']) {
    assert.equal(romanizeXiangqiPlayerName(name), 'Lu Xuanbin / Xie Wenyu');
    const tag = translatedXiangqiBroadcastPlayerTag({ name, nameEn: 'Stale pair name' });
    assert.equal(tag.name, name);
    assert.equal(tag.nameEn, 'Lu Xuanbin / Xie Wenyu');
  }
  assert.equal(romanizeXiangqiPlayerName('洪智 唐丹'), 'Hong Zhi / Tang Dan');
  assert.doesNotMatch(romanizeXiangqiPlayerName('中国香港 林嘉欣')!, /\//);
});

test('DPXQ Japanese players never receive a Mandarin reading', () => {
  for (const federation of [undefined, '日本']) {
    assert.equal(romanizeXiangqiPlayerName('池田彩歌', federation), 'Ikeda Ayaka');
    // No verified Japanese reading is available for this source spelling.
    assert.equal(romanizeXiangqiPlayerName('山家爱美', federation), 'Japanese player');
    assert.equal(romanizeXiangqiPlayerName('山家愛美', federation), 'Japanese player');
  }
  assert.equal(
    translatedXiangqiBroadcastPlayerTag({ name: '池田彩歌', nameEn: 'Chi Tiancaige' }).nameEn,
    'Ikeda Ayaka',
  );
});

test('DPXQ event and round vocabulary translates words instead of romanizing them', () => {
  assert.equal(
    translateXiangqiEventName('2025年第八届“一带一路”锦江杯成都全球象棋双人赛 双人赛'),
    '2025 8th Belt and Road Jinjiang Cup Chengdu Global Xiangqi Pairs',
  );
  assert.equal(
    translateXiangqiEventName('全国象棋冠军比赛 个人乙组'),
    'National Xiangqi Champion Competition Individual Division B',
  );
  assert.equal(translateXiangqiRoundLabel('预赛A组'), 'Preliminary Group A');
  assert.equal(translateXiangqiRoundLabel('乙组'), 'Division B');
  assert.equal(translateXiangqiTeamName('上海棋类二队'), 'Shanghai Board Games Second Team');
  assert.equal(
    translateXiangqiEventName('象棋双人赛 预赛A组'),
    'Xiangqi Pairs Preliminary Group A',
  );
});

test('romanizeXiangqiPlayerName returns undefined for ASCII input', () => {
  assert.equal(romanizeXiangqiPlayerName('A Player'), undefined);
  assert.equal(romanizeXiangqiPlayerName('Mistboard Engine'), undefined);
  assert.equal(romanizeXiangqiPlayerName(''), undefined);
});

test('translated tour/round helpers recompute nameEn and drop stale caches', () => {
  const tour = translatedXiangqiBroadcastTour({
    name: '2026全国象棋团体赛',
    nameEn: 'Stale Cached Value',
  });
  assert.equal(tour.nameEn, '2026 National Xiangqi Team Championship');

  const round = translatedXiangqiBroadcastRound<Named>({ name: '第3轮' });
  assert.equal(round.nameEn, 'Round 3');

  // ASCII names get no nameEn, and any stale cache is removed.
  const ascii = translatedXiangqiBroadcastTour({ name: 'Test Cup', nameEn: 'Stale' });
  assert.equal('nameEn' in ascii, false);
});

test('translateXiangqiBroadcastSnapshot translates tour, rounds, and both players', () => {
  const snapshot = translateXiangqiBroadcastSnapshot<Named, Named, PlayerPair>({
    tour: { name: '2026全国象棋团体赛' },
    rounds: [{ name: '第3轮' }, { name: '第4轮' }],
    boards: [{ red: { name: '徐腾飞' }, black: { name: '唐丹' } }],
  });
  assert.equal(snapshot.tour.nameEn, '2026 National Xiangqi Team Championship');
  assert.deepEqual(
    snapshot.rounds.map((round) => round.nameEn),
    ['Round 3', 'Round 4'],
  );
  assert.equal(snapshot.boards[0]!.red.nameEn, 'Xu Tengfei');
  assert.equal(snapshot.boards[0]!.black.nameEn, 'Tang Dan');
});

test('translation is idempotent: retranslating a translated value is a no-op', () => {
  const first = translateXiangqiBroadcastSnapshot<Named, Named, PlayerPair>({
    tour: { name: '2026全国象棋团体赛' },
    rounds: [{ name: '第3轮' }],
    boards: [{ red: { name: '徐腾飞' }, black: { name: '唐丹' } }],
  });
  const second = translateXiangqiBroadcastSnapshot(first);
  assert.equal(JSON.stringify(second), JSON.stringify(first));
});

test('team affiliations translate structure and romanize the proper nouns', () => {
  // Real teams from the 2026 甲级联赛 qualifier. The place and the structural
  // suffix are glossed; the sponsor stays a single pinyin token, which is the
  // right treatment for a brand.
  assert.equal(translateXiangqiTeamName('浙江民泰银行象棋队'), 'Zhejiang Mintai Bank Xiangqi Team');
  assert.equal(translateXiangqiTeamName('杭州市棋类协会'), 'Hangzhou Chess Association');
  assert.equal(
    translateXiangqiTeamName('天津市滨海新区象棋协会'),
    'Tianjin Binhai New Area Xiangqi Association',
  );
  assert.equal(translateXiangqiTeamName('香港象棋总会'), 'Hong Kong Xiangqi Federation');
  assert.equal(translateXiangqiTeamName('龙江体彩队'), 'Longjiang Sports Lottery Team');
});

test('institutional sponsors from the 2026 league gloss instead of welding into pinyin', () => {
  // Stage one, 2026-09-18: these three came out as "Changshuwenlujiudian",
  // "Shenzhen Qunzhongtiyucujinzhongxin" and "Hangzhou Huanjingjituan Team",
  // and 广东省 kept its 省.
  assert.equal(translateXiangqiTeamName('常熟文旅酒店'), 'Changshu Culture and Tourism Hotel');
  assert.equal(
    translateXiangqiTeamName('深圳市群众体育促进中心'),
    'Shenzhen Mass Sports Promotion Centre',
  );
  assert.equal(translateXiangqiTeamName('杭州环境集团队'), 'Hangzhou Environment Group Team');
  assert.equal(translateXiangqiTeamName('广东省象棋协会'), 'Guangdong Xiangqi Association');
  // Brands still romanize as one token.
  assert.equal(translateXiangqiTeamName('上海金外滩象棋队'), 'Shanghai Jinwaitan Xiangqi Team');
});

test('a player tag caches the English team beside the English name', () => {
  const tag: XiangqiBroadcastPlayerTag = { name: '王家瑞', federation: '浙江民泰银行象棋队' };
  const translated = translatedXiangqiBroadcastPlayerTag(tag);
  assert.equal(translated.nameEn, 'Wang Jiarui');
  assert.equal(translated.federationEn, 'Zhejiang Mintai Bank Xiangqi Team');
  // Idempotent, and a stale cache self-heals rather than sticking.
  const again = translatedXiangqiBroadcastPlayerTag({
    ...translated,
    federationEn: 'Stale Team',
  } satisfies XiangqiBroadcastPlayerTag);
  assert.equal(again.federationEn, 'Zhejiang Mintai Bank Xiangqi Team');
});

test('a player with no team gets no federationEn key at all', () => {
  const tag: XiangqiBroadcastPlayerTag = { name: '王天一' };
  assert.equal('federationEn' in translatedXiangqiBroadcastPlayerTag(tag), false);
});

test('translateXiangqiTeamName glosses the national team championship sports bodies', () => {
  // The 2026 national team championship's teams are provincial sports bodies;
  // left to pinyin they welded into one token each.
  const cases: Array<[string, string]> = [
    ['河北省体育局棋牌运动中心', 'Hebei Sports Bureau Board Games Centre'],
    ['浙江省智力运动管理中心', 'Zhejiang Mind Sports Centre'],
    ['广东省二沙体育训练中心', 'Guangdong Ersha Sports Training Centre'],
    ['黑龙江省社会体育指导与棋牌运动管理中心', 'Heilongjiang Sports and Board Games Centre'],
    ['新疆维吾尔自治区体育局', 'Xinjiang Sports Bureau'],
    // A bracketed alias keeps its brackets.
    ['北京棋院（北京市棋牌运动管理中心）', 'Beijing Chess Academy (Beijing Board Games Centre)'],
  ];
  for (const [zh, en] of cases) assert.equal(translateXiangqiTeamName(zh), en, zh);
});

test('federations at the Asian and world events read as countries, not pinyin', () => {
  assert.equal(translateXiangqiTeamName('越南'), 'Vietnam');
  assert.equal(translateXiangqiTeamName('台北'), 'Taipei');
  assert.equal(translateXiangqiTeamName('中华台北'), 'Taiwan');
  assert.equal(translateXiangqiTeamName('马来西亚'), 'Malaysia');
  assert.equal(translateXiangqiTeamName('武汉大学棋类协会'), 'Wuhan University Chess Association');
});

test('the prod translation pass (2026-09-25) fixes what came out as pinyin or literal', () => {
  assert.equal(
    translateXiangqiTeamName('中国香港象棋总会'),
    'Hong Kong Xiangqi Federation',
    'was "Zhongguo Hong Kong Xiangqi Federation"',
  );
  assert.equal(
    translateXiangqiTeamName('厦门市体育事业发展中心'),
    'Xiamen Sports Development Centre',
    'was "Xiamen Tiyushiyefazhanzhongxin"',
  );
  assert.equal(
    translateXiangqiTeamName('山东济南钢城民生实业队'),
    'Shandong Jinan Gangcheng Minsheng Industrial Team',
  );
  assert.equal(
    translateXiangqiEventName('2026年全国象棋男子甲级联赛'),
    "2026 National Xiangqi Men's Division A League",
  );
  // 么 is Yao as a surname; pinyin-pro reads it me even in surname mode.
  assert.equal(romanizeXiangqiPlayerName('么毅'), 'Yao Yi');
});

test('a section label in the match field translates like a round label', () => {
  assert.equal(translateXiangqiMatchName('元老组'), 'Veterans');
  assert.equal(
    translateXiangqiMatchName('预赛港澳台组'),
    'Preliminary Hong Kong, Macau and Taiwan',
  );
  assert.equal(translateXiangqiMatchName('第一季红帅组'), 'Season 1 Team Red');
  assert.equal(translateXiangqiMatchName('北京-江苏'), 'Beijing-Jiangsu');
});

test('Asian championship federations read as their English names', () => {
  const cases: Array<[string, string]> = [
    ['中国', 'China'],
    ['中国香港', 'Hong Kong'],
    ['中国澳门', 'Macau'],
    ['中华台北', 'Taiwan'],
    ['西马', 'West Malaysia'],
    ['东马', 'East Malaysia'],
    ['黎巴嫩', 'Lebanon'],
    ['印度', 'India'],
    ['印度尼西亚', 'Indonesia'],
    ['菲律宾', 'Philippines'],
    ['文莱', 'Brunei'],
    ['澳大利亚', 'Australia'],
  ];
  for (const [zh, en] of cases) assert.equal(translateXiangqiTeamName(zh), en, zh);
});

test('players from outside mainland China take their own spelling, scoped by federation', () => {
  const tag = (name: string, federation?: string) =>
    translatedXiangqiBroadcastPlayerTag<XiangqiBroadcastPlayerTag>({
      name,
      ...(federation ? { federation } : {}),
    }).nameEn;
  assert.equal(tag('阮黄燕', '越南'), 'Nguyễn Hoàng Yến');
  assert.equal(tag('阮明日光', '越南'), 'Nguyễn Minh Nhật Quang');
  assert.equal(tag('黄学谦', '中国香港'), 'Wong Hok Him');
  assert.equal(tag('黄学谦', '香港象棋总会'), 'Wong Hok Him');
  assert.equal(tag('吴兰香', '新加坡'), 'Ngô Lan Hương');
  // The 2024 Asian championship entrants, as the AXF results sheet spells them.
  assert.equal(tag('武国达', '越南'), 'Vũ Quốc Đạt');
  assert.equal(tag('沈毅豪', '西马'), 'Sim Yip How');
  assert.equal(tag('许鲁斌', '东马'), 'Robin Hii Lu Bin');
  assert.equal(tag('葛振衣', '中华台北'), 'Ge Jen-yi');
  assert.equal(tag('葛振衣', '台北'), 'Ge Jen-yi');
  assert.equal(tag('苏俊豪', '中国澳门'), 'Sou Chon Hou');
  assert.equal(tag('可儿宏晖', '日本'), 'Kani Hiroaki');
  assert.equal(tag('所司和晴', '日本'), 'Shoshi Kazuharu');
  assert.equal(tag('单文杰', '泰国'), 'Sura Sinthuyodsakun');
  // The world champion is famous enough to need no federation.
  assert.equal(tag('赖理兄'), 'Lại Lý Huynh');
  // A common name on a mainland team keeps pinyin.
  assert.equal(tag('林嘉欣', '中国香港'), 'Lam Ka Yan');
  assert.equal(tag('林嘉欣', '广东'), 'Lin Jiaxin');
  assert.equal(tag('林嘉欣'), 'Lin Jiaxin');
});

test('North American Championship players take their own spelling, matched by whole team name', () => {
  const tag = (name: string, federation?: string) =>
    translatedXiangqiBroadcastPlayerTag<XiangqiBroadcastPlayerTag>({
      name,
      ...(federation ? { federation } : {}),
    });
  // Houston's entry list writes the given name first; pinyin would read Du Guosheng.
  assert.equal(tag('杜国胜', '休斯顿').nameEn, 'Yogi Do');
  assert.equal(tag('胡玉山', '休斯顿').nameEn, 'Yushan Hu');
  assert.equal(tag('孙一鸣', '北加州').nameEn, 'Yiming Sun');
  assert.equal(tag('李铭坚', '纽约2').nameEn, 'Henry Li');
  assert.equal(tag('黎日光', 'Katy').nameEn, 'Nhat Quang Le');
  assert.equal(tag('谢光平', 'UsCentralVietnamese').nameEn, 'Ben Ta');
  // LA's own bilingual roster supplies these spellings.
  assert.equal(tag('范志', '洛杉矶').nameEn, 'Fan Chi');
  assert.equal(tag('廖建国', '洛杉矶').nameEn, 'Lien The Quoc');
  assert.equal(tag('阮友科', '洛杉矶').nameEn, 'Nguyen Huu Khoa');
  assert.equal(tag('沈浩', '洛杉矶').nameEn, 'Shen Hao');
  assert.equal(tag('阮文', '休斯顿').nameEn, 'Van Nguyen');
  assert.equal(tag('黎日', '休斯顿').nameEn, 'Nhat Le');
  // Latin names pass through with no nameEn.
  assert.equal(tag('Son X Nguyen', '金州').nameEn, undefined);
  // The same Chinese name on a mainland team keeps pinyin: the match is the
  // whole team name, so a Dalian 金州 team is not North American.
  assert.equal(tag('杜国胜', '广东').nameEn, 'Du Guosheng');
  assert.equal(tag('杜国胜', '大连金州').nameEn, 'Du Guosheng');
  assert.equal(tag('杜国胜').nameEn, 'Du Guosheng');
  // Teams read in English.
  assert.equal(tag('杜国胜', '休斯顿').federationEn, 'Houston');
  assert.equal(tag('孙一鸣', '北加州').federationEn, 'Northern California');
  assert.equal(tag('李铭坚', '纽约2').federationEn, 'New York 2');
  assert.equal(tag('Tam M Dang', '金州').federationEn, 'Golden State');
});

test('North American team names: 金州 is Golden State only on its own', () => {
  assert.equal(translateXiangqiTeamName('金州'), 'Golden State');
  assert.equal(translateXiangqiTeamName('大连金州'), 'Dalian Jinzhou');
  assert.equal(translateXiangqiTeamName('洛杉矶'), 'Los Angeles');
  assert.equal(translateXiangqiTeamName('新奥尔良'), 'New Orleans');
  assert.equal(translateXiangqiTeamName('温哥华'), 'Vancouver');
  assert.equal(translateXiangqiTeamName('新泽西'), 'New Jersey');
});

test('the 2026 North American Championship reads as its host names it', () => {
  assert.equal(
    translateXiangqiEventName('2026年第十届北美杯象棋锦标赛'),
    '2026 North American Xiangqi Championship',
  );
  assert.equal(
    translateXiangqiEventName('第十届北美洲象棋锦标赛'),
    '10th North American Xiangqi Championship',
  );
  assert.equal(
    translatedXiangqiBroadcastTour<{ name: string; nameEn?: string }>({
      name: '2026年第十届北美杯象棋锦标赛',
    }).nameEn,
    '2026 North American Xiangqi Championship',
  );
});

// #605: a Taiwan or Hong Kong player's name is shown in the characters that
// player writes, not the mainland simplified every source prints.
test('a Taiwan, Hong Kong, Macau or Vietnamese name reads in traditional characters', () => {
  assert.equal(xiangqiPlayerOwnScriptName('赵奕帆', '中华台北'), '趙奕帆');
  assert.equal(xiangqiPlayerOwnScriptName('赵奕帆', '台湾'), '趙奕帆');
  assert.equal(xiangqiPlayerOwnScriptName('冯家俊', '中国香港'), '馮家俊');
  assert.equal(xiangqiPlayerOwnScriptName('伍子骏', '中国澳门'), '伍子駿');
  assert.equal(xiangqiPlayerOwnScriptName('武国达', '越南'), '武國達');
  assert.equal(xiangqiPlayerOwnScriptName('赖理兄'), '賴理兄');
  // The same characters on a mainland team are a different person.
  assert.equal(xiangqiPlayerOwnScriptName('赵奕帆', '浙江'), undefined);
  // No simplified-only character: nothing to show apart from the source's.
  assert.equal(xiangqiPlayerOwnScriptName('葛振衣', '中华台北'), undefined);
  // Malaysia and Singapore write simplified.
  assert.equal(xiangqiPlayerOwnScriptName('沈毅豪', '马来西亚'), undefined);
});

test('Lin Youxuan receives his traditional name for Taiwan player and team pages', () => {
  for (const federation of ['台湾', '中华台北', '中国台北']) {
    assert.equal(xiangqiPlayerOwnScriptName('林友轩', federation), '林友軒');
  }
  assert.equal(xiangqiPlayerOwnScriptName('林友轩', '浙江'), undefined);
});

test('every Taiwan, Hong Kong, Macau and Vietnamese spelling has its traditional name', () => {
  const missing = [...FEDERATION_PLAYER_NAMES.keys()].filter(
    (key) =>
      TRADITIONAL_SCRIPT_REGIONS.has(key.slice(0, key.indexOf(':'))) &&
      !FEDERATION_PLAYER_TRADITIONAL_NAMES.has(key),
  );
  assert.deepEqual(missing, [], 'add each to FEDERATION_PLAYER_TRADITIONAL_NAMES');
  // A character the map converts anywhere is simplified-only, so no
  // traditional name may still carry one.
  const simplifiedOnly = new Set<string>();
  for (const [key, own] of FEDERATION_PLAYER_TRADITIONAL_NAMES) {
    const source = Array.from(key.slice(key.indexOf(':') + 1));
    Array.from(own).forEach((char, i) => {
      if (source[i] !== char) simplifiedOnly.add(source[i]!);
    });
  }
  assert.ok(simplifiedOnly.size > 10, 'the guard found no simplified characters');
  const still = [...FEDERATION_PLAYER_TRADITIONAL_NAMES.values()].filter((own) =>
    Array.from(own).some((char) => simplifiedOnly.has(char)),
  );
  assert.deepEqual(still, []);
});

test('page-script names do not rewrite broadcast payload source fields', () => {
  const board = {
    red: { name: '于幼华', federation: '台湾' },
    black: { name: '孙勇征', federation: '上海' },
    details: { match: '台湾-上海' },
  };
  const before = JSON.stringify(board);
  const translated = translatedXiangqiBroadcastBoard(board);
  assert.equal(JSON.stringify(board), before);
  assert.equal(translated.red.name, '于幼华');
  assert.equal(translated.black.name, '孙勇征');
  assert.equal(translated.red.federation, '台湾');
  assert.equal(translated.details.match, '台湾-上海');
});

// The 2026 Singapore events print the Chinese name and the player's own
// spelling in one field; the two welded into "Linchaoxian Lim Chau Sian".
test('a printed Latin spelling is stored apart from the Chinese name and names the player', () => {
  const tag = (name: string, federation?: string) => {
    const {
      nameLatin,
      nameEn,
      name: zh,
    } = translatedXiangqiBroadcastPlayerTag({
      name,
      ...(federation ? { federation } : {}),
    } as { name: string; nameEn?: string; nameLatin?: string; federation?: string });
    return [zh, nameLatin, nameEn];
  };
  assert.deepEqual(tag('林超贤 Lim Chau Sian', '马来西亚'), [
    '林超贤',
    'Lim Chau Sian',
    'Lim Chau Sian',
  ]);
  assert.deepEqual(tag('刘佑铨 LAU YOU SIEN', '东马来西亚')[2], 'Lau You Sien');
  assert.deepEqual(tag('周敦伟 CHOU TUN-WEI', '中华台北')[2], 'Chou Tun-Wei');
  assert.deepEqual(tag('乔·哈比卜·汉娜 Joe Habib Hanna', '黎巴嫩'), [
    '乔·哈比卜·汉娜',
    'Joe Habib Hanna',
    'Joe Habib Hanna',
  ]);
  // A spelling the site has checked beats the one printed.
  assert.equal(tag('赖理兄 Lai Ly Huynh', '越南')[2], 'Lại Lý Huynh');
  assert.equal(tag('冯家俊 Fung Tony Ga Zen', '中国香港')[2], 'Tony Fung Ga Zen');
  // Running it on its own output changes nothing.
  const once = translatedXiangqiBroadcastPlayerTag({ name: '林超贤 Lim Chau Sian' });
  assert.deepEqual(translatedXiangqiBroadcastPlayerTag(once), once);
  // Names with no printed spelling, and names in Latin alone, are untouched.
  for (const name of ['唐丹', '广东 许银川', '洪智 唐丹', 'Lara Hanna', '许银川 A']) {
    assert.deepEqual(splitPrintedLatinName(name), { name });
  }
});

test('two players who share a Chinese name stay two', () => {
  const american = splitPrintedLatinName('孙一鸣 Yiming Sun', '美国');
  assert.deepEqual(american, { name: '孙一鸣 Yiming Sun' });
  // His record page prints the Chinese alone; the federation says which he is.
  assert.deepEqual(splitPrintedLatinName('孙一鸣', '美国'), american);
  assert.deepEqual(splitPrintedLatinName('孙一鸣', '江苏'), { name: '孙一鸣' });
  assert.equal(
    translatedXiangqiBroadcastPlayerTag({ name: '孙一鸣', federation: '美国' } as {
      name: string;
      nameEn?: string;
    }).nameEn,
    'Yiming Sun',
  );
});

test('numbered national sides and East Malaysia read as English', () => {
  assert.equal(translateXiangqiTeamName('新加坡一队'), 'Singapore First Team');
  assert.equal(translateXiangqiTeamName('德国二队'), 'Germany Second Team');
  assert.equal(translateXiangqiTeamName('中华台北三队'), 'Taiwan Third Team');
  assert.equal(translateXiangqiTeamName('东马来西亚'), 'East Malaysia');
});
