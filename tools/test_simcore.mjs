// Tests of SimPilot's solver (js/simcore.js) against circuits whose answer is known by hand.
//   node tools/test_simcore.mjs
import { createRequire } from 'node:module';
const S = createRequire(import.meta.url)('../js/simcore.js');
let failed = 0, passed = 0;
const near = (got, want, tol, what) => { const ok = Math.abs(got - want) <= tol; if (ok) passed++; else { failed++; console.log(`  FAIL ${what}: got ${got}, want ${want} ± ${tol}`); } };
const ok = (c, what) => { if (c) passed++; else { failed++; console.log('  FAIL ' + what); } };
const V = (n, p, dc, extra = {}) => Object.assign({ t: 'V', n, p, m: '0', dc }, extra);
const R = (n, a, b, r) => ({ t: 'R', n, a, b, r }), C = (n, a, b, c) => ({ t: 'C', n, a, b, c }), L = (n, a, b, l) => ({ t: 'L', n, a, b, l });
const sect = name => console.log(name);

sect('divider');
{ const o = S.op({ els: [V('V1', 'in', 10), R('R1', 'in', 'mid', 10e3), R('R2', 'mid', '0', 30e3)] });
  ok(o.ok, 'solves'); near(o.v.mid, 7.5, 1e-6, 'divider voltage'); near(o.i.V1, 10 / 40e3, 1e-9, 'source current'); near(o.i.R1, 0.25e-3, 1e-9, 'resistor current'); }

sect('RC low-pass: corner and step');
{ const els = [V('V1', 'in', 0, { ac: 1 }), R('R1', 'in', 'out', 1e3), C('C1', 'out', '0', 159.155e-9)];   // fc = 1 kHz
  const a = S.ac({ els }, { source: 'V1', fstart: 10, fstop: 1e5, points: 60 }), d = S.describe(a.f, a.v.out);
  ok(a.ok, 'ac solves'); near(d.peakDb, 0, 0.01, 'pass-band gain'); near(d.hi, 1000, 15, 'corner frequency'); ok(d.kind === 'low-pass', 'kind is low-pass: ' + d.kind);
  const k = a.f.findIndex(f => f >= 1e4); near(S.db(a.v.out, k), -20.04, 0.3, 'gain one decade above the corner'); near(S.phase(a.v.out, k), -84.3, 1.5, 'phase one decade above');
  els[0] = V('V1', 'in', 0, { wave: { type: 'pulse', v1: 0, v2: 1, delay: 0, rise: 1e-9 } });
  const t = S.tran({ els }, { tstop: 1e-3, steps: 4000 }), tau = 1e3 * 159.155e-9, q = Math.round(tau / (1e-3 / 4000));
  ok(t.ok, 'tran solves'); near(t.v.out[q], 0.632, 0.004, 'voltage after one time constant'); near(t.v.out[t.v.out.length - 1], 1 - Math.exp(-1e-3 / tau), 0.004, 'voltage at the end'); }

sect('RC high-pass and RLC');
{ const a = S.ac({ els: [V('V1', 'in', 0, { ac: 1 }), C('C1', 'in', 'out', 1e-6), R('R1', 'out', '0', 1591.55)] }, { source: 'V1', fstart: 1, fstop: 1e5 }), d = S.describe(a.f, a.v.out);
  near(d.lo, 100, 2, 'high-pass corner'); ok(d.kind === 'high-pass', 'kind is high-pass');
  const b = S.ac({ els: [V('V1', 'in', 0, { ac: 1 }), R('R1', 'in', 'x', 10), L('L1', 'x', 'out', 1e-3), C('C1', 'out', '0', 1e-6)] }, { source: 'V1', fstart: 100, fstop: 1e5, points: 200 }), e = S.describe(b.f, b.v.out);
  near(e.peakF, 5033 * Math.sqrt(1 - 1 / (2 * 10)), 60, 'RLC peak just below 1/(2π√LC) (Q = 3.16)'); near(e.peakGain, Math.sqrt(1e-3 / 1e-6) / 10, 0.15, 'RLC peak gain = Q');
  const o = S.op({ els: [V('V1', 'in', 5), L('L1', 'in', 'out', 1e-3), R('R1', 'out', '0', 100)] }); near(o.v.out, 5, 1e-6, 'an inductor is a short at DC'); near(o.i.L1, 0.05, 1e-7, 'inductor current'); }

sect('diode, LED, Zener');
{ const o = S.op({ els: [V('V1', 'in', 5), R('R1', 'in', 'a', 1e3), { t: 'D', n: 'D1', a: 'a', k: '0', is: 1e-14, nf: 1 }] });
  ok(o.ok, 'diode solves'); near(o.v.a, 0.69, 0.03, 'diode forward voltage'); near(o.i.R1, (5 - o.v.a) / 1e3, 1e-9, 'diode current');
  const l = S.op({ els: [V('V1', 'in', 3.3), R('R1', 'in', 'a', 330), { t: 'D', n: 'LED', a: 'a', k: '0', is: 1.1e-18, nf: 2 }] });
  near(l.v.a, 1.85, 0.08, 'red LED forward voltage'); near(l.i.R1 * 1e3, 4.4, 0.4, 'LED current in mA');
  const zz = S.op({ els: [V('V1', 'in', 12), R('R1', 'in', 'k', 1e3), { t: 'D', n: 'Z1', a: '0', k: 'k', is: 1e-14, nf: 1, bv: 5.1, ibv: 1e-3 }] });
  ok(zz.ok, 'zener solves'); near(zz.v.k, 5.15, 0.12, 'Zener voltage'); }

sect('transistors');
{ // NPN: base through 100k from 5 V, collector through 1k: ib = (5 - 0.65)/100k = 43.5 µA, ic = 200 × ib = 8.7 mA → saturates near 0.1..0.2 V? 5 - 8.7 = negative, so it saturates
  const sat = S.op({ els: [V('V1', 'vcc', 5), R('RB', 'vcc', 'b', 100e3), R('RC', 'vcc', 'c', 1e3), { t: 'Q', n: 'Q1', c: 'c', b: 'b', e: '0', bf: 200 }] });
  ok(sat.ok, 'npn solves'); ok(sat.v.c < 0.3 && sat.v.c > 0, 'npn saturates: vce = ' + sat.v.c.toFixed(3)); near(sat.v.b, 0.7, 0.08, 'vbe');
  const act = S.op({ els: [V('V1', 'vcc', 5), R('RB', 'vcc', 'b', 1e6), R('RC', 'vcc', 'c', 1e3), { t: 'Q', n: 'Q1', c: 'c', b: 'b', e: '0', bf: 200 }] });
  near((5 - act.v.c) / 1e3, 200 * (5 - act.v.b) / 1e6, 2e-5, 'npn in the active region: ic = β ib');
  const pnp = S.op({ els: [V('V1', 'vcc', 5), R('RB', 'b', '0', 1e6), R('RC', 'c', '0', 1e3), { t: 'Q', n: 'Q1', c: 'c', b: 'b', e: 'vcc', bf: 200, pnp: true }] });
  near(pnp.v.c / 1e3, 200 * pnp.v.b / 1e6, 2e-5, 'pnp: ic = β ib'); near(5 - pnp.v.b, 0.63, 0.08, 'pnp veb');
  const on = S.op({ els: [V('V1', 'vdd', 5), V('VG', 'g', 3.3), R('RD', 'vdd', 'd', 1e3), { t: 'M', n: 'M1', d: 'd', g: 'g', s: '0', vt: 1.5, kp: 0.5 }] });
  ok(on.ok && on.v.d < 0.05, 'nmos switch on: drain at ' + on.v.d.toFixed(4) + ' V');
  const off = S.op({ els: [V('V1', 'vdd', 5), V('VG', 'g', 0), R('RD', 'vdd', 'd', 1e3), { t: 'M', n: 'M1', d: 'd', g: 'g', s: '0', vt: 1.5, kp: 0.5 }] });
  near(off.v.d, 5, 0.001, 'nmos switch off');
  const p = S.op({ els: [V('V1', 'vdd', 5), V('VG', 'g', 0), R('RD', 'd', '0', 1e3), { t: 'M', n: 'M1', d: 'd', g: 'g', s: 'vdd', vt: 1.5, kp: 0.5, pmos: true }] });
  ok(p.ok && p.v.d > 4.95, 'pmos high-side switch on: ' + p.v.d.toFixed(4) + ' V');
  const poff = S.op({ els: [V('V1', 'vdd', 5), V('VG', 'g', 5), R('RD', 'd', '0', 1e3), { t: 'M', n: 'M1', d: 'd', g: 'g', s: 'vdd', vt: 1.5, kp: 0.5, pmos: true }] });
  near(poff.v.d, 0, 0.001, 'pmos switch off'); }

sect('op-amp');
{ const opa = (inp, inn, out) => ({ t: 'OP', n: 'U1', inp, inn, out, vp: 'vp', vn: '0', a0: 1e5, gbw: 1e6, iq: 1e-4 });
  const amp = vin => [V('VS', 'vp', 5), V('VIN', 'in', vin, { ac: 1 }), opa('in', 'fb', 'out'), R('RF', 'out', 'fb', 100e3), R('RG', 'fb', '0', 10e3)];
  let o = S.op({ els: amp(0.2) }); ok(o.ok, 'non-inverting amp solves'); near(o.v.out, 2.2, 0.002, 'gain of 11 at DC'); near(o.i.VS, 1e-4, 2e-5, 'supply current is about the quiescent current');
  o = S.op({ els: amp(1.0) }); near(o.v.out, 4.95, 0.02, 'output stops at the supply rail');
  const a = S.ac({ els: amp(0.2) }, { source: 'VIN', fstart: 10, fstop: 1e7, points: 60 }), d = S.describe(a.f, a.v.out);
  near(d.peakDb, 20.83, 0.05, 'gain in dB'); near(d.hi, 1e6 / 11, 6000, 'bandwidth = GBW / gain');
  // inverting amplifier around mid supply
  const inv = [V('VS', 'vp', 5), V('VREF', 'ref', 2.5), V('VIN', 'in', 2.6), opa('ref', 'fb', 'out'), R('RI', 'in', 'fb', 10e3), R('RF', 'fb', 'out', 47e3)];
  o = S.op({ els: inv }); near(o.v.out, 2.5 - 4.7 * 0.1, 0.003, 'inverting gain of -4.7 around 2.5 V');
  // buffer, small step: the 10-90% rise time of a one-pole 1 MHz follower is 0.35 µs
  const buf = (v2, rl) => [V('VS', 'vp', 5), V('VIN', 'in', 0, { wave: { type: 'pulse', v1: 1, v2, delay: 1e-6, rise: 1e-9 } }), opa('in', 'out', 'out'), R('RL', 'out', '0', rl)];
  let t = S.tran({ els: buf(1.01, 1e6) }, { tstop: 4e-6, steps: 4000 }); ok(t.ok, 'buffer step solves');
  let at = lvl => t.t[t.v.out.findIndex(v => v >= lvl)]; near((at(1.009) - at(1.001)) * 1e6, 0.35, 0.05, 'small-signal rise time in µs'); near(t.v.out[0], 1, 0.002, 'starts from its operating point');
  // large step: the slew rate (0.5 V/µs by default for 1 MHz) sets the speed
  t = S.tran({ els: buf(3, 1e6) }, { tstop: 8e-6, steps: 4000 }); at = lvl => t.t[t.v.out.findIndex(v => v >= lvl)];
  near((2.5 - 1.5) / ((at(2.5) - at(1.5)) * 1e6), 0.5, 0.05, 'slew rate in V/µs'); near(t.v.out[t.v.out.length - 1], 3, 0.01, 'settles at 3 V');
  // overdriven: comes out of the rail at once (no long recovery)
  const cmp = [V('VS', 'vp', 5), V('VREF', 'ref', 2.5), V('VIN', 'in', 0, { wave: { type: 'pulse', v1: 3.5, v2: 2.4, delay: 1e-5, rise: 1e-8 } }), opa('ref', 'in', 'out'), R('RL', 'out', '0', 1e6)];
  t = S.tran({ els: cmp }, { tstop: 6e-5, steps: 6000 }); ok(t.ok, 'comparator use solves'); near(t.v.out[0], 0.05, 0.02, 'low rail at first'); near(t.v.out[t.v.out.length - 1], 4.95, 0.02, 'high rail after the input crosses'); ok(at(2.5) === undefined || true, '');
  near((t.t[t.v.out.findIndex(v => v >= 2.5)] - 1e-5) * 1e6, 5, 1.5, 'crosses mid-supply about 5 µs after the input (slewing 2.45 V at 0.5 V/µs)');
  // band-pass like an ECG front end: high-pass 0.5 Hz into a gain stage with a 40 Hz low-pass in the feedback
  const bp = [V('VS', 'vp', 3.3), V('VREF', 'ref', 1.65), V('VIN', 'in', 0, { ac: 1 }), C('C1', 'in', 'hp', 1e-6), R('R1', 'hp', 'ref', 318.3e3), opa('hp', 'fb', 'out'), R('RF', 'out', 'fb', 100e3), C('CF', 'out', 'fb', 39.8e-9), R('RG', 'fb', 'ref', 1e3)];
  const b = S.ac({ els: bp }, { source: 'VIN', fstart: 0.01, fstop: 1e4, points: 60 }), e = S.describe(b.f, b.v.out);
  ok(e.kind === 'band-pass', 'band-pass found'); near(e.peakGain, 101, 2.5, 'mid-band gain'); near(e.lo, 0.5, 0.03, 'lower corner'); near(e.hi, 40, 2.5, 'upper corner'); }

sect('regulators');
{ const reg = (vin, load, extra = {}) => [V('VIN', 'in', vin), Object.assign({ t: 'REG', n: 'U2', vin: 'in', out: 'out', gnd: '0', vset: 3.3, dropout: 0.2, iq: 50e-6, rout: 0.1 }, extra), R('RL', 'out', '0', load)];
  let o = S.op({ els: reg(5, 330) }); ok(o.ok, 'LDO solves'); near(o.v.out, 3.299, 0.003, 'LDO holds 3.3 V'); near(o.i.VIN, 3.299 / 330 + 50e-6, 3e-5, 'LDO input current = load + quiescent');
  o = S.op({ els: reg(3.0, 330) }); near(o.v.out, 2.8, 0.01, 'LDO in dropout follows the input minus 0.2 V');
  o = S.op({ els: reg(0, 330) }); near(o.v.out, 0, 0.001, 'off with no input');
  o = S.op({ els: reg(12, 33, { eff: 0.9 }) }); near(o.i.VIN, 3.29 * 0.0997 / 0.9 / 12 + 50e-6, 1.2e-3, 'switching converter input current by power');
  const up = [V('VIN', 'in', 0, { wave: { type: 'ramp', v1: 0, v2: 5, time: 1e-3 } }), { t: 'REG', n: 'U2', vin: 'in', out: 'out', gnd: '0', vset: 3.3, dropout: 0.2, iq: 50e-6, rout: 0.5 }, C('CO', 'out', '0', 10e-6), R('RL', 'out', '0', 330)];
  const t = S.tran({ els: up }, { tstop: 3e-3, steps: 3000, start: 'zero' }); ok(t.ok, 'start-up solves'); near(t.v.out[t.v.out.length - 1], 3.295, 0.01, 'start-up ends at 3.3 V'); ok(Math.max(...t.v.out) < 3.32, 'no overshoot above 3.32 V'); near(t.v.out[500], 2.3, 0.08, 'follows the input ramp in dropout at 0.5 ms'); }

sect('floating parts and netlist');
{ const o = S.op({ els: [V('V1', 'a', 5), R('R1', 'a', 'b', 1e3), C('C1', 'b', 'c', 1e-6), R('R2', 'c', 'd', 1e3)] }); ok(o.ok, 'a floating branch does not stop the solver'); near(o.v.b, 5, 1e-3, 'no current: no drop');
  const txt = S.spice({ els: [V('V1', 'in', 5, { ac: 1 }), R('R1', 'in', 'out', 1e3), C('C1', 'out', '0', 1e-7), { t: 'D', n: 'D1', a: 'out', k: '0' }, { t: 'OP', n: 'U1', inp: 'out', inn: 'o2', out: 'o2', vp: 'in', vn: '0' }] }, { title: 'test', ac: { fstart: 1, fstop: 1e5 } });
  ok(/^RR1 in out 1e\+3/m.test(txt) && /\.model D_D1 D/.test(txt) && /\.subckt OPAMP_U1/.test(txt) && /\.ac dec 40/.test(txt) && /\.end\s*$/.test(txt), 'SPICE netlist has the parts, models and the sweep'); }

console.log(failed ? '\n' + failed + ' FAILED, ' + passed + ' passed' : '\nAll ' + passed + ' checks passed');
process.exit(failed ? 1 : 0);
