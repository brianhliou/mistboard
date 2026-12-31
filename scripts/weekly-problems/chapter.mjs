/**
 * One weekly problem as a guess-the-move chapter.
 *
 * The mainline is the printed solution; every other Black defence and its
 * answer is a variation, so an owner opening the chapter in review sees the
 * whole proof. The lesson player shows none of it: it plays the mainline and
 * lets the reader find Red's moves (apps/web/src/review/gamebook-play.ts).
 *
 * Text a signed-out reader sees before solving is the root comment, the hint
 * they ask for and the note after a wrong try. The explanation sits on the last
 * move.
 */

const ZH = ['zh-Hans', 'zh-Hant'];

/** `{ text, i18n }` (a tree comment) from a three-locale text. */
const comment = (text) => ({
  text: text.en,
  i18n: Object.fromEntries(ZH.map((locale) => [locale, text[locale]])),
});

const each = (build) => ({
  en: build('en'),
  'zh-Hans': build('zh-Hans'),
  'zh-Hant': build('zh-Hant'),
});

const NUMERALS = ['', '一', '两', '三'];
const zhMoves = (n, locale) => (locale === 'zh-Hant' && n === 2 ? '兩' : NUMERALS[n]);

/** The player prints "Red to play" above this, so it starts at the task. */
function promptText(problem) {
  const n = problem.mateIn;
  return each((locale) => {
    if (locale === 'en') return `Mate in ${n}. ${problem.fun.en}`;
    return `${zhMoves(n, locale)}${locale === 'zh-Hans' ? '步杀。' : '步殺。'}${problem.fun[locale]}`;
  });
}

function remainingText(left) {
  return each((locale) => {
    if (locale === 'en') return left === 1 ? 'Now mate in one.' : `Now mate in ${left}.`;
    const lead = locale === 'zh-Hans' ? '接下来' : '接下來';
    return `${lead}${zhMoves(left, locale)}${locale === 'zh-Hans' ? '步杀。' : '步殺。'}`;
  });
}

/** The reply to any wrong move: kind, true of every move but the right one. */
function wrongText(left) {
  return each((locale) => {
    if (locale === 'en') {
      return left === 1
        ? 'Good try, but that is not mate. Have another look.'
        : `Good try, but that does not force mate in ${left}. Have another look.`;
    }
    const simplified = locale === 'zh-Hans';
    if (left === 1)
      return simplified
        ? '想法不错，但这还不是杀棋。再看看。'
        : '想法不錯，但這還不是殺棋。再看看。';
    return simplified
      ? `想法不错，但这步棋不能保证${zhMoves(left, locale)}步成杀。再看看。`
      : `想法不錯，但這步棋不能保證${zhMoves(left, locale)}步成殺。再看看。`;
  });
}

function sourceText({ book }) {
  const dated = book.year ? ` (${book.year})` : '';
  const the = /Manual$/.test(book.name) ? 'the ' : '';
  return each((locale) => {
    if (locale === 'en') return `From ${the}${book.name}${dated}, no. ${book.number}.`;
    const title = locale === 'zh-Hans' ? book.originalSimplified : book.original;
    return `出自《${title}》第${book.number}局。`;
  });
}

function solvedText(problem) {
  const source = sourceText(problem);
  return each((locale) =>
    [problem.lesson.success[locale], source[locale]].join(locale === 'en' ? ' ' : ''),
  );
}

/** The lesson fields for a position where Red must move with `left` moves to go. */
function lessonFor(problem, left) {
  const hint = problem.lesson.hints[problem.mateIn - left];
  const deviation = wrongText(left);
  return {
    hint: hint.en,
    deviation: deviation.en,
    i18n: Object.fromEntries(
      ZH.map((locale) => [locale, { hint: hint[locale], deviation: deviation[locale] }]),
    ),
  };
}

export function buildTree(problem) {
  const solved = { comments: [comment(solvedText(problem))] };

  /** Black's replies, the printed one first. `onMain` marks the printed line. */
  function replies(defences, depth, onMain) {
    const printed = problem.solution[depth];
    const ordered = onMain
      ? [...defences].sort((a, b) => Number(b.reply === printed) - Number(a.reply === printed))
      : defences;
    return ordered.map((defence) => {
      const main = onMain && defence.reply === printed;
      const left = problem.mateIn - (depth + 1) / 2;
      return {
        uci: defence.reply,
        ...(main
          ? {
              annotations: {
                comments: [comment(remainingText(left))],
                gamebook: lessonFor(problem, left),
              },
            }
          : {}),
        children: answers(defence, depth + 1, main),
      };
    });
  }

  /** Red's answer, then any other move that also mates on the last move. */
  function answers(defence, depth, onMain) {
    const all = [defence.answer, ...(defence.alsoMates ?? [])];
    const printed = problem.solution[depth];
    if (onMain) all.sort((a, b) => Number(b === printed) - Number(a === printed));
    return all.map((uci) => ({
      uci,
      ...(onMain && !defence.next ? { annotations: solved } : {}),
      children:
        defence.next && uci === defence.answer ? replies(defence.next, depth + 1, onMain) : [],
    }));
  }

  return {
    version: 1,
    rootFen: problem.fen,
    root: {
      annotations: {
        comments: [comment(promptText(problem))],
        gamebook: lessonFor(problem, problem.mateIn),
      },
      children: [{ uci: problem.solution[0], children: replies(problem.defences, 1, true) }],
    },
  };
}

export function buildChapter(problem) {
  return {
    name: problem.title.en,
    i18n: Object.fromEntries(ZH.map((locale) => [locale, { name: problem.title[locale] }])),
    variant: 'xiangqi',
    orientation: 'red',
    root: buildTree(problem),
  };
}

/**
 * What a seed run has to do so the study holds the first `through` problems.
 * The study is public, so a problem is added in the week its email goes out and
 * never before. `existing` is the study's chapters in order, null for no study.
 */
export function planSeed(existing, problems, through) {
  if (!Number.isInteger(through) || through < 1 || through > problems.length) {
    throw new Error(`--through must be 1 to ${problems.length}`);
  }
  const have = existing ?? [];
  for (const [i, chapter] of have.entries()) {
    if (chapter.name !== problems[i]?.title.en) {
      throw new Error(`chapter ${i + 1} is "${chapter.name}", not "${problems[i]?.title.en}"`);
    }
  }
  return {
    create: existing === null,
    add: problems.slice(have.length, through),
    // A run that died half way leaves a chapter that shows its solution.
    hide: have.filter((chapter) => !chapter.gamebook).map((chapter) => chapter.id),
  };
}

export const STUDY = {
  slug: 'weekly-problems',
  name: 'Weekly problems',
  description:
    'Short mating problems from the classical xiangqi manuals, one a week. Red moves first in each, and only one first move works. Play your answer on the board: the solution stays hidden until you find it.',
  i18n: {
    'zh-Hans': {
      name: '每周一局',
      description:
        '选自古谱的短小杀局，每周一局。每局都是红先，第一着只有一种正解。请直接在棋盘上走出您的答案，解出之前不会显示着法。',
    },
    'zh-Hant': {
      name: '每週一局',
      description:
        '選自古譜的短小殺局，每週一局。每局都是紅先，第一著只有一種正解。請直接在棋盤上走出您的答案，解出之前不會顯示著法。',
    },
  },
};
