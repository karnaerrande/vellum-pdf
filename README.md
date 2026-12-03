# DOM-PDF (`1.0.0-rc.1`)

Browser-native, zero-dependency JavaScript compiler that translates live, browser-laid-out HTML/CSS/SVG into native ISO PDF objects — selectable text, embedded subset TrueType fonts, vector paths and gradients, transparency groups, 2D affine transforms, hyperlinks, pagination, and optional semantic structure tags.

> **Release Candidate Status (`1.0.0-rc.1`)**: All P0, P1, and P2 engineering, security, independent `veraPDF` PDF/A-2b validation, real browser WASM (`harfbuzzjs` + `wawoff2`), cross-browser (`Chromium`, `Firefox`, `WebKit`), TypeScript declaration, and packaging gates are verified. This package remains labeled `1.0.0-rc.1` with `"private": true` solely awaiting the project owner's explicit software license choice and public npm package name decision (`dom-pdf` on the npm registry is already occupied at version `0.0.4`).

---

## Key Capabilities

- **Zero mandatory runtime dependencies**: Pure ES module (`dom-pdf.mjs`), no server round-trip, no page rasterization/screenshot wrapper, no CDP `printToPDF` dependency.
- **Browser-resolved layout → Native PDF vectors**: Uses the host browser's CSS Cascade, Flexbox, Grid, media queries, and `Range` geometry, then compiles to native PDF content streams, `ExtGState`, `Shading` dictionaries, `Form` XObjects, and `Type0`/`CIDFontType2` font programs.
- **Full CSS 2.1 Appendix E stacking contexts**: Properly orders negative `z-index`, normal-flow blocks/floats/inlines, `z-index: auto/0`, and positive `z-index` layers across nested and non-stacking containers.
- **2D CSS affine transforms & `transform-origin`**: Translates `rotate()`, `scale()`, `skew()`, `translate()`, and nested 2D matrices into native PDF `cm` transformations while keeping text selectable.
- **Isolated PDF transparency groups**: Renders `opacity < 1` subtrees as `/Subtype /Form` XObjects with `/Group << /Type /Group /S /Transparency /CS /DeviceRGB /I true >>` to prevent per-primitive alpha bleed-through.
- **Optional WASM typography (`harfbuzzjs` + `wawoff2`)**: Plug in caller-supplied `harfbuzzjs` (`^1.6.4`) for complex scripts (Arabic, Devanagari, ligatures, mixed-direction bidi runs) and `wawoff2` (`^2.0.1`) for WOFF2 font decompression. WOFF1 and raw static TrueType (`glyf`) work natively without external modules.
- **Semantic Tagging & Standards Serialization**: Supports `PDF-1.7`, `PDF-2.0`, and `PDF/A-2b` archival candidates (validated against **veraPDF 1.30.4**), plus optional structure trees (`StructTreeRoot`, `MCID`, `ParentTree`, `/Lbl` + `/LBody` lists, `<figure>`/`<figcaption>`, table `/Scope` & `/Headers`, ARIA roles, and `/Link` `OBJR` + `/Contents`).

---

## Quick Start

### Browser ES Module

```js
import { renderPDF } from './dom-pdf.mjs';

const result = await renderPDF({
  source: document.querySelector('article'),
  page: { format: 'A4', margin: 24, orientation: 'portrait' },
  scale: 'fit',
  autoFonts: true,
  subsetFonts: true,
  compress: true,
  tagged: true,
  language: 'en-US',
  metadata: {
    title: 'Quarterly Operations Report',
    author: 'Example Corp',
    subject: 'Q4 Summary'
  }
});

console.log(result.pages, result.warnings);
result.download('operations-report.pdf');
```

### Optional HarfBuzzJS & WOFF2 WASM Integration

DOM-PDF never downloads WASM binaries behind your back. Import and pass them explicitly:

```js
import { renderPDF } from './dom-pdf.mjs';
import * as hb from 'harfbuzzjs';
import woff2 from 'wawoff2'; // or: import decompress from 'wawoff2/decompress.js'

const pdf = await renderPDF({
  source: document.querySelector('#multilingual-article'),
  harfbuzz: hb,
  woff2,
  autoFonts: true,
  subsetFonts: true,
  compress: true
});
pdf.download('multilingual.pdf');
```

### PDF/A-2b Archival Candidate Export

Caller supplies licensed static TrueType/WOFF/WOFF2 fonts and a licensed sRGB ICC profile (`ArrayBuffer` or `Uint8Array`). Validate output files with `veraPDF` before archival deposit:

```js
const iccProfile = new Uint8Array(await (await fetch('/profiles/srgb.icc')).arrayBuffer());

const archive = await renderPDF({
  source: document.querySelector('article'),
  standard: 'PDF/A-2b',
  iccProfile,
  fontData: { BodySans: licensedFontBytes },
  subsetFonts: true,
  compress: true,
  tagged: true,
  language: 'en-US',
  metadata: {
    title: 'Archival Record',
    author: 'Records System',
    subject: 'ISO 19005-2 Candidate'
  }
});
// Note: archive.conformanceVerified is always `false` at runtime because no external
// validator is bundled inside the browser library. Validate via `verapdf --flavour 2b`.
```

### Interactive Demo & Standalone File

- **Module demo**: Serve the directory (`python -m http.server 8000`) and open `http://localhost:8000/demo.html`.
- **Single-file standalone**: Open `standalone.html` directly via `file://` or HTTP. Regenerate after editing `dom-pdf.mjs` or `demo.html` via:
  ```bash
  npm run build:standalone
  npm run check:standalone
  ```

---

## Public API Reference

Full TypeScript definitions are shipped in `dom-pdf.d.mts` (see runnable examples in `examples/minimal-js/` and `examples/minimal-ts/`).

| Export | Signature | Description |
|---|---|---|
| `renderPDF` | `(options: RenderPDFOptions) => Promise<RenderPDFResult>` | End-to-end async pipeline: `captureDOM` → `resolveFonts` → `shapeIR` → `compilePDFAsync`. |
| `captureDOM` | `(root: Element, options?: CaptureDOMOptions) => Promise<DocumentIR>` | Traverses rendered DOM in CSS 2.1 Appendix E paint order (plus DOM-order `semantic` tree when `tagged: true`) and produces `DocumentIR`. |
| `resolveFonts` | `(ir: DocumentIR, doc: Document \| null, options?: ResolveFontsOptions) => Promise<ResolvedFontMap>` | Matches text operations against `fontData`, `@font-face` rules (`unicode-range`, style, weight, `cmap` coverage), and `fallbackFonts`. |
| `decodeFont` | `(input: BinaryData, options?: DecodeFontOptions) => Promise<Uint8Array>` | Validates raw TrueType (`glyf`), decodes WOFF1 via `DecompressionStream`, or delegates WOFF2 to `woff2Decoder`. |
| `subsetTrueType` | `(input: BinaryData, characters: Iterable<string>, glyphIDs?: Iterable<number>) => Uint8Array` | Sparse TrueType subsetter preserving glyph IDs, `hmtx`, composite glyph dependencies, and rebuilt SFNT checksums. |
| `shapeIR` | `(ir: DocumentIR, fonts: ResolvedFontMap, shaper: ShaperCallback) => Promise<DocumentIR>` | Applies external glyph shaping (`[{ id, x, y }]`) to `shapeRun` text operations (including inside transparency groups). |
| `indexPageOperations` | `(ops: readonly T[], slices: ReadonlyArray<readonly [number, number]>) => T[][]` | Binary-search interval index (`O(N log P + K)`) assigning operations to intersecting `[top, bottom]` page slices in stable paint order. |
| `compilePDF` | `(ir: DocumentIR, options?: CompilePDFOptions) => RenderPDFResult` | Synchronous, uncompressed PDF serializer for pre-captured `DocumentIR` and decoded `Uint8Array` fonts. |
| `compilePDFAsync` | `(ir: DocumentIR, options?: CompilePDFAsyncOptions) => Promise<RenderPDFResult>` | Async PDF serializer applying `CompressionStream('deflate')` (`/FlateDecode`) when beneficial and supported. |
| `createHarfBuzzShaper` | `(hb: HarfBuzzModuleInput) => ShaperCallback` | Adapter for `harfbuzzjs` v1+ (`Blob`/`Face`/`Font`/`Buffer`/`Direction` or `hbjs` factory API). |
| `createWOFF2Decoder` | `(module: WOFF2ModuleInput) => WOFF2DecoderCallback` | Adapter for `wawoff2` (`{ decompress }`, default export, or standalone `decompress` function). |

### Key `RenderPDFOptions`

- `source: Element` — Rendered DOM element to compile. Must already be laid out at the desired viewport width (render inside a sized `<iframe>` first when targeting a specific responsive breakpoint).
- `viewport?: { width: number, height?: number }` — Asserts `source.ownerDocument.defaultView` matches the expected dimensions (throws on mismatch; does not resize the caller's window).
- `page?: { format?: 'A4' | 'Letter' | [number, number], margin?: number, orientation?: 'portrait' | 'landscape' }` — Page size in PDF points (`72 pt = 1 in`) and uniform margin (default `A4`, `24 pt`).
- `scale?: 'fit' | 'native'` — `'native'` maps `1 CSS px = 0.75 PDF pt`; `'fit'` (default) scales down to fit printable width if wider.
- `strict?: boolean` — Throws an `Error` if any unsupported CSS/SVG/font warning is recorded.
- `standard?: 'PDF-1.7' | 'PDF-2.0' | 'PDF/A-2b'` — Target PDF profile (`'PDF-1.7'` default).
- `tagged?: boolean`, `language?: string` — Emits `StructTreeRoot`, `MarkInfo`, `ParentTree`, `MCID`s, and catalog `/Lang`.
- `maxPages?: number` (`1000`), `maxOperations?: number` (`250000`) — Safety ceilings.

---

## Browser Compatibility Matrix

Verified via automated Playwright integration suite (`tests/cross_browser_test.py`, report in `reports/cross-browser-report.json`):

| Engine | Tested Version | Native `CompressionStream` | WOFF1 (`DecompressionStream`) | Optional WASM (`harfbuzzjs` / `wawoff2`) | CORS `@font-face` Fetch | Visual Fixture MAE (0–255) |
|---|---|---|---|---|---|---|
| **Chromium** | `159.0.8154.6` | Supported (+ fallback verified) | Supported | Verified | Verified | `2.161` |
| **Firefox** | `159.0` | Supported (+ fallback verified) | Supported | Verified | Verified | `1.372` |
| **WebKit** | `27.2` | Supported (+ fallback verified) | Supported | Verified | Verified | `5.809` (font hinting/AA variance) |

Minimum baseline browser versions for native `CompressionStream('deflate')` + ES2022 modules: Chrome/Edge ≥ 80, Firefox ≥ 113, Safari ≥ 16.4 (when `CompressionStream` is unavailable, `compilePDFAsync` automatically falls back to uncompressed streams with a warning).

---

## Standards & Conformance Scope

- **`PDF/A-2b` (ISO 19005-2:2011)**: Single-page, multi-page, compressed, uncompressed, HarfBuzz-shaped, and tagged outputs are independently validated against **veraPDF 1.30.4** (`verapdf --flavour 2b`, **144 passed rules, 0 failed rules**, up to 7,818 checks per file; machine-readable XML reports in `reports/`). Archival mode enforces font embedding, `OS/2` `fsType` license rights, RGB `/OutputIntents` (`/GTS_PDFA1`), uncompressed XMP `pdfaid` metadata, trailer `/ID`, and conservatively rejects raster `<img>` and external `/URI` link annotations. `result.conformanceVerified` always remains `false` so callers never mistake serialization for post-export validator certification.
- **`PDF-1.7` & `PDF-2.0`**: Verified for structural syntax and stream integrity using **QPDF 12.4.2** (`qpdf --check`), **Poppler 26.09.0** (`pdfinfo`, `pdftotext`), and **PyMuPDF 2.2**. PDF 2.0 mode emits `%PDF-2.0` with XMP metadata over the compatible ISO 32000-2 primitive subset; it does not claim full ISO 32000-2 feature coverage.
- **Tagged PDF & Accessibility (`tagged: true`)**: Produces logical DOM-order `StructTreeRoot`, `ParentTree`, `/Lbl` + `/LBody` list items, `<figure>`/`<figcaption>`, table `/Scope`, `/RowSpan`, `/ColSpan`, `/Headers`, `/Lang`, `/Alt`, and `/Link` `OBJR` + `/Contents`. **No PDF/UA-1 (ISO 14289-1) conformance identifier or certification is claimed**, as formal accessibility compliance requires document-specific human authoring checks alongside structural syntax.

---

## End-to-End Performance & Memory Benchmarks

Measured in Chromium `159.0` on Windows 11 (`AMD64`, 12 logical cores) via `tests/e2e_benchmark.py` (`reports/e2e-benchmark-report.json`), with embedded subset TrueType font, real `harfbuzzjs` WASM shaping, Flate compression, and semantic tagging enabled:

| Workload | Pages | IR Ops | Capture (ms) | Font Resolve (ms) | HarfBuzz WASM (ms) | Compile + Flate (ms) | **DOM-PDF Total (ms)** | Output Size | JS Heap Used |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Small (`3` sections) | 1 | 158 | 5.4 | 6.4 | 3.2 | 15.6 | **27.7 ms** | 102 KiB | 9.85 MiB |
| Medium (`36` sections) | 5 | 1,928 | 50.6 | 10.3 | 7.6 | 48.9 | **118.6 ms** | 288 KiB | 18.22 MiB |
| Large (`120` sections) | 16 | 6,485 | 168.5 | 24.3 | 22.7 | 131.6 | **342.8 ms** | 769 KiB | 57.77 MiB |

- **Comparison with alternatives** (same 16-page workload):
  - **Raster `<canvas>`/JPEG PDF wrapper** (e.g., `html2canvas` + `jsPDF` architecture): `240.3 ms`, **2.97 MiB** (3.8× larger file), **non-selectable bitmap text**, blurry when zoomed, no links or structure tags.
  - **Host Chromium CDP `page.pdf()` (`printToPDF`)**: `52.2 ms`, `275 KiB` — native C++/Skia browser host API, **unavailable to unprivileged client-side web JavaScript** without a backend headless browser server.
- Note: `node benchmark.mjs` is an isolated algorithmic microbenchmark for `indexPageOperations` (~21×–53× faster interval lookup vs naive per-page linear scan on 100–500 synthetic pages), not an end-to-end export benchmark.

---

## Known Limitations (Documented Supported Subset)

DOM-PDF targets structured reports, invoices, dashboards, and technical documents rather than arbitrary CSS visual effects:

1. **Unsupported CSS visual effects** (emitted as `warnings`; rejected when `strict: true` or `standard: 'PDF/A-2b'`):
   - 3D perspective transforms (`matrix3d` with non-2D perspective terms)
   - `box-shadow`, `text-shadow`, `filter`, `backdrop-filter`, `mix-blend-mode`
   - Elliptical or alpha-stop CSS gradients and `background-image: url(...)` (use `<img>` or inline `<svg>`)
   - Arbitrary `::before` / `::after` CSS generated content (native `display: list-item` markers *are* supported)
   - Vertical `writing-mode` (`vertical-rl`, `vertical-lr`)
2. **Fonts & Typography**:
   - Supports static uncompressed TrueType (`glyf`), WOFF1, and (with optional `woff2` adapter) WOFF2 fonts.
   - OpenType CFF (`OTTO`), variable font axis interpolation (`fvar`/`gvar`), color emoji tables (`COLR`/`CBDT`/`sbix`), and OS-installed system fonts not exposed via `@font-face` or `fontData` are not embedded (unmatched Latin text falls back to standard PDF Type 1 `Helvetica`/`Times`/`Courier` in non-archival modes).
   - Multi-column `<thead>` repetition across page breaks is not synthesized automatically; `<tr>` rows and `break-inside: avoid` blocks are kept intact across page breaks when `smartPagination: true`.
3. **SVG subset**:
   - Supports `<rect>`, `<circle>`, `<ellipse>`, `<line>`, `<polygon>`, `<polyline>`, and `<path>` (`M, L, H, V, C, S, Q, T, Z`), fills, strokes, dash arrays, caps/joins, and `getScreenCTM()` transforms. SVG `A` (arc) path commands, `<text>`, `<use>`, `url(#...)` paint servers, `<clipPath>`, `<mask>`, and `<filter>` emit warnings and are omitted.

---

## Reproducible Test & Validation Commands

```bash
# 1. Node syntax, standalone parity, TypeScript strict check, JS example, and P0 writer/security unit tests
npm ci
npm run check
npm run check:standalone
npm run typecheck
node examples/minimal-js/example.mjs
npm run test:unit
npm run benchmark

# 2. Python + Playwright + PDF validation suites (set DOMPDF_* env vars if fonts/ICC are outside Linux defaults)
python -m venv .venv
# Activate .venv, then:
pip install -r requirements-dev.txt
python -m playwright install chromium firefox webkit

python run-tests.py
python tests/p0_browser_wasm_verapdf_test.py
python tests/p1_fidelity_tagging_test.py
python tests/cross_browser_test.py
python tests/e2e_benchmark.py

# 3. Verify clean npm tarball contents
npm pack --dry-run
```

Historical v0.9 reference reports remain untouched in `baseline/`. Fresh `1.0.0-rc.1` test reports and `veraPDF` machine-readable XML outputs are in `reports/`. See `SECURITY.md` for the security model and `CHANGELOG.md` for detailed changes.
