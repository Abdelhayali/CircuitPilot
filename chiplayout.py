"""The scripts ChipPilot runs inside KLayout (in the chip tools' Linux) to draw an analog block and to picture it."""

GEN = r'''# Analog block layout for IHP SG13G2, run inside KLayout (batch):  klayout -zz -r gen.py -rd spec=spec.json -rd out=block.gds -rd info=info.json
# Devices come from the PDK's own generators (PCells). They are placed in rows; every terminal gets a vertical Metal3
# stub to the channel above its row, where every net has its own horizontal Metal4 track; nets that appear in several
# rows (and all pins) get a vertical Metal3 track in the spine at the left. No two nets ever share a track, so the
# wiring is correct by construction; DRC and LVS then check it.
import json
import math
import pya

spec = json.load(open(spec))            # noqa: F821  (set with -rd)
G = 0.005
snap = lambda v: round(round(v / G) * G, 3)
ly = pya.Layout()
ly.dbu = 0.001
LAYERS = {"Activ": (1, 0), "GatPoly": (5, 0), "Cont": (6, 0), "nSD": (7, 0), "Metal1": (8, 0), "pSD": (14, 0), "Via1": (19, 0), "Metal2": (10, 0),
          "Via2": (29, 0), "Metal3": (30, 0), "Via3": (49, 0), "Metal4": (50, 0), "Via4": (66, 0), "Metal5": (67, 0), "TopVia1": (125, 0),
          "TopMetal1": (126, 0), "NWell": (31, 0), "ThickGateOx": (44, 0), "Metal3.pin": (30, 2), "Metal3.text": (30, 25), "prBoundary": (189, 0),
          "Metal1.pin": (8, 2), "MIM": (36, 0)}
L = {k: ly.layer(*v) for k, v in LAYERS.items()}
top = ly.create_cell(spec["top"])


def box(layer, x0, y0, x1, y1):
    top.shapes(L[layer]).insert(pya.DBox(snap(min(x0, x1)), snap(min(y0, y1)), snap(max(x0, x1)), snap(max(y0, y1))))


PW, PH = 0.38, 0.42            # a via landing pad: under the "wide metal" width, over the minimum area
METALS = ["Metal1", "Metal2", "Metal3", "Metal4", "Metal5"]
CUTS = ["Via1", "Via2", "Via3", "Via4"]


def stack(x, y, lo, hi):
    """vias and pads from metal lo to metal hi (names), centred on x, y"""
    a, b = METALS.index(lo), METALS.index(hi)
    for i in range(a, b + 1):
        box(METALS[i], x - PW / 2, y - PH / 2, x + PW / 2, y + PH / 2)
        if i < b:
            box(CUTS[i], x - 0.095, y - 0.095, x + 0.095, y + 0.095)


def shapes_of(cell, name):
    """boxes (x0, y0, x1, y1) in um of a layer of a cell, all levels"""
    out, it = [], cell.begin_shapes_rec(ly.layer(*LAYERS[name]))
    while not it.at_end():
        s = it.shape()
        if not s.is_text():
            b = s.dbbox().transformed(pya.DCplxTrans(it.trans()))
            q = (round(b.left, 3), round(b.bottom, 3), round(b.right, 3), round(b.top, 3))
            if q not in out:            # some generators draw a shape twice
                out.append(q)
        it.next()
    return out


def place(cell, x, y):
    top.insert(pya.DCellInstArray(cell.cell_index(), pya.DTrans(pya.DVector(snap(x), snap(y)))))


# ---------- device builders: each returns {"w", "h", "draw": f(x, y) -> [(terminal, net, ax, ay, layer)]} ----------
# a terminal's access point is a spot (ax, ay) on `layer` where a stack up to Metal3 may land
MOS = {"sg13_lv_nmos": ("nmos", "n", 0), "sg13_lv_pmos": ("pmos", "p", 0), "sg13_hv_nmos": ("nmosHV", "n", 1), "sg13_hv_pmos": ("pmosHV", "p", 1)}


def mos(d):
    pc, kind, hv = MOS[d["kind"]]
    cell = ly.create_cell(pc, "SG13_dev", {"w": d["w"], "l": d["l"], "ng": int(d["ng"])})
    strips = sorted(shapes_of(cell, "Metal1"), key=lambda b: b[0])
    gates = sorted(shapes_of(cell, "GatPoly"), key=lambda b: b[0])
    act = max(shapes_of(cell, "Activ"), key=lambda b: (b[2] - b[0]) * (b[3] - b[1]))
    W, wf = act[2], act[3]
    src, drn = strips[0::2], strips[1::2]
    two = wf > 12                       # a second tap above a tall device (latch-up distance)
    left, right, bot = 1.3, 1.9, 2.4
    h_top = wf + (2.7 if two else 1.6)
    nets = d["nets"]

    def draw(x, y):
        ox, oy = x + left, y + bot      # the PCell's origin
        place(cell, ox, oy)
        T = []
        # sources: strips down to a bar; drains: strips up to a bar (bars as high as a via pad, and covering it)
        sx = ox + (src[0][0] + src[0][2]) / 2
        far = d["l"] * 1e6 < 0.9 and len(drn) > 1
        dx = ox + ((drn[-1][0] + drn[-1][2]) / 2 if far else (drn[0][0] + drn[0][2]) / 2)
        sy, dy = oy - 0.925, oy + wf + 1.075
        for b in src:
            box("Metal1", ox + b[0], sy - PH / 2, ox + b[2], oy + 0.1)
        box("Metal1", min(ox + src[0][0], sx - PW / 2), sy - PH / 2, max(ox + src[-1][2], sx + PW / 2), sy + PH / 2)
        for b in drn:
            box("Metal1", ox + b[0], oy + wf - 0.1, ox + b[2], dy + PH / 2)
        box("Metal1", min(ox + drn[0][0], dx - PW / 2), dy - PH / 2, max(ox + drn[-1][2], dx + PW / 2), dy + PH / 2)
        T.append(("s", nets["s"], sx, sy, "Metal1"))
        T.append(("d", nets["d"], dx, dy, "Metal1"))
        # gate: one poly bar over the finger ends, a contact at its left end
        box("GatPoly", ox - 0.95, oy + wf + 0.15, ox + gates[-1][2], oy + wf + 0.6)
        gx, gy = ox - 0.65, oy + wf + 0.375
        box("Cont", gx - 0.08, gy - 0.08, gx + 0.08, gy + 0.08)
        box("Metal1", gx - PW / 2, gy - PH / 2, gx + PW / 2, gy + PH / 2)
        T.append(("g", nets["g"], gx, gy, "Metal1"))
        # body taps: a bar below (and above a tall device), n+ in the well for PMOS, p+ in the substrate for NMOS
        tx0, tx1 = ox - 0.3, ox + W + 1.5
        bars = [(oy - 2.0, oy - 1.6)] + ([(oy + wf + 1.9, oy + wf + 2.3)] if two else [])
        for (y0, y1) in bars:
            box("Activ", tx0, y0, tx1, y1)
            box("Metal1", tx0, y0 - 0.01, tx1, y1 + 0.01)
            n = int((tx1 - tx0 - 0.5) / 0.5)
            for k in range(n + 1):
                cx = tx0 + 0.2 + k * 0.5
                box("Cont", cx - 0.08, (y0 + y1) / 2 - 0.08, cx + 0.08, (y0 + y1) / 2 + 0.08)
            if kind == "n":
                box("pSD", tx0 - 0.1, y0 - 0.1, tx1 + 0.1, y1 + 0.1)
        if two:
            box("Metal1", tx1 - 0.4, bars[0][0], tx1, bars[1][1])
        if kind == "p":
            box("NWell", ox - 1.25, oy - 2.35, ox + W + 1.85, oy + wf + (2.65 if two else 1.0))
            if hv:
                box("ThickGateOx", ox - 1.25, oy - 1.0, ox + W + 0.62, oy + wf + 1.0)
        T.append(("b", nets["b"], tx1 - 1.0, oy - 1.8, "Metal1"))
        return T
    return {"w": left + W + right, "h": bot + h_top, "draw": draw}


def cap(d):
    """m equal MIM capacitors in parallel: a grid of PCells, bottom plates joined in Metal5, top plates in TopMetal1"""
    m = max(1, int(round(d.get("m", 1))))
    cell = ly.create_cell("cmim", "SG13_dev", {"w": d["w"], "l": d["l"]})
    bb = cell.dbbox()
    cw, ch = bb.width(), bb.height()
    tm = max(shapes_of(cell, "TopMetal1"), key=lambda b: (b[2] - b[0]) * (b[3] - b[1]))
    px, py = cw + 0.8, ch + 0.8
    cols = max(1, min(m, int(round(math.sqrt(m * py / px)))))
    rows = -(-m // cols)
    left = 5.2
    nets = d["nets"]

    def draw(x, y):
        ox, oy = x + left - bb.left, y + 0.4 - bb.bottom
        k = 0
        for r in range(rows):
            for c in range(cols):
                if k >= m:
                    break
                cx, cy = ox + c * px, oy + r * py
                place(cell, cx, cy)
                if c:           # join to the left neighbour
                    box("Metal5", cx + bb.left - 0.9, cy + ch / 2 - 1.5 + bb.bottom, cx + bb.left + 0.1, cy + ch / 2 + 1.5 + bb.bottom)
                    box("TopMetal1", cx - px + tm[2] - 0.1, cy + (tm[1] + tm[3]) / 2 - 1.0, cx + tm[0] + 0.1, cy + (tm[1] + tm[3]) / 2 + 1.0)
                elif r:         # first of a row: join to the one below
                    box("Metal5", cx + cw / 2 - 1.5 + bb.left, cy + bb.bottom - 0.9, cx + cw / 2 + 1.5 + bb.left, cy + bb.bottom + 0.1)
                    box("TopMetal1", cx + (tm[0] + tm[2]) / 2 - 1.0, cy - py + tm[3] - 0.1, cx + (tm[0] + tm[2]) / 2 + 1.0, cy + tm[1] + 0.1)
                k += 1
        # bottom plate: a Metal5 tab to the left of the first capacitor
        x0, y0 = ox + bb.left, oy + bb.bottom
        bx, by = x0 - 1.0, y0 + 1.0
        box("Metal5", bx - 0.4, by - 0.4, x0 + 0.1, by + 0.4)
        stack(bx, by, "Metal3", "Metal5")
        # top plate: TopMetal1 out to the left, down through TopVia1 to a Metal5 island
        ty = oy + tm[3] - 1.0 if ch > 4.4 else oy + (tm[1] + tm[3]) / 2
        ix = x0 - 3.2
        box("TopMetal1", ix - 0.82, ty - 0.82, ox + tm[0] + 0.1, ty + 0.82)
        box("TopVia1", ix - 0.21, ty - 0.21, ix + 0.21, ty + 0.21)
        box("Metal5", ix - 0.5, ty - 0.5, ix + 1.3, ty + 0.5)
        stack(ix + 0.9, ty, "Metal3", "Metal5")
        return [("plus", nets["plus"], ix + 0.9, ty, "Metal3"), ("minus", nets["minus"], bx, by, "Metal3")]
    return {"w": left + cols * px, "h": max(rows * py + 0.4, 4.6), "draw": draw}


def res(d):
    """a poly resistor: b + 1 straight strips in series (a bent one is measured differently by the LVS deck), joined in Metal1"""
    n = int(d.get("b", 0)) + 1
    cell = ly.create_cell(d["kind"], "SG13_dev", {"w": d["w"], "l": d["l"], "b": 0})
    bb = cell.dbbox()
    lo, hi = sorted(shapes_of(cell, "Metal1.pin") or shapes_of(cell, "Metal1"), key=lambda b: (b[1], b[0]))[:2]
    pitch = bb.width() + 0.7
    left = 2.2
    nets = d["nets"]

    def draw(x, y):
        ox, oy = x + left - bb.left, y + 1.0 - bb.bottom
        for k in range(n):
            place(cell, ox + k * pitch, oy)
            if k:                   # strip k-1 to strip k: at the top after an even strip, at the bottom after an odd one
                e = hi if k % 2 else lo
                box("Metal1", ox + (k - 1) * pitch + e[0], oy + e[1], ox + k * pitch + e[2], oy + e[3])
        ends = [(ox + (lo[0] + lo[2]) / 2, oy + (lo[1] + lo[3]) / 2)]
        e = lo if n % 2 == 0 else hi
        ends.append((ox + (n - 1) * pitch + (e[0] + e[2]) / 2, oy + (e[1] + e[3]) / 2))
        T = []
        for name, (cx, cy) in zip(("a", "b"), ends):
            ax = cx
            if name == "b" and abs(ends[1][0] - ends[0][0]) < 0.9:       # one strip: bring the upper end out to the left
                ax = cx - 1.2
                box("Metal1", ax - PW / 2, cy - 0.13, cx, cy + 0.13)
            box("Metal1", ax - PW / 2, cy - PH / 2, ax + PW / 2, cy + PH / 2)
            T.append((name, nets[name], ax, cy, "Metal1"))
        return T
    return {"w": left + n * pitch + 0.8, "h": bb.height() + 2.0, "draw": draw}


def tap(d):
    """a substrate contact on its own (for the bulk of resistors)"""
    def draw(x, y):
        box("Activ", x + 0.3, y + 0.3, x + 2.3, y + 0.7)
        box("pSD", x + 0.2, y + 0.2, x + 2.4, y + 0.8)
        box("Metal1", x + 0.3, y + 0.29, x + 2.3, y + 0.71)
        for k in range(4):
            box("Cont", x + 0.42 + k * 0.5, y + 0.42, x + 0.58 + k * 0.5, y + 0.58)
        return [("b", d["nets"]["b"], x + 1.3, y + 0.5, "Metal1")]
    return {"w": 2.6, "h": 1.0, "draw": draw}


items = []
for d in spec["devices"]:
    k = d["kind"]
    one = mos if k in MOS else cap if k == "cap_cmim" else res if k in ("rhigh", "rppd", "rsil") else tap if k == "tap" else None
    if one is None:
        raise RuntimeError("no layout for device type " + k)
    n = max(1, int(round(d.get("m", 1)))) if k in MOS else 1
    for i in range(n):
        it = one(d)
        it["name"] = d["name"] + ("_%d" % i if n > 1 else "")
        it["base"] = d["name"].lower()
        items.append(it)

# ---------- rows: tall things together, rows about as wide as the block is high ----------
GAP = max(3.0, float(spec.get("gap") or 3.0))
area = sum((i["w"] + GAP) * (i["h"] + 14) for i in items)
target = max(max(i["w"] for i in items) + 1, math.sqrt(area) * 1.25)
rows, cur, curw = [], [], 0
by_name = {}
for it in items:
    by_name.setdefault(it["base"], []).append(it)
fixed = set()
for names in spec.get("rows") or []:           # rows given by the caller: device names, left to right, bottom row first
    row = []
    for n in names:
        if n.lower() not in by_name:
            raise RuntimeError("the floor plan names a device that is not in the netlist: " + n)
        if n.lower() not in fixed:
            row += by_name[n.lower()]
            fixed.add(n.lower())
    if row:
        rows.append(row)
for it in sorted((i for i in items if i["base"] not in fixed), key=lambda i: -i["h"]):
    if cur and curw + it["w"] > target:
        rows.append(cur)
        cur, curw = [], 0
    cur.append(it)
    curw += it["w"] + GAP
if cur:
    rows.append(cur)

PITCH, TW = 0.84, 0.3          # track pitch and wire width in the channels and the spine
pins = [p for p in spec["pins"]]
where, y = [], 0.0
row_info = []
for r, row in enumerate(rows):
    x, terms = 0.0, []
    for it in row:
        terms += [(t, it["name"]) for t in it["draw"](x, y)]
        where.append([it["name"], snap(x), snap(y), snap(x + it["w"]), snap(y + it["h"])])
        x += it["w"] + GAP
    h = max(it["h"] for it in row)
    nets = sorted({t[0][1] for t in terms})
    ch0 = y + h + 1.5           # first track of the channel above this row
    row_info.append({"terms": terms, "nets": nets, "ch0": ch0, "width": x})
    y = ch0 + len(nets) * PITCH + 1.5
total_h = y
width = max(r["width"] for r in row_info)

# nets that need the spine: in more than one row, or a pin
count = {}
for r in row_info:
    for n in r["nets"]:
        count[n] = count.get(n, 0) + 1
spine = [n for n in sorted(count) if count[n] > 1 or n in pins]
for p in pins:
    if p not in count:
        raise RuntimeError("pin %s is not connected to any device" % p)
sx = {n: -3.0 - i * PITCH for i, n in enumerate(spine)}
left_edge = -3.0 - len(spine) * PITCH - 1.5

for r in row_info:
    ty = {n: r["ch0"] + i * PITCH for i, n in enumerate(r["nets"])}
    xs = {}
    used = []
    for (name, net, ax, ay, layer), dev in sorted(r["terms"], key=lambda t: t[0][2]):
        # stubs need their own column: move right in small steps when a neighbour is too close
        px = snap(ax)
        while any(abs(px - u) < 0.62 for u in used):
            px = snap(px + 0.1)
        used.append(px)
        if abs(px - ax) > 0.001:    # a short Metal2 jog from the access point to the stub
            stack(ax, ay, layer, "Metal2")
            box("Metal2", min(ax, px) - PW / 2, ay - 0.15, max(ax, px) + PW / 2, ay + 0.15)
            stack(px, ay, "Metal2", "Metal3")
        else:
            stack(px, ay, layer, "Metal3")
        box("Metal3", px - TW / 2, ay, px + TW / 2, ty[net] + PH / 2)
        stack(px, ty[net], "Metal3", "Metal4")
        xs.setdefault(net, []).append(px)
    for net, lst in xs.items():
        x0 = min(lst) - PW / 2
        if net in sx:
            x0 = sx[net] - PW / 2
            stack(sx[net], ty[net], "Metal3", "Metal4")
        x1 = max(max(lst) + PW / 2, x0 + 0.8)
        box("Metal4", x0, ty[net] - TW / 2, x1, ty[net] + TW / 2)
    r["ty"] = ty

pin_info = {}
bottom = -4.0
for n in spine:
    ys = [r["ty"][n] for r in row_info if n in r["ty"]]
    y0 = bottom if n in pins else min(ys) - PH / 2
    box("Metal3", sx[n] - TW / 2, y0, sx[n] + TW / 2, max(max(ys) + PH / 2, y0 + 0.8))
    if n in pins:
        box("Metal3.pin", sx[n] - TW / 2, bottom, sx[n] + TW / 2, bottom + 1.0)
        top.shapes(L["Metal3.text"]).insert(pya.DText(n, pya.DTrans(pya.DVector(snap(sx[n]), snap(bottom + 0.5)))))
        pin_info[n] = [snap(sx[n] - TW / 2), snap(bottom), snap(sx[n] + TW / 2), snap(bottom + 1.0)]

bx0, by0, bx1, by1 = snap(left_edge), snap(bottom), snap(width + 1.0), snap(total_h)
box("prBoundary", bx0, by0, bx1, by1)
top.transform(pya.DTrans(pya.DVector(-bx0, -by0)))
ox0, oy0 = bx0, by0
pin_info = {k: [snap(v[0] - bx0), snap(v[1] - by0), snap(v[2] - bx0), snap(v[3] - by0)] for k, v in pin_info.items()}
bx1, by1, bx0, by0 = snap(bx1 - bx0), snap(by1 - by0), 0.0, 0.0
ly.write(out)                           # noqa: F821
json.dump({"top": spec["top"], "box": [bx0, by0, bx1, by1], "pins": pin_info, "layer": "Metal3", "rows": len(rows),
           "devices": len(items), "nets": len(count), "where": [[w[0], snap(w[1] - ox0), snap(w[2] - oy0), snap(w[3] - ox0), snap(w[4] - oy0)] for w in where],
           "row_names": [list(dict.fromkeys(it["base"] for it in row)) for row in rows]}, open(info, "w"))   # noqa: F821
print("layout written: %.1f x %.1f um, %d devices in %d rows, %d nets" % (bx1 - bx0, by1 - by0, len(items), len(rows), len(count)))
'''

RENDER = r'''import pya
lv = pya.LayoutView()
lv.load_layout(gds, True)        # noqa: F821
lv.load_layer_props("/pdk/ihp-sg13g2/libs.tech/klayout/tech/sg13g2.lyp")
lv.max_hier()
lv.set_config("background-color", "#ffffff")
lv.set_config("grid-visible", "false")
lv.set_config("text-visible", "false")
lv.zoom_fit()
lv.save_image(png, int(w), int(h))    # noqa: F821
'''
