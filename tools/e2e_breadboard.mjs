// BreadPilot (js/breadpilot.js) in a real browser: the 3D breadboard of a small test design, built step by step.
// One CircuitPilot server with an empty project store in a temporary folder, the real page in headless Edge or Chrome.
//   node tools/e2e_breadboard.mjs [--shots <folder>]     (--shots saves a picture of several steps)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-bread-')), sleep = ms => new Promise(r => setTimeout(r, ms)), kids = [];
const shots = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : null;
if (shots) fs.mkdirSync(shots, { recursive: true });
let failed = 0, passed = 0;
const ok = (c, what) => { if (c) { passed++; console.log('  ok   ' + what); } else { failed++; console.log('  FAIL ' + what); } };
const port = 6200 + Math.floor(Math.random() * 300), dbg = 9300 + Math.floor(Math.random() * 500), url = 'http://127.0.0.1:' + port;
fs.mkdirSync(path.join(tmp, 'data'));
kids.push(spawn('python', ['server.py', String(port)], { cwd: root, env: Object.assign({}, process.env, { CP_DATA_DIR: path.join(tmp, 'data'), CP_PASSWORD: '' }), stdio: 'ignore' }));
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
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map(a => a.value || a.description).join(' '));
});
const send = (method, params = {}) => { const n = ++id; ws.send(JSON.stringify({ id: n, method, params })); return new Promise(r => wait.set(n, r)); };
const ev = async expression => { const r = await send('Runtime.evaluate', { expression: `(async () => { return ${expression}; })()`, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error('page: ' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text) + '\n  in: ' + expression.slice(0, 160)); return r.result.result.value; };
const until = async (expr, what, ms = 15000) => { for (let k = 0; k < ms; k += 250) { if (await ev(expr).catch(() => false)) return; await sleep(250); } throw new Error('timed out waiting for ' + what); };
const shot = async name => { if (!shots) return; const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(shots, name + '.png'), Buffer.from(r.result.data, 'base64')); };
const text = sel => ev(`document.querySelector(${JSON.stringify(sel)}).innerText`);
const click = async (sel, ms = 500) => { await ev(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (!b) throw new Error('nothing matches ' + ${JSON.stringify(sel)}); b.click(); })()`); await sleep(ms); };

try {
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('cp.welcome.seen', '9999'); localStorage.setItem('cp.github.auto', ''); } catch (e) { } window.confirm = () => true; window.alert = () => { };` });
  await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 950, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  await until(`typeof Projects !== 'undefined' && Projects.online === true && typeof Pilots !== 'undefined' && Pilots.tools.some(t => t.id === 'bread')`, 'the page and BreadPilot');
  // a small wearable: battery → LDO → 3.3 V, an ECG amplifier (dual op-amp, 0.5 – 40 Hz, gain 110), an LED, an MCU module
  await ev(`(async () => {
    await Projects.create('Pilot test board');
    const A = s => Model.addComponent(s), C = (net, pins) => Model.connect(net, pins);
    Model.mutate(() => {
      A({ ref: 'BT1', type: 'battery', value: '3.7V' }); A({ ref: 'U2', type: 'regulator', value: 'AP2112K-3.3' }); A({ ref: 'C5', type: 'capacitor', value: '1u' });
      A({ ref: 'R1', type: 'resistor', value: '100' }); A({ ref: 'R2', type: 'resistor', value: '100' }); A({ ref: 'C1', type: 'capacitor', value: '470u' });
      A({ ref: 'J1', type: 'connector', pins: ['ECG', 'GND'], footprint: 'PinHeader_1x2' });
      A({ ref: 'C2', type: 'capacitor', value: '1u' }); A({ ref: 'R3', type: 'resistor', value: '318k' });
      A({ ref: 'U1', type: 'opamp', value: 'MCP6001' }); A({ ref: 'U4', type: 'opamp', value: 'MCP6001' }); A({ ref: 'R4', type: 'resistor', value: '100k' }); A({ ref: 'R5', type: 'resistor', value: '10k' });
      A({ ref: 'R6', type: 'resistor', value: '10k' }); A({ ref: 'R7', type: 'resistor', value: '100k' }); A({ ref: 'C3', type: 'capacitor', value: '39.8n' });
      A({ ref: 'D1', type: 'led', value: 'red' }); A({ ref: 'R8', type: 'resistor', value: '1k' }); A({ ref: 'U3', type: 'ic', value: 'XIAO nRF52840', pins: ['D0', '3V3', 'GND', 'BAT+'] });
      C('VBAT', ['BT1.1', 'U2.1', 'U3.4']); C('GND', ['BT1.2', 'U2.2', 'C5.2', 'R2.2', 'C1.2', 'J1.2', 'U1.4', 'U4.4', 'R8.2', 'U3.3']);
      C('+3V3', ['U2.3', 'C5.1', 'R1.1', 'U1.7', 'U4.7', 'D1.2', 'U3.2']); C('VREF', ['R1.2', 'R2.1', 'C1.1', 'R3.2', 'R5.2', 'U4.3']);
      C('ECG_IN', ['J1.1', 'C2.1']); C('HP', ['C2.2', 'R3.1', 'U1.3']); C('FB1', ['U1.2', 'R4.2', 'R5.1']); C('S1', ['U1.6', 'R4.1', 'R6.1']);
      C('FB2', ['U4.2', 'R6.2', 'R7.1', 'C3.1']); C('ECG_OUT', ['U4.6', 'R7.2', 'C3.2', 'U3.1']); C('LEDK', ['D1.1', 'R8.1']);
    });
    await Projects.saveNow(); return Model.S.components.length;
  })()`);
  ok(await ev(`Model.S.components.length`) === 19, 'test design made: 19 parts');

  console.log('BreadPilot');
  await click('#btnPilots', 300); ok(/BreadPilot/.test(await text('#pilotList')), 'the Tools button lists it'); await click('#pilotList [data-pilot="bread"]', 300);
  await until(`BreadPilot.screen && BreadPilot.screen.ready`, 'the 3D breadboard', 40000); await sleep(1500);
  const L = await ev(`(() => { const L = BreadPilot.screen.layout; return { n: L.steps.length, ok: L.check.ok, type: L.type, wires: L.wires.length, kinds: L.steps.map(s => s.kind), pins: L.check.pins }; })()`);
  ok(L.ok, `the board matches the schematic: ${L.pins} pins, ${L.wires} wires, ${L.n} steps, ${L.type} size`); ok(/Step 1 of/.test(await text('#bbCount')), 'starts at step 1'); await shot('0-start');
  const seen = await ev(`(() => { const c = document.querySelector('.bb-canvas'), k = document.createElement('canvas'); k.width = 200; k.height = 120; const g = k.getContext('2d'); g.drawImage(c, 0, 0, 200, 120); const d = g.getImageData(0, 0, 200, 120).data, s = new Set(); for (let i = 0; i < d.length; i += 4) s.add((d[i] >> 4) + ',' + (d[i + 1] >> 4) + ',' + (d[i + 2] >> 4)); return s.size; })()`); ok(seen > 20, 'the 3D picture is drawn (' + seen + ' colours)');
  let moved = 0; for (let i = 1; i < L.n; i++) { await click('#bbNext', 120); if ((await text('#bbCount')).startsWith('Step ' + (i + 1) + ' of')) moved++; if ([1, 4, 9, 14, 19, 24, 29].includes(i) || i === L.n - 1) { await sleep(1800); await shot('step-' + (i + 1)); } }
  ok(moved === L.n - 1, 'Next walks through all ' + L.n + ' steps'); await click('#bbNext', 1800); ok(/Your circuit is built/.test(await text('#bbOut')), 'the end says so'); await shot('9-finished');
  await click('#bbBack', 200); ok((await text('#bbCount')).startsWith('Step ' + L.n), 'Back works'); await ev(`(document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' })), 1)`); ok((await text('#bbCount')).startsWith('Step ' + (L.n - 1)), 'the arrow keys work');
  await click('[data-v="top"]', 1500); await click('#bbAll', 1800); await shot('10-from-above'); await click('[data-v="iso"]', 300);
  await click('#bbTabs [data-tab="buy"]', 300); ok(/Jumper wires/.test(await text('#bbOut')) && /half-size breadboard/i.test(await text('#bbOut')), 'shopping list'); await shot('11-buy');
  const page = await ev(`(async () => { const h = await BreadPilot.screen.guidePage(); return [h.length, (h.match(/<section>/g) || []).length, h.slice(0, 3e6)]; })()`); ok(page[1] === L.n && page[0] > 200000, `the printable guide has ${page[1]} steps with pictures (${Math.round(page[0] / 1024)} kB)`); if (shots) fs.writeFileSync(path.join(shots, 'guide.html'), page[2]);
  await click('#bbTabs [data-tab="check"]', 300); ok(/no missing connection, no short/.test(await text('#bbOut')), 'the check tab'); await shot('12-check');
  // the test of the real board: a program for the microcontroller, and a photo (the AI model is a stand-in here)
  const chk = await text('#bbOut'); ok(/Test with the microcontroller/i.test(chk) && /without a signal|not tested/.test(chk), 'the test program card'); ok(/Check with the camera/i.test(chk), 'the camera card');
  await ev(`(async () => { AI.modelReady = () => true; AI.complete = async (sys, text, o) => { window.__ask = { text, files: o.files.map(f => [f.name, f.data.length, f.data]) }; const n = BreadPilot.screen.layout.steps.filter(s => /^(part|wire|lead)$/.test(s.kind)); return JSON.stringify({ usable: true, found: n.slice(0, -3).map(s => s.n), problems: [{ step: n[n.length - 2].n, kind: 'wrong hole', seen: 'the wire ends in b12 <img src=x onerror=window.__xss=1>', sure: 'medium' }], unclear: [] }); };
    const c = document.createElement('canvas'); c.width = 3000; c.height = 1500; c.getContext('2d').fillRect(0, 0, 3000, 1500); await BreadPilot.screen.usePhoto(await new Promise(r => c.toBlob(r, 'image/jpeg'))); return 1; })()`);
  await click('#bbAsk', 2500); const res = await text('#bbPhotoOut'), ask = await ev(`window.__ask`); ok(/1 possible mistake/.test(res) && /could not be judged/.test(res) && /b12/.test(res), 'the answer is shown: ' + res.split('\n')[0]);
  ok(ask.files.length === 2 && ask.files[0][0] === 'drawing.jpg' && ask.files[0][1] > 60000, 'the drawing and the photo are sent'); ok(!(await ev(`window.__xss`)), 'the answer of the model is shown as text only');
  if (shots) fs.writeFileSync(path.join(shots, '12b-drawing.jpg'), Buffer.from(ask.files[0][2], 'base64')); await ev(`document.querySelector('#bbPhotoOut').scrollIntoView()`); await sleep(300); await shot('12c-camera');
  await click('#bbPhotoOut [data-step]', 600); ok(await ev(`document.querySelector('#bbTabs [data-tab="build"]').className.includes('active') || /Step \\d+ of/.test(document.querySelector('#bbCount').innerText)`), 'a mistake opens its step');
  // progress is kept with the design
  await click('#bbTabs [data-tab="build"]', 200); await ev(`BreadPilot.screen.go(6)`); await sleep(700); await ev(`Pilots.close()`); await ev(`Pilots.open('bread')`); await until(`BreadPilot.screen && BreadPilot.screen.ready`, 'the second opening', 40000); ok((await text('#bbCount')).startsWith('Step 7 of'), 'continues at the step where you stopped');
  await ev(`(Pilots.close(), Model.mutate(() => { Model.S.nets.GND = Model.S.nets.GND.filter(k => k !== 'R8.2'); Model.S.nets.VREF.push('R8.2'); }), Pilots.open('bread'), 1)`); await until(`BreadPilot.screen && BreadPilot.screen.ready`, 'the changed design', 40000); ok(/Step 1 of/.test(await text('#bbCount')) && /holes are different/.test(await text('#bbOut')), 'a changed schematic starts the steps again and says why');
  await click('#bbTabs [data-tab="set"]', 300); await ev(`document.querySelector('#bbOut [data-ref="J1"]').click()`); await sleep(1500); await until(`BreadPilot.screen.ready`, 'the board without J1'); ok(await ev(`BreadPilot.screen.layout.check.ok && !BreadPilot.screen.layout.steps.some(s => s.ref === 'J1')`), 'a part can be left out'); await shot('13-arrange');
  await click('#bbSeed', 2500); ok(await ev(`BreadPilot.screen.layout.check.ok`), 'another arrangement is correct too');
  // a phone
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }); await click('#bbTabs [data-tab="build"]', 300); await ev(`BreadPilot.screen.go(5)`); await sleep(2000); await shot('14-phone'); ok(await ev(`document.documentElement.scrollWidth <= 390 && document.querySelector('.bb-canvas').clientWidth <= 390`), 'fits a phone');
  await ev(`Pilots.close()`); ok(await ev(`document.querySelector('#pilotView').classList.contains('hidden')`), 'the workspace closes');
  await ev(`Projects.saveNow()`);
  const errs = errors.filter(e => !/favicon|ERR_|Failed to load resource|net::|local AI/i.test(e)); ok(!errs.length, 'no script errors' + (errs.length ? ':\n     ' + errs.slice(0, 8).join('\n     ') : ''));
} catch (e) { failed++; console.log('  ERROR ' + (e.stack || e)); if (errors.length) console.log('  page errors:\n     ' + errors.slice(0, 8).join('\n     ')); }
finally { for (const k of kids) { try { k.kill(); } catch (e) { } } await sleep(600); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { } }
console.log(failed ? '\n' + failed + ' FAILED, ' + passed + ' passed' : '\nAll ' + passed + ' checks passed');
process.exit(failed ? 1 : 0);
