"""Makes dist/CircuitPilot-Trainer.zip: the trainer plus what its CircuitPilot dataset builder and agent benchmark need
(the CircuitPilot engine: js/, mcp/engine-vm.mjs, two data indexes, finetune/ scripts + parts cache, and the dataset).

    python trainer/build_zip.py [--dataset finetune/data_v3]
"""
import argparse, os, zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ap = argparse.ArgumentParser(); ap.add_argument('--dataset', default='finetune/data_v3'); ap.add_argument('--out', default='dist/CircuitPilot-Trainer.zip')
a = ap.parse_args()
files = []
for d in ('trainer', 'js'):
    for r, ds, fs in os.walk(os.path.join(ROOT, d)):
        ds[:] = [x for x in ds if x not in ('__pycache__', 'node_modules')]
        files += [os.path.join(r, f) for f in fs if not f.endswith('.pyc') and f != 'build_zip.py']
files += [os.path.join(ROOT, p) for p in ('mcp/engine-vm.mjs', 'data/open-parts.txt', 'data/kicad-footprints.txt', 'finetune/eval.mjs',
                                          'finetune/make_dataset.mjs', 'finetune/dataset_more.mjs', 'finetune/merge_dataset.mjs', 'finetune/cache/parts.json', 'finetune/README.md', 'LICENSE', 'NOTICE')]
ds = os.path.join(ROOT, a.dataset)
if os.path.isdir(ds): files += [os.path.join(ds, f) for f in os.listdir(ds) if f.endswith(('.jsonl', '.json', '.md'))]
os.makedirs(os.path.dirname(os.path.join(ROOT, a.out)), exist_ok=True)
with zipfile.ZipFile(os.path.join(ROOT, a.out), 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for f in files:
        if os.path.exists(f): z.write(f, 'CircuitPilot-Trainer/' + os.path.relpath(f, ROOT).replace(os.sep, '/'))
    z.writestr('CircuitPilot-Trainer/START HERE.txt',
               'CircuitPilot Trainer\r\n\r\nWindows: double-click trainer\\run.bat   (needs Python 3.10+ from python.org)\r\n'
               'Linux:   ./trainer/run.sh            (needs python3, python3-venv, python3-tk)\r\n\r\n'
               'Then follow the pages: 1 Setup -> 2 Models -> 3 Dataset -> 4 Train -> 5 Benchmark -> 6 Runs & export.\r\n'
               'The CircuitPilot dataset builder and agent benchmark also need Node.js 20+ (nodejs.org).\r\nMore: trainer/README.md\r\n')
print(os.path.join(ROOT, a.out), round(os.path.getsize(os.path.join(ROOT, a.out)) / 1e6, 1), 'MB', len(files), 'files')
