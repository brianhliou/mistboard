import assert from 'node:assert/strict';
import test from 'node:test';
import {
  GO_KATAGO_LEVELS,
  type GoKatagoNet,
  goKatagoAgreedDead,
  goKatagoEligible,
  goKatagoGenmoveCommand,
  goKatagoLooseSpec,
  goKatagoParamCommands,
  goKatagoPlaysLevel,
  goKatagoPositionEligible,
  goKatagoRandomMove,
  goKatagoRulesMismatch,
  goKatagoServedSpec,
  goKatagoSyncCommands,
  goMoveFillsOwnEye,
  isGoKatagoHumanProfile,
  parseGoKatagoDeadList,
  parseGoKatagoGenmove,
  parseGoKatagoRootInfo,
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
  assert.equal(goKatagoGenmoveCommand(state), 'kata-genmove_analyze w rootInfo true maxmoves 1');
});

test('every level sets every search key, and a human level every Human SL key', () => {
  const state = createGoState({ size: 9, komi: 7.5 });
  const all = [
    ...Object.entries(GO_KATAGO_LEVELS),
    ...[4, 3, 2.5].map((t) => [`loose ${t}`, goKatagoLooseSpec(t)] as const),
  ];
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
  assert.deepEqual(Object.keys(GO_KATAGO_LEVELS), ['1', '2', '3', '4', '5', '6', '7', '8']);
});

test('no KataGo level plays a random move', () => {
  for (const spec of Object.values(GO_KATAGO_LEVELS)) {
    assert.equal(spec?.randomMove, 0);
  }
});

test('levels 4 and 5 imitate human ranks, weakest first; 6 to 8 search, each deeper', () => {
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
    assert.equal(spec?.net, level === 8 ? 'kata9x9' : 'large');
    assert.equal(spec?.human, undefined);
    assert.equal(spec?.params.chosenMoveTemperatureOnlyBelowProb, 1);
    return spec.params.maxVisits;
  });
  assert.ok(visits[0]! < visits[1]! && visits[1]! < visits[2]!);
});

test('levels 1 to 3 are the 20k rank, each flattened less than the one below', () => {
  const temperatures = ([1, 2, 3] as const).map((level) => {
    const spec = GO_KATAGO_LEVELS[level];
    assert.equal(spec?.net, 'human', `level ${level}`);
    assert.equal(spec.human?.profile, 'preaz_20k', `level ${level}`);
    // Every move of the human policy is flattened, not only the rare ones.
    assert.equal(spec.params.chosenMoveTemperatureOnlyBelowProb, 1, `level ${level}`);
    assert.equal(spec.params.chosenMoveTemperatureEarly, spec.params.chosenMoveTemperature);
    return spec.params.chosenMoveTemperature;
  });
  assert.ok(temperatures[0]! > temperatures[1]! && temperatures[1]! > temperatures[2]!);
  // Level 4 keeps KataGo's human example temperatures.
  assert.equal(GO_KATAGO_LEVELS[4]?.params.chosenMoveTemperatureOnlyBelowProb, 0.01);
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
  const spec = goKatagoLooseSpec(4);
  const start = createGoState({ size: 9, komi: 7.5 });
  assert.deepEqual(
    goKatagoParamCommands(spec, play(start, 'E5', 'pass')),
    goKatagoParamCommands(spec, start),
  );
});

test('a KataGo level plays only its own net: without it the server cannot play the level', () => {
  const nets = (...list: GoKatagoNet[]) => new Set<GoKatagoNet>(list);
  for (const level of [1, 2, 3, 4, 5] as const) {
    assert.equal(
      goKatagoServedSpec(level, nets('human', 'small', 'large')),
      GO_KATAGO_LEVELS[level],
    );
    // No loose small-net stand-in (removed 2026-12-13): the game fails closed.
    assert.equal(goKatagoServedSpec(level, nets('small', 'large')), null);
    assert.equal(goKatagoServedSpec(level, nets('large')), null);
  }
  assert.equal(goKatagoServedSpec(6, nets('large')), GO_KATAGO_LEVELS[6]);
  assert.equal(goKatagoServedSpec(6, nets('human', 'small')), null);
  assert.equal(goKatagoServedSpec(7, nets('human', 'small')), null);
  assert.equal(goKatagoServedSpec(8, nets('kata9x9')), GO_KATAGO_LEVELS[8]);
  // Level 8 never falls back to the large net it played before 2026-12-17.
  assert.equal(goKatagoServedSpec(8, nets('human', 'small', 'large')), null);
  assert.deepEqual(
    ([1, 2, 3, 4, 5, 6, 7, 8] as const).filter((level) => goKatagoPlaysLevel(level)),
    [1, 2, 3, 4, 5, 6, 7, 8],
  );
});

test('the loose ladder specs loosen by temperature inside what KataGo accepts', () => {
  for (const temperature of [4, 3, 2.5]) {
    const spec = goKatagoLooseSpec(temperature);
    assert.equal(spec.net, 'small');
    assert.equal(spec.params.chosenMoveTemperature, temperature);
    // KataGo rejects a temperature above 5.
    assert.ok(temperature <= 5);
    // At one visit a prune of 1 leaves only the top move, so the temperature
    // would do nothing.
    assert.equal(spec.params.chosenMovePrune, 0);
    assert.equal(spec.params.maxVisits, 1);
  }
});

test('a genmove reply is a kernel-legal move, a resign, or rejected', () => {
  const state = play(createGoState({ size: 9, komi: 7.5 }), 'E5');
  assert.deepEqual(parseGoKatagoGenmove(state, ' d4 '), {
    kind: 'move',
    move: { type: 'place', point: 30 },
    search: null,
  });
  assert.deepEqual(parseGoKatagoGenmove(state, 'PASS'), {
    kind: 'move',
    move: { type: 'pass' },
    search: null,
  });
  assert.deepEqual(parseGoKatagoGenmove(state, 'resign'), { kind: 'resign' });
  assert.deepEqual(parseGoKatagoGenmove(state, 'E5'), {
    kind: 'invalid',
    reason: 'illegal in the kernel: occupied',
  });
  assert.equal(parseGoKatagoGenmove(state, 'K10').kind, 'invalid');
  assert.equal(parseGoKatagoGenmove(state, '').kind, 'invalid');
});

// The reply to kata-genmove_analyze as KataGo 1.18 prints it: the info line,
// then the move on its own `play` line.
test('an analyze reply carries the move and the root visits and win rate', () => {
  const state = play(createGoState({ size: 9, komi: 7 }), 'E5');
  const reply = [
    'info move D4 visits 410 edgeVisits 410 utility -0.1 winrate 0.46 scoreMean -0.4 pv D4 F4 ' +
      'rootInfo visits 452 utility -0.09 winrate 0.4612 scoreSelfplay -0.4 scoreLead -0.4 ' +
      'currentPlayer W',
    'play D4',
  ].join('\n');
  assert.deepEqual(parseGoKatagoRootInfo(reply), { visits: 452, winRate: 0.4612 });
  assert.deepEqual(parseGoKatagoGenmove(state, reply), {
    kind: 'move',
    move: { type: 'place', point: 30 },
    search: { visits: 452, winRate: 0.4612 },
  });
  // A search too short to print an info line still plays its move.
  assert.deepEqual(parseGoKatagoGenmove(state, 'play pass'), {
    kind: 'move',
    move: { type: 'pass' },
    search: null,
  });
  assert.deepEqual(parseGoKatagoGenmove(state, 'info move D4 visits 3\nplay resign'), {
    kind: 'resign',
  });
  assert.equal(parseGoKatagoRootInfo('info move D4 visits 3 winrate 0.5'), null);
});

test('level 8 plays the 9x9 net and stops on time, not visits', () => {
  const top = GO_KATAGO_LEVELS[8];
  assert.equal(top?.net, 'kata9x9');
  assert.ok((top?.params.maxVisits ?? 0) >= 10_000);
  for (const level of [6, 7] as const) assert.equal(GO_KATAGO_LEVELS[level]?.net, 'large');
});

test('the random move is seeded, legal, keeps eyes, and never answers a pass', () => {
  const spec = { ...goKatagoLooseSpec(4), randomMove: 1 };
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
