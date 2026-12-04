"""P1.4 & P2.3 Cross-Browser Compatibility (Chromium, Firefox, WebKit) and Standalone/Served Demo Parity Suite."""
import base64, http.server, json, os, pathlib, shutil, socketserver, sys, threading
import numpy as np
from PIL import Image
try:
    import pymupdf as fitz
except ImportError:
    import fitz
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else ROOT / 'test-output' / 'cross-browser')
OUT.mkdir(parents=True, exist_ok=True)

FONT_PATH = pathlib.Path(os.environ.get('DOMPDF_FONT', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'))
FONT_BYTES = FONT_PATH.read_bytes() if FONT_PATH.is_file() else b''


class CORSFontHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def end_headers(self):
        if self.path.startswith('/cors-font/'):
            self.send_header('Access-Control-Allow-Origin', '*')
        super().end_headers()

    def do_GET(self):
        if self.path.startswith('/cors-font/test.ttf') and FONT_BYTES:
            self.send_response(200)
            self.send_header('Content-Type', 'font/ttf')
            self.send_header('Content-Length', str(len(FONT_BYTES)))
            self.end_headers()
            self.wfile.write(FONT_BYTES)
            return
        return super().do_GET()

    def log_message(self, fmt, *args):
        pass


class ThreadedServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    allow_reuse_address = True


def main():
    main_srv = ThreadedServer(('127.0.0.1', 0), CORSFontHandler)
    cors_srv = ThreadedServer(('127.0.0.1', 0), CORSFontHandler)
    threading.Thread(target=main_srv.serve_forever, daemon=True).start()
    threading.Thread(target=cors_srv.serve_forever, daemon=True).start()
    base_url = f'http://127.0.0.1:{main_srv.server_address[1]}'
    cors_url = f'http://127.0.0.1:{cors_srv.server_address[1]}'

    report = {'engines': {}, 'standalone_demo': {}}

    try:
        with sync_playwright() as pw:
            for engine_name in ['chromium', 'firefox', 'webkit']:
                launcher = getattr(pw, engine_name)
                launch_kwargs = {'args': ['--no-sandbox']} if engine_name == 'chromium' else {}
                browser = launcher.launch(**launch_kwargs)
                version = browser.version
                page = browser.new_page(viewport={'width': 760, 'height': 480}, device_scale_factor=1)
                page.goto(f'{base_url}/demo/demo.html')

                # Exercise feature detection, CORS font fetch, viewport check, native & fit modes, and CompressionStream fallback
                res = page.evaluate(
                    '''async ({baseUrl, corsUrl, hasFont}) => {
                        const { renderPDF, compilePDFAsync, captureDOM } = await import(`${baseUrl}/ridulian.mjs`);
                        const hasCompressionStream = typeof globalThis.CompressionStream === 'function';
                        const hasDecompressionStream = typeof globalThis.DecompressionStream === 'function';
                        const fontRule = hasFont
                          ? `@font-face { font-family: "CorsSans"; src: url("${corsUrl}/cors-font/test.ttf") format("truetype"); }`
                          : '';
                        document.documentElement.lang = 'en-US';
                        document.body.innerHTML = `
                          <style>
                            ${fontRule}
                            * { box-sizing: border-box; }
                            body { margin: 0; background: #fff; font-family: ${hasFont ? '"CorsSans",' : ''} Arial, sans-serif; color: #173c56; }
                            #card { width: 520px; height: 280px; padding: 20px; background: #ffffff; }
                            header { padding: 14px; border-radius: 10px; background: linear-gradient(90deg, rgb(24,60,86), rgb(35,109,130)); color: #fff; }
                            .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin: 14px 0; }
                            .box { padding: 12px; background: #e5eef5; border-radius: 8px; border: 2px solid #236d82; }
                          </style>
                          <article id="card">
                            <header><h1 style="margin:0;font-size:22px">Cross-Browser Compiler Check</h1></header>
                            <div class="grid">
                              <div class="box">Scale Modes &amp; CORS Fonts</div>
                              <div class="box">${hasFont ? 'Ελληνικά café' : 'Vector graphics'}</div>
                            </div>
                            <svg width="160" height="44" viewBox="0 0 160 44" aria-label="Shapes">
                              <rect x="2" y="6" width="56" height="32" rx="6" fill="#236d82"/>
                              <circle cx="90" cy="22" r="16" fill="#e5a030"/>
                            </svg>
                          </article>`;
                        await document.fonts.ready;

                        // 1. Viewport validation check
                        let viewportMismatchCaught = false;
                        try {
                          await renderPDF({ source: document.querySelector('#card'), viewport: { width: 9999 } });
                        } catch (e) {
                          viewportMismatchCaught = /Viewport mismatch/i.test(e.message);
                        }
                        const viewportMatch = await renderPDF({
                          source: document.querySelector('#card'),
                          viewport: { width: window.innerWidth },
                          page: { format: [520 * 0.75, 280 * 0.75], margin: 0 },
                          scale: 'native',
                          tagged: true
                        });

                        // 2. Scale 'fit' mode
                        const fitPdf = await renderPDF({
                          source: document.querySelector('#card'),
                          page: { format: 'A4', margin: 24 },
                          scale: 'fit'
                        });

                        // 3. Simulated missing CompressionStream fallback
                        const savedCS = globalThis.CompressionStream;
                        let fallbackWarnings = [];
                        let uncompressedBytesLen = 0;
                        try {
                          delete globalThis.CompressionStream;
                          const ir = await captureDOM(document.querySelector('#card'));
                          const unc = await compilePDFAsync(ir, { compress: true });
                          fallbackWarnings = unc.warnings;
                          uncompressedBytesLen = unc.bytes.length;
                        } finally {
                          if (savedCS) globalThis.CompressionStream = savedCS;
                        }

                        return {
                          features: { hasCompressionStream, hasDecompressionStream },
                          viewportMismatchCaught,
                          nativeBytes: Array.from(viewportMatch.bytes),
                          fitBytesLen: fitPdf.bytes.length,
                          uncompressedBytesLen,
                          fallbackWarnings,
                          warnings: viewportMatch.warnings
                        };
                    }''',
                    {'baseUrl': base_url, 'corsUrl': cors_url, 'hasFont': bool(FONT_BYTES)}
                )

                assert res['viewportMismatchCaught'], f'{engine_name}: viewport mismatch check failed'
                assert any('CompressionStream unavailable' in w for w in res['fallbackWarnings']), res['fallbackWarnings']

                browser_png = OUT / f'{engine_name}-browser.png'
                pdf_png = OUT / f'{engine_name}-pdf.png'
                diff_png = OUT / f'{engine_name}-diff.png'
                pdf_path = OUT / f'{engine_name}-native.pdf'

                page.locator('#card').screenshot(path=str(browser_png))
                pdf_bytes = bytes(res['nativeBytes'])
                pdf_path.write_bytes(pdf_bytes)

                doc = fitz.open(stream=pdf_bytes, filetype='pdf')
                assert len(doc) == 1
                txt = doc[0].get_text()
                assert 'Cross-Browser Compiler Check' in txt, f'{engine_name} text mismatch: {txt!r}'
                if FONT_BYTES:
                    assert 'Ελληνικά' in txt, f'{engine_name} CORS font Unicode text missing: {txt!r}'

                doc[0].get_pixmap(matrix=fitz.Matrix(4 / 3, 4 / 3), alpha=False).save(str(pdf_png))
                a = np.asarray(Image.open(browser_png).convert('RGB'), dtype=float)
                b = np.asarray(Image.open(pdf_png).convert('RGB'), dtype=float)
                mae = float(np.abs(a - b).mean())
                Image.fromarray(np.abs(a - b).astype('uint8')).save(str(diff_png))
                assert mae < 6.0, f'{engine_name} MAE too high: {mae}'

                report['engines'][engine_name] = {
                    'version': version,
                    'features': res['features'],
                    'viewport_validation': True,
                    'cors_font_fetch': bool(FONT_BYTES),
                    'compression_fallback_verified': True,
                    'native_pdf_bytes': len(pdf_bytes),
                    'fit_pdf_bytes': res['fitBytesLen'],
                    'mean_absolute_rgb_error': round(mae, 3),
                    'warnings': res['warnings']
                }
                browser.close()

            # Verify both served demo.html (HTTP) and direct file:// standalone.html export identically
            browser = pw.chromium.launch(args=['--no-sandbox'])
            p1 = browser.new_page(viewport={'width': 1200, 'height': 800})
            p1.goto(f'{base_url}/demo/demo.html')
            served_res = p1.evaluate('async () => { const r = await window.testExport(); return { pages: r.pages, len: r.bytes.length }; }')

            p2 = browser.new_page(viewport={'width': 1200, 'height': 800})
            p2.goto((ROOT / 'demo' / 'standalone.html').resolve().as_uri())
            file_res = p2.evaluate('async () => { const r = await window.testExport(); return { pages: r.pages, len: r.bytes.length }; }')
            browser.close()

            assert served_res['pages'] == file_res['pages'] >= 1
            assert abs(served_res['len'] - file_res['len']) < 64, (served_res, file_res)
            report['standalone_demo'] = {
                'served_demo': served_res,
                'direct_file_standalone': file_res,
                'parity_verified': True
            }
    finally:
        main_srv.shutdown()
        main_srv.server_close()
        cors_srv.shutdown()
        cors_srv.server_close()

    (OUT / 'cross-browser-report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
