import { promises as fs } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin, type ResolvedConfig } from 'vitest/config';
import { enCatalogSplit } from './scripts/en-catalog-split.mjs';
import { homeCriticalPathGuard, homePackageChunking } from './scripts/home-critical-path.mjs';
import { posthogSourcemaps } from './scripts/posthog-sourcemaps.mjs';
import {
  DEV_PUBLIC_STUDIES_ORIGIN,
  localStudyMissing,
  PUBLIC_STUDY_REQUEST_HEADERS,
  publicStudiesEnabled,
  publicStudyFallbackUrl,
} from './src/dev-study-fallback';
import { INCLUDE_DEV_PUBLIC_ARTIFACTS_ENV, shouldCopyPublicAsset } from './src/public-assets';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEV_API_URL = process.env.MISTBOARD_DEV_API_URL ?? 'http://127.0.0.1:3001';
const DEV_PUBLIC_STUDIES = publicStudiesEnabled(process.env);
const DEV_PUBLIC_STUDIES_FROM =
  process.env.MISTBOARD_DEV_PUBLIC_STUDIES_ORIGIN ?? DEV_PUBLIC_STUDIES_ORIGIN;
const FEEDBACK_FILE = resolve(
  __dirname,
  '..',
  '..',
  'research',
  'python-fow-lab',
  'feedback',
  'annotations.jsonl',
);

function devWebSocketUrlForApiUrl(apiUrl: string): string | null {
  try {
    const url = new URL(apiUrl);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.pathname = '';
    url.search = '';
    url.hash = '';
    return url.toString().replace(/\/$/, '');
  } catch {
    return null;
  }
}

// Cross-origin isolate the dev server so the review board's local engines
// (Fairy-Stockfish, Pikafish, PikaJieQi WASM threads) can allocate a
// SharedArrayBuffer. require-corp, the same COEP prod sends: WebKit ignores
// credentialless, so a credentialless dev server can never show the engine on
// iPhone/iPad or Safari (#276). In prod the server scopes these headers to the
// review routes (server-http.ts). In dev they cover every response except
// article documents: third-party Bilibili frames cannot opt into our COEP,
// so those documents must stay non-isolated to preview them as in production.
// Scripts and engine assets keep isolation even when loaded by an article.
//
// A middleware, not `server.headers`: Vite's static handler answers a
// revalidation with a bare 304 that drops `server.headers`, and WebKit judges a
// worker's COEP from that 304. Fairy-Stockfish spawns its pthread workers one
// after another from the same URL, so the second spawn revalidated, came back
// without COEP, and was refused ("Worker load was blocked by
// Cross-Origin-Embedder-Policy"): the engine never started in WebKit on dev,
// while prod, whose 304s carry the headers, was fine. Headers set here survive
// every later writeHead, 304 included.
function crossOriginIsolationPlugin(): Plugin {
  return {
    name: 'mistboard-cross-origin-isolation',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = (req.url ?? '').split('?')[0];
        const articleDocument =
          (req.method === 'GET' || req.method === 'HEAD') &&
          req.headers.accept?.includes('text/html') &&
          /^\/(?:zh-han[st]\/)?(?:blog|rules)\/[a-z0-9-]+\/?$/.test(pathname);
        if (articleDocument) {
          next();
          return;
        }
        res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
        res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
        next();
      });
    },
  };
}

function annotationsApiPlugin(): Plugin {
  return {
    name: 'mistboard-annotations-api',
    configureServer(server) {
      server.middlewares.use('/api/annotations', async (req, res) => {
        try {
          if (req.method === 'GET') {
            const text = await fs.readFile(FEEDBACK_FILE, 'utf-8').catch(() => '');
            const items = text
              .split('\n')
              .filter((line) => line.trim().length > 0)
              .map((line) => JSON.parse(line));
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ annotations: items, file: FEEDBACK_FILE }));
            return;
          }
          if (req.method === 'POST') {
            const chunks: Buffer[] = [];
            for await (const chunk of req) chunks.push(chunk as Buffer);
            const body = Buffer.concat(chunks).toString('utf-8');
            const data = JSON.parse(body);
            await fs.mkdir(dirname(FEEDBACK_FILE), { recursive: true });
            await fs.appendFile(FEEDBACK_FILE, `${JSON.stringify(data)}\n`, 'utf-8');
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ ok: true }));
            return;
          }
          if (req.method === 'PUT') {
            // Update an existing annotation by `id`. Re-write the file with
            // the matching row replaced; if no match, append.
            const chunks: Buffer[] = [];
            for await (const chunk of req) chunks.push(chunk as Buffer);
            const body = Buffer.concat(chunks).toString('utf-8');
            const updated = JSON.parse(body);
            if (typeof updated.id !== 'string') {
              res.statusCode = 400;
              res.end(JSON.stringify({ error: 'missing_id' }));
              return;
            }
            const existing = await fs.readFile(FEEDBACK_FILE, 'utf-8').catch(() => '');
            const lines = existing.split('\n').filter((l) => l.trim().length > 0);
            let replaced = false;
            const nextLines = lines.map((line) => {
              const row = JSON.parse(line);
              if (row.id === updated.id) {
                replaced = true;
                return JSON.stringify(updated);
              }
              return line;
            });
            if (!replaced) nextLines.push(JSON.stringify(updated));
            await fs.mkdir(dirname(FEEDBACK_FILE), { recursive: true });
            await fs.writeFile(FEEDBACK_FILE, `${nextLines.join('\n')}\n`, 'utf-8');
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ ok: true, updated: replaced, appended: !replaced }));
            return;
          }
          res.statusCode = 405;
          res.end(JSON.stringify({ error: 'method_not_allowed' }));
        } catch (err) {
          res.statusCode = 500;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ error: (err as Error).message }));
        }
      });
    },
  };
}

function devApiProxyPlugin(): Plugin {
  return {
    name: 'mistboard-dev-api-proxy',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        // /og/ too: the per-game images the Share & export tab downloads are
        // drawn by the server, which owns that path in production. /x/ is the
        // server's short-link redirect (x-short-links.ts), same reason.
        if (
          !req.url?.startsWith('/api/') &&
          !req.url?.startsWith('/og/') &&
          !req.url?.startsWith('/x/')
        ) {
          next();
          return;
        }
        if (req.url.startsWith('/api/annotations')) {
          next();
          return;
        }
        const target = new URL(req.url, DEV_API_URL);
        const transport = target.protocol === 'https:' ? https : http;
        const proxyReq = transport.request(
          target,
          {
            method: req.method,
            headers: {
              ...req.headers,
              host: target.host,
            },
          },
          (proxyRes) => {
            // A study the local server lacks is read from the public site, so
            // an article's study embeds preview locally (dev-study-fallback.ts:
            // anonymous GET of public studies only; a local study always wins).
            const publicUrl = DEV_PUBLIC_STUDIES
              ? publicStudyFallbackUrl(req.method, req.url, DEV_PUBLIC_STUDIES_FROM)
              : null;
            if (publicUrl && localStudyMissing(proxyRes.statusCode ?? 502)) {
              proxyRes.resume();
              void servePublicStudy(publicUrl, res);
              return;
            }
            res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
            proxyRes.pipe(res);
          },
        );
        proxyReq.on('error', () => {
          if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'dev_api_proxy_failed' }));
        });
        req.pipe(proxyReq);
      });
    },
  };
}

/** Answer a local study read with the public site's copy, headers trimmed to
 *  the body's type and marked so a reader of the network tab can tell. */
async function servePublicStudy(url: string, res: http.ServerResponse) {
  try {
    const upstream = await fetch(url, { headers: { ...PUBLIC_STUDY_REQUEST_HEADERS } });
    const body = Buffer.from(await upstream.arrayBuffer());
    res.writeHead(upstream.status, {
      'content-type': upstream.headers.get('content-type') ?? 'application/json',
      'cache-control': 'no-store',
      'x-mistboard-dev-source': new URL(url).origin,
    });
    res.end(body);
  } catch {
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'dev_public_study_failed' }));
  }
}

function copyFilteredPublicDirPlugin(): Plugin {
  let resolvedConfig: ResolvedConfig;

  return {
    name: 'mistboard-filtered-public-dir',
    apply: 'build',
    configResolved(config) {
      resolvedConfig = config;
    },
    async writeBundle() {
      const publicDir = resolvedConfig.publicDir;
      if (!publicDir) return;

      const outDir = resolve(resolvedConfig.root, resolvedConfig.build.outDir);
      const includeDevPublicArtifacts = process.env[INCLUDE_DEV_PUBLIC_ARTIFACTS_ENV] === '1';
      await fs.cp(publicDir, outDir, {
        recursive: true,
        dereference: false,
        filter: (src) => {
          const publicRelativePath = relative(publicDir, src);
          return shouldCopyPublicAsset(publicRelativePath, includeDevPublicArtifacts);
        },
      });
    },
  };
}

export default defineConfig(({ command }) => {
  const packageChunking = homePackageChunking();
  const derivedDevWebSocketUrl =
    command === 'serve' && !process.env.VITE_MISTBOARD_WS_URL && process.env.MISTBOARD_DEV_API_URL
      ? devWebSocketUrlForApiUrl(DEV_API_URL)
      : null;

  return {
    server: {
      host: process.env.MISTBOARD_DEV_LAN === '1' ? '0.0.0.0' : '127.0.0.1',
      strictPort: true,
    },
    plugins: [
      crossOriginIsolationPlugin(),
      annotationsApiPlugin(),
      devApiProxyPlugin(),
      copyFilteredPublicDirPlugin(),
      homeCriticalPathGuard(),
      packageChunking.plugin,
      // Each chunk carries the English strings its code names (#1404).
      enCatalogSplit(),
      ...posthogSourcemaps({ command, cwd: __dirname }),
    ],
    build: {
      sourcemap: 'hidden',
      copyPublicDir: false,
      // Emitted to dist/.vite/manifest.json; the prerender step reads it to bake
      // route-chunk CSS + modulepreload links into the prerendered pages, so
      // their first paint is fully styled (no FOUC before the JS chunks land).
      manifest: true,
      // Two chunks for the shared game and board-render packages, so deep
      // imports keep the home page lean without splitting the packages into a
      // chunk per route (#1404; scripts/home-critical-path.mjs).
      rolldownOptions: { output: { codeSplitting: packageChunking.codeSplitting } },
    },
    ...(derivedDevWebSocketUrl
      ? {
          define: {
            'import.meta.env.VITE_MISTBOARD_WS_URL': JSON.stringify(derivedDevWebSocketUrl),
          },
        }
      : {}),
    test: {
      environment: 'happy-dom',
      setupFiles: ['./src/test-setup.ts'],
      // Above vitest's 5s default. A test that opens with `await import()` is
      // charged the whole cold module graph, and the heavy ones cost ~850ms on
      // an idle machine; across 260+ files on parallel workers that blew the
      // 5s budget and failed a release, while the same file passed alone and
      // on a warm rerun. The files that use vi.doMock + vi.resetModules cannot
      // avoid importing per test, so the budget is the only lever for them.
      // Kept at 15s, not higher, so a genuinely hung test still fails fast.
      testTimeout: 15_000,
      include: ['src/**/*.test.ts'],
    },
  };
});
