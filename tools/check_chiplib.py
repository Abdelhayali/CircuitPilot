"""Checks ChipPilot's digital library (chiplib/) with the real tools and writes js/digitaltemplates.js from it.
  python tools/check_chiplib.py [id ...] [--build-js]
For each block of chiplib/index.json: the testbench must print PASS (Icarus Verilog), and Yosys must turn the design into
gates without latches, loops or missing drivers. Reports the number of cells. --build-js only writes the js file."""
import json, os, re, shutil, subprocess, sys
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); sys.path.insert(0, ROOT)
sys.stdout.reconfigure(encoding='utf-8')
LIB = os.path.join(ROOT, 'chiplib')
index = json.load(open(os.path.join(LIB, 'index.json'), encoding='utf-8'))
def text(n): return open(os.path.join(LIB, n), encoding='utf-8').read().replace('\r', '')
def build_js():
    res = os.path.join(LIB, 'results.json'); cells = json.load(open(res, encoding='utf-8')) if os.path.exists(res) else {}
    files = {n: text(n) for b in index['blocks'] for n in b['files']}
    blocks = [dict(b, cells=cells.get(b['id'], {}).get('cells'), flops=cells.get(b['id'], {}).get('flops')) for b in index['blocks']]
    dump = lambda x: json.dumps(x, ensure_ascii=False, indent=0).replace('</', '<\\/')
    with open(os.path.join(ROOT, 'js', 'digitaltemplates.js'), 'w', encoding='utf-8', newline='\n') as f:
        f.write("'use strict';\n// ChipPilot's library of digital blocks. Written by tools/check_chiplib.py from the folder chiplib: change the files there, not here.\nconst DigitalTemplates = (() => {\nconst FILES = " + dump(files) + ";\nconst BLOCKS = " + dump(blocks) + ";\nconst FAMILIES = " + dump(index['families']) + ";\nconst get = id => { const b = BLOCKS.find(x => x.id === id); return b && Object.assign({}, b, { files: Object.fromEntries(b.files.map(n => [n, FILES[n]])) }); };\nreturn { BLOCKS, FAMILIES, get };\n})();\nif (typeof module !== 'undefined') module.exports = DigitalTemplates;\n")
if '--build-js' in sys.argv: build_js(); sys.exit()
import chiptools as c
ids = [a for a in sys.argv[1:] if not a.startswith('-')]
todo = [b for b in index['blocks'] if not ids or b['id'] in ids]
tmp = os.path.join(os.environ.get('CP_DATA_DIR') or os.path.join(ROOT, 'exports'), 'chiplib'); shutil.rmtree(tmp, ignore_errors=True); os.makedirs(tmp)
sh = ['export HOME=/sim']
for b in todo:
    d = os.path.join(tmp, b['id']); os.makedirs(d)
    for n in b['files']: open(os.path.join(d, n), 'w', encoding='utf-8', newline='\n').write(text(n))
    vs = [n for n in b['files'] if n.endswith('.v')]; des = [n for n in vs if not n.endswith('_tb.v')]; tb = next(n for n in vs if n.endswith('_tb.v'))[:-2]
    sh.append(f"cd /sim/{b['id']}; (iverilog -g2012 -Wall -Wno-timescale -s {tb} -o s.vvp {' '.join(vs)} && timeout 100 vvp -n s.vvp) > sim.log 2>&1")
    sh.append(f"yosys -q -p 'read_verilog {' '.join(des)}; hierarchy -check -top {b['top']}; synth -flatten -top {b['top']}; check -assert; select -assert-none t:$_DLATCH*; tee -o stat.json stat -json' > yosys.log 2>&1; echo \"[exit $?]\" >> yosys.log")
subprocess.run(c._argv('cp-chiplib', {'/sim': tmp}, '/sim', '\n'.join(sh)), capture_output=True, timeout=3000)
bad, res = 0, {}
rp = os.path.join(LIB, 'results.json')
if os.path.exists(rp): res = json.load(open(rp, encoding='utf-8'))
for b in todo:
    d = os.path.join(tmp, b['id']); rd = lambda n: open(os.path.join(d, n), encoding='utf-8', errors='replace').read() if os.path.exists(os.path.join(d, n)) else ''
    s, y = rd('sim.log'), rd('yosys.log'); ps = re.findall(r'(?m)^PASS.*', s); ok = bool(ps) and not re.search(r'(?m)^FAIL|error:', s); yok = '[exit 0]' in y
    st = json.loads(rd('stat.json') or '{}').get('design', {}); by = st.get('num_cells_by_type', {}); cells = st.get('num_cells'); fl = sum(v for k, v in by.items() if 'DFF' in k)
    print(('PASS ' if ok and yok else 'FAIL ') + f"{b['id']:14}{cells or 0:7} cells {fl:5} flip-flops  " + (ps[0] if ps else ''))
    if not ok: print('   ', '\n    '.join([l for l in s.splitlines() if 'VCD' not in l][:8]))
    if not yok: print('    yosys:', y[-500:])
    if ok and yok: res[b['id']] = {'cells': cells, 'flops': fl, 'says': ps[0]}
    w = [l for l in s.splitlines() if 'warning' in l and '_tb.v' not in l]
    if w: print('    ', '\n     '.join(w[:3]))
    bad += not (ok and yok)
json.dump(res, open(rp, 'w', encoding='utf-8', newline='\n'), indent=1); build_js()
print(f'{len(todo) - bad} of {len(todo)} pass'); sys.exit(bool(bad))
