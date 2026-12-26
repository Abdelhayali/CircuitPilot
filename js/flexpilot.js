'use strict';
// FlexPilot: flexible boards. It turns the board into a flex board (thickness, stiffeners under connectors), lets you mark
// where the board bends, and checks every bend: is the radius large enough for the thickness, are there vias, parts or
// stiffeners in the bent area, do the tracks cross it at a right angle, is copper stacked on both sides. A side view shows the
// folded shape, so you can see that it reaches where it has to in the case.
// Bend radius: the usual rule from the flex design standard (IPC-2223): at least 6 × the thickness for one copper layer and
// 12 × for two when the board is bent once and stays (static); 100 × and 150 × when it keeps moving (dynamic).
// A bend is { name, axis, pos, radius, angle, kind }: axis 'x' = the fold line runs top to bottom at x = pos (the board bends
// along its length), axis 'y' = the fold line runs left to right at y = pos. The bent strip is the arc length wide.
// Pure functions (minRadius, zone, check, profile, sideSvg, topSvg) are tested by tools/test_flexpilot.mjs; open() is the screen.
const FlexPilot = (() => {
  // JLCPCB flex: the finished thicknesses offered for 1, 2 and 4 copper layers (mm, without stiffeners), and the rule preset for each
  const thicknesses = layers => +layers === 4 ? [0.2, 0.25, 0.3, 0.35, 0.4, 0.45] : +layers === 1 ? [0.07, 0.11, 0.12] : [0.11, 0.12, 0.19, 0.2];
  const flexPreset = layers => +layers === 4 ? 'jlcpcb_flex_4layer' : 'jlcpcb_flex';
  const FACTOR = { static: { 1: 6, 2: 12 }, dynamic: { 1: 100, 2: 150 } };
  const rd = v => +(+v).toFixed(3), num = (v, d) => { const n = +v; return isFinite(n) ? n : d; };
  const copperLayers = D => { const used = new Set(((D.pcb && D.pcb.traces) || []).map(t => t.layer)); return Math.max(1, Math.min(2, used.size || 1)); };
  const minRadius = (thickness, layers, kind) => rd(num(thickness, 0.12) * ((FACTOR[kind === 'dynamic' ? 'dynamic' : 'static'])[layers >= 2 ? 2 : 1]));
  // the strip of the board that is bent: [from, to] along the axis across the fold line
  function zone(b) { const len = Math.PI * Math.max(0, num(b.radius, 1)) * Math.abs(num(b.angle, 90)) / 180; return [rd(num(b.pos, 0) - len / 2), rd(num(b.pos, 0) + len / 2), rd(len)]; }
  const along = (b, p) => (b.axis === 'y' ? p[1] : p[0]);
  // D: the design; s: { bends }; h: { box(c) -> [x0, y0, x1, y1] of a part on the board (optional) }
  function check(D, s, h = {}) {
    const out = [], add = (level, text, bend) => out.push({ level, text, bend }), P = D.pcb || {}, flex = P.flex || {}, th = num(flex.thickness, 0.12), layers = copperLayers(D), B = D.board || {};
    if (!flex.on) add('warn', 'This board is not set as a flex board yet. Press "Make it a flex board": the 3D view, the Gerber notes and the order then use the flex thickness.');
    if (!(s.bends || []).length) add('note', 'No bend is marked yet. Add one where the board folds; the checks below then run for it.');
    for (const b of s.bends || []) {
      const [z0, z1, len] = zone(b), name = b.name || 'Bend', need = minRadius(th, layers, b.kind), size = b.axis === 'y' ? num(B.h, 0) : num(B.w, 0);
      if (z0 < 0 || z1 > size) add('bad', `${name}: the bent strip (${z0} to ${z1} mm) runs off the board, which is ${size} mm ${b.axis === 'y' ? 'high' : 'wide'}.`, b);
      if (num(b.radius, 0) < need) add('bad', `${name}: a radius of ${rd(b.radius)} mm is too tight. A ${b.kind === 'dynamic' ? 'moving' : 'one-time'} bend of this board (${th} mm, ${layers} copper layer${layers > 1 ? 's' : ''}) needs at least ${need} mm.`, b);
      else add('good', `${name}: radius ${rd(b.radius)} mm is enough (at least ${need} mm). The bent strip is ${len} mm long.`, b);
      const inZ = v => v >= z0 - 1e-9 && v <= z1 + 1e-9, vias = (P.vias || []).filter(v => inZ(along(b, [v.x, v.y])));
      if (vias.length) add('bad', `${name}: ${vias.length} via${vias.length > 1 ? 's are' : ' is'} in the bent strip. A via cracks when it is bent: move ${vias.length > 1 ? 'them' : 'it'} out.`, b);
      const parts = (D.components || []).filter(c => c.pcb && c.pcb.x != null).filter(c => { const q = h.box ? h.box(c) : null, a = q ? [along(b, [q[0], q[1]]), along(b, [q[2], q[3]])] : [along(b, [c.pcb.x, c.pcb.y]), along(b, [c.pcb.x, c.pcb.y])]; return Math.min(...a) <= z1 && Math.max(...a) >= z0; });
      if (parts.length) add('bad', `${name}: ${parts.slice(0, 6).map(c => c.ref).join(', ')}${parts.length > 6 ? ' and more' : ''} sit${parts.length > 1 ? '' : 's'} in the bent strip. Solder joints break there: keep parts on the flat areas.`, b);
      let skew = 0, crossing = 0; const sides = new Set();
      for (const t of P.traces || []) for (let i = 0; i + 1 < (t.pts || []).length; i++) {
        const p = t.pts[i], q = t.pts[i + 1], a0 = along(b, p), a1 = along(b, q); if (Math.max(a0, a1) < z0 || Math.min(a0, a1) > z1) continue;
        crossing++; sides.add(t.layer);
        const dx = q[0] - p[0], dy = q[1] - p[1], l = Math.hypot(dx, dy); if (l < 1e-6) continue;
        const acr = Math.abs(b.axis === 'y' ? dy : dx) / l; if (acr < Math.cos(30 * Math.PI / 180)) skew++;       // more than 30° away from straight across
      }
      if (skew) add('warn', `${name}: ${skew} track piece${skew > 1 ? 's cross' : ' crosses'} the bent strip at a slant or run${skew > 1 ? '' : 's'} along the fold. Tracks last longest when they cross the fold at a right angle.`, b);
      if (sides.size > 1) add('warn', `${name}: there are tracks on both sides in the bent strip. Do not put them exactly on top of each other: shift them sideways, or keep the bend to one copper layer.`, b);
      if (!crossing) add('note', `${name}: no track crosses this bend.`, b);
      for (const st of flex.stiffeners || []) { const a = (st.pts || []).map(p => along(b, p)), lo = Math.min(...a), hi = Math.max(...a); if (!a.length) continue;
        if (lo <= z1 && hi >= z0) add('bad', `${name}: the stiffener "${st.name}" lies in the bent strip. A stiffener cannot bend.`, b);
        else if (Math.min(Math.abs(lo - z1), Math.abs(hi - z0)) < 1) add('warn', `${name}: the stiffener "${st.name}" ends less than 1 mm from the bend. Leave 1 mm, or the copper cracks at its edge.`, b); }
      for (const pr of P.pours || []) if (pr && pr.net && !pr.hatch) { add('note', `${name}: use hatched (meshed) copper instead of a solid copper area where the board bends: it stays flexible.`, b); break; }
    }
    const conn = (D.components || []).filter(c => c.pcb && c.type === 'connector'), stiff = (flex.stiffeners || []).map(x => x.ref).filter(Boolean);
    const bare = conn.filter(c => !stiff.includes(c.ref)); if (flex.on && bare.length) add('warn', `${bare.slice(0, 6).map(c => c.ref).join(', ')}: ${bare.length > 1 ? 'these connectors have' : 'this connector has'} no stiffener. A connector on bare flex tears its pads off; add a stiffener under it.`);
    return out;
  }
  // the folded board seen from the side: points [[x, z], ...] of its centre line, walking along the axis from 0 to `length`
  function profile(length, bends) {
    const list = (bends || []).map(b => ({ b, z: zone(b) })).filter(x => x.z[2] > 0).sort((a, c) => a.z[0] - c.z[0]), pts = [[0, 0]]; let x = 0, z = 0, dir = 0, at = 0;
    const go = d => { x += d * Math.cos(dir); z += d * Math.sin(dir); pts.push([rd(x), rd(z)]); };
    for (const { b, z: zz } of list) {
      const from = Math.max(at, zz[0]); if (from > at) go(from - at);
      const ang = num(b.angle, 90) * Math.PI / 180 * (b.down ? -1 : 1), r = Math.max(1e-6, num(b.radius, 1)), n = Math.max(4, Math.ceil(Math.abs(num(b.angle, 90)) / 10));
      for (let k = 0; k < n; k++) { dir += ang / n / 2; go(2 * r * Math.sin(Math.abs(ang) / n / 2)); dir += ang / n / 2; }
      at = Math.max(from, zz[1]);
    }
    if (length > at) go(length - at);
    return pts;
  }
  function sideSvg(length, bends, thickness = 0.12) {
    const p = profile(length, bends), xs = p.map(q => q[0]), zs = p.map(q => q[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs), w = Math.max(1, x1 - x0), hgt = Math.max(1, z1 - z0), k = Math.min(520 / w, 220 / hgt, 12), pad = 12;
    const X = v => pad + (v - x0) * k, Y = v => pad + (z1 - v) * k;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${(w * k + 2 * pad).toFixed(0)} ${(hgt * k + 2 * pad + 16).toFixed(0)}" width="${(w * k + 2 * pad).toFixed(0)}" style="max-width:100%;height:auto;font:11px system-ui,sans-serif">
<polyline points="${p.map(q => X(q[0]).toFixed(1) + ',' + Y(q[1]).toFixed(1)).join(' ')}" fill="none" stroke="#d98a1f" stroke-width="${Math.max(2, thickness * k).toFixed(1)}" stroke-linejoin="round" stroke-linecap="round"/>
<text x="${pad}" y="${(hgt * k + 2 * pad + 10).toFixed(0)}" fill="currentColor">side view, folded: ${rd(w)} mm long, ${rd(hgt)} mm high</text></svg>`;
  }
  // the folded board as flat pieces in space: [{ pts: [[x, y, z] × 4], bent }] (y runs across the board, `width` wide)
  function mesh(length, width, bends) {
    const p = profile(length, bends), list = (bends || []).map(zone), out = []; let run = 0;
    for (let i = 0; i + 1 < p.length; i++) { const a = p[i], b = p[i + 1], len = Math.hypot(b[0] - a[0], b[1] - a[1]), mid = run + len / 2; run += len;
      out.push({ pts: [[a[0], 0, a[1]], [b[0], 0, b[1]], [b[0], width, b[1]], [a[0], width, a[1]]], bent: list.some(z => mid >= z[0] - 1e-6 && mid <= z[1] + 1e-6 && z[2] > 0) }); }
    return out;
  }
  // draws the mesh on a canvas, seen from the direction (turn, tilt in degrees); pieces further away first
  function draw3d(cv, quads, view = {}) {
    const W = cv.clientWidth || 520, H = cv.clientHeight || 300, dpr = (typeof devicePixelRatio !== 'undefined' && devicePixelRatio) || 1, g = cv.getContext('2d'); cv.width = W * dpr; cv.height = H * dpr; g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    if (!quads.length) return;
    const az = (view.turn == null ? -35 : view.turn) * Math.PI / 180, el = (view.tilt == null ? 25 : view.tilt) * Math.PI / 180, ca = Math.cos(az), sa = Math.sin(az), ce = Math.cos(el), se = Math.sin(el);
    const all = quads.flatMap(q => q.pts), c = [0, 1, 2].map(k => (Math.min(...all.map(p => p[k])) + Math.max(...all.map(p => p[k]))) / 2);
    const rot = p => { const x = p[0] - c[0], y = p[1] - c[1], z = p[2] - c[2], x1 = x * ca - y * sa, y1 = x * sa + y * ca; return [x1, y1 * se + z * ce, y1 * ce - z * se]; };     // [right, up, away]
    const R = quads.map(q => ({ q, p: q.pts.map(rot) })), ex = Math.max(1e-6, ...R.flatMap(r => r.p.map(p => Math.abs(p[0])))), ey = Math.max(1e-6, ...R.flatMap(r => r.p.map(p => Math.abs(p[1])))), k = Math.min((W / 2 - 14) / ex, (H / 2 - 14) / ey);
    R.sort((a, b) => b.p.reduce((s, p) => s + p[2], 0) - a.p.reduce((s, p) => s + p[2], 0));
    for (const r of R) { const [a, b, d] = r.p, n = [(b[1] - a[1]) * (d[2] - a[2]) - (b[2] - a[2]) * (d[1] - a[1]), (b[2] - a[2]) * (d[0] - a[0]) - (b[0] - a[0]) * (d[2] - a[2]), (b[0] - a[0]) * (d[1] - a[1]) - (b[1] - a[1]) * (d[0] - a[0])], l = Math.hypot(...n) || 1, shade = 0.55 + 0.45 * Math.abs(n[1] * 0.8 + n[2] * 0.6) / l;
      g.beginPath(); r.p.forEach((p, i) => { const x = W / 2 + p[0] * k, y = H / 2 - p[1] * k; if (i) g.lineTo(x, y); else g.moveTo(x, y); }); g.closePath();
      g.fillStyle = r.q.bent ? `rgb(${Math.round(225 * shade)},${Math.round(95 * shade)},${Math.round(70 * shade)})` : `rgb(${Math.round(230 * shade)},${Math.round(150 * shade)},${Math.round(45 * shade)})`; g.fill(); g.strokeStyle = 'rgba(90,50,0,.55)'; g.lineWidth = 0.6; g.stroke(); }
  }
  // the board from above with the bent strips
  function topSvg(D, s) {
    const B = D.board || {}, w = num(B.w, 0), hgt = num(B.h, 0); if (!(w > 0 && hgt > 0)) return '';
    const k = Math.min(520 / w, 260 / hgt, 14), flex = (D.pcb && D.pcb.flex) || {};
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-1 -1 ${(w * k + 2).toFixed(0)} ${(hgt * k + 2).toFixed(0)}" width="${(w * k + 2).toFixed(0)}" style="max-width:100%;height:auto;font:11px system-ui,sans-serif">
<rect x="0" y="0" width="${(w * k).toFixed(1)}" height="${(hgt * k).toFixed(1)}" rx="3" fill="#d98a1f" fill-opacity=".35" stroke="#b06c10"/>
${(flex.stiffeners || []).map(st => `<polygon points="${(st.pts || []).map(p => (p[0] * k).toFixed(1) + ',' + (p[1] * k).toFixed(1)).join(' ')}" fill="#4d7fd6" fill-opacity=".45" stroke="#2c5bb0"/>`).join('')}
${(s.bends || []).map(b => { const [z0, z1] = zone(b); return b.axis === 'y' ? `<rect x="0" y="${(z0 * k).toFixed(1)}" width="${(w * k).toFixed(1)}" height="${((z1 - z0) * k).toFixed(1)}" fill="#d33" fill-opacity=".3"/><line x1="0" y1="${(num(b.pos, 0) * k).toFixed(1)}" x2="${(w * k).toFixed(1)}" y2="${(num(b.pos, 0) * k).toFixed(1)}" stroke="#d33" stroke-dasharray="6 3"/>` : `<rect x="${(z0 * k).toFixed(1)}" y="0" width="${((z1 - z0) * k).toFixed(1)}" height="${(hgt * k).toFixed(1)}" fill="#d33" fill-opacity=".3"/><line x1="${(num(b.pos, 0) * k).toFixed(1)}" y1="0" x2="${(num(b.pos, 0) * k).toFixed(1)}" y2="${(hgt * k).toFixed(1)}" stroke="#d33" stroke-dasharray="6 3"/>`; }).join('')}
${(D.components || []).filter(c => c.pcb && c.pcb.x != null).map(c => `<circle cx="${(c.pcb.x * k).toFixed(1)}" cy="${(c.pcb.y * k).toFixed(1)}" r="2" fill="#333"/>`).join('')}</svg>`;
  }

  function open(root, P) {
    const esc = P.esc; let D = P.design();
    if (!(D.board && D.board.w > 0)) { root.innerHTML = '<div class="pilot-main"><div class="card">This design has no board yet. Make the PCB first (the PCB view, Generate PCB), then open FlexPilot.</div></div>'; return; }
    const s = Object.assign({ bends: [] }, P.settings('flex')), view = { turn: -35, tilt: 25 }; let timer = 0;
    const save = () => { clearTimeout(timer); timer = setTimeout(() => P.saveSettings('flex', s), 500); };
    const box = c => { try { return typeof Pcb !== 'undefined' && Pcb.fpBox ? Pcb.fpBox(c, 0) : null; } catch (e) { return null; } };
    const exec = async (input) => { if (typeof Engine === 'undefined') throw new Error('The design cannot be changed here.'); const r = await Engine.exec('set_flex', input, 'agent'); if (r && r.error) throw new Error(r.error); D = P.design(); return r; };
    root.innerHTML = `<div class="pilot-side"><div class="card"><h3>Flex board</h3><div id="fxBoard"></div></div><div class="card"><h3>Stiffeners</h3><div id="fxStiff"></div></div>
      <div class="card"><h3>About</h3><p class="note">A stiffener is a stiff plate glued under a connector or a row of parts. Bends belong between the stiffeners. The radius rule is the usual one of the flex design standard (IPC-2223); your fab may ask for more.</p></div></div>
      <div class="pilot-main"><div class="card"><h3>Bends</h3><div id="fxBends"></div><div class="row" style="gap:6px;margin-top:8px"><button id="fxAdd" class="primary">Add a bend</button></div></div><div id="fxOut"></div></div>`;
    const $ = q => root.querySelector(q), flex = () => (D.pcb && D.pcb.flex) || {};
    const layersOf = () => { try { return +(typeof Pcb !== 'undefined' ? Pcb.rules().layers : (D.rules || {}).layers) || 2; } catch (e) { return 2; } }, presetOf = () => { try { return String((typeof Pcb !== 'undefined' ? Pcb.rules().preset : (D.rules || {}).preset) || ''); } catch (e) { return ''; } };
    function drawSide() {
      const f = flex(), conn = (D.components || []).filter(c => c.pcb && c.type === 'connector');
      $('#fxBoard').innerHTML = f.on ? `<div class="field"><label>Thickness (mm)</label><select id="fxTh">${[...new Set([...thicknesses(layersOf()), f.thickness || 0.12])].sort((a, b) => a - b).map(t => `<option${Math.abs(t - (f.thickness || 0.12)) < 1e-6 ? ' selected' : ''}>${t}</option>`).join('')}</select></div><p class="note">${rd(D.board.w)} × ${rd(D.board.h)} mm, ${copperLayers(D)} copper layer${copperLayers(D) > 1 ? 's' : ''} with tracks. <a href="#" id="fxOff">Make it a rigid board again</a></p>`
        + (/flex/.test(presetOf()) ? `<p class="note">Design rules: JLCPCB flex.</p>` : `<p class="note">The design rules are still those of a rigid board. A flex board needs 0.3 mm from copper to the edge, and its regular via is 0.55 / 0.3 mm.</p><button id="fxRules">Use the JLCPCB flex rules</button>`)
        : `<p class="note">The board is a rigid board now.</p><button id="fxOn" class="primary">Make it a flex board</button>`;
      $('#fxStiff').innerHTML = `${(f.stiffeners || []).map(x => `<div class="small" style="margin:3px 0"><b>${esc(x.name)}</b> <span class="muted">${esc(x.material)} ${x.thickness} mm, ${esc(x.side)}</span></div>`).join('') || '<p class="note" style="margin-top:0">None yet.</p>'}
        ${conn.length ? `<div class="field"><label>Under</label><select id="fxRef">${conn.map(c => `<option>${esc(c.ref)}</option>`).join('')}</select></div>` : '<p class="note">The board has no connector to put a stiffener under.</p>'}
        <div class="field"><label>Material</label><select id="fxMat"><option value="PI">Polyimide 0.2 mm</option><option value="FR4">FR-4 0.2 mm</option><option value="steel">Steel 0.2 mm</option></select></div>
        <div class="row" style="gap:6px;flex-wrap:wrap">${conn.length ? '<button id="fxStAdd">Add a stiffener</button>' : ''}${(f.stiffeners || []).length ? '<button id="fxStClear">Remove all</button>' : ''}</div>`;
    }
    function drawBends() {
      $('#fxBends').innerHTML = s.bends.length ? `<table class="pt"><tr><th>Name</th><th>Fold line</th><th class="num">At (mm)</th><th class="num">Radius (mm)</th><th class="num">Angle (°)</th><th>Use</th><th>Folds</th><th></th></tr>${s.bends.map((b, i) => `<tr data-i="${i}"><td><input data-k="name" value="${esc(b.name || '')}" style="width:110px"></td>
        <td><select data-k="axis"><option value="x"${b.axis !== 'y' ? ' selected' : ''}>top to bottom</option><option value="y"${b.axis === 'y' ? ' selected' : ''}>left to right</option></select></td>
        <td class="num"><input data-k="pos" class="n" value="${b.pos}" style="width:62px"></td><td class="num"><input data-k="radius" class="n" value="${b.radius}" style="width:62px"></td><td class="num"><input data-k="angle" class="n" value="${b.angle}" style="width:56px"></td>
        <td><select data-k="kind"><option value="static"${b.kind !== 'dynamic' ? ' selected' : ''}>bent once</option><option value="dynamic"${b.kind === 'dynamic' ? ' selected' : ''}>keeps moving</option></select></td>
        <td><select data-k="down"><option value=""${b.down ? '' : ' selected'}>up</option><option value="1"${b.down ? ' selected' : ''}>down</option></select></td><td><button data-del="${i}">Remove</button></td></tr>`).join('')}</table>` : '<p class="note" style="margin:0">No bend yet. A bend is a line across the board where it folds, with the radius of the fold and the angle.</p>';
    }
    function drawOut() {
      const F = check(D, s, { box }), ax = s.bends.some(b => b.axis === 'y') && !s.bends.some(b => b.axis !== 'y') ? 'y' : 'x', len = ax === 'y' ? D.board.h : D.board.w, cls = { bad: 'bad', warn: 'warn', good: 'good', note: 'muted' };
      $('#fxOut').innerHTML = `<div class="card"><h3>Checks</h3>${F.map(x => `<p class="${cls[x.level]}" style="margin:4px 0">${x.level === 'bad' || x.level === 'warn' ? '⚠ ' : x.level === 'good' ? '✓ ' : ''}${esc(x.text)}</p>`).join('')}</div>
        <div class="card"><h3>The board from above</h3><div style="color:var(--text)">${topSvg(D, s)}</div><div class="small muted" style="margin-top:6px">orange: flex · red: bent strips and fold lines · blue: stiffeners · dots: parts</div></div>
        ${s.bends.length ? `<div class="card"><h3>Folded shape</h3><div style="color:var(--text)">${sideSvg(len, s.bends.filter(b => (b.axis === 'y' ? 'y' : 'x') === ax), flex().thickness || 0.12)}</div>${s.bends.some(b => (b.axis === 'y' ? 'y' : 'x') !== ax) ? '<p class="note">Bends across the other direction are not in this view.</p>' : ''}</div>
          <div class="card"><h3>Folded shape in 3D</h3><canvas id="fx3d" style="width:100%;max-width:640px;height:320px;display:block;cursor:grab;touch-action:none"></canvas><div class="small muted" style="margin-top:6px">Drag to turn it. Orange: flat areas · red: bent strips. The board alone, without its parts and without the case.</div></div>` : ''}`;
      const cv = $('#fx3d'); if (cv) { const quads = mesh(len, ax === 'y' ? D.board.w : D.board.h, s.bends.filter(b => (b.axis === 'y' ? 'y' : 'x') === ax)), paint = () => draw3d(cv, quads, view); paint();
        cv.onpointerdown = e => { const x0 = e.clientX, y0 = e.clientY, t0 = view.turn, e0 = view.tilt; cv.setPointerCapture(e.pointerId); cv.onpointermove = m => { view.turn = t0 + (m.clientX - x0) * 0.5; view.tilt = Math.max(-89, Math.min(89, e0 + (m.clientY - y0) * 0.5)); paint(); }; cv.onpointerup = () => { cv.onpointermove = null; }; }; }
    }
    const all = () => { drawSide(); drawBends(); drawOut(); };
    const onClick = async e => {
      const t = e.target;
      try {
        if (t.id === 'fxRules') { const r = await Engine.exec('set_design_rules', { preset: flexPreset(layersOf()) }, 'agent'); if (r && r.error) throw new Error(r.error); D = P.design(); }
        else if (t.id === 'fxOn') await exec({ flex: true }); else if (t.id === 'fxOff') { e.preventDefault(); await exec({ flex: false }); }
        else if (t.id === 'fxStAdd') await exec({ stiffeners: [{ ref: $('#fxRef').value, margin: 1, material: $('#fxMat').value, thickness: 0.2 }] });
        else if (t.id === 'fxStClear') await exec({ clear_stiffeners: true, flex: true });
        else if (t.id === 'fxAdd') { const th = flex().thickness || 0.12, n = s.bends.length; s.bends.push({ name: 'Bend ' + (n + 1), axis: 'x', pos: rd(D.board.w * (n + 1) / (n + 2)), radius: Math.max(1, minRadius(th, copperLayers(D), 'static')), angle: 90, kind: 'static' }); save(); }
        else if (t.dataset.del != null) { s.bends.splice(+t.dataset.del, 1); save(); }
        else return;
        all();
      } catch (er) { P.toast(er.message, 7000); }
    };
    const onChange = async e => {
      const t = e.target, row = t.closest('tr[data-i]');
      if (t.id === 'fxTh') { try { await exec({ thickness: +t.value }); } catch (er) { P.toast(er.message, 7000); } all(); return; }
      if (!row || !t.dataset.k) return; const b = s.bends[+row.dataset.i], k = t.dataset.k;
      if (k === 'name') b.name = t.value.slice(0, 40); else if (k === 'axis' || k === 'kind') b[k] = t.value; else if (k === 'down') b.down = !!t.value; else { const v = P.parseValue(t.value); if (isFinite(v) && (k !== 'radius' || v > 0)) b[k] = v; }
      save(); drawBends(); drawOut();
    };
    root.addEventListener('click', onClick); root.addEventListener('change', onChange);
    all();
    return () => { const pending = !!timer; clearTimeout(timer); if (pending) P.saveSettings('flex', s); root.removeEventListener('click', onClick); root.removeEventListener('change', onChange); };
  }
  return { thicknesses, flexPreset, minRadius, zone, check, profile, mesh, draw3d, sideSvg, topSvg, copperLayers, open, FACTOR };
})();
if (typeof Pilots !== 'undefined') Pilots.register({ id: 'flex', name: 'FlexPilot', icon: '〰', blurb: 'Flexible boards: bends, stiffeners, checks',
  long: 'Makes the board a flex board, puts stiffeners under connectors, and checks every bend: radius, vias, parts and tracks in the bent area. Shows the folded shape from the side.', open: FlexPilot.open });
if (typeof module !== 'undefined') module.exports = FlexPilot;
