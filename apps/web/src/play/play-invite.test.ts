import { PLAY_PAGES } from '@mistboard/game/play-pages';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGameLifecycleTracker, setPostHogInstance } from '../analytics.js';
import {
  keepGameStartSourceForRoom,
  rememberGameStartSource,
  resetTrackedGameStartsForTests,
  takeGameStartSource,
} from '../game-start-source.js';
import { t } from '../i18n/catalog.js';
import { SUPPORTED_LOCALES } from '../i18n/locale.js';
import { enabledLandingVariantGameSpecs, setRoomNavigator } from '../landing-play.js';
import { mountPlayIndex } from './play-index.js';
import { mountPlayPage } from './play-page.js';
import { playPageTakesFriends } from './play-switch.js';

const SWITCHES = [
  'THREE_KINGDOMS_BANQI',
  'FFQ_BANQI',
  'GO',
  'GOMOKU',
  'CHINESE_CHECKERS',
  'XIANGQI_MAHJONG',
];
const SLUGS = PLAY_PAGES.map(({ slug }) => slug);
const pageOf = (slug: string) => PLAY_PAGES.find((page) => page.slug === slug)!;

const navigate = vi.fn<(url: string) => void>();
const capture = vi.fn();
let rooms: Record<string, unknown>[] = [];
let answer: () => Promise<Response> | Response;

const events = (name: string) =>
  (capture.mock.calls as [string, Record<string, unknown>][])
    .filter(([event]) => event === name)
    .map(([, props]) => props);

beforeEach(() => {
  for (const name of SWITCHES) vi.stubEnv(`VITE_${name}_ENABLED`, 'true');
  rooms = [];
  answer = () => Response.json({ url: '/room/friend1' });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url !== '/api/rooms' || init?.method !== 'POST') return new Response('', { status: 503 });
      rooms.push(JSON.parse(String(init.body)));
      return answer();
    }),
  );
  sessionStorage.clear();
  window.localStorage?.clear();
  resetTrackedGameStartsForTests();
  navigate.mockReset();
  capture.mockReset();
  setRoomNavigator(navigate);
  setPostHogInstance({ capture, identify: vi.fn(), reset: vi.fn() });
});

afterEach(() => {
  setRoomNavigator(null);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  document.body.replaceChildren();
  window.history.replaceState(null, '', '/');
});

const mounted = async (slug: string): Promise<HTMLElement> => {
  window.history.replaceState(null, '', `/play/${slug}`);
  const root = document.createElement('div');
  document.body.append(root);
  await mountPlayPage(root, pageOf(slug));
  return root;
};
const inviteButton = (root: HTMLElement) =>
  root.querySelector<HTMLButtonElement>('.play-invite__button');

describe('Invite a friend on a play page', () => {
  it.each(SLUGS)('%s makes a casual friend room for its game in one press', async (slug) => {
    const { gameSpecId } = pageOf(slug);
    const root = await mounted(slug);
    const button = inviteButton(root)!;
    expect(button.textContent).toBe('Invite a friend');
    expect(rooms).toEqual([]);
    button.click();
    button.click();
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith('/room/friend1'));
    expect(rooms).toHaveLength(1);
    expect(rooms[0]).toMatchObject({
      mode: 'pvp',
      gameSpecId,
      rated: false,
      preferredColor: 'random',
      timeControl: { initialMs: expect.any(Number), incrementMs: expect.any(Number) },
    });
    expect(rooms[0]).not.toHaveProperty('engineId');
    expect(events('friend_room_created')).toMatchObject([
      { gameSpecId, entry_source: 'play-page-friend' },
    ]);
  });

  it('is offered for exactly the games the homepage makes friend rooms for', () => {
    const agree = () => {
      const home = new Set<string>(
        enabledLandingVariantGameSpecs('pvp', 'en').map(({ gameSpecId }) => gameSpecId),
      );
      for (const { gameSpecId, slug } of PLAY_PAGES)
        expect(playPageTakesFriends(gameSpecId), slug).toBe(home.has(gameSpecId));
    };
    agree();
    vi.stubEnv('VITE_XIANGQI_MAHJONG_ENABLED', 'false');
    vi.stubEnv('VITE_GOMOKU_ENABLED', 'false');
    agree();
    expect(playPageTakesFriends(pageOf('gomoku').gameSpecId)).toBe(false);
  });

  it('is not shown on a game that is switched off', async () => {
    vi.stubEnv('VITE_XIANGQI_MAHJONG_ENABLED', 'false');
    const root = await mounted('xiangqi-mahjong');
    expect(inviteButton(root)).toBeNull();
  });

  it('comes after the start of the computer game, and points at the setup for the rest', async () => {
    for (const slug of ['xiangqi', 'fog-chess']) {
      const root = await mounted(slug);
      const start = root.querySelector('.play-panel__second, .play-panel__start')!;
      expect(
        start.compareDocumentPosition(inviteButton(root)!) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(root.querySelector('.play-invite__note a')?.getAttribute('href')).toBe(
        `/?play=friend&gameSpecId=${pageOf(slug).gameSpecId}&side=random`,
      );
    }
  });

  it('gives the button back when the room could not be made', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    answer = () => Response.json({ error: 'nope' }, { status: 400 });
    const root = await mounted('jieqi');
    inviteButton(root)!.click();
    await vi.waitFor(() =>
      expect(root.querySelector('.play-invite__status')?.textContent).toBeTruthy(),
    );
    expect(inviteButton(root)!.disabled).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
    expect(events('friend_room_created')).toEqual([]);
  });

  it('never leaves a computer game that began while the invite was on its way', async () => {
    let settle = (_: Response): void => {};
    const invited = new Promise<Response>((resolve) => {
      settle = resolve;
    });
    answer = () => (rooms.at(-1)?.mode === 'pvp' ? invited : new Promise<Response>(() => {}));
    const root = await mounted('xiangqi');
    inviteButton(root)!.click();
    await vi.waitFor(() => expect(rooms).toHaveLength(1));
    root.querySelector<HTMLButtonElement>('.play-panel__second')!.click();
    await vi.waitFor(() => expect(rooms).toHaveLength(2));
    expect(rooms[1]).toMatchObject({ mode: 'pve', gameSpecId: 'xiangqi' });
    expect(inviteButton(root)).toBeNull();
    settle(Response.json({ url: '/room/friend1' }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(navigate).not.toHaveBeenCalled();
  });

  it('is ready again when the browser restores the page it left', async () => {
    const root = await mounted('jieqi');
    inviteButton(root)!.click();
    await vi.waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(inviteButton(root)!.disabled).toBe(true);
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    expect(inviteButton(root)!.disabled).toBe(false);
  });

  it('starts the computer game with the same request as before', async () => {
    answer = () => new Promise<Response>(() => {});
    const root = await mounted('fog-chess');
    root.querySelector<HTMLButtonElement>('.play-panel__start')!.click();
    await vi.waitFor(() => expect(rooms).toHaveLength(1));
    expect(rooms[0]).toMatchObject({ mode: 'pve', gameSpecId: 'dark-chess', rated: false });
    expect(rooms[0]).not.toHaveProperty('preferredColor');
  });

  it('has its words in every language', () => {
    const words = SUPPORTED_LOCALES.map((locale) => t('play.page.inviteOptions', {}, locale));
    expect(new Set(words).size).toBe(SUPPORTED_LOCALES.length);
  });
});

describe('the label of a friend game', () => {
  const start = () => {
    createGameLifecycleTracker().update({
      statusType: 'playing',
      baseProps: { gameId: 'friend1', pairing: 'friend-link' },
      seat: 'red',
    });
    return events('game_started');
  };

  it('reaches the game however long the friend takes', () => {
    rememberGameStartSource('play-page-friend', Date.now() - 14 * 60_000);
    keepGameStartSourceForRoom('/room/friend1', Date.now() - 14 * 60_000);
    window.history.replaceState(null, '', '/room/friend1');
    expect(start()).toMatchObject([{ entry_source: 'play-page-friend', pairing: 'friend-link' }]);
  });

  it('labels no other room', () => {
    rememberGameStartSource('play-page-friend');
    keepGameStartSourceForRoom('/room/friend1');
    window.history.replaceState(null, '', '/room/other');
    expect(takeGameStartSource()).toBe('none');
  });
});

describe('the games index', () => {
  it('counts its links to a person, a friend and the rules', () => {
    const root = document.createElement('div');
    document.body.append(root);
    root.addEventListener('click', (event) => event.preventDefault());
    mountPlayIndex(root, 'en');
    for (const a of root.querySelectorAll<HTMLElement>('.play-further__row a')) a.click();
    expect(events('play_page_link')).toMatchObject([
      { slug: 'index', cta: 'person', from: 'index' },
      { slug: 'index', cta: 'friend', from: 'index' },
      { slug: 'index', cta: 'rules', from: 'index' },
    ]);
  });
});
