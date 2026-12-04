"""P0 Browser Security, Real WASM (harfbuzzjs + wawoff2), and Independent veraPDF/qpdf/Poppler Validation."""
import base64, http.server, io, json, os, pathlib, shutil, socketserver, subprocess, sys, threading, xml.etree.ElementTree as ET
from fontTools.ttLib import TTFont
import numpy as np
from PIL import Image
try:
    import pymupdf as fitz
except ImportError:
    import fitz
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else ROOT / 'test-output' / 'p0-browser')
OUT.mkdir(parents=True, exist_ok=True)

LATIN_PATH = pathlib.Path(os.environ.get('DOMPDF_LATIN_FONT') or os.environ.get('DOMPDF_FONT', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'))
ARABIC_PATH = pathlib.Path(os.environ.get('DOMPDF_ARABIC_FONT', '/usr/share/fonts/truetype/noto/NotoSansArabic-Regular.ttf'))
DEVAN_PATH = pathlib.Path(os.environ.get('DOMPDF_DEVANAGARI_FONT', '/usr/share/fonts/truetype/noto/NotoSansDevanagari-Regular.ttf'))
ICC_PATH = pathlib.Path(os.environ.get('DOMPDF_ICC', '/usr/share/color/icc/ghostscript/srgb.icc'))


def to_woff2(ttf_path: pathlib.Path) -> bytes:
    proc = subprocess.run(
        [
            'node', '-e',
            'import fs from "node:fs"; import woff2 from "wawoff2"; '
            'const b = fs.readFileSync(process.argv[1]); '
            'const out = await woff2.compress(b); '
            'process.stdout.write(Buffer.from(out));',
            str(ttf_path)
        ],
        cwd=str(ROOT),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=True
    )
    return proc.stdout


FONTS_WOFF2 = {
    'latin.woff2': to_woff2(LATIN_PATH),
    'arabic.woff2': to_woff2(ARABIC_PATH),
    'devan.woff2': to_woff2(DEVAN_PATH),
}

# Minimal ESM module that loads wawoff2's Emscripten decompress_binding.js in classic script context
WAWOFF2_ESM = """
let readyPromise = null;
function ensureWoff2Loaded() {
  if (readyPromise) return readyPromise;
  readyPromise = new Promise((resolve, reject) => {
    globalThis.Module = {
      onRuntimeInitialized() {
        resolve(globalThis.Module);
      },
      onAbort(err) {
        reject(new Error('WOFF2 WASM aborted: ' + err));
      }
    };
    const s = document.createElement('script');
    s.src = '/node_modules/wawoff2/build/decompress_binding.js';
    s.onerror = () => reject(new Error('Failed to load wawoff2 decompress_binding.js'));
    document.head.appendChild(s);
  });
  return readyPromise;
}
export async function decompress(input) {
  const mod = await ensureWoff2Loaded();
  const out = mod.decompress(input);
  if (out === false) throw new Error('WOFF2 decompression failed');
  return out;
}
export default { decompress };
"""


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def do_GET(self):
        path = self.path.split('?', 1)[0].lstrip('/')
        if path.startswith('virtual-fonts/'):
            name = path.split('/', 1)[1]
            if name in FONTS_WOFF2:
                data = FONTS_WOFF2[name]
                self.send_response(200)
                self.send_header('Content-Type', 'font/woff2')
                self.send_header('Content-Length', str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return
            self.send_response(404)
            self.end_headers()
            return
        if path == 'virtual-wasm/wawoff2.mjs':
            data = WAWOFF2_ESM.encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', 'text/javascript; charset=utf-8')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        return super().do_GET()

    def log_message(self, fmt, *args):
        pass


class ThreadedTCPServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    allow_reuse_address = True


def run_verapdf(pdf_path: pathlib.Path, flavour: str = '2b') -> dict:
    verapdf_bin = os.environ.get('DOMPDF_VERAPDF') or shutil.which('verapdf') or shutil.which('verapdf.bat')
    if not verapdf_bin:
        raise RuntimeError('veraPDF CLI not found on PATH or DOMPDF_VERAPDF')
    proc = subprocess.run(
        [verapdf_bin, '--flavour', flavour, '--format', 'mrr', str(pdf_path)],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding='utf-8',
        timeout=120
    )
    xml_out = proc.stdout
    (OUT / (pdf_path.stem + f'-verapdf-{flavour}.xml')).write_text(xml_out, encoding='utf-8')
    root = ET.fromstring(xml_out)
    vr = root.find('.//validationReport')
    compliant = vr.attrib.get('isCompliant') == 'true'
    details = vr.find('details')
    failed_rules = []
    for rule in details.findall('rule'):
        if rule.attrib.get('status') == 'failed':
            failed_rules.append({
                'clause': rule.attrib.get('clause'),
                'testNumber': rule.attrib.get('testNumber'),
                'description': (rule.findtext('description') or '').strip(),
                'error': (rule.findtext('.//errorMessage') or '').strip()
            })
    return {
        'compliant': compliant,
        'passedRules': int(details.attrib.get('passedRules', '0')),
        'failedRules': int(details.attrib.get('failedRules', '0')),
        'passedChecks': int(details.attrib.get('passedChecks', '0')),
        'failedChecks': int(details.attrib.get('failedChecks', '0')),
        'failures': failed_rules
    }


def run_qpdf_and_poppler(pdf_path: pathlib.Path):
    qpdf_bin = shutil.which('qpdf')
    if not qpdf_bin:
        raise RuntimeError('qpdf not found on PATH')
    q = subprocess.run([qpdf_bin, '--check', str(pdf_path)], capture_output=True, text=True, encoding='utf-8')
    assert q.returncode == 0, f'qpdf --check failed on {pdf_path}: {q.stdout}\n{q.stderr}'
    pdfinfo_bin = shutil.which('pdfinfo')
    pdftotext_bin = shutil.which('pdftotext')
    assert pdfinfo_bin and pdftotext_bin, 'Poppler pdfinfo/pdftotext required on PATH'
    info = subprocess.run([pdfinfo_bin, str(pdf_path)], capture_output=True, text=True, encoding='utf-8', check=True)
    txt = subprocess.run([pdftotext_bin, str(pdf_path), '-'], capture_output=True, text=True, encoding='utf-8', check=True)
    return {'qpdf': 'ok', 'pdfinfo_lines': len(info.stdout.splitlines()), 'pdftotext': txt.stdout.strip()}


def main():
    report = {'security': {}, 'wasm': [], 'edge_cases': {}, 'verapdf': {}}
    server = ThreadedTCPServer(('127.0.0.1', 0), QuietHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    base_url = f'http://127.0.0.1:{port}'

    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=shutil.which('chromium') or None, args=['--no-sandbox'])

            # 1. Demo iframe sandbox / CSP / zero hidden network downloads audit
            ctx = browser.new_context(viewport={'width': 1200, 'height': 800})
            external_requests = []

            def handle_route(route):
                url = route.request.url
                if not url.startswith(base_url) and not url.startswith('data:') and not url.startswith('blob:'):
                    external_requests.append(url)
                    route.abort()
                else:
                    route.continue_()

            ctx.route('**/*', handle_route)
            demo_page = ctx.new_page()
            demo_page.goto(f'{base_url}/demo/demo.html')
            demo_page.fill(
                '#source',
                '''<!doctype html><html><head>
                <link rel="stylesheet" href="https://evil.example/leak.css">
                <style>@font-face{font-family:Evil;src:url("https://evil.example/evil.ttf")}</style>
                </head><body>
                <script>window.parent.__demoPwned = true;</script>
                <img src="https://evil.example/beacon.png" alt="beacon">
                <a href="javascript:alert(1)">Bad link</a>
                <p>Safe text inside sandboxed preview</p>
                </body></html>'''
            )
            demo_page.click('#render')
            demo_page.wait_for_timeout(300)
            pwned = demo_page.evaluate('() => Boolean(window.__demoPwned)')
            assert not pwned, 'Scripts inside demo preview must never execute'
            assert external_requests == [], f'Demo preview leaked external network requests: {external_requests}'
            report['security']['demo_zero_external_network'] = True
            report['security']['demo_scripts_blocked'] = True
            ctx.close()

            # 2. Real WASM HarfBuzzJS v1.6.4 + real WOFF2 WASM end-to-end in browser
            page = browser.new_page(viewport={'width': 720, 'height': 260}, device_scale_factor=1)
            wasm_cases = [
                {
                    'name': 'Arabic_WASM',
                    'fontFile': 'arabic.woff2',
                    'family': 'WasmArabic',
                    'dir': 'rtl',
                    'lang': 'ar',
                    'text': 'السلام عليكم',
                    'expectContains': 'السلام عليكم',
                    'maxMae': 6.0
                },
                {
                    'name': 'Devanagari_WASM',
                    'fontFile': 'devan.woff2',
                    'family': 'WasmDevan',
                    'dir': 'ltr',
                    'lang': 'hi',
                    'text': 'नमस्ते दुनिया',
                    'expectContains': 'नमस्ते दुनिया',
                    'maxMae': 6.0
                },
                {
                    'name': 'Latin_Ligatures_WASM',
                    'fontFile': 'latin.woff2',
                    'family': 'WasmLatin',
                    'dir': 'ltr',
                    'lang': 'en',
                    'text': 'office affine',
                    'expectContains': 'office affine',
                    'expectLigatures': True,
                    'maxMae': 6.0
                },
                {
                    'name': 'Mixed_Direction_Bidi_WASM',
                    'fontFile': 'arabic.woff2',
                    'fallbackFile': 'latin.woff2',
                    'family': 'WasmMixed',
                    'dir': 'ltr',
                    'lang': 'en',
                    'text': 'Order: السلام عليكم 2026',
                    'expectParts': ['Order:', 'السلام عليكم', '2026'],
                    'maxMae': 8.0
                },
                {
                    'name': 'Missing_Glyph_WASM',
                    'fontFile': 'latin.woff2',
                    'family': 'WasmMissing',
                    'dir': 'ltr',
                    'lang': 'en',
                    'text': 'Hello \U0001FAF8',
                    'expectContains': 'Hello',
                    'expectMissingWarning': True,
                    'maxMae': 15.0
                }
            ]

            for case in wasm_cases:
                page.goto(f'{base_url}/demo/demo.html')  # same-origin context for ES module & WASM imports
                res = page.evaluate(
                    '''async ({baseUrl, c}) => {
                        const { renderPDF } = await import(`${baseUrl}/ridulian.mjs`);
                        const hb = await import(`${baseUrl}/node_modules/harfbuzzjs/dist/index.mjs`);
                        const woff2 = await import(`${baseUrl}/virtual-wasm/wawoff2.mjs`);
                        const extraFace = c.fallbackFile
                          ? `@font-face { font-family: "${c.family}Latin"; src: url("${baseUrl}/virtual-fonts/${c.fallbackFile}") format("woff2"); }`
                          : '';
                        const famList = c.fallbackFile ? `"${c.family}Latin", "${c.family}"` : `"${c.family}"`;
                        document.body.innerHTML = `
                          <style>
                            @font-face { font-family: "${c.family}"; src: url("${baseUrl}/virtual-fonts/${c.fontFile}") format("woff2"); }
                            ${extraFace}
                            * { box-sizing: border-box; }
                            body { margin: 0; background: #fff; }
                            #box { width: 680px; height: 150px; padding: 28px; background: #fff; color: #162c42; font-size: 32px; font-family: ${famList}; direction: ${c.dir}; }
                          </style>
                          <section id="box" lang="${c.lang}"></section>`;
                        document.querySelector('#box').textContent = c.text;
                        await document.fonts.ready;
                        const pdf = await renderPDF({
                          source: document.querySelector('#box'),
                          page: { format: [680 * 0.75, 150 * 0.75], margin: 0 },
                          scale: 'native',
                          harfbuzz: hb,
                          woff2
                        });
                        return {
                          bytes: Array.from(pdf.bytes),
                          warnings: pdf.warnings,
                          pages: pdf.pages
                        };
                    }''',
                    {'baseUrl': base_url, 'c': case}
                )
                browser_png = OUT / f"{case['name']}-browser.png"
                pdf_png = OUT / f"{case['name']}-pdf.png"
                diff_png = OUT / f"{case['name']}-diff.png"
                pdf_file = OUT / f"{case['name']}.pdf"

                page.locator('#box').screenshot(path=str(browser_png))
                pdf_bytes = bytes(res['bytes'])
                pdf_file.write_bytes(pdf_bytes)

                doc = fitz.open(stream=pdf_bytes, filetype='pdf')
                assert len(doc) == 1
                extracted = doc[0].get_text().strip()
                fonts_in_pdf = doc[0].get_fonts()
                assert any('Type0' in f for f in fonts_in_pdf), f"Expected embedded Type0 font in {case['name']}, got {fonts_in_pdf}"

                doc[0].get_pixmap(matrix=fitz.Matrix(4 / 3, 4 / 3), alpha=False).save(str(pdf_png))
                a = np.asarray(Image.open(browser_png).convert('RGB'), dtype=float)
                b = np.asarray(Image.open(pdf_png).convert('RGB'), dtype=float)
                mae = float(np.abs(a - b).mean())
                Image.fromarray(np.abs(a - b).astype('uint8')).save(str(diff_png))

                if 'expectContains' in case:
                    assert case['expectContains'] in extracted, f"{case['name']}: expected {case['expectContains']!r} in {extracted!r}"
                if 'expectParts' in case:
                    for part in case['expectParts']:
                        assert part in extracted, f"{case['name']}: expected {part!r} in {extracted!r}"
                if case.get('expectMissingWarning'):
                    assert any('missing' in w.lower() or 'notdef' in w.lower() or 'no embedded font' in w.lower() for w in res['warnings']), res['warnings']

                assert mae < case['maxMae'], f"{case['name']} visual MAE too high: {mae} >= {case['maxMae']} (warnings={res['warnings']})"
                qinfo = run_qpdf_and_poppler(pdf_file)
                report['wasm'].append({
                    'case': case['name'],
                    'extracted': extracted,
                    'mae': round(mae, 3),
                    'bytes': len(pdf_bytes),
                    'warnings': res['warnings'],
                    'qpdf': qinfo['qpdf']
                })

            # 3. Browser edge cases: failed font fetch, broken image, broken CSS, unsafe link warning
            edge = page.evaluate(
                '''async (baseUrl) => {
                    const { renderPDF } = await import(`${baseUrl}/ridulian.mjs`);
                    document.body.innerHTML = `
                      <style>
                        @font-face { font-family: "MissingRemote"; src: url("${baseUrl}/virtual-fonts/does-not-exist.woff2") format("woff2"); }
                        #edge { width: 400px; height: 200px; padding: 16px; background: linear-gradient(invalid); clip-path: unknown(10px); font-family: "MissingRemote", Arial, sans-serif; }
                      </style>
                      <div id="edge">
                        <p>Fallback text</p>
                        <img src="data:image/jpeg;base64,not_valid_jpeg" width="40" height="40" alt="broken">
                        <a href="javascript:alert(1)">Unsafe JS link</a>
                      </div>`;
                    const out = await renderPDF({
                      source: document.querySelector('#edge'),
                      page: { format: [300, 150], margin: 0 },
                      scale: 'native'
                    });
                    return { bytes: out.bytes.length, warnings: out.warnings };
                }''',
                base_url
            )
            assert edge['bytes'] > 200
            assert any('link' in w.lower() for w in edge['warnings']), f"Expected unsafe link warning in {edge['warnings']}"
            report['edge_cases'] = edge

            # 4. Comprehensive veraPDF --flavour 2b validation (compressed, uncompressed, multipage, gradients/opacity/SVG, shaped WASM, tagged)
            icc_b64 = base64.b64encode(ICC_PATH.read_bytes()).decode()
            for mode in [
                {'name': 'pdfa2b-multipage-compressed', 'compress': True, 'subset': True, 'tagged': False},
                {'name': 'pdfa2b-multipage-uncompressed', 'compress': False, 'subset': False, 'tagged': False},
                {'name': 'pdfa2b-tagged-shaped', 'compress': True, 'subset': True, 'tagged': True},
                {'name': 'pdfa2b-headers-footers', 'compress': True, 'subset': True, 'tagged': True, 'headerFooter': True},
            ]:
                pdf_arr = page.evaluate(
                    '''async ({baseUrl, iccB64, mode}) => {
                        const { renderPDF } = await import(`${baseUrl}/ridulian.mjs`);
                        const hb = await import(`${baseUrl}/node_modules/harfbuzzjs/dist/index.mjs`);
                        const woff2 = await import(`${baseUrl}/virtual-wasm/wawoff2.mjs`);
                        const icc = Uint8Array.from(atob(iccB64), c => c.charCodeAt(0));
                        document.documentElement.lang = 'en-US';
                        document.body.innerHTML = `
                          <style>
                            @font-face { font-family: "ArchLatin"; src: url("${baseUrl}/virtual-fonts/latin.woff2") format("woff2"); }
                            @font-face { font-family: "ArchDevan"; src: url("${baseUrl}/virtual-fonts/devan.woff2") format("woff2"); }
                            * { box-sizing: border-box; }
                            body { margin: 0; background: #fff; font-family: "ArchLatin", "ArchDevan"; color: #183c56; }
                            article { width: 560px; padding: 24px; background: #fff; }
                            header { padding: 16px; background: linear-gradient(90deg, rgb(24,60,86), rgb(35,109,130)); color: #fff; border-radius: 10px; }
                            .card { margin: 16px 0; padding: 16px; border: 2px solid #236d82; border-radius: 8px; background: rgba(229, 238, 245, 0.85); }
                            .tall { height: 220px; }
                          </style>
                          <article>
                            <header><h1>Archival Verification Report</h1></header>
                            <div class="card">
                              <h2>Section 1: Multilingual & Ligatures</h2>
                              <p>Office affine ligatures, Ελληνικά, Привет, café.</p>
                              <p lang="hi" style="font-family: ArchDevan">नमस्ते दुनिया</p>
                            </div>
                            <div class="card tall">
                              <h2>Section 2: Vector Graphics</h2>
                              <svg width="200" height="60" viewBox="0 0 200 60" aria-label="Status chart">
                                <rect x="4" y="8" width="80" height="40" rx="6" fill="#236d82"/>
                                <circle cx="130" cy="28" r="20" fill="#e5a030"/>
                              </svg>
                            </div>
                            <div class="card">
                              <h2>Section 3: Second Page Content</h2>
                              <p>Multi-page archival candidate validated by veraPDF 1.30, qpdf, Poppler and PyMuPDF.</p>
                            </div>
                          </article>`;
                        await document.fonts.ready;
                        const r = await renderPDF({
                          source: document.querySelector('article'),
                          standard: 'PDF/A-2b',
                          iccProfile: icc,
                          harfbuzz: hb,
                          woff2,
                          compress: mode.compress,
                          subsetFonts: mode.subset,
                          tagged: mode.tagged,
                          language: 'en-US',
                          metadata: {
                            title: 'Archival Verification Report',
                            author: 'Ridulian Test Suite',
                            subject: 'ISO 19005-2 Validation',
                            created: '2026-12-02T12:00:00Z'
                          },
                          page: { format: [420, 320], margin: 28 },
                          ...(mode.headerFooter ? {
                            header: { text: 'Archival Verification Report', align: 'left', fontSize: 8, font: 'ArchLatin' },
                            footer: { text: 'Page {page} of {pages}', align: 'right', fontSize: 8, font: 'ArchLatin' }
                          } : {})
                        });
                        if (r.conformanceVerified !== false) throw new Error('conformanceVerified must remain false without built-in validator');
                        return { bytes: Array.from(r.bytes), pages: r.pages };
                    }''',
                    {'baseUrl': base_url, 'iccB64': icc_b64, 'mode': mode}
                )
                assert pdf_arr['pages'] >= 2, f"Expected multi-page PDF/A-2b for {mode['name']}"
                out_pdf = OUT / f"{mode['name']}.pdf"
                out_pdf.write_bytes(bytes(pdf_arr['bytes']))
                v_res = run_verapdf(out_pdf, '2b')
                q_res = run_qpdf_and_poppler(out_pdf)
                assert v_res['compliant'], f"veraPDF 2b failed on {mode['name']}: {v_res}"
                if mode.get('headerFooter'):
                    txt = subprocess.check_output(['pdftotext', str(out_pdf), '-'], text=True, encoding='utf-8')
                    assert f"Page 1 of {pdf_arr['pages']}" in txt, f"Header/footer text missing on page 1: {txt!r}"
                    assert f"Page 2 of {pdf_arr['pages']}" in txt, f"Header/footer text missing on page 2: {txt!r}"
                report['verapdf'][mode['name']] = {**v_res, 'pages': pdf_arr['pages'], 'bytes': len(pdf_arr['bytes']), 'qpdf': q_res['qpdf']}

            browser.close()
    finally:
        server.shutdown()
        server.server_close()

    (OUT / 'p0-browser-report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
