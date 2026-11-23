import { type GoBoardView, renderGoBoardSvg } from '@mistboard/board-render';
import { type GoState, parseGoPoint, parseGoPosition, playGoMove, scoreGo } from '@mistboard/game';

// Diagrams for the admin-only Go rules page (#1231). Every position is parsed
// and played through the kernel, so a figure cannot show a board the room
// would refuse; go-rules-article.test.ts pins what each one demonstrates.

export function goRulesPosition(text: string): GoState {
  const parsed = parseGoPosition(text);
  if (!parsed.ok) throw new Error(`Go rules diagram: ${parsed.error}`);
  return parsed.state;
}

export function goRulesPoint(name: string): number {
  const point = parseGoPoint(name, 9);
  if (point === null) throw new Error(`Go rules diagram: no point ${name}`);
  return point;
}

export function goRulesPlay(state: GoState, name: string): GoState {
  const played = playGoMove(state, { type: 'place', point: goRulesPoint(name) });
  if (!played.ok) throw new Error(`Go rules diagram: ${name} is ${played.reason}`);
  return played.state;
}

/** White's pair E5-E6 has one liberty, E4; Black to move. */
export const GO_RULES_CAPTURE_BEFORE = '9/9/4B4/3BWB3/3BWB3/9/9/9/9 b 0 0,0 7.5';
/** Black's F5 has one liberty, E5; White to move and take it. */
export const GO_RULES_KO_BEFORE = '9/9/9/4BW3/3B1BW2/4BW3/9/9/9 w 0 0,0 7.5';
/** A black corner group whose only liberties are its eyes at A1 and C1. */
export const GO_RULES_TWO_EYES = '9/9/9/9/9/9/WWWWW4/BBBBW4/1B1BW4 w 0 0,0 7.5';
/** Play is over: walls split the board and White's B3 is dead. */
export const GO_RULES_SCORED = '3BW4/3BW4/3BW4/3BWW3/3BBW3/4BW3/1W2BW3/4BW3/4BW3 b 0 0,0 7.5';
export const GO_RULES_SCORED_DEAD = ['B3'] as const;

export function goRulesKoAfterCapture(): GoState {
  return goRulesPlay(goRulesPosition(GO_RULES_KO_BEFORE), 'E5');
}

export function goRulesScore() {
  const scored = scoreGo(goRulesPosition(GO_RULES_SCORED), GO_RULES_SCORED_DEAD.map(goRulesPoint));
  if (!scored.ok) throw new Error(`Go rules diagram: score failed at ${scored.point}`);
  return scored.score;
}

function figure(state: GoState, label: string, extra: Partial<GoBoardView> = {}): string {
  const view: GoBoardView = { size: state.size, board: state.board, ...extra };
  return renderGoBoardSvg(view, { label })
    .replace(
      '<svg class="go-board',
      '<svg style="width:min(100%,420px);margin:0 auto" class="go-board',
    )
    .replace(/(<svg[^>]*>)/, `$1<title>${label}</title>`);
}

export const GO_CAPTURE_BEFORE_SVG = () =>
  figure(goRulesPosition(GO_RULES_CAPTURE_BEFORE), 'Go board: Black is about to play E4', {
    ghost: { point: goRulesPoint('E4'), color: 'black' },
  });

export const GO_CAPTURE_AFTER_SVG = () =>
  figure(
    goRulesPlay(goRulesPosition(GO_RULES_CAPTURE_BEFORE), 'E4'),
    'Go board: after Black E4 captures two stones',
    { lastMove: goRulesPoint('E4') },
  );

export const GO_KO_SVG = () =>
  figure(goRulesKoAfterCapture(), 'Go board: a ko, where Black may not retake at F5 at once', {
    lastMove: goRulesPoint('E5'),
    forbidden: { point: goRulesPoint('F5'), reason: 'ko' },
  });

export const GO_TWO_EYES_SVG = () =>
  figure(goRulesPosition(GO_RULES_TWO_EYES), 'Go board: a black group with two eyes, A1 and C1');

export const GO_SCORED_SVG = () => {
  const score = goRulesScore();
  return figure(goRulesPosition(GO_RULES_SCORED), 'Go board: a finished game, counted', {
    scoring: { dead: score.dead, ownership: score.ownership },
  });
};
