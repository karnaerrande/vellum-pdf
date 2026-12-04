import base64, pathlib, json, shutil
try:
 import pymupdf as fitz
except ImportError:
 import fitz
import numpy as np
from playwright.sync_api import sync_playwright
from PIL import Image
root=pathlib.Path(__file__).resolve().parent
core_path=(root/'ridulian.mjs') if (root/'ridulian.mjs').is_file() else (root.parent/'ridulian.mjs')
html='''<style>*{box-sizing:border-box}body{margin:0}#fixture{width:480px;height:300px;padding:20px;background:white;font:18px Arial;color:#123}.row{display:flex;gap:15px;margin-top:15px}.tile{width:130px;height:100px}.rad{background:radial-gradient(circle closest-side at 50% 50%,rgb(255,220,80),rgb(30,100,160))}.poly{background:#247b91;clip-path:polygon(50% 0%,100% 100%,0% 100%)}.circ{background:#ce7540;clip-path:circle(40px at 50% 50%)}.border{border:5px solid #23758c;border-radius:16px}.dash{border:4px dashed #23758c;border-radius:12px}</style><main id="fixture">Vector painting test<div class="row"><div class="tile rad"></div><div class="tile poly"></div><div class="tile circ"></div></div><div class="row"><div class="tile border"></div><div class="tile dash"></div><svg width="130" height="100"><path d="M10 15 L120 85 L10 85" fill="none" stroke="#ce7540" stroke-width="6" stroke-dasharray="12 6" stroke-linecap="round" stroke-linejoin="round"/></svg></div></main>'''
with sync_playwright() as p:
 b=p.chromium.launch(executable_path=shutil.which('chromium') or None,args=['--no-sandbox']); page=b.new_page(viewport={'width':480,'height':300},device_scale_factor=1);page.set_content(html);page.locator('#fixture').screenshot(path=str(root/'paint-browser.png'));res=page.evaluate('''async url=>{const m=await import(url);const r=await m.renderPDF({source:document.querySelector('#fixture'),page:{format:[360,225],margin:0},scale:'native'});return {data:Array.from(r.bytes),warnings:r.warnings}}''','data:text/javascript;base64,'+base64.b64encode(core_path.read_bytes()).decode());b.close()
data=bytes(res['data']);(root/'sample-paint.pdf').write_bytes(data);d=fitz.open(stream=data,filetype='pdf');assert len(d)==1;assert 'Vector painting test' in d[0].get_text();d[0].get_pixmap(matrix=fitz.Matrix(4/3,4/3)).save(str(root/'paint-pdf.png'));a=np.asarray(Image.open(root/'paint-browser.png').convert('RGB'),dtype=float);b=np.asarray(Image.open(root/'paint-pdf.png').convert('RGB'),dtype=float);mae=float(abs(a-b).mean());report={'mean_rgb_error':mae,'warnings':res['warnings'],'bytes':len(data),'radial_shading':any('/ShadingType 3' in d.xref_object(i) for i in range(1,d.xref_length()))};assert report['radial_shading'];assert mae<12,report;(root/'paint-report.json').write_text(json.dumps(report,indent=2));print(report)
