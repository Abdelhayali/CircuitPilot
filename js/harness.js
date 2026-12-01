'use strict';
// Harness tab: AI wiring-harness designer for DC machines (batteries, motors, controllers, switches, E-stops).
// The AI proposes the system (parts, positions in metres, wires with their function and current); everything that
// decides safety is computed here, deterministically: wire lengths from the positions, currents through the power
// tree, fuse ratings, wire gauge (ampacity with temperature / bundle derating AND voltage drop), connectors and crimp
// terminals, BOM, and pass / warn / fail checks with the numbers. Stored in the project as Model.S.harness.
const Harness = (() => {
  const $ = (s, r = document) => r.querySelector(s);
  const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (v, d = 0) => { const n = parseFloat(v); return Number.isFinite(n) ? n : d; };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const r1 = v => Math.round(v * 10) / 10, r2 = v => Math.round(v * 100) / 100;
  const clone = o => JSON.parse(JSON.stringify(o));
  const toast = (m, ms) => { try { if (typeof App !== 'undefined' && App.toast) return App.toast(m, ms); } catch (e) { } console.log(m); };

  // ---------- engineering data ----------
  // AWG, mm², Ω/km at 20 °C, ampacity (A) for 90 °C insulation at 30 °C ambient, single conductor / ≤ 3 in a bundle
  const AWG = [
    ['28', 0.081, 212.9, 1.4], ['26', 0.129, 133.9, 2.2], ['24', 0.205, 84.2, 3.5], ['22', 0.326, 52.96, 6], ['20', 0.518, 33.31, 9],
    ['18', 0.823, 20.95, 14], ['16', 1.31, 13.17, 18], ['14', 2.08, 8.286, 25], ['12', 3.31, 5.211, 30], ['10', 5.26, 3.277, 40],
    ['8', 8.37, 2.061, 55], ['6', 13.3, 1.296, 75], ['4', 21.2, 0.8152, 95], ['2', 33.6, 0.5127, 130], ['1', 42.4, 0.4066, 145],
    ['1/0', 53.5, 0.3224, 170], ['2/0', 67.4, 0.2557, 195], ['4/0', 107, 0.1608, 260]].map(([awg, mm2, ohm, amp]) => ({ awg, mm2, ohm, amp }));
  const awgIdx = a => AWG.findIndex(x => x.awg === String(a));
  const METRIC = [0.14, 0.25, 0.34, 0.5, 0.75, 1, 1.5, 2.5, 4, 6, 10, 16, 25, 35, 50, 70, 95, 120];
  const metricOf = mm2 => METRIC.find(m => m >= mm2 * 0.97) || METRIC[METRIC.length - 1];
  // bundle derating (current-carrying conductors bundled together), NEC 310.15(C)(1)
  const BUNDLE = { '1-3': 1, '4-6': 0.8, '7-9': 0.7, '10-20': 0.5, '21-30': 0.45, '31-40': 0.4 };
  const FUSES = [0.5, 1, 2, 3, 4, 5, 7.5, 10, 15, 20, 25, 30, 35, 40, 50, 60, 70, 80, 100, 125, 150, 175, 200, 225, 250, 300, 350, 400];
  const fuseType = A => A <= 40 ? 'ATO/ATC blade' : A <= 80 ? 'MAXI blade' : A <= 200 ? 'MIDI / AMI bolt-down' : 'ANL';
  const KINDS = {
    battery: ['Battery', '🔋', '#e9a23b'], motor: ['Motor', 'Ⓜ', '#5b8def'], controller: ['Controller', '▣', '#2a9d8f'], switch: ['Switch', '⎍', '#8d99ae'],
    estop: ['E-stop', '⛔', '#d62828'], fuse: ['Fuse', '⌁', '#c77dff'], breaker: ['Breaker', '⌁', '#c77dff'], fuse_box: ['Fuse box', '▤', '#c77dff'],
    relay: ['Relay', '⎓', '#6c757d'], contactor: ['Contactor', '⎓', '#6c757d'], motor_driver: ['Motor driver', '⚙', '#3a86ff'], dcdc: ['DC-DC', '⇅', '#06a77d'],
    connector: ['Connector', '⊏', '#9c6644'], ground_bus: ['Ground bus', '⏚', '#495057'], sensor: ['Sensor', '◉', '#8338ec'], load: ['Load', '◫', '#5b8def'], other: ['Other', '□', '#adb5bd'],
  };
  const KIND_ALIAS = { mcu: 'controller', esp32: 'controller', plc: 'controller', microcontroller: 'controller', limit_switch: 'switch', limitswitch: 'switch', button: 'switch',
    'e-stop': 'estop', e_stop: 'estop', emergency_stop: 'estop', emergencystop: 'estop', converter: 'dcdc', buck: 'dcdc', 'dc-dc': 'dcdc', dc_dc: 'dcdc', regulator: 'dcdc',
    driver: 'motor_driver', esc: 'motor_driver', motor_controller: 'motor_driver', hbridge: 'motor_driver', h_bridge: 'motor_driver', busbar: 'ground_bus', bus_bar: 'ground_bus',
    fusebox: 'fuse_box', fuse_block: 'fuse_box', circuit_breaker: 'breaker', 'relay/contactor': 'contactor', heater: 'load', lamp: 'load', light: 'load', pump: 'motor' };
  const FN = ['power+', 'power-', 'ground', 'signal', 'estop'];
  const FN_LABEL = { 'power+': 'Power +', 'power-': 'Power −', ground: 'Ground', signal: 'Signal', estop: 'E-stop loop' };
  const COLOURS = { red: '#d62828', black: '#1b1b1b', blue: '#1f6feb', white: '#f1f1f1', yellow: '#e9c400', green: '#2a9d3a', orange: '#f08c00', brown: '#8b5a2b',
    violet: '#8e44ad', grey: '#8a8f98', pink: '#e85d9b', 'green-yellow': '#7fbf3f' };
  const SIG_COLOURS = ['blue', 'white', 'yellow', 'green', 'violet', 'brown', 'grey', 'pink'];
  const DEF = { slack: 1.15, loop: 0.3, dropPower: 3, dropSignal: 5, insul: 90, ambient: 30, bundle: '1-3', condT: 60, minAwgPower: '18', minAwgSignal: '24', env: 'indoor', fuseMargin: 1.25, motorEff: 0.85 };
  const SET_KEYS = { slack: [1, 2], loop: [0, 3], dropPower: [0.5, 20], dropSignal: [0.5, 30], insul: [60, 150], ambient: [-40, 85], condT: [20, 150], fuseMargin: [1, 2], motorEff: [0.3, 1] };

  // ---------- connectors (current per contact, wire range in AWG thick..thin) ----------
  const CONN = {
    'JST-PH 2.0 mm': { A: 2, thick: '24', thin: '32', term: 'JST SPH-002T-P0.5S crimp', housing: 'JST PHR-n housing' },
    'JST-XH 2.5 mm': { A: 3, thick: '22', thin: '28', term: 'JST SXH-001T-P0.6 crimp', housing: 'JST XHP-n housing' },
    'Molex Micro-Fit 3.0': { A: 5, thick: '18', thin: '30', term: 'Molex 43030 female crimp', housing: 'Molex 43025 receptacle + 43020 plug' },
    'M12 A-coded': { A: 4, thick: '22', thin: '26', term: 'field-wireable M12 connector (screw)', housing: 'M12 4-pin cordset' },
    'Faston 6.3 mm': { A: 15, thick: '12', thin: '22', term: 'insulated 6.3 mm female disconnect', housing: '' },
    'Deutsch DT': { A: 13, thick: '14', thin: '20', term: 'Deutsch 0462-201-16141 socket / 0460-202-16141 pin', housing: 'Deutsch DT06-n plug + DT04-n receptacle' },
    'Anderson PowerPole PP15': { A: 15, thick: '16', thin: '20', term: 'Anderson 1332 contact', housing: 'Anderson 1327 housing (red/black pair)' },
    'Anderson PowerPole PP30': { A: 30, thick: '12', thin: '16', term: 'Anderson 1331 contact', housing: 'Anderson 1327 housing (red/black pair)' },
    'Anderson PowerPole PP45': { A: 45, thick: '10', thin: '14', term: 'Anderson 261G2 contact', housing: 'Anderson 1327 housing (red/black pair)' },
    'Anderson SB50': { A: 50, thick: '6', thin: '12', term: 'Anderson SB50 contact', housing: 'Anderson SB50 housing' },
    'Anderson SB120': { A: 120, thick: '2', thin: '6', term: 'Anderson SB120 contact', housing: 'Anderson SB120 housing' },
    'XT60': { A: 30, thick: '10', thin: '14', term: 'solder cup', housing: 'XT60 male + female' },
    'XT90': { A: 45, thick: '8', thin: '10', term: 'solder cup', housing: 'XT90 male + female' },
    'Bootlace ferrule': { A: 400, thick: '4/0', thin: '28', term: 'insulated bootlace ferrule', housing: '(screw terminal)' },
    'Ring terminal': { A: 400, thick: '4/0', thin: '28', term: 'ring terminal', housing: '(stud / bolt)' },
  };
  const fits = (name, awg, I) => { const c = CONN[name], i = awgIdx(awg); return !!c && I <= c.A && i >= Math.max(0, awgIdx(c.thin)) && i <= awgIdx(c.thick); };
  function connectorFor(kind, fn, I, awg, env) {
    const harsh = env === 'harsh';
    let order;
    if (['battery', 'ground_bus', 'fuse_box', 'contactor', 'breaker'].includes(kind)) order = ['Ring terminal'];
    else if (['relay', 'motor_driver', 'dcdc'].includes(kind)) order = ['Bootlace ferrule'];
    else if (kind === 'fuse') order = ['Faston 6.3 mm', 'Ring terminal'];
    else if (kind === 'motor' || kind === 'load') order = harsh ? ['Deutsch DT', 'Anderson PowerPole PP15', 'Anderson PowerPole PP30', 'Anderson PowerPole PP45', 'Anderson SB50', 'Anderson SB120', 'Ring terminal'] : ['Molex Micro-Fit 3.0', 'Anderson PowerPole PP15', 'Anderson PowerPole PP30', 'Anderson PowerPole PP45', 'Anderson SB50', 'Anderson SB120', 'Ring terminal'];
    else if (['switch', 'estop', 'sensor'].includes(kind)) order = harsh ? ['M12 A-coded', 'Deutsch DT', 'Faston 6.3 mm'] : ['Faston 6.3 mm', 'Bootlace ferrule'];
    else if (kind === 'controller') order = I <= 3 ? ['JST-XH 2.5 mm', 'JST-PH 2.0 mm', 'Molex Micro-Fit 3.0', 'Bootlace ferrule'] : ['Molex Micro-Fit 3.0', 'Bootlace ferrule'];
    else order = harsh ? ['Deutsch DT', 'Anderson PowerPole PP30', 'Anderson SB50', 'Ring terminal'] : ['Molex Micro-Fit 3.0', 'Anderson PowerPole PP15', 'Anderson PowerPole PP30', 'Anderson PowerPole PP45', 'Anderson SB50', 'Ring terminal'];
    const name = order.find(n => fits(n, awg, I)) || 'Ring terminal';
    const c = CONN[name], i = awgIdx(awg);
    let term = c.term;
    if (name === 'Ring terminal') term = `${i <= awgIdx('22') && i >= awgIdx('18') ? 'red (22–18 AWG)' : i <= awgIdx('16') && i >= awgIdx('14') ? 'blue (16–14 AWG)' : i <= awgIdx('12') && i >= awgIdx('10') ? 'yellow (12–10 AWG)' : i > awgIdx('22') ? 'red (22–18 AWG, fold the wire)' : 'copper tube lug ' + awg + ' AWG'} ring terminal, ${i >= awgIdx('4') ? 'M8' : i >= awgIdx('10') ? 'M6' : 'M5'} stud`;
    if (name === 'Bootlace ferrule') term = `bootlace ferrule ${metricOf(AWG[i].mm2)} mm²`;
    if (name === 'Faston 6.3 mm') term = `6.3 mm insulated female disconnect, ${i <= awgIdx('22') && i >= awgIdx('18') ? 'red' : i <= awgIdx('16') && i >= awgIdx('14') ? 'blue' : 'yellow'}`;
    return { name, term, housing: c.housing };
  }

  // ---------- design data ----------
  const blankDesign = () => ({ version: 1, title: 'Wiring harness', systemV: 24, settings: Object.assign({}, DEF), components: [], wires: [], notes: [] });
  const idOf = s => String(s || '').trim().replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  const kindOf = k => { k = String(k || '').toLowerCase().trim().replace(/\s+/g, '_'); return KINDS[k] ? k : KIND_ALIAS[k] || KIND_ALIAS[k.replace(/_/g, '')] || 'other'; };
  const fnOf = f => {
    f = String(f || '').toLowerCase().replace(/\s+/g, '');
    if (FN.includes(f)) return f;
    if (/estop|e-stop|safety|emergency/.test(f)) return 'estop';
    if (/^(\+|pos|positive|power|vcc|vbat|supply|v\+|feed)/.test(f) || f === 'power+') return 'power+';
    if (/^(-|neg|negative|return|v-|0v)/.test(f)) return 'power-';
    if (/gnd|ground|earth|chassis/.test(f)) return 'ground';
    return 'signal';
  };
  function pickSettings(src, base) {
    const s = Object.assign({}, DEF, base || {});
    for (const [k, [lo, hi]] of Object.entries(SET_KEYS)) if (src[k] != null && Number.isFinite(parseFloat(src[k]))) s[k] = clamp(parseFloat(src[k]), lo, hi);
    if (BUNDLE[src.bundle]) s.bundle = src.bundle;
    if (awgIdx(src.minAwgPower) >= 0) s.minAwgPower = String(src.minAwgPower);
    if (awgIdx(src.minAwgSignal) >= 0) s.minAwgSignal = String(src.minAwgSignal);
    if (src.env === 'harsh' || src.env === 'indoor') s.env = src.env;
    return s;
  }
  // AI output (or a user edit) → a clean design: known kinds / functions, unique ids, finite numbers, wires only
  // between parts that exist. Positions the AI left out are kept from the previous design or laid out in a grid.
  function sanitize(raw, prev) {
    const src = raw && raw.design && typeof raw.design === 'object' ? raw.design : raw || {};
    const out = blankDesign(), dropped = [];
    out.title = String(src.title || (prev && prev.title) || 'Wiring harness').slice(0, 120);
    out.systemV = clamp(num(src.systemV ?? src.system_voltage ?? src.voltage, prev ? prev.systemV : 24), 1, 1000);
    out.settings = pickSettings(src.settings && typeof src.settings === 'object' ? src.settings : {}, prev && prev.settings);
    const seen = new Set(), pmap = new Map(((prev && prev.components) || []).map(c => [c.id, c]));
    for (const [i, c] of (Array.isArray(src.components) ? src.components : []).entries()) {
      if (!c || typeof c !== 'object') continue;
      const kind = kindOf(c.kind || c.type);
      let id = idOf(c.id || c.name || kind + (i + 1)) || kind + (i + 1), n = 2;
      while (seen.has(id)) id = idOf(c.id || kind) + '_' + n++;
      seen.add(id);
      const rt = c.ratings && typeof c.ratings === 'object' ? c.ratings : {};
      const ratings = {};
      for (const k of ['V', 'W', 'A', 'Ah', 'Vin']) { const v = num(rt[k] ?? c[k], NaN); if (Number.isFinite(v) && v > 0 && v < 1e6) ratings[k] = v; }
      const p = pmap.get(id), x = num(c.x, NaN), y = num(c.y, NaN);
      out.components.push({ id, kind, name: String(c.name || (KINDS[kind] || KINDS.other)[0]).slice(0, 60), ratings,
        x: Number.isFinite(x) ? clamp(x, -200, 200) : p ? p.x : null, y: Number.isFinite(y) ? clamp(y, -200, 200) : p ? p.y : null,
        notes: String(c.notes || '').slice(0, 300), pins: Array.isArray(c.pins) ? c.pins.map(s => String(s).slice(0, 24)).slice(0, 40) : [] });
    }
    const find = ref => { ref = String(ref || ''); const lo = ref.toLowerCase(); return out.components.find(c => c.id === ref) || out.components.find(c => c.id.toLowerCase() === lo || c.name.toLowerCase() === lo); };
    const end = e => {
      let cid, pin;
      if (e && typeof e === 'object') { cid = e.comp || e.component || e.id; pin = e.pin; }
      else { const s = String(e || ''), k = s.indexOf('.'); cid = k < 0 ? s : s.slice(0, k); pin = k < 0 ? '' : s.slice(k + 1); }
      const c = find(cid) || find(idOf(cid)); if (!c) return null;
      return c.id + '.' + (String(pin || '').trim().replace(/[\s.]+/g, '_').slice(0, 24) || '1');
    };
    const wseen = new Set(); let sig = 0;
    for (const [i, w] of (Array.isArray(src.wires) ? src.wires : Array.isArray(src.circuits) ? src.circuits : []).entries()) {
      if (!w || typeof w !== 'object') continue;
      const from = end(w.from), to = end(w.to);
      if (!from || !to || from === to) { dropped.push(w.id || `${w.from} → ${w.to}`); continue; }
      let id = idOf(w.id || 'W' + (i + 1)) || 'W' + (i + 1), n = 2; while (wseen.has(id)) id = idOf(w.id || 'W') + '_' + n++;
      wseen.add(id);
      const fn = fnOf(w.function || w.fn || w.type);
      let colour = String(w.colour || w.color || '').toLowerCase().replace(/\s+/g, '-').replace('green/yellow', 'green-yellow');
      if (!COLOURS[colour]) colour = fn === 'power+' ? 'red' : fn === 'power-' || fn === 'ground' ? 'black' : fn === 'estop' ? 'orange' : SIG_COLOURS[sig++ % SIG_COLOURS.length];
      const o = { id, from, to, fn, current_A: clamp(num(w.current_A ?? w.current ?? w.I, 0), 0, 2000), colour };
      const pk = num(w.peak_A ?? w.peak, NaN); if (Number.isFinite(pk) && pk > 0) o.peak_A = clamp(pk, 0, 20000);
      const V = num(w.V ?? w.voltage, NaN); if (Number.isFinite(V) && V > 0) o.V = clamp(V, 0.5, 1000);
      if (w.awg != null && awgIdx(w.awg) >= 0) o.awg = String(w.awg);               // user override (the AI's "gauge" is ignored: computed here)
      const L = num(w.length_m, NaN); if (Number.isFinite(L) && L > 0) o.length_m = clamp(L, 0.01, 500);
      if (w.label) o.label = String(w.label).slice(0, 60);
      out.wires.push(o);
    }
    out.notes = (Array.isArray(src.notes) ? src.notes : src.notes ? [src.notes] : []).map(s => String(s).slice(0, 300)).slice(0, 30);
    // grid for parts without a position
    let k = 0; for (const c of out.components) if (c.x == null || c.y == null) { c.x = (k % 5) * 0.8; c.y = Math.floor(k / 5) * 0.8; k++; }
    if (dropped.length) out.notes.push('Ignored ' + dropped.length + ' wire(s) to unknown parts: ' + dropped.slice(0, 5).join(', '));
    return out;
  }

  // ---------- calculations ----------
  const compOf = (D, ref) => D.components.find(c => c.id === String(ref).split('.')[0]);
  const pinOf = ref => String(ref).slice(String(ref).indexOf('.') + 1);
  function loadCurrent(c, s, V) {
    const r = c.ratings || {}, v = r.V || V;
    if (c.kind === 'dcdc') { const W = r.W || (r.A && r.V ? r.A * r.V : 0); return W ? W / (0.88 * (r.Vin || V)) : 0; }
    const coil = { relay: 0.1, contactor: 0.3, motor_driver: 0.05 }[c.kind];   // their A rating is the contacts / output, not a load
    if (coil != null) return coil;
    if (r.A) return r.A;
    if (r.W) return r.W / (v * (c.kind === 'motor' ? s.motorEff : 0.92));
    return { controller: 0.3, sensor: 0.05, relay: 0.1, contactor: 0.3, motor_driver: 0.05 }[c.kind] || 0;
  }
  function wireLength(D, w, s) {
    if (w.length_m) return w.length_m;
    const a = compOf(D, w.from), b = compOf(D, w.to);
    const m = Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
    return m * s.slack + s.loop * clamp(m / 0.5, 0, 1);   // the service loop grows in over the first 0.5 m (short fuse leads stay short)
  }
  function calc(D) {
    D = D || get();
    const s = pickSettings(D.settings || {}), V = D.systemV, checks = [], fixes = [];
    const add = (level, what, detail, ref) => checks.push({ level, what, detail, ref });
    const fT = Math.sqrt(Math.max(0.02, (s.insul - s.ambient) / 60)), fB = BUNDLE[s.bundle] || 1, rT = 1 + 0.00393 * (s.condT - 20);
    const byId = new Map(D.components.map(c => [c.id, c]));
    const W = D.wires.map(w => ({ w, a: byId.get(w.from.split('.')[0]), b: byId.get(w.to.split('.')[0]), I: w.current_A }));
    const isPow = f => f === 'power+' || f === 'power-' || f === 'ground';
    // currents through the power tree: from each battery (+ wires), not through DC-DC converters (their output side
    // is its own tree, started at the converter); a wire carries the loads of everything below it
    const loadOf = c => ['motor', 'load', 'dcdc', 'controller', 'sensor', 'relay', 'contactor', 'motor_driver'].includes(c.kind) ? loadCurrent(c, s, V) : 0;
    const tree = (roots, fnSet, stopAt, skip) => {
      const visited = new Set(roots.map(c => c.id)), parentWire = new Map(), order = [];
      const q = roots.slice();
      while (q.length) {
        const c = q.shift(); order.push(c);
        if (stopAt(c) && !roots.includes(c)) continue;
        for (const x of W) {
          if (!fnSet.includes(x.w.fn) || !x.a || !x.b || (skip && skip.has(x))) continue;
          const o = x.a === c ? x.b : x.b === c ? x.a : null;
          if (!o || visited.has(o.id)) continue;
          visited.add(o.id); parentWire.set(o.id, x); q.push(o);
        }
      }
      const sub = new Map();
      for (const c of order.slice().reverse()) {
        let t = (sub.get(c.id) || 0) + (roots.includes(c) ? 0 : loadOf(c));
        if (roots.includes(c)) continue;
        if (stopAt(c)) t = loadOf(c);   // a converter: only its input current upstream
        const pw = parentWire.get(c.id); if (!pw) continue;
        pw.flow = Math.max(pw.flow || 0, t);
        const p = pw.a === c ? pw.b : pw.a; sub.set(p.id, (sub.get(p.id) || 0) + t);
      }
      return { parentWire, order };
    };
    const bats = D.components.filter(c => c.kind === 'battery'), dcdcs = D.components.filter(c => c.kind === 'dcdc');
    const isConv = c => c.kind === 'dcdc';
    const posTree = tree(bats, ['power+'], isConv), parentPos = new Map(posTree.parentWire);
    const used = new Set(posTree.parentWire.values());
    for (const d of dcdcs) { const t = tree([d], ['power+'], c => isConv(c) && c !== d, used); for (const [k, v] of t.parentWire) if (!parentPos.has(k)) parentPos.set(k, v); }
    tree(bats, ['power-', 'ground'], () => false);
    for (const x of W) {
      if (x.flow != null && x.flow > 0 && isPow(x.w.fn) && x.flow > x.I * 1.1) {
        fixes.push(`${x.w.id}: current set from ${r1(x.I)} A to ${r1(x.flow)} A (sum of the loads it feeds)`); x.I = x.flow;
      }
    }
    // protection: nearest fuse / breaker / fuse box above each + wire; fuse ratings from the current they carry
    const isProt = c => ['fuse', 'breaker', 'fuse_box'].includes(c.kind);
    const fuses = [];
    for (const c of D.components.filter(c => c.kind === 'fuse' || c.kind === 'breaker')) {
      const att = W.filter(x => (x.a === c || x.b === c) && isPow(x.w.fn));
      const I = Math.max(0, ...att.map(x => x.I));
      const need = I * s.fuseMargin, user = c.ratings && c.ratings.A;
      const rating = user && user >= need && user <= 400 ? user : FUSES.find(f => f >= need) || FUSES[FUSES.length - 1];
      const motorish = D.components.some(m => m.kind === 'motor') && I > 2;
      fuses.push({ id: c.id, kind: c.kind, I, rating, type: c.kind === 'breaker' ? 'DC circuit breaker' : fuseType(rating), slow: motorish, perWire: false });
    }
    const fuseRating = new Map(fuses.map(f => [f.id, f.rating]));
    for (const c of D.components.filter(c => c.kind === 'fuse_box')) for (const x of W.filter(x => (x.a === c || x.b === c) && x.w.fn === 'power+' && parentPos.get(c.id) !== x)) {
      const rating = FUSES.find(f => f >= x.I * s.fuseMargin) || 400;
      fuses.push({ id: c.id + ' · ' + pinOf(x.a === c ? x.w.from : x.w.to), kind: 'fuse_box', I: x.I, rating, type: fuseType(rating), slow: true, perWire: x.w.id, box: c.id });
      x.boxFuse = rating;
    }
    const protFor = x => {
      if (x.w.fn !== 'power+') return null;
      for (const k of [x.a, x.b]) if (k && (k.kind === 'fuse' || k.kind === 'breaker')) return fuseRating.get(k.id);
      if (x.boxFuse) return x.boxFuse;
      // walk up the + tree to the nearest fuse / breaker (a battery or a DC-DC converter ends the walk)
      let cur = x, guard = 0;
      while (cur && guard++ < 60) {
        const child = cur.a && parentPos.get(cur.a.id) === cur ? cur.a : cur.b && parentPos.get(cur.b.id) === cur ? cur.b : null;
        if (!child) return null;
        const upper = child === cur.a ? cur.b : cur.a;
        if (!upper || upper.kind === 'battery' || upper.kind === 'dcdc') return null;
        if (upper.kind === 'fuse' || upper.kind === 'breaker') return fuseRating.get(upper.id);
        if (upper.kind === 'fuse_box') return cur.boxFuse || null;
        cur = parentPos.get(upper.id);
      }
      return null;
    };
    // gauge: smallest that carries the current (or the fuse that protects it) after derating AND keeps the drop low
    // a return (− / ground) wire carries the fault current of its supply: size it for the fuse on that supply
    const protPlus = new Map(W.filter(x => x.w.fn === 'power+').map(x => [x, protFor(x)]));
    const plusProtOf = c => Math.max(0, ...W.filter(x => x.w.fn === 'power+' && (x.a === c || x.b === c)).map(x => protPlus.get(x) || 0));
    const mainFuse = Math.max(0, ...bats.flatMap(b => W.filter(x => x.w.fn === 'power+' && (x.a === b || x.b === b)).map(x => protPlus.get(x) || 0)));
    const protRet = x => {
      const ends = [x.a, x.b].filter(k => k && k.kind !== 'battery' && k.kind !== 'ground_bus');
      const p = ends.length ? Math.max(0, ...ends.map(plusProtOf)) : mainFuse;
      return p || null;
    };
    const minP = awgIdx(s.minAwgPower), minS = awgIdx(s.minAwgSignal);
    const wires = W.map(x => {
      const w = x.w, L = wireLength(D, w, s), sigLike = w.fn === 'signal' || w.fn === 'estop';
      const Vn = w.V || (w.fn === 'signal' ? 3.3 : V), limit = sigLike ? s.dropSignal : s.dropPower;
      const prot = w.fn === 'power+' ? protPlus.get(x) : w.fn === 'power-' || w.fn === 'ground' ? protRet(x) : null, need = Math.max(x.I, prot || 0);
      const evalAt = i => { const g = AWG[i], amp = g.amp * fT * fB, R = g.ohm / 1000 * rT, vd = x.I * R * L * 2; return { i, amp, vd, pct: Vn ? vd / Vn * 100 : 0 }; };
      let pick = null;
      if (w.awg) pick = evalAt(awgIdx(w.awg));
      else { for (let i = Math.max(0, Math.min(sigLike ? minS : x.I < 2 ? Math.max(minS, awgIdx('22')) : minP, AWG.length - 1)); i < AWG.length; i++) { const e = evalAt(i); if (e.amp >= need && e.pct <= limit) { pick = e; break; } } if (!pick) pick = evalAt(AWG.length - 1); }
      const g = AWG[pick.i];
      const peak = w.peak_A || ([x.a, x.b].some(k => k && k.kind === 'motor') && isPow(w.fn) ? x.I * 6 : null);
      const ends = [x.a, x.b].map(k => connectorFor(k ? k.kind : 'other', w.fn, x.I, g.awg, s.env));
      const msgs = []; let status = 'pass';
      if (pick.amp < x.I) { status = 'fail'; msgs.push(`${g.awg} AWG carries ${r1(pick.amp)} A, needs ${r1(x.I)} A`); }
      else if (prot && pick.amp < prot) { status = 'fail'; msgs.push(`${g.awg} AWG (${r1(pick.amp)} A) is weaker than its ${prot} A fuse`); }
      if (pick.pct > limit) { if (status === 'pass') status = 'warn'; msgs.push(`drop ${r2(pick.pct)} % > ${limit} %`); }
      if (w.fn === 'power+' && !prot && [x.a, x.b].some(k => k && k.kind === 'battery')) { status = 'fail'; msgs.push('not fused at the battery'); }
      return { id: w.id, from: w.from, to: w.to, fn: w.fn, colour: w.colour, label: w.label, I: r2(x.I), peak: peak ? r1(peak) : null, L: r2(L), lengthSet: !!w.length_m,
        awg: g.awg, mm2: g.mm2, metric: metricOf(g.mm2), amp: r1(pick.amp), R: r2(g.ohm * rT), vd: r2(pick.vd), pct: r2(pick.pct), limit, V: Vn, prot, override: !!w.awg,
        ends, status, msgs };
    });
    const wmap = new Map(wires.map(w => [w.id, w]));
    // ---------- checks ----------
    for (const w of wires) {
      add(w.amp >= w.I && (!w.prot || w.amp >= w.prot) ? 'pass' : 'fail', `${w.id} ampacity`, `${w.awg} AWG (${w.mm2} mm²) carries ${w.amp} A derated; needs ${w.I} A${w.prot ? `, protected by ${w.prot} A` : ''}`, w.id);
      add(w.pct <= w.limit ? 'pass' : 'warn', `${w.id} voltage drop`, `${w.vd} V = ${w.pct} % of ${w.V} V over ${w.L} m round trip (limit ${w.limit} %)`, w.id);
    }
    for (const x of W) if (x.w.fn === 'power+' && x.a && x.b && [x.a, x.b].some(k => k.kind === 'battery')) {
      const other = x.a.kind === 'battery' ? x.b : x.a, L = wmap.get(x.w.id).L;
      if (!isProt(other)) add('fail', 'Unfused battery wire', `${x.w.id} goes from the battery to ${other.name} without a fuse or breaker: put the main fuse at the battery`, x.w.id);
      else add(L <= 0.3 ? 'pass' : 'warn', 'Main fuse close to the battery', `${x.w.id} battery → ${other.name} is ${L} m (keep it ≤ 0.18–0.3 m; the wire before the fuse is unprotected)`, x.w.id);
    }
    if (!bats.length) add('warn', 'Power source', 'No battery or supply in the design', '');
    const loads = D.components.filter(c => ['motor', 'load', 'dcdc'].includes(c.kind));
    const total = loads.reduce((t, c) => t + loadCurrent(c, s, V), 0);
    for (const b of bats) {
      const out = W.filter(x => x.w.fn === 'power+' && (x.a === b || x.b === b)).reduce((t, x) => t + x.I, 0);
      add(out >= total * 0.95 ? 'pass' : 'warn', 'Battery current adds up', `loads draw ${r1(total)} A; wires from ${b.name} carry ${r1(out)} A`, b.id);
      if (b.ratings.A) add(b.ratings.A >= total ? 'pass' : 'fail', 'Battery discharge rating', `${b.name}: ${b.ratings.A} A continuous vs ${r1(total)} A load`, b.id);
      if (b.ratings.V && Math.abs(b.ratings.V - V) > V * 0.25) add('warn', 'Battery voltage', `${b.name} is ${b.ratings.V} V but the system is ${V} V`, b.id);
    }
    const motors = D.components.filter(c => c.kind === 'motor');
    for (const m of motors) {
      const I = loadCurrent(m, s, V), att = W.filter(x => x.a === m || x.b === m);
      const viaSwitch = att.some(x => [x.a, x.b].some(k => k && ['motor_driver', 'contactor', 'relay'].includes(k.kind)));
      add(viaSwitch ? 'pass' : 'warn', `${m.name} switching`, viaSwitch ? 'driven through a motor driver / contactor' : 'wired without a motor driver or contactor: it cannot be controlled or stopped', m.id);
      add('warn', `${m.name} inrush`, `about ${r1(I)} A running, up to ≈ ${r1(I * 6)} A at start / stall: use slow-blow (time-delay) fuses and a driver rated for the peak`, m.id);
      if (!att.some(x => x.w.fn === 'power-' || x.w.fn === 'ground')) add('warn', `${m.name} return wire`, 'no − / ground wire found: every load needs its return path', m.id);
    }
    for (const c of D.components.filter(c => ['load', 'controller', 'sensor', 'dcdc', 'motor_driver'].includes(c.kind)))
      if (W.some(x => (x.a === c || x.b === c) && x.w.fn === 'power+') && !W.some(x => (x.a === c || x.b === c) && (x.w.fn === 'power-' || x.w.fn === 'ground'))) add('warn', `${c.name} return wire`, 'power + but no − / ground wire', c.id);
    for (const c of D.components.filter(c => c.kind === 'controller')) {
      const cv = c.ratings.V || 5;
      const direct = W.find(x => x.w.fn === 'power+' && (x.a === c || x.b === c) && [x.a, x.b].some(k => k && k !== c && ['battery', 'fuse', 'fuse_box', 'breaker', 'contactor'].includes(k.kind)));
      if (direct && cv < V * 0.8) add('fail', `${c.name} supply`, `${c.name} runs on ${cv} V but is fed from the ${V} V system (${direct.w.id}): add a DC-DC converter`, c.id);
      else add('pass', `${c.name} supply`, `${cv} V ${W.some(x => (x.a === c || x.b === c) && [x.a, x.b].some(k => k && k.kind === 'dcdc')) ? 'from a DC-DC converter' : ''}`.trim(), c.id);
    }
    const estops = D.components.filter(c => c.kind === 'estop');
    for (const e of estops) {
      const att = W.filter(x => x.a === e || x.b === e), others = att.map(x => x.a === e ? x.b : x.a).filter(Boolean);
      const cuts = others.some(k => ['contactor', 'relay', 'motor_driver', 'breaker'].includes(k.kind));
      add(cuts ? 'pass' : 'fail', `${e.name} cuts motor power`, cuts ? 'wired to a contactor / relay / driver enable (hard-wired stop)' : 'the E-stop must break motor power through a contactor or relay coil (not only a controller input)', e.id);
      add(others.some(k => k.kind === 'controller') ? 'pass' : 'warn', `${e.name} monitored`, others.some(k => k.kind === 'controller') ? 'the controller reads its state' : 'connect an auxiliary contact to a controller input so the software knows', e.id);
    }
    if (motors.length && !estops.length) add('warn', 'Emergency stop', 'motors but no E-stop in the design', '');
    for (const c of D.components.filter(c => c.kind === 'contactor' || c.kind === 'relay')) if (c.ratings.A) {
      const through = W.filter(x => (x.a === c || x.b === c) && x.w.fn === 'power+').reduce((m, x) => Math.max(m, x.I), 0);
      if (through) add(c.ratings.A >= through ? 'pass' : 'fail', `${c.name} rating`, `contacts ${c.ratings.A} A vs ${r1(through)} A through it`, c.id);
    }
    for (const c of D.components.filter(c => c.kind === 'dcdc')) {
      const outI = W.filter(x => (x.a === c || x.b === c) && x.w.fn === 'power+' && x.flow != null && posTree.parentWire.get(c.id) !== x).reduce((t, x) => t + (x.flow || 0), 0);
      const cap = c.ratings.A || (c.ratings.W && c.ratings.V ? c.ratings.W / c.ratings.V : 0);
      if (cap && outI) add(cap >= outI ? 'pass' : 'fail', `${c.name} output`, `${r1(cap)} A available, ${r2(outI)} A drawn`, c.id);
    }
    const switches = D.components.filter(c => c.kind === 'switch' || c.kind === 'sensor');
    for (const c of switches) if (!W.some(x => (x.a === c || x.b === c) && [x.a, x.b].some(k => k && k.kind === 'controller')))
      add('warn', `${c.name} input`, 'not wired to the controller', c.id);
    if (switches.length) add('pass', 'Switch inputs', 'use the controller\'s internal pull-ups (or 4.7 kΩ to 3.3 V) with switches to ground; shield / twist long runs, add RC filtering for noise', '');
    for (const c of D.components) if (!W.some(x => x.a === c || x.b === c)) add('warn', `${c.name} not wired`, 'no wires to this part', c.id);
    for (const f of fuses) { if (f.rating > 400) add('fail', `${f.id} fuse`, 'current too high for standard fuses', f.id); }
    for (const t of fixes) add('warn', 'Current corrected', t, '');
    // ---------- BOM ----------
    const bom = [], put = (cat, item, qty, unit, note) => { const k = cat + '|' + item; const e = bom.find(b => b.k === k); if (e) e.qty += qty; else bom.push({ k, cat, item, qty, unit, note: note || '' }); };
    const wl = {};
    for (const w of wires) { const k = `${w.awg} AWG (${w.metric} mm²) ${w.colour}`; wl[k] = (wl[k] || 0) + w.L; }
    for (const [k, L] of Object.entries(wl)) put('Wire', `${k}, ${s.insul} °C insulation`, Math.ceil(L * 1.1 * 2) / 2, 'm', '+10 % spare');
    for (const f of fuses) {
      put('Protection', `${f.type} fuse ${f.rating} A${f.slow ? ' (time-delay)' : ''}`, 1, 'pcs', f.id);
      if (!f.perWire) put('Protection', `${f.kind === 'breaker' ? 'Breaker mounting' : f.type + ' fuse holder'} ${f.rating} A`, 1, 'pcs', f.id);
    }
    for (const c of D.components.filter(c => c.kind === 'fuse_box')) put('Protection', `Fuse box / distribution block, ${fuses.filter(f => f.box === c.id).length} circuits`, 1, 'pcs', c.name);
    const housings = new Map();
    for (const w of wires) [0, 1].forEach(j => {
      const e = w.ends[j], cid = (j ? w.to : w.from).split('.')[0];
      put('Terminals', e.term + (e.name === 'Ring terminal' || e.name === 'Bootlace ferrule' || e.name === 'Faston 6.3 mm' ? '' : ` (${e.name})`), 1, 'pcs', '');
      if (e.housing && !e.housing.startsWith('(')) { const k = cid + '|' + e.name; housings.set(k, (housings.get(k) || 0) + 1); }
      put('Finishing', 'Heat-shrink sleeve 40 mm (per wire end)', 1, 'pcs', '');
    });
    for (const [k, n] of housings) { const [cid, name] = k.split('|'); put('Connectors', `${CONN[name].housing}, ${n} way(s)`, 1, 'pairs', cid); }
    const totalL = wires.reduce((t, w) => t + w.L, 0);
    put('Finishing', 'Cable ties', Math.max(10, Math.ceil(totalL / 0.25 / 3)), 'pcs', 'about one every 25 cm of bundle');
    put('Finishing', 'Braided sleeving / split loom', Math.ceil(totalL * 0.5), 'm', 'approx.; size by bundle diameter');
    put('Finishing', 'Wire labels / markers', wires.length * 2, 'pcs', 'both ends, with the wire ID');
    for (const c of D.components.filter(c => ['contactor', 'relay', 'dcdc', 'motor_driver', 'estop', 'ground_bus', 'switch', 'connector'].includes(c.kind)))
      put('Devices', `${c.name}${c.ratings.A ? ' ' + c.ratings.A + ' A' : ''}${c.ratings.V ? ' ' + c.ratings.V + ' V' : ''}${c.ratings.W ? ' ' + c.ratings.W + ' W' : ''}`, 1, 'pcs', (KINDS[c.kind] || KINDS.other)[0]);
    const order = ['fail', 'warn', 'pass'];
    checks.sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level));
    return { settings: s, wires, fuses, checks, bom: bom.map(({ k, ...b }) => b), fixes,
      totals: { loadA: r1(total), copper_m: r1(totalL), wires: wires.length, fail: checks.filter(c => c.level === 'fail').length, warn: checks.filter(c => c.level === 'warn').length, pass: checks.filter(c => c.level === 'pass').length } };
  }

  // ---------- state ----------
  let host = null, visible = false, D = null, C = null, sel = null, drag = null, vb = null, busy = false, tab = 'sel', labels = true, lastJSON = '', subscribed = false;
  let scale = (() => { try { return +localStorage.getItem('cp.harness.scale') || 160; } catch (e) { return 160; } })();
  // drawing spread: parts are drawn as fixed-size blocks, so pick the metres → drawing scale that keeps typical
  // neighbours apart (the lengths do not change)
  function autoScale(d) {
    const cs = d && d.components || []; if (cs.length < 2) return;
    const nn = cs.map(a => Math.min(...cs.filter(b => b !== a).map(b => Math.max(Math.abs(a.x - b.x) * 0.75, Math.abs(a.y - b.y) * 1.4)))).filter(v => v > 0.01).sort((a, b) => a - b);
    if (!nn.length) return;
    scale = Math.round(clamp(150 / nn[Math.floor(nn.length * 0.5)], 40, 500));
    try { localStorage.setItem('cp.harness.scale', scale); } catch (e) { }
    const sl = host && $('#hzScale', host); if (sl) sl.value = scale;
    vb = null;
  }
  const get = () => (Model.S.harness && Array.isArray(Model.S.harness.components) ? Model.S.harness : null);
  function commit(next, msg) {
    try { Model.mutate(() => { Model.S.harness = clone(next); }, 'harness'); }
    catch (e) { toast(e.message, 6000); return false; }
    D = clone(Model.S.harness); lastJSON = JSON.stringify(D); C = calc(D); render();
    if (msg) status(msg);
    return true;
  }
  // engine-friendly ops (also the AI's edit format)
  function applyOps(base, ops) {
    const d = clone(base || blankDesign()), done = [];
    const findC = r => { const s = String(r || ''), lo = s.toLowerCase(); return d.components.find(c => c.id === s) || d.components.find(c => c.id.toLowerCase() === lo || c.name.toLowerCase() === lo); };
    for (const op of Array.isArray(ops) ? ops : [ops]) {
      if (!op || typeof op !== 'object') continue;
      const t = String(op.op || op.action || '').toLowerCase();
      if (t === 'move') {
        const c = findC(op.id || op.component); if (!c) continue;
        if (op.x != null) c.x = num(op.x, c.x); if (op.y != null) c.y = num(op.y, c.y);
        c.x += num(op.dx, 0); c.y += num(op.dy, 0); done.push('moved ' + c.name);
      } else if (t === 'add' || t === 'add_component') {
        d.components.push(Object.assign({}, op.component || op)); done.push('added ' + ((op.component || op).name || 'a part'));
      } else if (t === 'remove' || t === 'remove_component' || t === 'delete') {
        const c = findC(op.id || op.component);
        if (c) { d.components = d.components.filter(x => x !== c); d.wires = d.wires.filter(w => !w.from.startsWith(c.id + '.') && !w.to.startsWith(c.id + '.')); done.push('removed ' + c.name); }
        else { const n = d.wires.length; d.wires = d.wires.filter(w => w.id !== op.id); if (d.wires.length < n) done.push('removed wire ' + op.id); }
      } else if (t === 'connect' || t === 'add_wire') {
        d.wires.push(Object.assign({}, op.wire || op)); done.push('connected ' + ((op.wire || op).from) + ' → ' + ((op.wire || op).to));
      } else if (t === 'disconnect' || t === 'remove_wire') {
        const n = d.wires.length; d.wires = d.wires.filter(w => !(w.id === op.id || (op.from && op.to && ((w.from === op.from && w.to === op.to) || (w.from === op.to && w.to === op.from))))); if (d.wires.length < n) done.push('removed wire');
      } else if (t === 'set' || t === 'update') {
        const c = findC(op.id), w = d.wires.find(w => w.id === op.id), f = op.fields || op.set || op;
        if (c) { for (const k of ['name', 'kind', 'x', 'y', 'notes']) if (f[k] != null) c[k] = f[k]; if (f.ratings) c.ratings = Object.assign({}, c.ratings, f.ratings); for (const k of ['V', 'W', 'A']) if (f[k] != null) c.ratings = Object.assign({}, c.ratings, { [k]: f[k] }); done.push('changed ' + c.name); }
        else if (w) { for (const k of ['fn', 'function', 'current_A', 'peak_A', 'colour', 'color', 'awg', 'length_m', 'from', 'to', 'V', 'label']) if (f[k] !== undefined) { if (f[k] === null || f[k] === '') delete w[k]; else w[k] = f[k]; } done.push('changed ' + w.id); }
      } else if (t === 'settings') { d.settings = Object.assign({}, d.settings, op.settings || op); done.push('settings'); }
      else if (t === 'voltage' || t === 'set_voltage' || t === 'system_voltage') { const v = num(op.V ?? op.value ?? op.systemV, 0); if (v > 0) { d.systemV = v; for (const b of d.components.filter(c => c.kind === 'battery')) b.ratings = Object.assign({}, b.ratings, { V: v }); done.push('system ' + v + ' V'); } }
      else if (t === 'title') d.title = String(op.title || op.value || d.title);
    }
    for (const w of d.wires) if (w.function && !w.fn) w.fn = w.function;
    const out = sanitize(d, d); out.notes = d.notes || out.notes;
    return { design: out, done };
  }

  // "move the battery 3 meters away", "move M1 50 cm left", "move the battery 2 m further from the controller"
  function quickMove(text) {
    const m = /\bmove\s+(?:the\s+)?(.+?)\s+(?:by\s+)?(-?\d+(?:\.\d+)?)\s*(m|meters?|metres?|cm|mm|ft|feet|foot)\b\s*(away|further|farther|closer|nearer|left|right|up|down|forward|back(?:wards?)?)?(?:\s+(?:away\s+)?(?:from|to)\s+(?:the\s+)?(.+?))?\s*[.!]?\s*$/i.exec(String(text || '').trim());
    if (!m || !D) return null;
    const unit = { m: 1, cm: 0.01, mm: 0.001, ft: 0.3048, feet: 0.3048, foot: 0.3048 }[m[3].toLowerCase().replace(/(meters?|metres?)/, 'm')] || 1;
    const d = parseFloat(m[2]) * unit, dir = (m[4] || 'away').toLowerCase();
    const match = name => { const n = name.toLowerCase().trim(); const hits = D.components.filter(c => c.id.toLowerCase() === n || c.name.toLowerCase() === n); if (hits.length) return hits; const k = kindOf(n.replace(/s$/, '')); return D.components.filter(c => c.name.toLowerCase().includes(n) || (k !== 'other' && c.kind === k)); };
    const hits = match(m[1]); if (hits.length !== 1) return null;
    const c = hits[0];
    // parts that belong with it: the main fuse / breaker right at a battery
    const group = [c];
    if (c.kind === 'battery') for (const w of D.wires) { const o = w.from.startsWith(c.id + '.') ? compOf(D, w.to) : w.to.startsWith(c.id + '.') ? compOf(D, w.from) : null; if (o && (o.kind === 'fuse' || o.kind === 'breaker') && !group.includes(o)) group.push(o); }
    let dx = 0, dy = 0, msg;
    if (/left|right|up|down|forward|back/.test(dir)) { dx = /right/.test(dir) ? d : /left/.test(dir) ? -d : 0; dy = /down|back/.test(dir) ? d : /up|forward/.test(dir) ? -d : 0; msg = `${c.name} moved ${d} m ${dir}`; }
    else {
      const refHits = m[5] ? match(m[5]) : [];
      const ref = refHits[0] || D.components.find(k => k.kind === 'controller' && !group.includes(k));
      const others = D.components.filter(k => !group.includes(k));
      const rx = ref ? ref.x : others.reduce((t, k) => t + k.x, 0) / Math.max(1, others.length), ry = ref ? ref.y : others.reduce((t, k) => t + k.y, 0) / Math.max(1, others.length);
      let vx = c.x - rx, vy = c.y - ry, len = Math.hypot(vx, vy);
      if (len < 1e-6) { vx = 1; vy = 0; len = 1; }
      const target = dir === 'away' ? d : /further|farther/.test(dir) ? len + d : Math.max(0, len - d);
      dx = vx / len * target - vx; dy = vy / len * target - vy;
      msg = `${c.name} is now ${r2(target)} m from ${ref ? ref.name : 'the other parts'} (was ${r2(len)} m)`;
    }
    const next = clone(D);
    for (const g of group) { const k = next.components.find(x => x.id === g.id); k.x = r2(k.x + dx); k.y = r2(k.y + dy); }
    if (group.length > 1) msg += ` · ${group.slice(1).map(g => g.name).join(', ')} moved with it`;
    return { design: next, msg };
  }

  // ---------- AI ----------
  const SYSTEM = `You design DC wiring harnesses for machines and robots. Reply with JSON only.
Design format:
{"title":"…","systemV":24,
 "components":[{"id":"BAT1","kind":"battery","name":"24 V LiFePO4 battery","ratings":{"V":24,"A":60,"Ah":20},"x":0,"y":0,"notes":"…"}],
 "wires":[{"id":"W1","from":"BAT1.+","to":"F1.in","function":"power+","current_A":13,"peak_A":75,"colour":"red"}],
 "notes":["…"]}
kind: battery, motor, controller, switch, estop, fuse, breaker, fuse_box, relay, contactor, motor_driver, dcdc, connector, ground_bus, sensor, load, other.
ratings: V (volts; for a dcdc the OUTPUT volts, plus "Vin"), W (watts), A (amps: continuous current of a load, contact rating of a relay/contactor, output current of a dcdc, discharge rating of a battery).
x, y: physical position in metres in the machine (realistic distances, e.g. controller box 0.3–1 m from motors). The main fuse sits within 0.15 m of the battery.
Each wire is ONE conductor between two pins "ID.pin" (pin names like +, -, in, out, 1, 2, GPIO4, GND, NO, NC, A1, A2, M+, M-).
function: power+, power-, ground, signal, estop. current_A: continuous current; peak_A: start/stall current for motor wires (about 5–8 × running).
A correct design includes: a main fuse at the battery +, a fuse per branch (or a fuse box), a contactor in the motor supply whose coil is fed through the normally-closed E-stop contact (the E-stop breaks motor power in hardware) and a second E-stop contact read by the controller, motor drivers between the supply and each DC motor, a DC-DC converter from the battery voltage to the controller voltage (an ESP32 board takes 5 V), a return (−) wire for every load to a ground bus or the battery −, limit switches wired between controller inputs and ground (internal pull-ups), driver control signals from the controller. Do not choose wire gauges: they are calculated.`;
  const EDIT = `You get the current design and an instruction. Reply with JSON only, either {"ops":[…],"message":"what changed"} for small changes or {"design":{…full updated design…},"message":"…"} for big ones.
ops: {"op":"move","id":"BAT1","x":3,"y":0} (or "dx","dy" in metres), {"op":"add","component":{…}}, {"op":"remove","id":"…"}, {"op":"connect","wire":{…}}, {"op":"remove_wire","id":"W3"}, {"op":"set","id":"M1","fields":{"ratings":{"W":200}}}, {"op":"set","id":"W3","fields":{"current_A":5}}, {"op":"voltage","V":12}.
Keep ids of parts that stay. When you add a part, add its wires too (power +, return, control).`;
  const parseJSON = t => {
    t = String(t || '').replace(/<think>[\s\S]*?<\/think>/g, '').replace(/```(?:json)?/g, '');
    const a = t.indexOf('{'), b = t.lastIndexOf('}');
    if (a < 0 || b < a) throw new Error('The AI did not answer with JSON — try again or use a stronger model');
    return JSON.parse(t.slice(a, b + 1));
  };
  async function ask(text) {
    text = String(text || '').trim(); if (!text || busy) return;
    if (D && D.components.length) { const q = quickMove(text); if (q) { commit(q.design, '✓ ' + q.msg); return; } }
    if (typeof AI === 'undefined' || !AI.modelReady()) { status('Connect an AI model first: 🔑 Connect AI above the chat.', true); toast('Connect an AI model first (🔑 Connect AI)', 5000); return; }
    busy = true; setBusy(true);
    const fresh = !D || !D.components.length;
    status(fresh ? 'The AI is designing the harness…' : 'The AI is changing the harness…');
    try {
      let res;
      if (fresh) {
        const j = parseJSON(await AI.complete(SYSTEM, 'Design the wiring harness for: ' + text, { json: true, maxTokens: 16000 }));
        const d = sanitize(j); if (!d.components.length) throw new Error('The AI returned no parts');
        res = { design: d, msg: `Designed ${d.components.length} parts and ${d.wires.length} wires` };
        autoScale(d);
      } else {
        const cur = clone(D); delete cur.settings;
        const j = parseJSON(await AI.complete(SYSTEM + '\n\n' + EDIT, 'Current design:\n' + JSON.stringify(cur) + '\n\nInstruction: ' + text, { json: true, maxTokens: 16000 }));
        if (j.ops) { const r = applyOps(D, j.ops); res = { design: r.design, msg: j.message || r.done.join(', ') || 'No change' }; }
        else { const d = sanitize(j.design || j, D); if (!d.components.length) throw new Error('The AI returned an empty design'); d.settings = D.settings; res = { design: d, msg: j.message || 'Updated' }; }
      }
      commit(res.design, '✓ ' + res.msg);
      const p = $('#hzPrompt', host); if (p) p.value = '';
    } catch (e) { status('✗ ' + (e.name === 'AbortError' ? 'Stopped' : e.message), true); }
    finally { busy = false; setBusy(false); }
  }

  // ---------- geometry (shared by the SVG, the PDF picture and the DXF) ----------
  const BW = 120, HEAD = 26, PITCH = 15;
  function geom(d) {
    const blocks = new Map();
    const pinsOf = new Map(d.components.map(c => [c.id, new Map()]));
    for (const w of d.wires) for (const [me, other] of [[w.from, w.to], [w.to, w.from]]) {
      const c = compOf(d, me), o = compOf(d, other); if (!c || !o) continue;
      const pm = pinsOf.get(c.id), p = pinOf(me); if (!pm.has(p)) pm.set(p, []); pm.get(p).push(o.x - c.x);
    }
    for (const c of d.components) {
      const pm = pinsOf.get(c.id); for (const p of c.pins || []) if (!pm.has(p)) pm.set(p, [1]);
      const L = [], R = [];
      for (const [p, dx] of pm) (dx.reduce((a, b) => a + b, 0) < 0 ? L : R).push(p);
      const sortP = a => a.sort((x, y) => x.localeCompare(y, undefined, { numeric: true }));
      sortP(L); sortP(R);
      const w = c.kind === 'fuse' || c.kind === 'breaker' ? 90 : BW, h = HEAD + Math.max(1, L.length, R.length) * PITCH + 6;
      const cx = c.x * scale, cy = c.y * scale, x0 = cx - w / 2, y0 = cy - h / 2;
      const pins = new Map();
      L.forEach((p, i) => pins.set(p, { x: x0, y: y0 + HEAD + (i + 0.5) * PITCH, side: -1 }));
      R.forEach((p, i) => pins.set(p, { x: x0 + w, y: y0 + HEAD + (i + 0.5) * PITCH, side: 1 }));
      blocks.set(c.id, { c, x: x0, y: y0, w, h, cx, cy, pins });
    }
    const paths = d.wires.map((w, k) => {
      const A = blocks.get(w.from.split('.')[0]), B = blocks.get(w.to.split('.')[0]); if (!A || !B) return null;
      const p1 = A.pins.get(pinOf(w.from)), p2 = B.pins.get(pinOf(w.to)); if (!p1 || !p2) return null;
      const st = 10 + (k % 5) * 4, a1 = { x: p1.x + p1.side * st, y: p1.y }, a2 = { x: p2.x + p2.side * st, y: p2.y };
      let mx = (a1.x + a2.x) / 2 + ((k % 7) - 3) * 3;
      if (p1.side === p2.side) mx = p1.side > 0 ? Math.max(a1.x, a2.x) + 8 + (k % 5) * 4 : Math.min(a1.x, a2.x) - 8 - (k % 5) * 4;
      const pts = [[p1.x, p1.y], [a1.x, a1.y], [mx, a1.y], [mx, a2.y], [a2.x, a2.y], [p2.x, p2.y]];
      return { id: w.id, pts, mid: [mx, (a1.y + a2.y) / 2] };
    }).filter(Boolean);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const b of blocks.values()) { x0 = Math.min(x0, b.x - 40); y0 = Math.min(y0, b.y - 30); x1 = Math.max(x1, b.x + b.w + 40); y1 = Math.max(y1, b.y + b.h + 30); }
    if (!Number.isFinite(x0)) { x0 = -100; y0 = -100; x1 = 400; y1 = 300; }
    return { blocks, paths, box: [x0, y0, x1, y1] };
  }
  const gaugeW = mm2 => clamp(1.3 + Math.sqrt(mm2) * 1.4, 1.3, 8);
  // print: literal colours (PDF picture), else theme variables
  function svgMarkup(d, c, G, print, view) {
    const col = print ? { bg: '#ffffff', panel: '#f7f8fa', text: '#111', muted: '#666', line: '#c9ced6', accent: '#2563eb', bad: '#d62828', warn: '#e0a100' } : { bg: 'transparent', panel: 'var(--panel)', text: 'var(--text)', muted: 'var(--muted)', line: 'var(--line)', accent: 'var(--accent)', bad: 'var(--bad, #d62828)', warn: '#e0a100' };
    const [vx, vy, vw, vh] = view || [G.box[0], G.box[1], G.box[2] - G.box[0], G.box[3] - G.box[1]];
    const wc = new Map(c.wires.map(w => [w.id, w]));
    const issues = new Map(); for (const k of c.checks) if (k.ref && k.level !== 'pass') issues.set(k.ref, k.level === 'fail' || issues.get(k.ref) === 'fail' ? 'fail' : 'warn');
    let h = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx} ${vy} ${vw} ${vh}" ${print ? `width="${Math.round(vw * 2)}" height="${Math.round(vh * 2)}"` : 'width="100%" height="100%"'} font-family="Segoe UI, Arial, sans-serif" style="background:${col.bg}">`;
    if (print) h += `<rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="#fff"/>`;
    // grid: every 0.5 m, labelled every metre
    const step = scale * (scale < 60 ? 1 : 0.5), gx0 = Math.floor(vx / step) * step, gy0 = Math.floor(vy / step) * step;
    h += `<g stroke="${col.line}" stroke-width="${print ? 0.4 : 0.6}" opacity="${print ? 0.6 : 0.5}">`;
    for (let x = gx0; x <= vx + vw; x += step) h += `<line x1="${x}" y1="${vy}" x2="${x}" y2="${vy + vh}"/>`;
    for (let y = gy0; y <= vy + vh; y += step) h += `<line x1="${vx}" y1="${y}" x2="${vx + vw}" y2="${y}"/>`;
    h += '</g><g fill="' + col.muted + '" font-size="9">';
    for (let x = gx0; x <= vx + vw; x += step) { const m = x / scale; if (Math.abs(m - Math.round(m)) < 1e-6) h += `<text x="${x + 2}" y="${vy + 10}">${Math.round(m)} m</text>`; }
    for (let y = gy0; y <= vy + vh; y += step) { const m = y / scale; if (Math.abs(m - Math.round(m)) < 1e-6 && Math.round(m) !== 0) h += `<text x="${vx + 2}" y="${y - 2}">${Math.round(m)} m</text>`; }
    h += '</g>';
    // wires
    for (const p of G.paths) {
      const w = wc.get(p.id); if (!w) continue;
      const pts = p.pts.map(q => q.join(',')).join(' '), stw = gaugeW(w.mm2), hex = COLOURS[w.colour] || '#888', isSel = sel && sel.type === 'wire' && sel.id === w.id;
      const bad = w.status === 'fail' ? col.bad : w.status === 'warn' ? col.warn : null;
      h += `<g class="hz-wire" data-wire="${esc(w.id)}" style="cursor:pointer">`;
      h += `<polyline points="${pts}" fill="none" stroke="transparent" stroke-width="${stw + 10}"/>`;
      h += `<polyline points="${pts}" fill="none" stroke="${isSel ? col.accent : bad || (print ? '#555' : col.muted)}" stroke-width="${stw + (isSel || bad ? 4 : 1.6)}" stroke-linejoin="round" opacity="${isSel || bad ? 0.85 : 0.55}"${bad && !isSel ? ' stroke-dasharray="6 4"' : ''}/>`;
      h += `<polyline points="${pts}" fill="none" stroke="${hex}" stroke-width="${stw}" stroke-linejoin="round"${w.fn === 'signal' || w.fn === 'estop' ? '' : ''}/>`;
      if (labels || isSel) {
        const t = `${w.id} · ${w.awg} AWG · ${w.I} A · ${w.L} m`, tw = t.length * 4.6 + 6;
        h += `<rect x="${p.mid[0] - tw / 2}" y="${p.mid[1] - 7}" width="${tw}" height="13" rx="3" fill="${print ? '#fff' : col.panel}" stroke="${bad || col.line}" stroke-width="0.6" opacity="0.92"/><text x="${p.mid[0]}" y="${p.mid[1] + 3}" font-size="8.5" text-anchor="middle" fill="${col.text}">${esc(t)}</text>`;
      }
      h += '</g>';
    }
    // components
    for (const b of G.blocks.values()) {
      const c0 = b.c, k = KINDS[c0.kind] || KINDS.other, isSel = sel && sel.type === 'comp' && sel.id === c0.id, iss = issues.get(c0.id);
      h += `<g class="hz-comp" data-comp="${esc(c0.id)}" style="cursor:move">`;
      h += `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="6" fill="${col.panel}" stroke="${isSel ? col.accent : iss === 'fail' ? col.bad : iss === 'warn' ? col.warn : k[2]}" stroke-width="${isSel ? 2.6 : 1.6}"/>`;
      h += `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${HEAD - 6}" rx="6" fill="${k[2]}" opacity="0.18"/>`;
      h += `<text x="${b.x + 6}" y="${b.y + 13}" font-size="10" font-weight="600" fill="${col.text}">${esc(k[1] + ' ' + c0.id)}</text>`;
      h += `<text x="${b.x + 6}" y="${b.y + HEAD - 2}" font-size="8" fill="${col.muted}">${esc(c0.name.slice(0, 26))}</text>`;
      for (const [p, q] of b.pins) {
        h += `<circle cx="${q.x}" cy="${q.y}" r="2.6" fill="${col.text}"/>`;
        h += `<text x="${q.side < 0 ? q.x + 5 : q.x - 5}" y="${q.y + 3}" font-size="8" fill="${col.text}" text-anchor="${q.side < 0 ? 'start' : 'end'}">${esc(p)}</text>`;
      }
      h += '</g>';
    }
    // scale bar
    h += `<g transform="translate(${vx + vw - scale - 20},${vy + vh - 14})"><line x1="0" y1="0" x2="${scale}" y2="0" stroke="${col.text}" stroke-width="1.5"/><line x1="0" y1="-4" x2="0" y2="4" stroke="${col.text}"/><line x1="${scale}" y1="-4" x2="${scale}" y2="4" stroke="${col.text}"/><text x="${scale / 2}" y="-5" font-size="9" text-anchor="middle" fill="${col.text}">1 m</text></g>`;
    return h + '</svg>';
  }

  // ---------- UI ----------
  const CSS = `.hz{position:absolute;inset:0;display:flex;flex-direction:column;background:var(--bg,var(--panel));color:var(--text);font-size:13px}
.hz-bar{display:flex;gap:6px;align-items:center;flex-wrap:wrap;padding:6px 8px;border-bottom:1px solid var(--line);background:var(--panel)}
.hz-bar .sp{flex:1}.hz-bar label{display:flex;gap:4px;align-items:center;font-size:12px;color:var(--muted)}
.hz-main{flex:1;display:flex;min-height:0}.hz-svg{flex:1;position:relative;min-width:0;overflow:hidden;touch-action:none;background:var(--panel2,transparent)}
.hz-side{width:380px;max-width:45%;border-left:1px solid var(--line);display:flex;flex-direction:column;min-height:0;background:var(--panel)}
.hz-tabs{display:flex;border-bottom:1px solid var(--line)}.hz-tabs button{flex:1;border:0;border-radius:0;background:transparent;padding:7px 2px;font-size:12px;color:var(--muted);cursor:pointer}
.hz-tabs button.on{color:var(--text);box-shadow:inset 0 -2px 0 var(--accent);font-weight:600}
.hz-pane{flex:1;overflow:auto;padding:8px 10px}.hz-pane table{border-collapse:collapse;width:100%;font-size:11.5px}.hz-pane td,.hz-pane th{border-bottom:1px solid var(--line);padding:3px 4px;text-align:left;vertical-align:top}
.hz-pane th{position:sticky;top:-8px;background:var(--panel);font-weight:600}.hz-pane tr.clk{cursor:pointer}.hz-pane tr.clk:hover{background:var(--panel2)}
.hz-f{display:grid;grid-template-columns:110px 1fr;gap:5px 8px;align-items:center;margin:6px 0}.hz-f input,.hz-f select,.hz-f textarea{width:100%;box-sizing:border-box}
.hz-ok{color:var(--good,#2a9d3a)}.hz-warn{color:#d08a00}.hz-fail{color:var(--bad,#d62828)}
.hz-chk{display:flex;gap:6px;padding:4px 0;border-bottom:1px solid var(--line);cursor:pointer}.hz-chk b{font-weight:600}
.hz-ask{display:flex;gap:6px;padding:6px 8px;border-top:1px solid var(--line);background:var(--panel);align-items:stretch}.hz-ask textarea{flex:1;resize:vertical;min-height:38px;max-height:160px}
.hz-st{font-size:12px;padding:0 8px 6px;background:var(--panel);color:var(--muted);min-height:16px}
.hz-empty{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none}.hz-empty>div{max-width:560px;text-align:center;pointer-events:auto;padding:16px}
.hz-empty button{margin:3px}.hz-sum{display:grid;grid-template-columns:1fr 1fr;gap:4px 10px;font-size:12px;margin-bottom:6px}`;
  function injectCSS() { if (document.getElementById('hzCss')) return; const s = document.createElement('style'); s.id = 'hzCss'; s.textContent = CSS; document.head.appendChild(s); }
  const EXAMPLES = ['I have a 24 V battery, two 150 W motors, an ESP32 controller, four limit switches and an emergency stop.', '12 V lead-acid battery, a 60 W water pump, two LED light bars of 36 W, an Arduino and a float switch.', '48 V e-bike: 1000 W hub motor with controller, throttle, brake sensors, 12 V lights via DC-DC and a key switch.'];

  function show(container) {
    injectCSS();
    if (container) host = container;
    if (!host) return;
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    visible = true;
    if (!subscribed) { subscribed = true; Model.subscribe(() => { if (!visible || drag) return; const j = JSON.stringify(get() || null); if (j !== lastJSON) { lastJSON = j; D = get() ? clone(get()) : null; C = D ? calc(D) : null; render(); } }); }
    D = get() ? clone(get()) : null; lastJSON = JSON.stringify(D || null); C = D ? calc(D) : null;
    host.innerHTML = `<div class="hz">
      <div class="hz-bar">
        <b style="font-size:13px">⚡ Wiring harness</b>
        <button data-a="new" title="Start a new harness (the current one stays in Undo)">＋ New</button>
        <button data-a="undo" title="Undo (Ctrl+Z)">↶ Undo</button>
        <button data-a="addc" title="Add a part">＋ Part</button>
        <button data-a="addw" title="Add a wire">＋ Wire</button>
        <button data-a="fit" title="Show everything">Fit</button>
        <button data-a="spread" title="Choose the spread so parts don't overlap">Auto spread</button>
        <label title="Drawing scale: how far apart parts are drawn (does not change the lengths)">Spread <input type="range" id="hzScale" min="40" max="500" value="${scale}" style="width:90px"></label>
        <label><input type="checkbox" id="hzLabels" ${labels ? 'checked' : ''}> Labels</label>
        <span class="sp"></span>
        <button data-a="pdf">⤓ PDF</button><button data-a="dxf">⤓ DXF</button><button data-a="csv">⤓ CSV</button>
      </div>
      <div class="hz-main">
        <div class="hz-svg" id="hzSvg"></div>
        <div class="hz-side">
          <div class="hz-tabs">${[['sel', 'Selected'], ['wires', 'Wires'], ['checks', 'Checks'], ['bom', 'BOM'], ['set', 'Settings']].map(([k, l]) => `<button data-tab="${k}">${l}</button>`).join('')}</div>
          <div class="hz-pane" id="hzPane"></div>
        </div>
      </div>
      <div class="hz-ask"><textarea id="hzPrompt" rows="2" placeholder="Describe the machine (“I have a 24 V battery, two 150 W motors, an ESP32…”) or ask for a change (“Move the battery 3 meters away”, “add a third motor”, “use 12 V”). Enter = send"></textarea><button id="hzGo" class="primary">${'Send'}</button></div>
      <div class="hz-st" id="hzStatus"></div>
    </div>`;
    host.querySelector('.hz').addEventListener('click', onClick);
    host.querySelector('.hz').addEventListener('change', onChange);
    $('#hzPrompt', host).addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(e.target.value); } e.stopPropagation(); });
    $('#hzGo', host).onclick = () => ask($('#hzPrompt', host).value);
    $('#hzScale', host).oninput = e => { const old = scale; scale = +e.target.value; try { localStorage.setItem('cp.harness.scale', scale); } catch (er) { } if (vb) { const f = scale / old; vb = [vb[0] * f, vb[1] * f, vb[2] * f, vb[3] * f]; } renderSvg(); };
    $('#hzLabels', host).onchange = e => { labels = e.target.checked; renderSvg(); };
    const sv = $('#hzSvg', host);
    sv.addEventListener('wheel', onWheel, { passive: false });
    sv.addEventListener('pointerdown', onDown);
    host.querySelector('.hz').addEventListener('keydown', e => { if (e.target.closest('input,textarea,select')) e.stopPropagation(); });
    vb = null; render();
  }
  function hide() { visible = false; drag = null; }
  function status(t, bad) { const s = host && $('#hzStatus', host); if (s) { s.textContent = t || ''; s.style.color = bad ? 'var(--bad,#d62828)' : ''; } }
  function setBusy(b) { const g = host && $('#hzGo', host); if (g) { g.disabled = b; g.textContent = b ? 'Working…' : 'Send'; } }

  function render() { if (!visible || !host || !$('#hzSvg', host)) return; renderSvg(); renderPane(); }
  function renderSvg() {
    const box = $('#hzSvg', host); if (!box) return;
    if (!D || !D.components.length) {
      box.innerHTML = `<div class="hz-empty"><div><h3 style="margin:0 0 6px">AI wiring harness designer</h3><p class="muted" style="margin:0 0 10px">Describe the machine below. The AI proposes parts, positions and wires; CircuitPilot calculates lengths, currents, fuses, wire gauges (ampacity + voltage drop), connectors and the BOM, and checks it. Drag parts to change the lengths.</p>${EXAMPLES.map((e, i) => `<button data-ex="${i}" class="small">${esc(e)}</button>`).join('')}</div></div>`;
      return;
    }
    const G = geom(D);
    if (!vb) vb = [G.box[0], G.box[1], G.box[2] - G.box[0], G.box[3] - G.box[1]];
    const r = box.getBoundingClientRect(); if (r.width && r.height) { const ar = r.width / r.height, va = vb[2] / vb[3]; if (Math.abs(ar - va) > 0.01) { if (ar > va) { const nw = vb[3] * ar; vb[0] -= (nw - vb[2]) / 2; vb[2] = nw; } else { const nh = vb[2] / ar; vb[1] -= (nh - vb[3]) / 2; vb[3] = nh; } } }
    box.innerHTML = svgMarkup(D, C, G, false, vb);
  }
  const lvl = l => `<span class="hz-${l === 'pass' ? 'ok' : l}">${l === 'pass' ? '✓' : l === 'warn' ? '⚠' : '✗'}</span>`;
  const opt = (list, v) => list.map(o => { const [val, lab] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(val)}" ${String(val) === String(v) ? 'selected' : ''}>${esc(lab)}</option>`; }).join('');
  function renderPane() {
    const pane = $('#hzPane', host); if (!pane) return;
    host.querySelectorAll('.hz-tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
    if (!D || !C) { pane.innerHTML = '<p class="muted">No harness yet. Describe your machine below.</p>'; return; }
    const T = C.totals;
    const summary = `<div class="hz-sum"><span>System <b>${D.systemV} V</b></span><span>Load <b>${T.loadA} A</b></span><span>Wires <b>${T.wires}</b> (${T.copper_m} m)</span><span>Checks ${lvl('fail')} ${T.fail} ${lvl('warn')} ${T.warn} ${lvl('pass')} ${T.pass}</span></div>`;
    let h = '';
    if (tab === 'sel') {
      h = summary;
      const c = sel && sel.type === 'comp' && D.components.find(x => x.id === sel.id), w = sel && sel.type === 'wire' && D.wires.find(x => x.id === sel.id);
      if (c) {
        const ws = C.wires.filter(x => x.from.startsWith(c.id + '.') || x.to.startsWith(c.id + '.'));
        h += `<h4 style="margin:6px 0">${esc((KINDS[c.kind] || KINDS.other)[1])} ${esc(c.id)}</h4><div class="hz-f" data-edit="comp" data-id="${esc(c.id)}">
          <span>Name</span><input data-k="name" value="${esc(c.name)}"><span>Kind</span><select data-k="kind">${opt(Object.keys(KINDS).map(k => [k, KINDS[k][0]]), c.kind)}</select>
          <span>Volts</span><input data-k="V" type="number" step="any" value="${c.ratings.V ?? ''}"><span>Watts</span><input data-k="W" type="number" step="any" value="${c.ratings.W ?? ''}">
          <span>Amps</span><input data-k="A" type="number" step="any" value="${c.ratings.A ?? ''}" title="load current / contact rating / dcdc output / battery discharge">
          <span>X (m)</span><input data-k="x" type="number" step="0.05" value="${r2(c.x)}"><span>Y (m)</span><input data-k="y" type="number" step="0.05" value="${r2(c.y)}">
          <span>Notes</span><textarea data-k="notes" rows="2">${esc(c.notes)}</textarea></div>
          <button data-a="delc" data-id="${esc(c.id)}">🗑 Delete part</button>
          <h4 style="margin:10px 0 4px">Wires (${ws.length})</h4><table><tr><th>Wire</th><th>To</th><th>AWG</th><th>A</th><th>m</th></tr>${ws.map(x => `<tr class="clk" data-wire="${esc(x.id)}"><td>${lvl(x.status)} ${esc(x.id)}</td><td>${esc(x.from.startsWith(c.id + '.') ? x.to : x.from)}</td><td>${x.awg}</td><td>${x.I}</td><td>${x.L}</td></tr>`).join('')}</table>`;
        const cks = C.checks.filter(k => k.ref === c.id); if (cks.length) h += '<h4 style="margin:10px 0 4px">Checks</h4>' + cks.map(k => `<div class="hz-chk">${lvl(k.level)}<div><b>${esc(k.what)}</b><br><span class="muted">${esc(k.detail)}</span></div></div>`).join('');
      } else if (w) {
        const x = C.wires.find(q => q.id === w.id) || {};
        h += `<h4 style="margin:6px 0">${lvl(x.status)} Wire ${esc(w.id)}</h4><div class="hz-f" data-edit="wire" data-id="${esc(w.id)}">
          <span>From</span><input data-k="from" value="${esc(w.from)}"><span>To</span><input data-k="to" value="${esc(w.to)}">
          <span>Function</span><select data-k="fn">${opt(FN.map(f => [f, FN_LABEL[f]]), w.fn)}</select>
          <span>Current (A)</span><input data-k="current_A" type="number" step="any" value="${w.current_A}"><span>Peak (A)</span><input data-k="peak_A" type="number" step="any" value="${w.peak_A ?? ''}" placeholder="${x.peak ?? ''}">
          <span>Voltage</span><input data-k="V" type="number" step="any" value="${w.V ?? ''}" placeholder="${x.V}">
          <span>Colour</span><select data-k="colour">${opt(Object.keys(COLOURS), w.colour)}</select>
          <span>Gauge</span><select data-k="awg">${opt([['', 'auto (' + x.awg + ' AWG)']].concat(AWG.map(g => [g.awg, g.awg + ' AWG · ' + g.mm2 + ' mm²'])), w.awg || '')}</select>
          <span>Length (m)</span><input data-k="length_m" type="number" step="0.05" value="${w.length_m ?? ''}" placeholder="auto ${x.L}"></div>
          <table><tr><td>Length</td><td>${x.L} m ${x.lengthSet ? '(set)' : '(from positions × ' + C.settings.slack + ' + ' + C.settings.loop + ' m)'}</td></tr>
          <tr><td>Gauge</td><td>${x.awg} AWG = ${x.mm2} mm² (metric ${x.metric} mm²)${x.override ? ' — your choice' : ''}</td></tr>
          <tr><td>Ampacity</td><td>${x.amp} A derated vs ${x.I} A${x.prot ? ` · fuse ${x.prot} A` : ''}</td></tr>
          <tr><td>Resistance</td><td>${x.R} Ω/km at ${C.settings.condT} °C</td></tr>
          <tr><td>Voltage drop</td><td>${x.vd} V = ${x.pct} % of ${x.V} V (limit ${x.limit} %, round trip)</td></tr>
          ${x.peak ? `<tr><td>Peak</td><td>${x.peak} A start / stall</td></tr>` : ''}
          <tr><td>End A</td><td>${esc(x.ends[0].name)}: ${esc(x.ends[0].term)}</td></tr><tr><td>End B</td><td>${esc(x.ends[1].name)}: ${esc(x.ends[1].term)}</td></tr>
          ${x.msgs.length ? `<tr><td>Issues</td><td class="hz-${x.status}">${esc(x.msgs.join('; '))}</td></tr>` : ''}</table>
          <button data-a="delw" data-id="${esc(w.id)}" style="margin-top:6px">🗑 Delete wire</button>`;
      } else {
        h += `<p class="muted">Click a part or a wire to see and edit it. Drag parts to move them in the machine: lengths, gauges and voltage drops update at once.</p><h4 style="margin:8px 0 4px">${esc(D.title)}</h4>`;
        const bad = C.checks.filter(k => k.level !== 'pass').slice(0, 8);
        h += bad.length ? bad.map(k => `<div class="hz-chk" data-ref="${esc(k.ref)}">${lvl(k.level)}<div><b>${esc(k.what)}</b><br><span class="muted">${esc(k.detail)}</span></div></div>`).join('') : '<p class="hz-ok">✓ All checks pass.</p>';
        if (D.notes.length) h += '<h4 style="margin:10px 0 4px">Notes from the AI</h4><ul style="margin:0;padding-left:18px">' + D.notes.map(n => `<li>${esc(n)}</li>`).join('') + '</ul>';
      }
    } else if (tab === 'wires') {
      h = summary + `<table><tr><th></th><th>ID</th><th>From → To</th><th>Fn</th><th>A</th><th>m</th><th>AWG</th><th>Drop</th></tr>${C.wires.map(x => `<tr class="clk" data-wire="${esc(x.id)}"><td>${lvl(x.status)}</td><td><span style="display:inline-block;width:9px;height:9px;border-radius:2px;background:${COLOURS[x.colour]};border:1px solid var(--line)"></span> ${esc(x.id)}</td><td>${esc(x.from)} → ${esc(x.to)}</td><td>${esc(FN_LABEL[x.fn])}</td><td>${x.I}</td><td>${x.L}</td><td>${x.awg}</td><td>${x.pct} %</td></tr>`).join('')}</table>`;
    } else if (tab === 'checks') {
      h = summary + C.checks.map(k => `<div class="hz-chk" data-ref="${esc(k.ref)}">${lvl(k.level)}<div><b>${esc(k.what)}</b><br><span class="muted">${esc(k.detail)}</span></div></div>`).join('')
        + '<p class="muted small" style="margin-top:8px">Calculated with the settings in the Settings tab. Safety circuits (E-stop) must also follow the machine standards (e.g. ISO 13849, IEC 60204-1 / NFPA 79); have the design checked by a qualified person.</p>';
    } else if (tab === 'bom') {
      const cats = [...new Set(C.bom.map(b => b.cat))];
      h = cats.map(cat => `<h4 style="margin:8px 0 4px">${esc(cat)}</h4><table><tr><th>Item</th><th>Qty</th><th>Note</th></tr>${C.bom.filter(b => b.cat === cat).map(b => `<tr><td>${esc(b.item)}</td><td>${b.qty} ${esc(b.unit)}</td><td class="muted">${esc(b.note)}</td></tr>`).join('')}</table>`).join('')
        + `<h4 style="margin:8px 0 4px">Fuses</h4><table><tr><th>Where</th><th>Current</th><th>Fuse</th></tr>${C.fuses.map(f => `<tr><td>${esc(f.id)}</td><td>${r1(f.I)} A</td><td>${f.rating} A ${esc(f.type)}${f.slow ? ', time-delay' : ''}</td></tr>`).join('')}</table>`;
    } else if (tab === 'set') {
      const s = C.settings;
      h = `<div class="hz-f" data-edit="set">
        <span>Title</span><input data-k="title" value="${esc(D.title)}">
        <span>System voltage</span><input data-k="systemV" type="number" step="any" value="${D.systemV}">
        <span>Route slack ×</span><input data-k="slack" type="number" step="0.05" value="${s.slack}" title="wire length = Manhattan distance × slack + service loop">
        <span>Service loop (m)</span><input data-k="loop" type="number" step="0.05" value="${s.loop}">
        <span>Max drop power %</span><input data-k="dropPower" type="number" step="0.5" value="${s.dropPower}">
        <span>Max drop signal %</span><input data-k="dropSignal" type="number" step="0.5" value="${s.dropSignal}">
        <span>Insulation °C</span><select data-k="insul">${opt([60, 75, 90, 105, 125], s.insul)}</select>
        <span>Ambient °C</span><input data-k="ambient" type="number" value="${s.ambient}">
        <span>Conductor °C</span><input data-k="condT" type="number" value="${s.condT}" title="for the resistance (voltage drop)">
        <span>Bundle</span><select data-k="bundle">${opt(Object.keys(BUNDLE).map(k => [k, k + ' current-carrying wires (×' + BUNDLE[k] + ')']), s.bundle)}</select>
        <span>Min power AWG</span><select data-k="minAwgPower">${opt(AWG.map(g => g.awg), s.minAwgPower)}</select>
        <span>Min signal AWG</span><select data-k="minAwgSignal">${opt(AWG.map(g => g.awg), s.minAwgSignal)}</select>
        <span>Fuse margin ×</span><input data-k="fuseMargin" type="number" step="0.05" value="${s.fuseMargin}">
        <span>Motor efficiency</span><input data-k="motorEff" type="number" step="0.01" value="${s.motorEff}">
        <span>Environment</span><select data-k="env">${opt([['indoor', 'indoor / dry'], ['harsh', 'harsh (outdoor, vibration, wet)']], s.env)}</select></div>
        <p class="muted small">Ampacity: 90 °C table × √((insulation − ambient) / 60) × bundle factor. Resistance: copper, 0.393 %/°C. Drop: I × R × length × 2 (return path of the same gauge).</p>`;
    }
    pane.innerHTML = h;
  }

  // ---------- interaction ----------
  function clientToWorld(e) {
    const svg = $('#hzSvg svg', host); if (!svg) return [0, 0];
    const p = svg.createSVGPoint(); p.x = e.clientX; p.y = e.clientY; const q = p.matrixTransform(svg.getScreenCTM().inverse()); return [q.x, q.y];
  }
  function onWheel(e) {
    if (!vb || !D) return; e.preventDefault();
    const [wx, wy] = clientToWorld(e), f = e.deltaY > 0 ? 1.15 : 1 / 1.15;
    vb = [wx - (wx - vb[0]) * f, wy - (wy - vb[1]) * f, vb[2] * f, vb[3] * f]; renderSvg();
  }
  function onDown(e) {
    if (!D || e.button > 0) return;
    const cg = e.target.closest('[data-comp]'), wg = e.target.closest('[data-wire]');
    const box = $('#hzSvg', host);
    if (cg) {
      const id = cg.dataset.comp, c = D.components.find(x => x.id === id); if (!c) return;
      const [wx, wy] = clientToWorld(e);
      drag = { type: 'comp', id, ox: wx - c.x * scale, oy: wy - c.y * scale, moved: false };
      if (!(sel && sel.id === id)) { sel = { type: 'comp', id }; renderPane(); }
    } else if (wg) { sel = { type: 'wire', id: wg.dataset.wire }; tab = 'sel'; renderSvg(); renderPane(); return; }
    else drag = { type: 'pan', sx: e.clientX, sy: e.clientY, vb: vb.slice() };
    box.setPointerCapture(e.pointerId);
    const move = ev => {
      if (!drag) return;
      if (drag.type === 'pan') { const r = box.getBoundingClientRect(), k = vb[2] / r.width; vb = [drag.vb[0] - (ev.clientX - drag.sx) * k, drag.vb[1] - (ev.clientY - drag.sy) * k, vb[2], vb[3]]; renderSvg(); return; }
      const [wx, wy] = clientToWorld(ev), c = D.components.find(x => x.id === drag.id); if (!c) return;
      c.x = Math.round((wx - drag.ox) / scale * 20) / 20; c.y = Math.round((wy - drag.oy) / scale * 20) / 20;   // 5 cm steps
      drag.moved = true; C = calc(D); renderSvg();
      status(`${c.name}: x ${r2(c.x)} m, y ${r2(c.y)} m · ${C.totals.copper_m} m of wire · ${C.totals.fail} fail / ${C.totals.warn} warnings`);
    };
    const up = () => {
      box.removeEventListener('pointermove', move); box.removeEventListener('pointerup', up); box.removeEventListener('pointercancel', up);
      const d = drag; drag = null;
      if (d && d.type === 'comp') { if (d.moved) commit(D); else { tab = 'sel'; render(); } }
      else if (d && d.type === 'pan' && Math.abs((vb[0] - d.vb[0])) < 0.5 && Math.abs(vb[1] - d.vb[1]) < 0.5 && sel) { sel = null; render(); }
    };
    box.addEventListener('pointermove', move); box.addEventListener('pointerup', up); box.addEventListener('pointercancel', up);
  }
  function onClick(e) {
    const t = e.target;
    const ex = t.closest('[data-ex]'); if (ex) { const p = $('#hzPrompt', host); p.value = EXAMPLES[+ex.dataset.ex]; p.focus(); return; }
    const tb = t.closest('[data-tab]'); if (tb) { tab = tb.dataset.tab; renderPane(); return; }
    const row = t.closest('tr[data-wire]'); if (row) { sel = { type: 'wire', id: row.dataset.wire }; tab = 'sel'; render(); return; }
    const ck = t.closest('.hz-chk[data-ref]'); if (ck && ck.dataset.ref && D) { const id = ck.dataset.ref; sel = D.components.some(c => c.id === id) ? { type: 'comp', id } : D.wires.some(w => w.id === id) ? { type: 'wire', id } : null; if (sel) { tab = 'sel'; render(); } return; }
    const b = t.closest('[data-a]'); if (!b) return;
    const a = b.dataset.a;
    if (a === 'new') { if (D && D.components.length) { commit(blankDesign(), 'New harness — Undo brings the old one back'); D = null; C = null; sel = null; vb = null; render(); } return; }
    if (a === 'undo') { Model.undo(); return; }
    if (a === 'fit') { vb = null; renderSvg(); return; }
    if (a === 'spread') { autoScale(D); renderSvg(); return; }
    if (a === 'addc') { const d = D ? clone(D) : blankDesign(); const n = d.components.length + 1; d.components.push({ id: 'P' + n, kind: 'other', name: 'New part', ratings: {}, x: 0, y: 0, notes: '', pins: ['1', '2'] }); const s2 = sanitize(d, d); commit(s2); sel = { type: 'comp', id: s2.components[s2.components.length - 1].id }; tab = 'sel'; render(); return; }
    if (a === 'addw') {
      if (!D || D.components.length < 2) { toast('Add two parts first'); return; }
      const d = clone(D), a0 = sel && sel.type === 'comp' ? sel.id : d.components[0].id, b0 = d.components.find(c => c.id !== a0).id;
      let n = d.wires.length + 1; while (d.wires.some(w => w.id === 'W' + n)) n++;
      d.wires.push({ id: 'W' + n, from: a0 + '.1', to: b0 + '.1', fn: 'signal', current_A: 0.1 }); commit(sanitize(d, d)); sel = { type: 'wire', id: 'W' + n }; tab = 'sel'; render(); return;
    }
    if (a === 'delc' || a === 'delw') { const r = applyOps(D, [{ op: a === 'delc' ? 'remove' : 'remove_wire', id: b.dataset.id }]); sel = null; commit(r.design, r.done.join(', ')); return; }
    if (a === 'pdf') { exportPDF(); return; }
    if (a === 'dxf') { exportDXF(); return; }
    if (a === 'csv') { exportCSV(); return; }
  }
  function onChange(e) {
    const t = e.target, f = t.closest('[data-edit]'); if (!f || !t.dataset.k || !D) return;
    const k = t.dataset.k, v = t.value, d = clone(D);
    if (f.dataset.edit === 'set') {
      if (k === 'title') d.title = v; else if (k === 'systemV') d.systemV = num(v, d.systemV);
      else d.settings = pickSettings(Object.assign({}, d.settings, { [k]: ['env', 'bundle', 'minAwgPower', 'minAwgSignal'].includes(k) ? v : num(v, d.settings[k]) }), d.settings);
      commit(d); return;
    }
    if (f.dataset.edit === 'comp') {
      const c = d.components.find(x => x.id === f.dataset.id); if (!c) return;
      if (['V', 'W', 'A'].includes(k)) { if (v === '') delete c.ratings[k]; else c.ratings[k] = num(v, 0); }
      else if (k === 'x' || k === 'y') c[k] = num(v, c[k]); else c[k] = v;
      commit(sanitize(d, d)); return;
    }
    if (f.dataset.edit === 'wire') {
      const w = d.wires.find(x => x.id === f.dataset.id); if (!w) return;
      if (['current_A', 'peak_A', 'V', 'length_m'].includes(k)) { if (v === '') delete w[k]; else w[k] = num(v, 0); }
      else if (k === 'awg') { if (v) w.awg = v; else delete w.awg; }
      else w[k] = v;
      const s2 = sanitize(d, d); if (!s2.wires.some(x => x.id === w.id)) { toast('That pin does not exist: use PART.pin with a part ID from the diagram'); render(); return; }
      commit(s2); return;
    }
  }

  // ---------- exports ----------
  const fname = ext => ((D && D.title) || 'harness').replace(/[^\w.-]+/g, '_') + ext;
  const download = (name, data, type) => { if (typeof App !== 'undefined' && App.download) return App.download(name, data, type); const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([data], { type })); a.download = name; a.click(); };
  function csvText(d, c) {
    const q = v => { const s = String(v == null ? '' : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const rows = [['WIRE LIST'], ['ID', 'From', 'To', 'Function', 'Colour', 'Current A', 'Peak A', 'Length m', 'AWG', 'mm²', 'Metric mm²', 'Ampacity A', 'Fuse A', 'Drop V', 'Drop %', 'End A connector', 'End A terminal', 'End B connector', 'End B terminal', 'Status', 'Issues']];
    for (const w of c.wires) rows.push([w.id, w.from, w.to, w.fn, w.colour, w.I, w.peak ?? '', w.L, w.awg, w.mm2, w.metric, w.amp, w.prot ?? '', w.vd, w.pct, w.ends[0].name, w.ends[0].term, w.ends[1].name, w.ends[1].term, w.status, w.msgs.join('; ')]);
    rows.push([], ['BOM'], ['Category', 'Item', 'Qty', 'Unit', 'Note']);
    for (const b of c.bom) rows.push([b.cat, b.item, b.qty, b.unit, b.note]);
    rows.push([], ['FUSES'], ['Where', 'Current A', 'Rating A', 'Type', 'Time-delay']);
    for (const f of c.fuses) rows.push([f.id, r1(f.I), f.rating, f.type, f.slow ? 'yes' : 'no']);
    rows.push([], ['CHECKS'], ['Level', 'Check', 'Detail']);
    for (const k of c.checks) rows.push([k.level, k.what, k.detail]);
    rows.push([], ['PARTS'], ['ID', 'Kind', 'Name', 'V', 'W', 'A', 'x m', 'y m']);
    for (const p of d.components) rows.push([p.id, p.kind, p.name, p.ratings.V ?? '', p.ratings.W ?? '', p.ratings.A ?? '', p.x, p.y]);
    return '﻿' + rows.map(r => r.map(q).join(',')).join('\r\n');
  }
  function exportCSV() { if (!D || !C) return toast('Nothing to export yet'); download(fname('.csv'), csvText(D, C), 'text/csv'); }
  // DXF (R12, mm): the diagram at true scale — 1 m in the machine = 1000 mm in the drawing
  function dxfText(d, c) {
    const G = geom(d), k = 1000 / scale, X = x => +(x * k).toFixed(2), Y = y => +(-y * k).toFixed(2);
    const LAY = [['COMPONENTS', 7], ['PINS', 8], ['TEXT', 7], ['WIRES_POWER_POS', 1], ['WIRES_POWER_NEG', 250], ['WIRES_GROUND', 3], ['WIRES_SIGNAL', 5], ['WIRES_ESTOP', 30]];
    const layerOf = fn => ({ 'power+': 'WIRES_POWER_POS', 'power-': 'WIRES_POWER_NEG', ground: 'WIRES_GROUND', signal: 'WIRES_SIGNAL', estop: 'WIRES_ESTOP' }[fn] || 'WIRES_SIGNAL');
    const o = [];
    const P = (...a) => { for (let i = 0; i < a.length; i += 2) o.push(String(a[i]), String(a[i + 1])); };
    const line = (l, x1, y1, x2, y2) => P(0, 'LINE', 8, l, 10, X(x1), 20, Y(y1), 30, 0, 11, X(x2), 21, Y(y2), 31, 0);
    const text = (l, x, y, h, s) => P(0, 'TEXT', 8, l, 10, X(x), 20, Y(y), 30, 0, 40, +(h * k).toFixed(2), 1, String(s).replace(/[\r\n]+/g, ' ').replace(/[^\x20-\x7e]/g, '?'));
    P(0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1009', 9, '$INSUNITS', 70, 4, 9, '$EXTMIN', 10, X(G.box[0]), 20, Y(G.box[3]), 30, 0, 9, '$EXTMAX', 10, X(G.box[2]), 20, Y(G.box[1]), 30, 0, 0, 'ENDSEC');
    P(0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LTYPE', 70, 1, 0, 'LTYPE', 2, 'CONTINUOUS', 70, 0, 3, 'Solid line', 72, 65, 73, 0, 40, 0, 0, 'ENDTAB');
    P(0, 'TABLE', 2, 'LAYER', 70, LAY.length); for (const [n, col] of LAY) P(0, 'LAYER', 2, n, 70, 0, 62, col, 6, 'CONTINUOUS'); P(0, 'ENDTAB', 0, 'ENDSEC');
    P(0, 'SECTION', 2, 'ENTITIES');
    for (const b of G.blocks.values()) {
      line('COMPONENTS', b.x, b.y, b.x + b.w, b.y); line('COMPONENTS', b.x + b.w, b.y, b.x + b.w, b.y + b.h); line('COMPONENTS', b.x + b.w, b.y + b.h, b.x, b.y + b.h); line('COMPONENTS', b.x, b.y + b.h, b.x, b.y);
      line('COMPONENTS', b.x, b.y + HEAD - 6, b.x + b.w, b.y + HEAD - 6);
      text('TEXT', b.x + 5, b.y + 13, 9, b.c.id + ' ' + (KINDS[b.c.kind] || KINDS.other)[0]);
      text('TEXT', b.x + 5, b.y + HEAD - 8 + 14, 6, b.c.name.slice(0, 30));
      for (const [p, q] of b.pins) { line('PINS', q.x - 2, q.y, q.x + 2, q.y); text('TEXT', q.side < 0 ? q.x + 4 : q.x - 4 - String(p).length * 4.2, q.y + 2.5, 7, p); }
    }
    const wc = new Map(c.wires.map(w => [w.id, w]));
    for (const p of G.paths) {
      const w = wc.get(p.id); if (!w) continue; const l = layerOf(w.fn);
      for (let i = 1; i < p.pts.length; i++) line(l, p.pts[i - 1][0], p.pts[i - 1][1], p.pts[i][0], p.pts[i][1]);
      text('TEXT', p.mid[0] + 3, p.mid[1] - 3, 7, `${w.id} ${w.awg}AWG ${w.colour} ${w.I}A ${w.L}m`);
    }
    text('TEXT', G.box[0], G.box[3] + 20, 12, `${d.title} - ${d.systemV} V - scale 1:1 (1 m in the machine = 1000 mm)`);
    P(0, 'ENDSEC', 0, 'EOF');
    return o.join('\r\n') + '\r\n';
  }
  function exportDXF() { if (!D || !C) return toast('Nothing to export yet'); download(fname('.dxf'), dxfText(D, C), 'application/dxf'); }
  let libs = null;
  function loadLibs() {
    if (window.jspdf && window.jspdf.jsPDF && window.jspdf.jsPDF.API.autoTable) return Promise.resolve();
    if (libs) return libs;
    const add = src => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load the PDF library (needs internet)')); document.head.appendChild(s); });
    libs = (window.jspdf ? Promise.resolve() : add('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js')).then(() => add('https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js'));
    libs.catch(() => { libs = null; });
    return libs;
  }
  function diagramPNG(d, c) {
    const G = geom(d), svg = svgMarkup(d, c, G, true, null);
    return new Promise((res, rej) => {
      const img = new Image(), url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
      img.onload = () => { const k = Math.min(1, 3000 / Math.max(img.width, img.height)), cv = document.createElement('canvas'); cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k); const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(img, 0, 0, cv.width, cv.height); URL.revokeObjectURL(url); res({ data: cv.toDataURL('image/png'), w: cv.width, h: cv.height }); };
      img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('Could not draw the diagram')); };
      img.src = url;
    });
  }
  async function exportPDF(opts = {}) {
    if (!D || !C) return toast('Nothing to export yet');
    status('Building the PDF…');
    try {
      await loadLibs();
      const doc = new window.jspdf.jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a3' }), PW = 420, PH = 297, M = 12;
      const pic = await diagramPNG(D, C);
      doc.setFontSize(18); doc.text(D.title, M, M + 4);
      doc.setFontSize(10); doc.setTextColor(90);
      doc.text(`${D.systemV} V system · load ${C.totals.loadA} A · ${C.totals.wires} wires, ${C.totals.copper_m} m · checks: ${C.totals.fail} fail, ${C.totals.warn} warnings, ${C.totals.pass} pass · ${new Date().toISOString().slice(0, 10)}`, M, M + 11);
      doc.setTextColor(0);
      const aw = PW - 2 * M, ah = PH - M - 22, f = Math.min(aw / pic.w, ah / pic.h);
      doc.addImage(pic.data, 'PNG', M + (aw - pic.w * f) / 2, M + 16, pic.w * f, pic.h * f, undefined, 'FAST');
      const head = { fillColor: [37, 99, 235] }, st = { fontSize: 7.5, cellPadding: 1.2 };
      doc.addPage(); doc.setFontSize(14); doc.text('Wire list and calculations', M, M + 4);
      doc.autoTable({ startY: M + 8, styles: st, headStyles: head, head: [['ID', 'From', 'To', 'Function', 'Colour', 'I (A)', 'Peak', 'L (m)', 'AWG', 'mm²', 'Ampacity', 'Fuse', 'Drop V', 'Drop %', 'End A', 'End B', 'Status']],
        body: C.wires.map(w => [w.id, w.from, w.to, FN_LABEL[w.fn], w.colour, w.I, w.peak ?? '', w.L, w.awg, `${w.mm2} (${w.metric})`, w.amp, w.prot ?? '', w.vd, w.pct, `${w.ends[0].name}: ${w.ends[0].term}`, `${w.ends[1].name}: ${w.ends[1].term}`, w.status + (w.msgs.length ? ' — ' + w.msgs.join('; ') : '')]) });
      doc.addPage(); doc.setFontSize(14); doc.text('Checks', M, M + 4);
      doc.autoTable({ startY: M + 8, styles: st, headStyles: head, head: [['', 'Check', 'Detail']], body: C.checks.map(k => [k.level.toUpperCase(), k.what, k.detail]),
        didParseCell: h => { if (h.section === 'body' && h.column.index === 0) h.cell.styles.textColor = h.cell.raw === 'FAIL' ? [214, 40, 40] : h.cell.raw === 'WARN' ? [208, 138, 0] : [42, 157, 58]; } });
      doc.addPage(); doc.setFontSize(14); doc.text('Bill of materials', M, M + 4);
      doc.autoTable({ startY: M + 8, styles: st, headStyles: head, head: [['Category', 'Item', 'Qty', 'Unit', 'Note']], body: C.bom.map(b => [b.cat, b.item, b.qty, b.unit, b.note]) });
      doc.autoTable({ startY: doc.lastAutoTable.finalY + 6, styles: st, headStyles: head, head: [['Fuse position', 'Current (A)', 'Rating (A)', 'Type']], body: C.fuses.map(f => [f.id, r1(f.I), f.rating, f.type + (f.slow ? ', time-delay' : '')]) });
      const s = C.settings;
      doc.autoTable({ startY: doc.lastAutoTable.finalY + 6, styles: st, headStyles: head, head: [['Assumption', 'Value']], body: [
        ['Wire length', `Manhattan distance × ${s.slack} + ${s.loop} m service loop (unless set per wire)`], ['Ampacity', `90 °C table × √((${s.insul} − ${s.ambient}) / 60) × bundle ${s.bundle} (×${BUNDLE[s.bundle]})`],
        ['Resistance', `copper at ${s.condT} °C`], ['Voltage drop', `round trip, limits ${s.dropPower} % power / ${s.dropSignal} % signal`], ['Fuses', `next standard rating ≥ ${s.fuseMargin} × continuous current; wire ampacity ≥ fuse`],
        ['Environment', s.env], ['Note', 'Calculated design aid. Safety circuits (E-stop) must follow the applicable machine standards (ISO 13849, IEC 60204-1 / NFPA 79); have the harness checked by a qualified person.']] });
      if (D.notes.length) doc.autoTable({ startY: doc.lastAutoTable.finalY + 6, styles: st, headStyles: head, head: [['Notes']], body: D.notes.map(n => [n]) });
      const n = doc.getNumberOfPages(); for (let i = 1; i <= n; i++) { doc.setPage(i); doc.setFontSize(8); doc.setTextColor(120); doc.text(`${D.title} — wiring harness — page ${i} / ${n}`, M, PH - 5); doc.setTextColor(0); }
      if (opts.blob) { status(''); return doc.output('blob'); }
      doc.save(fname('.pdf')); status('✓ PDF saved');
    } catch (e) { status('✗ ' + e.message, true); }
  }

  // ---------- engine-friendly API ----------
  function apply(ops) {
    const r = applyOps(get() || blankDesign(), ops);
    Model.mutate(() => { Model.S.harness = r.design; }, 'harness');
    if (visible) { D = clone(r.design); lastJSON = JSON.stringify(D); C = calc(D); render(); }
    return { done: r.done, totals: calc(r.design).totals };
  }
  function set(design) { const d = sanitize(design, get()); Model.mutate(() => { Model.S.harness = d; }, 'harness'); return calc(d).totals; }

  return { show, hide, get, calc: d => calc(d || get() || blankDesign()), apply, set, sanitize, quickMove: t => { const old = D; D = get() ? clone(get()) : null; try { return quickMove(t); } finally { D = old; } }, ask,
    exportCSV, exportDXF, exportPDF, csv: () => csvText(get(), calc(get())), dxf: () => dxfText(get(), calc(get())), AWG, FUSES };
})();
