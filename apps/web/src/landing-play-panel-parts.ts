import type { GameSpecId, TimeControlId } from '@mistboard/game';
import {
  compactPaceLabel,
  DAYS_PER_MOVE_OPTIONS,
  DEFAULT_DAYS_PER_MOVE,
  TIME_CONTROLS,
} from '@mistboard/game/time-controls';
import { correspondenceRatedAvailable, isCorrespondenceSpecFor } from './correspondence-model.js';
import { correspondenceEnabled } from './feature-flags.js';
import type { CustomPace } from './landing-pace-sliders.js';
import {
  allowedTimePresetIds,
  type LandingGameSpecId,
  landingVariantSupportsRated,
  lobbyTakesCustomPace,
} from './landing-play.js';
import { isCorrespondenceRatedModeEnabled } from './rated-flag.js';
import { renderVariantMarker } from './variant-markers.js';
import { webVariantOfferedInMenu } from './variant-tenant/registry.js';
import { variantMiniIdForGameSpec } from './variants.js';

// What the homepage play panel's two tabs share: the stored picks, the paces a
// game can be sought at, and the small controls both draw
// (landing-play-panel.ts, landing-play-person.ts).

export type PanelTab = 'computer' | 'person';
export type PersonMode = 'casual' | 'rated';
/** The live pace step that opens the two sliders (#1398). */
export const CUSTOM_PACE_ID = 'custom';
export type PersonPace =
  | { kind: 'live'; id: TimeControlId | typeof CUSTOM_PACE_ID }
  | { kind: 'days'; days: number };
export type PaceFamily = PersonPace['kind'];

export type StoredPanel = {
  tab?: PanelTab;
  mode?: PersonMode;
  bots?: Record<string, { botId?: string; tc?: TimeControlId }>;
  /** Play a person's view: Live, or Correspondence (days per move). */
  personFamily?: PaceFamily;
  /** The live clock picked there (a `paceKey`), used where the game has it. */
  personPace?: string;
  /** The days per move picked there. */
  personDays?: number;
  /** The sliders' clock, while the pick is Custom. */
  personCustom?: CustomPace;
  /** Earlier per-row picks (`people` before 2026-11-11, `personPicks` until
   *  the shared pace bar). Ignored, and dropped on the next write. */
  personPicks?: Record<string, string>;
  people?: Record<string, string>;
  /** Before 2026-10-24 the Play again record, written only by this panel's own
   *  Play button. Read as a fallback until a bot game writes the shared one. */
  last?: { gameSpecId: string; botId: string; tc: TimeControlId };
};

const STORAGE_KEY = 'mistboard.playPanel.v1';
export function readStored(): StoredPanel {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    // Anything but an object (a stray `null`, an array, a number) reads as empty.
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as StoredPanel)
      : {};
  } catch {
    return {};
  }
}

export function writeStored(patch: (state: StoredPanel) => void): void {
  try {
    const state = readStored();
    patch(state);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage blocked: the panel still works, it just forgets the picks.
  }
}

export function paceKey(pace: PersonPace): string {
  return pace.kind === 'live' ? pace.id : `${pace.days}d`;
}

/** Which of a row's paces it opens on: its own pick while that pick is in the
 *  panel's family, else the family's default (5+5 live, 3 days per move), else
 *  the other family's default for a row that cannot play the family (Xiangqi
 *  Mahjong has no days; rated has none while rated correspondence is held). */
export function personPaceIndex(
  paces: readonly PersonPace[],
  family: PaceFamily,
  pick: string | undefined,
): number {
  const picked = paces.findIndex((p) => p.kind === family && paceKey(p) === pick);
  if (picked >= 0) return picked;
  const day = paces.findIndex((p) => p.kind === 'days' && p.days === DEFAULT_DAYS_PER_MOVE);
  const live = paces.findIndex((p) => p.kind === 'live' && p.id === '5m5');
  const [first, second] = family === 'days' ? [day, live] : [live, day];
  if (first >= 0) return first;
  const anyInFamily = paces.findIndex((p) => p.kind === family);
  if (anyInFamily >= 0) return anyInFamily;
  return second >= 0 ? second : 0;
}

export function compactLabel(id: TimeControlId): string {
  return TIME_CONTROLS.find((tc) => tc.id === id)?.label.replace(/\s+/g, '') ?? id;
}

export function marker(gameSpecId: string, label: string): HTMLElement {
  const thumb = document.createElement('span');
  thumb.className = 'landing-lobby-seed-thumb pp-thumb';
  thumb.setAttribute('aria-hidden', 'true');
  const miniId = variantMiniIdForGameSpec(gameSpecId as GameSpecId);
  if (miniId) thumb.innerHTML = renderVariantMarker(miniId, { size: 40, label: `${label} marker` });
  return thumb;
}

export function button(className: string, text: string): HTMLButtonElement {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = className;
  el.textContent = text;
  return el;
}

/** A `‹ value ›` stepper. Arrows hide (keeping their space) when there is only
 *  one value, and disable at the ends. */
export function stepper(opts: {
  className: string;
  count: number;
  index: number;
  render: (index: number) => { text: string; tag?: string; sub?: string; named?: boolean };
  onChange: (index: number) => void;
  prevLabel: string;
  nextLabel: string;
}): HTMLElement {
  const wrap = document.createElement('span');
  wrap.className = `pp-step ${opts.className}`;
  if (opts.count <= 1) wrap.classList.add('is-fixed');
  const prev = button('pp-step-btn', '‹');
  prev.setAttribute('aria-label', opts.prevLabel);
  const next = button('pp-step-btn', '›');
  next.setAttribute('aria-label', opts.nextLabel);
  const value = document.createElement('span');
  value.className = 'pp-step-value';
  let index = opts.index;
  const paint = (): void => {
    const { text, tag, sub, named } = opts.render(index);
    const main = document.createElement('span');
    main.className = 'pp-step-main';
    main.textContent = text;
    value.replaceChildren(main);
    // The second line carries the level and the NNUE tag together, so the
    // engine name keeps the whole top line (Brian, 2026-10-03).
    if (sub || tag) {
      const meta = document.createElement('span');
      meta.className = 'pp-step-meta';
      if (sub) {
        const small = document.createElement('small');
        small.className = 'pp-step-sub';
        small.textContent = sub;
        meta.append(small);
      }
      if (tag) {
        const tagEl = document.createElement('span');
        tagEl.className = 'pp-step-tag';
        tagEl.textContent = tag;
        meta.append(tagEl);
      }
      value.append(meta);
    }
    value.classList.toggle('is-named', Boolean(named));
    prev.disabled = index <= 0;
    next.disabled = index >= opts.count - 1;
  };
  const move = (delta: number) => (event: Event) => {
    event.stopPropagation();
    const target = Math.min(opts.count - 1, Math.max(0, index + delta));
    if (target === index) return;
    index = target;
    paint();
    opts.onChange(index);
  };
  prev.addEventListener('click', move(-1));
  next.addEventListener('click', move(1));
  paint();
  wrap.append(prev, value, next);
  return wrap;
}

/** Paces a person can be sought at: the live clocks (rated narrows them), then
 *  days per move for the correspondence variants: casual, or rated where the
 *  variant can be rated by correspondence (correspondenceRatedAvailable). */
export function panelPersonPaces(gameSpecId: LandingGameSpecId, mode: PersonMode): PersonPace[] {
  // A casual-only variant has no rated seek, so its row drops out of Rated
  // rather than offering a Find the lobby would refuse.
  if (mode === 'rated' && !landingVariantSupportsRated(gameSpecId)) return [];
  const allowed = allowedTimePresetIds(gameSpecId, mode === 'rated', 'lobby');
  const live: PersonPace[] = TIME_CONTROLS.filter((tc) => allowed.has(tc.id)).map((tc) => ({
    kind: 'live',
    id: tc.id,
  }));
  // Custom comes last, after the slowest clock; rated takes it too, rated in
  // the class its estimated length falls in.
  if (lobbyTakesCustomPace(gameSpecId)) live.push({ kind: 'live', id: CUSTOM_PACE_ID });
  const days: PersonPace[] =
    (mode === 'casual' ||
      correspondenceRatedAvailable(gameSpecId, isCorrespondenceRatedModeEnabled())) &&
    correspondenceEnabled() &&
    isCorrespondenceSpecFor(gameSpecId, webVariantOfferedInMenu)
      ? DAYS_PER_MOVE_OPTIONS.map((d) => ({ kind: 'days', days: d }))
      : [];
  return [...live, ...days];
}

export function formatClock(timeControl: { initialMs: number; incrementMs: number }): string {
  return compactPaceLabel(timeControl.initialMs, timeControl.incrementMs);
}
