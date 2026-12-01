"""CircuitPilot Trainer — fine-tune any local or Hugging Face model, with progress bars and benchmarks.

    python trainer/server.py            (Windows: run.bat · Linux: ./run.sh)

A small local web app (this file needs only Python's standard library) opened in its own window. The heavy work runs
in worker.py inside the training Python environment (PyTorch, Transformers, PEFT) — set up from the app's Setup page,
or point it to an existing environment. One job at a time (the GPU is shared); jobs keep running when the window is
closed, and the app stops by itself a while after the window closes when nothing is running.
"""
import json, os, re, shutil, signal, subprocess, sys, threading, time, urllib.parse, webbrowser, glob
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)                       # the CircuitPilot checkout (for the CircuitPilot dataset / benchmark)
WIN = os.name == 'nt'
HOME = os.path.join(os.environ.get('LOCALAPPDATA') or os.path.expanduser('~/.local/share'), 'CircuitPilot', 'trainer')
SETTINGS = os.path.join(HOME, 'settings.json')
PORT = int(os.environ.get('CP_TRAINER_PORT', 5181))

def venv_python(d):
    return os.path.join(d, 'Scripts', 'python.exe') if WIN else os.path.join(d, 'bin', 'python')

def first(*ps):
    for p in ps:
        if p and os.path.exists(p): return p
    return ''

def defaults():
    ws = os.path.join(HOME, 'workspace')
    return {
        'workspace': ws,
        # the training environment: our own venv, or an existing one (e.g. the CircuitPilot repo's finetune/.venv)
        'python': first(venv_python(os.path.join(HOME, 'venv')), venv_python(os.path.join(REPO, 'finetune', '.venv'))) or venv_python(os.path.join(HOME, 'venv')),
        'hf_token': '',
        'llama_cpp': first(os.path.join(REPO, 'finetune', 'tools-llama.cpp')),
        'llama_bin': first(os.path.join(REPO, 'finetune', 'tools-llama.cpp-bin'), *glob.glob(os.path.join(os.environ.get('LOCALAPPDATA', '/nonexistent'), 'CircuitPilot', 'llama-cuda', '*'))),
        'node': shutil.which('node') or '',
        'extra_models': [], 'extra_datasets': [],
        'mem_fraction': 0.85,
    }

def load_settings():
    s = defaults()
    try: s.update(json.load(open(SETTINGS, encoding='utf-8')))
    except Exception: pass
    return s

def save_settings(s):
    os.makedirs(HOME, exist_ok=True)
    json.dump(s, open(SETTINGS, 'w', encoding='utf-8'), indent=1)

S = load_settings()
for d in ('models', 'datasets', 'runs', 'bench'): os.makedirs(os.path.join(S['workspace'], d), exist_ok=True)

# ------------------------------------------------------------------ GPUs (nvidia-smi, refreshed in the background)
GPUS = {'list': [], 'at': 0}
def poll_gpus():
    while True:
        try:
            out = subprocess.run(['nvidia-smi', '--query-gpu=index,name,memory.used,memory.total,utilization.gpu,temperature.gpu,driver_model.current',
                                  '--format=csv,noheader,nounits'], capture_output=True, text=True, timeout=10,
                                 creationflags=0x08000000 if WIN else 0).stdout
            L = []
            for line in out.strip().splitlines():
                f = [x.strip() for x in line.split(',')]
                if len(f) >= 6: L.append({'index': int(f[0]), 'name': f[1], 'mem_used': int(float(f[2])), 'mem_total': int(float(f[3])), 'util': int(float(f[4]) if f[4].replace('.', '').isdigit() else 0), 'temp': f[5], 'mode': f[6] if len(f) > 6 else ''})
            GPUS['list'] = L
        except Exception:
            GPUS['list'] = []
        GPUS['at'] = time.time()
        time.sleep(3)
threading.Thread(target=poll_gpus, daemon=True).start()

# ------------------------------------------------------------------ jobs (one at a time)
JOB = {'cur': None}
HISTORY = []          # finished jobs this session (newest last)
LOCK = threading.Lock()

class Job:
    def __init__(self, kind, args, title, cmd, env=None, cwd=None):
        self.id = str(int(time.time() * 1000)); self.kind, self.args, self.title = kind, args, title
        self.status, self.progress, self.logs, self.series, self.result, self.error = 'running', {'pct': 0, 'msg': 'Starting…'}, [], [], None, None
        self.started, self.ended = time.time(), None
        kw = dict(stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, cwd=cwd or HERE, env=env,
                  text=True, encoding='utf-8', errors='replace', bufsize=1)
        if WIN: kw['creationflags'] = 0x08000000 | 0x00000200   # no console window, own process group
        else: kw['start_new_session'] = True
        self.p = subprocess.Popen(cmd, **kw)
        threading.Thread(target=self.read, daemon=True).start()

    def read(self):
        for line in self.p.stdout:
            line = line.rstrip('\n')
            if line.startswith('@@'):
                try: ev = json.loads(line[2:])
                except Exception: continue
                t = ev.get('type')
                if t == 'progress':
                    self.progress = ev
                    if ev.get('step') is not None: self.series.append({k: ev.get(k) for k in ('step', 'loss', 'loss_avg', 'eval_loss', 'lr', 'gpu_gb', 'tok_s')})
                elif t == 'done': self.result = ev.get('result')
                elif t == 'error': self.error = ev.get('error')
                continue
            # pip / tqdm progress lines → the bar
            m = re.search(r'(\d{1,3})%\|', line)
            if m and self.kind in ('setup',): self.progress = {'pct': int(m.group(1)), 'msg': line[-120:]}
            self.logs.append(line)
            if len(self.logs) > 4000: del self.logs[:1000]
        code = self.p.wait()
        self.ended = time.time()
        if self.status == 'stopping': self.status = 'stopped'
        elif code == 0 and not self.error: self.status = 'done'; self.progress = dict(self.progress, pct=100)
        else: self.status = 'failed'; self.error = self.error or (self.logs[-1] if self.logs else f'exit code {code}')
        with LOCK:
            HISTORY.append(self.view(full=False))
            if JOB['cur'] is self: JOB['cur'] = None
        if self.kind == 'env' and self.result: ENV['info'] = self.result
        if self.kind == 'setup' and self.status == 'done' and self.result and self.result.get('python'):
            S['python'] = self.result['python']; save_settings(S)

    def stop(self):
        if self.status != 'running': return
        self.status = 'stopping'
        # training: ask it to save first (the STOP file), then end the process tree if it does not
        if self.kind == 'train' and self.args.get('out'):
            open(os.path.join(self.args['out'], 'STOP'), 'w').close()
            threading.Timer(120, self.kill).start()
        else: self.kill()

    def kill(self):
        if self.p.poll() is not None: return
        try:
            if WIN: subprocess.run(['taskkill', '/T', '/F', '/PID', str(self.p.pid)], capture_output=True, creationflags=0x08000000)
            else: os.killpg(self.p.pid, signal.SIGTERM)
        except Exception: self.p.kill()

    def view(self, full=True, since=0):
        v = {'id': self.id, 'kind': self.kind, 'title': self.title, 'status': self.status, 'progress': self.progress, 'result': self.result,
             'error': self.error, 'started': self.started, 'ended': self.ended, 'args': {k: v for k, v in self.args.items() if k != 'token'}}
        if full: v['logs'] = self.logs[-300:]; v['series'] = self.series[since:]; v['series_len'] = len(self.series)
        return v

def start_job(kind, args, title):
    with LOCK:
        if JOB['cur'] and JOB['cur'].status in ('running', 'stopping'): raise RuntimeError('Another job is running: ' + JOB['cur'].title)
        py = S['python']
        env = dict(os.environ, PYTHONUNBUFFERED='1', PYTHONIOENCODING='utf-8', CUDA_DEVICE_ORDER='PCI_BUS_ID', HF_HUB_DISABLE_PROGRESS_BARS='1')
        if S.get('hf_token'): env['HF_TOKEN'] = S['hf_token']
        gpus = args.pop('gpus', None)
        if gpus is not None and gpus != 'all': env['CUDA_VISIBLE_DEVICES'] = ','.join(str(g) for g in (gpus if isinstance(gpus, list) else [gpus]))
        if kind == 'setup':
            cmd = [sys.executable, os.path.join(HERE, 'setup_env.py'), json.dumps(args)]
        else:
            if not os.path.exists(py): raise RuntimeError('The training Python environment is not set up yet: open Setup')
            cmd = [py, os.path.join(HERE, 'worker.py'), kind, json.dumps(args)]
        JOB['cur'] = Job(kind, args, title, cmd, env=env)
        return JOB['cur']

ENV = {'info': None}

# ------------------------------------------------------------------ models, datasets, runs
def dir_size(p):
    t = 0
    for r, _, fs in os.walk(p):
        for f in fs:
            try: t += os.path.getsize(os.path.join(r, f))
            except OSError: pass
    return t

def model_info(p):
    i = {'path': p, 'name': os.path.basename(p.rstrip('/\\')), 'kind': 'hf'}
    if p.lower().endswith('.gguf'):
        i.update(kind='gguf', gb=round(os.path.getsize(p) / 1e9, 2), note='GGUF: for benchmarks with llama-server (fine-tuning needs the Hugging Face weights)'); return i
    try:
        c = json.load(open(os.path.join(p, 'config.json'), encoding='utf-8'))
        tc = c.get('text_config') or c
        i['arch'] = (c.get('architectures') or ['?'])[0]; i['layers'] = tc.get('num_hidden_layers'); i['hidden'] = tc.get('hidden_size'); i['vocab'] = tc.get('vocab_size')
        i['ctx'] = tc.get('max_position_embeddings')
    except Exception: i['note'] = 'no config.json'
    try: i['source'] = json.load(open(os.path.join(p, 'trainer-source.json')))['repo']
    except Exception: pass
    if os.path.exists(os.path.join(p, 'adapter_config.json')): i['kind'] = 'lora'
    i['gb'] = round(dir_size(p) / 1e9, 2)
    return i

def list_models():
    out, seen = [], set()
    base = os.path.join(S['workspace'], 'models')
    cands = [os.path.join(base, d) for d in sorted(os.listdir(base))] + list(S.get('extra_models') or [])
    for p in cands:
        if p in seen or not os.path.exists(p): continue
        seen.add(p)
        if os.path.isdir(p):
            if os.path.exists(os.path.join(p, 'config.json')): out.append(model_info(p))
            for g in glob.glob(os.path.join(p, '*.gguf')): out.append(model_info(g))
            # a repo folder of an org/name download
            for sub in glob.glob(os.path.join(p, '*', 'config.json')): out.append(model_info(os.path.dirname(sub)))
        elif p.lower().endswith('.gguf'): out.append(model_info(p))
    for r in list_runs():   # exported GGUFs and merged models of the runs
        for g in glob.glob(os.path.join(r['path'], 'export', '*.gguf')): out.append(dict(model_info(g), run=r['name']))
        m = os.path.join(r['path'], 'merged')
        if os.path.exists(os.path.join(m, 'config.json')): out.append(dict(model_info(m), name=r['name'] + ' (merged)', run=r['name']))
    return out

def dataset_stats(p, limit=20000):
    n, msgs, chars, tools, calls, bad, kinds = 0, 0, 0, 0, 0, 0, {}
    first_ex = None
    with open(p, encoding='utf-8') as f:
        for line in f:
            if not line.strip(): continue
            try: ex = json.loads(line)
            except Exception: bad += 1; continue
            n += 1
            if first_ex is None: first_ex = ex
            if n > limit: continue
            m = ex.get('messages') or ex.get('conversations') or []
            msgs += len(m); chars += len(line)
            if ex.get('tools'): tools += 1
            calls += sum(len(x.get('tool_calls') or []) for x in m if isinstance(x, dict))
            k = (ex.get('meta') or {}).get('kind')
            if k: k = k.split(':')[0]; kinds[k] = kinds.get(k, 0) + 1
    fmt = 'chat' if first_ex and ('messages' in first_ex) else 'sharegpt' if first_ex and 'conversations' in first_ex else 'prompt/completion' if first_ex and 'prompt' in first_ex else 'instruction' if first_ex and 'instruction' in first_ex else 'text' if first_ex and 'text' in first_ex else '?'
    m = min(n, limit) or 1
    return {'path': p, 'name': os.path.basename(p), 'examples': n, 'format': fmt, 'avg_messages': round(msgs / m, 1), 'avg_tokens_est': int(chars / m / 3.6),
            'with_tools': tools, 'tool_calls': calls, 'bad_lines': bad, 'mb': round(os.path.getsize(p) / 1e6, 1), 'kinds': kinds,
            'example': json.dumps(first_ex, ensure_ascii=False)[:3000] if first_ex else ''}

def list_datasets():
    out, seen = [], set()
    roots = [os.path.join(S['workspace'], 'datasets')] + ([os.path.join(REPO, 'finetune')] if os.path.exists(os.path.join(REPO, 'finetune')) else [])
    for r in roots:
        for f in sorted(glob.glob(os.path.join(r, '**', '*.jsonl'), recursive=True)):
            if any(x in f.replace('\\', '/') for x in ('/out/', '/cache/', '/.venv/', '/tools-')): continue
            seen.add(f); out.append({'path': f, 'name': os.path.relpath(f, r), 'mb': round(os.path.getsize(f) / 1e6, 1), 'group': os.path.basename(r)})
    for f in S.get('extra_datasets') or []:
        if f not in seen and os.path.exists(f): out.append({'path': f, 'name': os.path.basename(f), 'mb': round(os.path.getsize(f) / 1e6, 1), 'group': 'added'})
    return out

def list_runs():
    out = []
    base = os.path.join(S['workspace'], 'runs')
    for d in sorted(glob.glob(os.path.join(base, '*')), key=os.path.getmtime, reverse=True):
        if not os.path.isdir(d): continue
        r = {'name': os.path.basename(d), 'path': d}
        for k, f in (('config', 'config.json'), ('result', 'result.json')):
            try: r[k] = json.load(open(os.path.join(d, f), encoding='utf-8'))
            except Exception: pass
        r['has_lora'] = os.path.exists(os.path.join(d, 'lora', 'adapter_config.json'))
        r['has_ckpt'] = os.path.exists(os.path.join(d, 'checkpoint-last', 'adapter_config.json'))
        r['merged'] = os.path.exists(os.path.join(d, 'merged', 'config.json'))
        r['gguf'] = glob.glob(os.path.join(d, 'export', '*.gguf'))
        try: r['history'] = json.load(open(os.path.join(d, 'history.json')))
        except Exception: r['history'] = None
        out.append(r)
    return out

def list_bench():
    out = []
    for f in sorted(glob.glob(os.path.join(S['workspace'], 'bench', '*.json')), key=os.path.getmtime):
        try: j = json.load(open(f, encoding='utf-8'))
        except Exception: continue
        if 'summary' in j: j = dict(j['summary'], kind='agent', label=j.get('label') or j['summary'].get('model'))
        j['file'] = f; j.pop('samples', None); j.pop('results', None)
        out.append(j)
    return out

# ------------------------------------------------------------------ native file / folder dialog (tkinter, in a helper process)
def pick(kind, title):
    code = ("import tkinter as t, tkinter.filedialog as f, sys; r=t.Tk(); r.withdraw(); r.attributes('-topmost', True); "
            + ("p=f.askdirectory(title=sys.argv[1])" if kind == 'dir' else "p=f.askopenfilename(title=sys.argv[1], filetypes=[(sys.argv[2], sys.argv[3]), ('All files', '*')])")
            + "; print(p or '')")
    ft = {'model': ('GGUF', '*.gguf'), 'jsonl': ('JSON Lines', '*.jsonl *.json'), 'python': ('Python', 'python*'), 'exe': ('Programs', '*.exe *')}.get(kind, ('Files', '*'))
    try: return subprocess.run([sys.executable, '-c', code, title, ft[0], ft[1]], capture_output=True, text=True, timeout=600).stdout.strip()
    except Exception: return ''

# ------------------------------------------------------------------ HTTP
LAST_BEAT = {'t': time.time()}

class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def send(self, code, body, ctype='application/json'):
        if not isinstance(body, (bytes, bytearray)): body = json.dumps(body, default=str).encode()
        self.send_response(code); self.send_header('Content-Type', ctype); self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store'); self.end_headers(); self.wfile.write(body)
    def local_only(self):
        # only pages served by this app (no other website can drive the trainer)
        o = self.headers.get('Origin')
        if o and o not in (f'http://127.0.0.1:{PORT}', f'http://localhost:{PORT}'): self.send(403, {'error': 'forbidden'}); return False
        return True
    def body(self):
        n = int(self.headers.get('Content-Length') or 0)
        return json.loads(self.rfile.read(n) or b'{}') if n else {}

    def do_GET(self):
        u = urllib.parse.urlparse(self.path); q = dict(urllib.parse.parse_qsl(u.query))
        if u.path in ('/', '/index.html'): return self.send(200, open(os.path.join(HERE, 'ui.html'), 'rb').read(), 'text/html; charset=utf-8')
        if u.path == '/api/state':
            LAST_BEAT['t'] = time.time()
            j = JOB['cur'] or (None)
            since = int(q.get('since', 0))
            return self.send(200, {'settings': {k: v for k, v in S.items() if k != 'hf_token'}, 'hf_token_set': bool(S.get('hf_token')), 'env': ENV['info'],
                                   'gpus': GPUS['list'], 'job': j.view(since=since) if j else None, 'history': HISTORY[-20:], 'repo': REPO if os.path.exists(os.path.join(REPO, 'finetune')) else None,
                                   'platform': sys.platform, 'home': HOME})
        if u.path == '/api/models': return self.send(200, list_models())
        if u.path == '/api/datasets': return self.send(200, list_datasets())
        if u.path == '/api/runs': return self.send(200, list_runs())
        if u.path == '/api/bench': return self.send(200, list_bench())
        if u.path == '/api/job_logs':
            j = JOB['cur'] or next((x for x in [] if x), None)
            return self.send(200, {'logs': j.logs if j else []})
        return self.send(404, {'error': 'not found'})

    def do_POST(self):
        if not self.local_only(): return
        u = urllib.parse.urlparse(self.path).path
        try: b = self.body()
        except Exception: return self.send(400, {'error': 'bad json'})
        try:
            if u == '/api/settings':
                for k, v in b.items():
                    if k in defaults() or k == 'hf_token': S[k] = v
                save_settings(S)
                for d in ('models', 'datasets', 'runs', 'bench'): os.makedirs(os.path.join(S['workspace'], d), exist_ok=True)
                return self.send(200, {'ok': True})
            if u == '/api/pick': return self.send(200, {'path': pick(b.get('kind', 'dir'), b.get('title', 'Choose'))})
            if u == '/api/dataset_stats': return self.send(200, dataset_stats(b['path']))
            if u == '/api/add':
                key = 'extra_models' if b['what'] == 'model' else 'extra_datasets'
                if not os.path.exists(b['path']): raise RuntimeError('Not found: ' + b['path'])
                S[key] = [x for x in (S.get(key) or []) if x != b['path']] + [b['path']]; save_settings(S); return self.send(200, {'ok': True})
            if u == '/api/forget':
                key = 'extra_models' if b['what'] == 'model' else 'extra_datasets'
                S[key] = [x for x in (S.get(key) or []) if x != b['path']]; save_settings(S); return self.send(200, {'ok': True})
            if u == '/api/delete_run':
                p = os.path.join(S['workspace'], 'runs', os.path.basename(b['name']))
                if os.path.isdir(p): shutil.rmtree(p)
                return self.send(200, {'ok': True})
            if u == '/api/delete_bench':
                f = b['file']
                if os.path.dirname(os.path.abspath(f)) == os.path.abspath(os.path.join(S['workspace'], 'bench')): os.remove(f)
                return self.send(200, {'ok': True})
            if u == '/api/job':
                j = start_job(b['kind'], self.prepare(b['kind'], b.get('args') or {}), b.get('title') or b['kind'])
                return self.send(200, j.view())
            if u == '/api/job/stop':
                if JOB['cur']: JOB['cur'].stop()
                return self.send(200, {'ok': True})
            if u == '/api/beat': LAST_BEAT['t'] = time.time(); return self.send(200, {'ok': True})
            if u == '/api/quit':
                self.send(200, {'ok': True}); threading.Timer(0.5, lambda: os._exit(0)).start(); return
            return self.send(404, {'error': 'not found'})
        except Exception as e:
            return self.send(400, {'error': str(e)})

    def prepare(self, kind, a):
        """fill in paths the UI does not know (workspace folders, tools)"""
        ws = S['workspace']
        if kind == 'download':
            a['dest'] = os.path.join(ws, 'models', a['repo'].strip().replace('/', '__'))
            a['token'] = S.get('hf_token') or None
        elif kind == 'train':
            name = re.sub(r'[^\w.-]+', '_', a.get('name') or ('run-' + time.strftime('%Y%m%d-%H%M')))
            a['out'] = os.path.join(ws, 'runs', name)
            if os.path.exists(os.path.join(a['out'], 'result.json')) and not a.get('resume'): raise RuntimeError(f'A run named {name} already exists: choose another name (or Resume)')
            a.setdefault('mem_fraction', S.get('mem_fraction', 0.85))
        elif kind == 'bench':
            a['out'] = os.path.join(ws, 'bench', time.strftime('%Y%m%d-%H%M%S') + '-quick.json')
        elif kind == 'agentbench':
            a['out'] = os.path.join(ws, 'bench', time.strftime('%Y%m%d-%H%M%S') + '-agent.json')
            a['repo'] = REPO; a['node'] = S.get('node') or 'node'
            if a.get('gguf'):
                exe = first(*[os.path.join(S.get('llama_bin') or '', n) for n in ('llama-server.exe', 'llama-server')])
                if not exe: raise RuntimeError('llama-server not found: Settings → llama.cpp programs folder')
                a['llama_server'] = exe
        elif kind == 'merge':
            a['out'] = os.path.join(a['run'], 'merged')
        elif kind == 'gguf':
            a['merged'] = os.path.join(a['run'], 'merged'); a['llama_cpp'] = S.get('llama_cpp'); a['llama_bin'] = S.get('llama_bin')
            a['out'] = os.path.join(a['run'], 'export', os.path.basename(a['run']) + '-' + a.get('quant', 'Q4_K_M') + '.gguf')
        elif kind == 'dataset':
            # the CircuitPilot dataset generator (runs the real engine): node finetune/make_dataset.mjs
            out = os.path.join(ws, 'datasets', re.sub(r'[^\w.-]+', '_', a.get('name') or 'circuitpilot'))
            return {'cmd': [S.get('node') or 'node', os.path.join(REPO, 'finetune', 'make_dataset.mjs'), '--n', str(int(a.get('n', 2000))), '--workers', str(int(a.get('workers', max(2, (os.cpu_count() or 4) - 2)))), '--seed', str(int(a.get('seed', 1))), '--out', out], 'out': out}
        elif kind == 'setup':
            a['python'] = S['python'] if a.get('use_existing') else venv_python(os.path.join(HOME, 'venv'))
            a['venv'] = os.path.join(HOME, 'venv')
        return a

# the dataset job is plain node (not worker.py)
_start = start_job
def start_job(kind, args, title):
    if kind != 'dataset': return _start(kind, args, title)
    with LOCK:
        if JOB['cur'] and JOB['cur'].status in ('running', 'stopping'): raise RuntimeError('Another job is running: ' + JOB['cur'].title)
        JOB['cur'] = Job('dataset', args, title, args['cmd'], cwd=REPO)
        return JOB['cur']

def watchdog():
    # the window is gone and nothing runs: stop (so nothing stays in the background)
    while True:
        time.sleep(15)
        busy = JOB['cur'] and JOB['cur'].status in ('running', 'stopping')
        if not busy and time.time() - LAST_BEAT['t'] > 120: os._exit(0)

def open_window(url):
    """its own window (app mode of Edge / Chrome / Chromium), else the default browser"""
    cands = []
    if WIN:
        for b in (os.environ.get('ProgramFiles(x86)', ''), os.environ.get('ProgramFiles', ''), os.environ.get('LOCALAPPDATA', '')):
            cands += [os.path.join(b, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), os.path.join(b, 'Google', 'Chrome', 'Application', 'chrome.exe')]
    else:
        cands += [shutil.which(n) or '' for n in ('google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser')]
    for c in cands:
        if c and os.path.exists(c):
            try:
                prof = os.path.join(HOME, 'window')
                subprocess.Popen([c, f'--app={url}', f'--user-data-dir={prof}', '--window-size=1360,900', '--no-first-run'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                return
            except Exception: pass
    webbrowser.open(url)

if __name__ == '__main__':
    os.makedirs(HOME, exist_ok=True)
    url = f'http://127.0.0.1:{PORT}/'
    try: srv = ThreadingHTTPServer(('127.0.0.1', PORT), H)
    except OSError:
        print('CircuitPilot Trainer is already running:', url); open_window(url); sys.exit(0)
    print('CircuitPilot Trainer:', url, '| settings', SETTINGS)
    if os.path.exists(S['python']): start_job('env', {}, 'Checking the training environment')
    threading.Thread(target=watchdog, daemon=True).start()
    if '--no-window' not in sys.argv: open_window(url)
    srv.serve_forever()
