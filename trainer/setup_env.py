"""Sets up (or updates) the training Python environment for CircuitPilot Trainer.

    python setup_env.py '{"venv": "...", "torch": "auto|cuda|cpu", "use_existing": false, "python": "..."}'

Creates a virtual environment (unless an existing one is used) and installs PyTorch (CUDA 12.6 build for NVIDIA GPUs —
it also runs Volta cards like the Tesla V100 — or the CPU build), Transformers, PEFT, Accelerate, Datasets,
huggingface_hub and bitsandbytes (4-bit QLoRA). Progress as "@@{json}" lines, like worker.py.
"""
import json, os, shutil, subprocess, sys

def emit(**k): print('@@' + json.dumps(k), flush=True)

a = json.loads(sys.argv[1]) if len(sys.argv) > 1 else {}
WIN = os.name == 'nt'
venv = a.get('venv')
py = a.get('python')
try:
    if not a.get('use_existing'):
        if not os.path.exists(py):
            emit(type='progress', pct=2, msg='Creating the Python environment…')
            subprocess.check_call([sys.executable, '-m', 'venv', venv])
    if not os.path.exists(py): raise SystemExit('Python environment not found: ' + py)
    gpu = a.get('torch', 'auto')
    if gpu == 'auto': gpu = 'cuda' if shutil.which('nvidia-smi') else 'cpu'
    steps = [
        ('Updating pip', ['-m', 'pip', 'install', '--upgrade', 'pip', 'wheel', 'setuptools']),
        ('Installing PyTorch (' + ('CUDA 12.6' if gpu == 'cuda' else 'CPU') + ', ~2.5 GB)',
         ['-m', 'pip', 'install', '--upgrade', 'torch', '--index-url', 'https://download.pytorch.org/whl/' + ('cu126' if gpu == 'cuda' else 'cpu')]),
        ('Installing Transformers, PEFT, Accelerate, Datasets, huggingface_hub',
         ['-m', 'pip', 'install', '--upgrade', 'transformers>=4.51', 'peft>=0.14', 'accelerate', 'datasets', 'huggingface_hub', 'safetensors', 'sentencepiece', 'protobuf', 'jinja2']),
    ]
    if gpu == 'cuda': steps.append(('Installing bitsandbytes (4-bit QLoRA)', ['-m', 'pip', 'install', '--upgrade', 'bitsandbytes']))
    steps.append(('Installing GGUF tools (export for llama.cpp / CircuitPilot Local AI)', ['-m', 'pip', 'install', '--upgrade', 'gguf', 'numpy']))
    for i, (title, args) in enumerate(steps):
        emit(type='progress', pct=5 + 90 * i / len(steps), msg=title + '…')
        print('$ python ' + ' '.join(args), flush=True)
        r = subprocess.run([py] + args + ['--progress-bar', 'off'] if 'install' in args else [py] + args)
        if r.returncode: raise SystemExit(title + ' failed (see the log)')
    emit(type='progress', pct=98, msg='Checking…')
    out = subprocess.run([py, '-c', 'import torch, transformers, peft; print(torch.__version__, torch.cuda.is_available())'], capture_output=True, text=True)
    print(out.stdout, out.stderr, flush=True)
    emit(type='done', result={'python': py, 'check': out.stdout.strip()})
except SystemExit as e:
    emit(type='error', error=str(e)); sys.exit(1)
except Exception as e:
    emit(type='error', error=f'{type(e).__name__}: {e}'); sys.exit(1)
