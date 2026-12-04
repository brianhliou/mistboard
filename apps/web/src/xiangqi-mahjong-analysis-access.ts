// Xiangqi Mahjong's analysis board (#1300) is admin-only although the game is
// launched: the route and the analysis picker ask this, and a non-admin or
// logged-out visitor gets the unlaunched-variant page. The board reads no game
// and no wall (it deals its own hand), so there is no server check to mirror.
import { isLikelyAdmin } from './signed-in-state.js';

export const xmjAnalysisOffered = (): boolean => isLikelyAdmin();
