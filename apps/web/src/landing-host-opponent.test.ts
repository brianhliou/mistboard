import { afterEach, describe, expect, it, vi } from 'vitest';
import { type HostInfo, hostAvailableSpecIds, hostOfferedSpecIds } from './correspondence-host.js';
import { t } from './i18n/catalog.js';
import { buildLandingHostOpponent, landingHostRowVisible } from './landing-host-opponent.js';

const INFO: HostInfo = {
  host: { handle: 'brianhliou', displayName: 'brianhliou' },
  daysPerMove: 2,
  gameSpecIds: ['xiangqi', 'jieqi'],
  limits: { perVariant: 1, total: 15 },
  signedIn: true,
  isHost: false,
  activeSpecsWithYou: [],
  canPlay: true,
  reason: null,
};

afterEach(() => {
  document.body.replaceChildren();
});

describe('landingHostRowVisible', () => {
  const base = {
    mode: 'lobby',
    timeMode: 'correspondence' as const,
    info: INFO,
    offeredSpecIds: ['xiangqi'],
  };

  it('shows for Online by correspondence with the offer on', () => {
    expect(landingHostRowVisible(base)).toBe(true);
  });

  it('hides for live play, other opponents, an off offer, the author and no shared variant', () => {
    expect(landingHostRowVisible({ ...base, timeMode: 'realtime' })).toBe(false);
    expect(landingHostRowVisible({ ...base, mode: 'pvp' })).toBe(false);
    expect(landingHostRowVisible({ ...base, mode: 'pve' })).toBe(false);
    expect(landingHostRowVisible({ ...base, info: null })).toBe(false);
    expect(landingHostRowVisible({ ...base, info: { ...INFO, isHost: true } })).toBe(false);
    expect(landingHostRowVisible({ ...base, offeredSpecIds: [] })).toBe(false);
  });
});

describe('hostOfferedSpecIds', () => {
  it('keeps the caller order and drops what the dialog does not offer', () => {
    expect(hostOfferedSpecIds(INFO, ['jieqi', 'banqi', 'xiangqi'])).toEqual(['jieqi', 'xiangqi']);
    expect(hostOfferedSpecIds(INFO, ['banqi'])).toEqual([]);
  });

  it('hostAvailableSpecIds also excludes variants already active against the host', () => {
    expect(
      hostAvailableSpecIds({ ...INFO, activeSpecsWithYou: ['xiangqi'] }, [
        'jieqi',
        'banqi',
        'xiangqi',
      ]),
    ).toEqual(['jieqi']);
  });
});

describe('buildLandingHostOpponent', () => {
  const build = () => {
    const onPlayHost = vi.fn();
    const row = buildLandingHostOpponent({ locale: 'en', onPlayHost });
    document.body.append(row.section);
    const button = (value: string) =>
      row.section.querySelector<HTMLButtonElement>(`[data-play-with="${value}"]`)!;
    return { row, onPlayHost, button };
  };

  it('opens the author window only once his offer has loaded, and stays on Anyone', () => {
    const { row, button, onPlayHost } = build();
    button('host').click();
    expect(onPlayHost).not.toHaveBeenCalled();
    row.setInfo(INFO);
    expect(button('host').textContent).toBe('brianhliou');
    button('host').click();
    expect(onPlayHost).toHaveBeenCalledWith(INFO);
    expect(row.summary()).toBe('Anyone');
    expect(button('anyone').classList.contains('selected')).toBe(true);
  });

  it('disables the author with the reason on the control at either cap', () => {
    for (const [reason, short, full] of [
      [
        'host_spec_active',
        'Active game in every variant',
        t('correspondence.hostAllSpecsActive', { name: 'brianhliou' }, 'en'),
      ],
      [
        'host_full',
        'Full, try again in a few days',
        t('correspondence.hostFull', { name: 'brianhliou', limit: 15 }, 'en'),
      ],
    ] as const) {
      const { row, button, onPlayHost } = build();
      row.setInfo({ ...INFO, canPlay: false, reason });
      expect(button('host').disabled).toBe(true);
      expect(button('host').textContent).toContain(short);
      expect(button('host').title).toBe(full);
      button('host').click();
      expect(onPlayHost).not.toHaveBeenCalled();
      document.body.replaceChildren();
    }
  });
});
