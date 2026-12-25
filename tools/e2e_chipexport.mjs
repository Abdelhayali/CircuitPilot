// The two exports of a finished design, in a real browser and through the MCP server: all files as one zip, and the scripts for
// Cadence Genus and Innovus. Works on a small made-up build and block, so it needs no chip tools.
//   node tools/e2e_chipexport.mjs [--shots <folder>]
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
const put = (p, t) => { p = path.join(tmp, 'data', 'chip', p); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof t === 'string' ? t : JSON.stringify(t)); }, J = '20260101-000000', F = `runs/${J}/runs/run/final/`;
put(`runs/${J}/job.json`, { id: J, top: 'counter', state: 'done', pdk: 'sky130A', started: 1, finished: 60 }); put(`runs/${J}/log.txt`, 'log'); put(`runs/${J}/config.json`, {}); put(`runs/${J}/src/counter.v`, 'module counter;'); put(F + 'metrics.json', { design__instance__count: 5 });
for (const [d, n] of [['gds', 'counter.gds'], ['lef', 'counter.lef'], ['def', 'counter.def'], ['nl', 'counter.nl.v'], ['spice', 'counter.spice'], ['sdf', 'tt/counter__tt.sdf']]) put(F + d + '/' + n, n);
put(`runs/${J}/runs/run/55-openroad-irdropreport/irdrop.rpt`, 'Net              : VDD\nCorner           : tt\nTotal power      : 2.0e-04 W\nSupply voltage   : 1.80e+00 V\n'); put(`runs/${J}/runs/run/55-openroad-irdropreport/net-VDD.csv`, 'Instance,Terminal,Layer,X location,Y location,Voltage\n' + Array.from({ length: 60 }, (_, i) => `u${i},VPWR,met1,${(i % 10) * 12},${Math.floor(i / 10) * 9},${(1.8 - i * 0.0005).toFixed(6)}`).join('\n') + '\n');
for (const x of ['gds', 'lef', 'cdl', 'sp']) put(`blocks/amp/amp.${x}`, 'amp ' + x); put('blocks/amp/result.json', { ok: true, clean: true, name: 'amp', pins: ['inp', 'out'], digital: {} });
const unzip = b64 => { const f = path.join(tmp, 'x.zip'); fs.writeFileSync(f, Buffer.from(b64, 'base64')); return JSON.parse(spawnSync('python', ['-c', 'import zipfile,json,sys; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(json.dumps(z.namelist()))', f], { encoding: 'utf8' }).stdout); };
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
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('cp.welcome.seen', '9999'); localStorage.setItem('cp.github.auto', ''); } catch (e) { } window.confirm = () => true;
    window.saved = []; const old = URL.createObjectURL; URL.createObjectURL = b => { const u = old.call(URL, b); window.lastBlob = b; return u; }; HTMLAnchorElement.prototype.click = function () { if (this.download) { const n = this.download; window.lastBlob.arrayBuffer().then(a => { let s = ''; for (const c of new Uint8Array(a)) s += String.fromCharCode(c); window.saved.push({ n, b: btoa(s) }); }); } else HTMLElement.prototype.click.call(this); };` });
  await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 950, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  await until(`typeof Projects !== 'undefined' && Projects.online === true && typeof Pilots !== 'undefined' && Pilots.tools.some(t => t.id === 'chip') && typeof ChipCadence !== 'undefined'`, 'the page');
  await ev(`Projects.create('Export test')`); await sleep(500);
  const cfg = `(() => { const s = Object.values(ChipPilot.SAMPLES).find(x => x.name === 'counter'); return { files: s.files, top: 'counter', clock: 'clk', period: 20, util: 40, kind: 'core', pdk: 'sky130A', picked: true, last: '${J}', analog: { netlist: '.subckt amp inp out\\n.ends', lay: { ok: true, clean: true, name: 'amp', width: 10, height: 10, devices: 2, lvs: { match: true, ran: true }, drc: { ran: true, count: 0 }, pins: ['inp', 'out'], block: { name: 'amp' } } } }; })()`;
  await ev(`(() => { Model.mutate(() => { Model.S.pilots = Object.assign({}, Model.S.pilots, { chip: ${cfg} }); }); })()`); await sleep(300);
  const last = async re => { await until(`window.saved.some(s => ${re}.test(s.n))`, 'the download ' + re); return ev(`window.saved.filter(s => ${re}.test(s.n)).pop()`); };
  await ev(`Pilots.open('chip')`); await until(`!!document.querySelector('[data-get="all"]')`, 'the finished build');
  await click('[data-get="all"]', 200); let z = unzip((await last('/all-files/')).b); ok(['gds/counter.gds', 'lef/counter.lef', 'def/counter.def', 'netlist/counter.nl.v', 'netlist/counter.spice', 'timing/counter__tt.sdf', 'verilog/counter.v', 'README.txt'].every(n => z.includes('counter/' + n)) && z.some(n => /testbench\//.test(n)), 'digital: all files in one zip: ' + z.length);
  await ev(`(() => { document.querySelector('#cpCad').open = true; document.querySelector('#cpCad').scrollIntoView(); })()`); await sleep(200);
  await click('#cpCadGo', 200); z = unzip((await last('/cadence/')).b); ok(['setup.tcl', 'genus.tcl', 'innovus.tcl', 'mmmc.tcl', 'constraints.sdc', 'run.sh', 'README.txt', 'rtl/counter.v'].every(n => z.includes('counter-cadence/' + n)), 'Genus and Innovus: ' + z.length + ' files'); ok(/Exported/.test(await text('#cpCadNote')), 'and says so'); await shot('export-cadence');
  await click('#cpCadOwn', 300); await click('#cpCadGo', 300); ok(/not complete.*slow corner/i.test(await text('#cpCadNote')), 'own PDK: asks for what is missing');
  await ev(`(() => { const v = { libSlow: '/k/ss.lib', libFast: '/k/ff.lib', lefs: '/k/t.lef /k/c.lef', map: '/k/m', node: '65', site: 'core', pwrPins: 'VDD', gndPins: 'VSS', fill: 'F1', bottom: 'M2', top: 'M7', vLayer: 'M6', hLayer: 'M7', pgWidth: '2', pgSpace: '2', pgPitch: '60' }; for (const [k, t] of Object.entries(v)) { const i = document.querySelector('[data-cadkit="' + k + '"]'); i.value = t; i.dispatchEvent(new Event('change', { bubbles: true })); } })()`);
  await ev(`window.saved.length = 0`); await click('#cpCadGo', 200); z = unzip((await last('/cadence/')).b); ok(z.length >= 8, 'own PDK: exported'); ok(!(await ev(`JSON.stringify(Model.S).includes('/k/ss.lib')`)), 'its paths are not saved with the project'); await shot('export-own');
  // the other exports of the same card
  const pick = async v => { await ev(`(() => { const s = document.querySelector('#cpCadFlow'); s.value = '${v}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(300); };
  await click('#cpCadOwn', 300); await pick('synopsys'); await ev(`window.saved.length = 0`); await click('#cpCadGo', 200); z = unzip((await last('/synopsys/')).b); ok(['setup.tcl', 'dc.tcl', 'icc2.tcl', 'constraints.sdc', 'run.sh', 'rtl/counter.v'].every(n => z.includes('counter-synopsys/' + n)), 'Design Compiler and IC Compiler II: ' + z.length + ' files');
  await pick('tt'); await click('#cpCadGo', 200); z = unzip((await last('/tt_um_counter/')).b); ok(['src/project.v', 'src/counter.v', 'info.yaml', 'docs/info.md', 'README.md'].every(n => z.includes('tt_um_counter/' + n)), 'Tiny Tapeout: ' + z.length + ' files'); await shot('export-tt'); await pick('cadence');
  // the voltage drop map of the build, and the buttons that need a build
  ok(await ev(`!!document.querySelector('#cpEquiv') && !!document.querySelector('#cpSimG') && !document.querySelector('#cpSimG').classList.contains('hidden') && !!document.querySelector('#cpScan')`), 'gate simulation, proof and scan chain are offered');
  await ev(`document.querySelector('#cpDrop').scrollIntoView()`); await click('#cpDrop', 200); await until(`!!document.querySelector('#cpDropCv')`, 'the voltage drop map'); ok(/VDD worst 29\.5 mV/.test(await text('#cpDropOut')) && (await ev(`document.querySelector('#cpDropCv').width > 100`)), 'voltage drop map: ' + (await text('#cpDropOut')).slice(0, 120).replace(/\n/g, ' ')); await shot('export-drop');
  // power by block, the clock check and the build options
  ok(await ev(`['cpPower', 'cpCdc', 'cpClocks', 'cpGate', 'cpKeep'].every(i => !!document.querySelector('#' + i))`), 'power by block, the clock check, more clocks, clock gating and kept blocks are offered');
  await ev(`(() => { for (const [i, v] of [['cpGate', true], ['cpKeep', true]]) { const e = document.querySelector('#' + i); e.checked = v; e.dispatchEvent(new Event('change', { bubbles: true })); } const c = document.querySelector('#cpClocks'); c.value = 'nope 50'; c.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(300);
  ok(await ev(`Model.S.pilots.chip.clockGate === true && Model.S.pilots.chip.keepBlocks === true && Model.S.pilots.chip.clocks === 'nope 50'`), 'the build options are kept with the project');
  await ev(`document.querySelector('#cpCdc').scrollIntoView()`); await click('#cpCdc', 300); await until(`/flip-flops|not set up|could not/.test((document.querySelector('#cpCdcOut') || {}).innerText || '')`, 'the clock check', 60000); const cdcT = await text('#cpCdcOut');
  ok(/One clock \(clk\), \d+ flip-flops: nothing crosses/.test(cdcT) || /not set up/.test(cdcT), 'the clock check answers: ' + cdcT.slice(0, 110).replace(/\n/g, ' ')); await shot('export-cdc');
  await ev(`(() => { const c = document.querySelector('#cpClocks'); c.value = ''; c.dispatchEvent(new Event('change', { bubbles: true })); for (const i of ['cpGate', 'cpKeep']) { const e = document.querySelector('#' + i); e.checked = false; e.dispatchEvent(new Event('change', { bubbles: true })); } })()`); await sleep(200);
  // the tour: every stop that is on the page, then back where it started
  await click('#cpSideD [data-cptour]', 500); let stops = 0, titles = []; for (let k = 0; k < 40 && await ev(`!!document.querySelector('.tour')`); k++) { const t = await text('.tour-t'); titles.push(t); if (k === 9) await shot('tour'); stops++; await click('.tour-next', 100); await until(`!document.querySelector('.tour') || document.querySelector('.tour-t').textContent !== ${JSON.stringify(t)}`, 'the next stop', 5000); }
  ok(stops >= 18 && titles.some(t => /Floor plan/.test(t)) && titles.some(t => /Other tools/.test(t)) && new Set(titles).size === titles.length, 'the tour: ' + stops + ' stops: ' + titles.join(' | ')); ok(await ev(`!document.querySelector('#cpSideD').classList.contains('hidden')`), 'the tour ends where it started');
  await ev(`Welcome.tour()`); await sleep(500); const first = await text('.tour-t'); await click('.tour-next', 500); const second = await text('.tour-t'); await click('.tour-skip', 300); ok(/Start a project/.test(first) && second !== first && !(await ev(`!!document.querySelector('.tour')`)) && (await ev(`localStorage.getItem('cp.tourDone')`)) === '1', 'the tour of the app itself still runs: ' + first + ' | ' + second);
  await click('#cpSideD [data-cpmode="analog"]', 900); await until(`!!document.querySelector('[data-layfile="all"]')`, 'the finished block'); await click('[data-layfile="all"]', 200);
  z = unzip((await last('/amp-all-files/')).b); ok(['gds/amp.gds', 'lef/amp.lef', 'netlist/amp.cdl', 'netlist/amp.sp', 'verilog/amp.v'].every(n => z.includes('amp/' + n)), 'analog: all files in one zip: ' + z.length); await shot('export-analog');
  ok(await ev(`document.querySelectorAll('[data-vpath]').length === 4 && /<table>/.test(ChipAnalog.specHtml({ name: 'a', targets: { gain_db: { min: 1 } } }, null))`), 'the Spectre and Calibre paths are offered, and the specification page is made');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: true }); await sleep(300); ok(await ev(`document.documentElement.scrollWidth <= 392`), 'fits a phone');
  ok(!errors.length, 'no script errors ' + errors.slice(0, 2).join(' | '));
  // the same through the MCP server
  const mp = port + 1000, env = Object.assign({}, process.env, { CP_DATA_DIR: path.join(tmp, 'data'), CP_PASSWORD: '', CP_URL: url, CP_PROJECT: '' }), M = 'http://127.0.0.1:' + mp; kids.push(spawn('node', ['mcp/circuitpilot-mcp.mjs', '--http', String(mp)], { cwd: root, env, stdio: 'ignore' }));
  let pw = ''; try { pw = fs.readFileSync(path.join(root, 'access-password.txt'), 'utf8').trim(); } catch (e) { } const auth = pw ? { authorization: 'Bearer ' + pw } : {};
  for (let i = 0; i < 80; i++) { try { if ((await fetch(M + '/tools', { headers: auth })).ok) break; } catch (e) { } await sleep(250); }
  const call = async (name, input = {}) => { const r = await fetch(M + '/tools/' + name, { method: 'POST', headers: Object.assign({ 'content-type': 'application/json' }, auth), body: JSON.stringify(input) }), t = await r.text(); try { const j = JSON.parse(t); return j.result !== undefined ? j.result : j; } catch (e) { return t; } };
  const out = path.join(tmp, 'out'); await call('create_project', { name: 'MCP export' }); const s = (await import('node:module')).createRequire(import.meta.url)('../js/chippilot.js').SAMPLES, c = Object.values(s).find(x => x.name === 'counter');
  await call('chip_set_design', { files: c.files, top: 'counter', clock: 'clk', process: 'gf180mcuD', build: 'chip', replace_all: true });
  let r = await call('chip_export_cadence', { folder: out }); ok(fs.existsSync(path.join(out, 'chip_top-cadence', 'innovus.tcl')) && fs.existsSync(path.join(out, 'chip_top-cadence', 'pads', 'pads.io')), 'MCP: a full chip for Genus and Innovus: ' + JSON.stringify(r).slice(0, 160));
  r = await call('chip_export_cadence', { folder: out }); ok(/exists already/.test(JSON.stringify(r)), 'MCP: does not overwrite');
  r = await call('chip_export_cadence', { folder: out, tools: 'synopsys' }); ok(fs.existsSync(path.join(out, 'counter-synopsys', 'icc2.tcl')), 'MCP: Synopsys scripts: ' + JSON.stringify(r).slice(0, 120));
  r = await call('chip_export_tinytapeout', { folder: out, author: 'Test' }); ok(fs.existsSync(path.join(out, 'tt_um_counter', 'info.yaml')) && r.top_module === 'tt_um_counter', 'MCP: Tiny Tapeout: ' + JSON.stringify(r).slice(0, 120));
  r = await call('chip_voltage_drop', { id: J }); ok(/worst 29\.5 mV/.test(r.in_words || '') && r.nets[0].worst_at_um, 'MCP: voltage drop: ' + JSON.stringify(r).slice(0, 200));
  r = await call('chip_analog_spec', { folder: out }); ok(r.checks_run && Array.isArray(r.rows), 'MCP: specification table: ' + JSON.stringify(r).slice(0, 160));
  r = await call('chip_export_files', { folder: out, block: 'amp' }); const r2 = await call('chip_export_files', { folder: out, id: J }); ok(r.file && fs.existsSync(r.file) && r2.file && fs.existsSync(r2.file), 'MCP: all files of a block and of a build: ' + JSON.stringify(r).slice(0, 200));
} catch (e) { failed++; console.log('  FAIL ' + e.message); }
finally { try { ws.close(); } catch (e) { } for (const k of kids) { try { k.kill(); } catch (e) { } } await sleep(500); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { } }
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
