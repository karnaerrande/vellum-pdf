import test from 'node:test';
import assert from 'node:assert/strict';
import { compilePDF, compilePDFAsync } from '../ridulian.mjs';

const dec = new TextDecoder('latin1');

function makeMultiPageIR() {
  const ops = [];
  for (let i = 0; i < 3; i++) {
    ops.push({
      type: 'text',
      x: 24,
      y: i * 400 + 20,
      w: 180,
      h: 18,
      baseline: i * 400 + 34,
      size: 14,
      value: `Section ${i + 1}`,
      font: 'Helvetica',
      color: [0.1, 0.2, 0.3, 1],
      opacity: 1,
      clips: []
    });
  }
  return { width: 400, height: 1000, ops, warnings: [] };
}

test('Opt-in running headers and footers interpolate {page}/{pages}, respect skipFirstPage, and leave defaults unchanged', async () => {
  const ir = makeMultiPageIR();
  const baseOpts = {
    page: { format: [360, 320], margin: 24 },
    scale: 'native',
    documentId: '00112233445566778899aabbccddeeff',
    metadata: { title: 'Running Bands', created: '2026-12-03T00:00:00Z' }
  };

  // Default behavior: no running header/footer emitted
  const defaultRes = compilePDF(ir, baseOpts);
  assert.equal(defaultRes.pages, 3);
  const defaultRaw = dec.decode(defaultRes.bytes);
  assert.doesNotMatch(defaultRaw, /\/Subtype \/Header/);
  assert.doesNotMatch(defaultRaw, /\/Subtype \/Footer/);

  // With opt-in header & footer
  const withBands = compilePDF(ir, {
    ...baseOpts,
    header: { text: 'Confidential Report', align: 'right', fontSize: 8, color: '#236d82', skipFirstPage: true },
    footer: 'Page {page} of {pages}'
  });
  assert.equal(withBands.pages, 3);
  const raw = dec.decode(withBands.bytes);

  const hexStr = s => Array.from(s, c => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
  // Footer appears on all 3 pages with interpolated tokens
  assert.ok(raw.includes(`<${hexStr('Page 1 of 3')}>`), 'Missing footer Page 1 of 3');
  assert.ok(raw.includes(`<${hexStr('Page 2 of 3')}>`), 'Missing footer Page 2 of 3');
  assert.ok(raw.includes(`<${hexStr('Page 3 of 3')}>`), 'Missing footer Page 3 of 3');

  // Header skipped on page 1, present on pages 2 and 3 (2 occurrences)
  const headerToken = `<${hexStr('Confidential Report')}>`;
  const headerMatches = raw.split(headerToken).length - 1;
  assert.equal(headerMatches, 2, 'skipFirstPage: true should emit header only on pages 2 and 3');

  // Async compressed mode works cleanly
  const asyncRes = await compilePDFAsync(ir, {
    ...baseOpts,
    compress: true,
    footer: { text: 'Page {page} / {pages}', align: 'left', color: [0.2, 0.3, 0.4] }
  });
  assert.equal(asyncRes.pages, 3);
  assert.ok(asyncRes.bytes.byteLength > 200);

  // Invalid align or empty text rejected cleanly
  assert.throws(() => compilePDF(ir, { ...baseOpts, footer: { text: '' } }), /non-empty/i);
  assert.throws(() => compilePDF(ir, { ...baseOpts, header: { text: 'Hi', align: 'justify' } }), /align/i);
});
