// ChipPilot's analog mode in a real browser: the netlist editor, sizes, targets and, with --sim, real ngspice runs
// with the IHP models and the assistant's sizing loop (a scripted model). Needs the analog tools set up (Docker or WSL).
//   node tools/e2e_chipanalog.mjs [--sim] [--shots <folder>]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-analog-')), sleep = ms => new Promise(r => setTimeout(r, ms)), kids = [];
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

const SIM = process.argv.includes('--sim');
const val = sel => ev(`document.querySelector(${JSON.stringify(sel)}).value`);
try {
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('cp.welcome.seen', '9999'); localStorage.setItem('cp.github.auto', ''); } catch (e) { } window.confirm = () => true; window.alert = () => { };` });
  await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 950, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  await until(`typeof Projects !== 'undefined' && Projects.online === true && typeof Pilots !== 'undefined' && Pilots.tools.some(t => t.id === 'chip') && typeof ChipAnalog !== 'undefined'`, 'the page with ChipPilot and its analog part');
  await ev(`Projects.create('Analog test')`); await sleep(600);
  await ev(`Pilots.open('chip')`); await until(`!!document.querySelector('#cpCode')`, 'ChipPilot');
  await sleep(1200);
  ok((await ev(`document.querySelectorAll('#cpSideD [data-cpmode]').length`)) === 2 && await ev(`document.querySelector('#cpSideA').classList.contains('hidden')`), 'ChipPilot opens in Digital with the mode switch');
  await click('#cpSideD [data-cpmode="analog"]', 900);
  ok(await ev(`document.querySelector('#cpSideD').classList.contains('hidden') && document.querySelector('#cpMainD').classList.contains('hidden') && !document.querySelector('#cpSideA').classList.contains('hidden')`), 'Analog replaces the digital page');
  ok(/subckt ecg_amp/.test(await val('#caCode')) && /ecg_amp \(inp, inn, out, vdd, vss, vref, ibias\)/.test(await text('#caPins')), 'starts with the ECG amplifier: ' + (await text('#caPins')));
  ok((await ev(`document.querySelectorAll('#caParams [data-param]').length`)) >= 14 && (await val('#caParams [data-param="w_in"]')) === '600u', 'the sizes are listed');
  ok((await val('[data-cond="vdd"]')) === '1.5' && (await val('[data-tmax="noise_uv"]')) === '1.5' && (await val('[data-tmin="cmrr_db"]')) === '80' && (await ev(`document.querySelectorAll('#caTests input:checked').length`)) === 6, 'conditions, targets and the six tests');
  // the library, and a block with its own logic
  ok((await ev(`document.querySelectorAll('#caSample optgroup').length`)) >= 8 && (await ev(`document.querySelectorAll('#caSample option').length`)) >= 50, 'the library is listed by family: ' + (await ev(`document.querySelectorAll('#caSample option').length`)) + ' entries');
  const load = v => ev(`(() => { const s = document.querySelector('#caSample'); s.value = '${v}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await load('flash3'); await sleep(500);
  ok(/subckt flash3/.test(await val('#caCode')) && /with its logic/.test(await val('#caOwn')) && /thermometer/.test(await text('#caAbout')), 'a template brings its netlist, tests and a description');
  await click('#caLogic', 500);
  ok(await ev(`Object.keys(JSON.parse(JSON.stringify(Model.S.pilots.chip.files))).includes('flash3_logic.v')`), 'its logic goes into the digital design');
  await shot('library');
  if (SIM) {
    await until(`!document.querySelector('#caRun').disabled`, 'the run button'); await click('#caRun'); await until(`/Done in|error|failed/i.test(document.querySelector('#caRunNote').innerText)`, 'the co-simulation', 200000);
    ok(/code1/.test(await text('#caRes')) && await ev(`Model.S.pilots.chip.analog.last.all_pass === true`), 'the flash ADC and the Verilog behind it give the right numbers together'); await shot('cosim');
    await load('ota_5t'); await sleep(400);
    await ev(`(() => { const i = document.querySelector('#caParams [data-param="m_tail"]'); i.value = '3'; i.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(300);
    await click('#caTune'); await until(`/variants \\(\\d+ s\\)/.test(document.querySelector('#caRunNote').innerText)`, 'the sizing', 400000);
    ok(/All targets pass/.test(await text('#caRunNote')), 'Auto-size: ' + (await text('#caRunNote')).slice(0, 150)); await shot('autosize');
  }
  await load('draft'); await sleep(500);
  // a size typed in the list lands in the netlist
  await ev(`(() => { const i = document.querySelector('#caParams [data-param="w_cc"]'); i.value = '40u'; i.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(300);
  ok(/w_cc=40u l_rz=30u/.test(await val('#caCode')), 'a changed size is written into the netlist');
  await ev(`(() => { const i = document.querySelector('#caParams [data-param="w_cc"]'); i.value = '36u'; i.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(300);
  // a mistake is named before any run
  await ev(`(() => { const a = document.querySelector('#caCode'); a.value += '.control\\nquit\\n.endc\\n'; a.dispatchEvent(new Event('input')); })()`); await sleep(900);
  ok(/\.control/.test(await text('#caIssues')) && await ev(`document.querySelector('#caRun').disabled`), 'a .control block blocks the run');
  await ev(`(() => { const a = document.querySelector('#caCode'); a.value = a.value.replace('.control\\nquit\\n.endc\\n', ''); a.dispatchEvent(new Event('input')); })()`); await sleep(900);
  ok(!(await ev(`document.querySelector('#caRun').disabled`)), 'and the run is allowed again');
  // the schematic view
  await click('#caView [data-v="sch"]', 500);
  ok(await ev(`!document.querySelector('#caSch').classList.contains('hidden') && document.querySelector('#caCode').classList.contains('hidden') && document.querySelectorAll('#caSch svg text.d').length === 20 && /M1/.test(document.querySelector('#caSch svg').textContent)`), 'the Schematic view draws the 20 devices of the amplifier');
  await shot('analog-0-schematic');
  await click('#caView [data-v="net"]', 300);
  ok(await ev(`document.querySelector('#caSch').classList.contains('hidden') && !document.querySelector('#caCode').classList.contains('hidden')`), 'and Netlist brings the text back');
  // the mode is remembered
  await ev(`(() => { Pilots.close(); Pilots.open('chip'); })()`); await sleep(1500);
  ok(await ev(`!document.querySelector('#cpSideA').classList.contains('hidden') && !!document.querySelector('#caCode')`), 'reopening ChipPilot comes back to Analog');
  await shot('analog-1-start');
  const st = await ev(`fetch('/api/chip-tools/status', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CircuitPilot-App': '1' }, body: '{}' }).then(r => r.json())`);
  if (!(st.ready && st.analog)) ok(/Add the analog tools/.test(await text('#caSetup')), 'without the analog tools the set-up card is shown');
  if (SIM && st.ready && st.analog) {
    console.log('Real simulation (ngspice, IHP models)');
    ok((await text('#caSetup')).trim() === '', 'no set-up card when the tools are there');
    await click('#caRun', 500);
    await until(`/targets pass/.test(document.querySelector('#caRes').innerText)`, 'the first results', 240000);
    let res = await text('#caRes');
    ok(/Not all targets pass/.test(res) && /Input noise in the band\s+[\d.]+\s*µVrms[\s\S]*?fail/.test(res), 'the first draft fails on noise: ' + (/Input noise in the band\s+([\d.]+)/.exec(res) || [])[1] + ' µVrms');
    ok(/Gain \(mid-band\)\s+3\d\.\d+\s*dB[\s\S]*?pass/.test(res) && /Supply current\s+[\d.]+\s*µA/.test(res), 'gain and current are measured');
    ok((await ev(`document.querySelectorAll('#caRes canvas').length`)) === 4, 'four curves are drawn');
    ok(await ev(`!!document.querySelector('#caSpec') && /Simulation<\/th>/.test(ChipAnalog.specHtml(Model.S.pilots.chip.analog, Model.S.pilots.chip.analog.last))`), 'the specification table is offered with the results');
    await ev(`document.querySelector('#caResCard').scrollIntoView()`); await sleep(500); await shot('analog-2-draft');
    console.log('AI sizing (a scripted model, the real simulator)');
    const replies = ['The noise is far above the target and it is flicker noise. The largest part comes from the NMOS mirror load, so I make it much longer and larger first.\n\nPARAM: l_ld = 100u\nPARAM: w_ld = 20u\nPARAM: l_o = 100u\nNEXT: simulate',
      'Better. What is left comes from the input pair, so I give it four times the gate area.\n\nPARAM: w_in = 2400u\nPARAM: l_in = 3u\nPARAM: nothere = 1\nNEXT: simulate',
      'All targets pass now.\nNEXT: ask'];
    await ev(`(() => { window.__ai = []; const replies = ${JSON.stringify(replies)}; AI.modelReady = () => true; AI.currentModel = () => ({ label: 'test model' }); AI.complete = async (sys, prompt) => { window.__ai.push({ sys, prompt }); return replies[Math.min(window.__ai.length - 1, replies.length - 1)]; }; Pilots.close(); Pilots.open('chip'); })()`);
    await sleep(1500);
    await ev(`(() => { document.querySelector('#caAsk').value = 'Size it so that the input noise is below 1.5 µVrms.'; document.querySelector('#caSend').click(); })()`);
    await until(`window.__ai.length >= 3 && document.querySelector('#caStop').classList.contains('hidden')`, 'the assistant to finish', 400000);
    const ai = await ev(`window.__ai.map(a => a.prompt)`);
    ok(/CURRENT NETLIST/.test(ai[0]) && /TARGETS:/.test(ai[0]) && /the simulator is available/.test(ai[0]), 'the assistant gets netlist, targets and tool state');
    ok(/SIMULATION RESULT/.test(ai[1]) && /Input noise in the band: [\d.]+ µVrms\s+target at most 1\.5: (PASS|FAIL)/.test(ai[1]) && /l_ld=100u/.test(ai[1]), 'the second round sees the new sizes and their result');
    ok(/THE TOOL DID NOT CHANGE: nothere/.test(ai[2]), 'an unknown parameter is reported back');
    res = await text('#caRes');
    ok(/All targets pass/.test(res) && !/✗/.test(res), 'after sizing all targets pass');
    ok((await val('#caParams [data-param="w_in"]')) === '2400u' && /w_in=2400u l_in=3u/.test(await val('#caCode')), 'the sizes are in the netlist and the list');
    ok(/l_ld 20u → 100u/.test(await text('#caChat')), 'the chat shows what was changed');
    console.log('   ' + res.split('\n').filter(l => /pass|fail/i.test(l)).slice(0, 12).join('\n   '));
    await ev(`document.querySelector('#caMain, #cpMainA').scrollTop = 0`); await sleep(400); await shot('analog-3-chat');
    await ev(`document.querySelector('#caResCard').scrollIntoView()`); await sleep(600); await shot('analog-4-results');
    await ev(`document.querySelector('#caRes canvas').scrollIntoView()`); await sleep(600); await shot('analog-5-curves');
    const rep = await ev(`ChipAnalog.report(Model.S.pilots.chip.analog, Model.S.pilots.chip.analog.last)`).catch(e => 'ERR ' + e.message);
    ok(/All targets pass/.test(rep) && /Input noise in the band/.test(rep), 'the report is written from the saved result');
    if (shots) fs.writeFileSync(path.join(shots, 'ecg_amp-report.md'), rep);
    if (process.argv.includes('--layout')) {
      console.log('Layout (KLayout with the IHP generators, DRC and LVS decks)');
      ok(/No layout yet/.test(await text('#caLay')), 'no layout at first');
      await click('#caLayBtn', 800);
      ok(/Drawing the layout/.test(await text('#caLay')) && await ev(`document.querySelector('#caLayBtn').disabled`), 'the page says it is drawing');
      await until(`/Clean|Not clean|failed/i.test(document.querySelector('#caLay').innerText) && !document.querySelector('#caLayBtn').disabled`, 'the layout', 600000);
      const lt = await text('#caLay');
      ok(/✓ Clean/.test(lt) && /DRC: 0 violations/.test(lt) && /LVS: layout matches the netlist/.test(lt), 'the ECG amplifier layout is clean: ' + lt.split('\n').slice(0, 2).join(' | '));
      ok(/ecg_amp · [\d.]+ × [\d.]+ µm · 33 devices/.test(lt) && await ev(`!!document.querySelector('#caLay img') && document.querySelector('#caLay img').naturalWidth > 500`), 'size, device count and the picture are shown');
      ok(/xm1/.test(await ev(`document.querySelector('#caRows').value`)), 'the floor plan lists the devices');
      const f = await ev(`fetch('/api/chip-tools/layout_file', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CircuitPilot-App': '1' }, body: JSON.stringify({ name: 'ecg_amp', kind: 'lef' }) }).then(r => r.json())`);
      ok(/MACRO ecg_amp[\s\S]*PIN inp[\s\S]*LAYER Metal3/.test(Buffer.from(f.data || '', 'base64').toString()), 'the LEF can be downloaded');
      await ev(`document.querySelector('#caLayCard').scrollIntoView()`); await sleep(700); await shot('analog-6-layout');
      await click('#caUse', 1200);
      ok(await ev(`!document.querySelector('#cpSideD').classList.contains('hidden')`) && /blackbox[\s\S]*module ecg_amp \(inout wire inp, inout wire inn, inout wire out/.test(await val('#cpCode')), 'Use in the digital design opens the digital side with the block module');
      const blk = await ev(`Model.S.pilots.chip.blocks`);
      ok(blk.length === 1 && blk[0].name === 'ecg_amp' && blk[0].gds === '/blocks/ecg_amp/ecg_amp.gds' && blk[0].inst === 'u_ecg_amp' && blk[0].bw > 500, 'the block is listed with its GDS, LEF and size');
      ok((await val('#cpBlocks [data-bk="name"]')) === 'ecg_amp', 'and shown under Own blocks');
      await shot('analog-7-in-digital');
    }
  } else if (SIM) ok(false, 'a simulation was asked for but the analog tools are not set up');
  ok(errors.length === 0, 'no script errors' + (errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''));
} catch (e) { failed++; console.log('  FAIL ' + e.message); }
finally { try { ws.close(); } catch (e) { } for (const k of kids) { try { k.kill(); } catch (e) { } } await sleep(500); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { } }
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
