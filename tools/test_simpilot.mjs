// Tests of SimPilot's schematic reader (js/simpilot.js build()) on a small hand-made design, solved with js/simcore.js.
//   node tools/test_simpilot.mjs
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
globalThis.SimCore = require('../js/simcore.js');
const P = require('../js/pilots.js'), Sim = require('../js/simpilot.js'), S = globalThis.SimCore;
let failed = 0, passed = 0;
const near = (got, want, tol, what) => { if (Math.abs(got - want) <= tol) passed++; else { failed++; console.log(`  FAIL ${what}: got ${got}, want ${want} ± ${tol}`); } };
const ok = (c, what) => { if (c) passed++; else { failed++; console.log('  FAIL ' + what); } };
// pins of the built-in symbols (as js/lib.js has them) and of the library parts of the test design
const PINS = { resistor: [['1', '1'], ['2', '2']], capacitor: [['1', '1'], ['2', '2']], led: [['1', 'K'], ['2', 'A']], diode: [['1', 'K'], ['2', 'A']], opamp: [['2', 'IN-'], ['3', 'IN+'], ['6', 'OUT'], ['7', 'V+'], ['4', 'V-']],
  regulator: [['1', 'IN'], ['2', 'GND'], ['3', 'OUT']], nmos: [['1', 'G'], ['2', 'S'], ['3', 'D']], battery: [['1', '+'], ['2', '-']], switch: [['1', '1'], ['2', '2']], potentiometer: [['1', '1'], ['2', 'W'], ['3', '3']] };
const lib = {
  MCP6002: { name: 'MCP6002-I/SN', pins: [['1', 'OUTA'], ['2', 'INA-'], ['3', 'INA+'], ['4', 'VSS'], ['5', 'INB+'], ['6', 'INB-'], ['7', 'OUTB'], ['8', 'VDD']].map(([num, name]) => ({ num, name })) },
  LDO: { name: 'AP2112K-3.3TRG1', description: 'LDO regulator 600mA', pins: [['1', 'VIN'], ['2', 'GND'], ['3', 'EN'], ['4', 'NC'], ['5', 'VOUT']].map(([num, name]) => ({ num, name })) },
  MCU: { name: 'XIAO nRF52840', pins: [['1', 'D0'], ['2', '3V3'], ['3', 'GND']].map(([num, name]) => ({ num, name })) },
};
const design = { name: 'test', lib, components: [], nets: {} };
const add = (ref, type, value, conn, extra = {}) => { design.components.push(Object.assign({ ref, type, value, footprint: '0603' }, extra)); for (const [pin, net] of Object.entries(conn)) (design.nets[net] = design.nets[net] || []).push(ref + '.' + pin); };
const h = { pins: c => c.type === 'part' ? lib[c.lcsc].pins : (PINS[c.type] || []).map(([num, name]) => ({ num, name })), partText: c => [c.value, c.type === 'part' ? lib[c.lcsc].name + ' ' + (lib[c.lcsc].description || '') : c.type].join(' '),
  parseValue: P.parseValue, railVolts: P.railVolts, isGround: n => /^(GND|AGND)$/i.test(n), isPower: n => /^(GND|AGND)$/i.test(n) || /^\+/.test(n) || /^(VBAT|VBUS|VCC)$/i.test(n) };

// battery → LDO → +3V3; half-supply reference; high-pass 0.5 Hz; first stage gain 11; second stage inverting gain -10 with a 40 Hz low-pass
add('BT1', 'battery', '3.7V', { 1: 'VBAT', 2: 'GND' });
add('U2', 'part', 'AP2112K-3.3', { 1: 'VBAT', 2: 'GND', 3: 'VBAT', 5: '+3V3' }, { lcsc: 'LDO' });
add('C5', 'capacitor', '1u', { 1: '+3V3', 2: 'GND' });
add('R1', 'resistor', '100', { 1: '+3V3', 2: 'VREF' }, { footprint: '0805' }); add('R2', 'resistor', '100', { 1: 'VREF', 2: 'GND' }, { footprint: '0805' }); add('C1', 'capacitor', '470u', { 1: 'VREF', 2: 'GND' });
add('C2', 'capacitor', '1u', { 1: 'ECG_IN', 2: 'HP' }); add('R3', 'resistor', '318k', { 1: 'HP', 2: 'VREF' });
add('U1', 'part', 'MCP6002', { 3: 'HP', 2: 'FB1', 1: 'S1', 4: 'GND', 8: '+3V3', 5: 'VREF', 6: 'FB2', 7: 'ECG_OUT' }, { lcsc: 'MCP6002' });
add('R4', 'resistor', '100k', { 1: 'S1', 2: 'FB1' }); add('R5', 'resistor', '10k', { 1: 'FB1', 2: 'VREF' });
add('R6', 'resistor', '10k', { 1: 'S1', 2: 'FB2' }); add('R7', 'resistor', '100k', { 1: 'FB2', 2: 'ECG_OUT' }); add('C3', 'capacitor', '39.8n', { 1: 'FB2', 2: 'ECG_OUT' });
add('D1', 'led', 'red', { 2: '+3V3', 1: 'LEDK' }); add('R8', 'resistor', '1k', { 1: 'LEDK', 2: 'GND' });
add('U3', 'part', 'XIAO nRF52840', { 1: 'ECG_OUT', 2: '+3V3', 3: 'GND' }, { lcsc: 'MCU' });
add('R9', 'resistor', '4k7x', { 1: '+3V3', 2: 'GND' });

console.log('reading the schematic');
let b = Sim.build(design, h, { input: { net: 'ECG_IN', offset: 0 } }, 'op');
const kinds = Object.fromEntries(b.parts.map(p => [p.ref, p.kind]));
ok(kinds.U1 === 'opamp' && kinds.U2 === 'reg' && kinds.U3 === 'ic' && kinds.BT1 === 'V' && kinds.D1 === 'D', 'kinds: ' + JSON.stringify(kinds));
ok(b.ckt.els.filter(e => e.t === 'OP').length === 2, 'both amplifiers of the dual op-amp are found');
const opA = b.ckt.els.find(e => e.t === 'OP' && e.out === 'S1'), opB = b.ckt.els.find(e => e.t === 'OP' && e.out === 'ECG_OUT');
ok(opA && opA.inp === 'HP' && opA.inn === 'FB1' && opA.vp === '+3V3' && opA.vn === '0', 'amplifier A pins'); ok(opB && opB.inp === 'VREF' && opB.inn === 'FB2', 'amplifier B pins'); ok(opA.gbw === 1e6, 'MCP6002 figures used');
const reg = b.ckt.els.find(e => e.t === 'REG'); ok(reg && reg.vin === 'VBAT' && reg.out === '+3V3' && reg.vset === 3.3 && reg.dropout === 0.25, 'regulator read: ' + JSON.stringify(reg));
ok(b.notes.some(n => /R9/.test(n)) && kinds.R9 === 'bad', 'a value that is not understood is reported, not guessed');
ok(!b.ckt.els.some(e => e.t === 'V' && e.p === '+3V3'), 'no extra source on a regulated rail'); ok(b.ckt.els.some(e => e.t === 'V' && e.p === 'VBAT' && e.dc === 3.7), 'the battery is the supply');

console.log('operating point');
let o = S.op(b.ckt); ok(o.ok, 'solves');
near(o.v['+3V3'], 3.3, 0.01, '+3V3'); near(o.v.VREF, 1.65, 0.01, 'half-supply reference'); near(o.v.S1, 1.65, 0.02, 'first stage rests at the reference'); near(o.v.ECG_OUT, 1.65, 0.03, 'output rests at the reference');
const rails = Sim.railCurrents(b, o), bat = rails.find(r => r.rail === 'BT1'), r33 = rails.find(r => r.rail === '+3V3');
// load on 3V3: reference divider 3.3 V / 200 Ω = 16.5 mA, LED (3.3 - 1.8) / 1k ≈ 1.5 mA, two amplifiers 200 µA
near(r33.amps * 1e3, 18.2, 0.3, '+3V3 current in mA'); near((bat.amps - r33.amps) * 1e6, 55, 6, 'battery current = load + the regulator’s own 55 µA');
ok(Sim.findings(b, o).length === 0, 'no findings on a healthy circuit: ' + JSON.stringify(Sim.findings(b, o)));

console.log('frequency response');
b = Sim.build(design, h, { input: { net: 'ECG_IN' } }, 'ac');
const a = S.ac(b.ckt, { source: 'VSIG', fstart: 0.01, fstop: 1e5, points: 50 }), d = S.describe(a.f, a.v.ECG_OUT);
ok(a.ok && d.kind === 'band-pass', 'band-pass'); near(d.peakGain, 110, 4, 'gain 11 × 10'); near(d.lo, 0.5, 0.04, 'lower corner 0.5 Hz'); near(d.hi, 40, 2.5, 'upper corner 40 Hz');

console.log('findings on a broken circuit');
const bad = JSON.parse(JSON.stringify(design)); bad.components.find(c => c.ref === 'R2').value = '1k';    // reference pulled to 33 mV: the second stage saturates
bad.components.find(c => c.ref === 'R8').value = '10';                                                     // LED resistor far too small
let bb = Sim.build(bad, h, { input: { net: 'ECG_IN' } }, 'op'), bo = S.op(bb.ckt), f = Sim.findings(bb, bo);
ok(bo.ok, 'solves'); ok(f.some(x => /D1/.test(x.text) && /mA/.test(x.text)), 'the overloaded LED is found'); ok(f.some(x => /R8/.test(x.text) && /mW/.test(x.text)), 'the overloaded resistor is found: ' + f.map(x => x.text).join(' | '));
const low = JSON.parse(JSON.stringify(design)); low.components.find(c => c.ref === 'BT1').value = '3.0V';
bb = Sim.build(low, h, {}, 'op'); bo = S.op(bb.ckt); f = Sim.findings(bb, bo);
ok(f.some(x => /U2/.test(x.text) && /too low/.test(x.text)), 'a regulator in dropout is found'); near(bo.v['+3V3'], 2.75, 0.02, 'and the rail is the input minus the dropout');

console.log('time response and power-up');
b = Sim.build(design, h, { input: { net: 'ECG_IN', amp: 0.001, freq: 10 } }, 'sine');
let t = S.tran(b.ckt, { tstop: 0.5, steps: 5000 }); ok(t.ok, 'sine solves');
const y = t.v.ECG_OUT.subarray(2500); near(Math.max(...y) - Math.min(...y), 0.002 * 110 * 0.97, 0.02, 'a 2 mV p-p input at 10 Hz comes out about 0.21 V p-p');
b = Sim.build(design, h, { rampMs: 1 }, 'power'); t = S.tran(b.ckt, { tstop: 0.02, steps: 4000, start: 'zero' });
ok(t.ok, 'power-up solves'); near(t.v['+3V3'][t.v['+3V3'].length - 1], 3.3, 0.02, 'the rail ends at 3.3 V'); ok(Math.max(...t.v['+3V3']) < 3.35, 'no overshoot');
ok(!b.ckt.els.some(e => e.t === 'V' && e.supply === 'BT1' && e.wave), 'a battery does not ramp'); 

console.log('settings and helpers');
near(Sim.regVolts('AMS1117-3.3', null, P.railVolts), 3.3, 1e-9, 'AMS1117-3.3'); near(Sim.regVolts('XC6206P332MR', null, P.railVolts), 3.3, 1e-9, 'XC6206P332'); near(Sim.regVolts('LM7805', null, P.railVolts), 5, 1e-9, '7805'); near(Sim.regVolts('MCP1700-33', null, P.railVolts), 3.3, 1e-9, 'MCP1700-33'); near(Sim.regVolts('LDO', '+1V8', P.railVolts), 1.8, 1e-9, 'from the net name');
b = Sim.build(design, h, { skip: { D1: true }, models: { U3: { ima: 5 }, U1: { gbw: 5e6 } } }, 'op'); o = S.op(b.ckt);
near(Sim.railCurrents(b, o).find(r => r.rail === '+3V3').amps * 1e3, 16.5 + 0.2 + 5, 0.1, 'an IC with a given current and an LED left out');
ok(b.ckt.els.find(e => e.t === 'OP').gbw === 5e6, 'a changed figure is used');
for (const [v, want] of [['4.7k', 4700], ['2k2', 2200], ['100n', 1e-7], ['10uF', 1e-5], ['0R', 0], ['1M', 1e6], ['4R7', 4.7], ['22p', 22e-12], ['10 kΩ', 1e4], ['0.1µF', 1e-7], ['3.3', 3.3]]) near(P.parseValue(v), want, Math.abs(want) * 1e-9 + 1e-18, 'value ' + v);
ok(isNaN(P.parseValue('red')), 'a word is not a number'); near(P.railVolts('+3V3'), 3.3, 1e-9, '+3V3'); near(P.railVolts('+5V'), 5, 1e-9, '+5V'); near(P.railVolts('+1V8'), 1.8, 1e-9, '+1V8'); ok(P.railVolts('VBAT') == null, 'VBAT has no fixed voltage');
ok(P.eng(0.0047, 'A') === '4.7 mA' && P.eng(4700, 'Ω') === '4.7 kΩ' && P.eng(0, 'V') === '0 V', 'engineering format: ' + P.eng(0.0047, 'A'));
ok(Sim.build({ components: [], nets: {} }, h, {}, 'op').ckt.els.length === 0, 'an empty design does not throw');

// a reference made with large resistors and a small capacitor is not a quiet point: the simulation shows the lost gain
{ const weak = JSON.parse(JSON.stringify(design)); for (const [r, v] of [['R1', '100k'], ['R2', '100k'], ['C1', '100n']]) weak.components.find(c => c.ref === r).value = v;
  const wb = Sim.build(weak, h, { input: { net: 'ECG_IN' } }, 'ac'), wa = S.ac(wb.ckt, { source: 'VSIG', fstart: 0.01, fstop: 1e5, points: 50 }), wd = S.describe(wa.f, wa.v.ECG_OUT);
  if (!(wa.ok && wd.peakGain < 40)) { console.log('  FAIL a weak reference lowers the gain (got ' + wd.peakGain + ')'); process.exit(1); } else console.log('weak reference: gain falls from 110 to ' + wd.peakGain.toFixed(1) + ' (as a real board would)'); }

// ----- as in LTspice: DC sweep, a stepped part, noise -----
{
  const set = { input: { net: 'ECG_IN', offset: 1.65, rs: 0 }, out: ['ECG_OUT'], ac: { fstart: 0.1, fstop: 1e5 } };
  // a plain RC low-pass: the noise of the resistor, added up over all frequencies, is sqrt(kT / C), whatever the resistor
  const rc = { name: 'rc', lib: {}, components: [{ ref: 'R1', type: 'resistor', value: '10k' }, { ref: 'C1', type: 'capacitor', value: '1n' }, { ref: 'BT1', type: 'battery', value: '3V' }], nets: { IN: ['R1.1'], OUT: ['R1.2', 'C1.1'], GND: ['C1.2', 'BT1.2'], VBAT: ['BT1.1'] } };
  const b = Sim.build(rc, h, { input: { net: 'IN' } }, 'ac'), n = Sim.noise(b, { out: 'OUT', fstart: 1, fstop: 1e8 });
  ok(n.ok && n.parts[0].name === 'R1', 'noise of an RC filter: the resistor is found');
  near(n.totalOut * 1e6, Math.sqrt(1.38e-23 * 300 / 1e-9) * 1e6, 0.06, 'noise of an RC filter is sqrt(kT/C), in µV');
  near(n.out[0] * 1e9, Math.sqrt(1.656e-20 * 1e4) * 1e9, 0.2, 'its density at low frequency is sqrt(4kTR), in nV/√Hz');
  const n2 = Sim.noise(Sim.build(Object.assign({}, rc, { components: rc.components.map(c => c.ref === 'R1' ? Object.assign({}, c, { value: '100k' }) : c) }), h, { input: { net: 'IN' } }, 'ac'), { out: 'OUT', fstart: 0.1, fstop: 1e8 });
  near(n2.totalOut / n.totalOut, 1, 0.03, 'and does not depend on the resistor');
  // the amplifier of the test design: gain 110 in the pass band
  const bb = Sim.build(design, h, set, 'ac'), na = Sim.noise(bb, { out: 'ECG_OUT', fstart: 0.1, fstop: 1e4, en: { U1A: 28e-9, U1B: 28e-9, U1: 28e-9 } });
  ok(na.ok && na.totalOut > 0 && na.parts.some(p => p.kind === 'op-amp') && na.parts.some(p => p.kind === 'resistor') && Math.abs(na.parts.reduce((s, p) => s + p.share, 0) - 100) < 0.01, 'noise of the amplifier: op-amps and resistors, shares add up to 100 %');
  const mid = na.f.findIndex(f => f >= 5); near(na.out[mid] / na.inp[mid], 110, 8, 'noise seen at the input is the output noise divided by the gain');
  ok(na.totalIn > 0.3e-6 && na.totalIn < 30e-6, 'input noise of this amplifier is in the microvolt range: ' + (na.totalIn * 1e6).toFixed(2) + ' µV');
  const quiet = Sim.noise(bb, { out: 'ECG_OUT', fstart: 0.1, fstop: 1e4, en: { U1A: 1e-9, U1B: 1e-9, U1: 1e-9 } }); ok(quiet.totalOut < na.totalOut, 'a quieter op-amp gives less noise');
  ok(!Sim.noise(bb, { out: 'NOPE' }).ok, 'noise at a net that is not there is refused');
  // a current pushed into a resistor: the solver's other way to drive a circuit
  { const a = S.ac({ els: [{ t: 'R', n: 'R1', a: 'x', b: '0', r: 2200 }, { t: 'V', n: 'V1', p: 'y', m: '0', dc: 1 }, { t: 'R', n: 'R2', a: 'y', b: '0', r: 10 }] }, { inject: ['0', 'x'], fstart: 1, fstop: 10, points: 5 }); near(Math.hypot(a.v.x.re[0], a.v.x.im[0]), 2200, 1e-3, '1 A into 2.2 kΩ gives 2200 V'); ok(!S.ac({ els: [{ t: 'R', n: 'R1', a: 'x', b: '0', r: 1 }] }, { inject: ['0', 'nope'] }).ok, 'a node that is not there is refused'); }
  // flicker noise: below the 1/f corner of the op-amp the density rises with the square root of (1 + corner / frequency)
  { const lo = na.f.findIndex(f => f >= 1), flat = Sim.noise(bb, { out: 'ECG_OUT', fstart: 0.1, fstop: 1e4, en: { U1A: 28e-9, U1B: 28e-9, U1: 28e-9 }, fc: { U1A: 0, U1B: 0, U1: 0 }, inn: { U1A: 0, U1B: 0, U1: 0 } }), pink = Sim.noise(bb, { out: 'ECG_OUT', fstart: 0.1, fstop: 1e4, en: { U1A: 28e-9, U1B: 28e-9, U1: 28e-9 }, fc: { U1A: 1000, U1B: 1000, U1: 1000 }, inn: { U1A: 0, U1B: 0, U1: 0 } });
    ok(pink.out[lo] > flat.out[lo] * 3 && pink.totalOut > flat.totalOut && Math.abs(pink.out[pink.out.length - 1] / flat.out[flat.out.length - 1] - 1) < 0.2, 'a 1/f corner of 1 kHz raises the noise at 1 Hz, not at 10 kHz');
    const cur = Sim.noise(bb, { out: 'ECG_OUT', fstart: 0.1, fstop: 1e4, en: { U1A: 28e-9, U1B: 28e-9, U1: 28e-9 }, fc: { U1A: 0, U1B: 0, U1: 0 }, inn: { U1A: 5e-12, U1B: 5e-12, U1: 5e-12 } }); ok(cur.totalOut > flat.totalOut * 1.05, 'current noise of the op-amp adds to it when the resistors around it are large'); }
  // shot noise: a diode carrying I has the noise current sqrt(2qI); across its own small-signal resistance n·VT / I that is a voltage
  { const d = { ckt: { els: [{ t: 'V', n: 'VSIG', p: 'in', m: '0', dc: 5, ac: 1 }, { t: 'R', n: 'RB', a: 'in', b: 'd', r: 1e6 }, { t: 'D', n: 'D1', a: 'd', k: '0', is: 1e-14, nf: 1 }] } }, r = Sim.noise(d, { out: 'd', fstart: 10, fstop: 1000 }), o = S.op(d.ckt), i = (5 - o.v.d) / 1e6, rd = 0.02585 / i;
    const shot = Math.sqrt(3.204e-19 * i) * rd, therm = Math.sqrt(1.656e-20 * 1e6) * rd / 1e6; near(r.out[0] * 1e9, Math.hypot(shot, therm) * 1e9, 0.06 * Math.hypot(shot, therm) * 1e9, 'a diode at ' + (i * 1e6).toFixed(2) + ' µA: its shot noise across its own resistance, in nV/√Hz'); ok(r.parts.some(p => p.kind === 'diode' && p.share > 50), 'and the diode is named as the main source'); }
  { const q = { ckt: { els: [{ t: 'V', n: 'VCC', p: 'vcc', m: '0', dc: 5 }, { t: 'V', n: 'VSIG', p: 'in', m: '0', dc: 0.65, ac: 1 }, { t: 'R', n: 'RC', a: 'vcc', b: 'c', r: 1000 }, { t: 'Q', n: 'Q1', c: 'c', b: 'in', e: '0', bf: 200 }] } }, r = Sim.noise(q, { out: 'c', fstart: 10, fstop: 1000 }), o = S.op(q.ckt), ic = (5 - o.v.c) / 1000;
    near(r.parts.find(p => p.name === 'Q1').rms / Math.sqrt(990), Math.sqrt(3.204e-19 * ic) * 1000, 0.1 * Math.sqrt(3.204e-19 * ic) * 1000, 'a transistor: the shot noise of its collector current in the collector resistor'); ok(r.parts.map(p => p.name).sort().join() === 'Q1,RC', 'transistor and resistor are both counted'); }
  // DC sweep of the input: the output follows with the DC gain of the path, then stops at a rail
  const div = { name: 'd', lib: {}, components: [{ ref: 'R1', type: 'resistor', value: '10k' }, { ref: 'R2', type: 'resistor', value: '10k' }, { ref: 'BT1', type: 'battery', value: '3V' }], nets: { IN: ['R1.1'], OUT: ['R1.2', 'R2.1'], GND: ['R2.2', 'BT1.2'], VBAT: ['BT1.1'] } };
  const d = Sim.dcSweep(div, h, { input: { net: 'IN' } }, { what: 'input', from: 0, to: 2, points: 21 });
  ok(d.ok && d.x.length === 21 && d.x[20] === 2, 'DC sweep: 21 points from 0 to 2 V'); near(d.v.OUT[20], 1, 1e-6, 'a divider gives half at the end'); near(d.v.OUT[10], 0.5, 1e-6, 'and in the middle');
  const rail = { name: 'r', lib: {}, components: [{ ref: 'R1', type: 'resistor', value: '10k' }, { ref: 'R2', type: 'resistor', value: '30k' }], nets: { '+5V': ['R1.1'], OUT: ['R1.2', 'R2.1'], GND: ['R2.2'] } };
  const dr = Sim.dcSweep(rail, h, {}, { what: '+5V', from: 1, to: 4, points: 7 }); ok(dr.ok && Math.abs(dr.v.OUT[0] - 0.75) < 1e-6 && Math.abs(dr.v.OUT[6] - 3) < 1e-6, 'DC sweep of a supply rail: the divider follows it');
  ok(!Sim.dcSweep(div, h, {}, { from: 1, to: 1 }).ok, 'a sweep needs two different voltages');
  // one part stepped: the design itself is not changed
  const st = Sim.stepped(design, 'R4', ['47k', '100k', '220k']); ok(st.length === 3 && st[2].design.components.find(c => c.ref === 'R4').value === '220k' && design.components.find(c => c.ref === 'R4').value === '100k', 'a stepped part: three designs, the original untouched');
  const gains = st.map(x => { const c = Sim.build(x.design, h, set, 'ac'), a = S.ac(c.ckt, { source: 'VSIG', fstart: 0.1, fstop: 1e5, points: 30 }); return S.describe(a.f, a.v.ECG_OUT).peakGain; });
  ok(gains[0] < gains[1] && gains[1] < gains[2], 'a larger feedback resistor gives more gain: ' + gains.map(g => g.toFixed(0)).join(', '));
  ok(Sim.stepValues('1k, 2.2k;4k7  10k').join() === '1k,2.2k,4k7,10k' && Sim.stepValues('').length === 0 && Sim.stepValues('1 2 3 4 5 6 7 8 9 10').length === 8, 'the list of values is read, at most eight');
}

console.log(failed ? '\n' + failed + ' FAILED, ' + passed + ' passed' : '\nAll ' + passed + ' checks passed');
process.exit(failed ? 1 : 0);
