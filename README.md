<p align="center">
  <img src="./assets/ridulian-banner.svg" alt="Ridulian (ridulian-pdf) — Browser-native vector HTML/CSS-to-PDF compiler" width="100%">
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/ridulian-pdf"><img src="https://img.shields.io/npm/v/ridulian-pdf?style=flat-square&color=183c56" alt="npm version"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-236d82?style=flat-square" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/dependencies-0-2d7a4f?style=flat-square" alt="Zero Runtime Dependencies">
  <a href="./reports/pdfa2b-multipage-compressed-verapdf-2b.xml"><img src="https://img.shields.io/badge/PDF%2FA--2b-veraPDF%20144%2F144%20(scoped)-d48920?style=flat-square" alt="veraPDF 2b Report"></a>
</p>

<p align="center">
  <strong><a href="https://karnaerrande.github.io/ridulian-pdf/">Try the Live Browser Demo</a></strong>
  &nbsp;·&nbsp;
  <a href="#support-matrix">Support Matrix</a>
  &nbsp;·&nbsp;
  <a href="#public-api-reference">API Reference</a>
  &nbsp;·&nbsp;
  <a href="./MIGRATION.md">Migrating from <code>vellum-pdf</code></a>
</p>

**Ridulian** (`ridulian-pdf`) is a zero-dependency, browser-native ES module that compiles a rendered DOM subtree into native PDF objects (selectable text, embedded subset TrueType fonts, vector paths, gradients, clipping regions, hyperlinks, and optional structure tags) directly inside the browser tab.

It reads resolved layout geometry from the host browser (`getComputedStyle`, `Range.getBoundingClientRect`, `getClientRects`, `getScreenCTM`) instead of rasterizing the page to images or calling a server-side headless browser.

---

## When to Use Ridulian — and When Not To

**Use Ridulian when you need:**
- **Client-side PDF export with selectable, searchable text** and sharp vector shapes/charts without running a backend PDF service.
- **Privacy-sensitive applications** where user data (medical, financial, legal, internal dashboards) must never leave the browser.
- **Offline web apps, PWAs, or browser extensions** that cannot rely on a remote rendering server.
- **Structured documents** (invoices, reports, dashboards, tables, letters) authored within a predictable HTML/CSS subset.

**Do NOT use Ridulian when you need:**
- **Server-side batch PDF generation** → use **Playwright / Puppeteer `page.pdf()`** or **Gotenberg**.
- **Pixel-exact print typography or arbitrary CSS fidelity** (complex CSS Grid fragmentation, CSS Paged Media `@page` rules, shadows, filters, blend modes, variable fonts) → use **Playwright `page.pdf()`**, **WeasyPrint**, or **Prince**.
- **PDF encryption, password protection, digital signatures, or interactive AcroForms** → use a dedicated PDF server library or writer.
- **Certified PDF/UA-1 accessibility compliance** → Ridulian emits optional structure tags, not a certified PDF/UA validator workflow.

---

## Comparison with Other JavaScript PDF Libraries

| Library | Input Model | Output Type | Browser-Only? | Runtime Deps | Trade-offs |
|---|---|---|---|---|---|
| **Ridulian (`ridulian-pdf`)** | Live rendered DOM (`Element`) | Native PDF text, vectors, subset TTFs, links, optional tags | Yes (core also compiles IR in Node) | **0** (optional `harfbuzzjs`, `wawoff2`) | Keeps text selectable & vector-sharp from existing HTML/CSS, but supports a documented CSS/SVG subset rather than arbitrary CSS. |
| **jsPDF** | Imperative drawing API (`doc.text()`, `doc.rect()`) + optional `html()` via `html2canvas` | Native PDF for manual API; rasterized canvas for `html()` | Yes | Several (`fflate`, etc.) | Mature imperative API; HTML conversion relies on `html2canvas` unless manually laid out. |
| **html2pdf.js** | HTML/DOM element | Rasterized JPEG/PNG slices embedded in PDF (via `html2canvas` + `jsPDF`) | Yes | `html2canvas` + `jsPDF` | Captures visual effects like shadows/filters as bitmaps, but loses selectable text, hyperlinks, accessibility tags, and zoom sharpness. |
| **pdfmake** | Custom declarative JSON document DSL | Native PDF text, tables, vectors | Yes & Node | `pdfkit` + font/VFS bundles | Strong pagination/tables for its own JSON schema; cannot directly compile existing HTML/CSS DOM layouts. |
| **react-pdf** (`@react-pdf/renderer`) | Custom React primitives (`<Document>`, `<View>`, `<Text>`) | Native PDF via Yoga flexbox + `pdfkit` | Yes & Node | React + Yoga + fontkit + pdfkit | Great for React teams authoring dedicated PDF components; requires duplicating UI in custom components rather than exporting existing HTML/CSS. |

---

## Installation

```bash
npm install ridulian-pdf
```

Optional peer dependencies (only needed for complex-script OpenType shaping or WOFF2 font decoding):

```bash
npm install harfbuzzjs wawoff2
```

---

## Quick Start

### Browser ES Module

```js
import { renderPDF } from 'ridulian-pdf';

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

console.log(`${result.pages} page(s)`, result.warnings);
result.download('operations-report.pdf');
```

### Optional HarfBuzzJS & WOFF2 WASM Integration

Ridulian never downloads WASM binaries implicitly. Import and pass them explicitly:

```js
import { renderPDF } from 'ridulian-pdf';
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

Caller supplies licensed static TrueType/WOFF/WOFF2 fonts and a licensed sRGB ICC profile (`ArrayBuffer` or `Uint8Array`). Validate output files independently with `veraPDF` before archival deposit:

```js
import { renderPDF } from 'ridulian-pdf';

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
// archive.conformanceVerified is always `false` at runtime because no external
// ISO validator is bundled in the library. Validate via `verapdf --flavour 2b`.
```

---

## Support Matrix

Derived directly from `ridulian.mjs` and the automated test suite (`tests/`). Unsupported features emit warnings in `result.warnings` (and reject when `strict: true` or `standard: 'PDF/A-2b'`).

| Feature | Status | Details / Missing Parts |
|---|---|---|
| **Stacking & `z-index`** | **Partial** | Layered stacking-context paint order handles negative `z-index`, normal-flow blocks/floats/inlines, `z-index: auto/0`, positive `z-index`, `isolation: isolate`, and positioned descendants escaping non-stacking wrappers. Does not cover every CSS stacking trigger (`contain: paint`, `perspective`, `will-change`, `mix-blend-mode` compositing). |
| **2D transforms** | **Supported** | `rotate()`, `scale()`, `skew()`, `translate()`, nested 2D `matrix()`, and `transform-origin` compiled to native PDF `cm` matrices with selectable text. |
| **3D transforms** | **Not supported** | Non-2D `matrix3d()` perspective transforms emit `Unsupported CSS: 3D transform` and are not projected. |
| **Opacity groups** | **Supported** | Elements with `opacity < 1` and multiple primitives compile to isolated PDF Form XObjects (`/Group /S /Transparency /CS /DeviceRGB /I true`), preventing alpha bleed-through. |
| **`box-shadow` / `text-shadow`** | **Not supported** | Emits warning and is omitted. |
| **`filter` / `backdrop-filter`** | **Not supported** | Emits warning and is omitted. |
| **Masks (`mask`, SVG `<mask>`)** | **Not supported** | Emits warning and is omitted. |
| **Blend modes (`mix-blend-mode`)** | **Not supported** | Emits warning and is omitted. |
| **`border-radius`** | **Partial** | Supports uniform, 4-corner, elliptical (`rx ry`), and percentage (`50%`) radii for fills, clipping, and uniform `solid`/`dashed`/`dotted` borders. Non-uniform rounded border widths fall back to rectangular edges with a warning. |
| **Gradients (linear / radial / conic)** | **Partial** | Supports opaque-stop `linear-gradient()` and circular `radial-gradient(circle ...)` via native PDF Type 2/3 shadings. Semi-transparent gradient stops, elliptical radial gradients, and `conic-gradient()` are not supported (warn & omit). |
| **`clip-path`** | **Partial** | Supports `polygon()`, `circle()`, `ellipse()`, and `inset(... round ...)` in `px`/`%`. `path()` and `url(#...)` clip-paths warn and are omitted. |
| **Overflow clipping** | **Supported** | `overflow: hidden \| clip \| scroll \| auto` clips children to the CSS padding box (with inner corner radii). |
| **SVG features** | **Partial** | Supports `<rect>`, `<circle>`, `<ellipse>`, `<line>`, `<polygon>`, `<polyline>`, `<path>` (`M, L, H, V, C, S, Q, T, Z`), fills, strokes, dash arrays, caps/joins, opacity, and `getScreenCTM()`. Does not support SVG `A` arc commands, `<text>`, `<use>`, `url(#...)` paint servers, `<clipPath>`, `<mask>`, or `<filter>`. |
| **Fonts: static TrueType (`glyf`)** | **Supported** | Full embedding and sparse glyph subsetting (`subsetTrueType`) with `Type0`/`CIDFontType2`, `ToUnicode`, and `OS/2` `fsType` permission enforcement. |
| **Fonts: WOFF1** | **Supported** | Native browser decoding via `DecompressionStream('deflate')` with streaming byte limits. |
| **Fonts: WOFF2** | **Partial (opt-in)** | Requires caller-supplied `woff2` (`wawoff2`) or `woff2Decoder` callback; not bundled in core. |
| **Fonts: Variable fonts (`fvar`/`gvar`)** | **Not supported** | Static TrueType outlines only; variable axis interpolation is not implemented. |
| **Fonts: CFF / OpenType-CFF (`OTTO`)** | **Not supported** | Rejected by `parseTTF`; static `glyf` TrueType fonts required. OS system fonts not exposed via `@font-face` or `fontData` fall back to PDF Type 1 `Helvetica`/`Times`/`Courier` in non-archival modes. |
| **Complex scripts & bidi** | **Partial (opt-in)** | With caller-supplied `harfbuzzjs`, supports Arabic, Devanagari, Latin ligatures, and mixed-direction/mixed-script run segmentation (using browser `Range` geometry + UAX #9 strong-neighbor splitting). Without a shaper, complex scripts warn and fall back to character positioning; vertical `writing-mode` is not supported. |
| **List markers (`<ul>`, `<ol>`)** | **Partial** | Captures `disc`, `circle`, `square`, `decimal`, `decimal-leading-zero`, `lower/upper-alpha`, `lower/upper-roman`, `<ol start reversed>`, and `<li value>`, tagged as `/Lbl` + `/LBody`. `list-style-image` and `@counter-style` are not supported. |
| **`::before` / `::after` generated content** | **Not supported** | Emits warning and is omitted. |
| **Tables across pages** | **Partial** | `<tr>` rows are kept intact across page breaks when `smartPagination: true` (no mid-row text splits or page-boundary text duplication). Automatic `<thead>` repetition on subsequent pages is not implemented. |
| **Page-break CSS properties** | **Partial** | Supports `break-inside: avoid \| avoid-page`. Does not support `break-before`, `break-after`, `orphans`, `widows`, or `@page` CSS rules. |
| **Headers / footers / page numbers** | **Supported (opt-in)** | Pass `header` and/or `footer` (`string` or `{ text, align, fontSize, font, color, offset, skipFirstPage }`) to `renderPDF` / `compilePDF` with `{page}` and `{pages}` tokens (tagged as `/Artifact /Pagination` when `tagged: true`). Arbitrary HTML headers/footers via CSS `@page` margin boxes are not supported. |
| **Forms (`<input>`, `<textarea>`, `<select>`)** | **Not supported** | HTML form controls emit a warning and are omitted; interactive PDF AcroForms are not generated. |
| **Images** | **Partial** | Same-origin / CORS-enabled `<img>` (PNG, JPEG, WebP, GIF, SVG-as-img) are drawn to `<canvas>` on a white backdrop and embedded as 8-bit `/DeviceRGB` JPEG (`/DCTDecode`, max 4,096 px per axis). Transparent PNGs flatten onto white; `object-fit` other than `fill` warns and approximates as `fill`; cross-origin tainted canvases warn and omit. |
| **Links** | **Partial** | External `http:`, `https:`, and `mailto:` `<a href>` links emit `/Subtype /Link` annotations (`/F 4`, `/Contents`) using per-line `getClientRects()` for wrapped links. Internal `#anchor` fragment links and unsafe schemes (`javascript:`, `data:`, `file:`) are omitted. |
| **Tagging / accessibility (`tagged: true`)** | **Partial** | Emits `StructTreeRoot`, `MarkInfo`, `ParentTree`, `MCID`s, `/Lbl`+`/LBody`, `<figure>`/`<figcaption>`, table `/Scope`/`/Headers`/`/RowSpan`/`/ColSpan`, ARIA role mappings, `/Lang`, `/Alt`, and `/Link` `OBJR`. Not a full browser accessibility tree emulator. |
| **PDF/A-2b (`standard: 'PDF/A-2b'`)** | **Partial (scoped)** | Validated with **veraPDF 1.30.4** (`144` passed rules, `0` failed rules; see `reports/*-verapdf-2b.xml`) for text, embedded fonts, vector paths, gradients, opacity groups, shaped runs, and tags. Conservatively rejects images and link annotations; caller must supply licensed fonts and sRGB ICC profile; `conformanceVerified` is always `false`. |
| **PDF/UA** | **Not supported** | No PDF/UA identifier or certification claim is emitted. |

---

## Public API Reference

Full strict TypeScript declarations ship in [ridulian.d.mts](./ridulian.d.mts) (see runnable examples in `examples/minimal-js/` and `examples/minimal-ts/`).

| Export | Signature | Description |
|---|---|---|
| `renderPDF` | `(options: RenderPDFOptions) => Promise<RenderPDFResult>` | End-to-end async pipeline: `captureDOM` → `resolveFonts` → `shapeIR` → `compilePDFAsync`. |
| `captureDOM` | `(root: Element, options?: CaptureDOMOptions) => Promise<DocumentIR>` | Traverses rendered DOM in layered CSS paint order (plus DOM-order `semantic` tree when `tagged: true`) and produces `DocumentIR`. |
| `resolveFonts` | `(ir: DocumentIR, doc: Document \| null, options?: ResolveFontsOptions) => Promise<ResolvedFontMap>` | Matches text operations against `fontData`, `@font-face` rules (`unicode-range`, style, weight, `cmap` coverage), and `fallbackFonts`. |
| `decodeFont` | `(input: BinaryData, options?: DecodeFontOptions) => Promise<Uint8Array>` | Validates raw TrueType (`glyf`), decodes WOFF1 via `DecompressionStream`, or delegates WOFF2 to `woff2Decoder`. |
| `subsetTrueType` | `(input: BinaryData, characters: Iterable<string>, glyphIDs?: Iterable<number>) => Uint8Array` | Sparse TrueType subsetter preserving glyph IDs, `hmtx`, composite glyph dependencies, and rebuilt SFNT checksums. |
| `shapeIR` | `(ir: DocumentIR, fonts: ResolvedFontMap, shaper: ShaperCallback) => Promise<DocumentIR>` | Applies external glyph shaping (`[{ id, x, y }]`) to `shapeRun` text operations (including inside transparency groups). |
| `indexPageOperations` | `(ops: readonly T[], slices: ReadonlyArray<readonly [number, number]>) => T[][]` | Binary-search interval index (`O(N log P + K)`) assigning operations to intersecting `[top, bottom]` page slices in stable paint order. |
| `compilePDF` | `(ir: DocumentIR, options?: CompilePDFOptions) => RenderPDFResult` | Synchronous, uncompressed PDF serializer for pre-captured `DocumentIR` and decoded `Uint8Array` fonts. |
| `compilePDFAsync` | `(ir: DocumentIR, options?: CompilePDFAsyncOptions) => Promise<RenderPDFResult>` | Async PDF serializer applying `CompressionStream('deflate')` (`/FlateDecode`) when beneficial and supported. |
| `createHarfBuzzShaper` | `(hb: HarfBuzzModuleInput) => ShaperCallback` | Adapter for `harfbuzzjs` v1+ (`Blob`/`Face`/`Font`/`Buffer`/`Direction` or `hbjs` factory API). |
| `createWOFF2Decoder` | `(module: WOFF2ModuleInput) => WOFF2DecoderCallback` | Adapter for `wawoff2` (`{ decompress }`, default export, or standalone `decompress` function). |

---

## Tested Browser Environments

Measured via `tests/cross_browser_test.py` ([reports/cross-browser-report.json](./reports/cross-browser-report.json)) on a single-page layout/CORS-font/SVG fixture (visual error varies with each engine's font rasterizer/hinting):

| Engine | Tested Version | Native `CompressionStream` | CORS `@font-face` Fetch | Fixture Mean Absolute RGB Error (0–255) |
|---|---|---|---|---|
| **Chromium** | `159.0.8154.6` | Supported (+ fallback tested) | Passed | `2.161` |
| **Firefox** | `159.0` | Supported (+ fallback tested) | Passed | `1.372` |
| **WebKit** | `27.2` | Supported (+ fallback tested) | Passed | `5.809` |

When `CompressionStream` is unavailable, `compilePDFAsync` falls back to uncompressed streams with a warning.

---

## End-to-End Benchmarks

Measured in Chromium `159.0` on Windows 11 (`AMD64`, 12 logical cores) via `bench/e2e_benchmark.py` ([reports/e2e-benchmark-report.json](./reports/e2e-benchmark-report.json)), with embedded subset TrueType font, `harfbuzzjs` WASM shaping, Flate compression, and semantic tagging enabled:

| Workload | Pages | IR Ops | Capture | Font Resolve | HarfBuzz WASM | Compile + Flate | **Ridulian Total** | Output Size | JS Heap |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Small (`3` sections) | 1 | 158 | 5.4 ms | 6.4 ms | 3.2 ms | 15.6 ms | **27.7 ms** | 102 KiB | 9.85 MiB |
| Medium (`36` sections) | 5 | 1,928 | 50.6 ms | 10.3 ms | 7.6 ms | 48.9 ms | **118.6 ms** | 288 KiB | 18.22 MiB |
| Large (`120` sections) | 16 | 6,485 | 168.5 ms | 24.3 ms | 22.7 ms | 131.6 ms | **342.8 ms** | 769 KiB | 57.77 MiB |

---

## Running Tests Locally

```bash
npm ci
npm run check
npm run check:standalone
npm run typecheck
node examples/minimal-js/example.mjs
npm run test:unit
```

For browser integration, visual regression, WASM shaping, and `veraPDF` validation suites, see [CONTRIBUTING.md](./CONTRIBUTING.md).

---

## Security, Development Notes & License

- **Security Model & Trust Boundary**: See [SECURITY.md](./SECURITY.md).
- **Migration from `vellum-pdf`**: See [MIGRATION.md](./MIGRATION.md).
- **Changelog**: See [CHANGELOG.md](./CHANGELOG.md).
- **Contributing**: See [CONTRIBUTING.md](./CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md).
- Development history and AI-assisted workflow notes live in `docs/development/`.
- **License**: [MIT](./LICENSE).
