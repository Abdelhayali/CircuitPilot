// SimPilot's drawing mode (js/simdraw.js): from a drawn circuit to the netlist, and the four analyses on the example circuits.
//   node tools/test_simdraw.mjs
import { createRequire } from 'node:module';
const R = createRequire(import.meta.url); globalThis.SimCore = R('../js/simcore.js'); const D = R('../js/simdraw.js'), S = globalThis.SimCore;
let passed = 0, failed = 0; const ok = (c, w) => { if (c) passed++; else { failed++; console.log('  FAIL ' + w); } }, near = (a, b, t, w) => ok(Math.abs(a - b) <= t, `${w}: got ${a}, want ${b} ± ${t}`);
const part = (type, name, x, y, rot, value, more) => Object.assign({ id: name || type + x + y, type, name, x, y, rot: rot || 0, value }, more || {});
ok(D.val('4.7k') === 4700 && D.val('2k2') === 2200 && D.val('1Meg') === 1e6 && D.val('10m') === 0.01 && Math.abs(D.val('100n') - 1e-7) < 1e-20 && D.val('3.3 V') === 3.3 && isNaN(D.val('x')), 'values as people write them');
// pins turn with the part
ok(JSON.stringify(D.pinsOf(part('R', 'R1', 10, 5, 0)).map(p => [p.x, p.y])) === '[[8,5],[12,5]]' && JSON.stringify(D.pinsOf(part('R', 'R1', 10, 5, 1)).map(p => [p.x, p.y])) === '[[10,3],[10,7]]' && JSON.stringify(D.pinsOf(part('V', 'V1', 4, 4, 2)).map(p => [p.x, p.y, p.name])) === '[[4,6,"+"],[4,2,"-"]]', 'pins turn with the part');
ok(JSON.stringify(D.route([1, 1], [4, 1])) === '[[1,1,4,1]]' && JSON.stringify(D.route([1, 1], [4, 3])) === '[[1,1,4,1],[4,1,4,3]]' && D.route([2, 2], [2, 2]).length === 0, 'a wire: straight, or along and then up');
// a voltage divider drawn by hand
const div = { parts: [part('V', 'V1', 2, 4, 0, '10'), part('R', 'R1', 6, 2, 0, '1k'), part('R', 'R2', 8, 4, 1, '3k'), part('GND', '', 2, 6), part('NET', '', 8, 2, 0, 'mid')], wires: [[2, 2, 4, 2], [2, 6, 8, 6]] };
let n = D.netlist(div); ok(!n.errors.length && n.pin['V1.+'] === n.pin['R1.1'] && n.pin['R1.2'] === 'mid' && n.pin['R2.1'] === 'mid' && n.pin['R2.2'] === '0' && n.pin['V1.-'] === '0', 'pins that touch are one net; the ground makes its net 0: ' + JSON.stringify(n.pin));
let r = D.runOp(n); near(r.v.mid, 7.5, 1e-6, 'a divider of 1k and 3k on 10 V'); near(r.i.V1, 2.5e-3, 1e-8, 'the source delivers 2.5 mA');
// a T-junction: a wire end on the middle of another wire joins; two wires that only cross do not
const tee = { parts: [part('V', 'V1', 2, 4, 0, '6'), part('R', 'R1', 8, 4, 1, '1k'), part('R', 'R2', 12, 4, 1, '1k'), part('GND', '', 2, 6)], wires: [[2, 2, 12, 2], [2, 6, 12, 6]] };
n = D.netlist(tee); ok(n.pin['R1.1'] === n.pin['V1.+'] && n.pin['R2.1'] === n.pin['V1.+'] && n.pin['R1.2'] === '0', 'a pin on the middle of a wire is connected');
const cross = { parts: [part('V', 'V1', 2, 4, 0, '6'), part('GND', '', 2, 6), part('R', 'R1', 6, 2, 0, '1k'), part('R', 'R2', 10, 6, 0, '1k')], wires: [[2, 2, 4, 2], [8, 2, 14, 2], [14, 2, 14, 6], [12, 6, 14, 6], [2, 6, 8, 6], [5, 0, 5, 1]] };
n = D.netlist(cross); ok(n.nodes.length >= 2 && !n.errors.length, 'a loose wire makes its own net'); ok(D.netlist({ parts: [part('R', 'R1', 4, 4, 0, '1k'), part('R', 'R2', 4, 4, 1, '1k'), part('GND', '', 2, 4), part('V', 'V1', 0, 0, 0, '1')], wires: [] }).pin['R1.1'] !== D.netlist({ parts: [part('R', 'R1', 4, 4, 0, '1k'), part('R', 'R2', 4, 4, 1, '1k'), part('GND', '', 2, 4)], wires: [] }).pin['R2.1'], 'parts that only cross at their middle are not joined');
// names: the same name in two places is one net
const lab = { parts: [part('V', 'V1', 2, 4, 0, '3'), part('GND', '', 2, 6), part('NET', '', 2, 2, 0, 'a'), part('NET', '', 10, 2, 0, 'a'), part('R', 'R1', 12, 2, 0, '1k'), part('GND', '', 14, 2)], wires: [] };
n = D.netlist(lab); r = D.runOp(n); ok(n.pin['R1.1'] === 'a' && n.pin['V1.+'] === 'a', 'the same name in two places is one net'); near(r.i.V1, 3e-3, 1e-8, 'and current flows through it');
// what is wrong is said
ok(/no ground/.test(D.netlist({ parts: [part('V', 'V1', 2, 4, 0, '5'), part('R', 'R1', 6, 2, 0, '1k')], wires: [] }).errors.join()), 'a circuit without ground');
ok(/"abc" is not a resistance/.test(D.netlist({ parts: [part('R', 'R1', 6, 2, 0, 'abc'), part('GND', '', 4, 2)], wires: [] }).errors.join()), 'a value that is not a number');
ok(/Two parts are called "R1"/.test(D.netlist({ parts: [part('R', 'R1', 6, 2, 0, '1k'), part('R', 'R1', 6, 6, 0, '1k'), part('GND', '', 4, 2)], wires: [] }).errors.join()), 'two parts with one name');
n = D.netlist({ parts: [part('V', 'V1', 2, 4, 0, '5'), part('R', 'R1', 6, 2, 0, '1k'), part('GND', '', 2, 6)], wires: [[2, 2, 4, 2]] }); ok(/Not connected: R1\.2/.test(n.warnings.join()), 'a pin left open is named: ' + n.warnings.join());
ok(/no source/.test(D.netlist({ parts: [part('R', 'R1', 6, 2, 0, '1k'), part('GND', '', 4, 2)], wires: [] }).warnings.join()) && /sine needs a frequency/.test(D.netlist({ parts: [part('V', 'V1', 2, 4, 0, '0', { src: { kind: 'sine', amp: '1' } }), part('GND', '', 2, 6)], wires: [] }).errors.join()), 'no source, and a sine without a frequency');
ok(D.nextName({ parts: [part('R', 'R1', 0, 0), part('R', 'R3', 0, 0)] }, 'R') === 'R2' && D.nextName({ parts: [] }, 'GND') === '' && D.nextName({ parts: [part('D', 'D1', 0, 0)] }, 'LED') === 'D2', 'a new part gets the next free name');
// a moved part takes its wires along, and they stay straight
{ const d = { parts: [part('R', 'R1', 10, 5, 0, '1k'), part('V', 'V1', 4, 7, 0, '5'), part('GND', '', 4, 9)], wires: [[4, 5, 8, 5], [12, 5, 16, 5], [20, 1, 22, 1]] }, r1 = d.parts[0], before = D.pinsOf(r1);
  r1.x = 10; r1.y = 8; D.follow(d, r1, before); ok(JSON.stringify(d.wires) === '[[4,5,8,5],[8,5,8,8],[12,8,12,5],[12,5,16,5],[20,1,22,1]]', 'moved down: both wires bend to follow, the others stay: ' + JSON.stringify(d.wires));
  const n = D.netlist(d); ok(n.pin['R1.1'] === n.pin['V1.+'] && !n.warnings.some(w => /R1\.1/.test(w)), 'and the part is still connected');
  const d2 = { parts: [part('R', 'R1', 10, 5, 0, '1k')], wires: [[4, 5, 8, 5]] }, b2 = D.pinsOf(d2.parts[0]); d2.parts[0].rot = 1; D.follow(d2, d2.parts[0], b2); ok(JSON.stringify(d2.wires) === '[[4,5,10,5],[10,5,10,3]]', 'turned: the wire follows the pin to its new place: ' + JSON.stringify(d2.wires));
  const d3 = { parts: [part('R', 'R1', 10, 5, 0, '1k')], wires: [[8, 5, 12, 5]] }, b3 = D.pinsOf(d3.parts[0]); d3.parts[0].x = 14; D.follow(d3, d3.parts[0], b3); ok(JSON.stringify(d3.wires) === '[[12,5,16,5]]', 'a wire on both pins moves with the part');
  ok(D.sheet({ parts: [], wires: [] }).join() === '46,26' && D.sheet({ parts: [part('R', 'R1', 60, 30, 0)], wires: [[1, 1, 70, 1]] }).join() === '84,40', 'the sheet grows with the circuit'); ok(/width="460" height="260"/.test(D.svg({ parts: [], wires: [] }, { zoom: 0.5 })) && /viewBox="0 0 920 520"/.test(D.svg({ parts: [], wires: [] }, { zoom: 2 })), 'zoom changes the size, not the drawing'); }
// models of named parts
{ const mk = (type, model, pins) => D.netlist({ parts: [Object.assign(part(type, 'X1', 6, 6, 0, D.TYPES[type].value), { model }), part('GND', '', 1, 1)], wires: [] }).els[0];
  ok(mk('NPN', '2N3904').bf === 200 && mk('NPN', 'BC547B').bf === 290 && mk('NPN', '').bf === 200 && mk('PNP', '2N3906').pnp === true, 'transistors by name');
  ok(mk('NMOS', '2N7000').vt === 2.1 && mk('NMOS', 'AO3400').kp === 30 && mk('NMOS', '').vt === 1.5, 'MOSFETs by name'); ok(mk('OP', 'TL072').gbw === 3e6 && mk('OP', 'TL072').headHi === 1.5 && mk('OP', 'NE5532').en === 5e-9 && mk('OP', '').gbw === 1e6 && mk('OP', 'OPA333 (zero drift)').fc === 0, 'op-amps by name: speed, output range, noise');
  const vf = m => { const n = D.netlist({ parts: [part('V', 'V1', 2, 4, 0, '5'), part('R', 'R1', 6, 2, 0, '320'), Object.assign(part('LED', 'D1', 10, 4, 1, ''), { model: m }), part('GND', '', 2, 6)], wires: [[2, 2, 4, 2], [8, 2, 10, 2], [2, 6, 10, 6]] }); return D.runOp(n).v[n.pin['D1.A']]; };
  near(vf('red (1.8 V)'), 1.8, 0.05, 'a red LED at about 10 mA'); near(vf('blue (3.0 V)'), 2.93, 0.08, 'a blue LED'); ok(Object.values(D.MODELS).every(g => Object.values(g).every(m => Object.values(m).every(v => typeof v === 'number' && isFinite(v) && v >= 0))), 'every model has finite figures');
  ok(D.valueText(Object.assign(part('NPN', 'Q1', 0, 0, 0, '200'), { model: '2N3904' })) === '2N3904' && D.valueText(Object.assign(part('OP', 'U1', 0, 0, 0, '1Meg'), { model: 'OPA333 (zero drift)' })) === 'OPA333', 'the model name is written next to the part'); }
// the examples
{ const e = D.EXAMPLES, rc = D.netlist(e.rc.doc); ok(Object.values(e).every(x => { const q = D.netlist(x.doc); return !q.errors.length && !q.warnings.length; }), 'every example is complete: no error, no open pin');
  let a = D.runAc(rc, { fstart: 1, fstop: 1e6 }), d = S.describe(a.f, a.v.out); near(d.hi, 1 / (2 * Math.PI * 1e3 * 100e-9), 25, 'RC filter: the corner is 1 / (2πRC)'); near(d.peakGain, 1, 1e-3, 'and no gain below it');
  let t = D.runTran(rc, {}), y = t.v.out, hi = Math.max(...y.subarray(y.length >> 1)); near(t.tstop, 5e-3, 1e-9, 'five periods of the 1 kHz source are shown'); near(hi, 1 / Math.sqrt(1 + (1000 / 1591.5) ** 2), 0.01, 'a 1 kHz sine comes out at 0.85 of its size');
  const inv = D.netlist(e.inv.doc); a = D.runAc(inv, {}); d = S.describe(a.f, a.v.out); near(d.peakGain, 10, 0.05, 'inverting amplifier: gain 10'); near(d.hi, 1e6 / 11, 5000, 'its bandwidth is the speed of the op-amp over 11');
  r = D.runDc(inv, { source: 'V1', from: -1, to: 1, points: 21 }); near(r.v.out[15], -4.95, 0.1, 'DC sweep: +0.5 V in drives the output to the negative rail'); near(r.v.out[11], -1, 0.01, '+0.1 V in gives −1 V'); near(r.v.out[0], 4.97, 0.05, 'and it stops at the supply');
  const re = D.netlist(e.rect.doc); t = D.runTran(re, {}); y = t.v.out; const tail = y.subarray(y.length >> 1); ok(Math.max(...tail) > 4 && Math.max(...tail) < 4.6 && Math.min(...tail) > 2.5, 'rectifier: about 4.3 V with ripple: ' + Math.min(...tail).toFixed(2) + ' to ' + Math.max(...tail).toFixed(2));
  const ce = D.netlist(e.ce.doc); r = D.runOp(ce); ok(r.v.out > 3.5 && r.v.out < 6.5, 'transistor amplifier: the collector sits near half the supply: ' + r.v.out.toFixed(2) + ' V'); a = D.runAc(ce, {}); d = S.describe(a.f, a.v.out); near(d.peakGain, 2200 / 470, 0.4, 'its gain is the collector resistor over the emitter resistor');
  ok(!D.runAc({ els: [], nodes: [] }).ok && !D.runDc(rc, { from: 1, to: 1 }).ok && D.autoStop(D.netlist(div)) === 0.01, 'what cannot run is refused; 10 ms when no source sets the time');
  const s = D.svg(e.inv.doc, { volts: D.runOp(inv).v }); ok(/^<svg /.test(s) && (s.match(/data-part=/g) || []).length === e.inv.doc.parts.length && /class="sd-volt"/.test(s) && !/NaN|undefined/.test(s), 'the drawing has every part and the voltages');
  ok(/sine 0\.1 V, 1k Hz/.test(D.valueText(e.inv.doc.parts[0])) && D.valueText(part('R', 'R1', 0, 0, 0, '10k')) === '10k' && D.valueText(part('C', 'C1', 0, 0, 0, '100n')) === '100nF' && D.valueText(part('V', 'V1', 0, 0, 0, '5')) === '5 V', 'the text next to a part');
  const cir = S.spice({ els: rc.els }, { title: 't' }); ok(/^VV1 in 0 DC/m.test(cir) && /^RR1 in out/m.test(cir) && /^CC1 out 0/m.test(cir), 'the same circuit as a SPICE netlist'); }
console.log(`${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0);
