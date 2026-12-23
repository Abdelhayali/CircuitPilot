// The floor plan editor of ChipPilot in a real browser: measure, automatic plan, dragging, nets, second opinion, then the drawing. Needs the analog tools.
//   node tools/e2e_chipfloor.mjs [--shots <folder>]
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
  const fig = () => text('#caFloor [data-f="figures"]'), rowsNow = () => ev(`Model.S.pilots.chip.analog.rows.map(r => r.join(' ')).join(' | ')`), mouse = (type, x, y) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  const at = q => ev(`(() => { const e = document.querySelector(${JSON.stringify(q)}); e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2, b.width]; })()`);
  await click('#caFloor [data-f="measure"]'); await until(`!!document.querySelector('#caFloor svg [data-u]')`, 'the measured devices', 60000);
  const first = await fig(); ok(/µm²/.test(first), 'opened: ' + first.slice(0, 90)); await ev(`document.querySelector('#caFloorCard').scrollIntoView()`); await sleep(200); await shot('floor-open');
  await click('#caFloor [data-f="auto"]'); await until(`/common centre/.test(document.querySelector('#caFloor').innerText) && !/Measuring|Looking/.test(document.querySelector('#caFloor').innerText)`, 'the automatic plan', 60000);
  const plan = await rowsNow(); ok(/%xm\d.* xm1\.1 xm2 xm1\.2|xm2\.1 xm1 xm2\.2/.test(plan), 'the pair is interleaved with unused devices: ' + plan); await shot('floor-auto');
  // drag the first device of the first row to the end of the last one
  const p = await at('#caFloor [data-t="xm3"]'), far = await ev(`(() => { const l = [...document.querySelectorAll('#caFloor [data-u]')].filter(e => e.dataset.t !== 'xm3'); const e = l[l.length - 1], b = e.querySelector('rect').getBoundingClientRect(); return [b.right - 2, b.y + b.height / 2]; })()`), old = await rowsNow();
  await mouse('mousePressed', p[0], p[1]); await mouse('mouseMoved', p[0] + 20, p[1] + 5); await mouse('mouseMoved', far[0], far[1]); await mouse('mouseReleased', far[0], far[1]); await sleep(300);
  const moved = await rowsNow(); ok(moved !== old && moved.split(/[ |]+/).sort().join() === old.split(/[ |]+/).sort().join(), 'dragged: ' + moved);
  await click('#caFloor [data-f="undo"]'); ok((await rowsNow()) === old, 'undo brings it back');
  const q = await at('#caFloor [data-t="xm3"]'); await mouse('mousePressed', q[0], q[1]); await mouse('mouseReleased', q[0], q[1]); await sleep(200);
  ok(/xm3/.test(await text('#caFloor [data-f="picked"]')) && /^XM3 /i.test(await ev(`(() => { const c = document.querySelector('#caCode'); return c.value.slice(c.selectionStart, c.selectionEnd); })()`)), 'a click picks the device and its netlist line');
  await ev(`(() => { const s = document.querySelector('#caFloor [data-f="net"]'); s.value = 'out'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(200);
  ok((await ev(`document.querySelectorAll('#caFloor svg rect[data-n="out"][fill="#ef4444"]').length`)) > 2, 'the net is marked'); await click('#caView [data-v="sch"]'); ok(await ev(`[...document.querySelectorAll('#caSch text')].some(e => e.textContent.trim().toLowerCase() === 'out' && e.style.fontWeight === '700')`), 'also in the schematic'); await click('#caView [data-v="net"]'); await at('#caFloor svg'); await shot('floor-net');
  // rules and the second reviewer (a stand-in for the AI model)
  await click('#caFloor [data-f="rules"]'); await ev(`(() => { const t = document.querySelector('#caFloor [data-f="ruletext"]'); t.value = '- My own rule 42.'; t.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await ev(`(() => { window.asked = []; AI.complete = async (s, p) => { window.asked.push([s, p]); return 'VERDICT: change first\\n<b>xm3</b> is far from xm4.'; }; AI.currentModel = () => ({ label: 'stand-in' }); AI.modelReady = () => true; })()`);
  await click('#caFloor [data-f="second"]', 900); const sec = await ev(`(document.querySelector('#caFloor [data-f="secondtext"]') || {}).innerText || document.querySelector('#caFloor').innerText`), asked = await ev(`window.asked[0] || null`);
  ok(asked && /VERDICT/.test(sec) && /<b>xm3<\/b>/.test(sec), 'second opinion shown as text: ' + sec.slice(0, 60).replace(/\n/g, ' ')); ok(asked && /rule 42/.test(asked[0]) && /FLOOR PLAN:/.test(asked[1]) && /subckt ota_5t/i.test(asked[1]), 'it gets the rules, the netlist and the floor plan');
  await ev(`(() => { const c = document.querySelector('#caCode'); c.value = c.value.replace('w_ld=4u', 'w_ld=5u'); c.dispatchEvent(new Event('input')); })()`); await sleep(900); ok(/netlist changed/.test(await text('#caFloor')), 'a changed netlist is noticed'); await ev(`(() => { const c = document.querySelector('#caCode'); c.value = c.value.replace('w_ld=5u', 'w_ld=4u'); c.dispatchEvent(new Event('input')); })()`); await sleep(900);
  const grab = async () => { await ev(`(() => { window.zipped = null; const mk = window.makeZip || makeZip; window.__mk = window.__mk || mk; window.makeZip = f => { window.zipped = f.map(q => [q.name, typeof q.data === 'string' ? q.data.length : -q.data.length]); return window.__mk(f); }; })()`); await click('#caVirt'); await until(`!document.querySelector('#caVirt').disabled`, 'the export', 60000); return ev(`window.zipped`); };
  const z1 = await grab(); ok(z1 && z1.map(q => q[0]).join().includes('_schematic.il') && z1.some(q => /_floorplan/.test(q[0])) && !z1.some(q => /gds/.test(q[0])) && /no layout yet/.test(await text('#caVNote')), 'Virtuoso export without a layout: ' + JSON.stringify(z1));
  if (process.argv.includes('--draw')) {
    const size = (await fig()).match(/([\d.]+) × ([\d.]+)/); await click('#caFloor [data-f="make"]'); await until(`!!document.querySelector('#caUse')`, 'the drawing', 400000); const lay = await text('#caLay');
    ok(/Clean/.test(lay), 'drawn: ' + lay.split('\n')[0]); const got = lay.match(/([\d.]+) × ([\d.]+)/); ok(Math.abs(got[1] - size[1]) < .02 && Math.abs(got[2] - size[2]) < .02, `the drawing has the size of the plan: ${got[0]}`); await ev(`document.querySelector('#caLayCard').scrollIntoView()`); await sleep(200); await shot('floor-drawn');
    const z2 = await grab(); ok(z2 && z2.some(q => /\.gds$/.test(q[0]) && q[1] < -10000) && z2.some(q => /\.lef$/.test(q[0])), 'Virtuoso export with the layout: ' + JSON.stringify(z2));
  }
  ok(!errors.length, 'no script errors ' + errors.slice(0, 2).join(' | '));
} catch (e) { failed++; console.log('  FAIL ' + e.message); }
finally { try { ws.close(); } catch (e) { } for (const k of kids) { try { k.kill(); } catch (e) { } } await sleep(500); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { } }
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
