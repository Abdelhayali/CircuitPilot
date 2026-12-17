"""Step 1: parse the design files into one Design object.

Accepted inputs (any mix, picked by content, not by file name):
  * CircuitPilot / KiCad netlist  (.net, "(export (version ...")
  * CircuitPilot BOM              (-bom.csv: Qty,References,Type,Value,Footprint,LCSC)
  * JLCPCB BOM                    (Comment,Designator,Footprint,LCSC Part #)
  * CircuitPilot project          (.circuit.json: components + nets)
  * EasyEDA netlist JSON          ({"U1": {"props": {...}, "pins": {"1": "GND"}}})
"""
from __future__ import annotations
import csv, io, json, re
from dataclasses import dataclass, field, asdict


@dataclass
class Component:
    ref: str
    value: str = ""
    footprint: str = ""
    lcsc: str = ""
    type: str = ""


@dataclass
class Design:
    name: str = "design"
    components: dict = field(default_factory=dict)   # ref -> Component
    nets: dict = field(default_factory=dict)         # net -> [(ref, pin)]
    pin_names: dict = field(default_factory=dict)    # ref -> {pin: name} (when the input has them)
    sources: list = field(default_factory=list)

    def pin_net(self, ref: str, pin: str):
        for net, nodes in self.nets.items():
            if (ref, str(pin)) in nodes:
                return net
        return None

    def part_pins(self, ref: str) -> dict:
        """pin -> net for one part"""
        return {p: n for n, nodes in self.nets.items() for (r, p) in nodes if r == ref}

    def to_json(self) -> dict:
        return {"name": self.name, "sources": self.sources,
                "components": [asdict(c) for c in self.components.values()],
                "nets": {n: [f"{r}.{p}" for r, p in nodes] for n, nodes in self.nets.items()},
                "pin_names": self.pin_names}


def _comp(d: Design, ref: str) -> Component:
    return d.components.setdefault(ref, Component(ref))


def _expand_refs(text: str) -> list:
    """'C4 C5, R1-R3' -> refs. A range is expanded only when both ends share the prefix."""
    out = []
    for tok in re.split(r"[\s,;]+", text.strip()):
        m = re.fullmatch(r"([A-Za-z]+)(\d+)-\1?(\d+)", tok)
        if m and int(m.group(3)) > int(m.group(2)) and int(m.group(3)) - int(m.group(2)) < 200:
            out += [f"{m.group(1)}{i}" for i in range(int(m.group(2)), int(m.group(3)) + 1)]
        elif tok:
            out.append(tok)
    return out


def parse_kicad_net(text: str, d: Design):
    for m in re.finditer(r'\(comp\s+\(ref\s+"([^"]+)"\)\s*\(value\s+"([^"]*)"\)\s*(?:\(footprint\s+"([^"]*)"\))?', text):
        c = _comp(d, m.group(1))
        c.value, c.footprint = m.group(2), m.group(3) or c.footprint
        lc = re.search(r"\bC\d{3,9}\b", c.footprint or "")
        if lc and not c.lcsc:
            c.lcsc = lc.group(0)
    for m in re.finditer(r'\(net\s+\(code\s+"?[^)"]*"?\)\s*\(name\s+"([^"]*)"\)(.*?)(?=\(net\s+\(code|\Z)', text, re.S):
        nodes = re.findall(r'\(node\s+\(ref\s+"([^"]+)"\)\s*\(pin\s+"([^"]+)"\)', m.group(2))
        if nodes:
            d.nets.setdefault(m.group(1), []).extend((r, p) for r, p in nodes)


def parse_bom_csv(text: str, d: Design):
    rows = list(csv.DictReader(io.StringIO(text.lstrip("﻿"))))
    for row in rows:
        k = {(h or "").strip().lower(): (v or "").strip() for h, v in row.items()}
        refs = k.get("references") or k.get("designator") or k.get("refs") or ""
        for ref in _expand_refs(refs):
            c = _comp(d, ref)
            c.value = c.value or k.get("value") or k.get("comment") or ""
            c.footprint = c.footprint or k.get("footprint", "")
            c.type = c.type or k.get("type", "")
            c.lcsc = k.get("lcsc") or k.get("lcsc part #") or k.get("supplier part") or c.lcsc


def parse_circuit_json(obj: dict, d: Design):
    d.name = obj.get("name") or d.name
    for c in obj.get("components", []):
        k = _comp(d, c["ref"])
        k.value, k.footprint, k.type = str(c.get("value", "")), c.get("footprint", ""), c.get("type", "")
        k.lcsc = c.get("lcscPart") or c.get("lcsc") or ""
    for net, keys in (obj.get("nets") or {}).items():
        for key in keys:
            i = key.rfind(".")
            d.nets.setdefault(net, []).append((key[:i], key[i + 1:]))


def parse_easyeda_netlist(obj: dict, d: Design):
    for ref, part in obj.items():
        if not isinstance(part, dict) or "pins" not in part:
            continue
        props = part.get("props", {})
        c = _comp(d, props.get("Designator", ref))
        c.value = props.get("Value") or props.get("Name") or props.get("Device") or c.value
        c.footprint = props.get("Footprint", c.footprint)
        c.lcsc = props.get("Supplier Part") or props.get("LCSC Part") or c.lcsc
        for pin, net in part["pins"].items():
            if net:
                d.nets.setdefault(net, []).append((c.ref, str(pin)))


def parse_files(files: dict, name: str | None = None) -> Design:
    """files: {filename: text}. Returns the merged Design; raises ValueError when no netlist was found."""
    d = Design(name=name or "design")
    for fname, text in files.items():
        if isinstance(text, bytes):
            text = text.decode("utf-8", "replace")
        head = text.lstrip()[:400]
        kind = None
        if head.startswith("(export"):
            kind = "kicad-netlist"; parse_kicad_net(text, d)
        elif head.startswith("{"):
            obj = json.loads(text)
            if "components" in obj and "nets" in obj:
                kind = "circuitpilot-project"; parse_circuit_json(obj, d)
            elif any(isinstance(v, dict) and "pins" in v for v in obj.values()):
                kind = "easyeda-netlist"; parse_easyeda_netlist(obj, d)
        elif re.search(r"(?i)\b(references|designator)\b", head.splitlines()[0] if head else ""):
            kind = "bom"; parse_bom_csv(text, d)
        d.sources.append({"file": fname, "kind": kind or "ignored"})
        if not name and kind in ("kicad-netlist", "easyeda-netlist") and d.name == "design":
            d.name = re.sub(r"(\.net|\.json|-netlist)$", "", fname.replace("\\", "/").split("/")[-1])
    if not d.nets:
        raise ValueError("No netlist found: upload the .net file (or the .circuit.json) exported by CircuitPilot.")
    for nodes in d.nets.values():
        for r, _ in nodes:
            _comp(d, r)
    return d
