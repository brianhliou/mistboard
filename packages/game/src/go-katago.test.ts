import assert from 'node:assert/strict';
import test from 'node:test';
import {
  GO_KATAGO_FALLBACK_LEVELS,
  GO_KATAGO_LEVELS,
  type GoKatagoNet,
  goKatagoAgreedDead,
  goKatagoEligible,
  goKatagoGenmoveCommand,
  goKatagoParamCommands,
  goKatagoPositionEligible,
  goKatagoRandomMove,
  goKatagoRulesMismatch,
  goKatagoServedSpec,
  goKatagoSyncCommands,
  goMoveFillsOwnEye,
  isGoKatagoHumanProfile,
  parseGoKatagoDeadList,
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
  assert.ok(
    goKatagoPositionEligible(play(start, 'pass', 'pass')),
    'but its dead stones may be read',
  );
  assert.equal(goKatagoPositionEligible(createGoState({ size: 13, komi: 7.5 })), false);
});

test('a dead list names stones on this board or is discarded whole', () => {
  const ended = play(createGoState({ size: 9, komi: 7.5 }), 'C3', 'G7', 'J9', 'pass', 'pass');
  const point = (text: string) => (parseGoMove(text, 9) as { point: number }).point;
  assert.deepEqual(parseGoKatagoDeadList(ended, ''), []);
  assert.deepEqual(
    parseGoKatagoDeadList(ended, ' g7  J9\nG7 '),
    [point('G7'), point('J9')].sort((a, b) => a - b),
  );
  for (const bad of ['G7 E5', 'G7 Z9', 'G7 I3', 'G7 pass', 'G7 !!', 'G7 C10', 'garbage'])
    assert.equal(parseGoKatagoDeadList(ended, bad), null, bad);
  assert.deepEqual(goKatagoAgreedDead([5, 1, 9], [9, 2, 1]), [1, 9]);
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

test('every level sets every search key, and a human level every Human SL key', () => {
  const state = createGoState({ size: 9, komi: 7.5 });
  const all = [...Object.entries(GO_KATAGO_LEVELS), ...Object.entries(GO_KATAGO_FALLBACK_LEVELS)];
  for (const [level, spec] of all) {
    const commands = goKatagoParamCommands(spec, state);
    const keys = commands.map((line) => line.split(' ')[1]);
    assert.deepEqual(
      keys,
      spec.net === 'human'
        ? [
            'maxVisits',
            'chosenMoveTemperature',
            'chosenMoveTemperatureEarly',
            'chosenMovePrune',
            'chosenMoveTemperatureOnlyBelowProb',
            'humanSLProfile',
            'humanSLChosenMoveProp',
            'humanSLChosenMoveIgnorePass',
          ]
        : [
            'maxVisits',
            'chosenMoveTemperature',
            'chosenMoveTemperatureEarly',
            'chosenMovePrune',
            'chosenMoveTemperatureOnlyBelowProb',
          ],
      `level ${level} on ${spec.net}`,
    );
    assert.ok(
      commands.every((line) => /^kata-set-param \w+ ([\d.]+|preaz_\w+|true)$/.test(line)),
      `level ${level}`,
    );
  }
  assert.deepEqual(Object.keys(GO_KATAGO_LEVELS), ['4', '5', '6', '7', '8']);
  assert.deepEqual(Object.keys(GO_KATAGO_FALLBACK_LEVELS), ['4', '5', '6']);
});

test('no KataGo level plays a random move', () => {
  for (const spec of [
    ...Object.values(GO_KATAGO_LEVELS),
    ...Object.values(GO_KATAGO_FALLBACK_LEVELS),
  ]) {
    assert.equal(spec?.randomMove, 0);
  }
});

test('levels 4 and 5 imitate human ranks, weakest first; 6 to 8 search the large net, each deeper', () => {
  const rank = (level: 4 | 5) => {
    const spec = GO_KATAGO_LEVELS[level];
    assert.equal(spec?.net, 'human', `level ${level}`);
    assert.ok(spec.human && isGoKatagoHumanProfile(spec.human.profile), `level ${level}`);
    const [, n, unit] = /^preaz_(\d+)([kd])$/.exec(spec.human.profile)!;
    return unit === 'd' ? Number(n) : 1 - Number(n);
  };
  assert.ok(rank(4) < rank(5));
  const visits = ([6, 7, 8] as const).map((level) => {
    const spec = GO_KATAGO_LEVELS[level];
    assert.equal(spec?.net, 'large');
    assert.equal(spec?.human, undefined);
    assert.equal(spec?.params.chosenMoveTemperatureOnlyBelowProb, 1);
    return spec.params.maxVisits;
  });
  assert.ok(visits[0]! < visits[1]! && visits[1]! < visits[2]!);
});

test('only real preaz ranks are human profiles', () => {
  for (const ok of ['preaz_20k', 'preaz_1k', 'preaz_12k', 'preaz_1d', 'preaz_9d'])
    assert.ok(isGoKatagoHumanProfile(ok), ok);
  for (const bad of ['preaz_21k', 'preaz_0k', 'preaz_10d', 'rank_5k', 'preaz_5k ', 'preaz_5k\n'])
    assert.equal(isGoKatagoHumanProfile(bad), false, JSON.stringify(bad));
});

test('a human level draws from the human policy until the opponent passes, then the main net decides', () => {
  const spec = GO_KATAGO_LEVELS[4]!;
  const prop = (state: GoState) =>
    goKatagoParamCommands(spec, state).find((line) => line.includes('humanSLChosenMoveProp'));
  const start = createGoState({ size: 9, komi: 7.5 });
  assert.equal(prop(start), 'kata-set-param humanSLChosenMoveProp 1');
  assert.equal(prop(play(start, 'E5', 'D4')), 'kata-set-param humanSLChosenMoveProp 1');
  assert.equal(prop(play(start, 'E5', 'pass')), 'kata-set-param humanSLChosenMoveProp 0');
  // A stone after the pass hands the choice back to the human policy.
  assert.equal(prop(play(start, 'E5', 'pass', 'D4')), 'kata-set-param humanSLChosenMoveProp 1');
  assert.ok(
    goKatagoParamCommands(spec, start).includes('kata-set-param humanSLChosenMoveIgnorePass true'),
  );
  const temperature = (state: GoState) =>
    goKatagoParamCommands(spec, state).filter((line) => line.includes('chosenMoveTemperature '));
  assert.deepEqual(temperature(start), ['kata-set-param chosenMoveTemperature 0.7']);
  // After the opponent's pass the main net plays its best move, no sampling.
  assert.deepEqual(temperature(play(start, 'E5', 'pass')), [
    'kata-set-param chosenMoveTemperature 0',
  ]);
  assert.ok(
    goKatagoParamCommands(spec, play(start, 'E5', 'pass')).includes(
      'kata-set-param chosenMoveTemperatureEarly 0',
    ),
  );
  assert.deepEqual(temperature(play(start, 'E5', 'pass', 'D4')), [
    'kata-set-param chosenMoveTemperature 0.7',
  ]);
  // So it does when the server asks again for a move that filled an own eye.
  const again = goKatagoParamCommands(spec, start, true);
  assert.ok(again.includes('kata-set-param humanSLChosenMoveProp 0'));
  assert.ok(again.includes('kata-set-param chosenMoveTemperature 0'));
  // Passing is decided by a real search, not a one-visit draw from the policy.
  assert.ok(spec.params.maxVisits >= 16);
});

test('a non-human level keeps its temperature after a pass', () => {
  const spec = GO_KATAGO_FALLBACK_LEVELS[4]!;
  const start = createGoState({ size: 9, komi: 7.5 });
  assert.deepEqual(
    goKatagoParamCommands(spec, play(start, 'E5', 'pass')),
    goKatagoParamCommands(spec, start),
  );
});

test('a level plays its own net where the server has it, else the loose small net, else TypeScript', () => {
  const nets = (...list: GoKatagoNet[]) => new Set<GoKatagoNet>(list);
  for (const level of [4, 5] as const) {
    assert.equal(
      goKatagoServedSpec(level, nets('human', 'small', 'large')),
      GO_KATAGO_LEVELS[level],
    );
    assert.equal(
      goKatagoServedSpec(level, nets('small', 'large')),
      GO_KATAGO_FALLBACK_LEVELS[level],
    );
    assert.equal(goKatagoServedSpec(level, nets('large')), null);
  }
  assert.equal(goKatagoServedSpec(6, nets('large')), GO_KATAGO_LEVELS[6]);
  assert.equal(goKatagoServedSpec(6, nets('human', 'small')), GO_KATAGO_FALLBACK_LEVELS[6]);
  assert.equal(goKatagoServedSpec(7, nets('human', 'small')), null);
  assert.equal(goKatagoServedSpec(8, nets('large')), GO_KATAGO_LEVELS[8]);
  assert.equal(goKatagoServedSpec(3, nets('human', 'small', 'large')), null);
});

test('the loose fallback levels loosen by temperature, in order, inside what KataGo accepts', () => {
  const temperature = (level: 4 | 5 | 6) =>
    GO_KATAGO_FALLBACK_LEVELS[level]?.params.chosenMoveTemperature ?? Number.NaN;
  assert.ok(temperature(4) > temperature(5) && temperature(5) > temperature(6));
  for (const level of [4, 5, 6] as const) {
    const spec = GO_KATAGO_FALLBACK_LEVELS[level];
    assert.equal(spec?.net, 'small');
    // KataGo rejects a temperature above 5, and the failed set-param would fall
    // back to the TypeScript bot on every move.
    assert.ok(temperature(level) <= 5, `level ${level}`);
    // At one visit a prune of 1 leaves only the top move, so the temperature
    // would do nothing.
    assert.equal(spec?.params.chosenMovePrune, 0, `level ${level}`);
    assert.equal(spec?.params.maxVisits, 1, `level ${level}`);
  }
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
  const spec = { ...GO_KATAGO_FALLBACK_LEVELS[4]!, randomMove: 1 };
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
  assert.ok(goMoveFillsOwnEye(eye, { type: 'place', point: 40 }));
  assert.equal(goMoveFillsOwnEye(eye, { type: 'place', point: 0 }), false);
  assert.equal(goMoveFillsOwnEye(eye, { type: 'pass' }), false);
  // The same point is no eye of White's.
  assert.equal(goMoveFillsOwnEye(play(eye, 'A1'), { type: 'place', point: 40 }), false);
});
