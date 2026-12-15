import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import type { XiangqiColor, XiangqiMove, XiangqiSquare } from './variants-xiangqi.js';
import {
  applyStandardXiangqiRuledMove,
  createStandardXiangqiStateFromSetup,
  STANDARD_XIANGQI_WXF_RULE,
  type StandardXiangqiGameState,
} from './variants-xiangqi-standard.js';
import { parseStandardXiangqiFen } from './xiangqi-position.js';

const move = (token: string): XiangqiMove => {
  const from = token.match(/^[a-i]\d+/)![0];
  return { from: from as XiangqiSquare, to: token.slice(from.length) as XiangqiSquare };
};

function play(
  start: StandardXiangqiGameState,
  tokens: readonly string[],
): StandardXiangqiGameState {
  let state = start;
  for (const token of tokens) {
    if (state.status.type !== 'playing') break;
    const next = applyStandardXiangqiRuledMove(state, move(token), start);
    assert.notEqual(next, state, `illegal move ${token}`);
    state = next;
  }
  return state;
}

const verdict = (state: StandardXiangqiGameState): string => {
  const s = state.status;
  if (s.type !== 'finished') return 'playing';
  if (s.winner === null) return s.reason;
  const loser: XiangqiColor = s.winner === 'red' ? 'black' : 'red';
  return `${loser} loses by ${s.reason}`;
};

// Positions and cycles from the WXF 2018 rules (diagram numbers and pages),
// transcribed for the chase-rule article; each plays the cycle twice so the
// starting position comes back a third time.
type DiagramCase = {
  id: string;
  fen: string;
  lead?: string[];
  cycle: string[];
  wxf: string;
};

const CASES: DiagramCase[] = [
  {
    // Diagram 1 (p. 40): a lone chariot checks on h10 and h9 (Article 20.1).
    id: 'WXF diagram 1, perpetual check',
    fen: 'c2a1k3/2c1a2R1/b6P1/8p/9/9/9/9/4K4/9 w',
    cycle: ['h9h10', 'f10f9', 'h10h9', 'f9f10'],
    wxf: 'red loses by chasing',
  },
  {
    // Diagram 33 (p. 56): the chariot attacks the unprotected cannon on i1,
    // then on h1 (Articles 20.3, 20.6).
    id: 'WXF diagram 33, chase of an unprotected cannon',
    fen: '4kab2/4a4/4b4/3rc2R1/9/9/4n4/4B4/4A4/4KAB1c w',
    cycle: ['h7i7', 'i1h1', 'i7h7', 'h1i1'],
    wxf: 'red loses by perpetual-chase',
  },
  {
    // Diagram 12 (p. 45): one check, one chase, a draw (Article 20.2).
    id: 'WXF diagram 12, alternate check and chase',
    fen: '2bak3r/2R1a2C1/2Rcb4/2N2P3/5C2p/9/9/4p4/4p2p1/5K3 w',
    cycle: ['f6e6', 'e10f10', 'e6f6', 'f10e10'],
    wxf: 'repetition',
  },
  {
    // Constructed: idle advisor moves on both sides (Article 19.7).
    id: 'idle moves',
    fen: '2bakab2/9/6n2/p3p3p/9/9/P3P3P/2N6/9/2BAKAB2 w',
    cycle: ['f1e2', 'f10e9', 'e2f1', 'e9f10'],
    wxf: 'repetition',
  },
  {
    // Diagram 29 (p. 54): the attacked cannon is protected by the g2 chariot
    // (Article 20.6).
    id: 'WXF diagram 29, chase of a protected cannon',
    fen: '2b1ka3/4a4/4b4/9/9/9/9/4B3R/4A1rc1/4KA3 w',
    cycle: ['i3h3', 'h2i2', 'h3i3', 'i2h2'],
    wxf: 'repetition',
  },
  {
    // Diagram 48 (p. 64): chariot and horse chase each other (Chapter 5 § 17).
    id: 'WXF diagram 48, mutual chase',
    fen: '3akc3/4a4/9/9/3n5/1R7/9/9/4A4/4KAB2 w',
    lead: ['b5b6', 'd6c4', 'b6c6', 'c4e5', 'c6c5', 'e5d7', 'c5d5'],
    cycle: ['d7f6', 'd5d6', 'f6e4', 'd6e6', 'e4c5', 'e6e5', 'c5d7', 'e5d5'],
    wxf: 'repetition',
  },
  {
    // From a Mistboard game: a horse may not chase a chariot forever, even a
    // protected one (Article 20.6).
    id: 'horse chasing a chariot',
    fen: '2baka3/9/b8/9/4P4/2R6/9/B1nA5/9/2B1KA3 b',
    cycle: ['c3a4', 'c5b5', 'a4c3', 'b5c5'],
    wxf: 'black loses by perpetual-chase',
  },
];

function diagramStart(c: DiagramCase, stamped: boolean): StandardXiangqiGameState {
  const parsed = parseStandardXiangqiFen(c.fen, c.id);
  assert.ok(parsed.ok, `${c.id}: ${parsed.ok ? '' : parsed.error}`);
  return stamped ? { ...parsed.state, adjudicationRule: STANDARD_XIANGQI_WXF_RULE } : parsed.state;
}

describe('standard xiangqi WXF repetition rule (wxf-v1)', () => {
  for (const c of CASES) {
    it(`${c.id}: ${c.wxf}`, () => {
      const end = play(diagramStart(c, true), [...(c.lead ?? []), ...c.cycle, ...c.cycle]);
      assert.equal(verdict(end), c.wxf);
    });
  }

  it('an unstamped room keeps the earlier rule: perpetual check loses, a chase draws', () => {
    for (const c of CASES) {
      const end = play(diagramStart(c, false), [...(c.lead ?? []), ...c.cycle, ...c.cycle]);
      assert.equal(verdict(end), c.wxf.endsWith('perpetual-chase') ? 'repetition' : c.wxf, c.id);
    }
  });
});

type StoredGame = {
  roomId: string;
  termination: string;
  result: string;
  setup: { progressClockLimit?: number } | null;
  moves: string;
};
const STORED: StoredGame[] = JSON.parse(
  readFileSync(new URL('../fixtures/xiangqi-repetition-games.json', import.meta.url), 'utf8'),
).games;

// Games on mistboard.com that end differently under the WXF chase rule. The
// first four chase a chariot or an unprotected cannon with a horse; in
// 483eaf3b a chariot chases an unprotected cannon.
const WXF_FLIPS: Record<string, string> = {
  'xq_e53d2fe4-b5f4-464e-b06e-272ee55f4228': 'black loses by perpetual-chase',
  'xq_c88859f5-1865-4e86-a22f-03935a23c638': 'black loses by perpetual-chase',
  'xq_3838ec2c-be49-4c8c-9b60-56797fd3dfe5': 'red loses by perpetual-chase',
  'xq_46d6446a-152f-46dc-9748-694ceed6a620': 'red loses by perpetual-chase',
  'xq_483eaf3b-b33e-434a-9323-ad88f61f4752': 'black loses by perpetual-chase',
};

function storedVerdict(g: StoredGame): string {
  if (g.termination === 'repetition') return 'repetition';
  const loser = g.result === 'red-wins' ? 'black' : 'red';
  return `${loser} loses by ${g.termination}`;
}

function replayStored(g: StoredGame, stamped: boolean): StandardXiangqiGameState {
  const start = createStandardXiangqiStateFromSetup(
    g.roomId,
    stamped ? { ...g.setup, adjudicationRule: STANDARD_XIANGQI_WXF_RULE } : (g.setup ?? undefined),
  );
  return play(start, g.moves.split(' '));
}

describe('stored mistboard.com repetition games', () => {
  it('holds every counted repetition and perpetual-check game', () => {
    assert.equal(STORED.length, 71);
    assert.equal(STORED.filter((g) => g.termination === 'chasing').length, 24);
  });

  it('replays every game to its stored result under the rule it was played under', () => {
    for (const g of STORED)
      assert.equal(verdict(replayStored(g, false)), storedVerdict(g), g.roomId);
  });

  it('under wxf-v1, keeps every perpetual check loss and changes only the chases', () => {
    for (const g of STORED) {
      assert.equal(
        verdict(replayStored(g, true)),
        WXF_FLIPS[g.roomId] ?? storedVerdict(g),
        g.roomId,
      );
    }
    assert.equal(Object.keys(WXF_FLIPS).length, 5);
  });

  it('never counts a move made out of check as a chase (xq_3ac18e2c is a draw)', () => {
    // A black chariot blocks a cannon check and so attacks the checking cannon.
    // Decided 2026-12-15: the block answers the check and is not a chase.
    const g = STORED.find((x) => x.roomId === 'xq_3ac18e2c-a36d-4124-a32a-437129dfd437');
    assert.ok(g);
    assert.equal(verdict(replayStored(g, true)), 'repetition');
    assert.equal(verdict(replayStored(g, false)), 'repetition');
  });
});
