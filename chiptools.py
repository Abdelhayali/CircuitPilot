"""ChipPilot (experimental): Verilog in, GDS out, on this PC.

The work is done by LibreLane (the free RTL-to-GDS flow: Yosys, OpenROAD, Magic, Netgen, KLayout) in its own
Docker image, with an open process (SkyWater 130 nm by default). Nothing of it is part of the app download: the
first use pulls the image (1.5 GB to download, 5.5 GB on disk) and LibreLane then fetches the process files (about 1 GB) into a Docker
volume. Every build is a folder in <data>/chip/runs/<id>/ with the sources, the log and the results.

    api("status")            {docker, engine, image, busy, job, runs_dir, log}
    api("setup")             starts Docker Desktop if needed and pulls the image (progress in status().log)
    api("build", {...})      starts a build -> {id}    files {name: text}, top, clock, period, util, pdk, to
    api("job", {id})         {state, step, steps, log, metrics, files, error}
    api("file", {id, kind})  {name, b64}    kind: gds | png | netlist | def | metrics | log
    api("sim", {files, top})  runs a testbench with Icarus Verilog -> {ok, output, waves}
    api("cancel", {id})
    api("runs")              earlier builds, newest first
    api("remove", {id})
"""
import base64
import json
import os
import re
import shutil
import subprocess
import threading
import time

DATA = os.environ.get("CP_DATA_DIR") or os.path.join(os.environ.get("LOCALAPPDATA") or os.path.expanduser("~"), "CircuitPilot")
RUNS = os.path.join(DATA, "chip", "runs")
IMAGE = os.environ.get("CP_CHIP_IMAGE") or "ghcr.io/librelane/librelane:3.0.17"
PDK_VOLUME = "circuitpilot-pdk"
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
PDKS = {"sky130A": "sky130_fd_sc_hd", "gf180mcuD": "gf180mcu_fd_sc_mcu7t5v0", "ihp-sg13g2": "sg13g2_stdcell"}
STOP_AT = {"lint": "Verilator.Lint", "synth": "Yosys.Synthesis", "place": "OpenROAD.DetailedPlacement", "route": "OpenROAD.DetailedRouting"}
MAX_SRC = 2_000_000      # bytes of Verilog per build
MAX_FILE = 300_000_000   # largest result file sent to the page (a chip with pads is some 40 MB)

_lock = threading.Lock()
_state = {"setting_up": False, "log": "", "error": "", "job": None, "proc": None}
_cache = {"t": 0, "v": None}


def _log(s):
    _state["log"] = (_state["log"] + s)[-6000:]


def _docker():
    p = shutil.which("docker")
    if p:
        return p
    for base in (os.environ.get("ProgramFiles"), os.environ.get("ProgramW6432")):
        q = os.path.join(base or "", "Docker", "Docker", "resources", "bin", "docker.exe")
        if os.path.isfile(q):
            return q
    return ""


def _desktop():
    for base in (os.environ.get("ProgramFiles"), os.environ.get("ProgramW6432")):
        q = os.path.join(base or "", "Docker", "Docker", "Docker Desktop.exe")
        if os.path.isfile(q):
            return q
    return ""


def _env():
    return {k: v for k, v in os.environ.items() if not k.startswith(("_PYI", "_MEI")) and k not in ("PYTHONHOME", "PYTHONPATH")}


def _call(args, timeout=10):
    """(exit code, output) of a short docker command; (-1, why) when it cannot run or does not answer"""
    d = _docker()
    if not d:
        return -1, "Docker is not installed"
    try:
        r = subprocess.run([d] + args, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout,
                           creationflags=NO_WINDOW, env=_env())
        return r.returncode, (r.stdout or "") + (r.stderr or "")
    except subprocess.TimeoutExpired:
        return -1, "Docker does not answer"
    except OSError as e:
        return -1, str(e)


def _engine(fresh=False):
    """{docker, engine, image}: what is ready. Asked at most every 4 s (the page polls)."""
    if not fresh and _cache["v"] and time.time() - _cache["t"] < 4:
        return _cache["v"]
    v = {"docker": bool(_docker()), "engine": False, "image": False}
    if v["docker"]:
        v["engine"] = _call(["version", "--format", "{{.Server.Version}}"], 8)[0] == 0
        if v["engine"]:
            v["image"] = _call(["image", "inspect", "--format", "{{.Id}}", IMAGE], 8)[0] == 0
    _cache.update(t=time.time(), v=v)
    return v


def status():
    j = _state["job"]
    return dict(_engine(), setting_up=_state["setting_up"], error=_state["error"], log=_state["log"][-1500:], image_name=IMAGE,
                busy=bool(j and _job_state(j) == "running"), job=j, runs_dir=RUNS, pdks=sorted(PDKS))


def _docker_desktop_running():
    try:
        r = subprocess.run(["tasklist", "/FI", "IMAGENAME eq Docker Desktop.exe", "/NH"], capture_output=True, text=True, timeout=10, creationflags=NO_WINDOW)
        return "Docker Desktop.exe" in (r.stdout or "")
    except (OSError, subprocess.TimeoutExpired):
        return True     # unknown: leave its files alone


def _clear_stale_sockets():
    """Some Docker Desktop versions on Windows cannot start after an unclean stop: a socket file left in
    %LOCALAPPDATA%\\Docker\\run cannot be removed by Docker itself ("removing stale socket ... cannot be accessed by the
    system") and it closes with an error window. Docker recreates the folder, so while Docker is not running the
    folder with the left-over sockets is moved aside."""
    if os.name != "nt" or _docker_desktop_running():
        return
    run = os.path.join(os.environ.get("LOCALAPPDATA") or "", "Docker", "run")
    try:
        if not any(n.endswith(".sock") for n in os.listdir(run)):
            return
        base = os.path.dirname(run)
        for n in os.listdir(base):          # earlier ones
            if n.startswith("run.stale-"):
                shutil.rmtree(os.path.join(base, n), ignore_errors=True)
        os.rename(run, os.path.join(base, "run.stale-" + time.strftime("%Y%m%d-%H%M%S")))
        _log("Cleared a left-over Docker socket file.\n")
    except OSError:
        pass


def _setup():
    try:
        if not _engine(True)["engine"]:
            exe = _desktop()
            if not exe:
                raise RuntimeError("Docker Desktop is not installed. Install it from docker.com, start it once, then press Set up again.")
            _clear_stale_sockets()
            _log("Starting Docker Desktop…\n")
            subprocess.Popen([exe], creationflags=NO_WINDOW, env=_env())
            end = time.time() + 240
            while time.time() < end and not _engine(True)["engine"]:
                time.sleep(4)
            if not _engine(True)["engine"]:
                raise RuntimeError("Docker Desktop did not start. Open it on this PC, wait until it says it is running, then press Set up again.")
        if not _engine(True)["image"]:
            _log(f"Downloading {IMAGE} (1.5 GB, once; Docker then unpacks it, which takes some minutes more)…\n")
            p = subprocess.Popen([_docker(), "pull", IMAGE], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8",
                                 errors="replace", creationflags=NO_WINDOW, env=_env())
            for line in p.stdout:
                _log(line)
            if p.wait():
                raise RuntimeError("the download failed (see the log); check the internet connection and try again")
        _log("Ready.\n")
    except Exception as e:
        _state["error"] = str(e)
        _log(f"\n{e}\n")
    finally:
        _state["setting_up"] = False
        _cache["t"] = 0


def setup():
    with _lock:
        if not _state["setting_up"]:
            _state.update(setting_up=True, error="", log="")
            threading.Thread(target=_setup, daemon=True).start()
    return status()


# ---------- builds ----------
def _dir(jid):
    if not re.fullmatch(r"[0-9]{8}-[0-9]{6}(-\d+)?", str(jid or "")):
        raise ValueError("unknown build")
    return os.path.join(RUNS, jid)


def _read(path, default=None):
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            return f.read()
    except OSError:
        return default


def _meta(jid):
    try:
        return json.loads(_read(os.path.join(_dir(jid), "job.json")) or "{}")
    except ValueError:
        return {}


def _set_meta(jid, **kw):
    m = dict(_meta(jid), **kw)
    tmp = os.path.join(_dir(jid), "job.json.tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(m, f, indent=1)
    os.replace(tmp, os.path.join(_dir(jid), "job.json"))
    return m


def _job_state(jid):
    m = _meta(jid)
    s = m.get("state") or "unknown"
    if s == "running" and not (_state["job"] == jid and _state["proc"] and _state["proc"].poll() is None):
        s = "stopped"      # the app was closed while it ran
    return s


def top_modules(files):
    """module names of the sources, the ones no other module uses first"""
    text = "\n".join(re.sub(r"//[^\n]*|/\*.*?\*/", " ", t, flags=re.S) for t in files.values())
    mods = re.findall(r"\bmodule\s+([A-Za-z_][\w$]*)", text)
    used = set()
    for m in mods:
        for other in re.finditer(r"\b" + re.escape(m) + r"\s+(?:#\s*\(|[A-Za-z_][\w$]*\s*\()", text):
            if not re.search(r"\bmodule\s+$", text[:other.start()]):
                used.add(m)
    return [m for m in mods if m not in used] + [m for m in mods if m in used]


BONDPAD_LEF = """VERSION 5.8 ;

MACRO %(name)s
  CLASS COVER ;
  ORIGIN 0 0 ;
  FOREIGN %(name)s 0 0 ;
  SIZE %(size)s BY %(size)s ;
  SYMMETRY X Y R90 ;
  SITE sg13g2_ioSite ;
  PIN pad
    USE SIGNAL ;
    PORT
%(pins)s    END
  END pad

  OBS
%(obs)s  END
END %(name)s
"""
# moves the bond pad the PDK's generator made (centred on 0,0) so that its lower left corner is the origin, as its LEF says
BONDPAD_PY = """import sys
import klayout.db as k
l = k.Layout()
l.read(sys.argv[1])
top = l.top_cell()
b = top.bbox()
top.transform(k.Trans(-b.left, -b.bottom))
l.write(sys.argv[2])
print("bond pad", top.name, top.dbbox())
"""
# what a full chip needs per process: the pad library, the bond pad and how it is made
CHIP = {"ihp-sg13g2": {"pad": "sg13g2_io", "bond": "bondpad_70x70", "size": 70,
                       "layers": ["Metal2", "Metal3", "Metal4", "Metal5", "TopMetal1", "TopMetal2"],
                       "make": "export KLAYOUT_HOME=/pdk/ihp-sg13g2/libs.tech/klayout; klayout -n sg13g2 -zz "
                               "-r /pdk/ihp-sg13g2/libs.tech/klayout/tech/scripts/bondpad.py -rd diameter=70.0 -rd shape=square "
                               "-rd output=/work/ip/raw/bondpad_70x70.gds && python3 ip/mkbondpad.py ip/raw/bondpad_70x70.gds "
                               "ip/bondpad_70x70.gds && unset KLAYOUT_HOME"}}
NAME = r"[A-Za-z_][\w$]*"


def _own(b):
    """the user's own process: {root (a folder on this PC), pdk, scl, pad} or None"""
    o = b.get("own")
    if not isinstance(o, dict) or not str(o.get("root") or "").strip():
        return None
    root = os.path.abspath(os.path.expanduser(str(o["root"]).strip().strip('"')))
    pdk = str(o.get("pdk") or "").strip()
    if not os.path.isdir(root):
        raise ValueError(f"the process folder does not exist on this PC: {root}")
    if not re.fullmatch(r"[\w.+-]{1,60}", pdk):
        raise ValueError("name the process (the folder inside your process folder, for example sky130A)")
    if not os.path.isdir(os.path.join(root, pdk)):
        raise ValueError(f"there is no folder '{pdk}' in {root}. The process folder is the one that holds it (the PDK root).")
    out = {"root": root, "pdk": pdk}
    for k in ("scl", "pad"):
        v = str(o.get(k) or "").strip()
        if v and not re.fullmatch(r"[\w.+-]{1,80}", v):
            raise ValueError("the library name may only have letters, digits, _ . + -")
        out[k] = v
    return out


def _folder(b):
    """the user's own files (cells, IO, seal ring script ...): a folder on this PC, seen by the flow as /user"""
    p = str(b.get("folder") or "").strip().strip('"')
    if not p:
        return ""
    p = os.path.abspath(os.path.expanduser(p))
    if not os.path.isdir(p):
        raise ValueError(f"the files folder does not exist on this PC: {p}")
    return p


def _config(b, names):
    own = _own(b)
    pdk = own["pdk"] if own else b.get("pdk") if b.get("pdk") in PDKS else "sky130A"
    cfg = {"DESIGN_NAME": b["top"], "VERILOG_FILES": ["dir::src/" + n for n in names]}
    clock = str(b.get("clock") or "").strip()
    period = max(0.2, min(10000.0, float(b.get("period") or 20)))
    chip = b.get("chip") if isinstance(b.get("chip"), dict) else None
    flow = "Chip" if chip or b.get("flow") == "Chip" else ""
    if chip:                                         # a pad ring made by the page around the design
        if pdk not in CHIP or own:
            raise ValueError("a generated pad ring is available on the IHP 130 nm process (ihp-sg13g2)")
        pads = chip.get("pads") or {}
        sides = {}
        for side in ("south", "east", "north", "west"):
            lst = pads.get(side)
            if not isinstance(lst, list) or not lst or not all(isinstance(x, str) and re.fullmatch(NAME, x) for x in lst):
                raise ValueError("the pad ring is not complete: every side needs at least one pad")
            sides[side] = lst
        die, core = chip.get("die"), chip.get("core")
        if not (isinstance(die, list) and len(die) == 2 and isinstance(core, list) and len(core) == 4 and all(isinstance(x, (int, float)) and 0 <= x <= 20000 for x in die + core)):
            raise ValueError("the die size of the chip is missing")
        cp, cn = str(chip.get("clockPort") or ""), str(chip.get("clockNet") or "")
        if (cp and not re.fullmatch(NAME, cp)) or (cn and not re.fullmatch(NAME + "/" + NAME, cn)):
            raise ValueError("the clock of the chip is not a plain name")
        c = CHIP[pdk]
        cfg.update({
            "DESIGN_NAME": "chip_top",
            "PRIMARY_GDSII_STREAMOUT_TOOL": "klayout",
            "PAD_SOUTH": sides["south"], "PAD_EAST": sides["east"], "PAD_NORTH": sides["north"], "PAD_WEST": sides["west"],
            "PNR_SDC_FILE": "dir::chip_top.sdc", "SIGNOFF_SDC_FILE": "dir::chip_top.sdc", "FALLBACK_SDC": "dir::chip_top.sdc",
            "VDD_NETS": ["VDD"], "GND_NETS": ["VSS"],
            "FP_SIZING": "absolute", "DIE_AREA": [0, 0, die[0], die[1]], "CORE_AREA": core,
            "GRT_ALLOW_CONGESTION": True,
            "PDN_CORE_RING": True, "PDN_CORE_RING_VWIDTH": 15, "PDN_CORE_RING_HWIDTH": 15, "PDN_CORE_RING_VSPACING": 5, "PDN_CORE_RING_HSPACING": 5,
            "PDN_CORE_RING_CONNECT_TO_PADS": True, "PDN_ENABLE_PINS": False,
            "EXTRA_GDS": [f"dir::ip/{c['bond']}.gds"], "EXTRA_LEFS": [f"dir::ip/{c['bond']}.lef"], "IGNORE_DISCONNECTED_MODULES": [c["bond"]],
            "MAGIC_EXT_UNIQUE": "notopports",       # several supply pads on one net
            "CLOCK_PERIOD": period,
        })
        if cp:
            cfg["CLOCK_PORT"], cfg["CLOCK_NET"] = cp, cn
        else:
            cfg["CLOCK_PORT"] = None
        if b.get("density"):
            cfg["PL_TARGET_DENSITY_PCT"] = max(5, min(90, int(float(b["density"]))))
    else:
        if clock:
            cfg["CLOCK_PORT"] = clock
            cfg["CLOCK_PERIOD"] = period
        else:
            cfg["CLOCK_PORT"] = None
        die = b.get("die")
        if isinstance(die, (list, tuple)) and len(die) == 2 and all(float(x) > 0 for x in die):   # [width, height] in µm
            cfg["FP_SIZING"] = "absolute"
            cfg["DIE_AREA"] = [0, 0, round(float(die[0]), 2), round(float(die[1]), 2)]
        else:
            cfg["FP_CORE_UTIL"] = max(5, min(80, int(float(b.get("util") or 40))))
    if flow:
        # the checks stay on; the overlap check Magic reports falsely on pad rings is left out (as the PDK's template does)
        # ... and the picture is taken after the seal ring and the fill, so that it shows the finished chip
        cfg["meta"] = {"version": 3, "flow": "Chip", "substituting_steps": {"Checker.IllegalOverlap": None, "KLayout.Render": None, "+KLayout.Filler": "KLayout.Render"}}
        if not b.get("magic_drc"):
            # Magic's rule check takes very long on pad cells (over an hour on a small chip) and is not the foundry's deck:
            # KLayout DRC is. It runs only when asked for.
            cfg["meta"]["substituting_steps"].update({"Magic.DRC": None, "Checker.MagicDRC": None})
    extra = b.get("extra")
    if isinstance(extra, dict):     # advanced: any LibreLane variable (own cells, IO, seal ring script ...)
        for k, v in extra.items():
            if re.fullmatch(r"[A-Z][A-Z0-9_]{1,60}", str(k)) and k not in ("VERILOG_FILES", "DESIGN_NAME"):
                cfg[k] = v
    return pdk, cfg


def build(b):
    files = b.get("files") or {}
    if not isinstance(files, dict) or not files:
        raise ValueError("no Verilog to build")
    clean = {}
    for name, text in files.items():
        n = re.sub(r"[^\w.-]", "_", os.path.basename(str(name)))[:60] or "design.v"
        if not n.lower().endswith((".v", ".sv", ".vh", ".svh")):
            n += ".v"
        clean[n] = str(text)
    if sum(len(t) for t in clean.values()) > MAX_SRC:
        raise ValueError("the Verilog is too large for this tool")
    chip = b.get("chip") if isinstance(b.get("chip"), dict) else None
    if chip:
        if "chip_top.v" in clean or not isinstance(chip.get("verilog"), str) or "module chip_top" not in chip["verilog"]:
            raise ValueError("the chip's top level (chip_top.v) is made by the tool: rename your own file")
    tops = top_modules(clean)
    top = str(b.get("top") or "").strip() or (tops[0] if tops else "")
    if not re.fullmatch(r"[A-Za-z_][\w$]*", top):
        raise ValueError("name the top module")
    if top not in tops:
        raise ValueError(f"there is no module '{top}' in the Verilog" + (f" (found: {', '.join(tops[:8])})" if tops else ""))
    e = _engine(True)
    if not (e["engine"] and e["image"]):
        raise ValueError("the chip tools are not set up yet: press Set up first")
    with _lock:
        j = _state["job"]
        if j and _job_state(j) == "running":
            raise ValueError("a build is already running; wait for it or cancel it")
        jid = time.strftime("%Y%m%d-%H%M%S")
        n = 1
        while os.path.exists(os.path.join(RUNS, jid)):
            n += 1
            jid = time.strftime("%Y%m%d-%H%M%S") + f"-{n}"
        d = os.path.join(RUNS, jid)
        os.makedirs(os.path.join(d, "src"))
        if chip:
            clean = dict({"chip_top.v": chip["verilog"]}, **clean)      # the pad ring first: it is the top
        sources = [n for n in clean if n.lower().endswith((".v", ".sv"))]
        for n, t in clean.items():
            with open(os.path.join(d, "src", n), "w", encoding="utf-8", newline="\n") as f:
                f.write(t)
        try:
            pdk, cfg = _config(dict(b, top=top), sources)
            own, folder = _own(b), _folder(b)
        except Exception:
            shutil.rmtree(d, ignore_errors=True)
            raise
        prelude = ""
        if chip:
            c = CHIP[pdk]
            os.makedirs(os.path.join(d, "ip"))
            rect = "".join(f"      LAYER {l} ;\n        RECT 0 0 {c['size']}.0 {c['size']}.0 ;\n" for l in c["layers"])
            files_out = {"chip_top.sdc": str(chip.get("sdc") or ""), f"ip/{c['bond']}.lef": BONDPAD_LEF % {"name": c["bond"], "size": f"{c['size']}.0", "pins": rect, "obs": rect.replace("      LAYER", "    LAYER").replace("        RECT", "      RECT")},
                         "ip/mkbondpad.py": BONDPAD_PY}
            for n, t in files_out.items():
                with open(os.path.join(d, n), "w", encoding="utf-8", newline="\n") as f:
                    f.write(t)
            prelude = c["make"] + " && "
        with open(os.path.join(d, "config.json"), "w", encoding="utf-8") as f:
            json.dump(cfg, f, indent=1)
        to = b.get("to") if b.get("to") in STOP_AT else ""
        full = cfg.get("meta", {}).get("flow") == "Chip"
        _set_meta(jid, id=jid, state="running", top=cfg["DESIGN_NAME"], core=top, chip=bool(chip), full=full, pdk=pdk, own=bool(own), to=to, started=time.time(),
                  name=str(b.get("name") or top)[:80], clock=cfg.get("CLOCK_PORT") or "", period=cfg.get("CLOCK_PERIOD") or 0,
                  pads=sum(len(cfg.get("PAD_" + x) or []) for x in ("SOUTH", "EAST", "NORTH", "WEST")))
        mounts = ["-v", d + ":/work", "-v", PDK_VOLUME + ":/pdk"]
        if own:
            mounts += ["-v", own["root"] + ":/userpdk:ro"]
            flow_args = ["--pdk-root", "/userpdk", "--manual-pdk", "--pdk", pdk] + (["--scl", own["scl"]] if own.get("scl") else []) + (["--pad", own["pad"]] if own.get("pad") else [])
        else:
            flow_args = ["--pdk-root", "/pdk", "--pdk", pdk, "--scl", PDKS[pdk]]
        if folder:
            mounts += ["-v", folder + ":/user:ro"]
        flow_args += ["--run-tag", "run", "--overwrite"] + (["--to", STOP_AT[to]] if to else []) + ["config.json"]
        args = [_docker(), "run", "--rm", "--name", "cp-chip-" + jid] + mounts + ["-w", "/work", IMAGE]
        args += ["sh", "-c", prelude + "librelane " + " ".join(flow_args)] if prelude else ["librelane"] + flow_args
        log = open(os.path.join(d, "log.txt"), "w", encoding="utf-8", errors="replace")
        p = subprocess.Popen(args, stdout=log, stderr=subprocess.STDOUT, creationflags=NO_WINDOW, env=_env())
        _state.update(job=jid, proc=p)
        threading.Thread(target=_wait, args=(jid, p, log), daemon=True).start()
    return {"id": jid, "top": top}


def _wait(jid, p, log):
    code = p.wait()
    log.close()
    m = _meta(jid)
    if m.get("state") == "cancelled":
        return
    d = _dir(jid)
    final = os.path.join(d, "runs", "run", "final")
    ok = code == 0 and (bool(m.get("to")) or bool(_find(jid, "gds")))
    err = ""
    if not ok:
        err = "\n".join(l.strip() for l in _plain(_read(os.path.join(d, "runs", "run", "error.log"), "") or "").splitlines() if l.strip())
        if not err:
            lines = [l.strip() for l in _plain(_read(os.path.join(d, "log.txt"), "") or "").splitlines() if re.search(r"\[ERROR|ERROR\b|Error:|error:|%Error", l)]
            err = "\n".join(lines[-6:]) or f"the flow stopped (exit {code})"
        err = re.sub(r"\[/?repr\.[a-z]+\]", "", err)
    _set_meta(jid, state="done" if ok else "failed", finished=time.time(), error=err[:2000], has_final=os.path.isdir(final))


def _plain(s):
    return re.sub(r"\x1b\[[0-9;?]*[A-Za-z]", "", s)


def _flow_log(jid):
    """LibreLane's own step log, without the lines that only say what was skipped"""
    t = _read(os.path.join(_dir(jid), "runs", "run", "flow.log"), "") or ""
    t = re.sub(r"\[/?repr\.[a-z]+\]", "", _plain(t))
    return "\n".join(l for l in t.splitlines() if l.strip() and not l.startswith(("Skipping step", "Logging subprocess", "Gating variable")))


def _cells(jid):
    """{cell type: count} of the synthesised design (Yosys' statistics), library prefix removed"""
    d = os.path.join(_dir(jid), "runs", "run")
    for step in _steps(jid):
        if "synthesis" in step:
            try:
                st = json.loads(_read(os.path.join(d, step, "reports", "stat.json")) or "")
            except ValueError:
                continue
            out = {}
            mods = st.get("modules") or {}
            top = (st.get("design") or {}).get("num_cells_by_type") or {}
            for m in ([{"num_cells_by_type": top}] if top else mods.values()):
                for k, v in (m.get("num_cells_by_type") or {}).items():
                    if not k.startswith(("$", "\\")) or k.startswith("\\sky") or "__" in k:
                        name = re.sub(r"^\\?(sky130_fd_sc_\w+?__|gf180mcu_fd_sc_\w+?__|sg13g2_)", "", k)
                        out[name] = out.get(name, 0) + int(v)
            if out:
                return out
    return {}


def _steps(jid):
    """the steps LibreLane has started, in order: ['01-verilator-lint', ...]"""
    try:
        return sorted(n for n in os.listdir(os.path.join(_dir(jid), "runs", "run")) if re.match(r"\d+-", n))
    except OSError:
        return []


def _metrics(jid):
    d = os.path.join(_dir(jid), "runs", "run")
    for p in [os.path.join(d, "final", "metrics.json")] + [os.path.join(d, s, "state_out.json") for s in reversed(_steps(jid))]:
        try:
            m = json.loads(_read(p) or "")
        except ValueError:
            continue
        m = m.get("metrics", m) if isinstance(m, dict) else {}
        if m:
            # no Infinity / NaN: they are not JSON, and the page could not read the answer
            return {k: v for k, v in m.items() if isinstance(v, (int, float, str)) and not isinstance(v, bool) and (not isinstance(v, float) or v == v and abs(v) != float("inf"))}
    return {}


KINDS = {"gds": ("gds", ".gds"), "netlist": ("nl", ".v"), "pnl": ("pnl", ".v"), "def": ("def", ".def"), "png": ("render", ".png"),
         "sdc": ("sdc", ".sdc"), "spef": ("spef", ".spef"), "lef": ("lef", ".lef")}


def _find(jid, kind):
    d = os.path.join(_dir(jid), "runs", "run")
    if kind == "log":
        return os.path.join(_dir(jid), "log.txt")
    if kind == "metrics":
        return os.path.join(d, "final", "metrics.json")
    if kind == "config":
        return os.path.join(_dir(jid), "config.json")
    if kind not in KINDS:
        return ""
    folder, ext = KINDS[kind]
    roots = [os.path.join(d, "final", folder)] + [os.path.join(d, s) for s in reversed(_steps(jid))]
    for r in roots:
        for base, _dirs, names in os.walk(r):
            for n in sorted(names):
                if n.lower().endswith(ext) and (kind not in ("netlist", "pnl") or n.endswith("." + folder + ".v")):
                    return os.path.join(base, n)
    return ""


def job(b):
    jid = str(b.get("id") or _state["job"] or "")
    d = _dir(jid)
    if not os.path.isdir(d):
        raise ValueError("unknown build")
    m = _meta(jid)
    state = _job_state(jid)
    raw = _plain(_read(os.path.join(d, "log.txt"), "") or "")
    text = _flow_log(jid) or raw
    steps = _steps(jid)
    files = [k for k in ("gds", "png", "netlist", "def") if (state != "running" or k == "netlist") and _find(jid, k)]
    out = dict(m, state=state, steps=steps, step=steps[-1] if steps else "", log=text[-int(b.get("tail") or 3000):], files=files,
               seconds=round((m.get("finished") or time.time()) - (m.get("started") or time.time())))
    if state != "running" or b.get("metrics"):
        out["metrics"] = _metrics(jid)
    if state == "running" and not steps and re.search(r"download|ciel|fetch|enabl", raw[-800:], re.I):
        out["note"] = "Fetching the process files (once)…"
    if state != "running":
        out["cells"] = _cells(jid)
        out["warnings"] = [l for l in (_read(os.path.join(d, "runs", "run", "warning.log"), "") or "").splitlines() if l.strip()][:40]
    return out


def file(b):
    p = _find(str(b.get("id") or ""), str(b.get("kind") or ""))
    if not p or not os.path.isfile(p):
        raise ValueError("this build has no such file")
    if os.path.getsize(p) > MAX_FILE:
        raise ValueError(f"the file is too large to send ({os.path.getsize(p) // 1_000_000} MB); it is at {p}")
    with open(p, "rb") as f:
        return {"name": os.path.basename(p), "path": p, "b64": base64.b64encode(f.read()).decode()}


def cancel(b=None):
    jid = str((b or {}).get("id") or _state["job"] or "")
    if jid and _job_state(jid) == "running":
        _set_meta(jid, state="cancelled", finished=time.time())
        _call(["kill", "cp-chip-" + jid], 15)
        p = _state["proc"]
        if p and p.poll() is None:
            try:
                p.terminate()
            except OSError:
                pass
    return {"ok": True}


def runs():
    out = []
    try:
        names = sorted(os.listdir(RUNS), reverse=True)
    except OSError:
        names = []
    for n in names[:60]:
        try:
            m = _meta(n)
        except ValueError:
            continue
        if m:
            out.append({"id": n, "name": m.get("name") or m.get("top"), "top": m.get("top"), "pdk": m.get("pdk"), "to": m.get("to") or "",
                        "state": _job_state(n), "started": m.get("started")})
    return {"runs": out}


def sources(b):
    d = os.path.join(_dir(str(b.get("id") or "")), "src")
    return {"files": {n: _read(os.path.join(d, n), "") for n in sorted(os.listdir(d))}, "config": json.loads(_read(os.path.join(os.path.dirname(d), "config.json")) or "{}")}


def remove(b):
    jid = str(b.get("id") or "")
    d = _dir(jid)
    if _job_state(jid) == "running":
        raise ValueError("cancel the build first")
    if os.path.isdir(d) and os.path.dirname(os.path.abspath(d)) == os.path.abspath(RUNS):
        shutil.rmtree(d, ignore_errors=True)
    return {"ok": True}


# ---------- simulation (Icarus Verilog, in the same image) ----------
_sim_lock = threading.Lock()


def read_vcd(text, max_signals=48, max_changes=4000):
    """a VCD file as {timescale, end, signals: [{name, width, changes: [[time, value], ...]}]}; value is '0', '1', 'x', 'z'
    or, for a bus, its bits. Signals deeper than two modules are left out."""
    sigs, by_id, scope, t, end = [], {}, [], 0, 0
    scale = "1ns"
    head, _, body = text.partition("$enddefinitions")
    for m in re.finditer(r"\$(scope|upscope|var|timescale)\b(.*?)\$end", head, re.S):
        kind, arg = m.group(1), m.group(2).split()
        if kind == "scope" and len(arg) >= 2:
            scope.append(arg[1])
        elif kind == "upscope" and scope:
            scope.pop()
        elif kind == "timescale":
            scale = "".join(arg)
        elif kind == "var" and len(arg) >= 4 and len(scope) <= 2:
            code = arg[2]
            if code in by_id or len(sigs) >= max_signals:
                continue
            sig = {"name": ".".join(scope[1:] + [arg[3]]), "width": int(arg[1]) if arg[1].isdigit() else 1, "changes": []}
            by_id[code] = sig
            sigs.append(sig)
    for line in body.split("\n"):
        line = line.strip()
        if not line or line[0] == "$":
            continue
        if line[0] == "#":
            try:
                t = int(line[1:])
                end = max(end, t)
            except ValueError:
                pass
            continue
        if line[0] in "bB":
            val, _, code = line[1:].partition(" ")
        elif line[0] in "01xXzZ":
            val, code = line[0].lower(), line[1:]
        else:
            continue
        sig = by_id.get(code.strip())
        if sig is not None and len(sig["changes"]) < max_changes:
            sig["changes"].append([t, val.lower()])
    return {"timescale": scale, "end": end, "signals": [x for x in sigs if x["changes"]]}


def sim(b):
    files = b.get("files") or {}
    if not isinstance(files, dict) or not files:
        raise ValueError("no Verilog to simulate")
    if sum(len(str(t)) for t in files.values()) > MAX_SRC:
        raise ValueError("the Verilog is too large for this tool")
    tb = str(b.get("top") or "").strip()
    if not re.fullmatch(r"[A-Za-z_][\w$]*", tb):
        raise ValueError("name the testbench module")
    e = _engine(True)
    if not (e["engine"] and e["image"]):
        raise ValueError("the chip tools are not set up yet: press Set up first")
    limit = max(5, min(120, int(b.get("seconds") or 30)))
    if not _sim_lock.acquire(blocking=False):
        raise ValueError("a simulation is already running")
    try:
        d = os.path.join(DATA, "chip", "sim")
        shutil.rmtree(d, ignore_errors=True)
        os.makedirs(os.path.join(d, "src"))
        names = []
        for name, text in files.items():
            n = re.sub(r"[^\w.-]", "_", os.path.basename(str(name)))[:60] or "design.v"
            with open(os.path.join(d, "src", n), "w", encoding="utf-8", newline="\n") as f:
                f.write(str(text))
            if n.lower().endswith((".v", ".sv")):
                names.append("src/" + n)
        t0 = time.time()
        cmd = "iverilog -g2012 -Wall -Wno-timescale -I src -s %s -o sim.vvp %s 2>&1 && timeout %d vvp -n sim.vvp 2>&1; rc=$?; echo; echo \"[exit $rc]\"" % (tb, " ".join(names), limit)
        code, out = _call(["run", "--rm", "--name", "cp-chip-sim", "-v", d + ":/work", "-w", "/work", IMAGE, "sh", "-c", cmd], limit + 40)
        if code == -1:
            _call(["kill", "cp-chip-sim"], 10)
            raise ValueError("the simulation did not finish in time" if "answer" in out else out)
        out = _plain(out)
        m = re.search(r"\[exit (\d+)\]\s*$", out)
        rc = int(m.group(1)) if m else 1
        out = out[:m.start()].rstrip() if m else out
        res = {"ok": rc == 0, "timeout": rc == 124, "output": out[-20000:], "seconds": round(time.time() - t0, 1), "waves": None}
        vcds = [n for n in os.listdir(d) if n.lower().endswith(".vcd")]
        if vcds:
            p = os.path.join(d, vcds[0])
            if os.path.getsize(p) < 30_000_000:
                res["waves"] = read_vcd(_read(p, "") or "")
        return res
    finally:
        _sim_lock.release()


def api(op, body=None):
    b = body or {}
    if op == "status":
        return status()
    if op == "setup":
        return setup()
    if op == "build":
        return build(b)
    if op == "job":
        return job(b)
    if op == "file":
        return file(b)
    if op == "cancel":
        return cancel(b)
    if op == "sim":
        return sim(b)
    if op == "runs":
        return runs()
    if op == "sources":
        return sources(b)
    if op == "remove":
        return remove(b)
    raise ValueError("unknown chip-tools action")


import atexit
atexit.register(cancel)
