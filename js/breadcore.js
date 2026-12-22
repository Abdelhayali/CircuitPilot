'use strict';
// BreadCore: a schematic → a solderless breadboard. Pure functions, no screen (tested in tools/test_breadcore.mjs).
//   partOf()   which part to use on a breadboard for a schematic part (through-hole part, DIP chip, module, adapter)
//   layout()   places the parts, assigns the supply rails and adds the jumper wires
//   verify()   works the netlist out again from the finished board (metal strips + wires + legs) and compares it with
//              the schematic: every open and every short is listed. It shares nothing with the placement code.
//   steps()    the build, one part or wire at a time
// Geometry, in holes (2.54 mm): x = column, y = row. Upper half j i h g f = y 0…4, lower half e d c b a = y 7…11 (the
// channel between them is 3 holes wide, as a DIP chip). Rails: T+ y -4, T- y -3, B+ y 14, B- y 15.
const BreadCore = (() => {
  const ROWS = { 0: 'j', 1: 'i', 2: 'h', 3: 'g', 4: 'f', 7: 'e', 8: 'd', 9: 'c', 10: 'b', 11: 'a' };
  const YS = { T: [0, 1, 2, 3, 4], B: [7, 8, 9, 10, 11] }, RAIL_Y = { 'T+': -4, 'T-': -3, 'B+': 14, 'B-': 15 };
  const RAIL_NAME = { 'T+': 'upper +', 'T-': 'upper −', 'B+': 'lower +', 'B-': 'lower −' };
  const half = y => (y <= 4 ? 'T' : 'B');
  const isRail = y => y < 0 || y > 11;
  const railOf = y => Object.keys(RAIL_Y).find(r => RAIL_Y[r] === y);
  const BOARDS = { half: { cols: 30, name: 'half-size breadboard (400 holes)', first: 2, groups: 5 }, full: { cols: 63, name: 'full-size breadboard (830 holes)', first: 3, groups: 10 } };
  // the rail holes are in groups of five with one hole left out
  const railHole = (b, i) => { const k = i - b.first; return k >= 0 && k % 6 < 5 && Math.floor(k / 6) < b.groups; };
  const holeName = (x, y, b, n) => {
    const i = b ? Math.floor((x - 1) / b.cols) : 0, c = b ? x - i * b.cols : x, on = n > 1 ? ` on board ${i + 1}` : '';
    return isRail(y) ? `${RAIL_NAME[railOf(y)]} rail, column ${c}${on}` : ROWS[y] + c + on;
  };

  // ---------- which part to use on a breadboard ----------
  const up = s => String(s == null ? '' : s).trim().toUpperCase();
  const NAMES = { K: ['K', 'C', 'CATHODE', 'KA', '-'], A: ['A', 'ANODE', '+'], B: ['B', 'BASE'], E: ['E', 'EMITTER'], C: ['C', 'COLLECTOR'], G: ['G', 'GATE'], S: ['S', 'SOURCE'], D: ['D', 'DRAIN'],
    IN: ['IN', 'VIN', 'VI', 'INPUT'], OUT: ['OUT', 'VOUT', 'VO', 'OUTPUT'], GND: ['GND', 'ADJ/GND', 'GND/ADJ', 'VSS', 'ADJ', 'ADJUST'] };
  const pick = (pins, name) => pins.find(p => (NAMES[name] || [name]).includes(up(p.name)));
  // three-legged parts with a known order of the legs, seen from the flat (printed) side, legs down
  const THREE = [
    [/BC5[45]\d|BC337|BC327/i, 'TO-92', ['C', 'B', 'E'], m => m],
    [/(MMBT|PMBT|2N|SMBT)?3904/i, 'TO-92', ['E', 'B', 'C'], () => '2N3904'], [/(MMBT|PMBT|2N|SMBT)?3906/i, 'TO-92', ['E', 'B', 'C'], () => '2N3906'],
    [/(MMBT|PMBT|2N|PN|SMBT)2222A?/i, 'TO-92', ['E', 'B', 'C'], () => 'PN2222A'],
    [/2N700[02]/i, 'TO-92', ['S', 'G', 'D'], () => '2N7000'], [/IR[FL][A-Z]?\d{3,4}|IRLZ44/i, 'TO-220', ['G', 'D', 'S'], m => m],
    [/L?M?C?78L\d\d/i, 'TO-92', ['OUT', 'GND', 'IN'], m => m], [/(LM|L|UA|MC)?78[M]?\d\d/i, 'TO-220', ['IN', 'GND', 'OUT'], m => m],
    [/(AMS|LM|LD|NCP|AZ|TLV)1117\S*/i, 'TO-220', ['GND', 'OUT', 'IN'], m => { const v = /(1\.2|1\.5|1\.8|2\.5|3\.3|5\.0|33|50|25|18)/.exec(m.replace(/1117/, '')); const t = v && v[1].replace('.', ''); return t ? 'LD1117V' + t : 'LM1117T'; }],
    [/MCP1700\S*/i, 'TO-92', ['GND', 'IN', 'OUT'], m => m],
  ];
  const SMD = /^(SOIC|SOP|SO-?\d|MSOP|VSSOP|TSSOP|SSOP|QSOP|W?SON|[VWUT]?DFN|[VWUT]?QFN|LGA|BGA|SOT|SC-?70|TSOT|LQFP|TQFP|OSC)[^_]*/i;
  // two rows of pads on a 2.54 mm pitch (a dev board or a DIP chip): { cols, units, pos: { pin: [dx, side] }, over }
  function twoRows(fp) {
    if (!fp || !fp.pads || fp.pads.length < 4) return null;
    const pads = fp.pads.filter(p => p.num !== '' && p.num != null);
    for (const turn of [false, true]) {
      const X = p => turn ? p.y : p.x, Y = p => turn ? -p.x : p.y, xs = pads.map(X), x0 = Math.min(...xs), x1 = Math.max(...xs), mid = (x0 + x1) / 2, hw = (x1 - x0) / 2;
      if (hw < 3) continue;
      const L = pads.filter(p => X(p) < mid - hw * 0.85), R = pads.filter(p => X(p) > mid + hw * 0.85);
      if (L.length < 2 || R.length < 2) continue;
      const y0 = Math.min(...L.concat(R).map(Y)), pos = {}; let good = true, cols = 0; const seen = new Set();
      for (const [list, side] of [[L, 'B'], [R, 'T']]) for (const p of list) { const d = (Y(p) - y0) / 2.54, k = Math.round(d); if (Math.abs(d - k) > 0.12 || seen.has(side + k)) good = false; seen.add(side + k); pos[p.num] = [k, side]; cols = Math.max(cols, k + 1); }
      if (!good || cols < 2) continue;
      const units = Math.round((x1 - x0) / 2.54 - 0.25), b = fp.box || null, len = b ? (turn ? b[2] - b[0] : b[3] - b[1]) : cols * 2.54;
      return { cols, units, pos, over: Math.max(0, Math.ceil((len / 2.54 - cols) / 2 - 0.25)), smd: !pads.some(p => p.drill) };
    }
    return null;
  }
  function oneRow(fp) {
    if (!fp || !fp.pads || fp.pads.length < 2) return null;
    const pads = fp.pads.filter(p => p.num !== '' && p.num != null);
    for (const turn of [false, true]) {
      const X = p => turn ? p.y : p.x, Y = p => turn ? p.x : p.y, x0 = X(pads[0]);
      if (pads.some(p => Math.abs(X(p) - x0) > 0.3)) continue;
      const s = pads.slice().sort((a, b) => Y(a) - Y(b)); if (s.every((p, i) => !i || Math.abs(Y(p) - Y(s[i - 1]) - 2.54) < 0.2)) return s.map(p => String(p.num));
    }
    return null;
  }
  // colour bands of a 5 % resistor: 4700 → ['yellow', 'violet', 'red', 'gold']
  const BAND = ['black', 'brown', 'red', 'orange', 'yellow', 'green', 'blue', 'violet', 'grey', 'white'];
  function bands(ohms) {
    if (ohms === 0) return ['black']; if (!(ohms >= 0.1 && ohms < 1e11)) return null;
    let e = Math.floor(Math.log10(ohms)) - 1, d = Math.round(ohms / Math.pow(10, e)); if (d >= 100) { d = Math.round(d / 10); e++; }
    if (Math.abs(d * Math.pow(10, e) - ohms) / ohms > 1e-6) {               // three figures: a 1 % resistor with five bands
      let e3 = Math.floor(Math.log10(ohms)) - 2, d3 = Math.round(ohms / Math.pow(10, e3)); if (d3 >= 1000) { d3 = Math.round(d3 / 10); e3++; }
      const m3 = e3 >= 0 ? BAND[e3] : e3 === -1 ? 'gold' : 'silver'; return e3 < -2 || !m3 ? null : [BAND[Math.floor(d3 / 100)], BAND[Math.floor(d3 / 10) % 10], BAND[d3 % 10], m3, 'brown'];
    }
    const m = e >= 0 ? BAND[e] : e === -1 ? 'gold' : e === -2 ? 'silver' : null; return m ? [BAND[Math.floor(d / 10)], BAND[d % 10], m, 'gold'] : null;
  }

  // h: { pins(c), partText(c), parseValue(v), footprint(c) → { pads, box } or null, package(c) → text }
  // → { ref, value, kind, shape: two | sip | dip | tact | off, buy, note, pins … }
  function partOf(c, h, net) {
    const pins = h.pins(c).map(p => ({ num: String(p.num), name: String(p.name == null ? p.num : p.name), net: net[c.ref + '.' + p.num] || null }));
    const text = h.partText(c) || '', prefix = (/^[A-Za-z]+/.exec(c.ref) || [''])[0].toUpperCase(), pkg = (h.package && h.package(c)) || '', value = String(c.value || '').trim();
    const P = (kind, shape, more) => Object.assign({ ref: c.ref, value, kind, shape, pins, note: '' }, more);
    if (!pins.length) return P('none', 'none', { why: 'it has no pins' });
    if (pins.every(p => !p.net)) return P('none', 'none', { why: 'none of its pins is connected in the schematic' });
    let t = c.type;
    const two = pins.length === 2;
    if (t === 'part' || !t) {
      if (/^(BT|BAT)/.test(prefix) || /battery|coin ?cell|BAT-/i.test(text + ' ' + pkg)) t = 'battery';
      else if (/^(J|P|H|CN|TP|E|ANT|USB)$/.test(prefix) || /electrode|pin ?header|connector|test ?point|pads?\b/i.test(text)) t = 'connector';
      else if (two) t = /^LED/.test(prefix) || /\bLED\b/i.test(text) ? 'led' : prefix === 'R' ? 'resistor' : prefix === 'C' ? (/electrolytic|tantal|alumin|polari/i.test(text) ? 'capacitor_polarized' : 'capacitor') : prefix === 'L' || prefix === 'FB' ? 'inductor' : prefix === 'D' ? 'diode'
        : /^(Y|X)/.test(prefix) ? 'crystal' : prefix === 'F' ? 'fuse' : /^(SW|S|BTN)$/.test(prefix) ? 'switch' : /buzzer/i.test(text) ? 'buzzer' : /resistor|Ω|ohm/i.test(text) ? 'resistor' : /capacitor|\d ?[pnuµ]F\b/i.test(text) ? 'capacitor' : /diode/i.test(text) ? 'diode' : 'two';
    }
    const cathodeFirst = () => { const k = pick(pins, 'K') || pins[0]; return [pins.find(p => p !== k), k]; };     // [anode, cathode]
    const plusFirst = () => { const m = pins.find(p => /^(-|N|NEG|MINUS)$/i.test(p.name)) || pins[1]; return [pins.find(p => p !== m), m]; };
    if (two) switch (t) {
      case 'resistor': { const o = h.parseValue(value), b = bands(o); return P('resistor', 'two', { span: 4, bands: b, buy: `Resistor ${value}, ¼ W with wire legs`, look: b ? b.join(', ') : '' }); }
      case 'capacitor': return P('capacitor', 'two', { span: 2, buy: `Ceramic capacitor ${value}, 5 mm leg spacing` });
      case 'capacitor_polarized': return P('electrolytic', 'two', { span: 1, pins: plusFirst(), polar: ['+', '−'], buy: `Electrolytic capacitor ${value}`, look: 'the stripe marks −, the long leg is +' });
      case 'inductor': return P('inductor', 'two', { span: 4, buy: /ferrite|\bFB\b|@\s*100 ?MHz/i.test(text + ' ' + value) ? `Ferrite bead with wire legs (${value})` : `Inductor ${value} with wire legs` });
      case 'diode': case 'schottky': case 'zener': return P('diode', 'two', { span: 4, pins: cathodeFirst(), polar: ['anode', 'cathode'], buy: `Diode ${value} with wire legs${/1N4148/i.test(value) ? ' (1N4148)' : ''}`, look: 'the band marks the cathode' });
      case 'led': return P('led', 'two', { span: 1, pins: cathodeFirst(), polar: ['anode', 'cathode'], color: (/red|green|blue|yellow|white|orange/i.exec(text) || ['red'])[0].toLowerCase(), buy: `LED 5 mm ${value}`, look: 'the long leg is the anode' });
      case 'crystal': return P('crystal', 'two', { span: 2, buy: `Crystal ${value}, HC-49 case` });
      case 'fuse': return P('fuse', 'two', { span: 4, buy: `Fuse ${value} with wire legs` });
      case 'buzzer': return P('buzzer', 'two', { span: 3, pins: plusFirst(), polar: ['+', '−'], buy: `Buzzer ${value}` });
      case 'switch': return P('button', 'tact', { buy: 'Push button 6 × 6 mm, four legs' });
      case 'two': return P('two', 'two', { span: 4, buy: `${value} with wire legs` });
    }
    if (t === 'potentiometer' && pins.length === 3) return P('pot', 'sip', { wide: true, buy: `Trimmer ${value}, three legs in a row (3296W)` });
    if (t === 'battery') return P('battery', 'off', { buy: `Battery ${value} with leads`, note: 'Connect it last.' });
    if (t === 'connector') {
      const row = c.type === 'connector' ? pins.map(p => p.num) : oneRow(h.footprint && h.footprint(c));
      if (row && row.length === pins.length && pins.length > 1 && pins.length <= 20) return P('header', 'sip', { pins: row.map(n => pins.find(p => p.num === n)), buy: `Pin header 1 × ${pins.length}` });
      return P('external', 'off', { buy: `${value || c.ref}, connected with wires`, note: '' });
    }
    if (pins.length === 3) {
      const want = t === 'regulator' ? value + ' ' + text : text;
      for (const [re, body, order, name] of THREE) {
        const m = re.exec(want); if (!m) continue;
        const legs = order.map(n => pick(pins, n)); if (legs.some(x => !x) || new Set(legs).size < 3) continue;
        const nm = name(m[0]); return P(body === 'TO-92' ? 'to92' : 'to220', 'sip', { pins: legs, wide: body === 'TO-220', buy: `${nm} in a ${body} case`, look: `legs from left to right with the printed side facing you: ${order.join(', ')}`, note: /^[^A-Z]*(AMS|MMBT|PMBT|SMBT)|7002/i.test(want) ? `${nm} is the through-hole part closest to ${value || m[0]}.` : '' });
      }
      return P('breakout', 'sip', { buy: `${value || c.ref} on a small breakout board with three pins`, note: 'The pins are in number order; follow the numbers printed on your breakout.' });
    }
    // op-amp symbol: the pins of the usual 8-pin single op-amp
    if (t === 'opamp') { const at = { 'IN-': 2, 'IN+': 3, 'V-': 4, OUT: 6, 'V+': 7 }; return P('dip', 'dip', Object.assign(dip(8, 3), { pins: pins.filter(p => at[p.name]).map(p => Object.assign(p, { at: at[p.name] })), leads: [], buy: `${value} in a DIP-8 case`, note: 'Pin numbers of a single op-amp in DIP-8.' })); }
    const rows = c.type === 'part' ? twoRows(h.footprint && h.footprint(c)) : null;
    if (rows && rows.units >= 3 && rows.units <= 9) {
      const on = [], leads = [], skipped = [];
      for (const p of pins) { const q = rows.pos[p.num]; if (q) on.push(Object.assign(p, { dx: q[0], side: q[1] })); }
      for (const p of pins) if (!rows.pos[p.num] && p.net) (on.some(q => q.net === p.net) ? skipped : leads).push(p);
      const mod = rows.smd || rows.units > 3 && pins.length < 24 || rows.over > 0;
      return P(mod ? 'module' : 'dip', 'dip', { cols: rows.cols, units: rows.units, over: mod ? rows.over : 0, pins: on, leads, covered: skipped.map(p => p.num), buy: mod ? `${value} with pin headers soldered on` : `${value} (${pkg || 'DIP-' + on.length})`,
        note: (leads.length ? `Solder a wire to ${leads.map(p => p.name).join(', ')}: ${leads.length > 1 ? 'these pads are' : 'this pad is'} not on the pin headers. ` : '') + (skipped.length ? `${skipped.map(p => p.name + ' (pad ' + p.num + ')').join(', ')} needs no wire: the same net is on a header pin.` : '') });
    }
    const nums = pins.map(p => /^\d+$/.test(p.num) ? +p.num : NaN), top = Math.max(...nums), given = /DIP-?(\d+)/i.exec(c.footprint || '');
    if (nums.some(isNaN) || new Set(nums).size !== nums.length || top > pins.length + 4) return P('external', 'off', { buy: `${value || c.ref} on a breakout board`, note: 'Its pads do not fit a breadboard: use a breakout board and connect it with wires.' });
    let n = top, ep = null; const small = c.type === 'part' && n === 5;
    if (c.type === 'part' && n % 2 && n >= 7) { ep = pins.find(p => +p.num === n); n--; }
    if (n > 64) return P('none', 'none', { why: `a chip with ${pins.length} pins does not fit a breadboard; use its evaluation board` });
    n = Math.max(4, n + n % 2);
    const chip = SMD.exec(pkg || String(c.footprint || '')), kind = (given || !chip) && !ep ? 'dip' : 'adapter', epSame = ep && pins.some(p => p !== ep && p.net === ep.net);
    const body = pins.filter(p => p !== ep).map(p => Object.assign(p, { at: small && p.num === '5' ? 6 : +p.num }));
    const pn = chip ? chip[0].replace(/-?EP$/i, '') : 'its case', soic = chip && /^SO(IC|P|-?\d)/i.test(chip[0]);
    return P(kind, 'dip', Object.assign(dip(n, n > 20 && n !== 28 ? 6 : 3), { pins: body, leads: ep && ep.net && !epSame ? [ep] : [], covered: epSame ? [ep.num] : [],
      buy: kind === 'dip' ? `${value} in a DIP-${n} case` : soic ? `${value} in a DIP-${n} case, or the ${pn} chip on an adapter to DIP-${n}` : `${value} on an adapter from ${pn} to DIP-${n}`,
      note: kind === 'dip' ? '' : (small ? 'Five-pin chips sit on a six-pin adapter: chip pin 5 is adapter pin 6. ' : 'The adapter keeps the pin numbers of the chip. ') + (ep && ep.net ? (epSame ? 'The pad under the chip is on the same net as another pin.' : 'Solder a wire to the pad under the chip.') : '') }));
  }
  const dip = (n, units) => ({ cols: n / 2, units, over: 0, n });

  // ---------- placement ----------
  function rng(seed) { let s = (seed >>> 0) || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }
  const K = (x, y) => x * 32 + y + 5;

  class Board {
    constructor(type, count, parts, rails) {
      this.b = BOARDS[type]; this.type = type; this.count = count; this.cols = this.b.cols * count; this.rails = rails;
      this.used = new Map(); this.strip = new Map(); this.placed = []; this.wires = []; this.where = new Map(); this.total = {}; this.maxCol = 0; this.bodies = []; this.leads = [];
      for (const p of parts) for (const q of p.pins.concat(p.leads || [])) if (q.net) this.total[q.net] = (this.total[q.net] || 0) + 1;
      this.railNets = new Set(Object.values(rails).filter(Boolean));
    }
    x(col) { return col + Math.floor((col - 1) / this.b.cols) * 2; }          // two boards in a row: 2 holes further apart
    free(col, h) { let n = 0; for (const y of YS[h]) if (!this.used.has(K(col, y))) n++; return n; }
    railFree(col, y) { const i = (col - 1) % this.b.cols + 1; return col >= 1 && col <= this.cols && railHole(this.b, i) && !this.used.has(K(col, y)); }
    // may these legs go here? legs [{ col, y, net }], block [[col, y]]
    fits(legs, block) {
      const take = new Map(), own = new Map();
      const b0 = Math.floor((legs[0].col - 1) / this.b.cols);
      for (const l of legs) {
        if (l.col < 1 || l.col > this.cols || Math.floor((l.col - 1) / this.b.cols) !== b0) return false;
        if (isRail(l.y)) { if (this.rails[railOf(l.y)] !== l.net || !l.net || !this.railFree(l.col, l.y)) return false; continue; }
        const k = K(l.col, l.y); if (this.used.has(k) || take.has(k)) return false; take.set(k, 1);
        const s = half(l.y) + l.col, have = own.has(s) ? own.get(s).net : this.strip.has(s) ? this.strip.get(s).net : undefined;
        if (have !== undefined && (have !== l.net || !l.net)) return false;
        const o = own.get(s) || { net: l.net, n: 0, col: l.col, h: half(l.y) }; o.n++; own.set(s, o);
      }
      for (const [c, y] of block) { if (isRail(y)) continue; if (c < 1 || c > this.cols) continue; const k = K(c, y); if (this.used.has(k) && this.used.get(k) !== 'body') return false; if (!take.has(k)) take.set(k, 0); }
      // every strip whose net goes on elsewhere keeps a free hole for a wire
      const seen = new Set();
      for (const k of take.keys()) {
        const y = k % 32 - 5, c = (k - y - 5) / 32, s = half(y) + c; if (seen.has(s)) continue; seen.add(s);
        const o = own.get(s), st = this.strip.get(s), net = o ? o.net : st ? st.net : null; if (!net) continue;
        let left = 0; for (const yy of YS[half(y)]) if (!this.used.has(K(c, yy)) && !take.has(K(c, yy))) left++;
        const pins = (st ? st.n : 0) + (o ? o.n : 0);
        if (!left && (pins < this.total[net] || this.railNets.has(net))) return false;
      }
      return true;
    }
    put(part, legs, block, body) {
      for (const [c, y] of block) if (c >= 1 && c <= this.cols && !isRail(y) && !this.used.has(K(c, y))) this.used.set(K(c, y), 'body');
      for (const l of legs) {
        this.used.set(K(l.col, l.y), part.ref); if (l.col > this.maxCol) this.maxCol = l.col;
        if (isRail(l.y)) continue;
        const s = half(l.y) + l.col, st = this.strip.get(s) || { net: l.net, n: 0, col: l.col, h: half(l.y) }; st.n++; this.strip.set(s, st);
        if (l.net) { if (!this.where.has(l.net)) this.where.set(l.net, new Set()); this.where.get(l.net).add(s); }
      }
      this.placed.push({ part, legs, body }); if (body) this.bodies.push(body);
    }
    // what a new leg at (col, y) costs in wire
    legCost(col, y, net) {
      if (!net || isRail(y)) return 0;
      const s = half(y) + col; if (this.strip.has(s)) return this.railNets.has(net) ? 0.5 : 0;
      if (this.railNets.has(net)) return 9 + (half(y) === 'T' ? Object.keys(this.rails).some(r => r[0] === 'T' && this.rails[r] === net) : Object.keys(this.rails).some(r => r[0] === 'B' && this.rails[r] === net) ? 0 : 1) * 0 + (this.sideHas(net, half(y)) ? 0 : 5);
      const w = this.where.get(net); if (!w || !w.size) return 2.5;
      let best = 1e9; for (const id of w) { const st = this.strip.get(id), d = Math.abs(st.col - col) + (st.h === half(y) ? 0 : 3); if (d < best) best = d; }
      return 10 + best * 0.6;
    }
    sideHas(net, h) { return Object.keys(this.rails).some(r => r[0] === h && this.rails[r] === net); }
  }

  // all the ways to put a small part on the board: calls back with (legs, block, body, extra cost)
  function* waysTwo(B, part, cols) {
    const [p, q] = part.pins, s = part.span, fat = { led: 1, electrolytic: 1, crystal: 1, buzzer: 2 }[part.kind] || 0;
    for (const c of cols) {
      for (const h of ['T', 'B']) for (const y of YS[h]) for (const dir of [1, -1]) {       // along the board
        const a = dir > 0 ? c : c + s, b = dir > 0 ? c + s : c, block = [];
        for (let x = c - (part.kind === 'crystal' || part.kind === 'buzzer' ? 1 : 0); x <= c + s + (part.kind === 'crystal' || part.kind === 'buzzer' ? 1 : 0); x++) for (let dy = -fat; dy <= fat; dy++) { const yy = y + dy; if (half(yy) !== h || yy < 0 || yy > 11 || (yy > 4 && yy < 7)) continue; if (dy === 0 && (x === a || x === b)) continue; block.push([x, yy]); }
        yield [[{ pin: p, net: p.net, col: a, y }, { pin: q, net: q.net, col: b, y }], block, { x0: c - (fat ? 0.8 : 0), x1: c + s + (fat ? 0.8 : 0), y0: y - 0.5 - fat * 0.5, y1: y + 0.5 + fat * 0.5 }, 0];
      }
      if (fat) continue;
      const S = s < 3 ? 3 : s;
      for (const [u, v] of [[p, q], [q, p]]) {
        for (const y of YS.T) { const y2 = y + S; if (y2 < 7 || y2 > 11) continue;              // across the channel
          const block = []; for (let yy = y + 1; yy < y2; yy++) if (yy <= 4 || yy >= 7) block.push([c, yy]);
          yield [[{ pin: u, net: u.net, col: c, y }, { pin: v, net: v.net, col: c, y: y2 }], block, { x0: c - 0.5, x1: c + 0.5, y0: y, y1: y2 }, 1]; }
        for (const r of Object.keys(RAIL_Y)) {                                                     // from a strip to a supply rail
          if (!v.net || B.rails[r] !== v.net) continue; const ry = RAIL_Y[r];
          for (const y of YS[r[0]]) { const d = Math.abs(y - ry); if (d < S || d > S + 1) continue;
            const block = []; for (let yy = Math.min(y, ry) + 1; yy < Math.max(y, ry); yy++) if (yy >= 0 && yy <= 11) block.push([c, yy]);
            yield [[{ pin: u, net: u.net, col: c, y }, { pin: v, net: v.net, col: c, y: ry }], block, { x0: c - 0.5, x1: c + 0.5, y0: Math.min(y, ry), y1: Math.max(y, ry) }, 0.5]; }
        }
      }
    }
  }
  function* waysSip(B, part, cols) {
    const n = part.pins.length;
    for (const c of cols) for (const h of ['T', 'B']) for (const y of YS[h]) for (const flip of part.kind === 'header' ? [false, true] : [false, true]) {
      const legs = part.pins.map((p, i) => ({ pin: p, net: p.net, col: flip ? c + n - 1 - i : c + i, y })), block = [];
      if (part.wide) for (let x = c - 1; x <= c + n; x++) for (const yy of [y - 1, y, y + 1]) { if (!YS[h].includes(yy)) continue; if (yy === y && x >= c && x < c + n) continue; block.push([x, yy]); }
      yield [legs, block, { x0: c - (part.wide ? 1 : 0.6), x1: c + n - 1 + (part.wide ? 1 : 0.6), y0: y - (part.wide ? 1 : 0.7), y1: y + (part.wide ? 1 : 0.7), flip }, flip ? 0.3 : 0];
    }
  }
  function tactAt(part, c, swap) {
    const [p, q] = swap ? [part.pins[1], part.pins[0]] : part.pins, legs = [];
    for (const y of [4, 7]) { legs.push({ pin: p, net: p.net, col: c, y }, { pin: q, net: q.net, col: c + 2, y }); }
    return [legs, [[c + 1, 4], [c + 1, 7]], { x0: c - 0.3, x1: c + 2.3, y0: 4, y1: 7 }];
  }
  function dipAt(part, c, turned) {
    const s = part.units, y0 = s === 3 ? 4 : Math.max(1, Math.min(4, Math.floor((11 - s) / 2))), y1 = y0 + s, w = part.cols;
    const legs = [], here = new Set();
    for (const p of part.pins) {
      let dx, side; if (p.at) { side = p.at <= w ? 'B' : 'T'; dx = side === 'B' ? p.at - 1 : 2 * w - p.at; } else { dx = p.dx; side = p.side; }
      if (turned) { dx = w - 1 - dx; side = side === 'B' ? 'T' : 'B'; }
      const l = { pin: p, net: p.net, col: c + dx, y: side === 'T' ? y0 : y1 }; legs.push(l); here.add(K(l.col, l.y));
    }
    // legs that the symbol does not show are still metal in the board: their strips stay reserved
    if (!part.over) for (let i = 0; i < w; i++) for (const y of [y0, y1]) if (!here.has(K(c + i, y))) legs.push({ pin: { num: '', name: 'not used', net: null }, net: null, col: c + i, y });
    const block = []; for (let x = c - part.over; x < c + w + part.over; x++) for (let y = y0; y <= y1; y++) if ((y <= 4 || y >= 7) && !legs.some(l => l.col === x && l.y === y)) block.push([x, y]);
    return [legs, block, { x0: c - 0.5 - part.over, x1: c + w - 0.5 + part.over, y0: y0 - (s > 3 ? 0.5 : -0.3), y1: y1 + (s > 3 ? 0.5 : -0.3), turned, chip: true }];
  }

  function attempt(parts, type, count, rails, rand, o) {
    const B = new Board(type, count, parts, rails), big = parts.filter(p => p.shape === 'dip' || p.shape === 'tact'), small = parts.filter(p => p.shape === 'two' || p.shape === 'sip');
    // chips from left to right, each next to the one it shares most nets with
    const nets = p => new Set(p.pins.concat(p.leads || []).map(q => q.net).filter(n => n && !B.railNets.has(n)));
    const near = new Map(); for (const p of parts) near.set(p, nets(p));
    const left = big.slice(), order = [];
    left.sort((a, b) => (b.cols || 3) - (a.cols || 3)); if (o.shuffle && left.length > 1) left.unshift(left.splice(Math.floor(rand() * left.length), 1)[0]);
    while (left.length) {
      let bi = 0, bs = -1; if (order.length) left.forEach((p, i) => { let s = 0; order.forEach((q, k) => { for (const n of near.get(p)) if (near.get(q).has(n)) s += 1 / (order.length - k); }); s += rand() * o.noise; if (s > bs) { bs = s; bi = i; } });
      order.push(left.splice(bi, 1)[0]);
    }
    let col = 1 + (order.length ? o.gap : 0);
    for (const p of order) {
      const over = p.over || 0; let done = false;
      for (let c = col + over; c <= B.cols && !done; c++) {
        const turned = p.shape === 'dip' ? o.shuffle && rand() < 0.25 : rand() < 0.5;
        const [legs, block, body] = p.shape === 'dip' ? dipAt(p, c, turned) : tactAt(p, c, turned);
        if (body.x1 > B.cols + 1 || Math.floor((Math.max(1, Math.ceil(body.x0)) - 1) / B.b.cols) !== Math.floor((Math.min(B.cols, Math.floor(body.x1)) - 1) / B.b.cols)) continue;
        if (B.fits(legs, block)) { B.put(p, legs, block, body); col = Math.ceil(body.x1) + 1 + o.gap; done = true; }
      }
      if (!done) return null;
    }
    // the small parts: always the one that is best connected to what is already there
    const rest = small.slice();
    while (rest.length) {
      let bi = 0, bs = -1e9;
      rest.forEach((p, i) => { let s = p.shape === 'sip' ? 0.6 + p.pins.length * 0.1 : 0; for (const q of p.pins) if (q.net) s += B.railNets.has(q.net) ? 0.4 : B.where.has(q.net) ? 1 : 0; s = s / (p.pins.length || 1) + rand() * o.noise * 0.3; if (s > bs) { bs = s; bi = i; } });
      const p = rest.splice(bi, 1)[0], n = p.shape === 'sip' ? p.pins.length : p.span + 1, cols = new Set(), end = Math.min(B.cols, Math.max(B.maxCol, 1) + n + 3);
      for (let c = 1; c <= end; c++) cols.add(c);
      let best = null, bc = 1e9;
      for (const w of (p.shape === 'sip' ? waysSip : waysTwo)(B, p, cols)) {
        let cost = w[3]; for (const l of w[0]) { cost += B.legCost(l.col, l.y, l.net); if (l.col > B.maxCol) cost += (l.col - B.maxCol) * 0.7; }
        if (p.shape === 'two' && p.pins[0].net && p.pins[0].net === p.pins[1].net) cost += 0;
        cost += rand() * o.noise * 0.6; if (cost >= bc) continue;
        if (B.fits(w[0], w[1])) { bc = cost; best = w; }
      }
      if (!best) return null;
      B.put(p, best[0], best[1], best[2]);
    }
    return wire(B, parts, o) ? B : null;
  }

  // ---------- wires ----------
  function wire(B, parts, o) {
    const crosses = (x0, y0, x1, y1) => { let n = 0; for (const b of B.bodies) { if (!b.chip) continue; for (let t = 0.1; t < 0.95; t += 0.1) { const x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t; if (x > b.x0 && x < b.x1 && y > b.y0 && y < b.y1) { n++; break; } } } return n; };
    const list = [], leads = [];
    for (const p of parts) for (const q of (p.shape === 'off' ? p.pins : p.leads || [])) if (q.net) leads.push({ part: p, pin: q });
    const take = (x, y, who) => { B.used.set(K(x, y), who); if (x > B.maxCol) B.maxCol = x; };
    const railCol = (y, col) => { for (let d = 0; d < B.cols; d++) for (const c of [col - d, col + d]) if (B.railFree(c, y)) return c; return 0; };
    const add = (net, a, b, why) => { take(a.x, a.y, 'wire'); take(b.x, b.y, 'wire'); list.push({ net, a, b, why, len: Math.hypot(B.x(a.x) - B.x(b.x), a.y - b.y) }); };
    const nets = new Set([...Object.values(B.rails).filter(Boolean), ...B.where.keys(), ...leads.map(l => l.pin.net)]);
    const usedRail = r => { const n = B.rails[r]; return n && (B.total[n] || 0) > 0; };
    // which rails are needed at all: those the legs use, and those of the nets with anything else to connect
    for (const net of nets) {
      const nodes = [], mine = leads.filter(l => l.pin.net === net), parent = [];
      const root = i => { while (parent[i] !== i) i = parent[i]; return i; };
      const node = n => { parent.push(nodes.length); nodes.push(n); return nodes.length - 1; };
      for (const s of B.where.get(net) || []) { const st = B.strip.get(s); node({ col: st.col, h: st.h }); }
      // the two legs on one side of a push button are one piece of metal
      for (const p of B.placed) if (p.part.shape === 'tact') { const on = nodes.map((n, i) => i).filter(i => p.legs.some(l => l.net === net && l.col === nodes[i].col && half(l.y) === nodes[i].h)); on.forEach(i => { parent[root(i)] = root(on[0]); }); }
      const rails = Object.keys(B.rails).filter(r => B.rails[r] === net && usedRail(r)), used = B.placed.some(p => p.legs.some(l => l.net === net && isRail(l.y)));
      const pinsHere = nodes.length + (used ? 1 : 0) + mine.length;
      if (rails.length && (pinsHere > 1 || used)) for (const r of rails) for (let k = 0; k < B.count; k++) node({ rail: r, board: k });
      if (nodes.length + mine.length < 2 && !(nodes.length === 0 && mine.length)) continue;
      const freeOf = n => n.rail ? 40 : B.free(n.col, n.h);
      // where a wire between two nodes would go
      const ends = (a, b) => {
        let best = null, bd = 1e9;
        if (a.rail && b.rail) {
          const ya = RAIL_Y[a.rail], yb = RAIL_Y[b.rail]; if (a.board !== b.board && a.rail !== b.rail) return null; if (Math.abs(a.board - b.board) > 1) return null;
          const c = B.b.cols; let x0, x1; if (a.board !== b.board) { const m = Math.max(a.board, b.board) * c; x0 = railCol(ya, a.board < b.board ? m - 1 : m + 2); x1 = railCol(yb, a.board < b.board ? m + 2 : m - 1); } else { x0 = x1 = 0; for (let x = (a.board + 1) * c; x > a.board * c; x--) if (B.railFree(x, ya) && B.railFree(x, yb)) { x0 = x1 = x; break; } }
          return x0 && x1 ? { a: { x: x0, y: ya }, b: { x: x1, y: yb }, d: -100 + (a.board !== b.board ? 0 : 5) } : null;
        }
        if (a.rail || b.rail) {
          const s = a.rail ? b : a, r = a.rail ? a : b, y = RAIL_Y[r.rail]; if (Math.floor((s.col - 1) / B.b.cols) !== r.board) return null;
          const x = railCol(y, s.col); if (!x || Math.floor((x - 1) / B.b.cols) !== r.board) return null;
          for (const ys of YS[s.h]) if (!B.used.has(K(s.col, ys))) { const d = Math.hypot(x - s.col, y - ys) + 40 * crosses(s.col, ys, x, y); if (d < bd) { bd = d; const S = { x: s.col, y: ys }, R = { x, y }; best = a.rail ? { a: R, b: S, d } : { a: S, b: R, d }; } }
          return best;
        }
        for (const ya of YS[a.h]) if (!B.used.has(K(a.col, ya))) for (const yb of YS[b.h]) if (!B.used.has(K(b.col, yb))) { const d = Math.hypot(B.x(a.col) - B.x(b.col), ya - yb) + (ya === yb ? 0 : 0.3) + 6 * crosses(a.col, ya, b.col, yb); if (d < bd) { bd = d; best = { a: { x: a.col, y: ya }, b: { x: b.col, y: yb }, d }; } }
        return best;
      };
      const hub = at => { for (let d = 0; d < B.cols; d++) for (const c of [at + d, at - d]) if (c >= 1 && c <= B.cols) for (const h of ['T', 'B']) if (!B.strip.has(h + c) && B.free(c, h) === 5) { B.strip.set(h + c, { net, n: 0, col: c, h }); return node({ col: c, h }); } return -1; };
      const groups = () => new Set(nodes.map((_, i) => root(i))).size;
      if (!nodes.length && hub(Math.min(B.cols, B.maxCol + 2)) < 0) return null;
      for (let guard = 0; groups() > 1; guard++) {
        if (guard > 400) return null;
        let best = null, bd = 1e9; const more = groups() > 2 || mine.length > 0, room = {};
        nodes.forEach((n, i) => { const r = root(i); room[r] = (room[r] || 0) + freeOf(n); });
        for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
          const ri = root(i), rj = root(j); if (ri === rj || !freeOf(nodes[i]) || !freeOf(nodes[j])) continue;
          if (more && room[ri] + room[rj] - 2 < 1) continue;
          if (!nodes[i].rail && !nodes[j].rail && Math.abs(nodes[i].col - nodes[j].col) - 1 > bd) continue;
          const e = ends(nodes[i], nodes[j]); if (e && e.d < bd) { bd = e.d; best = [i, j, e]; }
        }
        if (!best) { const c = nodes.find(n => !n.rail); if (hub(c ? c.col : 1) < 0) return null; continue; }
        const [i, j, e] = best; parent[root(i)] = root(j); add(net, e.a, e.b, nodes[i].rail && nodes[j].rail ? 'rail' : nodes[i].rail || nodes[j].rail ? 'supply' : 'signal');
      }
      // off-board leads: a hole in any strip or rail of the net
      for (const l of mine) {
        let spot = null;
        // a battery: + and − on the same side of the board when both rails are there
        const same = 'TB'.split('').find(s => l.part.pins.every(q => !q.net || !B.railNets.has(q.net) || B.sideHas(q.net, s))), r = nodes.find(n => n.rail && n.rail[0] === same) || nodes.find(n => n.rail); if (r) { const y = RAIL_Y[r.rail], x = railCol(y, 1); if (x) spot = { x, y }; }
        if (!spot) for (const n of nodes) if (!n.rail && B.free(n.col, n.h) > 0) { const ys = n.h === 'T' ? YS.T : YS.B.slice().reverse(); spot = { x: n.col, y: ys.find(y => !B.used.has(K(n.col, y))) }; if (B.free(n.col, n.h) > 1 || mine.indexOf(l) === mine.length - 1) break; }
        if (!spot) return null;
        // the last free hole of the net: go on from a new strip
        const roomy = nodes.reduce((s, n) => s + freeOf(n), 0);
        if (roomy < 2 && mine.indexOf(l) < mine.length - 1) { const i = hub(spot.x); if (i < 0) return null; const e = { x: nodes[i].col, y: YS[nodes[i].h][2] }; add(net, spot, e, 'signal'); spot = { x: nodes[i].col, y: YS[nodes[i].h].find(y => !B.used.has(K(nodes[i].col, y))) }; }
        take(spot.x, spot.y, l.part.ref); B.leads.push({ part: l.part, pin: l.pin, net, x: spot.x, y: spot.y });
      }
    }
    // a rail that only one wire reaches carries nothing: take that wire out (but keep one place to connect each supply)
    for (let again = true; again;) {
      again = false;
      const on = new Map(), id = (x, y) => y + '/' + Math.floor((x - 1) / B.b.cols), hit = (x, y, w, net) => { if (!isRail(y)) return; const k = id(x, y); if (!on.has(k)) on.set(k, { net, all: [] }); on.get(k).all.push(w); };
      for (const w of list) { hit(w.a.x, w.a.y, w, w.net); hit(w.b.x, w.b.y, w, w.net); } for (const p of B.placed) for (const l of p.legs) hit(l.col, l.y, null, l.net); for (const l of B.leads) hit(l.x, l.y, null, l.net);
      for (const [k, v] of on) {
        if (v.all.length !== 1 || !v.all[0]) continue;
        if (!B.leads.some(l => l.net === v.net) && ![...on].some(([q, u]) => q !== k && u.net === v.net)) continue;
        const w = v.all[0]; list.splice(list.indexOf(w), 1); B.used.delete(K(w.a.x, w.a.y)); B.used.delete(K(w.b.x, w.b.y)); again = true; break;
      }
    }
    B.wires = list; return true;
  }
  const score = B => B.wires.reduce((s, w) => s + 10 + w.len, 0) + B.maxCol * 1.2 + B.leads.length;

  // ---------- the whole layout ----------
  // D: the design. h: see partOf, plus isGround, isPower. o: { board: 'auto' | 'half' | 'full', seed, skip: { ref: true }, tries }   No clock is used: a design gives the same board on every computer.
  function layout(D, h, o = {}) {
    const net = {}; for (const [n, keys] of Object.entries(D.nets || {})) for (const k of keys) net[k] = n;
    const all = (D.components || []).filter(c => !(o.skip && o.skip[c.ref])).map(c => partOf(c, h, net)), parts = all.filter(p => p.shape !== 'none'), left = all.filter(p => p.shape === 'none').map(p => ({ ref: p.ref, value: p.value, why: p.why }));
    for (const c of D.components || []) if (o.skip && o.skip[c.ref]) left.push({ ref: c.ref, value: c.value || '', why: 'you left it out' });
    if (!parts.length) return { ok: false, error: (D.components || []).length ? 'No part of this design can go on a breadboard.' : 'The design has no parts yet. Draw the schematic first.', left, parts: [] };
    // rails: ground on both − rails, the busiest supply on the upper +, the second supply (or the same) on the lower +
    const count = {}; for (const p of parts) for (const q of p.pins.concat(p.leads || [])) if (q.net) count[q.net] = (count[q.net] || 0) + 1;
    const by = f => Object.keys(count).filter(f).sort((a, b) => count[b] - count[a] || (a < b ? -1 : 1)), gnd = by(h.isGround)[0] || null, pw = by(n => h.isPower(n) && !h.isGround(n) && !/REF/i.test(n) && !/^-/.test(n) && count[n] > 1);
    const rails = { 'T+': pw[0] || null, 'T-': gnd, 'B+': pw[1] && count[pw[1]] > 1 ? pw[1] : pw[0] || null, 'B-': gnd };
    const sizes = o.board === 'half' ? [['half', 1]] : o.board === 'full' ? [['full', 1], ['full', 2], ['full', 3], ['full', 4]] : [['half', 1], ['full', 1], ['full', 2], ['full', 3], ['full', 4]];
    const tries = o.tries || Math.max(6, Math.min(40, Math.round(600 / parts.length))); let best = null, bs = 1e18, seed = (o.seed || 1) * 7919;
    for (const [type, n] of sizes) {
      for (let k = 0; k < tries; k++) {
        const B = attempt(parts, type, n, rails, rng(seed + k * 104729), { gap: [2, 3, 1, 4, 5, 0, 6][k % 7], shuffle: k > 3 || (o.seed || 1) > 1, noise: k < 2 && (o.seed || 1) === 1 ? 0.01 : 1 + (k % 5) * 0.5 });
        if (B) { const s = score(B); if (s < bs) { bs = s; best = B; } }
        if (!best && k >= 6) break;
      }
      if (best) break;
    }
    if (!best) return { ok: false, error: o.board === 'half' ? 'The circuit does not fit a half-size breadboard. Choose a full-size one.' : 'The circuit does not fit four breadboards. Leave out parts that you do not need for the test.', left, parts };
    const B = best, L = { ok: true, type: B.type, count: B.count, board: B.b, cols: B.cols, rails, left, parts, placed: B.placed, wires: B.wires, leads: B.leads, x: c => B.x(c), hole: (x, y) => holeName(x, y, B.b, B.count) };
    // rails that nothing uses are not mentioned
    const usedY = new Set([...L.wires.flatMap(w => [w.a.y, w.b.y]), ...L.placed.flatMap(p => p.legs.map(l => l.y)), ...L.leads.map(l => l.y)]);
    for (const k of Object.keys(rails)) if (!usedY.has(RAIL_Y[k])) rails[k] = null;
    for (const w of L.wires) w.color = wireColor(w.net, h, L);
    L.check = verify(L, D, { skip: o.skip }); L.notes = notes(L, D, h); L.steps = steps(L, h);
    return L;
  }
  const HUES = ['#f2c230', '#2f7de1', '#25a55b', '#f08a24', '#8d5bd6', '#e8e8e8', '#23b5c4', '#d94f9b', '#7a5230', '#8f9aa8'];
  function wireColor(net, h, L) {
    if (h.isGround(net)) return '#23262b'; if (net === L.rails['T+']) return '#e0322d'; if (net === L.rails['B+']) return '#f2622b';
    const names = [...new Set(L.wires.map(w => w.net))].filter(n => !h.isGround(n) && n !== L.rails['T+'] && n !== L.rails['B+']); return HUES[Math.max(0, names.indexOf(net)) % HUES.length];
  }

  // ---------- check ----------
  // The board as metal: five holes of a strip are one piece, a rail is one piece per board. Wires, and legs that are
  // plugged in, join pieces. Every pin of the schematic must be on one piece per net, and no piece may carry two nets.
  function verify(L, D, o = {}) {
    const up = new Map(), find = a => { if (!up.has(a)) up.set(a, a); while (up.get(a) !== a) a = up.get(a); return a; }, join = (a, b) => { up.set(find(a), find(b)); };
    const metal = (x, y) => y < 0 || y > 11 ? 'rail' + y + '/' + Math.floor((x - 1) / L.board.cols) : 'strip' + (y < 6 ? 'U' : 'L') + x;
    const opens = [], shorts = [], bad = [], holes = new Map();
    const plug = (x, y, who) => { const k = x + ',' + y; if (holes.has(k)) bad.push(`${who} and ${holes.get(k)} are in the same hole ${L.hole(x, y)}`); holes.set(k, who); if (x < 1 || x > L.cols || !(y in ROWS) && !Object.values(RAIL_Y).includes(y)) bad.push(`${who} is not in a hole`); if (!(y in ROWS) && !railHole(L.board, (x - 1) % L.board.cols + 1)) bad.push(`${who}: the rail has no hole in column ${x}`); };
    for (const w of L.wires) { plug(w.a.x, w.a.y, 'a wire'); plug(w.b.x, w.b.y, 'a wire'); join(metal(w.a.x, w.a.y), metal(w.b.x, w.b.y)); }
    const at = new Map();
    const pin = (key, x, y) => { const m = metal(x, y); if (at.has(key)) at.get(key).push(m); else at.set(key, [m]); };
    for (const p of L.placed) for (const l of p.legs) { plug(l.col, l.y, p.part.ref); if (l.pin.num !== '') pin(p.part.ref + '.' + l.pin.num, l.col, l.y); }
    for (const l of L.leads) { plug(l.x, l.y, 'the lead of ' + l.part.ref); pin(l.part.ref + '.' + l.pin.num, l.x, l.y); }
    // legs of one pin are joined inside the part (a push button has two legs per side)
    for (const ms of at.values()) for (const m of ms) join(ms[0], m);
    const out = new Set(L.left.map(x => x.ref)), owner = new Map(), net = {}; let pins = 0;
    for (const [n, keys] of Object.entries(D.nets || {})) {
      const here = []; for (const k of keys) { net[k] = n; const ref = k.slice(0, k.lastIndexOf('.')); if (out.has(ref)) continue; if (at.has(k)) { here.push(k); pins++; } else if (!sameNet(L, ref, k, n)) opens.push(`${k} (${n}) is not on the board`); }
      const g = new Map(); for (const k of here) { const r = find(at.get(k)[0]); if (!g.has(r)) g.set(r, []); g.get(r).push(k); }
      if (g.size > 1) opens.push(`${n} is in ${g.size} pieces: ${[...g.values()].map(v => v.slice(0, 3).join(' ')).join(' | ')}`);
      for (const r of g.keys()) { if (owner.has(r) && owner.get(r) !== n) shorts.push(`${n} touches ${owner.get(r)}`); owner.set(r, n); }
    }
    // a pin that is on no net must not touch one
    for (const [k, ms] of at) if (!net[k] && owner.has(find(ms[0]))) shorts.push(`${k} is not connected in the schematic but touches ${owner.get(find(ms[0]))}`);
    return { ok: !opens.length && !shorts.length && !bad.length, opens, shorts, bad, pins, nets: Object.keys(D.nets || {}).length };
  }
  // a pad that is not brought out counts as connected when the same part has the net on another pin
  function sameNet(L, ref, key, n) { const p = L.parts.find(q => q.ref === ref), on = p && L.placed.find(q => q.part === p); return !!on && (p.covered || []).includes(key.slice(ref.length + 1)) && on.legs.some(l => l.net === n); }

  // ---------- what to know before building ----------
  function notes(L, D, h) {
    const out = [], txt = (D.components || []).map(c => [c.ref, h.partText(c) || '']);
    const mhz = txt.map(([r, t]) => { const m = [...t.matchAll(/(\d+(?:\.\d+)?)\s*MHz/gi)].map(x => +x[1]).filter(v => v >= 20 && !/@\s*100 ?MHz/i.test(t)); return m.length ? [r, Math.max(...m)] : /LTC6905|AD8310|SA6?12|\bRF\b/i.test(t) ? [r, 0] : null; }).filter(Boolean);
    if (mhz.length) out.push(`Fast signals (${mhz.slice(0, 4).map(m => m[0] + (m[1] ? ' ' + m[1] + ' MHz' : '')).join(', ')}): the strips of a breadboard add a few pF each and long wires pick up noise. Above about 10 MHz the circuit can behave differently from a PCB.`);
    const sub = L.parts.filter(p => /through-hole part closest/.test(p.note)); if (sub.length) out.push('Different part: ' + sub.map(p => p.ref + ': ' + p.note).join(' ') + ' Check that its current and voltage are enough.');
    const three = L.parts.filter(p => p.kind === 'to92' || p.kind === 'to220'); if (three.length) out.push(`Compare the leg order of ${three.map(p => p.ref).join(', ')} with the datasheet of the part you bought: makers differ.`);
    if (L.type === 'full') out.push('Some full-size breadboards have rails that are split in the middle (the red and blue lines have a gap). If yours are, join the two halves with short wires.');
    const other = Object.keys(D.nets || {}).filter(n => h.isPower(n) && !Object.values(L.rails).includes(n) && L.wires.some(w => w.net === n)); if (other.length) out.push(`Supply nets without a rail of their own: ${other.join(', ')}. They run on strips and wires.`);
    return out;
  }

  // ---------- build steps ----------
  function steps(L, h) {
    const S = [], hole = L.hole, vh = h.railVolts || (() => null), byX = (a, b) => Math.min(...a.legs.map(l => l.col)) - Math.min(...b.legs.map(l => l.col));
    const say = (group, title, text, more) => S.push(Object.assign({ group, title, text: text.filter(Boolean) }, more));
    const rail = r => `${RAIL_NAME[r]} rail = ${L.rails[r]}`;
    say('Prepare', 'Lay out the board', [`Put ${L.count > 1 ? L.count + ' ' + L.board.name.replace('breadboard', 'breadboards') + ' in a row' : 'a ' + L.board.name} in front of you, column 1 on the left and row a nearest to you.`,
      Object.values(L.rails).some(Boolean) ? 'The supply rails will carry: ' + Object.keys(L.rails).filter(r => L.rails[r]).map(rail).join(', ') + '.' : '', 'Keep the power off until the last step.'], { kind: 'note' });
    const W = (w, group) => say(group, `Wire ${hole(w.a.x, w.a.y)} → ${hole(w.b.x, w.b.y)}`, [`From ${hole(w.a.x, w.a.y)} to ${hole(w.b.x, w.b.y)}.`, `Net ${w.net}. About ${Math.max(1, Math.round(w.len * 0.254 + 1))} cm of wire.`], { kind: 'wire', wire: w });
    const leg = l => `pin ${l.pin.num}${l.pin.name && l.pin.name !== l.pin.num ? ' (' + l.pin.name + ')' : ''} in ${hole(l.col, l.y)}`;
    const big = L.placed.filter(p => p.part.shape === 'dip').sort(byX), tact = L.placed.filter(p => p.part.shape === 'tact').sort(byX);
    for (const p of big) {
      const one = p.legs.find(l => l.pin.num === '1') || p.legs.filter(l => l.pin.num).sort((a, b) => a.col - b.col)[0], mod = p.part.kind === 'module';
      say('Chips and modules', `Place ${p.part.ref}, ${p.part.value}`, [p.part.buy + '.', `Put it across the channel with ${leg(one)}${mod ? '' : `. The notch or dot points to the ${p.body.turned ? 'right' : 'left'}`}.`, 'Press it down evenly until it sits flat.', p.part.note], { kind: 'part', ref: p.part.ref });
    }
    L.wires.filter(w => w.why === 'rail').forEach(w => W(w, 'Supply wires')); L.wires.filter(w => w.why === 'supply').sort((a, b) => a.a.x - b.a.x).forEach(w => W(w, 'Supply wires'));
    const low = { resistor: 1, diode: 2, inductor: 2, fuse: 2, two: 2, capacitor: 3, crystal: 4, led: 5, to92: 6, breakout: 6, electrolytic: 7, pot: 7, header: 8, buzzer: 8, to220: 9 };
    const small = L.placed.filter(p => p.part.shape === 'two' || p.part.shape === 'sip').sort((a, b) => (low[a.part.kind] || 5) - (low[b.part.kind] || 5) || byX(a, b));
    const smallStep = p => {
      const q = p.part, pol = q.polar, t = q.shape === 'two' ? [pol ? `The ${pol[0] === '+' ? '+ leg' : pol[0]} goes in ${hole(p.legs[0].col, p.legs[0].y)}, the ${pol[1] === '−' ? '− leg' : pol[1]} in ${hole(p.legs[1].col, p.legs[1].y)}.` : `One leg in ${hole(p.legs[0].col, p.legs[0].y)}, the other in ${hole(p.legs[1].col, p.legs[1].y)}. Either way round works.`]
        : [p.legs.map(leg).join('; ') + '.'];
      say(q.shape === 'two' ? 'Small parts' : 'Parts in a row', `Place ${q.ref}${q.value ? ', ' + q.value : ''}`, [q.buy + '.', q.kind === 'resistor' && q.look ? `Colour bands: ${q.look}.` : q.look ? q.look[0].toUpperCase() + q.look.slice(1) + '.' : ''].concat(t, [q.note]), { kind: 'part', ref: q.ref });
    };
    small.filter(p => p.part.shape === 'two').forEach(smallStep);
    for (const p of tact) say('Small parts', `Place ${p.part.ref}, push button`, ['Put it across the channel: ' + p.legs.filter(l => l.y === 7).map(l => `${hole(l.col, 4)} and ${hole(l.col, 7)} are side ${l.pin.num}`).join(', ') + '.', 'If the button is always on, turn it by a quarter turn.'], { kind: 'part', ref: p.part.ref });
    small.filter(p => p.part.shape === 'sip').forEach(smallStep);
    L.wires.filter(w => w.why === 'signal').sort((a, b) => Math.min(a.a.x, a.b.x) - Math.min(b.a.x, b.b.x)).forEach(w => W(w, 'Signal wires'));
    const off = new Map(); for (const l of L.leads) { if (!off.has(l.part)) off.set(l.part, []); off.get(l.part).push(l); }
    const last = p => p.kind === 'battery' ? 1 : 0;
    const outs = [...off].sort((a, b) => last(a[0]) - last(b[0]));
    const offStep = ([p, ls]) => say(p.kind === 'battery' ? 'Power' : 'Parts beside the board', p.shape === 'off' ? `Connect ${p.ref}${p.value ? ', ' + p.value : ''}` : `Connect the extra pads of ${p.ref}`, [p.shape === 'off' ? p.buy + '.' : '', ls.map(l => `${l.pin.name === l.pin.num ? 'pin ' + l.pin.num : l.pin.name} to ${hole(l.x, l.y)}`).join('; ') + '.', p.shape === 'off' && p.kind !== 'battery' ? p.note : ''], { kind: 'lead', ref: p.ref });
    outs.filter(x => !last(x[0])).forEach(offStep);
    const v = [...new Set(Object.values(L.rails))].filter(n => n && !h.isGround(n)).map(n => { const x = vh(n); return x == null ? n : `${n} (${x} V)`; }), gnd = L.rails['T-'] || L.rails['B-'];
    say('Power', 'Check before you switch on', [gnd && v.length ? `With a multimeter in beep mode: no beep between ${gnd} and ${v.join(', ')}.` : 'Compare every wire with the picture once more.', 'Chips: notch or pin 1 on the correct side. LEDs, diodes and electrolytic capacitors: the right way round.', outs.some(x => last(x[0])) ? '' : v.length ? `Then connect the supply: ${v.join(', ')} to the red rail shown, minus to ${gnd || 'ground'}. Set a current limit if your supply has one.` : '', 'If a part gets hot, disconnect the power at once.'], { kind: 'check' });
    outs.filter(x => last(x[0])).forEach(offStep);
    S.forEach((s, i) => { s.n = i + 1; }); return S;
  }
  // what to buy: [{ qty, what, refs }]
  function shopping(L) {
    const m = new Map(), put = (what, ref) => { if (!m.has(what)) m.set(what, { qty: 0, what, refs: [] }); const e = m.get(what); e.qty++; if (ref) e.refs.push(ref); };
    for (let i = 0; i < L.count; i++) put(L.board.name[0].toUpperCase() + L.board.name.slice(1)); for (const p of L.parts) put(p.buy, p.ref);
    const list = [...m.values()]; if (L.wires.length) list.push({ qty: L.wires.length, what: 'Jumper wires, longest ' + Math.ceil(Math.max(...L.wires.map(w => w.len)) * 0.254 + 1) + ' cm', refs: [] });
    return list;
  }

  return { partOf, layout, verify, steps, shopping, bands, holeName, railHole, BOARDS, ROWS, RAIL_Y, RAIL_NAME, YS };
})();
if (typeof module !== 'undefined') module.exports = BreadCore;
