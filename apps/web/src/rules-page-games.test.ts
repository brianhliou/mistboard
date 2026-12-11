// The rules pages' sample games are studies built from the plans in
// scripts/variant-lab/rules-page-games/plans (jieqi's has its own test,
// jieqi-rules.test.ts). Each plan must replay on the site's kernel, end the way
// its tags say, and be the study its rules page embeds.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ALL_JUNGLE_FLIP_SQUARES,
  applyCrazyhouseXiangqiMove,
  applyDuckXiangqiTurn,
  applyFFQBanqiReplayMove,
  applyGomokuRoomMove,
  applyJungleFlipMove,
  applyJungleMove,
  applyStandardXiangqiMove,
  type CrazyhouseXiangqiGameState,
  crazyhouseXiangqiMoveFromUci,
  createInitialCrazyhouseXiangqiState,
  createInitialDuckXiangqiState,
  createInitialJungleFlipState,
  createInitialJungleState,
  createInitialStandardXiangqiState,
  type DuckXiangqiGameState,
  type DuckXiangqiSquare,
  engineUciToJungleMove,
  getJungleFlipLegalMoves,
  goResultString,
  isCrazyhouseXiangqiLegalMove,
  isDuckXiangqiLegalTurn,
  isGoAnalysisEngine,
  isStandardXiangqiLegalMove,
  type JungleFlipDeal,
  type JungleFlipGameState,
  type JungleFlipMove,
  type JungleGameState,
  parseFFQBanqiReplayMove,
  parseGomokuFen,
  parseGomokuMove,
  parseGoPosition,
  parseJungleFlipFen,
  scoreGo,
  validateFFQBanqiReplayTree,
  type XiangqiGameState,
  type XiangqiSquare,
} from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadArticleI18n } from './article-i18n-runtime.js';
import { fanfanqiEngineGameSection } from './articles/content/fanfanqi.js';
import type { ArticleBlock } from './articles/types.js';
import { buildArticlePage, renderBlock } from './articles.js';
import { articles } from './articles-data.js';
import { replayBanqiLine, replayBanqiLineFrom } from './banqi-replay-board.js';
import { mountEmbedStudy } from './embed/embed-study-page.js';
import { ffqBanqiStudyLine } from './ffq-banqi-study-replay.js';
import { replayGoLine } from './go-replay-board.js';
import { GO_RULES_ARTICLE } from './go-rules-article.js';
import { parseGoDeadTag } from './review/go-tree-adapter.js';
import type { StudyChapterPayload } from './study-chapter-spec.js';
import { threeKingdomsBanqiStudyLine } from './three-kingdoms-banqi-study-replay.js';

type Node = {
  uci: string;
  children: Node[];
  annotations?: { glyphs?: number[]; comments?: { text: string }[] };
};
type Plan = {
  create: {
    chapter: {
      name: string;
      variant: string;
      tags: Record<string, string>;
      tree: { rootFen: string; root: Node };
      scoreSeries: StudyChapterPayload['scoreSeries'];
    };
  };
};

function readArtifact<T>(name: string, kind: string): T {
  // The working directory is the workspace or the repo root, depending on how vitest ran.
  const path = ['../..', '.']
    .map((root) =>
      resolve(
        process.cwd(),
        root,
        `scripts/variant-lab/rules-page-games/plans/${name}.${kind}.json`,
      ),
    )
    .find((candidate) => existsSync(candidate));
  if (!path) throw new Error(`no plan ${name}`);
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

const readPlan = (name: string): Plan => readArtifact(name, 'plan');

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function mainLine(root: Node): Node[] {
  const out: Node[] = [];
  for (let node = root.children[0]; node; node = node.children[0]) out.push(node);
  return out;
}

/** Every sideline in the tree, as [plies before it, its moves]. */
function sidelines(root: Node): [number, string[]][] {
  const out: [number, string[]][] = [];
  mainLine({ uci: '', children: [root] } as Node).forEach((node, ply) => {
    for (const side of node.children.slice(1)) {
      const moves: string[] = [];
      for (let n: Node | undefined = side; n; n = n.children[0]) moves.push(n.uci);
      out.push([ply, moves]);
    }
  });
  return out;
}

function embedPaths(slug: string): string[] {
  const article = articles.find((a) => a.slug === slug);
  if (!article) throw new Error(`no article ${slug}`);
  const paths: string[] = [];
  const visit = (blocks: readonly ArticleBlock[]) => {
    for (const block of blocks) {
      if (block.kind === 'embed') paths.push(block.path);
    }
  };
  for (const section of article.sections) visit(section.blocks ?? []);
  return paths;
}

const xqMove = (t: string) => {
  const m = /^([a-i](?:10|\d))([a-i](?:10|\d))$/.exec(t);
  if (!m) throw new Error(`not a xiangqi move: ${t}`);
  return { from: m[1] as XiangqiSquare, to: m[2] as XiangqiSquare };
};

// Article renders below call the zh dictionaries synchronously; the page
// mounts await this load before they render (#1352).
await loadArticleI18n('zh-Hans');

describe('rules page sample games', () => {
  const banqiGame = '/embed/study/49WEgbqa/WDgABhew';
  const kingdomsGame = '/embed/study/fcx7JEzH/7lZCHESh';
  const fanfanqiGame = '/embed/study/CCtKBPpJ/efHe1AI6';

  it('banqi: embeds the annotated Level 7 vs Level 8 game and keeps the companion links', () => {
    expect(embedPaths('banqi')).toContain(banqiGame);
    expect(embedPaths('banqi')).not.toContain('/embed/study/FsA5sowX/F8fezAhm');
    // Keep pages detached: attaching an iframe starts happy-dom navigation.
    const banqi = buildArticlePage('banqi');
    expect(banqi.querySelector('iframe')?.getAttribute('src')).toContain(banqiGame);
    expect(banqi.textContent).toContain('Level 7 plays black');
    expect(banqi.textContent).toContain('Level 8 wins');
    expect(banqi.querySelector('a[href="/study/FsA5sowX"]')).not.toBeNull();
    expect(banqi.querySelector('a[href="/blog/banqi-statistics"]')).not.toBeNull();
    for (const lang of ['zh-Hans', 'zh-Hant'] as const) {
      expect(
        buildArticlePage('banqi', lang).querySelector('iframe')?.getAttribute('src'),
      ).toContain(banqiGame);
    }
  });

  it('three-kingdoms-banqi: embeds the annotated game in its own section before Play', () => {
    expect(embedPaths('three-kingdoms-banqi')).toEqual([kingdomsGame]);
    const kingdoms = buildArticlePage('three-kingdoms-banqi');
    expect(kingdoms.querySelector('iframe')?.getAttribute('src')).toContain(kingdomsGame);
    expect(kingdoms.textContent).toContain('Level 7 wins 100 to 45');
    const headings = [...kingdoms.querySelectorAll('h2')].map((heading) => heading.textContent);
    expect(headings.indexOf('An engine game')).toBe(headings.indexOf('Common questions') - 1);
    expect(headings.indexOf('Common questions')).toBe(headings.indexOf('Play on Mistboard') - 1);
  });

  it('fanfanqi: embeds the annotated engine game in its own section before Play', () => {
    expect(embedPaths('fanfanqi')).toEqual([fanfanqiGame]);
    const page = buildArticlePage('fanfanqi');
    expect(page.querySelector('iframe')?.getAttribute('src')).toContain(fanfanqiGame);
    expect(page.textContent).toContain('seven moments have a note');
    const headings = [...page.querySelectorAll('h2')].map((heading) => heading.textContent);
    expect(headings.indexOf('An engine game')).toBe(headings.indexOf('Play on Mistboard') - 1);
    for (const lang of ['zh-Hans', 'zh-Hant'] as const) {
      expect(
        buildArticlePage('fanfanqi', lang).querySelector('iframe')?.getAttribute('src'),
      ).toContain(fanfanqiGame);
    }
  });

  it('fanfanqi: the section embeds the study it is given under its intro', () => {
    const section = fanfanqiEngineGameSection('/embed/study/HLQzHlhK/O92BsOOd');
    expect(section.heading).toBe('An engine game');
    const [intro, embed] = section.blocks.map((block) => renderBlock(block));
    expect(intro?.textContent).toBe(
      "Misty Level 8 (red) brings Level 7 (black) to zero HP. Step through with the arrows; seven moments have a note. The graph shows Red's winning chances, and the die beside a flip or a capture of a face-down piece shows whether it was lucky.",
    );
    expect(embed?.querySelector('iframe')?.getAttribute('src') ?? embed?.outerHTML).toContain(
      '/embed/study/HLQzHlhK/O92BsOOd',
    );
  });

  it('fanfanqi: replays the HP result, observed notes and safe sidelines with masked whole payloads', () => {
    const source = readPlan('ffq-banqi').create.chapter;
    const chapter = { ...source, id: 'chapter', root: source.tree } as StudyChapterPayload;
    const replay = ffqBanqiStudyLine(chapter);
    expect(replay.played).toHaveLength(83);
    expect(replay.views.at(-1)?.status).toMatchObject({ type: 'finished', winner: 'red' });
    expect(replay.hp.at(-1)).toEqual({ red: 24, black: 0 });
    expect(Object.values(replay.views.at(-1)!.board).filter((p) => p?.faceDown)).toHaveLength(3);
    expect(source.tags.result).toBe('1-0');
    let state = validateFFQBanqiReplayTree(source.tree);
    const observed = new Set<string>();
    const observe = () => {
      for (const p of state.board) if (p && !p.faceDown) observed.add(`${p.color} ${p.role}`);
      for (const p of state.captures) observed.add(`${p.owner} ${p.role}`);
    };
    observe();
    const notes = readArtifact<{ comments: Record<string, string> }>('ffq-banqi', 'notes');
    for (const [i, node] of mainLine(source.tree.root).entries()) {
      state = applyFFQBanqiReplayMove(state, parseFFQBanqiReplayMove(node.uci)!);
      observe();
      const note = notes.comments[String(i + 1)];
      if (!note) continue;
      expect(node.annotations?.comments?.some((c) => c.text.includes(note))).toBe(true);
      expect(note).not.toMatch(/[\u3400-\u9fff]|—|\b(king|rook|knight|pawn)\b/i);
      for (const named of note
        .toLowerCase()
        .matchAll(/\b(red|black) (general|advisor|elephant|chariot|horse|cannon|soldier)\b/g))
        expect(observed.has(named[0])).toBe(true);
    }
    expect(Object.keys(notes.comments)).toHaveLength(7);
    expect(replay.lines.size).toBe(3);
    for (const branch of replay.lines.values())
      for (const [i, move] of branch.played.entries()) {
        expect(move.from).not.toBe(move.to);
        expect(branch.views[i]!.board[move.to]?.faceDown).not.toBe(true);
      }
    const payload = {
      chapter,
      luck: readArtifact('ffq-banqi', 'luck'),
      notes,
      replay: { ...replay, lines: [...replay.lines.values()] },
    };
    const masked = (value: unknown) =>
      JSON.parse(JSON.stringify(value), (key, v) => {
        expect(['setup', 'deal', 'seed', 'rootFen'].includes(key)).toBe(false);
        if (v?.faceDown === true) expect(v).toEqual({ faceDown: true });
        return v;
      });
    masked(payload);
    expect(() =>
      masked({
        ...payload,
        embed: { board: [{ faceDown: true, role: 'general', color: 'black' }] },
      }),
    ).toThrow();
  });

  it('fanfanqi: renders all 84 review points, seven notes, 25 luck marks and navigates to the HP ending', async () => {
    const source = readPlan('ffq-banqi').create.chapter;
    const chapter = {
      ...source,
      id: 'chapter',
      root: source.tree,
      hasDecisions: true,
    } as StudyChapterPayload;
    const luck = readArtifact<{ decisions: { ply: number }[] }>('ffq-banqi', 'luck');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        Response.json(
          url.endsWith('/decisions') ? luck : { study: { id: 'local' }, chapters: [chapter] },
        ),
      ),
    );
    const root = document.createElement('div');
    await mountEmbedStudy(root, { studyId: 'local', chapterId: 'chapter' });
    expect(root.querySelector('.embed-note')).toBeNull();
    const chart = root.querySelector('.embed-score-chart');
    expect(chart?.querySelector('.embed-score-chart__side')?.textContent).toBe(
      'Win chance for Red',
    );
    expect(chart?.querySelectorAll('polyline')).toHaveLength(1);
    expect(chart?.querySelector('polyline')?.getAttribute('points')?.split(' ')).toHaveLength(84);
    expect(root.querySelectorAll('.review-move-list__luck')).toHaveLength(25);
    expect(root.querySelectorAll('.review-move-list__suffix')).toHaveLength(0);
    const badge = (ply: number) => root.querySelector<HTMLElement>(`[data-luck-path="${ply}"]`)!;
    badge(17).dispatchEvent(
      new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }),
    );
    await vi.waitFor(() =>
      expect(document.querySelector('.luck-card--open')?.textContent).toContain('Black Cannon'),
    );
    badge(13).dispatchEvent(
      new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }),
    );
    await vi.waitFor(() =>
      expect(document.querySelector('.luck-card--open')?.textContent).toContain('Black Horse'),
    );
    for (const text of Object.values(
      readArtifact<{ comments: Record<string, string> }>('ffq-banqi', 'notes').comments,
    ))
      expect(root.textContent).toContain(text);
    // A move with a sideline opens the line chooser first; a second press takes
    // the game's own move, so the walk to the end is more than 83 presses.
    for (let i = 0; i < 120 && chart?.getAttribute('data-ply') !== '83'; i++)
      root.querySelector<HTMLButtonElement>('[aria-label="Next move"]')!.click();
    expect(chart?.getAttribute('data-ply')).toBe('83');
    expect(root.querySelector('.ffq-banqi-study-hp')?.textContent).toContain('0');
  });

  for (const variant of ['banqi', 'three-kingdoms-banqi']) {
    it(`${variant}: renders the generated chart, move grades, notes and imported luck`, async () => {
      const source = readPlan(variant).create.chapter;
      const chapter: StudyChapterPayload = {
        ...source,
        id: 'chapter',
        root: source.tree,
        hasDecisions: true,
      };
      const luck = readArtifact<{ decisions: { ply: number }[] }>(variant, 'luck');
      const notes = readArtifact<{ comments: Record<string, string> }>(variant, 'notes');
      const fetcher = vi.fn(async (url: string) =>
        Response.json(
          url.endsWith('/decisions') ? luck : { study: { id: 'local' }, chapters: [chapter] },
        ),
      );
      vi.stubGlobal('fetch', fetcher);
      const root = document.createElement('div');
      await mountEmbedStudy(root, { studyId: 'local', chapterId: 'chapter' });
      expect(root.querySelector('.embed-note')).toBeNull();
      const chart = root.querySelector('.embed-score-chart');
      expect(chart).not.toBeNull();
      // The series is keyed by seat; Banqi's first flip bound the first seat to Black.
      expect(chart?.querySelector('.embed-score-chart__side')?.textContent).toBe(
        variant === 'banqi' ? 'Win chance for Black' : 'Win chance for Red',
      );
      // One line per level, each across the whole game; two lines draw no seat fill.
      const lines = [...(chart?.querySelectorAll('polyline') ?? [])];
      expect(lines).toHaveLength(2);
      for (const line of lines)
        expect(line.getAttribute('points')?.split(' ')).toHaveLength(
          mainLine(source.tree.root).length + 1,
        );
      expect(chart?.classList.contains('embed-score-chart--seat-fill')).toBe(false);
      expect(
        [...(chart?.querySelectorAll('.embed-score-chart__key') ?? [])].map((k) => k.textContent),
      ).toEqual(['Level 7', 'Level 8']);
      for (const text of Object.values(notes.comments)) expect(root.textContent).toContain(text);
      expect(root.querySelectorAll('.review-move-list__suffix')).toHaveLength(
        mainLine(source.tree.root).filter((node) => node.annotations?.glyphs?.length).length,
      );
      expect(root.querySelectorAll('.review-move-list__luck')).toHaveLength(luck.decisions.length);
      const flipPly = luck.decisions[0]!.ply;
      for (let ply = 0; ply < flipPly; ply++)
        root.querySelector<HTMLButtonElement>('[aria-label="Next move"]')!.click();
      expect(chart?.getAttribute('data-ply')).toBe(String(flipPly));
      if (variant === 'banqi') expect(root.querySelector('.luck-mark')).not.toBeNull();
      root
        .querySelector<HTMLElement>('.review-move-list__luck')!
        .dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
      await vi.waitFor(() => expect(document.querySelector('.luck-card--open')).not.toBeNull());
      expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
        '/api/studies/local',
        '/api/studies/local/chapters/chapter/decisions',
      ]);
    });

    it(`${variant}: replays the recorded result and every sideline without predicting a flip`, () => {
      const source = readPlan(variant).create.chapter;
      expect(source.tags.result).toBe('0-1');
      const moves = mainLine(source.tree.root).map((node) => node.uci);
      let branchCount = 0;
      if (variant === 'banqi') {
        const line = replayBanqiLine({ rootFen: source.tree.rootFen, moves });
        expect(line.played).toHaveLength(206);
        expect(line.states.at(-1)?.status).toMatchObject({ type: 'finished', winner: 'black' });
        // Export tags name seats. The opening flip gives Level 7 black ink.
        expect(line.states.at(-1)?.firstColor).toBe('black');
        for (const [ply, side] of sidelines(source.tree.root)) {
          const replay = replayBanqiLineFrom(line.states[ply]!, side);
          expect(replay.played).toHaveLength(side.length);
          for (const [i, move] of replay.played.entries()) {
            expect(move.from).not.toBe(move.to);
            expect(replay.states[i]!.board[move.from]?.faceDown).not.toBe(true);
            expect(replay.states[i]!.board[move.to]?.faceDown).not.toBe(true);
          }
          branchCount++;
        }
      } else {
        const replay = threeKingdomsBanqiStudyLine({ id: 'chapter', root: source.tree });
        expect(replay.played).toHaveLength(78);
        expect(replay.views.at(-1)?.status).toMatchObject({ type: 'finished', winner: 'black' });
        expect(replay.views.at(-1)?.scores).toEqual({ red: 45, black: 100 });
        expect(
          Object.values(replay.views.at(-1)!.board).filter((tile) => tile?.faceDown),
        ).toHaveLength(7);
        for (const branch of replay.lines.values()) {
          for (const [i, move] of branch.played.entries()) {
            expect(move.from).not.toBe(move.to);
            expect(branch.views[i]!.board[move.from]?.faceDown).not.toBe(true);
            expect(branch.views[i]!.board[move.to]?.faceDown).not.toBe(true);
          }
          branchCount++;
        }
        // Check the whole public replay, including every branch view.
        const payload = JSON.parse(
          JSON.stringify({ ...replay, lines: [...replay.lines.values()] }),
        );
        expect(JSON.stringify(payload)).not.toMatch(/rootFen|deal|seed|capturedRole/);
        for (const line of [payload, ...payload.lines])
          for (const view of line.views)
            for (const tile of Object.values(view.board))
              if ((tile as { faceDown: boolean } | null)?.faceDown)
                expect(tile).toEqual({ faceDown: true });
      }
      expect(branchCount).toBeGreaterThan(0);
    });
  }

  it('xiangqi: the 1632 trap, legal from the start, Red mates on move 13', () => {
    const chapter = readPlan('xiangqi').create.chapter;
    expect(chapter.variant).toBe('xiangqi');
    expect(embedPaths('xiangqi')).toContain('/embed/study/FhTsmUme/Z9O7CHU2');
    let state: XiangqiGameState = createInitialStandardXiangqiState('rules-xiangqi');
    const line = mainLine(chapter.tree.root);
    expect(line).toHaveLength(25);
    for (const node of line) {
      expect(isStandardXiangqiLegalMove(state, xqMove(node.uci)), node.uci).toBe(true);
      state = applyStandardXiangqiMove(state, xqMove(node.uci));
    }
    expect(state.status).toMatchObject({ type: 'finished', winner: 'red' });
    for (const [ply, moves] of sidelines(chapter.tree.root)) {
      let s: XiangqiGameState = createInitialStandardXiangqiState('rules-xiangqi-line');
      for (const node of line.slice(0, ply)) s = applyStandardXiangqiMove(s, xqMove(node.uci));
      for (const t of moves) {
        expect(isStandardXiangqiLegalMove(s, xqMove(t)), `line at ${ply}: ${t}`).toBe(true);
        s = applyStandardXiangqiMove(s, xqMove(t));
      }
    }
  });

  it('jungle-flip: game 6 replays on its deal, every tile is turned, no line turns one', () => {
    const chapter = readPlan('jungle-flip').create.chapter;
    expect(chapter.variant).toBe('jungle-flip');
    expect(embedPaths('jungle-flip')).toContain('/embed/study/7d1IkHPE/vUJ3Yodx');
    const parsed = parseJungleFlipFen(chapter.tree.rootFen, { gameId: 'rules-flip' } as never);
    if (!parsed.ok || parsed.sampled) throw new Error('the chapter needs its dealt root');
    const deal: JungleFlipDeal = ALL_JUNGLE_FLIP_SQUARES.map((sq) => {
      const p = parsed.state.board[sq]!;
      return { color: p.color, role: p.role };
    });
    const flipMove = (t: string): JungleFlipMove => ({
      from: t.slice(0, 2) as JungleFlipMove['from'],
      to: t.slice(2, 4) as JungleFlipMove['to'],
    });
    const play = (s: JungleFlipGameState, t: string): JungleFlipGameState => {
      const m = flipMove(t);
      const legal = getJungleFlipLegalMoves(s).some((x) => x.from === m.from && x.to === m.to);
      if (!legal) throw new Error(`illegal ${t}`);
      return applyJungleFlipMove(s, m);
    };
    // The stored root names every tile, so it may only name tiles the game turns over.
    const unturned = (moves: string[]): string[] => {
      const turned = new Set(
        moves.filter((t) => t.slice(0, 2) === t.slice(2, 4)).map((t) => t.slice(0, 2)),
      );
      return ALL_JUNGLE_FLIP_SQUARES.filter((sq) => !turned.has(sq));
    };
    const line = mainLine(chapter.tree.root).map((n) => n.uci);
    expect(line).toHaveLength(55);
    let state = createInitialJungleFlipState('rules-flip', deal);
    for (const t of line) state = play(state, t);
    expect(state.status).toMatchObject({ type: 'finished', winner: 'red' });
    expect(unturned(line)).toEqual([]);
    // Planted: cut before the last turn-over and the check must name the tile still down.
    expect(unturned(line.slice(0, 29))).toEqual(['b3']);
    for (const [ply, moves] of sidelines(chapter.tree.root)) {
      let s = createInitialJungleFlipState('rules-flip-line', deal);
      for (const t of line.slice(0, ply)) s = play(s, t);
      for (const t of moves) {
        expect(t.slice(0, 2) === t.slice(2, 4), `line at ${ply} turns ${t}`).toBe(false);
        s = play(s, t);
      }
    }
  });

  it('jungle: KataGo vs MistyJungle game 0, legal throughout, Red enters the den', () => {
    const chapter = readPlan('jungle').create.chapter;
    expect(chapter.variant).toBe('jungle');
    expect(embedPaths('jungle')).toContain('/embed/study/lVSs3WaU/9itqMaqN');
    const play = (s: JungleGameState, t: string): JungleGameState => {
      const m = engineUciToJungleMove(t);
      const next = m && applyJungleMove(s, m);
      if (!next) throw new Error(`illegal ${t}`);
      return next;
    };
    const line = mainLine(chapter.tree.root).map((n) => n.uci);
    expect(line).toHaveLength(93);
    let state = createInitialJungleState('rules-jungle');
    for (const t of line) state = play(state, t);
    expect(state.status).toMatchObject({ type: 'finished', winner: 'red' });
    const lines = sidelines(chapter.tree.root);
    expect(lines.map(([ply]) => ply)).toEqual([43, 45]);
    for (const [ply, moves] of lines) {
      let s = createInitialJungleState('rules-jungle-line');
      for (const t of line.slice(0, ply)) s = play(s, t);
      for (const t of moves) s = play(s, t);
    }
  });
  it('crazyhouse-xiangqi: Win 3 of the companion study, legal throughout, a soldier drop mates', () => {
    const chapter = readPlan('crazyhouse-xiangqi').create.chapter;
    expect(chapter.variant).toBe('crazyhouse-xiangqi');
    expect(embedPaths('crazyhouse-xiangqi')).toContain('/embed/study/NI4LXant/RyY4z1M3');
    const play = (s: CrazyhouseXiangqiGameState, t: string): CrazyhouseXiangqiGameState => {
      const m = crazyhouseXiangqiMoveFromUci(t);
      if (!m || s.status.type !== 'playing' || !isCrazyhouseXiangqiLegalMove(s, m))
        throw new Error(`illegal ${t}`);
      return applyCrazyhouseXiangqiMove(s, m);
    };
    const line = mainLine(chapter.tree.root).map((n) => n.uci);
    expect(line).toHaveLength(97);
    expect(line.at(-1)).toBe('P@e9');
    let state = createInitialCrazyhouseXiangqiState('rules-chx');
    for (const t of line) state = play(state, t);
    expect(state.status).toMatchObject({ type: 'finished', winner: 'red' });
    const lines = sidelines(chapter.tree.root);
    expect(lines.length).toBeGreaterThan(0);
    for (const [ply, moves] of lines) {
      let s = createInitialCrazyhouseXiangqiState('rules-chx-line');
      for (const t of line.slice(0, ply)) s = play(s, t);
      for (const t of moves) s = play(s, t);
    }
  });

  it('duck-xiangqi: Game 1 of the companion study, legal throughout, Black takes the general', () => {
    const chapter = readPlan('duck-xiangqi').create.chapter;
    expect(chapter.variant).toBe('duck-xiangqi');
    expect(embedPaths('duck-xiangqi')).toContain('/embed/study/Hkwqd2kn/ZlZFbv0q');
    const play = (s: DuckXiangqiGameState, t: string): DuckXiangqiGameState => {
      const m = /^([a-i]\d+)([a-i]\d+)(?:@([a-i]\d+))?$/.exec(t);
      const turn = m && {
        from: m[1] as DuckXiangqiSquare,
        to: m[2] as DuckXiangqiSquare,
        duckTo: (m[3] as DuckXiangqiSquare | undefined) ?? null,
      };
      if (!turn || s.status.type !== 'playing' || !isDuckXiangqiLegalTurn(s, turn))
        throw new Error(`illegal ${t}`);
      return applyDuckXiangqiTurn(s, turn);
    };
    const line = mainLine(chapter.tree.root).map((n) => n.uci);
    expect(line).toHaveLength(120);
    let state = createInitialDuckXiangqiState('rules-duck');
    for (const t of line) state = play(state, t);
    expect(state.status).toMatchObject({ type: 'finished', winner: 'black' });
    // The game-ending capture is the win, never a judged move.
    expect(mainLine(chapter.tree.root).at(-1)?.annotations?.glyphs ?? []).toEqual([]);
    const lines = sidelines(chapter.tree.root);
    expect(lines.length).toBeGreaterThan(0);
    for (const [ply, moves] of lines) {
      let s = createInitialDuckXiangqiState('rules-duck-line');
      for (const t of line.slice(0, ply)) s = play(s, t);
      for (const t of moves) s = play(s, t);
    }
  });
  it('gomoku: Rapfi Level 8 vs Level 7, legal throughout, Black ends on five in a row', () => {
    const chapter = readPlan('gomoku').create.chapter;
    expect(chapter.variant).toBe('gomoku');
    expect(embedPaths('gomoku')).toContain('/embed/study/MZT6MgY7/VMykrCYz');
    expect(chapter.tags).toMatchObject({
      black: 'Rapfi Level 8',
      white: 'Rapfi Level 7',
      result: '1-0',
    });
    const nodes = mainLine(chapter.tree.root);
    expect(nodes).toHaveLength(53);
    // A placement has no sideline: each point is its own move.
    expect(sidelines(chapter.tree.root)).toEqual([]);
    const root = parseGomokuFen(chapter.tree.rootFen, 'rules-gomoku');
    if (!root.ok) throw new Error('bad root');
    let state = root.state;
    for (const { uci } of nodes) {
      const move = parseGomokuMove(uci);
      const next = move && applyGomokuRoomMove(state, move);
      if (!next || next === state) throw new Error(`illegal ${uci}`);
      state = next;
    }
    expect(state.status).toEqual({ type: 'finished', winner: 'black', reason: 'five' });
    // The winning point is the engine's own choice, never a graded move.
    expect(nodes.at(-1)!.annotations?.glyphs ?? []).toEqual([]);
    expect(nodes.filter((n) => n.annotations?.glyphs?.length).length).toBeGreaterThan(0);
  });

  it('go: KataGo Level 7 vs Level 8, legal throughout, scored as its tags say, read at every position', () => {
    const chapter = readPlan('go').create.chapter;
    expect(chapter.variant).toBe('go');
    // Go's page is outside the article registry (admin-only), so it is read directly.
    const embeds = GO_RULES_ARTICLE.sections.flatMap((section) =>
      (section.blocks ?? []).filter((block) => block.kind === 'embed'),
    );
    expect(embeds.map((block) => block.kind === 'embed' && block.path)).toEqual([
      expect.stringMatching(/^\/embed\/study\/[\w-]+\/[\w-]+$/),
    ]);
    expect(chapter.tags).toMatchObject({ black: 'KataGo Level 7', white: 'KataGo Level 8' });
    const nodes = mainLine(chapter.tree.root);
    expect(sidelines(chapter.tree.root)).toEqual([]);
    const root = parseGoPosition(chapter.tree.rootFen);
    if (!root.ok) throw new Error('bad root');
    expect(root.state.size).toBe(9);
    expect(root.state.rules.komi).toBe(7);
    const line = replayGoLine(
      root.state,
      nodes.map((n) => n.uci),
    );
    // Every move is legal on the kernel, and the game ends on two passes.
    expect(line.played).toHaveLength(nodes.length);
    expect(nodes.slice(-2).map((n) => n.uci)).toEqual(['pass', 'pass']);
    const final = line.states.at(-1)!;
    expect(final.phase).not.toBe('play');
    const scored = scoreGo(final, parseGoDeadTag(chapter.tags.dead, 9));
    if (!scored.ok) throw new Error('unscored');
    expect(goResultString(scored.score)).toBe(chapter.tags.result);
    // Graded moves exist, and a pass that ends the game is never graded.
    expect(nodes.filter((n) => n.annotations?.glyphs?.length).length).toBeGreaterThan(0);
    expect(nodes.at(-1)!.annotations).toBeUndefined();

    const analysis = readArtifact<{
      engineId: string;
      rootFen: string;
      moves: string[];
      plies: { ply: number; cp: number; mate: null; scoreLead: number }[];
    }>('go', 'analysis');
    expect(isGoAnalysisEngine(analysis.engineId)).toBe(true);
    // The site serves this record only when it covers the chapter's own line.
    expect(analysis.rootFen).toBe(chapter.tree.rootFen);
    expect(analysis.moves).toEqual(nodes.map((n) => n.uci));
    expect(analysis.plies.map((p) => p.ply)).toEqual(
      Array.from({ length: nodes.length + 1 }, (_, i) => i),
    );
    for (const ply of analysis.plies) {
      expect(Math.abs(ply.cp)).toBeLessThanOrEqual(1000);
      expect(Number.isFinite(ply.scoreLead)).toBe(true);
    }
    // KataGo's final lead and the scored result name the same winner.
    expect(Math.sign(analysis.plies.at(-1)!.scoreLead)).toBe(
      chapter.tags.result.startsWith('B+') ? 1 : -1,
    );
    // Go's first ('red') seat is Black: the chart is Black's winning chances.
    expect(chapter.scoreSeries).toMatchObject({ side: 'red' });
  });

  it('gomoku: the chart reads as Black’s winning chances, one line per level', async () => {
    const source = readPlan('gomoku').create.chapter;
    const chapter: StudyChapterPayload = { ...source, id: 'chapter', root: source.tree };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ study: { id: 'local' }, chapters: [chapter] })),
    );
    const root = document.createElement('div');
    await mountEmbedStudy(root, { studyId: 'local', chapterId: 'chapter' });
    const chart = root.querySelector('.embed-score-chart');
    // Gomoku's chart slots are move-order seats: the first ("red") is Black.
    // Both lines climb as Black's five comes, so the label must name Black.
    expect(chart?.querySelector('.embed-score-chart__side')?.textContent).toBe(
      'Win chance for Black',
    );
    expect(chart?.querySelectorAll('polyline')).toHaveLength(2);
    expect(chart?.classList.contains('embed-score-chart--seat-fill')).toBe(false);
  });
});
