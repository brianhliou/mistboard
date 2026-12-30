// Translation layer for ingested Chinese xiangqi broadcasts (issue #145).
//
// Broadcast sources (dpxq.com, WXF relays) carry event names, round labels,
// and player names in Chinese. Mistboard is English-first, so ingestion caches
// an English form next to the original: tour/round `nameEn` and player-tag
// `nameEn` ride the persisted payloads, and viewers render English primary
// with the Chinese preserved as a secondary line.
//
// Everything here is pure and deterministic: translation is recomputed from
// the current Chinese value at write time, so re-polls are idempotent and a
// glossary improvement self-heals stale caches on the next write (or via the
// backfill CLI). Event/round labels go through a longest-match glossary;
// residual CJK falls back to pinyin so the output is always fully Latin.
// Player names are romanized pinyin-style (surname first, given name joined),
// with an overrides map for the established spellings of famous players.

import {
  FEDERATION_PLAYER_TRADITIONAL_NAMES,
  normalizeXiangqiEventName,
  ordinalEn,
  parseChineseNumeral,
  XIANGQI_EVENT_GLOSSARY,
  XIANGQI_EVENT_NAME_OVERRIDES,
} from '@mistboard/game';
import { pinyin } from 'pinyin-pro';

const PINYIN_OPTIONS = { toneType: 'none', type: 'array', nonZh: 'removed' } as const;

// Two-character surnames that must not be split as surname + given name.
const COMPOUND_SURNAMES = [
  '欧阳',
  '司马',
  '上官',
  '诸葛',
  '东方',
  '令狐',
  '慕容',
  '尉迟',
  '皇甫',
  '长孙',
  '宇文',
  '司徒',
  '申屠',
  '夏侯',
  '呼延',
  '端木',
];

// Surnames pinyin-pro misreads even in surname mode: 么 is Yao as a surname
// (么毅 came out "Me Yi" on the 2026 broadcasts).
const SURNAME_READINGS = new Map<string, string>([['么', 'yao']]);

// Established English spellings of well-known players win over raw pinyin.
const PLAYER_NAME_OVERRIDES = new Map<string, string>([
  ['吕钦', 'Lu Qin'],
  ['许银川', 'Xu Yinchuan'],
  ['王天一', 'Wang Tianyi'],
  ['郑惟桐', 'Zheng Weitong'],
  ['胡荣华', 'Hu Ronghua'],
  ['赵鑫鑫', 'Zhao Xinxin'],
  ['蒋川', 'Jiang Chuan'],
  ['洪智', 'Hong Zhi'],
  ['谢靖', 'Xie Jing'],
  ['汪洋', 'Wang Yang'],
  ['唐丹', 'Tang Dan'],
  // 蹊 is polyphonic (qi/xi); in 成蹊 it reads xi.
  ['李成蹊', 'Li Chengxi'],
  // The 2025 world champion, entered in Chinese events without a federation
  // as often as with one; Vietnamese, spelled as the site's articles spell him.
  ['赖理兄', 'Lại Lý Huynh'],
  // DPXQ puzzle credits (#1210): the issue supplies Ikeda's Japanese reading.
  ['池田彩歌', 'Ikeda Ayaka'],
  // The source gives no verified Japanese reading for 山家爱美. Omit the
  // personal name in English rather than inventing a Mandarin romanization.
  ['山家爱美', 'Japanese player'],
  ['山家愛美', 'Japanese player'],
]);

// The federation a source's team field names, for the players outside
// mainland China whose own spelling is not pinyin. Keys are matched as
// substrings, so 中国香港 and 香港象棋总会 are both Hong Kong.
type FederationRegion =
  | 'HK'
  | 'MO'
  | 'TW'
  | 'VN'
  | 'MY'
  | 'SG'
  | 'PH'
  | 'JP'
  | 'TH'
  | 'BN'
  | 'AU'
  | 'NA';
const FEDERATION_REGIONS: Array<[string, FederationRegion]> = [
  ['香港', 'HK'],
  ['澳门', 'MO'],
  ['台北', 'TW'],
  ['台湾', 'TW'],
  ['越南', 'VN'],
  ['西马', 'MY'],
  ['东马', 'MY'],
  ['马来西亚', 'MY'],
  ['新加坡', 'SG'],
  ['菲律宾', 'PH'],
  ['日本', 'JP'],
  ['泰国', 'TH'],
  ['文莱', 'BN'],
  ['汶莱', 'BN'],
  ['澳大利亚', 'AU'],
  ['澳洲', 'AU'],
];

// North American teams enter as city clubs, matched whole rather than as
// substrings: 金州 is also a district of Dalian, and a mainland team named
// for it must keep pinyin. The set is the 2026 North American Championship's
// (Houston, dpxq tour 12473) team field, in Chinese and as the Latin team
// names the source gives.
const NORTH_AMERICAN_TEAMS = new Set([
  '洛杉矶',
  '纽约',
  '纽约2',
  '北加州',
  '新泽西',
  '休斯顿',
  '休斯敦',
  '金州',
  '温哥华',
  '新奥尔良',
  'HTown',
  'Katy',
  'UsCentralVietnamese',
]);

function federationRegion(federation: string | undefined): FederationRegion | undefined {
  if (!federation) return undefined;
  if (NORTH_AMERICAN_TEAMS.has(federation.trim())) return 'NA';
  return FEDERATION_REGIONS.find(([key]) => federation.includes(key))?.[1];
}

// Players from outside mainland China, under the spelling they use
// themselves: Vietnamese with its diacritics (as the site's articles write
// Lại Lý Huynh), Hong Kong and Macau in their Cantonese romanisation, Chinese
// Taipei in its Wade-Giles, Malaysia and Singapore as their federations list
// them. Keyed by federation region, because most of these Chinese names could
// equally be a mainland player's; a mainland team keeps pinyin. Every entry
// is sourced (the event that lists the pair is named); a name with no source
// stays pinyin rather than a guess.
export const FEDERATION_PLAYER_NAMES = new Map<string, string>([
  // 2024 20th Asian Xiangqi Individual Championship (Singapore): the AXF's
  // bilingual results sheet, which prints each entrant's Chinese and Latin
  // names side by side (xiangqi.sg, communiqué 43). Where the 2025 WXF world
  // championship results or the 2022 Asian Games (Hangzhou) list the same
  // player, they agree unless noted. Vietnamese keeps its diacritics as the
  // site's articles write it; the sheet prints them bare.
  ['VN:武国达', 'Vũ Quốc Đạt'],
  ['VN:阮明日光', 'Nguyễn Minh Nhật Quang'],
  ['VN:阮黄燕', 'Nguyễn Hoàng Yến'],
  ['HK:黄学谦', 'Wong Hok Him'],
  ['HK:郑彦隆', 'Cheng Yin Lung'],
  ['HK:林嘉欣', 'Lam Ka Yan'],
  ['MO:苏俊豪', 'Sou Chon Hou'],
  ['MO:伍子骏', 'Wu Chi Chon'],
  ['MO:李凯雯', 'Li Kevin'],
  ['TW:葛振衣', 'Ge Jen-yi'],
  ['TW:蔡安爵', 'Tsai An Chueh'],
  ['TW:李思谊', 'Li Sih-yi'],
  ['MY:沈毅豪', 'Sim Yip How'],
  ['MY:唐语萱', 'Thong Yu Xuan'],
  ['MY:叶乃传', 'Yek Nai Tuong'],
  ['MY:许鲁斌', 'Robin Hii Lu Bin'],
  ['MY:周盈萱', 'Chiew Ying Xuan'],
  ['SG:吴宗翰', 'Alvin Woo Tsung Han'],
  ['SG:许正豪', 'Bob Koh Zheng Hao'],
  ['PH:庄宏明', 'Chong Heung Ming'],
  ['BN:林廷安', 'Ling Ting Ang'],
  ['BN:庄力铭', 'Cheng Kah Siong'],
  // The sheet spells him Sintuyosakul; the WXF 2025 results and the Asian
  // Games both spell him Sinthuyodsakun.
  ['TH:单文杰', 'Sura Sinthuyodsakun'],
  ['TH:吴多华', 'Pong Daruganon'],
  ['JP:可儿宏晖', 'Kani Hiroaki'],
  ['JP:所司和晴', 'Shoshi Kazuharu'],
  ['AU:于文彬', 'Winston Yu'],
  // Pinyin would read Jingbin.
  ['AU:胡敬斌', 'Hu Jinbin'],
  // 2025 19th World Xiangqi Championship (Shanghai), WXF results.
  ['AU:阮日光', 'Quang Nhat Nguyen'],
  // The WXF prints "Fung Tony Ga Zen", the Hong Kong Olympic delegation list
  // "FUNG Tong Ga Zen"; ordered here as the AXF sheet orders an English name.
  ['HK:冯家俊', 'Tony Fung Ga Zen'],
  // 2022 Asian Games (Hangzhou): the official Chinese round pages matched by
  // board to the English entry lists of the same rounds.
  ['VN:阮成保', 'Nguyễn Thành Bảo'],
  ['VN:黎氏金鸾', 'Lê Thị Kim Loan'],
  ['SG:吴兰香', 'Ngô Lan Hương'],
  ['SG:刘亿豪', 'Low Yi Hao'],
  ['SG:陈茗芳', 'Fiona Tan Min Fang'],
  ['MY:陈有发', 'Tan Yu Huat'],
  ['MY:余欣如', 'Jee Xin Ru'],
  ['HK:陈振杰', 'Chan Chun Kit'],
  ['MO:甘建希', 'Kam Kin Hei'],
  ['TW:刘国华', 'Liu Kuo-hua'],
  ['TW:彭柔安', 'Peng Jou-an'],
  ['TW:赵奕帆', 'Chao Yi-fan'],
  // 2026 10th North American Championship (Houston): the entry list in the
  // host's special issue (houstonxiangqi.org, 北美锦标赛特刊电子版, p. 32), which
  // prints each player's English and Chinese names side by side. North
  // American players write the given name first, and so do these. Later
  // organiser rosters supersede an entry when they identify its spelling.
  ['NA:王安泰', 'Antai Wang'],
  ['NA:胡全', 'Michael Hu'],
  ['NA:罗健文', 'Kean Mun Loh'],
  ['NA:胡玉山', 'Yushan Hu'],
  ['NA:杜国胜', 'Yogi Do'],
  ['NA:谢文川', 'Richard Tse'],
  ['NA:林年浩', 'Jimmy Lin'],
  ['NA:张文鑫', 'Wenxin Zhang'],
  // LA organiser's bilingual 2026-10-10 roster, gdchess article 18617,
  // supersedes the earlier Houston entry spelling for its own president.
  ['NA:廖建国', 'Lien The Quoc'],
  ['NA:范志', 'Fan Chi'],
  ['NA:阮友科', 'Nguyen Huu Khoa'],
  ['NA:沈浩', 'Shen Hao'],
  // Qitian Cup organiser report (gdchess 18319) names Van Nguyen's 3/3;
  // the three winning records identify him as 阮文. The independent
  // ElephantChess round listing calls the source's 黎日 "NHAT LE".
  ['NA:阮文', 'Van Nguyen'],
  ['NA:黎日', 'Nhat Le'],
  ['NA:黎英豪', 'Anh Hao Le'],
  ['NA:彭铂', 'Bo Peng'],
  ['NA:彭佳文', 'Oscar Peng'],
  ['NA:李铭坚', 'Henry Li'],
  ['NA:孟健', 'Jian Meng'],
  ['NA:曹智聪', 'Stephen Cho'],
  ['NA:孙一鸣', 'Yiming Sun'],
  ['NA:刘凯', 'Kai Liu'],
  // The entry list names these two in English only; the host's Players page
  // (houstonxiangqi.org/players) pairs them with their Chinese names.
  ['NA:黎日光', 'Nhat Quang Le'],
  ['NA:谢光平', 'Ben Ta'],
]);

function federationPlayerName(zh: string, federation: string | undefined): string | undefined {
  const region = federationRegion(federation);
  return region ? FEDERATION_PLAYER_NAMES.get(`${region}:${zh}`) : undefined;
}

/** The regions whose players write their names in traditional characters. */
export const TRADITIONAL_SCRIPT_REGIONS: ReadonlySet<string> = new Set<FederationRegion>([
  'TW',
  'HK',
  'MO',
  'VN',
]);

// Own-form metadata remains available for pages without a Chinese script.
export { FEDERATION_PLAYER_TRADITIONAL_NAMES };

// Players entered without a federation as often as with one, as in
// PLAYER_NAME_OVERRIDES.
const TRADITIONAL_NAME_OVERRIDES = new Map<string, string>([['赖理兄', '賴理兄']]);

/**
 * The name in the characters the player writes it in, when that differs from
 * the source's simplified spelling; undefined for everyone else. Display only:
 * the source spelling stays the player's identity (boards, CXA lists, slugs).
 */
export function xiangqiPlayerOwnScriptName(zh: string, federation?: string): string | undefined {
  const region = federationRegion(federation);
  const own =
    (region ? FEDERATION_PLAYER_TRADITIONAL_NAMES.get(`${region}:${zh}`) : undefined) ??
    TRADITIONAL_NAME_OVERRIDES.get(zh);
  return own && own !== zh ? own : undefined;
}

// The event glossary and the organiser-fixed names live in @mistboard/game
// (xiangqi-event-names.ts), shared with the study page, which translates a
// stored Chinese Event tag at read time.
const EVENT_NAME_OVERRIDES = XIANGQI_EVENT_NAME_OVERRIDES;
const EVENT_GLOSSARY: Array<[string, string]> = XIANGQI_EVENT_GLOSSARY.map(([zh, en]) => [zh, en]);

// Team affiliations, which arrive whenever the source is a team competition
// (甲级联赛 is one). Only the structural parts are glossed: the sponsor and the
// place name are proper nouns and fall through to pinyin, which is the right
// outcome for "浙江民泰银行象棋队" -> "Zhejiang Mintai Bank Xiangqi Team".
// Places, so the residual pinyin does not weld a province onto the sponsor
// that follows it ("浙江民泰" would otherwise render "Zhejiangmintai"). Only the
// province/municipality and the cities that actually field xiangqi teams are
// listed; anything else still falls through to pinyin as one token, which is
// the right treatment for a brand name.
const PLACE_GLOSSARY: Array<[string, string]> = [
  ['黑龙江', 'Heilongjiang'],
  ['内蒙古', 'Inner Mongolia'],
  ['哈尔滨', 'Harbin'],
  ['石家庄', 'Shijiazhuang'],
  ['北京', 'Beijing'],
  ['天津', 'Tianjin'],
  ['上海', 'Shanghai'],
  ['重庆', 'Chongqing'],
  ['河北', 'Hebei'],
  ['山西', 'Shanxi'],
  ['辽宁', 'Liaoning'],
  ['吉林', 'Jilin'],
  ['龙江', 'Longjiang'],
  ['江苏', 'Jiangsu'],
  ['浙江', 'Zhejiang'],
  ['安徽', 'Anhui'],
  ['福建', 'Fujian'],
  ['江西', 'Jiangxi'],
  ['山东', 'Shandong'],
  ['河南', 'Henan'],
  ['湖北', 'Hubei'],
  ['湖南', 'Hunan'],
  ['广东', 'Guangdong'],
  ['广西', 'Guangxi'],
  ['海南', 'Hainan'],
  ['四川', 'Sichuan'],
  ['贵州', 'Guizhou'],
  ['云南', 'Yunnan'],
  ['陕西', 'Shaanxi'],
  ['甘肃', 'Gansu'],
  ['青海', 'Qinghai'],
  ['宁夏', 'Ningxia'],
  ['新疆', 'Xinjiang'],
  ['西藏', 'Tibet'],
  ['台湾', 'Taiwan'],
  ['香港', 'Hong Kong'],
  ['澳门', 'Macau'],
  // Federations at the Asian and world events, which the romaniser otherwise
  // spells out in pinyin (越南 came out as "Yuenan", 中国 as "Zhongguo").
  // Hong Kong and Macau enter as themselves, with the 中国 prefix dropped as
  // the Asian and world federations' English results drop it.
  ['中国香港', 'Hong Kong'],
  ['中国澳门', 'Macau'],
  ['中国台北', 'Taiwan'],
  ['中国', 'China'],
  ['中华台北', 'Taiwan'],
  // Malaysia enters the Asian championships as two federations, 西马 and 东马
  // (both coded MAS); the AXF's English member list names them West Malaysia
  // (Malaysia Xiangqi Federation) and East Malaysia (Sabah and Sarawak).
  ['西马', 'West Malaysia'],
  ['东马', 'East Malaysia'],
  ['西马来西亚', 'West Malaysia'],
  ['东马来西亚', 'East Malaysia'],
  ['台北', 'Taipei'],
  ['越南', 'Vietnam'],
  ['新加坡', 'Singapore'],
  ['马来西亚', 'Malaysia'],
  ['菲律宾', 'Philippines'],
  ['泰国', 'Thailand'],
  ['印度尼西亚', 'Indonesia'],
  ['印尼', 'Indonesia'],
  ['文莱', 'Brunei'],
  ['缅甸', 'Myanmar'],
  ['柬埔寨', 'Cambodia'],
  ['日本', 'Japan'],
  ['黎巴嫩', 'Lebanon'],
  ['印度', 'India'],
  ['澳洲', 'Australia'],
  ['韩国', 'South Korea'],
  ['蒙古', 'Mongolia'],
  ['澳大利亚', 'Australia'],
  ['新西兰', 'New Zealand'],
  ['加拿大', 'Canada'],
  ['美国', 'United States'],
  ['英国', 'United Kingdom'],
  // North American city teams (2026 North American Championship). 金州 is
  // not here: it is also a district of Dalian; see TEAM_NAME_OVERRIDES.
  ['洛杉矶', 'Los Angeles'],
  ['纽约', 'New York'],
  ['北加州', 'Northern California'],
  ['新泽西', 'New Jersey'],
  ['休斯顿', 'Houston'],
  ['休斯敦', 'Houston'],
  ['温哥华', 'Vancouver'],
  ['新奥尔良', 'New Orleans'],
  ['法国', 'France'],
  ['德国', 'Germany'],
  ['意大利', 'Italy'],
  ['荷兰', 'Netherlands'],
  ['芬兰', 'Finland'],
  ['瑞典', 'Sweden'],
  ['俄罗斯', 'Russia'],
  ['罗马尼亚', 'Romania'],
  ['奥地利', 'Austria'],
  ['洪都拉斯', 'Honduras'],
  // Sub-national federations at the world championships, which DPXQ writes
  // as a prefix to the player ("加西 何成坚"). Unlisted, a two-character
  // prefix read as a pairs partner ("Jia Xi / He Chengjian"). 汶莱 is the
  // Malaysian and Singaporean spelling of 文莱.
  ['汶莱', 'Brunei'],
  ['美东', 'US East'],
  ['美西', 'US West'],
  ['加西', 'Western Canada'],
  ['加东', 'Eastern Canada'],
  ['高雄', 'Kaohsiung'],
  // Malaysian states, entered as teams at the national and Asian events.
  ['雪兰莪', 'Selangor'],
  ['森美兰', 'Negeri Sembilan'],
  ['吉打', 'Kedah'],
  ['布城', 'Putrajaya'],
  ['柔佛', 'Johor'],
  ['槟城', 'Penang'],
  ['霹雳', 'Perak'],
  ['彭亨', 'Pahang'],
  ['马六甲', 'Malacca'],
  ['沙巴', 'Sabah'],
  ['砂拉越', 'Sarawak'],
  ['大学', 'University'],
  ['济南', 'Jinan'],
  ['杭州', 'Hangzhou'],
  ['深圳', 'Shenzhen'],
  ['广州', 'Guangzhou'],
  ['成都', 'Chengdu'],
  ['武汉', 'Wuhan'],
  ['南京', 'Nanjing'],
  ['厦门', 'Xiamen'],
  ['青岛', 'Qingdao'],
  ['大连', 'Dalian'],
  ['沈阳', 'Shenyang'],
  ['长春', 'Changchun'],
  ['郑州', 'Zhengzhou'],
  ['西安', "Xi'an"],
  ['苏州', 'Suzhou'],
  ['无锡', 'Wuxi'],
  ['温州', 'Wenzhou'],
  ['宁波', 'Ningbo'],
  ['嘉定', 'Jiading'],
  ['滨海', 'Binhai'],
  // A district of Jinan (山东济南钢城民生实业队), which otherwise welded onto
  // the sponsor after it ("Gangchengminsheng").
  ['钢城', 'Gangcheng'],
];

const TEAM_GLOSSARY: Array<[string, string]> = [
  // 市 and 省 are administrative suffixes English drops: 杭州市 -> Hangzhou,
  // 广东省 -> Guangdong.
  ['市', ''],
  ['省', ''],
  // 2026 甲级联赛 stage one fielded three sponsors that are institutions, not
  // brands, so they gloss rather than romanize: 常熟文旅酒店, 深圳市群众体育促进中心,
  // 杭州环境集团队. Left to pinyin they rendered as one welded token each
  // ("Changshuwenlujiudian").
  ['群众体育促进中心', 'Mass Sports Promotion Centre'],
  // The 2026 national team championship is played by provincial sports
  // bodies, whose names are administrative vocabulary rather than brands. Left
  // to pinyin they welded into one token ("Hebei Tiyujuqipaiyundongzhongxin");
  // glossed, they read as what they are, short where English allows.
  ['社会体育指导与棋牌运动管理中心', 'Sports and Board Games Centre'],
  ['社会体育运动发展中心', 'Sports Development Centre'],
  ['文化体育广电和旅游局', 'Culture, Sports and Tourism Bureau'],
  ['生产建设兵团', 'Production and Construction Corps'],
  ['维吾尔自治区', ''],
  ['棋牌运动管理中心', 'Board Games Centre'],
  ['棋牌运动中心', 'Board Games Centre'],
  ['智力运动管理中心', 'Mind Sports Centre'],
  ['智力运动中心', 'Mind Sports Centre'],
  ['智力运动队', 'Mind Sports Team'],
  ['体育训练中心', 'Sports Training Centre'],
  ['全民健身中心', 'Fitness Centre'],
  ['体育事业发展中心', 'Sports Development Centre'],
  ['体育发展中心', 'Sports Development Centre'],
  ['体育总会', 'Sports Federation'],
  ['体育中心', 'Sports Centre'],
  ['体育局', 'Sports Bureau'],
  ['中国象棋协会', 'Chinese Xiangqi Association'],
  // The institution words on their own, so a body not listed above still
  // reads as words around its proper noun rather than one welded pinyin
  // token ("Xiamen Tiyushiyefazhanzhongxin" was the 2026 case).
  ['运动管理中心', 'Sports Centre'],
  ['运动中心', 'Sports Centre'],
  ['管理中心', 'Centre'],
  ['发展中心', 'Development Centre'],
  ['中心', 'Centre'],
  ['体育', 'Sports'],
  ['棋牌', 'Board Games'],
  ['运动', 'Sports'],
  ['二沙', 'Ersha'],
  ['玻璃', 'Glass'],
  ['文旅酒店', 'Culture and Tourism Hotel'],
  ['环境集团', 'Environment Group'],
  ['象棋俱乐部', 'Xiangqi Club'],
  ['象棋协会', 'Xiangqi Association'],
  ['棋类协会', 'Chess Association'],
  ['象棋总会', 'Xiangqi Federation'],
  ['象棋队', 'Xiangqi Team'],
  ['实业队', 'Industrial Team'],
  ['体彩队', 'Sports Lottery Team'],
  ['棋牌中心', 'Chess and Card Centre'],
  ['棋院', 'Chess Academy'],
  ['俱乐部', 'Club'],
  ['总会', 'Federation'],
  ['协会', 'Association'],
  ['体彩', 'Sports Lottery'],
  ['新区', 'New Area'],
  ['银行', 'Bank'],
  ['磨料', 'Abrasives'],
  ['实业', 'Industrial'],
  ['香港', 'Hong Kong'],
  ['广东', 'Guangdong'],
  ['一队', 'First Team'],
  ['二队', 'Second Team'],
  ['三队', 'Third Team'],
  ['四队', 'Fourth Team'],
  ['队', 'Team'],
  ...PLACE_GLOSSARY,
  ...EVENT_GLOSSARY,
];

// Whole team names whose English is not their parts' (the Golden State team
// at the 2026 North American Championship; 金州 inside a longer name is
// Jinzhou, Dalian, and keeps pinyin).
const TEAM_NAME_OVERRIDES = new Map<string, string>([['金州', 'Golden State']]);

const ROUND_GLOSSARY: Array<[string, string]> = [
  ['四分之一决赛', 'Quarterfinal'],
  ['四分一决赛', 'Quarterfinal'],
  ['半决赛', 'Semifinal'],
  ['决赛', 'Final'],
  ['预赛', 'Preliminary'],
  ['附加赛', 'Playoff'],
  ['加赛', 'Tiebreak'],
  ['快棋', 'Rapid'],
  ['慢棋', 'Classical'],
  ['八强', 'Quarterfinal'],
  ['8强', 'Quarterfinal'],
  ['四强', 'Semifinal'],
  ...EVENT_GLOSSARY,
];

type NumberedUnit = { unit: string; render: (n: number) => string };

// 第N届 renders as an English ordinal (第21届 -> 21st).
const EVENT_UNITS: NumberedUnit[] = [{ unit: '届', render: ordinalEn }];

const ROUND_UNITS: NumberedUnit[] = [
  ...EVENT_UNITS,
  { unit: '轮', render: (n) => `Round ${n}` },
  { unit: '台', render: (n) => `Board ${n}` },
  { unit: '局', render: (n) => `Game ${n}` },
  { unit: '阶段', render: (n) => `Stage ${n}` },
  { unit: '季', render: (n) => `Season ${n}` },
];

function byKeyLengthDesc(entries: Array<[string, string]>): Array<[string, string]> {
  return [...entries].sort((a, b) => b[0].length - a[0].length);
}

const EVENT_GLOSSARY_SORTED = byKeyLengthDesc(EVENT_GLOSSARY);
const TEAM_GLOSSARY_SORTED = byKeyLengthDesc(TEAM_GLOSSARY);
const ROUND_GLOSSARY_SORTED = byKeyLengthDesc(ROUND_GLOSSARY);

function isFullyAscii(value: string): boolean {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: ASCII means the full 0x00-0x7F range.
  return /^[\x00-\x7F]*$/.test(value);
}

function isHanRun(value: string): boolean {
  return /^\p{Script=Han}+$/u.test(value);
}

// Tone marks are already dropped by toneType 'none'; NFD + mark-stripping
// additionally folds the remaining diaeresis so lü -> lu.
function toPlainLatin(syllable: string): string {
  return syllable.normalize('NFD').replace(/\p{M}/gu, '').replaceAll('ü', 'u');
}

function titleCase(word: string): string {
  return word.length > 0 ? `${word.slice(0, 1).toUpperCase()}${word.slice(1)}` : word;
}

function pinyinSyllables(text: string, surnameMode = false): string[] {
  const options = surnameMode ? ({ ...PINYIN_OPTIONS, mode: 'surname' } as const) : PINYIN_OPTIONS;
  return pinyin(text, options)
    .map(toPlainLatin)
    .filter((syllable) => syllable.length > 0);
}

// One title-cased Latin word for a CJK run: 广东 -> Guangdong.
function romanizeRunAsWord(run: string): string {
  return titleCase(pinyinSyllables(run).join(''));
}

// Xiangqi player-name convention: surname first, given name joined, each word
// capitalized (徐腾飞 -> Xu Tengfei; 欧阳明 -> Ouyang Ming). Surname mode is
// applied only to the surname slice: surname readings are polyphonic (单 shan,
// 解 xie) but must not leak into given-name characters (繁 fan, not po).
function romanizeChineseName(token: string): string {
  const compound = COMPOUND_SURNAMES.find((surname) => token.startsWith(surname));
  const surname = compound ?? token.slice(0, 1);
  const given = token.slice(surname.length);
  const surnameWord = titleCase(
    SURNAME_READINGS.get(surname) ?? pinyinSyllables(surname, true).join(''),
  );
  if (surnameWord.length === 0) return token;
  const givenWord = titleCase(pinyinSyllables(given).join(''));
  return givenWord ? `${surnameWord} ${givenWord}` : surnameWord;
}

// A token mixing Han and non-Han content: keep the non-Han parts verbatim and
// romanize each Han run as a single word.
function romanizeMixedToken(token: string): string {
  return token
    .split(/(\p{Script=Han}+)/u)
    .map((part) => (isHanRun(part) ? romanizeRunAsWord(part) : part))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Two short Han names separated by whitespace denote a pairs side. Known
 * places and institutional/team qualifiers retain the team + player parsing.
 * Share this check with DPXQ ingestion and puzzle credits so neither drops a
 * partner before the name translator sees the source value.
 */
export function isXiangqiPlayerPair(raw: string): boolean {
  const tokens = raw.trim().split(/\s+/u);
  return (
    tokens.length === 2 &&
    tokens.every((token) => /^[\p{Script=Han}]{2,4}$/u.test(token)) &&
    !PLACE_GLOSSARY.some(([place]) => tokens[0] === place) &&
    !/[省市队会]$/u.test(tokens[0]!) &&
    !TEAM_GLOSSARY.some(([key]) => key.length >= 2 && tokens[0]!.includes(key))
  );
}

// Two players who share a Chinese name: 孙一鸣 of Jiangsu, and Yiming Sun of the
// United States. The second is stored under the name the 2026 Singapore events
// print for him, Latin half included, so each keeps his own page and games.
const SHARED_CHINESE_NAMES: ReadonlyMap<string, { federation: RegExp; name: string }> = new Map([
  ['孙一鸣', { federation: /美国/, name: '孙一鸣 Yiming Sun' }],
]);

/** The Chinese name belongs to two players, told apart by federation. */
export function isSharedChineseName(name: string): boolean {
  return SHARED_CHINESE_NAMES.has(name);
}

/**
 * The Chinese name and the player's own spelling, from a source that prints
 * both in one field ("林超贤 Lim Chau Sian", the 2026 Singapore events). The
 * Chinese name is a player's identity everywhere (pages, standings, matching a
 * record to its pairing), so the two are stored apart. Any other name comes
 * back as it was.
 */
export function splitPrintedLatinName(
  raw: string,
  federation?: string,
): { name: string; nameLatin?: string } {
  const match = raw
    .trim()
    .match(/^([\p{Script=Han}·]{2,})\s+(\p{Script=Latin}[\p{Script=Latin}\p{M}\s.'’-]+)$/u);
  const name = match?.[1] ?? raw;
  const shared = SHARED_CHINESE_NAMES.get(name.trim());
  if (shared) {
    return match || (federation && shared.federation.test(federation))
      ? { name: shared.name }
      : { name: raw };
  }
  return match ? { name, nameLatin: match[2]!.replace(/\s+/g, ' ').trim() } : { name: raw };
}

// "LAU YOU SIEN" -> "Lau You Sien"; a name printed in mixed case is kept.
function printedLatinForDisplay(latin: string): string {
  if (/\p{Ll}/u.test(latin)) return latin;
  return latin
    .toLowerCase()
    .replace(/(^|[\s-])(\p{L})/gu, (_, gap, letter) => gap + letter.toUpperCase());
}

/** The pairing is a bye: dpxq files it against a player named "NO" of the
 *  team 轮空 (the World Rapid), or against 轮空 itself. Nobody played it. */
export function isByeSide(side: { name: string; federation?: string | null }): boolean {
  return /轮空|^bye$/i.test(side.name.trim()) || side.federation?.trim() === '轮空';
}

/**
 * A player's name, romanized. `federation` (the source's Chinese team or
 * federation field) scopes the overrides for players from outside mainland
 * China, whose Chinese names are common enough to belong to a mainland player
 * too: 林嘉欣 of Hong Kong is Lam Ka Yan, a 林嘉欣 on a mainland team stays pinyin.
 */
export function romanizeXiangqiPlayerName(zh: string, federation?: string): string | undefined {
  const trimmed = zh.trim();
  if (trimmed.length === 0 || isFullyAscii(trimmed)) return undefined;
  const scoped = federationPlayerName(trimmed, federation);
  if (scoped) return scoped;
  const whole = PLAYER_NAME_OVERRIDES.get(trimmed);
  if (whole) return whole;
  if (isXiangqiPlayerPair(trimmed)) {
    return trimmed
      .split(/\s+/u)
      .map((name) => romanizeXiangqiPlayerName(name, federation))
      .join(' / ');
  }

  // Space/dot-separated tokens: the last token is the player name, leading
  // tokens are team/region qualifiers (广东 许银川 -> Guangdong Xu Yinchuan).
  const tokens = trimmed.split(/[\s.·]+/u).filter((token) => token.length > 0);
  const words = tokens.map((token, index) => {
    if (isFullyAscii(token)) return token;
    const override = PLAYER_NAME_OVERRIDES.get(token);
    if (override) return override;
    if (!isHanRun(token)) return romanizeMixedToken(token);
    return index === tokens.length - 1 ? romanizeChineseName(token) : romanizeRunAsWord(token);
  });
  const result = words.join(' ').replace(/\s+/g, ' ').trim();
  return result.length > 0 ? result : undefined;
}

function matchNumberedUnit(
  text: string,
  index: number,
  units: NumberedUnit[],
): { en: string; length: number } | undefined {
  if (text[index] !== '第') return undefined;
  let cursor = index + 1;
  let numeral = '';
  while (cursor < text.length && /[0-9零一二两三四五六七八九十百]/.test(text[cursor]!)) {
    numeral += text[cursor];
    cursor += 1;
  }
  if (numeral.length === 0) return undefined;
  for (const { unit, render } of units) {
    if (!text.startsWith(unit, cursor)) continue;
    const value = parseChineseNumeral(numeral);
    if (value === undefined) return undefined;
    return { en: render(value), length: cursor + unit.length - index };
  }
  return undefined;
}

// A residual CJK run with a 杯 suffix is a cup name: 将军杯 -> Jiangjun Cup.
function romanizeResidual(run: string): string {
  if (run.length > 1 && run.endsWith('杯')) return `${romanizeRunAsWord(run.slice(0, -1))} Cup`;
  return romanizeRunAsWord(run);
}

function translateGlossaryText(
  zh: string,
  glossary: Array<[string, string]>,
  units: NumberedUnit[],
): string | undefined {
  // Detach year markers (2004年 -> 2004) before scanning.
  const trimmed = zh
    .trim()
    .replace(/(\d)年/g, '$1 ')
    .replace(/\s+/g, ' ');
  // Nothing to translate without a Han character. Latin text with diacritics
  // (a Vietnamese event, "Cup Kim Long Motor lần I") is already readable, and
  // the pinyin pass would drop each accented letter ("l n I").
  if (trimmed.length === 0 || !/\p{Script=Han}/u.test(trimmed)) return undefined;

  const tokens: string[] = [];
  let residual = '';
  const flushResidual = (): void => {
    if (residual.length > 0) {
      tokens.push(romanizeResidual(residual));
      residual = '';
    }
  };

  let i = 0;
  while (i < trimmed.length) {
    const numbered = matchNumberedUnit(trimmed, i, units);
    if (numbered) {
      flushResidual();
      tokens.push(numbered.en);
      i += numbered.length;
      continue;
    }
    const entry = glossary.find(([key]) => trimmed.startsWith(key, i));
    if (entry) {
      flushResidual();
      if (entry[1].length > 0) tokens.push(entry[1]);
      i += entry[0].length;
      continue;
    }
    const char = trimmed[i]!;
    if (isFullyAscii(char)) {
      flushResidual();
      let run = '';
      while (
        i < trimmed.length &&
        isFullyAscii(trimmed[i]!) &&
        !glossary.some(([key]) => trimmed.startsWith(key, i))
      ) {
        run += trimmed[i];
        i += 1;
      }
      const cleaned = run.trim();
      if (cleaned.length > 0) tokens.push(cleaned);
      continue;
    }
    if (char === '（' || char === '）') {
      // A bracketed alias (北京棋院（北京市棋牌运动管理中心）) keeps its brackets.
      flushResidual();
      tokens.push(char === '（' ? '(' : ')');
      i += 1;
      continue;
    }
    if (/[\p{P}\p{S}]/u.test(char)) {
      // CJK punctuation acts as a separator.
      flushResidual();
      i += 1;
      continue;
    }
    residual += char;
    i += 1;
  }
  flushResidual();

  const result = tokens
    .join(' ')
    .replace(/\s+/g, ' ')
    .replace(/\( /g, '(')
    .replace(/ \)/g, ')')
    .replace(/\(\)/g, '')
    .trim();
  return result.length > 0 ? result : undefined;
}

export function translateXiangqiEventName(zh: string): string | undefined {
  const normalized = normalizeXiangqiEventName(zh);
  return (
    EVENT_NAME_OVERRIDES.get(normalized) ??
    translateGlossaryText(normalized, EVENT_GLOSSARY_SORTED, EVENT_UNITS)
  );
}

export function translateXiangqiRoundLabel(zh: string): string | undefined {
  // A stage heads what follows it: 第2阶段第09轮 -> "Stage 2, Round 9".
  return translateGlossaryText(zh, ROUND_GLOSSARY_SORTED, ROUND_UNITS)?.replace(
    /\b(Stage \d+) (?=\S)/g,
    '$1, ',
  );
}

export function translateXiangqiTeamName(zh: string): string | undefined {
  return (
    TEAM_NAME_OVERRIDES.get(zh.trim()) ??
    translateGlossaryText(zh, TEAM_GLOSSARY_SORTED, EVENT_UNITS)
  );
}

// Recompute `nameEn` from the current `name`. The existing nameEn (if any) is
// dropped first so stale caches self-heal and repeated writes stay idempotent;
// nameEn is always (re)appended last, keeping the JSON key order stable for
// payload equality checks.
function withRecomputedNameEn<T extends { name: string; nameEn?: string }>(
  value: T,
  translate: (zh: string) => string | undefined,
): T {
  const { nameEn: _stale, ...rest } = value;
  const nameEn = translate(value.name);
  return (nameEn === undefined ? rest : { ...rest, nameEn }) as T;
}

export function translatedXiangqiBroadcastTour<T extends { name: string; nameEn?: string }>(
  tour: T,
): T {
  return withRecomputedNameEn(tour, translateXiangqiEventName);
}

export function translatedXiangqiBroadcastRound<T extends { name: string; nameEn?: string }>(
  round: T,
): T {
  return withRecomputedNameEn(round, translateXiangqiRoundLabel);
}

// Same self-healing contract as nameEn: drop the stale value, recompute from
// the current Chinese, re-append last so the JSON key order stays stable.
function withRecomputedFederationEn<T extends { federation?: string; federationEn?: string }>(
  value: T,
): T {
  const { federationEn: _stale, ...rest } = value;
  const federationEn = value.federation ? translateXiangqiTeamName(value.federation) : undefined;
  return (federationEn === undefined ? rest : { ...rest, federationEn }) as T;
}

export function translatedXiangqiBroadcastPlayerTag<
  T extends {
    name: string;
    nameEn?: string;
    nameLatin?: string;
    federation?: string;
    federationEn?: string;
  },
>(player: T): T {
  // The spellings checked by hand come first, then the one the source prints,
  // then pinyin.
  const split = { ...player, ...splitPrintedLatinName(player.name, player.federation) };
  return withRecomputedFederationEn(
    withRecomputedNameEn(split, (name) => {
      const checked =
        federationPlayerName(name, split.federation) ?? PLAYER_NAME_OVERRIDES.get(name);
      if (checked) return checked;
      if (split.nameLatin) return printedLatinForDisplay(split.nameLatin);
      const whole = name.trim().match(/^\p{Script=Han}+\s+(\p{Script=Latin}.+)$/u);
      // A shared Chinese name kept whole still reads as its Latin half.
      if (whole) return printedLatinForDisplay(whole[1]!);
      return romanizeXiangqiPlayerName(name, split.federation);
    }),
  );
}

/**
 * A team match's English name, side by side ("北京-江苏" -> "Beijing-Jiangsu"),
 * keeping the source's delimiter so a reader splits both forms the same way.
 * Undefined unless every side translates: half-English reads worse than the
 * Chinese. A field with no delimiter is a section the source files games
 * under ("元老组", "第一季红帅组"), which reads as a round label does.
 */
export function translateXiangqiMatchName(zh: string): string | undefined {
  const sides = zh.split('-').map((side) => side.trim());
  if (sides.length === 1) return translateXiangqiRoundLabel(zh);
  if (sides.some((side) => side.length === 0)) return undefined;
  const english = sides.map((side) => translateXiangqiTeamName(side));
  return english.every((side) => side !== undefined) ? english.join('-') : undefined;
}

// Same self-healing contract as nameEn, for the match on a board's details.
function withRecomputedMatchEn<T extends { details?: { match?: string; matchEn?: string } }>(
  board: T,
): T {
  if (!board.details) return board;
  const { matchEn: _stale, ...rest } = board.details;
  const matchEn = rest.match ? translateXiangqiMatchName(rest.match) : undefined;
  return { ...board, details: matchEn === undefined ? rest : { ...rest, matchEn } };
}

export function translatedXiangqiBroadcastBoard<
  T extends {
    red: { name: string; nameEn?: string; federation?: string; federationEn?: string };
    black: { name: string; nameEn?: string; federation?: string; federationEn?: string };
    details?: { match?: string; matchEn?: string };
  },
>(board: T): T {
  return withRecomputedMatchEn({
    ...board,
    red: translatedXiangqiBroadcastPlayerTag(board.red),
    black: translatedXiangqiBroadcastPlayerTag(board.black),
  });
}

export function translateXiangqiBroadcastSnapshot<
  Tour extends { name: string; nameEn?: string },
  Round extends { name: string; nameEn?: string },
  Board extends {
    red: { name: string; nameEn?: string };
    black: { name: string; nameEn?: string };
  },
>(snapshot: {
  tour: Tour;
  rounds: Round[];
  boards: Board[];
}): { tour: Tour; rounds: Round[]; boards: Board[] } {
  return {
    tour: translatedXiangqiBroadcastTour(snapshot.tour),
    rounds: snapshot.rounds.map((round) => translatedXiangqiBroadcastRound(round)),
    boards: snapshot.boards.map((board) => translatedXiangqiBroadcastBoard(board)),
  };
}
