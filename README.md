# DOM-PDF v0.9 — performance release

Changes: per-capture canvas text-metric caching and Range reuse; per-render font selection memoization; single-pass grouping of text by font; stable page-operation interval indexing. The index preserves original operation order, including operations crossing page boundaries. It uses binary search and only visits intersecting pages (O(N log P + K), where K is total page-operation memberships), instead of checking every operation on every page. It trades additional references for fewer scans. Smart page-break selection still scans operations and is not covered by this optimization. No new runtime dependencies or options.

Run `node benchmark.mjs` to compare the old page-filtering algorithm to the index on synthetic documents; five timings per case, median reported, exact equality asserted. These are not end-to-end export speedups. Four responsive regression cases, tagging, standards preflight and vector painting were rerun. Advanced font integrations were not rerun. Nested stacking contexts, transforms, transparency groups, full PDF/A and PDF/UA validation, and cross-library benchmarks remain outstanding. The following sections describe inherited functionality and historical testing.

# DOM-PDF v0.8 — semantic tagging

Opt in with `renderPDF({source, tagged:true, language:"en-US", metadata:{title:"Report"}})`. The language override is optional; by default the source or document language is used. The result exposes `tagged` and `accessibilityWarnings`. For low-level use, `captureDOM(source,{tagged:true})` then `compilePDF(ir,{tagged:true})`.

The semantic tree follows DOM order independently of the approximate CSS paint ordering. PDF output includes a StructTreeRoot, MarkInfo, StructElem objects, per-page MCIDs and StructParents, a ParentTree number tree, MCR and link OBJR references, document language, figure alternative text, and table header scope and span attributes. Decorative backgrounds are artifacts. Explicitly hidden accessibility subtrees and empty-alt images are artifacts. This is a partial semantic mapping, not the browser accessibility tree. List bodies are mapped but generated labels/bullets are not captured. Complex ARIA, table header associations, visual reordering, figures containing multiple paths, focus order, and PDF/UA validation require further work. No PDF/UA identifier is emitted. Tagged output is optional to preserve compatibility. The inherited archival restrictions remain in place.

Run `python tagged_test.py tagged-output` for a two-page structural test, including visual equality, text extraction, page MCID mappings, link OBJR, language and figure alt. `pdfinfo -struct tagged-output/tagged.pdf` displays the resulting hierarchy. Regression and standards tests and the paint test were rerun for v0.8; inherited shaping/font tests and their examples are from previous versions. No formal accessibility or archival conformance validator was available.

# DOM-PDF v0.8 — standards-oriented serialization

New: `standard: 'PDF-1.7'` (default), `'PDF-2.0'`, or `'PDF/A-2b'` (unvalidated candidate). PDF/A-2b uses PDF 1.7, not PDF 2.0. All outputs now include uncompressed UTF-8 XMP metadata and a trailer ID. The caller may provide a licensed RGB ICC profile as an ArrayBuffer or Uint8Array; it is required for the archival candidate. No standalone fonts or ICC profiles are distributed. The supplied profile should describe the source RGB color space (typically sRGB).

```js
const result = await renderPDF({source: element, standard:'PDF/A-2b',
  fontData: licensedFonts, iccProfile: await fetch('/srgb.icc').then(r=>r.arrayBuffer()),
  metadata:{title:'Meeting report',author:'Example',subject:'Minutes'},
  subsetFonts:true, compress:true});
result.download('archive-candidate.pdf');
```

Archival mode rejects missing embedded fonts, restricted font embedding flags, forbidden subsetting flags, detected rendering warnings, images and link annotations. These restrictions are deliberately conservative; this is not a comprehensive PDF/A rules engine. The ICC header is checked, not every profile tag. PDF/A identification in XMP states the intended profile, not a verified claim. `conformanceVerified` is always false. Validate the actual file independently before archival use. `documentId` optionally accepts 32 hex characters; otherwise generated using Web Crypto. Metadata dates accept ISO strings. PDF 2.0 mode uses the existing compatible primitive subset; no full ISO audit has been performed.

Run `python standards_test.py standards-output` using the existing regression test dependencies and Poppler. Environment variables DOMPDF_FONT and DOMPDF_ICC select locally licensed fixtures. Three profiles and five negative tests are covered. `verapdf --flavour 2b standards-output/PDF-A-2b.pdf` is the next independent validation step; veraPDF was not installed in the development environment. Earlier advanced samples and reports are retained from v0.6 and were not regenerated except for desktop/mobile regression outputs.

## Earlier functionality (v0.6 documentation)
# DOM-PDF v0.6 — font resolution and optional adapters

This experimental release retains the zero-dependency core and PDF 1.7 target. The resolver now checks font-family lists, CSS unicode-range, approximate weight/style selection, cmap coverage, and explicitly supplied named fallback fonts. For shaped runs, a single font must cover the entire run; mixed-script segmentation and full bidi are not implemented. Unshaped complex scripts can extract correctly while looking incorrect. System fonts, variable fonts and CFF outlines remain unsupported. Font matching is approximate, not browser-equivalent.

```js
import {renderPDF} from './dom-pdf.mjs';
// Optional modules installed and bundled separately:
import * as hb from 'harfbuzzjs'; // v1 API
import * as woff2 from 'wawoff2'; // module exposing decompress(bytes)
const pdf = await renderPDF({source: document.querySelector('article'), harfbuzz: hb, woff2, autoFonts: true, subsetFonts: true, compress: true});
pdf.download('article.pdf');
```

Use `fontData: { MyFallback: arrayBuffer }, fallbackFonts: ['MyFallback']` to provide licensed fallback fonts. `shaper` and `woff2Decoder` callbacks remain supported and take precedence. The exported `createHarfBuzzShaper` and `createWOFF2Decoder` adapters are independently usable. Optional packages are not bundled. Network access prevented downloading the actual WASM packages; adapter contracts were tested with mock implementations, not the real browser WASM binaries. Native system HarfBuzz was used for the separate shaping tests through the existing callback. WOFF2 hook tests use predecoded font bytes. WOFF1 decoding remains native. Standalone demo does not include WASM modules. No font files shipped.

Tests: `python regression.py --out regression-output`, `python advanced_test.py advanced-output`, `python font_test.py font-output`, `python paint_test.py`. Requires Python Playwright, Chromium, PyMuPDF, Pillow, NumPy, fontTools with Brotli, system HarfBuzz and test fonts. All four responsive cases retained the previous visual error; three native shaping callback cases extracted original strings; the new resolver test selected separate Latin/Devanagari faces and a supplied Greek fallback. The fallback sample intentionally has no shaper and should not be treated as a visual fidelity reference for Devanagari. Formal ISO conformance remains unverified.

## Previous release notes

# DOM-PDF v0.5 — vector painting update

New in v0.5: circular radial CSS gradients (opaque RGB stops, explicit circle syntax), polygon and explicit circle clip-paths in px/percent, uniform rounded solid borders, approximate uniform dashed/dotted borders, SVG dash arrays and offsets and stroke caps/joins. Uses native PDF shading, clipping and strokes. CSS dash placement and circular Bézier paths approximate browser behavior. Complex clips, elliptical gradients, masks, transformations, group opacity and full nested stacking contexts remain incomplete. Link annotations use bounding boxes rather than exact nonrectangular clips. Existing API and PDF 1.7 target remain unchanged; formal ISO conformance is not certified.

Run `python paint_test.py` with the regression dependencies installed. The fixture produced 1.372 mean RGB error (0–255) and a 1,759-byte PDF, with no warnings. Existing four responsive regression cases passed with unchanged error scores. The advanced shaping fixtures from v0.4 are retained for reference, not rerun in this release.

## Prior documentation (v0.4)

# DOM-PDF 0.4 — experimental browser-native PDF compiler

HTML/CSS → browser layout → DOM paint IR → native PDF 1.7. No runtime dependencies for the core renderer. No page screenshots. This release is experimental; formal ISO 32000-1 compliance is not certified.

## Quick start

Open `standalone.html` directly, or serve `demo.html` and `dom-pdf.mjs` from the same origin. Use trusted HTML; the demo disables iframe scripts but HTML can still load external resources. No standalone font files are included.

```js
import { renderPDF } from './dom-pdf.mjs';
const pdf = await renderPDF({
  source: document.querySelector('article'),
  page: {format:'A4', margin:24},
  autoFonts:true, subsetFonts:true, compress:true
});
pdf.download('report.pdf');
```

`viewport` validates the current document viewport rather than resizing it. Render in a sized iframe first. `scale:'native'` uses 0.75 PDF pt per CSS pixel; `scale:'fit'` scales down to the printable width. `strict:true` rejects detected warnings, but does not guarantee fidelity.

## v0.4 changes

- Native Flate compression via browser CompressionStream, applied to page content, font programs, CMaps and other unfiltered streams only when useful. JPEG streams keep their original DCT filter. PDF cross-reference offsets and lengths are recalculated. `compress:false` disables it.
- Static TrueType WOFF1 decoding via DecompressionStream, including automatic CSS @font-face fetching and explicit `fontData`. No bundled WOFF2 decoder; `woff2Decoder` is an optional async callback returning reconstructed static glyf TrueType bytes. No CFF/variable-font rendering support.
- Optional glyph shaping interface. Captures text runs within a DOM text node and line, accepts glyph IDs and absolute CSS-pixel offsets, preserves shaped glyphs and composite dependencies during sparse subsetting, emits positioned native glyphs with marked-content ActualText for original Unicode extraction.
- Existing `compilePDF` remains synchronous and uncompressed; `compilePDFAsync` is the compressed alternative for an IR with already decoded fonts. `renderPDF` defaults to compressed output.

## Optional shaping provider

```js
const pdf = await renderPDF({source: element,
  shaper: async ({text,font,size,direction,language,width}) => {
    // Your HarfBuzz/WASM binding: shape the supplied TrueType bytes and text.
    // Return glyphs in visual order. Convert design units to CSS px.
    // x: absolute position from the left edge of the run; y: positive UP
    // from baseline. Include advances and positioning offsets in x/y.
    return myShapingEngine({text,font,size,direction,language,width});
    // [{id: glyphID, x: 0, y: 0}, ...]
  }
});
```

The example `myShapingEngine` is a caller-supplied function, not bundled. Use identical font bytes to the rendered source. `fontData` uses standard PDF face keys (Helvetica, Helvetica-Bold, Times-Roman, etc.); discovered @font-face resources receive internal keys. `decodeFont(input,{woff2Decoder})` is also exported. The optional provider is necessary for correct complex scripts; without it complex-script capture warns and falls back to the legacy character path. Shaped runs use ActualText and fallback replacement-character ToUnicode entries for shaped glyph IDs; readers that ignore ActualText may not extract correctly. Mixed-direction segmentation, cross-node shaping, wrapping, underline handling, font fallback and CSS spacing are incomplete. RTL still generates a warning even with a shaping provider because full bidi layout isn't supported.

## Testing

Install test-only Python dependencies: `pip install playwright pymupdf pillow numpy fonttools brotli`; `playwright install chromium`. Run `python regression.py --out regression-output` for 390/900 px visual comparisons, and `python advanced_test.py advanced-output` for WOFF1, WOFF2 callback plumbing, Arabic, Devanagari, Latin ligatures, native glyph IDs and Unicode extraction. The advanced test requires system libharfbuzz and local static TrueType fonts (see environment variables in the test). Test glyph runs are computed with native HarfBuzz and supplied to a browser callback; this is not a bundled browser shaping implementation. The WOFF2 hook test supplies already decoded fixture font bytes, not an actual WOFF2 decoder. The test does not write standalone font binaries. Reports and sample PDFs are provided.

## Scope and limitations

Supports basic backgrounds, borders, clipping, responsive geometry, selected SVG shapes/paths, linear gradients, images (JPEG conversion), links, approximate local paint ordering, static TrueType embedding/subsetting and basic smart pagination. Unsupported CSS effects, full stacking contexts, filters, shadows, transforms, font selection and complex typography remain incomplete. Sparse subsetting retains glyph IDs and many font tables; respect font licensing and embedding permissions. No PDF/A, PDF/UA or PDF 2.0 certification. Do not use as an archival or legal conformance guarantee.
