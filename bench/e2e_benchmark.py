"""P2.4 End-to-End Performance & Memory Benchmark Suite (Stage Breakdown + Alternative Approach Comparison)."""
import http.server, json, os, pathlib, platform, psutil, socketserver, statistics, sys, threading, time
try:
    import pymupdf as fitz
except ImportError:
    import fitz
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else ROOT / 'test-output' / 'e2e-benchmark')
OUT.mkdir(parents=True, exist_ok=True)

FONT_PATH = pathlib.Path(os.environ.get('DOMPDF_FONT', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'))
FONT_BYTES = FONT_PATH.read_bytes() if FONT_PATH.is_file() else b''


class BenchHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def do_GET(self):
        if self.path.startswith('/bench-font/font.ttf') and FONT_BYTES:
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


def build_doc_html(sections: int, font_url: str) -> str:
    font_rule = f'@font-face {{ font-family: "BenchSans"; src: url("{font_url}") format("truetype"); }}' if font_url else ''
    fam = '"BenchSans", Arial, sans-serif' if font_url else 'Arial, sans-serif'
    blocks = []
    for s in range(1, sections + 1):
        blocks.append(f'''
          <section class="sec">
            <h2>Section {s}: Regional Telemetry Summary</h2>
            <p> Browser-native vector layout benchmark paragraph {s} with selectable Unicode text (Ελληνικά, café) and <a href="https://example.org/sec/{s}">reference link {s}</a>.</p>
            <div class="cards">
              <div class="card">Availability <strong>99.{90 + (s % 9)}%</strong></div>
              <div class="card">Requests <strong>{1200 + s * 37}</strong></div>
              <div class="card">Latency <strong>{12 + (s % 15)} ms</strong></div>
            </div>
          </section>
        ''')
    return f'''<!doctype html><html lang="en-US"><head><meta charset="utf-8"><style>
      {font_rule}
      * {{ box-sizing: border-box; }}
      body {{ margin: 0; background: #fff; font-family: {fam}; color: #182433; font-size: 14px; }}
      #doc {{ width: 760px; padding: 24px; background: #fff; }}
      .sec {{ border-top: 1px solid #ccd6e0; padding: 12px 0; break-inside: avoid; }}
      h2 {{ margin: 0 0 6px; font-size: 18px; color: #14344c; }}
      p {{ margin: 0 0 8px; }}
      .cards {{ display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }}
      .card {{ background: #eef4f8; padding: 10px; border-radius: 6px; border: 1px solid #c5d4e2; }}
    </style></head><body><article id="doc"><h1>End-to-End Benchmark Document</h1>{''.join(blocks)}</article></body></html>'''


def main():
    srv = ThreadedServer(('127.0.0.1', 0), BenchHandler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base_url = f'http://127.0.0.1:{srv.server_address[1]}'
    font_url = f'{base_url}/bench-font/font.ttf' if FONT_BYTES else ''
    proc = psutil.Process(os.getpid())

    results = {
        'environment': {
            'os': f'{platform.system()} {platform.release()} ({platform.machine()})',
            'cpu_count_logical': os.cpu_count(),
            'python': platform.python_version(),
        },
        'workloads': [],
        'comparison_methodology_notes': (
            'Ridulian runs purely inside the browser tab with zero server/CDP privilege, producing selectable text, '
            'embedded subset TrueType fonts, hyperlinks, and optional structure tags. '
            'Chromium CDP printToPDF (page.pdf) is a native C++/Skia browser host API unavailable to unprivileged web JS. '
            'Raster canvas-to-PDF (simulated html2canvas+jsPDF workflow) renders the DOM to bitmap JPEG slices, losing '
            'text selectability/searchability, hyperlinks, accessibility tags, and resolution independence.'
        )
    }

    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(args=['--no-sandbox', '--enable-precise-memory-info'])
            results['environment']['chromium'] = browser.version
            page = browser.new_page(viewport={'width': 820, 'height': 900}, device_scale_factor=1)

            for label, section_count in [('small_1p', 3), ('medium_8p', 36), ('large_25p', 120)]:
                page.goto(f'{base_url}/demo/demo.html')
                html = build_doc_html(section_count, font_url)
                page.set_content(html)
                page.evaluate('() => document.fonts.ready')

                # Run 3 iterations in browser, taking median of each stage
                stage_runs = page.evaluate(
                    '''async ({baseUrl, useShaper}) => {
                        const { captureDOM, resolveFonts, shapeIR, compilePDFAsync, createHarfBuzzShaper } = await import(`${baseUrl}/ridulian.mjs`);
                        const hb = useShaper ? await import(`${baseUrl}/node_modules/harfbuzzjs/dist/index.mjs`) : null;
                        const shaper = hb ? createHarfBuzzShaper(hb) : null;
                        const el = document.querySelector('#doc');
                        const runs = [];
                        for (let iter = 0; iter < 3; iter++) {
                          const heapBefore = performance.memory ? performance.memory.usedJSHeapSize : null;
                          const t0 = performance.now();
                          const ir = await captureDOM(el, { shapeRuns: Boolean(shaper), tagged: true });
                          const t1 = performance.now();
                          const fonts = await resolveFonts(ir, document, { autoFonts: true });
                          const t2 = performance.now();
                          if (shaper) await shapeIR(ir, fonts, shaper);
                          const t3 = performance.now();
                          const pdf = await compilePDFAsync(ir, {
                            fontData: fonts,
                            page: { format: 'A4', margin: 24 },
                            scale: 'fit',
                            compress: true,
                            tagged: true,
                            language: 'en-US',
                            metadata: { title: 'Benchmark' }
                          });
                          const t4 = performance.now();
                          const heapAfter = performance.memory ? performance.memory.usedJSHeapSize : null;
                          runs.push({
                            capture_ms: +(t1 - t0).toFixed(2),
                            resolve_ms: +(t2 - t1).toFixed(2),
                            shape_ms: +(t3 - t2).toFixed(2),
                            compile_ms: +(t4 - t3).toFixed(2),
                            total_ms: +(t4 - t0).toFixed(2),
                            pages: pdf.pages,
                            ops: ir.ops.length,
                            bytes: pdf.bytes.byteLength,
                            js_heap_used_mb: heapAfter ? +(heapAfter / (1024 * 1024)).toFixed(2) : null,
                            js_heap_delta_mb: (heapBefore != null && heapAfter != null) ? +((heapAfter - heapBefore) / (1024 * 1024)).toFixed(2) : null
                          });
                        }
                        return runs;
                    }''',
                    {'baseUrl': base_url, 'useShaper': bool(FONT_BYTES)}
                )

                med = lambda k: round(statistics.median(r[k] for r in stage_runs), 2)

                # Alternative 1: Privileged host Chromium CDP printToPDF (page.pdf)
                cdp_times = []
                cdp_bytes = b''
                for _ in range(3):
                    t0 = time.perf_counter()
                    cdp_bytes = page.pdf(format='A4', print_background=True)
                    cdp_times.append((time.perf_counter() - t0) * 1000)

                # Alternative 2: Rasterized screenshot-to-PDF (equivalent to html2canvas + jsPDF JPEG page slicing; non-selectable raster!)
                raster_times = []
                raster_bytes_len = 0
                for _ in range(3):
                    t0 = time.perf_counter()
                    png_bytes = page.locator('#doc').screenshot(type='jpeg', quality=90)
                    rdoc = fitz.open()
                    rpage = rdoc.new_page(width=595.28, height=841.89)
                    rpage.insert_image(rpage.rect, stream=png_bytes)
                    rb = rdoc.tobytes()
                    rdoc.close()
                    raster_bytes_len = len(rb)
                    raster_times.append((time.perf_counter() - t0) * 1000)

                results['workloads'].append({
                    'workload': label,
                    'sections': section_count,
                    'pages': stage_runs[0]['pages'],
                    'ir_operations': stage_runs[0]['ops'],
                    'dom_pdf_native_vector': {
                        'capture_ms_median': med('capture_ms'),
                        'resolve_fonts_ms_median': med('resolve_ms'),
                        'harfbuzz_wasm_shape_ms_median': med('shape_ms'),
                        'compile_compress_ms_median': med('compile_ms'),
                        'total_ms_median': med('total_ms'),
                        'output_bytes': stage_runs[0]['bytes'],
                        'js_heap_used_mb': stage_runs[-1]['js_heap_used_mb'],
                        'selectable_text': True,
                        'vector_graphics': True,
                        'tagged_structure': True,
                        'runs_in_unprivileged_browser_js': True
                    },
                    'chromium_cdp_printToPDF_reference': {
                        'total_ms_median': round(statistics.median(cdp_times), 2),
                        'output_bytes': len(cdp_bytes),
                        'selectable_text': True,
                        'runs_in_unprivileged_browser_js': False
                    },
                    'raster_jpeg_wrapper_reference': {
                        'total_ms_median': round(statistics.median(raster_times), 2),
                        'output_bytes': raster_bytes_len,
                        'selectable_text': False,
                        'vector_graphics': False,
                        'runs_in_unprivileged_browser_js': True
                    },
                    'driver_rss_mb': round(proc.memory_info().rss / (1024 * 1024), 2)
                })

            browser.close()
    finally:
        srv.shutdown()
        srv.server_close()

    (OUT / 'e2e-benchmark-report.json').write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(results, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
