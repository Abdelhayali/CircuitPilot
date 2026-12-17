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


# ---- the built program, for upload from the browser and update over BLE ---------------------------------------
ESP_BOOT_AT = {0: 0x1000, 2: 0x1000, 18: 0x2000, 23: 0x2000}      # chip id in the image header -> bootloader offset (others: 0)
ESP_CHIPS = {0: "ESP32", 2: "ESP32-S2", 5: "ESP32-C3", 9: "ESP32-S3", 12: "ESP32-C2", 13: "ESP32-C6", 16: "ESP32-H2", 18: "ESP32-P4", 23: "ESP32-C5"}
UF2_FAMILY = {"nrf52840": 0xADA52840, "nrf52833": 0x621E937A, "nrf52832": 0x1B57745F}


def hex_to_uf2(hex_text: str, family: int) -> bytes:
    """Intel HEX -> UF2 (256 bytes of the program per 512-byte block), what a UF2 bootloader drive takes."""
    import struct
    mem, upper = {}, 0
    for line in hex_text.splitlines():
        line = line.strip()
        if not line.startswith(":"):
            continue
        rec = bytes.fromhex(line[1:])
        n, addr, kind, data = rec[0], (rec[1] << 8) | rec[2], rec[3], rec[4:-1]
        if kind == 0:
            for i in range(n):
                mem[upper + addr + i] = data[i]
        elif kind == 4:
            upper = ((data[0] << 8) | data[1]) << 16
        elif kind == 2:
            upper = ((data[0] << 8) | data[1]) << 4
        elif kind == 1:
            break
    if not mem:
        raise ValueError("the .hex file has no data")
    pages = sorted({a & ~0xFF for a in mem})
    out = bytearray()
    for i, base in enumerate(pages):
        chunk = bytes(mem.get(base + k, 0) for k in range(256))
        out += struct.pack("<IIIIIIII", 0x0A324655, 0x9E5D5157, 0x2000, base, 256, i, len(pages), family)
        out += chunk + bytes(476 - 256) + struct.pack("<I", 0x0AB16F30)
    return bytes(out)


def _esp_partitions(raw: bytes) -> list:
    import struct
    out = []
    for i in range(0, len(raw) - 31, 32):
        if raw[i:i + 2] != b"\xAA\x50":
            break
        typ, sub, off, size = struct.unpack_from("<BBII", raw, i + 2)
        out.append({"type": typ, "subtype": sub, "offset": off, "size": size, "label": raw[i + 12:i + 28].split(b"\0")[0].decode("ascii", "replace")})
    return out


def image(folder: Path, env: str, board_mcu: str = "") -> dict:
    """What the last build of this program left, ready to send to a board:
    {kind: 'esp', chip, parts: [{name, offset, data}], app}      flash over serial (esptool) / app = update over BLE
    {kind: 'uf2', uf2, dfu: {bin, dat} | None}                    copy to the bootloader drive / update over BLE
    All data is bytes; None when nothing is built yet."""
    import os, zipfile
    b = folder / ".pio" / "build" / env
    if not b.is_dir():
        return None
    if (b / "firmware.uf2").is_file():
        return {"kind": "uf2", "uf2": (b / "firmware.uf2").read_bytes(), "dfu": None}
    if (b / "firmware.hex").is_file() and (b / "firmware.zip").is_file():           # Adafruit nRF52 core
        dfu = None
        with zipfile.ZipFile(b / "firmware.zip") as z:
            names = z.namelist()
            bn, dn = next((n for n in names if n.endswith(".bin")), None), next((n for n in names if n.endswith(".dat")), None)
            if bn and dn:
                dfu = {"bin": z.read(bn), "dat": z.read(dn)}
        fam = next((v for k, v in UF2_FAMILY.items() if k in board_mcu.lower()), UF2_FAMILY["nrf52840"])
        return {"kind": "uf2", "uf2": hex_to_uf2((b / "firmware.hex").read_text("ascii", errors="replace"), fam), "dfu": dfu,
                "zip": (b / "firmware.zip").read_bytes()}
    if (b / "firmware.bin").is_file() and (b / "bootloader.bin").is_file() and (b / "partitions.bin").is_file():
        app, boot, ptab = (b / "firmware.bin").read_bytes(), (b / "bootloader.bin").read_bytes(), (b / "partitions.bin").read_bytes()
        chip = int.from_bytes(app[12:14], "little") if len(app) > 14 and app[0] == 0xE9 else 5
        parts = _esp_partitions(ptab)
        app_at = next((p["offset"] for p in parts if p["type"] == 0), 0x10000)
        ota_at = next((p["offset"] for p in parts if p["type"] == 1 and p["subtype"] == 0), None)
        out = [{"name": "bootloader", "offset": ESP_BOOT_AT.get(chip, 0), "data": boot}, {"name": "partitions", "offset": 0x8000, "data": ptab}]
        if ota_at is not None:        # "start the first app": without it a board that was updated over BLE could keep starting the old copy
            core = Path(os.environ.get("PLATFORMIO_CORE_DIR") or Path.home() / ".platformio")
            f = core / "packages" / "framework-arduinoespressif32" / "tools" / "partitions" / "boot_app0.bin"
            if f.is_file():
                out.append({"name": "boot_app0", "offset": ota_at, "data": f.read_bytes()})
        out.append({"name": "firmware", "offset": app_at, "data": app})
        return {"kind": "esp", "chip": ESP_CHIPS.get(chip, f"chip {chip}"), "parts": out, "app": app,
                "ota": sum(1 for p in parts if p["type"] == 0 and p["subtype"] >= 0x10) >= 2}
    return None
