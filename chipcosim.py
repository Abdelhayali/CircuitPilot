# ChipPilot: Verilog inside an analog simulation (co-simulation).
# Yosys turns the Verilog into gates and flip-flops; each becomes an event-driven XSPICE element of ngspice, with a bridge at
# every pin. The result is an ordinary .subckt named after the top module: its pins are the ports in order (a bus from the
# highest bit down: data7 ... data0), so a test uses it like any other block:  XD clk rst_n cmp smp b5 b4 ... sar6_logic
# Analog blocks the Verilog instantiates as (* blackbox *) modules become the real sub-circuits, with transistors.
import json
import re

GATES = {"$_AND_": "and", "$_NAND_": "nand", "$_OR_": "or", "$_NOR_": "nor", "$_XOR_": "xor", "$_XNOR_": "xnor"}


def script(files, top, out):
    """the Yosys commands"""
    return "\n".join(["read_verilog -sv " + " ".join(files), f"hierarchy -check -top {top}", f"synth -flatten -top {top}",
                      "dfflegalize -cell $_DFF_P_ x -cell $_DFF_PP0_ x -cell $_DFF_PP1_ x -cell $_DLATCH_P_ x",
                      "abc -g AND,NAND,OR,NOR,XOR,XNOR", "opt_clean -purge", f"write_json {out}"]) + "\n"


def to_spice(data, top, vdd=1.2, subs=None, dig=None, gate_ps=50):
    """Yosys' netlist as a .subckt. subs: {analog block: [pins]}, dig: {analog block: {pin: 'in' | 'out'}}.
    returns {text, pins, gates, flops, analog: [instances]}"""
    subs, dig = subs or {}, dig or {}
    m = data["modules"][top]
    ports, cells = m["ports"], m["cells"]
    pins, A, L, bad = [], {}, [], []            # A: net -> the analog node it is on
    seen = {}
    for p, d in ports.items():
        w = len(d["bits"])
        for i in range(w - 1, -1, -1):
            b, name = d["bits"][i], (p if w == 1 else p + str(i)).lower()
            pins.append(name)
            seen.setdefault(b, []).append((name, d["direction"]))
    ana = {k: c for k, c in cells.items() if not c["type"].startswith("$")}
    power = {}
    for k, c in ana.items():
        t = c["type"].lower()
        if t not in subs:
            raise ValueError(f"The Verilog uses {c['type']}, and the analog netlist has no .subckt with that name.")
        for q, bits in c["connections"].items():
            for i, b in enumerate(bits):
                q1 = (q if len(bits) == 1 else q + str(i)).lower()
                if dig.get(t, {}).get(q1) is None and isinstance(b, int):
                    A[b] = f"a{b}"                 # a net with an analog pin on it is an analog net
    for b, ps in seen.items():
        if isinstance(b, int) and (b in A or any(x == "inout" for _, x in ps)):
            A[b] = ps[0][0]
            for n, _ in ps[1:]:
                L.append(f"V{n}_j {n} {ps[0][0]} 0")
    use = set()

    def d(b):                                       # the digital node of a net
        if isinstance(b, int):
            if b in A:
                bad.append(b)
            return f"n{b}"
        use.add(b)
        return {"0": "c0", "1": "c1"}.get(b, "cx")
    ins, outs = [], []
    for b, ps in seen.items():
        if b in A:
            continue
        for n, x in ps:
            (ins if x == "input" else outs).append((n, d(b)))
    gates = flops = 0
    k = 0
    for name, c in cells.items():
        t, x = c["type"], c["connections"]
        if t in subs or not t.startswith("$"):
            continue
        k += 1
        g = lambda p: d(x[p][0])
        if t in GATES:
            gates += 1
            L.append(f"A{k} [{g('A')} {g('B')}] {g('Y')} m_{GATES[t]}")
        elif t in ("$_NOT_", "$_BUF_"):
            gates += 1
            L.append(f"A{k} {g('A')} {g('Y')} m_{'inv' if t == '$_NOT_' else 'buf'}")
        elif t == "$_DFF_P_":
            flops += 1
            L.append(f"A{k} {g('D')} {g('C')} null null {g('Q')} null m_ff")
        elif t == "$_DFF_PP0_":
            flops += 1
            L.append(f"A{k} {g('D')} {g('C')} null {g('R')} {g('Q')} null m_ff")
        elif t == "$_DFF_PP1_":
            flops += 1
            L.append(f"A{k} {g('D')} {g('C')} {g('R')} null {g('Q')} null m_ff")
        elif t == "$_DLATCH_P_":
            flops += 1
            L.append(f"A{k} {g('D')} {g('E')} null null {g('Q')} null m_la")
        elif t not in ("$scopeinfo",):
            raise ValueError(f"This Verilog needs a cell the co-simulation does not know ({t}).")
    n = 0
    for name, c in ana.items():
        t = c["type"].lower()
        n += 1
        con = {}
        for q, bits in c["connections"].items():
            for i, b in enumerate(bits):
                con[(q if len(bits) == 1 else q + str(i)).lower()] = b
        node = []
        for q in subs[t]:
            way = dig.get(t, {}).get(q)
            if q not in con:
                if q in ("vdd", "vss", "gnd"):
                    node.append("vdd_i" if q == "vdd" else "0")
                    power[q] = 1
                else:
                    node.append(f"u{n}_{q}")
                    L.append(f"R{n}_{q} u{n}_{q} 0 1g")
            elif way is None:
                b = con[q]
                node.append(A[b] if isinstance(b, int) else ("vdd_i" if b == "1" else "0"))
            elif isinstance(con[q], int) and con[q] in A:
                node.append(A[con[q]])
            else:
                node.append(f"u{n}_{q}")
                (outs if way == "in" else ins).append((f"u{n}_{q}", d(con[q])))
        L.append(f"XU{n} {' '.join(node)} {t}")
    if bad:
        raise ValueError("A gate is connected to an analog wire: only pins named in the '* digital:' line of the analog netlist can go to logic.")
    for i, (a, b) in enumerate(ins):
        L.append(f"Ai{i} [{a}] [{b}] m_in")
        L.append(f"Ri{i} {a} 0 1g")
    for i, (a, b) in enumerate(outs):
        L.append(f"Ao{i} [{b}] [{a}] m_out")
    for b in use:
        L.append({"0": "Ac0 c0 m_pd", "1": "Ac1 c1 m_pu"}.get(b, "Acx cx m_pd"))
    v, h = "%g" % vdd, "%g" % (vdd / 2)
    dl = f"rise_delay={gate_ps}p fall_delay={gate_ps}p"
    models = [f".model m_{g} d_{g}({dl})" for g in GATES.values()] + [f".model m_inv d_inverter({dl})", f".model m_buf d_buffer({dl})",
              f".model m_ff d_dff(clk_delay={3 * gate_ps}p set_delay={3 * gate_ps}p reset_delay={3 * gate_ps}p ic=2 rise_delay=1p fall_delay=1p)", f".model m_la d_dlatch(data_delay={2 * gate_ps}p enable_delay={2 * gate_ps}p ic=2)",
              ".model m_pd d_pulldown(load=1f)", ".model m_pu d_pullup(load=1f)", f".model m_in adc_bridge(in_low={h} in_high={h} rise_delay=1p fall_delay=1p)",
              f".model m_out dac_bridge(out_low=0 out_high={v} out_undef={h} t_rise=100p t_fall=100p)"]
    if "vdd" in power:
        L.append(f"Vdd_i vdd_i 0 {v}")
    text = "\n".join([f"* {top}: {gates} gates and {flops} flip-flops from the Verilog, event-driven", f".subckt {top.lower()} {' '.join(pins)}"] + L + models + [".ends", ""])
    return {"text": text, "pins": pins, "gates": gates, "flops": flops, "analog": [c["type"] for c in ana.values()]}


def used(tests, tops):
    """which modules the tests instantiate: the last word of an X line"""
    names = {t.lower() for t in tops}
    out = {}
    for t in tests:
        for l in t["circuit"]:
            w = l.lower().split()
            if w[0][0] == "x" and w[-1] in names:
                out.setdefault(w[-1], []).append(t["key"])
    return out


def modules(files):
    text = re.sub(r"/\*.*?\*/|//[^\n]*", " ", "\n".join(files.values()), flags=re.S)
    return [m.group(2) for m in re.finditer(r"(\(\*\s*blackbox\s*\*\)\s*)?\bmodule\s+([A-Za-z_]\w*)", text) if not m.group(1)]
