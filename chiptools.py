"""ChipPilot (experimental): Verilog in, GDS out, on this PC.

The work is done by LibreLane (the free RTL-to-GDS flow: Yosys, OpenROAD, Magic, Netgen, KLayout), with an open
process (SkyWater 130 nm by default). Nothing of it is part of the app download. Set up fetches LibreLane's Linux
image (1.5 GB to download, 5.5 GB on disk) and LibreLane then fetches the process files. Two ways to run it:

    wsl     Windows: the image becomes a private WSL instance ("CircuitPilot-Chip") in <data>/chip/wsl. The app
            downloads it from the registry itself, so nothing else has to be installed. This is the default.
    docker  Any system with Docker running: the same image as a container.

Every build is a folder in <data>/chip/runs/<id>/ with the sources, the log and the results.

    api("status")            {ready, how, wsl, distro, docker, engine, image, need, busy, job, runs_dir, log}
    api("setup")             one step: downloads and installs everything (progress in status().log)
    api("enable_wsl")        Windows without WSL: turns it on (asks for administrator rights; restart afterwards)
    api("build", {...})      starts a build -> {id}    files {name: text}, top, clock, period, util, pdk, to
    api("job", {id})         {state, step, steps, log, metrics, files, error}
    api("file", {id, kind})  {name, b64}    kind: gds | png | netlist | def | metrics | log
    api("sim", {files, top})  runs a testbench with Icarus Verilog -> {ok, output, waves}
    api("cancel", {id})
    api("runs")              earlier builds, newest first
    api("remove", {id})
"""
import base64
import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import threading
import time
import urllib.request

import chipprocess as cproc
import chipcosim as ccosim

DATA = os.environ.get("CP_DATA_DIR") or os.path.join(os.environ.get("LOCALAPPDATA") or os.path.expanduser("~"), "CircuitPilot")
RUNS = os.path.join(DATA, "chip", "runs")
IMAGE = os.environ.get("CP_CHIP_IMAGE") or "ghcr.io/librelane/librelane:3.0.17"
PDK_VOLUME = "circuitpilot-pdk"
DISTRO = os.environ.get("CP_CHIP_DISTRO") or "CircuitPilot-Chip"     # the private WSL instance
WSL_DIR = os.path.join(DATA, "chip", "wsl")
DOWNLOADS = os.path.join(DATA, "chip", "download")
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
PDKS = {"sky130A": "sky130_fd_sc_hd", "gf180mcuD": "gf180mcu_fd_sc_mcu7t5v0", "ihp-sg13g2": "sg13g2_stdcell"}
STOP_AT = {"lint": "Verilator.Lint", "synth": "Yosys.Synthesis", "grid": "OpenROAD.GeneratePDN", "place": "OpenROAD.DetailedPlacement", "route": "OpenROAD.DetailedRouting", "sta": "OpenROAD.STAPostPNR"}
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


# ---------- the private WSL instance (Windows) ----------
def _wsl_exe():
    return shutil.which("wsl") if os.name == "nt" else ""


def _wsl(args, timeout=20, stdin=None):
    """(exit code, output) of a wsl.exe call; (-1, why) when it cannot run or does not answer"""
    exe = _wsl_exe()
    if not exe:
        return -1, "WSL is not available"
    try:
        r = subprocess.run([exe] + args, stdin=stdin, capture_output=True, timeout=timeout, creationflags=NO_WINDOW, env=dict(_env(), WSL_UTF8="1"))
    except subprocess.TimeoutExpired:
        return -1, "WSL does not answer"
    except OSError as e:
        return -1, str(e)
    raw = (r.stdout or b"") + (r.stderr or b"")
    text = raw.decode("utf-16-le", "replace") if raw[1:2] == b"\x00" else raw.decode("utf-8", "replace")
    return r.returncode, text.replace("\x00", "")


def _wsl_env():
    """the image's own environment (PATH into /nix/store, certificates ...), saved at set-up"""
    try:
        with open(os.path.join(WSL_DIR, "env.json"), encoding="utf-8") as f:
            return [e for e in json.load(f) if isinstance(e, str) and "=" in e]
    except (OSError, ValueError):
        return []


def _q(text):
    return "'" + str(text).replace("'", "'\\''") + "'"


def _wsl_argv(script):
    exports = "".join("export %s=%s; " % (e.split("=", 1)[0], _q(e.split("=", 1)[1])) for e in _wsl_env() if re.fullmatch(r"[A-Za-z_]\w*", e.split("=", 1)[0]) and not e.startswith("EDITOR="))
    return [_wsl_exe(), "-d", DISTRO, "-u", "root", "--exec", "/bin/sh", "-c", exports + "export HOME=/root; " + script]


def _mnt(path):
    """D:\\chip\\runs -> /mnt/d/chip/runs, as the WSL instance sees a Windows folder"""
    p = os.path.abspath(path)
    m = re.match(r"^([A-Za-z]):[\\/]*(.*)$", p)
    if not m:
        raise ValueError(f"this folder must be on a drive of this PC (C:, D: ...): {path}")
    return "/mnt/" + m.group(1).lower() + ("/" + m.group(2).replace("\\", "/") if m.group(2) else "")


def _argv(name, mounts, cwd, script, image=None):
    """the command that runs `script` (sh) in the tools' Linux, with Windows folders seen at fixed places:
    mounts {"/work": folder, "/user": folder ...}. Read-only for everything but /work and /sim under Docker."""
    if _engine()["how"] == "wsl":
        links = "".join(f"rm -f {m}; ln -sfn {_q(_mnt(p))} {m}; " for m, p in mounts.items())
        gone = "".join(f"rm -f {m}; " for m in ("/user", "/userpdk") if m not in mounts)
        return _wsl_argv(f"{gone}{links}mkdir -p /pdk; cd {cwd} && {script}")
    args = [_docker(), "run", "--rm", "--name", name, "-v", PDK_VOLUME + ":/pdk"]
    for m, p in mounts.items():
        args += ["-v", p + ":" + m + ("" if m in ("/work", "/sim") else ":ro")]
    return args + ["-w", cwd, image or IMAGE, "sh", "-c", script]


def _engine(fresh=False):
    """what is ready: {ready, how: "wsl" | "docker" | "", wsl, distro, docker, engine, image}. Asked at most every 4 s."""
    if not fresh and _cache["v"] and time.time() - _cache["t"] < 4:
        return _cache["v"]
    v = {"docker": bool(_docker()), "engine": False, "image": False, "wsl": False, "distro": False, "how": "", "ready": False, "windows": os.name == "nt"}
    if _wsl_exe():
        rc, out = _wsl(["-l", "-q"], 10)
        # WSL is there when it lists its instances, or (with none yet) when it reports its status or version
        v["wsl"] = rc == 0 or _wsl(["--status"], 10)[0] == 0 or _wsl(["--version"], 10)[0] == 0
        v["distro"] = rc == 0 and DISTRO.lower() in [l.strip().lower() for l in out.splitlines()] and bool(_wsl_env())
    if v["distro"]:
        v["how"] = "wsl"
    elif v["docker"]:
        v["engine"] = _call(["version", "--format", "{{.Server.Version}}"], 8)[0] == 0
        if v["engine"]:
            v["image"] = _call(["image", "inspect", "--format", "{{.Id}}", IMAGE], 8)[0] == 0
            if v["image"]:
                v["how"] = "docker"
    v["ready"] = bool(v["how"])
    v["analog"] = (v["how"] == "wsl" and os.path.exists(os.path.join(WSL_DIR, "analog.json"))) or \
                  (v["how"] == "docker" and _call(["image", "inspect", "--format", "{{.Id}}", ANALOG_IMAGE], 8)[0] == 0)
    # what set-up needs first: Windows without WSL (and without a working Docker) has to turn WSL on once
    v["need"] = "" if v["ready"] or v["wsl"] or not v["windows"] else "wsl"
    _cache.update(t=time.time(), v=v)
    return v


def status():
    j = _state["job"]
    return dict(_engine(), setting_up=_state["setting_up"], error=_state["error"], log=_state["log"][-1500:], image_name=IMAGE, progress=_state.get("progress") or 0,
                busy=bool(j and _job_state(j) == "running"), job=j, runs_dir=RUNS, pdks=sorted(PDKS),
                analog_defaults={"conditions": A_COND, "targets": A_TARGETS, "tests": A_TEST_NAMES},
                processes=[cproc.public(p) for p in cproc.load(DATA).values()], processes_dir=cproc.folder(DATA))


def enable_wsl():
    """Windows' Linux layer is off: `wsl --install --no-distribution` with administrator rights (Windows asks). A restart follows."""
    if os.name != "nt":
        raise ValueError("this is only needed on Windows")
    subprocess.Popen(["powershell", "-NoProfile", "-Command", "Start-Process wsl.exe -ArgumentList '--install','--no-distribution' -Verb RunAs"], creationflags=NO_WINDOW, env=_env())
    return {"ok": True, "note": "Allow the Windows prompt, wait until it finishes, restart the PC, then press Set up."}


# a /bin/mount for the image, which has none: WSL calls it to attach the Windows drives (/mnt/c ...)
WSL_MOUNT = r"""#!%s
import ctypes, os, sys
a = sys.argv[1:]
if "-a" in a or not a:
    sys.exit(0)
t, o, pos, i = None, "", [], 0
while i < len(a):
    if a[i] == "-t" and i + 1 < len(a):
        t = a[i + 1]; i += 2
    elif a[i] == "-o" and i + 1 < len(a):
        o = a[i + 1]; i += 2
    elif a[i].startswith("-"):
        i += 1
    else:
        pos.append(a[i]); i += 1
if len(pos) < 2 or not t:
    sys.exit(1)
FLAGS = {"ro": 1, "nosuid": 2, "nodev": 4, "noexec": 8, "sync": 16, "remount": 32, "noatime": 1024, "nodiratime": 2048, "bind": 4096, "relatime": 1 << 21, "rw": 0, "defaults": 0, "suid": 0, "dev": 0, "exec": 0, "atime": 0}
flags, data = 0, []
for x in o.split(","):
    if x in FLAGS:
        flags |= FLAGS[x]
    elif x:
        data.append(x)
libc = ctypes.CDLL(None, use_errno=True)
os.makedirs(pos[1], exist_ok=True)
if libc.mount(pos[0].encode(), pos[1].encode(), t.encode(), ctypes.c_ulong(flags), ",".join(data).encode()):
    sys.stderr.write("mount %%s on %%s: %%s\n" %% (pos[0], pos[1], os.strerror(ctypes.get_errno())))
    sys.exit(32)
"""


def _image_ref():
    """("ghcr.io", "librelane/librelane", "3.0.17") of IMAGE"""
    host, _, rest = IMAGE.partition("/")
    repo, _, tag = rest.rpartition(":")
    return host, repo, tag or "latest"


def _registry(url, token="", rng=None, timeout=60):
    h = {"Accept": "application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json, application/vnd.oci.image.manifest.v1+json"}
    if token:
        h["Authorization"] = "Bearer " + token
    if rng:
        h["Range"] = rng
    return urllib.request.urlopen(urllib.request.Request(url, headers=h), timeout=timeout)


def _download(url, token, dest, size, digest, label):
    """one layer of the image, resumed where an earlier try stopped, checked against its SHA-256"""
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    part = dest + ".part"
    for attempt in range(40):
        have = os.path.getsize(part) if os.path.exists(part) else 0
        if have >= size:
            break
        try:
            r = _registry(url, token, f"bytes={have}-")
            if have and r.status != 206:      # the server sent the whole file again
                have = 0
            last = 0
            with open(part, "ab" if have else "wb") as f:
                while True:
                    chunk = r.read(1 << 20)
                    if not chunk:
                        break
                    f.write(chunk)
                    have += len(chunk)
                    if time.time() - last > 1:
                        last = time.time()
                        _state["progress"] = round(have / size * 100, 1)
                        _state["log"] = f"{label}: {have / 1e6:,.0f} of {size / 1e6:,.0f} MB ({have / size * 100:.0f} %)\n"
        except Exception as e:      # a dropped connection: go on from what is there
            _log(f"\n(connection lost, trying again: {str(e)[:80]})\n")
            time.sleep(min(20, 2 + attempt))
    if not os.path.exists(part) or os.path.getsize(part) != size:
        raise RuntimeError("the download did not finish; check the internet connection and press Set up again (it continues where it stopped)")
    _state["log"] = f"{label}: checking the download…\n"
    h = hashlib.sha256()
    with open(part, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 22), b""):
            h.update(chunk)
    if "sha256:" + h.hexdigest() != digest:
        os.remove(part)
        raise RuntimeError("the download was damaged on the way; press Set up again")
    os.replace(part, dest)


def _merge_layers(files, dest, total):
    """The image's layers as one tar: Windows imports only a complete Linux file system. Later layers win, as in the image."""
    import tarfile
    done = last = 0
    with tarfile.open(dest, "w|", format=tarfile.PAX_FORMAT) as out:
        for path in files:
            with tarfile.open(path, "r|gz") as src:
                for m in src:
                    base = os.path.basename(m.name)
                    if base.startswith(".wh."):          # a layer's "deleted here" marker: nothing to carry over
                        continue
                    out.addfile(m, src.extractfile(m) if m.isreg() else None)
                    done += m.size
                    if time.time() - last > 1:
                        last = time.time()
                        _state["progress"] = round(min(99, done / max(1, total) * 100), 1)
                        _state["log"] = f"Unpacking the chip tools: {done / 1e6:,.0f} MB\n"


def _setup_wsl():
    """The image from its registry into a private WSL instance. No Docker and no other program is needed."""
    import platform
    host, repo, tag = _image_ref()
    _log("Asking the registry for the chip tools…\n")
    token = json.loads(_registry(f"https://{host}/token?scope=repository:{repo}:pull&service={host}").read()).get("token", "")
    man = json.loads(_registry(f"https://{host}/v2/{repo}/manifests/{tag}", token).read())
    if "manifests" in man:
        arch = "arm64" if platform.machine().lower() in ("arm64", "aarch64") else "amd64"
        d = next((m["digest"] for m in man["manifests"] if (m.get("platform") or {}).get("architecture") == arch), None)
        if not d:
            raise RuntimeError(f"the chip tools are not published for this kind of PC ({arch})")
        man = json.loads(_registry(f"https://{host}/v2/{repo}/manifests/{d}", token).read())
    cfg = json.loads(_registry(f"https://{host}/v2/{repo}/blobs/{man['config']['digest']}", token).read())
    layers = man["layers"]
    need = sum(l["size"] for l in layers) * 9      # the download, the unpacked file and the installed disk, for a while together
    free = shutil.disk_usage(os.path.dirname(os.path.abspath(DATA)) if not os.path.isdir(DATA) else DATA).free
    if free < need:
        raise RuntimeError(f"not enough free disk space: about {need / 1e9:.0f} GB are needed, {free / 1e9:.0f} GB are free")
    files = []
    for n, l in enumerate(layers):
        dest = os.path.join(DOWNLOADS, l["digest"].split(":")[1][:24] + ".tar.gz")
        if not os.path.exists(dest):
            _download(f"https://{host}/v2/{repo}/blobs/{l['digest']}", token, dest, l["size"], l["digest"], f"Downloading the chip tools ({n + 1} of {len(layers)})")
        files.append(dest)
    rootfs = os.path.join(DOWNLOADS, "rootfs.tar")
    _state["progress"] = 0
    _merge_layers(files, rootfs, sum(l["size"] for l in layers) * 3.7)
    _state["progress"] = 100
    _state["log"] = "Installing the chip tools (a few minutes)…\n"
    _wsl(["--unregister", DISTRO], 120)          # a half-made one from an earlier try
    shutil.rmtree(WSL_DIR, ignore_errors=True)
    os.makedirs(WSL_DIR, exist_ok=True)
    rc, out = _wsl(["--import", DISTRO, WSL_DIR, rootfs, "--version", "2"], 3600)
    try:
        os.remove(rootfs)
    except OSError:
        pass
    if rc != 0:
        why = [l.strip() for l in out.splitlines() if l.strip() and "Removing leading" not in l]
        raise RuntimeError("Windows could not install the tools: " + " ".join(why[-2:])[:300])
    with open(os.path.join(WSL_DIR, "env.json"), "w", encoding="utf-8") as f:
        json.dump((cfg.get("config") or {}).get("Env") or [], f)
    rc, out = _wsl(_wsl_argv("which python3")[1:], 120)
    py = next((l.strip() for l in out.splitlines() if l.strip().startswith("/") and l.strip().endswith("python3")), "")
    if not py:
        raise RuntimeError("the installed tools do not start: " + out.strip()[-300:])
    script = "cat > /bin/mount && chmod 755 /bin/mount && printf '[interop]\\nappendWindowsPath=false\\n[automount]\\nenabled=true\\n' > /etc/wsl.conf && mkdir -p /pdk"
    r = subprocess.run(_wsl_argv(script), input=(WSL_MOUNT % py).encode(), capture_output=True, timeout=120, creationflags=NO_WINDOW, env=dict(_env(), WSL_UTF8="1"))
    if r.returncode != 0:
        raise RuntimeError("the tools could not be prepared")
    _wsl(["-t", DISTRO], 60)                      # start again, so that the drives are attached
    rc, out = _wsl(_wsl_argv("librelane --version 2>&1 | head -1; ls /mnt | head -30")[1:], 180)
    if "LibreLane" not in out:
        raise RuntimeError("the installed tools do not start: " + out.strip()[-300:])
    shutil.rmtree(DOWNLOADS, ignore_errors=True)
    _log((next((l for l in out.splitlines() if "LibreLane" in l), "") or "LibreLane") + " is installed.\n")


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


def _setup_docker():
    if not _engine(True)["engine"]:
        exe = _desktop()
        if not exe:
            raise RuntimeError("Docker is not running. Start Docker, then press Set up again.")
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


def _setup():
    try:
        e = _engine(True)
        if not e["ready"]:
            if e["wsl"]:
                _setup_wsl()                      # Windows: everything by itself
            elif e["docker"]:
                _setup_docker()
            elif e["windows"]:
                raise RuntimeError("Windows' Linux layer (WSL) is switched off on this PC. Press Turn on WSL, allow the Windows prompt, restart the PC, then press Set up.")
            else:
                raise RuntimeError("Install Docker (docker.com) and start it, then press Set up again.")
        _log("Ready.\n")
    except Exception as e:
        _state["error"] = str(e)
        _log(f"\n{e}\n")
    finally:
        _state["setting_up"] = False
        _state["progress"] = 0
        _cache["t"] = 0


def setup():
    with _lock:
        if not _state["setting_up"]:
            _state.update(setting_up=True, error="", log="", progress=0)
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
CHIP = {"ihp-sg13g2": {"pad": "sg13g2_io", "bond": "bondpad_70x70", "size": 70, "site": (0.48, 3.78),     # um: one cell site
                       "layers": ["Metal2", "Metal3", "Metal4", "Metal5", "TopMetal1", "TopMetal2"],
                       "make": "export KLAYOUT_HOME=/pdk/ihp-sg13g2/libs.tech/klayout; klayout -n sg13g2 -zz "
                               "-r /pdk/ihp-sg13g2/libs.tech/klayout/tech/scripts/bondpad.py -rd diameter=70.0 -rd shape=square "
                               "-rd output=/work/ip/raw/bondpad_70x70.gds && python3 ip/mkbondpad.py ip/raw/bondpad_70x70.gds "
                               "ip/bondpad_70x70.gds && unset KLAYOUT_HOME"}}


def pad_stubs(cells):
    """the pad cells as empty Verilog modules. cells: {name: (inputs, outputs, inouts, supplies)}, each a text with names"""
    out = ["// The pad cells as black boxes, made by ChipPilot"]
    for n, (i, o, io, pw) in cells.items():
        sig = [f"input {x.replace(']', '] ')}" for x in i.split()] + [f"output {x}" for x in o.split()] + [f"inout {x}" for x in io.split()]
        out += ["(* blackbox *)", f"module {n} (", "`ifdef USE_POWER_PINS", "    " + ", ".join(f"inout {x}" for x in pw.split()) + ("," if sig else ""), "`endif", "    " + ", ".join(sig), ");", "endmodule"]
    return "\n".join(out) + "\n"


_GF = "pdk_dir::libs.ref/gf180mcu_fd_io/"
_gf = lambda n: "gf180mcu_fd_io__" + n
_GD, _GV = "pdk_dir::libs.tech/klayout/tech/drc/", {"variant": "D", "metal_level": "5LM", "metal_top": "11K", "mim_option": "B"}
# the logic runs from 3.3 V like the analog devices and the pads; LibreLane's own setting is 5 V
_GL = "pdk_dir::libs.ref/gf180mcu_fd_sc_mcu7t5v0/lib/gf180mcu_fd_sc_mcu7t5v0__"
PDK_SET = {"gf180mcuD": {# without this the flow skips the layout rules of this process and still ends well; "deep" because the flat mode takes very long with the metal fill
                         "KLAYOUT_DRC_RUNSET": _GD + "gf180mcu.drc", "KLAYOUT_DRC_DEFINES": dict(_GV, feol="true", beol="true", offgrid="true", conn_drc="true", run_mode="deep"),
                         "LIB": {f"*_{k}": [f"{_GL}{k}.lib"] for k in ("tt_025C_3v30", "ss_125C_3v00", "ff_n40C_3v60")}, "DEFAULT_CORNER": "nom_tt_025C_3v30",
                         "STA_CORNERS": [f"{r}_{k}" for r in ("nom", "min", "max") for k in ("tt_025C_3v30", "ss_125C_3v00", "ff_n40C_3v60")]}}
# GlobalFoundries: LibreLane's settings for this process have no pads yet, so they are given here. The bond pads are part of the pad cells.
# the outline file of the analog pad leaves out its bond metal, where the flow would put the chip pin: it is placed on the pad's pin here
GF_PADCFG = """set f [open $::env(SCRIPTS_DIR)/openroad/common/pad_cfg.tcl]
eval [read $f]
close $f
foreach side {PAD_SOUTH PAD_EAST PAD_NORTH PAD_WEST} {
    if { ![info exists ::env($side)] } { continue }
    foreach name $::env($side) {
        set inst [$block findInst $name]
        if { $inst == "NULL" || [[$inst getMaster] getName] ne "gf180mcu_fd_io__asig_5p0" } { continue }
        set net [[$inst findITerm ASIG5V] getNet]
        set u [$block getDbUnitsPerMicron]
        # on one of the pad's pin strips (Metal2, 8.3 to 10.8 um from the middle, up to 350 um from the edge of the chip): the extraction
        # knows this pin from the outline file, the bond metal it does not
        set b [$inst getBBox]
        set xm [expr {([$b xMin] + [$b xMax]) / 2}]
        set ym [expr {([$b yMin] + [$b yMax]) / 2}]
        set p [expr {83 * $u / 10}]
        set q [expr {108 * $u / 10}]
        switch $side {
            PAD_SOUTH { set r [list [expr {$xm + $p}] [expr {[$b yMax] - 5 * $u}] [expr {$xm + $q}] [$b yMax]] }
            PAD_NORTH { set r [list [expr {$xm + $p}] [$b yMin] [expr {$xm + $q}] [expr {[$b yMin] + 5 * $u}]] }
            PAD_WEST { set r [list [expr {[$b xMax] - 5 * $u}] [expr {$ym + $p}] [$b xMax] [expr {$ym + $q}]] }
            PAD_EAST { set r [list [$b xMin] [expr {$ym + $p}] [expr {[$b xMin] + 5 * $u}] [expr {$ym + $q}]] }
        }
        foreach term [$net getBTerms] {
            set pin [odb::dbBPin_create $term]
            odb::dbBox_create $pin [[$block getTech] findLayer Metal2] {*}$r
            $pin setPlacementStatus FIRM
        }
    }
}
"""
CHIP["gf180mcuD"] = {"padcfg": GF_PADCFG, "pad": "", "bond": "", "open": [_gf("bi_24t")], "opening": {n: (75, 350, 37.5, 35) for n in ("__in_c", "__bi_24t", "__asig_5p0", "__dvdd", "__dvss")}, "site": (0.56, 3.92), "terminals": {_gf("in_c"): "PAD", _gf("bi_24t"): "PAD", _gf("dvdd"): "DVDD", _gf("dvss"): "DVSS"}, "stubs": {_gf("in_c"): ("PU PD", "Y", "PAD", "DVDD DVSS VDD VSS"), _gf("bi_24t"): ("A CS IE OE PD PU SL", "Y", "PAD", "DVDD DVSS VDD VSS"), _gf("asig_5p0"): ("", "", "ASIG5V", "DVDD DVSS VDD VSS"),
                                       _gf("dvdd"): ("", "", "", "DVDD DVSS VSS"), _gf("dvss"): ("", "", "", "DVDD DVSS VDD"), _gf("cor"): ("", "", "", "DVDD DVSS VDD VSS")}, "config": {
    "PAD_LEFS": [_GF + "lef/" + _gf(n) + ".lef" for n in ("in_c", "bi_24t", "asig_5p0", "dvdd", "dvss", "cor", "fill10", "fill5", "fill1", "fillnc")],
    "PAD_GDS": [_GF + "gds/gf180mcu_fd_io.gds"], "PAD_VERILOG_MODELS": ["dir::ip/pads.v"], "PAD_SPICE_MODELS": [_GF + "spice/gf180mcu_fd_io.spice"], "PAD_CDLS": [_GF + "cdl/gf180mcu_fd_io.cdl"],
    "PAD_LIBS": {"*_tt_025C_3v30": [_GF + "lib/gf180mcu_fd_io__tt_025C_3v30.lib"], "*_ss_125C_3v00": [_GF + "lib/gf180mcu_fd_io__ss_125C_2v97.lib"], "*_ff_n40C_3v60": [_GF + "lib/gf180mcu_fd_io__ff_n40C_3v63.lib"]},
    "PAD_SITE_NAME": "GF_IO_Site", "PAD_CORNER_SITE_NAME": "GF_COR_Site", "PAD_FAKE_SITES": {"GF_IO_Site": [0.1, 350], "GF_COR_Site": [355, 355]}, "PAD_CORNER": [_gf("cor")],
    "PAD_FILLERS": [_gf(n) for n in ("fill10", "fill5", "fill1", "fillnc")], "PAD_EDGE_SPACING": 26, "KLAYOUT_SEALRING_SCRIPT": "pdk_dir::libs.tech/klayout/tech/scripts/sealring.py", "PDN_CFG": "dir::ip/pdn_cfg.tcl",
    "PAD_CFG": "dir::ip/pad_cfg.tcl",
    # LibreLane leaves these steps out for this process; the foundry's own scripts fit its calls
    "KLAYOUT_FILLER_SCRIPT": _GD + "filler_generation/fill_all.rb", "KLAYOUT_DENSITY_RUNSET": _GD + "rule_decks/density.drc", "KLAYOUT_DENSITY_DEFINES": _GV, "KLAYOUT_ANTENNA_RUNSET": _GD + "rule_decks/antenna.drc", "KLAYOUT_ANTENNA_DEFINES": _GV},
    # the supply pins of these pads are on Metal2: the grid recipe has to know how to get from there to the ring
    "grid": [("Metal2", "Metal4"), ("Metal2", "Metal5")], "direct": {"CUT": 0.26, "GAP": 0.4, "ENC": 0.15, "APART": 0.6, "SHEET": 0.09}}
# SkyWater's own seal ring generator (Magic) behind the interface that LibreLane calls: the ring fills the outer 6 um of the die
SKY_SEAL = """import argparse, os, subprocess, sys, tempfile
import pya
p = argparse.ArgumentParser()
for a in ("--input", "--output", "--die-width", "--die-height"):
    p.add_argument(a)
a = p.parse_args()
w, h = float(a.die_width), float(a.die_height)
d = tempfile.mkdtemp()
gen = os.path.join(os.environ["PDK_ROOT"], os.environ["PDK"], "libs.tech", "magic", "seal_ring_generator", "sky130_gen_sealring.py")
r = subprocess.run([sys.executable, gen, str(w - 12), str(h - 12), d, "-force"], cwd=d, stdin=subprocess.DEVNULL, capture_output=True, text=True)
g = os.path.join(d, "advSeal_6um_gen.gds")
if not os.path.isfile(g):
    print(r.stdout[-1500:], r.stderr[-1500:])
    sys.exit("the seal ring was not made")
ly = pya.Layout()
ly.read(a.input)
top = ly.top_cell()
s = pya.Layout()
s.read(g)
cell = ly.create_cell("sealring")
cell.copy_tree(s.top_cell())
b = cell.dbbox_per_layer(ly.layer(65, 20)).enlarged(1.45, 1.45)       # by its diffusion: one mask layer reaches far outside
print("seal ring %.2f x %.2f um at %.2f, %.2f for a die of %.0f x %.0f um" % (b.width(), b.height(), b.left, b.bottom, w, h))
if abs(b.width() - w) > 1 or abs(b.height() - h) > 1:
    sys.exit("the seal ring has the wrong size")
top.insert(pya.DCellInstArray(cell.cell_index(), pya.DTrans(pya.DVector(-b.left + (w - b.width()) / 2, -b.bottom + (h - b.height()) / 2))))
ly.write(a.output)
"""
# SkyWater's own metal fill (Magic) behind the same interface: klayout -b -zz -r fill.py -rd input=... -rd output=...
SKY_FILL = """import os, shutil, subprocess, sys, tempfile, glob
import pya
d = tempfile.mkdtemp()
ly, s = pya.Layout(), pya.Layout()
ly.read(input)                                                  # noqa: F821
top = ly.top_cell()
shutil.copyfile(input, os.path.join(d, top.name + ".gds"))      # noqa: F821   (the script loads the cell with the name of the file)
root = os.environ.get("PDK_ROOT") or "/pdk"
env = dict(os.environ, PDK_ROOT=root, PDK="sky130A")
r = subprocess.run(["python3", os.path.join(root, "sky130A", "libs.tech", "magic", "generate_fill.py"), top.name + ".gds", "-dist"], cwd=d, env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True)
g = glob.glob(os.path.join(d, "**", "*fill_pattern.gds*"), recursive=True)
if not g:
    print(r.stdout[-2500:], r.stderr[-1500:])
    raise SystemExit("the metal fill was not made")
s.read(g[0])
# the pattern takes no notice of what is there already: where a layer would cover more than the rules allow (60 %, metal 5 76 %), a
# part of its fill shapes is left out, evenly over the chip
area = pya.Region(top.begin_shapes_rec(ly.layer(235, 4))).merged().area() or top.dbbox().area() / ly.dbu ** 2
for name, m, limit in (("li1", 67, 0.6), ("met1", 68, 0.6), ("met2", 69, 0.6), ("met3", 70, 0.6), ("met4", 71, 0.6), ("met5", 72, 0.76)):
    drawn = pya.Region()
    for i in ly.layer_infos():
        if i.layer == m and i.datatype not in (5, 10, 44):
            drawn += pya.Region(top.begin_shapes_rec(ly.layer(i)))
    drawn, li, n = drawn.merged().area() / area, s.find_layer(m, 99), 0        # Magic writes the fill on datatype 99 of each metal
    if li is None:
        raise SystemExit("the metal fill has no layer " + name)
    fill = pya.Region(s.top_cell().begin_shapes_rec(li)).merged().area() * (s.dbu / ly.dbu) ** 2 / area
    keep = min(1.0, max(0.0, (limit - 0.02 - drawn) / fill)) if fill else 1.0
    if keep < 1:
        for c in s.each_cell():
            left = pya.Shapes()
            for x in c.shapes(li).each():
                n += 1
                if int(n * keep) != int((n - 1) * keep):
                    left.insert(x)
            c.shapes(li).assign(left)
    print("%s: %.1f %% drawn, %.1f %% fill, %.0f %% of the fill kept" % (name, drawn * 100, fill * 100, keep * 100))
cell = ly.create_cell("metal_fill")
cell.copy_tree(s.top_cell())
top.insert(pya.DCellInstArray(cell.cell_index(), pya.DTrans()))
b = cell.dbbox()
if b.empty() or b.width() < top.dbbox().width() / 2:
    print(r.stdout[-2500:], r.stderr[-1500:])
    raise SystemExit("the metal fill is empty")
print("metal fill %.0f x %.0f um at %.1f, %.1f" % (b.width(), b.height(), b.left, b.bottom))
ly.write(output)                                                # noqa: F821
"""
_SK = "pdk_dir::libs.ref/sky130_fd_io/"
_sk = lambda n: "sky130_ef_io__" + n
_SKR = "VCCD VCCHIB VDDIO VDDIO_Q VSWITCH VDDA VSSD VSSA VSSIO VSSIO_Q"
_SKP = {"vccd_lvc_clamped_pad": "VCCD_PAD", "vssd_lvc_clamped_pad": "VSSD_PAD", "vddio_hvc_clamped_pad": "VDDIO_PAD", "vssio_hvc_clamped_pad": "VSSIO_PAD", "vdda_hvc_clamped_pad": "VDDA_PAD", "vssa_hvc_clamped_pad": "VSSA_PAD"}
CHIP["sky130A"] = {"pad": "", "bond": "", "open": [_sk("gpiov2_pad_wrapped")], "opening": dict({"__gpiov2_pad_wrapped": (80, 210.965, 42.5, 146.75), "__analog_pad": (75, 200, 37.5, 135.5)}, **{"__" + n: (75, 197.965, 37.5, 133.5) for n in _SKP}), "site": (0.46, 2.72), "terminals": dict({_sk("gpiov2_pad_wrapped"): "PAD", _sk("analog_pad"): "P_PAD"}, **{_sk(k): v for k, v in _SKP.items()}),
    "stubs": dict({_sk("gpiov2_pad_wrapped"): ("OUT OE_N INP_DIS IB_MODE_SEL SLOW VTRIP_SEL HLD_OVR ANALOG_EN ANALOG_SEL ANALOG_POL ENABLE_VDDIO HLD_H_N ENABLE_H ENABLE_INP_H ENABLE_VDDA_H ENABLE_VSWITCH_H [2:0]DM", "IN IN_H TIE_HI_ESD TIE_LO_ESD", "PAD PAD_A_NOESD_H PAD_A_ESD_0_H PAD_A_ESD_1_H", _SKR),
                   _sk("analog_pad"): ("", "", "P_PAD P_CORE", _SKR), _sk("connect_vcchib_vccd_and_vswitch_vddio_slice_20um"): ("", "", "", _SKR), _sk("corner_pad"): ("", "", "", _SKR)}, **{_sk(k): ("", "", "", _SKR + " " + v) for k, v in _SKP.items()}),
    "config": {
        "PAD_LEFS": [_SK + "lef/sky130_ef_io.lef"], "PAD_GDS": [_SK + "gds/" + n + ".gds" for n in ("sky130_fd_io", "sky130_ef_io", "sky130_ef_io__gpiov2_pad_wrapped", "sky130_ef_io__analog", "sky130_ef_io__connect_vcchib_vccd_and_vswitch_vddio_slice_20um")],
        "PAD_VERILOG_MODELS": ["dir::ip/pads.v"], "EXTRA_VERILOG_MODELS": ["dir::ip/pads.v"], "PAD_CDLS": [_SK + "cdl/sky130_ef_io.cdl"],
        "PAD_LIBS": {"*_tt_025C_1v80": [_SK + "lib/sky130_ef_io__gpiov2_pad_wrapped_tt_tt_025C_1v80_3v30.lib"], "*_ss_100C_1v60": [_SK + "lib/sky130_ef_io__gpiov2_pad_wrapped_ss_ss_100C_1v60_3v00.lib"], "*_ff_n40C_1v95": [_SK + "lib/sky130_ef_io__gpiov2_pad_wrapped_ff_ff_n40C_1v95_5v50.lib"]},
        "PAD_SITE_NAME": "sky130_io_site", "PAD_CORNER_SITE_NAME": "sky130_corner_site", "PAD_FAKE_SITES": {"sky130_io_site": [1, 200], "sky130_corner_site": [200, 204]}, "PAD_CORNER": [_sk("corner_pad")],
        "PAD_FILLERS": [_sk(f"com_bus_slice_{n}um") for n in (20, 10, 5, 1)], "PAD_EDGE_SPACING": 8, "PAD_CFG": "dir::ip/pad_cfg.tcl", "PDN_CFG": "dir::ip/pdn_cfg.tcl", "KLAYOUT_SEALRING_SCRIPT": "dir::ip/sealring.py", "KLAYOUT_FILLER_SCRIPT": "dir::ip/fill.py",
                 "KLAYOUT_DRC_DEFINES": {"beol": "1", "feol": "1", "floating_metal": "0", "seal": "1", "offgrid": "1", "thr": "8"},      # the defaults, and the number of threads under the name this deck reads
                 "KLAYOUT_DENSITY_RUNSET": "pdk_dir::libs.tech/klayout/drc/met_min_ca_density.lydrc", "KLAYOUT_DENSITY_DEFINES": {"top_cell": "chip_top"},
                 # Magic calls a boundary in SkyWater's own supply pad an error and the flow would stop; the pad is copied as it is, and the XOR against KLayout's layout shows any loss
                 "MAGIC_CAPTURE_ERRORS": False,
        # rails that are joined inside the pad cells look open to the power grid check: LVS decides about them
        "ERROR_ON_PDN_VIOLATIONS": False},
    "seal": SKY_SEAL, "fill": SKY_FILL, "skip": ["OpenROAD.IRDropReport"],
    # what the supply pads join inside (the foundry's sky130_ef_io.cdl): "connects P_PAD to VCCD", "connects P_PAD and VDDIO_Q to VDDIO", ...
    "joined": {_sk("vccd_lvc_clamped_pad"): [["VCCD_PAD", "VCCD"]], _sk("vssd_lvc_clamped_pad"): [["VSSD_PAD", "VSSD"]], _sk("vddio_hvc_clamped_pad"): [["VDDIO_PAD", "VDDIO", "VDDIO_Q"]],
               _sk("vssio_hvc_clamped_pad"): [["VSSIO_PAD", "VSSIO", "VSSIO_Q"]], _sk("vdda_hvc_clamped_pad"): [["VDDA_PAD", "VDDA"]], _sk("vssa_hvc_clamped_pad"): [["VSSA_PAD", "VSSA"]]},
    "grid": [("met3", "met4"), ("met3", "met5")],
    # these cells are drawn with their bond pad on top: the ring turns them round
    "padcfg": """set f [open $::env(SCRIPTS_DIR)/openroad/common/pad_cfg.tcl]
set t [read $f]
close $f
set t [string map {{-offset $::env(PAD_EDGE_SPACING)} {-offset $::env(PAD_EDGE_SPACING) -rotation_horizontal R180 -rotation_vertical R180 -rotation_corner R180}} $t]
eval $t
"""}
NAME = r"[A-Za-z_][\w$]*"


def _own(b):
    """the user's own process: {root (a folder on this PC), pdk, scl, pad} or None"""
    o = b.get("own")
    if isinstance(o, dict) and str(o.get("imported") or "").strip():       # a foundry kit brought in with "Add a process"
        import chippdk
        m = chippdk.load(DATA).get(str(o["imported"]).strip())
        if not m:
            raise ValueError(f"there is no imported process '{o['imported']}' on this PC")
        if m.get("missing"):
            raise ValueError("the files of this process have moved: " + str(len(m["missing"])) + " of its folders are not there any more. Add the process again.")
        return {"root": m["root"], "pdk": m["id"], "scl": m["library"], "pad": "", "mounts": {v: k for k, v in m["mounts"].items()}, "flow": m.get("flow") or {}, "skip": m.get("skip") or [], "chip": m.get("chip"), "imported": True, "gds": bool(m.get("gds"))}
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


def _plugin_text():
    """chipdirect.py as text: its steps run inside the flow's Linux, so every build that needs them gets the file"""
    import sys
    for base in (os.path.dirname(os.path.abspath(__file__)), getattr(sys, "_MEIPASS", "")):
        p = os.path.join(base, "chipdirect.py") if base else ""
        if p and os.path.isfile(p):
            with open(p, encoding="utf-8") as f:
                return f.read().replace("\r\n", "\n")
    raise ValueError("chipdirect.py is missing next to chiptools.py: install CircuitPilot again")


def direct_nets(verilog):
    """the pad nets that the generated top level hands straight to the design ("direct" pins)"""
    return list(dict.fromkeys(n + "_PAD" for n in re.findall(r"\.([A-Za-z_]\w*)\(\1_PAD\)", str(verilog or ""))))


ICG = {"sky130A": "sky130_fd_sc_hd__dlclkp_1/GATE/CLK/GCLK", "ihp-sg13g2": "sg13g2_lgcp_1/GATE/CLK/GCLK"}     # the clock gate cell of each process: cell/enable/clock/gated clock


def more_clocks(b):
    """the clocks of a design beside the first: [{port, period, pin}] from b.clocks. pin: the pin inside a chip the clock starts at (after its pad)."""
    out, seen = [], {str(b.get("clock") or "")}
    for c in b.get("clocks") or []:
        if not isinstance(c, dict):
            continue
        port, pin = str(c.get("port") or "").strip(), str(c.get("pin") or "").strip()
        if not re.fullmatch(NAME, port) or port in seen or (pin and not re.fullmatch(NAME + "/" + NAME, pin)):
            raise ValueError("a clock of the design is not a plain port name, or is named twice: " + port)
        seen.add(port)
        out.append({"port": port, "period": max(0.2, min(1e6, float(c.get("period") or 20))), "pin": pin})
    return out[:8]


def clocks_sdc(first, more, chip=False):
    """timing constraints for a design with several clocks that are not related to each other: paths between them are not timed
    (a crossing has to be made safe in the Verilog, with a synchronizer; the clock check looks at that)."""
    if chip:                                         # added to the chip's own constraints, which already hold the first clock as "clk"
        L = ["", "# more clocks, not related to the first"]
        L += [f"create_clock [get_pins {{{c['pin']}}}] -name {c['port']} -period {c['period']:g}" for c in more]
        L += [f"set_clock_uncertainty $::env(CLOCK_UNCERTAINTY_CONSTRAINT) [get_clocks {c['port']}]" for c in more]
        L += ["set_clock_groups -asynchronous " + " ".join("-group {%s}" % n for n in ["clk"] + [c["port"] for c in more]), "set_propagated_clock [all_clocks]", ""]
        return "\n".join(L)
    names = [first] + [c["port"] for c in more]
    L = ["# Timing of a design with several clocks, made by ChipPilot", "current_design $::env(DESIGN_NAME)", "set_units -time ns",
         f"create_clock [get_ports {{{first}}}] -name {first} -period $::env(CLOCK_PERIOD)"]
    L += [f"create_clock [get_ports {{{c['port']}}}] -name {c['port']} -period {c['period']:g}" for c in more]
    L += ["set_clock_groups -asynchronous " + " ".join("-group {%s}" % n for n in names),
          "set clk_ports [get_ports [list " + " ".join(names) + "]]", "set ins {}", "foreach p [all_inputs] { if {[lsearch -exact $clk_ports $p] < 0} { lappend ins $p } }",
          "set io_delay [expr $::env(CLOCK_PERIOD) * $::env(IO_DELAY_CONSTRAINT) / 100]", f"set first [get_clocks {first}]",
          "if {[llength $ins]} { set_input_delay $io_delay -clock $first $ins }", "set_output_delay $io_delay -clock $first [all_outputs]",
          "set_max_fanout $::env(MAX_FANOUT_CONSTRAINT) [current_design]",
          "if { [info exists ::env(MAX_TRANSITION_CONSTRAINT)] } { set_max_transition $::env(MAX_TRANSITION_CONSTRAINT) [current_design] }",
          "if { [info exists ::env(MAX_CAPACITANCE_CONSTRAINT)] } { set_max_capacitance $::env(MAX_CAPACITANCE_CONSTRAINT) [current_design] }",
          'if {[llength $ins]} { set_driving_cell -lib_cell [lindex [split $::env(SYNTH_DRIVING_CELL) "/"] 0] -pin [lindex [split $::env(SYNTH_DRIVING_CELL) "/"] 1] $ins }',
          "set_load [expr $::env(OUTPUT_CAP_LOAD) / 1000.0] [all_outputs]",
          "set_clock_uncertainty $::env(CLOCK_UNCERTAINTY_CONSTRAINT) [all_clocks]", "set_clock_transition $::env(CLOCK_TRANSITION_CONSTRAINT) [all_clocks]",
          "set_timing_derate -early [expr 1 - [expr $::env(TIME_DERATING_CONSTRAINT) / 100.0]]", "set_timing_derate -late [expr 1 + [expr $::env(TIME_DERATING_CONSTRAINT) / 100.0]]",
          "set_propagated_clock [all_clocks]", ""]
    return "\n".join(L)


def _config(b, names):
    own = _own(b)
    pdk = own["pdk"] if own else b.get("pdk") if b.get("pdk") in PDKS else "sky130A"
    cfg = {"DESIGN_NAME": b["top"], "VERILOG_FILES": ["dir::src/" + n for n in names]}
    clock = str(b.get("clock") or "").strip()
    period = max(0.2, min(10000.0, float(b.get("period") or 20)))
    chip = b.get("chip") if isinstance(b.get("chip"), dict) else None
    flow = "Chip" if chip or b.get("flow") == "Chip" else ""
    if chip:                                         # a pad ring made by the page around the design
        if own and own.get("imported") and not own.get("chip"):
            raise ValueError("this process was added without its IO pads: add the IO library to it, or set Build to Core block")
        if pdk not in CHIP and not own or own and not own.get("imported"):
            raise ValueError("a generated pad ring is available on: " + ", ".join(CHIP))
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
        c = own["chip"] if own else CHIP[pdk]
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
            "MAGIC_EXT_UNIQUE": "notopports",       # several supply pads on one net
            "CLOCK_PERIOD": period,
        })
        if c["bond"]:
            cfg.update({"EXTRA_GDS": [f"dir::ip/{c['bond']}.gds"], "EXTRA_LEFS": [f"dir::ip/{c['bond']}.lef"], "IGNORE_DISCONNECTED_MODULES": [c["bond"]]})
        cfg.update(json.loads(json.dumps(c.get("config") or {})))
        if c.get("open"):                            # pads that work in one direction only: their other side is open on purpose
            cfg["IGNORE_DISCONNECTED_MODULES"] = list(c["open"])
        if c.get("terminals"):
            cfg["PAD_PLACE_IO_TERMINALS"] = [f"{k}/{v}" for k, v in c["terminals"].items()]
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
    if not own and pdk in PDK_SET:
        cfg.update(json.loads(json.dumps(PDK_SET[pdk])))
    if own and own.get("flow"):                      # an imported foundry kit: no open rule decks, so the open checks are left out
        cfg.update(own["flow"])
        cfg["meta"] = {"version": 3, "flow": "Classic", "substituting_steps": {q: None for q in own.get("skip") or []}}
        cfg.pop("MAGIC_EXT_UNIQUE", None)
    if own and own.get("chip") and chip:
        cfg["meta"] = {"version": 3, "flow": "Chip", "substituting_steps": {q: None for q in (own.get("skip") or []) + own["chip"]["skip"] if q not in ("Magic.WriteLEF", "Odb.CheckDesignAntennaProperties")}}     # two steps the chip flow does not have
        flow = ""                                    # the open checks of a pad ring are not set up below
    if flow:
        # the checks stay on; the overlap check Magic reports falsely on pad rings is left out (as the PDK's template does)
        # ... and the picture is taken after the seal ring and the fill, so that it shows the finished chip
        cfg["meta"] = {"version": 3, "flow": "Chip", "substituting_steps": {"Checker.IllegalOverlap": None, "KLayout.Render": None, "+KLayout.Filler": "KLayout.Render"}}
        if not b.get("magic_drc"):
            # Magic's rule check takes very long on pad cells (over an hour on a small chip) and is not the foundry's deck:
            # KLayout DRC is. It runs only when asked for.
            cfg["meta"]["substituting_steps"].update({"Magic.DRC": None, "Checker.MagicDRC": None})
    cc = (own["chip"] if own else CHIP[pdk]) if chip else {}
    if chip and cc.get("joined"):
        cfg["CP_JOINED_PINS"] = json.dumps(cc["joined"])
        cfg["meta"]["substituting_steps"]["+Magic.SpiceExtraction"] = "CircuitPilot.JoinPads"
    for q in (cc.get("skip") or []) if chip else []:         # steps that cannot work with these pads
        cfg["meta"]["substituting_steps"][q] = None
    direct = direct_nets(chip.get("verilog")) if chip else []
    if direct:                                       # pads without the series resistor: wide wires straight to the analog blocks
        cfg["CP_DIRECT_NETS"] = direct
        if cc.get("direct"):
            cfg["CP_DIRECT_TECH"] = json.dumps(cc["direct"])
        cfg["meta"]["substituting_steps"]["+OpenROAD.GeneratePDN"] = "CircuitPilot.DirectWires"     # right after the power grid, around it
    if b.get("keep_blocks"):                         # the Verilog modules stay apart in the gates, so that the power can be given per block
        cfg["SYNTH_HIERARCHY_MODE"] = "keep"
    if b.get("clock_gate"):                          # registers with an enable get a gated clock instead of a multiplexer in front of each
        icg = ICG.get(pdk) if not own else None
        if not icg:
            raise ValueError("clock gating is set up for: " + ", ".join(ICG) + ". On another process name the cell in the advanced settings: SYNTH_CLOCKGATE_POSEDGE_ICG")
        cfg["SYNTH_CLOCKGATE_POSEDGE_ICG"] = icg
        cfg["SYNTH_CLOCKGATE_MIN_WIDTH"] = max(1, min(256, int(b.get("clock_gate") if not isinstance(b.get("clock_gate"), bool) else 4)))
    more = more_clocks(b)
    if more:
        if chip:
            cfg["CLOCK_PORT"] = [cfg["CLOCK_PORT"]] + [c["port"] + "_PAD" for c in more] if cfg.get("CLOCK_PORT") else [c["port"] + "_PAD" for c in more]
            cfg["CLOCK_NET"] = ([cfg["CLOCK_NET"]] if cfg.get("CLOCK_NET") else []) + [c["pin"] for c in more]
        else:
            if not clock:
                raise ValueError("name the first clock before adding more clocks")
            cfg["CLOCK_PORT"] = [clock] + [c["port"] for c in more]
            cfg.update({"PNR_SDC_FILE": "dir::cp_clocks.sdc", "SIGNOFF_SDC_FILE": "dir::cp_clocks.sdc", "FALLBACK_SDC": "dir::cp_clocks.sdc"})
    extra = b.get("extra")
    if isinstance(extra, dict):     # advanced: any LibreLane variable (own cells, IO, seal ring script ...)
        for k, v in extra.items():
            if re.fullmatch(r"[A-Z][A-Z0-9_]{1,60}", str(k)) and k not in ("VERILOG_FILES", "DESIGN_NAME"):
                cfg[k] = v
    # analog blocks made by ChipPilot take their supply through ordinary pins (analog pads), not through the chip's power grid
    mine = [n for n, m in (cfg.get("MACROS") or {}).items() if isinstance(m, dict) and any(str(g).startswith("/blocks/") for g in m.get("gds") or [])]
    if mine:
        cfg["IGNORE_DISCONNECTED_MODULES"] = list(dict.fromkeys(list(cfg.get("IGNORE_DISCONNECTED_MODULES") or []) + mine))
        if not chip:                                 # Magic writes a helper cell of the block's device generators beside the design; the picture step stops at two top cells
            cfg["meta"] = dict(cfg.get("meta") or {"version": 3, "flow": "Classic"})
            cfg["meta"]["substituting_steps"] = dict(cfg["meta"].get("substituting_steps") or {}, **{"KLayout.Render": None})
        if chip:                                     # the logic spreads over the space that the blocks leave free
            cfg["meta"]["substituting_steps"]["OpenROAD.GlobalPlacement"] = "CircuitPilot.GlobalPlacement"
            sx, sy = CHIP[pdk]["site"]               # a block starts on a cell row: the placer then accepts wires next to it
            for n in mine:
                for inst in (cfg["MACROS"][n].get("instances") or {}).values():
                    loc = inst.get("location") if isinstance(inst, dict) else None
                    if isinstance(loc, list) and len(loc) == 2 and all(isinstance(v, (int, float)) for v in loc):
                        inst["location"] = [round(round(loc[0] / sx) * sx, 3), round(round(loc[1] / sy) * sy, 3)]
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
    if not _engine(True)["ready"]:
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
            c = own["chip"] if own and own.get("chip") else CHIP[pdk]
            os.makedirs(os.path.join(d, "ip"))
            files_out = {"chip_top.sdc": str(chip.get("sdc") or "") + (clocks_sdc("", more_clocks(b), True) if more_clocks(b) else "")}
            if c.get("grid"):
                files_out["ip/pdn_cfg.tcl"] = "source $::env(SCRIPTS_DIR)/openroad/common/pdn_cfg.tcl\n" + "".join(f'add_pdn_connect -grid stdcell_grid -layers "{a} {z}"\n' for a, z in c["grid"])
            if c.get("fill"):
                files_out["ip/fill.py"] = c["fill"]
            if c.get("seal"):
                files_out["ip/sealring.py"] = c["seal"]
            if c.get("padcfg"):
                files_out["ip/pad_cfg.tcl"] = c["padcfg"]
            if c.get("stubs"):
                files_out["ip/pads.v"] = pad_stubs(c["stubs"])
            if c["bond"]:
                rect = "".join(f"      LAYER {l} ;\n        RECT 0 0 {c['size']}.0 {c['size']}.0 ;\n" for l in c["layers"])
                files_out.update({f"ip/{c['bond']}.lef": BONDPAD_LEF % {"name": c["bond"], "size": f"{c['size']}.0", "pins": rect, "obs": rect.replace("      LAYER", "    LAYER").replace("        RECT", "      RECT")}, "ip/mkbondpad.py": BONDPAD_PY})
            for n, t in files_out.items():
                with open(os.path.join(d, n), "w", encoding="utf-8", newline="\n") as f:
                    f.write(t)
            prelude = c["make"] + " && " if c.get("make") else ""
            if "CircuitPilot." in json.dumps(cfg["meta"]):
                with open(os.path.join(d, "ip", "librelane_plugin_circuitpilot.py"), "w", encoding="utf-8", newline="\n") as g:
                    g.write(_plugin_text())
                prelude += "export PYTHONPATH=/work/ip && "
        if b.get("scan"):
            if chip:
                raise ValueError("the scan chain is made for a core block only: its new pins have no pads in a chip that ChipPilot wraps. Set Build to Core block.")
            cfg["meta"] = dict(cfg.get("meta") or {"version": 3, "flow": "Classic"})
            cfg["meta"]["substituting_steps"] = dict(cfg["meta"].get("substituting_steps") or {}, **{"-OpenROAD.Floorplan": "CircuitPilot.ScanChain"})
            cfg["CP_SCAN_LENGTH"] = max(10, min(100000, int(b.get("scan_length") or 2000)))
            os.makedirs(os.path.join(d, "ip"), exist_ok=True)
            with open(os.path.join(d, "ip", "librelane_plugin_circuitpilot.py"), "w", encoding="utf-8", newline="\n") as g:
                g.write(_plugin_text())
            prelude += "export PYTHONPATH=/work/ip && "
        if more_clocks(b) and not chip:
            with open(os.path.join(d, "cp_clocks.sdc"), "w", encoding="utf-8", newline="\n") as f:
                f.write(clocks_sdc(str(b.get("clock") or ""), more_clocks(b)))
        with open(os.path.join(d, "config.json"), "w", encoding="utf-8") as f:
            json.dump(cfg, f, indent=1)
        to = b.get("to") if b.get("to") in STOP_AT else ""
        full = cfg.get("meta", {}).get("flow") == "Chip"
        _set_meta(jid, id=jid, state="running", top=cfg["DESIGN_NAME"], core=top, chip=bool(chip), full=full, pdk=pdk, own=bool(own), to=to, started=time.time(),
                  scan=bool(b.get("scan")), blocks_kept=bool(b.get("keep_blocks")), clock_gate=bool(b.get("clock_gate")), clocks=[c["port"] for c in more_clocks(b)], name=str(b.get("name") or top)[:80], clock=cfg.get("CLOCK_PORT") or "", period=cfg.get("CLOCK_PERIOD") or 0,
                  pads=sum(len(cfg.get("PAD_" + x) or []) for x in ("SOUTH", "EAST", "NORTH", "WEST")))
        mounts = {"/work": d}
        if own:
            mounts["/userpdk"] = own["root"]
            mounts.update(own.get("mounts") or {})
            flow_args = ["--pdk-root", "/userpdk", "--manual-pdk", "--pdk", pdk] + (["--scl", own["scl"]] if own.get("scl") else []) + (["--pad", own["pad"]] if own.get("pad") else [])
        else:
            flow_args = ["--pdk-root", "/pdk", "--pdk", pdk, "--scl", PDKS[pdk]]
        if folder:
            mounts["/user"] = folder
        if os.path.isdir(BLOCKS) and "/blocks/" in json.dumps(b.get("extra") or {}):
            mounts["/blocks"] = BLOCKS           # analog blocks made by ChipPilot
        flow_args += ["--run-tag", "run", "--overwrite"] + (["--to", STOP_AT[to]] if to else []) + ["config.json"]
        args = _argv("cp-chip-" + jid, mounts, "/work", prelude + "librelane " + " ".join(flow_args))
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


def _drc_cells(jid):
    """in which cells the KLayout rule check found its violations: {cell: count} (a foundry pad cell, or the design itself)"""
    import glob
    out = {}
    for f in glob.glob(os.path.join(_dir(jid), "runs", "run", "*-klayout-drc", "reports", "*.lyrdb"))[:1]:
        if os.path.getsize(f) > 60_000_000:
            break
        pads = None
        for m in re.finditer(r"<item>.*?<category>'?([^<']*)'?</category>\s*<cell>([^<:]*)[^<]*</cell>(.*?)</item>", _read(f, "") or "", re.S):
            cell = m.group(2)
            if m.group(1).startswith("CUP.") and cell == "chip_top":        # the rules of the slots under a bond pad: the pad's own metal, reported in the top cell
                if pads is None:
                    pads = bond_pads(_read(_find(jid, "def"), "") or "", _meta(jid).get("pdk") or "").get("pads") or []
                at = [(float(x), float(y)) for x, y in re.findall(r"(-?[\d.]+),(-?[\d.]+)", m.group(3))]
                if at and any(all(abs(x - p["x"]) <= 36 and abs(y - p["y"]) <= 36 for x, y in at) for p in pads):
                    cell = "gf180mcu_fd_io__bond_pad"
            out[cell] = out.get(cell, 0) + 1
    return out


def bond_pads(text, pdk=""):
    """the bond pads of a finished chip, from its DEF: {"pads": [{inst, x, y}] (centre, µm from the lower left corner), "die": [w, h]}"""
    u = re.search(r"UNITS DISTANCE MICRONS (\d+)", text or "")
    a = re.search(r"DIEAREA \( (-?\d+) (-?\d+) \) \( (-?\d+) (-?\d+) \)", text or "")
    if not u or not a:
        return {}
    k, x0, y0 = int(u.group(1)), int(a.group(1)), int(a.group(2))
    half = lambda cell: (float((re.search(r"_(\d+)x\d+$", cell) or [0, 70])[1]) / 2)
    pads = [{"inst": m.group(1), "x": round((int(m.group(3)) - x0) / k + half(m.group(2)), 3), "y": round((int(m.group(4)) - y0) / k + half(m.group(2)), 3)}
            for m in re.finditer(r"^\s*- IO_BOND_(\S+) (bondpad\w*) .*?(?:FIXED|PLACED) \( (-?\d+) (-?\d+) \)", text, re.M)]
    # processes whose pad cells carry the bond pad themselves: its middle inside the cell (w, h, x, y), turned with the cell
    for m in re.finditer(r"^\s*- (\S+) (\S+) .*?(?:FIXED|PLACED) \( (-?\d+) (-?\d+) \) (F?[NSWE])\b", text, re.M):
        at = next((v for q, v in ((CHIP.get(pdk) or {}).get("opening") or {}).items() if m.group(2).endswith(q)), None)
        if at:
            w, h, x, y = at
            o = m.group(5)
            x, y = {"N": (x, y), "S": (w - x, h - y), "W": (h - y, x), "E": (y, w - x), "FN": (w - x, y), "FS": (x, h - y), "FW": (y, x), "FE": (h - y, w - x)}[o]
            pads.append({"inst": m.group(1), "x": round((int(m.group(3)) - x0) / k + x, 3), "y": round((int(m.group(4)) - y0) / k + y, 3)})
    return {"pads": pads, "die": [(int(a.group(3)) - x0) / k, (int(a.group(4)) - y0) / k]} if pads else {}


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
        out["drc_cells"] = _drc_cells(jid)
        if "def" in files and out.get("full"):
            out["bond"] = bond_pads(_read(_find(jid, "def"), "") or "", m.get("pdk") or "")
        out["skipped"] = sorted(set(re.findall(r"KLayout\.(DRC|Density|Antenna|Filler) may not be supported", _read(os.path.join(d, "runs", "run", "warning.log"), "") or "")))
        out["warnings"] = [l for l in (_read(os.path.join(d, "runs", "run", "warning.log"), "") or "").splitlines() if l.strip()][:40]
        out["direct"] = direct_report(os.path.join(d, "runs", "run"))
    return out


def direct_report(run):
    """the wide wires of the "direct" pads of a build: {pin: {width_um, length_um, ohm}}, or None"""
    try:
        for n in sorted(os.listdir(run)):
            if n.endswith("circuitpilot-directwires"):
                r = json.loads(_read(os.path.join(run, n, "direct.json"), "") or "{}")
                return {re.sub(r"_PAD(?=$|\[)", "", k): v for k, v in r.items()} or None
    except (OSError, ValueError):
        pass
    return None


def irdrop(b):
    """the voltage drop in the supply grid of a build, as a map: {nets: [{net, supply, worst_mv, average_mv, percent, box, nx, ny, grid}]}.
    grid: the worst drop in mV of each square, row by row from the bottom, None where no cell is supplied. From OpenROAD's analysis in the build."""
    jid = str(b.get("id") or "")
    run = os.path.join(_dir(jid), "runs", "run")
    step = next((os.path.join(run, s) for s in reversed(_steps(jid)) if s.endswith("openroad-irdropreport")), "")
    if not step:
        raise ValueError("this build has no voltage-drop analysis" + (": on a full SkyWater chip it is left out, because the tool cannot follow the supply through these pads" if (_meta(jid).get("pdk") == "sky130A" and _meta(jid).get("full")) else " (it comes late in a build: build to the end)"))
    rpt = _read(os.path.join(step, "irdrop.rpt"), "") or ""
    n = max(8, min(96, int(b.get("cells") or 48)))
    out = []
    for name in sorted(x for x in os.listdir(step) if re.fullmatch(r"net-[\w.\[\]]+\.csv", x)):
        net, pts = name[4:-4], []
        with open(os.path.join(step, name), encoding="utf-8", errors="replace") as fh:
            for line in fh:
                w = line.rstrip().split(",")
                try:
                    pts.append((float(w[-3]), float(w[-2]), float(w[-1])))
                except (ValueError, IndexError):
                    continue
        if not pts:
            continue
        m = re.search(r"Net\s*:\s*" + re.escape(net) + r"\b[\s\S]*?Supply voltage\s*:\s*([-\d.eE+]+)", rpt)
        supply = float(m.group(1)) if m else (max(p[2] for p in pts) if max(p[2] for p in pts) > 0.5 else 0.0)
        x0, x1, y0, y1 = min(p[0] for p in pts), max(p[0] for p in pts), min(p[1] for p in pts), max(p[1] for p in pts)
        nx = n
        ny = max(1, min(n, round(n * (y1 - y0) / max(1e-9, x1 - x0)))) if x1 > x0 else 1
        grid, drops = [None] * (nx * ny), []
        for x, y, v in pts:
            dv = abs(supply - v) * 1000
            drops.append(dv)
            k = min(ny - 1, int((y - y0) / max(1e-9, y1 - y0) * ny)) * nx + min(nx - 1, int((x - x0) / max(1e-9, x1 - x0) * nx))
            if grid[k] is None or dv > grid[k]:
                grid[k] = round(dv, 4)
        vdd = max([supply] + [float(v) for v in re.findall(r"Supply voltage\s*:\s*([-\d.eE+]+)", rpt)])
        out.append({"net": net, "supply": supply, "worst_mv": round(max(drops), 4), "average_mv": round(sum(drops) / len(drops), 4), "percent": round(max(drops) / 10 / vdd, 3) if vdd else None,
                    "points": len(pts), "box": [x0, y0, x1, y1], "nx": nx, "ny": ny, "grid": grid})
    if not out:
        raise ValueError("the voltage-drop analysis of this build wrote no values")
    pw = re.search(r"Total power\s*:\s*([-\d.eE+]+)", rpt)
    return {"id": jid, "nets": out, "power_w": float(pw.group(1)) if pw else None, "corner": (re.search(r"Corner\s*:\s*(\S+)", rpt) or [0, ""])[1]}


# ---------- power from the activity of a simulation ----------
POWER_TCL = r"""
foreach l {%(libs)s} { if {[catch {read_liberty $l} e]} { puts "CP_NOTE library [file tail $l]: $e" } }
read_verilog %(nl)s
link_design %(top)s
%(more)s
set how none
if {![catch {read_vcd -scope %(scope)s /sim/cp_power.vcd} e]} { set how vcd } elseif {![catch {read_power_activities -scope %(scope)s -vcd /sim/cp_power.vcd} e2]} { set how vcd } else { puts "CP_NOTE activity: $e" }
puts "CP_HOW $how"
catch { puts "CP_ANNOT_BEGIN"; report_activity_annotation; puts "CP_ANNOT_END" }
puts "CP_TOTAL_BEGIN"; report_power -digits 6; puts "CP_TOTAL_END"
set cells [get_cells -hierarchical *]
foreach c $cells {
  set outs {}; set ins {}
  foreach p [get_pins -of_objects $c] {
    set n [get_nets -quiet -of_objects $p]; if {$n eq ""} continue
    catch { if {[get_property $p direction] eq "output"} { lappend outs [get_full_name $n] } else { lappend ins [get_full_name $n] } }
  }
  catch { puts "CP_CELL\t[get_full_name $c]\t[get_property $c ref_name]\t[join $outs ,]\t[join $ins ,]" }
}
puts "CP_INST_BEGIN"; report_power -instances $cells -digits 6; puts "CP_INST_END"
"""
_power_lock = threading.Lock()
POWER_SKIP = re.compile(r"fill|decap|tap|endcap|antenna|diode|corner|sealring|bondpad", re.I)


def power_block(name):
    """the block a cell or a net belongs to, from its name: the first part of a name with a hierarchy ("u_uart.cnt[3]" -> "u_uart").
    "" for a name the tools made up (_123_, net45, clknet_2_1__leaf_clk)."""
    n = str(name).replace("\\", "").strip()
    if re.match(r"(_\d+_|net\d+|clknet_|clkbuf_|clkload|input\d+|output\d+|rebuffer|split|hold\d+|wire\d+|max_cap|fanout\d+|ANTENNA|FILLER|TAP|PHY_|delaybuf)", n):
        return ""
    parts = [x for x in re.split(r"[/.]", n) if x]
    return parts[0] if len(parts) > 1 else ""


def power_groups(cells, power, descend=True, kept=False):
    """cells: [(name, ref, [output nets], [input nets])], power: {name: (internal, switching, leakage, total)} in W.
    -> [{name, cells, internal, switching, leakage, total}] sorted by total. A cell without a block name of its own takes the
    block of the cells that read its output, then of the cells that drive it (a gate belongs to the logic it feeds)."""
    grp, reads, drives = {}, {}, {}
    for name, ref, outs, ins in cells:
        g = "Clock tree" if re.match(r"\\?(clkbuf_|clkload|delaybuf)", name) else "IO pads" if re.search(r"IOPad|_io__|ef_io|iopad|_pad\b|PAD", ref) and "bond" not in ref.lower() else power_block(name)
        if not g and kept:                           # the blocks were kept apart: a cell without a block name sits in the top module
            g = "Top level" if re.fullmatch(r"\\?_\d+_", name) else "Buffers added by the layout"
        if not g:
            g = next((x for x in (power_block(o) for o in outs) if x), "")
        grp[name] = g
        for o in outs:
            drives[o] = name
        for i in ins:
            reads.setdefault(i, []).append(name)
    for _round in range(12):
        changed = 0
        for name, ref, outs, ins in cells:
            if grp[name]:
                continue
            votes = {}
            for o in outs:
                for r in reads.get(o, []):
                    if grp.get(r) and grp[r] not in ("Clock tree", "IO pads"):
                        votes[grp[r]] = votes.get(grp[r], 0) + 1
            if not votes:
                for i in ins:
                    r = drives.get(i)
                    if r and grp.get(r) and grp[r] not in ("Clock tree", "IO pads"):
                        votes[grp[r]] = votes.get(grp[r], 0) + 1
            if votes:
                grp[name] = max(sorted(votes), key=lambda k: votes[k])
                changed += 1
        if not changed:
            break
    # one block that holds nearly everything (the core inside a chip): look one level deeper
    named = [g for g in grp.values() if g and g not in ("Clock tree", "IO pads")]
    if descend and named:
        big = max(set(named), key=named.count)
        if named.count(big) > 0.9 * len(named):
            sub = []
            for name, ref, outs, ins in cells:
                cut = lambda s: re.sub(r"^\\?" + re.escape(big) + r"[/.]", "", s) if grp.get(name) == big else s
                sub.append((cut(name), ref, [cut(o) for o in outs], [cut(i) for i in ins]))
            inner = power_groups(sub, {cut2: v for cut2, v in ((re.sub(r"^\\?" + re.escape(big) + r"[/.]", "", k), v) for k, v in power.items())}, False)
            if len([g for g in inner if g["name"] not in ("Clock tree", "IO pads", "Other logic")]) > 1:
                return inner
    out = {}
    for name, ref, outs, ins in cells:
        g = grp[name] or "Other logic"
        w = power.get(name) or power.get(name.replace("\\", "")) or (0.0, 0.0, 0.0, 0.0)
        o = out.setdefault(g, {"name": g, "cells": 0, "internal": 0.0, "switching": 0.0, "leakage": 0.0, "total": 0.0})
        o["cells"] += 1
        for k, v in zip(("internal", "switching", "leakage", "total"), w):
            o[k] += v
    return sorted(out.values(), key=lambda g: -g["total"])


def power_parse(text):
    """the answer of the timing tool -> (cells, power per instance, kinds, total, how, notes)"""
    cells, power, kinds, notes, how, total = [], {}, [], [], "none", None
    num = r"([-+]?\d[\d.]*(?:[eE][-+]?\d+)?)"
    part = lambda a, b: (re.search(a + r"\n([\s\S]*?)" + b, text) or [0, ""])[1]
    for line in text.splitlines():
        if line.startswith("CP_CELL\t"):
            w = line.split("\t")
            if len(w) >= 5 and not POWER_SKIP.search(w[2]):
                cells.append((w[1], w[2], [x for x in w[3].split(",") if x], [x for x in w[4].split(",") if x]))
        elif line.startswith("CP_NOTE "):
            notes.append(line[8:].strip()[:200])
        elif line.startswith("CP_HOW "):
            how = line[7:].strip()
    for line in part("CP_INST_BEGIN", "CP_INST_END").splitlines():
        m = re.match(r"\s*" + num + r"\s+" + num + r"\s+" + num + r"\s+" + num + r"\s+(\S.*)$", line)
        if m:
            power[m.group(5).strip()] = tuple(float(m.group(i)) for i in range(1, 5))
    for line in part("CP_TOTAL_BEGIN", "CP_TOTAL_END").splitlines():
        m = re.match(r"\s*([A-Za-z][\w ]*?)\s+" + num + r"\s+" + num + r"\s+" + num + r"\s+" + num, line)
        if m:
            row = {"name": m.group(1).strip(), "internal": float(m.group(2)), "switching": float(m.group(3)), "leakage": float(m.group(4)), "total": float(m.group(5))}
            if row["name"].lower() == "total":
                total = row
            else:
                kinds.append(row)
    ann = part("CP_ANNOT_BEGIN", "CP_ANNOT_END")
    m = re.findall(r"^\s*(vcd|saif|unannotated|input|default|propagated|clock)\s+(\d+)", ann, re.M | re.I)
    seen = {k.lower(): int(v) for k, v in m}
    return cells, power, kinds, total, how, notes, seen


def power(b):
    """the power of a finished build from what its testbench really does: the gates are simulated, every signal is recorded, and the
    timing tool turns the switching into watts, per cell. -> {total, kinds, blocks: [{name, cells, internal, switching, leakage, total, percent}], top, notes}"""
    g = dict(b.get("gates") or {})
    jid = str(g.get("id") or b.get("id") or "")
    m = _meta(jid) if jid and os.path.isdir(_dir(jid)) else {}
    if not m:
        raise ValueError("unknown build")
    nl = _find(jid, "netlist")
    if not nl:
        raise ValueError("this build has no gate netlist yet")
    run = os.path.join(_dir(jid), "runs", "run")
    try:
        res = json.loads(_read(os.path.join(run, "resolved.json")) or "{}")
    except ValueError:
        res = {}
    corner = res.get("DEFAULT_CORNER") or ""
    lib = res.get("LIB") or {}
    libs = list(lib.get(corner) or (next(iter(lib.values())) if lib else []))
    libs += [x for x in (res.get("EXTRA_LIBS") or []) if isinstance(x, str)]
    for mac in (res.get("MACROS") or {}).values():
        for v in ((mac or {}).get("lib") or {}).values():
            libs += [x for x in (v if isinstance(v, list) else [v]) if isinstance(x, str)]
    if not libs:
        raise ValueError("the timing libraries of this build were not found")
    files = dict(b.get("files") or {})
    tb = str(b.get("top") or "").strip()
    if not re.fullmatch(r"[A-Za-z_][\w$]*", tb):
        raise ValueError("name the testbench module")
    user_top = (re.search(r"^\s*module\s+([A-Za-z_]\w*)", str(g.get("wrapper") or ""), re.M) or [0, ""])[1]
    inst = ""
    for text in files.values():
        mm = re.search(r"(?<![\w$])" + re.escape(user_top) + r"\s*(?:#\s*\((?:[^()]|\([^()]*\))*\)\s*)?([A-Za-z_]\w*)\s*\(", re.sub(r"//[^\n]*|/\*[\s\S]*?\*/", "", str(text))) if user_top else None
        if mm and mm.group(1) not in ("module",):
            inst = mm.group(1)
            break
    if not inst:
        raise ValueError("the testbench does not hold " + (user_top or "the design") + ": the power analysis needs a testbench that runs the design")
    files = {n: re.sub(r"\$dump(file|vars|on|off|all|limit|flush)\s*(\([^;]*\))?\s*;", ";", str(t)) for n, t in files.items()}
    files["cp_dump.v"] = "`timescale 1ns/1ps\nmodule cp_dump;\n  initial begin $dumpfile(\"cp_power.vcd\"); $dumpvars(0, %s); end\nendmodule\n" % tb
    if not _power_lock.acquire(blocking=False):
        raise ValueError("a power analysis is already running")
    try:
        s = sim(dict(b, files=files, gates=g, _tops=["cp_dump"], seconds=int(b.get("seconds") or 300)))
        d = os.path.join(DATA, "chip", "sim")
        vcd = os.path.join(d, "cp_power.vcd")
        if not os.path.isfile(vcd) or os.path.getsize(vcd) < 200:
            raise ValueError("the simulation of the gates wrote no activity" + (": " + s["output"][-600:] if s.get("output") else ""))
        if os.path.getsize(vcd) > 4_000_000_000:
            raise ValueError("the recording of this simulation is too large (over 4 GB): use a shorter testbench for the power analysis")
        rel = lambda p: "/work/" + os.path.relpath(p, _dir(jid)).replace(os.sep, "/")
        more = []
        spef = sorted(os.path.join(r_, n_) for r_, _d, ns in os.walk(os.path.join(run, "final", "spef")) for n_ in ns if n_.endswith(".spef"))
        spef = next((x for x in spef if "nom" in os.path.basename(os.path.dirname(x)) or ".nom." in x), spef[0] if spef else "")
        if spef:
            more.append("catch {read_spef %s}" % rel(spef))
        sdc = _find(jid, "sdc")
        if sdc:
            more.append("if {[catch {read_sdc %s} e]} { puts \"CP_NOTE sdc: $e\" }" % rel(sdc))
        with open(os.path.join(d, "power.tcl"), "w", encoding="utf-8", newline="\n") as f:
            f.write(POWER_TCL % {"libs": " ".join(libs), "nl": rel(nl), "top": m.get("top") or "", "more": "\n".join(more), "scope": tb + "/" + inst + "/u"})
        mounts = {"/work": _dir(jid), "/sim": d}
        if b.get("own"):
            own = _own(b)
            if own:
                mounts["/userpdk"] = own["root"]
                mounts.update(own.get("mounts") or {})
        if os.path.isdir(BLOCKS):
            mounts["/blocks"] = BLOCKS
        try:
            subprocess.run(_argv("cp-chip-power", mounts, "/sim", "timeout 1500 sta -no_init -no_splash -exit power.tcl > power.log 2>&1"), capture_output=True, timeout=1600, creationflags=NO_WINDOW, env=dict(_env(), WSL_UTF8="1"))
        except subprocess.TimeoutExpired:
            if _engine()["how"] == "docker":
                _call(["kill", "cp-chip-power"], 10)
            raise ValueError("the power analysis did not finish in time")
        log = _read(os.path.join(d, "power.log"), "") or ""
        cells, pw, kinds, total, how, notes, seen = power_parse(log)
        if not cells or not total:
            raise ValueError("the power analysis gave no result: " + _plain(log)[-600:])
        blocks = power_groups(cells, pw, kept=bool(m.get("blocks_kept")))
        tot = total["total"] or sum(x["total"] for x in blocks) or 1e-30
        for x in blocks:
            x["percent"] = round(100 * x["total"] / tot, 1)
        top = sorted(((v[3], k) for k, v in pw.items()), reverse=True)[:12]
        ref = {c[0]: c[1] for c in cells}
        if how != "vcd":
            notes.insert(0, "the recorded activity could not be read, so every signal counts with the default switching rate")
        if not s.get("ok"):
            notes.append("the testbench did not pass on the gates; the power is of that run all the same")
        notes += [n for n in s.get("notes") or [] if "delay" in n][:1]
        return {"id": jid, "ok": True, "corner": corner, "activity": how, "signals": seen, "total": total, "kinds": kinds, "blocks": blocks, "cells": len(cells),
                "top": [{"name": k, "cell": ref.get(k, ""), "total": w} for w, k in top], "notes": notes, "kept": bool(m.get("blocks_kept")), "sim_ok": bool(s.get("ok")), "seconds": s.get("seconds")}
    finally:
        _power_lock.release()


# ---------- clock domains and the crossings between them ----------
CDC_FF = re.compile(r"\$_(S?DFF|DFFE|SDFFE|SDFFCE|DFFSR|DFFSRE|ALDFF|ALDFFE)[A-Z_0-9]*_$")
_cdc_lock = threading.Lock()


def cdc_check(mod, related=()):
    """mod: the top module of Yosys' JSON after synth -flatten -noabc (flip-flops and simple gates). related: [[clock, clock…]] groups of
    clocks that are made from one source and so need no synchronizer between them.
    -> {clocks: [{name, flops, kind, from}], crossings: [{from, to, signal, bits, status, text}], gated: [...], counts}"""
    cells, bitname = mod.get("cells") or {}, {}
    for n, w in (mod.get("netnames") or {}).items():
        if w.get("hide_name"):
            continue
        for i, bit in enumerate(w.get("bits") or []):
            if isinstance(bit, int) and (bit not in bitname or len(n) < len(bitname[bit][0])):
                bitname[bit] = (n, i if len(w["bits"]) > 1 else None)
    ports = {}
    for n, p in (mod.get("ports") or {}).items():
        if p.get("direction") == "input":
            for i, bit in enumerate(p.get("bits") or []):
                if isinstance(bit, int):
                    ports[bit] = n if len(p["bits"]) == 1 else f"{n}[{i}]"
    driver, ffs = {}, {}
    for name, c in cells.items():
        conn, dirs = c.get("connections") or {}, c.get("port_directions") or {}
        for pin, bits in conn.items():
            if dirs.get(pin) == "output":
                for bit in bits:
                    if isinstance(bit, int):
                        driver[bit] = name
        if CDC_FF.match(c.get("type") or ""):
            ffs[name] = c
    label = lambda bit: ports.get(bit) or (bitname[bit][0] + ("" if bitname[bit][1] is None else f"[{bitname[bit][1]}]") if bit in bitname else f"net {bit}")
    ins = lambda c: [bit for pin, bits in (c.get("connections") or {}).items() if (c.get("port_directions") or {}).get(pin) == "input" for bit in bits if isinstance(bit, int)]

    # the root of each flip-flop's clock: a port, the output of another flip-flop (a divided clock), or a gate with several inputs
    def clock_root(bit, depth=0):
        if bit in ports:
            return ("port", ports[bit], False)
        d = driver.get(bit)
        if d is None or depth > 40:
            return ("none", label(bit), False)
        c = cells[d]
        if d in ffs:
            return ("flop", label(bit), False)
        src = ins(c)
        if len(src) == 1:                            # a buffer or an inverter
            return clock_root(src[0], depth + 1)
        roots = [clock_root(s, depth + 1) for s in src]
        clk = [r for r in roots if r[0] == "port"]
        return (clk[0][0], clk[0][1], True) if len(clk) == 1 else ("logic", label(bit), True)
    domain, kinds, gated, derived = {}, {}, {}, {}
    for name, c in ffs.items():
        cb = (c["connections"].get("C") or [None])[0]
        kind, root, gate = clock_root(cb) if isinstance(cb, int) else ("none", "?", False)
        domain[name] = root
        kinds[root] = kind
        if gate:
            gated[root] = gated.get(root, 0) + 1
        if kind == "flop":                           # which clock makes this divided clock
            d = driver.get(cb)
            seen = 0
            while d is not None and d not in ffs and seen < 40:
                s = ins(cells[d]); d = driver.get(s[0]) if s else None; seen += 1
            if d in ffs:
                derived[root] = d
    group = {}
    for g in related or ():
        for n in g:
            group[str(n)] = str(g[0])
    for root, ff in list(derived.items()):           # a divided clock belongs to the family of the clock it is made from
        src = domain.get(ff)
        if src and src != root:
            group.setdefault(root, group.get(src, src))
            group.setdefault(src, group[root])
    fam = lambda d: group.get(d, d)
    qbit = {}
    for name, c in ffs.items():
        for bit in c["connections"].get("Q") or []:
            if isinstance(bit, int):
                qbit[bit] = name
    reads = {}
    for name, c in cells.items():
        for bit in ins(c):
            reads.setdefault(bit, []).append(name)

    def sources(bit):
        """the flip-flops a signal is made from, and whether gates lie in between"""
        out, logic, todo, seen = set(), False, [(bit, 0)], set()
        while todo:
            x, depth = todo.pop()
            if x in seen or len(seen) > 4000:
                continue
            seen.add(x)
            if x in qbit:
                out.add(qbit[x])
                continue
            d = driver.get(x)
            if d is None:
                continue
            s = ins(cells[d])
            if len(s) > 1 or depth > 0 and len(s) == 1 and not re.match(r"\$_(BUF|NOT)_$", cells[d].get("type") or ""):
                logic = True
            if len(s) > 1:
                logic = True
            todo += [(y, depth + 1) for y in s]
        return out, logic
    found = {}
    for name, c in ffs.items():
        to = domain[name]
        for pin in ("D", "E", "R", "S", "AD"):
            for bit in c["connections"].get(pin) or []:
                if not isinstance(bit, int):
                    continue
                src, logic = sources(bit)
                far = sorted(s for s in src if fam(domain[s]) != fam(to))
                if not far:
                    continue
                # a synchronizer: this flip-flop feeds nothing but the D input of one more flip-flop on the same clock
                q = [b_ for b_ in c["connections"].get("Q") or [] if isinstance(b_, int)]
                rd = [r for b_ in q for r in reads.get(b_, [])]
                second = bool(rd) and all(r in ffs and domain[r] == to and b_ in (cells[r]["connections"].get("D") or []) for b_ in q for r in reads.get(b_, []))
                direct = len(src) == 1 and not logic
                async_pin = pin in ("R", "S") and re.search(r"\$_(DFFSR|DFF_[PN][PN][01]|DFFE_[PN][PN][01])", c.get("type") or "")
                status = "reset" if async_pin else "ok" if direct and second and pin == "D" else "logic" if not direct else "no_sync"
                for s in far:
                    sq = next((b_ for b_ in ffs[s]["connections"].get("Q") or [] if isinstance(b_, int)), None)
                    sig = label(sq) if sq is not None else s
                    base = re.sub(r"\[\d+\]$", "", sig)
                    into = re.sub(r"\[\d+\]$", "", label(q[0])) if q else name
                    k = (domain[s], to, base, status, into if status == "ok" else "")
                    e = found.setdefault(k, {"from": domain[s], "to": to, "signal": base, "bits": set(), "status": status, "into": set()})
                    e["bits"].add(sig)
                    e["into"].add(into)
    TEXT = {"ok": "two flip-flops in a row on the new clock: safe for a single signal that changes slowly",
            "no_sync": "goes straight into the logic of the other clock: add two flip-flops in a row on the new clock (a synchronizer)",
            "logic": "gates lie between the two clocks: a glitch can be caught. Take the signal from a flip-flop, then two flip-flops on the new clock",
            "bus": "several bits cross, each through its own synchronizer: they can arrive in different cycles. Use a Gray code, a handshake or a FIFO with two clocks",
            "reset": "an asynchronous reset or set comes from the other clock: release it through two flip-flops on this clock"}
    out = []
    for e in found.values():
        bits = sorted(e["bits"])
        st = "bus" if e["status"] == "ok" and len(bits) > 1 else e["status"]
        out.append({"from": e["from"], "to": e["to"], "signal": e["signal"], "bits": len(bits), "status": st, "into": sorted(e["into"])[:4], "text": TEXT[st]})
    order = {"logic": 0, "no_sync": 1, "reset": 2, "bus": 3, "ok": 4}
    out.sort(key=lambda e: (order[e["status"]], e["from"], e["to"], e["signal"]))
    count = {}
    for d in domain.values():
        count[d] = count.get(d, 0) + 1
    clocks = [{"name": n, "flops": k, "kind": {"port": "input", "flop": "made by a flip-flop (divided clock)", "logic": "made by gates", "none": "not driven"}[kinds[n]],
               "family": fam(n), "gated": gated.get(n, 0)} for n, k in sorted(count.items(), key=lambda x: -x[1])]
    bad = [e for e in out if e["status"] in ("logic", "no_sync", "reset")]
    return {"clocks": clocks, "crossings": out, "flops": len(ffs), "problems": len(bad), "warnings": len([e for e in out if e["status"] == "bus"]) + sum(1 for c in clocks if c["kind"] == "made by gates" or c["gated"]),
            "safe": len([e for e in out if e["status"] == "ok"])}


def cdc(b):
    """which clock each flip-flop runs on, and every signal that goes from one clock to another, with what is wrong with it"""
    files = b.get("files") or {}
    top = str(b.get("top") or "")
    if not isinstance(files, dict) or not files or not re.fullmatch(NAME, top):
        raise ValueError("no Verilog, or no top module")
    if sum(len(str(x)) for x in files.values()) > MAX_SRC:
        raise ValueError("the Verilog is too large for this tool")
    if not _engine(True)["ready"]:
        raise ValueError("the chip tools are not set up yet: press Set up first")
    if not _cdc_lock.acquire(blocking=False):
        raise ValueError("a clock check is already running")
    try:
        d = os.path.join(DATA, "chip", "cdc")
        shutil.rmtree(d, ignore_errors=True)
        os.makedirs(os.path.join(d, "src"))
        names = []
        for name, text in files.items():
            n = re.sub(r"[^\w.-]", "_", os.path.basename(str(name)))[:60] or "design.v"
            with open(os.path.join(d, "src", n), "w", encoding="utf-8", newline="\n") as f:
                f.write(str(text))
            if n.lower().endswith((".v", ".sv")):
                names.append("src/" + n)
        with open(os.path.join(d, "c.ys"), "w", encoding="utf-8", newline="\n") as f:
            f.write("read_verilog -sv -I src %s\nhierarchy -top %s\nsynth -top %s -flatten -noabc\nopt_clean\nwrite_json c.json\n" % (" ".join(names), top, top))
        try:
            subprocess.run(_argv("cp-chip-cdc", {"/work": d}, "/work", "timeout 240 yosys -q -l c.log -s c.ys > out.txt 2>&1"), capture_output=True, timeout=300, creationflags=NO_WINDOW, env=dict(_env(), WSL_UTF8="1"))
        except subprocess.TimeoutExpired:
            if _engine()["how"] == "docker":
                _call(["kill", "cp-chip-cdc"], 10)
            raise ValueError("the clock check did not finish in time")
        try:
            j = json.loads(_read(os.path.join(d, "c.json")) or "")
            mod = j["modules"][top]
        except (ValueError, KeyError):
            raise ValueError("the Verilog could not be read: " + _plain(_read(os.path.join(d, "out.txt"), "") or "")[-500:])
        r = cdc_check(mod, b.get("related") or ())
        r["top"] = top
        return r
    finally:
        _cdc_lock.release()


def file(b):
    p = _find(str(b.get("id") or ""), str(b.get("kind") or ""))
    if not p or not os.path.isfile(p):
        raise ValueError("this build has no such file")
    if os.path.getsize(p) > MAX_FILE and not b.get("path_only"):
        raise ValueError(f"the file is too large to send ({os.path.getsize(p) // 1_000_000} MB); it is at {p}")
    if b.get("path_only"):
        return {"name": os.path.basename(p), "path": p, "size": os.path.getsize(p)}
    with open(p, "rb") as f:
        return {"name": os.path.basename(p), "path": p, "b64": base64.b64encode(f.read()).decode()}


def cancel(b=None):
    jid = str((b or {}).get("id") or _state["job"] or "")
    if jid and _job_state(jid) == "running":
        _set_meta(jid, state="cancelled", finished=time.time())
        if _engine()["how"] == "wsl":
            _wsl(["-t", DISTRO], 60)              # stops everything in the private instance
        else:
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
            out.append({"id": n, "name": m.get("name") or m.get("top"), "top": m.get("top"), "pdk": m.get("pdk"), "to": m.get("to") or "", "full": bool(m.get("full")),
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


# gate-level simulation: the cell models the PDK ships (Verilog), and what the pad cells do, as far as a testbench can see it
_SC = "/pdk/%s/libs.ref/%s/verilog/"
GATE_MODELS = {"sky130A": {"files": [_SC % ("sky130A", "sky130_fd_sc_hd") + n for n in ("primitives.v", "sky130_fd_sc_hd.v")], "flags": "-DFUNCTIONAL -DUNIT_DELAY=#1", "sdf": False},   # its timing models need a simulator with delayed timing checks
               "gf180mcuD": {"files": [_SC % ("gf180mcuD", "gf180mcu_fd_sc_mcu7t5v0") + n for n in ("primitives.v", "gf180mcu_fd_sc_mcu7t5v0.v")], "flags": "-gspecify", "sdf": False},     # its delays depend on the other inputs, which Icarus Verilog cannot take from a delay file
               "ihp-sg13g2": {"files": [_SC % ("ihp-sg13g2", "sg13g2_stdcell") + "sg13g2_stdcell.v"], "flags": "", "sdf": True}}
PAD_SIM = [(r"sg13g2_IOPadIn$", "assign p2c = pad;"), (r"sg13g2_IOPadOut", "assign pad = c2p;"), (r"sg13g2_IOPadAnalog", "tran (pad, padres);"),
           (r"gf180mcu_fd_io__in_", "assign Y = PAD;"), (r"gf180mcu_fd_io__bi_", "assign PAD = OE ? A : 1'bz; assign Y = PAD;"),
           (r"sky130_ef_io__gpiov2_pad", "assign PAD = (OE_N === 1'b0) ? OUT : 1'bz; assign IN = PAD; assign TIE_HI_ESD = 1'b1; assign TIE_LO_ESD = 1'b0;"), (r"sky130_ef_io__analog_pad", "tran (P_PAD, P_CORE);")]
PAD_CELL = r"(sg13g2_IOPad\w*|sg13g2_Corner|sg13g2_Filler\w*|gf180mcu_fd_io__\w+|sky130_ef_io__\w+|sky130_fd_io__\w+|bondpad\w*)"


def gate_pads(netlist):
    """the pad cells of a gate netlist as small Verilog modules: every pin the netlist uses, and what the pad does"""
    cells, wide = {}, {}
    for m in re.finditer(r"^\s*" + PAD_CELL + r"\s+(\\\S+|[\w$]+)\s*\(([^;]*)\);", netlist, re.M):
        cells.setdefault(m.group(1), set()).update(re.findall(r"\.\s*([\w$]+)\s*\(", m.group(3)))
        for pin, bus in re.findall(r"\.\s*([\w$]+)\s*\(\s*\{([^}]*)\}", m.group(3)):
            wide[(m.group(1), pin)] = max(wide.get((m.group(1), pin), 1), bus.count(",") + 1)
    out = []
    for name, pins in sorted(cells.items()):
        act = next((a for rx, a in PAD_SIM if re.search(rx, name)), "")
        body = [s.strip() + ";" for s in act.split(";") if s.strip() and all(w in pins for w in re.findall(r"\b[A-Za-z_]\w*\b", re.sub(r"\b(assign|tran|\d+'b\w+)\b", " ", s)))]
        out.append(f"module {name} ({', '.join('inout ' + (f"[{wide[(name, p)] - 1}:0] " if (name, p) in wide else "") + p for p in sorted(pins))});\n" + "".join(f"    {l}\n" for l in body) + "endmodule\n")
    return "".join(out)


def sdf_plain(text):
    """a delay file cut down to what Icarus Verilog reads: the delay of every cell from each input to its output.
    Left out: wire delays between cells, delays that depend on another input, and the timing checks."""
    text = re.sub(r"^\s*\(INTERCONNECT [^\n]*\)\s*\n", "", text, flags=re.M)
    text = re.sub(r"^\s*\((?:VOLTAGE|PROCESS|TEMPERATURE) [^\n]*\)\s*\n", "", text, flags=re.M)
    text = re.sub(r"^\s*\(COND\b[^\n]*\n?\s*\(IOPATH[^\n]*\)\)\s*\n", "", text, flags=re.M)
    text = re.sub(r"^ \(CELL\n\s*\(CELLTYPE \"" + PAD_CELL + r"\"\)\n(?:.*\n)*? \)\n", "", text, flags=re.M)      # the pads are simple models here, without delays
    text = re.sub(r"^\s*\(TIMINGCHECK\n(?:.*\n)*?\s*\)\n", "", text, flags=re.M)
    return re.sub(r"^\s*\(CELL\n\s*\(CELLTYPE[^\n]*\n\s*\(INSTANCE[^\n]*\n(?:\s*\(DELAY\n\s*\(ABSOLUTE\n\s*\)\n\s*\)\n)?\s*\)\n", "", text, flags=re.M)      # cells with nothing left


def scan_off(text, top):
    """a gate netlist with its scan chain switched off, for checks that know nothing of it: the scan inputs of the top module
    become wires held at 0. -> (text, [names])"""
    m = re.search(r"^\s*module\s+" + re.escape(top) + r"\s*\(([^;]*)\)\s*;", text, re.M)
    names = sorted(set(re.findall(r"^\s*input\s+(scan_(?:enable|in)_\d+)\s*;", text, re.M))) if m else []
    if not names:
        return text, []
    head = m.group(1)
    for n in names:
        head = re.sub(r"\b" + n + r"\b\s*,?", "", head, count=1)
        text = re.sub(r"^(\s*)input\s+" + n + r"\s*;", r"\1wire " + n + " = 1'b0;", text, count=1, flags=re.M)
    return text[:m.start(1)] + re.sub(r",\s*$", "", head.rstrip()) + text[m.end(1):], names


def gate_files(g, files, d):
    """adds the finished gates of a build to a simulation: -> (files, extra sources, flags, notes). g: {id, wrapper, timing}"""
    jid = str(g.get("id") or "")
    m, p = _meta(jid) if os.path.isdir(_dir(jid)) else {}, ""
    if not m:
        raise ValueError("unknown build")
    p = _find(jid, "netlist")
    if not p or _job_state(jid) == "running":
        raise ValueError("this build has no gate netlist yet")
    lib = GATE_MODELS.get(m.get("pdk") or "")
    if not lib:
        raise ValueError("the cells of this process have no simulation models here")
    top, wrap = str(m.get("top") or ""), str(g.get("wrapper") or "")
    if "cp_dut" not in wrap or len(wrap) > 200_000:
        raise ValueError("the wrapper around the gates is missing")
    text = _read(p, "") or ""
    if len(text) > 60_000_000:
        raise ValueError("the gate netlist is too large to simulate here")
    text, off = scan_off(text, top)
    text, n = re.subn(r"^(\s*module\s+)" + re.escape(top) + r"\b", r"\1cp_dut", text, count=1, flags=re.M)
    if not n:
        raise ValueError("the netlist does not hold the module " + top)
    notes, sdf = [], ""
    if g.get("timing") is not False and lib["sdf"]:
        root = os.path.join(_dir(jid), "runs", "run", "final", "sdf")
        found = sorted(os.path.join(b_, n_) for b_, _d, ns in os.walk(root) for n_ in ns if n_.endswith(".sdf"))
        want = str(g.get("corner") or "")
        sdf = next((f for f in found if want and want in f), "") or next((f for f in found if re.search(r"nom_t", f)), "") or (found[0] if found else "")
    if sdf and os.path.getsize(sdf) < 80_000_000:
        with open(os.path.join(d, "cp.sdf"), "w", encoding="utf-8", newline="\n") as fh:
            fh.write(sdf_plain(_read(sdf, "") or ""))
        wrap = re.sub(r"endmodule\s*$", '    initial $sdf_annotate("cp.sdf", u);\nendmodule\n', wrap.rstrip())
        notes.append("with the cell delays of the layout (" + os.path.basename(sdf) + "); the delays of the wires between cells are left out")
    else:
        sdf = ""
        notes.append("every gate with a unit delay, not the delays of the layout (Icarus Verilog cannot use the delay file of this process)" if not lib["sdf"] else "the gates without the delays of the layout (the build wrote no delay file)")
    notes.append("setup and hold are not checked here: the timing report of the build does that")
    if off:
        notes.append("the scan chain is switched off for this run (" + ", ".join(off) + " held at 0)")
    stub = r"\(\*\s*blackbox\s*\*\)\s*module\s+[A-Za-z_]\w*\b[\s\S]*?\bendmodule"
    boxes = "\n".join(s for n_ in sorted(os.listdir(os.path.join(_dir(jid), "src"))) if n_.endswith((".v", ".sv")) for s in re.findall(stub, _read(os.path.join(_dir(jid), "src", n_), "") or "")) if os.path.isdir(os.path.join(_dir(jid), "src")) else ""
    files = dict(files, **{"cp_gates.v": text, "cp_pads.v": "`timescale 1ns/1ps\n" + gate_pads(text), "cp_wrap.v": "`timescale 1ns/1ps\n" + wrap})
    if boxes:
        files["cp_boxes.v"] = boxes
    return files, lib["files"], lib["flags"] + (" -gspecify" if sdf else ""), notes


EQ_LIB = {"sky130A": "/pdk/sky130A/libs.ref/sky130_fd_sc_hd/lib/sky130_fd_sc_hd__tt_025C_1v80.lib", "gf180mcuD": "/pdk/gf180mcuD/libs.ref/gf180mcu_fd_sc_mcu7t5v0/lib/gf180mcu_fd_sc_mcu7t5v0__tt_025C_3v30.lib",
          "ihp-sg13g2": "/pdk/ihp-sg13g2/libs.ref/sg13g2_stdcell/lib/sg13g2_stdcell_typ_1p20V_25C.lib"}
EQ_SCRIPT = """read_verilog -sv %(gold)s
hierarchy -top %(top)s
proc; memory_map; flatten; %(evert)sasync2sync; splitnets; opt_clean
rename %(top)s gold
design -stash gold
read_liberty -ignore_miss_func %(lib)s
read_verilog -sv %(gate)s
hierarchy -top %(top)s
proc; flatten; %(evert)sasync2sync; opt_clean
rename %(top)s gate
design -stash gate
design -copy-from gold -as gold gold
design -copy-from gate -as gate gate
equiv_make gold gate eq
hierarchy -top eq
equiv_struct
equiv_simple -seq 4
equiv_induct -seq 4
equiv_status
"""
_equiv_lock = threading.Lock()
PAD_PINS = [(r"sg13g2_IOPadIn$", "in", "pad", "p2c"), (r"sg13g2_IOPadOut", "out", "pad", "c2p"), (r"gf180mcu_fd_io__in_", "in", "PAD", "Y"), (r"gf180mcu_fd_io__bi_", "out", "PAD", "A"),
            (r"sky130_ef_io__gpiov2_pad", "", "PAD", ("IN", "OUT"))]            # one cell for both: the Verilog says which, by its output enable


def pad_free(gold, gate):
    """both sides of a full chip without their pads, for the proof: an input pad becomes a plain input, an output pad a plain output,
    the same way in the Verilog and in the gates (the pads keep their instance names). -> (gold, gate, {pad: in | out})"""
    inst = re.compile(r"(?:\(\*[^)]*\*\)\s*)?\b" + PAD_CELL + r"\s+(\\\S+|[\w$]+)\s*\(([^;]*)\)\s*;")
    pins = lambda body: {k: v.strip() for k, v in re.findall(r"\.\s*([\w$]+)\s*\(([^()]*)\)", re.sub(r"`ifdef USE_POWER_PINS[\s\S]*?`endif", "", body))}
    roles, ports = {}, {}
    for m in inst.finditer(gold):
        p = pins(m.group(3))
        for rx, kind, pad, core in PAD_PINS:
            if re.search(rx, m.group(1)):
                if not kind:
                    kind = "in" if re.sub(r"\s", "", p.get("OE_N", "")) == "1'b1" else "out"
                    core = core[0] if kind == "in" else core[1]
                roles[m.group(2)] = (kind, pad, core)

    def swap(m):
        r, p = roles.get(m.group(2)), pins(m.group(3))
        a, b = (p.get(r[1]), p.get(r[2])) if r else ("", "")
        if not a or not b:
            return ""
        ports[re.sub(r"\[.*", "", a).strip()] = "input" if r[0] == "in" else "output"
        return f"assign {b} = {a} ;" if r[0] == "in" else f"assign {a} = {b} ;"
    gold, gate = inst.sub(swap, gold), inst.sub(swap, gate)
    fix = lambda t: re.sub(r"\binout\b((?:\s+wire)?(?:\s*\[[^\]]*\])?\s+)([\w$]+)", lambda m: (ports.get(m.group(2)) or "inout") + m.group(1) + m.group(2), t)
    return fix(gold), fix(gate), {k: v[0] for k, v in roles.items()}



def equiv(b):
    """do the finished gates of a build do the same as its Verilog? A proof with Yosys (no testbench needed). {id} -> {proven, points, unproven, seconds}"""
    jid = str(b.get("id") or "")
    d0 = _dir(jid)
    m = _meta(jid) if os.path.isdir(d0) else {}
    nl = _find(jid, "netlist") if m else ""
    if not nl or _job_state(jid) == "running":
        raise ValueError("this build has no gate netlist yet")
    lib = EQ_LIB.get(m.get("pdk") or "")
    if not lib:
        raise ValueError("this check knows the cells of the open processes only")
    if not _engine(True)["ready"]:
        raise ValueError("the chip tools are not set up yet: press Set up first")
    if not _equiv_lock.acquire(blocking=False):
        raise ValueError("a check is already running")
    try:
        d = os.path.join(DATA, "chip", "equiv")
        shutil.rmtree(d, ignore_errors=True)
        os.makedirs(d)
        top, gold, texts = str(m.get("top") or ""), [], []
        for base, _dirs, names in os.walk(os.path.join(d0, "src")):
            for n in sorted(names):
                if n.lower().endswith((".v", ".sv")):
                    t = _read(os.path.join(base, n), "") or ""
                    gold.append(n)
                    texts.append(t)
        gate = _read(nl, "") or ""
        if len(gate) > 60_000_000 or not gold:
            raise ValueError("the netlist is too large for this check" if gold else "the Verilog of this build is no longer on this PC")
        boxes = sorted(set(re.findall(r"\(\*\s*blackbox\s*\*\)\s*module\s+([A-Za-z_]\w*)", "\n".join(texts))))
        stub = r"\(\*\s*blackbox\s*\*\)\s*module\s+[A-Za-z_]\w*\b[\s\S]*?\bendmodule"
        gate, off = scan_off(gate, top)
        rtl, gate, pads = pad_free("\n".join(texts), gate)
        for n, t in (("gold.v", rtl), ("gate.v", gate), ("boxes.v", "\n".join(s for t_ in texts for s in re.findall(stub, t_))),
                     ("eq.ys", EQ_SCRIPT % {"gold": "gold.v", "gate": "boxes.v gate.v", "top": top, "lib": lib, "evert": "".join(f"expose -evert t:{n}; " for n in boxes)})):       # an own block turned inside out: what it gets is compared, what it gives is the same on both sides
            with open(os.path.join(d, n), "w", encoding="utf-8", newline="\n") as fh:
                fh.write(t)
        limit, t0 = max(30, min(900, int(b.get("seconds") or 300))), time.time()
        try:
            subprocess.run(_argv("cp-chip-equiv", {"/work": d}, "/work", "timeout %d yosys -q -l eq.log eq.ys > out.txt 2>&1; echo \"[exit $?]\" >> out.txt" % limit), capture_output=True, timeout=limit + 60, creationflags=NO_WINDOW, env=dict(_env(), WSL_UTF8="1"))
        except subprocess.TimeoutExpired:
            if _engine()["how"] == "docker":
                _call(["kill", "cp-chip-equiv"], 10)
            raise ValueError("the check did not finish in time")
        except OSError as e:
            raise ValueError(str(e))
        log, out = _plain(_read(os.path.join(d, "eq.log"), "") or ""), _plain(_read(os.path.join(d, "out.txt"), "") or "")
        st = re.search(r"Of those cells (\d+) are proven and (\d+) are unproven", log)
        res = {"id": jid, "top": top, "seconds": round(time.time() - t0, 1), "proven": bool(st and "Equivalence successfully proven" in log), "points": int(st.group(1)) + int(st.group(2)) if st else 0,
               "unproven": sorted(set(a + b.replace(" ", "") for a, b in re.findall(r"Unproven \$equiv [^\n]*?: \\(\S+?)_gold( \[\d+\])?", log)))[:30], "timeout": "[exit 124]" in out, "blocks_not_compared": boxes, "pads": len(pads), "scan_off": off}
        res["no_driver"] = sorted(set(re.findall(r"Setting undriven nets to undef: \\(\S+?)_gold", log)))[:20]      # analog pins, or a signal the Verilog forgot to drive
        if not st:
            res["error"] = ("the check ran out of time" if res["timeout"] else ([l for l in out.splitlines() if "ERROR" in l] or ["the check stopped early"])[0])[:400]
        return res
    finally:
        _equiv_lock.release()


def sim(b):
    files = b.get("files") or {}
    if not isinstance(files, dict) or not files:
        raise ValueError("no Verilog to simulate")
    if sum(len(str(t)) for t in files.values()) > MAX_SRC:
        raise ValueError("the Verilog is too large for this tool")
    tb = str(b.get("top") or "").strip()
    if not re.fullmatch(r"[A-Za-z_][\w$]*", tb):
        raise ValueError("name the testbench module")
    if not _engine(True)["ready"]:
        raise ValueError("the chip tools are not set up yet: press Set up first")
    limit = max(5, min(600 if b.get("gates") else 120, int(b.get("seconds") or (120 if b.get("gates") else 30))))
    if not _sim_lock.acquire(blocking=False):
        raise ValueError("a simulation is already running")
    try:
        d = os.path.join(DATA, "chip", "sim")
        shutil.rmtree(d, ignore_errors=True)
        os.makedirs(os.path.join(d, "src"))
        names, more, flags, notes = [], [], "", []
        if b.get("gates"):
            files, more, flags, notes = gate_files(b["gates"], files, d)
        stub = r"\(\*\s*blackbox\s*\*\)\s*module\s+([A-Za-z_]\w*)\b[\s\S]*?\bendmodule"
        plain = {m for t in files.values() for m in re.findall(r"\bmodule\s+([A-Za-z_]\w*)", re.sub(stub, "", str(t)))}
        files = {n: re.sub(stub, lambda m: "" if m.group(1) in plain else m.group(0), str(t)) for n, t in files.items()}   # an analog block's empty module gives way to a model of it (in the testbench)
        for name, text in files.items():
            n = re.sub(r"[^\w.-]", "_", os.path.basename(str(name)))[:60] or "design.v"
            with open(os.path.join(d, "src", n), "w", encoding="utf-8", newline="\n") as f:
                f.write(str(text))
            if n.lower().endswith((".v", ".sv")):
                names.append("src/" + n)
        t0 = time.time()
        quiet = " | grep -v 'SDF WARNING\\|SDF INFO\\|: warning: \\|: sorry: \\|Timing checks are not supported'" if more else ""
        tb = tb + "".join(" -s " + x for x in (b.get("_tops") or []) if re.fullmatch(r"[A-Za-z_]\w*", x))
        cmd = "iverilog -g2012 %s -Wno-timescale %s -I src -s %s -o sim.vvp %s > c.log 2>&1; rc=$?; if [ $rc = 0 ]; then timeout %d vvp -n sim.vvp > r.log 2>&1; rc=$?; fi; cat c.log r.log 2>/dev/null%s; echo; echo \"[exit $rc]\"" % ("" if more else "-Wall", flags, tb, " ".join(names + more), limit, quiet)
        try:
            r = subprocess.run(_argv("cp-chip-sim", {"/sim": d}, "/sim", cmd), capture_output=True, timeout=limit + 60, creationflags=NO_WINDOW, env=dict(_env(), WSL_UTF8="1"))
            out = ((r.stdout or b"") + (r.stderr or b"")).decode("utf-8", "replace")
        except subprocess.TimeoutExpired:
            if _engine()["how"] == "docker":
                _call(["kill", "cp-chip-sim"], 10)
            raise ValueError("the simulation did not finish in time")
        except OSError as e:
            raise ValueError(str(e))
        out = "\n".join(l for l in out.splitlines() if not l.startswith(("wsl: ", "<3>WSL")))
        out = _plain(out)
        m = re.search(r"\[exit (\d+)\]\s*$", out)
        rc = int(m.group(1)) if m else 1
        out = out[:m.start()].rstrip() if m else out
        res = {"ok": rc == 0, "timeout": rc == 124, "output": out[-20000:], "seconds": round(time.time() - t0, 1), "waves": None}
        if b.get("gates"):
            res.update(gates=True, notes=notes)
        vcds = [n for n in os.listdir(d) if n.lower().endswith(".vcd") and n != "cp_power.vcd"]
        if vcds:
            p = os.path.join(d, vcds[0])
            if os.path.getsize(p) < 30_000_000:
                res["waves"] = read_vcd(_read(p, "") or "")
        return res
    finally:
        _sim_lock.release()


# ---------- analog: SPICE simulation with the process' own device models ----------
# ngspice and the model compiler are not in the LibreLane image. Set-up adds them to the same private Linux:
# ngspice from the Nix package set (the image carries nix), OpenVAF-reloaded as its published program, and the
# IHP transistor models (PSP 103.6, written in Verilog-A) compiled once on this PC.
ANALOG_IMAGE = "circuitpilot-chip-analog:1"
NIXPKGS = "github:NixOS/nixpkgs/b6018f87da91d19d0ab4cf979885689b469cdd41"      # nixos-25.11: ngspice 45
OPENVAF_URL = "https://fides.fe.uni-lj.si/openvaf/download/openvaf-reloaded-20260616-linux_x64.tar.gz"
OPENVAF_SHA = "bd4854a6e5b55f1c64a0b853d90216d1e3961d2f6d3ac572125597d28b867301"
IHP_PDK = "c4b8b4e5e7a05f375cca3815d51b3a37721fbf5c"       # the version LibreLane 3.0.17 uses
IHP_MODELS = "/pdk/ihp-sg13g2/libs.tech/ngspice/models"
ANALOG_SETUP = r"""set -e
A=/opt/analog
N='%(nix)s'
rm -rf $A; mkdir -p $A/osdi $A/ov
if [ ! -d %(models)s ]; then
  echo "Downloading the IHP process files…"
  ciel enable --pdk-root /pdk --pdk-family ihp-sg13g2 %(pdk)s > $A/ciel.log 2>&1 || { tail -5 $A/ciel.log; exit 1; }
fi
p() { nix build --no-link --print-out-paths "$N#$1" 2>>$A/nix.log | grep -v -- '-man$' | head -1; }
echo "Downloading ngspice…"
NG=$(p ngspice)
if [ ! -x "$NG/bin/ngspice" ]; then tail -5 $A/nix.log; echo "ngspice could not be downloaded"; exit 1; fi
G=$(p glibc.out); L=$(p stdenv.cc.cc.lib); B=$(p binutils); Z=$(p zlib.out); S=$(p zstd.out); C=$(p ncurses.out)
echo "Downloading the model compiler (OpenVAF-reloaded)…"
curl -fsSL --retry 3 -o $A/ov.tgz '%(ov)s'
echo "%(sha)s  $A/ov.tgz" | sha256sum -c - > /dev/null
tar xzf $A/ov.tgz -C $A/ov; rm -f $A/ov.tgz
printf '#!/bin/sh\nPATH=%%s/bin:$PATH exec %%s/lib/ld-linux-x86-64.so.2 --library-path %%s/lib:%%s/lib:%%s/lib:%%s/lib:%%s/lib %%s/ov/openvaf-r "$@"\n' $B $G $G $L $Z $S $C $A > $A/openvaf
printf '#!/bin/sh\nexec %%s/bin/ngspice "$@"\n' $NG > $A/ngspice
chmod 755 $A/openvaf $A/ngspice
echo "Compiling the IHP transistor models (about a minute)…"
cd /pdk/ihp-sg13g2/libs.tech/verilog-a
for m in psp103/psp103 psp103/psp103_nqs r3_cmc/r3_cmc mosvar/mosvar; do
  $A/openvaf -D__NGSPICE__ -o $A/osdi/${m##*/}.osdi $m.va >> $A/ov.log 2>&1 || { tail -5 $A/ov.log; exit 1; }
done
printf 'set ngbehavior=hsa\nset noinit\nosdi %%s/osdi/psp103.osdi\nosdi %%s/osdi/psp103_nqs.osdi\nosdi %%s/osdi/r3_cmc.osdi\nosdi %%s/osdi/mosvar.osdi\n' $A $A $A $A > $A/spiceinit
$A/ngspice -v | grep -m1 -i "ngspice-"
echo ok > $A/ready
"""


def _stream(args, timeout=3600):
    """run a command, its output into the set-up log; returns its exit code"""
    p = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, creationflags=NO_WINDOW, env=dict(_env(), WSL_UTF8="1"))
    end = time.time() + timeout
    for raw in p.stdout:
        line = raw.decode("utf-8", "replace")
        if not line.startswith(("wsl: ", "<3>WSL")) and "repl-flake" not in line:
            _log(line)
        if time.time() > end:
            p.kill()
            break
    return p.wait()


def _analog_setup():
    try:
        e = _engine(True)
        if not e["ready"]:
            raise RuntimeError("set up the chip tools first")
        script = ANALOG_SETUP % {"nix": NIXPKGS, "models": IHP_MODELS, "pdk": IHP_PDK, "ov": OPENVAF_URL, "sha": OPENVAF_SHA}
        _log("Adding the analog tools: ngspice and the IHP device models (about 450 MB, once)…\n")
        if e["how"] == "wsl":
            try:
                os.remove(os.path.join(WSL_DIR, "analog.json"))
            except OSError:
                pass
            if _stream(_wsl_argv("mkdir -p /pdk; " + script)) != 0:
                raise RuntimeError("the analog tools could not be added (see the log); check the internet connection and try again")
            with open(os.path.join(WSL_DIR, "analog.json"), "w", encoding="utf-8") as f:
                json.dump({"nixpkgs": NIXPKGS, "openvaf": OPENVAF_URL, "t": int(time.time())}, f)
        else:
            name = "cp-chip-analog-setup"
            _call(["rm", "-f", name], 30)
            rc = _stream([_docker(), "run", "--name", name, "-v", PDK_VOLUME + ":/pdk", IMAGE, "sh", "-c", script])
            if rc == 0:
                rc = _call(["commit", name, ANALOG_IMAGE], 900)[0]
            _call(["rm", "-f", name], 60)
            if rc != 0:
                raise RuntimeError("the analog tools could not be added (see the log); check the internet connection and try again")
        _log("The analog tools are ready.\n")
    except Exception as e:
        _state["error"] = str(e)
        _log(f"\n{e}\n")
    finally:
        _state["setting_up"] = False
        _state["progress"] = 0
        _cache["t"] = 0


def analog_setup():
    with _lock:
        if not _state["setting_up"]:
            _state.update(setting_up=True, error="", log="", progress=0)
            threading.Thread(target=_analog_setup, daemon=True).start()
    return status()


A_COND = {"vdd": 1.5, "vref": 0.6, "vcm": None, "ibias_ua": 0.5, "corner": "tt", "temp": 27, "f1": 0.5, "f2": 150, "fmid": 10,
          "fmains": 50, "offset_mv": 300, "hum_mv": 100, "ecg_mv": 1, "mismatch_pct": 0.03}
A_TESTS = ("op", "ac", "noise", "cmrr", "psrr", "tran")
A_TEST_NAMES = {"op": "Supply current and power", "ac": "Gain and bandwidth", "noise": "Input noise", "cmrr": "Common-mode rejection",
                "psrr": "Supply rejection", "tran": "ECG signal with mains hum and electrode offset"}
# key: (label, unit, digits, test)
A_MEASURES = {
    "idd_ua": ("Supply current", "µA", 2, "op"), "power_uw": ("Power", "µW", 2, "op"), "vout_dc": ("Output DC level", "V", 3, "op"),
    "gain_db": ("Gain (mid-band)", "dB", 2, "ac"), "f_hp": ("High-pass corner", "Hz", 3, "ac"), "f_lp": ("Low-pass corner", "Hz", 1, "ac"),
    "noise_uv": ("Input noise in the band", "µVrms", 2, "noise"), "nef": ("Noise efficiency factor", "", 2, "noise"),
    "cmrr_db": ("CMRR at the mains frequency", "dB", 1, "cmrr"), "psrr_db": ("PSRR at the mains frequency", "dB", 1, "psrr"),
    "ecg_gain_db": ("Gain on the ECG signal, with offset", "dB", 2, "tran"), "ecg_out_mvpp": ("Output swing on the ECG signal", "mVpp", 1, "tran"),
    "ecg_out_avg": ("Output average during the ECG signal", "V", 3, "tran")}
A_TARGETS = {"gain_db": {"min": 38, "max": 42}, "f_hp": {"max": 0.5}, "f_lp": {"min": 100, "max": 250}, "noise_uv": {"max": 1.5},
             "cmrr_db": {"min": 80}, "psrr_db": {"min": 70}, "idd_ua": {"max": 10}, "ecg_gain_db": {"min": 38, "max": 42}}
A_PORTS = {"inp": "inp", "in+": "inp", "vinp": "inp", "vip": "inp", "inn": "inn", "in-": "inn", "vinn": "inn", "vin": "inn", "in": "in",
           "out": "out", "vout": "out", "outp": "outp", "voutp": "outp", "outn": "outn", "voutn": "outn", "vdd": "vdd", "avdd": "vdd",
           "vss": "vss", "avss": "vss", "gnd": "vss", "vref": "vref", "vcm": "vref", "ibias": "ibias"}
ECG_BEAT = ((0, 0), (0.10, 0), (0.14, 0.12), (0.18, 0.15), (0.22, 0.12), (0.26, 0), (0.30, 0), (0.315, -0.1), (0.34, 1.0), (0.365, -0.25),
            (0.385, 0), (0.46, 0), (0.52, 0.2), (0.58, 0.3), (0.64, 0.2), (0.70, 0), (0.8333, 0))      # one beat at 72 per minute, R wave = 1
ECG_PP = 1.25
MAX_NETLIST = 400_000
_analog_lock = threading.Lock()


def spice_lines(text):
    """netlist lines with continuation lines (+) joined and comments removed, lower case"""
    out = []
    for raw in str(text or "").replace("\r", "").split("\n"):
        l = raw.split("$ ")[0].split(";")[0].rstrip()
        if not l.strip() or l.lstrip().startswith("*"):
            continue
        if l.lstrip().startswith("+") and out:
            out[-1] += " " + l.lstrip()[1:].strip()
        else:
            out.append(l.strip())
    return [l.lower() for l in out]


def spice_subckts(text):
    """{name: [ports]} in file order"""
    res = {}
    for l in spice_lines(text):
        if l.startswith(".subckt"):
            w = l.split()
            if len(w) > 1:
                res[w[1]] = [x for x in w[2:] if "=" not in x and x != "params:"]
    return res


def spice_params(text):
    """{name: value text} of the top-level .param lines (outside sub-circuits), in file order"""
    res, depth = {}, 0
    for l in spice_lines(text):
        if l.startswith(".subckt"):
            depth += 1
        elif l.startswith(".ends"):
            depth = max(0, depth - 1)
        elif l.startswith(".param") and depth == 0:
            for k, v in re.findall(r"([a-z_]\w*)\s*=\s*('[^']*'|\{[^}]*\}|\S+)", l[6:]):
                res[k] = v
    return res


def spice_set_param(text, name, value):
    """the netlist with the first `name=…` of a .param line set to value"""
    done = [False]
    def line(m):
        def one(k):
            if done[0]:
                return k.group(0)
            done[0] = True
            return k.group(1) + str(value)
        return re.sub(r"(?i)(\b%s\s*=\s*)('[^']*'|\{[^}]*\}|[^\s]+)" % re.escape(name), one, m.group(0), count=1)
    return re.sub(r"(?im)^[ \t]*\.param\b.*(?:\n[ \t]*\+.*)*", lambda m: line(m) if not done[0] else m.group(0), str(text))


def _spice_num(v):
    """'2.5u', '40p', '1e-6', '20meg' -> a number, None when it is not one"""
    m = re.fullmatch(r"\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)\s*(meg|mil|[tgkmunpfa])?[a-z]*\s*", str(v).lower())
    if not m:
        return None
    return float(m.group(1)) * {"t": 1e12, "g": 1e9, "meg": 1e6, "k": 1e3, "m": 1e-3, "mil": 25.4e-6, "u": 1e-6, "n": 1e-9, "p": 1e-12, "f": 1e-15, "a": 1e-18, None: 1}[m.group(2)]


def analog_check(netlist, top="", free=False):
    """what stops a simulation: {top, ports, map {port: role}, problems [..]}. free: any pin names (own tests only)"""
    problems = []
    lines = spice_lines(netlist)
    for l in lines:
        w = l.split()[0]
        if w in (".control", ".endc"):
            problems.append("Leave out .control blocks: the tests bring their own.")
        if w in (".include", ".inc", ".lib"):
            problems.append("Leave out .include and .lib lines: the process models are added by the tests.")
        if w in (".tran", ".ac", ".dc", ".noise", ".op", ".end"):
            problems.append(f"Leave out the {w} line: the tests add the analyses.")
    subs = spice_subckts(netlist)
    if not subs:
        return {"top": "", "ports": [], "map": {}, "problems": problems + ["The netlist needs a .subckt: the amplifier with its pins (inp inn out vdd vss …)."]}
    top = str(top or "").strip().lower()
    if top not in subs:
        top = list(subs)[-1]
    ports, mp = subs[top], {}
    for p in ports:
        if free:
            mp[p] = A_PORTS.get(p, p)
        elif p not in A_PORTS:
            problems.append(f"Pin '{p}' of {top} is not known to the tests. Use: inp inn (or in), out (or outp outn), vdd, vss, vref, ibias.")
        else:
            mp[p] = A_PORTS[p]
    roles = set(mp.values())
    if free:
        return {"top": top, "ports": ports, "map": mp, "problems": sorted(set(problems))}
    if "vdd" not in roles:
        problems.append("The amplifier needs a vdd pin.")
    if not ({"inp", "inn"} <= roles or "in" in roles):
        problems.append("The amplifier needs the inputs inp and inn (or a single input in).")
    if not ("out" in roles or {"outp", "outn"} <= roles):
        problems.append("The amplifier needs an output: out (or outp and outn).")
    return {"top": top, "ports": ports, "map": mp, "problems": sorted(set(problems))}


def _cond(c, proc=None):
    c = dict(A_COND, **{k: v for k, v in (c or {}).items() if k in A_COND and v not in (None, "")})
    for k in ("vdd", "vref", "ibias_ua", "temp", "f1", "f2", "fmid", "fmains", "offset_mv", "hum_mv", "ecg_mv", "mismatch_pct"):
        c[k] = float(c[k])
    c["vcm"] = c["vref"] if c["vcm"] in (None, "") else float(c["vcm"])
    corners = list((((proc or cproc.IHP).get("sim") or {}).get("corners") or {}))
    if c["corner"] not in corners:
        raise ValueError("the corner is one of " + ", ".join(corners))
    if not (0.5 <= c["vdd"] <= 3.6 and 0 <= c["vref"] <= c["vdd"] and 0 <= c["vcm"] <= c["vdd"]):
        raise ValueError("the supply is 0.5 to 3.6 V, with the reference and the input level inside it")
    if not (0 < c["f1"] < c["f2"] <= 1e11 and c["f1"] < c["fmid"] < c["f2"]):
        raise ValueError("the noise band needs f1 < mid-band frequency < f2")
    if not (-55 <= c["temp"] <= 150 and 0 <= c["ibias_ua"] <= 1000 and abs(c["offset_mv"]) <= 1000 and 0 <= c["hum_mv"] <= 1000 and 0 < c["ecg_mv"] <= 100 and 0 <= c["mismatch_pct"] <= 10):
        raise ValueError("a test condition is out of range")
    return c


def sim_netlist(netlist, proc):
    """the netlist as the models of the process read it: some (SkyWater) take sizes as numbers in micrometres, so 4u becomes 4"""
    if (proc.get("sim") or {}).get("size_unit") != "um":
        return netlist
    out = []
    for l in str(netlist).replace("\r", "").split("\n"):
        w = l.split()
        dev = next((d for x in w[1:] if "=" not in x for d in [cproc.device(proc, x)] if d), None) if w and w[0][0] not in "*.+" else None
        if dev:
            for k in ("w", "l"):
                key = str((dev.get("params") or {}).get(k) or "")
                if key:
                    l = re.sub(r"(?i)(?<![\w])" + re.escape(key) + r"\s*=\s*(?:'([^']*)'|\{([^}]*)\}|(\S+))", lambda m: f"{key}={{({m.group(1) or m.group(2) or m.group(3)})*1e6}}", l)
        out.append(l)
    return "\n".join(out)


def _joined(netlist):
    """continuation lines joined, everything else as it is"""
    return re.sub(r"\n[ \t]*\+", " ", str(netlist).replace("\r", ""))


def _deck_head(title, c, design, proc):
    """the lines every test starts with: the process' models for the corner, the design, the temperature, the solver options"""
    p = proc or cproc.IHP
    return [f"* CircuitPilot analog test: {title}"] + cproc.lib_lines(p, c["corner"]) + [f".include {design}", f".temp {c['temp']:g}", str((p.get("sim") or {}).get("options") or ".options reltol=1e-4")]


def analog_deck(test, chk, c, design="design.sp", proc=None):
    """the ngspice input of one test"""
    mp, roles = chk["map"], set(chk["map"].values())
    res = {"tt": "typ", "ff": "bcs", "ss": "wcs"}.get(c["corner"], "typ")
    ac = {"d": 1 if test in ("ac", "noise", "cmrr", "psrr") else 0, "cm": 0, "dd": 0}
    L = _deck_head(test, c, design, proc) + [f"Vdd vdd 0 dc {c['vdd']:g} ac {ac['dd']}", "Vss vss 0 0"]
    if "vref" in roles:
        L.append(f"Vref vref 0 {c['vref']:g}")
    if "ibias" in roles:
        L.append(f"Ibias ibias 0 {c['ibias_ua']:g}u")
    hum = f" sin({c['vcm']:g} {c['hum_mv'] / 1000:g} {c['fmains']:g})" if test == "tran" else ""
    L.append(f"Vcm cm 0 dc {c['vcm']:g} ac {ac['cm']}{hum}")
    if test == "tran":
        a = c["ecg_mv"] / 1000
        L.append(f"Vos dos 0 {c['offset_mv'] / 1000:g}")
        L.append("Vd d dos dc 0 pwl(" + " ".join(f"{t:g} {v * a:g}" for t, v in ECG_BEAT) + ") r=0")
    else:
        L.append(f"Vd d 0 dc 0 ac {ac['d']}")
    if "in" in roles:
        L.append("Ein in cm d 0 1")
    else:
        L += ["Ep inp cm d 0 0.5", "En inn cm d 0 -0.5"]
    L.append("X1 " + " ".join(mp.get(p, p) for p in chk["ports"]) + " " + chk["top"])
    L.append("Eo out_x 0 outp outn 1" if "outp" in roles else "Eo out_x 0 out 0 1")
    L.append(".control")
    if test == "op":
        L += ["op", "let idd = -i(Vdd)", "let vout_dc = v(out_x)", "print idd vout_dc"]
    elif test == "ac":
        L += [f"ac dec 20 {min(1e-3, c['f1'] / 100):g} {max(1e5, c['f2'] * 100):g}", "let g = vdb(out_x)", f"meas ac gain_db find g at={c['fmid']:g}",
              "let g3 = gain_db - 3", "meas ac f_hp when g=g3 rise=1", "meas ac f_lp when g=g3 fall=1", "wrdata ac.txt g"]
    elif test == "noise":
        L += [f"noise v(out_x) Vd dec 30 {c['f1']:g} {c['f2']:g}", "print inoise_total onoise_total",
              f"noise v(out_x) Vd dec 10 {c['f1'] / 10:g} {c['f2'] * 10:g}", "setplot noise3", "wrdata noise.txt inoise_spectrum"]
    elif test in ("cmrr", "psrr"):
        f = c["fmains"]
        L += [f"ac dec 10 {f / 10:g} {f * 10:g}", f"meas ac adm_db find vdb(out_x) at={f:g}", "alter Vd ac = 0",
              "alter Vcm ac = 1" if test == "cmrr" else "alter Vdd ac = 1", f"ac dec 10 {f / 10:g} {f * 10:g}", f"meas ac aerr_db find vdb(out_x) at={f:g}"]
    elif test == "tran":
        L += ["tran 0.25m 2.5 0 0.25m", "meas tran out_pp pp v(out_x) from=0.2 to=2.5", "meas tran out_avg avg v(out_x) from=0 to=2.5",
              "wrdata tran.txt v(out_x)", "wrdata tranin.txt v(d)-v(dos)"]
    L += [".endc", ".end"]
    return "\n".join(L) + "\n"


_CTL = ("op", "dc", "ac", "tran", "noise", "meas", "measure", "let", "print", "alter", "altermod", "plot", "setplot", "set", "unset", "fourier", "linearize")
_ELEM = "vieghfrclkbxdmqstw"
_CMD = {"shell", "source", "wrdata", "write", "save", "quit", "exit", "echo", "system", "run", "cd", "load", "listing", "edit", "codemodel", "hardcopy", "snload",
        "snsave", "rusage", "setcs", "show", "showmod", "status", "reset", "resume", "stop", "step", "trace", "iplot", "gnuplot", "wrs2p", "remcirc", "sysinfo", "version"}


def own_tests(text):
    """the user's (or the assistant's) own tests: '=== TEST: name ===' ... '=== END ===' blocks -> [{name, key, circuit [..], control [..], plots [..]}], problems [..]
    A test is ngspice text: element lines (sources, loads, X1 ... the block itself) and analysis lines (op, dc, ac, tran,
    noise, meas, let, print, plot). The tool adds the process models, the design and the temperature."""
    tests, problems = [], []
    for m in re.finditer(r"(?im)^[ \t]*=== TEST: *([^\n=]+?) *===[ \t]*\n([\s\S]*?)\n?[ \t]*=== END ===[ \t]*$", str(text or "").replace("\r", "")):
        name = m.group(1).strip()[:60]
        key = re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_")[:30] or "test"
        t = {"name": name, "key": key, "circuit": [], "control": [], "plots": []}
        for l in spice_lines(m.group(2)):
            w = l.split()[0]
            if "<" in l or ">" in l or "`" in l or "|" in l:
                problems.append(f"Test {name}: the characters < > | ` are not allowed (use gt(a,b), lt(a,b) to compare).")
            elif w == "plot":
                t["plots"].append(l[4:].strip())
            elif w in _CTL:
                t["control"].append(l)
            elif w in (".param", ".options", ".option", ".ic", ".nodeset", ".temp", ".global", ".model"):
                t["circuit"].append(l)
            elif w.startswith(".") or w[0] not in _ELEM or w in _CMD or len(l.split()) < 3:
                problems.append(f"Test {name}: the line '{l[:50]}' is not an element or one of: " + ", ".join(_CTL[:10]) + ", plot.")
            else:
                t["circuit"].append(l)
        if not any(l.split()[0] in ("op", "dc", "ac", "tran", "noise") for l in t["control"]):
            problems.append(f"Test {name} has no analysis line (op, dc, ac, tran or noise).")
        if any(x["key"] == key for x in tests):
            problems.append(f"Two tests are named {name}.")
        tests.append(t)
    return tests, sorted(set(problems))


def own_deck(t, c, design="design.sp", proc=None, soft=False):
    L = _deck_head(t["name"], c, design, proc) + ([".options abstol=1e-10" + (" method=gear" if soft else "")] if soft or t.get("include") else []) + [f".include {x}" for x in t.get("include", [])] + t["circuit"] + [".control"] + t["control"]
    for i, p in enumerate(t["plots"]):
        L.append(f"wrdata own_{t['key']}_{i}.txt {p}")
    return "\n".join(L + [".endc", ".end"]) + "\n"


def _xy(path, limit=1500):
    """the first two number columns of a wrdata file, thinned to at most `limit` points"""
    xs, ys = [], []
    for l in (_read(path, "") or "").splitlines():
        w = l.split()
        if len(w) >= 2:
            try:
                x, y = float(w[0]), float(w[1])
            except ValueError:
                continue
            if x == x and y == y and abs(x) != float("inf") and abs(y) != float("inf"):
                xs.append(x)
                ys.append(y)
    if len(xs) > limit:
        k = -(-len(xs) // limit)
        # keep the largest and smallest of every group, so that a narrow peak (the R wave) stays
        nx, ny = [], []
        for i in range(0, len(xs), k):
            seg = ys[i:i + k]
            a, b = seg.index(min(seg)), seg.index(max(seg))
            for j in sorted({a, b}):
                nx.append(xs[i + j])
                ny.append(seg[j])
        xs, ys = nx, ny
    return {"x": xs, "y": ys}


def _values(log):
    """the `name = number` lines ngspice printed"""
    v = {}
    for m in re.finditer(r"(?m)^\s*([a-z_]\w*)\s*=\s*([-+]?\d[\d.]*(?:e[-+]?\d+)?)", log, re.I):
        try:
            v[m.group(1).lower()] = float(m.group(2))
        except ValueError:
            pass
    return v


def analog_rows(vals, targets):
    """the results table: [{key, label, unit, value, min, max, pass}]; pass is None without a target or a value"""
    rows = []
    for k, (label, unit, digits, test) in A_MEASURES.items():
        if k not in vals:
            continue
        t = (targets or {}).get(k) or {}
        lo, hi = t.get("min"), t.get("max")
        lo = None if lo in (None, "") else float(lo)
        hi = None if hi in (None, "") else float(hi)
        v = vals[k]
        ok = None if (lo is None and hi is None) else (v is not None and (lo is None or v >= lo) and (hi is None or v <= hi))
        rows.append({"key": k, "label": label, "unit": unit, "digits": digits, "test": test, "value": v, "min": lo, "max": hi, "pass": ok})
    return rows


def _spice_cmd(runs, limit):
    """runs the decks side by side, a few at a time, one processor each"""
    return "export HOME=/sim OMP_NUM_THREADS=1; printf '%%s\\n' %s | xargs -P %d -I{} sh -c 'timeout %d /opt/analog/ngspice -b {}.sp > {}.log 2>&1; echo \"[exit $?]\" >> {}.log'" % (" ".join(runs), max(1, min(24, (os.cpu_count() or 4) - 3)), limit)


_rtl_lock = threading.Lock()


def rtl(b):
    """the registers, multiplexers and operators of each Verilog module, for its schematic: Yosys' netlist before mapping"""
    files = {re.sub(r"[^\w.-]", "_", str(k)): str(v) for k, v in (b.get("files") or {}).items() if not re.search(r"(?i)(^tb_|_tb\.|^test_|_test\.|^testbench)", str(k))}
    top = str(b.get("top") or "")
    if not files or not re.fullmatch(r"[A-Za-z_]\w*", top) or sum(map(len, files.values())) > 2_000_000:
        raise ValueError("give the Verilog files and the top module")
    if not _engine(True)["ready"]:
        raise ValueError("the chip tools are not set up yet")
    with _rtl_lock:
        d = os.path.join(DATA, "chip", "rtl")
        shutil.rmtree(d, ignore_errors=True)
        os.makedirs(d)
        for n, text in files.items():
            with open(os.path.join(d, n), "w", encoding="utf-8", newline="\n") as f:
                f.write(text)
        with open(os.path.join(d, "s.ys"), "w", encoding="utf-8", newline="\n") as f:
            f.write("\n".join(["read_verilog -sv " + " ".join(sorted(files)), f"hierarchy -check -top {top}", "proc", "opt_expr", "opt_clean", "opt_merge", "opt_reduce", "opt_dff", "memory -nomap", "opt_clean -purge", "write_json out.json"]) + "\n")
        subprocess.run(_argv("cp-chip-rtl", {"/sim": d}, "/sim", "export HOME=/sim; timeout 100 yosys -q -s s.ys > log 2>&1"), capture_output=True, timeout=150, creationflags=NO_WINDOW, env=dict(_env(), WSL_UTF8="1"))
        try:
            with open(os.path.join(d, "out.json"), encoding="utf-8") as f:
                data = json.load(f)
        except (OSError, ValueError):
            log = _plain(_read(os.path.join(d, "log"), "") or "")
            raise ValueError("Yosys could not read the Verilog: " + (next((l.strip() for l in log.splitlines() if "ERROR" in l), "") or log[-300:]))
    keep = {}
    for n, m in data.get("modules", {}).items():
        keep[n] = {"attributes": {"blackbox": 1} if m.get("attributes", {}).get("blackbox") else {}, "ports": m.get("ports", {}),
                   "cells": {k: {x: c.get(x, {}) for x in ("type", "parameters", "port_directions", "connections")} for k, c in m.get("cells", {}).items()},
                   "netnames": {k: {"hide_name": w.get("hide_name", 0), "bits": w["bits"]} for k, w in m.get("netnames", {}).items() if not w.get("hide_name")}}
    return {"modules": keep}


def _digital_pins(netlist):
    """the logic pins of each .subckt from its '* digital: rst in, cmp out' line (the line stands before or inside the block)"""
    subs, out = spice_subckts(netlist), {}
    pins = {}
    for m in re.finditer(r"(?im)^\s*\*\s*digital:(.*)$", netlist):
        for w in re.finditer(r"([A-Za-z_]\w*)\s+(in|out)\b", m.group(1)):
            pins[w.group(1).lower()] = w.group(2).lower()
    for s, ps in subs.items():
        out[s] = {p: pins[p] for p in ps if p in pins}
    return out


def cosim_prepare(dig, own, netlist, c, d):
    """Verilog in the analog tests: a test that uses a module of `dig` ({files: {name: text}}) as an X element gets it as gates.
    Writes logic_<top>.sp into the run folder; returns what was built"""
    files = {re.sub(r"[^\w.-]", "_", str(k)): str(v) for k, v in ((dig or {}).get("files") or {}).items() if not re.search(r"(?i)(^tb_|_tb\.|^test_|_test\.|^testbench)", str(k))}
    if not files or not own:
        return []
    subs = spice_subckts(netlist)
    tops = [m for m in ccosim.modules(files) if m.lower() not in subs]
    use = ccosim.used(own, tops)
    if not use:
        return []
    for n, text in files.items():
        with open(os.path.join(d, n), "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
    done, cmd = [], []
    names = {m.lower(): m for m in tops}
    for t in use:
        with open(os.path.join(d, f"y_{t}.ys"), "w", encoding="utf-8", newline="\n") as f:
            f.write(ccosim.script(sorted(files), names[t], f"y_{t}.json"))
        cmd.append(f"yosys -q -s y_{t}.ys > y_{t}.log 2>&1")
    subprocess.run(_argv("cp-chip-analog", {"/sim": d}, "/sim", "export HOME=/sim; " + "; ".join(cmd), ANALOG_IMAGE), capture_output=True, timeout=300, creationflags=NO_WINDOW, env=dict(_env(), WSL_UTF8="1"))
    for t, keys in use.items():
        try:
            with open(os.path.join(d, f"y_{t}.json"), encoding="utf-8") as f:
                data = json.load(f)
        except (OSError, ValueError):
            log = _plain(_read(os.path.join(d, f"y_{t}.log"), "") or "")
            raise ValueError(f"The Verilog of {names[t]} could not be turned into gates: " + (next((l.strip() for l in log.splitlines() if "ERROR" in l), "") or log[-300:] or "Yosys did not run"))
        r = ccosim.to_spice(data, names[t], c["vdd"], subs, _digital_pins(netlist))
        with open(os.path.join(d, f"logic_{t}.sp"), "w", encoding="utf-8", newline="\n") as f:
            f.write(r.pop("text"))
        for o in own:
            if o["key"] in keys:
                o.setdefault("include", []).append(f"logic_{t}.sp")
        done.append(dict(r, top=names[t]))
    return done


def analog(b):
    netlist = str(b.get("netlist") or "")
    if not netlist.strip():
        raise ValueError("no netlist to simulate")
    if len(netlist) > MAX_NETLIST:
        raise ValueError("the netlist is too large for this tool")
    source = netlist
    if b.get("wires"):
        netlist = with_wires(netlist, b.get("top"))
    own, own_problems = own_tests(b.get("own"))
    tests = [t for t in (b.get("tests") if isinstance(b.get("tests"), list) else A_TESTS) if t in A_TESTS]
    if not tests and not own:
        tests = list(A_TESTS)
    chk = analog_check(netlist, b.get("top"), free=not tests)
    if chk["problems"] or own_problems:
        raise ValueError(" ".join(chk["problems"] + own_problems))
    proc = cproc.get(DATA, b.get("process"))
    c = _cond(b.get("conditions"), proc)
    targets = b.get("targets") if isinstance(b.get("targets"), dict) else A_TARGETS
    e = _engine(True)
    if not e["ready"]:
        raise ValueError("the chip tools are not set up yet: press Set up first")
    if not e["analog"]:
        raise ValueError("the analog tools are not added yet: press Add the analog tools first")
    if not _analog_lock.acquire(blocking=False):
        raise ValueError("an analog simulation is already running")
    try:
        d = os.path.join(DATA, "chip", "analog")
        shutil.rmtree(d, ignore_errors=True)
        os.makedirs(d)
        def put(name, text):
            with open(os.path.join(d, name), "w", encoding="utf-8", newline="\n") as f:
                f.write(text)
        proc = cproc.for_circuit(proc, netlist + str(b.get("own") or ""))
        netlist = sim_netlist(_joined(netlist), proc)
        put("design.sp", netlist.replace("\r", "") + "\n")
        mm = "mismatch" in spice_params(netlist)
        if mm:
            put("design_mm.sp", spice_set_param(netlist.replace("\r", ""), "mismatch", "%g" % (c["mismatch_pct"] / 100)) + "\n")
            put("design_mn.sp", spice_set_param(netlist.replace("\r", ""), "mismatch", "%g" % (-c["mismatch_pct"] / 100)) + "\n")
        for t in tests:
            put(t + ".sp", analog_deck(t, chk, c, "design_mm.sp" if mm and t in ("cmrr", "tran") else "design.sp", proc))
        runs = list(tests)
        logic = cosim_prepare(b.get("digital"), own, netlist, c, d)
        for t in own:
            put("own_" + t["key"] + ".sp", own_deck(t, c, "design.sp", proc))
            runs.append("own_" + t["key"])
        if mm and "cmrr" in tests:         # the other half larger: the worse of the two counts
            put("cmrr_n.sp", analog_deck("cmrr", chk, c, "design_mn.sp", proc))
            runs.append("cmrr_n")
        limit = max(30, min(600, int(b.get("seconds") or 240)))
        put(".spiceinit", "\n".join(["set num_threads=%d" % max(1, min(8, (os.cpu_count() or 4) // max(1, len(runs))))] + [str(l) for l in (proc.get("sim") or {}).get("init") or []]) + "\n")     # many runs side by side fight for the threads: ten times slower with more
        mounts = {"/sim": d}
        md = str((proc.get("sim") or {}).get("models_dir") or "").strip()
        if md:
            if not os.path.isdir(md):
                raise ValueError(f"the model folder of the process {proc['id']} is not on this PC: {md}")
            mounts["/models"] = md
        cmd = _spice_cmd(runs, limit)
        t0 = time.time()
        try:
            subprocess.run(_argv("cp-chip-analog", mounts, "/sim", cmd, ANALOG_IMAGE), capture_output=True, timeout=limit * len(runs) + 60, creationflags=NO_WINDOW, env=dict(_env(), WSL_UTF8="1"))
            # a run that got stuck in time goes once more with a coarser current tolerance and the calmer integration method
            stuck = [t for t in own if "Timestep too small" in (_read(os.path.join(d, "own_" + t["key"] + ".log"), "") or "")]
            for t in stuck:
                put("own_" + t["key"] + ".sp", own_deck(t, c, "design.sp", proc, soft=True))
            if stuck:
                subprocess.run(_argv("cp-chip-analog", mounts, "/sim", _spice_cmd(["own_" + t["key"] for t in stuck], limit), ANALOG_IMAGE), capture_output=True, timeout=limit * len(stuck) + 60, creationflags=NO_WINDOW, env=dict(_env(), WSL_UTF8="1"))
        except subprocess.TimeoutExpired:
            if _engine()["how"] == "docker":
                _call(["kill", "cp-chip-analog"], 10)
            raise ValueError("the simulation did not finish in time")
        except OSError as ex:
            raise ValueError(str(ex))
        vals, logs, warnings, plots, failed = {}, {}, [], {}, []
        for t in tests:
            log = _plain(_read(os.path.join(d, t + ".log"), "") or "")
            keep = [l for l in log.splitlines() if l.strip() and not re.match(r"\s*(Doing analysis|Using SPARSE|Reference value|No\. of Data Rows|Note: Compatibility|Note: Simulation executed|Warning: m=xx)", l)]
            logs[t] = "\n".join(keep)[-6000:]
            m = re.search(r"\[exit (\d+)\]\s*$", log)
            rc = int(m.group(1)) if m else 1
            v = _values(log)
            if rc == 124:
                failed.append(t)
                warnings.append(f"{A_TEST_NAMES[t]}: stopped after {limit} s.")
                continue
            if re.search(r"(?i)simulation interrupted|unable to find definition|no such vector|unknown subckt|could not find a valid modelname|singular matrix|timestep too small|fatal error", log) or rc not in (0, 1):
                why = next((l.strip() for l in keep if re.search(r"(?i)error|unable|unknown|singular|too small|fatal", l)), "it did not run")
                failed.append(t)
                warnings.append(f"{A_TEST_NAMES[t]}: {why[:240]}")
                continue
            if "Transient op started" in log:
                warnings.append(f"{A_TEST_NAMES[t]}: the DC operating point did not converge, so these numbers are not reliable. Add .nodeset lines with the expected voltages (v(x1.node)=…).")
            if t == "op" and "idd" in v:
                vals["idd_ua"] = v["idd"] * 1e6
                vals["power_uw"] = v["idd"] * c["vdd"] * 1e6
                vals["vout_dc"] = v.get("vout_dc")
            elif t == "ac":
                for k in ("gain_db", "f_hp", "f_lp"):
                    if k in v:
                        vals[k] = v[k]
                if "gain_db" not in v:
                    failed.append(t)
                    warnings.append("Gain and bandwidth: no gain could be measured.")
                else:
                    if "f_hp" not in v:
                        warnings.append("No high-pass corner was found above 1 mHz.")
                    if "f_lp" not in v:
                        warnings.append("No low-pass corner was found below the highest frequency.")
                plots["ac"] = dict(_xy(os.path.join(d, "ac.txt")), xlabel="Frequency (Hz)", ylabel="Gain (dB)", logx=True, title="Gain")
            elif t == "noise":
                if "inoise_total" in v:
                    vals["noise_uv"] = v["inoise_total"] * 1e6
                else:
                    failed.append(t)
                    warnings.append("Input noise: the noise could not be measured.")
                p = _xy(os.path.join(d, "noise.txt"))
                p["y"] = [y * 1e9 for y in p["y"]]
                plots["noise"] = dict(p, xlabel="Frequency (Hz)", ylabel="Input noise (nV/√Hz)", logx=True, logy=True, title="Input-referred noise")
            elif t in ("cmrr", "psrr"):
                if "adm_db" in v and "aerr_db" in v:
                    vals[t + "_db"] = v["adm_db"] - v["aerr_db"]
                    if t == "cmrr" and "cmrr_n" in runs:
                        v2 = _values(_plain(_read(os.path.join(d, "cmrr_n.log"), "") or ""))
                        if "adm_db" in v2 and "aerr_db" in v2:
                            vals["cmrr_db"] = min(vals["cmrr_db"], v2["adm_db"] - v2["aerr_db"])
                else:
                    failed.append(t)
                    warnings.append(f"{A_TEST_NAMES[t]}: it could not be measured.")
                if t == "cmrr" and not mm:
                    warnings.append("CMRR: the netlist has no `mismatch` parameter, so both halves are perfectly equal and the number is far better than a real chip.")
            elif t == "tran":
                if "out_pp" in v and v["out_pp"] > 0:
                    vals["ecg_out_mvpp"] = v["out_pp"] * 1e3
                    vals["ecg_gain_db"] = 20 * math.log10(v["out_pp"] / (ECG_PP * c["ecg_mv"] / 1000))
                    vals["ecg_out_avg"] = v.get("out_avg")
                else:
                    failed.append(t)
                    warnings.append("ECG signal: the output could not be measured.")
                po, pi = _xy(os.path.join(d, "tran.txt")), _xy(os.path.join(d, "tranin.txt"))
                plots["tran"] = dict(po, xlabel="Time (s)", ylabel="Output (V)", title="Output with the ECG signal")
                plots["tranin"] = dict(x=pi["x"], y=[y * 1e3 for y in pi["y"]], xlabel="Time (s)", ylabel="Input (mV)", title="ECG signal at the input (without the offset)")
        own_rows = []
        for t in own:
            k = "own_" + t["key"]
            log = _plain(_read(os.path.join(d, k + ".log"), "") or "")
            keep = [l for l in log.splitlines() if l.strip() and not re.match(r"\s*(Doing analysis|Using SPARSE|Reference value|No\. of Data Rows|Note: Compatibility|Note: Simulation executed|Warning: m=xx)", l)]
            logs[k] = "\n".join(keep)[-6000:]
            m = re.search(r"\[exit (\d+)\]\s*$", log)
            rc = int(m.group(1)) if m else 1
            if rc == 124 or re.search(r"(?i)simulation interrupted|unable to find definition|unknown subckt|could not find a valid modelname|singular matrix|timestep too small|fatal error|no such vector", log) or rc not in (0, 1):
                why = "stopped after %d s" % limit if rc == 124 else next((l.strip() for l in keep if re.search(r"(?i)error|unable|unknown|singular|too small|fatal|no such", l)), "it did not run")
                failed.append(k)
                warnings.append(f"{t['name']}: {why[:240]}")
                continue
            if "Transient op started" in log:
                warnings.append(f"{t['name']}: the DC operating point did not converge, so these numbers are not reliable. Add .nodeset or .ic lines.")
            err = next((l.strip() for l in keep if re.match(r"\s*Error:", l) and "measure" not in l), "")
            if err:                             # a let or print that could not be worked out
                warnings.append(f"{t['name']}: {err[:200]}")
            for name, v in _values(log).items():
                if name in ("temp", "tnom") or not math.isfinite(v):
                    continue
                vals[name] = v
                own_rows.append((name, t["name"], k))
            for l in keep:                      # a measurement that found nothing
                mm_ = re.match(r"\s*meas(?:ure)?\s+\w+\s+(\w+)\b.*failed", l, re.I)
                if mm_ and mm_.group(1).lower() in (targets or {}):
                    warnings.append(f"{t['name']}: {mm_.group(1)} could not be measured.")
            for i, p in enumerate(t["plots"]):
                xy = _xy(os.path.join(d, f"own_{t['key']}_{i}.txt"))
                if len(xy["x"]) > 1:
                    logx = xy["x"][0] > 0 and xy["x"][-1] / xy["x"][0] > 500
                    plots[f"{k}_{i}"] = dict(xy, xlabel="Frequency (Hz)" if logx else "", ylabel=p[:40], logx=logx, title=f"{t['name']}: {p[:40]}")
        # noise efficiency factor: the input noise against a single bipolar transistor using the same current
        if vals.get("noise_uv") and vals.get("idd_ua") and vals.get("f_lp"):
            kt, ut = 1.380649e-23 * (c["temp"] + 273.15), 1.380649e-23 * (c["temp"] + 273.15) / 1.602176634e-19
            bw = min(vals["f_lp"], c["f2"])
            vals["nef"] = vals["noise_uv"] * 1e-6 * math.sqrt(2 * vals["idd_ua"] * 1e-6 / (math.pi * ut * 4 * kt * bw))
        vals = {k: v for k, v in vals.items() if isinstance(v, (int, float)) and math.isfinite(v)}
        rows = analog_rows(vals, targets)
        for name, tname, k in own_rows:          # measures of the own tests: the name they were printed with
            if name in A_MEASURES or any(r["key"] == name for r in rows):
                continue
            tg = (targets or {}).get(name) or {}
            lo, hi = (None if tg.get(x) in (None, "") else float(tg[x]) for x in ("min", "max"))
            v = vals[name]
            rows.append({"key": name, "label": name, "unit": "", "digits": 4, "test": k, "group": tname, "value": v, "min": lo, "max": hi,
                         "pass": None if lo is None and hi is None else (lo is None or v >= lo) and (hi is None or v <= hi)})
        checked = [r for r in rows if r["pass"] is not None]
        missing = [k for k in (targets or {}) if (k in A_MEASURES and A_MEASURES[k][3] in tests and k not in vals) or
                   (k not in A_MEASURES and own and k not in vals and ((targets[k] or {}).get("min") not in (None, "") or (targets[k] or {}).get("max") not in (None, "")))]
        ok_all = bool(checked) and all(r["pass"] for r in checked) and not failed and not missing
        if b.get("wires") and checked:
            keep_check(source, b.get("top"), "wired", {"all_pass": ok_all, "misses": [r["key"] for r in checked if not r["pass"]][:12]})
        return {"ok": not failed, "digital": logic, "rows": rows, "values": vals, "plots": plots, "logs": logs, "warnings": warnings, "failed": failed, "missing": missing,
                "all_pass": ok_all,
                "tests": tests, "own_tests": [t["name"] for t in own], "conditions": c, "process": proc["id"], "top": chk["top"], "seconds": round(time.time() - t0, 1), "mismatch_used": mm, "wires": bool(b.get("wires"))}
    finally:
        _analog_lock.release()


# ---------- analog: automatic sizing ----------
# Changes the sizes named in `tune` ({name: [lowest, highest]}) until every target passes: each round simulates a
# dozen variants of the best sizes so far side by side and keeps the best one.
_tune = {"state": "idle"}


def _tune_values(t, v, c):
    """the measures of one ready-made test, as in analog()"""
    if t == "op":
        return {"idd_ua": v["idd"] * 1e6, "power_uw": v["idd"] * c["vdd"] * 1e6, "vout_dc": v.get("vout_dc")} if "idd" in v else {}
    if t == "ac":
        return {k: v[k] for k in ("gain_db", "f_hp", "f_lp") if k in v}
    if t == "noise":
        return {"noise_uv": v["inoise_total"] * 1e6} if "inoise_total" in v else {}
    if t in ("cmrr", "psrr"):
        return {t + "_db": v["adm_db"] - v["aerr_db"]} if "adm_db" in v and "aerr_db" in v else {}
    return {"ecg_out_mvpp": v["out_pp"] * 1e3, "ecg_gain_db": 20 * math.log10(v["out_pp"] / (ECG_PP * c["ecg_mv"] / 1000)), "ecg_out_avg": v.get("out_avg")} if v.get("out_pp", 0) > 0 else {}


def tune_score(vals, targets, margin=0.02):
    """how far the values are from the targets: 0 = all pass. Each miss counts relative to the target's own size."""
    s = 0.0
    for k, t in (targets or {}).items():
        lo, hi = (None if (t or {}).get(x) in (None, "") else float(t[x]) for x in ("min", "max"))
        if lo is None and hi is None:
            continue
        v = vals.get(k)
        if v is None or not math.isfinite(v):
            s += 4
            continue
        size = max(abs(lo or 0), abs(hi or 0), 1e-30)
        g = margin * (min(size, hi - lo) if lo is not None and hi is not None else size)
        miss = max(0 if lo is None else lo + g - v, 0 if hi is None else v - hi + g)
        if miss > 0:
            s += 0.02 + min(3.0, miss / size)
    return s


def _tune_text(name, x):
    """a size as netlist text: whole numbers for multipliers, a 10 nm grid for lengths"""
    return "%d" % max(1, round(x)) if x >= 0.5 else "%gu" % max(0.13, round(x * 1e6 * 100) / 100)


def _tune_batch(nls, own, tests, targets, c, proc, limit):
    d = os.path.join(DATA, "chip", "analog")
    shutil.rmtree(d, ignore_errors=True)
    os.makedirs(d)
    def put(name, text):
        with open(os.path.join(d, name), "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
    runs = []
    for i, nl in enumerate(nls):
        put(f"d{i}.sp", sim_netlist(_joined(nl), proc) + "\n")
        chk = analog_check(nl, None, free=not tests)
        for t in tests:
            put(f"r{i}_{t}.sp", analog_deck(t, chk, c, f"d{i}.sp", proc))
            runs.append(f"r{i}_{t}")
        for t in own:
            put(f"r{i}_o_{t['key']}.sp", own_deck(dict(t, plots=[]), c, f"d{i}.sp", proc))
            runs.append(f"r{i}_o_{t['key']}")
    put(".spiceinit", "\n".join(["set num_threads=1"] + [str(l) for l in (proc.get("sim") or {}).get("init") or []]) + "\n")     # one thread each: many runs side by side are ten times faster
    mounts = {"/sim": d}
    md = str((proc.get("sim") or {}).get("models_dir") or "").strip()
    if md:
        mounts["/models"] = md
    try:
        subprocess.run(_argv("cp-chip-analog", mounts, "/sim", _spice_cmd(runs, limit), ANALOG_IMAGE), capture_output=True, timeout=limit * len(runs) + 60, creationflags=NO_WINDOW, env=dict(_env(), WSL_UTF8="1"))
    except subprocess.TimeoutExpired:
        if _engine()["how"] == "docker":
            _call(["kill", "cp-chip-analog"], 10)
    out = []
    for i in range(len(nls)):
        vals = {}
        for t in [*tests, *("o_" + t["key"] for t in own)]:
            log = _plain(_read(os.path.join(d, f"r{i}_{t}.log"), "") or "")
            if "Transient op started" in log or not re.search(r"\[exit [01]\]\s*$", log):
                continue
            v = _values(log)
            vals.update(_tune_values(t, v, c) if t in tests else v)
        out.append({k: v for k, v in vals.items() if isinstance(v, (int, float)) and math.isfinite(v)})
    return out


def _tune_run(nl, own, tests, targets, c, proc, tune, rounds, limit, width):
    proc = cproc.for_circuit(proc, nl)
    import random
    rnd, st = random.Random(7), _tune
    try:
        have = spice_params(nl)
        names, lo, hi, x0 = [], [], [], []
        for k, (a, b) in tune.items():
            v = _spice_num(have.get(k.lower(), ""))
            a, b = _spice_num(a), _spice_num(b)
            if v and a and b and 0 < a < b:
                names.append(k); lo.append(math.log(a)); hi.append(math.log(b)); x0.append(min(max(math.log(v), math.log(a)), math.log(b)))
        if not names:
            raise ValueError("none of the sizes to change is a .param of this netlist")
        make = lambda x: {n: _tune_text(n, math.exp(v)) for n, v in zip(names, x)}
        def text(x):
            t = nl
            for n, v in make(x).items():
                t = spice_set_param(t, n, v)
            return t
        pool, seen, sigma = [], set(), 0.35
        t1 = time.time()                                  # the sizes as they are first: this also tells how long one variant may take
        v0 = _tune_batch([text(x0)], own, tests, targets, c, proc, limit)[0]
        limit = max(8, min(limit, int(3 * (time.time() - t1)) + 1))
        pool.append((tune_score(v0, targets), x0, v0))
        seen.add(str(make(x0)))
        cand = []
        st.update(runs=1, score=round(pool[0][0], 4), params=make(x0), values=v0)
        for rd in range(rounds if pool[0][0] else 0):
            tries = 0
            while len(cand) < width and tries < 400:
                tries += 1
                base = rnd.choice(pool[:3])[1] if pool else x0
                x = list(base)
                if len(pool) > 2 and rnd.random() < 0.4:           # mix two good ones
                    o = rnd.choice(pool[:5])[1]
                    x = [p if rnd.random() < 0.5 else q for p, q in zip(x, o)]
                pick = rnd.sample(range(len(x)), rnd.randint(1, max(1, min(len(x), 3 if rd else len(x)))))
                for j in pick:
                    x[j] = min(hi[j], max(lo[j], x[j] + rnd.gauss(0, sigma * rnd.choice((0.4, 1, 2)))))
                key = str(make(x))
                if key not in seen:
                    seen.add(key)
                    cand.append(x)
            vals = _tune_batch([text(x) for x in cand], own, tests, targets, c, proc, limit)
            old = pool[0][0] if pool else 1e9
            pool = sorted(pool + [(tune_score(v, targets), x, v) for x, v in zip(cand, vals)], key=lambda p: p[0])[:8]
            sigma = min(0.8, sigma * 1.15) if pool[0][0] >= old else max(0.12, sigma * 0.85)
            st.update(round=rd + 1, runs=st["runs"] + len(cand), score=round(pool[0][0], 4), params=make(pool[0][1]), values=pool[0][2])
            if pool[0][0] == 0 or st.get("stop"):
                break
            cand = []
        st.update(state="done", ok=pool[0][0] == 0, netlist=text(pool[0][1]))
    except Exception as e:
        st.update(state="failed", error=str(e)[:400])
    finally:
        st["seconds"] = round(time.time() - st["t0"], 1)
        _analog_lock.release()


def analog_tune(b):
    """action start / state / stop. state: {state: running|done|failed, round, rounds, runs, score (0 = all targets pass), params, values, netlist}"""
    act = b.get("action") or "start"
    if act == "state":
        return {k: v for k, v in _tune.items() if k != "t0"}
    if act == "stop":
        _tune["stop"] = True
        return {"ok": True}
    nl = str(b.get("netlist") or "").replace("\r", "")
    if not nl.strip() or len(nl) > MAX_NETLIST:
        raise ValueError("no netlist to size")
    tune = {str(k): v for k, v in (b.get("tune") or {}).items() if re.fullmatch(r"[A-Za-z_]\w*", str(k)) and isinstance(v, (list, tuple)) and len(v) == 2}
    if not tune:
        raise ValueError("name the sizes that may change, each with its lowest and highest value")
    own, problems = own_tests(b.get("own"))
    tests = [t for t in (b.get("tests") or []) if t in A_TESTS]
    # tests with the logic in them take minutes: the sizing uses the others, and the targets those give
    mods = ccosim.modules({str(k): str(v) for k, v in ((b.get("digital") or {}).get("files") or {}).items()})
    slow = {k for ks in ccosim.used(own, [m for m in mods if m.lower() not in spice_subckts(nl)]).values() for k in ks}
    skip = {w for t in own if t["key"] in slow for l in t["control"] for w in re.findall(r"[a-z_]\w*", l.lower())} - {w for t in own if t["key"] not in slow for l in t["control"] for w in re.findall(r"[a-z_]\w*", l.lower())}
    own = [t for t in own if t["key"] not in slow]
    chk = analog_check(nl, b.get("top"), free=not tests)
    if chk["problems"] or problems:
        raise ValueError(" ".join(chk["problems"] + problems))
    if not own and not tests:
        raise ValueError("there is no test to size against")
    targets = {k: v for k, v in (b.get("targets") or {}).items() if k.lower() not in skip}
    if not any((t or {}).get(x) not in (None, "") for t in targets.values() for x in ("min", "max")):
        raise ValueError("there is no target to size for")
    proc = cproc.get(DATA, b.get("process"))
    c = _cond(b.get("conditions"), proc)
    e = _engine(True)
    if not e["ready"] or not e["analog"]:
        raise ValueError("the analog tools are not set up yet")
    if not _analog_lock.acquire(blocking=False):
        raise ValueError("an analog simulation is already running")
    rounds, width = max(1, min(40, int(b.get("rounds") or 12))), max(4, min(24, int(b.get("width") or 12)))
    _tune.clear()
    _tune.update(state="running", round=0, rounds=rounds, runs=0, t0=time.time())
    threading.Thread(target=_tune_run, args=(nl, own, tests, targets, c, proc, tune, rounds, max(10, min(300, int(b.get("seconds") or 60))), width), daemon=True).start()
    return {"ok": True, "state": "running"}


# ---------- analog: the spread of a real process: corners, supply and temperature, and chip-to-chip variation (Monte Carlo) ----------
_spread = {"state": "idle"}
# IHP keeps the variation of the process (one value per chip) and the mismatch between devices in two model sets: this joins them
MC_LIB = r"""import re
B = "/pdk/ihp-sg13g2/libs.tech/ngspice/models/"
out = []
for f, sec in (("cornerMOSlv", "mos_tt_stat"), ("cornerMOShv", "mos_tt_stat"), ("cornerRES", "res_typ_stat"), ("cornerCAP", "cap_typ_stat"), ("cornerHBT", "hbt_typ_stat"), ("cornerDIO", "dio_tt_stat")):
    t = open(B + f + ".lib").read()
    m = re.search(r"(?ims)^\.lib\s+" + sec + r"\s*$(.*?)^\.endl", t)
    if not m:
        continue
    for l in m.group(1).splitlines():
        i = re.match(r"(?i)\s*\.include\s+(\S+)", l)
        if i:
            n = i.group(1).strip("'\"")
            mm = n.replace("_mod.lib", "_mod_mismatch.lib")
            try:
                open(B + mm).close()
                n = mm
            except OSError:
                pass
            l = ".include " + B + n
            if n.endswith("_mod_mismatch.lib"):
                q = B + n.replace("_mod_mismatch.lib", "_mismatch.lib")
                try:
                    open(q).close()
                    out.append(".include " + q)
                except OSError:
                    pass
        out.append(l)
open("mc.lib", "w").write("\n".join(out) + "\n")
"""
SUPPLY = re.compile(r"^(v\S*\s+(?:[a-z]*vdd\w*|vcc\w*|vbat)\s+(?:0|gnd|vss)\s+(?:dc\s+)?)(\d*\.?\d+)(?=\s|$)")


def supply_scaled(tests, k):
    """own tests with their supply voltage changed by the factor k (sources to a net called vdd, avdd, vdd33 …)"""
    return [dict(t, circuit=[SUPPLY.sub(lambda m: m.group(1) + "%g" % (float(m.group(2)) * k), l) for l in t["circuit"]]) for t in tests]


def spread_points(kind, c, corners, n=50, temps=(-20, 85), supply=0.1):
    """the runs: [{corner, temp, supply (factor), seed}]"""
    if kind == "mc":
        return [{"corner": c["corner"], "temp": c["temp"], "supply": 1.0, "seed": i + 1} for i in range(n)]
    out = [{"corner": c["corner"], "temp": c["temp"], "supply": 1.0}]
    for k in corners:
        for t in temps:
            for v in ((1 - supply, 1 + supply) if supply else (1.0,)):
                out.append({"corner": k, "temp": float(t), "supply": round(v, 4)})
    return out


def spread_summary(kind, points, vals, targets):
    """the table: for every target its lowest, typical and highest value over the runs, which run was the worst and how many passed"""
    rows, good = [], [True] * len(points)
    num = lambda x: None if x in (None, "") else float(x)
    for k, t in (targets or {}).items():
        lo, hi = num((t or {}).get("min")), num((t or {}).get("max"))
        if lo is None and hi is None:
            continue
        v = [x.get(k) for x in vals]
        have = [(x, i) for i, x in enumerate(v) if x is not None]
        ok = [x is not None and (lo is None or x >= lo) and (hi is None or x <= hi) for x in v]
        good = [a and b for a, b in zip(good, ok)]
        if not have:
            rows.append({"key": k, "min": lo, "max": hi, "passed": 0, "runs": len(v), "missing": len(v)})
            continue
        xs = sorted(x for x, _ in have)
        mean = sum(xs) / len(xs)
        worst = max(have, key=lambda q: max(-1e99 if lo is None else lo - q[0], -1e99 if hi is None else q[0] - hi))
        rows.append({"key": k, "min": lo, "max": hi, "low": xs[0], "high": xs[-1], "mean": mean, "median": xs[len(xs) // 2], "sigma": math.sqrt(sum((x - mean) ** 2 for x in xs) / max(1, len(xs) - 1)),
                     "typical": v[0] if kind == "corners" else None, "passed": sum(ok), "runs": len(v), "missing": len(v) - len(have), "worst": dict(points[worst[1]], value=worst[0]), "values": v if kind == "mc" else None})
    n = sum(good)
    res = {"kind": kind, "rows": rows, "runs": len(points), "good": n, "all_pass": bool(rows) and n == len(points)}
    if kind == "mc" and points:         # the share of good chips, with the range that this number of samples allows (95 %)
        p, z, m = n / len(points), 1.96, len(points)
        c_, w_ = (p + z * z / (2 * m)) / (1 + z * z / m), z * math.sqrt(p * (1 - p) / m + z * z / (4 * m * m)) / (1 + z * z / m)
        res["yield"] = {"pct": round(100 * p, 1), "low": round(100 * max(0, c_ - w_), 1), "high": round(100 * min(1, c_ + w_), 1)}
    if kind == "corners":
        res["bad"] = [dict(points[i], misses=[r["key"] for r in rows if (lambda x: x is None or (r["min"] is not None and x < r["min"]) or (r["max"] is not None and x > r["max"]))(vals[i].get(r["key"]))]) for i in range(len(points)) if not good[i]]
    return res


def _spread_batch(nl, own, tests, points, c, proc, kind, limit):
    d = os.path.join(DATA, "chip", "analog")
    shutil.rmtree(d, ignore_errors=True)
    os.makedirs(d)

    def put(name, text):
        with open(os.path.join(d, name), "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
    proc = cproc.for_circuit(proc, nl)
    nl = sim_netlist(_joined(nl), proc)
    put("design.sp", nl + "\n")
    chk, runs = analog_check(nl, None, free=not tests), []
    mc = (proc.get("sim") or {}).get("monte_carlo")
    if kind == "mc":
        ihp = proc["id"] == "ihp-sg13g2"
        lib = [".include mc.lib"] if ihp else list(mc or [])
        if not lib:                         # the statistical models are switched on inside the usual files
            lib = list(proc["sim"]["lib"])
            for a_, b_ in proc["sim"].get("mc") or []:
                lib = [q.replace(a_, b_) for q in lib]
        proc = dict(proc, sim=dict(proc["sim"], lib=lib))
        put("mc.py", MC_LIB)
    for i, p in enumerate(points):
        ci = dict(c, corner=p["corner"], temp=p["temp"], vdd=c["vdd"] * p["supply"])
        seed = f".option seed={p['seed']}\n" if p.get("seed") else ""
        add = lambda text: text.replace("\n", "\n" + seed, 1)
        for t in tests:
            put(f"r{i}_{t}.sp", add(analog_deck(t, chk, ci, "design.sp", proc)))
            runs.append(f"r{i}_{t}")
        for t in supply_scaled(own, p["supply"]):
            put(f"r{i}_o_{t['key']}.sp", add(own_deck(dict(t, plots=[]), ci, "design.sp", proc)))
            runs.append(f"r{i}_o_{t['key']}")
    put(".spiceinit", "\n".join(["set num_threads=1"] + [str(l) for l in (proc.get("sim") or {}).get("init") or []]) + "\n")
    mounts = {"/sim": d}
    md = str((proc.get("sim") or {}).get("models_dir") or "").strip()
    if md:
        mounts["/models"] = md
    pre = "python3 mc.py; " if kind == "mc" and proc["id"] == "ihp-sg13g2" else ""
    try:
        subprocess.run(_argv("cp-chip-analog", mounts, "/sim", pre + _spice_cmd(runs, limit), ANALOG_IMAGE), capture_output=True, timeout=limit * len(runs) + 60, creationflags=NO_WINDOW, env=dict(_env(), WSL_UTF8="1"))
    except subprocess.TimeoutExpired:
        if _engine()["how"] == "docker":
            _call(["kill", "cp-chip-analog"], 10)
    out = []
    for i, p in enumerate(points):
        vals = {}
        for t in [*tests, *("o_" + t["key"] for t in own)]:
            log = _plain(_read(os.path.join(d, f"r{i}_{t}.log"), "") or "")
            if "Transient op started" in log or not re.search(r"\[exit [01]\]\s*$", log):
                continue
            v = _values(log)
            vals.update(_tune_values(t, v, dict(c, vdd=c["vdd"] * p["supply"])) if t in tests else v)
        out.append({k: v for k, v in vals.items() if isinstance(v, (int, float)) and math.isfinite(v)})
    return out


def _spread_run(nl, own, tests, points, targets, c, proc, kind, limit, src=None):
    st = _spread
    try:
        vals, size = [], max(1, min(30, (os.cpu_count() or 4) - 3)) * 2
        for i in range(0, len(points), size):
            vals += _spread_batch(nl, own, tests, points[i:i + size], c, proc, kind, limit)
            st.update(done=len(vals), result=spread_summary(kind, points[:len(vals)], vals, targets))
            if st.get("stop"):
                break
        st["state"] = "done"
        if src and not st.get("stop") and st.get("result"):
            keep_check(src[0], src[1], kind, dict({k: v for k, v in st["result"].items() if k in ("runs", "good", "all_pass", "yield")}, wires=bool(st.get("wires"))))
    except Exception as e:
        st.update(state="failed", error=str(e)[:400])
    finally:
        st["seconds"] = round(time.time() - st["t0"], 1)
        _analog_lock.release()


def analog_spread(b):
    """corners or Monte Carlo of the block against its targets: action start {kind: corners | mc, runs, temps [low, high], supply_pct, wires} / state / stop"""
    act = b.get("action") or "start"
    if act == "state":
        return {k: v for k, v in _spread.items() if k != "t0"}
    if act == "stop":
        _spread["stop"] = True
        return {"ok": True}
    kind = "mc" if b.get("kind") == "mc" else "corners"
    nl = str(b.get("netlist") or "").replace("\r", "")
    if not nl.strip() or len(nl) > MAX_NETLIST:
        raise ValueError("no netlist to simulate")
    free = bool(b.get("tests") == [] or not b.get("tests"))
    own, problems = own_tests(b.get("own"))
    tests = [t for t in (b.get("tests") or []) if t in A_TESTS]
    mods = ccosim.modules({str(k): str(v) for k, v in ((b.get("digital") or {}).get("files") or {}).items()})
    slow = {k for ks in ccosim.used(own, [m for m in mods if m.lower() not in spice_subckts(nl)]).values() for k in ks}
    words = lambda ts: {w for t in ts for l in t["control"] for w in re.findall(r"[a-z_]\w*", l.lower())}
    skip = words([t for t in own if t["key"] in slow]) - words([t for t in own if t["key"] not in slow])
    own = [t for t in own if t["key"] not in slow]
    chk = analog_check(nl, b.get("top"), free=free)
    if chk["problems"] or problems:
        raise ValueError(" ".join(chk["problems"] + problems))
    if not own and not tests:
        raise ValueError("there is no test to run" + (" (tests with the logic in them take minutes each and are left out here)" if slow else ""))
    targets = {k: v for k, v in (b.get("targets") or {}).items() if k.lower() not in skip}
    if not any((t or {}).get(x) not in (None, "") for t in targets.values() for x in ("min", "max")):
        raise ValueError("there is no target to compare with")
    proc = cproc.get(DATA, b.get("process"))
    if kind == "mc" and not proc.get("builtin") and not (proc.get("sim") or {}).get("monte_carlo"):
        raise ValueError(f"the profile of {proc['id']} names no statistical models (sim.monte_carlo: the .lib lines of its Monte Carlo section)")
    c, src = _cond(b.get("conditions"), proc), (nl, b.get("top"))
    if b.get("wires"):
        nl = with_wires(nl, b.get("top"))
    temps = [float(t) for t in (b.get("temps") or (-20, 85))][:3]
    sup = max(0.0, min(0.3, float(10 if b.get("supply_pct") in (None, "") else b["supply_pct"]) / 100))
    if any(not -55 <= t <= 150 for t in temps):
        raise ValueError("the temperature is -55 to 150 °C")
    points = spread_points(kind, c, list(proc["sim"]["corners"]), max(10, min(1000, int(b.get("runs") or 50))), temps, sup)
    e = _engine(True)
    if not e["ready"] or not e["analog"]:
        raise ValueError("the analog tools are not set up yet")
    if not _analog_lock.acquire(blocking=False):
        raise ValueError("an analog simulation is already running")
    _spread.clear()
    _spread.update(state="running", kind=kind, done=0, total=len(points), wires=bool(b.get("wires")), left_out=sorted(slow), t0=time.time())
    threading.Thread(target=_spread_run, args=(nl, own, tests, points, targets, c, proc, kind, max(10, min(300, int(b.get("seconds") or 90))), src), daemon=True).start()
    return {"ok": True, "state": "running", "total": len(points)}


# ---------- analog: the layout of a block (GDS and LEF), checked with the foundry's DRC and LVS decks ----------
BLOCKS = os.path.join(DATA, "chip", "blocks")       # finished blocks, seen by a chip build as /blocks
KL = "/pdk/ihp-sg13g2/libs.tech/klayout"
LYP = {"ihp-sg13g2": KL + "/tech/sg13g2.lyp", "sky130A": "/pdk/sky130A/libs.tech/klayout/tech/sky130A.lyp", "gf180mcuD": "/pdk/gf180mcuD/libs.tech/klayout/tech/gf180mcu.lyp"}
_SUF = {"t": 1e12, "g": 1e9, "meg": 1e6, "k": 1e3, "m": 1e-3, "u": 1e-6, "n": 1e-9, "p": 1e-12, "f": 1e-15, "a": 1e-18}
_layout_lock = threading.Lock()


def spice_eval(expr, params, depth=0):
    """the number a SPICE expression stands for: '{m_cin*(1+mismatch)}', '2400u', 'w_in/2'"""
    e = str(expr).strip().lower().strip("'{}").strip()
    if depth > 20:
        raise ValueError("the parameters refer to each other in a circle")
    e = re.sub(r"(?<![\w.])(\d+\.?\d*(?:e[-+]?\d+)?|\.\d+(?:e[-+]?\d+)?)(meg|[tgkmunpfa])?(?![\w.])", lambda m: repr(float(m.group(1)) * _SUF.get(m.group(2) or "", 1)), e)

    def name(m):
        k = m.group(0)
        if k == "e":
            return k
        if k not in params:
            raise ValueError("unknown parameter " + k)
        return repr(spice_eval(params[k], params, depth + 1))
    e = re.sub(r"[a-z_]\w*", name, e)
    if not re.fullmatch(r"[\d.e+\-*/() ]+", e):
        raise ValueError("this value cannot be worked out: " + str(expr))
    try:
        return float(eval(e, {"__builtins__": {}}, {}))
    except Exception:
        raise ValueError("this value cannot be worked out: " + str(expr))


def analog_flatten(netlist, top="", proc=None):
    """the devices of the block with numbers for their sizes: {top, pins, devices [{name, kind, type, nets, w, l, ng, m, b}], problems}.
    Which names are devices, their pins and how their sizes are called comes from the process profile."""
    proc = proc or cproc.IHP
    chk = analog_check(netlist, top, free=True)
    params, devs, problems, inside = spice_params(netlist), [], list(chk["problems"]), False
    drawn = ", ".join(n for n, d in (proc.get("devices") or {}).items() if isinstance(d, dict) and d.get("type") in ("nmos", "pmos", "cap", "res"))
    ground = [p for p in chk["ports"] if chk["map"].get(p) == "vss"]
    for l in spice_lines(netlist):
        w = l.split()
        if w[0] == ".subckt":
            inside = len(w) > 1 and w[1] == chk["top"]
            continue
        if w[0] == ".ends":
            inside = False
            continue
        if not inside or w[0].startswith("."):
            continue
        args = [x for x in w[1:] if "=" not in x]
        kv = dict(re.findall(r"([a-z_]\w*)\s*=\s*('[^']*'|\{[^}]*\}|\S+)", l))
        kind, nodes = (args[-1] if args else ""), args[:-1]
        dev = cproc.device(proc, kind)
        if not dev or dev.get("type") not in ("nmos", "pmos", "cap", "res"):
            if w[0][0] in "rc" and not dev:
                problems.append(f"{w[0]} is a plain {'resistor' if w[0][0] == 'r' else 'capacitor'}: only devices of the process can be drawn. Devices: {drawn}.")
            else:
                problems.append(f"{w[0]}: no layout for {kind or 'this element'} yet. Devices that are drawn: {drawn}.")
            continue
        pins = [str(x) for x in dev.get("pins") or []]
        if len(nodes) != len(pins):
            problems.append(f"{w[0]}: {kind} has the pins {' '.join(pins)}, but {len(nodes)} nodes are given.")
            continue
        d = {**{k: float(v) * 1e-6 for k, v in (dev.get("fixed") or {}).items()}, "name": w[0], "kind": kind, "type": dev["type"], "thick": bool(dev.get("thick")), "nets": dict(zip(pins, nodes)), "m": 1}
        pm = dev.get("params") or {}
        try:
            for field, key in (("w", "w"), ("l", "l"), ("ng", "fingers"), ("m", "mult"), ("b", "bends")):
                name = str(pm.get(key) or "").lower()
                if name and name in kv:
                    d[field] = spice_eval(kv[name], params)
        except ValueError as e:
            problems.append(f"{w[0]}: {e}")
            continue
        if "w" not in d or "l" not in d:
            problems.append(f"{w[0]} needs {pm.get('w', 'w')}= and {pm.get('l', 'l')}=.")
            continue
        if dev["type"] in ("nmos", "pmos"):
            d.setdefault("ng", 1)
            fw = d["w"] / max(1, int(d["ng"])) * 1e9            # the width of one finger must be on the drawing grid
            if abs(fw / 5 - round(fw / 5)) > 1e-4:
                d["w"] = round(fw / 10) * 1e-8 * int(d["ng"])
            if dev["type"] == "nmos" and d["nets"]["b"] not in ground:
                problems.append(f"{w[0]}: the body of an NMOS transistor is the substrate, so connect it to vss.")
        if abs(d["m"] - round(d["m"])) > 1e-6 or d["m"] < 1:
            problems.append(f"{w[0]}: the multiplier must be a whole number for the layout (it is {d['m']:g}).")
        devs.append(d)
    if not devs and not problems:
        problems.append("The block has no devices.")
    digital = {}
    for m in re.finditer(r"(?im)^\s*\*\s*digital\s*:\s*(.+)$", str(netlist)):      # "* digital: rst in, cmp out": logic pins of the block
        for name, dd in re.findall(r"([a-z_]\w*)\s+(in|out)\b", m.group(1).lower()):
            if name in chk["ports"]:
                digital[name] = "input" if dd == "in" else "output"
    return {"top": chk["top"], "pins": chk["ports"], "devices": devs, "digital": digital, "process": proc["id"], "problems": sorted(set(problems))}


def analog_cdl(f, proc=None):
    """the netlist the LVS compares the layout with, each device written as the process' LVS expects it"""
    proc = proc or cproc.IHP
    L = [f".SUBCKT {f['top']} " + " ".join(f["pins"])]
    um = lambda v: "%g" % round(v * 1e6, 4)
    for d in f["devices"]:
        dev = cproc.device(proc, d["kind"]) or {}
        tpl = str(dev.get("lvs") or "X{name} " + " ".join("{%s}" % p for p in dev.get("pins") or []) + " {model} w={w}u l={l}u")
        vals = dict(d["nets"], model=d["kind"], w=um(d["w"]), l=um(d["l"]), fingers=int(d.get("ng", 1)), mult=int(round(d.get("m", 1))), bends=int(d.get("b", 0)))
        cnt = int(d.get("b", 0)) + 1 if d["type"] == "res" and dev.get("bends") == "series" else 1
        own = d["name"][1:] if tpl[:1].lower() == d["name"][:1] and tpl[1:7] == "{name}" and len(d["name"]) > 1 else d["name"]   # M{name} of m1 is M1, not Mm1
        for i in range(cnt):                    # a bent resistor is drawn as straight strips in series
            v = dict(vals, name=own + ("_%d" % i if cnt > 1 else ""))
            if cnt > 1:
                a, b = (dev.get("pins") or ["a", "b"])[:2]
                v[a] = d["nets"][a] if i == 0 else f"{d['name']}_s{i}"
                v[b] = d["nets"][b] if i == cnt - 1 else f"{d['name']}_s{i + 1}"
            L.append(re.sub(r"\{(\w+)\}", lambda m: str(v.get(m.group(1), m.group(0))), tpl))
    return "\n".join(L + [".ENDS", ""])


LEF_METALS = {m: m for m in ("Metal1", "Metal2", "Metal3", "Metal4", "Metal5", "TopMetal1")}


def analog_lef(info, digital=None, metals=None):
    """the outline and pins of a block for the chip build: pins on Metal3 at the lower edge, everything else blocked.
    metals: the generator's metals by the names of the process ({"Metal1": "li1", ...}); the names of IHP without it"""
    metals = metals or LEF_METALS
    x0, y0, x1, y1 = info["box"]
    w, h, name = x1 - x0, y1 - y0, info["top"]
    L = ["VERSION 5.8 ;", 'BUSBITCHARS "[]" ;', 'DIVIDERCHAR "/" ;', "", f"MACRO {name}", "  CLASS BLOCK ;", "  ORIGIN 0 0 ;", f"  FOREIGN {name} 0 0 ;",
         f"  SIZE {w:.3f} BY {h:.3f} ;", "  SYMMETRY X Y ;"]
    for p, r in info["pins"].items():
        L += [f"  PIN {p}", "    DIRECTION %s ;" % {"input": "INPUT", "output": "OUTPUT"}.get((digital or {}).get(p), "INOUT"), "    USE SIGNAL ;", "    PORT", f"      LAYER {metals.get(info['layer'], info['layer'])} ;",
              "        RECT %.3f %.3f %.3f %.3f ;" % tuple(r), "    END", f"  END {p}"]
    L.append("  OBS")
    for m, own in metals.items():
        L += [f"    LAYER {own} ;", "      RECT 0.000 %.3f %.3f %.3f ;" % (1.4 if m in ("Metal2", "Metal3", "Metal4") else 0.0, w, h)]
    L += ["  END", f"END {name}", "", "END LIBRARY", ""]
    return "\n".join(L)


def analog_lib(name, pins, digital, area, supply, caps=None, timing=None):
    """a timing library for an analog block, so the timing check of a chip knows the block: its size, which pins are inputs and
    outputs of the logic, and the load of each input (its wire in the layout plus 10 fF for the gates behind it).
    Without `timing` it holds no delays. timing (from analog_timing): {slews [ns], loads [pF], arcs: [{from, to, sense, edge,
    cell_rise, cell_fall, rise_transition, fall_transition (tables, ns)}]} adds the delay from each logic input to each logic output."""
    caps = caps or {}
    arcs = (timing or {}).get("arcs") or []
    L = [f"/* {name}: timing view of an analog block, made by ChipPilot. " + ("Delays measured by simulation" + (" at " + str(timing.get("corner")) if (timing or {}).get("corner") else "") + "." if timing else "No delays inside: only pins and their loads.") + " */", f"library ({name}_lib) {{", "  delay_model : table_lookup ;", '  time_unit : "1ns" ;', '  voltage_unit : "1V" ;', '  current_unit : "1mA" ;',
         '  pulling_resistance_unit : "1kohm" ;', '  leakage_power_unit : "1nW" ;', "  capacitive_load_unit (1, pf) ;", "  nom_process : 1.0 ;", f"  nom_voltage : {float(supply or 1.2):g} ;", "  nom_temperature : 25.0 ;",
         f"  operating_conditions (typ) {{ process : 1.0 ; voltage : {float(supply or 1.2):g} ; temperature : 25.0 ; }}", "  default_operating_conditions : typ ;", "  default_max_transition : 2.5 ;",
         "  input_threshold_pct_rise : 50 ;", "  input_threshold_pct_fall : 50 ;", "  output_threshold_pct_rise : 50 ;", "  output_threshold_pct_fall : 50 ;", "  slew_lower_threshold_pct_rise : 20 ;", "  slew_upper_threshold_pct_rise : 80 ;",
         "  slew_lower_threshold_pct_fall : 20 ;", "  slew_upper_threshold_pct_fall : 80 ;", "  slew_derate_from_library : 1.0 ;"] + ([] if not timing else ["  lu_table_template (cp_delay) {", "    variable_1 : input_net_transition ;", "    variable_2 : total_output_net_capacitance ;",
         '    index_1 ("' + ", ".join(f"{x:g}" for x in timing["slews"]) + '") ;', '    index_2 ("' + ", ".join(f"{x:g}" for x in timing["loads"]) + '") ;', "  }"]) + [f"  cell ({name}) {{", f"    area : {float(area):.3f} ;", "    dont_touch : true ;", "    dont_use : true ;", "    is_macro_cell : true ;"]
    for p in pins:
        kind = (digital or {}).get(p)
        if kind == "input":
            L.append(f"    pin ({p}) {{ direction : input ; capacitance : {(float(caps.get(p) or 0) + 10.0) / 1000:.5f} ; }}")
        elif kind == "output" and any(a["to"] == p for a in arcs):
            L.append(f"    pin ({p}) {{ direction : output ; max_capacitance : {max(timing['loads']):g} ;")
            tab = lambda key, v: [f"        {key} (cp_delay) {{", "          values (" + ", \\\n                  ".join('"' + ", ".join(f"{x:.5f}" for x in row) + '"' for row in v) + ") ;", "        }"]
            for a in arcs:
                if a["to"] != p:
                    continue
                L += ["      timing () {", f'        related_pin : "{a["from"]}" ;'] + ([f"        timing_type : {a['edge']} ;"] if a.get("edge") else [f"        timing_sense : {a['sense']} ;"])
                for key in ("cell_rise", "rise_transition", "cell_fall", "fall_transition"):
                    L += tab(key, a[key])
                L.append("      }")
            L.append("    }")
        elif kind == "output":
            L.append(f"    pin ({p}) {{ direction : output ; max_capacitance : 0.2 ; }}")
        else:
            L.append(f"    pin ({p}) {{ direction : inout ; }}")
    return "\n".join(L + ["  }", "}", ""])


# ---------- delays of an analog block for its timing library ----------
T_SLEWS, T_LOADS = (0.05, 0.5, 2.0), (0.005, 0.05, 0.2)        # ns, pF: the table of every delay
T_WINDOWS = (20e-9, 2e-6, 200e-6)                              # how long an input stays at a level: the shortest in which the outputs answer is used


def timing_bias(netlist):
    """the levels of the analog pins while the delays are measured: '* timing: vin=0.6 ibias=1u' lines -> {pin: (kind 'v'|'i', value)}"""
    out = {}
    for m in re.finditer(r"(?im)^\s*\*\s*timing:(.*)$", netlist):
        for w in re.finditer(r"([A-Za-z_]\w*)\s*=\s*([-+]?\d[\d.]*(?:[eE][-+]?\d+)?)([a-zA-Zµ]*)", m.group(1)):
            unit = w.group(3).lower().replace("µ", "u")
            scale = {"": 1, "v": 1, "a": 1, "m": 1e-3, "mv": 1e-3, "ma": 1e-3, "u": 1e-6, "uv": 1e-6, "ua": 1e-6, "n": 1e-9, "na": 1e-9, "p": 1e-12, "pa": 1e-12}.get(unit)
            if scale is not None:
                out[w.group(1).lower()] = ("i" if unit.endswith("a") or unit in ("u", "n", "p") else "v", float(w.group(2)) * scale)
    return out


def timing_deck(chk, dig, c, inp, state, window, slew_ns, load_pf, design, proc, bias):
    """one run: the input `inp` goes up and down once, the other logic inputs stay at `state` {pin: 0|1}, every logic output carries load_pf"""
    vdd, half, mp = c["vdd"], c["vdd"] / 2, chk["map"]
    td, tr = 0.3 * window, slew_ns * 1e-9 / 0.6                 # the table counts the edge from 20 to 80 %
    L = _deck_head(f"delay from {inp}", c, design, proc) + [f"Vdd vdd_t 0 {vdd:g}", "Vss vss_t 0 0", f"Vmid mid_t 0 {half:g}"]
    nodes = []
    for p in chk["ports"]:
        role = mp.get(p, p)
        if role == "vdd":
            nodes.append("vdd_t")
        elif role == "vss":
            nodes.append("vss_t")
        else:
            nodes.append(p)
            if p == inp:
                L.append(f"Vin {p} 0 pulse(0 {vdd:g} {td:g} {tr:g} {tr:g} {window:g} {4 * window:g})")
            elif dig.get(p) == "in":
                L.append(f"Vd_{p} {p} 0 {vdd if state.get(p) else 0:g}")
            elif dig.get(p) == "out":
                L.append(f"Cl_{p} {p} 0 {load_pf:g}p")
            elif p in bias:
                L.append(f"Vb_{p} {p} 0 {bias[p][1]:g}" if bias[p][0] == "v" else f"Ib_{p} {p} 0 {bias[p][1]:g}")
            elif role == "vref":
                L.append(f"Vb_{p} {p} 0 {c['vref']:g}")
            elif role == "ibias":
                L.append(f"Ib_{p} {p} 0 {c['ibias_ua']:g}u")
            else:
                L.append(f"Rb_{p} {p} mid_t 1meg")           # an analog pin nobody set: held near half the supply, weakly
    stop = td + 2 * window + 2 * tr
    L += ["X1 " + " ".join(nodes) + " " + chk["top"], ".control", f"tran {window / 400:g} {stop:g} 0 {window / 400:g}"]
    t_fall = td + tr + window
    for o in [p for p in chk["ports"] if dig.get(p) == "out"]:
        for edge, t0 in (("a", td), ("b", t_fall)):               # a: after the input rose, b: after it fell
            for way in ("rise", "fall"):
                L.append(f"meas tran x_{o}_{edge}_{way} when v({o})={half:g} {way}=1 td={t0:g}")
                lo, hi = (0.2 * vdd, 0.8 * vdd) if way == "rise" else (0.8 * vdd, 0.2 * vdd)
                L.append(f"meas tran s_{o}_{edge}_{way} trig v({o}) val={lo:g} {way}=1 td={t0:g} targ v({o}) val={hi:g} {way}=1 td={t0:g}")
    return "\n".join(L + [".endc", ".end"]) + "\n", {"rise": td + tr / 2, "fall": t_fall + tr / 2, "end_a": t_fall, "end": stop}


def timing_arcs(vals, outs, t):
    """the answers of the outputs to one up-and-down of an input: {(output, input edge): (output way, delay s, slew s)}"""
    arcs = {}
    for o in outs:
        for edge, t0, t1 in (("a", t["rise"], t["end_a"]), ("b", t["fall"], t["end"])):
            best = None
            for way in ("rise", "fall"):
                x = vals.get(f"x_{o}_{edge}_{way}".lower())
                if x is not None and t0 <= x <= t1 and (best is None or x < best[1]):
                    best = (way, x, vals.get(f"s_{o}_{edge}_{way}".lower()))
            if best:
                arcs[(o, edge)] = (best[0], best[1] - t0, best[2])
    return arcs


def analog_timing(b):
    """measures the delay from every logic input of a finished analog block to every logic output that answers, for a table of
    input edges and loads, and writes them into the block's timing library (.lib). -> {block, arcs: [...], lib, runs, notes}"""
    name = str(b.get("block") or "").strip().lower()
    if not re.fullmatch(r"[a-z_]\w{0,40}", name) or not os.path.isfile(os.path.join(BLOCKS, name, "result.json")):
        raise ValueError("make the layout of this block first: its timing file belongs to the finished block")
    d0 = os.path.join(BLOCKS, name)
    res = json.loads(_read(os.path.join(d0, "result.json"), "") or "{}")
    plain, wired = _read(os.path.join(d0, name + ".sp"), "") or "", _read(os.path.join(d0, name + "_wires.sp"), "") or ""
    netlist = wired if wired and b.get("wires") is not False else plain
    chk = analog_check(netlist, name, free=True)
    if chk["problems"]:
        raise ValueError(" ".join(chk["problems"]))
    dig = {p: k for p, k in (_digital_pins(plain).get(chk["top"]) or {}).items()}
    dig = {p: {"input": "in", "output": "out"}.get(k, k) for p, k in dict(dig, **{p: v for p, v in (res.get("digital") or {}).items() if p not in dig}).items()}
    ins, outs = [p for p in chk["ports"] if dig.get(p) == "in"], [p for p in chk["ports"] if dig.get(p) == "out"]
    if not ins or not outs:
        raise ValueError("this block has no logic input and logic output to measure between. Name them in the netlist: * digital: en in, clk_out out")
    if len(ins) > 12 or len(outs) > 16:
        raise ValueError("too many logic pins to measure here (at most 12 inputs and 16 outputs)")
    proc = cproc.get(DATA, b.get("process") or res.get("process"))
    given = dict(b.get("conditions") or {}, **({"corner": b["corner"]} if b.get("corner") else {}))
    if "vdd" not in given and proc.get("supply"):        # the supply of the logic the block talks to
        given["vdd"] = float(proc["supply"])
    c = _cond(given, proc)
    e = _engine(True)
    if not e["ready"] or not e["analog"]:
        raise ValueError("the analog tools are not set up yet: press Add the analog tools first")
    if not _analog_lock.acquire(blocking=False):
        raise ValueError("an analog simulation is already running")
    try:
        d = os.path.join(DATA, "chip", "analog")
        shutil.rmtree(d, ignore_errors=True)
        os.makedirs(d)
        def put(fn, text):
            with open(os.path.join(d, fn), "w", encoding="utf-8", newline="\n") as f:
                f.write(text)
        proc = cproc.for_circuit(proc, netlist)
        put("design.sp", sim_netlist(_joined(netlist), proc).replace("\r", "") + "\n")
        mounts = {"/sim": d}
        md = str((proc.get("sim") or {}).get("models_dir") or "").strip()
        if md:
            if not os.path.isdir(md):
                raise ValueError(f"the model folder of the process {proc['id']} is not on this PC: {md}")
            mounts["/models"] = md
        bias = timing_bias(plain)
        limit = max(30, min(600, int(b.get("seconds") or 120)))
        def run(decks):
            put(".spiceinit", "\n".join(["set num_threads=1"] + [str(l) for l in (proc.get("sim") or {}).get("init") or []]) + "\n")
            for k, (text, _t) in decks.items():
                put(k + ".sp", text)
            subprocess.run(_argv("cp-chip-analog", mounts, "/sim", _spice_cmd(list(decks), limit), ANALOG_IMAGE), capture_output=True, timeout=limit * len(decks) + 60, creationflags=NO_WINDOW, env=dict(_env(), WSL_UTF8="1"))
            return {k: timing_arcs(_values(_read(os.path.join(d, k + ".log"), "") or ""), outs, t_) for k, (_x, t_) in decks.items()}
        # 1. which outputs answer to which input, with the others low and high, and how long the answer takes
        states = [{}, {p: 1 for p in ins}] if len(ins) > 1 else [{}]
        first = {f"f{i}_{s}_{w}": timing_deck(chk, dig, c, inp, states[s], T_WINDOWS[w], T_SLEWS[0], T_LOADS[1], "design.sp", proc, bias) for i, inp in enumerate(ins) for s in range(len(states)) for w in range(len(T_WINDOWS))}
        got, plan, total = run(first), [], len(first)
        for i, inp in enumerate(ins):
            for s in range(len(states)):
                w = next((w for w in range(len(T_WINDOWS)) if got[f"f{i}_{s}_{w}"] and all(v[1] < 0.5 * T_WINDOWS[w] for v in got[f"f{i}_{s}_{w}"].values())), None)
                if w is not None:
                    plan.append((i, s, w))
        if not plan:
            log = _plain(_read(os.path.join(d, next(iter(first)) + ".log"), "") or "")
            raise ValueError("no logic output answered to a logic input within 200 µs. Set the levels of the analog pins in the netlist, for example: * timing: vin=0.6 ibias=1u" + ((" (" + log[-300:].strip() + ")") if "rror" in log else ""))
        # 2. the table: three input edges by three loads
        table = {f"t{i}_{s}_{a}_{l}": timing_deck(chk, dig, c, ins[i], states[s], T_WINDOWS[w], T_SLEWS[a], T_LOADS[l], "design.sp", proc, bias) for i, s, w in plan for a in range(3) for l in range(3)}
        got2 = run(table)
        total += len(table)
        arcs, notes = {}, []
        for i, s, w in plan:
            for o in outs:
                for edge in ("a", "b"):
                    cells = [[got2[f"t{i}_{s}_{a}_{l}"].get((o, edge)) for l in range(3)] for a in range(3)]
                    if any(x is None for row in cells for x in row) or len({x[0] for row in cells for x in row}) != 1:
                        continue
                    way = cells[0][0][0]
                    e_ = arcs.setdefault((ins[i], o), {})
                    key = (edge, way)
                    dl = [[max(1e-12, x[1]) * 1e9 for x in row] for row in cells]
                    sl = [[max(1e-12, x[2] if x[2] else x[1] / 2) * 1e9 for x in row] for row in cells]
                    old = e_.get(key)
                    e_[key] = (dl, sl) if not old else ([[max(p_, q_) for p_, q_ in zip(r1, r2)] for r1, r2 in zip(old[0], dl)], [[max(p_, q_) for p_, q_ in zip(r1, r2)] for r1, r2 in zip(old[1], sl)])
        out = []
        for (i_, o), e_ in sorted(arcs.items()):
            rise = [v for (edge, way), v in e_.items() if way == "rise"]
            fall = [v for (edge, way), v in e_.items() if way == "fall"]
            edges = {edge for edge, _w in e_}
            worst = lambda l: ([[max(x) for x in zip(*rows)] for rows in zip(*[v[0] for v in l])], [[max(x) for x in zip(*rows)] for rows in zip(*[v[1] for v in l])])
            arc = {"from": i_, "to": o}
            if len(edges) == 1:                          # the output answers to one edge of the input only: a clock
                arc["edge"] = "rising_edge" if "a" in edges else "falling_edge"
                if not rise or not fall:
                    notes.append(f"{o} changed in one direction only after the {('rising' if 'a' in edges else 'falling')} edge of {i_}: the same delay is written for the other direction")
            else:
                arc["sense"] = "positive_unate" if ("a", "rise") in e_ and ("b", "fall") in e_ and len(e_) == 2 else "negative_unate" if ("a", "fall") in e_ and ("b", "rise") in e_ and len(e_) == 2 else "non_unate"
            r_, f_ = worst(rise or fall), worst(fall or rise)
            arc.update(cell_rise=r_[0], rise_transition=r_[1], cell_fall=f_[0], fall_transition=f_[1], delay_ns=round(max(r_[0][1][1], f_[0][1][1]), 4))
            out.append(arc)
        if not out:
            raise ValueError("the outputs answered in the first run but not over the whole table of edges and loads: the block may not drive 0.2 pF. Nothing was written.")
        caps = {m.group(1): float(m.group(2)) * 1000 - 10 for m in re.finditer(r"pin \((\w+)\) \{ direction : input ; capacitance : ([\d.]+)", _read(os.path.join(d0, name + ".lib"), "") or "")}
        timing = {"slews": list(T_SLEWS), "loads": list(T_LOADS), "arcs": out, "corner": f"{c['corner']}, {c['vdd']:g} V, {c['temp']:g} °C"}
        suffix = "" if c["corner"] == "tt" else "_" + c["corner"]
        path = os.path.join(d0, name + suffix + ".lib")
        with open(path, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(analog_lib(name, res.get("pins") or chk["ports"], {p: {"in": "input", "out": "output"}[k] for p, k in dig.items()}, float(res.get("width") or 0) * float(res.get("height") or 0), c["vdd"], caps, timing))
        quiet = [f"{i_} → {o}" for i_ in ins for o in outs if (i_, o) not in arcs]
        if quiet:
            notes.append("no answer, so no delay written: " + ", ".join(quiet[:12]))
        notes.append("setup and hold times of clocked inputs are not measured")
        return {"block": name, "ok": True, "lib": path, "file": os.path.basename(path), "runs": total, "with_wires": netlist is wired and bool(wired), "corner": timing["corner"], "slews_ns": list(T_SLEWS), "loads_pf": list(T_LOADS),
                "arcs": [{"from": a["from"], "to": a["to"], "kind": a.get("edge") or a.get("sense"), "delay_ns": a["delay_ns"], "fastest_ns": round(min(a["cell_rise"][0][0], a["cell_fall"][0][0]), 4), "slowest_ns": round(max(a["cell_rise"][2][2], a["cell_fall"][2][2]), 4)} for a in out], "notes": notes}
    finally:
        _analog_lock.release()


WIRE_R = {"sheet": {"Metal1": 0.110, "Metal2": 0.088, "Metal3": 0.088, "Metal4": 0.088, "Metal5": 0.088}, "via": 9.0, "contact": 15.0}     # ohm: IHP SG13G2, typical


def wire_netlist(netlist, top, wires, caps, ground, rr=None):
    """the block with its wiring: every device terminal gets its own node, joined to its net by the resistance of its wire,
    and the capacitances found in the layout are added. -> (netlist, [{net, c, r}] largest first)
    wires: where the generator drew every wire (info.json); caps: [[net, net or "0", farad]]; ground: the net of the substrate"""
    rr = dict(WIRE_R, **(rr or {}))
    sheet, via, cont, TW = dict(WIRE_R["sheet"], **(rr.get("sheet") or {})), float(rr["via"]), float(rr["contact"]), float(wires["width"])
    order = ["Metal1", "Metal2", "Metal3", "Metal4", "Metal5"]
    vias = [float(x) for x in (rr.get("vias") or [])][:4]          # one value per step up, where the steps differ
    vias += [via] * (4 - len(vias))
    v34 = vias[2]
    WD = wires.get("wide") or {}        # {net: [width, vias side by side]}
    wd, nv = (lambda n: float((WD.get(n) or [TW])[0])), (lambda n: int((WD.get(n) or [0, 1])[1]))
    res, nodes, mid, term, far = [], {}, {}, {}, {}

    def new(net):
        nodes[net] = nodes.get(net, 0) + 1
        return f"{net}__{nodes[net]}"

    def rs(a, b, v):
        res.append((a, b, max(v, 1e-3)))
    spine = {n: [] for n in wires["spine"]}
    single = {}
    for row in wires["rows"]:
        for net, (ty, _x0, _x1) in row["tracks"].items():
            pts = []
            for dev, t, n, px, ay, layer, jog in row["terms"]:
                if n == net:
                    a, b = sorted((order.index(layer), order.index("Metal3"))) if layer in order else (2, 2)
                    v = sum(vias[a:b]) + (cont if t == "g" else 0) + sheet["Metal2"] * jog / TW + sheet["Metal3"] * abs(ty - ay) / TW + v34 / nv(net)
                    k, tn = new(net), new(net)
                    rs(tn, k, v)
                    term[(dev, t)] = tn
                    pts.append((px, k, v))
            if net in wires["spine"]:
                k = new(net)
                pts.append((wires["spine"][net][0], k, 0))
                spine[net].append((ty, k))
            pts.sort()
            for p, q in zip(pts, pts[1:]):
                rs(p[1], q[1], sheet["Metal4"] * (q[0] - p[0]) / wd(net))
            single[net] = pts[len(pts) // 2][1]
            far[net] = max(far.get(net, 0), max(v for _, _, v in pts) + sheet["Metal4"] * (pts[-1][0] - pts[0][0]) / wd(net))
    name = {}
    for net, pts in spine.items():
        x, y0, y1, pin = wires["spine"][net]
        pts.sort()
        line = [(y, new(net)) for y, _ in pts]
        for (y, a), (_, b) in zip(line, pts):
            rs(a, b, v34 / nv(net) ** 2)
        for p, q in zip(line, line[1:]):
            rs(p[1], q[1], sheet["Metal3"] * (q[0] - p[0]) / wd(net))
        mid[net] = line[len(line) // 2][1]
        far[net] += v34 / nv(net) ** 2 + sheet["Metal3"] * (y1 - y0) / wd(net)
        if pin:
            rs(net, line[0][1], sheet["Metal3"] * (line[0][0] - y0) / wd(net))
        else:
            name[mid[net]] = net            # a net inside the block keeps its name in the middle of its wire
    for net, k in single.items():
        if net not in spine:
            mid[net] = k
            name[k] = net
    nn = lambda k: name.get(k, k)
    at = lambda n: ground if n == "0" else nn(mid.get(n, n))
    total, L = {}, []
    for i, (a, b, f) in enumerate(caps):
        a, b = a or "0", b or "0"
        if at(a) == at(b) or f < 1e-18:
            continue
        L.append(f"Cwire{i} {at(a)} {at(b)} {f:.4g}")
        for n in (a, b):
            total[n] = total.get(n, 0) + f
    L += [f"Rwire{i} {nn(a)} {nn(b)} {v:.4g}" for i, (a, b, v) in enumerate(res)]
    out, inside, copies = [], False, {}
    for (dev, _t) in term:
        copies.setdefault(re.sub(r"_\d+$", "", dev), set()).add(dev)
    for l in spice_lines(netlist):
        w = l.split()
        if w[0] == ".subckt":
            inside = len(w) > 1 and w[1] == top
        if inside and w[0] == ".ends":
            out += ["* the wiring of the layout"] + L
            inside = False
        args = [i for i, x in enumerate(w) if "=" not in x]
        if not inside or w[0].startswith(".") or w[0][0] not in "xmrcdq":
            out.append(l)
            continue
        head = re.match(r"\S+(?:\s+(?!\S*=)[^\s=]+(?!\s*=))*", l).group(0).split()      # name, nodes, device
        rest, pins = l[len(re.match(r"\S+(?:\s+(?!\S*=)[^\s=]+(?!\s*=))*", l).group(0)):], head[1:-1]
        devs = [w[0]] if any(k[0] == w[0] for k in term) else sorted(copies.get(w[0], ()), key=lambda d: int(d.rsplit("_", 1)[1]))
        if not devs:
            out.append(l)
            continue
        order_ = wires.get("pins", {}).get(head[-1]) or []
        for d in devs:
            ns = [nn(term[(d, t)]) if (d, t) in term else n for t, n in zip(order_, pins)] if len(order_) == len(pins) else pins
            tail = re.sub(r"(?<![a-z_])(m|mult|nr)\s*=\s*('[^']*'|\{[^}]*\}|\S+)", "m=1" if wires.get("m", {}).get(head[-1], "m") == "m" else wires["m"][head[-1]] + "=1", rest) if d != w[0] else rest
            out.append(" ".join([d, *ns, head[-1]]) + " " + tail.strip())
    rows = sorted(({"net": n, "c": round(total.get(n, 0) * 1e15, 2), "r": round(far.get(n, 0), 1)} for n in far), key=lambda x: -x["c"])
    return "\n".join(["* " + top + " with the resistance and capacitance of its layout"] + out) + "\n", rows


def _drc_report(path, info, limit=8):
    """the violations of a KLayout report: [{rule, text, count, where: [{x, y, near}]}]"""
    s = _read(path, "") or ""
    text = dict(re.findall(r"<category>\s*<name>([^<]+)</name>\s*<description>([^<]*)</description>", s))
    rules = {}
    for m in re.finditer(r"<item>.*?<category>'?([^<']+)'?</category>.*?<value>([^<]+)</value>", s, re.S):
        r = rules.setdefault(m.group(1), {"rule": m.group(1), "text": (text.get(m.group(1)) or "").replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")[:200], "count": 0, "where": []})
        r["count"] += 1
        if len(r["where"]) < limit:
            n = [float(v) for v in re.findall(r"-?\d+\.?\d*(?:e-?\d+)?", m.group(2))[:2]]
            if len(n) == 2:
                near = next((w[0] for w in info.get("where", []) if w[1] - 1 <= n[0] <= w[3] + 1 and w[2] - 1 <= n[1] <= w[4] + 1), "the wiring")
                r["where"].append({"x": round(n[0], 2), "y": round(n[1], 2), "near": near})
    return sorted(rules.values(), key=lambda r: -r["count"])


def with_wires(netlist, top=""):
    """the same block with the wiring of its layout, when the layout on this PC was made from this very netlist"""
    name = analog_check(netlist, top, free=True)["top"]
    d = os.path.join(BLOCKS, name) if re.fullmatch(r"[a-z_]\w{0,40}", name or "") else ""
    same = lambda t: [re.sub(r"\s+", " ", l) for l in spice_lines(t)]
    old, text = (_read(os.path.join(d, name + x), "") or "" for x in (".sp", "_wires.sp")) if d else ("", "")
    if not old:
        raise ValueError("make the layout first: the wiring comes from it")
    if same(old) != same(netlist):
        raise ValueError("the netlist has changed since the layout was made: make the layout again")
    if not text:
        raise ValueError("the wiring of this layout was not measured: make the layout again")
    return text


def _same_netlist(name):
    """a mark of the netlist a finished block was laid out from"""
    return hashlib.sha256("\n".join(re.sub(r"\s+", " ", l) for l in spice_lines(_read(os.path.join(BLOCKS, name, name + ".sp"), "") or "")).encode()).hexdigest()


def keep_check(netlist, top, key, value):
    """what a simulation said about a finished block (wiring, corners, yield), kept beside its layout for the tape-out check"""
    try:
        name = analog_check(netlist, top, free=True)["top"]
        if not re.fullmatch(r"[a-z_]\w{0,40}", name or "") or not os.path.isfile(os.path.join(BLOCKS, name, name + ".sp")):
            return
        same = lambda t: [re.sub(r"\s+", " ", l) for l in spice_lines(t)]
        if same(netlist) != same(_read(os.path.join(BLOCKS, name, name + ".sp"), "") or ""):
            return
        p, mark = os.path.join(BLOCKS, name, "checks.json"), _same_netlist(name)
        try:
            old = json.loads(_read(p, "") or "{}")
        except ValueError:
            old = {}
        if old.get("mark") != mark:
            old = {"mark": mark}
        if key == "wired":
            old["wired"] = value
        else:
            old.setdefault("spread", {})[key] = value
        with open(p, "w", encoding="utf-8") as f:
            json.dump(old, f)
    except OSError:
        pass


def _checks(name):
    try:
        c = json.loads(_read(os.path.join(BLOCKS, name, "checks.json"), "") or "{}")
    except ValueError:
        return {}
    return {k: v for k, v in c.items() if k != "mark"} if c.get("mark") == _same_netlist(name) else {}


def floor_plan(netlist):
    """what the netlist says about its layout, in comments:
      * rows: XC1 XM1 XM2 | XC2 XM3 XM4        devices of a row, left to right, bottom row first; devices that are not named are placed by the program
      * rows: %XM1 XM1.1 XM2.1 XM2.2 XM1.2 %XM1    XM1.2 is the second unit of XM1 (m=2), %XM1 an unused copy of it at the end of the row
      * split: XM1=2 XM2=2                     draws a device with 4 fingers as 2 units of 2 fingers, so that a pair can be interleaved
      * wide: vdd=4u vss=4u out=3u             nets that carry current get wider wires with more vias"""
    rows, wide, split = [], {}, {}
    for l in str(netlist).splitlines():
        m = re.match(r"\s*\*+\s*(rows|wide|split)\s*:\s*(.*)$", l, re.I)
        what = m.group(1).lower() if m else ""
        if what == "rows":
            rows += [r.split() for r in m.group(2).split("|") if r.split()]
        elif what == "wide":
            wide.update({k.lower(): float(v) for k, v in re.findall(r"([\w.]+)\s*=\s*(\d*\.?\d+)\s*u?m?\b", m.group(2))})
        elif what == "split":
            split.update({k.lower(): int(v) for k, v in re.findall(r"([\w.]+)\s*=\s*(\d+)", m.group(2))})
    return dict({"rows": rows, "wide": wide}, **({"split": split} if split else {}))


def split_netlist(netlist, split, proc=None):
    """the netlist with devices drawn as several equal units: width and fingers divided, multiplier multiplied. The circuit stays the same."""
    split = {k.lower(): int(v) for k, v in (split or {}).items() if int(v) > 1}
    if not split:
        return netlist
    proc, params, out, seen = proc or cproc.IHP, spice_params(netlist), [], set()
    for l in spice_lines(netlist):
        name, k = l.split()[0], split.get(l.split()[0])
        if not k:
            out.append(l)
            continue
        kind = [x for x in l.split()[1:] if "=" not in x][-1:]
        dev = cproc.device(proc, kind[0]) if kind else None
        if not dev or dev.get("type") not in ("nmos", "pmos"):
            raise ValueError(f"{name} is not a transistor: only transistors can be split into units (give a capacitor or resistor a multiplier instead)")
        pm = dev.get("params") or {}
        kv = {q.lower(): v for q, v in re.findall(r"([A-Za-z_]\w*)\s*=\s*('[^']*'|\{[^}]*\}|\S+)", l)}
        w, ng, m = (str(pm.get(q) or "").lower() for q in ("w", "fingers", "mult"))
        fingers = int(round(spice_eval(kv[ng], params))) if ng in kv else 1
        mult = int(round(spice_eval(kv[m], params))) if m in kv else 1
        if fingers % k:
            raise ValueError(f"{name} has {fingers} finger(s): it cannot be split into {k} equal units. Give it a number of fingers that {k} divides.")
        if not ng or not m:
            raise ValueError(f"the process has no name for the {'fingers' if not ng else 'multiplier'} of {kind[0]}")
        width = spice_eval(kv[w], params) / k

        def put(text, key, val):
            pat = r"(?i)(?<![\w])" + re.escape(key) + r"\s*=\s*('[^']*'|\{[^}]*\}|\S+)"
            return re.sub(pat, lambda _: f"{key}={val}", text) if re.search(pat, text) else text + f" {key}={val}"
        out.append(put(put(put(l, w, "%.6gu" % (width * 1e6)), ng, fingers // k), m, mult * k))
        seen.add(name)
    lost = sorted(set(split) - seen)
    if lost:
        raise ValueError("split names a device that is not in the netlist: " + ", ".join(lost))
    notes = [l for l in str(netlist).replace("\r", "").split("\n") if l.lstrip().startswith("*")]       # "* digital:" and the like
    return "\n".join(notes + out) + "\n"


def _floor_spec(b):
    """netlist and floor plan -> (process, flat netlist, netlist with the split devices, what the generator draws)"""
    netlist = str(b.get("netlist") or "")
    if not netlist.strip() or len(netlist) > MAX_NETLIST:
        raise ValueError("no netlist to draw" if not netlist.strip() else "the netlist is too large for this tool")
    proc = cproc.get(DATA, b.get("process"))
    if (proc.get("layout") or {}).get("generator") not in ("ihp-pcells", "rules"):
        raise ValueError(f"the process {proc['id']} has no layout generator yet: its profile needs layout.generator")
    plan = floor_plan(netlist)
    split = b["split"] if isinstance(b.get("split"), dict) else plan.get("split")
    drawn = split_netlist(netlist, split, proc)
    f = analog_flatten(drawn, b.get("top"), proc)
    if f["problems"]:
        raise ValueError(" ".join(f["problems"]))
    if not re.fullmatch(r"[a-z_]\w{0,40}", f["top"]):
        raise ValueError("the block's name must be a plain word")
    rows = [[str(n) for n in r] for r in b["rows"] if isinstance(r, list)] if isinstance(b.get("rows"), list) else plan["rows"]
    # %xm1: an unused copy of one unit of xm1, all its pins on its body, so that the last real device sees the same neighbour as the others
    by, n = {d["name"]: d for d in f["devices"]}, 0
    for r in rows:
        for i, t in enumerate(r):
            if t[:1] != "%":
                continue
            of = t[1:].lower().partition(".")[0]
            d = by.get(of)
            if not d:
                raise ValueError("the floor plan names a device that is not in the netlist: " + t)
            if d["type"] not in ("nmos", "pmos"):
                raise ValueError(f"{t}: unused copies are drawn for transistors only")
            n += 1
            name = f"xdum{n}"
            while name in by:
                n += 1
                name = f"xdum{n}"
            f["devices"].append(dict(d, name=name, m=1, dummy=of, nets={k: d["nets"]["b"] for k in d["nets"]}))
            r[i] = name
    spec = {"top": f["top"], "pins": f["pins"], "devices": [dict(x, pcell=(cproc.device(proc, x["kind"]) or {}).get("pcell"), draw=(cproc.device(proc, x["kind"]) or {}).get("draw")) for x in f["devices"]]}
    nodraw = sorted({x["kind"] for x in spec["devices"] if not x["pcell"] and not x["draw"]})
    if nodraw:
        raise ValueError(f"the profile of {proc['id']} does not say how to draw: " + ", ".join(nodraw) + " (devices.<name>.draw)")
    if isinstance((proc.get("layout") or {}).get("layers"), dict) or isinstance((proc.get("layout") or {}).get("rules"), dict):
        spec["tech"] = {"layers": (proc.get("layout") or {}).get("layers") or {}, "rules": (proc.get("layout") or {}).get("rules") or {}}
    if rows:
        spec["rows"] = rows
    if plan["wide"]:
        spec["wide"] = plan["wide"]
    if b.get("gap"):
        spec["gap"] = max(3.0, min(50.0, float(b["gap"])))
    return proc, f, drawn, spec


def _drawn_info(d, name):
    """what the generator wrote about its drawing, or the reason why there is none"""
    try:
        info = json.loads(_read(os.path.join(d, "info.json"), "") or "")
    except ValueError:
        info = None
    if info and os.path.exists(os.path.join(d, name + ".gds")):
        return info, ""
    log = _plain(_read(os.path.join(d, "gen.log"), "") or "")
    why = next((l.strip() for l in reversed(log.splitlines()) if "Error" in l or "error" in l), log.strip()[-300:] or "no layout was written")
    return None, "The layout could not be drawn: " + re.sub(r"^.*?(RuntimeError|ValueError|Error):\s*", "", why)[:400]


def _tools_ready():
    e = _engine(True)
    if not e["ready"]:
        raise ValueError("the chip tools are not set up yet: press Set up first")
    if not e["analog"]:
        raise ValueError("the analog tools are not added yet: press Add the analog tools first")


def floor(b):
    """the floor plan without the checks, a few seconds: the real size and pin places of every device, for the floor plan editor.
    Nothing of a finished block is touched."""
    proc, f, _drawn, spec = _floor_spec(b)
    _tools_ready()
    if not _layout_lock.acquire(blocking=False):
        raise ValueError("a layout is already being made")
    try:
        import chiplayout
        d = os.path.join(DATA, "chip", "floor")
        shutil.rmtree(d, ignore_errors=True)
        os.makedirs(d)
        for n, t in (("gen.py", chiplayout.GEN), ("spec.json", json.dumps(spec))):
            with open(os.path.join(d, n), "w", encoding="utf-8", newline="\n") as fh:
                fh.write(t)
        cmd = f"export KLAYOUT_PATH={KL}; klayout -zz -r gen.py -rd spec=spec.json -rd out={f['top']}.gds -rd info=info.json > gen.log 2>&1; true"
        try:
            subprocess.run(_argv("cp-chip-layout", {"/work": d}, "/work", cmd, ANALOG_IMAGE), capture_output=True, timeout=180, creationflags=NO_WINDOW, env=dict(_env(), WSL_UTF8="1"))
        except subprocess.TimeoutExpired:
            if _engine()["how"] == "docker":
                _call(["kill", "cp-chip-layout"], 10)
            raise ValueError("the devices could not be measured in time")
        info, why = _drawn_info(d, f["top"])
        if not info:
            raise ValueError(why)
        return {"ok": True, "name": f["top"], "floor": floor_view(info, f)}
    finally:
        _layout_lock.release()


def virtuoso(b):
    """the devices of a block for the export to Cadence Virtuoso (js/chipvirtuoso.js), with split and unused devices when the process has a floor plan"""
    proc = cproc.get(DATA, b.get("process"))
    if (proc.get("layout") or {}).get("generator") in ("ihp-pcells", "rules"):
        f = _floor_spec(b)[1]
    else:
        f = analog_flatten(str(b.get("netlist") or ""), b.get("top"), proc)
        if f["problems"]:
            raise ValueError(" ".join(f["problems"]))
    out = []
    for d in f["devices"]:
        dev = cproc.device(proc, d["kind"]) or {}
        out.append(dict({k: d.get(k) for k in ("name", "kind", "type", "nets", "w", "l", "ng", "m", "b", "dummy") if d.get(k) is not None}, cell=dev.get("pcell") or d["kind"], param=dev.get("params") or {}))
    return {"top": f["top"], "pins": f["pins"], "digital": f["digital"], "devices": out, "cdl": analog_cdl(f, proc), "process": proc.get("name") or proc["id"], "library": proc.get("library") or ""}


def floor_view(info, f):
    """what the floor plan editor needs to know: the units with their size and pins, and the numbers of the drawing"""
    return {"units": info["units"], "rows": info["row_names"], "box": info["box"], "pins": f["pins"], "gap": info["gap"], "pitch": info["pitch"], "wire": info["wires"]["width"], "wide": info["wires"]["wide"],
            "devices": [{k: d.get(k) for k in ("name", "kind", "type", "nets", "w", "l", "ng", "m", "b", "dummy") if d.get(k) is not None} for d in f["devices"]]}


def layout(b):
    """netlist -> GDS, LEF, picture; DRC and LVS with the IHP decks. One at a time; about two minutes."""
    proc, f, drawn, spec = _floor_spec(b)
    netlist = str(b.get("netlist") or "")
    _tools_ready()
    if not _layout_lock.acquire(blocking=False):
        raise ValueError("a layout is already being made")
    try:
        import chiplayout
        name = f["top"]
        d = os.path.join(BLOCKS, name)
        shutil.rmtree(d, ignore_errors=True)
        os.makedirs(d)
        lay_ = proc.get("layout") or {}
        wcfg = dict(lay_.get("wires") or {}, layers=dict(chiplayout.LAYERS, **{k: list(v) for k, v in (lay_.get("layers") or {}).items() if isinstance(v, (list, tuple))}), texts=[["Metal3.text", "Metal3"], ["Metal4.text", "Metal4"]])
        if proc["id"] == "ihp-sg13g2":
            wcfg.setdefault("table", "/pdk/ihp-sg13g2/libs.tech/magic/ihp-sg13g2-extract.tech")
        pex = bool(wcfg.get("table") or wcfg.get("coeff"))
        for n, t in (("pex.py", chiplayout.PEX), ("pex.json", json.dumps(wcfg)), ("gen.py", chiplayout.GEN), ("render.py", chiplayout.RENDER), ("check.tcl", chiplayout.MAGIC), ("spec.json", json.dumps(spec)), (name + ".cdl", analog_cdl(f, proc)), (name + ".sp", netlist.replace("\r", ""))):
            with open(os.path.join(d, n), "w", encoding="utf-8", newline="\n") as fh:
                fh.write(t)
        checks = proc.get("checks") or {}
        tool = {k: (checks.get(k) or {}).get("tool") or "" for k in ("drc", "lvs")}
        drc = b.get("drc") is not False and bool(tool["drc"])
        ihp_lvs, ihp_drc = tool["lvs"] == "klayout-ihp", drc and tool["drc"] == "klayout-ihp"
        cmd = (f"export KLAYOUT_PATH={KL}; T={KL}/tech; "
               f"klayout -zz -r gen.py -rd spec=spec.json -rd out={name}.gds -rd info=info.json > gen.log 2>&1 || exit 0; "
               f"klayout -zz -r render.py -rd gds={name}.gds -rd png={name}.png -rd lyp={LYP.get(proc["id"], LYP["ihp-sg13g2"])} -rd w=1500 -rd h=1200 > render.log 2>&1; "
               + (f"klayout -b -r pex.py -rd gds={name}_pex.gds -rd top={name} -rd spec=pex.json -rd out=caps.json > pex.log 2>&1; " if pex else "")
               + (f"klayout -b -r $T/lvs/sg13g2.lvs -rd input=/work/{name}.gds -rd topcell={name} -rd schematic=/work/{name}.cdl -rd report=/work/lvs.lvsdb "
                  f"-rd target_netlist=/work/{name}_extracted.cir -rd run_mode=flat -rd combine_devices=true -rd top_lvl_pins=true > lvs.log 2>&1; " if ihp_lvs else "")
               + (f"python3 $T/drc/run_drc.py --path=/work/{name}.gds --topcell={name} --run_dir=/work/drc --no_density --mp=4 > drc.log 2>&1; " if ihp_drc else "") + open_checks(name, checks, tool, drc) + "true")
        t0 = time.time()
        try:
            subprocess.run(_argv("cp-chip-layout", {"/work": d}, "/work", cmd, ANALOG_IMAGE), capture_output=True, timeout=1500, creationflags=NO_WINDOW, env=dict(_env(), WSL_UTF8="1"))
        except subprocess.TimeoutExpired:
            if _engine()["how"] == "docker":
                _call(["kill", "cp-chip-layout"], 10)
            raise ValueError("the layout did not finish in time")
        except OSError as ex:
            raise ValueError(str(ex))
        info, why = _drawn_info(d, name)
        if not info:
            return {"ok": False, "error": why, "seconds": round(time.time() - t0, 1)}
        with open(os.path.join(d, name + ".lef"), "w", encoding="utf-8", newline="\n") as fh:
            fh.write(analog_lef(info, f.get("digital"), (proc.get("layout") or {}).get("lef")))
        # a process checked with Calibre: run it where the profile says, on the files just written
        ext = cproc.run_checks(checks, d, os.path.join(d, name + ".gds"), name, os.path.join(d, name + ".cdl"), [k for k in ("drc", "lvs") if tool[k] == "calibre" and (k == "lvs" or drc)], no_window=NO_WINDOW) if "calibre" in tool.values() else {}
        lvs_log = _plain(_read(os.path.join(d, "lvs.log"), "") or "")
        lvs = {"match": "Netlists match" in lvs_log and "don't match" not in lvs_log, "ran": "LVS Total Run time" in lvs_log or "Netlists" in lvs_log}
        if "lvs" in ext:
            lvs = {"match": ext["lvs"]["match"], "ran": ext["lvs"]["ran"], "log": ext["lvs"]["log"], "tool": "Calibre"}
        elif tool["lvs"] == "netgen":
            rpt = _plain(_read(os.path.join(d, "lvs.rpt"), "") or "") + lvs_log
            lvs = {"match": "Circuits match uniquely" in rpt and "Property errors" not in rpt and "failed pin matching" not in rpt, "ran": "Final result" in rpt or "Circuits match" in rpt, "tool": "Netgen"}
            if not lvs["match"]:
                lvs["log"], lvs["extracted"] = rpt[-2500:], "\n".join(l for l in (_read(os.path.join(d, "extracted.spice"), "") or "").splitlines() if not l.startswith("*"))[:6000]
        elif not tool["lvs"]:
            lvs = {"match": False, "ran": False, "log": "this process has no LVS in its profile (checks.lvs)"}
        elif not lvs["match"]:
            lvs["extracted"] = "\n".join(l for l in (_read(os.path.join(d, name + "_extracted.cir"), "") or "").splitlines() if not l.startswith("*"))[:6000]
            lvs["log"] = "\n".join(l.split(" : ", 1)[-1] for l in lvs_log.splitlines() if re.search(r"ERROR|WARN|mismatch|not match", l))[-1500:]
        res = {"ok": True, "name": name, "width": round(info["box"][2], 2), "height": round(info["box"][3], 2), "devices": info["devices"], "nets": info["nets"],
               "rows": info.get("row_names"), "floor": floor_view(info, f), "cdl": analog_cdl(f, proc), "pins": [p for p in f["pins"] if p in info["pins"]], "digital": f.get("digital") or {}, "lvs": lvs, "seconds": 0,
               "files": {k: os.path.join(d, name + x) for k, x in (("gds", ".gds"), ("lef", ".lef"), ("netlist", ".cdl"), ("png", ".png")) if os.path.exists(os.path.join(d, name + x))},
               "block": {"name": name, "gds": f"/blocks/{name}/{name}.gds", "lef": f"/blocks/{name}/{name}.lef", "spice": f"/blocks/{name}/{name}.cdl", "lib": f"/blocks/{name}/{name}.lib"}}
        if drc and "drc" in ext:
            for r_ in ext["drc"].get("rules") or []:
                for w_ in r_.get("where") or []:
                    w_["near"] = next((q[0] for q in info.get("where", []) if q[1] - 1 <= w_["x"] <= q[3] + 1 and q[2] - 1 <= w_["y"] <= q[4] + 1), "the wiring")
            res["drc"] = dict(ext["drc"], density_checked=True)
        elif drc and tool["drc"] == "magic":
            skip = set((checks.get("drc") or {}).get("skip") or [])
            res["drc"] = _magic_drc(d, info)
            res["drc"]["rules"] = [r for r in res["drc"]["rules"] if r["rule"] not in skip]
            if (checks.get("drc") or {}).get("deck"):        # the foundry's KLayout deck as a second opinion: both have to pass
                rep = os.path.join(d, "deck.lyrdb")
                done = os.path.isfile(rep) and "</report-database>" in (_read(rep, "") or "")[-200:]
                res["drc"]["rules"] += [dict(r, deck="KLayout") for r in (_drc_report(rep, info, 8) if done else [])]
                if not done:
                    res["drc"].update(ran=False, log="the KLayout deck did not finish: " + _plain(_read(os.path.join(d, "deck.log"), "") or "")[-700:])
            res["drc"]["count"] = sum(r["count"] for r in res["drc"]["rules"])
        elif drc:
            rep = next((os.path.join(d, "drc", n) for n in (os.listdir(os.path.join(d, "drc")) if os.path.isdir(os.path.join(d, "drc")) else []) if n.endswith("_full.lyrdb")), "")
            dlog = _read(os.path.join(d, "drc.log"), "") or ""
            rules = _drc_report(rep, info) if rep else []
            res["drc"] = {"ran": bool(rep) or "No DRC violations" in dlog, "count": sum(r["count"] for r in rules), "rules": rules, "density_checked": False}
            if not res["drc"]["ran"]:
                res["drc"]["log"] = _plain(dlog)[-800:]
        res["process"] = proc["id"]
        res["checked"] = {"drc": tool["drc"] if drc else "", "lvs": tool["lvs"]}
        res["clean"] = bool(tool["lvs"] and lvs["match"] and (b.get("drc") is False or (drc and res["drc"]["ran"] and res["drc"]["count"] == 0)))
        res["wires"] = {"ok": False, "why": "this process has no wire values in its profile (layout.wires)"}
        pin_caps = {}
        if pex:
            try:
                caps = json.loads(_read(os.path.join(d, "caps.json"), "") or "")["caps"]
                devs_ = proc.get("devices") or {}
                wi = dict(info["wires"], pins={k: [str(x) for x in v.get("pins") or []] for k, v in devs_.items() if isinstance(v, dict)}, m={k: str((v.get("params") or {}).get("mult") or "m").lower() for k, v in devs_.items() if isinstance(v, dict)})
                gnd = next((p_ for p_ in f["pins"] if A_PORTS.get(p_) == "vss"), "0")
                text, rows_ = wire_netlist(drawn, name, wi, caps, gnd, wcfg)
                with open(os.path.join(d, name + "_wires.sp"), "w", encoding="utf-8", newline="\n") as fh:
                    fh.write(text)
                res["wires"] = {"ok": True, "nets": rows_[:40]}
                pin_caps = {r_["net"]: r_["c"] for r_ in rows_}
            except (ValueError, KeyError, StopIteration) as ex:
                res["wires"] = {"ok": False, "why": "the wiring could not be measured: " + str(ex)[:160] + " " + _plain(_read(os.path.join(d, "pex.log"), "") or "")[-200:]}
        with open(os.path.join(d, name + ".lib"), "w", encoding="utf-8", newline="\n") as fh:
            fh.write(analog_lib(name, res["pins"], res["digital"], res["width"] * res["height"], proc.get("supply"), pin_caps))
        res["files"]["lib"] = os.path.join(d, name + ".lib")
        p = res["files"].get("png")
        if p and b.get("picture") is not False and os.path.getsize(p) < 3_000_000:
            with open(p, "rb") as fh:
                res["picture"] = "data:image/png;base64," + base64.b64encode(fh.read()).decode()
        res["seconds"] = round(time.time() - t0, 1)
        with open(os.path.join(d, "result.json"), "w", encoding="utf-8") as fh:
            json.dump({k: v for k, v in res.items() if k != "picture"}, fh)
        return res
    finally:
        _layout_lock.release()


def open_checks(name, checks, tool, drc):
    """the commands for DRC with Magic and LVS with Netgen, for processes that name them in their profile"""
    magic, net = drc and tool["drc"] == "magic", tool["lvs"] == "netgen"
    if not magic and not net:
        return ""
    ok = lambda v: re.sub(r"[^\w./()-]", "", str(v or ""))
    q = checks.get("drc") or {}
    return (f"PDK_ROOT=/pdk GDS={name}.gds TOP={name} DRC={1 if magic else 0} STYLE='{ok(q.get('style') or 'drc(full)')}' timeout 900 magic -dnull -noconsole -rcfile {ok(q.get('rc'))} check.tcl > magic.log 2>&1 < /dev/null; "
            + (f"timeout 900 klayout -b -r {ok(q['deck'])} -rd input={name}.gds -rd topcell={name} -rd top_cell={name} -rd report=/work/deck.lyrdb -rd thr=4 {re.sub(r'[^ \w./=-]', '', str(q.get('deck_args') or ''))} > deck.log 2>&1; " if magic and q.get("deck") else "")
            + (f"cp {name}.cdl source.spice; netgen -batch lvs 'extracted.spice {name}' 'source.spice {name}' {ok((checks.get('lvs') or {}).get('setup'))} lvs.rpt > lvs.log 2>&1; " if net else ""))


def _magic_drc(d, info):
    """what check.tcl wrote -> the same list as _drc_report"""
    text, rules = _read(os.path.join(d, "drc.txt"), "") or "", []
    for l in text.splitlines():
        w = l.split("\t")
        if w[0] == "RULE" and len(w) > 2:
            m = re.search(r"\(([^()]*)\)\s*$", w[2])
            rules.append({"rule": (m.group(1) if m else w[2])[:60], "text": w[2][:200], "count": int(w[1]), "where": []})
        elif w[0] == "AT" and rules and len(w) > 2:
            x, y = round(float(w[1]), 2), round(float(w[2]), 2)
            rules[-1]["where"].append({"x": x, "y": y, "near": next((q[0] for q in info.get("where", []) if q[1] - 1 <= x <= q[3] + 1 and q[2] - 1 <= y <= q[4] + 1), "the wiring")})
    ran = text.rstrip().endswith("END")
    return {"ran": ran, "count": sum(r["count"] for r in rules), "rules": rules, "density_checked": False, **({} if ran else {"log": _plain(_read(os.path.join(d, "magic.log"), "") or "")[-800:]})}


def check_layout(b):
    """DRC and LVS of a layout file with the checks of a process profile (Calibre): {process, gds (a file on this PC), top, netlist (text) or netlist_file}.
    For a process whose layout was drawn elsewhere, or to re-check a block."""
    proc = cproc.get(DATA, b.get("process"))
    checks = proc.get("checks") or {}
    if not any((checks.get(k) or {}).get("tool") == "calibre" for k in ("drc", "lvs")):
        raise ValueError(f"the process {proc['id']} has no Calibre checks in its profile (checks.drc, checks.lvs)")
    gds, top = str(b.get("gds") or ""), str(b.get("top") or "")
    if not os.path.isfile(gds) or not gds.lower().endswith((".gds", ".gds2", ".oas", ".gdsii")):
        raise ValueError("name the layout file (GDS) on this PC")
    if not re.fullmatch(r"[A-Za-z_]\w{0,60}", top):
        raise ValueError("name the top cell")
    d = os.path.join(DATA, "chip", "checks", top)
    shutil.rmtree(d, ignore_errors=True)
    os.makedirs(d)
    g2 = os.path.join(d, top + os.path.splitext(gds)[1].lower())
    shutil.copyfile(gds, g2)
    net = os.path.join(d, top + ".cdl")
    text = str(b.get("netlist") or "")
    if not text and b.get("netlist_file") and os.path.isfile(str(b["netlist_file"])):
        text = _read(str(b["netlist_file"]), "") or ""
    with open(net, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(text)
    what = [k for k in ("drc", "lvs") if (checks.get(k) or {}).get("tool") == "calibre" and (k == "drc" or text.strip())]
    t0 = time.time()
    res = cproc.run_checks(checks, d, g2, top, net, what, no_window=NO_WINDOW)
    drc, lvs = res.get("drc"), res.get("lvs")
    return {"ok": True, "process": proc["id"], "top": top, "drc": drc, "lvs": lvs, "folder": d, "seconds": round(time.time() - t0, 1),
            "clean": bool((not drc or (drc["ran"] and drc["count"] == 0)) and (not lvs or (lvs["ran"] and lvs["match"])) and (drc or lvs))}


GDS_TOP = """import pya
ly = pya.Layout()
ly.read(gds)                           # noqa: F821
tops = sorted(ly.top_cells(), key=lambda c: -c.bbox().area())
names = [c.name for c in ly.each_cell()]
t = want if want in names else (tops[0].name if tops else "")      # noqa: F821
b = ly.cell(t).bbox() if t else pya.Box()
open("top.txt", "w").write(t)
open("top.json", "w").write('{"top": "%s", "width": %.3f, "height": %.3f, "cells": %d}' % (t, b.width() * ly.dbu, b.height() * ly.dbu, len(names)))
"""
_gds_lock = threading.Lock()


def _gds_size(path):
    """[width, height] in µm of the top cell of a GDS on this PC (read by KLayout in the tools' Linux); None when the tools are not ready"""
    if not _engine(True)["ready"]:
        return None
    script = ("cat > /tmp/size.py <<'EOF'\nimport pya\nl = pya.Layout()\nl.read('/g/" + os.path.basename(path) + "')\nb = l.top_cell().dbbox()\nprint('SIZE', round(b.width(), 4), round(b.height(), 4))\nEOF\nklayout -zz -r /tmp/size.py")
    try:
        r = subprocess.run(_argv("cp-chip-gdssize", {"/g": os.path.dirname(os.path.abspath(path))}, "/tmp", script), capture_output=True, text=True, timeout=300, creationflags=NO_WINDOW, env=_env())
        m = re.search(r"SIZE ([\d.]+) ([\d.]+)", r.stdout or "")
        return [float(m.group(1)), float(m.group(2))] if m else None
    except (OSError, subprocess.SubprocessError):
        return None


def check_gds(b):
    """the layout rules of an open process on a layout made elsewhere (Innovus, IC Compiler II, Virtuoso ...):
    {process, gds (a file on this PC) or data (base64), top} -> {clean, count, rules, top, width, height, seconds}. DRC only: no LVS, no density."""
    proc = cproc.get(DATA, b.get("process"))
    pid, q = proc["id"], (proc.get("checks") or {}).get("drc") or {}
    if pid not in ("sky130A", "gf180mcuD", "ihp-sg13g2"):
        raise ValueError("this check has the rule decks of the open processes only (SkyWater, GlobalFoundries, IHP)")
    _tools_ready()
    top = str(b.get("top") or "")
    if top and not re.fullmatch(r"[A-Za-z_][\w$]{0,80}", top):
        raise ValueError("the name of the top cell has a character that cannot be used")
    if not _gds_lock.acquire(blocking=False):
        raise ValueError("a layout check is already running")
    try:
        d = os.path.join(DATA, "chip", "checks", "import")
        shutil.rmtree(d, ignore_errors=True)
        os.makedirs(d)
        g = os.path.join(d, "in.gds")
        if b.get("data"):
            raw = base64.b64decode(str(b["data"]))
            if len(raw) > 250_000_000:
                raise ValueError("the layout file is too large for this check")
            with open(g, "wb") as fh:
                fh.write(raw)
        else:
            src = str(b.get("gds") or "")
            if not os.path.isfile(src) or not src.lower().endswith((".gds", ".gds2", ".gdsii", ".oas")):
                raise ValueError("name the layout file (GDS) on this PC")
            shutil.copyfile(src, g)
        with open(os.path.join(d, "top.py"), "w", encoding="utf-8", newline="\n") as fh:
            fh.write(GDS_TOP)
        ok = lambda v: re.sub(r"[^ \w./=()-]", "", str(v or ""))
        if pid == "ihp-sg13g2":
            run = f"export KLAYOUT_PATH={KL}; timeout 3000 python3 {KL}/tech/drc/run_drc.py --path=/work/in.gds --topcell=$TOP --run_dir=/work/drc --no_density --mp=4 > drc.log 2>&1; "
        else:
            run = f"timeout 3000 klayout -b -r {ok(q.get('deck'))} -rd input=in.gds -rd topcell=$TOP -rd top_cell=$TOP -rd report=/work/deck.lyrdb -rd thr=4 {ok(q.get('deck_args'))} > drc.log 2>&1; "
        cmd = f"klayout -b -r top.py -rd gds=in.gds -rd want={top or '-'} > top.log 2>&1; TOP=$(cat top.txt); test -n \"$TOP\" || exit 0; " + run + "true"
        t0 = time.time()
        try:
            subprocess.run(_argv("cp-chip-gdscheck", {"/work": d}, "/work", cmd, ANALOG_IMAGE), capture_output=True, timeout=3200, creationflags=NO_WINDOW, env=dict(_env(), WSL_UTF8="1"))
        except subprocess.TimeoutExpired:
            if _engine()["how"] == "docker":
                _call(["kill", "cp-chip-gdscheck"], 10)
            raise ValueError("the check did not finish in time")
        except OSError as ex:
            raise ValueError(str(ex))
        try:
            info = json.loads(_read(os.path.join(d, "top.json"), "") or "{}")
        except ValueError:
            info = {}
        if not info.get("top"):
            raise ValueError("this file could not be read as a layout: " + _plain(_read(os.path.join(d, "top.log"), "") or "")[-300:])
        rep = os.path.join(d, "deck.lyrdb") if pid != "ihp-sg13g2" else next((os.path.join(d, "drc", n) for n in (os.listdir(os.path.join(d, "drc")) if os.path.isdir(os.path.join(d, "drc")) else []) if n.endswith("_full.lyrdb")), "")
        log = _plain(_read(os.path.join(d, "drc.log"), "") or "")
        ran = bool(rep) and os.path.isfile(rep)
        rules = [{k: v for k, v in r.items() if k != "where"} | {"where": [{"x": w["x"], "y": w["y"]} for w in r["where"]]} for r in (_drc_report(rep, {}, 5) if ran else [])]
        res = {"ok": True, "process": pid, "top": info["top"], "width": info.get("width"), "height": info.get("height"), "cells": info.get("cells"), "ran": ran, "count": sum(r["count"] for r in rules), "rules": rules[:60],
               "seconds": round(time.time() - t0, 1), "folder": d, "not_checked": ["LVS (no netlist is compared)", "metal density", "antenna"]}
        res["clean"] = ran and res["count"] == 0
        if not ran:
            res["log"] = log[-800:]
        return res
    finally:
        _gds_lock.release()


def layout_file(b):
    """a file of a finished block for the page: {name, kind: gds | lef | netlist | png} -> {name, data (base64)}"""
    name, kind = str(b.get("name") or ""), str(b.get("kind") or "")
    ext = {"gds": ".gds", "lef": ".lef", "netlist": ".cdl", "png": ".png", "lib": ".lib"}.get(kind)
    if not re.fullmatch(r"[a-z_]\w{0,40}", name) or not ext:
        raise ValueError("unknown file")
    p = os.path.join(BLOCKS, name, name + ext)
    if not os.path.exists(p) or os.path.getsize(p) > MAX_FILE:
        raise ValueError("this block has no such file (make the layout first)")
    with open(p, "rb") as fh:
        return {"name": name + ext, "data": base64.b64encode(fh.read()).decode()}


# what each folder or file of an export is, for its README: (folder, text)
EXPORT_TEXT = [("gds", "the layout"), ("lef", "outline and pins, to use this design as a block in a larger one"), ("def", "placement and wires"), ("netlist", "gate netlist: .nl.v without supply pins, .pnl.v with them; .spice: transistor netlist from the layout; .cdl: LVS netlist; .sp: the simulated circuit"),
               ("verilog", "the Verilog you wrote (for an analog block: an empty module with its pins)"), ("timing", "liberty (.lib), constraints (.sdc), delays (.sdf) and wire parasitics (.spef)"), ("database", "OpenROAD database (.odb) and Magic layout (.mag)"),
               ("picture", "picture of the layout"), ("reports", "DRC, LVS, antenna, density and timing results, all figures, the log and the settings"), ("blocks", "your own blocks inside this design"), ("bondpads", "the bond pads of the chip")]


def export_all(b):
    """every file of one design as a zip: {id} = a digital build, {block} = a finished analog block -> {name, b64, files}"""
    import io
    import zipfile
    got, notes = {}, []                 # name in the zip -> path on disk, or bytes

    def add(folder, path, name=None):
        if os.path.isfile(path) and os.path.getsize(path):
            got.setdefault(folder + "/" + (name or os.path.basename(path)), path)

    def add_block(name, at):
        d = os.path.join(BLOCKS, name)
        for ext, folder in ((".gds", "gds"), (".lef", "lef"), (".cdl", "netlist"), (".sp", "netlist"), ("_extracted.cir", "netlist"), (".png", "picture"), (".lib", "timing"), ("_wires.sp", "netlist")):
            add(at + folder, os.path.join(d, name + ext))
        for n in ("lvs.log", "lvs.rpt", "drc.log", "result.json", "extracted.spice"):
            add(at + ("netlist" if n.endswith(".spice") else "reports"), os.path.join(d, n))
        try:
            r = json.loads(_read(os.path.join(d, "result.json"), "") or "{}")
        except ValueError:
            r = {}
        if r.get("pins"):
            got[at + f"verilog/{name}.v"] = ("(* blackbox *)\nmodule %s (%s);\nendmodule\n" % (name, ", ".join(((r.get("digital") or {}).get(p) or "inout") + " wire " + p for p in r["pins"]))).encode()
        return r

    if b.get("block"):
        top = str(b["block"])
        if not re.fullmatch(r"[a-z_]\w{0,40}", top) or not os.path.isfile(os.path.join(BLOCKS, top, top + ".gds")):
            raise ValueError("this block has no layout yet: make the layout first")
        r = add_block(top, "")
        if not r.get("clean"):
            notes.append("The last check of this layout was not clean: see reports/result.json.")
        notes.append("The timing library (.lib) holds the pins and their loads, no delays.")
    else:
        jid = str(b.get("id") or "")
        d = _dir(jid)
        if not os.path.isdir(d):
            raise ValueError("unknown build")
        if _job_state(jid) == "running":
            raise ValueError("the build is still running: export it when it is finished")
        run, m = os.path.join(d, "runs", "run"), _meta(jid)
        top, fin = str(m.get("top") or "chip"), os.path.join(run, "final")
        for sub, folder in (("gds", "gds"), ("lef", "lef"), ("def", "def"), ("nl", "netlist"), ("pnl", "netlist"), ("spice", "netlist"), ("lib", "timing"), ("sdc", "timing"), ("sdf", "timing"), ("spef", "timing"), ("odb", "database"), ("mag", "database"), ("render", "picture"), ("vh", "verilog")):
            root = os.path.join(fin, sub)
            for base, _dirs, names in os.walk(root):
                for n in names:
                    add(folder, os.path.join(base, n))
        for kind, folder in (("gds", "gds"), ("def", "def"), ("netlist", "netlist"), ("png", "picture")):      # a build that stopped early has no final folder
            if not any(k.startswith(folder + "/") for k in got):
                p = _find(jid, kind)
                if p:
                    add(folder, p)
        for base, _dirs, names in os.walk(os.path.join(d, "src")):
            for n in names:
                add("verilog", os.path.join(base, n), os.path.relpath(os.path.join(base, n), os.path.join(d, "src")).replace(os.sep, "/"))
        for n in os.listdir(os.path.join(d, "ip")) if os.path.isdir(os.path.join(d, "ip")) else []:
            if n.endswith((".gds", ".lef")):
                add("bondpads", os.path.join(d, "ip", n))
        for n in ("metrics.json", "metrics.csv"):
            add("reports", os.path.join(fin, n))
        add("reports", os.path.join(d, "log.txt"), "build.log")
        add("reports", os.path.join(d, "config.json"), "librelane.json")
        for st in _steps(jid):                                     # a later check of the same kind replaces an earlier one
            p = os.path.join(run, st)
            if "stapostpnr" in st and os.path.isfile(os.path.join(p, "summary.rpt")):
                got["reports/timing_summary.rpt"] = os.path.join(p, "summary.rpt")
            rep = os.path.join(p, "reports")
            for n in sorted(os.listdir(rep)) if os.path.isdir(rep) and re.search(r"drc|lvs|antenna|density|xor", st) else []:
                f = os.path.join(rep, n)
                if os.path.isfile(f) and 0 < os.path.getsize(f) < 30_000_000:
                    got["reports/" + n] = f
        for name in sorted(set(re.findall(r"/blocks/(\w+)/", _read(os.path.join(d, "config.json"), "") or ""))):
            add_block(name, f"blocks/{name}/")
        if not any(k.startswith("gds/") for k in got):
            notes.append("This build did not reach a layout, so there is no GDS.")
        if not any(k.startswith("lef/") for k in got):
            notes.append("There is no LEF: " + ("a full chip with pads is not placed inside another design." if m.get("full") else "this build made none."))
    for n, t in list((b.get("extra") or {}).items())[:60]:          # files the page holds itself: testbench, constraints
        n = str(n).replace("\\", "/")
        if re.fullmatch(r"[\w-][\w.-]*(/[\w-][\w.-]*){0,2}", n) and isinstance(t, str) and len(t) < 5_000_000:
            got.setdefault(n, t.encode())
    if not got:
        raise ValueError("there are no files to export")
    size = sum(len(v) if isinstance(v, bytes) else os.path.getsize(v) for v in got.values())
    if size > 4 * MAX_FILE:
        raise ValueError(f"the files are too large for one download ({size // 1_000_000} MB)")
    have = {k.split("/")[0] for k in got}
    got["README.txt"] = (f"{top}: all files of this design. Made by ChipPilot (CircuitPilot), {time.strftime('%Y-%m-%d')}.\n\n" + "".join(f"{k + '/':<12}{t}\n" for k, t in EXPORT_TEXT if k in have) + ("\n" + "\n".join(notes) + "\n" if notes else "")).encode()
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED, compresslevel=5) as z:
        for n in sorted(got):
            if isinstance(got[n], bytes):
                z.writestr(f"{top}/{n}", got[n])
            else:
                z.write(got[n], f"{top}/{n}")
    if buf.tell() > MAX_FILE:
        raise ValueError(f"the zip is too large to send ({buf.tell() // 1_000_000} MB)")
    return {"name": top + "-all-files.zip", "b64": base64.b64encode(buf.getvalue()).decode(), "size": buf.tell(), "files": sorted(got), "notes": notes}


def blocks(b=None):
    """the finished analog blocks on this PC: [{name, width, height, clean, pins}], and the netlist of those named in b["netlists"]"""
    want = [str(n) for n in (b or {}).get("netlists") or []]
    out = []
    for n in sorted(os.listdir(BLOCKS)) if os.path.isdir(BLOCKS) else []:
        try:
            r = json.loads(_read(os.path.join(BLOCKS, n, "result.json"), "") or "")
            out.append({"name": r["name"], "width": r["width"], "height": r["height"], "clean": r.get("clean"), "pins": r.get("pins"), "block": r.get("block"), "checks": _checks(n), **({"netlist": _read(os.path.join(BLOCKS, n, n + ".sp"), "") or ""} if r["name"] in want else {})})
        except (ValueError, KeyError):
            pass
    return {"blocks": out}


# ---------- the IP library: finished blocks kept with their versions, on this PC only ----------
# DATA/chip/ip/<name>/<version>/ holds the files of one version and meta.json. Nothing here is uploaded.
IP = os.path.join(DATA, "chip", "ip")
IP_NAME, IP_VER = r"[A-Za-z_]\w{0,40}", r"v\d{1,4}"
IP_FILES = (".gds", ".lef", ".lib", ".cdl", ".sp", "_wires.sp", "_extracted.cir", ".png", ".v")


def _ip_meta(name, ver):
    try:
        return json.loads(_read(os.path.join(IP, name, ver, "meta.json"), "") or "")
    except ValueError:
        return None


def _ip_hash(path):
    h = hashlib.sha256()
    try:
        with open(path, "rb") as fh:
            for chunk in iter(lambda: fh.read(1 << 20), b""):
                h.update(chunk)
    except OSError:
        return ""
    return h.hexdigest()[:16]


def ip_list(b=None):
    """the library: {items: [{name, versions: [meta, newest first]}], folder}"""
    out = []
    for n in sorted(os.listdir(IP)) if os.path.isdir(IP) else []:
        if not re.fullmatch(IP_NAME, n):
            continue
        vs = [m for v in sorted(os.listdir(os.path.join(IP, n)), key=lambda x: -int(x[1:]) if re.fullmatch(IP_VER, x) else 0) if re.fullmatch(IP_VER, v) for m in [_ip_meta(n, v)] if m]
        if vs:
            out.append({"name": n, "versions": vs})
    return {"items": out, "folder": IP}


def ip_save(b):
    """keep a finished block as a new version: {block} an analog block with a layout, or {id} a core-block build with a LEF.
    Optional: notes, tags, process, stub (the empty Verilog module of a digital block), results (figures to keep with it)."""
    files, meta = {}, {}
    if b.get("block"):
        name = str(b["block"])
        d = os.path.join(BLOCKS, name)
        if not re.fullmatch(r"[a-z_]\w{0,40}", name) or not os.path.isfile(os.path.join(d, name + ".gds")):
            raise ValueError("this block has no layout yet: make the layout first")
        try:
            r = json.loads(_read(os.path.join(d, "result.json"), "") or "{}")
        except ValueError:
            r = {}
        for ext in IP_FILES:
            if os.path.isfile(os.path.join(d, name + ext)):
                files[name + ext] = os.path.join(d, name + ext)
        meta = {"kind": "analog", "process": r.get("process") or str(b.get("process") or ""), "width": r.get("width"), "height": r.get("height"), "clean": bool(r.get("clean")), "pins": r.get("pins") or [], "digital": r.get("digital") or {},
                "devices": r.get("devices"), "checks": _checks(name)}
    else:
        jid = str(b.get("id") or "")
        m = _meta(jid) if os.path.isdir(_dir(jid)) else {}
        if not m or _job_state(jid) != "done":
            raise ValueError("save a build that has finished")
        if m.get("full"):
            raise ValueError("a full chip with pads is not a block for another chip: build the core block")
        name = str(m.get("top") or "")
        lef, gds = _find(jid, "lef"), _find(jid, "gds")
        if not re.fullmatch(IP_NAME, name) or not lef or not gds:
            raise ValueError("this build has no LEF and GDS: build to the end first")
        files = {name + ".gds": gds, name + ".lef": lef}
        fin = os.path.join(_dir(jid), "runs", "run", "final", "lib")
        libs = sorted(os.path.join(base, n) for base, _d, ns in os.walk(fin) for n in ns if n.endswith(".lib"))
        lib = next((f for f in libs if re.search(r"nom_t", f)), libs[0] if libs else "")
        if lib:
            files[name + ".lib"] = lib
        nl = _find(jid, "netlist")
        if nl:
            files[name + ".nl.v"] = nl
        mt, lt = _metrics(jid), _read(lef, "") or ""
        size = re.search(r"SIZE\s+([\d.]+)\s+BY\s+([\d.]+)", lt)
        errs = [mt.get(k) for k in ("magic__drc_error__count", "klayout__drc_error__count", "design__lvs_error__count", "route__drc_errors") if mt.get(k) is not None]
        meta = {"kind": "digital", "process": m.get("pdk") or "", "width": float(size.group(1)) if size else None, "height": float(size.group(2)) if size else None, "clean": bool(errs) and not any(errs),
                "pins": [p for p in re.findall(r"^\s*PIN\s+(\S+)", lt, re.M) if not re.fullmatch(r"(?i)v(dd|ss|pwr|gnd|cc)\w*", p)], "digital": {}, "cells": mt.get("design__instance__count"), "clock_ns": m.get("period"), "scan": bool(m.get("scan")), "build": jid}
    stub = str(b.get("stub") or "")
    if stub and len(stub) < 100_000 and re.search(r"\bmodule\s+" + re.escape(name) + r"\b", stub):
        files[name + ".v"] = stub.encode()
    old = [v for v in (os.listdir(os.path.join(IP, name)) if os.path.isdir(os.path.join(IP, name)) else []) if re.fullmatch(IP_VER, v)]
    key = _ip_hash(files[name + ".gds"])
    same = next((v for v in old if (_ip_meta(name, v) or {}).get("gds_hash") == key), "")
    if same and not b.get("again"):
        raise ValueError(f"this layout is already in the library as {name} {same}")
    ver = "v%d" % (max([int(v[1:]) for v in old] or [0]) + 1)
    d = os.path.join(IP, name, ver)
    os.makedirs(d)
    for n, src in files.items():
        if isinstance(src, bytes):
            with open(os.path.join(d, n), "wb") as fh:
                fh.write(src)
        else:
            shutil.copyfile(src, os.path.join(d, n))
    res = b.get("results") if isinstance(b.get("results"), dict) else {}
    meta.update(name=name, version=ver, saved=time.strftime("%Y-%m-%d %H:%M"), notes=str(b.get("notes") or "")[:2000], tags=[str(t)[:30] for t in (b.get("tags") or [])][:12], files=sorted(files), gds_hash=key,
                results={str(k)[:40]: v for k, v in list(res.items())[:60] if isinstance(v, (int, float, str, bool))})
    with open(os.path.join(d, "meta.json"), "w", encoding="utf-8") as fh:
        json.dump(meta, fh, indent=1)
    return meta


def _ip_at(b):
    name, ver = str(b.get("name") or ""), str(b.get("version") or "")
    if not re.fullmatch(IP_NAME, name) or not re.fullmatch(IP_VER, ver) or not _ip_meta(name, ver):
        raise ValueError("there is no such block version in the library")
    return name, ver, os.path.join(IP, name, ver)


def ip_use(b):
    """bring a version back as the working block of this PC, so a chip can use it: -> {block, pins, digital, stub, ...}.
    A working layout that is in no version is not written over without replace: true."""
    name, ver, d = _ip_at(b)
    m = _ip_meta(name, ver)
    w = os.path.join(BLOCKS, name)
    cur = _ip_hash(os.path.join(w, name + ".gds")) if os.path.isfile(os.path.join(w, name + ".gds")) else ""
    known = {(_ip_meta(name, v) or {}).get("gds_hash") for v in os.listdir(os.path.join(IP, name)) if re.fullmatch(IP_VER, v)}
    if cur and cur not in known and not b.get("replace"):
        raise ValueError(f"the block {name} on this PC has a layout that is not in the library. Save it first, or it would be lost.")
    if cur != m.get("gds_hash"):
        os.makedirs(w, exist_ok=True)
        for n in m.get("files") or []:
            if os.path.isfile(os.path.join(d, n)) and re.fullmatch(r"[\w.-]+", n):
                shutil.copyfile(os.path.join(d, n), os.path.join(w, n))
        if m.get("kind") == "analog":           # what the rest of the tool reads about a working block
            with open(os.path.join(w, "result.json"), "w", encoding="utf-8") as fh:
                json.dump({"ok": True, "name": name, "width": m.get("width"), "height": m.get("height"), "clean": m.get("clean"), "pins": m.get("pins"), "digital": m.get("digital"), "process": m.get("process"), "devices": m.get("devices"),
                           "block": {"name": name, "gds": f"/blocks/{name}/{name}.gds", "lef": f"/blocks/{name}/{name}.lef", "spice": f"/blocks/{name}/{name}.cdl", "lib": f"/blocks/{name}/{name}.lib"}, "from_library": ver}, fh)
    has = lambda ext: os.path.isfile(os.path.join(w, name + ext))
    blk = {"name": name, "gds": f"/blocks/{name}/{name}.gds", "lef": f"/blocks/{name}/{name}.lef"}
    if has(".cdl"):
        blk["spice"] = f"/blocks/{name}/{name}.cdl"
    if has(".lib"):
        blk["lib"] = f"/blocks/{name}/{name}.lib"
    return dict(m, block=blk, stub=_read(os.path.join(d, name + ".v"), "") or "")


def ip_note(b):
    name, ver, d = _ip_at(b)
    m = _ip_meta(name, ver)
    if "notes" in b:
        m["notes"] = str(b.get("notes") or "")[:2000]
    if "tags" in b:
        m["tags"] = [str(t)[:30] for t in (b.get("tags") or [])][:12]
    with open(os.path.join(d, "meta.json"), "w", encoding="utf-8") as fh:
        json.dump(m, fh, indent=1)
    return m


def ip_remove(b):
    name, ver, d = _ip_at(b)
    shutil.rmtree(d)
    if not os.listdir(os.path.join(IP, name)):
        os.rmdir(os.path.join(IP, name))
    return {"removed": f"{name} {ver}"}


def ip_export(b):
    """one version as a zip: {name, b64, files}"""
    import io
    import zipfile
    name, ver, d = _ip_at(b)
    buf = io.BytesIO()
    names = sorted(n for n in os.listdir(d) if os.path.isfile(os.path.join(d, n)))
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED, compresslevel=5) as z:
        for n in names:
            z.write(os.path.join(d, n), f"{name}-{ver}/{n}")
    if buf.tell() > MAX_FILE:
        raise ValueError("the files are too large to send")
    return {"name": f"{name}-{ver}.zip", "b64": base64.b64encode(buf.getvalue()).decode(), "size": buf.tell(), "files": names}


# The files of SkyWater and GlobalFoundries come from the same place the digital flow takes them from, once, when the process is
# chosen (some 1.6 GB on disk each). The versions are the ones LibreLane 3.0.17 uses. IHP comes with the analog set-up.
PDK_FILES = {"sky130A": ("sky130", "8afc8346a57fe1ab7934ba5a6056ea8b43078e71"), "gf180mcuD": ("gf180mcu", "54435919abffb937387ec956209f9cf5fd2dfbee")}
_have_pdk = set()
_pdk_lock = threading.Lock()


def process_files(pid):
    """downloads the files of a built-in process if they are not on this PC yet"""
    if pid not in PDK_FILES or pid in _have_pdk or not _engine()["ready"]:
        return {"ready": pid in _have_pdk or pid not in PDK_FILES}
    with _pdk_lock:
        if pid not in _have_pdk:
            fam, ver = PDK_FILES[pid]
            cmd = f"[ -e /pdk/{pid}/libs.tech ] || {{ ciel enable --pdk-root /pdk --pdk-family {fam} {ver} 2>&1 | tail -c 1500; }}; [ -e /pdk/{pid}/libs.tech ] && echo PDK-READY"
            try:
                p = subprocess.run(_argv("cp-chip-pdk-" + fam, {}, "/", cmd), capture_output=True, timeout=1800, creationflags=NO_WINDOW, env=dict(_env(), WSL_UTF8="1"))
                out = p.stdout.decode("utf-8", "replace")
            except subprocess.TimeoutExpired:
                _call(["rm", "-f", "cp-chip-pdk-" + fam], 30)
                out = "it took longer than 30 minutes"
            if "PDK-READY" not in out:
                raise ValueError("The files of this process could not be downloaded. Check the internet connection and try again. " + _plain(out)[-300:].strip())
            _have_pdk.add(pid)
    return {"ready": True}


NEEDS_PDK = ("analog", "analog_spread", "analog_tune", "layout", "check_layout", "floor", "build")


def api(op, body=None):
    b = body or {}
    if op == "process_files":
        return process_files(b.get("process"))
    if op in NEEDS_PDK:
        process_files((b.get("pdk") or "sky130A") if op == "build" else b.get("process"))
    if op == "layout":
        return layout(b)
    if op == "floor":
        return floor(b)
    if op == "virtuoso":
        return virtuoso(b)
    if op == "export_all":
        return export_all(b)
    if op in ("ip_list", "ip_save", "ip_use", "ip_note", "ip_remove", "ip_export"):
        return {"ip_list": ip_list, "ip_save": ip_save, "ip_use": ip_use, "ip_note": ip_note, "ip_remove": ip_remove, "ip_export": ip_export}[op](b)
    if op == "layout_file":
        return layout_file(b)
    if op == "blocks":
        return blocks(b)
    if op == "check_layout":
        return check_layout(b)
    if op == "check_gds":
        process_files(b.get("process"))
        return check_gds(b)
    if op in ("pdk_scan", "pdk_import", "pdk_list", "pdk_remove", "pdk_models", "pdk_analog", "pdk_pads"):
        import chippdk
        if op == "pdk_list":
            return {"items": [chippdk.public(m) for m in chippdk.load(DATA).values()]}
        if op == "pdk_remove":
            return {"ok": chippdk.remove(DATA, str(b.get("name") or ""))}
        if op == "pdk_models":
            return chippdk.read_models(str(b.get("file") or ""))
        if op == "pdk_pads":                          # for the page on this PC: the pad ring of an imported process
            m = chippdk.load(DATA).get(str(b.get("name") or ""))
            return {"pads": chippdk.page_pads(m) if m else None}
        if op == "pdk_analog":
            return chippdk.analog_profile(DATA, b)
        folders = [str(x) for x in (b.get("folders") or []) if str(x).strip()][:20]
        if not folders:
            raise ValueError("give the folder that holds the files of the cell library")
        found = chippdk.scan(folders)
        picks = b.get("files") if isinstance(b.get("files"), dict) else {}
        for k in ("libs", "tech_lefs", "cell_lefs", "gds", "verilog", "netlists", "maps"):       # the user's own choice of what was found
            if isinstance(picks.get(k), list):
                found[k] = [p for p in found[k] if p in picks[k]]
        r = chippdk.plan(found, b.get("choices") if isinstance(b.get("choices"), dict) else None)
        r["problems"] = found["problems"] + r["problems"]
        r["found"] = {k: found[k] for k in ("libs", "tech_lefs", "cell_lefs", "gds", "verilog", "netlists", "maps")}
        pad_folders = [str(x) for x in (b.get("pad_folders") or []) if str(x).strip()][:20]
        pads = None
        if pad_folders and r["ok"]:                   # the IO library, the bond pad (a separate cell) and the ready seal ring
            pf = chippdk.scan(pad_folders)
            bf = chippdk.scan([str(x) for x in (b.get("bond_folders") or []) if str(x).strip()][:8]) if b.get("bond_folders") else None
            pc = dict(b.get("pad_choices") if isinstance(b.get("pad_choices"), dict) else {})
            seal = str(b.get("seal") or "").strip().strip('"')
            if seal and os.path.isfile(seal) and not pc.get("seal_size"):
                pc["seal_size"] = _gds_size(seal)
            pr = chippdk.plan_pads(pf, r["settings"], pc, bf, seal)
            r["pads"] = {"ok": pr["ok"], "problems": pf["problems"] + (bf["problems"] if bf else []) + pr["problems"], "notes": pr["notes"], "pads": pr["pads"],
                         "found": {k: len(pf[k]) for k in ("libs", "cell_lefs", "gds")}}
            pads = pr["pads"] if pr["ok"] else None
        if op == "pdk_import":
            if not r["ok"]:
                raise ValueError("this kit cannot be used yet: " + "; ".join(r["problems"][:4]))
            name = str(b.get("name") or "").strip()
            if name in PDKS:
                raise ValueError("this name belongs to a built-in process")
            if pad_folders and not pads:
                raise ValueError("the IO library cannot be used yet: " + "; ".join(r["pads"]["problems"][:4]))
            chippdk.write(DATA, name, r["settings"], pads)
            return {"ok": True, "name": name, "summary": dict(r["summary"], chip=bool(pads)), "notes": r["notes"] + (r.get("pads") or {}).get("notes", [])}
        return r
    if op == "processes":
        return {"processes": [cproc.public(p) for p in cproc.load(DATA).values()], "folder": cproc.folder(DATA)}
    if op == "process_template":
        return {"file": cproc.write_template(DATA), "folder": cproc.folder(DATA)}
    if op == "analog_setup":
        return analog_setup()
    if op == "analog":
        return analog(b)
    if op == "rtl":
        return rtl(b)
    if op == "analog_spread":
        return analog_spread(b)
    if op == "analog_tune":
        return analog_tune(b)
    if op == "analog_timing":
        return analog_timing(b)
    if op == "analog_check":
        return dict(analog_check(b.get("netlist"), b.get("top")), params=spice_params(b.get("netlist")))
    if op == "status":
        return status()
    if op == "setup":
        return setup()
    if op == "enable_wsl":
        return enable_wsl()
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
    if op == "equiv":
        return equiv(b)
    if op == "cdc":
        return cdc(b)
    if op == "power":
        return power(b)
    if op == "irdrop":
        return irdrop(b)
    if op == "runs":
        return runs()
    if op == "sources":
        return sources(b)
    if op == "remove":
        return remove(b)
    raise ValueError("unknown chip-tools action")


import atexit
atexit.register(cancel)
