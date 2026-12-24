// The export to Cadence Virtuoso: runs both SKILL scripts in a small interpreter against an imitation of the database.
// It proves that the scripts are well formed, use only the functions listed here, and connect what they should. It is not Virtuoso.
//   node tools/test_chipvirtuoso.mjs [folder for the files]
import { createRequire } from 'node:module';
import fs from 'node:fs'; import path from 'node:path';
const R = createRequire(import.meta.url), V = R('../js/chipvirtuoso.js'), F = R('../js/chipfloor.js');
let passed = 0, failed = 0; const ok = (c, w) => { if (c) passed++; else { failed++; console.log('  FAIL ' + w); } };
function parse(src) {
  const T = []; let i = 0, line = 1;
  while (i < src.length) { const c = src[i]; if (c === '\n') line++; if (/\s/.test(c)) i++; else if (c === ';') while (i < src.length && src[i] !== '\n') i++; else if (c === '(' || c === ')') { T.push(c); i++; } else if (c === '"') { let s = ''; i++; while (src[i] !== '"') { if (i >= src.length) throw new Error('open string, line ' + line); if (src[i] === '\\') { i++; s += src[i] === 'n' ? '\n' : src[i]; } else s += src[i]; i++; } i++; T.push({ s }); } else { const m = /^[^\s();"]+/.exec(src.slice(i))[0]; i += m.length; T.push(/^-?\d+(\.\d+)?$/.test(m) ? +m : { y: m }); } }
  const read = () => { const t = T.shift(); if (t === undefined) throw new Error('a bracket is missing'); if (t !== '(') { if (t === ')') throw new Error('a bracket too many'); return t; } const l = []; while (T[0] !== ')') l.push(read()); T.shift(); return l; };
  const out = []; while (T.length) out.push(read()); return out;
}
class Stop extends Error { }
function run(src, db) {
  const G = { t: true, nil: null }, out = [], nil = v => v === null || v === undefined || v === false || (Array.isArray(v) && !v.length), eq = (a, b) => JSON.stringify(nil(a) ? null : a) === JSON.stringify(nil(b) ? null : b), arr = v => nil(v) ? [] : v, fmt = (f, a) => { let k = 0; return f.replace(/%[sd]/g, () => a[k++]); };
  const fn = Object.assign({ list: (...a) => a, car: l => arr(l)[0] ?? null, cadr: l => arr(l)[1] ?? null, cdr: l => arr(l).slice(1), cddr: l => arr(l).slice(2), nth: (n, l) => arr(l)[n] ?? null, cons: (a, l) => [a, ...arr(l)], reverse: l => arr(l).slice().reverse(), length: l => arr(l).length, plus: (...a) => a.reduce((s, x) => s + x, 0), difference: (a, b) => a - b, quotient: (a, b) => a / b, lessp: (a, b) => a < b, equal: eq, null: nil, member: (x, l) => arr(l).some(q => eq(q, x)), assoc: (k, l) => arr(l).find(q => eq(q[0], k)) ?? null, upperCase: s => s.toUpperCase(), strcat: (...a) => a.join(''), printf: (f, ...a) => { out.push(fmt(f, a)); return true; }, error: (f, ...a) => { throw new Stop(fmt(f, a)); }, mapcar: (f, l) => arr(l).map(x => f(x)) }, db);
  const ev = (x, E) => {
    if (typeof x !== 'object' || x === null) return x; if ('s' in x && !Array.isArray(x)) return x.s; if ('y' in x && !Array.isArray(x)) { for (let e = E; e; e = e.up) if (x.y in e.v) return e.v[x.y]; if (x.y in G) return G[x.y]; throw new Error('unbound variable ' + x.y); }
    const h = x[0].y, seq = (l, e) => { let r = null; for (const q of l) r = ev(q, e); return r; }, scope = v => ({ v, up: E }), fun = (args, body) => (...a) => { if (a.length !== args.length) throw new Error('wrong number of arguments'); return seq(body, { v: Object.fromEntries(args.map((q, i) => [q.y, a[i]])), up: null }); };
    switch (h) {
      case 'setq': { const v = ev(x[2], E); if (x.length !== 3) throw new Error('setq'); for (let e = E; e; e = e.up) if (x[1].y in e.v) return e.v[x[1].y] = v; return G[x[1].y] = v; }
      case 'defun': fn[x[1].y] = fun(x[2], x.slice(3)); return true;
      case 'lambda': return fun(x[1], x.slice(2));
      case 'let': return seq(x.slice(2), scope(Object.fromEntries(x[1].map(q => [q.y, null]))));
      case 'if': if (x.length > 4) throw new Error('if takes one form each'); return nil(ev(x[1], E)) ? x[3] ? ev(x[3], E) : null : ev(x[2], E);
      case 'when': return nil(ev(x[1], E)) ? null : seq(x.slice(2), E); case 'unless': return nil(ev(x[1], E)) ? seq(x.slice(2), E) : null; case 'progn': return seq(x.slice(1), E);
      case 'and': { let r = true; for (const q of x.slice(1)) { r = ev(q, E); if (nil(r)) return null; } return r; }
      case 'cond': for (const [c, ...b] of x.slice(1)) if (!nil(ev(c, E))) return seq(b, E); return null;
      case 'foreach': { const l = arr(ev(x[2], E)), e = scope({ [x[1].y]: null }); for (const q of l) { e.v[x[1].y] = q; seq(x.slice(3), e); } return l; }
      case 'dbGetq': { const o = ev(x[1], E); if (!o || !(x[2].y in o)) throw new Error('no attribute ' + x[2].y); return o[x[2].y]; }
    }
    if (!fn[h]) throw new Error('unknown function ' + h); return fn[h](...x.slice(1).map(q => ev(q, E)));
  };
  let err = null; try { for (const q of parse(src)) ev(q, null); } catch (e) { if (!(e instanceof Stop)) throw e; err = e.message; } return { out: out.join(''), err };
}
// the imitation: a PDK library with symbols and layouts, one library of the user
function database(cells, have = []) {
  const made = [], T = { nmos: ['D', 'G', 'S', 'B'], pmos: ['D', 'G', 'S', 'B'], rppd: ['PLUS', 'MINUS', 'B'], cmim: ['PLUS', 'MINUS'], ipin: [], opin: [], iopin: [] }, near = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-9;
  const master = c => ({ cell: c, terminals: T[c].map((name, i) => ({ name, pins: [{ fig: { bBox: [[i % 2 ? .4 : -.5, i * .25 - .05], [i % 2 ? .5 : -.4, i * .25 + .05]] } }] })) }), mv = (b, [x, y]) => b.map(p => [p[0] + x, p[1] + y]);
  const inst = (cv, m, name, at, box) => { const o = { name, master: m, props: {}, bBox: mv(box, at), transform: at, conns: {} }; cv.insts.push(o); return o; };
  return { made, near, fn: {
    ddGetObj: (l, c, v) => c === undefined || c === null ? ['MYLIB', 'PDK'].includes(l) : l === 'PDK' ? cells.includes(c) : have.includes(c + '/' + v), dbOpenCellViewByType: (l, c, v, t, m) => { if (l !== 'MYLIB') return master(c); if (m !== 'w') throw new Error('mode'); const cv = { cell: c, view: v, type: t, insts: [], wires: [], labels: [], pins: [], rects: [], nets: {} }; made.push(cv); return cv; },
    dbCreateInst: (cv, m, n, at) => inst(cv, m, n, at, [[-.5, -.5], [.5, 1]]), dbReplaceProp: (o, n, t, v) => { if (t !== 'string' || typeof v !== 'string') throw new Error('property'); o.props[n] = v; return true; }, dbTransformBBox: mv,
    dbCreateParamInstByMasterName: (cv, l, c, v, n, at, r, k, p) => { const o = inst(cv, master(c), n, at, [[-1, -2], [5, 6]]); for (const [a, t, b] of p) { if (t !== 'string') throw new Error('type'); o.props[a] = b; } return o; }, dbMoveFig: (o, cv, [[x, y]]) => { o.bBox = mv(o.bBox, [x, y]); return o; },
    schCreateWire: (cv, a, b, pts, sx, sy, w) => { const q = { pts }; cv.wires.push(q); return [q]; }, schCreateWireLabel: (cv, w, at, text, just, rot, font, h, alias) => { cv.labels.push({ w, at, text }); return {}; }, schCreatePin: (cv, m, name, dir, off, at, r) => { cv.pins.push({ name, dir, m: m.cell }); return {}; }, schCheck: () => true, dbSave: cv => cv.saved = true,
    dbMakeNet: (cv, n) => cv.nets[n] = cv.nets[n] || { name: n, term: null }, dbCreateConnByName: (n, o, t) => { o.conns[t] = n.name; return {}; }, dbCreateTerm: (n, name, dir) => n.term = { name, dir }, dbCreateRect: (cv, lay, box) => { const r = { lay, box }; cv.rects.push(r); return r; }, dbCreatePin: (n, f) => { n.pin = f; return {}; } } };
}
const T2 = D => { const o = D.fn.dbOpenCellViewByType, mos = { nch: 'nmos', pch: 'pmos' }; D.fn.dbOpenCellViewByType = (l, c, v, t, m) => { if (!mos[c]) return o(l, c, v, t, m); const q = o(l, mos[c], v, t, m); q.cell = c; return q; }; };
const fx = JSON.parse(fs.readFileSync(new URL('./fixtures/floor-ota.json', import.meta.url))).split, m = F.model(fx), rows = F.complete(m, fx.rows), place = F.place(m, rows), PM = { w: 'w', l: 'l', fingers: 'ng', mult: 'm' };
const x = { top: 'ota_5t', pins: fx.pins, digital: { inp: 'input', out: 'output' }, cdl: '.SUBCKT ota_5t\n.ENDS\n', process: 'test', clean: true, devices: fx.devices.map(d => Object.assign({}, d, { cell: d.type, param: PM })).concat([{ name: 'xr1', kind: 'rppd', type: 'res', nets: { a: 'out', b: 'nz', bn: 'vss' }, w: 1e-6, l: 1e-5, b: 3, m: 1, cell: 'rppd', param: { w: 'w', l: 'l', bends: 'b' } }, { name: 'xc1', kind: 'cap_cmim', type: 'cap', nets: { plus: 'nz', minus: 'x' }, w: 7e-6, l: 7e-6, m: 4, cell: 'cmim', param: { w: 'w', l: 'l', mult: 'm' } }]) };
const o = { lib: 'MYLIB', pdk: 'PDK' }, files = V.files(x, o, { place, gds: new Uint8Array([1]), lef: new Uint8Array([2]) }), get = n => files.find(f => f.name === n).data;
ok(files.map(f => f.name).join() === 'README.txt,ota_5t_schematic.il,ota_5t.cdl,ota_5t.gds,ota_5t.lef,ota_5t_floorplan.il,spectre/ota_5t.scs,spectre/ota_5t_tb.scs,calibre/drc.svrf,calibre/lvs.svrf,calibre/run.sh', 'the files: ' + files.map(f => f.name));
{ // Spectre and Calibre: every device once, with its nets in the order drain gate source bulk, and the kit's names
  const get = n => files.find(f => f.name === n).data, scs = get('spectre/ota_5t.scs'), lines = scs.split('\n').filter(l => /^    \S+ \(/.test(l));
  ok(lines.length === x.devices.length && /^subckt ota_5t \(/m.test(scs) && /^ends ota_5t$/m.test(scs), 'Spectre: one line per device: ' + lines.length);
  const d = x.devices.find(q => q.type === 'nmos' || q.type === 'pmos'), l = lines.find(q => q.trim().startsWith(d.name + ' ('));
  ok(l && l.includes(`(${d.nets.d} ${d.nets.g} ${d.nets.s} ${d.nets.b})`) && l.includes(' ' + (d.cell || d.kind) + ' '), 'Spectre: drain, gate, source, bulk and the cell: ' + l);
  ok(/include ".+" section=tt/.test(get('spectre/ota_5t_tb.scs')) && /DUT \(.*\) ota_5t/.test(get('spectre/ota_5t_tb.scs')), 'Spectre: a first test');
  ok(/LAYOUT PATH "\.\.\/ota_5t\.gds"/.test(get('calibre/drc.svrf')) && /SOURCE PATH "\.\.\/ota_5t\.cdl"/.test(get('calibre/lvs.svrf')) && /INCLUDE "/.test(get('calibre/lvs.svrf')), 'Calibre: layout, netlist and the rule file');
  const f2 = V.files(x, { lib: 'L', pdk: 'P', models: '/k/m.scs', section: 'ss', drcRules: '/k/drc', lvsRules: '/k/lvs' }, { gds: new Uint8Array(1) }), g2 = n => f2.find(f => f.name === n).data;
  ok(/include "\/k\/m\.scs" section=ss/.test(g2('spectre/ota_5t_tb.scs')) && /INCLUDE "\/k\/drc"/.test(g2('calibre/drc.svrf')) && !/Still to fill in/.test(g2('README.txt')), 'the paths of the kit are used');
  let bad = ''; try { V.files(x, { lib: 'L', pdk: 'P', drcRules: '/k/x"; rm' }, { gds: new Uint8Array(1) }); } catch (e) { bad = e.message; } ok(/cannot be used/.test(bad), 'a path cannot break out of its quotes');
  ok(!V.files(x, { lib: 'L', pdk: 'P' }, {}).some(f => f.name.startsWith('calibre/')), 'no Calibre files without a layout');
}
// the schematic: every terminal has a wire that starts on it and carries the right name
const all = ['nmos', 'pmos', 'rppd', 'cmim'], A = database(all), ra = run(get('ota_5t_schematic.il'), A.fn), sch = A.made[0];
ok(!ra.err && sch.view === 'schematic' && sch.saved && sch.insts.length === x.devices.length && / 0 warnings/.test(ra.out), 'schematic made: ' + (ra.err || ra.out));
const wantPin = { a: 'PLUS', b: 'MINUS', bn: 'B', plus: 'PLUS', minus: 'MINUS' }; let bad = [];
for (const d of x.devices) { const i = sch.insts.find(q => q.name === d.name); for (const [p, net] of Object.entries(d.nets)) { const name = d.type === 'res' || d.type === 'cap' ? wantPin[p] : p.toUpperCase(), k = i.master.terminals.findIndex(t => t.name === name), b = i.master.terminals[k].pins[0].fig.bBox, c = [(b[0][0] + b[1][0]) / 2 + i.transform[0], (b[0][1] + b[1][1]) / 2 + i.transform[1]], w = sch.wires.find(q => A.near(q.pts[0], c)), l = w && sch.labels.find(q => q.w === w); if (!l || l.text !== net || !A.near(l.at, w.pts[1])) bad.push(d.name + '.' + p); } }
ok(!bad.length, 'every terminal carries its net: ' + bad);
const ends = sch.wires.flatMap(w => w.pts.map(p => p.map(v => v.toFixed(3)).join())); ok(new Set(ends).size === ends.length, 'no two wire ends touch');
ok(JSON.stringify(sch.insts.find(i => i.name === 'xr1').props) === '{"w":"1u","l":"10u","b":"3"}' && sch.insts.find(i => i.name === 'xc1').props.m === '4' && sch.insts.find(i => i.name === 'xm5').props.m === '10', 'parameters: ' + JSON.stringify(sch.insts.find(i => i.name === 'xm5').props));
ok(sch.pins.map(p => p.name + ':' + p.m).join() === 'inp:ipin,inn:iopin,out:opin,vdd:iopin,vss:iopin,ibias:iopin', 'pins with their direction');
// the floor plan
const B = database(all), rb = run(get('ota_5t_floorplan.il'), B.fn), fpv = B.made[0]; ok(!rb.err && fpv.view === 'floorplan' && fpv.saved && / 0 warnings/.test(rb.out) && fpv.insts.length === place.boxes.length, 'floor plan made: ' + (rb.err || rb.out));
bad = place.boxes.filter((b, k) => { const i = fpv.insts[k], c = [(i.bBox[0][0] + i.bBox[1][0]) / 2, (i.bBox[0][1] + i.bBox[1][1]) / 2]; return Math.abs(c[0] - (b.x + b.w / 2 - place.ox)) > 1e-3 || Math.abs(c[1] - (b.y + b.h / 2 - place.oy)) > 1e-3; }); ok(!bad.length, 'every device stands in its place');
ok(place.boxes.every((b, k) => Object.entries(m.dev.get(b.base).nets).every(([p, n]) => fpv.insts[k].conns[p.toUpperCase()] === (b.dummy ? m.dev.get(b.base).nets.b : n))), 'every device has its nets, the unused ones only their body');
ok(new Set(fpv.insts.map(i => i.name)).size === fpv.insts.length && fpv.insts.every(i => i.props.m === '1'), 'every unit is a cell of its own');
const info = fpv.nets.out.pin.box; ok(Object.values(fpv.nets).filter(n => n.pin).length === fx.pins.length && info[0][1] === 0 && info[1][1] === 1 && fpv.nets.inp.term.dir === 'input', 'pins on the lower edge: ' + JSON.stringify(info));
// it stops before it changes anything
for (const [name, cells, have, re] of [['an existing schematic', all, ['ota_5t/schematic'], /there already/], ['a missing symbol', ['nmos'], [], /no symbol/]]) { const D = database(cells, have), r = run(get('ota_5t_schematic.il'), D.fn); ok(re.test(r.err) && !D.made.length, name + ' stops it: ' + r.err); }
{ const D = database(all, ['ota_5t/floorplan']), r = run(get('ota_5t_floorplan.il'), D.fn); ok(/there already/.test(r.err) && !D.made.length, 'an existing floor plan stops it'); const E = database(all, ['ota_5t/layout']); ok(!run(get('ota_5t_floorplan.il'), E.fn).err, 'the finished layout is another view'); }
{ const y = Object.assign({}, x, { devices: [Object.assign({}, x.devices[0], { nets: Object.assign({}, x.devices[0].nets, { extra: 'foo' }) })] }), D = database(all), r = run(V.schematic(y, o), D.fn); ok(/net foo found no terminal/.test(r.out) && / 1 warnings/.test(r.out), 'a net without a terminal is reported'); }
for (const l of ['', 'my lib', 'a"b', '../x']) { let e = ''; try { V.files(x, { lib: l, pdk: 'PDK' }); } catch (q) { e = q.message; } ok(/library/i.test(e), 'a library name that is none is refused: ' + l); }
{ const D = database(['nch', 'pch', 'rppd', 'cmim']), f = V.files(x, Object.assign({ map: { [x.devices[0].kind]: { cell: 'pch', fingers: 'nf' }, [x.devices.find(d => d.type === 'nmos').kind]: { cell: 'nch', w: 'wtot', fingers: 'nf', mult: '' } } }, o)); T2(D); const r = run(f.find(q => /schematic/.test(q.name)).data, D.fn), i = D.made[0] && D.made[0].insts.find(q => q.name === 'xm5'); ok(!r.err && i && i.master.cell === 'nch' && JSON.stringify(i.props) === '{"wtot":"2u","l":"1u","nf":"1"}' && /xm5: 10 in parallel are not set/.test(r.out), 'the names of another PDK: ' + (r.err || JSON.stringify(i && i.props))); }
ok(/strmin -library MYLIB -strmFile ota_5t.gds/.test(get('README.txt')) && /not inside Virtuoso/.test(get('README.txt')) && /no finished layout/.test(V.files(x, o)[0].data), 'the README has the steps and says what was not tested');
if (process.argv[2]) for (const f of files) { fs.mkdirSync(process.argv[2], { recursive: true }); fs.writeFileSync(path.join(process.argv[2], f.name), f.data); }
console.log(`${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0);
