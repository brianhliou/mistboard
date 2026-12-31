// The forum's @handle tag, read one way on both sides: the web client links a
// tag to the player's profile, and the server tells the tagged player.

export type ForumTextPart = { kind: 'text' | 'url'; text: string };

const URL_PATTERN = /\bhttps?:\/\/[^\s<>"']+/gi;
const MENTION_PATTERN = /@([a-zA-Z0-9_-]{1,40})(?![\w-])/g;
// A tag never follows one of these: an email address, a path or a longer word
// stays text. Tested on its own because Safari before 16.4 has no lookbehind.
const NOT_AFTER = /[\w@/.]/;

export function isForumQuoteLine(line: string): boolean {
  return line.startsWith('>');
}

/** Prose and bare URLs, in order. An @ inside a URL is part of the URL. */
export function forumTextParts(text: string): ForumTextPart[] {
  const parts: ForumTextPart[] = [];
  let cursor = 0;
  for (const match of text.matchAll(URL_PATTERN)) {
    const start = match.index;
    if (start > cursor) parts.push({ kind: 'text', text: text.slice(cursor, start) });
    parts.push({ kind: 'url', text: match[0] });
    cursor = start + match[0].length;
  }
  if (cursor < text.length) parts.push({ kind: 'text', text: text.slice(cursor) });
  return parts;
}

/** Every @handle in a run of prose: match[1] is the handle, index the @. */
export function mentionMatches(text: string): RegExpExecArray[] {
  return Array.from(text.matchAll(MENTION_PATTERN)).filter(
    ({ index }) => index === 0 || !NOT_AFTER.test(text.charAt(index - 1)),
  );
}

/**
 * The handles a post tags, lower-cased, each once, in reading order. Quoted
 * lines are someone else's words, so a tag inside one is not a new tag.
 */
export function forumMentionedHandles(bodyText: string): string[] {
  const own = bodyText
    .split(/\r?\n/)
    .filter((line) => !isForumQuoteLine(line))
    .join('\n');
  const handles = forumTextParts(own)
    .filter((part) => part.kind === 'text')
    .flatMap((part) => mentionMatches(part.text).map((match) => match[1]!.toLowerCase()));
  return [...new Set(handles)];
}
