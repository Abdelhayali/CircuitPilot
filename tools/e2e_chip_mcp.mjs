// ChipPilot through the MCP server: an AI client writes Verilog, simulates and builds with the chip_* tools.
// A CircuitPilot server and the MCP server (HTTP mode) on a temporary data folder. Needs the chip tools set up for
// the simulation and build parts (they are skipped otherwise).   node tools/e2e_chip_mcp.mjs [--build]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-chipmcp-')), sleep = ms => new Promise(r => setTimeout(r, ms)), kids = [];
let failed = 0, passed = 0;
const ok = (c, what) => { if (c) { passed++; console.log('  ok   ' + what); } else { failed++; console.log('  FAIL ' + what); } };
const port = 6700 + Math.floor(Math.random() * 200), mport = port + 1000, env = Object.assign({}, process.env, { CP_DATA_DIR: tmp, CP_PASSWORD: '', CP_URL: 'http://127.0.0.1:' + port, CP_PROJECT: '', CP_APP_EXE: '' });
kids.push(spawn('python', ['server.py', String(port)], { cwd: root, env, stdio: 'ignore' }));
for (let i = 0; i < 80; i++) { try { if ((await fetch(env.CP_URL + '/api/projects')).ok) break; } catch (e) { } await sleep(250); }
kids.push(spawn('node', ['mcp/circuitpilot-mcp.mjs', '--http', String(mport)], { cwd: root, env, stdio: 'ignore' }));
const M = 'http://127.0.0.1:' + mport;
// the MCP server's HTTP mode asks for the app password when access-password.txt exists next to server.py
let pw = ''; try { pw = fs.readFileSync(path.join(root, 'access-password.txt'), 'utf8').trim(); } catch (e) { }
const auth = pw ? { authorization: 'Bearer ' + pw } : {};
for (let i = 0; i < 80; i++) { try { if ((await fetch(M + '/tools', { headers: auth })).ok) break; } catch (e) { } await sleep(250); }
const call = async (name, input = {}) => { const r = await fetch(M + '/tools/' + name, { method: 'POST', headers: Object.assign({ 'content-type': 'application/json' }, auth), body: JSON.stringify(input) }); const j = await r.json().catch(() => ({})); return j && j.result !== undefined ? j.result : j; };
try {
  const list = await (await fetch(M + '/tools', { headers: auth })).json(), names = (list.tools || list).map(t => t.name);
  ok(['chip_status', 'chip_setup', 'chip_get_design', 'chip_set_design', 'chip_simulate', 'chip_build', 'chip_job', 'chip_cancel'].every(n => names.includes(n)), 'the MCP server lists the chip tools');
  const st = await call('chip_status');
  ok(typeof st.ready === 'boolean' && typeof st.next === 'string', 'chip_status: ready ' + st.ready + (st.how ? ' (' + st.how + ')' : '') + ', next: ' + st.next);
  const p = await call('create_project', { name: 'MCP chip test' });
  ok(!!(p.id || p.project || p.name), 'a project to work in: ' + JSON.stringify(p).slice(0, 80));
  const pr = await call('chip_process'), ps = pr.processes || [];
  ok(pr.chosen === null && ['ihp-sg13g2', 'sky130A', 'gf180mcuD'].every(k => ps.some(q => q.id === k && q.full_chip_with_pads && q.analog_layout)), 'chip_process lists the processes, none chosen yet');
  const g = await call('chip_process', { process: 'gf180mcuD' }); await call('chip_analog_set', { template: 'comp' }); const ga = await call('chip_analog_get');
  ok(g.chosen && g.chosen.supply_V === 3.3 && /nfet_03v3/.test(JSON.stringify(ga)) && !/sg13_/.test(JSON.stringify(ga.netlist || ga)) && (await call('chip_process')).chosen === 'gf180mcuD', 'the process is chosen first and a library block comes with its devices: ' + JSON.stringify(g).slice(0, 160));
  ok(/no process|unknown|not/i.test(JSON.stringify(await call('chip_process', { process: 'nothing' }).catch(e => ({ error: String(e) })))), 'an unknown process is refused');
  await call('chip_process', { process: 'ihp-sg13g2' });
  const design = `module blink (input wire clk, input wire rst_n, output reg led);
    reg [3:0] n;
    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin n <= 4'd0; led <= 1'b0; end
        else begin n <= n + 4'd1; if (n == 4'd15) led <= ~led; end
    end
endmodule
`;
  const tb = good => `\`timescale 1ns/1ps
module blink_tb;
    reg clk = 0, rst_n = 0; wire led;
    blink dut (.clk(clk), .rst_n(rst_n), .led(led));
    always #10 clk = ~clk;
    initial begin
        $dumpfile("waves.vcd"); $dumpvars(0, blink_tb);
        #45 rst_n = 1;
        repeat (16) @(negedge clk);
        if (led === 1'b${good ? 1 : 0}) $display("PASS: led toggled after 16 cycles"); else $display("FAIL: led = %b", led);
        $finish;
    end
endmodule
`;
  let r = await call('chip_set_design', { files: { 'blink.v': design.replace('endmodule', '') } });
  ok((r.findings || []).some(f => /^error/.test(f)), 'a broken file is reported: ' + JSON.stringify(r.findings).slice(0, 120));
  r = await call('chip_set_design', { files: { 'blink.v': design, 'blink_tb.v': tb(false) }, period_ns: 25 });
  ok(r.top === 'blink' && r.clock === 'clk' && r.period_ns === 25 && r.testbench === 'blink_tb.v' && !(r.findings || []).some(f => /^error/.test(f)), 'chip_set_design finds top, clock and testbench: ' + JSON.stringify({ top: r.top, clock: r.clock, ports: r.ports }));
  r = await call('chip_get_design');
  ok(Object.keys(r.files || {}).length === 2 && /module blink/.test(r.files['blink.v']) && r.build === 'core', 'chip_get_design returns the files kept with the project');
  r = await call('chip_set_design', { build: 'chip' });
  ok(r.process === 'ihp-sg13g2' && r.chip && r.chip.pads === 7 && r.chip.die_um[0] >= 1000 && Object.keys(r.files || {}).length === 0, 'build: chip gives the pad ring: ' + JSON.stringify(r.chip).slice(0, 150));
  r = await call('chip_set_design', { build: 'core', process: 'sky130A' });
  ok(r.build === 'core' && r.process === 'sky130A' && !r.chip, 'back to a core block on sky130');
  r = await call('chip_build', { check_only: true });
  if (!st.ready) ok(/set up/i.test(r.error || JSON.stringify(r)), 'without the chip tools a build says to set up first');
  else {
    ok(r.id && /check/.test(r.kind || ''), 'chip_build {check_only} starts: ' + JSON.stringify(r).slice(0, 120));
    for (let i = 0; i < 12 && r.state === 'running'; i++) r = await call('chip_job', { wait_seconds: 50 });
    ok(r.state === 'done' && r.cells > 0 && r.cells_used && Object.keys(r.cells_used).length > 1, 'the check finishes with a cell count: ' + r.cells + ' cells in ' + r.seconds + ' s');
    let s = await call('chip_simulate');
    ok(s.failed === true && /FAIL: led = 1/.test(s.output || ''), 'chip_simulate reports the failing testbench: ' + s.verdict);
    await call('chip_set_design', { files: { 'blink_tb.v': tb(true) } });
    s = await call('chip_simulate');
    ok(s.passed === true && /PASS: led toggled/.test(s.output || '') && (s.signals || []).includes('led'), 'after the fix it passes: ' + s.verdict + ' ' + JSON.stringify(s.signals));
    if (process.argv.includes('--build')) {
      r = await call('chip_build');
      ok(!!r.id, 'chip_build starts the full flow: ' + JSON.stringify(r).slice(0, 110));
      for (let i = 0; i < 40 && r.state === 'running'; i++) r = await call('chip_job', { wait_seconds: 50 });
      ok(r.state === 'done' && r.clean === true && r.checks && r.checks.lvs === 0 && r.checks.magic_drc === 0, 'the build ends clean: ' + JSON.stringify({ cells: r.cells, die: r.die_um, MHz: r.fastest_clock_MHz, checks: r.checks }));
      ok(r.files && /blink\.gds$/.test(r.files.gds || '') && fs.existsSync(r.files.gds) && fs.statSync(r.files.gds).size > 10000, 'the GDS is on disk: ' + (r.files && r.files.gds));
    }
  }
} catch (e) { failed++; console.log('  FAIL ' + (e.stack || e)); }
finally { for (const k of kids) { try { k.kill(); } catch (e) { } } await sleep(600); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { } }
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
