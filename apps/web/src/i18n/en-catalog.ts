// The English source strings, every domain merged: the fallback for every
// lookup and the compile-time key authority (I18nKey in catalog.ts is
// `keyof typeof EN`).
//
// Dev, tests, SSR and the prerender read this module as written. The client
// production build does not ship it whole (#1404): scripts/en-catalog-split.mjs
// swaps this module for a shared object, `globalThis.__mbEn`, and prepends to
// each emitted chunk the English strings that chunk's code names, so a route
// downloads only the copy it can show. Nothing here may change at runtime: the
// split reads this map at build time through tsx.
import { EN_ACCOUNT } from './catalogs/account.js';
import { EN_COMMUNITY } from './catalogs/community.js';
import { EN_CONTENT } from './catalogs/content.js';
import { EN_EDITOR } from './catalogs/editor.js';
import { EN_PLAY } from './catalogs/play.js';
import { EN_REVIEW } from './catalogs/review.js';
import { EN_SHELL } from './catalogs/shell.js';

export const EN = {
  ...EN_SHELL,
  ...EN_CONTENT,
  ...EN_ACCOUNT,
  ...EN_COMMUNITY,
  ...EN_PLAY,
  ...EN_REVIEW,
  ...EN_EDITOR,
} as const;
