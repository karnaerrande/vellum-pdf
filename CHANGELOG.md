# Changelog

All notable changes to **Ridulian (`ridulian-pdf`)** are documented in this file.

## [1.1.0] — 2026-12-03

- Renamed from `vellum-pdf` to `ridulian-pdf` (**Ridulian**). No breaking API changes.
- Renamed source entrypoints to `ridulian.mjs` and `ridulian.d.mts` while retaining the `./dom-pdf.mjs` package export path for backward compatibility.
- Split source into modular `src/` ESM files with a zero-dependency bundler (`npm run build`).
- Added opt-in running headers and footers (`header` and `footer` options on `compilePDF`, `compilePDFAsync`, and `renderPDF`) with `{page}` / `{pages}` interpolation, alignment, `skipFirstPage`, and PDF pagination `/Artifact` tagging.
- Added [MIGRATION.md](./MIGRATION.md) and split-view GitHub Pages demo (`site/index.html`).

## [1.0.0] — 2026-12-03

First stable open-source release under the **Vellum (`vellum-pdf`)** brand and **MIT License**, completing all P0, P1, and P2 release gates while preserving the zero-dependency vector-first architecture and public API.

### Security & Correctness (P0)
- **All-mode `fsType` enforcement**: Enforced OpenType `OS/2` `fsType` Restricted License (`0x0002`), Bitmap-only (`0x0200`), and No-Subsetting (`0x0100`) checks across `PDF-1.7`, `PDF-2.0`, and `PDF/A-2b` (previously checked only in `PDF/A-2b`).
- **Binary font parser & subsetter hardening**: Added strict bounds checks across `parseTTF`, `subsetTrueType`, and `decodeFont` (`head`, `hhea`, `maxp`, `hmtx`, `loca`, `cmap` formats 4/12, composite glyph loops, `unitsPerEm` and `numberOfHMetrics` validation, Unicode-only `cmap` platform/encoding filtering, and streaming `DecompressionStream` byte-ceiling enforcement).
- **WASM linear memory safety**: Fixed a critical detached/overwritten `ArrayBuffer` defect in `decodeFont` and `createWOFF2Decoder` when decoding multiple WOFF2 fonts via Emscripten `wawoff2` (`Module.HEAPU8` subarray views are now copied into standalone `Uint8Array` buffers).
- **IR, URL & PDF writer hardening**: Validated IR structure, finite positive source/page dimensions, standard Type 1 font names, numeric path syntax, semantic role names, ISO date strings, lone UTF-16 surrogates, XML control characters, real number formatting (preventing exponential notation and `-0`), and `http:`/`https:`/`mailto:` link URL schemes.
- **Demo preview CSP**: Hardened `demo.html` and `standalone.html` preview `<iframe srcdoc>` with a strict `default-src 'none'` CSP and local-only `fetchFont` sandbox, eliminating external network requests from pasted HTML/CSS.
- **Independent archival & syntax validation**: Validated single-page, multi-page, compressed, uncompressed, shaped, and tagged `PDF/A-2b` outputs with **veraPDF 1.30.4** (`--flavour 2b`, 144 passed rules / 0 failed rules), **QPDF 12.4.2** (`--check`), **Poppler 26.09.0** (`pdfinfo`, `pdftotext`), and **PyMuPDF 2.2**. Retained `conformanceVerified: false` on runtime results because the browser library itself does not bundle an ISO validator.
- **Real HarfBuzzJS & WOFF2 WASM integration**: Fixed `createHarfBuzzShaper` to pass `hb.Direction.LTR` / `hb.Direction.RTL` enum constants required by `harfbuzzjs` v1.6.4 (while preserving backward compatibility with legacy string-direction shaper mocks), guard non-ASCII BCP-47 tags, support both class and `hbjs` factory APIs, segment mixed-direction (bidi) and mixed-script runs, and retain partial-coverage embedded fonts when a run contains missing glyphs (`.notdef`). Updated `createWOFF2Decoder` to accept `{ decompress }`, default exports, and standalone `decompress` functions (`wawoff2/decompress.js`).

### Rendering Fidelity, Tagging & Cross-Browser (P1)
- **CSS 2.1 Appendix E stacking contexts**: Replaced single-level local child sorting with full stacking-context traversal (negative `z-index`, normal-flow blocks/floats/inlines, `z-index: auto/0`, positive `z-index`, and escaping positioned descendants across non-stacking containers).
- **2D affine transforms**: Implemented native vector PDF `cm` matrix rendering for subtree 2D CSS transforms (`rotate`, `scale`, `skew`, `translate`, nested transforms, and `transform-origin`), emitting warnings/strict errors on 3D perspective transforms.
- **Native PDF transparency groups**: Implemented isolated PDF Form XObjects (`/Subtype /Form` with `/Group << /Type /Group /S /Transparency /CS /DeviceRGB /I true >>`) for elements with `opacity < 1`, eliminating per-primitive alpha bleed-through while preserving clickable links and tagged `StructParents` / `MCR` references.
- **Clipping & border-radius**: Added percentage (`50%`) and 4-corner elliptical `border-radius` normalization, CSS padding-box `overflow` clipping, `clip-path: inset(... round ...)`, `clip-path: ellipse(...)`, default-center `circle(...)`, and SVG `S`/`T` smooth Bézier path commands.
- **Inline fragments, whitespace & tables**: Used `getClientRects()` for wrapped multi-line inline backgrounds, borders, and per-line `/Link` annotations; preserved rendered inter-element spaces; added `line-through` text decoration; enforced iterative fixed-point `TR`/`keepTogether` smart pagination and eliminated page-boundary text/MCID duplication on multi-page tables.
- **Semantic tagging**: Captured native CSS list markers (`disc`, `circle`, `square`, `decimal`, `alpha`, `roman`, `<ol start reversed>`, `<li value>`) as `/Lbl` + `/LBody` under `/LI`; mapped `<figure>` + `<figcaption>`, ARIA roles (`heading`, `aria-level`, `list`, `table`, etc.), and explicit `<th id>` / `<td headers>` `/Headers` associations; added `/F 4` Print flags and `/Contents` accessible labels to `/Link` annotations.
- **Cross-browser verification**: Tested across **Chromium 159**, **Firefox 159**, and **WebKit 27.2** (including CORS font loading, viewport validation, `native`/`fit` scaling, and `CompressionStream` fallback).

### Branding, Packaging, Types & Open-Source Release (P2)
- Branded as **Vellum (`vellum-pdf`)** under the **MIT License** with custom vector SVG banner (`assets/vellum-banner.svg`), `LICENSE`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, GitHub issue/PR templates, and `RELEASE-NOTES.md`.
- Added complete strict TypeScript declarations (`dom-pdf.d.mts`) and verified JS/TS example projects (`examples/minimal-js`, `examples/minimal-ts`).
- Added `scripts/build-standalone.mjs` (`--check` in CI) for deterministic `standalone.html` generation and verified parity between served `demo.html` and `file://` `standalone.html`.
- Added end-to-end stage timing and memory benchmarks (`tests/e2e_benchmark.py`) and GitHub Actions CI (`.github/workflows/ci.yml`).

## [0.9.0] — Inherited Baseline (DOM-PDF)
- Per-capture canvas text-metric caching, Range reuse, font selection memoization, single-pass font grouping, and interval page-operation indexing (`indexPageOperations`).
