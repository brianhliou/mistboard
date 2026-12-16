// The <title> and description of a public puzzle page (#1440). Every puzzle
// served one title per goal ("Xiangqi puzzle: Black mates in 2"), so 4,421
// pages shared about a dozen titles and Bing flagged them as duplicates.
//
// What may go in: what the puzzle page shows a solver before the first move.
// The short code ("Puzzle #bMpKA", the site's own handle for a puzzle, unique
// across the corpus) makes every title distinct; the side to move, the goal
// and its length, the move of the source game the position comes from, that
// game's players, event and date, and the phase (opening, middlegame,
// endgame: read off the board) make the description say which puzzle it is.
//
// What stays out: the solution, the editorial title, the kill pattern
// (motifs) and the tactical themes (the queue shows those chips only after a
// solve, because they name the pattern), and the rating (the queue hides it
// until the puzzle is solved).

import { puzzleShortCode } from '@mistboard/game';
import { type BoardLocale, boardCopy } from './board-text-copy.js';
import { variantName } from './player-email.js';
import type { PuzzleDetailSourceFields } from './puzzle-setup-move.js';
import type { PublicPuzzle } from './routes/puzzles.js';
import { fitTitle } from './seo-title-fit.js';

export type PuzzlePageMeta = { title: string; description: string };

type Phase = 'middlegame' | 'endgame';

// Han characters and the full-width punctuation that travels with them.
const CJK = /[\p{Script=Han}　-〿＀-￯]/u;

function latin(text: string | undefined | null): string | undefined {
  const trimmed = text?.trim();
  return trimmed && !CJK.test(trimmed) ? trimmed : undefined;
}

/** "Huang Leilei (Shandong Board Games Centre)" -> "Huang Leilei": a meta line
 *  has room for the player, not the team. */
function bareEnglishName(name: string | undefined): string | undefined {
  return latin(name?.replace(/\s*\([^)]*\)\s*$/u, ''));
}

/** "山东省棋牌运动管理中心 黄蕾蕾" -> "黄蕾蕾": the archive writes the team
 *  first and the player last. A Latin name keeps all its words. */
function bareChineseName(name: string | undefined | null): string | undefined {
  const trimmed = name?.trim();
  if (!trimmed) return undefined;
  if (!CJK.test(trimmed)) return trimmed;
  return trimmed.split(/\s+/u).pop();
}

function phaseOf(puzzle: PublicPuzzle): Phase | null {
  const themes: readonly string[] = puzzle.themes;
  if (themes.includes('endgame')) return 'endgame';
  if (themes.includes('middlegame')) return 'middlegame';
  return null;
}

/** What the page knows of where the position comes from, in one shape. */
type Origin =
  | { kind: 'none' }
  | { kind: 'online'; move?: number; playedOn?: string }
  | {
      kind: 'game';
      move?: number;
      playedOn?: string;
      year?: number;
      red?: string;
      black?: string;
      event?: string;
    };

function originOf(source: PuzzleDetailSourceFields, locale: BoardLocale): Origin {
  const en = locale === 'en';
  if (source.credit) {
    const { credit } = source;
    return {
      kind: 'game',
      ...(credit.year !== undefined ? { year: credit.year } : {}),
      ...optional(
        'red',
        en ? bareEnglishName(credit.redEn ?? credit.red) : bareChineseName(credit.red),
      ),
      ...optional(
        'black',
        en ? bareEnglishName(credit.blackEn ?? credit.black) : bareChineseName(credit.black),
      ),
      ...optional(
        'event',
        en ? latin(credit.eventEn ?? credit.event) : credit.event.trim() || undefined,
      ),
    };
  }
  const game = source.sourceGame;
  if (!game) return { kind: 'none' };
  // `ply` plies were played before the puzzle position: ply 36 is move 19.
  const move =
    Number.isInteger(game.ply) && game.ply >= 0 ? Math.floor(game.ply / 2) + 1 : undefined;
  const playedOn = /^\d{4}-\d{2}-\d{2}$/.test(game.playedOn ?? '') ? game.playedOn : undefined;
  if (game.online) {
    return { kind: 'online', ...optional('move', move), ...optional('playedOn', playedOn) };
  }
  return {
    kind: 'game',
    ...optional('move', move),
    ...optional('playedOn', playedOn),
    ...optional(
      'red',
      en ? bareEnglishName(game.redNameEn ?? game.redName) : bareChineseName(game.redName),
    ),
    ...optional(
      'black',
      en ? bareEnglishName(game.blackNameEn ?? game.blackName) : bareChineseName(game.blackName),
    ),
    ...optional('event', en ? latin(game.eventEn ?? game.event) : game.event?.trim() || undefined),
  };
}

function optional<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: V };
}

// ── English ─────────────────────────────────────────────────────────────────

function englishMeta(
  puzzle: PublicPuzzle,
  origin: Origin,
  code: string,
  side: 'Red' | 'Black',
  moves: number,
): PuzzlePageMeta | null {
  const variant = variantName(puzzle.variant, 'en');
  // "Jungle Chess" leaves a Black winning-advantage title no room; the
  // description keeps the full name.
  const short = puzzle.variant === 'jungle' ? 'Jungle' : variant;
  let goal: string;
  let task: string;
  switch (puzzle.goal.type) {
    case 'checkmate':
      goal = `${side} mates in ${moves}`;
      task = `mate in ${moves}`;
      break;
    case 'win':
      goal = `${side} wins in ${moves}`;
      task = `win in ${moves}`;
      break;
    case 'winning-advantage':
      goal = `${side} finds a winning advantage`;
      task = 'find a winning advantage';
      break;
    default:
      return null;
  }
  const move = origin.kind !== 'none' ? origin.move : undefined;
  const title = fitTitle(goal, [
    ...(move !== undefined
      ? [(name: string) => `${short} puzzle #${code}: ${name} at move ${move} | Mistboard`]
      : []),
    (name: string) => `${short} puzzle #${code}: ${name} | Mistboard`,
  ]);

  let from = '';
  if (origin.kind === 'online') {
    from = `${move !== undefined ? `, from move ${move} of` : ', from'} an online game${origin.playedOn ? ` played ${origin.playedOn}` : ''}`;
  } else if (origin.kind === 'game') {
    const players = origin.red && origin.black ? `${origin.red} vs ${origin.black}` : null;
    const when = origin.playedOn ?? (origin.year !== undefined ? String(origin.year) : undefined);
    const game = players ?? 'a recorded game';
    const details = [origin.event, when].filter(Boolean).join(', ');
    from = `${move !== undefined ? `, from move ${move} of` : ', from'} ${game}${details ? ` (${details})` : ''}`;
  }
  const phase = phaseOf(puzzle);
  const description =
    `${side} to move and ${task}${from}. ` +
    `Mistboard puzzle #${code}, a ${phase ? `${phase} ` : ''}${variant} position: ` +
    'play your moves on the board and see each one judged as you go.';
  return { title, description };
}

// ── Chinese ─────────────────────────────────────────────────────────────────

const ZH = {
  'zh-Hans': {
    puzzle: '题目',
    mate: (n: number) => `请找出${n}步杀`,
    win: (n: number) => `请找出${n}步之内获胜的着法`,
    advantage: '请找出取得胜势的着法',
    move: (m: number) => `第${m}回合`,
    online: (date: string | undefined, move: string) =>
      `本题取自${date ? `${date}的` : ''}一盘网络对局${move}`,
    game: (
      players: string | null,
      event: string | undefined,
      when: string | undefined,
      move: string,
    ) =>
      `本题取自${event ?? ''}${players ? `${players}一局` : '一盘比赛对局'}${when ? `（${when}）` : ''}${move}`,
    vs: '对',
    phase: (label: string) => `属于${label}局面`,
    code: (variant: string, code: string) => `这是 Mistboard 上的${variant}题目 #${code}`,
    close:
      '在棋盘上走出你的着法，每一步都会立即判定对错；走错了可以重来，也可以查看提示和完整解答。解完这一题，还可以在题目页面接着练下一题。',
  },
  'zh-Hant': {
    puzzle: '題目',
    mate: (n: number) => `請找出${n}步殺`,
    win: (n: number) => `請找出${n}步之內獲勝的著法`,
    advantage: '請找出取得勝勢的著法',
    move: (m: number) => `第${m}回合`,
    online: (date: string | undefined, move: string) =>
      `本題取自${date ? `${date}的` : ''}一盤網路對局${move}`,
    game: (
      players: string | null,
      event: string | undefined,
      when: string | undefined,
      move: string,
    ) =>
      `本題取自${event ?? ''}${players ? `${players}一局` : '一盤比賽對局'}${when ? `（${when}）` : ''}${move}`,
    vs: '對',
    phase: (label: string) => `屬於${label}局面`,
    code: (variant: string, code: string) => `這是 Mistboard 上的${variant}題目 #${code}`,
    close:
      '在棋盤上走出你的著法，每一步都會立即判定對錯；走錯了可以重來，也可以查看提示和完整解答。解完這一題，還可以在題目頁面接著練下一題。',
  },
} as const;

/** 2019-11-02 -> 2019年11月2日 */
function chineseDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return `${y}年${m}月${d}日`;
}

function chineseMeta(
  puzzle: PublicPuzzle,
  origin: Origin,
  code: string,
  locale: 'zh-Hans' | 'zh-Hant',
  turn: 'red' | 'black',
  moves: number,
): PuzzlePageMeta | null {
  const copy = ZH[locale];
  const variant = variantName(puzzle.variant, locale);
  const side = boardCopy(locale, turn === 'red' ? 'replay.red' : 'replay.black');
  let goal: string;
  let task: string;
  switch (puzzle.goal.type) {
    case 'checkmate':
      goal = boardCopy(locale, 'puzzle.mateIn').replace('{count}', String(moves));
      task = copy.mate(moves);
      break;
    case 'win':
      goal = boardCopy(locale, 'puzzle.winIn').replace('{count}', String(moves));
      task = copy.win(moves);
      break;
    case 'winning-advantage':
      goal = boardCopy(locale, 'puzzle.tagName.winning');
      task = copy.advantage;
      break;
    default:
      return null;
  }
  const move = origin.kind !== 'none' ? origin.move : undefined;
  const title = fitTitle(`${side}${goal}`, [
    ...(move !== undefined
      ? [
          (name: string) =>
            `${variant}${copy.puzzle} #${code}：${name}，${copy.move(move)} | Mistboard`,
        ]
      : []),
    (name: string) => `${variant}${copy.puzzle} #${code}：${name} | Mistboard`,
  ]);

  const moveText = move !== undefined ? `的${copy.move(move)}` : '';
  let from: string | null = null;
  if (origin.kind === 'online') {
    from = copy.online(origin.playedOn ? chineseDate(origin.playedOn) : undefined, moveText);
  } else if (origin.kind === 'game') {
    const players = origin.red && origin.black ? `${origin.red}${copy.vs}${origin.black}` : null;
    const when = origin.playedOn
      ? chineseDate(origin.playedOn)
      : origin.year !== undefined
        ? `${origin.year}年`
        : undefined;
    from = copy.game(players, origin.event, when, moveText);
  }
  const phase = phaseOf(puzzle);
  const phaseText = phase ? copy.phase(boardCopy(locale, `puzzle.tagName.${phase}`)) : null;
  const about = [from, phaseText].filter(Boolean).join('，');
  const description =
    `${side}走棋，${task}。` +
    `${about ? `${about}。` : ''}` +
    `${copy.code(variant, code)}。${copy.close}`;
  return { title, description };
}

/** The page's title and description, or null for a puzzle whose goal or
 *  position the page cannot state (it is then served noindex). */
export function puzzlePageMeta(
  puzzle: PublicPuzzle,
  source: PuzzleDetailSourceFields,
  locale: BoardLocale,
): PuzzlePageMeta | null {
  if (puzzle.initial.status.type !== 'playing') return null;
  const turn = puzzle.initial.status.turn;
  if (turn !== 'red' && turn !== 'black') return null;
  // The solver already shows this count in its goal, before any moves are made.
  const moves = Math.ceil(puzzle.solution.length / 2);
  const code = puzzleShortCode(puzzle.id);
  const origin = originOf(source, locale);
  return locale === 'en'
    ? englishMeta(puzzle, origin, code, turn === 'red' ? 'Red' : 'Black', moves)
    : chineseMeta(puzzle, origin, code, locale, turn, moves);
}
