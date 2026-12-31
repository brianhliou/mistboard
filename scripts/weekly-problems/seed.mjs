/**
 * Put the first N weekly problems in the "Weekly problems" study, one
 * guess-the-move chapter each, from scripts/data/weekly-problems.json.
 *
 *   DATABASE_URL=... node scripts/weekly-problems/seed.mjs --through <n>
 *     --email <owner> [--write] [--visibility public] [--app <repo>]
 *
 * Run it once a week with the next N. It makes the study on the first run and
 * after that only adds what is missing: the emails link to chapter ids, so a
 * chapter is never deleted and remade. Dry run unless `--write`. Every problem
 * is proved again first, and one unsound problem stops the run.
 *
 * Needs built packages: npm run build --workspace @mistboard/game, then server.
 */
import { fileURLToPath } from 'node:url';
import { buildChapter, planSeed, STUDY } from './chapter.mjs';
import { checkProblem, checkTexts, loadProblems } from './check.mjs';

const argv = process.argv;
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const write = argv.includes('--write');
const app = arg('app', fileURLToPath(new URL('../..', import.meta.url))).replace(/\/$/, '');
const visibility = arg('visibility', 'public');
const email = arg('email');
const through = Number(arg('through'));

const { problems } = loadProblems();
for (const problem of problems) {
  const faults = [...checkProblem(problem).faults, ...checkTexts(problem)];
  if (faults.length > 0) throw new Error(`${problem.id}: ${faults.join('; ')}`);
}
console.log(`${STUDY.name}: ${problems.length} problems proved`);
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
if (!email) throw new Error('--email <owner> is required');
const studies = await import(`${app}/apps/server/dist/persistence-studies.js`);
const { findUserByEmail } = await import(`${app}/apps/server/dist/persistence-accounts.js`);
const { init } = await import(`${app}/apps/server/dist/persistence-db.js`);
if (!studies.isStudyVisibility(visibility)) throw new Error(`bad visibility ${visibility}`);
await init(process.env.DATABASE_URL);

const owner = await findUserByEmail(email);
if (!owner) throw new Error('no account found for that email');
const existing = await studies.getStudyBySlug(STUDY.slug);
if (existing && existing.ownerId !== owner.id) throw new Error('that study has another owner');
const plan = planSeed(existing?.chapters ?? null, problems, through);
console.log(plan.create ? `new study (${visibility})` : `study ${existing.id}`);
for (const problem of plan.add) console.log(`  add: ${problem.title.en}`);
if (plan.hide.length > 0) console.log(`  hide the solution of ${plan.hide.length}`);
if (!write) {
  console.log('dry run: nothing written (pass --write)');
  process.exit(0);
}

const hide = async (id) => {
  const set = await studies.setChapterGamebook(id, owner.id, true);
  if (!set.ok) throw new Error(`setChapterGamebook ${id}: ${set.error}`);
};
for (const id of plan.hide) await hide(id);
let study = existing;
const add = [...plan.add];
if (plan.create) {
  // Private until its solution is hidden.
  study = await studies.createStudy({
    ...STUDY,
    ownerId: owner.id,
    visibility: 'private',
    chapter: buildChapter(add.shift()),
  });
  if (!study) throw new Error('createStudy returned null');
  await hide(study.chapters[0].id);
}
for (const problem of add) {
  const added = await studies.addChapter(study.id, owner.id, buildChapter(problem));
  if (!added.ok) throw new Error(`addChapter ${problem.id}: ${added.error}`);
  await hide(added.chapter.id);
}
if (plan.create) {
  const shown = await studies.updateStudyMeta(study.id, owner.id, { visibility });
  if (!shown.ok) throw new Error(`updateStudyMeta: ${shown.error}`);
}
const done = await studies.getStudyBySlug(STUDY.slug);
console.log(`${STUDY.slug} (${done.visibility})`);
for (const [i, chapter] of done.chapters.entries()) {
  console.log(`  ${i + 1}. ${chapter.name}: /study/${done.id}/${chapter.id}`);
}
process.exit(0);
