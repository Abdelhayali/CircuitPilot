// Tests of the breadboard engine (js/breadcore.js): placement, wiring, the check of the finished board, the steps.
//   node tools/test_breadcore.mjs [folder with design .json files]     (the folder: try real designs too)
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
const require = createRequire(import.meta.url), root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const P = require('../js/pilots.js'), BC = require('../js/breadcore.js');
let failed = 0, passed = 0;
const ok = (c, what) => { if (c) passed++; else { failed++; console.log('  FAIL ' + what); } };
// the real symbol library, in a small context of its own
const Model = { S: {} }, ctx = vm.createContext({ Model, console });
vm.runInContext(fs.readFileSync(path.join(root, 'js/lib.js'), 'utf8') + '\n;globalThis.Lib = Lib;', ctx);
const G = n => /^(GND|AGND|DGND|PGND|GNDA|GNDD|VSS|0V)$/i.test(n);
const h = {
  pins: c => c.type === 'part' ? (((Model.S.lib || {})[c.lcsc] || {}).pins || []).map(p => ({ num: String(p.num), name: String(p.name == null ? p.num : p.name) })) : ctx.Lib.type(c.type).pins(c).map(p => ({ num: p.num, name: p.name })),
  partText: c => { const l = c.type === 'part' ? (Model.S.lib || {})[c.lcsc] || {} : {}; return [c.value, l.name, l.value, l.mfr, l.description, c.type === 'part' ? '' : c.type].filter(Boolean).join(' '); },
  footprint: c => { const l = (Model.S.lib || {})[c.lcsc]; return l && l.footprint ? { pads: l.footprint.pads, box: l.footprint.body } : null; },
  package: c => { const l = (Model.S.lib || {})[c.lcsc]; return (l && (l.package || (l.footprint || {}).name)) || ''; },
  parseValue: P.parseValue, railVolts: P.railVolts, isGround: G, isPower: n => G(n) || /^[+-]?\d+(\.\d+)?V\d*$/i.test(n) || /^\+/.test(n) || /^(VCC|VDD|VBAT|VBUS|VIN|3V3|5V)$/i.test(n)
};
function design(list) { const D = { components: [], nets: {}, lib: {} }; for (const [ref, type, value, conn, extra] of list) { D.components.push(Object.assign({ ref, type, value }, extra)); for (const [p, n] of Object.entries(conn)) (D.nets[n] = D.nets[n] || []).push(ref + '.' + p); } Model.S = D; return D; }
const problems = L => L.ok ? L.check.opens.concat(L.check.shorts, L.check.bad).slice(0, 4).join('; ') : L.error;
const good = (L, what) => ok(L.ok && L.check.ok, what + ': ' + problems(L));

console.log('colour bands');
for (const [v, w] of [[4700, 'yellow violet red gold'], [10, 'brown black black gold'], [1e6, 'brown black green gold'], [4.7, 'yellow violet gold gold'], [11700, 'brown brown violet red brown'], [330, 'orange orange brown gold'], [0.47, 'yellow violet silver gold']]) ok((BC.bands(v) || []).join(' ') === w, v + ' Ω → ' + (BC.bands(v) || []).join(' '));

console.log('LED and button');
let D = design([['BT1', 'battery', '9V', { 1: '+9V', 2: 'GND' }], ['R1', 'resistor', '470', { 1: '+9V', 2: 'A' }], ['D1', 'led', 'Red', { 2: 'A', 1: 'K' }], ['SW1', 'switch', 'SW_Push', { 1: 'K', 2: 'GND' }]]);
let L = BC.layout(D, h); good(L, 'LED circuit');
ok(L.type === 'half' && L.count === 1, 'one half-size board'); ok(L.wires.length <= 3, 'few wires: ' + L.wires.length);
ok(L.steps[L.steps.length - 1].ref === 'BT1', 'the battery comes last'); ok(L.steps.every((s, i) => s.n === i + 1 && s.title && s.text.length), 'every step has a number, a title and a text');
const placed = L.steps.filter(s => s.kind === 'part').map(s => s.ref).sort().join(); ok(placed === 'D1,R1,SW1', 'each part has one step: ' + placed); ok(L.steps.filter(s => s.kind === 'wire').length === L.wires.length, 'each wire has one step');
const led = L.placed.find(p => p.part.ref === 'D1'), st = L.steps.find(s => s.ref === 'D1').text.join(' '), anode = led.legs.find(l => l.net === 'A'); ok(st.includes('anode goes in ' + L.hole(anode.col, anode.y)), 'the LED step names the hole of the anode: ' + st);

if (process.argv.includes('-v')) { L.steps.forEach(s => console.log(s.n, s.group, '|', s.title, '|', s.text.join(' '))); }
console.log('the check finds mistakes');
const again = f => { const X = Object.assign({}, L, { wires: L.wires.map(w => ({ ...w, a: { ...w.a }, b: { ...w.b } })), placed: L.placed.map(p => ({ ...p, legs: p.legs.map(l => ({ ...l })) })) }); f(X); return BC.verify(X, D); };
if (L.wires.length) ok(!again(X => X.wires.pop()).ok, 'a missing wire is found');
ok(again(X => { const p = X.placed.find(q => q.part.ref === 'R1'), q = X.placed.find(q => q.part.ref === 'D1'); X.wires.push({ net: 'x', a: { x: p.legs[0].col, y: p.legs[0].y < 0 ? p.legs[0].y : 0 }, b: { x: q.legs[1].col, y: q.legs[1].y } }); }).ok === false, 'a wire too many is found');
ok(!again(X => { const p = X.placed.find(q => q.part.ref === 'D1'); p.legs[0].col += 1; }).ok, 'a leg in the wrong column is found');
ok(!again(X => { X.placed = X.placed.filter(q => q.part.ref !== 'R1'); }).ok, 'a missing part is found');

console.log('amplifier, regulator, module, transistor');
D = design([['BT1', 'battery', '3.7V', { 1: 'VBAT', 2: 'GND' }], ['U2', 'regulator', 'LM7805', { 1: 'VBAT', 2: 'GND', 3: '+3V3' }], ['C5', 'capacitor', '1u', { 1: '+3V3', 2: 'GND' }], ['C1', 'capacitor_polarized', '470u', { 1: 'VREF', 2: 'GND' }],
  ['R1', 'resistor', '100', { 1: '+3V3', 2: 'VREF' }], ['R2', 'resistor', '100', { 1: 'VREF', 2: 'GND' }], ['J1', 'connector', 'ECG', { 1: 'ECG_IN', 2: 'GND' }, { pins: ['ECG', 'GND'] }], ['C2', 'capacitor', '1u', { 1: 'ECG_IN', 2: 'HP' }], ['R3', 'resistor', '318k', { 1: 'HP', 2: 'VREF' }],
  ['U1', 'opamp', 'MCP6001', { 2: 'FB1', 3: 'HP', 6: 'S1', 7: '+3V3', 4: 'GND' }], ['U4', 'opamp', 'MCP6001', { 2: 'FB2', 3: 'VREF', 6: 'OUT', 7: '+3V3', 4: 'GND' }], ['R4', 'resistor', '100k', { 1: 'S1', 2: 'FB1' }], ['R5', 'resistor', '10k', { 1: 'FB1', 2: 'VREF' }],
  ['R6', 'resistor', '10k', { 1: 'S1', 2: 'FB2' }], ['R7', 'resistor', '100k', { 1: 'FB2', 2: 'OUT' }], ['C3', 'capacitor', '39n', { 1: 'FB2', 2: 'OUT' }], ['U3', 'ic', 'MCU', { 1: 'OUT', 2: '+3V3', 3: 'GND', 4: 'DRV' }, { pins: ['D0', '3V3', 'GND', 'D1'] }],
  ['R8', 'resistor', '1k', { 1: 'DRV', 2: 'B' }], ['Q1', 'npn', 'MMBT3904', { 1: 'B', 2: 'GND', 3: 'LK' }], ['D1', 'led', 'green', { 1: 'LK', 2: '+3V3' }], ['RV1', 'potentiometer', '10k', { 1: '+3V3', 2: 'ADJ', 3: 'GND' }], ['R9', 'resistor', '10k', { 1: 'ADJ', 2: 'VREF' }]]);
L = BC.layout(D, h); good(L, 'mixed circuit');
ok(L.placed.find(p => p.part.ref === 'Q1').part.pins.map(p => p.name).join('') === 'EBC', '2N3904 legs E B C'); ok(/2N3904/.test(L.notes.join()), 'the replacement of the SMD transistor is named');
ok(L.rails['T-'] === 'GND' && L.rails['T+'] === '+3V3', 'supply rails'); ok(BC.shopping(L).some(x => x.refs.length === 2 && /MCP6001/.test(x.what)), 'shopping list groups equal parts');
for (let s = 2; s < 8; s++) good(BC.layout(D, h, { seed: s }), 'another arrangement ' + s); good(BC.layout(D, h, { board: 'full' }), 'on a full-size board');
L = BC.layout(D, h, { skip: { R9: true } }); good(L, 'with one part left out'); ok(!L.steps.some(s => s.ref === 'R9'), 'no step for it');
ok(JSON.stringify(BC.layout(D, h, {}).wires) === JSON.stringify(BC.layout(D, h, {}).wires), 'the same design gives the same board');

console.log('edge cases');
ok(!BC.layout({ components: [], nets: {} }, h).ok, 'an empty design says so');
D = design([['R1', 'resistor', '1k', { 1: 'A', 2: 'B' }]]); good(BC.layout(D, h), 'a single resistor');
D = design([['R1', 'resistor', '1k', { 1: 'A', 2: 'GND' }], ['C1', 'capacitor', '1u', { 1: 'GND', 2: 'GND' }], ['R2', 'resistor', '0', { 1: 'A' }]]); good(BC.layout(D, h), 'both legs on one net, and an open leg');
D = design(Array.from({ length: 14 }, (_, i) => ['R' + (i + 1), 'resistor', '1k', { 1: 'STAR', 2: 'N' + i }]).concat([['J1', 'connector', 'out', Object.fromEntries(Array.from({ length: 14 }, (_, i) => [i + 1, 'N' + i])), { pins: Array.from({ length: 14 }, (_, i) => 'P' + i) }]])); good(BC.layout(D, h), 'a net with 14 legs');

const dir = process.argv.slice(2).find(a => a !== '-v');
if (dir) {
  console.log('real designs in ' + dir); let n = 0, fits = 0; const why = {};
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.json'))) {
    const R = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); if (!R.components || !R.components.length) continue; Model.S = R; n++;
    const t = Date.now(); let L; try { L = BC.layout(R, h, { tries: 8 }); } catch (e) { ok(false, f + ' crashed: ' + e.stack); continue; }
    if (!L.ok) { why[L.error] = (why[L.error] || 0) + 1; continue; }
    fits++; ok(L.check.ok, `${f} ${R.components.length} parts: ${problems(L)}`); if (n % 12 === 1) console.log(`  ${f}: ${R.components.length} parts, ${L.count} × ${L.type}, ${L.wires.length} wires, ${L.steps.length} steps, ${Date.now() - t} ms`);
  }
  console.log(`  ${fits} of ${n} designs fit`, why);
}
console.log(failed ? `\n${failed} FAILED, ${passed} passed` : `\nAll ${passed} checks passed`); process.exit(failed ? 1 : 0);
