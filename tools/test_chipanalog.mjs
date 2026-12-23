// ChipPilot's analog mode without a browser: the netlist helpers, the assistant's reply format, the report.
//   node tools/test_chipanalog.mjs
import { createRequire } from 'node:module';
const A = createRequire(import.meta.url)('../js/chipanalog.js');
let passed = 0, failed = 0;
const ok = (c, what) => { if (c) passed++; else { failed++; console.log('FAIL ' + what); } };

// the example
const d = A.ECG_DRAFT, c = A.check(d), p = A.params(d);
ok(c.top === 'ecg_amp' && c.ports.join(' ') === 'inp inn out vdd vss vref ibias' && !c.problems.length, 'the example is accepted: ' + JSON.stringify(c));
ok(p.w_in === '600u' && p.l_ld === '20u' && p.mismatch === '0' && Object.keys(p).length >= 14, 'its sizes are read: ' + Object.keys(p).join(' '));
ok(Object.keys(A.subckts(d)).length === 1, 'one sub-circuit');
// only top-level parameters count, continuation lines are joined
const t2 = '.param a=1 b={2*a}\n+ c=3u\n.subckt x inp inn out vdd vss\n.param inner=5\nR1 inp out 1k\n.ends\n';
ok(JSON.stringify(A.params(t2)) === JSON.stringify({ a: '1', b: '{2*a}', c: '3u' }), 'top-level .param only, with continuation: ' + JSON.stringify(A.params(t2)));
// changing a size
const s1 = A.setParam(d, 'w_in', '2400u');
ok(A.params(s1).w_in === '2400u' && A.params(s1).l_in === '1.5u' && s1.length === d.length + 1, 'setParam changes one value only');
ok(A.setParam(d, 'nothere', '1') === d, 'an unknown parameter changes nothing');
ok(A.params(A.setParam(t2, 'c', '9u')).c === '9u' && A.params(A.setParam(t2, 'b', '7')).b === '7', 'setParam reaches continuation lines and braces');
ok(A.setParam('.param w=1u w_in=2u\n', 'w', '5u') === '.param w=5u w_in=2u\n' && A.setParam('.param w_in=2u w=1u\n', 'w', '5u') === '.param w_in=2u w=5u\n', 'setParam does not touch a longer name');
const sized = Object.entries(A.SIZED).reduce((t, [k, v]) => A.setParam(t, k, v), d);
ok(A.params(sized).w_in === '2400u' && A.params(sized).l_ld === '100u' && A.params(sized).l_o === '100u', 'the sized example differs only in sizes');
// what stops a run
ok(A.check('R1 a b 1k\n').problems.some(x => /\.subckt/.test(x)), 'no sub-circuit is named');
ok(A.check('.subckt amp inp inn out vdd vss foo\n.ends\n').problems.some(x => /'foo'/.test(x)), 'an unknown pin is named');
ok(A.check('.subckt amp inp inn out vss\n.ends\n').problems.some(x => /vdd/.test(x)), 'a missing supply pin is named');
ok(A.check('.subckt amp in out vdd vss\n.ends\n').problems.length === 0 && A.check('.subckt amp inp inn outp outn vdd vss\n.ends\n').problems.length === 0, 'single input and differential output are accepted');
ok(A.check(d + '.control\nshell ls\n.endc\n').problems.some(x => /\.control/.test(x)), 'a .control block is refused');
ok(A.check('.include /etc/passwd\n' + d).problems.some(x => /\.include/.test(x)) && A.check(d + '.tran 1u 1m\n').problems.some(x => /\.tran/.test(x)), '.include and analysis lines are refused');
ok(A.check('* .control in a comment\n' + d).problems.length === 0, 'a comment is not a statement');

// the assistant's reply
let r = A.parseReply('The load is the main noise source, so I make it longer.\n\nPARAM: l_ld = 100u\nPARAM: w_ld = 20u\nSET: temp = 37\nCORNER: ss\nNEXT: simulate');
ok(r.params.l_ld === '100u' && r.params.w_ld === '20u' && r.set.temp === 37 && r.set.corner === 'ss' && r.next === 'simulate' && r.netlist === null, 'sizes, conditions and the next step: ' + JSON.stringify(r));
ok(r.say === 'The load is the main noise source, so I make it longer.', 'only the message stays as text: ' + JSON.stringify(r.say));
r = A.parseReply('Here it is.\n=== FILE: amp.sp ===\n.param w=1u\n.subckt amp inp inn out vdd vss\n.ends\n=== END ===\nNEXT: ask');
ok(/^\.param w=1u\n\.subckt amp/.test(r.netlist) && r.name === 'amp.sp' && r.next === 'ask' && r.say === 'Here it is.', 'a whole netlist: ' + JSON.stringify(r));
r = A.parseReply('New one:\n```spice\n.subckt a in out vdd vss\n.ends\n```\n**NEXT: simulate**');
ok(/\.subckt a in out/.test(r.netlist || ''), 'a fenced netlist is also taken');
ok(A.parseReply('nothing more').next === 'ask' && A.parseReply('SET: bogus = 3\nNEXT: ask').say.includes('bogus'), 'no NEXT means ask; an unknown condition is not applied');
ok(Object.keys(A.parseReply('PARAM: `w_in` = 5u').params).length === 0 && A.parseReply('PARAM: w_in = 5u.').params.w_in === '5u', 'PARAM needs a plain name');

// results as text and as a report
const res = { seconds: 15, all_pass: false, conditions: { corner: 'tt', temp: 27, vdd: 1.5 }, missing: ['psrr_db'], warnings: ['a warning'], failed: ['psrr'], logs: { psrr: 'Error: something' },
  rows: [{ key: 'gain_db', label: 'Gain (mid-band)', unit: 'dB', digits: 2, value: 39.807, min: 38, max: 42, pass: true }, { key: 'noise_uv', label: 'Input noise in the band', unit: 'µVrms', digits: 2, value: 2.21, min: null, max: 1.5, pass: false }, { key: 'power_uw', label: 'Power', unit: 'µW', digits: 2, value: 11.99, min: null, max: null, pass: null }] };
const txt = A.resultText(res);
ok(/NOT ALL TARGETS PASS/.test(txt) && /Gain \(mid-band\): 39\.81 dB\s+target 38 to 42: PASS/.test(txt) && /2\.21 µVrms\s+target at most 1\.5: FAIL/.test(txt) && /Power: 11\.99 µW\n/.test(txt), 'results as text:\n' + txt);
ok(/PSRR at the mains frequency: NOT MEASURED/.test(txt) && /a warning/.test(txt) && /psrr log[\s\S]*something/.test(txt), 'a test that did not run is said, with its log');
ok(/ALL TARGETS PASS/.test(A.resultText(Object.assign({}, res, { all_pass: true, missing: [], failed: [] }))) && A.resultText(null) === 'No results yet.', 'the verdict line');
const a = { name: 'ecg_amp.sp', netlist: d, cond: { temp: 37 }, targets: A.TARGETS };
const rep = A.report(a, res);
ok(/^# ecg_amp\.sp: simulation report/.test(rep) && /37 °C/.test(rep) && /\| Gain \(mid-band\) \| 39\.81 dB \| 38 to 42 \| pass \|/.test(rep) && /\| Input noise in the band \| 2\.21 µVrms \| at most 1\.5 \| FAIL \|/.test(rep) && /```spice\n\* ECG readout/.test(rep) && /w_in = 600u/.test(rep), 'the report has conditions, table, sizes and netlist');
ok(/Not simulated yet/.test(A.report(a, null)), 'a report without a run says so');
const ctx = A.chatContext(a, { ready: false });
ok(/CURRENT NETLIST\n--- ecg_amp\.sp ---/.test(ctx) && /temp=37/.test(ctx) && /Input noise in the band \(µVrms\): at most 1\.5/.test(ctx) && /NOT set up/.test(ctx), 'the assistant is told netlist, conditions, targets and that the tools are missing');
ok(/the simulator is available/.test(A.chatContext(a, { ready: true })) && /THE TOOL'S FINDINGS/.test(A.chatContext({ netlist: 'R1 a b 1\n' }, { ready: true })), 'and when it can run, and what blocks it');
ok(/USER:\nhi\n\nTOOL RESULT:\nres/.test(A.transcript([{ role: 'user', text: 'hi' }, { role: 'tool', text: 'res' }])), 'the conversation as text');
ok(/sg13_hv_pmos/.test(A.AI_SYSTEM) && /NEXT: simulate/.test(A.AI_SYSTEM) && /PARAM: name = value/.test(A.AI_SYSTEM), 'the assistant knows the devices and the reply form');
ok(A.fmtVal(0.01785, 3) === '0.018' && A.fmtVal(null) === '–' && A.fmtVal(1.2e-5) === '1.20e-5' && A.targetText({ min: 1 }) === 'at least 1' && A.targetText({}) === '', 'number and target formatting');
// the layout step
r = A.parseReply('The pair goes side by side.\nROW: XM1 xm2\nROW: xm3 xm4 xm6\nNEXT: layout');
ok(JSON.stringify(r.rows) === '[["xm1","xm2"],["xm3","xm4","xm6"]]' && r.next === 'layout' && r.say === 'The pair goes side by side.', 'a floor plan and the layout step: ' + JSON.stringify(r.rows));
ok(A.parseReply('NEXT: simulate').rows === null, 'no floor plan unless given');
const lr = { ok: true, clean: false, seconds: 110, width: 553.02, height: 464.88, devices: 33, rows: [['xclp', 'xcin1'], ['xm1']], lvs: { match: false, log: 'ERROR : Netlists do not match', extracted: '.SUBCKT ecg_amp' },
  drc: { ran: true, count: 2, rules: [{ rule: 'M1.b', text: 'Min. Metal1 space = 0.18', count: 2, where: [{ x: 127.1, y: 405.7, near: 'xm5_3' }] }] } };
const lt = A.layoutText(lr);
ok(/NOT CLEAN · 553\.02 x 464\.88 um · 33 devices · 2 DRC violations · LVS DOES NOT MATCH/.test(lt) && /ROW: xclp xcin1\nROW: xm1/.test(lt) && /M1\.b \(2x\): Min\. Metal1 space = 0\.18\. At \(127\.1, 405\.7\) near xm5_3/.test(lt) && /extracted from the layout/.test(lt), 'a layout result as text:\n' + lt);
ok(/: CLEAN · .*DRC clean · LVS matches/.test(A.layoutText(Object.assign({}, lr, { clean: true, lvs: { match: true }, drc: { ran: true, count: 0, rules: [] } }))) && /LAYOUT FAILED: boom/.test(A.layoutText({ ok: false, error: 'boom' })) && A.layoutText(null) === 'No layout yet.', 'clean, failed and missing layouts');
ok(/NEXT: layout/.test(A.AI_SYSTEM) && /ROW: xm1 xm2/.test(A.AI_SYSTEM) && /XCc o2 cz cap_cmim/.test(A.ECG_DRAFT) && !/^(Cc|Rz) /m.test(A.ECG_DRAFT), 'the assistant knows the layout step; the example uses process devices only');
// own tests, targets and templates
r = A.parseReply('A comparator needs its own tests.\n=== TEST: delay ===\nVdd vdd 0 1.2\nX1 inp inn out vdd 0 comp\ntran 5n 12u\nmeas tran t_out when v(out)=0.6 rise=1\nplot v(out)\n=== END ===\n=== DELETE TEST: old one ===\nTARGET: delay_ns max 50\nTARGET: hyst_mv min 5 max 30\nTARGET: gain_db none\nNEXT: simulate');
ok(r.tests.length === 1 && r.tests[0].name === 'delay' && /^Vdd vdd 0 1\.2\nX1/.test(r.tests[0].text) && r.dropTests[0] === 'old one' && r.netlist === null, 'an own test in a reply is not taken for the netlist');
ok(JSON.stringify(r.targets) === '{"delay_ns":{"max":50},"hyst_mv":{"min":5,"max":30},"gain_db":null}' && r.say === 'A comparator needs its own tests.' && r.next === 'simulate', 'targets in a reply: ' + JSON.stringify(r.targets));
const two = A.ownText([{ name: 'a', text: 'op\n' }, { name: 'b c', text: 'tran 1n 1u' }]);
ok(two === '=== TEST: a ===\nop\n=== END ===\n\n=== TEST: b c ===\ntran 1n 1u\n=== END ===' && A.ownTests(two).map(t => t.name).join() === 'a,b c' && A.ownTests('nothing').length === 0, 'own tests are split and joined');
ok(A.check('.subckt comp a b y vdd vss clk\n.ends\n', true).problems.length === 0 && A.check('.subckt comp a b y vdd vss clk\n.ends\n').problems.length > 0, 'with own tests only, the pins may have any names');
for (const [k, t] of Object.entries(A.TEMPLATES)) {
  const c2 = A.check(t.netlist, !t.tests.length), own = A.ownTests(t.own);
  ok(!c2.problems.length && t.label && /\.sp$/.test(t.name) && (t.tests.length || own.length) && Object.keys(t.targets).length >= 2 && !/^\s*[RC]\w* /m.test(t.netlist.replace(/^\*.*$/gm, '')), `template ${k}: ${c2.top} (${c2.ports.join(' ')}), ${t.tests.length} built-in and ${own.length} own tests`);
  ok(own.every(o => new RegExp('X1 .* ' + c2.top + '\\b', 'i').test(o.text) && /^(tran|ac|dc|op|noise) /m.test(o.text)), `template ${k}: every own test holds the block and an analysis`);
}
ok(Object.keys(A.TEMPLATES).slice(0, 4).join() === 'comp,env_det,rx_amp,ramp_adc' && Object.keys(A.TEMPLATES).length >= 50 && Object.values(A.TEMPLATES).every(t => A.FAMILIES.includes(t.family)) && /OWN TESTS:\n=== TEST: trip points/.test(A.chatContext({ netlist: A.TEMPLATES.comp.netlist, own: A.TEMPLATES.comp.own, tests: [], targets: A.TEMPLATES.comp.targets }, { ready: true })) && /=== TEST: delay ===/.test(A.AI_SYSTEM), 'four more templates; the assistant sees and can write own tests');
{ // the library: sizing ranges, the assistant's commands, the logic of a block for co-simulation
  const bad = Object.entries(A.TEMPLATES).filter(([, t]) => { const p = A.params(t.netlist), r = A.tuneRanges(t.netlist, t.tune); return !Object.keys(r).length || Object.keys(r).some(k => !(k in p)); }).map(([k]) => k);
  ok(!bad.length, 'every template has sizes that Auto-size may change ' + bad.join());
  const gen = A.tuneRanges('.param w_a=4u l_b=0.2u m_c=3 mismatch=0\n');
  ok(gen.w_a.join() === '1u,16u' && gen.l_b[0] === '0.13u' && gen.m_c.join() === '1,12' && !gen.mismatch, 'ranges for a circuit of your own: ' + JSON.stringify(gen));
  const r = A.parseReply('Take the SAR.\nTEMPLATE: sar6\nNEXT: tune'); ok(r.template === 'sar6' && r.next === 'tune' && r.say === 'Take the SAR.', 'the assistant loads a template and starts the sizing');
  ok(!A.AI_SYSTEM.includes('%%') && /comp_strongarm/.test(A.AI_SYSTEM), 'the assistant knows the library');
  const d = A.digitalOf({ template: 'sar6' }, { 'x.v': 'module x; endmodule' }), e = A.digitalOf({ template: 'sar6' }, { 'mine.v': 'module sar6_logic (input a); endmodule' });
  ok(Object.keys(d.files).join() === 'x.v,sar6_logic.v' && Object.keys(e.files).join() === 'mine.v' && !A.digitalOf({}, {}), "co-simulation: a template's own logic joins, unless the project has its own version");
}
// the schematic drawn from the netlist
const sm = A.schematic(A.ECG_DRAFT), byName = Object.fromEntries(sm.devices.map(x => [x.name, x]));
ok(sm.devices.length === 20 && byName.xm5.band === 0 && byName.xm1.band === 1 && byName.xcin1.band === 2 && byName.xm3.band === 4 && byName.xm1.hv && !byName.xm3.hv, 'devices in bands: supply PMOS on top, passives between, NMOS at the bottom');
ok(byName.xm1.size === '600u/1.5u' && byName.xm5.size === '60u/4u ×12' && byName.xrlp.size === 'rhigh 100u ×61' && byName.xm1.nets.g === 'gn' && byName.xcfb1.nets.a === 'o2', 'sizes come from the parameters, terminals by name');
ok(new Set(sm.devices.map(x => x.cx + ',' + x.cy)).size === 20 && sm.width > 600 && sm.height > 400, 'no two devices on the same spot');
ok(sm.groups.length === 7 && sm.groups[3].title.startsWith('first stage') && sm.groups[3].devices.map(x => x.name).join() === 'xm1,xm2,xm3,xm4' && byName.xm3.flip && !byName.xm4.flip && sm.outside('tail') && sm.outside('inp') && !sm.outside('n1'), 'devices are grouped by the comment lines of the netlist; a mirror pair faces each other');
const svg = A.schematicSvg(A.ECG_DRAFT, { ink: '#111' });
ok(/^<svg [^>]*viewBox="0 0 \d+ \d+"/.test(svg) && />M1<\/text>/.test(svg) && />CIN1<\/text>/.test(svg) && /class="p"[^>]*>inp<\/text>/.test(svg) && /class="n"[^>]*>tail<\/text>/.test(svg) && />vdd<\/text>/.test(svg) && !/NaN|undefined/.test(svg), 'the schematic as SVG: device names, pins in colour, net names, rails');
ok(A.schematicSvg('') === '' && A.schematicSvg('.subckt a in out vdd vss\n.ends\n') === '' && /R1/.test(A.schematicSvg('.subckt a in out vdd vss\nR1 in out 1k\nC1 out vss 1p\n.ends\n')), 'nothing to draw gives nothing; plain R and C are drawn too');
for (const [k, t] of Object.entries(A.TEMPLATES)) ok(!/NaN|undefined/.test(A.schematicSvg(t.netlist)) && A.schematic(t.netlist).devices.length >= 3, `template ${k} has a schematic`);
ok(JSON.stringify(A.parseReply('TESTS: none\nNEXT: simulate').builtin) === '[]' && A.parseReply('TESTS: op, ac noise\nNEXT: simulate').builtin.join() === 'op,ac,noise' && A.parseReply('NEXT: simulate').builtin === null && A.parseReply('TESTS: bogus').builtin === null, 'the assistant chooses which built-in tests run');
// a process is a profile: device names and the assistant's device list come from it
{ const demo = { id: 'demo65', name: 'Demo 65', layout: false, devices: [{ name: 'nch', type: 'nmos', prefix: 'M', pins: ['d', 'g', 's', 'b'], params: { w: 'w', l: 'l', fingers: 'nf', mult: 'm' }, use: 'core NMOS' }, { name: 'pch_25', type: 'pmos', thick: true, prefix: 'M', pins: ['d', 'g', 's', 'b'], params: { w: 'w', l: 'l', fingers: 'nf', mult: 'm' }, use: 'IO PMOS' }] };
  const net = '.subckt a in out vdd vss\nM1 out in vss vss nch w=2u l=0.2u nf=2 m=3\nM2 out in vdd vdd pch_25 w=4u l=0.28u\nXM3 out in vss vss sg13_lv_nmos w=1u l=1u\n.ends\n';
  const dv = A.devices(net, demo).devices;
  ok(dv[0].type === 'nmos' && dv[0].size === '2u/0.2u ×3' && dv[0].nets.g === 'in' && dv[1].type === 'pmos' && dv[1].hv && dv[2].type === 'other', 'devices are recognised by the process: ' + JSON.stringify(dv.map(x => [x.name, x.type])));
  ok(A.devices(net).devices[2].type === 'nmos' && A.devices(net).devices[0].type !== 'nmos', 'and by the built-in process when none is given');
  const sys = A.aiSystem(demo);
  ok(/for the Demo 65 process/.test(sys) && /M… d g s b nch  w= l= nf= m=   \(core NMOS\)/.test(sys) && !/sg13_/.test(sys) && !/%%/.test(sys) && /NEXT: simulate/.test(sys), 'the assistant is told the devices of that process, not IHP\'s');
  ok(A.AI_SYSTEM === A.aiSystem(A.PROC_IHP) && A.PROC_IHP.devices.length === 8 && !/%%/.test(A.AI_SYSTEM), 'the built-in instructions are the IHP profile');
  ok(/M1<\/text>/.test(A.schematicSvg(net, { proc: demo })) && /PROCESS: Demo 65 \(simulation only/.test(A.chatContext({ netlist: net }, { ready: true, proc: demo })), 'the schematic and the context follow the process'); }
// the chart draws on anything canvas-like
const calls = [], g = new Proxy({}, { get: (o, k) => k === 'measureText' ? () => ({ width: 50 }) : (...x) => { calls.push(k); }, set: () => true });
const cv = { clientWidth: 500, clientHeight: 220, getContext: () => g };
ok(A.drawPlot(cv, { x: [1, 10, 100, 1000], y: [40, 40, 37, 20], logx: true, title: 'Gain', bands: [0.5, 150] }, 200).points === 4 && calls.includes('stroke'), 'a log chart with a hover read-out draws');
ok(A.drawPlot(cv, { x: [1], y: [1] }) === null && A.drawPlot(cv, { x: [0, 1, 2], y: [0, -1, 2], logy: true }) === null, 'too few (or non-positive on a log axis) points draw nothing');
// every ready block moved to the two other open processes: only devices of that process, nothing below its smallest size
{
  const { execFileSync } = await import('node:child_process'), P = JSON.parse(execFileSync('python', ['-c', 'import json,chipprocess as p; print(json.dumps({k: p.public(v) for k, v in p.load("no-such-folder").items()}))'], { cwd: new URL('..', import.meta.url), encoding: 'utf8' }));
  const um = v => { const m = /^([\d.]+)u$/.exec(v || ''); return m ? +m[1] : null; };
  for (const id of ['sky130A', 'gf180mcuD']) {
    const D = Object.fromEntries(P[id].devices.map(q => [q.name, q])), bad = []; let n = 0;
    for (const [k, t] of Object.entries(A.TEMPLATES)) {
      const r = A.retarget(t.netlist, P['ihp-sg13g2'], P[id], t.own), par = A.params(r.netlist);
      if (/sg13_|\brppd\b|cap_cmim/.test(r.netlist.replace(/^\s*\*.*$/gm, ''))) bad.push(k + ': an IHP device is left');
      for (const l of r.netlist.split('\n')) { if (/^\s*\*/.test(l)) continue; const w = l.trim().split(/\s+/), q = w.map(x => D[x]).find(Boolean); if (!q || !/mos/.test(q.type)) continue; n++; const m = new RegExp('\\b' + q.params.l + '=(\\S+)', 'i').exec(l), v = m && um(par[m[1].replace(/[{}']/g, '').toLowerCase()] || m[1]); if (v != null && v < q.limits.lmin - 1e-9) bad.push(`${k}: ${w[0]} l=${v}`); }
    }
    ok(n > 40 && !bad.length, `${id}: ${n} transistors of the library moved: ${bad.slice(0, 5).join('; ')}`);
  }
}
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
