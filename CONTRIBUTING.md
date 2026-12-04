# Contributing to Ridulian (`ridulian-pdf`)

Thank you for your interest in contributing to **Ridulian**!

## Architectural Principles

1. **Zero mandatory runtime dependencies**: Keep `ridulian.mjs` dependency-free (`dependencies` in `package.json` must remain absent). Optional integrations (such as `harfbuzzjs` and `wawoff2`) are passed explicitly by callers.
2. **Vector-first native PDF compilation**: Never substitute full-page screenshots, canvas rasterization, `printToPDF`, or external PDF writers for the native PDF compiler.
3. **No bundled font or ICC binaries**: Never commit standalone `.ttf`, `.otf`, `.woff`, `.woff2`, `.icc`, or `.icm` files to the repository or release packages. Tests load locally installed system/open-source fixtures via environment variables (`DOMPDF_FONT`, `DOMPDF_ICC`, etc.) or synthesize minimal fonts in memory.
4. **Honest conformance reporting**: Never claim PDF/A or PDF/UA compliance without independent validator evidence (e.g., `veraPDF`). Runtime `conformanceVerified` remains `false`.

## Development Workflow

```bash
# Install Node devDependencies (TypeScript + optional WASM test adapters)
npm ci

# Run syntax, standalone demo parity, strict TypeScript, JS example, and P0 security/writer unit tests
npm run check
npm run check:standalone
npm run typecheck
node examples/minimal-js/example.mjs
npm run test:unit
npm run benchmark
```

For browser integration, visual regression, WASM shaping, cross-browser, and `veraPDF` suites:

```bash
python -m venv .venv
# Activate .venv, then:
pip install -r requirements-dev.txt
python -m playwright install chromium firefox webkit

python run-tests.py
python tests/p0_browser_wasm_verapdf_test.py
python tests/p1_fidelity_tagging_test.py
python tests/cross_browser_test.py
```

## Pull Request Checklist

- Add a failing test reproducing any bug before implementing the fix.
- If you modify `ridulian.mjs` or `demo.html`, regenerate `standalone.html` with `npm run build:standalone`.
- Update `ridulian.d.mts` if public types or options change, and verify `npm run typecheck`.
- Keep historical reference reports in `baseline/` untouched; write regenerated reports separately.
- Verify `npm pack --dry-run` contains only runtime package files and zero font/ICC binaries.
