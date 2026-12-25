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
  const blocks = [...Object.values(s.files).join('\n').matchAll(/blackbox \*\)\s*module (\w+)/g)].map(m => ({ name: m[1] }));
  eq(C.check({ files: s.files, top: s.name, clock: 'clk', blocks }), [], k + ' checks');
  if (blocks.length) ok(C.check({ files: s.files, top: s.name, clock: 'clk' }).filter(i => /has no layout yet/.test(i.text)).length === blocks.length, k + ': a block without a layout is named before a build');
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
const nc = C.summary({ timing__setup__ws: 2.7, timing__hold__ws: -6.8, design__instance__count: 132 }, { period: 20, clock: '' });
ok(nc.fmax === undefined && nc.setup === null && nc.hold === null && nc.clean, 'a design without a clock shows no clock figures');
ok(C.summary({ timing__setup__ws: 2.7 }, { period: 20, clock: 'clk' }).fmax > 57, 'with a clock it does');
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
eq(C.benchOf({ 'pwm.v': '', 'pwm_tb.v': 'module pwm_tb; endmodule', 'tog.v': '', 'tog_tb.v': 'module tog_tb; endmodule' }, 'tog'), { file: 'tog_tb.v', top: 'tog_tb' }, 'the testbench of the top module is the one that runs');
eq(C.benchOf({ 'pwm_tb.v': 'module pwm_tb; endmodule', 'tb_tog.v': 'module tb; endmodule' }, 'tog').file, 'tb_tog.v', 'also when it is named tb_<top>');
eq(C.benchOf({ 'pwm_tb.v': 'module pwm_tb; endmodule' }, 'tog').file, 'pwm_tb.v', 'else the only one');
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
// ---------- a full chip: the pad ring around a design ----------
const cmod = C.modules(C.designOnly(C.SAMPLES.counter.files))[0];
const chip = C.makeChip(cmod, { pdk: 'ihp-sg13g2', clock: 'clk' });
eq(chip.errors, [], 'the counter becomes a chip');
ok(chip.signals === 12 && chip.supplies === 4 && chip.analog === 0, '12 signal pads and one set of supply pads');
const allPads = [...chip.pads.south, ...chip.pads.east, ...chip.pads.north, ...chip.pads.west];
ok(allPads.length === 16 && new Set(allPads).size === 16 && chip.pads.south[0] === 'pad_clk', 'every pad once, the clock first: ' + chip.pads.south);
ok(['south', 'east', 'north', 'west'].every(s => chip.pads[s].length === 4), 'four pads per side');
ok(['pad_vdd_0', 'pad_vss_0', 'pad_iovdd_0', 'pad_iovss_0'].every(p => allPads.includes(p)), 'core and IO supply pads');
// the die holds the pads: two corners, the edge room and the pads of a side fit, and the core is inside the ring
const PD = C.PADS['ihp-sg13g2'];
ok(chip.die[0] === chip.die[1] && chip.die[0] % 10 === 0 && chip.die[0] - 2 * (PD.edge + PD.corner) >= 4 * PD.w, 'the pads fit on a side: die ' + chip.die[0]);
ok(chip.core[0] === PD.edge + PD.h + PD.ring && chip.core[2] === chip.die[0] - chip.core[0] && chip.core[2] - chip.core[0] >= 200, 'the core is inside the pad ring: ' + chip.core);
ok(chip.clockPort === 'clk_PAD' && chip.clockNet === 'pad_clk/p2c', 'the clock comes through its pad');
const cv = chip.verilog;
ok(/module chip_top \(/.test(cv) && /inout wire \[7:0\] count_PAD/.test(cv) && /sg13g2_IOPadIn pad_clk \(/.test(cv) && /\.p2c\(clk_core\), \.pad\(clk_PAD\)/.test(cv), 'input pads');
ok(/sg13g2_IOPadOut16mA pad_count_7 \(/.test(cv) && /\.c2p\(count_core\[7\]\), \.pad\(count_PAD\[7\]\)/.test(cv) && /sg13g2_IOPadOut16mA pad_tc \(/.test(cv), 'output pads, one per bit');
ok(/\(\* keep \*\) sg13g2_IOPadVdd pad_vdd_0/.test(cv) && /sg13g2_IOPadIOVss pad_iovss_0/.test(cv) && /\(\* keep \*\) counter i_core \(/.test(cv) && /\.count\(count_core\)/.test(cv), 'supply pads and the core');
ok((cv.match(/`ifdef USE_POWER_PINS/g) || []).length === 17 && (cv.match(/`endif/g) || []).length === 17, 'power pins only when asked for');
eq(C.modules({ 'chip_top.v': cv }).map(m => m.name), ['chip_top'], 'the chip top is one complete module');
ok(/create_clock \[get_pins \{pad_clk\/p2c\}\]/.test(chip.sdc) && /set_input_delay -max \$io_delay .*\{rst_n_PAD\} \{en_PAD\}/.test(chip.sdc) && /set_output_delay .*\{count_PAD\[0\]\}.*\{tc_PAD\}/.test(chip.sdc) && !/\{clk_PAD\}/.test(chip.sdc), 'timing of the pins');
ok(/Out30mA pad_tc/.test(C.makeChip(cmod, { pdk: 'ihp-sg13g2', clock: 'clk', drive: 30 }).verilog) && /Out16mA pad_tc/.test(C.makeChip(cmod, { pdk: 'ihp-sg13g2', clock: 'clk', drive: 7 }).verilog), 'pad drive');
ok(C.makeChip(C.modules({ 's.v': 'module small (input a, output y); assign y = a; endmodule' })[0], { pdk: 'ihp-sg13g2' }).die[0] === 1000, 'a design with few pins still gets a 1 mm die');
// the assistant's answers
const rp = C.parseReply('I wrote a counter.\n\n=== FILE: cnt.v ===\nmodule cnt(input clk, output reg q);\nalways @(posedge clk) q <= ~q;\nendmodule\n=== END ===\n=== FILE: cnt_tb ===\n```verilog\nmodule cnt_tb; endmodule\n```\n=== END ===\n=== DELETE: old.v ===\nTOP: cnt\nCLOCK: clk\nPERIOD: 10\nBUILD: chip\nPROCESS: ihp-sg13g2\nNEXT: simulate');
eq(rp, { say: 'I wrote a counter.', files: { 'cnt.v': 'module cnt(input clk, output reg q);\nalways @(posedge clk) q <= ~q;\nendmodule\n', 'cnt_tb.v': 'module cnt_tb; endmodule\n' }, remove: ['old.v'], set: { top: 'cnt', clock: 'clk', period: 10, kind: 'chip', pdk: 'ihp-sg13g2' }, extra: {}, next: 'simulate' }, 'files, settings and the next step of an answer');
eq(C.parseReply('Here:\n\ncnt.v\n```verilog\nmodule cnt; endmodule\n```\nNEXT: check.'), { say: 'Here:', files: { 'cnt.v': 'module cnt; endmodule\n' }, remove: [], set: {}, extra: {}, next: 'check' }, 'a file given as a fenced block');
eq(C.parseReply('Which clock frequency do you need?'), { say: 'Which clock frequency do you need?', files: {}, remove: [], set: {}, extra: {}, next: 'ask' }, 'a plain question');
ok(C.parseReply('x\nCLOCK: none\nPROCESS: tsmc5\nTOP: 9bad\nNEXT: launch').set.clock === null && !C.parseReply('x\nPROCESS: tsmc5\nTOP: 9bad\nNEXT: launch').set.pdk && C.parseReply('NEXT: launch').next === 'ask', 'unknown settings are ignored');
eq(C.parseReply('ok\nSETTING: RSZ_DONT_TOUCH_RX = "^s\\\\[.*|u_inv"\nSETTING: PL_TARGET_DENSITY_PCT = 30\nNEXT: build').extra, { RSZ_DONT_TOUCH_RX: '^s\\[.*|u_inv', PL_TARGET_DENSITY_PCT: 30 }, 'LibreLane settings from the assistant');
const ctx = C.chatContext({ files: C.SAMPLES.counter.files, top: 'counter', clock: 'clk', period: 20, pdk: 'sky130A', kind: 'core' }, { ready: false });
ok(/--- counter\.v ---/.test(ctx) && /--- counter_tb\.v \(testbench\) ---/.test(ctx) && /top module counter, clock clk, period 20 ns/.test(ctx) && /NOT set up/.test(ctx), 'the assistant sees the files, the settings and whether the tools are ready');
ok(/FINDINGS/.test(C.chatContext({ files: { 'a.v': 'module a (input x); ' }, top: 'a', clock: '', period: 20, pdk: 'sky130A', kind: 'core' }, { ready: true })), 'and the findings');
ok(/SIMULATION RESULT: The testbench reports a failure/.test(C.resultText('sim', { ok: true, output: 'FAIL: count = 3' })) && /FAIL: count = 3/.test(C.resultText('sim', { ok: true, output: 'FAIL: count = 3' })), 'a simulation result for the assistant');
const rt = C.resultText('job', null, { state: 'done', to: '', seconds: 190, period: 20, metrics: { design__instance__count__stdcell: 63, design__die__bbox: '0 0 42.23 52.95', timing__setup__ws: 11.9, magic__drc_error__count: 0, design__lvs_error__count: 2 }, cells: { dfrtp_2: 8 } });
ok(/BUILD FINISHED in 190 s/.test(rt) && /cells 63/.test(rt) && /die 42 x 53 um/.test(rt) && /LVS 2/.test(rt) && /layout and netlist/.test(rt) && /dfrtp_2 x8/.test(rt), 'a build result for the assistant: ' + rt.slice(0, 60));
ok(/Direct pins \(pad to block, wide wire\): avdd 2 um wide, 900 um long, 39.6 ohm/.test(C.resultText('job', null, { state: 'done', full: true, seconds: 900, metrics: {}, direct: { avdd: { width_um: 2, length_um: 900, ohm: 39.6 } } })) && !/Direct pins/.test(rt), 'the wires of the direct pins are in the result of a full chip');
ok(/drv_vdd 6 um wide \(no room for 10 um\), 500 um long/.test(C.resultText('job', null, { state: 'done', full: true, seconds: 900, metrics: {}, direct: { drv_vdd: { width_um: 6, wanted_um: 10, length_um: 500, ohm: 7.3 } } })), 'a wire that had to be narrower says so');
ok(/BUILD FAILED \(failed\)/.test(C.resultText('job', null, { state: 'failed', seconds: 9, step: '06-yosys-synthesis', error: 'syntax error', log: 'x' })) && /syntax error/.test(C.resultText('job', null, { state: 'failed', error: 'syntax error' })), 'a failed build for the assistant');
ok(C.transcript([{ role: 'user', text: 'a' }, { role: 'assistant', text: 'b' }, { role: 'tool', text: 'c' }]) === 'USER:\na\n\nASSISTANT:\nb\n\nTOOL RESULT:\nc' && /NEXT: simulate/.test(C.AI_SYSTEM), 'the conversation as text');
// many pins: more supply pads, a larger die
const wide = C.makeChip(C.modules({ 'w.v': 'module wide (input clk, input [31:0] a, output [31:0] y); assign y = a; endmodule' })[0], { pdk: 'ihp-sg13g2', clock: 'clk' });
ok(wide.signals === 65 && wide.supplies === 16 && wide.die[0] > chip.die[0] && [...wide.pads.south, ...wide.pads.east, ...wide.pads.north, ...wide.pads.west].length === 81, 'a wide design: ' + wide.die[0] + ' µm, ' + wide.supplies + ' supply pads');
ok(wide.die[0] - 2 * (PD.edge + PD.corner) >= Math.max(...['south', 'east', 'north', 'west'].map(s => wide.pads[s].length)) * PD.w, 'the pads of the wide design fit');
// an inout port is an analog pin
const mixed = C.makeChip(C.modules({ 'm.v': 'module mixed (input clk, inout vin, inout [1:0] vref, output d); endmodule' })[0], { pdk: 'ihp-sg13g2', clock: 'clk' });
ok(mixed.analog === 3 && /\(\* keep \*\) sg13g2_IOPadAnalog pad_vin \(/.test(mixed.verilog) && /\.padres\(vref_core\[1\]\), \.pad\(vref_PAD\[1\]\)/.test(mixed.verilog) && !/vin_PAD/.test(mixed.sdc), 'analog pads for inout ports');
// what cannot become a chip
ok(/IHP/.test(C.makeChip(cmod, { pdk: 'mypdk' }).errors[0]), 'no pad ring on an unknown process: says where there is one');
{ // the pad rings of the two other open processes
  const am = C.modules({ 'a.v': 'module am (input wire clk, input wire [1:0] d, output wire q, inout wire vin, inout wire avdd // direct: supply\n); assign q = ^d; endmodule' })[0], g = C.makeChip(am, { pdk: 'gf180mcuD', clock: 'clk' }), k = C.makeChip(am, { pdk: 'sky130A', clock: 'clk' }), n = (t, re) => (t.match(re) || []).length;
  ok(!g.errors.length && n(g.verilog, /gf180mcu_fd_io__in_c pad_/g) === 3 && n(g.verilog, /gf180mcu_fd_io__bi_24t pad_q/g) === 1 && /\.OE\(1'b1\), \.IE\(1'b0\)/.test(g.verilog) && /inout wire VDD, inout wire VSS,/.test(g.verilog) && !/IOVDD/.test(g.verilog), 'GlobalFoundries: input and output pads with their control pins tied, one supply');
  ok(/\.ASIG5V\(vin_PAD\)/.test(g.verilog) && /\.vin\(vin_PAD\)/.test(g.verilog) && /\.avdd\(avdd_PAD\)/.test(g.verilog) && /dvdd pad_vdd_0 \(\n`ifdef USE_POWER_PINS\n {8}\.DVDD\(VDD\), \.DVSS\(VSS\), \.VSS\(VSS\)\n`endif/.test(g.verilog), 'its analog pad has no resistor: the net of the pad goes to the block');
  ok(!k.errors.length && n(k.verilog, /gpiov2_pad_wrapped pad_/g) === 4 && /\.DM\(3'b001\)/.test(k.verilog) && /\.DM\(3'b110\)/.test(k.verilog) && /\.HLD_H_N\(hi_pad_clk\)/.test(k.verilog) && /\.P_CORE\(vin_core\), \.P_PAD\(vin_PAD\)/.test(k.verilog) && /\.avdd\(avdd_core\)/.test(k.verilog), 'SkyWater: one cell for both directions, control pins tied in the pad');
  ok(['vdd', 'vss', 'iovdd', 'iovss', 'vdda', 'vssa', 'link'].every(x => k.list.some(p => p.inst === 'pad_' + x + '_0')) && Object.values(k.pads).flat().length === k.list.length, 'SkyWater: all supplies and the cell that joins the rails are in the ring');
  for (const c of [g, k]) ok(c.core[0] > 200 && c.core[2] < c.die[0] && c.core[2] - c.core[0] > 300 && /create_clock \[get_pins \{pad_clk\/(Y|IN)\}\]/.test(c.sdc), 'room for the core, clock from the right pin: ' + c.die[0] + ' ' + c.core);
}
ok(/parameter/.test(C.makeChip(C.modules({ 'p.v': 'module p #(parameter W = 4) (input [W-1:0] a, output y); endmodule' })[0], { pdk: 'ihp-sg13g2' }).errors[0]), 'a width with a parameter');
ok(/Rename/.test(C.makeChip(C.modules({ 'c.v': 'module chip_top (input a, output y); endmodule' })[0], { pdk: 'ihp-sg13g2' }).errors[0]), 'a design called chip_top');
ok(/no ports/.test(C.makeChip(C.modules({ 'c.v': 'module e; endmodule' })[0], { pdk: 'ihp-sg13g2' }).errors[0]), 'no ports');
ok(!C.makeChip(C.modules({ 'c.v': 'module comb (input a, output y); assign y = a; endmodule' })[0], { pdk: 'ihp-sg13g2' }).clockPort, 'a chip without a clock');
// own blocks
const mb = C.macros([{ name: 'my_adc', gds: 'adc\\my_adc.gds', lef: './my_adc.lef', inst: 'u_adc', x: 400, y: 420.5 }, { name: 'my_adc', gds: 'x', lef: 'y', inst: 'u_adc2', x: 0, y: 0, rot: 'E' }, {}], true);
eq(mb, { macros: { my_adc: { gds: ['/user/adc/my_adc.gds'], lef: ['/user/my_adc.lef'], instances: { 'i_core.u_adc': { location: [400, 420.5], orientation: 'N' }, 'i_core.u_adc2': { location: [0, 0], orientation: 'E' } } } }, errors: [] }, 'own blocks become MACROS');
eq(Object.keys(C.macros([{ name: 'ram', gds: 'pdk_dir::libs.ref/x.gds', lef: '/user/r.lef', inst: 'u_ram' }], false).macros.ram.instances), ['u_ram'], 'in a core block the instance is not inside i_core');
ok(C.macros([{ name: 'bad name', gds: 'a', lef: 'b', inst: 'u' }]).errors.length === 1 && C.macros([{ name: 'a', gds: 'a', inst: 'u' }]).errors.length === 1 && C.macros([{ name: 'a', gds: 'a', lef: 'b', inst: '' }]).errors.length === 1, 'incomplete blocks are named');
// rule flags inside the foundry's own pad cell are told apart from the design's
{ const m = { klayout__drc_error__count: 12, design__lvs_error__count: 0, design__instance__count: 49 };
  const s1 = C.summary(m, { drc_cells: { sg13g2_Clamp_P20N0D: 12 } }), s2 = C.summary(m, { drc_cells: { sg13g2_Clamp_P20N0D: 10, chip_top: 2 } }), s3 = C.summary(m, {});
  ok(s1.clean && s1.foundryDrc && /foundry's own pad cell \(sg13g2_Clamp_P20N0D\)/.test(s1.notes[0]) && !s2.clean && !s2.foundryDrc && /12 layout rule errors \(KLayout\)/.test(s2.problems[0]) && !s3.clean, 'flags only inside the foundry pad cell are a note; flags in the design stay a problem');
  ok(C.blockDie([]) === 0 && C.blockDie([{ bw: 553.02, bh: 464.88, x: 405, y: 405 }]) === 1530 && C.blockDie([{ name: 'x' }]) === 0, 'the die grows for an analog block: ' + C.blockDie([{ bw: 553.02, bh: 464.88, x: 405, y: 405 }])); }
// the block diagram of a top module
{ const f = C.SAMPLES.ecg_uart.files, bm = C.blockModel(f, 'ecg_uart'), svg = C.blockSvg(f, 'ecg_uart', { ink: '#111' });
  ok(bm.blocks.map(b => b.inst).join() === 'u_ecg_amp,u_ramp_adc,u_ctrl,u_tx' && bm.blocks[0].analog && bm.blocks[1].analog && !bm.blocks[2].analog && bm.nets.cmp.length === 2 && bm.ports.tx === 'output', 'the blocks of the ECG to UART chip: two analog, two logic');
  ok(bm.blocks[0].right.some(p => p.port === 'out' && p.net === 'aout') && bm.blocks[0].left.some(p => p.port === 'vdd'), 'the amplifier output faces the converter; supplies stay on the left');
  ok(/^<svg /.test(svg) && />ecg_amp<\/text>/.test(svg) && />uart_tx<\/text>/.test(svg) && /class="pin"[^>]*>tx<\/text>/.test(svg) && /class="pin"[^>]*>aout<\/text>/.test(svg) && />ramp_rst<\/text>/.test(svg) && !/NaN|undefined/.test(svg), 'the block diagram as SVG');
  ok(C.blockSvg(C.SAMPLES.counter.files, 'counter') === '' && C.blockModel(f, 'nothere') === null, 'a top module without blocks has no diagram'); }
{ // the checks on the finished gates, the exports and the tour
  const s = C.SAMPLES.counter, cfg = { files: s.files, top: 'counter', clock: 'clk', period: 20 }, mod = C.modules(C.designOnly(s.files)).find(m => m.name === 'counter');
  const w = C.gateWrapper(mod, true); ok(/^module counter \(input wire clk, .*output wire \[7:0\] count/.test(w) && /cp_dut u \(\.clk_PAD\(clk\), .*\.count_PAD\(count\)/.test(w), 'the frame around the gates of a full chip');
  ok(/\.clk\(clk\)/.test(C.gateWrapper(mod, false)), 'and of a core block');
  const g = C.gateSim(cfg, { id: 'j1', top: 'counter', core: 'counter', state: 'done', files: ['netlist'] }); ok(g.gates && g.gates.id === 'j1' && Object.keys(g.files).join() === 'counter_tb.v' && g.top === 'counter_tb', 'gate simulation sends the testbench, not the design');
  ok(/Build the design first/.test(C.gateSim(cfg, null).error) && /not of "counter"/.test(C.gateSim(cfg, { id: 'j', top: 'other', state: 'done', files: ['netlist'] }).error) && /testbench/.test(C.gateSim({ files: C.designOnly(s.files), top: 'counter' }, null).error), 'and says what is missing');
  ok(/^✓ Proven in 2 s: .*all 9 compared/.test(C.equivText({ proven: true, seconds: 2, points: 9, pads: 12, scan_off: ['scan_enable_0'] })) && /scan chain is switched off/.test(C.equivText({ proven: true, seconds: 2, points: 9, scan_off: ['x'] })) && /^✗ Not proven: q\[1\]/.test(C.equivText({ proven: false, unproven: ['q[1]'], points: 3, seconds: 1 })) && /did not finish/.test(C.equivText({ error: 'x' })), 'the proof in words');
  ok(/VDD worst 42\.0 mV.*3\.5 % of the supply: acceptable/.test(C.dropText({ power_w: 0.001, nets: [{ net: 'VDD', worst_mv: 42, average_mv: 10, percent: 3.5 }] })) && /too much/.test(C.dropText({ nets: [{ net: 'VDD', worst_mv: 90, average_mv: 10, percent: 7 }] })), 'the voltage drop in words');
  ok(/DRC clean/.test(C.gdsCheckText({ ran: true, clean: true, top: 't', width: 1, height: 2, seconds: 3, rules: [], not_checked: ['LVS'] })) && /2 rule violations: M1\.1 × 2/.test(C.gdsCheckText({ ran: true, clean: false, count: 2, top: 't', rules: [{ rule: 'M1.1', count: 2, text: '' }], not_checked: [] })), 'the rule check of an outside layout in words');
  const t = C.tinyTapeout(cfg, { author: 'A' }); ok(t.top === 'tt_um_counter' && /counter core \(\.clk\(clk\), \.rst_n\(rst_n\), \.en\(ui_in\[0\]\)/.test(t.files['src/project.v']) && /assign uio_oe = 8'b10000000;/.test(t.files['src/project.v']) && /top_module:  "tt_um_counter"/.test(t.files['info.yaml']) && /uo\[7\]: "count\[7\]"/.test(t.files['info.yaml']) && t.files['test/counter_tb.v'], 'Tiny Tapeout: frame, pins and project file');
  ok(t.pins.ui[0] === 'en' && t.pins.uio[7] === 'tc' && t.oe[7] === 1 && !/undefined|NaN/.test(Object.values(t.files).join('')), 'Tiny Tapeout: the ninth output takes a pin that can be either');
  const hi = C.tinyTapeout({ files: { 'a.v': 'module a (input clk, input reset, input [9:0] d, output q); endmodule' }, top: 'a', clock: 'clk' }); ok(/\.reset\(~rst_n\)/.test(hi.files['src/project.v']) && /\.d\(\{uio_in\[1\], uio_in\[0\], ui_in\[7\]/.test(hi.files['src/project.v']) && hi.oe.join('') === '00000000', 'Tiny Tapeout: a reset that is active high, inputs beyond eight');
  ok(/analog pins/.test(C.tinyTapeout({ files: C.SAMPLES.ecg_uart.files, top: C.SAMPLES.ecg_uart.name, clock: 'clk' }).error) && /24 signal pins/.test(C.tinyTapeout({ files: { 'a.v': 'module a (input [20:0] d, output [9:0] q); endmodule' }, top: 'a' }).error), 'Tiny Tapeout: what does not fit is refused');
  ok(C.TOUR.length >= 20 && C.TOUR.every(x => x.sel && x.title && x.text && x.text.length < 330) && new Set(C.TOUR.map(x => x.title)).size === C.TOUR.length && C.TOUR.some(x => x.mode === 'analog'), 'the tour: ' + C.TOUR.length + ' stops with a title and a short text'); }
{ // more clocks, the power report and the clock check in words
  const mod = C.modules({ 'a.v': 'module a (input clk, input clk_b, input [1:0] d, output q); endmodule' })[0];
  let m = C.moreClocks('clk_b 50, clk_c=2MHz; x', mod, 'clk'); ok(m.clocks.length === 1 && m.clocks[0].port === 'clk_b' && m.clocks[0].period === 50 && m.errors.length === 2 && /clk_c is not a one-bit input/.test(m.errors.join(' ')) && /"x" is not a clock/.test(m.errors.join(' ')), 'more clocks: read, and what is wrong is said');
  m = C.moreClocks('a 100khz, b:25, clk 5, a 3', null, 'clk'); ok(m.clocks.map(c => c.port + ' ' + c.period).join() === 'a 10000,b 25' && m.errors.length === 2 && C.moreClocks('', mod, 'clk').clocks.length === 0, 'kHz and MHz become a period; a clock named twice is refused');
  const chip = C.makeChip(C.modules(C.SAMPLES.counter.files).find(x => x.name === C.SAMPLES.counter.name), { pdk: 'ihp-sg13g2', clock: 'clk' }); ok(chip.toCore && chip.clockNet === 'pad_clk/' + chip.toCore, 'a chip names the pin behind a pad, for the clocks that start there');
  const r = { total: { total: 1.787e-4, switching: 2.29e-5, internal: 1.55e-4, leakage: 4e-7 }, kinds: [{ name: 'Sequential', total: 9e-5 }, { name: 'Pad', total: 0 }], blocks: [{ name: 'Clock tree', cells: 20, total: 1.12e-4, switching: 1e-5, internal: 1e-4, leakage: 1e-9, percent: 62.5 }, { name: 'u_busy', cells: 187, total: 2.26e-5, switching: 1e-5, internal: 1e-5, leakage: 1e-9, percent: 12.6 }],
    top: [{ name: 'clkbuf_0_clk', cell: 'sg13g2_buf_16', total: 1.9e-5 }], activity: 'vcd', signals: { vcd: 1142 }, corner: 'nom_typ', notes: ['with the cell delays of the layout'], kept: true };
  ok(/179 µW/.test(C.powerText(r)) && /Most goes to Clock tree: 62.5 %/.test(C.powerText(r)), 'the power in one sentence: ' + C.powerText(r));
  let h = C.powerHtml(r, C.esc || (s => s)); ok(/u_busy/.test(h) && /1142 signals/.test(h) && /clkbuf_0_clk \(buf_16\)/.test(h) && !/Keep the Verilog blocks apart/.test(h) && /sequential 90\.0 µW/.test(h) && !/pad 0/.test(h) && !/undefined|NaN/.test(h), 'the power table per block');
  ok(/Keep the Verilog blocks apart/.test(C.powerHtml({ ...r, kept: false })), 'a build without kept blocks says how to get them');
  const d = { flops: 46, problems: 2, warnings: 1, safe: 1, clocks: [{ name: 'clk', flops: 29, kind: 'input', family: 'clk', gated: 0 }, { name: 'clkb', flops: 16, kind: 'input', family: 'clkb', gated: 3 }, { name: 'div', flops: 1, kind: 'made by a flip-flop (divided clock)', family: 'clk', gated: 0 }],
    crossings: [{ from: 'clkb', to: 'clk', signal: 'b', bits: 3, status: 'logic', into: ['bad', 'mix'], text: 'gates lie between the two clocks' }, { from: 'clkb', to: 'clk', signal: 'b', bits: 1, status: 'ok', into: ['s1'], text: 'two flip-flops in a row' }] };
  ok(/2 clocks that are not related, 46 flip-flops\. 2 crossings are not safe/.test(C.cdcText(d)) && /One clock \(clk\)/.test(C.cdcText({ flops: 3, clocks: [d.clocks[0]], crossings: [], problems: 0, warnings: 0, safe: 0 })) && /no flip-flops/.test(C.cdcText({ clocks: [], crossings: [] })) && /All 2 crossings go through/.test(C.cdcText({ ...d, problems: 0, warnings: 0, safe: 2 })), 'the clock check in one sentence');
  h = C.cdcHtml(d); ok(/made from clk/.test(h) && /hand-made clock gate/.test(h) && /b \(3 bits\)/.test(h) && /clkb → clk/.test(h) && /bad, mix/.test(h) && !/undefined|NaN/.test(h), 'the clock check as a table');
}
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
