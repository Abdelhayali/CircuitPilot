// The chip library and the way from a chip to a board and a datasheet, through the MCP server (no chip tools needed).
//   node tools/e2e_chip_board_mcp.mjs [folder for the datasheet]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-chipmcp-')), sleep = ms => new Promise(r => setTimeout(r, ms)), kids = [];
let failed = 0, passed = 0;
const ok = (c, what) => { if (c) { passed++; console.log('  ok   ' + what); } else { failed++; console.log('  FAIL ' + what); } };
const port = 6700 + Math.floor(Math.random() * 200), mport = port + 1000, env = Object.assign({}, process.env, { CP_DATA_DIR: tmp, CP_PASSWORD: '', CP_URL: 'http://127.0.0.1:' + port, CP_PROJECT: '', CP_APP_EXE: '' });
kids.push(spawn('python', ['server.py', String(port)], { cwd: root, env, stdio: 'ignore' }));
for (let i = 0; i < 80; i++) { try { if ((await fetch(env.CP_URL + '/api/projects')).ok) break; } catch (e) { } await sleep(250); }
kids.push(spawn('node', ['mcp/circuitpilot-mcp.mjs', '--http', String(mport)], { cwd: root, env, stdio: 'ignore' }));
const M = 'http://127.0.0.1:' + mport;
// the MCP server's HTTP mode asks for the app password when access-password.txt exists next to server.py
let pw = ''; try { pw = fs.readFileSync(path.join(root, 'access-password.txt'), 'utf8').trim(); } catch (e) { }
const auth = pw ? { authorization: 'Bearer ' + pw } : {};
for (let i = 0; i < 80; i++) { try { if ((await fetch(M + '/tools', { headers: auth })).ok) break; } catch (e) { } await sleep(250); }
const call = async (name, input = {}) => { const r = await fetch(M + '/tools/' + name, { method: 'POST', headers: Object.assign({ 'content-type': 'application/json' }, auth), body: JSON.stringify(input) }); const j = await r.json().catch(() => ({})); return j && j.result !== undefined ? j.result : j; };
try {
  const { createRequire } = await import('node:module'), C = createRequire(import.meta.url)('../js/chippilot.js'), s = C.SAMPLES.ecg_uart;
  const st = await call('chip_status'), lib = await call('chip_library'); ok(lib.analog['Op-amps'].length >= 6 && lib.digital.Processors.length >= 2, 'chip_library lists analog and digital blocks');
  ok(/module uart/.test((await call('chip_library', { id: 'uart' })).files['uart.v']) && /subckt sar6/.test((await call('chip_library', { id: 'sar6' })).netlist), 'one block in full');
  await call('create_project', { name: 'Chip on a board' });
  const a = await call('chip_add_block', { id: 'uart', as_design: true }), b = await call('chip_add_block', { id: 'fifo' });
  ok(a.design && a.design.top === 'uart' && a.design.testbench && b.ports.length > 5, 'chip_add_block: a block as the design, one more added');
  ok((await call('chip_analog_set', { template: 'comp_strongarm' })).saved === 'comp_strongarm.sp', 'an analog template by its id');
  await call('chip_set_design', { files: s.files, top: s.name, clock: 'clk', period_ns: 1000, process: 'ihp-sg13g2', build: 'chip', replace_all: true });
  const tbd = await call('chip_test_board', { check_only: true, pin_voltage: 1.8 }); ok(tbd.package === 'QFN-20-EP' && tbd.level_shifters >= 1 && tbd.jumpers.length === 2 && typeof tbd.pico_pins === 'object' && tbd.header.includes('GND') && tbd.notes.some(n => /1\.8 V/.test(n)), 'chip_test_board shows the plan: ' + JSON.stringify(tbd).slice(0, 200));
  ok(/cannot hold this chip/.test(JSON.stringify(await call('chip_test_board', { check_only: true, package_pins: 16 }))), 'a package that is too small is refused');
  const cc = await call('chip_clock_check'); ok(!st.ready ? /not set up/.test(JSON.stringify(cc)) : /One clock|flip-flops/.test(cc.in_words || ''), 'chip_clock_check: ' + JSON.stringify(cc).slice(0, 160));
  ok(/No build yet|unknown build|no gate netlist|testbench/i.test(JSON.stringify(await call('chip_power'))), 'chip_power without a build says so'); ok(/make the layout of this block first/.test(JSON.stringify(await call('chip_analog_timing', { block: 'nope' }))), 'chip_analog_timing without a layout says so');
  const look = await call('chip_to_board', { check_only: true }); ok(look.package === 'QFN-20-EP' && look.pins.length === 21, 'chip_to_board shows the package first: ' + look.package);
  const r = await call('chip_to_board'); ok(r.ref === 'U1' && Object.keys(r.parts).length === 14, 'the chip is in the schematic: ' + JSON.stringify(r).slice(0, 300));
  const erc = await call('run_erc'); ok(!JSON.stringify(erc).includes('"error"'), 'ERC: ' + JSON.stringify(erc).slice(0, 200));
  let g = await call('generate_pcb', { board_width: 32, board_height: 28 }); for (let k = 0; k < 60 && g.job_id && !g.done && (g.status || g.state || 'running') === 'running'; k++) g = await call('job_status', { job_id: g.job_id, wait_seconds: 20 });
  console.log('       PCB', JSON.stringify(g).slice(0, 700));
  let d = await call('run_drc'); ok(d.errors === 0 && d.warnings === 0, 'the board is routed, DRC: ' + JSON.stringify(d).slice(0, 700));
  const F = o => call('chip_finish', Object.assign({ folder: tmp }, o)), bd = await F({ what: 'bonding' }); ok(/estimate/i.test(JSON.stringify(bd)) && fs.readdirSync(tmp).some(f => /bond/i.test(f)), 'chip_finish, bonding: ' + JSON.stringify(bd).slice(0, 260));
  const tp = await F({ what: 'tapeout' }); ok(/not ready|"ready":false/i.test(JSON.stringify(tp)), 'chip_finish, tape-out: ' + JSON.stringify(tp).slice(0, 260));
  const pl = await F({ what: 'test', board: 'esp32', measured: { v_core: ['1.21', '1.19'] } }); ok(fs.readdirSync(tmp).some(f => /\.ino$/.test(f)), 'chip_finish, test plan: ' + JSON.stringify(pl).slice(0, 260));
  const file = path.join(process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : tmp, 'ecg-uart-datasheet.html'), ds = await call('chip_datasheet', { file, title: 'ECG-UART' });
  ok(/Measured on silicon/.test(fs.readFileSync(ds.file, 'utf8')), 'the measured values are in the datasheet');
  ok(fs.existsSync(ds.file) && /Pin description/.test(fs.readFileSync(ds.file, 'utf8')), 'chip_datasheet writes the page: ' + ds.note);
  ok((!st.ready || ds.schematics.logic === 'drawn') && ds.schematics.analog_without_netlist.length < 2, 'schematics: ' + JSON.stringify(ds.schematics));
} catch (e) { failed++; console.log('  FAIL ' + e.stack); }
finally { for (const k of kids) try { k.kill(); } catch (e) { } }
await sleep(500); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { }
console.log(`${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0);
