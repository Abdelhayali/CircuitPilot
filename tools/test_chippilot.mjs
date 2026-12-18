// ChipPilot: the Verilog reader, the checks before a build and the result figures.   node tools/test_chippilot.mjs
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const C = require('../js/chippilot.js');
let pass = 0, fail = 0;
const ok = (c, what) => { if (c) pass++; else { fail++; console.log('FAIL', what); } };
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), what + ': ' + JSON.stringify(a) + ' != ' + JSON.stringify(b));

// every example parses, has a top module and a clock, and passes the checks
for (const [k, s] of Object.entries(C.SAMPLES)) {
  const mods = C.modules(C.designOnly(s.files)), top = mods.find(m => m.name === s.name);
  ok(top && top.top, k + ' top module');
  eq(C.guessClock(top.ports), 'clk', k + ' clock');
  eq(C.check({ files: s.files, top: s.name, clock: 'clk' }), [], k + ' checks');
}
// hierarchy: the module nobody uses is the top
const alu = C.modules(C.SAMPLES.alu.files);
eq(alu.map(m => [m.name, m.top]), [['alu', true], ['adder', false]], 'alu hierarchy');
// ports: directions and widths, ANSI and old style, comments ignored
const m1 = C.modules({ 'a.v': 'module a #(parameter W = 8) (input wire clk, /* x */ input [W-1:0] d, input [3:0] sel, e, output reg [7:0] q, inout io); // module fake (\n endmodule' })[0];
eq(m1.ports.map(p => p.dir[0] + p.name + p.width), ['iclk', 'id[W-1:0]', 'isel[3:0]', 'ie[3:0]', 'oq[7:0]', 'iio'].map((x, i) => i === 5 ? 'iio' : x), 'ansi ports');
const m2 = C.modules({ 'b.v': 'module b (clk, d, q);\n input clk;\n input [3:0] d;\n output [3:0] q;\n reg [3:0] q;\n always @(posedge clk) q <= d;\nendmodule' })[0];
eq(m2.ports.map(p => p.dir[0] + p.name + p.width), ['iclk', 'id[3:0]', 'oq[3:0]'], 'old style ports');
eq(C.guessClock(C.modules({ 'c.v': 'module c (input sys_clock, input [1:0] clk_sel, output y); endmodule' })[0].ports), 'sys_clock', 'clock by name, one bit only');
eq(C.guessClock(C.modules({ 'c.v': 'module c (input a, output y); assign y = a; endmodule' })[0].ports), '', 'no clock');
// checks
const lv = l => l.map(i => i.level);
eq(lv(C.check({ files: { 'a.v': '' }, top: 'a' })), ['error'], 'empty');
eq(lv(C.check({ files: { 'a.v': 'module a (input clk); ' }, top: 'a' })), ['error'], 'no endmodule');
ok(C.check({ files: { 'a.v': 'module a (input x, output y); assign y = x; endmodule' }, top: 'zz' })[0].text.includes('no module "zz"'), 'wrong top');
ok(C.check({ files: { 'a.v': 'module a (input x, output y); assign y = x; endmodule' }, top: 'a', clock: 'clk' }).some(i => i.level === 'error' && /clock/.test(i.text)), 'clock not a port');
ok(C.check({ files: { 'a.v': 'module a (input c, output reg y); always @(posedge c) y <= ~y; endmodule' }, top: 'a', clock: '' }).some(i => i.level === 'warn' && /no clock/.test(i.text)), 'flip-flops without clock');
ok(C.check({ files: { 'a.v': 'module a (input c, output reg y); initial y = 0; always @(posedge c) y <= #1 ~y; endmodule' }, top: 'a', clock: 'c' }).length === 2, 'initial and delay warned');
ok(!C.check({ files: { 'a.v': 'module a #(parameter N = 4) (input c, output y); b #(.W(N)) u (.c(c), .y(y)); endmodule\nmodule b #(parameter W = 1) (input c, output y); assign y = c; endmodule' }, top: 'a', clock: '' }).length, 'parameters are not delays');
// result figures
const s = C.summary({ design__instance__count: 120, design__instance__area: 1500.5, design__die__bbox: '0.0 0.0 80.5 90.2', timing__setup__ws: 12.5, timing__hold__ws: 0.3, power__total: 1.2e-4, magic__drc_error__count: 0, design__lvs_error__count: 0, route__wirelength: 2100 }, { period: 20 });
ok(s.cells === 120 && Math.abs(s.w - 80.5) < 1e-9 && Math.abs(s.h - 90.2) < 1e-9, 'cells and die');
ok(Math.abs(s.fmax - 1000 / 7.5) < 1e-6 && s.clean, 'fastest clock ' + s.fmax);
const bad = C.summary({ timing__setup__ws: -1.5, timing__hold__ws: -0.1, magic__drc_error__count: 3, design__lvs_error__count: 1 }, { period: 5 });
ok(!bad.clean && bad.problems.length === 4 && /misses by 1\.50 ns/.test(bad.problems[0]) && Math.abs(bad.fmax - 1000 / 6.5) < 1e-6, 'findings ' + JSON.stringify(bad.problems));
ok(C.summary({}, {}).clean && C.summary(null, null).cells === null, 'no figures');
ok(C.summary({ timing__setup__ws: '3.5' }, { period: 10 }).setup === 3.5, 'figures as text');
// progress
const p0 = C.progress({ steps: [] }); ok(p0.label === 'Starting' && p0.done === 0, 'progress start');
const p1 = C.progress({ steps: ['01-verilator-lint', '05-yosys-synthesis', '13-openroad-floorplan', '27-openroad-globalplacement'] });
ok(/Placement/.test(p1.label) && p1.done > 0 && p1.done < 0.2, 'progress placement ' + JSON.stringify(p1));
ok(/Routing/.test(C.progress({ steps: ['44-openroad-detailedrouting'] }).label), 'progress routing');
ok(/Synthesis: staprepnr/.test(C.progress({ steps: ['06-yosys-synthesis', '12-openroad-staprepnr'] }).label), 'an early timing check does not jump to the timing stage');
ok(/Layout and checks/.test(C.progress({ steps: ['44-openroad-detailedrouting', '57-magic-streamout', '70-netgen-lvs'] }).label), 'progress last stage');
ok(C.progress({ steps: Array.from({ length: 200 }, (_, i) => i + '-x') }).done <= 0.98, 'progress never full while running');
// testbenches: simulated, never built
ok(C.isTb('counter_tb.v') && C.isTb('tb_alu.sv') && C.isTb('uart_test.v') && !C.isTb('counter.v') && !C.isTb('stub.v') && !C.isTb('attest.v'), 'testbench file names');
eq(Object.keys(C.designOnly(C.SAMPLES.counter.files)), ['counter.v'], 'the testbench is left out of the build');
eq(C.benchOf(C.SAMPLES.counter.files), { file: 'counter_tb.v', top: 'counter_tb' }, 'the testbench module');
ok(C.benchOf(C.SAMPLES.pwm.files) === null, 'no testbench');
eq(C.modules(C.designOnly(C.SAMPLES.counter.files)).map(m => m.name), ['counter'], 'the top module is not the testbench');
const tb = C.makeBench(C.modules(C.SAMPLES.uart.files)[0], 'clk', 20);
ok(/module uart_tx_tb;/.test(tb) && /reg {2}\[7:0\] data = 0;/.test(tb) && /wire tx;/.test(tb) && /always #10 clk = ~clk;/.test(tb) && /rst_n = 1;/.test(tb) && /\$dumpvars\(0, uart_tx_tb\)/.test(tb) && /\$finish/.test(tb), 'a generated testbench has clock, reset, waves and $finish');
ok(C.isTb('uart_tx_tb.v') && C.modules({ 't.v': tb })[0].name === 'uart_tx_tb', 'the generated testbench parses');
const tb2 = C.makeBench(C.modules({ 'c.v': 'module c (input a, input reset, output y); assign y = a; endmodule' })[0], '', 20);
ok(!/always #/.test(tb2) && /reg {2}reset = 1;/.test(tb2) && /reset = 0;/.test(tb2) && /#400;/.test(tb2), 'no clock, active-high reset');
// what a simulation says
ok(C.verdict({ ok: true, output: 'PASS: count = 10' }).pass, 'pass');
ok(C.verdict({ ok: true, output: 'PASS: a\nFAIL: b' }).bad, 'a failure wins over a pass');
ok(/compile/.test(C.verdict({ ok: false, output: 'src/counter.v:9: syntax error' }).text), 'compile error');
ok(/compile/.test(C.verdict({ ok: false, output: 'src/a.v:3: error: Unknown module type: adder\n2 error(s) during elaboration.' }).text), 'missing module');
ok(/in time/.test(C.verdict({ ok: false, timeout: true, output: '' }).text), 'no $finish');
ok(!C.verdict({ ok: true, output: 'done at 400 ns' }).pass && !C.verdict({ ok: true, output: 'done' }).bad, 'neither pass nor fail');
ok(!C.verdict({ ok: true, output: 'PASSWORD ok, no errors' }).bad, 'whole words only');
eq([C.hex('00001010'), C.hex('11111111'), C.hex('xxxx'), C.hex('zz'), C.hex('1x0'), C.hex('1'.repeat(64))], ['A', 'FF', 'x', 'z', '1x0', 'FFFFFFFFFFFFFFFF'], 'bus values in hex');
eq([C.timeUnit('1ps', 320000), C.timeUnit('1ns', 400), C.timeUnit('1us', 20000)], [{ k: 0.001, unit: 'ns' }, { k: 1, unit: 'ns' }, { k: 0.001, unit: 'ms' }], 'time unit of the waveforms');
eq(['dfrtp_2', 'dfxtp_1', 'a21oi_2', 'o2bb2a_2', 'nand3_2', 'clkbuf_4', 'inv_2', 'conb_1', 'mux2_1', 'zzz'].map(C.cellKind), ['flip-flop with reset', 'flip-flop', 'AND-OR compound gate', 'AND-OR compound gate', 'NAND', 'buffer', 'inverter', 'constant 0 / 1', 'multiplexer', ''], 'cell kinds');
// real figures of a build (the counter on sky130A, 20 ns): stdcell count, die, fastest clock
const real = C.summary({ design__instance__count: 141, design__instance__count__stdcell: 63, design__instance__area__stdcell: 680.653, design__die__bbox: '0.0 0.0 42.23 52.95', design__die__area: 2236.08, design__instance__utilization: 0.738128, timing__setup__ws: 11.894841, timing__hold__ws: 0.135183, power__total: 0.000158, route__wirelength: 1018, magic__drc_error__count: 0, klayout__drc_error__count: 0, design__lvs_error__count: 0, antenna__violating__nets: 0, design__xor_difference__count: 0 }, { period: 20 });
ok(real.cells === 63 && real.clean && Math.abs(real.fmax - 123.38) < 0.01 && Math.abs(real.w - 42.23) < 1e-9, 'a real build: ' + real.cells + ' cells, ' + real.fmax.toFixed(1) + ' MHz');
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
