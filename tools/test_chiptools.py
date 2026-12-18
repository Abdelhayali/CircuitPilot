"""ChipPilot's server side (chiptools.py) without Docker: the inputs it accepts, the LibreLane config it writes,
the waveform reader and the build records.   python tools/test_chiptools.py"""
import json
import os
import sys
import tempfile

tmp = tempfile.mkdtemp(prefix="cp-chiptools-")
os.environ["CP_DATA_DIR"] = tmp
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import chiptools as c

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


ok(c.top_modules({"a.v": "module alu(input a); adder u(.a(a)); endmodule // module fake(\n", "b.v": "module adder #(parameter W=1)(input a); endmodule"}) == ["alu", "adder"], "top module first")
ok(c.top_modules({"a.v": "/* module x(); */ module y(); endmodule"}) == ["y"], "comments ignored")
pdk, cfg = c._config({"top": "t", "clock": "clk", "period": 10, "util": 30}, ["t.v"])
ok(pdk == "sky130A" and cfg == {"DESIGN_NAME": "t", "VERILOG_FILES": ["dir::src/t.v"], "CLOCK_PORT": "clk", "CLOCK_PERIOD": 10.0, "FP_CORE_UTIL": 30}, "config with a clock")
pdk, cfg = c._config({"top": "t", "clock": "", "pdk": "gf180mcuD", "die": [100, 120], "util": 999, "extra": {"FP_PDN_VPITCH": 20, "bad key": 1, "VERILOG_FILES": [], "DESIGN_NAME": "x"}}, ["t.v"])
ok(pdk == "gf180mcuD" and cfg["CLOCK_PORT"] is None and cfg["DIE_AREA"] == [0, 0, 100.0, 120.0] and cfg["FP_SIZING"] == "absolute" and "FP_CORE_UTIL" not in cfg, "fixed die, no clock")
ok(cfg["FP_PDN_VPITCH"] == 20 and "bad key" not in cfg and cfg["DESIGN_NAME"] == "t" and cfg["VERILOG_FILES"] == ["dir::src/t.v"], "extra variables cannot replace the sources")
ok(c._config({"top": "t", "pdk": "nope", "util": 1}, ["t.v"])[0] == "sky130A" and c._config({"top": "t", "util": 1}, ["t.v"])[1]["FP_CORE_UTIL"] == 5, "unknown process and fill are clamped")
# a full chip: the pad ring the page made
chip = {"verilog": "module chip_top (); endmodule", "sdc": "# sdc", "pads": {"south": ["pad_clk"], "east": ["pad_a"], "north": ["pad_vdd_0"], "west": ["pad_y"]},
        "die": [1060, 1060], "core": [365, 365, 695, 695], "clockPort": "clk_PAD", "clockNet": "pad_clk/p2c"}
pdk, cfg = c._config({"top": "t", "pdk": "ihp-sg13g2", "period": 25, "chip": chip, "extra": {"PL_TARGET_DENSITY_PCT": 20}}, ["chip_top.v", "t.v"])
ok(pdk == "ihp-sg13g2" and cfg["DESIGN_NAME"] == "chip_top" and cfg["meta"] == {"version": 3, "flow": "Chip", "substituting_steps": {"Checker.IllegalOverlap": None, "KLayout.Render": None, "+KLayout.Filler": "KLayout.Render", "Magic.DRC": None, "Checker.MagicDRC": None}}, "a chip uses the Chip flow; Magic DRC only when asked for")
ok(c._config({"top": "t", "pdk": "ihp-sg13g2", "chip": chip, "magic_drc": True}, ["t.v"])[1]["meta"]["substituting_steps"] == {"Checker.IllegalOverlap": None, "KLayout.Render": None, "+KLayout.Filler": "KLayout.Render"}, "with Magic DRC every check is on")
ok(cfg["PAD_SOUTH"] == ["pad_clk"] and cfg["PAD_WEST"] == ["pad_y"] and cfg["DIE_AREA"] == [0, 0, 1060, 1060] and cfg["CORE_AREA"] == [365, 365, 695, 695] and cfg["FP_SIZING"] == "absolute", "pads, die and core")
ok(cfg["CLOCK_PORT"] == "clk_PAD" and cfg["CLOCK_NET"] == "pad_clk/p2c" and cfg["CLOCK_PERIOD"] == 25 and cfg["PNR_SDC_FILE"] == "dir::chip_top.sdc", "clock through the pad")
ok(cfg["EXTRA_GDS"] == ["dir::ip/bondpad_70x70.gds"] and cfg["EXTRA_LEFS"] == ["dir::ip/bondpad_70x70.lef"] and cfg["PDN_CORE_RING"] is True and cfg["PDN_CORE_RING_CONNECT_TO_PADS"] is True and cfg["VDD_NETS"] == ["VDD"], "bond pad and power ring")
ok(cfg["PL_TARGET_DENSITY_PCT"] == 20 and "FP_CORE_UTIL" not in cfg, "extra settings are added")
refuses(lambda: c._config({"top": "t", "pdk": "sky130A", "chip": chip}, ["t.v"]), "IHP", "no pad ring on sky130")
refuses(lambda: c._config({"top": "t", "pdk": "ihp-sg13g2", "chip": dict(chip, pads={"south": ["a"], "east": [], "north": ["b"], "west": ["c"]})}, ["t.v"]), "every side", "an empty side")
refuses(lambda: c._config({"top": "t", "pdk": "ihp-sg13g2", "chip": dict(chip, pads=dict(chip["pads"], south=["pad; rm -rf /"]))}, ["t.v"]), "every side", "a pad name that is not a name")
refuses(lambda: c._config({"top": "t", "pdk": "ihp-sg13g2", "chip": dict(chip, die=[1e9, 5])}, ["t.v"]), "die size", "a die that is not a size")
refuses(lambda: c._config({"top": "t", "pdk": "ihp-sg13g2", "chip": dict(chip, clockNet="a/b; x")}, ["t.v"]), "clock", "a clock that is not a name")
ok(c._config({"top": "t", "flow": "Chip", "extra": {"PAD_SOUTH": ["p1"]}}, ["t.v"])[1]["meta"]["flow"] == "Chip", "an own top with pads uses the Chip flow")
ok("meta" not in c._config({"top": "t"}, ["t.v"])[1], "a core block uses the default flow")
lef = c.BONDPAD_LEF % {"name": "bondpad_70x70", "size": "70.0", "pins": "      LAYER TopMetal2 ;\n        RECT 0 0 70.0 70.0 ;\n", "obs": "    LAYER Metal1 ;\n      RECT 0 0 70.0 70.0 ;\n"}
ok("MACRO bondpad_70x70" in lef and "SIZE 70.0 BY 70.0" in lef and "CLASS COVER" in lef and lef.strip().endswith("END bondpad_70x70"), "the bond pad's LEF")
# the user's own process and files
own_root = os.path.join(tmp, "pdks")
os.makedirs(os.path.join(own_root, "mypdk"))
ok(c._own({"own": {"root": own_root, "pdk": "mypdk", "scl": "my_sc", "pad": ""}}) == {"root": os.path.abspath(own_root), "pdk": "mypdk", "scl": "my_sc", "pad": ""}, "an own process folder")
ok(c._own({}) is None and c._own({"own": {"root": ""}}) is None, "no own process")
refuses(lambda: c._own({"own": {"root": os.path.join(tmp, "nope"), "pdk": "x"}}), "does not exist", "a process folder that is not there")
refuses(lambda: c._own({"own": {"root": own_root, "pdk": "other"}}), "no folder 'other'", "a process that is not in the folder")
refuses(lambda: c._own({"own": {"root": own_root, "pdk": "my pdk; x"}}), "name the process", "a process name that is not a name")
refuses(lambda: c._own({"own": {"root": own_root, "pdk": "mypdk", "scl": "a b"}}), "library name", "a library name that is not a name")
ok(c._config({"top": "t", "own": {"root": own_root, "pdk": "mypdk"}}, ["t.v"])[0] == "mypdk", "the own process is used")
refuses(lambda: c._config({"top": "t", "own": {"root": own_root, "pdk": "mypdk"}, "chip": chip}, ["t.v"]), "IHP", "no generated pad ring on an own process")
ok(c._folder({"folder": own_root}) == os.path.abspath(own_root) and c._folder({}) == "", "an own files folder")
refuses(lambda: c._folder({"folder": os.path.join(tmp, "nope")}), "does not exist", "a files folder that is not there")
refuses(lambda: c.build({"files": {"chip_top.v": "module chip_top(); endmodule", "a.v": "module a(); endmodule"}, "top": "a", "chip": chip}), "chip_top.v", "a user file called chip_top.v")
refuses(lambda: c.build({}), "no Verilog", "empty build")
refuses(lambda: c.build({"files": {"a.v": "module a(); endmodule"}, "top": "zz"}), "no module 'zz'", "wrong top")
refuses(lambda: c.build({"files": {"a.v": "x" * 3_000_000}}), "too large", "huge source")
refuses(lambda: c.build({"files": {"a.v": "module a(); endmodule"}, "top": "a; rm -rf"}), "top module", "top is a plain name")
refuses(lambda: c.sim({"files": {"a.v": "module a(); endmodule"}, "top": "a b"}), "testbench module", "testbench is a plain name")
for bad in ("../../x", "20261218-112217/../..", "", "abc"):
    refuses(lambda: c._dir(bad), "unknown build", "build id " + repr(bad))
refuses(lambda: c.api("nope"), "unknown chip-tools action", "unknown action")
ok(c.runs() == {"runs": []} and isinstance(c.status()["docker"], bool), "status and an empty list of builds")

# a finished build on disk, as LibreLane leaves it
jid = "20261218-101010"
d = os.path.join(c.RUNS, jid, "runs", "run")
for sub in ("06-yosys-synthesis/reports", "57-magic-streamout", "final/gds", "final/nl", "final/render"):
    os.makedirs(os.path.join(d, sub))
os.makedirs(os.path.join(c.RUNS, jid, "src"))
open(os.path.join(c.RUNS, jid, "src", "t.v"), "w").write("module t(); endmodule")
open(os.path.join(c.RUNS, jid, "config.json"), "w").write('{"DESIGN_NAME": "t"}')
open(os.path.join(d, "final", "gds", "t.gds"), "wb").write(b"\x00\x06\x00\x02\x02\x58")
open(os.path.join(d, "final", "nl", "t.nl.v"), "w").write("module t(); endmodule")
open(os.path.join(d, "final", "render", "t.png"), "wb").write(b"\x89PNG")
open(os.path.join(d, "final", "metrics.json"), "w").write('{"design__instance__count": 5, "timing__setup__ws": 3.5, "timing__setup_r2r__ws": Infinity, "x": NaN, "flag": true, "design__die__bbox": "0 0 10 20"}')
open(os.path.join(d, "06-yosys-synthesis", "reports", "stat.json"), "w").write(json.dumps({"modules": {"\\t": {"num_cells_by_type": {"sky130_fd_sc_hd__dfrtp_2": 8, "sky130_fd_sc_hd__nor2_2": 4, "$scopeinfo": 1}}}}))
open(os.path.join(d, "flow.log"), "w", encoding="utf-8").write("Starting…\nRunning 'Yosys.Synthesis' at 'runs/run/06-yosys-synthesis'…\nLogging subprocess to [repr.filename]'x.log'[/repr.filename]…\nSkipping step 'X'…\nGating variable for step 'Y' set to 'False'\n\x1b[32mFlow complete.\x1b[0m\n")
open(os.path.join(d, "warning.log"), "w").write("w1\n\nw2\n")
open(os.path.join(c.RUNS, jid, "log.txt"), "w").write("raw")
c._set_meta(jid, id=jid, state="done", top="t", pdk="sky130A", to="", started=100.0, finished=160.0, name="t", period=10)
j = c.job({"id": jid, "metrics": 1})
ok(j["state"] == "done" and j["seconds"] == 60 and j["files"] == ["gds", "png", "netlist"], "a finished build: " + str(j["files"]))
ok(j["metrics"] == {"design__instance__count": 5, "timing__setup__ws": 3.5, "design__die__bbox": "0 0 10 20"}, "figures without Infinity, NaN and flags: " + str(j["metrics"]))
json.dumps(j, allow_nan=False)
ok(j["cells"] == {"dfrtp_2": 8, "nor2_2": 4} and j["warnings"] == ["w1", "w2"], "cells and warnings")
ok(j["log"] == "Starting…\nRunning 'Yosys.Synthesis' at 'runs/run/06-yosys-synthesis'…\nFlow complete." and j["steps"] == ["06-yosys-synthesis", "57-magic-streamout"], "the clean log and the steps")
f = c.file({"id": jid, "kind": "gds"})
ok(f["name"] == "t.gds" and f["b64"] == "AAYAAgJY", "the GDS is served")
refuses(lambda: c.file({"id": jid, "kind": "def"}), "no such file", "a file the build does not have")
refuses(lambda: c.file({"id": jid, "kind": "../job"}), "no such file", "an unknown kind")
ok(c.sources({"id": jid})["files"] == {"t.v": "module t(); endmodule"}, "the sources of a build")
ok([r["id"] for r in c.runs()["runs"]] == [jid] and c.runs()["runs"][0]["state"] == "done", "the build is listed")
c._set_meta(jid, state="running")
ok(c.job({"id": jid})["state"] == "stopped", "a build left running by a closed app reads as stopped")
c.remove({"id": jid})
ok(not os.path.exists(os.path.join(c.RUNS, jid)) and c.runs() == {"runs": []}, "a build can be deleted")

# waveforms
vcd = """$timescale 1ps $end
$scope module tb $end
$var reg 1 ! clk $end
$var wire 8 " count [7:0] $end
$scope module dut $end
$var wire 1 # tc $end
$scope module deep $end
$var wire 1 % hidden $end
$upscope $end
$upscope $end
$upscope $end
$enddefinitions $end
#0
$dumpvars
0!
bx "
0#
1%
$end
#5
1!
b101 "
#10
0!
"""
w = c.read_vcd(vcd)
ok(w["timescale"] == "1ps" and w["end"] == 10, "timescale and end")
ok([(s["name"], s["width"], s["changes"]) for s in w["signals"]] == [("clk", 1, [[0, "0"], [5, "1"], [10, "0"]]), ("count", 8, [[0, "x"], [5, "101"]]), ("dut.tc", 1, [[0, "0"]])], "signals: " + str(w["signals"]))
ok(c.read_vcd("") == {"timescale": "1ns", "end": 0, "signals": []} and c.read_vcd("garbage\n#zz\nb1\n")["signals"] == [], "empty and broken files")
big = "$scope module tb $end\n" + "".join(f"$var wire 1 s{i} sig{i} $end\n" for i in range(200)) + "$upscope $end\n$enddefinitions $end\n" + "".join(f"#{t}\n1s0\n0s0\n" for t in range(5000))
w = c.read_vcd(big)
ok(len(w["signals"]) == 1 and len(w["signals"][0]["changes"]) == 4000, "limits on signals and changes")

import shutil
shutil.rmtree(tmp, ignore_errors=True)
print(f"{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
