---
name: Bug report
about: Report a rendering, PDF syntax, font, WASM, or security issue in Ridulian
title: "[Bug]: "
labels: bug
---

## Summary
A clear and concise description of the bug.

## Minimal Reproduction
Provide minimal self-contained HTML/CSS + `renderPDF` options (no external private URLs or proprietary font binaries):

```js
import { renderPDF } from 'ridulian-pdf';
```

## Expected vs Actual Behavior
- **Expected**:
- **Actual**:

## Environment
- Ridulian version (`ridulian-pdf`):
- Browser & version (Chromium / Firefox / WebKit):
- Optional WASM adapters (`harfbuzzjs` / `wawoff2` versions, if used):
- PDF viewer / validator (`veraPDF`, `qpdf`, `PyMuPDF`, Acrobat, Chrome PDFium):
