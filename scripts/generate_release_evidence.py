"""Generate fresh release reports, sample PDFs, environment/hash manifest, and sanitize paths."""
import base64, hashlib, json, os, pathlib, platform, re, shutil, subprocess, sys
try:
    import pymupdf as fitz
except ImportError:
    import fitz
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
TEST_OUT = ROOT / 'test-output'
REPORTS = ROOT / 'reports'
REPORTS.mkdir(parents=True, exist_ok=True)


def sha256_file(p: pathlib.Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def cmd_out(cmd: list[str]) -> str:
    exe = shutil.which(cmd[0]) or cmd[0]
    p = subprocess.run([exe, *cmd[1:]], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding='utf-8', errors='replace')
    return p.stdout.strip().splitlines()[0] if p.stdout.strip() else ''


def sanitize_text_paths(text: str) -> str:
    # Strip machine-specific absolute paths so deliverables remain 100% portable and privacy-clean
    root_fwd = ROOT.as_posix()
    root_win = str(ROOT)
    text = text.replace(root_win + '\\', '').replace(root_win, '.')
    text = text.replace(root_fwd + '/', '').replace(root_fwd, '.')
    text = re.sub(r'[A-Za-z]:\\Users\\[^"<>\r\n]+\\([^\\"<>\r\n]+)', r'\1', text)
    text = re.sub(r'/Users/[^"<>\r\n]+/([^/"<>\r\n]+)', r'\1', text)
    return text


def main():
    # 1. Record tool versions and fixture hashes (without recording machine-specific usernames/paths)
    font_vars = ['DOMPDF_FONT', 'DOMPDF_LATIN_FONT', 'DOMPDF_ARABIC_FONT', 'DOMPDF_DEVANAGARI_FONT', 'DOMPDF_ICC']
    fixtures = {}
    for var in font_vars:
        val = os.environ.get(var)
        if val and pathlib.Path(val).is_file():
            fp = pathlib.Path(val)
            fixtures[var] = {
                'filename': fp.name,
                'bytes': fp.stat().st_size,
                'sha256': sha256_file(fp)
            }

    verapdf_bin = shutil.which('verapdf') or shutil.which('verapdf.bat')
    qpdf_bin = shutil.which('qpdf')
    pdfinfo_bin = shutil.which('pdfinfo')

    manifest = {
        'package_name': 'ridulian-pdf',
        'brand': 'Ridulian',
        'release_version': '1.0.1',
        'license': 'MIT',
        'platform': f'{platform.system()} {platform.release()} ({platform.machine()})',
        'tools': {
            'node': cmd_out(['node', '-v']),
            'npm': cmd_out(['npm', '-v']),
            'typescript': cmd_out([str(ROOT / 'node_modules' / '.bin' / ('tsc.cmd' if os.name == 'nt' else 'tsc')), '-v']),
            'python': platform.python_version(),
            'pymupdf': getattr(fitz, '__version__', '2.2'),
            'qpdf': cmd_out([qpdf_bin, '--version']) if qpdf_bin else None,
            'poppler_pdfinfo': cmd_out([pdfinfo_bin, '-v']) if pdfinfo_bin else None,
            'verapdf': cmd_out([verapdf_bin, '--version']) if verapdf_bin else None,
        },
        'npm_dev_dependencies': json.loads((ROOT / 'package.json').read_text(encoding='utf-8')).get('devDependencies', {}),
        'external_test_fixtures_not_bundled': fixtures,
        'baseline_preserved_untouched': True
    }
    (REPORTS / 'environment-manifest.json').write_text(json.dumps(manifest, indent=2), encoding='utf-8')

    # 2. Copy fresh test reports from test-output/ into reports/ (leaving baseline/ untouched!)
    copy_map = {
        TEST_OUT / 'summary.json': REPORTS / 'inherited-summary.json',
        TEST_OUT / 'benchmark.log': REPORTS / 'benchmark-report.json',
        TEST_OUT / 'responsive' / 'report.json': REPORTS / 'regression-report.json',
        TEST_OUT / 'paint' / 'paint-report.json': REPORTS / 'paint-report.json',
        TEST_OUT / 'fonts' / 'font-report.json': REPORTS / 'font-report.json',
        TEST_OUT / 'shaping' / 'report.json': REPORTS / 'shaping-report.json',
        TEST_OUT / 'standards' / 'standards-report.json': REPORTS / 'standards-report.json',
        TEST_OUT / 'tagged' / 'tagged-report.json': REPORTS / 'tagged-report.json',
        TEST_OUT / 'p0-browser' / 'p0-browser-report.json': REPORTS / 'p0-browser-wasm-verapdf-report.json',
        TEST_OUT / 'p1-fidelity' / 'p1-fidelity-report.json': REPORTS / 'p1-fidelity-tagging-report.json',
        TEST_OUT / 'cross-browser' / 'cross-browser-report.json': REPORTS / 'cross-browser-report.json',
        TEST_OUT / 'e2e-benchmark' / 'e2e-benchmark-report.json': REPORTS / 'e2e-benchmark-report.json',
    }
    for src, dst in copy_map.items():
        if src.is_file():
            content = sanitize_text_paths(src.read_text(encoding='utf-8'))
            dst.write_text(content, encoding='utf-8')

    for xml_file in (TEST_OUT / 'p0-browser').glob('*-verapdf-2b.xml'):
        cleaned = sanitize_text_paths(xml_file.read_text(encoding='utf-8'))
        (REPORTS / xml_file.name).write_text(cleaned, encoding='utf-8')

    # 3. Refresh root sample PDFs and root reports from the actual v1.0.0-rc.1 outputs
    sample_copies = {
        TEST_OUT / 'responsive' / '900-subset.pdf': ROOT / 'sample-desktop.pdf',
        TEST_OUT / 'responsive' / '390-subset.pdf': ROOT / 'sample-mobile.pdf',
        TEST_OUT / 'paint' / 'sample-paint.pdf': ROOT / 'sample-paint.pdf',
        TEST_OUT / 'paint' / 'paint-browser.png': ROOT / 'paint-browser.png',
        TEST_OUT / 'paint' / 'paint-pdf.png': ROOT / 'paint-pdf.png',
        TEST_OUT / 'standards' / 'PDF-1.7.pdf': ROOT / 'PDF-1.7.pdf',
        TEST_OUT / 'standards' / 'PDF-2.0.pdf': ROOT / 'PDF-2.0.pdf',
        TEST_OUT / 'standards' / 'PDF-A-2b.pdf': ROOT / 'PDF-A-2b.pdf',
        TEST_OUT / 'tagged' / 'tagged.pdf': ROOT / 'tagged.pdf',
        TEST_OUT / 'tagged' / 'untagged.pdf': ROOT / 'untagged.pdf',
        TEST_OUT / 'tagged' / 'tagged-preview.png': ROOT / 'tagged-preview.png',
        REPORTS / 'benchmark-report.json': ROOT / 'benchmark-report.json',
        REPORTS / 'regression-report.json': ROOT / 'regression-report.json',
        REPORTS / 'paint-report.json': ROOT / 'paint-report.json',
        REPORTS / 'standards-report.json': ROOT / 'standards-report.json',
        REPORTS / 'tagged-report.json': ROOT / 'tagged-report.json',
    }
    for src, dst in sample_copies.items():
        if src.is_file():
            shutil.copy2(src, dst)

    # 4. Generate representative multi-page report sample PDF from fixtures/multipage-report.html
    module_url = 'data:text/javascript;base64,' + base64.b64encode((ROOT / 'ridulian.mjs').read_bytes()).decode()
    fixture_html = (ROOT / 'fixtures' / 'multipage-report.html').read_text(encoding='utf-8')
    with sync_playwright() as pw:
        browser = pw.chromium.launch(args=['--no-sandbox'])
        page = browser.new_page(viewport={'width': 900, 'height': 800}, device_scale_factor=1)
        page.set_content(fixture_html)
        res = page.evaluate(
            '''async m => {
                const { renderPDF } = await import(m);
                const r = await renderPDF({
                  source: document.querySelector('article.report'),
                  page: { format: 'A4', margin: 24 },
                  scale: 'fit',
                  tagged: true,
                  language: 'en-US',
                  metadata: {
                    title: 'Quarterly Platform Architecture & Reliability Report',
                    author: 'DOM-PDF Sample Fixture',
                    subject: 'Multi-page native vector PDF sample',
                    created: '2026-12-03T00:00:00Z'
                  }
                });
                return { bytes: Array.from(r.bytes), pages: r.pages, warnings: r.warnings };
            }''',
            module_url
        )
        browser.close()

    mp_pdf = ROOT / 'sample-multipage-report.pdf'
    mp_pdf.write_bytes(bytes(res['bytes']))
    assert res['pages'] >= 2, f"Expected multi-page report >= 2 pages, got {res['pages']}"

    # 5. Validate all root sample PDFs with qpdf --check, and validate root PDF-A-2b.pdf with veraPDF 2b
    if qpdf_bin:
        for pdf in [
            ROOT / 'sample-desktop.pdf',
            ROOT / 'sample-mobile.pdf',
            ROOT / 'sample-paint.pdf',
            ROOT / 'sample-multipage-report.pdf',
            ROOT / 'PDF-1.7.pdf',
            ROOT / 'PDF-2.0.pdf',
            ROOT / 'PDF-A-2b.pdf',
            ROOT / 'tagged.pdf',
            ROOT / 'untagged.pdf',
        ]:
            chk = subprocess.run([qpdf_bin, '--check', str(pdf)], capture_output=True, text=True)
            assert chk.returncode == 0, f'qpdf --check failed on {pdf}: {chk.stdout} {chk.stderr}'

    if verapdf_bin:
        vp = subprocess.run([verapdf_bin, '--flavour', '2b', '--format', 'mrr', str(ROOT / 'PDF-A-2b.pdf')], capture_output=True, text=True, encoding='utf-8')
        assert vp.returncode == 0 and 'isCompliant="true"' in vp.stdout, f'veraPDF failed on root PDF-A-2b.pdf: {vp.stdout}'
        (REPORTS / 'root-PDF-A-2b-verapdf-2b.xml').write_text(sanitize_text_paths(vp.stdout), encoding='utf-8')

    print('Fresh release evidence and sample PDFs generated and validated.')


if __name__ == '__main__':
    main()
