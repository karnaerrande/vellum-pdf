# DOM-PDF v0.9 → v1.0 | AI engineering handoff

## Owner's goal
Build a JavaScript library translating styled HTML, at an arbitrary browser viewport, into native ISO PDF objects. Resolve nested CSS, inheritance, responsive layout and geometry using the browser; emit selectable text, embedded fonts, vector paths and graphics, hyperlinks and pagination. Maintain semantic structure when requested. The owner wants the final stretch completed by another AI, not a rewrite or another planning-only response.

## Start
1. Read AGENTS.md, this file, RELEASE-GATES.md and README.md (historical release notes).
2. Inspect `dom-pdf.mjs` (50 KB, ESM, currently monolithic and dense). Establish baseline with `node --check dom-pdf.mjs`, `node benchmark.mjs`, then `python run-tests.py`. Read logs in test-output. Install missing test-only dependencies as needed.
3. Work through release gates in order. Maintain a checklist and report real results, including failures. Refactor only with tests protecting behavior. Deliver a ZIP and npm tarball, not just code snippets.

## Setup (Linux reference environment)
Node 22, Python 3, Chromium, Poppler (`pdfinfo`, `pdftotext`), native libharfbuzz, static TTF test fonts, and an sRGB ICC profile. Example Debian/Ubuntu setup: `sudo apt-get install chromium poppler-utils libharfbuzz0b fonts-dejavu-core fonts-noto-core ghostscript`; package names/paths can vary. `python -m venv .venv`; activate; `pip install -r requirements-dev.txt`; `python -m playwright install chromium` if no system Chromium. Install veraPDF separately from its official distribution and verify CLI version. No network is needed by the core once source/font resources are available.

Tests use system Chromium if on PATH; otherwise Playwright Chromium. Default font paths are `/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf` and `/usr/share/fonts/truetype/noto/` (see exact filenames in advanced_test.py and font_test.py). Set DOMPDF_FONT and DOMPDF_ICC for regression/standards; DOMPDF_ARABIC_FONT, DOMPDF_DEVANAGARI_FONT, DOMPDF_LATIN_FONT for advanced tests. font_test.py currently hardcodes two paths; make configurable. Default ICC is `/usr/share/color/icc/ghostscript/srgb.icc`. Use locally licensed resources; do not bundle raw font files. Browser tests use data-URL module imports. `python run-tests.py` runs all inherited scripts and saves isolated logs; it does not install dependencies or run veraPDF. Individual commands remain in README.md. Serve demo.html via `python -m http.server 8000` or open standalone.html directly. Treat demo HTML as trusted input only until its iframe/CSP/script execution model is reviewed.

## Architecture map
- `captureDOM`: DOM traversal, computed styles, Range geometry, local paint ordering, SVG capture, warnings, semantic capture. IR holds operations, dimensions, warnings, optional semantic nodes. CSS px→PDF pt scaling; source must already be laid out at requested viewport (renderPDF checks mismatch; does not resize).
- `resolveFonts`, `discoverFaces`, `decodeFont`, `parseTTF`, `subsetTrueType`, `embeddedFont`: accessible CSS font faces, cmap selection, TTF and WOFF1, optional WOFF2, sparse glyph subsetting, CID font resources and Unicode maps. `shapeIR` and `createHarfBuzzShaper` integrate external shaped glyphs. WOFF2/HarfBuzz JS adapters were mock-tested only; native HarfBuzz callback tests are distinct.
- `gradient`, `radialGradient`, `cssClip`, `svgCapture`: limited vector paint translation.
- `pageSlices`, `indexPageOperations`: pagination and stable operation bucketing; index improves lookup only, not total export time.
- `compilePDF`, `compilePDFAsync`, `Writer`: native object IDs, streams, xref, page resources, fonts, paths, annotations and optional Flate compression.
- `documentSettings`, `checkFontRights`: standard selection, XMP, IDs, output intent and partial archival restrictions. `conformanceVerified` false by design.
- `semanticCapture`, `writeStructure`: DOM-order tagging, MCIDs, parent tree, language, alt, annotation references.
- `renderPDF`: top-level async capture→resolve→shape→compile. Public exports also include the helper APIs above that carry export declarations. Preserve sync compilePDF and async compilePDFAsync.
- `demo.html`: module demo; `standalone.html`: inline copy of core + demo. Regenerate standalone after any source change; automate and verify parity.

## Existing baseline evidence
The original reports in baseline/ are historical v0.9 records, not freshly generated handoff tests. Four responsive cases at 390/900 px have mean absolute RGB error 0.708/0.370 respectively (0–255). Painting fixture ~1.372. Tagged fixture two pages, identical pixels/text to untagged, 42 structure elements, 191 marked-content references, list labels missing. Standards tests parse 1.7/2.0/A-2b candidates; five negative cases. No independent standards validation. Benchmarks compare isolated page lookup algorithms, up to ~79x on one synthetic case; not end-to-end. Advanced font/shaping tests were not rerun for v0.9. The handoff uses latest working source and sample files rather than the earlier ZIP snapshot; sample PDFs and historical report byte counts may differ (later generation runs). Recreate reports from the actual release source.

## Non-negotiable limitations to address or explicitly scope
Full nested stacking contexts, transforms, group opacity, shadows, filters, masks, unsupported SVG, CSS generated content/list markers, complex pagination, system fonts, variable/CFF fonts, bidi and mixed-script shaping, actual browser WASM adapter integration, accessibility and PDF/A verification. Current strict mode and archival warnings are not comprehensive. Cross-browser support unverified. A stable v1.0 can have a documented supported subset; do not promise arbitrary CSS parity.

## Handoff deliverables
Source and existing demos/tests are at root. baseline/ preserves reports; release gates specify work. No source feature changes were made for this handoff. package.json is currently private and experimental; publishing requires choosing a package name and license with owner approval. Do not publish remotely without authorization. No new license has been assumed.
