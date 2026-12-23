// ChipPilot analog in a real browser: layout with the wiring measured, corners, Monte Carlo. Needs the analog tools.
//   node tools/e2e_chipspread.mjs [--shots <folder>]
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
  await click('#cpSideD [data-cpmode="analog"]', 900);
  await ev(`(() => { const s = document.querySelector('#caSample'); s.value = 'ota_5t'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(500);
  ok(await ev(`document.querySelector('#caSprCard').classList.contains('hidden')`), 'no corners card before a run');
  await click('#caRun'); await until(`/All targets pass/.test(document.querySelector('#caRes').innerText)`, 'the tests', 90000);
  await click('#caCorners'); ok((await text('#caCorners')) === 'Stop', 'the button stops the runs while they go');
  await until(`document.querySelector('#caCorners').innerText === 'Corners' && /corner runs|at every corner/.test(document.querySelector('#caSpr').innerText)`, 'the corners', 180000);
  ok(/15 \/ 21|\d+ \/ 21/.test(await text('#caSpr')), 'corners: ' + (await text('#caSpr')).split('\n')[0]);
  await click('#caMc'); await until(`document.querySelector('#caMc').innerText === 'Monte Carlo' && /Yield/.test(document.querySelector('#caSpr').innerText)`, 'Monte Carlo', 240000);
  ok((await ev(`document.querySelectorAll('#caSpr svg').length`)) >= 5, 'Monte Carlo: ' + (await text('#caSpr')).match(/Yield[^\n]*/)[0]);
  await ev(`document.querySelector('#caSprCard').scrollIntoView()`); await sleep(300); await shot('spread');
  await click('#caLayBtn'); await until(`!!document.querySelector('#caWired')`, 'the layout', 400000);
  ok(/Clean/.test(await text('#caLay')), 'layout: ' + (await text('#caLay')).split('\n')[0]);
  await click('#caWired'); await until(`!!document.querySelector('#caWiredTable')`, 'the run with the wiring', 120000);
  ok(/before layout/.test(await text('#caWiredTable')) && /%/.test(await text('#caWiredTable')), 'with the wiring: ' + (await text('#caWiredTable')).split('\n').slice(1, 4).join(' | ').replace(/\t/g, ' '));
  await ev(`document.querySelector('#caLayCard').scrollIntoView()`); await sleep(300); await shot('wired');
  await ev(`(() => { document.querySelector('#caWires').checked = true; })()`); await click('#caMc'); await until(`document.querySelector('#caMc').innerText === 'Monte Carlo' && /with the wiring/.test(document.querySelector('#caSpr').innerText)`, 'Monte Carlo with the wiring', 240000);
  ok(true, 'Monte Carlo with the wiring: ' + (await text('#caSpr')).match(/Yield[^\n]*/)[0]);
  ok(!errors.length, 'no script errors ' + errors.slice(0, 2).join(' | '));
} catch (e) { failed++; console.log('  FAIL ' + e.message); }
finally { try { ws.close(); } catch (e) { } for (const k of kids) { try { k.kill(); } catch (e) { } } await sleep(500); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { } }
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
