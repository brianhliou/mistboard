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

// The article's numbers, recomputed from the records it cites.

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
const blocks = [
  ...(jungleDrawArticle.intro ?? []),
  ...jungleDrawArticle.sections.flatMap((s) => s.blocks),
];
const prose = [
  jungleDrawArticle.summary,
  ...(jungleDrawArticle.tldr ?? []),
  ...jungleDrawArticle.sections.map((s) => s.heading),
  ...blocks.map((b) => (b && 'text' in b ? b.text : '')),
].join('\n');
const table = blocks.find((b) => b && b.kind === 'table') as { rows: string[][] };

const games = JUNGLE_DRAWS.games;
const draws = games.filter((g) => g.result === 'draw');
const repeated = draws.filter((g) => g.end === 'repetition');
const quiet = draws.filter((g) => g.end === 'progress-clock');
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
    expect(prose).toContain(`${draws.length} times in ${games.length} games`);
    expect(prose).toContain(
      `${by('timeout')} came on the clock, ${by('resignation')} by resignation and ${by('race')} by reaching the den`,
    );
    expect(losses.map((g) => [g.end, g.date])).toEqual([['timeout', '2026-11-12']]);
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

  it('fills the table from the replayed draws', () => {
    const human = repeated.map((g) => ({ g, ...classify(g.moves!.split(' ')) }));
    const matchDraws = match.filter((g) => g.result === 'draw');
    expect(matchDraws.every((g) => g.reason === 'repetition')).toBe(true);
    const bots = matchDraws.map((g) => classify(g.moves).kind);
    const people = human.map((x) => x.kind);
    expect(table.rows.map((r) => r.slice(1).map(Number))).toEqual([
      [count(people, 'waiting'), count(bots, 'waiting')],
      [count(people, 'chase'), count(bots, 'chase')],
      [count(people, 'other'), count(bots, 'other')],
      [quiet.length, 0],
      [draws.length, matchDraws.length],
    ]);
    const chases = human.filter((x) => x.kind === 'chase');
    expect(chases.every((x) => x.chaser === x.g.katago)).toBe(true);
    expect(prose).toContain(
      `${chases.length} of the ${draws.length} draws against people and ${count(bots, 'chase')} of the ${matchDraws.length} against Misty`,
    );
    expect(count(people, 'other')).toBe(0);
    expect(prose).toContain(
      `Of the ${draws.length} draws against people, ${count(people, 'waiting')} came from waiting and ${chases.length} from chasing. The other ${quiet.length} ran 100 moves`,
    );
    const won = match.filter((g) => g.winner !== null);
    expect(match).toHaveLength(200);
    expect(prose).toContain(`KataGo won ${won.length}, lost none and drew ${matchDraws.length}`);
  });

  it('counts the 100-move draws and the ones with no capture', () => {
    const captures = quiet.map((g) => replay(g.moves!.split(' ')).captures);
    expect(quiet).toHaveLength(6);
    expect(captures.filter((n) => n === 0)).toHaveLength(4);
    expect(prose).toContain(`which is how ${quiet.length} of the ${draws.length} draws ended`);
    const m = JUNGLE_DRAWS.mistySelfPlay;
    expect(prose).toContain(`In ${m.games} test games against itself, ${m.draws} were still drawn`);
    const chance = JUNGLE_DRAWS.winningByOwnEvaluation.winChance;
    expect(Object.keys(chance).sort()).toEqual(repeated.map((g) => g.id).sort());
    const winning = Object.values(chance).filter((x) => x > 0.5);
    expect(prose).toContain(
      `winning in ${winning.length} of the ${repeated.length} repetition draws against people`,
    );
  });

  it('shows the positions the prose describes', () => {
    const opener = games.find((g) => g.id === NO_CAPTURE_GAME)!;
    expect([opener.katago, opener.moves!.split(' ').length]).toEqual(['red', 200]);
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
    const embeds = blocks.filter((b) => b && b.kind === 'embed') as { path: string }[];
    expect(embeds.map((e) => e.path)).toEqual([
      `/embed/study/${DRAW_STUDY.id}/${DRAW_STUDY.noCapture}?ply=200`,
      `/embed/study/${DRAW_STUDY.id}/${DRAW_STUDY.loss}?ply=63`,
      `/embed/study/${DRAW_STUDY.id}/${DRAW_STUDY.waiting}?ply=4`,
      `/embed/study/${DRAW_STUDY.id}/${DRAW_STUDY.chase}?ply=38`,
    ]);
    if (jungleDrawArticle.status !== 'draft') expect(DRAW_STUDY.local).toBe(false);
  });

  it('states the no-capture limit the game uses', () => {
    expect(DEFAULT_JUNGLE_PROGRESS_CLOCK_LIMIT).toBe(200);
    expect(prose).toContain(
      `change ${quiet.length} of the ${draws.length} draws against people, and none of the 118`,
    );
  });
});
