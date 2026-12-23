'use strict';
// ChipPilot floor plan: the devices of an analog block at their real size, moved by hand or by the tool, with the wires the
// layout generator will draw. The arithmetic of rows, channels and wires is the one of chiplayout.py, so what is shown is what is drawn.
// The idea of a floor plan workbench with matching groups, net highlighting and a second reviewer comes from Virtuoso Floorplan
// (Sining Pan Group, Tsinghua University, MIT licence, https://github.com/BlackieOnly/virtuoso-floorplan); the code here is our own.
const ChipFloor = (() => {
  const snap = v => Math.round(v * 200) / 200, r2 = v => Math.round(v * 100) / 100;
  const PW = 0.38, PH = 0.42, STUB = 0.62;       // the via pad and the distance of two stubs, as in chiplayout.py
  const SUPPLY = /^(0|gnd|vss|vdd|avdd|avss|dvdd|dvss|vdda|vssa|vddd|vssd|tvdd|tvss|vcc|vee)!?$/i;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const isMos = d => d && (d.type === 'nmos' || d.type === 'pmos');
  const near = (a, b) => Math.abs(a - b) <= 1e-3 * Math.max(Math.abs(a), Math.abs(b), 1e-12);

  // ---------- the model: what the generator measured ----------
  // f = {units: [{name, base, unit, units, dummy, w, h, terms: [[pin, net, dx, dy]]}], rows, devices, gap, pitch, wire, wide, pins}
  function model(f) {
    const units = new Map(), dev = new Map(), list = f.devices.filter(d => !d.dummy);
    for (const u of f.units) if (!u.dummy) units.set(u.base + '.' + u.unit, u);
    for (const d of list) dev.set(d.name, Object.assign({}, d, { n: f.units.filter(u => u.base === d.name).length }));
    return { f, units, dev, names: list.map(d => d.name), pins: f.pins || [] };
  }
  // one row of a floor plan -> its units, left to right. xm1 = all units, xm1.2 = the second unit, %xm1 = an unused copy
  function expand(m, row) {
    const out = [];
    for (const t of row) {
      const dum = t[0] === '%', [base, unit] = t.replace(/^%/, '').split('.'), d = m.dev.get(base);
      if (!d) continue;
      if (dum) { if (isMos(d)) { const u = m.units.get(base + '.1'), b = d.nets.b; out.push({ token: '%' + base, base, dummy: true, w: u.w, h: u.h, terms: u.terms.map(([p, , x, y]) => [p, b, x, y]) }); } continue; }
      for (const k of unit ? [+unit] : Array.from({ length: d.n }, (_, i) => i + 1)) { const u = m.units.get(base + '.' + k); if (u) out.push({ token: d.n > 1 ? base + '.' + k : base, base, unit: k, w: u.w, h: u.h, terms: u.terms }); }
    }
    return out;
  }
  // the floor plan with every unit named exactly once; devices nobody placed go into a row of their own at the top
  function complete(m, rows) {
    const seen = new Set(), out = [];
    for (const row of rows || []) { const r = []; for (const u of expand(m, row)) { if (!u.dummy) { if (seen.has(u.token)) continue; seen.add(u.token); } r.push(u.token); } if (r.length) out.push(r); }
    const rest = []; for (const n of m.names) for (const u of expand(m, [n])) if (!seen.has(u.token)) rest.push(u.token);
    if (rest.length) out.push(rest);
    return out;
  }
  // short form for the netlist and the assistant: units that stand together in order become the name of the device
  function compact(m, rows) {
    return rows.map(row => { const out = []; for (let i = 0; i < row.length;) { const [b, u] = row[i].split('.'), n = m.dev.get(b.replace(/^%/, '')) ? m.dev.get(b.replace(/^%/, '')).n : 1; if (u === '1' && row.slice(i, i + n).every((t, k) => t === b + '.' + (k + 1)) && row.length >= i + n) { out.push(b); i += n; } else out.push(row[i++]); } return out; });
  }
  const text = rows => rows.map(r => r.join(' ')).join('\n');

  // ---------- where everything lands: the same steps as the generator ----------
  function place(m, rows, wires = true) {
    const { gap: GAP, pitch: P, wire: TW } = m.f, wide = m.f.wide || {}, wd = n => (wide[n] || [TW])[0], slots = n => 1 + Math.ceil((wd(n) - TW) / P - 1e-6);
    const lines = (nets, start, step) => { const o = {}; let k = 0; for (const n of nets) { o[n] = snap(start + step * (k + (slots(n) - 1) / 2)); k += slots(n); } return [o, k]; };
    const boxes = [], R = [], count = {}; let y = 0, width = 0;
    rows.forEach((row, ri) => {
      let x = 0, h = 0; const terms = [], nets = new Set();
      expand(m, row).forEach((u, i) => { boxes.push(Object.assign({}, u, { x, y, row: ri, i })); for (const [p, n, dx, dy] of u.terms) { terms.push({ p, net: n, x: x + dx, y: y + dy, u: boxes.length - 1 }); nets.add(n); } x += u.w + GAP; h = Math.max(h, u.h); });
      const names = [...nets].sort((a, b) => a < b ? -1 : a > b ? 1 : 0), ch0 = y + h + 1.5;
      for (const n of names) count[n] = (count[n] || 0) + 1;
      R.push({ y, h, ch0, terms, nets: names, width: x }); width = Math.max(width, x);
      y = ch0 + lines(names, 0, P)[1] * P + 1.5;
    });
    const spine = Object.keys(count).sort((a, b) => a < b ? -1 : a > b ? 1 : 0).filter(n => count[n] > 1 || m.pins.includes(n)), [sx, used] = lines(spine, -3, -P), left = -3 - used * P - 1.5, bottom = -4;
    const out = { boxes, rows: R, w: snap(width + 1) - snap(left), h: snap(y) - bottom, ox: snap(left), oy: bottom, seg: [], net: {} };
    const len = n => out.net[n] = out.net[n] || { len: 0, x0: 1e9, x1: -1e9, y0: 1e9, y1: -1e9 };
    const add = (n, layer, x0, y0, x1, y1) => { const q = len(n); q.len += Math.max(x1 - x0, y1 - y0); if (wires) out.seg.push([n, layer, x0, y0, x1, y1]); };
    const at = {};
    for (const r of R) {
      const ty = lines(r.nets, r.ch0, P)[0], by = {}, taken = [];
      for (const t of r.terms.slice().sort((a, b) => a.x - b.x)) {
        let px = snap(t.x); while (taken.some(u => Math.abs(px - u) < STUB)) px = snap(px + 0.1); taken.push(px);
        add(t.net, 3, px - TW / 2, t.y, px + TW / 2, ty[t.net]); (by[t.net] = by[t.net] || []).push(px);
      }
      for (const n of Object.keys(by)) {
        const x0 = n in sx ? sx[n] - Math.max(PW, wd(n)) / 2 : Math.min(...by[n]) - PW / 2, x1 = Math.max(Math.max(...by[n]) + PW / 2, x0 + 0.8);
        add(n, 4, x0, ty[n] - wd(n) / 2, x1, ty[n] + wd(n) / 2); (at[n] = at[n] || []).push(ty[n]);
      }
    }
    for (const n of spine) { const ys = at[n], y0 = m.pins.includes(n) ? bottom : Math.min(...ys) - PH / 2; add(n, 3, sx[n] - wd(n) / 2, y0, sx[n] + wd(n) / 2, Math.max(Math.max(...ys) + PH / 2, y0 + 0.8)); }
    out.pins = spine.filter(n => m.pins.includes(n)).map(n => ({ net: n, x0: sx[n] - wd(n) / 2, y0: bottom, x1: sx[n] + wd(n) / 2, y1: bottom + 1 }));
    out.wire = Object.entries(out.net).filter(([n]) => !SUPPLY.test(n)).reduce((s, [, q]) => s + q.len, 0);
    out.used = boxes.reduce((s, b) => s + b.w * b.h, 0);
    return out;
  }

  // ---------- which devices have to match ----------
  function groups(m) {
    const D = m.names.map(n => m.dev.get(n)), out = [], done = new Set(), finger = d => d.w / Math.max(1, d.ng || 1);
    const add = (kind, list, why) => { const key = list.map(d => d.name).sort().join(' '); if (list.length > 1 && !done.has(key)) { done.add(key); out.push({ kind, names: list.map(d => d.name), why }); } };
    const M = D.filter(isMos), same = (a, b) => a.kind === b.kind && near(a.l, b.l) && near(finger(a), finger(b));
    // mirrors: one gate net and one source net, the same length and finger; at least one of them sets the current (gate = drain) or two carry it
    const mir = new Map();
    for (const d of M) { if (d.nets.g === d.nets.s || SUPPLY.test(d.nets.g)) continue; const k = [d.kind, d.nets.g, d.nets.s, d.l.toPrecision(4), finger(d).toPrecision(4)].join('|'); (mir.get(k) || mir.set(k, []).get(k)).push(d); }
    for (const l of mir.values()) if (l.length > 1) add('mirror', l, `same gate (${l[0].nets.g}) and source (${l[0].nets.s})`);
    // pairs: one source net that is not a supply, different gates and drains; or two devices that drive each other
    for (let i = 0; i < M.length; i++) for (let j = i + 1; j < M.length; j++) {
      const a = M[i], b = M[j]; if (!same(a, b) || !near(a.w * (a.m || 1), b.w * (b.m || 1)) || a.nets.s !== b.nets.s) continue;
      if (a.nets.g === b.nets.d && b.nets.g === a.nets.d && a.nets.g !== a.nets.d) add('latch', [a, b], 'they drive each other');
      else if (a.nets.g !== b.nets.g && a.nets.d !== b.nets.d && !SUPPLY.test(a.nets.s) && !SUPPLY.test(a.nets.g) && !SUPPLY.test(b.nets.g)) add('pair', [a, b], `one source (${a.nets.s}), two inputs`);
    }
    // passives of the same size that share a net
    const pas = new Map();
    for (const d of D.filter(d => d.type === 'res' || d.type === 'cap')) { const k = [d.kind, d.w.toPrecision(4), d.l.toPrecision(4), d.b || 0].join('|'); (pas.get(k) || pas.set(k, []).get(k)).push(d); }
    for (const l of pas.values()) {
      const left = l.slice(); while (left.length) { const g = [left.shift()]; for (let grew = true; grew;) { grew = false; for (let i = 0; i < left.length; i++) { const nets = Object.values(left[i].nets).filter(n => !SUPPLY.test(n)); if (g.some(d => Object.values(d.nets).some(n => nets.includes(n)))) { g.push(left.splice(i, 1)[0]); grew = true; break; } } } if (g.length > 1 && g.length <= 16) add(g[0].type === 'res' ? 'resistors' : 'capacitors', g, 'same size, connected'); }
    }
    // a device belongs to one group: pairs first
    const own = {}, rank = { pair: 0, latch: 1, mirror: 2, resistors: 3, capacitors: 3 };
    return out.sort((a, b) => rank[a.kind] - rank[b.kind]).map(g => Object.assign(g, { names: g.names.filter(n => !own[n]) })).filter(g => { if (g.names.length < 2) return false; g.names.forEach(n => own[n] = 1); return true; });
  }
  const KIND = { pair: 'Input pair', latch: 'Cross-coupled pair', mirror: 'Current mirror', resistors: 'Resistors', capacitors: 'Capacitors' };

  // a symmetric order: every device spread evenly over both halves, what is left over in the middle (1 : 10 mirrors have the 1 in the centre)
  function symmetric(units) {
    const by = new Map(); for (const t of units) { const b = t.split('.')[0]; (by.get(b) || by.set(b, []).get(b)).push(t); }
    const half = [], mid = [], left = [], right = [];
    for (const [b, l] of by) { const q = l.slice(); if (q.length % 2) mid.push(q.splice(q.length >> 1, 1)[0]); for (let i = 0; i < q.length / 2; i++) half.push({ b, at: (i + 0.5) / (q.length / 2), a: q[i], z: q[q.length - 1 - i] }); }
    half.sort((p, q) => p.at - q.at || (p.b < q.b ? -1 : 1));
    for (const h of half) { left.push(h.a); right.unshift(h.z); }
    return left.concat(mid, right);
  }
  // devices whose fingers can be shared out: a pair of single devices with an even number of fingers becomes A B B A
  function splits(m, gs) {
    const out = {}; for (const g of gs) if (g.kind === 'pair' || g.kind === 'latch' || (g.kind === 'mirror' && g.names.length === 2)) { const l = g.names.map(n => m.dev.get(n)); if (l.every(d => isMos(d) && (d.m || 1) === 1 && (d.ng || 1) % 2 === 0)) for (const d of l) out[d.name] = 2; }
    return out;
  }

  // ---------- the review ----------
  function review(m, rows, gs = groups(m)) {
    const P = place(m, rows), notes = [], list = [];
    for (const g of gs) {
      const B = P.boxes.filter(b => !b.dummy && g.names.includes(b.base)), rowsOf = [...new Set(B.map(b => b.row))], q = { kind: g.kind, title: KIND[g.kind], names: g.names, why: g.why, bad: [], tips: [] };
      const cen = g.names.map(n => { const l = B.filter(b => b.base === n); return { n, x: l.reduce((s, b) => s + b.x + b.w / 2, 0) / l.length, y: l.reduce((s, b) => s + b.y + b.h / 2, 0) / l.length, k: l.length }; });
      q.offset = r2(Math.max(...cen.map(c => Math.hypot(c.x - cen[0].x, c.y - cen[0].y))));
      const spread = B.reduce((s, b) => Math.max(s, b.w), 0), apart = rowsOf.some(r => { const l = P.boxes.filter(b => b.row === r), i = l.map((b, k) => !b.dummy && g.names.includes(b.base) ? k : -1).filter(k => k >= 0); return i[i.length - 1] - i[0] + 1 !== i.length; });
      const units = cen.every(c => c.k > 1), centred = q.offset < 0.05 + 0.02 * spread;
      if (rowsOf.length > 1 && !centred) q.bad.push('in different rows');
      if (apart) q.bad.push('other devices stand between them');
      if (centred) q.ok = 'common centre'; else if (units) q.bad.push(`the centres are ${q.offset} µm apart: interleave the units`);
      else q.tips.push(`side by side, centres ${q.offset} µm apart` + (g.names.every(n => { const d = m.dev.get(n); return isMos(d) && (d.ng || 1) % 2 === 0; }) ? '; the fingers can be split to interleave them' : isMos(m.dev.get(g.names[0])) ? '; give them an even number of fingers or m = 2 to interleave them' : ''));
      if (isMos(m.dev.get(g.names[0]))) {
        const ends = rowsOf.every(r => { const l = P.boxes.filter(b => b.row === r), i = l.map((b, k) => !b.dummy && g.names.includes(b.base) ? k : -1).filter(k => k >= 0), a = l[i[0] - 1], z = l[i[i.length - 1] + 1], fits = b => b && (g.names.includes(b.base)) && b.dummy; return fits(a) && fits(z); });
        q.dummies = ends; if (!ends) q.tips.push('no unused devices at the ends');
      }
      list.push(q);
    }
    const area = P.w * P.h, fill = P.used / area;
    if (P.w / P.h > 3 || P.h / P.w > 3) notes.push(`The block is ${r2(P.w)} × ${r2(P.h)} µm: a squarer block has shorter wires.`);
    const wid = P.rows.map(r => r.width), k = wid.indexOf(Math.min(...wid)); if (rows.length > 1 && wid[k] < 0.5 * Math.max(...wid)) notes.push(`Row ${k + 1} is only ${Math.round(100 * wid[k] / Math.max(...wid))} % as wide as the widest row: space is wasted there.`);
    const longest = Object.entries(P.net).filter(([n]) => !SUPPLY.test(n)).map(([n, q]) => [n, r2(q.len)]).sort((a, b) => b[1] - a[1]).slice(0, 5);
    return { w: r2(P.w), h: r2(P.h), area: Math.round(area), fill: Math.round(100 * fill), wire: Math.round(P.wire), longest, groups: list, notes, bad: list.reduce((s, q) => s + q.bad.length, 0) };
  }
  function reviewText(m, rows) {
    const r = review(m, rows);
    return [`FLOOR PLAN: ${r.w} x ${r.h} um, ${r.area} um2, ${r.fill} % filled by devices, ${r.wire} um of signal wire`, ...compact(m, rows).map((l, i) => `row ${i + 1} (${i ? '' : 'bottom'}): ${l.join(' ')}`.replace(' ()', '')),
      'Longest nets: ' + r.longest.map(([n, l]) => `${n} ${l} um`).join(', '), ...r.groups.map(g => `${g.title} ${g.names.join(' ')} (${g.why}): ` + [g.ok, ...g.bad.map(b => 'PROBLEM ' + b), ...g.tips].filter(Boolean).join('; ')), ...r.notes].join('\n');
  }

  // ---------- the automatic floor plan ----------
  // Blocks (a matched group with its unused devices, or a single device) are exchanged and moved between rows; what counts is area, signal wire and groups in one piece.
  function auto(m, o = {}) {
    const gs = o.groups || groups(m), inG = new Set(gs.flatMap(g => g.names)), atoms = [], unitsOf = n => expand(m, [n]).map(u => u.token), wOf = l => expand(m, l).reduce((s, u) => s + u.w + m.f.gap, 0);
    const all = m.names.flatMap(unitsOf), roomy = Math.sqrt(expand(m, all).reduce((s, u) => s + (u.w + m.f.gap) * (u.h + 14), 0));
    for (const g of gs) {
      const u = g.names.flatMap(unitsOf), n = Math.max(1, Math.round(wOf(u) / (roomy * 1.5))), mos = isMos(m.dev.get(g.names[0])) && (o.dummies === 'all' || (o.dummies !== false && (g.kind === 'pair' || g.kind === 'latch')));      // unused devices cost area: by default only where the match matters most
      if (n === 1) { const s = symmetric(u); atoms.push(mos ? ['%' + s[0].split('.')[0], ...s, '%' + s[s.length - 1].split('.')[0]] : s); continue; }
      const bins = Array.from({ length: n }, () => []); g.names.forEach(q => unitsOf(q).forEach((t, i) => bins[i % n].push(t)));       // a very wide group: shared out over several rows
      for (const b of bins) if (b.length) { const s = symmetric(b); atoms.push(mos ? ['%' + s[0].split('.')[0], ...s, '%' + s[s.length - 1].split('.')[0]] : s); }
    }
    for (const n of m.names) if (!inG.has(n)) { const u = unitsOf(n), k = Math.max(1, Math.round(wOf(u) / (roomy * 1.5))), per = Math.ceil(u.length / k); for (let i = 0; i < u.length; i += per) atoms.push(u.slice(i, i + per)); }
    let seed = o.seed || 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, W = atoms.map(wOf), H = atoms.map(a => Math.max(...expand(m, a).map(u => u.h)));
    const cost = plan => { const rows = plan.filter(r => r.length).map(r => r.flatMap(i => atoms[i])), P = place(m, rows, false), long = Math.max(P.w / P.h, P.h / P.w); return P.w * P.h * (1 + 0.4 * Math.max(0, long - 1.6)) + (o.wire == null ? 3 : o.wire) * P.wire; };
    let best = null, bestC = 1e18;
    const n = atoms.length, want = Math.max(1, Math.round(W.reduce((s, w) => s + w, 0) / roomy));
    for (const R of [...new Set([want, Math.max(1, want - 1), want + 1])]) {
      const plan = Array.from({ length: R }, () => []), fill = Array(R).fill(0);            // high blocks first, into the emptiest row
      [...atoms.keys()].sort((a, b) => H[b] - H[a]).forEach(i => { const r = fill.indexOf(Math.min(...fill)); plan[r].push(i); fill[r] += W[i]; });
      let cur = plan, c = cost(cur); const steps = Math.min(o.steps || 2500, 200 + n * n * 60);
      if (c < bestC) { best = cur; bestC = c; }
      for (let k = 0; k < steps && n > 1; k++) {
        const T = c * 0.04 * Math.pow(1 - k / steps, 2) + 1e-9, q = cur.map(r => r.slice()), pick = () => { let j = Math.floor(rnd() * n); for (let r = 0; r < q.length; r++) { if (j < q[r].length) return [r, j]; j -= q[r].length; } return [0, 0]; };
        const [r1, i1] = pick(), u = rnd();
        if (u < 0.45) { const [r2_, i2] = pick(); [q[r1][i1], q[r2_][i2]] = [q[r2_][i2], q[r1][i1]]; }
        else if (u < 0.9) { const [a] = q[r1].splice(i1, 1), r = Math.floor(rnd() * q.length); q[r].splice(Math.floor(rnd() * (q[r].length + 1)), 0, a); }
        else { const r = Math.floor(rnd() * q.length); [q[r1], q[r]] = [q[r], q[r1]]; }
        const d = cost(q); if (d < c || rnd() < Math.exp((c - d) / T)) { cur = q; c = d; if (c < bestC) { best = cur; bestC = c; } }
      }
    }
    return best.filter(r => r.length).map(r => r.flatMap(i => atoms[i]));
  }

  // ---------- changes by hand ----------
  function move(rows, from, to) {          // from/to: {row, i}; to.fresh: a new row at to.row
    const q = rows.map(r => r.slice()), t = q[from.row][from.i]; if (t == null) return rows;
    q[from.row][from.i] = null;
    if (to.fresh) q.splice(to.row, 0, [t]); else q[to.row].splice(to.i, 0, t);
    return q.map(r => r.filter(x => x != null)).filter(r => r.length);
  }
  function withDummies(m, rows, names, on) {
    const kin = new Set(names); let out = rows.map(r => r.filter(t => !(t[0] === '%' && kin.has(t.slice(1)))));
    if (on) out = out.map(r => { const i = r.map((t, k) => kin.has(t.split('.')[0]) ? k : -1).filter(k => k >= 0); if (!i.length || !isMos(m.dev.get(names[0]))) return r; const a = i[0], z = i[i.length - 1]; return [...r.slice(0, a), '%' + r[a].split('.')[0], ...r.slice(a, z + 1), '%' + r[z].split('.')[0], ...r.slice(z + 1)]; });
    return out.filter(r => r.length);
  }
  function interleave(m, rows, names) {    // all units of the group, in a symmetric order, where the first of them stands
    const kin = new Set(names), at = rows.findIndex(r => r.some(t => kin.has(t.split('.')[0]))); if (at < 0) return rows;
    const i = rows[at].findIndex(t => kin.has(t.split('.')[0])), had = rows.some(r => r.some(t => t[0] === '%' && kin.has(t.slice(1)))), clean = r => r.filter(t => !kin.has(t.replace(/^%/, '').split('.')[0]));
    const before = clean(rows[at].slice(0, i)), out = rows.map((r, k) => k === at ? [...before, ...symmetric(names.flatMap(n => expand(m, [n]).map(u => u.token))), ...clean(rows[at].slice(i))] : clean(r)).filter(r => r.length);
    return had ? withDummies(m, out, names, true) : out;
  }

  // ---------- the picture ----------
  const TINT = ['#3b82f6', '#f59e0b', '#10b981', '#a855f7', '#ef4444', '#06b6d4', '#84cc16', '#ec4899'];
  function svg(m, rows, o = {}) {
    const P = place(m, rows), gs = o.groups || [], col = {}; gs.forEach((g, i) => g.names.forEach(n => col[n] = TINT[i % TINT.length]));
    const X = x => r2(x - P.ox), Y = y => r2(P.h - (y - P.oy)), net = o.net, F = Math.max(P.w, P.h) / 62, L = [];
    for (const r of P.rows) L.push(`<rect x="${X(0)}" y="${Y(r.y + r.h)}" width="${r2(P.w + P.ox)}" height="${r2(r.h)}" fill="var(--panel2)" opacity=".6"/>`);
    P.boxes.forEach(b => {
      const d = m.dev.get(b.base), c = col[b.base] || (isMos(d) ? '#94a3b8' : '#b08968'), on = net && b.terms.some(t => t[1] === net), sel = o.sel === b.token && o.selAt === b.row + ':' + b.i || (o.sel && o.sel.split('.')[0] === b.token.split('.')[0]);
      const fs = Math.max(1.1, Math.min(F * 1.15, b.h / 3.2, b.w / Math.max(3, b.token.length) * 1.55));
      L.push(`<g data-u="${b.row}:${b.i}" data-t="${esc(b.token)}" style="cursor:grab"><title>${esc(b.dummy ? 'unused copy of ' + b.base : `${b.token} · ${d.kind} · ${r2(b.w)} × ${r2(b.h)} µm\n` + Object.entries(d.nets).map(([p, n]) => p + ' = ' + n).join(', '))}</title><rect x="${X(b.x)}" y="${Y(b.y + b.h)}" width="${r2(b.w)}" height="${r2(b.h)}" rx=".5" fill="${c}" fill-opacity="${b.dummy ? .1 : on ? .75 : .34}" stroke="${sel ? 'var(--accent)' : c}" stroke-width="${r2(F * (sel ? .28 : .1))}"${b.dummy ? ` stroke-dasharray="${r2(F * .4)} ${r2(F * .3)}"` : ''}/><text x="${X(b.x + b.w / 2)}" y="${r2(+Y(b.y + b.h / 2) + fs * .35)}" font-size="${r2(fs)}" text-anchor="middle" fill="currentColor" style="pointer-events:none"${b.dummy ? ' opacity=".6"' : ''}>${esc(b.dummy ? 'dummy' : b.token)}</text></g>`);
    });
    if (o.wires !== false) for (const [n, layer, x0, y0, x1, y1] of P.seg) L.push(`<rect data-n="${esc(n)}" x="${X(x0)}" y="${Y(y1)}" width="${r2(Math.max(x1 - x0, .1))}" height="${r2(Math.max(y1 - y0, .1))}" fill="${net === n ? '#ef4444' : layer === 4 ? '#0ea5e9' : '#8b5cf6'}" opacity="${net ? net === n ? 1 : .12 : .6}" style="cursor:pointer"><title>${esc(n)} · Metal${layer}</title></rect>`);
    for (const d of o.drc || []) L.push(`<g><title>${esc(d.rule + ' near ' + d.near)}</title><circle cx="${r2(d.x)}" cy="${r2(P.h - d.y)}" r="${r2(F * .9)}" fill="none" stroke="#ef4444" stroke-width="${r2(F * .3)}"/></g>`);
    return `<svg viewBox="${r2(-F / 2)} ${r2(-F / 2)} ${r2(P.w + F)} ${r2(P.h + F)}" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:100%;display:block;touch-action:none;color:var(--strong,currentColor)" font-family="system-ui,sans-serif">${L.join('')}</svg>`;
  }
  // a point of the picture (µm, from its lower left corner) -> where a dragged device would land
  function target(m, rows, x, y) {
    const P = place(m, rows, false), px = x + P.ox, py = y + P.oy;
    for (let r = 0; r < P.rows.length; r++) {
      const q = P.rows[r], top = q.y + q.h, end = r + 1 < P.rows.length ? P.rows[r + 1].y : q.ch0 + 6;
      if (py < q.y - 1) return { row: r, fresh: true };
      if (py <= top + 0.5) { const l = P.boxes.filter(b => b.row === r), i = l.findIndex(b => px < b.x + b.w / 2); return { row: r, i: i < 0 ? l.length : i }; }
      if (py < end - 1) return { row: r + 1, fresh: true };
    }
    return { row: P.rows.length, fresh: true };
  }

  // ---------- the editor card ----------
  // host: {api, netlist(), process(), state (the project's analog part), save(), busy(), make(), pick(text, net), complete(system, prompt), say, toast, drc()}
  function mount(root, host) {
    const S = host.state; let m = null, rows = [], gs = [], net = '', sel = '', selAt = '', wires = true, undo = [], note = '', busy = false, second = S.review || null, drag = null, dead = false;
    const $ = q => root.querySelector(q), key = () => JSON.stringify([host.netlist().replace(/\s+/g, ' '), S.split || null, host.process()]);
    const keep = () => { S.rows = compact(m, rows); host.save(); };
    const change = next => { if (text(next) === text(rows)) return; undo.push(rows); undo = undo.slice(-40); rows = next; second = S.review = null; keep(); draw(); };
    async function measure(force) {
      if (busy) return; if (!force && m && S.floorKey === key()) return;
      busy = true; note = 'Measuring the devices with the generators of the process…'; draw();
      try { const k = key(), r = await host.api('floor', { netlist: host.netlist(), rows: S.rows || undefined, split: S.split || undefined, process: host.process() }); if (dead) return; S.floor = r.floor; S.floorKey = k; load(); note = ''; }
      catch (e) { note = e.message; } finally { busy = false; if (!dead) draw(); }
    }
    function load() { if (!S.floor) { m = null; return; } m = model(S.floor); gs = groups(m); rows = complete(m, S.rows || S.floor.rows); undo = []; if (sel && !m.dev.has(sel.replace(/^%/, '').split('.')[0])) sel = ''; }
    async function autoPlan() {
      if (!m || S.floorKey !== key()) await measure(true); if (!m || busy) return;
      const want = splits(m, gs); if (Object.keys(want).some(k => !(S.split || {})[k])) { S.split = Object.assign({}, S.split, want); S.rows = null; host.save(); await measure(true); if (!m || S.floorKey !== key()) return; }
      note = 'Looking for a good order…'; draw(); await new Promise(r => setTimeout(r, 30));
      const before = review(m, rows, gs), next = auto(m, { groups: gs }); note = ''; change(next); const now = review(m, rows, gs);
      host.toast(`Floor plan: ${now.w} × ${now.h} µm, ${now.wire} µm of signal wire (before: ${before.w} × ${before.h} µm, ${before.wire} µm)`, 7000);
    }
    async function secondLook() {
      if (busy || !m) return; busy = true; note = 'A second reviewer reads the circuit and the floor plan…'; draw();
      try { const t = await host.complete(REVIEWER + rulesText(), `NETLIST:\n${host.netlist()}\n\n${reviewText(m, rows)}\n\n${host.results()}`); second = S.review = { text: String(t || '').trim().slice(0, 6000), when: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }; host.save(); note = ''; }
      catch (e) { note = 'The review did not run: ' + e.message; } finally { busy = false; if (!dead) draw(); }
    }
    function draw() {
      if (dead) return;
      const old = m && S.floorKey !== key(), R = m ? review(m, rows, gs) : null, d = m && sel ? m.dev.get(sel.replace(/^%/, '').split('.')[0]) : null, g = d && gs.find(q => q.names.includes(d.name)), nets = m ? [...new Set(m.f.devices.flatMap(q => Object.values(q.nets)))].sort() : [];
      root.innerHTML = `<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center"><button data-f="measure" class="small${m && !old ? '' : ' primary'}"${busy ? ' disabled' : ''}>${m ? 'Measure again' : 'Open the floor plan'}</button>${m ? `<button data-f="auto" class="small"${busy ? ' disabled' : ''} title="Matched devices interleaved, unused devices at the ends, short wires, small area">Auto floor plan</button><button data-f="undo" class="small"${undo.length ? '' : ' disabled'}>Undo</button><label class="small muted"><input type="checkbox" data-f="wires"${wires ? ' checked' : ''}> Wires</label><select data-f="net" class="small" style="max-width:150px"><option value="">Show a net…</option>${nets.map(n => `<option${n === net ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select><button data-f="second" class="small"${busy ? ' disabled' : ''} title="Another request to the AI model, without the conversation: it only sees the circuit, the floor plan and the results">Second opinion</button>` : ''}<button data-f="rules" class="small">Layout rules</button></div>
        ${note ? `<div class="note" style="margin:6px 0">${esc(note)}</div>` : ''}${old && !busy ? '<div class="warnbox" style="margin:6px 0">The netlist changed since the devices were measured. Press Measure again.</div>' : ''}
        <div data-f="rulebox" class="hidden" style="margin:6px 0"><textarea data-f="ruletext" spellcheck="false" style="width:100%;height:130px;box-sizing:border-box;font:12px system-ui,sans-serif">${esc(getRules())}</textarea><div class="note">Sent to the AI model with every layout question and to the second reviewer. Kept in this browser. <a href="#" data-f="rulereset">Back to the standard rules</a></div></div>
        ${m ? `<div data-f="view" style="height:420px;resize:vertical;overflow:hidden;border:1px solid var(--line);border-radius:6px;margin-top:8px;background:var(--panel)">${svg(m, rows, { groups: gs, net, sel, selAt, wires, drc: text(compact(m, rows)) === host.drawnRows() ? host.drc() : [] })}</div>
        <div class="small" style="margin-top:6px" data-f="figures"><b>${R.w} × ${R.h} µm</b> · ${R.area} µm² · ${R.fill} % devices · ${R.wire} µm of signal wire <span class="muted">· longest: ${R.longest.slice(0, 3).map(([n, l]) => `<a href="#" data-net="${esc(n)}">${esc(n)}</a> ${l} µm`).join(', ')}</span></div>
        ${d ? `<div class="small" style="margin-top:4px" data-f="picked"><b>${esc(sel[0] === '%' ? 'Unused copy of ' + d.name : d.name)}</b> ${esc(d.kind)} · ${Object.entries(d.nets).map(([p, n]) => `${esc(p)} = <a href="#" data-net="${esc(n)}">${esc(n)}</a>`).join(', ')}${sel[0] === '%' ? ' <button class="small" data-f="drop">Remove it</button>' : ''}${g ? '' : ' <span class="muted">· no partner found that it has to match</span>'}</div>` : '<div class="note">Drag a device to another place or between two rows. Click a device or a wire to see its net and its line in the netlist.</div>'}
        ${R.groups.map((q, i) => `<div class="small" style="margin-top:5px" data-group="${i}"><span style="display:inline-block;width:9px;height:9px;border-radius:2px;background:${TINT[i % TINT.length]}"></span> <b>${esc(q.title)}</b> ${esc(q.names.join(' '))} · ${[q.ok ? `<span style="color:var(--good)">✓ ${esc(q.ok)}</span>` : '', ...q.bad.map(b => `<span style="color:var(--bad)">✗ ${esc(b)}</span>`), ...q.tips.map(b => `<span class="muted">${esc(b)}</span>`)].filter(Boolean).join(' · ')} ${isMos(m.dev.get(q.names[0])) ? `<button class="small" data-inter="${i}">Interleave</button> <button class="small" data-dum="${i}">${q.dummies ? 'Remove' : 'Add'} dummies</button>` : `<button class="small" data-inter="${i}">Put together</button>`}</div>`).join('')}
        ${R.notes.map(n => `<div class="note">${esc(n)}</div>`).join('')}
        ${second ? `<details open class="small" style="margin-top:8px"><summary><b>Second opinion</b> <span class="muted">${esc(second.when)}</span></summary><div data-f="secondtext" style="white-space:pre-wrap;margin-top:4px">${esc(second.text)}</div></details>` : ''}
        <div style="margin-top:8px"><button data-f="make" class="primary"${busy || host.busy() ? ' disabled' : ''}>Draw this floor plan (GDS, DRC, LVS)</button></div>` : '<div class="note" style="margin-top:6px">Shows every device at its real size, with the wires as they will be drawn. A few seconds; no layout has to be made first.</div>'}`;
    }
    const setNet = n => { net = net === n ? '' : n; draw(); host.pick('', net); };
    root.addEventListener('click', async e => {
      const t = e.target, f = t.dataset && t.dataset.f; if (t.dataset && t.dataset.net) { e.preventDefault(); setNet(t.dataset.net); return; }
      if (f === 'measure') await measure(true); else if (f === 'auto') await autoPlan(); else if (f === 'second') await secondLook();
      else if (f === 'undo' && undo.length) { rows = undo.pop(); keep(); draw(); }
      else if (f === 'rules') $('[data-f="rulebox"]').classList.toggle('hidden');
      else if (f === 'rulereset') { e.preventDefault(); setRules(''); $('[data-f="ruletext"]').value = getRules(); }
      else if (f === 'drop') { const [r, i] = selAt.split(':').map(Number); sel = ''; change(rows.map((q, k) => k === r ? q.filter((_, j) => j !== i) : q).filter(q => q.length)); }
      else if (f === 'make') host.make();
      else if (t.dataset && t.dataset.dum != null) { const q = review(m, rows, gs).groups[+t.dataset.dum]; change(withDummies(m, rows, q.names, !q.dummies)); }
      else if (t.dataset && t.dataset.inter != null) {
        const g = gs[+t.dataset.inter], one = splits(m, [g]); if (Object.keys(one).length) { S.split = Object.assign({}, S.split, one); S.rows = compact(m, rows).map(r => r.filter(x => !(x.split('.')[0] in one && x.includes('.')))); host.save(); await measure(true); if (!m || S.floorKey !== key()) return; }
        change(interleave(m, rows, g.names));
      }
    });
    root.addEventListener('change', e => { const f = e.target.dataset.f; if (f === 'wires') { wires = e.target.checked; draw(); } else if (f === 'net') { net = ''; if (e.target.value) setNet(e.target.value); else { draw(); host.pick('', ''); } } else if (f === 'ruletext') setRules(e.target.value); });
    // dragging: with the mouse, a pen or a finger
    const spot = e => { const s = $('[data-f="view"] svg'), c = s.getScreenCTM(); if (!c) return null; const P = place(m, rows, false); return [(e.clientX - c.e) / c.a, P.h - (e.clientY - c.f) / c.d]; };
    root.addEventListener('pointerdown', e => { const u = e.target.closest && e.target.closest('[data-u]'), n = e.target.dataset && e.target.dataset.n; if (n) { setNet(n); return; } if (!u || busy) return; e.preventDefault(); const [row, i] = u.dataset.u.split(':').map(Number); drag = { row, i, x: e.clientX, y: e.clientY, u, token: u.dataset.t, id: e.pointerId }; });
    const onMove = e => { if (!drag || e.pointerId !== drag.id) return; const s = $('[data-f="view"] svg'), c = s && s.getScreenCTM(); if (!c) return; if (!drag.on && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return; drag.on = true; drag.u.setAttribute('transform', `translate(${(e.clientX - drag.x) / c.a} ${(e.clientY - drag.y) / c.d})`); drag.u.style.opacity = .7; };
    const onUp = e => { if (!drag || e.pointerId !== drag.id) return; const q = drag; drag = null; if (!q.on) { const same = sel === q.token && selAt === q.row + ':' + q.i; sel = same ? '' : q.token; selAt = q.row + ':' + q.i; draw(); host.pick(same ? '' : q.token.replace(/^%/, '').split('.')[0], net); return; } const p = spot(e); if (p) { const to = target(m, rows, p[0], p[1]), next = move(rows, q, to); if (text(next) !== text(rows)) { sel = ''; change(next); return; } } draw(); };
    window.addEventListener('pointermove', onMove); window.addEventListener('pointerup', onUp); window.addEventListener('pointercancel', onUp);
    load(); draw();
    return { draw, refresh() { load(); draw(); }, measure, auto: autoPlan, take(f) { S.floor = f; S.floorKey = key(); const r = text(rows); load(); if (r && text(rows) !== r) second = S.review = null; draw(); }, reset() { S.floor = S.floorKey = S.split = S.review = null; second = null; m = null; rows = []; sel = net = note = ''; draw(); }, rows: () => m && S.floorKey === key() ? compact(m, rows) : null, place: () => m && S.floorKey === key() ? place(m, rows, false) : null, text: () => m && S.floorKey === key() ? reviewText(m, rows) : '', close() { dead = true; window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); window.removeEventListener('pointercancel', onUp); } };
  }

  // ---------- rules for the AI, and the second reviewer ----------
  const RULES = `- Input pairs, mirrors and loads that have to match stand in one row, interleaved around a common centre, with an unused device at each end.
- Follow the signal: input stage, second stage, output. Keep the output away from the inputs of a stage with much gain.
- Keep nodes with high impedance or high frequency short, and away from clocks.
- Supplies, grounds and outputs that carry more than 1 mA get wide wires (* wide:).
- Never change the circuit only to make DRC or LVS pass.`;
  const KEY = 'cp.chip.layoutrules', getRules = () => { try { return localStorage.getItem(KEY) || RULES; } catch (e) { return RULES; } }, setRules = t => { try { if (t && t.trim() && t.trim() !== RULES) localStorage.setItem(KEY, t.slice(0, 6000)); else localStorage.removeItem(KEY); } catch (e) { } };
  const rulesText = () => '\n\nLAYOUT RULES OF THE USER (preferences; they do not replace the rules of the process or the form of the answer):\n' + getRules();
  const REVIEWER = `You are an experienced analog layout engineer who reviews the work of somebody else. You get a netlist, its floor plan and the results of the tools. You did not make them; do not assume that they are right.
The generator draws rows of devices, bottom row first. Each row has a wiring channel above it, and nets that leave a row run down the left side. xm1.2 is the second unit of xm1; %xm1 is an unused device.
Check: which devices have to match and whether they do (centre, order, neighbours, same row); the signal path and coupling from outputs to inputs; long wires on sensitive nets; wires that are too thin for their current; anything in the netlist that will go wrong in the layout.
Use only what is in front of you: name devices, nets and numbers from it, and say when something cannot be judged from it. Never claim that DRC, LVS or a simulation passed unless the results say so.
Answer in plain text, at most 250 words: first line "VERDICT: ready" or "VERDICT: change first", then the findings, most important first, each with what to do. No praise.`;

  return { model, expand, complete, compact, place, groups, symmetric, splits, review, reviewText, auto, move, withDummies, interleave, svg, target, mount, getRules, setRules, rulesText, RULES, REVIEWER };
})();
if (typeof module !== 'undefined') module.exports = ChipFloor;
