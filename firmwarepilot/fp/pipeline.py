"""The whole pipeline: parse -> identify -> plan -> generate -> (LLM) -> build -> fix loop.

run() calls on_event(step, status, detail) as it goes, so the web UI can show progress.
"""
from __future__ import annotations
import json, re, time
from pathlib import Path
from . import build as B
from .generate import generate
from .identify import identify, load_kb
from .llm import StubLLM, make_llm, parse_files, parse_json, prompt, show_files
from .netlist import parse_files as parse_design
from .plan import make_plan

FAMILIES = {"esp32c3": "ESP32-C3", "rp2040": "RP2040", "nrf52": "nRF52"}
STEPS = ["parse", "identify", "plan", "generate", "llm", "build", "done"]


def _apply_plan_changes(plan: dict, ch: dict):
    for s in ch.get("streams", []):
        for per in plan["peripherals"]:
            if per["ref"] == s.get("ref") and per.get("stream"):
                if s.get("rate_hz"):
                    per["stream"]["rate_hz"] = min(float(s["rate_hz"]), per["stream"]["native_hz"])
                if s.get("in_app") is False:
                    per["in_app"] = False
    for n in ch.get("notes", []):
        if n not in plan["warnings"]:
            plan["warnings"].append(n)


def _related(files: dict, errors: list) -> dict:
    """The files the errors name, plus the project headers those include."""
    names = {e["file"] for e in errors if e["file"] in files} or {"src/main.cpp", "src/selftest.cpp"}
    for n in list(names):
        for inc in re.findall(r'#include "([^"]+)"', files.get(n, "")):
            for cand in (f"include/{inc}", f"include/drivers/{inc}"):
                if cand in files:
                    names.add(cand)
    return {n: files[n] for n in sorted(names) if n in files}


def run(inputs: dict, family: str, goal: str, out_dir: Path, llm_mode: str = "auto", do_build: bool = True,
        max_fix: int = 4, on_event=None, name: str | None = None) -> dict:
    t0 = time.time()
    ev = on_event or (lambda *a: None)
    report = {"family": family, "goal": goal, "steps": [], "ok": False}

    def step(s, status, detail=""):
        report["steps"].append({"step": s, "status": status, "detail": detail, "t": round(time.time() - t0, 1)})
        ev(s, status, detail)

    step("parse", "running")
    design = parse_design(inputs, name)
    step("parse", "ok", f"{len(design.components)} parts, {len(design.nets)} nets")

    step("identify", "running")
    ident = identify(design, family)
    step("identify", "ok", f"MCU {ident['mcu']['ref'] + ' ' + ident['mcu']['name'] if ident['mcu'] else 'not found'}; "
         f"{len(ident['parts'])} known parts, {len(ident['unidentified'])} unknown, {ident['passives']} passives")

    llm = make_llm(llm_mode)
    report["llm"] = llm.name
    offline = isinstance(llm, StubLLM)

    step("plan", "running")
    plan = make_plan(design, ident, goal)
    needs_driver = []
    if not offline:
        try:
            if ident["unidentified"]:
                parts = "\n".join(f"- {u['ref']}: {u['value']} (LCSC {u['lcsc'] or '?'}); pins: " +
                                  ", ".join(f"{p}={n}" for p, n in design.part_pins(u["ref"]).items()) for u in ident["unidentified"])
                got = parse_json(llm.ask(prompt("identify", family=FAMILIES[family], parts=parts), "medium")).get("parts", [])
                plan["llm_identified"] = got
                needs_driver = [g for g in got if g.get("needs_driver")]
            _apply_plan_changes(plan, parse_json(llm.ask(prompt("plan", goal=goal, plan=json.dumps(plan, indent=1)), "medium")))
        except RuntimeError as e:
            plan["warnings"].append(f"LLM step skipped: {e}")
            offline = True
    step("plan", "ok", f"{len(plan['pins'])} pins, {len(plan['buses'])} buses, "
         f"{sum(1 for p in plan['peripherals'] if p.get('ok'))} drivers, {len(plan['warnings'])} warnings")

    step("generate", "running")
    files = generate(plan)
    step("generate", "ok", f"{len(files)} files")

    if offline:
        step("llm", "skipped", "offline mode: template code only" if isinstance(llm, StubLLM) else "LLM not reachable")
    else:
        step("llm", "running", llm.name)
        try:
            parts_kb, _ = load_kb()
            know = "\n".join(f"- {p['ref']} {p['name']}: {parts_kb[p['part']].get('registers', '')}" for p in plan["peripherals"])
            src = {k: v for k, v in files.items() if k.endswith((".cpp", ".h", ".ini"))}
            new = parse_files(llm.ask(prompt("codegen", goal=goal, plan=json.dumps(plan, indent=1), knowledge=know,
                                             files=show_files(src), needs_driver=json.dumps(needs_driver, indent=1) or "none"), "high"))
            new.pop("include/design_pins.h", None)           # the pin map always comes from the netlist
            files.update(new)
            step("llm", "ok", f"{len(new)} files written by {llm.name}")
        except RuntimeError as e:
            step("llm", "failed", str(e))

    out_dir = Path(out_dir)
    B.write_project(files, out_dir)
    report["builds"], all_ok = [], True
    if not do_build:
        step("build", "skipped", "build not requested")
    elif not B.pio_available():
        step("build", "skipped", "PlatformIO is not installed: not compiled")
        all_ok = False
    else:
        for env in ("app", "selftest"):
            for attempt in range(1, max_fix + 2):
                step("build", "running", f"{env}, attempt {attempt}")
                r = B.build(out_dir, env)
                r["attempt"] = attempt
                report["builds"].append({k: v for k, v in r.items() if k != "log_tail"} | ({"log_tail": r["log_tail"][-1500:]} if not r["ok"] else {}))
                if r["ok"]:
                    break
                if offline or attempt > max_fix or not r["errors"]:
                    break
                try:
                    fixed = parse_files(llm.ask(prompt(
                        "fix", board=plan["mcu"]["name"], env=env, attempt=attempt, max_attempts=max_fix,
                        errors="\n".join(f"{e['file']}:{e['line']}: {e['message']}" for e in r["errors"][:30]),
                        files=show_files(_related(files, r["errors"]))), "high"))
                except RuntimeError as e:
                    step("build", "failed", f"fix step: {e}")
                    break
                fixed.pop("include/design_pins.h", None)
                if not fixed:
                    break
                files.update(fixed)
                B.write_project(fixed, out_dir)
            all_ok &= r["ok"]
            size = r.get("size", {}).get("flash")
            step("build", "ok" if r["ok"] else "failed",
                 f"{env}: " + (f"built, flash {size['percent']}%" if r["ok"] and size else "built" if r["ok"] else
                               f"{len(r['errors'])} errors after {r['attempt']} attempt(s)"))
    report.update(ok=all_ok, design=plan["design"], mcu=plan["mcu"]["name"], warnings=plan["warnings"],
                  files=sorted(files), seconds=round(time.time() - t0, 1), usage=getattr(llm, "usage", None))
    (out_dir / "build_report.json").write_text(json.dumps(report, indent=1), "utf-8")
    step("done", "ok" if all_ok else "failed", str(out_dir))
    return report
