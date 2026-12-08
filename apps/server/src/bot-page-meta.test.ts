import assert from 'node:assert/strict';
import test from 'node:test';
import { type BotPageSource, botPageMeta } from './bot-page-meta.js';
import { SEO_TITLE_MAX, seoTextLength } from './seo-meta-length.js';

const pikafish: BotPageSource = {
  id: 'pikafish',
  displayName: 'Pikafish',
  bio: "Mistboard's elite challenge, backed by Pikafish.",
  supportedGameSpecIds: ['xiangqi', 'jieqi'],
};
const lookup = async (id: string) => (id === 'pikafish' ? pikafish : null);

test('a bot profile page names its bot and games in the title and its bio in the description', async () => {
  const meta = await botPageMeta('/bot/pikafish', lookup);
  assert.ok(meta);
  assert.equal(meta.title, 'Play Pikafish · xiangqi and jieqi bot | Mistboard');
  assert.equal(
    meta.description,
    "Mistboard's elite challenge, backed by Pikafish. Free, in the browser, no account needed.",
  );
  assert.equal(meta.urlPath, '/bot/pikafish');
});

test('an unknown bot, a deeper path, or another route yields nothing', async () => {
  assert.equal(await botPageMeta('/bot/nobody', lookup), null);
  assert.equal(await botPageMeta('/bot/pikafish/games', lookup), null);
  assert.equal(await botPageMeta('/bots', lookup), null);
  assert.equal(await botPageMeta('/jieqi/game/jq_x', lookup), null);
});

test('a bot with no bio still gets a description that says what it is for', async () => {
  const meta = await botPageMeta('/bot/misty', async () => ({
    id: 'misty',
    displayName: 'Misty',
    bio: '',
    supportedGameSpecIds: ['dark-chess'],
  }));
  assert.equal(meta?.title, 'Play Misty · fog chess bot | Mistboard');
  assert.match(meta?.description ?? '', /^Play fog chess against Misty on Mistboard\./);
});

// #1349: Misty's title listed every game she plays, 153 characters with the
// suffix, and named a deleted variant (dark-draft960) by its raw id.
test("a bot whose game list overruns the title ceiling names two games and 'more'", async () => {
  const meta = await botPageMeta('/bot/misty', async () => ({
    id: 'misty',
    displayName: 'Misty',
    bio: '',
    supportedGameSpecIds: [
      'dark-chess',
      'dark-draft960',
      'dark-xiangqi',
      'banqi',
      'jungle',
      'jungle-flip',
      'xiangqi-mahjong',
      'ffq-banqi',
      'three-kingdoms-banqi',
    ],
  }));
  assert.equal(meta?.title, 'Play Misty · bot for fog chess, fog xiangqi and more | Mistboard');
  assert.ok(seoTextLength(meta!.title) <= SEO_TITLE_MAX);
  assert.doesNotMatch(meta?.description ?? '', /dark-draft960|ffq-banqi|three-kingdoms-banqi/);
});
