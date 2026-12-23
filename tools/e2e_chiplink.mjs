// Chip jobs from the phone in two real browser pages: one is the PC, one a phone without chip tools. GitHub is a stand-in.
//   node tools/e2e_chiplink.mjs [--data <folder with a finished build of the counter chip>] [--shots <folder>]
import http from 'node:http';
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


// a stand-in for GitHub's git data API
const refs = new Map(), objs = new Map(), cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }; let nObj = 0, posts = 0;
const add = o => { const sha = String(++nObj).padStart(40, '0'); objs.set(sha, o); return { sha }; };
const git = http.createServer((q, a) => { let b = ''; q.on('data', d => { b += d; }); q.on('end', () => {
  const send = (c, o, raw) => { a.writeHead(c, Object.assign({ 'content-type': 'application/json' }, cors)); a.end(c === 204 ? undefined : raw ? o : JSON.stringify(o)); };
  if (q.method === 'OPTIONS') return send(204); const u = new URL(q.url, 'http://x'), p = u.pathname.replace('/repos/me/designs', ''), j = b ? JSON.parse(b) : {}; if (q.method === 'POST') posts++;
  if (p === '/git/trees') return send(201, add({ text: j.tree[0].content ?? objs.get(j.tree[0].sha).text })); if (p === '/git/blobs') return send(201, add({ text: j.content })); if (p === '/git/commits') return send(201, add({ tree: j.tree }));
  if (p === '/git/refs') { refs.set(j.ref, j.sha); return send(201, {}); } if (q.method === 'DELETE') { refs.delete(p.replace('/git/', '')); return send(204); }
  const m = /^\/git\/matching-refs\/(.*)$/.exec(p); if (m) return send(200, [...refs].filter(([r]) => r.startsWith('refs/' + m[1])).map(([ref, sha]) => ({ ref, object: { sha } })));
  if (p === '/contents/m') return send(200, objs.get(objs.get(u.searchParams.get('ref')).tree).text, true); send(404, { message: 'Not Found' }); }); });
await new Promise(r => git.listen(0, '127.0.0.1', r)); const hub = 'http://127.0.0.1:' + git.address().port;

async function tab(origin, phone) {
  const t = await (await fetch('http://127.0.0.1:' + dbg + '/json/new?about:blank', { method: 'PUT' })).json(), ws = new WebSocket(t.webSocketDebuggerUrl), wait = new Map(), errors = []; let id = 0; await new Promise(r => ws.addEventListener('open', r));
  ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const send = (method, params = {}) => { const n = ++id; ws.send(JSON.stringify({ id: n, method, params })); return new Promise(r => wait.set(n, r)); };
  const ev = async x => { const r = await send('Runtime.evaluate', { expression: `(async () => { return ${x}; })()`, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error('page: ' + (r.result.exceptionDetails.exception?.description || '')); return r.result.result.value; };
  const until = async (x, what, ms = 20000) => { for (let k = 0; k < ms; k += 250) { if (await ev(x).catch(() => false)) return; await sleep(250); } throw new Error('timed out waiting for ' + what); };
  const click = async (s, ms = 500) => { await ev(`document.querySelector(${JSON.stringify(s)}).click()`); await sleep(ms); }, text = s => ev(`document.querySelector(${JSON.stringify(s)}).innerText`);
  const shot = async n => { if (!shots) return; const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(shots, n + '.png'), Buffer.from(r.result.data, 'base64')); };
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('cp.welcome.seen', '9999'); localStorage.setItem('cp.github.auto', ''); localStorage.setItem('cp-github-token', 'test'); ${phone ? '' : "localStorage.setItem('cp.github.repo', 'me/designs');"} } catch (e) { } window.confirm = () => true; window.alert = () => { };
    { const f = window.fetch.bind(window); window.fetch = (u, o) => { const s = String(u.url || u); if (s.startsWith('https://api.github.com')) return f(s.replace('https://api.github.com', '${hub}'), o); if (${phone} && s.includes('/api/chip-tools/')) return Promise.resolve(new Response('{}', { status: 404 })); return f(u, o); }; }` });
  await send('Emulation.setDeviceMetricsOverride', phone ? { width: 390, height: 844, deviceScaleFactor: 2, mobile: true } : { width: 1500, height: 950, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: origin }); await until(`document.readyState === 'complete' && typeof Projects !== 'undefined' && Projects.online === true && typeof ChipLink !== 'undefined' && Pilots.tools.some(t => t.id === 'chip')`, 'the page', 90000);
  await ev(`Projects.create('${phone ? 'Phone' : 'PC'}')`); await sleep(600); await ev(`Pilots.open('chip')`); await until(`!!document.querySelector('#cpCode')`, 'ChipPilot'); await sleep(1500);
  return { ev, until, click, text, shot, errors, close: () => ws.close() };
}
let A, B;
try {
  A = await tab(url, false); B = await tab(url.replace('127.0.0.1', 'localhost'), true);
  ok(/Runs on your PC/i.test(await B.text('#cpSetup')) && /Use my own PC/i.test(await B.text('#cpSetup')), 'the phone has no chip tools and offers the PC'); await B.shot('link-phone-1');
  await A.click('#clPair', 600); const code = await A.ev(`document.querySelector('#clQr input').value`);
  await B.ev(`(document.querySelector('#clCode').value = ${JSON.stringify(code)}, 1)`); await B.click('#clAdd'); await B.until(`document.querySelector('#cpSetup').innerText.trim() === ''`, 'the answer of the PC', 60000); ok(true, 'paired: the PC answered');
  await A.until(`/last used/.test(document.querySelector('#cpLink').innerText)`, 'the phone in the list of the PC'); ok(true, 'the PC lists the phone'); await A.shot('link-pc-2');
  await B.click('#cpSim'); await B.until(`/PASS/.test(document.querySelector('#cpMainD').innerText)`, 'the simulation', 120000); ok(true, 'a testbench started on the phone ran on the PC'); await B.ev(`document.querySelector('#cpSim').scrollIntoView()`); await B.shot('link-phone-2');
  if (keep) { await B.until(`/counter/.test(document.querySelector('#cpRuns').innerText)`, 'the builds of the PC'); await B.ev(`[...document.querySelectorAll('#cpRuns a')].find(a => a.innerText.trim() === 'counter').click()`); await B.until(`document.querySelectorAll('#cpOut img, #cpRun img').length > 0`, 'the picture of the chip', 60000); ok(true, 'the finished chip opens on the phone, with its picture'); await B.ev(`document.querySelector('#cpOut img, #cpRun img').scrollIntoView()`); await sleep(500); await B.shot('link-phone-3'); }
  await sleep(4000); ok(!refs.size, 'nothing is left in the repository'); console.log('  requests that write to GitHub: ' + posts); ok(![...objs.values()].some(o => /module|counter/.test(o.text || '')), 'GitHub never saw the design');
  await A.click('[data-cldel]'); ok(!/last used/.test(await A.text('#cpLink')), 'the PC removes the phone'); const e = A.errors.concat(B.errors); ok(!e.length, 'no script errors ' + e.slice(0, 3).join(' | '));
} catch (e) { failed++; console.log('  FAIL ' + e.message); if (B) await B.shot('link-fail').catch(() => { }); }
finally { git.close(); for (const x of [A, B]) try { x.close(); } catch (e) { } for (const k of kids) { try { k.kill(); } catch (e) { } } await sleep(500); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { } }
console.log(`${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0);
