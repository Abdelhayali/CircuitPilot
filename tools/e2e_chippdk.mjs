// "Add a process" in a real browser: a made-up foundry kit is read, shown, added and chosen for a build; the analog side too.
// Needs no chip tools (nothing is built).   node tools/e2e_chippdk.mjs [--shots <folder>]
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-pdk-')), sleep = ms => new Promise(r => setTimeout(r, ms)), kids = [];
const shots = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : null;
if (shots) fs.mkdirSync(shots, { recursive: true });
let failed = 0, passed = 0;
const ok = (c, what) => { if (c) { passed++; console.log('  ok   ' + what); } else { failed++; console.log('  FAIL ' + what); } };
const port = 6200 + Math.floor(Math.random() * 300), dbg = 9300 + Math.floor(Math.random() * 500), url = 'http://127.0.0.1:' + port;
fs.mkdirSync(path.join(tmp, 'data'));
const kit = path.join(tmp, 'kit'); spawnSync('python', [path.join(root, 'tools', 'make_demo_kit.py'), kit]);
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
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('cp.welcome.seen', '9999'); localStorage.setItem('cp.github.auto', ''); } catch (e) { } window.confirm = () => true;
    window.saved = []; const old = URL.createObjectURL; URL.createObjectURL = b => { const u = old.call(URL, b); window.lastBlob = b; return u; }; HTMLAnchorElement.prototype.click = function () { if (this.download) { const n = this.download; window.lastBlob.arrayBuffer().then(a => { let s = ''; for (const c of new Uint8Array(a)) s += String.fromCharCode(c); window.saved.push({ n, b: btoa(s) }); }); } else HTMLElement.prototype.click.call(this); };` });
  await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 950, deviceScaleFactor: 1, mobile: false });
  const setv = async (sel, v) => { await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('nothing matches ' + ${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(250); };
  await send('Page.navigate', { url }); await until(`typeof Pilots !== 'undefined' && typeof ChipPilot !== 'undefined'`, 'the app');
  await ev(`Pilots.open('chip')`); await until(`!!document.querySelector('#cpPdk')`, 'ChipPilot');
  await setv('#cpPdk', 'own'); await until(`!!document.querySelector('#cpPdkAdd')`, 'the own process panel');
  ok(/Add a process from foundry files/.test(await text('#cpOwn')), 'My own process offers to add one from foundry files');
  await click('#cpPdkAdd'); await until(`!!document.querySelector('#cpPdkFolders')`, 'the form');
  await setv('#cpPdkName', 'demo65'); await setv('#cpPdkFolders', path.join(kit, 'cells'));
  ok(await ev(`document.querySelector('#cpPdkSave').disabled`), 'nothing can be added before the files are read');
  await click('#cpPdkScan', 300); await until(`/timing corners/.test(document.querySelector('#cpPdkBox').innerText)`, 'the kit read');
  let t = await text('#cpPdkBox');
  ok(/17 cells \(1 flip-flops, 8 buffers, 2 fillers\), \d metal layers, 3 timing corners, 1\.2 V, rows 1\.8/.test(t), 'what was found: ' + (t.match(/\d+ cells[^\n]*/) || [''])[0].slice(0, 120));
  ok(/4 timing libraries/.test(t) && /2 technology LEFs/.test(t) && /packed/.test(t) && /sign-off/.test(t), 'the files by kind, the packed file and the note on sign-off');
  ok(await ev(`!!document.querySelector('#cpPdkTech') && !!document.querySelector('#cpPdkTap')`), 'the metal stack and the tap distance can be chosen');
  await ev(`(() => { const s = document.querySelector('#cpPdkTech'); s.value = [...s.options].find(o => /6m/.test(o.textContent)).value; s.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(600);
  await until(`/6 metal layers/.test(document.querySelector('#cpPdkBox').innerText)`, 'the other metal stack'); ok(true, 'choosing the 6-metal technology LEF reads the kit again');
  await shot('pdk-1-form');
  await click('#cpPdkSave', 300); await until(`document.querySelector('#cpOwnImp') && document.querySelector('#cpOwnImp').value === 'demo65'`, 'the process added');
  t = await text('#cpOwn'); ok(/demo65/.test(t) && /6 metal layers/.test(t) && /sign-off decks/.test(t) && !/Process folder \(PDK root\)/.test(t), 'the new process is chosen and described; the folder fields are gone');
  ok(fs.existsSync(path.join(tmp, 'data', 'chip', 'pdks', 'demo65', 'import.json')) && !fs.existsSync(path.join(tmp, 'data', 'chip', 'pdks', 'demo65', 'demo65', 'libs.ref')), 'the settings folder is on disk, without a copy of the kit');
  ok((await ev(`document.querySelector('#cpKind').value`)) === 'core', 'the build is set to a core block');
  // the analog side
  await click('#cpPdkAdd'); await until(`!!document.querySelector('#cpPdkModels')`, 'the form again');
  await setv('#cpPdkModels', path.join(kit, 'models', 'dk_models.scs')); await click('#cpPdkRead', 300); await until(`/Spectre model file/.test(document.querySelector('#cpPdkBox').innerText)`, 'the Spectre note'); ok(true, 'a Spectre model file is refused with what to do');
  await setv('#cpPdkModels', path.join(kit, 'models', 'dk_models.l')); await click('#cpPdkRead', 300); await until(`!!document.querySelector('#cpPdkAnalog')`, 'the models read');
  ok((await ev(`[...document.querySelectorAll('[data-pc]')].map(s => s.value).join()`)).startsWith('tt,ss,ff') && (await ev(`document.querySelectorAll('[data-pd]:checked').length`)) === 3, 'corner sections are matched and the three devices ticked');
  await setv('#cpPdkName', 'demo65'); await click('#cpPdkAnalog', 600); await until(`fs => true`, 'x', 500).catch(() => { });
  await sleep(800); const prof = path.join(tmp, 'data', 'chip', 'processes', 'demo65.json'); ok(fs.existsSync(prof) && Object.keys(JSON.parse(fs.readFileSync(prof, 'utf8')).devices).length === 3, 'the analog setup is saved as a private profile');
  await shot('pdk-2-added');
  // the pad ring: IO cells, a bond pad cell and a ready seal ring; then a full chip can be chosen
  ok(/no IO library was given/.test(await text('#cpOwn')), 'without IO pads the process builds core blocks only');
  await setv('#cpPdkFolders', path.join(kit, 'cells')); await setv('#cpPdkPads', path.join(kit, 'io')); await setv('#cpPdkBond', path.join(kit, 'bond')); await setv('#cpPdkSeal', path.join(kit, 'seal', 'dk_seal_800.gds'));
  await click('#cpPdkScan', 300); await until(`!!document.querySelector('[data-pr="in"]')`, 'the IO library read');
  ok((await ev(`['in','out','analog','vdd','vss','iovdd','iovss'].map(k => document.querySelector('[data-pr="' + k + '"]').value).join()`)) === 'dk_io_in,dk_io_out,dk_io_ana,dk_io_vdd,dk_io_vss,dk_io_vddio,dk_io_vssio', 'the IO cells are sorted into their roles');
  ok((await ev(`document.querySelector('[data-pp="pin.toCore"]').value + ' ' + document.querySelector('[data-pp="pin.fromCore"]').value + ' ' + document.querySelector('[data-pp="ties.out"]').value + ' | ' + document.querySelector('[data-pp="bond_offset"]').value`)) === 'C I OEN=0 DS=0 | 5, -50', 'pins, tied control pins and the bond pad offset are filled in');
  await setv('[data-pp="ties.out"]', 'OEN=0 DS=1'); await until(`document.querySelector('[data-pp="ties.out"]') && document.querySelector('[data-pp="ties.out"]').value === 'OEN=0 DS=1' && !document.querySelector('#cpPdkScan').disabled`, 'the tie kept');
  ok(/7 IO cells, 2 fillers, a corner cell, bond pad 50 × 50/.test(await text('#cpPdkBox')), 'what the IO library holds: ' + ((await text('#cpPdkBox')).match(/\d+ IO cells[^.]*/) || [''])[0]);
  await click('#cpPdkSave', 300); await until(`/Full chip: with its IO pads, bond pads and the seal ring/.test(document.querySelector('#cpOwn').innerText)`, 'the process with its pad ring');
  ok(JSON.parse(fs.readFileSync(path.join(tmp, 'data', 'chip', 'pdks', 'demo65', 'import.json'), 'utf8')).pads.ties.out.DS === 1, 'the changed tie is saved');
  await setv('#cpKind', 'chip'); await sleep(500);
  ok((await ev(`document.querySelector('#cpKind').value`)) === 'chip' && /pads/.test(await text('#cpChipNote')) && !/without its IO pads/.test(await ev(`document.body.innerText`)), 'a full chip can be chosen: ' + (await text('#cpChipNote')).slice(0, 90).replace(/\n/g, ' '));
  await click('#cpShowTop', 500).catch(() => { });
  const top = await ev(`(ChipPilot.makeChip(ChipPilot.modules({ 'c.v': 'module c(input clk, input a, output y); assign y = a; endmodule' })[0], { pdk: 'demo65', clock: 'clk' }) || {}).verilog || ''`);
  ok(/dk_io_out pad_y/.test(top) && /\.I\(y_core\)/.test(top) && /\.OEN\(1'b0\), \.DS\(1'b1\)/.test(top) && /dk_io_in pad_clk/.test(top) && /\.VDDPST\(IOVDD\)/.test(top) && /dk_io_vdd pad_vdd_0/.test(top), 'the chip top level uses the IO cells, pins and ties of the added process');
  await shot('pdk-3-chip'); await setv('#cpKind', 'core');
  // removing it
  await click('#cpPdkAdd', 300); await click('#cpPdkDel', 600); await until(`!document.querySelector('#cpPdkDel')`, 'the process removed');
  ok(!fs.existsSync(path.join(tmp, 'data', 'chip', 'pdks', 'demo65')) && fs.existsSync(path.join(kit, 'cells', 'lib')), 'Remove forgets the settings and leaves the kit alone');
  ok(!errors.length, 'no errors on the page' + (errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''));
} catch (e) { failed++; console.log('  FAIL ' + e.message); }
finally { try { ws.close(); } catch (e) { } for (const k of kids) { try { k.kill(); } catch (e) { } } await sleep(500); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { } }
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
