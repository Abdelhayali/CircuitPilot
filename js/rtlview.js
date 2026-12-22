'use strict';
// Schematics of Verilog modules. Yosys gives the registers, multiplexers and operators of each module (op "rtl" of the
// chip tools); here every register, output and shared signal becomes one small drawing: what feeds it, from left to right.
// Signals that come from somewhere else are written by name, so there are no crossing wires.
//   RtlView.modules(json) -> [{ name, cells, registers, ports, drawings: [svg] }]
const RtlView = (() => {
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const OP = { add: '+', sub: '−', mul: '×', div: '÷', mod: 'mod', neg: '−', eq: '=', eqx: '=', ne: '≠', nex: '≠', lt: '<', le: '≤', gt: '>', ge: '≥', and: '&', or: '|', xor: '^', xnor: '~^', not: '~', logic_and: '&&', logic_or: '||', logic_not: '!', reduce_and: 'all 1', reduce_or: 'any 1', reduce_bool: 'any 1', reduce_xor: 'parity', reduce_xnor: '~parity', shl: '<<', shr: '>>', sshl: '<<', sshr: '>>>', shift: 'shift', shiftx: 'select', bmux: 'MUX', bweqx: '=', pos: 'buf' };
  const num = v => typeof v === 'number' ? v : /^[01xz]+$/.test(String(v)) ? parseInt(String(v).replace(/[xz]/g, '0'), 2) : +v || 0;
  const isReg = t => /^\$(a|al|s|sd)?dff(e|ce|sr|sre)?$/.test(t) || t === '$dlatch' || t === '$adlatch' || t === '$aldffe' || t === '$dffsr';
  const CH = 6.1, ROW = 17, PINW = 10;

  function drawings(name, m, maxDepth = 5) {
    const names = {}, drv = {}, use = {};
    // the best name for each wire bit: a name from the source, the shorter one first
    for (const [n, w] of Object.entries(m.netnames || {}).sort((a, b) => (a[1].hide_name - b[1].hide_name) || (/[.$\\]/.test(a[0]) - /[.$\\]/.test(b[0])) || a[0].length - b[0].length)) if (!w.hide_name) w.bits.forEach((b, i) => { if (typeof b === 'number' && !names[b]) names[b] = { n, i, w: w.bits.length }; });
    const cells = Object.entries(m.cells || {}).map(([id, c]) => Object.assign({ id }, c)).filter(c => c.type !== '$scopeinfo');
    const dirOf = (c, p) => (c.port_directions || {})[p] || (/^(Y|Q|RD_DATA)$/.test(p) ? 'output' : 'input');
    for (const c of cells) for (const [p, bits] of Object.entries(c.connections)) for (const b of bits) if (typeof b === 'number') { if (dirOf(c, p) === 'output') drv[b] = c; else (use[b] = use[b] || new Set()).add(c.id + '.' + p); }
    for (const [p, d] of Object.entries(m.ports)) if (d.direction !== 'input') for (const b of d.bits) if (typeof b === 'number') (use[b] = use[b] || new Set()).add('port ' + p);
    let anon = 0;
    const segs = bits => {                             // bits (low first) as text
      const out = []; let i = bits.length - 1;
      while (i >= 0) {
        const b = bits[i];
        if (typeof b !== 'number') { let j = i, s = ''; while (j >= 0 && typeof bits[j] !== 'number') s += bits[j--]; out.push(/[xz]/.test(s) ? (/^x+$/.test(s) ? 'any' : s) : s.length <= 2 ? (bits.length === 1 ? s : `${s.length}'b${s}`) : s.length + "'h" + BigInt('0b' + s).toString(16)); i = j; continue; }
        let nm = names[b]; if (!nm) { const c = drv[b], y = c ? Object.entries(c.connections).find(([p, l]) => dirOf(c, p) === 'output' && l.includes(b))[1] : [b], n = 'n' + (++anon); y.forEach((q, k) => { if (typeof q === 'number' && !names[q]) names[q] = { n, i: k, w: y.length }; }); nm = names[b]; }
        let j = i; while (j - 1 >= 0 && names[bits[j - 1]] && names[bits[j - 1]].n === nm.n && names[bits[j - 1]].i === nm.i - (i - (j - 1))) j--;
        const lo = names[bits[j]].i, whole = i - j + 1 === nm.w; let rep = 1; if (!whole && i === j) while (j - 1 >= 0 && bits[j - 1] === b) { j--; rep++; }
        out.push((rep > 1 ? rep + '×' : '') + nm.n + (whole || nm.w === 1 ? '' : nm.i === lo || rep > 1 ? `[${nm.i}]` : `[${nm.i}:${lo}]`)); i = j - 1;
      }
      const t = out.length > 1 ? '{' + out.join(', ') + '}' : out[0] || ''; return t.length > 34 ? t.slice(0, 32) + '…' : t;
    };
    const outBits = c => Object.entries(c.connections).filter(([p]) => dirOf(c, p) === 'output').flatMap(([, l]) => l).filter(b => typeof b === 'number');
    const comb = c => c && c.type[0] === '$' && !isReg(c.type) && !/^\$mem/.test(c.type);
    const roots = [], queued = new Set();
    // a wire that one operator alone drives, and that goes to one place only, is drawn as a wire
    const child = bits => { const c = drv[bits[0]]; if (!comb(c)) return null; const y = outBits(c); if (y.length !== bits.length || !bits.every((b, i) => b === y[i])) return null; const u = new Set(); for (const b of y) for (const x of use[b] || []) u.add(x); return u.size === 1 && !(names[y[0]] && /./.test(names[y[0]].n) && u.has('port ' + names[y[0]].n)) ? c : null; };
    const need = bits => { for (const b of bits) { const c = typeof b === 'number' && drv[b]; if (comb(c) && !queued.has(c.id)) { queued.add(c.id); roots.push({ c }); } } };
    const node = (c, depth) => {
      const t = c.type.replace(/^\$/, ''), x = c.connections, P = c.parameters || {}; let label = OP[t] || t, ins = [], kind = 'op';
      const pin = (p, name) => { const bits = x[p] || []; if (!bits.length) return; const k = depth < maxDepth ? child(bits) : null; if (k) { queued.add(k.id); ins.push({ name, kid: node(k, depth + 1) }); } else { need(bits); ins.push({ name, text: segs(bits) }); } };
      if (isReg(c.type)) {
        kind = 'reg'; label = t.includes('latch') ? 'latch' : 'reg'; pin('D', 'D');
        if (x.CLK) pin('CLK', num(P.CLK_POLARITY) === 0 ? '↓' : '▷'); if (x.EN) pin('EN', num(P.EN_POLARITY) === 0 ? 'E̅N̅' : 'EN');
        for (const [r, v] of [['ARST', P.ARST_VALUE], ['SRST', P.SRST_VALUE]]) if (x[r]) { pin(r, num(P[r + '_POLARITY']) === 0 ? 'rst (low)' : 'rst'); c.init = v == null ? '' : typeof v === 'string' ? (/^0+$/.test(v) ? '0' : /[xz]/.test(v) ? v : v.length > 1 ? 'h' + BigInt('0b' + v).toString(16) : v) : String(v); }
        for (const r of ['SET', 'CLR', 'ALOAD', 'AD']) if (x[r]) pin(r, r.toLowerCase());
      } else if (t === 'mux') { kind = 'mux'; label = ''; pin('A', '0'); pin('B', '1'); pin('S', 'sel'); }
      else if (t === 'pmux') { kind = 'mux'; label = ''; const w = num(P.WIDTH) || x.A.length, n = x.S.length; for (let i = 0; i < n; i++) { const key = 'B' + i; x[key] = x.B.slice(i * w, (i + 1) * w); pin(key, 'if ' + segs([x.S[i]])); need([x.S[i]]); delete x[key]; } pin('A', 'else'); }
      else { if (!OP[t]) kind = 'box'; const ps = Object.keys(x).filter(p => dirOf(c, p) === 'input'); for (const p of ps) pin(p, ps.length > 2 || kind === 'box' ? p.toLowerCase().replace(/^\\/, '') : ''); }
      return { c, kind, label, ins, w: outBits(c).length };
    };
    const put = (tree, title, sub) => svg(tree, title, sub);
    const out = [];
    for (const c of cells) if (isReg(c.type)) { const q = c.connections.Q, tr = node(c, 0); out.push(put(tr, segs(q), (q.length > 1 ? q.length + ' bits' : '1 bit') + (c.init != null && c.init !== '' ? ', reset to ' + c.init : ''))); }
    for (const c of cells) if (/^\$mem/.test(c.type) || c.type[0] !== '$') {
      const ps = Object.keys(c.connections), tr = { c, kind: 'box', label: c.type[0] === '$' ? 'memory' : c.type.replace(/^\\|\$paramod.*?\\/g, ''), ins: ps.filter(p => dirOf(c, p) !== 'output').map(p => { need(c.connections[p]); return { name: p.toLowerCase(), text: segs(c.connections[p]) }; }), outs: ps.filter(p => dirOf(c, p) === 'output').map(p => ({ name: p.toLowerCase(), text: segs(c.connections[p]) })) };
      if (c.type[0] === '$') tr.ins = tr.ins.filter(i => !/^(init|.*_x$)/.test(i.name)); out.push(put(tr, '', c.id.replace(/^\\/, '')));
    }
    for (const [p, d] of Object.entries(m.ports)) if (d.direction === 'output') { const k = child(d.bits); if (k && !queued.has(k.id)) { queued.add(k.id); out.push(put(node(k, 0), p + (d.bits.length > 1 ? `[${d.bits.length - 1}:0]` : ''), 'output')); } else { need(d.bits); const t = segs(d.bits); if (t !== p) out.push(put({ kind: 'wire', ins: [{ text: t }] }, p, 'output')); } }
    for (let i = 0; i < roots.length; i++) { const c = roots[i].c, y = Object.entries(c.connections).find(([q]) => dirOf(c, q) === 'output'); out.push(put(node(c, 0), segs(y[1]), '')); }
    return { name, cells: cells.filter(c => comb(c)).length, registers: cells.filter(c => isReg(c.type)).reduce((n, c) => n + c.connections.Q.length, 0), blocks: cells.filter(c => c.type[0] !== '$').length, drawings: out };
  }

  // one tree as an SVG: the result on the right
  function svg(tree, title, sub) {
    const ink = '#1f2937', muted = '#6b7280', tag = '#1d4ed8', fills = { reg: '#ecfdf5', mux: '#eff6ff', op: '#fffbeb', box: '#f5f3ff' }, o = [];
    const T = (x, y, s, a = 'start', f = ink, z = 10.5, w = '') => o.push(`<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="${a}" fill="${f}" font-size="${z}"${w ? ` font-weight="${w}"` : ''}>${esc(s)}</text>`), L = d => o.push(`<path d="${d}" fill="none" stroke="${ink}" stroke-width="1"/>`);
    const size = t => {
      if (t.kind === 'wire') { t.h = ROW + 6; t.bw = 0; t.left = (t.ins[0].text || '').length * CH + 14; return t; }
      const pn = Math.max(0, ...t.ins.map(i => (i.name || '').length)) * 5.6, po = Math.max(0, ...(t.outs || []).map(i => i.name.length)) * 5.6; t.bw = Math.max(t.kind === 'op' ? 30 : 34, pn + po + 16 + (t.label ? t.label.length * (t.kind === 'box' ? 6.6 : 7) : 0)); if (t.kind === 'box') t.bw = Math.max(t.bw, t.label.length * 7 + 16, pn + po + 26);
      let h = t.kind === 'box' ? 16 : 0, left = 0; for (const i of t.ins) { if (i.kid) { size(i.kid); i.h = i.kid.h; left = Math.max(left, i.kid.left + i.kid.bw + 20); } else { i.h = ROW; left = Math.max(left, i.text.length * CH + PINW + 6); } h += i.h; }
      t.h = Math.max(h, 22, (t.outs || []).length * ROW + (t.kind === 'box' ? 16 : 0)) + 6; t.left = left; return t;
    };
    const draw = (t, xr, y0) => {                        // xr: right edge of the box; returns the y of the output
      if (t.kind === 'wire') { T(xr - 14, y0 + t.h / 2 + 3.5, t.ins[0].text, 'end', tag); L(`M${xr - 10} ${y0 + t.h / 2}H${xr}`); return y0 + t.h / 2; }
      const x0 = xr - t.bw; let y = y0 + 3 + (t.kind === 'box' ? 16 : 0); const ys = [];
      for (const i of t.ins) { if (i.kid) { const kx = x0 - 20, ky = draw(i.kid, kx, y); L(`M${kx} ${ky}H${x0}`); ys.push(ky); } else { const yy = y + i.h / 2; T(x0 - PINW - 3, yy + 3.5, i.text, 'end', tag); L(`M${x0 - PINW} ${yy}H${x0}`); ys.push(yy); } y += i.h; }
      const a = Math.min(...(ys.length ? ys : [y0 + t.h / 2])) - (t.kind === 'box' ? 24 : 9), b = Math.max(...(ys.length ? ys : [y0 + t.h / 2]), t.kind === 'box' ? y0 + 16 + (t.outs || []).length * ROW : 0) + 9, mid = (a + b) / 2;
      o.push(t.kind === 'mux' ? `<path d="M${x0} ${a}L${xr} ${a + 6}V${b - 6}L${x0} ${b}Z" fill="${fills.mux}" stroke="${ink}"/>` : `<rect x="${x0}" y="${a}" width="${t.bw}" height="${b - a}" rx="${t.kind === 'op' ? 9 : 2}" fill="${fills[t.kind]}" stroke="${ink}"${t.kind === 'reg' ? ' stroke-width="1.6"' : ''}/>`);
      t.ins.forEach((i, k) => { if (i.name) T(x0 + 4, ys[k] + 3.2, i.name, 'start', muted, 9); });
      if (t.kind === 'box') { T(x0 + t.bw / 2, a + 13, t.label, 'middle', ink, 11, 600); (t.outs || []).forEach((q, k) => { const yy = a + 24 + k * ROW; T(xr - 4, yy + 3.2, q.name, 'end', muted, 9); L(`M${xr} ${yy}h${PINW}`); T(xr + PINW + 3, yy + 3.5, q.text, 'start', tag); }); }
      else if (t.label) T(xr - 6, mid + 4, t.label, 'end', ink, 11.5, 600);
      return mid;
    };
    size(tree); const right = tree.outs ? Math.max(0, ...tree.outs.map(q => q.text.length)) * CH + 18 : Math.max(title.length * 6.8, (sub || '').length * 5.2) + 20, W = Math.ceil(tree.left + tree.bw + right + 6), top = tree.outs ? 15 : 2, H = Math.ceil(tree.h + top + 4), xr = tree.left + tree.bw + 2, y = draw(tree, xr, top);
    if (!tree.outs) { L(`M${xr} ${y}h12`); T(xr + 15, y + 3.8, title, 'start', tag, 11.5, 600); if (sub) T(xr + 15, y + 15, sub, 'start', muted, 9); } else if (sub) T(2, 10, sub, 'start', muted, 9.5);
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="system-ui,Segoe UI,sans-serif">${o.join('')}</svg>`;
  }
  const modules = json => Object.entries((json || {}).modules || {}).filter(([, m]) => !(m.attributes || {}).blackbox && Object.keys(m.cells || {}).length).map(([n, m]) => drawings(n.replace(/^\\/, '').replace(/^\$paramod.*?\\(\w+).*$/, '$1'), JSON.parse(JSON.stringify(m))));
  return { modules, drawings };
})();
if (typeof module !== 'undefined') module.exports = RtlView;
