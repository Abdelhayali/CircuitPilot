"""Step 2: say what every part is, from the local knowledge base (no LLM needed)."""
from __future__ import annotations
import json, re
from pathlib import Path
from .netlist import Design

KB_DIR = Path(__file__).parent / "kb"
PASSIVE = {"R": "resistor", "C": "capacitor", "L": "inductor", "FB": "ferrite", "Y": "crystal", "X": "crystal",
           "J": "connector", "P": "connector", "TP": "testpoint", "E": "electrode", "H": "hole", "MH": "hole",
           "SW": "switch", "BT": "battery", "F": "fuse", "ANT": "antenna", "Q": "transistor", "FID": "fiducial"}


def load_kb() -> tuple:
    parts = json.loads((KB_DIR / "parts.json").read_text("utf-8"))
    mcus = json.loads((KB_DIR / "mcus.json").read_text("utf-8"))
    extra = KB_DIR / "user"                      # drop-in entries: one JSON object per file
    if extra.is_dir():
        for f in sorted(extra.glob("*.json")):
            e = json.loads(f.read_text("utf-8"))
            (mcus if "family" in e else parts)[f.stem] = e
    return parts, mcus


def ref_prefix(ref: str) -> str:
    m = re.match(r"[A-Za-z]+", ref)
    return m.group(0).upper() if m else ""


def _hit(entry: dict, c) -> str | None:
    if c.lcsc and c.lcsc in entry.get("lcsc", []):
        return "lcsc"
    text = f"{c.value} {c.footprint}"
    for rx in entry.get("match", []):
        if re.search(rx, text, re.I):
            return "name"
    return None


def identify(d: Design, family: str) -> dict:
    """-> {"mcu": {...}|None, "parts": [{ref, kb, how, class, driver...}], "passives": n, "unidentified": [...]}"""
    parts_kb, mcus_kb = load_kb()
    out = {"mcu": None, "mcu_candidates": [], "parts": [], "passives": 0, "unidentified": []}
    for ref, c in d.components.items():
        pre = ref_prefix(ref)
        mc = [(k, e, _hit(e, c)) for k, e in mcus_kb.items()]
        mc = [(k, e, h) for k, e, h in mc if h and pre not in PASSIVE]
        if mc:
            fam = [x for x in mc if x[1]["family"] == family]
            k, e, h = (fam or mc)[0]
            cand = {"ref": ref, "kb": k, "name": e["name"], "family": e["family"], "how": h, "value": c.value}
            out["mcu_candidates"].append(cand)
            if e["family"] == family and not out["mcu"]:
                out["mcu"] = cand
            continue
        found = None
        for k, e in parts_kb.items():
            h = _hit(e, c)
            if k == "led":
                if pre not in e["ref_prefix"]:
                    continue
                if not h and c.type == "led":
                    h = "type"
            elif pre in PASSIVE:
                continue
            if h:
                found = {"ref": ref, "kb": k, "name": e["name"], "class": e["class"], "bus": e["bus"],
                         "driver": e["driver"], "how": h, "value": c.value}
                break
        if found:
            out["parts"].append(found)
        elif pre in PASSIVE or c.type in ("resistor", "capacitor", "inductor"):
            out["passives"] += 1
        elif len(d.part_pins(ref)) >= 3:
            out["unidentified"].append({"ref": ref, "value": c.value, "lcsc": c.lcsc, "pins": len(d.part_pins(ref))})
        else:
            out["passives"] += 1
    return out
