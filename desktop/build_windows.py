"""Build the Windows app: dist/CircuitPilot/CircuitPilot.exe (+ its files) and dist/CircuitPilot-Windows.zip.

    python desktop/build_windows.py

Needs: Python 3.10+ with PyInstaller and Pillow (pip install pyinstaller pillow), internet (downloads Node.js once).
The folder holds:
    CircuitPilot.exe     the app: server + its own window (Microsoft Edge app mode)
    node/node.exe        Node.js (official build, LTS) — runs the Claude Desktop connection (MCP server)
    llama/               llama.cpp's server (official Vulkan build): runs pcbgo-v1 on this PC once the user downloads it
    router/              KiCadRoutingTools and its private Python and Rust runtime for Advanced Route
    _internal/           Python runtime, the web app (index.html, js/, data/), the MCP server (mcp/)
User data goes to %LOCALAPPDATA%\\CircuitPilot, so the folder can live anywhere (also read-only).
"""
import datetime
import hashlib
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import urllib.request
import zipfile
from pathlib import Path

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUILD, DIST = os.path.join(ROOT, "build"), os.path.join(ROOT, "dist")
APP = os.path.join(DIST, "CircuitPilot")


def get(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "CircuitPilot build"}), timeout=120) as r:
        return r.read()


def node_exe():
    """newest Node.js LTS that is at least two weeks old; checked against the published SHA-256"""
    cache = os.path.join(BUILD, "node")
    os.makedirs(cache, exist_ok=True)
    rel = json.loads(get("https://nodejs.org/dist/index.json"))
    cutoff = (datetime.date.today() - datetime.timedelta(days=14)).isoformat()
    r = next(x for x in rel if x.get("lts") and "win-x64-zip" in x.get("files", []) and x["date"] <= cutoff)
    ver = r["version"]
    exe = os.path.join(cache, ver, "node.exe")
    if os.path.exists(exe):
        return exe, ver
    name = f"node-{ver}-win-x64.zip"
    print("downloading", name)
    data = get(f"https://nodejs.org/dist/{ver}/{name}")
    sums = get(f"https://nodejs.org/dist/{ver}/SHASUMS256.txt").decode()
    want = next(l.split()[0] for l in sums.splitlines() if l.endswith(" " + name))
    if hashlib.sha256(data).hexdigest() != want:
        raise SystemExit("Node.js download does not match its published checksum")
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        member = next(n for n in z.namelist() if n.endswith("/node.exe"))
        os.makedirs(os.path.dirname(exe), exist_ok=True)
        with z.open(member) as src, open(exe, "wb") as dst:
            shutil.copyfileobj(src, dst)
        lic = next((n for n in z.namelist() if n.endswith("/LICENSE")), None)
        if lic:
            with z.open(lic) as src, open(os.path.join(os.path.dirname(exe), "LICENSE"), "wb") as dst:
                shutil.copyfileobj(src, dst)
    return exe, ver


# llama.cpp server for pcbgo-v1 on this PC: the official Windows Vulkan build (NVIDIA / AMD / Intel GPUs, CPU fallback),
# pinned to the version the model was benchmarked with and checked against the release's published SHA-256
LLAMA_BUILD = "b12670"
LLAMA_ZIP = f"llama-{LLAMA_BUILD}-bin-win-vulkan-x64.zip"
LLAMA_SHA256 = "4cc0590e8c25cac5e88f6d0c15288da02e87012d3c6811ccace31c4e366787e3"


def llama_runtime():
    out = os.path.join(BUILD, "llama", LLAMA_BUILD)
    if os.path.isfile(os.path.join(out, "llama-server.exe")):
        return out
    print("downloading", LLAMA_ZIP)
    data = get(f"https://github.com/ggml-org/llama.cpp/releases/download/{LLAMA_BUILD}/{LLAMA_ZIP}")
    if hashlib.sha256(data).hexdigest() != LLAMA_SHA256:
        raise SystemExit("llama.cpp download does not match its published checksum")
    os.makedirs(out, exist_ok=True)
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        for n in z.namelist():   # the server, its DLLs and the licence; not the other tools
            b = os.path.basename(n)
            if b and (b.lower().endswith(".dll") or b in ("llama-server.exe", "LICENSE")):
                with z.open(n) as src, open(os.path.join(out, b), "wb") as dst:
                    shutil.copyfileobj(src, dst)
    if not os.path.isfile(os.path.join(out, "LICENSE")):   # the release zip has none: llama.cpp's MIT licence at that tag
        with open(os.path.join(out, "LICENSE"), "wb") as f:
            f.write(get(f"https://raw.githubusercontent.com/ggml-org/llama.cpp/{LLAMA_BUILD}/LICENSE"))
    return out


KRT_VERSION = "0.24.2"
ROUTER_PYTHON = "3.14.10"
ROUTER_ARCHIVES = (
    ("krt.zip", f"https://github.com/drandyhaas/KiCadRoutingTools/releases/download/v{KRT_VERSION}/KiCadRoutingTools-{KRT_VERSION}.zip",
     "24f7a0fc766e2b45f57e6172e9a9c6c620e6bb2d471ffeb7cc3c6e51b237da85"),
    (f"python-{ROUTER_PYTHON}-embed-amd64.zip", f"https://www.python.org/ftp/python/{ROUTER_PYTHON}/python-{ROUTER_PYTHON}-embed-amd64.zip",
     "90905e64a840557d8c1bc4f5b74db3d7ee85e3ffb217611cac1c7813acea4159"),
)
ROUTER_WHEELS = {
    "numpy==2.5.5": "20145b11776d2f7570cd61351b156a51d3a341822282095baa819d87272bc710",
    "scipy==1.18.1": "78a0d7c918e74a232394117160e7e3db503377572a45bcef8826e4ab8a35feba",
    "shapely==2.2.0": "48dd1d961391f314ab7fa8812c86ca2a727bee2bdca1478730eacaea007da18e",
}


def verify_archive(path, digest):
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise SystemExit(f"Checksum mismatch for {path.name}")
    return path


def routing_runtime():
    cache = Path(BUILD) / "routing-assets"
    cache.mkdir(exist_ok=True)
    out = cache / f"krt-{KRT_VERSION}-python-{ROUTER_PYTHON}-v2"
    if (out / "python" / "python.exe").is_file():
        return out
    archives = []
    for name, url, digest in ROUTER_ARCHIVES:
        p = cache / name
        if not p.is_file():
            p.write_bytes(get(url))
        archives.append(verify_archive(p, digest))
    wheels = {cache / f"{p.replace('==', '-')}-cp314-cp314-win_amd64.whl": digest
              for p, digest in ROUTER_WHEELS.items()}
    if not all(p.is_file() for p in wheels):
        subprocess.check_call([sys.executable, "-m", "pip", "download", "--only-binary=:all:", "--no-deps",
                               "--platform", "win_amd64", "--python-version", "3.14", "--implementation", "cp",
                               "--abi", "cp314", "--dest", str(cache), *ROUTER_WHEELS])
    for p, digest in wheels.items():
        verify_archive(p, digest)

    with tempfile.TemporaryDirectory(dir=cache) as temporary:
        staging = Path(temporary) / "router"
        python = staging / "python"
        tools = staging / "tools"
        with zipfile.ZipFile(archives[1]) as archive:
            archive.extractall(python)
        (python / "python314._pth").write_text("python314.zip\n.\n../site-packages\n../tools\n../tools/py_router\n", encoding="utf-8")
        subprocess.check_call([sys.executable, "-m", "pip", "install", "--no-index", "--only-binary=:all:",
                               "--no-deps", "--no-compile", "--platform", "win_amd64", "--python-version", "3.14",
                               "--implementation", "cp", "--abi", "cp314", "--target", str(staging / "site-packages"),
                               *(str(p) for p in wheels)])
        with zipfile.ZipFile(archives[0]) as archive:
            for entry in archive.infolist():
                if entry.is_dir() or not entry.filename.startswith("plugins/"):
                    continue
                name = entry.filename.removeprefix("plugins/")
                if name == "rust_router/grid_router-windows-x86_64.pyd":
                    name = "py_router/grid_router.pyd"
                elif not (name == "rust_router/Cargo.toml" or name.startswith(("py_router/", "py_tools/")) or ("/" not in name and
                          (name.endswith(".py") or name in ("VERSION", "LICENSE")))):
                    continue
                dest = tools / name
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(archive.read(entry))
        staging.rename(out)
    return out


def icon():
    """CircuitPilot icon (the waveform logo) as .ico"""
    from PIL import Image, ImageDraw
    path = os.path.join(BUILD, "circuitpilot.ico")
    S = 256
    im = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([8, 8, S - 8, S - 8], radius=56, fill=(91, 140, 255, 255))
    pts = [(3, 12), (7, 12), (9, 7), (13, 17), (15, 12), (21, 12)]   # the logo path on a 24×24 grid
    k = (S - 64) / 18
    d.line([(32 + (x - 3) * k, S / 2 + (y - 12) * k) for x, y in pts], fill=(255, 255, 255, 255), width=22, joint="curve")
    im.save(path, sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    return path


def main():
    os.makedirs(BUILD, exist_ok=True)
    router = routing_runtime()
    node, ver = node_exe()
    ico = icon()
    sep = os.pathsep
    data = [("index.html", "."), ("packaging.html", "."), ("styles.css", "."), ("js", "js"), ("data", "data"), ("mcp", "mcp"), ("chipdirect.py", "."), ("LICENSE", "."), ("NOTICE", ".")]
    args = [sys.executable, "-m", "PyInstaller", "--noconfirm", "--clean", "--windowed", "--name", "CircuitPilot", "--icon", ico,
            "--distpath", DIST, "--workpath", os.path.join(BUILD, "pyinstaller"), "--specpath", BUILD, "--paths", ROOT,
            "--hidden-import", "server", "--hidden-import", "desktop_link", "--hidden-import", "jlcapi", "--hidden-import", "localai", "--hidden-import", "updater", "--hidden-import", "fwtools", "--hidden-import", "chiptools", "--hidden-import", "chiplayout", "--hidden-import", "chipprocess", "--hidden-import", "chippdk", "--hidden-import", "chipcosim"]
    # packages on the build PC that CircuitPilot does not use (pypdf / python-docx / lxml / cryptography stay: datasheets)
    for mod in ("numpy", "PIL", "pygame", "matplotlib", "scipy", "pandas", "tkinter", "IPython", "jupyter"):
        args += ["--exclude-module", mod]
    # FirmwarePilot (compile and upload from the Firmware window): its source, without build output
    fp_stage = os.path.join(BUILD, "firmwarepilot")
    shutil.rmtree(fp_stage, ignore_errors=True)
    shutil.copytree(os.path.join(ROOT, "firmwarepilot"), fp_stage, ignore=shutil.ignore_patterns(".pio", "workspace", "__pycache__", "build_report.json"))
    args += ["--add-data", f"{fp_stage}{sep}firmwarepilot"]
    for src, dst in data:
        p = os.path.join(ROOT, src)
        if os.path.exists(p):
            args += ["--add-data", f"{p}{sep}{dst}"]
    args.append(os.path.join(ROOT, "desktop", "circuitpilot_app.py"))
    print(" ".join(args))
    subprocess.check_call(args)
    llama = llama_runtime()
    shutil.copytree(llama, os.path.join(APP, "llama"), dirs_exist_ok=True)
    shutil.copytree(router, os.path.join(APP, "router"))
    os.makedirs(os.path.join(APP, "node"), exist_ok=True)
    shutil.copy2(node, os.path.join(APP, "node", "node.exe"))
    lic = os.path.join(os.path.dirname(node), "LICENSE")
    if os.path.exists(lic):
        shutil.copy2(lic, os.path.join(APP, "node", "LICENSE"))
    # the release tag this build is published as (CP_VERSION=v2026.11.25.6): the app compares it with the latest release
    with open(os.path.join(APP, "version.txt"), "w", encoding="utf-8") as f:
        f.write(os.environ.get("CP_VERSION") or "dev")
    with open(os.path.join(APP, "README.txt"), "w", encoding="utf-8") as f:
        f.write("CircuitPilot for Windows\n\nDouble-click CircuitPilot.exe. Your projects are kept in %LOCALAPPDATA%\\CircuitPilot.\n"
                "Claude Desktop: in CircuitPilot open Settings -> Claude Desktop -> Connect (or run CircuitPilot.exe --connect-claude),\n"
                "then quit Claude Desktop completely and open it again.\n\n"
                "Codex: open Settings -> Codex -> Connect to Codex, then restart Codex and open a new chat.\n\n"
                "pcbgo-v1 on this PC (offline AI): Connect AI -> Run pcbgo-v1 on this PC -> Download (2.8 GB, once) -> Start.\n"
                "The model is kept in %LOCALAPPDATA%\\CircuitPilot\\models.\n\n"
                f"Includes Node.js {ver} (MIT licence, node/LICENSE) to run the Claude Desktop connection,\n"
                f"and llama.cpp {LLAMA_BUILD} (MIT licence, llama/LICENSE) to run pcbgo-v1.\n"
                f"Advanced Route includes KiCadRoutingTools {KRT_VERSION} (MIT licence, router/tools/LICENSE).\n")
    zp = os.path.join(DIST, "CircuitPilot-Windows.zip")
    if os.path.exists(zp):
        os.remove(zp)
    shutil.make_archive(zp[:-4], "zip", DIST, "CircuitPilot")
    size = sum(os.path.getsize(os.path.join(dp, f)) for dp, _, fs in os.walk(APP) for f in fs)
    print(f"\nbuilt {APP} ({size / 1e6:.0f} MB) and {zp} ({os.path.getsize(zp) / 1e6:.0f} MB), Node.js {ver}")


if __name__ == "__main__":
    main()
