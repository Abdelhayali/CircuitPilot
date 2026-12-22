"""Checks ChipPilot's analog templates (js/analogtemplates.js) with the real tools.
  python tools/check_templates.py [id ...] [--layout] [--set id:name=value,name=value] [--log] [--tune rounds]
Simulates each template against its own targets; --layout also draws it and runs DRC and LVS.
Set CP_DATA_DIR to a scratch folder to keep the app's own data out of it. Results: <CP_DATA_DIR>/templates.json"""
import json, os, subprocess, sys, time
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
sys.stdout.reconfigure(encoding='utf-8')
import chiptools as c
T = json.loads(subprocess.run(['node', '-e', "process.stdout.write(JSON.stringify(require('./js/analogtemplates.js').TEMPLATES))"], cwd=ROOT, capture_output=True, encoding='utf-8', check=True).stdout)
args, ids, sets, layout, log, tune = sys.argv[1:], [], {}, False, False, 0
while args:
    a = args.pop(0)
    if a == '--layout': layout = True
    elif a == '--log': log = True
    elif a == '--tune': tune = int(args.pop(0))
    elif a == '--set':
        i, kv = args.pop(0).split(':'); sets[i] = dict(x.split('=') for x in kv.split(','))
    else: ids.append(a)
out = os.path.join(os.environ.get('CP_DATA_DIR') or '.', 'templates.json')
done = json.load(open(out, encoding='utf-8')) if os.path.exists(out) else {}
bad = 0
for i in ids or T:
    t = T[i]; nl = t['netlist']; t0 = time.time()
    try:
        for k, v in sets.get(i, {}).items(): nl = c.spice_set_param(nl, k, v)
        if tune:
            c.analog_tune({'netlist': nl, 'own': t['own'], 'tests': t['tests'], 'targets': t['targets'], 'conditions': t['cond'], 'digital': {'files': {t['logic']['name']: t['logic']['text']}} if t.get('logic') else None, 'tune': t['tune'], 'rounds': tune})
            while (z := c.analog_tune({'action': 'state'}))['state'] == 'running': time.sleep(1)
            print('    tuned', i, z.get('runs'), 'runs', z.get('seconds'), 's', flush=True); print('    tuned', i, z.get('round'), 'rounds, score', z.get('score'), z.get('params'), z.get('error', '')); nl = z.get('netlist') or nl; time.sleep(.2)
        r = c.analog({'netlist': nl, 'own': t['own'], 'tests': t['tests'], 'targets': t['targets'], 'conditions': t['cond'], 'digital': {'files': {t['logic']['name']: t['logic']['text']}} if t.get('logic') else None})
        rec = done.setdefault(i, {}); rec['sim'] = bool(r.get('all_pass')); rec['values'] = r.get('values')
        print(('PASS ' if rec['sim'] else 'FAIL ') + i, f'{time.time()-t0:.0f}s', ' '.join(f"{k}={v:.4g}" if isinstance(v, (int, float)) else f'{k}={v}' for k, v in (r.get('values') or {}).items()))
        if not rec['sim']:
            print('   ', [x for x in r.get('rows', []) if not x.get('pass', True)]); print('   ', r.get('warnings'), r.get('error', ''))
        if log: print(json.dumps(r.get('logs'), indent=1).replace('\\n', '\n')[-6000:])
        if layout:
            t0 = time.time(); L = c.layout({'netlist': nl, 'drc': True})
            rec['layout'] = {k: L.get(k) for k in ('ok', 'clean', 'width', 'height', 'lvs', 'drc', 'error')}
            print('    layout', 'CLEAN' if L.get('clean') else 'NOT CLEAN', f'{time.time()-t0:.0f}s', json.dumps(rec['layout'])[:700])
        bad += not rec['sim'] or (layout and not L.get('clean'))
    except Exception as e:
        bad += 1; print('ERROR', i, str(e)[:900])
    sys.stdout.flush()
    json.dump(done, open(out, 'w', encoding='utf-8'), indent=1)
print('all good' if not bad else f'{bad} to fix'); sys.exit(bool(bad))
