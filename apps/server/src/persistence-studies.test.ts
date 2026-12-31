import type { UserAccount } from './persistence.js';
import { createUser } from './persistence.js';
import { getPool } from './persistence-db.js';
import {
  addChapter,
  cloneStudy,
  createStudy,
  deleteChapter,
  deleteStudy,
  getStudyById,
  getStudyLikeState,
  listClassicalStudies,
  listFavoriteStudies,
  listFeaturedStudies,
  listStudiesForOwner,
  listStudyChapterVersions,
  listTopPublicStudies,
  renameChapter,
  reorderStudyChapters,
  STUDY_PAGE_MAX,
  type StudyVisibility,
  setChapterGamebook,
  setChapterOrientation,
  setChapterTags,
  setStudyFeatured,
  setStudyLike,
  updateChapterTree,
  updateStudyMeta,
} from './persistence-studies.js';
import { assert, definePersistenceTests, test } from './persistence-test-support.js';

definePersistenceTests('studies', () => {
  const now = new Date('2026-07-11T12:00:00.000Z');

  async function makeUser(suffix: string): Promise<UserAccount> {
    return createUser({
      id: `user_study_${suffix}`,
      email: `study-${suffix}@example.com`,
      emailVerifiedAt: now,
      handle: `study-${suffix}`,
      displayName: `Study ${suffix}`,
      now,
    });
  }

  const tree = { version: 1, root: { children: [{ uci: 'b3e3', children: [] }] } };

  async function makeStudy(ownerId: string, name = 'My study') {
    return createStudy({
      ownerId,
      name,
      description: 'notes',
      visibility: 'private',
      chapter: { name: 'Chapter 1', variant: 'xiangqi', orientation: 'red', root: tree },
    });
  }

  test('creates a study with a first chapter and reads it back', async () => {
    const user = await makeUser('create');
    const created = await makeStudy(user.id);
    assert.ok(created);
    assert.equal(created.name, 'My study');
    assert.equal(created.visibility, 'private');
    assert.equal(created.chapters.length, 1);
    const chapter = created.chapters[0]!;
    assert.equal(chapter.variant, 'xiangqi');
    assert.equal(chapter.version, 0);
    assert.equal(chapter.gamebook, false);
    assert.deepEqual(chapter.root, tree);

    const fetched = await getStudyById(created.id);
    assert.ok(fetched);
    assert.equal(fetched.chapters.length, 1);
    assert.deepEqual(fetched.chapters[0]!.root, tree);
  });

  test('retags a chapter, replacing rather than merging, and enforces ownership', async () => {
    // Chapter tags were write-once: settable at creation, then permanent, with
    // no PATCH field and no UI editor. An import that got a player name wrong
    // could only be fixed by deleting the chapter.
    const owner = await makeUser('retag');
    const stranger = await makeUser('retag-stranger');
    const study = await makeStudy(owner.id);
    assert.ok(study);
    const chapterId = study.chapters[0]!.id;

    const set = await setChapterTags(chapterId, owner.id, {
      red: 'Xu Chao',
      black: 'Huang Xueqian',
      result: '1-0',
      event: '2019 World Championship',
    });
    assert.ok(set.ok);
    assert.equal(set.chapter.tags.red, 'Xu Chao');
    assert.equal(set.chapter.tags.event, '2019 World Championship');

    // Replacement, not merge: dropping a key must actually clear it, or a tag
    // set by mistake can never be removed.
    const replaced = await setChapterTags(chapterId, owner.id, { red: 'Xu Chao' });
    assert.ok(replaced.ok);
    assert.equal(replaced.chapter.tags.red, 'Xu Chao');
    assert.equal(replaced.chapter.tags.black, undefined);

    const reread = await getStudyById(study.id);
    assert.ok(reread);
    assert.equal(reread.chapters[0]!.tags.black, undefined);

    const denied = await setChapterTags(chapterId, stranger.id, { red: 'Nobody' });
    assert.equal(denied.ok, false);
    assert.equal(denied.ok === false && denied.error, 'forbidden');
  });

  test('saves a chapter tree, bumps the version, and enforces ownership', async () => {
    const owner = await makeUser('owner');
    const stranger = await makeUser('stranger');
    const study = await makeStudy(owner.id);
    assert.ok(study);
    const chapterId = study.chapters[0]!.id;
    const nextTree = { version: 1, root: { children: [{ uci: 'h3e3', children: [] }] } };

    const ok = await updateChapterTree(chapterId, owner.id, { root: nextTree });
    assert.ok(ok.ok);
    // deepEqual, not string compare: JSONB does not preserve object key order.
    assert.equal(ok.chapter.version, 1);
    assert.deepEqual(ok.chapter.root, nextTree);

    const forbidden = await updateChapterTree(chapterId, stranger.id, { root: nextTree });
    assert.equal(forbidden.ok, false);
    assert.ok(!forbidden.ok && forbidden.error === 'forbidden');
  });

  test('rejects a stale version with a conflict (optimistic concurrency)', async () => {
    const owner = await makeUser('conflict');
    const study = await makeStudy(owner.id);
    assert.ok(study);
    const chapterId = study.chapters[0]!.id;
    const t = { version: 1, root: { children: [] } };

    // Two writers both read version 0; the first wins, the second is stale.
    const first = await updateChapterTree(chapterId, owner.id, { root: t, baseVersion: 0 });
    assert.ok(first.ok);
    const stale = await updateChapterTree(chapterId, owner.id, { root: t, baseVersion: 0 });
    assert.equal(stale.ok, false);
    assert.ok(!stale.ok && stale.error === 'conflict');

    // Re-reading the current version lets the save through.
    const retry = await updateChapterTree(chapterId, owner.id, { root: t, baseVersion: 1 });
    assert.ok(retry.ok);
  });

  test('user:<handle> keeps one owner in a study search', async () => {
    const [one, two] = [await makeUser('author-one'), await makeUser('author-two')];
    for (const [owner, name] of [
      [one, 'Cannon openings'],
      [one, 'Horse endings'],
      [two, 'Cannon endings'],
    ] as const) {
      const study = await makeStudy(owner.id, name);
      assert.ok(study);
      await updateStudyMeta(study.id, owner.id, { visibility: 'public' });
    }
    const names = async (q: string) =>
      (await listTopPublicStudies(10, q)).map((study) => study.name).sort();
    assert.deepEqual(await names(`user:${one.handle}`), ['Cannon openings', 'Horse endings']);
    assert.deepEqual(await names(`USER:@${two.handle.toUpperCase()}`), ['Cannon endings']);
    assert.deepEqual(await names(`cannon user:${one.handle}`), ['Cannon openings']);
    assert.deepEqual(await names('user:study-nobody'), []);
    assert.deepEqual(
      (await listStudiesForOwner(one.id, `user:${one.handle} horse`)).map((study) => study.name),
      ['Horse endings'],
    );
  });

  test('lists an owner studies with chapter counts and name previews', async () => {
    const owner = await makeUser('list');
    await makeStudy(owner.id, 'A');
    const multi = await makeStudy(owner.id, 'B');
    assert.ok(multi);
    await addChapter(multi.id, owner.id, {
      name: 'Chapter 2',
      i18n: { 'zh-Hant': { name: '第二章' } },
      variant: 'xiangqi',
      orientation: 'red',
      root: tree,
    });
    const studies = await listStudiesForOwner(owner.id);
    assert.equal(studies.length, 2);
    // Most-recently-updated first: 'B' got a second chapter after 'A' was created.
    const [first, second] = studies;
    assert.equal(first!.name, 'B');
    assert.equal(first!.chapterCount, 2);
    assert.equal(first!.variant, 'xiangqi');
    assert.deepEqual(first!.chapterNames, ['Chapter 1', 'Chapter 2']);
    // The preview carries each chapter's translation overlay, so a card can
    // localize its chapter names instead of showing the base text to everyone.
    assert.deepEqual(first!.chapterPreview, [
      { name: 'Chapter 1', i18n: {} },
      { name: 'Chapter 2', i18n: { 'zh-Hant': { name: '第二章' } } },
    ]);
    assert.equal(second!.chapterCount, 1);
    assert.deepEqual(second!.chapterNames, ['Chapter 1']);
  });

  test("an owner's title and flair ride the study reads only for an open account (#1238)", async () => {
    const titled = await makeUser('owner-titled');
    const closed = await makeUser('owner-closed');
    const pool = getPool();
    await pool.query(`UPDATE users SET title = 'xgm', flair = 'zodiac-tiger' WHERE id = $1`, [
      titled.id,
    ]);
    await pool.query(
      `UPDATE users SET title = 'xfm', flair = 'zodiac-ox', closed_at = $2 WHERE id = $1`,
      [closed.id, now],
    );
    const studies = await Promise.all(
      [titled, closed].map(async (owner) => {
        const study = await makeStudy(owner.id, `Study by ${owner.handle}`);
        assert.ok(study);
        await updateStudyMeta(study.id, owner.id, { visibility: 'public' });
        return study;
      }),
    );

    const open = await getStudyById(studies[0]!.id);
    assert.equal(open?.ownerTitle, 'xgm');
    assert.equal(open?.ownerFlair, 'zodiac-tiger');
    for (const study of studies.slice(1)) {
      const read = await getStudyById(study.id);
      assert.equal(read?.ownerHandle !== undefined, true, 'the byline still names the owner');
      assert.equal(read?.ownerTitle, undefined, 'a closed owner carries no title');
      assert.equal(read?.ownerFlair, undefined, 'a closed owner carries no flair');
    }

    const listed = await listTopPublicStudies(STUDY_PAGE_MAX);
    const card = listed.find((study) => study.id === studies[0]!.id);
    assert.equal(card?.ownerTitle, 'xgm');
    assert.equal(card?.ownerFlair, 'zodiac-tiger');
    // Whatever the public list serves for a closed owner never carries their
    // title or flair.
    for (const study of listed.filter((row) => row.ownerId === closed.id)) {
      assert.equal(study.ownerTitle, undefined);
      assert.equal(study.ownerFlair, undefined);
    }
  });

  test('lists public studies newest-created first and keeps like writes idempotent', async () => {
    const firstOwner = await makeUser('popular-first');
    const secondOwner = await makeUser('popular-second');
    const fanOne = await makeUser('fan-one');
    const fanTwo = await makeUser('fan-two');
    const first = await makeStudy(firstOwner.id, 'First public study');
    const second = await makeStudy(secondOwner.id, 'Second public study');
    assert.ok(first && second);
    await updateStudyMeta(first.id, firstOwner.id, { visibility: 'public' });
    await updateStudyMeta(second.id, secondOwner.id, { visibility: 'public' });

    assert.deepEqual(await setStudyLike(first.id, fanOne.id, true), {
      likeCount: 1,
      likedByViewer: true,
    });
    await setStudyLike(first.id, fanOne.id, true);
    await setStudyLike(first.id, fanTwo.id, true);
    await setStudyLike(second.id, fanOne.id, true);

    // Recency, not likes, orders the list: `second` was created after
    // `first`, so it leads despite having fewer likes, and an edit to `first`
    // afterwards does not move it back to the top.
    await updateStudyMeta(first.id, firstOwner.id, { description: 'edited later' });
    const ranked = await listTopPublicStudies(5);
    assert.deepEqual(
      ranked.map((study) => [study.name, study.likeCount]),
      [
        ['Second public study', 1],
        ['First public study', 2],
      ],
    );
    assert.deepEqual(await getStudyLikeState(first.id, fanTwo.id), {
      likeCount: 2,
      likedByViewer: true,
    });
    assert.deepEqual(await setStudyLike(first.id, fanTwo.id, false), {
      likeCount: 1,
      likedByViewer: false,
    });
  });

  test('a paged list returns a full page plus the sentinel row (#450)', async () => {
    const owner = await makeUser('page-sentinel-owner');
    for (let i = 0; i <= STUDY_PAGE_MAX; i += 1) {
      const study = await makeStudy(owner.id, `Sentinel study ${i}`);
      assert.ok(study);
      await updateStudyMeta(study.id, owner.id, { visibility: 'public' });
    }
    // A route asks for limit + 1 to learn whether another page exists; the
    // extra row must survive the clamp or hasMore reads false at the max page.
    assert.equal((await listTopPublicStudies(STUDY_PAGE_MAX + 1)).length, STUDY_PAGE_MAX + 1);
    assert.equal((await listTopPublicStudies(STUDY_PAGE_MAX + 50)).length, STUDY_PAGE_MAX + 1);
  });

  test('does not list or accept likes on non-public studies', async () => {
    const owner = await makeUser('private-like-owner');
    const fan = await makeUser('private-like-fan');
    const study = await makeStudy(owner.id, 'Private study');
    assert.ok(study);
    assert.equal(await setStudyLike(study.id, fan.id, true), null);
    assert.equal(
      (await listTopPublicStudies()).some((entry) => entry.id === study.id),
      false,
    );
  });

  test('lists a user favorites (liked public studies) and filters by name', async () => {
    const owner = await makeUser('fav-owner');
    const fan = await makeUser('fav-fan');
    const cannon = await makeStudy(owner.id, 'Cannon Openings');
    const horse = await makeStudy(owner.id, 'Horse Tactics');
    const unliked = await makeStudy(owner.id, 'Cannon Endgames');
    assert.ok(cannon && horse && unliked);
    for (const study of [cannon, horse, unliked]) {
      await updateStudyMeta(study.id, owner.id, { visibility: 'public' });
    }
    // Fan likes two of the three public studies.
    await setStudyLike(cannon.id, fan.id, true);
    await setStudyLike(horse.id, fan.id, true);

    const favorites = await listFavoriteStudies(fan.id);
    assert.deepEqual(favorites.map((study) => study.name).sort(), [
      'Cannon Openings',
      'Horse Tactics',
    ]);
    assert.equal(favorites[0]!.ownerDisplayName, 'Study fav-owner');

    // Name search is a case-insensitive substring, scoped to the favorites.
    const matched = await listFavoriteStudies(fan.id, 30, 'cannon');
    assert.deepEqual(
      matched.map((study) => study.name),
      ['Cannon Openings'],
    );

    // The public index honors the same filter (and 'Cannon Endgames' is unliked
    // but still public, so it shows there).
    const publicCannon = await listTopPublicStudies(30, 'cannon');
    assert.deepEqual(publicCannon.map((study) => study.name).sort(), [
      'Cannon Endgames',
      'Cannon Openings',
    ]);
  });

  test('curates only public studies and clears the pick when visibility closes', async () => {
    const owner = await makeUser('featured-owner');
    const study = await makeStudy(owner.id, 'Featured Cannon Manual');
    assert.ok(study);

    assert.deepEqual(await setStudyFeatured(study.id, true), {
      ok: false,
      error: 'not_public',
    });

    await updateStudyMeta(study.id, owner.id, { visibility: 'public' });
    const selected = await setStudyFeatured(study.id, true);
    assert.ok(selected.ok && selected.featuredAt instanceof Date);
    const selectedAgain = await setStudyFeatured(study.id, true);
    assert.ok(selectedAgain.ok);
    assert.equal(
      selectedAgain.featuredAt?.toISOString(),
      selected.featuredAt.toISOString(),
      'idempotent selection should preserve staff ordering',
    );

    const featured = await listFeaturedStudies(30, 'featured cannon');
    assert.deepEqual(
      featured.map((entry) => entry.id),
      [study.id],
    );

    await updateStudyMeta(study.id, owner.id, { visibility: 'unlisted' });
    assert.equal((await getStudyById(study.id))?.featuredAt, null);
    assert.deepEqual(
      (await listFeaturedStudies(30, 'featured cannon')).map((entry) => entry.id),
      [],
    );
  });

  test('the Recommended list keeps only studies whose every chapter is the given game', async () => {
    const owner = await makeUser('featured-variant');
    const emptyRoot = { version: 1, root: { children: [] } };
    const pick = async (name: string, variants: string[]) => {
      const [first, ...rest] = variants;
      const study = await createStudy({
        ownerId: owner.id,
        name,
        description: '',
        visibility: 'public',
        chapter: { name: 'One', variant: first!, orientation: 'red', root: emptyRoot },
      });
      assert.ok(study);
      for (const [index, variant] of rest.entries()) {
        const added = await addChapter(study.id, owner.id, {
          name: `More ${index}`,
          variant,
          orientation: 'red',
          root: emptyRoot,
        });
        assert.ok(added.ok);
      }
      assert.ok((await setStudyFeatured(study.id, true)).ok);
      return study.id;
    };
    const banqiOnly = await pick('Filter banqi pick', ['banqi', 'banqi']);
    const xiangqiOnly = await pick('Filter xiangqi pick', ['xiangqi']);
    const mixed = await pick('Filter mixed pick', ['banqi', 'xiangqi']);

    const ids = async (variant?: string) =>
      (await listFeaturedStudies(30, 'filter', 0, undefined, variant)).map((entry) => entry.id);
    assert.deepEqual(await ids('banqi'), [banqiOnly]);
    assert.deepEqual(await ids('xiangqi'), [xiangqiOnly]);
    assert.deepEqual(await ids('jieqi'), []);
    assert.deepEqual((await ids()).sort(), [banqiOnly, xiangqiOnly, mixed].sort());
  });

  test('lists the classical collections as full public cards in reading order, paged', async () => {
    const mistboard = await createUser({
      id: 'user_study_classical_mistboard',
      email: 'study-classical-mistboard@example.com',
      emailVerifiedAt: now,
      handle: 'mistboard',
      displayName: 'Mistboard',
      now,
    });
    const player = await makeUser('classical-player');
    const publish = async (ownerId: string, name: string) => {
      const study = await makeStudy(ownerId, name);
      assert.ok(study);
      await updateStudyMeta(study.id, ownerId, { visibility: 'public' });
      return study;
    };
    // Created in the reverse of reading order, so recency cannot pass for rank.
    const bamboo = await publish(
      mistboard.id,
      'Bamboo Fragrance Studio Manual: 208 classical compositions',
    );
    const plum = await publish(mistboard.id, 'Plum Blossom Spring: 50 classical games');
    // Not eligible: a private manual, a seeded non-classical study, a solver
    // audit, and a player's own study with a classical-sounding name.
    await makeStudy(mistboard.id, 'Hidden Manual: 12 classical compositions');
    await publish(mistboard.id, 'AB-JChess vs jqe, all 600 games');
    await publish(mistboard.id, 'What the solver found: 47 classical compositions');
    await publish(player.id, 'My classical compositions');
    await setStudyLike(plum.id, player.id, true);

    const all = await listClassicalStudies();
    assert.deepEqual(
      all.map((study) => study.id),
      [plum.id, bamboo.id],
    );
    const first = all[0]!;
    assert.equal(first.ownerHandle, 'mistboard');
    assert.equal(first.ownerDisplayName, 'Mistboard');
    assert.equal(first.likeCount, 1);
    assert.equal(first.chapterCount, 1);
    assert.deepEqual(first.chapterNames, ['Chapter 1']);
    assert.equal(first.visibility, 'public');

    assert.deepEqual(
      (await listClassicalStudies(1)).map((study) => study.id),
      [plum.id],
    );
    assert.deepEqual(
      (await listClassicalStudies(1, undefined, 1)).map((study) => study.id),
      [bamboo.id],
    );
    assert.deepEqual(await listClassicalStudies(30, undefined, 2), []);
    assert.deepEqual(
      (await listClassicalStudies(30, 'bamboo')).map((study) => study.id),
      [bamboo.id],
    );
  });

  test('clones a readable study to a new owner as a private copy, curator mark stripped', async () => {
    const author = await makeUser('clone-author');
    const reader = await makeUser('clone-reader');
    const source = await makeStudy(author.id, 'Curated');
    assert.ok(source);
    await updateStudyMeta(source.id, author.id, { visibility: 'unlisted' });
    const second = await addChapter(source.id, author.id, {
      name: 'Chapter 2',
      variant: 'xiangqi',
      orientation: 'black',
      root: tree,
      denorm: { curator: { recipeId: 'r', gameId: 'g' }, other: 1 },
      tags: { red: 'A', black: 'B' },
    });
    assert.ok(second.ok);
    await setChapterGamebook(second.chapter.id, author.id, true);

    const cloned = await cloneStudy(source.id, reader.id);
    assert.ok(cloned.ok);
    assert.notEqual(cloned.study.id, source.id);
    assert.equal(cloned.study.ownerId, reader.id);
    assert.equal(cloned.study.visibility, 'private');
    assert.equal(cloned.study.slug, null);
    assert.equal(cloned.study.name, 'Curated');
    assert.equal(cloned.study.chapters.length, 2);
    const copy = cloned.study.chapters[1]!;
    assert.notEqual(copy.id, second.chapter.id);
    assert.equal(copy.name, 'Chapter 2');
    assert.equal(copy.orientation, 'black');
    assert.equal(copy.gamebook, true);
    assert.deepEqual(copy.tags, { red: 'A', black: 'B' });
    assert.deepEqual(copy.denorm, { other: 1 });
    // The reader owns the copy and can edit it; the source is untouched.
    const edited = await renameChapter(copy.id, reader.id, 'Mine');
    assert.ok(edited.ok);
    const original = await getStudyById(source.id);
    assert.equal(original?.chapters[1]?.name, 'Chapter 2');
    assert.equal(original?.ownerId, author.id);

    // A private study clones only for its owner; a stranger sees not_found.
    await updateStudyMeta(source.id, author.id, { visibility: 'private' });
    const denied = await cloneStudy(source.id, reader.id);
    assert.ok(!denied.ok && denied.error === 'not_found');
    const own = await cloneStudy(source.id, author.id);
    assert.ok(own.ok);
    const missing = await cloneStudy('nope1234', reader.id);
    assert.ok(!missing.ok);
  });

  test('adds, renames, and deletes chapters (owner only, keeps at least one)', async () => {
    const owner = await makeUser('chapters');
    const stranger = await makeUser('chapters-stranger');
    const study = await makeStudy(owner.id);
    assert.ok(study);
    const studyId = study.id;

    const added = await addChapter(studyId, owner.id, {
      name: 'Chapter 2',
      variant: 'xiangqi',
      orientation: 'red',
      root: tree,
    });
    assert.ok(added.ok);
    assert.equal(added.chapter.name, 'Chapter 2');
    assert.equal(added.chapter.ordinal, 1);

    const bad = await addChapter(studyId, stranger.id, {
      name: 'x',
      variant: 'xiangqi',
      orientation: 'red',
      root: tree,
    });
    assert.ok(!bad.ok && bad.error === 'forbidden');

    let full = await getStudyById(studyId);
    assert.equal(full?.chapters.length, 2);

    const renamed = await renameChapter(added.chapter.id, owner.id, 'Renamed');
    assert.ok(renamed.ok && renamed.chapter.name === 'Renamed');

    const gb = await setChapterGamebook(added.chapter.id, owner.id, true);
    assert.ok(gb.ok && gb.chapter.gamebook === true);
    const gbBad = await setChapterGamebook(added.chapter.id, stranger.id, false);
    assert.ok(!gbBad.ok && gbBad.error === 'forbidden');

    // Orientation is the chapter's own, so it survives a reload rather than
    // living in whoever-opened-it's session.
    const flipped = await setChapterOrientation(added.chapter.id, owner.id, 'black');
    assert.ok(flipped.ok && flipped.chapter.orientation === 'black');
    const reloaded = await getStudyById(studyId);
    assert.equal(reloaded?.chapters.find((c) => c.id === added.chapter.id)?.orientation, 'black');
    const flipBad = await setChapterOrientation(added.chapter.id, stranger.id, 'red');
    assert.ok(!flipBad.ok && flipBad.error === 'forbidden');

    assert.ok((await deleteChapter(added.chapter.id, owner.id)).ok);
    full = await getStudyById(studyId);
    assert.equal(full?.chapters.length, 1);

    // The last chapter cannot be deleted — a study always has at least one.
    const lastDel = await deleteChapter(full!.chapters[0]!.id, owner.id);
    assert.ok(!lastDel.ok && lastDel.error === 'last_chapter');
  });

  test('reorders the complete chapter set and rejects stale or foreign orders', async () => {
    const owner = await makeUser('reorder');
    const stranger = await makeUser('reorder-stranger');
    const study = await makeStudy(owner.id);
    assert.ok(study);
    const second = await addChapter(study.id, owner.id, {
      name: 'Chapter 2',
      variant: 'xiangqi',
      orientation: 'red',
      root: tree,
    });
    const third = await addChapter(study.id, owner.id, {
      name: 'Chapter 3',
      variant: 'xiangqi',
      orientation: 'red',
      root: tree,
    });
    assert.ok(second.ok && third.ok);
    const firstId = study.chapters[0]!.id;
    assert.ok(
      (
        await reorderStudyChapters(study.id, owner.id, [
          third.chapter.id,
          firstId,
          second.chapter.id,
        ])
      ).ok,
    );
    const reordered = await getStudyById(study.id);
    assert.deepEqual(
      reordered?.chapters.map((chapter) => chapter.name),
      ['Chapter 3', 'Chapter 1', 'Chapter 2'],
    );

    const stale = await reorderStudyChapters(study.id, owner.id, [firstId, second.chapter.id]);
    assert.ok(!stale.ok && stale.error === 'invalid_order');
    const duplicate = await reorderStudyChapters(study.id, owner.id, [
      firstId,
      firstId,
      third.chapter.id,
    ]);
    assert.ok(!duplicate.ok && duplicate.error === 'invalid_order');
    const forbidden = await reorderStudyChapters(study.id, stranger.id, [
      firstId,
      second.chapter.id,
      third.chapter.id,
    ]);
    assert.ok(!forbidden.ok && forbidden.error === 'forbidden');
  });

  test('updates study meta (owner only) and cascades on delete', async () => {
    const owner = await makeUser('meta');
    const stranger = await makeUser('meta-stranger');
    const study = await makeStudy(owner.id);
    assert.ok(study);

    const bad = await updateStudyMeta(study.id, stranger.id, { visibility: 'public' });
    assert.ok(!bad.ok && bad.error === 'forbidden');

    const good = await updateStudyMeta(study.id, owner.id, {
      visibility: 'public',
      name: 'Renamed',
    });
    assert.ok(good.ok && good.study.visibility === 'public' && good.study.name === 'Renamed');

    assert.equal(await deleteStudy(study.id, stranger.id), false);
    assert.equal(await deleteStudy(study.id, owner.id), true);
    assert.equal(await getStudyById(study.id), null);
  });
  test('locale overrides round-trip on the study and its chapters', async () => {
    // Slice 1 of study i18n: translations are an overlay on the base columns, so
    // a curated Chinese-first study can serve English readers (and vice versa)
    // without forking the study or its move tree.
    const user = await makeUser('i18n');
    const created = await createStudy({
      ownerId: user.id,
      name: '橘中秘',
      description: '明代象棋譜',
      i18n: { en: { name: 'Secret in the Tangerine', description: 'A Ming xiangqi manual.' } },
      visibility: 'private',
      chapter: {
        name: '大列手砲局',
        i18n: { en: { name: 'The great opposing cannons' } },
        variant: 'xiangqi',
        orientation: 'red',
        root: tree,
      },
    });
    assert.ok(created);
    assert.deepEqual(created.i18n, {
      en: { name: 'Secret in the Tangerine', description: 'A Ming xiangqi manual.' },
    });
    assert.deepEqual(created.chapters[0]!.i18n, { en: { name: 'The great opposing cannons' } });

    // Re-read from Postgres, not just the RETURNING row.
    const fetched = await getStudyById(created.id);
    assert.equal(
      (fetched?.i18n as { en?: { name?: string } })?.en?.name,
      'Secret in the Tangerine',
    );
    assert.equal(fetched?.name, '橘中秘', 'base column stays the fallback');

    // An added chapter carries its own overrides.
    const added = await addChapter(created.id, user.id, {
      name: '屏風馬破當頭包局',
      i18n: { en: { name: 'Screen horses beat the central cannon' } },
      variant: 'xiangqi',
      orientation: 'red',
      root: tree,
    });
    assert.ok(added.ok);
    assert.equal(
      (added.chapter.i18n as { en?: { name?: string } })?.en?.name,
      'Screen horses beat the central cannon',
    );

    // Translating a chapter must not require restating its base name.
    const translated = await renameChapter(added.chapter.id, user.id, null, {
      en: { name: 'Screen horses' },
      'zh-Hans': { name: '屏风马破当头炮局' },
    });
    assert.ok(translated.ok);
    assert.equal(translated.chapter.name, '屏風馬破當頭包局', 'base name untouched');
    assert.equal(
      (translated.chapter.i18n as { 'zh-Hans'?: { name?: string } })['zh-Hans']?.name,
      '屏风马破当头炮局',
    );

    // A meta update that omits i18n leaves existing translations alone.
    const meta = await updateStudyMeta(created.id, user.id, { visibility: 'public' });
    assert.ok(meta.ok);
    assert.equal(
      (meta.study.i18n as { en?: { name?: string } })?.en?.name,
      'Secret in the Tangerine',
    );
  });

  test('a study with no translations reads back an empty overlay', async () => {
    const user = await makeUser('i18n-none');
    const created = await makeStudy(user.id);
    assert.ok(created);
    assert.deepEqual(created.i18n, {});
    assert.deepEqual(created.chapters[0]!.i18n, {});
  });
  test('a chapter PATCH carrying both a tree and translations applies both', async () => {
    // Regression: the route saved the tree and returned, silently dropping the
    // i18n in the same body — a 200 that wrote half the payload.
    const user = await makeUser('i18n-combined');
    const created = await createStudy({
      ownerId: user.id,
      name: '橘中秘',
      description: '',
      visibility: 'private',
      chapter: { name: '大列手砲局', variant: 'xiangqi', orientation: 'red', root: tree },
    });
    assert.ok(created);
    const chapter = created.chapters[0]!;

    const meta = await renameChapter(chapter.id, user.id, null, {
      'zh-Hans': { name: '大列手炮局' },
    });
    assert.ok(meta.ok);
    const newTree = { version: 1, root: { children: [{ uci: 'h3e3', children: [] }] } };
    const saved = await updateChapterTree(chapter.id, user.id, { root: newTree });
    assert.ok(saved.ok);
    assert.equal(
      (saved.chapter.i18n as { 'zh-Hans'?: { name?: string } })['zh-Hans']?.name,
      '大列手炮局',
      'a later tree save must not clear translations',
    );
    assert.deepEqual(saved.chapter.root, newTree);
  });

  const HOUR = 3_600_000;
  const at = (hours: number) => new Date(Date.now() + hours * HOUR);

  /** A study made `age` hours ago, with the visibility and release it is given. */
  async function makeScheduled(
    ownerId: string,
    name: string,
    opts: { age: number; visibility: StudyVisibility; releaseAt?: Date },
  ) {
    const study = await createStudy({
      ownerId,
      name,
      description: '',
      visibility: opts.visibility,
      releaseAt: opts.releaseAt ?? null,
      chapter: { name: 'Chapter 1', variant: 'xiangqi', orientation: 'red', root: tree },
    });
    assert.ok(study);
    await getPool().query('UPDATE studies SET created_at = $2 WHERE id = $1', [
      study.id,
      at(-opts.age),
    ]);
    return study;
  }
  const publicNames = async () => (await listTopPublicStudies()).map((study) => study.name);

  test('a study scheduled for later reads as unlisted and no list shows it', async () => {
    const owner = await makeUser('release-future');
    const study = await makeScheduled(owner.id, 'Scheduled', {
      age: 1,
      visibility: 'unlisted',
      releaseAt: at(24),
    });
    assert.equal((await getStudyById(study.id))?.visibility, 'unlisted');
    assert.deepEqual(await publicNames(), []);
    assert.equal(await setStudyLike(study.id, owner.id, true), null);
    assert.deepEqual(await setStudyFeatured(study.id, true), { ok: false, error: 'not_public' });
  });

  test('a released study is public everywhere and enters the list at its release', async () => {
    const owner = await makeUser('release-past');
    const fan = await makeUser('release-past-fan');
    // Made first, released after "Between" was made and before "Newest" was.
    const study = await makeScheduled(owner.id, 'Released', {
      age: 72,
      visibility: 'unlisted',
      releaseAt: at(-2),
    });
    await makeScheduled(owner.id, 'Between', { age: 24, visibility: 'public' });
    assert.deepEqual(await publicNames(), ['Released', 'Between']);
    await makeScheduled(owner.id, 'Newest', { age: 1, visibility: 'public' });
    assert.deepEqual(await publicNames(), ['Newest', 'Released', 'Between']);

    assert.equal((await getStudyById(study.id))?.visibility, 'public');
    assert.equal((await setStudyLike(study.id, fan.id, true))?.likeCount, 1);
    assert.deepEqual(
      (await listFavoriteStudies(fan.id)).map((entry) => entry.id),
      [study.id],
    );
    assert.ok((await setStudyFeatured(study.id, true)).ok);
    // An edit that leaves visibility alone keeps the release and the staff pick.
    await updateStudyMeta(study.id, owner.id, { description: 'edited' });
    assert.deepEqual(
      (await listFeaturedStudies()).map((entry) => [entry.id, entry.visibility]),
      [[study.id, 'public']],
    );
  });

  test('a private study never turns public through a release time', async () => {
    const owner = await makeUser('release-private');
    const study = await makeScheduled(owner.id, 'Private', {
      age: 24,
      visibility: 'private',
      releaseAt: at(-1),
    });
    assert.equal((await getStudyById(study.id))?.visibility, 'private');
    assert.deepEqual(await publicNames(), []);
    assert.equal(await setStudyLike(study.id, owner.id, true), null);
    assert.deepEqual(await setStudyFeatured(study.id, true), { ok: false, error: 'not_public' });
  });

  test('a visibility write clears the release unless the same write sets it', async () => {
    const owner = await makeUser('release-clear');
    const study = await makeScheduled(owner.id, 'Released', {
      age: 24,
      visibility: 'unlisted',
      releaseAt: at(-1),
    });
    assert.ok((await setStudyFeatured(study.id, true)).ok);

    // Hiding a released study must hide it: a kept release would show it still.
    await updateStudyMeta(study.id, owner.id, { visibility: 'unlisted' });
    const hidden = await getStudyById(study.id);
    assert.deepEqual(
      [hidden?.visibility, hidden?.releaseAt, hidden?.featuredAt],
      ['unlisted', null, null],
    );
    assert.deepEqual(await publicNames(), []);

    const later = at(48);
    await updateStudyMeta(study.id, owner.id, { visibility: 'unlisted', releaseAt: later });
    const scheduled = await getStudyById(study.id);
    assert.deepEqual([scheduled?.visibility, scheduled?.releaseAt], ['unlisted', later]);

    await updateStudyMeta(study.id, owner.id, { releaseAt: null });
    assert.equal((await getStudyById(study.id))?.releaseAt, null);
  });

  // #1453: the sitemap re-renders a study only when its version moves, and a
  // chapter rename moves only the chapter's updated_at.
  test('a study chapter version moves on a chapter-only edit and a new chapter', async () => {
    const owner = await makeUser('sitemap-version');
    const study = await makeStudy(owner.id);
    assert.ok(study);
    const other = await makeStudy(owner.id, 'Other');
    assert.ok(other);
    const before = await listStudyChapterVersions([study.id, other.id, 'missing']);
    assert.deepEqual([...before.keys()].sort(), [study.id, other.id].sort());
    assert.deepEqual(await listStudyChapterVersions([study.id, other.id]), before);

    const renamed = await renameChapter(study.chapters[0]!.id, owner.id, 'Renamed');
    assert.ok(renamed.ok);
    const afterRename = await listStudyChapterVersions([study.id, other.id]);
    assert.notEqual(afterRename.get(study.id), before.get(study.id));
    assert.equal(afterRename.get(other.id), before.get(other.id));

    const added = await addChapter(other.id, owner.id, {
      name: 'Chapter 2',
      variant: 'xiangqi',
      orientation: 'red',
      root: tree,
    });
    assert.ok(added.ok);
    assert.notEqual(
      (await listStudyChapterVersions([other.id])).get(other.id),
      afterRename.get(other.id),
    );
    assert.deepEqual(await listStudyChapterVersions([]), new Map());
  });
});
