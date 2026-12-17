"""FirmwarePilot backend (FastAPI). Run:  python server.py   then open http://127.0.0.1:8765

Two halves:
  * the generator: upload a CircuitPilot netlist + BOM, pick the MCU, type a goal -> a firmware project;
  * the IDE: edit the files, compile, upload over a serial port, serial monitor, boards and libraries.

It listens on 127.0.0.1 only: it runs compilers and writes to serial ports of this PC.
"""
from __future__ import annotations
import asyncio, io, json, os, re, subprocess, threading, time, uuid, zipfile
from pathlib import Path

from fastapi import Body, FastAPI, File, Form, HTTPException, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse

from fp import build as B
from fp.pipeline import FAMILIES, run as run_pipeline

ROOT = Path(__file__).parent
WORK = Path(os.environ.get("FIRMWAREPILOT_WORK", ROOT / "workspace"))
SAMPLES, EXAMPLES = ROOT / "samples", ROOT / "examples"
WORK.mkdir(parents=True, exist_ok=True)
TEXT_EXT = {".cpp", ".c", ".h", ".hpp", ".ino", ".ini", ".md", ".json", ".txt", ".py", ".S", ".csv", ".net"}

app = FastAPI(title="FirmwarePilot")
tasks: dict = {}                     # id -> {kind, status, log, result}
tool_lock = threading.Lock()         # one compiler / upload at a time


# ---- helpers ----------------------------------------------------------------------------------------------
def project_dir(pid: str) -> Path:
    if not re.fullmatch(r"[A-Za-z0-9_.-]{1,80}", pid) or pid.startswith("."):
        raise HTTPException(400, "bad project id")
    for base in (WORK, EXAMPLES):
        if (base / pid / "platformio.ini").is_file():
            return base / pid
    raise HTTPException(404, "project not found")


def own_dir(pid: str) -> Path:
    """A project the user may change (the bundled examples are read-only: copy one first)."""
    d = project_dir(pid)
    if d.parent != WORK:
        raise HTTPException(403, "The examples are read-only. Use Copy to workspace first.")
    return d


def safe_path(folder: Path, rel: str) -> Path:
    p = (folder / rel).resolve()
    if folder.resolve() not in p.parents and p != folder.resolve():
        raise HTTPException(400, "path outside the project")
    if ".pio" in p.parts:
        raise HTTPException(400, "build folder is not editable")
    return p


def new_task(kind: str, fn) -> str:
    tid = uuid.uuid4().hex[:10]
    t = tasks[tid] = {"id": tid, "kind": kind, "status": "queued", "log": "", "result": None, "started": time.time()}

    def work():
        with tool_lock:
            t["status"] = "running"
            try:
                t["result"] = fn(lambda s: t.__setitem__("log", (t["log"] + s)[-200000:]))
                t["status"] = "ok" if (t["result"] or {}).get("ok", True) else "failed"
            except Exception as e:          # the task record carries the error to the UI
                t["log"] += f"\n{type(e).__name__}: {e}\n"
                t["status"] = "failed"
        t["seconds"] = round(time.time() - t["started"], 1)

    threading.Thread(target=work, daemon=True).start()
    return tid


def stream_pio(args: list, log, timeout: int = 1800) -> int:
    """Runs PlatformIO and passes its output on line by line."""
    p = subprocess.Popen(B.pio_cmd() + args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                         encoding="utf-8", errors="replace")
    t0 = time.time()
    for line in p.stdout:
        log(line)
        if time.time() - t0 > timeout:
            p.kill(); log(f"\nStopped: over {timeout} s.\n"); break
    return p.wait()


# ---- generator --------------------------------------------------------------------------------------------
@app.get("/api/info")
def info():
    from fp.llm import make_llm
    return {"families": FAMILIES, "platformio": B.pio_available(), "llm": make_llm("auto").name,
            "samples": sorted(p.name for p in SAMPLES.iterdir() if p.is_dir()) if SAMPLES.is_dir() else []}


@app.post("/api/jobs")
async def create_job(mcu: str = Form(...), goal: str = Form(""), llm: str = Form("auto"), build: bool = Form(True),
                     sample: str = Form(""), name: str = Form(""), files: list[UploadFile] = File(default=[])):
    if mcu not in FAMILIES:
        raise HTTPException(400, "unknown MCU type")
    inputs = {}
    if sample:
        sdir = SAMPLES / sample
        if not re.fullmatch(r"[A-Za-z0-9_.-]+", sample) or not sdir.is_dir():
            raise HTTPException(404, "sample not found")
        inputs = {f.name: f.read_text("utf-8", errors="replace") for f in sdir.iterdir() if f.is_file()}
    for f in files:
        data = await f.read()
        if len(data) > 20_000_000:
            raise HTTPException(413, f"{f.filename}: too large")
        inputs[Path(f.filename or "file").name] = data.decode("utf-8", "replace")
    if not inputs:
        raise HTTPException(400, "upload the netlist and BOM, or pick a sample")
    pid = (re.sub(r"[^A-Za-z0-9_-]+", "_", name or sample or "design")[:40] + "_" + uuid.uuid4().hex[:6])
    out = WORK / pid

    def work(log):
        try:
            rep = run_pipeline(inputs, mcu, goal, out, llm, build, name=name or None,
                               on_event=lambda s, st, d: log(json.dumps({"step": s, "status": st, "detail": d}) + "\n"))
        except ValueError as e:
            return {"ok": False, "error": str(e)}
        return {"ok": rep["ok"] or not build or not B.pio_available(), "project": pid, "report": rep}

    return {"task": new_task("generate", work), "project": pid}


@app.get("/api/tasks/{tid}")
def get_task(tid: str, since: int = 0):
    t = tasks.get(tid)
    if not t:
        raise HTTPException(404, "no such task")
    return {**{k: v for k, v in t.items() if k != "log"}, "log": t["log"][since:], "log_len": len(t["log"])}


# ---- projects and files -----------------------------------------------------------------------------------
@app.get("/api/projects")
def list_projects():
    out = []
    for base, kind in ((WORK, "workspace"), (EXAMPLES, "example")):
        if base.is_dir():
            for p in sorted(base.iterdir(), key=lambda p: -p.stat().st_mtime):
                if (p / "platformio.ini").is_file():
                    out.append({"id": p.name, "kind": kind})
    return out


@app.post("/api/projects")
def new_project(body: dict = Body(...)):
    """A blank sketch for any board PlatformIO knows: {name, board, platform}."""
    name = re.sub(r"[^A-Za-z0-9_-]+", "_", body.get("name") or "sketch")[:40] + "_" + uuid.uuid4().hex[:6]
    board, platform = body.get("board", ""), body.get("platform", "")
    if not re.fullmatch(r"[A-Za-z0-9_.-]+", board) or not re.fullmatch(r"[A-Za-z0-9_.:/@-]+", platform):
        raise HTTPException(400, "pick a board")
    B.write_project({
        "platformio.ini": f"[platformio]\ndefault_envs = app\n\n[env]\nplatform = {platform}\nboard = {board}\nframework = arduino\nmonitor_speed = 115200\n\n[env:app]\n",
        "src/main.cpp": "#include <Arduino.h>\n\nvoid setup() {\n  Serial.begin(115200);\n}\n\nvoid loop() {\n  Serial.println(\"hello\");\n  delay(1000);\n}\n",
    }, WORK / name)
    return {"project": name}


@app.post("/api/projects/{pid}/copy")
def copy_project(pid: str):
    import shutil
    d = project_dir(pid)
    new = f"{pid[:40]}_{uuid.uuid4().hex[:6]}"
    shutil.copytree(d, WORK / new, ignore=shutil.ignore_patterns(".pio"))
    return {"project": new}


@app.get("/api/projects/{pid}/files")
def list_files(pid: str):
    d = project_dir(pid)
    files = sorted(str(f.relative_to(d)).replace("\\", "/") for f in d.rglob("*")
                   if f.is_file() and ".pio" not in f.parts and f.suffix in TEXT_EXT)
    ini = (d / "platformio.ini").read_text("utf-8")
    board = re.search(r"^board\s*=\s*(\S+)", ini, re.M)
    rep = d / "build_report.json"
    return {"files": files, "envs": re.findall(r"^\[env:([^\]]+)\]", ini, re.M) or ["app"], "board": board.group(1) if board else "",
            "editable": d.parent == WORK, "report": json.loads(rep.read_text("utf-8")) if rep.is_file() else None}


@app.get("/api/projects/{pid}/file")
def read_file(pid: str, path: str):
    f = safe_path(project_dir(pid), path)
    if not f.is_file():
        raise HTTPException(404, "no such file")
    return {"path": path, "text": f.read_text("utf-8", errors="replace")}


@app.put("/api/projects/{pid}/file")
def write_file(pid: str, body: dict = Body(...)):
    d = own_dir(pid)
    f = safe_path(d, body.get("path", ""))
    if f.suffix not in TEXT_EXT:
        raise HTTPException(400, "file type not allowed")
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text(body.get("text", ""), "utf-8", newline="\n")
    return {"ok": True}


@app.get("/api/projects/{pid}/zip")
def zip_project(pid: str):
    d = project_dir(pid)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for f in d.rglob("*"):
            if f.is_file() and ".pio" not in f.parts:
                z.write(f, f"{pid}/{f.relative_to(d)}")
    buf.seek(0)
    return StreamingResponse(buf, media_type="application/zip", headers={"Content-Disposition": f'attachment; filename="{pid}.zip"'})


# ---- compile, upload, ports -------------------------------------------------------------------------------
def _env(d: Path, env: str) -> str:
    if not re.fullmatch(r"[A-Za-z0-9_-]+", env or ""):
        raise HTTPException(400, "bad environment")
    return env


@app.post("/api/projects/{pid}/build")
def build_project(pid: str, body: dict = Body(default={})):
    d = project_dir(pid)
    env = _env(d, body.get("env", "app"))

    def work(log):
        buf = []
        code = stream_pio(["run", "-e", env, "-d", str(d)], lambda x: (buf.append(x), log(x)))
        full = "".join(buf)
        return {"ok": code == 0, "errors": B.parse_errors(full, d) if code else [], "size": B.size_of(full)}

    return {"task": new_task("build", work)}


@app.post("/api/projects/{pid}/upload")
def upload_project(pid: str, body: dict = Body(default={})):
    d = project_dir(pid)
    env, port = _env(d, body.get("env", "app")), body.get("port") or None
    if port and port not in {p["port"] for p in B.ports()}:
        raise HTTPException(400, "that serial port is not connected")

    def work(log):
        buf = []
        code = stream_pio(["run", "-e", env, "-d", str(d), "-t", "upload"] + (["--upload-port", port] if port else []),
                          lambda x: (buf.append(x), log(x)), 900)
        return {"ok": code == 0, "port": port, "errors": B.parse_errors("".join(buf), d) if code else []}

    return {"task": new_task("upload", work)}


@app.get("/api/projects/{pid}/image")
def project_image(pid: str, env: str = "app", meta: bool = False):
    """The built program for upload from the browser (Web Serial, UF2 drive) and update over BLE. Data is base64."""
    import base64
    d = project_dir(pid)
    ini = (d / "platformio.ini").read_text("utf-8")
    board = re.search(r"^board\s*=\s*(\S+)", ini, re.M)
    try:
        img = B.image(d, _env(d, env), board.group(1) if board else "")
    except (OSError, ValueError) as e:
        raise HTTPException(500, f"could not read the build: {e}")
    if not img:
        raise HTTPException(404, "Compile this program first.")
    e64 = lambda x: base64.b64encode(x).decode("ascii")
    plan = d / "plan.json"
    out = {"kind": img["kind"], "project": pid, "env": env, "board": board.group(1) if board else ""}
    if plan.is_file():
        pl = json.loads(plan.read_text("utf-8"))
        out["name"] = pl.get("design", "")
        out["family"] = (pl.get("mcu") or {}).get("family", "")
        out["streams"] = [{"id": p["stream"]["id"], "channels": p["stream"]["channels"], "rate_hz": p["stream"]["rate_hz"], "ref": p["ref"]}
                          for p in pl.get("peripherals", []) if p.get("stream") and p.get("in_app")]
    if img["kind"] == "esp":
        out.update(chip=img["chip"], ota=img["ota"], size=len(img["app"]),
                   parts=[{"name": p["name"], "offset": p["offset"], "size": len(p["data"])} for p in img["parts"]])
        if not meta:
            for p, q in zip(out["parts"], img["parts"]):
                p["data"] = e64(q["data"])
    else:
        out.update(size=len(img["uf2"]), ble_update=bool(img.get("dfu")))
        if not meta:
            out["uf2"] = e64(img["uf2"])
            if img.get("dfu"):
                out["dfu"] = {"bin": e64(img["dfu"]["bin"]), "dat": e64(img["dfu"]["dat"])}
    return out


@app.get("/api/ports")
def list_ports():
    return B.ports()


@app.websocket("/api/monitor")
async def monitor(ws: WebSocket, port: str, baud: int = 115200):
    """Serial monitor: bytes from the port go to the browser as text; text from the browser goes to the port."""
    await ws.accept()
    import serial
    if port not in {p["port"] for p in B.ports()}:
        await ws.send_text(f"[port {port} is not connected]\n"); await ws.close(); return
    try:
        ser = serial.Serial(port, baud, timeout=0)
    except serial.SerialException as e:
        await ws.send_text(f"[cannot open {port}: {e}]\n"); await ws.close(); return
    await ws.send_text(f"[{port} open at {baud}]\n")

    async def pump():
        while True:
            data = await asyncio.to_thread(ser.read, 4096)
            if data:
                await ws.send_text(data.decode("utf-8", "replace"))
            else:
                await asyncio.sleep(0.03)

    task = asyncio.create_task(pump())
    try:
        while True:
            ser.write((await ws.receive_text()).encode("utf-8"))
    except (WebSocketDisconnect, serial.SerialException, RuntimeError):
        pass
    finally:
        task.cancel()
        ser.close()


# ---- boards and libraries ---------------------------------------------------------------------------------
_boards_cache: list = []


@app.get("/api/boards")
def search_boards(q: str = ""):
    global _boards_cache
    if not _boards_cache:
        _boards_cache = B.boards()
    words = q.lower().split()
    hits = [b for b in _boards_cache if all(w in f"{b['id']} {b['name']} {b['mcu']} {b['platform']}".lower() for w in words)
            and "arduino" in b["frameworks"]]
    return {"total": len(hits), "boards": hits[:60]}


@app.post("/api/projects/{pid}/board")
def set_board(pid: str, body: dict = Body(...)):
    d = own_dir(pid)
    board, platform = body.get("board", ""), body.get("platform", "")
    if not re.fullmatch(r"[A-Za-z0-9_.-]+", board) or (platform and not re.fullmatch(r"[A-Za-z0-9_.:/@-]+", platform)):
        raise HTTPException(400, "bad board")
    ini = d / "platformio.ini"
    text = re.sub(r"^board\s*=.*$", f"board = {board}", ini.read_text("utf-8"), count=1, flags=re.M)
    if platform:
        text = re.sub(r"^platform\s*=.*$", f"platform = {platform}", text, count=1, flags=re.M)
    ini.write_text(text, "utf-8", newline="\n")
    return {"ok": True, "note": "The pin map in design_pins.h belongs to the board the project was generated for."}


@app.get("/api/platforms")
def list_platforms():
    return B.platforms_installed()


@app.post("/api/platforms")
def install_platform(body: dict = Body(...)):
    name = body.get("name", "")
    if not re.fullmatch(r"[A-Za-z0-9_.:/@-]+", name):
        raise HTTPException(400, "bad platform name")
    return {"task": new_task("platform", lambda log: {"ok": stream_pio(["pkg", "install", "-g", "-p", name], log) == 0})}


@app.get("/api/libs")
def search_libs(q: str):
    return B.lib_search(q)[:30]


@app.post("/api/projects/{pid}/libs")
def add_lib(pid: str, body: dict = Body(...)):
    d = own_dir(pid)
    name = body.get("name", "")
    if not re.fullmatch(r"[A-Za-z0-9_.@ /^~-]{1,120}", name):
        raise HTTPException(400, "bad library name")

    def work(log):
        r = B.lib_add(d, name)
        log(r["log_tail"])
        return {"ok": r["ok"]}

    return {"task": new_task("library", work)}


# ---- the page ---------------------------------------------------------------------------------------------
@app.get("/")
def index():
    return FileResponse(ROOT / "web" / "index.html", headers={"Cache-Control": "no-store"})


@app.get("/{name}")
def web_file(name: str):
    """The other files of the page: live.html (Live data), esptool.js (upload from the browser)."""
    if not re.fullmatch(r"[A-Za-z0-9_-]+\.(?:html|js|txt)", name) or not (ROOT / "web" / name).is_file():
        raise HTTPException(404, "not found")
    return FileResponse(ROOT / "web" / name, headers={"Cache-Control": "no-store"})


@app.exception_handler(ValueError)
async def value_error(_, e: ValueError):
    return JSONResponse({"detail": str(e)}, status_code=400)


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=int(os.environ.get("PORT", 8765)))
