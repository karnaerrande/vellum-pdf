"""Optional integration test: Python fonttools, playwright, pymupdf and system HarfBuzz.
HarfBuzz is only the test-side shaping provider; no fonts or native binaries shipped.
"""
import base64, ctypes as C, ctypes.util, io, json, os, pathlib, shutil, sys
from fontTools.ttLib import TTFont
try:
 import pymupdf as fitz
except ImportError:
 import fitz
from playwright.sync_api import sync_playwright
P=pathlib.Path(__file__).resolve().parent.parent; out=pathlib.Path(sys.argv[1] if len(sys.argv)>1 else 'advanced-output');out.mkdir(exist_ok=True,parents=True)
hb_lib=os.environ.get('DOMPDF_HARFBUZZ_LIB') or ctypes.util.find_library('harfbuzz') or ctypes.util.find_library('libharfbuzz-0')
if not hb_lib:raise RuntimeError('HarfBuzz shared library not found; set DOMPDF_HARFBUZZ_LIB or install libharfbuzz')
hb=C.CDLL(hb_lib); ptr=C.c_void_p; ui=C.c_uint; i=C.c_int
class Info(C.Structure):_fields_=[('codepoint',ui),('mask',ui),('cluster',ui),('var1',ui),('var2',ui)]
class Pos(C.Structure):_fields_=[('x_advance',i),('y_advance',i),('x_offset',i),('y_offset',i),('var',ui)]
def bind(n,restype,args):
 f=getattr(hb,n);f.restype=restype;f.argtypes=args;return f
blob=bind('hb_blob_create',ptr,[C.c_char_p,ui,i,ptr,ptr]);face=bind('hb_face_create',ptr,[ptr,ui]);font=bind('hb_font_create',ptr,[ptr]);upem=bind('hb_face_get_upem',ui,[ptr]);scale=bind('hb_font_set_scale',None,[ptr,i,i]);ot=bind('hb_ot_font_set_funcs',None,[ptr]);buffer=bind('hb_buffer_create',ptr,[]);add=bind('hb_buffer_add_utf8',None,[ptr,C.c_char_p,i,ui,i]);guess=bind('hb_buffer_guess_segment_properties',None,[ptr]);shape=bind('hb_shape',None,[ptr,ptr,ptr,ui]);infos=bind('hb_buffer_get_glyph_infos',C.POINTER(Info),[ptr,C.POINTER(ui)]);positions=bind('hb_buffer_get_glyph_positions',C.POINTER(Pos),[ptr,C.POINTER(ui)])
def shaped(data,text,size):
 b=blob(data,len(data),0,None,None);f=face(b,0);fo=font(f);u=upem(f);scale(fo,u,u);ot(fo);bu=buffer();t=text.encode();add(bu,t,len(t),0,len(t));guess(bu);shape(fo,bu,None,0);n=ui();ii=infos(bu,C.byref(n));pp=positions(bu,C.byref(n));x=y=0;res=[]
 for j in range(n.value):
  p=pp[j];res.append(dict(id=ii[j].codepoint,x=(x+p.x_offset)*size/u,y=(y+p.y_offset)*size/u));x+=p.x_advance;y+=p.y_advance
 for name,obj in [('buffer',bu),('font',fo),('face',f),('blob',b)]:bind('hb_'+name+'_destroy',None,[ptr])(obj)
 return res
cases=[('Arabic','السلام عليكم','rtl','NotoSansArabic-Regular.ttf'),('Devanagari','नमस्ते दुनिया','ltr','NotoSansDevanagari-Regular.ttf'),('Latin','office affine','ltr','DejaVuSans.ttf')]
report=[]
with sync_playwright() as pw:
 br=pw.chromium.launch(executable_path=shutil.which('chromium') or None,args=['--no-sandbox']); page=br.new_page(viewport={'width':700,'height':250},device_scale_factor=1)
 for label,text,direction,name in cases:
  default=('/usr/share/fonts/truetype/dejavu/' if label=='Latin' else '/usr/share/fonts/truetype/noto/')+name;path=pathlib.Path(os.environ.get('DOMPDF_'+label.upper()+'_FONT',default));data=path.read_bytes();ft=TTFont(io.BytesIO(data));ft.flavor='woff';wo=io.BytesIO();ft.save(wo);woff=wo.getvalue();ft.flavor='woff2';w2=io.BytesIO();ft.save(w2);woff2=w2.getvalue();g=shaped(data,text,32)
  pack=lambda b:base64.b64encode(b).decode();page.goto('about:blank');result=page.evaluate('''async ({module,woff,woff2,ttf,text,direction,glyphs})=>{const {renderPDF,decodeFont}=await import(module);const decode=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));let hook=false;await decodeFont(decode(woff2),{woff2Decoder:()=>{hook=true;return decode(ttf)}});document.body.innerHTML=`<style>@font-face{font-family:Fixture;src:url(data:font/woff;base64,${woff}) format('woff')}*{box-sizing:border-box}body{margin:0}#fixture{height:160px;padding:24px;background:white;color:#162c42;font:32px Fixture;direction:${direction}}</style><section id="fixture" lang="${direction==='rtl'?'ar':'en'}">${text}</section>`;await document.fonts.ready;let calls=[];const result=await renderPDF({source:document.querySelector('#fixture'),page:{format:[525,120],margin:0},scale:'native',shaper:args=>{calls.push({text:args.text,direction:args.direction});if(args.text!==text)throw Error('Unexpected run '+args.text);return glyphs}});return {data:Array.from(result.bytes),warnings:result.warnings,calls,hook}}''',{'module':'data:text/javascript;base64,'+pack((P/'ridulian.mjs').read_bytes()),'woff':pack(woff),'woff2':pack(woff2),'ttf':pack(data),'text':text,'direction':direction,'glyphs':g})
  pdf=bytes(result['data']);assert result['calls']==[{'text':text,'direction':direction}],result;assert result['hook'];assert b'/ActualText' not in pdf or b'/FlateDecode' in pdf;assert b'/FlateDecode' in pdf;d=fitz.open(stream=pdf,filetype='pdf');assert len(d)==1;ex=d[0].get_text().strip();(out/(label+'.pdf')).write_bytes(pdf);d[0].get_pixmap(matrix=fitz.Matrix(4/3,4/3)).save(out/(label+'.png'));page.locator('#fixture').screenshot(path=str(out/(label+'-browser.png')));report.append(dict(script=label,source=text,extracted=ex,glyphs=len(g),codepoints=len(text),bytes=len(pdf),woff1=True,woff2_hook=True,warnings=result['warnings']));print(report[-1]);assert ex==text,(ex,text)
 br.close()
(out/'report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
