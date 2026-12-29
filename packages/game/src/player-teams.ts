// Which team a player's federation string puts them on (#458). A source prints
// one side under several names: the place in a cup (河北), the side in the
// league (河北队), the sports body in the team championship
// (河北省体育局棋牌运动中心). Each name used to be its own team page. The web
// pages and the server's crawler bodies, redirects and sitemap all read this
// one list. No DOM here.
//
// What merges: a name joins a team only when the relayed events show both are
// one side. The same player appears under both names in one year, and the two
// names never played each other. Such names are mostly a place's sports bureau,
// board games centre or chess academy. Every name below passed that check
// against all relayed events on 2026-12-27. Redirects are permanent, so a new
// name needs the same evidence first.
// What stays apart: two names that met in an event, whatever they look like. A
// federation can enter several sides: 德国一队 and 德国二队, 马来西亚一队 and
// 马来西亚二队, 纽约 and 纽约2 each met in 2026. A sponsored or private club
// (上海金外滩, 杭州环境集团, 浙江民泰银行, 广东东湖棋院, 龙江体彩) stays apart too,
// because it can sit beside the place's own side. A name without the evidence
// (安徽省棋院, 广州棋院队, 杭州市棋类协会) keeps its own page.
//
// Event rows keep the name the source printed; only the team is merged.

import { hasOwnKey } from './js-compat.js';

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
    key: 'east-malaysia',
    name: '东马来西亚',
    nameEn: 'East Malaysia',
    aliases: ['东马'],
    oldKeys: ['east-malaysia-laixiya'],
  },
  {
    key: 'guangdong',
    name: '广东',
    nameEn: 'Guangdong',
    aliases: ['广东省象棋协会', '广东省二沙体育训练中心'],
    oldKeys: ['guangdong-xiangqi-association', 'guangdong-ersha-sports-training-centre'],
  },
  {
    key: 'hangzhou',
    name: '杭州',
    nameEn: 'Hangzhou',
    aliases: ['杭州市智力运动队'],
    oldKeys: ['hangzhou-mind-sports-team'],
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
    aliases: ['湖北省体育局棋牌运动管理中心'],
    oldKeys: ['hubei-sports-bureau-board-games-centre'],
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
    key: 'russia',
    name: '俄罗斯',
    nameEn: 'Russia',
    aliases: ['俄罗斯一队'],
    oldKeys: ['russia-yi-team'],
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

// Pages whose English name was corrected on 2026-12-29 (一队 read as "Yi Team").
// Germany's went with it: its players' latest event names the country.
const RENAMED_TEAM_KEYS: Readonly<Record<string, string>> = {
  'germany-yi-team': 'germany',
  'malaysia-yi-team': 'malaysia-first-team',
};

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
  if (hasOwnKey(RENAMED_TEAM_KEYS, key)) return RENAMED_TEAM_KEYS[key]!;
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
