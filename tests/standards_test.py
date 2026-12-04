"""Browser and PDF structure checks, not an ISO conformance validator."""
import base64, json, os, pathlib, shutil, subprocess, sys, xml.etree.ElementTree as ET
try:
 import pymupdf as fitz
except ImportError:
 import fitz
from playwright.sync_api import sync_playwright
root=pathlib.Path(__file__).resolve().parent.parent
out=pathlib.Path(sys.argv[1] if len(sys.argv)>1 else 'standards-output');out.mkdir(parents=True,exist_ok=True)
font=pathlib.Path(os.environ.get('DOMPDF_FONT','/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf')).read_bytes()
icc=pathlib.Path(os.environ.get('DOMPDF_ICC','/usr/share/color/icc/ghostscript/srgb.icc')).read_bytes()
module='data:text/javascript;base64,'+base64.b64encode((root/'ridulian.mjs').read_bytes()).decode()
report={}
with sync_playwright() as p:
 browser=p.chromium.launch(executable_path=shutil.which('chromium') or None,args=['--no-sandbox']);page=browser.new_page(viewport={'width':640,'height':400})
 page.set_content('''<style>body{margin:0;font-family:ArchiveFace;color:#183c56}article{width:640px;height:400px;padding:24px;box-sizing:border-box;background:#fff}h1{font-size:26px;font-weight:400}p{font-size:16px}.bar{width:360px;height:30px;background:#236d82;border-radius:6px}</style><article><h1>Native document export</h1><p>Searchable text: Ελληνικά, Привет, café.</p><div class="bar"></div><p>Vector graphics and embedded fonts.</p></article>''')
 page.evaluate('''async b64=>{const font=new FontFace('ArchiveFace',Uint8Array.from(atob(b64),c=>c.charCodeAt(0)));document.fonts.add(await font.load());await document.fonts.ready}''',base64.b64encode(font).decode())
 args={'module':module,'font':base64.b64encode(font).decode(),'icc':base64.b64encode(icc).decode()}
 for standard in ['PDF-1.7','PDF-2.0','PDF/A-2b']:
  data=page.evaluate('''async ({module,font,icc,standard})=>{const {renderPDF}=await import(module);const from=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));const r=await renderPDF({source:document.querySelector('article'),fontData:{ArchiveFace:from(font)},iccProfile:from(icc),standard,metadata:{title:'Archive & report <2026>',author:'Example',subject:'Native PDF test',created:'2026-12-02T12:00:00Z'},page:{format:[480,300],margin:0},documentId:'00112233445566778899aabbccddeeff'});return Array.from(r.bytes)}''',{**args,'standard':standard})
  name=standard.replace('/','-');f=out/(name+'.pdf');f.write_bytes(bytes(data));doc=fitz.open(f);assert len(doc)==1;assert 'Ελληνικά' in doc[0].get_text();assert doc.metadata['format']==('PDF 2.0' if standard=='PDF-2.0' else 'PDF 1.7');assert '00112233445566778899AABBCCDDEEFF' in doc.pdf_trailer().upper();xmp=ET.fromstring(doc.get_xml_metadata());ns={'dc':'http://purl.org/dc/elements/1.1/','rdf':'http://www.w3.org/1999/02/22-rdf-syntax-ns#','pdfaid':'http://www.aiim.org/pdfa/ns/id/'};assert xmp.find('.//dc:title/rdf:Alt/rdf:li',ns).text=='Archive & report <2026>';assert (xmp.find('.//pdfaid:part',ns) is not None)==(standard=='PDF/A-2b');assert doc.xref_get_key(doc.pdf_catalog(),'OutputIntents')[0]=='array';assert any('Type0' in x for x in doc[0].get_fonts());doc[0].get_pixmap().save(out/(name+'.png'));subprocess.run(['pdftotext',str(f),'-'],check=True,capture_output=True);report[standard]={'parsed':True,'unicode':True,'xmp':True,'output_intent':True,'id':True,'bytes':len(data),'formally_validated':False}
 for test in ['missingICC','missingFont','invalidICC','unknownStandard','invalidID']:
  message=page.evaluate('''async ({module,font,icc,test})=>{const {renderPDF}=await import(module);const from=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));try{await renderPDF({source:document.querySelector('article'),standard:test==='unknownStandard'?'PDF/A-9':'PDF/A-2b',autoFonts:false,fontData:test==='missingFont'?{}:{ArchiveFace:from(font)},iccProfile:test==='missingICC'?undefined:test==='invalidICC'?new Uint8Array(12):from(icc),documentId:test==='invalidID'?'invalid':undefined});return null}catch(e){return e.message}}''',{**args,'test':test});assert message,test;report[test]=message
 browser.close()
(out/'standards-report.json').write_text(json.dumps(report,indent=2));print(json.dumps(report,indent=2))
