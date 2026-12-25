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
for q, lef, site in (("sky130A", "sky130_ef_io.lef", "sky130_io_site"), ("gf180mcuD", "gf180mcu_fd_io__in_c.lef", "GF_IO_Site")):
    z = c._config({"top": "t", "pdk": q, "chip": chip}, ["t.v"])[1]
    ok(any(x.endswith(lef) for x in z["PAD_LEFS"]) and z["PAD_SITE_NAME"] == site and z["KLAYOUT_SEALRING_SCRIPT"].endswith("sealring.py") and z["IGNORE_DISCONNECTED_MODULES"] and "EXTRA_LEFS" not in z and len(z["PAD_PLACE_IO_TERMINALS"]) >= 4 and z["PAD_CFG"].endswith("pad_cfg.tcl"), q + ": pads, sites and seal ring are given to the flow")
    st = c.pad_stubs(c.CHIP[q]["stubs"]); ok(st.count("module ") == st.count("endmodule") * 2 - 0 or st.count("endmodule") == len(c.CHIP[q]["stubs"]), q + ": a black box for every pad cell")
d_ = "UNITS DISTANCE MICRONS 1000 ;\nDIEAREA ( 0 0 ) ( 1300000 1300000 ) ;\n    - pad_a gf180mcu_fd_io__in_c + FIXED ( 400000 26000 ) N ;\n    - pad_b gf180mcu_fd_io__dvdd + FIXED ( 924000 400000 ) W ;\n    - pad_d gf180mcu_fd_io__dvss + FIXED ( 26000 400000 ) FW ;\n    - pad_c gf180mcu_fd_io__fill10 + FIXED ( 1 1 ) N ;\n"
ok(c.bond_pads(d_, "gf180mcuD") == {"pads": [{"inst": "pad_a", "x": 437.5, "y": 61.0}, {"inst": "pad_b", "x": 1239.0, "y": 437.5}, {"inst": "pad_d", "x": 61.0, "y": 437.5}], "die": [1300.0, 1300.0]}, "bond pads inside the pad cells, turned with them: " + str(c.bond_pads(d_, "gf180mcuD")))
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
refuses(lambda: c._config({"top": "t", "own": {"root": own_root, "pdk": "mypdk"}, "chip": chip}, ["t.v"]), "pad ring", "no generated pad ring on an own process")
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

# ---------- the two ways to run the tools ----------
ok(c._image_ref() == ("ghcr.io", "librelane/librelane", c.IMAGE.rsplit(":", 1)[1]), "the image's registry, name and version")
if os.name == "nt":
    ok(c._mnt(r"D:\t\chip data\runs") == "/mnt/d/t/chip data/runs" and c._mnt("C:\\") == "/mnt/c", "a Windows folder as the Linux side sees it")
    refuses(lambda: c._mnt(r"\\server\share\x"), "drive of this PC", "a network folder")
ok(c._q("it's") == "'it'\\''s'" and c._q("a b") == "'a b'", "shell quoting")
real_engine = c._engine
os.makedirs(c.WSL_DIR, exist_ok=True)
with open(os.path.join(c.WSL_DIR, "env.json"), "w") as f:
    json.dump(["PATH=/nix/a/bin:/nix/b/bin", "SSL_CERT_FILE=/etc/ssl/ca.crt", "EDITOR=nvim", "bad name=1", "QUOTE=it's"], f)
if os.name == "nt":
    c._engine = lambda fresh=False: {"how": "wsl", "ready": True}
    a = c._argv("cp-chip-x", {"/work": r"D:\runs\x", "/user": r"D:\my ip"}, "/work", "librelane config.json")
    ok(a[1:7] == ["-d", c.DISTRO, "-u", "root", "--exec", "/bin/sh"] and a[7] == "-c", "WSL: a shell in the private instance as root")
    sc = a[8]
    ok("export PATH='/nix/a/bin:/nix/b/bin'; " in sc and "export SSL_CERT_FILE='/etc/ssl/ca.crt'; " in sc and "EDITOR" not in sc and "bad name" not in sc and "export QUOTE='it'\\''s'; " in sc, "WSL: the image's environment is set")
    ok("rm -f /work; ln -sfn '/mnt/d/runs/x' /work; " in sc and "ln -sfn '/mnt/d/my ip' /user; " in sc and "rm -f /userpdk; " in sc and sc.endswith("mkdir -p /pdk; cd /work && librelane config.json"), "WSL: the folders are linked, a stale /userpdk is removed")
c._engine = lambda fresh=False: {"how": "docker", "ready": True}
c._docker = lambda: "docker"
a = c._argv("cp-chip-x", {"/work": "D:\\runs\\x", "/user": "D:\\ip"}, "/work", "librelane config.json")
ok(a[:5] == ["docker", "run", "--rm", "--name", "cp-chip-x"] and ["-v", c.PDK_VOLUME + ":/pdk"] == a[5:7] and "D:\\runs\\x:/work" in a and "D:\\ip:/user:ro" in a and a[-6:] == ["-w", "/work", c.IMAGE, "sh", "-c", "librelane config.json"], "Docker: the same command as a container, own folders read-only")
c._engine = real_engine
# the image's layers become one file system
import io
import tarfile


def layer(path, entries):
    with tarfile.open(path, "w:gz") as t:
        for name, data in entries:
            ti = tarfile.TarInfo(name)
            if data is None:
                ti.type = tarfile.DIRTYPE
                t.addfile(ti)
            elif isinstance(data, tuple):
                ti.type = tarfile.SYMTYPE
                ti.linkname = data[0]
                t.addfile(ti)
            else:
                ti.size = len(data)
                t.addfile(ti, io.BytesIO(data))


l1, l2, merged = os.path.join(tmp, "l1.tar.gz"), os.path.join(tmp, "l2.tar.gz"), os.path.join(tmp, "rootfs.tar")
layer(l1, [("nix", None), ("nix/store/tool", b"x" * 5000), ("etc/old", b"old")])
layer(l2, [("bin", None), ("bin/sh", ("/nix/store/tool",)), ("etc/passwd", b"root:x:0:0::/root:/bin/sh\n"), ("etc/.wh.old", b"")])
c._merge_layers([l1, l2], merged, 6000)
with tarfile.open(merged) as t:
    names = t.getnames()
    ok(names == ["nix", "nix/store/tool", "etc/old", "bin", "bin/sh", "etc/passwd"], "the layers in one tar, without the deletion markers: " + str(names))
    ok(t.getmember("bin/sh").linkname == "/nix/store/tool" and t.extractfile("nix/store/tool").read() == b"x" * 5000, "links and file contents are kept")
ok((c.WSL_MOUNT % "/nix/py/bin/python3").startswith("#!/nix/py/bin/python3\n") and "libc.mount(" in c.WSL_MOUNT and compile(c.WSL_MOUNT % "/x/python3", "mount", "exec") is not None, "the small mount program is valid Python")
refuses(lambda: c.api("enable_wsl") if os.name != "nt" else (_ for _ in ()).throw(ValueError("only needed on Windows")), "Windows", "turning on WSL is a Windows step")
st = c.status()
ok(all(k in st for k in ("ready", "how", "wsl", "distro", "docker", "need", "progress", "setting_up")), "status reports both ways: " + str({k: st[k] for k in ("ready", "how", "wsl", "distro")}))

# ---------- analog ----------
NET = """* amp
.param w_in=600u l_in=1.5u
+ c_c=2p
.param mismatch=0 expr={2*w_in}
.subckt ecg_amp inp inn out vdd vss vref ibias
.param inner=1
XM1 a inp b b sg13_hv_pmos w={w_in} l={l_in}
+ ng=4 m=1
.ends
.nodeset v(x1.a)=0.6
"""
ok(c.spice_subckts(NET) == {"ecg_amp": ["inp", "inn", "out", "vdd", "vss", "vref", "ibias"]}, "sub-circuit and pins: " + str(c.spice_subckts(NET)))
ok(c.spice_params(NET) == {"w_in": "600u", "l_in": "1.5u", "c_c": "2p", "mismatch": "0", "expr": "{2*w_in}"}, "top-level parameters: " + str(c.spice_params(NET)))
n2 = c.spice_set_param(NET, "mismatch", "0.0003")
ok(c.spice_params(n2)["mismatch"] == "0.0003" and c.spice_params(n2)["w_in"] == "600u" and n2.count("\n") == NET.count("\n"), "one parameter is replaced")
ok(c.spice_params(c.spice_set_param(NET, "c_c", "5p"))["c_c"] == "5p" and c.spice_set_param(NET, "nothere", "1") == NET, "also on a continuation line; unknown names change nothing")
ok(c.spice_set_param(".param w=1u w_in=2u\n", "w", "5u") == ".param w=5u w_in=2u\n" and c.spice_set_param(".param w_in=2u w=1u\n", "w", "5u") == ".param w_in=2u w=5u\n", "a longer name is not touched")
ok(abs(c._spice_num("2.5u") - 2.5e-6) < 1e-18 and c._spice_num("20meg") == 20e6 and c._spice_num("1e-3") == 1e-3 and c._spice_num("{x}") is None and abs(c._spice_num("40p") - 40e-12) < 1e-20, "SPICE numbers")
chk = c.analog_check(NET)
ok(chk["top"] == "ecg_amp" and not chk["problems"] and chk["map"]["ibias"] == "ibias", "the netlist is accepted")
ok(any(".control" in p for p in c.analog_check(NET + ".control\nshell rm -rf /\n.endc\n")["problems"]), "a .control block is refused")
ok(any(".include" in p for p in c.analog_check(".include /mnt/c/secret\n" + NET)["problems"]) and any(".lib" in p for p in c.analog_check(".lib x tt\n" + NET)["problems"]), ".include and .lib are refused")
ok(any("'clk'" in p for p in c.analog_check(".subckt a inp inn out vdd vss clk\n.ends\n")["problems"]), "an unknown pin is named")
ok(any(".subckt" in p for p in c.analog_check("R1 a b 1k\n")["problems"]) and any("vdd" in p for p in c.analog_check(".subckt a inp inn out vss\n.ends\n")["problems"]), "no sub-circuit, no supply")
ok(not c.analog_check(".subckt a in out vdd gnd\n.ends\n")["problems"] and not c.analog_check(".subckt a inp inn outp outn vdd vss\n.ends\n")["problems"], "single input, differential output")
cd = c._cond({"temp": 37, "corner": "ss", "vcm": ""})
ok(cd["temp"] == 37 and cd["vcm"] == cd["vref"] == 0.6 and cd["vdd"] == 1.5 and cd["f2"] == 150, "conditions take defaults")
refuses(lambda: c._cond({"corner": "xx"}), "corner", "an unknown corner")
refuses(lambda: c._cond({"vdd": 9}), "supply", "a supply out of range")
refuses(lambda: c._cond({"f1": 200}), "band", "a band upside down")
dk = c.analog_deck("noise", chk, cd)
ok("cornerMOSlv.lib mos_ss" in dk and "cornerRES.lib res_wcs" in dk and ".temp 37" in dk and "X1 inp inn out vdd vss vref ibias ecg_amp" in dk, "the deck has models, temperature and the amplifier")
ok("noise v(out_x) Vd dec 30 0.5 150" in dk and "Ibias ibias 0 0.5u" in dk and "Vref vref 0 0.6" in dk and "Vd d 0 dc 0 ac 1" in dk and dk.rstrip().endswith(".end"), "the noise test over the band")
dk = c.analog_deck("cmrr", chk, c._cond({}), "design_mm.sp")
ok(".include design_mm.sp" in dk and "alter Vcm ac = 1" in dk and "find vdb(out_x) at=50" in dk, "CMRR uses the unequal netlist and the mains frequency")
ok("alter Vdd ac = 1" in c.analog_deck("psrr", chk, c._cond({"fmains": 60})) and "at=60" in c.analog_deck("psrr", chk, c._cond({"fmains": 60})), "PSRR at 60 Hz")
dk = c.analog_deck("tran", chk, c._cond({"offset_mv": -300, "hum_mv": 50, "ecg_mv": 2}))
ok("Vos dos 0 -0.3" in dk and "sin(0.6 0.05 50)" in dk and "0.34 0.002" in dk and "r=0" in dk and "tran 0.25m 2.5" in dk, "the ECG test: offset, hum, a 2 mV R wave")
c2 = c.analog_check(".subckt a in outp outn vdd vss\n.ends\n")
dk = c.analog_deck("ac", c2, c._cond({}))
ok("Ein in cm d 0 1" in dk and "Eo out_x 0 outp outn 1" in dk and "Vref" not in dk and "Ibias" not in dk and "X1 in outp outn vdd vss a" in dk, "single input, differential output, no reference pins")
ok(c._values("gain_db             =  3.980e+01 at= 1.0\nidd = 7.99e-06\n junk\nf_hp = -1.5E-02\n") == {"gain_db": 39.8, "idd": 7.99e-06, "f_hp": -0.015}, "printed values are read")
rows = c.analog_rows({"gain_db": 39.8, "noise_uv": 2.2, "power_uw": 12.0}, c.A_TARGETS)
ok([r["pass"] for r in rows] == [None, True, False] and rows[2]["max"] == 1.5 and rows[0]["key"] == "power_uw", "rows with pass, fail and no target: " + str([(r["key"], r["pass"]) for r in rows]))
ok(c.analog_rows({"gain_db": 39.8}, {"gain_db": {"min": "", "max": None}})[0]["pass"] is None, "an empty target is no target")
p = os.path.join(tmp, "w.txt")
open(p, "w").write(" frequency  g\n 1.0e+00  4.0e+01  0.0\n 1.0e+01  3.9e+01  0.0\n nan 1\n")
ok(c._xy(p) == {"x": [1.0, 10.0], "y": [40.0, 39.0]}, "a data file is read")
open(p, "w").write("".join("%d %d\n" % (i, 100 if i == 777 else 0) for i in range(6000)))
xy = c._xy(p, 500)
ok(len(xy["x"]) <= 1000 and max(xy["y"]) == 100, "thinning keeps a narrow peak (%d points)" % len(xy["x"]))
refuses(lambda: c.analog({"netlist": ""}), "no netlist", "an empty netlist")
refuses(lambda: c.analog({"netlist": "R1 a b 1\n"}), ".subckt", "a netlist without an amplifier")
ok("analog" in st and "analog_defaults" in st and st["analog_defaults"]["targets"]["noise_uv"] == {"max": 1.5}, "status reports the analog tools and the defaults")
ok("nix build" in c.ANALOG_SETUP and "sha256sum -c" in c.ANALOG_SETUP and len(c.OPENVAF_SHA) == 64 and "%(" not in (c.ANALOG_SETUP % {"nix": "N", "models": "M", "pdk": "P", "ov": "U", "sha": "S"}), "the set-up script is complete")

# ---------- analog layout ----------
P = {"w_in": "600u", "m_cin": "30", "mismatch": "0", "half": "{w_in/2}"}
ok(abs(c.spice_eval("{m_cin*(1+mismatch)}", P) - 30) < 1e-9 and abs(c.spice_eval("half", P) - 300e-6) < 1e-12 and c.spice_eval("0.5u", P) == 0.5e-6 and c.spice_eval("1e-6", P) == 1e-6 and c.spice_eval("20meg", P) == 20e6, "SPICE expressions are worked out")
refuses(lambda: c.spice_eval("{nothere*2}", P), "unknown parameter", "an unknown name in an expression")
refuses(lambda: c.spice_eval("__import__('os')", P), "unknown parameter", "nothing but arithmetic is evaluated")
refuses(lambda: c.spice_eval("a", {"a": "b", "b": "a"}), "circle", "parameters in a circle")
LAY = """.param w_in=40u m_c=2 mismatch=0
.subckt amp inp inn out vdd vss
XM1 n1 inp t t sg13_hv_pmos w={w_in} l=3u ng=4 m=1
XM2 out inn t t sg13_hv_pmos w={w_in} l=3u ng=4 m=1
XM3 n1 n1 vss vss sg13_lv_nmos w=5u l=2u ng=1 m=2
XM4 out n1 vss vss sg13_lv_nmos w=5u l=2u ng=1 m=2
XM5 t n1 vdd vdd sg13_hv_pmos w=20u l=4u
XC1 out vss cap_cmim w=10u l=10u m={m_c*(1+mismatch)}
XR1 out n1 vss rhigh w=0.5u l=20u b=2
.ends
"""
fl = c.analog_flatten(LAY)
ok(not fl["problems"] and fl["top"] == "amp" and len(fl["devices"]) == 7 and fl["pins"] == ["inp", "inn", "out", "vdd", "vss"], "the devices are read: " + str(fl["problems"]))
d = {x["name"]: x for x in fl["devices"]}
ok(abs(d["xm1"]["w"] - 40e-6) < 1e-12 and d["xm1"]["ng"] == 4 and d["xm1"]["nets"] == {"d": "n1", "g": "inp", "s": "t", "b": "t"} and d["xm5"]["ng"] == 1 and d["xc1"]["m"] == 2 and d["xr1"]["b"] == 2 and d["xr1"]["nets"]["bn"] == "vss", "sizes as numbers, terminals by name")
cdl = c.analog_cdl(fl)
ok(cdl.startswith(".SUBCKT amp inp inn out vdd vss\n") and "Mxm1 n1 inp t t sg13_hv_pmos w=40u l=3u ng=4 m=1" in cdl and "Cxc1 out vss cap_cmim w=10u l=10u m=2" in cdl and cdl.rstrip().endswith(".ENDS"), "the netlist for LVS")
ok("Rxr1_0 out xr1_s1 rhigh w=0.5u l=20u b=0 m=1" in cdl and "Rxr1_2 xr1_s2 n1 rhigh" in cdl and cdl.count("rhigh") == 3, "a bent resistor is three straight ones in series")
ok(any("plain capacitor" in p for p in c.analog_flatten(LAY.replace(".ends", "Cc out n1 1p\n.ends"))["problems"]), "a plain capacitor cannot be drawn")
ok(any("no layout for" in p for p in c.analog_flatten(LAY.replace(".ends", "XQ1 a b c vss npn13g2\n.ends"))["problems"]), "a device without a generator is named")
ok(any("whole number" in p for p in c.analog_flatten(LAY.replace("mismatch=0", "mismatch=0.01"))["problems"]), "a fractional m is refused")
ok(any("substrate" in p for p in c.analog_flatten(LAY.replace("XM3 n1 n1 vss vss", "XM3 n1 n1 vss t"))["problems"]), "an NMOS body not on vss is refused")
ok(any("w= and l=" in p for p in c.analog_flatten(LAY.replace("XM5 t n1 vdd vdd sg13_hv_pmos w=20u l=4u", "XM5 t n1 vdd vdd sg13_hv_pmos"))["problems"]), "a device without sizes is refused")
info = {"top": "amp", "box": [0, 0, 120.5, 80.25], "layer": "Metal3", "pins": {"inp": [3.0, 0, 3.3, 1.0], "vdd": [4.0, 0, 4.3, 1.0]}, "where": [["xm1", 10, 10, 50, 40]]}
sl = c.analog_lef(info, None, c.cproc.get(c.DATA, "sky130A")["layout"]["lef"])
ok("LAYER met2 ;" in sl and "LAYER li1 ;" in sl and "Metal" not in sl, "the block outline uses the metal names of the process")
gl = c.analog_lef(info, None, c.cproc.get(c.DATA, "gf180mcuD")["layout"]["lef"])
ok("TopMetal1" not in gl and gl.count("LAYER Metal5 ;") == 1, "no metal in the outline that the process does not have")
lef = c.analog_lef(info)
ok("MACRO amp" in lef and "SIZE 120.500 BY 80.250 ;" in lef and "PIN inp" in lef and "RECT 3.000 0.000 3.300 1.000 ;" in lef and "LAYER Metal3 ;\n      RECT 0.000 1.400 120.500 80.250 ;" in lef and "LAYER Metal1 ;\n      RECT 0.000 0.000" in lef and lef.rstrip().endswith("END LIBRARY"), "the LEF: size, pins, blocked metal with the pins left open")
rp = os.path.join(tmp, "r.lyrdb")
open(rp, "w").write("<report-database><categories><category><name>M1.b</name><description>Min. Metal1 space = 0.18 &lt; x</description></category></categories><items>"
                    "<item><category>'M1.b'</category><cell>amp</cell><values><value>edge-pair: (20.1,15.5;20.1,15.9)|(20.2,15.9;20.2,15.5)</value></values></item>"
                    "<item><category>'M1.b'</category><cell>amp</cell><values><value>edge-pair: (100,70;100,71)|(100.1,71;100.1,70)</value></values></item></items></report-database>")
dr = c._drc_report(rp, info)
ok(len(dr) == 1 and dr[0]["rule"] == "M1.b" and dr[0]["count"] == 2 and dr[0]["text"] == "Min. Metal1 space = 0.18 < x" and dr[0]["where"][0] == {"x": 20.1, "y": 15.5, "near": "xm1"} and dr[0]["where"][1]["near"] == "the wiring", "a DRC report is read, with the device next to each place")
refuses(lambda: c.layout({"netlist": ""}), "no netlist", "no netlist, no layout")
refuses(lambda: c.layout({"netlist": LAY.replace(".ends", "Cc out n1 1p\n.ends")}), "plain capacitor", "a netlist that cannot be drawn is refused before anything runs")
refuses(lambda: c.layout_file({"name": "../x", "kind": "gds"}), "unknown file", "no file outside the blocks")
ok(c.blocks() == {"blocks": []}, "no blocks yet")
import chiplayout
ok("create_cell" in chiplayout.GEN and "save_image" in chiplayout.RENDER, "the KLayout scripts are there")

# ---------- own tests ----------
OWN = """=== TEST: Step delay ===
* a comment
Vdd vdd 0 1.2
X1 inp inn out vdd 0 comp
.ic v(out)=0
tran 5n 12u
meas tran t_out when v(out)=0.6 rise=1
let delay_ns = t_out * 1e9
print delay_ns
plot v(out)
=== END ===
"""
ot, op = c.own_tests(OWN)
ok(not op and len(ot) == 1 and ot[0]["key"] == "step_delay" and ot[0]["circuit"] == ["vdd vdd 0 1.2", "x1 inp inn out vdd 0 comp", ".ic v(out)=0"] and ot[0]["control"][0] == "tran 5n 12u" and ot[0]["plots"] == ["v(out)"], "an own test is split into circuit, analysis and curves")
dk = c.own_deck(ot[0], c._cond({"temp": 50, "corner": "ff"}))
ok("cornerMOSlv.lib mos_ff" in dk and ".include design.sp" in dk and ".temp 50" in dk and dk.index("x1 inp inn") < dk.index(".control") < dk.index("tran 5n 12u") < dk.index("wrdata own_step_delay_0.txt v(out)") < dk.index(".endc"), "its deck: models, design, circuit, then the analysis and the curve")
gr = c.analog_flatten(".subckt g d g s vss\nXM1 d g s vss sg13_lv_nmos w=32.05u l=1.26u ng=4\nXM2 d g s vss sg13_lv_nmos w=0.35u l=0.13u ng=1\n.ends")["devices"]
ok(abs(gr[0]["w"] - 32.04e-6) < 1e-12 and abs(gr[1]["w"] - 0.35e-6) < 1e-12, "the finger width goes to the drawing grid, for the layout and its netlist")
dl = c.own_deck(dict(ot[0], include=["logic_x.sp"]), c._cond({}))
ok(dl.rindex("abstol") == dl.index("abstol=1e-10") and dl.count("abstol") == dk.count("abstol") + 1 and ".include logic_x.sp" in dl, "a test with logic gets the current tolerance it needs to converge")
for bad, word in (("shell rm -rf /", "not an element"), ("print v(out) > /mnt/c/x", "not allowed"), (".include /etc/passwd", "not an element"), ("source x.sp", "not an element"), ("wrdata /mnt/c/x v(out)", "not an element"), (".control", "not an element"), ("let a = `ls`", "not allowed")):
    ok(any(word in p for p in c.own_tests("=== TEST: t ===\nVdd vdd 0 1\nop\n" + bad + "\n=== END ===")[1]), "an own test may not contain: " + bad)
ok(any("no analysis" in p for p in c.own_tests("=== TEST: t ===\nVdd vdd 0 1\n=== END ===")[1]) and any("Two tests" in p for p in c.own_tests(OWN + OWN)[1]) and c.own_tests("")[0] == [], "a test needs an analysis and its own name")
ok(not c.analog_check(".subckt comp a b y vdd vss clk\n.ends\n", free=True)["problems"] and c.analog_check(".subckt comp a b y vdd vss clk\n.ends\n")["problems"], "pins are free with own tests only")
refuses(lambda: c.analog({"netlist": ".subckt comp a y vdd vss\n.ends\n", "tests": [], "own": "=== TEST: t ===\nshell ls\nop\n=== END ==="}), "not an element", "a bad own test is refused before anything runs")
ok(c._cond({"f1": 1e6, "f2": 4e7, "fmid": 21e6})["f2"] == 4e7, "radio-frequency bands are allowed")

# ---------- process profiles ----------
P = c.cproc
ok(P.problems(P.IHP) == [] and P.problems(P.TEMPLATE) == [], "the built-in profile and the template are valid: " + str(P.problems(P.IHP) + P.problems(P.TEMPLATE)))
ok(list(P.load(tmp)) == ["ihp-sg13g2", "sky130A", "gf180mcuD"] and P.get(tmp, "")["id"] == "ihp-sg13g2" and P.get(tmp, None)["id"] == "ihp-sg13g2", "without private files there is the built-in process")
pub = P.public(P.IHP)
ok(pub["corners"] == ["tt", "ss", "ff", "sf", "fs"] and pub["layout"] and not pub["private"] and len(pub["devices"]) == 8 and pub["devices"][0] == {"name": "sg13_lv_nmos", "type": "nmos", "thick": False, "prefix": "X", "pins": ["d", "g", "s", "b"], "params": {"w": "w", "l": "l", "fingers": "ng", "mult": "m"}, "limits": {"lmin": 0.13, "wmin": 0.15}, "use": "thin oxide, 1.2 V", "drawn": True}, "what the page is told about a process")
ok("sim" not in pub and "checks" not in pub and "/pdk" not in json.dumps(pub), "no paths or rule values leave the server")
ok(P.lib_lines(P.IHP, "ss")[2].endswith("cornerRES.lib res_wcs") and P.lib_lines(P.IHP, "tt")[0].endswith("cornerMOSlv.lib mos_tt"), "model lines for a corner")
refuses(lambda: P.lib_lines(P.IHP, "zz"), "corners", "an unknown corner")
pdir = P.folder(tmp)
tf = P.write_template(tmp)
ok(os.path.exists(tf) and tf.endswith("my-process.template.json") and list(P.load(tmp)) == ["ihp-sg13g2", "sky130A", "gf180mcuD"], "the template is written, and is not itself a process")
mine = {"id": "demo65", "name": "Demo", "sim": {"models_dir": tmp, "lib": [".lib /models/demo.lib {mos}"], "corners": {"tt": {"mos": "tt"}, "ss": {"mos": "ss"}}, "init": ["set ngbehavior=hs"], "options": ".options reltol=1e-4"},
        "devices": {"nch": {"type": "nmos", "prefix": "M", "pins": ["d", "g", "s", "b"], "params": {"w": "w", "l": "l", "fingers": "nf", "mult": "m"}, "lvs": "M{name} {d} {g} {s} {b} {model} w={w}u l={l}u nf={fingers} m={mult}"},
                    "mimcap": {"type": "cap", "prefix": "X", "pins": ["plus", "minus"], "params": {"w": "wt", "l": "lt", "mult": "mf"}, "lvs": "X{name} {plus} {minus} {model} wt={w}u lt={l}u mf={mult}"}},
        "layout": {"generator": ""}, "checks": {"run": {"how": "local"}, "drc": {"tool": "calibre", "rules": "/pdk/drc.rul", "command": "calibre -drc -hier {header}"}}}
json.dump(mine, open(os.path.join(pdir, "demo65.json"), "w"))
open(os.path.join(pdir, "broken.json"), "w").write("{ not json")
json.dump(dict(mine, id="two words", devices={}), open(os.path.join(pdir, "bad.json"), "w"))
json.dump(dict(mine, id="ihp-sg13g2"), open(os.path.join(pdir, "steal.json"), "w"))
allp = P.load(tmp)
ok("demo65" in allp and allp["demo65"]["private"] and not allp["demo65"].get("broken") and allp["ihp-sg13g2"].get("builtin"), "a private profile is found")
ok(any(v.get("broken") and "not valid JSON" in v["broken"][0] for v in allp.values()) and any("at least one device" in " ".join(v.get("broken") or []) for v in allp.values()) and any("built-in" in " ".join(v.get("broken") or []) for v in allp.values()), "broken files are listed with what is wrong, and cannot replace the built-in process")
refuses(lambda: P.get(tmp, "nothere"), "no process", "an unknown process")
demo = P.get(tmp, "demo65")
MN = ".param wn=2u\n.subckt amp in out vdd vss\nM1 out in vss vss nch w={wn} l=0.2u nf=2 m=3\nXC1 out vss mimcap wt=10u lt=10u mf=2\nR1 out vdd 10k\n.ends\n"
fl = c.analog_flatten(MN, "", demo)
ok([(d["name"], d["type"], d.get("ng"), d["m"]) for d in fl["devices"]] == [("m1", "nmos", 2.0, 3.0), ("xc1", "cap", None, 2.0)] and any("plain resistor" in p and "nch, mimcap" in p for p in fl["problems"]), "devices are recognised by the profile: " + str(fl["problems"]))
cd2 = c.analog_cdl(dict(fl, problems=[]), demo)
ok("M1 out in vss vss nch w=2u l=0.2u nf=2 m=3" in cd2 and "Xc1 out vss mimcap wt=10u lt=10u mf=2" in cd2, "the LVS netlist follows the profile's line formats:\n" + cd2)
ok(any("has the pins d g s b" in p for p in c.analog_flatten(".subckt a in out vdd vss\nM1 out in vss nch w=1u l=1u\n.ends\n", "", demo)["problems"]), "a wrong number of nodes is named")
dk = c.analog_deck("op", c.analog_check(".subckt a inp inn out vdd vss\n.ends\n"), c._cond({"corner": "ss"}, demo), "design.sp", demo)
ok(".lib /models/demo.lib ss" in dk and "cornerMOSlv" not in dk and ".options reltol=1e-4" in dk, "the test decks use the profile's models")
refuses(lambda: c._cond({"corner": "ff"}, demo), "tt, ss", "a corner the process does not have")
refuses(lambda: c.layout({"netlist": MN, "process": "demo65"}), "no layout generator", "no layout without a generator in the profile")
for bad, word in (({"sim": {"lib": ["shell rm"], "corners": {"tt": {}}}}, "sim.lib"), ({"sim": {"lib": [".lib a {x}"], "corners": {"tt": {}}}}, "{x}"), ({"sim": {"lib": [], "corners": {"tt": {}}, "init": ["shell ls"]}}, "sim.init"),
                  ({"devices": {"N1": {"type": "nmos", "pins": ["d", "g", "s", "b"]}}}, "lower case"), ({"devices": {"n1": {"type": "fet"}}}, "type"), ({"devices": {"n1": {"type": "nmos", "pins": ["d", "g"]}}}, "d, g, s, b")):
    ok(any(word in x for x in P.problems(dict(mine, **bad))), "a profile is refused for: " + word)
# drawing from rules and recipes: the fixture is a whole process drawn only from profile data (run for real by tools/e2e_chip_rules_layout.py)
fx = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "ihp-rules.json"), encoding="utf-8"))
ok(P.problems(fx) == [] and fx["layout"]["generator"] == "rules" and all("pcell" not in d for d in fx["devices"].values() if d["type"] in ("nmos", "pmos")) and fx["devices"]["rhigh"]["draw"]["kind"] == "shapes" and fx["devices"]["cap_cmim"]["draw"]["pins"]["plus"]["layer"] == "Metal5", "the rule-drawn IHP fixture is a valid profile")
json.dump(dict(mine, id="half", layout={"generator": "rules"}), open(os.path.join(pdir, "half.json"), "w"))
refuses(lambda: c.layout({"netlist": ".subckt amp in out vdd vss\nM1 out in vss vss nch w=2u l=0.2u\n.ends\n", "process": "half"}), "does not say how to draw: nch", "a device without a drawing recipe is named before anything runs")
import chiplayout as CL
ok("def shaped(d)" in CL.GEN and 'R["contact"]' in CL.GEN and "TECH.get(\"layers\")" in CL.GEN and "__builtins__" in CL.GEN, "the layout script draws from rules and recipes")
# Calibre: the control file and the reports (written from the documented formats; Calibre itself is not run here)
h = P.calibre_header("drc", "/pdk/drc.rul", "/run/amp.gds", "amp", "", "/run")
ok('LAYOUT PATH "/run/amp.gds"' in h and 'LAYOUT PRIMARY "amp"' in h and 'DRC RESULTS DATABASE "/run/drc.results" ASCII' in h and h.rstrip().endswith('INCLUDE "/pdk/drc.rul"'), "the DRC control file")
h = P.calibre_header("lvs", "/pdk/lvs.rul", "/run/amp.gds", "amp", "/run/amp.cdl", "/run")
ok('SOURCE PATH "/run/amp.cdl"' in h and "SOURCE SYSTEM SPICE" in h and 'LVS REPORT "/run/lvs.report"' in h, "the LVS control file")
SUM = """--- RULECHECK RESULTS STATISTICS
RULECHECK M1.S.1 ................. TOTAL Result Count = 3    (3)
RULECHECK M1.W.1 ................. TOTAL Result Count = 0    (0)
RULECHECK PO.S.2 ................. TOTAL Result Count = 12   (40)
--- SUMMARY
TOTAL DRC Results Generated:   15 (43)
"""
rules, done = P.read_calibre_summary(SUM)
ok(done and rules == [{"rule": "PO.S.2", "count": 12}, {"rule": "M1.S.1", "count": 3}] and P.read_calibre_summary("calibre: licence error")[1] is False, "the DRC summary: rules with results, most first")
RES = """amp 1000
M1.S.1
3 3 2 Dec 18 20:00:00 2026
Rule File Title: demo
M1.S.1 { @ Metal1 space >= 0.09 um
p 1 4
1000 2000
1500 2000
1500 2090
1000 2090
e 2 2
CN amp c 1 0 0 1 0 0 0
3000 4000 3000 4500
3090 4000 3090 4500
PO.S.2
1 1 1 Dec 18 20:00:00 2026
PO.S.2 { @ Poly space
p 1 4
-500 250
0 250
0 400
-500 400
"""
rr = P.read_calibre_results(RES)
ok(set(rr) == {"M1.S.1", "PO.S.2"} and "Metal1 space" in rr["M1.S.1"]["text"] and rr["M1.S.1"]["where"] == [[1.0, 2.0], [3.0, 4.0]] and rr["PO.S.2"]["where"] == [[-0.5, 0.25]], "the DRC results database: rule text and places in um: " + str(rr))
ok(P.read_calibre_lvs("   #   CORRECT   #\n") == {"match": True, "detail": ""} and P.read_calibre_lvs("  #  INCORRECT  #\nError: Different numbers of nets\n")["match"] is False and "Different numbers" in P.read_calibre_lvs("# INCORRECT #\nError: Different numbers of nets")["detail"] and P.read_calibre_lvs("no licence")["match"] is None, "the LVS report: correct, incorrect, or no verdict")
refuses(lambda: c.check_layout({"process": "ihp-sg13g2", "gds": "x.gds", "top": "a"}), "no Calibre checks", "checking with Calibre needs a profile that names it")
refuses(lambda: c.check_layout({"process": "demo65", "gds": os.path.join(tmp, "none.gds"), "top": "a"}), "layout file", "the layout file must exist")

# ---------- Verilog in an analog simulation, and automatic sizing ----------
import chipcosim as K
B = lambda d, *b: {"direction": d, "bits": list(b)}
DATA_T = {"modules": {"Top": {"ports": {"clk": B("input", 2), "rst_n": B("input", 3), "d": B("output", 5, 6), "pad": B("inout", 9)}, "cells": {
    "f": {"type": "$_DFF_PP0_", "connections": {"D": [7], "C": [2], "R": [8], "Q": [5]}}, "i": {"type": "$_NOT_", "connections": {"A": [3], "Y": [8]}},
    "g": {"type": "$_NAND_", "connections": {"A": [5], "B": [10], "Y": [7]}}, "h": {"type": "$_BUF_", "connections": {"A": ["1"], "Y": [6]}},
    "u": {"type": "cmp1", "connections": {"inp": [9], "q": [10], "en": [5], "vdd": [11]}}}}}}
r = K.to_spice(DATA_T, "Top", 1.2, {"cmp1": ["inp", "q", "en", "vdd", "vss"]}, {"cmp1": {"q": "out", "en": "in"}})
tx = r["text"]
ok(".subckt top clk rst_n d1 d0 pad\n" in tx and r["gates"] == 3 and r["flops"] == 1, "the pins are the ports in order, a bus from its highest bit")
ok("[n5 n10] n7 m_nand" in tx and "n7 n2 null n8 n5 null m_ff" in tx and "c1 n6 m_buf" in tx, "gates and flip-flops become event-driven elements")
ok("XU1 pad u1_q u1_en a11 0 cmp1" in tx and "[u1_q] [n10] m_in" in tx and "[n5] [u1_en] m_out" in tx, "an analog block in the Verilog keeps its transistors, with bridges at its logic pins")
refuses(lambda: K.to_spice(DATA_T, "Top", 1.2, {}, {}), "no .subckt", "an analog block that is missing is named")
bad = json.loads(json.dumps(DATA_T)); bad["modules"]["Top"]["cells"]["i"]["connections"]["A"] = [9]
refuses(lambda: K.to_spice(bad, "Top", 1.2, {"cmp1": ["inp", "q", "en", "vdd", "vss"]}, {"cmp1": {"q": "out", "en": "in"}}), "analog wire", "a gate on an analog wire is refused")
ok(K.modules({"a.v": "(* blackbox *)\nmodule amp (inout a); endmodule\n// module no\nmodule logic1 (input a); endmodule"}) == ["logic1"], "only modules with logic are offered to the tests")
ok(K.used([{"key": "t", "circuit": ["xd clk a b logic1", "x1 a b amp"]}], ["logic1"]) == {"logic1": ["t"]}, "a test uses a module by an X line")
ok(c.tune_score({"a": 5, "b": 1}, {"a": {"min": 4}, "b": {"max": 2}}) == 0 and c.tune_score({"a": 3}, {"a": {"min": 4}}) > 0.2 and c.tune_score({}, {"a": {"min": 4}}) >= 4, "the distance to the targets: zero when all pass, large when a value is missing")
ok(c._tune_text("m", 3.4) == "3" and c._tune_text("w", 1.234e-6) == "1.23u" and c._tune_text("l", 1e-8) == "0.13u", "sizes are written on a grid, multipliers whole")
refuses(lambda: c.analog_tune({"netlist": ".subckt a b vdd vss\n.ends", "own": "", "tests": [], "tune": {}}), "sizes that may change", "sizing needs to know what may change")

# ---------- the wiring of a layout, the floor plan in the netlist, kept checks, bond pads ----------
ok(c.floor_plan("* rows: XA XB | XC\n* wide: vdd=4u vss=3.5 out=2um\nXA a b\n* rows of diodes") == {"rows": [["XA", "XB"], ["XC"]], "wide": {"vdd": 4.0, "vss": 3.5, "out": 2.0}}, "rows and wide wires come from comment lines")
ok(c.floor_plan("* a netlist\nXA a b") == {"rows": [], "wide": {}}, "no comment lines: the program decides")
NL = ".subckt amp in out vdd vss\nXM1 out in vss vss sg13_lv_nmos w=1u l=0.13u ng=1 m=2\nXM2 out in vdd vdd sg13_lv_pmos w=2u l=0.13u ng=1 m=1\n.ends\n"
def wi(**k):
    T = lambda d, x: [[d, "D", "out", x, 0, "Metal1", 0], [d, "G", "in", x + 1, 0, "Metal1", 0]]
    return dict({"width": 0.3, "rows": [{"terms": T("XM1_0".lower(), 0) + T("xm1_1", 10) + T("xm2", 20), "tracks": {"in": [5, -3, 21], "out": [6, -4, 20]}}], "spine": {"in": [-3, -4, 5, True], "out": [-4, -4, 6, True]}, "pins": {}}, **k)
W1, rows1 = c.wire_netlist(NL.lower(), "amp", wi(), [["in", "out", 2e-15], ["in", "0", 1e-15]], "vss")
W2, rows2 = c.wire_netlist(NL.lower(), "amp", wi(wide={"out": [3.0, 6]}), [["in", "out", 2e-15]], "vss")
net = {r["net"]: r for r in rows1}; net2 = {r["net"]: r for r in rows2}
ok(net["in"]["c"] == 3.0 and net["out"]["c"] == 2.0, "the capacitance of every net is added up")
ok("Cwire0" in W1 and "Rwire0" in W1 and W1.index("* the wiring") < W1.index(".ends"), "the wires are inside the block")
ok(net2["out"]["r"] < net["out"]["r"] / 1.5 and abs(net2["in"]["r"] - net["in"]["r"]) < 1e-6, f"a wide net has less resistance ({net['out']['r']} to {net2['out']['r']} ohm), the others stay")
DEF = "UNITS DISTANCE MICRONS 1000 ;\nDIEAREA ( 0 0 ) ( 1060000 1060000 ) ;\n- IO_BOND_pad_clk bondpad_70x70 + FIXED ( 345000 70000 ) N ;\n- IO_BOND_pad_q\\[0\\] bondpad_70x70 + FIXED ( 900000 345000 ) N ;\n"
bp = c.bond_pads(DEF); ok(bp and bp["die"] == [1060.0, 1060.0] and bp["pads"][0] == {"inst": "pad_clk", "x": 380.0, "y": 105.0}, "the middle of every bond pad from the DEF file: " + str(bp))
os.makedirs(os.path.join(c.BLOCKS, "amp"), exist_ok=True); open(os.path.join(c.BLOCKS, "amp", "amp.sp"), "w").write(NL)
c.keep_check(NL, "amp", "wired", {"all_pass": True}); ok(c._checks("amp").get("wired", {}).get("all_pass") is True, "a passed check is kept with the block")
c.keep_check(NL.replace("w=1u", "w=5u"), "amp", "wired", {"all_pass": False}); ok(c._checks("amp")["wired"]["all_pass"] is True, "a run of another netlist does not change it")

# --- wide wires from the "direct" pads to the analog blocks
import chipdirect as D
ok(c.direct_nets(".vdd(vdd_PAD), .out(out_PAD), .in(in_core), .pad(clk_PAD)") == ["vdd_PAD", "out_PAD"], "direct pins are found in the top level")
area, pad1, pad2, blk, other = (0, 0, 800, 800), (300, 620, 380, 800), (420, 620, 500, 800), (300, 200, 400, 300), (250, 380, 560, 480)
nets_ = {"vdd": {"pads": [((326, 620, 351, 620.3), "S")], "pins": [((310, 299, 316, 300), "N", "amp")]}, "gnd": {"pads": [((446, 620, 471, 620.3), "S")], "pins": [((320, 299, 320.3, 300), "N", "amp"), ((330, 200, 330.3, 201), "S", "amp")]}}
pl = D.plan(area, [pad1, pad2, blk, other], nets_)
ok(pl["vdd"]["width"] == 10 and pl["gnd"]["width"] == 2, "the width follows the pin of the block, 2 to 10 um")
def hit(a, b, d=0.0):
    return a[0] < b[2] + d and b[0] < a[2] + d and a[1] < b[3] + d and b[1] < a[3] + d
ok(not any(hit(m[1], other, 0.9) for r in pl.values() for m in r["metal"]) and not any(hit(m[1], q, 0) for r in pl.values() for m in r["metal"][len(nets_):] for q in (pad1, pad2)), "the wires go around the other block")
ok(not any(p[0] == q[0] and hit(p[1], q[1], 0.5) for p in pl["vdd"]["metal"] for q in pl["gnd"]["metal"]), "two nets never touch on one layer")
def joined(r):
    parts = [m for m in r["metal"]]; seen, todo = {0}, [0]
    while todo:
        i = todo.pop()
        for j, m in enumerate(parts):
            if j in seen or not hit(parts[i][1], m[1], 1e-6): continue
            if parts[i][0] == m[0] or any(hit(parts[i][1], (v[0], v[1], v[0], v[1])) and hit(m[1], (v[0], v[1], v[0], v[1])) for v in r["vias"]): seen.add(j); todo.append(j)
    return len(seen) == len(parts)
ok(joined(pl["vdd"]) and joined(pl["gnd"]), "every net is one piece from the pad to all its pins")
apart = lambda r: all(abs(p[0] - q[0]) >= (p[2] + q[2]) / 2 - 1e-9 or abs(p[1] - q[1]) >= (p[3] + q[3]) / 2 - 1e-9 for k, p in enumerate(r["vias"]) for q in r["vias"][k + 1:])
ok(all(apart(r) for r in pl.values()) and D.cuts(2)[0] == 3 and D.cuts(2)[1] >= 0.15, "no two via arrays of a net lie on each other, also not at a pin")
sp = "* x\n.subckt PADV P R Q\n.ends\n.subckt CELL A B\n.ends\n.subckt top VDD a\nXp VDD n1 n2\n+ PADV\nXc n1 a CELL\nXd n3 n2 CELL\n.ends\n"
jt, jn = D.join_pins(sp, {"PADV": [["P", "R"]]})
ok(jn == 1 and "Xc VDD a CELL" in jt and "Xp VDD VDD n2 PADV" in jt and "Xd n3 n2 CELL" in jt and ".subckt PADV P R Q" in jt, "pins that a pad joins inside become one net, the others stay apart")
z = c._config({"top": "t", "pdk": "sky130A", "chip": chip}, ["t.v"])[1]
ok(z["meta"]["substituting_steps"]["+Magic.SpiceExtraction"] == "CircuitPilot.JoinPads" and "VDDIO_Q" in z["CP_JOINED_PINS"] and "CP_JOINED_PINS" not in c._config({"top": "t", "pdk": "gf180mcuD", "chip": chip}, ["t.v"])[1], "only SkyWater's supply pads need it")
six = {n: {"pads": [((60 + 120 * k, 620, 85 + 120 * k, 620.3), "S")], "pins": [((x, 299, x + 0.3, 300), "N", "amp")]} for k, (n, x) in enumerate((("vss", 302.19), ("vdd", 303.03), ("out", 304.71), ("inp", 306.39), ("inn", 307.23), ("bias", 308.07)))}
p6 = D.plan(area, [(20 + 120 * k, 620, 120 + 120 * k, 800) for k in range(6)] + [blk], six)
ok(len(p6) == 6 and all(joined(r) and r["width"] == 2 for r in p6.values()) and not any(p[0] == q[0] and hit(p[1], q[1], 0.35) for a_ in p6 for b_ in p6 if a_ < b_ for p in p6[a_]["metal"] for q in p6[b_]["metal"]), "six direct pins side by side, 0.84 um apart, all get their wire")
# the via stacks of the power grid: a column of them on both layers from top to bottom of the core; only the ring gap (y under 100) is free
col = [(l, (590.0, float(y), 592.2, y + 0.44)) for l in (0, 1) for y in range(100, 800, 4)]
far = {"sig": {"pads": [((726, 620, 751, 620.3), "S")], "pins": [((310, 299, 310.3, 300), "N", "amp")]}}
pg = D.plan(area, [pad1, pad2, blk, (700, 620, 780, 800)], far, shapes=col)["sig"]
ok(min(m[1][1] for m in pg["metal"]) < 100 and not any(hit(m[1], c[1], 0.9) for m in pg["metal"] for c in col if c[0] == m[0]), "a wire crosses a power strap only where there are no rows")
tight = [(l, b) for l in (0, 1) for b in ((0.0, 450.0, 330.0, 451.0), (339.0, 450.0, 800.0, 451.0))]        # a wall with a gap of 9 um
pt = D.plan(area, [pad1, pad2, blk], {"vdd": nets_["vdd"]}, shapes=tight)["vdd"]
ok(pt["wanted"] == 10 and pt["width"] == 6 and joined(pt), f"no room for the wide wire: a {pt['width']:g} um wire is drawn instead")
try:
    D.plan(area, [pad1, pad2, blk], {"vdd": nets_["vdd"]}, shapes=[(0, (309.0, 305.0, 317.0, 305.5))]); ok(False, "a pin under a strap")
except ValueError as e:
    ok("via stack of the power grid" in str(e) and "move the block" in str(e), "a pin under a via stack is reported: " + str(e)[:110])
try:
    D.plan(area, [pad1, pad2, blk, (0, 330, 800, 580)], nets_); ok(False, "a closed way")
except ValueError as e:
    ok("no room" in str(e) and "larger die" in str(e), "a closed way is reported with what to do")
chipd = dict(chip, verilog=chip["verilog"] + "\n t i_core (.avdd(avdd_PAD), .clk(clk_core));")
cfgd = c._config({"top": "t", "pdk": "ihp-sg13g2", "chip": chipd, "extra": {"MACROS": {"amp": {"gds": ["/blocks/amp/amp.gds"], "lef": ["/blocks/amp/amp.lef"], "instances": {"i_core.u": {"location": [500, 500], "orientation": "N"}}}}}}, ["t.v"])[1]
sub = cfgd["meta"]["substituting_steps"]
ok(cfgd["CP_DIRECT_NETS"] == ["avdd_PAD"] and sub["+OpenROAD.GeneratePDN"] == "CircuitPilot.DirectWires", "a chip with direct pins draws their wires right after the power grid")
ok(cfgd["MACROS"]["amp"]["instances"]["i_core.u"]["location"] == [500.16, 498.96], "a block is moved onto the cell rows: " + str(cfgd["MACROS"]["amp"]["instances"]["i_core.u"]["location"]))
ok(sub["OpenROAD.GlobalPlacement"] == "CircuitPilot.GlobalPlacement" and "amp" in cfgd["IGNORE_DISCONNECTED_MODULES"], "a chip with analog blocks spreads the logic over the free space")
plain = c._config({"top": "t", "pdk": "ihp-sg13g2", "chip": chip}, ["t.v"])[1]
ok("CP_DIRECT_NETS" not in plain and not any("CircuitPilot" in str(v) for v in plain["meta"]["substituting_steps"].values()), "a chip without them is built as before")
rd = os.path.join(tmp, "run", "23-circuitpilot-directwires"); os.makedirs(rd); open(os.path.join(rd, "direct.json"), "w").write('{"avdd_PAD": {"width_um": 2.0, "length_um": 900, "ohm": 39.6}}')
ok(c.direct_report(os.path.join(tmp, "run")) == {"avdd": {"width_um": 2.0, "length_um": 900, "ohm": 39.6}} and c.direct_report(tmp) is None, "the wires of the direct pins come back with the build")
ok("CircuitPilot.DirectWires" in c._plugin_text() and "CircuitPilot.GlobalPlacement" in c._plugin_text() and "\r" not in c._plugin_text(), "the two steps go into the build as one file")
ok(D.cuts(10)[0] == 19 and D.cuts(0.3)[0] == 1 and abs(D.cuts(0.3)[1] - 0.055) < 1e-9, "via cuts fill the crossing")

# --- floor plan: units, split devices, unused copies
FN = """* digital: q out
.param wa=4u
.subckt amp a b q vdd vss
XM1 q a t vss sg13_lv_nmos w={wa*2} l=0.5u ng=4 m=1
XM2 vdd b t vss sg13_lv_nmos w={wa*2} l=0.5u ng=4
XM3 t q vss vss sg13_lv_nmos w=2u l=1u ng=1 m=3
.ends
"""
sp = c.split_netlist(FN, {"XM1": 2, "xm2": 2}); fl = c.analog_flatten(sp); d0 = {d["name"]: d for d in c.analog_flatten(FN)["devices"]}; d1 = {d["name"]: d for d in fl["devices"]}
ok(all(abs(d1[n]["w"] * d1[n]["m"] - d0[n]["w"] * d0[n]["m"]) < 1e-12 and d1[n]["ng"] == 2 and d1[n]["m"] == 2 for n in ("xm1", "xm2")) and d1["xm3"] == d0["xm3"], "split devices keep their total width and finger: " + str(d1["xm1"]))
ok(fl["digital"] == {"q": "output"} and c.split_netlist(FN, {}) == FN, "comments with a meaning stay; nothing to split, nothing changed")
refuses(lambda: c.split_netlist(FN, {"xm3": 2}), "1 finger", "one finger cannot be split")
refuses(lambda: c.split_netlist(FN, {"xm9": 2}), "xm9", "an unknown device")
ok(c.floor_plan("* split: XM1=2 xm2=2")["split"] == {"xm1": 2, "xm2": 2}, "split comes from a comment line")
_, ff, dr, spc = c._floor_spec({"netlist": FN, "rows": [["%xm1", "xm1.1", "xm2.1", "xm2.2", "xm1.2", "%XM1"], ["xm3"]], "split": {"xm1": 2, "xm2": 2}})
dum = [d for d in spc["devices"] if d.get("dummy")]
ok(len(dum) == 2 and all(set(d["nets"].values()) == {"vss"} and d["m"] == 1 and d["w"] == d1["xm1"]["w"] for d in dum) and spc["rows"][0][0] == "xdum1" and spc["rows"][0][-1] == "xdum2", "an unused copy is one unit with every pin on its body: " + str(spc["rows"]))
ok(c.analog_cdl(ff).count("xdum") == 2 and "xdum" not in dr, "the LVS netlist has the unused devices, the circuit that is simulated has not")
refuses(lambda: c._floor_spec({"netlist": FN, "rows": [["%xm7"]]}), "xm7", "a copy of an unknown device")

# SkyWater's all.spice defines the resistor and the capacitor already: a second definition stops every simulation that uses them
import chipprocess
ok(all(not chipprocess.SKY130["devices"][d]["lib"] for d in ("sky130_fd_pr__res_high_po_0p69", "sky130_fd_pr__cap_mim_m3_1")), "SkyWater: resistor and capacitor are loaded once")

# the files of a chosen process: downloaded once, before anything runs on it
c._engine = lambda fresh=False: {"how": "docker", "ready": True}
c._docker = lambda: "docker"
real, calls = c.subprocess.run, []
def fake(args, **k):
    calls.append(args[-1])
    return type("R", (), {"stdout": reply, "returncode": 0})()
c.subprocess.run = fake
try:
    reply = b"no network"
    refuses(lambda: c.api("process_files", {"process": "sky130A"}), "could not be downloaded", "a failed download is reported")
    reply = b"PDK-READY\n"
    ok(c.api("process_files", {"process": "sky130A"})["ready"] and len(calls) == 2 and "--pdk-family sky130 8afc" in calls[-1], "a failed download is tried again")
    c.api("process_files", {"process": "sky130A"}); c.api("process_files", {"process": "ihp-sg13g2"})
    ok(len(calls) == 2, "files that are there are not asked for again; IHP comes with the set-up")
    refuses(lambda: c.api("layout", {"process": "gf180mcuD", "netlist": ""}), "", "an empty netlist")
    ok(len(calls) == 3 and "gf180mcuD" in calls[2], "a layout asks for the files of its process first")
finally:
    c.subprocess.run = real

# every file of one design as a zip
import base64
import io
import json
import zipfile
def put(p, t="x"):
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "w", encoding="utf-8") as fh:
        fh.write(t)
def unzip(r):
    z = zipfile.ZipFile(io.BytesIO(base64.b64decode(r["b64"])))
    ok(z.testzip() is None, "the zip is sound")
    return {n: z.read(n).decode() for n in z.namelist()}
jid = "20260101-000000"
J = os.path.join(c.RUNS, jid)
for n, t in {"job.json": json.dumps({"top": "cnt", "state": "done"}), "log.txt": "log", "config.json": '{"MACROS": {"amp": {"gds": ["/blocks/amp/amp.gds"]}}}', "src/cnt.v": "module cnt;", "runs/run/final/gds/cnt.gds": "G", "runs/run/final/klayout_gds/cnt.klayout.gds": "K",
             "runs/run/final/lef/cnt.lef": "L", "runs/run/final/def/cnt.def": "D", "runs/run/final/nl/cnt.nl.v": "N", "runs/run/final/pnl/cnt.pnl.v": "P", "runs/run/final/spice/cnt.spice": "S", "runs/run/final/lib/nom_tt/cnt__nom_tt.lib": "T", "runs/run/final/spef/nom/cnt.nom.spef": "E",
             "runs/run/final/metrics.json": "{}", "runs/run/70-netgen-lvs/reports/lvs.netgen.rpt": "match"}.items():
    put(os.path.join(J, n), t)
for n, t in {"amp.gds": "AG", "amp.lef": "AL", "amp.cdl": "AC", "amp.sp": "AS", "result.json": json.dumps({"clean": True, "pins": ["inp", "out"], "digital": {"out": "output"}})}.items():
    put(os.path.join(c.BLOCKS, "amp", n), t)
r = c.api("export_all", {"id": jid, "extra": {"testbench/cnt_tb.v": "tb", "../evil.v": "no", "C:/x": "no"}})
z = unzip(r)
want = ["gds/cnt.gds", "lef/cnt.lef", "def/cnt.def", "netlist/cnt.nl.v", "netlist/cnt.pnl.v", "netlist/cnt.spice", "verilog/cnt.v", "timing/cnt__nom_tt.lib", "timing/cnt.nom.spef", "reports/lvs.netgen.rpt", "reports/build.log", "testbench/cnt_tb.v", "blocks/amp/gds/amp.gds", "README.txt"]
ok(all("cnt/" + w in z for w in want), "a build: every kind of file: " + str([w for w in want if "cnt/" + w not in z]))
ok(z["cnt/gds/cnt.gds"] == "G" and not any("klayout" in n for n in z), "the GDS once")
ok(not any(".." in n or ":" in n or "evil" in n for n in z), "no file outside the folder")
r = c.api("export_all", {"block": "amp"})
z = unzip(r)
ok(r["name"] == "amp-all-files.zip" and z["amp/netlist/amp.cdl"] == "AC" and z["amp/netlist/amp.sp"] == "AS" and z["amp/lef/amp.lef"] == "AL", "a block: GDS, LEF, netlists")
ok("inout wire inp, output wire out" in z["amp/verilog/amp.v"], "a block: Verilog with its pins")
for bad in ({"block": "../amp"}, {"block": "none"}, {"id": "../x"}, {"id": "20250101-000000"}):
    refuses(lambda: c.api("export_all", bad), "", "export of " + str(bad))

# ----- checks on the finished gates -----
import re
nl = """module chip_top (clk_PAD,
    q_PAD);
 inout clk_PAD;
 inout [1:0] q_PAD;
 wire clk_core;
 wire \\q_core[0] ;
 sg13g2_IOPadIn pad_clk (.p2c(clk_core),
    .pad(clk_PAD));
 sg13g2_IOPadOut16mA pad_q_0 (.c2p(\\q_core[0] ),
    .pad(q_PAD[0]));
 sg13g2_IOPadVdd pad_vdd_0 ();
 bondpad_70x70 IO_BOND_pad_clk (.pad(clk_PAD));
 sky130_ef_io__gpiov2_pad_wrapped pad_x (.DM({a,
    b,
    c}),
    .PAD(x));
 sg13g2_inv_1 _1_ (.A(clk_core), .Y(\\q_core[0] ));
endmodule
"""
p = c.gate_pads(nl)
ok("module sg13g2_IOPadIn (inout p2c, inout pad);\n    assign p2c = pad;" in p and "assign pad = c2p;" in p and "module bondpad_70x70 (inout pad);\nendmodule" in p, "pad cells become small models: " + p[:120])
ok("inout [2:0] DM" in p and "assign IN = PAD" not in p and "module sg13g2_IOPadVdd ();" in p, "a bus pin keeps its width; only pins that are there are used")
gold = """module chip_top (
`ifdef USE_POWER_PINS
    inout wire VDD,
`endif
    inout wire clk_PAD,
    inout wire [1:0] q_PAD
);
    wire clk_core; wire [1:0] q_core;
    (* keep *) sg13g2_IOPadVdd pad_vdd_0 (
`ifdef USE_POWER_PINS
        .vdd(VDD)
`endif
    );
    sg13g2_IOPadIn pad_clk (
`ifdef USE_POWER_PINS
        .vdd(VDD),
`endif
        .p2c(clk_core), .pad(clk_PAD));
    sg13g2_IOPadOut16mA pad_q_0 (.c2p(q_core[0]), .pad(q_PAD[0]));
    core i_core (.clk(clk_core), .q(q_core));
endmodule
"""
g2, n2, roles = c.pad_free(gold, nl)
ok(roles == {"pad_clk": "in", "pad_q_0": "out"} and "input wire clk_PAD" in g2 and "output wire [1:0] q_PAD" in g2 and "assign clk_core = clk_PAD ;" in g2 and "assign q_PAD[0] = q_core[0] ;" in g2 and "IOPad" not in g2, "the Verilog without its pads: " + str(roles))
ok(" input clk_PAD;" in n2 and " output [1:0] q_PAD;" in n2 and "assign clk_core = clk_PAD ;" in n2 and "assign q_PAD[0] = \\q_core[0] ;" in n2 and "bondpad" not in n2 and "sg13g2_inv_1 _1_" in n2, "the gates without their pads, the same way: " + n2)
sky = "module chip_top (inout wire a_PAD, inout wire b_PAD);\n sky130_ef_io__gpiov2_pad_wrapped pad_a (.IN(a_core), .PAD(a_PAD), .OUT(1'b0), .OE_N(1'b1));\n sky130_ef_io__gpiov2_pad_wrapped pad_b (.IN(), .PAD(b_PAD), .OUT(b_core), .OE_N(1'b0));\nendmodule\n"
ok(c.pad_free(sky, "")[2] == {"pad_a": "in", "pad_b": "out"} and "input wire a_PAD, output wire b_PAD" in c.pad_free(sky, "")[0], "one pad cell for both directions: the output enable decides")
sc = "module cnt (clk,\n    scan_enable_0,\n    scan_in_0,\n    q);\n input clk;\n input scan_enable_0;\n input scan_in_0;\n output q;\nendmodule\n"
t2, off = c.scan_off(sc, "cnt")
ok(off == ["scan_enable_0", "scan_in_0"] and "wire scan_enable_0 = 1'b0;" in t2 and re.search(r"module cnt \(clk,\s*q\);", t2), "the scan chain is switched off: " + t2[:60].replace("\n", " "))
ok(c.scan_off(nl, "chip_top") == (nl, []), "a netlist without a scan chain stays as it is")
sdf = """(DELAYFILE
 (VOLTAGE 1.200::1.200)
 (TIMESCALE 1ns)
 (CELL
  (CELLTYPE "top")
  (INSTANCE)
  (DELAY
   (ABSOLUTE
    (INTERCONNECT a b (0.000:0.000:0.000))
   )
  )
 )
 (CELL
  (CELLTYPE "sg13g2_IOPadIn")
  (INSTANCE pad_clk)
  (DELAY
   (ABSOLUTE
    (IOPATH pad p2c (0.1:0.1:0.1) (0.1:0.1:0.1))
   )
  )
 )
 (CELL
  (CELLTYPE "sg13g2_a21o_1")
  (INSTANCE _45_)
  (DELAY
   (ABSOLUTE
    (IOPATH A1 X (0.135:0.135:0.135) (0.135:0.135:0.135))
    (COND B1 == 1'b0
     (IOPATH A1 X (0.135:0.135:0.135) (0.135:0.135:0.135)))
   )
  )
  (TIMINGCHECK
   (SETUP D CLK (0.1))
  )
 )
)
"""
s2 = c.sdf_plain(sdf)
ok("INTERCONNECT" not in s2 and "COND" not in s2 and "TIMINGCHECK" not in s2 and "VOLTAGE" not in s2 and "IOPadIn" not in s2 and s2.count("IOPATH") == 1 and s2.count("(") == s2.count(")"), "a delay file cut down to cell delays: " + str(s2.count("\n")) + " lines")
lib = c.analog_lib("comp", ["inp", "out", "en"], {"out": "output", "en": "input"}, 3174.5, 1.2, {"en": 6.2})
ok("cell (comp)" in lib and "pin (en) { direction : input ; capacitance : 0.01620 ; }" in lib and "pin (out) { direction : output" in lib and "pin (inp) { direction : inout ; }" in lib and lib.count("{") == lib.count("}"), "the timing file of an analog block")
# the voltage drop of a build
D = os.path.join(J, "runs", "run", "55-openroad-irdropreport")
put(os.path.join(D, "irdrop.rpt"), "Net              : VDD\nTotal power      : 2.0e-04 W\nSupply voltage   : 1.80e+00 V\nNet              : VSS\nSupply voltage   : 0.00e+00 V\n")
put(os.path.join(D, "net-VDD.csv"), "Instance,Terminal,Layer,X location,Y location,Voltage\na,VPWR,met1,0,0,1.8\nb,VPWR,met1,100,50,1.79\n")
put(os.path.join(D, "net-VSS.csv"), "Instance,Terminal,Layer,X location,Y location,Voltage\na,VGND,met1,0,0,0.0\nb,VGND,met1,100,50,0.004\n")
r = c.api("irdrop", {"id": jid, "cells": 10})
v = {n["net"]: n for n in r["nets"]}
ok(abs(v["VDD"]["worst_mv"] - 10) < 1e-6 and abs(v["VSS"]["worst_mv"] - 4) < 1e-6 and v["VDD"]["nx"] == 10 and v["VDD"]["ny"] == 5 and abs(v["VDD"]["grid"][-1] - 10) < 1e-6 and v["VDD"]["grid"][0] == 0 and r["power_w"] == 2e-4, "voltage drop: worst, grid and power")
ok(abs(v["VDD"]["percent"] - 0.556) < 0.01, "as a share of the supply: " + str(v["VDD"]["percent"]))
shutil_ = __import__("shutil"); shutil_.rmtree(D)
refuses(lambda: c.api("irdrop", {"id": jid}), "no voltage-drop analysis", "a build without the analysis")
refuses(lambda: c.gate_files({"id": jid, "wrapper": "module x; endmodule"}, {}, tmp), "", "gate simulation of a build without a known process")
# wires: one resistance for every step between the metals, where the process gives them
ok(c.cproc.get(c.DATA, "sky130A")["layout"]["wires"]["vias"] == [1.6, 2.0, 0.5, 0.5] and "names" in c.cproc.get(c.DATA, "gf180mcuD")["layout"]["wires"], "SkyWater and GlobalFoundries have their wire values")

# ----- the IP library -----
put(os.path.join(c.BLOCKS, "amp", "amp.lib"), "library")
m1 = c.api("ip_save", {"block": "amp", "process": "ihp-sg13g2", "notes": "first", "tags": ["ecg"], "results": {"Gain": 40.1, "bad": [1]}})
ok(m1["version"] == "v1" and m1["kind"] == "analog" and m1["clean"] and m1["pins"] == ["inp", "out"] and m1["process"] == "ihp-sg13g2" and "amp.gds" in m1["files"] and "amp.lib" in m1["files"] and m1["results"] == {"Gain": 40.1}, "a block is kept as version 1: " + str(m1["files"]))
refuses(lambda: c.api("ip_save", {"block": "amp"}), "already in the library as amp v1", "the same layout twice")
put(os.path.join(c.BLOCKS, "amp", "amp.gds"), "AG2")
m2 = c.api("ip_save", {"block": "amp"})
L = c.api("ip_list")
ok(m2["version"] == "v2" and [v["version"] for v in L["items"][0]["versions"]] == ["v2", "v1"] and L["items"][0]["name"] == "amp", "a changed layout becomes version 2, newest first")
put(os.path.join(c.BLOCKS, "amp", "amp.gds"), "unsaved work")
refuses(lambda: c.api("ip_use", {"name": "amp", "version": "v1"}), "would be lost", "a working layout that is in no version is not written over")
u = c.api("ip_use", {"name": "amp", "version": "v1", "replace": True})
ok(open(os.path.join(c.BLOCKS, "amp", "amp.gds")).read() == "AG" and u["block"]["gds"] == "/blocks/amp/amp.gds" and u["block"]["lib"] == "/blocks/amp/amp.lib" and u["version"] == "v1", "version 1 is brought back as the working block")
ok(json.load(open(os.path.join(c.BLOCKS, "amp", "result.json")))["from_library"] == "v1" and c.api("blocks")["blocks"][0]["name"] == "amp", "and the tool sees it as a finished block")
ok(c.api("ip_use", {"name": "amp", "version": "v2"})["version"] == "v2" and open(os.path.join(c.BLOCKS, "amp", "amp.gds")).read() == "AG2", "switching between saved versions needs no question")
n = c.api("ip_note", {"name": "amp", "version": "v2", "notes": "taped out", "tags": ["a", "b"]})
ok(n["notes"] == "taped out" and c.api("ip_list")["items"][0]["versions"][0]["tags"] == ["a", "b"], "notes and tags")
z = unzip(c.api("ip_export", {"name": "amp", "version": "v1"}))
ok(z["amp-v1/amp.gds"] == "AG" and "amp-v1/meta.json" in z, "one version as a zip")
put(os.path.join(J, "runs", "run", "final", "lef", "cnt.lef"), "MACRO cnt\n  SIZE 50.5 BY 40 ;\n  PIN clk\n  END clk\n  PIN VDD\n  END VDD\n  PIN q\n  END q\nEND cnt\n")
d1 = c.api("ip_save", {"id": jid, "stub": "module cnt (input clk, output q);\nendmodule\n"})
ok(d1["kind"] == "digital" and d1["width"] == 50.5 and d1["pins"] == ["clk", "q"] and "cnt.v" in d1["files"] and "cnt.lib" in d1["files"] and d1["build"] == jid, "a core-block build is kept too: " + str(d1["files"]))
ud = c.api("ip_use", {"name": "cnt", "version": "v1"})
ok("module cnt" in ud["stub"] and os.path.isfile(os.path.join(c.BLOCKS, "cnt", "cnt.lef")) and "spice" not in ud["block"] and ud["block"]["lib"], "and can be used as a block of another chip")
for bad in ({"name": "../amp", "version": "v1"}, {"name": "amp", "version": "v9"}, {"name": "amp", "version": "../v1"}):
    refuses(lambda: c.api("ip_use", bad), "no such block version", "library entry " + str(bad))
refuses(lambda: c.api("ip_save", {"block": "none"}), "no layout", "a block without a layout")
ok(c.api("ip_remove", {"name": "amp", "version": "v1"})["removed"] == "amp v1" and [v["version"] for v in c.api("ip_list")["items"][0]["versions"]] == ["v2"], "a version is deleted, the others stay")
c.api("ip_remove", {"name": "cnt", "version": "v1"})
ok([i["name"] for i in c.api("ip_list")["items"]] == ["amp"], "a block with no version left is gone from the list")

# ---------- power from a simulation, clock crossings, more clocks, delays of analog blocks ----------
cells = [("u_a._1_", "inv", ["u_a.x"], ["n1"]), ("_2_", "nand", ["n1"], ["in0"]), ("u_b.r$_DFF_P_", "dff", ["u_b.q"], ["u_a.x"]), ("clkbuf_0_clk", "buf", ["clknet_0_clk"], ["clk"]),
         ("pad_x", "sg13g2_IOPadIn", ["p2c"], ["x_PAD"]), ("_9_", "buf", ["_10_"], ["_11_"])]
pw = {"u_a._1_": (1e-6, 2e-6, 0, 3e-6), "_2_": (1e-6, 0, 0, 1e-6), "u_b.r$_DFF_P_": (5e-6, 0, 0, 5e-6), "clkbuf_0_clk": (4e-6, 4e-6, 0, 8e-6), "pad_x": (1e-6, 0, 0, 1e-6), "_9_": (0, 0, 0, 5e-7)}
g = {x["name"]: x for x in c.power_groups(cells, pw)}
ok(set(g) == {"u_a", "u_b", "Clock tree", "IO pads", "Other logic"} and g["u_a"]["cells"] == 2 and abs(g["u_a"]["total"] - 4e-6) < 1e-12 and g["Clock tree"]["total"] == 8e-6 and g["Other logic"]["cells"] == 1,
   "power: a gate without a name of its own counts for the block it feeds; clock tree and pads apart")
g = {x["name"]: x for x in c.power_groups(cells, pw, kept=True)}
ok(g["Top level"]["cells"] == 2 and g["u_a"]["cells"] == 1, "power: with the blocks kept apart, unnamed cells belong to the top level")
big = [("core.u_a._1_", "inv", ["core.u_a.x"], []), ("core.u_b._2_", "inv", ["core.u_b.y"], []), ("core.u_b._3_", "inv", ["core.u_b.z"], [])]
ok([x["name"] for x in c.power_groups(big, {})] == ["u_b", "u_a"] or {x["name"] for x in c.power_groups(big, {})} == {"u_a", "u_b"}, "power: one block that holds everything (the core of a chip) is opened one level")
ok(c.power_block("u_x.cnt[3]") == "u_x" and c.power_block("_123_") == "" and c.power_block("clknet_2_1__leaf_clk") == "" and c.power_block("net45") == "" and c.power_block("top/u1/a") == "top", "power: the block of a name")
log = "CP_HOW vcd\nCP_ANNOT_BEGIN\nvcd        12\nunannotated 0\nCP_ANNOT_END\nCP_TOTAL_BEGIN\nGroup  Internal Switching Leakage Total\nSequential 1.0e-06 2.0e-06 1.0e-09 3.001e-06 30%\nCombinational 2e-06 5e-06 0 7e-06 70%\nTotal 3.0e-06 7.0e-06 1.0e-09 1.0001e-05 100.0%\nCP_TOTAL_END\nCP_CELL\tu_a._1_\tinv\tu_a.x\tn1\nCP_CELL\tFILLER_0\tsg13g2_fill_1\t\t\nCP_NOTE library x.lib: missing\nCP_INST_BEGIN\n Internal Switching Leakage Total\n 1.0e-06 2.0e-06 0.0e+00 3.0e-06 u_a._1_\nCP_INST_END\n"
cl, pwr, kinds, total, how, notes, seen = c.power_parse(log)
ok(how == "vcd" and len(cl) == 1 and cl[0][2] == ["u_a.x"] and pwr["u_a._1_"][3] == 3e-6 and total["total"] == 1.0001e-05 and [k["name"] for k in kinds] == ["Sequential", "Combinational"] and seen == {"vcd": 12, "unannotated": 0} and notes == ["library x.lib: missing"],
   "power: the answer of the timing tool is read; fill cells are left out")
refuses(lambda: c.api("power", {"gates": {"id": "nope"}}), "unknown build", "power of an unknown build")
# clock domains
def ff(clk, d, q, t="$_DFF_P_", **more):
    return {"type": t, "port_directions": dict({"C": "input", "D": "input", "Q": "output"}, **{k: "input" for k in more}), "connections": dict({"C": [clk], "D": [d], "Q": [q]}, **{k: [v] for k, v in more.items()})}
gate = lambda t, y, *a: {"type": t, "port_directions": dict({"Y": "output"}, **{chr(65 + i): "input" for i in range(len(a))}), "connections": dict({"Y": [y]}, **{chr(65 + i): [x] for i, x in enumerate(a)})}
mod = {"ports": {"clka": {"direction": "input", "bits": [2]}, "clkb": {"direction": "input", "bits": [3]}, "din": {"direction": "input", "bits": [4]}},
       "netnames": {"src": {"bits": [10]}, "s1": {"bits": [11]}, "s2": {"bits": [12]}, "raw": {"bits": [13]}, "bus": {"bits": [20, 21]}, "b1": {"bits": [22, 23]}, "b2": {"bits": [24, 25]}, "mixed": {"bits": [14]}, "div": {"bits": [30]}, "slow": {"bits": [31]}},
       "cells": {"a0": ff(2, 4, 10), "s1": ff(3, 10, 11), "s2": ff(3, 11, 12), "bad": ff(3, 40, 13), "and": gate("$_AND_", 40, 10, 12), "raw": ff(3, 10, 14),
                 "bus0": ff(2, 4, 20), "bus1": ff(2, 4, 21), "b1_0": ff(3, 20, 22), "b1_1": ff(3, 21, 23), "b2_0": ff(3, 22, 24), "b2_1": ff(3, 23, 25),
                 "div": ff(2, 41, 30), "inv": gate("$_NOT_", 41, 30), "slow": ff(30, 10, 31), "use": gate("$_AND_", 50, 14, 12)}}
r = c.cdc_check(mod)
st = {(x["signal"], x["status"]) for x in r["crossings"]}
ok({k["name"]: k["flops"] for k in r["clocks"]} == {"clka": 4, "clkb": 8, "div": 1} and next(k for k in r["clocks"] if k["name"] == "div")["family"] == "clka", "clock check: three clocks, the divided one belongs to its source")
ok(("src", "logic") in st and ("src", "no_sync") in st and ("src", "ok") in st and ("bus", "bus") in st and not any(x["to"] == "div" for x in r["crossings"]), "clock check: safe, without synchronizer, through gates, a bus; nothing between related clocks: " + str(sorted(st)))
ok(r["problems"] == 2 and r["safe"] == 1 and r["warnings"] == 1 and r["flops"] == 13, "clock check: the counts")
ok(c.cdc_check(mod, [["clka", "clkb"]])["crossings"] == [], "clock check: clocks named as related are not checked against each other")
gm = {"ports": {"clk": {"direction": "input", "bits": [2]}, "en": {"direction": "input", "bits": [3]}}, "netnames": {}, "cells": {"g": gate("$_AND_", 5, 2, 3), "f": ff(5, 3, 6)}}
ok(c.cdc_check(gm)["clocks"][0]["gated"] == 1 and c.cdc_check(gm)["warnings"] == 1, "clock check: a hand-made clock gate is named")
ok(c.cdc_check({"cells": {}})["clocks"] == [] and c.cdc_check({"cells": {}})["problems"] == 0, "clock check: a design without flip-flops")
refuses(lambda: c.api("cdc", {"files": {}, "top": "x"}), "no Verilog", "clock check without Verilog")
# more clocks, clock gating, kept blocks in the build settings
b0 = {"top": "t", "clock": "clk", "period": 10, "pdk": "ihp-sg13g2"}
_p, cfg = c._config(dict(b0, clocks=[{"port": "clkb", "period": 50}], keep_blocks=True, clock_gate=4), ["t.v"])
ok(cfg["CLOCK_PORT"] == ["clk", "clkb"] and cfg["PNR_SDC_FILE"] == "dir::cp_clocks.sdc" and cfg["SIGNOFF_SDC_FILE"] == "dir::cp_clocks.sdc" and cfg["SYNTH_HIERARCHY_MODE"] == "keep" and cfg["SYNTH_CLOCKGATE_MIN_WIDTH"] == 4 and cfg["SYNTH_CLOCKGATE_POSEDGE_ICG"].startswith("sg13g2_lgcp_1/"),
   "build: more clocks, kept blocks and clock gating reach the settings")
_p, cfg = c._config(b0, ["t.v"])
ok(cfg["CLOCK_PORT"] == "clk" and "SYNTH_HIERARCHY_MODE" not in cfg and "SYNTH_CLOCKGATE_MIN_WIDTH" not in cfg and "PNR_SDC_FILE" not in cfg, "build: without the options nothing changes")
sdc = c.clocks_sdc("clk", [{"port": "clkb", "period": 50, "pin": ""}])
ok("create_clock [get_ports {clkb}] -name clkb -period 50" in sdc and "set_clock_groups -asynchronous -group {clk} -group {clkb}" in sdc and "$::env(CLOCK_PERIOD)" in sdc, "the constraints of two clocks that are not related")
sdc = c.clocks_sdc("", [{"port": "clkb", "period": 50, "pin": "pad_clkb/p2c"}], True)
ok("create_clock [get_pins {pad_clkb/p2c}] -name clkb -period 50" in sdc and "-group {clk} -group {clkb}" in sdc, "in a chip the second clock starts behind its pad")
refuses(lambda: c._config(dict(b0, clocks=[{"port": "clk", "period": 5}]), ["t.v"]), "named twice", "a clock named twice")
refuses(lambda: c._config(dict(b0, clocks=[{"port": "a b", "period": 5}]), ["t.v"]), "plain port name", "a clock that is not a name")
refuses(lambda: c._config(dict(b0, pdk="gf180mcuD", clock_gate=4), ["t.v"]), "clock gating is set up for", "clock gating on a process without the cell")
refuses(lambda: c._config(dict(b0, clock="", clocks=[{"port": "clkb", "period": 5}]), ["t.v"]), "first clock", "more clocks without a first one")
# delays in the timing library of an analog block
ok(c.timing_bias("* timing: inp=0.65 inn=550m ibias=1uA\n* other\n") == {"inp": ("v", 0.65), "inn": ("v", 0.55), "ibias": ("i", 1e-06)}, "the levels of analog pins for the delay runs")
chk = {"top": "cmp", "ports": ["inp", "clk", "q", "vdd", "vss", "bias"], "map": {"inp": "inp", "clk": "clk", "q": "q", "vdd": "vdd", "vss": "vss", "bias": "bias"}}
deck, tt = c.timing_deck(chk, {"clk": "in", "q": "out"}, c._cond({"vdd": 1.2}), "clk", {}, 20e-9, 0.5, 0.05, "design.sp", None, {"inp": ("v", 0.65)})
ok("Vin clk 0 pulse(0 1.2 6e-09" in deck and "Vb_inp inp 0 0.65" in deck and "Cl_q q 0 0.05p" in deck and "Rb_bias bias mid_t 1meg" in deck and "X1 inp clk q vdd_t vss_t bias cmp" in deck and "meas tran x_q_a_rise when v(q)=0.6 rise=1 td=6e-09" in deck and tt["rise"] < tt["end_a"] < tt["fall"] < tt["end"],
   "one delay run: the input pulses, analog pins are held, the output carries the load")
arcs = c.timing_arcs({"x_q_a_fall": tt["rise"] + 1e-9, "s_q_a_fall": 2e-10, "x_q_b_rise": tt["fall"] + 2e-9, "x_q_a_rise": tt["end"]}, ["q"], tt)
ok(arcs[("q", "a")][0] == "fall" and abs(arcs[("q", "a")][1] - 1e-9) < 1e-15 and arcs[("q", "b")][0] == "rise" and abs(arcs[("q", "b")][1] - 2e-9) < 1e-15, "the answers of an output are sorted by the input edge before them")
tm = {"slews": [0.05, 0.5, 2], "loads": [0.005, 0.05, 0.2], "corner": "tt, 1.2 V, 27 °C", "arcs": [{"from": "clk", "to": "q", "edge": "rising_edge", "cell_rise": [[0.1, 0.2, 0.3]] * 3, "rise_transition": [[0.1, 0.2, 0.3]] * 3, "cell_fall": [[0.1, 0.2, 0.4]] * 3, "fall_transition": [[0.1, 0.2, 0.3]] * 3}]}
lib = c.analog_lib("cmp", ["inp", "clk", "q", "qb"], {"clk": "input", "q": "output", "qb": "output"}, 100, 1.2, {"clk": 5}, tm)
ok("lu_table_template (cp_delay)" in lib and 'index_2 ("0.005, 0.05, 0.2")' in lib and 'related_pin : "clk"' in lib and "timing_type : rising_edge" in lib and lib.count("cell_fall (cp_delay)") == 1 and '"0.10000, 0.20000, 0.40000"' in lib
   and "pin (qb) { direction : output ; max_capacitance : 0.2 ; }" in lib and "Delays measured by simulation at tt" in lib and lib.count("{") == lib.count("}"), "the timing library with delays: a table per arc, outputs without an arc stay plain")
ok("No delays inside" in c.analog_lib("cmp", ["q"], {"q": "output"}, 1, 1.2) and "lu_table_template" not in c.analog_lib("cmp", ["q"], {"q": "output"}, 1, 1.2), "without measured delays the library is as before")
refuses(lambda: c.api("analog_timing", {"block": "nope"}), "make the layout of this block first", "delays of a block without a layout")

import shutil
shutil.rmtree(tmp, ignore_errors=True)
print(f"{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
