'use strict';
// Artwork and dieline drawing. Everything is SVG in millimetres (1 user unit = 1 mm):
//  - panelSVG(): one face of the box, upright, with its elements (text, image, icon, QR, EAN-13, shape)
//  - sheetSVG(): the flat blank: backgrounds with 3 mm bleed, every panel's artwork turned onto its place, and the
//    dieline layers (cut, fold, glue, bleed, safety, dimensions, labels) as separate groups/layers
//  - raster(): any SVG string → canvas (for the 3D textures, previews and the print PDF)
// The cut outline is the union of all pieces, and the bleed line the outline grown by 3 mm (Manifold, js/vendor).
const PackArt = (() => {
  const BLEED = 3, SAFE = 3, PT = 0.3528;   // mm per point
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const n2 = v => Math.round(v * 100) / 100;
  const COLORS = { cut: '#e4002b', fold: '#0a84ff', glue: '#f59e0b', bleed: '#00a6a6', safety: '#a855f7', dims: '#444', label: '#888' };
  const FONTS = { sans: 'Helvetica, Arial, sans-serif', serif: 'Georgia, "Times New Roman", serif', rounded: '"Trebuchet MS", "Segoe UI", sans-serif', mono: '"Courier New", monospace', condensed: '"Arial Narrow", "Roboto Condensed", Arial, sans-serif' };

  // ---------- icons (24 × 24 units, drawn in the element box) ----------
  const ICONS = {
    recycle: { name: 'Recycle', svg: c => `<g fill="none" stroke="${c}" stroke-width="1.8" stroke-linejoin="round"><path d="M9 4.5 L12 2 L15 4.5 M12 2 L12 2"/><path d="M8.2 6.3 L5 11.8 M15.8 6.3 L19 11.8 M6.5 17.5 L17.5 17.5"/><path d="M3.2 14.6 L5 11.8 L8.1 13 M20.8 14.6 L19 11.8 L15.9 13 M14.6 20 L17.5 17.5 L14.6 15"/></g><text x="12" y="23.6" font-size="3.4" text-anchor="middle" fill="${c}" font-family="Arial" font-weight="700">RECYCLE</text>` },
    fragile: { name: 'Fragile', svg: c => `<g fill="none" stroke="${c}" stroke-width="1.6" stroke-linecap="round"><path d="M7 2.5 H17 L16.4 9 A4.4 4.4 0 0 1 7.6 9 Z"/><path d="M12 13.4 V20 M8 21 H16"/><path d="M11 3 L12.6 6 L11 7.4 L12.4 10" stroke-width="1"/></g>` },
    up: { name: 'This way up', svg: c => `<g fill="${c}"><path d="M5 9 L8.5 3 L12 9 H9.7 V19 H7.3 V9 Z"/><path d="M12 9 L15.5 3 L19 9 H16.7 V19 H14.3 V9 Z"/><rect x="4" y="20.5" width="16" height="1.8"/></g>` },
    dry: { name: 'Keep dry', svg: c => `<g fill="none" stroke="${c}" stroke-width="1.6" stroke-linecap="round"><path d="M3 11 A9 8 0 0 1 21 11 Z" fill="${c}"/><path d="M12 11 V19 A2 2 0 0 1 8 19"/><path d="M5 3 V5 M9 1.5 V3.5 M15 1.5 V3.5 M19 3 V5" stroke-width="1.2"/></g>` },
    ce: { name: 'CE mark', svg: c => `<g fill="none" stroke="${c}" stroke-width="2.4"><path d="M11 6.2 A6 6 0 1 0 11 17.8"/><path d="M21 6.2 A6 6 0 1 0 21 17.8 M15.4 12 H20"/></g>` },
    weee: { name: 'WEEE bin', svg: c => `<g fill="none" stroke="${c}" stroke-width="1.4" stroke-linejoin="round"><path d="M6.5 6 H17.5 L16.3 19 H7.7 Z"/><path d="M5 6 H19 M10 4 H14"/><circle cx="9" cy="20.3" r="1.1"/><circle cx="15" cy="20.3" r="1.1"/><path d="M3.5 3 L20.5 21 M20.5 3 L3.5 21" stroke-width="1.6"/></g><rect x="5" y="22.4" width="14" height="1.4" fill="${c}"/>` },
    ukca: { name: 'UKCA', svg: c => `<g fill="${c}" font-family="Arial" font-weight="700" text-anchor="middle"><text x="12" y="11" font-size="8.6">UK</text><text x="12" y="21" font-size="8.6">CA</text></g>` },
    fcc: { name: 'FCC', svg: c => `<text x="12" y="16" font-size="10" text-anchor="middle" font-family="Arial" font-weight="700" font-style="italic" fill="${c}">FCC</text>` },
    rohs: { name: 'RoHS', svg: c => `<rect x="1.5" y="6" width="21" height="12" rx="2" fill="none" stroke="${c}" stroke-width="1.4"/><text x="12" y="15.5" font-size="7.4" text-anchor="middle" font-family="Arial" font-weight="700" fill="${c}">RoHS</text>` },
    battery: { name: 'Battery', svg: c => `<g fill="none" stroke="${c}" stroke-width="1.6"><rect x="3" y="8" width="16" height="9" rx="1.5"/><rect x="19" y="10.5" width="2.2" height="4" fill="${c}"/><path d="M6.5 12.5 H9.5 M13 12.5 H16 M14.5 11 V14"/></g>` },
    age3: { name: 'Not for 0–3 years', svg: c => `<circle cx="12" cy="12" r="10" fill="none" stroke="${c}" stroke-width="1.8"/><text x="12" y="15.2" font-size="8" text-anchor="middle" font-family="Arial" font-weight="700" fill="${c}">0-3</text><path d="M5 5 L19 19" stroke="${c}" stroke-width="1.8"/>` },
    usb: { name: 'USB', svg: c => `<g fill="none" stroke="${c}" stroke-width="1.5" stroke-linecap="round"><path d="M12 2.5 V20"/><path d="M9.5 5 L12 2.5 L14.5 5"/><path d="M12 15 L7 11 V8.5 M12 12.5 L17 9 V7"/><circle cx="7" cy="7.4" r="1.2" fill="${c}"/><rect x="16" y="5.6" width="2" height="2" fill="${c}"/><circle cx="12" cy="20.5" r="1.6" fill="${c}"/></g>` },
    bluetooth: { name: 'Bluetooth', svg: c => `<path d="M7 7 L17 16 L12 20.5 V3.5 L17 8 L7 17" fill="none" stroke="${c}" stroke-width="1.8" stroke-linejoin="round"/>` },
    wifi: { name: 'Wi-Fi', svg: c => `<g fill="none" stroke="${c}" stroke-width="1.8" stroke-linecap="round"><path d="M2.5 9 A13 13 0 0 1 21.5 9"/><path d="M5.8 12.4 A8.5 8.5 0 0 1 18.2 12.4"/><path d="M9 15.8 A4 4 0 0 1 15 15.8"/></g><circle cx="12" cy="19" r="1.6" fill="${c}"/>` },
    star: { name: 'Star', svg: c => `<path d="M12 2.5 L14.8 9 L21.8 9.4 L16.4 13.9 L18.2 20.8 L12 17 L5.8 20.8 L7.6 13.9 L2.2 9.4 L9.2 9 Z" fill="${c}"/>` },
    check: { name: 'Check', svg: c => `<circle cx="12" cy="12" r="10" fill="${c}"/><path d="M7 12.5 L10.5 16 L17 8.5" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>` },
    leaf: { name: 'Eco', svg: c => `<path d="M20 3 C9 3 4 8.5 4 15 C4 17 4.6 18.5 5.4 19.6 C8 13 12 10 16 8.6 C12.2 11 9 14.5 7.2 21 C8.4 21.6 9.8 22 11 22 C17.5 22 20.5 15 20 3 Z" fill="${c}"/>` },
  };

  // ---------- QR (qrcode-generator, cdnjs) ----------
  function qrSVG(data, x, y, w, h, color) {
    const s = Math.min(w, h);
    if (typeof qrcode !== 'function') return `<rect x="${x}" y="${y}" width="${s}" height="${s}" fill="#fff" stroke="${color}" stroke-width="0.3"/><text x="${x + s / 2}" y="${y + s / 2}" font-size="${s / 8}" text-anchor="middle" font-family="Arial" fill="${color}">QR</text>`;
    const q = qrcode(0, 'M'); q.addData(String(data || 'https://example.com')); q.make();
    const n = q.getModuleCount(), m = s / (n + 8); let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${n2(x + (c + 4) * m)} ${n2(y + (r + 4) * m)}h${n2(m)}v${n2(m)}h${-n2(m)}z`;
    return `<rect x="${x}" y="${y}" width="${s}" height="${s}" fill="#fff"/><path d="${d}" fill="${color}"/>`;
  }

  // ---------- EAN-13 ----------
  const EAN_L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
  const EAN_R = EAN_L.map(p => p.split('').map(b => b === '1' ? '0' : '1').join(''));
  const EAN_G = EAN_R.map(p => p.split('').reverse().join(''));
  const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];
  const eanCheck = d12 => { let s = 0; for (let i = 0; i < 12; i++) s += +d12[i] * (i % 2 ? 3 : 1); return (10 - s % 10) % 10; };
  function eanFix(digits) {
    const d = String(digits || '').replace(/\D/g, '');
    if (d.length === 12) return d + eanCheck(d);
    if (d.length === 13 && eanCheck(d.slice(0, 12)) === +d[12]) return d;
    return null;
  }
  function eanSVG(digits, x, y, w, h, color) {
    const d = eanFix(digits);
    if (!d) return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#fff" stroke="${color}" stroke-width="0.3" stroke-dasharray="1 1"/><text x="${x + w / 2}" y="${y + h / 2}" font-size="${Math.min(h / 5, 3.5)}" text-anchor="middle" font-family="Arial" fill="${color}">EAN-13 barcode here</text>`;
    let bits = '101'; const par = PARITY[+d[0]];
    for (let i = 1; i <= 6; i++) bits += (par[i - 1] === 'L' ? EAN_L : EAN_G)[+d[i]];
    bits += '01010'; for (let i = 7; i <= 12; i++) bits += EAN_R[+d[i]]; bits += '101';
    const m = w / 113, x0 = x + 11 * m, txt = Math.min(h * 0.16, m * 9), bh = h - txt * 1.1, guard = i => i < 3 || (i >= 45 && i < 50) || i >= 92;
    let p = '';
    for (let i = 0; i < 95; i++) if (bits[i] === '1') p += `M${n2(x0 + i * m)} ${n2(y)}h${n2(m)}v${n2(guard(i) ? bh + txt * 0.5 : bh)}h${-n2(m)}z`;
    const T = (s, cx) => `<text x="${n2(cx)}" y="${n2(y + h - 0.2)}" font-size="${n2(txt)}" text-anchor="middle" font-family="'OCR B', 'Courier New', monospace" fill="${color}" letter-spacing="${n2(m * 1.6)}">${s}</text>`;
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#fff"/><path d="${p}" fill="${color}"/>` + T(d[0], x + 6 * m) + T(d.slice(1, 7), x0 + 24 * m) + T(d.slice(7), x0 + 70 * m);
  }

  // ---------- text with word wrap (measured with a canvas) ----------
  const ctx = (() => { try { return document.createElement('canvas').getContext('2d'); } catch (e) { return null; } })();
  function wrap(text, fontFamily, weight, sizeMm, maxW) {
    const out = [];
    const width = s => { if (!ctx) return s.length * sizeMm * 0.5; ctx.font = `${weight} 100px ${fontFamily}`; return ctx.measureText(s).width / 100 * sizeMm; };
    for (const para of String(text || '').split('\n')) {
      if (!para.trim()) { out.push(''); continue; }
      const bullet = /^\s*[-•*]\s+/.test(para), words = para.replace(/^\s*[-•*]\s+/, '').split(/\s+/);
      let line = bullet ? '• ' : '';
      for (const w of words) {
        const tryL = line && line !== '• ' ? line + ' ' + w : line + w;
        if (width(tryL) > maxW && line && line !== '• ') { out.push(line); line = (bullet ? '  ' : '') + w; } else line = tryL;
      }
      out.push(line);
    }
    return out;
  }
  // lines that fit the box (for validation: overflow)
  function textLayout(e) {
    const size = (e.size || 10) * PT, lh = size * (e.lh || 1.22), fam = FONTS[e.font] || FONTS.sans;
    const lines = wrap(e.text, fam, e.weight || 400, size, Math.max(1, e.w));
    return { lines, size, lh, fam, overflow: lines.length * lh > e.h + size * 0.3 };
  }

  function elementSVG(e, res) {
    const c = e.color || '#111';
    if (e.type === 'text') {
      const L = textLayout(e), ax = e.align === 'center' ? e.x + e.w / 2 : e.align === 'right' ? e.x + e.w : e.x, anchor = e.align === 'center' ? 'middle' : e.align === 'right' ? 'end' : 'start';
      const max = Math.max(1, Math.floor((e.h + L.size * 0.3) / L.lh));
      return `<text font-family="${esc(L.fam)}" font-size="${n2(L.size)}" font-weight="${e.weight || 400}"${e.italic ? ' font-style="italic"' : ''} fill="${c}" text-anchor="${anchor}">` +
        L.lines.slice(0, max).map((l, i) => `<tspan x="${n2(ax)}" y="${n2(e.y + L.size * 0.86 + i * L.lh)}" xml:space="preserve">${esc(l)}</tspan>`).join('') + '</text>';
    }
    if (e.type === 'rect') return `<rect x="${e.x}" y="${e.y}" width="${e.w}" height="${e.h}" rx="${e.radius || 0}" fill="${e.fill || c}"${e.stroke ? ` stroke="${e.stroke}" stroke-width="0.4"` : ''}/>`;
    if (e.type === 'icon') { const I = ICONS[e.icon] || ICONS.star, s = Math.min(e.w, e.h) / 24; return `<g transform="translate(${n2(e.x + (e.w - 24 * s) / 2)} ${n2(e.y + (e.h - 24 * s) / 2)}) scale(${n2(s * 1000) / 1000})">${I.svg(c)}</g>`; }
    if (e.type === 'qr') return qrSVG(e.data, e.x, e.y, e.w, e.h, c);
    if (e.type === 'barcode') return eanSVG(e.digits, e.x, e.y, e.w, e.h, c);
    if (e.type === 'image') {
      const u = res && res.img(e.src);
      if (!u) return `<rect x="${e.x}" y="${e.y}" width="${e.w}" height="${e.h}" fill="#0001" stroke="#999" stroke-width="0.3" stroke-dasharray="1.5 1"/><text x="${e.x + e.w / 2}" y="${e.y + e.h / 2}" font-size="3" text-anchor="middle" font-family="Arial" fill="#888">${esc(e.label || 'image')}</text>`;
      return `<image href="${u}" x="${e.x}" y="${e.y}" width="${e.w}" height="${e.h}" preserveAspectRatio="${e.fit === 'cover' ? 'xMidYMid slice' : 'xMidYMid meet'}"/>`;
    }
    return '';
  }
  let clipN = 0;
  function panelSVG(pa, w, h, res, opts = {}) {
    const id = 'pc' + (++clipN);
    let s = `<clipPath id="${id}"><rect x="0" y="0" width="${n2(w)}" height="${n2(h)}"/></clipPath><g clip-path="url(#${id})">`;
    if (!opts.noBg) s += `<rect x="0" y="0" width="${n2(w)}" height="${n2(h)}" fill="${(pa && pa.bg) || '#ffffff'}"/>`;
    if (pa && pa.bgImage && res && res.img(pa.bgImage)) s += `<image href="${res.img(pa.bgImage)}" x="0" y="0" width="${n2(w)}" height="${n2(h)}" preserveAspectRatio="xMidYMid slice"${pa.bgOpacity != null ? ` opacity="${pa.bgOpacity}"` : ''}/>`;
    for (const e of (pa && pa.els) || []) s += `<g data-el="${esc(e.id)}">` + elementSVG(e, res) + '</g>';
    return s + '</g>';
  }
  // turns upright panel coordinates onto the flat sheet
  const panelTransform = q => `translate(${n2(q.x + q.w / 2)} ${n2(q.y + q.h / 2)}) rotate(${q.rot || 0}) translate(${n2(-q.aw / 2)} ${n2(-q.ah / 2)})`;

  // ---------- outline + bleed (Manifold) ----------
  let mfP = null;
  function manifold() {
    if (mfP) return mfP;
    mfP = new Promise((res, rej) => {
      if (window.ManifoldModule) return res(window.ManifoldModule);
      const s = document.createElement('script'); s.src = 'js/vendor/manifold.js'; s.onload = () => res(window.ManifoldModule); s.onerror = () => rej(new Error('manifold.js'));
      document.head.appendChild(s);
    }).then(M => M({ locateFile: f => 'js/vendor/' + f })).then(m => { m.setup(); return m; }).catch(e => { console.warn('Manifold unavailable', e); return null; });
    return mfP;
  }
  async function outline(geo) {
    const m = await manifold();
    if (!m) return { cut: geo.pieces.map(p => p.poly), bleed: [], exact: false };
    const cs = m.CrossSection.union(geo.pieces.map(p => m.CrossSection.ofPolygons([p.poly], 'NonZero')));
    const cut = cs.toPolygons().map(l => l.map(v => [v[0], v[1]]));
    const bl = cs.offset(BLEED, 'Miter', 2).toPolygons().map(l => l.map(v => [v[0], v[1]]));
    return { cut, bleed: bl, exact: true };
  }
  const pathOf = loops => loops.map(l => 'M' + l.map(p => n2(p[0]) + ' ' + n2(p[1])).join('L') + 'Z').join('');
  const polyline = pts => 'M' + pts.map(p => n2(p[0]) + ' ' + n2(p[1])).join('L');

  // the whole flat sheet. o = { art, res, out (outline()), layers:{art,cut,fold,glue,bleed,safety,dims,labels}, margin, white }
  function sheetSVG(geo, o) {
    const Ly = Object.assign({ art: true, cut: true, fold: true, glue: true, bleed: true, safety: false, dims: true, labels: true }, o.layers || {});
    const M = o.margin != null ? o.margin : 24, W = geo.size.w, H = geo.size.h, art = o.art || {};
    const base = art.base || '#ffffff';
    let s = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" viewBox="${n2(-M)} ${n2(-M)} ${n2(W + 2 * M)} ${n2(H + 2 * M)}" width="${n2(W + 2 * M)}mm" height="${n2(H + 2 * M)}mm">`;
    s += `<defs><pattern id="hatch" width="2.5" height="2.5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="2.5" stroke="${COLORS.glue}" stroke-width="0.5"/></pattern></defs>`;
    if (o.white) s += `<rect x="${-M}" y="${-M}" width="${W + 2 * M}" height="${H + 2 * M}" fill="#fff"/>`;
    const out = o.out || { cut: geo.pieces.map(p => p.poly), bleed: [] };
    if (Ly.art) {
      s += `<g id="artwork" inkscape:groupmode="layer" inkscape:label="Artwork">`;
      const clip = 'shclip' + (++clipN);
      s += `<clipPath id="${clip}"><path d="${pathOf(out.bleed.length ? out.bleed : out.cut)}"/></clipPath><g clip-path="url(#${clip})">`;
      s += `<rect x="${-M}" y="${-M}" width="${W + 2 * M}" height="${H + 2 * M}" fill="${base}"/>`;
      // panel backgrounds: first grown by the bleed (so the colour runs past cut edges), then exact
      for (const q of geo.panels) { const pa = (art.panels || {})[q.name] || {}; s += `<rect x="${n2(q.x - BLEED)}" y="${n2(q.y - BLEED)}" width="${n2(q.w + 2 * BLEED)}" height="${n2(q.h + 2 * BLEED)}" fill="${pa.bg || base}"/>`; }
      for (const q of geo.panels) s += `<g transform="${panelTransform(q)}">${panelSVG((art.panels || {})[q.name], q.aw, q.ah, o.res)}</g>`;
      s += '</g></g>';
    }
    const line = (d, c, w, extra = '') => `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}"${extra}/>`;
    if (Ly.bleed && out.bleed.length) s += `<g id="bleed" inkscape:groupmode="layer" inkscape:label="Bleed 3mm">${line(pathOf(out.bleed), COLORS.bleed, 0.25)}</g>`;
    if (Ly.safety) s += `<g id="safety" inkscape:groupmode="layer" inkscape:label="Safety 3mm">` + geo.panels.map(q => `<rect x="${n2(q.x + SAFE)}" y="${n2(q.y + SAFE)}" width="${n2(Math.max(0, q.w - 2 * SAFE))}" height="${n2(Math.max(0, q.h - 2 * SAFE))}" fill="none" stroke="${COLORS.safety}" stroke-width="0.25" stroke-dasharray="0.6 0.8"/>`).join('') + '</g>';
    if (Ly.glue && geo.glue.length) s += `<g id="glue" inkscape:groupmode="layer" inkscape:label="Glue">` + geo.glue.map(g => `<path d="${polyline(g)}Z" fill="url(#hatch)" stroke="${COLORS.glue}" stroke-width="0.25"/>`).join('') + '</g>';
    if (Ly.fold) s += `<g id="fold" inkscape:groupmode="layer" inkscape:label="Fold / crease">` + geo.folds.map(f => line(polyline(f), COLORS.fold, 0.35, ' stroke-dasharray="3 1.6"')).join('') + '</g>';
    if (Ly.cut) s += `<g id="cut" inkscape:groupmode="layer" inkscape:label="Cut">${line(pathOf(out.cut), COLORS.cut, 0.35)}${geo.cuts.map(c => line(polyline(c), COLORS.cut, 0.35)).join('')}</g>`;
    if (Ly.labels) s += `<g id="labels" inkscape:groupmode="layer" inkscape:label="Panel names" font-family="Arial" fill="${COLORS.label}" text-anchor="middle">` + geo.panels.map(q => `<text x="${n2(q.x + q.w / 2)}" y="${n2(q.y + q.h / 2)}" font-size="${n2(Math.max(2.5, Math.min(7, q.w / 9, q.h / 5)))}" opacity="${Ly.art ? 0.55 : 1}" dominant-baseline="middle">${esc(q.name.toUpperCase())}</text>`).join('') + '</g>';
    if (Ly.dims) s += `<g id="dims" inkscape:groupmode="layer" inkscape:label="Dimensions">` + geo.dims.map(dimSVG).join('') + '</g>';
    return s + '</svg>';
  }
  function dimSVG(d) {
    const v = { top: [0, -1], bottom: [0, 1], left: [-1, 0], right: [1, 0] }[d.side] || [0, 1], o = d.off;
    const a = [d.a[0] + v[0] * o, d.a[1] + v[1] * o], b = [d.b[0] + v[0] * o, d.b[1] + v[1] * o], c = COLORS.dims;
    const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2, vert = d.side === 'left' || d.side === 'right';
    const t = vert ? `<text x="${n2(mx + v[0] * 1.6)}" y="${n2(my)}" font-size="2.6" font-family="Arial" fill="${c}" text-anchor="middle" transform="rotate(-90 ${n2(mx + v[0] * 1.6)} ${n2(my)})">${esc(d.label)}</text>`
      : `<text x="${n2(mx)}" y="${n2(my + (v[1] >= 0 ? 3.4 : -1.2))}" font-size="2.6" font-family="Arial" fill="${c}" text-anchor="middle">${esc(d.label)}</text>`;
    const tick = p => vert ? `M${n2(p[0] - 1)} ${n2(p[1])}h2` : `M${n2(p[0])} ${n2(p[1] - 1)}v2`;
    return `<path d="M${n2(d.a[0])} ${n2(d.a[1])}L${n2(a[0])} ${n2(a[1])}M${n2(d.b[0])} ${n2(d.b[1])}L${n2(b[0])} ${n2(b[1])}" stroke="${c}" stroke-width="0.15" stroke-dasharray="0.6 0.6"/><path d="M${n2(a[0])} ${n2(a[1])}L${n2(b[0])} ${n2(b[1])}${tick(a)}${tick(b)}" stroke="${c}" stroke-width="0.2" fill="none"/>` + t;
  }

  // SVG string → canvas of pxW (keeps aspect). Images inside must be data URLs.
  function raster(svg, pxW, pxH) {
    return new Promise((res, rej) => {
      const img = new Image(), u = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
      img.onload = () => { const c = document.createElement('canvas'); c.width = pxW; c.height = pxH; const g = c.getContext('2d'); g.drawImage(img, 0, 0, pxW, pxH); URL.revokeObjectURL(u); res(c); };
      img.onerror = () => { URL.revokeObjectURL(u); rej(new Error('Could not draw the artwork')); };
      img.src = u;
    });
  }
  const panelDoc = (pa, w, h, res) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n2(w)} ${n2(h)}" width="${n2(w)}mm" height="${n2(h)}mm">${panelSVG(pa, w, h, res)}</svg>`;

  return { ICONS, FONTS, COLORS, BLEED, SAFE, PT, esc, eanFix, eanCheck, textLayout, elementSVG, panelSVG, panelDoc, panelTransform, sheetSVG, outline, manifold, raster, pathOf, polyline };
})();
