// The interactive widgets an article can carry (move replays, steppers, live
// boards, game sets). articles.ts loads this module only when a page has one,
// so a page of text and static diagrams does not fetch the replay code (#1352).
import { mountLiveBoards, mountSteppedBoards } from '@mistboard/board-render/interactive';
import { mountLazyStepGameSet } from './article-game-set.js';
import type { ArticleLang } from './article-i18n.js';
import type {
  AtomicXiangqiReplayBlock,
  BanqiReplayBlock,
  ChessReplayBlock,
  CrazyhouseXiangqiReplayBlock,
  DuckXiangqiReplayBlock,
  FortressXiangqiReplayBlock,
  HordeXiangqiReplayBlock,
  InteractiveBlock,
  JieqiReplayBlock,
  JungleFlipReplayBlock,
  JungleReplayBlock,
  LiveBoardsBlock,
  StepGameSetBlock,
  XiangqiReplayBlock,
} from './articles/types.js';
import { mountAtomicXiangqiReplay } from './atomic-xiangqi-replay.js';
import { mountBanqiReplay } from './banqi-replay.js';
import { mountChessReplay } from './chess-replay.js';
import { mountCrazyhouseXiangqiReplay } from './crazyhouse-xiangqi-replay.js';
import { mountDuckXiangqiReplay } from './duck-xiangqi-replay.js';
import { mountFortressXiangqiReplay } from './fortress-xiangqi-replay.js';
import { mountHordeXiangqiReplay } from './horde-xiangqi-replay.js';
import { mountJieqiReplay } from './jieqi-replay.js';
import { mountJungleFlipReplay } from './jungle-flip-replay.js';
import { mountJungleReplay } from './jungle-replay.js';
import { mountXiangqiReplay } from './xiangqi-replay.js';

export type ArticleWidgetBlock =
  | InteractiveBlock
  | LiveBoardsBlock
  | XiangqiReplayBlock
  | ChessReplayBlock
  | FortressXiangqiReplayBlock
  | CrazyhouseXiangqiReplayBlock
  | DuckXiangqiReplayBlock
  | HordeXiangqiReplayBlock
  | AtomicXiangqiReplayBlock
  | JieqiReplayBlock
  | BanqiReplayBlock
  | JungleReplayBlock
  | JungleFlipReplayBlock
  | StepGameSetBlock;

export interface ArticleWidgetController {
  destroy(): void;
}

/** Mounts one widget into its figure's target; null for a kind it does not know. */
export function mountArticleWidget(
  target: HTMLElement,
  block: ArticleWidgetBlock,
  lang?: ArticleLang,
): ArticleWidgetController | null {
  switch (block.kind) {
    case 'interactive':
      return block.widget === 'stepper' ? mountSteppedBoards(target, block.spec) : null;
    case 'live-boards':
      return mountLiveBoards(target, block.spec);
    case 'xq-replay':
      return mountXiangqiReplay(target, block.spec, { lang });
    case 'fortress-xiangqi-replay':
      return mountFortressXiangqiReplay(target, block.spec, { lang });
    case 'crazyhouse-xiangqi-replay':
      return mountCrazyhouseXiangqiReplay(target, block.spec, { lang });
    case 'duck-xiangqi-replay':
      return mountDuckXiangqiReplay(target, block.spec, { lang });
    case 'horde-xiangqi-replay':
      return mountHordeXiangqiReplay(target, block.spec, { lang });
    case 'step-game-set':
      return mountLazyStepGameSet(target, block.load, {
        lang,
        strings: block.strings,
        title: block.title,
      });
    case 'atomic-xiangqi-replay':
      return mountAtomicXiangqiReplay(target, block.spec, { lang });
    case 'chess-replay':
      return mountChessReplay(target, block.spec, { lang });
    case 'jieqi-replay':
      return mountJieqiReplay(target, block.spec, { lang });
    case 'banqi-replay':
      return mountBanqiReplay(target, block.spec, { lang });
    case 'jungle-replay':
      return mountJungleReplay(target, block.spec, { lang });
    case 'jungle-flip-replay':
      return mountJungleFlipReplay(target, block.spec, { lang });
    default:
      return null;
  }
}
