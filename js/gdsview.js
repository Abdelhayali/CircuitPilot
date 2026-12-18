'use strict';
// A GDSII reader and layout viewer for ChipPilot: reads a .gds file in the browser and draws it on a canvas with pan,
// zoom and a switch per layer. Cells are drawn through their references (nothing is flattened), parts of the chip
// outside the view are skipped and cells smaller than a pixel become a dot, so a block of some thousand cells stays smooth.
const GdsView = (() => {
  // the layers of the open processes by GDS layer/datatype: [name, colour, shown at first]
  const SKY130 = { '64/20': ['nwell', '#5a6a3a', 0], '65/20': ['diff', '#c8a24a', 0], '65/44': ['tap', '#b48a3a', 0], '66/20': ['poly', '#e0483e', 1], '66/44': ['licon', '#9a9a9a', 0], '67/20': ['li1', '#c58a4f', 1], '67/44': ['mcon', '#cfcfcf', 0],
    '68/20': ['met1', '#4f8bff', 1], '68/44': ['via', '#dfe6ff', 0], '69/20': ['met2', '#e56fd0', 1], '69/44': ['via2', '#ffd9f6', 0], '70/20': ['met3', '#3ecf8e', 1], '70/44': ['via3', '#d4ffe9', 0], '71/20': ['met4', '#f0b429', 1], '71/44': ['via4', '#fff0c2', 0], '72/20': ['met5', '#b07cff', 1],
    '93/44': ['nsdm', '#666', 0], '94/20': ['psdm', '#666', 0], '95/20': ['hvtp', '#666', 0], '78/44': ['hvi', '#666', 0], '81/4': ['cell area', '#555', 0], '235/4': ['outline', '#8a94a6', 1], '236/0': ['cell outline', '#555', 0], '122/16': ['pad', '#aaa', 0] };
  // IHP SG13G2: drawing layers are datatype 0; pins 2, fill 22, text 25 are named after their layer and hidden at first
  const SG13 = { '1/0': ['Activ', '#c8a24a', 0], '5/0': ['GatPoly', '#e0483e', 1], '6/0': ['Cont', '#9a9a9a', 0], '7/0': ['nSD', '#666', 0], '14/0': ['pSD', '#666', 0], '31/0': ['NWell', '#5a6a3a', 0], '8/0': ['Metal1', '#4f8bff', 1], '19/0': ['Via1', '#dfe6ff', 0],
    '10/0': ['Metal2', '#e56fd0', 1], '29/0': ['Via2', '#ffd9f6', 0], '30/0': ['Metal3', '#3ecf8e', 1], '49/0': ['Via3', '#d4ffe9', 0], '50/0': ['Metal4', '#f0b429', 1], '66/0': ['Via4', '#fff0c2', 0], '67/0': ['Metal5', '#2cc5d2', 1], '125/0': ['TopVia1', '#cfefff', 0],
    '126/0': ['TopMetal1', '#ff8f4a', 1], '133/0': ['TopVia2', '#ffe1cc', 0], '134/0': ['TopMetal2', '#b07cff', 1], '9/0': ['Passiv (pad opening)', '#e8e8e8', 1], '39/0': ['EdgeSeal', '#8a94a6', 1], '189/0': ['outline', '#8a94a6', 1], '189/4': ['outline', '#8a94a6', 1], '46/0': ['ThickGateOx', '#666', 0], '41/0': ['dfpad', '#777', 0] };
  const SG13_DT = { 2: ' pin', 22: ' fill', 23: ' no fill', 25: ' text', 1: ' label', 4: ' boundary', 29: ' slit' };
  const PALETTE = ['#4f8bff', '#e56fd0', '#3ecf8e', '#f0b429', '#b07cff', '#2cc5d2', '#ff8f4a', '#e0483e', '#9aa6b5', '#c58a4f'];

  // 8-byte GDS real: sign, exponent (base 16, excess 64), 56-bit fraction
  function real8(dv, o) {
    const b0 = dv.getUint8(o), sign = b0 & 0x80 ? -1 : 1, exp = (b0 & 0x7f) - 64;
    let m = 0;
    for (let i = 1; i < 8; i++) m = m * 256 + dv.getUint8(o + i);
    return sign * (m / 72057594037927936) * Math.pow(16, exp);
  }
  // { cells: Map(name → cell), top, dbu (µm per database unit), layers: ['68/20', ...] }
  // cell: { name, shapes: Map(layer → [Int32Array x0,y0,x1,y1…]), paths: Map(layer → [{ w, xy }]), refs: [{ name, x, y, mirror, angle, mag, cols, rows, dx, dy }], bbox }
  function parse(buf) {
    const dv = new DataView(buf instanceof ArrayBuffer ? buf : buf.buffer, buf.byteOffset || 0, buf.byteLength), n = dv.byteLength, dec = new TextDecoder('latin1');
    const cells = new Map(), layers = new Set();
    let dbu = 0.001, cell = null, el = null, o = 0;
    const str = (a, len) => dec.decode(new Uint8Array(dv.buffer, dv.byteOffset + a, len)).replace(/\0+$/, '');
    while (o + 4 <= n) {
      const len = dv.getUint16(o), type = dv.getUint8(o + 2), d = o + 4, dl = len - 4;
      if (len < 4 || o + len > n) break;                         // a cut-off file: keep what was read
      switch (type) {
        case 0x03: dbu = real8(dv, d + 8) * 1e6; break;                                       // UNITS: metres per database unit
        case 0x05: cell = { name: '', shapes: new Map(), paths: new Map(), refs: [], bbox: null }; break;
        case 0x06: if (cell) { cell.name = str(d, dl); cells.set(cell.name, cell); } break;
        case 0x07: cell = null; break;
        case 0x08: case 0x2d: el = { k: 'poly', layer: 0, dt: 0 }; break;                    // BOUNDARY, BOX
        case 0x09: el = { k: 'path', layer: 0, dt: 0, w: 0 }; break;
        case 0x0a: el = { k: 'ref', x: 0, y: 0, mirror: false, angle: 0, mag: 1, cols: 1, rows: 1, dx: [0, 0], dy: [0, 0] }; break;
        case 0x0b: el = { k: 'aref', x: 0, y: 0, mirror: false, angle: 0, mag: 1, cols: 1, rows: 1, dx: [0, 0], dy: [0, 0] }; break;
        case 0x0c: el = { k: 'text' }; break;
        case 0x0d: if (el) el.layer = dv.getInt16(d); break;
        case 0x0e: case 0x2e: if (el) el.dt = dv.getInt16(d); break;
        case 0x0f: if (el) el.w = Math.abs(dv.getInt32(d)); break;
        case 0x12: if (el) el.name = str(d, dl); break;
        case 0x13: if (el) { el.cols = dv.getInt16(d); el.rows = dv.getInt16(d + 2); } break;
        case 0x1a: if (el) el.mirror = !!(dv.getUint16(d) & 0x8000); break;
        case 0x1b: if (el) el.mag = real8(dv, d); break;
        case 0x1c: if (el) el.angle = real8(dv, d); break;
        case 0x10: if (el) { const c = dl >> 2, xy = new Int32Array(c); for (let i = 0; i < c; i++) xy[i] = dv.getInt32(d + i * 4); el.xy = xy; } break;
        case 0x11:
          if (cell && el && el.xy) {
            if (el.k === 'poly' || el.k === 'path') {
              const key = el.layer + '/' + el.dt; layers.add(key);
              const m = el.k === 'poly' ? cell.shapes : cell.paths;
              if (!m.has(key)) m.set(key, []);
              m.get(key).push(el.k === 'poly' ? el.xy : { w: el.w, xy: el.xy });
            } else if (el.k === 'ref' || el.k === 'aref') {
              el.x = el.xy[0]; el.y = el.xy[1];
              if (el.k === 'aref' && el.xy.length >= 6) { el.dx = [(el.xy[2] - el.x) / (el.cols || 1), (el.xy[3] - el.y) / (el.cols || 1)]; el.dy = [(el.xy[4] - el.x) / (el.rows || 1), (el.xy[5] - el.y) / (el.rows || 1)]; }
              delete el.xy; cell.refs.push(el);
            }
          }
          el = null; break;
      }
      o += len;
    }
    // the top cell: the one no other cell refers to (the largest when there are several)
    const used = new Set(); for (const c of cells.values()) for (const r of c.refs) used.add(r.name);
    const box = c => {
      if (c.bbox) return c.bbox;
      c.bbox = [0, 0, 0, 0];                                   // guards a cell that refers to itself
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      const add = (x, y) => { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; };
      for (const list of c.shapes.values()) for (const xy of list) for (let i = 0; i < xy.length; i += 2) add(xy[i], xy[i + 1]);
      for (const list of c.paths.values()) for (const p of list) for (let i = 0; i < p.xy.length; i += 2) { add(p.xy[i] - p.w / 2, p.xy[i + 1] - p.w / 2); add(p.xy[i] + p.w / 2, p.xy[i + 1] + p.w / 2); }
      for (const r of c.refs) {
        const t = cells.get(r.name); if (!t) continue;
        const b = box(t); if (b[0] > b[2]) continue;
        const [a, bb, cc, dd] = matrix(r);
        for (const [ci, ri] of [[0, 0], [r.cols - 1, 0], [0, r.rows - 1], [r.cols - 1, r.rows - 1]]) {
          const ox = r.x + ci * r.dx[0] + ri * r.dy[0], oy = r.y + ci * r.dx[1] + ri * r.dy[1];
          for (const [px, py] of [[b[0], b[1]], [b[2], b[1]], [b[0], b[3]], [b[2], b[3]]]) add(a * px + cc * py + ox, bb * px + dd * py + oy);
        }
      }
      c.bbox = x0 === Infinity ? [0, 0, -1, -1] : [x0, y0, x1, y1];
      return c.bbox;
    };
    for (const c of cells.values()) box(c);
    const area = c => Math.max(0, c.bbox[2] - c.bbox[0]) * Math.max(0, c.bbox[3] - c.bbox[1]);
    const tops = [...cells.values()].filter(c => !used.has(c.name)).sort((a, b) => area(b) - area(a));
    const count = (c, seen = new Map()) => { if (seen.has(c.name)) return seen.get(c.name); seen.set(c.name, 0); let k = 0; for (const r of c.refs) { const t = cells.get(r.name); if (t) k += r.cols * r.rows * (1 + count(t, seen)); } seen.set(c.name, k); return k; };
    const top = tops[0] || [...cells.values()][0] || null;
    return { cells, top: top ? top.name : '', dbu, layers: [...layers].sort((a, b) => parseInt(a) - parseInt(b) || parseInt(a.split('/')[1]) - parseInt(b.split('/')[1])), instances: top ? count(top) : 0 };
  }
  // a reference as a 2x2 matrix [a b c d]: x' = a·x + c·y, y' = b·x + d·y (mirror about x first, then rotate, then scale)
  function matrix(r) {
    const t = (r.angle || 0) * Math.PI / 180, cs = Math.round(Math.cos(t) * 1e9) / 1e9, sn = Math.round(Math.sin(t) * 1e9) / 1e9, m = r.mag || 1, f = r.mirror ? -1 : 1;
    return [m * cs, m * sn, -m * sn * f, m * cs * f];
  }
  // which process a file is from, by its layer numbers
  const techOf = layers => layers.includes('134/0') || layers.includes('126/0') || (layers.includes('8/0') && layers.includes('5/0')) ? 'sg13' : layers.includes('68/20') || layers.includes('67/20') ? 'sky130' : '';
  // [name, colour, shown at first] of a layer. Pins, labels and fill are named after their layer and hidden at first.
  function layerInfo(key, i, tech) {
    const [l, d] = key.split('/');
    if (tech === 'sg13') {
      if (SG13[key]) return SG13[key];
      const base = SG13[l + '/0'];
      return base ? [base[0] + (SG13_DT[d] || ' /' + d), base[1], 0] : [key, PALETTE[i % PALETTE.length], 0];
    }
    if (SKY130[key]) return SKY130[key];
    const base = SKY130[l + '/20'];
    if (base && (d === '16' || d === '5')) return [base[0] + (d === '16' ? ' pin' : ' label'), base[1], 0];
    return [key, PALETTE[i % PALETTE.length], tech ? 0 : 1];
  }

  // draws into el: a canvas, a row of layer switches and a readout. Returns { destroy, fit }.
  function mount(el, gds, o = {}) {
    const tech = techOf(gds.layers), names = {}; gds.layers.forEach((k, i) => { names[k] = layerInfo(k, i, tech); });
    const on = {}; for (const k of gds.layers) on[k] = !!names[k][2];
    el.innerHTML = `<div style="position:relative"><canvas style="width:100%;height:${o.height || 460}px;display:block;background:#0b0d12;border:1px solid var(--line);border-radius:6px;touch-action:none;cursor:grab"></canvas>
      <div class="gv-info small" style="position:absolute;left:8px;bottom:6px;color:#aab;pointer-events:none"></div>
      <div style="position:absolute;right:8px;top:6px;display:flex;gap:4px"><button class="gv-fit" title="Show the whole layout">Fit</button><button class="gv-in">+</button><button class="gv-out">−</button></div></div>
      <div class="gv-layers small" style="display:flex;flex-wrap:wrap;gap:4px 10px;margin-top:6px"></div>`;
    const cv = el.querySelector('canvas'), info = el.querySelector('.gv-info'), lay = el.querySelector('.gv-layers');
    lay.innerHTML = gds.layers.map(k => `<label style="white-space:nowrap;cursor:pointer"><input type="checkbox" data-l="${k}"${on[k] ? ' checked' : ''}> <span style="display:inline-block;width:9px;height:9px;border-radius:2px;background:${names[k][1]}"></span> ${names[k][0]}</label>`).join('');
    const top = gds.cells.get(gds.top);
    let scale = 1, ox = 0, oy = 0, raf = 0, W = 0, H = 0, dead = false;
    function fit() {
      W = cv.clientWidth || 600; H = cv.clientHeight || 460;
      const b = top ? top.bbox : [0, 0, 1, 1], w = Math.max(1, b[2] - b[0]), h = Math.max(1, b[3] - b[1]);
      scale = Math.min((W - 24) / w, (H - 24) / h); ox = (W - w * scale) / 2 - b[0] * scale; oy = (H + h * scale) / 2 + b[1] * scale;
      draw();
    }
    const draw = () => { if (!raf && !dead) raf = requestAnimationFrame(render); };
    function render() {
      raf = 0; if (dead || !top) return;
      const dpr = window.devicePixelRatio || 1; W = cv.clientWidth || 600; H = cv.clientHeight || 460;
      if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
      const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
      // the view in database units
      const vx0 = -ox / scale, vx1 = (W - ox) / scale, vy0 = (oy - H) / scale, vy1 = oy / scale;
      let drawn = 0;
      for (const key of gds.layers) {
        if (!on[key]) continue;
        const outline = /outline|area/.test(names[key][0]);
        g.fillStyle = names[key][1]; g.strokeStyle = names[key][1]; g.globalAlpha = outline ? 0.9 : 0.55; g.beginPath();
        const stroke = [];
        const walk = (c, a, b, cc, d, tx, ty, depth) => {
          const list = c.shapes.get(key);
          if (list) for (const xy of list) {
            for (let i = 0; i < xy.length; i += 2) { const X = (a * xy[i] + cc * xy[i + 1] + tx) * scale + ox, Y = oy - (b * xy[i] + d * xy[i + 1] + ty) * scale; if (i) g.lineTo(X, Y); else g.moveTo(X, Y); }
            g.closePath(); drawn++;
          }
          const pl = c.paths.get(key);
          if (pl) for (const p of pl) stroke.push([p, a, b, cc, d, tx, ty]);
          if (depth > 24) return;
          for (const r of c.refs) {
            const t = gds.cells.get(r.name); if (!t || t.bbox[0] > t.bbox[2]) continue;
            const [ra, rb, rc, rd] = matrix(r), na = a * ra + cc * rb, nb = b * ra + d * rb, nc = a * rc + cc * rd, nd = b * rc + d * rd, tb = t.bbox;
            for (let ci = 0; ci < r.cols; ci++) for (let ri = 0; ri < r.rows; ri++) {
              const px = r.x + ci * r.dx[0] + ri * r.dy[0], py = r.y + ci * r.dx[1] + ri * r.dy[1], ntx = a * px + cc * py + tx, nty = b * px + d * py + ty;
              // the cell's box in the top cell's coordinates
              let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
              for (const [qx, qy] of [[tb[0], tb[1]], [tb[2], tb[1]], [tb[0], tb[3]], [tb[2], tb[3]]]) { const X = na * qx + nc * qy + ntx, Y = nb * qx + nd * qy + nty; if (X < x0) x0 = X; if (X > x1) x1 = X; if (Y < y0) y0 = Y; if (Y > y1) y1 = Y; }
              if (x1 < vx0 || x0 > vx1 || y1 < vy0 || y0 > vy1) continue;
              if ((x1 - x0) * scale < 1.5 && (y1 - y0) * scale < 1.5) { if (t.shapes.has(key)) g.rect(x0 * scale + ox, oy - y1 * scale, 1, 1); continue; }
              walk(t, na, nb, nc, nd, ntx, nty, depth + 1);
            }
          }
        };
        walk(top, 1, 0, 0, 1, 0, 0, 0);
        if (outline) { g.lineWidth = 1; g.stroke(); } else g.fill();
        for (const [p, a, b, cc, d, tx, ty] of stroke) {
          g.beginPath(); g.lineWidth = Math.max(1, p.w * scale); g.lineJoin = 'miter';
          for (let i = 0; i < p.xy.length; i += 2) { const X = (a * p.xy[i] + cc * p.xy[i + 1] + tx) * scale + ox, Y = oy - (b * p.xy[i] + d * p.xy[i + 1] + ty) * scale; if (i) g.lineTo(X, Y); else g.moveTo(X, Y); }
          g.stroke(); drawn++;
        }
      }
      g.globalAlpha = 1;
      // scale bar: a round length of 40 to 120 px
      const um = 80 / scale * gds.dbu, p10 = Math.pow(10, Math.floor(Math.log10(um))), bar = [1, 2, 5, 10].map(k => k * p10).find(v => v >= um * 0.6) || p10, px = bar / gds.dbu * scale;
      g.strokeStyle = '#dde'; g.fillStyle = '#dde'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(W - 14 - px, H - 12); g.lineTo(W - 14, H - 12); g.stroke();
      g.font = '11px system-ui, sans-serif'; g.textAlign = 'right'; g.fillText(bar >= 1 ? bar + ' µm' : Math.round(bar * 1000) + ' nm', W - 14, H - 17);
      const b = top.bbox;
      info.textContent = `${gds.top} · ${((b[2] - b[0]) * gds.dbu).toFixed(1)} x ${((b[3] - b[1]) * gds.dbu).toFixed(1)} µm · ${gds.instances} cells`;
    }
    const zoom = (f, cx, cy) => { const k = Math.max(1e-6, Math.min(1e3, scale * f)) / scale; ox = cx - (cx - ox) * k; oy = cy - (cy - oy) * k; scale *= k; draw(); };
    const pts = new Map(); let pinch = 0;
    const pos = e => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    cv.addEventListener('wheel', e => { e.preventDefault(); const [x, y] = pos(e); zoom(Math.exp(-e.deltaY * 0.0015), x, y); }, { passive: false });
    cv.addEventListener('pointerdown', e => { cv.setPointerCapture(e.pointerId); pts.set(e.pointerId, pos(e)); cv.style.cursor = 'grabbing'; pinch = 0; });
    cv.addEventListener('pointermove', e => {
      if (!pts.has(e.pointerId)) return;
      const was = pts.get(e.pointerId), now = pos(e); pts.set(e.pointerId, now);
      if (pts.size === 1) { ox += now[0] - was[0]; oy += now[1] - was[1]; draw(); }
      else if (pts.size === 2) { const [a, b] = [...pts.values()], dist = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinch) zoom(dist / pinch, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2); pinch = dist; }
    });
    const up = e => { pts.delete(e.pointerId); pinch = 0; if (!pts.size) cv.style.cursor = 'grab'; };
    cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
    el.addEventListener('click', e => { if (e.target.classList.contains('gv-fit')) fit(); if (e.target.classList.contains('gv-in')) zoom(1.5, W / 2, H / 2); if (e.target.classList.contains('gv-out')) zoom(1 / 1.5, W / 2, H / 2); });
    lay.addEventListener('change', e => { const k = e.target.dataset.l; if (k) { on[k] = e.target.checked; draw(); } });
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => draw()) : null; if (ro) ro.observe(cv);
    fit();
    return { fit, destroy() { dead = true; if (ro) ro.disconnect(); cancelAnimationFrame(raf); el.innerHTML = ''; }, layers: on };
  }
  return { parse, mount, matrix, real8, techOf, layerInfo };
})();
if (typeof module !== 'undefined') module.exports = GdsView;
