'use strict';
// SimPilot: circuit simulation of the open design.
// The schematic is turned into a circuit for the solver in js/simcore.js (the method SPICE uses): resistors,
// capacitors, inductors, diodes, LEDs, transistors, op-amps and regulators are simulated with simple models; every
// other IC is left out (its pins stay open) and can be given a supply current. Three questions are answered:
//   Operating point     the voltage of every net and the current of every supply rail
//   Frequency response  gain and phase from an input net to an output net, with the corner frequencies
//   Time response       a sine, a step or the supplies switching on, as waveforms
// The same circuit can be saved as a SPICE netlist (.cir) for ngspice or LTspice.
// SimPilot.build() is a pure function of the design (tested in tools/test_simpilot.mjs); open() is the screen.
const SimPilot = (() => {
  // ---------- models ----------
  // op-amps: gbw Hz, iq A per amplifier, hHi / hLo: how close the output gets to the rails (V)
  const OPAMPS = [
    [/MCP600[1-9]|MCP6L0/i, { label: 'MCP600x', gbw: 1e6, iq: 100e-6, hHi: 0.025, hLo: 0.025 }], [/MCP602[1-4]/i, { label: 'MCP602x', gbw: 10e6, iq: 1e-3, hHi: 0.02, hLo: 0.02 }],
    [/MCP604[1-4]/i, { label: 'MCP604x', gbw: 14e3, iq: 0.6e-6, hHi: 0.01, hLo: 0.01 }], [/LMV3(21|58|24)/i, { label: 'LMV3xx', gbw: 1e6, iq: 130e-6, hHi: 0.1, hLo: 0.07 }],
    [/TLV900[1-4]/i, { label: 'TLV900x', gbw: 1e6, iq: 60e-6, hHi: 0.02, hLo: 0.02 }], [/TLV906[1-4]/i, { label: 'TLV906x', gbw: 10e6, iq: 540e-6, hHi: 0.02, hLo: 0.02 }],
    [/OPA[24]?333/i, { label: 'OPA333', gbw: 350e3, iq: 17e-6, vos: 2e-6, hHi: 0.03, hLo: 0.03 }], [/OPA[24]?340/i, { label: 'OPA340', gbw: 5.5e6, iq: 750e-6, hHi: 0.005, hLo: 0.005 }],
    [/OPA[24]?134/i, { label: 'OPA134', gbw: 8e6, iq: 4e-3, hHi: 2, hLo: 2 }], [/AD860[5-8]/i, { label: 'AD860x', gbw: 10e6, iq: 1e-3, hHi: 0.03, hLo: 0.03 }],
    [/TSV91[1-4]/i, { label: 'TSV91x', gbw: 8e6, iq: 800e-6, hHi: 0.04, hLo: 0.04 }], [/LM[23]58|LM[23]24|LM2904|LM2902/i, { label: 'LM358 / LM324', gbw: 1e6, iq: 500e-6, hHi: 1.5, hLo: 0.02 }],
    [/TL0[678][124]/i, { label: 'TL07x / TL08x', gbw: 3e6, iq: 1.4e-3, hHi: 1.5, hLo: 1.5 }], [/NE5532|NE5534/i, { label: 'NE5532', gbw: 10e6, iq: 4e-3, hHi: 2, hLo: 2 }],
    [/LM741|UA741/i, { label: '741', gbw: 1e6, iq: 1.7e-3, hHi: 2, hLo: 2 }], [/MAX4466|MAX44(6[5-9])/i, { label: 'MAX4466', gbw: 600e3, iq: 24e-6, hHi: 0.05, hLo: 0.05 }],
  ];
  const GENERIC_OP = { label: 'general op-amp (1 MHz, rail to rail)', gbw: 1e6, iq: 100e-6, hHi: 0.03, hLo: 0.03 };
  // regulators: dropout V, iq A, switching (eff)
  const REGS = [
    [/AMS1117|LM1117|LD1117|NCP1117/i, { label: '1117 LDO', dropout: 1.1, iq: 5e-3 }], [/AP2112|AP2114/i, { label: 'AP2112', dropout: 0.25, iq: 55e-6 }],
    [/MCP170[0-3]/i, { label: 'MCP170x', dropout: 0.18, iq: 2e-6 }], [/XC6206|XC6220/i, { label: 'XC6206', dropout: 0.25, iq: 1e-6 }], [/RT9013|RT9080/i, { label: 'RT9013', dropout: 0.25, iq: 25e-6 }],
    [/ME6211|ME6206/i, { label: 'ME6211', dropout: 0.1, iq: 40e-6 }], [/TPS7A0[2-5]/i, { label: 'TPS7A0x', dropout: 0.2, iq: 25e-9 }], [/MIC5219|MIC5205|MIC5504/i, { label: 'MIC52xx', dropout: 0.3, iq: 80e-6 }],
    [/LP2985|LP5907|TLV70[0-9]|TLV73[0-9]/i, { label: 'small LDO', dropout: 0.25, iq: 30e-6 }], [/HT73\d\d|HT75\d\d/i, { label: 'HT73xx', dropout: 0.1, iq: 2.5e-6 }],
    [/78[LM]?\d\d|LM78\d\d/i, { label: '78xx', dropout: 2, iq: 4e-3 }], [/TPS6(2|3)\d+|MP1584|MP2307|LM2596|AP3\d\d\d|TLV62\d+|SY8\d+|RT8\d+|XL\d{4}|MT3608|TPS61\d+/i, { label: 'switching converter', dropout: 0.3, iq: 30e-6, eff: 0.88 }],
  ];
  const GENERIC_REG = { label: 'general LDO', dropout: 0.25, iq: 50e-6 };
  const DIODES = { diode: { is: 2.5e-9, nf: 1.75 }, schottky: { is: 1e-6, nf: 1.05 }, zener: { is: 1e-14, nf: 1 } };
  // LEDs by colour: a forward voltage at 5 mA of about 1.85 (red), 2.0 (yellow / green), 2.9 (blue / white)
  const LEDS = [[/blue|white|uv|RGB|WS28/i, { is: 4e-27, nf: 2 }], [/green|yellow|orange|amber/i, { is: 6e-20, nf: 2 }], [/.*/, { is: 1.1e-18, nf: 2 }]];
  const RATING = [[/0201/, 0.05], [/0402/, 0.0625], [/0603/, 0.1], [/0805/, 0.125], [/1206/, 0.25], [/1210/, 0.5], [/2010/, 0.75], [/2512/, 1]];
  const RAIL_GUESS = [[/^V?BAT/i, 3.7], [/^VBUS|^USB/i, 5], [/^VIN$/i, 5], [/^V(CC|DD)$|^AV(CC|DD)$|^DVDD$/i, 3.3], [/^VSYS$/i, 3.7]];

  const find = (tab, text) => { for (const [re, m] of tab) if (re.test(text)) return m; return null; };
  const up = s => String(s || '').toUpperCase().replace(/\s+/g, '');
  // the output voltage a regulator is made for: from its name (AMS1117-3.3, XC6206P332, 7805) or its output net (+3V3)
  function regVolts(text, outNet, railVolts) {
    const t = String(text || '');
    let m = /[-_ ](\d\.\d)\s*V?\b/.exec(t) || /[-_ ](\d)V(\d)\b/i.exec(t); if (m) return m[2] != null ? parseFloat(m[1] + '.' + m[2]) : parseFloat(m[1]);
    m = /P(\d)(\d)2/.exec(t); if (m) return parseFloat(m[1] + '.' + m[2]);                    // XC6206P332
    m = /78[LM]?(\d\d)(?!\d)/i.exec(t); if (m && +m[1] >= 5 && +m[1] <= 24) return +m[1];
    m = /-(\d\d)\b/.exec(t); if (m && +m[1] >= 12 && +m[1] <= 50) return +m[1] / 10;           // MCP1700-33
    const v = railVolts(outNet); return v != null ? v : null;
  }
  function zenerVolts(text) { let m = /(\d+)V(\d)/i.exec(text); if (m) return parseFloat(m[1] + '.' + m[2]); m = /(\d+(?:\.\d+)?)\s*V/i.exec(text); return m ? parseFloat(m[1]) : 5.1; }

  // ---------- schematic → circuit ----------
  // h: { pins(c), partText(c), parseValue(v), railVolts(net), isGround(net), isPower(net) }
  // setup: { rails: { net: volts }, input: { net, amp, freq, offset, rs }, pot: { ref: 0..1 }, closed: { ref: true }, models: { ref: { kind, ... } }, skip: { ref: true } }
  // mode: 'op' | 'ac' | 'sine' | 'step' | 'power' (the supplies ramp up from 0)
  function build(design, h, setup = {}, mode = 'op') {
    const els = [], notes = [], parts = [], idx = {}, S = design, M = setup.models || {};
    for (const [n, keys] of Object.entries(S.nets || {})) for (const k of keys) idx[k] = n;
    const node = (c, num) => { const n = idx[c.ref + '.' + num]; return n == null ? '~' + c.ref + '.' + num : h.isGround(n) ? '0' : n; };
    const byName = (c, ...names) => { const ps = h.pins(c), want = names.map(up); const p = ps.find(p => want.includes(up(p.name))) || ps.find(p => want.some(w => up(p.name).split(/[\/_,()]/).includes(w))); return p ? node(c, p.num) : null; };
    const two = c => { const ps = h.pins(c); return ps.length >= 2 ? [node(c, ps[0].num), node(c, ps[1].num)] : null; };
    const part = (c, how, extra) => { parts.push(Object.assign({ ref: c.ref, value: c.value || '', how }, extra || {})); };
    const regOut = new Set();
    for (const c of S.components || []) {
      const text = h.partText(c), m = M[c.ref] || {};
      if ((setup.skip || {})[c.ref]) { part(c, 'left out', { kind: 'skip' }); continue; }
      const t = c.type;
      if (t === 'resistor' || t === 'fuse') {
        const ab = two(c), r = t === 'fuse' ? 0.05 : h.parseValue(c.value);
        if (!ab) continue;
        if (!isFinite(r)) { notes.push(`${c.ref}: the value “${c.value}” is not a resistance. It is left out.`); part(c, 'value not understood', { kind: 'bad' }); continue; }
        els.push({ t: 'R', n: c.ref, a: ab[0], b: ab[1], r: Math.max(r, 1e-3), fp: c.footprint }); part(c, t === 'fuse' ? 'fuse: 0.05 Ω' : 'resistor', { kind: 'R' });
      } else if (t === 'capacitor' || t === 'capacitor_polarized') {
        const ab = two(c), v = h.parseValue(c.value); if (!ab) continue;
        if (!isFinite(v) || v <= 0) { notes.push(`${c.ref}: the value “${c.value}” is not a capacitance. It is left out.`); part(c, 'value not understood', { kind: 'bad' }); continue; }
        els.push({ t: 'C', n: c.ref, a: ab[0], b: ab[1], c: v }); part(c, 'capacitor', { kind: 'C' });
      } else if (t === 'inductor') {
        const ab = two(c); let v = h.parseValue(c.value); if (!ab) continue;
        if (/bead|ferrite|@|Ω|ohm/i.test(c.value || '')) { els.push({ t: 'R', n: c.ref, a: ab[0], b: ab[1], r: 0.2 }); part(c, 'ferrite bead: 0.2 Ω at DC', { kind: 'R' }); continue; }
        if (!isFinite(v) || v <= 0) { notes.push(`${c.ref}: the value “${c.value}” is not an inductance. It is left out.`); part(c, 'value not understood', { kind: 'bad' }); continue; }
        els.push({ t: 'L', n: c.ref, a: ab[0], b: ab[1], l: v }); part(c, 'inductor', { kind: 'L' });
      } else if (t === 'potentiometer') {
        const a = byName(c, '1'), w = byName(c, 'W', '2'), b = byName(c, '3'), r = h.parseValue(c.value), pos = Math.min(0.999, Math.max(0.001, (setup.pot || {})[c.ref] == null ? 0.5 : +(setup.pot || {})[c.ref]));
        if (!isFinite(r) || !a || !w || !b) continue;
        els.push({ t: 'R', n: c.ref + 'a', a, b: w, r: r * pos }, { t: 'R', n: c.ref + 'b', a: w, b, r: r * (1 - pos) }); part(c, 'potentiometer at ' + Math.round(pos * 100) + '%', { kind: 'pot', pos });
      } else if (t === 'diode' || t === 'schottky' || t === 'zener' || t === 'led') {
        const a = byName(c, 'A', '+', 'ANODE'), k = byName(c, 'K', 'C', '-', 'CATHODE'); if (!a || !k) continue;
        const d = t === 'led' ? find(LEDS, text) : DIODES[t], e = Object.assign({ t: 'D', n: c.ref, a, k }, d);
        if (t === 'zener') { e.bv = zenerVolts(c.value || text); e.ibv = 5e-3; }
        els.push(e); part(c, t === 'led' ? 'LED' : t === 'zener' ? 'Zener ' + e.bv + ' V' : t === 'schottky' ? 'Schottky diode' : 'diode', { kind: 'D' });
      } else if (t === 'npn' || t === 'pnp') {
        const C = byName(c, 'C'), B = byName(c, 'B'), E = byName(c, 'E'); if (!C || !B || !E) continue;
        els.push({ t: 'Q', n: c.ref, c: C, b: B, e: E, pnp: t === 'pnp', bf: +m.bf || 200 }); part(c, (t === 'pnp' ? 'PNP' : 'NPN') + ' transistor, gain ' + (+m.bf || 200), { kind: 'Q' });
      } else if (t === 'nmos' || t === 'pmos') {
        const D = byName(c, 'D'), G = byName(c, 'G'), Sx = byName(c, 'S'); if (!D || !G || !Sx) continue;
        els.push({ t: 'M', n: c.ref, d: D, g: G, s: Sx, pmos: t === 'pmos', vt: +m.vt || 1.5, kp: +m.kp || 0.5 }); part(c, (t === 'pmos' ? 'P' : 'N') + '-MOSFET, threshold ' + (+m.vt || 1.5) + ' V', { kind: 'M' });
      } else if (t === 'switch') {
        const ab = two(c); if (!ab) continue; const on = !!(setup.closed || {})[c.ref];
        if (on) els.push({ t: 'R', n: c.ref, a: ab[0], b: ab[1], r: 0.05 }); part(c, on ? 'switch: closed' : 'switch: open', { kind: 'switch', on });
      } else if (t === 'battery') {
        const p = byName(c, '+'), n = byName(c, '-'); if (!p || !n) continue; let v = h.parseValue(String(c.value || '').replace(/V.*$/i, '')); if (!isFinite(v) || v <= 0 || v > 60) v = 3.7;
        els.push({ t: 'V', n: 'V' + c.ref, p, m: n, dc: v, supply: c.ref }); part(c, 'battery ' + v + ' V', { kind: 'V' });
      } else if (t === 'crystal' || t === 'connector' || t === 'buzzer') { part(c, t === 'connector' ? 'connector: its pins are the outside world' : 'not simulated', { kind: 'none' }); }
      else {
        // an op-amp, a regulator or another IC: by its kind, the part text and the pin names
        const ps = h.pins(c), names = ps.map(p => up(p.name));
        const hasOp = names.some(n => /^(\d?IN[A-D1-4]?\+[A-D1-4]?|\+IN[A-D]?\d?|INP\d?|[A-D]?IN\+|NONINV\w*|\+)$/.test(n)) && names.some(n => /OUT/.test(n));
        const hasReg = names.some(n => /^(V?IN|VI|INPUT)$/.test(n)) && names.some(n => /^(V?OUT|VO|OUTPUT)$/.test(n));
        const kind = m.kind || (t === 'opamp' || (find(OPAMPS, text) && hasOp) || (hasOp && !hasReg && /op[- ]?amp|operational|amplifier/i.test(text)) ? 'opamp' : t === 'regulator' || (hasReg && (find(REGS, text) || /regulator|LDO|converter|buck|boost/i.test(text))) ? 'reg' : 'ic');
        if (kind === 'opamp') {
          const base = Object.assign({}, find(OPAMPS, text) || GENERIC_OP, m.gbw ? { gbw: +m.gbw } : {}, m.iq != null && m.iq !== '' ? { iq: +m.iq } : {});
          const pin = re => { const p = ps.find(p => re.test(up(p.name))); return p ? node(c, p.num) : null; };
          const vp = pin(/^(V\+|VCC\+?|VDD|V\+\/VCC|VS\+|AVDD|VCC)$/) || pin(/^V(CC|DD|S)?\+?$/), vn = pin(/^(V-|VEE|VSS|GND|VCC-|VS-|AGND)$/) || '0';
          // the amplifiers of the package: OUT / IN+ / IN- with the same letter or number (single: no mark)
          const chans = new Map();
          for (const p of ps) {
            const n = up(p.name).replace(/−/g, '-');
            if (/^(V\+|V-|VCC[+-]?|VDD|VSS|VEE|VS[+-]|GND|AGND|NC|N\.C\.)$/.test(n)) continue;
            const role = /OUT/.test(n) ? 'out' : /NONINV|INP|IN.?\+|\+.?IN|^\+$/.test(n) ? 'inp' : /INV|INN|IN.?-|-.?IN|^-$/.test(n) ? 'inn' : null; if (!role) continue;
            const key = n.replace(/NONINV|INV|OUT(PUT)?|INP(UT)?|INN|IN|[+\-_ ]/g, '');     // what is left names the amplifier: A, B, 1, 2 or nothing
            if (!chans.has(key)) chans.set(key, {}); chans.get(key)[role] = node(c, p.num);
          }
          let made = 0;
          for (const [key, ch] of chans) if (ch.inp && ch.inn && ch.out && vp) {
            els.push({ t: 'OP', n: c.ref + (chans.size > 1 ? key : ''), inp: ch.inp, inn: ch.inn, out: ch.out, vp, vn, a0: 1e5, gbw: base.gbw, iq: base.iq, vos: base.vos || 0, headHi: base.hHi, headLo: base.hLo, rout: 50, part: c.ref }); made++;
          }
          if (made) part(c, `op-amp${made > 1 ? ' ×' + made : ''}: ${base.label}`, { kind: 'opamp', gbw: base.gbw, iq: base.iq, label: base.label });
          else { notes.push(`${c.ref} looks like an op-amp but its pins (IN+, IN-, OUT, V+) were not all found. It is left out.`); part(c, 'op-amp pins not found', { kind: 'ic', ima: +m.ima || 0 }); }
        } else if (kind === 'reg') {
          const vin = byName(c, 'IN', 'VIN', 'VI', 'INPUT'), out = byName(c, 'OUT', 'VOUT', 'VO', 'OUTPUT'), gnd = byName(c, 'GND', 'VSS', 'ADJ', 'AGND', 'PGND') || '0';
          const base = Object.assign({}, find(REGS, text) || GENERIC_REG), outNet = out && out[0] !== '~' ? out : null;
          const vset = +m.vset || regVolts(text, outNet, h.railVolts) || 3.3;
          if (vin && out) {
            els.push({ t: 'REG', n: c.ref, vin, out, gnd, vset, dropout: m.dropout != null && m.dropout !== '' ? +m.dropout : base.dropout, iq: m.iq != null && m.iq !== '' ? +m.iq : base.iq, rout: 0.2, eff: base.eff || 0, tss: mode === 'power' ? 2e-4 : 0 });
            regOut.add(out); part(c, `regulator ${vset} V: ${base.label}`, { kind: 'reg', vset, iq: base.iq, dropout: base.dropout });
            const en = byName(c, 'EN', 'CE', 'SHDN', 'ON'); if (en && en[0] === '~') notes.push(`${c.ref}: the enable pin is not connected in the schematic.`);
          } else { notes.push(`${c.ref} looks like a regulator but IN and OUT were not found. It is left out.`); part(c, 'regulator pins not found', { kind: 'ic', ima: +m.ima || 0 }); }
        } else {
          // any other IC: not simulated; a supply current can be given so that the rail currents are right
          const ima = +m.ima || 0, vp = byName(c, 'VDD', 'VCC', '3V3', '3.3V', 'VIN', 'VBAT', 'V+', 'AVDD', 'DVDD', 'VDDIO', '5V'), gn = byName(c, 'GND', 'VSS', 'AGND', 'DGND', 'V-') || '0';
          if (ima > 0 && vp) els.push({ t: 'I', n: 'I' + c.ref, a: vp, b: gn, i: ima / 1000 });
          part(c, 'not simulated: its pins are open' + (ima > 0 ? `, draws ${ima} mA` : ''), { kind: 'ic', ima, hasSupply: !!vp });
        }
      }
    }
    // supplies: every power net that no regulator output or battery already drives
    const driven = new Set(els.filter(e => e.t === 'V').flatMap(e => [e.p, e.m])), rails = [], ramp = mode === 'power';
    const nets = Object.keys(S.nets || {});
    for (const n of nets) {
      if (h.isGround(n) || !h.isPower(n) || regOut.has(n) || driven.has(n)) continue;
      const set = (setup.rails || {})[n], guess = h.railVolts(n), g2 = find(RAIL_GUESS, n);
      const v = set != null && set !== '' ? +set : guess != null ? guess : g2 != null ? g2 : null;
      rails.push({ net: n, volts: v, guessed: !(set != null && set !== '') && guess == null });
      if (v == null || !isFinite(v)) continue;      // no voltage known: the circuit itself may make it (a reference from a divider)
      els.push({ t: 'V', n: 'V_' + n, p: n, m: '0', dc: v, supply: n, wave: ramp ? { type: 'ramp', v1: 0, v2: v, time: +(setup.rampMs || 1) / 1000 } : null });
    }
    for (const n of regOut) rails.push({ net: n, volts: null, regulated: true });
    // the input signal: a source behind a series resistance on the chosen net
    const inp = setup.input || {};
    if (inp.net && (mode === 'ac' || mode === 'sine' || mode === 'step' || mode === 'op')) {
      const net = h.isGround(inp.net) ? null : inp.net, off = +inp.offset || 0, amp = +inp.amp || 0.001, f = +inp.freq || 10;
      if (net && !els.some(e => e.t === 'V' && e.p === net)) {
        const e = { t: 'V', n: 'VSIG', p: '~sig', m: '0', dc: off, ac: 1, signal: true };
        if (mode === 'sine') e.wave = { type: 'sine', offset: off, amp, freq: f };
        if (mode === 'step') e.wave = { type: 'pulse', v1: off, v2: off + amp, delay: +inp.delay || 0, rise: 1e-7 };
        els.push(e, { t: 'R', n: 'RSIG', a: '~sig', b: net, r: Math.max(+inp.rs || 0, 1e-3) });
      } else if (net) notes.push(`The input net ${net} is a supply. Choose a signal net.`);
    }
    if (!els.some(e => e.t === 'V')) notes.push('The design has no supply the simulation can use. Name a net +3V3, +5V or VBAT, or add a battery.');
    return { ckt: { els }, parts, notes, rails, nets: nets.filter(n => !h.isGround(n)) };
  }

  // ---------- as in LTspice: a DC sweep, one part stepped through several values, and noise ----------
  const clone = o => JSON.parse(JSON.stringify(o || {}));
  // the operating point for every value of the input level (what: 'input') or of a supply rail (what: its net). -> { ok, x, v: { net: [] } }
  function dcSweep(design, h, setup, o = {}) {
    const n = Math.max(5, Math.min(401, Math.round(+o.points || 101))), a = +o.from, b = +o.to, x = [], v = {}, warnings = []; let good = 0;
    if (!isFinite(a) || !isFinite(b) || a === b) return { ok: false, warnings: ['Give two different voltages for the sweep.'] };
    for (let k = 0; k < n; k++) {
      const val = a + (b - a) * k / (n - 1), st = clone(setup); st.input = st.input || {}; st.rails = st.rails || {};
      if (!o.what || o.what === 'input') st.input.offset = val; else st.rails[o.what] = val;
      const c = build(design, h, st, 'op'), r = SimCore.op(c.ckt); x.push(val); if (r.ok) good++;
      for (const net of c.nets) (v[net] = v[net] || []).push(r.ok && r.v[net] != null ? r.v[net] : NaN);
    }
    if (good < n) warnings.push(`${n - good} of ${n} points have no solution and are left out of the curves.`);
    return { ok: good > 0, x, v, warnings };
  }
  // the design once for each value of one part: [{ value, design }]
  const stepped = (design, ref, values) => (values || []).map(value => ({ value, design: Object.assign({}, design, { components: (design.components || []).map(c => c.ref === ref ? Object.assign({}, c, { value }) : c) }) }));
  const stepValues = text => String(text || '').split(/[,;\s]+/).map(s => s.trim()).filter(Boolean).slice(0, 8);
  // typical voltage noise of an op-amp at 1 kHz (V/√Hz), by the label of its model; the user can change it per part
  const OP_EN = { 'MCP600x': 28e-9, 'MCP602x': 8.7e-9, 'MCP604x': 170e-9, 'LMV3xx': 39e-9, 'TLV900x': 27e-9, 'TLV906x': 10e-9, 'OPA333': 55e-9, 'OPA340': 25e-9, 'OPA134': 8e-9, 'AD860x': 8e-9, 'TSV91x': 21e-9, 'LM358 / LM324': 40e-9, 'TL07x / TL08x': 18e-9, 'NE5532': 5e-9, '741': 20e-9, 'MAX4466': 80e-9 };
  const KT4 = 1.656e-20;
  // typical 1/f corner (Hz) and current noise (A/√Hz) of an op-amp, by the label of its model
  const OP_FC = { 'MCP600x': 1000, 'MCP602x': 1000, 'MCP604x': 100, 'LMV3xx': 300, 'TLV900x': 500, 'TLV906x': 1000, 'OPA333': 0, 'OPA340': 500, 'OPA134': 100, 'AD860x': 500, 'TSV91x': 1000, 'LM358 / LM324': 30, 'TL07x / TL08x': 100, 'NE5532': 30, '741': 100, 'MAX4466': 300 };
  const OP_IN = { 'LM358 / LM324': 0.1e-12, 'NE5532': 0.7e-12, '741': 0.5e-12, 'LMV3xx': 0.2e-12, 'TL07x / TL08x': 0.01e-12, 'OPA134': 3e-15 };
  const Q2 = 3.204e-19;       // twice the charge of an electron
  // Noise at one net. Every source of noise is turned on alone, carried to the output by the circuit, and the powers are added:
  //   resistor     thermal noise, 4kTR
  //   op-amp       its voltage noise at the + input, rising below its 1/f corner, and its current noise at both inputs
  //   diode        shot noise of its current, 2qI
  //   transistor   shot noise of the collector and the base current (bipolar); thermal noise of the channel (MOSFET)
  // The figures of op-amps are typical ones. b: what build(..., 'ac') returned, or { ckt: { els } } of a drawn circuit.
  // o: { out, source (default VSIG), fstart, fstop, en, fc, inn: { op-amp name: figure } }
  // -> { ok, f, out: [V/√Hz], inp: [V/√Hz] (seen at the source), totalOut, totalIn (V rms), parts: [{ name, kind, rms, share }] }
  function noise(b, o = {}) {
    const els = b.ckt.els, out = o.out, source = o.source || 'VSIG', ppd = els.length > 60 ? 10 : 20, opt = { fstart: +o.fstart || 1, fstop: +o.fstop || 1e5, points: ppd };
    const sig = SimCore.ac({ els }, Object.assign({ source }, opt));
    if (!sig.ok) return { ok: false, warnings: sig.warnings };
    if (!sig.v[out]) return { ok: false, warnings: ['Choose a net to look at.'] };
    const f = Array.from(sig.f), N = f.length, sum = new Float64Array(N), parts = [], mag2 = (r, k) => r.re[k] * r.re[k] + r.im[k] * r.im[k], V = n => /^(0|gnd)$/i.test(String(n)) ? 0 : (sig.op.v[n] || 0), VT = SimCore.VT || 0.02585;
    const pick = (map, e, d) => { const m = map || {}; return +(m[e.n] != null ? m[e.n] : m[e.part] != null ? m[e.part] : d); };
    // s2: the power density of the source (V²/Hz or A²/Hz), a number or a function of the frequency
    const take = (name, kind, a, s2) => { if (!a.ok || !a.v[out]) return; let p = 0; const d = new Float64Array(N); for (let k = 0; k < N; k++) { d[k] = (typeof s2 === 'function' ? s2(f[k]) : s2) * mag2(a.v[out], k); sum[k] += d[k]; if (k) p += (d[k] + d[k - 1]) / 2 * (f[k] - f[k - 1]); }
      const old = parts.find(x => x.name === name); if (old) old.power += p; else parts.push({ name, kind, power: p }); };
    const volt = (name, kind, i, patch, minus, s2) => take(name, kind, SimCore.ac({ els: [...els.slice(0, i), Object.assign({}, els[i], patch), { t: 'V', n: 'VNOISE', p: '#nz', m: minus, dc: 0 }, ...els.slice(i + 1)] }, Object.assign({ source: 'VNOISE' }, opt)), s2);
    const amps = (name, kind, from, to, s2) => { if (s2 > 0 && from !== to) take(name, kind, SimCore.ac({ els }, Object.assign({ inject: [from, to] }, opt)), s2); };
    els.forEach((e, i) => {
      if (e.t === 'R' && e.r > 0.5) volt(e.n === 'RSIG' ? 'the source resistance' : e.n, 'resistor', i, { b: '#nz' }, e.b, KT4 * e.r);
      else if (e.t === 'OP') {
        const en = pick(o.en, e, e.en || 20e-9), fc = Math.max(0, pick(o.fc, e, e.fc == null ? 100 : e.fc)), inn = pick(o.inn, e, e.in_ == null ? 10e-15 : e.in_);
        volt(e.n, 'op-amp', i, { inp: '#nz' }, e.inp, fr => en * en * (1 + fc / Math.max(fr, 1e-6)));
        amps(e.n, 'op-amp', e.inp, '0', inn * inn); amps(e.n, 'op-amp', e.inn, '0', inn * inn);
      }
      else if (e.t === 'D') amps(e.n, 'diode', e.a, e.k, Q2 * Math.abs((sig.op.i || {})[e.n] || 0));
      else if (e.t === 'Q') { const s = e.pnp ? -1 : 1, ic = (e.is || 1e-14) * Math.exp(Math.min(s * (V(e.b) - V(e.e)) / VT, 60)); amps(e.n, 'transistor', e.c, e.e, Q2 * ic); amps(e.n, 'transistor', e.b, e.e, Q2 * ic / (e.bf || 200)); }
      else if (e.t === 'M') { const s = e.pmos ? -1 : 1, vov = s * (V(e.g) - V(e.s)) - Math.abs(e.vt == null ? 1.5 : e.vt); if (vov > 0) amps(e.n, 'transistor', e.d, e.s, KT4 * 2 / 3 * (e.kp || 0.5) * vov); }
    });
    let pOut = 0, pIn = 0; const dOut = [], dIn = [];
    for (let k = 0; k < N; k++) { const g2 = Math.max(mag2(sig.v[out], k), 1e-30); dOut.push(Math.sqrt(sum[k])); dIn.push(Math.sqrt(sum[k] / g2)); if (k) { pOut += (sum[k] + sum[k - 1]) / 2 * (f[k] - f[k - 1]); pIn += (sum[k] / g2 + sum[k - 1] / Math.max(mag2(sig.v[out], k - 1), 1e-30)) / 2 * (f[k] - f[k - 1]); } }
    const tot = parts.reduce((s, p) => s + p.power, 0) || 1;
    return { ok: true, f, out: dOut, inp: dIn, totalOut: Math.sqrt(pOut), totalIn: Math.sqrt(pIn), parts: parts.map(p => ({ name: p.name, kind: p.kind, rms: Math.sqrt(p.power), share: p.power / tot * 100 })).sort((x, y) => y.share - x.share), warnings: sig.warnings || [] };
  }

  // what looks wrong at the operating point
  function findings(b, o) {
    const out = [], V = n => n === '0' ? 0 : o.v[n];
    for (const e of b.ckt.els) {
      if (e.t === 'OP') {
        const vo = V(e.out), hi = V(e.vp) - (e.headHi || 0.05), lo = (e.vn === '0' ? 0 : V(e.vn)) + (e.headLo || 0.05);
        if (vo != null && (vo > hi - 0.02 || vo < lo + 0.02)) out.push({ level: 'warn', text: `${e.n}: the output is at the ${vo > hi - 0.02 ? 'upper' : 'lower'} limit (${vo.toFixed(2)} V). The amplifier is saturated at DC: check the bias and the gain.` });
        const vin = V(e.inp), vinn = V(e.inn); if (vin != null && vinn != null && Math.abs(vin - vinn) > 0.05 && !(vo > hi - 0.02 || vo < lo + 0.02)) out.push({ level: 'note', text: `${e.n}: the two inputs differ by ${Math.abs(vin - vinn).toFixed(2)} V. It is not working as a linear amplifier.` });
      } else if (e.t === 'R' && e.fp) {
        const p = o.i[e.n] * o.i[e.n] * e.r, rate = (RATING.find(([re]) => re.test(e.fp)) || [])[1];
        if (rate && p > rate * 0.8) out.push({ level: p > rate ? 'bad' : 'warn', text: `${e.n}: ${(p * 1000).toFixed(0)} mW in a ${e.fp} resistor rated ${rate * 1000} mW.` });
      } else if (e.t === 'D') {
        const i = o.i[e.n]; if (i > 0.03) out.push({ level: 'warn', text: `${e.n}: ${(i * 1000).toFixed(0)} mA flows through this diode or LED. Check the series resistor.` });
      } else if (e.t === 'REG') {
        const vin = V(e.vin) - (e.gnd === '0' ? 0 : V(e.gnd)), vo = V(e.out);
        if (vin > 0.5 && vo < e.vset - 0.05) out.push({ level: 'bad', text: `${e.n}: the output is ${vo.toFixed(2)} V, not ${e.vset} V. The input (${vin.toFixed(2)} V) is too low: this regulator needs ${e.dropout} V more than its output.` });
        const p = (vin - vo) * o.i[e.n]; if (!e.eff && p > 0.4) out.push({ level: 'warn', text: `${e.n}: it turns ${(p * 1000).toFixed(0)} mW into heat (${(vin - vo).toFixed(1)} V × ${(o.i[e.n] * 1000).toFixed(0)} mA). Check the package can take it.` });
      }
    }
    return out;
  }
  // current of every supply: what each source delivers and what each regulator passes on
  function railCurrents(b, o) {
    const rows = [];
    for (const e of b.ckt.els) {
      if (e.t === 'V' && e.supply) rows.push({ rail: e.supply, volts: e.dc, amps: o.i[e.n], from: 'supply' });
      if (e.t === 'REG') rows.push({ rail: e.out, volts: o.v[e.out], amps: o.i[e.n], from: 'regulator ' + e.n });
    }
    return rows;
  }

  // ---------- the screen ----------
  // Two ways to use SimPilot: draw a circuit of your own and run it (js/simdraw.js, as in LTspice), or simulate the schematic
  // of the project. A design without parts opens the drawing sheet.
  function open(root, P) {
    const has = P.design().components.length > 0, s = P.settings('sim'), can = typeof SimDraw !== 'undefined';
    const go = mode => { const q = P.settings('sim'); q.mode = mode; P.saveSettings('sim', q); P.open('sim'); };
    if (can && (s.mode === 'draw' || !has)) return SimDraw.open(root, P, { toProject: has ? () => go('project') : null });
    return openProject(root, P, can ? () => go('draw') : null);
  }
  function openProject(root, P, toDraw) {
    const esc = P.esc, S = P.design(), h = { pins: P.pins, partText: P.partText, parseValue: P.parseValue, railVolts: P.railVolts, isGround: P.isGround, isPower: P.isPower };
    if (!S.components.length) { root.innerHTML = '<div class="pilot-main"><div class="card">Add parts to the design first. SimPilot simulates the schematic that is open.</div></div>'; return; }
    const set = Object.assign({ rails: {}, input: {}, models: {}, skip: {}, pot: {}, closed: {}, out: [], tab: 'op', ac: { fstart: 0.1, fstop: 1e6 }, tr: { kind: 'sine', tstop: '' }, rampMs: 1 }, P.settings('sim'));
    let saveT = 0; const save = () => { clearTimeout(saveT); saveT = setTimeout(() => P.saveSettings('sim', set), 700); };
    let b = build(S, h, set, 'op');
    // first guesses: input = a signal net on a connector, outputs = the op-amp outputs
    const sigNets = b.nets.filter(n => !P.isPower(n));
    if (!set.input.net || !sigNets.includes(set.input.net)) {
      const conn = new Set(); for (const c of S.components) if (c.type === 'connector') for (const p of P.pins(c)) { const n = P.pinNets()[c.ref + '.' + p.num]; if (n && !P.isPower(n)) conn.add(n); }
      set.input.net = sigNets.find(n => /(^|_)(IN|SIG|ECG|ELEC|SENSE|MIC|INPUT|RA|LA|EL)\w*$/i.test(n) && conn.has(n)) || sigNets.find(n => /(^|_)(IN|SIG|ECG|ELEC|SENSE|MIC|INPUT)/i.test(n)) || [...conn][0] || sigNets[0] || '';
    }
    if (!set.out.length || !set.out.every(n => b.nets.includes(n))) set.out = [...new Set(b.ckt.els.filter(e => e.t === 'OP').map(e => e.out).filter(n => n[0] !== '~'))].slice(-2);
    if (!set.out.length && sigNets.length) set.out = [sigNets.find(n => /OUT/i.test(n)) || sigNets[sigNets.length - 1]];
    root.innerHTML = `<div class="pilot-side">${toDraw ? '<div class="card"><button id="smDraw" class="primary" style="width:100%">✎ Draw a circuit and simulate it</button><p class="note">As in LTspice: place parts and sources, wire them and run. Your sketch stays apart from the board.</p></div>' : ''}<div id="smSetup"></div></div><div class="pilot-main"><div class="tabs2" id="smTabs"></div><div id="smOut"></div></div>`;
    if (toDraw) root.querySelector('#smDraw').onclick = () => { clearTimeout(saveT); P.saveSettings('sim', set); toDraw(); };
    const $ = s => root.querySelector(s), TABS = [['op', 'Operating point'], ['ac', 'Frequency response'], ['tr', 'Time response'], ['dc', 'DC sweep'], ['step', 'Step a part'], ['noise', 'Noise'], ['parts', 'Parts and models']];
    const netOpts = (cur, list) => list.map(n => `<option${n === cur ? ' selected' : ''}>${esc(n)}</option>`).join('');

    function setup() {
      b = build(S, h, set, 'op');
      const rails = b.rails.filter(r => !r.regulated);
      $('#smSetup').innerHTML = `
        <div class="card"><h3>Supplies</h3>${rails.length ? rails.map(r => `<div class="field"><label>${esc(r.net)}</label><input data-rail="${esc(r.net)}" value="${r.volts == null ? '' : r.volts}" placeholder="${r.volts == null ? 'made by the circuit' : 'volts'}" title="${r.volts == null ? 'Leave empty when the circuit makes this voltage itself (a divider, a reference). Type a voltage to feed it from outside.' : 'The voltage fed into this net'}" inputmode="decimal"><span class="muted small">V</span></div>`).join('') : '<p class="note">No supply net found. Name a net +3V3, +5V or VBAT, or add a battery.</p>'}
          ${b.rails.filter(r => r.regulated).map(r => `<p class="note">${esc(r.net)} comes from a regulator in the design.</p>`).join('')}</div>
        <div class="card"><h3>Signal</h3>
          <div class="field"><label>Input net</label><select id="smIn">${netOpts(set.input.net, sigNets)}</select></div>
          <div class="field"><label>DC level of the input</label><input id="smOff" value="${set.input.offset || 0}" inputmode="decimal"><span class="muted small">V</span></div>
          <div class="field"><label>Source resistance</label><input id="smRs" value="${set.input.rs || 0}" inputmode="decimal"><span class="muted small">Ω</span></div>
          <div class="field"><label>Look at</label><select id="smO1">${netOpts(set.out[0], b.nets)}</select></div>
          <div class="field"><label>and (optional)</label><select id="smO2"><option value="">–</option>${netOpts(set.out[1], b.nets)}</select></div>
          <p class="note">The input net is driven by a test source. A sensor or an electrode is not in the schematic, so its signal is set here.</p></div>
        ${b.notes.length ? `<div class="card"><h3>Notes</h3>${b.notes.map(n => `<p class="note">${esc(n)}</p>`).join('')}</div>` : ''}
        <div class="card"><h3>About the result</h3><p class="note">SimPilot uses simple models: an op-amp has gain, one pole, a slew rate and rail limits; a regulator holds its voltage or follows its input; other ICs are left out. That is right for gain, filter corners, bias points and rail currents. For distortion or stability margins, save the SPICE netlist and use the makers' models.</p>
          <div class="row"><button id="smCir">Save SPICE netlist (.cir)</button></div></div>`;
      $('#smSetup').querySelectorAll('[data-rail]').forEach(i => i.onchange = () => { set.rails[i.dataset.rail] = i.value.trim(); save(); run(); });
      $('#smIn').onchange = e => { set.input.net = e.target.value; save(); run(); };
      $('#smOff').onchange = e => { set.input.offset = P.parseValue(e.target.value) || 0; save(); run(); };
      $('#smRs').onchange = e => { set.input.rs = P.parseValue(e.target.value) || 0; save(); run(); };
      $('#smO1').onchange = e => { set.out[0] = e.target.value; save(); run(); };
      $('#smO2').onchange = e => { if (e.target.value) set.out[1] = e.target.value; else set.out.length = 1; save(); run(); };
      $('#smCir').onclick = () => { const c = build(S, h, set, 'ac'); P.download((S.name || 'design').replace(/[^\w.-]+/g, '_') + '.cir', SimCore.spice(c.ckt, { title: S.name, ac: { fstart: +set.ac.fstart || 0.1, fstop: +set.ac.fstop || 1e6 } }), 'text/plain'); };
    }
    const warnBox = list => list.length ? list.map(w => `<div class="warnbox">${esc(w)}</div>`).join('') : '';
    const outs = () => set.out.filter(Boolean);

    function showOp() {
      const c = build(S, h, set, 'op'), o = SimCore.op(c.ckt);
      if (!o.ok) { $('#smOut').innerHTML = warnBox(o.warnings.concat(c.notes)); return; }
      const f = findings(c, o), rails = railCurrents(c, o), total = rails.filter(r => r.from === 'supply').reduce((s, r) => s + r.volts * r.amps, 0);
      const nets = c.nets.slice().sort((a, b2) => Number(P.isPower(b2)) - Number(P.isPower(a)) || a.localeCompare(b2, undefined, { numeric: true }));
      $('#smOut').innerHTML = `<div class="kpis">${rails.map(r => `<div class="kpi"><b>${esc(P.eng(r.amps, 'A'))}</b><span>${esc(r.rail)} · ${(+r.volts).toFixed(2)} V · ${esc(r.from)}</span></div>`).join('')}<div class="kpi"><b>${esc(P.eng(total, 'W'))}</b><span>total from the supplies</span></div></div>
        ${f.length ? `<div class="card"><h3>Findings</h3>${f.map(x => `<p class="${x.level === 'bad' ? 'bad' : x.level === 'warn' ? 'warn' : 'muted'}" style="margin:4px 0">${x.level === 'note' ? '' : '⚠ '}${esc(x.text)}</p>`).join('')}</div>` : '<div class="card"><h3>Findings</h3><p class="good" style="margin:0">Nothing looks wrong at the operating point: no amplifier is saturated, no resistor or diode is overloaded, every regulator holds its voltage.</p></div>'}
        ${warnBox(o.warnings)}
        <div class="card"><h3>Voltage of every net (no signal applied)</h3><table class="pt"><tr><th>Net</th><th class="num">Voltage</th><th>Net</th><th class="num">Voltage</th><th>Net</th><th class="num">Voltage</th></tr>${(() => { let r = ''; for (let i = 0; i < nets.length; i += 3) r += '<tr>' + [0, 1, 2].map(k => nets[i + k] ? `<td>${esc(nets[i + k])}</td><td class="num">${o.v[nets[i + k]] == null ? '<span class="muted">not in the circuit</span>' : o.v[nets[i + k]].toFixed(Math.abs(o.v[nets[i + k]]) < 0.1 ? 4 : 3) + ' V'}</td>` : '<td></td><td></td>').join('') + '</tr>'; return r; })()}</table></div>
        <div class="card"><h3>Current through the parts</h3><table class="pt"><tr><th>Part</th><th class="num">Current</th><th class="num">Power</th></tr>${c.ckt.els.filter(e => (e.t === 'R' || e.t === 'D') && Math.abs(o.i[e.n]) > 1e-9 && !/^RSIG$/.test(e.n)).sort((x, y) => Math.abs(o.i[y.n]) - Math.abs(o.i[x.n])).slice(0, 14).map(e => `<tr><td>${esc(e.n)}</td><td class="num">${esc(P.eng(Math.abs(o.i[e.n]), 'A'))}</td><td class="num">${e.t === 'R' ? esc(P.eng(o.i[e.n] ** 2 * e.r, 'W')) : ''}</td></tr>`).join('')}</table><p class="note">The 14 largest. Capacitors carry no current at DC.</p></div>`;
    }
    function showAc() {
      const c = build(S, h, set, 'ac'), a = SimCore.ac(c.ckt, { source: 'VSIG', fstart: +set.ac.fstart || 0.1, fstop: +set.ac.fstop || 1e6, points: 50 });
      const head = `<div class="card"><div class="row" style="gap:10px;flex-wrap:wrap"><span>From</span><input id="smF0" class="n" value="${set.ac.fstart}" style="width:80px"><span>Hz to</span><input id="smF1" class="n" value="${set.ac.fstop}" style="width:90px"><span>Hz</span><span class="muted small">from <b>${esc(set.input.net || '?')}</b> to <b>${esc(outs().join(', ') || '?')}</b></span></div></div>`;
      if (!a.ok || !outs().length) { $('#smOut').innerHTML = head + warnBox((a.warnings || []).concat(outs().length ? [] : ['Choose a net to look at.'], c.ckt.els.some(e => e.signal) ? [] : ['Choose an input net.'])); wireAc(); return; }
      const ds = outs().map(n => ({ n, r: a.v[n], d: a.v[n] ? SimCore.describe(a.f, a.v[n]) : null })).filter(x => x.r);
      const f = Array.from(a.f), hz = v => P.eng(v, 'Hz');
      $('#smOut').innerHTML = head + ds.map(x => `<div class="kpis"><div class="kpi"><b>${x.d.peakGain >= 100 ? x.d.peakGain.toFixed(0) : +x.d.peakGain.toPrecision(3)}× <span class="muted" style="font-size:13px">${x.d.peakDb.toFixed(1)} dB</span></b><span>${esc(x.n)}: largest gain, at ${esc(hz(x.d.peakF))}</span></div>
        <div class="kpi"><b>${esc(x.d.kind)}</b><span>shape of the response</span></div>${x.d.lo ? `<div class="kpi"><b>${esc(hz(x.d.lo))}</b><span>lower −3 dB corner</span></div>` : ''}${x.d.hi ? `<div class="kpi"><b>${esc(hz(x.d.hi))}</b><span>upper −3 dB corner</span></div>` : ''}</div>`).join('') +
        `<div class="card"><h3>Gain</h3><canvas class="pl-plot" id="smG"></canvas></div><div class="card"><h3>Phase</h3><canvas class="pl-plot" id="smP" style="height:200px"></canvas></div>
        <div class="card"><h3>Gain at chosen frequencies</h3><table class="pt"><tr><th>Frequency</th>${ds.map(x => `<th class="num">${esc(x.n)}</th>`).join('')}</tr>${[0.5, 1, 10, 50, 60, 100, 1e3, 1e4, 1e5].filter(q => q >= f[0] && q <= f[f.length - 1]).map(q => { const k = f.findIndex(v => v >= q); return `<tr><td>${esc(hz(q))}</td>${ds.map(x => `<td class="num">${(+SimCore.mag(x.r, k).toPrecision(3))}× · ${SimCore.db(x.r, k).toFixed(1)} dB</td>`).join('')}</tr>`; }).join('')}</table></div>${warnBox(a.warnings)}`;
      const marks = ds[0] ? [ds[0].d.lo && { x: ds[0].d.lo, label: '−3 dB ' + hz(ds[0].d.lo) }, ds[0].d.hi && { x: ds[0].d.hi, label: '−3 dB ' + hz(ds[0].d.hi) }].filter(Boolean) : [];
      P.plot($('#smG'), ds.map(x => ({ name: x.n, x: f, y: f.map((_, k) => SimCore.db(x.r, k)) })), { xlog: true, xlabel: 'Frequency (Hz)', ylabel: 'Gain (dB)', yfmt: v => v.toFixed(0), marks });
      // phase without the jumps at ±180°
      const unwrap = r => { let add = 0, last = null; return f.map((_, k) => { let p = SimCore.phase(r, k); if (last != null) { if (p + add - last > 180) add -= 360; else if (p + add - last < -180) add += 360; } last = p + add; return last; }); };
      P.plot($('#smP'), ds.map(x => ({ name: x.n, x: f, y: unwrap(x.r) })), { xlog: true, xlabel: 'Frequency (Hz)', ylabel: 'Phase (°)', yfmt: v => v.toFixed(0) });
      wireAc();
    }
    function wireAc() { const a = $('#smF0'), z = $('#smF1'); if (a) a.onchange = () => { set.ac.fstart = P.parseValue(a.value) || 0.1; save(); run(); }; if (z) z.onchange = () => { set.ac.fstop = P.parseValue(z.value) || 1e6; save(); run(); }; }
    function showTr() {
      const kind = set.tr.kind || 'sine', inp = set.input, f = +inp.freq || 10;
      const auto = kind === 'sine' ? 5 / f : kind === 'power' ? Math.max(0.005, (+set.rampMs || 1) / 1000 * 6) : 0.05, tstop = P.parseValue(set.tr.tstop) > 0 ? P.parseValue(set.tr.tstop) : auto;
      const c = build(S, h, Object.assign({}, set, { input: Object.assign({}, inp, { delay: tstop * 0.1 }) }), kind);
      const head = `<div class="card"><div class="row" style="gap:8px;flex-wrap:wrap"><select id="smK"><option value="sine"${kind === 'sine' ? ' selected' : ''}>A sine on the input</option><option value="step"${kind === 'step' ? ' selected' : ''}>A step on the input</option><option value="power"${kind === 'power' ? ' selected' : ''}>The supplies switch on</option></select>
        ${kind === 'power' ? `<span>rise in</span><input id="smRamp" class="n" value="${set.rampMs}" style="width:60px"><span>ms</span>` : `<span>size</span><input id="smAmp" class="n" value="${inp.amp || 0.001}" style="width:70px"><span>V</span>${kind === 'sine' ? `<span>at</span><input id="smFr" class="n" value="${f}" style="width:70px"><span>Hz</span>` : ''}`}
        <span>show</span><input id="smT" class="n" value="${set.tr.tstop || ''}" placeholder="${P.eng(auto, 's')}" style="width:80px"><span class="muted small">seconds (empty: chosen for you)</span></div></div>`;
      const t = SimCore.tran(c.ckt, { tstop, steps: 3000, start: kind === 'power' ? 'zero' : 'op' });
      const names = kind === 'power' ? [...new Set(c.rails.map(r => r.net).concat(outs()))].filter(n => t.v[n]) : [set.input.net].concat(outs()).filter(n => n && t.v[n]);
      const tt = Array.from(t.t), series = names.map(n => ({ name: n, x: tt, y: Array.from(t.v[n]) }));
      const stat = names.map(n => { const y = t.v[n], half = y.subarray(Math.floor(y.length / 2)); let lo = Infinity, hi = -Infinity; for (const v of half) { if (v < lo) lo = v; if (v > hi) hi = v; } return { n, lo, hi, end: y[y.length - 1] }; });
      $('#smOut').innerHTML = head + `<div class="card"><h3>${kind === 'power' ? 'Voltages while the supplies come up' : 'Waveforms'}</h3><canvas class="pl-plot" id="smW" style="height:340px"></canvas></div>
        <div class="card"><h3>${kind === 'sine' ? 'In the second half of the plot' : 'At the end'}</h3><table class="pt"><tr><th>Net</th>${kind === 'sine' ? '<th class="num">Lowest</th><th class="num">Highest</th><th class="num">Peak to peak</th>' : '<th class="num">Voltage</th>'}</tr>${stat.map(s => `<tr><td>${esc(s.n)}</td>${kind === 'sine' ? `<td class="num">${s.lo.toFixed(4)} V</td><td class="num">${s.hi.toFixed(4)} V</td><td class="num">${esc(P.eng(s.hi - s.lo, 'V'))}</td>` : `<td class="num">${s.end.toFixed(4)} V</td>`}</tr>`).join('')}</table>
        ${kind === 'sine' && stat.length > 1 && stat[0].hi - stat[0].lo > 0 ? `<p class="note">Gain at ${esc(P.eng(f, 'Hz'))}: ${stat.slice(1).map(s => esc(s.n) + ' ' + (+((s.hi - s.lo) / (stat[0].hi - stat[0].lo)).toPrecision(3)) + '×').join(', ')}. A flat top or bottom means the output hits a supply rail: make the input smaller.</p>` : ''}</div>${warnBox(t.warnings.concat(c.notes))}`;
      P.plot($('#smW'), series, { xlabel: 'Time (s)', ylabel: 'Volts', xfmt: v => P.eng(v, 's', 3).trim(), yfmt: v => (+v.toPrecision(4)) + '' });
      $('#smK').onchange = e => { set.tr.kind = e.target.value; set.tr.tstop = ''; save(); run(); };
      const w = (id, fn) => { const el = $(id); if (el) el.onchange = () => { fn(el.value); save(); run(); }; };
      w('#smAmp', v => { set.input.amp = P.parseValue(v) || 0.001; }); w('#smFr', v => { set.input.freq = P.parseValue(v) || 10; set.tr.tstop = ''; }); w('#smRamp', v => { set.rampMs = P.parseValue(v) || 1; }); w('#smT', v => { set.tr.tstop = v.trim(); });
    }
    // ----- DC sweep: the input level or a supply from one voltage to another -----
    function showDc() {
      const d = set.dc = Object.assign({ what: 'input', from: 0, to: 3.3 }, set.dc), rails = b.rails.filter(r => !r.regulated).map(r => r.net), r = dcSweep(S, h, set, d);
      const head = `<div class="card"><div class="row" style="gap:8px;flex-wrap:wrap"><span>Sweep</span><select id="smDw"><option value="input"${d.what === 'input' ? ' selected' : ''}>the DC level of the input (${esc(set.input.net || '?')})</option>${rails.map(n => `<option${d.what === n ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select><span>from</span><input id="smDa" class="n" value="${d.from}" style="width:70px"><span>V to</span><input id="smDb" class="n" value="${d.to}" style="width:70px"><span>V</span></div></div>`;
      const names = outs().filter(n => r.ok && r.v[n]);
      if (!r.ok || !names.length) $('#smOut').innerHTML = head + warnBox((r.warnings || []).concat(names.length || !r.ok ? [] : ['Choose a net to look at.']));
      else {
        const at = q => { const k = Math.round(q * (r.x.length - 1)); return `<tr><td>${(+r.x[k].toPrecision(4))} V</td>${names.map(n => `<td class="num">${isFinite(r.v[n][k]) ? r.v[n][k].toFixed(4) + ' V' : '–'}</td>`).join('')}</tr>`; };
        const slope = n => { const y = r.v[n], m = Math.floor(y.length / 2); return (y[m + 1] - y[m - 1]) / (r.x[m + 1] - r.x[m - 1]); };
        $('#smOut').innerHTML = head + `<div class="card"><h3>Output against the swept voltage</h3><canvas class="pl-plot" id="smD" style="height:320px"></canvas></div>
          <div class="card"><h3>At five points</h3><table class="pt"><tr><th>${esc(d.what === 'input' ? 'Input level' : d.what)}</th>${names.map(n => `<th class="num">${esc(n)}</th>`).join('')}</tr>${[0, 0.25, 0.5, 0.75, 1].map(at).join('')}</table><p class="note">In the middle of the sweep, ${names.map(n => `${esc(n)} changes by ${(+slope(n).toPrecision(3))} V per volt`).join(', ')}. Where a curve goes flat, an amplifier has reached a supply rail or a diode has started to conduct.</p></div>${warnBox(r.warnings)}`;
        P.plot($('#smD'), names.map(n => ({ name: n, x: r.x, y: r.v[n] })), { xlabel: (d.what === 'input' ? 'Input level' : d.what) + ' (V)', ylabel: 'Volts', xunit: ' V', xfmt: v => (+v.toPrecision(4)) + '', yfmt: v => (+(+v).toPrecision(4)) + '' });
      }
      const w = (id, fn) => { const el = $(id); if (el) el.onchange = () => { fn(el.value); save(); run(); }; };
      w('#smDw', v => { d.what = v; }); w('#smDa', v => { const q = P.parseValue(v); if (isFinite(q)) d.from = q; }); w('#smDb', v => { const q = P.parseValue(v); if (isFinite(q)) d.to = q; });
    }
    // ----- one part with several values: the frequency responses side by side -----
    function showStep() {
      const list = b.parts.filter(p => ['R', 'C', 'L'].includes(p.kind)), st = set.step = Object.assign({ ref: '', values: '' }, set.step);
      if (!list.some(p => p.ref === st.ref)) { st.ref = (list[0] || {}).ref || ''; st.values = ''; }
      const cur = list.find(p => p.ref === st.ref), base = cur ? P.parseValue(cur.value) : NaN;
      if (cur && !st.values && isFinite(base)) st.values = [0.5, 1, 2].map(k => P.eng(base * k, '').replace(/\s+/g, '')).join(', ');
      const vals = stepValues(st.values), out = outs()[0];
      const head = `<div class="card"><div class="row" style="gap:8px;flex-wrap:wrap"><span>Part</span><select id="smSr">${list.map(p => `<option value="${esc(p.ref)}"${p.ref === st.ref ? ' selected' : ''}>${esc(p.ref)} (${esc(p.value)})</option>`).join('')}</select><span>with the values</span><input id="smSv" value="${esc(st.values)}" placeholder="1k, 2.2k, 4.7k" style="flex:1;min-width:160px"><span class="muted small">up to 8, with commas</span></div></div>`;
      if (!cur || !vals.length || !out) { $('#smOut').innerHTML = head + warnBox([!cur ? 'The design has no resistor, capacitor or inductor to step.' : !out ? 'Choose a net to look at.' : 'Type the values to try.']); }
      else {
        const runs = stepped(S, st.ref, vals).map(x => { const c = build(x.design, h, set, 'ac'), a = SimCore.ac(c.ckt, { source: 'VSIG', fstart: +set.ac.fstart || 0.1, fstop: +set.ac.fstop || 1e6, points: 40 }); return { value: x.value, a, d: a.ok && a.v[out] ? SimCore.describe(a.f, a.v[out]) : null }; }).filter(x => x.d);
        const hz = v => v ? P.eng(v, 'Hz') : '–';
        $('#smOut').innerHTML = head + (runs.length ? `<div class="card"><h3>Gain to ${esc(out)} for each value of ${esc(st.ref)}</h3><canvas class="pl-plot" id="smS" style="height:320px"></canvas></div>
          <div class="card"><h3>What changes</h3><table class="pt"><tr><th>${esc(st.ref)}</th><th class="num">Largest gain</th><th class="num">Lower −3 dB corner</th><th class="num">Upper −3 dB corner</th></tr>${runs.map(x => `<tr><td>${esc(x.value)}${P.parseValue(x.value) === base ? ' <span class="muted">(now)</span>' : ''}</td><td class="num">${(+x.d.peakGain.toPrecision(3))}× · ${x.d.peakDb.toFixed(1)} dB</td><td class="num">${esc(hz(x.d.lo))}</td><td class="num">${esc(hz(x.d.hi))}</td></tr>`).join('')}</table><p class="note">The design itself is not changed. Set the value you like on the schematic.</p></div>` : warnBox(['None of these values gives a circuit that can be solved.']));
        if (runs.length) P.plot($('#smS'), runs.map(x => ({ name: x.value, x: Array.from(x.a.f), y: Array.from(x.a.f).map((_, k) => SimCore.db(x.a.v[out], k)) })), { xlog: true, xlabel: 'Frequency (Hz)', ylabel: 'Gain (dB)', xunit: ' Hz', yfmt: v => (+v).toFixed(1) });
      }
      const r = $('#smSr'), v = $('#smSv'); if (r) r.onchange = () => { st.ref = r.value; st.values = ''; save(); run(); }; if (v) v.onchange = () => { st.values = v.value; save(); run(); };
    }
    // ----- noise at the output and seen at the input -----
    function showNoise() {
      const c = build(S, h, set, 'ac'), out = outs()[0], en = {}, fc = {}, inn = {}; for (const e of c.ckt.els) if (e.t === 'OP') { const m = set.models[e.part] || {}, p = b.parts.find(x => x.ref === e.part) || {}; en[e.n] = m.en > 0 ? +m.en : OP_EN[p.label] || 20e-9; fc[e.n] = m.fc != null && m.fc !== '' ? +m.fc : OP_FC[p.label] != null ? OP_FC[p.label] : 100; inn[e.n] = OP_IN[p.label] || 10e-15; }
      const r = out ? noise(c, { out, fstart: +set.ac.fstart || 0.1, fstop: +set.ac.fstop || 1e6, en, fc, inn }) : { ok: false, warnings: ['Choose a net to look at.'] };
      const head = `<div class="card"><div class="row" style="gap:10px;flex-wrap:wrap"><span>From</span><input id="smF0" class="n" value="${set.ac.fstart}" style="width:80px"><span>Hz to</span><input id="smF1" class="n" value="${set.ac.fstop}" style="width:90px"><span>Hz</span><span class="muted small">noise at <b>${esc(out || '?')}</b>, and what it is worth at <b>${esc(set.input.net || '?')}</b></span></div></div>`;
      if (!r.ok) { $('#smOut').innerHTML = head + warnBox(r.warnings || []); wireAc(); return; }
      const dens = v => P.eng(v, 'V/√Hz');
      $('#smOut').innerHTML = head + `<div class="kpis"><div class="kpi"><b>${esc(P.eng(r.totalOut, 'V'))}</b><span>noise at ${esc(out)}, rms over the band</span></div><div class="kpi"><b>${esc(P.eng(r.totalIn, 'V'))}</b><span>the same seen at the input: a signal must be larger than this</span></div><div class="kpi"><b>${esc(r.parts[0] ? r.parts[0].name : '–')}</b><span>makes the most noise${r.parts[0] ? ' (' + r.parts[0].share.toFixed(0) + ' %)' : ''}</span></div></div>
        <div class="card"><h3>Noise density</h3><canvas class="pl-plot" id="smN" style="height:300px"></canvas></div>
        <div class="card"><h3>Where the noise comes from</h3><table class="pt"><tr><th>Part</th><th>Kind</th><th class="num">At the output (rms)</th><th class="num">Share of the noise power</th></tr>${r.parts.slice(0, 12).map(p => `<tr><td>${esc(p.name)}</td><td>${esc(p.kind)}</td><td class="num">${esc(P.eng(p.rms, 'V'))}</td><td class="num">${p.share < 0.1 ? '< 0.1' : p.share.toFixed(1)} %</td></tr>`).join('')}</table>
          <p class="note">Counted: the thermal noise of every resistor; for every op-amp its voltage noise (${Object.entries(en).map(([n, v]) => esc(n) + ' ' + esc(dens(v)) + ', 1/f corner ' + esc(P.eng(fc[n], 'Hz'))).join('; ') || 'none in this design'}; change both under Parts and models) and its current noise; the shot noise of diodes and bipolar transistors and the channel noise of MOSFETs. The op-amp figures are typical ones from the datasheets: for a final answer use the makers' models.</p></div>${warnBox(r.warnings)}`;
      P.plot($('#smN'), [{ name: 'at ' + out, x: r.f, y: r.out }, { name: 'seen at the input', x: r.f, y: r.inp }], { xlog: true, ylog: true, xlabel: 'Frequency (Hz)', ylabel: 'V/√Hz', xunit: ' Hz', yfmt: v => P.eng(v, '', 3).trim() });
      wireAc();
    }
    function showParts() {
      const rows = b.parts.map(p => {
        const m = set.models[p.ref] || {}; let edit = '';
        if (p.kind === 'opamp') edit = `GBW <input class="n" data-m="gbw" data-ref="${esc(p.ref)}" value="${m.gbw || p.gbw}" style="width:80px"> Hz · supply <input class="n" data-m="iq" data-ref="${esc(p.ref)}" value="${m.iq != null && m.iq !== '' ? m.iq : p.iq}" style="width:70px"> A each · noise <input class="n" data-m="en" data-ref="${esc(p.ref)}" value="${m.en > 0 ? m.en : OP_EN[p.label] || 20e-9}" style="width:70px"> V/√Hz · 1/f corner <input class="n" data-m="fc" data-ref="${esc(p.ref)}" value="${m.fc != null && m.fc !== '' ? m.fc : OP_FC[p.label] != null ? OP_FC[p.label] : 100}" style="width:60px"> Hz`;
        else if (p.kind === 'reg') edit = `output <input class="n" data-m="vset" data-ref="${esc(p.ref)}" value="${m.vset || p.vset}" style="width:56px"> V · needs <input class="n" data-m="dropout" data-ref="${esc(p.ref)}" value="${m.dropout != null && m.dropout !== '' ? m.dropout : p.dropout}" style="width:56px"> V above · own current <input class="n" data-m="iq" data-ref="${esc(p.ref)}" value="${m.iq != null && m.iq !== '' ? m.iq : p.iq}" style="width:70px"> A`;
        else if (p.kind === 'ic') edit = `draws <input class="n" data-m="ima" data-ref="${esc(p.ref)}" value="${m.ima || ''}" placeholder="0" style="width:60px"> mA${p.hasSupply === false ? ' <span class="muted">(no supply pin found)</span>' : ''} · treat as <select data-m="kind" data-ref="${esc(p.ref)}" style="width:auto"><option value="">other IC</option><option value="opamp">op-amp</option><option value="reg">regulator</option></select>`;
        else if (p.kind === 'pot') edit = `wiper at <input class="n" data-pot="${esc(p.ref)}" value="${Math.round(p.pos * 100)}" style="width:50px"> %`;
        else if (p.kind === 'switch') edit = `<label><input type="checkbox" data-sw="${esc(p.ref)}"${p.on ? ' checked' : ''}> closed</label>`;
        else if (p.kind === 'Q') edit = `gain <input class="n" data-m="bf" data-ref="${esc(p.ref)}" value="${m.bf || 200}" style="width:60px">`;
        else if (p.kind === 'M') edit = `threshold <input class="n" data-m="vt" data-ref="${esc(p.ref)}" value="${m.vt || 1.5}" style="width:56px"> V`;
        if ((p.kind === 'opamp' || p.kind === 'reg') && m.kind) edit += ` <button data-reset="${esc(p.ref)}">as detected</button>`;
        return `<tr><td><b>${esc(p.ref)}</b></td><td>${esc(p.value)}</td><td class="${p.kind === 'bad' ? 'bad' : p.kind === 'ic' || p.kind === 'none' || p.kind === 'skip' ? 'muted' : ''}">${esc(p.how)}</td><td>${edit}</td><td><label title="Take this part out of the simulation (its pins stay open)"><input type="checkbox" data-skip="${esc(p.ref)}"${set.skip[p.ref] ? ' checked' : ''}> leave out</label></td></tr>`;
      }).join('');
      const n = k => b.parts.filter(p => p.kind === k).length;
      $('#smOut').innerHTML = `<div class="card"><h3>How each part is simulated</h3><p class="note">${b.parts.length} parts: ${b.parts.length - n('ic') - n('none') - n('bad') - n('skip')} simulated, ${n('ic')} other ICs left out, ${n('none')} connectors and the like${n('bad') ? ', ' + n('bad') + ' with a value that was not understood' : ''}. The figures of op-amps and regulators are typical values: change them to match your datasheet.</p>
        <table class="pt"><tr><th>Ref</th><th>Value</th><th>Simulated as</th><th>Figures</th><th></th></tr>${rows}</table></div>`;
      const o = $('#smOut');
      o.querySelectorAll('[data-m]').forEach(i => i.onchange = () => { const r = i.dataset.ref; set.models[r] = set.models[r] || {}; const v = i.dataset.m === 'kind' ? i.value : i.value.trim() === '' ? '' : P.parseValue(i.value); if (v === '' || (typeof v === 'number' && !isFinite(v))) delete set.models[r][i.dataset.m]; else set.models[r][i.dataset.m] = v; save(); setup(); showParts(); });
      o.querySelectorAll('[data-pot]').forEach(i => i.onchange = () => { set.pot[i.dataset.pot] = Math.min(100, Math.max(0, +i.value || 0)) / 100; save(); setup(); showParts(); });
      o.querySelectorAll('[data-sw]').forEach(i => i.onchange = () => { set.closed[i.dataset.sw] = i.checked; save(); setup(); showParts(); });
      o.querySelectorAll('[data-skip]').forEach(i => i.onchange = () => { if (i.checked) set.skip[i.dataset.skip] = true; else delete set.skip[i.dataset.skip]; save(); setup(); showParts(); });
      o.querySelectorAll('[data-reset]').forEach(i => i.onclick = () => { delete set.models[i.dataset.reset]; save(); setup(); showParts(); });
    }
    function run() {
      $('#smTabs').innerHTML = TABS.map(([id, name]) => `<button data-tab="${id}" class="${set.tab === id ? 'on' : ''}">${name}</button>`).join('');
      $('#smTabs').querySelectorAll('button').forEach(x => x.onclick = () => { set.tab = x.dataset.tab; save(); run(); });
      setup();
      try { ({ op: showOp, ac: showAc, tr: showTr, dc: showDc, step: showStep, noise: showNoise, parts: showParts }[set.tab] || showOp)(); }
      catch (e) { $('#smOut').innerHTML = `<div class="card bad">The simulation stopped: ${esc(e.message || e)}</div>`; console.error(e); }
    }
    run();
    const onResize = () => { if (['ac', 'tr', 'dc', 'step', 'noise'].includes(set.tab)) run(); };
    window.addEventListener('resize', onResize);
    return () => { window.removeEventListener('resize', onResize); clearTimeout(saveT); P.saveSettings('sim', Object.assign({}, set, { mode: (P.settings('sim') || {}).mode })); };
  }

  const api = { build, findings, railCurrents, regVolts, dcSweep, stepped, stepValues, noise, OP_EN, OP_FC, OP_IN, open };
  if (typeof Pilots !== 'undefined') Pilots.register({ id: 'sim', name: 'SimPilot', icon: '∿', blurb: 'Circuit simulation of the schematic', long: 'Draw a circuit and simulate it, as in LTspice, or simulate the schematic of the project: voltages, time and frequency response, sweeps and noise. Finds a wrong value before you order boards.', open });
  return api;
})();
if (typeof module !== 'undefined') module.exports = SimPilot;
