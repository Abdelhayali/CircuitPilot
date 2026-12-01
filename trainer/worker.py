"""CircuitPilot Trainer — the work itself (runs in the training Python environment, started by server.py).

    python worker.py <task> '<json args>'

Tasks: env · download · train · bench · merge · gguf · agentbench
Progress goes to stdout as lines "@@{json}" (the server turns them into the progress bar / charts); anything else is log.
Works on Windows and Linux, NVIDIA GPUs (CUDA) or the processor.
"""
import json, math, os, random, re, shutil, subprocess, sys, time, glob, signal

def emit(**k):
    print('@@' + json.dumps(k, default=str), flush=True)

def log(*a):
    print(*a, flush=True)

def fmt_s(s):
    s = int(max(0, s)); return f'{s // 3600}h {s % 3600 // 60:02d}m' if s >= 3600 else f'{s // 60}m {s % 60:02d}s'

# ------------------------------------------------------------------ environment
def task_env(a):
    out = {'python': sys.version.split()[0], 'executable': sys.executable, 'platform': sys.platform}
    for m in ['torch', 'transformers', 'peft', 'datasets', 'accelerate', 'huggingface_hub', 'bitsandbytes', 'safetensors']:
        try: out[m] = __import__(m).__version__
        except Exception as e: out[m] = None
    try:
        import torch
        out['cuda'] = torch.cuda.is_available(); out['cuda_version'] = torch.version.cuda
        out['gpus'] = [{'index': i, 'name': torch.cuda.get_device_name(i), 'mem_gb': round(torch.cuda.get_device_properties(i).total_memory / 2**30, 1),
                        'cc': '.'.join(map(str, torch.cuda.get_device_capability(i)))} for i in range(torch.cuda.device_count())]
    except Exception as e:
        out['cuda'] = False; out['gpus'] = []
    emit(type='done', result=out)

# ------------------------------------------------------------------ download from Hugging Face
def task_download(a):
    from huggingface_hub import HfApi, snapshot_download
    repo, dest, token = a['repo'].strip(), a['dest'], a.get('token') or None
    api = HfApi(token=token)
    info = api.model_info(repo, files_metadata=True)
    # weights + config + tokenizer; skip other formats when safetensors exist (no .bin / .pth / onnx / gguf duplicates)
    files = [s for s in info.siblings]
    has_st = any(s.rfilename.endswith('.safetensors') for s in files)
    def want(n):
        if has_st and re.search(r'\.(bin|pth|pt|h5|msgpack|onnx|gguf|ot)$', n): return False
        if n.startswith(('original/', 'onnx/', 'openvino/')): return False
        return True
    allow = [s.rfilename for s in files if want(s.rfilename)]
    total = sum((s.size or 0) for s in files if s.rfilename in allow)
    emit(type='progress', phase='download', pct=0, msg=f'{repo}: {len(allow)} files, {total / 1e9:.2f} GB')
    os.makedirs(dest, exist_ok=True)
    import threading
    done = {'v': False, 'err': None}
    def run():
        try: snapshot_download(repo, local_dir=dest, allow_patterns=allow, token=token, max_workers=8)
        except Exception as e: done['err'] = e
        done['v'] = True
    th = threading.Thread(target=run, daemon=True); th.start()
    t0 = time.time(); last = 0
    while not done['v']:
        time.sleep(1)
        have = 0
        for root, _, fs in os.walk(dest):
            for f in fs:
                try: have += os.path.getsize(os.path.join(root, f))
                except OSError: pass
        rate = have / max(1e-6, time.time() - t0)
        emit(type='progress', phase='download', pct=min(99.9, 100 * have / max(1, total)), done_bytes=have, total_bytes=total,
             msg=f'{have / 1e9:.2f} / {total / 1e9:.2f} GB · {rate / 1e6:.1f} MB/s' + (f' · {fmt_s((total - have) / rate)} left' if rate > 0 else ''))
    if done['err']: raise done['err']
    json.dump({'repo': repo, 'downloaded': time.strftime('%Y-%m-%d %H:%M')}, open(os.path.join(dest, 'trainer-source.json'), 'w'))
    emit(type='done', result={'path': dest, 'gb': round(total / 1e9, 2)})

# ------------------------------------------------------------------ data
def read_jsonl(p, limit=0):
    out = []
    with open(p, encoding='utf-8') as f:
        for line in f:
            line = line.strip()
            if not line: continue
            try: out.append(json.loads(line))
            except Exception: continue
            if limit and len(out) >= limit: break
    return out

def to_messages(ex):
    """any common format → (messages, tools): chat {messages, tools}, {prompt, completion}, {instruction, input, output}, {text}"""
    if 'messages' in ex: return ex['messages'], ex.get('tools')
    if 'conversations' in ex:   # ShareGPT
        role = {'human': 'user', 'user': 'user', 'gpt': 'assistant', 'assistant': 'assistant', 'system': 'system', 'tool': 'tool'}
        return [{'role': role.get(m.get('from'), 'user'), 'content': m.get('value', '')} for m in ex['conversations']], ex.get('tools')
    if 'prompt' in ex and ('completion' in ex or 'response' in ex):
        return [{'role': 'user', 'content': ex['prompt']}, {'role': 'assistant', 'content': ex.get('completion', ex.get('response', ''))}], None
    if 'instruction' in ex:
        u = ex['instruction'] + (('\n\n' + ex['input']) if ex.get('input') else '')
        return [{'role': 'user', 'content': u}, {'role': 'assistant', 'content': ex.get('output', '')}], None
    if 'text' in ex: return [{'role': 'assistant', 'content': ex['text']}], None
    raise ValueError('unknown example format: ' + ','.join(ex.keys()))

def norm_calls(msgs):
    """tool-call arguments as objects (some chat templates need dicts, some strings — the templates of Qwen, Llama,
    Mistral and Hermes accept dicts)"""
    out = []
    for m in msgs:
        m = dict(m)
        if m.get('tool_calls'):
            tc = []
            for c in m['tool_calls']:
                c = json.loads(json.dumps(c)); f = c.get('function', c)
                if isinstance(f.get('arguments'), str):
                    try: f['arguments'] = json.loads(f['arguments'] or '{}')
                    except Exception: pass
                tc.append(c)
            m['tool_calls'] = tc
        if m.get('content') is None: m['content'] = ''
        out.append(m)
    return out

def textify(msgs, tools, nosys=False):
    """a tool conversation for templates without tool support (Hermes format, which parse_calls reads back)"""
    NL = chr(10)
    out = []
    sysx = ''
    if tools:
        sysx = (NL + NL + '# Tools' + NL + 'You may call one or more functions. Function signatures:' + NL + '<tools>' + NL
                + NL.join(json.dumps(t.get('function', t), ensure_ascii=False) for t in tools)
                + NL + '</tools>' + NL + 'To call a function, write <tool_call>{"name": <name>, "arguments": <json object>}</tool_call>.')
    for m in msgs:
        r, c = m['role'], m.get('content') or ''
        if r == 'system': out.append({'role': 'system', 'content': c + sysx}); sysx = ''; continue
        if r == 'assistant' and m.get('tool_calls'):
            c = (c + NL if c else '') + NL.join('<tool_call>' + json.dumps({'name': x.get('function', x).get('name'), 'arguments': x.get('function', x).get('arguments')}, ensure_ascii=False) + '</tool_call>' for x in m['tool_calls'])
            out.append({'role': 'assistant', 'content': c}); continue
        if r == 'tool':
            t = '<tool_response>' + c + '</tool_response>'
            if out and out[-1]['role'] == 'user': out[-1]['content'] += NL + t
            else: out.append({'role': 'user', 'content': t})
            continue
        out.append({'role': r, 'content': c})
    if sysx: out.insert(0, {'role': 'system', 'content': sysx.strip()})
    if nosys and out and out[0]['role'] == 'system':
        s0 = out.pop(0)['content']
        if out and out[0]['role'] == 'user': out[0]['content'] = s0 + NL + NL + out[0]['content']
        else: out.insert(0, {'role': 'user', 'content': s0})
    return out

class Encoder:
    """Renders a conversation with the model's own chat template and labels only the assistant turns (their text and
    tool calls). Works for any template: each assistant turn's tokens are found by rendering the conversation up to
    it with and without that turn."""
    def __init__(self, tok, max_len):
        self.tok, self.max_len = tok, max_len
        self.kw = {}
        # Qwen3-style templates: no thinking block in training text
        try:
            tok.apply_chat_template([{'role': 'user', 'content': 'x'}], tokenize=False, enable_thinking=False); self.kw['enable_thinking'] = False
        except Exception: pass
    def render(self, msgs, tools, gen=False):
        if getattr(self, 'mode', None) is None: self.mode = self.probe(msgs, tools)
        if self.mode == 'native':
            kw = dict(self.kw)
            if tools: kw['tools'] = tools
            return self.tok.apply_chat_template(msgs, tokenize=False, add_generation_prompt=gen, **kw)
        return self.tok.apply_chat_template(textify(msgs, tools, self.mode == 'text-nosys'), tokenize=False, add_generation_prompt=gen, **self.kw)
    def probe(self, msgs, tools):
        """does the model's template take tools / tool calls / tool messages / a system message? else write them as text"""
        kw = dict(self.kw)
        if tools: kw['tools'] = tools
        try:
            t = self.tok.apply_chat_template(msgs, tokenize=False, **kw)
            calls = [c.get('function', c).get('name') for m in msgs for c in (m.get('tool_calls') or [])]
            if all(n in t for n in calls) and (not tools or tools[0].get('function', tools[0]).get('name', '') in t):
                log('chat template: native tool calling'); return 'native'
        except Exception: pass
        try: self.tok.apply_chat_template(textify(msgs, tools, False), tokenize=False, **self.kw); log('chat template: no tool support -> tool calls written as <tool_call> text (Hermes style)'); return 'text'
        except Exception: log('chat template: no system role -> system text in the first user turn'); return 'text-nosys'
    def __call__(self, ex):
        msgs, tools = to_messages(ex); msgs = norm_calls(msgs)
        if self.tok.chat_template is None:   # base model without a template: plain text, train on everything
            text = '\n\n'.join(f"{m['role']}: {m['content']}" for m in msgs) + (self.tok.eos_token or '')
            ids = self.tok(text, add_special_tokens=True)['input_ids'][:self.max_len]
            return ids, list(ids)
        full = self.render(msgs, tools)
        ids = self.tok(full, add_special_tokens=False)['input_ids']
        if len(ids) > self.max_len: return None
        labels = [-100] * len(ids)
        for i, m in enumerate(msgs):
            if m['role'] != 'assistant': continue
            a = len(self.tok(self.render(msgs[:i], tools, gen=True), add_special_tokens=False)['input_ids']) if i else 0
            b = len(self.tok(self.render(msgs[:i + 1], tools), add_special_tokens=False)['input_ids'])
            for k in range(a, min(b, len(ids))): labels[k] = ids[k]
        if all(x == -100 for x in labels): return None
        return ids, labels

# ------------------------------------------------------------------ model loading
def pick_dtype(torch, force=None):
    if force == 'fp32': return torch.float32
    if torch.cuda.is_available() and torch.cuda.get_device_capability(0)[0] >= 8: return torch.bfloat16
    return torch.float16 if torch.cuda.is_available() else torch.float32

def load_model(path, a, torch, train=True):
    from transformers import AutoModelForCausalLM, AutoTokenizer
    tok = AutoTokenizer.from_pretrained(path, trust_remote_code=a.get('trust_remote_code', False))
    if tok.pad_token_id is None: tok.pad_token = tok.eos_token
    dtype = pick_dtype(torch)
    import transformers
    dkey = 'dtype' if int(transformers.__version__.split('.')[0]) >= 5 else 'torch_dtype'
    kw = {dkey: dtype, 'trust_remote_code': a.get('trust_remote_code', False)}
    quant = a.get('method') == 'qlora'
    if quant:
        from transformers import BitsAndBytesConfig
        kw['quantization_config'] = BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type='nf4', bnb_4bit_use_double_quant=True, bnb_4bit_compute_dtype=dtype)
    if torch.cuda.is_available(): kw['device_map'] = 'auto' if a.get('multi_gpu') else {'': 0}
    try: kw['attn_implementation'] = 'sdpa'; model = AutoModelForCausalLM.from_pretrained(path, **kw)
    except Exception: kw.pop('attn_implementation', None); model = AutoModelForCausalLM.from_pretrained(path, **kw)
    return tok, model, dtype

# ------------------------------------------------------------------ training
def task_train(a):
    import torch
    from peft import LoraConfig, get_peft_model, PeftModel
    out = a['out']; os.makedirs(out, exist_ok=True)
    json.dump(a, open(os.path.join(out, 'config.json'), 'w'), indent=1)
    stopf = os.path.join(out, 'STOP')
    if os.path.exists(stopf): os.remove(stopf)
    random.seed(a.get('seed', 0)); torch.manual_seed(a.get('seed', 0))
    if torch.cuda.is_available() and a.get('mem_fraction'):
        for i in range(torch.cuda.device_count()): torch.cuda.set_per_process_memory_fraction(float(a['mem_fraction']), i)
    emit(type='progress', phase='load', pct=0, msg='Loading the model…')
    tok, model, dtype = load_model(a['model'], a, torch)
    log('model', a['model'], '| dtype', dtype, '| method', a.get('method', 'lora'), '| GPUs', torch.cuda.device_count())

    # data
    emit(type='progress', phase='data', pct=0, msg='Reading the dataset…')
    enc = Encoder(tok, int(a.get('max_len', 4096)))
    train_raw = read_jsonl(a['train'], int(a.get('limit', 0) or 0))
    val_raw = read_jsonl(a['val'], int(a.get('val_limit', 60))) if a.get('val') and os.path.exists(a['val']) else []
    if not val_raw and len(train_raw) > 50: random.shuffle(train_raw); val_raw, train_raw = train_raw[:min(60, len(train_raw) // 25)], train_raw[min(60, len(train_raw) // 25):]
    def encode_all(raw, name):
        res, skipped, t0 = [], 0, time.time()
        for i, ex in enumerate(raw):
            try: r = enc(ex)
            except Exception as e: r = None
            if r: res.append(r)
            else: skipped += 1
            if i % 50 == 0: emit(type='progress', phase='data', pct=100 * i / max(1, len(raw)), msg=f'Tokenizing {name}: {i}/{len(raw)}')
        return res, skipped
    train, sk = encode_all(train_raw, 'training set'); val, skv = encode_all(val_raw, 'validation set')
    if not train: raise SystemExit('No usable training examples (all longer than max length, or no assistant turns)')
    ntok = sum(len(x[0]) for x in train)
    log(f'train {len(train)} examples ({sk} skipped: too long / no assistant turn), {ntok:,} tokens, avg {ntok // len(train)} · val {len(val)}')

    # LoRA
    if a.get('method') == 'qlora':
        from peft import prepare_model_for_kbit_training
        model = prepare_model_for_kbit_training(model, use_gradient_checkpointing=a.get('grad_ckpt', True))
    elif a.get('grad_ckpt', True):
        model.gradient_checkpointing_enable(gradient_checkpointing_kwargs={'use_reentrant': False}); model.enable_input_require_grads()
    resume_dir = os.path.join(out, 'checkpoint-last')
    start_step = 0
    if a.get('resume') and os.path.exists(os.path.join(resume_dir, 'adapter_config.json')):
        model = PeftModel.from_pretrained(model, resume_dir, is_trainable=True)
        try: start_step = json.load(open(os.path.join(resume_dir, 'trainer-state.json')))['step']
        except Exception: pass
        log('resumed from step', start_step)
    else:
        tm = a.get('target_modules') or 'all-linear'
        cfg = LoraConfig(r=int(a.get('rank', 16)), lora_alpha=int(a.get('alpha', 2 * int(a.get('rank', 16)))), lora_dropout=float(a.get('dropout', 0.05)),
                         target_modules=tm if tm == 'all-linear' else [x.strip() for x in tm.split(',') if x.strip()], task_type='CAUSAL_LM')
        model = get_peft_model(model, cfg)
    for n, p in model.named_parameters():
        if p.requires_grad: p.data = p.data.float()   # LoRA weights in fp32 (fp16 base on V100 / T4)
    trainable = sum(p.numel() for p in model.parameters() if p.requires_grad); total_p = sum(p.numel() for p in model.parameters())
    log(f'trainable {trainable / 1e6:.1f} M of {total_p / 1e6:.0f} M parameters ({100 * trainable / total_p:.2f} %)')
    dev = model.get_input_embeddings().weight.device   # inputs go where the embeddings are (also with several GPUs)

    bs, accum, epochs = int(a.get('batch', 1)), int(a.get('accum', 8)), float(a.get('epochs', 1))
    steps_per_epoch = math.ceil(len(train) / (bs * accum)); total = max(1, int(steps_per_epoch * epochs))
    warm = int(a.get('warmup', max(1, total // 20)))
    params = [p for p in model.parameters() if p.requires_grad]
    opt = torch.optim.AdamW(params, lr=float(a.get('lr', 2e-4)), weight_decay=float(a.get('weight_decay', 0.0)))
    lr_at = lambda s: float(a.get('lr', 2e-4)) * (s / warm if s < warm else 0.5 * (1 + math.cos(math.pi * (s - warm) / max(1, total - warm))))
    use_scaler = dtype == torch.float16
    scaler = torch.amp.GradScaler('cuda') if use_scaler and torch.cuda.is_available() else None

    def batches(data, shuffle=True):
        idx = list(range(len(data)))
        if shuffle: random.shuffle(idx)
        # similar lengths together (less padding): sort inside chunks of 64
        chunks = [sorted(idx[i:i + 64], key=lambda k: len(data[k][0])) for i in range(0, len(idx), 64)]
        flat = [k for c in chunks for k in c]
        for i in range(0, len(flat), bs): yield [data[k] for k in flat[i:i + bs]]

    def loss_of(batch):
        L = max(len(x[0]) for x in batch)
        pad = tok.pad_token_id
        ids = torch.tensor([x[0] + [pad] * (L - len(x[0])) for x in batch], device=dev)
        lab = torch.tensor([x[1] + [-100] * (L - len(x[1])) for x in batch], device=dev)
        att = torch.tensor([[1] * len(x[0]) + [0] * (L - len(x[0])) for x in batch], device=dev)
        tgt = lab[:, 1:]; keep = (tgt != -100).any(0).nonzero().flatten()   # positions whose next token is trained
        with torch.autocast('cuda', dtype=dtype, enabled=torch.cuda.is_available() and dtype != torch.float32):
            try:   # only the logits that are trained (a 150k+ vocabulary times the whole sequence would not fit)
                o = model(input_ids=ids, attention_mask=att, logits_to_keep=keep)
                logits = o.logits; t = tgt[:, keep]
            except TypeError:
                o = model(input_ids=ids, attention_mask=att); logits = o.logits[:, :-1]; t = tgt
        loss = torch.nn.functional.cross_entropy(logits.float().reshape(-1, logits.size(-1)), t.reshape(-1), ignore_index=-100, reduction='sum')
        n = (t != -100).sum()
        return loss, n

    def evaluate():
        if not val: return None
        model.eval(); tot, cnt = 0.0, 0
        with torch.no_grad():
            for b in batches(val, False):
                l, n = loss_of(b); tot += l.item(); cnt += n.item()
        model.train(); return tot / max(1, cnt)

    def save(dirname, step):
        d = os.path.join(out, dirname); model.save_pretrained(d); tok.save_pretrained(d)
        json.dump({'step': step, 'total': total, 'base_model': a['model']}, open(os.path.join(d, 'trainer-state.json'), 'w'))

    model.train()
    hist = {'step': [], 'loss': [], 'eval_step': [], 'eval_loss': []}
    ev0 = evaluate()
    if ev0 is not None: hist['eval_step'].append(start_step); hist['eval_loss'].append(ev0); log(f'validation loss before training: {ev0:.4f}')
    step, micro, t0, tokens, ema = start_step, 0, time.time(), 0, None
    eval_every, save_every = int(a.get('eval_every', 50)), int(a.get('save_every', 200))
    stopped = False
    emit(type='progress', phase='train', pct=100 * step / total, step=step, total=total, msg='Training…')
    while step < total and not stopped:
        for b in batches(train):
            if step >= total: break
            l, n = loss_of(b); lv = (l / max(1, n.item()))
            (scaler.scale(lv / accum) if scaler else lv / accum).backward()
            tokens += sum(len(x[0]) for x in b); micro += 1
            if micro % accum: continue
            for g in opt.param_groups: g['lr'] = lr_at(step)
            if scaler: scaler.unscale_(opt)
            torch.nn.utils.clip_grad_norm_(params, 1.0)
            (scaler.step(opt), scaler.update()) if scaler else opt.step()
            opt.zero_grad(set_to_none=True); step += 1
            lval = lv.item(); ema = lval if ema is None else 0.9 * ema + 0.1 * lval
            hist['step'].append(step); hist['loss'].append(round(lval, 5))
            el = time.time() - t0; rate = (step - start_step) / el; eta = (total - step) / rate if rate > 0 else 0
            mem = round(torch.cuda.max_memory_allocated() / 2**30, 1) if torch.cuda.is_available() else 0
            ev = None
            if eval_every and step % eval_every == 0:
                ev = evaluate(); hist['eval_step'].append(step); hist['eval_loss'].append(ev)
            emit(type='progress', phase='train', pct=100 * step / total, step=step, total=total, loss=round(lval, 4), loss_avg=round(ema, 4),
                 eval_loss=ev, lr=lr_at(step), eta_s=int(eta), tok_s=int(tokens / el), gpu_gb=mem, epoch=round(step / steps_per_epoch, 2),
                 msg=f'step {step}/{total} · loss {ema:.4f}' + (f' · val {ev:.4f}' if ev is not None else '') + f' · {fmt_s(eta)} left')
            if save_every and step % save_every == 0: save('checkpoint-last', step); json.dump(hist, open(os.path.join(out, 'history.json'), 'w'))
            if os.path.exists(stopf): stopped = True; log('stop requested: saving'); break
    save('checkpoint-last', step); save('lora', step)
    evf = evaluate()
    if evf is not None: hist['eval_step'].append(step); hist['eval_loss'].append(evf)
    json.dump(hist, open(os.path.join(out, 'history.json'), 'w'))
    res = {'adapter': os.path.join(out, 'lora'), 'steps': step, 'total_steps': total, 'stopped': stopped, 'train_loss': round(ema or 0, 4),
           'val_loss_start': ev0, 'val_loss_end': evf, 'minutes': round((time.time() - t0) / 60, 1), 'examples': len(train), 'tokens': ntok}
    json.dump(res, open(os.path.join(out, 'result.json'), 'w'), indent=1)
    emit(type='done', result=res)

# ------------------------------------------------------------------ quick benchmark (transformers)
CALL_RE = [re.compile(r'<tool_call>\s*(\{.*?\})\s*</tool_call>', re.S),            # Qwen / Hermes
           re.compile(r'\[TOOL_CALLS\]\s*(\[.*?\])', re.S),                       # Mistral
           re.compile(r'<\|python_tag\|>\s*(\{.*?\})', re.S),                     # Llama 3.1
           re.compile(r'```(?:json)?\s*(\{.*?"name".*?\})\s*```', re.S)]
def parse_calls(text):
    for r in CALL_RE:
        found = r.findall(text)
        if found:
            out = []
            for f in found:
                try: v = json.loads(f)
                except Exception: out.append({'name': None, 'arguments': None}); continue
                for c in (v if isinstance(v, list) else [v]):
                    args = c.get('arguments', c.get('parameters'))
                    if isinstance(args, str):
                        try: args = json.loads(args)
                        except Exception: args = None
                    out.append({'name': c.get('name'), 'arguments': args})
            return out
    m = re.search(r'\{\s*"name"\s*:\s*"([^"]+)".*\}', text, re.S)   # a bare {"name": …, "arguments": …}
    if m:
        try:
            v = json.loads(m.group(0)); return [{'name': v.get('name'), 'arguments': v.get('arguments', v.get('parameters'))}]
        except Exception: return [{'name': m.group(1), 'arguments': None}]
    return []

def task_bench(a):
    import torch
    out_file = a['out']; os.makedirs(os.path.dirname(out_file), exist_ok=True)
    tok, model, dtype = load_model(a['model'], dict(a, method='qlora' if a.get('qlora') else 'lora'), torch, train=False)
    if a.get('adapter'):
        from peft import PeftModel
        model = PeftModel.from_pretrained(model, a['adapter']); log('adapter', a['adapter'])
    model.eval()
    enc = Encoder(tok, int(a.get('max_len', 8192)))
    data = read_jsonl(a['val'], 0)
    random.seed(1); random.shuffle(data)
    # 1) loss / perplexity on the assistant turns
    nloss = min(len(data), int(a.get('loss_examples', 60)))
    tot, cnt = 0.0, 0
    with torch.no_grad():
        for i, ex in enumerate(data[:nloss]):
            r = enc(ex)
            if not r: continue
            dev0 = model.get_input_embeddings().weight.device
            ids = torch.tensor([r[0]], device=dev0); tgt = torch.tensor([r[1]], device=dev0)[:, 1:]
            keep = (tgt != -100).any(0).nonzero().flatten()   # only the scored positions (the whole vocabulary × sequence may not fit)
            with torch.autocast('cuda', dtype=dtype, enabled=torch.cuda.is_available() and dtype != torch.float32):
                try: lg = model(input_ids=ids, logits_to_keep=keep).logits; t = tgt[:, keep]
                except TypeError: lg = model(input_ids=ids).logits[:, :-1][:, keep]; t = tgt[:, keep]
            l = torch.nn.functional.cross_entropy(lg.float().reshape(-1, lg.size(-1)), t.reshape(-1), ignore_index=-100, reduction='sum')
            tot += l.item(); cnt += (t != -100).sum().item(); del lg
            emit(type='progress', phase='bench', pct=30 * (i + 1) / nloss, msg=f'Loss on {i + 1}/{nloss} conversations')
    loss = tot / max(1, cnt)
    # 2) next-turn tool calls: give the conversation up to an assistant turn, compare what the model writes
    turns = []
    for ex in data:
        try: msgs, tools = to_messages(ex); msgs = norm_calls(msgs)
        except Exception: continue
        for i, m in enumerate(msgs):
            if m['role'] == 'assistant' and i > 0: turns.append((msgs[:i], tools, m))
    random.shuffle(turns); turns = turns[:int(a.get('turns', 80))]
    sc = {'turns': 0, 'should_call': 0, 'called': 0, 'name_ok': 0, 'args_valid': 0, 'args_exact': 0, 'key_recall': 0.0, 'no_call_ok': 0, 'no_call_total': 0}
    samples, t0 = [], time.time()
    for k, (ctx, tools, ref) in enumerate(turns):
        prompt = enc.render(ctx, tools, gen=True)
        ids = tok(prompt, return_tensors='pt', add_special_tokens=False).to(model.get_input_embeddings().weight.device)
        if ids['input_ids'].shape[1] > int(a.get('max_len', 8192)): continue
        with torch.no_grad():
            g = model.generate(**ids, max_new_tokens=int(a.get('max_new', 400)), do_sample=False, pad_token_id=tok.pad_token_id)
        text = tok.decode(g[0, ids['input_ids'].shape[1]:], skip_special_tokens=False)
        got = parse_calls(text); want = [c.get('function', c) for c in (ref.get('tool_calls') or [])]
        sc['turns'] += 1
        if want:
            sc['should_call'] += 1; w = want[0]
            if got:
                sc['called'] += 1; c = got[0]
                if c['name'] == w.get('name'): sc['name_ok'] += 1
                if isinstance(c['arguments'], dict):
                    sc['args_valid'] += 1
                    wa = w.get('arguments') or {}
                    if c['name'] == w.get('name') and json.dumps(c['arguments'], sort_keys=True) == json.dumps(wa, sort_keys=True): sc['args_exact'] += 1
                    if isinstance(wa, dict) and wa: sc['key_recall'] += len(set(wa) & set(c['arguments'])) / len(wa)
                    elif not wa: sc['key_recall'] += 1
        else:
            sc['no_call_total'] += 1
            if not got: sc['no_call_ok'] += 1
        if len(samples) < 12: samples.append({'want': [x.get('name') for x in want], 'got': [x['name'] for x in got], 'text': text[:500]})
        el = time.time() - t0
        emit(type='progress', phase='bench', pct=30 + 70 * (k + 1) / len(turns), msg=f'Tool-call test {k + 1}/{len(turns)} · {fmt_s(el / (k + 1) * (len(turns) - k - 1))} left')
    sh = max(1, sc['should_call'])
    res = {'model': a['model'], 'adapter': a.get('adapter') or None, 'label': a.get('label') or os.path.basename(a.get('adapter') or a['model']),
           'val_loss': round(loss, 4), 'perplexity': round(math.exp(min(20, loss)), 3),
           'tool_name_acc': round(sc['name_ok'] / sh, 3), 'args_valid': round(sc['args_valid'] / sh, 3), 'args_exact': round(sc['args_exact'] / sh, 3),
           'key_recall': round(sc['key_recall'] / sh, 3), 'call_rate': round(sc['called'] / sh, 3),
           'no_call_acc': round(sc['no_call_ok'] / max(1, sc['no_call_total']), 3) if sc['no_call_total'] else None,
           'turns': sc['turns'], 'dataset': a['val'], 'date': time.strftime('%Y-%m-%d %H:%M'), 'samples': samples}
    json.dump(res, open(out_file, 'w'), indent=1)
    emit(type='done', result=res)

# ------------------------------------------------------------------ merge + GGUF
def task_merge(a):
    import torch
    from transformers import AutoModelForCausalLM, AutoTokenizer
    from peft import PeftModel
    out = a['out']
    emit(type='progress', phase='merge', pct=5, msg='Loading the base model on the processor (needs RAM ≈ 2 × the model size)…')
    import transformers
    dkey = 'dtype' if int(transformers.__version__.split('.')[0]) >= 5 else 'torch_dtype'
    base = AutoModelForCausalLM.from_pretrained(a['model'], **{dkey: torch.float16},  low_cpu_mem_usage=True, trust_remote_code=a.get('trust_remote_code', False))
    emit(type='progress', phase='merge', pct=45, msg='Merging the LoRA…')
    m = PeftModel.from_pretrained(base, a['adapter']).merge_and_unload()
    emit(type='progress', phase='merge', pct=70, msg='Saving…')
    m.save_pretrained(out, safe_serialization=True)
    AutoTokenizer.from_pretrained(a['adapter'] if os.path.exists(os.path.join(a['adapter'], 'tokenizer_config.json')) else a['model']).save_pretrained(out)
    emit(type='done', result={'merged': out})

def task_gguf(a):
    src, out, q = a['merged'], a['out'], a.get('quant', 'Q4_K_M')
    conv = os.path.join(a['llama_cpp'], 'convert_hf_to_gguf.py')
    if not os.path.exists(conv): raise SystemExit('convert_hf_to_gguf.py not found in ' + a['llama_cpp'] + ' (Settings → llama.cpp source folder)')
    os.makedirs(os.path.dirname(out), exist_ok=True)
    f16 = re.sub(r'(\.gguf)?$', '-f16.gguf', out.replace('.gguf', ''), count=1)
    emit(type='progress', phase='gguf', pct=5, msg='Converting to GGUF (f16)…')
    env = dict(os.environ, PYTHONPATH=os.path.join(a['llama_cpp'], 'gguf-py') + os.pathsep + os.environ.get('PYTHONPATH', ''))
    r = subprocess.run([sys.executable, conv, src, '--outfile', f16, '--outtype', 'f16'], env=env)
    if r.returncode: raise SystemExit('GGUF conversion failed')
    if q.lower() in ('f16', 'none', ''): emit(type='done', result={'gguf': f16}); return
    exe = None
    for d in [a.get('llama_bin', ''), os.path.join(a['llama_cpp'], 'build', 'bin'), os.path.join(a['llama_cpp'], 'build', 'bin', 'Release')]:
        for n in ('llama-quantize.exe', 'llama-quantize'):
            if d and os.path.exists(os.path.join(d, n)): exe = os.path.join(d, n)
    if not exe: emit(type='done', result={'gguf': f16, 'note': 'llama-quantize not found: only the f16 GGUF was made (Settings → llama.cpp programs folder)'}); return
    emit(type='progress', phase='gguf', pct=60, msg=f'Quantizing to {q}…')
    r = subprocess.run([exe, f16, out, q])
    if r.returncode: raise SystemExit('quantize failed')
    if not a.get('keep_f16'): os.remove(f16)
    emit(type='done', result={'gguf': out, 'gb': round(os.path.getsize(out) / 1e9, 2)})

# ------------------------------------------------------------------ CircuitPilot agent benchmark (real tasks, real engine)
def task_agentbench(a):
    """llama-server (or any OpenAI-compatible server) + finetune/eval.mjs: hand-written design tasks, scored by checking
    the design the model builds with CircuitPilot's real tools"""
    import urllib.request
    srv, base = None, a.get('base')
    try:
        if a.get('gguf'):
            exe = a['llama_server']; port = int(a.get('port', 8097))
            args = [exe, '-m', a['gguf'], '--port', str(port), '--host', '127.0.0.1', '--jinja', '-c', str(a.get('ctx', 16384)), '-ngl', '999', '-fa', 'auto']
            if a.get('device'): args += ['--device', a['device']]
            emit(type='progress', phase='serve', pct=1, msg='Starting llama-server…')
            log(' '.join(args))
            srv = subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT,
                                   creationflags=0x08000000 if os.name == 'nt' else 0, start_new_session=os.name != 'nt')
            base = f'http://127.0.0.1:{port}/v1'
            for i in range(300):
                time.sleep(1)
                if srv.poll() is not None: raise SystemExit('llama-server exited (model too big for the GPU? wrong file?)')
                try:
                    if urllib.request.urlopen(f'http://127.0.0.1:{port}/health', timeout=2).status == 200: break
                except Exception: pass
                emit(type='progress', phase='serve', pct=min(9, i / 10), msg=f'Loading the model in llama-server… {i}s')
        node = a.get('node') or 'node'
        cmd = [node, os.path.join(a['repo'], 'finetune', 'eval.mjs'), '--base', base, '--model', a.get('model_name') or 'model', '--out', a['out']]
        if a.get('key'): cmd += ['--key', a['key']]
        if a.get('only'): cmd += ['--only', a['only']]
        p = subprocess.Popen(cmd, cwd=a['repo'], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding='utf-8', errors='replace')
        total, done, passed = int(a.get('total', 31)), 0, 0
        for line in p.stdout:
            line = re.sub(r'\[[0-9;]*m', '', line.rstrip())   # no colour codes
            m = re.match(r'^TOTAL (\d+)', line)
            if m: total = int(m.group(1)); continue
            if re.match(r'^(PASS|fail) ', line):
                done += 1; passed += line.startswith('PASS')
                emit(type='progress', phase='agent', pct=10 + 90 * done / max(1, total), msg=f'{done}/{total} tasks · {passed} passed', task=line)
            log(line)
        if p.wait(): raise SystemExit('eval.mjs failed')
        res = json.load(open(a['out'], encoding='utf-8'))['summary']
        res['label'] = a.get('label') or a.get('model_name'); res['kind'] = 'agent'
        json.dump(dict(json.load(open(a['out'], encoding='utf-8')), label=res['label']), open(a['out'], 'w'), indent=1)
        emit(type='done', result=res)
    finally:
        if srv and srv.poll() is None:
            srv.terminate()
            try: srv.wait(10)
            except Exception: srv.kill()

if __name__ == '__main__':
    task, args = sys.argv[1], json.loads(sys.argv[2]) if len(sys.argv) > 2 else {}
    try:
        globals()['task_' + task](args)
    except SystemExit as e:
        emit(type='error', error=str(e)); sys.exit(1)
    except Exception as e:
        import traceback; traceback.print_exc()
        emit(type='error', error=f'{type(e).__name__}: {e}'); sys.exit(1)
