/**
 * TypeScript declarations for Ridulian (`ridulian-pdf`) v1.1.0 — Browser-native vector HTML/CSS-to-PDF compiler.
 * MIT License. Zero mandatory runtime dependencies.
 */

export type BinaryData = Uint8Array | ArrayBuffer | ArrayBufferView;

export type RGBAColor = [r: number, g: number, b: number, a: number];

export type AffineMatrix2D = [a: number, b: number, c: number, d: number, e: number, f: number];

export type CornerRadiusPair = [rx: number, ry: number];

export type BoxCornerRadii = [
  topLeft: CornerRadiusPair,
  topRight: CornerRadiusPair,
  bottomRight: CornerRadiusPair,
  bottomLeft: CornerRadiusPair
];

export interface GeometryBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ClipRegion extends GeometryBox {
  radius?: number;
  corners?: BoxCornerRadii;
  path?: string;
  evenodd?: boolean;
  ctm?: AffineMatrix2D;
  invCtm?: AffineMatrix2D;
}

export interface BaseIROperation extends GeometryBox {
  clips: ClipRegion[];
  opacity?: number;
  owner?: number | null;
  ctm?: AffineMatrix2D;
  lx?: number;
  ly?: number;
  lw?: number;
  lh?: number;
}

export interface FillOperation extends BaseIROperation {
  type: 'fill';
  color: RGBAColor;
  radius: number;
  corners?: BoxCornerRadii;
}

export interface PathOperation extends BaseIROperation {
  type: 'path';
  path: string;
  matrix: AffineMatrix2D;
  fill: RGBAColor;
  stroke: RGBAColor;
  strokeWidth: number;
  fillOpacity?: number;
  strokeOpacity?: number;
  dash?: number[];
  dashOffset?: number;
  lineCap?: 0 | 1 | 2;
  lineJoin?: 0 | 1 | 2;
  evenodd?: boolean;
}

export interface GradientStop {
  c: RGBAColor;
  t: number;
}

export interface GradientOperation extends BaseIROperation {
  type: 'gradient';
  kind?: 2 | 3;
  stops: GradientStop[];
  coords: number[];
  radius: number;
  corners?: BoxCornerRadii;
}

export interface ShapedGlyph {
  /** TrueType glyph ID (`0 <= id < numGlyphs`). */
  id: number;
  /** Horizontal offset in CSS pixels from the left edge of the shaped run. */
  x: number;
  /** Vertical offset in CSS pixels (positive UP from baseline). */
  y: number;
}

export interface TextOperation extends BaseIROperation {
  type: 'text';
  value: string;
  baseline: number;
  size: number;
  font: string;
  fontFamily?: string;
  fontWeight?: string;
  fontStyle?: string;
  color: RGBAColor;
  direction?: 'ltr' | 'rtl' | string;
  language?: string;
  shapeRun?: boolean;
  glyphs?: ShapedGlyph[];
}

export interface ImageOperation extends BaseIROperation {
  type: 'image';
  /** Base64-encoded JPEG stream payload. */
  data: string;
  width: number;
  height: number;
}

export interface LinkOperation extends BaseIROperation {
  type: 'link';
  url: string;
  label?: string;
}

export interface GroupOperation extends BaseIROperation {
  type: 'group';
  opacity: number;
  ops: IROperation[];
}

export type IROperation =
  | FillOperation
  | PathOperation
  | GradientOperation
  | TextOperation
  | ImageOperation
  | LinkOperation
  | GroupOperation;

export type SemanticRole =
  | 'Document'
  | 'Part'
  | 'Art'
  | 'Sect'
  | 'Div'
  | 'BlockQuote'
  | 'Caption'
  | 'H'
  | 'H1'
  | 'H2'
  | 'H3'
  | 'H4'
  | 'H5'
  | 'H6'
  | 'P'
  | 'L'
  | 'LI'
  | 'Lbl'
  | 'LBody'
  | 'Table'
  | 'THead'
  | 'TBody'
  | 'TFoot'
  | 'TR'
  | 'TH'
  | 'TD'
  | 'Span'
  | 'Quote'
  | 'Note'
  | 'Reference'
  | 'Code'
  | 'Link'
  | 'Figure'
  | 'Formula';

export interface SemanticNode {
  id: number;
  role: SemanticRole;
  parent: number | null;
  kids: number[];
  lang?: string;
  alt?: string;
  scope?: 'Row' | 'Column' | 'Both';
  rowSpan?: number;
  colSpan?: number;
  elemId?: string;
  headers?: string[];
}

export interface SemanticIR {
  nodes: SemanticNode[];
  lang: string;
  issues: string[];
}

export interface DocumentIR {
  width: number;
  height: number;
  ops: IROperation[];
  keepTogether?: GeometryBox[];
  warnings: string[];
  semantic?: SemanticIR;
}

export type PageFormat = 'A4' | 'Letter' | [widthPt: number, heightPt: number];

export interface PageOptions {
  format?: PageFormat;
  margin?: number;
  orientation?: 'portrait' | 'landscape';
}

export type ScaleMode = 'fit' | 'native';

export type DocumentStandard = 'PDF-1.7' | 'PDF-2.0' | 'PDF/A-2b';

export interface DocumentMetadata {
  title?: string;
  author?: string;
  subject?: string;
  created?: string | number | Date;
}

export interface ViewportConstraint {
  width: number;
  height?: number;
}

export interface ShaperInput {
  text: string;
  font: Uint8Array;
  size: number;
  direction?: string;
  language?: string;
  width?: number;
}

export type ShaperCallback = (input: ShaperInput) => ShapedGlyph[] | Promise<ShapedGlyph[]>;

export type WOFF2DecoderCallback = (woff2Bytes: Uint8Array) => BinaryData | Promise<BinaryData>;

export type FontInputMap = Record<string, BinaryData>;

export type ResolvedFontMap = Record<string, Uint8Array>;

export interface FetchFontResponse {
  ok: boolean;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export type FetchFontCallback = (url: string) => Promise<FetchFontResponse>;

/** Compatible with `harfbuzzjs` v1+ ESM namespace or `hbjs` factory object. */
export interface HarfBuzzClassModule {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  Blob: new (data: any) => any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  Face: new (blob: any, index?: number) => any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  Font: new (face: any) => { setScale(xScale: number, yScale: number): void };
  Buffer: new () => {
    addText(text: string): void;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    setDirection(dir: any): void;
    setLanguage?(lang: string): void;
    guessSegmentProperties?(): void;
    getGlyphInfos(): ReadonlyArray<{ codepoint: number }>;
    getGlyphPositions(): ReadonlyArray<{
      xAdvance: number;
      yAdvance: number;
      xOffset: number;
      yOffset: number;
    }>;
    destroy?(): void;
  };
  Direction?: {
    readonly LTR: number;
    readonly RTL: number;
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  shape(font: any, buffer: any): void;
}

export interface HarfBuzzFactoryModule {
  createBlob(data: Uint8Array): { destroy?(): void };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  createFace(blob: any, index?: number): { destroy?(): void };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  createFont(face: any): { setScale(xScale: number, yScale: number): void; destroy?(): void };
  createBuffer(): {
    addText(text: string): void;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    setDirection(dir: any): void;
    setLanguage?(lang: string): void;
    guessSegmentProperties?(): void;
    json(): ReadonlyArray<{ g: number; ax: number; ay: number; dx: number; dy: number }>;
    destroy?(): void;
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  shape(font: any, buffer: any): void;
}

export type HarfBuzzModuleInput =
  | HarfBuzzClassModule
  | HarfBuzzFactoryModule
  | { default: HarfBuzzClassModule | HarfBuzzFactoryModule };

/** Compatible with `wawoff2`, `wawoff2/decompress.js`, or any `{ decompress(bytes) }` object. */
export type WOFF2ModuleInput =
  | WOFF2DecoderCallback
  | { decompress: WOFF2DecoderCallback }
  | { default: WOFF2DecoderCallback | { decompress: WOFF2DecoderCallback } };

export interface CaptureDOMOptions {
  strict?: boolean;
  shapeRuns?: boolean;
  tagged?: boolean;
  maxOperations?: number;
}

export interface DecodeFontOptions {
  woff2Decoder?: WOFF2DecoderCallback;
}

export interface ResolveFontsOptions {
  fontData?: FontInputMap;
  fetchFont?: FetchFontCallback;
  autoFonts?: boolean;
  woff2Decoder?: WOFF2DecoderCallback;
  fallbackFonts?: string[];
}

export interface RunningHeaderFooterOptions {
  /** Text template supporting `{page}` and `{pages}` tokens (e.g. `"Page {page} of {pages}"`). */
  text: string;
  /** Horizontal alignment within printable margins (default: `'center'`). */
  align?: 'left' | 'center' | 'right';
  /** Font size in PDF points (default: `9`). */
  fontSize?: number;
  /** Font key from `fontData` or standard Type 1 font name (default: `'Helvetica'`). */
  font?: string;
  /** Text color as CSS `#rrggbb`/`rgb(...)` string or normalized `[r, g, b]` tuple. */
  color?: string | [r: number, g: number, b: number];
  /** Vertical inset from page edge in PDF points (default: `Math.max(8, margin * 0.45)`). */
  offset?: number;
  /** Omit header/footer on page 1 (default: `false`). */
  skipFirstPage?: boolean;
}

export interface CompilePDFOptions {
  page?: PageOptions;
  scale?: ScaleMode;
  strict?: boolean;
  fontData?: FontInputMap;
  smartPagination?: boolean;
  subsetFonts?: boolean;
  standard?: DocumentStandard;
  metadata?: DocumentMetadata;
  iccProfile?: BinaryData;
  documentId?: string;
  tagged?: boolean;
  language?: string;
  /** Opt-in running page header supporting `{page}` and `{pages}` tokens. */
  header?: string | RunningHeaderFooterOptions;
  /** Opt-in running page footer supporting `{page}` and `{pages}` tokens. */
  footer?: string | RunningHeaderFooterOptions;
  maxPages?: number;
  maxOperations?: number;
}

export interface CompilePDFAsyncOptions extends CompilePDFOptions {
  compress?: boolean;
}

export interface RenderPDFOptions extends CompilePDFAsyncOptions {
  source: Element;
  viewport?: ViewportConstraint;
  autoFonts?: boolean;
  fetchFont?: FetchFontCallback;
  woff2Decoder?: WOFF2DecoderCallback;
  shaper?: ShaperCallback;
  harfbuzz?: HarfBuzzModuleInput | Promise<HarfBuzzModuleInput>;
  woff2?: WOFF2ModuleInput | Promise<WOFF2ModuleInput>;
  fallbackFonts?: string[];
}

export interface RenderPDFResult {
  /** Requested document standard profile (`'PDF-1.7'`, `'PDF-2.0'`, or `'PDF/A-2b'`). */
  standard: DocumentStandard;
  /**
   * Always `false`: Ridulian does not embed an external ISO validator.
   * Validate generated archival/accessibility files independently (e.g., veraPDF).
   */
  conformanceVerified: false;
  /** Whether PDF structure tagging (`StructTreeRoot`, `MCID`, `ParentTree`) was emitted. */
  tagged: boolean;
  /** Detected semantic/accessibility mapping warnings when `tagged: true`. */
  accessibilityWarnings: string[];
  /** Raw serialized PDF binary bytes. */
  bytes: Uint8Array;
  /** Browser `Blob` (`application/pdf`) wrapping `bytes`. */
  blob: Blob;
  /** Rendering, CSS, or font coverage warnings encountered during capture/compilation. */
  warnings: string[];
  /** Total page count in the generated PDF. */
  pages: number;
  /** Trigger a browser file download for the generated PDF. */
  download(filename?: string): void;
}

export function captureDOM(root: Element, options?: CaptureDOMOptions): Promise<DocumentIR>;

export function decodeFont(input: BinaryData, options?: DecodeFontOptions): Promise<Uint8Array>;

export function subsetTrueType(
  input: BinaryData,
  characters: Iterable<string>,
  glyphIDs?: Iterable<number>
): Uint8Array;

export function resolveFonts(
  ir: DocumentIR,
  doc: Document | null,
  options?: ResolveFontsOptions
): Promise<ResolvedFontMap>;

export function shapeIR(
  ir: DocumentIR,
  fonts: ResolvedFontMap,
  shaper: ShaperCallback
): Promise<DocumentIR>;

export function indexPageOperations<T extends GeometryBox>(
  ops: readonly T[],
  slices: ReadonlyArray<readonly [top: number, bottom: number]>
): T[][];

export function compilePDF(ir: DocumentIR, options?: CompilePDFOptions): RenderPDFResult;

export function compilePDFAsync(ir: DocumentIR, options?: CompilePDFAsyncOptions): Promise<RenderPDFResult>;

export function renderPDF(options: RenderPDFOptions): Promise<RenderPDFResult>;

export function createHarfBuzzShaper(hb: HarfBuzzModuleInput): ShaperCallback;

export function createWOFF2Decoder(module: WOFF2ModuleInput): WOFF2DecoderCallback;
