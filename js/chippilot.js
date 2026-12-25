'use strict';
// ChipPilot (experimental): write Verilog, get a GDS layout. The build runs on this PC in the CircuitPilot app
// (chiptools.py: the free LibreLane flow in Docker, SkyWater 130 nm by default); this file is the editor, the
// progress view and the results. The Verilog and the settings are kept with the open design.
const ChipPilot = (() => {
  const SAMPLES = {
    counter: { name: 'counter', files: { 'counter.v': `// 8-bit counter with enable and a terminal-count flag
module counter (
    input  wire       clk,
    input  wire       rst_n,
    input  wire       en,
    output reg  [7:0] count,
    output wire       tc
);
    assign tc = (count == 8'hFF);
    always @(posedge clk or negedge rst_n) begin
        if (!rst_n)  count <= 8'd0;
        else if (en) count <= count + 8'd1;
    end
endmodule
`, 'counter_tb.v': `// Testbench (simulation only, not built into the chip): counts 10 clock cycles and checks the result
\`timescale 1ns/1ps
module counter_tb;
    reg        clk = 0, rst_n = 0, en = 0;
    wire [7:0] count;
    wire       tc;
    counter dut (.clk(clk), .rst_n(rst_n), .en(en), .count(count), .tc(tc));
    always #10 clk = ~clk;                 // 50 MHz
    initial begin
        $dumpfile("waves.vcd"); $dumpvars(0, counter_tb);
        #45 rst_n = 1;
        @(negedge clk) en = 1;
        repeat (10) @(negedge clk);
        en = 0;
        if (count === 8'd10) $display("PASS: count = %0d after 10 cycles", count);
        else                 $display("FAIL: count = %0d, expected 10", count);
        repeat (3) @(negedge clk);
        if (count !== 8'd10) $display("FAIL: the counter moved with en = 0");
        $finish;
    end
endmodule
` } },
    pwm: { name: 'pwm', files: { 'pwm.v': `// 8-bit PWM: out is high for duty/256 of each period
module pwm (
    input  wire       clk,
    input  wire       rst_n,
    input  wire [7:0] duty,
    output reg        out
);
    reg [7:0] phase;
    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            phase <= 8'd0;
            out   <= 1'b0;
        end else begin
            phase <= phase + 8'd1;
            out   <= (phase < duty);
        end
    end
endmodule
` } },
    uart: { name: 'uart_tx', files: { 'uart_tx.v': `// UART transmitter, 8N1. DIV = clock cycles per bit (50 MHz / 115200 = 434)
module uart_tx #(parameter DIV = 434) (
    input  wire       clk,
    input  wire       rst_n,
    input  wire [7:0] data,
    input  wire       start,
    output reg        tx,
    output wire       busy
);
    reg [9:0]  shift;
    reg [3:0]  bits;
    reg [15:0] div;
    assign busy = (bits != 4'd0);
    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            tx <= 1'b1; bits <= 4'd0; div <= 16'd0; shift <= 10'h3FF;
        end else if (!busy) begin
            tx <= 1'b1;
            if (start) begin
                shift <= {1'b1, data, 1'b0};
                bits  <= 4'd10;
                div   <= 16'd0;
            end
        end else if (div == DIV - 1) begin
            div   <= 16'd0;
            tx    <= shift[0];
            shift <= {1'b1, shift[9:1]};
            bits  <= bits - 4'd1;
        end else begin
            div <= div + 16'd1;
        end
    end
endmodule
` } },
    alu: { name: 'alu', files: { 'alu.v': `// 8-bit ALU with a registered result (two source files: alu.v uses adder.v)
module alu (
    input  wire       clk,
    input  wire [7:0] a,
    input  wire [7:0] b,
    input  wire [1:0] op,      // 0 add, 1 sub, 2 and, 3 xor
    output reg  [7:0] y,
    output reg        carry
);
    wire [7:0] sum;
    wire       co;
    adder u_add (.a(a), .b(op[0] ? ~b : b), .cin(op[0]), .sum(sum), .cout(co));
    always @(posedge clk) begin
        case (op)
            2'd0, 2'd1: begin y <= sum;   carry <= co;   end
            2'd2:       begin y <= a & b; carry <= 1'b0; end
            default:    begin y <= a ^ b; carry <= 1'b0; end
        endcase
    end
endmodule
`, 'adder.v': `module adder (
    input  wire [7:0] a,
    input  wire [7:0] b,
    input  wire       cin,
    output wire [7:0] sum,
    output wire       cout
);
    assign {cout, sum} = a + b + cin;
endmodule
` } },
    ecg_uart: { name: 'ecg_uart', label: 'ECG to UART (with two analog blocks)', period: 1000, kind: 'chip', pdk: 'ihp-sg13g2', files: { 'ecg_uart.v': `// ECG to UART: the ECG amplifier and the ramp ADC are analog blocks; this logic measures the ramp time
// (8 bits, 500 samples a second with a 1 MHz clock) and sends every sample as one byte at 9600 baud.
module ecg_uart (
    input  wire clk,        // 1 MHz
    input  wire rst_n,
    output wire tx,         // UART, 9600 baud, 8N1
    inout  wire inp,        // electrode +
    inout  wire inn,        // electrode -
    inout  wire vref,       // 0.45 V reference of the amplifier
    inout  wire ib_amp,     // amplifier bias current (0.5 uA to ground)
    inout  wire ib_adc,     // ADC bias current (1 uA to ground)
    inout  wire avdd,       // analog supply, 1.2 V
    inout  wire avss,       // analog ground
    inout  wire aout        // amplified ECG (to watch it)
);
    wire       cmp, ramp_rst, valid;
    wire [7:0] code;

    ecg_amp  u_ecg_amp  (.inp(inp), .inn(inn), .out(aout), .vdd(avdd), .vss(avss), .vref(vref), .ibias(ib_amp));
    ramp_adc u_ramp_adc (.vin(aout), .rst(ramp_rst), .cmp(cmp), .vdd(avdd), .vss(avss), .ibias(ib_adc));

    adc_ctrl u_ctrl (.clk(clk), .rst_n(rst_n), .cmp(cmp), .ramp_rst(ramp_rst), .code(code), .valid(valid));
    uart_tx  u_tx   (.clk(clk), .rst_n(rst_n), .start(valid), .data(code), .tx(tx));
endmodule

// one conversion every 2000 clocks: empty the ramp capacitor, then count until the comparator trips
module adc_ctrl (
    input  wire       clk,
    input  wire       rst_n,
    input  wire       cmp,
    output reg        ramp_rst,
    output reg  [7:0] code,
    output reg        valid
);
    reg [10:0] t;
    reg        c1, c2, done;
    wire [10:0] n = t - 11'd18;
    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            t <= 11'd0; ramp_rst <= 1'b1; code <= 8'd0; valid <= 1'b0; c1 <= 1'b0; c2 <= 1'b0; done <= 1'b0;
        end else begin
            c1 <= cmp; c2 <= c1;                       // the comparator is not in step with the clock
            valid <= 1'b0;
            t <= (t == 11'd1999) ? 11'd0 : t + 11'd1;
            if (t < 11'd16) begin
                ramp_rst <= 1'b1; done <= 1'b0;
            end else begin
                ramp_rst <= 1'b0;
                if (!done && t >= 11'd18) begin
                    if (c2 || t == 11'd273) begin        // tripped, or the input is above the range
                        code <= c2 ? n[7:0] : 8'hFF; done <= 1'b1; valid <= 1'b1;
                    end
                end
            end
        end
    end
endmodule

// UART transmitter: 1 start bit, 8 data bits (low bit first), 1 stop bit; 104 clocks a bit
module uart_tx (
    input  wire       clk,
    input  wire       rst_n,
    input  wire       start,
    input  wire [7:0] data,
    output reg        tx
);
    reg [9:0] sh;
    reg [6:0] div;
    reg [3:0] bitn;
    reg       run;
    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            tx <= 1'b1; sh <= 10'h3FF; div <= 7'd0; bitn <= 4'd0; run <= 1'b0;
        end else if (!run) begin
            tx <= 1'b1;
            if (start) begin sh <= {1'b1, data, 1'b0}; div <= 7'd0; bitn <= 4'd0; run <= 1'b1; end
        end else begin
            tx <= sh[0];
            if (div == 7'd103) begin
                div <= 7'd0; sh <= {1'b1, sh[9:1]};
                if (bitn == 4'd9) run <= 1'b0; else bitn <= bitn + 4'd1;
            end else div <= div + 7'd1;
        end
    end
endmodule
`, 'ecg_uart_tb.v': `\`timescale 1ns/1ps
// Testbench: simple models stand in for the two analog blocks (the ramp ADC trips after a time set by the
// "voltage" v_mv), then the bytes on tx are read back like a UART receiver would and compared.
module ecg_amp (inout wire inp, inout wire inn, inout wire out, inout wire vdd, inout wire vss, inout wire vref, inout wire ibias);
endmodule

module ramp_adc (inout wire vin, input wire rst, output reg cmp, inout wire vdd, inout wire vss, inout wire ibias);
    integer v_mv = 400;                          // the input voltage, set by the testbench
    // the simulated block: 247 counts per volt, 1 count = 1 us
    always @(negedge rst) begin cmp = 1'b0; #(v_mv * 247) cmp = 1'b1; end
    always @(posedge rst) cmp = 1'b0;
    initial cmp = 1'b0;
endmodule

module ecg_uart_tb;
    reg clk = 0, rst_n = 0;
    wire tx, inp, inn, vref, ib_amp, ib_adc, avdd, avss, aout;
    ecg_uart dut (.clk(clk), .rst_n(rst_n), .tx(tx), .inp(inp), .inn(inn), .vref(vref), .ib_amp(ib_amp), .ib_adc(ib_adc), .avdd(avdd), .avss(avss), .aout(aout));
    always #500 clk = ~clk;                      // 1 MHz

    reg [7:0] got; integer i, fails = 0, n = 0;
    task read_byte; begin
        @(negedge tx); #(52000);                 // middle of the start bit
        for (i = 0; i < 8; i = i + 1) begin #(104000) got[i] = tx; end
        #(104000);
        if (tx !== 1'b1) begin $display("FAIL: no stop bit"); fails = fails + 1; end
    end endtask
    task check(input integer mv, input integer want); begin
        dut.u_ramp_adc.v_mv = mv;
        read_byte;                               // the conversion that was running: skip it
        read_byte;
        n = n + 1;
        if (got >= want - 2 && got <= want + 2) $display("PASS: %0d mV -> code %0d (expected about %0d)", mv, got, want);
        else begin $display("FAIL: %0d mV -> code %0d, expected about %0d", mv, got, want); fails = fails + 1; end
    end endtask

    initial begin
        $dumpfile("waves.vcd"); $dumpvars(0, ecg_uart_tb);
        #3000 rst_n = 1;
        check(200, 49);
        check(400, 99);
        check(600, 148);
        check(1100, 255);                        // above the range: the largest code
        if (fails == 0) $display("PASS: %0d samples sent over UART at 9600 baud", n);
        else $display("FAIL: %0d of %0d samples wrong", fails, n);
        $finish;
    end
endmodule
`, 'ecg_amp_block.v': `// ecg_amp: analog block. Make it in Analog mode (ECG amplifier, sized), then "Use in the digital design".
(* blackbox *)
module ecg_amp (inout wire inp, inout wire inn, inout wire out, inout wire vdd, inout wire vss, inout wire vref, inout wire ibias);
endmodule
`, 'ramp_adc_block.v': `// ramp_adc: analog block. Make it in Analog mode (Ramp ADC front end), then "Use in the digital design".
(* blackbox *)
module ramp_adc (inout wire vin, input wire rst, output wire cmp, inout wire vdd, inout wire vss, inout wire ibias);
endmodule
` } },
  };
  const PDK_NAMES = { sky130A: 'SkyWater 130 nm (sky130A)', gf180mcuD: 'GlobalFoundries 180 nm (gf180mcuD)', 'ihp-sg13g2': 'IHP 130 nm BiCMOS (sg13g2)' };

  // a testbench file is simulated but never built: counter_tb.v, tb_counter.v, counter_test.v
  const isTb = name => /(^tb_|_tb\.|^test_|_test\.|^testbench)/i.test(String(name));
  const designOnly = files => Object.fromEntries(Object.entries(files || {}).filter(([n]) => !isTb(n)));
  // the testbench to run: the one of the top module (counter_tb.v) when there are several
  const benchOf = (files, top) => { const all = Object.keys(files || {}).filter(isTb), tb = all.find(n => top && new RegExp('^(tb_|test_)?' + String(top).replace(/\$/g, '\\$') + '(_tb|_test)?\\.', 'i').test(n)) || all[0]; if (!tb) return null;
    // its module: the one named like the file, else one named ..._tb, else the first (the file may also hold simulation models of cells)
    const names = [...strip(files[tb]).matchAll(/\bmodule\s+([A-Za-z_][\w$]*)/g)].map(m => m[1]), stem = tb.replace(/\.\w+$/, '');
    const pick = names.find(n => n === stem) || names.find(n => /(_tb|_test)$|^(tb_|test_|testbench)/i.test(n)) || names[0];
    return pick ? { file: tb, top: pick } : null; };
  // a first testbench for a module: clock, reset, a waveform file and a place for the checks
  function makeBench(mod, clock, period) {
    const ps = mod.ports, ins = ps.filter(p => p.dir === 'input'), outs = ps.filter(p => p.dir !== 'input'), half = Math.max(1, Math.round((+period || 20) / 2));
    const rst = ins.find(p => p.name !== clock && /^(n?rst|n?reset|rst_?n|reset_?n|resetn|arst_?n?)$/i.test(p.name)), low = rst && /n$|^n/i.test(rst.name);
    const decl = p => `${p.width ? p.width + ' ' : ''}${p.name}`;
    return `// Testbench (simulation only, not built into the chip)
\`timescale 1ns/1ps
module ${mod.name}_tb;
${ins.map(p => `    reg  ${decl(p)} = ${rst && p === rst ? (low ? 0 : 1) : 0};`).join('\n')}
${outs.map(p => `    wire ${decl(p)};`).join('\n')}
    ${mod.name} dut (${ps.map(p => `.${p.name}(${p.name})`).join(', ')});
${clock ? `    always #${half} ${clock} = ~${clock};\n` : ''}    initial begin
        $dumpfile("waves.vcd"); $dumpvars(0, ${mod.name}_tb);
${rst ? `        #${half * 4 + 5} ${rst.name} = ${low ? 1 : 0};\n` : ''}        // drive the inputs here, then check the outputs, for example:
        //   ${ins.filter(p => p.name !== clock && p !== rst).map(p => p.name)[0] || 'x'} = 1;
        //   if (${(outs[0] || { name: 'y' }).name} !== 1) $display("FAIL: ...");
        ${clock ? `repeat (40) @(posedge ${clock});` : '#400;'}
        $display("done at %0t ns", $time);
        $finish;
    end
endmodule
`;
  }

  // The tour of ChipPilot (shown by Welcome.tour): what to point at, and what it does. mode: which side must be open.
  const TOUR = [
    { sel: ['#cpMainD .cp-choose [data-cppick]', '#cpSideD .cp-proc'], title: '1. Choose the process', text: 'SkyWater 130 nm, GlobalFoundries 180 nm, IHP 130 nm, or a process of your own. The library, the simulation, the layout, the pads and the seal ring all follow this choice. Change moves a circuit to another process.' },
    { sel: '#cpSideD .seg', title: 'Two sides of one chip', text: 'Digital: Verilog to a layout. Analog: transistor circuits, simulated and laid out. An analog block made here becomes a part of the logic with one click.' },
    { sel: '#cpAsk', title: 'Ask the assistant', text: 'Describe the chip in plain words. The assistant writes the Verilog and a testbench, simulates, fixes what fails and builds. It asks before a full chip build.' },
    { sel: '#cpSample', title: 'Start from the library', text: 'Ready blocks to start from or to add: counters, UART, SPI, FIFO, filters, a RISC-V processor, and complete example chips.' },
    { sel: '#cpCode', title: 'Your Verilog', text: 'Several files with a top module and a clock. The block diagram shows the analog blocks, the logic and the pads of the chip.' },
    { sel: '#cpSim', title: 'Simulate', text: 'Run testbench runs your testbench and shows the waveforms. Run on the gates repeats it on the finished gates of the last build, with the cell delays of the layout where the simulator can use them.' },
    { sel: '#cpKind', title: 'Core block or full chip', text: 'A core block is the logic alone. A full chip adds the pad ring, bond pads, power ring, metal fill and seal ring. Own blocks (analog or memory) are placed here too.' },
    { sel: '#cpBuild', title: 'Build the layout', text: 'Check only finds Verilog errors in under a minute. Build GDS runs synthesis, placement, routing and the checks: DRC, LVS, antenna, density and timing. A scan chain for production test can be added to a core block.' },
    { sel: ['#cpEquiv', '#cpDrop', '#cpRun', '#cpOut'], title: 'After a build', text: 'Figures and check results, the layout viewer, a proof that the gates do the same as your Verilog, the voltage drop map of the supply grid, and All files (.zip): GDS, LEF, DEF, netlists, timing files and reports.' },
    { sel: '#cpCad', open: '#cpCad', title: 'Other tools', text: 'Ready scripts for Cadence Genus and Innovus, or Synopsys Design Compiler and IC Compiler II, also for your own PDK. And a Tiny Tapeout project: a low-cost place on a shared chip.' },
    { sel: '#cpGds', title: 'Layouts from elsewhere', text: 'Open any GDS file, for example the result of Innovus, look at it layer by layer and check it with the layout rules of the chosen process.' },
    { sel: '#cpBoard', title: 'From the chip to a board', text: 'Puts the finished chip into the schematic as a packaged part with the parts it needs, and writes its datasheet with every schematic.' },
    { sel: '#cpTape', title: 'Towards tape-out', text: 'The bonding diagram, the tape-out list of what is checked and what a person must confirm, and a test plan with a test sketch for the first chips.' },
    { sel: '#cpLink', title: 'From your phone', text: 'Pair a phone with this PC: design on the phone, while simulation and building run here.' },
    { sel: '#caSample', mode: 'analog', title: 'Analog: over 50 starting points', text: 'Op-amps, comparators, references, regulators, oscillators, ADCs and DACs, filters and radio blocks. Each comes with its tests and targets, and moves to the process you chose.' },
    { sel: '#caAsk', mode: 'analog', title: 'The analog assistant', text: 'Give a specification, for example noise below 1.5 µV at 10 µA. It simulates and changes sizes until the targets pass, then goes on to corners and layout.' },
    { sel: ['#caRun', '#caTune'], mode: 'analog', title: 'Tests, targets, Auto-size', text: 'Run the tests simulates with the foundry models. Every measure can have a target. Auto-size searches the transistor sizes until all targets pass.' },
    { sel: ['#caCorners', '#caMc'], mode: 'analog', title: 'Will every chip work?', text: 'Corners runs all process corners, cold and hot, low and high supply. Monte Carlo builds 50 chips with random variation and gives the yield.' },
    { sel: '#caFloorCard', mode: 'analog', title: 'Floor plan', text: 'Every device at its real size. Drag devices between rows, see which ones must match, interleave them, or let Auto floor plan do it.' },
    { sel: '#caLayCard', mode: 'analog', title: 'Layout', text: 'Make the layout draws, places and wires every device, then runs DRC and LVS. Simulate with the wiring repeats the tests with the wires of the layout, on all three open processes. Use in the digital design hands the block to the chip.' },
    { sel: ['#caSpec', '#caReport'], mode: 'analog', title: 'Specification table', text: 'One page to print: every target against simulation, layout wiring, corners and Monte Carlo, with pass, fail or still open.' },
    { sel: '#caVirtCard', mode: 'analog', title: 'Cadence and Calibre', text: 'Export for Virtuoso with the devices of your own PDK: layout, netlist, scripts for schematic and floor plan, a Spectre netlist and Calibre run files.' },
  ];

  // Tiny Tapeout: the design inside their fixed frame (8 inputs, 8 outputs, 8 pins that can be either, clock, reset), with the
  // project files their template asks for. -> { files: { path: text }, top, pins, notes } or { error }
  function tinyTapeout(cfg, o = {}) {
    const src = designOnly(cfg.files), mod = modules(src).find(m => m.name === cfg.top); if (!mod) return { error: 'Choose the top module first.' };
    const bits = p => { const m = /\[\s*(\d+)\s*:\s*(\d+)\s*\]/.exec(p.width || ''); if (p.width && !m) return null; const hi = m ? Math.max(+m[1], +m[2]) : 0, lo = m ? Math.min(+m[1], +m[2]) : 0; return Array.from({ length: hi - lo + 1 }, (_, i) => ({ port: p.name, bit: m ? lo + i : null })); };
    if (mod.ports.some(p => !bits(p))) return { error: 'A port width uses a parameter: write the numbers.' };
    if (mod.ports.some(p => p.dir === 'inout')) return { error: 'This design has analog pins (inout). Tiny Tapeout takes those only in its analog template, which this export does not make.' };
    if (/^tt_um_/.test(mod.name)) return { error: 'The top module is already a Tiny Tapeout frame.' };
    const ins = mod.ports.filter(p => p.dir === 'input'), rst = ins.find(p => p.name !== cfg.clock && !p.width && /^(n?rst|n?reset|rst_?n|reset_?n|resetn|arst_?n?)$/i.test(p.name)), low = rst && /n$|^n/i.test(rst.name);
    const inB = ins.filter(p => p.name !== cfg.clock && p !== rst).flatMap(bits), outB = mod.ports.filter(p => p.dir === 'output').flatMap(bits);
    const moreIn = Math.max(0, inB.length - 8), moreOut = Math.max(0, outB.length - 8); if (moreIn + moreOut > 8) return { error: `Tiny Tapeout has 24 signal pins (8 in, 8 out, 8 either). This design needs ${inB.length} inputs and ${outB.length} outputs.` };
    const name = 'tt_um_' + String(o.name || mod.name).toLowerCase().replace(/[^a-z0-9_]/g, '_'), sig = b => b.port + (b.bit == null ? '' : `[${b.bit}]`), at = {}, pin = { ui: Array(8).fill(''), uo: Array(8).fill(''), uio: Array(8).fill('') }, oe = Array(8).fill(0);
    inB.forEach((b, i) => { const k = i < 8 ? ['ui_in', i, 'ui'] : ['uio_in', i - 8, 'uio']; at[sig(b)] = `${k[0]}[${k[1]}]`; pin[k[2]][k[1]] = sig(b); });
    outB.forEach((b, i) => { if (i < 8) { at[sig(b)] = `uo_out[${i}]`; pin.uo[i] = sig(b); } else { const k = 7 - (i - 8); at[sig(b)] = `uio_out[${k}]`; pin.uio[k] = sig(b); oe[k] = 1; } });
    const conn = p => { if (p.name === cfg.clock) return 'clk'; if (p === rst) return low ? 'rst_n' : '~rst_n'; const b = bits(p); return b.length === 1 ? (p.dir === 'input' ? at[sig(b[0])] : 'w_' + p.name) : p.dir === 'input' ? '{' + b.slice().reverse().map(x => at[sig(x)]).join(', ') + '}' : 'w_' + p.name; };
    const outs = mod.ports.filter(p => p.dir === 'output'), used = k => Array.from({ length: 8 }, (_, i) => outB.some(b => at[sig(b)] === `${k}[${i}]`));
    const wrapper = `/*
 * ${name}: "${mod.name}" in the Tiny Tapeout frame. Made by ChipPilot (CircuitPilot).
 * SPDX-License-Identifier: Apache-2.0
 */
\`default_nettype none

module ${name} (
    input  wire [7:0] ui_in,    // dedicated inputs
    output wire [7:0] uo_out,   // dedicated outputs
    input  wire [7:0] uio_in,   // pins that can be either: input path
    output wire [7:0] uio_out,  // pins that can be either: output path
    output wire [7:0] uio_oe,   // their direction (1 = output)
    input  wire       ena,      // always 1 while the design has power
    input  wire       clk,      // clock
    input  wire       rst_n     // reset, low to reset
);
${outs.map(p => `    wire ${p.width ? p.width + ' ' : ''}w_${p.name};`).join('\n')}
    ${mod.name} core (${mod.ports.map(p => `.${p.name}(${conn(p)})`).join(', ')});
${outB.map(b => `    assign ${at[sig(b)]} = w_${b.port}${b.bit == null ? '' : `[${b.bit}]`};`).join('\n')}
${used('uo_out').map((u, i) => u ? '' : `    assign uo_out[${i}] = 1'b0;`).filter(Boolean).join('\n')}
${used('uio_out').map((u, i) => u ? '' : `    assign uio_out[${i}] = 1'b0;`).filter(Boolean).join('\n')}
    assign uio_oe = 8'b${oe.slice().reverse().join('')};
    // inputs that this design does not use
    wire _unused = &{ena${cfg.clock ? '' : ', clk'}${rst ? '' : ', rst_n'}, ${[...Array(8).keys()].filter(i => !pin.ui[i]).map(i => `ui_in[${i}]`).concat([...Array(8).keys()].filter(i => !(pin.uio[i] && !oe[i])).map(i => `uio_in[${i}]`)).join(', ') || "1'b0"}, 1'b0};
endmodule
`.replace(/\n{2,}/g, '\n').replace('\`default_nettype none\n', '\`default_nettype none\n\n');
    const q = s => '"' + String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"', hz = cfg.clock ? Math.round(1e9 / (+cfg.period || 20)) : 0, tiles = o.tiles || '1x1', files = {};
    const first = (String(Object.values(src)[0] || '').match(/^\s*\/\/\s*(.+)$/m) || [])[1] || '', title = o.title || mod.name, what = o.description || first || mod.name;
    for (const [n, t] of Object.entries(src)) files['src/' + n.replace(/[^\w.-]/g, '_')] = t; files['src/project.v'] = wrapper;
    for (const [n, t] of Object.entries(cfg.files)) if (!(n in src)) files['test/' + n.replace(/[^\w.-]/g, '_')] = t;
    files['info.yaml'] = `# Tiny Tapeout project information, made by ChipPilot. Check it against the current template before you submit.
project:
  title:        ${q(title)}
  author:       ${q(o.author || '')}
  discord:      ""
  description:  ${q(what)}
  language:     "Verilog"
  clock_hz:     ${hz}
  tiles: ${q(tiles)}
  top_module:  ${q(name)}
  source_files:
${Object.keys(files).filter(n => n.startsWith('src/')).map(n => '    - ' + q(n.slice(4))).join('\n')}

pinout:
${['ui', 'uo', 'uio'].map(k => pin[k].map((s, i) => `  ${k}[${i}]: ${q(s)}`).join('\n')).join('\n')}

yaml_version: 6
`;
    files['docs/info.md'] = `## How it works\n\n${what}\n\nThe design "${mod.name}" sits inside the Tiny Tapeout frame \`${name}\`.${rst ? '' : ' It has no reset input, so the reset pin is not used.'}\n\n## How to test\n\n${cfg.clock ? `Give it a clock of ${hz >= 1e6 ? hz / 1e6 + ' MHz' : hz >= 1e3 ? hz / 1e3 + ' kHz' : hz + ' Hz'} or slower, pulse rst_n low, then ` : ''}drive the inputs and read the outputs:\n\n| Pin | Signal |\n|---|---|\n${['ui', 'uo', 'uio'].flatMap(k => pin[k].map((s, i) => s ? `| ${k}[${i}] | ${s}${k === 'uio' ? (oe[i] ? ' (output)' : ' (input)') : ''} |` : '')).filter(Boolean).join('\n')}\n\n## External hardware\n\nNone.\n`;
    const notes = ['Tiny Tapeout builds the chip itself, on its own process (SkyWater 130 nm on most runs): the process chosen here does not matter for it', 'the frame is theirs: check info.yaml and the pin list against the template of the run you join', `tiles is set to ${tiles}: one tile holds about a thousand gates on SkyWater` + (o.cells ? `; your last build has ${o.cells} cells` : ''), 'the files in test are your own testbench; their template tests with cocotb, which is not made here'];
    files['README.md'] = `# ${title}\n\n${what}\n\nMade with ChipPilot (CircuitPilot) for [Tiny Tapeout](https://tinytapeout.com).\n\n## What to do\n\n1. On GitHub, make a new repository from the Tiny Tapeout Verilog template of the run you want to join.\n2. Copy \`src\`, \`docs\` and \`info.yaml\` from this folder over the ones in it and push.\n3. Their GitHub Actions build the layout and run the checks. Fix what they report, then submit the repository on tinytapeout.com.\n\n## Good to know\n\n${notes.map(x => '- ' + x[0].toUpperCase() + x.slice(1) + '.').join('\n')}\n`;
    return { files, top: name, pins: pin, oe, notes };
  }

  // "clk_b 50, clk_c 100": the clocks of a design beside the first one, each with its period in ns
  function moreClocks(text, mod, first) {
    const out = [], errors = [], ins = mod ? mod.ports.filter(p => p.dir === 'input' && !p.width).map(p => p.name) : null;
    for (const part of String(text || '').split(/[,;\n]+/).map(s => s.trim()).filter(Boolean)) {
      const m = part.match(/^([A-Za-z_]\w*)\s*[=:\s]\s*([\d.]+)\s*(ns|mhz|khz)?$/i);
      if (!m) { errors.push(`"${part}" is not a clock: write the input and its period, for example clk_b 50`); continue; }
      const v = +m[2], unit = (m[3] || 'ns').toLowerCase(), period = unit === 'mhz' ? 1000 / v : unit === 'khz' ? 1e6 / v : v;
      if (!(period > 0)) { errors.push(`The period of ${m[1]} is not a number above 0.`); continue; }
      if (m[1] === first || out.some(c => c.port === m[1])) { errors.push(`${m[1]} is named twice.`); continue; }
      if (ins && !ins.includes(m[1])) { errors.push(`${m[1]} is not a one-bit input of the top module.`); continue; }
      out.push({ port: m[1], period: +period.toPrecision(6) });
    }
    return { clocks: out, errors };
  }
  const W = v => v == null ? '–' : v >= 1e-3 ? (v * 1e3).toPrecision(3) + ' mW' : v >= 1e-6 ? (v * 1e6).toPrecision(3) + ' µW' : (v * 1e9).toPrecision(3) + ' nW';
  // the power of a build from the activity of its testbench: one sentence, and a table per block
  function powerText(r) {
    const t = r.total || {}, top = (r.blocks || [])[0];
    return `Power while the testbench runs: ${W(t.total)} (${W(t.switching)} charging wires, ${W(t.internal)} inside the cells, ${W(t.leakage)} leakage)` + (top && r.blocks.length > 1 ? `. Most goes to ${top.name}: ${top.percent} %.` : '.');
  }
  function powerHtml(r, e = s => s) {
    const max = Math.max(...(r.blocks || []).map(b => b.total), 1e-30), one = !r.kept;
    const row = b => `<tr><td>${e(b.name)}</td><td style="text-align:right">${b.cells}</td><td style="text-align:right">${W(b.total)}</td><td style="text-align:right">${b.percent} %</td><td style="width:35%"><div style="height:9px;border-radius:3px;background:#2563eb;width:${Math.max(1, Math.round(100 * b.total / max))}%"></div></td><td class="small" style="text-align:right">${W(b.switching)}</td><td class="small" style="text-align:right">${W(b.internal)}</td><td class="small" style="text-align:right">${W(b.leakage)}</td></tr>`;
    return `<div class="note">${e(powerText(r))}</div>
      <table class="small" style="width:100%;border-collapse:collapse;margin:6px 0"><tr style="text-align:left"><th>Block</th><th style="text-align:right">Cells</th><th style="text-align:right">Power</th><th style="text-align:right">Share</th><th></th><th style="text-align:right">Wires</th><th style="text-align:right">In cells</th><th style="text-align:right">Leakage</th></tr>${(r.blocks || []).map(row).join('')}</table>
      ${one ? '<div class="note">The gates of this build are not sorted by Verilog block. Tick <b>Keep the Verilog blocks apart</b> and build again to see each block.</div>' : ''}
      <div class="small"><b>By kind:</b> ${(r.kinds || []).filter(k => k.total > 0).map(k => `${e(k.name.toLowerCase())} ${W(k.total)}`).join(', ')}. <b>Hungriest cells:</b> ${(r.top || []).slice(0, 5).map(c => `${e(c.name)} (${e(c.cell.replace(/^.*__|^sg13g2_/, ''))}) ${W(c.total)}`).join(', ')}.</div>
      <div class="note">${r.activity === 'vcd' ? `Every signal was recorded in the simulation of the gates (${(r.signals || {}).vcd || 0} signals), typical corner${r.corner ? ' ' + e(r.corner) : ''}.` : ''} ${(r.notes || []).map(e).join('. ')}${(r.notes || []).length ? '.' : ''} The figure belongs to this testbench: a testbench that does little gives a low power.</div>`;
  }
  // the clocks of a design and what crosses between them
  function cdcText(r) {
    if (!r.clocks.length) return 'The design has no flip-flops, so there is nothing to check.';
    const fam = new Set(r.clocks.map(c => c.family)).size;
    if (fam < 2) return `One clock (${r.clocks.map(c => c.name).join(', ')}), ${r.flops} flip-flops: nothing crosses between clocks.`;
    return `${fam} clocks that are not related, ${r.flops} flip-flops. ` + (r.problems ? `${r.problems} crossing${r.problems > 1 ? 's are' : ' is'} not safe.` : r.warnings ? 'Every crossing has a synchronizer; look at the warnings.' : `All ${r.safe} crossing${r.safe === 1 ? '' : 's'} go through a synchronizer.`);
  }
  function cdcHtml(r, e = s => s) {
    const mark = { ok: ['✓', '#047857'], bus: ['!', '#b45309'], reset: ['✗', '#b91c1c'], no_sync: ['✗', '#b91c1c'], logic: ['✗', '#b91c1c'] };
    return `<div class="note"><b>${e(cdcText(r))}</b></div>
      <table class="small" style="width:100%;border-collapse:collapse;margin:6px 0"><tr style="text-align:left"><th>Clock</th><th style="text-align:right">Flip-flops</th><th>Comes from</th></tr>${r.clocks.map(c => `<tr><td>${e(c.name)}</td><td style="text-align:right">${c.flops}</td><td>${e(c.kind)}${c.family !== c.name ? ', made from ' + e(c.family) : ''}${c.gated ? `. <span style="color:#b45309">Gates sit in this clock for ${c.gated} flip-flops: a hand-made clock gate can glitch. Use an enable and tick Clock gating instead.</span>` : ''}${c.kind === 'made by gates' ? ' <span style="color:#b45309">A clock made by gates can glitch.</span>' : ''}</td></tr>`).join('')}</table>
      ${r.crossings.length ? `<table class="small" style="width:100%;border-collapse:collapse"><tr style="text-align:left"><th></th><th>Signal</th><th>From → to</th><th>Read by</th><th>What to do</th></tr>${r.crossings.map(x => `<tr style="vertical-align:top"><td style="color:${mark[x.status][1]};font-weight:700">${mark[x.status][0]}</td><td>${e(x.signal)}${x.bits > 1 ? ` (${x.bits} bits)` : ''}</td><td>${e(x.from)} → ${e(x.to)}</td><td>${x.into.map(e).join(', ')}</td><td>${e(x.text)}</td></tr>`).join('')}</table>` : ''}
      <div class="note">Clocks that are made from one source (a divided clock) count as related. The timing check of the build does not look at paths between unrelated clocks, so this check is what guards them. It reads the structure of the Verilog; it does not prove that a handshake or a FIFO is correct.</div>`;
  }

  // the voltage drop of a build in words, and as a picture on a canvas (blue: no drop, red: the worst)
  function dropText(r) {
    const worst = r.nets.reduce((a, b) => (b.worst_mv > a.worst_mv ? b : a)), pct = Math.max(...r.nets.map(n => n.percent || 0));
    return `Voltage drop in the supply grid${r.power_w != null ? ' at ' + (r.power_w * 1000).toPrecision(3) + ' mW' : ''}: ` + r.nets.map(n => `${n.net} worst ${n.worst_mv.toPrecision(3)} mV, average ${n.average_mv.toPrecision(3)} mV`).join('; ') + `. That is ${pct < 0.01 ? 'under 0.01' : pct.toPrecision(2)} % of the supply` + (pct > 5 ? ': too much. Widen the supply wires, add supply pads, or move the hungry block nearer to them.' : pct > 2 ? ': acceptable, but worth a look at the red area.' : ': fine.') + ` The worst place is on ${worst.net}. The current through each wire is not checked here.`;
  }
  function dropDraw(cv, n) {
    const W = cv.clientWidth || 420, cell = Math.max(2, Math.floor(W / n.nx)), dpr = (typeof devicePixelRatio !== 'undefined' && devicePixelRatio) || 1; cv.width = n.nx * cell * dpr; cv.height = n.ny * cell * dpr; cv.style.height = n.ny * cell + 'px'; cv.style.width = n.nx * cell + 'px';
    const g = cv.getContext('2d'), max = n.worst_mv || 1; g.scale(dpr, dpr); g.fillStyle = '#10131a'; g.fillRect(0, 0, n.nx * cell, n.ny * cell);
    for (let y = 0; y < n.ny; y++) for (let x = 0; x < n.nx; x++) { const v = n.grid[y * n.nx + x]; if (v == null) continue; g.fillStyle = `hsl(${Math.round(230 - 230 * Math.min(1, v / max))} 85% 52%)`; g.fillRect(x * cell, (n.ny - 1 - y) * cell, cell, cell); }
  }
  // the result of the layout rules on a layout from another tool
  function gdsCheckText(r) {
    const head = `${r.top}, ${r.width} × ${r.height} µm, ${r.seconds} s: `;
    if (!r.ran) return head + 'the rule check did not finish. ' + String(r.log || '').slice(-300);
    return head + (r.clean ? 'no rule violations (DRC clean).' : `${r.count} rule violations: ` + r.rules.slice(0, 12).map(x => `${x.rule} × ${x.count}${x.text ? ' (' + x.text + ')' : ''}`).join('; ') + '.') + ' Not checked here: ' + r.not_checked.join(', ') + '.';
  }
  const gdsCheckHtml = (r, esc) => `<b style="color:var(${r.clean ? '--good' : '--bad'})">${r.clean ? '✓ DRC clean' : r.ran ? '✗ ' + r.count + ' rule violations' : 'The check did not finish'}</b><br>${esc(gdsCheckText(r))}${r.ran && !r.clean ? '<br>' + r.rules.slice(0, 12).map(x => `<span class="muted">${esc(x.rule)}: ${x.where.map(w => `(${w.x}, ${w.y})`).join(' ')}</span>`).join('<br>') : ''}`;
  // the result of the proof that the gates match the Verilog, in plain words
  function equivText(r) {
    const more = [(r.blocks_not_compared || []).length ? 'Your own blocks are taken as given, and what the logic sends to them is compared: ' + r.blocks_not_compared.join(', ') + '.' : '', (r.pads ? 'The pads are left out: the logic between them is compared.' : '')].filter(Boolean);
    if ((r.scan_off || []).length) more.push('The scan chain is switched off for the proof (scan enable held at 0).');
    if (r.proven) return `✓ Proven in ${r.seconds} s: the gates do the same as the Verilog, at all ${r.points} compared signals (outputs and registers). ${more.join(' ')}`;
    if (r.error) return `The proof did not finish: ${r.error}.`;
    return `✗ Not proven: ${(r.unproven || []).join(', ') || 'some signals'} may differ between the gates and the Verilog (${r.points} signals compared, ${r.seconds} s). A register without a reset, or a memory, can cause this without a real fault: run the testbench on the gates too. ${more.join(' ')}`;
  }
  // every file of one design as a zip: { id } a build, { block } a finished analog block
  async function allFiles(api, body) {
    try { return await api('export_all', body); } catch (e) { if (/unknown chip-tools action/.test(e.message)) throw new Error('The CircuitPilot app on this PC is too old for this download: update it first.'); throw e; }
  }

  // the module a testbench expects, around the finished gates of a build (cp_dut): the same ports; on a full chip they go to the pads
  function gateWrapper(mod, full) {
    const P = full ? '_PAD' : '';
    return `module ${mod.name} (${mod.ports.map(p => `${p.dir === 'inout' ? 'inout' : p.dir} wire ${p.width ? p.width + ' ' : ''}${p.name}`).join(', ')});\n    cp_dut u (${mod.ports.map(p => `.${p.name}${P}(${p.name})`).join(', ')});\nendmodule\n`;
  }
  // what to send for a simulation of the gates of build `job`, or { error }. Only the testbench files go along: the design is the gates.
  function gateSim(cfg, job) {
    const src = designOnly(cfg.files), tb = benchOf(cfg.files, cfg.top), core = job && (job.core || job.top), mod = modules(src).find(m => m.name === core);
    if (!tb) return { error: 'Add a testbench first.' }; if (!job || !(job.files || []).includes('netlist') || job.state === 'running') return { error: 'Build the design first: the gates come from a build.' };
    if (!mod || core !== cfg.top) return { error: `The last build is of "${core}", not of "${cfg.top}": build this design first.` };
    if (mod.ports.some(p => p.width && !/^\[\s*\d+\s*:\s*\d+\s*\]$/.test(p.width))) return { error: 'A port width uses a parameter: write the numbers.' };
    const files = Object.fromEntries(Object.entries(cfg.files).filter(([n]) => !(n in src)));
    return { files, top: tb.top, gates: { id: job.id, wrapper: gateWrapper(mod, !!job.full) } };
  }

  // ---------- reading the Verilog (enough to name the top module and its clock) ----------
  const strip = t => String(t || '').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
  function modules(files) {
    const text = Object.values(files || {}).map(strip).join('\n'), out = [];
    const re = /\bmodule\s+([A-Za-z_][\w$]*)\s*(#\s*\(([\s\S]*?)\)\s*)?(?:\(([\s\S]*?)\))?\s*;([\s\S]*?)\bendmodule\b/g;   // the port list is optional: module tb;
    let m;
    while ((m = re.exec(text))) out.push({ name: m[1], header: m[4] || '', body: m[5] });
    const used = new Set();
    for (const a of out) for (const b of out) if (a !== b && new RegExp('\\b' + b.name.replace(/\$/g, '\\$') + '\\s+(#\\s*\\(|[A-Za-z_][\\w$]*\\s*\\()').test(a.body)) used.add(b.name);
    // "// direct" behind an inout port: in a full chip this pin goes straight to the bond pad, without the 0.5 kohm protection resistor
    const direct = new Set([...Object.values(files || {}).join('\n').matchAll(/\binout\b[^\n/]*?([A-Za-z_][\w$]*)\s*,?\s*\/\/[^\n]*\bdirect\b/gi)].map(d => d[1]));
    return out.map(x => ({ name: x.name, top: !used.has(x.name), ports: ports(x).map(p => p.dir === 'inout' && direct.has(p.name) ? Object.assign(p, { direct: true }) : p) }));
  }
  function ports(mod) {
    const out = [], seen = new Set();
    const scan = (text, sep) => {
      let dir = '', width = '';
      for (const part of text.split(sep)) {
        const m = /^\s*(?:(input|output|inout)\b)?\s*(?:wire|reg|logic|signed)?\s*(?:signed)?\s*(\[[^\]]*\])?\s*([A-Za-z_][\w$]*)\s*(?:=[^,]*)?$/.exec(part.replace(/\s+/g, ' '));
        if (!m) continue;
        if (m[1]) { dir = m[1]; width = m[2] || ''; } else if (m[2]) width = m[2];
        if (dir && !seen.has(m[3])) { seen.add(m[3]); out.push({ name: m[3], dir, width: m[1] || m[2] ? (m[2] || '') : width }); }
      }
    };
    scan(mod.header, ',');
    if (!out.length) for (const m of mod.body.matchAll(/\b(input|output|inout)\b([^;]*);/g)) scan(m[1] + ' ' + m[2], ',');   // old style: ports declared in the body
    return out;
  }
  const bits = w => { const m = /\[\s*(\d+)\s*:\s*(\d+)\s*\]/.exec(w || ''); return m ? Math.abs(m[1] - m[2]) + 1 : 1; };
  function guessClock(ps) {
    const ins = ps.filter(p => p.dir === 'input' && bits(p.width) === 1).map(p => p.name);
    return ins.find(n => /^(clk|clock)$/i.test(n)) || ins.find(n => /clk|clock/i.test(n)) || '';
  }
  // what would stop the build, found before it starts: [{ level: 'error' | 'warn', text }]
  function check(cfg) {
    const files = designOnly(cfg.files), out = [], mods = modules(files), text = Object.values(files).map(strip).join('\n');
    if (!text.trim()) return [{ level: 'error', text: 'There is no Verilog yet.' }];
    if (!mods.length) return [{ level: 'error', text: 'No complete module found (module name (ports); … endmodule).' }];
    const top = mods.find(m => m.name === cfg.top);
    if (!top) out.push({ level: 'error', text: `There is no module "${cfg.top}". Modules: ${mods.map(m => m.name).join(', ')}.` });
    const opens = (text.match(/\bmodule\b/g) || []).length, closes = (text.match(/\bendmodule\b/g) || []).length;
    if (opens !== closes) out.push({ level: 'error', text: `${opens} "module" but ${closes} "endmodule".` });
    if (top) {
      if (!top.ports.length) out.push({ level: 'warn', text: `"${top.name}" has no ports: the chip would have no pins.` });
      if (cfg.clock && !top.ports.some(p => p.name === cfg.clock && p.dir === 'input')) out.push({ level: 'error', text: `The clock "${cfg.clock}" is not an input of "${top.name}".` });
      if (!cfg.clock && /\b(posedge|negedge)\b/.test(text)) out.push({ level: 'warn', text: 'The design has flip-flops but no clock port is named: timing will not be checked.' });
    }
    // an empty (blackbox) module stands for a block with its own layout: it must be listed under Own blocks
    for (const m of Object.values(files).join('\n').matchAll(/\(\*\s*blackbox\s*\*\)\s*module\s+([A-Za-z_]\w*)/g)) if (!(cfg.blocks || []).some(b => b && b.name === m[1])) out.push({ level: 'error', text: `The block "${m[1]}" has no layout yet. Make it in Analog mode (Make the layout), then press Use in the digital design; or add its GDS and LEF under Own blocks.` });
    if (/\binitial\b/.test(text)) out.push({ level: 'warn', text: '"initial" blocks are ignored on a chip: use a reset.' });
    if (/#\s*\d/.test(text)) out.push({ level: 'warn', text: 'Delays (#10) are ignored on a chip.' });
    if (/\$(display|finish|monitor|readmemh|readmemb|random)\b/.test(text)) out.push({ level: 'warn', text: 'Simulation tasks ($display, $finish, $readmemh…) are not built into a chip.' });
    return out;
  }

  // ---------- the full chip: a pad ring around the design ----------
  // Pad libraries of the processes that have one in this flow. w, h: pad cell; corner: corner cell; edge: room kept
  // between the pads and the die edge (bond pads and seal ring); ring: room between the pads and the core.
  const PADS = {
    'ihp-sg13g2': { lib: 'sg13g2_io', w: 80, h: 180, corner: 180, edge: 140, ring: 45, bond: 'bondpad_70x70',
      in: 'sg13g2_IOPadIn', out: d => `sg13g2_IOPadOut${d}mA`, drives: [4, 16, 30], drive: 16, vdd: 'sg13g2_IOPadVdd', vss: 'sg13g2_IOPadVss', iovdd: 'sg13g2_IOPadIOVdd', iovss: 'sg13g2_IOPadIOVss',
      analog: 'sg13g2_IOPadAnalog', pin: { pad: 'pad', toCore: 'p2c', fromCore: 'c2p', analog: 'padres' }, power: [['iovdd', 'IOVDD'], ['iovss', 'IOVSS'], ['vdd', 'VDD'], ['vss', 'VSS']], core: '1.2 V', io: '3.3 V', bondOnCell: false },
    // the pads of GlobalFoundries carry their bond pad in the cell. Core and pads run from one supply; the analog pad has no series resistor.
    gf180mcuD: { lib: 'gf180mcu_fd_io', w: 75, h: 350, corner: 355, edge: 26, ring: 60, bond: '', minDie: 1300,
      padSize: 60, bondAt: 61, in: 'gf180mcu_fd_io__in_c', out: () => 'gf180mcu_fd_io__bi_24t', drives: [24], drive: 24, vdd: 'gf180mcu_fd_io__dvdd', vss: 'gf180mcu_fd_io__dvss', analog: 'gf180mcu_fd_io__asig_5p0', supplies: ['vdd', 'vss'], perSet: 10,
      pin: { pad: 'PAD', toCore: 'Y', fromCore: 'A', analog: '', analogPad: 'ASIG5V' }, ties: { in: { PU: 0, PD: 0 }, out: { OE: 1, IE: 0, CS: 0, SL: 0, PU: 0, PD: 0 } }, open: { out: ['Y'] },
      nets: ['VDD', 'VSS'], power: [['DVDD', 'VDD'], ['DVSS', 'VSS'], ['VDD', 'VDD'], ['VSS', 'VSS']], lacks: { vdd: ['VDD'], vss: ['VSS'] }, core: '3.3 V', io: '3.3 V' },
    // SkyWater: one pad cell for inputs and outputs, set by its control pins; four supplies in the ring (core, pads, analog, ground) and a cell that joins two of its rails
    sky130A: { lib: 'sky130_fd_io', w: 80, h: 211, corner: 204, edge: 8, ring: 60, bond: '', minDie: 1200,
      padSize: 60, bondAt: 72, in: 'sky130_ef_io__gpiov2_pad_wrapped', out: () => 'sky130_ef_io__gpiov2_pad_wrapped', drives: [4], drive: 4, vdd: 'sky130_ef_io__vccd_lvc_clamped_pad', vss: 'sky130_ef_io__vssd_lvc_clamped_pad', iovdd: 'sky130_ef_io__vddio_hvc_clamped_pad', iovss: 'sky130_ef_io__vssio_hvc_clamped_pad',
      vdda: 'sky130_ef_io__vdda_hvc_clamped_pad', vssa: 'sky130_ef_io__vssa_hvc_clamped_pad', link: 'sky130_ef_io__connect_vcchib_vccd_and_vswitch_vddio_slice_20um', once: ['vdda', 'vssa', 'link'], analog: 'sky130_ef_io__analog_pad',
      pin: { pad: 'PAD', toCore: 'IN', fromCore: 'OUT', analog: 'P_CORE', analogPad: 'P_PAD' }, noDirect: true, perSet: 20,
      more: (kind, inst) => { const hi = 'hi_' + inst, lo = 'lo_' + inst, set = kind === 'in' ? ".OUT(1'b0), .OE_N(1'b1), .INP_DIS(1'b0), .DM(3'b001)" : ".IN(), .OE_N(1'b0), .INP_DIS(1'b1), .DM(3'b110)";
        return kind === 'analog' ? '' : `,\n        ${set}, .IB_MODE_SEL(1'b0), .SLOW(1'b0), .VTRIP_SEL(1'b0), .HLD_OVR(1'b0), .ANALOG_EN(1'b0), .ANALOG_SEL(1'b0), .ANALOG_POL(1'b0), .ENABLE_VDDIO(1'b1),\n        .TIE_HI_ESD(${hi}), .TIE_LO_ESD(${lo}), .HLD_H_N(${hi}), .ENABLE_H(${hi}), .ENABLE_INP_H(${lo}), .ENABLE_VDDA_H(${lo}), .ENABLE_VSWITCH_H(${lo}), .IN_H(), .PAD_A_NOESD_H(), .PAD_A_ESD_0_H(), .PAD_A_ESD_1_H()`; },
      wires: s => s.kind === 'analog' ? '' : `    wire hi_${s.inst}, lo_${s.inst};\n`,
      nets: ['VDD', 'VSS', 'IOVDD', 'VDDA'], power: [['VCCD', 'VDD'], ['VCCHIB', 'VDD'], ['VDDIO', 'IOVDD'], ['VDDIO_Q', 'IOVDD'], ['VSWITCH', 'IOVDD'], ['VDDA', 'VDDA'], ['VSSD', 'VSS'], ['VSSA', 'VSS'], ['VSSIO', 'VSS'], ['VSSIO_Q', 'VSS']],
      own: { vdd: ['VCCD_PAD', 'VDD'], vss: ['VSSD_PAD', 'VSS'], iovdd: ['VDDIO_PAD', 'IOVDD'], iovss: ['VSSIO_PAD', 'VSS'], vdda: ['VDDA_PAD', 'VDDA'], vssa: ['VSSA_PAD', 'VSS'] }, core: '1.8 V', io: '3.3 V' },
  };
  // The chip around a module: { top, verilog, sdc, pads: { south, east, north, west }, die: [w, h], core: [x0, y0, x1, y1], list, errors }
  // One input or output pad per pin, core and IO supply pads (one set per 20 signal pads), in a square ring.
  // the pad ring of a process added from foundry files, as the app on this PC describes it
  function addPads(id, p) { if (!p) { delete PADS[id]; return null; } PADS[id] = Object.assign({}, p, { out: () => p.out, imported: true }); return PADS[id]; }
  function makeChip(mod, o = {}) {
    const P = PADS[o.pdk], errors = [];
    if (!P) return { errors: ['A full chip with pads is available on ' + Object.keys(PADS).map(k => PDK_NAMES[k]).join(' and ') + '. On other processes this tool builds the core block only.'] };
    const sig = [];
    for (const p of mod.ports) {
      const m = /\[\s*(\d+)\s*:\s*(\d+)\s*\]/.exec(p.width || '');
      if (p.width && !m) { errors.push(`The width of "${p.name}" (${p.width}) uses a parameter. A chip needs a fixed number of pins: write the numbers.`); continue; }
      const hi = m ? Math.max(+m[1], +m[2]) : 0, lo = m ? Math.min(+m[1], +m[2]) : 0;
      for (let b = lo; b <= hi; b++) sig.push({ port: p.name, bit: m ? b : null, dir: p.dir, inst: 'pad_' + p.name + (m ? '_' + b : ''), direct: !!p.direct, kind: p.dir === 'input' ? 'in' : p.dir === 'inout' ? 'analog' : 'out' });   // an inout port is an analog pin
    }
    if (/^(chip_top|bondpad)/.test(mod.name)) errors.push(`Rename the module "${mod.name}": the chip around it is called chip_top.`);
    if (!sig.length && !errors.length) errors.push('The design has no ports, so the chip would have no pins.');
    if (errors.length) return { errors };
    const drive = P.drives.includes(+o.drive) ? +o.drive : P.drive, sets = Math.max(1, Math.ceil(sig.length / (P.perSet || 20))), power = [], nets = P.nets || ['IOVDD', 'IOVSS', 'VDD', 'VSS'];
    for (const s of sig) if (s.kind === 'analog' && !P.pin.analog) s.direct = true;       // this pad has no other way in
    const supplies = P.supplies || ['vdd', 'vss', 'iovdd', 'iovss'];
    for (let i = 0; i < sets; i++) for (const k of supplies) power.push({ inst: `pad_${k}_${i}`, kind: k });
    for (const k of P.once || []) power.push({ inst: `pad_${k}_0`, kind: k });
    if (P.noDirect) for (const s of sig) s.direct = false;
    // the clock first, then the signals in port order, the supply pads spread evenly between them
    const clk = sig.findIndex(s => s.port === o.clock); if (clk > 0) sig.unshift(sig.splice(clk, 1)[0]);
    const total = sig.length + power.length, list = [], step = total / power.length;
    let si = 0, pi = 0;
    for (let i = 0; i < total; i++) { if (pi < power.length && i >= Math.floor(step * pi + step / 2)) list.push(power[pi++]); else if (si < sig.length) list.push(sig[si++]); else list.push(power[pi++]); }
    const per = Math.ceil(total / 4), side0 = Math.max(Math.ceil((2 * (P.edge + P.corner) + per * (P.w + 10) + 60) / 10) * 10, P.minDie || (P.fixedDie ? 0 : 1000), +o.minDie || 0 /* at least 1 mm: room for the core and its power ring */), names = ['south', 'east', 'north', 'west'], pads = {};
    // a ready seal ring fits one die size only: the chip is made that size
    if (P.fixedDie && (Math.abs(P.fixedDie[0] - P.fixedDie[1]) > 0.01 || side0 > P.fixedDie[0] + 0.001)) return { errors: [Math.abs(P.fixedDie[0] - P.fixedDie[1]) > 0.01 ? `The seal ring of this process is ${P.fixedDie[0]} × ${P.fixedDie[1]} µm. The pad ring made here is square: use a square seal ring.` : `This design needs a die of at least ${side0} µm for its ${total} pads, but the seal ring of this process is ${P.fixedDie[0]} µm. Use a larger seal ring, or fewer pins.`] };
    const side = P.fixedDie ? P.fixedDie[0] : side0;
    names.forEach((n, k) => { pads[n] = list.slice(k * per, (k + 1) * per).map(x => x.inst); });
    for (const n of names) if (!pads[n].length) { const from = names.find(x => pads[x].length > 1); pads[n] = [pads[from].pop()]; }      // every side needs a pad
    const off = P.edge + P.h + P.ring, core = [off, off, side - off, side - off];
    const pw = (kind, last) => '`ifdef USE_POWER_PINS\n        ' + P.power.filter(([pin]) => !((P.lacks || {})[kind] || []).includes(pin)).concat((P.own || {})[kind] ? [P.own[kind]] : []).map(([pin, net]) => `.${pin}(${net})`).join(', ') + (last ? '' : ',') + '\n`endif', groups = {};
    const extra = kind => Object.entries((P.ties || {})[kind] || {}).map(([p, v]) => `.${p}(1'b${v})`).concat(((P.open || {})[kind] || []).map(p => `.${p}()`)).map(x => ', ' + x).join('');
    for (const s of sig) (groups[s.port] = groups[s.port] || []).push(s);
    const decl = (n, g) => (g[0].bit === null ? '' : `[${Math.max(...g.map(x => x.bit))}:${Math.min(...g.map(x => x.bit))}] `) + n, ref = (n, s) => n + (s.bit === null ? '' : `[${s.bit}]`);
    const verilog = `// The chip around "${mod.name}": one pad per pin, supply pads, made by ChipPilot. Edit the design, not this file.
\`default_nettype none
module chip_top (
\`ifdef USE_POWER_PINS
    ${nets.map(n => 'inout wire ' + n).join(', ')},
\`endif
${Object.entries(groups).map(([n, g]) => `    inout wire ${decl(n + '_PAD', g)}`).join(',\n')}
);
${Object.entries(groups).map(([n, g]) => `    wire ${decl(n + '_core', g)};`).join('\n')}

    // supply pads: core (${P.core}) and IO ring (${P.io})
${power.map(p => `    (* keep *) ${P[p.kind]} ${p.inst} (
${pw(p.kind, true)}
    );`).join('\n')}

    // signal pads
${sig.map(s => `${P.wires ? P.wires(s) : ''}    ${s.kind === 'analog' ? '(* keep *) ' + P.analog : s.kind === 'in' ? P.in : P.out(drive)} ${s.inst} (
${pw(s.kind)}
        ${s.kind === 'analog' && !P.pin.analog ? '' : `.${s.kind === 'analog' ? P.pin.analog : s.kind === 'in' ? P.pin.toCore : P.pin.fromCore}(${ref(s.port + '_core', s)}), `}.${s.kind === 'analog' && P.pin.analogPad ? P.pin.analogPad : P.pin.pad}(${ref(s.port + '_PAD', s)})${extra(s.kind)}${P.more ? P.more(s.kind, s.inst) : ''}
    );`).join('\n')}

    (* keep *) ${mod.name} i_core (
${Object.keys(groups).map(n => `        .${n}(${n}${groups[n][0].direct ? '_PAD' : '_core'})`).join(',\n')}
    );
endmodule
\`default_nettype wire
`;
    const ports = d => sig.filter(s => s.dir === d && s.port !== o.clock).map(s => ref(s.port + '_PAD', s)).map(x => '{' + x + '}').join(' ');
    const sdc = `# Timing of the chip's pins, made by ChipPilot
current_design $::env(DESIGN_NAME)
set_units -time ns
${o.clock ? `create_clock [get_pins {pad_${o.clock}/${P.pin.toCore}}] -name clk -period $::env(CLOCK_PERIOD)` : 'create_clock -name clk -period $::env(CLOCK_PERIOD)'}
set clocks [get_clocks clk]
set io_delay [expr $::env(CLOCK_PERIOD) * $::env(IO_DELAY_CONSTRAINT) / 100]
${ports('input') ? `set_input_delay -min 0 -clock $clocks [get_ports [list ${ports('input')}]]\nset_input_delay -max $io_delay -clock $clocks [get_ports [list ${ports('input')}]]` : ''}
${ports('output') ? `set_output_delay $io_delay -clock $clocks [get_ports [list ${ports('output')}]]\nset_load [expr $::env(OUTPUT_CAP_LOAD) / 1000.0] [get_ports [list ${ports('output')}]]` : ''}
set_max_fanout $::env(MAX_FANOUT_CONSTRAINT) [current_design]
if { [info exists ::env(MAX_TRANSITION_CONSTRAINT)] } { set_max_transition $::env(MAX_TRANSITION_CONSTRAINT) [current_design] }
if { [info exists ::env(MAX_CAPACITANCE_CONSTRAINT)] } { set_max_capacitance $::env(MAX_CAPACITANCE_CONSTRAINT) [current_design] }
set_clock_uncertainty $::env(CLOCK_UNCERTAINTY_CONSTRAINT) $clocks
set_clock_transition $::env(CLOCK_TRANSITION_CONSTRAINT) $clocks
set_timing_derate -early [expr 1 - [expr $::env(TIME_DERATING_CONSTRAINT) / 100]]
set_timing_derate -late [expr 1 + [expr $::env(TIME_DERATING_CONSTRAINT) / 100]]
${o.clock ? 'set_propagated_clock [all_clocks]' : ''}
`;
    const outside = d => Object.entries(groups).filter(([n, g]) => g[0].dir === d && n !== o.clock).map(([n, g]) => n + '_PAD' + (g[0].bit === null ? '' : '[*]'));
    return { errors, top: 'chip_top', verilog, sdc, pads, die: [side, side], core, list, signals: sig.length, analog: sig.filter(s => s.kind === 'analog').length, supplies: power.length, drive, lib: P.lib, bond: P.bond, padSize: P.padSize || 70, bondAt: P.bondAt || 105,
      rails: { nets, pins: [...P.power, ...Object.values(P.own || {})] }, direct: sig.some(s => s.direct), io: { inputs: outside('input'), outputs: outside('output') },      // for the export to Genus and Innovus
      clockPort: o.clock ? o.clock + '_PAD' : '', clockNet: o.clock ? `pad_${o.clock}/${P.pin.toCore}` : '', toCore: P.pin.toCore };
  }

  // The user's own blocks (an analog block drawn elsewhere, a memory...): [{ name, gds, lef, inst, x, y, rot }] → LibreLane's MACROS.
  // gds and lef are file names in "My files folder" (seen by the flow as /user). In a full chip the design sits in i_core.
  // the die a full chip needs for its own blocks (those that carry their size): the block, room to wire it and room for the logic
  function blockDie(list) {
    const big = (list || []).filter(b => b && +b.bw > 0 && +b.bh > 0);
    return big.length ? Math.ceil((2 * 365 + Math.max(...big.map(b => Math.max(+b.bw + (+b.x > 365 ? +b.x - 365 : 40), +b.bh + (+b.y > 365 ? +b.y - 365 : 40)))) + 200) / 10) * 10 : 0;
  }
  function macros(list, chip) {
    const out = {}, errors = [];
    for (const b of list || []) {
      if (!b || !(b.name || b.gds || b.lef)) continue;
      const path = f => /^(\/|pdk_dir::|dir::)/.test(f) ? f : '/user/' + String(f).replace(/^[.\\/]+/, '').replace(/\\/g, '/');
      if (!/^[A-Za-z_][\w$]*$/.test(b.name || '')) { errors.push('An own block needs the name of its module.'); continue; }
      if (!b.gds || !b.lef) { errors.push(`The block "${b.name}" needs its GDS and its LEF file.`); continue; }
      const m = out[b.name] = out[b.name] || { gds: [path(b.gds)], lef: [path(b.lef)], instances: {} };
      if (b.lib) m.lib = { '*': [path(b.lib)] };
      if (b.spice) m.spice = [path(b.spice)];
      if (!/^[A-Za-z_][\w$.\[\]]*$/.test(b.inst || '')) { errors.push(`Give the instance name of "${b.name}" as written in your Verilog (for example u_adc).`); continue; }
      m.instances[(chip ? 'i_core.' : '') + b.inst] = { location: [+b.x || 0, +b.y || 0], orientation: ['N', 'S', 'E', 'W', 'FN', 'FS', 'FE', 'FW'].includes(b.rot) ? b.rot : 'N' };
    }
    return { macros: out, errors };
  }

  // ---------- the block diagram of the top module: its instances as boxes, their connections as wires ----------
  // { top, blocks: [{ inst, module, analog, left: [{ port, net }], right: [...] }], nets: { net: [{ b, port, dir }] }, ports: { name: dir } }
  function blockModel(files, topName) {
    const design = designOnly(files), mods = modules(design), top = mods.find(m => m.name === topName);
    if (!top) return null;
    const text = strip(Object.values(design).join('\n')), mm = new RegExp('\\bmodule\\s+' + top.name + '\\b[\\s\\S]*?\\bendmodule').exec(text);
    if (!mm) return null;
    const black = new Set([...Object.values(design).join('\n').matchAll(/\(\*\s*blackbox\s*\*\)\s*module\s+([A-Za-z_]\w*)/g)].map(m => m[1]));
    const byName = Object.fromEntries(mods.map(m => [m.name, m])), blocks = [], nets = {};
    for (const m of mm[0].matchAll(/\b([A-Za-z_]\w*)\s+(?:#\s*\([^;]*?\)\s*)?([A-Za-z_]\w*)\s*\(((?:\s*\.\w+\s*\([^()]*\)\s*,?)+)\s*\)\s*;/g)) {
      const mod = byName[m[1]]; if (!mod) continue;
      const b = { inst: m[2], module: m[1], analog: black.has(m[1]), left: [], right: [] };
      for (const c of m[3].matchAll(/\.(\w+)\s*\(\s*([^()\s][^()]*?)?\s*\)/g)) {
        const port = mod.ports.find(p => p.name === c[1]), net = (c[2] || '').trim(); if (!port || !net) continue;
        const dir = port.dir === 'output' ? 'output' : port.dir === 'input' ? 'input' : 'inout';
        (nets[net] = nets[net] || []).push({ b: blocks.length, port: c[1], dir });
        b[dir === 'output' ? 'right' : 'left'].push({ port: c[1], net, dir });
      }
      blocks.push(b);
    }
    // an analog pin whose net goes on to a block further right is drawn on the right side of its block
    for (const [net, ends] of Object.entries(nets)) for (const en of ends) {
      if (en.dir !== 'inout' || /^(a?vdd|a?vss|gnd|vcc)\w*$/i.test(net) || ends.length !== 2) continue;
      const other = ends.find(x => x !== en);
      if (other.b > en.b) { const b = blocks[en.b], k = b.left.findIndex(q => q.port === en.port && q.net === net); if (k >= 0) { b.right.push(b.left.splice(k, 1)[0]); en.side = 'right'; } }
    }
    return { top: top.name, blocks, nets, ports: Object.fromEntries(top.ports.map(p => [p.name, p.dir])) };
  }
  function blockSvg(files, topName, o = {}) {
    const m = blockModel(files, topName); if (!m || !m.blocks.length) return '';
    const e = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const ink = o.ink || 'currentColor', muted = o.muted || '#888', accent = o.accent || '#2563eb', warm = o.warm || '#c2410c';
    const BW = 150, GAP = 130, ROW = 17, TOP = 70, P = [], T = [], R = [];
    // an inout pin that another block's same net sits to the left of is drawn on the left, otherwise where it was put
    m.blocks.forEach((b, i) => { b.x = 120 + i * (BW + GAP); b.rows = Math.max(b.left.length, b.right.length, 2); b.h = 34 + b.rows * ROW; b.y = TOP; });
    const H = Math.max(...m.blocks.map(b => b.h)), yOf = (b, side, k) => b.y + 34 + k * ROW + 2, isTop = n => n.replace(/\[.*$/, '') in m.ports;
    for (const b of m.blocks) {
      R.push(`<rect x="${b.x}" y="${b.y}" width="${BW}" height="${b.h}" rx="8" fill="${b.analog ? warm : accent}" fill-opacity=".09" stroke="${b.analog ? warm : accent}" stroke-width="1.5"/>`);
      T.push(`<text x="${b.x + BW / 2}" y="${b.y + 16}" class="bt" text-anchor="middle">${e(b.module)}</text><text x="${b.x + BW / 2}" y="${b.y + 28}" class="bs" text-anchor="middle">${b.analog ? 'analog block' : 'logic'} · ${e(b.inst)}</text>`);
      b.left.forEach((p, k) => { p.y = yOf(b, 'l', k); T.push(`<text x="${b.x + 7}" y="${p.y + 3.5}" class="bp">${e(p.port)}</text>`); });
      b.right.forEach((p, k) => { p.y = yOf(b, 'r', k); T.push(`<text x="${b.x + BW - 7}" y="${p.y + 3.5}" class="bp" text-anchor="end">${e(p.port)}</text>`); });
    }
    const arrow = (x, y, d) => P.push(`<path d="M${x - 6 * d} ${y - 3.5} L${x} ${y} L${x - 6 * d} ${y + 3.5}" />`);
    let lane = 0;
    for (const [net, ends] of Object.entries(m.nets)) {
      const at = en => { const b = m.blocks[en.b], side = en.dir === 'output' || en.side === 'right' ? 'right' : 'left', p = b[side].find(q => q.port === en.port && q.net === net); return { b, x: side === 'right' ? b.x + BW : b.x, y: p.y, side, en }; };
      const pts = ends.map(at);
      const supply = /^(a?vdd|a?vss|gnd|vcc)\w*$/i.test(net);
      if ((isTop(net) && (supply || pts.length !== 2 || !pts.some(q => q.side === 'right'))) || pts.length < 2) {            // a pin of the chip (or a loose end): a short stub with its name at every block it reaches
        for (const q of pts) { const d = q.side === 'left' ? -1 : 1, x2 = q.x + 34 * d; P.push(`<polyline points="${q.x},${q.y} ${x2},${q.y}"/>`); if (q.en.dir === 'input') arrow(q.x, q.y, 1); else if (q.en.dir === 'output') arrow(x2, q.y, 1);
          T.push(`<text x="${x2 + 4 * d}" y="${q.y + 3.5}" class="${isTop(net) ? 'pin' : 'bn'}" text-anchor="${d < 0 ? 'end' : 'start'}">${e(net)}</text>`); }
        continue;
      }
      // between blocks: from the driver (or the leftmost end) to every other end
      const src = pts.find(q => q.en.dir === 'output') || pts.find(q => q.side === 'right') || pts.slice().sort((a, b2) => a.b.x - b2.b.x)[0];
      for (const q of pts) {
        if (q === src) continue;
        const x1 = src.side === 'right' ? src.x : src.b.x + BW, y1 = src.y;
        if (q.side === 'left' && q.b.x > src.b.x && q.b.x - src.b.x <= BW + GAP + 1) {            // neighbours: straight across the gap
          const mx = x1 + 30 + (lane++ % 5) * 14; P.push(`<polyline points="${x1},${y1} ${mx},${y1} ${mx},${q.y} ${q.x},${q.y}"/>`); arrow(q.x, q.y, 1);
          T.push(`<text x="${x1 + 5}" y="${y1 - 4}" class="${isTop(net) ? 'pin' : 'bn'}">${e(net)}</text>`);
        } else {                                       // further away or back: around below the blocks
          const yy = TOP + H + 22 + (lane++ % 6) * 13, xa = x1 + 16, xb = (q.side === 'left' ? q.x - 16 : q.x + 16);
          P.push(`<polyline points="${x1},${y1} ${xa},${y1} ${xa},${yy} ${xb},${yy} ${xb},${q.y} ${q.x},${q.y}"/>`); arrow(q.x, q.y, q.side === 'left' ? 1 : -1);
          T.push(`<text x="${(xa + xb) / 2}" y="${yy - 4}" class="bn" text-anchor="middle">${e(net)}</text>`);
        }
      }
      if (src.side === 'left') P.push(`<polyline points="${src.x},${src.y} ${src.b.x + BW},${src.y}" stroke-dasharray="2 3" opacity=".5"/>`);
    }
    const W = 120 + m.blocks.length * (BW + GAP) - GAP + 120, HH = TOP + H + 22 + Math.min(lane, 6) * 13 + 24;
    T.push(`<text x="14" y="26" class="bt">${e(m.top)}</text><text x="14" y="42" class="bs">the chip: ${m.blocks.filter(b => b.analog).length} analog ${m.blocks.filter(b => b.analog).length === 1 ? 'block' : 'blocks'}, ${m.blocks.filter(b => !b.analog).length} logic · names in colour are pins of the chip</text>`);
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${HH}" width="${W}" height="${HH}" font-family="system-ui, sans-serif"><style>.bt{font-size:13px;font-weight:700;fill:${ink}}.bs{font-size:10px;fill:${muted}}.bp{font-size:10.5px;fill:${ink}}.bn{font-size:10.5px;fill:${muted}}.pin{font-size:11px;font-weight:700;fill:${accent}}</style>${R.join('')}<g fill="none" stroke="${ink}" stroke-width="1.3" stroke-linejoin="round" stroke-linecap="round">${P.join('')}</g>${T.join('')}</svg>`;
  }

  // ---------- results ----------
  const num = (m, ...keys) => { for (const k of keys) { const v = m && m[k]; if (typeof v === 'number' && isFinite(v)) return v; if (typeof v === 'string' && v !== '' && isFinite(+v)) return +v; } return null; };
  // the figures of a finished build, from LibreLane's metrics
  function summary(m, job) {
    m = m || {};
    const period = +(job && job.period) || 0, setup = num(m, 'timing__setup__ws'), hold = num(m, 'timing__hold__ws');
    const o = {
      cells: num(m, 'design__instance__count__stdcell', 'design__instance__count'), cellArea: num(m, 'design__instance__area__stdcell', 'design__instance__area'),
      dieArea: num(m, 'design__die__area'), coreArea: num(m, 'design__core__area'), util: num(m, 'design__instance__utilization__stdcell', 'design__instance__utilization'),
      setup, hold, power: num(m, 'power__total'), wire: num(m, 'route__wirelength', 'detailedroute__route__wirelength'), vias: num(m, 'route__vias'),
      drc: num(m, 'magic__drc_error__count'), kdrc: num(m, 'klayout__drc_error__count'), routeDrc: num(m, 'route__drc_errors'), lvs: num(m, 'design__lvs_error__count'),
      antenna: num(m, 'antenna__violating__nets'), xor: num(m, 'design__xor_difference__count'), ios: num(m, 'design__io'),
      kantenna: num(m, 'klayout__antenna_error__count', 'klayout__antenna__count'), density: num(m, 'klayout__density_error__count', 'klayout__density__count'), overlap: num(m, 'magic__illegal_overlap__count'), unmapped: num(m, 'design__lvs_unmatched_device__count'),
      disconnected: num(m, 'design__critical_disconnected_pin__count', 'design__disconnected_pin__count'), wireViol: num(m, 'route__wirelength__max') === null ? null : null, irdrop: num(m, 'ir__drop__worst', 'design_powergrid__drop__worst__net:VDD__corner:nom_typ_1p20V_25C'),
      setupViol: num(m, 'timing__setup_vio__count'), holdViol: num(m, 'timing__hold_vio__count'), slew: num(m, 'design__max_slew_violation__count'), cap: num(m, 'design__max_cap_violation__count'),
    };
    const bb = /([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/.exec(String(m.design__die__bbox || ''));
    if (bb) { o.w = +bb[3] - +bb[1]; o.h = +bb[4] - +bb[2]; if (o.dieArea == null) o.dieArea = o.w * o.h; }
    o.clocked = !job || job.clock !== '';              // a design without a clock is timed against a made-up one: those figures say nothing
    if (!o.clocked) o.setup = o.hold = null;
    if (o.clocked && period > 0 && setup != null && period - setup > 0) o.fmax = 1000 / (period - setup);   // MHz (period in ns)
    o.problems = [];
    if (o.clocked && setup != null && setup < 0) o.problems.push(`Too slow for the clock: the slowest path misses by ${(-setup).toFixed(2)} ns. Use a longer clock period${o.fmax ? ' (it reaches about ' + o.fmax.toFixed(1) + ' MHz)' : ''} or shorten the logic between flip-flops.`);
    if (o.clocked && hold != null && hold < 0) o.problems.push(`Hold time is missed by ${(-hold).toFixed(2)} ns on at least one path.`);
    for (const [v, what] of [[o.drc, 'layout rule errors (Magic)'], [o.kdrc, 'layout rule errors (KLayout)'], [o.routeDrc, 'routing errors'], [o.lvs, 'differences between layout and netlist (LVS)'], [o.antenna, 'nets with an antenna violation'], [o.kantenna, 'antenna errors (KLayout)'], [o.density, 'metal density errors'], [o.xor, 'differences between the two GDS writers']]) if (v) o.problems.push(`${v} ${what}.`);
    // rule flags that all sit inside the foundry's own pad cells (the open rule deck flags the ESD clamp of the IHP analog pad and the bond metal of the GlobalFoundries pads) are not the design's
    const dc = (job && job.drc_cells) || {}, fc = Object.keys(dc).filter(c => /^(gf180mcu_fd_io__|Bondpad_\dLM)|^sg13g2_(Clamp|IOPad|DCNDiode|DCPDiode|RCClamp|SecondaryProtection|LevelUp|GateDecode|Corner|Filler)/.test(c));
    o.foundryDrc = o.kdrc > 0 && Object.keys(dc).length > 0 && fc.length === Object.keys(dc).length ? fc : null;
    if (o.foundryDrc) { const i = o.problems.findIndex(p => /layout rule errors \(KLayout\)/.test(p)); const note = `${o.kdrc} rule flags (KLayout), all inside the foundry's own pad cell (${fc.join(', ')}): the open rule deck flags that cell itself. None are in your design or its wiring.`; if (i >= 0) o.problems.splice(i, 1); o.notes = [note]; }
    if (o.slew) o.problems.push(`${o.slew} pins switch too slowly (slew limit).`);
    // a step that the flow left out must not look like a passed one
    const sk = job && !job.to && job.skipped || [];
    if (o.drc == null && o.kdrc == null && (sk.includes('DRC') || (job && job.full && job.state === 'done' && !job.to))) o.problems.push('The layout rules (DRC) were not checked in this build.');
    if (sk.some(x => x !== 'DRC')) o.notes = (o.notes || []).concat('Not done for this process: ' + sk.filter(x => x !== 'DRC').map(x => ({ Density: 'metal density check', Antenna: 'KLayout antenna check', Filler: 'metal fill' }[x] || x)).join(', ') + '.');
    o.clean = !o.problems.length;
    return o;
  }
  // 'dfrtp_2' → 'flip-flop with reset': what a standard cell is, from its name
  function cellKind(n) {
    const b = String(n).replace(/_\d+$/, '');
    const T = [[/^df|^sdf|^edf|^dlx|^dff/, 'flip-flop'], [/^dl|^latch/, 'latch'], [/^(clk)?buf|^dlygate|^dlymetal|^clkdly/, 'buffer'], [/^(clk)?inv/, 'inverter'], [/^mux/, 'multiplexer'], [/^xnor/, 'XNOR'], [/^xor/, 'XOR'], [/^nand/, 'NAND'], [/^nor/, 'NOR'], [/^and/, 'AND'], [/^or/, 'OR'],
      [/^[ao]\d+[ab]*\d*[oa]i?/, 'AND-OR compound gate'], [/^fa|^ha|^maj/, 'adder'], [/^conb|^tie/, 'constant 0 / 1'], [/^fill|^decap/, 'filler'], [/^tap/, 'well tap'], [/^diode|^antenna/, 'antenna diode'], [/^einv|^ebuf/, 'tri-state buffer']];
    const hit = T.find(t => t[0].test(b));
    return hit ? hit[1] + (/^df.*r|^dfr|^dfb/.test(b) && hit[1] === 'flip-flop' ? ' with reset' : '') : '';
  }
  // the stages of a build and the step that opens each one (timing checks run between all of them, so only these count)
  const PHASES = [['lint', /./, 'Reading the Verilog'], ['synth', /yosys-synthesis/, 'Synthesis'], ['floor', /openroad-floorplan/, 'Floorplan'], ['place', /globalplacement/, 'Placement'], ['cts', /openroad-cts/, 'Clock tree'], ['route', /globalrouting|detailedrouting/, 'Routing'], ['sign', /openroad-rcx|stapostpnr/, 'Timing'], ['gds', /streamout/, 'Layout and checks']];
  function phaseOf(step) { const s = String(step || '').replace(/^\d+-/, ''); for (let i = PHASES.length - 1; i > 0; i--) if (PHASES[i][1].test(s)) return i; return 0; }
  const stepName = s => String(s || '').replace(/^\d+-/, '').replace(/^(openroad|yosys|magic|klayout|netgen|odb|checker|verilator|misc)-/, '').replace(/-/g, ' ');
  // how far a build is: { phase, done (0..1), label }
  function progress(job) {
    const steps = job.steps || [], last = steps[steps.length - 1] || '', total = job.to === 'lint' ? 3 : job.to === 'synth' ? 8 : job.to === 'place' ? 32 : job.to === 'route' ? 48 : job.full ? 86 : 78;
    let ph = 0; for (const s of steps) ph = Math.max(ph, phaseOf(s));
    return { phase: ph, done: Math.min(0.98, steps.length / total), label: steps.length ? PHASES[ph][2] + ': ' + stepName(last) : 'Starting' };
  }

  // what a simulation run says: { text, pass, bad }
  function verdict(r) {
    const out = String(r.output || '');
    if (r.timeout) return { text: 'Stopped: the testbench did not reach $finish in time.', bad: true };
    if (/:\s*(syntax )?error\b|error\(s\) during elaboration|Unknown module type|I give up/i.test(out)) return { text: 'The Verilog did not compile.', bad: true };
    if (/\b(FAIL(ED|URE)?|ERROR|MISMATCH)\b/.test(out)) return { text: 'The testbench reports a failure.', bad: true };
    if (!r.ok) return { text: 'The simulator stopped with an error.', bad: true };
    if (/\bPASS(ED)?\b/.test(out)) return { text: 'Passed.', pass: true };
    return { text: 'Finished. The testbench printed neither PASS nor FAIL.' };
  }
  const hex = bits => /[xz]/.test(bits) ? (/^x+$/.test(bits) ? 'x' : /^z+$/.test(bits) ? 'z' : bits.length > 12 ? '?' : bits) : (bits.length > 52 ? BigInt('0b' + bits).toString(16) : parseInt(bits, 2).toString(16)).toUpperCase();
  // '1ps' and an end of 320000 → { k: 0.001, unit: 'ns' }: the unit that keeps the axis numbers short
  function timeUnit(scale, end) {
    const m = /^(\d+)\s*(fs|ps|ns|us|ms|s)$/.exec(String(scale || '1ns')), U = ['fs', 'ps', 'ns', 'us', 'ms', 's'];
    if (!m) return { k: 1, unit: '' };
    let k = +m[1], i = U.indexOf(m[2]);
    while (end * k >= 10000 && i < U.length - 1) { k /= 1000; i++; }
    return { k, unit: U[i] === 'us' ? 'µs' : U[i] };
  }
  // digital waveforms on a canvas: one row per signal, a bus as boxes with its value in hex
  function drawWaves(cv, w) {
    const rows = w.signals, RH = 24, L = 150, T = 20, W = cv.clientWidth || 800, H = T + rows.length * RH + 6, dpr = window.devicePixelRatio || 1, end = Math.max(1, w.end);
    const tu = timeUnit(w.timescale, end);
    cv.style.height = H + 'px'; cv.width = W * dpr; cv.height = H * dpr;
    const g = cv.getContext('2d'), css = getComputedStyle(document.body), ink = css.getPropertyValue('--text').trim() || '#ddd', dim = css.getPropertyValue('--muted').trim() || '#888', line = css.getPropertyValue('--line').trim() || '#333';
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H); g.font = '11px ui-monospace, Consolas, monospace'; g.textBaseline = 'middle';
    const X = t => L + t / end * (W - L - 8);
    const st = Math.pow(10, Math.floor(Math.log10(end / 5))), step = [1, 2, 5, 10].map(k => k * st).find(s => end / s <= 8) || st * 10;
    g.fillStyle = dim; g.strokeStyle = line; g.textAlign = 'center';
    for (let t = 0; t <= end; t += step) { g.fillText(+(t * tu.k).toPrecision(4) + (t ? '' : ' ' + tu.unit), X(t) + (t ? 0 : 12), 9); g.beginPath(); g.moveTo(X(t) + 0.5, T - 3); g.lineTo(X(t) + 0.5, H); g.stroke(); }
    rows.forEach((s, i) => {
      const y0 = T + i * RH + 4, y1 = y0 + RH - 9, mid = (y0 + y1) / 2;
      g.fillStyle = ink; g.textAlign = 'left'; g.fillText(s.name.length > 21 ? '…' + s.name.slice(-20) : s.name, 6, mid);
      for (let k = 0; k < s.changes.length; k++) {
        const [t, v] = s.changes[k], tn = k + 1 < s.changes.length ? s.changes[k + 1][0] : end, xa = X(t), xb = X(tn), unknown = /[xz]/.test(v);
        g.strokeStyle = unknown ? '#ff5d5d' : '#3ecf8e'; g.lineWidth = 1.3; g.beginPath();
        if (s.width === 1) {
          const y = unknown ? mid : v === '1' ? y0 : y1;
          if (k) { const pv = s.changes[k - 1][1], py = /[xz]/.test(pv) ? mid : pv === '1' ? y0 : y1; g.moveTo(xa, py); g.lineTo(xa, y); } else g.moveTo(xa, y);
          g.lineTo(xb, y); g.stroke();
        } else {
          g.rect(xa + 0.5, y0, Math.max(1, xb - xa - 1), y1 - y0); g.stroke();
          const label = hex(v); if (xb - xa > label.length * 7 + 6) { g.fillStyle = unknown ? '#ff5d5d' : ink; g.textAlign = 'center'; g.fillText(label, (xa + xb) / 2, mid); }
        }
      }
    });
  }

  // ---------- the AI assistant ----------
  const AI_SYSTEM = `You are the chip design assistant inside ChipPilot, a tool that turns Verilog into a chip layout (GDS) with the LibreLane flow (Yosys, OpenROAD, Magic, KLayout) and simulates with Icarus Verilog.
You work for a user who may not know Verilog. You write the design and its testbench, the tool runs them and gives you the results, and you fix what fails until the simulation passes and the layout builds cleanly.

Rules for the Verilog:
- Synthesizable Verilog-2005 for the design: no delays, no initial blocks, no $ tasks, a reset for every register, no latches, no inout ports (an inout port becomes an analog pad with about 0.5 kohm of protection resistance in series; write the word "direct" in the comment behind the port for supplies, grounds and strong drivers of analog blocks, which must not have it), fixed port widths written as numbers.
- One clock named clk unless the user says otherwise. Keep the top module's name stable once chosen. Never name a module chip_top.
- The testbench goes in a separate file named <top>_tb.v with module <top>_tb. It must: generate the clock, apply reset, drive the inputs, CHECK the outputs with if statements, print lines starting with "PASS" or "FAIL" using $display, call $dumpfile("waves.vcd") and $dumpvars(0, <top>_tb), and end with $finish. Keep it short (it must finish within 20 seconds of simulation run time).

How you answer, every time:
1. A short plain-language message to the user (what you did or what you need to know). No Markdown headings.
2. Every file you create or change, complete, in this exact form:
=== FILE: name.v ===
(the whole file)
=== END ===
   To delete a file: === DELETE: name.v ===  (delete files that no longer belong to the design, for example the example that was there before)
3. Optional settings lines, one per line: "TOP: module_name", "CLOCK: port_name" (or "CLOCK: none"), "PERIOD: 20" (ns), "BUILD: core" or "BUILD: chip" (chip = full chip with IO pads, bond pads and seal ring; works on the three open processes), "PROCESS: sky130A" or "gf180mcuD" or "ihp-sg13g2", and for a LibreLane variable "SETTING: NAME = value" (value as JSON).
   When the design instantiates library cells by hand that must stay exactly as written (a ring oscillator, a delay line), mark them (* keep *) and add SETTING: RSZ_DONT_TOUCH_RX = "regex matching their instance and net names", or the flow will resize and buffer them. Such cells have no behaviour in simulation: give the testbench file small models of them with typical delays.
4. The last line says what the tool should do next, exactly one of:
NEXT: simulate   (run the testbench and show you the result)
NEXT: check      (synthesize only: finds Verilog errors and counts cells, under a minute)
NEXT: build      (build the layout; only after the simulation passed)
NEXT: ask        (you need an answer from the user, or the work is done)

Do not claim that something passed unless the tool's result says so. If a result shows an error, find the cause in the Verilog and send the corrected file. When the build is finished, tell the user the main figures (cells, die size, fastest clock, any check that failed) in two or three sentences and end with NEXT: ask.`;
  // the library of digital blocks (js/digitaltemplates.js, made from chiplib/)
  const DLIB = typeof DigitalTemplates !== 'undefined' ? DigitalTemplates : typeof require === 'function' ? require('./digitaltemplates.js') : null;
  const libBlock = id => { const b = DLIB && DLIB.get(id); if (!b) return null; const m = modules(b.files).find(x => x.name === b.top); return Object.assign(b, { name: b.top, clock: m ? guessClock(m.ports) || 'clk' : 'clk' }); };
  const libText = () => DLIB ? '\n\nThe library of ready, simulated blocks: "BLOCK: id" on its own line puts the Verilog of a block into the design (without its testbench); then connect it in your top module. Prefer these to writing the same thing again. The ports are listed in the design you get back. ' + DLIB.FAMILIES.map(f => f + ': ' + DLIB.BLOCKS.filter(b => b.family === f).map(b => `${b.id} (${b.label})`).join(', ')).join('; ') + '.' : '';
  // what the assistant answered: { say, files: { name: text }, remove: [names], set: { top, clock, period, kind, pdk }, next }
  function parseReply(text) {
    const out = { say: '', files: {}, remove: [], set: {}, extra: {}, next: 'ask' };
    let t = String(text || '').replace(/\r/g, '');
    t = t.replace(/^[ \t]*BLOCK:[ \t]*[`*]*([a-z]\w*)[ \t`*.]*$/gim, (m, id) => { const b = libBlock(id.toLowerCase()); if (!b) return m; for (const [n, x] of Object.entries(b.files)) if (!isTb(n)) out.files[n] = x; return ''; });
    t = t.replace(/^[ \t]*=== FILE: *([^\n=]+?) *===[ \t]*\n([\s\S]*?)\n?[ \t]*=== END ===[ \t]*$/gm, (m, name, body) => {
      const n = name.trim().replace(/[^\w.-]/g, '_'); body = body.replace(/^```\w*\n/, '').replace(/\n```\s*$/, '');
      if (n) out.files[/\.(v|sv|vh|svh)$/i.test(n) ? n : n + '.v'] = body.replace(/\s+$/, '') + '\n'; return '';
    });
    // a model that used fenced blocks with the file name on the fence line or just above
    t = t.replace(/(?:^|\n)(?:\*\*|`)?([\w.-]+\.(?:v|sv))(?:\*\*|`)?:?[ \t]*\n```(?:verilog|systemverilog|v)?[ \t]*\n([\s\S]*?)\n```/g, (m, name, body) => { if (!out.files[name]) out.files[name] = body.replace(/\s+$/, '') + '\n'; return ''; });
    t = t.replace(/^[ \t]*=== DELETE: *([^\n=]+?) *===[ \t]*$/gm, (m, name) => { out.remove.push(name.trim()); return ''; });
    t = t.replace(/^[ \t]*SETTING:[ \t]*([A-Z][A-Z0-9_]{1,60})[ \t]*=[ \t]*([^\n]+)$/gm, (m, k, v) => { try { out.extra[k] = JSON.parse(v.trim()); } catch (e) { out.extra[k] = v.trim().replace(/^["'`]|["'`]$/g, ''); } return ''; });
    t = t.replace(/^[ \t]*(TOP|CLOCK|PERIOD|BUILD|PROCESS|NEXT):[ \t]*([^\n]*)$/gm, (m, k, v) => {
      v = v.trim().replace(/[`*.]+$/g, '').replace(/^[`*]+/, '');
      if (k === 'TOP' && /^[A-Za-z_][\w$]*$/.test(v)) out.set.top = v;
      else if (k === 'CLOCK') out.set.clock = /^none$/i.test(v) ? null : /^[A-Za-z_][\w$]*$/.test(v) ? v : undefined;
      else if (k === 'PERIOD' && parseFloat(v) > 0) out.set.period = parseFloat(v);
      else if (k === 'BUILD' && /^(core|chip)/i.test(v)) out.set.kind = v.toLowerCase().startsWith('chip') ? 'chip' : 'core';
      else if (k === 'PROCESS' && PDK_NAMES[v]) out.set.pdk = v;
      else if (k === 'NEXT') { const w = (/^(simulate|check|build|ask)/i.exec(v) || [])[1]; if (w) out.next = w.toLowerCase(); }
      else return m;
      return '';
    });
    if (out.set.clock === undefined) delete out.set.clock;
    out.say = t.replace(/\n{3,}/g, '\n\n').trim();
    return out;
  }
  // what the assistant is told each time: the design as it is, the settings and the last results
  function chatContext(cfg, extra = {}) {
    const files = cfg.files || {}, parts = [];
    const total = Object.values(files).reduce((n, t) => n + String(t).length, 0);
    parts.push('CURRENT FILES' + (Object.keys(files).length ? '' : ': none yet'));
    for (const [n, t] of Object.entries(files)) parts.push(`--- ${n}${isTb(n) ? ' (testbench)' : ''} ---\n` + (total > 90000 ? String(t).slice(0, Math.floor(90000 / Object.keys(files).length)) + '\n(cut)' : t));
    const kind = cfg.kind === 'chip' ? 'full chip with pads' : cfg.kind === 'mine' ? 'full chip, own top' : 'core block';
    parts.push(`SETTINGS: top module ${cfg.top || '(none)'}, clock ${cfg.clock || 'none'}, period ${cfg.period} ns, process ${cfg.pdk}, build: ${kind}`);
    if ((cfg.extra || '').trim()) parts.push('EXTRA LIBRELANE SETTINGS: ' + String(cfg.extra).replace(/\s+/g, ' ').slice(0, 600));
    const issues = check(cfg); if (issues.length) parts.push('THE TOOL\'S FINDINGS BEFORE ANY RUN:\n' + issues.map(i => `- ${i.level}: ${i.text}`).join('\n'));
    parts.push('TOOLS: ' + (extra.ready ? 'simulation and build are available' : 'the chip tools are NOT set up on this PC yet: you can write the files, but simulate / check / build cannot run until the user presses Set up. Say so and end with NEXT: ask.'));
    return parts.join('\n\n');
  }
  // the wide wires of the direct pins of a full chip: what the build drew from each pad to its analog block
  function directList(job) { return Object.entries((job && job.direct) || {}).map(([pin, w]) => ({ pin, width: +w.width_um, length: +w.length_um, ohm: +w.ohm, wanted: +w.wanted_um || 0 })); }
  function directText(job) { const l = directList(job); return l.length ? 'Direct pins (pad to block, wide wire): ' + l.map(w => `${w.pin} ${w.width} um wide${w.wanted ? ` (no room for ${w.wanted} um)` : ''}, ${w.length} um long, ${w.ohm} ohm`).join('; ') : ''; }
  function directRows(job) {
    const l = directList(job); if (!l.length) return '';
    return `<details style="margin-top:8px" open><summary class="small muted">Direct pins: ${l.length} wide wires from the pads to the analog blocks</summary><table class="pt" style="max-width:420px"><tr><th>Pin</th><th class="num">Width</th><th class="num">Length</th><th class="num">Resistance</th></tr>${l.map(w => `<tr><td><code>${esc(w.pin)}</code></td><td class="num">${w.width} µm${w.wanted ? ` <span class="muted">(no room for ${w.wanted})</span>` : ''}</td><td class="num">${w.length} µm</td><td class="num">${w.ohm} Ω</td></tr>`).join('')}</table><div class="note">A wire is twice as wide as the pin of its block (2 to 10 µm), and narrower where there is no room. For a lower resistance, make the pin wider with <code>* wide:</code> and put the block near its pad.</div></details>`;
  }
  // a simulation or build result as text for the assistant
  function resultText(kind, r, job) {
    if (kind === 'sim') { const v = verdict(r); return `SIMULATION RESULT: ${v.text}\n--- output ---\n${String(r.output || '(nothing printed)').slice(-6000)}`; }
    const s = summary(job.metrics, job), cells = Object.entries(job.cells || {}).sort((a, b) => b[1] - a[1]).slice(0, 12).map(c => c[0] + ' x' + c[1]).join(', ');
    if (job.state === 'failed' && s.foundryDrc && s.clean) return `FULL CHIP BUILD FINISHED in ${job.seconds} s. The GDS is written. ${s.notes[0]} All other checks are clean (LVS, antenna, density, timing).`;
    if (job.state !== 'done') return `${job.to ? 'CHECK' : 'BUILD'} FAILED (${job.state}) after ${job.seconds} s at step ${job.step || '?'}.\n--- errors ---\n${String(job.error || '').slice(-3500) || '(no error text)'}\n--- last log lines ---\n${String(job.log || '').slice(-1500)}`;
    const f = [`cells ${s.cells}`, s.cellArea != null ? `cell area ${s.cellArea.toFixed(0)} um2` : '', s.w ? `die ${s.w.toFixed(0)} x ${s.h.toFixed(0)} um` : '', job.pads ? `${job.pads} pads` : '', s.fmax ? `fastest clock ${s.fmax.toFixed(1)} MHz` : '', s.setup != null ? `setup slack ${s.setup.toFixed(2)} ns` : '', s.hold != null ? `hold slack ${s.hold.toFixed(2)} ns` : '', s.power != null ? `power ${(s.power * 1e6).toFixed(1)} uW` : ''].filter(Boolean).join(', ');
    const chk = [['Magic DRC', s.drc], ['KLayout DRC', s.kdrc], ['LVS', s.lvs], ['antenna', s.antenna], ['KLayout antenna', s.kantenna], ['density', s.density], ['routing', s.routeDrc]].filter(c => c[1] != null).map(c => `${c[0]} ${c[1]}`).join(', ');
    return `${job.to ? 'CHECK (synthesis only)' : job.full ? 'FULL CHIP BUILD' : 'BUILD'} FINISHED in ${job.seconds} s.\nFigures: ${f}\n${chk ? 'Error counts: ' + chk + '\n' : ''}${s.problems.length ? 'Problems:\n' + s.problems.map(p => '- ' + p).join('\n') : job.to ? '' : 'All checks that ran are clean.'}${s.clean && s.notes ? '\n' + s.notes.join(' ') : ''}${cells ? '\nCells used: ' + cells : ''}${directText(job) ? '\n' + directText(job) : ''}${(job.warnings || []).length ? '\nFlow warnings: ' + job.warnings.slice(0, 6).join(' | ').slice(0, 900) : ''}`;
  }
  // the conversation as one text: the last turns, file blocks left out of older answers (the files are given as they are now)
  function transcript(chat, max = 14) {
    return chat.slice(-max).map(m => (m.role === 'user' ? 'USER' : m.role === 'tool' ? 'TOOL RESULT' : 'ASSISTANT') + ':\n' + String(m.text).slice(0, m.role === 'tool' ? 7000 : 3000)).join('\n\n');
  }

  // ---------- the workspace ----------
  function open(root, P) {
    const esc = P.esc, saved = P.settings('chip');
    const cfg = Object.assign({ files: null, name: '', top: '', clock: '', period: 20, pdk: 'sky130A', util: 40, die: '', last: '', kind: 'core', drive: 16, chat: [], chatAuto: true, magicDrc: false, ownRoot: '', ownPdk: '', ownScl: '', ownPad: '', folder: '', extra: '', blocks: [], mode: 'digital', analog: {} }, saved);
    if (!cfg.analog || typeof cfg.analog !== 'object') cfg.analog = {};
    if (!cfg.files || !Object.keys(cfg.files).length) { const s = SAMPLES.counter; cfg.files = JSON.parse(JSON.stringify(s.files)); cfg.top = s.name; cfg.clock = 'clk'; }
    let cur = Object.keys(cfg.files)[0], st = null, job = null, timer = 0, closed = false, png = '', pngFor = '', runsList = [], viewer = null, simBusy = false, chatBusy = null, chatNote = '';
    const base = (typeof AI !== 'undefined' && AI.websiteLocalOrigin) || '';
    const $ = s => root.querySelector(s);
    let viaPhone = false;                                     // no chip tools here: the paired PC does it (js/chiplink.js)
    async function api(op, body) {
      const link = typeof ChipLink !== 'undefined' && ChipLink.paired(); if (viaPhone && link) return ChipLink.call(op, body || {});
      try { return await apiHere(op, body); } catch (e) { if (!e.offline || !link) throw e; viaPhone = true; return ChipLink.call(op, body || {}); }
    }
    async function apiHere(op, body) {
      let r;
      try { r = await fetch(base + '/api/chip-tools/' + op, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CircuitPilot-App': '1' }, body: JSON.stringify(body || {}) }); }
      catch (e) { const er = new Error(window.PCBgoAndroid ? 'Simulation, layout and building run on a PC, not on a phone. Save the project with ⌥ GitHub and open it in the CircuitPilot Windows app.' : 'The chip tools run on your PC: start the CircuitPilot Windows app on this PC (or python server.py), then try again.'); er.offline = true; throw er; }
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { const er = new Error(j.error || 'The chip tools need the CircuitPilot app on this PC.'); er.offline = r.status === 404 || r.status === 405 || r.status === 501; throw er; }
      return j;
    }
    const save = () => P.saveSettings('chip', cfg);
    const fmt = (v, d = 2) => v == null ? '–' : (+v).toFixed(d);

    // ---------- one process for the whole chip: library, simulation, analog layout, logic, pads and seal ring ----------
    // a process brought in from the files of a foundry kit ("Add a process"): everything about it stays on this PC
    let imported = [], importedAsked = false, pdkBox = false, pdkScan = null, pdkBusy = '', pdkModels = null;
    const pdkIn = { name: '', folders: '', pads: '', bond: '', seal: '', models: '', supply: '1.2', drc: '', lvs: '' };
    const padKey = () => cfg.pdk === 'own' ? (cfg.ownImp || 'own') : cfg.pdk;
    const loadPads = id => id ? apiHere('pdk_pads', { name: id }).then(r => { addPads(id, r.pads); drawDesign(); }).catch(() => {}) : Promise.resolve();
    const base1 = p => String(p).split(/[\\/]/).pop();
    function ownNote() { const m = imported.find(x => x.id === cfg.ownImp); if (!m) return '';
      return `<div class="note"><b>${esc(m.id)}</b>: ${m.supply} V, rows ${m.row_height} µm high, ${m.routing_layers} metal layers, ${m.corners} timing corners.${m.gds ? '' : ' No layout file is written (no cell GDS or no layer map): the build ends with a routed design (DEF and netlist).'}${m.wire_rc ? '' : ' Wire delays are not counted (the technology LEF has no resistance and capacitance).'} Layout checks (DRC, LVS) are not run here on this process: run your foundry's sign-off decks on the result. ${m.chip ? `Full chip: with its IO pads${m.bond ? ', bond pads' : ''}${m.seal ? ' and the seal ring' : ' (no seal ring was given)'}.` : 'Build: Core block (no IO library was given).'}</div>`; }
    function pdkForm() {
      const r = pdkScan, list = (k, label) => r && r.found && r.found[k].length ? `<details style="margin:2px 0"><summary class="small">${r.found[k].length} ${label}</summary><div class="small muted" style="word-break:break-all">${r.found[k].slice(0, 40).map(x => esc(base1(x))).join(' · ')}${r.found[k].length > 40 ? ' …' : ''}</div></details>` : '';
      const sm = r && r.summary || {}, M = pdkModels;
      return `<div class="card" id="cpPdkBox" style="margin:0 0 10px"><h3>Add a process</h3>
        <p class="small muted" style="margin:0 0 8px">Point at the files your foundry kit ships. ChipPilot reads them on this PC and writes a small settings folder; the kit is not copied, not uploaded and not shown to the AI assistant.</p>
        <div class="field"><label>Name</label><input id="cpPdkName" placeholder="my65" value="${esc(pdkIn.name)}" spellcheck="false"></div>
        <b class="small">1 · Standard cells (digital)</b>
        <div class="field"><label>Folders or files, one per line: timing libraries (.lib), technology LEF, cell LEF, cell GDS, stream-out layer map</label><textarea id="cpPdkFolders" rows="3" spellcheck="false" placeholder="D:\\kit\\stdcells\\lib&#10;D:\\kit\\stdcells\\lef&#10;D:\\kit\\stdcells\\gds">${esc(pdkIn.folders)}</textarea></div>
        <div class="row" style="gap:6px"><button id="cpPdkScan"${pdkBusy ? ' disabled' : ''}>${pdkBusy === 'scan' ? 'Reading…' : 'Read the files'}</button><button id="cpPdkSave" class="primary"${r && r.ok && !pdkBusy ? '' : ' disabled'}>${pdkBusy === 'save' ? 'Saving…' : 'Add this process'}</button></div>
        ${r ? `<div style="margin-top:8px">${(r.problems || []).map(x => `<div class="note" style="border-left:3px solid #d33">${esc(x)}</div>`).join('')}
          ${r.ok ? `<div class="small"><b>${sm.cells}</b> cells (${sm.flip_flops} flip-flops, ${sm.buffers} buffers, ${sm.fillers} fillers), <b>${sm.routing_layers}</b> metal layers, <b>${sm.corners}</b> timing corners, ${sm.supply} V, rows ${sm.row_height} µm. ${sm.excluded} cells are left out (marked not to use, without a layout, scan or clock-gating cells).</div>` : ''}
          ${list('libs', 'timing libraries')}${list('tech_lefs', 'technology LEFs')}${list('cell_lefs', 'cell LEFs')}${list('gds', 'cell GDS files')}${list('maps', 'layer maps')}${list('verilog', 'Verilog models')}
          ${r.ok && r.found.tech_lefs.length > 1 ? `<div class="field"><label>Technology LEF (your metal stack)</label><select id="cpPdkTech">${r.found.tech_lefs.map(x => `<option value="${esc(x)}"${x === r.settings.tech_lef ? ' selected' : ''}>${esc(base1(x))}</option>`).join('')}</select></div>` : ''}
          ${r.ok && r.found.maps.length > 1 ? `<div class="field"><label>Layer map for the layout file</label><select id="cpPdkMap">${r.found.maps.map(x => `<option value="${esc(x)}"${x === r.settings.map ? ' selected' : ''}>${esc(base1(x))}</option>`).join('')}</select></div>` : ''}
          ${r.ok && sm.taps ? `<div class="field"><label>Distance between well taps, µm</label><input id="cpPdkTap" type="number" step="1" min="2" value="${r.settings.tap_distance}"></div>` : ''}
          ${(r.notes || []).map(x => `<div class="note">${esc(x)}</div>`).join('')}</div>` : ''}
        <b class="small" style="display:block;margin-top:10px">2 · IO pads, bond pad, seal ring (for a full chip), optional</b>
        <div class="field"><label>Folders of the IO library, one per line: LEF, GDS, timing libraries</label><textarea id="cpPdkPads" rows="2" spellcheck="false" placeholder="D:\\kit\\io\\lef&#10;D:\\kit\\io\\gds">${esc(pdkIn.pads)}</textarea></div>
        <div class="field"><label>Folder of the bond pad cell (LEF and GDS); empty if the IO cells carry their bond pad</label><input id="cpPdkBond" value="${esc(pdkIn.bond)}" spellcheck="false"></div>
        <div class="field"><label>Seal ring: the ready GDS file (the chip is made its size)</label><input id="cpPdkSeal" value="${esc(pdkIn.seal)}" spellcheck="false"></div>
        ${r && r.pads ? padForm(r.pads) : '<div class="small muted">Press Read the files again after filling these in.</div>'}
        <b class="small" style="display:block;margin-top:10px">3 · Device models (analog), optional</b>
        <div class="field"><label>Model library for the simulator (HSPICE format, the file with the corner sections)</label><input id="cpPdkModels" placeholder="D:\\kit\\models\\hspice\\models.l" value="${esc(pdkIn.models)}" spellcheck="false"></div>
        <div class="row" style="gap:6px"><button id="cpPdkRead"${pdkBusy ? ' disabled' : ''}>${pdkBusy === 'models' ? 'Reading…' : 'Read the models'}</button></div>
        ${M ? (M.spectre ? '<div class="note" style="border-left:3px solid #d33">This is a Spectre model file. The built-in simulator reads the HSPICE form of the models: point at that one.</div>' : `<div style="margin-top:6px">
          <div class="small">${M.sections.length} corner sections, ${M.devices.length} devices found. Choose the section of each corner and tick the devices to use.</div>
          <div class="row" style="gap:6px;flex-wrap:wrap">${['tt', 'ss', 'ff', 'sf', 'fs'].map(c => `<label class="small">${c} <select data-pc="${c}"><option value="">–</option>${M.sections.map(x => `<option${(M.pick[c] || '') === x ? ' selected' : ''}>${esc(x)}</option>`).join('')}</select></label>`).join('')}
            <label class="small">Supply, V <input id="cpPdkSupply" type="number" step="0.05" style="width:70px" value="${esc(pdkIn.supply)}"></label></div>
          <div style="max-height:180px;overflow:auto;border:1px solid var(--line,#ccc);border-radius:6px;padding:4px;margin:6px 0">${M.devices.map((d, i) => `<label class="small" style="display:flex;gap:6px;align-items:center"><input type="checkbox" data-pd="${i}"${d.on ? ' checked' : ''}> <span style="min-width:150px">${esc(d.name)}</span>
            <select data-pt="${i}">${['nmos', 'pmos', 'res', 'cap', 'diode', 'other'].map(t => `<option${t === d.type ? ' selected' : ''}>${t}</option>`).join('')}</select></label>`).join('')}</div>
          <div class="field"><label>Calibre DRC rule file (optional; path on the machine that runs Calibre)</label><input id="cpPdkDrc" value="${esc(pdkIn.drc)}" spellcheck="false"></div>
          <div class="field"><label>Calibre LVS rule file (optional)</label><input id="cpPdkLvs" value="${esc(pdkIn.lvs)}" spellcheck="false"></div>
          <button id="cpPdkAnalog"${pdkBusy ? ' disabled' : ''}>Save the analog setup</button> <span class="small muted">It then shows in the Analog tab's process list under the same name.</span></div>`) : ''}
        <div class="small" id="cpPdkMsg" style="margin-top:6px"></div></div>`;
    }
    function padForm(q) { const p = q.pads || {}, R = p.roles || {}, pin = p.pin || {}, tie = k => Object.entries((p.ties || {})[k] || {}).map(([a, b]) => a + '=' + b).join(' ');
      const sel = (k, label) => `<label class="small" style="display:flex;gap:6px;align-items:center;margin:2px 0"><span style="min-width:120px">${label}</span><select data-pr="${k}" style="flex:1;min-width:0"><option value="">–</option>${(p.cells || []).map(c => `<option${c === R[k] ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select></label>`;
      const inp = (k, label, v, w) => `<label class="small" style="display:flex;gap:6px;align-items:center;margin:2px 0"><span style="min-width:120px">${label}</span><input data-pp="${k}" value="${esc(v == null ? '' : v)}" style="flex:1;min-width:0;${w || ''}" spellcheck="false"></label>`;
      return `<div style="margin-top:6px">${(q.problems || []).map(x => `<div class="note" style="border-left:3px solid #d33">${esc(x)}</div>`).join('')}
        <div class="small">${(p.cells || []).length} IO cells, ${(p.fillers || []).length} fillers${p.corner ? ', a corner cell' : ''}${p.bond && p.bond.name ? `, bond pad ${p.bond.w} × ${p.bond.h} µm` : ''}${p.seal_size ? `, seal ring ${p.seal_size[0]} × ${p.seal_size[1]} µm` : ''}. Check every choice below against your IO library's documents.</div>
        ${sel('in', 'Input pad')}${sel('out', 'Output pad')}${sel('analog', 'Analog pad')}${sel('vdd', 'Core supply pad')}${sel('vss', 'Core ground pad')}${sel('iovdd', 'IO supply pad')}${sel('iovss', 'IO ground pad')}
        ${inp('pin.pad', 'Pin to the bond pad', pin.pad)}${inp('pin.toCore', 'Input pad → core', pin.toCore)}${inp('pin.fromCore', 'Core → output pad', pin.fromCore)}${R.analog ? inp('pin.analog', 'Analog pad → core', pin.analog) : ''}
        ${inp('ties.in', 'Input pad: tied pins', tie('in'))}${inp('ties.out', 'Output pad: tied pins', tie('out'))}<div class="small muted">Tied pins as NAME=0 or NAME=1 with spaces between, for example OEN=0 PE=0.</div>
        ${p.bond && p.bond.name ? inp('bond_offset', 'Bond pad offset x, y (µm)', p.bond.offset.join(', ')) : ''}${inp('edge', 'Die edge to IO cells (µm)', p.edge)}
        ${(q.notes || []).map(x => `<div class="note">${esc(x)}</div>`).join('')}</div>`; }
    const lines = x => x.split(/\r?\n/).map(y => y.trim()).filter(Boolean);
    const pdkBody = () => ({ name: pdkIn.name.trim(), folders: lines(pdkIn.folders), choices: pdkScan && pdkScan.choices || {}, pad_folders: lines(pdkIn.pads), bond_folders: lines(pdkIn.bond), seal: pdkIn.seal.trim(), pad_choices: pdkScan && pdkScan.padChoices || {} });
    async function pdkClick(t) {
      const msg = x => { const m = $('#cpPdkMsg'); if (m) m.textContent = x; }, run = async (busy, fn) => { pdkBusy = busy; drawDesign(); try { await fn(); } catch (e) { pdkBusy = ''; drawDesign(); msg(e.message); return; } pdkBusy = ''; drawDesign(); };
      if (t.id === 'cpPdkAdd') { pdkBox = !pdkBox; drawDesign(); return true; }
      if (t.id === 'cpPdkDel') { if (!confirm(`Remove the process "${cfg.ownImp}" from ChipPilot? The foundry files are not touched.`)) return true; await run('del', async () => { await apiHere('pdk_remove', { name: cfg.ownImp }); imported = imported.filter(m => m.id !== cfg.ownImp); cfg.ownImp = ''; save(); }); return true; }
      if (t.id === 'cpPdkScan') { const keep = pdkScan && pdkScan.choices || {}, keepP = pdkScan && pdkScan.padChoices || {}; await run('scan', async () => { pdkScan = await apiHere('pdk_scan', Object.assign(pdkBody(), { choices: keep, pad_choices: keepP })); pdkScan.choices = keep; pdkScan.padChoices = keepP; }); return true; }
      if (t.id === 'cpPdkSave') { if (!/^[A-Za-z][\w.-]{1,40}$/.test(pdkIn.name.trim())) { msg('Give the process a short name without spaces, for example my65.'); return true; }
        await run('save', async () => { const r = await apiHere('pdk_import', pdkBody()); imported = (await apiHere('pdk_list')).items || []; cfg.ownImp = r.name; if (!r.summary.chip) cfg.kind = 'core'; pdkBox = false; save(); await loadPads(r.name); P.toast(`The process ${r.name} is ready${r.summary.chip ? ', with its pad ring' : ''}. Build a ${r.summary.chip ? 'core block or a full chip' : 'core block'} with it.`, 7000); }); return true; }
      if (t.id === 'cpPdkRead') { await run('models', async () => { const m = await apiHere('pdk_models', { file: pdkIn.models.trim() }); m.pick = {}; for (const c of ['tt', 'ss', 'ff', 'sf', 'fs']) m.pick[c] = m.sections.find(x => new RegExp('^' + c + '(_|$|[a-z]*$)', 'i').test(x)) || m.sections.find(x => x.toLowerCase().includes(c)) || ''; for (const d of m.devices) d.on = d.prefix === 'X' && d.type !== 'other'; pdkModels = m; }); return true; }
      if (t.id === 'cpPdkAnalog') { if (!/^[A-Za-z][\w.-]{1,40}$/.test(pdkIn.name.trim())) { msg('Give the process a name first (at the top).'); return true; }
        await run('analog', async () => { const M = pdkModels, corners = {}; for (const [c, x] of Object.entries(M.pick)) if (x) corners[c] = x;
          const r = await apiHere('pdk_analog', { name: pdkIn.name.trim(), supply: +pdkIn.supply || 1.2, models: M.file, corners, devices: M.devices.filter(d => d.on), checks: { drc: pdkIn.drc.trim(), lvs: pdkIn.lvs.trim() } });
          st = null; P.toast(`Analog setup saved: ${r.devices} devices, ${r.corners} corners. Choose ${r.id} in the Analog tab.`, 8000); }); return true; }
      return false;
    }
    function pdkChange(t) {
      const m = { cpPdkName: 'name', cpPdkFolders: 'folders', cpPdkPads: 'pads', cpPdkBond: 'bond', cpPdkSeal: 'seal', cpPdkModels: 'models', cpPdkSupply: 'supply', cpPdkDrc: 'drc', cpPdkLvs: 'lvs' }[t.id]; if (m) { pdkIn[m] = t.value; return true; }
      if (t.id === 'cpOwnImp') { cfg.ownImp = t.value; const im = imported.find(x => x.id === cfg.ownImp); if (cfg.ownImp && !(im && im.chip)) cfg.kind = 'core'; save(); drawDesign(); if ($('#cpKind')) $('#cpKind').value = cfg.kind; loadPads(cfg.ownImp); return true; }
      if ((t.dataset.pr || t.dataset.pp) && pdkScan) { const c = pdkScan.padChoices = pdkScan.padChoices || {}, P0 = (pdkScan.pads || {}).pads || {};
        if (t.dataset.pr) c[t.dataset.pr] = t.value;
        else { const k = t.dataset.pp, v = t.value.trim();
          if (k.startsWith('pin.')) c.pin = Object.assign({}, P0.pin, c.pin, { [k.slice(4)]: v });
          else if (k.startsWith('ties.')) { const o = {}; for (const x of v.split(/[\s,]+/)) { const mm = /^(\w+)=([01])$/.exec(x); if (mm) o[mm[1]] = +mm[2]; } c.ties = Object.assign({}, P0.ties, c.ties, { [k.slice(5)]: o }); }
          else if (k === 'bond_offset') { const n = v.split(/[\s,]+/).map(Number); if (n.length === 2 && n.every(isFinite)) c.bond_offset = n; }
          else if (k === 'edge' && +v > 0) c.edge = +v; }
        $('#cpPdkScan').click(); return true; }
      const ch = { cpPdkTech: 'tech_lef', cpPdkMap: 'map', cpPdkTap: 'tap_distance' }[t.id]; if (ch && pdkScan) { pdkScan.choices = Object.assign(pdkScan.choices || {}, { [ch]: t.id === 'cpPdkTap' ? +t.value : t.value }); if (t.id !== 'cpPdkTap') $('#cpPdkScan').click(); else pdkScan.settings.tap_distance = +t.value; return true; }
      if (t.dataset.pc && pdkModels) { pdkModels.pick[t.dataset.pc] = t.value; return true; }
      if (t.dataset.pd && pdkModels) { pdkModels.devices[+t.dataset.pd].on = t.checked; return true; }
      if (t.dataset.pt && pdkModels) { pdkModels.devices[+t.dataset.pt].type = t.value; return true; }
      return false;
    }
    const procList = () => ((st && st.processes) || []).filter(p => !(p.broken || []).length), procName = id => PDK_NAMES[id] || (procList().find(p => p.id === id) || {}).name || (id === 'own' ? 'My own process (folder)' : id);
    const chosen = () => !!(cfg.pdkSet || cfg.last || (cfg.analog && (cfg.analog.last || cfg.analog.lay)));
    const FACTS = { sky130A: ['1.8 V, thick oxide 5 V', '0.15 µm'], gf180mcuD: ['3.3 V, thick oxide 6 V', '0.28 µm'], 'ihp-sg13g2': ['1.2 V, thick oxide 3.3 V', '0.13 µm'] };
    function chooseProcess(id, quiet) {
      if (!id) return; const before = cfg.analog && cfg.analog.process || 'ihp-sg13g2', isPdk = !!PDK_NAMES[id];
      if (isPdk) { if (cfg.kind === 'chip' && !PADS[id]) { cfg.kind = 'core'; $('#cpKind').value = 'core'; P.toast(`${PDK_NAMES[id]} has no pad ring here yet: the build is a core block.`, 7000); } cfg.pdk = id; } else if (id === 'own') cfg.pdk = 'own';
      cfg.pdkSet = true; const old = (cfg.blocks || []).filter(b => b.process && b.process !== id); if (old.length) { cfg.blocks = cfg.blocks.filter(b => !old.includes(b)); if (!quiet) P.toast(`${old.map(b => b.name).join(', ')}: this layout belongs to another process and was taken out. Draw it again in Analog.`, 9000); drawBlocks(); }
      cfg.analog = cfg.analog || {}; if (id !== 'own') { if (analogUi) analogUi.setProcess(id, before); else if (before !== id) { cfg.analog.from = cfg.analog.from || before; cfg.analog.process = id; } }
      if ($('#cpPdk')) $('#cpPdk').value = cfg.pdk; save(); drawChooser(); drawDesign(); drawCadence();
    }
    function drawChooser() {
      for (const b of root.querySelectorAll('.cp-proc')) b.innerHTML = `<div class="card" style="padding:8px 10px;display:flex;align-items:center;gap:8px"><div style="flex:1;min-width:0"><div class="small muted">Process${chosen() ? '' : ' · not chosen yet'}</div><b>${esc(procName(cfg.analog && cfg.mode === 'analog' && cfg.analog.process || cfg.pdk))}</b></div><button class="small" data-cpchoose="open">Change</button></div>`;
      for (const b of root.querySelectorAll('.cp-choose')) {
        if (chosen() && !cfg.choosing) { b.innerHTML = ''; continue; }
        const own = procList().filter(p => p.private);
        b.innerHTML = `<div class="card" data-chooser="1"><h3>First: choose the process</h3><div class="note">The factory process of the whole chip. The library, the simulation, the analog layout, the logic, the pads and the seal ring all follow it.</div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:8px;margin-top:8px">${Object.keys(PDK_NAMES).map(k => `<button data-cppick="${k}" style="text-align:left;padding:10px;white-space:normal;line-height:1.45${chosen() && k === cfg.pdk ? ';border-color:var(--accent)' : ''}"><b>${esc(PDK_NAMES[k])}</b><br><span class="small muted">${FACTS[k][0]}<br>shortest channel ${FACTS[k][1]}<br>${PADS[k] ? '✓ analog and logic, up to the chip with pads and seal ring' : '✓ analog blocks and logic core; no pad ring yet'}</span></button>`).join('')}
          ${own.map(p => `<button data-cppick="${esc(p.id)}" style="text-align:left;padding:10px;white-space:normal;line-height:1.45"><b>${esc(p.name)}</b><br><span class="small muted">private, only on this PC<br>${p.layout ? '✓ analog simulation and layout' : '✓ analog simulation'}</span></button>`).join('')}
          <button data-cppick="own" style="text-align:left;padding:10px;white-space:normal;line-height:1.45"><b>Another process…</b><br><span class="small muted">your own PDK folder for the logic, a profile file for the analog side</span></button></div>${chosen() ? '<div style="margin-top:8px"><button class="small" data-cpchoose="close">Keep the present one</button></div>' : ''}</div>`;
      }
    }
    const modeHtml = m => `<div class="cp-proc"></div><div class="seg" style="margin-bottom:10px">${[['digital', 'Digital: Verilog to GDS'], ['analog', 'Analog: SPICE']].map(([k, n]) => `<button data-cpmode="${k}" class="${k === m ? 'on' : ''}" style="flex:1">${n}</button>`).join('')}</div><button data-cptour class="small" style="width:100%;margin-bottom:10px" title="A walk through everything ChipPilot can do. About two minutes.">▶ Tour: what ChipPilot can do</button>`;
    let analogUi = null;
    root.innerHTML = `<div class="pilot-side" id="cpSideD">${modeHtml('digital')}
      <div class="card"><h3>Design</h3>
        <div class="field"><label>Start from</label><select id="cpSample"><option value="">an example…</option><optgroup label="Complete examples">${Object.entries(SAMPLES).map(([k, s]) => `<option value="${k}">${esc(s.label || s.name)}</option>`).join('')}</optgroup>${DLIB ? DLIB.FAMILIES.map(f => `<optgroup label="${esc(f)}">${DLIB.BLOCKS.filter(b => b.family === f).map(b => `<option value="lib:${b.id}">${esc(b.label)}</option>`).join('')}</optgroup>`).join('') : ''}</select></div>
        <div class="field"><label>Add a block to this design</label><select id="cpAddBlock"><option value="">from the library…</option>${DLIB ? DLIB.FAMILIES.map(f => `<optgroup label="${esc(f)}">${DLIB.BLOCKS.filter(b => b.family === f).map(b => `<option value="${b.id}">${esc(b.label)}</option>`).join('')}</optgroup>`).join('') : ''}</select></div>
        <div class="note" id="cpAbout">${esc(cfg.about || '')}</div>
        <div class="field"><label>Top module</label><select id="cpTop"></select></div>
        <div class="field"><label>Clock input</label><select id="cpClock"></select></div>
        <div class="field"><label>Clock period (ns)</label><input id="cpPeriod" type="number" min="0.5" step="0.5" value="${esc(cfg.period)}"></div>
        <div class="note" id="cpFreq"></div>
        <div class="field" title="Inputs that are clocks beside the first one, each with its period in ns. They count as not related to each other: the timing check leaves the paths between them out, and Check the clocks looks at them."><label>More clocks</label><input id="cpClocks" placeholder="clk_b 50, clk_c 100" value="${esc(cfg.clocks || '')}" spellcheck="false"></div>
        <div style="margin:4px 0"><button id="cpCdc" title="Which clock each flip-flop runs on, and whether every signal that goes from one clock to another passes a synchronizer">Check the clocks</button></div>
        <div id="cpCdcOut"></div>
      </div>
      <div class="card"><h3>Process and size</h3>
        <div class="field"><label>Build</label><select id="cpKind"><option value="core"${cfg.kind === 'core' ? ' selected' : ''}>Core block (no pads)</option><option value="chip"${cfg.kind === 'chip' ? ' selected' : ''}>Full chip: pads, bond pads, seal ring</option><option value="mine"${cfg.kind === 'mine' ? ' selected' : ''}>Full chip, my own top with pads</option></select></div>
        <div class="field"><label>Process</label><select id="cpPdk">${Object.entries(PDK_NAMES).map(([k, n]) => `<option value="${k}"${k === cfg.pdk ? ' selected' : ''}>${esc(n)}</option>`).join('')}<option value="own"${cfg.pdk === 'own' ? ' selected' : ''}>My own process (folder)…</option></select></div>
        <div id="cpOwn"></div>
        <div id="cpSize"></div>
        <div id="cpChipNote" class="note"></div>
      </div>
      <details class="card"${cfg.folder || cfg.extra || (cfg.blocks || []).length ? ' open' : ''}><summary style="cursor:pointer"><b class="small" style="text-transform:uppercase;letter-spacing:.06em;color:var(--muted)">Own cells, IO, seal ring, analog blocks</b></summary>
        <div class="field" style="margin-top:8px"><label>My files folder (on this PC)</label><input id="cpFolder" placeholder="D:\\chip\\my_ip" value="${esc(cfg.folder || '')}" spellcheck="false"></div>
        <div class="note">The flow sees this folder as <code>/user</code> (read only). Put your own cells, IO cells, seal ring script or analog blocks there.</div>
        <div class="small" style="margin:8px 0 4px"><b>Own blocks</b> (an analog block drawn in KLayout or Magic, a memory…)</div>
        <div id="cpBlocks"></div>
        <button id="cpAddBlock">+ Add a block</button>
        <div class="note">A block needs its layout (GDS) and its outline with pins (LEF), and a module of the same name in the Verilog: <code>(* blackbox *) module my_adc (inout vin, output [7:0] d); endmodule</code>. An <code>inout</code> port of the design becomes an analog pad in a full chip.</div>
        <div class="small" style="margin:8px 0 4px"><b>Extra LibreLane settings</b> (JSON)</div>
        <textarea id="cpExtra" spellcheck="false" placeholder='{ "KLAYOUT_SEALRING_SCRIPT": "/user/sealring.py", "EXTRA_LEFS": ["/user/my_cells.lef"] }' style="width:100%;height:74px;box-sizing:border-box;font:11px ui-monospace,Consolas,monospace">${esc(cfg.extra || '')}</textarea>
        <div class="note" id="cpExtraNote"></div>
      </details>
      <div class="card"><h3>Simulate</h3>
        <div style="display:flex;gap:6px;flex-wrap:wrap"><button id="cpSim">Run testbench</button><button id="cpSimG" title="The same testbench on the finished gates of the last build, with the cell delays of the layout where the simulator can use them">Run on the gates</button><button id="cpMkTb">Add a testbench</button></div>
        <div class="note" id="cpSimNote"></div>
      </div>
      <div class="card"><h3>Build</h3>
        <div id="cpIssues"></div>
        <div style="display:flex;gap:6px;flex-wrap:wrap"><button id="cpBuild" class="primary">Build GDS</button><button id="cpSynth" title="Stops after synthesis: checks the Verilog and counts the cells in under a minute">Check only</button><button id="cpCancel" class="hidden">Cancel</button></div>
        <label class="small" id="cpScanRow" style="display:block;margin:6px 0 2px" title="Every flip-flop becomes a scan flip-flop, joined into a chain. With it you can shift test patterns through finished chips to find the bad ones. New pins: scan_enable_0, scan_in_0."><input type="checkbox" id="cpScan"> Add a scan chain for testing (core block)</label>
        <label class="small" style="display:block;margin:6px 0 2px" title="Registers that have an enable get a gated clock: their clock stands still while they keep their value. It saves power in designs with many registers that change seldom."><input type="checkbox" id="cpGate"${cfg.clockGate ? ' checked' : ''}> Clock gating for registers with an enable</label>
        <label class="small" style="display:block;margin:6px 0 2px" title="The Verilog modules stay apart in the gates. The power report can then show each block. The chip gets a little larger, because the tools cannot simplify across the borders of a block."><input type="checkbox" id="cpKeep"${cfg.keepBlocks ? ' checked' : ''}> Keep the Verilog blocks apart (power per block)</label>
        <div class="note">Experimental. A build takes a few minutes for a small design. The first one also downloads the process files.</div>
      </div>
      <details class="card" id="cpCad"><summary style="cursor:pointer"><b class="small" style="text-transform:uppercase;letter-spacing:.06em;color:var(--muted)">Export: Cadence, Synopsys, Tiny Tapeout</b></summary><div id="cpCadBody"></div></details>
      <div class="card"><h3>Earlier builds</h3><div id="cpRuns" class="note">None yet.</div></div>
      <div id="cpLink"></div>
      <div class="card"><h3>Layout viewer</h3><button id="cpGds">Open a GDS file…</button><input id="cpGdsFile" type="file" accept=".gds,.gds2,.gdsii" class="hidden"><div class="note">Shows any GDS file from this computer, for example the result of Innovus or IC Compiler II. Nothing is uploaded. You can then check it with the layout rules of the chosen process.</div></div>
    </div>
    <div class="pilot-main" id="cpMainD"><div class="cp-choose"></div>
      <div id="cpSetup"></div>
      <div class="card" id="cpChatCard"><h3>AI assistant <span class="muted" style="text-transform:none;letter-spacing:0;font-weight:400" id="cpChatModel"></span></h3>
        <div id="cpChat" class="small" style="max-height:260px;overflow:auto"></div>
        <div style="display:flex;gap:6px;margin-top:6px;align-items:flex-end"><textarea id="cpAsk" rows="2" placeholder="Describe the chip, for example: a 4-digit BCD counter with enable and a carry output, 50 MHz. Or ask: why does the testbench fail?" style="flex:1;min-width:0;resize:vertical;font:13px system-ui,sans-serif"></textarea><button id="cpSend" class="primary">Send</button><button id="cpStop" class="hidden">Stop</button></div>
        <label class="small muted" style="display:block;margin-top:4px"><input type="checkbox" id="cpAuto"${cfg.chatAuto === false ? '' : ' checked'}> Let it simulate, fix and build by itself (it asks before a full chip build)</label>
      </div>
      <div class="card" style="padding-bottom:6px"><div class="tabs2" id="cpTabs"></div>
        <div id="cpBlk" class="hidden" style="overflow:auto;max-height:520px;border:1px solid var(--line);border-radius:6px;padding:8px;margin-bottom:6px;background:var(--panel2)"></div>
        <textarea id="cpCode" spellcheck="false" autocapitalize="off" autocomplete="off" style="width:100%;height:340px;box-sizing:border-box;font:12px/1.45 ui-monospace,Consolas,monospace;white-space:pre;tab-size:4;resize:vertical"></textarea>
        <div class="note" id="cpPorts"></div></div>
      <div id="cpSimOut"></div>
      <div id="cpRun"></div>
      <div id="cpAny"></div>
      <div id="cpOut"></div>
      <div class="card" id="cpBoard"></div>
      <div class="card" id="cpTape"></div>
    </div>
    <div class="pilot-side hidden" id="cpSideA"></div><div class="pilot-main hidden" id="cpMainA"></div>`;
    function setMode(m) {
      cfg.mode = m === 'analog' && typeof ChipAnalog !== 'undefined' ? 'analog' : 'digital'; save();
      const an = cfg.mode === 'analog';
      $('#cpSideD').classList.toggle('hidden', an); $('#cpMainD').classList.toggle('hidden', an); $('#cpSideA').classList.toggle('hidden', !an); $('#cpMainA').classList.toggle('hidden', !an);
      if (an && !analogUi) analogUi = ChipAnalog.mount({ side: $('#cpSideA'), main: $('#cpMainA'), P, api, status: () => st, refresh: async () => { try { st = await api('status'); } catch (e) { st = { offline: true, message: e.message }; } drawSetup(); }, modeHtml: modeHtml('analog'), a: cfg.analog, choose: chooseProcess, save, verilog: () => cfg.files, addVerilog: (n, x) => { cfg.files[n] = x; save(); drawTabs(); drawDesign(); },
        useBlock: (blk, pins) => {      // an analog block made here becomes an own block of the digital design
          cfg.blocks = (cfg.blocks || []).filter(b => b.name !== blk.name).concat([{ name: blk.name, gds: blk.gds, lef: blk.lef, spice: blk.spice, lib: blk.lib || '', inst: 'u_' + blk.name, x: 405, y: 405, rot: 'N', bw: blk.width, bh: blk.height, process: blk.process }]);
          const f = blk.name + '_block.v';
          cfg.files[f] = `// ${blk.name}: analog block made in ChipPilot (Analog mode). Its layout comes from the block's GDS and LEF.\n// Use it in your top module:  ${blk.name} u_${blk.name} (${pins.map(p => '.' + p + '(' + p + ')').join(', ')});\n// Connect its pins to inout ports of the top module: each becomes an analog pad in a full chip.\n(* blackbox *)\nmodule ${blk.name} (${pins.map(p => ((blk.digital || {})[p] || 'inout') + ' wire ' + p).join(', ')});\nendmodule\n`;
          save(); setMode('digital'); cur = f; drawTabs(); drawDesign(); drawBlocks(); const dt = root.querySelector('details.card'); if (dt) dt.open = true;
          P.toast(`${blk.name} is now a block of the digital design: see ${f} and "Own blocks".`, 8000);
        } });
      else if (an) { analogUi.status(); analogUi.redraw(); }
      drawChooser();
    }
    root.addEventListener('click', e => {
      const at = q => e.target.closest && e.target.closest(q), b = at('[data-cpmode]'), k = at('[data-cppick]'), c = at('[data-cpchoose]'); if (at('[data-cptour]')) return startTour(); if (b) setMode(b.dataset.cpmode);
      if (k) { cfg.choosing = false; chooseProcess(k.dataset.cppick); fetchProcess(k.dataset.cppick); if (k.dataset.cppick === 'own') P.toast('Give your PDK folder under Process and size (Digital). For the analog side see “Use another process…” in Analog.', 9000); }
      if (c) { cfg.choosing = c.dataset.cpchoose === 'open'; drawChooser(); if (cfg.choosing) { const q = root.querySelector((cfg.mode === 'analog' ? '#cpMainA' : '#cpMainD') + ' [data-chooser]'); if (q) q.scrollIntoView({ block: 'start' }); } }
    });

    function drawTabs() {
      $('#cpTabs').innerHTML = Object.keys(cfg.files).map(n => `<button data-f="${esc(n)}" class="${n === cur ? 'on' : ''}"${isTb(n) ? ' title="Testbench: simulated, not built into the chip"' : ''}>${isTb(n) ? '▶ ' : ''}${esc(n)}</button>`).join('') + `<button id="cpAdd" title="Add a Verilog file">+</button><button id="cpOpen" title="Load .v files from this computer">Open…</button>${Object.keys(cfg.files).length > 1 ? '<button id="cpDel" title="Remove this file">Remove</button>' : ''}<input id="cpFile" type="file" accept=".v,.sv,.vh,.svh,text/plain" multiple class="hidden">`;
      $('#cpCode').value = cfg.files[cur] || '';
      $('#cpTabs').insertAdjacentHTML('beforeend', `<button id="cpBlkBtn" class="${blkOn ? 'on' : ''}" title="The top module as blocks: analog blocks, logic and how they are connected">▦ Block diagram</button>`); drawBlk();
    }
    let blkOn = false;
    function drawBlk() {
      const box = $('#cpBlk'); if (!box) return; box.classList.toggle('hidden', !blkOn); if (!blkOn) return;
      const css = getComputedStyle(box), svg = blockSvg(Object.assign({}, cfg.files, { [cur]: $('#cpCode').value }), cfg.top, { ink: css.getPropertyValue('--strong').trim() || css.color, muted: css.getPropertyValue('--muted').trim() || '#888', accent: css.getPropertyValue('--accent').trim() || '#2563eb' });
      box.innerHTML = svg || '<div class="muted small">The block diagram shows the blocks that the top module is built from. This top module uses no other modules.</div>';
    }
    function drawDesign() {
      drawBoard();
      const mods = modules(designOnly(cfg.files));
      if (!mods.some(m => m.name === cfg.top)) cfg.top = (mods.find(m => m.top) || mods[0] || { name: '' }).name;
      $('#cpTop').innerHTML = mods.map(m => `<option${m.name === cfg.top ? ' selected' : ''}>${esc(m.name)}</option>`).join('') || '<option value="">(no module)</option>';
      const top = mods.find(m => m.name === cfg.top), ps = top ? top.ports : [];
      const ins = ps.filter(p => p.dir === 'input' && bits(p.width) === 1).map(p => p.name);
      if (cfg.clock && !ins.includes(cfg.clock)) cfg.clock = guessClock(ps);
      if (!cfg.clock && cfg.clock !== null) cfg.clock = guessClock(ps);
      $('#cpClock').innerHTML = `<option value="">none (no flip-flops)</option>` + ins.map(n => `<option${n === cfg.clock ? ' selected' : ''}>${esc(n)}</option>`).join('');
      const per = +cfg.period || 20;
      $('#cpFreq').textContent = cfg.clock ? `${(1000 / per).toFixed(per >= 10 ? 1 : 0)} MHz target` : '';
      const pins = ps.reduce((a, p) => a + bits(p.width), 0);
      $('#cpPorts').textContent = top ? `${top.name}: ${ps.length} ports, ${pins} pins (${ps.filter(p => p.dir === 'input').length} in, ${ps.filter(p => p.dir === 'output').length} out)` : '';
      // the process: built in, or the user's own folder
      $('#cpOwn').innerHTML = cfg.pdk === 'own' ? `<div class="field"><label>Which one</label><select id="cpOwnImp"><option value="">A ready folder for the open tools (below)</option>${imported.map(m => `<option value="${esc(m.id)}"${m.id === cfg.ownImp ? ' selected' : ''}${m.ready ? '' : ' disabled'}>${esc(m.id)} · ${m.supply} V, ${m.routing_layers} metal layers${m.ready ? '' : ' (its files have moved)'}</option>`).join('')}</select></div>
        <div class="row" style="gap:6px;margin:4px 0 8px"><button id="cpPdkAdd">${pdkBox ? 'Close' : 'Add a process from foundry files…'}</button>${cfg.ownImp ? '<button id="cpPdkDel" title="Forgets the settings. The foundry files are not touched.">Remove this process</button>' : ''}</div>
        ${pdkBox ? pdkForm() : ''}${cfg.ownImp ? ownNote() : `<div class="field"><label>Process folder (PDK root)</label><input id="cpOwnRoot" placeholder="D:\\pdks" value="${esc(cfg.ownRoot)}" spellcheck="false"></div>
        <div class="field"><label>Process name</label><input id="cpOwnPdk" placeholder="sky130A" value="${esc(cfg.ownPdk)}" spellcheck="false"></div>
        <div class="field"><label>Standard cell library</label><input id="cpOwnScl" placeholder="the process's default" value="${esc(cfg.ownScl)}" spellcheck="false"></div>
        <div class="field"><label>IO pad library</label><input id="cpOwnPad" placeholder="the process's default" value="${esc(cfg.ownPad)}" spellcheck="false"></div>
        <div class="note">The folder must hold the process as LibreLane expects it: <code>&lt;folder&gt;/&lt;name&gt;/libs.tech/librelane/config.tcl</code> and <code>libs.ref/&lt;library&gt;</code>.</div>`}` : '';
      if (cfg.pdk === 'own' && !importedAsked) { importedAsked = true; apiHere('pdk_list').then(r => { imported = r.items || []; if (cfg.ownImp && !imported.some(m => m.id === cfg.ownImp)) { cfg.ownImp = ''; save(); } drawDesign(); loadPads(cfg.ownImp); }).catch(() => {}); }
      const chipOpts = { pdk: padKey(), clock: cfg.clock || '', drive: cfg.drive, minDie: blockDie(cfg.blocks) }, chip = cfg.kind === 'chip' && top ? makeChip(top, chipOpts) : null;
      $('#cpSize').innerHTML = cfg.kind === 'chip' ? (PADS[padKey()] ? `<div class="field"><label>Output pad drive</label><select id="cpDrive">${PADS[padKey()].drives.map(d => `<option value="${d}"${d === +cfg.drive ? ' selected' : ''}>${d} mA</option>`).join('')}</select></div>
        <label class="small" style="display:block;margin:4px 0" title="Magic's rule check is a second opinion. On pad cells it can take more than an hour."><input type="checkbox" id="cpMagic"${cfg.magicDrc ? ' checked' : ''}> Also run Magic's rule check (slow)</label>` : '')
        : cfg.kind === 'mine' ? '' : `<div class="field"><label>Fill of the core (%)</label><input id="cpUtil" type="number" min="5" max="80" value="${esc(cfg.util)}"></div>
        <div class="field"><label>Fixed die, µm (w x h)</label><input id="cpDie" placeholder="automatic" value="${esc(cfg.die || '')}"></div>`;
      $('#cpChipNote').innerHTML = cfg.kind === 'chip' ? (chip && !chip.errors.length ? `<b>${chip.signals + chip.supplies} pads</b>: ${chip.signals - chip.analog} digital${chip.analog ? ', ' + chip.analog + ' analog' : ''}, ${chip.supplies} supply (core ${esc(PADS[padKey()].core)}, IO ${esc(PADS[padKey()].io)}). Die <b>${chip.die[0]} x ${chip.die[1]} µm</b> with a bond pad on every pad and a seal ring. The sign-off checks run: layout rules (KLayout, the foundry's deck), LVS, antenna, metal density. A full chip takes much longer than a core block. <a href="#" id="cpShowTop">Show chip_top.v</a>` : '')
        : cfg.kind === 'mine' ? 'Your top module instantiates the pad cells itself. Give the pad instance names per side in Extra LibreLane settings: <code>PAD_SOUTH</code>, <code>PAD_EAST</code>, <code>PAD_NORTH</code>, <code>PAD_WEST</code>, with <code>DIE_AREA</code>, <code>CORE_AREA</code> and <code>"FP_SIZING": "absolute"</code>. The process must define its pad library and seal ring.'
        : 'Lower fill gives the router more room. A very small design needs a low fill or a fixed die (for example 100 x 100) so that the power grid fits.';
      drawBlocks();
      let extraErr = ''; if ((cfg.extra || '').trim()) { try { const x = JSON.parse(cfg.extra); if (!x || typeof x !== 'object' || Array.isArray(x)) extraErr = 'The extra settings must be one JSON object: { "NAME": value }'; } catch (e) { extraErr = 'The extra settings are not valid JSON: ' + e.message; } }
      $('#cpExtraNote').textContent = extraErr || 'Any LibreLane variable. They win over what the tool sets.';
      const issues = check(cfg);
      if (chip) for (const e of chip.errors) issues.push({ level: 'error', text: e });
      for (const b of cfg.blocks || []) if (b.process && b.process !== cfg.pdk) issues.push({ level: 'error', text: `The block ${b.name} was drawn for ${procName(b.process)}, not for ${procName(cfg.pdk)}. Draw it again in Analog.` });
      if (cfg.pdk === 'own' && cfg.ownImp && cfg.kind === 'chip' && !PADS[cfg.ownImp]) issues.push({ level: 'error', text: 'This process was added without its IO pads. Add the IO library to it (Add a process, part 2), or set Build to Core block.' });
      if (cfg.pdk === 'own' && !cfg.ownImp && !(cfg.ownRoot && cfg.ownPdk)) issues.push({ level: 'error', text: 'Give the folder and the name of your own process.' });
      if (cfg.kind === 'mine' && !/PAD_SOUTH/.test(cfg.extra || '')) issues.push({ level: 'error', text: 'A chip with your own pads needs PAD_SOUTH, PAD_EAST, PAD_NORTH and PAD_WEST in Extra LibreLane settings.' });
      if (extraErr) issues.push({ level: 'error', text: extraErr });
      const mac = macros(cfg.blocks, cfg.kind === 'chip'); for (const e of mac.errors) issues.push({ level: 'error', text: e });
      if (Object.keys(mac.macros).length && !cfg.folder) issues.push({ level: 'error', text: 'Own blocks need "My files folder": the folder on this PC that holds their GDS and LEF files.' });
      $('#cpIssues').innerHTML = issues.map(i => `<div class="warnbox"${i.level === 'error' ? ' style="border-color:var(--bad)"' : ''}>${esc(i.text)}</div>`).join('');
      const busy = job && job.state === 'running', ready = st && st.ready, bad = issues.some(i => i.level === 'error');
      $('#cpBuild').disabled = $('#cpSynth').disabled = busy || !ready || bad;
      $('#cpCancel').classList.toggle('hidden', !busy); $('#cpScan').checked = !!cfg.scan && cfg.kind === 'core'; $('#cpScan').disabled = cfg.kind !== 'core'; $('#cpScanRow').style.opacity = cfg.kind === 'core' ? '' : '.5';
      const tb = benchOf(cfg.files, cfg.top);
      $('#cpSim').disabled = !tb || !ready || simBusy; $('#cpSimG').disabled = !tb || !ready || simBusy || !(job && job.state !== 'running' && (job.files || []).includes('netlist')); $('#cpSimG').classList.toggle('hidden', !tb); $('#cpMkTb').classList.toggle('hidden', !!tb || !top);
      $('#cpSimNote').textContent = tb ? `${tb.file} runs in Icarus Verilog. Print PASS or FAIL with $display; $dumpfile gives the waveforms.` : 'A testbench is a Verilog file named like ' + (cfg.top || 'design') + '_tb.v. It is simulated and never built into the chip.';
    }
    // the files of a process are downloaded once, when it is chosen
    async function fetchProcess(id) {
      if (!st || !st.ready || !/^(sky130A|gf180mcuD)$/.test(id)) return;
      let done = false; setTimeout(() => { if (!done) P.toast('Getting the files of this process (once, a few minutes). You can keep working; the first simulation waits for them.', 12000); }, 4000);
      try { await api('process_files', { process: id }); done = true; } catch (e) { done = true; P.toast(e.message, 12000); }
    }
    // ---------- exports for other tools: Cadence Genus and Innovus, Synopsys Design Compiler and IC Compiler II (chipcadence.js), Tiny Tapeout ----------
    const kitStore = 'cp.chip.cadence', kit = () => { try { return JSON.parse(localStorage.getItem(kitStore)) || {}; } catch (e) { return {}; } }, ownKit = () => cfg.pdk === 'own' || !!cfg.cadOwn;
    const FLOWS = { cadence: ['Cadence Genus and Innovus', 'Genus (synthesis) and Innovus (place and route)'], synopsys: ['Synopsys Design Compiler and IC Compiler II', 'Design Compiler (synthesis) and IC Compiler II (place and route)'], tt: ['Tiny Tapeout', ''] }, flow = () => FLOWS[cfg.cadFlow] ? cfg.cadFlow : 'cadence';
    function drawCadence() {
      const k = kit(), esc2 = v => esc(v == null ? '' : v), f = flow(), pick = `<div class="field" style="margin-top:8px"><label>Export for</label><select id="cpCadFlow">${Object.entries(FLOWS).map(([id, x]) => `<option value="${id}"${id === f ? ' selected' : ''}>${x[0]}</option>`).join('')}</select></div>`;
      if (f === 'tt') { const t = cfg.tt || {};
        $('#cpCadBody').innerHTML = `${pick}<div class="note">A low-cost way to get a small design made: it shares a chip with many others. Your design goes into their fixed frame of 8 inputs, 8 outputs, 8 pins that can be either, a clock and a reset. Tiny Tapeout builds the layout itself, from a GitHub repository.</div>
          ${[['title', 'Title', cfg.top || ''], ['author', 'Author', ''], ['description', 'What it does (one line)', '']].map(([id, l, ex]) => `<div class="field"><label>${l}</label><input data-tt="${id}" placeholder="${esc(ex)}" value="${esc2(t[id])}"></div>`).join('')}
          <button id="cpCadGo">Export for Tiny Tapeout</button><div class="note" id="cpCadNote"></div>`; return; }
      $('#cpCadBody').innerHTML = `${pick}<div class="note">Your design as scripts for ${FLOWS[f][1]}. They run on a machine with these tools and a licence, not here.</div>
        <label class="small" style="display:block;margin:8px 0"><input type="checkbox" id="cpCadOwn"${ownKit() ? ' checked' : ''}${cfg.pdk === 'own' ? ' disabled' : ''}> Use my own PDK (for example TSMC)</label>
        ${ownKit() ? `<div class="note">Paths as they are on that machine. They stay in this browser and are not saved with the project. Several entries: put a space between them.</div>${ChipCadence.FIELDS.filter(x => !x[4] || x[4] === f).filter(x => f !== 'synopsys' || !/^qrc/.test(x[0])).map(([id, label, ex, must]) => `<div class="field"><label>${esc(f === 'synopsys' && id === 'map' ? 'GDS layer map for IC Compiler II' : f === 'synopsys' && /^lib/.test(id) ? label.replace('(.lib)', '(.db or .lib)') : label)}${must ? '' : ' <span class="muted">(optional)</span>'}</label><input data-cadkit="${id}" placeholder="${esc(ex)}" value="${esc2(k[id])}" spellcheck="false"></div>`).join('')}` : `<div class="note">Process files of ${esc(PDK_NAMES[cfg.pdk] || cfg.pdk)} are filled in.</div>`}
        <button id="cpCadGo">Export for ${f === 'synopsys' ? 'Design Compiler and IC Compiler II' : 'Genus and Innovus'}</button><div class="note" id="cpCadNote"></div>`;
    }
    async function exportCadence() {
      const btn = $('#cpCadGo'), note = $('#cpCadNote'), f = flow(); btn.disabled = true;
      try {
        if (cur && $('#cpCode') && cfg.files[cur] != null && !$('#cpCode').classList.contains('hidden')) cfg.files[cur] = $('#cpCode').value;
        const get = async (name, kind) => Uint8Array.from(atob((await api('layout_file', { name, kind })).data), c => c.charCodeAt(0)), zip = (name, files) => P.download(name, makeZip(files), 'application/zip');
        if (f === 'tt') {
          const bad = check(cfg).filter(i => i.level === 'error'); if (bad.length) throw new Error(bad.map(i => i.text).join(' '));
          const r = tinyTapeout(cfg, Object.assign({ cells: job && job.metrics && job.core === cfg.top ? job.metrics.design__instance__count : 0 }, cfg.tt)); if (r.error) throw new Error(r.error);
          zip(r.top + '.zip', Object.fromEntries(Object.entries(r.files).map(([n, t]) => [r.top + '/' + n, t])));
          note.innerHTML = `Exported ${Object.keys(r.files).length} files as ${esc(r.top)}. Start with README.md.<br>Good to know:<br>${r.notes.map(x => '• ' + esc(x)).join('<br>')}`; return;
        }
        const r = await ChipCadence.design(cfg, { designOnly, modules, check, makeChip, macros, blockDie }, { kit: ownKit() ? kit() : null, get, flow: f }), dir = r.top + (f === 'synopsys' ? '-synopsys' : '-cadence');
        zip(dir + '.zip', Object.fromEntries(r.files.map(q => [dir + '/' + q.name, q.bytes || q.text])));
        note.innerHTML = `Exported ${r.files.length} files. Start with README.txt.<br>Good to know:<br>${r.notes.map(x => '• ' + esc(x)).join('<br>')}`;
      } catch (e) { note.textContent = e.message; } finally { btn.disabled = false; }
    }
    function drawSetup() {
      const box = $('#cpSetup');
      if (!st) { box.innerHTML = ''; return; }
      if (st.offline) { box.innerHTML = `<div class="card bad"><h3>Runs on your PC</h3><div>${esc(st.message)}</div><div class="note">You can use the library, write and keep the Verilog, view GDS files, put the chip on a circuit board and make its datasheet here; simulation and building need the CircuitPilot app on a Windows PC (or python server.py with Docker on Mac and Linux).</div></div><div id="cpPhone"></div>`; if (typeof ChipLink !== 'undefined') ChipLink.phoneCard($('#cpPhone'), P, () => { viaPhone = false; refresh(); }); return; }
      if (st.ready && !st.setting_up) { box.innerHTML = ''; return; }
      const wslOff = st.need === 'wsl', pct = Math.round(st.progress || 0);
      const what = wslOff ? 'One thing first: Windows has its Linux layer (WSL) switched off on this PC. Press Turn on WSL, allow the Windows prompt, restart the PC, then press Set up.'
        : st.windows === false && !st.docker ? 'Install Docker (docker.com) and start it, then press Set up.'
        : 'One click installs everything: the chip tools are downloaded (1.5 GB, 5.5 GB on disk) into the app\'s own folder. No other program is needed.';
      const last = (st.log || '').trim().split('\n').filter(Boolean).slice(-3).join('\n');
      box.innerHTML = `<div class="card"><h3>Set up the chip tools (once)</h3><div>${esc(st.setting_up ? 'Setting up. You can keep working; it continues by itself.' : what)}</div>${st.error && !st.setting_up ? `<div class="warnbox" style="border-color:var(--bad)">${esc(st.error)}</div>` : ''}
        ${st.setting_up ? `<div style="height:8px;border-radius:4px;background:var(--line);overflow:hidden;margin:8px 0"><div style="height:100%;width:${pct || 3}%;background:var(--accent)"></div></div>` : ''}
        <div style="margin:8px 0">${wslOff ? '<button id="cpWslOn" class="primary">Turn on WSL</button> ' : ''}<button id="cpSetupBtn" class="${wslOff ? '' : 'primary'}"${st.setting_up ? ' disabled' : ''}>Set up</button> <button id="cpRecheck">Check again</button></div>
        ${last ? `<pre class="small" style="max-height:110px;overflow:auto;white-space:pre-wrap;margin:0">${esc(last)}</pre>` : ''}
        <div class="note">It installs LibreLane, the free Verilog-to-GDS flow (Yosys, OpenROAD, Magic, KLayout, Icarus Verilog). Builds run on this PC; nothing of your design is sent anywhere. A lost connection is no problem: Set up continues where it stopped. The tools keep their own licences: <a href="https://pcbgo.site/third-party-licenses.html" target="_blank" rel="noopener">third-party licences</a>.</div></div>`;
    }
    function drawRun() {
      const box = $('#cpRun');
      if (!job) { box.innerHTML = ''; return; }
      if (job.state === 'running') {
        const p = progress(job);
        box.innerHTML = `<div class="card"><h3>Building ${esc(job.top || '')}${job.to ? ' (check only)' : ''}</h3>
          <div style="height:8px;border-radius:4px;background:var(--line);overflow:hidden"><div style="height:100%;width:${(p.done * 100).toFixed(0)}%;background:var(--accent)"></div></div>
          <div style="margin:6px 0"><b>${esc(job.note || p.label)}</b> <span class="muted small">· ${Math.floor(job.seconds / 60)}:${String(job.seconds % 60).padStart(2, '0')} · step ${(job.steps || []).length}</span></div>
          <div class="small muted">${PHASES.map((x, i) => `<span style="${i === p.phase ? 'color:var(--accent);font-weight:600' : i < p.phase ? '' : 'opacity:.5'}">${i < p.phase ? '✓ ' : ''}${x[2]}</span>`).join(' → ')}</div>
          <pre class="small" style="max-height:150px;overflow:auto;white-space:pre-wrap;margin:8px 0 0">${esc((job.log || '').split('\n').slice(-9).join('\n'))}</pre></div>`;
        const pre = box.querySelector('pre'); pre.scrollTop = pre.scrollHeight;
      } else box.innerHTML = '';
    }
    // from the chip to a circuit board, and the datasheet
    const filesKey = () => ChipTape.filesKey(cfg.files);
    const tapeState = () => { const key = filesKey(); return { key, sim: cfg.simPass === key, same: cfg.built && job && cfg.built.id === job.id ? cfg.built.key === key : undefined }; };
    const onBoard = (ref, key) => { const c = Model.comp && Model.comp(ref); return !!c && c.dbfp === key; };
    function drawBoard() {
      const box = $('#cpBoard'); if (!box) return;
      if (typeof ChipBoard === 'undefined' || cfg.kind === 'mine') { box.classList.add('hidden'); return; } box.classList.remove('hidden');
      const pin = ChipBoard.pinout(cfg), there = cfg.board && onBoard(cfg.board.ref, cfg.board.key);
      box.innerHTML = `<h3>After the chip: circuit board and datasheet</h3>${pin.error ? `<div class="note">${esc(pin.error)}</div>` : `<div>The chip goes into a <b>${esc(pin.package)}</b> package (${pin.body} × ${pin.body} mm, ${pin.pins.filter(p => p.kind !== 'nc').length - 1} pins used).${there ? ` It is on the board of this project as <b>${esc(cfg.board.ref)}</b>.` : ''}</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin:8px 0"><button class="primary" id="cpToPcb">${there ? 'Update the chip on the board' : 'Put it on a circuit board'}</button>${there ? '' : '<button id="cpTestPcb" title="A board to test the first chips: a Raspberry Pi Pico plugs in and runs the test sketch, every supply has a jumper to measure its current, and all pins are on a header">Make the test board</button>'}<button id="cpSheet">Open the datasheet</button><button id="cpSheetDl">Download the datasheet</button></div>
        <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin:4px 0"><label class="small">Package <select id="cpPkg"><option value="0">smallest that fits (QFN-${pin.choices[0].pins})</option>${pin.choices.map(c => `<option value="${c.pins}"${c.pins === pin.chosen ? ' selected' : ''}>QFN-${c.pins}, ${c.body} × ${c.body} mm</option>`).join('')}</select></label>
          <label class="small" title="The voltage of the chip's pins. At another voltage than 3.3 V the test board gets level shifters between the chip and the Pico.">Pins of the chip at <select id="cpVio">${[3.3, 1.2, 1.8, 2.5, 5].map(v => `<option value="${v}"${v === (+cfg.vio || 3.3) ? ' selected' : ''}>${v} V</option>`).join('')}</select></label></div>
        ${pin.wrong ? `<div class="warnbox">${esc(pin.wrong)}</div>` : ''}
        <details><summary class="small muted">Package and pins</summary><div style="max-width:460px;margin-top:6px">${ChipBoard.pinSvg(pin, {})}</div></details>
        <div class="note">On the board: the chip with its symbol and footprint, a capacitor at every supply pin, a 1.2 V regulator, bias and reference parts for the analog pins, and a pin header. Then place and route the board in CircuitPilot as usual.</div>`}`;
      const tape = $('#cpTape'); if (tape) { tape.classList.toggle('hidden', !!pin.error); if (!pin.error && typeof ChipTape !== 'undefined') ChipTape.panel({ box: tape, cfg, P, api, save, job: () => job && (job.top === cfg.top || job.full) ? job : null, state: tapeState }); }
    }
    const sheetHtml = async () => {
      const o = { sim: cfg.simPass === filesKey(), analog: cfg.analog, netlists: {} };
      if (typeof ChipTape !== 'undefined') { const st = tapeState(); o.measured = ChipTape.measuredHtml(cfg, ChipTape.testPlan(cfg, { job, analog: cfg.analog, vectors: cfg.vectors && cfg.vectors.key === st.key ? cfg.vectors.v : null })); }
      try { if (job && (job.files || []).includes('png')) o.png = 'data:image/png;base64,' + (await api('file', { id: job.id, kind: 'png' })).b64; } catch (e) { }
      try { for (const b of (await api('blocks', { netlists: ChipBoard.analogParts(cfg, o).map(x => x.name) })).blocks) if (b.netlist) o.netlists[b.name] = b.netlist; } catch (e) { }
      try { o.rtl = await api('rtl', { files: designOnly(cfg.files), top: cfg.top }); } catch (e) { o.rtlError = e.message; }
      return ChipBoard.datasheet(cfg, job && (job.top === cfg.top || job.full) ? job : null, o);
    };
    async function toTestBoard(btn) {
      btn.disabled = true;
      try {
        const st = tapeState(), plan = ChipTape.testPlan(cfg, { job, analog: cfg.analog, vectors: cfg.vectors && cfg.vectors.key === st.key ? cfg.vectors.v : null }), fw = ChipTape.firmware(plan, { board: 'pico' });
        const r = await ChipBoard.placeTest(cfg, (n, i) => Engine.exec(n, i, 'agent'), fw.error ? null : fw, { vio: +cfg.vio || 3.3 }); cfg.testBoard = 'pico'; save();
        P.toast(`The test board is in the schematic: ${r.ref}, ${r.parts} parts, two rows for a Raspberry Pi Pico, ${r.jumpers.length} current jumpers${r.shifters.length ? ', ' + r.shifters.length + ' level shifters' : ''}. ${fw.error ? fw.error + ' ' : ''}Next: place and route the board. The test sketch is under Test plan. ${r.notes.slice(-1)[0] || ''}`, 14000);
        document.querySelectorAll('dialog[open]').forEach(d => d.close()); Pilots.close();
      } catch (e) { P.toast(e.message, 9000); btn.disabled = false; }
    }
    async function toBoard(btn) {
      btn.disabled = true;
      try {
        const r = await ChipBoard.place(cfg, (n, i) => Engine.exec(n, i, 'agent'), onBoard); save();
        P.toast(r.updated ? `${r.ref} on the board has the new pins of the chip.` : `${r.ref} is in the schematic with ${Object.keys(r.parts).length} parts around it. Next: place and route the board. ${r.notes.join(' ')}`, 10000);
        if (!r.updated) { document.querySelectorAll('dialog[open]').forEach(d => d.close()); Pilots.close(); } else drawBoard();
      } catch (e) { P.toast(e.message, 9000); btn.disabled = false; }
    }
    function drawOut() {
      const box = $('#cpOut');
      if (viewer && box.contains(document.querySelector('#cpView canvas'))) { viewer.destroy(); viewer = null; }
      if (!job || job.state === 'running') { box.innerHTML = ''; return; }
      const m = job.metrics || {}, s = summary(m, job), has = k => (job.files || []).includes(k);
      const what = job.full ? 'Chip GDS' : 'GDS', padOnly = job.state === 'failed' && !!s.foundryDrc && s.clean && has('gds'), head = padOnly ? what + ' ready; the only rule flags are inside the foundry\'s pad cell' : job.state === 'done' ? (job.to ? 'Check finished' : s.clean ? what + ' ready, all checks clean' : what + ' ready, with findings') : job.state === 'cancelled' ? 'Cancelled' : job.state === 'stopped' ? 'Stopped (the app was closed)' : 'The build failed';
      const kpi = (v, label) => v == null || v === '–' ? '' : `<div class="kpi"><b>${v}</b><span>${label}</span></div>`;
      const size = s.w ? `${s.w.toFixed(0)} x ${s.h.toFixed(0)} µm` : s.dieArea ? `${Math.sqrt(s.dieArea).toFixed(0)} µm square` : null;
      const cellRows = Object.entries(job.cells || {}).sort((x, y) => y[1] - x[1]);
      const checks = [['Layout rules (Magic)', s.drc], ['Layout rules (KLayout)', s.kdrc], ['Routing', s.routeDrc], ['Layout matches netlist (LVS)', s.lvs], ['Antenna', s.antenna], ['Antenna (KLayout)', s.kantenna], ['Metal density', s.density], ['The two GDS writers agree (XOR)', s.xor], ['Setup timing paths', s.setupViol], ['Hold timing paths', s.holdViol]].filter(c => c[1] != null);
      box.innerHTML = `<div class="card${job.state === 'failed' && !padOnly ? ' bad' : ''}"><h3>${esc(head)} · ${esc(job.top || '')} · ${esc(PDK_NAMES[job.pdk] || job.pdk || '')} · ${Math.floor(job.seconds / 60)} min ${job.seconds % 60} s</h3>
        ${job.error && !padOnly ? `<div class="warnbox" style="border-color:var(--bad);white-space:pre-wrap">${esc(job.error)}</div>` : ''}
        ${s.problems.map(p => `<div class="warnbox">${esc(p)}</div>`).join('')}${(s.notes || []).map(p => `<div class="note" style="margin:6px 0">${esc(p)}</div>`).join('')}
        <div class="kpis">${kpi(job.pads || null, 'pads')}${kpi(s.cells, 'cells')}${kpi(s.cellArea != null ? s.cellArea.toFixed(0) + ' µm²' : null, 'cell area')}${kpi(size, 'die')}${kpi(s.util != null ? (s.util * (s.util <= 1 ? 100 : 1)).toFixed(0) + ' %' : null, 'core filled')}
          ${kpi(s.fmax ? s.fmax.toFixed(s.fmax >= 100 ? 0 : 1) + ' MHz' : null, 'fastest clock')}${kpi(s.setup != null ? fmt(s.setup) + ' ns' : null, 'setup slack')}${kpi(s.hold != null ? fmt(s.hold) + ' ns' : null, 'hold slack')}
          ${kpi(s.power != null ? P.eng(s.power, 'W') : null, 'power')}${kpi(s.wire != null ? P.eng(s.wire * 1e-6, 'm') : null, 'wire length')}</div>
        ${checks.length ? `<table class="pt" style="max-width:420px"><tr><th>Check</th><th class="num">Errors</th></tr>${checks.map(c => `<tr><td>${c[0]}</td><td class="num" style="color:var(${c[1] ? '--bad' : '--ok, #3ecf8e'})">${c[1] ? c[1] : '0 ✓'}</td></tr>`).join('')}</table>` : ''}
        ${directRows(job)}
        ${cellRows.length ? `<details style="margin-top:8px"${job.to ? ' open' : ''}><summary class="small muted">Cells used (${cellRows.reduce((n, c) => n + c[1], 0)} from synthesis, ${cellRows.length} kinds)</summary><table class="pt" style="max-width:420px"><tr><th>Cell</th><th>What it is</th><th class="num">Count</th></tr>${cellRows.map(c => `<tr><td><code>${esc(c[0])}</code></td><td class="muted">${esc(cellKind(c[0]))}</td><td class="num">${c[1]}</td></tr>`).join('')}</table></details>` : ''}
        ${(job.warnings || []).length ? `<details style="margin-top:6px"><summary class="small muted">${job.warnings.length} warnings from the flow</summary><pre class="small" style="max-height:200px;overflow:auto;white-space:pre-wrap">${esc(job.warnings.join('\n'))}</pre></details>` : ''}
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin:10px 0 4px">${has('gds') ? '<button class="primary" data-get="gds">Download GDS</button>' : ''}${has('netlist') ? '<button data-get="netlist">Gate netlist (.v)</button>' : ''}${has('def') ? '<button data-get="def">DEF</button>' : ''}${has('netlist') ? '<button id="cpEquiv" title="A proof that the finished gates do the same as your Verilog. No testbench is needed.">Prove gates = Verilog</button>' : ''}${!job.to ? '<button id="cpDrop" title="Where the supply voltage sags inside the chip, from the analysis of the build">Voltage drop map</button>' : ''}${has('netlist') ? '<button id="cpPower" title="Runs your testbench on the finished gates, records every signal and works out the power from it, per block">Power by block</button>' : ''}<button data-get="all" title="One zip: GDS, LEF, DEF, netlists, SPICE, Verilog, timing files, reports">All files (.zip)</button><button data-get="metrics">All figures (.json)</button><button data-get="log">Log</button><button data-get="config">LibreLane config</button></div>
        ${has('gds') ? `<div style="margin:6px 0"><button data-gdsview="1">Open the layout viewer</button> <span class="note">pan, zoom and switch layers</span></div><div id="cpView"></div>` : ''}
        ${has('png') ? `<div id="cpPng" class="note">Loading the layout picture…</div>` : ''}
        <details style="margin-top:8px"><summary class="small muted">Log (last lines)</summary><pre class="small" style="max-height:260px;overflow:auto;white-space:pre-wrap">${esc(job.log || '')}</pre></details>
        ${job.state === 'done' && !job.to ? '<div class="note">Before sending a chip to a foundry, simulate it, add pads or the shuttle\'s frame, and have the foundry\'s own checks run. This tool gives the hardened block (the "macro") and its reports.</div>' : ''}</div>`;
      if (has('png')) showPng();
    }
    async function showPng() {
      const id = job.id;
      try { if (pngFor !== id) { const f = await api('file', { id, kind: 'png' }); png = 'data:image/png;base64,' + f.b64; pngFor = id; } }
      catch (e) { const el = $('#cpPng'); if (el) el.textContent = 'No layout picture: ' + e.message; return; }
      const el = $('#cpPng'); if (el && job && job.id === id) el.innerHTML = `<img src="${png}" alt="Layout" style="max-width:100%;max-height:70vh;border:1px solid var(--line);border-radius:6px;background:#000;image-rendering:auto">`;
    }
    function drawBlocks() {
      const el = $('#cpBlocks'); if (!el || el.contains(document.activeElement)) return;
      el.innerHTML = (cfg.blocks || []).map((b, i) => `<div style="border:1px solid var(--line);border-radius:6px;padding:6px;margin-bottom:6px" data-blk="${i}">
        <div class="field"><label>Module name</label><input data-bk="name" value="${esc(b.name || '')}" placeholder="my_adc" spellcheck="false"></div>
        <div class="field"><label>GDS file</label><input data-bk="gds" value="${esc(b.gds || '')}" placeholder="my_adc.gds" spellcheck="false"></div>
        <div class="field"><label>LEF file</label><input data-bk="lef" value="${esc(b.lef || '')}" placeholder="my_adc.lef" spellcheck="false"></div>
        <div class="field"><label>Instance in the Verilog</label><input data-bk="inst" value="${esc(b.inst || '')}" placeholder="u_adc" spellcheck="false"></div>
        <div class="field"><label>Place at x, y (µm)</label><input data-bk="x" type="number" value="${esc(b.x || 0)}" style="width:70px;flex:none"><input data-bk="y" type="number" value="${esc(b.y || 0)}" style="width:70px;flex:none"><button data-bkdel="${i}" title="Remove this block">✕</button></div></div>`).join('');
    }
    function drawRuns() {
      $('#cpRuns').innerHTML = runsList.length ? `<table class="pt">${runsList.slice(0, 12).map(r => `<tr><td><a href="#" data-run="${esc(r.id)}">${esc(r.name || r.top)}</a>${r.to ? ' <span class="muted">(check)</span>' : ''}</td><td class="muted">${esc(new Date((r.started || 0) * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }))}</td><td>${r.state === 'done' ? '✓' : r.state === 'running' ? '…' : '✕'}</td><td><a href="#" data-rm="${esc(r.id)}" title="Delete this build" style="text-decoration:none">✕</a></td></tr>`).join('')}</table>` : 'None yet.';
    }
    const drawAll = () => { drawSetup(); drawDesign(); drawRun(); drawOut(); };

    async function refresh() {
      try { st = await api('status'); }
      catch (e) { st = { offline: true, message: e.message }; }
      if (!st.offline) { try { runsList = (await api('runs')).runs || []; } catch (e) { } }
      if (!st.offline && !job) { const id = st.job || cfg.last; if (id) { try { job = await api('job', { id, metrics: 1 }); } catch (e) { job = null; } } }
      if (closed) return;
      drawAll(); drawRuns(); if (analogUi) analogUi.status();
      if ((st.setting_up || (job && job.state === 'running')) && !timer) timer = setInterval(tick, 1500);
    }
    async function tick() {
      if (closed) return;
      try {
        if (st && st.setting_up) { st = await api('status'); drawSetup(); drawDesign(); }
        if (job && job.state === 'running') {
          job = await api('job', { id: job.id });
          if (job.state !== 'running') { job = await api('job', { id: job.id, metrics: 1, tail: 6000 }); runsList = (await api('runs')).runs || []; drawRuns(); drawDesign(); drawRun(); drawOut(); P.toast(job.state === 'done' ? (job.to ? 'Check finished' : 'GDS ready') : 'The build ' + (job.state === 'cancelled' ? 'was cancelled' : 'failed')); }
          else drawRun();
        }
      } catch (e) { }
      if (!(st && st.setting_up) && !(job && job.state === 'running')) { clearInterval(timer); timer = 0; }
    }
    async function start(to) {
      cfg.files[cur] = $('#cpCode').value; save();
      const die = /^\s*([\d.]+)\s*[x×,* ]\s*([\d.]+)\s*$/i.exec(cfg.die || '');
      try {
        const mod = modules(designOnly(cfg.files)).find(m => m.name === cfg.top), full = cfg.kind === 'chip' && !to;
        const chip = full && mod ? makeChip(mod, { pdk: padKey(), clock: cfg.clock || '', drive: cfg.drive, minDie: blockDie(cfg.blocks) }) : null;
        let extra = {}; try { extra = (cfg.extra || '').trim() ? JSON.parse(cfg.extra) : {}; } catch (e) { }
        const mac = macros(cfg.blocks, !!chip); if (Object.keys(mac.macros).length) extra = Object.assign({ MACROS: mac.macros }, extra);
        const mc = moreClocks(cfg.clocks, mod, cfg.clock || ''); if (mc.errors.length) throw new Error(mc.errors[0]);
        const r = await api('build', { keep_blocks: !!cfg.keepBlocks, clock_gate: cfg.clockGate ? 4 : 0, clocks: mc.clocks.map(c => chip ? Object.assign({ pin: `pad_${c.port}/${chip.toCore}` }, c) : c), files: designOnly(cfg.files), top: cfg.top, clock: cfg.clock || '', period: +cfg.period || 20, pdk: cfg.pdk === 'own' ? (cfg.ownImp || cfg.ownPdk) : cfg.pdk, util: +cfg.util || 40, die: die && cfg.kind === 'core' ? [+die[1], +die[2]] : null, to: to || '', name: cfg.top,
          chip: chip ? { verilog: chip.verilog, sdc: chip.sdc, pads: chip.pads, die: chip.die, core: chip.core, clockPort: chip.clockPort, clockNet: chip.clockNet } : null, flow: cfg.kind === 'mine' && !to ? 'Chip' : '', magic_drc: !!cfg.magicDrc, scan: !!cfg.scan && cfg.kind === 'core' && !to,
          own: cfg.pdk === 'own' ? (cfg.ownImp ? { imported: cfg.ownImp } : { root: cfg.ownRoot, pdk: cfg.ownPdk, scl: cfg.ownScl, pad: cfg.ownPad }) : null, folder: cfg.folder || '', extra });
        cfg.last = r.id; cfg.built = { id: r.id, key: filesKey() }; save(); png = ''; pngFor = '';
        job = await api('job', { id: r.id });
        drawAll(); if (!timer) timer = setInterval(tick, 1500);
      } catch (e) { P.toast(e.message, 6000); refresh(); }
    }
    const b64bytes = b64 => { const bin = atob(b64), a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); return a; };
    function showGds(buf, el) {
      if (viewer) { viewer.destroy(); viewer = null; }
      if (el.id !== 'cpAnyView') $('#cpAny').innerHTML = '';        // one viewer at a time: drop the card of a file opened before
      try { const g = GdsView.parse(buf); if (!g.top) throw new Error('no cells in this file'); viewer = GdsView.mount(el, g, { height: Math.max(360, Math.min(640, window.innerHeight - 220)) }); el.scrollIntoView({ block: 'nearest' }); }
      catch (e) { el.innerHTML = `<div class="warnbox">This file cannot be shown: ${esc(e.message)}</div>`; }
    }
    // ----- the AI assistant -----
    const aiReady = () => typeof AI !== 'undefined' && AI.modelReady && AI.modelReady();
    function drawChat() {
      const box = $('#cpChat'); if (!box) return;
      $('#cpChatModel').textContent = aiReady() ? '· ' + ((AI.currentModel() || {}).label || '') : '';
      const rows = (cfg.chat || []).map(m => m.role === 'tool'
        ? `<details style="margin:4px 0"><summary class="muted">${esc(String(m.text).split('\n')[0].slice(0, 110))}</summary><pre style="white-space:pre-wrap;margin:4px 0;max-height:160px;overflow:auto">${esc(m.text)}</pre></details>`
        : `<div style="margin:6px 0;${m.role === 'user' ? 'text-align:right' : ''}"><span style="display:inline-block;text-align:left;max-width:92%;padding:6px 9px;border-radius:8px;white-space:pre-wrap;background:var(${m.role === 'user' ? '--accent' : '--panel2'});color:${m.role === 'user' ? '#fff' : 'inherit'}">${esc(m.text)}${m.files && m.files.length ? `<br><span style="opacity:.75">wrote ${esc(m.files.join(', '))}</span>` : ''}</span></div>`).join('');
      box.innerHTML = (rows || `<div class="muted">${aiReady() ? 'Tell the assistant what the chip should do. It writes the Verilog and a testbench, runs the simulation, fixes what fails and builds the layout. You can also ask it about an error or a result.' : 'Connect an AI model first: 🔑 AI keys in the top bar of the app (your own key, or a model on this PC). Then describe your chip here.'}</div>`)
        + (chatBusy ? `<div class="muted" style="margin:6px 0">${esc(chatNote || 'Thinking…')}</div>` : '');
      box.scrollTop = box.scrollHeight;
      $('#cpSend').disabled = !!chatBusy; $('#cpStop').classList.toggle('hidden', !chatBusy);
    }
    const say = (role, text, files) => { cfg.chat = (cfg.chat || []).concat([{ role, text: String(text).slice(0, 9000), files }]).slice(-40); save(); drawChat(); };
    const waitJob = async signal => { while (job && job.state === 'running') { if (signal.aborted) throw new Error('stopped'); await new Promise(r => setTimeout(r, 2500)); job = await api('job', { id: job.id }); drawRun(); const p = progress(job); chatNote = (job.to ? 'Checking: ' : 'Building: ') + p.label; drawChat(); } job = await api('job', { id: job.id, metrics: 1, tail: 6000 }); try { runsList = (await api('runs')).runs || []; } catch (e) { } drawRuns(); drawDesign(); drawRun(); drawOut(); return job; };
    async function chatSend(text) {
      if (chatBusy || !String(text || '').trim()) return;
      if (!aiReady()) { P.toast('Connect an AI model first: 🔑 AI keys in the top bar.', 6000); return; }
      cfg.files[cur] = $('#cpCode').value;
      const ctl = chatBusy = new AbortController(); chatNote = 'Thinking…';
      say('user', text.trim());
      try {
        for (let round = 0; round < 8; round++) {
          if (ctl.signal.aborted) break;
          chatNote = 'Thinking…'; drawChat();
          const prompt = chatContext(cfg, { ready: !!(st && st.ready) }) + '\n\nCONVERSATION SO FAR:\n' + transcript(cfg.chat) + '\n\nAnswer now in the required form.';
          const r = parseReply(await AI.complete(AI_SYSTEM + libText(), prompt, { maxTokens: 12000, signal: ctl.signal, timeoutMs: 300000 }));
          // the files and settings it sent
          const wrote = Object.keys(r.files);
          for (const [n, t] of Object.entries(r.files)) cfg.files[n] = t;
          for (const n of r.remove) if (cfg.files[n] != null && Object.keys(cfg.files).length > 1) delete cfg.files[n];
          if (r.set.top) cfg.top = r.set.top; if ('clock' in r.set) cfg.clock = r.set.clock; if (r.set.period) cfg.period = r.set.period;
          if (r.set.pdk && cfg.pdk !== 'own' && r.set.pdk !== cfg.pdk) chooseProcess(r.set.pdk); if (r.set.kind) { cfg.kind = r.set.kind; if (cfg.kind === 'chip' && !PADS[padKey()]) cfg.kind = 'core'; }
          if (Object.keys(r.extra).length) { let x = {}; try { x = (cfg.extra || '').trim() ? JSON.parse(cfg.extra) : {}; } catch (e) { } cfg.extra = JSON.stringify(Object.assign(x, r.extra), null, 1); const ex = $('#cpExtra'); if (ex) ex.value = cfg.extra; }
          if (wrote.length) { const first = wrote.find(n => !isTb(n)) || wrote[0]; if (cfg.files[first] != null) cur = first; }
          if (!cfg.files[cur]) cur = Object.keys(cfg.files)[0];
          save(); drawTabs(); drawDesign(); $('#cpKind').value = cfg.kind; if (cfg.pdk !== 'own') $('#cpPdk').value = cfg.pdk; $('#cpPeriod').value = cfg.period;
          say('assistant', r.say || (wrote.length ? 'Done.' : '(no answer)'), wrote);
          const auto = $('#cpAuto').checked, ready = !!(st && st.ready), errs = check(cfg).filter(i => i.level === 'error');
          if (r.next === 'ask' || !auto) break;
          if (!ready) { say('tool', 'The chip tools are not set up on this PC yet. Press Set up above; then say "go on".'); break; }
          if (errs.length) { say('tool', 'THE TOOL REFUSED TO RUN: ' + errs.map(e => e.text).join(' ')); continue; }
          if (r.next === 'simulate') {
            const tb = benchOf(cfg.files, cfg.top);
            if (!tb) { say('tool', 'There is no testbench file (a file named like ' + cfg.top + '_tb.v). Write one.'); continue; }
            chatNote = 'Running the testbench…'; drawChat();
            const res = await api('sim', { files: cfg.files, top: tb.top });
            showSim(tb, res); say('tool', resultText('sim', res));
          } else {
            const full = r.next === 'build' && cfg.kind === 'chip';
            if (full && !confirm('Build the full chip now? With pads, seal ring and all checks it takes 15 to 30 minutes.')) { say('tool', 'The user did not start the full chip build.'); break; }
            chatNote = r.next === 'check' ? 'Checking the Verilog…' : 'Building the layout…'; drawChat();
            await start(r.next === 'check' ? 'synth' : '');
            if (!job || job.state !== 'running') { say('tool', 'The build did not start.'); break; }
            say('tool', resultText('job', null, await waitJob(ctl.signal)));
          }
        }
      } catch (e) { if (!ctl.signal.aborted) say('tool', 'Stopped: ' + (typeof AI !== 'undefined' && AI.friendlyError ? AI.friendlyError(e) || e.message : e.message)); else say('tool', 'Stopped.'); }
      chatBusy = null; chatNote = ''; drawChat();
    }
    function showSim(tb, r) {
      const box = $('#cpSimOut'), v = verdict(r); if (r.gates) { cfg.gatePass = v.pass ? { id: job && job.id, key: filesKey() } : null; save(); } else if (v.pass && cfg.simPass !== filesKey()) { cfg.simPass = filesKey(); save(); }
      if (v.pass && !r.gates && typeof ChipTape !== 'undefined') { const w = ChipTape.vectors(r.waves, ChipBoard.pinout(cfg)); cfg.vectors = w ? { key: filesKey(), v: w } : null; save(); drawBoard(); }
      box.innerHTML = `<div class="card${v.bad ? ' bad' : ''}"><h3>Simulation${r.gates ? ' on the gates' : ''} · ${esc(tb.top)} · ${r.seconds} s</h3><div style="margin-bottom:6px"><b style="color:var(${v.bad ? '--bad' : v.pass ? '--ok, #3ecf8e' : '--text'})">${esc(v.text)}</b></div>${r.gates ? `<div class="note" style="margin-bottom:6px">${(r.notes || []).map(x => esc(x[0].toUpperCase() + x.slice(1) + '.')).join(' ')}</div>` : ''}
        <pre class="small" style="max-height:220px;overflow:auto;white-space:pre-wrap;margin:0 0 8px">${esc(r.output || '(the testbench printed nothing)')}</pre>
        ${r.waves && r.waves.signals.length ? `<canvas id="cpWave" style="width:100%;display:block;border:1px solid var(--line);border-radius:6px"></canvas><div class="note">${r.waves.signals.length} signals over ${(t => +(r.waves.end * t.k).toPrecision(4) + ' ' + t.unit)(timeUnit(r.waves.timescale, r.waves.end))}. Buses are shown in hex.</div>` : '<div class="note">No waveforms: add $dumpfile("waves.vcd"); $dumpvars(0, ' + esc(tb.top) + '); to the testbench.</div>'}</div>`;
      if (r.waves && r.waves.signals.length) drawWaves($('#cpWave'), r.waves);
    }
    let dropFor = null, anyGds = null;
    // ---------- the tour: every feature in the order of the work, first the logic, then the analog side ----------
    function startTour() {
      if (typeof Welcome === 'undefined' || !Welcome.tour) return;
      const was = cfg.mode === 'analog' ? 'analog' : 'digital', to = m => () => { if ((cfg.mode === 'analog' ? 'analog' : 'digital') !== m) setMode(m); }, D = to('digital'), A = to('analog'), open = id => () => { D(); const d = $(id); if (d) d.open = true; };
      Welcome.tour(TOUR.map(s => Object.assign({}, s, { before: s.open ? open(s.open) : s.mode === 'analog' ? A : D })), () => { if (!closed) setMode(was); });
    }
    function showEquiv(r) {
      let box = $('#cpEquivOut'); if (!box) { box = document.createElement('div'); box.id = 'cpEquivOut'; box.className = 'warnbox'; box.style.margin = '8px 0'; $('#cpEquiv').parentNode.insertAdjacentElement('afterend', box); }
      box.style.borderColor = r.proven ? 'var(--good)' : 'var(--bad)'; box.innerHTML = esc(equivText(r));
    }
    async function simulate(gates) {
      const tb = benchOf(cfg.files, cfg.top); if (!tb) return;
      cfg.files[cur] = $('#cpCode').value; save(); simBusy = true; drawDesign();
      const box = $('#cpSimOut'); box.innerHTML = `<div class="card"><h3>Simulation</h3><div class="note">Running ${esc(tb.file)}${gates ? ' on the gates of the last build' : ''}…</div></div>`;
      try {
        const req = gates ? gateSim(cfg, job) : { files: cfg.files, top: tb.top }; if (req.error) throw new Error(req.error);
        showSim(tb, await api('sim', req));
      } catch (e) { box.innerHTML = `<div class="card bad"><h3>Simulation</h3><div>${esc(e.message)}</div></div>`; }
      simBusy = false; drawDesign();
    }
    async function get(kind) {
      try {
        let f; if (kind === 'all') { const mine = job.top === cfg.top || job.full, src = designOnly(cfg.files), tb = {}; if (mine) for (const [n, t] of Object.entries(cfg.files)) if (!(n in src)) tb['testbench/' + n] = t; f = await allFiles(api, { id: job.id, extra: tb }); } else f = await api('file', { id: job.id, kind });
        const a = b64bytes(f.b64);
        const name = kind === 'log' ? job.top + '-build.log' : kind === 'config' ? job.top + '-librelane.json' : kind === 'metrics' ? job.top + '-metrics.json' : f.name;
        if (window.PCBgoAndroid && PCBgoAndroid.save) { PCBgoAndroid.save(name, 'application/octet-stream', f.b64); return; }
        const url = URL.createObjectURL(new Blob([a], { type: 'application/octet-stream' })), l = document.createElement('a');
        l.href = url; l.download = name; document.body.appendChild(l); l.click(); l.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
      } catch (e) { P.toast(e.message, 6000); }
    }

    root.addEventListener('click', async e => {
      const t = e.target;
      if (/^cpPdk/.test(t.id || '') && await pdkClick(t)) return;
      if (t.dataset.f) { cfg.files[cur] = $('#cpCode').value; cur = t.dataset.f; drawTabs(); return; }
      if (t.id === 'cpBlkBtn') { blkOn = !blkOn; t.classList.toggle('on', blkOn); drawBlk(); return; }
      if (t.id === 'cpAdd') { const n = (prompt('File name', 'module' + (Object.keys(cfg.files).length + 1) + '.v') || '').trim().replace(/[^\w.-]/g, '_'); if (!n) return; const name = /\.(v|sv|vh|svh)$/i.test(n) ? n : n + '.v'; if (cfg.files[name] == null) cfg.files[name] = `module ${name.replace(/\.\w+$/, '')} (\n    input  wire clk\n);\n\nendmodule\n`; cfg.files[cur] = $('#cpCode').value; cur = name; save(); drawTabs(); drawDesign(); return; }
      if (t.id === 'cpDel') { if (!confirm('Remove ' + cur + ' from this design?')) return; delete cfg.files[cur]; cur = Object.keys(cfg.files)[0]; save(); drawTabs(); drawDesign(); return; }
      if (t.id === 'cpOpen') { $('#cpFile').click(); return; }
      if (t.id === 'cpMkTb') { const mod = modules(designOnly(cfg.files)).find(m => m.name === cfg.top); if (!mod) return; cfg.files[cur] = $('#cpCode').value; const name = cfg.top + '_tb.v'; cfg.files[name] = makeBench(mod, cfg.clock, cfg.period); cur = name; save(); drawTabs(); drawDesign(); return; }
      if (t.id === 'cpSim') return simulate();
      if (t.id === 'cpSimG') return simulate(true);
      if (t.id === 'cpAnyDrc' && anyGds) {
        const note = $('#cpAnyNote'); t.disabled = true; note.textContent = 'Checking… keep this page open.';
        try { const u = new Uint8Array(anyGds.buf); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); note.innerHTML = gdsCheckHtml(await api('check_gds', { process: cfg.pdk, data: btoa(s) }), esc); }
        catch (er) { note.textContent = er.message; } t.disabled = false; return;
      }
      if (t.id === 'cpPower') {
        const g = gateSim(cfg, job); if (g.error) { P.toast(g.error, 7000); return; }
        let box = $('#cpPowerOut'); if (!box) { box = document.createElement('div'); box.id = 'cpPowerOut'; box.style.margin = '8px 0'; t.closest('div').insertAdjacentElement('afterend', box); }
        t.disabled = true; box.innerHTML = '<div class="note">Running the testbench on the gates and adding up the power… this can take a few minutes.</div>';
        try { const r = await api('power', Object.assign(g, { own: cfg.pdk === 'own' && cfg.ownImp ? { imported: cfg.ownImp } : null })); cfg.power = { id: job.id, total: r.total.total, simOk: r.sim_ok, blocks: r.blocks.slice(0, 8).map(b => ({ name: b.name, total: b.total, percent: b.percent })) }; save(); box.innerHTML = powerHtml(r, esc); }
        catch (er) { box.innerHTML = `<div class="warnbox">${esc(er.message)}</div>`; } t.disabled = false; return;
      }
      if (t.id === 'cpCdc') {
        cfg.files[cur] = $('#cpCode').value; const box = $('#cpCdcOut'), mod = modules(designOnly(cfg.files)).find(m => m.name === cfg.top);
        t.disabled = true; box.innerHTML = '<div class="note">Reading the clocks…</div>';
        try { const r = await api('cdc', { files: designOnly(cfg.files), top: cfg.top }); cfg.cdc = { key: filesKey(), problems: r.problems, warnings: r.warnings, safe: r.safe, clocks: r.clocks.length }; save();
          const fam = [...new Set(r.clocks.filter(c => c.kind === 'input').map(c => c.name))], mc = moreClocks(cfg.clocks, mod, cfg.clock || '').clocks.map(c => c.port), miss = fam.filter(n => n !== cfg.clock && !mc.includes(n));
          box.innerHTML = cdcHtml(r, esc) + (miss.length ? `<div class="warnbox">${esc(miss.join(', '))} ${miss.length > 1 ? 'are clocks' : 'is a clock'} in the Verilog but ${miss.length > 1 ? 'are' : 'is'} not named above: add ${miss.length > 1 ? 'them' : 'it'} under More clocks with ${miss.length > 1 ? 'their periods' : 'its period'}, or the build will not time ${miss.length > 1 ? 'their' : 'its'} flip-flops.</div>` : ''); }
        catch (er) { box.innerHTML = `<div class="warnbox">${esc(er.message)}</div>`; } t.disabled = false; return;
      }
      if (t.id === 'cpDrop' || t.dataset.dropnet) {
        try { if (!dropFor || dropFor.id !== job.id) dropFor = await api('irdrop', { id: job.id }); } catch (er) { P.toast(er.message, 8000); return; }
        let box = $('#cpDropOut'); if (!box) { box = document.createElement('div'); box.id = 'cpDropOut'; box.style.margin = '8px 0'; t.closest('div').insertAdjacentElement('afterend', box); }
        const k = Math.max(0, dropFor.nets.findIndex(n => n.net === (t.dataset.dropnet || dropFor.nets[0].net))), n = dropFor.nets[k];
        box.innerHTML = `<div class="note">${esc(dropText(dropFor))}</div><div style="display:flex;gap:6px;margin:6px 0;flex-wrap:wrap">${dropFor.nets.map((q, i) => `<button data-dropnet="${esc(q.net)}"${i === k ? ' class="primary"' : ''}>${esc(q.net)}</button>`).join('')}<span class="small muted" style="align-self:center">blue: no drop · red: ${n.worst_mv.toPrecision(3)} mV · ${Math.round(n.box[2] - n.box[0])} × ${Math.round(n.box[3] - n.box[1])} µm</span></div><canvas id="cpDropCv" style="width:100%;max-width:520px;display:block;border:1px solid var(--line);border-radius:6px"></canvas>`;
        dropDraw($('#cpDropCv'), n); return;
      }
      if (t.id === 'cpEquiv') { t.disabled = true; const old = t.textContent; t.textContent = 'Proving…'; try { const r = await api('equiv', { id: job.id }); cfg.equiv = { id: job.id, proven: !!r.proven }; save(); showEquiv(r); } catch (er) { P.toast(er.message, 7000); } t.disabled = false; t.textContent = old; return; }
      if (t.id === 'cpSend') { const a = $('#cpAsk'), v = a.value; a.value = ''; return chatSend(v); }
      if (t.id === 'cpStop') { if (chatBusy) chatBusy.abort(); return; }
      if (t.id === 'cpAddBlock') { cfg.blocks = cfg.blocks || []; cfg.blocks.push({ name: '', gds: '', lef: '', inst: '', x: 0, y: 0 }); save(); drawDesign(); return; }
      if (t.dataset.bkdel) { cfg.blocks.splice(+t.dataset.bkdel, 1); save(); if (document.activeElement) document.activeElement.blur(); drawDesign(); return; }
      if (t.id === 'cpShowTop') { e.preventDefault(); const mod = modules(designOnly(cfg.files)).find(m => m.name === cfg.top), c = mod && makeChip(mod, { pdk: padKey(), clock: cfg.clock || '', drive: cfg.drive }); if (c && c.verilog) P.download('chip_top.v', c.verilog, 'text/plain'); return; }
      if (t.id === 'cpBuild') return start('');
      if (t.id === 'cpSynth') return start('synth');
      if (t.id === 'cpCancel') { try { await api('cancel', { id: job.id }); } catch (er) { } return tick(); }
      if (t.id === 'cpSetupBtn') { try { st = await api('setup'); } catch (er) { P.toast(er.message, 6000); } drawSetup(); if (!timer) timer = setInterval(tick, 1500); return; }
      if (t.id === 'cpRecheck') return refresh();
      if (t.id === 'cpWslOn') { try { const r = await api('enable_wsl'); P.toast(r.note || 'Allow the Windows prompt, then restart the PC.', 9000); } catch (er) { P.toast(er.message, 6000); } return; }
      if (t.dataset.get) return get(t.dataset.get);
      if (t.dataset.gdsview) { t.disabled = true; try { const f = await api('file', { id: job.id, kind: 'gds' }); showGds(b64bytes(f.b64).buffer, $('#cpView')); t.parentNode.remove(); } catch (er) { t.disabled = false; P.toast(er.message, 6000); } return; }
      if (t.id === 'cpGds') { $('#cpGdsFile').click(); return; }
      if (t.dataset.run) { e.preventDefault(); try { job = await api('job', { id: t.dataset.run, metrics: 1, tail: 6000 }); cfg.last = job.id; drawRun(); drawOut(); drawDesign(); if (job.state === 'running' && !timer) timer = setInterval(tick, 1500); } catch (er) { P.toast(er.message); } return; }
      if (t.dataset.rm) { e.preventDefault(); if (!confirm('Delete this build and its files from this PC?')) return; try { await api('remove', { id: t.dataset.rm }); if (job && job.id === t.dataset.rm) { job = null; drawRun(); drawOut(); } runsList = (await api('runs')).runs || []; drawRuns(); } catch (er) { P.toast(er.message); } }
    });
    root.addEventListener('click', async e => {
      const t = e.target;
      if (t.id === 'cpToPcb') toBoard(t);
      else if (t.id === 'cpTestPcb') toTestBoard(t);
      else if (t.id === 'cpSheet' || t.id === 'cpSheetDl') {
        try { const n = (cfg.top || 'chip') + '-datasheet.html'; t.disabled = true; if (t.id === 'cpSheet') await P.openPage(n, sheetHtml); else P.download(n, await sheetHtml(), 'text/html'); } catch (er) { P.toast(er.message, 7000); } finally { t.disabled = false; }
      }
    });
    root.addEventListener('change', e => {
      const t = e.target;
      if (t.id === 'cpAddBlock') { const b = libBlock(t.value); t.value = ''; if (!b) return; for (const [n, x] of Object.entries(b.files)) if (!isTb(n)) { cfg.files[n] = x; cur = n; } save(); drawTabs(); drawDesign(); P.toast(`${b.label}: ${b.about} Connect it in your top module, or ask the assistant to.`, 9000); return; }
      if (t.id === 'cpSample') { const s = t.value.startsWith('lib:') ? libBlock(t.value.slice(4)) : SAMPLES[t.value]; t.value = ''; if (!s) return; if (!confirm('Replace the Verilog of this design with the example "' + s.name + '"?')) return; cfg.files = JSON.parse(JSON.stringify(s.files)); cfg.top = s.name; cfg.about = s.about ? s.about + (s.cells ? ` About ${s.cells} cells.` : '') : ''; $('#cpAbout').textContent = cfg.about; cfg.clock = s.clock || 'clk'; if (s.period) { cfg.period = s.period; $('#cpPeriod').value = s.period; } if (s.kind) { if (!cfg.pdkSet) { cfg.pdk = s.pdk; $('#cpPdk').value = s.pdk; } cfg.kind = PADS[padKey()] ? s.kind : 'core'; $('#cpKind').value = cfg.kind; drawChooser(); } cur = Object.keys(cfg.files)[0]; save(); drawTabs(); drawDesign(); return; }
      if (t.id === 'cpFile') { const fs = [...t.files]; Promise.all(fs.map(f => f.text().then(x => [f.name.replace(/[^\w.-]/g, '_'), x]))).then(list => { for (const [n, x] of list) { cfg.files[n] = x; cur = n; } cfg.top = ''; cfg.clock = ''; save(); drawTabs(); drawDesign(); }); t.value = ''; return; }
      if (t.id === 'cpGdsFile') { const f = t.files[0]; t.value = ''; if (!f) return; f.arrayBuffer().then(buf => { anyGds = { name: f.name, buf }; $('#cpAny').innerHTML = `<div class="card"><h3>${esc(f.name)}</h3><div id="cpAnyView"></div>${PDK_NAMES[cfg.pdk] ? `<div style="margin-top:8px"><button id="cpAnyDrc">Check with the rules of ${esc(PDK_NAMES[cfg.pdk])}</button><div class="note" id="cpAnyNote">The foundry's layout rules (DRC), run on this PC. A full chip can take half an hour.</div></div>` : ''}</div>`; showGds(buf, $('#cpAnyView')); }); return; }
      if (t.id === 'cpTop') { cfg.top = t.value; cfg.clock = ''; }
      if (t.id === 'cpClock') cfg.clock = t.value || null;
      if (t.id === 'cpPeriod') cfg.period = Math.max(0.5, +t.value || 20);
      if (t.id === 'cpPdk') { chooseProcess(t.value); return; }
      if (t.id === 'cpKind') { cfg.kind = t.value; if (cfg.kind === 'chip' && !PADS[padKey()]) { cfg.kind = 'core'; t.value = 'core'; P.toast(`${procName(cfg.pdk)} has no pad ring here yet. A full chip is possible on ${Object.keys(PADS).map(k => PDK_NAMES[k]).join(' and ')}.`, 7000); } }
      if (t.id === 'cpDrive') cfg.drive = +t.value;
      if (pdkChange(t)) return;
      if (t.id === 'cpMagic') { cfg.magicDrc = t.checked; save(); return; }
      if (t.id === 'cpPkg') { cfg.pkg = +t.value || 0; save(); drawBoard(); return; }
      if (t.id === 'cpVio') { cfg.vio = +t.value || 3.3; save(); return; }
      if (t.id === 'cpScan') { cfg.scan = t.checked; save(); return; }
      if (t.id === 'cpGate') { cfg.clockGate = t.checked; save(); return; }
      if (t.id === 'cpKeep') { cfg.keepBlocks = t.checked; save(); return; }
      if (t.id === 'cpClocks') { cfg.clocks = t.value.trim(); save(); return; }
      if (t.id === 'cpAuto') { cfg.chatAuto = t.checked; save(); return; }
      for (const [id, key] of [['cpOwnRoot', 'ownRoot'], ['cpOwnPdk', 'ownPdk'], ['cpOwnScl', 'ownScl'], ['cpOwnPad', 'ownPad'], ['cpFolder', 'folder'], ['cpExtra', 'extra']]) if (t.id === id) cfg[key] = t.value.trim();
      if (t.dataset.bk) { const i = +t.closest('[data-blk]').dataset.blk; cfg.blocks[i][t.dataset.bk] = /^(x|y)$/.test(t.dataset.bk) ? +t.value || 0 : t.value.trim(); save(); drawDesign(); return; }
      if (t.id === 'cpUtil') cfg.util = Math.max(5, Math.min(80, +t.value || 40));
      if (t.id === 'cpDie') cfg.die = t.value.trim();
      if (/^cp(Top|Clock|Period|Pdk|Util|Die|Kind|Drive|OwnRoot|OwnPdk|OwnScl|OwnPad|Folder|Extra)$/.test(t.id)) { save(); drawDesign(); }
    });
    let typing = 0;
    $('#cpCode').addEventListener('input', () => { cfg.files[cur] = $('#cpCode').value; clearTimeout(typing); typing = setTimeout(() => { save(); drawDesign(); }, 600); });
    $('#cpCode').addEventListener('keydown', e => {
      if (e.key !== 'Tab') return;
      e.preventDefault(); const a = e.target, s = a.selectionStart; a.setRangeText('    ', s, a.selectionEnd, 'end'); a.dispatchEvent(new Event('input'));
    });
    $('#cpAsk').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#cpSend').click(); } });
    drawCadence();
    $('#cpCad').addEventListener('change', e => { const t = e.target; if (t.id === 'cpCadOwn') { cfg.cadOwn = t.checked; save(); drawCadence(); } else if (t.id === 'cpCadFlow') { cfg.cadFlow = t.value; save(); drawCadence(); } else if (t.dataset.tt) { cfg.tt = Object.assign({}, cfg.tt, { [t.dataset.tt]: t.value.trim() }); save(); } else if (t.dataset.cadkit) { const k = kit(); k[t.dataset.cadkit] = t.value.trim(); try { localStorage.setItem(kitStore, JSON.stringify(k)); } catch (er) { P.toast('This browser does not keep the entries.', 5000); } } });
    $('#cpCad').addEventListener('click', e => { if (e.target.id === 'cpCadGo') exportCadence(); });
    drawChooser(); drawTabs(); drawDesign(); drawChat(); refresh().then(drawChooser); if (typeof ChipLink !== 'undefined') ChipLink.hostCard($('#cpLink'), P);
    if (cfg.mode === 'analog') setMode('analog');
    if (!chosen() && innerWidth < 900) setTimeout(() => { const q = [...root.querySelectorAll('[data-chooser]')].find(x => x.offsetParent); if (q) q.scrollIntoView({ block: 'start' }); }, 400);      // on a phone the choice is below the settings
    return () => { closed = true; if (analogUi) analogUi.close(); if (chatBusy) chatBusy.abort(); if (viewer) viewer.destroy(); clearInterval(timer); clearTimeout(typing); cfg.files[cur] = $('#cpCode') ? $('#cpCode').value : cfg.files[cur]; save(); };
  }

  return { open, blockDie, blockModel, blockSvg, modules, ports, check, summary, progress, phaseOf, guessClock, cellKind, isTb, designOnly, benchOf, makeBench, verdict, hex, timeUnit, makeChip, addPads, macros, allFiles, TOUR, gdsCheckText, tinyTapeout, dropText, dropDraw, moreClocks, powerText, powerHtml, cdcText, cdcHtml, equivText, gateWrapper, gateSim, parseReply, chatContext, resultText, transcript, AI_SYSTEM, PADS, SAMPLES, DLIB, libBlock, libText };
})();
if (typeof Pilots !== 'undefined') Pilots.register({ id: 'chip', name: 'ChipPilot', icon: '▣', blurb: 'Verilog to GDS, analog SPICE (experimental)',
  long: 'Experimental chip design: write Verilog, build it with the free LibreLane flow on this PC and get the GDS layout, with cell count, speed, power and the layout checks. Analog: simulate and size a SPICE netlist with the foundry models of the IHP 130 nm process.', open: ChipPilot.open });
if (typeof module !== 'undefined') module.exports = ChipPilot;
