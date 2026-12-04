"""Run: pip install playwright pymupdf pillow numpy; playwright install chromium.
Optional DOMPDF_FONT points to a static TrueType font with Greek coverage.
Artifacts are written to --out; the font itself is never copied there.
"""
import argparse, base64, json, os, pathlib, shutil
try:
 import pymupdf as fitz
except ImportError:
 import fitz
import numpy as np
from PIL import Image
from playwright.sync_api import sync_playwright
ROOT=pathlib.Path(__file__).resolve().parent.parent
parser=argparse.ArgumentParser();parser.add_argument('--out',default='regression-output');args=parser.parse_args();out=pathlib.Path(args.out);out.mkdir(parents=True,exist_ok=True)
font=pathlib.Path(os.environ.get('DOMPDF_FONT','/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'))
report=[]
with sync_playwright() as p:
 browser=p.chromium.launch(executable_path=shutil.which('chromium') or None,args=['--no-sandbox']);page=browser.new_page(device_scale_factor=1)
 for width in [390,900]:
  page.set_viewport_size({'width':width,'height':600});page.goto('about:blank');page.evaluate('''async ({hasFont,fontURL})=>{document.body.innerHTML=`<style>${hasFont?'@font-face{font-family:TestFace;src:url('+fontURL+') format("truetype")}':''}*{box-sizing:border-box}body{margin:0;background:white}#fixture{width:100%;height:460px;padding:20px;background:#fff;color:#173c56;font-family:${hasFont?'TestFace,':' '}Arial,sans-serif;font-size:16px}.grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}.tile{padding:16px;background:#e5eef5;border-radius:8px}.art{position:relative;height:100px;background:linear-gradient(90deg,#dcecf3,#9fb8d0);margin:12px 0}.art span{position:absolute;display:block;width:90px;height:65px;left:25px;top:12px;background:#e5a030;z-index:2}.art i{position:absolute;display:block;width:90px;height:60px;left:70px;top:29px;background:#236d82;z-index:1}@media(max-width:500px){.grid{grid-template-columns:1fr}}</style><section id="fixture"><div style="font-size:27px">Document compiler</div><p>${hasFont?'Unicode: Ελληνικά, Привет, café':'Native text and vectors'}</p><div class="grid"><div class="tile">Revenue 1,248</div><div class="tile">Projects 12</div></div><div class="art"><span></span><i></i></div><svg width="180" height="44"><rect x="4" y="4" width="60" height="34" rx="6" fill="#236d82"/><circle cx="95" cy="22" r="18" fill="#e5a030"/></svg></section>`;await document.fonts.ready;}''',{'hasFont':font.is_file(),'fontURL':'data:font/ttf;base64,'+base64.b64encode(font.read_bytes()).decode() if font.is_file() else ''});page.locator('#fixture').screenshot(path=str(out/f'browser-{width}.png'))
  for subset in [True,False]:
   result=page.evaluate('''async ({width,subset,moduleURL})=>{const {renderPDF}=await import(moduleURL);const r=await renderPDF({source:document.querySelector('#fixture'),page:{format:[width*.75,460*.75],margin:0},scale:'native',subsetFonts:subset});return {data:Array.from(r.bytes),warnings:r.warnings,pages:r.pages}}''',{'width':width,'subset':subset,'moduleURL':'data:text/javascript;base64,'+base64.b64encode((ROOT/'ridulian.mjs').read_bytes()).decode()});data=bytes(result['data']);name=f'{width}-'+('subset' if subset else 'full');(out/f'{name}.pdf').write_bytes(data)
   doc=fitz.open(stream=data,filetype='pdf');assert len(doc)==1;txt=doc[0].get_text();assert 'Document compiler' in txt,repr(txt);assert not font.is_file() or 'Ελληνικά' in txt,repr(txt);pix=doc[0].get_pixmap(matrix=fitz.Matrix(4/3,4/3),alpha=False);pix.save(str(out/f'{name}.png'));a=np.asarray(Image.open(out/f'browser-{width}.png').convert('RGB'),dtype=float);b=np.asarray(Image.open(out/f'{name}.png').convert('RGB'),dtype=float);assert a.shape==b.shape,(a.shape,b.shape);mae=float(np.abs(a-b).mean());Image.fromarray(np.abs(a-b).astype('uint8')).save(out/f'{name}-diff.png');report.append({'viewport':width,'subset':subset,'bytes':len(data),'mean_absolute_rgb_error':round(mae,3),'warnings':result['warnings'],'text_verified':True});assert mae<20,mae
  if font.is_file():assert report[-2]['bytes']<report[-1]['bytes']
 browser.close()
(out/'report.json').write_text(json.dumps(report,indent=2));print(json.dumps(report,indent=2))
