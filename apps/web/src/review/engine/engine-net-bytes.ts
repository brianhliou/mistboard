// Download sizes of the nets the browser engines load, for the engine panel
// header ("Pikafish · NNUE 11 MB"). Each equals the `bytes` field of the pin in
// public/engine/<engine>/net.json; engine-net-bytes.test.ts fails when a pin
// moves and its constant does not.

/** Pikafish's CC0 xiangqi net (public/engine/pikafish/net.json). */
export const PIKAFISH_NNUE_BYTES = 11_261_932;
/** AB-JChess's jieqi net (public/engine/ab-jchess/net.json). */
export const ABJCHESS_NNUE_BYTES = 580_156;
/** Rapfi's packed data file, which holds its nets (public/engine/rapfi/net.json). */
export const RAPFI_DATA_BYTES = 40_382_079;
/** KataGo's b10c128 Go net, converted to its binary model format
 *  (public/engine/katago/net.json). */
export const KATAGO_NET_BYTES = 12_003_213;
/** The file the worker writes the net to and KataGo loads; its `.bin` suffix
 *  is what makes KataGo read it as an uncompressed binary model. */
export const KATAGO_NET_FILE = 'kata1-b10c128-s1141046784-d204142634.bin';
