/**
 * Seed the "Weekly problems" study: one guess-the-move chapter per problem in
 * scripts/data/weekly-problems.json.
 *
 *   DATABASE_URL=... node scripts/weekly-problems/seed.mjs --email <owner> [--write]
 *     [--visibility unlisted] [--app <repo>]
 *
 * Dry run unless `--write`. Unlisted unless told otherwise. Every problem is
 * proved again first, and one unsound problem stops the whole seed.
 *
 * It only creates. The emails link to chapter ids, so a study that exists is
 * never deleted and remade; edit its chapters in place instead.
 *
 * Needs built packages: npm run build --workspace @mistboard/game, then server.
 */
import { fileURLToPath } from 'node:url';
import { buildChapter, STUDY } from './chapter.mjs';
import { checkProblem, checkTexts, loadProblems } from './check.mjs';

const argv = process.argv;
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const write = argv.includes('--write');
const app = arg('app', fileURLToPath(new URL('../..', import.meta.url))).replace(/\/$/, '');
const visibility = arg('visibility', 'unlisted');
const email = arg('email');

const { problems } = loadProblems();
for (const problem of problems) {
  const faults = [...checkProblem(problem).faults, ...checkTexts(problem)];
  if (faults.length > 0) throw new Error(`${problem.id}: ${faults.join('; ')}`);
}
const chapters = problems.map(buildChapter);
console.log(`${STUDY.name} (${STUDY.slug}, ${visibility}): ${chapters.length} chapters proved`);
for (const [i, chapter] of chapters.entries()) {
  console.log(`  ${i + 1}. ${chapter.name} / ${chapter.i18n['zh-Hans'].name}`);
}
if (!write) {
  console.log('dry run: nothing written (pass --write)');
  process.exit(0);
}

if (!email) throw new Error('--email <owner> is required with --write');
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
const studies = await import(`${app}/apps/server/dist/persistence-studies.js`);
const { findUserByEmail } = await import(`${app}/apps/server/dist/persistence-accounts.js`);
const { getPool, init } = await import(`${app}/apps/server/dist/persistence-db.js`);
if (!studies.isStudyVisibility(visibility)) throw new Error(`bad visibility ${visibility}`);
await init(process.env.DATABASE_URL);

const owner = await findUserByEmail(email);
if (!owner) throw new Error('no account found for that email');
const { rows } = await getPool().query('SELECT id FROM studies WHERE slug = $1', [STUDY.slug]);
if (rows.length > 0) throw new Error(`already seeded as ${rows[0].id}; edit its chapters in place`);

const [first, ...rest] = chapters;
const study = await studies.createStudy({
  ...STUDY,
  ownerId: owner.id,
  visibility,
  chapter: first,
});
if (!study) throw new Error('createStudy returned null');
const ids = [study.chapters[0].id];
for (const chapter of rest) {
  const added = await studies.addChapter(study.id, owner.id, chapter);
  if (!added.ok) throw new Error(`addChapter ${chapter.name}: ${added.error}`);
  ids.push(added.chapter.id);
}
for (const id of ids) {
  const set = await studies.setChapterGamebook(id, owner.id, true);
  if (!set.ok) throw new Error(`setChapterGamebook ${id}: ${set.error}`);
}
console.log(`created /study/${study.id}`);
for (const [i, id] of ids.entries()) console.log(`  ${i + 1}. /study/${study.id}/${id}`);
process.exit(0);
