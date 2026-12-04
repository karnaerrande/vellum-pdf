"""Verify the GitHub Pages split-view demo (`site/index.html`) presets and CSP sandbox."""
import http.server, pathlib, socketserver, threading
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, fmt, *args):
        pass


class ThreadedServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    allow_reuse_address = True


def main():
    srv = ThreadedServer(('127.0.0.1', 0), QuietHandler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f'http://127.0.0.1:{srv.server_address[1]}'
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(args=['--no-sandbox'])
            ctx = browser.new_context(viewport={'width': 1280, 'height': 900})
            leaks = []

            def handle_route(route):
                url = route.request.url
                if not url.startswith((base, 'data:', 'blob:')):
                    leaks.append(url)
                    route.abort()
                else:
                    route.continue_()

            ctx.route('**/*', handle_route)
            page = ctx.new_page()
            page.goto(f'{base}/site/index.html')
            page.wait_for_function('() => typeof window.testSiteExport === "function"')

            for preset in ['invoice', 'report', 'transforms', 'svg']:
                res = page.evaluate(
                    'async name => { const r = await window.testSiteExport(name); return { pages: r.pages, bytes: r.bytes.length, warnings: r.warnings }; }',
                    preset
                )
                assert res['bytes'] > 1000 and res['pages'] >= 1, (preset, res)
                if preset == 'report':
                    assert res['pages'] >= 2, f'Expected multi-page report preset, got {res}'
                print(f'SITE PRESET OK: {preset} -> {res["pages"]}p, {res["bytes"]}B, warnings={res["warnings"]}')

            # Verify untrusted user HTML cannot run scripts or make outbound network requests
            page.fill(
                '#editor',
                '<!doctype html><html><head><link rel="stylesheet" href="https://evil.example/a.css"></head>'
                '<body><script>window.parent.__sitePwned = true;</script>'
                '<img src="https://evil.example/pixel.png"><p>Safe text</p></body></html>'
            )
            page.click('#renderBtn')
            page.wait_for_timeout(300)
            assert not page.evaluate('() => Boolean(window.__sitePwned)'), 'Script escaped preview sandbox'
            assert leaks == [], f'Preview sandbox leaked external requests: {leaks}'
            print('SITE CSP SANDBOX OK: zero leaks, zero script execution')
            browser.close()
    finally:
        srv.shutdown()
        srv.server_close()


if __name__ == '__main__':
    main()
