// Thin barrel for the articles content modules. The articles array, schema
// types, and snapshot artifacts were split out of this file into
// ./articles/{types,diagrams,content/*}; this barrel preserves the exact public
// export surface so no other file needs to change.

export * from './articles/types.js';
export {
  withXiangqiBoardArt,
  withXiangqiBoardLayout,
  withXiangqiPieceSet,
} from './articles/diagrams.js';

import type { Article } from './articles/types.js';
import { SERVER_FOG_SNAPSHOT_JSON_TEXT } from './articles/diagrams.js';
import { fanfanqiArticle } from './articles/content/fanfanqi.js';
import { banqiArticle } from './articles/content/banqi.js';
import { threeKingdomsBanqiArticle } from './articles/content/three-kingdoms-banqi.js';
import { banqiStatisticsArticle } from './articles/content/banqi-statistics.js';
import { banqiEngineArticle } from './articles/content/banqi-engine.js';
import { banqiLuckArticle } from './articles/content/banqi-luck.js';
import { banqiChariotEndgameArticle } from './articles/content/banqi-chariot-endgame.js';
import { banqiPerpetualChaseArticle } from './articles/content/banqi-perpetual-chase.js';
import { setUpYourBoardArticle } from './articles/content/set-up-your-board.js';
import { chessArticle } from './articles/content/chess.js';
import { choiCoTuongVoiMayArticle } from './articles/content/choi-co-tuong-voi-may.js';
import { xadrezChinesContraOComputadorArticle } from './articles/content/xadrez-chines-contra-o-computador.js';
import { coUpArticle } from './articles/content/co-up.js';
import { luatCoUpArticle } from './articles/content/luat-co-up.js';
import { jieqiPlatformArticle } from './articles/content/jieqi-platform.js';
import { pikafishArticle } from './articles/content/pikafish.js';
import { xiangqiOnlineArticle } from './articles/content/xiangqi-online.js';
import { abJchessVsJqeArticle } from './articles/content/ab-jchess-vs-jqe.js';
import { rapfiVsKatagomoArticle } from './articles/content/rapfi-vs-katagomo.js';
import { abJchessArticle } from './articles/content/ab-jchess.js';
import { jqeArticle } from './articles/content/jqe.js';
import { pikafishRevealBugArticle } from './articles/content/pikafish-reveal-bug.js';
import { xiangqiNnueTrainingArticle } from './articles/content/xiangqi-nnue-training.js';
import { chariotCannonRepetitionKeyArticle } from './articles/content/chariot-cannon-repetition-key.js';
import { xiangqiPerpetualCheckAndChaseArticle } from './articles/content/xiangqi-perpetual-check-and-chase.js';
import { flipJungleSkillCeilingArticle } from './articles/content/flip-jungle-skill-ceiling.js';
import { katagoJungleArticle } from './articles/content/katago-jungle.js';
import { duckXiangqiGameTreeArticle } from './articles/content/duck-xiangqi-game-tree.js';
import { solverAuditArticle } from './articles/content/solver-audit.js';
import { jieqiBotWinsArticle } from './articles/content/jieqi-bot-wins.js';
import { jieqiPuzzleSearchArticle } from './articles/content/jieqi-puzzle-search.js';
import { oneOpponentFourVariantsArticle } from './articles/content/one-opponent-four-variants.js';
import { oneThousandGamesArticle } from './articles/content/one-thousand-games.js';
import { tenThousandGamesArticle } from './articles/content/ten-thousand-games.js';
import { unstyledFirstPaintArticle } from './articles/content/unstyled-first-paint.js';
import { mistyMemoryArticle } from './articles/content/misty-memory.js';
import { darkChessArticle } from './articles/content/dark-chess.js';
import { darkChessConceptsArticle } from './articles/content/fog-chess-concepts.js';
import { fogOpeningsArticle } from './articles/content/fog-openings.js';
import { fogFutureArticle } from './articles/content/fog-future.js';
import { enPassantUnderFogArticle } from './articles/content/en-passant-under-fog.js';
import { mostPlayedMoveArticle } from './articles/content/most-played-move.js';
import { chess960StartingPositionsArticle } from './articles/content/chess960-starting-positions.js';
import { lichessAnalysisAccuracyArticle } from './articles/content/lichess-analysis-accuracy.js';
import { jieqiOpeningsArticle } from './articles/content/jieqi-openings.js';
import { khaiCuocCoUpArticle } from './articles/content/khai-cuoc-co-up.js';
import { darkXiangqiArticle } from './articles/content/dark-xiangqi.js';
import { antiXiangqiArticle } from './articles/content/anti-xiangqi.js';
import { benedictXiangqiArticle } from './articles/content/benedict-xiangqi.js';
import { hordeXiangqiArticle } from './articles/content/horde-xiangqi.js';
import { atomicXiangqiArticle } from './articles/content/atomic-xiangqi.js';
import { atomicXiangqiBuildArticle } from './articles/content/atomic-xiangqi-build.js';
import { crazyhouseXiangqiArticle } from './articles/content/crazyhouse-xiangqi.js';
import { gomokuArticle } from './articles/content/gomoku.js';
import { chineseCheckersArticle } from './articles/content/chinese-checkers.js';
import { goArticle } from './articles/content/go.js';
import { duckXiangqiStrategyArticle } from './articles/content/duck-xiangqi-strategy.js';
import { duckXiangqiArticle } from './articles/content/duck-xiangqi.js';
import { fortressXiangqiArticle } from './articles/content/fortress-xiangqi.js';
import { jieqiArticle } from './articles/content/jieqi.js';
import { jungleArticle } from './articles/content/jungle.js';
import { jungleFlipArticle } from './articles/content/jungle-flip.js';
import { douShouQiEngineArticle } from './articles/content/dou-shou-qi-engine.js';
import { jungleDrawArticle } from './articles/content/jungle-draw.js';
import { jungleDenTermArticle } from './articles/content/jungle-den-term.js';
import { mahjongArticle } from './articles/content/mahjong.js';
import { xiangqiMahjong32Article } from './articles/content/xiangqi-mahjong-32.js';
import { puzzleMiningArticle } from './articles/content/puzzle-mining.js';
import { puzzleTwoAnswersArticle } from './articles/content/puzzles-with-more-than-one-solution.js';
import { mistyArticle } from './articles/content/misty.js';
import { riverbankCannonArticle } from './articles/content/riverbank-cannon.js';
import { titledPlayersArticle } from './articles/content/titled-players.js';
import { serverEnforcedFogArticle } from './articles/content/server-enforced-fog.js';
import { shogi4Article } from './articles/content/shogi4.js';
import { xiangqiChampionsArticle } from './articles/content/xiangqi-champions.js';
import { xiangqiMatchFixingArticle } from './articles/content/xiangqi-match-fixing.js';
import { xiangqiWorldChampionshipArticle } from './articles/content/xiangqi-world-championship.js';
import { xiangqiArticle } from './articles/content/xiangqi.js';
import { luatCoTuongArticle } from './articles/content/luat-co-tuong.js';
import { regrasDoXadrezChinesArticle } from './articles/content/regras-do-xadrez-chines.js';
import { xiangqiEndgamesArticle } from './articles/content/xiangqi-endgames.js';
import { tanCuocCoTuongArticle } from './articles/content/tan-cuoc-co-tuong.js';
import { helpmatesInXiangqiArticle } from './articles/content/helpmates-in-xiangqi.js';
import { shortestStalemateXiangqiArticle } from './articles/content/shortest-stalemate-xiangqi.js';
import { generalBlunderChallengeArticle } from './articles/content/general-blunder-challenge.js';
import { longestForcedMatesXiangqiArticle } from './articles/content/longest-forced-mates-xiangqi.js';
import { mengFanruiArticle } from './articles/content/meng-fanrui.js';
import { mengFanrui2026NationalTitleArticle } from './articles/content/meng-fanrui-2026-national-title.js';
import { taiwanXiangqiChampionship2026Article } from './articles/content/taiwan-xiangqi-championship-2026.js';
import { manhPhonDueCoTuongArticle } from './articles/content/manh-phon-due-co-tuong.js';
import { yinShengArticle } from './articles/content/yin-sheng.js';
import { caoYanleiArticle } from './articles/content/cao-yanlei.js';
import { laiLyHuynhArticle } from './articles/content/lai-ly-huynh.js';
import { laiLyHuynhCoTuongArticle } from './articles/content/lai-ly-huynh-co-tuong.js';
import { tonyFungGaZenArticle } from './articles/content/tony-fung-ga-zen.js';
import { fortressAndAtomicXiangqiOnHoldArticle } from './articles/content/fortress-and-atomic-xiangqi-on-hold.js';
import { zuoWenjingArticle } from './articles/content/zuo-wenjing.js';
import { tangDanArticle } from './articles/content/tang-dan.js';
import articleSnapshotFog from './article-snapshot-fog.json' with { type: 'json' };

export const articles: Article[] = [
  taiwanXiangqiChampionship2026Article,
  mengFanrui2026NationalTitleArticle,
  mengFanruiArticle,
  manhPhonDueCoTuongArticle,
  oneOpponentFourVariantsArticle,
  fogFutureArticle,
  tangDanArticle,
  shortestStalemateXiangqiArticle,
  generalBlunderChallengeArticle,
  helpmatesInXiangqiArticle,
  fortressAndAtomicXiangqiOnHoldArticle,
  jieqiPuzzleSearchArticle,
  longestForcedMatesXiangqiArticle,
  xiangqiEndgamesArticle,
  tanCuocCoTuongArticle,
  duckXiangqiGameTreeArticle,
  chariotCannonRepetitionKeyArticle,
  xiangqiPerpetualCheckAndChaseArticle,
  solverAuditArticle,
  pikafishRevealBugArticle,
  xiangqiNnueTrainingArticle,
  katagoJungleArticle,
  rapfiVsKatagomoArticle,
  abJchessVsJqeArticle,
  jqeArticle,
  abJchessArticle,
  jieqiBotWinsArticle,
  oneThousandGamesArticle,
  tenThousandGamesArticle,
  unstyledFirstPaintArticle,
  mistyMemoryArticle,
  xiangqiOnlineArticle,
  pikafishArticle,
  choiCoTuongVoiMayArticle,
  xadrezChinesContraOComputadorArticle,
  jieqiPlatformArticle,
  coUpArticle,
  luatCoUpArticle,
  mistyArticle,
  chessArticle,
  darkChessArticle,
  darkChessConceptsArticle,
  fogOpeningsArticle,
  enPassantUnderFogArticle,
  mostPlayedMoveArticle,
  chess960StartingPositionsArticle,
  lichessAnalysisAccuracyArticle,
  jieqiOpeningsArticle,
  khaiCuocCoUpArticle,
  xiangqiArticle,
  luatCoTuongArticle,
  regrasDoXadrezChinesArticle,
  xiangqiChampionsArticle,
  yinShengArticle,
  caoYanleiArticle,
  laiLyHuynhArticle,
  laiLyHuynhCoTuongArticle,
  tonyFungGaZenArticle,
  zuoWenjingArticle,
  xiangqiMatchFixingArticle,
  xiangqiWorldChampionshipArticle,
  darkXiangqiArticle,
  fortressXiangqiArticle,
  duckXiangqiArticle,
  duckXiangqiStrategyArticle,
  atomicXiangqiArticle,
  atomicXiangqiBuildArticle,
  crazyhouseXiangqiArticle,
  goArticle,
  gomokuArticle,
  antiXiangqiArticle,
  benedictXiangqiArticle,
  hordeXiangqiArticle,
  serverEnforcedFogArticle,
  shogi4Article,
  jieqiArticle,
  jungleArticle,
  jungleFlipArticle,
  chineseCheckersArticle,
  mahjongArticle,
  xiangqiMahjong32Article,
  banqiArticle,
  fanfanqiArticle,
  threeKingdomsBanqiArticle,
  banqiStatisticsArticle,
  banqiEngineArticle,
  douShouQiEngineArticle,
  jungleDenTermArticle,
  jungleDrawArticle,
  banqiLuckArticle,
  banqiPerpetualChaseArticle,
  banqiChariotEndgameArticle,
  setUpYourBoardArticle,
  flipJungleSkillCeilingArticle,
  puzzleMiningArticle,
  puzzleTwoAnswersArticle,
  riverbankCannonArticle,
  titledPlayersArticle,
];

const ARTICLE_SLUG_ALIASES: Record<string, string> = {
  'dark-chess-concepts': 'fog-chess-concepts',
  'flip-xiangqi': 'banqi',
  'dark-chess': 'fog-chess',
  'dark-xiangqi': 'fog-xiangqi',
  'reveal-xiangqi': 'jieqi',
  'duck-xiangqi-build': 'duck-xiangqi-strategy',
};

export function findArticle(slug: string): Article | undefined {
  const canonicalSlug = ARTICLE_SLUG_ALIASES[slug] ?? slug;
  return articles.find((a) => a.slug === canonicalSlug);
}

// Real WebSocket snapshot frame captured from a live PvP dark-chess room
// via apps/server/scripts/capture-snapshot.mjs and anonymized. Embedded as
// a verbatim artifact for the server-enforced-fog article. Re-run the
// capture script after wire-format changes.
export const SERVER_FOG_SNAPSHOT_ARTIFACT = articleSnapshotFog as unknown as Record<string, unknown>;
export const SERVER_FOG_SNAPSHOT_JSON = SERVER_FOG_SNAPSHOT_JSON_TEXT;
