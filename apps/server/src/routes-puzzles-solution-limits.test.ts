// #1457: every route that hands out a puzzle's solution is rate limited.
//
// The documented routes come from the OpenAPI document: a walker finds every
// 2xx response whose schema (through $ref, allOf/oneOf/anyOf, properties and
// items) carries a `solution` property, and each one is hammered from a fresh
// address until it answers 429. Routes the document leaves out (the reveal,
// and Streak's run-ending miss) are listed by hand below.
//
// Planted failures: a document that hides `solution` behind a $ref, an allOf
// and an array must be found, and a handler with no limiter must fail the
// probe. Blind spot, named: the probe runs persistence-off, so it exercises
// the per-IP limiter; the per-account limiter needs a signed-in session and is
// covered only by reading the route.

import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import test from 'node:test';
import { buildOpenApiDocument } from './openapi.js';
import { getPuzzleStore } from './puzzle-store.js';
import type { HttpApiContext } from './routes/lib.js';
import { tryHandle } from './routes/puzzles.js';

type Json = Record<string, unknown>;

/** `METHOD /path` for every documented 2xx response that can carry a `solution`. */
export function solutionRoutes(doc: Json): string[] {
  const schemas = ((doc.components as Json | undefined)?.schemas ?? {}) as Json;
  const carries = (schema: unknown, seen: Set<string>): boolean => {
    if (!schema || typeof schema !== 'object') return false;
    const node = schema as Json;
    if (typeof node.$ref === 'string') {
      const name = node.$ref.replace('#/components/schemas/', '');
      if (seen.has(name)) return false;
      return carries(schemas[name], new Set([...seen, name]));
    }
    const properties = (node.properties ?? {}) as Json;
    if (Object.hasOwn(properties, 'solution')) return true;
    return [
      ...Object.values(properties),
      ...(['allOf', 'oneOf', 'anyOf'] as const).flatMap((key) =>
        Array.isArray(node[key]) ? (node[key] as unknown[]) : [],
      ),
      node.items,
      node.additionalProperties,
    ].some((child) => carries(child, seen));
  };
  const found: string[] = [];
  for (const [path, item] of Object.entries((doc.paths ?? {}) as Json)) {
    for (const [method, operation] of Object.entries(item as Json)) {
      const responses = ((operation as Json).responses ?? {}) as Json;
      const leaks = Object.entries(responses).some(
        ([status, response]) =>
          status.startsWith('2') &&
          Object.values(((response as Json).content ?? {}) as Json).some((media) =>
            carries((media as Json).schema, new Set()),
          ),
      );
      if (leaks) found.push(`${method.toUpperCase()} ${path}`);
    }
  }
  return found;
}

type Handler = (request: IncomingMessage, response: ServerResponse, url: URL) => Promise<boolean>;

const routeHandler: Handler = (request, response, url) =>
  tryHandle({} as HttpApiContext, request, response, url.pathname, url);

let nextAddress = 1;

/** Sends up to `budget` requests from one fresh address; true once one is refused with 429. */
async function hitsRateLimit(
  handler: Handler,
  method: string,
  path: string,
  body: unknown,
  budget: number,
): Promise<boolean> {
  const remoteAddress = `10.57.${Math.floor(nextAddress / 250)}.${nextAddress++ % 250}`;
  const url = new URL(path, 'http://localhost');
  for (let i = 0; i < budget; i++) {
    const raw = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const request = {
      method,
      headers: raw ? { 'content-type': 'application/json' } : {},
      socket: { remoteAddress },
      async *[Symbol.asyncIterator]() {
        if (raw) yield raw;
      },
    } as unknown as IncomingMessage;
    let status: number | null = null;
    const response = {
      writeHead(code: number) {
        status = code;
        return response;
      },
      setHeader() {},
      end() {
        return response;
      },
    } as unknown as ServerResponse;
    assert.equal(await handler(request, response, url), true, `${method} ${path} not handled`);
    if (status === 429) return true;
  }
  return false;
}

// Generous enough for the per-IP limit (300 a minute) plus slack.
const BUDGET = 400;

// Solution-bearing routes the OpenAPI document does not describe.
const UNDOCUMENTED_SOLUTION_ROUTES = ['POST /api/puzzles/{id}/reveal', 'POST /api/puzzles/streak'];

async function probeBody(route: string): Promise<{ path: string; body: unknown }> {
  const puzzle = (await getPuzzleStore()).puzzles.find((p) => p.variant === 'xiangqi')!;
  const [, path] = route.split(' ') as [string, string];
  if (route === 'POST /api/puzzles/streak') {
    // A well-formed move on a run that does not exist: the limiter answers
    // before the run lookup, so a limited route reaches 429 without a run.
    return {
      path,
      body: {
        action: 'move',
        runId: '00000000-0000-4000-8000-000000000000',
        puzzleId: puzzle.id,
        move: { from: 'a0', to: 'a1' },
      },
    };
  }
  return {
    path: path.replace('{id}', encodeURIComponent(puzzle.id)),
    body: route.startsWith('POST') ? { mode: 'solution', rated: false } : undefined,
  };
}

test('the walker finds a solution hidden behind $ref, allOf and an array (planted)', () => {
  const planted = {
    paths: {
      '/planted/leak': {
        get: {
          responses: {
            '200': {
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      rows: { type: 'array', items: { $ref: '#/components/schemas/A' } },
                    },
                  },
                },
              },
            },
          },
        },
      },
      '/planted/clean': {
        get: {
          responses: {
            '200': {
              content: { 'application/json': { schema: { $ref: '#/components/schemas/C' } } },
            },
            // An error body that names a solution is not a leak of one.
            '404': {
              content: {
                'application/json': {
                  schema: { type: 'object', properties: { solution: { type: 'string' } } },
                },
              },
            },
          },
        },
      },
    },
    components: {
      schemas: {
        A: { allOf: [{ $ref: '#/components/schemas/C' }, { $ref: '#/components/schemas/B' }] },
        B: { type: 'object', properties: { solution: { type: 'array' } } },
        // A self-reference must not loop forever.
        C: { type: 'object', properties: { self: { $ref: '#/components/schemas/C' } } },
      },
    },
  };
  assert.deepEqual(solutionRoutes(planted), ['GET /planted/leak']);
});

test('the probe fails a solution route with no limiter (planted)', async () => {
  const unlimited: Handler = async (_request, response) => {
    response.writeHead(200);
    response.end();
    return true;
  };
  assert.equal(await hitsRateLimit(unlimited, 'GET', '/planted/leak', undefined, BUDGET), false);
});

test('the OpenAPI document lists the detail as its solution route', () => {
  const documented = solutionRoutes(buildOpenApiDocument('http://localhost'));
  assert.ok(documented.includes('GET /api/puzzles/{id}'), documented.join(', '));
  // The daily slot and Storm/Streak previews leave the solution out.
  assert.ok(!documented.includes('GET /api/puzzles/daily'), documented.join(', '));
});

test('every route that serves a solution answers 429 past its limit (#1457)', async () => {
  const routes = [
    ...solutionRoutes(buildOpenApiDocument('http://localhost')),
    ...UNDOCUMENTED_SOLUTION_ROUTES,
  ];
  assert.ok(routes.length >= 3);
  for (const route of routes) {
    const { path, body } = await probeBody(route);
    const method = route.split(' ')[0]!;
    assert.equal(
      await hitsRateLimit(routeHandler, method, path, body, BUDGET),
      true,
      `${route} served ${BUDGET} requests from one address without a 429`,
    );
  }
});

test('the attempt route is limited too (#1457)', async () => {
  const { path } = await probeBody('POST /api/puzzles/{id}/attempt');
  assert.equal(
    await hitsRateLimit(routeHandler, 'POST', path, { moves: [], rated: false }, BUDGET),
    true,
  );
});
