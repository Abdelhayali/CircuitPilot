'use strict';
// Packaging formats (dielines). Every format is an entry in PackFormats.REGISTRY:
//   { id, name, group, kind:'box'|'insert', material, params:[…], defaults:{…}, build(p) → geometry }
// build() works in mm with y downwards and returns
//   pieces  [{ name, poly:[[x,y]…] }]  every panel / flap / glue flap; the union of all pieces is the cut outline
//   panels  [{ name, x, y, w, h, rot }] printable faces; rot (deg, SVG sense) turns the upright artwork onto the flat
//   folds   [[[x,y],[x,y]]]  crease lines        cuts [[[x,y]…]]  cuts inside the outline (slits, slots, windows)
//   glue    [[[x,y]…]]       glue areas           dims [{ a, b, side, off, label }]   notes [text]
// p.L / p.W / p.D are the INSIDE dimensions (L = front width, W = depth, D = height), p.t the board caliper.
// Score-to-score panel size = inside size + 1 caliper (the score sits mid-board); outside size = inside + 2 calipers.
// To add a format: push an entry with a build() returning the structure above — the editor, previews, validation and
// all exports work from it.
const PackFormats = (() => {
  const R = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  const L2 = (x1, y1, x2, y2) => [[x1, y1], [x2, y2]];
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const r1 = v => Math.round(v * 10) / 10;
  const mirrorY = (pts, y) => pts.map(([px, py]) => [px, 2 * y - py]);
  // rounded tuck flap on the hinge x0..x1 at height y, growing up (dir -1) or down (dir +1)
  function tuck(x0, x1, y, depth, dir, shoulder = 1.5) {
    const a = x0 + shoulder, b = x1 - shoulder, r = Math.min(depth * 0.55, (b - a) / 3), pts = [[a, y]];
    const arc = (cx, cy, t0, t1) => { for (let i = 0; i <= 8; i++) { const t = t0 + (t1 - t0) * i / 8; pts.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]); } };
    arc(a + r, y - depth + r, Math.PI, 1.5 * Math.PI);
    arc(b - r, y - depth + r, 1.5 * Math.PI, 2 * Math.PI);
    pts.push([b, y]);
    return dir > 0 ? mirrorY(pts, y) : pts;
  }
  // dust flap on the hinge xa..xb at y: straight edge on the lid side, tapered on the other (taper: 'left'|'right')
  function dust(xa, xb, y, h, dir, taper) {
    const g = 0.5, w = xb - xa - 2 * g;
    let pts = taper === 'left'
      ? [[xa + g, y], [xa + g + w * 0.35, y - h], [xb - g - 1.5, y - h], [xb - g, y - h + 1.5], [xb - g, y]]
      : [[xa + g, y], [xa + g, y - h + 1.5], [xa + g + 1.5, y - h], [xb - g - w * 0.35, y - h], [xb - g, y]];
    return dir > 0 ? mirrorY(pts, y) : pts;
  }
  const dim = (a, b, side, off, label) => ({ a, b, side, off, label: label || r1(Math.hypot(b[0] - a[0], b[1] - a[1])) + '' });

  // ---------- tuck-end cartons (reverse tuck, straight tuck, crash-lock bottom) ----------
  function carton(p, mode) {
    const t = p.t, Lp = p.L + t, Wp = p.W + t, Hp = p.D + t, g = p.glue || 15;
    const T = p.tuck || clamp(Math.round(p.W * 0.45), 12, 30), Hd = r1(Math.min(Wp * 0.8, Wp - 2));
    const y0 = Wp + T, y1 = y0 + Hp;
    const xL = g, xF = g + Wp, xR = g + Wp + Lp, xB = g + 2 * Wp + Lp, X = xB + Lp;
    const pieces = [], folds = [], cuts = [], glue = [], dims = [], notes = [];
    pieces.push({ name: 'glue flap', poly: [[g, y0], [0, y0 + g * 0.4], [0, y1 - g * 0.4], [g, y1]] });
    glue.push([[g - 1.5, y0 + 2], [1.5, y0 + g * 0.4 + 1.5], [1.5, y1 - g * 0.4 - 1.5], [g - 1.5, y1 - 2]]);
    for (const [n, x, w] of [['left', xL, Wp], ['front', xF, Lp], ['right', xR, Wp], ['back', xB, Lp]]) pieces.push({ name: n, poly: R(x, y0, w, Hp) });
    for (const x of [xL, xF, xR, xB]) folds.push(L2(x, y0, x, y1));
    // a lid with its tuck flap on the hinge xa..xa+Lp at y (dir -1: up)
    const lid = (name, xa, y, dir) => {
      const yl = y + dir * Wp;
      pieces.push({ name, poly: dir < 0 ? R(xa, yl, Lp, Wp) : R(xa, y, Lp, Wp) });
      pieces.push({ name: name + ' tuck', poly: tuck(xa, xa + Lp, yl, T, dir) });
      folds.push(L2(xa, y, xa + Lp, y));
      const s = 1.5, sl = 4;   // slit locks at both ends of the tuck crease
      cuts.push(L2(xa + s, yl, xa + s + sl, yl), L2(xa + Lp - s - sl, yl, xa + Lp - s, yl));
      folds.push(L2(xa + s + sl, yl, xa + Lp - s - sl, yl));
    };
    const dusts = (y, dir) => {
      pieces.push({ name: 'dust flap', poly: dust(xL, xL + Wp, y, Hd, dir, 'left') }, { name: 'dust flap', poly: dust(xR, xR + Wp, y, Hd, dir, 'right') });
      folds.push(L2(xL + 0.5, y, xL + Wp - 0.5, y), L2(xR + 0.5, y, xR + Wp - 0.5, y));
    };
    lid('top', xB, y0, -1); dusts(y0, -1);
    const panels = [
      { name: 'front', x: xF, y: y0, w: Lp, h: Hp, rot: 0 }, { name: 'right', x: xR, y: y0, w: Wp, h: Hp, rot: 0 },
      { name: 'back', x: xB, y: y0, w: Lp, h: Hp, rot: 0 }, { name: 'left', x: xL, y: y0, w: Wp, h: Hp, rot: 0 },
      { name: 'top', x: xB, y: y0 - Wp, w: Lp, h: Wp, rot: 180 },
    ];
    if (mode === 'rte') { lid('bottom', xF, y1, 1); dusts(y1, 1); panels.push({ name: 'bottom', x: xF, y: y1, w: Lp, h: Wp, rot: 0 }); }
    else if (mode === 'ste') { lid('bottom', xB, y1, 1); dusts(y1, 1); panels.push({ name: 'bottom', x: xB, y: y1, w: Lp, h: Wp, rot: 180 }); }
    else {   // crash-lock (auto) bottom: hook flaps on the L panels, glued diagonal flaps on the W panels
      const dA = r1(Wp / 2 + Math.max(3, Wp * 0.08)), dB = r1(Math.min(Lp / 2, Wp * 0.85));
      for (const x of [xF, xB]) {
        pieces.push({ name: 'lock flap', poly: [[x + 0.5, y1], [x + 0.5 + Wp * 0.12, y1 + dA], [x + Lp * 0.5 - 4, y1 + dA], [x + Lp * 0.5 - 1, y1 + dA - 4], [x + Lp - 0.5 - Wp * 0.12, y1 + dA - 4], [x + Lp - 0.5, y1]] });
        folds.push(L2(x + 0.5, y1, x + Lp - 0.5, y1));
      }
      for (const x of [xL, xR]) {
        pieces.push({ name: 'glue flap', poly: [[x + 0.5, y1], [x + 0.5, y1 + dB], [x + Wp * 0.55, y1 + dB], [x + Wp - 0.5, y1 + dB * 0.35], [x + Wp - 0.5, y1]] });
        folds.push(L2(x + 0.5, y1, x + Wp - 0.5, y1));
        const d = Math.min(dB, Wp * 0.5) * 0.95;
        folds.push(L2(x + 0.5, y1, x + 0.5 + d, y1 + d));
        glue.push([[x + 2, y1 + 4], [x + 2, y1 + dB - 2], [x + 2 + Math.max(2, d - 6), y1 + dB - 2]]);
      }
      notes.push('Crash-lock bottom: a starting template — the converter adjusts the lock geometry to their die standards.');
    }
    dims.push(dim([xF, y1], [xR, y1], 'bottom', 26), dim([xL, y1], [xF, y1], 'bottom', 26), dim([xR, y1], [xB, y1], 'bottom', 26), dim([xB, y1], [X, y1], 'bottom', 26), dim([0, y1], [g, y1], 'bottom', 26));
    dims.push(dim([0, y0], [0, y1], 'left', 10), dim([X, y0 - Wp], [X, y0], 'right', 10), dim([X, y0 - Wp - T], [X, y0 - Wp], 'right', 10));
    return { pieces, folds, cuts, glue, dims, panels, notes, outer: { L: p.L + 2 * t, W: p.W + 2 * t, D: p.D + 2 * t } };
  }

  // ---------- FEFCO 0201 regular slotted container ----------
  function rsc(p) {
    const t = p.t, Lp = p.L + t, Wp = p.W + t, Hp = p.D + 2 * t, J = p.glue || 35, F = r1(Wp / 2 + t / 2), s = Math.max(4, r1(t * 2));
    const y0 = F, y1 = F + Hp, pieces = [], folds = [], cuts = [], glue = [], dims = [];
    const cols = [['front', Lp], ['right', Wp], ['back', Lp], ['left', Wp]];
    let x = 0; const xs = [];
    cols.forEach(([n, w], i) => {
      xs.push(x); pieces.push({ name: n, poly: R(x, y0, w, Hp) });
      const a = i === 0 ? x : x + s / 2, b = x + w - s / 2;
      pieces.push({ name: 'top flap', poly: R(a, 0, b - a, F) }, { name: 'bottom flap', poly: R(a, y1, b - a, F) });
      folds.push(L2(a, y0, b, y0), L2(a, y1, b, y1));
      if (i) folds.push(L2(x, y0, x, y1));
      x += w;
    });
    pieces.push({ name: 'joint', poly: [[x, y0], [x + J, y0 + J * 0.35], [x + J, y1 - J * 0.35], [x, y1]] });
    folds.push(L2(x, y0, x, y1));
    glue.push([[x + 1.5, y0 + 2], [x + J - 1.5, y0 + J * 0.35 + 1.5], [x + J - 1.5, y1 - J * 0.35 - 1.5], [x + 1.5, y1 - 2]]);
    cols.forEach(([n, w], i) => dims.push(dim([xs[i], y1 + F], [xs[i] + w, y1 + F], 'bottom', 10)));
    dims.push(dim([0, y0], [0, y1], 'left', 10), dim([0, 0], [0, y0], 'left', 10), dim([x, y1 + F], [x + J, y1 + F], 'bottom', 10));
    const panels = cols.map(([n, w], i) => ({ name: n, x: xs[i], y: y0, w, h: Hp, rot: 0 }));
    return { pieces, folds, cuts, glue, dims, panels, notes: ['Top and bottom are closed by flaps: print them as flaps (base colour) or add a label.', `Slot width ${s} mm (2 × flute caliper).`], outer: { L: p.L + 2 * t, W: p.W + 2 * t, D: p.D + 4 * t } };
  }

  // ---------- FEFCO 0427 mailer box (roll-end tuck front) ----------
  function mailer(p) {
    const t = p.t, L1 = p.L + t, W1 = p.W + t, H1 = p.D + t, Wl = W1 + t, Tl = r1(Math.max(10, H1 - 2 * t)), E = r1(Math.min(H1 - 1, W1 * 0.45));
    const pieces = [], folds = [], cuts = [], glue = [], dims = [];
    pieces.push({ name: 'bottom', poly: R(0, 0, L1, W1) }, { name: 'front', poly: R(0, W1, L1, H1) }, { name: 'back', poly: R(0, -H1, L1, H1) });
    pieces.push({ name: 'inner front', poly: R(t, W1 + H1, L1 - 2 * t, H1 - t) });
    for (const cx of [L1 * 0.25, L1 * 0.75]) {
      pieces.push({ name: 'lock tab', poly: R(cx - 6, W1 + H1 + H1 - t - 0.01, 12, 2 * t + 1) });
      cuts.push(R(cx - 6.5, W1 - 2 * t - 1, 13, t + 1).concat([[cx - 6.5, W1 - 2 * t - 1]]));
    }
    pieces.push({ name: 'left', poly: R(-H1, 0, H1, W1) }, { name: 'right', poly: R(L1, 0, H1, W1) });
    pieces.push({ name: 'inner left', poly: R(-2 * H1 + t, t + 0.5, H1 - t, W1 - 2 * t - 1) }, { name: 'inner right', poly: R(L1 + H1, t + 0.5, H1 - t, W1 - 2 * t - 1) });
    // ears on both ends of the front and back walls
    for (const [ya, yb, topTaper] of [[-H1 + 0.5, -0.5, true], [W1 + 0.5, W1 + H1 - 0.5, false]]) {
      const k = E * 0.35;
      pieces.push({ name: 'ear', poly: topTaper ? [[0, ya], [-E, ya + k], [-E, yb], [0, yb]] : [[0, ya], [-E, ya], [-E, yb - k], [0, yb]] });
      pieces.push({ name: 'ear', poly: topTaper ? [[L1, ya], [L1 + E, ya + k], [L1 + E, yb], [L1, yb]] : [[L1, ya], [L1 + E, ya], [L1 + E, yb - k], [L1, yb]] });
      folds.push(L2(0, ya, 0, yb), L2(L1, ya, L1, yb));
    }
    const yl = -H1 - Wl;
    pieces.push({ name: 'top', poly: R(0, yl, L1, Wl) }, { name: 'top tuck', poly: tuck(0, L1, yl, Tl, -1, 2) });
    const sw = H1 - t;
    pieces.push({ name: 'lid flap', poly: [[0, yl + 1], [-sw, yl + 1 + sw * 0.5], [-sw, -H1 - 2], [0, -H1 - 0.5]] }, { name: 'lid flap', poly: [[L1, yl + 1], [L1 + sw, yl + 1 + sw * 0.5], [L1 + sw, -H1 - 2], [L1, -H1 - 0.5]] });
    folds.push(L2(0, yl + 1, 0, -H1 - 0.5), L2(L1, yl + 1, L1, -H1 - 0.5));
    folds.push(L2(0, 0, L1, 0), L2(0, W1, L1, W1), L2(0, 0, 0, W1), L2(L1, 0, L1, W1), L2(t, W1 + H1, L1 - t, W1 + H1), L2(0, -H1, L1, -H1));
    folds.push(L2(-H1, t + 0.5, -H1, W1 - t - 0.5), L2(L1 + H1, t + 0.5, L1 + H1, W1 - t - 0.5));
    const s = 2, sl = 4; cuts.push(L2(s, yl, s + sl, yl), L2(L1 - s - sl, yl, L1 - s, yl)); folds.push(L2(s + sl, yl, L1 - s - sl, yl));
    dims.push(dim([0, W1 + 2 * H1 + 2 * t + 1], [L1, W1 + 2 * H1 + 2 * t + 1], 'bottom', 10), dim([-2 * H1 + t, 0], [-2 * H1 + t, W1], 'left', 10), dim([L1 + 2 * H1, -H1], [L1 + 2 * H1, 0], 'right', 10), dim([L1 + 2 * H1, yl], [L1 + 2 * H1, -H1], 'right', 10));
    const panels = [
      { name: 'top', x: 0, y: yl, w: L1, h: Wl, rot: 180 }, { name: 'back', x: 0, y: -H1, w: L1, h: H1, rot: 0 },
      { name: 'front', x: 0, y: W1, w: L1, h: H1, rot: 180 }, { name: 'bottom', x: 0, y: 0, w: L1, h: W1, rot: 180 },
      { name: 'left', x: -H1, y: 0, w: H1, h: W1, rot: -90 }, { name: 'right', x: L1, y: 0, w: H1, h: W1, rot: 90 },
    ];
    return { pieces, folds, cuts, glue, dims, panels, notes: ['Double side walls and a tucked double front wall: no glue needed.', 'Lock tabs on the inner front wall go into the slots next to the front crease.'], outer: { L: p.L + 2 * t, W: p.W + 2 * t, D: p.D + 2 * t } };
  }

  // ---------- sleeve (slides over a box or tray, open at both ends) ----------
  function sleeve(p) {
    const t = p.t, Wp = p.W + t, Hp = p.D + t, Ls = p.L, g = p.glue || 15;
    const ys = [0, Wp, Wp + Hp, 2 * Wp + Hp, 2 * Wp + 2 * Hp];
    const pieces = [{ name: 'top', poly: R(0, ys[0], Ls, Wp) }, { name: 'front', poly: R(0, ys[1], Ls, Hp) }, { name: 'bottom', poly: R(0, ys[2], Ls, Wp) }, { name: 'back', poly: R(0, ys[3], Ls, Hp) },
      { name: 'glue flap', poly: [[0, ys[4]], [Ls, ys[4]], [Ls - g * 0.4, ys[4] + g], [g * 0.4, ys[4] + g]] }];
    const folds = ys.slice(1).map(y => L2(0, y, Ls, y));
    return {
      pieces, folds, cuts: [], glue: [[[1.5, ys[4] + 1.5], [Ls - 1.5, ys[4] + 1.5], [Ls - g * 0.4 - 1, ys[4] + g - 1.5], [g * 0.4 + 1, ys[4] + g - 1.5]]],
      dims: [dim([0, 0], [Ls, 0], 'top', 10), dim([Ls, ys[0]], [Ls, ys[1]], 'right', 10), dim([Ls, ys[1]], [Ls, ys[2]], 'right', 10), dim([Ls, ys[2]], [Ls, ys[3]], 'right', 10), dim([Ls, ys[3]], [Ls, ys[4]], 'right', 10)],
      panels: [{ name: 'top', x: 0, y: ys[0], w: Ls, h: Wp, rot: 0 }, { name: 'front', x: 0, y: ys[1], w: Ls, h: Hp, rot: 0 }, { name: 'bottom', x: 0, y: ys[2], w: Ls, h: Wp, rot: 0 }, { name: 'back', x: 0, y: ys[3], w: Ls, h: Hp, rot: 180 }],
      notes: ['Inside size = the outside size of the box or tray it slides over (+ ~1 mm clearance). Ends stay open.'], outer: { L: Ls, W: p.W + 2 * t, D: p.D + 2 * t },
    };
  }

  // ---------- die-cut card insert (product cradle with legs) ----------
  function insertCard(p) {
    const t = p.t, L = p.L - 1, W = p.W - 1, leg = r1(Math.max(5, p.leg || 10)), pl = Math.min(p.pl || L * 0.6, L - 6), pw = Math.min(p.pw || W * 0.6, W - 6);
    const pieces = [{ name: 'platform', poly: R(leg, leg, L, W) }, { name: 'leg', poly: R(leg + 0.5, 0, L - 1, leg) }, { name: 'leg', poly: R(leg + 0.5, leg + W, L - 1, leg) }, { name: 'leg', poly: R(0, leg + 0.5, leg, W - 1) }, { name: 'leg', poly: R(leg + L, leg + 0.5, leg, W - 1) }];
    const cx = leg + (L - pl) / 2, cy = leg + (W - pw) / 2, w = R(cx, cy, pl, pw);
    return {
      pieces, folds: [L2(leg + 0.5, leg, leg + L - 0.5, leg), L2(leg + 0.5, leg + W, leg + L - 0.5, leg + W), L2(leg, leg + 0.5, leg, leg + W - 0.5), L2(leg + L, leg + 0.5, leg + L, leg + W - 0.5)],
      cuts: [w.concat([w[0]])], glue: [], panels: [],
      dims: [dim([leg, leg + W + leg], [leg + L, leg + W + leg], 'bottom', 10), dim([leg + L + leg, leg], [leg + L + leg, leg + W], 'right', 10), dim([cx, cy], [cx + pl, cy], 'top', 0)],
      notes: [`Card insert for the inside ${p.L} × ${p.W} mm: legs ${leg} mm fold down, the product sits in the ${r1(pl)} × ${r1(pw)} mm window.`], outer: { L: p.L, W: p.W, D: leg },
    };
  }

  const CARTON_P = [{ k: 'L', label: 'Inside length (front width)', unit: 'mm' }, { k: 'W', label: 'Inside width (depth)', unit: 'mm' }, { k: 'D', label: 'Inside height', unit: 'mm' }, { k: 't', label: 'Board caliper', unit: 'mm' }, { k: 'tuck', label: 'Tuck flap depth (0 = auto)', unit: 'mm' }, { k: 'glue', label: 'Glue flap width', unit: 'mm' }];
  const REGISTRY = [
    { id: 'rte', name: 'Reverse tuck end carton', group: 'Folding carton', kind: 'box', material: 'sbs350', params: CARTON_P, defaults: { glue: 15, tuck: 0 }, build: p => carton(p, 'rte'), best: 'Retail boxes up to ~1 kg: electronics, cosmetics, small kits' },
    { id: 'ste', name: 'Straight tuck end carton', group: 'Folding carton', kind: 'box', material: 'sbs350', params: CARTON_P, defaults: { glue: 15, tuck: 0 }, build: p => carton(p, 'ste'), best: 'Retail boxes where both lids open from the front: window display, hang-sell' },
    { id: 'crash', name: 'Crash-lock (auto) bottom carton', group: 'Folding carton', kind: 'box', material: 'sbs400', params: CARTON_P, defaults: { glue: 15, tuck: 0 }, build: p => carton(p, 'crash'), best: 'Heavier retail products (0.5–3 kg); fast to erect, strong bottom' },
    { id: 'rsc', name: 'Shipping box FEFCO 0201 (RSC)', group: 'Corrugated', kind: 'box', material: 'bflute', params: [CARTON_P[0], CARTON_P[1], CARTON_P[2], { k: 't', label: 'Flute caliper', unit: 'mm' }, { k: 'glue', label: 'Manufacturer’s joint', unit: 'mm' }], defaults: { glue: 35 }, build: rsc, best: 'Shipping cartons and outer cases; 1–30 kg' },
    { id: 'mailer', name: 'Mailer box FEFCO 0427', group: 'Corrugated', kind: 'box', material: 'eflute', params: [CARTON_P[0], CARTON_P[1], CARTON_P[2], { k: 't', label: 'Flute caliper', unit: 'mm' }], defaults: {}, build: mailer, best: 'E-commerce and subscription boxes, premium unboxing; up to ~5 kg' },
    { id: 'sleeve', name: 'Sleeve', group: 'Folding carton', kind: 'box', material: 'sbs300', params: [{ k: 'L', label: 'Sleeve length', unit: 'mm' }, CARTON_P[1], CARTON_P[2], CARTON_P[3], CARTON_P[5]], defaults: { glue: 15 }, build: sleeve, best: 'Branding band over a tray, kraft box or another carton' },
    { id: 'insert-card', name: 'Die-cut card insert', group: 'Inserts', kind: 'insert', material: 'sbs350', params: [{ k: 'L', label: 'Box inside length', unit: 'mm' }, { k: 'W', label: 'Box inside width', unit: 'mm' }, { k: 'leg', label: 'Leg height', unit: 'mm' }, { k: 'pl', label: 'Product cut-out length', unit: 'mm' }, { k: 'pw', label: 'Product cut-out width', unit: 'mm' }, { k: 't', label: 'Board caliper', unit: 'mm' }], defaults: { leg: 10 }, build: insertCard, best: 'Holds a product in the middle of the box' },
    { id: 'label', name: 'Labels', group: 'Coming soon', soon: true }, { id: 'pouch', name: 'Pouches', group: 'Coming soon', soon: true },
    { id: 'pulp', name: 'Molded pulp insert', group: 'Coming soon', soon: true }, { id: 'foam', name: 'Foam insert', group: 'Coming soon', soon: true },
    { id: 'custom', name: 'Custom packaging', group: 'Coming soon', soon: true },
  ];
  const MATERIALS = [
    { id: 'sbs300', name: '300 gsm SBS (solid bleached board)', t: 0.40, kind: 'board', maxKg: 0.4 },
    { id: 'sbs350', name: '350 gsm SBS (solid bleached board)', t: 0.45, kind: 'board', maxKg: 0.8 },
    { id: 'sbs400', name: '400 gsm SBS (solid bleached board)', t: 0.55, kind: 'board', maxKg: 1.5 },
    { id: 'gc2', name: '350 gsm GC2 folding boxboard', t: 0.50, kind: 'board', maxKg: 0.8 },
    { id: 'kraft350', name: '350 gsm kraft board', t: 0.50, kind: 'board', maxKg: 0.8 },
    { id: 'fflute', name: 'F-flute micro-corrugated', t: 0.8, kind: 'corrugated', maxKg: 2 },
    { id: 'eflute', name: 'E-flute corrugated', t: 1.6, kind: 'corrugated', maxKg: 5 },
    { id: 'bflute', name: 'B-flute corrugated', t: 3.0, kind: 'corrugated', maxKg: 15 },
    { id: 'cflute', name: 'C-flute corrugated', t: 4.0, kind: 'corrugated', maxKg: 20 },
    { id: 'bcflute', name: 'BC double-wall corrugated', t: 6.5, kind: 'corrugated', maxKg: 40 },
  ];
  const find = id => REGISTRY.find(f => f.id === id) || REGISTRY[0];
  const material = id => MATERIALS.find(m => m.id === id) || MATERIALS[1];

  // build + normalise (top-left at 0,0) + artwork sizes of the panels (rot ±90 swaps width and height)
  function make(id, params) {
    const f = find(id), p = Object.assign({}, f.defaults || {}, params);
    for (const k of ['L', 'W', 'D', 't']) p[k] = +p[k] || (k === 't' ? 0.45 : 50);
    const g = f.build(p);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const pc of g.pieces) for (const [x, y] of pc.poly) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    const mv = pts => pts.map(([x, y]) => [x - x0, y - y0]);
    g.pieces.forEach(pc => pc.poly = mv(pc.poly)); g.folds = g.folds.map(mv); g.cuts = g.cuts.map(mv); g.glue = g.glue.map(mv);
    g.dims.forEach(d => { d.a = [d.a[0] - x0, d.a[1] - y0]; d.b = [d.b[0] - x0, d.b[1] - y0]; });
    g.panels.forEach(q => { q.x -= x0; q.y -= y0; const sw = Math.abs(q.rot) === 90; q.aw = sw ? q.h : q.w; q.ah = sw ? q.w : q.h; });
    g.size = { w: x1 - x0, h: y1 - y0 }; g.format = f; g.params = p;
    // dimension lines always sit outside the sheet, stacked when several share a side and overlap
    const used = { top: [], bottom: [], left: [], right: [] };
    for (const d of g.dims) {
      const s = d.side, horiz = s === 'top' || s === 'bottom';
      if (s === 'bottom') d.a[1] = d.b[1] = g.size.h; else if (s === 'top') d.a[1] = d.b[1] = 0; else if (s === 'left') d.a[0] = d.b[0] = 0; else d.a[0] = d.b[0] = g.size.w;
      const lo = Math.min(horiz ? d.a[0] : d.a[1], horiz ? d.b[0] : d.b[1]), hi = Math.max(horiz ? d.a[0] : d.a[1], horiz ? d.b[0] : d.b[1]);
      let row = 0; while (used[s].some(u => u.row === row && u.lo < hi - 0.1 && u.hi > lo + 0.1)) row++;
      used[s].push({ row, lo, hi }); d.off = 7 + row * 7;
    }
    g.inner = { L: p.L, W: p.W, D: p.D };
    return g;
  }
  return { REGISTRY, MATERIALS, find, material, make };
})();
