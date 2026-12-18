// Tests of CostPilot's pure cost functions (js/costpilot.js).
//   node tools/test_costpilot.mjs
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const CP = require('../js/costpilot.js');

let failed = 0, passed = 0;
const ok = (cond, name) => { if (cond) passed++; else { failed++; console.error('FAIL  ' + name); } };
const near = (a, b, name, eps = 1e-9) => ok(Math.abs(a - b) <= eps, `${name}: got ${a}, want ${b}`);

// ---------- a small hand-made design ----------
const design = {
  name: 'Test', board: { w: 50, h: 40 }, rules: { layers: 2 },
  lib: { C2040: { name: 'RP2040', value: 'RP2040', lcsc: 'C2040', pins: Array.from({ length: 8 }, (_, i) => ({ num: i + 1, name: 'P' + i })) } },
  components: [
    { ref: 'R1', type: 'resistor', value: '10k', footprint: '0603', lcscPart: 'C25804' },
    { ref: 'R2', type: 'resistor', value: '10k', footprint: '0603', lcscPart: 'C25804' },
    { ref: 'R3', type: 'resistor', value: '10k', footprint: '0402', lcscPart: 'C25744' },   // other footprint: own line
    { ref: 'R4', type: 'resistor', value: '10k', footprint: '0603' },                        // no LCSC number: own line
    { ref: 'R5', type: 'resistor', value: '10k', footprint: '0603', lcscPart: 'C25804', dnp: true },   // do not place: own line
    { ref: 'U1', type: 'part', lcsc: 'C2040', footprint: 'LCSC:C2040' },
  ],
};
const pins = c => c.type === 'part' ? design.lib[c.lcsc].pins : [{ num: '1' }, { num: '2' }];
const lcscOf = c => c.type === 'part' ? design.lib[c.lcsc].lcsc : c.lcscPart || '';

// ---------- BOM grouping ----------
{
  const b = CP.bomLines(design, pins, lcscOf), by = k => b.find(l => l.refs.join(' ') === k);
  ok(b.length === 5, 'bom: 5 lines, got ' + b.length);
  ok(by('R1 R2') && by('R1 R2').qty === 2 && by('R1 R2').lcsc === 'C25804' && by('R1 R2').joints === 4, 'bom: R1 R2 grouped, 2 pieces, 4 joints');
  ok(by('R3') && by('R3').footprint === '0402', 'bom: other footprint is its own line');
  ok(by('R4') && by('R4').lcsc === '', 'bom: no LCSC number is its own line');
  ok(by('R5') && by('R5').dnp === true && by('R1 R2').dnp === false, 'bom: do-not-place part is its own line');
  ok(by('U1') && by('U1').value === 'RP2040' && by('U1').joints === 8 && by('U1').lcsc === 'C2040', 'bom: library part takes value, pins and LCSC from the library');
  ok(new Set(b.map(l => l.key)).size === b.length, 'bom: keys are unique');
}

// ---------- price breaks and the estimate curve ----------
{
  const live = { breaks: [[1, 0.01], [100, 0.005], [1000, 0.002]] };
  near(CP.priceAt(live, 1), 0.01, 'break at 1');
  near(CP.priceAt(live, 99), 0.01, 'break at 99');
  near(CP.priceAt(live, 100), 0.005, 'break at 100');
  near(CP.priceAt(live, 999), 0.005, 'break at 999');
  near(CP.priceAt(live, 5000), 0.002, 'break at 5000');
  near(CP.priceAt({ breaks: [[20, 0.03], [200, 0.02]] }, 5), 0.03, 'below the first break: first break price');
  near(CP.priceAt({ priceRanges: [{ startQuantity: 100, unitPrice: 0.5 }, { startQuantity: 1, unitPrice: 0.9 }] }, 150), 0.5, 'API shape, unsorted');
  const est = { price: 2 };
  near(CP.priceAt(est, 1), 2, 'estimate ×1.0 at 1');
  near(CP.priceAt(est, 10), 2, 'estimate ×1.0 at 10');
  near(CP.priceAt(est, 100), 1.6, 'estimate ×0.8 at 100');
  near(CP.priceAt(est, 1000), 1.2, 'estimate ×0.6 at 1000');
  near(CP.priceAt(est, 10000), 1.0, 'estimate ×0.5 at 10000');
  near(CP.priceAt(est, 1e6), 1.0, 'estimate ×0.5 above 10000');
  near(CP.priceAt(est, Math.sqrt(10 * 100)), 1.8, 'estimate ×0.9 half way between 10 and 100 (log scale)');
  ok(CP.priceAt(null, 10) === null && CP.priceAt({ price: null }, 10) === null && CP.priceAt({}, 10) === null, 'no price → null');
  ok(CP.isEstimate(est) && !CP.isEstimate(live) && !CP.isEstimate(null), 'isEstimate');
}

// ---------- the worked case ----------
// Board 50 × 40 mm = 0.2 dm², 2 layers: setup $2, $0.50 / dm² at 10 boards.
// Parts per board: 2 × 10k (live breaks: $0.01 from 1, $0.005 from 100, $0.002 from 1000), 1 × U1 (Extended, one known
// price $2.00 → estimate curve). Joints: 2 × 2 + 8 = 12. Battery $1.00. Shipping $20, duty 10 %, yield loss 2 %.
// At 10 boards:
//   parts     2 × 0.01 (20 resistors bought → first break) + 1 × 2.00 (10 bought → ×1.0)   = 2.02
//   board     2 / 10 + 0.2 × 0.50                                                          = 0.30
//   assembly  (8 setup + 1.50 stencil + 3 × 1 Extended part) / 10 + 12 × 0.0017            = 1.2704
//   extras    battery                                                                      = 1.00
//   shipping  20 / 10                                                                      = 2.00
//   sum                                                                                    = 6.5904
//   duty      10 % of 6.5904                                                               = 0.65904
//   unit      (6.5904 + 0.65904) / (1 − 0.02) = 7.24944 / 0.98                             = 7.39739
//   order     7.39739 × 10                                                                 = 73.97
const lineR = { key: 'r', refs: ['R1', 'R2'], qty: 2, joints: 4, lcsc: 'C25804', value: '10k', ext: false, price: { breaks: [[1, 0.01], [100, 0.005], [1000, 0.002]] } };
const lineU = { key: 'u', refs: ['U1'], qty: 1, joints: 8, lcsc: 'C2040', value: 'RP2040', ext: true, price: { price: 2 } };
const base = () => ({ qtys: [10, 100, 1000], lines: [{ ...lineR }, { ...lineU }], board: { w: 50, h: 40, layers: 2 },
  assembly: { on: true, setup: 8, stencil: 1.5, joint: 0.0017, extFee: 3, handN: 0, handFee: 0.5 }, extras: [{ name: 'Battery', cost: [1, 1, 1] }], other: { shipping: 20, duty: 10, yieldLoss: 2, margin: 0 } });
{
  const r = CP.compute(base()), c = r.cols[0];
  near(c.parts, 2.02, 'worked: parts'); near(c.board, 0.30, 'worked: board'); near(c.assembly, 1.2704, 'worked: assembly');
  near(c.extras, 1, 'worked: extras'); near(c.shipping, 2, 'worked: shipping'); near(c.duty, 0.65904, 'worked: duty');
  near(c.unit, 7.39739, 'worked: unit', 1e-5); near(c.unit, 7.24944 / 0.98, 'worked: unit exact'); near(c.total, c.unit * 10, 'worked: order total');
  near(c.yieldLoss, c.unit - 7.24944, 'worked: yield loss amount');
  ok(c.sell === null, 'no margin: no selling price');
  ok(r.joints === 12, 'joints counted'); near(r.area, 0.2, 'board area in dm²');
  // pieces bought = quantity per board × boards: 2 × 100 = 200 → $0.005, 2 × 1000 → $0.002; U1 ×0.8 and ×0.6
  near(r.lines[0].unit[1], 0.005, 'R price at 100 boards'); near(r.lines[0].unit[2], 0.002, 'R price at 1000 boards');
  near(r.lines[1].unit[1], 1.6, 'U1 estimate at 100'); near(r.lines[1].unit[2], 1.2, 'U1 estimate at 1000');
  ok(r.lines[0].src[0] === 'live' && r.lines[1].src[0] === 'est', 'price source: live and estimate');
  near(r.cols[1].parts, 2 * 0.005 + 1.6, 'parts at 100');
  // one-time fees are divided by the quantity
  near(r.cols[1].assembly, 12.5 / 100 + 12 * 0.0017, 'assembly at 100'); near(r.cols[2].assembly, 12.5 / 1000 + 12 * 0.0017, 'assembly at 1000');
  near(r.cols[1].shipping, 0.2, 'shipping at 100'); near(r.cols[2].board, 2 / 1000 + 0.2 * 0.35, 'board at 1000 (default $0.35 / dm²)');
  near(c.oneTime, (2 + 12.5 + 20) / 10, 'one-time fees per unit at 10');
  // every column: the breakdown adds up to the unit cost
  for (const x of r.cols) near(x.parts + x.board + x.assembly + x.extras + x.shipping + x.duty + x.yieldLoss, x.unit, 'breakdown adds up at ' + x.qty);
  ok(r.cols[0].unit > r.cols[1].unit && r.cols[1].unit > r.cols[2].unit, 'unit cost falls with quantity');

  // drivers: at the middle quantity, sorted, shares add up to 100 %
  ok(r.mid === 1, 'drivers at the middle quantity');
  near(r.drivers.reduce((s, d) => s + d.share, 0), 1, 'driver shares add up to 100 %');
  ok(r.drivers.every((d, i) => i === 0 || r.drivers[i - 1].value >= d.value), 'drivers sorted by cost');
  ok(r.drivers[0].kind === 'part' && r.drivers[0].key === 'u' && /^U1 RP2040/.test(r.drivers[0].label), 'U1 is the top driver at 100');
  near(r.drivers[0].share, 1.6 / r.cols[1].unit, 'share of U1');
  near(r.driversAt(0).reduce((s, d) => s + d.share, 0), 1, 'driver shares add up at 10');
  ok(r.driversAt(0)[0].kind === 'part' && r.driversAt(0)[1].kind === 'shipping', 'at 10 pieces: U1, then shipping');

  const f = CP.findings(r), code = k => f.find(x => x.code === k);
  ok(code('big-part') && /U1 RP2040 is \d+% of the unit cost at 100 pieces/.test(code('big-part').text), 'finding: one part above 25 %');
  ok(code('one-time') && /at 10 pieces/.test(code('one-time').text), 'finding: one-time fees dominate at 10 pieces: ' + (c.oneTime / c.unit).toFixed(2));
  ok(!code('no-price') && !code('ok'), 'no "no price" finding when all parts have a price');
  ok(code('volume'), 'finding: unit cost from small to large quantity');
}

// per-board quantity × boards picks the break: 2 per board × 50 boards = 100 pieces → the 100+ price
{
  const m = base(); m.qtys = [49, 50, 500];
  const r = CP.compute(m);
  near(r.lines[0].unit[0], 0.01, '2 × 49 = 98 pieces: first break'); near(r.lines[0].unit[1], 0.005, '2 × 50 = 100 pieces: second break'); near(r.lines[0].unit[2], 0.002, '2 × 500 = 1000 pieces: third break');
}

// ---------- overrides win over fetched prices ----------
{
  const m = base(); m.lines[1].override = [null, 1.25, 0];
  const r = CP.compute(m), u = r.lines[1];
  near(u.unit[0], 2, 'no override: fetched price'); near(u.unit[1], 1.25, 'override wins'); near(u.unit[2], 0, 'an override of 0 is a price');
  ok(u.src.join() === 'est,user,user', 'override source is "user": ' + u.src.join());
  near(r.cols[1].parts, 2 * 0.005 + 1.25, 'override in the parts sum');
  ok(r.noPrice.length === 0, 'override 0 is not "no price"');
}

// ---------- Extended fee: once per unique part ----------
{
  const m = base();
  m.lines.push({ key: 'u2', refs: ['U2'], qty: 3, joints: 0, lcsc: 'C2040', value: 'RP2040 (other text)', ext: true, price: { price: 2 } });   // same LCSC part on a second line
  let r = CP.compute(m);
  ok(r.extParts === 1, 'same Extended part on two lines counts once'); near(r.cols[0].extFees, 3, 'one Extended fee');
  m.lines.push({ key: 'q', refs: ['Q1', 'Q2', 'Q3', 'Q4'], qty: 4, joints: 12, lcsc: 'C8545', ext: true, price: { price: 0.02 } });
  r = CP.compute(m);
  ok(r.extParts === 2, 'two unique Extended parts (4 pieces of one count once)'); near(r.cols[0].extFees, 6, 'two Extended fees per order');
  near(r.cols[2].assembly, (8 + 1.5 + 6) / 1000 + 24 * 0.0017, 'Extended fees divided by the quantity');
  ok(CP.findings(r).some(f => f.code === 'extended' && /2 Extended parts add \$6\.00/.test(f.text)), 'finding: Extended parts at small quantity');
  // a part that is not placed costs nothing: no price, no joints, no Extended fee
  m.lines[3].on = false; r = CP.compute(m);
  ok(r.extParts === 1 && r.joints === 12, 'part left out: no fee, no joints'); near(r.lines[3].cost[0], 0, 'part left out: no cost');
  // no assembly at all
  m.assembly.on = false; r = CP.compute(m);
  near(r.cols[0].assembly, 0, 'assembly off'); near(r.cols[0].extFees, 0, 'assembly off: no Extended fee');
}

// ---------- yield loss, duty, margin ----------
{
  const m = base(); m.other = { shipping: 0, duty: 0, yieldLoss: 0, margin: 0 };
  const plain = CP.compute(m).cols[1].unit;
  m.other.yieldLoss = 20; near(CP.compute(m).cols[1].unit, plain / 0.8, 'yield loss 20 %: divide by 0.8');
  m.other.duty = 25; near(CP.compute(m).cols[1].unit, plain * 1.25 / 0.8, 'duty 25 % then yield loss');
  m.other.margin = 50; near(CP.compute(m).cols[1].sell, 2 * plain * 1.25 / 0.8, 'margin 50 %: selling price is twice the cost');
  m.other = { shipping: 20, duty: 0, yieldLoss: 0, margin: 0 }; near(CP.compute(m).cols[0].unit - CP.compute({ ...m, other: { ...m.other, shipping: 0 } }).cols[0].unit, 2, 'shipping per order divided by 10');
}

// ---------- board: defaults and typed figures ----------
{
  ok(CP.boardDefaults(2, 10).setup === 2 && CP.boardDefaults(4, 10).setup === 7, 'board setup defaults: $2 and $7');
  near(CP.boardDefaults(2, 10).rate, 0.5, 'board $ / dm² at 10'); near(CP.boardDefaults(2, 100).rate, 0.45, 'at 100'); near(CP.boardDefaults(4, 1000).rate, 0.8, '4 layers at 1000');
  const m = base(); m.board = { w: 100, h: 100, layers: 4, setup: 30, rate: [null, 2, null] };
  const r = CP.compute(m);
  near(r.cols[0].board, 30 / 10 + 1 * 1.5, 'typed setup, default rate'); near(r.cols[1].board, 30 / 100 + 2, 'typed rate');
  m.board = { w: 0, h: 0 }; near(CP.compute(m).cols[0].board, 0, 'no board: $0');
  delete m.board; near(CP.compute(m).cols[0].board, 0, 'board missing: $0');
  ok(CP.boardOf({ board: { w: 30, h: 20 } }).layers === 2 && CP.boardOf({}).w === 0 && CP.boardOf(null).h === 0, 'boardOf: defaults');
  const multi = { board: { w: 9, h: 9 }, rules: { layers: 2 }, activePcb: 1, pcbs: [{ board: { w: 60, h: 30 }, rules: { layers: 4 } }, {}] };
  ok(CP.boardOf(multi).w === 60 && CP.boardOf(multi).layers === 4, 'boardOf: PCB 1 is the main board');
}

// ---------- parts with no price ----------
{
  const m = base(); m.lines.push({ key: 'x', refs: ['J1'], qty: 1, joints: 4, lcsc: '', value: 'Header' }, { key: 'y', refs: ['D1'], qty: 1, joints: 2, lcsc: 'C2286', price: { price: null } });
  const r = CP.compute(m);
  ok(r.noPrice.length === 2 && r.lines[2].src[0] === 'none' && r.lines[2].unit[0] === null, 'two parts with no price');
  near(r.cols[0].parts, 2.02, 'no price counts as 0');
  ok(CP.findings(r).some(f => f.code === 'no-price' && /^2 parts have no price \(J1, D1\)/.test(f.text)), 'finding: N parts have no price');
}

// ---------- from the design to the result, and the CSV ----------
{
  const lines = CP.bomLines(design, pins, lcscOf).map(l => ({ ...l, on: !l.dnp, price: l.lcsc ? { price: 0.1 } : null }));
  const r = CP.compute({ qtys: [10, 100, 1000], lines, board: CP.boardOf(design) });
  ok(r.joints === 2 * 4 + 8 && r.noPrice.length === 1, 'design: joints of the placed parts, one line with no price');
  const csv = CP.csv(r, 'Test'), rows = csv.trim().split('\n');
  ok(/^"CostPilot: Test","10 pieces","100 pieces","1000 pieces"$/.test(rows[0]) && rows.some(x => x.startsWith('"Cost per unit",')) && rows.some(x => x.startsWith('"R1 R2","10k","0603","C25804"')), 'csv: head, totals and part lines');
}

// ---------- empty design ----------
{
  ok(CP.bomLines({ components: [] }, pins, lcscOf).length === 0 && CP.bomLines({}, pins, lcscOf).length === 0 && CP.bomLines(null).length === 0, 'empty design: no lines');
  for (const m of [{}, undefined, { lines: [], qtys: [10, 100, 1000] }]) {
    const r = CP.compute(m);
    ok(r.empty && r.cols.length === 3 && r.cols.every(c => isFinite(c.unit) && c.parts === 0 && c.board === 0), 'empty model: finite numbers, no parts, no board');
    ok(CP.findings(r).length === 0, 'empty model: no findings');
  }
  ok(typeof CP.csv(CP.compute({}), '') === 'string', 'empty model: CSV does not throw');
}

// ---------- the workspace: open() on a fake page (no browser): must not throw ----------
{
  const el = () => { const e = { innerHTML: '', textContent: '', value: '', style: {}, dataset: {}, disabled: false, addEventListener() { }, querySelector: () => el(), querySelectorAll: () => [], closest: () => null, contains: () => false }; return e; };
  let saved = null;
  const P = { esc: s => String(s == null ? '' : s), design: () => design, pins, settings: () => ({ prices: { C25804: { breaks: [[1, 0.01]], ext: false }, C2040: { price: 2, ext: true } }, pricesDate: '2026-01-01' }),
    saveSettings: (id, v) => { saved = v; return true; }, toast() { }, download() { }, bars: () => '', COLORS: ['#111', '#222'], money: x => '$' + x };
  let root = el(), close;
  try { close = CP.open(root, P); ok(typeof close === 'function', 'open: returns a close function'); close(); } catch (e) { ok(false, 'open: threw ' + (e.stack || e)); }
  root = el(); const main = el(); root.querySelector = s => s === '#cpMain' ? main : el();
  try { CP.open(root, { ...P, design: () => ({ components: [] }) })(); ok(/Add parts to the design first/.test(main.innerHTML), 'open: empty design shows a message'); } catch (e) { ok(false, 'open on an empty design threw ' + (e.stack || e)); }
  ok(saved === null, 'open + close without a change does not save');
}

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
