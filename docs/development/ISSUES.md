# Good First Issues & Roadmap Drafts

These issue drafts are derived directly from the **Partial** and **Not supported** rows of the [Support Matrix](../../README.md#support-matrix). Each is scoped to preserve Ridulian's zero-dependency, vector-first architecture.

---

### 1. Support CSS `break-before` and `break-after` page breaks
- **Labels**: `enhancement`, `good first issue`, `layout`
- **Area**: `src/capture/dom.mjs`, `src/layout/pagination.mjs`
- **Description**: Currently `captureDOM` only honors `break-inside: avoid | avoid-page`. Capture `break-before: page` and `break-after: page` (and legacy `page-break-before: always` / `page-break-after: always`) as forced vertical break coordinates in `DocumentIR`, and apply them inside `pageSlices()`.
- **Acceptance criteria**: Unit test + Playwright multi-page fixture verifying forced breaks before/after sections, with zero regression on `smartPagination`.

### 2. Repeat `<thead>` header rows at the top of continued table pages
- **Labels**: `enhancement`, `layout`, `tables`
- **Area**: `src/capture/dom.mjs`, `src/writer/compile.mjs`
- **Description**: Multi-page tables currently keep `<tr>` rows intact across page boundaries, but do not repeat `<thead>` on continuation pages. Record table bounds and `<thead>` operation ranges in `DocumentIR`, and translate/re-emit the header rows at the top of continuation slices (tagged as `/Artifact` on repeated pages so screen readers don't duplicate headers).
- **Acceptance criteria**: Multi-page 35-row table fixture shows visible `<thead>` on pages 2–4 while keeping logical text extraction clean.

### 3. Support internal `#anchor` fragment links as PDF `/GoTo` destinations
- **Labels**: `enhancement`, `good first issue`, `links`
- **Area**: `src/capture/dom.mjs`, `src/writer/compile.mjs`
- **Description**: External `http:`, `https:`, and `mailto:` links emit `/URI` annotations, while internal `<a href="#section-2">` links are currently omitted. Capture target element `(id → { x, y })` positions during `captureDOM`, resolve which page slice contains each target `y`, and emit `/A << /S /GoTo /D [pageRef /XYZ left top null] >>` annotations.
- **Acceptance criteria**: Multi-page TOC fixture with clickable internal links verified with PyMuPDF `page.get_links()` and `qpdf --check`.

### 4. Support SVG `<path>` elliptical arc (`A` / `a`) commands
- **Labels**: `enhancement`, `good first issue`, `svg`
- **Area**: `src/capture/svg.mjs`
- **Description**: `svgCapture` supports `M, L, H, V, C, S, Q, T, Z`, but emits `Unsupported SVG geometry: path` for elliptical arc commands (`A` / `a`, commonly used in pie/donut charts and icons). Implement SVG-spec endpoint-to-center arc parameterization and approximate arcs with cubic Bézier (`c`) segments.
- **Acceptance criteria**: SVG pie/donut chart fixture with `A`/`a` commands renders with visual MAE `< 2.0` and zero warnings.

### 5. Support CSS `object-fit: contain` and `object-fit: cover` for `<img>`
- **Labels**: `enhancement`, `good first issue`, `images`
- **Area**: `src/capture/dom.mjs`
- **Description**: Currently `<img>` elements with `object-fit: contain | cover | none` warn and stretch as `fill`. Compute source/destination crop rectangles from `naturalWidth`/`naturalHeight` vs element box dimensions (and `object-position`), clipping or scaling cleanly without distorting aspect ratio.
- **Acceptance criteria**: Visual fixture comparing `contain` and `cover` `<img>` elements against Chromium screenshot with MAE `< 2.0` and zero warnings.

### 6. Support basic CSS `::before` and `::after` plain-text `content`
- **Labels**: `enhancement`, `good first issue`, `capture`
- **Area**: `src/capture/dom.mjs`
- **Description**: `::before` and `::after` pseudo-elements with string `content: "Note: "` currently warn and are omitted. Measure and emit static quoted string `content` values using computed pseudo-element typography and parent box edges (continuing to warn on `attr()`, `counter()`, and `url()`).
- **Acceptance criteria**: Visual + text-extraction fixture for badges/labels using `::before` / `::after` string content.

### 7. Support semi-transparent CSS gradient color stops via PDF Soft Mask (`/SMask`)
- **Labels**: `enhancement`, `paint`
- **Area**: `src/paint/gradients.mjs`, `src/writer/compile.mjs`
- **Description**: `gradient()` currently rejects gradients containing `rgba(..., a < 1)` stops. Emit a parallel grayscale alpha shading inside a Form XObject `/SMask << /S /Luminosity ... >>` so gradients fading to `transparent` render natively in PDF.
- **Acceptance criteria**: Overlay gradient fixture (`linear-gradient(to bottom, rgba(24,60,86,0), rgba(24,60,86,1))`) passes visual MAE `< 2.0` and `qpdf --check`.

### 8. Support SVG `<text>` and `<tspan>` elements
- **Labels**: `enhancement`, `svg`
- **Area**: `src/capture/svg.mjs`
- **Description**: Axis labels and chart annotations inside `<svg><text>` are currently skipped with a warning. Capture `<text>`/`<tspan>` positions via `getScreenCTM()` and font styles, emitting selectable PDF text operations.
- **Acceptance criteria**: Labeled SVG bar chart fixture preserves selectable axis text in `pdftotext` and passes visual comparison.

### 9. Support non-uniform rounded border strokes
- **Labels**: `enhancement`, `paint`
- **Area**: `src/capture/dom.mjs`
- **Description**: When an element has `border-radius > 0` AND different border widths/colors on each side (e.g., `border-left: 4px solid #236d82; border-radius: 8px`), Ridulian currently approximates borders as rectangular edges with a warning. Emit clipped inner/outer rounded ring fills or quadrant stroke paths.
- **Acceptance criteria**: Callout card with left accent border + `border-radius` renders cleanly with MAE `< 2.0` and zero warnings.

### 10. Support `box-shadow` approximation option or native soft-mask shadow
- **Labels**: `enhancement`, `paint`
- **Area**: `src/paint/`, `src/writer/compile.mjs`
- **Description**: `box-shadow` currently warns and is omitted. For zero-blur (`blur === 0`) offset/spread shadows, emit an exact native vector fill behind the element; optionally investigate feathered radial/axial shading or opt-in soft-mask blur for blurred shadows while keeping `strict: true` honest.
- **Acceptance criteria**: Hard-edge `box-shadow: 4px 4px 0 #183c56` renders natively with zero warnings.
