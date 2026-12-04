"""Run all inherited tests, preserving reference reports. Exit nonzero on failure."""
import os, pathlib, subprocess, sys, json, shutil
root=pathlib.Path(__file__).resolve().parent.parent
out=root/'test-output';out.mkdir(exist_ok=True)
# Paint fixture writes into its own source directory. Run a copy to isolate outputs.
paint=out/'paint';paint.mkdir(exist_ok=True)
shutil.copy2(root/'tests'/'paint_test.py',paint/'paint_test.py')
shutil.copy2(root/'ridulian.mjs',paint/'ridulian.mjs')
py=sys.executable
env={**os.environ,'PYTHONIOENCODING':'utf-8','PYTHONUTF8':'1'}
jobs=[
 ('syntax',['node','--check','ridulian.mjs']),
 ('benchmark',['node','bench/benchmark.mjs']),
 ('responsive',[py,'tests/regression.py','--out',str(out/'responsive')]),
 ('paint',[py,str(paint/'paint_test.py')]),
 ('fonts',[py,'tests/font_test.py',str(out/'fonts')]),
 ('shaping',[py,'tests/advanced_test.py',str(out/'shaping')]),
 ('standards',[py,'tests/standards_test.py',str(out/'standards')]),
 ('tagged',[py,'tests/tagged_test.py',str(out/'tagged')])
]
results={}
for name,cmd in jobs:
 print('RUN',name,flush=True)
 try:
  p=subprocess.run(cmd,cwd=root,env=env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,encoding='utf-8',errors='replace',timeout=300)
  (out/(name+'.log')).write_text(p.stdout,encoding='utf-8');results[name]=p.returncode
 except (OSError,subprocess.TimeoutExpired) as e:
  (out/(name+'.log')).write_text(str(e),encoding='utf-8');results[name]=-1
 print(name, 'PASS' if results[name]==0 else 'FAIL',flush=True)
(out/'summary.json').write_text(json.dumps(results,indent=2),encoding='utf-8');sys.exit(int(any(results.values())))
