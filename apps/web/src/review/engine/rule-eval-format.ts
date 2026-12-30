// Words for an engine "mate" that is a rule verdict (PlyEval.rule), not a checkmate.
// Kept apart from eval-format.ts, which Node-run scripts import and must not pull in
// the i18n catalog (it reads import.meta.env, which only Vite defines).

import type { XiangqiRuleVerdict } from '@mistboard/game';
import { t } from '../../i18n/catalog.js';

/** The narrow form for the move-list eval column, chart readout and phone readout,
 *  in place of "#1". */
export function formatRuleEvalShort(rule: XiangqiRuleVerdict | undefined): string {
  return t(rule === 'perpetual-chase' ? 'engine.chaseRuleShort' : 'engine.ruleShort');
}

/** The full sentence behind the short form (its tooltip). `mate` is Red's POV, as on
 *  every PlyEval: positive means the rule wins for Red. */
export function formatRuleEvalTitle(
  mate: number | null,
  rule: XiangqiRuleVerdict | undefined,
): string {
  const blackWins = mate != null && mate < 0;
  if (rule === 'perpetual-chase')
    return t(blackWins ? 'engine.chaseRuleBlackWins' : 'engine.chaseRuleRedWins');
  return t(blackWins ? 'engine.ruleBlackWins' : 'engine.ruleRedWins');
}

/** The note on a record's move that walks into the rule loss, which goes ungraded
 *  because the source event did not apply the rule. */
export function ruleRecordNote(): string {
  return t('engine.ruleRecordNote');
}

/** The same note on a game played here, where the repetition loses only when the side at
 *  fault makes it on its own move. */
export function ruleOwnMoveNote(rule: XiangqiRuleVerdict | undefined): string {
  return t(rule === 'perpetual-chase' ? 'engine.chaseRuleOwnMoveNote' : 'engine.ruleOwnMoveNote');
}
