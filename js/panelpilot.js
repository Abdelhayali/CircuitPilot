'use strict';
// PanelPilot: many copies of the open board on one production panel. It answers: how many boards fit on a panel of a given size,
// with which cut (V-cut or routed slots with break-off tabs), with or without edge rails, and what one board then costs.
// It gives a drawing of the panel and the settings to type into the fab's order form ("panel by the fab"), which is how small
// runs are normally ordered. For a single row or column of boards it can also make the panel as a real project of its own
// (the boards joined by break-off tabs, each with its parts and tracks), from which Gerbers are exported as for any board.
//   V-cut   straight score lines across the whole panel: no gap between boards; only for rectangular boards
//   tabs    routed slots (gap, 2 mm by default) with tabs that break off along a row of small holes ("mouse bites")
//   rails   strips at two or four edges (5 mm) that the assembly machine holds; they carry fiducials and tooling holes
// The cost is the board estimate of CostPilot (setup + area × price per dm²), not a quote.
// Pure functions (fit, layout, compare, cost, findings, svg, notes) are tested by tools/test_panelpilot.mjs; open() is the screen.
const PanelPilot = (() => {
  const SIZES = [[100, 100], [150, 100], [200, 150], [250, 200], [300, 250], [400, 300]];
  const DEF = { method: 'tabs', gap: 2, rail: 5, rails: 'lr', maxW: 200, maxH: 150, qty: 100, tab: 3, rotate: 'auto' };
  const num = (v, d) => { const n = +v; return isFinite(n) && n >= 0 ? n : d; };
  const rd = v => +(+v).toFixed(3);
  // how many of size (w, h) fit in (W, H) with a gap between them
  const fit = (w, h, W, H, gap) => (w > 0 && h > 0 && W >= w && H >= h) ? [Math.floor((W + gap + 1e-9) / (w + gap)), Math.floor((H + gap + 1e-9) / (h + gap))] : [0, 0];
  // the best arrangement of board {w, h} on a panel of at most maxW × maxH. -> { nx, ny, count, rot, w, h (panel), bw, bh (board as placed), ... }
  function layout(board, o = {}) {
    const s = Object.assign({}, DEF, o), gap = s.method === 'vcut' ? 0 : num(s.gap, 2), rail = s.rails === 'none' ? 0 : num(s.rail, 5);
    const rl = /lr|all/.test(s.rails) ? rail : 0, rt = /tb|all/.test(s.rails) ? rail : 0, sep = rail ? gap : 0;        // a rail is cut off like a board
    const W = num(s.maxW, 200) - 2 * (rl + (rl ? sep : 0)), H = num(s.maxH, 150) - 2 * (rt + (rt ? sep : 0));
    const tries = (s.rotate === 'no' ? [false] : s.rotate === 'yes' ? [true] : [false, true]).map(rot => { const bw = rot ? board.h : board.w, bh = rot ? board.w : board.h, [nx, ny] = fit(bw, bh, W, H, gap); return { rot, bw, bh, nx, ny, count: nx * ny }; });
    const best = tries.sort((a, b) => b.count - a.count || Number(a.rot) - Number(b.rot))[0];
    if (!best || !best.count) return { count: 0, nx: 0, ny: 0, w: 0, h: 0, method: s.method, gap, rail, rails: s.rails, error: `The board (${rd(board.w)} × ${rd(board.h)} mm) does not fit on a panel of ${s.maxW} × ${s.maxH} mm with these rails.` };
    const iw = best.nx * best.bw + (best.nx - 1) * gap, ih = best.ny * best.bh + (best.ny - 1) * gap, w = iw + 2 * (rl + (rl ? sep : 0)), h = ih + 2 * (rt + (rt ? sep : 0));
    const x0 = rl + (rl ? sep : 0), y0 = rt + (rt ? sep : 0), boards = [];
    for (let j = 0; j < best.ny; j++) for (let i = 0; i < best.nx; i++) boards.push({ x: rd(x0 + i * (best.bw + gap)), y: rd(y0 + j * (best.bh + gap)), w: rd(best.bw), h: rd(best.bh) });
    // tabs: on every shared edge and towards the rails, about one every 50 mm, at least 2 on an edge longer than 20 mm
    const tabs = [], per = len => len < 20 ? 1 : Math.max(2, Math.round(len / 50)), tw = num(s.tab, 3);
    if (s.method !== 'vcut') for (const b of boards) {
      const right = boards.some(q => Math.abs(q.x - (b.x + b.w + gap)) < 1e-6 && Math.abs(q.y - b.y) < 1e-6) || (rl && Math.abs(b.x + b.w + gap + rl - w) < 1e-6), up = boards.some(q => Math.abs(q.y - (b.y + b.h + gap)) < 1e-6 && Math.abs(q.x - b.x) < 1e-6) || (rt && Math.abs(b.y + b.h + gap + rt - h) < 1e-6);
      const left = rl && Math.abs(b.x - x0) < 1e-6, down = rt && Math.abs(b.y - y0) < 1e-6;
      const put = (n, at) => { for (let k = 0; k < n; k++) tabs.push(at((k + 1) / (n + 1))); };
      if (right) put(per(b.h), t => ({ x: rd(b.x + b.w), y: rd(b.y + b.h * t - tw / 2), w: gap, h: tw })); if (left) put(per(b.h), t => ({ x: rd(b.x - gap), y: rd(b.y + b.h * t - tw / 2), w: gap, h: tw }));
      if (up) put(per(b.w), t => ({ x: rd(b.x + b.w * t - tw / 2), y: rd(b.y + b.h), w: tw, h: gap })); if (down) put(per(b.w), t => ({ x: rd(b.x + b.w * t - tw / 2), y: rd(b.y - gap), w: tw, h: gap }));
    }
    const m = rail / 2, fid = rail >= 4 ? (rl ? [[m, m + 5], [w - m, m + 5], [m, h - m - 5]] : [[m + 5, m], [w - m - 5, m], [m + 5, h - m]]).map(q => ({ x: rd(q[0]), y: rd(q[1]) })) : [];
    const holes = rail >= 4 ? [[m, m], [w - m, m], [m, h - m], [w - m, h - m]].map(q => ({ x: rd(q[0]), y: rd(q[1]), d: 2 })) : [];
    const cuts = s.method === 'vcut' ? [...Array.from({ length: best.nx + 1 }, (_, i) => ({ x: rd(x0 + i * best.bw), vertical: true })), ...Array.from({ length: best.ny + 1 }, (_, j) => ({ y: rd(y0 + j * best.bh), vertical: false }))].filter(c => (c.vertical ? c.x > 1e-6 && c.x < w - 1e-6 : c.y > 1e-6 && c.y < h - 1e-6)) : [];
    return { nx: best.nx, ny: best.ny, count: best.count, rot: best.rot, w: rd(w), h: rd(h), bw: rd(best.bw), bh: rd(best.bh), gap, rail, rails: s.rails, method: s.method, boards, tabs, fiducials: fid, holes, cuts,
      used: +(best.count * board.w * board.h / (w * h) * 100).toFixed(1), tabWidth: tw };
  }
  // CostPilot's board estimate for `pieces` boards (or panels) of w × h mm: dollars for the order
  function order(w, h, layers, pieces) { const C = typeof CostPilot !== 'undefined' ? CostPilot : null, d = C ? C.boardDefaults(layers, pieces) : { setup: +layers >= 4 ? 7 : 2, rate: +layers >= 4 ? 1.1 : 0.45 }; return d.setup + w * h / 10000 * pieces * d.rate; }
  // what `qty` boards cost: singly, and on this panel. -> { panels, boards (made), single, panel (order totals), perSingle, perPanel, fee }
  function cost(board, L, qty, layers = 2, o = {}) {
    if (!L.count) return null;
    const panels = Math.ceil(qty / L.count), fee = num(o.fee, L.method === 'vcut' ? 0 : 0), single = order(board.w, board.h, layers, qty), panel = order(L.w, L.h, layers, panels) + fee;
    return { panels, boards: panels * L.count, single: rd(single), panel: rd(panel), perSingle: rd(single / qty), perPanel: rd(panel / (panels * L.count)), spare: panels * L.count - qty };
  }
  // the same board on several panel sizes, best price per board first
  function compare(board, o = {}, sizes = SIZES) {
    const qty = Math.max(1, Math.round(num(o.qty, 100))), layers = o.layers || 2;
    return sizes.map(([W, H]) => { const L = layout(board, Object.assign({}, o, { maxW: W, maxH: H })), c = cost(board, L, qty, layers, o); return { size: [W, H], count: L.count, nx: L.nx, ny: L.ny, rot: !!L.rot, w: L.w, h: L.h, used: L.used || 0, panels: c ? c.panels : 0, per: c ? c.perPanel : null }; })
      .filter(r => r.count).sort((a, b) => a.per - b.per || b.used - a.used);
  }
  // what to check before ordering. board: { w, h, shape, thickness, flex }; near: parts closer than 1 mm to the edge, or beyond it
  function findings(board, L, o = {}) {
    const out = [], add = (level, text) => out.push({ level, text });
    if (!L.count) { add('bad', L.error); return out; }
    const round = board.shape && board.shape !== 'rect';
    if (L.method === 'vcut' && round) add('bad', 'A V-cut is a straight line across the whole panel, so it only works for rectangular boards. This board is not a rectangle: use tabs.');
    if (L.method === 'vcut' && (L.w < 70 || L.h < 70)) add('warn', `A V-cut panel should be at least 70 × 70 mm; this one is ${L.w} × ${L.h} mm.`);
    if (L.method === 'vcut' && num(board.thickness, 1.6) < 0.6) add('bad', 'A V-cut needs a board at least 0.6 mm thick.');
    if (board.flex) add('warn', 'This is a flex board: flex panels are made by the fab with its own frame. Send the single board and ask for panel delivery.');
    if (L.method !== 'vcut' && L.gap < 1.6) add('warn', `The slot between boards is ${L.gap} mm; the router bit of most fabs needs 1.6 to 2 mm.`);
    if (Math.min(L.bw, L.bh) < 10 && L.method !== 'vcut') add('warn', 'Boards under 10 mm are hard to hold on tabs: ask the fab, or use a V-cut if the board is a rectangle.');
    if (!L.rail) add('note', 'No edge rails: fine for bare boards. For machine assembly the fab needs rails of about 5 mm on two sides.');
    else if (L.rail < 5) add('warn', `The rails are ${L.rail} mm wide; assembly lines usually ask for 5 mm.`);
    for (const p of o.near || []) add(p.over ? 'bad' : 'warn', p.over ? `${p.ref} reaches ${rd(p.over)} mm beyond the board edge: it would collide with the next board or the rail. Put that edge towards a slot at least that wide, or leave a board position empty.` : `${p.ref} is ${rd(p.dist)} mm from the board edge: ${L.method === 'vcut' ? 'a V-cut needs about 1 mm without parts or copper' : 'keep it clear of the tabs, which leave a rough edge'}.`);
    if (L.method !== 'vcut') add('note', `${L.tabs.length} tabs of ${L.tabWidth} mm hold the boards. After breaking them out, the tab places need a light sanding.`);
    if (L.used < 55) add('note', `Only ${L.used} % of the panel is board. A panel size closer to a multiple of the board wastes less.`);
    return out;
  }
  // the panel as a drawing (mm, y up)
  function svg(L, o = {}) {
    if (!L.count) return '';
    const k = Math.min(3, 640 / L.w, 420 / L.h), W = L.w * k, H = L.h * k, Y = y => H - y * k, r = (x, y, w, h, a) => `<rect x="${(x * k).toFixed(1)}" y="${Y(y + h).toFixed(1)}" width="${(w * k).toFixed(1)}" height="${(h * k).toFixed(1)}" ${a}/>`;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-1 -1 ${(W + 2).toFixed(0)} ${(H + 24).toFixed(0)}" width="${(W + 2).toFixed(0)}" style="max-width:100%;height:auto;font:11px system-ui,sans-serif">
${r(0, 0, L.w, L.h, 'fill="#e9e3c9" stroke="#8a8468"')}
${L.boards.map(b => r(b.x, b.y, b.w, b.h, 'fill="#1f7a4d" stroke="#0f4d30"')).join('')}
${L.tabs.map(t => r(t.x, t.y, t.w, t.h, 'fill="#c9a227"')).join('')}
${L.method !== 'vcut' && L.gap ? '' : ''}${L.cuts.map(c => c.vertical ? `<line x1="${(c.x * k).toFixed(1)}" y1="0" x2="${(c.x * k).toFixed(1)}" y2="${H.toFixed(1)}" stroke="#d33" stroke-dasharray="5 3"/>` : `<line x1="0" y1="${Y(c.y).toFixed(1)}" x2="${W.toFixed(1)}" y2="${Y(c.y).toFixed(1)}" stroke="#d33" stroke-dasharray="5 3"/>`).join('')}
${L.fiducials.map(f => `<circle cx="${(f.x * k).toFixed(1)}" cy="${Y(f.y).toFixed(1)}" r="${Math.max(1.5, 0.5 * k).toFixed(1)}" fill="#b87333"/>`).join('')}${L.holes.map(f => `<circle cx="${(f.x * k).toFixed(1)}" cy="${Y(f.y).toFixed(1)}" r="${Math.max(2, k).toFixed(1)}" fill="#fff" stroke="#555"/>`).join('')}
<text x="0" y="${(H + 16).toFixed(0)}" fill="currentColor">${o.name ? String(o.name).replace(/[<&>]/g, '') + ': ' : ''}${L.nx} × ${L.ny} = ${L.count} boards on ${L.w} × ${L.h} mm${L.rot ? ' (boards turned 90°)' : ''}</text></svg>`;
  }
  // what to tell the fab
  function notes(board, L, o = {}) {
    if (!L.count) return L.error || '';
    const railText = { none: 'none', lr: `${L.rail} mm on the left and right edge`, tb: `${L.rail} mm on the top and bottom edge`, all: `${L.rail} mm on all four edges` }[L.rails] || 'none';
    return [`Panel for ${o.name || 'the board'}, made by PanelPilot (CircuitPilot)`, '',
      `Single board:        ${rd(board.w)} x ${rd(board.h)} mm`, `Boards per panel:    ${L.count} (${L.nx} columns x ${L.ny} rows)${L.rot ? ', each board turned 90 degrees' : ''}`, `Panel size:          ${L.w} x ${L.h} mm`,
      `Separation:          ${L.method === 'vcut' ? 'V-cut (no gap between boards)' : `routed slots ${L.gap} mm wide, break-off tabs ${L.tabWidth} mm with mouse bites (${L.tabs.length} tabs)`}`, `Edge rails:          ${railText}`,
      ...(L.rail >= 4 ? ['On the rails:        3 fiducials (1 mm copper dot, 2 mm opening in the solder mask) and 4 tooling holes of 2 mm'] : []), '',
      'In the order form of the fab (for example JLCPCB):', '  Delivery format:   Panel by the fab', `  Columns:           ${L.nx}`, `  Rows:              ${L.ny}`, `  Edge rails:        ${L.rails === 'none' ? 'No' : L.rails === 'all' ? 'On 4 sides' : L.rails === 'lr' ? 'On 2 sides (left and right)' : 'On 2 sides (top and bottom)'}`,
      ...(L.rot ? ['  Upload the Gerbers of the single board turned by 90 degrees, or tell the fab to turn it.'] : ['  Upload the Gerbers of the single board.']), `  PCB quantity:      number of panels, not of boards${o.qty ? ` (${Math.ceil(o.qty / L.count)} panels for ${o.qty} boards)` : ''}`,
      '', 'The fab draws the panel from these settings. Ask for its panel drawing and compare it with this one before you confirm.', ''].join('\n');
  }

  function open(root, P) {
    const esc = P.esc, D = P.design(), cb = typeof CostPilot !== 'undefined' ? CostPilot.boardOf(D) : { w: +(D.board || {}).w || 0, h: +(D.board || {}).h || 0, layers: 2 };
    if (!(cb.w > 0 && cb.h > 0)) { root.innerHTML = '<div class="pilot-main"><div class="card">This design has no board yet. Make the PCB first (the PCB view, Generate PCB), then open PanelPilot.</div></div>'; return; }
    const sh = (D.board && D.board.shape) || {}, board = { w: cb.w, h: cb.h, shape: sh.type || 'rect', flex: !!(D.pcb && D.pcb.flex && D.pcb.flex.on), thickness: D.pcb && D.pcb.flex && D.pcb.flex.on ? D.pcb.flex.thickness : 1.6 };
    const s = Object.assign({}, DEF, P.settings('panel')); let near = [], timer = 0;
    const save = () => { clearTimeout(timer); timer = setTimeout(() => P.saveSettings('panel', s), 600); };
    root.innerHTML = `<div class="pilot-side">
      <div class="card"><h3>Panel</h3>
        <div class="field"><label>Largest panel</label><select id="ppSize">${SIZES.map(q => `<option value="${q.join('x')}">${q[0]} × ${q[1]} mm</option>`).join('')}<option value="own">own size…</option></select></div>
        <div class="field" id="ppOwn"><label>Own size (mm)</label><span><input id="ppW" class="n" style="width:64px"> × <input id="ppH" class="n" style="width:64px"></span></div>
        <div class="field"><label>Boards needed</label><input id="ppQty" class="n" inputmode="numeric"></div></div>
      <div class="card"><h3>How the boards are separated</h3>
        <div class="field"><label>Cut</label><select id="ppMethod"><option value="tabs">Slots with break-off tabs</option><option value="vcut">V-cut (rectangular boards)</option></select></div>
        <div class="field" id="ppGapRow"><label>Slot width (mm)</label><input id="ppGap" class="n"></div>
        <div class="field"><label>Edge rails</label><select id="ppRails"><option value="lr">Left and right</option><option value="tb">Top and bottom</option><option value="all">All four edges</option><option value="none">None (bare boards)</option></select></div>
        <div class="field" id="ppRailRow"><label>Rail width (mm)</label><input id="ppRail" class="n"></div>
        <div class="field"><label>Turn the boards</label><select id="ppRot"><option value="auto">As fits best</option><option value="no">No</option><option value="yes">By 90°</option></select></div></div>
      <div class="card"><h3>About</h3><p class="note">The fab makes the panel from the settings below ("panel by the fab"): you upload the single board. PanelPilot shows what you get and what it costs, and can make a row of boards as a project of its own. Prices are the board estimate of CostPilot, not a quote.</p></div></div>
      <div class="pilot-main"><div id="ppOut"></div></div>`;
    const $ = q => root.querySelector(q);
    function fill() {
      const key = s.maxW + 'x' + s.maxH, known = SIZES.some(q => q.join('x') === key); $('#ppSize').value = known && !s.ownSize ? key : 'own'; $('#ppOwn').classList.toggle('hidden', $('#ppSize').value !== 'own');
      $('#ppW').value = s.maxW; $('#ppH').value = s.maxH; $('#ppQty').value = s.qty; $('#ppMethod').value = s.method; $('#ppGap').value = s.gap; $('#ppRails').value = s.rails; $('#ppRail').value = s.rail; $('#ppRot').value = s.rotate;
      $('#ppGapRow').classList.toggle('hidden', s.method === 'vcut'); $('#ppRailRow').classList.toggle('hidden', s.rails === 'none');
    }
    const canMake = typeof Pcb !== 'undefined' && Pcb.boardForMerge && Pcb.mergeBoard && typeof Projects !== 'undefined' && Projects.saveAs && typeof Model !== 'undefined' && (D.components || []).some(c => c.pcb);
    // the longer line of the layout: that many boards, to the right or below
    const rowOf = L => (L.nx >= L.ny ? { n: Math.min(20, L.nx), side: L.rot ? 'below' : 'right' } : { n: Math.min(20, L.ny), side: L.rot ? 'right' : 'below' });      // the board itself is not turned in the project
    async function make(L) {
      const q = rowOf(L), msg = $('#ppMsg'); if (q.n < 2) { msg.textContent = 'Only one board fits in a line on this panel: choose a larger panel.'; return; }
      if (!confirm(`Make a new project "${D.name || 'Board'} panel" with ${q.n} boards in a ${q.side === 'right' ? 'row' : 'column'}? Your design stays as it is.`)) return;
      const B = JSON.stringify(Pcb.boardForMerge()), base = D.name || 'Board';
      await Projects.saveAs(base + ' panel');
      for (let k = 2; k <= q.n; k++) { const b = JSON.parse(B); b.name = (b.name || base) + ' ' + k; Model.mutate(() => Pcb.mergeBoard(b, { side: q.side, gap: Math.max(0.8, Math.min(20, +s.gap || 2)), tab: Math.max(1, Math.min(10, +s.tab || 3)) })); }
      P.close(); if (typeof App !== 'undefined' && App.showView) App.showView('pcb'); P.toast(`The panel project has ${q.n} boards joined by tabs. Run DRC, then export the Gerbers from it.`, 9000);
    }
    function draw() {
      const L = layout(board, s), c = cost(board, L, Math.max(1, Math.round(+s.qty || 1)), cb.layers, s), F = findings(board, L, { near }), rowsC = compare(board, Object.assign({}, s, { layers: cb.layers }));
      const money = v => v == null ? '–' : '$' + (v < 1 ? v.toFixed(3) : v.toFixed(2));
      $('#ppOut').innerHTML = (L.count ? `<div class="kpis"><div class="kpi"><b>${L.count}</b><span>boards per panel (${L.nx} × ${L.ny}${L.rot ? ', turned' : ''})</span></div><div class="kpi"><b>${L.w} × ${L.h} mm</b><span>panel size</span></div><div class="kpi"><b>${L.used} %</b><span>of the panel is board</span></div>
          <div class="kpi"><b>${c.panels}</b><span>panels for ${s.qty} boards${c.spare ? ` (${c.spare} spare)` : ''}</span></div><div class="kpi"><b>${money(c.perPanel)}</b><span>per board on panels · ${money(c.perSingle)} as single boards</span></div></div>
        <div class="card"><h3>The panel</h3><div id="ppSvg" style="color:var(--text)">${svg(L, { name: D.name })}</div><div class="small muted" style="margin-top:6px">green: boards · yellow: break-off tabs · red lines: V-cuts · copper dots: fiducials · white circles: tooling holes</div>
          <div class="row" style="gap:6px;flex-wrap:wrap;margin-top:8px"><button data-act="svg">Drawing (.svg)</button><button data-act="txt" class="primary">Settings for the fab (.txt)</button>${canMake ? `<button data-act="make" title="A new project with the boards side by side, joined by break-off tabs. Your design stays as it is.">Make a panel project: ${rowOf(L).n} in a ${rowOf(L).side === 'right' ? 'row' : 'column'}</button>` : ''}</div>
          <div class="note" id="ppMsg">${canMake ? 'Make a panel project gives a real board with every copy on it, to export Gerbers from. It makes one row or one column with break-off tabs; for a grid or a V-cut panel use the settings for the fab.' : 'The fab makes the panel from the settings. A panel project of its own needs the PCB of this design with parts on it.'}</div></div>` : '') +
        `<div class="card"><h3>Before you order</h3>${F.map(x => `<p class="${x.level === 'bad' ? 'bad' : x.level === 'warn' ? 'warn' : 'muted'}" style="margin:4px 0">${x.level === 'note' ? '' : '⚠ '}${esc(x.text)}</p>`).join('')}</div>
        ${rowsC.length ? `<div class="card"><h3>Other panel sizes for ${esc(String(s.qty))} boards</h3><table class="pt"><tr><th>Largest panel</th><th class="num">Boards</th><th class="num">Panel made</th><th class="num">Used</th><th class="num">Panels</th><th class="num">Per board</th><th></th></tr>${rowsC.map((r, i) => `<tr><td>${r.size[0]} × ${r.size[1]} mm</td><td class="num">${r.count} (${r.nx} × ${r.ny}${r.rot ? ', turned' : ''})</td><td class="num">${r.w} × ${r.h}</td><td class="num">${r.used} %</td><td class="num">${r.panels}</td><td class="num">${money(r.per)}${i === 0 ? ' ★' : ''}</td><td><button data-size="${r.size.join('x')}">Use</button></td></tr>`).join('')}</table><p class="note">★ lowest estimated price per board. Fabs often charge extra above 100 × 100 mm and for panels with different designs; check the live quote.</p></div>` : ''}`;
    }
    const onChange = e => {
      const t = e.target, v = P.parseValue(t.value);
      if (t.id === 'ppSize') { if (t.value === 'own') s.ownSize = true; else { s.ownSize = false; [s.maxW, s.maxH] = t.value.split('x').map(Number); } }
      else if (t.id === 'ppW' && v > 0) s.maxW = v; else if (t.id === 'ppH' && v > 0) s.maxH = v; else if (t.id === 'ppQty' && v > 0) s.qty = Math.round(v);
      else if (t.id === 'ppMethod') s.method = t.value; else if (t.id === 'ppGap' && v >= 0) s.gap = v; else if (t.id === 'ppRails') s.rails = t.value; else if (t.id === 'ppRail' && v >= 0) s.rail = v; else if (t.id === 'ppRot') s.rotate = t.value; else return;
      save(); fill(); draw();
    };
    const onClick = e => {
      const t = e.target, L = layout(board, s), slug = String(D.name || 'board').replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '') || 'board';
      if (t.dataset.act === 'svg') P.download(slug + '-panel.svg', svg(L, { name: D.name }), 'image/svg+xml');
      else if (t.dataset.act === 'txt') P.download(slug + '-panel.txt', notes(board, L, { name: D.name, qty: s.qty }), 'text/plain');
      else if (t.dataset.act === 'make') { t.disabled = true; make(L).catch(er => { $('#ppMsg').textContent = 'The panel project could not be made: ' + er.message; t.disabled = false; }); }
      else if (t.dataset.size) { s.ownSize = false; [s.maxW, s.maxH] = t.dataset.size.split('x').map(Number); save(); fill(); draw(); }
    };
    root.addEventListener('change', onChange); root.addEventListener('click', onClick);
    fill(); draw();
    // parts near or beyond the board edge (from the PCB)
    if (typeof Engine !== 'undefined' && Engine.exec) Promise.resolve().then(() => Engine.exec('edge_margins', { all: true }, 'agent')).then(r => { const list = (Array.isArray(r) ? r : r && (r.parts || r.closest || r.margins)) || []; near = list.map(p => ({ ref: p.ref, margin: p.body_mm != null ? Math.min(p.body_mm, p.copper_mm != null ? p.copper_mm : 9) : p.copper_mm })).filter(p => p.ref && p.margin != null && p.margin < 1).slice(0, 8).map(p => p.margin < 0 ? { ref: p.ref, over: -p.margin } : { ref: p.ref, dist: p.margin }); if (near.length) draw(); }).catch(() => { });
    return () => { const pending = !!timer; clearTimeout(timer); if (pending) P.saveSettings('panel', s); root.removeEventListener('change', onChange); root.removeEventListener('click', onClick); };
  }
  return { fit, layout, cost, compare, findings, svg, notes, open, SIZES, DEF };
})();
if (typeof Pilots !== 'undefined') Pilots.register({ id: 'panel', name: 'PanelPilot', icon: '▥', blurb: 'Many boards on one production panel',
  long: 'How many copies of the board fit on one panel, with V-cuts or break-off tabs and edge rails, what one board then costs, and the settings to give the fab.', open: PanelPilot.open });
if (typeof module !== 'undefined') module.exports = PanelPilot;
