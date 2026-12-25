'use strict';
// ThermalPilot: a temperature map of the open board from the power of its parts.
//
// What it does
//   1. Power of every part (watts). Where PowerPilot has a current for a part, the power comes from it:
//        IC, module, charger   V(rail) × I
//        LDO regulator         (Vin − Vout) × Iout + Vin × Iq      Iout = the parts on its output rail
//        switching regulator   Vout × Iout × (1 / efficiency − 1) + Vin × Iq
//        LED                   Vf × I, and the rest of the rail voltage × I in its series resistor
//        resistor chain        I² × R of each resistor
//      The user can type a power (mW) for any part; it is kept with the design. A part without a figure counts as 0.
//   2. A steady-state heat solver in 2D on a grid over the board outline (cells of 0.5 to 1 mm, any outline, holes left out).
//      Per cell:   Σ G (T − T neighbour) + 2 · h · A · (T − T ambient) = P put in
//        G   in-plane conduction to the four neighbours, from the sheet conductance of the cell:
//            copper 385 W/m·K × the copper thickness really there (tracks, pours, pads, inner planes; 1 oz = 35 µm)
//            + FR-4 0.3 W/m·K × the board thickness. Between two cells the harmonic mean is used.
//        h   film coefficient per face (natural convection + radiation): still air 10, closed enclosure 5, light airflow 25 W/m²·K.
//            Both faces lose heat. The edge of the board is not counted.
//        P   the power of a part, spread evenly over the cells under its footprint.
//      The layers are taken as one sheet: through 1.6 mm of FR-4 the heat crosses far more easily than it leaves to the air.
//      Solved with conjugate gradients (diagonal preconditioner) until the residual is 1e-7 of the load.
//   3. Part temperature: board under the part (the hottest cell there) + power × a board-to-case resistance of the package;
//      the inside (junction) with a junction-to-board resistance. Typical figures by package, see PACKAGES.
//   4. Flags and what to do about them: more copper, thermal vias under an exposed pad, distance to a battery or a
//      temperature sensor, wider tracks, less power.
// It is an estimate (about ±20 %), not a flow simulation: no enclosure walls, no neighbouring boards, no heat sinks,
// no air heated by other parts.
// Pure functions (grid, copperMap, solve, under, stats, at, partPowers, regulatorPower, pkgOf, kindOf, assess, findings,
// fromDesign, colour) are tested by tools/test_thermalpilot.mjs; open() is the screen.
const ThermalPilot = (() => {
  const K_CU = 385, K_FR4 = 0.3, OZ = 35e-6;
  const AIR = { still: { h: 10, name: 'Still air' }, closed: { h: 5, name: 'In a closed enclosure' }, flow: { h: 25, name: 'Light airflow' } };
  const STATES = { worst: 'Worst state', avg: 'Average over time', sleep: 'Sleep', active: 'Active (sampling)', radio: 'Radio (transmitting)' };
  const DEF = { ambient: 25, air: 'still', state: 'worst', limitBoard: 85, limitJunction: 125, limitCap: 60, limitBattery: 45, skin: false, skinLimit: 43, power: {} };
  // package: re (on footprint + part text), name, junction-to-board K/W, board-to-case K/W, { ep: [the same two with an exposed pad] }
  // Typical figures; a datasheet gives the real ones. Chip resistors: film to solder joint.
  const PACKAGES = [
    [/xiao|wroom|wrover|esp32-?[cs]\d-?mini|\bmodule\b|\bpico\b|devkit|breakout/i, 'module', 15, 10],
    [/to-?252|d-?pak(?!2)/i, 'TO-252', 3, 1.5], [/to-?263|d2-?pak/i, 'TO-263', 2, 1], [/to-?220/i, 'TO-220', 3, 1.5],
    [/sot-?223/i, 'SOT-223', 15, 8], [/sot-?89/i, 'SOT-89', 20, 10],
    [/sot-?23|sot-?3[25]3|sot-?363|sot-?563|sc-?70/i, 'SOT-23', 100, 50],
    [/[qd]fn|\bson\b|lfcsp|\bmlf\b/i, 'QFN', 40, 20, { ep: [8, 4], name: 'QFN with exposed pad' }],
    [/bga|wlcsp/i, 'BGA', 25, 12], [/t?ssop|msop|qsop/i, 'TSSOP', 80, 40, { ep: [12, 6], name: 'TSSOP with exposed pad' }],
    [/soic|\bsop-?\d|\bso-?\d/i, 'SOIC', 60, 30, { ep: [12, 6], name: 'SOIC with exposed pad' }], [/[lt]?qfp/i, 'QFP', 40, 20], [/\bdip-?\d/i, 'DIP', 50, 25],
    [/\bsm[abc]\b|do-?214/i, 'SMA', 25, 12], [/sod-?\d/i, 'SOD', 120, 60],
    [/\b0201\b/, '0201', 150, 75], [/\b0402\b/, '0402', 90, 45], [/\b0603\b/, '0603', 63, 32], [/\b0805\b/, '0805', 38, 19], [/\b1206\b/, '1206', 32, 16], [/\b1210\b/, '1210', 25, 12], [/\b2010\b/, '2010', 20, 10], [/\b2512\b/, '2512', 15, 8],
  ];
  const PKG_DEFAULT = ['other', 50, 25];
  const NO_HEAT_REF = /^(R|C|L|D|J|P|CN|TP|SW|S|Y|X|H|MH|FB|BT|ANT|E)\d/i;       // parts that are not asked for a power figure
  const num = (v, d) => { const n = +v; return isFinite(n) ? n : d; }, rd = (v, n = 1) => +(+v).toFixed(n);
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const mW = w => { const x = w * 1e3; return (x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : +x.toPrecision(2)) + ' mW'; };
  const mA = a => { const x = Math.abs(a); return x < 0.9995e-3 ? +(a * 1e6).toPrecision(3) + ' µA' : x < 0.9995 ? +(a * 1e3).toPrecision(3) + ' mA' : +a.toPrecision(3) + ' A'; };
  const inPoly = (x, y, poly) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c; } return c; };
  const polyArea = poly => { let a = 0; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) a += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1]; return Math.abs(a) / 2; };

  // ---------- the grid ----------
  // board: { poly: [[x, y], ...] (mm; or w, h for a rectangle), holes: [{ x, y, d }], thickness (mm) }
  // -> { nx, ny, gx, gy (cell size, mm), x0, y0, on (1 = board), n (cells on the board), area (mm², of the outline less the holes), scale }
  // The cells divide the bounding box evenly, so a rectangle is met exactly. For other shapes `scale` makes the cooled
  // area equal to the true area of the outline.
  function grid(board, cell) {
    const poly = board.poly && board.poly.length >= 3 ? board.poly : [[0, 0], [num(board.w, 0), 0], [num(board.w, 0), num(board.h, 0)], [0, num(board.h, 0)]];
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const p of poly) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
    const W = Math.max(1e-6, x1 - x0), H = Math.max(1e-6, y1 - y0), A = W * H, g = cell > 0 ? +cell : Math.max(0.5, Math.min(1, Math.sqrt(A / 20000)), Math.sqrt(A / 40000));
    const nx = Math.max(1, Math.round(W / g)), ny = Math.max(1, Math.round(H / g)), gx = W / nx, gy = H / ny, on = new Uint8Array(nx * ny), holes = (board.holes || []).filter(h => h && h.d > 0);
    let n = 0, cut = 0; const hit = new Set();
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const x = x0 + (i + 0.5) * gx, y = y0 + (j + 0.5) * gy; if (!inPoly(x, y, poly)) continue;
      const h = holes.findIndex(q => Math.hypot(x - q.x, y - q.y) < q.d / 2); if (h >= 0) { hit.add(h); continue; }
      on[j * nx + i] = 1; n++;
    }
    for (const h of hit) cut += Math.PI * holes[h].d * holes[h].d / 4;
    const area = Math.max(1e-9, polyArea(poly) - cut), scale = n ? Math.max(0.7, Math.min(1.4, area / (n * gx * gy))) : 1;
    return { nx, ny, gx, gy, x0, y0, on, n, area: n ? n * gx * gy * scale : 0, scale, poly, holes };
  }
  const cellOf = (G, x, y) => { const i = Math.floor((x - G.x0) / G.gx), j = Math.floor((y - G.y0) / G.gy); return i < 0 || j < 0 || i >= G.nx || j >= G.ny ? -1 : j * G.nx + i; };
  // the cells whose centre lies in the box [x0, y0, x1, y1]; when there is none, the cell on the board nearest to its centre
  function cellsIn(G, box) {
    const out = [], i0 = Math.max(0, Math.ceil((box[0] - G.x0) / G.gx - 0.5)), i1 = Math.min(G.nx - 1, Math.floor((box[2] - G.x0) / G.gx - 0.5)), j0 = Math.max(0, Math.ceil((box[1] - G.y0) / G.gy - 0.5)), j1 = Math.min(G.ny - 1, Math.floor((box[3] - G.y0) / G.gy - 0.5));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (G.on[j * G.nx + i]) out.push(j * G.nx + i);
    if (out.length || !G.n) return out;
    const cx = (box[0] + box[2]) / 2, cy = (box[1] + box[3]) / 2; let best = -1, bd = Infinity;
    for (let j = 0; j < G.ny; j++) for (let i = 0; i < G.nx; i++) if (G.on[j * G.nx + i]) { const d = Math.hypot(G.x0 + (i + 0.5) * G.gx - cx, G.y0 + (j + 0.5) * G.gy - cy); if (d < bd) { bd = d; best = j * G.nx + i; } }
    return best >= 0 ? [best] : [];
  }

  // ---------- the copper in every cell ----------
  // copper: one entry per copper layer: { oz, full (a solid plane), tracks: [{ w, pts }], pads: [{ x, y, w, h }],
  //   pours: [{ pts (outline) | at(x, y) (true where there is copper) | whole, hatch }] }
  // -> { t: copper thickness per cell in metres (all layers added), full: the thickness if every layer were solid }
  function copperMap(G, copper) {
    const N = G.nx * G.ny, t = new Float32Array(N), ca = G.gx * G.gy; let full = 0;
    for (const L of copper || []) {
      const th = num(L.oz, 1) * OZ, f = new Float32Array(N); full += th;
      if (L.full) { for (let k = 0; k < N; k++) if (G.on[k]) f[k] = 1; }
      else {
        for (const pr of L.pours || []) {
          const fill = pr.hatch ? 0.5 : 1, test = pr.whole ? null : typeof pr.at === 'function' ? pr.at : pr.pts && pr.pts.length >= 3 ? (x, y) => inPoly(x, y, pr.pts) : null; if (!pr.whole && !test) continue;
          for (let j = 0; j < G.ny; j++) for (let i = 0; i < G.nx; i++) { const k = j * G.nx + i; if (!G.on[k]) continue;
            if (!test) { f[k] += fill; continue; }
            const x = G.x0 + (i + 0.5) * G.gx, y = G.y0 + (j + 0.5) * G.gy, dx = G.gx / 4, dy = G.gy / 4;      // five points per cell
            const hits = (test(x, y) ? 1 : 0) + (test(x - dx, y - dy) ? 1 : 0) + (test(x + dx, y - dy) ? 1 : 0) + (test(x - dx, y + dy) ? 1 : 0) + (test(x + dx, y + dy) ? 1 : 0);
            f[k] += fill * hits / 5; }
        }
        const step = Math.min(G.gx, G.gy) / 4;
        for (const tr of L.tracks || []) for (let s = 0; s + 1 < (tr.pts || []).length; s++) {             // length × width, put into the cells it crosses
          const a = tr.pts[s], b = tr.pts[s + 1], len = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.ceil(len / step); if (!(len > 0)) continue;
          for (let q = 0; q < n; q++) { const u = (q + 0.5) / n, k = cellOf(G, a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u); if (k >= 0 && G.on[k]) f[k] += len / n * num(tr.w, 0.25) / ca; }
        }
        for (const p of L.pads || []) {                                                                    // the part of the pad that lies in each cell
          const a0 = p.x - p.w / 2, a1 = p.x + p.w / 2, b0 = p.y - p.h / 2, b1 = p.y + p.h / 2; if (!(p.w > 0 && p.h > 0)) continue;
          const i0 = Math.max(0, Math.floor((a0 - G.x0) / G.gx)), i1 = Math.min(G.nx - 1, Math.floor((a1 - G.x0) / G.gx)), j0 = Math.max(0, Math.floor((b0 - G.y0) / G.gy)), j1 = Math.min(G.ny - 1, Math.floor((b1 - G.y0) / G.gy));
          for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const k = j * G.nx + i; if (!G.on[k]) continue;
            const ox = Math.min(a1, G.x0 + (i + 1) * G.gx) - Math.max(a0, G.x0 + i * G.gx), oy = Math.min(b1, G.y0 + (j + 1) * G.gy) - Math.max(b0, G.y0 + j * G.gy); if (ox > 0 && oy > 0) f[k] += ox * oy / ca; }
        }
      }
      for (let k = 0; k < N; k++) if (f[k] > 0) t[k] += Math.min(1, f[k]) * th;
    }
    return { t, full };
  }

  // ---------- the solver ----------
  // sources: [{ box: [x0, y0, x1, y1], w (watts) }]; env: { h (W/m²·K per face), faces (2), cell (mm), tol, maxIter }
  // -> the field: the grid plus { rise (K above ambient per cell), cu, cuFull, iterations, residual, heatIn, heatOut (W), ms, h }
  function solve(board, copper, sources, env = {}) {
    const t0 = now(), G = grid(board, env.cell), { nx, ny, gx, gy, on } = G, N = nx * ny, C = copperMap(G, copper);
    const th = Math.max(1e-5, num(board.thickness, 1.6) * 1e-3), kb = num(board.k, K_FR4), h = Math.max(0.1, num(env.h, AIR.still.h)), loss = num(env.faces, 2) * h * gx * gy * 1e-6 * G.scale;
    const cx = new Float64Array(N), cy = new Float64Array(N), diag = new Float64Array(N), q = new Float64Array(N), T = new Float64Array(N), S = k => K_CU * C.t[k] + kb * th;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const k = j * nx + i; if (!on[k]) continue; const s = S(k);
      if (i + 1 < nx && on[k + 1]) { const o = S(k + 1); cx[k] = 2 * s * o / (s + o) * gy / gx; }
      if (j + 1 < ny && on[k + nx]) { const o = S(k + nx); cy[k] = 2 * s * o / (s + o) * gx / gy; } }
    for (let k = 0; k < N; k++) diag[k] = on[k] ? loss + cx[k] + (k > 0 ? cx[k - 1] : 0) + cy[k] + (k >= nx ? cy[k - nx] : 0) : 1;
    let heatIn = 0;
    for (const s of sources || []) { const w = +s.w; if (!(w > 0) || !s.box) continue; const cells = cellsIn(G, s.box); if (!cells.length) continue; for (const k of cells) q[k] += w / cells.length; heatIn += w; }
    const out = Object.assign(G, { rise: T, cu: C.t, cuFull: C.full, iterations: 0, residual: 0, heatIn, heatOut: 0, h, ms: 0 });
    if (!(heatIn > 0)) { out.ms = now() - t0; return out; }
    // conjugate gradients with the diagonal as preconditioner
    const r = Float64Array.from(q), z = new Float64Array(N), p = new Float64Array(N), Ap = new Float64Array(N), tol = num(env.tol, 1e-7), maxIter = num(env.maxIter, 6000);
    const mul = (x, y) => { for (let k = 0; k < N; k++) { if (!on[k]) { y[k] = 0; continue; } let v = diag[k] * x[k]; if (cx[k]) v -= cx[k] * x[k + 1]; if (k > 0 && cx[k - 1]) v -= cx[k - 1] * x[k - 1]; if (cy[k]) v -= cy[k] * x[k + nx]; if (k >= nx && cy[k - nx]) v -= cy[k - nx] * x[k - nx]; y[k] = v; } };
    let bb = 0, rz = 0; for (let k = 0; k < N; k++) { bb += q[k] * q[k]; z[k] = r[k] / diag[k]; p[k] = z[k]; rz += r[k] * z[k]; }
    let it = 0, rr = bb;
    for (; it < maxIter && rr > tol * tol * bb; it++) {
      mul(p, Ap); let pAp = 0; for (let k = 0; k < N; k++) pAp += p[k] * Ap[k]; if (!(pAp > 0)) break;
      const al = rz / pAp; let rz2 = 0; rr = 0;
      for (let k = 0; k < N; k++) { T[k] += al * p[k]; r[k] -= al * Ap[k]; z[k] = r[k] / diag[k]; rz2 += r[k] * z[k]; rr += r[k] * r[k]; }
      const be = rz2 / rz; rz = rz2; for (let k = 0; k < N; k++) p[k] = z[k] + be * p[k];
    }
    let ho = 0; for (let k = 0; k < N; k++) if (on[k]) ho += loss * T[k];
    out.iterations = it; out.residual = Math.sqrt(rr / bb); out.heatOut = ho; out.ms = now() - t0;
    return out;
  }
  // the rise at a point (null off the board)
  const at = (F, x, y) => { const k = cellOf(F, x, y); return k >= 0 && F.on[k] ? F.rise[k] : null; };
  // the board under a box: { max, mean (rise), cu (share of full copper on all layers, 0…1), n }
  function under(F, box) {
    const cells = cellsIn(F, box); let max = 0, sum = 0, cu = 0;
    for (const k of cells) { max = Math.max(max, F.rise[k]); sum += F.rise[k]; cu += F.cu[k]; }
    return { max, mean: cells.length ? sum / cells.length : 0, cu: cells.length && F.cuFull > 0 ? cu / cells.length / F.cuFull : 0, n: cells.length };
  }
  // the whole board: { max, min, mean (rise), at: [x, y] of the hottest cell }
  function stats(F) {
    let max = -Infinity, min = Infinity, sum = 0, k0 = -1;
    for (let k = 0; k < F.rise.length; k++) if (F.on[k]) { const v = F.rise[k]; if (v > max) { max = v; k0 = k; } if (v < min) min = v; sum += v; }
    if (k0 < 0) return { max: 0, min: 0, mean: 0, at: null };
    return { max, min, mean: sum / F.n, at: [rd(F.x0 + (k0 % F.nx + 0.5) * F.gx, 2), rd(F.y0 + (Math.floor(k0 / F.nx) + 0.5) * F.gy, 2)] };
  }

  // ---------- the power of the parts, from PowerPilot's model ----------
  // what a regulator turns into heat: { type: 'ldo' | 'switching', vin, vout, iout, iq, eff }
  function regulatorPower(g) {
    const vin = num(g.vin, 0), vout = num(g.vout, 0), io = Math.max(0, num(g.iout, 0)), iq = Math.max(0, num(g.iq, 0)), eff = g.eff > 0 && g.eff <= 1 ? g.eff : 0.88;
    if (g.type === 'none') return 0;
    return (g.type === 'switching' ? vout * io * (1 / eff - 1) : Math.max(0, vin - vout) * io) + vin * iq;
  }
  const voltsOf = net => { const s = String(net || '').toUpperCase().replace(/^\+/, ''); let m = /^(\d+)V(\d+)$/.exec(s); if (m) return parseFloat(m[1] + '.' + m[2]); m = /^(-?\d+(?:\.\d+)?)V$/.exec(s); return m ? parseFloat(m[1]) : null; };
  const ohms = v => (typeof Pilots !== 'undefined' && Pilots.parseValue ? Pilots.parseValue(v) : parseFloat(v));
  // M: PowerPilot.model(...) = { consumers, regulators, shares, battery }; design: { components, nets }
  // o: { state: 'worst' | 'avg' | 'sleep' | 'active' | 'radio', shares: { sleep, active, radio } as fractions }
  // -> { REF: { w, how (the sum in words), reg } }
  function partPowers(M, design, o = {}) {
    M = M || {}; const out = {}, regs = (M.regulators || []).filter(g => g.ref && !g.manual), cons = M.consumers || [], bat = num((M.battery || {}).volts, 3.7) || 3.7, state = o.state || 'worst';
    const sh = o.shares || (typeof PowerPilot !== 'undefined' && PowerPilot.shares ? PowerPilot.shares(M.shares) : { sleep: 0, active: 1, radio: 0 });
    const known = c => c.sleep != null || c.active != null || c.radio != null;
    const cur = c => state === 'worst' ? Math.max(+c.sleep || 0, +c.active || 0, +c.radio || 0) : state === 'avg' ? sh.sleep * (+c.sleep || 0) + sh.active * (+c.active || 0) + sh.radio * (+c.radio || 0) : (+c[state] || 0);
    const volts = net => { const v = voltsOf(net); if (v != null) return v; const g = regs.find(r => r.rail && r.rail === net); if (g && g.vout > 0) return g.vout; return /BAT/i.test(net || '') ? bat : /BUS|USB/i.test(net || '') ? 5 : regs[0] && regs[0].vout > 0 ? regs[0].vout : 3.3; };
    const add = (ref, w, how, more) => { if (!ref || !(w >= 0) || !isFinite(w)) return; const e = out[ref]; if (e) { e.w += w; e.how += '; ' + how; } else out[ref] = Object.assign({ w, how }, more); };
    const comps = (design && design.components) || [], nets = (design && design.nets) || {}, byRef = {}; for (const c of comps) if (c && c.ref) byRef[c.ref] = c;
    const isRes = c => !!c && (c.type === 'resistor' || /^R\d/i.test(c.ref || '')), refOf = k => k.slice(0, k.lastIndexOf('.'));
    for (const c of cons) {
      if (!known(c) || c.ref === 'R…') continue; const I = cur(c);
      if (c.kind === 'led') {
        const vf = num(c.vf, 2), V = num(c.volts, 0), rs = [];
        for (const keys of Object.values(nets)) if ((keys || []).length === 2 && keys.some(k => refOf(k) === c.ref)) { const o2 = byRef[refOf(keys.find(k => refOf(k) !== c.ref) || '')]; if (isRes(o2)) rs.push(o2.ref); }
        add(c.ref, (V > vf && !rs.length ? V : vf) * I, `${rd(V > vf && !rs.length ? V : vf, 2)} V × ${mA(I)}`);
        if (V > vf) for (const r of rs) add(r, (V - vf) * I / rs.length, `(${rd(V, 2)} V − ${vf} V) × ${mA(I)}, in series with ${c.ref}`);
      } else if (c.kind === 'divider') {
        const refs = String(c.ref).split('+'), vals = refs.map(r => byRef[r] ? ohms(byRef[r].value) : NaN), V = num(c.volts, volts(c.rail));
        if (vals.every(v => v > 0)) refs.forEach((r, i) => add(r, I * I * vals[i], `(${mA(I)})² × ${byRef[r].value}`));
        else refs.forEach(r => add(r, V * I / refs.length, `${rd(V, 2)} V × ${mA(I)}${refs.length > 1 ? ' / ' + refs.length : ''}`));
      } else { const V = c.kind === 'charger' ? bat : volts(c.rail); add(c.ref, V * I, `${rd(V, 2)} V × ${mA(I)}`); }
    }
    for (const g of regs) {
      const iout = cons.filter(c => c.kind !== 'charger' && c.rail && c.rail === g.rail && known(c)).reduce((a, c) => a + cur(c), 0), up = regs.find(r => r !== g && r.rail && r.rail === g.vin);
      const v0 = voltsOf(g.vin), vin = v0 != null ? v0 : up ? up.vout : /BUS|USB/i.test(g.vin || '') ? 5 : bat, vout = num(g.vout, 3.3), iq = num(g.iq, 0), type = g.regType === 'switching' ? 'switching' : g.regType === 'none' ? 'none' : 'ldo';
      const w = regulatorPower({ type, vin, vout, iout, iq, eff: g.eff });
      add(g.ref, w, type === 'switching' ? `${rd(vout, 2)} V × ${mA(iout)} × (1 / ${rd(g.eff > 0 ? g.eff : 0.88, 2)} − 1)${iq ? ` + ${rd(vin, 2)} V × ${mA(iq)}` : ''}` : `(${rd(vin, 2)} V − ${rd(vout, 2)} V) × ${mA(iout)}${iq ? ` + ${rd(vin, 2)} V × ${mA(iq)}` : ''}`, { reg: type });
    }
    return out;
  }

  // ---------- the parts ----------
  // a part: { ref, type, text, footprint, box, ep: { x, y, w, h } | null, power (W), from }
  function pkgOf(p) {
    const t = [p.footprint, p.text].filter(Boolean).join(' '), row = PACKAGES.find(r => r[0].test(t)) || [null, ...PKG_DEFAULT], x = row[4];
    return p.ep && x && x.ep ? { name: x.name, rjb: x.ep[0], rcb: x.ep[1] } : { name: row[1], rjb: row[2], rcb: row[3] };
  }
  // 'battery' (a cell: 45 °C), 'elcap' (electrolytic capacitor: 60 °C), 'sensor' (it measures temperature) or 'part'
  function kindOf(p) {
    const t = String(p.text || '') + ' ' + String(p.footprint || '');
    if (p.type === 'battery' || /^BT\d/i.test(p.ref || '') || /li-?ion|li-?po\b|lipo|18650|\bbattery\b|coin cell|\bcr(2032|2450|2016|1220)\b/i.test(t)) return 'battery';
    if ((p.type === 'capacitor_polarized' && !/tantal|polymer|ceramic|mlcc/i.test(t)) || /electrolytic|\belko\b|alumini?um (electrolytic|cap)/i.test(t)) return 'elcap';
    if (/\bntc\b|thermistor|temperature|\btmp\d{2,3}|\blm75|ds18b20|\bsht[234]\d|bm[ep]280|hdc10\d\d|si70\d\d|mcp9808|max3020[5]/i.test(t)) return 'sensor';
    return 'part';
  }
  // s: the settings (ambient and the limits); ctx: { vias: [{ x, y }], tracks: [{ w, pts }] }
  // -> one row per part, hottest first: { ref, kind, pkg, power, set, rise, board, case, junction, limit, limitJ, level, over, cu, vias, thin, ep }
  function assess(parts, F, s, ctx = {}) {
    s = Object.assign({}, DEF, s); const amb = num(s.ambient, 25), rows = [];
    for (const p of parts || []) {
      if (!p.box) continue; const u = under(F, p.box), k = kindOf(p), pk = pkgOf(p), w = Math.max(0, +p.power || 0), board = amb + u.max, cas = board + w * pk.rcb, jun = board + w * pk.rjb;
      const limit = k === 'battery' ? num(s.limitBattery, 45) : k === 'elcap' ? num(s.limitCap, 60) : num(s.limitBoard, 85), limitJ = k === 'part' || k === 'sensor' ? num(s.limitJunction, 125) : null;
      const over = Math.max(board - limit, limitJ != null ? jun - limitJ : -Infinity), ep = p.ep || null, inEp = v => ep && Math.abs(v.x - ep.x) <= ep.w / 2 + 1e-9 && Math.abs(v.y - ep.y) <= ep.h / 2 + 1e-9;
      const ends = (ctx.tracks || []).filter(t => (t.pts || []).length && [t.pts[0], t.pts[t.pts.length - 1]].some(q => q[0] >= p.box[0] - 0.3 && q[0] <= p.box[2] + 0.3 && q[1] >= p.box[1] - 0.3 && q[1] <= p.box[3] + 0.3));
      rows.push({ ref: p.ref, what: p.what || '', kind: k, pkg: pk.name, rjb: pk.rjb, rcb: pk.rcb, power: w, set: p.power != null && p.from !== 'none', from: p.from || '', how: p.how || '', reg: p.reg || '', rise: u.max, mean: u.mean, board, case: cas, junction: jun, limit, limitJ, over, level: over > 0 ? 'bad' : over > -10 && (w > 0 || k !== 'part') && u.max > 1 ? 'warn' : '',
        cu: u.cu, ep: !!ep, vias: ep ? (ctx.vias || []).filter(inEp).length : 0, tracks: ends.length, thin: ends.length ? Math.min(...ends.map(t => num(t.w, 0.25))) : null, box: p.box });
    }
    return rows.sort((a, b) => b.board - a.board || b.power - a.power);
  }
  // what to do. -> [{ level: 'bad' | 'warn' | 'good' | 'note', text, ref }]
  function findings(rows, F, s, ctx = {}) {
    s = Object.assign({}, DEF, s); const out = [], add = (level, text, ref) => out.push({ level, text, ref }), amb = num(s.ambient, 25), st = stats(F), T = v => rd(v, 1);
    const mid = r => [(r.box[0] + r.box[2]) / 2, (r.box[1] + r.box[3]) / 2], dist = (a, b) => Math.hypot(mid(a)[0] - mid(b)[0], mid(a)[1] - mid(b)[1]);
    const heater = r => rows.filter(o => o !== r && o.power > 0).map(o => ({ o, d: dist(r, o), v: o.power / Math.max(1, dist(r, o)) })).sort((a, b) => b.v - a.v)[0];
    const total = rows.reduce((a, r) => a + r.power, 0);
    if (!rows.length) { add('note', 'No part is placed on the board yet. Place the parts first (the PCB view).'); return out; }
    if (!(total > 0)) add('note', 'No part has a power yet, so the whole board is at the air temperature. Type the power of the parts that get warm (regulators, drivers, power resistors, LEDs) in the table, in mW.');
    const copper = r => {
      const a = [];
      if (r.cu < 0.5) a.push(`Only ${Math.round(r.cu * 100)} % of the board under it is copper: add a copper pour under and around it, on both sides.`);
      if (r.ep) a.push(r.vias === 0 ? 'Its exposed pad has no thermal vias: add a grid of vias in the pad, 1 mm apart, so the heat reaches the other side.' : r.vias < 4 ? `Its exposed pad has ${r.vias} thermal via${r.vias > 1 ? 's' : ''}: add more, 1 mm apart.` : `Its exposed pad has ${r.vias} thermal vias: that is enough.`);
      if (r.thin != null && r.thin < 0.3) a.push(`${r.tracks} track${r.tracks > 1 ? 's end' : ' ends'} at it, the thinnest ${rd(r.thin, 2)} mm wide: widen its supply and ground tracks to 0.5 mm or more. Copper carries the heat away.`);
      return a;
    };
    for (const r of rows) {
      const name = `${r.ref} (${r.pkg}${r.power > 0 ? ', ' + mW(r.power) : ''})`, h = heater(r);
      if (r.kind === 'battery' || r.kind === 'elcap') {
        const word = r.kind === 'battery' ? 'battery' : 'electrolytic capacitor', why = r.kind === 'battery' ? 'A lithium cell ages fast and must not be charged above this.' : 'Its life halves for every 10 °C.';
        if (r.board > r.limit) add('bad', `${r.ref}: the board under this ${word} reaches ${T(r.board)} °C; the limit is ${r.limit} °C. ${why}${h ? ` Move it away from ${h.o.ref} (${mW(h.o.power)}, ${rd(h.d, 1)} mm away), or cut the copper between them.` : ''}`, r.ref);
        else if (r.level === 'warn') add('warn', `${r.ref}: the board under this ${word} reaches ${T(r.board)} °C, close to its limit of ${r.limit} °C.${h ? ` The heat comes mostly from ${h.o.ref}, ${rd(h.d, 1)} mm away.` : ''}`, r.ref);
        continue;
      }
      if (r.kind === 'sensor' && h && r.rise > 2) add('warn', `${r.ref} measures temperature, but the board under it is ${T(r.rise)} °C warmer than the air. It reads too high. Move it away from ${h.o.ref} (${mW(h.o.power)}, ${rd(h.d, 1)} mm away), to the edge of the board, or cut a slot around it.`, r.ref);
      if (r.board > r.limit && h && h.o.power > 5 * r.power) add('bad', `${name}: the board under it reaches ${T(r.board)} °C; the limit is ${r.limit} °C. The heat comes from ${h.o.ref} (${mW(h.o.power)}, ${rd(h.d, 1)} mm away): cool that part, or move this one away from it.`, r.ref);
      else if (r.board > r.limit) add('bad', [`${name}: the board under it reaches ${T(r.board)} °C; the limit is ${r.limit} °C.`, ...copper(r), r.reg === 'ldo' ? 'Or lower its power: feed the regulator from a lower voltage, or use a switching regulator.' : r.power > 0 ? 'Or lower its power.' : ''].filter(Boolean).join(' '), r.ref);
      else if (r.limitJ != null && r.junction > r.limitJ) add('bad', [`${name}: inside, it reaches about ${T(r.junction)} °C; the limit is ${r.limitJ} °C. The board under it is ${T(r.board)} °C; the package adds ${T(r.power * r.rjb)} °C (${r.rjb} °C per watt).`, r.power * r.rjb > r.board - amb ? 'The package is the limit: use a larger one, or one with an exposed pad.' : '', ...copper(r), r.reg === 'ldo' ? 'Or lower its power: feed the regulator from a lower voltage, or use a switching regulator.' : 'Or lower its power.'].filter(Boolean).join(' '), r.ref);
      else if (r.level === 'warn') add('warn', [`${name}: ${T(r.board)} °C on the board and about ${T(r.junction)} °C inside, less than 10 °C under the limit.`, ...copper(r)].join(' '), r.ref);
    }
    if (s.skin && amb + st.max > num(s.skinLimit, 43)) {
      const near = st.at ? rows.filter(r => r.power > 0).map(r => ({ r, d: Math.hypot(mid(r)[0] - st.at[0], mid(r)[1] - st.at[1]) })).sort((a, b) => a.d - b.d)[0] : null;
      add('bad', `Worn on the skin: the hottest spot is ${T(amb + st.max)} °C${st.at ? ` at (${st.at[0]}, ${st.at[1]}) mm` : ''}${near ? ', at ' + near.r.ref : ''}. Above ${num(s.skinLimit, 43)} °C the skin can burn over hours. Lower the power, spread it with copper, or keep that side away from the skin.`);
    } else if (s.skin && total > 0) add('good', `Worn on the skin: no spot is above ${num(s.skinLimit, 43)} °C (the hottest is ${T(amb + st.max)} °C). The case between board and skin is not in this sum.`);
    const quiet = rows.filter(r => !r.set && !(r.power > 0) && r.kind === 'part' && !NO_HEAT_REF.test(r.ref));
    if (quiet.length) add('note', `No power set: ${quiet.slice(0, 10).map(r => r.ref).join(', ')}${quiet.length > 10 ? ` and ${quiet.length - 10} more` : ''}. They count as 0 mW. Type a figure in the table if they get warm.`);
    if (total > 0 && !out.some(x => x.level === 'bad' || x.level === 'warn')) add('good', `Nothing is above its limit. The hottest part is ${rows[0].ref} at ${T(rows[0].board)} °C on the board.`);
    if (total > 0 && F.cuFull > 0) { let cu = 0; for (let k = 0; k < F.cu.length; k++) if (F.on[k]) cu += F.cu[k]; const share = cu / F.n / F.cuFull;
      if (share < 0.3 && st.max > 15) add('note', `Only ${Math.round(share * 100)} % of the board is copper. A ground pour on both sides spreads the heat and lowers the hottest spot.`); }
    return out;
  }

  // ---------- the open design as board, copper and parts ----------
  // The package name of a library part comes from its library entry (lib[code].package or .footprint.name).
  // h (all optional, the app gives them from the PCB code): { poly, placed, box(c), pads(c) -> [{ x, y, w, h, drill, layer, ep }],
  //   text(c), pour(pr) -> { at } | { pts }, planes: { In1: net, In2: net }, rules, thickness }
  function fromDesign(D, h = {}) {
    const B = D.board || {}, P = D.pcb || {}, R = h.rules || D.rules || {}, sh = B.shape || {}, w = num(B.w, 0), hg = num(B.h, 0), flex = P.flex && P.flex.on;
    let poly = h.poly; if (!poly || poly.length < 3) poly = sh.type === 'ellipse' ? Array.from({ length: 96 }, (_, k) => [w / 2 + w / 2 * Math.cos(k / 48 * Math.PI), hg / 2 + hg / 2 * Math.sin(k / 48 * Math.PI)]) : sh.type === 'polygon' && sh.pts && sh.pts.length >= 3 ? sh.pts : [[0, 0], [w, 0], [w, hg], [0, hg]];
    const comps = h.placed || (D.components || []).filter(c => c && c.pcb && c.pcb.x != null), nL = +R.layers === 1 ? 1 : +R.layers === 4 ? 4 : 2, names = nL === 1 ? ['F'] : nL === 4 ? ['F', 'B', 'In1', 'In2'] : ['F', 'B'], oz = num(R.copperOz, 1) || 1;
    const pads = [], parts = [];
    for (const c of comps) {
      let ps = []; try { ps = (h.pads ? h.pads(c) : []) || []; } catch (e) { }
      let box = null; try { box = h.box ? h.box(c) : null; } catch (e) { }
      if (!box) box = ps.length ? [Math.min(...ps.map(p => p.x - p.w / 2)), Math.min(...ps.map(p => p.y - p.h / 2)), Math.max(...ps.map(p => p.x + p.w / 2)), Math.max(...ps.map(p => p.y + p.h / 2))] : [c.pcb.x - 1, c.pcb.y - 1, c.pcb.x + 1, c.pcb.y + 1];
      for (const p of ps) pads.push({ x: p.x, y: p.y, w: p.w, h: p.h, layer: p.drill ? '*' : p.layer || (c.pcb.side === 'B' ? 'B' : 'F') });
      const ep = ps.find(p => p.ep && !p.drill), code = (/^(?:LCSC|LIB):(.+)$/.exec(c.footprint || '') || [])[1], lib = D.lib ? D.lib[code] || D.lib[c.lcsc] || null : null; let text = ''; try { text = h.text ? String(h.text(c) || '') : String(c.value || ''); } catch (e) { text = String(c.value || ''); }
      parts.push({ ref: c.ref, type: c.type, what: String(c.value || text || c.type || '').slice(0, 40), text, footprint: [c.footprint, lib && lib.package, lib && lib.footprint && lib.footprint.name].filter(x => x && typeof x === 'string').join(' '), box, ep: ep ? { x: ep.x, y: ep.y, w: ep.w, h: ep.h } : null, side: c.pcb.side === 'B' ? 'B' : 'F' });
    }
    const tracks = (P.traces || []).filter(t => t && t.pts && t.pts.length > 1).map(t => ({ layer: t.layer || 'F', w: num(t.w, 0.25), pts: t.pts, net: t.net }));
    const copper = names.map(L => ({ name: L, oz: /^In/.test(L) ? num(R.innerOz, 0.5) : oz, full: !!(h.planes && h.planes[L]), tracks: tracks.filter(t => t.layer === L), pads: pads.filter(p => p.layer === '*' || p.layer === L),
      pours: (P.pours || []).filter(pr => pr && pr.net && (pr.layer || 'F') === L).map(pr => { let x = null; try { x = h.pour ? h.pour(pr) : null; } catch (e) { } return Object.assign(x || (pr.pts && !pr.whole ? { pts: pr.pts } : { whole: true }), { hatch: !!pr.hatch }); }) }));
    return { board: { poly, w, h: hg, holes: (P.holes || []).map(q => ({ x: q.x, y: q.y, d: q.d })), thickness: num(h.thickness, flex ? num(P.flex.thickness, 0.12) : 1.6) }, copper, parts, tracks, vias: (P.vias || []).map(v => ({ x: v.x, y: v.y, thermal: !!v.thermal })), layers: nL, oz };
  }

  // ---------- the map ----------
  const STOPS = [[43, 75, 214], [44, 197, 210], [62, 207, 142], [240, 212, 41], [240, 137, 43], [224, 53, 43]];
  // 0 (coldest) … 1 (hottest) -> [r, g, b]
  function colour(f) { f = Math.max(0, Math.min(1, +f || 0)) * (STOPS.length - 1); const i = Math.min(STOPS.length - 2, Math.floor(f)), u = f - i; return STOPS[i].map((v, k) => Math.round(v + (STOPS[i + 1][k] - v) * u)); }
  // the temperatures of the scale: [lo, hi] in °C
  function range(F, ambient) { const st = stats(F), lo = Math.floor(ambient + Math.min(st.min, 0) + 1e-6), hi = Math.max(lo + 1, Math.ceil(ambient + st.max - 1e-6)); return [lo, hi]; }
  function drawMap(cv, F, parts, o = {}) {
    const W = F.nx * F.gx, H = F.ny * F.gy, k = Math.min(720 / W, 460 / H, 18), dpr = (typeof devicePixelRatio !== 'undefined' && devicePixelRatio) || 1, w = Math.max(40, Math.round(W * k)), hgt = Math.max(40, Math.round(H * k)), g = cv.getContext('2d');
    cv.width = w * dpr; cv.height = hgt * dpr; cv.style.width = w + 'px'; cv.style.aspectRatio = w + ' / ' + hgt; g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, hgt);
    const [lo, hi] = o.range || range(F, o.ambient || 0), amb = o.ambient || 0, X = x => (x - F.x0) * k, Y = y => (y - F.y0) * k;
    for (let j = 0; j < F.ny; j++) for (let i = 0; i < F.nx; i++) { const c = j * F.nx + i; if (!F.on[c]) continue; const [r, gg, b] = colour((amb + F.rise[c] - lo) / (hi - lo)); g.fillStyle = `rgb(${r},${gg},${b})`; g.fillRect(i * F.gx * k - 0.3, j * F.gy * k - 0.3, F.gx * k + 0.6, F.gy * k + 0.6); }
    g.lineWidth = 1.5; g.strokeStyle = 'rgba(20,20,20,.9)'; g.beginPath(); F.poly.forEach((p, i) => (i ? g.lineTo(X(p[0]), Y(p[1])) : g.moveTo(X(p[0]), Y(p[1])))); g.closePath(); g.stroke();
    for (const q of F.holes || []) { g.beginPath(); g.arc(X(q.x), Y(q.y), q.d / 2 * k, 0, 2 * Math.PI); g.stroke(); }
    g.lineWidth = 1; g.font = '10px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    for (const p of parts || []) { const b = p.box, bw = (b[2] - b[0]) * k, bh = (b[3] - b[1]) * k; g.strokeStyle = p.power > 0 ? 'rgba(0,0,0,.85)' : 'rgba(0,0,0,.35)'; g.strokeRect(X(b[0]), Y(b[1]), bw, bh);
      if (p.power > 0 || (bw > 26 && bh > 12)) { g.fillStyle = 'rgba(0,0,0,.85)'; g.fillText(p.ref, X((b[0] + b[2]) / 2), Y((b[1] + b[3]) / 2)); } }
    const st = stats(F); if (st.at && st.max > 0.05) { const x = X(st.at[0]), y = Y(st.at[1]); g.strokeStyle = '#fff'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(x - 5, y); g.lineTo(x + 5, y); g.moveTo(x, y - 5); g.lineTo(x, y + 5); g.stroke(); }
    return { k };
  }

  function open(root, P) {
    const esc = P.esc, D = P.design();
    if (!(D.board && D.board.w > 0)) { root.innerHTML = '<div class="pilot-main"><div class="card">This design has no board yet. Make the PCB first (the PCB view, Generate PCB), then open ThermalPilot.</div></div>'; return; }
    const s = Object.assign({}, DEF, P.settings('thermal')); s.power = Object.assign({}, s.power); if (!AIR[s.air]) s.air = 'still'; if (!STATES[s.state]) s.state = 'worst';
    const what = { ambient: s.ambient, air: s.air }; let timer = 0, showAll = false, F = null, rows = [], base = null;
    const save = () => { clearTimeout(timer); timer = setTimeout(() => { timer = 0; P.saveSettings('thermal', s); }, 600); };
    // the board, its copper and its parts, read once
    const has = typeof Pcb !== 'undefined', tryIt = (f, d) => { try { const v = f(); return v == null ? d : v; } catch (e) { return d; } };
    const idx = has && typeof Model !== 'undefined' && Model.pinIndex ? tryIt(() => Model.pinIndex(), undefined) : undefined;
    const Mo = fromDesign(D, has ? { poly: tryIt(() => Pcb.boardPoly(), null), placed: tryIt(() => Pcb.placed(), null), box: c => Pcb.fpBox(c, 0), pads: c => Pcb.padsOf(c, idx), text: c => P.partText(c), rules: tryIt(() => Pcb.rules(), null), planes: tryIt(() => Pcb.planeMap(), null), thickness: tryIt(() => Pcb.boardThickness(), 1.6),
      pour: pr => { const r = Pcb.pourRaster(pr); return r && r.at ? { at: (x, y) => r.at(x, y) > 0 } : null; } } : { text: c => P.partText(c) });
    // the powers PowerPilot can work out, with its own settings (battery, shares, edited currents)
    let est = {}, estNote = '';
    const estimate = () => { est = {}; if (typeof PowerPilot === 'undefined') { estNote = 'PowerPilot is not loaded: type the powers.'; return; }
      try { const M = PowerPilot.model(D, P.pins, P.partText, P.settings('power')); est = partPowers(M, D, { state: s.state, shares: PowerPilot.shares(M.shares) }); estNote = ''; } catch (e) { estNote = 'PowerPilot could not read this design: type the powers.'; } };
    const powerOf = p => { const u = s.power[p.ref]; if (u != null && isFinite(+u) && +u >= 0) return { power: +u / 1000, from: 'you', how: 'typed here' }; const e = est[p.ref]; return e ? { power: e.w, from: 'PowerPilot', how: e.how, reg: e.reg } : { power: 0, from: 'none', how: '' }; };
    const run = c => { const parts = Mo.parts.map(p => Object.assign({}, p, powerOf(p))), f = solve(Mo.board, Mo.copper, parts.map(p => ({ box: p.box, w: p.power })), { h: AIR[c.air].h }), set = Object.assign({}, s, { ambient: c.ambient });
      return { F: f, parts, rows: assess(parts, f, set, { vias: Mo.vias, tracks: Mo.tracks }), set }; };
    const airOpts = v => Object.keys(AIR).map(k => `<option value="${k}"${k === v ? ' selected' : ''}>${AIR[k].name} (${AIR[k].h} W/m²·K)</option>`).join('');
    root.innerHTML = `<div class="pilot-side">
      <div class="card"><h3>Conditions</h3>
        <div class="field"><label>Air temperature (°C)</label><input id="tpAmb" class="n" inputmode="decimal"></div>
        <div class="field"><label>Air around the board</label><select id="tpAir"></select></div>
        <div class="field"><label>Device state</label><select id="tpState">${Object.keys(STATES).map(k => `<option value="${k}">${STATES[k]}</option>`).join('')}</select></div>
        <p class="note">The state picks which currents of PowerPilot are used. Heat follows the average over minutes, so "Average over time" fits a device that sleeps most of the time.</p></div>
      <div class="card"><h3>Limits (°C)</h3>
        <div class="field"><label>Board under a part</label><input id="tpLb" class="n" inputmode="decimal"></div>
        <div class="field"><label>Inside a part (junction)</label><input id="tpLj" class="n" inputmode="decimal"></div>
        <div class="field"><label>Electrolytic capacitors</label><input id="tpLc" class="n" inputmode="decimal"></div>
        <div class="field"><label>Batteries</label><input id="tpLbat" class="n" inputmode="decimal"></div>
        <label class="small" style="display:flex;gap:6px;align-items:center;margin-top:6px"><input type="checkbox" id="tpSkin"> Worn on the skin: flag any spot above <input id="tpLs" class="n" style="width:48px" inputmode="decimal"> °C</label></div>
      <div class="card"><h3>About</h3><p class="note">This is an estimate in 2D, good to about ±20 %. It is not an airflow (CFD) simulation. The board hangs alone in the air: no enclosure walls, no neighbouring boards and no heat sinks are in the sum. The enclosure option only lowers how well the air cools.</p>
        <p class="note">Heat spreads through the copper that is really on the board (tracks, pours, pads, inner planes) and leaves from both faces. The inside temperature of a part uses a typical figure for its package: check the datasheet for parts near a limit.</p>
        <p class="note" id="tpGrid"></p></div></div>
      <div class="pilot-main"><div id="tpKpi"></div>
        <div class="card"><h3>Temperature map</h3>
          <div class="row" style="gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:8px"><b class="small">What if</b><span class="small">air at <input id="tpWa" class="n" style="width:56px" inputmode="decimal"> °C</span><select id="tpWair"></select><button id="tpKeep">Keep these</button><button id="tpBack">Back</button></div>
          <p class="note" id="tpWhat" style="margin-top:0"></p>
          <canvas id="tpMap" style="display:block;max-width:100%;height:auto;cursor:crosshair;touch-action:none"></canvas>
          <div id="tpScale" style="max-width:720px;margin-top:8px"></div>
          <div class="small muted" id="tpRead" style="min-height:1.4em;margin-top:4px;font-variant-numeric:tabular-nums">Move over the map to read the temperature.</div></div>
        <div class="card"><h3>Parts, hottest first</h3><div id="tpParts" style="overflow-x:auto"></div></div>
        <div class="card"><h3>What to do</h3><div id="tpFind"></div></div></div>`;
    const $ = q => root.querySelector(q), T = v => rd(v, 1);
    function fill() {
      $('#tpAmb').value = s.ambient; $('#tpAir').innerHTML = airOpts(s.air); $('#tpState').value = s.state; $('#tpLb').value = s.limitBoard; $('#tpLj').value = s.limitJunction; $('#tpLc').value = s.limitCap; $('#tpLbat').value = s.limitBattery; $('#tpSkin').checked = !!s.skin; $('#tpLs').value = s.skinLimit;
      $('#tpWa').value = what.ambient; $('#tpWair').innerHTML = airOpts(what.air);
    }
    function draw() {
      const trial = what.ambient !== s.ambient || what.air !== s.air, r = run(what); F = r.F; rows = r.rows; base = trial ? run(s) : null;
      const st = stats(F), amb = what.ambient, hot = rows.find(x => x.power > 0) || rows[0], total = rows.reduce((a, x) => a + x.power, 0), bad = rows.filter(x => x.level === 'bad').length, rg = range(F, amb);
      $('#tpKpi').innerHTML = `<div class="kpis"><div class="kpi"><b>${T(amb + st.max)} °C</b><span>hottest spot${st.at && st.max > 0.05 ? ` at (${st.at[0]}, ${st.at[1]}) mm` : ''}</span></div>
        <div class="kpi"><b>${hot ? esc(hot.ref) + ' · ' + T(hot.board) + ' °C' : '–'}</b><span>hottest part${hot && hot.power > 0 ? `, about ${T(hot.junction)} °C inside` : ''}</span></div>
        <div class="kpi"><b>${T(amb + st.mean)} °C</b><span>average of the board (${T(st.mean)} °C above the air)</span></div>
        <div class="kpi"><b>${mW(total)}</b><span>turned into heat by ${rows.filter(x => x.power > 0).length} parts</span></div>
        <div class="kpi"><b class="${bad ? 'bad' : 'good'}">${bad || '✓'}</b><span>${bad ? 'part' + (bad > 1 ? 's' : '') + ' above the limit' : 'no part above its limit'}</span></div></div>`;
      $('#tpWhat').textContent = trial ? `Shown: air at ${amb} °C, ${AIR[what.air].name.toLowerCase()}. Hottest spot ${T(amb + st.max)} °C, ${T(Math.abs(amb + st.max - (s.ambient + stats(base.F).max)))} °C ${amb + st.max >= s.ambient + stats(base.F).max ? 'more' : 'less'} than with your conditions (${s.ambient} °C, ${AIR[s.air].name.toLowerCase()}). "Keep these" makes them the conditions of the design.` : 'Change the air temperature or the air here to see the map for another case. Nothing is saved until you press "Keep these".';
      $('#tpKeep').disabled = !trial; $('#tpBack').disabled = !trial;
      drawMap($('#tpMap'), F, r.parts, { ambient: amb, range: rg });
      $('#tpScale').innerHTML = `<div style="height:12px;border-radius:3px;background:linear-gradient(90deg,${STOPS.map(c => `rgb(${c.join(',')})`).join(',')})"></div><div class="small muted" style="display:flex;justify-content:space-between"><span>${rg[0]} °C</span><span>${T((rg[0] + rg[1]) / 2)} °C</span><span>${rg[1]} °C</span></div>`;
      $('#tpGrid').textContent = `This board: ${F.n} cells of ${rd(F.gx, 2)} × ${rd(F.gy, 2)} mm, ${Mo.layers} copper layer${Mo.layers > 1 ? 's' : ''}, ${rd(Mo.board.thickness, 2)} mm thick, solved in ${Math.round(F.ms)} ms. Heat in ${mW(F.heatIn)}, heat out ${mW(F.heatOut)}.`;
      const list = showAll ? rows : rows.slice(0, 40), cls = { bad: 'bad', warn: 'warn' };
      $('#tpParts').innerHTML = `<table class="pt"><tr><th>Part</th><th>Package</th><th class="num">Power (mW)</th><th>From</th><th class="num">Board</th><th class="num">Case</th><th class="num">Inside</th><th class="num">Limit</th></tr>${list.map(x => `<tr><td><b>${esc(x.ref)}</b> <span class="muted small">${esc(x.what)}</span></td><td class="small">${esc(x.pkg)}</td>
        <td class="num"><input class="n" style="width:70px" data-pw="${esc(x.ref)}" value="${x.set || x.power > 0 ? +(x.power * 1e3).toPrecision(4) : ''}" placeholder="0" inputmode="decimal"></td>
        <td class="small${x.from === 'none' ? ' muted' : ''}" title="${esc(x.how)}">${x.from === 'you' ? 'typed' + (est[x.ref] ? ` <a href="#" data-reset="${esc(x.ref)}" title="Back to the figure of PowerPilot">reset</a>` : '') : x.from === 'PowerPilot' ? 'PowerPilot: ' + esc(x.how) : 'no power set'}</td>
        <td class="num ${cls[x.level] || ''}">${T(x.board)} °C</td><td class="num">${x.power > 0 ? T(x.case) + ' °C' : '–'}</td><td class="num ${x.limitJ != null && x.junction > x.limitJ ? 'bad' : ''}">${x.power > 0 ? T(x.junction) + ' °C' : '–'}</td><td class="num small muted">${x.limit}${x.limitJ != null && x.power > 0 ? ' / ' + x.limitJ : ''} °C</td></tr>`).join('')}</table>
        ${rows.length > list.length ? `<div class="row" style="margin-top:8px"><button id="tpAll">Show all ${rows.length} parts</button></div>` : ''}
        <p class="note">Board: the hottest spot of the board under the part. Case and inside: board + power × a typical figure for the package. Limit: board, and inside for parts that make heat. ${esc(estNote)}</p>`;
      const Fd = findings(rows, F, r.set, {});
      $('#tpFind').innerHTML = Fd.map(x => `<p class="${x.level === 'bad' ? 'bad' : x.level === 'warn' ? 'warn' : x.level === 'good' ? 'good' : 'muted'}" style="margin:4px 0">${x.level === 'bad' || x.level === 'warn' ? '⚠ ' : x.level === 'good' ? '✓ ' : ''}${esc(x.text)}</p>`).join('') + '<p class="note">Build one board and measure the hot parts before you trust a figure close to a limit.</p>';
    }
    const onMove = e => {
      const cv = $('#tpMap'); if (!F || e.target !== cv) return; const b = cv.getBoundingClientRect(), x = F.x0 + (e.clientX - b.left) / b.width * F.nx * F.gx, y = F.y0 + (e.clientY - b.top) / b.height * F.ny * F.gy, v = at(F, x, y);
      const p = rows.find(r => x >= r.box[0] && x <= r.box[2] && y >= r.box[1] && y <= r.box[3]);
      $('#tpRead').textContent = v == null ? 'Off the board.' : `(${rd(x, 1)}, ${rd(y, 1)}) mm: ${T(what.ambient + v)} °C, ${T(v)} °C above the air${p ? ` · ${p.ref}${p.power > 0 ? `, ${mW(p.power)}, about ${T(p.junction)} °C inside` : ''}` : ''}`;
    };
    const onChange = e => {
      const t = e.target, v = P.parseValue(t.value), okT = isFinite(v) && v > -60 && v < 400;
      if (t.dataset.pw != null) { const ref = t.dataset.pw, x = parseFloat(String(t.value).replace(',', '.')); if (String(t.value).trim() === '') delete s.power[ref]; else if (isFinite(x) && x >= 0) s.power[ref] = x; }
      else if (t.id === 'tpAmb' && okT) { s.ambient = v; what.ambient = v; } else if (t.id === 'tpAir') { s.air = t.value; what.air = t.value; } else if (t.id === 'tpState') { s.state = t.value; estimate(); }
      else if (t.id === 'tpLb' && okT) s.limitBoard = v; else if (t.id === 'tpLj' && okT) s.limitJunction = v; else if (t.id === 'tpLc' && okT) s.limitCap = v; else if (t.id === 'tpLbat' && okT) s.limitBattery = v; else if (t.id === 'tpLs' && okT) s.skinLimit = v; else if (t.id === 'tpSkin') s.skin = t.checked;
      else if (t.id === 'tpWa') { if (okT) what.ambient = v; fill(); draw(); return; } else if (t.id === 'tpWair') { what.air = t.value; draw(); return; }
      else return;
      save(); fill(); draw();
    };
    const onClick = e => {
      const t = e.target;
      if (t.id === 'tpKeep') { s.ambient = what.ambient; s.air = what.air; save(); } else if (t.id === 'tpBack') { what.ambient = s.ambient; what.air = s.air; }
      else if (t.id === 'tpAll') showAll = true; else if (t.dataset.reset != null) { e.preventDefault(); delete s.power[t.dataset.reset]; save(); }
      else return;
      fill(); draw();
    };
    root.addEventListener('change', onChange); root.addEventListener('click', onClick); root.addEventListener('pointermove', onMove);
    estimate(); fill(); draw();
    return () => { const pending = !!timer; clearTimeout(timer); if (pending) P.saveSettings('thermal', s); root.removeEventListener('change', onChange); root.removeEventListener('click', onClick); root.removeEventListener('pointermove', onMove); };
  }
  return { grid, copperMap, solve, at, under, stats, regulatorPower, partPowers, pkgOf, kindOf, assess, findings, fromDesign, colour, range, drawMap, open, AIR, DEF, PACKAGES, K_CU, K_FR4, OZ };
})();
if (typeof Pilots !== 'undefined') Pilots.register({ id: 'thermal', name: 'ThermalPilot', icon: '🌡', blurb: 'Temperature map of the board from the part powers',
  long: 'Works out how warm the board and its parts get: the power of every part, spread through the copper that is really there, cooled by the air. Shows a temperature map, flags parts above their limit and says what to do. An estimate in 2D, not an airflow simulation.', open: ThermalPilot.open });
if (typeof module !== 'undefined') module.exports = ThermalPilot;
