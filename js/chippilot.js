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
  };
  const PDK_NAMES = { sky130A: 'SkyWater 130 nm (sky130A)', gf180mcuD: 'GlobalFoundries 180 nm (gf180mcuD)', 'ihp-sg13g2': 'IHP 130 nm BiCMOS (sg13g2)' };

  // a testbench file is simulated but never built: counter_tb.v, tb_counter.v, counter_test.v
  const isTb = name => /(^tb_|_tb\.|^test_|_test\.|^testbench)/i.test(String(name));
  const designOnly = files => Object.fromEntries(Object.entries(files || {}).filter(([n]) => !isTb(n)));
  const benchOf = files => { const tb = Object.keys(files || {}).find(isTb); if (!tb) return null; const m = /\bmodule\s+([A-Za-z_][\w$]*)/.exec(strip(files[tb])); return m ? { file: tb, top: m[1] } : null; };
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

  // ---------- reading the Verilog (enough to name the top module and its clock) ----------
  const strip = t => String(t || '').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
  function modules(files) {
    const text = Object.values(files || {}).map(strip).join('\n'), out = [];
    const re = /\bmodule\s+([A-Za-z_][\w$]*)\s*(#\s*\(([\s\S]*?)\)\s*)?(?:\(([\s\S]*?)\))?\s*;([\s\S]*?)\bendmodule\b/g;   // the port list is optional: module tb;
    let m;
    while ((m = re.exec(text))) out.push({ name: m[1], header: m[4] || '', body: m[5] });
    const used = new Set();
    for (const a of out) for (const b of out) if (a !== b && new RegExp('\\b' + b.name.replace(/\$/g, '\\$') + '\\s+(#\\s*\\(|[A-Za-z_][\\w$]*\\s*\\()').test(a.body)) used.add(b.name);
    return out.map(x => ({ name: x.name, top: !used.has(x.name), ports: ports(x) }));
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
    if (/\binitial\b/.test(text)) out.push({ level: 'warn', text: '"initial" blocks are ignored on a chip: use a reset.' });
    if (/#\s*\d/.test(text)) out.push({ level: 'warn', text: 'Delays (#10) are ignored on a chip.' });
    if (/\$(display|finish|monitor|readmemh|readmemb|random)\b/.test(text)) out.push({ level: 'warn', text: 'Simulation tasks ($display, $finish, $readmemh…) are not built into a chip.' });
    return out;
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
      setupViol: num(m, 'timing__setup_vio__count'), holdViol: num(m, 'timing__hold_vio__count'), slew: num(m, 'design__max_slew_violation__count'), cap: num(m, 'design__max_cap_violation__count'),
    };
    const bb = /([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/.exec(String(m.design__die__bbox || ''));
    if (bb) { o.w = +bb[3] - +bb[1]; o.h = +bb[4] - +bb[2]; if (o.dieArea == null) o.dieArea = o.w * o.h; }
    if (period > 0 && setup != null && period - setup > 0) o.fmax = 1000 / (period - setup);   // MHz (period in ns)
    o.problems = [];
    if (setup != null && setup < 0) o.problems.push(`Too slow for the clock: the slowest path misses by ${(-setup).toFixed(2)} ns. Use a longer clock period${o.fmax ? ' (it reaches about ' + o.fmax.toFixed(1) + ' MHz)' : ''} or shorten the logic between flip-flops.`);
    if (hold != null && hold < 0) o.problems.push(`Hold time is missed by ${(-hold).toFixed(2)} ns on at least one path.`);
    for (const [v, what] of [[o.drc, 'layout rule errors (Magic)'], [o.kdrc, 'layout rule errors (KLayout)'], [o.routeDrc, 'routing errors'], [o.lvs, 'differences between layout and netlist (LVS)'], [o.antenna, 'nets with an antenna violation'], [o.xor, 'differences between the two GDS writers']]) if (v) o.problems.push(`${v} ${what}.`);
    if (o.slew) o.problems.push(`${o.slew} pins switch too slowly (slew limit).`);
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
    const steps = job.steps || [], last = steps[steps.length - 1] || '', total = job.to === 'lint' ? 3 : job.to === 'synth' ? 8 : job.to === 'place' ? 32 : job.to === 'route' ? 48 : 78;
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

  // ---------- the workspace ----------
  function open(root, P) {
    const esc = P.esc, saved = P.settings('chip');
    const cfg = Object.assign({ files: null, name: '', top: '', clock: '', period: 20, pdk: 'sky130A', util: 40, die: '', last: '' }, saved);
    if (!cfg.files || !Object.keys(cfg.files).length) { const s = SAMPLES.counter; cfg.files = JSON.parse(JSON.stringify(s.files)); cfg.top = s.name; cfg.clock = 'clk'; }
    let cur = Object.keys(cfg.files)[0], st = null, job = null, timer = 0, closed = false, png = '', pngFor = '', runsList = [], viewer = null, simBusy = false;
    const base = (typeof AI !== 'undefined' && AI.websiteLocalOrigin) || '';
    const $ = s => root.querySelector(s);
    async function api(op, body) {
      let r;
      try { r = await fetch(base + '/api/chip-tools/' + op, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CircuitPilot-App': '1' }, body: JSON.stringify(body || {}) }); }
      catch (e) { const er = new Error('The chip tools run on your PC: start the CircuitPilot Windows app on this PC (or python server.py), then try again.'); er.offline = true; throw er; }
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { const er = new Error(j.error || 'The chip tools need the CircuitPilot app on this PC.'); er.offline = r.status === 404 || r.status === 405 || r.status === 501; throw er; }
      return j;
    }
    const save = () => P.saveSettings('chip', cfg);
    const fmt = (v, d = 2) => v == null ? '–' : (+v).toFixed(d);

    root.innerHTML = `<div class="pilot-side">
      <div class="card"><h3>Design</h3>
        <div class="field"><label>Start from</label><select id="cpSample"><option value="">an example…</option>${Object.entries(SAMPLES).map(([k, s]) => `<option value="${k}">${esc(s.name)}</option>`).join('')}</select></div>
        <div class="field"><label>Top module</label><select id="cpTop"></select></div>
        <div class="field"><label>Clock input</label><select id="cpClock"></select></div>
        <div class="field"><label>Clock period (ns)</label><input id="cpPeriod" type="number" min="0.5" step="0.5" value="${esc(cfg.period)}"></div>
        <div class="note" id="cpFreq"></div>
      </div>
      <div class="card"><h3>Process and size</h3>
        <div class="field"><label>Process</label><select id="cpPdk">${Object.entries(PDK_NAMES).map(([k, n]) => `<option value="${k}"${k === cfg.pdk ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></div>
        <div class="field"><label>Fill of the core (%)</label><input id="cpUtil" type="number" min="5" max="80" value="${esc(cfg.util)}"></div>
        <div class="field"><label>Fixed die, µm (w x h)</label><input id="cpDie" placeholder="automatic" value="${esc(cfg.die || '')}"></div>
        <div class="note">Lower fill gives the router more room. A very small design needs a low fill or a fixed die (for example 100 x 100) so that the power grid fits.</div>
      </div>
      <div class="card"><h3>Simulate</h3>
        <div style="display:flex;gap:6px;flex-wrap:wrap"><button id="cpSim">Run testbench</button><button id="cpMkTb">Add a testbench</button></div>
        <div class="note" id="cpSimNote"></div>
      </div>
      <div class="card"><h3>Build</h3>
        <div id="cpIssues"></div>
        <div style="display:flex;gap:6px;flex-wrap:wrap"><button id="cpBuild" class="primary">Build GDS</button><button id="cpSynth" title="Stops after synthesis: checks the Verilog and counts the cells in under a minute">Check only</button><button id="cpCancel" class="hidden">Cancel</button></div>
        <div class="note">Experimental. A build takes a few minutes for a small design. The first one also downloads the process files.</div>
      </div>
      <div class="card"><h3>Earlier builds</h3><div id="cpRuns" class="note">None yet.</div></div>
      <div class="card"><h3>Layout viewer</h3><button id="cpGds">Open a GDS file…</button><input id="cpGdsFile" type="file" accept=".gds,.gds2,.gdsii" class="hidden"><div class="note">Shows any GDS file from this computer. Nothing is uploaded.</div></div>
    </div>
    <div class="pilot-main">
      <div id="cpSetup"></div>
      <div class="card" style="padding-bottom:6px"><div class="tabs2" id="cpTabs"></div>
        <textarea id="cpCode" spellcheck="false" autocapitalize="off" autocomplete="off" style="width:100%;height:340px;box-sizing:border-box;font:12px/1.45 ui-monospace,Consolas,monospace;white-space:pre;tab-size:4;resize:vertical"></textarea>
        <div class="note" id="cpPorts"></div></div>
      <div id="cpSimOut"></div>
      <div id="cpRun"></div>
      <div id="cpAny"></div>
      <div id="cpOut"></div>
    </div>`;

    function drawTabs() {
      $('#cpTabs').innerHTML = Object.keys(cfg.files).map(n => `<button data-f="${esc(n)}" class="${n === cur ? 'on' : ''}"${isTb(n) ? ' title="Testbench: simulated, not built into the chip"' : ''}>${isTb(n) ? '▶ ' : ''}${esc(n)}</button>`).join('') + `<button id="cpAdd" title="Add a Verilog file">+</button><button id="cpOpen" title="Load .v files from this computer">Open…</button>${Object.keys(cfg.files).length > 1 ? '<button id="cpDel" title="Remove this file">Remove</button>' : ''}<input id="cpFile" type="file" accept=".v,.sv,.vh,.svh,text/plain" multiple class="hidden">`;
      $('#cpCode').value = cfg.files[cur] || '';
    }
    function drawDesign() {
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
      const issues = check(cfg);
      $('#cpIssues').innerHTML = issues.map(i => `<div class="warnbox"${i.level === 'error' ? ' style="border-color:var(--bad)"' : ''}>${esc(i.text)}</div>`).join('');
      const busy = job && job.state === 'running', ready = st && st.engine && st.image, bad = issues.some(i => i.level === 'error');
      $('#cpBuild').disabled = $('#cpSynth').disabled = busy || !ready || bad;
      $('#cpCancel').classList.toggle('hidden', !busy);
      const tb = benchOf(cfg.files);
      $('#cpSim').disabled = !tb || !ready || simBusy; $('#cpMkTb').classList.toggle('hidden', !!tb || !top);
      $('#cpSimNote').textContent = tb ? `${tb.file} runs in Icarus Verilog. Print PASS or FAIL with $display; $dumpfile gives the waveforms.` : 'A testbench is a Verilog file named like ' + (cfg.top || 'design') + '_tb.v. It is simulated and never built into the chip.';
    }
    function drawSetup() {
      const box = $('#cpSetup');
      if (!st) { box.innerHTML = ''; return; }
      if (st.offline) { box.innerHTML = `<div class="card bad"><h3>Runs on your PC</h3><div>${esc(st.message)}</div><div class="note">You can write and keep the Verilog here; building needs the CircuitPilot app with Docker Desktop on a Windows, Mac or Linux computer.</div></div>`; return; }
      if (st.engine && st.image && !st.setting_up) { box.innerHTML = ''; return; }
      const what = !st.docker ? 'Docker Desktop is not installed on this PC. Install it from docker.com (free for personal use), start it once, then press Set up.' : !st.engine ? 'Docker Desktop is installed but not running.' : 'The chip flow (LibreLane: 1.5 GB to download, 5.5 GB on disk) is not downloaded yet.';
      box.innerHTML = `<div class="card"><h3>Set up the chip tools (once)</h3><div>${esc(st.setting_up ? 'Setting up…' : what)}</div>${st.error ? `<div class="warnbox" style="border-color:var(--bad)">${esc(st.error)}</div>` : ''}
        <div style="margin:8px 0"><button id="cpSetupBtn" class="primary"${st.setting_up || !st.docker ? ' disabled' : ''}>${st.engine ? 'Download' : 'Start Docker and download'}</button> <button id="cpRecheck">Check again</button></div>
        ${st.setting_up || st.log ? `<pre class="small" style="max-height:140px;overflow:auto;white-space:pre-wrap;margin:0">${esc((st.log || '').split('\n').slice(-8).join('\n'))}</pre>` : ''}
        <div class="note">It uses LibreLane, the free Verilog-to-GDS flow (Yosys, OpenROAD, Magic, KLayout), and an open process. Nothing is sent anywhere: the build runs on this PC.</div></div>`;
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
    function drawOut() {
      const box = $('#cpOut');
      if (viewer && box.contains(document.querySelector('#cpView canvas'))) { viewer.destroy(); viewer = null; }
      if (!job || job.state === 'running') { box.innerHTML = ''; return; }
      const m = job.metrics || {}, s = summary(m, job), has = k => (job.files || []).includes(k);
      const head = job.state === 'done' ? (job.to ? 'Check finished' : s.clean ? 'GDS ready, all checks clean' : 'GDS ready, with findings') : job.state === 'cancelled' ? 'Cancelled' : job.state === 'stopped' ? 'Stopped (the app was closed)' : 'The build failed';
      const kpi = (v, label) => v == null || v === '–' ? '' : `<div class="kpi"><b>${v}</b><span>${label}</span></div>`;
      const size = s.w ? `${s.w.toFixed(0)} x ${s.h.toFixed(0)} µm` : s.dieArea ? `${Math.sqrt(s.dieArea).toFixed(0)} µm square` : null;
      const cellRows = Object.entries(job.cells || {}).sort((x, y) => y[1] - x[1]);
      const checks = [['Layout rules (Magic)', s.drc], ['Layout rules (KLayout)', s.kdrc], ['Routing', s.routeDrc], ['Layout matches netlist (LVS)', s.lvs], ['Antenna', s.antenna], ['Setup timing paths', s.setupViol], ['Hold timing paths', s.holdViol]].filter(c => c[1] != null);
      box.innerHTML = `<div class="card${job.state === 'failed' ? ' bad' : ''}"><h3>${esc(head)} · ${esc(job.top || '')} · ${esc(PDK_NAMES[job.pdk] || job.pdk || '')} · ${Math.floor(job.seconds / 60)} min ${job.seconds % 60} s</h3>
        ${job.error ? `<div class="warnbox" style="border-color:var(--bad);white-space:pre-wrap">${esc(job.error)}</div>` : ''}
        ${s.problems.map(p => `<div class="warnbox">${esc(p)}</div>`).join('')}
        <div class="kpis">${kpi(s.cells, 'cells')}${kpi(s.cellArea != null ? s.cellArea.toFixed(0) + ' µm²' : null, 'cell area')}${kpi(size, 'die')}${kpi(s.util != null ? (s.util * (s.util <= 1 ? 100 : 1)).toFixed(0) + ' %' : null, 'core filled')}
          ${kpi(s.fmax ? s.fmax.toFixed(s.fmax >= 100 ? 0 : 1) + ' MHz' : null, 'fastest clock')}${kpi(s.setup != null ? fmt(s.setup) + ' ns' : null, 'setup slack')}${kpi(s.hold != null ? fmt(s.hold) + ' ns' : null, 'hold slack')}
          ${kpi(s.power != null ? P.eng(s.power, 'W') : null, 'power')}${kpi(s.wire != null ? P.eng(s.wire * 1e-6, 'm') : null, 'wire length')}</div>
        ${checks.length ? `<table class="pt" style="max-width:420px"><tr><th>Check</th><th class="num">Errors</th></tr>${checks.map(c => `<tr><td>${c[0]}</td><td class="num" style="color:var(${c[1] ? '--bad' : '--ok, #3ecf8e'})">${c[1] ? c[1] : '0 ✓'}</td></tr>`).join('')}</table>` : ''}
        ${cellRows.length ? `<details style="margin-top:8px"${job.to ? ' open' : ''}><summary class="small muted">Cells used (${cellRows.reduce((n, c) => n + c[1], 0)} from synthesis, ${cellRows.length} kinds)</summary><table class="pt" style="max-width:420px"><tr><th>Cell</th><th>What it is</th><th class="num">Count</th></tr>${cellRows.map(c => `<tr><td><code>${esc(c[0])}</code></td><td class="muted">${esc(cellKind(c[0]))}</td><td class="num">${c[1]}</td></tr>`).join('')}</table></details>` : ''}
        ${(job.warnings || []).length ? `<details style="margin-top:6px"><summary class="small muted">${job.warnings.length} warnings from the flow</summary><pre class="small" style="max-height:200px;overflow:auto;white-space:pre-wrap">${esc(job.warnings.join('\n'))}</pre></details>` : ''}
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin:10px 0 4px">${has('gds') ? '<button class="primary" data-get="gds">Download GDS</button>' : ''}${has('netlist') ? '<button data-get="netlist">Gate netlist (.v)</button>' : ''}${has('def') ? '<button data-get="def">DEF</button>' : ''}<button data-get="metrics">All figures (.json)</button><button data-get="log">Log</button><button data-get="config">LibreLane config</button></div>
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
      drawAll(); drawRuns();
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
        const r = await api('build', { files: designOnly(cfg.files), top: cfg.top, clock: cfg.clock || '', period: +cfg.period || 20, pdk: cfg.pdk, util: +cfg.util || 40, die: die ? [+die[1], +die[2]] : null, to: to || '', name: cfg.top });
        cfg.last = r.id; save(); png = ''; pngFor = '';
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
    async function simulate() {
      const tb = benchOf(cfg.files); if (!tb) return;
      cfg.files[cur] = $('#cpCode').value; save(); simBusy = true; drawDesign();
      const box = $('#cpSimOut'); box.innerHTML = `<div class="card"><h3>Simulation</h3><div class="note">Running ${esc(tb.file)}…</div></div>`;
      try {
        const r = await api('sim', { files: cfg.files, top: tb.top }), v = verdict(r);
        box.innerHTML = `<div class="card${v.bad ? ' bad' : ''}"><h3>Simulation · ${esc(tb.top)} · ${r.seconds} s</h3><div style="margin-bottom:6px"><b style="color:var(${v.bad ? '--bad' : v.pass ? '--ok, #3ecf8e' : '--text'})">${esc(v.text)}</b></div>
          <pre class="small" style="max-height:220px;overflow:auto;white-space:pre-wrap;margin:0 0 8px">${esc(r.output || '(the testbench printed nothing)')}</pre>
          ${r.waves && r.waves.signals.length ? `<canvas id="cpWave" style="width:100%;display:block;border:1px solid var(--line);border-radius:6px"></canvas><div class="note">${r.waves.signals.length} signals over ${(t => +(r.waves.end * t.k).toPrecision(4) + ' ' + t.unit)(timeUnit(r.waves.timescale, r.waves.end))}. Buses are shown in hex.</div>` : '<div class="note">No waveforms: add $dumpfile("waves.vcd"); $dumpvars(0, ' + esc(tb.top) + '); to the testbench.</div>'}</div>`;
        if (r.waves && r.waves.signals.length) drawWaves($('#cpWave'), r.waves);
      } catch (e) { box.innerHTML = `<div class="card bad"><h3>Simulation</h3><div>${esc(e.message)}</div></div>`; }
      simBusy = false; drawDesign();
    }
    async function get(kind) {
      try {
        const f = await api('file', { id: job.id, kind }), a = b64bytes(f.b64);
        const name = kind === 'log' ? job.top + '-build.log' : kind === 'config' ? job.top + '-librelane.json' : kind === 'metrics' ? job.top + '-metrics.json' : f.name;
        if (window.PCBgoAndroid && PCBgoAndroid.save) { PCBgoAndroid.save(name, 'application/octet-stream', f.b64); return; }
        const url = URL.createObjectURL(new Blob([a], { type: 'application/octet-stream' })), l = document.createElement('a');
        l.href = url; l.download = name; document.body.appendChild(l); l.click(); l.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
      } catch (e) { P.toast(e.message, 6000); }
    }

    root.addEventListener('click', async e => {
      const t = e.target;
      if (t.dataset.f) { cfg.files[cur] = $('#cpCode').value; cur = t.dataset.f; drawTabs(); return; }
      if (t.id === 'cpAdd') { const n = (prompt('File name', 'module' + (Object.keys(cfg.files).length + 1) + '.v') || '').trim().replace(/[^\w.-]/g, '_'); if (!n) return; const name = /\.(v|sv|vh|svh)$/i.test(n) ? n : n + '.v'; if (cfg.files[name] == null) cfg.files[name] = `module ${name.replace(/\.\w+$/, '')} (\n    input  wire clk\n);\n\nendmodule\n`; cfg.files[cur] = $('#cpCode').value; cur = name; save(); drawTabs(); drawDesign(); return; }
      if (t.id === 'cpDel') { if (!confirm('Remove ' + cur + ' from this design?')) return; delete cfg.files[cur]; cur = Object.keys(cfg.files)[0]; save(); drawTabs(); drawDesign(); return; }
      if (t.id === 'cpOpen') { $('#cpFile').click(); return; }
      if (t.id === 'cpMkTb') { const mod = modules(designOnly(cfg.files)).find(m => m.name === cfg.top); if (!mod) return; cfg.files[cur] = $('#cpCode').value; const name = cfg.top + '_tb.v'; cfg.files[name] = makeBench(mod, cfg.clock, cfg.period); cur = name; save(); drawTabs(); drawDesign(); return; }
      if (t.id === 'cpSim') return simulate();
      if (t.id === 'cpBuild') return start('');
      if (t.id === 'cpSynth') return start('synth');
      if (t.id === 'cpCancel') { try { await api('cancel', { id: job.id }); } catch (er) { } return tick(); }
      if (t.id === 'cpSetupBtn') { try { st = await api('setup'); } catch (er) { P.toast(er.message, 6000); } drawSetup(); if (!timer) timer = setInterval(tick, 1500); return; }
      if (t.id === 'cpRecheck') return refresh();
      if (t.dataset.get) return get(t.dataset.get);
      if (t.dataset.gdsview) { t.disabled = true; try { const f = await api('file', { id: job.id, kind: 'gds' }); showGds(b64bytes(f.b64).buffer, $('#cpView')); t.parentNode.remove(); } catch (er) { t.disabled = false; P.toast(er.message, 6000); } return; }
      if (t.id === 'cpGds') { $('#cpGdsFile').click(); return; }
      if (t.dataset.run) { e.preventDefault(); try { job = await api('job', { id: t.dataset.run, metrics: 1, tail: 6000 }); cfg.last = job.id; drawRun(); drawOut(); drawDesign(); if (job.state === 'running' && !timer) timer = setInterval(tick, 1500); } catch (er) { P.toast(er.message); } return; }
      if (t.dataset.rm) { e.preventDefault(); if (!confirm('Delete this build and its files from this PC?')) return; try { await api('remove', { id: t.dataset.rm }); if (job && job.id === t.dataset.rm) { job = null; drawRun(); drawOut(); } runsList = (await api('runs')).runs || []; drawRuns(); } catch (er) { P.toast(er.message); } }
    });
    root.addEventListener('change', e => {
      const t = e.target;
      if (t.id === 'cpSample') { const s = SAMPLES[t.value]; t.value = ''; if (!s) return; if (!confirm('Replace the Verilog of this design with the example "' + s.name + '"?')) return; cfg.files = JSON.parse(JSON.stringify(s.files)); cfg.top = s.name; cfg.clock = 'clk'; cur = Object.keys(cfg.files)[0]; save(); drawTabs(); drawDesign(); return; }
      if (t.id === 'cpFile') { const fs = [...t.files]; Promise.all(fs.map(f => f.text().then(x => [f.name.replace(/[^\w.-]/g, '_'), x]))).then(list => { for (const [n, x] of list) { cfg.files[n] = x; cur = n; } cfg.top = ''; cfg.clock = ''; save(); drawTabs(); drawDesign(); }); t.value = ''; return; }
      if (t.id === 'cpGdsFile') { const f = t.files[0]; t.value = ''; if (!f) return; f.arrayBuffer().then(buf => { $('#cpAny').innerHTML = `<div class="card"><h3>${esc(f.name)}</h3><div id="cpAnyView"></div></div>`; showGds(buf, $('#cpAnyView')); }); return; }
      if (t.id === 'cpTop') { cfg.top = t.value; cfg.clock = ''; }
      if (t.id === 'cpClock') cfg.clock = t.value || null;
      if (t.id === 'cpPeriod') cfg.period = Math.max(0.5, +t.value || 20);
      if (t.id === 'cpPdk') cfg.pdk = t.value;
      if (t.id === 'cpUtil') cfg.util = Math.max(5, Math.min(80, +t.value || 40));
      if (t.id === 'cpDie') cfg.die = t.value.trim();
      if (/^cp(Top|Clock|Period|Pdk|Util|Die)$/.test(t.id)) { save(); drawDesign(); }
    });
    let typing = 0;
    $('#cpCode').addEventListener('input', () => { cfg.files[cur] = $('#cpCode').value; clearTimeout(typing); typing = setTimeout(() => { save(); drawDesign(); }, 600); });
    $('#cpCode').addEventListener('keydown', e => {
      if (e.key !== 'Tab') return;
      e.preventDefault(); const a = e.target, s = a.selectionStart; a.setRangeText('    ', s, a.selectionEnd, 'end'); a.dispatchEvent(new Event('input'));
    });
    drawTabs(); drawDesign(); refresh();
    return () => { closed = true; if (viewer) viewer.destroy(); clearInterval(timer); clearTimeout(typing); cfg.files[cur] = $('#cpCode') ? $('#cpCode').value : cfg.files[cur]; save(); };
  }

  return { open, modules, ports, check, summary, progress, phaseOf, guessClock, cellKind, isTb, designOnly, benchOf, makeBench, verdict, hex, timeUnit, SAMPLES };
})();
if (typeof Pilots !== 'undefined') Pilots.register({ id: 'chip', name: 'ChipPilot', icon: '▣', blurb: 'Verilog to GDS (experimental)',
  long: 'Experimental chip design: write Verilog, build it with the free LibreLane flow on this PC and get the GDS layout, with cell count, speed, power and the layout checks.', open: ChipPilot.open });
if (typeof module !== 'undefined') module.exports = ChipPilot;
