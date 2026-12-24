"""A small made-up cell kit in the shape a foundry ships one (timing libraries, technology LEF, cell LEF, GDS, layer map,
a model library), for the tests of "Add a process". Every name and number is invented.   python tools/make_demo_kit.py <folder>"""
import os
import sys

CELLS = [  # name, class, width in sites, inputs, outputs {pin: function}, kind
    ("dk_inv_1", "CORE", 3, ["A"], {"Y": "!A"}, ""), ("dk_buf_1", "CORE", 4, ["A"], {"X": "A"}, ""), ("dk_buf_2", "CORE", 5, ["A"], {"X": "A"}, ""),
    ("dk_buf_4", "CORE", 7, ["A"], {"X": "A"}, ""), ("dk_buf_8", "CORE", 11, ["A"], {"X": "A"}, ""), ("dk_clkbuf_2", "CORE", 5, ["A"], {"X": "A"}, ""),
    ("dk_clkbuf_4", "CORE", 7, ["A"], {"X": "A"}, ""), ("dk_dlybuf_1", "CORE", 8, ["A"], {"X": "A"}, ""), ("dk_nand2_1", "CORE", 4, ["A", "B"], {"Y": "!(A&B)"}, ""),
    ("dk_nor2_1", "CORE", 4, ["A", "B"], {"Y": "!(A|B)"}, ""), ("dk_tiehi", "CORE", 3, [], {"HI": "1"}, ""), ("dk_tielo", "CORE", 3, [], {"LO": "0"}, ""),
    ("dk_dff_1", "CORE", 16, ["D", "CLK"], {"Q": "IQ"}, "ff"), ("dk_sdff_1", "CORE", 20, ["D", "SI", "SE", "CLK"], {"Q": "IQ"}, "ff"),
    ("dk_dlat_1", "CORE", 12, ["D", "G"], {"Q": "IQ"}, "latch"), ("dk_ebuf_1", "CORE", 7, ["A", "EN"], {"Z": "A"}, "tri"), ("dk_old_1", "CORE", 4, ["A"], {"Y": "!A"}, "dont"),
    ("dk_nolef_1", "", 4, ["A"], {"Y": "!A"}, ""), ("dk_diode", "CORE ANTENNACELL", 3, ["DIODE"], {}, ""),
    ("dk_fill_1", "CORE SPACER", 1, [], {}, "phys"), ("dk_fill_2", "CORE SPACER", 2, [], {}, "phys"), ("dk_decap_4", "CORE SPACER", 4, [], {}, "phys"),
    ("dk_tap_1", "CORE WELLTAP", 2, [], {}, "phys"), ("dk_lstap_1", "CORE WELLTAP", 9, ["A"], {"X": "A"}, ""), ("dk_endcap", "ENDCAP PRE", 3, [], {}, "phys"),
    ("dk_tall_1", "CORE", 4, ["A"], {"Y": "!A"}, "tall")]
SW, SH = 0.2, 1.8


def lib(name, volt, temp):
    t = f"""library ({name}) {{
  delay_model : table_lookup;
  capacitive_load_unit (1,pf);
  time_unit : "1ns";
  voltage_unit : "1V";
  nom_process : 1;
  nom_temperature : {temp};
  nom_voltage : {volt};
"""
    for n, cls, w, ins, outs, kind in CELLS:
        if kind == "phys":
            continue
        t += f"  cell ({n}) {{\n    area : {w * SW * SH:.3f};\n" + ("    dont_use : true;\n" if kind == "dont" else "")
        t += '    pg_pin (VDD) {\n      pg_type : "primary_power";\n      voltage_name : "VDD";\n    }\n    pg_pin (VSS) {\n      pg_type : "primary_ground";\n      voltage_name : "VSS";\n    }\n'
        if kind == "ff":
            t += '    ff ("IQ","IQN") {\n      clocked_on : "CLK";\n      next_state : "' + ("(D&!SE)|(SI&SE)" if "SE" in ins else "D") + '";\n    }\n'
        if kind == "latch":
            t += '    latch ("IQ","IQN") {\n      data_in : "D";\n      enable : "G";\n    }\n'
        for p in ins:
            t += f"    pin ({p}) {{\n      direction : input;\n      capacitance : 0.002;\n" + ("      clock : true;\n" if p == "CLK" else "") + "    }\n"
        for p, f in outs.items():
            t += f"    pin ({p}) {{\n      direction : output;\n      function : \"{f}\";\n" + ('      three_state : "!EN";\n' if kind == "tri" else "")
            t += "      timing () {\n        related_pin : \"" + (ins[0] if ins else "") + "\";\n        cell_rise (scalar) {\n          values (\"0.1\");\n        }\n      }\n    }\n"
        t += "  }\n"
    return t + "}\n"


def tech_lef(metals=6):
    t = "VERSION 5.8 ;\nBUSBITCHARS \"[]\" ;\nDIVIDERCHAR \"/\" ;\nUNITS\n  DATABASE MICRONS 2000 ;\nEND UNITS\nMANUFACTURINGGRID 0.005 ;\n\n"
    t += f"SITE dk_core\n  CLASS CORE ;\n  SYMMETRY Y ;\n  SIZE {SW} BY {SH} ;\nEND dk_core\n\nSITE dk_tallsite\n  CLASS CORE ;\n  SIZE {SW} BY {SH * 2} ;\nEND dk_tallsite\n\n"
    for i in range(1, metals + 1):
        d = "HORIZONTAL" if i % 2 else "VERTICAL"
        w = 0.09 if i < 5 else 0.4
        t += f"LAYER M{i}\n  TYPE ROUTING ;\n  DIRECTION {d} ;\n  PITCH {0.2 if i < 5 else 0.8} ;\n  WIDTH {w} ;\n  SPACING {w} ;\n  RESISTANCE RPERSQ 0.1 ;\n  CAPACITANCE CPERSQDIST 0.0001 ;\nEND M{i}\n\n"
        if i < metals:
            t += f"LAYER VIA{i}\n  TYPE CUT ;\n  SPACING 0.1 ;\nEND VIA{i}\n\n"
    return t + "END LIBRARY\n"


def cell_lef():
    t = "VERSION 5.8 ;\n\n"
    for n, cls, w, ins, outs, kind in CELLS:
        if not cls:
            continue
        h, site = (SH * 2, "dk_tallsite") if kind == "tall" else (SH, "dk_core")
        t += f"MACRO {n}\n  CLASS {cls} ;\n  ORIGIN 0 0 ;\n  SIZE {w * SW:.3f} BY {h} ;\n  SYMMETRY X Y ;\n  SITE {site} ;\n"
        for p, use, y in (("VDD", "POWER", h - 0.1), ("VSS", "GROUND", -0.1)):
            t += f"  PIN {p}\n    DIRECTION INOUT ;\n    USE {use} ;\n    SHAPE ABUTMENT ;\n    PORT\n      LAYER M1 ;\n        RECT 0 {y:.3f} {w * SW:.3f} {y + 0.2:.3f} ;\n    END\n  END {p}\n"
        for k, p in enumerate(ins + list(outs)):
            t += f"  PIN {p}\n    DIRECTION {'INPUT' if p in ins else 'OUTPUT'} ;\n    USE SIGNAL ;\n    PORT\n      LAYER M1 ;\n        RECT {0.05 + 0.2 * k:.3f} 0.5 {0.14 + 0.2 * k:.3f} 0.9 ;\n    END\n  END {p}\n"
        t += f"END {n}\n\n"
    return t + "END LIBRARY\n"


MODELS = """* made-up models for a test (not from any foundry)
.lib tt
.param dvt=0
.lib 'dk_models.l' core
.endl tt
.lib ss
.param dvt=0.05
.lib 'dk_models.l' core
.endl ss
.lib ff
.param dvt=-0.05
.lib 'dk_models.l' core
.endl ff
.lib core
.subckt nch_dk d g s b w=1u l=0.1u nf=1 m=1
M1 d g s b nmod w='w' l='l' m='m*nf'
.ends
.subckt pch_dk d g s b w=1u l=0.1u nf=1 m=1
M1 d g s b pmod w='w' l='l' m='m*nf'
.ends
.subckt rpoly_dk p n w=1u l=10u
R1 p n 'l/w*300'
.ends
.model nmod nmos level=1 vto='0.35+dvt' kp=300u lambda=0.1
.model pmod pmos level=1 vto='-0.35-dvt' kp=120u lambda=0.1
.endl core
"""


PADS = [  # name, class, width, signal pins {name: direction}
    ("dk_io_in", "PAD INPUT", 60, {"PAD": "INOUT", "C": "OUTPUT", "PE": "INPUT"}), ("dk_io_out", "PAD OUTPUT", 60, {"PAD": "INOUT", "I": "INPUT", "OEN": "INPUT", "DS": "INPUT"}),
    ("dk_io_ana", "PAD INOUT", 60, {"PAD": "INOUT", "AIO": "INOUT"}), ("dk_io_vdd", "PAD POWER", 60, {}), ("dk_io_vss", "PAD POWER", 60, {}),
    ("dk_io_vddio", "PAD POWER", 60, {}), ("dk_io_vssio", "PAD POWER", 60, {}), ("dk_io_fill10", "PAD SPACER", 10, {}), ("dk_io_fill1", "PAD SPACER", 1, {}),
    ("dk_io_corner", "ENDCAP BOTTOMLEFT", 120, {})]


def pad_lef():
    t = "VERSION 5.8 ;\n\nSITE dk_iosite\n  CLASS PAD ;\n  SIZE 1 BY 120 ;\nEND dk_iosite\n\nSITE dk_corsite\n  CLASS PAD ;\n  SIZE 120 BY 120 ;\nEND dk_corsite\n\n"
    for n, cls, w, pins in PADS:
        t += f"MACRO {n}\n  CLASS {cls} ;\n  ORIGIN 0 0 ;\n  SIZE {w} BY 120 ;\n  SITE {'dk_corsite' if 'corner' in n else 'dk_iosite'} ;\n"
        for p, use in (("VDD", "POWER"), ("VSS", "GROUND"), ("VDDPST", "POWER"), ("VSSPST", "GROUND")):
            if n == "dk_io_vdd" and p == "VDDPST":
                continue
            t += f"  PIN {p}\n    DIRECTION INOUT ;\n    USE {use} ;\n    PORT\n      LAYER M3 ;\n        RECT 0 10 {w} 20 ;\n    END\n  END {p}\n"
        for p, d in pins.items():
            t += f"  PIN {p}\n    DIRECTION {d} ;\n    USE SIGNAL ;\n    PORT\n      LAYER M2 ;\n        RECT 1 110 2 120 ;\n    END\n  END {p}\n"
        t += f"END {n}\n\n"
    return t + "END LIBRARY\n"


BOND_LEF = "VERSION 5.8 ;\nMACRO dk_bond_50\n  CLASS COVER BUMP ;\n  ORIGIN 0 0 ;\n  SIZE 50 BY 50 ;\n  PIN PAD\n    DIRECTION INOUT ;\n    PORT\n      LAYER M6 ;\n        RECT 0 0 50 50 ;\n    END\n  END PAD\nEND dk_bond_50\nEND LIBRARY\n"


def make(root):
    def put(rel, text, mode="w"):
        p = os.path.join(root, rel)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, mode, **({} if "b" in mode else {"encoding": "utf-8", "newline": "\n"})) as f:
            f.write(text)
    for name, v, temp in (("dk_cells_tt_1p2v_25c", 1.2, 25), ("dk_cells_ss_1p08v_125c", 1.08, 125), ("dk_cells_ff_1p32v_m40c", 1.32, -40), ("dk_cells_tt_1p2v_25c_ccs", 1.2, 25)):
        put(f"cells/lib/{name}.lib", lib(name, v, temp))
    put("cells/lef/dk_tech_6m.lef", tech_lef())
    put("cells/lef/dk_tech_5m.lef", tech_lef(5))
    put("cells/lef/dk_cells.lef", cell_lef())
    put("cells/gds/dk_cells.gds", b"\x00\x06\x00\x02\x02\x58", "wb")
    put("cells/map/dk_streamout.map", "# layer purpose gds datatype\n" + "".join(f"M{i} NET,SPNET,PIN,LEFPIN,VIA {30 + i} 0\nM{i} LABEL {30 + i} 10\n" for i in range(1, 7)) + "".join(f"VIA{i} VIA,PIN {50 + i} 0\n" for i in range(1, 6)))
    put("cells/map/notes.map", "this is not a layer map\nat all\n")
    put("cells/lib/packed.lib.gz", b"x", "wb")
    put("io/lef/dk_io.lef", pad_lef())
    put("io/gds/dk_io.gds", b"\x00\x06\x00\x02\x02\x58", "wb")
    for name, v, temp in (("dk_io_tt_1p2v_25c", 1.2, 25), ("dk_io_ss_1p08v_125c", 1.08, 125), ("dk_io_ff_1p32v_m40c", 1.32, -40)):
        put(f"io/lib/{name}.lib", f"library ({name}) {{\n  nom_process : 1;\n  nom_temperature : {temp};\n  nom_voltage : {v};\n}}\n")
    put("bond/dk_bond.lef", BOND_LEF)
    put("bond/dk_bond.gds", b"\x00\x06\x00\x02\x02\x58", "wb")
    put("seal/dk_seal_800.gds", b"\x00\x06\x00\x02\x02\x58", "wb")
    put("models/dk_models.l", MODELS)
    put("models/dk_models.scs", "simulator lang=spectre\nsection tt\nendsection tt\n")
    return root


if __name__ == "__main__":
    print(make(sys.argv[1] if len(sys.argv) > 1 else "demo-kit"))
