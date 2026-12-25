'use strict';
// ChipPilot → CircuitPilot: the finished chip as a part on a circuit board, and the datasheet of the chip.
//   pinout(cfg)            the package and its pins, from the pad ring of the chip
//   circuit(pin)           the parts around the chip (supply, capacitors, bias, header) and the nets
//   place(cfg, exec)       puts all of it into the schematic of the project (exec = the engine's tool runner)
//   datasheet(cfg, job, o) the datasheet as one HTML page (print it to PDF)
const ChipBoard = (() => {
  const CP = () => typeof ChipPilot !== 'undefined' ? ChipPilot : require('./chippilot.js');
  const AN = () => typeof ChipAnalog !== 'undefined' ? ChipAnalog : typeof require !== 'undefined' ? require('./chipanalog.js') : null;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const SIZES = [[16, 3], [20, 4], [24, 4], [28, 5], [32, 5], [40, 6], [48, 7], [56, 8], [64, 9], [80, 10], [100, 12]];      // QFN, 0.5 mm pitch: pins, body (mm)
  // the supplies of a chip by its process: the core voltage, and whether it has a rail of its own on the board
  const CORE = { 'ihp-sg13g2': 1.2, sky130A: 1.8, gf180mcuD: 3.3 }, REG = { 1.2: ['C69446', 'TLV70012'], 1.8: ['C79924', 'TLV70018'] };
  const railOf = v => v === 3.3 ? '+3V3' : '+' + String(v.toFixed(1)).replace('.', 'V'), rails = v => ({ vdd: railOf(v), iovdd: '+3V3', vdda: '+3V3', vss: 'GND', iovss: 'GND', vssa: 'GND' });
  const E24 = [10, 11, 12, 13, 15, 16, 18, 20, 22, 24, 27, 30, 33, 36, 39, 43, 47, 51, 56, 62, 68, 75, 82, 91];
  const res = x => { const d = Math.floor(Math.log10(x)) - 1, m = E24.reduce((a, b) => Math.abs(b - x / 10 ** d) < Math.abs(a - x / 10 ** d) ? b : a), v = m * 10 ** d; return v >= 1e6 ? +(v / 1e6).toPrecision(3) + 'M' : v >= 1e3 ? +(v / 1e3).toPrecision(3) + 'k' : String(+v.toPrecision(3)); };

  // what the comment behind each port of the top module says
  function portNotes(files, top) {
    const text = Object.values(CP().designOnly(files)).join('\n'), m = new RegExp('\\bmodule\\s+' + top + '\\b([\\s\\S]*?)\\bendmodule\\b').exec(text), out = {};
    if (!m) return out;
    for (const l of m[1].split('\n')) { const x = /^\s*(?:input|output|inout)\b[^/]*?(\w+)\s*[,;)]*\s*\)?\s*;?\s*\/\/\s*(.+?)\s*$/.exec(l); if (x && !out[x[1]]) out[x[1]] = x[2]; }
    return out;
  }
  // the lines of comment above the top module
  function intro(files, top) {
    for (const t of Object.values(CP().designOnly(files))) {
      const ls = t.split('\n'), i = ls.findIndex(l => new RegExp('^\\s*module\\s+' + top + '\\b').test(l)); if (i < 0) continue;
      const out = []; for (let k = i - 1; k >= 0 && /^\s*\/\//.test(ls[k]); k--) out.unshift(ls[k].replace(/^\s*\/\/\s?/, ''));
      return out.join(' ').replace(/\s+/g, ' ').trim();
    }
    return '';
  }
  // the package: { name, package, body, die, pins: [{ num, name, kind: in | out | analog | power | ground | nc, supply, note }], error }
  function pinout(cfg) {
    const C = CP();
    if (cfg.kind !== 'chip') return { error: 'A board needs a chip with pads. Set Build to "Full chip: pads, bond pads, seal ring" first.' };
    const mod = C.modules(C.designOnly(cfg.files)).find(m => m.name === cfg.top); if (!mod) return { error: `There is no module "${cfg.top}".` };
    const ch = C.makeChip(mod, { pdk: cfg.pdk, clock: cfg.clock || '', drive: cfg.drive, minDie: C.blockDie(cfg.blocks) }); if (ch.errors.length) return { error: ch.errors.join(' ') };
    const die = Array.isArray(ch.die) ? ch.die[0] : +ch.die, notes = portNotes(cfg.files, cfg.top), k0 = Math.max(...Object.values(ch.pads).map(l => l.length));
    // the exposed pad must carry the die: (k - 1) x 0.5 mm - 0.4 mm wide
    const fits = SIZES.filter(([n]) => n / 4 >= k0 && (n / 4 - 1) * 0.5 - 0.4 >= die / 1000 + 0.15); if (!fits.length) return { error: 'This chip has too many pins for a QFN package.' };
    const want = +cfg.pkg || 0, size = fits.find(([n]) => n === want) || fits[0], wrong = want && size[0] !== want ? `QFN-${want} cannot hold this chip (${k0} pads on its longest side, die ${(die / 1000).toFixed(2)} mm): the smallest that fits is QFN-${fits[0][0]}.` : '';
    const n = size[0], k = n / 4, pins = [], vcore = CORE[cfg.pdk] || 1.2;
    // pin 1 is at the top left and the numbers run down, so the bond wires do not cross: west from the top, south, east from the bottom, north from the right
    [ch.pads.west.slice().reverse(), ch.pads.south, ch.pads.east, ch.pads.north.slice().reverse()].map(l => l.filter(x => !/^pad_link_/.test(x))).forEach((list, s) => {
      const at = Math.floor((k - list.length) / 2);
      for (let i = 0; i < k; i++) {
        const inst = list[i - at], num = String(s * k + i + 1), pw = inst && /^pad_(vdd|vss|iovdd|iovss|vdda|vssa|link)_\d+$/.exec(inst);
        if (!inst) { pins.push({ num, name: 'NC', kind: 'nc', note: 'Not connected' }); continue; }
        if (pw) { pins.push({ num, name: pw[1].toUpperCase(), kind: /vss/.test(pw[1]) ? 'ground' : 'power', supply: pw[1], inst, note: { vdd: vcore === 3.3 ? 'Supply of the logic and the pins, 3.3 V' : `Core supply, ${vcore} V`, vss: 'Core ground', iovdd: 'Supply of the pins, 3.3 V', iovss: 'Ground of the pins', vdda: 'Analog supply of the pins, 3.3 V', vssa: 'Analog ground of the pins' }[pw[1]] }); continue; }
        const p = mod.ports.find(q => inst === 'pad_' + q.name || (q.width && inst.startsWith('pad_' + q.name + '_') && /^\d+$/.test(inst.slice(5 + q.name.length)))), bit = p && p.width ? inst.slice(5 + p.name.length) : '';
        pins.push({ num, name: p ? p.name + bit : inst.slice(4), port: p && p.name, kind: p && p.dir === 'input' ? 'in' : p && p.dir === 'output' ? 'out' : 'analog', inst, note: notes[p && p.name] || (p && p.name === cfg.clock ? 'Clock' : p && /^(n?rst|n?reset)_?n?$/i.test(p.name) ? 'Reset' + (/n$|^n/i.test(p.name) ? ', active low' : '') : '') });
      }
    });
    pins.push({ num: String(n + 1), name: 'EP', kind: 'ground', supply: 'vss', note: 'Exposed pad under the chip: ground' });
    return { name: cfg.top, package: `QFN-${n}-EP`, count: n, body: size[1], die, choices: fits.map(([q, b]) => ({ pins: q, body: b })), chosen: want && !wrong ? want : 0, wrong, pins, pads: ch.signals + ch.supplies, process: cfg.pdk, clock: cfg.clock || '', vcore };
  }

  // the board around the chip: { nets: { net: ['U.pin', …] }, parts: [{ ref, type, value, footprint, pins, a, b, why }], header: [net …], notes }
  function circuit(pin) {
    const vc = pin.vcore || 1.2, V12 = railOf(vc), RAIL = rails(vc), nets = {}, parts = [], notes = [], add = (net, p) => { (nets[net] = nets[net] || []).push(p); };
    const two = (pre, type, value, a, b, why, footprint = '0402') => { const id = pre + (parts.filter(p => p.pre === pre).length + 1); parts.push({ id, pre, type, value, footprint, why }); add(a, id + '.1'); add(b, id + '.2'); };
    const sig = [], num = (t, re) => { const m = re.exec(t || ''); return m ? +m[1] * ({ n: 1e-9, u: 1e-6, 'µ': 1e-6, 'μ': 1e-6, m: 1e-3 }[m[2]] || 1) : NaN; };
    let avdd = null;
    for (const p of pin.pins) {
      if (p.kind === 'nc') continue;
      if (p.supply) { add(RAIL[p.supply], 'U.' + p.num); if (p.kind === 'power') two('C', 'capacitor', '100nF', RAIL[p.supply], 'GND', `next to pin ${p.num} (${p.name})`); continue; }
      const nm = p.name.toLowerCase();
      if (p.kind === 'analog' && /^(a?vss|a?gnd|vssa|gnda)$/.test(nm)) { add('GND', 'U.' + p.num); continue; }
      if (p.kind === 'analog' && /^(a?vdd|avcc|vdda)$/.test(nm)) { avdd = 'AVDD'; add('AVDD', 'U.' + p.num); two('C', 'capacitor', '100nF', 'AVDD', 'GND', `next to pin ${p.num} (${p.name})`); continue; }
      const net = p.name.toUpperCase(); add(net, 'U.' + p.num); p.net = net; sig.push(p);
    }
    if (avdd) { two('R', 'resistor', '10', V12, 'AVDD', 'keeps the noise of the logic out of the analog supply'); two('C', 'capacitor', '1uF', 'AVDD', 'GND', 'analog supply'); }
    for (const p of sig) {
      const nm = p.name.toLowerCase();
      if (p.kind === 'in' && /^(n?rst|n?reset|rst_?n|reset_?n|resetn|por_n)$/.test(nm)) {
        const low = /n$|^n/.test(nm); two('R', 'resistor', '10k', low ? '+3V3' : p.net, low ? p.net : 'GND', 'the chip runs when nothing drives the reset'); if (low) two('C', 'capacitor', '100nF', p.net, 'GND', 'holds the chip in reset for about a millisecond after power-on');
      } else if (p.kind === 'analog' && /^i?b(ias)?(_|$)|^ib|^ibias/.test(nm)) {
        const i = num(p.note, /([\d.]+)\s*([nuµμm])A\b/), I = i > 0 ? i : 1e-6; two('R', 'resistor', res(0.6 / I), p.net, 'GND', `bias current of about ${+(I * 1e6).toPrecision(2)} µA (the pin is near 0.6 V); set it with this resistor`);
        if (!(i > 0)) notes.push(`${p.name}: the current is not in the Verilog comment, so 1 µA was taken. Check it.`);
      } else if (p.kind === 'analog' && /^v?ref|^vcm|^v_?ref|^vlo$|^vhi$/.test(nm)) {
        const v = num(p.note, /([\d.]+)\s*(m?)V\b/), V = v > 0 && v < vc - 0.05 ? v : vc / 2, from = avdd || V12; two('R', 'resistor', res(1e5 * (vc - V) / V), from, p.net, `${V} V for ${p.name}, from the supply`); two('R', 'resistor', '100k', p.net, 'GND', `${V} V for ${p.name}`); two('C', 'capacitor', '100nF', p.net, 'GND', `keeps ${p.name} quiet`);
        if (!(v > 0)) notes.push(`${p.name}: the voltage is not in the Verilog comment, so ${vc / 2} V was taken. Check it.`);
      }
    }
    two('C', 'capacitor', '1uF', '+3V3', 'GND', 'supply input', '0603'); if (V12 !== '+3V3') two('C', 'capacitor', '1uF', V12, 'GND', 'output of the regulator', '0603');
    if (pin.clock) notes.push(`${pin.clock}: the clock comes in on the header. Add an oscillator if the board has to run alone.`);
    const header = ['+3V3', 'GND', ...sig.map(p => p.net)];
    return { nets, parts, header, signals: sig, notes, core: V12, vcore: vc };
  }

  // ---------- the board to test the chip on ----------
  // A Raspberry Pi Pico plugs into it and runs the test sketch of the test plan: every digital pin of the chip goes to the Pico pin the
  // sketch uses. Each supply passes a jumper, so its current can be measured. Chip pins at another voltage than 3.3 V get level shifters.
  const PICO = ['GP0', 'GP1', 'GND', 'GP2', 'GP3', 'GP4', 'GP5', 'GND', 'GP6', 'GP7', 'GP8', 'GP9', 'GND', 'GP10', 'GP11', 'GP12', 'GP13', 'GND', 'GP14', 'GP15',
    'GP16', 'GP17', 'GND', 'GP18', 'GP19', 'GP20', 'GP21', 'GND', 'GP22', 'RUN', 'GP26', 'GP27', 'GND', 'GP28', 'ADC_VREF', '3V3', '3V3_EN', 'GND', 'VSYS', 'VBUS'];      // pin 1 to 40
  const SHIFTER = { name: 'TXS0108E (TSSOP-20)', value: 'TXS0108E', prefix: 'U', footprint: 'TSSOP-20', pins: ['A1', 'VCCA', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'OE', 'GND', 'B8', 'B7', 'B6', 'B5', 'B4', 'B3', 'B2', 'VCCB', 'B1'].map((n, i) => ({ num: String(i + 1), name: n, side: /^A|OE/.test(n) ? 'L' : /^B/.test(n) ? 'R' : n === 'GND' ? 'B' : 'T' })) };
  // pin: pinout(cfg); map: { chip pin name: Pico GPIO number } from the test sketch; o: { vio: voltage of the chip's pins (3.3) }
  // -> { nets, parts, pico: [[net of pin 1…20], [21…40]], header, jumpers, shifters, notes, vio, core }
  function testCircuit(pin, map, o = {}) {
    const c = circuit(pin), vio = +o.vio > 0 ? +o.vio : 3.3, shift = Math.abs(vio - 3.3) > 0.05, nets = {}, notes = c.notes.filter(n => !/clock comes in on the header/.test(n)), parts = c.parts.slice(), jumpers = [];
    if (shift && (vio < 1.2 || vio > 5.5)) return { error: `Pins at ${vio} V are outside what the level shifter can do (1.2 to 5.5 V).` };
    const IO = shift ? 'VIO' : '+3V3', ren = n => n === '+3V3' ? IO : n;              // the chip's side of each supply; the source side ends in _IN
    for (const [n, l] of Object.entries(c.nets)) nets[ren(n)] = (nets[ren(n)] || []).concat(l);
    const add = (net, p) => { (nets[net] = nets[net] || []).push(p); }, id = pre => pre + (parts.filter(p => p.pre === pre).length + 1);
    const two = (pre, type, value, a, b, why, footprint = '0402') => { const i = id(pre); parts.push({ id: i, pre, type, value, footprint, why }); add(a, i + '.1'); add(b, i + '.2'); return i; };
    const rails = [...new Set([IO, c.core === '+3V3' ? IO : c.core])];
    for (const r of rails) { const i = id('JP'); parts.push({ id: i, pre: 'JP', type: 'connector', value: 'I ' + r.replace('+', ''), footprint: 'PinHeader_1x2', pins: [{ num: '1', name: r + '_IN' }, { num: '2', name: r }], why: `jumper in the ${r} supply of the chip: take it off and put an ammeter across to measure the current` }); add(r + '_IN', i + '.1'); add(r, i + '.2'); jumpers.push({ id: i, rail: r }); }
    two('R', 'resistor', '1k', '+3V3_IN', 'LED_PWR', 'power light'); two('D', 'led', 'green', 'LED_PWR', 'GND', 'lights when the Pico gives 3.3 V', '0603');
    // the Pico: 3.3 V out feeds the board; each digital pin of the chip goes to the pin the sketch names
    const pico = [PICO.slice(0, 20), PICO.slice(20)].map(l => l.map(n => n === 'GND' ? 'GND' : n === '3V3' ? '+3V3_IN' : n === 'VBUS' ? 'VBUS' : /^GP\d+$/.test(n) ? n : null));
    const used = new Set(), dig = c.signals.filter(p => (p.kind === 'in' || p.kind === 'out') && map && p.name in map), shifters = [];
    if (shift) {
      const lowIsChip = vio < 3.3;                   // the A side of the shifter must be the lower voltage
      for (let i = 0; i < dig.length; i += 8) {
        const u = 'LS' + (shifters.length + 1), chipSide = lowIsChip ? 'A' : 'B', picoSide = lowIsChip ? 'B' : 'A'; shifters.push(u);
        add(lowIsChip ? IO : '+3V3_IN', u + '.VCCA'); add(lowIsChip ? '+3V3_IN' : IO, u + '.VCCB'); add(lowIsChip ? IO : '+3V3_IN', u + '.OE'); add('GND', u + '.GND');
        two('C', 'capacitor', '100nF', IO, 'GND', `at the level shifter ${u}`); two('C', 'capacitor', '100nF', '+3V3_IN', 'GND', `at the level shifter ${u}`);
        dig.slice(i, i + 8).forEach((p, k) => { const g = 'GP' + map[p.name]; used.add(g); add(p.net, `${u}.${chipSide}${k + 1}`); add(g, `${u}.${picoSide}${k + 1}`); });
      }
      const i = id('JP'); parts.push({ id: i, pre: 'JP', type: 'connector', value: `VIO in (${vio} V)`, footprint: 'PinHeader_1x2', pins: [{ num: '1', name: 'VIO_IN' }, { num: '2', name: 'GND' }], why: `the ${vio} V supply of the chip's pins comes in here, from a bench supply` }); add('VIO_IN', i + '.1'); add('GND', i + '.2');
      notes.push(`The chip's pins work at ${vio} V: feed ${vio} V into the VIO header. ${shifters.length} level shifter${shifters.length > 1 ? 's' : ''} (TXS0108E) stand between the chip and the Pico.`);
    } else for (const p of dig) { const g = 'GP' + map[p.name]; used.add(g); two('R', 'resistor', '100', p.net, g, `protects ${p.name} and the Pico if both drive at once`); }
    const left = c.signals.filter(p => (p.kind === 'in' || p.kind === 'out') && !dig.includes(p)).map(p => p.name);
    if (left.length) notes.push(`Not wired to the Pico (it has too few pins): ${left.join(', ')}. They are on the pin header.`);
    for (const p of c.signals.filter(p => p.kind === 'analog')) notes.push(`${p.name} is analog: measure it on the pin header, with a short ground lead.`);
    if (c.core !== '+3V3' && !REG[c.vcore]) notes.push(`The core needs ${c.vcore} V: feed it into ${c.core}_IN on the pin header.`);
    notes.push('Put the two Pico rows 17.78 mm apart, pin 1 and pin 40 at the USB end. The Pico gives 3.3 V to the board (up to about 300 mA).');
    const header = ['GND', ...rails.map(r => r + '_IN'), ...rails, ...c.signals.map(p => p.net), 'GND'];
    return { nets, parts, pico: pico.map(l => l.map(n => (n && (!/^GP/.test(n) || used.has(n))) ? n : null)), header, jumpers, shifters, notes, vio, core: c.core === '+3V3' ? IO : c.core, vcore: c.vcore, wired: dig.map(p => p.name) };
  }
  // into the schematic of the open project. sketch: ChipTape.firmware(...) of the test plan (its pin map is used).
  async function placeTest(cfg, exec, sketch, o = {}) {
    const pin = pinout(cfg); if (pin.error) throw new Error(pin.error);
    const c = testCircuit(pin, (sketch && sketch.map) || {}, o); if (c.error) throw new Error(c.error);
    const made = await exec('create_part', partInput(pin)), map = {}, notes = c.notes.slice();
    const refsOf = r => (Array.isArray(r) ? r.filter(x => x && x.ref) : r.added || r.refs || r.components || []).map(x => typeof x === 'string' ? x.split(/[\s:]/)[0] : x.ref);
    const put = async components => { const r = await exec('add_components', { components }), refs = refsOf(r); if (refs.length !== components.length || refs.some(x => !x)) throw new Error('The parts could not be added to the schematic: ' + JSON.stringify(r).slice(0, 200)); return refs; };
    map.U = (await put([{ lcsc: made.key }]))[0];
    const refs = await put(c.parts.map(p => Object.assign({ type: p.type, value: p.value, footprint: p.footprint }, p.pins ? { pins: p.pins } : {}))); c.parts.forEach((p, i) => { map[p.id] = refs[i]; });
    if (c.shifters.length) { const ls = await exec('create_part', SHIFTER), r = await put(c.shifters.map(() => ({ lcsc: ls.key }))); c.shifters.forEach((u, i) => { map[u] = r[i]; }); }
    let reg = null; const R = REG[c.vcore];
    if (c.vcore !== 3.3 && R) try { reg = (await put([{ lcsc: R[0] }]))[0]; await exec('connect', { connections: [{ net: '+3V3_IN', pins: [reg + '.IN', reg + '.EN'] }, { net: 'GND', pins: [reg + '.GND'] }, { net: c.core + '_IN', pins: [reg + '.OUT'] }] }); (c.nets[c.core + '_IN'] = c.nets[c.core + '_IN'] || []); }
    catch (e) { if (reg) { try { await exec('remove_components', { refs: [reg] }); } catch (x) { } reg = null; } notes.push(`The ${c.vcore} V regulator could not be loaded from the parts database: feed ${c.vcore} V into ${c.core}_IN on the pin header. You can add a ${R[1]} (${R[0]}) later.`); }
    const rows = c.pico.map((l, k) => ({ type: 'connector', value: 'Pico pins ' + (k ? '21-40' : '1-20'), footprint: 'PinHeader_1x20', pins: l.map((n, i) => ({ num: String(i + 1), name: PICO[k * 20 + i] })) }));
    const hs = []; for (let i = 0; i < c.header.length; i += 20) hs.push(c.header.slice(i, i + 20));
    const conn = await put(rows.concat(hs.map(l => ({ type: 'connector', value: pin.name + ' pins', footprint: 'PinHeader_1x' + l.length, pins: l.map((n, i) => ({ num: String(i + 1), name: n })) }))));
    c.pico.forEach((l, k) => l.forEach((n, i) => { if (n) (c.nets[n] = c.nets[n] || []).push(`@${conn[k]}.${i + 1}`); }));
    hs.forEach((l, k) => l.forEach((n, i) => (c.nets[n] = c.nets[n] || []).push(`@${conn[2 + k]}.${i + 1}`)));
    await exec('connect', { connections: Object.entries(c.nets).filter(([, pins]) => pins.length).map(([net, pins]) => ({ net, pins: pins.map(p => p[0] === '@' ? p.slice(1) : p.replace(/^[A-Z]+\d*/, x => map[x] || x)) })) });
    try { await exec('organize_schematic', {}); } catch (e) { }
    cfg.board = { key: made.key, ref: map.U, package: pin.package, pins: pin.pins.map(p => p.name), test: true };
    return { ref: map.U, key: made.key, package: pin.package, parts: c.parts.length + c.shifters.length + (reg ? 1 : 0), regulator: reg, pico: conn.slice(0, 2), header: conn.slice(2), jumpers: c.jumpers.map(j => map[j.id] + ': ' + j.rail), shifters: c.shifters.map(u => map[u]), wired: c.wired, notes };
  }

  const partInput = pin => ({ name: pin.name + ' (' + pin.package + ')', value: pin.name, prefix: 'U', footprint: pin.package,
    pins: pin.pins.map(p => ({ num: p.num, name: p.name, side: p.kind === 'power' ? 'T' : p.kind === 'ground' ? 'B' : p.kind === 'out' ? 'R' : p.kind === 'nc' ? 'R' : 'L' })), mech: { body: { w: pin.body, l: pin.body, h: 0.9 } } });

  // into the schematic. exec(tool, input) runs the tools of the app. A chip that is on the board already gets its new pins and nothing else changes.
  async function place(cfg, exec, find) {
    const pin = pinout(cfg); if (pin.error) throw new Error(pin.error);
    const old = cfg.board && find && find(cfg.board.ref, cfg.board.key);
    if (old) {
      const was = JSON.stringify((cfg.board.pins || [])), now = JSON.stringify(pin.pins.map(p => p.name));
      await exec('update_part', Object.assign({ key: cfg.board.key }, partInput(pin)));
      if (was !== now) { const c = circuit(pin); for (const [net, pins] of Object.entries(c.nets)) { const mine = pins.filter(p => p.startsWith('U.')).map(p => p.replace('U.', cfg.board.ref + '.')); if (mine.length) { await exec('disconnect', { pins: mine }); await exec('connect', { connections: [{ net, pins: mine }] }); } } }
      cfg.board.pins = pin.pins.map(p => p.name);
      return { updated: true, ref: cfg.board.ref, package: pin.package, pins_changed: was !== now, notes: [] };
    }
    const c = circuit(pin), made = await exec('create_part', partInput(pin)), map = {}, notes = c.notes.slice();
    const refsOf = r => (Array.isArray(r) ? r.filter(x => x && x.ref) : r.added || r.refs || r.components || []).map(x => typeof x === 'string' ? x.split(/[\s:]/)[0] : x.ref);
    const put = async components => { const r = await exec('add_components', { components }), refs = refsOf(r); if (refs.length !== components.length || refs.some(x => !x)) throw new Error('The parts could not be added to the schematic: ' + JSON.stringify(r).slice(0, 200)); return refs; };
    map.U = (await put([{ lcsc: made.key }]))[0];
    const refs = await put(c.parts.map(p => ({ type: p.type, value: p.value, footprint: p.footprint }))); c.parts.forEach((p, i) => { map[p.id] = refs[i]; });
    // 3.3 V in, 1.2 V for the core. Without the parts database the 1.2 V come in on the header.
    let reg = null; const R = REG[c.vcore];
    if (c.core !== '+3V3' && !R) { c.header.splice(1, 0, c.core); notes.push(`The core needs ${c.vcore} V: it comes in on the header. Add a small ${c.vcore} V regulator (IN and EN to +3V3, OUT to ${c.core}) for a board that runs alone.`); }
    if (R) try { reg = (await put([{ lcsc: R[0] }]))[0]; await exec('connect', { connections: [{ net: '+3V3', pins: [reg + '.IN', reg + '.EN'] }, { net: 'GND', pins: [reg + '.GND'] }, { net: c.core, pins: [reg + '.OUT'] }] }); }
    catch (e) { if (reg) { try { await exec('remove_components', { refs: [reg] }); } catch (x) { } reg = null; } c.header.splice(1, 0, c.core); notes.push(`The ${c.vcore} V regulator could not be loaded from the parts database: ${c.vcore} V come in on the header. You can add a ${R[1]} (${R[0]}) later.`); }
    const per = 20, hs = []; for (let i = 0; i < c.header.length; i += per) { const l = c.header.slice(i, i + per); hs.push(l); }
    const hrefs = await put(hs.map(l => ({ type: 'connector', value: pin.name + ' pins', footprint: 'PinHeader_1x' + l.length, pins: l.map((n, i) => ({ num: String(i + 1), name: n })) })));
    hs.forEach((l, k) => l.forEach((n, i) => (c.nets[n] = c.nets[n] || []).push(`@${hrefs[k]}.${i + 1}`)));
    await exec('connect', { connections: Object.entries(c.nets).map(([net, pins]) => ({ net, pins: pins.map(p => p[0] === '@' ? p.slice(1) : p.replace(/^[A-Z]+\d*/, x => map[x] || x)) })) });
    try { await exec('organize_schematic', {}); } catch (e) { }
    cfg.board = { key: made.key, ref: map.U, package: pin.package, pins: pin.pins.map(p => p.name) };
    return { ref: map.U, key: made.key, package: pin.package, body_mm: pin.body, parts: Object.fromEntries(c.parts.map(p => [map[p.id], `${p.value}: ${p.why}`])), regulator: reg, header: hrefs, notes };
  }

  // the package from above
  function pinSvg(pin, o = {}) {
    const n = pin.count, k = n / 4, ink = o.ink || '#1f2937', S = 18, side = (k + 1) * S, long = Math.max(...pin.pins.map(p => p.name.length)) * 7 + 34, W = side + 2 * long, x0 = long, y0 = long, out = [];
    const col = { power: '#b91c1c', ground: '#374151', in: '#1d4ed8', out: '#047857', analog: '#b45309', nc: '#9ca3af' };
    out.push(`<rect x="${x0}" y="${y0}" width="${side}" height="${side}" rx="4" fill="#f8fafc" stroke="${ink}" stroke-width="1.5"/><circle cx="${x0 + 12}" cy="${y0 + 12}" r="3.5" fill="${ink}"/><rect x="${x0 + side * 0.24}" y="${y0 + side * 0.24}" width="${side * 0.52}" height="${side * 0.52}" fill="none" stroke="#9ca3af" stroke-dasharray="4 3"/><text x="${x0 + side / 2}" y="${y0 + side / 2 - 2}" text-anchor="middle" font-size="13" font-weight="600" fill="${ink}">${esc(pin.name)}</text><text x="${x0 + side / 2}" y="${y0 + side / 2 + 14}" text-anchor="middle" font-size="${k < 8 ? 7.5 : 10}" fill="#6b7280">${esc(pin.package)}, top view</text>`);
    for (const p of pin.pins.slice(0, n)) {
      const i = +p.num - 1, s = Math.floor(i / k), j = i % k, d = (j + 1) * S, c = col[p.kind];
      if (s === 0 || s === 2) { const y = s === 0 ? y0 + d : y0 + side - d, l = s === 0, x = l ? x0 : x0 + side; out.push(`<rect x="${l ? x - 9 : x}" y="${y - 4}" width="9" height="8" fill="${c}"/><text x="${l ? x + 5 : x - 5}" y="${y + 3.5}" text-anchor="${l ? 'start' : 'end'}" font-size="8.5" fill="#6b7280">${p.num}</text><text x="${l ? x - 14 : x + 14}" y="${y + 4}" text-anchor="${l ? 'end' : 'start'}" font-size="11.5" fill="${c}">${esc(p.name)}</text>`); }
      else { const x = s === 1 ? x0 + d : x0 + side - d, b = s === 1, y = b ? y0 + side : y0; out.push(`<rect x="${x - 4}" y="${b ? y : y - 9}" width="8" height="9" fill="${c}"/><text transform="translate(${x + 3.5},${b ? y - 5 : y + 5}) rotate(-90)" text-anchor="${b ? 'start' : 'end'}" font-size="8.5" fill="#6b7280">${p.num}</text><text transform="translate(${x + 4},${b ? y + 14 : y - 14}) rotate(-90)" text-anchor="${b ? 'end' : 'start'}" font-size="11.5" fill="${c}">${esc(p.name)}</text>`); }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${W}" width="${W}" font-family="system-ui,Segoe UI,sans-serif">${out.join('')}</svg>`;
  }

  // the circuit around the chip as a drawing: the chip with a row for every pin, the parts at their pins, then the supply
  function appSvg(pin, c) {
    const ink = '#1f2937', muted = '#6b7280', tag = '#1d4ed8', o = [], out = Object.assign({}, c.nets), val = p => p.value.replace('uF', ' µF').replace('nF', ' nF') + (p.type === 'resistor' ? ' Ω' : '');
    const T = (x, y, s, a = 'start', f = ink, z = 11, w = '') => o.push(`<text x="${x}" y="${y}" text-anchor="${a}" fill="${f}" font-size="${z}"${w ? ` font-weight="${w}"` : ''}>${esc(s)}</text>`), L = (d, w = 1.2) => o.push(`<path d="${d}" fill="none" stroke="${ink}" stroke-width="${w}"/>`), dot = (x, y) => o.push(`<circle cx="${x}" cy="${y}" r="2.4" fill="${ink}"/>`);
    const gnd = (x, y) => L(`M${x} ${y}v5M${x - 8} ${y + 5}h16M${x - 5} ${y + 8}h10M${x - 2} ${y + 11}h4`), rail = (x, y, n) => { L(`M${x} ${y}v-5M${x - 8} ${y - 5}h16`); T(x, y - 9, n, 'middle', '#b91c1c', 10); };
    const netOf = p => Object.keys(c.nets).find(n => c.nets[n].includes(p)), ends = p => [netOf(p.id + '.1'), netOf(p.id + '.2')], done = new Set(), GAP = 74, H = 44;
    // a part from (x, y) down, or up when the other end is a supply
    const vert = (x, y, p, other, up) => {
      const s = up ? -1 : 1; dot(x, y); L(`M${x} ${y}v${9 * s}`);
      if (p.type === 'resistor') L(`M${x} ${y + 9 * s}${[4, -8, 8, -8, 8, -4].map((q, i) => `l${q} ${(i === 0 || i === 5 ? 2.5 : 5) * s}`).join('')}v${2 * s}`); else L(`M${x} ${y + 9 * s}v${8 * s}M${x - 9} ${y + 17 * s}h18M${x - 9} ${y + 22 * s}h18M${x} ${y + 22 * s}v${14 * s}`);
      T(x + 13, y + 18 * s + (up ? -2 : 3), p.id, 'start', ink, 10, 600); T(x + 13, y + 18 * s + (up ? 9 : 14), val(p), 'start', muted, 9.5);
      const e = y + 36 * s; if (other === 'GND') gnd(x, e); else if (up) rail(x, e, other); else { L(`M${x} ${e}v4`); T(x, e + 15, other, 'middle', tag, 10); }
    };
    const list = pin.pins.filter(p => p.kind !== 'nc').map(p => ({ p, net: netOf('U.' + p.num) })), seen = new Set(), rows = [];
    for (const r of list.filter(r => r.net !== 'GND')) {
      const ps = seen.has(r.net) ? [] : c.parts.filter(p => !done.has(p.id) && ends(p).includes(r.net) && !/supply input|output of the regulator/.test(p.why) && !(ends(p).some(n => n !== r.net && list.some(q => q.net === n) && n !== 'GND' && !/^[+]|^AVDD$/.test(n)))).filter(p => !(/^[+]/.test(r.net) && p.type === 'resistor')); seen.add(r.net); ps.forEach(p => done.add(p.id));
      const up = ps.filter(p => ends(p).some(n => n !== r.net && /^[+]|^AVDD$/.test(n))), down = ps.filter(p => !up.includes(p)); rows.push(Object.assign(r, { up, down, a: up.length ? 62 : 14, b: down.length ? 58 : 12 }));
    }
    const G = list.filter(r => r.net === 'GND'), half = rows.reduce((n, r) => n + r.a + r.b, 0) / 2, cols = [[], []]; let sum = 0; for (const r of rows) { cols[sum < half ? 0 : 1].push(r); sum += r.a + r.b; }
    const wide = l => Math.max(0, ...l.map(r => Math.max(r.up.length + r.down.length, 0) * GAP)) + 90, wl = wide(cols[0]), wr = wide(cols[1]), CW = 190, x0 = wl, x1 = wl + CW, top = 16, h = Math.max(...cols.map(l => l.reduce((n, r) => n + r.a + r.b, 0))) + 34;
    o.push(`<rect x="${x0}" y="${top}" width="${CW}" height="${h}" fill="#f8fafc" stroke="${ink}" stroke-width="1.6"/>`); T(x0 + CW / 2, top + h / 2 - 2, pin.name, 'middle', ink, 13, 600); T(x0 + CW / 2, top + h / 2 + 13, pin.package, 'middle', muted, 10);
    cols.forEach((l, k) => { let y = top + 8; for (const r of l) { y += r.a; const s = k ? 1 : -1, xe = k ? x1 : x0, all = [...r.up, ...r.down], end = xe + s * (all.length ? all.length * GAP + 6 : 34); L(`M${xe} ${y}H${end}`); T(xe - s * 6, y + 3.5, r.p.name, k ? 'end' : 'start', ink, 10.5); T(xe + s * 4, y - 3, r.p.num, k ? 'start' : 'end', muted, 8.5);
      all.forEach((p, i) => vert(xe + s * (k ? 26 + i * GAP : 66 + i * GAP) , y, p, ends(p).find(n => n !== r.net), r.up.includes(p))); T(end + s * 4, y + 3.5, r.net, k ? 'start' : 'end', /^[+]|^AVDD/.test(r.net) ? '#b91c1c' : tag, 10.5, 600); y += r.b; } });
    const yb = top + h; L(`M${x0 + CW / 2} ${yb}v10`); gnd(x0 + CW / 2, yb + 10); T(x0 + CW / 2, yb - 7, G.map(r => r.p.name).join(', ') + ' (' + G.map(r => r.p.num).join(', ') + ')', 'middle', ink, 9.5);
    // the supply: header, regulator, and what is left
    const y2 = yb + 66, rest = c.parts.filter(p => !done.has(p.id)), W0 = wl + CW + wr; T(6, y2 - 22, 'Supply and header', 'start', muted, 11, 600); let x = 20; const Y = y2 + 24, at = n => rest.filter(p => p.type === 'capacitor' && ends(p).includes(n));
    T(x - 14, Y + 3.5, '+3V3', 'start', '#b91c1c', 10.5, 600); L(`M${x + 20} ${Y}H${x + 150}`); at('+3V3').forEach((p, i) => { vert(x + 50 + i * GAP, Y, p, 'GND'); done.add(p.id); });
    if (c.core !== '+3V3') { o.push(`<rect x="${x + 150}" y="${Y - 22}" width="110" height="60" fill="#f8fafc" stroke="${ink}" stroke-width="1.4"/>`); T(x + 205, Y - 27, `Regulator, ${c.vcore || 1.2} V`, 'middle', ink, 10, 600); T(x + 155, Y + 3.5, 'IN'); T(x + 155, Y + 21, 'EN'); T(x + 255, Y + 3.5, 'OUT', 'end'); T(x + 205, Y + 34, 'GND', 'middle', ink, 9.5); L(`M${x + 150} ${Y + 17}h-12v-17`); dot(x + 138, Y); gnd(x + 205, Y + 38);
    x += 260; L(`M${x} ${Y}h${120}`); at(c.core).filter(p => !done.has(p.id)).forEach((p, i) => { vert(x + 40 + i * GAP, Y, p, 'GND'); done.add(p.id); }); T(x + 124, Y + 3.5, c.core, 'start', '#b91c1c', 10.5, 600); x += 180; } else x += 170;
    for (const p of c.parts.filter(q => !done.has(q.id))) { const [a, b] = ends(p); T(x, Y + 3.5, a, 'start', '#b91c1c', 10.5, 600); L(`M${x + 38} ${Y}h14${[2.5, 5, 5, 5, 5, 2.5].map((q, i) => `l${q} ${[-5, 10, -10, 10, -10, 5][i]}`).join('')}h14`); T(x + 66, Y - 10, p.id + '  ' + val(p), 'middle', ink, 10); T(x + 96, Y + 3.5, b, 'start', '#b91c1c', 10.5, 600); x += 150; }
    const hy = Y + 78, cw = 54; T(6, hy + 15, 'J1'); c.header.forEach((n, i) => { const q = i % 14, r = Math.floor(i / 14), hx = 28 + q * cw, yy = hy + r * 38; o.push(`<rect x="${hx}" y="${yy}" width="${cw}" height="30" fill="#f8fafc" stroke="${ink}"/>`); T(hx + cw / 2, yy + 11, i + 1, 'middle', muted, 8.5); T(hx + cw / 2, yy + 24, n, 'middle', tag, n.length > 7 ? 7.5 : 9.5); });
    const W = Math.max(W0, x + 10, 34 + Math.min(14, c.header.length) * cw), HH = hy + Math.ceil(c.header.length / 14) * 38 + 4;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${HH}" width="${W}" font-family="system-ui,Segoe UI,sans-serif">${o.join('')}</svg>`;
  }

  // every analog block of the chip with its netlist: from the finished blocks, the open analog design, or the library
  function analogParts(cfg, o = {}) {
    const C = CP(), A = AN(), names = [...new Set([...(cfg.blocks || []).map(b => b.name), ...((C.blockModel(C.designOnly(cfg.files), cfg.top) || { blocks: [] }).blocks.filter(b => b.analog).map(b => b.module))])];
    const has = (t, n) => new RegExp('^\\s*\\.subckt\\s+' + n + '\\b', 'im').test(t || '');
    return names.map(n => { const lib = A && [...Object.values(A.TEMPLATES), Object.entries(A.SIZED).reduce((x, [k, y]) => A.setParam(x, k, y), A.ECG_DRAFT)].map(x => x.netlist || x.text || x).find(t => typeof t === 'string' && has(t, n)); return { name: n, netlist: (o.netlists || {})[n] || (o.analog && has(o.analog.netlist, n) ? o.analog.netlist : '') || lib || '' }; });
  }

  // job: the finished build (may be missing). o: { analog: the saved analog design, png: data URL of the layout, date, sim: true when the testbench passed }
  function datasheet(cfg, job, o = {}) {
    const C = CP(), pin = pinout(cfg); if (pin.error) throw new Error(pin.error);
    const c = circuit(pin), m = (job && job.metrics) || {}, done = job && (job.state === 'done' || (job.files || []).includes('gds')), s = done ? C.summary(m, job) : {}, A = typeof ChipAnalog !== 'undefined' ? ChipAnalog : null;
    const about = o.about || intro(cfg.files, cfg.top), model = C.blockModel(C.designOnly(cfg.files), cfg.top), dia = C.blockSvg(C.designOnly(cfg.files), cfg.top, { ink: '#1f2937', muted: '#6b7280' }), notes = portNotes(cfg.files, cfg.top);
    const ana = o.analog && o.analog.last && (o.analog.last.rows || []).length && new RegExp('\\.subckt\\s+(' + Object.keys(Object.fromEntries((cfg.blocks || []).map(b => [b.name, 1]))).concat('\\0').join('|') + ')\\b', 'i').test(o.analog.netlist || '') ? o.analog : null;
    const per = +cfg.period > 0 ? 1000 / cfg.period : null, f = (v, d = 2) => +(+v).toFixed(d), proc = { 'ihp-sg13g2': 'IHP SG13G2, 130 nm', sky130A: 'SkyWater SKY130, 130 nm', gf180mcuD: 'GlobalFoundries GF180MCU, 180 nm' }[cfg.pdk] || cfg.pdk;
    const signals = pin.pins.filter(p => !p.supply && p.kind !== 'nc'), feat = [];
    if (model) for (const b of model.blocks) feat.push(`${b.analog ? 'Analog block' : 'Logic block'} <b>${esc(b.module)}</b>`);
    feat.push(`${signals.filter(p => p.kind !== 'analog').length} digital and ${signals.filter(p => p.kind === 'analog').length} analog pins`, pin.vcore === 3.3 ? 'One supply: 3.3 V' : `Supplies: ${pin.vcore} V for the core, 3.3 V for the pins`);
    if (cfg.clock) feat.push(`Clock <b>${esc(cfg.clock)}</b>${notes[cfg.clock] ? ': ' + esc(notes[cfg.clock]) : per ? `, built for ${f(per, 1)} MHz` : ''}`);
    feat.push(`${pin.package}, ${pin.body} × ${pin.body} mm, 0.5 mm pitch`, `Process: ${esc(proc)}`);
    const rows = [], row = (name, min, typ, max, unit, src) => rows.push(`<tr><td>${name}</td><td>${min ?? ''}</td><td>${typ ?? ''}</td><td>${max ?? ''}</td><td>${unit}</td><td>${src}</td></tr>`);
    if (s.power != null) row('Power of the logic', '', f(s.power * 1e3, 3), '', 'mW', 'estimate of the layout tool');
    if (s.fmax) row('Fastest clock', '', '', f(s.fmax, 1), 'MHz', 'timing analysis after layout');
    if (ana) for (const r of ana.last.rows) if (r.pass != null) row(esc(r.label), r.min ?? '', f(r.value, r.digits ?? 2), r.max ?? '', esc(r.unit || ''), 'simulation, typical corner');
    const chk = done ? [['Layout rules (DRC)', s.kdrc != null ? s.kdrc : s.drc], ['Layout matches the netlist (LVS)', s.lvs], ['Antenna', s.antenna], ['Metal density', s.density], ['Timing (setup)', s.setupViol], ['Timing (hold)', s.holdViol]].filter(x => x[1] != null) : [];
    const kind = { in: 'Input', out: 'Output', analog: 'Analog', power: 'Supply', ground: 'Ground', nc: '–' }, group = {};
    for (const p of pin.pins) { const k = p.supply ? p.supply + (p.name === 'EP' ? 'ep' : '') : p.kind === 'nc' ? 'nc' : p.name; (group[k] = group[k] || []).push(p); }
    const V = typeof RtlView !== 'undefined' ? RtlView : typeof require !== 'undefined' ? require('./rtlview.js') : null, AS = AN(), parts = analogParts(cfg, o), rtl = o.rtl && V ? V.modules(o.rtl) : [], order = [cfg.top, ...rtl.map(m => m.name).filter(n => n !== cfg.top)];
    const anaSch = parts.map(p => {
      if (!p.netlist || !AS) return `<h3>${esc(p.name)}</h3><p class="muted">The netlist of this block is not on this PC, so its schematic is missing.</p>`;
      let g = ''; try { g = AS.schematicSvg(p.netlist, { proc: o.proc, ink: '#111827', muted: '#6b7280', accent: '#1d4ed8' }); } catch (e) { }
      return `<h3>${esc(p.name)}</h3>${g ? `<figure>${g}</figure>` : '<p class="muted">This netlist could not be drawn.</p>'}`;
    }).join('');
    const digSch = order.map(n => rtl.find(m => m.name === n)).filter(Boolean).map(m => `<h3>${esc(m.name)}</h3><p class="muted" style="margin:0 0 6px">${m.registers} register bits, ${m.cells} operators${m.blocks ? `, ${m.blocks} blocks inside` : ''}</p><div class="rtl">${m.drawings.map(d => `<div>${d}</div>`).join('')}</div>`).join('');
    const sch = `<h2 class="page">Schematics</h2><p class="muted" style="margin:0 0 4px">Wires with the same name are connected.</p>${anaSch ? '<h2 class="sub">Analog blocks: transistors</h2>' + anaSch : ''}${digSch ? '<h2 class="sub">Logic: registers and operators</h2><p class="muted" style="margin:0">Green: register. Blue: multiplexer, the input chosen by <b>sel</b> goes through. Yellow: operator. n1, n2 … are inner wires of one module. any: the value does not matter.</p>' + digSch : `<p class="muted">${esc(o.rtlError ? 'The logic could not be drawn: ' + o.rtlError : 'The schematics of the logic need the chip tools on this PC.')}</p>`}`;
    const title = o.title || pin.name.toUpperCase().replace(/_/g, '-'), date = o.date || new Date().toISOString().slice(0, 10);
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)} datasheet</title><style>
@page{size:A4;margin:16mm 14mm}*{box-sizing:border-box}body{font:13px/1.5 "Segoe UI",system-ui,sans-serif;color:#1f2937;max-width:820px;margin:0 auto;padding:24px}
header{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:3px solid #1d4ed8;padding-bottom:8px;margin-bottom:14px}h1{font-size:28px;margin:0;letter-spacing:-.01em}h2{font-size:16px;margin:26px 0 8px;color:#1d4ed8;break-after:avoid}
.muted{color:#6b7280}.cols{display:grid;grid-template-columns:1fr 1fr;gap:22px}ul{margin:0;padding-left:18px}table{border-collapse:collapse;width:100%;font-size:12px}th{text-align:left;background:#eef2ff}th,td{border:1px solid #d1d5db;padding:4px 7px;vertical-align:top}tr{break-inside:avoid}
h2.page{break-before:page}h2.sub{font-size:14px;color:#1f2937;margin:16px 0 4px}h3{font-size:13px;margin:14px 0 4px;break-after:avoid}.rtl{display:flex;flex-wrap:wrap;gap:12px 22px;align-items:flex-start}.rtl>div{break-inside:avoid;max-width:100%}.rtl svg{max-width:100%;height:auto}figure{margin:0;text-align:center;break-inside:avoid}figure svg,figure img{max-width:100%;height:auto}.note{background:#fffbeb;border:1px solid #fde68a;border-radius:6px;padding:8px 10px;margin:10px 0}.print{position:fixed;right:18px;top:14px;font:13px system-ui;padding:7px 14px;border:0;border-radius:6px;background:#1d4ed8;color:#fff;cursor:pointer}@media print{.print{display:none}body{padding:0;max-width:none}}@media(max-width:640px){.cols{grid-template-columns:1fr}}</style></head><body>
<button class="print" onclick="print()">Print or save as PDF</button>
<header><div><h1>${esc(title)}</h1><div class="muted">${esc(o.subtitle || (model && model.blocks.some(b => b.analog) ? 'Mixed-signal integrated circuit' : 'Digital integrated circuit'))}</div></div><div class="muted" style="text-align:right">Preliminary datasheet<br>${esc(date)}</div></header>
<div class="note">${o.measured ? 'The characteristics come from simulation and layout analysis. What was measured on real chips is in the table "Measured on silicon".' : 'Preliminary: the figures come from simulation and layout analysis. Nothing in this datasheet has been measured on silicon yet.'}</div>
<div class="cols"><div><h2 style="margin-top:6px">Description</h2><p style="margin:0">${esc(about || `${title} is an integrated circuit designed in ChipPilot.`)}</p></div><div><h2 style="margin-top:6px">Features</h2><ul>${feat.map(x => `<li>${x}</li>`).join('')}</ul></div></div>
${dia ? `<h2>Block diagram</h2><figure>${dia}</figure>` : ''}
<h2>Pin configuration</h2><figure>${pinSvg(pin)}</figure>
<h2>Pin description</h2><table><tr><th>Pin</th><th>Name</th><th>Type</th><th>Description</th></tr>${Object.values(group).map(g => `<tr><td>${g.map(p => p.num).join(', ')}</td><td><b>${esc(g[0].name)}</b></td><td>${kind[g[0].kind]}</td><td>${esc(g[0].note || '')}</td></tr>`).join('')}</table>
<h2>Recommended operating conditions</h2><table><tr><th>Parameter</th><th>Min</th><th>Typical</th><th>Max</th><th>Unit</th></tr><tr><td>Core supply VDD</td><td>${+(pin.vcore * .9).toFixed(2)}</td><td>${pin.vcore}</td><td>${+(pin.vcore * 1.1).toFixed(2)}</td><td>V</td></tr><tr><td>Supply of the pins IOVDD</td><td>3.0</td><td>3.3</td><td>3.6</td><td>V</td></tr><tr><td>Digital input, low</td><td>0</td><td></td><td>0.8</td><td>V</td></tr><tr><td>Digital input, high</td><td>2.0</td><td></td><td>IOVDD</td><td>V</td></tr>${per ? `<tr><td>Clock frequency (the design was built for)</td><td></td><td></td><td>${f(per, 1)}</td><td>MHz</td></tr>` : ''}</table>
<p class="muted" style="margin:4px 0 0">Supply ranges are the usual ±10 % of the process; the input levels are typical 3.3 V CMOS levels. Confirm both with the foundry's documents.</p>
${rows.length ? `<h2>Electrical characteristics</h2><table><tr><th>Parameter</th><th>Min</th><th>Typical</th><th>Max</th><th>Unit</th><th>Source</th></tr>${rows.join('')}</table>` : ''}
${o.measured || ''}
<h2>Typical application</h2><figure>${appSvg(pin, c)}</figure><table style="margin-top:10px"><tr><th>Part</th><th>Value</th><th>Between</th><th>Purpose</th></tr>${c.parts.map(p => `<tr><td>${p.id}</td><td>${esc(p.value.replace('uF', ' µF').replace('nF', ' nF'))}${p.type === 'resistor' ? ' Ω' : ''}</td><td>${Object.entries(c.nets).filter(([, l]) => l.some(x => x.startsWith(p.id + '.'))).map(([n]) => esc(n)).join(' and ')}</td><td>${esc(p.why)}</td></tr>`).join('')}<tr><td>U2</td><td>TLV70012</td><td>+3V3 and +1V2</td><td>1.2 V regulator for the core</td></tr></table>${c.notes.length ? `<ul class="muted" style="margin-top:6px">${c.notes.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
<h2>Package and die</h2><table><tr><td>Package</td><td>${pin.package}, ${pin.body} × ${pin.body} mm, pitch 0.5 mm, exposed pad connected to ground</td></tr><tr><td>Die</td><td>${s.w ? `${f(s.w / 1000, 2)} × ${f(s.h / 1000, 2)}` : `${f(pin.die / 1000, 2)} × ${f(pin.die / 1000, 2)}`} mm, ${pin.pads} bond pads</td></tr><tr><td>Process</td><td>${esc(proc)}</td></tr>${s.cells ? `<tr><td>Logic</td><td>${s.cells} cells</td></tr>` : ''}</table>
${o.png ? `<figure style="margin-top:12px"><img src="${o.png}" alt="Layout of the chip" style="max-height:420px"><figcaption class="muted">Layout of the chip</figcaption></figure>` : ''}
<h2>Design verification</h2>${chk.length ? `<table><tr><th>Check</th><th>Errors</th></tr>${chk.map(x => `<tr><td>${x[0]}</td><td>${x[1] ? x[1] : 'none'}</td></tr>`).join('')}</table>` : '<p class="muted" style="margin:0">The chip has not been built yet, so there are no layout checks.</p>'}${o.sim ? '<p style="margin:6px 0 0">The testbench of the design passes.</p>' : ''}
${sch}
<p class="muted" style="margin-top:22px;border-top:1px solid #d1d5db;padding-top:8px">Made with ChipPilot from the design files of ${esc(pin.name)}. ${esc(date)}</p></body></html>`;
  }

  return { pinout, circuit, testCircuit, placeTest, PICO, SIZES, partInput, place, pinSvg, appSvg, analogParts, datasheet, portNotes, intro };
})();
if (typeof module !== 'undefined') module.exports = ChipBoard;
