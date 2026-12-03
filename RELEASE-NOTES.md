# Vellum (`vellum-pdf`) v1.0.0 — Release Notes

**Vellum (`vellum-pdf`) v1.0.0** is the first stable open-source release of our zero-dependency, browser-native HTML/CSS/SVG-to-PDF vector compiler (MIT License).

## Highlights

- **Zero Mandatory Runtime Dependencies**: Single pure-ESM core (`dom-pdf.mjs`), ~52 KiB gzipped npm package, full strict TypeScript declarations (`dom-pdf.d.mts`).
- **True Native Vector PDF Compilation**:
  - Full **CSS 2.1 Appendix E stacking contexts** (negative `z-index`, isolated contexts, escaping positioned elements).
  - Native **2D CSS affine transforms** (`rotate`, `scale`, `skew`, `translate`, `transform-origin`) via PDF `cm` matrices with selectable text.
  - Native **isolated PDF Transparency Groups** (`/Subtype /Form` with `/Group << /Type /Group /S /Transparency /CS /DeviceRGB /I true >>`) eliminating per-primitive alpha bleed-through.
  - Percentage & 4-corner elliptical `border-radius`, CSS padding-box `overflow` clipping, `clip-path: inset/ellipse/circle/polygon`, per-line `getClientRects()` wrapped inline backgrounds & hyperlinks, and multi-page `<table>` pagination with zero boundary text duplication.
- **Independently Validated `PDF/A-2b` Archival Candidates**:
  - Verified with **veraPDF 1.30.4** (`--flavour 2b`: **144 passed rules, 0 failed rules**) across single-page, multi-page compressed, multi-page uncompressed, HarfBuzz-shaped, and tagged outputs.
  - Syntax and stream integrity verified with **QPDF 12.4.2**, **Poppler 26.09.0**, and **PyMuPDF 2.2**.
- **Real Browser WASM Integration (`harfbuzzjs` 1.6.4 & `wawoff2` 2.0.1)**:
  - End-to-end verified in browser with Arabic (`0.377` MAE), Devanagari (`0.434` MAE), Latin ligatures (`0.682` MAE), mixed-direction bidi (`2.168` MAE), and missing-glyph partial font fallback (`0.991` MAE).
- **Upgraded Semantic Tagging**:
  - Native list markers captured as `/Lbl` + `/LBody`, `<figure>`/`<figcaption>`, ARIA roles, `<th id>`/`<td headers>` `/Headers` attributes, and `/Link` `/F 4` + `/Contents`.
- **Cross-Browser & Security Hardened**:
  - Verified on **Chromium 159**, **Firefox 159**, and **WebKit 27.2**.
  - All-mode OpenType `OS/2` `fsType` permission enforcement, hardened binary font parser/subsetter, strict link URI scheme allowlist, and CSP-sandboxed `demo.html` / `standalone.html`.

## Release Artifacts

- **npm package tarball**: `vellum-pdf-1.0.0.tgz` (contains runtime module, TypeScript declarations, `LICENSE`, `README.md`, `CHANGELOG.md`, `SECURITY.md`)
- **Complete source archive**: `vellum-pdf-1.0.0-source.zip` (includes full source, demos, test suites, examples, multi-page fixture, CI workflow, untouched v0.9 `baseline/`, and fresh `reports/`)

## Publishing Checklist (for Repository Maintainer)

1. Create the GitHub repository and push `main` + tag `v1.0.0`:
   ```bash
   git remote add origin https://github.com/<your-username>/vellum-pdf.git
   git push -u origin main
   git tag -a v1.0.0 -m "Vellum v1.0.0"
   git push origin v1.0.0
   ```
2. Create a GitHub Release for `v1.0.0` using this file as the release body and attach `vellum-pdf-1.0.0-source.zip` and `vellum-pdf-1.0.0.tgz`.
3. Optionally publish to npm (`vellum-pdf` verified available on npm):
   ```bash
   npm publish --access public
   ```
