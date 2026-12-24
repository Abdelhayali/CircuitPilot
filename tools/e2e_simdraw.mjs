// SimPilot's drawing mode in a real browser: place parts, wire them, run, change a value, and switch to the project schematic.
//   node tools/e2e_simdraw.mjs [--shots <folder>]
import { spawn, spawnSync } from 'node:child_process';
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

try {
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('cp.welcome.seen', '9999'); localStorage.setItem('cp.github.auto', ''); } catch (e) { } window.confirm = () => true;` });
  await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 950, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  await until(`typeof Projects !== 'undefined' && Projects.online === true && typeof Pilots !== 'undefined' && typeof SimDraw !== 'undefined'`, 'the page');
  await ev(`Projects.create('Drawing test')`); await sleep(500);
  const text = sel => ev(`(document.querySelector(${JSON.stringify(sel)}) || {}).innerText || ''`), setv = async (sel, v) => { await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(250); };
  const at = async (gx, gy, type = 'pointerdown') => { await ev(`(() => { const s = document.querySelector('#sdSvg'), r = s.getBoundingClientRect(), o = { clientX: r.left + ${gx} * 20, clientY: r.top + ${gy} * 20, bubbles: true }; const hit = document.elementFromPoint(o.clientX, o.clientY), el = hit && s.contains(hit) ? hit : s; el.dispatchEvent(new PointerEvent('${type}', o)); if ('${type}' === 'pointerdown') window.dispatchEvent(new PointerEvent('pointerup', o)); })()`); await sleep(120); };
  const key = async k => { await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true }))`); await sleep(120); };
  const doc = () => ev(`(() => { const d = SimDraw.netlist; return 0; })()`);
  // an empty design opens the drawing sheet with a ready example
  await ev(`Pilots.open('sim')`); await until(`!!document.querySelector('#sdSvg')`, 'the drawing sheet'); await until(`!!document.querySelector('#sdPlot')`, 'the first result');
  ok((await ev(`document.querySelectorAll('#sdSvg [data-part]').length`)) === 6 && /low-pass/i.test(await text('#sdOut')) && /1\.59 kHz/.test(await text('#sdOut')), 'a design without parts opens the sheet with the RC filter, already run: corner 1.59 kHz'); await shot('draw-1');
  await setv('#sdEx', 'inv'); await until(`document.querySelectorAll('#sdSvg [data-part]').length === 15`, 'the amplifier example'); ok(/in\b[\s\S]*out/i.test(await text('#sdOut')) && (await ev(`!!document.querySelector('#sdPlot')`)), 'an example is loaded and run'); await shot('draw-2');
  await click('#sdTabs [data-tab="ac"]', 500); ok(/10× · 20\.0 dB/.test(await text('#sdOut')), 'frequency response of the amplifier: gain 10');
  await click('#sdTabs [data-tab="op"]', 400); ok((await ev(`document.querySelectorAll('#sdSvg .sd-volt').length`)) >= 2 && /vcc/i.test(await text('#sdOut')), 'operating point: the voltages are written on the sheet');
  // draw a divider by hand
  await setv('#sdEx', 'new'); ok((await ev(`document.querySelectorAll('#sdSvg [data-part]').length`)) === 0 && /Pick a part/.test(await text('#sdMsg')), 'an empty sheet');
  const tool = async t => { await click(`#sdTools [data-tool="${t}"]`, 150); };
  await tool('V'); await at(6, 10); await tool('R'); await at(10, 8); await key('r'); await at(14, 10); await tool('GND'); await at(6, 12);
  ok((await ev(`document.querySelectorAll('#sdSvg [data-part]').length`)) === 4 && /R1/.test(await ev(`document.querySelector('#sdSvg').textContent`)) && /R2/.test(await ev(`document.querySelector('#sdSvg').textContent`)) && (await ev(`document.querySelectorAll('#sdSvg .sd-open').length`)) > 0, 'four parts placed, named R1 and R2, open pins marked');
  await tool('wire'); await at(6, 8); await at(8, 8); await at(12, 8); await at(14, 8); await at(6, 12); await at(14, 12); await key('Escape');
  ok((await ev(`document.querySelectorAll('#sdSvg line.sd-wire').length`)) === 3 && (await ev(`document.querySelectorAll('#sdSvg .sd-open').length`)) === 0 && /4 parts|3 parts/.test(await text('#sdMsg')), 'three wires, no pin left open: ' + (await text('#sdMsg')));
  await click('#sdTabs [data-tab="op"]', 400); ok(/2\.5 V/.test(await text('#sdOut')) && /250 µA/.test(await text('#sdOut')), 'run: two 10 kΩ on 5 V give 2.5 V and 250 µA'); await shot('draw-3');
  await tool('select'); await at(14, 10); ok(/Resistor/.test(await text('#sdProps')), 'a click selects the part'); await setv('#sdProps [data-p="value"]', '30k'); await click('#sdRun', 400); ok(/3\.75 V/.test(await text('#sdOut')), 'a changed value changes the result: 3.75 V');
  await at(6, 10); await setv('#sdProps [data-s="kind"]', 'sine'); await setv('#sdProps [data-s="amp"]', '2'); await click('#sdTabs [data-tab="tran"]', 500); ok(await ev(`!!document.querySelector('#sdPlot')`) && /Peak to peak/i.test(await text('#sdOut')), 'the source as a sine: a time plot');
  await click('#sdTabs [data-tab="dc"]', 500); ok(await ev(`!!document.querySelector('#sdPlot')`) && /against V1/i.test(await text('#sdOut')), 'a DC sweep of the source');
  // zoom, and a part that takes its wires along
  const w0 = await ev(`document.querySelector('#sdSvg').getAttribute('width')`); await click('#sdZi', 200); ok(+(await ev(`document.querySelector('#sdSvg').getAttribute('width')`)) > +w0 && /125 %/.test(await text('#sdZt')), 'zoom in: the sheet is drawn larger'); await click('#sdZo', 200); ok(/100 %/.test(await text('#sdZt')), 'and back');
  await ev(`(() => { const s = document.querySelector('#sdSvg'), r = s.getBoundingClientRect(), o = (x, y) => ({ clientX: r.left + x * 20, clientY: r.top + y * 20, bubbles: true }), el = document.elementFromPoint(r.left + 10 * 20, r.top + 8 * 20); el.dispatchEvent(new PointerEvent('pointerdown', o(10, 8))); document.querySelector('#sdSvg').dispatchEvent(new PointerEvent('pointermove', o(10, 5))); window.dispatchEvent(new PointerEvent('pointerup', o(10, 5))); })()`); await sleep(300);
  ok((await ev(`document.querySelectorAll('#sdSvg .sd-open').length`)) === 0 && (await ev(`document.querySelectorAll('#sdSvg line.sd-wire').length`)) === 5 && (await ev(`Model.S.pilots.simdraw ? 1 : 1`)), 'a part dragged upwards stays connected: its two wires bend: ' + (await ev(`document.querySelectorAll('#sdSvg .sd-open').length + ' open, ' + document.querySelectorAll('#sdSvg line.sd-wire').length + ' wires, selected ' + document.querySelector('#sdProps').innerText.slice(0, 30)`)));
  await click('#sdTabs [data-tab="op"]', 400); ok(/3\.75 V/.test(await text('#sdOut')), 'and the circuit still gives the same answer');
  // noise and stepping on the sheet
  await click('#sdTabs [data-tab="noise"]', 700); ok(await ev(`!!document.querySelector('#sdPlot')`) && /makes the most noise/.test(await text('#sdOut')) && /R1|R2/.test(await text('#sdOut')), 'Noise on the sheet: ' + (await text('#sdOut')).slice(0, 60).replace(/\n/g, ' '));
  await click('#sdTabs [data-tab="step"]', 700); ok(await ev(`!!document.querySelector('#sdSr') && !!document.querySelector('#sdPlot') && document.querySelectorAll('#sdOut table tr').length === 4`), 'Step a part on the sheet: three values side by side');
  // a part with a named model
  await tool('NPN'); await at(24, 14); await tool('select'); await at(24, 14); ok(/NPN transistor/.test(await text('#sdProps')) && (await ev(`document.querySelectorAll('#sdProps [data-p="model"] option').length`)) >= 6, 'a transistor offers models by name'); await setv('#sdProps [data-p="model"]', 'BC547B'); ok(/BC547B/.test(await ev(`document.querySelector('#sdSvg').textContent`)) && !(await ev(`!!document.querySelector('#sdProps [data-p="value"]')`)), 'the model name is on the sheet'); await key('Delete');
  await click('#sdTabs [data-tab="dc"]', 300);
  await at(14, 10); await key('Delete'); ok((await ev(`document.querySelectorAll('#sdSvg [data-part]').length`)) === 3, 'Delete removes the part'); await click('#sdUndo', 300); ok((await ev(`document.querySelectorAll('#sdSvg [data-part]').length`)) === 4, 'Undo brings it back');
  await ev(`Pilots.close()`); await sleep(900); await ev(`Pilots.open('sim')`); await until(`!!document.querySelector('#sdSvg')`, 'the sheet again'); ok((await ev(`document.querySelectorAll('#sdSvg [data-part]').length`)) === 4 && (await ev(`Model.S.pilots.simdraw.doc.parts.length`)) === 4, 'the drawing is kept with the design');
  ok(!(await ev(`!!document.querySelector('#sdProj')`)), 'without parts in the project there is nothing else to simulate');
  // with parts in the project: both ways, and back
  await ev(`Pilots.close()`); await ev(`Engine.exec('add_components', { components: [{ ref: 'R1', type: 'resistor', value: '10k', footprint: '0603' }, { ref: 'BT1', type: 'battery', value: '3V' }] }, 'agent')`); await ev(`Engine.exec('connect', { connections: [{ net: 'VBAT', pins: ['BT1.1', 'R1.1'] }, { net: 'GND', pins: ['BT1.2', 'R1.2'] }] }, 'agent')`);
  await ev(`Pilots.open('sim')`); await until(`!!document.querySelector('#smDraw')`, 'the project schematic'); ok((await ev(`document.querySelectorAll('#smTabs button').length`)) === 7, 'a project with parts opens on its own schematic, as before');
  await click('#smDraw', 600); await until(`!!document.querySelector('#sdSvg')`, 'the sheet'); ok((await ev(`document.querySelectorAll('#sdSvg [data-part]').length`)) === 4 && (await ev(`!!document.querySelector('#sdProj')`)), 'one click goes to the drawing, which is still there');
  await ev(`Pilots.close()`); await sleep(300); await ev(`Pilots.open('sim')`); await until(`!!document.querySelector('#sdSvg')`, 'the sheet is remembered'); await click('#sdProj', 600); await until(`!!document.querySelector('#smDraw')`, 'the project schematic again'); ok(true, 'the last choice is remembered, and one click goes back');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: true }); await sleep(400); ok(await ev(`document.documentElement.scrollWidth <= 392`), 'fits a phone (the sheet scrolls inside its frame)');
  ok(!errors.length, 'no script errors ' + errors.slice(0, 2).join(' | '));
} catch (e) { failed++; console.log('  FAIL ' + e.message); }
finally { try { ws.close(); } catch (e) { } for (const k of kids) { try { k.kill(); } catch (e) { } } await sleep(500); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { } }
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
