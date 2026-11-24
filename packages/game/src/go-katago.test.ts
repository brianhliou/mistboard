import assert from 'node:assert/strict';
import test from 'node:test';
import {
  GO_KATAGO_LEVELS,
  goKatagoEligible,
  goKatagoGenmoveCommand,
  goKatagoParamCommands,
  goKatagoRandomMove,
  goKatagoRulesMismatch,
  goKatagoSyncCommands,
  parseGoKatagoGenmove,
} from './go-katago.js';
import {
  checkGoMove,
  createGoState,
  type GoState,
  parseGoMove,
  playGoMove,
} from './variants-go.js';

const RULES =
  '{"friendlyPassOk":true,"hasButton":false,"ko":"POSITIONAL","scoring":"AREA","suicide":false,"tax":"NONE","whiteHandicapBonus":"N"}';

function play(state: GoState, ...moves: string[]): GoState {
  return moves.reduce((next, text) => {
    const played = playGoMove(next, parseGoMove(text, 9)!);
    assert.ok(played.ok);
    return played.state;
  }, state);
}

test('chinese-ogs as KataGo 1.18 reports it matches the kernel; any other rule does not', () => {
  assert.equal(goKatagoRulesMismatch(RULES), null);
  assert.match(goKatagoRulesMismatch(RULES.replace('AREA', 'TERRITORY'))!, /scoring="TERRITORY"/);
  assert.match(
    goKatagoRulesMismatch(RULES.replace('"suicide":false', '"suicide":true'))!,
    /suicide/,
  );
  assert.match(goKatagoRulesMismatch('{}')!, /ko=undefined/);
  assert.match(goKatagoRulesMismatch('null')!, /not an object/);
  assert.match(goKatagoRulesMismatch('oops')!, /not JSON/);
});

test('only an empty 9x9 start with a half-point komi goes to KataGo', () => {
  const start = createGoState({ size: 9, komi: 7.5 });
  assert.ok(goKatagoEligible(start));
  assert.ok(goKatagoEligible(play(start, 'E5')));
  assert.equal(goKatagoEligible(createGoState({ size: 13, komi: 7.5 })), false);
  assert.equal(goKatagoEligible({ ...start, root: start.root.replace(/^9/, '4B4') }), false);
  assert.equal(goKatagoEligible({ ...start, rules: { ...start.rules, komi: 7.25 } }), false);
  assert.equal(goKatagoEligible(play(start, 'pass', 'pass')), false, 'scoring is not a search');
});

test('the sync is the whole game in GTP, and genmove names the side to move', () => {
  const state = play(createGoState({ size: 9, komi: 7.5 }), 'E5', 'pass', 'J9');
  assert.deepEqual(goKatagoSyncCommands(state), [
    'clear_board',
    'komi 7.5',
    'play B E5',
    'play W pass',
    'play B J9',
  ]);
  assert.equal(goKatagoGenmoveCommand(state), 'genmove w');
});

test('every level sets every search key', () => {
  for (const [level, spec] of Object.entries(GO_KATAGO_LEVELS)) {
    const commands = goKatagoParamCommands(spec);
    assert.equal(commands.length, 3, `level ${level}`);
    assert.ok(
      commands.every((line) => /^kata-set-param \w+ [\d.]+$/.test(line)),
      `level ${level}`,
    );
  }
  assert.deepEqual(Object.keys(GO_KATAGO_LEVELS), ['4', '5', '6', '7', '8']);
});

test('levels 7 and 8 never play a random move', () => {
  assert.equal(GO_KATAGO_LEVELS[7]?.randomMove, 0);
  assert.equal(GO_KATAGO_LEVELS[8]?.randomMove, 0);
});

test('a genmove reply is a kernel-legal move, a resign, or rejected', () => {
  const state = play(createGoState({ size: 9, komi: 7.5 }), 'E5');
  assert.deepEqual(parseGoKatagoGenmove(state, ' d4 '), {
    kind: 'move',
    move: { type: 'place', point: 30 },
  });
  assert.deepEqual(parseGoKatagoGenmove(state, 'PASS'), { kind: 'move', move: { type: 'pass' } });
  assert.deepEqual(parseGoKatagoGenmove(state, 'resign'), { kind: 'resign' });
  assert.deepEqual(parseGoKatagoGenmove(state, 'E5'), {
    kind: 'invalid',
    reason: 'illegal in the kernel: occupied',
  });
  assert.equal(parseGoKatagoGenmove(state, 'K10').kind, 'invalid');
  assert.equal(parseGoKatagoGenmove(state, '').kind, 'invalid');
});

test('the random move is seeded, legal, keeps eyes, and never answers a pass', () => {
  const spec = { ...GO_KATAGO_LEVELS[4]!, randomMove: 1 };
  const state = play(createGoState({ size: 9, komi: 7.5 }), 'E5', 'D4');
  const move = goKatagoRandomMove(state, spec, 42);
  assert.ok(move && checkGoMove(state, move).ok);
  assert.deepEqual(goKatagoRandomMove(state, spec, 42), move);
  assert.equal(goKatagoRandomMove(play(state, 'pass'), spec, 42), null);
  assert.equal(goKatagoRandomMove(state, { ...spec, randomMove: 0 }, 42), null);
  // Black's own eye at E5 (stones on its four sides, White far away) is never filled.
  const eye = play(
    createGoState({ size: 9, komi: 7.5 }),
    'D5',
    'J9',
    'F5',
    'J8',
    'E4',
    'J7',
    'E6',
    'J6',
  );
  for (let seed = 0; seed < 200; seed += 1) {
    assert.notDeepEqual(goKatagoRandomMove(eye, spec, seed), { type: 'place', point: 40 });
  }
});
