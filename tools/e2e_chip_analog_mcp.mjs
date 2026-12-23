// ChipPilot's analog mode through the MCP server: an AI client reads the netlist, simulates it with ngspice and the
// IHP models and sizes it with the chip_analog_* tools. Needs the analog tools set up (the simulations are skipped otherwise).
//   node tools/e2e_chip_analog_mcp.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-anamcp-')), sleep = ms => new Promise(r => setTimeout(r, ms)), kids = [];
let failed = 0, passed = 0;
const ok = (c, what) => { if (c) { passed++; console.log('  ok   ' + what); } else { failed++; console.log('  FAIL ' + what); } };
const port = 6600 + Math.floor(Math.random() * 200), mport = port + 1000, env = Object.assign({}, process.env, { CP_DATA_DIR: tmp, CP_PASSWORD: '', CP_URL: 'http://127.0.0.1:' + port, CP_PROJECT: '', CP_APP_EXE: '' });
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
  const list = await (await fetch(M + '/tools', { headers: auth })).json(), names = (list.tools || list).map(t => t.name);
  ok(['chip_analog_setup', 'chip_analog_get', 'chip_analog_set', 'chip_analog_sim'].every(n => names.includes(n)), 'the MCP server lists the analog tools');
  const st = await call('chip_status');
  ok(typeof st.analog === 'boolean', 'chip_status says whether the analog tools are there: ' + st.analog);
  await call('create_project', { name: 'MCP analog test' });
  let d = await call('chip_analog_get');
  ok(d.amplifier === 'ecg_amp' && d.params.w_in === '600u' && /subckt ecg_amp/.test(d.netlist) && d.targets.noise_uv.max === 1.5 && d.findings.length === 0 && d.last_result === null, 'a new project starts with the ECG amplifier draft: ' + JSON.stringify(d.pins));
  let e = await call('chip_analog_set', { params: { nothere: '1u' } });
  ok(/No such \.param/.test(e.error || JSON.stringify(e)), 'an unknown size is refused: ' + (e.error || '').slice(0, 70));
  e = await call('chip_analog_set', { conditions: { temp: 37, corner: 'tt' }, targets: { noise_uv: { max: 1.4 }, power_uw: { max: 20 } }, params: { w_cc: '38u' } });
  ok(e.conditions.temp === 37 && e.targets.noise_uv.max === 1.4 && e.targets.power_uw.max === 20 && e.params.w_cc === '38u', 'conditions, targets and a size are kept');
  e = await call('chip_analog_set', { netlist: '.subckt amp inp inn out vdd vss clk\n.ends\n', name: 'amp.sp' });
  ok(e.amplifier === 'amp' && e.findings.some(f => /'clk'/.test(f)), 'a netlist with an unknown pin comes back with the finding');
  e = await call('chip_analog_sim');
  ok(/'clk'/.test(e.error || ''), 'and is not simulated');
  await call('chip_analog_set', { netlist: (await import('node:module')).createRequire(import.meta.url)('../js/chipanalog.js').ECG_DRAFT, name: 'ecg_amp.sp', conditions: { temp: 27 }, targets: { noise_uv: { max: 1.5 }, power_uw: null } });
  if (st.ready && st.analog) {
    let r = await call('chip_analog_sim');
    const row = (r, k) => (r.results || []).find(x => x.measure === k) || {};
    ok(r.all_pass === false && row(r, 'noise_uv').pass === false && row(r, 'gain_db').pass === true && row(r, 'idd_ua').value < 10, 'the draft: gain ' + row(r, 'gain_db').value + ' dB, noise ' + row(r, 'noise_uv').value + ' µVrms (fails), ' + row(r, 'idd_ua').value + ' µA' + (r.error ? ' ' + r.error : ''));
    r = await call('chip_analog_sim', { params: { w_in: '2400u', l_in: '3u', w_ld: '20u', l_ld: '100u', l_o: '100u' }, tests: ['op', 'ac', 'noise'], curves: true });
    ok(row(r, 'noise_uv').pass === true && row(r, 'noise_uv').target === 'at most 1.5' && r.params.w_in === '2400u' && r.curves.ac.points.length > 20 && r.curves.noise.points.length > 10 && !row(r, 'cmrr_db').value, 'sized through the tool, three tests only: noise ' + row(r, 'noise_uv').value + ' µVrms');
    r = await call('chip_analog_sim');
    ok(r.all_pass === true && row(r, 'cmrr_db').pass === true && row(r, 'psrr_db').pass === true && row(r, 'ecg_gain_db').pass === true, 'all six tests pass: ' + r.results.filter(x => x.pass != null).map(x => `${x.measure} ${x.value}`).join(', '));
    d = await call('chip_analog_get');
    ok(d.params.l_ld === '100u' && d.last_result && d.last_result.all_pass === true && d.last_result.rows.length >= 10, 'the sizes and the last result stay with the project');
    // another kind of circuit: a template with its own tests, then its layout into the digital design
    e = await call('chip_analog_set', { template: 'comp' });
    ok(e.amplifier === 'comp' && e.tests.length === 0 && /=== TEST: delay ===/.test(e.own_tests) && e.targets.hyst_mv.max === 30 && e.findings.length === 0, 'the comparator template brings its own tests and targets');
    r = await call('chip_analog_sim');
    ok(r.all_pass === true && row(r, 'hyst_mv').pass === true && row(r, 'delay_ns').value < 50, 'the comparator passes: hysteresis ' + row(r, 'hyst_mv').value + ' mV, delay ' + row(r, 'delay_ns').value + ' ns' + (r.error ? ' ' + r.error : ''));
    const l = await call('chip_analog_layout', { use_in_chip: true });
    ok(l.clean === true && l.lvs === 'matches' && l.drc.violations === 0 && l.size_um[0] > 20 && /comp\.gds$/.test(l.files.gds) && fs.existsSync(l.files.gds) && fs.existsSync(l.files.lef), 'its layout is clean (DRC 0, LVS matches), ' + l.size_um.join(' x ') + ' um in ' + l.seconds + ' s' + (l.error ? ' ' + l.error : ''));
    r = await call('chip_analog_sim', { with_wiring: true }); ok(r.results && r.results.length > 2 && !r.error, 'simulated with the wiring of the layout: hysteresis ' + row(r, 'hyst_mv').value + ' mV');
    r = await call('chip_analog_spread', { kind: 'corners' }); for (let k = 0; k < 40 && /running/.test(JSON.stringify(r).slice(0, 300)); k++) r = await call('chip_analog_spread', { kind: 'corners', wait: true }); ok(/21/.test(JSON.stringify(r)), 'corners over MCP: ' + JSON.stringify(r).slice(0, 300));
    const dd = await call('chip_get_design');
    ok(/\(\* blackbox \*\)\nmodule comp \(inout wire inp, inout wire inn, output wire out/.test((dd.files || {})['comp_block.v'] || ''), 'and the block is in the digital design as a module');
  } else console.log('  (the analog tools are not set up: simulations skipped)');
} catch (e) { failed++; console.log('  FAIL ' + e.message); }
finally { for (const k of kids) { try { k.kill(); } catch (e) { } } await sleep(500); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { } }
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
