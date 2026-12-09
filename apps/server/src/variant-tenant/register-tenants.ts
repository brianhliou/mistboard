/**
 * The single side-effect import that populates the VariantTenant registry.
 * index.ts (and any test that exercises registry-backed dispatch) imports
 * this module; each *-registration.ts file registers its tenant at module
 * load. Adding a variant = adding its registration import here.
 */

import '../banqi-registration.js';
import '../chinese-checkers-registration.js';
import '../crazyhouse-xiangqi-registration.js';
import '../dark-chess-registration.js';
import '../dark-xiangqi-registration.js';
import '../atomic-xiangqi-registration.js';
import '../duck-xiangqi-registration.js';
import '../ffq-banqi-registration.js';
import '../fortress-xiangqi-registration.js';
import '../gomoku-registration.js';
import '../go-registration.js';
import '../jieqi-registration.js';
import '../jungle-flip-registration.js';
import '../jungle-registration.js';
import '../mahjong-registration.js';
import '../three-kingdoms-banqi-registration.js';
import '../xiangqi-registration.js';
import '../xiangqi-mahjong-registration.js';
