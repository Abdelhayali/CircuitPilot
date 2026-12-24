"""Bringing a foundry cell kit into ChipPilot's digital flow.

A foundry kit comes as files, not as a ready process for the open tools: timing libraries (.lib), a technology LEF,
the LEF and GDS of the standard cells, and a layer map for stream-out. This module reads those files where they are,
works out what the flow needs (placement site, supply pins, tie cells, buffers, fill and tap cells, routing layers,
corners) and writes a small process folder that only holds settings and points at the kit.

Nothing of the kit is copied, uploaded or put into a design's files: the kit's folders are mounted read-only into the
tool container during a build. What other parts of the program are told about an imported process is `public()`:
counts and a few numbers, never a cell name, a rule value or a path.
"""
import json
import os
import re
import time

LIB_EXT, LEF_EXT, GDS_EXT = (".lib",), (".lef", ".tlef"), (".gds", ".gds2", ".gdsii", ".oas")
NET_EXT, MAP_EXT = (".cdl", ".sp", ".spi", ".spice"), (".map", ".layermap", ".lmap")
NAME = r"[A-Za-z][\w.-]{1,40}"


def folder(data):
    return os.path.join(data, "chip", "pdks")


# ---------------------------------------------------------------- reading the kit

def _num(s, default=0.0):
    try:
        return float(s)
    except (TypeError, ValueError):
        return default


def read_lef(text):
    """{units, layers: [{name, type, direction, pitch: [x, y], width, offset, rpersq, cpersq}], sites: {name: {cls, w, h}},
        macros: {name: {cls, w, h, site, pins: {name: {use, dir, rect}}}}}  (lengths in µm)"""
    text = re.sub(r"#[^\n]*", "", text)
    out = {"units": 1000, "layers": [], "sites": {}, "macros": {}}
    m = re.search(r"MANUFACTURINGGRID\s+([\d.]+)", text)
    if m:
        out["grid"] = _num(m.group(1))
    m = re.search(r"DATABASE\s+MICRONS\s+(\d+)", text)
    if m:
        out["units"] = int(m.group(1))
    # the statements at the top level: LAYER x … END x, SITE x … END x, MACRO x … END x
    for kind, name, body in re.findall(r"^(LAYER|SITE|MACRO)\s+(\S+)\s*\n(.*?)^END\s+\2\s*$", text, re.S | re.M):
        if kind == "LAYER":
            t = re.search(r"\bTYPE\s+(\w+)", body)
            lay = {"name": name, "type": (t.group(1) if t else "").upper()}
            if lay["type"] == "ROUTING":
                d = re.search(r"\bDIRECTION\s+(\w+)", body)
                p = re.search(r"\bPITCH\s+([\d.]+)(?:\s+([\d.]+))?", body)
                w = re.search(r"^\s*WIDTH\s+([\d.]+)\s*;", body, re.M)
                o = re.search(r"\bOFFSET\s+([\d.]+)(?:\s+([\d.]+))?", body)
                lay.update(direction=(d.group(1) if d else "").upper(), pitch=[_num(p.group(1)), _num(p.group(2) or p.group(1))] if p else [0, 0],
                           width=_num(w.group(1)) if w else 0.0, offset=[_num(o.group(1)), _num(o.group(2) or o.group(1))] if o else None,
                           rc=bool(re.search(r"\bRESISTANCE\s+RPERSQ\b", body)) and bool(re.search(r"\bCAPACITANCE\s+CPERSQDIST\b", body)),
                           maxwidth=_num((re.search(r"\bMAXWIDTH\s+([\d.]+)", body) or [0, 0])[1]))
            out["layers"].append(lay)
        elif kind == "SITE":
            c, s = re.search(r"\bCLASS\s+(\w+)", body), re.search(r"\bSIZE\s+([\d.]+)\s+BY\s+([\d.]+)", body)
            out["sites"][name] = {"cls": (c.group(1) if c else "").upper(), "w": _num(s.group(1)) if s else 0, "h": _num(s.group(2)) if s else 0}
        else:
            c, s, st = re.search(r"\bCLASS\s+([\w ]+?)\s*;", body), re.search(r"\bSIZE\s+([\d.]+)\s+BY\s+([\d.]+)", body), re.search(r"^\s*SITE\s+(\S+)", body, re.M)
            pins = {}
            for pn, pb in re.findall(r"^\s*PIN\s+(\S+)\s*\n(.*?)^\s*END\s+\1\s*$", body, re.S | re.M):
                u, d, r = re.search(r"\bUSE\s+(\w+)", pb), re.search(r"\bDIRECTION\s+(\w+)", pb), re.search(r"LAYER\s+(\S+)\s*;\s*RECT\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)", pb)
                pins[pn] = {"use": (u.group(1) if u else "SIGNAL").upper(), "dir": (d.group(1) if d else "").upper(),
                            "rect": [r.group(1)] + [_num(r.group(i)) for i in (2, 3, 4, 5)] if r else None}
            out["macros"][name] = {"cls": " ".join((c.group(1) if c else "").upper().split()), "w": _num(s.group(1)) if s else 0, "h": _num(s.group(2)) if s else 0,
                                   "site": st.group(1) if st else "", "pins": pins}
    return out


def lib_head(path, lines=400):
    """the first lines of a timing library: {name, voltage, temperature, process, cap_ff, time_ns}"""
    out = {"name": "", "voltage": None, "temperature": None, "process": None, "cap_ff": 1000.0, "time_ns": 1.0}
    with open(path, encoding="utf-8", errors="replace") as f:
        for i, l in enumerate(f):
            if i > lines or re.match(r"\s*cell\s*\(", l):
                break
            m = re.match(r"\s*library\s*\(\s*\"?([^\")\s]+)", l)
            if m:
                out["name"] = m.group(1)
            for k, key in (("nom_voltage", "voltage"), ("nom_temperature", "temperature"), ("nom_process", "process")):
                m = re.match(r"\s*" + k + r"\s*:\s*([-\d.eE+]+)", l)
                if m:
                    out[key] = _num(m.group(1))
            m = re.match(r"\s*capacitive_load_unit\s*\(\s*([\d.eE+-]+)\s*,\s*\"?(\w+)", l)
            if m:
                out["cap_ff"] = _num(m.group(1), 1) * {"ff": 1, "pf": 1e3, "nf": 1e6}.get(m.group(2).lower(), 1e3)
            m = re.match(r"\s*time_unit\s*:\s*\"?\s*([\d.]+)\s*(\w+)", l)
            if m:
                out["time_ns"] = _num(m.group(1), 1) * {"ns": 1, "ps": 1e-3, "fs": 1e-6, "us": 1e3}.get(m.group(2).lower(), 1)
    return out


def read_lib(path):
    """the cells of a timing library: {cell: {area, dont_use, seq: ''|'ff'|'latch'|'other', enable, data, pg: {pin: type},
    pins: {pin: {dir, function, cap, tri, clock}}}}. Reads line by line (such a file can be hundreds of megabytes) and skips the timing tables."""
    cells, cell, pin, depth, cd, pd, sd, gd, pg = {}, None, None, 0, 0, 0, 0, 0, ""
    attr = re.compile(r"\s*(\w+)\s*:\s*\"?([^\";]*)\"?\s*;")
    group = re.compile(r"\s*(\w+)\s*\(\s*\"?([^\",)\s]*)")
    with open(path, encoding="utf-8", errors="replace") as f:
        for l in f:
            if "{" in l:
                m = group.match(l)
                if m:
                    g, n = m.group(1), m.group(2)
                    if g == "cell" and cell is None:
                        cell = cells[n] = {"area": 0.0, "dont_use": False, "seq": "", "enable": "", "data": "", "pg": {}, "pins": {}}
                        cd = depth + 1
                    elif cell is not None and depth == cd:
                        if g == "pin":
                            pin = cell["pins"][n] = {"dir": "", "function": "", "cap": 0.0, "tri": False, "clock": False}
                            pd = depth + 1
                        elif g == "pg_pin":
                            pg, gd = n, depth + 1
                        elif g in ("ff", "latch") and not cell["seq"]:
                            cell["seq"], sd = g, depth + 1
                        elif g in ("ff_bank", "latch_bank", "statetable", "bus", "bundle"):
                            cell["seq"] = "other"
                depth += l.count("{") - l.count("}")
            elif "}" in l:
                depth -= l.count("}")
            elif cell is not None and depth in (cd, pd, sd, gd):
                m = attr.match(l)
                if not m:
                    continue
                k, v = m.group(1), m.group(2).strip()
                if depth == cd:
                    if k == "area":
                        cell["area"] = _num(v)
                    elif k in ("dont_use", "dont_touch") and v.lower() == "true":
                        cell["dont_use"] = True
                elif pin is not None and depth == pd:
                    if k == "direction":
                        pin["dir"] = v.lower()
                    elif k == "function":
                        pin["function"] = v.replace(" ", "")
                    elif k == "capacitance":
                        pin["cap"] = _num(v)
                    elif k == "three_state":
                        pin["tri"] = True
                    elif k == "clock":
                        pin["clock"] = v.lower() == "true"
                elif sd and depth == sd:
                    if k in ("enable", "clocked_on"):
                        cell["enable"] = v
                    elif k in ("data_in", "next_state"):
                        cell["data"] = v
                elif gd and depth == gd and k == "pg_type":
                    cell["pg"][pg] = v.lower()
                continue
            if pin is not None and depth < pd:
                pin, pd = None, 0
            if sd and depth < sd:
                sd = 0
            if gd and depth < gd:
                gd = 0
            if cell is not None and depth < cd:
                cell, pin, pd, sd, gd, cd = None, None, 0, 0, 0, 0
    return cells


def read_map(text):
    """a stream-out layer map: lines "LAYER PURPOSE[,PURPOSE…] GDS_LAYER GDS_DATATYPE"; -> {layer: lines} or {} when the file is something else"""
    out, bad = {}, 0
    for l in text.splitlines():
        l = l.split("#")[0].split(";")[0].strip()
        if not l:
            continue
        p = l.split()
        if len(p) >= 4 and p[2].lstrip("-").isdigit() and p[3].lstrip("-").isdigit():
            out.setdefault(p[0], []).append(" ".join(p[:4]))
        else:
            bad += 1
    return out if out and bad <= len(out) else {}


def scan(folders, limit=20000):
    """looks through the given folders: {libs, tech_lefs, cell_lefs, gds, verilog, netlists, maps: [paths], problems: [text]}"""
    out = {k: [] for k in ("libs", "tech_lefs", "cell_lefs", "gds", "verilog", "netlists", "maps")}
    out["problems"] = []
    n = 0
    for root in folders:
        root = os.path.abspath(os.path.expanduser(str(root).strip().strip('"')))
        if os.path.isfile(root):
            walk = [(os.path.dirname(root), [], [os.path.basename(root)])]
        elif os.path.isdir(root):
            walk = os.walk(root)
        else:
            out["problems"].append(f"not found on this PC: {root}")
            continue
        for d, _dirs, files in walk:
            for fn in sorted(files):
                n += 1
                if n > limit:
                    out["problems"].append(f"more than {limit} files: point at the folders of one cell library, not at the whole kit")
                    return out
                p, low = os.path.join(d, fn), fn.lower()
                if low.endswith((".gz", ".bz2", ".xz", ".zip")) and low.rsplit(".", 2)[-2] in ("lib", "lef", "gds", "v"):
                    out["problems"].append(f"{fn} is packed: unpack it first")
                elif low.endswith(LIB_EXT):
                    out["libs"].append(p)
                elif low.endswith(LEF_EXT):
                    try:
                        with open(p, encoding="utf-8", errors="replace") as f:
                            head = f.read(4_000_000)
                    except OSError:
                        continue
                    tech, cells = bool(re.search(r"^LAYER\s+\S+\s*\n\s*TYPE\s+(ROUTING|CUT)", head, re.M)), bool(re.search(r"^MACRO\s+\S+", head, re.M))
                    if tech:
                        out["tech_lefs"].append(p)
                    if cells and not tech:
                        out["cell_lefs"].append(p)
                    elif cells:
                        out["cell_lefs"].append(p)        # one LEF with both: it is given as both
                elif low.endswith(GDS_EXT):
                    out["gds"].append(p)
                elif low.endswith(".v"):
                    out["verilog"].append(p)
                elif low.endswith(NET_EXT):
                    out["netlists"].append(p)
                elif low.endswith(MAP_EXT):
                    try:
                        with open(p, encoding="utf-8", errors="replace") as f:
                            if read_map(f.read(400_000)):
                                out["maps"].append(p)
                    except OSError:
                        pass
    return out


# ---------------------------------------------------------------- working out the settings

def _drive(name, area):
    m = re.search(r"(\d+)(?:[A-Za-z]{0,6})?$", name) or re.search(r"[xXdD](\d+)", name)
    return (int(m.group(1)) if m else 0, area)


def corners(libs):
    """groups timing libraries into corners by supply and temperature: -> ({corner: [paths]}, typical, heads). At most a slow, a typical and a fast one."""
    heads = {p: lib_head(p) for p in libs}
    groups = {}
    for p, h in heads.items():
        if h["voltage"] is None:
            continue
        low = (os.path.basename(p) + " " + h["name"]).lower()
        tag = "ff" if re.search(r"(^|[_\W])(ff|fast|bc|best|lt|ml)", low) else "ss" if re.search(r"(^|[_\W])(ss|slow|wc|worst)", low) else "tt"
        groups.setdefault((tag, round(h["voltage"], 3), round(h["temperature"] if h["temperature"] is not None else 25)), []).append(p)
    if not groups:
        return {}, "", heads
    volts = sorted({k[1] for k in groups})
    def pick(tag, v_rank, t_rank):
        c = [k for k in groups if k[0] == tag] or list(groups)
        return sorted(c, key=lambda k: (v_rank(k[1]), t_rank(k[2]), -len(groups[k])))[0]
    tts = [k for k in groups if k[0] == "tt"]
    mid = volts[len(volts) // 2] if not tts else sorted({k[1] for k in tts})[0] if len({k[1] for k in tts}) == 1 else None
    if mid is None:        # several typical voltages (a core and a higher one): the lowest typical one is the core supply
        mid = min(k[1] for k in tts)
    typ = pick("tt", lambda v: abs(v - mid), lambda t: abs(t - 25))
    slow = pick("ss", lambda v: abs(v - mid * 0.9), lambda t: -t)
    fast = pick("ff", lambda v: abs(v - mid * 1.1), lambda t: t)
    def nm(k):
        return f"nom_{k[0]}_{('n' + str(-k[2])) if k[2] < 0 else str(k[2]).zfill(3)}C_{('%.2f' % k[1]).replace('.', 'v')}"
    out = {}
    stem = lambda p: re.sub(r"[_\W]*(ccs\w*|nldm|ecsm|noise|pg|power)$", "", (heads[p]["name"] or os.path.basename(p)).lower())
    for k in dict.fromkeys((typ, slow, fast)):
        one = {}
        for p in sorted(groups[k], key=lambda p: (len(os.path.basename(p)), p)):       # the same library in several forms (CCS, noise): the plain one
            one.setdefault(stem(p), p)
        out[nm(k)] = sorted(one.values())
    return out, nm(typ), heads


def plan(found, choices=None):
    """what the flow needs, worked out from the kit's files. found: from scan() (or the user's own picks of it).
    -> {ok, problems: [text], notes: [text], settings: {...}, summary: {...}}. `choices` overrides single settings."""
    ch, problems, notes, s = dict(choices or {}), [], [], {}
    if not found.get("libs"):
        problems.append("no timing library (.lib) was found")
    if not found.get("tech_lefs"):
        problems.append("no technology LEF was found (the LEF that describes the metal layers)")
    if not found.get("cell_lefs"):
        problems.append("no LEF of the standard cells was found")
    if problems:
        return {"ok": False, "problems": problems, "notes": notes, "settings": s, "summary": {}}
    tech_path = ch.get("tech_lef") if ch.get("tech_lef") in found["tech_lefs"] else sorted(found["tech_lefs"], key=lambda p: (0 if re.search(r"nom|typ", os.path.basename(p).lower()) else 1, len(p)))[0]
    if len(found["tech_lefs"]) > 1:
        notes.append(f"{len(found['tech_lefs'])} technology LEFs were found (one per metal stack or corner); {os.path.basename(tech_path)} is used. Choose another if your metal stack differs.")
    lef = {"layers": [], "sites": {}, "macros": {}}
    for p in [tech_path] + [q for q in found["cell_lefs"] if q != tech_path]:
        with open(p, encoding="utf-8", errors="replace") as f:
            r = read_lef(f.read())
        if p == tech_path:
            lef["layers"], lef["grid"] = r["layers"], r.get("grid") or 0.005
        lef["sites"].update(r["sites"])
        lef["macros"].update(r["macros"])
    route = [l for l in lef["layers"] if l["type"] == "ROUTING"]
    if len(route) < 3:
        problems.append("the technology LEF has fewer than three routing layers")
    macros = lef["macros"]
    core = {n: m for n, m in macros.items() if m["cls"].startswith("CORE") or m["cls"] == ""}
    if not core:
        problems.append("the cell LEF has no cells of class CORE")
    lib_by_corner, typ, heads = corners(found["libs"])
    if not lib_by_corner:
        problems.append("no timing library names its supply voltage (nom_voltage)")
    if problems:
        return {"ok": False, "problems": problems, "notes": notes, "settings": s, "summary": {}}
    cells = {}
    for p in lib_by_corner[typ]:
        cells.update(read_lib(p))
    head = heads[lib_by_corner[typ][0]]
    usable = {n: c for n, c in cells.items() if n in macros and not c["dont_use"]}
    if not usable:
        problems.append("no cell of the typical timing library has a layout in the cell LEF: the library and the LEF do not belong together")
        return {"ok": False, "problems": problems, "notes": notes, "settings": s, "summary": {}}
    # the placement site: the one most core cells sit on
    count = {}
    for n in usable:
        count[macros[n]["site"]] = count.get(macros[n]["site"], 0) + 1
    site = ch.get("site") if ch.get("site") in lef["sites"] else max(count, key=count.get)
    sw, sh = (lef["sites"].get(site) or {}).get("w", 0), (lef["sites"].get(site) or {}).get("h", 0)
    if not (site and sw and sh):
        problems.append("the placement site of the cells is not described in the LEF files (SITE … SIZE)")
    other = sorted(k for k in count if k != site)
    if other:
        notes.append(f"{sum(count[k] for k in other)} cells sit on another placement site (taller or shorter rows) and are left out")
    usable = {n: c for n, c in usable.items() if macros[n]["site"] == site}
    # supply pins
    def most(use):
        c = {}
        for n in usable:
            for pn, p in macros[n]["pins"].items():
                if p["use"] == use:
                    c[pn] = c.get(pn, 0) + 1
        return max(c, key=c.get) if c else ""
    def primary(kind):      # the timing library says which supply pin is the main one (a cell can also have well pins)
        c = {}
        for n in usable:
            for pn, t in cells[n]["pg"].items():
                if t == kind:
                    c[pn] = c.get(pn, 0) + 1
        return max(c, key=c.get) if c else ""
    def all_of(use, first):
        c = {}
        for n in usable:
            for pn, p in macros[n]["pins"].items():
                if p["use"] == use:
                    c[pn] = c.get(pn, 0) + 1
        return [first] + sorted(pn for pn, k in c.items() if pn != first and k > len(usable) / 2)
    vdd, gnd = ch.get("vdd") or primary("primary_power") or most("POWER"), ch.get("gnd") or primary("primary_ground") or most("GROUND")
    if not (vdd and gnd):
        problems.append("the cells' supply pins are not marked in the LEF (USE POWER / USE GROUND)")
    sig = lambda n: {pn: p for pn, p in cells[n]["pins"].items()}
    ins = lambda n: [pn for pn, p in sig(n).items() if p["dir"] == "input"]
    outs = lambda n: [pn for pn, p in sig(n).items() if p["dir"] == "output"]
    comb = [n for n, c in usable.items() if not c["seq"]]
    # tie cells
    def tie(value, key):
        if ch.get(key):
            return ch[key]
        c = [(cells[n]["area"], n, o) for n in comb if not ins(n) for o in outs(n) if cells[n]["pins"][o]["function"].strip("()") == value]
        return f"{min(c)[1]}/{min(c)[2]}" if c else ""
    tiehi, tielo = tie("1", "tiehi"), tie("0", "tielo")
    if not (tiehi and tielo):
        problems.append("no tie-high and tie-low cell was found (a cell whose only output is the constant 1 or 0)")
    # buffers
    bufs = [n for n in comb if len(ins(n)) == 1 and len(outs(n)) == 1 and not cells[n]["pins"][outs(n)[0]]["tri"]
            and cells[n]["pins"][outs(n)[0]]["function"].strip("()") == ins(n)[0]]
    odd = r"dly|del|hold|iso|lvl|lsh|ret|aon|probe|lpflow|pwr|sleep|gate|bus|keep"     # buffers made for one special job
    plain = [n for n in bufs if not re.search(r"clk|ck|" + odd, n.lower())] or [n for n in bufs if not re.search(odd, n.lower())] or bufs
    clk = [n for n in bufs if re.search(r"clk|ckb|ckbuf", n.lower()) and not re.search(odd, n.lower())]
    plain.sort(key=lambda n: (cells[n]["area"], n))
    if not plain:
        problems.append("no buffer cell was found (one input, one output, output = input)")
        return {"ok": False, "problems": problems, "notes": notes, "settings": s, "summary": {}}
    bio = lambda n: (ins(n)[0], outs(n)[0])
    small, mid, big = plain[0], plain[min(len(plain) - 1, max(1, len(plain) // 2))], plain[-1]
    cts = sorted(clk or plain, key=lambda n: (cells[n]["area"], n))
    cts_root = cts[min(len(cts) - 1, max(0, (len(cts) * 3) // 4))]
    cts_bufs = [n for n in cts if cells[n]["area"] <= cells[cts_root]["area"]][-4:]
    if not clk:
        notes.append("no clock buffers were recognised by name: ordinary buffers build the clock tree")
    # filler, decap, tap, end cap, antenna diode: by LEF class, then by name
    by_cls = lambda word: sorted(n for n, m in macros.items() if word in m["cls"] and m["site"] in (site, ""))
    spacer = by_cls("SPACER") or sorted(n for n in core if re.search(r"fill", n.lower()) and len(core[n]["pins"]) <= 4 and n not in cells)
    decap = [n for n in spacer if re.search(r"dcap|decap", n.lower())]
    fill = [n for n in spacer if n not in decap]
    if not fill:
        problems.append("no filler cells were found (LEF class CORE SPACER, or 'fill' in the name)")
    bare = lambda ns: sorted((n for n in ns if n not in cells or not (ins(n) or outs(n))), key=lambda n: (len(macros[n]["pins"]), macros[n]["w"], n))     # fewest pins first (a tap that ties the wells to the rails has only the two supplies); no signal pins: not a logic cell that happens to hold a tap
    tap, endcap, diode_m = bare(by_cls("WELLTAP")), bare(by_cls("ENDCAP")), by_cls("ANTENNACELL")
    diode = ""
    for n in diode_m:
        p = [pn for pn, q in macros[n]["pins"].items() if q["use"] == "SIGNAL"]
        if p:
            diode = f"{n}/{p[0]}"
            break
    if not diode:
        notes.append("no antenna diode cell was found: long wires are fixed by changing layers only")
    # latches the synthesis may use
    latch = {}
    for n, c in usable.items():
        if c["seq"] == "latch" and not re.search(odd, n.lower()) and len(ins(n)) == 2 and len(outs(n)) == 1 and c["enable"].strip("()!' ") in ins(n) and c["data"].strip("() ") in ins(n):
            pol = "N" if re.search(r"[!']", c["enable"]) else "P"
            if pol not in latch or c["area"] < cells[latch[pol][0]]["area"]:
                latch[pol] = (n, c["data"].strip("() "), c["enable"].strip("()!' "), outs(n)[0])
    flops = [n for n, c in usable.items() if c["seq"] == "ff"]
    if not flops:
        problems.append("no flip-flop was found in the timing library")
    # excluded: marked not-to-use, without a layout, on another site, or with a state the open synthesis cannot map (scan, clock gates)
    excl = sorted(n for n, c in cells.items() if n not in usable or c["seq"] == "other" or re.search(r"(^|_)(sdf|sdff|scan)|lgcp|clkgate|ckgate|icg|cklnq|ckltq", n.lower()))
    tri = sorted(n for n in usable if any(p["tri"] for p in cells[n]["pins"].values()))
    # layers
    names = [l["name"] for l in route]
    rmin = ch.get("rt_min") if ch.get("rt_min") in names else names[1]
    rmax = ch.get("rt_max") if ch.get("rt_max") in names else names[-1]
    top = [l for l in route if names.index(l["name"]) <= names.index(rmax)]
    vert = [l for l in top if l["direction"] == "VERTICAL"]
    hori = [l for l in top if l["direction"] == "HORIZONTAL"]
    if not (vert and hori):
        problems.append("the routing layers have no DIRECTION in the technology LEF")
        return {"ok": False, "problems": problems, "notes": notes, "settings": s, "summary": {}}
    pv, ph = vert[-1], hori[-1]
    step = 4 * (lef.get("grid") or 0.005)            # every size of the power grid on a multiple of this, so that halves stay on the grid
    snap = lambda v: round(max(1, round(v / step)) * step, 4)
    def strap(l):
        w = max(l["width"] * 2, min(sh * 0.4, l["width"] * 8))
        if l.get("maxwidth"):
            w = min(w, l["maxwidth"] / 2)
        return snap(w)
    pitch = snap(max(20 * sh, 8 * max(strap(pv), strap(ph))))
    low = route[min(2, len(route) - 2):]            # pins of the block: on the third routing layer and the one above
    io_v = next((l["name"] for l in low if l["direction"] == "VERTICAL"), pv["name"])
    io_h = next((l["name"] for l in low if l["direction"] == "HORIZONTAL"), ph["name"])
    rail = route[0]
    rect = next((macros[n]["pins"][vdd]["rect"] for n in fill if vdd in macros[n]["pins"] and macros[n]["pins"][vdd]["rect"]), None)
    rail_layer = rect[0] if rect and rect[0] in names else rail["name"]
    rail_w = round(abs(rect[4] - rect[2]), 3) if rect else round(rail["width"] * 2, 3)
    if not all(l.get("rc") for l in route):
        notes.append("the technology LEF gives no resistance and capacitance for the metal layers: wire delays are not counted, so timing is too good. Check timing with your sign-off extraction.")
    supply = head["voltage"]
    load = round(max(1.0, 4 * cells[mid]["pins"][bio(mid)[0]]["cap"] * head["cap_ff"]), 2)
    s.update({
        "library": ch.get("library") or re.sub(r"[^\w]", "_", re.sub(r"(_+(tt|ss|ff|typ|slow|fast|nom|bc|wc|tc)\w*)$", "", head["name"], flags=re.I) or head["name"]).strip("_")[:40] or "cells",
        "supply": supply, "site": site, "site_w": sw, "site_h": sh, "vdd": vdd, "gnd": gnd, "power_pins": all_of("POWER", vdd), "ground_pins": all_of("GROUND", gnd),
        "tech_lef": tech_path, "cell_lefs": [p for p in found["cell_lefs"] if p != tech_path or len(found["cell_lefs"]) == 1],
        "gds": list(found.get("gds") or []), "verilog": list(found.get("verilog") or []), "netlists": list(found.get("netlists") or []),
        "map": (ch.get("map") if ch.get("map") in (found.get("maps") or []) else (found.get("maps") or [""])[0]),
        "lib": lib_by_corner, "typical": typ, "time_ns": head["time_ns"],
        "tiehi": tiehi, "tielo": tielo, "buffer": f"{small}/{bio(small)[0]}/{bio(small)[1]}", "driving": f"{mid}/{bio(mid)[1]}",
        "cts_root": cts_root, "cts_buffers": cts_bufs, "fill": fill, "decap": decap, "tap": (tap or [""])[0], "endcap": (endcap or [""])[0], "diode": diode,
        "tap_distance": float(ch.get("tap_distance") or (0 if not tap else round(max(8.0, min(40.0, 5 * sh)), 1))),
        "latch": {k: list(v) for k, v in latch.items()}, "excluded": excl, "tristate": tri, "load_ff": load,
        "layers": names, "rt_min": rmin, "rt_max": rmax, "io_v": io_v, "io_h": io_h, "rail_layer": rail_layer, "rail_width": rail_w,
        "pdn": {"v": pv["name"], "h": ph["name"], "vw": strap(pv), "hw": strap(ph), "pitch": pitch, "step": step},
        "wire_rc": all(l.get("rc") for l in route),
        # routing tracks: the pitch and the offset the LEF gives (half a pitch when it gives none)
        "tracks": [[l["name"], ax, (l["offset"][i] if l.get("offset") else round(l["pitch"][i] / 2, 4)), l["pitch"][i]] for l in route for i, ax in enumerate("XY") if l["pitch"][i] > 0],
    })
    if not s["gds"]:
        notes.append("no GDS of the cells was found: the build stops with a routed design (DEF, netlist), without a layout file")
    elif not s["map"]:
        notes.append("no stream-out layer map was found: without it the layout cannot be written as GDS. The build stops with a routed design (DEF, netlist).")
    if tap:
        notes.append(f"well-tap cells are placed every {s['tap_distance']} µm: set the distance your design rules ask for")
    else:
        notes.append("no well-tap cell was found: if the cells have no taps of their own, the layout will fail the latch-up rules")
    notes.append("Layout checks (DRC, LVS) are not run by ChipPilot on this process: run your foundry's sign-off decks on the result.")
    summary = {"cells": len([n for n in usable if n not in excl]), "flip_flops": len([n for n in flops if n not in excl]), "buffers": len(bufs), "fillers": len(fill), "excluded": len(excl), "routing_layers": len(route),
               "corners": len(lib_by_corner), "supply": supply, "row_height": sh, "gds": bool(s["gds"] and s["map"]), "taps": bool(tap), "wire_rc": s["wire_rc"]}
    return {"ok": not problems, "problems": problems, "notes": notes, "settings": s, "summary": summary}


# ---------------------------------------------------------------- the pad ring: IO cells, bond pad, seal ring

ROLES = ("in", "out", "analog", "vdd", "vss", "iovdd", "iovss")


def plan_pads(found, std, choices=None, bond=None, seal=""):
    """the pad ring of a full chip, worked out from the IO library's files. found: scan() of the IO library's folders;
    std: the settings of the standard cells; bond: scan() of the bond pad's folder (a separate cell); seal: the ready seal ring GDS.
    -> {ok, problems, notes, pads: {...}}. `choices` (from the form) overrides every guess: cells of the roles, pin names, ties, sizes."""
    ch, problems, notes = dict(choices or {}), [], []
    if not found.get("cell_lefs"):
        return {"ok": False, "problems": ["no LEF of the IO cells was found"], "notes": notes, "pads": {}}
    macros, sites, lefs = {}, {}, []
    for p in sorted(found["cell_lefs"], key=lambda p: (len(os.path.basename(p)), p)):
        with open(p, encoding="utf-8", errors="replace") as f:
            r = read_lef(f.read())
        sites.update(r["sites"])
        if set(r["macros"]) - set(macros):          # the same cells in a second form (for another router) are not given twice
            lefs.append(p)
            macros.update(r["macros"])
    found = dict(found, cell_lefs=lefs)
    padm = {n: m for n, m in macros.items() if m["cls"].startswith("PAD") or m["cls"].startswith("ENDCAP")}
    if not padm:
        return {"ok": False, "problems": ["the LEF has no cells of class PAD: these are not IO cells"], "notes": notes, "pads": {}}
    is_corner = lambda n, m: m["cls"].startswith("ENDCAP") or (bool(re.search(r"corner|(^|_)cor(_|$|\d)", n.lower())) and abs(m["w"] - m["h"]) < 0.01)
    corners = sorted(n for n, m in padm.items() if is_corner(n, m))
    fillers = sorted((n for n, m in padm.items() if n not in corners and ("SPACER" in m["cls"] or re.search(r"fill", n.lower()))), key=lambda n: -padm[n]["w"])
    cells = {n: m for n, m in padm.items() if n not in corners and n not in fillers}
    if not cells:
        return {"ok": False, "problems": ["no IO pad cells were found in the LEF (only corners and fillers)"], "notes": notes, "pads": {}}
    sig = lambda n, d=None: [pn for pn, q in cells[n]["pins"].items() if q["use"] in ("SIGNAL", "ANALOG", "CLOCK") and (d is None or q["dir"] == d)]
    pre = len(os.path.commonprefix(sorted(cells))) if len(cells) > 1 else 0      # the library's own prefix says nothing about a cell's job
    low = lambda n: n.lower()[pre:]
    def guess(role):
        c = sorted(cells)
        pick = {
            "in": [n for n in c if "INPUT" in cells[n]["cls"]] or [n for n in c if re.search(r"in(put)?$|padin", low(n))],
            "out": [n for n in c if "OUTPUT" in cells[n]["cls"] and not re.search(r"tri", low(n))] or [n for n in c if "OUTPUT" in cells[n]["cls"]],
            "analog": [n for n in c if re.search(r"ana", low(n))],
            "iovdd": [n for n in c if re.search(r"io_?vdd|vddio|vdd_?io|vddpst|(^|_)dvdd", low(n))],
            "iovss": [n for n in c if re.search(r"io_?vss|vssio|vss_?io|vsspst|(^|_)dvss", low(n))],
            "vdd": [n for n in c if re.search(r"vdd|vcc", low(n)) and not re.search(r"io_?vdd|vddio|vdd_?io|vddpst|(^|_)dvdd|vdda", low(n))],
            "vss": [n for n in c if re.search(r"vss|gnd", low(n)) and not re.search(r"io_?vss|vssio|vss_?io|vsspst|(^|_)dvss|vssa", low(n))],
        }[role]
        if not pick and role in ("in", "out"):          # one cell for both directions
            pick = [n for n in c if "INOUT" in cells[n]["cls"] and not re.search(r"ana|vdd|vss|vcc|gnd", low(n))]
        return pick
    roles, outs = {}, []
    for r in ROLES:
        g = guess(r)
        v = ch.get(r)
        roles[r] = v if v in cells else (g[len(g) // 2] if r == "out" and g else g[0] if g else "")
        if r == "out":
            outs = g if roles[r] in g else [roles[r]]
    for r, what in (("in", "an input pad"), ("out", "an output pad"), ("vdd", "a supply pad for the core"), ("vss", "a ground pad for the core")):
        if not roles[r]:
            problems.append(f"choose the cell that is {what}")
    if problems:
        return {"ok": False, "problems": problems, "notes": notes, "pads": {"cells": sorted(cells), "roles": roles}}
    # pins
    pin = dict(ch.get("pin") or {})
    padp = lambda n: next((x for x in sig(n) if re.fullmatch(r"pad|io|bump", x.lower())), None) or next(iter(sig(n, "INOUT")), "")
    pin.setdefault("pad", padp(roles["in"]) or padp(roles["out"]))
    pin.setdefault("toCore", next((x for x in sig(roles["in"], "OUTPUT")), ""))
    ins = [x for x in sig(roles["out"], "INPUT")]
    pin.setdefault("fromCore", next((x for x in ins if re.fullmatch(r"i|a|c2p|din|data|in", x.lower())), ins[0] if ins else ""))
    if roles["analog"]:
        other = [x for x in sig(roles["analog"]) if x != padp(roles["analog"])]
        pin.setdefault("analog", other[0] if other else "")
        if padp(roles["analog"]) and padp(roles["analog"]) != pin["pad"]:
            pin.setdefault("analogPad", padp(roles["analog"]))
    for k, what in (("pad", "the pin that goes to the bond pad"), ("toCore", "the pin of the input pad that drives the core"), ("fromCore", "the pin of the output pad that the core drives")):
        if not pin.get(k):
            problems.append(f"name {what}")
    # the other input pins are tied to a constant: which one is the designer's call (enable, pull, drive strength)
    ties = {k: dict(v) for k, v in (ch.get("ties") or {}).items() if isinstance(v, dict)}
    for kind, used in (("in", {pin.get("pad"), pin.get("toCore")}), ("out", {pin.get("pad"), pin.get("fromCore")})):
        rest = [x for x in sig(roles[kind], "INPUT") if x not in used]
        ties.setdefault(kind, {x: 0 for x in rest})
        if rest and kind not in (ch.get("ties") or {}):
            notes.append(f"the {'input' if kind == 'in' else 'output'} pad has control pins ({len(rest)}): they are tied to 0. Set each to the level your IO library's documents ask for.")
    opens = {kind: [x for x in sig(roles[kind], "OUTPUT") if x not in (pin.get("toCore") if kind == "in" else None,)] for kind in ("in", "out")}
    opens = {k: v for k, v in opens.items() if v and not (k == "in" and v == [pin.get("toCore")])}
    # supplies: which pin of a pad goes to which net of the ring
    use = {}
    for n in cells:
        for pn, q in cells[n]["pins"].items():
            if q["use"] in ("POWER", "GROUND"):
                use[pn] = q["use"]
    core_names = {std.get("vdd"), std.get("gnd")} | set(std.get("power_pins") or []) | set(std.get("ground_pins") or [])
    def net(pn):
        if pn in core_names or re.fullmatch(r"vdd(core)?|vcc|vss(core)?|gnd|vddc|vssc", pn.lower()):
            return "VDD" if use[pn] == "POWER" else "VSS"
        return "IOVDD" if use[pn] == "POWER" else "IOVSS"
    power = ch.get("power") if isinstance(ch.get("power"), list) and ch.get("power") else [[pn, net(pn)] for pn in sorted(use, key=lambda x: (net(x), x))]
    lacks = {k: [pn for pn, _ in power if pn not in cells[roles[k]]["pins"]] for k in ROLES if roles[k]}
    lacks = {k: v for k, v in lacks.items() if v}
    supplies = [k for k in ("vdd", "vss", "iovdd", "iovss") if roles[k]]
    nets = [x for x in ("IOVDD", "IOVSS", "VDD", "VSS") if any(nn == x for _, nn in power)] or ["VDD", "VSS"]
    w, h = cells[roles["in"]]["w"], cells[roles["in"]]["h"]
    site = cells[roles["in"]]["site"] or next((n for n, q in sites.items() if q["cls"] == "PAD" and abs(q["h"] - h) < 0.01 and q["w"] < w), "")
    cor = (ch.get("corner") if ch.get("corner") in corners else (corners[0] if corners else ""))
    if not cor:
        problems.append("no corner cell was found in the IO library")
    if not site:
        problems.append("the IO cells name no placement site in the LEF")
    csite = (padm.get(cor) or {}).get("site", "")
    fake = {}
    if site and site not in sites:
        fake[site] = [1.0 if w > 5 else 0.1, h]
    if cor and (not csite or csite not in sites):
        csite = csite or "cp_corner_site"
        fake[csite] = [padm[cor]["w"], padm[cor]["h"]]
    # the bond pad: a separate cell
    b = {}
    if bond and bond.get("cell_lefs"):
        bm = {}
        for p in bond["cell_lefs"]:
            with open(p, encoding="utf-8", errors="replace") as f:
                bm.update(read_lef(f.read())["macros"])
        cand = sorted(n for n in bm if n not in padm)
        name = ch.get("bond") if ch.get("bond") in bm else (cand[0] if cand else "")
        if name:
            bw, bh = bm[name]["w"], bm[name]["h"]
            off = ch.get("bond_offset") if isinstance(ch.get("bond_offset"), list) and len(ch["bond_offset"]) == 2 else [round((w - bw) / 2, 3), -bh]
            b = {"name": name, "w": bw, "h": bh, "offset": [float(off[0]), float(off[1])], "lefs": list(bond["cell_lefs"]), "gds": list(bond.get("gds") or [])}
            if not b["gds"]:
                problems.append("the bond pad has a LEF but no GDS")
            if len(cand) > 1:
                notes.append(f"{len(cand)} bond pad cells were found; one is used. Choose another if you need to.")
            notes.append("The bond pad is put in the middle of each IO cell's width, just outside it. Set the offset if your IO library places it differently.")
        else:
            problems.append("no bond pad cell was found in the bond pad's LEF")
    else:
        notes.append("no bond pad cell was given: the IO cells are taken to carry their own bond pad")
    edge = float(ch.get("edge") or (round(b["h"] * 2) if b else 30))
    if seal:
        seal = os.path.abspath(os.path.expanduser(str(seal).strip().strip('"')))
        if not os.path.isfile(seal):
            problems.append("the seal ring GDS was not found on this PC")
        notes.append("The seal ring GDS is placed as it is. It fits one die size only: the chip is made that size.")
    else:
        notes.append("no seal ring GDS was given: the chip is built without a seal ring. Add it before tape-out.")
    libs, _typ, heads = corners_of_pads(found.get("libs") or [], std)
    if not libs:
        notes.append("no timing library of the IO cells matches the corners of the standard cells: the pads are black boxes in timing")
    stubs = {}
    for n in sorted(cells):
        pw = [pn for pn, q in cells[n]["pins"].items() if q["use"] in ("POWER", "GROUND")]
        stubs[n] = [" ".join(sig(n, "INPUT")), " ".join(sig(n, "OUTPUT")), " ".join(x for x in sig(n) if x not in sig(n, "INPUT") and x not in sig(n, "OUTPUT")), " ".join(pw)]
    for n in corners + fillers:
        stubs[n] = ["", "", "", " ".join(pn for pn, q in padm[n]["pins"].items() if q["use"] in ("POWER", "GROUND"))]
    pads = {"cells": sorted(cells), "roles": roles, "outs": outs, "pin": pin, "ties": ties, "open": opens, "power": power, "lacks": lacks, "supplies": supplies, "nets": nets,
            "w": w, "h": h, "corner": cor, "corner_size": (padm.get(cor) or {}).get("w", h), "site": site, "corner_site": csite, "fake_sites": fake, "fillers": fillers,
            "edge": edge, "ring": float(ch.get("ring") or round(max(30.0, 12 * (std.get("site_h") or 3)))), "bond": b, "seal": seal or "", "seal_size": ch.get("seal_size") or None,
            "lefs": list(found["cell_lefs"]), "gds": list(found.get("gds") or []), "libs": libs, "stubs": stubs,
            "core_v": std.get("supply"), "per_set": int(ch.get("per_set") or 20)}
    if not pads["gds"]:
        problems.append("no GDS of the IO cells was found")
    return {"ok": not problems, "problems": problems, "notes": notes, "pads": pads}


def corners_of_pads(libs, std):
    """the IO timing libraries that belong to the corners of the standard cells: ({corner: [path]}, typical, heads)"""
    heads, out = {p: lib_head(p, 300) for p in libs}, {}
    tag = lambda t: "ff" if re.search(r"(^|[_\W])(ff|fast|bc|best|lt|ml)", t) else "ss" if re.search(r"(^|[_\W])(ss|slow|wc|worst)", t) else "tt"
    for c in std.get("lib") or {}:
        m = re.match(r"nom_(tt|ss|ff)_", c)
        want = m.group(1) if m else "tt"
        cand = [p for p in libs if heads[p]["voltage"] is not None and tag((os.path.basename(p) + " " + heads[p]["name"]).lower()) == want]
        if cand:
            v = float(c.rsplit("_", 1)[1].replace("v", "."))
            out[c] = [sorted(cand, key=lambda p: (abs(min(heads[p]["voltage"], 9) - v) if heads[p]["voltage"] <= v * 1.3 else 0.5, len(p), p))[0]]
    return out, std.get("typical"), heads


SEAL_PY = """import argparse, sys
import pya
p = argparse.ArgumentParser()
for a in ("--input", "--output", "--die-width", "--die-height"):
    p.add_argument(a)
a = p.parse_args()
w, h = float(a.die_width), float(a.die_height)
ly = pya.Layout()
ly.read(a.input)
top = ly.top_cell()
s = pya.Layout()
s.read("%(seal)s")
if abs(s.dbu - ly.dbu) > 1e-12:
    sys.exit("the seal ring GDS has another database unit than the layout")
src = s.top_cell()
b = src.dbbox()
print("seal ring %%.2f x %%.2f um for a die of %%.2f x %%.2f um" %% (b.width(), b.height(), w, h))
if abs(b.width() - w) > %(tol)s or abs(b.height() - h) > %(tol)s:
    sys.exit("the seal ring GDS is %%.2f x %%.2f um, the die is %%.2f x %%.2f um: they must be the same size" %% (b.width(), b.height(), w, h))
cell = ly.create_cell("sealring")
cell.copy_tree(src)
top.insert(pya.DCellInstArray(cell.cell_index(), pya.DTrans(pya.DVector(-b.left + (w - b.width()) / 2, -b.bottom + (h - b.height()) / 2))))
ly.write(a.output)
"""


# ---------------------------------------------------------------- writing the process folder

def _mounts(paths):
    """the kit's folders as mount points of the tool container: ({host folder: '/kitN'}, path -> path inside)"""
    dirs = {}
    for p in paths:
        d = os.path.dirname(os.path.abspath(p))
        if d not in dirs:
            dirs[d] = f"/kit{len(dirs)}"
    return dirs, (lambda p: dirs[os.path.dirname(os.path.abspath(p))] + "/" + os.path.basename(p))


def _tcl_list(items):
    return "\"" + " ".join(items) + "\""


def write(data, name, settings, pads=None):
    """writes <data>/chip/pdks/<name>/ (settings only; the kit stays where it is). -> the folder"""
    if not re.fullmatch(NAME, str(name or "")):
        raise ValueError("name the process with letters, digits, - _ . (no spaces), for example my65")
    s = settings
    scl = s["library"]
    root = os.path.join(folder(data), name)
    tech, lib_dir, kl = os.path.join(root, name, "libs.tech", "librelane"), os.path.join(root, name, "libs.tech", "librelane", scl), os.path.join(root, name, "libs.tech", "klayout")
    for d in (lib_dir, kl):
        os.makedirs(d, exist_ok=True)
    files = [s["tech_lef"]] + s["cell_lefs"] + s["gds"] + s["verilog"] + s["netlists"] + [p for ps in s["lib"].values() for p in ps] + ([s["map"]] if s["map"] else [])
    if pads:
        files += pads["lefs"] + pads["gds"] + [p for ps in pads["libs"].values() for p in ps] + (pads["bond"].get("lefs", []) + pads["bond"].get("gds", []) if pads["bond"] else []) + ([pads["seal"]] if pads["seal"] else [])
    mounts, inside = _mounts(files)
    here = "$::env(PDK_ROOT)/$::env(PDK)/libs.tech"
    gds_out = bool(s["gds"] and s["map"])
    L = ["# written by ChipPilot from a foundry cell kit. Settings only: the kit's own files stay where they are.",
         "set ::env(PROCESS) 0", "set ::env(DEF_UNITS_PER_MICRON) 1000",
         f"if {{ ![info exist ::env(STD_CELL_LIBRARY)] }} {{ set ::env(STD_CELL_LIBRARY) {scl} }}",
         'set ::env(PRIMARY_GDSII_STREAMOUT_TOOL) "klayout"',
         f'set ::env(VDD_PIN) "{s["vdd"]}"', f'set ::env(GND_PIN) "{s["gnd"]}"',
         f'set ::env(VDD_PIN_VOLTAGE) "{s["supply"]}"', 'set ::env(GND_PIN_VOLTAGE) "0.00"',
         f'set ::env(SCL_POWER_PINS) {_tcl_list(s["power_pins"])}', f'set ::env(SCL_GROUND_PINS) {_tcl_list(s["ground_pins"])}',
         f'set ::env(TECH_LEF) "{inside(s["tech_lef"])}"', f'set ::env(TECH_LEF_MIN) "{inside(s["tech_lef"])}"', f'set ::env(TECH_LEF_MAX) "{inside(s["tech_lef"])}"',
         f'set ::env(CELL_LEFS) {_tcl_list([inside(p) for p in s["cell_lefs"]])}',
         f'set ::env(CELL_GDS) {_tcl_list([inside(p) for p in s["gds"]] or [here + "/klayout/empty.gds"])}']
    if s["verilog"]:
        L.append(f'set ::env(CELL_VERILOG_MODELS) {_tcl_list([inside(p) for p in s["verilog"]])}')
    if gds_out:
        L += [f'set ::env(KLAYOUT_TECH) "{here}/klayout/tech.lyt"', f'set ::env(KLAYOUT_PROPERTIES) "{here}/klayout/tech.lyp"', f'set ::env(KLAYOUT_DEF_LAYER_MAP) "{inside(s["map"])}"']
    L += [f'set ::env(FP_TAPCELL_DIST) {s["tap_distance"]}',
          f'set ::env(SYNTH_EXCLUDED_CELL_FILE) "{here}/librelane/{scl}/synth_exclude.cells"', f'set ::env(PNR_EXCLUDED_CELL_FILE) "{here}/librelane/{scl}/pnr_exclude.cells"',
          f'set ::env(PDN_RAIL_LAYER) {s["rail_layer"]}', "set ::env(PDN_RAIL_OFFSET) 0",
          f'set ::env(PDN_VERTICAL_LAYER) {s["pdn"]["v"]}', f'set ::env(PDN_HORIZONTAL_LAYER) {s["pdn"]["h"]}']
    p = s["pdn"]
    sn = lambda v: round(max(1, round(v / p["step"])) * p["step"], 4)
    for d, w in (("V", p["vw"]), ("H", p["hw"])):
        L += [f"set ::env(PDN_{d}WIDTH) {w}", f"set ::env(PDN_{d}SPACING) {sn(w * 1.5)}", f"set ::env(PDN_{d}PITCH) {p['pitch']}", f"set ::env(PDN_{d}OFFSET) {sn(p['pitch'] / 4)}",
              f"set ::env(PDN_CORE_RING_{d}WIDTH) {sn(w * 2)}", f"set ::env(PDN_CORE_RING_{d}SPACING) {sn(w * 1.5)}", f"set ::env(PDN_CORE_RING_{d}OFFSET) {sn(w * 2)}"]
    L += [f'set ::env(MACRO_BLOCKAGES_LAYER) {_tcl_list(s["layers"][:max(1, s["layers"].index(s["rt_max"]))])}',
          f'set ::env(FP_IO_HLAYER) "{s["io_h"]}"', f'set ::env(FP_IO_VLAYER) "{s["io_v"]}"',
          f'set ::env(GRT_LAYER_ADJUSTMENTS) "{",".join(["0.00"] * len(s["layers"]))}"',
          f'set ::env(RT_MIN_LAYER) "{s["rt_min"]}"', f'set ::env(RT_MAX_LAYER) "{s["rt_max"]}"']
    with open(os.path.join(tech, "config.tcl"), "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(L) + "\n")
    S = ["set ::env(LIB) [dict create]"]
    for c, ps in s["lib"].items():
        S.append(f'dict set ::env(LIB) {c} {_tcl_list([inside(q) for q in ps])}')
    buf = s["buffer"].split("/")
    S += [f'set ::env(STA_CORNERS) {_tcl_list(list(s["lib"]))}', f'set ::env(DEFAULT_CORNER) "{s["typical"]}"', f'set ::env(TIMING_VIOLATION_CORNERS) "{s["typical"]}"',
          f'set ::env(PLACE_SITE) "{s["site"]}"', f'set ::env(PLACE_SITE_WIDTH) {s["site_w"]}', f'set ::env(PLACE_SITE_HEIGHT) {s["site_h"]}',
          f'set ::env(SYNTH_DRIVING_CELL) "{s["driving"].split("/")[0]}"', f'set ::env(SYNTH_DRIVING_CELL_PIN) "{s["driving"].split("/")[1]}"',
          f'set ::env(OUTPUT_CAP_LOAD) "{s["load_ff"]}"', f'set ::env(SYNTH_MIN_BUF_PORT) "{" ".join(buf)}"',
          f'set ::env(SYNTH_TIEHI_PORT) "{s["tiehi"].replace("/", " ")}"', f'set ::env(SYNTH_TIELO_PORT) "{s["tielo"].replace("/", " ")}"',
          f'set ::env(FILL_CELLS) {_tcl_list(s["fill"])}', f'set ::env(DECAP_CELLS) {_tcl_list(s["decap"] or s["fill"][:1])}',
          "set ::env(GPL_CELL_PADDING) {0}", "set ::env(DPL_CELL_PADDING) {0}", f'set ::env(CELL_PAD_EXCLUDE) {_tcl_list(s["fill"] + s["decap"])}',
          f'set ::env(PDN_RAIL_WIDTH) {s["rail_width"]}', f'set ::env(CTS_ROOT_BUFFER) {s["cts_root"]}', f'set ::env(CTS_CLK_BUFFERS) {_tcl_list(s["cts_buffers"])}',
          "set ::env(MAX_FANOUT_CONSTRAINT) 10", "set ::env(CLOCK_UNCERTAINTY_CONSTRAINT) 0.25", "set ::env(CLOCK_TRANSITION_CONSTRAINT) 0.15",
          "set ::env(TIME_DERATING_CONSTRAINT) 5", "set ::env(IO_DELAY_CONSTRAINT) 20", "set ::env(HEURISTIC_ANTENNA_THRESHOLD) 90"]
    if s["diode"]:
        S.append(f'set ::env(DIODE_CELL) "{s["diode"]}"')
    if s["tap"]:
        S.append(f'set ::env(WELLTAP_CELL) "{s["tap"]}"')
    if s["endcap"]:
        S.append(f'set ::env(ENDCAP_CELL) "{s["endcap"]}"')
    if s["tristate"]:
        S.append(f'set ::env(TRISTATE_CELLS) {_tcl_list(s["tristate"])}')
    if s["latch"]:
        S.append(f'set ::env(SYNTH_LATCH_MAP) "{here}/librelane/{scl}/latch_map.v"')
        t = ""
        for pol, (cell, d, e, q) in sorted(s["latch"].items()):
            t += f"module \\$_DLATCH_{pol}_ (input E, input D, output Q);\n  {cell} _TECHMAP_REPLACE_ (.{d}(D), .{e}(E), .{q}(Q));\nendmodule\n\n"
        with open(os.path.join(lib_dir, "latch_map.v"), "w", encoding="utf-8", newline="\n") as f:
            f.write(t)
    S.append(f'set ::env(FP_TRACKS_INFO) "{here}/librelane/{scl}/tracks.info"')
    with open(os.path.join(lib_dir, "tracks.info"), "w", encoding="utf-8", newline="\n") as f:
        f.write("".join(f"{n} {ax} {o} {p}\n" for n, ax, o, p in s["tracks"]))
    with open(os.path.join(lib_dir, "config.tcl"), "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(S) + "\n")
    for n in ("synth_exclude.cells", "pnr_exclude.cells"):
        with open(os.path.join(lib_dir, n), "w", encoding="utf-8", newline="\n") as f:
            f.write("\n".join(s["excluded"]) + "\n")
    if gds_out:
        with open(os.path.join(kl, "tech.lyt"), "w", encoding="utf-8", newline="\n") as f:
            f.write(LYT % {"name": name})
        with open(os.path.join(kl, "tech.lyp"), "w", encoding="utf-8", newline="\n") as f:
            f.write('<?xml version="1.0" encoding="utf-8"?>\n<layer-properties>\n</layer-properties>\n')
    flow = {"RUN_TAP_ENDCAP_INSERTION": bool(s["tap"] or s["endcap"])}
    # steps of the open flow that need rule decks or extraction files a foundry kit does not have in the open tools' formats
    skip = SKIP + ([] if gds_out else ["KLayout.StreamOut", "KLayout.Render"])
    chip = chip_config(pads, s, inside) if pads and gds_out else None
    meta = {"id": name, "library": scl, "made": time.time(), "mounts": mounts, "flow": flow, "skip": skip, "settings": s, "gds": gds_out, "pads": pads if chip else None, "chip": chip,
            "summary": {"supply": s["supply"], "row_height": s["site_h"], "routing_layers": len(s["layers"]), "corners": len(s["lib"]), "fillers": len(s["fill"]),
                        "taps": bool(s["tap"]), "wire_rc": s["wire_rc"], "gds": gds_out, "excluded": len(s["excluded"]), "chip": bool(chip),
                        "seal": bool(chip and pads["seal"]), "bond": bool(chip and pads["bond"])}}
    with open(os.path.join(root, "import.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=1)
    return root


SKIP = ["OpenROAD.RCX", "OpenROAD.STAPostPNR", "OpenROAD.IRDropReport", "Magic.StreamOut", "Magic.WriteLEF", "KLayout.XOR", "Checker.XOR", "Magic.DRC", "KLayout.DRC",
        "Checker.MagicDRC", "Checker.KLayoutDRC", "Magic.SpiceExtraction", "Checker.IllegalOverlap", "Netgen.LVS", "Checker.LVS", "Checker.SetupViolations",
        "Checker.HoldViolations", "Odb.CheckDesignAntennaProperties", "Checker.MaxSlewViolations", "Checker.MaxCapViolations", "Misc.ReportManufacturability"]

CHIP_SKIP = ["KLayout.Antenna", "Checker.KLayoutAntenna", "KLayout.Filler", "KLayout.Density", "Checker.KLayoutDensity", "KLayout.Render"]


def chip_config(pads, s, inside):
    """what a full-chip build needs to know about the pad ring of an imported process (the counterpart of the built-in table in chiptools)"""
    b = pads["bond"]
    cfg = {"PAD_LEFS": [inside(p) for p in pads["lefs"]], "PAD_GDS": [inside(p) for p in pads["gds"]], "PAD_VERILOG_MODELS": ["dir::ip/pads.v"],
           "PAD_SITE_NAME": pads["site"], "PAD_CORNER_SITE_NAME": pads["corner_site"], "PAD_CORNER": [pads["corner"]], "PAD_FILLERS": pads["fillers"], "PAD_EDGE_SPACING": pads["edge"]}
    if pads["libs"]:
        cfg["PAD_LIBS"] = {c: [inside(p) for p in ps] for c, ps in pads["libs"].items()}
    if pads["fake_sites"]:
        cfg["PAD_FAKE_SITES"] = pads["fake_sites"]
    if b:
        cfg.update({"PAD_BONDPAD_NAME": b["name"], "PAD_BONDPAD_WIDTH": b["w"], "PAD_BONDPAD_HEIGHT": b["h"], "PAD_BONDPAD_OFFSETS": {n: b["offset"] for n in pads["cells"]},
                    "EXTRA_LEFS": [inside(p) for p in b["lefs"]], "EXTRA_GDS": [inside(p) for p in b["gds"]], "IGNORE_DISCONNECTED_MODULES": [b["name"]]})
    ring = round(min(15.0, max(s["pdn"]["vw"], s["pdn"]["hw"]) * 3) / s["pdn"]["step"]) * s["pdn"]["step"]
    cfg.update({"PDN_CORE_RING_VWIDTH": ring, "PDN_CORE_RING_HWIDTH": ring, "PDN_CORE_RING_VSPACING": round(ring / 3 / s["pdn"]["step"]) * s["pdn"]["step"], "PDN_CORE_RING_HSPACING": round(ring / 3 / s["pdn"]["step"]) * s["pdn"]["step"]})
    out = {"bond": "", "config": cfg, "stubs": {k: tuple(v) for k, v in pads["stubs"].items()}, "skip": CHIP_SKIP + ([] if pads["seal"] else ["KLayout.SealRing"]),
           "open": sorted({pads["roles"][k] for k in ("in", "out") if (pads["open"] or {}).get(k)})}
    if pads["seal"]:
        out["seal"] = SEAL_PY % {"seal": inside(pads["seal"]), "tol": "0.01"}
        cfg["KLAYOUT_SEALRING_SCRIPT"] = "dir::ip/sealring.py"
    return out


LYT = """<?xml version="1.0" encoding="utf-8"?>
<technology>
 <name>%(name)s</name>
 <description>%(name)s (made by ChipPilot)</description>
 <dbu>0.001</dbu>
 <reader-options>
  <lefdef>
   <read-all-layers>false</read-all-layers>
   <dbu>0.001</dbu>
   <produce-net-names>true</produce-net-names>
   <produce-cell-outlines>false</produce-cell-outlines>
   <produce-placement-blockages>false</produce-placement-blockages>
   <produce-regions>false</produce-regions>
   <produce-via-geometry>true</produce-via-geometry>
   <produce-pins>true</produce-pins>
   <produce-lef-pins>true</produce-lef-pins>
   <produce-obstructions>false</produce-obstructions>
   <produce-blockages>false</produce-blockages>
   <produce-labels>true</produce-labels>
   <produce-lef-labels>true</produce-lef-labels>
   <produce-routing>true</produce-routing>
   <produce-special-routing>true</produce-special-routing>
   <separate-groups>false</separate-groups>
   <map-file/>
   <macro-resolution-mode>1</macro-resolution-mode>
  </lefdef>
 </reader-options>
 <writer-options>
  <gds2>
   <write-timestamps>false</write-timestamps>
   <max-cellname-length>32000</max-cellname-length>
  </gds2>
 </writer-options>
</technology>
"""


def load(data):
    """the imported processes: {name: import.json}; one whose kit has moved carries `missing`: [folders]"""
    out, d = {}, folder(data)
    for n in sorted(os.listdir(d)) if os.path.isdir(d) else []:
        try:
            with open(os.path.join(d, n, "import.json"), encoding="utf-8") as f:
                m = json.load(f)
        except (OSError, ValueError):
            continue
        m["root"] = os.path.join(d, n)
        m["missing"] = [h for h in m.get("mounts") or {} if not os.path.isdir(h)]
        out[n] = m
    return out


def public(m):
    """what the page's process list and the assistant are told: numbers only, no cell names, no paths"""
    return {"id": m["id"], "made": m.get("made"), "ready": not m.get("missing"), "missing": len(m.get("missing") or []), **(m.get("summary") or {})}


def remove(data, name):
    """forgets an imported process (the settings folder only; the kit is not touched)"""
    import shutil
    root = os.path.join(folder(data), name)
    if not re.fullmatch(NAME, str(name or "")) or not os.path.isfile(os.path.join(root, "import.json")):
        raise ValueError("there is no imported process with that name")
    shutil.rmtree(root)
    return True


# ---------------------------------------------------------------- the analog side: device models

def read_models(path):
    """looks into a model library for the simulator (HSPICE style, which ngspice reads): {sections: [corner names], devices: [{name, type, prefix}], spectre}.
    Read on this PC for the page that sets the process up; none of it leaves the PC."""
    path = os.path.abspath(os.path.expanduser(str(path).strip().strip('"')))
    if not os.path.isfile(path):
        raise ValueError(f"not found on this PC: {path}")
    sections, devices, seen, spectre, files, n = [], [], set(), False, [path], 0
    while files and n < 60:
        p = files.pop(0)
        n += 1
        try:
            f = open(p, encoding="utf-8", errors="replace")
        except OSError:
            continue
        with f:
            for i, l in enumerate(f):
                if i > 400000:
                    break
                low = l.strip().lower()
                if not low or low[0] == "*":
                    continue
                if low.startswith(("simulator lang=spectre", "section ", "inline subckt")):
                    spectre = True
                m = re.match(r"\.lib\s+['\"]?(\S+?)['\"]?(?:\s+(\S+))?\s*$", l.strip(), re.I)
                if m and not m.group(2):
                    if m.group(1) not in sections and p == path:
                        sections.append(m.group(1))
                    continue
                if m and m.group(2) or re.match(r"\.inc(lude)?\s", low):
                    q = re.sub(r"^\.(lib|inc|include)\s+", "", l.strip(), flags=re.I).split()[0].strip("'\"")
                    q = q if os.path.isabs(q) else os.path.join(os.path.dirname(p), q)
                    if os.path.isfile(q) and q not in files and q != p and len(files) < 60:
                        files.append(q)
                    continue
                m = re.match(r"\.subckt\s+(\S+)\s+(.*)", l.strip(), re.I)
                if m and m.group(1).lower() not in seen:
                    pins = [x for x in m.group(2).split() if "=" not in x]
                    name = m.group(1).lower()
                    t = ("pmos" if re.search(r"^p|pch|pmos|pfet", name) else "nmos") if len(pins) == 4 and re.search(r"ch|mos|fet", name) else \
                        "res" if re.search(r"^r|res|rp|rn", name) and len(pins) in (2, 3) else "cap" if re.search(r"cap|mim|mom|^c", name) and len(pins) in (2, 3) else \
                        "diode" if re.search(r"dio|^d", name) and len(pins) == 2 else "other"
                    seen.add(name)
                    devices.append({"name": name, "type": t, "prefix": "X", "pins": len(pins)})
                    continue
                m = re.match(r"\.model\s+(\S+)\s+(\w+)", l.strip(), re.I)
                if m and m.group(1).lower().split(".")[0] not in seen:
                    name, kind = m.group(1).lower().split(".")[0], m.group(2).lower()
                    t = {"nmos": "nmos", "pmos": "pmos", "d": "diode", "r": "res", "c": "cap"}.get(kind)
                    if t:
                        seen.add(name)
                        devices.append({"name": name, "type": t, "prefix": {"nmos": "M", "pmos": "M", "diode": "D", "res": "R", "cap": "C"}[t], "pins": 4 if t in ("nmos", "pmos") else 2})
    return {"file": path, "sections": sections[:60], "devices": devices[:400], "spectre": spectre and not devices, "files_read": n}


def analog_profile(data, b):
    """writes a private process profile for the analog side from what the page collected:
    {name, title, supply, models (file), corners: {tt: section, …}, devices: [{name, type, prefix}], checks: {how, distro, drc, lvs}}"""
    import chipprocess as cproc
    name = str(b.get("name") or "").strip()
    if not re.fullmatch(NAME, name):
        raise ValueError("name the process with letters, digits, - _ . (no spaces)")
    models = os.path.abspath(os.path.expanduser(str(b.get("models") or "").strip().strip('"')))
    if not os.path.isfile(models):
        raise ValueError("give the model library file of the process (the one your simulator includes)")
    corners = {str(k): {"mos": str(v)} for k, v in (b.get("corners") or {}).items() if re.fullmatch(r"\w{1,12}", str(k)) and re.fullmatch(r"[\w.+-]{1,40}", str(v))}
    devs = {}
    mos = {"w": "w", "l": "l", "fingers": "nf", "mult": "m"}
    for d in b.get("devices") or []:
        n, t = str(d.get("name") or "").lower(), d.get("type")
        if not re.fullmatch(r"[a-z_][\w.]*", n) or t not in cproc.TYPES:
            continue
        px = str(d.get("prefix") or "X").upper()
        if t in ("nmos", "pmos"):
            devs[n] = {"type": t, "prefix": px, "pins": ["d", "g", "s", "b"], "params": dict(mos), "use": ("thick-oxide " if d.get("thick") else "") + ("NMOS" if t == "nmos" else "PMOS"),
                       "lvs": "M{name} {d} {g} {s} {b} {model} w={w}u l={l}u nf={fingers} m={mult}"}
            if d.get("thick"):
                devs[n]["thick"] = True
            for k in ("lmin", "wmin"):
                if d.get(k):
                    devs[n][k] = float(d[k])
        else:
            devs[n] = {"type": t, "prefix": px, "pins": ["p", "n"] if int(d.get("pins") or 2) == 2 else ["p", "n", "b"], "params": {}, "use": t}
    p = {"id": name, "name": str(b.get("title") or name)[:60], "note": "Made by Add a process. This file stays on this PC.", "supply": float(b.get("supply") or 1.2),
         "sim": {"models_dir": os.path.dirname(models), "lib": [f".lib /models/{os.path.basename(models)} {{mos}}"] if corners else [f".include /models/{os.path.basename(models)}"],
                 "corners": corners or {"tt": {}}, "init": ["set ngbehavior=hs"], "options": ".options gmin=1e-15 abstol=1e-14 reltol=1e-4"},
         "devices": devs, "layout": {"generator": ""}}
    c = b.get("checks") if isinstance(b.get("checks"), dict) else {}
    if c.get("drc") or c.get("lvs"):
        p["checks"] = {"run": {"how": str(c.get("how") or "wsl"), "distro": str(c.get("distro") or "Ubuntu")}}
        for k in ("drc", "lvs"):
            if c.get(k):
                p["checks"][k] = {"tool": "calibre", "rules": str(c[k]), "command": f"calibre -{k} -hier {{header}}"}
    bad = cproc.problems(p)
    if bad:
        raise ValueError("the analog setup is not complete: " + "; ".join(bad[:4]))
    d = cproc.folder(data)
    os.makedirs(d, exist_ok=True)
    path = os.path.join(d, name + ".json")
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        json.dump(p, f, indent=1)
    return {"ok": True, "id": name, "devices": len(devs), "corners": len(p["sim"]["corners"]), "file": path}


def page_pads(m):
    """the pad ring of an imported process in the form the page's chip generator uses (for the page on this PC only)"""
    p = m.get("pads")
    if not p:
        return None
    r = p["roles"]
    out = {"lib": m["library"], "w": p["w"], "h": p["h"], "corner": p["corner_size"], "edge": p["edge"], "ring": p["ring"], "bond": (p["bond"] or {}).get("name", ""),
           "in": r["in"], "out": r["out"], "drives": [1], "drive": 1, "vdd": r["vdd"], "vss": r["vss"], "analog": r.get("analog") or "",
           "pin": p["pin"], "ties": p["ties"], "open": p["open"], "nets": p["nets"], "power": p["power"], "lacks": p["lacks"], "supplies": p["supplies"], "perSet": p["per_set"],
           "core": f"{p.get('core_v') or ''} V", "io": "their own supply", "bondOnCell": not p["bond"], "minDie": 0, "noDirect": not r.get("analog")}
    for k in ("iovdd", "iovss"):
        if r.get(k):
            out[k] = r[k]
    if p.get("seal_size"):
        out["fixedDie"] = p["seal_size"]
    return out
