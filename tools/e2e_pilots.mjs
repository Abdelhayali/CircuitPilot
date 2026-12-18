// The four tools (SimPilot, PowerPilot, CostPilot, AppPilot) in a real browser on a small test design.
// One CircuitPilot server with an empty project store in a temporary folder, the real page in headless Edge or Chrome.
//   node tools/e2e_pilots.mjs [--shots <folder>]     (--shots saves a picture of every tool)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-pilots-')), sleep = ms => new Promise(r => setTimeout(r, ms)), kids = [];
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
  await until(`typeof Projects !== 'undefined' && Projects.online === true && typeof Pilots !== 'undefined' && Pilots.tools.length === 4`, 'the page and the four tools');
  ok(true, 'the page loads the four tools: ' + (await ev(`Pilots.tools.map(t => t.name).join(', ')`)));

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

  console.log('Tools menu');
  await click('#btnPilots', 400); const menu = await text('#pilotList');
  ok(/SimPilot/.test(menu) && /PowerPilot/.test(menu) && /CostPilot/.test(menu) && /AppPilot/.test(menu), 'the Tools button lists the four tools'); await shot('0-menu');

  console.log('SimPilot');
  await click('#pilotList [data-pilot="sim"]', 900);
  let body = await text('#pilotBody');
  ok(/Operating point/.test(body) && /\+3V3/.test(body) && /Findings/i.test(body), 'opens on the operating point'); ok(/Nothing looks wrong/.test(body), 'no findings on the healthy design');
  ok(/18\.\d mA|18 mA/.test(body), 'shows the 3.3 V rail current (about 18 mA): ' + (body.match(/\d+\.?\d* mA\n\+3V3[^\n]*/) || [''])[0].replace(/\n/g, ' '));
  await shot('1-sim-operating-point');
  await click('#smTabs [data-tab="ac"]', 1200); body = await text('#pilotBody');
  ok(/band-pass/.test(body) && /11\d×|10\d×/.test(body), 'frequency response: band-pass with a gain near 110'); ok(/5\d\d mHz|49\d mHz/.test(body) && /(39|40|41)\.?\d* Hz/.test(body), 'corners near 0.5 Hz and 40 Hz: ' + (body.match(/[\d.]+ m?Hz\nlower[^\n]*|[\d.]+ Hz\nupper[^\n]*/g) || []).join(' | ').replace(/\n/g, ' '));
  ok(await ev(`(() => { const c = document.querySelector('#smG'), g = c.getContext('2d'), d = g.getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n; })()`) > 2000, 'the gain plot is drawn');
  await shot('2-sim-frequency');
  await click('#smTabs [data-tab="tr"]', 1500); body = await text('#pilotBody'); ok(/Waveforms/i.test(body) && /Peak to peak/i.test(body) && /Gain at/.test(body), 'time response: sine waveforms and the gain'); await shot('3-sim-time');
  await ev(`(() => { const s = document.querySelector('#smK'); s.value = 'power'; s.onchange({ target: s }); })()`); await sleep(1500); body = await text('#pilotBody'); ok(/supplies come up/i.test(body), 'power-up view'); await shot('4-sim-power-up');
  await click('#smTabs [data-tab="parts"]', 700); body = await text('#pilotBody'); ok(/op-amp: MCP600x/.test(body) && /regulator 3\.3 V/.test(body) && /not simulated/.test(body), 'parts table: op-amp, regulator and the MCU that is left out'); await shot('5-sim-parts');
  // break the design: the simulation must say so
  await ev(`(Model.mutate(() => { Model.S.components.find(c => c.ref === 'R8').value = '10'; }), 1)`);
  await ev(`Pilots.open('sim')`); await sleep(600); await click('#smTabs [data-tab="op"]', 900); body = await text('#pilotBody');
  ok(/D1/.test(body) && /Check the series resistor/.test(body), 'a 10 Ω LED resistor is reported'); await shot('6-sim-finding');
  await ev(`(Model.mutate(() => { Model.S.components.find(c => c.ref === 'R8').value = '1k'; }), 1)`);
  ok((await ev(`JSON.stringify(Model.S.pilots && Model.S.pilots.sim || null)`)).includes('ECG_IN'), 'its settings are kept in the design');

  console.log('PowerPilot');
  await ev(`Pilots.open('power')`); await sleep(1200); body = await text('#pilotBody');
  ok(/battery life|Battery life/i.test(body) && /(days|hours|years)/.test(body), 'shows a battery life'); ok(/U3/.test(body) && /D1/.test(body), 'lists the MCU and the LED as consumers'); ok(/from SimPilot/.test(body) && /16\.\d mA/.test(body), 'the reference divider that the simple search cannot trace comes from SimPilot: ' + (body.match(/16\.\d mA[^\n]*/) || [''])[0]); ok(/(6|7)\.\d+ hours/.test(body), 'battery life with it (150 mAh × 85% / 18.4 mA = 6.9 h): ' + (body.match(/[\d.]+ hours/) || [''])[0]); await shot('7-power');
  const tabs = await ev(`[...document.querySelectorAll('#pilotBody .tabs2 button')].map(b => b.textContent.trim())`);
  if (tabs.some(x => /Measure/i.test(x))) { await ev(`[...document.querySelectorAll('#pilotBody .tabs2 button')].find(b => /Measure/i.test(b.textContent)).click()`); await sleep(700); body = await text('#pilotBody'); ok(/Connect|meter|sketch/i.test(body), 'the Measure tab opens'); await shot('8-power-measure'); }

  console.log('CostPilot');
  await ev(`Pilots.open('cost')`); await sleep(2500); body = await text('#pilotBody');
  ok(/per unit/i.test(body) && /\$/.test(body), 'shows a cost per unit'); ok(/10\b/.test(body) && /100\b/.test(body) && /1000\b/.test(body), 'three quantities'); ok(/U1|MCP6002/.test(body), 'lists the parts'); await shot('9-cost');

  console.log('AppPilot');
  await ev(`Pilots.open('app')`); await sleep(2500); body = await text('#pilotBody');
  ok(/Download/i.test(body) && /App name|app name/i.test(body), 'shows the generator'); 
  const frame = await ev(`(() => { const f = document.querySelector('#pilotBody iframe'); return f ? (f.srcdoc || '').length : 0; })()`); ok(frame > 20000, 'the preview holds the generated page (' + frame + ' characters)');
  await sleep(2500); const inner = await ev(`(() => { const f = document.querySelector('#pilotBody iframe'); try { return f.contentDocument.body.innerText.slice(0, 400); } catch (e) { return 'blocked: ' + e.message; } })()`);
  ok(inner && !/^blocked/.test(inner), 'the preview page runs: “' + String(inner).replace(/\s+/g, ' ').slice(0, 110) + '”'); await shot('10-app');
  const zip = await ev(`(async () => { const live = await (await fetch('firmwarepilot/web/live.html')).text(); const f = await AppPilot.buildFiles(live, AppPilot.normalize({ name: 'PulseBand </script>', device: 'Pulse' }, Model.S), 1); return Object.keys(f).join(', ') + ' | page ' + f['index.html'].length + ' chars, manifest name ' + JSON.parse(f['manifest.webmanifest']).name; })()`).catch(e => 'error: ' + e.message);
  ok(/index\.html/.test(zip) && /manifest\.webmanifest/.test(zip) && /sw\.js/.test(zip), 'the app files: ' + zip);

  console.log('the Live data page itself (without an app configuration)');
  await ev(`Pilots.close()`);
  await ev(`(() => { const f = document.createElement('iframe'); f.id = 'liveTest'; f.style.cssText = 'position:fixed;left:0;top:0;width:900px;height:700px;z-index:99;background:#fff'; f.src = 'firmwarepilot/web/live.html'; document.body.appendChild(f); })()`);
  await until(`document.querySelector('#liveTest').contentDocument && document.querySelector('#liveTest').contentDocument.getElementById('bdemo')`, 'the Live data page');
  await ev(`document.querySelector('#liveTest').contentDocument.getElementById('bdemo').click()`); await sleep(2500);
  const live = await ev(`(() => { const d = document.querySelector('#liveTest').contentDocument; return { h1: d.querySelector('h1').textContent, plots: d.querySelectorAll('canvas').length, status: d.getElementById('status').textContent, about: !!d.getElementById('babout') }; })()`);
  ok(live.h1 === 'Live data' && live.plots >= 3 && /Demo/.test(live.status) && !live.about, 'unchanged without a configuration: heading “' + live.h1 + '”, ' + live.plots + ' plots, “' + live.status + '”'); await shot('11-live-plain');
  await ev(`document.querySelector('#liveTest').remove()`);
  await ev(`Pilots.open('app')`); await sleep(500);
  await ev(`Pilots.close()`); await sleep(300);
  ok(await ev(`document.querySelector('#pilotView').classList.contains('hidden')`), 'the workspace closes');
  await ev(`Projects.saveNow()`);
  const errs = errors.filter(e => !/favicon|ERR_|Failed to load resource|net::|local AI/i.test(e)); ok(!errs.length, 'no script errors' + (errs.length ? ':\n     ' + errs.slice(0, 8).join('\n     ') : ''));
} catch (e) { failed++; console.log('  ERROR ' + (e.stack || e)); if (errors.length) console.log('  page errors:\n     ' + errors.slice(0, 8).join('\n     ')); }
finally { for (const k of kids) { try { k.kill(); } catch (e) { } } await sleep(600); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { } }
console.log(failed ? '\n' + failed + ' FAILED, ' + passed + ' passed' : '\nAll ' + passed + ' checks passed');
process.exit(failed ? 1 : 0);
