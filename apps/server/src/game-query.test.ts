import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildGameQueryWhere } from './persistence-games.js';
import { parseGameQueryFilters } from './routes/games.js';

// ── buildGameQueryWhere: parameterization + clause construction ─────────────

test('buildGameQueryWhere with no filters constrains to completed games only', () => {
  const { clause, values } = buildGameQueryWhere({});
  assert.equal(clause, `games.status = 'completed'`);
  assert.deepEqual(values, []);
});

test('buildGameQueryWhere binds every value as a sequential parameter', () => {
  const { clause, values } = buildGameQueryWhere({
    variant: 'dark-chess',
    mode: 'pvp',
    result: 'white-wins',
    rated: false,
  });
  assert.match(clause, /games\.variant = \$1/);
  assert.match(clause, /games\.mode = \$2/);
  assert.match(clause, /games\.result = \$3/);
  assert.match(clause, /games\.rated = \$4/);
  assert.deepEqual(values, ['dark-chess', 'pvp', 'white-wins', false]);
});

test('buildGameQueryWhere never interpolates filter values into the SQL string', () => {
  const injection = `x'; DROP TABLE games; --`;
  const { clause, values } = buildGameQueryWhere({ variant: injection });
  assert.ok(!clause.includes(injection), 'value must not appear inline in the clause');
  assert.match(clause, /games\.variant = \$1/);
  assert.deepEqual(values, [injection]);
});

test('buildGameQueryWhere narrows to correspondence games by their room-created time control', () => {
  const { clause, values } = buildGameQueryWhere({ correspondence: true });
  assert.match(clause, / AND EXISTS \(/);
  assert.match(clause, /rc\.seq = 0/);
  assert.match(clause, /rc\.payload->'timeControl' \? 'daysPerMove'/);
  assert.doesNotMatch(clause, /NOT EXISTS/);
  assert.deepEqual(values, []);
  // Unset or false adds nothing.
  assert.equal(buildGameQueryWhere({ correspondence: false }).clause, `games.status = 'completed'`);
});

test('buildGameQueryWhere filters a time class by the same estimate that names it', () => {
  // A custom pace is stored like any other, so a speed is a band, not a list of
  // presets. The bounds come from constants, so nothing is bound for them.
  const blitz = buildGameQueryWhere({ timeClass: 'blitz', plyMin: 4 });
  assert.match(blitz.clause, /\(games\.initial_ms \+ 40 \* games\.increment_ms\) >= 180000/);
  assert.match(blitz.clause, /\(games\.initial_ms \+ 40 \* games\.increment_ms\) < 480000/);
  assert.match(blitz.clause, /games\.ply_count >= \$1/);
  assert.deepEqual(blitz.values, [4]);
  // Classical is open-ended, but a days-per-move allowance is not a live speed.
  const classical = buildGameQueryWhere({ timeClass: 'classical' });
  assert.match(classical.clause, />= 1500000/);
  assert.match(classical.clause, /games\.initial_ms < 86400000/);
});

test('buildGameQueryWhere applies ply and date bounds', () => {
  const from = new Date('2026-05-01T00:00:00.000Z');
  const to = new Date('2026-05-02T00:00:00.000Z');
  const { clause, values } = buildGameQueryWhere({
    plyMin: 20,
    plyMax: 200,
    endedFrom: from,
    endedTo: to,
  });
  assert.match(clause, /games\.ply_count >= \$1/);
  assert.match(clause, /games\.ply_count <= \$2/);
  assert.match(clause, /games\.ended_at >= \$3/);
  assert.match(clause, /games\.ended_at < \$4/);
  assert.deepEqual(values, [20, 200, from, to]);
});

// ── parseGameQueryFilters: validation + widening ────────────────────────────

function parse(query: string) {
  return parseGameQueryFilters(new URLSearchParams(query));
}

test('parseGameQueryFilters returns empty filters for an empty query', () => {
  const parsed = parse('');
  assert.ok('value' in parsed);
  assert.deepEqual(parsed.value, {});
});

test('parseGameQueryFilters rejects closed-set values it does not recognize', () => {
  assert.deepEqual(parse('mode=bogus'), { error: 'invalid_mode' });
  assert.deepEqual(parse('result=tie'), { error: 'invalid_result' });
  assert.deepEqual(parse('rated=maybe'), { error: 'invalid_rated' });
  assert.deepEqual(parse('timeClass=hyperbullet'), { error: 'invalid_time_class' });
  assert.deepEqual(parse('plyMin=-3'), { error: 'invalid_ply_min' });
  assert.deepEqual(parse('from=05-01-2026'), { error: 'invalid_from' });
});

test('parseGameQueryFilters maps rated true/false to a boolean', () => {
  const rated = parse('rated=true');
  assert.ok('value' in rated);
  assert.equal(rated.value.rated, true);
  const casual = parse('rated=false');
  assert.ok('value' in casual);
  assert.equal(casual.value.rated, false);
});

test('parseGameQueryFilters widens `to` to the end of the requested UTC day', () => {
  const parsed = parse('from=2026-05-01&to=2026-05-01');
  assert.ok('value' in parsed);
  assert.equal(parsed.value.endedFrom?.toISOString(), '2026-05-01T00:00:00.000Z');
  // Inclusive of all of 2026-05-01: upper bound is exclusive start of next day.
  assert.equal(parsed.value.endedTo?.toISOString(), '2026-05-02T00:00:00.000Z');
});

test('parseGameQueryFilters carries through valid filters', () => {
  const parsed = parse('variant=dark-chess&mode=pvp&timeClass=blitz&plyMin=20&offset=50&limit=25');
  assert.ok('value' in parsed);
  assert.deepEqual(parsed.value, {
    variant: 'dark-chess',
    mode: 'pvp',
    timeClass: 'blitz',
    plyMin: 20,
    offset: 50,
    limit: 25,
  });
});

// Chinese checkers (#1232): the admin browser filters a Blue win on blue-wins.
test('parseGameQueryFilters accepts the Chinese checkers blue-wins result', () => {
  assert.deepEqual(parse('result=blue-wins'), { value: { result: 'blue-wins' } });
});

test('buildGameQueryWhere matches a player by display name or exactly by account handle', () => {
  const { clause, values } = buildGameQueryWhere({ player: 'brianhliou' });
  assert.match(clause, /gp\.display_name ILIKE \$3/);
  assert.match(clause, /JOIN users u ON u\.id = gp\.subject_id/);
  assert.match(clause, /gp\.subject_type = 'user'/);
  assert.match(clause, /lower\(u\.handle\) = lower\(\$4\)/);
  assert.deepEqual(values, ['%brianhliou%', '%brianhliou%', '%brianhliou%', 'brianhliou']);
});
