// The lab's game viewer: pick a result file, step through its games on the
// site's own game card (article-game-set). Local only.
import '../../../apps/web/src/app-base.css';
import '../../../apps/web/src/styles.css';
import '../../../apps/web/src/articles.css';
import './viewer.css';
import {
  mountStepGameSet,
  type StepGameSet,
  type StepGameSetController,
  type StepGameSetRecord,
} from '../../../apps/web/src/article-game-set.js';
import { LAB_VIEW_VARIANTS, type LabFile, type LabGame } from './variants.js';

type Listed = { variant: string; name: string; games: number; start: boolean; modified: number };

const REASON: Record<string, string> = {
  stalemate: 'by smother (no legal move)',
  checkmate: 'by checkmate',
  extinction: 'by capturing every soldier',
  'progress-clock': 'on the no-capture clock',
  repetition: 'by repetition',
  'ply-cap': 'at the ply cap (unfinished)',
};

const root = document.getElementById('lab')!;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};
const nodesText = (n?: number) =>
  n === undefined ? '' : n >= 1e6 ? `${n / 1e6}M nodes` : `${n / 1e3}k nodes`;

function verdict(variant: string, game: LabGame): string {
  const sides = LAB_VIEW_VARIANTS[variant]!.sides;
  const who =
    game.winner === 'red'
      ? `${sides.red} wins`
      : game.winner === 'black'
        ? `${sides.black} wins`
        : 'Draw';
  return `${who} ${REASON[game.reason] ?? game.reason}`;
}

function gameSet(file: LabFile, name: string): StepGameSet {
  const adapter = LAB_VIEW_VARIANTS[file.variant]!;
  const games = new Map<string, LabGame>();
  const records: StepGameSetRecord[] = file.games.map((game, i) => {
    const id = `${name}#${i}`;
    games.set(id, game);
    const v = verdict(file.variant, game);
    const budget = nodesText(game.nodes);
    return {
      id,
      group: { k: name, a: [] },
      label: { k: `${budget || `Game ${i + 1}`}: ${v}, ${game.plies} plies`, a: [] },
      result: { k: `${v} after ${game.plies} plies.`, a: [] },
      verdict: { k: v, a: [] },
      red: { k: adapter.sides.red, a: [] },
      black: { k: adapter.sides.black, a: [] },
      moves: game.moves.join(' '),
      veteran: adapter.veteran?.(file) === true,
    };
  });
  return { records, replay: (record) => adapter.replay(file, games.get(record.id)!) };
}

async function main(): Promise<void> {
  root.append(el('h1', 'lab-view-title', 'Variant lab games'));
  const listing = (await (await fetch('/lab-data/')).json()) as {
    out?: string;
    files?: Listed[];
    error?: string;
  };
  if (!listing.files) {
    root.append(el('p', 'lab-view-note', listing.error ?? 'No result files.'));
    return;
  }
  const files = listing.files
    .filter((f) => LAB_VIEW_VARIANTS[f.variant] && f.start)
    .sort((a, b) => b.modified - a.modified);
  const skipped = listing.files.length - files.length;
  const picker = el('select', 'lab-view-picker');
  picker.setAttribute('aria-label', 'Result file');
  for (const f of files) {
    const option = el(
      'option',
      undefined,
      `${f.variant} / ${f.name.replace(/\.json$/, '')} (${f.games} games)`,
    );
    option.value = `${f.variant}/${f.name}`;
    picker.append(option);
  }
  const summary = el('p', 'lab-view-summary');
  const host = el('div', 'lab-view-card article-body');
  const note = el(
    'p',
    'lab-view-note',
    `Reading ${listing.out}. ${skipped} result file${skipped === 1 ? '' : 's'} not listed: no viewer for the variant yet, or the file does not record its start array.`,
  );
  root.append(picker, summary, host, note);
  if (files.length === 0) {
    summary.textContent = 'No viewable result files.';
    return;
  }

  let card: StepGameSetController | null = null;
  async function show(path: string): Promise<void> {
    card?.destroy();
    card = null;
    host.replaceChildren();
    const file = (await (await fetch(`/lab-data/${path}`)).json()) as LabFile;
    const rules = Object.entries(file.rules)
      .map(([k, v]) => `${k}=${String(v)}`)
      .join(', ');
    const tally = file.tally
      ? Object.entries(file.tally)
          .map(([k, v]) => `${k} ${v}`)
          .join(', ')
      : '';
    summary.textContent = `Rules: ${rules}.${tally ? ` Tally: ${tally}.` : ''}`;
    try {
      card = mountStepGameSet(host, gameSet(file, path.split('/')[1]!.replace(/\.json$/, '')), {
        strings: {},
        title: 'Game',
      });
    } catch (error) {
      host.append(
        el('p', 'lab-view-note', `This file does not replay: ${(error as Error).message}`),
      );
    }
    history.replaceState(null, '', `?file=${encodeURIComponent(path)}`);
  }
  picker.addEventListener('change', () => void show(picker.value));
  const asked = new URLSearchParams(location.search).get('file');
  if (asked && files.some((f) => `${f.variant}/${f.name}` === asked)) picker.value = asked;
  await show(picker.value);
}

void main();
