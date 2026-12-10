// Jungle-family appearance resolution, split from theme.ts so the renderers can
// read the current look without importing the whole theme module.
//
// PIECES have a setting (2026-12-03): the gear's Pieces panel has a Jungle
// heading with Dobutsu and Character (jungle-piece-set.ts holds the stored
// pick). The BOARD axis still has no picker; its query hook is how the
// alternatives get compared.
//
//   ?jungleBoard=illustrated|bare
//   ?junglePieces=animals|characters   (a preview; wins over the stored pick)
//
// Mirrors the existing `?xqPieces=` preview hook.

import {
  type JunglePieceSet,
  readStoredJunglePieceSet,
  readStoredJungleRankNumbers,
} from './jungle-piece-set.js';
import {
  DEFAULT_JUNGLE_BOARD_SKIN,
  isJungleBoardSkin,
  isJunglePieceSkin,
  type JungleBoardSkin,
  type JunglePieceSkin,
} from './jungle-skins.js';

const SKIN_FOR_SET: Record<JunglePieceSet, JunglePieceSkin> = {
  dobutsu: 'animals',
  character: 'characters',
};

export function junglePieceSkinForSet(set: JunglePieceSet): JunglePieceSkin {
  return SKIN_FOR_SET[set];
}

function queryParam(name: string): string | null {
  try {
    return new URLSearchParams(window.location.search).get(name);
  } catch {
    return null;
  }
}

export function currentJungleBoardSkin(): JungleBoardSkin {
  const value = queryParam('jungleBoard');
  return isJungleBoardSkin(value) ? value : DEFAULT_JUNGLE_BOARD_SKIN;
}

export function currentJunglePieceSkin(): JunglePieceSkin {
  const value = queryParam('junglePieces');
  if (isJunglePieceSkin(value)) return value;
  return SKIN_FOR_SET[readStoredJunglePieceSet()];
}

export function currentJungleRankNumbers(): boolean {
  const value = queryParam('jungleRanks');
  if (value === 'on' || value === 'true' || value === '1') return true;
  if (value === 'off' || value === 'false' || value === '0') return false;
  return readStoredJungleRankNumbers();
}
