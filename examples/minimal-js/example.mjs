/**
 * Minimal JavaScript ESM usage example for Ridulian (`ridulian-pdf`).
 * Run `node examples/minimal-js/example.mjs` to exercise low-level IR compilation in Node,
 * or import `renderPDF` in a browser module to capture and export a live DOM element.
 */
import assert from 'node:assert/strict';
import { compilePDF, compilePDFAsync, indexPageOperations } from '../../ridulian.mjs';

// 1. Browser usage (when running in a Window with a rendered DOM element):
export async function exportArticleInBrowser(articleElement) {
  const { renderPDF } = await import('../../ridulian.mjs');
  const result = await renderPDF({
    source: articleElement,
    page: { format: 'A4', margin: 24 },
    scale: 'fit',
    tagged: true,
    language: 'en-US',
    metadata: { title: 'Operations Summary', author: 'Ridulian Example' }
  });
  result.download('operations-summary.pdf');
  return result;
}

// 2. Direct IR compilation check (runs in both Browser and Node.js):
const ir = {
  width: 500,
  height: 300,
  ops: [
    { type: 'fill', x: 0, y: 0, w: 500, h: 300, color: [1, 1, 1, 1], radius: 0, clips: [] },
    {
      type: 'text',
      x: 32,
      y: 40,
      w: 220,
      h: 24,
      baseline: 58,
      size: 20,
      value: 'Minimal JS Example',
      font: 'Helvetica-Bold',
      color: [0.09, 0.24, 0.34, 1],
      clips: []
    }
  ],
  warnings: []
};

const slices = [[0, 300]];
const buckets = indexPageOperations(ir.ops, slices);
assert.equal(buckets[0].length, 2);

const syncPdf = compilePDF(ir, { standard: 'PDF-1.7', metadata: { title: 'JS Example' } });
const asyncPdf = await compilePDFAsync(ir, { standard: 'PDF-2.0', compress: true });
assert.equal(syncPdf.pages, 1);
assert.equal(asyncPdf.standard, 'PDF-2.0');
assert.ok(asyncPdf.bytes.byteLength > 200);
console.log(`Minimal JS example OK: ${syncPdf.bytes.byteLength}B sync, ${asyncPdf.bytes.byteLength}B compressed`);
