import type { RatingVariant } from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import {
  NO_PROFILE_GAMES_FILTER,
  type ProfileGamesFilter,
  profileGamesApiParams,
  profileGamesFilterFromSearch,
  profileUrlWithFilter,
} from './profile-games-tools.js';

const isVariant = (value: string): value is RatingVariant =>
  ['xiangqi', 'jieqi', 'fog'].includes(value);

describe('profile games filter URL', () => {
  it('reads variant, result, opponent and dates, dropping anything malformed', () => {
    expect(
      profileGamesFilterFromSearch(
        '?variant=jieqi&result=win&vs=Bob&from=2026-11-01&to=2026-11-30',
        isVariant,
      ),
    ).toEqual({ variant: 'jieqi', show: 'win', vs: 'Bob', from: '2026-11-01', to: '2026-11-30' });
    expect(
      profileGamesFilterFromSearch(
        '?variant=chess&result=won&vs=two%20words&from=2026-02-30&to=20261130',
        isVariant,
      ),
    ).toEqual(NO_PROFILE_GAMES_FILTER);
  });

  it('puts a backwards range in order', () => {
    expect(profileGamesFilterFromSearch('?from=2026-12-09&to=2026-12-01', isVariant)).toMatchObject(
      { from: '2026-12-01', to: '2026-12-09' },
    );
  });

  it('writes only what is set, and keeps the rest of the URL', () => {
    expect(
      profileUrlWithFilter('https://mistboard.com/@/alice?tz=x&result=loss#games', {
        ...NO_PROFILE_GAMES_FILTER,
        show: 'draw',
        vs: 'bob',
      }),
    ).toBe('/@/alice?tz=x&result=draw&vs=bob#games');
    expect(
      profileUrlWithFilter(
        'https://mistboard.com/@/alice?variant=jieqi&result=win&from=2026-11-01',
        NO_PROFILE_GAMES_FILTER,
      ),
    ).toBe('/@/alice');
  });

  it('round-trips every filter through the page URL (reload and share keep it)', () => {
    const filters: ProfileGamesFilter[] = [
      { variant: 'xiangqi', show: 'loss', vs: 'carol', from: '2026-01-01', to: '2026-01-31' },
      { ...NO_PROFILE_GAMES_FILTER, from: '2026-12-09' },
      { ...NO_PROFILE_GAMES_FILTER, show: 'rated' },
      { ...NO_PROFILE_GAMES_FILTER, show: 'players', variant: 'jieqi' },
      { ...NO_PROFILE_GAMES_FILTER, show: 'bots' },
      { ...NO_PROFILE_GAMES_FILTER, show: 'draw' },
      { ...NO_PROFILE_GAMES_FILTER, variant: 'fog', to: '2025-06-30' },
    ];
    for (const filter of filters) {
      const url = new URL(
        profileUrlWithFilter('https://mistboard.com/@/alice?tab=games', filter),
        'https://mistboard.com',
      );
      expect(profileGamesFilterFromSearch(url.search, isVariant)).toEqual(filter);
    }
  });

  it('spells each count the way the games route reads it, and replaces the last one', () => {
    const only = (show: ProfileGamesFilter['show']) =>
      profileGamesApiParams({ ...NO_PROFILE_GAMES_FILTER, show }).toString();
    expect(only('rated')).toBe('rated=1');
    expect(only('loss')).toBe('result=loss');
    expect(only('players')).toBe('with=players');
    expect(only('bots')).toBe('with=bots');
    expect(
      profileUrlWithFilter('https://mistboard.com/@/alice?result=win&rated=1&with=bots', {
        ...NO_PROFILE_GAMES_FILTER,
        show: 'players',
      }),
    ).toBe('/@/alice?with=players');
  });

  it('sends the browser zone to the API only with a date, never in the page URL', () => {
    const dated = { ...NO_PROFILE_GAMES_FILTER, from: '2026-12-01' };
    expect(profileGamesApiParams(dated, 'Asia/Taipei').toString()).toBe(
      'from=2026-12-01&tz=Asia%2FTaipei',
    );
    expect(
      profileGamesApiParams({ ...NO_PROFILE_GAMES_FILTER, show: 'win' }, 'Asia/Taipei').get('tz'),
    ).toBeNull();
    expect(profileUrlWithFilter('https://mistboard.com/@/alice', dated)).toBe(
      '/@/alice?from=2026-12-01',
    );
  });
});
