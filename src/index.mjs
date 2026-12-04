
/**
 * Ridulian (ridulian-pdf) — Modular ESM source entry point.
 */
export { renderPDF, compilePDF, compilePDFAsync } from './writer/compile.mjs';
export { captureDOM } from './capture/dom.mjs';
export { resolveFonts } from './fonts/resolve.mjs';
export { decodeFont, createWOFF2Decoder } from './fonts/decode.mjs';
export { subsetTrueType } from './fonts/subset.mjs';
export { shapeIR, createHarfBuzzShaper } from './shaping/harfbuzz.mjs';
export { indexPageOperations } from './layout/pagination.mjs';
