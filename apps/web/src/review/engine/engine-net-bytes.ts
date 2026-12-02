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
