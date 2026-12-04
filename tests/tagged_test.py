"""Structural and rendering tests; not a PDF/UA validator."""
import base64,json,pathlib,shutil,sys,re,subprocess
try:
 import pymupdf as fitz
except ImportError:
 import fitz
from playwright.sync_api import sync_playwright
root=pathlib.Path(__file__).resolve().parent.parent
out=pathlib.Path(sys.argv[1] if len(sys.argv)>1 else 'tagged-output');out.mkdir(parents=True,exist_ok=True)
module='data:text/javascript;base64,'+base64.b64encode((root/'ridulian.mjs').read_bytes()).decode()
html='''<!doctype html><html lang="en-US"><style>body{margin:0;font:16px Arial;color:#183c56}article{width:600px;padding:24px;box-sizing:border-box}h1{font-size:28px}h2{font-size:20px}table{border-collapse:collapse}td,th{border:1px solid #aaa;padding:8px}.spacer{height:230px;background:#e7eef2}svg{width:100px;height:70px}</style><article><h1>Accessible document</h1><p>Read the <a href="https://example.com">source material</a> before continuing.</p><section><h2>Summary</h2><p>First section in logical order.</p><table><caption>Results</caption><thead><tr><th scope="col">Metric</th><th scope="col">Value</th></tr></thead><tbody><tr><td>Requests</td><td>42</td></tr></tbody></table><svg viewBox="0 0 100 70" aria-label="Blue rectangle"><rect width="100" height="70" fill="#236d82"/></svg><div class="spacer" aria-hidden="true"></div></section><section><h2>Next page</h2><p>Second section in logical order.</p><ul><li>First item</li><li>Second item</li></ul></section></article></html>'''
with sync_playwright() as p:
 browser=p.chromium.launch(executable_path=shutil.which('chromium') or None,args=['--no-sandbox']);page=browser.new_page(viewport={'width':600,'height':400});page.set_content(html)
 result={}
 for tagged in [False,True]:
  r=page.evaluate('''async ({module,tagged})=>{const {renderPDF}=await import(module);const p=await renderPDF({source:document.querySelector('article'),tagged,standard:'PDF-1.7',page:{format:[450,300],margin:0},metadata:{title:'Accessible document'}});return {bytes:Array.from(p.bytes),warnings:p.accessibilityWarnings}}''',{'module':module,'tagged':tagged})
  file=out/('tagged.pdf' if tagged else 'untagged.pdf');file.write_bytes(bytes(r['bytes']));result[tagged]=(file,r)
 browser.close()
a,b=[fitz.open(result[t][0]) for t in [False,True]];assert len(a)==len(b)>=2
for x,y in zip(a,b):
 assert x.get_pixmap().samples==y.get_pixmap().samples
 assert x.get_text()==y.get_text()
cat=b.pdf_catalog();assert b.xref_get_key(cat,'MarkInfo/Marked')==('bool','true');assert b.xref_get_key(cat,'Lang')[1]=='en-US'
ref=lambda value:int(value.split()[0]);tree=ref(b.xref_get_key(cat,'StructTreeRoot')[1]);parent=ref(b.xref_get_key(tree,'ParentTree')[1]);roles=[];refs=[];mcr=[];objr=[]
def walk(x):
 roles.append(b.xref_get_key(x,'S')[1]);refs.append(x)
 kids=b.xref_get_key(x,'K')[1];mcr.extend((int(pg),int(mcid)) for pg,mcid in re.findall(r'/Type\s*/MCR\s*/Pg\s*(\d+) 0 R\s*/MCID\s*(\d+)',kids));objr.extend(int(y) for y in re.findall(r'/Obj\s*(\d+) 0 R',kids))
 # Only indirect StructElem children; refs in direct MCR/OBJR dictionaries are not structure elements.
 for k in re.findall(r'(\d+) 0 R',kids):
  k=int(k)
  if b.xref_get_key(k,'Type')[1]=='/StructElem':
   assert ref(b.xref_get_key(k,'P')[1])==x;walk(k)
walk(ref(b.xref_get_key(tree,'K')[1].strip('[] ')))
for role in ['/Document','/Art','/Sect','/H1','/H2','/P','/Table','/TH','/TD','/Figure','/Link','/L','/LI','/Lbl','/LBody']:assert role in roles,role
nums=b.xref_get_key(parent,'Nums')[1];arrays=re.findall(r'(\d+)\s*\[([^\]]*)\]',nums)
for index,p in enumerate(b):
 assert b.xref_get_key(p.xref,'StructParents')==('int',str(index));data=b.xref_stream(p.get_contents()[0]).decode();ids=[int(y) for y in re.findall(r'/MCID (\d+)',data)];assert ids==list(range(len(ids)));assert sorted(i for pg,i in mcr if pg==p.xref)==ids
 owners=[int(k) for k in re.findall(r'(\d+) 0 R',dict(arrays)[str(index)])];assert len(owners)==len(ids);assert all(k in refs for k in owners)
assert objr and all(b.xref_get_key(x,'StructParent')[0]=='int' for x in objr)
assert any(b.xref_get_key(x,'Alt')[1]=='Blue rectangle' for x in refs)
assert 'List markers not captured as Lbl' not in result[True][1]['warnings']
report={'pages':len(b),'visual_pixels_identical':True,'text_extraction_identical':True,'structure_elements':len(refs),'roles':sorted(set(roles)),'marked_content_references':len(mcr),'link_object_references':len(objr),'parent_tree_verified':True,'language_verified':True,'figure_alt_verified':True,'accessibility_warnings':result[True][1]['warnings'],'pdf_ua_validated':False}
(out/'tagged-report.json').write_text(json.dumps(report,indent=2));print(json.dumps(report,indent=2));b[0].get_pixmap().save(out/'tagged-preview.png')
