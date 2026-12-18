"""ChipPilot's rule-drawn layouts, for real: a process profile in which nothing comes from the foundry's device
generators (tools/fixtures/ihp-rules.json: transistors from rule values, resistor and capacitor from shape recipes)
draws three blocks, and IHP's own DRC and LVS decks check them. Needs the chip tools and the analog tools set up.
    python tools/e2e_chip_rules_layout.py"""
import json
import os
import shutil
import subprocess
import sys
import tempfile

here = os.path.dirname(os.path.abspath(__file__))
tmp = tempfile.mkdtemp(prefix="cp-rules-")
os.environ["CP_DATA_DIR"] = tmp
sys.path.insert(0, os.path.join(here, ".."))
import chiptools as c

os.makedirs(c.cproc.folder(tmp))
shutil.copy(os.path.join(here, "fixtures", "ihp-rules.json"), c.cproc.folder(tmp))
passed = failed = 0
e = c._engine(True)
if not (e["ready"] and e["analog"]):
    print("the chip tools are not set up: skipped")
    sys.exit(0)
t = json.loads(subprocess.run(["node", "-e", "const A=require('./js/chipanalog.js');console.log(JSON.stringify({ecg_amp:Object.entries(A.SIZED).reduce((x,[k,v])=>A.setParam(x,k,v),A.ECG_DRAFT),comp:A.TEMPLATES.comp.netlist,env_det:A.TEMPLATES.env_det.netlist}))"],
                              capture_output=True, text=True, encoding="utf-8", cwd=os.path.join(here, "..")).stdout)
for name, net in t.items():
    r = c.layout({"netlist": net, "process": "ihp-rules", "picture": False})
    good = bool(r.get("ok") and r.get("clean") and r["lvs"]["match"] and r["drc"]["ran"] and r["drc"]["count"] == 0)
    passed += good
    failed += not good
    print(("  ok   " if good else "  FAIL ") + f"{name}, drawn from rules only: " + (f"{r['width']} x {r['height']} um, DRC {r['drc']['count']}, LVS {'matches' if r['lvs']['match'] else 'differs'}, {r['seconds']} s" if r.get("ok") else str(r.get("error"))))
    if r.get("ok") and not good:
        print("       ", [(x["rule"], x["count"]) for x in r["drc"]["rules"]], (r["lvs"].get("log") or "")[:300])
shutil.rmtree(tmp, ignore_errors=True)
print(f"{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
