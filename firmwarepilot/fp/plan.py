"""Step 3: the generation plan. Pin map, rails, buses, peripherals and what the goal asks for.

Everything here is worked out from the netlist and the knowledge base; the LLM may refine the result
(prompts/plan.md) but the pipeline also runs without it.
"""
from __future__ import annotations
import re
from .netlist import Design
from .identify import load_kb, ref_prefix

GND_RE = re.compile(r"^(GND|AGND|DGND|VSS|0V)$", re.I)
RAIL_RE = re.compile(r"^(\+?\d+V\d*|VCC|VDD|VBAT|VBUS|VSYS|VIN|3V3|5V)$|(_VDD|_PWR|_VCC)$", re.I)
SERIES = {"R", "L", "FB"}
HINTS = {  # net-name hints for a pin function, used when the knowledge base has no pin table
    "i2c_sda": r"SDA", "i2c_scl": r"SCL", "spi_sck": r"SCK|SCLK|CLK", "spi_mosi": r"MOSI|DIN|SDI|_DI\b",
    "spi_miso": r"MISO|DOUT|SDO|_DO\b", "spi_cs": r"CS|NSS|_SS\b", "uart_rx": r"TX", "uart_tx": r"RX",
}
CLASS_WORDS = {"ecg": r"ecg|ekg|cardiac", "ppg": r"ppg|spo2|pulse|oximet", "imu": r"imu|motion|accel|gyro",
               "temp": r"temp", "analog": r"rssi|analog|signal strength"}
RP2040 = {"i2c_sda": lambda g: g % 2 == 0, "i2c_scl": lambda g: g % 2 == 1,
          "spi_miso": lambda g: g % 4 == 0, "spi_cs": lambda g: True, "spi_sck": lambda g: g % 4 == 2,
          "spi_mosi": lambda g: g % 4 == 3, "uart_tx": lambda g: g % 4 == 0, "uart_rx": lambda g: g % 4 == 1}


def macro(net: str) -> str:
    return "PIN_" + re.sub(r"[^A-Za-z0-9]+", "_", net).strip("_").upper()


def ohms(value: str):
    m = re.match(r"\s*(\d+(?:\.\d+)?)\s*([kKmMrR]?)(\d*)", value or "")
    if not m:
        return None
    n = float(m.group(1) + ("." + m.group(3) if m.group(3) and "." not in m.group(1) else ""))
    return n * {"k": 1e3, "K": 1e3, "M": 1e6, "m": 1e6}.get(m.group(2), 1)


def parse_goal(goal: str, has_ble: bool) -> dict:
    g = goal or ""
    rate = re.search(r"(\d+(?:\.\d+)?)\s*(k?)\s*hz", g, re.I)
    wants_ble = bool(re.search(r"\b(ble|bluetooth)\b", g, re.I))
    wants_serial = bool(re.search(r"\b(serial|usb|uart)\b", g, re.I))
    transport = "ble" if (wants_ble or not wants_serial) and has_ble else "serial"
    return {"text": g, "rate_hz": float(rate.group(1)) * (1000 if rate and rate.group(2) else 1) if rate else None,
            "transport": transport, "asked_ble": wants_ble,
            "classes": [c for c, rx in CLASS_WORDS.items() if re.search(rx, g, re.I)]}


class Planner:
    def __init__(self, d: Design, ident: dict, goal: str):
        self.d, self.ident = d, ident
        self.parts_kb, self.mcus_kb = load_kb()
        self.mcu = ident["mcu"]
        self.kb = self.mcus_kb[self.mcu["kb"]]
        self.goal = parse_goal(goal, self.kb["features"].get("ble", False))
        self.warnings, self.pins = [], {}

    # ---- nets -------------------------------------------------------------------------------------------
    def mcu_pin_on(self, net: str, hop: bool = True):
        """The MCU signal pin a net reaches: directly, or through one series R / L / ferrite."""
        ref = self.mcu["ref"]
        for r, p in self.d.nets.get(net, []):
            if r == ref and p in self.kb["pins"]:
                return p, None
        if hop:
            for r, p in self.d.nets.get(net, []):
                if ref_prefix(r) in SERIES and len(self.d.part_pins(r)) == 2:
                    other = [n for q, n in self.d.part_pins(r).items() if q != p]
                    if other and other[0] != net and not GND_RE.match(other[0]) and not RAIL_RE.search(other[0]):
                        hit = self.mcu_pin_on(other[0], hop=False)
                        if hit:
                            return hit[0], r
        return None

    def use_pin(self, pin: str, net: str) -> str:
        """Register an MCU pin under the name of its own net; returns the PIN_ macro."""
        own = self.d.pin_net(self.mcu["ref"], pin) or net
        e = self.kb["pins"][pin]
        m = macro(own)
        self.pins[m] = {"macro": m, "expr": e["expr"], "mcu_pin": f"{self.mcu['ref']}.{pin}", "port": e["port"],
                        "net": own, "adc": bool(e.get("adc")), "note": e.get("note", "")}
        return m

    # ---- parts ------------------------------------------------------------------------------------------
    def i2c_addr(self, kb: dict, pins: dict) -> str | None:
        spec = kb.get("i2c")
        if not spec:
            return None
        addr = int(spec["base"], 16)
        for bit, func in enumerate(spec["bits"]):
            net = next((n for p, n in pins.items() if kb["pins"].get(p) == func), None)
            if net and not GND_RE.match(net):
                if RAIL_RE.search(net):
                    addr |= 1 << bit
                else:
                    self.warnings.append(f"{func} of an I2C part is on net {net}: address bit {bit} assumed 0.")
        return f"0x{addr:02X}"

    def peripheral(self, part: dict) -> dict:
        kb, ref = self.parts_kb[part["kb"]], part["ref"]
        pins = self.d.part_pins(ref)
        func_of = {p: kb["pins"].get(p) for p in pins}
        per = {"ref": ref, "part": part["kb"], "name": kb["name"], "class": kb["class"], "bus": kb["bus"],
               "driver": kb["driver"], "signals": {}, "roles": {}, "power": [], "missing": [], "active_low": False,
               "lib_deps": kb.get("lib_deps", []), "addr": self.i2c_addr(kb, pins)}
        for func, sig in kb["signals"].items():
            net = next((n for p, n in pins.items() if func_of[p] == func), None)
            if net is None and sig["role"] in HINTS:      # no pin table hit: try the net names on this part
                net = next((n for n in pins.values() if re.search(HINTS[sig["role"]], n, re.I)), None)
            hit = self.mcu_pin_on(net) if net and not GND_RE.match(net) and not (RAIL_RE.search(net) and sig["role"] != "adc") else None
            if not hit:
                if sig["macro"] not in per["signals"]:
                    if not sig.get("optional"):
                        per["missing"].append(func)
                    per["signals"].setdefault(sig["macro"], None)
                continue
            m = self.use_pin(hit[0], net)
            if per["signals"].get(sig["macro"]) and sig["macro"] == "PIN":
                continue
            per["signals"][sig["macro"]] = m
            per["roles"][m] = sig["role"]
            if sig.get("active_low"):
                per["active_low"] = True
            if sig["role"] == "adc" and not self.pins[m]["adc"]:
                self.warnings.append(f"{ref} {func} is on {self.pins[m]['port']}, which is not an ADC pin.")
            if sig["role"] in HINTS and not re.search(HINTS[sig["role"]], net, re.I) and re.search(
                    "|".join(v for k, v in HINTS.items() if k != sig["role"] and k[:3] == sig["role"][:3]), net, re.I):
                self.warnings.append(f"{ref} {func} is on net {net}: the net name suggests another bus signal, check the wiring.")
        for func in kb.get("power", []):
            net = next((n for p, n in pins.items() if func_of[p] == func), None)
            hit = self.mcu_pin_on(net, hop=False) if net else None
            if hit:                                      # supply switched by a GPIO
                m = self.use_pin(hit[0], net)
                if m not in per["power"]:
                    per["power"].append(m)
        if kb.get("stream"):
            per["stream"] = dict(kb["stream"])
        if kb.get("uart"):
            per["baud"] = kb["uart"]["baud"]
        return per

    # ---- rails ------------------------------------------------------------------------------------------
    def rails(self, switched: set) -> list:
        out, ref = [], self.mcu["ref"]
        power_pins = self.kb.get("power_pins", {})
        for net, nodes in self.d.nets.items():
            if GND_RE.match(net):
                continue
            mcu_power = [power_pins[p] for r, p in nodes if r == ref and p in power_pins]
            m = macro(net)
            if m in switched:
                out.append({"net": net, "kind": "switched", "pin": m,
                            "check": "drive the GPIO high and read it back"})
            elif RAIL_RE.search(net) and self.mcu_pin_on(net, hop=False):
                out.append({"net": net, "kind": "switched", "pin": self.use_pin(self.mcu_pin_on(net, hop=False)[0], net),
                            "check": "drive the GPIO high and read it back"})
            elif "3V3" in mcu_power:
                out.append({"net": net, "kind": "main", "check": "the MCU runs from this rail"})
            elif RAIL_RE.search(net) or mcu_power:
                div = self.divider(net)
                out.append({"net": net, "kind": "adc", **div} if div else
                           {"net": net, "kind": "unmeasured", "check": "no ADC path to this rail: measure with a meter"})
        return out

    def divider(self, rail: str):
        """rail -R_top- sense -R_bottom- GND with sense on an ADC pin"""
        for r, p in self.d.nets.get(rail, []):
            if ref_prefix(r) != "R":
                continue
            sense = next((n for q, n in self.d.part_pins(r).items() if q != p), None)
            hit = self.mcu_pin_on(sense, hop=False) if sense else None
            if not hit or not self.kb["pins"][hit[0]].get("adc"):
                continue
            for r2, p2 in self.d.nets.get(sense, []):
                if r2 != r and ref_prefix(r2) == "R":
                    o = next((n for q, n in self.d.part_pins(r2).items() if q != p2), "")
                    top, bot = ohms(self.d.components[r].value), ohms(self.d.components[r2].value)
                    if GND_RE.match(o) and top and bot:
                        return {"pin": self.use_pin(hit[0], sense), "r_top": top, "r_bottom": bot, "top_ref": r, "bottom_ref": r2,
                                "ratio": round((top + bot) / bot, 4), "check": f"ADC through {r} / {r2}"}
        return None

    # ---- the plan ---------------------------------------------------------------------------------------
    def build(self) -> dict:
        pers = [self.peripheral(p) for p in self.ident["parts"]]
        seen = {}
        for per in pers:                                 # MVP: one instance per driver
            per["ok"] = not per["missing"] and (per["driver"] not in seen)
            if per["missing"]:
                self.warnings.append(f"{per['ref']} ({per['name']}): {', '.join(per['missing'])} does not reach an MCU pin; no driver generated.")
            elif per["driver"] in seen:
                self.warnings.append(f"{per['ref']}: second {per['driver']} part; this version generates one instance per driver ({seen[per['driver']]} is used).")
            else:
                seen[per["driver"]] = per["ref"]
        good = [p for p in pers if p["ok"]]

        buses = {}
        for per in good:
            if per["bus"] not in ("i2c", "spi", "uart"):
                continue
            key = tuple(sorted((r, m) for m, r in per["roles"].items() if r.split("_")[0] == per["bus"] and r != "spi_cs"))
            b = buses.setdefault((per["bus"], key), {"type": per["bus"], "pins": {r: m for r, m in key}, "devices": []})
            b["devices"].append({"ref": per["ref"], "driver": per["driver"], **({"addr": per["addr"]} if per["addr"] else {})})
            per["bus_id"] = list(buses).index((per["bus"], key))
        bus_list = list(buses.values())
        for i, b in enumerate(bus_list):
            b["id"] = i

        # one MCU pin used by two buses (e.g. SPI MOSI shared with I2C SDA): they cannot be active together
        owner, conflicts = {}, []
        for b in bus_list:
            for role, m in b["pins"].items():
                if m in owner and owner[m] != b["id"]:
                    conflicts.append({"pin": m, "buses": [owner[m], b["id"]]})
                    self.warnings.append(f"{m} ({self.pins[m]['port']}) is shared by bus {owner[m]} ({bus_list[owner[m]]['type']}) and bus {b['id']} ({b['type']}): the firmware uses one at a time.")
                owner.setdefault(m, b["id"])

        if self.kb["family"] == "rp2040":
            for per in good:
                for m, role in per["roles"].items():
                    g = int(self.pins[m]["expr"])
                    if role in RP2040 and not RP2040[role](g):
                        self.warnings.append(f"{per['ref']}: GP{g} cannot be {role.upper()} on the RP2040 (fixed pin functions); use a PIO or software bus.")

        g = self.goal
        if g["asked_ble"] and g["transport"] != "ble":
            self.warnings.append(f"{self.kb['name']} has no BLE radio: streaming over USB serial instead.")
        streams = [p for p in good if p.get("stream")]
        primary = [p for p in streams if p["class"] in g["classes"]] or streams
        sid, used_buses = 1, set()
        blocked = lambda bid: any(set(c["buses"]) & used_buses and bid in c["buses"] and not {bid} & used_buses for c in conflicts)
        for per in sorted(good, key=lambda p: (p not in primary, not p.get("stream"), p["ref"])):
            bid = per.get("bus_id")
            per["in_app"] = not (bid is not None and blocked(bid))
            if not per["in_app"]:
                self.warnings.append(f"{per['ref']} ({per['driver']}) is left out of the streaming app because its bus shares a pin with a bus in use; the self-test still checks it.")
                continue
            if bid is not None:
                used_buses.add(bid)
            if per.get("stream"):
                s = per["stream"]
                want = g["rate_hz"] if (per in primary and per["class"] in g["classes"] and g["rate_hz"]) else s["default_hz"]
                if want > s["native_hz"]:
                    self.warnings.append(f"{per['ref']}: {want:g} Hz asked, the part gives {s['native_hz']} Hz; using {s['native_hz']} Hz.")
                    want = s["native_hz"]
                s.update(id=sid, rate_hz=want); sid += 1
        for per in good:
            if per.get("stream") and "id" not in per["stream"]:
                per.pop("stream")

        switched = {m for p in good for m in p["power"]}
        rails = self.rails(switched)
        claimed = set(self.pins)
        for pin, e in self.kb["pins"].items():           # every other connected MCU pin still gets its PIN_ name
            net = self.d.pin_net(self.mcu["ref"], pin)
            if net and macro(net) not in claimed:
                self.use_pin(pin, net)
        order = list(self.kb["pins"])
        pins = sorted(self.pins.values(), key=lambda p: order.index(p["mcu_pin"].split(".")[-1]))
        for p in pins:
            p["used_by"] = sorted({per["ref"] for per in good if p["macro"] in per["roles"] or p["macro"] in per["power"]}
                                  | {"rail " + r["net"] for r in rails if r.get("pin") == p["macro"]})
        return {
            "design": self.d.name,
            "mcu": {"ref": self.mcu["ref"], "kb": self.mcu["kb"], "name": self.kb["name"], "family": self.kb["family"], "pio": self.kb["pio"]},
            "goal": g, "pins": pins, "rails": rails, "buses": bus_list, "conflicts": conflicts,
            "peripherals": pers, "unidentified": self.ident["unidentified"], "warnings": self.warnings,
        }


def make_plan(d: Design, ident: dict, goal: str) -> dict:
    if not ident["mcu"]:
        others = ", ".join(f"{c['ref']} = {c['name']}" for c in ident["mcu_candidates"]) or "none found"
        raise ValueError(f"No MCU of the chosen type is in the design (MCU parts seen: {others}). "
                         "Pick the matching MCU type, or add the module to fp/kb/mcus.json.")
    return Planner(d, ident, goal).build()
