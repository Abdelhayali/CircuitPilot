"""Step 5: compile with PlatformIO, and everything else the IDE needs from it (upload, ports, boards, libraries).

The build runs in the project's own folder with a time limit and never uploads on its own. PlatformIO keeps
its toolchains in its usual cache, so the first build for an MCU family downloads them (several minutes).
"""
from __future__ import annotations
import json, re, shutil, subprocess, sys
from pathlib import Path

ERR_RE = re.compile(r"^(?P<file>[^\s:][^:\n]*?):(?P<line>\d+):(?:(?P<col>\d+):)?\s*(?:fatal )?error:\s*(?P<msg>.*)$", re.M)
LD_RE = re.compile(r"^(?:.*ld(?:\.exe)?: )?(?P<msg>.*undefined reference to .*|.*multiple definition of .*)$", re.M)


def pio_cmd() -> list:
    exe = shutil.which("pio") or shutil.which("platformio")
    return [exe] if exe else [sys.executable, "-m", "platformio"]


def pio_available() -> bool:
    try:
        return subprocess.run(pio_cmd() + ["--version"], capture_output=True, timeout=30).returncode == 0
    except Exception:
        return False


def run_pio(args: list, cwd=None, timeout: int = 1800) -> tuple:
    try:
        p = subprocess.run(pio_cmd() + args, cwd=cwd, capture_output=True, text=True, timeout=timeout,
                           encoding="utf-8", errors="replace")
        return p.returncode, (p.stdout or "") + (p.stderr or "")
    except subprocess.TimeoutExpired as e:
        return 124, ((e.stdout or b"").decode("utf-8", "replace") if isinstance(e.stdout, bytes) else (e.stdout or "")) + f"\nTimed out after {timeout} s."


def write_project(files: dict, folder: Path):
    for rel, text in files.items():
        f = folder / rel
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(text, "utf-8", newline="\n")


def parse_errors(log: str, folder: Path | None = None) -> list:
    errs, seen = [], set()
    for m in ERR_RE.finditer(log):
        f = m.group("file").replace("\\", "/")
        if folder:
            root = str(folder).replace("\\", "/")
            f = f[len(root) + 1:] if f.lower().startswith(root.lower() + "/") else f
        key = (f, m.group("line"), m.group("msg"))
        if key not in seen:
            seen.add(key)
            errs.append({"file": f, "line": int(m.group("line")), "message": m.group("msg").strip()})
    for m in LD_RE.finditer(log):
        if m.group("msg") not in seen:
            seen.add(m.group("msg"))
            errs.append({"file": "", "line": 0, "message": m.group("msg").strip()})
    return errs


def size_of(log: str) -> dict:
    out = {}
    m = re.search(r"RAM:\s+\[.*?\]\s+([\d.]+)%\s+\(used (\d+) bytes from (\d+)", log)
    if m:
        out["ram"] = {"percent": float(m.group(1)), "used": int(m.group(2)), "total": int(m.group(3))}
    m = re.search(r"Flash:\s+\[.*?\]\s+([\d.]+)%\s+\(used (\d+) bytes from (\d+)", log)
    if m:
        out["flash"] = {"percent": float(m.group(1)), "used": int(m.group(2)), "total": int(m.group(3))}
    return out


def build(folder: Path, env: str, timeout: int = 1800) -> dict:
    """-> {env, ok, errors, size, log_tail}"""
    if not pio_available():
        return {"env": env, "ok": False, "skipped": True, "errors": [], "log_tail": "PlatformIO is not installed (pip install platformio)."}
    code, log = run_pio(["run", "-e", env, "-d", str(folder)], timeout=timeout)
    return {"env": env, "ok": code == 0, "errors": [] if code == 0 else parse_errors(log, folder),
            "size": size_of(log), "log_tail": log[-6000:]}


def upload(folder: Path, env: str, port: str | None, timeout: int = 900) -> dict:
    args = ["run", "-e", env, "-d", str(folder), "-t", "upload"] + (["--upload-port", port] if port else [])
    code, log = run_pio(args, timeout=timeout)
    return {"env": env, "ok": code == 0, "port": port, "errors": [] if code == 0 else parse_errors(log, folder), "log_tail": log[-6000:]}


def _json(args: list, timeout: int = 120):
    code, out = run_pio(args, timeout=timeout)
    try:
        return json.loads(out[out.index("["):] if out.lstrip()[:1] not in "[{" else out)
    except (ValueError, json.JSONDecodeError):
        return {"error": out[-800:]}


def ports() -> list:
    r = _json(["device", "list", "--json-output"], 30)
    return r if isinstance(r, list) else []


def boards(query: str = "") -> list:
    r = _json(["boards", "--json-output"] + ([query] if query else []), 180)
    if not isinstance(r, list):
        return []
    return [{"id": b["id"], "name": b["name"], "platform": b["platform"], "mcu": b["mcu"], "frameworks": b.get("frameworks", [])} for b in r]


def platforms_installed() -> list:
    code, out = run_pio(["pkg", "list", "-g", "--only-platforms"], timeout=60)
    return [{"name": n, "version": v} for n, v in re.findall(r"── (\S+) @ (\S+)", out)]


def platform_install(name: str) -> dict:
    code, out = run_pio(["pkg", "install", "-g", "-p", name], timeout=1800)
    return {"ok": code == 0, "log_tail": out[-3000:]}


def lib_search(query: str) -> list:
    code, out = run_pio(["pkg", "search", f"type:library {query}"], timeout=60)
    items = []
    for m in re.finditer(r"^(\S+/[^\n]+)\nLibrary \S+ (\S+) [^\n]*\n([^\n]*)", out, re.M):
        items.append({"name": m.group(1).strip(), "version": m.group(2), "description": m.group(3).strip()[:220]})
    return items


def lib_add(folder: Path, name: str) -> dict:
    """Adds the library to lib_deps of platformio.ini ([env] section) and installs it for the project."""
    ini = folder / "platformio.ini"
    text = ini.read_text("utf-8")
    if name not in text:
        if re.search(r"^lib_deps\s*=", text, re.M):
            text = re.sub(r"^(lib_deps\s*=.*(?:\n[ \t]+\S.*)*)", lambda m: m.group(1) + f"\n    {name}", text, count=1, flags=re.M)
        else:
            text = re.sub(r"^(\[env\]\n(?:.+\n)*)", lambda m: m.group(1) + f"lib_deps =\n    {name}\n", text, count=1, flags=re.M)
        ini.write_text(text, "utf-8", newline="\n")
    code, out = run_pio(["pkg", "install", "-d", str(folder)], timeout=900)
    return {"ok": code == 0, "log_tail": out[-3000:]}
