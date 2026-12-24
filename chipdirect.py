"""Wide wires between "direct" bond pads and the analog blocks of a full chip (runs inside OpenROAD, right after the power grid).

The pad side of an IO cell is a special net: the router leaves it alone, so without this step a supply or driver pin of an
analog block would stay open. The wires run on Metal3 and Metal4, twice as wide as the block's pin (at least 2 um, up to 10 um),
around the blocks, the pads, the via stacks of the power grid and each other; where the wide wire has no room, a narrower one
is tried. The placement and the router then keep away from them.

The power grid has straps on the top metals with a via stack down to every cell row. Between two straps Metal3 and Metal4 are
free; a wire crosses a strap only where there are no rows (between the pads and the core, or next to a block).

As a LibreLane plugin the same file adds the steps CircuitPilot.DirectWires and CircuitPilot.GlobalPlacement.
"""
import heapq
import json
import os
import sys

LOW, HIGH, VIA = "Metal3", "Metal4", "Via3"
UNDER, UVIA = "Metal2", "Via2"       # one metal lower, for pads whose pins are there
GRID, CLEAR = 2.0, 1.0              # um: routing grid, distance of a wire to everything else
APART = 0.6                         # um: the least distance between the fixed pieces at two pins (the widest spacing rule of these layers)
CLOSE = 0.4                         # um: the same between two narrow pieces (the stubs of neighbouring pins of a block)
CUT, GAP, ENC = 0.19, 0.32, 0.15    # um: Via3 cut, distance between cuts, metal around them (two arrays on neighbouring grid points stay 0.3 um apart)
MAXW, MINW = 10.0, 2.0
SHEET = 0.088                       # ohm per square of Metal3 and Metal4 (IHP SG13G2, typical)


class Field:
    """the free places for the middle of a square of a given size, on two layers; a layer is a list of rows"""

    def __init__(self, area):
        self.x0, self.y0, self.x1, self.y1 = area
        self.nx, self.ny = int((self.x1 - self.x0) / GRID) + 1, int((self.y1 - self.y0) / GRID) + 1
        self.shapes = []            # (layer 0/1, box, net)

    def add(self, layer, box, net=""):
        self.shapes.append((layer, box, net))

    def pos(self, i, j):
        return self.x0 + i * GRID, self.y0 + j * GRID

    def near(self, x, y):
        return round((x - self.x0) / GRID), round((y - self.y0) / GRID)

    def free(self, width, net):
        grow, out = width / 2 + CLEAR - 1e-6, [[bytearray(self.nx) for _ in range(self.ny)] for _ in range(2)]
        edge = int(-(-grow // GRID))
        for rows in out:
            for j, r in enumerate(rows):
                if j < edge or j >= self.ny - edge:
                    r[:] = b"\1" * self.nx
                else:
                    r[:edge] = r[self.nx - edge:] = b"\1" * edge
        for layer, (a, b, c, d), n in self.shapes:
            if n == net:
                continue
            i0, i1 = max(0, int(-(-(a - grow - self.x0) // GRID))), min(self.nx - 1, int((c + grow - self.x0) // GRID))
            j0, j1 = max(0, int(-(-(b - grow - self.y0) // GRID))), min(self.ny - 1, int((d + grow - self.y0) // GRID))
            if i1 >= i0:
                for j in range(j0, j1 + 1):
                    out[layer][j][i0:i1 + 1] = b"\1" * (i1 - i0 + 1)
        return out


def path(blocked, starts, goal, via=15, bend=3):
    """the shortest way from any of the starts to the goal; nodes are (layer, i, j)"""
    gl, gi, gj = goal
    if blocked[gl][gj][gi]:
        return None
    h = lambda l, i, j: abs(i - gi) + abs(j - gj) + (via if l != gl else 0)
    best, back, heap = {}, {}, []
    for s in starts:
        k = s + (0,)
        best[k] = 0
        heapq.heappush(heap, (h(*s), 0, k))
    ny, nx = len(blocked[0]), len(blocked[0][0])
    while heap:
        _, c, k = heapq.heappop(heap)
        if c > best[k]:
            continue
        l, i, j, d = k
        if (l, i, j) == goal:
            out = [(l, i, j)]
            while k in back:
                k = back[k]
                if k[:3] != out[-1]:
                    out.append(k[:3])
            return out[::-1]
        for d2, l2, i2, j2 in ((1, l, i + 1, j), (1, l, i - 1, j), (2, l, i, j + 1), (2, l, i, j - 1), (0, 1 - l, i, j)):
            if not (0 <= i2 < nx and 0 <= j2 < ny) or blocked[l2][j2][i2]:
                continue
            c2, k2 = c + (via if not d2 else 1 + (bend if d and d2 != d else 0)), (l2, i2, j2, d2)
            if c2 < best.get(k2, 1e18):
                best[k2], back[k2] = c2, k
                heapq.heappush(heap, (c2 + h(l2, i2, j2), c2, k2))
    return None


def boxes(way, field, w):
    """the metal of a way: [(layer, box)] and the grid points of its vias"""
    metal, vias, k = [], [], 0
    while k < len(way) - 1:
        l, i, j = way[k]
        if way[k + 1][0] != l:
            vias.append((i, j))
            k += 1
            continue
        m, di, dj = k + 1, way[k + 1][1] - i, way[k + 1][2] - j
        while m + 1 < len(way) and way[m + 1][0] == l and (way[m + 1][1] - way[m][1], way[m + 1][2] - way[m][2]) == (di, dj):
            m += 1
        (xa, ya), (xb, yb) = field.pos(i, j), field.pos(*way[m][1:])
        metal.append((l, (min(xa, xb) - w / 2, min(ya, yb) - w / 2, max(xa, xb) + w / 2, max(ya, yb) + w / 2)))
        k = m
    return metal, vias


def plan(area, solid, nets, low=(), shapes=()):
    """area: the die. solid: boxes nothing may cross. low: boxes without Metal3. shapes: [(0 for Metal3 or 1 for Metal4, box)] that is
    there already (the via stacks of the power grid). nets: {name: {pads: [(box, side)], pins: [(box, side, block)]}} with the pin at an
    edge of its pad or block and `side` the way out of it (N, E, S or W).
    Returns {name: {width, wanted, metal, vias, length}}; a wire that has no way at its width is tried narrower. Raises ValueError when
    a net has no way at all."""
    f, out = Field(area), {}
    for b in solid:
        f.add(0, b, "~solid"), f.add(1, b, "~solid")
    for b in low:
        f.add(0, b, "~low")
    for layer, b in shapes:
        f.add(layer, b, "~grid")
    step = {"N": (0, 1), "S": (0, -1), "E": (1, 0), "W": (-1, 0)}
    across = lambda b, s: b[2] - b[0] if s in "NS" else b[3] - b[1]
    jobs = sorted(((max(across(b, s) for b, s, _ in v["pins"]), n) for n, v in nets.items()), reverse=True)
    want = {n: float(max(MINW, min(MAXW, round(2 * p)))) for p, n in jobs}
    side = lambda b, s: {"N": b[3], "S": b[1], "E": b[2], "W": b[0]}[s]
    levels, ends = {}, {}
    # the way out of a block: its own narrow piece on Metal3, each net a step further out, then a via up to the wide wire on Metal4
    for _, n in jobs:
        w = want[n]
        for b, s, block in nets[n]["pins"]:
            dx, dy = step[s]
            d = levels.get((block, s), 0) + CLEAR + w / 2 + 1
            levels[(block, s)] = d + w / 2 + CLEAR
            node = f.near((b[0] + b[2]) / 2, side(b, s) + dy * d) if dy else f.near(side(b, s) + dx * d, (b[1] + b[3]) / 2)
            ends.setdefault(n, []).append(("pin", (1,) + tuple(node), b, s))
        for b, s in nets[n]["pads"]:
            dx, dy = step[s]
            d = CLEAR + w / 2 + GRID
            node = f.near((b[0] + b[2]) / 2, side(b, s) + dy * d) if dy else f.near(side(b, s) + dx * d, (b[1] + b[3]) / 2)
            ends[n].insert(0, ("pad", (0,) + tuple(node), b, s))

    def pieces(end, w):
        """the metal at one pin or pad for a wire of the width w: [(layer, box)], [via], and the part of it that has to be free"""
        kind, (_, i, j), b, s = end
        (x, y), edge, cx, cy, up = f.pos(i, j), side(b, s), (b[0] + b[2]) / 2, (b[1] + b[3]) / 2, s in "NS"
        if kind == "pin":
            stub = (b[0], min(edge, y - w / 2), b[2], max(edge, y + w / 2)) if up else (min(edge, x - w / 2), b[1], max(edge, x + w / 2), b[3])
            top = (min(b[0], x - w / 2), y - w / 2, max(b[2], x + w / 2), y + w / 2) if up else (x - w / 2, min(b[1], y - w / 2), x + w / 2, max(b[3], y + w / 2))
            metal, vias = [(0, stub), (1, top)], [(cx, y, b[2] - b[0], w) if up else (x, cy, w, b[3] - b[1])]
        else:
            stub = (x - w / 2, min(b[1], y - w / 2), x + w / 2, max(b[3], y + w / 2)) if up else (min(b[0], x - w / 2), y - w / 2, max(b[2], x + w / 2), y + w / 2)
            metal, vias = [(0, stub)], []
        # the piece touches its own block or pad at the pin: that end of it is not checked
        far, g = side(stub, s), APART + 0.01
        cut = {"N": (stub[0], min(edge + g, far), stub[2], far), "S": (stub[0], far, stub[2], max(edge - g, far)),
               "E": (min(edge + g, far), stub[1], far, stub[3]), "W": (far, stub[1], max(edge - g, far), stub[3])}[s]
        return metal, vias, [(0, cut)] + metal[1:]

    def clash(net, layer, box, kind):
        a, b, c, d = box
        thin = min(c - a, d - b) < 1
        for l2, (p, q, r, t), n2 in f.shapes:
            e = CLOSE if thin and min(r - p, t - q) < 1 else APART
            if l2 == layer and n2 != net and not (kind == "pin" and n2 == "~low") and a < r + e and p < c + e and b < t + e and q < d + e:
                return n2, (p, q, r, t)
        return None

    for n, l in ends.items():           # the pins and pads of every net are taken before the first wire is drawn
        for e in l:
            for layer, b in pieces(e, want[n])[0]:
                f.add(layer, b, n)
    for _, n in jobs:
        l, why = ends[n], ""
        for w in [x for x in (want[n], 8.0, 6.0, 4.0, 2.0) if x <= want[n]]:
            f.shapes = [q for q in f.shapes if q[2] != n]
            parts = [pieces(e, w) for e in l]
            hit = next(((e, c) for e, (_m, _v, check) in zip(l, parts) for layer, b in check for c in [clash(n, layer, b, e[0])] if c), None)
            if hit:
                (kind, node, b, s), (other, box) = hit
                x, y = f.pos(*node[1:])
                what = "a via stack of the power grid" if other == "~grid" else "a block or a pad" if other in ("~solid", "~low") else "the wire of " + other
                why = f"at its {kind} at {x:.0f}, {y:.0f} um {what} is in the way (at {box[0]:.1f}, {box[1]:.1f} um): move the block by 10 um"
                continue
            blocked = f.free(w, n)
            for _k, node, _b, _s in l:          # the ends themselves are on free ground
                blocked[node[0]][node[2]][node[1]] = 0
            have, metal, vias, length, ok = [l[0][1]], [m for ms, _v, _c in parts for m in ms], [v for _m, vs, _c in parts for v in vs], 0, True
            at_pin = {e[1][1:] for e in l if e[0] == "pin"}
            for _k, node, _b, _s in sorted(l[1:], key=lambda e: abs(e[1][1] - l[0][1][1]) + abs(e[1][2] - l[0][1][2])):
                way = path(blocked, have, node)
                if not way:
                    x, y = f.pos(*node[1:])
                    ok, why = False, f"no way from its pad to the block at {x:.0f}, {y:.0f} um: move the block or give the chip a larger die"
                    break
                m, v = boxes(way, f, w)
                metal += m
                # no second via at a pin of a block: its own pieces join the two layers there already, and two arrays of cuts
                # a fraction of a micrometre apart break the rule for the size of a cut
                vias += [f.pos(i, j) + (w, w) for i, j in v if (i, j) not in at_pin]
                length += (len(way) - 1) * GRID
                have += way
            if ok:
                for layer, b in metal:
                    f.add(layer, b, n)
                out[n] = {"width": w, "wanted": want[n], "pads": [f.pos(*e[1][1:]) for e in l if e[0] == "pad"], "metal": metal, "vias": vias, "length": length}
                break
        if n not in out:
            raise ValueError(f"no room for the wide wire of {n}: {why}")
    return out


def obstacles(block, own):
    """what is on Metal3 and Metal4 already: the via stacks and wires of the power grid, and routing obstructions"""
    u, layer, out = block.getDbUnitsPerMicron(), {LOW: 0, HIGH: 1}, set()
    for net in block.getNets():
        if net.getName() in own:
            continue
        for wire in net.getSWires():
            for s in wire.getWires():
                if s.isVia():
                    via = s.getBlockVia() or s.getTechVia()
                    if via is None:
                        continue
                    p = s.getViaXY()
                    x, y = (p.getX(), p.getY()) if hasattr(p, "getX") else p
                    for b in via.getBoxes():
                        t = b.getTechLayer()
                        if t is not None and t.getName() in layer:
                            out.add((layer[t.getName()], ((x + b.xMin()) / u, (y + b.yMin()) / u, (x + b.xMax()) / u, (y + b.yMax()) / u)))
                else:
                    t = s.getTechLayer()
                    if t is not None and t.getName() in layer:
                        out.add((layer[t.getName()], (s.xMin() / u, s.yMin() / u, s.xMax() / u, s.yMax() / u)))
    for o in block.getObstructions():
        b = o.getBBox()
        t = b.getTechLayer()
        if t is not None and t.getName() in layer:
            out.add((layer[t.getName()], (b.xMin() / u, b.yMin() / u, b.xMax() / u, b.yMax() / u)))
    return sorted(out)


def cuts(size):
    enc = min(ENC, (size - CUT) / 2)
    n = max(1, int((size - 2 * enc + GAP) / (CUT + GAP) + 1e-9))
    return n, (size - n * CUT - (n - 1) * GAP) / 2


def draw(block, names, tech_=None):
    import odb
    globals().update({k: v for k, v in (tech_ or {}).items() if k in ("LOW", "HIGH", "VIA", "UNDER", "UVIA", "CUT", "GAP", "ENC", "APART", "CLEAR", "SHEET")})      # the values of another process
    tech, u = block.getTech(), block.getDbUnitsPerMicron()
    layer = [tech.findLayer(LOW), tech.findLayer(HIGH)]
    um = lambda r: (r.xMin() / u, r.yMin() / u, r.xMax() / u, r.yMax() / u)
    dbu = lambda v: 5 * round(v * u / 5)            # the manufacturing grid, 5 nm
    solid, nets, blocks, lower = [], {}, [], {}
    # the placer allows no Metal3 wire in the cell rows that a block touches: the wires stay a row away from the blocks
    high = min((r.getBBox().yMax() - r.getBBox().yMin() for r in block.getRows()), default=0)
    for i in block.getInsts():
        if i.isPlaced() and (i.getMaster().isBlock() or i.getMaster().isPad() or i.getMaster().getType().startswith(("PAD", "COVER", "ENDCAP_"))):
            solid.append(um(i.getBBox()))
            if i.getMaster().isBlock():
                blocks.append((solid[-1][0], solid[-1][1] - high / u, solid[-1][2], solid[-1][3] + high / u))
    have = [n.getName() for n in block.getNets()]
    for name in [n for want in names for n in ([x for x in have if x == want or (x.startswith(want + "[") and x.endswith("]"))] or [want])]:      # a bus: one net per bit
        net = block.findNet(name)
        if net is None:
            raise ValueError(f"there is no net {name}")
        net.setSpecial()
        v = nets.setdefault(name, {"pads": [], "pins": []})
        for t in net.getITerms():
            inst, m = t.getInst(), t.getInst().getMaster()
            if inst.getName().startswith("IO_BOND"):
                continue
            box, found = um(inst.getBBox()), []
            below = []
            for l, r in t.getGeometries():
                if l and l.getName() == LOW:
                    found.append(um(r))
                elif l and l.getName() == UNDER:
                    below.append(um(r))
            dist = lambda r: {"W": r[0] - box[0], "S": r[1] - box[1], "E": box[2] - r[2], "N": box[3] - r[3]}
            if m.isBlock():
                r, s = min(((r, s) for r in found for s in "WSEN"), key=lambda q: dist(q[0])[q[1]])
                v["pins"].append((r, s, inst.getName()))
            elif not m.isPad():
                raise ValueError(f"{name} is a direct pin but it goes to the logic cell {inst.getName()}: only analog blocks can have direct pins")
            else:                                   # the side of the pad cell that looks at the core
                a, cx, cy = block.getDieArea(), (box[0] + box[2]) / 2, (box[1] + box[3]) / 2
                e = {"E": cx - a.xMin() / u, "N": cy - a.yMin() / u, "W": a.xMax() / u - cx, "S": a.yMax() / u - cy}
                s = min(e, key=e.get)
                if not found:               # a pad with its pins one metal lower: all its strips at the core side become one plate
                    edge = min(dist(r)[s] for r in below)
                    strips = [r for r in below if dist(r)[s] < edge + 0.01]
                    found = [(min(r[0] for r in strips), min(r[1] for r in strips), max(r[2] for r in strips), max(r[3] for r in strips))]
                    lower.setdefault(name, []).append((found[0], s))
                v["pads"].append((min(found, key=lambda r: dist(r)[s]), s))
        if not v["pads"] or not v["pins"]:
            raise ValueError(f"{name}: a direct pin needs one pad and at least one analog block")
    done = plan(um(block.getDieArea()), solid, nets, blocks, obstacles(block, set(nets)))
    vias, report = {}, {}

    def via(wire, x, y, a, b, low, cut, high):
        """an array of cuts that fills a crossing of the size a x b"""
        (nx, ex), (ny, ey) = cuts(a), cuts(b)
        key = "direct_%s_%dx%d_%d_%d" % (cut, nx, ny, round(ex * 1000), round(ey * 1000))
        v = vias.get(key) or block.findVia(key)
        if v is None:
            v = odb.dbVia.create(block, key)
            rule = next((q for q in tech.getViaGenerateRules() if {q.getViaLayerRule(k).getLayer().getName() for k in range(q.getViaLayerRuleCount())} == {low, high, cut}), None)
            if rule:
                v.setViaGenerateRule(rule)
            p = v.getViaParams()
            p.setBottomLayer(tech.findLayer(low)), p.setCutLayer(tech.findLayer(cut)), p.setTopLayer(tech.findLayer(high))
            p.setXCutSize(dbu(CUT)), p.setYCutSize(dbu(CUT)), p.setXCutSpacing(dbu(GAP)), p.setYCutSpacing(dbu(GAP))
            p.setNumCutCols(nx), p.setNumCutRows(ny)
            for g, e in ((p.setXBottomEnclosure, ex), (p.setYBottomEnclosure, ey), (p.setXTopEnclosure, ex), (p.setYTopEnclosure, ey)):
                g(int(e * u) // 5 * 5)
            v.setViaParams(p)
        vias[key] = v
        odb.dbSBox.create(wire, v, dbu(x), dbu(y), "STRIPE")

    for name, r in done.items():
        w = odb.dbSWire.create(block.findNet(name), "ROUTED")
        for l, b in r["metal"]:
            odb.dbSBox.create(w, layer[l], *[dbu(q) for q in b], "STRIPE")
        for x, y, a, b in r["vias"]:
            via(w, x, y, a, b, LOW, VIA, HIGH)
        for (box, s_), (x, y) in zip(lower.get(name, []), r["pads"]):       # the plate at the pad, and the cuts up to the wide wire
            h = r["width"] / 2
            plate = (min(box[0], x - h), box[3], max(box[2], x + h), y + h) if s_ == "N" else (min(box[0], x - h), y - h, max(box[2], x + h), box[1]) if s_ == "S" else (box[2], min(box[1], y - h), x + h, max(box[3], y + h)) if s_ == "E" else (x - h, min(box[1], y - h), box[0], max(box[3], y + h))
            odb.dbSBox.create(w, tech.findLayer(UNDER), *[dbu(q) for q in plate], "STRIPE")
            via(w, x, y, r["width"], r["width"], UNDER, UVIA, LOW)
        report[name] = {"width_um": r["width"], "length_um": round(r["length"]), "ohm": round(SHEET * r["length"] / r["width"], 2)}
        if r["width"] < r["wanted"]:
            report[name]["wanted_um"] = r["wanted"]
        print(f"{name}: {r['width']:g} um wide, {r['length']:.0f} um long, {len(r['vias'])} vias" + (f" (no room for {r['wanted']:g} um)" if r["width"] < r["wanted"] else ""))
    return report


def join_pins(text, table):
    """The extraction sees the pad cells as closed boxes, so two pins that one metal joins inside a cell (the bond pad and the rail of a
    supply pad) come out as two nets. table: {cell: [[pin, pin, ...], ...]}, taken from the foundry's own netlists of these cells.
    Returns the SPICE text with these nets as one, and how many were joined."""
    import re
    lines, top, ports, cell = [], "", [], {}
    for l in text.split("\n"):
        if l.startswith("+") and lines:
            lines[-1] += " " + l[1:].strip()
        else:
            lines.append(l)
    for l in lines:
        w = l.split()
        if w and w[0].lower() == ".subckt":
            cell[w[1]], top = w[2:], w[1]           # the top cell is the last one
    ports, root, inside = set(cell.get(top, [])), {}, False

    def find(n):
        while root.get(n, n) != n:
            n = root[n]
        return n
    count = 0
    for l in lines:
        w = l.split()
        if w and w[0].lower() == ".subckt":
            inside = w[1] == top
        if inside and w and w[0][:1] in "xX" and w[-1] in table:
            at = dict(zip(cell[w[-1]], w[1:-1]))
            for group in table[w[-1]]:
                nets = [find(at[p]) for p in group if p in at]
                for n in nets[1:]:
                    a, b = find(nets[0]), find(n)
                    if a != b:
                        if b in ports:
                            a, b = b, a
                        root[b], count = a, count + 1
    out, inside = [], False
    for l in lines:
        w = l.split()
        if w and w[0].lower() == ".subckt":
            inside = w[1] == top
        elif inside and w and w[0][:1] in "xX":
            l = " ".join([w[0]] + [find(n) for n in w[1:-1]] + [w[-1]])
        out.append(l)
    return "\n".join(out), count


def main():
    from reader import click, click_odb

    @click.command()
    @click.option("--nets", required=True)
    @click.option("--report", required=True)
    @click.option("--tech", default="")
    @click_odb
    def direct(reader, nets, report, tech):
        try:
            r = draw(reader.block, nets.split(","), json.loads(tech) if tech else None)
        except ValueError as e:
            print(f"[ERROR] {e}", file=sys.stderr)
            sys.exit(1)
        with open(report, "w") as f:
            json.dump(r, f)

    direct()


if __name__ == "__main__":
    main()
elif __name__ == "librelane_plugin_circuitpilot":
    import typing
    from librelane.config import Variable
    from librelane.common import Path
    from librelane.state import DesignFormat
    from librelane.steps import Step
    from librelane.steps.odb import OdbpyStep
    from librelane.steps.openroad import GlobalPlacement, OpenROADStep

    @Step.factory.register()
    class DirectWires(OdbpyStep):
        id = "CircuitPilot.DirectWires"
        name = "Wide Wires of the Direct Pads"
        config_vars = OdbpyStep.config_vars + [Variable("CP_DIRECT_NETS", typing.Optional[typing.List[str]], "Pad nets that go straight to an analog block."), Variable("CP_DIRECT_TECH", typing.Optional[str], "Layer names and via sizes of the process, as JSON.")]

        def get_script_path(self):
            return os.path.abspath(__file__)

        def get_command(self):
            return super().get_command() + ["--nets", ",".join(self.config["CP_DIRECT_NETS"]), "--report", os.path.join(self.step_dir, "direct.json")] + (["--tech", self.config["CP_DIRECT_TECH"]] if self.config["CP_DIRECT_TECH"] else [])

    @Step.factory.register()
    class JoinPads(Step):
        """before the comparison of layout and netlist: the pins that the foundry's supply pads join inside"""
        id = "CircuitPilot.JoinPads"
        name = "Pins Joined inside the Supply Pads"
        inputs = [DesignFormat.SPICE]
        outputs = [DesignFormat.SPICE]
        config_vars = [Variable("CP_JOINED_PINS", typing.Optional[str], "Pins that a pad cell joins inside, as JSON.")]

        def run(self, state_in, **kwargs):
            out = os.path.join(self.step_dir, f"{self.config['DESIGN_NAME']}.spice")
            with open(str(state_in[DesignFormat.SPICE]), encoding="utf-8") as f:
                text, n = join_pins(f.read(), json.loads(self.config["CP_JOINED_PINS"] or "{}"))
            with open(out, "w", encoding="utf-8", newline="\n") as f:
                f.write(text)
            with open(os.path.join(self.step_dir, "joined.txt"), "w") as f:
                f.write(f"{n} nets joined\n")
            return {DesignFormat.SPICE: Path(out)}, {}

    SCAN_TCL = """# a scan chain through the flip-flops, made by ChipPilot: right after synthesis, before the floor plan
source $::env(SCRIPTS_DIR)/openroad/common/io.tcl
read_pnr_libs
read_lefs
read_current_netlist
set_dft_config -max_length $::env(CP_SCAN_LENGTH) -clock_mixing clock_mix
report_dft_config
scan_replace
report_dft_plan -verbose
execute_dft_plan
write_verilog $::env(SAVE_NL)
"""

    @Step.factory.register()
    class ScanChain(OpenROADStep):
        """every flip-flop becomes a scan flip-flop and they are joined into chains, so that finished chips can be tested:
        new pins scan_enable_*, scan_in_* and scan_out_*"""
        id = "CircuitPilot.ScanChain"
        name = "Scan Chain"
        inputs = [DesignFormat.NETLIST]
        outputs = [DesignFormat.NETLIST]
        config_vars = OpenROADStep.config_vars + [Variable("CP_SCAN_LENGTH", int, "The longest scan chain, in flip-flops.", default=2000)]

        def get_script_path(self):
            p = os.path.join(self.step_dir, "scan.tcl")
            with open(p, "w", encoding="utf-8", newline="\n") as f:
                f.write(SCAN_TCL)
            return p

    @Step.factory.register()
    class BlockPlacement(GlobalPlacement):
        """LibreLane takes the density from all of the core, the analog blocks counted as cells: the logic is then packed
        much tighter than the free space asks for, and the router needs hours. This takes the space the blocks leave."""
        id = "CircuitPilot.GlobalPlacement"
        name = "Global Placement around the Blocks"

        def run(self, state_in, **kwargs):
            util = state_in.metrics.get("design__instance__utilization__stdcell")
            if self.config["PL_TARGET_DENSITY_PCT"] is None and util:
                self.config = self.config.copy(PL_TARGET_DENSITY_PCT=round(min(90.0, float(util) * 100 + 10), 1))
            return super().run(state_in, **kwargs)
