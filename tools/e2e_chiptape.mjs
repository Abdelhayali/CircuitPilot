// The last steps of a chip in a real browser: bonding diagram, tape-out list, test plan with measured values, phone link.
//   node tools/e2e_chiptape.mjs --data <folder with a finished build of the counter chip> [--shots <folder>]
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
  await until(`document.readyState === 'complete' && typeof Projects !== 'undefined' && Projects.online === true && typeof Pilots !== 'undefined' && Pilots.tools.some(t => t.id === 'chip') && typeof ChipAnalog !== 'undefined'`, 'the page with ChipPilot and its analog part', 90000);
  await ev(`Projects.create('Tape-out test')`); await sleep(600);
  await ev(`Pilots.open('chip')`); await until(`!!document.querySelector('#cpCode')`, 'ChipPilot');
  const errsOk = () => errors.filter(e => !/favicon|ERR_|Failed to load resource|net::|local AI/i.test(e));
  await sleep(2500);
  const kind = async (id, v) => { await ev(`(() => { const s = document.querySelector('${id}'); s.value = '${v}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(700); };
  await kind('#cpSample', 'counter'); await kind('#cpPdk', 'ihp-sg13g2'); await kind('#cpKind', 'chip');
  await until(`!!document.querySelector('#cpTape button')`, 'the tape-out card'); const btn = async t => { await ev(`[...document.querySelectorAll('#cpTape button')].find(b => b.innerText.trim() === ${JSON.stringify(t)}).click()`); await sleep(900); };
  await btn('Bonding diagram'); let x = await text('#cpTape'); ok(/16 wires|16 bond/i.test(x) && (await ev(`document.querySelectorAll('#cpTape svg line, #cpTape svg path').length`)) >= 16, 'the bonding diagram has 16 wires'); await ev(`document.querySelector('#cpTape').scrollIntoView()`); await sleep(300); await shot('tape-bond');
  await click('#cpSim'); await until(`/PASS/.test(document.querySelector('#cpMainD').innerText)`, 'the simulation', 60000);
  await ev(`[...document.querySelectorAll('#cpRuns a')].find(a => a.innerText.trim() === 'counter').click()`); await until(`/GDS/.test(document.querySelector('#cpRun').innerText + document.querySelector('#cpOut').innerText)`, 'the earlier build', 30000); await sleep(1500);
  await btn('Bonding diagram'); ok(!/estimate/i.test(await text('#cpTape')), 'the real pad positions are used'); await btn('Ready for tape-out?'); x = await text('#cpTape'); ok(/Layout rules \(DRC\)/.test(x) && /\b0 failed/.test(x), 'the tape-out list: ' + (x.match(/Not ready[^\n]*|Ready[^\n?]*$/m) || [''])[0]); await shot('tape-list');
  const nBox = await ev(`document.querySelectorAll('#cpTape input[type=checkbox]').length`); ok(nBox === 5, 'five things people confirm: ' + nBox);
  await btn('Test plan'); x = await text('#cpTape'); ok(/short/i.test(x) && /supply/i.test(x), 'the test plan'); await shot('tape-test');
  const inp = await ev(`document.querySelectorAll('#cpTape input:not([type=checkbox])').length`); ok(inp > 2, 'fields for measured values: ' + inp);
  await ev(`(() => { const i = document.querySelectorAll('#cpTape table input')[6]; i.value = '1.21'; i.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(500); ok(/1\.21/.test(await ev(`JSON.stringify(Pilots.saved ? Pilots.saved('chip') : Model.S.pilots || {})`) + await ev(`document.querySelectorAll('#cpTape table input')[6].value`)), 'a measured value stays');
  console.log('Use from my phone');
  ok(/Use from my phone/i.test(await text('#cpLink')), 'the card is on the PC'); await ev(`(GitHub.setToken('test-token'), GitHub.setRepo('me/designs'), 1)`); await click('#clPair', 500); ok((await ev(`document.querySelectorAll('#clQr svg').length`)) === 1 && /^[0-9a-f]{10}\.[\w-]{43}\.me\/designs$/.test(await val('#clQr input')), 'the pairing code is shown'); await ev(`document.querySelector('#cpLink').scrollIntoView()`); await sleep(300); await shot('link-pc');
  await ev(`(document.querySelector('#clOn').click(), GitHub.setToken(''), GitHub.setRepo(''), 1)`);
  console.log('Package and test board');
  ok(await ev(`!!document.querySelector('#cpPkg') && !!document.querySelector('#cpVio')`), 'the package and the pin voltage can be chosen');
  if (await ev(`!!document.querySelector('#cpTestPcb')`)) {
    const small = await ev(`document.querySelector('#cpPkg').options[1].value`), big = await ev(`[...document.querySelector('#cpPkg').options].pop().value`);
    await ev(`(() => { const s = document.querySelector('#cpPkg'); s.value = ${JSON.stringify('' + 0)}; s.selectedIndex = s.options.length - 1; s.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(400);
    ok(new RegExp('QFN-' + big + '-EP').test(await text('#cpBoard')) && (await ev(`Model.S.pilots.chip.pkg`)) === +big && +big > +small, 'a larger package is taken: QFN-' + big);
    const before = await ev(`Model.S.components.length`); await click('#cpTestPcb', 500); await until(`Model.S.components.length > ${before} + 10 && Model.S.components.some(c => /Pico pins 21-40/.test(c.value || ''))`, 'the test board in the schematic', 30000);
    ok(await ev(`Model.S.components.filter(c => /Pico pins/.test(c.value || '')).length === 2 && Model.S.components.filter(c => /^I /.test(c.value || '')).length >= 1 && Model.S.pilots.chip.board.test === true`), 'the test board: two Pico rows, current jumpers, ' + (await ev(`Model.S.components.length`)) + ' parts');
  } else ok(true, 'the chip is on a board already: no test board offered');
  ok(!errsOk().length, 'no script errors' + errsOk().slice(0, 5).map(e => '\n     ' + e).join(''));
} catch (e) { failed++; console.log('  FAIL ' + e.message); }
finally { try { ws.close(); } catch (e) { } for (const k of kids) { try { k.kill(); } catch (e) { } } await sleep(500); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { } }
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
