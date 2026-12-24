"""Add a process (chippdk.py) on a made-up kit: what is read from the files, what is worked out, what is written.
Needs no chip tools.   python tools/test_chippdk.py"""
import json
import os
import sys
import tempfile

tmp = tempfile.mkdtemp(prefix="cp-chippdk-")
os.environ["CP_DATA_DIR"] = os.path.join(tmp, "data")
here = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(here, ".."))
sys.path.insert(0, here)
import chippdk as P
import chiptools as T
import make_demo_kit

passed = failed = 0


def ok(cond, what):
    global passed, failed
    if cond:
        passed += 1
    else:
        failed += 1
        print("FAIL", what)


def refuses(fn, word, what):
    try:
        fn()
        ok(False, what + " (no error)")
    except ValueError as e:
        ok(word in str(e), what + ": " + str(e))


kit = make_demo_kit.make(os.path.join(tmp, "kit"))
f = P.scan([os.path.join(kit, "cells")])
ok([len(f[k]) for k in ("libs", "tech_lefs", "cell_lefs", "gds", "maps")] == [4, 2, 1, 1, 1], "the files are sorted by kind: " + str({k: len(v) for k, v in f.items()}))
ok(any("packed" in x for x in f["problems"]), "a packed file is named")
ok(P.scan([os.path.join(kit, "nothing")])["problems"], "a folder that is not there is named")

lef = P.read_lef(open(f["cell_lefs"][0]).read())
ok(lef["macros"]["dk_fill_1"]["cls"] == "CORE SPACER" and lef["macros"]["dk_buf_4"]["pins"]["VDD"]["use"] == "POWER" and abs(lef["macros"]["dk_buf_4"]["w"] - 1.4) < 1e-9, "the cell LEF: class, pins, size")
t = P.read_lef(open(os.path.join(kit, "cells", "lef", "dk_tech_6m.lef")).read())
ok([l["name"] for l in t["layers"] if l["type"] == "ROUTING"] == ["M1", "M2", "M3", "M4", "M5", "M6"] and t["layers"][0]["direction"] == "HORIZONTAL" and t["grid"] == 0.005 and t["sites"]["dk_core"]["h"] == 1.8 and t["layers"][0]["rc"], "the technology LEF: layers, directions, grid, site")
cells = P.read_lib(f["libs"][0])
ok(cells["dk_dff_1"]["seq"] == "ff" and cells["dk_dlat_1"]["enable"] == "G" and cells["dk_old_1"]["dont_use"] and cells["dk_ebuf_1"]["pins"]["Z"]["tri"] and cells["dk_nand2_1"]["pins"]["Y"]["function"] == "!(A&B)"
   and cells["dk_buf_1"]["pg"] == {"VDD": "primary_power", "VSS": "primary_ground"} and cells["dk_dff_1"]["pins"]["CLK"]["clock"] and "dk_fill_1" not in cells, "the timing library: cells, pins, functions, state, supplies")
h = P.lib_head(f["libs"][0])
ok(h["voltage"] in (1.2, 1.08, 1.32) and h["cap_ff"] == 1000 and h["time_ns"] == 1, "the head of a timing library")
ok(P.read_map("M1 NET 31 0\nM1 PIN 31 2\n") and not P.read_map("hello world\nfoo bar baz\n"), "a layer map is told from another .map file")

six = [p for p in f["tech_lefs"] if "6m" in p][0]
r = P.plan(f, {"tech_lef": six})
s = r["settings"]
ok(r["ok"] and not r["problems"], "the kit can be used: " + str(r["problems"]))
ok(list(s["lib"]) == ["nom_tt_025C_1v20", "nom_ss_125C_1v08", "nom_ff_n40C_1v32"] and s["typical"] == "nom_tt_025C_1v20" and all(len(v) == 1 for v in s["lib"].values())
   and "ccs" not in s["lib"]["nom_tt_025C_1v20"][0], "three corners, one library each (the CCS copy is left out)")
ok(s["library"] == "dk_cells" and s["supply"] == 1.2 and s["site"] == "dk_core" and s["site_h"] == 1.8 and s["vdd"] == "VDD" and s["gnd"] == "VSS", "library name, supply, site and supply pins")
ok(s["tiehi"] == "dk_tiehi/HI" and s["tielo"] == "dk_tielo/LO" and s["buffer"] == "dk_buf_1/A/X" and s["driving"].startswith("dk_buf_") and "dly" not in s["driving"], "tie cells and buffers: " + s["driving"])
ok(s["cts_root"].startswith("dk_clkbuf_") and all(c.startswith("dk_clkbuf_") for c in s["cts_buffers"]), "clock buffers by name")
ok(s["fill"] == ["dk_fill_1", "dk_fill_2"] and s["decap"] == ["dk_decap_4"] and s["tap"] == "dk_tap_1" and s["endcap"] == "dk_endcap" and s["diode"] == "dk_diode/DIODE", "filler, decap, tap (not the level shifter with a tap), end cap, diode")
ok(s["latch"] == {"P": ["dk_dlat_1", "D", "G", "Q"]} and s["tristate"] == ["dk_ebuf_1"], "latch and tristate cells")
ok({"dk_old_1", "dk_nolef_1", "dk_sdff_1", "dk_tall_1"} <= set(s["excluded"]) and "dk_dff_1" not in s["excluded"], "left out: not to use, no layout, scan, another row height")
ok(s["rt_min"] == "M2" and s["rt_max"] == "M6" and s["pdn"]["v"] == "M6" and s["pdn"]["h"] == "M5" and s["rail_layer"] == "M1" and abs(s["rail_width"] - 0.2) < 1e-9 and s["io_h"] == "M3" and s["io_v"] == "M4", "routing layers, power grid layers, rail")
ok(all(abs(v / 0.02 - round(v / 0.02)) < 1e-6 for v in (s["pdn"]["vw"], s["pdn"]["hw"], s["pdn"]["pitch"])), "power grid sizes sit on the manufacturing grid")
ok(s["wire_rc"] and r["summary"]["gds"] and r["summary"]["cells"] == 17 and r["summary"]["flip_flops"] == 1, "summary: " + json.dumps(r["summary"]))
ok(any("technology LEFs" in n for n in r["notes"]) and any("sign-off" in n for n in r["notes"]) and any("well-tap" in n for n in r["notes"]), "notes say what to check")
r2 = P.plan(f, {"tech_lef": [p for p in f["tech_lefs"] if "5m" in p][0], "tap_distance": 20})
ok(r2["ok"] and r2["settings"]["rt_max"] == "M5" and r2["settings"]["tap_distance"] == 20, "another metal stack and tap distance can be chosen")
bad = dict(f, libs=[])
ok(not P.plan(bad)["ok"] and "timing library" in P.plan(bad)["problems"][0], "no timing library: said plainly")
nomap = P.plan(dict(f, maps=[]))
ok(nomap["ok"] and not nomap["summary"]["gds"] and any("layer map" in n for n in nomap["notes"]), "without a layer map: usable, no layout file, and said so")

root = P.write(T.DATA, "demo65", s)
cfg = open(os.path.join(root, "demo65", "libs.tech", "librelane", "config.tcl")).read()
scl = open(os.path.join(root, "demo65", "libs.tech", "librelane", "dk_cells", "config.tcl")).read()
meta = json.load(open(os.path.join(root, "import.json")))
ok('set ::env(TECH_LEF) "/kit' in cfg and "KLAYOUT_DEF_LAYER_MAP" in cfg and 'RT_MAX_LAYER) "M6"' in cfg and 'VDD_PIN) "VDD"' in cfg, "the process settings point into the mounted kit")
ok("dict set ::env(LIB) nom_tt_025C_1v20" in scl and 'PLACE_SITE) "dk_core"' in scl and "SYNTH_LATCH_MAP" in scl and 'WELLTAP_CELL) "dk_tap_1"' in scl and "FP_TRACKS_INFO" in scl, "the library settings")
ok(not any(kit.replace("\\", "/") in x.replace("\\", "/") for x in (cfg, scl)), "no path of this PC is in the settings: only mount points")
ok(len(meta["mounts"]) == 4 and all(os.path.isdir(k) for k in meta["mounts"]) and "OpenROAD.RCX" in meta["skip"] and "Netgen.LVS" in meta["skip"] and "KLayout.StreamOut" not in meta["skip"], "the kit's folders are mounted; the open checks are left out")
ok(not os.path.exists(os.path.join(root, "demo65", "libs.ref")) and sum(len(fs) for _, _, fs in os.walk(root)) < 12, "nothing of the kit is copied")
tr = open(os.path.join(root, "demo65", "libs.tech", "librelane", "dk_cells", "tracks.info")).read().split("\n")
ok(tr[0] == "M1 X 0.1 0.2" and len(tr) == 13, "routing tracks: " + tr[0])
pub = P.public(P.load(T.DATA)["demo65"])
ok(pub["ready"] and pub["supply"] == 1.2 and not any(isinstance(v, str) and ("dk_" in v or "kit" in v) for v in pub.values()), "what the page list and the assistant see: numbers only: " + json.dumps(pub))
refuses(lambda: P.write(T.DATA, "my process", s), "name the process", "a name with a space")

# through the program's own entry: scan, import, list, use in a build, remove
r = T.api("pdk_scan", {"folders": [os.path.join(kit, "cells")]})
ok(r["ok"] and len(r["found"]["libs"]) == 4, "pdk_scan")
refuses(lambda: T.api("pdk_scan", {"folders": []}), "give the folder", "pdk_scan without a folder")
refuses(lambda: T.api("pdk_import", {"name": "sky130A", "folders": [os.path.join(kit, "cells")]}), "built-in", "a built-in name is refused")
r = T.api("pdk_import", {"name": "demo65b", "folders": [os.path.join(kit, "cells")], "choices": {"tap_distance": 15, "tech_lef": six}})
ok(r["ok"] and r["summary"]["cells"] == 17 and sorted(m["id"] for m in T.api("pdk_list")["items"]) == ["demo65", "demo65b"], "pdk_import and pdk_list")
own = T._own({"own": {"imported": "demo65b"}})
ok(own["pdk"] == "demo65b" and own["scl"] == "dk_cells" and own["imported"] and set(own["mounts"]) == {"/kit0", "/kit1", "/kit2", "/kit3"} and own["root"].endswith("demo65b"), "a build finds the imported process and its mounts")
cfg = T._config({"top": "t", "clock": "clk", "period": 10, "own": {"imported": "demo65b"}}, ["t.v"])
cfg = next(x for x in (cfg if isinstance(cfg, tuple) else (cfg,)) if isinstance(x, dict))
ok(cfg["meta"]["flow"] == "Classic" and cfg["meta"]["substituting_steps"]["Magic.DRC"] is None and cfg["RUN_TAP_ENDCAP_INSERTION"] is True, "the build leaves out the steps that need open rule decks")
refuses(lambda: T._own({"own": {"imported": "nope"}}), "no imported process", "an unknown imported process")
os.rename(os.path.join(kit, "cells", "gds"), os.path.join(kit, "cells", "gds_moved"))
ok(not P.public(P.load(T.DATA)["demo65b"])["ready"], "a kit that has moved is noticed")
refuses(lambda: T._own({"own": {"imported": "demo65b"}}), "have moved", "and a build says so")
os.rename(os.path.join(kit, "cells", "gds_moved"), os.path.join(kit, "cells", "gds"))
ok(T.api("pdk_remove", {"name": "demo65b"})["ok"] and os.path.isdir(os.path.join(kit, "cells", "lib")) and [m["id"] for m in T.api("pdk_list")["items"]] == ["demo65"], "removing forgets the settings and leaves the kit alone")
refuses(lambda: T.api("pdk_remove", {"name": "../x"}), "no imported process", "remove takes a plain name only")

# the pad ring of a full chip: IO cells, a separate bond pad cell, a ready seal ring
io, bond, seal = P.scan([os.path.join(kit, "io")]), P.scan([os.path.join(kit, "bond")]), os.path.join(kit, "seal", "dk_seal_800.gds")
q = P.plan_pads(io, s, {"seal_size": [800, 800]}, bond, seal)
p = q["pads"]
ok(q["ok"] and p["roles"] == {"in": "dk_io_in", "out": "dk_io_out", "analog": "dk_io_ana", "vdd": "dk_io_vdd", "vss": "dk_io_vss", "iovdd": "dk_io_vddio", "iovss": "dk_io_vssio"}, "the IO cells by role: " + json.dumps(p.get("roles")) + str(q["problems"]))
ok(p["pin"] == {"pad": "PAD", "toCore": "C", "fromCore": "I", "analog": "AIO"}, "the pins: to the bond pad, to and from the core: " + json.dumps(p["pin"]))
ok(p["ties"] == {"in": {"PE": 0}, "out": {"OEN": 0, "DS": 0}} and any("control pins" in n for n in q["notes"]), "control pins are tied to 0 and the user is told to check them")
ok(p["power"] == [["VDDPST", "IOVDD"], ["VSSPST", "IOVSS"], ["VDD", "VDD"], ["VSS", "VSS"]] and p["lacks"] == {"vdd": ["VDDPST"]} and p["nets"] == ["IOVDD", "IOVSS", "VDD", "VSS"], "supply pins to the nets of the ring; a pad without one pin")
ok(p["corner"] == "dk_io_corner" and p["fillers"] == ["dk_io_fill10", "dk_io_fill1"] and p["site"] == "dk_iosite" and p["corner_site"] == "dk_corsite" and p["w"] == 60 and p["h"] == 120 and not p["fake_sites"], "corner, fillers (widest first), sites, size")
ok(p["bond"]["name"] == "dk_bond_50" and p["bond"]["offset"] == [5.0, -50.0] and p["edge"] == 100 and p["seal_size"] == [800, 800], "the bond pad cell: in the middle, just outside; the edge distance; the seal ring size")
ok(list(p["libs"]) == list(s["lib"]) and all("dk_io_" in v[0] for v in p["libs"].values()), "the IO timing libraries follow the corners of the standard cells")
ok(p["stubs"]["dk_io_out"] == ["I OEN DS", "", "PAD", "VDD VSS VDDPST VSSPST"] and "dk_io_corner" in p["stubs"], "the pad cells as black boxes: " + json.dumps(p["stubs"]["dk_io_out"]))
q2 = P.plan_pads(io, s, {"ties": {"out": {"OEN": 0, "DS": 1}}, "in": "dk_io_ana", "edge": 77, "bond_offset": [1, 2]}, bond, "")
ok(q2["pads"]["ties"]["out"] == {"OEN": 0, "DS": 1} and q2["pads"]["roles"]["in"] == "dk_io_ana" and q2["pads"]["edge"] == 77 and q2["pads"]["bond"]["offset"] == [1.0, 2.0] and any("without a seal ring" in n for n in q2["notes"]), "every guess can be overridden; no seal ring is said")
ok(not P.plan_pads(P.scan([os.path.join(kit, "cells", "lef")]), s)["ok"], "standard cells are not taken for IO cells")
root = P.write(T.DATA, "demo65c", s, p)
meta = json.load(open(os.path.join(root, "import.json")))
c = meta["chip"]["config"]
ok(c["PAD_SITE_NAME"] == "dk_iosite" and c["PAD_CORNER"] == ["dk_io_corner"] and c["PAD_BONDPAD_NAME"] == "dk_bond_50" and c["PAD_BONDPAD_OFFSETS"]["dk_io_in"] == [5.0, -50.0] and c["PAD_EDGE_SPACING"] == 100
   and all(x.startswith("/kit") for x in c["PAD_LEFS"] + c["PAD_GDS"] + c["EXTRA_GDS"] + c["EXTRA_LEFS"]) and c["KLAYOUT_SEALRING_SCRIPT"] == "dir::ip/sealring.py", "the pad settings of the build point into the mounted kit")
ok("/kit" in meta["chip"]["seal"] and "must be the same size" in meta["chip"]["seal"] and "KLayout.Density" in meta["chip"]["skip"] and "KLayout.SealRing" not in meta["chip"]["skip"] and len(meta["mounts"]) == 9, "the seal ring script; the checks without decks are left out; the IO folders are mounted")
pp = P.page_pads(P.load(T.DATA)["demo65c"])
ok(pp["in"] == "dk_io_in" and pp["fixedDie"] == [800, 800] and pp["bond"] == "dk_bond_50" and pp["power"][0] == ["VDDPST", "IOVDD"] and not pp["bondOnCell"], "what the page's chip generator gets")
pub = P.public(P.load(T.DATA)["demo65c"])
ok(pub["chip"] and pub["seal"] and pub["bond"] and not any(isinstance(v, str) and "dk_" in v for v in pub.values()), "the list says a full chip is possible, without names")
own = T._own({"own": {"imported": "demo65c"}})
chipb = {"verilog": "module chip_top(); endmodule", "pads": {k: ["pad_a"] for k in ("south", "east", "north", "west")}, "die": [800, 800], "core": [250, 250, 550, 550]}
cfg = next(x for x in T._config({"top": "t", "clock": "", "period": 10, "own": {"imported": "demo65c"}, "chip": chipb}, ["t.v"]) if isinstance(x, dict))
ok(cfg["meta"]["flow"] == "Chip" and cfg["meta"]["substituting_steps"]["KLayout.DRC"] is None and "Magic.WriteLEF" not in cfg["meta"]["substituting_steps"] and cfg["PAD_SOUTH"] == ["pad_a"] and cfg["PAD_BONDPAD_NAME"] == "dk_bond_50"
   and cfg["DIE_AREA"] == [0, 0, 800, 800] and "MAGIC_EXT_UNIQUE" not in cfg, "a full-chip build on the added process: the chip flow with the pad settings")
refuses(lambda: T._config({"top": "t", "period": 10, "own": {"imported": "demo65"}, "chip": chipb}, ["t.v"]), "without its IO pads", "a process added without IO pads cannot build a full chip")
r = T.api("pdk_scan", {"folders": [os.path.join(kit, "cells")], "choices": {"tech_lef": six}, "pad_folders": [os.path.join(kit, "io")], "bond_folders": [os.path.join(kit, "bond")], "seal": seal, "pad_choices": {"seal_size": [800, 800]}})
ok(r["pads"]["ok"] and r["pads"]["found"] == {"libs": 3, "cell_lefs": 1, "gds": 1} and r["pads"]["pads"]["roles"]["out"] == "dk_io_out", "pdk_scan with the IO library")
ok(T.api("pdk_pads", {"name": "demo65c"})["pads"]["out"] == "dk_io_out" and T.api("pdk_pads", {"name": "demo65"})["pads"] is None, "pdk_pads: for the page of this PC")
T.api("pdk_remove", {"name": "demo65c"})

# the analog side
m = T.api("pdk_models", {"file": os.path.join(kit, "models", "dk_models.l")})
ok(m["sections"][:3] == ["tt", "ss", "ff"] and {"nch_dk": "nmos", "pch_dk": "pmos", "rpoly_dk": "res"}.items() <= {d["name"]: d["type"] for d in m["devices"]}.items() and not m["spectre"], "the model library: corner sections and devices")
ok(T.api("pdk_models", {"file": os.path.join(kit, "models", "dk_models.scs")})["spectre"], "a Spectre model file is recognised")
refuses(lambda: T.api("pdk_models", {"file": os.path.join(kit, "none.l")}), "not found", "a model file that is not there")
r = T.api("pdk_analog", {"name": "demo65", "supply": 1.2, "models": os.path.join(kit, "models", "dk_models.l"), "corners": {"tt": "tt", "ss": "ss", "ff": "ff"},
                         "devices": [d for d in m["devices"] if d["prefix"] == "X"], "checks": {"drc": "/decks/drc.rule", "lvs": ""}})
prof = json.load(open(r["file"]))
ok(r["devices"] == 3 and r["corners"] == 3 and prof["sim"]["lib"] == [".lib /models/dk_models.l {mos}"] and prof["devices"]["nch_dk"]["pins"] == ["d", "g", "s", "b"] and prof["checks"]["drc"]["tool"] == "calibre" and "lvs" not in prof["checks"], "the analog profile")
pr = [p for p in T.api("processes")["processes"] if p["id"] == "demo65"]
ok(pr and pr[0]["private"] and not pr[0]["broken"] and pr[0]["corners"] == ["tt", "ss", "ff"] and pr[0]["drc"] == "calibre", "the analog side lists it as a private process")
refuses(lambda: T.api("pdk_analog", {"name": "demo65", "models": os.path.join(kit, "models", "dk_models.l"), "devices": []}), "at least one device", "an analog setup without devices")

print(f"{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
