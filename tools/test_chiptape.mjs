// Tests of js/chiptape.js: bonding diagram, tape-out check, test plan, test sketch.   node tools/test_chiptape.mjs
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url), T = require('../js/chiptape.js'), C = require('../js/chippilot.js');
let failed = 0, passed = 0; const ok = (c, what) => { if (c) passed++; else { failed++; console.log('  FAIL ' + what); } };
const cfg = { kind: 'chip', pdk: 'ihp-sg13g2', top: 'counter', clock: 'clk', period: 20, files: C.SAMPLES.counter.files };

const b = T.bonding(cfg); ok(!b.error && b.wires.length === 16 && !b.exact, 'one wire per pad, positions estimated before a build');
ok(!b.problems.length, 'the default package bonds without a problem: ' + b.problems.join(' '));
ok(new Set(b.wires.map(w => w.pin)).size === b.wires.length && new Set(b.wires.map(w => w.inst)).size === b.wires.length, 'no pin and no pad is used twice');
const mid = b.wires.find(w => w.side === 'west'); ok(mid.from[0] < 0 && mid.to[0] < mid.from[0], 'a pad on the left goes to a pin on the left');
const pads = b.wires.map(w => ({ inst: w.inst, x: w.x + 530, y: w.y + 530 }));
const e = T.bonding(cfg, { pads, die: [1060, 1060] }); ok(e.exact && !e.problems.length && Math.abs(e.wires[0].len - b.wires[0].len) < 1e-6, 'the real pad positions are used');
const sw = pads.map(p => ({ ...p })), s = b.wires.filter(w => w.side === 'south'), A = sw.find(p => p.inst === s[0].inst), B = sw.find(p => p.inst === s[2].inst); [A.x, B.x] = [B.x, A.x];
ok(T.bonding(cfg, { pads: sw, die: [1060, 1060] }).problems.some(p => /cross/.test(p)), 'swapped pads: the wires cross');
ok(T.bonding(cfg, { pads: pads.slice(1), die: [1060, 1060] }).problems.some(p => /No bond pad/.test(p)), 'a missing pad is reported');
ok(T.bonding(cfg, { pads, die: [3000, 3000] }).problems.some(p => /does not fit/.test(p)), 'a die larger than the exposed pad');
ok(T.bondCsv(b).trim().split('\n').length === 17 && /estimate/.test(T.bondSheet(b)) && /finished layout/.test(T.bondSheet(e)), 'table and page');
for (const [pdk, v] of [['sky130A', 1.8], ['gf180mcuD', 3.3]]) { const b = T.bonding({ ...cfg, pdk }), p = T.testPlan({ ...cfg, pdk }); ok(!b.error && b.wires.every(w => w.len > 0.4) && !/undefined|NaN/.test(T.bondSheet(b)) && p.steps.find(q => q.key === 'v_core').sim === v && p.steps.some(q => q.key === 'v_io') === (v !== 3.3) && !b.pin.pins.some(q => /LINK/i.test(q.name)), pdk + ': bonding and test plan with its supplies'); }
ok(T.bonding({ ...cfg, pdk: 'mypdk' }).error, 'no pad ring: an error, not a picture');

const good = { id: 'r1', state: 'done', full: true, top: 'counter', files: ['gds'], period: 20, clock: 'clk', steps: ['62-klayout-sealring', '63-klayout-filler'], metrics: { klayout__drc_error__count: 0, design__lvs_error__count: 0, antenna__violating__nets: 0, klayout__antenna_error__count: 0, klayout__density_error__count: 0, design__disconnected_pin__count: 0, timing__setup_vio__count: 0, timing__hold_vio__count: 0, timing__setup__ws: 5, timing__hold__ws: 0.1 }, drc_cells: {} };
const o = { sim: true, same: true, blocks: [], pads, die: [1060, 1060] };
let r = T.tapeout(cfg, good, o); ok(!r.ready && r.bad === 0 && r.open === 8 && ['synchronizer', 'proof', 'Power measured'].every(w => r.items.some(i => i.state === 'open' && i.what.includes(w))), 'the clock check, the proof and the power count as open until they ran');
Object.assign(cfg, { cdc: { key: T.filesKey(cfg.files), problems: 0, warnings: 0, safe: 0, clocks: 1 }, equiv: { id: 'r1', proven: true }, power: { id: 'r1', total: 2.4e-4, blocks: [{ name: 'u_core', total: 1e-4, percent: 40 }] } });
ok(T.tapeout({ ...cfg, cdc: { ...cfg.cdc, problems: 2 } }, good, o).items.some(i => i.state === 'bad' && /2 crossings are not safe/.test(i.text)) && T.tapeout({ ...cfg, equiv: { id: 'r1', proven: false } }, good, o).bad === 1 && T.tapeout({ ...cfg, power: { id: 'r0', total: 1 } }, good, o).open === 6 && T.tapeout({ ...cfg, cdc: { ...cfg.cdc, key: 1 } }, good, o).open === 6, 'an unsafe crossing and a failed proof count as failed; results of another build or other files do not count');
ok(/240 µW, most in u_core/.test(T.tapeout(cfg, good, o).items.find(i => /Power measured/.test(i.what)).text), 'the measured power is named');
r = T.tapeout(cfg, good, o); ok(!r.ready && r.bad === 0 && r.open === 5, `a clean chip still needs five confirmations by people (${r.bad} bad, ${r.open} open)`);
const all = Object.fromEntries(T.HUMAN.map(h => [h[0], 'r1'])); ok(T.tapeout({ ...cfg, tapeConfirmed: all }, good, o).ready, 'ready when all is confirmed');
ok(!T.tapeout({ ...cfg, tapeConfirmed: all }, { ...good, id: 'r2' }, o).ready, 'a new build has to be confirmed again');
ok(T.tapeout(cfg, null, {}).bad === 2, 'nothing built, nothing simulated');
ok(T.tapeout(cfg, good, { ...o, same: false }).items.some(i => i.state === 'bad' && /changed since/.test(i.text)), 'an old build is refused');
ok(T.tapeout(cfg, { ...good, metrics: { ...good.metrics, design__lvs_error__count: 3 } }, o).items.some(i => i.state === 'bad' && i.text === '3 errors'), 'LVS errors');
ok(T.tapeout(cfg, { ...good, steps: ['51-openroad-fillinsertion'] }, o).items.filter(i => /Seal ring|Metal fill/.test(i.what) && i.state !== 'ok').length === 2, 'filler cells are not metal fill');
const m2 = { ...good.metrics }; delete m2.klayout__density_error__count; ok(T.tapeout(cfg, { ...good, metrics: m2 }, o).items.some(i => i.what === 'Metal density' && i.state === 'open'), 'a check that did not run is open, not passed');
const s2 = C.SAMPLES.ecg_uart, mixed = { kind: 'chip', pdk: 'ihp-sg13g2', top: s2.name, clock: 'clk', files: s2.files };
r = T.tapeout(mixed, good, { ...o, blocks: [{ name: 'ecg_amp', clean: true, width: 1, height: 1, checks: { wired: { all_pass: true }, spread: { corners: { runs: 21, good: 15, all_pass: false }, mc: { runs: 50, yield: { pct: 98, low: 89, high: 100 } } } } }, { name: 'ramp_adc', clean: false }] });
const st = w => (r.items.find(i => i.what === w) || {}).state; ok(st('ecg_amp: works with the wiring of its layout') === 'ok' && st('ecg_amp: works at every corner') === 'bad' && st('ecg_amp: yield') === 'ok' && st('ramp_adc: layout clean (DRC and LVS)') === 'bad' && st('ramp_adc: wiring, corners and yield') === 'open', 'the kept checks of the analog blocks');

// the testbench as vectors: a two-bit counter by hand
const pin = { clock: 'clk', pins: [{ port: 'clk', kind: 'in', name: 'clk', inst: 'pad_clk' }, { port: 'en', kind: 'in', name: 'en', inst: 'pad_en' }, { port: 'q', kind: 'out', name: 'q1', inst: 'pad_q_1' }, { port: 'q', kind: 'out', name: 'q0', inst: 'pad_q_0' }] };
const w = { end: 40, signals: [{ name: 'clk', width: 1, changes: [[0, '0'], [5, '1'], [10, '0'], [15, '1'], [20, '0'], [25, '1'], [30, '0']] }, { name: 'dut.en', width: 1, changes: [[0, '0'], [8, '1']] }, { name: 'dut.q', width: 2, changes: [[0, 'x'], [5, '0'], [15, '1'], [25, '10']] }] };
const v = T.vectors(w, pin); ok(v && JSON.stringify(v.rows) === JSON.stringify([{ i: '0', o: '00' }, { i: '1', o: '01' }, { i: '1', o: '10' }]), 'inputs before the edge, outputs before the next: ' + JSON.stringify(v && v.rows));
ok(T.vectors({ ...w, signals: w.signals.slice(0, 2) }, pin) === null, 'a pin that was not recorded: no vectors');
ok(T.vectors({ ...w, signals: [w.signals[0], w.signals[1], { name: 'dut.q', width: 2, changes: Array.from({ length: 4000 }, (_, i) => [i / 200, i % 2 ? '1' : '0']) }] }, pin).rows.length < 3, 'a recording that was cut off is not used beyond its end');

const plan = T.testPlan(cfg, { job: good, vectors: null }), keys = plan.steps.map(x => x.key); ok(keys.indexOf('short_core') === 0 && keys.includes('v_core') && keys.includes('logic') && keys.includes('fmax'), 'the plan starts with shorts');
const m = T.measured({ min: 1.08, max: 1.32 }, ['1.2', '', '1.4']); ok(m.n === 2 && m.ok === 1 && m.pass === false && Math.abs(m.mean - 1.3) < 1e-9, 'measured values against the limits'); ok(T.measured({}, ['', '']) === null, 'nothing measured');
ok(T.measuredHtml(cfg, plan) === '' && /Core supply/.test(T.measuredHtml({ ...cfg, measured: { v_core: ['1.21'] } }, plan)), 'only measured values reach the datasheet');
let fw = T.firmware(plan, { board: 'pico' }); ok(!fw.error && new Set(Object.values(fw.map)).size === Object.keys(fw.map).length && /P_RST_N, LOW/.test(fw.text), 'every signal has its own pin; the reset is active low');
fw = T.firmware(plan, { board: 'esp32' }); ok(!fw.error && !['clk', 'rst_n', 'en'].some(n => [34, 35].includes(fw.map[n])), 'ESP32: pins that cannot drive are not used for inputs of the chip');
ok(/too few pins/.test(T.firmware(plan, { board: 'xiao' }).error || ''), 'a board with too few pins is refused');
ok(/VEC\[\]\[2\]/.test(T.firmware({ pin: { ...pin, name: 't' }, vectors: v }, {}).text), 'the sketch carries the testbench');

const mod = C.modules({ 'a.v': 'module a (input wire clk,\n inout wire hv, // direct: driver\n inout wire vin // input\n); endmodule' })[0], chip = C.makeChip(mod, { pdk: 'ihp-sg13g2', clock: 'clk' });
ok(/\.hv\(hv_PAD\)/.test(chip.verilog) && /\.vin\(vin_core\)/.test(chip.verilog), 'a pin marked direct goes past the protection resistor');
console.log(`${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0);
