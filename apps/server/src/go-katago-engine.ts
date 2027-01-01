// KataGo for Go 9x9 levels 1 to 8 (#1231), local use behind env paths.
//
// Every level on an empty 9x9 start is KataGo only and fails
// closed (decided 2026-12-13): without MISTBOARD_KATAGO_PATH and the level's
// net, or when KataGo cannot answer a move after one retry, searchGoBotMove
// throws GoKatagoUnavailableError and server-go-bots.ts ends the game as an
// engine failure (aborted before both sides have moved, else forfeited by the
// bot and recorded as an engine failure, never a win). There is no weaker
// stand-in. The level table and the GTP dialect live in @mistboard/game
// (go-katago.ts), shared with the ladder script that measured them.
//
// One warm GTP process per net, kept between moves and stopped after ten idle
// minutes: "human" (the b6c96 main net plus KataGo's Human SL model,
// MISTBOARD_KATAGO_NET_HUMAN) for 4 and 5, b10c128 "large" for 6 and 7, the
// 9x9 net "kata9x9" for 8, and b6c96 "small", the human process's main net
// and the dead-stone read's
// cheaper net. Levels on one net share it and set their search keys (and on the human process the
// Human SL keys) with kata-set-param before every genmove. The pattern is the
// warm UCI session's (uci-engine-harness.ts UciEngineSession): one request at a
// time on a serialized chain, a hard deadline, and fail-closed SIGKILL on a
// timeout or garbled reply, the next request respawning. Unlike the jungle
// KataGo driver (one process per move) a 9x9 net loads in 0.2-0.4 s, longer
// than most of the searches it serves. b6c96 holds about 75 MB, b10c128 about
// 200 MB and the human process about 900 MB. warmGoKatago starts the level's
// process when a bot room is created and again before a bot move.
//
// The dead-stone read at the end of a game (go-dead-stones.ts) takes whichever
// of large and small is already up, large first, and starts small only when
// neither is: measured on an M-series Mac (2026-12-11), small starts in 0.26 s
// and reads both sides in 0.22 s, large in 0.69 s and 0.7 s, and prod is about
// twice as slow (a large start took 1.3 s there), so a cold large read never
// fits the read's 1.5 s cap. warmGoDeadRead starts that net when the human
// passes, beside the bot's search for its reply.
//
// Every request replays the position from the server's canonical moves
// (clear_board, komi, play ...): nothing the engine remembers from another
// game or room is trusted. The reply is checked against the kernel. A timeout,
// crash, parse failure, illegal reply or resign fails the attempt; a move gets
// one retry when its hard limit leaves time for it (a timeout kills the process
// and a respawn rarely fits), then fails closed (searchGoBotMove below).
//
// Resign: the config sets allowResignation = false, so KataGo never resigns,
// and a stray resign reply is a failed attempt. A losing bot plays on, and a decided game ends by passes and the scoring
// phase, which is unchanged (server-go-bots.ts handles it before any search).

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import {
  GO_KATAGO_DEAD_COMMAND,
  type GoBotDecision,
  type GoBotLevel,
  type GoKatagoLevelSpec,
  type GoKatagoNet,
  type GoState,
  goKatagoAgreedDead,
  goKatagoEligible,
  goKatagoGenmoveCommand,
  goKatagoParamCommands,
  goKatagoPlaysLevel,
  goKatagoRandomMove,
  goKatagoRulesMismatch,
  goKatagoServedSpec,
  goKatagoSyncCommands,
  goMoveFillsOwnEye,
  parseGoKatagoDeadList,
  parseGoKatagoGenmove,
} from '@mistboard/game';
import { engineErrorText } from './engine-trouble-alert.js';
import { type GoSearchOptions, goBotSearchWorker } from './go-bot-search-worker.js';
import { logger } from './obs.js';
import { resolveFsfVariantIniPath } from './uci-engine-harness.js';

export const KATAGO_GO_CONFIG_FILE = 'katago-go-gtp.cfg';
/** The hard deadline when a caller names no budget, as the live seat's cap. */
const DEFAULT_MOVE_TIMEOUT_MS = 2_000;
/** A failed attempt is retried only with at least this long left of its limit. */
export const GO_KATAGO_RETRY_MIN_MS = 250;
/** Spawn, net load and the rules check; b10c128 is ready in ~0.4 s, the
 * human process (b6c96 plus the b18c384 human model) in ~2.3 s on an M-series
 * Mac, and past 10 s on prod just after a release, with every other engine
 * starting beside it (#1495). Past this the engine has failed to start. A start is bounded by this, never by the move that asked for it, so a
 * net slower to load than one move's budget still comes up warm. */
const START_TIMEOUT_MS = 30_000;
/** KataGo's own search clock stops this far inside the hard deadline. */
const SEARCH_TIME_SHARE = 0.75;
/** After the opponent's pass KataGo may run up to three more full searches to
 * settle whether to pass back, each with its own maxTime. Level 8 spends all of
 * its time on every one: at 30+20 that was 4 x 4.5 s against a 16 s kill, and
 * the bot failed in games that were over (four prod games, 2027-01-01). So the
 * four share one search's time. The other nets stop on visits. */
const SEARCHES_AFTER_PASS = 4;
/** KataGo's own clock on each dead-stone read (100 visits). */
const DEAD_READ_SECONDS = 0.4;

// ---- Transport ----

/** One GTP child as the session sees it; tests inject a fake. */
export type GtpTransport = {
  write(text: string): void;
  /** SIGKILL; idempotent. */
  kill(): void;
  /** Hold the event loop open only while a request is in flight. */
  setActive(active: boolean): void;
};

export type GtpHandlers = {
  onData(chunk: string): void;
  onExit(reason: string): void;
};

export type GtpSpawner = (net: GoKatagoNet, handlers: GtpHandlers) => GtpTransport;

export type GoKatagoConfig = {
  readonly binary: string;
  readonly nets: Readonly<Partial<Record<GoKatagoNet, string>>>;
  readonly configFile: string;
  /** The game review's net (MISTBOARD_KATAGO_NET_ANALYSIS). Level 8 plays it
   * too, as `nets.kata9x9`, in its own GTP process: the review's process is a
   * per-job `katago analysis` (JSON) child, which GTP cannot share. */
  readonly analysisNet?: string;
  /** `-override-config` text, for the ladder's fixed seed. */
  readonly overrides?: string;
};

function refStream(stream: unknown, method: 'ref' | 'unref'): void {
  const fn = (stream as { [key in typeof method]?: () => void } | null | undefined)?.[method];
  if (typeof fn === 'function') fn.call(stream);
}

/** The `katago gtp` arguments for one net's process. The human process
 * searches with the small net and draws its moves from the human model loaded
 * beside it. */
export function goKatagoProcessArgs(config: GoKatagoConfig, net: GoKatagoNet): string[] {
  const model = config.nets[net === 'human' ? 'small' : net];
  const human = net === 'human' ? config.nets.human : undefined;
  if (!model || (net === 'human' && !human)) throw new Error(`KataGo ${net} net is not configured`);
  const args = ['gtp', '-model', model, '-config', config.configFile];
  if (human) args.push('-human-model', human);
  const overrides = [
    ...(net === 'kata9x9' ? [GO_KATAGO_TOP_THREADS_OVERRIDE] : []),
    ...(config.overrides ? [config.overrides] : []),
  ];
  if (overrides.length > 0) args.push('-override-config', overrides.join(','));
  return args;
}

/**
 * Level 8's process searches on 4 threads, the other nets on the config's 2.
 * Time ends its searches, so threads are strength: on an M3 Max under load
 * (2026-12-17, the server's own replay-then-search loop, 2 s maxTime) the
 * 9x9 net's root reached a median 199 visits a move on 2 threads and 451 on
 * 4. The web container has 24 vCPUs.
 */
export const GO_KATAGO_TOP_THREADS_OVERRIDE = 'numSearchThreads=4,numEigenThreadsPerModel=4';

export function katagoProcessSpawner(config: GoKatagoConfig): GtpSpawner {
  return (net, handlers) => {
    const args = goKatagoProcessArgs(config, net);
    const child = spawn(config.binary, args, { stdio: ['pipe', 'pipe', 'ignore'] });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => handlers.onData(chunk));
    child.stdin.on('error', () => {
      /* the exit handler reports it */
    });
    child.once('error', (error) => handlers.onExit(`spawn failed: ${error.message}`));
    child.once('exit', (code, signal) => handlers.onExit(`exited ${code ?? signal}`));
    return {
      write: (text) => {
        child.stdin.write(text);
      },
      kill: () => {
        try {
          child.kill('SIGKILL');
        } catch {
          /* already gone */
        }
      },
      setActive: (active) => {
        const method = active ? 'ref' : 'unref';
        child[method]();
        refStream(child.stdin, method);
        refStream(child.stdout, method);
      },
    };
  };
}

// ---- Session ----

type GtpResponse = { readonly ok: boolean; readonly text: string };

type Waiter = {
  readonly expected: number;
  readonly responses: GtpResponse[];
  resolve(responses: GtpResponse[]): void;
  reject(error: Error): void;
};

/** A process nobody has asked anything for this long is stopped: the human one
 * holds about 900 MB, so it runs only while someone is playing it. */
export const GO_KATAGO_IDLE_MS = 10 * 60_000;

/** One KataGo GTP process for one net, kept warm between moves, stopped when
 * idle and respawned by the next request or after any failure. */
export class GoKatagoSession {
  private transport: GtpTransport | null = null;
  private buffer = '';
  private waiter: Waiter | null = null;
  private tail: Promise<unknown> = Promise.resolve();
  private starting: Promise<void> | null = null;
  private pending = 0;
  private idleTimer: NodeJS.Timeout | null = null;
  /** Processes spawned so far; tests read it. */
  spawns = 0;

  constructor(
    readonly net: GoKatagoNet,
    private readonly spawner: GtpSpawner,
    private readonly idleMs = GO_KATAGO_IDLE_MS,
  ) {}

  /** The engine's move for `state` at `spec`, checked legal in the kernel.
   * Rejects on a timeout, crash, garbled or illegal reply, or resign.
   * `timeoutMs` is the hard deadline (the process is killed past it);
   * KataGo's own clock is SEARCH_TIME_SHARE of `searchMs` or of what is left
   * of the deadline, whichever is less. */
  genmove(
    state: GoState,
    spec: GoKatagoLevelSpec,
    timeoutMs: number,
    mainNet = false,
    searchMs = timeoutMs,
  ) {
    const deadline = Date.now() + timeoutMs;
    return this.enqueue(async () => {
      await this.ensureStarted(deadline);
      const searchFor = Math.min(searchMs, deadline - Date.now());
      const answersPass = state.moves[state.moves.length - 1]?.type === 'pass';
      const searches = spec.net === 'kata9x9' && answersPass ? SEARCHES_AFTER_PASS : 1;
      const searchSeconds = Math.max(0.05, (searchFor * SEARCH_TIME_SHARE) / searches / 1000);
      const setup = [
        ...goKatagoSyncCommands(state),
        ...goKatagoParamCommands(spec, state, mainNet),
        `kata-set-param maxTime ${searchSeconds.toFixed(2)}`,
      ];
      const responses = await this.send([...setup, goKatagoGenmoveCommand(state)], deadline);
      const refused = responses.findIndex((response) => !response.ok);
      if (refused >= 0 && refused < setup.length) {
        // A position the kernel played and KataGo refuses: never guess past it.
        throw new Error(`KataGo refused "${setup[refused]}": ${responses[refused]!.text}`);
      }
      const reply = responses[responses.length - 1]!;
      if (!reply.ok) throw new Error(`KataGo genmove failed: ${reply.text}`);
      const parsed = parseGoKatagoGenmove(state, reply.text);
      if (parsed.kind === 'resign') throw new Error('KataGo resigned');
      if (parsed.kind === 'invalid') throw new Error(`KataGo move rejected: ${parsed.reason}`);
      return { move: parsed.move, search: parsed.search };
    });
  }

  /**
   * KataGo's dead stones in `ended`, a position two passes just closed, read
   * twice: `final_status_list dead` after the first closing pass (the player
   * who ended play to move) and again after both (the other player to move).
   * Only the stones both reads call dead are returned: a fight whose result
   * turns on who moves first is not settled, so it stays on the board for the
   * players to mark or play out. Rejects on a timeout, crash, refused command
   * or a reply naming a point that is off the board or holds no stone.
   */
  deadStones(ended: GoState, timeoutMs: number): Promise<number[]> {
    const deadline = Date.now() + timeoutMs;
    return this.enqueue(async () => {
      const last = ended.moves[ended.moves.length - 1];
      const before = ended.moves[ended.moves.length - 2];
      if (ended.phase !== 'scoring' || last?.type !== 'pass' || before?.type !== 'pass')
        throw new Error('KataGo dead stones: the position is not closed by two passes');
      await this.ensureStarted(deadline);
      const sync = goKatagoSyncCommands(ended);
      const closing = sync.pop()!;
      // genmove sets maxTime before every search, so this cap does not leak
      // into the next move.
      const setup = [...sync, `kata-set-param maxTime ${DEAD_READ_SECONDS}`];
      const commands = [...setup, GO_KATAGO_DEAD_COMMAND, closing, GO_KATAGO_DEAD_COMMAND];
      const responses = await this.send(commands, deadline);
      const refused = responses.findIndex((response) => !response.ok);
      if (refused >= 0)
        throw new Error(`KataGo refused "${commands[refused]}": ${responses[refused]!.text}`);
      const reads = [responses[setup.length]!, responses[setup.length + 2]!].map((response) =>
        parseGoKatagoDeadList(ended, response.text),
      );
      if (!reads[0] || !reads[1])
        throw new Error(
          `KataGo dead stones rejected: ${JSON.stringify(responses[setup.length]!.text.slice(0, 80))}`,
        );
      return goKatagoAgreedDead(reads[0], reads[1]);
    });
  }

  /** 'stopped' (no process), 'starting' (a start running, or queued by a
   * request that will run one), 'idle' (up, nothing asked) or 'busy' (up, a
   * request in flight or queued). */
  status(): 'stopped' | 'starting' | 'idle' | 'busy' {
    if (this.starting || (!this.transport && this.pending > 0)) return 'starting';
    if (!this.transport) return 'stopped';
    return this.pending > 0 ? 'busy' : 'idle';
  }

  /** Start the process ahead of its next move; resolves once it answers, at
   * once when it is up (never queued behind another game's search). */
  warm(): Promise<void> {
    if (this.transport && !this.starting) return Promise.resolve();
    return this.enqueue(() => this.ensureStarted(Date.now() + START_TIMEOUT_MS));
  }

  /** SIGKILL the process, rejecting anything in flight. */
  close(reason = 'closed'): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    const transport = this.transport;
    this.transport = null;
    this.buffer = '';
    const waiter = this.waiter;
    this.waiter = null;
    waiter?.reject(new Error(`KataGo ${this.net} ${reason}`));
    transport?.kill();
  }

  private enqueue<T>(op: () => Promise<T>): Promise<T> {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.pending += 1;
    const run = this.tail.then(op, op).finally(() => {
      this.pending -= 1;
      if (this.pending === 0 && this.transport) this.armIdleStop();
    });
    this.tail = run.catch(() => undefined);
    return run;
  }

  private armIdleStop(): void {
    this.idleTimer = setTimeout(() => this.close('idle'), this.idleMs);
    this.idleTimer.unref();
  }

  /**
   * Resolves once the process is up and its rules checked. A start runs to
   * START_TIMEOUT_MS whatever `deadline` is: a request whose deadline comes
   * first rejects ("still starting") and the start carries on for the next one.
   */
  private async ensureStarted(deadline: number): Promise<void> {
    if (this.transport && !this.starting) return;
    // A request that waited out its deadline behind another spawns nothing.
    if (deadline <= Date.now()) throw new Error(`KataGo ${this.net} deadline passed in queue`);
    if (!this.starting) {
      this.starting = this.start().finally(() => {
        this.starting = null;
      });
    }
    const starting = this.starting;
    const wait = deadline - Date.now();
    if (wait <= 0) throw new Error(`KataGo ${this.net} is still starting`);
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`KataGo ${this.net} is still starting`)), wait);
      timer.unref();
    });
    try {
      await Promise.race([starting, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async start(): Promise<void> {
    this.spawns += 1;
    let transport: GtpTransport | null = null;
    transport = this.spawner(this.net, {
      onData: (chunk) => {
        if (this.transport === transport) this.onData(chunk);
      },
      onExit: (reason) => {
        if (this.transport === transport) this.close(reason);
      },
    });
    this.transport = transport;
    const responses = await this.send(
      ['boardsize 9', 'kata-set-rules chinese-ogs', 'kata-get-rules'],
      Date.now() + START_TIMEOUT_MS,
    );
    const failed = responses.find((response) => !response.ok);
    const mismatch = failed ? `refused: ${failed.text}` : goKatagoRulesMismatch(responses[2]!.text);
    if (mismatch) {
      this.close('rules mismatch');
      throw new Error(`KataGo ${this.net} rules differ from the kernel: ${mismatch}`);
    }
  }

  private send(commands: readonly string[], deadline: number): Promise<GtpResponse[]> {
    const transport = this.transport;
    if (!transport) return Promise.reject(new Error(`KataGo ${this.net} is not running`));
    const wait = deadline - Date.now();
    if (wait <= 0) return Promise.reject(new Error(`KataGo ${this.net} deadline passed in queue`));
    return new Promise<GtpResponse[]>((resolve, reject) => {
      const timer = setTimeout(() => this.close(`timed out after ${wait} ms`), wait);
      timer.unref();
      const settle = () => {
        clearTimeout(timer);
        transport.setActive(false);
      };
      this.waiter = {
        expected: commands.length,
        responses: [],
        resolve: (responses) => {
          settle();
          resolve(responses);
        },
        reject: (error) => {
          settle();
          reject(error);
        },
      };
      transport.setActive(true);
      transport.write(`${commands.join('\n')}\n`);
    });
  }

  private onData(chunk: string): void {
    this.buffer += chunk.replace(/\r/g, '');
    for (;;) {
      const end = this.buffer.indexOf('\n\n');
      if (end < 0) return;
      const block = this.buffer.slice(0, end).replace(/^\n+/, '');
      this.buffer = this.buffer.slice(end + 2);
      if (block === '') continue;
      const waiter = this.waiter;
      const status = block[0];
      if (!waiter || (status !== '=' && status !== '?')) {
        this.close(
          waiter ? `garbled reply ${JSON.stringify(block.slice(0, 40))}` : 'spoke unasked',
        );
        return;
      }
      waiter.responses.push({ ok: status === '=', text: block.slice(1).trim() });
      if (waiter.responses.length === waiter.expected) {
        this.waiter = null;
        waiter.resolve(waiter.responses);
      }
    }
  }
}

// ---- Provider ----

/** Where the production image puts the binary and its nets (engine-assets.sh,
 * fetch-katago-go-nets.sh). The nets install all together or not at all. */
export const GO_KATAGO_IMAGE_ENV = {
  MISTBOARD_KATAGO_PATH: '/app/bin/katago-go',
  MISTBOARD_KATAGO_NET_SMALL: '/app/bin/katago-go-small.txt.gz',
  MISTBOARD_KATAGO_NET_LARGE: '/app/bin/katago-go-large.txt.gz',
  MISTBOARD_KATAGO_NET_HUMAN: '/app/bin/katago-go-human.bin.gz',
  MISTBOARD_KATAGO_NET_ANALYSIS: '/app/bin/katago-go-analysis.bin.gz',
} as const;

const GO_KATAGO_VARS = Object.keys(GO_KATAGO_IMAGE_ENV) as (keyof typeof GO_KATAGO_IMAGE_ENV)[];

/** The boot check's probe: the binary's path, or throws naming what is missing
 * from the image or from the variables that replace it. */
export function goKatagoPath(
  env: NodeJS.ProcessEnv = process.env,
  exists: (path: string) => boolean = existsSync,
): string {
  const source = GO_KATAGO_VARS.some((name) => env[name] !== undefined) ? env : GO_KATAGO_IMAGE_ENV;
  const missing = GO_KATAGO_VARS.filter((name) => {
    const path = source[name]?.trim();
    return !path || !exists(path);
  });
  if (missing.length > 0) {
    throw new Error(
      `KataGo for Go is incomplete: ${missing.map((name) => `${name}=${source[name] ?? '(unset)'}`).join(', ')}`,
    );
  }
  return source.MISTBOARD_KATAGO_PATH as string;
}

/** What the boot check logs when KataGo for Go is whole: the binary and each
 * net, by path (image paths, no secrets). Throws as goKatagoPath does. */
export function goKatagoFiles(
  env: NodeJS.ProcessEnv = process.env,
  exists: (path: string) => boolean = existsSync,
): Record<string, string> {
  goKatagoPath(env, exists);
  const source = GO_KATAGO_VARS.some((name) => env[name] !== undefined) ? env : GO_KATAGO_IMAGE_ENV;
  return {
    binary: source.MISTBOARD_KATAGO_PATH as string,
    small: source.MISTBOARD_KATAGO_NET_SMALL as string,
    large: source.MISTBOARD_KATAGO_NET_LARGE as string,
    human: source.MISTBOARD_KATAGO_NET_HUMAN as string,
    analysis: source.MISTBOARD_KATAGO_NET_ANALYSIS as string,
  };
}

/** The variables, each a path (the review net optional). With none of them set,
 * the production image's own files, when it has them all. Null (nothing spawned) unless the binary
 * and at least one net are set and exist. The human model needs the small net
 * as its main net, and is left out when only it is set: levels 4 and 5 then
 * fail closed. */
export function resolveGoKatagoConfig(
  env: NodeJS.ProcessEnv = process.env,
  exists: (path: string) => boolean = existsSync,
): GoKatagoConfig | null {
  if (GO_KATAGO_VARS.every((name) => env[name] === undefined)) {
    // Quiet when absent: that is every dev machine, and the boot check reports prod.
    if (!GO_KATAGO_VARS.every((name) => exists(GO_KATAGO_IMAGE_ENV[name]))) return null;
    return resolveGoKatagoConfig({ ...GO_KATAGO_IMAGE_ENV }, exists);
  }
  const binary = env.MISTBOARD_KATAGO_PATH?.trim();
  const small = env.MISTBOARD_KATAGO_NET_SMALL?.trim();
  const large = env.MISTBOARD_KATAGO_NET_LARGE?.trim();
  const analysisNet = env.MISTBOARD_KATAGO_NET_ANALYSIS?.trim();
  let human = env.MISTBOARD_KATAGO_NET_HUMAN?.trim();
  if (!binary || (!small && !large)) return null;
  if (human && !small) {
    logger.warn({ kind: 'go_katago_human_needs_small', at: Date.now() });
    human = undefined;
  }
  const missing = [binary, small, large, human, analysisNet].filter(
    (path) => path && !exists(path),
  );
  if (missing.length > 0) {
    logger.warn({ kind: 'go_katago_missing_asset', paths: missing, at: Date.now() });
    return null;
  }
  return {
    binary,
    nets: {
      ...(small ? { small } : {}),
      ...(large ? { large } : {}),
      ...(analysisNet ? { kata9x9: analysisNet } : {}),
      ...(human ? { human } : {}),
    },
    ...(analysisNet ? { analysisNet } : {}),
    configFile: resolveFsfVariantIniPath(KATAGO_GO_CONFIG_FILE),
  };
}

export class GoKatagoProvider {
  private readonly sessions = new Map<GoKatagoNet, GoKatagoSession>();

  constructor(
    private readonly nets: ReadonlySet<GoKatagoNet>,
    private readonly spawner: GtpSpawner,
    private readonly idleMs = GO_KATAGO_IDLE_MS,
  ) {}

  static fromConfig(config: GoKatagoConfig): GoKatagoProvider {
    const nets = new Set(Object.keys(config.nets) as GoKatagoNet[]);
    return new GoKatagoProvider(nets, katagoProcessSpawner(config));
  }

  /** The level's spec when this provider plays it in `state`, else null (its
   * net is absent, the level is a TypeScript one, or KataGo cannot play the
   * position). */
  specFor(state: GoState, level: GoBotLevel): GoKatagoLevelSpec | null {
    if (!goKatagoEligible(state)) return null;
    return goKatagoServedSpec(level, this.nets);
  }

  async decide(
    state: GoState,
    spec: GoKatagoLevelSpec,
    options: GoSearchOptions,
  ): Promise<GoBotDecision> {
    const started = Date.now();
    const budget = options.timeMs ?? DEFAULT_MOVE_TIMEOUT_MS;
    const limit = Math.max(budget, options.limitMs ?? budget);
    const random = goKatagoRandomMove(state, spec, options.seed);
    let played = random
      ? { move: random, search: null }
      : await this.session(spec.net).genmove(state, spec, limit, false, budget);
    if (!random && spec.net === 'human' && goMoveFillsOwnEye(state, played.move)) {
      // The human policy now and then fills its own eye. The main net picks this
      // move instead; if it wants the point too, the point matters.
      const left = limit - (Date.now() - started);
      played = await this.session(spec.net).genmove(state, spec, left, true, budget);
    }
    // KataGo's own count and winrate for the search that chose the move, so a
    // search cut short shows in the record; 0 and 0.5 when nothing searched.
    return {
      move: played.move,
      resign: false,
      info: {
        reason: random ? 'random-move' : 'search',
        playouts: played.search?.visits ?? 0,
        winRate: played.search?.winRate ?? 0.5,
        pv: [played.move],
        elapsedMs: Date.now() - started,
      },
    };
  }

  /** Dead stones in a position two passes closed, on deadReadNet's process. */
  deadStones(ended: GoState, timeoutMs: number): Promise<number[]> {
    const net = this.deadReadNet();
    if (!net) return Promise.reject(new Error('KataGo has no net'));
    return this.session(net).deadStones(ended, timeoutMs);
  }

  /**
   * The net a dead-stone read runs on: a process already up, large before
   * small and an idle one before one busy with another room's search; else
   * one already starting; else small, the cheaper to start (large only on a
   * server without small). The human process is never used: its search keys
   * are a level's, not a read's. Null without either net.
   */
  deadReadNet(): 'large' | 'small' | null {
    const nets = (['large', 'small'] as const).filter((net) => this.nets.has(net));
    const status = (net: GoKatagoNet) => this.sessions.get(net)?.status() ?? 'stopped';
    for (const wanted of ['idle', 'busy', 'starting'] as const) {
      const found = nets.find((net) => status(net) === wanted);
      if (found) return found;
    }
    return nets.includes('small') ? 'small' : (nets[0] ?? null);
  }

  /** Start the dead-stone read's net when none is up or starting; resolves at
   * once when one is. */
  async warmDeadRead(): Promise<void> {
    const net = this.deadReadNet();
    if (net) await this.session(net).warm();
  }

  /** Start the process `level` plays on, or resolve at once when it is up. The
   * human one loads for over two seconds, longer than one move may take. */
  async warmFor(level: GoBotLevel): Promise<void> {
    const spec = goKatagoServedSpec(level, this.nets);
    if (spec) await this.session(spec.net).warm();
  }

  /** Whether `level`'s process is up or still loading; null when this server
   * has no net for the level. */
  loadState(level: GoBotLevel): 'up' | 'starting' | 'stopped' | null {
    const spec = goKatagoServedSpec(level, this.nets);
    if (!spec) return null;
    const status = this.session(spec.net).status();
    return status === 'idle' || status === 'busy' ? 'up' : status;
  }

  session(net: GoKatagoNet): GoKatagoSession {
    let session = this.sessions.get(net);
    if (!session) {
      session = new GoKatagoSession(net, this.spawner, this.idleMs);
      this.sessions.set(net, session);
    }
    return session;
  }

  close(): void {
    for (const session of this.sessions.values()) session.close();
  }
}

export type GoBotSearch = (state: GoState, options: GoSearchOptions) => Promise<GoBotDecision>;

let defaultProvider: GoKatagoProvider | null | undefined;

/** The process-wide provider, resolved once from the environment. */
export function goKatagoProvider(): GoKatagoProvider | null {
  if (defaultProvider === undefined) {
    const config = resolveGoKatagoConfig();
    defaultProvider = config ? GoKatagoProvider.fromConfig(config) : null;
  }
  return defaultProvider;
}

/** Start the process `level` plays on and wait until it is up or its start has
 * failed (START_TIMEOUT_MS at most, per start). Called when a bot room is
 * created and before each bot move, so a load never runs on a move's own
 * deadline (#1495). True once it is up; a failure is logged, never thrown. */
export async function warmGoKatago(
  level: GoBotLevel,
  provider: GoKatagoProvider | null = goKatagoProvider(),
): Promise<boolean> {
  if (!provider) return false;
  try {
    await provider.warmFor(level);
    return true;
  } catch (error) {
    logger.warn({
      kind: 'go_katago_warm_failed',
      level,
      error: (error as Error).message,
      at: Date.now(),
    });
    return false;
  }
}

/** After the human's pass, before the bot answers it: start the net the
 * dead-stone read will run on if the bot passes back, so that read finds it
 * up. Nothing starts when a net is already up (levels 6 to 8 keep large up).
 * Never waits for the start and never throws. */
export function warmGoDeadRead(provider: GoKatagoProvider | null = goKatagoProvider()): void {
  if (!provider) return;
  provider.warmDeadRead().catch((error: Error) => {
    logger.warn({
      kind: 'go_katago_warm_failed',
      net: 'dead-read',
      error: error.message,
      at: Date.now(),
    });
  });
}

/** A KataGo level that could not move: no binary or net for it on this
 * server, or KataGo failed the move and its one retry. The game fails closed. */
export class GoKatagoUnavailableError extends Error {
  constructor(
    message: string,
    readonly level: GoBotLevel,
  ) {
    super(message);
    this.name = 'GoKatagoUnavailableError';
  }
}

/**
 * The bot's move. A position KataGo cannot play (not 9x9 or a set-up start)
 * is the TypeScript search worker. Every level of an empty 9x9 start is KataGo
 * only: with no provider or no net for the level, or when the move fails and
 * its one retry does too (the retry runs only when at least
 * GO_KATAGO_RETRY_MIN_MS of `limitMs` is left), it throws
 * GoKatagoUnavailableError and never plays a TypeScript move instead.
 */
export async function searchGoBotMove(
  state: GoState,
  options: GoSearchOptions,
  deps: { provider?: GoKatagoProvider | null; search?: GoBotSearch; roomId?: string } = {},
): Promise<GoBotDecision> {
  const search = deps.search ?? ((s, o) => goBotSearchWorker.search(s, o));
  if (!goKatagoPlaysLevel(options.level) || !goKatagoEligible(state)) {
    return search(state, options);
  }
  const provider = deps.provider === undefined ? goKatagoProvider() : deps.provider;
  const spec = provider?.specFor(state, options.level) ?? null;
  if (!provider || !spec) {
    throw new GoKatagoUnavailableError(
      `KataGo has no ${provider ? 'net' : 'binary or nets'} for Go level ${options.level} on this server`,
      options.level,
    );
  }
  const started = Date.now();
  const budget = options.timeMs ?? DEFAULT_MOVE_TIMEOUT_MS;
  const limit = Math.max(budget, options.limitMs ?? budget);
  try {
    return await provider.decide(state, spec, { ...options, timeMs: budget, limitMs: limit });
  } catch (first) {
    const left = limit - (Date.now() - started);
    if (left < GO_KATAGO_RETRY_MIN_MS) {
      throw new GoKatagoUnavailableError(engineErrorText(first), options.level);
    }
    logger.warn({
      kind: 'go_katago_retry',
      roomId: deps.roomId,
      level: options.level,
      ply: state.moves.length,
      leftMs: left,
      error: engineErrorText(first),
      at: Date.now(),
    });
    try {
      return await provider.decide(state, spec, {
        ...options,
        timeMs: Math.min(budget, left),
        limitMs: left,
      });
    } catch (second) {
      throw new GoKatagoUnavailableError(
        `${engineErrorText(first)}; retry: ${engineErrorText(second)}`,
        options.level,
      );
    }
  }
}
