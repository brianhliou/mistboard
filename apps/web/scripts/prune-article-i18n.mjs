// Remove article dictionary entries whose English source string no longer
// exists anywhere in the article catalog. Coverage tests prevent new orphans;
// this command is the mechanical cleanup path after English copy changes.
import { promises as fs } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import { pruneDictionaryEntries } from './prune-dictionary.mjs';

const window = new Window();
globalThis.window = window;
globalThis.document = window.document;

const __dirname = dirname(fileURLToPath(import.meta.url));
const sourcePath = resolve(__dirname, '..', 'src', 'article-i18n.ts');
const server = await createServer({
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
});

try {
  const { articles } = await server.ssrLoadModule('/src/articles-data.ts');
  const { articleTranslationSourceStrings } = await server.ssrLoadModule('/src/article-prose.ts');
  const { ARTICLE_LANGS, translationKeys } = await server.ssrLoadModule('/src/article-i18n.ts');
  const liveStrings = articleTranslationSourceStrings(articles);

  const orphanKeys = new Set(
    ARTICLE_LANGS.flatMap((lang) => translationKeys(lang).filter((key) => !liveStrings.has(key))),
  );
  if (orphanKeys.size === 0) {
    console.log('article translations already clean: 0 orphaned source strings');
    process.exitCode = 0;
  } else {
    const source = await fs.readFile(sourcePath, 'utf-8');
    const { source: updated, removed } = pruneDictionaryEntries(source, orphanKeys, [
      'ZH_HANS',
      'ZH_HANT',
    ]);
    const foundKeys = new Set(removed);
    const missingFromSource = [...orphanKeys].filter((key) => !foundKeys.has(key));
    if (missingFromSource.length > 0) {
      throw new Error(`could not locate ${missingFromSource.length} orphaned key(s) in source`);
    }

    await fs.writeFile(sourcePath, updated, 'utf-8');
    console.log(
      `pruned ${orphanKeys.size} orphaned source string(s) across ${removed.length} dictionary entries`,
    );
  }
} finally {
  await server.close();
}
