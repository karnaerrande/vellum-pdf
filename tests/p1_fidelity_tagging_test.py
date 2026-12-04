"""P1 Rendering Fidelity & Extended Tagging Test Suite."""
import base64, json, os, pathlib, re, shutil, sys
import numpy as np
from PIL import Image
try:
    import pymupdf as fitz
except ImportError:
    import fitz
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else ROOT / 'test-output' / 'p1-fidelity')
OUT.mkdir(parents=True, exist_ok=True)
FONT_PATH = pathlib.Path(os.environ.get('DOMPDF_FONT', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'))


def region_metrics(a: np.ndarray, b: np.ndarray, rows: int = 4, cols: int = 4) -> dict:
    diff = np.abs(a - b)
    h, w, _ = diff.shape
    tiles = []
    for r in range(rows):
        for c in range(cols):
            y0, y1 = (r * h) // rows, ((r + 1) * h) // rows
            x0, x1 = (c * w) // cols, ((c + 1) * w) // cols
            tiles.append(round(float(diff[y0:y1, x0:x1].mean()), 3))
    return {
        'whole_mae': round(float(diff.mean()), 3),
        'p99_error': round(float(np.percentile(diff, 99)), 3),
        'max_tile_mae': max(tiles),
        'tile_mae_4x4': tiles
    }


def main():
    module_url = 'data:text/javascript;base64,' + base64.b64encode((ROOT / 'ridulian.mjs').read_bytes()).decode()
    font_b64 = base64.b64encode(FONT_PATH.read_bytes()).decode() if FONT_PATH.is_file() else ''
    font_css = f'@font-face{{font-family:TestSans;src:url(data:font/ttf;base64,{font_b64}) format("truetype")}}' if font_b64 else ''
    fam = 'TestSans, Arial, sans-serif' if font_b64 else 'Arial, sans-serif'

    report = {}

    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=shutil.which('chromium') or None, args=['--no-sandbox'])
        page = browser.new_page(viewport={'width': 640, 'height': 480}, device_scale_factor=1)

        # 1. Nested stacking contexts & negative z-index (CSS 2.1 Appendix E)
        stacking_html = f'''<style>
          {font_css}
          * {{ box-sizing: border-box; }}
          body {{ margin: 0; background: #fff; font-family: {fam}; }}
          #fix {{ width: 520px; height: 240px; padding: 20px; background: #f4f7fa; position: relative; isolation: isolate; }}
          /* Case A: non-stacking relative box; its z-index:-1 child escapes to #fix and paints BEHIND .nonstack's blue bg */
          .nonstack {{ position: relative; width: 200px; height: 120px; background: #1d5f7a; color: #fff; padding: 12px; }}
          .nonstack .neg {{ position: absolute; left: 30px; top: 30px; width: 190px; height: 110px; background: #e59020; z-index: -1; }}
          /* Case B: isolated stacking context; its z-index:-1 child paints ABOVE .iso's white bg, BELOW .iso's text/block */
          .iso {{ position: absolute; left: 270px; top: 20px; width: 220px; height: 140px; background: #ffffff; isolation: isolate; padding: 14px; border: 2px solid #183c56; }}
          .iso .neg2 {{ position: absolute; left: 20px; top: 20px; width: 150px; height: 80px; background: #7cc6a6; z-index: -1; }}
          .iso .fg {{ position: relative; background: #183c56; color: #fff; padding: 6px 10px; width: 130px; margin-top: 24px; }}
          /* Case C: z-index:10 inside non-stacking first sibling must paint OVER later sibling z-index:2 */
          .wrap1 {{ position: static; }}
          .wrap1 .escape-top {{ position: absolute; left: 110px; top: 150px; width: 140px; height: 65px; background: #d64545; z-index: 10; color: #fff; padding: 8px; }}
          .sib2 {{ position: absolute; left: 150px; top: 165px; width: 150px; height: 60px; background: #2d4059; z-index: 2; color: #fff; padding: 8px; }}
        </style>
        <div id="fix">
          <div class="nonstack">Non-stack<div class="neg"></div></div>
          <div class="iso"><div class="neg2"></div><div class="fg">Foreground</div></div>
          <div class="wrap1"><div class="escape-top">Top z=10</div></div>
          <div class="sib2">Lower z=2</div>
        </div>'''
        page.set_content(stacking_html)
        page.evaluate('() => document.fonts.ready')
        page.locator('#fix').screenshot(path=str(OUT / 'stacking-browser.png'))
        res = page.evaluate(
            '''async m => {
              const { renderPDF } = await import(m);
              const r = await renderPDF({ source: document.querySelector('#fix'), page: { format: [520*0.75, 240*0.75], margin: 0 }, scale: 'native' });
              return { bytes: Array.from(r.bytes), warnings: r.warnings };
            }''',
            module_url
        )
        (OUT / 'stacking.pdf').write_bytes(bytes(res['bytes']))
        doc = fitz.open(stream=bytes(res['bytes']), filetype='pdf')
        doc[0].get_pixmap(matrix=fitz.Matrix(4 / 3, 4 / 3), alpha=False).save(str(OUT / 'stacking-pdf.png'))
        a = np.asarray(Image.open(OUT / 'stacking-browser.png').convert('RGB'), dtype=float)
        b = np.asarray(Image.open(OUT / 'stacking-pdf.png').convert('RGB'), dtype=float)
        Image.fromarray(np.abs(a - b).astype('uint8')).save(str(OUT / 'stacking-diff.png'))
        sm = region_metrics(a, b)
        assert sm['whole_mae'] < 2.5, f"Stacking context visual mismatch: {sm}"
        assert sm['max_tile_mae'] < 6.0, f"Stacking context tile mismatch: {sm}"
        report['stacking_contexts'] = {**sm, 'warnings': res['warnings']}

        # 2. Subtree 2D affine transforms & transform-origin
        transform_html = f'''<style>
          {font_css}
          * {{ box-sizing: border-box; }}
          body {{ margin: 0; background: #fff; font-family: {fam}; }}
          #fix {{ width: 540px; height: 260px; padding: 24px; background: #fff; position: relative; overflow: hidden; }}
          .rot {{ width: 190px; height: 80px; background: #1f6f8b; color: #fff; padding: 14px; border-radius: 10px; border: 3px solid #e5a030; transform: rotate(-12deg); transform-origin: 0% 0%; margin-top: 25px; font-size: 18px; }}
          .rot span {{ display: inline-block; background: #e5a030; color: #182433; padding: 2px 6px; border-radius: 4px; }}
          .skewed {{ position: absolute; left: 270px; top: 45px; width: 210px; height: 85px; background: linear-gradient(90deg, rgb(36,123,145), rgb(24,60,86)); color: #fff; padding: 16px; transform: translate(10px, 12px) skewX(-14deg) scale(0.95, 1.05); transform-origin: 50% 50%; font-size: 17px; }}
        </style>
        <div id="fix">
          <div class="rot">Rotated <span>Badge</span></div>
          <div class="skewed">Affine Skew &amp; Scale</div>
        </div>'''
        page.set_content(transform_html)
        page.evaluate('() => document.fonts.ready')
        page.locator('#fix').screenshot(path=str(OUT / 'transform-browser.png'))
        res = page.evaluate(
            '''async m => {
              const { renderPDF } = await import(m);
              const r = await renderPDF({ source: document.querySelector('#fix'), page: { format: [540*0.75, 260*0.75], margin: 0 }, scale: 'native', strict: true });
              return { bytes: Array.from(r.bytes), warnings: r.warnings };
            }''',
            module_url
        )
        (OUT / 'transform.pdf').write_bytes(bytes(res['bytes']))
        doc = fitz.open(stream=bytes(res['bytes']), filetype='pdf')
        txt = doc[0].get_text()
        assert 'Rotated' in txt and 'Badge' in txt and 'Affine Skew' in txt, repr(txt)
        doc[0].get_pixmap(matrix=fitz.Matrix(4 / 3, 4 / 3), alpha=False).save(str(OUT / 'transform-pdf.png'))
        a = np.asarray(Image.open(OUT / 'transform-browser.png').convert('RGB'), dtype=float)
        b = np.asarray(Image.open(OUT / 'transform-pdf.png').convert('RGB'), dtype=float)
        Image.fromarray(np.abs(a - b).astype('uint8')).save(str(OUT / 'transform-diff.png'))
        tm = region_metrics(a, b)
        assert tm['whole_mae'] < 3.5, f"Transform visual mismatch: {tm}"
        report['transforms'] = {**tm, 'warnings': res['warnings']}

        # 3. Group opacity (native PDF Transparency Group Form XObject — no bleed-through!)
        opacity_html = f'''<style>
          {font_css}
          * {{ box-sizing: border-box; }}
          body {{ margin: 0; background: #fff; font-family: {fam}; }}
          #fix {{ width: 420px; height: 200px; padding: 24px; background: #ffffff; }}
          .grp {{ opacity: 0.45; width: 320px; height: 140px; background: #183c56; padding: 20px; border-radius: 12px; position: relative; }}
          .child {{ width: 200px; height: 80px; background: #ffaa00; color: #182433; padding: 14px; border-radius: 8px; font-size: 18px; }}
        </style>
        <div id="fix"><div class="grp"><div class="child">Isolated Group</div></div></div>'''
        page.set_content(opacity_html)
        page.evaluate('() => document.fonts.ready')
        page.locator('#fix').screenshot(path=str(OUT / 'opacity-browser.png'))
        res = page.evaluate(
            '''async m => {
              const { renderPDF } = await import(m);
              const r = await renderPDF({ source: document.querySelector('#fix'), page: { format: [420*0.75, 200*0.75], margin: 0 }, scale: 'native', strict: true });
              return { bytes: Array.from(r.bytes), warnings: r.warnings };
            }''',
            module_url
        )
        (OUT / 'opacity.pdf').write_bytes(bytes(res['bytes']))
        doc = fitz.open(stream=bytes(res['bytes']), filetype='pdf')
        assert 'Isolated Group' in doc[0].get_text()
        assert any('/Subtype /Form' in doc.xref_object(i) and '/Transparency' in doc.xref_object(i) for i in range(1, doc.xref_length())), 'Expected Form XObject transparency group'
        doc[0].get_pixmap(matrix=fitz.Matrix(4 / 3, 4 / 3), alpha=False).save(str(OUT / 'opacity-pdf.png'))
        a = np.asarray(Image.open(OUT / 'opacity-browser.png').convert('RGB'), dtype=float)
        b = np.asarray(Image.open(OUT / 'opacity-pdf.png').convert('RGB'), dtype=float)
        Image.fromarray(np.abs(a - b).astype('uint8')).save(str(OUT / 'opacity-diff.png'))
        om = region_metrics(a, b)
        # Check solid interior overlap pixel (y=110, x=180 inside .child over .grp) has <= 3/255 error (bleed-through would be >45!)
        interior_err = float(np.abs(a[110, 180] - b[110, 180]).max())
        assert interior_err <= 3.0, f"Group opacity bleed-through detected at interior overlap pixel: {interior_err} ({a[110,180]} vs {b[110,180]})"
        assert om['whole_mae'] < 2.0, f"Group opacity visual mismatch: {om}"
        assert om['max_tile_mae'] < 6.0, f"Group opacity tile mismatch: {om}"
        report['group_opacity'] = {**om, 'interior_overlap_max_channel_err': interior_err, 'warnings': res['warnings']}

        # 4. Clipping & overflow: percentage border-radius (50%), non-uniform radii, padding-box overflow, inset/ellipse clip-path
        clip_html = f'''<style>
          {font_css}
          * {{ box-sizing: border-box; }}
          body {{ margin: 0; background: #fff; font-family: {fam}; }}
          #fix {{ width: 540px; height: 220px; padding: 20px; background: #fff; display: flex; gap: 18px; align-items: center; }}
          .circle-avatar {{ width: 110px; height: 110px; border-radius: 50%; overflow: hidden; background: #dcecf3; border: 5px solid #183c56; position: relative; }}
          .circle-avatar .stripe {{ width: 140px; height: 55px; background: #e5a030; margin-top: 28px; margin-left: -15px; }}
          .asym {{ width: 120px; height: 110px; border-radius: 28px 4px 28px 4px; border: 5px solid #236d82; overflow: hidden; background: #eef5f8; }}
          .asym .bar {{ width: 150px; height: 40px; background: #236d82; }}
          .inset-clip {{ width: 110px; height: 110px; background: #ce7540; clip-path: inset(10px 14px round 12px); }}
          .ellipse-clip {{ width: 110px; height: 110px; background: #394d78; clip-path: ellipse(45% 34% at 50% 50%); }}
        </style>
        <div id="fix">
          <div class="circle-avatar"><div class="stripe"></div></div>
          <div class="asym"><div class="bar"></div></div>
          <div class="inset-clip"></div>
          <div class="ellipse-clip"></div>
        </div>'''
        page.set_content(clip_html)
        page.locator('#fix').screenshot(path=str(OUT / 'clip-browser.png'))
        res = page.evaluate(
            '''async m => {
              const { renderPDF } = await import(m);
              const r = await renderPDF({ source: document.querySelector('#fix'), page: { format: [540*0.75, 220*0.75], margin: 0 }, scale: 'native', strict: true });
              return { bytes: Array.from(r.bytes), warnings: r.warnings };
            }''',
            module_url
        )
        (OUT / 'clip.pdf').write_bytes(bytes(res['bytes']))
        doc = fitz.open(stream=bytes(res['bytes']), filetype='pdf')
        doc[0].get_pixmap(matrix=fitz.Matrix(4 / 3, 4 / 3), alpha=False).save(str(OUT / 'clip-pdf.png'))
        a = np.asarray(Image.open(OUT / 'clip-browser.png').convert('RGB'), dtype=float)
        b = np.asarray(Image.open(OUT / 'clip-pdf.png').convert('RGB'), dtype=float)
        Image.fromarray(np.abs(a - b).astype('uint8')).save(str(OUT / 'clip-diff.png'))
        cm = region_metrics(a, b)
        assert cm['whole_mae'] < 2.5, f"Clipping/border-radius visual mismatch: {cm}"
        report['clipping_overflow'] = {**cm, 'warnings': res['warnings']}

        # 5. Inline spans, wrapped multi-line inline background & multi-line hyperlink fragments, inter-span spaces
        inline_html = f'''<style>
          {font_css}
          * {{ box-sizing: border-box; }}
          body {{ margin: 0; background: #fff; font-family: {fam}; }}
          #fix {{ width: 380px; height: 170px; padding: 20px; background: #fff; color: #182433; font-size: 16px; line-height: 1.6; }}
          a.hl {{ background: #ffe082; color: #183c56; text-decoration: underline; padding: 2px 0; }}
          span.strike {{ text-decoration: line-through; }}
        </style>
        <div id="fix">
          <p style="margin:0"><span>Alpha</span> <span>Beta</span> prefix <a class="hl" href="https://example.com/wrapped">multi-line inline link that wraps cleanly onto line two</a> suffix <span class="strike">old</span>.</p>
        </div>'''
        page.set_content(inline_html)
        page.evaluate('() => document.fonts.ready')
        page.locator('#fix').screenshot(path=str(OUT / 'inline-browser.png'))
        res = page.evaluate(
            '''async m => {
              const { renderPDF } = await import(m);
              const r = await renderPDF({ source: document.querySelector('#fix'), page: { format: [380*0.75, 170*0.75], margin: 0 }, scale: 'native' });
              return { bytes: Array.from(r.bytes), warnings: r.warnings };
            }''',
            module_url
        )
        (OUT / 'inline.pdf').write_bytes(bytes(res['bytes']))
        doc = fitz.open(stream=bytes(res['bytes']), filetype='pdf')
        extracted_inline = ' '.join(doc[0].get_text().split())
        assert 'Alpha Beta' in extracted_inline, f"Inter-span space lost: {extracted_inline!r}"
        links = list(doc[0].get_links())
        assert len(links) >= 2, f"Wrapped inline link should emit per-line Link rects via getClientRects(), got {links}"
        doc[0].get_pixmap(matrix=fitz.Matrix(4 / 3, 4 / 3), alpha=False).save(str(OUT / 'inline-pdf.png'))
        a = np.asarray(Image.open(OUT / 'inline-browser.png').convert('RGB'), dtype=float)
        b = np.asarray(Image.open(OUT / 'inline-pdf.png').convert('RGB'), dtype=float)
        Image.fromarray(np.abs(a - b).astype('uint8')).save(str(OUT / 'inline-diff.png'))
        im = region_metrics(a, b)
        assert im['whole_mae'] < 3.0, f"Wrapped inline background mismatch: {im}"
        report['inline_spans_links'] = {**im, 'link_fragments': len(links), 'extracted': extracted_inline}

        # 6. Long multi-page table (35 rows across 3+ pages) — zero split rows & zero page-boundary text duplication!
        rows_html = ''.join(
            f'<tr><td>Row {i:02d}</td><td>ServiceComponent-{i:02d}</td><td>{1000 + i * 17} ms</td></tr>'
            for i in range(1, 36)
        )
        table_html = f'''<style>
          {font_css}
          * {{ box-sizing: border-box; }}
          body {{ margin: 0; background: #fff; font-family: {fam}; color: #182433; font-size: 14px; }}
          #fix {{ width: 520px; padding: 20px; background: #fff; }}
          table {{ width: 100%; border-collapse: collapse; }}
          th, td {{ border: 1px solid #99aab5; padding: 7px 10px; text-align: left; }}
          th {{ background: #e5eef5; }}
        </style>
        <div id="fix">
          <h2 style="margin:0 0 12px">Operations Latency Table</h2>
          <table>
            <thead><tr><th scope="col">ID</th><th scope="col">Component</th><th scope="col">P99</th></tr></thead>
            <tbody>{rows_html}</tbody>
          </table>
        </div>'''
        page.set_content(table_html)
        page.evaluate('() => document.fonts.ready')
        res = page.evaluate(
            '''async m => {
              const { renderPDF } = await import(m);
              const r = await renderPDF({ source: document.querySelector('#fix'), page: { format: [420, 320], margin: 18 }, scale: 'fit', tagged: true, language: 'en-US', metadata: { title: 'Latency Table' } });
              return { bytes: Array.from(r.bytes), pages: r.pages, warnings: r.warnings };
            }''',
            module_url
        )
        (OUT / 'long-table.pdf').write_bytes(bytes(res['bytes']))
        doc = fitz.open(stream=bytes(res['bytes']), filetype='pdf')
        assert len(doc) >= 3, f"Expected >= 3 pages for 35-row table, got {len(doc)}"
        per_page_texts = [p.get_text() for p in doc]
        for i in range(1, 36):
            token = f'Row {i:02d}'
            occurrences = sum(t.count(token) for t in per_page_texts)
            assert occurrences == 1, f"Page boundary duplication or loss for {token}: appeared {occurrences} times across pages"
        report['long_table_pagination'] = {'pages': len(doc), 'rows_verified_unique': 35}

        # 7. Improved Semantic Tagging: Lbl + LBody, <figure> + <figcaption>, <th id> + <td headers>, ARIA roles, Link /Contents + /F 4
        sem_html = f'''<!doctype html><html lang="en-US"><style>
          {font_css}
          body {{ margin: 0; font: 15px {fam}; color: #183c56; }}
          article {{ width: 540px; padding: 20px; box-sizing: border-box; background: #fff; }}
          table {{ border-collapse: collapse; margin: 10px 0; }}
          th, td {{ border: 1px solid #8899a6; padding: 6px 10px; }}
        </style>
        <article>
          <h1>Semantic Audit</h1>
          <div role="heading" aria-level="2">ARIA Section Heading</div>
          <ul>
            <li>Bullet Alpha</li>
            <li>Bullet Beta</li>
          </ul>
          <ol start="3">
            <li>Step Three</li>
            <li>Step Four</li>
          </ol>
          <table>
            <thead><tr><th id="col-m" scope="col">Metric</th><th id="col-v" scope="col">Value</th></tr></thead>
            <tbody><tr><td headers="col-m">Throughput</td><td headers="col-v">980 rps</td></tr></tbody>
          </table>
          <figure>
            <svg width="100" height="50" viewBox="0 0 100 50" aria-label="Trend bar"><rect width="90" height="40" fill="#236d82"/></svg>
            <figcaption>Figure 1: Trend</figcaption>
          </figure>
          <p>Visit <a href="https://example.org/docs">documentation portal</a> now.</p>
        </article></html>'''
        page.set_content(sem_html)
        page.evaluate('() => document.fonts.ready')
        sem_res = page.evaluate(
            '''async m => {
              const { renderPDF } = await import(m);
              const u = await renderPDF({ source: document.querySelector('article'), tagged: false, page: { format: [420, 500], margin: 16 }, metadata: { title: 'Semantic Audit' } });
              const t = await renderPDF({ source: document.querySelector('article'), tagged: true, page: { format: [420, 500], margin: 16 }, metadata: { title: 'Semantic Audit' } });
              return {
                untagged: Array.from(u.bytes),
                tagged: Array.from(t.bytes),
                accWarnings: t.accessibilityWarnings
              };
            }''',
            module_url
        )
        u_doc = fitz.open(stream=bytes(sem_res['untagged']), filetype='pdf')
        t_doc = fitz.open(stream=bytes(sem_res['tagged']), filetype='pdf')
        (OUT / 'semantic-upgraded.pdf').write_bytes(bytes(sem_res['tagged']))
        assert u_doc[0].get_pixmap().samples == t_doc[0].get_pixmap().samples, 'Tagged and untagged pixels must match identically'
        assert u_doc[0].get_text() == t_doc[0].get_text(), 'Tagged and untagged text must match identically'
        full_txt = t_doc[0].get_text()
        assert '3.' in full_txt and '4.' in full_txt, f"Ordered list markers missing from extracted text: {full_txt!r}"

        roles = []
        has_headers_attr = False
        has_link_print_flag_and_contents = False
        for xref in range(1, t_doc.xref_length()):
            obj_str = t_doc.xref_object(xref)
            if '/Type /StructElem' in obj_str:
                m = re.search(r'/S\s*(/[A-Za-z0-9]+)', obj_str)
                if m:
                    roles.append(m.group(1))
                if '/Headers' in obj_str and 'col-m' in obj_str:
                    has_headers_attr = True
            if '/Subtype /Link' in obj_str:
                if '/F 4' in obj_str and '/Contents' in obj_str:
                    has_link_print_flag_and_contents = True

        for required_role in ['/Lbl', '/LBody', '/LI', '/L', '/H2', '/Figure', '/Caption', '/Table', '/TH', '/TD', '/Link']:
            assert required_role in roles, f"Missing structure role {required_role} in {sorted(set(roles))}"
        assert has_headers_attr, 'Expected /Headers association on TD with headers="col-m"'
        assert has_link_print_flag_and_contents, 'Expected /F 4 and /Contents on /Subtype /Link annotation'
        assert sem_res['accWarnings'] == [], f"Expected zero accessibility warnings on clean fixture, got {sem_res['accWarnings']}"
        report['semantic_tagging'] = {
            'roles': sorted(set(roles)),
            'headers_mapped': has_headers_attr,
            'link_f4_and_contents': has_link_print_flag_and_contents,
            'accessibility_warnings': sem_res['accWarnings']
        }

        browser.close()

    (OUT / 'p1-fidelity-report.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
    print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()
