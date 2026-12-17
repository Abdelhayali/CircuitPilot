"""FirmwarePilot inside the CircuitPilot app: compile and upload firmware from the Firmware window.

FirmwarePilot (firmwarepilot/) is a small web server of its own that needs FastAPI and PlatformIO. They are not
part of the app download: the first use installs them into %LOCALAPPDATA%\\CircuitPilot\\firmware-tools (about
60 MB, from PyPI), on a private copy of the Python that ships with Advanced Route. Compilers and Arduino cores
are then fetched by PlatformIO on the first compile of each MCU family.

    api("status")   {installed, installing, running, url, log}
    api("install")  starts the install (progress in status().log)
    api("start")    starts the FirmwarePilot server -> {url}
    api("stop")
"""
import glob
import os
import shutil
import socket
import subprocess
import sys
import threading
import urllib.request

DATA = os.environ.get("CP_DATA_DIR") or os.path.join(os.environ.get("LOCALAPPDATA") or os.path.expanduser("~"), "CircuitPilot")
FROZEN = bool(getattr(sys, "frozen", False))
APP_DIR = os.path.dirname(sys.executable) if FROZEN else os.path.dirname(os.path.abspath(__file__))
HERE = getattr(sys, "_MEIPASS", None) or os.path.dirname(os.path.abspath(__file__))   # where the app's data files are
FP_DIR = os.path.join(HERE, "firmwarepilot")
TOOLS = os.path.join(DATA, "firmware-tools")
PACKAGES = ["fastapi", "uvicorn", "python-multipart", "websockets", "pyserial", "platformio", "anthropic"]
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)

_lock = threading.Lock()
_state = {"installing": False, "log": "", "error": "", "proc": None, "port": 0}


def _log(s):
    _state["log"] = (_state["log"] + s)[-6000:]


def _python():
    """The Python that runs FirmwarePilot: the private one of the app, or (from source) the one running this."""
    private = os.path.join(TOOLS, "python", "python.exe")
    if os.path.isfile(private):
        return private
    return None if FROZEN else sys.executable


def _has_packages(py):
    try:
        return subprocess.run([py, "-c", "import fastapi, uvicorn, multipart, serial, platformio"], capture_output=True,
                              timeout=60, creationflags=NO_WINDOW).returncode == 0
    except Exception:
        return False


_installed = None


def installed(refresh=False):
    global _installed
    if _installed is None or refresh:
        py = _python()
        _installed = bool(py and os.path.isdir(FP_DIR) and _has_packages(py))
    return _installed


def _alive():
    p = _state["proc"]
    return bool(p and p.poll() is None)


def status():
    return {"installed": installed(), "installing": _state["installing"], "running": _alive(), "error": _state["error"],
            "url": f"http://127.0.0.1:{_state['port']}/" if _alive() else "", "log": _state["log"][-1500:],
            "available": os.path.isdir(FP_DIR), "tools_dir": TOOLS}


def _run(args, **kw):
    p = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace",
                         creationflags=NO_WINDOW, **kw)
    for line in p.stdout:
        _log(line)
    if p.wait():
        raise RuntimeError(f"{os.path.basename(args[0])} failed (exit {p.returncode})")


def _private_python():
    """A copy of the app's embedded Python that can take packages (the original stays untouched for Advanced Route)."""
    dst = os.path.join(TOOLS, "python")
    if os.path.isfile(os.path.join(dst, "python.exe")):
        return os.path.join(dst, "python.exe")
    src = next((p for p in (os.environ.get("CP_FW_PYTHON_DIR"), os.path.join(APP_DIR, "router", "python")) if p and os.path.isfile(os.path.join(p, "python.exe"))), None)
    if not src:
        raise RuntimeError("The app's Python runtime (router/python) is missing: download the Windows app again.")
    _log("Copying the Python runtime...\n")
    tmp = dst + ".part"
    shutil.rmtree(tmp, ignore_errors=True)
    shutil.copytree(src, tmp)
    for pth in glob.glob(os.path.join(tmp, "python*._pth")):   # without it this Python reads site-packages like a normal one
        os.remove(pth)
    os.makedirs(os.path.join(tmp, "Lib", "site-packages"), exist_ok=True)
    os.rename(tmp, dst)
    return os.path.join(dst, "python.exe")


def _install():
    try:
        py = _private_python() if FROZEN or os.environ.get("CP_FW_PYTHON_DIR") else sys.executable
        if subprocess.run([py, "-m", "pip", "--version"], capture_output=True, creationflags=NO_WINDOW).returncode:
            _log("Getting pip...\n")
            boot = os.path.join(TOOLS, "get-pip.py")
            os.makedirs(TOOLS, exist_ok=True)
            with urllib.request.urlopen("https://bootstrap.pypa.io/get-pip.py", timeout=120) as r, open(boot, "wb") as f:
                shutil.copyfileobj(r, f)
            _run([py, boot, "--no-warn-script-location"])
        _log("Installing FastAPI and PlatformIO (about 60 MB)...\n")
        _run([py, "-m", "pip", "install", "--no-warn-script-location", "--disable-pip-version-check", *PACKAGES])
        if not installed(refresh=True):
            raise RuntimeError("The packages did not install correctly.")
        _log("Firmware tools installed.\n")
    except Exception as e:
        _state["error"] = str(e)
        _log(f"\nInstall failed: {e}\n")
    finally:
        _state["installing"] = False


def install():
    with _lock:
        if installed(refresh=True) or _state["installing"]:
            return status()
        _state.update(installing=True, error="", log="")
        threading.Thread(target=_install, daemon=True).start()
    return status()


def _free_port(start=8765):
    for port in range(start, start + 40):
        with socket.socket() as s:
            try:
                s.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    raise RuntimeError("no free port for FirmwarePilot")


def start():
    with _lock:
        if _alive():
            return status()
        if not installed(refresh=True):
            return {**status(), "need_install": True}
        port = _free_port()
        env = dict(os.environ, PORT=str(port), FIRMWAREPILOT_WORK=os.path.join(DATA, "firmware-projects"), PYTHONIOENCODING="utf-8")
        os.makedirs(DATA, exist_ok=True)
        log = open(os.path.join(DATA, "firmwarepilot.log"), "ab")
        _state["proc"] = subprocess.Popen([_python(), os.path.join(FP_DIR, "server.py")], cwd=FP_DIR, env=env, stdout=log,
                                          stderr=subprocess.STDOUT, creationflags=NO_WINDOW)
        _state["port"] = port
    for _ in range(100):                       # wait until it answers (about 2 s)
        if not _alive():
            raise RuntimeError("FirmwarePilot did not start: see firmwarepilot.log in " + DATA)
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/info", timeout=1):
                break
        except OSError:
            threading.Event().wait(0.15)
    return status()


def stop():
    p = _state["proc"]
    if p and p.poll() is None:
        p.terminate()
    _state["proc"] = None
    return status()


def api(op, body=None):
    if op == "status":
        return status()
    if op == "install":
        return install()
    if op == "start":
        return start()
    if op == "stop":
        return stop()
    raise ValueError("unknown firmware-tools action")


import atexit
atexit.register(stop)
