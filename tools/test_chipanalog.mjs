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
// the chart draws on anything canvas-like
const calls = [], g = new Proxy({}, { get: (o, k) => k === 'measureText' ? () => ({ width: 50 }) : (...x) => { calls.push(k); }, set: () => true });
const cv = { clientWidth: 500, clientHeight: 220, getContext: () => g };
ok(A.drawPlot(cv, { x: [1, 10, 100, 1000], y: [40, 40, 37, 20], logx: true, title: 'Gain', bands: [0.5, 150] }, 200).points === 4 && calls.includes('stroke'), 'a log chart with a hover read-out draws');
ok(A.drawPlot(cv, { x: [1], y: [1] }) === null && A.drawPlot(cv, { x: [0, 1, 2], y: [0, -1, 2], logy: true }) === null, 'too few (or non-positive on a log axis) points draw nothing');
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
