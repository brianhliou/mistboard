// The public HTTP API, described as an OpenAPI 3.1 document.
//
// Served at GET /api/openapi.json and rendered by /api-docs. Hand-authored on
// purpose: the routes are a hand-ordered tryHandle walk with no metadata to
// generate from, so a generator would have nothing to read. What keeps this
// honest is openapi.test.ts, which walks every documented GET through the real
// dispatcher and fails if the server does not claim the path.
//
// Scope is the ANONYMOUS READ surface only: what a curl with no cookie gets.
// Session-gated reads (favourites, inbox, your own studies) and every write are
// deliberately absent; documenting them would promise a contract they do not
// have. Version 0: shapes may change, and the description says so.

import {
  GAMES_SEARCH_DEFAULT_MIN_PLIES,
  RATED_POOL_BASES,
  XIANGQI_MOTIFS,
  XIANGQI_TRAINING_TAGS,
} from '@mistboard/game';
import { listWatchChannels } from './watch-channels.js';

type Schema = Record<string, unknown>;

const ref = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });

const ERROR_RESPONSE = (description: string): Schema => ({
  description,
  content: { 'application/json': { schema: ref('Error') } },
});

const OK = (schema: Schema, description = 'OK'): Schema => ({
  description,
  content: { 'application/json': { schema } },
});

const query = (name: string, schema: Schema, description: string, required = false): Schema => ({
  name,
  in: 'query',
  required,
  schema,
  description,
});

const pathParam = (name: string, description: string): Schema => ({
  name,
  in: 'path',
  required: true,
  schema: { type: 'string' },
  description,
});

const NOT_FOUND = ERROR_RESPONSE('Not found (`not_found`).');
const PERSISTENCE = ERROR_RESPONSE('The database is unavailable (`persistence_disabled`).');

const TIME_CLASS = {
  type: 'string',
  enum: ['bullet', 'blitz', 'rapid', 'classical', 'correspondence'],
  default: 'blitz',
};

const GAME_ID_NOTE =
  'A room id: the last segment of a game’s review URL. This route matches the raw ' +
  'request line, so it takes no query string at all.';

const PROFILE_GAME_COUNTS = {
  type: 'object',
  description:
    'Games each filter lists (they overlap). On the games route: first page only, narrowed by variant, opponent and dates.',
  properties: {
    all: { type: 'integer' },
    wins: { type: 'integer' },
    losses: { type: 'integer' },
    draws: { type: 'integer' },
    rated: { type: 'integer' },
    withPlayers: { type: 'integer' },
    withBots: { type: 'integer' },
  },
};

const CHAMPIONS: Schema = {
  type: 'array',
  description: 'Current champion ladders for a linkable human account; never internal account ids.',
  items: {
    type: 'object',
    required: ['variant', 'timeClass'],
    additionalProperties: false,
    properties: {
      variant: { type: 'string' },
      timeClass: {
        type: 'string',
        enum: ['bullet', 'blitz', 'rapid', 'classical', 'correspondence'],
      },
    },
  },
};

/** Every rating pool the server keeps, from the `rated` spec flags (the same
 *  list the server buckets by), so a new rated variant joins the reference
 *  without a hand edit. Two pool names are not the game's name and get one. */
const RATING_POOL_GLOSS: Readonly<Record<string, string>> = {
  dark_xiangqi: 'Fog Xiangqi',
  fog: 'fog chess',
};
const RATING_POOL_LIST = RATED_POOL_BASES.map((pool) =>
  RATING_POOL_GLOSS[pool] ? `\`${pool}\` (${RATING_POOL_GLOSS[pool]})` : `\`${pool}\``,
).join(', ');

export function buildOpenApiDocument(origin: string): Record<string, unknown> {
  // The rail /watch serves, so retired channels drop out and launched ones
  // appear without an edit here; hidden playtest channels never list.
  const watchChannelIds = listWatchChannels().map((channel) => channel.id);
  const gameRecord: Schema = {
    type: 'object',
    description: 'A finished game as the site lists it.',
    properties: {
      roomId: { type: 'string' },
      variant: { type: 'string', description: 'A game spec id, e.g. `xiangqi`, `dark-chess`.' },
      mode: { type: 'string', enum: ['pvp', 'pve', 'eve', 'imported', 'manual'] },
      result: {
        type: 'string',
        description: '`red-wins`, `black-wins`, `white-wins`, `blue-wins`, `draw`, …',
      },
      termination: { type: 'string' },
      plyCount: { type: 'integer' },
      startedAt: { type: 'string', format: 'date-time' },
      endedAt: { type: 'string', format: 'date-time' },
      whiteName: { type: ['string', 'null'], description: 'First seat (red in xiangqi).' },
      blackName: { type: ['string', 'null'] },
      corpusId: { type: ['string', 'null'] },
      rated: { type: 'boolean' },
      visibility: { type: 'string' },
      timeControl: { type: ['object', 'null'] },
      initialMs: { type: ['integer', 'null'] },
      incrementMs: { type: ['integer', 'null'] },
      participants: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            handle: { type: 'string' },
            champions: CHAMPIONS,
          },
        },
      },
    },
    required: ['roomId', 'variant', 'result', 'termination', 'plyCount'],
  };

  const postgamePlayer: Schema = {
    type: 'object',
    properties: {
      color: { type: 'string', description: 'Seat token: `white` (first mover) or `black`.' },
      name: { type: 'string', description: '`Anonymous` for a seat its owner made private.' },
      rating: { type: ['integer', 'null'] },
      kind: { type: 'string', enum: ['account', 'guest', 'engine'] },
      handle: { type: ['string', 'null'] },
      botId: { type: ['string', 'null'] },
      title: { type: ['string', 'null'] },
      flair: { type: ['string', 'null'] },
      champions: CHAMPIONS,
    },
  };

  const postgameGame: Schema = {
    type: 'object',
    description: 'The finished-game envelope every per-variant postgame route shares.',
    properties: {
      roomId: { type: 'string' },
      variant: { type: 'string' },
      mode: { type: 'string' },
      result: { type: 'string' },
      termination: { type: 'string' },
      plyCount: { type: 'integer' },
      startedAt: { type: 'string', format: 'date-time' },
      endedAt: { type: 'string', format: 'date-time' },
      rated: { type: 'boolean' },
      visibility: { type: 'string' },
      initialMs: { type: ['integer', 'null'] },
      incrementMs: { type: ['integer', 'null'] },
      players: { type: 'array', items: ref('PostgamePlayer') },
    },
  };

  const leaderboardEntry: Schema = {
    type: 'object',
    properties: {
      rank: { type: 'integer' },
      handle: { type: 'string' },
      displayName: { type: 'string' },
      title: { type: ['string', 'null'] },
      champions: CHAMPIONS,
      eloRating: { type: 'integer' },
      gamesPlayed: { type: 'integer' },
      provisional: { type: 'boolean' },
    },
  };

  const puzzleSummary: Schema = {
    type: 'object',
    properties: {
      id: { type: 'string' },
      variant: {
        type: 'string',
        enum: ['xiangqi', 'fortress-xiangqi', 'jungle'],
      },
      title: { type: 'string' },
      sideToMove: { type: ['string', 'null'], enum: ['red', 'black', null] },
      goal: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['checkmate', 'win', 'winning-advantage'] },
          winner: { type: 'string' },
          centipawns: { type: 'integer' },
        },
      },
      themes: { type: 'array', items: { type: 'string' } },
      motifs: { type: 'array', items: { type: 'string' } },
      tags: {
        type: 'array',
        items: { type: 'string' },
        description:
          'Trainer tags derived at load: kill patterns plus mate-in-N, phase, goal and length, followed by any stored player:<slug> provenance tags.',
      },
      solutionPlyCount: { type: 'integer' },
      rating: { type: 'integer' },
      ratingProvisional: { type: 'boolean' },
    },
  };

  const puzzleDetail: Schema = {
    allOf: [
      ref('PuzzleSummary'),
      {
        type: 'object',
        properties: {
          initial: {
            type: 'object',
            description: 'The variant’s full game state at the puzzle start.',
          },
          sourceGame: { type: 'object', description: 'Attribution for mined puzzles.' },
        },
      },
    ],
    description:
      'Storm, Streak and the daily slot leave out the solution; it is revealed by a solving action.',
  };
  // Every route whose response carries a `solution` is rate limited; a test
  // walks this document to hold that (routes-puzzles-solution-limits.test.ts).
  const puzzleDetailWithSolution: Schema = {
    allOf: [
      ref('PuzzleDetail'),
      {
        type: 'object',
        properties: {
          solution: {
            type: 'array',
            items: { type: 'object' },
            description:
              'The full line, solver moves on even plies. Only on `/api/puzzles/{id}`, where the client grades a move at once; the attempt route stays the record.',
          },
        },
      },
    ],
    description: 'A puzzle with its solution, as `/api/puzzles/{id}` serves it.',
  };

  const studySummary: Schema = {
    type: 'object',
    properties: {
      id: { type: 'string' },
      name: { type: 'string' },
      description: { type: ['string', 'null'] },
      visibility: { type: 'string', enum: ['public', 'unlisted'] },
      featuredAt: { type: ['string', 'null'], format: 'date-time' },
      createdAt: { type: 'string', format: 'date-time' },
      updatedAt: { type: 'string', format: 'date-time' },
      owner: {
        type: 'object',
        properties: {
          handle: { type: 'string' },
          displayName: { type: 'string' },
          title: { type: ['string', 'null'] },
          flair: { type: ['string', 'null'] },
        },
      },
      chapterCount: { type: 'integer' },
      chapterNames: { type: 'array', items: { type: 'string' } },
      likeCount: { type: 'integer' },
    },
  };

  const chapter: Schema = {
    type: 'object',
    properties: {
      id: { type: 'string' },
      name: { type: 'string' },
      variant: { type: 'string' },
      orientation: { type: 'string' },
      root: {
        type: 'object',
        description: 'The move tree: nested `children` of `{ uci, annotations }`.',
      },
      tags: { type: 'object' },
      version: { type: 'integer' },
    },
  };

  const explorerMove: Schema = {
    type: 'object',
    properties: {
      from: { type: 'string' },
      to: { type: 'string' },
      games: { type: 'integer' },
      redWins: { type: 'integer' },
      blackWins: { type: 'integer' },
      draws: { type: 'integer' },
      unknowns: { type: 'integer' },
    },
  };

  const oembed: Schema = {
    type: 'object',
    properties: {
      type: { type: 'string', const: 'rich' },
      version: { type: 'string', const: '1.0' },
      provider_name: { type: 'string' },
      provider_url: { type: 'string' },
      title: { type: 'string' },
      width: { type: 'integer' },
      height: { type: 'integer' },
      html: { type: 'string', description: 'An `<iframe>` element.' },
    },
  };

  const games = (schema: Schema): Schema => ({
    type: 'object',
    properties: { games: { type: 'array', items: schema } },
  });

  const paths: Record<string, Record<string, unknown>> = {
    '/api/ping': {
      get: {
        tags: ['Site'],
        summary: 'Round-trip probe',
        description: 'No database, no allocations, `cache-control: no-store`.',
        responses: {
          '200': OK({
            type: 'object',
            properties: {
              now: { type: 'integer', description: 'Server time, ms since epoch.' },
              lagMs: { type: 'number', description: 'Event-loop lag on the server.' },
            },
          }),
        },
      },
    },
    '/api/live-stats': {
      get: {
        tags: ['Site'],
        summary: 'How many people are playing and online',
        responses: {
          '200': OK({
            type: 'object',
            properties: {
              playing: { type: 'integer' },
              online: { type: 'integer' },
              playersOnline: {
                type: 'integer',
                description:
                  'People online as /player shows them: accounts seen in the last 5 minutes plus anonymous room connections.',
              },
              playingBySpec: {
                type: 'object',
                description:
                  'People seated in live games in play, per game spec id: one per occupied seat, so a game between two people counts 2 and a game against a bot 1. Zero entries are omitted.',
                additionalProperties: { type: 'integer' },
              },
              totalCompletedGames: {
                type: ['integer', 'null'],
                description:
                  'Counted completed games, as on /api/stats/public; refreshed at most every 30 seconds. Null without a database.',
              },
              last30dCompletedGames: {
                type: ['integer', 'null'],
                description: 'Counted games completed in the last 30 days; same cache.',
              },
            },
          }),
        },
      },
    },
    '/api/play/variant-order': {
      get: {
        tags: ['Site'],
        summary: 'Variants ordered by recent play',
        description:
          'Game spec ids ordered by counted human games that ended in the last 28 days, most first; ties in the canonical order. Cached for six hours. Empty without a database.',
        responses: {
          '200': OK({
            type: 'object',
            properties: {
              order: { type: 'array', items: { type: 'string' } },
              windowDays: { type: 'integer' },
              computedAt: { type: 'string', format: 'date-time' },
            },
          }),
        },
      },
    },
    '/api/players/online': {
      get: {
        tags: ['Site'],
        summary: 'Players online now',
        description: 'At most 50 named players; `count` is the untruncated total.',
        responses: {
          '200': OK({
            type: 'object',
            properties: {
              players: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    handle: { type: 'string' },
                    displayName: { type: 'string' },
                    title: { type: ['string', 'null'] },
                    flair: { type: ['string', 'null'] },
                    rating: { type: ['object', 'null'] },
                    playing: { type: 'boolean' },
                    champions: CHAMPIONS,
                  },
                },
              },
              count: { type: 'integer' },
              anonymousOnline: { type: 'integer' },
            },
          }),
        },
      },
    },
    '/api/stats/public': {
      get: {
        tags: ['Site'],
        summary: 'Site-wide game statistics',
        responses: {
          '200': OK({
            type: 'object',
            properties: {
              generatedAt: { type: 'string', format: 'date-time' },
              totalCompletedGames: { type: 'integer' },
              last30dCompletedGames: { type: 'integer' },
              publicGames: { type: 'integer' },
              accounts: { type: 'integer' },
              weeklyCompletedGames: { type: 'array', items: { type: 'object' } },
              weeklyByPlay: {
                type: 'array',
                items: {
                  type: 'object',
                  required: [
                    'weekStart',
                    'vsBot',
                    'casualLive',
                    'ratedLive',
                    'casualCorrespondence',
                    'ratedCorrespondence',
                  ],
                  properties: {
                    weekStart: { type: 'string', format: 'date' },
                    vsBot: { type: 'integer', minimum: 0 },
                    casualLive: { type: 'integer', minimum: 0 },
                    ratedLive: { type: 'integer', minimum: 0 },
                    casualCorrespondence: { type: 'integer', minimum: 0 },
                    ratedCorrespondence: { type: 'integer', minimum: 0 },
                  },
                },
              },
              dailyCompletedGames: { type: 'array', items: { type: 'object' } },
            },
          }),
          '503': PERSISTENCE,
        },
      },
    },

    '/api/games/recent': {
      get: {
        tags: ['Games'],
        summary: 'The ten most recent public games',
        responses: { '200': OK(games(ref('GameRecord'))), '503': PERSISTENCE },
      },
    },
    '/api/games/showcase': {
      get: {
        tags: ['Games'],
        summary: 'Curated recent games across variants',
        description:
          'The pool the homepage board draws from: substantial finished games, interleaved across variants for breadth, not sorted by recency. Each entry also carries `delayedAir` (boolean): true for fog variants that can never be shown live, which the homepage board replays after they end, at their recorded pace.',
        responses: { '200': OK(games(ref('GameRecord'))), '503': PERSISTENCE },
      },
    },
    '/api/eve-games/recent': {
      get: {
        tags: ['Games'],
        summary: 'Recent engine-versus-engine games',
        responses: { '200': OK(games(ref('GameRecord'))), '503': PERSISTENCE },
      },
    },
    '/api/historical-xiangqi/games': {
      get: {
        tags: ['Games'],
        summary: 'Search public games across the site, archive and broadcasts',
        description: `Despite the path name, this searches all launched watch variants. Without a source filter, engine matches join only for a player or event search, and scheduled engine games only for a player search. Archive games and broadcasts are xiangqi only. Games played here default to at least ${GAMES_SEARCH_DEFAULT_MIN_PLIES} plies unless \`plyMin\` is supplied. Pagination reaches only the first 5000 results, even when \`total\` is larger.`,
        parameters: [
          query(
            'variant',
            { type: 'string' },
            'A launched spec id from the response’s `variants`; omit or leave blank for all.',
          ),
          query(
            'source',
            { type: 'string' },
            'Source slug, or `mistboard`, `mistboard-pvp`, `mistboard-pve`, `broadcast`, `archive`, `engine-match`, `engine-game`. Omit or leave blank to combine sources.',
          ),
          query(
            'player',
            { type: 'string' },
            'Player name filter; surrounding whitespace is trimmed.',
          ),
          query(
            'event',
            { type: 'string' },
            'Event name filter; surrounding whitespace is trimmed.',
          ),
          query(
            'result',
            { type: 'string', enum: ['1-0', '0-1', '1/2-1/2', '*'] },
            'First seat wins, second seat wins, draw, or unknown result.',
          ),
          query(
            'from',
            { type: 'string', format: 'date' },
            'Inclusive UTC start date, YYYY-MM-DD.',
          ),
          query('to', { type: 'string', format: 'date' }, 'Inclusive UTC end date, YYYY-MM-DD.'),
          query(
            'plyMin',
            { type: 'integer', minimum: 0, maximum: 1000 },
            'Minimum half-moves; 0 includes short games played here.',
          ),
          query('plyMax', { type: 'integer', minimum: 0, maximum: 1000 }, 'Maximum half-moves.'),
          query(
            'sort',
            {
              type: 'string',
              enum: ['recent', 'oldest', 'longest', 'shortest'],
              default: 'recent',
            },
            'Result order.',
          ),
          query(
            'offset',
            { type: 'integer', minimum: 0, maximum: 1_000_000, default: 0 },
            'Rows to skip; offsets of 5000 or more return no games.',
          ),
          query(
            'limit',
            { type: 'integer', minimum: 1, maximum: 200, default: 50 },
            'Rows per page.',
          ),
        ],
        responses: {
          '200': OK({
            type: 'object',
            properties: {
              games: { type: 'array', items: { type: 'object' } },
              total: { type: 'integer' },
              offset: { type: 'integer' },
              limit: { type: 'integer' },
              variants: { type: 'array', items: { type: 'string' } },
              playedPlyFloor: { type: ['integer', 'null'] },
            },
          }),
          '400': ERROR_RESPONSE(
            '`invalid_variant`, `invalid_result`, `invalid_from`, `invalid_to`, `invalid_ply_min`, `invalid_ply_max`, `invalid_sort`, `invalid_offset`, `invalid_limit`',
          ),
          '503': PERSISTENCE,
        },
      },
    },
    '/api/correspondence/seeks': {
      get: {
        tags: ['Games'],
        summary: 'Open correspondence seeks',
        description:
          'Up to 100 newest open public seeks, filtered to variants the reader may see. Private and directed challenges are excluded. No query parameters; `isMine` is false for anonymous readers.',
        responses: {
          '200': OK({
            type: 'object',
            properties: {
              seeks: {
                type: 'array',
                maxItems: 100,
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    gameSpecId: { type: 'string' },
                    daysPerMove: { type: 'number' },
                    preferredColor: { type: 'string', enum: ['first', 'second', 'random'] },
                    rated: { type: 'boolean' },
                    creatorName: { type: ['string', 'null'] },
                    creatorHandle: { type: ['string', 'null'] },
                    createdAt: { type: 'string', format: 'date-time' },
                    isMine: { type: 'boolean' },
                    isHostStanding: { type: 'boolean' },
                    unavailableReason: {
                      type: 'string',
                      enum: ['player_limit_reached', 'host_full', 'host_spec_active'],
                    },
                  },
                },
              },
            },
          }),
          '404': ERROR_RESPONSE('Correspondence is disabled (`correspondence_disabled`).'),
          '503': PERSISTENCE,
        },
      },
    },
    '/api/games/{roomId}': {
      get: {
        tags: ['Games'],
        summary: 'One finished game',
        description: `${GAME_ID_NOTE} A game still in progress is 404 until it finishes.`,
        parameters: [pathParam('roomId', 'Room id.')],
        responses: {
          '200': OK({
            type: 'object',
            properties: {
              game: {
                allOf: [
                  ref('GameRecord'),
                  {
                    type: 'object',
                    properties: { players: { type: 'array', items: ref('PostgamePlayer') } },
                  },
                ],
              },
            },
          }),
          '404': NOT_FOUND,
        },
      },
    },
    '/api/games/{roomId}/events': {
      get: {
        tags: ['Games'],
        summary: 'The event log of a finished game',
        description: `The replay source of truth. ${GAME_ID_NOTE} Fog games answer 403 until they finish: hidden information is never served early.`,
        parameters: [pathParam('roomId', 'Room id.')],
        responses: {
          '200': OK({
            type: 'object',
            properties: { events: { type: 'array', items: { type: 'object' } } },
          }),
          '403': ERROR_RESPONSE('The game is not public yet (`game_not_public`).'),
          '404': NOT_FOUND,
        },
      },
    },
    '/api/games/{roomId}/export.pgn': {
      get: {
        tags: ['Games'],
        summary: 'A finished game as PGN',
        parameters: [pathParam('roomId', 'Room id.')],
        responses: {
          '200': {
            description: 'The PGN text, `content-disposition: inline`.',
            content: { 'application/x-chess-pgn': { schema: { type: 'string' } } },
          },
          '403': ERROR_RESPONSE('`game_not_public`'),
          '404': NOT_FOUND,
          '501': ERROR_RESPONSE('`export_not_supported_for_variant`'),
        },
      },
    },
    '/api/games/{roomId}/export.json': {
      get: {
        tags: ['Games'],
        summary: 'A finished game as JSON',
        parameters: [pathParam('roomId', 'Room id.')],
        responses: {
          '200': OK({ type: 'object' }, 'The export document.'),
          '403': ERROR_RESPONSE('`game_not_public`'),
          '404': NOT_FOUND,
          '501': ERROR_RESPONSE('`export_not_supported_for_variant`'),
        },
      },
    },
    '/api/games/{roomId}/crosstable': {
      get: {
        tags: ['Games'],
        summary: 'Head-to-head record of the two players',
        description:
          'A 200 with `{ available: false, reason }` when the seats do not resolve to a rated pair.',
        parameters: [pathParam('roomId', 'Room id.')],
        responses: { '200': OK({ type: 'object' }), '404': NOT_FOUND, '503': PERSISTENCE },
      },
    },
    '/api/{variant}/games/{roomId}': {
      get: {
        tags: ['Games'],
        summary: 'A finished game with its per-ply views',
        description:
          'The postgame payload the review pages render: the game envelope, the final view, and every position of the game. One route per variant: `/api/xiangqi/games/{roomId}`, `/api/banqi/games/{roomId}`, `/api/jieqi/games/{roomId}`, `/api/dark-xiangqi/games/{roomId}`, and so on for every variant with a game route. Finished games only; a variant mismatch is a 404. `/api/three-kingdoms-banqi/games/{roomId}` (an admin-only playtest) answers only an admin session; anyone else gets the same 404 as an unknown game.',
        parameters: [
          pathParam('variant', 'A game spec id with a review route, e.g. `xiangqi`.'),
          pathParam('roomId', 'Room id.'),
        ],
        responses: {
          '200': OK({
            type: 'object',
            properties: {
              game: ref('PostgameGame'),
              state: { type: 'object' },
              timeline: { type: 'array', items: { type: 'object' } },
              view: { type: 'object', description: 'The final position.' },
              history: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: { ply: { type: 'integer' }, view: { type: 'object' } },
                },
              },
            },
          }),
          '404': NOT_FOUND,
        },
      },
    },

    '/api/watch': {
      get: {
        tags: ['Watch'],
        summary: 'A watch channel: its finished games and the rail',
        parameters: [
          query(
            'channel',
            { type: 'string', enum: [...watchChannelIds], default: 'top' },
            'Which channel. The set is what /watch offers and can change as variants launch.',
          ),
          query(
            'curated',
            { type: 'string', enum: ['0'] },
            '`0` lists the full feed without the 20-ply bar the Featured channel applies (what /games "Just finished" shows).',
          ),
        ],
        responses: {
          '200': OK({
            type: 'object',
            properties: {
              activeChannel: { type: 'string' },
              channels: { type: 'array', items: { type: 'object' } },
              now: { type: 'string', format: 'date-time' },
              unlockLimit: { type: 'integer' },
              sealedCount: {
                type: 'integer',
                description: 'Games still sealed (recently finished, not yet public).',
              },
              unlocked: { type: 'array', items: ref('GameRecord') },
            },
          }),
          '404': ERROR_RESPONSE('`unknown_watch_channel`'),
          '503': PERSISTENCE,
        },
      },
    },
    '/api/watch/live': {
      get: {
        tags: ['Watch'],
        summary: 'The featured live game of a channel',
        description:
          'What Mistboard TV follows. `featured` is null when nothing is live. Pass `room` and `ply` for the game you are already showing and the payload is omitted while the position is unchanged. Fog games are never featured.',
        parameters: [
          query(
            'channel',
            { type: 'string', enum: [...watchChannelIds], default: 'top' },
            'Which channel.',
          ),
          query('room', { type: 'string' }, 'The room you are following.'),
          query('ply', { type: 'integer', minimum: 0 }, 'The ply you last rendered.'),
        ],
        responses: {
          '200': OK({
            type: 'object',
            properties: {
              channel: { type: 'string' },
              featured: {
                type: ['object', 'null'],
                properties: {
                  roomId: { type: 'string' },
                  gameSpecId: { type: 'string' },
                  ply: { type: 'integer' },
                  players: { type: 'array', items: { type: 'object' } },
                  payload: { type: 'object', description: 'The postgame-shaped live payload.' },
                },
              },
              now: { type: 'string', format: 'date-time' },
            },
          }),
          '404': ERROR_RESPONSE('`unknown_watch_channel`'),
        },
      },
    },

    '/api/leaderboard': {
      get: {
        tags: ['Ratings'],
        summary: 'One rating ladder',
        parameters: [
          query(
            'variant',
            { type: 'string', default: 'fog' },
            `A rating pool, in underscores: ${RATING_POOL_LIST}. A game spec id is accepted too.`,
          ),
          query('timeClass', TIME_CLASS, 'Which clock class.'),
          query('limit', { type: 'integer', minimum: 1, maximum: 500, default: 100 }, 'Rows.'),
        ],
        responses: {
          '200': OK({
            type: 'object',
            properties: {
              leaderboard: { type: 'array', items: ref('LeaderboardEntry') },
              bucket: {
                type: 'object',
                properties: { variant: { type: 'string' }, timeClass: { type: 'string' } },
              },
              timeClasses: { type: 'array', items: { type: 'string' } },
            },
          }),
          '400': ERROR_RESPONSE('`invalid_rating_time_class`'),
          '503': PERSISTENCE,
        },
      },
    },
    '/api/leaderboard/summary': {
      get: {
        tags: ['Ratings'],
        summary: 'The top of every ladder, plus active players',
        parameters: [
          query('timeClass', TIME_CLASS, 'Which clock class.'),
          query(
            'limit',
            { type: 'integer', minimum: 1, maximum: 50, default: 10 },
            'Rows per ladder.',
          ),
        ],
        responses: {
          '200': OK({
            type: 'object',
            properties: {
              timeClass: { type: 'string' },
              ladders: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    variant: { type: 'string' },
                    leaderboard: { type: 'array', items: ref('LeaderboardEntry') },
                  },
                },
              },
              activePlayers: { type: 'array', items: { type: 'object' } },
            },
          }),
          '400': ERROR_RESPONSE('`invalid_rating_time_class`'),
          '503': PERSISTENCE,
        },
      },
    },

    '/api/users/{handle}/profile': {
      get: {
        tags: ['Players'],
        summary: 'A player’s public profile',
        description:
          'Closed accounts are 404. Signed-in viewers also get a `relation` field; anonymous callers get null.',
        parameters: [
          pathParam('handle', 'The player’s handle.'),
          query(
            'tz',
            { type: 'string' },
            'IANA time zone the streak days are counted on (default UTC).',
          ),
        ],
        responses: {
          '200': OK({
            type: 'object',
            properties: {
              profile: {
                type: 'object',
                properties: {
                  user: { type: 'object', properties: { champions: CHAMPIONS } },
                  ratings: { type: 'array', items: { type: 'object' } },
                  activity: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        variant: { type: 'string', enum: ['ffq-banqi'] },
                        totalGamesPlayed: { type: 'integer' },
                        wins: { type: 'integer' },
                        draws: { type: 'integer' },
                        losses: { type: 'integer' },
                      },
                    },
                  },
                  puzzleRatings: { type: 'array', items: { type: 'object' } },
                  puzzleStreak: ref('PlayStreak'),
                  studiesCount: { type: 'integer', description: 'Public studies.' },
                  forumPostsCount: { type: 'integer', description: 'Visible forum posts.' },
                  puzzleModes: {
                    type: 'object',
                    description:
                      'Puzzle Storm and Puzzle Streak bests, with the count of runs that had at least one answer.',
                    properties: {
                      storm: {
                        type: 'object',
                        properties: { best: { type: 'integer' }, runs: { type: 'integer' } },
                      },
                      streak: {
                        type: 'object',
                        properties: { best: { type: 'integer' }, runs: { type: 'integer' } },
                      },
                    },
                  },
                  games: { type: 'array', items: { type: 'object' } },
                  gamesTotal: { type: 'integer' },
                  gameCounts: PROFILE_GAME_COUNTS,
                },
              },
            },
          }),
          '400': ERROR_RESPONSE('`invalid_handle`'),
          '404': NOT_FOUND,
          '503': PERSISTENCE,
        },
      },
    },

    '/api/users/{handle}/games': {
      get: {
        tags: ['Players'],
        summary: 'A player’s public games, paged',
        parameters: [
          pathParam('handle', 'The player’s handle.'),
          query('offset', { type: 'integer', minimum: 0, default: 0 }, 'Skip this many.'),
          query('limit', { type: 'integer', minimum: 1, maximum: 50, default: 15 }, 'Page size.'),
          query(
            'before',
            { type: 'string' },
            'JSON [endedAt, roomId] from the last row. Lists strictly older games; overrides offset.',
          ),
          query(
            'variant',
            { type: 'string' },
            'Rating pool, e.g. `xiangqi` or `ffq_banqi`; unknown values list every variant.',
          ),
          query(
            'result',
            { type: 'string', enum: ['win', 'loss', 'draw'] },
            'Result from this player’s seat.',
          ),
          query('rated', { type: 'string', enum: ['1'] }, 'Rated games only.'),
          query(
            'with',
            { type: 'string', enum: ['players', 'bots'] },
            'Games against people, or against a bot.',
          ),
          query('vs', { type: 'string' }, 'Opponent handle (case-insensitive, exact).'),
        ],
        responses: {
          '200': OK({
            type: 'object',
            properties: {
              games: { type: 'array', items: { type: 'object' } },
              total: { type: 'integer', description: 'Games matching the filters.' },
              gameCounts: PROFILE_GAME_COUNTS,
            },
          }),
          '400': ERROR_RESPONSE(
            '`invalid_handle`, `invalid_result`, `invalid_rated`, `invalid_opponent_kind`, `invalid_opponent`, `invalid_before`',
          ),
          '404': NOT_FOUND,
          '503': PERSISTENCE,
        },
      },
    },
    '/api/users/{handle}/vs/{other}': {
      get: {
        tags: ['Players'],
        summary: 'Two players against each other',
        description:
          'Every counted game between two accounts (finished, both sides moved, both seats held by the two accounts): the score from the first handle’s side, a running score, scores by variant and by time control, xiangqi opening pairings, first-mistake averages and top games from stored analysis, up to three moments with a board, and milestones. A slice under five games is left out. A visitor who is not one of the two sees only games both listed publicly. Private or closed accounts, and the same account twice, are 404.',
        parameters: [
          pathParam('handle', 'The first player’s handle: `a` in every score.'),
          pathParam('other', 'The second player’s handle: `b`.'),
          query(
            'view',
            { type: 'string', enum: ['score'] },
            '`score` answers only players, viewerSide, score, firstGameAt and lastGameAt.',
          ),
        ],
        responses: {
          '200': OK({
            type: 'object',
            properties: {
              rivalry: {
                type: 'object',
                properties: {
                  players: { type: 'array', items: { type: 'object' }, minItems: 2, maxItems: 2 },
                  viewerSide: { type: ['string', 'null'], enum: ['a', 'b', null] },
                  score: {
                    type: 'object',
                    properties: {
                      a: { type: 'integer' },
                      b: { type: 'integer' },
                      draws: { type: 'integer' },
                      total: { type: 'integer' },
                    },
                  },
                  firstGameAt: { type: ['string', 'null'], format: 'date-time' },
                  lastGameAt: { type: ['string', 'null'], format: 'date-time' },
                  games: { type: 'array', items: { type: 'object' } },
                  series: { type: 'array', items: { type: 'object' } },
                  byVariant: { type: 'array', items: { type: 'object' } },
                  byClock: { type: 'array', items: { type: 'object' } },
                  openings: { type: 'array', items: { type: 'object' } },
                  firstMistake: { type: ['object', 'null'] },
                  moments: { type: 'array', items: { type: 'object' } },
                  topGames: { type: 'array', items: { type: 'object' } },
                  milestones: { type: 'object' },
                  headline: { type: ['object', 'null'] },
                },
              },
            },
          }),
          '400': ERROR_RESPONSE('`invalid_handle`'),
          '404': NOT_FOUND,
          '503': PERSISTENCE,
        },
      },
    },
    '/api/users/{handle}/activity': {
      get: {
        tags: ['Players'],
        summary: 'What a player did, day by day',
        description:
          'The newest days with any public activity, newest first: finished games per variant, rated puzzles, public studies and forum posts. Closed accounts are 404.',
        parameters: [
          pathParam('handle', 'The player’s handle.'),
          query('tz', { type: 'string' }, 'IANA time zone the days are read in; UTC if absent.'),
          query(
            'before',
            { type: 'string', format: 'date' },
            'Only days before this one (YYYY-MM-DD): `nextBefore` from the last page.',
          ),
        ],
        responses: {
          '200': OK({
            type: 'object',
            properties: {
              days: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    day: { type: 'string', format: 'date' },
                    games: { type: 'array', items: { type: 'object' } },
                    puzzles: { type: 'array', items: { type: 'object' } },
                    studies: { type: 'array', items: { type: 'object' } },
                    forumTopics: { type: 'array', items: { type: 'object' } },
                  },
                },
              },
              nextBefore: { type: ['string', 'null'], format: 'date' },
            },
          }),
          '400': ERROR_RESPONSE('`invalid_handle` or `invalid_before`'),
          '404': NOT_FOUND,
          '503': PERSISTENCE,
        },
      },
    },

    '/api/users/{handle}/rating-history': {
      get: {
        tags: ['Players'],
        summary: 'A player’s rating over time in one pool',
        parameters: [
          pathParam('handle', 'The player’s handle.'),
          query('variant', { type: 'string' }, 'A rating pool (see the leaderboard).', true),
          query('timeClass', TIME_CLASS, 'Which clock class.'),
        ],
        responses: {
          '200': OK({
            type: 'object',
            properties: {
              history: {
                type: 'object',
                properties: {
                  variant: { type: 'string' },
                  timeClass: { type: 'string' },
                  points: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        roomId: { type: 'string' },
                        endedAt: { type: 'string', format: 'date-time' },
                        ratingBefore: { type: 'integer' },
                        ratingAfter: { type: 'integer' },
                      },
                    },
                  },
                },
              },
            },
          }),
          '400': ERROR_RESPONSE(
            '`invalid_handle`, `invalid_rating_variant` or `invalid_rating_time_class`',
          ),
          '404': NOT_FOUND,
          '503': PERSISTENCE,
        },
      },
    },

    '/api/bots': {
      get: {
        tags: ['Bots'],
        summary: 'Every bot a player can be offered',
        description:
          'The one source that knows what a player is offered: each bot with the specs it can play right now.',
        responses: {
          '200': OK({
            type: 'object',
            properties: {
              bots: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    displayName: { type: 'string' },
                    bio: { type: 'string' },
                    activeEngineId: { type: 'string' },
                    defaultGameSpecId: { type: 'string' },
                    supportedGameSpecIds: { type: 'array', items: { type: 'string' } },
                    rating: { type: ['object', 'null'] },
                    playOptions: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          gameSpecId: { type: 'string' },
                          engineId: { type: 'string' },
                          playable: { type: 'boolean' },
                        },
                      },
                    },
                  },
                },
              },
            },
          }),
          '503': PERSISTENCE,
        },
      },
    },
    '/api/bots/{id}': {
      get: {
        tags: ['Bots'],
        summary: 'One bot',
        parameters: [pathParam('id', 'Bot id.')],
        responses: {
          '200': OK({ type: 'object', properties: { bot: { type: 'object' } } }),
          '400': ERROR_RESPONSE('`invalid_bot_id`'),
          '404': NOT_FOUND,
          '503': PERSISTENCE,
        },
      },
    },
    '/api/engines/playable': {
      get: {
        tags: ['Bots'],
        summary: 'Engines available for fog chess play',
        responses: {
          '200': OK({
            type: 'object',
            properties: {
              engines: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    name: { type: 'string' },
                    familyName: { type: 'string' },
                    kind: { type: 'string' },
                  },
                },
              },
            },
          }),
        },
      },
    },

    '/api/puzzles': {
      get: {
        tags: ['Puzzles'],
        summary: 'The puzzle list',
        description:
          'Signed-in callers also get `attemptedIds`; anonymous callers get an empty list there.',
        parameters: [
          query(
            'variant',
            {
              type: 'string',
              enum: ['xiangqi', 'jungle'],
            },
            'Restrict to one variant; omit for all.',
          ),
          query(
            'motif',
            { type: 'string', enum: XIANGQI_MOTIFS.map((motif) => motif.id) },
            'Restrict to a named xiangqi mating pattern. Intersects variant; omit or leave empty for all.',
          ),
          query(
            'theme',
            {
              type: 'string',
              enum: [
                ...XIANGQI_MOTIFS.map((motif) => motif.id),
                ...XIANGQI_TRAINING_TAGS.map((tag) => tag.id),
              ],
            },
            'Restrict to any trainer tag: a mating pattern, mate-in-N, phase, goal or length. Intersects variant and motif.',
          ),
          query(
            'player',
            { type: 'string' },
            'Canonical player slug. Matches an explicit player:<slug> provenance tag and intersects variant, motif and theme. Unknown slugs return an empty list; omit or leave empty for all.',
          ),
        ],
        responses: {
          '200': OK({
            type: 'object',
            properties: {
              puzzles: { type: 'array', items: ref('PuzzleSummary') },
              attemptedIds: { type: 'array', items: { type: 'string' } },
              themes: {
                type: 'array',
                description:
                  'All classified themes and counts for the discoverable variant pool, before the theme filter.',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    label: { type: 'string' },
                    hanzi: { type: 'string' },
                    pinyin: { type: 'string' },
                    literal: { type: 'string' },
                    gloss: { type: 'string' },
                    tier: { type: 'string' },
                    count: { type: 'integer', minimum: 0 },
                  },
                },
              },
              tagCounts: {
                type: 'object',
                description:
                  'Puzzles per trainer tag (every tag, zeros included) in the discoverable variant pool, before the motif and theme filters.',
                additionalProperties: { type: 'integer', minimum: 0 },
              },
            },
          }),
          '400': ERROR_RESPONSE('`invalid_variant`, `invalid_motif`, `invalid_theme`'),
        },
      },
    },
    '/api/puzzles/ramp': {
      get: {
        tags: ['Puzzles'],
        summary: 'Puzzles ordered from easier to harder',
        description:
          'Selects puzzle summaries nearest rating rungs starting at 800, increasing by 50, without decreasing rating or repeating a puzzle. No solutions or pagination.',
        parameters: [
          query(
            'variant',
            { type: 'string', enum: ['xiangqi', 'jungle'], default: 'xiangqi' },
            'One variant; omit or leave empty for xiangqi.',
          ),
        ],
        responses: {
          '200': OK({
            type: 'object',
            properties: { puzzles: { type: 'array', items: ref('PuzzleSummary') } },
          }),
          '400': ERROR_RESPONSE('`invalid_variant`'),
        },
      },
    },
    '/api/puzzles/daily': {
      get: {
        tags: ['Puzzles'],
        summary: 'Today’s puzzle',
        parameters: [
          query(
            'slot',
            { type: 'string', enum: ['homepage'], default: 'homepage' },
            'The rotation slot.',
          ),
        ],
        responses: {
          '200': OK({
            type: 'object',
            properties: {
              daily: {
                type: 'object',
                properties: {
                  day: { type: 'string', description: 'YYYY-MM-DD' },
                  persisted: { type: 'boolean' },
                  selectedAt: { type: ['string', 'null'] },
                  slot: { type: 'string' },
                  source: { type: 'string' },
                },
              },
              puzzle: ref('PuzzleDetail'),
            },
          }),
          '400': ERROR_RESPONSE('`invalid_slot`'),
        },
      },
    },
    '/api/puzzles/{id}': {
      get: {
        tags: ['Puzzles'],
        summary: 'One puzzle',
        parameters: [pathParam('id', 'A puzzle id, or its short code.')],
        responses: {
          '200': OK({ type: 'object', properties: { puzzle: ref('PuzzleDetailWithSolution') } }),
          '429': ERROR_RESPONSE('`rate_limited`'),
          '404': NOT_FOUND,
        },
      },
    },

    '/api/studies/public': {
      get: {
        tags: ['Studies'],
        summary: 'Public studies',
        parameters: [
          query(
            'limit',
            { type: 'integer', minimum: 1, maximum: 50, default: 5 },
            'Rows; capped at 50, fractions truncated, invalid or non-positive values use 5.',
          ),
          query(
            'offset',
            { type: 'integer', minimum: 0, default: 0 },
            'Rows to skip; invalid or negative values become 0, fractions are truncated.',
          ),
          query(
            'q',
            { type: 'string' },
            'Case-insensitive name substring; blank is ignored. `user:<handle>` keeps one owner.',
          ),
        ],
        responses: {
          '200': OK({
            type: 'object',
            properties: {
              studies: { type: 'array', items: ref('StudySummary') },
              hasMore: { type: 'boolean' },
            },
          }),
          '503': PERSISTENCE,
        },
      },
    },
    '/api/studies/staff': {
      get: {
        tags: ['Studies'],
        summary: 'Staff-curated public studies',
        parameters: [
          query(
            'limit',
            { type: 'integer', minimum: 1, maximum: 50, default: 30 },
            'Rows; capped at 50, fractions truncated, invalid or non-positive values use 30.',
          ),
          query(
            'offset',
            { type: 'integer', minimum: 0, default: 0 },
            'Rows to skip; invalid or negative values become 0, fractions are truncated.',
          ),
          query(
            'q',
            { type: 'string' },
            'Case-insensitive name substring; surrounding whitespace is trimmed, blank is ignored.',
          ),
          query(
            'variant',
            { type: 'string' },
            'A game spec id, such as `banqi`. Keeps only studies whose every chapter is that game; an unknown id is rejected.',
          ),
        ],
        responses: {
          '200': OK({
            type: 'object',
            properties: {
              studies: { type: 'array', items: ref('StudySummary') },
              hasMore: { type: 'boolean' },
            },
          }),
          '400': ERROR_RESPONSE('`invalid_variant`'),
          '503': PERSISTENCE,
        },
      },
    },
    '/api/studies/classical': {
      get: {
        tags: ['Studies'],
        summary: 'Classical collections, in a fixed reading order',
        parameters: [
          query(
            'limit',
            { type: 'integer', minimum: 1, maximum: 50, default: 30 },
            'Rows; capped at 50, fractions truncated, invalid or non-positive values use 30.',
          ),
          query(
            'offset',
            { type: 'integer', minimum: 0, default: 0 },
            'Rows to skip; invalid or negative values become 0, fractions are truncated.',
          ),
          query(
            'q',
            { type: 'string' },
            'Case-insensitive name substring; surrounding whitespace is trimmed, blank is ignored.',
          ),
        ],
        responses: {
          '200': OK({
            type: 'object',
            properties: {
              studies: { type: 'array', items: ref('StudySummary') },
              hasMore: { type: 'boolean' },
            },
          }),
          '503': PERSISTENCE,
        },
      },
    },
    '/api/studies/{id}': {
      get: {
        tags: ['Studies'],
        summary: 'One study with its chapters',
        description:
          'Public and unlisted studies answer; a private study is a 404 of the same shape.',
        parameters: [pathParam('id', 'Study id: the segment after `/study/`.')],
        responses: {
          '200': OK({
            type: 'object',
            properties: {
              study: ref('StudySummary'),
              chapters: { type: 'array', items: ref('Chapter') },
            },
          }),
          '404': NOT_FOUND,
          '503': PERSISTENCE,
        },
      },
    },

    '/api/xiangqi/explorer': {
      get: {
        tags: ['Xiangqi'],
        summary: 'Opening explorer: what was played from a position',
        parameters: [
          query(
            'fen',
            { type: 'string', maxLength: 120 },
            'A standard xiangqi FEN, or just `<placement> <r|b>`. Only placement and side to move are read.',
            true,
          ),
        ],
        responses: {
          '200': OK({
            type: 'object',
            properties: {
              position: { type: 'string' },
              total: { type: 'integer' },
              moves: { type: 'array', items: ref('ExplorerMove') },
              opening: { type: ['string', 'null'] },
              topGames: { type: 'array', items: { type: 'object' }, maxItems: 8 },
              build: { type: ['object', 'null'] },
            },
          }),
          '400': ERROR_RESPONSE('`invalid_position`'),
          '503': PERSISTENCE,
        },
      },
    },
    '/api/xiangqi/tablebase': {
      get: {
        tags: ['Xiangqi'],
        summary: 'Exact xiangqi endgame results',
        description:
          'Returns `status: exact` only when every legal move has an exact result. Positions with more than five attacking pieces return `status: none`, as do unavailable upstream data and requests above 90 per minute per IP (no 429). Exact results cache for one day, none for 60 seconds; rate-limited answers are not cached.',
        parameters: [
          query(
            'fen',
            { type: 'string', maxLength: 120 },
            'A standard xiangqi FEN; surrounding whitespace is trimmed.',
            true,
          ),
        ],
        responses: {
          '200': OK({
            oneOf: [
              { type: 'object', properties: { status: { const: 'none' } }, required: ['status'] },
              {
                type: 'object',
                properties: {
                  status: { const: 'exact' },
                  result: {
                    type: 'string',
                    enum: ['win', 'draw', 'loss'],
                    description: 'Outcome for the side to move under best play.',
                  },
                  dtm: {
                    type: ['integer', 'null'],
                    description: 'Half-moves to mate; null for a draw or unavailable distance.',
                  },
                  moves: { type: 'array', items: { type: 'object' } },
                },
                required: ['status', 'result', 'dtm', 'moves'],
              },
            ],
          }),
          '400': ERROR_RESPONSE('Missing, unreadable or overlong FEN (`invalid_position`).'),
        },
      },
    },
    '/api/xiangqi/players': {
      get: {
        tags: ['Xiangqi'],
        summary: 'Professional players in the broadcast archive',
        responses: {
          '200': OK({
            type: 'object',
            properties: { players: { type: 'array', items: { type: 'object' } } },
          }),
          '503': PERSISTENCE,
        },
      },
    },
    '/api/xiangqi/players/{slug}': {
      get: {
        tags: ['Xiangqi'],
        summary: 'One professional player and their games',
        parameters: [pathParam('slug', 'Player slug from `/api/xiangqi/players`.')],
        responses: {
          '200': OK({
            type: 'object',
            properties: {
              player: { type: 'object', properties: { puzzleCount: { type: 'integer' } } },
              boards: { type: 'array', items: { type: 'object' } },
            },
          }),
          '404': NOT_FOUND,
          '503': PERSISTENCE,
        },
      },
    },
    '/api/xiangqi/broadcasts/calendar': {
      get: {
        tags: ['Xiangqi'],
        summary: 'Broadcast event calendar',
        description:
          'Merges the source index (cached for six hours, with stale data on fetch failure) and relayed events. `sourceReadable` is false only when no source index is available; relayed events still answer.',
        responses: {
          '200': OK({
            type: 'object',
            properties: {
              sourceReadable: { type: 'boolean' },
              events: { type: 'array', items: { type: 'object' } },
            },
          }),
          '503': PERSISTENCE,
        },
      },
    },
    '/api/xiangqi/broadcasts': {
      get: {
        tags: ['Xiangqi'],
        summary: 'Broadcast tournaments',
        parameters: [
          query(
            'view',
            { type: 'string', enum: ['home'] },
            '`home` returns only each tour’s slug, names, dates and board counts, as the homepage cards read them.',
          ),
        ],
        responses: {
          '200': OK({
            type: 'object',
            properties: { tours: { type: 'array', items: { type: 'object' } } },
          }),
          '503': PERSISTENCE,
        },
      },
    },
    '/api/xiangqi/broadcasts/{tourSlug}': {
      get: {
        tags: ['Xiangqi'],
        summary: 'One tournament and its rounds',
        parameters: [pathParam('tourSlug', 'The tour slug.')],
        responses: {
          '200': OK({
            type: 'object',
            properties: {
              tour: { type: 'object' },
              rounds: { type: 'array', items: { type: 'object' } },
            },
          }),
          '404': NOT_FOUND,
          '503': PERSISTENCE,
        },
      },
    },
    '/api/xiangqi/broadcasts/{tourSlug}/rounds/{roundId}': {
      get: {
        tags: ['Xiangqi'],
        summary: 'One round and its boards',
        description:
          'Append `/events` for a server-sent-events stream of the same payload (`pollMs` 250 to 30000, default 1500).',
        parameters: [
          pathParam('tourSlug', 'The tour slug.'),
          pathParam('roundId', 'The round id.'),
        ],
        responses: {
          '200': OK({
            type: 'object',
            properties: {
              tour: { type: 'object' },
              round: { type: 'object' },
              boards: { type: 'array', items: { type: 'object' } },
            },
          }),
          '404': NOT_FOUND,
          '503': PERSISTENCE,
        },
      },
    },
    '/api/xiangqi/broadcasts/boards/{boardId}': {
      get: {
        tags: ['Xiangqi'],
        summary: 'One broadcast board, replayable',
        description:
          'Append `/events` for a server-sent-events stream, or `/export` for the moves as JSON.',
        parameters: [pathParam('boardId', 'The board id.')],
        responses: {
          '200': OK({
            type: 'object',
            properties: {
              board: { type: 'object' },
              state: { type: 'object' },
              timeline: { type: 'array', items: { type: 'object' } },
              history: { type: 'array', items: { type: 'object' } },
            },
          }),
          '404': NOT_FOUND,
          '503': PERSISTENCE,
        },
      },
    },

    '/api/forum/categories': {
      get: {
        tags: ['Forum'],
        summary: 'Forum categories',
        responses: {
          '200': OK({
            type: 'object',
            properties: { categories: { type: 'array', items: { type: 'object' } } },
          }),
          '503': PERSISTENCE,
        },
      },
    },
    '/api/forum/topics': {
      get: {
        tags: ['Forum'],
        summary: 'Topics, newest activity first',
        parameters: [
          query('category', { type: 'string' }, 'A category slug; omit for all.'),
          query('limit', { type: 'integer', minimum: 1, maximum: 50, default: 20 }, 'Rows.'),
          query(
            'offset',
            { type: 'integer', minimum: 0, maximum: 10000, default: 0 },
            'Skip this many.',
          ),
        ],
        responses: {
          '200': OK({
            type: 'object',
            properties: { topics: { type: 'array', items: { type: 'object' } } },
          }),
          '503': PERSISTENCE,
        },
      },
    },
    '/api/forum/topics/{id}': {
      get: {
        tags: ['Forum'],
        summary: 'One topic with its posts',
        parameters: [
          pathParam('id', 'Topic id.'),
          query('limit', { type: 'integer', minimum: 1, maximum: 100 }, 'Posts per page.'),
          query(
            'offset',
            { type: 'integer', minimum: 0, maximum: 10000, default: 0 },
            'Skip this many posts.',
          ),
        ],
        responses: {
          '200': OK({ type: 'object', properties: { topic: { type: 'object' } } }),
          '404': NOT_FOUND,
          '503': PERSISTENCE,
        },
      },
    },
    '/api/forum/latest-posts': {
      get: {
        tags: ['Forum'],
        summary: 'The latest posts across the forum',
        parameters: [
          query('limit', { type: 'integer', minimum: 1, maximum: 20, default: 8 }, 'Rows.'),
        ],
        responses: {
          '200': OK({
            type: 'object',
            properties: { posts: { type: 'array', items: { type: 'object' } } },
          }),
          '503': PERSISTENCE,
        },
      },
    },
    '/api/forum/search': {
      get: {
        tags: ['Forum'],
        summary: 'Search posts',
        description:
          'A query shorter than 2 or longer than 120 characters returns an empty result, not an error.',
        parameters: [
          query(
            'q',
            { type: 'string', minLength: 2, maxLength: 120 },
            'Search text. `user:<handle>` keeps one author.',
            true,
          ),
          query('limit', { type: 'integer', minimum: 1, maximum: 50, default: 20 }, 'Rows.'),
          query(
            'offset',
            { type: 'integer', minimum: 0, maximum: 10000, default: 0 },
            'Skip this many.',
          ),
        ],
        responses: {
          '200': OK({
            type: 'object',
            properties: {
              posts: { type: 'array', items: { type: 'object' } },
              total: { type: 'integer' },
            },
          }),
          '503': PERSISTENCE,
        },
      },
    },

    '/api/coaches': {
      get: {
        tags: ['Coaches'],
        summary: 'The coach directory',
        description: 'Only published coaches who currently hold a verified title.',
        responses: {
          '200': OK({
            type: 'object',
            properties: { coaches: { type: 'array', items: { type: 'object' } } },
          }),
          '503': PERSISTENCE,
        },
      },
    },
    '/api/coaches/{handle}': {
      get: {
        tags: ['Coaches'],
        summary: 'One coach',
        parameters: [pathParam('handle', 'The coach’s handle.')],
        responses: {
          '200': OK({ type: 'object', properties: { coach: { type: 'object' } } }),
          '404': ERROR_RESPONSE('`coach_not_found`'),
          '503': PERSISTENCE,
        },
      },
    },

    '/api/oembed': {
      get: {
        tags: ['Embeds'],
        summary: 'oEmbed provider for studies and games',
        description:
          'Turn a Mistboard link into an embeddable frame. Accepts a study chapter permalink, a game review permalink, or either embed path. See /developers for the frames themselves.',
        parameters: [
          query('url', { type: 'string', format: 'uri' }, 'The Mistboard URL to embed.', true),
          query('maxwidth', { type: 'integer' }, 'Clamped into the range the widget works in.'),
          query('format', { type: 'string', enum: ['json'] }, 'Only `json` is offered.'),
        ],
        responses: {
          '200': OK(ref('OEmbed')),
          '400': ERROR_RESPONSE('`url_required`'),
          '404': ERROR_RESPONSE(
            '`not_embeddable` (URL shape) or `not_found` (private, missing, or unfinished).',
          ),
          '501': ERROR_RESPONSE('`unsupported_format`'),
          '503': PERSISTENCE,
        },
      },
    },
    '/api/openapi.json': {
      get: {
        tags: ['Embeds'],
        summary: 'This document',
        responses: { '200': OK({ type: 'object' }, 'The OpenAPI 3.1 document.') },
      },
    },
  };

  return {
    openapi: '3.1.0',
    info: {
      title: 'Mistboard API',
      version: '0.1.0',
      description:
        'The public read API behind mistboard.com: games, watch feeds, puzzles, studies, ratings, the xiangqi opening explorer, and the forum. Everything here answers to an anonymous GET with no key. It is version 0: field names are stable in practice but not yet promised, and anything not listed here is not public.\n\nErrors are `{ "error": "<code>" }` with the codes named per route. There is no CORS header, so call it from a server or a same-origin page. Please keep polling gentle: the watch feeds cache for seconds, and nothing here is meant to be hit more than about once a second.',
    },
    servers: [{ url: origin }],
    tags: [
      { name: 'Site', description: 'Liveness and site-wide counts.' },
      {
        name: 'Games',
        description: 'Finished-game reads and search, plus open correspondence seeks.',
      },
      { name: 'Watch', description: 'The feeds Mistboard TV and /watch read.' },
      { name: 'Ratings', description: 'The rating ladders.' },
      { name: 'Players', description: 'Public profiles.' },
      { name: 'Bots', description: 'Engines a player can be offered.' },
      { name: 'Puzzles', description: 'The puzzle trainer.' },
      { name: 'Studies', description: 'Public studies and their chapters.' },
      {
        name: 'Xiangqi',
        description: 'Opening explorer, endgame tablebase, tournament broadcasts and pro players.',
      },
      { name: 'Forum', description: 'Forum reads.' },
      { name: 'Coaches', description: 'The coach directory.' },
      { name: 'Embeds', description: 'oEmbed and this document.' },
    ],
    paths,
    components: {
      schemas: {
        Error: {
          type: 'object',
          properties: { error: { type: 'string', description: 'A snake_case code.' } },
          required: ['error'],
        },
        GameRecord: gameRecord,
        PostgamePlayer: postgamePlayer,
        PostgameGame: postgameGame,
        LeaderboardEntry: leaderboardEntry,
        PuzzleSummary: puzzleSummary,
        PuzzleDetail: puzzleDetail,
        PuzzleDetailWithSolution: puzzleDetailWithSolution,
        StudySummary: studySummary,
        Chapter: chapter,
        ExplorerMove: explorerMove,
        OEmbed: oembed,
        PlayStreak: {
          type: 'object',
          properties: {
            current: { type: 'integer', description: 'Days in the run that is still alive.' },
            best: { type: 'integer', description: 'Longest run ever.' },
            lastPlayedDay: {
              type: 'string',
              nullable: true,
              description: 'YYYY-MM-DD of the last counted game on the requested calendar.',
            },
            today: { type: 'string', description: 'YYYY-MM-DD the streak was computed for.' },
          },
        },
      },
    },
  };
}
