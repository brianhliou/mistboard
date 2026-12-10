import type { ServerResponse } from 'node:http';
import { createAuthRateLimiter } from './../auth-rate-limit.js';
import {
  createAnthropicTranslationClient,
  createForumTranslationService,
  DEFAULT_BREAKER,
  DEFAULT_DAILY_MISS_CAP,
  type ForumTranslationResult,
  type ForumTranslationService,
  type TranslationLocale,
} from './../forum-translation.js';
import { logger } from './../obs.js';
import * as persistence from './../persistence.js';
import { writeJson } from './lib.js';

// The one translation service behind every Translate control (forum topics and
// posts, lobby chat lines). One instance, so the daily cap, the circuit breaker
// and in-flight merging are counted across surfaces, not once per surface.

// Cache MISSES per signed-in reader, whichever surface they tapped on. A hit is
// a DB read and is free to serve.
export const translationMissLimiterByAccount = createAuthRateLimiter(40, 60 * 60 * 1000);

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}

let forumTranslationService: ForumTranslationService | null = null;
export function translationService(): ForumTranslationService {
  forumTranslationService ??= createForumTranslationService({
    client: createAnthropicTranslationClient({
      model: process.env.MISTBOARD_FORUM_TRANSLATION_MODEL || undefined,
    }),
    loadSource: persistence.getForumTranslationSource,
    getCached: persistence.getForumTranslation,
    store: persistence.putForumTranslation,
    dailyMissCap: envInt('MISTBOARD_FORUM_TRANSLATION_DAILY_CAP', DEFAULT_DAILY_MISS_CAP),
    breaker: {
      threshold: envInt('MISTBOARD_FORUM_TRANSLATION_BREAKER_THRESHOLD', DEFAULT_BREAKER.threshold),
      cooldownMs: envInt(
        'MISTBOARD_FORUM_TRANSLATION_BREAKER_COOLDOWN_MS',
        DEFAULT_BREAKER.cooldownMs,
      ),
    },
    // One line per model call: the spend ledger. Cache hits are silent.
    onMiss: ({ kind: source, ...event }) => {
      const log = event.outcome === 'ok' ? logger.info.bind(logger) : logger.warn.bind(logger);
      log({ kind: 'forum_translation_miss', source, ...event }, 'forum translation model call');
    },
  });
  return forumTranslationService;
}

export function writeTranslationResult(
  response: ServerResponse,
  result: ForumTranslationResult,
  locale: TranslationLocale,
): void {
  switch (result.status) {
    case 'ok':
      writeJson(response, 200, { text: result.text, cached: result.cached, locale });
      return;
    case 'not_found':
      writeJson(response, 404, { error: 'not_found' });
      return;
    case 'same_language':
      writeJson(response, 409, { error: 'same_language' });
      return;
    case 'rate_limited':
      writeJson(response, 429, { error: 'rate_limited' });
      return;
    case 'capped':
      writeJson(response, 429, { error: 'daily_cap_reached' });
      return;
    case 'failed':
      if (result.code === 'paused') {
        writeJson(response, 503, { error: 'translation_paused' });
        return;
      }
      writeJson(response, 502, { error: 'translation_failed', code: result.code });
      return;
  }
}
