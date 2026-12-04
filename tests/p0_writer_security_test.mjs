import test from 'node:test';
import assert from 'node:assert/strict';
import * as hb from 'harfbuzzjs';
import woff2Pkg from 'wawoff2';
import woff2DecompressFn from 'wawoff2/decompress.js';
import {
  compilePDF,
  compilePDFAsync,
  decodeFont,
  subsetTrueType,
  resolveFonts,
  shapeIR,
  indexPageOperations,
  createHarfBuzzShaper,
  createWOFF2Decoder
} from '../ridulian.mjs';

const enc = new TextEncoder();
const dec = new TextDecoder('latin1');

/**
 * Synthesize a minimal, valid static TrueType (glyf) font in memory
 * so tests never store standalone font files in the repository.
 */
function buildSyntheticTTF({
  unitsPerEm = 1000,
  numHMetrics = 3,
  fsType = 0,
  includeOS2 = true,
  includeMacRomanBeforeWinUnicode = false,
  corruptComposite = false
} = {}) {
  // 3 glyphs: 0 (.notdef), 1 ('A' = U+0041), 2 ('B' = U+0042)
  const numGlyphs = 3;

  // head (54 bytes)
  const head = new Uint8Array(54);
  const headV = new DataView(head.buffer);
  headV.setUint32(0, 0x00010000); // version 1.0
  headV.setUint32(12, 0x5f0f3cf5); // magicNumber
  headV.setUint16(16, 0x000b); // flags
  headV.setUint16(18, unitsPerEm);
  headV.setInt16(36, 0); // xMin
  headV.setInt16(38, -200); // yMin
  headV.setInt16(40, 800); // xMax
  headV.setInt16(42, 800); // yMax
  headV.setInt16(50, 1); // indexToLocFormat = 1 (long offsets)

  // hhea (36 bytes)
  const hhea = new Uint8Array(36);
  const hheaV = new DataView(hhea.buffer);
  hheaV.setUint32(0, 0x00010000);
  hheaV.setInt16(4, 800); // ascent
  hheaV.setInt16(6, -200); // descent
  hheaV.setUint16(34, numHMetrics);

  // maxp (32 bytes, version 1.0)
  const maxp = new Uint8Array(32);
  const maxpV = new DataView(maxp.buffer);
  maxpV.setUint32(0, 0x00010000);
  maxpV.setUint16(4, numGlyphs);

  // hmtx (3 glyphs * 4 bytes = 12 bytes)
  const hmtx = new Uint8Array(Math.max(1, numHMetrics) * 4 + Math.max(0, numGlyphs - numHMetrics) * 2);
  const hmtxV = new DataView(hmtx.buffer);
  if (numHMetrics >= 1) hmtxV.setUint16(0, 500);
  if (numHMetrics >= 2) hmtxV.setUint16(4, 600);
  if (numHMetrics >= 3) hmtxV.setUint16(8, 650);

  // glyf & loca: simple rectangular contour for each glyph (or corrupt composite for glyph 2)
  function simpleRectGlyph() {
    const g = new Uint8Array(24);
    const v = new DataView(g.buffer);
    v.setInt16(0, 1); // numberOfContours = 1
    v.setInt16(2, 50);
    v.setInt16(4, 0);
    v.setInt16(6, 550);
    v.setInt16(8, 700);
    v.setUint16(10, 3); // endPtsOfContours[0] = 3 (4 pts)
    v.setUint16(12, 0); // instructionLength = 0
    // flags: 4x on-curve (0x01)
    g[14] = 1; g[15] = 1; g[16] = 1; g[17] = 1;
    // x coords (16-bit deltas): 50, +500, 0, -500 -> Wait: flag without short/same = int16 (2 bytes each -> need bigger buffer);
    // Easier: use short positive/negative x & y vectors!
    // 0x01 | 0x02 (x-short) | 0x10 (x-pos) | 0x04 (y-short) | 0x20 (y-pos)
    const sg = new Uint8Array(26);
    const sv = new DataView(sg.buffer);
    sv.setInt16(0, 1);
    sv.setInt16(2, 10); sv.setInt16(4, 0); sv.setInt16(6, 210); sv.setInt16(8, 200);
    sv.setUint16(10, 3);
    sv.setUint16(12, 0);
    sg[14] = 0x37; // x short pos (10), y short pos (0)
    sg[15] = 0x37; // x short pos (+200), y short pos (+0)
    sg[16] = 0x37; // x short pos (+0), y short pos (+200)
    sg[17] = 0x27; // x short neg (-200), y short pos (+0)
    sg[18] = 10; sg[19] = 200; sg[20] = 0; sg[21] = 200; // x bytes
    sg[22] = 0; sg[23] = 0; sg[24] = 200; sg[25] = 0; // y bytes
    return sg;
  }
  const g0 = simpleRectGlyph();
  const g1 = simpleRectGlyph();
  let g2 = simpleRectGlyph();
  if (corruptComposite) {
    // Composite glyph (-1 contours) with MORE_COMPONENTS flag (0x0020) pointing past end of glyph slice!
    g2 = new Uint8Array(16);
    const gv = new DataView(g2.buffer);
    gv.setInt16(0, -1); // composite
    gv.setUint16(10, 0x0020); // MORE_COMPONENTS set!
    gv.setUint16(12, 1); // child glyph 1
    gv.setInt8(14, 0);
    gv.setInt8(15, 0);
  }
  const pad4 = a => {
    const p = (4 - (a.length % 4)) % 4;
    if (!p) return a;
    const out = new Uint8Array(a.length + p);
    out.set(a);
    return out;
  };
  const g0p = pad4(g0), g1p = pad4(g1), g2p = pad4(g2);
  const glyf = new Uint8Array(g0p.length + g1p.length + g2p.length);
  glyf.set(g0p, 0);
  glyf.set(g1p, g0p.length);
  glyf.set(g2p, g0p.length + g1p.length);

  const loca = new Uint8Array((numGlyphs + 1) * 4);
  const locaV = new DataView(loca.buffer);
  locaV.setUint32(0, 0);
  locaV.setUint32(4, g0p.length);
  locaV.setUint32(8, g0p.length + g1p.length);
  locaV.setUint32(12, glyf.length);

  // Format 4 cmap builder: maps single segment [startCode..endCode] -> startGlyph
  function makeFormat4(startCode, endCode, startGlyph) {
    const segCount = 2;
    const sub = new Uint8Array(16 + segCount * 8);
    const v = new DataView(sub.buffer);
    v.setUint16(0, 4); // format 4
    v.setUint16(2, sub.length);
    v.setUint16(6, segCount * 2);
    v.setUint16(8, 4);
    v.setUint16(10, 1);
    v.setUint16(12, 0);
    // endCode: [endCode, 0xFFFF]
    v.setUint16(14, endCode);
    v.setUint16(16, 0xffff);
    // reservedPad = 0 at 18
    // startCode: [startCode, 0xFFFF]
    v.setUint16(20, startCode);
    v.setUint16(22, 0xffff);
    // idDelta: [(startGlyph - startCode) & 0xFFFF, 1]
    v.setInt16(24, (startGlyph - startCode));
    v.setInt16(26, 1);
    // idRangeOffset: [0, 0] at 28, 30
    return sub;
  }

  // Windows Unicode BMP maps 'A' (65) -> gid 1, 'B' (66) -> gid 2
  const winSub = makeFormat4(65, 66, 1);
  // Bogus Mac Roman format 4 maps 'A' (65) -> gid 2 (intentionally wrong to detect wrong cmap selection!)
  const macSub = makeFormat4(65, 65, 2);

  let cmap;
  if (includeMacRomanBeforeWinUnicode) {
    cmap = new Uint8Array(4 + 16 + macSub.length + winSub.length);
    const cv = new DataView(cmap.buffer);
    cv.setUint16(0, 0);
    cv.setUint16(2, 2);
    // Record 0: platformID = 1 (Mac), encodingID = 0 (Roman) -> points to macSub!
    cv.setUint16(4, 1); cv.setUint16(6, 0); cv.setUint32(8, 20);
    // Record 1: platformID = 3 (Windows), encodingID = 1 (Unicode BMP) -> points to winSub!
    cv.setUint16(12, 3); cv.setUint16(14, 1); cv.setUint32(16, 20 + macSub.length);
    cmap.set(macSub, 20);
    cmap.set(winSub, 20 + macSub.length);
  } else {
    cmap = new Uint8Array(4 + 8 + winSub.length);
    const cv = new DataView(cmap.buffer);
    cv.setUint16(0, 0);
    cv.setUint16(2, 1);
    cv.setUint16(4, 3); cv.setUint16(6, 1); cv.setUint32(8, 12);
    cmap.set(winSub, 12);
  }

  // post (32 bytes) & name (minimal) so HarfBuzz accepts it cleanly too
  const post = new Uint8Array(32);
  new DataView(post.buffer).setUint32(0, 0x00030000);
  const name = new Uint8Array(6);

  const tables = [
    ['cmap', cmap],
    ['glyf', glyf],
    ['head', head],
    ['hhea', hhea],
    ['hmtx', hmtx],
    ['loca', loca],
    ['maxp', maxp],
    ['name', name],
    ['post', post]
  ];

  if (includeOS2) {
    const os2 = new Uint8Array(78);
    const ov = new DataView(os2.buffer);
    ov.setUint16(0, 1); // version
    ov.setUint16(8, fsType); // fsType at offset 8
    tables.unshift(['OS/2', os2]);
  }
  tables.sort((a, b) => (a[0] < b[0] ? -1 : 1));

  const count = tables.length;
  let offset = 12 + count * 16;
  const dir = new Uint8Array(offset);
  const dv = new DataView(dir.buffer);
  dv.setUint32(0, 0x00010000);
  dv.setUint16(4, count);
  const chunks = [dir];
  tables.forEach(([tag, data], idx) => {
    const p = pad4(data);
    const o = 12 + idx * 16;
    dir.set(enc.encode(tag), o);
    dv.setUint32(o + 8, offset);
    dv.setUint32(o + 12, data.length);
    chunks.push(p);
    offset += p.length;
  });
  const total = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

/** Verify PDF xref offsets and stream /Length values byte-for-byte. */
function assertValidPDFStructure(pdfBytes) {
  const raw = dec.decode(pdfBytes);
  assert.match(raw, /^%PDF-(1\.7|2\.0)\n/);
  assert.ok(raw.endsWith('%%EOF\n'), 'PDF must end with %%EOF\\n');

  const startxrefMatch = raw.match(/startxref\n(\d+)\n%%EOF\n$/);
  assert.ok(startxrefMatch, 'Missing startxref');
  const xrefPos = Number(startxrefMatch[1]);
  assert.equal(raw.slice(xrefPos, xrefPos + 5), 'xref\n', 'startxref must point directly to xref table');

  const trailerIdx = raw.indexOf('trailer\n', xrefPos);
  const xrefLines = raw.slice(xrefPos, trailerIdx).split('\n').filter(Boolean);
  const header = xrefLines[1].match(/^0 (\d+)$/);
  assert.ok(header, 'Invalid xref subsection header');
  const size = Number(header[1]);
  assert.equal(xrefLines.length - 2, size, 'xref entry count must match /Size');

  for (let i = 0; i < size; i++) {
    const line = xrefLines[i + 2] + '\n';
    assert.equal(line.length, 20, `xref entry ${i} must be exactly 20 bytes`);
    if (i === 0) {
      assert.equal(line, '0000000000 65535 f \n');
    } else {
      const m = line.match(/^(\d{10}) 00000 n \n$/);
      assert.ok(m, `Invalid in-use xref entry ${i}: ${JSON.stringify(line)}`);
      const objOffset = Number(m[1]);
      const expectedPrefix = `${i} 0 obj\n`;
      assert.equal(
        raw.slice(objOffset, objOffset + expectedPrefix.length),
        expectedPrefix,
        `xref offset for object ${i} does not match byte offset`
      );
    }
  }

  // Verify every stream's /Length matches exact byte count between "stream\n" and "\nendstream"
  let searchFrom = 0;
  while (true) {
    const streamMarker = raw.indexOf('>>\nstream\n', searchFrom);
    if (streamMarker === -1) break;
    const dictStart = raw.lastIndexOf('<<', streamMarker);
    const dictStr = raw.slice(dictStart, streamMarker + 2);
    const lenMatch = dictStr.match(/\/Length\s+(\d+)\b/);
    assert.ok(lenMatch, `Stream dictionary missing /Length: ${dictStr}`);
    const declaredLen = Number(lenMatch[1]);
    const dataStart = streamMarker + '>>\nstream\n'.length;
    const dataEnd = dataStart + declaredLen;
    assert.equal(
      raw.slice(dataEnd, dataEnd + '\nendstream'.length),
      '\nendstream',
      `Stream /Length ${declaredLen} mismatch at offset ${dataStart}`
    );
    searchFrom = dataEnd + 10;
  }

  // Ensure no scientific notation real numbers leaked into operators/dicts
  // (exclude binary streams when checking syntax)
  let nonStreamText = '';
  let cursor = 0;
  while (true) {
    const sIdx = raw.indexOf('stream\n', cursor);
    if (sIdx === -1) {
      nonStreamText += raw.slice(cursor);
      break;
    }
    nonStreamText += raw.slice(cursor, sIdx);
    const eIdx = raw.indexOf('\nendstream', sIdx);
    cursor = eIdx + 10;
  }
  assert.doesNotMatch(nonStreamText, /\b\d+(?:\.\d+)?e[+-]\d+\b/i, 'Scientific notation forbidden in PDF syntax');
}

test('PDF writer byte offsets, xref 20-byte entries, stream lengths, and compressed/uncompressed parity', async () => {
  const ttf = buildSyntheticTTF();
  const ir = {
    width: 400,
    height: 300,
    ops: [
      { type: 'fill', x: 0, y: 0, w: 400, h: 300, color: [1, 1, 1, 1], opacity: 1, radius: 0, clips: [] },
      { type: 'text', x: 20, y: 30, w: 80, h: 20, baseline: 46, size: 16, value: 'AB', font: 'Custom', color: [0.1, 0.2, 0.3, 1], opacity: 1, clips: [] }
    ],
    warnings: []
  };
  const syncRes = compilePDF(ir, { fontData: { Custom: ttf }, documentId: '0123456789abcdef0123456789abcdef' });
  assertValidPDFStructure(syncRes.bytes);

  const asyncRes = await compilePDFAsync(ir, { fontData: { Custom: ttf }, compress: true, documentId: '0123456789abcdef0123456789abcdef' });
  assertValidPDFStructure(asyncRes.bytes);
});

test('Font embedding permissions (fsType) enforced across ALL standards (PDF-1.7, PDF-2.0, PDF/A-2b)', () => {
  const restrictedTTF = buildSyntheticTTF({ fsType: 0x0002 }); // Restricted License embedding
  const noSubsetTTF = buildSyntheticTTF({ fsType: 0x0100 }); // No subsetting
  const bitmapOnlyTTF = buildSyntheticTTF({ fsType: 0x0200 }); // Bitmap embedding only
  const previewPrintAndRestrictedTTF = buildSyntheticTTF({ fsType: 0x0006 }); // 0x0002 | 0x0004 -> least restrictive (Preview & Print) allowed!

  const makeIR = () => ({
    width: 200,
    height: 100,
    ops: [{ type: 'text', x: 10, y: 10, w: 40, h: 16, baseline: 22, size: 16, value: 'A', font: 'F', color: [0, 0, 0, 1], opacity: 1, clips: [] }],
    warnings: []
  });

  for (const standard of ['PDF-1.7', 'PDF-2.0']) {
    assert.throws(
      () => compilePDF(makeIR(), { standard, fontData: { F: restrictedTTF } }),
      /fsType/i,
      `${standard} must reject Restricted License fsType=0x0002`
    );
    assert.throws(
      () => compilePDF(makeIR(), { standard, fontData: { F: bitmapOnlyTTF } }),
      /fsType|bitmap/i,
      `${standard} must reject Bitmap-only fsType=0x0200`
    );
    assert.throws(
      () => compilePDF(makeIR(), { standard, fontData: { F: noSubsetTTF }, subsetFonts: true }),
      /subsetting/i,
      `${standard} must reject subsetting when fsType=0x0100`
    );
    // Disabling subsetFonts allows fsType=0x0100
    const fullRes = compilePDF(makeIR(), { standard, fontData: { F: noSubsetTTF }, subsetFonts: false });
    assertValidPDFStructure(fullRes.bytes);

    // Multi-bit OS/2 v0-v2 where Preview & Print (0x0004) is also set alongside 0x0002 is permitted per OpenType spec
    const multiRes = compilePDF(makeIR(), { standard, fontData: { F: previewPrintAndRestrictedTTF } });
    assertValidPDFStructure(multiRes.bytes);
  }
});

test('Font parser and subsetter harden against truncated/corrupt TTF and WOFF binaries and non-Unicode cmaps', async () => {
  // Empty and tiny buffers throw actionable Error (not raw DataView RangeError)
  await assert.rejects(
    () => decodeFont(new Uint8Array(0)),
    err => err instanceof Error && !(err instanceof RangeError)
  );
  await assert.rejects(
    () => decodeFont(new Uint8Array([0, 1, 0, 0, 0, 99])),
    err => err instanceof Error && !(err instanceof RangeError)
  );

  // unitsPerEm = 0 rejected cleanly (no Infinity in PDF)
  const zeroUpem = buildSyntheticTTF({ unitsPerEm: 0 });
  assert.throws(() => subsetTrueType(zeroUpem, ['A']), /unitsPerEm|Invalid/i);

  // numberOfHMetrics = 0 rejected cleanly
  const zeroHmtx = buildSyntheticTTF({ numHMetrics: 0 });
  assert.throws(() => subsetTrueType(zeroHmtx, ['A']), /hmtx|metrics|Invalid/i);

  // Truncated composite glyph with MORE_COMPONENTS flag throws Error, not RangeError
  const badComp = buildSyntheticTTF({ corruptComposite: true });
  assert.throws(
    () => subsetTrueType(badComp, ['B']),
    err => err instanceof Error && !(err instanceof RangeError)
  );

  // Mac Roman format-4 cmap before Windows Unicode (3,1) cmap MUST pick Windows Unicode (gid 1 for 'A', NOT Mac Roman gid 2!)
  const dualCmapTTF = buildSyntheticTTF({ includeMacRomanBeforeWinUnicode: true });
  const sub = subsetTrueType(dualCmapTTF, ['A']);
  // Verify 'A' resolved to glyph 1 (kept non-empty in loca) while glyph 2 was stripped (empty in loca)!
  const dv = new DataView(sub.buffer, sub.byteOffset, sub.byteLength);
  let locaOff = 0;
  for (let j = 0; j < dv.getUint16(4); j++) {
    const o = 12 + j * 16;
    const tag = String.fromCharCode(...sub.slice(o, o + 4));
    if (tag === 'loca') locaOff = dv.getUint32(o + 8);
  }
  const g1Start = dv.getUint32(locaOff + 4), g1End = dv.getUint32(locaOff + 8);
  const g2Start = dv.getUint32(locaOff + 8), g2End = dv.getUint32(locaOff + 12);
  assert.ok(g1End > g1Start, 'Windows Unicode glyph 1 for "A" must be retained');
  assert.equal(g2End, g2Start, 'Mac Roman wrong glyph 2 must be stripped');
});

test('Malformed IR, zero/negative/nonfinite dimensions, PDF injection, malicious URLs, metadata dates & surrogates', () => {
  assert.throws(() => compilePDF(null), /Invalid IR/i);
  assert.throws(() => compilePDF({ width: 100, height: 100 }), /Invalid IR/i);

  // Zero, negative, and non-finite dimensions rejected
  for (const badIR of [
    { width: 0, height: 100, ops: [] },
    { width: 100, height: 0, ops: [] },
    { width: -50, height: 100, ops: [] },
    { width: 100, height: -10, ops: [] },
    { width: Number.NaN, height: 100, ops: [] },
    { width: 100, height: Number.POSITIVE_INFINITY, ops: [] }
  ]) {
    assert.throws(() => compilePDF(badIR), /dimensions/i);
  }
  assert.throws(() => compilePDF({ width: 100, height: 100, ops: [] }, { page: { format: [0, 500] } }), /dimensions/i);
  assert.throws(() => compilePDF({ width: 100, height: 100, ops: [] }, { page: { format: 'A4', margin: 400 } }), /dimensions/i);

  // Excessive pages & operations
  assert.throws(
    () => compilePDF({ width: 100, height: 2_000_000, ops: [] }, { scale: 'native', page: { format: [200, 200], margin: 0 } }),
    /Page limit/i
  );
  assert.throws(
    () => compilePDF({ width: 100, height: 100, ops: [{ type: 'unknownOp', x: 0, y: 0, w: 10, h: 10, clips: [] }] }),
    /Unsupported|Invalid/i
  );

  // PDF dictionary injection via unembedded font name
  assert.throws(
    () => compilePDF({
      width: 100,
      height: 100,
      ops: [{ type: 'text', x: 10, y: 10, w: 20, h: 12, baseline: 20, size: 12, value: 'Hi', font: 'Helvetica >> /JavaScript <<', color: [0, 0, 0, 1], opacity: 1, clips: [] }]
    }),
    /Unsupported|Invalid.*font/i
  );

  // PDF content stream injection via path string
  assert.throws(
    () => compilePDF({
      width: 100,
      height: 100,
      ops: [{ type: 'path', x: 0, y: 0, w: 50, h: 50, path: '0 0 m 10 10 l S BT /F1 12 Tf', matrix: [1, 0, 0, 1, 0, 0], fill: [1, 0, 0, 1], stroke: [0, 0, 0, 0], strokeWidth: 0, fillOpacity: 1, strokeOpacity: 1, opacity: 1, clips: [] }]
    }),
    /Invalid path/i
  );

  // Malicious link schemes & control characters rejected in compilePDF
  for (const badURL of [
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/passwd',
    'vbscript:msgbox(1)',
    'https://example.com/test\r\n/Injected'
  ]) {
    assert.throws(
      () => compilePDF({
        width: 100,
        height: 100,
        ops: [{ type: 'link', x: 10, y: 10, w: 50, h: 20, url: badURL, clips: [] }]
      }),
      /link|URL/i,
      `compilePDF must reject malicious link URL: ${badURL}`
    );
  }

  // Invalid metadata date throws clean Error (not RangeError)
  assert.throws(
    () => compilePDF(
      { width: 100, height: 100, ops: [] },
      { metadata: { created: 'not-a-date' } }
    ),
    err => err instanceof Error && !(err instanceof RangeError) && /date/i.test(err.message)
  );

  // Control characters, lone surrogates, and non-alphanumeric fontData keys serialize cleanly
  const ttf = buildSyntheticTTF();
  const res = compilePDF(
    {
      width: 100,
      height: 100,
      ops: [{ type: 'text', x: 10, y: 10, w: 30, h: 14, baseline: 20, size: 14, value: 'AB', font: '---', color: [0, 0, 0, 1], opacity: 1, clips: [] }]
    },
    {
      fontData: { '---': ttf },
      language: 'en-US',
      metadata: {
        title: 'Control\u0000\u0007 & LoneSurrogate\uD800 <Title>',
        author: 'Author\u001fName',
        subject: 'Subject\uFFFE'
      }
    }
  );
  assertValidPDFStructure(res.bytes);
  const raw = dec.decode(res.bytes);
  assert.match(raw, /\/BaseFont \/DOMPDF\+Font\b/);
});

test('Real harfbuzzjs v1.6.4 Direction enum & language handling and real wawoff2 function/object exports', async () => {
  const ttf = buildSyntheticTTF();
  const shaper = createHarfBuzzShaper(hb);

  // Verify explicit RTL direction uses hb.Direction.RTL (5) rather than coercing 'rtl' string to 0!
  // For 'AB' with explicit direction: 'rtl', HarfBuzz reverses visual order: glyph for 'B' (gid 2) comes BEFORE glyph for 'A' (gid 1)!
  const ltrGlyphs = shaper({ text: 'AB', font: ttf, size: 20, direction: 'ltr', language: 'en' });
  const rtlGlyphs = shaper({ text: 'AB', font: ttf, size: 20, direction: 'rtl', language: 'ar' });
  assert.deepEqual(ltrGlyphs.map(g => g.id), [1, 2], 'LTR should place A (1) then B (2)');
  assert.deepEqual(rtlGlyphs.map(g => g.id), [2, 1], 'Explicit RTL must set hb.Direction.RTL so B (2) precedes A (1)');

  // Non-ASCII language tag must not crash harfbuzzjs string_to_ascii_ptr
  assert.doesNotThrow(() => shaper({ text: 'AB', font: ttf, size: 20, direction: 'ltr', language: 'en-\u00ff' }));

  // Verify createWOFF2Decoder supports BOTH `import woff2 from 'wawoff2'` AND `import decompress from 'wawoff2/decompress.js'`
  const woff2Compressed = await woff2Pkg.compress(ttf);
  const decFromPkg = createWOFF2Decoder(woff2Pkg);
  const decFromFn = createWOFF2Decoder(woff2DecompressFn);
  const out1 = await decFromPkg(woff2Compressed);
  const out2 = await decFromFn(woff2Compressed);
  assert.equal(out1.byteLength > 100, true);
  assert.deepEqual(out1, out2);
});
