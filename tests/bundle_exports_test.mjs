import test from 'node:test';
import assert from 'node:assert/strict';
import * as srcMod from '../src/index.mjs';
import * as builtMod from '../ridulian.mjs';

const EXPECTED_PUBLIC_EXPORTS = [
  'captureDOM',
  'compilePDF',
  'compilePDFAsync',
  'createHarfBuzzShaper',
  'createWOFF2Decoder',
  'decodeFont',
  'indexPageOperations',
  'renderPDF',
  'resolveFonts',
  'shapeIR',
  'subsetTrueType'
];

test('Built single-file ridulian.mjs exports match src/index.mjs exactly', () => {
  const srcKeys = Object.keys(srcMod).sort();
  const builtKeys = Object.keys(builtMod).sort();
  assert.deepEqual(srcKeys, EXPECTED_PUBLIC_EXPORTS);
  assert.deepEqual(builtKeys, srcKeys);
  for (const key of EXPECTED_PUBLIC_EXPORTS) {
    assert.equal(typeof srcMod[key], 'function', `src.${key} must be a function`);
    assert.equal(typeof builtMod[key], 'function', `built.${key} must be a function`);
  }
});

test('src/index.mjs and built ridulian.mjs compile byte-for-byte identical PDFs', () => {
  const ir = {
    width: 320,
    height: 180,
    ops: [
      { type: 'fill', x: 0, y: 0, w: 320, h: 180, color: [1, 1, 1, 1], opacity: 1, radius: 0, clips: [] },
      { type: 'text', x: 24, y: 30, w: 120, h: 18, baseline: 44, size: 16, value: 'Parity Check', font: 'Helvetica', color: [0.1, 0.2, 0.3, 1], opacity: 1, clips: [] }
    ],
    warnings: []
  };
  const opts = {
    documentId: '00112233445566778899aabbccddeeff',
    metadata: { title: 'Parity', created: '2026-12-03T00:00:00Z' }
  };
  const a = srcMod.compilePDF(ir, opts);
  const b = builtMod.compilePDF(ir, opts);
  assert.deepEqual(a.bytes, b.bytes);
});
