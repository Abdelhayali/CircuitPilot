'use strict';
// SignalPilot: signal and power checks on the tracks of the open board. It answers: does a track have the impedance its signal
// needs (USB, antenna, CAN, Ethernet), are the two tracks of a pair and the tracks of a bus the same length, does every fast
// track have ground copper under it all the way, do tracks run side by side close enough to disturb each other, and do the
// supply tracks carry their current without losing too much voltage. Every number is a closed-form estimate from the board
// (typically within 10 % of a field solver for the impedance), not a field solver.
//   stackup     2 layers: top, 1.6 mm FR-4, bottom. 4 layers: top, 0.2 mm prepreg, In1, core, In2, 0.2 mm prepreg, bottom (as JLCPCB
//               builds them). FR-4 εr 4.5; 1 oz copper = 0.035 mm (inner layers of a 4-layer board 0.5 oz). All can be changed.
//   microstrip  (outer layer over a plane) Hammerstad and Jensen, "Accurate models for microstrip computer-aided design", IEEE
//               MTT-S 1980, with the strip thickness as extra width (Wheeler / Bahl); the same case as IPC-2141A section 4.2.1
//   stripline   (inner layer between two planes) IPC-2141A for narrow strips, Cohn 1954 for wide ones; the IPC-2141A formula for a
//               strip that is not in the middle; one plane only: IPC-2141A embedded microstrip
//   pairs       IPC-2141A edge-coupled: Zdiff = 2 Z0 (1 − 0.48 e^(−0.96 s/h)) microstrip, 2 Z0 (1 − 0.347 e^(−2.9 s/b)) stripline
//   delay       √εeff / c, c = 299.79 mm/ns (about 6 ps/mm on an outer layer, 7 ps/mm inside)
//   long track  its delay is more than 1/6 of the rise time of the signal: from there on the impedance matters
//   crosstalk   backward coupling 1 / (1 + (D/h)²), D centre to centre, h height over the plane (H. Johnson, High-Speed Digital
//               Design, 1993, ch. 5), times 2 × coupled delay / rise time while that is below 1
//   resistance  R = ρ L / (w t), copper ρ = 17.2 nΩ·m at 20 °C; a via is a tube of 25 µm plating
//   capacity    IPC-2221: I = k ΔT^0.44 A^0.725 (A in mil², k = 0.048 outer, 0.024 inner layers), for a 10 °C rise
// The data it reads: design.pcb.traces [{ net, layer 'F' | 'B' | 'In1' | 'In2', w, pts }], .vias [{ net, x, y, d, drill, span }],
// .pours [{ net, layer, whole | pts, clip }], .keepouts, design.rules (layers, copperOz, clearance), design.nets, and the pads
// of the placed parts (h.pads; in the app from Pcb.padsOf). A 4-layer board has a plane on In1 (ground) and In2 (supply).
// Where there is copper: in the app the filled shape of every pour (Pcb.pourRaster); for the inner planes, and without the app,
// the simpler test: inside the outline of the pour, outside the keep-outs, and clear of the tracks, vias and pads of other nets.
// Pure functions (microstrip, stripline, diffZ, widthFor, stackup, netClass, pairs, groups, lengths, analyse, svg …) are tested
// by tools/test_signalpilot.mjs; open() is the screen.
const SignalPilot = (() => {
  const C0 = 299.792458, RHO = 1.72e-5, OZ = 0.035, PLATE = 0.025;            // mm/ns · Ω·mm · mm of copper per oz · via plating mm
  const DEF = { er: 4.5, thickness: 0, oz: 0, ozInner: 0.5, prepreg: 0.2, tol: 10, rise: { usb: 1, eth: 1, lvds: 1, can: 1, rf: 1, bus: 1, other: 1 }, pairLimit: 0.15, groupLimit: 5, gapMin: 0.5, viaDist: 2,
    xtalkLen: 5, xtalkMax: 5, loadA: 0.1, viaA: 1, dropMax: 3, decapDist: 3, tempRise: 10, targets: {}, groups: [], loads: {}, sources: {} };
  const CLASSES = { usb: 'USB', eth: 'Ethernet', lvds: 'LVDS / MIPI', can: 'CAN', rf: 'antenna / RF', bus: 'bus', other: 'other' };
  const LAYER = { F: 'top', B: 'bottom', In1: 'inner 1', In2: 'inner 2' };
  const pos = (v, d) => { const n = +v; return isFinite(n) && n > 0 ? n : d; }, rd = (v, n = 2) => +(+v).toFixed(n);
  const isGnd = x => /^(GND|AGND|DGND|PGND|GNDA|GNDD|VSS|0V)$/i.test(x || '');
  const isPwr = x => !!x && (isGnd(x) || /^[+-]?\d+(\.\d+)?V\d*$/i.test(x) || /^\+/.test(x) || /^(VCC|VDD|VEE|VBAT|VBUS|VIN|VSYS|VMOT|AVCC|AVDD|DVDD|V\+|V-|3V3|5V)$/i.test(x));     // as PowerPilot
  const PASSIVE_REF = /^(J|P|CN|SW|S|Y|X|D|C|R|L|F|FB|TP|BT|H|MH|ANT|E)\d/i;
  function railVolts(n) { const s = String(n || '').toUpperCase().replace(/^\+/, ''); let m = /^(\d+)V(\d+)$/.exec(s); if (m) return parseFloat(m[1] + '.' + m[2]); m = /^(-?\d+(?:\.\d+)?)V$/.exec(s); return m ? parseFloat(m[1]) : s === 'VBUS' ? 5 : null; }
  function settings(s) { const o = Object.assign({}, DEF, s || {}); o.rise = Object.assign({}, DEF.rise, (s && s.rise) || {}); for (const k of ['targets', 'loads', 'sources']) o[k] = Object.assign({}, (s && s[k]) || {}); o.groups = ((s && s.groups) || []).slice(); return o; }

  // ---------- the formulas ----------
  // a strip in air over a plane, u = width / height (Hammerstad and Jensen, eq. 1 and 2); 59.96 = η0 / 2π
  const zAir = u => 59.9585 * Math.log((6 + (2 * Math.PI - 6) * Math.exp(-Math.pow(30.666 / u, 0.7528))) / u + Math.sqrt(1 + 4 / (u * u)));
  // the share of the field that is in the board: the effective εr (Hammerstad and Jensen, eq. 3 to 5)
  function msEeff(u, er) { const a = 1 + Math.log((Math.pow(u, 4) + (u / 52) * (u / 52)) / (Math.pow(u, 4) + 0.432)) / 49 + Math.log(1 + Math.pow(u / 18.1, 3)) / 18.7, b = 0.564 * Math.pow((er - 0.9) / (er + 3), 0.053); return (er + 1) / 2 + (er - 1) / 2 * Math.pow(1 + 10 / u, -a * b); }
  // the strip thickness t acts as a little extra width (Wheeler; Bahl and Garg 1977)
  const wEff = (w, h, t) => w + (t > 0 ? t / Math.PI * (1 + Math.log(w / h > 1 / (2 * Math.PI) ? 2 * h / t : 4 * Math.PI * w / t)) : 0);
  // a track of width w on an outer layer, h above its plane. cover > 0: with board material over it too (IPC-2141A embedded
  // microstrip: εeff = εr (1 − e^(−1.55 (h + cover) / h))). -> { z0 Ω, eeff, delay ps/mm }
  function microstrip(w, h, t = 0.035, er = 4.5, cover = 0) {
    if (!(w > 0 && h > 0 && er >= 1)) return null;
    const u = Math.max(0.01, wEff(w, h, t)) / h, eeff = cover > 0 ? Math.max(msEeff(u, er), er * (1 - Math.exp(-1.55 * (h + cover) / h))) : msEeff(u, er), z0 = zAir(u) / Math.sqrt(eeff);
    return z0 > 0 ? { z0, eeff, delay: Math.sqrt(eeff) / C0 * 1000, kind: cover > 0 ? 'embedded' : 'microstrip' } : null;
  }
  // a track inside the board, h1 below the plane above it and h2 above the plane below it
  function stripline(w, h1, h2, t = 0.0175, er = 4.5) {
    if (!(w > 0 && h1 > 0 && h2 > 0 && er >= 1)) return null;
    const lo = Math.min(h1, h2), hi = Math.max(h1, h2), b = h1 + h2 + t, se = Math.sqrt(er); let z0;
    if (hi - lo > 0.1 * hi) z0 = 80 / se * Math.log(1.9 * (2 * lo + t) / (0.8 * w + t)) * (1 - lo / (4 * hi));        // off-centre (IPC-2141A)
    else if (w / (b - t) < 0.35) z0 = 60 / se * Math.log(4 * b / (0.67 * Math.PI * (0.8 * w + t)));                      // narrow (IPC-2141A)
    else { const k = 1 / (1 - t / b), cf = (2 * k * Math.log(k + 1) - (k - 1) * Math.log(k * k - 1)) / Math.PI; z0 = 94.15 / (se * (w / b * k + cf)); }   // wide (Cohn)
    return z0 > 0 ? { z0, eeff: er, delay: se / C0 * 1000, kind: 'stripline', b } : null;
  }
  // two tracks of one pair with the gap s between their edges (IPC-2141A, edge-coupled)
  const diffZ = (z0, s, h, kind = 'microstrip', b = 0) => kind === 'stripline' ? 2 * z0 * (1 - 0.347 * Math.exp(-2.9 * s / (b || 2 * h))) : 2 * z0 * (1 - 0.48 * Math.exp(-0.96 * s / h));
  // the width at which f(w) (an impedance, which falls as the track gets wider) equals the target; null when no width does
  function widthFor(target, f, lo = 0.03, hi = 60) {
    const at = w => { const z = f(w); return z == null || !isFinite(z) ? null : z; }, zl = at(lo), zh = at(hi);
    if (zl == null || zh == null || target > zl || target < zh) return null;
    for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2, z = at(m); if (z == null) return null; if (z > target) lo = m; else hi = m; }
    return (lo + hi) / 2;
  }
  // resistance of a straight piece of track (Ω); how much current a track carries for a temperature rise (A, IPC-2221); and back
  const trackR = (len, w, t = 0.035) => RHO * len / (w * t);
  const capacity = (w, t = 0.035, rise = 10, inner = false) => (inner ? 0.024 : 0.048) * Math.pow(rise, 0.44) * Math.pow(w * t * 1550.0031, 0.725);
  const widthForCurrent = (amps, t = 0.035, rise = 10, inner = false) => Math.pow(amps / ((inner ? 0.024 : 0.048) * Math.pow(rise, 0.44)), 1 / 0.725) / 1550.0031 / t;
  const viaR = (len, drill) => RHO * len / (Math.PI * (pos(drill, 0.3) + PLATE) * PLATE);

  // ---------- the board ----------
  // D: the design; s: the settings; h: { rules, thickness, planes } from the app when it runs there
  function stackup(D, s = {}, h = {}) {
    const R = h.rules || D.rules || {}, P = D.pcb || {}, flex = P.flex, inner = (P.traces || []).some(t => /^In/.test(t.layer));
    const n = [1, 2, 4].includes(+R.layers) ? +R.layers : inner ? 4 : 2, th = pos(s.thickness, pos(h.thickness, flex && flex.on ? pos(flex.thickness, 0.12) : 1.6)), oz = pos(s.oz, pos(R.copperOz, 1)), ozIn = pos(s.ozInner, 0.5);
    const pre = Math.min(pos(s.prepreg, 0.2), th / 3), order = n === 4 ? ['F', 'In1', 'In2', 'B'] : n === 1 ? ['F'] : ['F', 'B'], z = n === 4 ? { F: 0, In1: pre, In2: th - pre, B: th } : { F: 0, B: th };
    return { layers: n, thickness: th, er: Math.max(1, pos(s.er, 4.5)), oz, ozInner: ozIn, prepreg: pre, core: n === 4 ? rd(th - 2 * pre, 3) : th, order, z, t: l => (/^In/.test(l) ? ozIn : oz) * OZ };
  }
  // the layers that hold a copper area a signal can use as its return path: { layer: { net, plane } }
  function refLayers(D, st, h = {}) {
    const out = {}, nets = D.nets || {}, cnt = n => (nets[n] || []).length, names = Object.keys(nets);
    if (st.layers === 4) { const gnd = names.filter(isGnd).sort((a, b) => cnt(b) - cnt(a))[0] || null, pw = names.filter(n => isPwr(n) && !isGnd(n)).sort((a, b) => cnt(b) - cnt(a))[0] || gnd;
      const pm = h.planes || Object.assign({ In1: gnd, In2: pw }, ((h.rules || D.rules || {}).planes) || {}); for (const l of ['In1', 'In2']) if (pm[l]) out[l] = { net: pm[l], plane: true }; }
    for (const p of (D.pcb && D.pcb.pours) || []) if (p && isPwr(p.net) && st.order.includes(p.layer) && (!out[p.layer] || (isGnd(p.net) && !isGnd(out[p.layer].net)))) out[p.layer] = { net: p.net, plane: false };
    return out;
  }
  // the copper area nearest to a layer: { layer, net, h, other (inner layers: the one on the other side) }
  function refOf(layer, st, RL) {
    const c = st.order.filter(l => l !== layer && RL[l]).map(l => ({ layer: l, net: RL[l].net, h: Math.abs(st.z[l] - st.z[layer]), above: st.z[l] < st.z[layer] })).sort((a, b) => a.h - b.h);
    if (!c.length || !(c[0].h > 0)) return null;
    return Object.assign({}, c[0], { other: (/^In/.test(layer) && c.find(x => x.above !== c[0].above)) || null });
  }
  // impedance of a track of width w on a layer; with gap: of a pair. null when there is no copper area to refer to
  function trackZ(w, layer, st, ref, gap) {
    if (!ref) return null;
    const t = st.t(layer), inner = /^In/.test(layer), r = inner && ref.other ? stripline(w, ref.h, ref.other.h, t, st.er) : microstrip(w, ref.h, t, st.er, inner ? Math.max(0.01, Math.min(st.z[layer], st.thickness - st.z[layer])) : 0);
    if (!r) return null;
    return Object.assign(r, { h: ref.h, zdiff: gap != null ? diffZ(r.z0, Math.max(0, gap), ref.h, r.kind, r.b) : null });
  }

  // ---------- names ----------
  // what a net is, by its name: { cls, z (Ω), diff } or null
  function netClass(name) {
    const n = String(name || '').toUpperCase();
    if (/USB.*(D[PMN+\-−]|_[PN])\d*$/.test(n) || /^(USB_?)?D[PM+\-−]$/.test(n)) return { cls: 'usb', z: 90, diff: true };
    if (/CAN.?[HL]$|CAN.*_[PN]$/.test(n)) return { cls: 'can', z: 120, diff: true };
    if (/LVDS|MIPI|CSI|DSI|HDMI|TMDS/.test(n)) return { cls: 'lvds', z: 100, diff: true };
    if (/ETH|MDI|^(TX|RX|TD|RD|TPO|TPI)D?_?[PN+\-−]\d*$/.test(n)) return { cls: 'eth', z: 100, diff: true };
    if (/(^|[^A-Z])(ANT|RF|RFIO|RF_?IN|RF_?OUT|SMA|UFL)([^A-Z]|$)|ANTENNA|50R|50OHM/.test(n)) return { cls: 'rf', z: 50, diff: false };
    return null;
  }
  // the two nets of a pair, found by their names: _P / _N, + / −, DP / DM, D+ / D−, CANH / CANL. -> [{ name, p, n }]
  function pairs(names) {
    const set = new Set(names), out = [], used = new Set(), same = (c, to) => (c === c.toLowerCase() ? to.toLowerCase() : to);
    const RULES = [[/^(.+?)(\+)(\d*)$/, ['-', '−']], [/^(.*D)(P)(\d*)$/i, ['M']], [/^(.+?[_.\-]|.{2,})(P)(\d*)$/i, ['N']], [/^(.*CAN.*)(H)()$/i, ['L']]];
    for (const a of names) { if (used.has(a) || isPwr(a)) continue;
      for (const [re, alts] of RULES) { const m = re.exec(a); if (!m) continue; const b = alts.map(x => m[1] + same(m[2], x) + m[3]).find(x => set.has(x) && !used.has(x) && x !== a); if (!b) continue;
        used.add(a); used.add(b); out.push({ name: (m[1].replace(/[_.\-]$/, '') + m[3]) || a, p: a, n: b }); break; } }
    return out;
  }
  // nets that belong together and should be the same length, by their names: D0…D7, SD card lines, MIPI lanes. -> [{ name, nets, auto }]
  function groups(names) {
    const by = {}, out = [], has = new Set(names);
    for (const n of names) { const m = /^(.*?)(\d+)$/.exec(n); if (m && /(^|[_.])(D|DQ|DATA|DAT|A|ADDR|AD|IO)$/i.test(m[1])) (by[m[1]] = by[m[1]] || []).push(n); }
    for (const [base, list] of Object.entries(by)) { if (list.length < 3) continue; const pre = base.replace(/(D|DAT|DATA)$/i, ''), more = /SD|MMC/i.test(base) ? ['CLK', 'CMD', 'clk', 'cmd'].map(x => pre + x).filter(x => has.has(x)) : [];
      out.push({ name: base + "0 to " + base + (list.length - 1), nets: list.sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).concat(more), auto: true }); }
    const mipi = names.filter(n => /MIPI|CSI|DSI/i.test(n) && !isPwr(n)); if (mipi.length >= 4) out.push({ name: 'MIPI lanes', nets: mipi, auto: true });
    return out;
  }

  // ---------- geometry ----------
  function ptSeg(p, a, b) { const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy, t = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0; return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy); }
  function inPoly(x, y, pts) { let c = false; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) { const a = pts[i], b = pts[j]; if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; }
  const tracksOf = D => ((D.pcb && D.pcb.traces) || []).filter(t => t && t.net && !t.coupon && (t.pts || []).length > 1 && t.w > 0);
  const viasOf = D => ((D.pcb && D.pcb.vias) || []).filter(v => v && v.net && !v.coupon);
  const viaLayers = (v, st) => { if (!v.span) return st.order; const a = st.order.indexOf(v.span[0]), b = st.order.indexOf(v.span[1]); return a < 0 || b < 0 ? st.order : st.order.slice(Math.min(a, b), Math.max(a, b) + 1); };
  // every straight piece of every track: [{ net, layer, w, a, b, len }]
  function segments(tracks) { const out = []; for (const t of tracks) for (let i = 0; i + 1 < t.pts.length; i++) { const a = t.pts[i], b = t.pts[i + 1], len = Math.hypot(b[0] - a[0], b[1] - a[1]); if (len > 1e-6) out.push({ net: t.net, layer: t.layer, w: +t.w, a, b, len, t }); } return out; }
  // per net: track length, vias, and the widths and layers it uses (longest first)
  function lengths(D, st) {
    const out = {}, get = n => out[n] || (out[n] = { len: 0, vias: 0, viaLen: 0, rows: [], segs: [] }), rows = {};
    for (const g of segments(tracksOf(D))) { const x = get(g.net), k = g.net + '|' + g.layer + '|' + g.w; x.len += g.len; x.segs.push(g); if (!rows[k]) x.rows.push(rows[k] = { layer: g.layer, w: g.w, len: 0 }); rows[k].len += g.len; }
    for (const v of viasOf(D)) if (out[v.net]) out[v.net].vias++;
    for (const x of Object.values(out)) { x.rows.sort((a, b) => b.len - a.len); const zs = x.rows.map(r => st.z[r.layer]).filter(v => v != null); x.viaLen = x.vias && zs.length ? x.vias * (Math.max(...zs) - Math.min(...zs)) : 0; }
    return out;
  }
  // the pads of the placed parts: from the app (h.pads), else one point per pin at the centre of its part
  function padsOf(D, h = {}) {
    if (h.pads) return h.pads;
    const by = {}, out = []; for (const c of D.components || []) by[c.ref] = c;
    for (const [net, keys] of Object.entries(D.nets || {})) for (const key of keys || []) { const ref = key.slice(0, key.lastIndexOf('.')), c = by[ref]; if (c && c.pcb && c.pcb.x != null) out.push({ key, ref, net, x: c.pcb.x, y: c.pcb.y, w: 0.6, h: 0.6, layer: c.pcb.side === 'B' || c.pcb.side === 'bottom' ? 'B' : 'F', rough: true }); }
    return out;
  }
  // is there copper at a point of a reference layer? -> a function (layer, x, y) with .method 'filled' or 'outline'
  function copperTest(D, st, RL, h = {}) {
    const P = D.pcb || {}, R = h.rules || D.rules || {}, cl0 = pos(R.pourClearance, pos(R.clearance, 0.2)), B = D.board || {}, bp = h.boardPoly || [[0, 0], [+B.w || 0, 0], [+B.w || 0, +B.h || 0], [0, +B.h || 0]], kos = h.keepouts || P.keepouts || [], pads = padsOf(D, h).filter(p => !p.rough), per = {}, CELL = 2;
    const koOn = (k, l) => k.pours !== false && k.pts && k.pts.length > 2 && (/^In/.test(l) ? k.layer === 'all' || k.layer === 'inner' || k.layer === l : !k.layer || k.layer === 'both' || k.layer === 'all' || k.layer === l);
    const of = layer => { if (per[layer]) return per[layer];
      const grid = new Map(), put = o => { for (let gx = Math.floor((o.box[0] - 1) / CELL); gx <= Math.floor((o.box[2] + 1) / CELL); gx++) for (let gy = Math.floor((o.box[1] - 1) / CELL); gy <= Math.floor((o.box[3] + 1) / CELL); gy++) { const k = gx * 100003 + gy; let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(o); } };
      for (const g of segments(tracksOf(D))) if (g.layer === layer) put({ net: g.net, a: g.a, b: g.b, r: g.w / 2, box: [Math.min(g.a[0], g.b[0]) - g.w, Math.min(g.a[1], g.b[1]) - g.w, Math.max(g.a[0], g.b[0]) + g.w, Math.max(g.a[1], g.b[1]) + g.w] });
      for (const v of viasOf(D)) if (viaLayers(v, st).includes(layer)) { const r = pos(v.d, 0.6) / 2; put({ net: v.net, a: [v.x, v.y], b: [v.x, v.y], r, box: [v.x - r, v.y - r, v.x + r, v.y + r] }); }
      for (const p of pads) if (p.drill || (p.layer || 'F') === layer) { const r = Math.max(pos(p.w, 0.5), pos(p.h, 0.5)) / 2; put({ net: p.net, a: [p.x, p.y], b: [p.x, p.y], r, box: [p.x - r, p.y - r, p.x + r, p.y + r] }); }
      return per[layer] = { grid, kos: kos.filter(k => koOn(k, layer)), pours: (P.pours || []).filter(p => p && p.layer === layer && isPwr(p.net)).sort((a, b) => Number(isGnd(b.net)) - Number(isGnd(a.net))), plane: RL[layer] && RL[layer].plane ? RL[layer].net : null }; };
    // the simpler test: clear of everything that is not of this net, by the pour clearance
    const clear = (L, net, x, y, cl) => { if (!inPoly(x, y, bp)) return false; for (const k of L.kos) if (inPoly(x, y, k.pts)) return false;
      for (const o of L.grid.get(Math.floor(x / CELL) * 100003 + Math.floor(y / CELL)) || []) if (o.net !== net && ptSeg([x, y], o.a, o.b) < o.r + cl) return false; return true; };
    const inPour = (p, x, y) => { const c = p.clip || {}; if ((c.x_min != null && x < c.x_min) || (c.x_max != null && x > c.x_max) || (c.y_min != null && y < c.y_min) || (c.y_max != null && y > c.y_max)) return false; return p.whole || !p.pts ? true : inPoly(x, y, p.pts); };
    let filled = 0, simple = 0;
    const f = (layer, x, y) => { const L = of(layer);
      if (L.plane) { simple++; return clear(L, L.plane, x, y, cl0); }
      for (const p of L.pours) { const q = h.filled ? h.filled(p, x, y) : null; if (q != null) { filled++; if (q) return true; continue; } simple++; if (inPour(p, x, y) && clear(L, p.net, x, y, pos(p.clearance, cl0))) return true; }
      return false; };
    Object.defineProperty(f, 'method', { get: () => (filled && !simple ? 'filled' : filled ? 'mixed' : 'outline') });
    return f;
  }

  // ---------- the checks ----------
  // the gap between the two tracks of a pair: the gap they run at, and the share of the length where they are further apart
  function pairGap(A, B) {
    const d = []; let tot = 0;
    for (const a of A) { const n = Math.max(1, Math.ceil(a.len / 0.25)); for (let i = 0; i < n; i++) { const t = (i + 0.5) / n, p = [a.a[0] + (a.b[0] - a.a[0]) * t, a.a[1] + (a.b[1] - a.a[1]) * t]; let best = Infinity;
      for (const b of B) if (b.layer === a.layer) best = Math.min(best, ptSeg(p, b.a, b.b) - (a.w + b.w) / 2); d.push({ g: best, l: a.len / n, p, a }); tot += a.len / n; } }
    const fin = d.filter(x => isFinite(x.g)).map(x => Math.max(0, x.g)).sort((x, y) => x - y); if (!fin.length || !tot) return null;
    const gap = Math.max(0.01, fin[Math.floor(fin.length / 4)]), lim = 1.5 * gap + 0.05, far = d.filter(x => !(x.g <= lim)), by = {};
    for (const x of d) if (x.g <= lim) by[x.a.layer + '|' + x.a.w] = (by[x.a.layer + '|' + x.a.w] || 0) + x.l;
    const main = Object.keys(by).sort((a, b) => by[b] - by[a])[0] || (A[0].layer + '|' + A[0].w);
    return { gap, max: fin[fin.length - 1], apart: far.reduce((q, x) => q + x.l, 0) / tot, layer: main.split('|')[0], w: +main.split('|')[1], marks: [...new Set(far.map(x => x.a))].map(g => ({ layer: g.layer, a: g.a, b: g.b, w: g.w })) };
  }
  // where the tracks of the given nets have no copper under them on their reference layer, and vias with no ground via near
  function returnPath(D, st, RL, nets, cu, s, h = {}) {
    const want = new Set(nets), runs = [], bare = {}, vias = [], STEP = 0.2, END = 2;
    for (const t of tracksOf(D)) { if (!want.has(t.net)) continue; const ref = refOf(t.layer, st, RL), segs = segments([t]), total = segs.reduce((q, g) => q + g.len, 0);
      if (!ref) { bare[t.net] = (bare[t.net] || 0) + total; continue; }
      let run = null, at = 0; const close = () => { if (!run) return; run.open = run.from < 1e-6 || at > total - STEP; if (run.len >= (run.open ? Math.max(END, s.gapMin) : s.gapMin)) runs.push(run); run = null; };
      for (const g of segs) { const n = Math.max(1, Math.ceil(g.len / STEP)), dl = g.len / n; for (let i = 0; i < n; i++) { const t0 = i / n, t1 = (i + 1) / n, p = k => [g.a[0] + (g.b[0] - g.a[0]) * k, g.a[1] + (g.b[1] - g.a[1]) * k], m = p((t0 + t1) / 2);
        if (cu(ref.layer, m[0], m[1])) { close(); at += dl; continue; }
        if (!run) run = { net: t.net, layer: t.layer, ref: ref.layer, len: 0, from: at, marks: [] };
        const last = run.marks[run.marks.length - 1]; if (last && last.g === g) last.b = p(t1); else run.marks.push({ layer: t.layer, a: p(t0), b: p(t1), w: g.w, g }); run.len += dl; at += dl; } }
      at = total; close(); }
    for (const r of runs) for (const m of r.marks) delete m.g;
    // a via takes the signal to another layer: its return current needs a ground via (or a ground pin through the board) close by
    const gnd = viasOf(D).filter(v => isGnd(v.net)).map(v => [v.x, v.y]).concat(padsOf(D, h).filter(p => p.drill && isGnd(p.net)).map(p => [p.x, p.y]));
    for (const v of viasOf(D)) if (want.has(v.net)) { let best = Infinity; for (const g of gnd) best = Math.min(best, Math.hypot(g[0] - v.x, g[1] - v.y)); if (best > s.viaDist) vias.push({ net: v.net, x: v.x, y: v.y, nearest: isFinite(best) ? best : null }); }
    return { runs, bare, vias };
  }
  // tracks of different nets that run side by side closer than 3 × the height over the plane. skip: Set of 'A|B' never reported
  function crosstalk(D, st, RL, s, skip = new Set(), riseOf = () => 1) {
    const G = segments(tracksOf(D)).filter(g => !isPwr(g.net)), acc = {}, hOf = {}, H = l => (l in hOf ? hOf[l] : (hOf[l] = (refOf(l, st, RL) || { h: st.thickness }).h));
    if (G.length > 6000) return { rows: [], skipped: G.length };
    for (const g of G) { g.x0 = Math.min(g.a[0], g.b[0]); g.x1 = Math.max(g.a[0], g.b[0]); g.y0 = Math.min(g.a[1], g.b[1]); g.y1 = Math.max(g.a[1], g.b[1]); }
    G.sort((a, b) => a.x0 - b.x0);
    for (let i = 0; i < G.length; i++) { const a = G[i], lim = 3 * H(a.layer), ux = (a.b[0] - a.a[0]) / a.len, uy = (a.b[1] - a.a[1]) / a.len;
      for (let j = i + 1; j < G.length; j++) { const b = G[j], reach = lim + (a.w + b.w) / 2; if (b.x0 > a.x1 + reach) break; if (b.net === a.net || b.layer !== a.layer || b.y0 > a.y1 + reach || b.y1 < a.y0 - reach) continue;
        const k = a.net < b.net ? a.net + '|' + b.net : b.net + '|' + a.net; if (skip.has(k)) continue;
        if (Math.abs(ux * (b.b[1] - b.a[1]) - uy * (b.b[0] - b.a[0])) / b.len > 0.17) continue;                                                // more than 10° apart: not side by side
        const t0 = (b.a[0] - a.a[0]) * ux + (b.a[1] - a.a[1]) * uy, t1 = (b.b[0] - a.a[0]) * ux + (b.b[1] - a.a[1]) * uy, lo = Math.max(0, Math.min(t0, t1)), hi = Math.min(a.len, Math.max(t0, t1)), ov = hi - lo; if (ov < 0.1) continue;
        const mid = (lo + hi) / 2, cc = ptSeg([a.a[0] + ux * mid, a.a[1] + uy * mid], b.a, b.b), gap = cc - (a.w + b.w) / 2; if (gap >= lim) continue;
        const x = acc[k] || (acc[k] = { a: k.split('|')[0], b: k.split('|')[1], len: 0, gap: Infinity, cc: 0, layer: a.layer, h: H(a.layer), marks: [] }); x.len += ov; if (gap < x.gap) { x.gap = gap; x.cc = cc; x.layer = a.layer; x.h = H(a.layer); }
        x.marks.push({ layer: a.layer, a: [a.a[0] + ux * lo, a.a[1] + uy * lo], b: [a.a[0] + ux * hi, a.a[1] + uy * hi], w: a.w }); } }
    const rows = Object.values(acc).filter(x => x.len >= s.xtalkLen).map(x => { const dly = Math.sqrt((st.er + 1) / 2) / C0 * x.len, tr = Math.min(riseOf(x.a), riseOf(x.b));
      return Object.assign(x, { gap: Math.max(0, x.gap), len: x.len, coupling: 100 / (1 + (x.cc / x.h) * (x.cc / x.h)) * Math.min(1, 2 * dly / tr) }); }).sort((a, b) => b.coupling - a.coupling);
    return { rows };
  }
  // A x = B for a matrix of conductances, several right-hand sides at once (Gauss, in place)
  function solve(A, B) {
    const n = A.length, m = n ? B[0].length : 0;
    for (let c = 0; c < n; c++) { let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r; if (Math.abs(A[p][c]) < 1e-300) continue;
      if (p !== c) { [A[c], A[p]] = [A[p], A[c]]; [B[c], B[p]] = [B[p], B[c]]; }
      for (let r = c + 1; r < n; r++) { const f = A[r][c] / A[c][c]; if (!f) continue; for (let k = c; k < n; k++) A[r][k] -= f * A[c][k]; for (let k = 0; k < m; k++) B[r][k] -= f * B[c][k]; } }
    for (let c = n - 1; c >= 0; c--) { const d = A[c][c]; for (let k = 0; k < m; k++) { let v = B[c][k]; for (let j = c + 1; j < n; j++) if (A[c][j]) v -= A[c][j] * B[j][k]; B[c][k] = Math.abs(d) < 1e-300 ? 0 : v / d; } }
    return B;
  }
  // one supply net as a network of resistors: its tracks and vias, from the source pin to every other pin.
  // -> { net, source, pins: [{ key, ref, mohm, amps, drop, joined }], drop, amps, segs (with current), vias, pour }
  function supplyNet(D, net, st, s, h = {}) {
    const pads = padsOf(D, h).filter(p => p.net === net), T = tracksOf(D).filter(t => t.net === net), V = viasOf(D).filter(v => v.net === net), comp = {}; for (const c of D.components || []) comp[c.ref] = c;
    const pour = ((D.pcb && D.pcb.pours) || []).some(p => p && p.net === net) || Object.values(refLayers(D, st, h)).some(r => r.plane && r.net === net);
    if (pads.length < 2) return null;
    const rank = p => { const c = comp[p.ref] || {}, t = String(c.type || ''); return (h.regs && h.regs[net] === p.ref) ? 6 : t === 'battery' || /^BT\d/i.test(p.ref) ? 5 : t === 'regulator' ? 4 : t === 'connector' || /^(J|P|CN|USB|X)\d/i.test(p.ref) ? 3 : /^L\d/i.test(p.ref) ? 2 : /^(U|IC)\d/i.test(p.ref) ? 1 : 0; };
    const src = pads.find(p => p.key === s.sources[net]) || pads.slice().sort((a, b) => rank(b) - rank(a))[0];
    const ids = new Map(), par = [], node = (l, x, y) => { const k = l + ':' + Math.round(x * 100) + ':' + Math.round(y * 100); let i = ids.get(k); if (i == null) { i = par.length; ids.set(k, i); par.push(i); } return i; };
    const find = i => { while (par[i] !== i) i = par[i] = par[par[i]]; return i; }, join = (a, b) => { a = find(a); b = find(b); if (a !== b) par[b] = a; };
    const padL = p => (p.drill ? st.order : [st.order.includes(p.layer) ? p.layer : 'F']), on = {}; for (const l of st.order) on[l] = [];
    for (const t of T) if (on[t.layer]) for (const p of t.pts) on[t.layer].push(p);
    for (const v of V) for (const l of viaLayers(v, st)) on[l].push([v.x, v.y]);
    for (const p of pads) for (const l of padL(p)) on[l].push([p.x, p.y]);
    const edges = [];
    // a track is cut wherever another track, a via or a pad of the net sits on it, so that a branch in the middle of it is found
    for (const g of segments(T)) { if (!on[g.layer]) continue; const dx = g.b[0] - g.a[0], dy = g.b[1] - g.a[1], cut = [[0, g.a], [1, g.b]], tol = Math.max(g.w / 2, 0.05);
      for (const q of on[g.layer]) { const t = ((q[0] - g.a[0]) * dx + (q[1] - g.a[1]) * dy) / (g.len * g.len); if (t > 1e-6 && t < 1 - 1e-6 && Math.hypot(q[0] - g.a[0] - t * dx, q[1] - g.a[1] - t * dy) <= tol) cut.push([t, q]); }
      cut.sort((a, b) => a[0] - b[0]);
      for (let i = 0; i + 1 < cut.length; i++) { const l = (cut[i + 1][0] - cut[i][0]) * g.len, a = node(g.layer, cut[i][1][0], cut[i][1][1]), b = node(g.layer, cut[i + 1][1][0], cut[i + 1][1][1]); if (a === b) continue;
        if (l < 1e-4) join(a, b); else edges.push({ a, b, r: trackR(l, g.w, st.t(g.layer)), seg: { layer: g.layer, a: cut[i][1], b: cut[i + 1][1], w: g.w } }); } }
    for (const v of V) { const ls = viaLayers(v, st); for (let i = 0; i < ls.length; i++) { const a = node(ls[i], v.x, v.y); for (const q of on[ls[i]]) if (Math.hypot(q[0] - v.x, q[1] - v.y) <= pos(v.d, 0.6) / 2) join(a, node(ls[i], q[0], q[1]));
      if (i) edges.push({ a: node(ls[i - 1], v.x, v.y), b: a, r: viaR(Math.abs(st.z[ls[i]] - st.z[ls[i - 1]]), v.drill), via: v }); } }
    const padNode = p => { const ls = padL(p), a = node(ls[0], p.x, p.y); for (const l of ls) { join(a, node(l, p.x, p.y)); for (const q of on[l]) if (Math.abs(q[0] - p.x) <= pos(p.w, 0.5) / 2 + 0.02 && Math.abs(q[1] - p.y) <= pos(p.h, 0.5) / 2 + 0.02) join(a, node(l, q[0], q[1])); } return a; };
    const pn = pads.map(padNode), root = find(pn[pads.indexOf(src)]), adj = new Map();
    for (const e of edges) { e.a = find(e.a); e.b = find(e.b); if (e.a === e.b) continue; (adj.get(e.a) || adj.set(e.a, []).get(e.a)).push(e.b); (adj.get(e.b) || adj.set(e.b, []).get(e.b)).push(e.a); }
    const idx = new Map(), todo = [root], seen = new Set([root]); while (todo.length) { const a = todo.pop(); for (const b of adj.get(a) || []) if (!seen.has(b)) { seen.add(b); idx.set(b, idx.size); todo.push(b); } }
    // the loads: every part on the net that is not a passive part, or that has a current set for it
    const others = pads.filter(p => p !== src && p.ref !== src.ref), perRef = {}; for (const p of others) perRef[p.ref] = (perRef[p.ref] || 0) + 1;
    const cur = h.currents || {}, ampsOf = ref => (s.loads[ref] != null && isFinite(+s.loads[ref]) ? Math.max(0, +s.loads[ref]) : cur[ref] && (!cur[ref].rail || cur[ref].rail === net) && cur[ref].a > 0 ? cur[ref].a : PASSIVE_REF.test(ref) ? 0 : s.loadA);
    const from = ref => (s.loads[ref] != null && isFinite(+s.loads[ref]) ? 'set' : cur[ref] && (!cur[ref].rail || cur[ref].rail === net) && cur[ref].a > 0 ? 'PowerPilot' : 'default');
    const pins = others.map(p => ({ key: p.key, ref: p.ref, x: p.x, y: p.y, amps: ampsOf(p.ref) / perRef[p.ref], from: from(p.ref), node: find(pn[pads.indexOf(p)]) })), n = idx.size, out = { net, source: src.key, pour, pins, segs: [], vias: [], drop: 0, amps: 0, volts: railVolts(net), choices: pads.map(p => p.key) };
    for (const p of pins) { p.joined = p.node === root || idx.has(p.node); if (p.node === root) { p.mohm = 0; p.drop = 0; } }
    if (n > 1500) { out.tooBig = n; for (const p of pins) { p.mohm = null; p.drop = null; } return out; }
    if (n) { const cols = pins.filter(p => idx.has(p.node)).slice(0, 80), A = Array.from({ length: n }, () => new Float64Array(n)), Bm = Array.from({ length: n }, () => new Float64Array(1 + cols.length));
      for (const e of edges) { if (e.a === e.b) continue; const i = idx.has(e.a) ? idx.get(e.a) : -1, j = idx.has(e.b) ? idx.get(e.b) : -1, g = 1 / e.r; if (i < 0 && j < 0) continue; if (i >= 0) A[i][i] += g; if (j >= 0) A[j][j] += g; if (i >= 0 && j >= 0) { A[i][j] -= g; A[j][i] -= g; } }
      for (const p of pins) if (idx.has(p.node)) Bm[idx.get(p.node)][0] += p.amps; cols.forEach((p, k) => { Bm[idx.get(p.node)][1 + k] += 1; });
      solve(A, Bm); const dv = r => (r === root ? 0 : idx.has(r) ? Bm[idx.get(r)][0] : null);
      cols.forEach((p, k) => { p.mohm = Bm[idx.get(p.node)][1 + k] * 1000; }); for (const p of pins) if (idx.has(p.node)) p.drop = dv(p.node);
      for (const e of edges) { const a = dv(e.a), b = dv(e.b); if (a == null || b == null || e.a === e.b) continue; const i = Math.abs(a - b) / e.r; if (i < 1e-9) continue;
        if (e.seg) { const inner = /^In/.test(e.seg.layer), cap = capacity(e.seg.w, st.t(e.seg.layer), s.tempRise, inner); out.segs.push(Object.assign({ amps: i, cap, over: i > cap, need: i > cap ? widthForCurrent(i, st.t(e.seg.layer), s.tempRise, inner) : null }, e.seg)); }
        else { const lim = s.viaA * pos(e.via.drill, 0.3) / 0.3; out.vias.push({ x: e.via.x, y: e.via.y, drill: pos(e.via.drill, 0.3), amps: i, limit: lim, over: i > lim }); } } }
    for (const p of pins) { delete p.node; if (!p.joined) { p.mohm = null; p.drop = null; } }
    out.drop = Math.max(0, ...pins.filter(p => p.amps > 0 && p.drop != null).map(p => p.drop)); out.amps = pins.reduce((q, p) => q + (p.joined ? p.amps : 0), 0);
    return out;
  }
  // every supply pin of a chip should have a capacitor on the same net close to it. -> the pins without one
  function decoupling(D, s, h = {}) {
    const pads = padsOf(D, h).filter(p => isPwr(p.net) && !isGnd(p.net)), comp = {}; for (const c of D.components || []) comp[c.ref] = c;
    const isCap = p => /^C\d/i.test(p.ref) || /^capacitor/.test(String((comp[p.ref] || {}).type || '')), isChip = p => /^(U|IC)\d/i.test(p.ref), caps = pads.filter(isCap), out = [];
    for (const p of pads) { if (!isChip(p)) continue; let best = null; for (const c of caps) if (c.net === p.net) { const d = Math.hypot(c.x - p.x, c.y - p.y); if (!best || d < best.dist) best = { ref: c.ref, dist: d }; }
      if (!best || best.dist > s.decapDist) out.push({ key: p.key, ref: p.ref, net: p.net, x: p.x, y: p.y, nearest: best, rough: !!p.rough }); }
    return out;
  }

  // ---------- everything together ----------
  // -> { stack, refs, nets (rows), pairs, groups, ret, xtalk, supply, decaps, findings [{ level, sec, text, fix, marks }], summary, method }
  function analyse(D, s0 = {}, h = {}) {
    const s = settings(s0), st = stackup(D, s, h), RL = refLayers(D, st, h), F = [], add = (level, sec, text, fix, marks, net) => F.push({ level, sec, text, fix: fix || '', marks: marks || [], net });
    const L = lengths(D, st), names = Object.keys(L), sig = names.filter(n => !isPwr(n)), tol = pos(s.tol, 10) / 100, mm = v => rd(v, v < 1 ? 3 : 2) + ' mm', lay = l => LAYER[l] || l;
    const zc = {}, zOf = (layer, w, gap) => { const k = layer + '|' + w + '|' + (gap == null ? '' : gap); return k in zc ? zc[k] : (zc[k] = trackZ(w, layer, st, refOf(layer, st, RL), gap)); };
    const slow = Math.sqrt((st.er + 1) / 2) / C0 * 1000, PR = pairs(sig), mate = {}; for (const p of PR) { mate[p.p] = p; mate[p.n] = p; }
    const GR = s.groups.filter(g => g && (g.nets || []).length > 1).map(g => ({ name: g.name || g.nets.join(', '), nets: g.nets.filter(n => L[n]), auto: false })).concat(groups(sig)).filter(g => g.nets.length > 1), inBus = new Set(GR.flatMap(g => g.nets));
    const target = n => { const u = s.targets[n]; if (u && +u.z > 0) return { cls: (netClass(n) || {}).cls || 'other', z: +u.z, diff: !!u.diff, user: true }; const c = netClass(n) || (mate[n] && (netClass(mate[n].name) || netClass(mate[n].p) || netClass(mate[n].n))); return c || null; };
    const clsOf = n => (target(n) || {}).cls || (inBus.has(n) ? 'bus' : 'other'), rise = n => pos(s.rise[clsOf(n)], pos(s.rise.other, 1));
    const allMarks = n => L[n].segs.map(g => ({ layer: g.layer, a: g.a, b: g.b, w: g.w }));
    const wide = (w, ref) => (w == null ? ' No track width gives this value on this board.' : w > 5 * ref.h || w > 2 ? ` That is very wide: the copper under the track is ${mm(ref.h)} away. A 4-layer board (ground 0.2 mm under the track) or a thinner board makes it practical.` : w < 0.09 ? ' That is thinner than a fab makes: put the track on a layer further from its ground.' : '');
    // every signal net
    const rows = sig.map(n => { const x = L[n], main = x.rows[0], ref = refOf(main.layer, st, RL), z = zOf(main.layer, main.w), tg = target(n);
      let delay = x.viaLen * Math.sqrt(st.er) / C0 * 1000; for (const r of x.rows) { const q = zOf(r.layer, r.w); delay += r.len * (q ? q.delay : slow); }
      const len = x.len + x.viaLen, tr = rise(n), critical = tr * 1000 / 6, long = delay > critical;
      return { net: n, cls: clsOf(n), layer: main.layer, w: main.w, len, vias: x.vias, ref: ref ? ref.layer : null, h: ref ? ref.h : null, z0: z ? z.z0 : null, kind: z ? z.kind : null, delay, rise: tr, long, longAt: len > 0 && delay > 0 ? critical / (delay / len) : null, target: tg, pair: mate[n] ? mate[n].name : null, widths: x.rows.length }; });
    const row = {}; for (const r of rows) row[r.net] = r;
    if (st.layers === 1) add('note', 'stackup', 'This board has one copper layer, so no track has ground copper under it. An impedance cannot be set on it.', 'Fast signals (USB, antenna) need a board with two or more layers.');
    else if (!Object.keys(RL).length && rows.length) add(rows.some(r => r.target || r.long) ? 'warn' : 'note', 'stackup', 'No layer of this board has a ground copper area. Without one, no track has a defined impedance and every signal finds its own way back.', 'Add a GND copper area on the layer opposite the fast tracks (PCB view, copper pour).');
    // single tracks that need a value
    for (const r of rows) { const t = r.target; if (!t || (t.diff && r.pair) || !Object.keys(RL).length) continue; const ref = refOf(r.layer, st, RL), want = t.diff ? t.z / 2 : t.z;
      if (r.z0 == null) { add('warn', 'impedance', `${r.net} needs ${want} Ω, but there is no ground copper area on another layer to set it against.`, 'Add a GND copper area under it.', allMarks(r.net), r.net); continue; }
      r.need = widthFor(want, w => (zOf(r.layer, rd(w, 4)) || {}).z0); r.off = (r.z0 - want) / want;
      if (Math.abs(r.off) > tol) add(t.cls === 'rf' || r.long ? 'warn' : 'note', 'impedance', `${r.net}: about ${Math.round(r.z0)} Ω, and it should be ${want} Ω${t.diff ? ' (half of ' + t.z + ' Ω: its partner track was not found)' : ''}. The track is ${mm(r.w)} wide on the ${lay(r.layer)} layer, ${mm(ref.h)} above its ground.${t.cls !== 'rf' && !r.long ? ` It is short (${mm(r.len)}), so at a rise time of ${r.rise} ns this hardly matters.` : ''}`,
        (r.need != null ? `Make it ${mm(r.need)} wide.` : '') + wide(r.need, ref), allMarks(r.net), r.net);
      else add('good', 'impedance', `${r.net}: about ${Math.round(r.z0)} Ω, within ${Math.round(tol * 100)} % of ${want} Ω.`, '', [], r.net); }
    // tracks that are long for their rise time and have no value set
    const longFree = rows.filter(r => r.long && !r.target); if (longFree.length) add('note', 'impedance', `${longFree.length} track${longFree.length > 1 ? 's are' : ' is'} long for a rise time of ${longFree[0].rise} ns: ${longFree.slice(0, 6).map(r => r.net).join(', ')}${longFree.length > 6 ? ' and more' : ''}. A signal that fast reflects at the ends of a track this long.`,
      'If these signals really switch that fast, give them a series resistor of about 33 Ω at the driver. If they are slow (buttons, I2C, UART), set a longer rise time.', longFree.slice(0, 6).flatMap(r => allMarks(r.net)));
    // pairs
    const prow = PR.map(p => { const a = L[p.p], b = L[p.n], ra = row[p.p], rb = row[p.n], t = target(p.p) || target(p.n), g = pairGap(a.segs, b.segs), layer = g ? g.layer : ra.layer, w = g ? g.w : ra.w, ref = refOf(layer, st, RL), z = g ? zOf(layer, w, rd(g.gap, 4)) : null;
      const o = { name: p.name, p: p.p, n: p.n, lenP: ra.len, lenN: rb.len, diff: Math.abs(ra.len - rb.len), ps: Math.abs(ra.delay - rb.delay), gap: g ? g.gap : null, apart: g ? g.apart : null, layer, w, zdiff: z ? z.zdiff : null, target: t && t.diff ? t.z : null, cls: (t || {}).cls || 'other', long: ra.long || rb.long, limit: s.pairLimit };
      const fast = o.long || ['usb', 'eth', 'lvds'].includes(o.cls), short = ra.len <= rb.len ? p.p : p.n;
      if (o.diff > s.pairLimit) add(fast ? 'warn' : 'note', 'pairs', `${p.name}: the two tracks differ by ${mm(o.diff)} (${rd(o.ps, 1)} ps). ${p.p} is ${mm(ra.len)}, ${p.n} is ${mm(rb.len)}; the limit is ${s.pairLimit} mm.`, `Make ${short} ${mm(o.diff)} longer with a small bend, close to the end where the two tracks part.`, allMarks(short), short);
      else add('good', 'pairs', `${p.name}: both tracks are the same length within ${mm(o.diff)}.`, '', [], p.p);
      if (!g) add('warn', 'pairs', `${p.name}: the two tracks never run on the same layer, so they are not a pair on the board.`, 'Route both on one layer, side by side.', allMarks(p.p).concat(allMarks(p.n)), p.p);
      else if (g.apart > 0.25) add(fast ? 'warn' : 'note', 'pairs', `${p.name}: for ${Math.round(g.apart * 100)} % of the length the tracks are further apart than the ${mm(g.gap)} they run at elsewhere. There the pair has another impedance.`, 'Keep the two tracks side by side at one gap, from the first pad to the last.', g.marks, p.p);
      if (o.target && ref && o.zdiff != null) { o.need = widthFor(o.target, x => (zOf(layer, rd(x, 4), rd(g.gap, 4)) || {}).zdiff); o.off = (o.zdiff - o.target) / o.target;
        if (Math.abs(o.off) > tol) add(fast ? 'warn' : 'note', 'impedance', `${p.name}: the pair has about ${Math.round(o.zdiff)} Ω, and it should be ${o.target} Ω. The tracks are ${mm(w)} wide with a gap of ${mm(g.gap)} on the ${lay(layer)} layer, ${mm(ref.h)} above their ground.${fast ? '' : ` The pair is short (${mm(Math.max(ra.len, rb.len))}), so this hardly matters.`}`,
          (o.need != null ? `Make both tracks ${mm(o.need)} wide and keep the gap.` : '') + wide(o.need, ref), allMarks(p.p).concat(allMarks(p.n)), p.p);
        else add('good', 'impedance', `${p.name}: the pair has about ${Math.round(o.zdiff)} Ω, within ${Math.round(tol * 100)} % of ${o.target} Ω.`, '', [], p.p); }
      else if (o.target && !ref && Object.keys(RL).length) add('warn', 'impedance', `${p.name} needs ${o.target} Ω, but there is no ground copper area on another layer to set it against.`, 'Add a GND copper area under the pair.', allMarks(p.p).concat(allMarks(p.n)), p.p);
      return o; });
    // groups that should be the same length
    const grow = GR.map(g => { const list = g.nets.map(n => row[n]).filter(Boolean).sort((a, b) => b.len - a.len); if (list.length < 2) return null; const a = list[0], b = list[list.length - 1], o = { name: g.name, auto: g.auto, nets: list.map(r => ({ net: r.net, len: r.len, delay: r.delay })), longest: a.net, shortest: b.net, spread: a.len - b.len, ps: Math.max(...list.map(r => r.delay)) - Math.min(...list.map(r => r.delay)), limit: s.groupLimit };
      if (o.spread > s.groupLimit) add(g.auto ? 'note' : 'warn', 'groups', `${g.name}: the longest track (${a.net}, ${mm(a.len)}) is ${mm(o.spread)} longer than the shortest (${b.net}, ${mm(b.len)}). That is ${rd(o.ps, 1)} ps; the limit is ${s.groupLimit} mm.`, `Lengthen the short ones with bends, or shorten ${a.net}.${g.auto ? ' This group was found by its names: it only matters for a fast bus (memory, SD card, camera).' : ''}`, allMarks(a.net).concat(allMarks(b.net)), a.net);
      return o; }).filter(Boolean);
    // the return path of every fast net
    const fastNets = rows.filter(r => r.target || r.long || r.pair).map(r => r.net), cu = copperTest(D, st, RL, h), ret = Object.keys(RL).length ? returnPath(D, st, RL, fastNets, cu, s, h) : { runs: [], bare: {}, vias: [] }, perNet = {};
    for (const r of ret.runs) { const k = (perNet[r.net] = (perNet[r.net] || 0) + 1); if (k > 6) continue;
      add('warn', 'return', r.open ? `${r.net}: ${mm(r.len)} of the track runs where the ${lay(r.ref)} layer has no ground copper under it.` : `${r.net} crosses a ${mm(r.len)} wide gap in the copper of the ${lay(r.ref)} layer.`,
        r.open ? 'Extend the copper area under the whole track, or move the track over it. Without it the signal radiates and picks up noise.' : 'Close the gap (move the track or via that cuts the copper), or route the signal around it. The return current has to go around the gap.', r.marks, r.net); }
    for (const [n, k] of Object.entries(perNet)) if (k > 6) add('warn', 'return', `${n}: ${k - 6} more places with no ground copper under the track.`, 'See the table "Ground under fast tracks".', ret.runs.filter(r => r.net === n).slice(6).flatMap(r => r.marks), n);
    for (const [n, l] of Object.entries(ret.bare)) add('warn', 'return', `${n}: ${mm(l)} of track with no copper area on any other layer to return through.`, 'Add a GND copper area on the layer next to it.', allMarks(n), n);
    for (const v of ret.vias) add('warn', 'return', `${v.net} changes layer at (${rd(v.x, 1)}, ${rd(v.y, 1)}) and ${v.nearest == null ? 'the board has no ground via' : 'the nearest ground via is ' + mm(v.nearest) + ' away'}. The limit is ${s.viaDist} mm.`, 'Put a GND via next to it, so the return current can change layer at the same place.', [{ x: v.x, y: v.y, r: 0.6 }], v.net);
    // side by side
    const skip = new Set(PR.map(p => (p.p < p.n ? p.p + '|' + p.n : p.n + '|' + p.p))), xt = crosstalk(D, st, RL, s, skip, rise);
    for (const x of xt.rows.slice(0, 12)) if (x.coupling >= s.xtalkMax) add('warn', 'crosstalk', `${x.a} and ${x.b} run side by side for ${mm(x.len)} with a gap of ${mm(x.gap)} on the ${lay(x.layer)} layer. About ${rd(x.coupling, 1)} % of a fast edge on one shows up on the other.`, `Move them at least ${mm(3 * x.h)} apart (3 × the ${mm(x.h)} to the ground under them), or put a ground track between them.`, x.marks, x.a);
    if (xt.skipped) add('note', 'crosstalk', `Tracks side by side were not checked: the board has ${xt.skipped} track pieces, more than this check handles.`);
    // supplies
    const sup = Object.keys(D.nets || {}).filter(n => isPwr(n) && !isGnd(n)).map(n => supplyNet(D, n, st, s, h)).filter(Boolean);
    for (const u of sup) { const lim = u.volts ? u.volts * s.dropMax / 100 : 0.1, worst = u.pins.filter(p => p.amps > 0 && p.drop != null).sort((a, b) => b.drop - a.drop)[0], lost = u.pins.filter(p => !p.joined);
      if (u.tooBig) { add('note', 'supply', `${u.net}: not worked out, its tracks have ${u.tooBig} pieces.`); continue; }
      if (worst && worst.drop > lim) add('warn', 'supply', `${u.net}: ${rd(worst.drop * 1000, 1)} mV is lost on the way from ${u.source} to ${worst.key} (${rd(worst.mohm, 1)} mΩ, ${rd(u.amps * 1000, 0)} mA in total). That is more than ${u.volts ? s.dropMax + ' % of ' + u.volts + ' V' : '100 mV'}.`, 'Make the supply tracks wider or shorter, or use a copper area for this net.', u.segs.filter(g => g.amps > 0.5 * Math.max(...u.segs.map(q => q.amps))).map(g => ({ layer: g.layer, a: g.a, b: g.b, w: g.w })), u.net);
      const hot = u.segs.filter(g => g.over); if (hot.length) { const w = hot.slice().sort((a, b) => b.amps / b.cap - a.amps / a.cap)[0]; add('bad', 'supply', `${u.net}: a ${mm(w.w)} wide track carries ${rd(w.amps, 2)} A. A track that wide takes about ${rd(w.cap, 2)} A before it warms up by more than ${s.tempRise} °C.`, `Make it at least ${mm(w.need)} wide.`, hot.map(g => ({ layer: g.layer, a: g.a, b: g.b, w: g.w })), u.net); }
      const hv = u.vias.filter(v => v.over); if (hv.length) add('warn', 'supply', `${u.net}: ${hv.length > 1 ? hv.length + ' vias carry' : 'a via carries'} up to ${rd(Math.max(...hv.map(v => v.amps)), 2)} A. One via with a ${hv[0].drill} mm hole is good for about ${rd(hv[0].limit, 2)} A.`, 'Put a second via beside it.', hv.map(v => ({ x: v.x, y: v.y, r: 0.6 })), u.net);
      if (lost.length && !u.pour) add('note', 'supply', `${u.net}: ${lost.slice(0, 6).map(p => p.key).join(', ')}${lost.length > 6 ? ' and more' : ''} ${lost.length > 1 ? 'are' : 'is'} not joined to ${u.source} by tracks, so no voltage drop is worked out for ${lost.length > 1 ? 'them' : 'it'}.`, 'Route the net, or choose another source pin in the table.', lost.map(p => ({ x: p.x, y: p.y, r: 0.6 })), u.net); }
    const dec = decoupling(D, s, h);
    for (const d of dec.slice(0, 20)) add('warn', 'decoupling', `${d.key} (${d.net}) has no capacitor within ${s.decapDist} mm${d.nearest ? `: the nearest one on ${d.net} is ${d.nearest.ref}, ${mm(d.nearest.dist)} away` : `: there is no capacitor on ${d.net} at all`}.`, `Put a 100 nF capacitor between ${d.net} and ground right at this pin. It delivers the short current pulses the chip draws.`, [{ x: d.x, y: d.y, r: 0.8 }], d.net);
    if (dec.length > 20) add('warn', 'decoupling', `${dec.length - 20} more supply pins have no capacitor close by.`, 'See the table "Capacitors at supply pins".');
    const order = { bad: 0, warn: 1, note: 2, good: 3 }; F.sort((a, b) => order[a.level] - order[b.level]);
    const bad = F.filter(f => f.level === 'bad').length, warn = F.filter(f => f.level === 'warn').length;
    if (!rows.length && !sup.length) F.unshift({ level: 'note', sec: 'stackup', text: 'This board has no tracks yet. Route it first, then open SignalPilot again.', fix: '', marks: [] });
    rows.sort((a, b) => Number(!!b.target) - Number(!!a.target) || Number(b.long) - Number(a.long) || b.len - a.len);
    const summary = `${rows.length} signal net${rows.length === 1 ? '' : 's'} and ${sup.length} suppl${sup.length === 1 ? 'y' : 'ies'} checked on a ${st.layers}-layer board, ${rd(st.thickness, 2)} mm thick: ${bad + warn ? `${bad + warn} thing${bad + warn > 1 ? 's' : ''} to look at${bad ? ` (${bad} serious)` : ''}` : 'nothing to fix'}.`;
    return { settings: s, stack: st, refs: RL, nets: rows, pairs: prow, groups: grow, ret, xtalk: xt.rows, supply: sup, decaps: dec, findings: F, summary, bad, warn, method: cu.method };
  }

  // the board from above: all tracks faint, the places of the findings in colour, the chosen finding bright with a ring around it
  function svg(D, R, sel = -1) {
    const B = D.board || {}, w = +B.w || 0, hgt = +B.h || 0; if (!(w > 0 && hgt > 0)) return '';
    const k = Math.min(760 / w, 520 / hgt, 40), X = v => (v * k).toFixed(1), col = { bad: '#e5484d', warn: '#f0b429', note: '#5b8cff', good: '#3ecf8e' }, lc = { F: '#c96a4b', B: '#4b7fc9', In1: '#58a36b', In2: '#b39a3c' };
    const mark = (m, c, extra) => (m.a ? `<line x1="${X(m.a[0])}" y1="${X(m.a[1])}" x2="${X(m.b[0])}" y2="${X(m.b[1])}" stroke="${c}" stroke-width="${(Math.max(m.w * k, 2.5) + extra).toFixed(1)}" stroke-linecap="round"/>` : `<circle cx="${X(m.x)}" cy="${X(m.y)}" r="${(Math.max(m.r * k, 4) + extra).toFixed(1)}" fill="none" stroke="${c}" stroke-width="${2 + extra}"/>`);
    const F = (R && R.findings) || [], shown = F.map((f, i) => ({ f, i })).filter(x => x.f.marks.length && (x.f.level === 'bad' || x.f.level === 'warn' || x.i === sel)), one = F[sel] && F[sel].marks.length ? F[sel] : null; let ring = '';
    if (one) { const xs = one.marks.flatMap(m => (m.a ? [m.a[0], m.b[0]] : [m.x])), ys = one.marks.flatMap(m => (m.a ? [m.a[1], m.b[1]] : [m.y])), cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2, r = Math.max(Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / 2 * k + 10, 14);
      ring = `<circle id="sgRing" cx="${X(cx)}" cy="${X(cy)}" r="${r.toFixed(1)}" fill="none" stroke="#fff" stroke-width="2" stroke-dasharray="6 4"/>`; }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-2 -2 ${(w * k + 4).toFixed(0)} ${(hgt * k + 4).toFixed(0)}" width="${(w * k + 4).toFixed(0)}" style="max-width:100%;height:auto">
<rect x="0" y="0" width="${X(w)}" height="${X(hgt)}" rx="3" fill="#16301f" stroke="#0c1c12"/>
<g opacity=".55">${tracksOf(D).map(t => `<polyline points="${t.pts.map(p => X(p[0]) + ',' + X(p[1])).join(' ')}" fill="none" stroke="${lc[t.layer] || '#888'}" stroke-width="${Math.max(t.w * k, 0.8).toFixed(1)}" stroke-linejoin="round" stroke-linecap="round"/>`).join('')}${viasOf(D).map(v => `<circle cx="${X(v.x)}" cy="${X(v.y)}" r="${Math.max(pos(v.d, 0.6) / 2 * k, 1.2).toFixed(1)}" fill="#9aa6b5"/>`).join('')}</g>
${shown.filter(x => x.i !== sel).map(x => `<g data-f="${x.i}" style="cursor:pointer">${x.f.marks.map(m => mark(m, col[x.f.level], 0)).join('')}</g>`).join('')}
${one ? `<g data-f="${sel}" class="sg-sel">${one.marks.map(m => mark(m, '#fff', 3)).join('')}${one.marks.map(m => mark(m, col[one.level], 0)).join('')}</g>${ring}` : ''}</svg>`;
  }

  // what the app knows and the plain design does not: pads, the filled copper areas, the rules in force, PowerPilot's currents
  function helpers(D, P) {
    const h = {};
    if (typeof Pcb !== 'undefined' && typeof Model !== 'undefined') { try { h.rules = Pcb.rules(); h.thickness = Pcb.boardThickness(); h.planes = Pcb.planeMap(); h.boardPoly = Pcb.boardPoly(); h.keepouts = Pcb.keepouts(); const idx = Model.pinIndex();
      h.pads = Pcb.placed().flatMap(c => Pcb.padsOf(c, idx)).filter(p => p.net).map(p => ({ key: p.key, ref: p.ref, net: p.net, x: p.x, y: p.y, w: p.w, h: p.h, layer: p.layer, drill: p.drill || 0 }));
      const rast = new Map(); h.filled = (pr, x, y) => { let r = rast.get(pr); if (r === undefined) { try { r = Pcb.pourRaster(pr); } catch (e) { r = null; } rast.set(pr, r); } return r ? r.at(x, y) > 0 : null; }; } catch (e) { } }
    if (typeof PowerPilot !== 'undefined' && P && P.pins) { try { const M = PowerPilot.model(D, P.pins, P.partText, P.settings('power')); h.currents = {}; h.regs = {};
      for (const c of M.consumers) { const a = Math.max(+c.active || 0, +c.radio || 0, +c.sleep || 0); if (c.ref && a > 0) h.currents[c.ref] = { a, rail: c.rail && c.rail !== '*' ? c.rail : '' }; } for (const g of M.regulators) if (g.ref && g.rail && g.rail !== '*') h.regs[g.rail] = g.ref; } catch (e) { } }
    return h;
  }

  function open(root, P) {
    const esc = P.esc, D = P.design();
    if (!(D.board && D.board.w > 0)) { root.innerHTML = '<div class="pilot-main"><div class="card">This design has no board yet. Make the PCB first (the PCB view, Generate PCB), route it, then open SignalPilot.</div></div>'; return; }
    const saved = P.settings('signal'), s = { er: saved.er, thickness: saved.thickness, oz: saved.oz, ozInner: saved.ozInner, prepreg: saved.prepreg, tol: saved.tol, rise: Object.assign({}, saved.rise || {}), pairLimit: saved.pairLimit, groupLimit: saved.groupLimit, viaDist: saved.viaDist, xtalkLen: saved.xtalkLen, loadA: saved.loadA, viaA: saved.viaA, dropMax: saved.dropMax, decapDist: saved.decapDist,
      targets: Object.assign({}, saved.targets || {}), groups: (saved.groups || []).slice(), loads: Object.assign({}, saved.loads || {}), sources: Object.assign({}, saved.sources || {}) };
    for (const k of Object.keys(s)) if (s[k] === undefined) delete s[k];
    let timer = 0, R = null, sel = -1; const h = helpers(D, P), save = () => { clearTimeout(timer); timer = setTimeout(() => P.saveSettings('signal', s), 500); };
    root.innerHTML = `<div class="pilot-side"><div class="card"><h3>The board</h3><div id="sgStack"></div></div><div class="card"><h3>Limits</h3><div id="sgLimits"></div></div>
      <div class="card"><h3>Nets that need a value</h3><div id="sgTargets"></div></div><div class="card"><h3>Nets that should be the same length</h3><div id="sgGroups"></div></div>
      <div class="card"><h3>About</h3><p class="note">These are estimates from formulas (IPC-2141, Hammerstad and Jensen, IPC-2221), not a field solver. Expect the impedance to be within about 10 % of what the fab measures; the fab's own calculator for its board material has the last word. Ground copper on the same layer beside a track lowers its impedance a little and is not counted. Voltage drop counts tracks and vias, not copper areas.</p></div></div>
      <div class="pilot-main"><div id="sgOut"></div></div>`;
    const $ = q => root.querySelector(q), mm = v => (v == null ? '–' : rd(v, v < 1 ? 3 : 2)), ohm = v => (v == null ? '–' : Math.round(v) + ' Ω'), f = (id, label, v, unit) => `<div class="field"><label>${label}</label><span><input data-k="${id}" class="n" value="${v}" style="width:70px"> ${unit || ''}</span></div>`;
    function drawSide() {
      const e = R.settings, st = R.stack, names = R.nets.map(r => r.net).sort();
      $('#sgStack').innerHTML = `<p class="note" style="margin-top:0">${st.layers} copper layer${st.layers > 1 ? 's' : ''}: ${st.order.map(l => LAYER[l] + (R.refs[l] ? ' (' + esc(R.refs[l].net) + ' area)' : '')).join(', ')}.</p>` + f('thickness', 'Board thickness', st.thickness, 'mm') + f('oz', 'Copper, outer layers', st.oz, 'oz') + (st.layers === 4 ? f('ozInner', 'Copper, inner layers', st.ozInner, 'oz') + f('prepreg', 'Outer to inner layer', st.prepreg, 'mm') : '') + f('er', 'Board material, εr', st.er, '') +
        `<p class="note">εr says how much the board material slows a signal: 4.5 for standard FR-4. 1 oz of copper is 0.035 mm thick.</p>`;
      $('#sgLimits').innerHTML = f('tol', 'Impedance may be off by', e.tol, '%') + f('pairLimit', 'Pair: length difference', e.pairLimit, 'mm') + f('groupLimit', 'Group: length difference', e.groupLimit, 'mm') + f('viaDist', 'Ground via next to a signal via', e.viaDist, 'mm') + f('xtalkLen', 'Side by side for more than', e.xtalkLen, 'mm') +
        f('loadA', 'Current of a chip, if not known', e.loadA, 'A') + f('dropMax', 'Supply may lose', e.dropMax, '%') + f('viaA', 'Current of a 0.3 mm via', e.viaA, 'A') + f('decapDist', 'Capacitor to supply pin', e.decapDist, 'mm') +
        `<p class="note">Rise time: how fast a signal changes from low to high, in ns. A track is "long" when the signal needs more than 1/6 of that to travel along it.</p>${Object.entries(CLASSES).filter(([k]) => k !== 'rf').map(([k, n]) => `<div class="field"><label>Rise time, ${n}</label><span><input data-rise="${k}" class="n" value="${e.rise[k]}" style="width:70px"> ns</span></div>`).join('')}`;
      $('#sgTargets').innerHTML = `${Object.entries(e.targets).map(([n, t]) => `<div class="small" style="margin:3px 0;text-transform:none"><b>${esc(n)}</b> ${+t.z} Ω ${t.diff ? 'as a pair' : 'single'} <a href="#" data-untarget="${esc(n)}">remove</a></div>`).join('') || '<p class="note" style="margin-top:0">USB, CAN, Ethernet, LVDS and antenna nets are found by their names. Add others here.</p>'}
        <div class="field"><label>Net</label><select id="sgTNet">${names.map(n => `<option>${esc(n)}</option>`).join('')}</select></div><div class="field"><label>Value</label><span><input id="sgTZ" class="n" value="50" style="width:60px"> Ω <select id="sgTKind"><option value="">single</option><option value="1">pair</option></select></span></div><button id="sgTAdd">Add</button>`;
      $('#sgGroups').innerHTML = `${e.groups.map((g, i) => `<div class="small" style="margin:3px 0;text-transform:none"><b>${esc(g.name || 'Group')}</b> ${esc((g.nets || []).join(', '))} <a href="#" data-ungroup="${i}">remove</a></div>`).join('') || '<p class="note" style="margin-top:0">Buses such as D0…D7 and SD card lines are found by their names. Add your own group here.</p>'}
        <div class="field"><label>Name</label><input id="sgGName" placeholder="Camera bus"></div><div class="field"><label>Nets, with commas</label><input id="sgGNets" placeholder="CLK, D0, D1"></div><button id="sgGAdd">Add</button>`;
    }
    const cls = { bad: 'bad', warn: 'warn', good: 'good', note: 'muted' }, icon = { bad: '⚠ ', warn: '⚠ ', good: '✓ ', note: '' };
    const drawBoard = () => { const b = $('#sgSvg'); if (b) b.innerHTML = svg(D, R, sel); root.querySelectorAll('[data-find]').forEach(e => { e.style.outline = +e.dataset.find === sel ? '1px solid var(--line)' : ''; e.style.background = +e.dataset.find === sel ? 'var(--panel2)' : ''; }); };
    function drawOut() {
      const st = R.stack, F = R.findings, T = (title, head, body, note) => (body.length ? `<div class="card"><h3>${title}</h3><div style="overflow-x:auto"><table class="pt"><tr>${head.map(x => `<th${x[1] ? ' class="num"' : ''}>${x[0]}</th>`).join('')}</tr>${body.join('')}</table></div>${note ? `<p class="note">${note}</p>` : ''}</div>` : '');
      const zr = R.nets.filter(r => r.target || r.long).concat(R.nets.filter(r => !r.target && !r.long).slice(0, 12)), more = R.nets.length - zr.length;
      $('#sgOut').innerHTML = `<div class="kpis"><div class="kpi"><b class="${R.bad ? 'bad' : R.warn ? 'warn' : 'good'}">${R.bad + R.warn}</b><span>things to look at</span></div><div class="kpi"><b>${R.nets.filter(r => r.target).length}</b><span>nets that need an impedance</span></div><div class="kpi"><b>${R.pairs.length}</b><span>pairs</span></div><div class="kpi"><b>${R.nets.filter(r => r.long).length}</b><span>long tracks for their rise time</span></div><div class="kpi"><b>${R.supply.length ? rd(Math.max(...R.supply.map(u => u.drop)) * 1000, 1) + ' mV' : '–'}</b><span>largest supply drop</span></div></div>
        <div class="card"><h3>What to look at</h3><p id="sgSum" style="margin:0 0 6px">${esc(R.summary)} <span class="muted">Estimates from formulas, typically within 10 %; not a field solver.</span></p>
          ${F.filter(x => x.level !== 'good').map(x => `<div data-find="${F.indexOf(x)}" class="${cls[x.level]}" style="margin:2px -4px;padding:3px 4px;border-radius:4px;cursor:${x.marks.length ? 'pointer' : 'default'}">${icon[x.level]}${esc(x.text)}${x.fix ? ` <span style="color:var(--text)">→ ${esc(x.fix)}</span>` : ''}</div>`).join('') || '<p class="good" style="margin:4px 0">✓ Nothing to fix.</p>'}
          ${F.some(x => x.level === 'good') ? `<details style="margin-top:6px"><summary class="muted">${F.filter(x => x.level === 'good').length} checks that are fine</summary>${F.filter(x => x.level === 'good').map(x => `<p class="good" style="margin:3px 0">✓ ${esc(x.text)}</p>`).join('')}</details>` : ''}</div>
        <div class="card"><h3>The board</h3><div id="sgSvg"></div><div class="small muted" style="margin-top:6px">click a line above to find it here · red: serious · yellow: look at it · faint: all tracks (red-brown top, blue bottom, green and ochre inside)</div></div>` +
        T('Impedance and delay', [['Net'], ['Kind'], ['Layer'], ['Width (mm)', 1], ['Length (mm)', 1], ['Ground under it'], ['Impedance', 1], ['Should be', 1], ['Width for that (mm)', 1], ['Delay (ps)', 1], ['Long from (mm)', 1]],
          zr.map(r => `<tr><td>${esc(r.net)}${r.pair ? ' <span class="muted">pair</span>' : ''}</td><td>${CLASSES[r.cls]}</td><td>${LAYER[r.layer] || esc(r.layer)}${r.widths > 1 ? ' <span class="muted">+' + (r.widths - 1) + '</span>' : ''}</td><td class="num">${mm(r.w)}</td><td class="num${r.long ? ' warn' : ''}">${mm(r.len)}</td><td>${r.ref ? LAYER[r.ref] + ', ' + mm(r.h) + ' mm' : '<span class="warn">none</span>'}</td><td class="num${r.off != null && Math.abs(r.off) > R.settings.tol / 100 ? ' warn' : ''}">${ohm(r.z0)}</td><td class="num">${r.target ? (r.target.diff ? r.target.z + ' Ω pair' : r.target.z + ' Ω') : '–'}</td><td class="num">${r.need != null ? mm(r.need) : '–'}</td><td class="num">${rd(r.delay, 0)}</td><td class="num">${mm(r.longAt)}</td></tr>`),
          `The impedance is that of one track alone; for a pair see the next table. "Long from": the length at which the track is long for its rise time and its impedance starts to matter.${more > 0 ? ' ' + more + ' short nets without a target are not listed.' : ''}`) +
        T('Pairs', [['Pair'], ['Kind'], ['Length +', 1], ['Length −', 1], ['Difference (mm)', 1], ['(ps)', 1], ['Gap (mm)', 1], ['Apart', 1], ['Impedance', 1], ['Should be', 1], ['Width for that (mm)', 1]],
          R.pairs.map(p => `<tr><td>${esc(p.p)} / ${esc(p.n)}</td><td>${CLASSES[p.cls]}</td><td class="num">${mm(p.lenP)}</td><td class="num">${mm(p.lenN)}</td><td class="num${p.diff > p.limit ? ' warn' : ''}">${mm(p.diff)}</td><td class="num">${rd(p.ps, 1)}</td><td class="num">${mm(p.gap)}</td><td class="num${p.apart > 0.25 ? ' warn' : ''}">${p.apart == null ? '–' : Math.round(p.apart * 100) + ' %'}</td><td class="num${p.off != null && Math.abs(p.off) > R.settings.tol / 100 ? ' warn' : ''}">${ohm(p.zdiff)}</td><td class="num">${p.target ? p.target + ' Ω' : '–'}</td><td class="num">${p.need != null ? mm(p.need) : '–'}</td></tr>`),
          'A pair carries one signal on two tracks. Both must be the same length and stay side by side at one gap. "Apart": the share of the length where they are not.') +
        T('Same length', [['Group'], ['Nets', 1], ['Longest'], ['(mm)', 1], ['Shortest'], ['(mm)', 1], ['Difference (mm)', 1], ['(ps)', 1]],
          R.groups.map(g => `<tr><td>${esc(g.name)}${g.auto ? ' <span class="muted">by name</span>' : ''}</td><td class="num">${g.nets.length}</td><td>${esc(g.longest)}</td><td class="num">${mm(g.nets[0].len)}</td><td>${esc(g.shortest)}</td><td class="num">${mm(g.nets[g.nets.length - 1].len)}</td><td class="num${g.spread > g.limit ? ' warn' : ''}">${mm(g.spread)}</td><td class="num">${rd(g.ps, 1)}</td></tr>`), 'Lengths include the way through vias.') +
        T('Ground under fast tracks', [['Net'], ['Layer'], ['What'], ['Length (mm)', 1]],
          R.ret.runs.map(r => `<tr><td>${esc(r.net)}</td><td>${LAYER[r.layer]}</td><td>${r.open ? 'no copper under it on the ' + LAYER[r.ref] + ' layer' : 'crosses a gap in the copper of the ' + LAYER[r.ref] + ' layer'}</td><td class="num">${mm(r.len)}</td></tr>`).concat(R.ret.vias.map(v => `<tr><td>${esc(v.net)}</td><td>via</td><td>no ground via within ${R.settings.viaDist} mm</td><td class="num">${v.nearest == null ? '–' : mm(v.nearest)}</td></tr>`)),
          R.method === 'filled' ? 'Checked against the copper areas as they are filled on the board.' : R.method === 'mixed' ? 'Copper areas you drew are checked as they are filled on the board. The inner planes of a 4-layer board are checked by a simpler test: the whole board, minus the keep-outs and the clearance around vias, pads and tracks of other nets.' : 'Checked by a simpler test, not the filled copper: inside the outline of the copper area, outside the keep-outs, and clear of the tracks, vias and pads of other nets on that layer.') +
        T('Tracks side by side', [['Net'], ['Net'], ['Layer'], ['Side by side (mm)', 1], ['Gap (mm)', 1], ['Ground under them (mm)', 1], ['Picked up', 1]],
          R.xtalk.slice(0, 30).map(x => `<tr><td>${esc(x.a)}</td><td>${esc(x.b)}</td><td>${LAYER[x.layer]}</td><td class="num">${mm(x.len)}</td><td class="num">${mm(x.gap)}</td><td class="num">${mm(x.h)}</td><td class="num${x.coupling >= R.settings.xtalkMax ? ' warn' : ''}">${rd(x.coupling, 1)} %</td></tr>`), 'Tracks closer than 3 × their height over the ground pick up each other\'s edges. "Picked up": the share of a fast edge on one track that appears on the other, at their rise time.') +
        R.supply.map(u => T('Supply ' + esc(u.net), [['Pin'], ['Current (A)', 1], ['From'], ['Resistance (mΩ)', 1], ['Lost (mV)', 1]],
          u.pins.map(p => `<tr><td>${esc(p.key)}</td><td class="num">${u.pins.find(q => q.ref === p.ref) === p ? `<input data-load="${esc(p.ref)}" class="n" value="${rd(p.amps * u.pins.filter(q => q.ref === p.ref).length, 4)}" style="width:64px">` : rd(p.amps, 4)}</td><td class="muted">${p.from === 'set' ? 'you' : p.from === 'PowerPilot' ? 'PowerPilot' : p.amps ? 'default' : 'passive part'}</td><td class="num">${p.mohm == null ? '–' : rd(p.mohm, 1)}</td><td class="num">${p.drop == null ? (p.joined ? '–' : u.pour ? 'copper area' : 'not joined') : rd(p.drop * 1000, 2)}</td></tr>`),
          `From <select data-src="${esc(u.net)}">${u.choices.map(k => `<option${k === u.source ? ' selected' : ''}>${esc(k)}</option>`).join('')}</select> through the tracks and vias, with all currents flowing at once.${u.pour ? ' This net also has a copper area: pins joined only through it show "copper area", and the real drop is lower than the tracks alone give.' : ''} Busiest track: ${u.segs.length ? rd(Math.max(...u.segs.map(g => g.amps)), 3) + ' A' : '–'}.`)).join('') +
        T('Capacitors at supply pins', [['Pin'], ['Net'], ['Nearest capacitor'], ['Distance (mm)', 1]], R.decaps.map(d => `<tr><td>${esc(d.key)}</td><td>${esc(d.net)}</td><td>${d.nearest ? esc(d.nearest.ref) : 'none on this net'}</td><td class="num warn">${d.nearest ? mm(d.nearest.dist) : '–'}</td></tr>`), `Supply pins of chips with no capacitor on the same net within ${R.settings.decapDist} mm, measured between pad centres.`);
      drawBoard();
    }
    const run = () => { try { R = analyse(D, s, h); } catch (e) { $('#sgOut').innerHTML = `<div class="card bad">SignalPilot could not check this board: ${esc(e.message || e)}</div>`; console.error(e); return false; } if (sel >= R.findings.length) sel = -1; return true; };
    const all = () => { if (!run()) return; drawSide(); drawOut(); };
    const onClick = e => {
      const t = e.target, fd = t.closest('[data-find]'), g = t.closest('[data-f]');
      if (t.dataset.untarget != null) { e.preventDefault(); delete s.targets[t.dataset.untarget]; }
      else if (t.dataset.ungroup != null) { e.preventDefault(); s.groups.splice(+t.dataset.ungroup, 1); }
      else if (t.id === 'sgTAdd') { const z = P.parseValue($('#sgTZ').value), n = $('#sgTNet').value; if (!n || !(z > 0)) { P.toast('Choose a net and give a value in ohms.', 4000); return; } s.targets[n] = { z, diff: !!$('#sgTKind').value }; }
      else if (t.id === 'sgGAdd') { const nets = $('#sgGNets').value.split(/[,;\s]+/).map(x => x.trim()).filter(Boolean), known = nets.filter(n => R.nets.some(r => r.net === n)); if (known.length < 2) { P.toast('Give two or more net names that have tracks on the board, with commas between them.', 5000); return; } s.groups.push({ name: $('#sgGName').value.trim().slice(0, 40) || known[0] + ' group', nets: known }); }
      else if (fd || g) { const i = +(fd ? fd.dataset.find : g.dataset.f); sel = sel === i ? -1 : i; drawBoard(); if (fd && sel >= 0 && R.findings[i].marks.length) { const b = $('#sgSvg'); if (b && b.scrollIntoView) b.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } return; }
      else return;
      sel = -1; save(); all();
    };
    const onChange = e => {
      const t = e.target, v = P.parseValue(t.value);
      if (t.dataset.k) { if (isFinite(v) && v > 0) s[t.dataset.k] = v; else delete s[t.dataset.k]; }
      else if (t.dataset.rise) { if (isFinite(v) && v > 0) s.rise[t.dataset.rise] = v; else delete s.rise[t.dataset.rise]; }
      else if (t.dataset.load) { if (isFinite(v) && v >= 0 && t.value.trim() !== '') s.loads[t.dataset.load] = v; else delete s.loads[t.dataset.load]; }
      else if (t.dataset.src) s.sources[t.dataset.src] = t.value;
      else return;
      sel = -1; save(); all();
    };
    root.addEventListener('click', onClick); root.addEventListener('change', onChange);
    all();
    return () => { const pending = !!timer; clearTimeout(timer); if (pending) P.saveSettings('signal', s); root.removeEventListener('click', onClick); root.removeEventListener('change', onChange); };
  }
  return { microstrip, stripline, diffZ, widthFor, trackR, viaR, capacity, widthForCurrent, stackup, refLayers, refOf, trackZ, netClass, pairs, groups, lengths, segments, padsOf, copperTest, pairGap, returnPath, crosstalk, supplyNet, decoupling, analyse, svg, helpers, settings, open, DEF, CLASSES };
})();
if (typeof Pilots !== 'undefined') Pilots.register({ id: 'signal', name: 'SignalPilot', icon: '≋', blurb: 'Impedance, length match, return path, supply drop',
  long: 'Checks the tracks of the board: the impedance of USB, antenna and other fast nets, pairs and buses of equal length, ground copper under every fast track, tracks too close side by side, voltage lost in supply tracks, and a capacitor at every supply pin. Estimates from formulas, not a field solver.', open: SignalPilot.open });
if (typeof module !== 'undefined') module.exports = SignalPilot;
