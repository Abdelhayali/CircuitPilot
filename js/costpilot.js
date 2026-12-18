'use strict';
// CostPilot: product costing. Cost per unit at three quantities (10 / 100 / 1000 by default) and which part drives it.
// How the cost of ONE unit is computed for a quantity of N boards:
//   parts     Σ (quantity per board × unit price). The unit price is, in this order: the number the user typed, the
//             live JLCPCB price break for (quantity per board × N) pieces, or an estimate from one known price with a
//             volume curve (×1.0 up to 10 pieces bought, ×0.8 at 100, ×0.6 at 1000, ×0.5 from 10000; marked "≈").
//   board     (setup + area in dm² × N × price per dm²) / N. An estimate with editable figures, not a quote.
//   assembly  (setup + stencil + fee × unique Extended parts) / N + solder joints × price per joint + hand-soldered parts.
//   extras    case, battery, cable, packaging: typed per unit.
//   shipping  shipping per order / N.          duty = duty % × (all of the above).
//   unit cost (all of the above + duty) / (1 − yield loss).   selling price = unit cost / (1 − margin).
// The calculation is in pure functions (bomLines, priceAt, compute, findings: tested by tools/test_costpilot.mjs);
// only open() touches the page. Settings live in the design: P.settings('cost').
const CostPilot = (() => {
  const CURVE = [[10, 1], [100, 0.8], [1000, 0.6], [10000, 0.5]];   // pieces bought → factor on the one known price
  const BOARD = {   // prototype fab, 1.6 mm FR-4: setup per order + price per dm² by number of boards
    2: { setup: 2, rate: [[10, 0.5], [100, 0.45], [1000, 0.35], [10000, 0.3]] },
    4: { setup: 7, rate: [[10, 1.5], [100, 1.1], [1000, 0.8], [10000, 0.7]] } };
  const ASM = { on: true, setup: 8, stencil: 1.5, joint: 0.0017, extFee: 3, handN: 0, handFee: 0.5 };
  const OTHER = { shipping: 20, duty: 0, yieldLoss: 2, margin: 0 };
  const QTYS = [10, 100, 1000];
  const num = (v, d = 0) => { const n = typeof v === 'string' && v.trim() === '' ? NaN : +v; return v != null && isFinite(n) && n >= 0 ? n : d; };
  const has = v => v != null && v !== '' && isFinite(+v) && +v >= 0;
  // points [[x, y], ...] sorted by x: y at x, straight lines on log10(x), flat outside
  function interp(pts, x) {
    if (!(x > pts[0][0])) return pts[0][1];
    for (let i = 1; i < pts.length; i++) if (x <= pts[i][0]) { const [x0, y0] = pts[i - 1], [x1, y1] = pts[i], t = (Math.log10(x) - Math.log10(x0)) / (Math.log10(x1) - Math.log10(x0)); return y0 + (y1 - y0) * t; }
    return pts[pts.length - 1][1];
  }
  const boardDefaults = (layers, boards) => { const b = BOARD[+layers >= 4 ? 4 : 2]; return { setup: b.setup, rate: +interp(b.rate, boards).toFixed(3) }; };

  // ---------- BOM ----------
  // one line per value + footprint + LCSC number (parts marked "do not place" in the design get their own line)
  function bomLines(design, pins, lcscOf) {
    const g = new Map(), lib = (design && design.lib) || {};
    for (const c of (design && design.components) || []) {
      if (!c || !c.ref) continue;
      const l = c.type === 'part' ? lib[c.lcsc] || {} : {}, value = String(c.value == null || c.value === '' ? l.value || l.name || '' : c.value), footprint = String(c.footprint || ''), lcsc = String((lcscOf && lcscOf(c)) || '');
      const key = [value, footprint, lcsc].join('|') + (c.dnp ? '|dnp' : '');
      let n = 0; try { n = ((pins && pins(c)) || []).length; } catch (e) { }
      const e = g.get(key) || { key, refs: [], qty: 0, type: c.type || '', value, footprint, lcsc, name: String(l.name || ''), joints: 0, dnp: !!c.dnp };
      e.refs.push(c.ref); e.qty++; e.joints += n; g.set(key, e);
    }
    return [...g.values()];
  }

  // ---------- prices ----------
  // priceInfo: { breaks: [[startQuantity, unitPrice], ...] } (live) or { price } (one known price: estimate curve).
  // Returns the unit price in dollars when `pieces` of the part are bought, or null when nothing is known.
  function breaksOf(info) {
    const raw = (info && (info.breaks || info.priceRanges)) || [];
    return raw.map(b => Array.isArray(b) ? [+b[0], +b[1]] : [+(b.q != null ? b.q : b.startQuantity), +(b.p != null ? b.p : b.unitPrice)]).filter(b => isFinite(b[0]) && isFinite(b[1]) && b[1] >= 0).sort((a, b) => a[0] - b[0]);
  }
  const isEstimate = info => !!info && !breaksOf(info).length && has(info.price);
  function priceAt(info, pieces) {
    if (!info) return null;
    const br = breaksOf(info), n = Math.max(1, +pieces || 1);
    if (br.length) { let p = br[0][1]; for (const b of br) if (b[0] <= n) p = b[1]; return p; }
    return has(info.price) ? +info.price * interp(CURVE, n) : null;
  }

  // ---------- the cost ----------
  // model: { qtys: [3], lines: [{ key, refs, qty, joints, lcsc, label, on, ext, price: priceInfo, override: [3] }],
  //   board: { w, h, layers, setup, rate: [3] } (setup / rate empty → defaults), assembly: { on, setup, stencil, joint,
  //   extFee, handN, handFee }, extras: [{ name, cost: [3] }], other: { shipping, duty, yieldLoss, margin } }
  function compute(model) {
    const m = model || {}, qtys = (m.qtys && m.qtys.length ? m.qtys : QTYS).map(q => Math.max(1, Math.round(num(q, 1))));
    const A = Object.assign({}, ASM, m.assembly || {}), O = Object.assign({}, OTHER, m.other || {}), B = m.board || {};
    const area = num(B.w) * num(B.h) / 10000, layers = +B.layers || 2, loss = Math.min(0.95, num(O.yieldLoss) / 100), margin = Math.min(0.95, num(O.margin) / 100);
    const lines = (m.lines || []).map(l => {
      const on = l.on !== false, qty = num(l.qty, 1), unit = [], src = [], cost = [];
      qtys.forEach((q, i) => {
        const o = l.override && l.override[i], f = has(o) ? null : priceAt(l.price, qty * q);
        unit[i] = has(o) ? +o : f; src[i] = has(o) ? 'user' : f == null ? 'none' : isEstimate(l.price) ? 'est' : 'live'; cost[i] = on ? qty * (unit[i] || 0) : 0;
      });
      return Object.assign({}, l, { on, qty, unit, src, cost });
    });
    const used = lines.filter(l => l.on), joints = used.reduce((s, l) => s + num(l.joints), 0);
    const extLines = used.filter(l => l.ext === true), extParts = [...new Set(extLines.map(l => l.lcsc || l.key))];
    const cols = qtys.map((q, i) => {
      const bd = boardDefaults(layers, q), bSetup = area > 0 ? num(B.setup, bd.setup) : 0, bRate = num(B.rate && B.rate[i], bd.rate);
      const parts = used.reduce((s, l) => s + l.cost[i], 0), board = area > 0 ? bSetup / q + area * bRate : 0;
      const extFees = A.on ? num(A.extFee) * extParts.length : 0, asmOnce = A.on ? num(A.setup) + num(A.stencil) + extFees : 0;
      const assembly = A.on ? asmOnce / q + joints * num(A.joint) + num(A.handN) * num(A.handFee) : 0;
      const items = (m.extras || []).map(x => ({ name: String(x.name || 'Item'), value: num(x.cost && x.cost[i]) }));
      const extras = items.reduce((s, x) => s + x.value, 0), shipping = num(O.shipping) / q;
      const sub = parts + board + assembly + extras + shipping, duty = sub * num(O.duty) / 100, good = sub + duty, unit = good / (1 - loss);
      return { qty: q, parts, board, assembly, extras, shipping, duty, yieldLoss: unit - good, unit, total: unit * q, sell: margin > 0 ? unit / (1 - margin) : null,
        oneTime: bSetup / q + asmOnce / q + shipping, extFees, boardSetup: bSetup, boardRate: bRate, items };
    });
    const driversAt = i => {
      const c = cols[i], d = used.map(l => ({ kind: 'part', key: l.key, label: lineLabel(l), value: l.cost[i] }));
      d.push({ kind: 'board', label: 'Board (PCB)', value: c.board }, { kind: 'assembly', label: 'Assembly', value: c.assembly });
      c.items.forEach(x => d.push({ kind: 'extra', label: x.name, value: x.value }));
      d.push({ kind: 'shipping', label: 'Shipping', value: c.shipping }, { kind: 'duty', label: 'Duty / VAT', value: c.duty }, { kind: 'yield', label: 'Yield loss', value: c.yieldLoss });
      return d.filter(x => x.value > 0).map(x => Object.assign(x, { share: c.unit > 0 ? x.value / c.unit : 0 })).sort((a, b) => b.value - a.value);
    };
    const mid = Math.min(1, cols.length - 1), small = qtys.indexOf(Math.min(...qtys));
    return { qtys, cols, lines, mid, small, joints, area, layers, drivers: driversAt(mid), driversAt,
      extended: extLines.map(l => ({ lcsc: l.lcsc, refs: l.refs || [] })), extParts: extParts.length,
      noPrice: used.filter(l => l.src.some(s => s === 'none')).map(l => ({ key: l.key, refs: l.refs || [] })), empty: !lines.length };
  }
  const refsText = (refs, max = 4) => refs.length > max ? refs.slice(0, max).join(', ') + ' +' + (refs.length - max) : refs.join(', ');
  const lineLabel = l => l.label || (refsText(l.refs || [], 3) + ' ' + (l.value || l.name || '')).trim() || 'Part';
  const pct = x => (x * 100 >= 10 ? Math.round(x * 100) : +(x * 100).toFixed(1)) + '%';
  const usd = x => !isFinite(x) ? '–' : '$' + (Math.abs(x) >= 100 ? x.toFixed(0) : Math.abs(x) >= 1 ? x.toFixed(2) : x.toFixed(3));

  // plain findings from the numbers: [{ level: 'warn' | 'info' | 'good', code, text }]
  function findings(r) {
    const out = []; if (!r || r.empty || !r.cols.length) return out;
    const mid = r.cols[r.mid], sm = r.cols[r.small], big = r.cols[r.qtys.indexOf(Math.max(...r.qtys))];
    if (r.noPrice.length) { const refs = [].concat(...r.noPrice.map(l => l.refs)); out.push({ level: 'warn', code: 'no-price', text: `${r.noPrice.length} ${r.noPrice.length === 1 ? 'part has' : 'parts have'} no price (${refsText(refs, 8)}). They count as $0. Type a price in the parts table.` }); }
    for (const d of r.drivers) if (d.kind === 'part' && d.share > 0.25) out.push({ level: 'warn', code: 'big-part', text: `${d.label} is ${pct(d.share)} of the unit cost at ${mid.qty} pieces. A cheaper part or a better price here changes the result most.` });
    if (sm.extFees > 0 && sm.unit > 0 && sm.extFees / sm.qty / sm.unit >= 0.03) {
      const refs = [].concat(...r.extended.map(l => l.refs));
      out.push({ level: 'warn', code: 'extended', text: `${r.extParts} Extended ${r.extParts === 1 ? 'part adds' : 'parts add'} ${usd(sm.extFees)} to each order (${refsText(refs, 8)}). That is ${usd(sm.extFees / sm.qty)} per unit (${pct(sm.extFees / sm.qty / sm.unit)}) at ${sm.qty} pieces. Basic parts have no such fee.` });
    }
    if (sm.unit > 0 && sm.oneTime / sm.unit > 0.4) out.push({ level: 'warn', code: 'one-time', text: `One-time fees (setup, stencil, Extended parts, shipping) are ${pct(sm.oneTime / sm.unit)} of the unit cost at ${sm.qty} pieces` + (big !== sm && big.unit > 0 ? `, and ${pct(big.oneTime / big.unit)} at ${big.qty} pieces.` : '.') });
    if (big !== sm && sm.unit > 0 && big.unit > 0) out.push({ level: 'info', code: 'volume', text: `The unit cost goes from ${usd(sm.unit)} at ${sm.qty} pieces to ${usd(big.unit)} at ${big.qty} pieces.` });
    if (!out.some(f => f.level === 'warn')) out.push({ level: 'good', code: 'ok', text: 'No single item dominates the cost.' });
    return out;
  }

  // main board of a design: { w, h, layers } (PCB 1 when the design has several boards)
  function boardOf(d) {
    const first = d && d.pcbs && d.pcbs.length && (d.activePcb | 0) !== 0 ? d.pcbs[0] : null, b = (first ? first.board : d && d.board) || {}, r = (first ? first.rules : d && d.rules) || {};
    return { w: num(b.w), h: num(b.h), layers: +r.layers || 2 };
  }
  const csvq = s => '"' + String(s == null ? '' : s).replace(/"/g, '""') + '"';
  function csv(r, name) {
    const f = x => x == null || !isFinite(x) ? '' : String(+(+x).toFixed(4)), rows = [['CostPilot: ' + (name || 'design'), ...r.qtys.map(q => q + ' pieces')]];
    const cat = [['Parts', 'parts'], ['Board (PCB, estimate)', 'board'], ['Assembly', 'assembly'], ['Case and other items', 'extras'], ['Shipping', 'shipping'], ['Duty / VAT', 'duty'], ['Yield loss', 'yieldLoss'], ['Cost per unit', 'unit'], ['Order total', 'total']];
    for (const [t, k] of cat) rows.push([t, ...r.cols.map(c => f(c[k]))]);
    if (r.cols.some(c => c.sell != null)) rows.push(['Selling price per unit', ...r.cols.map(c => f(c.sell))]);
    rows.push([], ['Parts'], ['References', 'Value', 'Footprint', 'LCSC', 'Type', 'Placed', 'Qty per board', ...r.qtys.map(q => 'Unit price at ' + q), ...r.qtys.map(q => 'Price source at ' + q), ...r.qtys.map(q => 'Line cost at ' + q)]);
    const srcName = { user: 'typed', live: 'live', est: 'estimate', none: 'no price' };
    for (const l of r.lines) rows.push([(l.refs || []).join(' '), l.value, l.footprint, l.lcsc, l.ext === true ? 'Extended' : l.ext === false ? 'Basic' : '', l.on ? 'yes' : 'no', l.qty, ...l.unit.map(f), ...l.src.map(s => srcName[s]), ...l.cost.map(f)]);
    rows.push([], ['Case and other items (per unit)'], ...((r.cols[0] && r.cols[0].items) || []).map((x, k) => [x.name, ...r.cols.map(c => f(c.items[k].value))]));
    return rows.map(row => row.map(v => typeof v === 'number' ? String(v) : csvq(v)).join(',')).join('\n') + '\n';
  }

  // ---------- the workspace (browser only) ----------
  function open(root, P) {
    const esc = P.esc, D = P.design() || {}, comps = D.components || [];
    root.innerHTML = '<div class="pilot-side" id="cpSide"></div><div class="pilot-main" id="cpMain"></div>';
    const side = root.querySelector('#cpSide'), main = root.querySelector('#cpMain');
    if (!comps.length) { side.innerHTML = '<div class="card"><h3>CostPilot</h3><p class="note">The cost is computed from the parts and the board of the open design.</p></div>'; main.innerHTML = '<div class="card">Add parts to the design first.</div>'; return () => { }; }
    const lcscOf = c => { try { return (typeof Model !== 'undefined' && Model.lcscOf(c)) || ''; } catch (e) { return ''; } };
    const lines = bomLines(D, P.pins, lcscOf);
    // board: PCB 1 with its resolved layer count (Pcb knows the rule preset), else straight from the design
    let board = boardOf(D), thick = 1.6, nPcb = (D.pcbs && D.pcbs.length) || 1;
    try { if (typeof Pcb !== 'undefined') { const b = Pcb.pcbList()[0]; board = { w: b.board ? +b.board[0] : 0, h: b.board ? +b.board[1] : 0, layers: +b.layers || 2 }; if (Pcb.boardThickness) thick = Pcb.boardThickness(); } } catch (e) { }

    // settings: s.qty, s.off { key: bool }, s.ovr { key: [3] }, s.board { setup, rate: [3] }, s.asm, s.extras, s.other, s.prices { code: info }, s.pricesDate
    const s = P.settings('cost') || {};
    s.qty = Array.isArray(s.qty) && s.qty.length === 3 ? s.qty.map(q => Math.min(100000, Math.max(1, Math.round(num(q, 1))))) : QTYS.slice();
    s.off = s.off || {}; s.ovr = s.ovr || {}; s.prices = s.prices || {};
    s.board = Object.assign({ setup: null }, s.board || {}); if (!Array.isArray(s.board.rate)) s.board.rate = [null, null, null];
    s.asm = Object.assign({}, ASM, s.asm || {}); s.other = Object.assign({}, OTHER, s.other || {});
    if (!Array.isArray(s.extras)) {
      s.extras = [];
      if (D.enclosure && typeof D.enclosure === 'object' && Object.keys(D.enclosure).length) s.extras.push({ name: 'Enclosure', cost: [0, 0, 0], note: 'enter your print or moulding price' });
      let batt = ''; try { const pw = P.settings('power') || {}, b = pw.battery != null ? pw.battery : pw.batteryName; batt = String((b && typeof b === 'object' ? b.name : b) || ''); } catch (e) { }
      s.extras.push({ name: batt ? 'Battery: ' + batt : 'Battery', cost: [0, 0, 0] }, { name: 'Cable / connector', cost: [0, 0, 0] }, { name: 'Packaging', cost: [0, 0, 0] });
    }
    let closed = false, timer = 0, busy = false, R = null;
    const save = () => { clearTimeout(timer); timer = setTimeout(() => { timer = 0; if (!closed) P.saveSettings('cost', s); }, 600); };
    const included = l => s.off[l.key] != null ? !s.off[l.key] : !l.dnp;
    const model = () => ({ qtys: s.qty, board: { w: board.w, h: board.h, layers: board.layers, setup: s.board.setup, rate: s.board.rate }, assembly: s.asm, extras: s.extras, other: s.other,
      lines: lines.map(l => { const pi = s.prices[l.lcsc] || null; return Object.assign({}, l, { on: included(l), ext: pi && pi.ext != null ? !!pi.ext : null, price: pi, override: s.ovr[l.key] || null, label: (refsText(l.refs, 3) + ' ' + (l.value || l.name)).trim() }); }) });
    const val = x => x == null || !isFinite(x) ? '' : String(+(+x).toPrecision(4));
    const inp = (attrs, v, cls = '') => `<input type="number" min="0" step="any" ${cls ? `class="${cls}" ` : ''}${attrs} value="${esc(val(v))}">`;
    const field = (label, attrs, v, title = '') => `<div class="field"${title ? ` title="${esc(title)}"` : ''}><label>${esc(label)}</label>${inp(attrs, v)}</div>`;

    // ----- left column -----
    side.innerHTML = '<div class="card" id="cpQty"></div><div class="card" id="cpBoard"></div><div class="card" id="cpAsm"></div><div class="card" id="cpExtras"></div><div class="card" id="cpOther"></div>';
    const box = id => side.querySelector('#' + id);
    function drawQty() {
      box('cpQty').innerHTML = '<h3>Quantities</h3><div class="row" style="gap:6px">' + s.qty.map((q, i) => `<input type="number" min="1" max="100000" step="1" data-qty="${i}" value="${q}" style="flex:1;min-width:0" title="Number of units in order ${i + 1}">`).join('') + '</div><p class="note">Number of finished units in one order: 1 to 100000.</p>';
    }
    function drawBoard() {
      const has2 = board.w > 0 && board.h > 0, c = R.cols;
      box('cpBoard').innerHTML = '<h3>Board (PCB)</h3>' + (has2
        ? `<p class="note" style="margin-top:0">From the design: <b>${+board.w.toFixed(1)} × ${+board.h.toFixed(1)} mm</b> (${+R.area.toFixed(3)} dm²), ${board.layers} ${board.layers === 1 ? 'layer' : 'layers'}, ${thick} mm thick.${nPcb > 1 ? ' The design has ' + nPcb + ' boards: only PCB 1 is counted here. Add the others under "Case, battery and other items".' : ''}</p>`
          + field('Setup per order, $', 'data-b="setup"', c[0].boardSetup, 'Tooling and handling, paid once per order')
          + s.qty.map((q, i) => field(`Price per dm² at ${q}, $`, `data-b="${i}"`, c[i].boardRate, 'Price of one square decimetre (100 × 100 mm) of board at this quantity')).join('')
          + '<p class="note"><span id="cpBoardUnit"></span><br>Estimate: replace with your quote (PCB → Order at JLCPCB gives a live quote). The estimate does not change with thickness, colour or finish.</p><button data-act="board-reset" id="cpBoardReset">Back to the default figures</button>'
        : '<p class="note" style="margin-top:0">The design has no board yet. The board counts as $0. Make the PCB first, then open CostPilot again.</p>');
    }
    function boardNote() {
      const u = box('cpBoardUnit'), b = box('cpBoardReset'); if (u) u.textContent = 'Board per unit: ' + R.cols.map(x => usd(x.board)).join(' / ') + '.';
      if (b) b.style.display = s.board.setup != null || s.board.rate.some(v => v != null) ? '' : 'none';
    }
    function drawAsm() {
      const a = s.asm;
      box('cpAsm').innerHTML = `<h3>Assembly</h3><label class="row small" style="gap:6px;margin-bottom:4px"><input type="checkbox" data-a="on"${a.on ? ' checked' : ''}> A factory solders the parts</label>`
        + field('Setup fee per order, $', 'data-a="setup"', a.setup) + field('Stencil per order, $', 'data-a="stencil"', a.stencil) + field('Price per solder joint, $', 'data-a="joint"', a.joint)
        + field('Fee per Extended part, $', 'data-a="extFee"', a.extFee, 'Charged once per order for each different Extended part')
        + field('Hand-soldered parts per board', 'data-a="handN"', a.handN, 'Parts the factory solders by hand, for example some connectors') + field('Price per hand-soldered part, $', 'data-a="handFee"', a.handFee)
        + '<p class="note" id="cpAsmNote"></p>';
      asmNote();
    }
    function drawExtras() {
      box('cpExtras').innerHTML = '<h3>Case, battery and other items</h3><table class="pt"><tr><th>Item</th>' + s.qty.map(q => `<th class="num">$ at ${q}</th>`).join('') + '<th></th></tr>'
        + s.extras.map((x, k) => `<tr><td><input type="text" data-xn="${k}" value="${esc(x.name)}" maxlength="60" style="min-width:104px"${x.note ? ` title="${esc(x.note)}"` : ''}></td>` + [0, 1, 2].map(i => `<td class="num">${inp(`data-xc="${k}.${i}"`, num(x.cost && x.cost[i]), 'n').replace('class="n"', 'class="n" style="width:50px;padding:2px 3px"')}</td>`).join('') + `<td><button data-act="x-del" data-k="${k}" title="Remove this item">✕</button></td></tr>`).join('')
        + '</table>' + s.extras.filter(x => x.note).map(x => `<p class="note">${esc(x.name)}: ${esc(x.note)}.</p>`).join('') + '<p class="note">Cost for one unit. You type these numbers.</p><button data-act="x-add">+ Add item</button>';
    }
    function drawOther() {
      const o = s.other;
      box('cpOther').innerHTML = '<h3>Other</h3>' + field('Shipping per order, $', 'data-o="shipping"', o.shipping) + field('Import duty / VAT, %', 'data-o="duty"', o.duty, 'Counted on parts, board, assembly, other items and shipping')
        + field('Yield loss, %', 'data-o="yieldLoss"', o.yieldLoss, 'Units that fail and cannot be sold. The cost is divided by (1 − loss)') + field('Margin, %', 'data-o="margin"', o.margin, 'Share of the selling price that is profit. 0 = do not show a selling price')
        + '<p class="note">Selling price = unit cost ÷ (1 − margin).</p>';
    }

    // ----- right area -----
    main.innerHTML = '<div id="cpRes"></div><div class="card" id="cpParts"></div>';
    const res = main.querySelector('#cpRes'), partsBox = main.querySelector('#cpParts');
    const CAT = [['Parts', 'parts'], ['Board (PCB)', 'board'], ['Assembly', 'assembly'], ['Case and other items', 'extras'], ['Shipping', 'shipping'], ['Duty / VAT', 'duty'], ['Yield loss', 'yieldLoss']];
    function drawRes() {
      const c = R.cols, col = k => P.COLORS[k % P.COLORS.length];
      let h = '<div class="kpis">' + c.map(x => `<div class="kpi"><b>${usd(x.unit)}</b><span>per unit at ${x.qty} · order ${usd(x.total)}</span>${x.sell != null ? `<br><span>sell at ${usd(x.sell)}</span>` : ''}</div>`).join('') + '</div>';
      const fs = findings(R), np = R.noPrice.length;
      if (np) h += `<div class="warnbox">${np} ${np === 1 ? 'part has' : 'parts have'} no price. The real cost is higher than shown.</div>`;
      h += '<div class="card"><h3>Cost of one unit</h3><table class="pt"><tr><th></th>' + c.map(x => `<th class="num">${x.qty} pieces</th>`).join('') + '</tr>'
        + CAT.map(([t, k], n) => `<tr><td><span style="display:inline-block;width:9px;height:9px;border-radius:2px;background:${col(n)};margin-right:6px"></span>${t}</td>` + c.map(x => `<td class="num">${usd(x[k])} <span class="muted">${x.unit > 0 ? pct(x[k] / x.unit) : ''}</span></td>`).join('') + '</tr>').join('')
        + '<tr><td><b>Cost per unit</b></td>' + c.map(x => `<td class="num"><b>${usd(x.unit)}</b></td>`).join('') + '</tr><tr><td>Order total</td>' + c.map(x => `<td class="num">${usd(x.total)}</td>`).join('') + '</tr>'
        + (c.some(x => x.sell != null) ? `<tr><td>Selling price (${num(s.other.margin)}% margin)</td>` + c.map(x => `<td class="num">${usd(x.sell)}</td>`).join('') + '</tr>' : '') + '</table>'
        + '<div style="margin-top:10px">' + c.map(x => `<div class="row small" style="gap:8px;margin:3px 0"><span class="muted" style="width:64px;flex:none">${x.qty} pcs</span><span style="flex:1;display:flex;height:14px;border-radius:4px;overflow:hidden">` + CAT.map(([t, k], n) => x.unit > 0 && x[k] > 0 ? `<span title="${t}: ${usd(x[k])} (${pct(x[k] / x.unit)})" style="width:${(x[k] / x.unit * 100).toFixed(2)}%;background:${col(n)}"></span>` : '').join('') + '</span></div>').join('') + '</div>'
        + '<p class="note">Board and assembly are estimates. Parts: see the marks in the parts table. Nothing here is a quote.</p><button data-act="csv">Save as CSV</button></div>';
      const dr = R.drivers.slice(0, 8), m = c[R.mid];
      h += `<div class="card"><h3>Cost drivers at ${m.qty} pieces</h3>` + (dr.length ? P.bars(dr.map((d, k) => ({ label: d.label, value: d.value, color: col(k), note: pct(d.share) })), usd)
        + '<p class="note">' + dr.slice(0, 3).map(d => `${esc(d.label)} is ${pct(d.share)} of the unit cost at ${m.qty} pieces.`).join(' ') + '</p>' : '<p class="note">No cost yet. Get prices or type them in the parts table.</p>')
        + fs.map(f => f.level === 'warn' ? `<div class="warnbox">${esc(f.text)}</div>` : `<p class="note${f.level === 'good' ? ' good' : ''}">${esc(f.text)}</p>`).join('') + '</div>';
      res.innerHTML = h;
    }
    const lineOf = key => R.lines.find(l => l.key === key);
    const MARK = { est: ['≈', 'Estimate from one known price and the volume curve'], user: ['✎', 'You typed this price. Empty the field to go back'], live: ['', 'Live JLCPCB price break'], none: ['', 'No price. Type one'] };
    const costCell = l => l.on ? l.cost.map(usd).join(' / ') : '<span class="muted">not placed</span>';
    const priceStatus = () => {
      const codes = [...new Set(lines.map(l => l.lcsc).filter(Boolean))], k = { live: 0, est: 0, none: 0 };
      for (const c of codes) { const p = s.prices[c]; k[!p || priceAt(p, 1) == null ? 'none' : isEstimate(p) ? 'est' : 'live']++; }
      return !s.pricesDate ? 'No prices loaded yet.' : `Prices from ${esc(s.pricesDate)}: ${k.live} live, ${k.est} estimated (≈), ${k.none} not found.`;
    };
    function drawParts() {
      const noCode = lines.filter(l => !l.lcsc).length;
      partsBox.innerHTML = `<div class="row-h"><h3>Parts (${lines.length} lines)</h3><span class="row" style="gap:8px"><span class="muted small" id="cpProg">${priceStatus()}</span><button class="primary" data-act="prices"${busy ? ' disabled' : ''}>Get prices</button></span></div>`
        + '<div style="overflow:auto"><table class="pt"><tr><th title="Untick a part that is not placed (do not place)">Use</th><th>References</th><th>Part</th><th class="num">Qty</th><th>LCSC</th><th>Type</th>' + s.qty.map(q => `<th class="num">$ each at ${q}</th>`).join('') + `<th class="num">Line cost per board (${s.qty.join(' / ')})</th></tr>`
        + R.lines.map(l => `<tr${l.on ? '' : ' class="muted"'}><td><input type="checkbox" data-use="${esc(l.key)}"${l.on ? ' checked' : ''} style="width:auto"></td><td title="${esc(l.refs.join(' '))}">${esc(refsText(l.refs, 6))}</td><td title="${esc(l.footprint)}">${esc(l.value || l.name || l.type)} <span class="muted">${esc(String(l.footprint).replace(/^(LCSC|LIB):/, '').slice(0, 22))}</span></td><td class="num">${l.qty}</td><td>${esc(l.lcsc) || '<span class="muted">none</span>'}</td><td>${l.ext === true ? '<span class="warn">Extended</span>' : l.ext === false ? 'Basic' : '<span class="muted">–</span>'}</td>`
          + [0, 1, 2].map(i => `<td class="num" style="white-space:nowrap"><span class="muted" data-mk="${esc(l.key)}|${i}" title="${MARK[l.src[i]][1]}">${MARK[l.src[i]][0]}</span> ${inp(`data-p="${esc(l.key)}" data-i="${i}" title="${MARK[l.src[i]][1]}"`, l.unit[i], 'n')}</td>`).join('')
          + `<td class="num" data-lc="${esc(l.key)}">${costCell(l)}</td></tr>`).join('') + '</table></div>'
        + '<p class="note">No mark: live JLCPCB price break for the number of pieces bought (quantity per board × boards). ≈ estimate: one known price × a volume curve (×1.0 up to 10 pieces bought, ×0.8 at 100, ×0.6 at 1000, ×0.5 from 10000). ✎ you typed it. You can type over every price. An empty price counts as $0.'
        + (noCode ? ` ${noCode} ${noCode === 1 ? 'line has' : 'lines have'} no LCSC number: type the price.` : '') + '</p>';
    }
    const calc = () => { R = compute(model()); };
    // after a change: new numbers everywhere, without rebuilding the inputs of the left column (the keyboard focus stays)
    const refresh = what => { calc(); if (what !== 'table') drawParts(); drawRes(); boardNote(); asmNote(); };
    function asmNote() { const n = box('cpAsmNote'); if (n) n.textContent = `${R.joints} solder joints per board (pads of the placed parts). ${R.extParts} Extended ${R.extParts === 1 ? 'part' : 'parts'}. Fees per order are divided by the quantity. These are typical prototype prices, not a quote.`; }

    // ----- prices: live price breaks first, then one price from the parts database -----
    async function getJson(url, opts) { const r = await fetch(url, opts); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }
    async function pool(jobs, n) { let k = 0; await Promise.all(Array.from({ length: Math.min(n, jobs.length) }, async () => { while (k < jobs.length && !closed) { const j = jobs[k++]; try { await j(); } catch (e) { } } })); }
    async function getPrices() {
      if (busy) return; const codes = [...new Set(lines.map(l => l.lcsc).filter(c => /^C\d+$/.test(c)))];
      if (!codes.length) { P.toast('No part has an LCSC number. Type the prices in the table.', 4000); return; }
      busy = true; let done = 0; const got = {}, prog = () => { const e = main.querySelector('#cpProg'); if (e) e.textContent = `Getting prices: ${done} of ${codes.length}`; }, btn = main.querySelector('[data-act="prices"]');
      if (btn) btn.disabled = true; prog();
      try {
        const chunks = []; for (let i = 0; i < codes.length; i += 50) chunks.push(codes.slice(i, i + 50));
        await pool(chunks.map(ch => async () => {
          const r = await getJson('/api/jlc/parts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ codes: ch }) });
          if (!r || r.code !== 200) return;
          for (const p of r.data || []) { const br = breaksOf(p); if (!p.componentCode || !br.length) continue; got[p.componentCode] = { breaks: br, ext: p.libraryType === 'expand' ? true : p.libraryType === 'base' ? false : null, stock: p.stockCount == null ? null : +p.stockCount, src: 'live' }; }
          done = Object.keys(got).length; prog();
        }), 4);
        await pool(codes.filter(c => !got[c]).map(c => async () => {
          try {
            const r = await getJson('/api/parts/search?q=' + encodeURIComponent(c) + '&limit=3'), hit = ((r && r.results) || []).find(x => String(x.lcsc || '').toUpperCase() === c);
            if (hit) got[c] = { price: has(hit.price) && +hit.price > 0 ? +hit.price : null, ext: hit.basic == null ? null : !hit.basic, stock: hit.stock == null ? null : +hit.stock, src: 'est' };
          } finally { done++; prog(); }
        }), 4);
      } catch (e) { }
      busy = false; if (closed) return;
      const n = Object.keys(got).length;
      if (n) { for (const c of codes) if (got[c] && (priceAt(got[c], 1) != null || !s.prices[c])) s.prices[c] = got[c]; s.pricesDate = new Date().toISOString().slice(0, 10); save(); }
      else P.toast('No prices found. The parts database did not answer. Type the prices in the table.', 5000);
      refresh();
    }

    // ----- events -----
    const setNum = (obj, k, v, d) => { obj[k] = num(v, d); };
    const onSide = e => {
      const t = e.target, d = t.dataset; if (!d) return;
      if (d.qty != null) { s.qty[+d.qty] = Math.min(100000, Math.max(1, Math.round(num(t.value, QTYS[+d.qty])))); t.value = s.qty[+d.qty]; save(); refresh(); drawBoard(); boardNote(); drawExtras(); return; }
      if (d.b != null) { const v = has(t.value) ? +t.value : null; if (d.b === 'setup') s.board.setup = v; else s.board.rate[+d.b] = v; }
      else if (d.a != null) { if (d.a === 'on') s.asm.on = t.checked; else setNum(s.asm, d.a, t.value, ASM[d.a]); }
      else if (d.o != null) { setNum(s.other, d.o, t.value, OTHER[d.o]); if (d.o !== 'shipping') s.other[d.o] = Math.min(95, s.other[d.o]); t.value = val(s.other[d.o]); }
      else if (d.xn != null) { const x = s.extras[+d.xn]; if (x) x.name = String(t.value).slice(0, 60) || 'Item'; }
      else if (d.xc != null) { const [k, i] = d.xc.split('.').map(Number), x = s.extras[k]; if (x) { x.cost = [0, 1, 2].map(j => num(x.cost && x.cost[j])); x.cost[i] = num(t.value); } }
      else return;
      save(); refresh();
    };
    const onSideClick = e => {
      const b = e.target.closest('[data-act]'); if (!b) return;
      if (b.dataset.act === 'x-add') s.extras.push({ name: 'New item', cost: [0, 0, 0] });
      else if (b.dataset.act === 'x-del') s.extras.splice(+b.dataset.k, 1);
      else if (b.dataset.act === 'board-reset') s.board = { setup: null, rate: [null, null, null] };
      else return;
      save(); refresh(); if (b.dataset.act === 'board-reset') { drawBoard(); boardNote(); } else drawExtras();
    };
    const onMain = e => {
      const t = e.target, d = t.dataset; if (!d) return;
      if (d.use != null) { s.off[d.use] = !t.checked; save(); refresh(); return; }
      if (d.p == null) return;
      const i = +d.i, o = (s.ovr[d.p] || [null, null, null]).slice(); o[i] = has(t.value) ? +t.value : null;
      if (o.some(v => v != null)) s.ovr[d.p] = o; else delete s.ovr[d.p];
      save(); refresh('table');   // keep the table (and the keyboard focus): update this row only
      const l = lineOf(d.p); if (!l) return;
      if (o[i] == null) t.value = val(l.unit[i]);
      t.title = MARK[l.src[i]][1];
      const mk = [...partsBox.querySelectorAll('[data-mk]')].find(x => x.dataset.mk === d.p + '|' + i); if (mk) { mk.textContent = MARK[l.src[i]][0]; mk.title = MARK[l.src[i]][1]; }
      const lc = [...partsBox.querySelectorAll('[data-lc]')].find(x => x.dataset.lc === d.p); if (lc) lc.innerHTML = costCell(l);
    };
    const onMainClick = e => {
      const b = e.target.closest('[data-act]'); if (!b) return;
      if (b.dataset.act === 'prices') getPrices();
      else if (b.dataset.act === 'csv') { const slug = String(D.name || 'design').replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '') || 'design'; P.download(slug + '-cost.csv', csv(R, D.name), 'text/csv'); }
    };
    side.addEventListener('change', onSide); side.addEventListener('click', onSideClick); main.addEventListener('change', onMain); main.addEventListener('click', onMainClick);

    calc(); drawQty(); drawBoard(); boardNote(); drawAsm(); drawExtras(); drawOther(); drawParts(); drawRes();
    if (!Object.keys(s.prices).length && lines.some(l => /^C\d+$/.test(l.lcsc))) getPrices();
    return () => { const pending = !!timer; clearTimeout(timer); timer = 0; if (pending) P.saveSettings('cost', s); closed = true; };
  }

  return { bomLines, priceAt, isEstimate, compute, findings, boardOf, boardDefaults, csv, open, CURVE, BOARD, ASM, OTHER };
})();
if (typeof Pilots !== 'undefined') Pilots.register({ id: 'cost', name: 'CostPilot', icon: '💲', blurb: 'Cost per unit at 10, 100 and 1000 pieces',
  long: 'Cost per unit at 10, 100 and 1000 pieces: board, parts, assembly, case and battery. Shows which part drives the cost.', open: CostPilot.open });
if (typeof module !== 'undefined') module.exports = CostPilot;
