import { readFileSync } from 'node:fs';
import {
  applyJungleMove,
  createInitialJungleState,
  DEFAULT_JUNGLE_PROGRESS_CLOCK_LIMIT,
  engineUciToJungleMove,
  getJungleLegalMoves,
  JUNGLE_DENS,
  JUNGLE_RANK,
  type JungleColor,
  type JungleGameState,
  junglePositionRepetitionKey,
  oppositeJungleColor,
} from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import { jungleDrawStudyPlan } from '../../../scripts/jungle-draw-study.mjs';
import {
  CHASE_GAME,
  DRAW_STUDY,
  drawnPosition,
  JUNGLE_DRAWS,
  jungleDrawArticle,
  NO_CAPTURE_GAME,
  PLAY_KATAGO,
  WAITING_GAME,
} from './articles/content/jungle-draw.js';
import { katagoJungleArticle } from './articles/content/katago-jungle.js';

// Both Jungle KataGo articles' numbers, recomputed from the records they cite:
// is-jungle-a-draw (KataGo against people) and katago-jungle (KataGo against
// Misty, in September and in the December rerun).

type Ids = Record<string, string>;
type Ply = { state: JungleGameState; ids: Ids; mover?: JungleColor; moved?: string; key: string };
type Kind = 'waiting' | 'chase' | 'other';

function replay(moves: string[]): { plies: Ply[]; captures: number } {
  let state = createInitialJungleState('t');
  let ids: Ids = Object.fromEntries(
    Object.entries(state.board).map(([sq, pc]) => [sq, `${pc!.color}:${pc!.role}`]),
  );
  // The kernel's own key blanks the side to move once a game is over, so the
  // last position is keyed by board and parity instead.
  const key = (s: JungleGameState, ply: number) =>
    `${ply % 2}${junglePositionRepetitionKey(s).slice(1 + junglePositionRepetitionKey(s).indexOf('|'))}`;
  const plies: Ply[] = [{ state, ids, key: key(state, 0) }];
  let captures = 0;
  let mover: JungleColor = 'red';
  moves.forEach((uci, i) => {
    const move = engineUciToJungleMove(uci)!;
    if (state.board[move.to]) captures++;
    const next = applyJungleMove(state, move);
    if (next === state) throw new Error(`illegal ${uci} at ply ${i + 1}`);
    const { [move.from]: moved, ...rest } = ids;
    ids = { ...rest, [move.to]: moved! };
    state = next;
    plies.push({ state, ids, mover, moved, key: key(state, i + 1) });
    mover = oppositeJungleColor(mover);
  });
  return { plies, captures };
}

const asIf = (state: JungleGameState, turn: JungleColor): JungleGameState => ({
  ...state,
  status: { type: 'playing', turn },
  positionCounts: {},
  progressClock: 0,
});

/** Animals `color` could win next move: no recapture, or worth more than the taker. */
function attacked({ state, ids }: Ply, color: JungleColor): { prey: Set<string>; den: boolean } {
  const prey = new Set<string>();
  let den = false;
  const now = asIf(state, color);
  const foe = oppositeJungleColor(color);
  for (const move of getJungleLegalMoves(now)) {
    if (move.to === JUNGLE_DENS[foe]) den = true;
    const victim = state.board[move.to];
    if (!victim) continue;
    const after = applyJungleMove(now, move);
    const recaptured =
      after.status.type === 'playing' && getJungleLegalMoves(after).some((m) => m.to === move.to);
    if (!recaptured || JUNGLE_RANK[victim.role] > JUNGLE_RANK[state.board[move.from]!.role]) {
      prey.add(ids[move.to]!);
    }
  }
  return { prey, den };
}

function classify(moves: string[]): { kind: Kind; chaser?: JungleColor; prey?: string } {
  const { plies } = replay(moves);
  const last = plies.at(-1)!;
  expect(last.state.status).toMatchObject({ type: 'finished', reason: 'repetition' });
  const seen = plies.flatMap((x, i) => (x.key === last.key ? [i] : []));
  expect(seen).toHaveLength(3);
  const loop = plies.slice(seen[1]! + 1);
  let anyAttack = false;
  for (const color of ['red', 'black'] as const) {
    const attacks = loop.filter((x) => x.mover === color).map((x) => attacked(x, color));
    const fled = new Set(loop.filter((x) => x.mover !== color).map((x) => x.moved!));
    const prey = [...fled].find((id) => attacks.every((a) => a.prey.has(id)));
    if (prey) return { kind: 'chase', chaser: color, prey };
    anyAttack ||= attacks.some((a) => a.prey.size > 0 || a.den);
  }
  return { kind: anyAttack ? 'other' : 'waiting' };
}

const count = (kinds: Kind[], kind: Kind) => kinds.filter((k) => k === kind).length;
const pct = (x: number) => Math.round(x * 100);
type AnyArticle = typeof jungleDrawArticle;
const blocksOf = (a: AnyArticle) => [...(a.intro ?? []), ...a.sections.flatMap((s) => s.blocks)];
const proseOf = (a: AnyArticle) =>
  [
    a.summary,
    ...(a.tldr ?? []),
    ...a.sections.map((s) => s.heading),
    ...blocksOf(a).map((b) => (b && 'text' in b ? b.text : '')),
    ...blocksOf(a).map((b) => (b && b.kind === 'table' ? (b.caption ?? '') : '')),
  ].join('\n');
const embedsOf = (a: AnyArticle) =>
  (blocksOf(a).filter((b) => b && b.kind === 'embed') as { path: string }[]).map((e) => e.path);
const tableRows = (a: AnyArticle) =>
  (blocksOf(a).filter((b) => b && b.kind === 'table') as { rows: string[][] }[]).map((t) => t.rows);

const prose = proseOf(jungleDrawArticle);
const kataProse = proseOf(katagoJungleArticle);

const games = JUNGLE_DRAWS.games;
const draws = games.filter((g) => g.result === 'draw');
const repeated = draws.filter((g) => g.end === 'repetition');
const quiet = draws.filter((g) => g.end === 'progress-clock');
const human = repeated.map((g) => ({ g, ...classify(g.moves!.split(' ')) }));
const chases = human.filter((x) => x.kind === 'chase');
const chance = JUNGLE_DRAWS.winningByOwnEvaluation.winChance;
const winning = Object.entries(chance).filter(([, x]) => x > 0.5);
const match = readFileSync('public/jungle-games/katago-vs-misty-2026-09-21.jsonl', 'utf8')
  .trim()
  .split('\n')
  .map(
    (line) =>
      JSON.parse(line) as {
        moves: string[];
        result: string;
        reason: string;
        winner: string | null;
        red: 'katago' | 'misty';
      },
  );

describe('is-jungle-a-draw numbers', () => {
  it('states the public record', () => {
    const wins = games.filter((g) => g.result === 'win');
    const losses = games.filter((g) => g.result === 'loss');
    const by = (end: string) => wins.filter((g) => g.end === end).length;
    expect(prose).toContain(`${wins.length} wins, ${draws.length} draws and ${losses.length} loss`);
    expect(prose).toContain(
      `${by('timeout')} came on the clock, ${by('resignation')} by resignation and ${by('race')} by reaching the den`,
    );
    expect(losses.map((g) => [g.end, g.date])).toEqual([['timeout', '2026-11-12']]);
    expect(prose).toContain(
      `People have played it ${games.length} times on Mistboard, and it has lost once, on time`,
    );
    expect(prose).toContain(`nobody has beaten it in these ${games.length} games`);
    // Spelled out at the start of a sentence.
    expect(draws).toHaveLength(19);
    expect(prose).toContain(
      'Nineteen of those games were drawn, most of them by the same position',
    );
    expect(repeated.length * 2).toBeGreaterThan(draws.length);
  });

  it('has KataGo a tiger up when it lost on time', () => {
    const loss = games.find((g) => g.result === 'loss')!;
    const { plies } = replay(loss.moves!.split(' '));
    const board = Object.values(plies.at(-1)!.state.board);
    const roles = (c: JungleColor) =>
      board
        .filter((x) => x!.color === c)
        .map((x) => x!.role)
        .sort();
    expect(loss.katago).toBe('black');
    expect(roles('black')).toHaveLength(8);
    expect(roles('black').filter((r) => !roles('red').includes(r))).toEqual(['tiger']);
    // Red has just moved, so it was KataGo's clock running.
    expect(plies.at(-1)!.mover).toBe('red');
  });

  it('sorts the draws into waiting, chases and the 100-move limit', () => {
    const people = human.map((x) => x.kind);
    expect(count(people, 'other')).toBe(0);
    expect(chases.every((x) => x.chaser === x.g.katago)).toBe(true);
    expect(prose).toContain(
      `Of the ${draws.length} draws, ${count(people, 'waiting')} came from waiting, ${chases.length} from KataGo chasing an animal and ${quiet.length} from 100 moves each without a capture`,
    );
    expect(prose).toContain(
      `Of the ${draws.length} draws against people, ${count(people, 'waiting')} came from waiting like this`,
    );
    expect(prose).toContain(`Another ${chases.length} came from KataGo chasing an animal`);
    expect(prose).toContain(`In ${winning.length} of those KataGo was winning by its own reading`);
    expect(prose).toContain(
      `the ${chases.length} chases among the draws against people. KataGo was the chaser in all of them, and our fix already stops it in the ${winning.length} it was winning`,
    );
  });

  it('has KataGo winning only in chases, the ones the fix stops', () => {
    expect(Object.keys(chance).sort()).toEqual(repeated.map((g) => g.id).sort());
    const chaseIds = new Set(chases.map((x) => x.g.id));
    expect(winning.every(([id]) => chaseIds.has(id))).toBe(true);
    expect(winning).toHaveLength(3);
    const range = winning.map(([, x]) => pct(x)).sort((a, b) => a - b);
    expect(kataProse).toContain(
      `people drew KataGo by repetition ${repeated.length} times. In ${winning.length} of those games KataGo rated its chance of winning outright at ${range[0]}% to ${range.at(-1)}%, and all ${winning.length} were chases`,
    );
    expect(kataProse).toContain(
      `KataGo rated its chance of winning outright at ${pct(chance[CHASE_GAME]!)}%`,
    );
  });

  it('counts the 100-move draws and the ones with no capture', () => {
    const captures = quiet.map((g) => replay(g.moves!.split(' ')).captures);
    expect(quiet).toHaveLength(6);
    expect(captures.filter((n) => n === 0)).toHaveLength(4);
    expect(prose).toContain(`which is how ${quiet.length} of the ${draws.length} draws ended`);
    expect(prose).toContain(
      `Against people, ${quiet.length} of the ${draws.length} draws ended at the 100-move limit`,
    );
    const m = JUNGLE_DRAWS.mistySelfPlay;
    expect(prose).toContain(`In ${m.games} test games against itself, ${m.draws} were still drawn`);
  });

  it('calls a game level only where KataGo read it so', () => {
    const reads = JUNGLE_DRAWS.katagoReads.games;
    const level = (id: string) =>
      reads[id]!.every((r) => Math.abs(r.score - 0.5) < 0.01 && r.winChance < 0.01);
    expect(level(WAITING_GAME)).toBe(true);
    expect(reads[WAITING_GAME]!.map((r) => r.ply)).toContain(4);
    expect(prose).toContain('KataGo read this position as level');
    expect(level(NO_CAPTURE_GAME)).toBe(true);
    const plies = reads[NO_CAPTURE_GAME]!.map((r) => r.ply);
    expect(Math.max(...plies)).toBeGreaterThanOrEqual(198);
    expect(prose).toContain(
      `KataGo read the game as level from move ${Math.min(...plies) / 2} to the end`,
    );
  });

  it('shows the positions the prose describes', () => {
    const opener = games.find((g) => g.id === NO_CAPTURE_GAME)!;
    expect([opener.katago, opener.moves!.split(' ').length]).toEqual(['red', 200]);
    expect(replay(opener.moves!.split(' ')).captures).toBe(0);
    expect(Object.keys(drawnPosition(NO_CAPTURE_GAME).board)).toHaveLength(16);
    const wait = games.find((g) => g.id === WAITING_GAME)!.moves!.split(' ');
    expect(wait).toHaveLength(12);
    expect(Math.min(...draws.map((g) => g.moves!.split(' ').length))).toBe(12);
    expect(drawnPosition(WAITING_GAME).board).toMatchObject({
      f1: { color: 'red', role: 'tiger' },
      b9: { color: 'black', role: 'tiger' },
    });
    expect(classify(games.find((g) => g.id === CHASE_GAME)!.moves!.split(' '))).toEqual({
      kind: 'chase',
      chaser: 'red',
      prey: 'black:wolf',
    });
    expect(drawnPosition(CHASE_GAME).board).toMatchObject({
      b8: { role: 'lion' },
      c9: { role: 'wolf' },
    });
    // The embed opens on the first of the three visits to that position.
    expect(drawnPosition(CHASE_GAME, 38).board).toEqual(drawnPosition(CHASE_GAME).board);
    expect(drawnPosition(WAITING_GAME, 4).board).toEqual(drawnPosition(WAITING_GAME).board);
  });

  it('opens the play dialog on Jungle against a bot the server offers', () => {
    const q = new URL(PLAY_KATAGO, 'https://mistboard.com').searchParams;
    expect([q.get('play'), q.get('gameSpecId'), q.get('engineId')]).toEqual([
      'computer',
      'jungle',
      'katago-jungle',
    ]);
    const server = readFileSync('../server/src/jungle-katago-engine.ts', 'utf8');
    expect(server).toContain(`KATAGO_JUNGLE_ENGINE_ID = '${q.get('engineId')}'`);
  });

  it('embeds the study, and never ships the local study ids', () => {
    const plan = jungleDrawStudyPlan(games);
    expect(plan.ops.filter((op) => op.op === 'add')).toHaveLength(draws.length);
    // Public only once the article is: until then the homepage would list it.
    expect(plan.create.visibility).toBe('unlisted');
    expect(embedsOf(jungleDrawArticle)).toEqual([
      `/embed/study/${DRAW_STUDY.id}/${DRAW_STUDY.loss}?ply=63`,
      `/embed/study/${DRAW_STUDY.id}/${DRAW_STUDY.waiting}?ply=4`,
    ]);
    // The chase moved to the bug story.
    expect(
      embedsOf(katagoJungleArticle).filter((p) => p.startsWith(`/embed/study/${DRAW_STUDY.id}/`)),
    ).toEqual([`/embed/study/${DRAW_STUDY.id}/${DRAW_STUDY.chase}?ply=38`]);
    if (jungleDrawArticle.status !== 'draft') expect(DRAW_STUDY.local).toBe(false);
  });

  it('states the no-capture limit the game uses', () => {
    expect(DEFAULT_JUNGLE_PROGRESS_CLOCK_LIMIT).toBe(200);
    expect(prose).toContain('after 100 moves each without a capture');
    expect(kataProse).toContain('drawn after 100 moves each without a capture');
  });

  it('leaves the bug draws to katago-jungle', () => {
    expect(tableRows(jungleDrawArticle)).toEqual([]);
    // Only the correction note still names the September draws.
    const body = jungleDrawArticle.sections
      .flatMap((s) => s.blocks)
      .map((b) => (b && 'text' in b ? b.text : ''))
      .join('\n');
    expect(body).not.toContain('118');
    expect(prose).toContain('](/blog/katago-jungle)');
  });
});

describe('katago-jungle: the September match', () => {
  const won = match.filter((g) => g.winner !== null);
  const drawn = match.filter((g) => g.result === 'draw');

  it('states the score and the table from the published records', () => {
    expect(match).toHaveLength(200);
    expect(won.every((g) => g.winner === 'katago')).toBe(true);
    expect(drawn.every((g) => g.reason === 'repetition')).toBe(true);
    expect(kataProse).toContain(
      `hzyhhzy's engine won ${won.length}, lost none and drew ${drawn.length}`,
    );
    expect(kataProse).toContain(`KataGo beat Misty ${won.length} to 0, with ${drawn.length} draws`);
    const side = (red: boolean) => {
      const own = match.filter((g) => (g.red === 'katago') === red);
      const w = own.filter((g) => g.winner === 'katago').length;
      const d = own.filter((g) => g.result === 'draw').length;
      return [`As ${red ? 'Red' : 'Blue'}, ${own.length} games`, `${w}`, `${d}`, '0'];
    };
    const [september] = tableRows(katagoJungleArticle);
    expect(september!.map((r) => r.slice(0, 4))).toEqual([
      side(true),
      side(false),
      ['Total', `${won.length}`, `${drawn.length}`, '0'],
    ]);
  });
});

describe('katago-jungle: the December rerun', () => {
  const rerun = JUNGLE_DRAWS.guardedMatch;
  const finished = rerun.games;
  const wins = finished.filter((g) => g.result === 'win');
  const drawn = finished.filter((g) => g.result === 'draw');
  const missing = rerun.planned - finished.length;

  it('is the match it says it reran', () => {
    expect([rerun.visits, rerun.mistyNodes, rerun.planned]).toEqual([1000, 5_000_000, 100]);
    expect(new Set(finished.map((g) => g.game)).size).toBe(finished.length);
    expect(finished.every((g) => g.game >= 0 && g.game < rerun.planned)).toBe(true);
    expect(finished.filter((g) => g.result === 'loss')).toEqual([]);
    expect(wins.every((g) => g.end === 'den')).toBe(true);
    expect(drawn.every((g) => g.end === 'repetition' && g.katago === 'black')).toBe(true);
  });

  it('states the result and the missing games', () => {
    expect([finished.length, wins.length, drawn.length, missing]).toEqual([73, 69, 4, 27]);
    expect(kataProse).toContain(
      `KataGo won ${wins.length} of the ${finished.length} games that finished`,
    );
    expect(katagoJungleArticle.summary).toContain(
      `it won ${wins.length} of ${finished.length} games against Misty`,
    );
    expect(kataProse).toContain(
      `Only ${finished.length} games finished. We lost the other ${missing}`,
    );
    expect(kataProse).toContain(
      `Even if all ${missing} missing games had been draws, KataGo would have won ${wins.length} of ${rerun.planned}. In September it won ${match.filter((g) => g.winner).length} of ${match.length}.`,
    );
    const side = (color: 'red' | 'black') => {
      const own = finished.filter((g) => g.katago === color);
      const w = own.filter((g) => g.result === 'win').length;
      const d = own.filter((g) => g.result === 'draw').length;
      return [`As ${color === 'red' ? 'Red' : 'Blue'}, ${own.length} games`, `${w}`, `${d}`, '0'];
    };
    const [, december] = tableRows(katagoJungleArticle);
    expect(december).toEqual([
      side('red'),
      side('black'),
      [`Total, ${finished.length} games`, `${wins.length}`, `${drawn.length}`, '0'],
    ]);
  });

  it('splits the draws by the score that slipped past the check', () => {
    expect(drawn.every((g) => g.guardFired === 0 && g.score !== undefined)).toBe(true);
    const missed = drawn.filter((g) => g.score! > 0.55);
    const fair = drawn.filter((g) => g.score! <= 0.55);
    expect([missed.length, fair.length]).toEqual([3, 1]);
    // Outright win chance = score - draw share / 2, under the first fix's 50%.
    expect(missed.every((g) => g.score! - g.drawRate! / 2 < 0.5)).toBe(true);
    const range = missed.map((g) => pct(g.score!)).sort((a, b) => a - b);
    expect(kataProse).toContain('Three of the four draws slipped past the check');
    expect(kataProse).toContain(
      `KataGo scored itself ${range[0]}% to ${range.at(-1)}% in those three games`,
    );
    expect(kataProse).toContain(
      `KataGo scored itself ${pct(fair[0]!.score!)}% there, close to level`,
    );
  });
});
