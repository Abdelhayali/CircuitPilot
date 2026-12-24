// PanelPilot, FlexPilot, SensorPilot and the IP manager: their sums and checks, without a page.
//   node tools/test_newpilots.mjs
import { createRequire } from 'node:module';
const R = createRequire(import.meta.url); globalThis.CostPilot = R('../js/costpilot.js'); const SimCore = R('../js/simcore.js');
const Pn = R('../js/panelpilot.js'), Fx = R('../js/flexpilot.js'), Se = R('../js/sensorpilot.js'), Ip = R('../js/ippilot.js');
let passed = 0, failed = 0; const ok = (c, w) => { if (c) passed++; else { failed++; console.log('  FAIL ' + w); } }, near = (a, b, t, w) => ok(Math.abs(a - b) <= t, `${w}: got ${a}, want ${b} ± ${t}`);

// ----- PanelPilot -----
{ const b = { w: 30, h: 20 };
  ok(Pn.fit(30, 20, 100, 100, 2).join() === '3,4' && Pn.fit(30, 20, 20, 100, 2).join() === '0,0' && Pn.fit(50, 50, 100, 100, 0).join() === '2,2', 'how many fit, with and without a gap');
  let L = Pn.layout(b, { maxW: 100, maxH: 100, method: 'vcut', rails: 'none' }); ok(L.count === 15 && L.nx === 3 && L.ny === 5 && L.w === 90 && L.h === 100 && !L.tabs.length && L.cuts.length === 6, 'V-cut without rails: 15 boards, 6 cut lines inside'); near(L.used, 100, 0.01, 'the whole panel is board');
  L = Pn.layout(b, { maxW: 100, maxH: 100 }); ok(L.count === 12 && L.rot && L.w <= 100 && L.h <= 100 && L.fiducials.length === 3 && L.holes.length === 4, 'tabs with rails: turned boards fit better: ' + L.nx + ' × ' + L.ny);
  ok(L.boards.every(q => q.x >= 5 + 2 - 1e-9 && q.x + q.w <= L.w - 7 + 1e-9 && q.y >= 0 && q.y + q.h <= L.h + 1e-9), 'every board lies between the rails'); ok(L.boards.every((q, i) => L.boards.every((p, j) => i === j || q.x + q.w <= p.x + 1e-9 || p.x + p.w <= q.x + 1e-9 || q.y + q.h <= p.y + 1e-9 || p.y + p.h <= q.y + 1e-9)), 'no two boards overlap');
  ok(L.tabs.length > 0 && L.tabs.every(t => (t.w === 2 || t.h === 2)), 'tabs bridge the 2 mm slots'); ok(Pn.layout(b, { maxW: 100, maxH: 100, rotate: 'no' }).rot === false && Pn.layout(b, { maxW: 100, maxH: 100, rotate: 'yes' }).rot === true, 'turning can be fixed');
  const none = Pn.layout({ w: 150, h: 120 }, { maxW: 100, maxH: 100 }); ok(none.count === 0 && /does not fit/.test(none.error) && Pn.findings({ w: 150, h: 120 }, none)[0].level === 'bad' && Pn.cost({ w: 150, h: 120 }, none, 10) === null, 'a board larger than the panel is refused');
  const c = Pn.cost(b, L, 100, 2); ok(c.panels === 9 && c.boards === 108 && c.spare === 8 && c.perPanel > 0 && c.perSingle > 0, 'panels needed and spare boards: ' + JSON.stringify(c));
  const cmp = Pn.compare(b, { qty: 500 }); ok(cmp.length === 6 && cmp.every((r, i) => !i || r.per >= cmp[i - 1].per) && cmp.every(r => r.w <= r.size[0] && r.h <= r.size[1]), 'panel sizes compared, cheapest first');
  const F = Pn.findings({ w: 30, h: 20, shape: 'polygon' }, Pn.layout(b, { maxW: 60, maxH: 60, method: 'vcut', rails: 'none' }), { near: [{ ref: 'J1', over: 1.2 }, { ref: 'C3', dist: 0.4 }] });
  ok(F.some(x => x.level === 'bad' && /rectangular/.test(x.text)) && F.some(x => /70 × 70/.test(x.text)) && F.some(x => x.level === 'bad' && /J1 reaches 1.2 mm beyond/.test(x.text)) && F.some(x => /C3 is 0.4 mm/.test(x.text)), 'findings: shape, small V-cut panel, parts at the edge');
  const svg = Pn.svg(L, { name: 'a<b' }), txt = Pn.notes(b, L, { name: 'test', qty: 100 }); ok(/^<svg /.test(svg) && (svg.match(/<rect/g) || []).length === 1 + L.count + L.tabs.length && !/a<b/.test(svg), 'the drawing has every board and tab');
  ok(/Columns:\s+4/.test(txt) && /Rows:\s+3/.test(txt) && /9 panels for 100 boards/.test(txt) && /turned by 90 degrees/.test(txt) && /On 2 sides/.test(txt), 'the settings for the fab'); }

// ----- FlexPilot -----
{ near(Fx.minRadius(0.12, 1, 'static'), 0.72, 1e-9, 'one layer, bent once: 6 × thickness'); near(Fx.minRadius(0.12, 2, 'static'), 1.44, 1e-9, 'two layers: 12 ×'); near(Fx.minRadius(0.2, 1, 'dynamic'), 20, 1e-9, 'moving: 100 ×');
  const z = Fx.zone({ pos: 20, radius: 2, angle: 90 }); near(z[2], Math.PI, 1e-3, 'the bent strip is as long as the arc'); near(z[0] + z[1], 40, 1e-3, 'and centred on the fold line');
  const D = { board: { w: 40, h: 10 }, components: [{ ref: 'J1', type: 'connector', pcb: { x: 3, y: 5 } }, { ref: 'J2', type: 'connector', pcb: { x: 37, y: 5 } }, { ref: 'R1', pcb: { x: 20, y: 5 } }],
    pcb: { flex: { on: true, thickness: 0.12, stiffeners: [{ name: 'S1', ref: 'J1', pts: [[0, 0], [6, 0], [6, 10], [0, 10]] }] }, vias: [{ x: 20.5, y: 3 }, { x: 30, y: 3 }], traces: [{ layer: 'F', pts: [[5, 5], [35, 5]] }, { layer: 'F', pts: [[19, 1], [21, 9]] }, { layer: 'B', pts: [[10, 7], [30, 7]] }] } };
  let F = Fx.check(D, { bends: [{ name: 'B1', axis: 'x', pos: 20, radius: 2, angle: 90, kind: 'static' }] }), has = (lv, re) => F.some(x => x.level === lv && re.test(x.text));
  ok(has('good', /radius 2 mm is enough \(at least 1\.44/) && has('bad', /1 via is in the bent strip/) && has('bad', /R1 sits in the bent strip/) && has('warn', /1 track piece crosses the bent strip at a slant/) && has('warn', /both sides/) && has('warn', /J2: this connector has no stiffener/), 'a bend with a via, a part, a slanted track and copper on both sides: ' + F.map(x => x.level).join(','));
  F = Fx.check(D, { bends: [{ name: 'B1', axis: 'x', pos: 20, radius: 0.5, angle: 90, kind: 'static' }] }); ok(F.some(x => x.level === 'bad' && /too tight.*at least 1\.44 mm/.test(x.text)), 'a radius that is too tight');
  F = Fx.check(D, { bends: [{ name: 'B2', axis: 'x', pos: 5, radius: 2, angle: 90 }] }); ok(F.some(x => x.level === 'bad' && /stiffener "S1" lies in the bent strip/.test(x.text)), 'a stiffener in the bend');
  F = Fx.check(D, { bends: [{ name: 'B3', axis: 'x', pos: 7.5, radius: 1.5, angle: 60 }] }); ok(F.some(x => x.level === 'warn' && /less than 1 mm from the bend/.test(x.text)), 'a stiffener too near the bend');
  F = Fx.check(D, { bends: [{ name: 'B4', axis: 'x', pos: 39.5, radius: 2, angle: 90 }] }); ok(F.some(x => x.level === 'bad' && /runs off the board/.test(x.text)), 'a bend off the board');
  F = Fx.check(Object.assign({}, D, { pcb: Object.assign({}, D.pcb, { flex: { on: false } }) }), { bends: [] }); ok(F.some(x => /not set as a flex board/.test(x.text)) && F.some(x => /No bend is marked/.test(x.text)), 'a rigid board without bends');
  F = Fx.check(D, { bends: [{ name: 'B5', axis: 'y', pos: 5, radius: 2, angle: 90 }] }); ok(F.some(x => /track pieces? cross/.test(x.text)), 'a fold line along the board: tracks run along it');
  const p = Fx.profile(40, [{ pos: 20, radius: 2, angle: 90 }]), end = p[p.length - 1]; near(end[0], 20 - Math.PI / 2 + 2, 0.05, 'folded by 90°: where it ends, across'); near(end[1], 2 + 20 - Math.PI / 2, 0.05, 'and up');
  const flat = Fx.profile(40, []); ok(flat.length === 2 && flat[1][0] === 40 && flat[1][1] === 0, 'without bends the board is flat');
  const u = Fx.profile(40, [{ pos: 20, radius: 2, angle: 180 }]); near(u[u.length - 1][1], 4, 0.05, 'folded by 180°: the two halves are one diameter apart');
  const m3 = Fx.mesh(40, 10, [{ pos: 20, radius: 2, angle: 90 }]); ok(m3.length === 11 && m3.filter(q => q.bent).length === 9 && m3[0].pts[2].join() === '18.429,10,0' && Math.abs(m3[10].pts[1][2] - 20.429) < 0.01 && Fx.mesh(40, 10, []).length === 1, 'the folded board in 3D: two flat pieces and the bend between them');
  ok(/^<svg /.test(Fx.sideSvg(40, [{ pos: 20, radius: 2, angle: 90 }])) && /<polygon/.test(Fx.topSvg(D, { bends: [{ pos: 20, radius: 2, angle: 90 }] })), 'the two drawings'); }

// ----- SensorPilot -----
{ ok(Se.e96(4720) === 4750 && Se.e96(9000) === 9090 && Se.e96(1000) === 1000 && Se.e96(0) === 0, '1 % values for the resistors that set a gain');
  ok(Se.e24(4720) === 4700 && Se.e24(9600) === 10000 && Se.e24(0.97) === 1 && Se.e6(3.1e-9) === 3.3e-9 && Se.e24(0) === 0, 'standard part values');
  const base = { bits: 12, vref: 3.3, supply: 3.3 }, ecg = Se.design({ ...Se.SENSORS.ecg, ...base });
  ok(ecg.ok && ecg.two && ecg.diff, 'ECG: two stages, differential'); near(ecg.gain, 0.4 * 3.3 / 5e-3, 1e-6, 'the largest signal fills 80 % of the range'); ok(ecg.g1 <= 0.4 * 3.3 / 0.305 + 1e-9, 'the first stage does not push the electrode offset into a rail: gain ' + ecg.g1.toFixed(2)); near(ecg.g1 * ecg.g2, ecg.gain, 1e-6, 'the stages multiply to the total');
  near(ecg.noise.density, Math.sqrt(2 * 55e-9 ** 2 + 1.656e-20 * 2e5 + 2 * (100e-15 * 1e5) ** 2), 1e-10, 'noise: amplifier, source resistance and input current'); near(ecg.noise.total, ecg.noise.density * Math.sqrt(149.5), 1e-9, 'over the band');
  ok(ecg.amp.name === 'OPA333' && ecg.amp.zero && ecg.parts.some(p => p.ref === 'C1') && ecg.numbers.fhp > 0.3 && ecg.numbers.fhp < 0.8, 'a zero-drift amplifier and a high-pass near 0.5 Hz: ' + ecg.numbers.fhp.toFixed(2) + ' Hz');
  ok(ecg.findings.every(f => f.level !== 'bad') && ecg.adc.rate >= 5 * 150, 'nothing is wrong, and the sample rate is five times the band');
  const noHp = Se.design({ ...Se.SENSORS.ecg, f1: 0, ...base }); ok(noHp.findings.some(f => f.level === 'bad' && /offset/.test(f.text)), 'an offset with a band from 0 Hz is called out');
  const eeg = Se.design({ ...Se.SENSORS.eeg, bits: 12, vref: 3.3, supply: 3.3 }); ok(eeg.findings.some(f => /source resistance.*not from the amplifier/.test(f.text)), 'when the source resistance sets the noise, it says so');
  const coarse = Se.design({ ...Se.SENSORS.volt, vmin: 1e-6, vmax: 1, bits: 8, vref: 3.3, supply: 3.3 }); ok(coarse.findings.some(f => f.level === 'warn' && /coarser than your smallest signal/.test(f.text)), 'too few ADC bits');
  const ph = Se.design({ ...Se.SENSORS.photo, ...base }); ok(ph.ok && ph.kind === 'i', 'photodiode: a transimpedance stage'); near(ph.numbers.rf, Se.e24(0.8 * 3.3 / 2e-6), 1, 'its feedback resistor'); near(ph.numbers.bw, 1 / (2 * Math.PI * ph.numbers.rf * ph.numbers.cf), 1e-6, 'its bandwidth');
  const nt = Se.design({ ...Se.SENSORS.ntc, ...base }); ok(nt.ok && nt.kind === 'ntc' && !nt.amp && nt.numbers.stepMid < 0.05 && nt.numbers.stepWorst >= nt.numbers.stepMid, 'thermistor: no amplifier, steps of hundredths of a degree');
  const br = Se.design({ ...Se.SENSORS.bridge, ...base }); near(br.numbers.vmax, 2e-3 * 3.3, 1e-9, 'bridge: 2 mV/V at 3.3 V'); ok(br.amp.zero && br.diff, 'a zero-drift amplifier for a slow signal');
  const slow = Se.design({ ...Se.SENSORS.mic, ...base }); ok(slow.amp.vmin <= 3.3 && Se.AMPS.filter(a => a.vmin > 3.3).length > 0 && (slow.amp.gbw >= slow.gain * 20e3 * 10 || slow.findings.some(f => f.level === 'warn')), 'no amplifier is suggested that cannot run from the supply: ' + slow.amp.name);
  ok(!Se.design({ kind: 'v', vmin: 1, vmax: 0.1, f1: 0, f2: 10, ...base }).ok && !Se.design({ kind: 'v', vmin: 1e-3, vmax: 0.1, f1: 50, f2: 10, ...base }).ok && !Se.design({ ...Se.SENSORS.ecg, bits: 12, vref: 0, supply: 3.3 }).ok, 'impossible inputs are refused');
  const t = Se.chipTargets(ecg); near(t.gain_db.min, 20 * Math.log10(264) - 1, 0.05, 'ChipPilot targets: gain'); ok(t.noise_uv.max === 4 && t.f_hp.max === 0.5 && t.f_lp.min === 150 && Se.chipTargets(nt) === null, 'noise, band; none for a thermistor');
  const pr = Se.prompt('ECG electrodes', ecg); ok(/SENSE_P and SENSE_N/.test(pr) && /ADC_IN/.test(pr) && ecg.parts.every(p => pr.includes(p.ref + ': ' + p.value)) && Se.prompt('x', { ok: false }) === '', 'the request to the copilot names every part');
  // the circuit as it goes on the schematic: every pin wired once, and it really has the gain that was worked out
  const val = v => { const m = /^([\d.]+)\s*([pnumkMG]?)/.exec(String(v)); return m ? +m[1] * ({ p: 1e-12, n: 1e-9, u: 1e-6, m: 1e-3, k: 1e3, M: 1e6, G: 1e9 }[m[2]] || 1) : NaN; };
  const solve = (key, more = {}) => { const s = { ...Se.SENSORS[key], ...base, ...more }, r = Se.design(s), p = Se.plan(r, s, { refs: ['R1', 'U1', 'C1'] }), at = {}; for (const c of p.connections) for (const x of c.pins) at[x] = /^GND$/.test(c.net) ? '0' : c.net;
    const els = p.components.map(c => c.type === 'resistor' ? { t: 'R', n: c.ref, a: at[c.ref + '.1'], b: at[c.ref + '.2'], r: val(c.value) } : c.type === 'capacitor' ? { t: 'C', n: c.ref, a: at[c.ref + '.1'], b: at[c.ref + '.2'], c: val(c.value) } : { t: 'OP', n: c.ref, inp: at[c.ref + '.3'], inn: at[c.ref + '.2'], out: at[c.ref + '.6'], vp: at[c.ref + '.7'], vn: at[c.ref + '.4'], a0: 1e6, gbw: 1e9, headHi: 0.02, headLo: 0.02, rout: 1 });
    return { s, r, p, at, els: [...els, { t: 'V', n: 'VS', p: p.supply, m: '0', dc: 3.3 }] }; };
  for (const k of Object.keys(Se.SENSORS)) { const { p } = solve(k), n = {}; for (const c of p.connections) for (const x of c.pins) n[x] = (n[x] || 0) + 1;
    ok(p.components.every(c => (c.type === 'opamp' ? ['2', '3', '4', '6', '7'] : ['1', '2']).every(q => n[c.ref + '.' + q] === 1)) && new Set(p.components.map(c => c.ref)).size === p.components.length && !p.components.some(c => ['R1', 'U1', 'C1'].includes(c.ref)) && p.components.every(c => c.value && !/undefined|NaN/.test(c.value)), k + ': every pin is wired once, no name is used twice or taken from the design'); }
  { const { r, els } = solve('ecg'), a = SimCore.ac({ els: [...els, { t: 'V', n: 'VSIG', p: 'SENSE_P', m: 'SENSE_N', dc: 0, ac: 1 }] }, { source: 'VSIG', fstart: 0.01, fstop: 1e4, points: 20 }), d = SimCore.describe(a.f, a.v.ADC_IN);
    ok(a.ok, 'the ECG circuit can be solved'); near(d.peakGain, r.gain, r.gain * 0.03, 'the ECG circuit as wired has the gain that was worked out'); near(d.lo, r.numbers.fhp, r.numbers.fhp * 0.25, 'its high-pass corner'); near(d.hi, r.numbers.flp, r.numbers.flp * 0.25, 'and its low-pass corner'); }
  { const { r, els } = solve('volt'), a = SimCore.ac({ els: [...els, { t: 'V', n: 'VSIG', p: 'SENSE_P', m: '0', dc: 0.01, ac: 1 }] }, { source: 'VSIG', fstart: 1, fstop: 1e5, points: 20 }), d = SimCore.describe(a.f, a.v.ADC_IN); near(d.peakGain, r.gain, r.gain * 0.02, 'a single-ended voltage sensor: the gain as worked out'); }
  { const { r, els } = solve('mic'), a = SimCore.ac({ els: [...els, { t: 'V', n: 'VSIG', p: 'SENSE_P', m: '0', dc: 0, ac: 1 }] }, { source: 'VSIG', fstart: 1, fstop: 1e6, points: 20 }), d = SimCore.describe(a.f, a.v.ADC_IN); near(d.peakGain, r.gain, r.gain * 0.06, 'a microphone: gain behind the input capacitor'); }
  { const { r, els } = solve('photo'), a = SimCore.ac({ els: [...els, { t: 'R', n: 'RX', a: 'SENSE_P', b: '0', r: 1e12 }] }, { inject: ['0', 'SENSE_P'], fstart: 1, fstop: 100, points: 5 }); near(Math.hypot(a.v.TIA_OUT.re[0], a.v.TIA_OUT.im[0]), r.numbers.rf, r.numbers.rf * 0.01, 'a photodiode: one amp in gives the feedback resistance in volts'); }
  ok(Se.AMPS.length >= 25 && new Set(Se.AMPS.map(a => a.name)).size === Se.AMPS.length && Se.AMPS.every(a => a.en > 0 && a.gbw > 0 && a.iq > 0 && a.vmin > 0), 'the list of amplifiers: ' + Se.AMPS.length);
  ok(Object.values(Se.SENSORS).every(s => { const r = Se.design({ ...s, ...base }); return r.ok && !/undefined|NaN/.test(JSON.stringify([r.stages, r.parts, r.findings])); }), 'every sensor gives a design without gaps'); }

// ----- IP manager -----
{ const items = [{ name: 'comp', versions: [{ version: 'v2', kind: 'analog', process: 'ihp-sg13g2', width: 82.24, height: 38.6, clean: true, notes: 'low power', tags: ['ecg'], saved: '2026-12-24' }, { version: 'v1', kind: 'analog', process: 'ihp-sg13g2', clean: false }] }, { name: 'uart', versions: [{ version: 'v1', kind: 'digital', process: 'sky130A', width: 100, height: 90, clean: true }] }];
  let r = Ip.rows(items); ok(r.length === 2 && r[0].versions.join() === 'v2,v1' && r[0].clean && r[0].size === '82.2 × 38.6 µm' && r[1].processName === 'SkyWater 130 nm', 'the table: newest version first');
  ok(Ip.rows(items, 'ecg').length === 1 && Ip.rows(items, 'SKYWATER')[0].name === 'uart' && Ip.rows(items, 'low power').length === 1 && !Ip.rows(items, 'zzz').length, 'search by tag, process and note');
  ok(Ip.stubOf('amp', { pins: ['inp', 'out'], digital: { out: 'output' } }) === '(* blackbox *)\nmodule amp (inout wire inp, output wire out);\nendmodule\n', 'the empty module of an analog block');
  ok(/module uart \(input wire clk, output wire tx\);/.test(Ip.stubOf('uart', { modules: [{ name: 'uart', header: 'input wire clk,\n  output wire tx' }] })), 'and of a digital one, from its own header');
  const m = { name: 'comp', version: 'v2', process: 'ihp-sg13g2', width: 82, height: 38, pins: ['inp', 'out'], digital: { out: 'output' }, block: { name: 'comp', gds: '/blocks/comp/comp.gds', lef: '/blocks/comp/comp.lef', lib: '/blocks/comp/comp.lib' } };
  r = Ip.useInChip({ files: { 'top.v': 'x' }, pdk: 'ihp-sg13g2', pdkSet: true, blocks: [{ name: 'comp', gds: 'old', lef: 'old', inst: 'u_c1', x: 10, y: 20, rot: 'S' }] }, m);
  ok(r.cfg.blocks.length === 1 && r.cfg.blocks[0].gds === '/blocks/comp/comp.gds' && r.cfg.blocks[0].lib && r.cfg.blocks[0].inst === 'u_c1' && r.cfg.blocks[0].x === 10 && r.cfg.blocks[0].rot === 'S' && r.cfg.blocks[0].ip === 'v2', 'used in a chip: the block entry is replaced, its place is kept');
  ok(/\(\* blackbox \*\)\nmodule comp \(inout wire inp, output wire out\);/.test(r.cfg.files['comp_block.v']) && r.cfg.files['top.v'] === 'x' && /comp v2/.test(r.note), 'its empty module is added, the other files stay');
  ok(/cannot move to another process/.test(Ip.useInChip({ pdk: 'sky130A', pdkSet: true }, m).error) && /no layout files/.test(Ip.useInChip({}, { name: 'x' }).error), 'a block for another process is refused');
  r = Ip.useInChip({}, m); ok(r.cfg.pdk === 'ihp-sg13g2' && r.cfg.pdkSet === true && r.cfg.blocks[0].inst === 'u_comp', 'a chip without a process takes the process of the block'); }

console.log(`${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0);
