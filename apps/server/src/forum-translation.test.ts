import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  chatTranslationNeeded,
  createForumTranslationService,
  detectScriptLanguage,
  type ForumTranslationDeps,
  forumContentHash,
  forumTranslationCacheHash,
  legacyForumTranslationCacheHash,
  PROMPT_KEY_VERSION,
  PROMPT_VERSION,
  planForumTranslation,
  storedPromptVersion,
  TranslationFailedError,
  translationIsStale,
  translationNeeded,
  translationSystemPrompt,
} from './forum-translation.js';
import {
  FORUM_TRANSLATION_GLOSSARY,
  requiredGlossaryVersion,
} from './forum-translation-glossary.js';

// Post #6 of the live "weekly jieqi arena" topic (2026-10-27), verbatim: a
// Quote of Brian's English post, then one Chinese line of the author's own.
const QUOTE_REPLY_POST = [
  '> brianhliou-dev wrote:',
  "> Haha yes, 3 p.m. UTC+8. Most of our current players are in Asia, so we picked a time that works there. If enough people come, we'd love to run it on repeat by itself, with longer events and more time zones.",
  '> ',
  "> No prize money for now. For now it's for glory: tournament points, achievements, maybe a trophy 😄",
  '> ',
  '> So would you play?!',
  '你是这个网站的作者吗',
].join('\n');
const OWN_ZH_LINE = '你是这个网站的作者吗';

// An English post whose author also wrote one line in Chinese: a zh reader
// gets it translated, and that line must come through untouched.
const MIXED_OWN_POST = [
  'Thanks for hosting this, I played last week and had a lot of fun.',
  OWN_ZH_LINE,
  'See you on Saturday.',
].join('\n');

const SEG_RE = /<seg id="(\d+)">([\s\S]*?)<\/seg>/g;

// A model stub that answers the segment protocol: each segment comes back
// under its id, rewritten by `fn`. Untagged input (the pre-segment protocol)
// is rewritten whole, so the stub means the same thing on either side.
function perSegment(fn: (segment: string, target: string) => string | null) {
  return async ({ text, target }: { text: string; target: string }) => {
    const segments = [...text.matchAll(SEG_RE)];
    if (segments.length === 0) return fn(text, target) ?? '';
    return segments
      .map(([, id, body]) => {
        const out = fn(body ?? '', target);
        return out === null ? '' : `<seg id="${id}">${out}</seg>`;
      })
      .filter(Boolean)
      .join('\n');
  };
}

test('detectScriptLanguage: Han-majority text is zh, Latin text is latin, symbols are unknown', () => {
  assert.equal(detectScriptLanguage('这个开局的炮二平五很常见'), 'zh');
  assert.equal(detectScriptLanguage('Cannon to the centre file is the classic opening.'), 'latin');
  // An English post that names a few pieces in Chinese stays latin.
  assert.equal(detectScriptLanguage('The 炮 (cannon) and 马 (horse) work together here.'), 'latin');
  // A Chinese post carrying a URL stays zh.
  assert.equal(detectScriptLanguage('看这局 https://mistboard.com/game/abc123 第十回合'), 'zh');
  assert.equal(detectScriptLanguage('1. C2=5 ... 42 :)'), 'unknown');
  assert.equal(detectScriptLanguage(''), 'unknown');
});

test('translationNeeded: only when the script differs from the target locale', () => {
  assert.equal(translationNeeded('炮二平五', 'en'), true);
  assert.equal(translationNeeded('炮二平五', 'zh-Hans'), false);
  assert.equal(translationNeeded('炮二平五', 'zh-Hant'), false);
  assert.equal(translationNeeded('Cannon to the centre', 'en'), false);
  assert.equal(translationNeeded('Cannon to the centre', 'zh-Hans'), true);
  assert.equal(translationNeeded('Cannon to the centre', 'zh-Hant'), true);
  assert.equal(translationNeeded('1. C2=5', 'zh-Hans'), false);
});

test('translationNeeded: decided by the author own lines, never by what they quoted', () => {
  // The quote is English, the author wrote Chinese: an English reader needs it,
  // a Chinese reader does not.
  assert.equal(translationNeeded(QUOTE_REPLY_POST, 'en'), true);
  assert.equal(translationNeeded(QUOTE_REPLY_POST, 'zh-Hans'), false);
  assert.equal(translationNeeded(QUOTE_REPLY_POST, 'zh-Hant'), false);
  // A post that is only a quote has nothing of its own to translate.
  assert.equal(translationNeeded('> alice wrote:\n> Cannon to the centre', 'zh-Hans'), false);
});

test('translationSystemPrompt copies target-language text verbatim and never answers', () => {
  const prompt = translationSystemPrompt('zh-Hans');
  assert.match(prompt, /already written in Simplified Chinese.*verbatim/);
  assert.match(prompt, /never answer/i);
});

test('forumContentHash: stable across CRLF, surrounding whitespace, and NFC', () => {
  const a = forumContentHash('Hello\r\nworld  ');
  assert.equal(a, forumContentHash('Hello\nworld'));
  assert.equal(forumContentHash('é'), forumContentHash('é'));
  assert.notEqual(a, forumContentHash('Hello world'));
  assert.match(a, /^[0-9a-f]{64}$/);
});

test('translationSystemPrompt is byte-stable per locale and names the target language', () => {
  assert.equal(translationSystemPrompt('zh-Hans'), translationSystemPrompt('zh-Hans'));
  assert.match(translationSystemPrompt('zh-Hant'), /Traditional Chinese/);
  assert.match(translationSystemPrompt('en'), /into English/);
});

type Call = { text: string; target: string };

function makeDeps(
  overrides: Partial<ForumTranslationDeps> & {
    sourceText?: string | null;
    onTranslate?: (call: Call) => Promise<string>;
  } = {},
) {
  const calls: Call[] = [];
  const stored: Parameters<ForumTranslationDeps['store']>[0][] = [];
  const cache = new Map<string, string>();
  // Prompt version per cache key; a key with none is a pre-189 NULL row.
  const versions = new Map<string, string>();
  const deps: ForumTranslationDeps = {
    client: {
      model: 'test-model',
      async translate(text, target) {
        calls.push({ text, target });
        const out = await (overrides.onTranslate ?? perSegment((seg, t) => `[${t}] ${seg}`))({
          text,
          target,
        });
        return { text: out, inputTokens: 10, outputTokens: 12 };
      },
    },
    async loadSource(kind, id) {
      const text =
        overrides.sourceText === undefined ? 'Cannon to the centre' : overrides.sourceText;
      return text === null ? null : { kind, id, text };
    },
    async getCached(key) {
      const cacheKey = `${key.contentHash}:${key.targetLocale}`;
      const hit = cache.get(cacheKey);
      return hit
        ? {
            translatedText: hit,
            createdAt: new Date(0),
            promptVersion: versions.get(cacheKey) ?? null,
          }
        : null;
    },
    async store(input) {
      stored.push(input);
      const cacheKey = `${input.contentHash}:${input.targetLocale}`;
      cache.set(cacheKey, input.translatedText);
      versions.set(cacheKey, input.promptVersion);
    },
    ...overrides,
  };
  return { deps, calls, stored, cache, versions };
}

test('service: miss translates, stores, and the next call is a cache hit that is not metered', async () => {
  const { deps, calls, stored } = makeDeps();
  const service = createForumTranslationService(deps);
  let metered = 0;
  const meter = () => {
    metered += 1;
    return true;
  };

  const first = await service.translate({ kind: 'post', id: 'p1', target: 'zh-Hans', meter });
  assert.deepEqual(first, { status: 'ok', text: '[zh-Hans] Cannon to the centre', cached: false });
  assert.equal(calls.length, 1);
  assert.equal(stored.length, 1);
  assert.equal(stored[0]?.source.id, 'p1');
  assert.equal(stored[0]?.inputTokens, 10);
  assert.equal(metered, 1);

  const second = await service.translate({ kind: 'post', id: 'p1', target: 'zh-Hans', meter });
  assert.deepEqual(second, { status: 'ok', text: '[zh-Hans] Cannon to the centre', cached: true });
  assert.equal(calls.length, 1, 'cache hit must not call the model');
  assert.equal(metered, 1, 'cache hit must not be metered');
});

test('service: identical text under a different post id shares the translation', async () => {
  const { deps, calls } = makeDeps();
  const service = createForumTranslationService(deps);
  await service.translate({ kind: 'post', id: 'p1', target: 'zh-Hant', meter: () => true });
  const again = await service.translate({
    kind: 'post',
    id: 'p2',
    target: 'zh-Hant',
    meter: () => true,
  });
  assert.equal(again.status, 'ok');
  assert.equal(again.status === 'ok' && again.cached, true);
  assert.equal(calls.length, 1);
});

test('service: prompt and model changes preserve stored translations without spending', async () => {
  const { deps, calls, stored } = makeDeps();
  deps.promptVersion = 'forum-translation-prompt-v2';
  const input = { kind: 'post' as const, id: 'p1', target: 'zh-Hans' as const, meter: () => true };
  const first = await createForumTranslationService(deps).translate(input);
  assert.equal(first.status, 'ok');
  assert.equal(stored[0]?.promptVersion, 'forum-translation-prompt-v2');

  for (const change of ['prompt', 'model'] as const) {
    if (change === 'prompt') deps.promptVersion = 'forum-translation-prompt-v3';
    else deps.client.model = 'replacement-model';
    const service = createForumTranslationService(deps);
    const result = await service.translate({
      ...input,
      meter: () => assert.fail('cache hit metered'),
    });
    assert.deepEqual(result, {
      status: 'ok',
      text: '[zh-Hans] Cannon to the centre',
      cached: true,
    });
    assert.equal(service.stats().missesToday, 0);
  }
  assert.equal(calls.length, 1);
  assert.equal(stored.length, 1);
});

test('durable cache hash: stable text and plan shape, distinct from legacy v1 and v2', () => {
  const text = 'Cannon to the centre';
  assert.equal(
    forumTranslationCacheHash(`  ${text}\r\n`, 'zh-Hans'),
    createHash('sha256').update(`forum-translation-text\nwhole-body\n${text}`).digest('hex'),
  );
  assert.equal(
    forumTranslationCacheHash('é cannon', 'zh-Hans'),
    forumTranslationCacheHash('é cannon', 'zh-Hans'),
  );
  assert.notEqual(
    forumTranslationCacheHash(text, 'zh-Hans'),
    forumTranslationCacheHash(`${text}!`, 'zh-Hans'),
  );
  assert.notEqual(
    forumTranslationCacheHash(text, 'en'),
    forumTranslationCacheHash(text, 'zh-Hans'),
  );
});

test('service: legacy v2 rows survive, while v1 rows are never served for either plan shape', async () => {
  for (const text of ['Cannon to the centre', MIXED_OWN_POST]) {
    const segmented = !planForumTranslation(text, 'zh-Hans').wholeBody;
    const suffix = `${segmented ? 'forum-translation-segments-v1\n' : ''}${text}`;
    for (const version of ['v1', 'v2'] as const) {
      const { deps, cache, calls } = makeDeps({
        sourceText: text,
        promptVersion: 'forum-translation-prompt-v3',
      });
      const hash = createHash('sha256')
        .update(version === 'v2' ? `forum-translation-prompt-v2\n${suffix}` : suffix)
        .digest('hex');
      cache.set(`${hash}:zh-Hans`, 'stored legacy translation');
      const result = await createForumTranslationService(deps).translate({
        kind: 'post',
        id: 'p1',
        target: 'zh-Hans',
        meter: () => true,
      });
      assert.equal(result.status, 'ok');
      assert.equal(result.status === 'ok' && result.cached, version === 'v2');
      assert.equal(calls.length, version === 'v2' ? 0 : 1);
    }
  }
});

test('service: same-language text is refused before any lookup or model call', async () => {
  const { deps, calls } = makeDeps({ sourceText: 'Cannon to the centre' });
  const service = createForumTranslationService(deps);
  const result = await service.translate({
    kind: 'post',
    id: 'p1',
    target: 'en',
    meter: () => true,
  });
  assert.deepEqual(result, { status: 'same_language' });
  assert.equal(calls.length, 0);
});

test('service: hidden or missing source is not_found and never reaches the model', async () => {
  const { deps, calls } = makeDeps({ sourceText: null });
  const service = createForumTranslationService(deps);
  const result = await service.translate({
    kind: 'topic',
    id: 't1',
    target: 'zh-Hans',
    meter: () => true,
  });
  assert.deepEqual(result, { status: 'not_found' });
  assert.equal(calls.length, 0);
});

test('service: a refused meter stops a miss without calling the model', async () => {
  const { deps, calls } = makeDeps();
  const service = createForumTranslationService(deps);
  const result = await service.translate({
    kind: 'post',
    id: 'p1',
    target: 'zh-Hans',
    meter: () => false,
  });
  assert.deepEqual(result, { status: 'rate_limited' });
  assert.equal(calls.length, 0);
});

test('service: concurrent misses for one key coalesce into one model call and one store', async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { deps, calls, stored } = makeDeps({
    onTranslate: async (call) => {
      await gate;
      return perSegment((segment, target) => `[${target}] ${segment}`)(call);
    },
  });
  const service = createForumTranslationService(deps);
  let metered = 0;
  const meter = () => {
    metered += 1;
    return true;
  };
  const a = service.translate({ kind: 'post', id: 'p1', target: 'zh-Hans', meter });
  const b = service.translate({ kind: 'post', id: 'p1', target: 'zh-Hans', meter });
  const c = service.translate({ kind: 'post', id: 'p9', target: 'zh-Hans', meter });
  // Let all three reach the in-flight map before the model answers.
  await new Promise((resolve) => setImmediate(resolve));
  release();
  const results = await Promise.all([a, b, c]);
  for (const result of results) {
    assert.deepEqual(result, {
      status: 'ok',
      text: '[zh-Hans] Cannon to the centre',
      cached: false,
    });
  }
  assert.equal(calls.length, 1, 'one model call for three concurrent readers');
  assert.equal(stored.length, 1, 'the leader stores once; joiners do not');
  assert.equal(metered, 1, 'joiners are not metered');
});

test('service: model failures surface as failed with the code and store nothing', async () => {
  const { deps, stored } = makeDeps({
    onTranslate: async () => {
      throw new TranslationFailedError('refused');
    },
  });
  const service = createForumTranslationService(deps);
  const result = await service.translate({
    kind: 'post',
    id: 'p1',
    target: 'zh-Hans',
    meter: () => true,
  });
  assert.deepEqual(result, { status: 'failed', code: 'refused' });
  assert.equal(stored.length, 0);

  // After a failure the key is released, so a retry asks the model again.
  const { deps: deps2, calls } = makeDeps();
  const service2 = createForumTranslationService(deps2);
  await service2.translate({ kind: 'post', id: 'p1', target: 'zh-Hans', meter: () => true });
  assert.equal(calls.length, 1);
});

test('service: the global daily cap stops misses before the caller meter and rolls at UTC midnight', async () => {
  let clock = Date.parse('2026-09-02T23:59:00Z');
  const { deps, calls } = makeDeps({ dailyMissCap: 2, now: () => clock });
  let metered = 0;
  const meter = () => {
    metered += 1;
    return true;
  };
  // Distinct text per id so nothing hits the cache.
  const results: string[] = [];
  const svc = createForumTranslationService({
    ...deps,
    loadSource: async (kind, id) => ({ kind, id, text: `post ${id} says hello` }),
  });
  for (const id of ['a', 'b', 'c']) {
    const result = await svc.translate({ kind: 'post', id, target: 'zh-Hans', meter });
    results.push(result.status);
  }
  assert.deepEqual(results, ['ok', 'ok', 'capped']);
  assert.equal(calls.length, 2);
  assert.equal(metered, 2, 'a capped call must not consume the caller budget');
  assert.equal(svc.stats().missesToday, 2);

  clock = Date.parse('2026-09-03T00:00:30Z');
  const next = await svc.translate({ kind: 'post', id: 'd', target: 'zh-Hans', meter });
  assert.equal(next.status, 'ok');
  assert.equal(svc.stats().missesToday, 1);
  assert.equal(svc.stats().day, '2026-09-03');
});

test('service: consecutive upstream failures open the breaker; cooldown half-opens; success closes', async () => {
  let clock = 1_000_000;
  let failing = true;
  const { deps, calls } = makeDeps({
    breaker: { threshold: 2, cooldownMs: 60_000 },
    now: () => clock,
    onTranslate: async ({ text, target }) => {
      if (failing) throw new TranslationFailedError('upstream', 'boom');
      return `[${target}] ${text}`;
    },
  });
  const svc = createForumTranslationService({
    ...deps,
    loadSource: async (kind, id) => ({ kind, id, text: `post ${id} says hello` }),
  });
  const meter = () => true;
  assert.deepEqual(await svc.translate({ kind: 'post', id: 'a', target: 'zh-Hans', meter }), {
    status: 'failed',
    code: 'upstream',
  });
  assert.deepEqual(await svc.translate({ kind: 'post', id: 'b', target: 'zh-Hans', meter }), {
    status: 'failed',
    code: 'upstream',
  });
  // Open: no model call, distinct code so the route can say "paused".
  assert.deepEqual(await svc.translate({ kind: 'post', id: 'c', target: 'zh-Hans', meter }), {
    status: 'failed',
    code: 'paused',
  });
  assert.equal(calls.length, 2);
  assert.equal(svc.stats().breakerOpenUntil, 1_060_000);

  // Cooldown elapsed: one call goes through and, succeeding, closes it.
  clock = 1_060_001;
  failing = false;
  const result = await svc.translate({ kind: 'post', id: 'd', target: 'zh-Hans', meter });
  assert.equal(result.status, 'ok');
  assert.equal(calls.length, 3);
  assert.equal(svc.stats().breakerOpenUntil, null);
  assert.equal(svc.stats().consecutiveUpstreamFailures, 0);
});

test('service: refusals do not trip the breaker', async () => {
  const { deps } = makeDeps({
    breaker: { threshold: 1, cooldownMs: 60_000 },
    onTranslate: async () => {
      throw new TranslationFailedError('refused');
    },
  });
  const svc = createForumTranslationService({
    ...deps,
    loadSource: async (kind, id) => ({ kind, id, text: `post ${id} says hello` }),
  });
  await svc.translate({ kind: 'post', id: 'a', target: 'zh-Hans', meter: () => true });
  const again = await svc.translate({
    kind: 'post',
    id: 'b',
    target: 'zh-Hans',
    meter: () => true,
  });
  assert.deepEqual(again, { status: 'failed', code: 'refused' });
  assert.equal(svc.stats().breakerOpenUntil, null);
});

test('service: one miss event per model call, carrying tokens and outcome; joiners and hits emit none', async () => {
  const events: Parameters<NonNullable<ForumTranslationDeps['onMiss']>>[0][] = [];
  const { deps } = makeDeps({ onMiss: (event) => events.push(event) });
  const svc = createForumTranslationService(deps);
  const meter = () => true;
  const a = svc.translate({ kind: 'post', id: 'p1', target: 'zh-Hans', meter });
  const b = svc.translate({ kind: 'post', id: 'p1', target: 'zh-Hans', meter });
  await Promise.all([a, b]);
  await svc.translate({ kind: 'post', id: 'p1', target: 'zh-Hans', meter });
  assert.equal(events.length, 1);
  assert.equal(events[0]?.outcome, 'ok');
  assert.equal(events[0]?.inputTokens, 10);
  assert.equal(events[0]?.outputTokens, 12);
  assert.equal(events[0]?.missesToday, 1);
  assert.equal(events[0]?.target, 'zh-Hans');
});

test('service: a quote reply in Chinese is translated for an English reader, quote untouched', async () => {
  const { deps, calls, stored } = makeDeps({ sourceText: QUOTE_REPLY_POST });
  const service = createForumTranslationService(deps);
  const result = await service.translate({
    kind: 'post',
    id: 'post_d5ec0914',
    target: 'en',
    meter: () => true,
  });
  assert.equal(result.status, 'ok');
  // The English quote is already in the target language: it is not sent.
  assert.equal(calls.length, 1);
  assert.match(calls[0]?.text ?? '', /你是这个网站的作者吗/);
  assert.doesNotMatch(calls[0]?.text ?? '', /Most of our current players/);
  const lines = QUOTE_REPLY_POST.split('\n');
  assert.equal(
    result.status === 'ok' && result.text,
    [...lines.slice(0, -1), `[en] ${OWN_ZH_LINE}`].join('\n'),
  );
  // A new key: whatever the whole-body path cached for this text is not served.
  assert.notEqual(stored[0]?.contentHash, forumContentHash(QUOTE_REPLY_POST));
  assert.equal(stored[0]?.contentHash, forumTranslationCacheHash(QUOTE_REPLY_POST, 'en'));
});

test('service: a Chinese reader of the quote reply gets the original, the author line intact', async () => {
  const { deps, calls } = makeDeps({ sourceText: QUOTE_REPLY_POST });
  const service = createForumTranslationService(deps);
  for (const target of ['zh-Hans', 'zh-Hant'] as const) {
    const result = await service.translate({ kind: 'post', id: 'p6', target, meter: () => true });
    assert.deepEqual(result, { status: 'same_language' });
  }
  assert.equal(calls.length, 0);
});

test('service: zh-Hans output keeps the author line already in Chinese, even if the model drops it', async () => {
  // The stub drops any Han segment, as the model did with post #6.
  const { deps, calls } = makeDeps({
    sourceText: MIXED_OWN_POST,
    onTranslate: perSegment((seg, t) => (/\p{Script=Han}/u.test(seg) ? null : `[${t}] ${seg}`)),
  });
  const service = createForumTranslationService(deps);
  const result = await service.translate({
    kind: 'post',
    id: 'p',
    target: 'zh-Hans',
    meter: () => true,
  });
  assert.equal(result.status, 'ok');
  assert.doesNotMatch(
    calls[0]?.text ?? '',
    /你是这个网站的作者吗/,
    'text already in the target script is not sent',
  );
  assert.equal(
    result.status === 'ok' && result.text,
    [
      '[zh-Hans] Thanks for hosting this, I played last week and had a lot of fun.',
      OWN_ZH_LINE,
      '[zh-Hans] See you on Saturday.',
    ].join('\n'),
  );
});

test('service: a model that answers one segment and drops another cannot remove the author text', async () => {
  const { deps } = makeDeps({
    sourceText: MIXED_OWN_POST,
    onTranslate: async ({ text }) =>
      text.includes('<seg id=')
        ? '<seg id="1">是的，我是这个网站的作者。</seg>'
        : '是的，我是这个网站的作者。',
  });
  const service = createForumTranslationService(deps);
  const result = await service.translate({
    kind: 'post',
    id: 'p',
    target: 'zh-Hans',
    meter: () => true,
  });
  assert.equal(result.status, 'ok');
  const text = result.status === 'ok' ? result.text : '';
  assert.match(text, /你是这个网站的作者吗/);
  // The dropped segment falls back to its source, never to nothing.
  assert.match(text, /See you on Saturday\./);
});

test('service: a foreign quote is translated line by line for the reader, header and quote marks kept', async () => {
  const body = ['> 小明 wrote:', '> 炮二平五是最常见的开局', '', '我同意，这是最常见的开局'].join(
    '\n',
  );
  const { deps } = makeDeps({ sourceText: body });
  const service = createForumTranslationService(deps);
  const en = await service.translate({ kind: 'post', id: 'p', target: 'en', meter: () => true });
  assert.equal(
    en.status === 'ok' && en.text,
    ['> 小明 wrote:', '> [en] 炮二平五是最常见的开局', '', '[en] 我同意，这是最常见的开局'].join(
      '\n',
    ),
  );
  // An English reply quoting the same post: an English reader has nothing to
  // translate, whatever the quote is in.
  const reply = [
    '> 小明 wrote:',
    '> 炮二平五是最常见的开局',
    '',
    'Agreed, it is the most common.',
  ].join('\n');
  const { deps: deps2, calls } = makeDeps({ sourceText: reply });
  const same = await createForumTranslationService(deps2).translate({
    kind: 'post',
    id: 'p',
    target: 'en',
    meter: () => true,
  });
  assert.deepEqual(same, { status: 'same_language' });
  assert.equal(calls.length, 0);
});

test('service: pure Chinese for an English reader translates as before, under the current cache key', async () => {
  const body = '这是什么宝藏网站，居然很少见到有人推荐这个网站';
  const { deps, stored } = makeDeps({ sourceText: body });
  const service = createForumTranslationService(deps);
  const result = await service.translate({
    kind: 'post',
    id: 'p5',
    target: 'en',
    meter: () => true,
  });
  assert.deepEqual(result, { status: 'ok', text: `[en] ${body}`, cached: false });
  assert.equal(stored[0]?.contentHash, forumTranslationCacheHash(body, 'en'));
  assert.notEqual(stored[0]?.contentHash, forumContentHash(body));
});

test('forumTranslationCacheHash: no plan uses a pre-v2 content hash', () => {
  // Rows from before the game-name glossary are keyed by the bare content
  // hash (whole body) or the segment version alone; neither may match now.
  for (const [text, target] of [
    ['Cannon to the centre', 'zh-Hans'],
    ['炮二平五好棋', 'en'],
    [QUOTE_REPLY_POST, 'zh-Hans'],
    [MIXED_OWN_POST, 'zh-Hans'],
  ] as const) {
    assert.notEqual(forumTranslationCacheHash(text, target), forumContentHash(text), text);
  }
  // Whole-body and segmented plans still key apart from each other.
  assert.notEqual(
    forumTranslationCacheHash('炮二平五好棋', 'en'),
    forumTranslationCacheHash(QUOTE_REPLY_POST, 'en'),
  );
});

test('translationSystemPrompt fixes each game name and never calls a xiangqi piece a king', () => {
  // 2026-10-31: a reply saying 揭棋 came out in English as "Banqi (blindfold
  // chess)", and a "Jieqi now has a repetition rule" title came out as 暗棋.
  for (const target of ['en', 'zh-Hans', 'zh-Hant'] as const) {
    const prompt = translationSystemPrompt(target);
    for (const pair of [
      '揭棋/jieqi',
      '暗棋 or 翻棋/banqi',
      '斗兽棋/Jungle',
      '迷雾象棋/Fog Xiangqi',
    ]) {
      assert.ok(prompt.includes(pair), `${target}: ${pair}`);
    }
    assert.ok(!prompt.includes('king or general'), target);
    assert.match(prompt, /never a king, rook, knight or pawn/);
  }
});

// ── Glossary versions (v3) ──────────────────────────────────────────────────

// 2026-11-29, live: this zh-Hant post came out in English as "Round 7,
// i10-i9@h9 — this move was a mistake". 第七回合 is move 7.
const MOVE_NUMBER_POST = '第七回合 i10-i9@h9 這步錯了';
// A Chinese post that names a piece (a v2 rule) and nothing a v3 rule covers.
const PIECE_ONLY_POST = '炮二平五是最常见的开局';
const V2 = 'forum-translation-prompt-v2';

test('translationSystemPrompt carries every glossary rule for every target locale', () => {
  for (const target of ['en', 'zh-Hans', 'zh-Hant'] as const) {
    const prompt = translationSystemPrompt(target);
    for (const entry of FORUM_TRANSLATION_GLOSSARY) {
      assert.ok(prompt.includes(entry.rule), `${target}: ${entry.id}`);
    }
  }
  assert.match(translationSystemPrompt('en'), /第N回合 is "move N"/);
  // English output gets the no-em-dash line; a Chinese target does not need it.
  assert.match(translationSystemPrompt('en'), /Never use an em dash/);
  assert.doesNotMatch(translationSystemPrompt('zh-Hant'), /em dash/);
});

test('glossary: every since is a released prompt version and the 回合 rule matches only 回合', () => {
  assert.equal(PROMPT_KEY_VERSION, `forum-translation-prompt-v${PROMPT_VERSION}`);
  const ids = new Set<string>();
  for (const entry of FORUM_TRANSLATION_GLOSSARY) {
    assert.ok(entry.since >= 2 && entry.since <= PROMPT_VERSION, entry.id);
    assert.ok(entry.match.length > 0, entry.id);
    assert.ok(!ids.has(entry.id), `duplicate ${entry.id}`);
    ids.add(entry.id);
    // A global or sticky pattern keeps lastIndex between posts and misses.
    for (const pattern of entry.match) assert.doesNotMatch(pattern.flags, /[gy]/, entry.id);
  }
  assert.equal(requiredGlossaryVersion(MOVE_NUMBER_POST), 3);
  assert.equal(requiredGlossaryVersion('下一回合再说'), 3);
  assert.equal(requiredGlossaryVersion(PIECE_ONLY_POST), 2);
  assert.equal(requiredGlossaryVersion('Move 7 was a mistake, the next move was fine'), 0);
});

test('storedPromptVersion: NULL is v2 under the legacy v2 recipe, older than v2 anywhere else', () => {
  assert.equal(storedPromptVersion(V2), 2);
  assert.equal(storedPromptVersion('forum-translation-prompt-v13'), 13);
  assert.equal(storedPromptVersion(null, { legacyRecipe: true }), 2);
  assert.equal(storedPromptVersion(null), 1);
  assert.equal(storedPromptVersion('older-prompt', { legacyRecipe: true }), 1);
  assert.equal(translationIsStale(MOVE_NUMBER_POST, { promptVersion: V2 }), true);
  assert.equal(translationIsStale(MOVE_NUMBER_POST, { promptVersion: PROMPT_KEY_VERSION }), false);
  assert.equal(translationIsStale(PIECE_ONLY_POST, { promptVersion: V2 }), false);
  assert.equal(translationIsStale(PIECE_ONLY_POST, { promptVersion: null }), true);
  assert.equal(
    translationIsStale(PIECE_ONLY_POST, { promptVersion: null }, { legacyRecipe: true }),
    false,
  );
});

test('service: a cached v2 translation of a 回合 post is not served; the model is asked once', async () => {
  const { deps, cache, versions, calls, stored } = makeDeps({ sourceText: MOVE_NUMBER_POST });
  const key = `${forumTranslationCacheHash(MOVE_NUMBER_POST, 'en')}:en`;
  cache.set(key, 'Round 7, i10-i9@h9 — this move was a mistake');
  versions.set(key, V2);
  const service = createForumTranslationService(deps);
  let metered = 0;
  const result = await service.translate({
    kind: 'post',
    id: 'p7',
    target: 'en',
    meter: () => {
      metered += 1;
      return true;
    },
  });
  assert.deepEqual(result, { status: 'ok', text: `[en] ${MOVE_NUMBER_POST}`, cached: false });
  assert.equal(calls.length, 1);
  assert.equal(metered, 1);
  assert.equal(stored.length, 1);
  assert.equal(stored[0]?.promptVersion, PROMPT_KEY_VERSION);
  assert.equal(stored[0]?.contentHash, forumTranslationCacheHash(MOVE_NUMBER_POST, 'en'));

  // The fresh row is served from then on, with no second model call.
  const again = await service.translate({
    kind: 'post',
    id: 'p7',
    target: 'en',
    meter: () => assert.fail('cache hit metered'),
  });
  assert.deepEqual(again, { status: 'ok', text: `[en] ${MOVE_NUMBER_POST}`, cached: true });
  assert.equal(calls.length, 1);
});

test('service: a legacy v2 (NULL) row of a 回合 post is not served either', async () => {
  const { deps, cache, calls } = makeDeps({ sourceText: MOVE_NUMBER_POST });
  cache.set(`${legacyForumTranslationCacheHash(MOVE_NUMBER_POST, 'en')}:en`, 'Round 7');
  const result = await createForumTranslationService(deps).translate({
    kind: 'post',
    id: 'p7',
    target: 'en',
    meter: () => true,
  });
  assert.equal(result.status === 'ok' && result.cached, false);
  assert.equal(calls.length, 1);
});

test('service: a cached v2 translation with no v3 term is still served without a model call', async () => {
  for (const legacy of [false, true]) {
    const { deps, cache, versions, calls } = makeDeps({ sourceText: PIECE_ONLY_POST });
    const key = `${(legacy ? legacyForumTranslationCacheHash : forumTranslationCacheHash)(PIECE_ONLY_POST, 'en')}:en`;
    cache.set(key, 'Cannon to the centre is the most common opening');
    if (!legacy) versions.set(key, V2);
    const result = await createForumTranslationService(deps).translate({
      kind: 'post',
      id: 'p1',
      target: 'en',
      meter: () => assert.fail('cache hit metered'),
    });
    assert.deepEqual(result, {
      status: 'ok',
      text: 'Cannon to the centre is the most common opening',
      cached: true,
    });
    assert.equal(calls.length, 0);
  }
});

// Kept line for line the same in apps/web/src/forum-language.test.ts: the server
// decides what it will spend on, the client decides where the link shows.
const CHAT_LINES: [line: string, english: boolean, chinese: boolean][] = [
  ['你好', true, false],
  ['哈哈，再来一局？', true, false],
  ['大家好 gg', true, false],
  ['看看 https://mistboard.com/game/abc123 @some_body 这局', true, false],
  ['好', false, false],
  ['炮2平5', true, false],
  ['hello', false, true],
  ['anyone up for jieqi?', false, true],
  ['how are you', false, true],
  ['gg well played', false, true],
  ['gg', false, false],
  ['GG WP', false, false],
  ['gl hf', false, false],
  ['lol', false, false],
  ['ok', false, false],
  ['42', false, false],
  ['3 - 1', false, false],
  ['5+5', false, false],
  ['C2=5 H2+3', false, false],
  ['👍👍', false, false],
  ['@chatana', false, false],
  ['https://mistboard.com/play', false, false],
  ['mistboard.com/play', false, false],
  ['', false, false],
];

test('chatTranslationNeeded: offers a foreign line, never "gg", a number or notation', () => {
  for (const [line, english, chinese] of CHAT_LINES) {
    assert.equal(chatTranslationNeeded(line, 'en'), english, `en: ${line}`);
    assert.equal(chatTranslationNeeded(line, 'zh-Hans'), chinese, `zh-Hans: ${line}`);
    assert.equal(chatTranslationNeeded(line, 'zh-Hant'), chinese, `zh-Hant: ${line}`);
  }
});

test('service: a chat line too short for the forum rule translates whole, once per locale', async () => {
  const { deps, calls, stored } = makeDeps({ sourceText: '你好 @chatana' });
  const service = createForumTranslationService(deps);
  let metered = 0;
  const ask = () =>
    service.translate({
      kind: 'chat',
      id: 'chln_1',
      target: 'en',
      meter: () => {
        metered += 1;
        return true;
      },
    });
  assert.deepEqual(await ask(), { status: 'ok', text: '[en] 你好 @chatana', cached: false });
  assert.deepEqual(await ask(), { status: 'ok', text: '[en] 你好 @chatana', cached: true });
  assert.equal(calls.length, 1);
  assert.equal(metered, 1);
  assert.deepEqual(stored[0]?.source, { kind: 'chat', id: 'chln_1' });
});

test('service: chat and forum misses draw on one daily cap', async () => {
  const { deps, calls } = makeDeps({ dailyMissCap: 1 });
  deps.loadSource = async (kind, id) => ({ kind, id, text: `Good morning from the ${kind}` });
  const service = createForumTranslationService(deps);
  const meter = () => true;
  const post = await service.translate({ kind: 'post', id: 'p1', target: 'zh-Hans', meter });
  assert.equal(post.status, 'ok');
  const line = await service.translate({ kind: 'chat', id: 'c1', target: 'zh-Hans', meter });
  assert.equal(line.status, 'capped');
  assert.equal(calls.length, 1);
});
