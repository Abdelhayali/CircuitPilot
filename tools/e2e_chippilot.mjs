// ChipPilot in a real browser: the editor, the checks before a build and, with --build, a real Verilog-to-GDS run
// (needs Docker with the LibreLane image; a few minutes). The build folder is a temporary one.
//   node tools/e2e_chippilot.mjs [--build] [--shots <folder>]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-chip-')), sleep = ms => new Promise(r => setTimeout(r, ms)), kids = [];
const shots = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : null;
if (shots) fs.mkdirSync(shots, { recursive: true });
let failed = 0, passed = 0;
const ok = (c, what) => { if (c) { passed++; console.log('  ok   ' + what); } else { failed++; console.log('  FAIL ' + what); } };
const port = 6200 + Math.floor(Math.random() * 300), dbg = 9300 + Math.floor(Math.random() * 500), url = 'http://127.0.0.1:' + port;
const keep = process.argv.includes('--data') ? process.argv[process.argv.indexOf('--data') + 1] : null;   // an existing data folder with builds (not deleted)
fs.mkdirSync(path.join(tmp, 'data'));
kids.push(spawn('python', ['server.py', String(port)], { cwd: root, env: Object.assign({}, process.env, { CP_DATA_DIR: keep || path.join(tmp, 'data'), CP_PASSWORD: '' }), stdio: 'ignore' }));
const exe = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p => fs.existsSync(p));
if (!exe) { console.log('No Edge or Chrome found: test skipped'); process.exit(0); }
kids.push(spawn(exe, ['--headless=new', '--remote-debugging-port=' + dbg, '--user-data-dir=' + path.join(tmp, 'browser'), '--no-first-run', '--window-size=1500,950', 'about:blank'], { stdio: 'ignore' }));
for (let i = 0; i < 80; i++) { try { if ((await fetch(url + '/api/projects')).ok && (await fetch('http://127.0.0.1:' + dbg + '/json/version')).ok) break; } catch (e) { } await sleep(250); }

const t = await (await fetch('http://127.0.0.1:' + dbg + '/json/new?about:blank', { method: 'PUT' })).json(), ws = new WebSocket(t.webSocketDebuggerUrl), wait = new Map(), errors = [];
let id = 0;
await new Promise(r => ws.addEventListener('open', r));
ws.addEventListener('message', e => {
  const m = JSON.parse(e.data);
  if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') { const d = m.params.exceptionDetails; errors.push((d.exception?.description || d.text) + ' @ ' + (d.url || '') + ':' + d.lineNumber + ':' + d.columnNumber); }
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map(a => a.value || a.description).join(' '));
});
const send = (method, params = {}) => { const n = ++id; ws.send(JSON.stringify({ id: n, method, params })); return new Promise(r => wait.set(n, r)); };
const ev = async expression => { const r = await send('Runtime.evaluate', { expression: `(async () => { return ${expression}; })()`, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error('page: ' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text) + '\n  in: ' + expression.slice(0, 160)); return r.result.result.value; };
const until = async (expr, what, ms = 15000) => { for (let k = 0; k < ms; k += 250) { if (await ev(expr).catch(() => false)) return; await sleep(250); } throw new Error('timed out waiting for ' + what); };
const shot = async name => { if (!shots) return; const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(shots, name + '.png'), Buffer.from(r.result.data, 'base64')); };
const text = sel => ev(`document.querySelector(${JSON.stringify(sel)}).innerText`);
const click = async (sel, ms = 500) => { await ev(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (!b) throw new Error('nothing matches ' + ${JSON.stringify(sel)}); b.click(); })()`); await sleep(ms); };

const BUILD = process.argv.includes('--build');
try {
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('cp.welcome.seen', '9999'); localStorage.setItem('cp.github.auto', ''); } catch (e) { } window.confirm = () => true; window.alert = () => { }; window.prompt = (q, d) => d;` });
  await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 950, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  await until(`typeof Projects !== 'undefined' && Projects.online === true && typeof Pilots !== 'undefined' && Pilots.tools.some(t => t.id === 'chip')`, 'the page with ChipPilot');
  await ev(`Projects.create('Chip test')`); await sleep(600);
  await click('#btnPilots'); ok(/ChipPilot/.test(await text('#pilotList')), 'the Tools button lists ChipPilot');
  await ev(`Pilots.open('chip')`); await until(`!!document.querySelector('#cpCode')`, 'the editor');
  await sleep(1500);
  ok(/module counter/.test(await ev(`document.querySelector('#cpCode').value`)), 'starts with the counter example');
  ok((await ev(`document.querySelector('#cpTop').value`)) === 'counter' && (await ev(`document.querySelector('#cpClock').value`)) === 'clk', 'top module and clock found');
  ok(/5 ports, 12 pins/.test(await text('#cpPorts')), 'counts ports and pins: ' + (await text('#cpPorts')));
  ok(/50\.0 MHz/.test(await text('#cpFreq')), 'shows the clock target');
  // a mistake is named before any build
  await ev(`(() => { const a = document.querySelector('#cpCode'); a.value = a.value.replace('endmodule', ''); a.dispatchEvent(new Event('input')); })()`); await sleep(900);
  ok(/endmodule|No complete module/.test(await text('#cpIssues')) && await ev(`document.querySelector('#cpBuild').disabled`), 'a missing endmodule blocks the build: ' + (await text('#cpIssues')).slice(0, 80));
  // the ALU example: two files, hierarchy
  await ev(`(() => { const s = document.querySelector('#cpSample'); s.value = 'alu'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(500);
  ok((await ev(`document.querySelectorAll('#cpTabs [data-f]').length`)) === 2 && (await ev(`document.querySelector('#cpTop').value`)) === 'alu', 'the ALU example has two files, top alu');
  ok((await text('#cpIssues')).trim() === '', 'no findings on the example');
  ok(!!(await ev(`Model.S.pilots && Model.S.pilots.chip && Model.S.pilots.chip.files['adder.v']`)), 'the Verilog is kept in the design');
  const st = await ev(`fetch('/api/chip-tools/status', { method: 'POST', headers: { 'X-CircuitPilot-App': '1', 'Content-Type': 'application/json' }, body: '{}' }).then(r => r.json())`);
  ok(typeof st.ready === 'boolean' && typeof st.wsl === 'boolean', 'the server reports the chip tools: ready ' + st.ready + ' (' + (st.how || 'not set up') + '), WSL ' + st.wsl + ', Docker ' + st.docker);
  const no = await ev(`fetch('/api/chip-tools/status', { method: 'POST', body: '{}' }).then(r => r.status)`);
  ok(no === 403, 'other pages cannot call the chip tools (' + no + ')');
  if (!(st.ready)) await until(`/Set up the chip tools/i.test(document.querySelector('#cpSetup').innerText)`, 'the set-up card', 12000).then(() => ok(true, 'not set up: the tool says how to set up'), () => ok(false, 'not set up: the tool says how to set up'));
  // full chip: pad ring, own process, own blocks
  await ev(`(() => { const s = document.querySelector('#cpSample'); s.value = 'counter'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(600);
  await ev(`(() => { const s = document.querySelector('#cpKind'); s.value = 'chip'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(600);
  ok((await ev(`document.querySelector('#cpPdk').value`)) === 'sky130A' && /1.8 V/.test(await text('#cpChipNote')), 'Full chip stays on the chosen process, which has its own pads');
  await ev(`(() => { const s = document.querySelector('#cpPdk'); s.value = 'ihp-sg13g2'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(500);
  let note = await text('#cpChipNote');
  ok(/16 pads/.test(note) && /12 digital/.test(note) && /4 supply/.test(note) && /1060 x 1060 µm/.test(note) && /seal ring/.test(note), 'the pad ring is described: ' + note.slice(0, 90));
  ok(!!(await ev(`document.querySelector('#cpDrive')`)) && !(await ev(`document.querySelector('#cpUtil')`)), 'pad drive replaces fill and die');
  await ev(`(() => { const a = document.querySelector('#cpCode'); a.value = a.value.replace('input  wire       en,', 'input  wire       en,\\n    inout  wire       vin,'); a.dispatchEvent(new Event('input')); })()`); await sleep(900);
  note = await text('#cpChipNote'); ok(/17 pads/.test(note) && /1 analog/.test(note), 'an inout port becomes an analog pad: ' + note.slice(0, 60));
  await ev(`(() => { const s = document.querySelector('#cpPdk'); s.value = 'own'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(500);
  ok(!!(await ev(`document.querySelector('#cpOwnRoot')`)) && /folder and the name of your own process|IHP/.test(await text('#cpIssues')), 'My own process asks for its folder: ' + (await text('#cpIssues')).slice(0, 110).replace(/\n/g, ' | '));
  await ev(`(() => { const s = document.querySelector('#cpKind'); s.value = 'core'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(300);
  await ev(`(() => { for (const [id, v] of [['cpOwnRoot', 'D:\\\\no\\\\such\\\\pdk'], ['cpOwnPdk', 'mypdk']]) { const i = document.querySelector('#' + id); i.value = v; i.dispatchEvent(new Event('change', { bubbles: true })); } })()`); await sleep(500);
  ok((await ev(`Model.S.pilots.chip.ownPdk`)) === 'mypdk' && !/own process/.test(await text('#cpIssues')), 'the own process is kept with the design');
  if (st.ready) {
    const r = await ev(`fetch('/api/chip-tools/build', { method: 'POST', headers: { 'X-CircuitPilot-App': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ files: { 'a.v': 'module a (input x, output y); assign y = x; endmodule' }, top: 'a', own: { root: 'D:\\\\no\\\\such\\\\pdk', pdk: 'mypdk' } }) }).then(r => r.json())`);
    ok(/does not exist/.test(r.error || ''), 'a process folder that is not on the PC is refused: ' + (r.error || JSON.stringify(r)).slice(0, 80));
  }
  await ev(`document.querySelector('#cpAddBlock').click()`); await sleep(400);
  ok((await ev(`document.querySelectorAll('#cpBlocks [data-blk]').length`)) === 1, 'Add a block opens a row');
  await ev(`(() => { for (const [k, v] of [['name', 'my_adc'], ['gds', 'my_adc.gds'], ['lef', 'my_adc.lef'], ['inst', 'u_adc']]) { const i = document.querySelector('[data-bk="' + k + '"]'); i.value = v; i.dispatchEvent(new Event('change', { bubbles: true })); } })()`); await sleep(500);
  ok(/My files folder/.test(await text('#cpIssues')), 'own blocks need the files folder');
  await ev(`(() => { const i = document.querySelector('#cpExtra'); i.value = '{ bad'; i.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(400);
  ok(/not valid JSON/.test(await text('#cpIssues')), 'broken extra settings are named');
  await shot('chip-1b-own');
  await ev(`(() => { document.querySelector('[data-bkdel]').click(); const i = document.querySelector('#cpExtra'); i.value = ''; i.dispatchEvent(new Event('change', { bubbles: true })); const s = document.querySelector('#cpPdk'); s.value = 'sky130A'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(500);
  ok((await text('#cpIssues')).trim() === '', 'back to a plain core block: no findings');
  await ev(`(() => { const s = document.querySelector('#cpSample'); s.value = 'alu'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(500);
  await shot('chip-1-editor');
  // the layout viewer on a small GDS made here
  await ev(`(() => {
    const recs = [], rec = (t, d, b = []) => { const len = 4 + b.length; recs.push(len >> 8, len & 255, t, d, ...b); };
    const i2 = (...v) => v.flatMap(x => [(x >> 8) & 255, x & 255]), i4 = (...v) => v.flatMap(x => [(x >>> 24) & 255, (x >>> 16) & 255, (x >>> 8) & 255, x & 255]), tx = s => [...s].map(c => c.charCodeAt(0));
    rec(0, 2, i2(600)); rec(3, 5, [0x3e, 0x41, 0x89, 0x37, 0x4b, 0xc6, 0xa7, 0xf0, 0x39, 0x44, 0xb8, 0x2f, 0xa0, 0x9b, 0x5a, 0x54]);
    rec(5, 2, i2(...Array(12).fill(0))); rec(6, 6, tx('cell')); rec(8, 0); rec(13, 2, i2(68)); rec(14, 2, i2(20)); rec(16, 3, i4(0, 0, 400, 0, 400, 900, 0, 900, 0, 0)); rec(17, 0); rec(7, 0);
    rec(5, 2, i2(...Array(12).fill(0))); rec(6, 6, tx('tops')); rec(11, 0); rec(18, 6, tx('cell')); rec(19, 2, i2(8, 4)); rec(16, 3, i4(0, 0, 8000, 0, 0, 6000)); rec(17, 0); rec(7, 0); rec(4, 0);
    const f = new File([new Uint8Array(recs)], 'test.gds'), dt = new DataTransfer(); dt.items.add(f);
    const inp = document.querySelector('#cpGdsFile'); inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true }));
  })()`); await sleep(900);
  ok(/tops · 7\.4 x 5\.4 µm · 32 cells/.test(await text('#cpAnyView .gv-info')), 'the viewer opens a GDS file: ' + (await text('#cpAnyView .gv-info')));
  ok((await ev(`(() => { const c = document.querySelector('#cpAnyView canvas'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 2] > 120 && d[i + 3] > 0) n++; return n; })()`)) > 5000, 'the viewer draws the cells');
  await shot('chip-2-viewer');

  if (keep) {
    console.log('An earlier build from ' + keep);
    await until(`!!document.querySelector('#cpRuns [data-run]')`, 'the list of earlier builds', 15000);
    await click('#cpRuns [data-run]', 2500);
    const out = await text('#cpOut');
    ok(/GDS ready|Check finished/i.test(out), 'an earlier build opens: ' + out.split('\n')[0]);
    if (await ev(`!!document.querySelector('#cpOut [data-gdsview]')`)) {
      await click('#cpOut [data-gdsview]', 3000);
      ok(/ · [\d.]+ x [\d.]+ µm · \d+ cells/.test(await ev(`(document.querySelector('#cpView .gv-info') || document.querySelector('#cpView') || { innerText: 'no #cpView' }).innerText`)), 'the viewer shows the built layout: ' + (await ev(`(document.querySelector('#cpView') || { innerText: 'no #cpView' }).innerText.slice(0, 200)`)));
      await ev(`document.querySelector('#cpView').scrollIntoView()`); await sleep(800); await shot('chip-4-result');
    }
  }
  if ((BUILD || process.argv.includes('--sim')) && st.ready) {
    console.log('Simulation (counter testbench, Icarus Verilog)');
    await ev(`(() => { const s = document.querySelector('#cpSample'); s.value = 'counter'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(1200);
    ok((await ev(`document.querySelectorAll('#cpTabs [data-f]').length`)) === 2 && (await ev(`document.querySelector('#cpTop').value`)) === 'counter', 'the counter example has a testbench, and the top stays counter');
    await click('#cpSim', 500);
    await until(`/Passed|fail|error|compile/i.test(document.querySelector('#cpSimOut').innerText) && !/Running/.test(document.querySelector('#cpSimOut').innerText)`, 'the simulation', 90000);
    let so = await text('#cpSimOut');
    ok(/Passed\./.test(so) && /PASS: count = 10 after 10 cycles/.test(so), 'the testbench passes: ' + so.split('\n').slice(0, 2).join(' | '));
    ok(/signals over 320 ns/.test(so) && (await ev(`(() => { const c = document.querySelector('#cpWave'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 1] > 180 && d[i] < 120 && d[i + 3] > 0) n++; return n; })()`)) > 300, 'waveforms are drawn');
    await ev(`document.querySelector('#cpSimOut').scrollIntoView()`); await sleep(400); await shot('chip-2b-simulation');
    // a wrong design is caught
    await ev(`(() => { const a = document.querySelector('#cpCode'); a.value = a.value.replace("count + 8'd1", "count + 8'd3"); a.dispatchEvent(new Event('input')); })()`); await sleep(900);
    await click('#cpSim', 500);
    await until(`/failure|Passed|compile/i.test(document.querySelector('#cpSimOut').innerText) && !/Running/.test(document.querySelector('#cpSimOut').innerText)`, 'the second simulation', 90000);
    so = await text('#cpSimOut');
    ok(/reports a failure/.test(so) && /FAIL: count = 30, expected 10/.test(so), 'a wrong design fails its testbench');
    // a generated testbench for a design without one
    await ev(`(() => { const s = document.querySelector('#cpSample'); s.value = 'pwm'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(800);
    ok(await ev(`document.querySelector('#cpSim').disabled && !document.querySelector('#cpMkTb').classList.contains('hidden')`), 'without a testbench the tool offers to add one');
    await click('#cpMkTb', 800);
    ok(/module pwm_tb;/.test(await ev(`document.querySelector('#cpCode').value`)) && (await ev(`document.querySelector('#cpTop').value`)) === 'pwm', 'Add a testbench writes pwm_tb.v');
    await click('#cpSim', 500);
    await until(`/Finished|Passed|failure|compile|error/i.test(document.querySelector('#cpSimOut').innerText) && !/Running/.test(document.querySelector('#cpSimOut').innerText)`, 'the third simulation', 90000);
    so = await text('#cpSimOut');
    ok(/Finished\./.test(so) && /done at/.test(so) && /signals over/.test(so), 'the generated testbench runs: ' + so.split('\n').slice(1, 3).join(' | ').slice(0, 120));
  }
  if ((BUILD || process.argv.includes('--sim')) && st.ready) {
    console.log('AI assistant (a scripted model, the real simulator)');
    const tog = fix => `module tog (\n    input  wire clk,\n    input  wire rst_n,\n    output reg  q\n);\n    always @(posedge clk or negedge rst_n) begin\n        if (!rst_n) q <= 1'b0;\n        else        q <= ${fix ? '~q' : 'q'};\n    end\nendmodule`;
    const tb = `module tog_tb;\n    reg clk = 0, rst_n = 0; wire q;\n    tog dut (.clk(clk), .rst_n(rst_n), .q(q));\n    always #10 clk = ~clk;\n    initial begin\n        $dumpfile("waves.vcd"); $dumpvars(0, tog_tb);\n        #45 rst_n = 1;\n        @(negedge clk);\n        if (q === 1'b1) $display("PASS: q toggled"); else $display("FAIL: q = %b", q);\n        $finish;\n    end\nendmodule`;
    const replies = [
      `I wrote a toggle flip-flop and a testbench.\n\n=== FILE: tog.v ===\n${tog(false)}\n=== END ===\n=== FILE: tog_tb.v ===\n${tb}\n=== END ===\nTOP: tog\nCLOCK: clk\nPERIOD: 10\nNEXT: simulate`,
      `The register kept its value instead of inverting it. Fixed.\n\n=== FILE: tog.v ===\n${tog(true)}\n=== END ===\nNEXT: simulate`,
      `The testbench passes now. Say "build" when you want the layout.\nNEXT: ask`];
    await ev(`(() => { window.__ai = []; const replies = ${JSON.stringify(replies)}; AI.modelReady = () => true; AI.currentModel = () => ({ label: 'test model' }); AI.complete = async (sys, prompt) => { window.__ai.push({ sys, prompt }); return replies[Math.min(window.__ai.length - 1, replies.length - 1)]; }; Pilots.close(); Pilots.open('chip'); })()`);
    await until(`!!document.querySelector('#cpAsk')`, 'the chat box'); await sleep(1500);
    ok(/test model/.test(await text('#cpChatCard')) && /Tell the assistant/.test(await text('#cpChat')), 'the chat box shows the model and an invitation');
    await ev(`(() => { document.querySelector('#cpAsk').value = 'Make a flip-flop that toggles every clock'; document.querySelector('#cpSend').click(); })()`);
    await until(`/passes now/.test(document.querySelector('#cpChat').innerText) && document.querySelector('#cpStop').classList.contains('hidden')`, 'the assistant to finish', 120000);
    const ai = await ev(`window.__ai.map(x => ({ sys: x.sys.length, prompt: x.prompt }))`);
    ok(ai.length === 3, 'three turns: write, fix, report (' + ai.length + ')');
    if (process.argv.includes('--debug')) console.log(ai[1].prompt.slice(-1200));
    ok(/USER:\nMake a flip-flop that toggles every clock/.test(ai[0].prompt) && /simulation and build are available/.test(ai[0].prompt) && ai[0].sys > 1500, 'the first request carries the wish, the files and the rules');
    ok(/SIMULATION RESULT: The testbench reports a failure/.test(ai[1].prompt) && /FAIL: q = 0/.test(ai[1].prompt) && /q <= q;/.test(ai[1].prompt), 'the failure and the current files go back to the assistant');
    ok(/SIMULATION RESULT: Passed/.test(ai[2].prompt) && /q <= ~q;/.test(ai[2].prompt), 'after the fix the pass goes back');
    ok(/q <= ~q;/.test(await ev(`Model.S.pilots.chip.files['tog.v']`)) && (await ev(`Model.S.pilots.chip.top`)) === 'tog' && (await ev(`Model.S.pilots.chip.period`)) === 10, 'the files and settings it wrote are in the design');
    ok(/Passed\./.test(await text('#cpSimOut')) && /wrote tog\.v, tog_tb\.v/.test(await text('#cpChat')), 'the simulation result is on the page');
    await ev(`document.querySelector('#cpChatCard').scrollIntoView()`); await sleep(400); await shot('chip-2c-assistant');
  }
  if (BUILD && st.ready) {
    console.log('Build (counter, SkyWater 130 nm)');
    await ev(`(() => { const s = document.querySelector('#cpSample'); s.value = 'counter'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(1200);
    ok(!(await ev(`document.querySelector('#cpBuild').disabled`)), 'the Build button is ready');
    await click('#cpSynth', 1500);
    await until(`/Check finished|failed/i.test(document.querySelector('#cpOut').innerText)`, 'the check to finish', 900000);
    let out = await text('#cpOut');
    ok(/Check finished/i.test(out) && /cells/i.test(out), 'Check only finishes with a cell count: ' + out.split('\n').slice(0, 4).join(' | ').slice(0, 160));
    await click('#cpBuild', 1500);
    await until(`/Building counter/i.test(document.querySelector('#cpRun').innerText)`, 'the build to start');
    await sleep(20000); await shot('chip-3-building');
    ok(/→/.test(await text('#cpRun')), 'progress is shown: ' + (await text('#cpRun')).split('\n').slice(1, 3).join(' | ').slice(0, 140));
    await until(`/GDS ready|failed|Cancelled/i.test(document.querySelector('#cpOut').innerText)`, 'the build to finish', 2400000);
    out = await text('#cpOut');
    ok(/GDS ready/i.test(out), 'the build ends with a GDS: ' + out.split('\n')[0]);
    ok(/cells/i.test(out) && /MHz/i.test(out) && /µm/i.test(out), 'cells, speed and die size are shown');
    ok(/Layout rules \(Magic\)\s+0 ✓/.test(out) && /LVS\)\s+0 ✓/.test(out), 'layout checks are listed clean');
    const gds = await ev(`fetch('/api/chip-tools/file', { method: 'POST', headers: { 'X-CircuitPilot-App': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ id: Model.S.pilots.chip.last, kind: 'gds' }) }).then(r => r.json()).then(j => ({ name: j.name, n: atob(j.b64).length }))`);
    ok(/counter\.gds/.test(gds.name) && gds.n > 20000, 'the GDS file is served: ' + gds.name + ', ' + gds.n + ' bytes');
    await click('#cpOut [data-gdsview]', 3000);
    ok(/counter · [\d.]+ x [\d.]+ µm · \d+ cells/.test(await text('#cpView .gv-info')), 'the viewer shows the built layout: ' + (await text('#cpView .gv-info')));
    await until(`!!document.querySelector('#cpPng img')`, 'the layout picture', 20000).then(() => ok(true, 'the layout picture is shown'), () => ok(false, 'the layout picture is shown'));
    await ev(`document.querySelector('#cpView').scrollIntoView()`); await sleep(800); await shot('chip-4-result');
    await ev(`document.querySelector('#cpOut').scrollIntoView()`); await sleep(500); await shot('chip-5-figures');
    ok(/counter/.test(await text('#cpRuns')), 'the build is listed under Earlier builds');
  } else if (BUILD) ok(false, 'a build was asked for but Docker or the image is not ready');
  await ev(`(() => { const s = document.querySelector('#cpSample'); s.value = 'lib:uart'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(400);
  await ev(`(() => { const s = document.querySelector('#cpAddBlock'); s.value = 'fifo'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(400);
  ok(await ev(`document.querySelector('#cpTop').value === 'uart' && ['uart.v', 'uart_tb.v', 'fifo.v'].every(n => n in Model.S.pilots.chip.files) && !('fifo_tb.v' in Model.S.pilots.chip.files)`), 'the library: a block as the design, and one more block added to it');
  // from the chip to a board, and its datasheet
  await ev(`(() => { const s = document.querySelector('#cpSample'); s.value = 'ecg_uart'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(500);
  ok(/QFN-\d+-EP/.test(await ev(`document.querySelector('#cpBoard').innerText`)), 'the chip has a package: ' + (await ev(`document.querySelector('#cpBoard').innerText`)).split('\n')[1]);
  fs.writeFileSync(path.join(tmp, 'sheet.html'), await ev(`ChipBoard.datasheet(Model.S.pilots.chip, null, {})`)); if (shots) fs.copyFileSync(path.join(tmp, 'sheet.html'), path.join(shots, 'datasheet.html'));
  ok(/Pin description/.test(fs.readFileSync(path.join(tmp, 'sheet.html'), 'utf8')) && /electrode \+/.test(fs.readFileSync(path.join(tmp, 'sheet.html'), 'utf8')), 'the datasheet describes the pins with the comments of the Verilog');
  await ev(`document.querySelector('#cpToPcb').click()`); await sleep(9000);
  const bd = await ev(`(() => { const S = Model.S, u = S.pilots.chip.board; return JSON.stringify({ u, n: S.components.length, refs: S.components.map(c => c.ref + ' ' + c.value), nets: Object.keys(S.nets || {}).length }); })()`);
  ok(/"ref":"U1"/.test(bd) && JSON.parse(bd).n >= 16, 'the chip and its parts are in the schematic: ' + bd.slice(0, 700));
  console.log('       ERC', JSON.stringify(await ev(`Engine.exec('run_erc', {}, 'agent')`)).slice(0, 900));
  await shot('board');
  ok(errors.length === 0, 'no script errors' + (errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''));
} catch (e) { failed++; console.log('  FAIL ' + e.message); }
finally { try { ws.close(); } catch (e) { } for (const k of kids) { try { k.kill(); } catch (e) { } } await sleep(500); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { } }
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
