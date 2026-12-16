// Game of the Week (#1338): the pure half. Ranks a week's finished broadcast
// games from their stored engine analysis, and turns the chosen game into a
// study:edit `create` plan (apps/server/src/study-edit-cli.ts) and a News entry.
// The CLI (scripts/game-of-the-week.mjs) does the database reads and the apply.
//
// Every mark in the study comes from the stored analysis through the shared
// annotator (scripts/study-annotate.ts): move glyphs on the site's review
// cutoffs, the engine's line as a sideline beside each marked move, and an
// assessment glyph at the end of each line. Lines are replayed through the
// kernel the same way annotate-game.mjs notates a PV, and cut at the first move
// it refuses.

import {
  applyXiangqiRecordMove,
  createInitialXiangqiState,
  personNameForLocale,
  personOwnScriptName,
  standardXiangqiFen,
  winPercent,
} from '@mistboard/game';
import { isBanned, sanctionFor } from '../apps/web/src/players/sanctions.ts';
import { annotateFromEngine, judgedMoves } from './study-annotate.ts';

/** Moves shown in an engine line; longer lines bury the game. */
export const SIDELINE_PLIES = 20;
/** A swing of at least this many points of win chance is a turning point. */
export const TURNING_POINT_POINTS = 10;
/** Turning points commented, largest first. */
export const TURNING_POINTS_SHOWN = 3;

// Weights of the rank score. The swing is in points of win chance (0-100);
// the bonuses are on the same scale so each is readable beside it.
export const DECISIVE_BONUS = 15;
export const LENGTH_BONUS_MAX = 10;
/** A game this many plies long or more gets the whole length bonus. */
export const LENGTH_FULL_PLIES = 120;
export const LEVEL_BONUS = { A: 10, B: 5, C: 0 };
export const TITLE_BONUS = { GM: 5, IM: 3, NM: 2 };

/** The Monday-to-Monday UTC week holding `date` (YYYY-MM-DD or a Date). */
export function weekWindow(date) {
  const d = new Date(typeof date === 'string' ? `${date}T00:00:00Z` : date);
  if (Number.isNaN(d.getTime())) throw new Error(`bad date: ${date}`);
  const start = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 7);
  return { start, end };
}

/** The last full Monday week before `now`. */
export function previousWeek(now = new Date()) {
  const { start } = weekWindow(now);
  const prev = new Date(start);
  prev.setUTCDate(prev.getUTCDate() - 7);
  return weekWindow(prev);
}

/** A game's moves as study tokens (`h3e3`, ranks 1-10). */
export function moveTokens(game) {
  return game.moves.map((m) => `${m.from}${m.to}`);
}

/** Red's expected score at each position 0..moves, or null when the stored
 *  analysis does not cover the game (missing, partial, or a ply without a score). */
export function redScores(game) {
  const evals = game.analysis?.plies;
  const n = game.moves.length;
  if (!Array.isArray(evals) || evals.length < n) return null;
  const byPly = new Map(evals.map((row) => [row.ply, row]));
  const out = [];
  for (let ply = 0; ply <= n; ply += 1) {
    const row = byPly.get(ply);
    const final = ply === n;
    const scored = row && (row.cp != null || (row.mate != null && row.mate !== 0));
    if (scored) {
      out.push(winPercent(row.cp ?? null, row.mate ?? null, game.analysis.engineId) / 100);
    } else if (final) {
      // The finished position may carry no search (a mate on the board): the
      // result is its score.
      out.push(game.result === '1-0' ? 1 : game.result === '0-1' ? 0 : 0.5);
    } else {
      return null;
    }
  }
  return out;
}

/** The engine's preferred move at each position 0..moves - 1, or null. */
export function engineBest(game) {
  const byPly = new Map((game.analysis?.plies ?? []).map((row) => [row.ply, row]));
  return game.moves.map((_, i) => byPly.get(i)?.best ?? null);
}

/** Every single-move swing in Red's win chance, in points, largest lasting
 *  swing first. `lasting` is the part the reply did not take back: a blunder
 *  answered at once by a blunder back is two big swings that changed nothing,
 *  and it is not the move a game turned on. A swing on the move the engine
 *  itself chose is the engine disagreeing with itself (a repetition scored as a
 *  mate one ply and not the next), never a player's turning point: it is kept
 *  with `engineChoice` set and lasts nothing. */
export function swings(scores, { moves = [], best = [] } = {}) {
  const out = [];
  for (let i = 0; i + 1 < scores.length; i += 1) {
    const delta = scores[i + 1] - scores[i];
    const points = Math.abs(delta) * 100;
    const after = i + 2 < scores.length ? scores[i + 2] : scores[i + 1];
    const engineChoice = moves[i] != null && moves[i] === best[i];
    const kept = engineChoice
      ? 0
      : Math.max(0, Math.min(Math.abs(delta), Math.sign(delta) * (after - scores[i])));
    out.push({ ply: i + 1, points, lasting: kept * 100, engineChoice });
  }
  return out.sort((a, b) => b.lasting - a.lasting || b.points - a.points || a.ply - b.ply);
}

/** Plies whose score the engine's own next move contradicts by a turning
 *  point's worth: the mark on the move before them is suspect. */
export function suspectScores(scores, opts) {
  return swings(scores, opts)
    .filter((s) => s.engineChoice && s.points >= TURNING_POINT_POINTS)
    .map((s) => s.ply - 1)
    .sort((a, b) => a - b);
}

/** What a game scores and why. `analysed: false` games are left out of the ranking. */
export function scoreGame(game) {
  const scores = redScores(game);
  if (!scores) return { game, analysed: false };
  const top = swings(scores, { moves: moveTokens(game), best: engineBest(game) })[0] ?? {
    ply: 0,
    points: 0,
    lasting: 0,
  };
  const decisive = game.result === '1-0' || game.result === '0-1' ? DECISIVE_BONUS : 0;
  const length =
    Math.min(game.moves.length, LENGTH_FULL_PLIES) / (LENGTH_FULL_PLIES / LENGTH_BONUS_MAX);
  const level = LEVEL_BONUS[game.level] ?? 0;
  const titles = ['red', 'black'].reduce(
    (sum, side) => sum + (TITLE_BONUS[game[side]?.title?.trim()] ?? 0),
    0,
  );
  const standing = level + titles;
  const total = top.lasting + decisive + length + standing;
  return {
    game,
    analysed: true,
    scores,
    maxSwing: top.lasting,
    swingPly: top.ply,
    decisive,
    length,
    standing,
    total,
  };
}

/** The week's games ranked, best first; unanalysed games are returned apart. */
export function rankCandidates(games) {
  const scored = games.map(scoreGame);
  const ranked = scored
    .filter((s) => s.analysed)
    .sort(
      (a, b) => b.total - a.total || b.maxSwing - a.maxSwing || a.game.id.localeCompare(b.game.id),
    );
  const skipped = scored.filter((s) => !s.analysed).map((s) => s.game);
  return { ranked, skipped };
}

/** The players of a game the match-fixing rulings banned
 *  (apps/web/src/players/sanctions.ts), with their penalty. Game of the Week is
 *  an endorsement surface, like the video shelf: it never features a player
 *  banned for any term, served or not. A public reprimand is not a ban, so those
 *  players stay eligible, as they are in the site's articles. Decided
 *  2026-12-16. The register is a snapshot of the rulings, so a pick still gets a
 *  fresh search on both names before it goes out. */
export function bannedPlayers(game) {
  return [game.red, game.black]
    .map((p) => p?.name?.trim())
    .filter((name) => name && isBanned(sanctionFor(name)))
    .map((name) => ({ name, penalty: sanctionFor(name).penalty }));
}

/** What a week yields: the ranking, the skipped games, the games left out for a
 *  banned player, and the message that ends the run cleanly when there is
 *  nothing to pick (null when there is). */
export function weekOutcome(games) {
  if (games.length === 0) {
    return {
      ranked: [],
      skipped: [],
      excluded: [],
      message: 'no finished relayed game this week: nothing to pick',
    };
  }
  const excluded = [];
  const eligible = [];
  for (const game of games) {
    const players = bannedPlayers(game);
    if (players.length) excluded.push({ game, players });
    else eligible.push(game);
  }
  const { ranked, skipped } = rankCandidates(eligible);
  let message = null;
  if (!ranked.length) {
    message = eligible.length
      ? 'no finished game this week has its analysis yet: nothing to pick'
      : 'every finished game this week has a banned player: nothing to pick';
  }
  return { ranked, skipped, excluded, message };
}

// ── Names ────────────────────────────────────────────────────────────────────

const ROUND = /^Round (\d+)$/;

function englishName(entity) {
  return entity?.nameEn?.trim() || entity?.name?.trim() || '?';
}

/** A player as the locale reads them, the way the broadcast pages do. */
export function playerName(player, locale) {
  if (locale === 'en') return englishName(player);
  return personNameForLocale(
    {
      name: player.name,
      nameOwn: player.nameOwn ?? personOwnScriptName(player.name, player.federation),
    },
    locale,
  );
}

/** An event as the locale reads it: English, or the source's own name. */
export function eventName(tour, locale) {
  return locale === 'en' ? englishName(tour) : tour.name?.trim() || englishName(tour);
}

/** The title in en, zh-Hans and zh-Hant. */
export function titles(game, n) {
  const round = ROUND.exec(game.round.name.trim());
  const r = round?.[1];
  const red = (l) => playerName(game.red, l);
  const black = (l) => playerName(game.black, l);
  const event = (l) => eventName(game.tour, l);
  return {
    en: `Game of the Week #${n}: ${red('en')} vs ${black('en')}, ${event('en')} ${r ? `round ${r}` : game.round.name.trim()}`,
    'zh-Hans': `每周名局 #${n}：${red('zh-Hans')} 对 ${black('zh-Hans')}，${event('zh-Hans')} ${r ? `第${r}轮` : game.round.name.trim()}`,
    'zh-Hant': `每週名局 #${n}：${red('zh-Hant')} 對 ${black('zh-Hant')}，${event('zh-Hant')} ${r ? `第${r}輪` : game.round.name.trim()}`,
  };
}

// ── The plan ─────────────────────────────────────────────────────────────────

const pct = (score) => `${Math.round(score * 100)}%`;

function squares(token) {
  const m = /^([a-i](?:10|[1-9]))([a-i](?:10|[1-9]))$/.exec(token);
  return m ? { from: m[1], to: m[2] } : null;
}

/** Apply a token; null when the kernel refuses it (apply returns the same state). */
function play(state, token) {
  const move = squares(token);
  if (!move) return null;
  const next = applyXiangqiRecordMove(state, move);
  return next === state ? null : next;
}

/** A move in words, read off the position it is played from. */
export function said(state, token) {
  const move = squares(token);
  const piece = move && state.board[move.from];
  if (!piece) return token;
  const target = state.board[move.to];
  return `the ${piece.role} from ${move.from} ${target ? 'taking on' : 'to'} ${move.to}`;
}

function sideName(game, mover) {
  return `${mover === 'red' ? 'Red' : 'Black'} (${playerName(game[mover], 'en')})`;
}

function resultLine(result) {
  if (result === '1-0') return 'Red won.';
  if (result === '0-1') return 'Black won.';
  return 'The game was drawn.';
}

/** The study:edit plan for the chosen game, plus what went into it. */
export function buildPlan(candidate, n) {
  const { game, scores } = candidate;
  const engine = game.analysis;
  const tokens = moveTokens(game);
  const root = createInitialXiangqiState('game-of-the-week');
  const states = [root];
  tokens.forEach((token, i) => {
    const next = play(states[i], token);
    if (!next) throw new Error(`game ${game.id}: move ${i + 1} ${token} is refused by the kernel`);
    states.push(next);
  });
  const byPly = new Map(engine.plies.map((row) => [row.ply, row]));
  const best = tokens.map((_, i) => byPly.get(i)?.best ?? null);
  // A score the engine's own next move contradicts (a repetition scored as a
  // mate) would mark the move before it; that move is graded on the position
  // after the engine's reply instead, the next score the engine stands by.
  const suspects = suspectScores(scores, { moves: tokens, best });
  const moveScore = tokens.map((_, i) =>
    suspects.includes(i + 1) && i + 2 < scores.length ? scores[i + 2] : null,
  );
  const input = {
    rootFen: standardXiangqiFen(root),
    moves: tokens,
    redScore: scores,
    best,
    moveScore,
  };

  // The engine's line beside each move it marks, cut at the first move the
  // kernel refuses.
  const trimmed = [];
  const sidelines = [];
  for (const mark of judgedMoves(input)) {
    const at = mark.ply - 1;
    const pv = (byPly.get(at)?.pv ?? (mark.best ? [mark.best] : [])).slice(0, SIDELINE_PLIES);
    const line = [];
    let state = states[at];
    for (const token of pv) {
      const next = play(state, token);
      if (!next) break;
      line.push(token);
      state = next;
    }
    if (line.length < pv.length) trimmed.push({ ply: mark.ply, kept: line.length, of: pv.length });
    if (!line.length || line[0] === mark.uci) continue;
    sidelines.push({
      ply: at,
      moves: line,
      redScoreEnd: scores[at],
    });
  }

  const turning = swings(scores, { moves: tokens, best })
    .filter((s) => s.lasting >= TURNING_POINT_POINTS)
    .slice(0, TURNING_POINTS_SHOWN);
  // Only the turning points get words. Every other marked move speaks through
  // its glyph and the engine line beside it; a sentence on each was noise.
  const comments = {};
  turning.forEach((s, i) => {
    const mover = s.ply % 2 === 1 ? 'red' : 'black';
    const forMover = (red) => (mover === 'red' ? red : 1 - red);
    comments[s.ply] =
      `${i === 0 ? 'Turning point' : 'Another turning point'}: ${sideName(game, mover)} goes from ` +
      `${pct(forMover(scores[s.ply - 1]))} to ${pct(forMover(scores[s.ply]))}.`;
  });

  const title = titles(game, n);
  const date =
    game.playedOn ?? (game.round.startsAt ? game.round.startsAt.slice(0, 10) : undefined);
  const tree = annotateFromEngine({
    ...input,
    sidelines,
    comments,
    intro:
      `${playerName(game.red, 'en')} has Red, ${playerName(game.black, 'en')} Black, at the ` +
      `${eventName(game.tour, 'en')}${date ? ` on ${date}` : ''}. ${resultLine(game.result)} ` +
      `Comments give each side's chance of winning by Pikafish's count (a draw counts half, depth ${engine.depth}). ` +
      'A move that costs the mover 5 points is marked ?!, 10 points ?, and 15 points ??, ' +
      "with Pikafish's own line beside it.",
  });
  // A broadcast game starts from the standard position, and a tree that spells
  // that position out reads as a set-up one: study:analyse skips those, so the
  // chapter would get no advantage chart. Leave it out, as hand-made chapters do.
  delete tree.rootFen;

  const description = {
    en:
      `${playerName(game.red, 'en')} against ${playerName(game.black, 'en')}, ` +
      `${eventName(game.tour, 'en')}. Every mistake is marked by Pikafish's count, ` +
      'with its line beside the move and the turning points explained.',
    'zh-Hans':
      `${playerName(game.red, 'zh-Hans')} 对 ${playerName(game.black, 'zh-Hans')}，${eventName(game.tour, 'zh-Hans')}。` +
      '按皮卡鱼的评估标出每一步失误，在该着旁给出它的变化，并解说转折点。',
    'zh-Hant':
      `${playerName(game.red, 'zh-Hant')} 對 ${playerName(game.black, 'zh-Hant')}，${eventName(game.tour, 'zh-Hant')}。` +
      '按皮卡魚的評估標出每一步失誤，在該著旁給出它的變化，並解說轉折點。',
  };

  const plan = {
    create: {
      owner: 'mistboard',
      name: title.en,
      description: description.en,
      visibility: 'public',
      chapter: {
        name: `${playerName(game.red, 'en')} vs ${playerName(game.black, 'en')}`,
        variant: 'xiangqi',
        tree,
        orientation: 'red',
        tags: {
          red: playerName(game.red, 'en'),
          black: playerName(game.black, 'en'),
          result: game.result,
          event: eventName(game.tour, 'en'),
          round: game.round.name.trim(),
          ...(date ? { date } : {}),
          ...(game.sourceUrl ? { site: game.sourceUrl } : {}),
        },
        i18n: {
          'zh-Hans': {
            name: `${playerName(game.red, 'zh-Hans')} 对 ${playerName(game.black, 'zh-Hans')}`,
          },
          'zh-Hant': {
            name: `${playerName(game.red, 'zh-Hant')} 對 ${playerName(game.black, 'zh-Hant')}`,
          },
        },
      },
    },
    ops: [
      {
        op: 'study',
        i18n: {
          'zh-Hans': { name: title['zh-Hans'], description: description['zh-Hans'] },
          'zh-Hant': { name: title['zh-Hant'], description: description['zh-Hant'] },
        },
      },
    ],
  };
  return {
    plan,
    title,
    summary: {
      plies: tokens.length,
      marked: judgedMoves(input).length,
      firstMarkedPly: judgedMoves(input)[0]?.ply ?? null,
      sidelines: sidelines.length,
      turningPoints: turning.map((s) => ({ ply: s.ply, points: Math.round(s.lasting) })),
      trimmed,
      suspects,
    },
    states,
  };
}

// ── The News entry ───────────────────────────────────────────────────────────

/** The announcements.ts entry and its zh dictionary lines, as text to paste. */
export function newsEntry(candidate, n, { date, studyId }) {
  const { game, scores } = candidate;
  const states = [createInitialXiangqiState('game-of-the-week')];
  const tokens = moveTokens(game);
  for (const token of tokens) states.push(play(states.at(-1), token) ?? states.at(-1));
  const turn = swings(scores, { moves: tokens, best: engineBest(game) })[0];
  const mover = turn.ply % 2 === 1 ? 'red' : 'black';
  const forMover = (red) => (mover === 'red' ? red : 1 - red);
  const moveNo = Math.ceil(turn.ply / 2);
  const t = titles(game, n);
  const headline = `Game of the Week #${n}: ${playerName(game.red, 'en')} vs ${playerName(game.black, 'en')}.`;
  const body =
    `From the ${eventName(game.tour, 'en')}. The game turned on move ${moveNo}, when ` +
    `${playerName(game[mover], 'en')} played ${said(states[turn.ply - 1], tokens[turn.ply - 1])} ` +
    `and went from ${pct(forMover(scores[turn.ply - 1]))} to ${pct(forMover(scores[turn.ply]))} ` +
    "by Pikafish's count. The study marks the mistakes and shows the engine's line beside each one.";
  const zh = (l) => ({
    headline: `${l === 'zh-Hans' ? '每周名局' : '每週名局'} #${n}：${playerName(game.red, l)} ${l === 'zh-Hans' ? '对' : '對'} ${playerName(game.black, l)}。`,
    body:
      l === 'zh-Hans'
        ? `选自${eventName(game.tour, l)}。第${moveNo}回合是转折点：按皮卡鱼的评估，${playerName(game[mover], l)}这步棋后胜率从${pct(forMover(scores[turn.ply - 1]))}降到${pct(forMover(scores[turn.ply]))}。研习标出了失误，并在每一步旁边给出引擎的变化。`
        : `選自${eventName(game.tour, l)}。第${moveNo}回合是轉折點：按皮卡魚的評估，${playerName(game[mover], l)}這步棋後勝率從${pct(forMover(scores[turn.ply - 1]))}降到${pct(forMover(scores[turn.ply]))}。研習標出了失誤，並在每一步旁邊給出引擎的變化。`,
    cta: l === 'zh-Hans' ? '打开研习' : '打開研習',
  });
  const entry = {
    date,
    kind: 'update',
    headline,
    body,
    href: `/study/${studyId ?? '<study id>'}`,
    cta: 'Open the study',
  };
  const q = (s) => `'${s.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
  const dict = (l) =>
    [
      `  ${q(headline)}: ${q(zh(l).headline)},`,
      `  ${q(body)}:\n    ${q(zh(l).body)},`,
      "  // 'Open the study' is shared by every study entry; add it once.",
      `  'Open the study': ${q(zh(l).cta)},`,
    ].join('\n');
  const text = [
    '// apps/web/src/announcements.ts (newest first)',
    '  {',
    ...Object.entries(entry).map(([k, v]) => `    ${k}: ${q(v)},`),
    '  },',
    '',
    '// apps/web/src/announcement-i18n.ts, ZH_HANS',
    dict('zh-Hans'),
    '',
    '// apps/web/src/announcement-i18n.ts, ZH_HANT',
    dict('zh-Hant'),
  ].join('\n');
  return { entry, zh: { 'zh-Hans': zh('zh-Hans'), 'zh-Hant': zh('zh-Hant') }, title: t, text };
}
