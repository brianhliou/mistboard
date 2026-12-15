import {
  CORRESPONDENCE_ELIGIBLE_SPEC_IDS,
  GAME_SPECS,
  XIANGQI_MAHJONG_SPEC_ID,
} from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import { liveObservePolicy } from '../../server/src/server-policy.js';
import {
  availableSeekCount,
  availableSeeksFirst,
  type CorrespondenceGame,
  correspondenceInProgress,
  correspondenceRatedAvailable,
  correspondenceSpecIdsFor,
  deadlineFraction,
  deadlineRemainingMs,
  deadlineUrgency,
  inboxTileKind,
  indexByRoom,
  othersSeeks,
  parseStartFormPrefill,
  seatBoardView,
  seekRequestBody,
  splitInbox,
  standingSeekGroups,
  startFormPrefillHref,
  URGENT_DEADLINE_MS,
  variantFact,
  variantFactSpecIds,
} from './correspondence-model.js';

const NOW = Date.parse('2026-10-02T12:00:00Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function game(overrides: Partial<CorrespondenceGame>): CorrespondenceGame {
  return {
    dueAt: new Date(NOW + DAY).toISOString(),
    gameSpecId: 'xiangqi',
    isYourMove: true,
    mySeat: 'red',
    opponentName: 'opp',
    roomId: 'r',
    url: '/room/r',
    ...overrides,
  };
}

describe('splitInbox', () => {
  it('splits by whose move it is, soonest deadline first in each group', () => {
    const games = [
      game({ roomId: 'a', isYourMove: true, dueAt: new Date(NOW + 3 * DAY).toISOString() }),
      game({ roomId: 'b', isYourMove: false, dueAt: new Date(NOW + 2 * DAY).toISOString() }),
      game({ roomId: 'c', isYourMove: true, dueAt: new Date(NOW + HOUR).toISOString() }),
      game({ roomId: 'd', isYourMove: false, dueAt: new Date(NOW + HOUR).toISOString() }),
    ];
    const { yourMove, waiting } = splitInbox(games);
    expect(yourMove.map((g) => g.roomId)).toEqual(['c', 'a']);
    expect(waiting.map((g) => g.roomId)).toEqual(['d', 'b']);
  });

  it('sinks an unreadable deadline to the end instead of dropping it', () => {
    const { yourMove } = splitInbox([
      game({ roomId: 'bad', dueAt: 'nope' }),
      game({ roomId: 'ok', dueAt: new Date(NOW + DAY).toISOString() }),
    ]);
    expect(yourMove.map((g) => g.roomId)).toEqual(['ok', 'bad']);
  });

  it('is empty-safe', () => {
    expect(splitInbox([])).toEqual({ yourMove: [], waiting: [] });
  });
});

describe('deadlines', () => {
  const at = (ms: number): string => new Date(NOW + ms).toISOString();

  it('turns amber inside the last day, due once past', () => {
    expect(deadlineUrgency(at(3 * DAY), NOW)).toBe('calm');
    expect(deadlineUrgency(at(URGENT_DEADLINE_MS), NOW)).toBe('calm');
    expect(deadlineUrgency(at(URGENT_DEADLINE_MS - 1), NOW)).toBe('urgent');
    expect(deadlineUrgency(at(9 * HOUR), NOW)).toBe('urgent');
    expect(deadlineUrgency(at(0), NOW)).toBe('due');
    expect(deadlineUrgency(at(-HOUR), NOW)).toBe('due');
    expect(deadlineUrgency('not a date', NOW)).toBe('calm');
  });

  it('clamps the remaining time at zero', () => {
    expect(deadlineRemainingMs(at(5 * HOUR), NOW)).toBe(5 * HOUR);
    expect(deadlineRemainingMs(at(-5 * HOUR), NOW)).toBe(0);
    expect(deadlineRemainingMs('nope', NOW)).toBeNull();
  });

  it('measures the bar against the move allowance', () => {
    expect(deadlineFraction(at(1.5 * DAY), 3, NOW)).toBeCloseTo(0.5);
    expect(deadlineFraction(at(10 * DAY), 3, NOW)).toBe(1);
    expect(deadlineFraction(at(-DAY), 3, NOW)).toBe(0);
    expect(deadlineFraction(at(DAY), null, NOW)).toBeNull();
    expect(deadlineFraction(at(DAY), 0, NOW)).toBeNull();
    expect(deadlineFraction('nope', 3, NOW)).toBeNull();
  });
});

describe('inboxTileKind', () => {
  it('draws the board only for an open game the public feed sent a payload for', () => {
    expect(inboxTileKind('xiangqi', { observe: 'open', payload: { events: [] } })).toBe('board');
    expect(inboxTileKind('xiangqi', { observe: 'open' })).toBe('placeholder');
    expect(inboxTileKind('xiangqi', null)).toBe('placeholder');
  });

  it('keeps Fog Chess in the mist whatever the feed says', () => {
    expect(inboxTileKind('dark-chess', null)).toBe('fog');
    expect(inboxTileKind('dark-chess', { observe: 'open', payload: { events: [] } })).toBe('fog');
    expect(inboxTileKind('xiangqi', { observe: 'masked', payload: { events: [] } })).toBe('fog');
    expect(inboxTileKind('no-such-spec', null)).toBe('fog');
  });

  it("draws the public board of a hidden-identity game only on the feed's own open verdict", () => {
    // jieqi, banqi and Flip Jungle: the feed's payload is the public view (the
    // shared mask), the board /games and TV already show.
    for (const specId of ['jieqi', 'banqi', 'jungle-flip']) {
      expect(inboxTileKind(specId, { observe: 'open', payload: { events: [] } })).toBe('board');
      expect(inboxTileKind(specId, { observe: 'open' })).toBe('placeholder');
      expect(inboxTileKind(specId, { observe: 'masked', payload: { events: [] } })).toBe('fog');
      // Not in the feed: no verdict, so no board and no placeholder either.
      expect(inboxTileKind(specId, null)).toBe('fog');
    }
  });

  it('keeps Fog Xiangqi in the mist whatever the feed says', () => {
    expect(inboxTileKind('dark-xiangqi', null)).toBe('fog');
    expect(inboxTileKind('dark-xiangqi', { observe: 'open', payload: { events: [] } })).toBe('fog');
  });

  it('never draws a board for an eligible spec the server would not show a spectator', () => {
    for (const specId of CORRESPONDENCE_ELIGIBLE_SPEC_IDS) {
      const spec = GAME_SPECS.find((candidate) => candidate.id === specId);
      expect(spec).toBeDefined();
      if (!spec) continue;
      const observe = liveObservePolicy(spec.visibility, spec.id);
      const kind = inboxTileKind(specId, { observe, payload: { events: [] } });
      if (observe !== 'open') expect(kind).toBe('fog');
    }
  });

  it('indexes the feed by room id', () => {
    const index = indexByRoom([{ roomId: 'a' }, { roomId: 'b' }]);
    expect(index.get('b')).toEqual({ roomId: 'b' });
    expect(index.get('c')).toBeUndefined();
  });
});

describe('othersSeeks', () => {
  it('drops your own seeks from the board and keeps server order', () => {
    const seeks = [
      { id: '1', isMine: false },
      { id: '2', isMine: true },
      { id: '3', isMine: false },
    ];
    expect(othersSeeks(seeks).map((seek) => seek.id)).toEqual(['1', '3']);
  });

  it('keeps standing host seeks even when isMine is true for the host', () => {
    const seeks = [
      { id: 'host-standing:xiangqi', isMine: true, isHostStanding: true },
      { id: 'user-1', isMine: false },
      { id: 'user-mine', isMine: true },
      { id: 'host-standing:jieqi', isMine: true, isHostStanding: true },
    ];
    expect(othersSeeks(seeks).map((seek) => seek.id)).toEqual([
      'user-1',
      'host-standing:xiangqi',
      'host-standing:jieqi',
    ]);
  });
});

describe('seek order', () => {
  // The server pins standing host seeks first; a player's seek still leads.
  it('lists player seeks, then standing host seeks, then greyed seeks', () => {
    const seeks = [
      {
        id: 'host-standing:xiangqi',
        isMine: false,
        isHostStanding: true,
        unavailableReason: 'host_spec_active' as const,
      },
      { id: 'host-standing:jieqi', isMine: false, isHostStanding: true },
      { id: 'host-standing:banqi', isMine: false, isHostStanding: true },
      { id: 'user-1', isMine: false },
      { id: 'user-2', isMine: false },
    ];
    expect(othersSeeks(seeks).map((seek) => seek.id)).toEqual([
      'user-1',
      'user-2',
      'host-standing:jieqi',
      'host-standing:banqi',
      'host-standing:xiangqi',
    ]);
    expect(availableSeeksFirst(seeks).map((seek) => seek.id)).toEqual(
      othersSeeks(seeks).map((seek) => seek.id),
    );
    expect(availableSeekCount(seeks)).toBe(4);
    expect(availableSeekCount(seeks.slice(0, 1))).toBe(0);
  });

  it('splits an ordered list into player seeks and the standing group', () => {
    const ordered = othersSeeks([
      { id: 'host-standing:xiangqi', isMine: false, isHostStanding: true },
      { id: 'user-1', isMine: false },
    ]);
    const groups = standingSeekGroups(ordered);
    expect(groups.players.map((seek) => seek.id)).toEqual(['user-1']);
    expect(groups.standing.map((seek) => seek.id)).toEqual(['host-standing:xiangqi']);
  });
});

describe('seekRequestBody', () => {
  const base = { daysPerMove: 3, gameSpecId: 'xiangqi', preferredColor: 'random' as const };

  it('posts to the public board by default', () => {
    expect(seekRequestBody({ ...base, kind: 'public' })).toEqual({ ok: true, body: base });
  });

  it('makes a private share link', () => {
    expect(seekRequestBody({ ...base, kind: 'link' })).toEqual({
      ok: true,
      body: { ...base, visibility: 'private' },
    });
  });

  it('directs a challenge by handle, tolerating a leading @', () => {
    expect(seekRequestBody({ ...base, kind: 'direct', handle: '  @riverhorse ' })).toEqual({
      ok: true,
      body: { ...base, targetHandle: 'riverhorse' },
    });
    expect(seekRequestBody({ ...base, kind: 'direct', handle: ' @ ' })).toEqual({
      ok: false,
      error: 'handle_required',
    });
  });

  it('carries rated only when rated, on every kind', () => {
    expect(seekRequestBody({ ...base, kind: 'public', rated: true })).toEqual({
      ok: true,
      body: { ...base, rated: true },
    });
    expect(seekRequestBody({ ...base, kind: 'direct', handle: 'kim', rated: true })).toEqual({
      ok: true,
      body: { ...base, rated: true, targetHandle: 'kim' },
    });
    // A casual body is byte-for-byte what it was before rated existed.
    expect(seekRequestBody({ ...base, kind: 'link', rated: false })).toEqual({
      ok: true,
      body: { ...base, visibility: 'private' },
    });
  });
});

describe('correspondenceRatedAvailable', () => {
  it('offers Rated only for a correspondence-rated variant while the rated switch is on', () => {
    for (const specId of CORRESPONDENCE_ELIGIBLE_SPEC_IDS) {
      expect(correspondenceRatedAvailable(specId, false)).toBe(false);
    }
    expect(correspondenceRatedAvailable('xiangqi', true)).toBe(true);
    expect(correspondenceRatedAvailable('dark-chess', true)).toBe(true);
    // Not correspondence-eligible, or no rating pool: never offered.
    expect(correspondenceRatedAvailable('mahjong', true)).toBe(false);
    expect(correspondenceRatedAvailable('not-a-spec', true)).toBe(false);
  });
});

describe('seatBoardView', () => {
  const view = {
    board: { e2: { color: 'white', role: 'pawn' } },
    legalMoves: [],
    perspective: 'white',
    visibleSquares: ['e2', 'e3'],
  };

  it('accepts a Fog Chess seat board', () => {
    expect(seatBoardView({ gameSpecId: 'dark-chess', seatBoard: view })).toEqual({
      kind: 'dark-chess',
      view,
    });
  });

  const xiangqiView = {
    id: 'seat-red',
    board: { e1: { piece: { color: 'red', role: 'king' }, shrouded: false } },
    visibleSquares: ['e1', 'e2'],
    perspective: 'red',
    legalMoves: [{ from: 'e1', to: 'e2' }],
    status: { type: 'playing', turn: 'red' },
    moveNumber: 3,
    captures: { red: [], black: ['soldier'] },
  };

  it('accepts a Fog Xiangqi seat board, without the legal-move list', () => {
    const seat = seatBoardView({ gameSpecId: 'dark-xiangqi', seatBoard: xiangqiView });
    expect(seat?.kind).toBe('dark-xiangqi');
    expect(seat?.view).toEqual({ ...xiangqiView, legalMoves: [] });
  });

  it('defaults what the Fog Xiangqi renderer reads and refuses the wrong perspective', () => {
    const { id: _id, captures: _captures, ...bare } = xiangqiView;
    const seat = seatBoardView({ gameSpecId: 'dark-xiangqi', seatBoard: bare, roomId: 'dxq_1' });
    expect(seat?.kind === 'dark-xiangqi' && seat.view.id).toBe('dxq_1');
    expect(seat?.kind === 'dark-xiangqi' && seat.view.captures).toEqual({ red: [], black: [] });
    expect(
      seatBoardView({
        gameSpecId: 'dark-xiangqi',
        seatBoard: { ...xiangqiView, perspective: 'white' },
      }),
    ).toBeNull();
    expect(
      seatBoardView({ gameSpecId: 'dark-xiangqi', seatBoard: { ...xiangqiView, status: null } }),
    ).toBeNull();
    // A Fog Chess board on a Fog Xiangqi card is malformed, not a chess board.
    expect(seatBoardView({ gameSpecId: 'dark-xiangqi', seatBoard: view })).toBeNull();
  });

  it('ignores a seat board on a spec the inbox does not draw that way', () => {
    expect(seatBoardView({ gameSpecId: 'xiangqi', seatBoard: view })).toBeNull();
    expect(seatBoardView({ gameSpecId: 'no-such-spec', seatBoard: view })).toBeNull();
  });

  it('falls back to the mist on a missing or malformed payload', () => {
    expect(seatBoardView({ gameSpecId: 'dark-chess' })).toBeNull();
    expect(seatBoardView({ gameSpecId: 'dark-chess', seatBoard: 'x' })).toBeNull();
    expect(
      seatBoardView({ gameSpecId: 'dark-chess', seatBoard: { ...view, perspective: 'red' } }),
    ).toBeNull();
    expect(
      seatBoardView({ gameSpecId: 'dark-chess', seatBoard: { ...view, visibleSquares: null } }),
    ).toBeNull();
  });
});

describe('variantFact', () => {
  it('names a short list in full and counts the rest of a long one', () => {
    expect(variantFact(['Xiangqi', 'Fog Chess'])).toEqual({
      kind: 'all',
      text: 'Xiangqi · Fog Chess',
    });
    expect(variantFact(CORRESPONDENCE_ELIGIBLE_SPEC_IDS.map((id) => id))).toEqual({
      kind: 'more',
      shown: `${CORRESPONDENCE_ELIGIBLE_SPEC_IDS[0]}, ${CORRESPONDENCE_ELIGIBLE_SPEC_IDS[1]}`,
      more: CORRESPONDENCE_ELIGIBLE_SPEC_IDS.length - 2,
    });
  });
});

describe('variantFactSpecIds', () => {
  it('names the shelf leads first, Xiangqi and Jieqi, and keeps every eligible variant', () => {
    const ids = variantFactSpecIds();
    expect(ids.slice(0, 2)).toEqual(['xiangqi', 'jieqi']);
    expect([...ids].sort()).toEqual([...CORRESPONDENCE_ELIGIBLE_SPEC_IDS].sort());
    const fact = variantFact(ids);
    expect(fact).toEqual({ kind: 'more', shown: 'xiangqi, jieqi', more: ids.length - 2 });
  });
});

describe('signed-out showcase', () => {
  const feed = [
    { gameSpecId: 'xiangqi', observe: 'open' as const, timeClass: 'blitz' as const, payload: {} },
    { gameSpecId: 'dark-chess', observe: 'sealed' as const, timeClass: 'correspondence' as const },
    { gameSpecId: 'xiangqi', observe: 'open' as const, timeClass: 'correspondence' as const },
    {
      gameSpecId: 'xiangqi',
      observe: 'open' as const,
      timeClass: 'correspondence' as const,
      payload: { events: [] },
    },
  ];

  it('keeps only correspondence games, in feed order', () => {
    expect(correspondenceInProgress(feed)).toEqual([feed[1], feed[2], feed[3]]);
  });
});

describe('start form prefill (the bell\'s "post it again" link)', () => {
  it("round-trips a lapsed seek's terms through the /correspondence URL", () => {
    const href = startFormPrefillHref({
      gameSpecId: 'xiangqi',
      daysPerMove: 7,
      preferredColor: 'first',
      rated: true,
    });
    expect(href).toBe('/correspondence?gameSpecId=xiangqi&days=7&side=first&rated=1#start');
    expect(parseStartFormPrefill(new URL(href, 'https://x.test').search)).toEqual({
      gameSpecId: 'xiangqi',
      daysPerMove: 7,
      preferredColor: 'first',
      rated: true,
    });
  });

  it('drops anything the form does not offer', () => {
    expect(parseStartFormPrefill('')).toBeNull();
    expect(parseStartFormPrefill('?gameSpecId=not-a-game&days=5&side=white')).toBeNull();
    expect(
      parseStartFormPrefill(`?gameSpecId=${CORRESPONDENCE_ELIGIBLE_SPEC_IDS[0]}&days=5`),
    ).toEqual({
      gameSpecId: CORRESPONDENCE_ELIGIBLE_SPEC_IDS[0],
    });
  });
});

// Held out of correspondence at launch (Brian, 2026-10-25), with or without a grant.
describe('xiangqi mahjong is not offered by correspondence', () => {
  const granted = (specId: string) => specId === XIANGQI_MAHJONG_SPEC_ID;

  it('is in no picker, granted or not', () => {
    expect(CORRESPONDENCE_ELIGIBLE_SPEC_IDS).not.toContain(XIANGQI_MAHJONG_SPEC_ID);
    expect(correspondenceSpecIdsFor()).not.toContain(XIANGQI_MAHJONG_SPEC_ID);
    expect(correspondenceSpecIdsFor(granted)).not.toContain(XIANGQI_MAHJONG_SPEC_ID);
  });

  it('never prefills it as the start form variant', () => {
    const search = `?gameSpecId=${XIANGQI_MAHJONG_SPEC_ID}&days=3`;
    expect(parseStartFormPrefill(search)).toEqual({ daysPerMove: 3 });
    expect(parseStartFormPrefill(search, granted)).toEqual({ daysPerMove: 3 });
  });
});

describe('restricted banqi correspondence picker', () => {
  it('offers each gated variant only through its own room gate', () => {
    for (const specId of ['ffq-banqi']) {
      expect(correspondenceSpecIdsFor()).not.toContain(specId);
      expect(correspondenceSpecIdsFor((id) => id === specId)).toContain(specId);
    }
    // Fanfanqi is rated by correspondence in its own pool since 2026-12-13.
    expect(correspondenceRatedAvailable('ffq-banqi', true)).toBe(true);
    expect(correspondenceRatedAvailable('ffq-banqi', false)).toBe(false);
    // Three Kingdoms launched: offered to everyone, rated by correspondence since 2026-12-01.
    expect(correspondenceSpecIdsFor()).toContain('three-kingdoms-banqi');
    expect(correspondenceRatedAvailable('three-kingdoms-banqi', true)).toBe(true);
    expect(correspondenceRatedAvailable('three-kingdoms-banqi', false)).toBe(false);
    expect(correspondenceRatedAvailable('gomoku', true)).toBe(true);
    expect(correspondenceSpecIdsFor(() => true)).not.toContain('unknown-banqi');
  });
});
