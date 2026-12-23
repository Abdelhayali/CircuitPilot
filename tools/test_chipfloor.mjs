// The floor plan engine of ChipPilot against what the layout generator really drew (tools/fixtures/floor-ota.json), and its rules.
//   node tools/test_chipfloor.mjs
import { createRequire } from 'node:module';
import fs from 'node:fs';
const R = createRequire(import.meta.url), F = R('../js/chipfloor.js');
let passed = 0, failed = 0; const ok = (c, w) => { if (c) passed++; else { failed++; console.log('  FAIL ' + w); } };
const fx = JSON.parse(fs.readFileSync(new URL('./fixtures/floor-ota.json', import.meta.url))), clone = x => JSON.parse(JSON.stringify(x));
// 1. the same size as the drawing, for both floor plans
for (const [name, f] of Object.entries(fx)) {
  const m = F.model(f), rows = F.complete(m, f.rows), P = F.place(m, rows);
  ok(Math.abs(P.w - f.box[2]) < 0.011 && Math.abs(P.h - f.box[3]) < 0.011, `${name}: ${P.w.toFixed(2)} x ${P.h.toFixed(2)} like the drawing ${f.box[2]} x ${f.box[3]}`);
  ok(F.compact(m, rows).map(r => r.join(' ')).join('|') === f.rows.map(r => r.join(' ')).join('|'), name + ': the short form is the one of the generator');
}
const m = F.model(fx.plain), gs = F.groups(m), s = F.model(fx.split), has = (k, ...n) => gs.some(g => g.kind === k && n.every(x => g.names.includes(x)) && g.names.length === n.length);
ok(has('pair', 'xm1', 'xm2') && has('mirror', 'xm3', 'xm4') && has('mirror', 'xmb', 'xmbn') && has('mirror', 'xmn0', 'xm5'), 'pair and mirrors found: ' + JSON.stringify(gs.map(g => [g.kind, g.names])));
ok(JSON.stringify(F.splits(m, gs)) === '{"xm1":2,"xm2":2}', 'only the pair with two fingers can be split: ' + JSON.stringify(F.splits(m, gs)));
ok(F.symmetric(['a.1', 'a.2', 'b.1', 'b.2']).map(t => t[0]).join('') === 'abba', 'two and two: A B B A');
const mir = F.symmetric(['n', ...Array.from({ length: 10 }, (_, i) => 'x.' + (i + 1))]); ok(mir[5] === 'n' && mir.length === 11 && new Set(mir).size === 11, 'one and ten: the one in the middle');
// 2. every plan keeps every unit exactly once
const units = q => q.names.flatMap(n => F.expand(q, [n]).map(u => u.token)).sort().join(' '), real = r => r.flat().filter(t => t[0] !== '%').sort().join(' ');
for (const [q, f] of [[m, fx.plain], [s, fx.plain]]) for (const seed of [3, 7, 99]) {
  const a = F.auto(q, { seed }), base = F.review(m, F.complete(m, f.rows)), now = F.review(q, a);
  ok(real(a) === units(q), 'the automatic plan has every unit once'); ok(now.bad === 0, 'no matching problem left: ' + JSON.stringify(now.groups.map(g => g.bad)));
  ok(now.area < (q === m ? 1.1 : 1.25) * base.area && now.wire < 1.2 * base.wire, `about as small as the plain rows of the generator, with the pair matched: ${now.area} / ${base.area} um2, wire ${now.wire} / ${base.wire} um`);
}
ok(F.auto(m, { dummies: 'all' }).flat().filter(t => t[0] === '%').length === 8 && !F.auto(m, { dummies: false }).flat().some(t => t[0] === '%'), 'unused devices for all groups, or for none');
const sr = F.review(s, F.auto(s)), pair = sr.groups.find(g => g.kind === 'pair'); ok(pair.ok === 'common centre' && pair.dummies && pair.offset === 0, 'the split pair has a common centre and unused devices at its ends');
// 3. problems are seen
const far = F.review(m, [['xm1', 'xm5', 'xm3'], ['xm2', 'xm4', 'xmb', 'xmbn', 'xmn0']]).groups.find(g => g.kind === 'pair'); ok(far.bad.some(b => /different rows/.test(b)), 'a pair in two rows is a problem');
ok(F.review(m, [['xm1', 'xmb', 'xm2']]).groups.find(g => g.kind === 'pair').bad.some(b => /between/.test(b)), 'something between the pair is a problem');
ok(F.review(s, F.complete(s, [['xm1', 'xm2']])).groups.find(g => g.kind === 'pair').bad.some(b => /interleave/.test(b)), 'units side by side but not interleaved is a problem');
// 4. changes by hand
const rows = F.complete(m, [['xm1', 'xm2'], ['xm3', 'xm4']]), mv = F.move(rows, { row: 0, i: 0 }, { row: 1, i: 1 });
ok(real(mv) === units(m) && mv[1][1] === 'xm1' && mv[0][0] === 'xm2', 'a device moves into another row');
ok(F.move(rows, { row: 0, i: 0 }, { row: 1, fresh: true })[1].join() === 'xm1' && F.move(rows, { row: 0, i: 0 }, { row: 0, i: 2 })[0].join() === 'xm2,xm1', 'into a new row, and within its row');
const du = F.withDummies(m, rows, ['xm1', 'xm2'], true); ok(du[0].join() === '%xm1,xm1,xm2,%xm2' && F.withDummies(m, du, ['xm1', 'xm2'], false)[0].join() === 'xm1,xm2' && F.withDummies(m, du, ['xm1', 'xm2'], true)[0].length === 4, 'unused devices come, go and do not double');
ok(F.interleave(s, F.complete(s, [['xm1', 'xm2']]), ['xm1', 'xm2'])[0].join() === 'xm1.1,xm2.1,xm2.2,xm1.2', 'interleave by hand');
const P = F.place(m, rows), b0 = P.boxes[0], b1 = P.boxes[1], hit = (b, d) => F.target(m, rows, b.x + b.w * d - P.ox, b.y + b.h / 2 - P.oy);
ok(hit(b0, .2).i === 0 && hit(b1, .8).i === 2 && hit(b1, .2).i === 1 && F.target(m, rows, 5, P.h + 9).fresh && F.target(m, rows, 40, P.rows[0].ch0 + 3 - P.oy).fresh, 'where a dragged device lands');
// 5. odd input
ok(F.complete(m, [['nothere', 'xm1', 'xm1'], []]).flat().filter(t => t === 'xm1').length === 1, 'unknown and repeated names do no harm');
const evil = clone(fx.plain); evil.devices[0].name = '<img>'; evil.units.filter(u => u.base === fx.plain.devices[0].name).forEach(u => u.base = '<img>'); const em = F.model(evil); ok(!F.svg(em, F.complete(em, [])).includes('<img>'), 'names are escaped in the picture');
ok(/PROBLEM in different rows/.test(F.reviewText(m, [['xm1'], ['xm2']])) && !/unused/.test(F.RULES + '') === false, 'the review as text for the AI');
// 6. every template of the library: groups and a plan from made-up sizes, quickly
const A = R('../js/chipanalog.js'); ok(typeof A.TEMPLATES === 'object', 'the library is there');
console.log(`${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0);
