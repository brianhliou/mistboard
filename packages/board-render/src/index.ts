export type { ArticleOgPosition } from './article-positions.js';
export {
  ARTICLE_OG_POSITIONS,
  CONE_QUEEN_BOARD,
  DISCOVERY_BOARD,
  SERVER_FOG_TRIPTYCH,
} from './article-positions.js';
export { BOARD_CORNER_RATIO, boardCornerRadius } from './board-metrics.js';
export type { PieceOnBoard } from './board-svg.js';
export { fogPatternDefs, renderBoardSvg } from './board-svg.js';
export type {
  ChineseCheckersBoardOptions,
  ChineseCheckersClientRect,
  ChineseCheckersHoleLabels,
  ChineseCheckersPoint,
  ChineseCheckersRadii,
  ChineseCheckersViewBox,
} from './chinese-checkers-board.js';
export {
  CHINESE_CHECKERS_DEFAULT_LABELS,
  CHINESE_CHECKERS_PAGE_COLORS,
  CHINESE_CHECKERS_RADII,
  CHINESE_CHECKERS_SPACING,
  CHINESE_CHECKERS_VIEWBOX,
  chineseCheckersClientToBoard,
  chineseCheckersFlipFor,
  chineseCheckersHoleAt,
  chineseCheckersHoleCenter,
  chineseCheckersHoleFromClient,
  chineseCheckersRadii,
  chineseCheckersViewBox,
  renderChineseCheckersBoardSvg,
} from './chinese-checkers-board.js';
export type {
  ChineseCheckersBoardLook,
  ChineseCheckersMarbleStyle,
} from './chinese-checkers-board-looks.js';
export {
  CHINESE_CHECKERS_BOARD_LOOKS,
  CHINESE_CHECKERS_DEFAULT_BOARD_LOOK,
  CHINESE_CHECKERS_DEFAULT_MARBLE_STYLE,
  CHINESE_CHECKERS_MARBLE_STYLES,
  parseChineseCheckersBoardLook,
  parseChineseCheckersMarbleStyle,
} from './chinese-checkers-board-looks.js';
export type {
  ChineseCheckersInputContext,
  ChineseCheckersSelection,
  ChineseCheckersTapResult,
} from './chinese-checkers-input.js';
export {
  CHINESE_CHECKERS_NO_SELECTION,
  chineseCheckersInputContext,
  chineseCheckersTap,
} from './chinese-checkers-input.js';
export {
  CHINESE_CHECKERS_ROW_FRACTION,
  CHINESE_CHECKERS_ROW_FRACTION_MAX,
  CHINESE_CHECKERS_ROW_FRACTION_MIN,
  chineseCheckersNeighbourScale,
  chineseCheckersRowFraction,
  parseChineseCheckersRowFraction,
  setChineseCheckersRowFraction,
} from './chinese-checkers-rows.js';
export type {
  ChineseCheckersStarDiagramOptions,
  ChineseCheckersStarMarble,
} from './chinese-checkers-star.js';
export {
  CHINESE_CHECKERS_EQUILATERAL_ROW_FRACTION,
  CHINESE_CHECKERS_STAR_SPEC,
  chineseCheckersStarHoleCenter,
  chineseCheckersStarOutline,
  chineseCheckersStarViewBox,
  renderChineseCheckersStarDiagramSvg,
} from './chinese-checkers-star.js';
export type { BoardSpec, CompositionOptions } from './composition.js';
export { renderBoardComposition } from './composition.js';
export type {
  FinalBoard,
  FinalBoardCell,
  FinalBoardHands,
  FinalBoardPlacement,
  FinalBoardPlacementVariant,
} from './final-board.js';
export {
  decodeFinalBoardRows,
  encodeFinalBoardRows,
  FINAL_BOARD_SHAPES,
  isFinalBoardPlacementVariant,
} from './final-board.js';
export { JUNGLE_GLYPH_PATHS } from './generated/jungle-glyph-paths.js';
export { XIANGQI_GLYPH_PATHS } from './generated/xiangqi-glyph-paths.js';
export type {
  GoBoardOptions,
  GoBoardView,
  GoForbiddenReason,
  GoPointInfo,
} from './go-board.js';
export {
  GO_BOARD_CSS,
  GO_CELL,
  goBoardGeometry,
  goPointLabel,
  goPointSpacingPx,
  renderGoBoardSvg,
} from './go-board.js';
export type {
  GoInputContext,
  GoInputEffect,
  GoInputEvent,
  GoInputMode,
  GoInputState,
  GoInputStep,
} from './go-input.js';
export {
  classifyGoRepetition,
  createGoInputState,
  GO_CONFIRM_SPACING_PX,
  goConfirmDefault,
  goGroupAt,
  goInputStep,
  goPointFromClient,
  toggleGoDeadGroup,
} from './go-input.js';
export type {
  GridArrowRef,
  GridBoardDescriptor,
  GridBoardLayers,
  GridCellRef,
  GridGeometry,
  GridPalette,
  GridStrip,
  GridTargetRef,
} from './grid-board.js';
export { createGridGeometry, GRID_INTERACTION_COLORS, renderGridBoardSvg } from './grid-board.js';
export type { IntersectionGeometry } from './intersection-board.js';
export {
  clientToViewBox,
  createIntersectionGeometry,
  intersectionGridLineSvg,
  intersectionPointAt,
  intersectionStarPoints,
} from './intersection-board.js';
export type { CompositionLayout } from './layouts.js';
export { boardsInLayout, layoutPlacements } from './layouts.js';
export { PIECE_SVGS } from './pieces.js';
export {
  boardToPieces,
  fogSquaresFromVisible,
  piecesToBoard,
} from './positions.js';
export type { BoardPalette, FogStyle } from './tokens.js';
export {
  BROWN_PALETTE,
  DARK_SQUARE,
  FOG_FILL,
  FOG_OPACITY,
  LIGHT_SQUARE,
} from './tokens.js';
export type {
  ChampionRecord,
  ChampionTimelineOptions,
  ChampionTimelinePalette,
} from './xiangqi-champion-timeline.js';
export {
  CHAMPIONS,
  CHART_LAYOUT,
  championTableRows,
  EDITION_GAPS,
  EDITIONS,
  editionGapSentence,
  FIRST_YEAR,
  LAST_YEAR,
  xiangqiChampionTimelineSvg,
} from './xiangqi-champion-timeline.js';
export type {
  XiangqiOgBoardOptions,
  XiangqiOgPiece,
  XiangqiOgRole,
} from './xiangqi-og-board.js';
export { renderXiangqiOgBoardSvg } from './xiangqi-og-board.js';
export {
  sanctionedWorldChampions,
  WORLD_CHAMPIONS,
  WORLD_EDITION_GAPS,
  WORLD_EDITIONS,
  worldChampionTableRows,
  worldTitleCount,
  xiangqiWorldTitleTimelineSvg,
} from './xiangqi-world-title.js';
