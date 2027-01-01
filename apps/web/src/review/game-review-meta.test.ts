import { describe, expect, it } from 'vitest';
import { gameOutcome } from '../game-display.js';
import {
  buildReviewMeta,
  labelize,
  reviewMetaPlayers,
  reviewOutcomeLine,
  reviewResultLabel,
  reviewTimeControlLabel,
} from './game-review-meta.js';

describe('reviewTimeControlLabel', () => {
  it('formats a clock+increment like the xiangqi reference', () => {
    expect(reviewTimeControlLabel({ initialMs: 300_000, incrementMs: 0 })).toBe('5+0');
    expect(reviewTimeControlLabel({ initialMs: 180_000, incrementMs: 2000 })).toBe('3+2');
    // Whole minutes match the room's "10+5"; an odd start keeps its seconds.
    expect(reviewTimeControlLabel({ initialMs: 600_000, incrementMs: 5000 })).toBe('10+5');
    expect(reviewTimeControlLabel({ initialMs: 30_000, incrementMs: 0 })).toBe('0:30+0');
  });

  it('reports untimed when both fields are absent', () => {
    expect(reviewTimeControlLabel({ initialMs: null, incrementMs: null })).toBe('Untimed');
    expect(reviewTimeControlLabel({})).toBe('Untimed');
  });

  it('shows an imported engine match its fixed time per move instead of untimed', () => {
    const origin = { event: 'AB-JChess vs PikaJieQi', movetimeMs: 4000 };
    expect(reviewTimeControlLabel({ initialMs: null, incrementMs: null, origin })).toBe(
      '4 s a move',
    );
    expect(reviewTimeControlLabel({ origin: { movetimeMs: 1500 } })).toBe('1.5 s a move');
    // A clock, where there is one, still wins; no movetime is still untimed.
    expect(reviewTimeControlLabel({ initialMs: 300_000, incrementMs: 0, origin })).toBe('5+0');
    expect(reviewTimeControlLabel({ origin: { event: 'x' } as { movetimeMs?: number } })).toBe(
      'Untimed',
    );
  });

  it('translates the fixed time per move', async () => {
    const { ensureLocaleCatalog } = await import('../i18n/catalog.js');
    await ensureLocaleCatalog('zh-Hans');
    window.history.pushState(null, '', '/zh-hans/');
    try {
      expect(reviewTimeControlLabel({ origin: { movetimeMs: 4000 } })).toBe('每步 4 秒');
    } finally {
      window.history.pushState(null, '', '/');
    }
  });

  it('falls back to a nested timeControl object when the flat fields are absent', () => {
    expect(reviewTimeControlLabel({ timeControl: { initialMs: 300_000, incrementMs: 3000 } })).toBe(
      '5+3',
    );
  });
});

describe('reviewResultLabel', () => {
  it('maps the fixed-color outcomes', () => {
    expect(reviewResultLabel('red-wins')).toBe('Red wins');
    expect(reviewResultLabel('black-wins')).toBe('Black wins');
    expect(reviewResultLabel('white-wins')).toBe('White wins');
    expect(reviewResultLabel('draw')).toBe('Draw');
  });

  it('brands the Jungle family dark side "Blue" when the variant is passed', () => {
    expect(reviewResultLabel('black-wins', 'jungle')).toBe('Blue wins');
    expect(reviewResultLabel('black-wins', 'jungle-flip')).toBe('Blue wins');
    expect(reviewResultLabel('red-wins', 'jungle')).toBe('Red wins');
    // Non-jungle variants keep the literal color word.
    expect(reviewResultLabel('black-wins', 'xiangqi')).toBe('Black wins');
  });

  it('labelizes an unknown token instead of guessing a color', () => {
    expect(reviewResultLabel('abandoned')).toBe('Abandoned');
  });
});

describe('reviewOutcomeLine', () => {
  it('reads like the live room meta card for a decisive result', () => {
    expect(reviewOutcomeLine({ winner: 'Black' }, 'checkmate', null)).toBe(
      'Checkmate • Black is victorious',
    );
    expect(reviewOutcomeLine({ winner: 'Red' }, 'king-captured', null)).toBe(
      'King captured • Red is victorious',
    );
    expect(reviewOutcomeLine({ winner: 'Blue' }, 'elimination', null)).toBe(
      'Elimination • Blue is victorious',
    );
  });

  it('says the bot failed to move, in every served language', async () => {
    const { ensureLocaleCatalog } = await import('../i18n/catalog.js');
    const line = () => reviewOutcomeLine(gameOutcome('white-wins'), 'engine-failure', null);
    expect(line()).toBe('The bot failed to move • White is victorious');
    try {
      for (const [locale, path, text] of [
        ['zh-Hans', '/zh-hans/', '机器人未能走棋 • 白方获胜'],
        ['zh-Hant', '/zh-hant/', '機器人未能走棋 • 白方獲勝'],
      ] as const) {
        await ensureLocaleCatalog(locale);
        window.history.pushState(null, '', path);
        expect(line()).toBe(text);
      }
    } finally {
      window.history.pushState(null, '', '/');
    }
  });

  it('formats draws as "Draw • <reason>"', () => {
    expect(reviewOutcomeLine({ draw: true }, 'no-progress', null)).toBe('Draw • No progress');
    expect(reviewOutcomeLine({ draw: true }, '', null)).toBe('Draw');
  });

  it('names the shared race code by the variant it was played in', () => {
    expect(reviewOutcomeLine({ winner: 'Black' }, 'race', 'gomoku')).toBe(
      'Five in a row • Black is victorious',
    );
    expect(reviewOutcomeLine({ winner: 'Red' }, 'race', 'jungle')).toBe(
      'Den entered • Red is victorious',
    );
  });

  // /ffq-banqi/game/<id> read "On points • Red is victorious" for a game that
  // ended at zero HP; the room says HP depletion.
  it('names a Fanfanqi points ending by HP, and Three Kingdoms on points', () => {
    expect(reviewOutcomeLine({ winner: 'Red' }, 'points', 'ffq-banqi')).toBe(
      'HP depletion • Red is victorious',
    );
    expect(reviewOutcomeLine({ draw: true }, 'points', 'ffq-banqi')).toBe('Draw • HP depletion');
    expect(reviewOutcomeLine({ winner: 'Black' }, 'points', 'three-kingdoms-banqi')).toBe(
      'On points • Black is victorious',
    );
  });

  it('degrades gracefully when the termination is missing', () => {
    expect(reviewOutcomeLine({ winner: 'Black' }, '', null)).toBe('Black is victorious');
  });

  // The old signature took the English label and stripped " wins" to recover
  // the winner, which handed back the whole label once it was translated.
  it('takes the outcome as data, so a translated winner word survives', async () => {
    const { ensureLocaleCatalog } = await import('../i18n/catalog.js');
    await ensureLocaleCatalog('zh-Hans');
    window.history.pushState(null, '', '/zh-hans/');
    try {
      expect(reviewOutcomeLine(gameOutcome('red-wins'), 'checkmate', null)).toBe('将死 • 红方获胜');
      expect(reviewOutcomeLine(gameOutcome('draw'), 'repetition', null)).toBe('和棋 • 重复局面');
    } finally {
      window.history.pushState(null, '', '/');
    }
  });
});

describe('reviewMetaPlayers', () => {
  it('normalizes participants and tags engines', () => {
    expect(
      reviewMetaPlayers([
        { color: 'red', name: 'Alice', rating: 2200, kind: 'account' },
        { color: 'black', name: 'Pikafish', rating: null, kind: 'engine' },
      ]),
    ).toEqual([
      { color: 'red', name: 'Alice', rating: 2200, isEngine: false, score: null, profile: null },
      {
        color: 'black',
        name: 'Pikafish',
        rating: null,
        isEngine: true,
        score: null,
        profile: null,
      },
    ]);
  });

  it('names Misty after the game in one game, and only Misty', () => {
    const names = reviewMetaPlayers(
      [
        { color: 'red', name: 'Misty', rating: null, kind: 'account', handle: 'misty' },
        { color: 'black', name: 'Misty Level 4', rating: null, kind: 'account', botId: 'misty' },
      ],
      undefined,
      null,
      'banqi',
    ).map((player) => [player.name, player.fullName]);
    // A person who calls themselves Misty keeps the name. The bot seat is
    // "Misty Banqi" with its level; the card's head already names the game, so
    // the row says "Misty Level 4" and the tooltip the full name.
    expect(names).toEqual([
      ['Misty', undefined],
      ['Misty Level 4', 'Misty Banqi Level 4'],
    ]);
  });

  it('leaves a person named like the bot alone on the card', () => {
    const [person] = reviewMetaPlayers(
      [{ color: 'red', name: 'Misty Banqi Level 4', rating: null, kind: 'account', handle: 'mb4' }],
      undefined,
      null,
      'banqi',
    );
    expect(person?.name).toBe('Misty Banqi Level 4');
    expect(person?.fullName).toBeUndefined();
  });

  it('links a user seat by handle and a bot seat by bot id, and leaves the rest plain', () => {
    expect(
      reviewMetaPlayers([
        { color: 'red', name: 'Alice', rating: null, kind: 'account', handle: 'alice' },
        { color: 'black', name: 'Misty', rating: null, kind: 'account', botId: 'misty' },
      ]),
    ).toEqual([
      {
        color: 'red',
        name: 'Alice',
        rating: null,
        isEngine: false,
        score: null,
        profile: { kind: 'user', handle: 'alice' },
      },
      {
        // `kind` is 'account' for a bot too, so botId is the only thing that can
        // both raise the BOT tag and address the /bot page.
        color: 'black',
        name: 'Misty',
        rating: null,
        isEngine: true,
        score: null,
        profile: { kind: 'bot', botId: 'misty' },
      },
    ]);
  });

  it('never builds a user link from a seat that carries no handle', () => {
    // A guest, a corpus seat, and a redacted 'Anonymous' row all arrive with no
    // handle; none of them may be linked off the display name.
    expect(
      reviewMetaPlayers([
        { color: 'red', name: 'Anonymous', rating: null, kind: 'account' },
        { color: 'black', name: 'Guest', rating: null, kind: 'guest' },
      ]).map((player) => player.profile),
    ).toEqual([null, null]);
  });

  it('scores the rows off the seat the result names', () => {
    expect(
      reviewMetaPlayers(
        [
          { color: 'red', name: 'Alice', kind: 'account' },
          { color: 'black', name: 'Bob', kind: 'account' },
        ],
        undefined,
        'black-wins',
      ).map((player) => player.score),
    ).toEqual(['0', '1']);
  });

  it('scores a flip game by seat, not by the ink the seat flipped', () => {
    // Banqi/Flip Jungle: the first-mover seat is still called 'red' after it
    // flips black, and 'red-wins' still means that seat. Scoring through the ink
    // would hand the point to the loser in every game that flips.
    expect(
      reviewMetaPlayers(
        [
          { color: 'red', name: 'First', kind: 'account' },
          { color: 'black', name: 'Second', kind: 'account' },
        ],
        { red: 'black', black: 'red' },
        'red-wins',
      ),
    ).toEqual([
      { color: 'black', name: 'First', rating: null, isEngine: false, score: '1', profile: null },
      { color: 'red', name: 'Second', rating: null, isEngine: false, score: '0', profile: null },
    ]);
  });

  it('leaves the rows bare when the game has no settled result', () => {
    const bare = (result: string | null | undefined): (string | null | undefined)[] =>
      reviewMetaPlayers(
        [
          { color: 'red', name: 'Alice', kind: 'account' },
          { color: 'black', name: 'Bob', kind: 'account' },
        ],
        undefined,
        result,
      ).map((player) => player.score);
    expect(bare(undefined)).toEqual([null, null]);
    expect(bare('aborted')).toEqual([null, null]);
    // A winner who is not one of these two seats scores nobody rather than
    // handing both players a 0.
    expect(bare('white-wins')).toEqual([null, null]);
  });

  it('can bind first/second seats to their flip-revealed inks', () => {
    expect(
      reviewMetaPlayers(
        [
          { color: 'red', name: 'First', kind: 'account' },
          { color: 'black', name: 'Second', kind: 'engine' },
        ],
        { red: 'black', black: 'red' },
      ),
    ).toEqual([
      { color: 'black', name: 'First', rating: null, isEngine: false, score: null, profile: null },
      { color: 'red', name: 'Second', rating: null, isEngine: true, score: null, profile: null },
    ]);
  });

  it('is empty when no participants were persisted', () => {
    expect(reviewMetaPlayers(undefined)).toEqual([]);
  });
});

describe('labelize', () => {
  it('title-cases kebab tokens', () => {
    expect(labelize('king-captured')).toBe('King Captured');
  });
});

describe('buildReviewMeta', () => {
  it('renders a meta card + spectator room from the envelope', () => {
    const { metaCard, details } = buildReviewMeta({
      gameSpecId: 'xiangqi',
      variantName: 'Xiangqi',
      status: 'Red wins by Checkmate',
      game: {
        roomId: 'xq_test',
        rated: true,
        initialMs: 300_000,
        incrementMs: 0,
        endedAt: null,
        players: [
          { color: 'red', name: 'Alice', rating: 2200, kind: 'account' },
          { color: 'black', name: 'Bob', rating: 2100, kind: 'account' },
        ],
      },
    });
    expect(metaCard.classList.contains('game-meta-card')).toBe(true);
    expect(metaCard.textContent).toContain('5+0');
    expect(metaCard.textContent).toContain('Rated');
    expect(metaCard.textContent).toContain('Xiangqi');
    expect(metaCard.textContent).toContain('Alice');
    expect(metaCard.textContent).toContain('Red wins by Checkmate');
    expect(details?.classList.contains('review-spectator-chat')).toBe(true);
  });

  it('shows an imported game its event and credit, engine tags, and no spectator room', () => {
    const { metaCard, details } = buildReviewMeta({
      gameSpecId: 'jieqi',
      variantName: 'Jieqi',
      status: 'Checkmate • Red is victorious',
      game: {
        roomId: 'jq_ab-jchess-vs-pikajieqi-4s-2026-09-366',
        mode: 'imported',
        result: 'red-wins',
        players: [
          { color: 'red', name: 'AB-JChess', kind: 'engine' },
          { color: 'black', name: 'PikaJieQi', kind: 'engine' },
        ],
        origin: {
          event: 'AB-JChess vs PikaJieQi · 4 s · 2026-09',
          credit: {
            work: 'AB-JChess',
            authors: ['Huorongrong', 'Laoxu (Kouza)'],
            url: 'https://github.com/lxsgx23/AB-JChess',
            permission: true,
          },
        },
      },
    });
    expect(details).toBeUndefined();
    const origin = metaCard.querySelector('.game-meta-card__origin');
    expect(origin?.textContent).toContain('Event: AB-JChess vs PikaJieQi · 4 s · 2026-09');
    const link = origin?.querySelector('a');
    expect(link?.textContent).toBe('AB-JChess by Huorongrong and Laoxu (Kouza)');
    expect(link?.getAttribute('href')).toBe('https://github.com/lxsgx23/AB-JChess');
    expect(origin?.textContent).toContain('played here with their permission');
    expect(origin?.textContent).not.toContain('\u2014');
    expect(
      reviewMetaPlayers([
        { color: 'red', name: 'AB-JChess', kind: 'engine' },
        { color: 'black', name: 'PikaJieQi', kind: 'engine' },
      ]).map((row) => row.isEngine),
    ).toEqual([true, true]);
  });

  it('marks the winning row and scores both seats from the envelope result', () => {
    const { metaCard } = buildReviewMeta({
      gameSpecId: 'xiangqi',
      variantName: 'Xiangqi',
      status: 'Checkmate • Red is victorious',
      game: {
        roomId: 'xq_test',
        result: 'red-wins',
        players: [
          { color: 'red', name: 'Alice', kind: 'account' },
          { color: 'black', name: 'Bob', kind: 'account' },
        ],
      },
    });
    const rows = metaCard.querySelectorAll('.game-meta-card__player');
    expect(
      [...rows].map((row) => row.querySelector('.game-meta-card__score')?.textContent),
    ).toEqual(['1', '0']);
    expect([...rows].map((row) => row.classList.contains('game-meta-card__player--won'))).toEqual([
      true,
      false,
    ]);
  });

  it('draws no seat disc for a wind-seated variant, and one per row elsewhere', () => {
    const card = (gameSpecId: 'xiangqi-mahjong' | 'xiangqi', colors: [string, string]) =>
      buildReviewMeta({
        gameSpecId,
        variantName: 'Test',
        status: 'Done',
        game: {
          roomId: 'room_test',
          result: `${colors[0]}-wins`,
          players: [
            { color: colors[0], name: 'brianhliou', kind: 'account' },
            { color: colors[1], name: 'Misty', kind: 'account' },
          ],
        },
      }).metaCard;
    const mahjong = card('xiangqi-mahjong', ['east', 'west']);
    expect(mahjong.querySelectorAll('.game-meta-card__player')).toHaveLength(2);
    expect(mahjong.querySelectorAll('.game-meta-card__disc')).toHaveLength(0);
    expect(
      card('xiangqi', ['red', 'black']).querySelectorAll('.game-meta-card__disc'),
    ).toHaveLength(2);
  });

  it('scores a draw on both rows and marks neither as the winner', () => {
    const { metaCard } = buildReviewMeta({
      gameSpecId: 'xiangqi',
      variantName: 'Xiangqi',
      status: 'Draw • no progress',
      game: {
        roomId: 'xq_draw',
        result: 'draw',
        players: [
          { color: 'red', name: 'Alice', kind: 'account' },
          { color: 'black', name: 'Bob', kind: 'account' },
        ],
      },
    });
    const rows = metaCard.querySelectorAll('.game-meta-card__player');
    expect(
      [...rows].map((row) => row.querySelector('.game-meta-card__score')?.textContent),
    ).toEqual(['½', '½']);
    expect(metaCard.querySelectorAll('.game-meta-card__player--won')).toHaveLength(0);
  });
});

describe('finished seat championships', () => {
  it('renders one crown labelled with every title in the postgame meta card and review strips', async () => {
    const { reviewSeatProfiles } = await import('../profile-link.js');
    const { mountFortressXiangqiReview } = await import('./fortress-xiangqi-review.js');
    const players = [
      {
        color: 'red',
        name: 'Alice',
        handle: 'alice',
        champions: [
          { variant: 'xiangqi', timeClass: 'blitz' },
          { variant: 'banqi', timeClass: 'rapid' },
        ] as const,
      },
      { color: 'black', name: 'Bob', handle: 'bob', champions: [] },
    ];
    for (const championships of [true, false]) {
      const roster = players.map((player) => ({
        ...player,
        champions: championships ? player.champions : undefined,
      }));
      const { metaCard } = buildReviewMeta({
        gameSpecId: 'xiangqi',
        variantName: 'Xiangqi',
        status: 'Done',
        game: { roomId: 'crowns', players: roster },
      });
      const root = document.createElement('div');
      document.body.append(root);
      const review = mountFortressXiangqiReview(root, {
        ariaLabel: 'Review',
        title: 'Review',
        summary: '',
        moves: [],
        analysis: null,
        seatLabels: true,
        players: { red: 'Alice', black: 'Bob' },
        playerProfiles: reviewSeatProfiles(roster),
      });
      for (const host of [metaCard, root]) {
        const icons = [...host.querySelectorAll<HTMLImageElement>('.champion-crown')];
        expect(icons.map((icon) => icon.alt)).toEqual(
          championships ? ['Xiangqi blitz champion, Banqi rapid champion'] : [],
        );
        expect(
          icons.every(
            (icon) =>
              icon.title === icon.alt &&
              icon.getAttribute('aria-label') === icon.alt &&
              icon.width === 20,
          ),
        ).toBe(true);
        expect(host.querySelector('a[href="/@/bob"] .champion-crown')).toBeNull();
      }
      review.destroy();
      root.remove();
    }
  });
});
