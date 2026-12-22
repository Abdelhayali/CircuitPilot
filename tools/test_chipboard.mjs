// The chip as a part on a board, its datasheet, and the library of digital blocks:   node tools/test_chipboard.mjs
import { createRequire } from 'node:module';
const R = createRequire(import.meta.url), B = R('../js/chipboard.js'), C = R('../js/chippilot.js');
let pass = 0, fail = 0; const ok = (c, w) => { if (c) pass++; else { fail++; console.log('FAIL ' + w); } };
const cfgOf = (s, o = {}) => Object.assign({ files: s.files, top: s.name, kind: 'chip', pdk: 'ihp-sg13g2', clock: 'clk', period: 1000, drive: 16, blocks: [] }, o);
const ecg = cfgOf(C.SAMPLES.ecg_uart), pin = B.pinout(ecg);
ok(pin.package === 'QFN-20-EP' && pin.pins.length === 21 && new Set(pin.pins.map(p => p.num)).size === 21, 'the ECG chip fits a QFN-20: ' + (pin.error || pin.package));
ok(['clk', 'rst_n', 'tx', 'inp', 'inn', 'vref', 'ib_amp', 'ib_adc', 'avdd', 'avss', 'aout', 'VDD', 'VSS', 'IOVDD', 'IOVSS'].every(n => pin.pins.filter(p => p.name === n).length === 1), 'every pad is one pin');
ok(pin.pins.find(p => p.name === 'vref').note.startsWith('0.45 V') && pin.pins.find(p => p.name === 'rst_n').note === 'Reset, active low', 'the comments behind the ports describe the pins');
const c = B.circuit(pin), val = why => (c.parts.find(p => p.why.includes(why)) || {}).value;
ok(c.nets.GND.includes('U.21') && c.nets['+3V3'].some(p => p === 'U.' + pin.pins.find(x => x.name === 'IOVDD').num) && c.nets['+1V2'].some(p => p === 'U.' + pin.pins.find(x => x.name === 'VDD').num), 'supplies: 3.3 V for the pins, 1.2 V for the core, the pad under the chip to ground');
ok(val('about 1 µA') === '620k' && val('about 0.5 µA') === '1.2M' && val('0.45 V for vref, from') === '160k', 'bias resistors and the reference divider from the comments');
const all = Object.values(c.nets).flat(); ok(new Set(all).size === all.length && pin.pins.filter(p => p.kind !== 'nc').every(p => all.includes('U.' + p.num)), 'every used pin is on exactly one net');
const mine = B.pinout(cfgOf(C.SAMPLES.ecg_uart, { kind: 'core' })), wide = B.pinout(cfgOf(C.SAMPLES.alu)), big = B.pinout(cfgOf(C.SAMPLES.ecg_uart, { blocks: [{ name: 'ecg_amp', bw: 500, bh: 500 }, { name: 'ramp_adc', bw: 300, bh: 300 }] }));
ok(/pads/.test(mine.error) && wide.package === 'QFN-40-EP' && wide.pins.some(p => p.name === 'a7'), 'a core without pads is refused; a bus gives one pin per bit');
ok(big.die > pin.die && big.count >= pin.count && (big.count / 4 - 1) * 0.5 - 0.4 > big.die / 1000, 'a larger die gets a package that can hold it: ' + big.package + ', die ' + big.die);
const h = B.datasheet(ecg, null, { date: '2026-01-02' });
ok(/<h1>ECG-UART<\/h1>/.test(h) && /not been built yet/.test(h) && /Preliminary/.test(h) && !/undefined|NaN|\[object/.test(h) && (h.match(/<svg/g) || []).length >= 3 && /need the chip tools/.test(h), 'the datasheet before a build');
const h2 = B.datasheet(Object.assign({}, ecg, { blocks: [{ name: 'ecg_amp' }] }), { state: 'done', top: 'chip_top', full: true, files: ['gds'], metrics: {} }, { analog: { netlist: '.subckt ecg_amp a b\n.ends', last: { rows: [{ label: 'Gain', value: 39.9, digits: 1, unit: 'dB', min: 38, max: 42, pass: true }] } } });
ok(/<td>Gain<\/td><td>38<\/td><td>39.9<\/td><td>42<\/td><td>dB<\/td>/.test(h2), 'measured figures of the analog block are in the table');
// schematics: the application circuit, transistors, registers and operators
const V = R('../js/rtlview.js'), app = B.appSvg(pin, c); ok(c.parts.every(p => app.split('>' + p.id + '<').length === 2 || app.includes('>' + p.id + '  ')) && c.header.every(n => app.includes('>' + n + '<')) && !/NaN|undefined/.test(app), 'the application circuit shows every part once and the header');
const bench = { modules: { cnt: { ports: { clk: { direction: 'input', bits: [2] }, en: { direction: 'input', bits: [3] }, q: { direction: 'output', bits: [4, 5] } }, netnames: { clk: { bits: [2] }, en: { bits: [3] }, q: { bits: [4, 5] } }, cells: {
  a: { type: '$add', port_directions: { A: 'input', B: 'input', Y: 'output' }, connections: { A: [4, 5], B: ['1', '0'], Y: [6, 7] } }, m: { type: '$mux', port_directions: { A: 'input', B: 'input', S: 'input', Y: 'output' }, connections: { A: [4, 5], B: [6, 7], S: [3], Y: [8, 9] } },
  r: { type: '$dff', parameters: { CLK_POLARITY: '1' }, port_directions: { CLK: 'input', D: 'input', Q: 'output' }, connections: { CLK: [2], D: [8, 9], Q: [4, 5] } } } } } };
const mv = V.modules(bench); ok(mv.length === 1 && mv[0].registers === 2 && mv[0].cells === 2 && mv[0].drawings.length === 1 && ['>+<', '>sel<', '>reg<', '>en<', '>q<', '>2 bits<'].every(x => mv[0].drawings[0].includes(x)), 'a counter with enable is one drawing: adder, multiplexer, register');
const h3 = B.datasheet(ecg, null, { rtl: bench, netlists: { ecg_amp: '.subckt ecg_amp inp out vdd vss\n* gain stage\nXM1 out inp vss vss sg13_lv_nmos w=1u l=1u\nXM2 out inp vdd vdd sg13_lv_pmos w=2u l=1u\n.ends' } }); ok(/gain stage/.test(h3) && />cnt</.test(h3) && /netlist of this block is not on this PC/.test(h3) === !B.analogParts(ecg).find(x => x.name === 'ramp_adc').netlist, 'the datasheet has the transistor and logic schematics');
// into a schematic, with a stand-in for the app's tools
const log = []; let n = {}; const exec = async (name, i) => { log.push([name, i]); if (name === 'create_part') return { key: 'LIB_X' }; if (name === 'add_components') return i.components.map(x => { if (x.lcsc === 'C69446') throw new Error('offline'); const p = x.lcsc ? 'U' : { capacitor: 'C', resistor: 'R', connector: 'J' }[x.type]; n[p] = (n[p] || 6) + 1; return { ref: p + n[p] }; }); return { ok: true }; };
const r = await B.place(ecg, exec), con = log.filter(x => x[0] === 'connect').pop()[1].connections;
ok(r.ref === 'U7' && ecg.board.key === 'LIB_X' && con.find(x => x.net === 'GND').pins.includes('U7.21') && con.find(x => x.net === '+1V2').pins.some(p => /^J7\./.test(p)) && con.every(x => x.pins.every(p => /^[UCRJ]\d+\.\d+$/.test(p) && !/^[CR][1-6]\./.test(p))), 'placed next to parts that are there already; without the regulator 1.2 V come in on the header');
log.length = 0; const again = await B.place(ecg, exec, (ref, key) => ref === 'U7' && key === 'LIB_X'); ok(again.updated && !again.pins_changed && log.map(x => x[0]).join() === 'update_part', 'a second time only the part is updated');
for (const b of C.DLIB.BLOCKS) { const x = C.libBlock(b.id), m = C.modules(x.files).find(q => q.name === b.top); ok(x && m && m.ports.length && b.cells > 0 && C.benchOf(x.files, x.top) && C.DLIB.FAMILIES.includes(b.family) && !C.check({ files: x.files, top: x.top, clock: x.clock, period: b.period, pdk: 'ihp-sg13g2', kind: 'core' }).some(i => i.level === 'error'), 'digital block ' + b.id); }
ok(Object.keys(C.parseReply('Here.\nBLOCK: uart\nNEXT: ask').files).join() === 'uart.v' && /rv_mcu/.test(C.libText()), 'the assistant takes a block from the library');
console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
