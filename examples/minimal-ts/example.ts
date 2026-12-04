/**
 * Minimal TypeScript usage example exercising all public Ridulian (`ridulian-pdf`) exports and strict types.
 */
import {
  renderPDF,
  captureDOM,
  resolveFonts,
  decodeFont,
  subsetTrueType,
  shapeIR,
  indexPageOperations,
  compilePDF,
  compilePDFAsync,
  createHarfBuzzShaper,
  createWOFF2Decoder,
  type DocumentIR,
  type RenderPDFOptions,
  type RenderPDFResult,
  type ShaperCallback,
  type WOFF2DecoderCallback
} from '../../ridulian.mjs';
import * as hb from 'harfbuzzjs';
import woff2 from 'wawoff2';

export async function exportTypedDocument(
  element: HTMLElement,
  iccBytes?: Uint8Array
): Promise<RenderPDFResult> {
  const shaper: ShaperCallback = createHarfBuzzShaper(hb);
  const woff2Decoder: WOFF2DecoderCallback = createWOFF2Decoder(woff2);

  const options: RenderPDFOptions = {
    source: element,
    viewport: { width: window.innerWidth },
    page: { format: 'A4', margin: 24, orientation: 'portrait' },
    scale: 'fit',
    strict: false,
    subsetFonts: true,
    autoFonts: true,
    compress: true,
    shaper,
    woff2Decoder,
    standard: iccBytes ? 'PDF/A-2b' : 'PDF-1.7',
    iccProfile: iccBytes,
    tagged: true,
    language: 'en-US',
    metadata: {
      title: 'Typed Report',
      author: 'Ridulian TypeScript Example',
      subject: 'Type-checked native PDF generation'
    }
  };

  const result = await renderPDF(options);
  const isVerified: false = result.conformanceVerified;
  void isVerified;
  return result;
}

export async function lowLevelPipelineExample(
  element: Element,
  rawFont: Uint8Array
): Promise<RenderPDFResult> {
  const decoded: Uint8Array = await decodeFont(rawFont);
  const subset: Uint8Array = subsetTrueType(decoded, ['A', 'B', 'C'], [0]);
  const ir: DocumentIR = await captureDOM(element, { shapeRuns: true, tagged: true });
  const fonts = await resolveFonts(ir, element.ownerDocument, {
    fontData: { CustomSans: subset },
    fallbackFonts: ['CustomSans']
  });
  const shaper = createHarfBuzzShaper(hb);
  await shapeIR(ir, fonts, shaper);
  const buckets = indexPageOperations(ir.ops, [[0, ir.height]]);
  if (buckets.length === 0) throw new Error('Unexpected empty buckets');
  const syncResult: RenderPDFResult = compilePDF(ir, { fontData: fonts, tagged: true });
  void syncResult;
  return compilePDFAsync(ir, { fontData: fonts, tagged: true, compress: true });
}
