// The welcome dialog's product choice in a real browser: CircuitPilot (3D board) or ChipPilot (film, Open ChipPilot).
//   node tools/e2e_welcome_choice.mjs [--shots <folder>]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-wel-')), sleep = ms => new Promise(r => setTimeout(r, ms)), kids = [];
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
  await send('Emulation.setDeviceMetricsOverride', { width: 1300, height: 850, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  await until(`typeof Welcome !== 'undefined' && !!document.querySelector('#welModal') && !document.querySelector('#welModal').classList.contains('hidden')`, 'the welcome dialog on a first visit', 30000);
  ok((await ev(`document.querySelectorAll('#welProd button').length`)) === 2 && await ev(`document.querySelector('#welProd [data-p="board"]').classList.contains('on') && document.querySelector('#welChip').classList.contains('hidden') && !document.querySelector('#welBoard').classList.contains('hidden')`), 'the dialog offers CircuitPilot (chosen) and ChipPilot');
  await shot('welcome-1-board');
  await click('#welProd [data-p="chip"]', 900);
  ok(await ev(`!document.querySelector('#welChip').classList.contains('hidden') && document.querySelector('#welBoard').classList.contains('hidden') && !document.querySelector('#welFilm').classList.contains('hidden') && /chippilot-ecg-uart\.mp4/.test(document.querySelector('#welFilm video').src)`), 'choosing ChipPilot shows its text and the film');
  ok(/ChipPilot/.test(await text('#welTitle')) && /Analog:/.test(await text('#welChip')), 'with the ChipPilot title and what it does');
  await sleep(1500); await shot('welcome-2-chip');
  await click('#welProd [data-p="board"]', 600);
  ok(await ev(`document.querySelector('#welChip').classList.contains('hidden') && document.querySelector('#welFilm').classList.contains('hidden') && document.querySelector('#welFilm video').paused`) && /Welcome to CircuitPilot/.test(await text('#welTitle')), 'back to CircuitPilot: the 3D board again, the film paused');
  await click('#welProd [data-p="chip"]', 500); await click('#welChipOpen', 1500);
  ok(await ev(`document.querySelector('#welModal').classList.contains('hidden') && !!document.querySelector('#cpCode')`), 'Open ChipPilot closes the dialog and opens the tool');
  // the website's first dialog: two big buttons
  await ev(`(() => { Pilots.close(); Welcome.pick(); })()`); await sleep(500);
  ok((await ev(`document.querySelectorAll('#welPick button[data-p]').length`)) === 2 && /ChipPilot\s*beta/i.test(await text('#welPick')) && /CircuitPilot/.test(await text('#welPick')) && (await ev(`document.querySelector('#welPick button').getBoundingClientRect().height`)) >= 200, 'the first dialog has two big buttons: CircuitPilot and ChipPilot (beta)');
  await shot('welcome-0-pick');
  await click('#welPick [data-p="chip"]', 900);
  ok(await ev(`!document.querySelector('#welPick') && !document.querySelector('#welModal').classList.contains('hidden') && !document.querySelector('#welChip').classList.contains('hidden') && !document.querySelector('#welFilm').classList.contains('hidden')`), 'ChipPilot goes on to its film');
  await ev(`(() => { Welcome.close(); Welcome.pick(); })()`); await sleep(400); await click('#welPick [data-p="board"]', 800);
  ok(await ev(`!document.querySelector('#welPick') && !document.querySelector('#welModal').classList.contains('hidden') && document.querySelector('#welChip').classList.contains('hidden')`), 'CircuitPilot goes on to the usual welcome');
  ok(errors.length === 0, 'no script errors' + (errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''));
} catch (e) { failed++; console.log('  FAIL ' + e.message); }
finally { try { ws.close(); } catch (e) { } for (const k of kids) { try { k.kill(); } catch (e) { } } await sleep(500); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { } }
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
