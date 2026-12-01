// The terminology rules of the forum translation prompt, as data.
//
// Each entry is one term pair (or a small group of them) with the line the
// prompt carries for it, the prompt version that introduced or last changed
// that line (`since`), and `match`: patterns over a post's source text that
// say the rule bears on that post. The cache is keyed on text alone, so a
// glossary change re-translates exactly the posts it touches: a stored row
// older than the newest `since` among the entries matching its source text is
// a miss (forum-translation.ts, `translationIsStale`); every other row keeps
// being served.
//
// Changing an entry: edit its rule, set `since` to the next prompt version,
// bump PROMPT_VERSION in forum-translation.ts, and keep `match` narrow. A
// pattern that hits most posts (an English word like "move") re-spends on
// most of the cache.

export type ForumTranslationGlossaryEntry = {
  // Stable name, for tests and logs.
  id: string;
  // Prompt version (the N of forum-translation-prompt-vN) that introduced or
  // last changed this rule.
  since: number;
  // The prompt line, sent for every target locale.
  rule: string;
  // Source-text patterns; any one hit means the rule applies to the post.
  match: readonly RegExp[];
};

export const FORUM_TRANSLATION_GLOSSARY: readonly ForumTranslationGlossaryEntry[] = [
  {
    id: 'pieces',
    since: 2,
    rule: 'Use standard xiangqi terminology in the target language: 车/chariot, 马/horse, 炮/cannon, 象 相/elephant, 士 仕/advisor, 将 帅/general, 兵 卒/soldier. In English a xiangqi piece is never a king, rook, knight or pawn.',
    match: [
      /[车車马馬炮砲象相士仕将將帅帥兵卒]/u,
      /\b(?:chariot|horse|cannon|elephant|advisor|general|soldier|king|rook|knight|pawn)s?\b/i,
    ],
  },
  {
    id: 'game-names',
    since: 2,
    rule: 'Game names are fixed and distinct, never one rendered as another: 揭棋/jieqi (pieces start face down on their usual points), 暗棋 or 翻棋/banqi (the half-board flipping game), 斗兽棋/Jungle, 鸭子象棋/Duck Xiangqi, 迷雾象棋/Fog Xiangqi, 象棋/xiangqi. Write the English name alone, with no gloss in parentheses. In Traditional Chinese use the traditional forms (鬥獸棋, 鴨子象棋, 迷霧象棋).',
    match: [/揭棋|暗棋|翻棋|斗兽棋|鬥獸棋|象棋/u, /\b(?:jieqi|banqi|jungle|xiangqi)\b/i],
  },
  {
    // 2026-11-29: "第七回合 i10-i9@h9 這步錯了" came out as "Round 7, ...".
    id: 'move-numbers',
    since: 3,
    rule: 'In xiangqi Chinese 回合 counts moves: 第N回合 is "move N" and 回合 is "move", never "round" (第七回合 is "move 7"). Translate "move N" back as 第N回合.',
    // Only the Chinese term: matching the English word "move" would
    // re-translate nearly every English post.
    match: [/回合/u],
  },
];

// The newest `since` among the entries whose patterns hit `text`, or 0 when
// none does. A stored translation older than this was written by a prompt
// that lacked a rule this text needs.
export function requiredGlossaryVersion(text: string): number {
  let required = 0;
  for (const entry of FORUM_TRANSLATION_GLOSSARY) {
    if (entry.since > required && entry.match.some((pattern) => pattern.test(text))) {
      required = entry.since;
    }
  }
  return required;
}
