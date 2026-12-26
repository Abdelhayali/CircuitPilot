// PanelPilot, FlexPilot, SensorPilot, the IP manager and the new SimPilot analyses in a real browser, on a small design.
//   node tools/e2e_newpilots.mjs [--shots <folder>]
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
const put = (p, t) => { p = path.join(tmp, 'data', 'chip', p); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof t === 'string' ? t : JSON.stringify(t)); };
for (const x of ['gds', 'lef', 'cdl', 'sp', 'lib']) put(`blocks/amp/amp.${x}`, 'amp ' + x); put('blocks/amp/result.json', { ok: true, clean: true, name: 'amp', width: 80, height: 40, pins: ['inp', 'out'], digital: { out: 'output' }, process: 'ihp-sg13g2' });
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
    window.saved = []; const old = URL.createObjectURL; URL.createObjectURL = b => { const u = old.call(URL, b); window.lastBlob = b; return u; }; HTMLAnchorElement.prototype.click = function () { if (this.download) { const n = this.download, b = window.lastBlob; b.text().then(t => window.saved.push({ n, t })); } else HTMLElement.prototype.click.call(this); };` });
  await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 950, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  await until(`typeof Projects !== 'undefined' && Projects.online === true && typeof Pilots !== 'undefined' && ['panel', 'flex', 'sensor', 'ip', 'sim', 'signal', 'thermal'].every(id => Pilots.tools.some(t => t.id === id))`, 'the page with the new tools');
  await ev(`Projects.create('New tools test')`); await sleep(500);
  const tool = async (n, i) => { const r = await ev(`Engine.exec(${JSON.stringify(n)}, ${JSON.stringify(i)}, 'agent')`); return r; };
  await tool('add_components', { components: [{ ref: 'R1', type: 'resistor', value: '10k', footprint: '0603' }, { ref: 'R2', type: 'resistor', value: '100k', footprint: '0603' }, { ref: 'C1', type: 'capacitor', value: '1n', footprint: '0603' }, { ref: 'BT1', type: 'battery', value: '3V' }] });
  await tool('connect', { connections: [{ net: 'SIG_IN', pins: ['R1.1'] }, { net: 'OUT', pins: ['R1.2', 'C1.1', 'R2.1'] }, { net: 'GND', pins: ['C1.2', 'R2.2', 'BT1.2'] }, { net: 'VBAT', pins: ['BT1.1'] }] });
  const g = await tool('generate_pcb', { board_width: 40, board_height: 14 }); ok(await ev(`Model.S.board.w > 0 && Model.S.components.length === 4`), 'a small design with a board: ' + JSON.stringify(g).slice(0, 120));
  const text = sel => ev(`(document.querySelector(${JSON.stringify(sel)}) || {}).innerText || ''`), setv = async (sel, v) => { await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(250); };
  const last = async re => { await until(`window.saved.some(s => ${re}.test(s.n))`, 'the download ' + re); return ev(`window.saved.filter(s => ${re}.test(s.n)).pop()`); };
  // SignalPilot and ThermalPilot, on the routed board
  await tool('route_pcb', {}); await sleep(500);
  await ev(`Pilots.open('signal')`); await until(`!!document.querySelector('#sgSvg') && (document.querySelector('#sgSum') || {}).innerText.length > 10`, 'SignalPilot'); let sg = await text('#sgOut');
  const sgN = await ev(`document.querySelectorAll('#sgSvg *').length`); ok(/net.* checked on a 2-layer board/.test(await text('#sgSum')) && /has a ground copper area[\s\S]*Delay \(ps\)[\s\S]*OUT/.test(await ev(`document.querySelector('#sgSvg').closest('.pilot-main').innerText`)) && sgN > 5, 'SignalPilot: the board is drawn (' + sgN + ' shapes) and the tracks have an impedance: ' + (await text('#sgSum')).slice(0, 160).replace(/\n/g, ' | ')); await shot('signal');
  ok(/formula|estimate|field solver/i.test(await ev(`document.querySelector('.pilot-main, .pilot-side').parentNode.innerText`)), 'SignalPilot says that it estimates');
  await ev(`Pilots.open('thermal')`); await until(`!!document.querySelector('#tpMap') && !!document.querySelector('#tpParts')`, 'ThermalPilot');
  await ev(`(() => { const e = document.querySelector('#tpParts input'); e.value = '250'; e.dispatchEvent(new Event('change', { bubbles: true })); e.dispatchEvent(new Event('input', { bubbles: true })); })()`); await sleep(1500);
  const kpi = await text('#tpKpi'), hot = +((kpi.match(/(\d+(?:\.\d+)?)\s*°C/) || [])[1]); ok(hot > 26 && hot < 400, 'ThermalPilot: 250 mW in one part warms the board: ' + kpi.slice(0, 160).replace(/\n/g, ' | ')); await shot('thermal');
  await sleep(900); ok(await ev(`Object.keys((Model.S.pilots.thermal || {}).power || {}).length === 1`), 'the typed power is kept with the project');
  // hole spacing as JLCPCB publishes it (0.2 mm between vias, 0.45 mm with a pad hole), and the flex rules
  const holes = async (gap, pad) => ev(`(() => { const S = Model.S, keep = S.pcb.vias; S.pcb.vias = keep.concat([{ x: 3, y: 11, d: 0.45, drill: 0.3, net: 'GND' }, { x: 3.3 + ${gap}, y: 11, d: 0.45, drill: 0.3, net: 'GND' }]); const h = (S.pcb.holes || []); if (${pad}) S.pcb.holes = h.concat([{ x: 3, y: 11.3 + ${gap}, d: 0.3 }]); const v = Pcb.drc().violations.filter(q => q.type === 'hole' && Math.abs(q.x - 3) < 1 && Math.abs(q.y - 11) < 1); S.pcb.vias = keep; S.pcb.holes = h; return v.map(q => q.severity + ': ' + q.msg).join(' | '); })()`);
  ok((await holes(0.25, false)) === '' && /error: .*0\.150 mm apart \(minimum 0\.2 between vias\)/.test(await holes(0.15, false)), 'two vias 0.25 mm apart pass, 0.15 mm apart fail: ' + (await holes(0.15, false)).slice(0, 110));
  ok(await ev(`Pcb.holeGapMin(Pcb.rules(), true, true) === 0.2 && Pcb.holeGapMin(Pcb.rules(), true, false) === 0.45 && Pcb.holeGapMin({ minHoleToHole: 0.8 }, true, true) === 0.8`), 'via to via 0.2 mm, with a pad hole 0.45 mm; a profile without the via figure keeps its one rule');
  ok(await ev(`['jlcpcb_flex', 'jlcpcb_flex_tight', 'jlcpcb_flex_4layer', 'jlcpcb_flex_4layer_tight'].every(k => { const v = Pcb.RULE_PRESETS[k].values; return v.edgeClearance === 0.3 && v.minEdgeClearance === 0.3 && v.minViaHoleToHole === 0.2 && v.viaDiameter - v.viaDrill >= 0.2 - 1e-9 && v.minMaskBridge === 0.5 && v.padClearance === 0.15 && v.copperOz === 0.5; }) && Pcb.RULE_PRESETS.jlcpcb_flex_4layer_tight.values.viaDrill === 0.2 && Pcb.RULE_PRESETS.jlcpcb_flex_tight.values.viaDrill === 0.15 && Pcb.flexMinTrack(0.33) === 0.0762 && Pcb.flexMinTrack(0.5) === 0.0889 && Pcb.flexMinTrack(1) === 0.1016 && Pcb.flexCoverlay(0.33) === 'PI:12.5um/AD:15um' && Pcb.flexCoverlay(1) === 'PI:25um/AD:25um' && Pcb.RULE_PRESETS.jlcpcb_flex_4layer.values.layers === 4 && Pcb.RULE_PRESETS.jlcpcb_flex.values.minViaDrill === 0.1`), 'four JLCPCB flex rule sets with the flex minimums');
  // PanelPilot
  await ev(`Pilots.open('panel')`); await until(`!!document.querySelector('#ppSvg svg')`, 'PanelPilot'); let t = await text('#ppOut');
  ok(/boards per panel/.test(t) && /per board on panels/.test(t) && /Other panel sizes/i.test(t), 'PanelPilot: boards per panel, price and other sizes: ' + t.slice(0, 300).replace(/\n/g, ' | ')); await shot('panel');
  const n1 = await ev(`document.querySelectorAll('#ppSvg rect').length`); await setv('#ppMethod', 'vcut'); await setv('#ppRails', 'none'); ok((await ev(`document.querySelectorAll('#ppSvg line').length`)) > 0 && (await ev(`document.querySelectorAll('#ppSvg rect').length`)) !== n1, 'V-cut lines replace the tabs');
  await click('[data-act="txt"]', 200); ok(/Delivery format:\s+Panel by the fab/.test((await last('/panel\\.txt/')).t), 'the settings for the fab are saved as text');
  // a panel project of its own: a row of boards joined by tabs
  await setv('#ppMethod', 'tabs'); await setv('#ppRails', 'none'); await setv('#ppSize', '200x150'); ok(/Make a panel project: \d+ in a (row|column)/.test(await text('#ppOut')), 'a panel project is offered: ' + ((await text('#ppOut')).match(/Make a panel project[^\n]*/) || [''])[0]);
  const one = await ev(`[Model.S.components.length, Model.S.board.w, Model.S.name].join('|')`); await click('[data-act="make"]', 500); await until(`(/ panel$/.test(Model.S.name) && Model.S.components.length >= 8) || /could not/.test((document.querySelector('#ppMsg') || {}).textContent || '')`, 'the panel project', 30000); if (await ev(`!!document.querySelector('#ppMsg')`)) console.log('       ' + (await text('#ppMsg')).slice(0, 300));
  const pan = await ev(`[Model.S.components.length, Model.S.board.w, Model.S.name].join('|')`); ok(+pan.split('|')[0] >= 2 * +one.split('|')[0] && +pan.split('|')[0] % +one.split('|')[0] === 0 && /panel$/.test(pan.split('|')[2]) && (await ev(`Model.S.board.w * Model.S.board.h`)) > 2 * 40 * 14, 'a new project with every copy on it: ' + one + ' -> ' + pan);
  // FlexPilot
  await ev(`Pilots.open('flex')`); await until(`!!document.querySelector('#fxOn')`, 'FlexPilot'); ok(/not set as a flex board/.test(await text('#fxOut')), 'FlexPilot: a rigid board is named as such');
  await click('#fxOn', 500); ok(await ev(`Model.S.pcb.flex && Model.S.pcb.flex.on === true && !!document.querySelector('#fxTh')`), 'made a flex board');
  ok(/flex board but the rules are/.test(JSON.stringify(await tool('get_design_rules', {}))) && !!(await ev(`!!document.querySelector('#fxRules')`)), 'a flex board with rigid rules is told so, and FlexPilot offers the flex rules');
  await click('#fxRules', 600); const fr = await tool('get_design_rules', {}); ok(await ev(`/flex/.test(Pcb.rules().preset) && Pcb.rules().edgeClearance === 0.3 && !document.querySelector('#fxRules')`) && !/flex board but the rules/.test(JSON.stringify(fr)) && !/costs extra/.test(JSON.stringify(fr.warnings || [])), 'Use the JLCPCB flex rules: preset ' + (await ev(`Pcb.rules().preset`)));
  ok((await ev(`[...document.querySelector('#fxTh').options].map(o => o.textContent).join()`)).includes('0.19'), 'the thicknesses JLCPCB offers for this layer count');
  ok(await ev(`(() => { const a = Pcb.rules().minTraceWidth, q = Pcb.jlcPcbParam({}); Model.S.rules.copperOz = 0.33; const b = Pcb.rules().minTraceWidth, q2 = Pcb.jlcPcbParam({}); delete Model.S.rules.copperOz; return a === 0.0889 && b === 0.0762 && q.copperWeight === 0.5 && q2.copperWeight === 0.33 && q.flyingProbeTest === 2 && q.plateType === 7; })()`), 'on flex the smallest track and the quote follow the copper weight');
  ok(await ev(`(() => { const S = Model.S, keep = S.rules; S.rules = Object.assign({}, keep, { layers: 4 }); const c = n => (Pcb.drc().violations.filter(v => v.type === 'via-cost').length > 0); const vs = S.pcb.vias; S.pcb.vias = vs.concat([{ x: 8, y: 3, d: 0.35, drill: 0.15, net: 'GND' }]); const four = c(); S.rules = Object.assign({}, keep, { layers: 2 }); const two = c(); S.pcb.vias = vs; S.rules = keep; return four && !two; })()`), 'a 0.15 mm via hole costs extra on 4-layer flex and not on 2 layers');
  ok(await ev(`Array.isArray(Pcb.drc().notes) && !Pcb.drc().violations.some(v => v.type === 'mask-bridge')`), 'on flex a narrow coverlay strip is a note, not a warning');
  await click('#fxAdd', 400); ok((await ev(`document.querySelectorAll('#fxBends tr[data-i]').length`)) === 1 && /radius .* is enough/.test(await text('#fxOut')) && (await ev(`document.querySelectorAll('#fxOut svg').length`)) === 2, 'a bend with its checks, the top view and the folded side view');
  ok(await ev(`(() => { const c = document.querySelector('#fx3d'); if (!c) return false; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n > 2000; })()`), 'the folded shape is drawn in 3D');
  await setv('#fxBends [data-k="radius"]', '0.2'); ok(/too tight/.test(await text('#fxOut')), 'a radius that is too tight is flagged'); await shot('flex'); await sleep(700); ok(await ev(`Model.S.pilots.flex.bends.length === 1`), 'the bends are kept with the design');
  // SensorPilot
  await ev(`Pilots.open('sensor')`); await until(`!!document.querySelector('#spOut .kpi')`, 'SensorPilot'); t = await text('#spOut'); ok(/264×/.test(t) && /OPA333/.test(t) && /High-pass/.test(t) && /Parts/i.test(t), 'SensorPilot: an ECG front end'); await shot('sensor');
  await setv('#spKind', 'photo'); ok(/V\/A/.test(await text('#spOut')) && /Capacitance of the diode/.test(await text('#spFields')), 'a photodiode gets a transimpedance stage and its own fields');
  await setv('#spKind', 'volt'); const before = await ev(`Model.S.components.length`); await click('[data-act="add"]', 300); await until(`document.querySelector('#pilotView').classList.contains('hidden')`, 'the parts on the schematic');
  ok((await ev(`Model.S.components.length`)) === before + 6 && (await ev(`!!Model.S.nets.ADC_IN && !!Model.S.nets.SENSE_P && Model.S.components.filter(c => c.type === 'opamp').length === 1 && new Set(Model.S.components.map(c => c.ref)).size === Model.S.components.length`)), 'Add it to the schematic: six parts, wired, with their own names');
  await ev(`Pilots.open('sensor')`); await until(`!!document.querySelector('#spOut .kpi')`, 'SensorPilot again');
  await setv('#spKind', 'ecg'); await click('[data-act="chip"]', 300); ok(await ev(`Model.S.pilots.chip.analog.targets.gain_db.min > 40 && Model.S.pilots.chip.analog.targets.noise_uv.max === 4`), 'its numbers become targets in ChipPilot');
  await click('[data-act="ask"]', 400); ok(/Add an analog front end for ECG/.test(await ev(`document.querySelector('#prompt').value`)) && (await ev(`document.querySelector('#pilotView').classList.contains('hidden')`)), 'the request goes to the copilot box'); await ev(`document.querySelector('#prompt').value = ''`);
  // SimPilot: the new analyses and the cursor
  await ev(`Pilots.open('sim')`); await until(`!!document.querySelector('#smTabs')`, 'SimPilot'); ok((await ev(`document.querySelectorAll('#smTabs button').length`)) === 7, 'SimPilot has seven tabs');
  await click('#smTabs [data-tab="dc"]', 500); ok(await ev(`!!document.querySelector('#smD')`) && /per volt/.test(await text('#smOut')), 'DC sweep: a curve and the slope'); await shot('sim-dc');
  await click('#smTabs [data-tab="step"]', 600); ok(await ev(`!!document.querySelector('#smS') && document.querySelectorAll('#smOut table tr').length === 4`), 'Step a part: three values side by side: ' + (await text('#smOut')).slice(0, 60).replace(/\n/g, ' '));
  await click('#smTabs [data-tab="noise"]', 700); t = await text('#smOut'); ok(await ev(`!!document.querySelector('#smN')`) && /makes the most noise/.test(t) && /Where the noise comes from/i.test(t), 'Noise: totals, a curve and the parts that make it'); await shot('sim-noise');
  await ev(`(() => { const c = document.querySelector('#smN'), r = c.getBoundingClientRect(); c.dispatchEvent(new PointerEvent('pointermove', { clientX: r.left + r.width / 2, clientY: r.top + 40, bubbles: true })); })()`); await sleep(200);
  ok(/Hz: /.test(await text('#smN + .pl-read')), 'the cursor reads the curves: ' + (await text('#smN + .pl-read')).slice(0, 80));
  await ev(`(() => { const c = document.querySelector('#smN'), r = c.getBoundingClientRect(); c.dispatchEvent(new MouseEvent('click', { clientX: r.left + r.width / 3, clientY: r.top + 40, bubbles: true })); c.dispatchEvent(new PointerEvent('pointermove', { clientX: r.left + r.width * 0.7, clientY: r.top + 40, bubbles: true })); })()`); await sleep(200);
  ok(/from the mark at/.test(await text('#smN + .pl-read')), 'a mark gives the difference between two points');
  // IP manager
  await ev(`Pilots.open('ip')`); await until(`!!document.querySelector('[data-save-block="amp"]')`, 'the IP manager with the block of this PC'); ok(/library is empty/.test(await text('#ipList')), 'IP manager: an empty library and a block to save');
  await click('[data-save-block="amp"]', 300); await until(`!!document.querySelector('[data-ip="amp"]')`, 'the saved block'); t = await text('[data-ip="amp"]'); ok(/analog · IHP 130 nm · 80 × 40 µm/.test(t) && /✓ clean/.test(t) && /2 pins: inp, out/.test(t), 'the block is in the library with its facts'); await shot('ip');
  await setv('[data-ip="amp"] [data-notes]', 'for the ECG chip'); await sleep(300); await click('[data-ip="amp"] [data-act="use"]', 600);
  ok(await ev(`Model.S.pilots.chip.blocks.some(b => b.name === 'amp' && b.ip === 'v1' && b.lib) && /module amp \\(inout wire inp, output wire out\\)/.test(Model.S.pilots.chip.files['amp_block.v'])`), 'Use in this chip puts the block and its empty module into the chip: ' + (await text('[data-ip="amp"] [data-msg]')).slice(0, 70));
  await ev(`document.querySelector('#ipFind').value = 'ecg'; document.querySelector('#ipFind').dispatchEvent(new Event('input', { bubbles: true }))`); await sleep(300); await ev(`Pilots.open('ip')`); await until(`!!document.querySelector('[data-ip="amp"]')`, 'the library again'); ok((await ev(`document.querySelector('[data-ip="amp"] [data-notes]').value`)) === 'for the ECG chip', 'notes are kept');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: true }); await sleep(300); for (const id of ['panel', 'flex', 'sensor', 'ip', 'signal', 'thermal']) { await ev(`Pilots.open('${id}')`); await sleep(400); ok(await ev(`document.documentElement.scrollWidth <= 392`), id + ' fits a phone'); }
  ok(!errors.length, 'no script errors ' + errors.slice(0, 2).join(' | '));
  // the same through the MCP server
  const mp = port + 1000, env = Object.assign({}, process.env, { CP_DATA_DIR: path.join(tmp, 'data'), CP_PASSWORD: '', CP_URL: url, CP_PROJECT: '' }), M = 'http://127.0.0.1:' + mp; kids.push(spawn('node', ['mcp/circuitpilot-mcp.mjs', '--http', String(mp)], { cwd: root, env, stdio: 'ignore' }));
  let pw = ''; try { pw = fs.readFileSync(path.join(root, 'access-password.txt'), 'utf8').trim(); } catch (e) { } const auth = pw ? { authorization: 'Bearer ' + pw } : {};
  for (let i = 0; i < 80; i++) { try { if ((await fetch(M + '/tools', { headers: auth })).ok) break; } catch (e) { } await sleep(250); }
  const call = async (name, input = {}) => { const r = await fetch(M + '/tools/' + name, { method: 'POST', headers: Object.assign({ 'content-type': 'application/json' }, auth), body: JSON.stringify(input) }), x = await r.text(); try { const j = JSON.parse(x); return j.result !== undefined ? j.result : j; } catch (e) { return x; } };
  let r = await call('sensor_front_end', { sensor: 'ecg', bits: 16 }); ok(Math.round(r.gain) === 264 && r.amplifier === 'OPA333' && r.parts.length > 5 && r.chip_targets.noise_uv.max === 4, 'MCP: sensor_front_end: ' + JSON.stringify(r).slice(0, 120));
  r = await call('sensor_front_end', { sensor: 'nope' }); ok(/one of ecg/.test(JSON.stringify(r)), 'MCP: an unknown sensor is refused');
  await call('create_project', { name: 'MCP new tools' }); await call('add_components', { components: [{ ref: 'R1', type: 'resistor', value: '10k', footprint: '0603' }, { ref: 'R2', type: 'resistor', value: '10k', footprint: '0603' }] }); await call('connect', { connections: [{ net: 'A', pins: ['R1.1'] }, { net: 'B', pins: ['R1.2', 'R2.1'] }, { net: 'GND', pins: ['R2.2'] }] });
  let g2 = await call('generate_pcb', { board_width: 30, board_height: 20 }); for (let k = 0; k < 60 && g2.job_id && !g2.done && (g2.status || g2.state || 'running') === 'running'; k++) { await sleep(1000); g2 = await call('job_status', { job_id: g2.job_id }); }
  r = await call('panel_plan', { max_w: 100, max_h: 100, method: 'vcut', rails: 'none', qty: 100, compare: true }); ok(r.boards_per_panel === 15 && r.panel_mm.join() === '90,100' && /Columns:\s+3/.test(r.order_settings) && r.other_sizes.length >= 5 && r.cost.panels === 7, 'MCP: panel_plan: ' + JSON.stringify(r).slice(0, 140));
  await call('set_flex', { flex: true }); r = await call('flex_check', { bends: [{ name: 'B1', axis: 'x', pos: 15, radius: 0.3, angle: 90 }], save: true }); ok(r.flex === true && r.min_radius_mm.bent_once > 0.5 && r.findings.some(f => f.level === 'bad' && /too tight/.test(f.text)), 'MCP: flex_check: ' + JSON.stringify(r).slice(0, 160));
  r = await call('flex_check', {}); ok(r.findings.some(f => /B1/.test(f.text)), 'MCP: the saved bends are checked again');
  await call('route_pcb', {}); r = await call('signal_check', {}); ok(/checked on a 2-layer board/.test(r.summary || '') && Array.isArray(r.findings) && Array.isArray(r.nets), 'MCP: signal_check: ' + JSON.stringify(r).slice(0, 160));
  r = await call('thermal_map', {}); ok(/No part has a power/.test(r.error || ''), 'MCP: thermal_map without powers asks for them');
  r = await call('thermal_map', { powers: { R1: 200 }, ambient: 30 }); ok(r.total_power_mw === 200 && r.ambient_c === 30 && r.parts.some(q => q.ref === 'R1') && r.board.hottest_c > 31 && r.board.hottest_c >= r.board.average_c && Array.isArray(r.findings), 'MCP: thermal_map: ' + JSON.stringify(r).slice(0, 260));
  r = await call('chip_ip', { action: 'list' }); ok(r.blocks.length === 1 && r.blocks[0].name === 'amp' && r.blocks[0].notes === 'for the ECG chip', 'MCP: chip_ip list: ' + JSON.stringify(r).slice(0, 140));
  r = await call('chip_ip', { action: 'use', name: 'amp', version: 'v1' }); const st = await call('chip_get_design'); ok(/amp v1/.test(r.used || '') && JSON.stringify(st).includes('amp_block.v'), 'MCP: chip_ip use puts the block into the chip: ' + JSON.stringify(r).slice(0, 120));
  r = await call('chip_ip', { action: 'note', name: 'amp', version: 'v1', notes: 'checked', tags: ['x'] }); ok(r.notes === 'checked' && r.tags.join() === 'x', 'MCP: chip_ip note');
} catch (e) { failed++; console.log('  FAIL ' + e.message); }
finally { try { ws.close(); } catch (e) { } for (const k of kids) { try { k.kill(); } catch (e) { } } await sleep(500); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { } }
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
