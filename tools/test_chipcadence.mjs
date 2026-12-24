// The export to Cadence Genus and Innovus: runs both scripts in a real Tcl shell against tools/cadence_imitation.tcl.
// It proves that the Tcl is well formed, uses the commands and options listed there, in order, and names cells and layers that exist.
//   node tools/test_chipcadence.mjs [--pdk]      --pdk: with the real files of the open processes (Docker, volume circuitpilot-pdk)
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const R = createRequire(import.meta.url), C = R('../js/chippilot.js'), K = R('../js/chipcadence.js'), real = process.argv.includes('--pdk'), here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
let passed = 0, failed = 0; const ok = (c, w) => { if (c) passed++; else { failed++; console.log('  FAIL ' + w); } };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-cad-')), sim = fs.readFileSync(path.join(here, 'cadence_imitation.tcl'), 'utf8'), tcl = spawnSync('tclsh', [], { input: 'puts [info tclversion]' });
if (!real && tcl.error) { console.log('No Tcl shell (tclsh) found: test skipped'); process.exit(0); }
const put = (d, files) => { for (const f of files) { const p = path.join(d, f.name); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, f.bytes || f.text); } };
const words = v => String(v || '').split(/\s+/).filter(Boolean);
// small stand-ins for the files of a process, with every name the kit uses
function fake(root, k) {
  const at = p => p.replace('$PDK_ROOT', root), lib = [k.libSlow, k.libFast, k.gds, k.map, k.qrcMax, k.qrcMin, ...(k.io ? [k.io.libSlow, k.io.libFast, k.io.gds] : [])].flatMap(words), w = (p, t) => { p = at(p); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t); };
  for (const p of lib) w(p, /\.lib$/.test(p) ? 'library (lib_' + path.basename(p, '.lib') + ') {\n}\n' : 'x'); const macros = [k.tap, k.endcap, k.fill, k.tie, k.diode, ...(k.io ? [k.io.corner, k.io.fill] : [])].flatMap(words), [t, ...rest] = [...words(k.lefs), ...(k.io ? words(k.io.lefs) : [])];
  w(t, [k.bottom, k.top, k.vLayer, k.hLayer].map(l => `LAYER ${l}\nEND ${l}\n`).join('') + `SITE ${k.site}\nEND ${k.site}\n`);
  const pads = k.io ? C.makeChip(mod, { pdk: k.id, clock: 'clk' }).verilog.match(/\w+(?= pad_\w+ \()/g).concat(C.makeChip(ana, { pdk: k.id, clock: 'clk' }).verilog.match(/\w+(?= pad_\w+ \()/g)) : [];
  rest.forEach((p, i) => w(p, i ? '' : [...macros, ...pads].map(m => `MACRO ${m}\nEND ${m}\n`).join('')));
}
function run(d, root, tools = ['genus', 'innovus']) {
  fs.writeFileSync(path.join(d, 'sim.tcl'), sim); const out = [];
  for (const t of tools) {
    const cmd = `mkdir -p logs; tclsh sim.tcl ${t} ${t}.tcl ${t}.rec`, r = real ? spawnSync('docker', ['run', '--rm', '-e', 'PDK_ROOT=/pdk', '-v', 'circuitpilot-pdk:/pdk:ro', '-v', d.replace(/\\/g, '/') + ':/w', '-w', '/w', 'circuitpilot-chip-analog:1', 'sh', '-c', cmd], { encoding: 'utf8' })
      : spawnSync('tclsh', ['sim.tcl', t, t + '.tcl', t + '.rec'], { cwd: d, encoding: 'utf8', env: { ...process.env, PDK_ROOT: root } });
    out.push({ code: r.status, text: (r.stdout || '') + (r.stderr || ''), rec: fs.existsSync(path.join(d, t + '.rec')) ? fs.readFileSync(path.join(d, t + '.rec'), 'utf8') : '' });
    if (t === 'genus') for (const f of ['out/chip_top_netlist.v', 'out/counter_netlist.v', 'out/mix_netlist.v']) if (fs.existsSync(path.join(d, f)) && !fs.statSync(path.join(d, f)).size) ok(false, 'empty netlist');
  }
  return out;
}
const s = C.SAMPLES.counter || Object.values(C.SAMPLES)[0], base = { files: s.files, top: s.name, clock: 'clk', period: 20, util: 40 }, mod = C.modules(C.designOnly(s.files)).find(m => m.name === s.name);
const mixed = { 'mix.v': '(* blackbox *) module ota (inout vdd, inout vss, inout out); endmodule\nmodule mix (input clk, input rst_n, output reg q, inout a_vdd, inout a_vss, inout a_out); ota u_ota (.vdd(a_vdd), .vss(a_vss), .out(a_out)); always @(posedge clk or negedge rst_n) if (!rst_n) q <= 0; else q <= ~q; endmodule' };
const ana = C.modules(mixed).find(m => m.name === 'mix'), blk = [{ name: 'ota', gds: '/blocks/ota/ota.gds', lef: '/blocks/ota/ota.lef', inst: 'u_ota', x: 500, y: 510, rot: 'FN' }], get = async (n, k) => Buffer.from(k === 'lef' ? 'MACRO ota\nEND ota\n' : 'gds');
let n = 0;
for (const pdk of Object.keys(K.KITS)) for (const kind of ['core', 'chip', 'mixed']) {
  const root = path.join(tmp, 'pdk').replace(/\\/g, '/'), d = path.join(tmp, String(n++)), cfg = kind === 'mixed' ? { files: mixed, top: 'mix', clock: 'clk', period: 50, kind: 'chip', pdk, blocks: blk } : { ...base, pdk, kind };
  if (!real) fake(root, { ...K.KITS[pdk], id: pdk });
  const r = await K.design(cfg, C, { get }); put(d, r.files); const [g, i] = run(d, root), w = `${pdk} ${kind}: `;
  ok(g.code === 0 && /synthesis is done/.test(g.text), w + 'Genus script: ' + g.text.slice(-400)); ok(i.code === 0 && /the layout is out/.test(i.text), w + 'Innovus script: ' + i.text.slice(-400));
  ok(/^streamOut/m.test(i.rec) && /^verify_drc/m.test(i.rec) && /^verifyConnectivity/m.test(i.rec), w + 'checks and GDS');
  ok(!/undefined|NaN|\[object/.test(r.files.filter(f => f.text).map(f => f.text).join('')), w + 'no empty values');
  if (kind === 'mixed') { ok(/placeInstance i_core\/u_ota/.test(i.rec) && / MY -fixed/.test(i.rec), w + 'the block is placed'); ok(r.files.some(f => f.name === 'blocks/ota.gds') && !r.missing.length, w + 'the block is in the folder'); ok(/set_dont_touch i_core\/u_ota/.test(g.rec), w + 'and kept'); }
  if (kind !== 'core') ok(/set_dont_touch pad_\*/.test(g.rec), w + 'the supply pads are kept');
}
// the same design for Synopsys Design Compiler and IC Compiler II
for (const pdk of Object.keys(K.KITS)) for (const kind of ['core', 'mixed']) {
  const root = path.join(tmp, 'pdk').replace(/\\/g, '/'), d = path.join(tmp, String(n++)), cfg = kind === 'mixed' ? { files: mixed, top: 'mix', clock: 'clk', period: 50, kind: 'chip', pdk, blocks: blk } : { ...base, pdk, kind };
  const r = await K.design(cfg, C, { get, flow: 'synopsys' }); put(d, r.files); const [g, i] = run(d, root, ['dc', 'icc2']), w = `Synopsys ${pdk} ${kind}: `;
  ok(g.code === 0 && /synthesis is done/.test(g.text), w + 'Design Compiler script: ' + g.text.slice(-400)); ok(i.code === 0 && /the layout is out/.test(i.text), w + 'IC Compiler II script: ' + i.text.slice(-400));
  ok(/^write_gds/m.test(i.rec) && /^compile_pg/m.test(i.rec) && /^check_lvs/m.test(i.rec) && /^write_lib/m.test(g.rec), w + 'libraries, supply, checks and GDS');
  ok(r.top === (kind === 'mixed' ? 'mix' : 'counter') && !r.files.some(f => /pads\//.test(f.name)) && (kind !== 'mixed' || r.notes.some(x => /without pads/.test(x))), w + 'the core block, and it says so');
  ok(!/undefined|NaN|\[object/.test(r.files.filter(f => f.text).map(f => f.text).join('')), w + 'no empty values');
  if (kind === 'mixed') ok(/set_cell_location .*u_ota/.test(i.rec) && /set_dont_touch u_ota/.test(g.rec), w + 'the block is placed and kept');
}
// an own kit
const kit = { libSlow: '/k/ss.lib', libFast: '/k/ff.lib', lefs: '/k/tech.lef /k/cells.lef', gds: '/k/cells.gds', map: '/k/gds.map', qrcMax: '/k/max.tch', qrcMin: '/k/min.tch', node: '65', site: 'core', pwrPins: 'VDD', gndPins: 'VSS', fill: 'F8 F1', tie: 'TH TL', bottom: 'M2', top: 'M7', vLayer: 'M6', hLayer: 'M7', pgWidth: '2', pgSpace: '2', pgPitch: '60' };
const stops = async (f, re, w) => { try { await f(); ok(false, w + ': went through'); } catch (e) { ok(re.test(e.message), w + ': ' + e.message); } };
if (!real) {
  const root = path.join(tmp, 'own').replace(/\\/g, '/'), k = Object.fromEntries(Object.entries(kit).map(([a, v]) => [a, v.replace(/\/k\//g, root + '/')])); fake(root, k);
  let d = path.join(tmp, 'o1'), r = await K.design({ ...base, pdk: 'own', kind: 'core', die: '300 x 250' }, C, { kit: k }); put(d, r.files); let [g, i] = run(d, root);
  ok(g.code === 0 && i.code === 0, 'own kit: ' + (g.text + i.text).slice(-500)); ok(/-qx_tech_file/.test(i.rec) && /qrc_tech_file/.test(g.rec), 'own kit: the QRC files are used'); ok(/floorPlan .*-d 300 250/.test(i.rec), 'own kit: the given die'); ok(!/addWellTap|addEndCap/.test(i.rec), 'own kit: nothing for an empty entry'); ok(!/PDK_ROOT/.test(r.files.find(f => f.name === 'setup.tcl').text), 'own kit: no PDK_ROOT');
  // the imitation has to notice mistakes
  const broken = async (file, a, b, re, w) => { d = path.join(tmp, 'b' + n++); r = await K.design({ ...base, pdk: 'own', kind: 'core' }, C, { kit: k }); const f = r.files.find(x => x.name === file); if (!f.text.includes(a)) return ok(false, w + ': text not found'); f.text = f.text.replace(a, b); put(d, r.files); const [x, y] = run(d, root), t = x.text + y.text; ok(re.test(t) && /STOPPED/.test(t) && (x.code || y.code), w + ': ' + t.slice(-300)); };
  { const ks = { ...k, tf: root + '/tech.tf', tluMax: root + '/max.tlu', tluMin: root + '/min.tlu', tluMap: root + '/tlu.map' }; for (const f of ['tech.tf', 'max.tlu', 'min.tlu', 'tlu.map']) fs.writeFileSync(path.join(root, f), 'x');
    d = path.join(tmp, 'o2'); r = await K.design({ ...base, pdk: 'own', kind: 'core' }, C, { kit: ks, flow: 'synopsys' }); put(d, r.files); const [a, b] = run(d, root, ['dc', 'icc2']);
    ok(a.code === 0 && b.code === 0, 'Synopsys, own kit: ' + (a.text + b.text).slice(-500)); ok(/create_lib .*-technology/.test(b.rec) && /read_parasitic_tech .*max\.tlu/.test(b.rec) && !/read_tech_lef/.test(b.rec), 'Synopsys, own kit: technology file and TLU+ are used'); }
  await broken('innovus.tcl', 'routeDesign\n', 'routeDesigns\n', /unknown command routeDesigns/, 'a wrong command'); await broken('innovus.tcl', '-set_to_set_distance', '-pitch', /no option -pitch/, 'a wrong option'); await broken('setup.tcl', 'F8', 'F9', /no macro F9/, 'a cell that is not there'); await broken('setup.tcl', '/ss.lib', '/none.lib', /files are missing[\s\S]*none\.lib/, 'a missing file');
}
await stops(() => K.design({ ...base, pdk: 'own', kind: 'core' }, C, { kit: {} }), /slow corner.*is missing/, 'an empty kit');
await stops(() => K.design({ ...base, pdk: 'own', kind: 'core' }, C, { kit: { ...kit, site: 'core[exec rm]' } }), /cannot be used/, 'an entry cannot run a command');
await stops(() => K.design({ ...base, pdk: 'own', kind: 'core' }, C, { kit: { ...kit, map: '$env(HOME)/x' } }), /cannot be used/, 'nor read a variable');
await stops(() => K.design({ ...base, pdk: 'sky130A', kind: 'core', die: '10 x 10' }, C), /too small/, 'a die smaller than its rings');
ok((await K.design({ files: mixed, top: 'mix', clock: 'clk', pdk: 'gf180mcuD', kind: 'chip', blocks: [{ ...blk[0], lef: 'my/ota.lef', gds: 'my/ota.gds' }] }, C)).missing.join() === 'ota.lef,ota.gds', 'files the app cannot read are named');
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0);
