// The GDS reader of ChipPilot's layout viewer: a small file is written here, read back and checked.   node tools/test_gdsview.mjs
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const G = require('../js/gdsview.js');
let pass = 0, fail = 0;
const ok = (c, what) => { if (c) pass++; else { fail++; console.log('FAIL', what); } };
// ----- a GDS writer, just enough for the test -----
const recs = [];
const rec = (type, dt, bytes = []) => { const len = 4 + bytes.length + (bytes.length & 1); recs.push(len >> 8, len & 255, type, dt, ...bytes, ...(bytes.length & 1 ? [0] : [])); };
const i2 = (...v) => v.flatMap(x => [(x >> 8) & 255, x & 255]);
const i4 = (...v) => v.flatMap(x => [(x >>> 24) & 255, (x >>> 16) & 255, (x >>> 8) & 255, x & 255]);
const txt = s => [...Buffer.from(s, 'latin1')];
function r8(x) {
  if (!x) return [0, 0, 0, 0, 0, 0, 0, 0];
  const sign = x < 0 ? 0x80 : 0; x = Math.abs(x); let e = 64;
  while (x >= 1) { x /= 16; e++; } while (x < 1 / 16) { x *= 16; e--; }
  const out = [sign | e]; for (let i = 0; i < 7; i++) { x *= 256; const b = Math.floor(x); out.push(b); x -= b; } return out;
}
rec(0x00, 2, i2(600)); rec(0x01, 2, i2(...Array(12).fill(0))); rec(0x02, 6, txt('lib')); rec(0x03, 5, [...r8(0.001), ...r8(1e-9)]);
// cell "inv": a 100 x 200 box on met1 and a path on met2
rec(0x05, 2, i2(...Array(12).fill(0))); rec(0x06, 6, txt('inv'));
rec(0x08, 0); rec(0x0d, 2, i2(68)); rec(0x0e, 2, i2(20)); rec(0x10, 3, i4(0, 0, 100, 0, 100, 200, 0, 200, 0, 0)); rec(0x11, 0);
rec(0x09, 0); rec(0x0d, 2, i2(69)); rec(0x0e, 2, i2(20)); rec(0x0f, 3, i4(20)); rec(0x10, 3, i4(0, 100, 100, 100)); rec(0x11, 0);
rec(0x07, 0);
// cell "top": inv at (1000, 0); inv rotated 90° at (0, 1000); inv mirrored at (0, -1000); a 3 x 2 array at (5000, 5000) with pitch 300 / 400
rec(0x05, 2, i2(...Array(12).fill(0))); rec(0x06, 6, txt('top'));
rec(0x0a, 0); rec(0x12, 6, txt('inv')); rec(0x10, 3, i4(1000, 0)); rec(0x11, 0);
rec(0x0a, 0); rec(0x12, 6, txt('inv')); rec(0x1a, 1, i2(0)); rec(0x1c, 5, r8(90)); rec(0x10, 3, i4(0, 1000)); rec(0x11, 0);
rec(0x0a, 0); rec(0x12, 6, txt('inv')); rec(0x1a, 1, i2(0x8000)); rec(0x10, 3, i4(0, -1000)); rec(0x11, 0);
rec(0x0b, 0); rec(0x12, 6, txt('inv')); rec(0x13, 2, i2(3, 2)); rec(0x10, 3, i4(5000, 5000, 5900, 5000, 5000, 5800)); rec(0x11, 0);
const cut = recs.length;
rec(0x08, 0); rec(0x0d, 2, i2(235)); rec(0x0e, 2, i2(4)); rec(0x10, 3, i4(-500, -1500, 6000, -1500, 6000, 6000, -500, 6000, -500, -1500)); rec(0x11, 0);
rec(0x07, 0); rec(0x04, 0);
const g = G.parse(new Uint8Array(recs).buffer);
ok(Math.abs(G.real8(new DataView(new Uint8Array(r8(90)).buffer), 0) - 90) < 1e-9 && Math.abs(G.real8(new DataView(new Uint8Array(r8(-0.001)).buffer), 0) + 0.001) < 1e-12, 'GDS reals');
ok(g.cells.size === 2 && g.top === 'top', 'cells and top: ' + g.top);
ok(Math.abs(g.dbu - 0.001) < 1e-12, 'database unit ' + g.dbu);
ok(JSON.stringify(g.layers) === '["68/20","69/20","235/4"]', 'layers ' + JSON.stringify(g.layers));
const inv = g.cells.get('inv'), top = g.cells.get('top');
ok(JSON.stringify(inv.bbox) === '[-10,0,110,200]', 'cell box (the path is 20 wide) ' + inv.bbox);
ok(inv.paths.get('69/20')[0].w === 20 && inv.shapes.get('68/20')[0].length === 10, 'shapes and paths');
ok(top.refs.length === 4 && top.refs[3].cols === 3 && top.refs[3].rows === 2 && top.refs[3].dx[0] === 300 && top.refs[3].dy[1] === 400, 'array pitch');
ok(g.instances === 9, 'instances ' + g.instances);
// rotation by 90°: (100, 200) → (−200, 100); mirror: y → −y
const m90 = G.matrix(top.refs[1]), mm = G.matrix(top.refs[2]);
ok(m90[0] * 100 + m90[2] * 200 === -200 && m90[1] * 100 + m90[3] * 200 === 100, 'rotate 90');
ok(mm[0] * 100 + mm[2] * 200 === 100 && mm[1] * 100 + mm[3] * 200 === -200, 'mirror');
ok(JSON.stringify(top.bbox) === '[-500,-1500,6000,6000]', 'top box ' + top.bbox);
// without the outline the box comes from the references: rotated copy reaches x = −200, mirrored reaches y = −1200, the array reaches (5700, 5600)
const g2 = G.parse(new Uint8Array([...recs.slice(0, cut), 0, 4, 7, 0, 0, 4, 4, 0]).buffer);
ok(JSON.stringify(g2.cells.get('top').bbox) === '[-200,-1200,5710,5600]', 'box from references ' + g2.cells.get('top').bbox);
ok(G.parse(new Uint8Array(recs.slice(0, cut + 9)).buffer).cells.size === 2, 'a cut-off file keeps what was read');
ok(G.parse(new ArrayBuffer(0)).top === '' && G.parse(new Uint8Array([0, 6, 0, 2, 2, 88]).buffer).cells.size === 0, 'empty and header-only files');
// layer names by process
ok(G.techOf(['8/0', '10/0', '134/0']) === 'sg13' && G.techOf(['67/20', '68/20']) === 'sky130' && G.techOf(['1/0', '2/0']) === '', 'the process of a file');
ok(G.layerInfo('134/0', 0, 'sg13')[0] === 'TopMetal2' && G.layerInfo('8/22', 0, 'sg13')[0] === 'Metal1 fill' && G.layerInfo('8/22', 0, 'sg13')[2] === 0 && G.layerInfo('10/2', 0, 'sg13')[0] === 'Metal2 pin', 'IHP layers, fill and pins');
ok(G.layerInfo('68/20', 0, 'sky130')[0] === 'met1' && G.layerInfo('68/16', 0, 'sky130')[0] === 'met1 pin' && G.layerInfo('3/0', 2, '')[2] === 1, 'sky130 layers; unknown files show every layer');
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
