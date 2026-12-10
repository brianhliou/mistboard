import { CHAT_ROOM_LOBBY } from './persistence-chat.js';
import { getPool } from './persistence-db.js';

// Durable machine translations of forum text and chat lines (130, 189, 227). Reads use text/plan
// hash and locale and return the row's prompt version; model is provenance
// only. Whether an old prompt's row is still servable is decided by the
// caller against the glossary (forum-translation.ts, `translationIsStale`).

export type ForumTranslationLocale = 'en' | 'zh-Hans' | 'zh-Hant';
export type ForumTranslationSourceKind = 'topic' | 'post' | 'chat';

export type ForumTranslationSource = {
  kind: ForumTranslationSourceKind;
  id: string;
  text: string;
};

export type StoredForumTranslation = {
  translatedText: string;
  createdAt: Date;
  // NULL on rows written before migration 189.
  promptVersion: string | null;
};

const SOURCE_TEXT_SQL: Record<ForumTranslationSourceKind, string> = {
  topic: `SELECT title AS text FROM forum_topics WHERE id = $1 AND hidden_at IS NULL`,
  post: `SELECT p.body_text AS text
         FROM forum_posts p
         JOIN forum_topics t ON t.id = p.topic_id
         WHERE p.id = $1 AND p.hidden_at IS NULL AND t.hidden_at IS NULL`,
  // Lobby only: game, study and player rooms have no Translate control, and a
  // player room is private to its two seats.
  chat: `SELECT body_text AS text FROM chat_lines
         WHERE id = $1 AND room = '${CHAT_ROOM_LOBBY}' AND hidden_at IS NULL`,
};

// The visible source text for a topic title, post body or lobby chat line.
// Hidden rows return null exactly as the public reads do, so the translate
// endpoints cannot be used to read moderated text back out.
export async function getForumTranslationSource(
  kind: ForumTranslationSourceKind,
  id: string,
): Promise<ForumTranslationSource | null> {
  const { rows } = await getPool().query<{ text: string }>(SOURCE_TEXT_SQL[kind], [id]);
  const row = rows[0];
  if (!row) return null;
  return { kind, id, text: row.text };
}

export async function getForumTranslation(key: {
  contentHash: string;
  targetLocale: ForumTranslationLocale;
  promptVersion: string;
}): Promise<StoredForumTranslation | null> {
  const { rows } = await getPool().query<{
    translated_text: string;
    created_at: Date;
    prompt_version: string | null;
  }>(
    `SELECT translated_text, created_at, prompt_version
     FROM forum_translations
     WHERE content_hash = $1 AND target_locale = $2
     ORDER BY (prompt_version IS NOT DISTINCT FROM $3) DESC, created_at DESC, model
     LIMIT 1`,
    [key.contentHash, key.targetLocale, key.promptVersion],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    translatedText: row.translated_text,
    createdAt: row.created_at,
    promptVersion: row.prompt_version,
  };
}

export type ListedForumTranslation = {
  translatedText: string;
  promptVersion: string | null;
};

// Batch read for list surfaces: every stored translation of any of `contentHashes`
// into `targetLocale`. Prefer the current prompt, then newest, whatever model
// wrote it. A prompt/model bump never hides a row here; the caller drops the
// ones a glossary rule has made stale.
export async function listForumTranslations(input: {
  contentHashes: readonly string[];
  targetLocale: ForumTranslationLocale;
  promptVersion: string;
}): Promise<Map<string, ListedForumTranslation>> {
  const found = new Map<string, ListedForumTranslation>();
  if (input.contentHashes.length === 0) return found;
  const { rows } = await getPool().query<{
    content_hash: string;
    translated_text: string;
    prompt_version: string | null;
  }>(
    `SELECT DISTINCT ON (content_hash) content_hash, translated_text, prompt_version
     FROM forum_translations
     WHERE content_hash = ANY($1::text[]) AND target_locale = $2
     ORDER BY content_hash, (prompt_version IS NOT DISTINCT FROM $3) DESC, created_at DESC, model`,
    [Array.from(new Set(input.contentHashes)), input.targetLocale, input.promptVersion],
  );
  for (const row of rows) {
    found.set(row.content_hash, {
      translatedText: row.translated_text,
      promptVersion: row.prompt_version,
    });
  }
  return found;
}

// Two concurrent misses for the same key may both reach here; the first write
// wins and the second is a no-op, which is fine because both translated the
// same text with the same model. A write from a different prompt replaces the
// stored text: the service only writes over a row it judged stale. The source
// columns keep what first asked, and tokens add up, so the spend audit counts
// both model calls.
export async function putForumTranslation(input: {
  contentHash: string;
  targetLocale: ForumTranslationLocale;
  model: string;
  promptVersion: string;
  translatedText: string;
  source: { kind: ForumTranslationSourceKind; id: string };
  inputTokens: number;
  outputTokens: number;
}): Promise<void> {
  await getPool().query(
    `INSERT INTO forum_translations
       (content_hash, target_locale, model, translated_text, source_kind, source_id,
        input_tokens, output_tokens, prompt_version)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (content_hash, target_locale, model) DO UPDATE SET
       translated_text = EXCLUDED.translated_text,
       prompt_version = EXCLUDED.prompt_version,
       input_tokens = forum_translations.input_tokens + EXCLUDED.input_tokens,
       output_tokens = forum_translations.output_tokens + EXCLUDED.output_tokens,
       created_at = now()
     WHERE forum_translations.prompt_version IS DISTINCT FROM EXCLUDED.prompt_version`,
    [
      input.contentHash,
      input.targetLocale,
      input.model,
      input.translatedText,
      input.source.kind,
      input.source.id,
      input.inputTokens,
      input.outputTokens,
      input.promptVersion,
    ],
  );
}
