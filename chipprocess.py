"""Process profiles for ChipPilot's analog side: everything that belongs to one chip process (device models, device
names, how a device is written in a netlist, the layout rules, how DRC and LVS are run) is data, not code.

The IHP SG13G2 profile is built in. A process under NDA gets its own profile as a JSON file in
<data>/chip/processes/ on the user's PC: that folder is never part of the program or of its repository, and nothing
in a profile is sent anywhere. See docs/PROCESS_PROFILE.md for every field.

Also here: running Calibre (Siemens) for DRC and LVS on the machine that has it, and reading its reports."""
import json
import os
import re
import shutil
import subprocess

IHP_MODELS = "/pdk/ihp-sg13g2/libs.tech/ngspice/models"
_MOS_LVS = "M{name} {d} {g} {s} {b} {model} w={w}u l={l}u ng={fingers} m={mult}"
_MOS_PARAMS = {"w": "w", "l": "l", "fingers": "ng", "mult": "m"}

IHP = {
    "id": "ihp-sg13g2", "name": "IHP SG13G2, 130 nm (open)", "builtin": True,
    "note": "The open IHP process: models, device generators and rule decks come with the chip tools.",
    "supply": 1.2,
    "sim": {
        "models_dir": "",
        "lib": [f".lib {IHP_MODELS}/cornerMOSlv.lib mos_{{mos}}", f".lib {IHP_MODELS}/cornerMOShv.lib mos_{{mos}}", f".lib {IHP_MODELS}/cornerRES.lib res_{{rc}}",
                f".lib {IHP_MODELS}/cornerCAP.lib cap_{{rc}}", f".lib {IHP_MODELS}/cornerHBT.lib hbt_{{rc}}", f".lib {IHP_MODELS}/cornerDIO.lib dio_{{dio}}"],
        "corners": {"tt": {"mos": "tt", "rc": "typ", "dio": "tt"}, "ss": {"mos": "ss", "rc": "wcs", "dio": "ss"}, "ff": {"mos": "ff", "rc": "bcs", "dio": "ff"},
                    "sf": {"mos": "sf", "rc": "typ", "dio": "tt"}, "fs": {"mos": "fs", "rc": "typ", "dio": "tt"}},
        "init": ["set ngbehavior=hsa", "set noinit", "osdi /opt/analog/osdi/psp103.osdi", "osdi /opt/analog/osdi/psp103_nqs.osdi", "osdi /opt/analog/osdi/r3_cmc.osdi", "osdi /opt/analog/osdi/mosvar.osdi"],
        "options": ".options gmin=1e-18 abstol=1e-16 reltol=1e-4",
    },
    "devices": {
        "sg13_lv_nmos": {"type": "nmos", "prefix": "X", "pins": ["d", "g", "s", "b"], "params": _MOS_PARAMS, "lvs": _MOS_LVS, "pcell": "nmos", "use": "thin oxide, 1.2 V"},
        "sg13_lv_pmos": {"type": "pmos", "prefix": "X", "pins": ["d", "g", "s", "b"], "params": _MOS_PARAMS, "lvs": _MOS_LVS, "pcell": "pmos",
                         "use": "thin oxide, 1.2 V; huge gates leak, so do not use them for inputs biased through pseudo-resistors"},
        "sg13_hv_nmos": {"type": "nmos", "thick": True, "prefix": "X", "pins": ["d", "g", "s", "b"], "params": _MOS_PARAMS, "lvs": _MOS_LVS, "pcell": "nmosHV", "use": "thick oxide, 3.3 V, l >= 0.45u; no gate leakage"},
        "sg13_hv_pmos": {"type": "pmos", "thick": True, "prefix": "X", "pins": ["d", "g", "s", "b"], "params": _MOS_PARAMS, "lvs": _MOS_LVS, "pcell": "pmosHV", "use": "thick oxide, 3.3 V, l >= 0.45u; no gate leakage"},
        "cap_cmim": {"type": "cap", "prefix": "X", "pins": ["plus", "minus"], "params": {"w": "w", "l": "l", "mult": "m"}, "lvs": "C{name} {plus} {minus} {model} w={w}u l={l}u m={mult}", "pcell": "cmim",
                     "use": "MIM capacitor, 1.5 fF/um2; connect PLUS to the driven node and MINUS to the high-impedance node"},
        "rhigh": {"type": "res", "prefix": "X", "pins": ["a", "b", "bn"], "params": {"w": "w", "l": "l", "bends": "b"}, "bends": "series", "lvs": "R{name} {a} {b} {model} w={w}u l={l}u b=0 m=1", "pcell": "rhigh",
                  "use": "about 1360 ohm per square, w=0.5u; total length = (b+1)*l; the third pin is the substrate (vss)"},
        "rppd": {"type": "res", "prefix": "X", "pins": ["a", "b", "bn"], "params": {"w": "w", "l": "l", "bends": "b"}, "bends": "series", "lvs": "R{name} {a} {b} {model} w={w}u l={l}u b=0 m=1", "pcell": "rppd", "use": "260 ohm per square"},
        "rsil": {"type": "res", "prefix": "X", "pins": ["a", "b", "bn"], "params": {"w": "w", "l": "l", "bends": "b"}, "bends": "series", "lvs": "R{name} {a} {b} {model} w={w}u l={l}u b=0 m=1", "pcell": "rsil", "use": "7 ohm per square"},
    },
    "layout": {"generator": "ihp-pcells"},
    "checks": {"drc": {"tool": "klayout-ihp"}, "lvs": {"tool": "klayout-ihp"}},
}

# ---------- two more open processes. Their models are loaded device by device: only what a circuit uses ----------
_X_MOS = {"w": "w", "l": "l", "fingers": "nf", "mult": "m"}


def _mos(kind, use, lmin, wmin, implant, lib=None, thick=False, prefix="", unit="", **draw):
    # Magic writes a transistor without its fingers: width in total, and parallel ones are added up
    d = {"type": kind, "prefix": "X", "pins": ["d", "g", "s", "b"], "params": _X_MOS, "lvs": "X{name} {d} {g} {s} {b} {model} w={w}%s l={l}%s m={mult}" % (unit, unit),
         "lmin": lmin, "wmin": wmin, "draw": dict({"kind": "mos", "implant": implant}, **draw), "use": use}
    if thick:
        d["thick"] = True
    if lib:
        d["lib"] = lib
    return d


_SN, _SR = "/pdk/sky130A/libs.tech/ngspice/", "/pdk/sky130A/libs.ref/sky130_fd_pr/spice/sky130_fd_pr__"
_sl = lambda n: [f".include {_SR}{n}__{{mos}}.corner.spice", f".include {_SR}{n}__mismatch.corner.spice"]
SKY130 = {
    "id": "sky130A", "name": "SkyWater SKY130, 130 nm (open)", "builtin": True, "library": "",
    "note": "The open SkyWater process. Models from the foundry; DRC with Magic, LVS with Netgen.", "supply": 1.8,
    "sim": {
        "size_unit": "um",
        "lib": [".param mc_mm_switch=0 mc_pr_switch=0", f".include {_SN}all.spice", f".include {_SN}r+c/res_{{rc}}__cap_{{rc}}.spice", f".include {_SN}r+c/res_{{rc}}__cap_{{rc}}__lin.spice"],
        "corners": {"tt": {"mos": "tt", "rc": "typical"}, "ss": {"mos": "ss", "rc": "high"}, "ff": {"mos": "ff", "rc": "low"}, "sf": {"mos": "sf", "rc": "typical"}, "fs": {"mos": "fs", "rc": "typical"}},
        "init": ["set ngbehavior=hsa", "set skywaterpdk", "set ng_nomodcheck", "set noinit"], "options": ".options gmin=1e-15 abstol=1e-14 reltol=1e-4",
        "mc": [[".param mc_mm_switch=0 mc_pr_switch=0", ".param mc_mm_switch=1 mc_pr_switch=0"]], "mc_note": "mismatch between devices only",
    },
    "devices": {
        "sky130_fd_pr__nfet_01v8": _mos("nmos", "1.8 V, threshold about 0.6 V", 0.15, 0.42, "nSD", _sl("nfet_01v8")),
        "sky130_fd_pr__pfet_01v8": _mos("pmos", "1.8 V, threshold about -1.0 V", 0.15, 0.55, "pSD", _sl("pfet_01v8")),
        "sky130_fd_pr__nfet_g5v0d10v5": _mos("nmos", "thick oxide, up to 5 V", 0.5, 0.42, "nSD", _sl("nfet_g5v0d10v5"), thick=True),
        "sky130_fd_pr__pfet_g5v0d10v5": _mos("pmos", "thick oxide, up to 5 V", 0.5, 0.42, "pSD", _sl("pfet_g5v0d10v5"), thick=True),
        "sky130_fd_pr__cap_mim_m3_1": {
            "type": "cap", "prefix": "X", "pins": ["plus", "minus"], "params": {"w": "w", "l": "l", "mult": "m"}, "lib": [], "density": 2.0, "wmin": 2.0,
            "lvs": "X{name} {plus} {minus} {model} w={w} l={l} m={mult}", "use": "MIM capacitor, 2 fF/um2, at least 2 x 2 um",
            "draw": {"kind": "shapes", "gap": 1.6, "shapes": [
                {"layer": "MIM", "x": [0, "w"], "y": [0, "l"]}, {"layer": "Metal4", "x": [-0.4, "w+0.4"], "y": [-0.4, "l+0.4"]}, {"layer": "Metal4", "x": [-1.5, -0.3], "y": [0, 0.5]},
                {"layer": "Via4", "x": [0.3, "w-0.3"], "y": [0.3, "l-0.3"], "array": {"size": 0.2, "pitch": 0.8}}, {"layer": "Metal5", "x": [0.1, "w-0.1"], "y": [0.1, "l-0.1"]}, {"layer": "Metal5", "x": [-3.4, 0.5], "y": [1.0, 1.5]}],
                "pins": {"plus": {"layer": "Metal5", "x": [-3.4, -2.9], "y": [1.0, 1.5]}, "minus": {"layer": "Metal4", "x": [-1.5, -1.0], "y": [0, 0.5]}}}},
        "sky130_fd_pr__res_high_po_0p69": {
            "type": "res", "prefix": "X", "pins": ["a", "b", "bn"], "params": {"l": "l"}, "fixed": {"w": 0.69}, "ohm": 339,
            "lib": [],      # all.spice has it already; a second definition stops ngspice
            "lvs": "X{name} {a} {b} {bn} {model} l={l}", "use": "poly resistor, 0.69 um wide, about 340 ohm per square plus 390 ohm for the ends; the third pin is the substrate (vss)",
            "draw": {"kind": "shapes", "gap": 1.3, "shapes": [
                {"layer": "GatPoly", "x": [0, "w"], "y": [-2.16, "l+2.16"]}, {"layer": "ResMark", "x": [0, "w"], "y": [0, "l"]}, {"layer": "HighRes", "x": ["w/2-0.845", "w/2+0.845"], "y": [-2.4, "l+2.4"]},
                {"layer": "pSD", "x": ["w/2-0.845", "w/2+0.845"], "y": [-2.4, "l+2.4"]}, {"layer": "PolyContact", "x": ["w/2-0.355", "w/2+0.355"], "y": [-2.26, "l+2.26"]},
                {"layer": "Cont", "x": ["w/2-0.095", "w/2+0.095"], "y": [-2.08, -0.08]}, {"layer": "Cont", "x": ["w/2-0.095", "w/2+0.095"], "y": ["l+0.08", "l+2.08"]},
                {"layer": "Metal1", "x": ["w/2-0.175", "w/2+0.175"], "y": [-2.16, 0]}, {"layer": "Metal1", "x": ["w/2-0.175", "w/2+0.175"], "y": ["l", "l+2.16"]}],
                "pins": {"a": {"layer": "Metal1", "x": ["w/2-0.175", "w/2+0.175"], "y": [-1.4, -1.0]}, "b": {"layer": "Metal1", "x": ["w/2-0.175", "w/2+0.175"], "y": ["l+1.0", "l+1.4"]}}}},
    },
    "layout": {"generator": "rules",
               # wiring: capacitance from the table of the PDK's Magic file, resistance from the same file (ohm per square, ohm per via)
               "wires": {"table": "/pdk/sky130A/libs.tech/magic/sky130A.tech", "names": {"*poly": "GatPoly", "allpolynonres": "GatPoly", "allli": "Metal1", "allm1": "Metal2", "allm2": "Metal3", "allm3": "Metal4", "allm4": "Metal5", "nwell": "sub"},
                         "sheet": {"Metal1": 10.5, "Metal2": 0.105, "Metal3": 0.105, "Metal4": 0.038, "Metal5": 0.038}, "via": 2.0, "vias": [1.6, 2.0, 0.5, 0.5], "contact": 52.0},
               "lef": {"Metal1": "li1", "Metal2": "met1", "Metal3": "met2", "Metal4": "met3", "Metal5": "met4"}, "layers": {"Activ": [65, 20], "Tap": [65, 44], "GatPoly": [66, 20], "Cont": [66, 44], "nSD": [93, 44], "pSD": [94, 20], "NWell": [64, 20], "ThickGateOx": [75, 20], "PolyContact": [95, 20], "Metal1": [67, 20], "Via1": [67, 44],
                          "Metal2": [68, 20], "Via2": [68, 44], "Metal3": [69, 20], "Via3": [69, 44], "Metal4": [70, 20], "Via4": [70, 44], "Metal5": [71, 20], "MIM": [89, 44], "HighRes": [86, 20], "ResMark": [66, 13], "Metal3.pin": [69, 16], "Metal3.text": [69, 5], "Metal4.text": [70, 5],
                          "prBoundary": [235, 4], "Metal1.pin": [67, 16]},
               "rules": {"contact": 0.17, "contact_space": 0.19, "active_over_contact": 0.08, "gate_to_contact": 0.09, "gate_over_active": 0.2, "implant_over_active": [0.13, 0.13], "thick_over_active": 0.4, "thick_covers_well": True, "pads": {"Metal4": [0.5, 0.52]}, "m1_width": 0.17,
                         "via": 0.17, "vias": {"Via2": 0.15, "Via3": 0.2, "Via4": 0.2}, "pad": [0.38, 0.42], "wire": 0.3, "pitch": 0.84, "stub_space": 0.64, "tap_layer": "Tap", "tap_implant_n": "nSD", "tap_first": 0.3, "tap_implant_over": 0.13, "poly_contact_mark": ["PolyContact", 0.11]}},
    "checks": {"drc": {"tool": "magic", "rc": "/pdk/sky130A/libs.tech/magic/sky130A.magicrc", "style": "drc(full)",
                       "skip": ["rpm.1"],       # Magic draws this implant again by itself and measures its own drawing; the KLayout deck measures the one in the file
                       "deck": "/pdk/sky130A/libs.tech/klayout/drc/sky130A_mr.drc", "deck_args": "-rd feol=true -rd beol=true -rd offgrid=true -rd seal=false -rd floating_met=false"}, "lvs": {"tool": "netgen", "setup": "/pdk/sky130A/libs.tech/netgen/sky130A_setup.tcl"}},
}

_GN = "/pdk/gf180mcuD/libs.tech/ngspice/"
GF180 = {
    "id": "gf180mcuD", "name": "GlobalFoundries GF180MCU, 180 nm (open)", "builtin": True, "library": "",
    "note": "The open GlobalFoundries 180 nm process (variant D). Models from the foundry; DRC with Magic, LVS with Netgen.", "supply": 3.3,
    "sim": {
        "lib": [f".include {_GN}design.ngspice", f".lib {_GN}sm141064.ngspice {{mos}}"],
        "corners": {"tt": {"mos": "typical", "rc": "typical"}, "ss": {"mos": "ss", "rc": "ss"}, "ff": {"mos": "ff", "rc": "ff"}, "sf": {"mos": "sf", "rc": "typical"}, "fs": {"mos": "fs", "rc": "typical"}},
        "init": ["set ngbehavior=hsa", "set noinit"], "options": ".options gmin=1e-15 abstol=1e-14 reltol=1e-4",
        "mc": [["ngspice {mos}", "ngspice statistical"], ["design.ngspice", "design.ngspice\n.param sw_stat_global=1 sw_stat_mismatch=1"]], "mc_note": "",
    },
    "devices": {
        "nfet_03v3": _mos("nmos", "3.3 V", 0.28, 0.22, "nSD", unit="u"), "pfet_03v3": _mos("pmos", "3.3 V", 0.28, 0.22, "pSD", unit="u"),
        "nfet_06v0": _mos("nmos", "thick oxide, up to 6 V", 0.7, 0.3, "nSD", thick=True, unit="u"), "pfet_06v0": _mos("pmos", "thick oxide, up to 6 V", 0.5, 0.3, "pSD", thick=True, unit="u"),
        "cap_mim_2f0_m4m5_noshield": {
            "type": "cap", "prefix": "X", "pins": ["plus", "minus"], "params": {"w": "c_width", "l": "c_length", "mult": "m"}, "lib": [f".lib {_GN}sm141064.ngspice mimcap_{{rc}}"], "density": 2.0, "wmin": 5.0,
            "lvs": "X{name} {plus} {minus} {model} c_width={w}u c_length={l}u m={mult}", "use": "MIM capacitor, 2 fF/um2, at least 5 x 5 um",
            "draw": {"kind": "shapes", "gap": 1.8, "shapes": [
                {"layer": "MIM", "x": [0, "w"], "y": [0, "l"]}, {"layer": "CapMark", "x": [-0.6, "w+0.6"], "y": [-0.6, "l+0.6"]}, {"layer": "CapLength", "x": [0, "w"], "y": [0, 0.1]}, {"layer": "Metal4", "x": [-0.7, "w+0.7"], "y": [-0.7, "l+0.7"]},
                {"layer": "Metal4", "x": [-1.8, -0.6], "y": [0, 0.5]}, {"layer": "Via4", "x": [0.5, "w-0.5"], "y": [0.5, "l-0.5"], "array": {"size": 0.26, "pitch": 1.0}}, {"layer": "Metal5", "x": [0.2, "w-0.2"], "y": [0.2, "l-0.2"]}, {"layer": "Metal5", "x": [-3.9, 0.6], "y": [1.2, 1.9]}],
                "pins": {"plus": {"layer": "Metal5", "x": [-3.9, -3.3], "y": [1.2, 1.9]}, "minus": {"layer": "Metal4", "x": [-1.8, -1.3], "y": [0, 0.5]}}}},
        "ppolyf_u": {
            "type": "res", "prefix": "X", "pins": ["a", "b", "bn"], "params": {"w": "r_width", "l": "r_length"}, "ohm": 315, "wmin": 0.8, "lib": [f".lib {_GN}sm141064.ngspice res_{{rc}}"],
            "lvs": "X{name} {a} {b} {bn} {model} r_width={w}u r_length={l}u", "use": "poly resistor, about 315 ohm per square, w at least 0.8 um; the third pin is the substrate (vss)",
            "draw": {"kind": "shapes", "gap": 1.0, "shapes": [
                {"layer": "GatPoly", "x": [0, "w"], "y": [-0.66, "l+0.66"]}, {"layer": "SAB", "x": [-0.3, "w+0.3"], "y": [0, "l"]}, {"layer": "ResMark", "x": [0, "w"], "y": [0, "l"]}, {"layer": "pSD", "x": [-0.4, "w+0.4"], "y": [-0.96, "l+0.96"]},
                {"layer": "Cont", "x": [0.1, "w-0.1"], "y": [-0.44, -0.22], "array": {"size": 0.22, "pitch": 0.5}}, {"layer": "Cont", "x": [0.1, "w-0.1"], "y": ["l+0.22", "l+0.44"], "array": {"size": 0.22, "pitch": 0.5}},
                {"layer": "Metal1", "x": [0, "w"], "y": [-0.54, -0.12]}, {"layer": "Metal1", "x": [0, "w"], "y": ["l+0.12", "l+0.54"]}],
                "pins": {"a": {"layer": "Metal1", "x": [0, "w"], "y": [-0.54, -0.12]}, "b": {"layer": "Metal1", "x": [0, "w"], "y": ["l+0.12", "l+0.54"]}}}},
    },
    "layout": {"generator": "rules",
               "wires": {"table": "/pdk/gf180mcuD/libs.tech/magic/gf180mcuD.tech", "names": {"*poly": "GatPoly", "allpolynonres": "GatPoly", "allm1": "Metal1", "allm2": "Metal2", "allm3": "Metal3", "allm4": "Metal4", "allm5": "Metal5", "nwell": "sub"},
                         "sheet": {"Metal1": 0.09, "Metal2": 0.09, "Metal3": 0.09, "Metal4": 0.09, "Metal5": 0.04}, "via": 4.5, "contact": 8.0},
               "lef": {k: k for k in ("Metal1", "Metal2", "Metal3", "Metal4", "Metal5")}, "layers": {"Activ": [22, 0], "GatPoly": [30, 0], "Cont": [33, 0], "nSD": [32, 0], "pSD": [31, 0], "NWell": [21, 0], "ThickGateOx": [55, 0], "Metal1": [34, 0], "Via1": [35, 0], "Metal2": [36, 0], "Via2": [38, 0], "Metal3": [42, 0], "Via3": [40, 0],
                          "Metal4": [46, 0], "Via4": [41, 0], "Metal5": [81, 0], "MIM": [75, 0], "CapMark": [117, 5], "CapLength": [117, 10], "SAB": [49, 0], "ResMark": [110, 5], "Metal3.pin": [42, 0], "Metal3.text": [42, 10], "Metal4.text": [46, 10], "prBoundary": [0, 0], "Metal1.pin": [34, 0]},
               "rules": {"contact": 0.22, "contact_space": 0.28, "active_over_contact": 0.08, "gate_to_contact": 0.16, "gate_over_active": 0.24, "implant_over_active": [0.24, 0.24], "thick_over_active": 0.5, "thick_covers_well": True, "thick_poly_shift": 0.2, "thick_over_poly": 0.42, "m1_width": 0.34, "via": 0.26, "pad": [0.38, 0.42], "wire": 0.3,
                         "pitch": 0.84, "stub_space": 0.7, "tap_implant_n": "nSD", "tap_first": 0.3, "tap_implant_over": 0.16}},
    "checks": {"drc": {"tool": "magic", "rc": "/pdk/gf180mcuD/libs.tech/magic/gf180mcuD.magicrc", "style": "drc(full)",
                       "deck": "/pdk/gf180mcuD/libs.tech/klayout/tech/drc/gf180mcu.drc", "deck_args": "-rd feol=true -rd beol=true -rd offgrid=true -rd conn_drc=true -rd metal_level=5LM -rd metal_top=11K -rd mim_option=B -rd variant=D"}, "lvs": {"tool": "netgen", "setup": "/pdk/gf180mcuD/libs.tech/netgen/gf180mcuD_setup.tcl"}},
}
IHP["library"] = "SG13_dev"
for _n, _l, _w in (("sg13_lv_nmos", 0.13, 0.15), ("sg13_lv_pmos", 0.13, 0.15), ("sg13_hv_nmos", 0.45, 0.3), ("sg13_hv_pmos", 0.45, 0.3)):
    IHP["devices"][_n].update(lmin=_l, wmin=_w)
IHP["devices"]["cap_cmim"].update(density=1.5, wmin=1.14)
for _n, _o in (("rhigh", 1360), ("rppd", 260), ("rsil", 7)):
    IHP["devices"][_n].update(ohm=_o, wmin=0.5)
BUILTIN = {q["id"]: q for q in (IHP, SKY130, GF180)}


def for_circuit(p, netlist):
    """the profile with the model files of the devices this netlist uses, and nothing else (a SkyWater transistor type is a megabyte)"""
    words, extra = set(re.findall(r"[a-z_][\w.]*", str(netlist).lower())), []
    for n, d in (p.get("devices") or {}).items():
        if n in words and isinstance(d, dict):
            extra += [l for l in d.get("lib") or [] if l not in extra]
    return dict(p, sim=dict(p["sim"], lib=list(p["sim"].get("lib") or []) + extra)) if extra else p


# what a new private profile starts from: every value here is a placeholder to be replaced from the process' own documents
TEMPLATE = {
    "id": "my-process", "name": "My process (private)",
    "note": "Fill this in from your process documents. This file stays on this PC.",
    "supply": 1.2,
    "sim": {
        "models_dir": "D:\\pdk\\models",
        "lib": [".lib /models/your_models.lib {mos}"],
        "corners": {"tt": {"mos": "tt"}, "ss": {"mos": "ss"}, "ff": {"mos": "ff"}, "sf": {"mos": "sf"}, "fs": {"mos": "fs"}},
        "init": ["set ngbehavior=hs"],
        "options": ".options gmin=1e-15 abstol=1e-14 reltol=1e-4",
    },
    "devices": {
        "nch": {"type": "nmos", "prefix": "M", "pins": ["d", "g", "s", "b"], "params": {"w": "w", "l": "l", "fingers": "nf", "mult": "m"},
                "lvs": "M{name} {d} {g} {s} {b} {model} w={w}u l={l}u nf={fingers} m={mult}", "use": "core NMOS"},
        "pch": {"type": "pmos", "prefix": "M", "pins": ["d", "g", "s", "b"], "params": {"w": "w", "l": "l", "fingers": "nf", "mult": "m"},
                "lvs": "M{name} {d} {g} {s} {b} {model} w={w}u l={l}u nf={fingers} m={mult}", "use": "core PMOS"},
    },
    "layout": {"generator": "", "layers": {"Activ": [0, 0], "GatPoly": [0, 0], "Cont": [0, 0], "Metal1": [0, 0]}, "rules": {"contact": 0.0, "contact_space": 0.0}},
    "checks": {"run": {"how": "wsl", "distro": "Ubuntu"},
               "drc": {"tool": "calibre", "rules": "/path/on/that/machine/to/the/DRC/rule/file", "command": "calibre -drc -hier {header}"},
               "lvs": {"tool": "calibre", "rules": "/path/on/that/machine/to/the/LVS/rule/file", "command": "calibre -lvs -hier {header}"}},
}
TYPES = ("nmos", "pmos", "cap", "res", "diode", "other")


def folder(data):
    return os.path.join(data, "chip", "processes")


def problems(p):
    """what is wrong with a profile: [text]; empty when it can be used"""
    out = []
    if not isinstance(p, dict):
        return ["a profile is a JSON object"]
    if not re.fullmatch(r"[A-Za-z0-9][\w.-]{1,40}", str(p.get("id") or "")):
        out.append("id: a short name without spaces (letters, digits, - _ .)")
    sim = p.get("sim") if isinstance(p.get("sim"), dict) else {}
    if not isinstance(sim.get("lib"), list) or not all(isinstance(l, str) and l.strip().startswith((".lib", ".include", ".inc", ".model", ".param", "*")) for l in sim.get("lib") or []):
        out.append("sim.lib: a list of .lib / .include lines for the device models")
    if not isinstance(sim.get("corners"), dict) or not sim.get("corners"):
        out.append("sim.corners: at least one corner, for example { \"tt\": { \"mos\": \"tt\" } }")
    for l in sim.get("lib") or []:
        for k in re.findall(r"\{(\w+)\}", str(l)):
            if any(k not in (c or {}) for c in (sim.get("corners") or {}).values()):
                out.append(f"sim.lib uses {{{k}}}, which not every corner defines")
    for l in sim.get("init") or []:
        if not re.match(r"\s*(set|unset|osdi|option|\*)\b", str(l)):
            out.append(f"sim.init: only set, unset, osdi and option lines are allowed, not: {str(l)[:40]}")
    devs = p.get("devices") if isinstance(p.get("devices"), dict) else {}
    if not devs:
        out.append("devices: at least one device")
    for name, d in devs.items():
        if not re.fullmatch(r"[a-z_][\w.]*", str(name)):
            out.append(f"devices: the name {name} must be lower case, as it is written in a netlist")
        if not isinstance(d, dict) or d.get("type") not in TYPES:
            out.append(f"devices.{name}.type: one of " + ", ".join(TYPES))
            continue
        if not isinstance(d.get("pins"), list) or len(d["pins"]) < 2:
            out.append(f"devices.{name}.pins: the pins in netlist order")
        if d["type"] in ("nmos", "pmos") and [x for x in ("d", "g", "s", "b") if x not in (d.get("pins") or [])]:
            out.append(f"devices.{name}.pins: a transistor has the pins d, g, s, b")
        if str(d.get("prefix") or "X").upper() not in ("X", "M", "R", "C", "D", "Q"):
            out.append(f"devices.{name}.prefix: the first letter of its netlist line (X, M, R, C, D or Q)")
    return sorted(set(out))


def load(data):
    """every usable profile: {id: profile}; the built-in one first. Private profiles are read from <data>/chip/processes/*.json"""
    out = dict(BUILTIN)
    d = folder(data)
    for n in sorted(os.listdir(d)) if os.path.isdir(d) else []:
        if not n.lower().endswith(".json") or n.lower().endswith(".template.json"):
            continue
        try:
            with open(os.path.join(d, n), encoding="utf-8") as f:
                p = json.load(f)
        except (OSError, ValueError) as e:
            out["?" + n] = {"id": "?" + n, "name": n, "broken": [f"not valid JSON: {e}"], "file": os.path.join(d, n)}
            continue
        bad = problems(p)
        pid = str(p.get("id") or "?" + n) if isinstance(p, dict) else "?" + n
        if pid in BUILTIN:
            bad.append("this id belongs to a built-in process")
            pid = "?" + n
        q = dict(p if isinstance(p, dict) else {}, id=pid, file=os.path.join(d, n), private=True)
        if bad:
            q["broken"] = bad
        out[pid] = q
    return out


def get(data, pid):
    """the profile to work with; raises ValueError with what to do"""
    all_ = load(data)
    p = all_.get(str(pid or IHP["id"]))
    if not p:
        raise ValueError(f"there is no process '{pid}' on this PC. Processes: " + ", ".join(k for k in all_ if not k.startswith("?")))
    if p.get("broken"):
        raise ValueError(f"the process file {os.path.basename(p.get('file', ''))} cannot be used: " + "; ".join(p["broken"][:4]))
    return p


def public(p):
    """what the page and the assistant are told about a process (no paths, no rule values)"""
    return {"id": p["id"], "name": p.get("name") or p["id"], "note": p.get("note") or "", "private": bool(p.get("private")), "broken": p.get("broken") or [],
            "supply": p.get("supply"), "library": p.get("library") or "", "corners": list(((p.get("sim") or {}).get("corners") or {}).keys()),
            "layout": bool((p.get("layout") or {}).get("generator")), "drc": ((p.get("checks") or {}).get("drc") or {}).get("tool") or "", "lvs": ((p.get("checks") or {}).get("lvs") or {}).get("tool") or "",
            "devices": [{"name": n, "type": d.get("type"), "thick": bool(d.get("thick")), "prefix": str(d.get("prefix") or "X").upper(), "pins": d.get("pins") or [],
                         "params": d.get("params") or {}, "limits": {k: d[k] for k in ("lmin", "wmin", "density", "ohm", "widths", "fixed") if k in d}, "use": d.get("use") or "", "drawn": bool(d.get("pcell") or d.get("draw"))} for n, d in (p.get("devices") or {}).items() if isinstance(d, dict)]}


def write_template(data):
    """puts an example file into the processes folder (never over an existing one); returns its path"""
    d = folder(data)
    os.makedirs(d, exist_ok=True)
    path = os.path.join(d, "my-process.template.json")
    if not os.path.exists(path):
        with open(path, "w", encoding="utf-8", newline="\n") as f:
            json.dump(TEMPLATE, f, indent=1)
    return path


def lib_lines(p, corner):
    c = ((p.get("sim") or {}).get("corners") or {}).get(corner)
    if c is None:
        raise ValueError("this process has the corners " + ", ".join((p.get("sim") or {}).get("corners") or {}))
    return [re.sub(r"\{(\w+)\}", lambda m: str(c.get(m.group(1), m.group(0))), l) for l in (p.get("sim") or {}).get("lib") or []]


def device(p, name):
    d = (p.get("devices") or {}).get(str(name).lower())
    return d if isinstance(d, dict) else None


# ---------- Calibre ----------
def calibre_header(kind, rules, gds, top, netlist="", rundir="."):
    """the small control file that points Calibre at this layout and then includes the foundry's rule file.
    A foundry rule file that sets LAYOUT PATH or the result files itself must have those lines commented out."""
    L = [f'LAYOUT PATH "{gds}"', f'LAYOUT PRIMARY "{top}"', "LAYOUT SYSTEM GDSII"]
    if kind == "drc":
        L += [f'DRC RESULTS DATABASE "{rundir}/drc.results" ASCII', f'DRC SUMMARY REPORT "{rundir}/drc.summary" REPLACE HIER', "DRC MAXIMUM RESULTS 1000"]
    else:
        L += [f'SOURCE PATH "{netlist}"', f'SOURCE PRIMARY "{top}"', "SOURCE SYSTEM SPICE", f'LVS REPORT "{rundir}/lvs.report"', "LVS REPORT MAXIMUM 50"]
    return "\n".join(L + [f'INCLUDE "{rules}"', ""])


def read_calibre_summary(text):
    """the rule checks with results of a DRC summary report: [{rule, count}], and whether the report is complete"""
    rules = []
    for m in re.finditer(r"(?m)^\s*RULECHECK\s+(\S+)\s*\.*\s*TOTAL Result Count\s*=\s*(\d+)", str(text or "")):
        if int(m.group(2)):
            rules.append({"rule": m.group(1), "count": int(m.group(2))})
    done = bool(re.search(r"TOTAL DRC Results Generated|TOTAL RESULTS GENERATED|RULECHECK RESULTS STATISTICS", str(text or ""), re.I))
    return sorted(rules, key=lambda r: -r["count"]), done


def read_calibre_results(text, limit=8):
    """rule text and first places of an ASCII results database: {rule: {text, where: [[x, y]]}} (coordinates in um)"""
    lines = str(text or "").replace("\r", "").split("\n")
    out, i = {}, 0
    m = re.match(r"\s*(\S+)\s+(\d+)\s*$", lines[0]) if lines else None
    prec = float(m.group(2)) if m else 1000.0
    i = 1 if m else 0
    while i < len(lines):
        name = lines[i].strip()
        h = re.match(r"\s*(\d+)\s+(\d+)\s+(\d+)\b", lines[i + 1]) if i + 1 < len(lines) else None
        if not name or not h:
            i += 1
            continue
        n_text = int(h.group(3))
        r = out.setdefault(name, {"text": " ".join(x.strip() for x in lines[i + 2:i + 2 + n_text] if x.strip())[:300], "where": []})
        i += 2 + n_text
        while i < len(lines):
            s = re.match(r"\s*([pe])\s+\d+\s+(\d+)\s*$", lines[i])
            if not s:
                if re.match(r"\s*(CN|\w+\s*:)", lines[i]):      # cell name and property lines of a shape
                    i += 1
                    continue
                break
            n = int(s.group(2))
            i += 1
            while i < len(lines) and re.search(r"[A-Za-z]", lines[i]):          # the cell name and property lines of this shape
                i += 1
            c = re.findall(r"-?\d+", lines[i]) if i < len(lines) else []
            if len(c) >= 2 and len(r["where"]) < limit:
                r["where"].append([round(int(c[0]) / prec, 3), round(int(c[1]) / prec, 3)])
            i += n
    return out


def read_calibre_lvs(text):
    """{match: True | False | None (no verdict found), detail}"""
    t = str(text or "")
    if re.search(r"#\s+INCORRECT\s+#|\bINCORRECT\b", t):
        bad = [l.strip() for l in t.splitlines() if re.search(r"Error:|INCORRECT|DISCREPANC|Incorrect (Nets|Instances|Ports)|not matched|Property errors", l, re.I)]
        return {"match": False, "detail": "\n".join(bad[:30])[:2500]}
    if re.search(r"#\s+CORRECT\s+#", t):
        return {"match": True, "detail": ""}
    return {"match": None, "detail": t.strip()[-600:]}


def _mnt(path):
    m = re.match(r"^([A-Za-z]):[\\/]*(.*)$", os.path.abspath(path))
    return "/mnt/" + m.group(1).lower() + "/" + m.group(2).replace("\\", "/") if m else path.replace("\\", "/")


def run_checks(checks, rundir, gds, top, netlist, what=("drc", "lvs"), timeout=3600, no_window=0):
    """runs Calibre as the profile says and returns {drc: {ran, count, rules, log}, lvs: {ran, match, log}}.
    checks.run.how: "wsl" (a Linux of this PC, with checks.run.distro), "local" (this machine's own shell) or
    "ssh" (checks.run.host, checks.run.dir: files are copied there with scp and the reports fetched back)."""
    run = checks.get("run") or {}
    how = run.get("how") or ("local" if os.name != "nt" else "wsl")
    out = {}

    def sh(cmd, cwd_there):
        script = f"cd '{cwd_there}' && {cmd}"
        if how == "wsl":
            args = ["wsl.exe"] + (["-d", str(run["distro"])] if run.get("distro") else []) + ["--", "bash", "-lc", script]
        elif how == "ssh":
            args = ["ssh", "-o", "BatchMode=yes", str(run["host"]), script]
        else:
            args = ["bash", "-lc", script]
        r = subprocess.run(args, capture_output=True, timeout=timeout, creationflags=no_window)
        return r.returncode, ((r.stdout or b"") + (r.stderr or b"")).decode("utf-8", "replace").replace("\x00", "")

    if how == "ssh":
        if not run.get("host") or not run.get("dir"):
            raise ValueError("checks.run needs host and dir for ssh")
        there = str(run["dir"]).rstrip("/") + "/" + top
        sh(f"mkdir -p '{there}'", "/")
    else:
        there = _mnt(rundir) if how == "wsl" else rundir
    for kind in what:
        c = checks.get(kind) or {}
        if c.get("tool") != "calibre":
            continue
        if not c.get("rules") or not c.get("command"):
            out[kind] = {"ran": False, "log": f"checks.{kind} needs rules (the rule file, as that machine sees it) and command"}
            continue
        header = calibre_header(kind, c["rules"], f"{there}/{os.path.basename(gds)}", top, f"{there}/{os.path.basename(netlist)}", there)
        hname = f"calibre_{kind}.header"
        with open(os.path.join(rundir, hname), "w", encoding="utf-8", newline="\n") as f:
            f.write(header)
        try:
            if how == "ssh":
                subprocess.run(["scp", "-o", "BatchMode=yes", gds, netlist, os.path.join(rundir, hname), f"{run['host']}:{there}/"], capture_output=True, timeout=600, creationflags=no_window)
            rc, log = sh(str(c["command"]).replace("{header}", hname).replace("{top}", top) + f" > calibre_{kind}.log 2>&1; echo \"[exit $?]\"", there)
            if how == "ssh":
                for n in (("drc.summary", "drc.results") if kind == "drc" else ("lvs.report",)) + (f"calibre_{kind}.log",):
                    subprocess.run(["scp", "-o", "BatchMode=yes", f"{run['host']}:{there}/{n}", os.path.join(rundir, n)], capture_output=True, timeout=600, creationflags=no_window)
        except (OSError, subprocess.TimeoutExpired, KeyError) as e:
            out[kind] = {"ran": False, "log": f"Calibre could not be started ({how}): {e}"}
            continue
        rd = lambda n: (open(os.path.join(rundir, n), encoding="utf-8", errors="replace").read() if os.path.exists(os.path.join(rundir, n)) else "")
        tail = rd(f"calibre_{kind}.log")[-1500:] or log[-800:]
        if kind == "drc":
            rules, done = read_calibre_summary(rd("drc.summary"))
            more = read_calibre_results(rd("drc.results"))
            for r in rules:
                r.update(text=(more.get(r["rule"]) or {}).get("text", ""), where=[{"x": x, "y": y} for x, y in (more.get(r["rule"]) or {}).get("where", [])])
            out[kind] = {"ran": done, "count": sum(r["count"] for r in rules), "rules": rules, "tool": "Calibre", "log": "" if done else tail}
        else:
            v = read_calibre_lvs(rd("lvs.report"))
            out[kind] = {"ran": v["match"] is not None, "match": bool(v["match"]), "tool": "Calibre", "log": v["detail"] if v["match"] is not None else tail}
    return out
