'use strict';
// SimPilot, drawing mode: draw a circuit and simulate it, the way LTspice is used. Parts are placed on a grid, joined with
// wires, fed by voltage and current sources, and then run: operating point, time response, frequency response, DC sweep.
// The circuit lives in the design (settings 'simdraw'), apart from the board: nothing here reaches the PCB.
//   doc = { parts: [{ id, type, x, y, rot, name, value, ... }], wires: [[x0, y0, x1, y1], ...] }      x, y in grid steps
// netlist(doc) joins everything that touches (pins, wire ends, a pin or wire end lying on a wire, labels with the same name)
// into nodes and returns the elements for the solver in js/simcore.js. A ground symbol makes its node "0".
// Pure functions (pinsOf, netlist, analyses, EXAMPLES) are tested by tools/test_simdraw.mjs; open() is the editor.
const SimDraw = (() => {
  const G = 20;        // pixels per grid step
  // pins at rotation 0, in grid steps: [dx, dy, name]
  const TYPES = {
    R: { name: 'Resistor', prefix: 'R', value: '10k', unit: 'Ω', pins: [[-2, 0, '1'], [2, 0, '2']] },
    C: { name: 'Capacitor', prefix: 'C', value: '100n', unit: 'F', pins: [[-2, 0, '1'], [2, 0, '2']] },
    L: { name: 'Inductor', prefix: 'L', value: '10m', unit: 'H', pins: [[-2, 0, '1'], [2, 0, '2']] },
    D: { name: 'Diode', prefix: 'D', value: '', pins: [[-2, 0, 'A'], [2, 0, 'K']] },
    Z: { name: 'Zener diode', prefix: 'D', value: '5.1', unit: 'V', pins: [[-2, 0, 'A'], [2, 0, 'K']] },
    LED: { name: 'LED', prefix: 'D', value: '', pins: [[-2, 0, 'A'], [2, 0, 'K']] },
    V: { name: 'Voltage source', prefix: 'V', value: '5', unit: 'V', pins: [[0, -2, '+'], [0, 2, '-']] },
    I: { name: 'Current source', prefix: 'I', value: '1m', unit: 'A', pins: [[0, -2, '+'], [0, 2, '-']] },
    NPN: { name: 'NPN transistor', prefix: 'Q', value: '200', pins: [[-2, 0, 'B'], [1, -2, 'C'], [1, 2, 'E']] },
    PNP: { name: 'PNP transistor', prefix: 'Q', value: '200', pins: [[-2, 0, 'B'], [1, -2, 'C'], [1, 2, 'E']] },
    NMOS: { name: 'N-MOSFET', prefix: 'M', value: '1.5', pins: [[-2, 0, 'G'], [1, -2, 'D'], [1, 2, 'S']] },
    PMOS: { name: 'P-MOSFET', prefix: 'M', value: '1.5', pins: [[-2, 0, 'G'], [1, -2, 'D'], [1, 2, 'S']] },
    OP: { name: 'Op-amp', prefix: 'U', value: '1Meg', unit: 'Hz', pins: [[-3, -1, '-'], [-3, 1, '+'], [3, 0, 'out'], [0, -2, 'V+'], [0, 2, 'V-']] },
    GND: { name: 'Ground', prefix: '', value: '', pins: [[0, 0, '0']] },
    NET: { name: 'Net name', prefix: '', value: 'out', pins: [[0, 0, 'n']] },
  };
  // Named parts. These are typical figures from the datasheets for the simple models of the solver (gain, threshold, on-resistance
  // through kp, forward voltage, speed and noise of an op-amp), not the makers' own SPICE models.
  const VT_ = 0.02585, led = vf => ({ nf: 2, is: 0.01 / Math.exp(vf / (2 * VT_)) });
  const MODELS = {
    D: { '1N4148': { is: 2.5e-9, nf: 1.8 }, '1N4007': { is: 7e-10, nf: 1.45 }, '1N5819 (Schottky)': { is: 1e-5, nf: 1.05 }, 'BAT54 (Schottky)': { is: 2e-7, nf: 1.0 }, 'SS14 (Schottky)': { is: 2e-5, nf: 1.05 } },
    LED: { 'red (1.8 V)': led(1.8), 'yellow (2.0 V)': led(2.0), 'green (2.1 V)': led(2.1), 'blue (3.0 V)': led(3.0), 'white (3.0 V)': led(3.0), 'infrared (1.2 V)': led(1.2) },
    NPN: { '2N3904': { bf: 200, is: 6.7e-15 }, '2N2222': { bf: 200, is: 1.4e-14 }, 'BC547B': { bf: 290, is: 1.8e-14 }, 'BC337': { bf: 250, is: 4e-14 }, 'MMBT3904': { bf: 200, is: 6.7e-15 }, 'TIP31 (power)': { bf: 50, is: 1e-12 } },
    PNP: { '2N3906': { bf: 180, is: 1.4e-14 }, 'BC557B': { bf: 290, is: 2e-14 }, 'BC327': { bf: 250, is: 4e-14 }, 'MMBT3906': { bf: 180, is: 1.4e-14 }, 'TIP32 (power)': { bf: 50, is: 1e-12 } },
    NMOS: { '2N7000': { vt: 2.1, kp: 0.2 }, 'BSS138': { vt: 1.3, kp: 0.5 }, 'AO3400': { vt: 1.0, kp: 30 }, 'IRLZ44N': { vt: 1.5, kp: 40 }, 'IRF540N': { vt: 3.0, kp: 20 } },
    PMOS: { 'BSS84': { vt: 1.7, kp: 0.1 }, 'AO3401': { vt: 0.9, kp: 15 }, 'IRF9540N': { vt: 3.0, kp: 8 } },
    OP: { 'LM358': { gbw: 1e6, headHi: 1.5, headLo: 0.02, en: 40e-9, fc: 30, inn: 0.1e-12, iq: 500e-6 }, 'TL072': { gbw: 3e6, headHi: 1.5, headLo: 1.5, en: 18e-9, fc: 100, inn: 0.01e-12, iq: 1.4e-3 }, 'NE5532': { gbw: 10e6, headHi: 2, headLo: 2, en: 5e-9, fc: 30, inn: 0.7e-12, iq: 4e-3 },
      'MCP6002': { gbw: 1e6, headHi: 0.025, headLo: 0.025, en: 28e-9, fc: 1000, inn: 0.6e-15, iq: 100e-6 }, 'LMV358': { gbw: 1e6, headHi: 0.1, headLo: 0.07, en: 39e-9, fc: 300, inn: 0.2e-12, iq: 130e-6 }, 'TLV9062': { gbw: 10e6, headHi: 0.02, headLo: 0.02, en: 10e-9, fc: 1000, inn: 23e-15, iq: 540e-6 },
      'OPA333 (zero drift)': { gbw: 350e3, headHi: 0.03, headLo: 0.03, en: 55e-9, fc: 0, inn: 100e-15, iq: 17e-6 }, 'OPA2134': { gbw: 8e6, headHi: 2, headLo: 2, en: 8e-9, fc: 100, inn: 3e-15, iq: 4e-3 }, 'AD8605': { gbw: 10e6, headHi: 0.03, headLo: 0.03, en: 8e-9, fc: 500, inn: 10e-15, iq: 1e-3 }, 'OPA1612': { gbw: 40e6, headHi: 0.6, headLo: 0.6, en: 1.1e-9, fc: 20, inn: 1.7e-12, iq: 3.6e-3 } },
  };
  const modelOf = p => (p.model && MODELS[p.type] && MODELS[p.type][p.model]) || null;
  const MULT = { f: 1e-15, p: 1e-12, n: 1e-9, u: 1e-6, 'µ': 1e-6, m: 1e-3, k: 1e3, K: 1e3, meg: 1e6, M: 1e6, g: 1e9, G: 1e9 };
  // '4.7k' -> 4700, '100n', '2k2', '1Meg', '10m' (milli)
  function val(v) {
    const s = String(v == null ? '' : v).trim().replace(/,/g, '.').replace(/\s+/g, '').replace(/(ohms?|Ω|F|H|V|A|Hz)$/i, '');
    let m = /^([\d.]+)(meg|[fpnuµmkKMgG])(\d+)$/i.exec(s); if (m) return parseFloat(m[1] + '.' + m[3]) * (MULT[m[2]] || MULT[m[2].toLowerCase()] || 1);
    m = /^([-+]?[\d.]+(?:e[-+]?\d+)?)(meg|[fpnuµmkKMgG]?)$/i.exec(s); if (!m) return NaN;
    return parseFloat(m[1]) * (m[2] ? (/^meg$/i.test(m[2]) ? 1e6 : MULT[m[2]] || MULT[m[2].toLowerCase()] || NaN) : 1);
  }
  const rot = (dx, dy, r) => { for (let k = 0; k < (((r | 0) % 4) + 4) % 4; k++) [dx, dy] = [-dy, dx]; return [dx, dy]; };
  const pinsOf = p => (TYPES[p.type] ? TYPES[p.type].pins : []).map(([dx, dy, name]) => { const [a, b] = rot(dx, dy, p.rot); return { x: p.x + a, y: p.y + b, name }; });
  const key = (x, y) => x + ',' + y;
  const onSeg = (w, x, y) => { const [x0, y0, x1, y1] = w; if ((x1 - x0) * (y - y0) !== (y1 - y0) * (x - x0)) return false; return x >= Math.min(x0, x1) && x <= Math.max(x0, x1) && y >= Math.min(y0, y1) && y <= Math.max(y0, y1); };

  // -> { els, node: { 'x,y': name }, pin: { 'R1.1': name }, nodes: [names], errors, warnings }
  function netlist(doc) {
    const parts = (doc && doc.parts) || [], wires = (doc && doc.wires) || [], par = new Map(), errors = [], warnings = [];
    const find = k => { let r = k; while (par.get(r) !== r) r = par.get(r); while (par.get(k) !== r) { const n = par.get(k); par.set(k, r); k = n; } return r; };
    const add = k => { if (!par.has(k)) par.set(k, k); return k; }, join = (a, b) => { a = find(add(a)); b = find(add(b)); if (a !== b) par.set(a, b); };
    const pts = [];
    for (const p of parts) for (const q of pinsOf(p)) { add(key(q.x, q.y)); pts.push([q.x, q.y]); }
    for (const w of wires) { join(key(w[0], w[1]), key(w[2], w[3])); pts.push([w[0], w[1]], [w[2], w[3]]); }
    for (const w of wires) for (const [x, y] of pts) if (onSeg(w, x, y)) join(key(x, y), key(w[0], w[1]));
    const labels = new Map();          // the same name on two places joins them
    for (const p of parts) if (p.type === 'NET') { const n = String(p.value || '').trim().replace(/[^\w+.-]/g, '_'); if (!n) continue; const k = key(p.x, p.y); if (labels.has(n)) join(k, labels.get(n)); else labels.set(n, k); }
    const name = new Map(); let seq = 0;
    for (const p of parts) if (p.type === 'GND') name.set(find(key(p.x, p.y)), '0');
    for (const [n, k] of labels) { const r = find(k); if (name.get(r) === '0') { if (!/^(0|gnd)$/i.test(n)) warnings.push(`The name "${n}" sits on the ground net.`); } else if (!name.has(r)) name.set(r, /^(0|gnd)$/i.test(n) ? '0' : n); }
    const node = {}, of = (x, y) => { const r = find(add(key(x, y))); if (!name.has(r)) name.set(r, 'N' + (++seq)); return name.get(r); };
    const els = [], pin = {}, count = new Map();
    for (const p of parts) for (const q of pinsOf(p)) { const n = of(q.x, q.y); node[key(q.x, q.y)] = n; if (p.type !== 'GND' && p.type !== 'NET') { pin[p.name + '.' + q.name] = n; count.set(n, (count.get(n) || 0) + 1); } }
    for (const w of wires) { node[key(w[0], w[1])] = of(w[0], w[1]); node[key(w[2], w[3])] = of(w[2], w[3]); }
    const names = new Set();
    for (const p of parts) {
      if (p.type === 'GND' || p.type === 'NET') continue;
      const T = TYPES[p.type]; if (!T) continue;
      if (!p.name || names.has(p.name)) errors.push(`Two parts are called "${p.name || '(no name)'}": give each its own name.`); names.add(p.name);
      const n = k => pin[p.name + '.' + k], v = val(p.value), need = (what, ok = v > 0) => { if (!ok || !isFinite(v)) { errors.push(`${p.name}: "${p.value}" is not a ${what}.`); return false; } return true; };
      if (p.type === 'R') { if (need('resistance')) els.push({ t: 'R', n: p.name, a: n('1'), b: n('2'), r: Math.max(v, 1e-3) }); }
      else if (p.type === 'C') { if (need('capacitance')) els.push({ t: 'C', n: p.name, a: n('1'), b: n('2'), c: v }); }
      else if (p.type === 'L') { if (need('inductance')) els.push({ t: 'L', n: p.name, a: n('1'), b: n('2'), l: v }); }
      else if (p.type === 'D') els.push(Object.assign({ t: 'D', n: p.name, a: n('A'), k: n('K'), is: 2.5e-9, nf: 1.8 }, modelOf(p)));
      else if (p.type === 'LED') els.push(Object.assign({ t: 'D', n: p.name, a: n('A'), k: n('K'), is: 1e-18, nf: 1.9 }, modelOf(p)));
      else if (p.type === 'Z') { if (need('Zener voltage')) els.push({ t: 'D', n: p.name, a: n('A'), k: n('K'), is: 1e-14, nf: 1, bv: v, ibv: 5e-3 }); }
      else if (p.type === 'V') {
        const s = p.src || {}, e = { t: 'V', n: p.name, p: n('+'), m: n('-'), dc: isFinite(v) ? v : 0 }; if (+s.ac > 0) e.ac = +s.ac;
        if (s.kind === 'sine') { e.wave = { type: 'sine', offset: e.dc, amp: val(s.amp) || 0, freq: val(s.freq) || 0, delay: val(s.delay) || 0 }; if (!(e.wave.freq > 0)) errors.push(`${p.name}: a sine needs a frequency.`); }
        else if (s.kind === 'pulse') { const per = val(s.period) || 0; e.wave = { type: 'pulse', v1: e.dc, v2: isFinite(val(s.v2)) ? val(s.v2) : e.dc + 1, delay: val(s.delay) || 0, rise: val(s.rise) > 0 ? val(s.rise) : (per > 0 ? per / 1000 : 1e-7), width: val(s.width) > 0 ? val(s.width) : per / 2, period: per }; }
        els.push(e);
      }
      else if (p.type === 'I') { if (need('current', isFinite(v))) els.push({ t: 'I', n: p.name, a: n('+'), b: n('-'), i: v }); }
      else if (p.type === 'NPN' || p.type === 'PNP') els.push(Object.assign({ t: 'Q', n: p.name, c: n('C'), b: n('B'), e: n('E'), pnp: p.type === 'PNP', bf: v > 0 ? v : 200 }, modelOf(p)));
      else if (p.type === 'NMOS' || p.type === 'PMOS') els.push(Object.assign({ t: 'M', n: p.name, d: n('D'), g: n('G'), s: n('S'), pmos: p.type === 'PMOS', vt: v > 0 ? v : 1.5, kp: 0.5 }, modelOf(p)));
      else if (p.type === 'OP') { const m = modelOf(p) || {}; els.push({ t: 'OP', n: p.name, inp: n('+'), inn: n('-'), out: n('out'), vp: n('V+'), vn: n('V-'), a0: 1e5, gbw: m.gbw || (v > 0 ? v : 1e6), iq: m.iq || 0, vos: 0, headHi: m.headHi == null ? 0.03 : m.headHi, headLo: m.headLo == null ? 0.03 : m.headLo, rout: 50, en: m.en || 20e-9, fc: m.fc == null ? 100 : m.fc, in_: m.inn == null ? 10e-15 : m.inn }); }
    }
    const nodes = [...new Set(Object.values(node))].filter(n => n !== '0').sort((a, b) => Number(/^N\d+$/.test(a)) - Number(/^N\d+$/.test(b)) || a.localeCompare(b, undefined, { numeric: true }));
    if (els.length && !Object.values(node).includes('0')) errors.push('The circuit has no ground. Place a ground symbol: every voltage is measured against it.');
    if (els.length && !els.some(e => e.t === 'V' || e.t === 'I')) warnings.push('There is no source, so nothing will happen. Place a voltage source.');
    const open = Object.entries(pin).filter(([, n]) => n !== '0' && count.get(n) === 1 && !wires.some(w => node[key(w[0], w[1])] === n)).map(([k]) => k);
    if (open.length) warnings.push(`Not connected: ${open.slice(0, 8).join(', ')}${open.length > 8 ? ' and more' : ''}.`);
    return { els, node, pin, nodes, errors, warnings };
  }

  // ---------- the analyses (each takes what netlist() returned) ----------
  const sources = nl => nl.els.filter(e => e.t === 'V');
  function runOp(nl) { const r = SimCore.op({ els: nl.els }); return r.ok ? { ok: true, v: r.v, i: r.i, warnings: r.warnings || [] } : { ok: false, warnings: r.warnings || [] }; }
  // how long to show, when the user gives no time: a few periods of the slowest source, else 10 ms
  function autoStop(nl) { let t = 0; for (const e of sources(nl)) { const w = e.wave; if (w && w.type === 'sine' && w.freq > 0) t = Math.max(t, 5 / w.freq + (w.delay || 0)); if (w && w.type === 'pulse') t = Math.max(t, w.period > 0 ? 3 * w.period + (w.delay || 0) : (w.delay || 0) * 3 + (w.width || 0) * 2 || 0); } return t > 0 ? t : 0.01; }
  function runTran(nl, o = {}) { const tstop = +o.tstop > 0 ? +o.tstop : autoStop(nl), r = SimCore.tran({ els: nl.els }, { tstop, steps: Math.max(200, Math.min(8000, +o.steps || 2000)), start: o.start === 'zero' ? 'zero' : 'op' }); return Object.assign({ tstop }, r); }
  // the frequency response from one source (the one marked AC, else the first voltage source)
  function runAc(nl, o = {}) {
    const src = sources(nl).find(e => e.n === o.source) || sources(nl).find(e => e.ac) || sources(nl)[0]; if (!src) return { ok: false, warnings: ['Place a voltage source: the frequency response is measured from it.'] };
    const els = nl.els.map(e => e.t === 'V' ? Object.assign({}, e, { ac: e === src ? 1 : 0 }) : e), r = SimCore.ac({ els }, { source: src.n, fstart: +o.fstart || 1, fstop: +o.fstop || 1e6, points: 40 });
    return Object.assign({ source: src.n }, r);
  }
  // the operating point for every value of one source
  function runDc(nl, o = {}) {
    const src = nl.els.find(e => (e.t === 'V' || e.t === 'I') && e.n === o.source) || sources(nl)[0]; if (!src) return { ok: false, warnings: ['Place a source to sweep.'] };
    const a = +o.from, b = +o.to, n = Math.max(5, Math.min(401, Math.round(+o.points || 101))); if (!isFinite(a) || !isFinite(b) || a === b) return { ok: false, warnings: ['Give two different values for the sweep.'] };
    const x = [], v = {}; let good = 0;
    for (let k = 0; k < n; k++) { const s = a + (b - a) * k / (n - 1), r = SimCore.op({ els: nl.els.map(e => e === src ? Object.assign({}, e, e.t === 'V' ? { dc: s, wave: null } : { i: s }) : e) }); x.push(s); if (r.ok) good++; for (const nd of nl.nodes) (v[nd] = v[nd] || []).push(r.ok && r.v[nd] != null ? r.v[nd] : NaN); }
    return { ok: good > 0, source: src.n, unit: src.t === 'V' ? 'V' : 'A', x, v, warnings: good < n ? [`${n - good} of ${n} points have no solution.`] : [] };
  }

  // ---------- ready circuits to start from ----------
  const P = (type, name, x, y, r, value, more) => Object.assign({ id: name || type + x + '_' + y, type, name: name || '', x, y, rot: r || 0, value: value == null ? TYPES[type].value : value }, more || {});
  const EXAMPLES = {
    rc: { name: 'RC low-pass filter', run: 'ac', doc: { parts: [P('V', 'V1', 6, 10, 0, '0', { src: { kind: 'sine', amp: '1', freq: '1k', ac: 1 } }), P('R', 'R1', 12, 8, 0, '1k'), P('C', 'C1', 16, 10, 1, '100n'), P('GND', '', 6, 12), P('NET', '', 18, 8, 0, 'out'), P('NET', '', 6, 8, 0, 'in')], wires: [[6, 8, 10, 8], [14, 8, 18, 8], [6, 12, 16, 12]] } },
    inv: { name: 'Inverting amplifier (gain −10)', run: 'tran', doc: { parts: [P('V', 'V1', 6, 11, 0, '0', { src: { kind: 'sine', amp: '0.1', freq: '1k', ac: 1 } }), P('R', 'R1', 10, 9, 0, '1k'), P('R', 'R2', 16, 5, 0, '10k'), P('OP', 'U1', 16, 10, 0, '1Meg'), P('GND', '', 6, 13), P('GND', '', 13, 13), P('NET', '', 20, 10, 0, 'out'), P('NET', '', 6, 9, 0, 'in'),
      P('V', 'V2', 26, 7, 0, '5'), P('V', 'V3', 26, 13, 0, '5'), P('GND', '', 28, 10), P('NET', '', 26, 5, 0, 'vcc'), P('NET', '', 16, 8, 0, 'vcc'), P('NET', '', 26, 15, 0, 'vee'), P('NET', '', 16, 12, 0, 'vee')],
      wires: [[6, 9, 8, 9], [12, 9, 13, 9], [13, 9, 13, 5], [13, 5, 14, 5], [18, 5, 20, 5], [20, 5, 20, 10], [19, 10, 20, 10], [13, 11, 13, 13], [26, 9, 26, 11], [26, 10, 28, 10]] } },
    rect: { name: 'Rectifier with a smoothing capacitor', run: 'tran', doc: { parts: [P('V', 'V1', 6, 10, 0, '0', { src: { kind: 'sine', amp: '5', freq: '50' } }), P('D', 'D1', 10, 8, 0, ''), P('R', 'R1', 14, 10, 1, '1k'), P('C', 'C1', 17, 10, 1, '47u'), P('GND', '', 6, 12), P('NET', '', 19, 8, 0, 'out'), P('NET', '', 6, 8, 0, 'in')], wires: [[6, 8, 8, 8], [12, 8, 19, 8], [6, 12, 17, 12]] } },
    ce: { name: 'Transistor amplifier (common emitter)', run: 'tran', doc: { parts: [P('V', 'V2', 26, 8, 0, '9'), P('GND', '', 26, 10), P('NET', '', 26, 6, 0, 'vcc'), P('NET', '', 14, 4, 0, 'vcc'), P('NET', '', 19, 4, 0, 'vcc'), P('R', 'R1', 14, 6, 1, '47k'), P('R', 'R2', 14, 12, 1, '10k'), P('R', 'R3', 19, 6, 1, '2.2k'), P('R', 'R4', 19, 14, 1, '470'),
      P('NPN', 'Q1', 18, 10, 0, '200'), P('C', 'C1', 11, 10, 0, '1u'), P('V', 'V1', 7, 12, 0, '0', { src: { kind: 'sine', amp: '10m', freq: '1k', ac: 1 } }), P('GND', '', 7, 14), P('GND', '', 14, 14), P('GND', '', 19, 16), P('NET', '', 21, 8, 0, 'out'), P('NET', '', 7, 10, 0, 'in')],
      wires: [[7, 10, 9, 10], [13, 10, 16, 10], [14, 8, 14, 10], [19, 8, 21, 8]] } },
  };
  const blank = () => ({ parts: [], wires: [] });
  // a free name for a new part of this type: R1, R2 ...
  function nextName(doc, type) { const pre = TYPES[type].prefix; if (!pre) return ''; const used = new Set(doc.parts.map(p => p.name)); for (let i = 1; ; i++) if (!used.has(pre + i)) return pre + i; }
  // the wires from a to b: straight when on one line, else along x first and then y
  const route = (a, b) => (a[0] === b[0] && a[1] === b[1]) ? [] : (a[0] === b[0] || a[1] === b[1]) ? [[a[0], a[1], b[0], b[1]]] : [[a[0], a[1], b[0], a[1]], [b[0], a[1], b[0], b[1]]];

  // ---------- drawing ----------
  const SYM = {
    R: '<path d="M-40 0H-24l4-8 8 16 8-16 8 16 8-16 8 16 4-8H40"/>', C: '<path d="M-40 0H-5M5 0H40M-5-13V13M5-13V13"/>', L: '<path d="M-40 0H-24a8 8 0 0 1 16 0a8 8 0 0 1 16 0a8 8 0 0 1 16 0H40"/>',
    D: '<path d="M-40 0H-9M9 0H40M-9-11V11L9 0ZM9-11V11"/>', Z: '<path d="M-40 0H-9M9 0H40M-9-11V11L9 0ZM9-11V11M9-11H4M9 11H14"/>', LED: '<path d="M-40 0H-9M9 0H40M-9-11V11L9 0ZM9-11V11M-2-16l7-8M6-13l7-8"/>',
    V: '<path d="M0-40V-22M0 22V40M-6-10H6M0-16V-4M-6 11H6"/><circle r="22"/>', I: '<path d="M0-40V-22M0 22V40M0-12V12M-5 6L0 13L5 6"/><circle r="22"/>',
    NPN: '<path d="M-40 0H-8M-8-14V14M-8-6L20-24V-40M-8 6L20 24V40M20 24L10 22M20 24L15 15"/>', PNP: '<path d="M-40 0H-8M-8-14V14M-8-6L20-24V-40M-8 6L20 24V40M-8 6L2 8M-8 6L-3 15"/>',
    NMOS: '<path d="M-40 0H-13M-13-12V12M-7-14V14M-7-10H20V-40M-7 10H20V40M-7 0H20V10M-7 0L1-4M-7 0L1 4"/>', PMOS: '<path d="M-40 0H-18M-13-12V12M-7-14V14M-7-10H20V-40M-7 10H20V40M-7 0H20V-10M20 0L12-4M20 0L12 4"/><circle cx="-15.5" cy="0" r="2.5"/>',
    OP: '<path d="M-40-40V40L40 0ZM-60-20H-40M-60 20H-40M40 0H60M0-40V-20M0 40V20M-33-20H-25M-33 20H-25M-29 16V24"/>', GND: '<path d="M0 0V8M-10 8H10M-6 12H6M-2 16H2"/>', NET: '<path d="M0 0L6-6H10M0 0L6 6H10"/>',
  };
  function svg(doc, o = {}) {
    const size = sheet(doc), W = (o.cols || size[0]) * G, H = (o.rows || size[1]) * G, z = +o.zoom > 0 ? +o.zoom : 1, nl = o.nl || netlist(doc), sel = o.sel, esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const ends = new Map(); const bump = (x, y) => ends.set(key(x, y), (ends.get(key(x, y)) || 0) + 1);
    for (const w of doc.wires) { bump(w[0], w[1]); bump(w[2], w[3]); } for (const p of doc.parts) for (const q of pinsOf(p)) bump(q.x, q.y);
    for (const w of doc.wires) for (const [k] of ends) { const [x, y] = k.split(',').map(Number); if (onSeg(w, x, y) && !(x === w[0] && y === w[1]) && !(x === w[2] && y === w[3])) ends.set(k, ends.get(k) + 2); }
    const volts = o.volts || null, shown = new Set(), vt = [];
    if (volts) for (const [k, n] of Object.entries(nl.node)) { if (n === '0' || shown.has(n) || volts[n] == null) continue; shown.add(n); const [x, y] = k.split(',').map(Number); vt.push(`<text x="${x * G + 5}" y="${y * G - 6}" class="sd-volt">${(+volts[n].toPrecision(4))} V</text>`); }
    return `<svg xmlns="http://www.w3.org/2000/svg" id="sdSvg" width="${Math.round(W * z)}" height="${Math.round(H * z)}" viewBox="0 0 ${W} ${H}" style="display:block;touch-action:none;user-select:none">
<defs><pattern id="sdGrid" width="${G}" height="${G}" patternUnits="userSpaceOnUse"><circle cx="0" cy="0" r="1" class="sd-dot"/></pattern></defs><rect width="${W}" height="${H}" fill="url(#sdGrid)"/>
${doc.wires.map((w, i) => `<line x1="${w[0] * G}" y1="${w[1] * G}" x2="${w[2] * G}" y2="${w[3] * G}" class="sd-wire${sel === 'w' + i ? ' sd-sel' : ''}${o.probe && o.probe.includes(nl.node[key(w[0], w[1])]) ? ' sd-probe' : ''}"/>`).join('')}
${[...ends].filter(([, n]) => n >= 3).map(([k]) => { const [x, y] = k.split(',').map(Number); return `<circle cx="${x * G}" cy="${y * G}" r="3.2" class="sd-junc"/>`; }).join('')}
${doc.parts.map(p => { const T = TYPES[p.type], pins = pinsOf(p), lone = p.type !== 'GND' && p.type !== 'NET' ? pins.filter(q => (ends.get(key(q.x, q.y)) || 0) < 2) : [], vert = (p.rot | 0) % 2 === 1, two = T.pins.length === 2 && T.pins[0][1] === 0, tall = two ? vert : !vert && (p.type === 'V' || p.type === 'I');
    const tx = p.type === 'NET' ? p.x * G + 14 : p.type === 'OP' ? p.x * G + 12 : (two && !vert) ? p.x * G : p.x * G + (p.type === 'V' || p.type === 'I' ? 28 : two ? 16 : 26), ty = (two && !vert) ? p.y * G - 16 : p.type === 'OP' ? p.y * G + 36 : p.y * G - 3, anchor = (two && !vert) ? 'middle' : 'start';
    const label = p.type === 'GND' ? '' : p.type === 'NET' ? `<text x="${tx}" y="${p.y * G + 4}" class="sd-name">${esc(p.value)}</text>` : `<text x="${tx}" y="${ty}" text-anchor="${anchor}" class="sd-name">${esc(p.name)}</text><text x="${tx}" y="${(two && !vert) ? p.y * G + 26 : ty + 14}" text-anchor="${anchor}" class="sd-val">${esc(valueText(p))}</text>`;
    return `<g data-part="${esc(p.id)}" class="sd-part${sel === p.id ? ' sd-sel' : ''}"><g transform="translate(${p.x * G} ${p.y * G}) rotate(${(p.rot | 0) * 90})">${SYM[p.type] || ''}<rect x="${p.type === 'OP' ? -60 : -40}" y="${p.type === 'OP' ? -40 : p.type === 'GND' || p.type === 'NET' ? -10 : tall || true ? -24 : -14}" width="${p.type === 'OP' ? 120 : p.type === 'GND' || p.type === 'NET' ? 22 : 80}" height="${p.type === 'OP' ? 80 : p.type === 'GND' || p.type === 'NET' ? 28 : 48}" class="sd-hit"/></g>${label}${lone.map(q => `<circle cx="${q.x * G}" cy="${q.y * G}" r="3.5" class="sd-open"/>`).join('')}</g>`; }).join('')}
${vt.join('')}${o.ghost || ''}</svg>`;
  }
  // the sheet in grid steps: at least 46 × 26, and always some room beyond the last part or wire
  function sheet(doc) { let x = 0, y = 0; for (const p of (doc && doc.parts) || []) { x = Math.max(x, p.x); y = Math.max(y, p.y); } for (const w of (doc && doc.wires) || []) { x = Math.max(x, w[0], w[2]); y = Math.max(y, w[1], w[3]); } return [Math.max(46, x + 14), Math.max(26, y + 10)]; }
  // a part moved or turned takes the wires on its pins along. before: the pins as they were ([{x, y}]); the part has its new place.
  // A wire that is no longer straight becomes two pieces, along and then up.
  function follow(doc, p, before) {
    const now = pinsOf(p), out = [];
    for (const w of doc.wires) {
      const a = before.findIndex(q => q.x === w[0] && q.y === w[1]), b = before.findIndex(q => q.x === w[2] && q.y === w[3]);
      if (a < 0 && b < 0) { out.push(w); continue; }
      const s = a >= 0 ? [now[a].x, now[a].y] : [w[0], w[1]], e = b >= 0 ? [now[b].x, now[b].y] : [w[2], w[3]];
      out.push(...(a >= 0 && b < 0 ? route(e, s).map(q => [q[2], q[3], q[0], q[1]]).reverse() : route(s, e)));
    }
    doc.wires = out; return doc;
  }
  // what is written next to a part
  function valueText(p) {
    const T = TYPES[p.type], s = p.src || {};
    if (p.type === 'V') return s.kind === 'sine' ? `sine ${s.amp || 0} V, ${s.freq || '?'} Hz${val(p.value) ? ', +' + p.value + ' V' : ''}` : s.kind === 'pulse' ? `pulse ${p.value} to ${s.v2 == null ? '?' : s.v2} V${s.period ? ', every ' + s.period + ' s' : ''}` : p.value + ' V';
    if (modelOf(p)) return p.model.replace(/ \(.*$/, '');
    if (p.type === 'NPN' || p.type === 'PNP') return 'gain ' + p.value; if (p.type === 'NMOS' || p.type === 'PMOS') return 'Vt ' + p.value + ' V'; if (p.type === 'OP') return p.value + 'Hz' + (((p.rot | 0) % 4) ? '' : ''); if (p.type === 'D') return 'diode'; if (p.type === 'LED') return 'LED';
    return p.value + (T.unit && !/[a-zA-ZΩ]$/.test(String(p.value)) ? ' ' + T.unit : T.unit === 'Ω' || !T.unit ? '' : T.unit);
  }

  // ---------- the editor ----------
  function open(root, P_, opt = {}) {
    const esc = P_.esc, saved = P_.settings('simdraw'), st = Object.assign({ tab: 'tran', probe: [], tstop: '', fstart: 1, fstop: 1e6, dc: {} }, saved.run || {});
    let doc = saved.doc && Array.isArray(saved.doc.parts) ? saved.doc : JSON.parse(JSON.stringify(EXAMPLES.rc.doc)), tool = 'select', sel = null, wireFrom = null, hover = null, drag = null, volts = null, timer = 0, undo = [], zoom = +saved.zoom > 0 ? +saved.zoom : 1;
    if (!saved.doc) st.tab = 'ac';
    const store = () => P_.saveSettings('simdraw', { doc, run: st, zoom }), save = () => { clearTimeout(timer); timer = setTimeout(store, 600); };
    const keep = () => { undo.push(JSON.stringify(doc)); if (undo.length > 60) undo.shift(); };
    root.innerHTML = `<style>.sd-wire{stroke:var(--text);stroke-width:1.6;stroke-linecap:round}.sd-part path,.sd-part circle{fill:none;stroke:var(--text);stroke-width:1.6;stroke-linejoin:round;stroke-linecap:round}.sd-hit{fill:transparent;stroke:none;cursor:pointer}
      .sd-sel path,.sd-sel circle,line.sd-sel{stroke:var(--accent,#5b8cff)}line.sd-probe{stroke:#3ecf8e;stroke-width:2.4}.sd-junc{fill:var(--text)}.sd-open{fill:none;stroke:#ff5d5d;stroke-width:1.5}.sd-dot{fill:var(--line,#888)}
      .sd-name{font:600 12px system-ui,sans-serif;fill:var(--text)}.sd-val{font:11px system-ui,sans-serif;fill:var(--muted,#888)}.sd-volt{font:600 11px system-ui,sans-serif;fill:#3ecf8e}.sd-tool{min-width:0;padding:5px 8px}.sd-tool.on{border-color:var(--accent,#5b8cff);color:var(--accent,#5b8cff)}#sdWrap{overflow:auto;border:1px solid var(--line);border-radius:6px;background:var(--panel2,transparent);max-height:62vh}</style>
      <div class="pilot-side"><div class="card"><h3>Draw</h3><div id="sdTools" style="display:flex;flex-wrap:wrap;gap:5px"></div><p class="note" id="sdHint"></p></div>
        <div class="card"><h3>Selected part</h3><div id="sdProps"></div></div>
        <div class="card"><h3>Circuit</h3><div class="field"><label>Start from</label><select id="sdEx"><option value="">an example…</option>${Object.entries(EXAMPLES).map(([k, e]) => `<option value="${k}">${esc(e.name)}</option>`).join('')}<option value="new">an empty sheet</option></select></div>
          <div class="row" style="gap:6px;flex-wrap:wrap"><button id="sdUndo">Undo</button><button id="sdCir">SPICE netlist (.cir)</button></div>${opt.toProject ? '<p class="note" style="margin-top:10px">This circuit is your own sketch. It does not change the board.</p><button id="sdProj">Simulate the project schematic instead</button>' : '<p class="note" style="margin-top:10px">This circuit is your own sketch. It does not change the board.</p>'}</div></div>
      <div class="pilot-main"><div class="card" style="padding:8px"><div id="sdWrap"></div><div class="row" style="gap:6px;margin-top:6px;align-items:center"><button id="sdZo" class="sd-tool" title="Smaller">−</button><span class="small muted" id="sdZt" style="min-width:42px;text-align:center"></span><button id="sdZi" class="sd-tool" title="Larger">+</button><button id="sdZf" class="sd-tool" title="Show the whole circuit">Fit</button><div class="small muted" id="sdMsg" style="flex:1;min-height:1.3em"></div></div></div>
        <div class="card"><div class="row" style="gap:6px;flex-wrap:wrap;align-items:center"><div class="tabs2" id="sdTabs" style="margin:0"></div><span id="sdOpts" class="row" style="gap:6px;flex-wrap:wrap;align-items:center"></span><button id="sdRun" class="primary">▶ Run</button></div><div class="small" id="sdProbe" style="margin-top:8px"></div></div>
        <div id="sdOut"></div></div>`;
    const $ = q => root.querySelector(q), TOOLS = [['select', '↖ Select'], ['wire', '／ Wire'], ['R', 'Resistor'], ['C', 'Capacitor'], ['L', 'Inductor'], ['V', 'Voltage source'], ['I', 'Current source'], ['GND', '⏚ Ground'], ['NET', 'Net name'], ['D', 'Diode'], ['Z', 'Zener'], ['LED', 'LED'], ['NPN', 'NPN'], ['PNP', 'PNP'], ['NMOS', 'N-MOSFET'], ['PMOS', 'P-MOSFET'], ['OP', 'Op-amp']];
    const HINT = { select: 'Click a part to select it, drag to move it. R turns it, Delete removes it. Click a wire to show or hide its curve.', wire: 'Click where the wire starts, then where it ends. It goes on from there; Esc or a double click ends it.' };
    const nl = () => netlist(doc);
    function draw() {
      const n = nl(); let ghost = '';
      if (tool === 'wire' && wireFrom && hover) ghost = route(wireFrom, hover).map(w => `<line x1="${w[0] * G}" y1="${w[1] * G}" x2="${w[2] * G}" y2="${w[3] * G}" class="sd-wire" stroke-dasharray="4 3" opacity=".7"/>`).join('');
      else if (TYPES[tool] && hover) ghost = `<g class="sd-part" opacity=".45" transform="translate(${hover[0] * G} ${hover[1] * G})">${SYM[tool]}</g>`;
      const wrap = $('#sdWrap'), sx = wrap.scrollLeft, sy = wrap.scrollTop; wrap.innerHTML = svg(doc, { nl: n, sel, volts, probe: st.probe, ghost, zoom }); $('#sdZt').textContent = Math.round(zoom * 100) + ' %'; wrap.scrollLeft = sx; wrap.scrollTop = sy;
      $('#sdMsg').innerHTML = n.errors.concat(n.warnings).map(esc).join(' ') || (doc.parts.length ? `${n.els.length} parts, ${n.nodes.length} nets. Red circles mark pins that are not connected.` : 'Pick a part on the left and click on the sheet to place it.');
    }
    function drawTools() { $('#sdTools').innerHTML = TOOLS.map(([id, name]) => `<button class="sd-tool${tool === id ? ' on' : ''}" data-tool="${id}">${name}</button>`).join(''); $('#sdHint').textContent = HINT[tool] || `Click on the sheet to place a ${TYPES[tool].name.toLowerCase()}. R turns it before you click. Esc goes back to Select.`; }
    function drawProps() {
      const p = doc.parts.find(x => x.id === sel), w = sel && sel[0] === 'w' && !p ? doc.wires[+sel.slice(1)] : null, box = $('#sdProps');
      if (w) { box.innerHTML = `<p class="note" style="margin:0">A wire on the net <b>${esc(nl().node[key(w[0], w[1])] || '?')}</b>.</p><div class="row" style="margin-top:8px"><button id="sdDel">Delete</button></div>`; return; }
      if (!p) { box.innerHTML = '<p class="note" style="margin:0">Nothing selected. Click a part to change its value.</p>'; return; }
      const T = TYPES[p.type], s = p.src || {}, f = (k, l, v, ph) => `<div class="field"><label>${l}</label><input data-p="${k}" value="${esc(v == null ? '' : v)}" placeholder="${esc(ph || '')}" spellcheck="false"></div>`;
      const lab = { R: 'Resistance', C: 'Capacitance', L: 'Inductance', Z: 'Zener voltage (V)', I: 'Current (A)', NPN: 'Current gain', PNP: 'Current gain', NMOS: 'Threshold (V)', PMOS: 'Threshold (V)', OP: 'Speed (gain-bandwidth, Hz)', NET: 'Name', V: s.kind === 'sine' ? 'DC offset (V)' : s.kind === 'pulse' ? 'Low level (V)' : 'Voltage (V)' }[p.type];
      const ms = MODELS[p.type] ? `<div class="field"><label>Model</label><select data-p="model"><option value="">${p.type === 'D' ? 'general diode' : p.type === 'LED' ? 'general LED' : 'general: set the figure below'}</option>${Object.keys(MODELS[p.type]).map(k => `<option${p.model === k ? ' selected' : ''}>${esc(k)}</option>`).join('')}</select></div>` : '', hide = !!modelOf(p) || p.type === 'D' || p.type === 'LED';
      box.innerHTML = `<div class="small muted" style="margin-bottom:6px">${esc(T.name)}</div>${T.prefix ? f('name', 'Name', p.name) : ''}${ms}${lab && !hide ? f('value', lab, p.value, T.value) : ''}${modelOf(p) ? '<p class="note">Typical figures of this part, not the maker\'s own SPICE model.</p>' : ''}
        ${p.type === 'V' ? `<div class="field"><label>Shape</label><select data-s="kind"><option value="dc"${!s.kind || s.kind === 'dc' ? ' selected' : ''}>steady (DC)</option><option value="sine"${s.kind === 'sine' ? ' selected' : ''}>sine</option><option value="pulse"${s.kind === 'pulse' ? ' selected' : ''}>pulse / square</option></select></div>
          ${s.kind === 'sine' ? `<div class="field"><label>Amplitude (V)</label><input data-s="amp" value="${esc(s.amp || '')}" placeholder="1"></div><div class="field"><label>Frequency (Hz)</label><input data-s="freq" value="${esc(s.freq || '')}" placeholder="1k"></div>` : ''}
          ${s.kind === 'pulse' ? `<div class="field"><label>High level (V)</label><input data-s="v2" value="${esc(s.v2 == null ? '' : s.v2)}" placeholder="5"></div><div class="field"><label>Period (s)</label><input data-s="period" value="${esc(s.period || '')}" placeholder="1m"></div><div class="field"><label>Time high (s)</label><input data-s="width" value="${esc(s.width || '')}" placeholder="half the period"></div><div class="field"><label>Starts after (s)</label><input data-s="delay" value="${esc(s.delay || '')}" placeholder="0"></div>` : ''}
          <label class="small" style="display:block;margin:4px 0"><input type="checkbox" data-s="ac"${+s.ac > 0 ? ' checked' : ''}> The frequency response starts here</label>` : ''}
        ${p.type === 'OP' ? '<p class="note">Pins: − and + on the left, output on the right, supplies above (V+) and below (V−). It needs both supplies.</p>' : ''}${p.type === 'I' ? '<p class="note">The current flows through the source from + to −, as the arrow shows.</p>' : ''}
        <div class="row" style="gap:6px;margin-top:8px"><button id="sdRot">Turn (R)</button><button id="sdDel">Delete</button></div>`;
    }
    function drawRun() {
      $('#sdTabs').innerHTML = [['op', 'Operating point'], ['tran', 'Time'], ['ac', 'Frequency'], ['dc', 'DC sweep'], ['step', 'Step a part'], ['noise', 'Noise']].map(([id, n]) => `<button data-tab="${id}" class="${st.tab === id ? 'on' : ''}">${n}</button>`).join('');
      const n = nl(), srcs = n.els.filter(e => e.t === 'V' || e.t === 'I'), d = st.dc; if (d.from == null || !isFinite(d.from)) d.from = 0; if (d.to == null || !isFinite(d.to)) d.to = 5; if (!srcs.some(e => e.n === d.source)) d.source = (srcs[0] || {}).n;
      $('#sdOpts').innerHTML = st.tab === 'tran' ? `<span class="small">show</span><input id="sdT" class="n" value="${esc(st.tstop)}" placeholder="${esc(P_.eng(autoStop(n), 's'))}" style="width:80px"><span class="small muted">seconds</span>`
        : st.tab === 'step' ? (() => { const rs = doc.parts.filter(p => ['R', 'C', 'L'].includes(p.type)), q = st.step = Object.assign({ ref: '', values: '' }, st.step); if (!rs.some(p => p.name === q.ref)) { q.ref = (rs[0] || {}).name || ''; q.values = ''; } const c = rs.find(p => p.name === q.ref), b = c ? val(c.value) : NaN; if (c && !q.values && isFinite(b)) q.values = [0.5, 1, 2].map(k => P_.eng(b * k, '').replace(/\s+/g, '')).join(', '); return `<span class="small">part</span><select id="sdSr">${rs.map(p => `<option value="${esc(p.name)}"${p.name === q.ref ? ' selected' : ''}>${esc(p.name)} (${esc(p.value)})</option>`).join('')}</select><span class="small">with</span><input id="sdSv" value="${esc(q.values)}" placeholder="1k, 2.2k, 4.7k" style="width:170px">`; })()
        : st.tab === 'ac' || st.tab === 'noise' ? `<span class="small">from</span><input id="sdF0" class="n" value="${st.fstart}" style="width:70px"><span class="small">Hz to</span><input id="sdF1" class="n" value="${st.fstop}" style="width:80px"><span class="small">Hz</span>`
        : st.tab === 'dc' ? `<span class="small">sweep</span><select id="sdDs">${srcs.map(e => `<option${e.n === d.source ? ' selected' : ''}>${esc(e.n)}</option>`).join('')}</select><span class="small">from</span><input id="sdDa" class="n" value="${d.from == null ? 0 : d.from}" style="width:60px"><span class="small">to</span><input id="sdDb" class="n" value="${d.to == null ? 5 : d.to}" style="width:60px">` : '';
      st.probe = st.probe.filter(x => n.nodes.includes(x)); if (!st.probe.length) { const named = n.nodes.filter(x => !/^N\d+$/.test(x)), sig = named.filter(x => !/^(v(cc|ee|dd|ss|bat|in)?\d*|[+-]?\d+v\d*|supply)$/i.test(x)); st.probe = (sig.length ? sig : named.length ? named : n.nodes).slice(0, 4); }      // signals first, not the supplies
      $('#sdProbe').innerHTML = st.tab === 'op' || !n.nodes.length ? '' : 'Show: ' + n.nodes.map(x => `<label style="margin-right:10px;white-space:nowrap"><input type="checkbox" data-probe="${esc(x)}"${st.probe.includes(x) ? ' checked' : ''}> ${esc(x)}</label>`).join('') + '<span class="muted">(or click a wire)</span>';
    }
    const warn = list => (list || []).map(w => `<div class="warnbox">${esc(w)}</div>`).join('');
    function run() {
      const n = nl(), out = $('#sdOut'); volts = null;
      if (n.errors.length || !n.els.length) { out.innerHTML = warn(n.errors.length ? n.errors : ['Draw a circuit first.']); draw(); return; }
      try {
        if (st.tab === 'op') {
          const r = runOp(n); if (!r.ok) { out.innerHTML = warn(r.warnings); draw(); return; } volts = r.v;
          out.innerHTML = `<div class="card"><h3>Operating point</h3><table class="pt"><tr><th>Net</th><th class="num">Voltage</th><th>Source</th><th class="num">Current it delivers</th></tr>${Array.from({ length: Math.max(n.nodes.length, sources(n).length) }, (_, i) => `<tr><td>${esc(n.nodes[i] || '')}</td><td class="num">${n.nodes[i] && r.v[n.nodes[i]] != null ? (+r.v[n.nodes[i]].toPrecision(5)) + ' V' : ''}</td><td>${esc((sources(n)[i] || {}).n || '')}</td><td class="num">${sources(n)[i] ? esc(P_.eng(r.i[sources(n)[i].n] || 0, 'A')) : ''}</td></tr>`).join('')}</table><p class="note">The voltages are also written on the sheet, in green.</p></div>${warn(r.warnings.concat(n.warnings))}`;
        } else if (st.tab === 'tran') {
          const r = runTran(n, { tstop: P_.parseValue(st.tstop) }), names = st.probe.filter(x => r.v && r.v[x]);
          out.innerHTML = `<div class="card"><h3>Voltages over time</h3><canvas class="pl-plot" id="sdPlot" style="height:340px"></canvas></div><div class="card"><h3>Lowest and highest</h3><table class="pt"><tr><th>Net</th><th class="num">Lowest</th><th class="num">Highest</th><th class="num">Peak to peak</th><th class="num">At the end</th></tr>${names.map(x => { const y = r.v[x]; let lo = Infinity, hi = -Infinity; for (const v of y) { if (v < lo) lo = v; if (v > hi) hi = v; } return `<tr><td>${esc(x)}</td><td class="num">${lo.toFixed(4)} V</td><td class="num">${hi.toFixed(4)} V</td><td class="num">${(hi - lo).toFixed(4)} V</td><td class="num">${y[y.length - 1].toFixed(4)} V</td></tr>`; }).join('')}</table></div>${warn((r.warnings || []).concat(n.warnings))}`;
          P_.plot($('#sdPlot'), names.map(x => ({ name: x, x: Array.from(r.t), y: Array.from(r.v[x]) })), { xlabel: 'Time (s)', ylabel: 'Volts', xfmt: v => P_.eng(v, 's', 3).trim(), yfmt: v => (+(+v).toPrecision(4)) + '' });
        } else if (st.tab === 'ac') {
          const r = runAc(n, { fstart: +st.fstart, fstop: +st.fstop }); if (!r.ok) { out.innerHTML = warn(r.warnings); draw(); return; }
          const names = st.probe.filter(x => r.v[x]), f = Array.from(r.f), ds = names.map(x => ({ x, d: SimCore.describe(r.f, r.v[x]) })), hz = v => v ? P_.eng(v, 'Hz') : '–';
          out.innerHTML = `<div class="card"><h3>Gain from ${esc(r.source)}</h3><canvas class="pl-plot" id="sdPlot" style="height:300px"></canvas></div><div class="card"><h3>Phase</h3><canvas class="pl-plot" id="sdPh" style="height:200px"></canvas></div>
            <div class="card"><h3>In numbers</h3><table class="pt"><tr><th>Net</th><th class="num">Largest gain</th><th class="num">at</th><th>Shape</th><th class="num">Lower −3 dB corner</th><th class="num">Upper −3 dB corner</th></tr>${ds.map(q => `<tr><td>${esc(q.x)}</td><td class="num">${(+q.d.peakGain.toPrecision(3))}× · ${q.d.peakDb.toFixed(1)} dB</td><td class="num">${esc(hz(q.d.peakF))}</td><td>${esc(q.d.kind)}</td><td class="num">${esc(hz(q.d.lo))}</td><td class="num">${esc(hz(q.d.hi))}</td></tr>`).join('')}</table></div>${warn((r.warnings || []).concat(n.warnings))}`;
          P_.plot($('#sdPlot'), names.map(x => ({ name: x, x: f, y: f.map((_, k) => SimCore.db(r.v[x], k)) })), { xlog: true, xlabel: 'Frequency (Hz)', ylabel: 'Gain (dB)', xunit: ' Hz', yfmt: v => (+v).toFixed(1) });
          const unwrap = q => { let add = 0, last = null; return f.map((_, k) => { const p = SimCore.phase(q, k); if (last != null) { if (p + add - last > 180) add -= 360; else if (p + add - last < -180) add += 360; } last = p + add; return last; }); };
          P_.plot($('#sdPh'), names.map(x => ({ name: x, x: f, y: unwrap(r.v[x]) })), { xlog: true, xlabel: 'Frequency (Hz)', ylabel: 'Phase (°)', xunit: ' Hz', yfmt: v => (+v).toFixed(0) });
        } else if (st.tab === 'step') {
          const q = st.step || {}, vals = String(q.values || '').split(/[,;\s]+/).filter(Boolean).slice(0, 8), o = st.probe[0], hz = v => v ? P_.eng(v, 'Hz') : '–';
          const runs = vals.map(v => { const d2 = { parts: doc.parts.map(p => p.name === q.ref ? Object.assign({}, p, { value: v }) : p), wires: doc.wires }, m = netlist(d2), a = m.errors.length ? { ok: false } : runAc(m, { fstart: +st.fstart, fstop: +st.fstop }); return { v, a, d: a.ok && a.v[o] ? SimCore.describe(a.f, a.v[o]) : null }; }).filter(x => x.d);
          if (!runs.length) { out.innerHTML = warn([!q.ref ? 'The circuit has no resistor, capacitor or inductor to step.' : !o ? 'Tick a net to show.' : 'None of these values gives a circuit that can be solved.']); draw(); return; }
          out.innerHTML = `<div class="card"><h3>Gain to ${esc(o)} for each value of ${esc(q.ref)}</h3><canvas class="pl-plot" id="sdPlot" style="height:320px"></canvas></div><div class="card"><h3>What changes</h3><table class="pt"><tr><th>${esc(q.ref)}</th><th class="num">Largest gain</th><th class="num">Lower −3 dB corner</th><th class="num">Upper −3 dB corner</th></tr>${runs.map(x => `<tr><td>${esc(x.v)}</td><td class="num">${(+x.d.peakGain.toPrecision(3))}× · ${x.d.peakDb.toFixed(1)} dB</td><td class="num">${esc(hz(x.d.lo))}</td><td class="num">${esc(hz(x.d.hi))}</td></tr>`).join('')}</table><p class="note">The sheet itself is not changed. The curve is for the first net you ticked.</p></div>`;
          P_.plot($('#sdPlot'), runs.map(x => ({ name: x.v, x: Array.from(x.a.f), y: Array.from(x.a.f).map((_, k) => SimCore.db(x.a.v[o], k)) })), { xlog: true, xlabel: 'Frequency (Hz)', ylabel: 'Gain (dB)', xunit: ' Hz', yfmt: v => (+v).toFixed(1) });
        } else if (st.tab === 'noise') {
          const o = st.probe[0], src = sources(n).find(e => e.ac) || sources(n)[0], r = !o ? { ok: false, warnings: ['Tick a net to show.'] } : !src ? { ok: false, warnings: ['Place a voltage source: the noise is also given as seen at it.'] } : typeof SimPilot === 'undefined' ? { ok: false, warnings: ['The noise analysis is not loaded.'] }
            : SimPilot.noise({ ckt: { els: n.els.map(e => e.t === 'V' ? Object.assign({}, e, { ac: e === src ? 1 : 0 }) : e) } }, { out: o, source: src.n, fstart: +st.fstart || 1, fstop: +st.fstop || 1e6 });
          if (!r.ok) { out.innerHTML = warn(r.warnings); draw(); return; }
          out.innerHTML = `<div class="kpis"><div class="kpi"><b>${esc(P_.eng(r.totalOut, 'V'))}</b><span>noise at ${esc(o)}, rms over the band</span></div><div class="kpi"><b>${esc(P_.eng(r.totalIn, 'V'))}</b><span>the same seen at ${esc(src.n)}: a signal must be larger than this</span></div><div class="kpi"><b>${esc(r.parts[0] ? r.parts[0].name : '–')}</b><span>makes the most noise${r.parts[0] ? ' (' + r.parts[0].share.toFixed(0) + ' %)' : ''}</span></div></div>
            <div class="card"><h3>Noise density</h3><canvas class="pl-plot" id="sdPlot" style="height:300px"></canvas></div><div class="card"><h3>Where the noise comes from</h3><table class="pt"><tr><th>Part</th><th>Kind</th><th class="num">At ${esc(o)} (rms)</th><th class="num">Share of the noise power</th></tr>${r.parts.slice(0, 14).map(p => `<tr><td>${esc(p.name)}</td><td>${esc(p.kind)}</td><td class="num">${esc(P_.eng(p.rms, 'V'))}</td><td class="num">${p.share < 0.1 ? '< 0.1' : p.share.toFixed(1)} %</td></tr>`).join('')}</table><p class="note">Counted: resistors, op-amps (voltage noise with its 1/f part, and current noise), diodes and transistors. With typical figures: pick the model of each part for better ones.</p></div>${warn(r.warnings.concat(n.warnings))}`;
          P_.plot($('#sdPlot'), [{ name: 'at ' + o, x: r.f, y: r.out }, { name: 'seen at ' + src.n, x: r.f, y: r.inp }], { xlog: true, ylog: true, xlabel: 'Frequency (Hz)', ylabel: 'V/√Hz', xunit: ' Hz', yfmt: v => P_.eng(v, '', 3).trim() });
        } else {
          const r = runDc(n, st.dc); if (!r.ok) { out.innerHTML = warn(r.warnings); draw(); return; } const names = st.probe.filter(x => r.v[x]);
          out.innerHTML = `<div class="card"><h3>Voltages against ${esc(r.source)}</h3><canvas class="pl-plot" id="sdPlot" style="height:320px"></canvas></div>${warn(r.warnings.concat(n.warnings))}`;
          P_.plot($('#sdPlot'), names.map(x => ({ name: x, x: r.x, y: r.v[x] })), { xlabel: r.source + ' (' + r.unit + ')', ylabel: 'Volts', xunit: ' ' + r.unit, xfmt: v => (+(+v).toPrecision(4)) + '', yfmt: v => (+(+v).toPrecision(4)) + '' });
        }
      } catch (e) { out.innerHTML = `<div class="card bad">The simulation stopped: ${esc(e.message || e)}</div>`; }
      draw();
    }
    const all = () => { drawTools(); drawProps(); drawRun(); draw(); };
    const changed = () => { volts = null; save(); drawRun(); draw(); };
    // ----- the sheet -----
    const at = ev => { const r = $('#sdSvg').getBoundingClientRect(); return [Math.max(1, Math.round((ev.clientX - r.left) / (G * zoom))), Math.max(1, Math.round((ev.clientY - r.top) / (G * zoom)))]; };
    const setZoom = v => { zoom = Math.max(0.4, Math.min(2.5, +(+v).toFixed(2))); save(); draw(); };
    const fit = () => { let x0 = 1e9, y0 = 1e9, x1 = 0, y1 = 0; for (const p of doc.parts) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); } const w = $('#sdWrap'); if (x1 < x0) return setZoom(1); setZoom(Math.min(2, (w.clientWidth - 20) / ((x1 + 6) * G), (Math.max(260, w.clientHeight || 420) - 20) / ((y1 + 5) * G))); w.scrollLeft = 0; w.scrollTop = 0; };
    const wireAt = ev => { const r = $('#sdSvg').getBoundingClientRect(), x = (ev.clientX - r.left) / (G * zoom), y = (ev.clientY - r.top) / (G * zoom); return doc.wires.findIndex(w => { const dx = w[2] - w[0], dy = w[3] - w[1], l2 = dx * dx + dy * dy || 1, t = Math.max(0, Math.min(1, ((x - w[0]) * dx + (y - w[1]) * dy) / l2)); return Math.hypot(x - w[0] - t * dx, y - w[1] - t * dy) < 0.3; }); };
    let ghostRot = 0;
    const onDown = ev => {
      if (!ev.target.closest || !ev.target.closest('#sdSvg')) return; const [x, y] = at(ev), g = ev.target.closest('[data-part]');
      if (TYPES[tool]) { keep(); const p = { id: 'p' + Date.now().toString(36) + Math.floor(Math.random() * 1e4), type: tool, name: nextName(doc, tool), x, y, rot: ghostRot, value: TYPES[tool].value }; if (tool === 'NET') p.value = 'net' + (doc.parts.filter(q => q.type === 'NET').length + 1); doc.parts.push(p); sel = p.id; changed(); drawProps(); return; }
      if (tool === 'wire') { if (!wireFrom) { wireFrom = [x, y]; } else { const ws = route(wireFrom, [x, y]); if (ws.length) { keep(); doc.wires.push(...ws); } const hit = doc.parts.some(p => pinsOf(p).some(q => q.x === x && q.y === y)) || doc.wires.slice(0, doc.wires.length - ws.length).some(w => onSeg(w, x, y)); wireFrom = hit || !ws.length ? null : [x, y]; changed(); } draw(); return; }
      if (g) { sel = g.dataset.part; const p = doc.parts.find(q => q.id === sel); drag = { p, dx: x - p.x, dy: y - p.y, moved: false, before: JSON.stringify(doc), wires: JSON.stringify(doc.wires), pins: pinsOf(p) }; drawProps(); draw(); return; }
      const wi = wireAt(ev); if (wi >= 0) { sel = 'w' + wi; const nd = nl().node[key(doc.wires[wi][0], doc.wires[wi][1])]; if (nd && nd !== '0') { st.probe = st.probe.includes(nd) ? st.probe.filter(q => q !== nd) : st.probe.concat([nd]); save(); drawRun(); } drawProps(); draw(); return; }
      sel = null; drawProps(); draw();
    };
    const onMove = ev => { if (!$('#sdSvg')) return; const q = at(ev); if (drag) { const nx = q[0] - drag.dx, ny = q[1] - drag.dy; if (nx !== drag.p.x || ny !== drag.p.y) { drag.p.x = Math.max(1, nx); drag.p.y = Math.max(1, ny); drag.moved = true; doc.wires = JSON.parse(drag.wires); follow(doc, drag.p, drag.pins); draw(); } return; } if ((TYPES[tool] || (tool === 'wire' && wireFrom)) && (!hover || hover[0] !== q[0] || hover[1] !== q[1])) { hover = q; draw(); } };
    const onUp = () => { if (drag) { if (drag.moved) { undo.push(drag.before); changed(); } drag = null; } };
    const onDbl = ev => { if (tool === 'wire') { wireFrom = null; draw(); return; } const g = ev.target.closest && ev.target.closest('[data-part]'); if (g) { const i = root.querySelector('#sdProps [data-p="value"]'); if (i) { i.focus(); i.select(); } } };
    const remove = () => { if (!sel) return; keep(); if (sel[0] === 'w' && !doc.parts.some(p => p.id === sel)) doc.wires.splice(+sel.slice(1), 1); else doc.parts = doc.parts.filter(p => p.id !== sel); sel = null; changed(); drawProps(); };
    const turn = () => { const p = doc.parts.find(q => q.id === sel); if (TYPES[tool]) { ghostRot = (ghostRot + 1) % 4; return; } if (!p) return; keep(); const before = pinsOf(p); p.rot = ((p.rot | 0) + 1) % 4; follow(doc, p, before); changed(); };
    const onKey = ev => { if (/^(INPUT|TEXTAREA|SELECT)$/.test((ev.target.tagName || ''))) return; if (ev.key === 'Escape' && (tool !== 'select' || wireFrom)) { ev.stopPropagation(); tool = 'select'; wireFrom = null; hover = null; drawTools(); draw(); } else if (ev.key === 'Delete' || ev.key === 'Backspace') { remove(); ev.preventDefault(); } else if (ev.key === 'r' || ev.key === 'R') turn(); else if ((ev.ctrlKey || ev.metaKey) && ev.key === 'z') back(); else if (ev.key === 'w' || ev.key === 'W') { tool = 'wire'; wireFrom = null; drawTools(); } };
    const back = () => { const s = undo.pop(); if (!s) return; doc = JSON.parse(s); sel = null; changed(); drawProps(); };
    const onClick = ev => {
      const t = ev.target;
      if (t.dataset.tool) { tool = t.dataset.tool; wireFrom = null; hover = null; ghostRot = 0; drawTools(); draw(); }
      else if (t.dataset.tab) { st.tab = t.dataset.tab; save(); drawRun(); run(); }
      else if (t.id === 'sdZi') setZoom(zoom * 1.25); else if (t.id === 'sdZo') setZoom(zoom / 1.25); else if (t.id === 'sdZf') fit();
      else if (t.id === 'sdRun') run(); else if (t.id === 'sdDel') remove(); else if (t.id === 'sdRot') turn(); else if (t.id === 'sdUndo') back();
      else if (t.id === 'sdCir') { const n = nl(); P_.download('circuit.cir', SimCore.spice({ els: n.els }, { title: 'Circuit drawn in SimPilot', ac: { fstart: +st.fstart || 1, fstop: +st.fstop || 1e6 }, tran: { tstop: P_.parseValue(st.tstop) > 0 ? P_.parseValue(st.tstop) : autoStop(n) } }), 'text/plain'); }
      else if (t.id === 'sdProj' && opt.toProject) { clearTimeout(timer); store(); opt.toProject(); }
    };
    const onChange = ev => {
      const t = ev.target, p = doc.parts.find(q => q.id === sel);
      if (t.id === 'sdEx') { if (!t.value) return; keep(); if (t.value === 'new') doc = blank(); else { doc = JSON.parse(JSON.stringify(EXAMPLES[t.value].doc)); st.tab = EXAMPLES[t.value].run; st.probe = []; st.tstop = ''; } sel = null; t.value = ''; changed(); drawProps(); if (doc.parts.length) run(); else $('#sdOut').innerHTML = ''; return; }
      if (t.dataset.probe) { st.probe = t.checked ? st.probe.concat([t.dataset.probe]) : st.probe.filter(q => q !== t.dataset.probe); save(); run(); return; }
      if (t.id === 'sdT') { st.tstop = t.value.trim(); save(); run(); return; } if (t.id === 'sdF0') { st.fstart = P_.parseValue(t.value) || 1; save(); run(); return; } if (t.id === 'sdF1') { st.fstop = P_.parseValue(t.value) || 1e6; save(); run(); return; }
      if (t.id === 'sdSr') { st.step = { ref: t.value, values: '' }; save(); drawRun(); run(); return; } if (t.id === 'sdSv') { st.step.values = t.value; save(); run(); return; }
      if (t.id === 'sdDs') { st.dc.source = t.value; save(); run(); return; } if (t.id === 'sdDa') { st.dc.from = P_.parseValue(t.value); save(); run(); return; } if (t.id === 'sdDb') { st.dc.to = P_.parseValue(t.value); save(); run(); return; }
      if (!p) return;
      if (t.dataset.p) { keep(); p[t.dataset.p] = t.value.trim(); changed(); if (t.dataset.p === 'model') drawProps(); }
      else if (t.dataset.s) { keep(); p.src = Object.assign({}, p.src); if (t.dataset.s === 'ac') { if (t.checked) { for (const q of doc.parts) if (q.src) q.src = Object.assign({}, q.src, { ac: 0 }); p.src.ac = 1; } else p.src.ac = 0; } else p.src[t.dataset.s] = t.value.trim(); if (t.dataset.s === 'kind') { if (p.src.kind === 'sine' && !p.src.freq) { p.src.freq = '1k'; p.src.amp = p.src.amp || '1'; } if (p.src.kind === 'pulse' && p.src.v2 == null) { p.src.v2 = '5'; p.src.period = p.src.period || '1m'; } } changed(); drawProps(); }
    };
    const onWheel = ev => { if (!(ev.ctrlKey || ev.metaKey) || !ev.target.closest || !ev.target.closest('#sdWrap')) return; ev.preventDefault(); setZoom(zoom * (ev.deltaY < 0 ? 1.15 : 1 / 1.15)); };
    root.addEventListener('wheel', onWheel, { passive: false });
    root.addEventListener('pointerdown', onDown); root.addEventListener('pointermove', onMove); window.addEventListener('pointerup', onUp); root.addEventListener('dblclick', onDbl); root.addEventListener('click', onClick); root.addEventListener('change', onChange); document.addEventListener('keydown', onKey, true);
    all(); if (doc.parts.length) run();
    return () => { clearTimeout(timer); store(); root.removeEventListener('wheel', onWheel); window.removeEventListener('pointerup', onUp); document.removeEventListener('keydown', onKey, true); };
  }
  return { TYPES, MODELS, EXAMPLES, val, pinsOf, netlist, route, follow, sheet, modelOf, nextName, runOp, runTran, runAc, runDc, autoStop, svg, valueText, open };
})();
if (typeof module !== 'undefined') module.exports = SimDraw;
