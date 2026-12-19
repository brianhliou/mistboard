import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ABJCHESS_NNUE_BYTES,
  KATAGO_NET_BYTES,
  KATAGO_NET_FILE,
  PIKAFISH_NNUE_BYTES,
  RAPFI_DATA_BYTES,
} from './engine-net-bytes.js';

const engineDir = resolve(import.meta.dirname, '../../../public/engine');
const pinBytes = (engine: string): number =>
  JSON.parse(readFileSync(resolve(engineDir, engine, 'net.json'), 'utf8')).bytes;

// The panel header prints these sizes, so a net pin that moves without its
// constant would show the old size.
describe('engine net sizes match their pins', () => {
  it.each([
    ['pikafish', PIKAFISH_NNUE_BYTES],
    ['ab-jchess', ABJCHESS_NNUE_BYTES],
    ['rapfi', RAPFI_DATA_BYTES],
    ['katago', KATAGO_NET_BYTES],
  ])('%s', (engine, bytes) => {
    expect(bytes).toBe(pinBytes(engine));
  });

  it('names the KataGo net file its pin installs', () => {
    const pin = JSON.parse(readFileSync(resolve(engineDir, 'katago', 'net.json'), 'utf8'));
    expect(KATAGO_NET_FILE).toBe(pin.file);
  });

  it('catches a constant that drifts from its pin', () => {
    // Planted drift: the check above must not pass a size one byte off.
    expect(PIKAFISH_NNUE_BYTES + 1).not.toBe(pinBytes('pikafish'));
  });
});
