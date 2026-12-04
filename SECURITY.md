# Security Model, Trust Boundary & Privacy

## 1. Core Compiler Trust Boundary (`ridulian.mjs`)

- **Input model**: `renderPDF` and `captureDOM` operate on an **already-rendered DOM element** (`Element`) attached to a browser `Document` / `Window`. Ridulian does **not** parse raw HTML strings, execute scripts, or evaluate inline event handlers.
- **Unprivileged execution**: Never render untrusted third-party HTML directly inside a privileged application origin (e.g., an authenticated admin origin or Electron `nodeIntegration` context) merely to pass its DOM to `renderPDF`. Always lay out untrusted HTML inside an isolated, script-disabled `<iframe sandbox>` with a strict Content Security Policy (CSP).
- **Zero hidden network downloads in core**:
  - Optional HarfBuzzJS (`harfbuzz`) and WOFF2 (`woff2`) WASM modules are **never** downloaded implicitly from a CDN; they must be explicitly imported and passed by the caller.
  - When `autoFonts: true` (default), `resolveFonts` inspects accessible `@font-face` rules on `source.ownerDocument` and fetches candidate font URLs (`http:`, `https:`, `data:`, `blob:` only — `file:`, `javascript:`, and other schemes are rejected) via `fetchFont`.
  - To prevent **all** network requests during compilation, pass `autoFonts: false` (supplying fonts explicitly via `fontData`) or provide an allowlisted `fetchFont` callback (e.g., allowing only `data:`/`blob:` or same-origin URLs).

## 2. Hyperlink, CSS, SVG, and PDF Injection Hardening

- **Link URL allowlist**: Both `captureDOM` and `compilePDF` enforce a strict URI scheme allowlist (`http:`, `https:`, `mailto:`). Unsafe schemes (`javascript:`, `data:`, `vbscript:`, `file:`, `blob:`) and URLs containing ASCII control characters (`U+0000`–`U+001F`, `U+007F`) are omitted with a warning during DOM capture and rejected with an error if passed directly in a synthetic IR to `compilePDF`.
- **IR & PDF syntax validation**:
  - Unembedded Type 1 `/BaseFont` names are validated against the 14 standard PDF Type 1 font names to prevent PDF dictionary injection.
  - Vector path strings in `ir.ops` are validated against a strict numeric PDF path grammar (`m`, `l`, `c`, `h`).
  - Semantic structure roles are validated against standard ISO 32000 structure role names; `owner` indices are bounds-checked.
  - XMP metadata fields escape XML entities, replace XML 1.0 illegal control characters, and normalize lone UTF-16 surrogates (`U+D800`–`U+DFFF`) to `U+FFFD`.
  - Real numbers are formatted in bounded fixed-point notation without exponential notation (`e+`/`e-`) or `-0`.

## 3. Resource & Memory Limits

To guard against denial-of-service from malformed fonts, decompression bombs, or pathological DOM trees:

| Guard | Default Limit | Configurable Option |
|---|---|---|
| Maximum font binary / decompressed stream size | 64 MiB | Fixed hard ceiling |
| Maximum WOFF1 table decompressed length | Exact declared `origLength` (≤ 64 MiB) | Streaming reader cancels early on overflow |
| Maximum DOM traversal / semantic nesting depth | 512 levels | Fixed hard ceiling |
| Maximum SVG `<path>` tokens per element | 100,000 tokens | Emits warning & skips path |
| Maximum rasterized `<img>` canvas dimension | 4,096 px per axis | Downscales proportionally |
| Maximum IR operations | 250,000 operations | `maxOperations` |
| Maximum output PDF pages | 1,000 pages | `maxPages` |

## 4. Font Licensing & Embedding Permissions (`OS/2` `fsType`)

- `compilePDF` checks the OpenType `OS/2` `fsType` field in **all** output standards (`PDF-1.7`, `PDF-2.0`, and `PDF/A-2b`):
  - **Restricted License embedding (`0x0002` alone)**: Rejected (`Error: Font embedding restricted by fsType`). Per the OpenType specification, if multiple permission bits are set alongside `0x0004` (Preview & Print) or `0x0008` (Editable), the least restrictive bit governs.
  - **Bitmap embedding only (`0x0200`)**: Rejected for outline embedding.
  - **No subsetting (`0x0100`)**: Rejected when `subsetFonts: true`; caller must pass `subsetFonts: false` or use a font permitting subsetting.

## 5. Demo Sandbox (`demo.html` & `standalone.html`)

- The interactive preview renders editable HTML inside `<iframe sandbox="allow-same-origin" referrerpolicy="no-referrer">` (**without** `allow-scripts`, blocking all script execution).
- Every preview `srcdoc` automatically receives an inline `<meta http-equiv="Content-Security-Policy">` header:
  ```text
  default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:; media-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'
  ```
- In addition, the demo passes a restricted `fetchFont` callback that permits only `data:` and `blob:` URLs, guaranteeing **zero outbound network requests** from pasted HTML or CSS.
