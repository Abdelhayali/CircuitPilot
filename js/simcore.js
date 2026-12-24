'use strict';
// The circuit solver of SimPilot: modified nodal analysis, the method SPICE uses.
//   SimCore.op(ckt)            DC operating point (Newton iteration, with source and gmin stepping when it is hard)
//   SimCore.ac(ckt, opts)      small-signal frequency sweep around the operating point (complex solve per frequency)
//   SimCore.tran(ckt, opts)    time response (backward Euler, Newton at every step)
//   SimCore.spice(ckt, opts)   the same circuit as a SPICE netlist (.cir) for ngspice or LTspice
// A circuit is { els: [...] }; node '0' is ground. Elements (n: name):
//   { t:'R', n, a, b, r }   { t:'C', n, a, b, c }   { t:'L', n, a, b, l }
//   { t:'V', n, p, m, dc, ac, wave }   wave: { type:'sine', offset, amp, freq, delay } | { type:'pulse', v1, v2, delay, rise, width, period } | { type:'ramp', v1, v2, time }
//   { t:'I', n, a, b, i }              a current i flowing from node a to node b through the element
//   { t:'D', n, a, k, is, nf }         diode / LED / Zener (bv, ibv for the breakdown)
//   { t:'Q', n, c, b, e, pnp, is, bf, br }      bipolar transistor (Ebers-Moll)
//   { t:'M', n, d, g, s, pmos, vt, kp, lambda } MOSFET (level 1)
//   { t:'OP', n, inp, inn, out, vp, vn, a0, gbw, sr, rin, rout, vos, iq, head }   op-amp macro model: one pole (gbw),
//        slew rate sr (V/s), output limited to the supply rails minus head, quiescent current iq
//   { t:'REG', n, vin, out, gnd, vset, dropout, iq, rout, eff, tss }          regulator: holds vset while the input
//        is high enough, follows the input minus dropout below that; eff (0..1) makes it a switching converter for
//        the input current; tss is the soft-start time in a time response
// Pure functions, no DOM: the tests run it in node (tools/test_simcore.mjs).
const SimCore = (() => {
  const VT = 0.025852, GMIN = 1e-12;

  // ---------- linear algebra (dense: circuits here are small) ----------
  function solveReal(A, b, n) {
    for (let k = 0; k < n; k++) {
      let p = k, best = Math.abs(A[k * n + k]);
      for (let i = k + 1; i < n; i++) { const v = Math.abs(A[i * n + k]); if (v > best) { best = v; p = i; } }
      if (best < 1e-300) return false;
      if (p !== k) { for (let j = k; j < n; j++) { const t = A[k * n + j]; A[k * n + j] = A[p * n + j]; A[p * n + j] = t; } const t = b[k]; b[k] = b[p]; b[p] = t; }
      const d = A[k * n + k];
      for (let i = k + 1; i < n; i++) {
        const f = A[i * n + k] / d; if (f === 0) continue;
        for (let j = k + 1; j < n; j++) A[i * n + j] -= f * A[k * n + j];
        b[i] -= f * b[k];
      }
    }
    for (let i = n - 1; i >= 0; i--) { let s = b[i]; for (let j = i + 1; j < n; j++) s -= A[i * n + j] * b[j]; b[i] = s / A[i * n + i]; }
    return true;
  }
  function solveComplex(Ar, Ai, br, bi, n) {
    for (let k = 0; k < n; k++) {
      let p = k, best = Ar[k * n + k] ** 2 + Ai[k * n + k] ** 2;
      for (let i = k + 1; i < n; i++) { const v = Ar[i * n + k] ** 2 + Ai[i * n + k] ** 2; if (v > best) { best = v; p = i; } }
      if (best < 1e-300) return false;
      if (p !== k) {
        for (let j = k; j < n; j++) { let t = Ar[k * n + j]; Ar[k * n + j] = Ar[p * n + j]; Ar[p * n + j] = t; t = Ai[k * n + j]; Ai[k * n + j] = Ai[p * n + j]; Ai[p * n + j] = t; }
        let t = br[k]; br[k] = br[p]; br[p] = t; t = bi[k]; bi[k] = bi[p]; bi[p] = t;
      }
      const dr = Ar[k * n + k], di = Ai[k * n + k], dd = dr * dr + di * di;
      for (let i = k + 1; i < n; i++) {
        const xr = Ar[i * n + k], xi = Ai[i * n + k]; if (xr === 0 && xi === 0) continue;
        const fr = (xr * dr + xi * di) / dd, fi = (xi * dr - xr * di) / dd;
        for (let j = k + 1; j < n; j++) { const ar = Ar[k * n + j], ai = Ai[k * n + j]; Ar[i * n + j] -= fr * ar - fi * ai; Ai[i * n + j] -= fr * ai + fi * ar; }
        br[i] -= fr * br[k] - fi * bi[k]; bi[i] -= fr * bi[k] + fi * br[k];
      }
    }
    for (let i = n - 1; i >= 0; i--) {
      let sr = br[i], si = bi[i];
      for (let j = i + 1; j < n; j++) { const ar = Ar[i * n + j], ai = Ai[i * n + j]; sr -= ar * br[j] - ai * bi[j]; si -= ar * bi[j] + ai * br[j]; }
      const dr = Ar[i * n + i], di = Ai[i * n + i], dd = dr * dr + di * di;
      br[i] = (sr * dr + si * di) / dd; bi[i] = (si * dr - sr * di) / dd;
    }
    return true;
  }

  // ---------- compile: node numbers and the extra unknowns (branch currents, internal nodes) ----------
  function compile(ckt) {
    const idx = new Map([['0', -1]]), names = [];
    const node = name => { const k = String(name == null ? '0' : name); if (/^(0|gnd)$/i.test(k)) return -1; if (!idx.has(k)) { idx.set(k, names.length); names.push(k); } return idx.get(k); };
    const els = ckt.els.map(e => Object.assign({}, e));
    for (const e of els) {
      if (e.t === 'R' || e.t === 'C' || e.t === 'L' || e.t === 'I') { e.A = node(e.a); e.B = node(e.b); }
      else if (e.t === 'V') { e.P = node(e.p); e.M = node(e.m); }
      else if (e.t === 'D') { e.A = node(e.a); e.K = node(e.k); }
      else if (e.t === 'Q') { e.C = node(e.c); e.B = node(e.b); e.E = node(e.e); }
      else if (e.t === 'M') { e.D = node(e.d); e.G = node(e.g); e.S = node(e.s); }
      else if (e.t === 'OP') { e.IP = node(e.inp); e.IN = node(e.inn); e.O = node(e.out); e.VP = node(e.vp); e.VN = node(e.vn); e.X = node('#' + e.n + '.x'); e.OI = node('#' + e.n + '.o'); }
      else if (e.t === 'REG') { e.I = node(e.vin); e.O = node(e.out); e.G = node(e.gnd); e.OI = node('#' + e.n + '.o'); }
      else throw new Error('Unknown element type ' + e.t);
    }
    let n = names.length;
    for (const e of els) if (e.t === 'V' || e.t === 'L' || e.t === 'OP' || e.t === 'REG') e.k = n++;
    return { els, names, idx, nv: names.length, n };
  }

  const srcAt = (e, t) => {
    const w = e.wave; if (!w || t == null) return +e.dc || 0;
    if (w.type === 'sine') return (+w.offset || 0) + (t < (+w.delay || 0) ? 0 : (+w.amp || 0) * Math.sin(2 * Math.PI * (+w.freq || 0) * (t - (+w.delay || 0))));
    if (w.type === 'ramp') return t >= (+w.time || 0) ? +w.v2 : (+w.v1 || 0) + ((+w.v2) - (+w.v1 || 0)) * t / Math.max(+w.time, 1e-12);
    if (w.type === 'pulse') {
      const d = +w.delay || 0, r = Math.max(+w.rise || 1e-9, 1e-12), wd = +w.width || 0, per = +w.period || 0;
      let tt = t - d; if (tt < 0) return +w.v1 || 0; if (per > 0) tt = tt % per;
      if (tt < r) return (+w.v1 || 0) + ((+w.v2) - (+w.v1 || 0)) * tt / r;
      if (wd <= 0 || tt < r + wd) return +w.v2;
      if (tt < 2 * r + wd) return (+w.v2) + ((+w.v1 || 0) - (+w.v2)) * (tt - r - wd) / r;
      return +w.v1 || 0;
    }
    return +e.dc || 0;
  };
  // limit the change of a junction voltage between Newton steps (as SPICE does), so exp() cannot run away
  let limited = false;      // set when a junction voltage was held back: the Newton loop then goes on
  function limitJ(vnew, vold, nvt, vcrit) {
    if (vnew > vcrit && Math.abs(vnew - vold) > 2 * nvt) {
      limited = true;
      if (vold > 0) { const a = 1 + (vnew - vold) / nvt; return a > 0 ? vold + nvt * Math.log(a) : vcrit; }
      return nvt * Math.log(vnew / nvt);
    }
    return vnew;
  }
  const sig = u => 1 / (1 + Math.exp(-Math.max(-60, Math.min(60, u)))), sp = u => u > 30 ? u : Math.log(1 + Math.exp(u));
  const softmin = (a, b, s) => { const m = Math.min(a, b); return m - s * Math.log(Math.exp(-(a - m) / s) + Math.exp(-(b - m) / s)); };

  // ---------- assemble the linearised system A x = z at the guess x ----------
  // mode 'dc' (capacitors open, inductors short) or 'tran' (st.h, st.prev, st.t); st.scale scales every source
  function assemble(c, x, mode, st, A, z) {
    const n = c.n, V = i => i < 0 ? 0 : x[i], tran = mode === 'tran', h = st.h, prev = st.prev, scale = st.scale == null ? 1 : st.scale, gmin = st.gmin || GMIN;
    A.fill(0); z.fill(0);
    const add = (i, j, v) => { if (i >= 0 && j >= 0) A[i * n + j] += v; }, rhs = (i, v) => { if (i >= 0) z[i] += v; };
    const G = (a, b, g) => { add(a, a, g); add(b, b, g); add(a, b, -g); add(b, a, -g); };
    const cur = (a, b, i) => { rhs(a, -i); rhs(b, i); };      // a current i from a to b through an element
    const Pv = i => i < 0 ? 0 : prev[i];
    for (let i = 0; i < c.nv; i++) A[i * n + i] += gmin;
    for (const e of c.els) {
      switch (e.t) {
        case 'R': G(e.A, e.B, 1 / Math.max(+e.r, 1e-6)); break;
        case 'C': if (tran) { const g = e.c / h; G(e.A, e.B, g); cur(e.A, e.B, -g * (Pv(e.A) - Pv(e.B))); } break;
        case 'L': add(e.A, e.k, 1); add(e.B, e.k, -1); add(e.k, e.A, 1); add(e.k, e.B, -1); if (tran) { A[e.k * n + e.k] -= e.l / h; z[e.k] -= e.l / h * prev[e.k]; } break;
        case 'V': add(e.P, e.k, 1); add(e.M, e.k, -1); add(e.k, e.P, 1); add(e.k, e.M, -1); z[e.k] += scale * srcAt(e, tran ? st.t : null); break;
        case 'I': cur(e.A, e.B, scale * (+e.i || 0)); break;
        case 'D': {
          const nvt = (e.nf || 1) * VT, is = e.is || 1e-14, vcrit = nvt * Math.log(nvt / (1.4142 * is));
          let vd = V(e.A) - V(e.K); vd = limitJ(vd, e._v == null ? 0 : e._v, nvt, vcrit); e._v = vd;
          const ex = Math.exp(Math.min(vd / nvt, 200)); let id = is * (ex - 1), gd = is / nvt * ex;
          if (e.bv && vd < 0) { const eb = Math.exp(Math.min(-(vd + e.bv) / VT, 200)), ib = e.ibv || 1e-3; id -= ib * eb; gd += ib / VT * eb; }   // Zener / breakdown
          gd += gmin; G(e.A, e.K, gd); cur(e.A, e.K, id - gd * vd);
          break;
        }
        case 'Q': {
          const s = e.pnp ? -1 : 1, is = e.is || 1e-14, bf = e.bf || 200, br = e.br || 2, vcrit = VT * Math.log(VT / (1.4142 * is));
          let vbe = s * (V(e.B) - V(e.E)), vbc = s * (V(e.B) - V(e.C));
          vbe = limitJ(vbe, e._be == null ? 0 : e._be, VT, vcrit); vbc = limitJ(vbc, e._bc == null ? 0 : e._bc, VT, vcrit); e._be = vbe; e._bc = vbc;
          const ee = Math.exp(Math.min(vbe / VT, 200)), ec = Math.exp(Math.min(vbc / VT, 200));
          const ife = is * (ee - 1), ire = is * (ec - 1), gfe = is / VT * ee, gre = is / VT * ec;
          // terminal currents (into the pin, NPN): ic = ife - ire - ire/br, ib = ife/bf + ire/br
          const ic = ife - ire - ire / br, ib = ife / bf + ire / br;
          const dic_be = gfe, dic_bc = -gre - gre / br, dib_be = gfe / bf, dib_bc = gre / br;
          // stamp: currents into C and B, out of E, as functions of vbe = vB - vE and vbc = vB - vC (times s for PNP)
          const st2 = (row, dbe, dbc, i0) => {
            add(row, e.B, dbe + dbc); add(row, e.E, -dbe); add(row, e.C, -dbc);
            rhs(row, -s * (i0 - dbe * vbe - dbc * vbc));
          };
          st2(e.C, dic_be, dic_bc, ic); st2(e.B, dib_be, dib_bc, ib); st2(e.E, -(dic_be + dib_be), -(dic_bc + dib_bc), -(ic + ib));
          for (const a of [e.C, e.B, e.E]) add(a, a, gmin);
          break;
        }
        case 'M': {
          const s = e.pmos ? -1 : 1, vt0 = Math.abs(e.vt == null ? 1.5 : e.vt), kp = e.kp || 0.5, lam = e.lambda || 0.01;
          let d = e.D, so = e.S, vds = s * (V(d) - V(so));
          if (vds < 0) { const t = d; d = so; so = t; vds = -vds; }            // the more positive end is the drain (NMOS)
          const vgs = s * (V(e.G) - V(so)), vov = vgs - vt0;
          let id = 0, gm = 0, gds = 0;
          if (vov > 0) {
            if (vds < vov) { id = kp * (vov * vds - vds * vds / 2) * (1 + lam * vds); gm = kp * vds * (1 + lam * vds); gds = kp * (vov - vds) * (1 + lam * vds) + kp * (vov * vds - vds * vds / 2) * lam; }
            else { id = kp / 2 * vov * vov * (1 + lam * vds); gm = kp * vov * (1 + lam * vds); gds = kp / 2 * vov * vov * lam; }
          }
          gds += 1e-9;
          // a current id from d to so: id ≈ id0 + gm (vgs - vgs0) + gds (vds - vds0), all in the NMOS frame
          add(d, e.G, gm); add(d, so, -gm - gds); add(d, d, gds); add(so, e.G, -gm); add(so, so, gm + gds); add(so, d, -gds);
          cur(d, so, s * (id - gm * vgs - gds * vds));
          break;
        }
        case 'OP': {
          // internal node x: a current gm·vd, limited to the slewing current, into R1 ‖ C1 (the pole), with a soft clamp
          // of x to the output swing; the output is mid-supply + v(x) behind rout
          const a0 = e.a0 || 1e5, gbw = e.gbw || 1e6, R1 = 1e6, C1 = a0 / (2 * Math.PI * gbw * R1), head = e.head == null ? 0.05 : e.head, gm = a0 / R1;
          const hHi = e.headHi == null ? head : e.headHi, hLo = e.headLo == null ? head : e.headLo;     // how close the output gets to each rail
          const imax = Math.max(1e-9, (e.sr || 0.5 * gbw) * C1), GC = 1, sm = 0.01;
          G(e.IP, e.IN, 1 / (e.rin || 1e12));
          const vsw = Math.max(0.02, (V(e.VP) - V(e.VN) - hHi - hLo) / 2), vdn = V(e.IP) - V(e.IN), vd = vdn + (e.vos || 0), vx = V(e.X);
          const th = Math.tanh(gm * vd / imax), i0 = imax * th, g = gm * (1 - th * th) + 1e-15;
          const ic = GC * sm * (sp((vx - vsw) / sm) - sp((-vx - vsw) / sm)), gc = GC * (sig((vx - vsw) / sm) + sig((-vx - vsw) / sm));
          add(e.X, e.X, 1 / R1 + gc); add(e.X, e.IP, -g); add(e.X, e.IN, g); rhs(e.X, i0 - g * vdn - (ic - gc * vx));
          if (tran) { const gcap = C1 / h; add(e.X, e.X, gcap); rhs(e.X, gcap * prev[e.X]); }
          add(e.k, e.OI, 1); add(e.k, e.VP, -0.5); add(e.k, e.VN, -0.5); add(e.k, e.X, -1); add(e.OI, e.k, 1); z[e.k] += (hLo - hHi) / 2;
          G(e.OI, e.O, 1 / (e.rout || 50));
          cur(e.VP, e.VN, scale * (e.iq || 0));
          break;
        }
        case 'REG': {
          const u = V(e.I) - V(e.G), sm = 0.02, ss = tran && e.tss > 0 ? 1 - Math.exp(-st.t / e.tss) : 1, target = (e.vset || 3.3) * ss, b = u - (e.dropout == null ? 0.2 : e.dropout);
          let f = softmin(target, b, sm), df = 1 / (1 + Math.exp((b - target) / sm));
          if (f < 0) { f = 0; df = 0; }
          add(e.k, e.OI, 1); add(e.k, e.G, -1 + df); add(e.k, e.I, -df); z[e.k] += f - df * u;
          add(e.OI, e.k, 1); add(e.G, e.k, -1);
          G(e.OI, e.O, 1 / (e.rout || 0.1));
          // the load current comes from the input: one to one (linear regulator) or by power (switching converter)
          const kg = e.eff ? Math.min(5, Math.max(0, f / Math.max(u, 0.1)) / e.eff) : 1, on = u > 0.3 ? 1 : 0;
          add(e.I, e.k, -kg); add(e.G, e.k, kg); cur(e.I, e.G, scale * on * (e.iq || 0));
          break;
        }
      }
    }
  }

  function newton(c, x, mode, st, max = 120) {
    const n = c.n, A = new Float64Array(n * n), z = new Float64Array(n);
    for (let it = 1; it <= max; it++) {
      limited = false;
      assemble(c, x, mode, st, A, z);
      if (!solveReal(A, z, n)) return 0;
      let worst = 0;
      for (let i = 0; i < n; i++) { if (!isFinite(z[i])) return 0; const d = Math.abs(z[i] - x[i]); const tol = (i < c.nv ? 1e-6 : 1e-9) + 1e-4 * Math.abs(z[i]); if (d / tol > worst) worst = d / tol; }
      // damp large steps of node voltages
      for (let i = 0; i < n; i++) { let d = z[i] - x[i]; if (i < c.nv && Math.abs(d) > 5) d = 5 * Math.sign(d); x[i] += d; }
      if (worst < 1 && it > 1 && !limited) return it;
    }
    return 0;
  }
  const resetLimits = c => { for (const e of c.els) { delete e._v; delete e._be; delete e._bc; } };

  // ---------- results as names ----------
  function read(c, x) {
    const v = { 0: 0 }, i = {}, V = k => k < 0 ? 0 : x[k];
    c.names.forEach((nm, k) => { if (nm[0] !== '#') v[nm] = x[k]; });
    for (const e of c.els) {
      if (e.t === 'R') i[e.n] = (V(e.A) - V(e.B)) / Math.max(+e.r, 1e-6);
      else if (e.t === 'V') i[e.n] = -x[e.k];                 // the current the source delivers out of its + pin
      else if (e.t === 'L') i[e.n] = x[e.k];
      else if (e.t === 'I') i[e.n] = +e.i || 0;
      else if (e.t === 'D') { const nvt = (e.nf || 1) * VT, vd = V(e.A) - V(e.K); i[e.n] = (e.is || 1e-14) * (Math.exp(Math.min(vd / nvt, 200)) - 1); }
      else if (e.t === 'OP') i[e.n] = -x[e.k];                // output current (out of the pin)
      else if (e.t === 'REG') i[e.n] = -x[e.k];               // load current
    }
    return { v, i };
  }

  // ---------- DC operating point ----------
  function op(ckt) {
    const c = compile(ckt), x = new Float64Array(c.n), warn = [];
    resetLimits(c);
    let it = newton(c, x, 'dc', {});
    if (!it) {                                  // sources up in steps
      x.fill(0); resetLimits(c); it = 1;
      for (let s = 0.05; s <= 1.0001 && it; s += 0.05) it = newton(c, x, 'dc', { scale: Math.min(1, s) });
      if (it) warn.push('The operating point needed source stepping.');
    }
    if (!it) {                                  // a leak on every node, taken away in steps
      x.fill(0); resetLimits(c); it = 1;
      for (const g of [1e-3, 1e-5, 1e-7, 1e-9, 1e-12]) { if (!it) break; it = newton(c, x, 'dc', { gmin: g }, 200); }
      if (it) warn.push('The operating point needed gmin stepping.');
    }
    const r = read(c, x);
    return { ok: !!it, x, v: r.v, i: r.i, warnings: it ? warn : ['The solver found no operating point. Check that every part has a path to ground and that the supplies are set.'], c };
  }

  // ---------- frequency sweep ----------
  // opts: { source: 'V1' (the source that gets amplitude 1), fstart, fstop, points (per decade) }
  function ac(ckt, opts = {}) {
    const o = op(ckt); if (!o.ok) return { ok: false, warnings: o.warnings };
    const c = o.c, n = c.n, G = new Float64Array(n * n), z = new Float64Array(n), B = new Float64Array(n * n);
    assemble(c, o.x, 'dc', {}, G, z);
    const badd = (i, j, v) => { if (i >= 0 && j >= 0) B[i * n + j] += v; };
    for (const e of c.els) {
      if (e.t === 'C') { badd(e.A, e.A, e.c); badd(e.B, e.B, e.c); badd(e.A, e.B, -e.c); badd(e.B, e.A, -e.c); }
      else if (e.t === 'L') B[e.k * n + e.k] -= e.l;
      else if (e.t === 'OP' && e.X >= 0) { const R1 = 1e6; B[e.X * n + e.X] += (e.a0 || 1e5) / (2 * Math.PI * (e.gbw || 1e6) * R1); }
    }
    // the drive: a voltage source at 1 V, or (opts.inject: [from, to]) a current of 1 A pushed from one node into another
    const inj = Array.isArray(opts.inject) ? opts.inject.map(nm => /^(0|gnd)$/i.test(String(nm)) ? -1 : c.idx.has(String(nm)) ? c.idx.get(String(nm)) : null) : null;
    if (inj && inj.some(v => v == null)) return { ok: false, warnings: ['A node of the injected current is not in the circuit.'] };
    const src = inj ? null : c.els.find(e => e.t === 'V' && e.n === opts.source) || c.els.find(e => e.t === 'V' && e.ac);
    if (!src && !inj) return { ok: false, warnings: ['Choose the input source for the frequency response.'] };
    const f0 = Math.max(1e-3, +opts.fstart || 1), f1 = Math.max(f0 * 10, +opts.fstop || 1e6), ppd = Math.max(5, Math.min(200, +opts.points || 40));
    const N = Math.ceil(Math.log10(f1 / f0) * ppd) + 1, f = new Float64Array(N), out = {};
    c.names.forEach(nm => { if (nm[0] !== '#') out[nm] = { re: new Float64Array(N), im: new Float64Array(N) }; });
    const Ar = new Float64Array(n * n), Ai = new Float64Array(n * n), br = new Float64Array(n), bi = new Float64Array(n);
    for (let q = 0; q < N; q++) {
      const fr = f0 * Math.pow(10, q / ppd), w = 2 * Math.PI * fr; f[q] = fr;
      Ar.set(G); for (let i = 0; i < n * n; i++) Ai[i] = w * B[i];
      br.fill(0); bi.fill(0); if (inj) { if (inj[0] >= 0) br[inj[0]] -= 1; if (inj[1] >= 0) br[inj[1]] += 1; } else br[src.k] = 1;
      if (!solveComplex(Ar, Ai, br, bi, n)) return { ok: false, warnings: ['The circuit cannot be solved at ' + fr.toPrecision(3) + ' Hz.'] };
      c.names.forEach((nm, k) => { if (nm[0] !== '#') { out[nm].re[q] = br[k]; out[nm].im[q] = bi[k]; } });
    }
    return { ok: true, f, v: out, op: o, warnings: o.warnings };
  }
  const mag = (r, k) => Math.hypot(r.re[k], r.im[k]), db = (r, k) => 20 * Math.log10(Math.max(mag(r, k), 1e-30)), phase = (r, k) => Math.atan2(r.im[k], r.re[k]) * 180 / Math.PI;
  // what a response looks like: gain in the pass band, the -3 dB corners, the kind of filter
  function describe(f, r) {
    const N = f.length, g = Array.from({ length: N }, (_, k) => db(r, k));
    let pk = 0; for (let k = 1; k < N; k++) if (g[k] > g[pk]) pk = k;
    const top = g[pk], cross = (a, b) => { const t = (top - 3 - g[a]) / (g[b] - g[a]); return f[a] * Math.pow(f[b] / f[a], t); };
    let lo = null, hi = null;
    for (let k = pk; k > 0; k--) if (g[k - 1] < top - 3) { lo = cross(k - 1, k); break; }
    for (let k = pk; k < N - 1; k++) if (g[k + 1] < top - 3) { hi = cross(k, k + 1); break; }
    const kind = lo && hi ? 'band-pass' : hi ? 'low-pass' : lo ? 'high-pass' : 'flat';
    return { peakDb: top, peakGain: Math.pow(10, top / 20), peakF: f[pk], lo, hi, kind, dcDb: g[0], hfDb: g[N - 1] };
  }

  // ---------- time response ----------
  // opts: { tstop, steps (default 2000), start: 'op' (from the operating point) | 'zero' (everything off at t = 0) }
  function tran(ckt, opts = {}) {
    const c = compile(ckt), n = c.n, tstop = Math.max(1e-9, +opts.tstop || 1e-3), steps = Math.max(50, Math.min(20000, Math.round(+opts.steps || 2000))), h = tstop / steps, warn = [];
    let x = new Float64Array(n);
    if (opts.start !== 'zero') {
      // the state before t = 0: every source at its value at t = 0
      const c0 = compile({ els: ckt.els.map(e => e.t === 'V' ? Object.assign({}, e, { dc: srcAt(e, 0), wave: null }) : e) });
      resetLimits(c0); const x0 = new Float64Array(n);
      let it = newton(c0, x0, 'dc', {});
      if (!it) { x0.fill(0); resetLimits(c0); it = 1; for (let s = 0.05; s <= 1.0001 && it; s += 0.05) it = newton(c0, x0, 'dc', { scale: Math.min(1, s) }); }
      if (it) x = x0; else warn.push('No starting point found: the time response starts with everything at 0 V.');
    }
    const t = new Float64Array(steps + 1), v = {}, cur = {};
    c.names.forEach(nm => { if (nm[0] !== '#') v[nm] = new Float64Array(steps + 1); });
    for (const e of c.els) if (e.t === 'V' || e.t === 'REG' || e.t === 'L') cur[e.n] = new Float64Array(steps + 1);
    const store = q => { c.names.forEach((nm, k) => { if (nm[0] !== '#') v[nm][q] = x[k]; }); for (const e of c.els) if (cur[e.n]) cur[e.n][q] = e.t === 'L' ? x[e.k] : -x[e.k]; };
    store(0); resetLimits(c);
    const prev = new Float64Array(n);
    for (let q = 1; q <= steps; q++) {
      prev.set(x); const tt = q * h;
      let it = newton(c, x, 'tran', { h, prev, t: tt }, 60);
      if (!it) {            // halve the step a few times across this interval
        x.set(prev); let okAll = true; const sub = 8, p2 = new Float64Array(n);
        for (let s = 1; s <= sub && okAll; s++) { p2.set(x); okAll = !!newton(c, x, 'tran', { h: h / sub, prev: p2, t: tt - h + s * h / sub }, 80); }
        if (!okAll) { warn.push('The time response stopped at ' + tt.toPrecision(3) + ' s: the solver did not settle.'); for (const k in v) v[k] = v[k].slice(0, q); for (const k in cur) cur[k] = cur[k].slice(0, q); return { ok: false, t: t.slice(0, q), v, i: cur, warnings: warn }; }
      }
      t[q] = tt; store(q);
    }
    return { ok: true, t, v, i: cur, warnings: warn };
  }

  // ---------- SPICE netlist ----------
  function spice(ckt, opts = {}) {
    const nn = s => /^(0|gnd)$/i.test(String(s)) ? '0' : String(s).replace(/[^\w+.-]/g, '_'), num = v => (+v).toExponential(6).replace(/\.?0+e/, 'e');
    const L = ['* ' + (opts.title || 'CircuitPilot design') + ' (netlist written by SimPilot)', '* Models here are the simple ones SimPilot uses. Replace them with the maker\'s SPICE models for exact work.'], models = new Set(), subs = new Set();
    for (const e of ckt.els) {
      const n = String(e.n).replace(/[^\w]/g, '_');
      if (e.t === 'R') L.push(`R${n} ${nn(e.a)} ${nn(e.b)} ${num(Math.max(e.r, 1e-6))}`);
      else if (e.t === 'C') L.push(`C${n} ${nn(e.a)} ${nn(e.b)} ${num(e.c)}`);
      else if (e.t === 'L') L.push(`L${n} ${nn(e.a)} ${nn(e.b)} ${num(e.l)}`);
      else if (e.t === 'I') L.push(`I${n} ${nn(e.a)} ${nn(e.b)} DC ${num(e.i || 0)}`);
      else if (e.t === 'V') {
        const w = e.wave; let s = `V${n} ${nn(e.p)} ${nn(e.m)} DC ${num(e.dc || 0)}`; if (e.ac) s += ` AC ${num(e.ac)}`;
        if (w && w.type === 'sine') s += ` SIN(${num(w.offset || 0)} ${num(w.amp || 0)} ${num(w.freq || 0)} ${num(w.delay || 0)})`;
        if (w && w.type === 'pulse') s += ` PULSE(${num(w.v1 || 0)} ${num(w.v2)} ${num(w.delay || 0)} ${num(w.rise || 1e-9)} ${num(w.rise || 1e-9)} ${num(w.width || 1)} ${num(w.period || 0)})`;
        if (w && w.type === 'ramp') s += ` PWL(0 ${num(w.v1 || 0)} ${num(w.time)} ${num(w.v2)})`;
        L.push(s);
      } else if (e.t === 'D') { const m = 'D_' + n; models.add(`.model ${m} D(IS=${num(e.is || 1e-14)} N=${num(e.nf || 1)}${e.bv ? ' BV=' + num(e.bv) + ' IBV=' + num(e.ibv || 1e-3) : ''})`); L.push(`D${n} ${nn(e.a)} ${nn(e.k)} ${m}`); }
      else if (e.t === 'Q') { const m = 'Q_' + n; models.add(`.model ${m} ${e.pnp ? 'PNP' : 'NPN'}(IS=${num(e.is || 1e-14)} BF=${num(e.bf || 200)} BR=${num(e.br || 2)})`); L.push(`Q${n} ${nn(e.c)} ${nn(e.b)} ${nn(e.e)} ${m}`); }
      else if (e.t === 'M') { const m = 'M_' + n; models.add(`.model ${m} ${e.pmos ? 'PMOS' : 'NMOS'}(LEVEL=1 VTO=${num((e.pmos ? -1 : 1) * Math.abs(e.vt == null ? 1.5 : e.vt))} KP=${num(e.kp || 0.5)} LAMBDA=${num(e.lambda || 0.01)})`); L.push(`M${n} ${nn(e.d)} ${nn(e.g)} ${nn(e.s)} ${nn(e.s)} ${m} L=1u W=1u`); }
      else if (e.t === 'OP') {
        const a0 = e.a0 || 1e5, gbw = e.gbw || 1e6, s = 'OPAMP_' + n;
        subs.add([`.subckt ${s} inp inn out vp vn`, `Rin inp inn ${num(e.rin || 1e12)}`, `Gm 0 x VALUE={${num((e.a0 || 1e5) / 1e6)}*(V(inp,inn)+${num(e.vos || 0)})}`, 'R1 x 0 1e6', `C1 x 0 ${num(a0 / (2 * Math.PI * gbw * 1e6))}`,
          `Eo oi 0 VALUE={(V(vp)+V(vn))/2 + max(min(V(x), (V(vp)-V(vn))/2-${num(e.head == null ? 0.05 : e.head)}), -((V(vp)-V(vn))/2-${num(e.head == null ? 0.05 : e.head)}))}`, `Ro oi out ${num(e.rout || 50)}`, `Iq vp vn ${num(e.iq || 0)}`, '.ends'].join('\n'));
        L.push(`X${n} ${nn(e.inp)} ${nn(e.inn)} ${nn(e.out)} ${nn(e.vp)} ${nn(e.vn)} ${s}`);
      } else if (e.t === 'REG') {
        L.push(`B${n} ${n}_oi ${nn(e.gnd)} V=max(0, min(${num(e.vset || 3.3)}, V(${nn(e.vin)},${nn(e.gnd)})-${num(e.dropout == null ? 0.2 : e.dropout)}))`, `R${n}_o ${n}_oi ${nn(e.out)} ${num(e.rout || 0.1)}`, `G${n}_in ${nn(e.vin)} ${nn(e.gnd)} VALUE={-I(B${n})}`, `I${n}_q ${nn(e.vin)} ${nn(e.gnd)} ${num(e.iq || 0)}`);
      }
    }
    L.push(...models, ...subs);
    if (opts.ac) L.push(`.ac dec ${opts.ac.points || 40} ${num(opts.ac.fstart || 1)} ${num(opts.ac.fstop || 1e6)}`);
    if (opts.tran) L.push(`.tran ${num((opts.tran.tstop || 1e-3) / 1000)} ${num(opts.tran.tstop || 1e-3)}`);
    L.push('.op', '.end', '');
    return L.join('\n');
  }

  return { op, ac, tran, spice, describe, mag, db, phase, compile, VT };
})();
if (typeof module !== 'undefined') module.exports = SimCore;
