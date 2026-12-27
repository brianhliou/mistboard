// Which team a player's federation string puts them on (#458). A source prints
// one side under several names: the place in a cup (河北), the side in the
// league (河北队), the sports body in the team championship
// (河北省体育局棋牌运动中心). Each name used to be its own team page. The web
// pages and the server's crawler bodies, redirects and sitemap all read this
// one list. No DOM here.
//
// What merges: a place's own side, under the place name, its sports bureau,
// board games centre, chess academy or xiangqi association; and a national or
// city federation's numbered sides (德国一队). Each pair was checked against the
// 2026 team events: no two names here are separate sides in one event.
// What stays apart: a sponsored or private club (上海金外滩, 杭州环境集团,
// 浙江民泰银行, 广东东湖棋院, 龙江体彩), which can sit beside the place's own side
// in the same event. A name on neither side of that line is left alone.
//
// Event rows keep the name the source printed; only the team is merged.

export type PlayerTeamName = { key: string; name: string; nameEn: string | null };

type TeamAlias = {
  /** URL key: the English name slugged. */
  key: string;
  name: string;
  nameEn: string;
  /** The other names the sources print for this team. */
  aliases: readonly string[];
  /** Keys those names had as pages of their own; each redirects to `key`. */
  oldKeys: readonly string[];
};

export const PLAYER_TEAM_ALIASES: readonly TeamAlias[] = [
  {
    key: 'anhui',
    name: '安徽',
    nameEn: 'Anhui',
    aliases: ['安徽省棋院'],
    oldKeys: ['anhui-chess-academy'],
  },
  {
    key: 'beijing',
    name: '北京',
    nameEn: 'Beijing',
    aliases: ['北京棋院', '北京棋院（北京市棋牌运动管理中心）'],
    oldKeys: ['beijing-chess-academy', 'beijing-chess-academy-beijing-board-games-centre'],
  },
  {
    key: 'chengdu',
    name: '成都',
    nameEn: 'Chengdu',
    aliases: ['成都队', '成都棋院', '成都棋院队', '成都棋院（成都市智力运动中心）'],
    oldKeys: [
      'chengdu-team',
      'chengdu-chess-academy',
      'chengdu-chess-academy-team',
      'chengdu-chess-academy-chengdu-mind-sports-centre',
    ],
  },
  {
    key: 'chongqing',
    name: '重庆',
    nameEn: 'Chongqing',
    aliases: ['重庆市棋牌运动管理中心（重庆星源玻璃队）'],
    oldKeys: ['chongqing-board-games-centre-chongqing-xingyuan-glass-team'],
  },
  {
    key: 'east-malaysia',
    name: '东马来西亚',
    nameEn: 'East Malaysia',
    aliases: ['东马'],
    oldKeys: ['east-malaysia-laixiya'],
  },
  {
    key: 'germany',
    name: '德国',
    nameEn: 'Germany',
    aliases: ['德国一队', '德国二队'],
    oldKeys: ['germany-yi-team', 'germany-second-team'],
  },
  {
    key: 'guangdong',
    name: '广东',
    nameEn: 'Guangdong',
    aliases: ['广东省象棋协会', '广东省二沙体育训练中心'],
    oldKeys: ['guangdong-xiangqi-association', 'guangdong-ersha-sports-training-centre'],
  },
  {
    key: 'guangzhou',
    name: '广州',
    nameEn: 'Guangzhou',
    aliases: ['广州棋院队'],
    oldKeys: ['guangzhou-chess-academy-team'],
  },
  {
    key: 'hangzhou',
    name: '杭州',
    nameEn: 'Hangzhou',
    aliases: ['杭州市棋类协会', '杭州市棋类协会队', '杭州市智力运动队'],
    oldKeys: [
      'hangzhou-chess-association',
      'hangzhou-chess-association-team',
      'hangzhou-mind-sports-team',
    ],
  },
  {
    key: 'hebei',
    name: '河北',
    nameEn: 'Hebei',
    aliases: ['河北队', '河北省体育局棋牌运动中心'],
    oldKeys: ['hebei-team', 'hebei-sports-bureau-board-games-centre'],
  },
  {
    key: 'heilongjiang',
    name: '黑龙江',
    nameEn: 'Heilongjiang',
    aliases: ['黑龙江省社会体育指导与棋牌运动管理中心'],
    oldKeys: ['heilongjiang-sports-and-board-games-centre'],
  },
  {
    key: 'henan',
    name: '河南',
    nameEn: 'Henan',
    aliases: ['河南省全民健身中心'],
    oldKeys: ['henan-fitness-centre'],
  },
  {
    key: 'hong-kong',
    name: '香港',
    nameEn: 'Hong Kong',
    aliases: ['香港象棋总会'],
    oldKeys: ['hong-kong-xiangqi-federation'],
  },
  {
    key: 'hubei',
    name: '湖北',
    nameEn: 'Hubei',
    aliases: ['湖北省象棋协会', '湖北省体育局棋牌运动管理中心'],
    oldKeys: ['hubei-xiangqi-association', 'hubei-sports-bureau-board-games-centre'],
  },
  {
    key: 'jiangsu',
    name: '江苏',
    nameEn: 'Jiangsu',
    aliases: ['江苏棋院', '江苏省棋类运动协会队'],
    oldKeys: ['jiangsu-chess-academy', 'jiangsu-qilei-sports-association-team'],
  },
  {
    key: 'jiangxi',
    name: '江西',
    nameEn: 'Jiangxi',
    aliases: ['江西省体育总会'],
    oldKeys: ['jiangxi-sports-federation'],
  },
  {
    key: 'jilin',
    name: '吉林',
    nameEn: 'Jilin',
    aliases: ['吉林省棋牌运动管理中心'],
    oldKeys: ['jilin-board-games-centre'],
  },
  {
    key: 'malaysia',
    name: '马来西亚',
    nameEn: 'Malaysia',
    aliases: ['马来西亚一队', '马来西亚二队'],
    oldKeys: ['malaysia-yi-team', 'malaysia-second-team'],
  },
  {
    key: 'new-york',
    name: '纽约',
    nameEn: 'New York',
    aliases: ['纽约2'],
    oldKeys: ['new-york-2'],
  },
  {
    key: 'russia',
    name: '俄罗斯',
    nameEn: 'Russia',
    aliases: ['俄罗斯一队'],
    oldKeys: ['russia-yi-team'],
  },
  {
    key: 'shaanxi',
    name: '陕西',
    nameEn: 'Shaanxi',
    aliases: ['陕西省社会体育运动发展中心'],
    oldKeys: ['shaanxi-sports-development-centre'],
  },
  {
    key: 'shandong',
    name: '山东',
    nameEn: 'Shandong',
    aliases: ['山东省棋牌运动管理中心'],
    oldKeys: ['shandong-board-games-centre'],
  },
  {
    key: 'shenzhen',
    name: '深圳',
    nameEn: 'Shenzhen',
    aliases: ['深圳市群众体育促进中心'],
    oldKeys: ['shenzhen-mass-sports-promotion-centre'],
  },
  {
    key: 'singapore',
    name: '新加坡',
    nameEn: 'Singapore',
    aliases: ['新加坡一队'],
    oldKeys: ['singapore-yi-team'],
  },
  {
    key: 'zhejiang',
    name: '浙江',
    nameEn: 'Zhejiang',
    aliases: ['浙江省智力运动管理中心'],
    oldKeys: ['zhejiang-mind-sports-centre'],
  },
];

// Taiwan is one team whatever a source calls its federation (#605): 台湾
// ("Taiwan"), 中华台北 and 中国台北 ("Chinese Taipei"), 台北. Its Chinese name is
// the locale's: 台灣 in traditional, 中华台北 (the sports name both sides use) in
// simplified.
const TAIWAN_FEDERATION = /台湾|台灣|臺灣|台北|臺北/;
const TAIWAN_KEY = 'taiwan';

const BY_NAME: ReadonlyMap<string, TeamAlias> = new Map(
  PLAYER_TEAM_ALIASES.flatMap((team) =>
    [team.name, ...team.aliases].map((name): [string, TeamAlias] => [name, team]),
  ),
);

const BY_KEY: ReadonlyMap<string, TeamAlias> = new Map(
  PLAYER_TEAM_ALIASES.flatMap((team) =>
    [team.key, ...team.oldKeys].map((key): [string, TeamAlias] => [key, team]),
  ),
);

/** Where a merged team's old page key now lives, or null when the key was
 *  never merged into another. */
export function renamedPlayerTeamKey(key: string): string | null {
  if (key === 'chinese-taipei') return TAIWAN_KEY;
  const team = BY_KEY.get(key);
  return team && team.key !== key ? team.key : null;
}

/** The team a player's latest federation puts them on, or null with none.
 *  The locale only picks Taiwan's Chinese name. */
export function playerTeamOf(
  player: { federation: string | null; federationEn: string | null },
  locale?: string,
): PlayerTeamName | null {
  if (!player.federation) return null;
  if (TAIWAN_FEDERATION.test(player.federation)) {
    return {
      key: TAIWAN_KEY,
      name: locale === 'zh-Hans' ? '中华台北' : '台灣',
      nameEn: 'Taiwan',
    };
  }
  const slug = (player.federationEn ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  // By key too: a new Chinese spelling whose English lands on a merged key
  // must join that team, since its own URL redirects there.
  const merged = BY_NAME.get(player.federation) ?? BY_KEY.get(slug);
  if (merged) return { key: merged.key, name: merged.name, nameEn: merged.nameEn };
  return { key: slug || player.federation, name: player.federation, nameEn: player.federationEn };
}
