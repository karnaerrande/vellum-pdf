# Contributing to Ridulian (`ridulian-pdf`)

Thank you for contributing to **Ridulian**!

## Repository Layout

```text
ridulian.mjs        # Built single-file ESM distribution (generated from src/)
ridulian.d.mts      # Public TypeScript declarations
src/                # Modular source code (edit here, then run `npm run build`)
  util/             # Binary encoding, number formatting, geometry, corner radii
  fonts/            # TrueType parser, fsType rights, subsetter, WOFF1/WOFF2, resolver
  paint/            # CSS gradients & clip-path translation
  layout/           # Pagination slices & interval index
  capture/          # DOM traversal, SVG, semantic tagging, 2D transforms
  shaping/          # HarfBuzzJS shaper integration
  writer/           # PDF object writer, XMP/standards, StructTreeRoot, compiler
  index.mjs         # Modular entry re-exporting the 11 public functions
scripts/            # Zero-dependency bundle builder, standalone generator, release packager
tests/              # Node unit tests & Python Playwright visual/WASM/veraPDF/cross-browser suites
bench/              # Page-index microbenchmark & end-to-end stage benchmark
site/               # GitHub Pages live split-view demo
demo/               # Local module demo & single-file standalone demo
examples/           # Minimal JS & TypeScript consumer examples
fixtures/           # Representative HTML fixtures
samples/            # Regenerated sample PDFs & preview images
reports/            # Fresh test & veraPDF reports (baseline/ holds untouched v0.9 records)
docs/development/   # Handoff history, release gates, and good-first-issue drafts
```

## Architectural Rules

1. **Zero mandatory runtime dependencies**: Keep `dependencies` absent in `package.json`. Optional integrations (`harfbuzzjs`, `wawoff2`) remain caller-supplied peer dependencies.
2. **Vector-first native PDF compilation**: Never replace the compiler with screenshots, canvas rasterization, or `printToPDF`.
3. **Edit `src/`, not `ridulian.mjs`**: After modifying any module in `src/`, run `npm run build` to regenerate both `ridulian.mjs` and `demo/standalone.html`.
4. **No standalone font or ICC binaries in git**: Never commit `.ttf`, `.otf`, `.woff`, `.woff2`, `.icc`, or `.icm` files. Tests load locally installed system/open-source fixtures via environment variables (`DOMPDF_FONT`, `DOMPDF_LATIN_FONT`, `DOMPDF_ARABIC_FONT`, `DOMPDF_DEVANAGARI_FONT`, `DOMPDF_ICC`) or synthesize minimal fonts in memory.
5. **Honest conformance reporting**: Do not claim PDF/A or PDF/UA compliance without independent validator output. `result.conformanceVerified` always remains `false`.

## Local Setup

### 1. Node checks & unit tests (no Python required)

```bash
npm ci
npm run build            # rebuild ridulian.mjs from src/ and demo/standalone.html
npm run check            # syntax check ridulian.mjs & src/index.mjs
npm run check:bundle     # verify ridulian.mjs matches src/
npm run check:standalone # verify demo/standalone.html matches demo/demo.html + ridulian.mjs
npm run typecheck        # strict tsc check on ridulian.d.mts + examples/minimal-ts
npm run test:unit        # P0 writer/security/WASM tests + bundle export parity
npm run benchmark        # page-operation interval index microbenchmark
```

### 2. Browser, visual, WASM, and veraPDF suites

```bash
python -m venv .venv
# Linux/macOS: source .venv/bin/activate
# Windows PowerShell: .\.venv\Scripts\Activate.ps1
pip install -r tests/requirements-dev.txt
python -m playwright install chromium firefox webkit
```

System packages (Debian/Ubuntu example):
```bash
sudo apt-get install poppler-utils qpdf libharfbuzz0b fonts-dejavu-core fonts-noto-core ghostscript
```

Run individual test groups:
```bash
python tests/run-tests.py                     # 8 inherited baseline suites
python tests/p0_browser_wasm_verapdf_test.py  # Demo CSP, real HarfBuzz/WOFF2 WASM, veraPDF 2b
python tests/p1_fidelity_tagging_test.py      # Stacking, transforms, opacity, clipping, tables, tagging
python tests/cross_browser_test.py            # Chromium, Firefox, WebKit + standalone file:// parity
python tests/site_demo_test.py                # GitHub Pages live demo presets & CSP sandbox
python bench/e2e_benchmark.py                 # End-to-end stage timing & memory benchmark
```

## How to Add a Rendering Fixture

1. Add a minimal, self-contained HTML/CSS fixture in `tests/p1_fidelity_tagging_test.py` (or a new file in `tests/`) with fixed dimensions and explicit colors.
2. First run the test against unmodified `src/` to verify the test fails and reproduces the defect.
3. Capture both a Playwright element screenshot (`device_scale_factor=1`) and a PyMuPDF rasterization (`Matrix(4/3, 4/3)`), compute whole-image MAE and 4×4 tile regional MAE, and verify selectable text via `doc[0].get_text()`.
4. Implement the native PDF vector fix in `src/`, run `npm run build`, and verify both the new fixture and all existing suites pass without loosening any existing thresholds.
5. Keep `baseline/` untouched.
