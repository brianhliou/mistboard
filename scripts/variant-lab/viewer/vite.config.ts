// The variant lab's local game viewer: `npm run lab:view`. Not part of the
// site and never built or deployed; it serves the lab's result files from
// docs-private (or LAB_OUT) to a page that mounts the site's own game card.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..', '..');
const OUT = process.env.LAB_OUT ?? defaultOut();

/** docs-private exists only in the main checkout, so a worktree reads that one. */
function defaultOut(): string {
  const local = join(REPO, 'docs-private', 'variant-lab', 'out');
  if (existsSync(local)) return local;
  try {
    const common = execFileSync('git', ['-C', REPO, 'rev-parse', '--git-common-dir'], {
      encoding: 'utf8',
    }).trim();
    return join(dirname(resolve(REPO, common)), 'docs-private', 'variant-lab', 'out');
  } catch {
    return local;
  }
}
const MAX_BYTES = 5_000_000;
const SAFE = /^[a-z0-9][a-z0-9._-]*$/i;

function labData(): Plugin {
  return {
    name: 'lab-data',
    configureServer(server) {
      server.middlewares.use('/lab-data', (req, res) => {
        const send = (status: number, body: unknown) => {
          res.statusCode = status;
          res.setHeader('content-type', 'application/json');
          res.end(typeof body === 'string' ? body : JSON.stringify(body));
        };
        const parts = (req.url ?? '/').split('?')[0]!.split('/').filter(Boolean);
        if (!existsSync(OUT))
          return send(500, { error: `no lab output folder at ${OUT}; set LAB_OUT` });
        if (parts.length === 0) {
          // Every result file that holds games with their moves.
          const files: unknown[] = [];
          for (const variant of readdirSync(OUT)) {
            const dir = join(OUT, variant);
            if (!SAFE.test(variant) || !statSync(dir).isDirectory()) continue;
            for (const name of readdirSync(dir)) {
              const file = join(dir, name);
              if (!name.endsWith('.json') || !SAFE.test(name)) continue;
              if (statSync(file).size > MAX_BYTES) continue;
              try {
                const data = JSON.parse(readFileSync(file, 'utf8'));
                const games = Array.isArray(data.games) ? data.games : [];
                if (games.length === 0 || !Array.isArray(games[0].moves)) continue;
                files.push({
                  variant,
                  name,
                  games: games.length,
                  start: typeof data.start === 'string',
                  modified: statSync(file).mtimeMs,
                });
              } catch {
                // Not a result file.
              }
            }
          }
          return send(200, { out: OUT, files });
        }
        const [variant, name] = parts;
        if (parts.length !== 2 || !SAFE.test(variant!) || !SAFE.test(name!))
          return send(400, { error: 'bad path' });
        const file = join(OUT, variant!, name!);
        if (!existsSync(file)) return send(404, { error: 'no such file' });
        return send(200, readFileSync(file, 'utf8'));
      });
    },
  };
}

export default defineConfig({
  root: HERE,
  publicDir: join(REPO, 'apps', 'web', 'public'),
  plugins: [labData()],
  resolve: {
    // The kernel from source, so a rule changed on this branch replays as changed.
    alias: [
      {
        find: /^@mistboard\/game$/,
        replacement: join(REPO, 'packages', 'game', 'src', 'index.ts'),
      },
    ],
  },
  server: {
    port: Number(process.env.LAB_VIEW_PORT ?? 3090),
    strictPort: true,
    host: '127.0.0.1',
    fs: { allow: [REPO] },
  },
});
