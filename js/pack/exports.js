'use strict';
// Factory package: dieline SVG (layers) / DXF (layers CUT, FOLD, GLUE, BLEED, DIMENSIONS, TEXT; mm) / PDF 1:1,
// print artwork PDF (300 dpi, 3 mm bleed, crop marks, dieline page), user manual PDF, specification PDF + JSON,
// printing instructions, all zipped. Libraries from cdnjs: jsPDF 2.5.1 + autotable 3.8.2, JSZip 3.10.1.
const PackExport = (() => {
  const libs = {};
  const load = src => libs[src] || (libs[src] = new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => { delete libs[src]; rej(new Error('Could not load ' + src.split('/').pop() + ' (needs internet)')); }; document.head.appendChild(s); }));
  const pdfLib = () => load('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js').then(() => load('https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js')).then(() => window.jspdf.jsPDF);
  const zipLib = () => load('https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js').then(() => window.JSZip);
  const r2 = v => Math.round(v * 100) / 100;
  const hexRGB = h => { const m = /^#?([0-9a-f]{6})$/i.exec(h || '') || [0, '000000']; const n = parseInt(m[1], 16); return [n >> 16, n >> 8 & 255, n & 255]; };

  // ---------- DXF (R12 ASCII, LINE / TEXT entities, y up, millimetres) ----------
  function dxf(geo, out) {
    const H = geo.size.h, L = [], y = v => r2(H - v);
    const layers = [['CUT', 1], ['FOLD', 5], ['GLUE', 2], ['BLEED', 4], ['DIMENSIONS', 8], ['TEXT', 7]];
    const line = (lay, a, b) => L.push('0', 'LINE', '8', lay, '10', r2(a[0]), '20', y(a[1]), '30', '0', '11', r2(b[0]), '21', y(b[1]), '31', '0');
    const loop = (lay, pts, closed) => { for (let i = 0; i < pts.length - 1; i++) line(lay, pts[i], pts[i + 1]); if (closed && pts.length > 2) line(lay, pts[pts.length - 1], pts[0]); };
    const text = (lay, x, yy, h, s, rot = 0) => L.push('0', 'TEXT', '8', lay, '10', r2(x), '20', y(yy), '30', '0', '40', r2(h), '1', String(s).replace(/[^\x20-\x7e]/g, '?'), '50', rot);
    out.cut.forEach(l => loop('CUT', l, true)); geo.cuts.forEach(c => loop('CUT', c, false));
    geo.folds.forEach(f => loop('FOLD', f, false)); geo.glue.forEach(g => loop('GLUE', g, true));
    (out.bleed || []).forEach(l => loop('BLEED', l, true));
    for (const d of geo.dims) {
      const v = { top: [0, -1], bottom: [0, 1], left: [-1, 0], right: [1, 0] }[d.side] || [0, 1];
      const a = [d.a[0] + v[0] * d.off, d.a[1] + v[1] * d.off], b = [d.b[0] + v[0] * d.off, d.b[1] + v[1] * d.off];
      line('DIMENSIONS', d.a, a); line('DIMENSIONS', d.b, b); line('DIMENSIONS', a, b);
      const vert = d.side === 'left' || d.side === 'right';
      text('DIMENSIONS', (a[0] + b[0]) / 2 + (vert ? v[0] * 2 : -3), (a[1] + b[1]) / 2 + (vert ? 0 : 3), 2.5, d.label + ' mm', vert ? 90 : 0);
    }
    geo.panels.forEach(q => text('TEXT', q.x + 2, q.y + 6, 3, q.name.toUpperCase()));
    text('TEXT', 0, H + 12, 3, `${geo.format.name} - inside ${geo.inner.L} x ${geo.inner.W} x ${geo.inner.D} mm - caliper ${geo.params.t} mm - units: mm`);
    const tbl = ['0', 'SECTION', '2', 'TABLES', '0', 'TABLE', '2', 'LAYER', '70', String(layers.length)];
    layers.forEach(([n, c]) => tbl.push('0', 'LAYER', '2', n, '70', '0', '62', String(c), '6', n === 'FOLD' ? 'DASHED' : 'CONTINUOUS'));
    tbl.push('0', 'ENDTAB');
    const ltype = ['0', 'TABLE', '2', 'LTYPE', '70', '2', '0', 'LTYPE', '2', 'CONTINUOUS', '70', '0', '3', 'Solid line', '72', '65', '73', '0', '40', '0.0',
      '0', 'LTYPE', '2', 'DASHED', '70', '0', '3', '__ __ __', '72', '65', '73', '2', '40', '4.5', '49', '3.0', '49', '-1.5', '0', 'ENDTAB'];
    const hdr = ['0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1009', '9', '$EXTMIN', '10', '0', '20', '0', '9', '$EXTMAX', '10', r2(geo.size.w), '20', r2(H), '0', 'ENDSEC'];
    return [...hdr, ...tbl.slice(0, 4), ...ltype, ...tbl.slice(4), '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES', ...L, '0', 'ENDSEC', '0', 'EOF'].join('\r\n') + '\r\n';
  }

  // ---------- dieline PDF 1:1 (vector) ----------
  function drawDieline(doc, geo, out, ox, oy, opts = {}) {
    const C = PackArt.COLORS;
    const seg = (pts, closed) => { for (let i = 0; i < pts.length - 1; i++) doc.line(ox + pts[i][0], oy + pts[i][1], ox + pts[i + 1][0], oy + pts[i + 1][1]); if (closed) doc.line(ox + pts[pts.length - 1][0], oy + pts[pts.length - 1][1], ox + pts[0][0], oy + pts[0][1]); };
    doc.setLineWidth(0.25);
    if (opts.bleed !== false && out.bleed) { doc.setDrawColor(...hexRGB(C.bleed)); out.bleed.forEach(l => seg(l, true)); }
    doc.setDrawColor(...hexRGB(C.glue)); geo.glue.forEach(g => seg(g, true));
    doc.setDrawColor(...hexRGB(C.fold)); doc.setLineDashPattern([3, 1.6], 0); geo.folds.forEach(f => seg(f, false)); doc.setLineDashPattern([], 0);
    doc.setLineWidth(0.3); doc.setDrawColor(...hexRGB(C.cut)); out.cut.forEach(l => seg(l, true)); geo.cuts.forEach(c => seg(c, false));
    if (opts.dims !== false) {
      doc.setDrawColor(80); doc.setTextColor(60); doc.setFontSize(7); doc.setLineWidth(0.15);
      for (const d of geo.dims) {
        const v = { top: [0, -1], bottom: [0, 1], left: [-1, 0], right: [1, 0] }[d.side] || [0, 1];
        const a = [d.a[0] + v[0] * d.off, d.a[1] + v[1] * d.off], b = [d.b[0] + v[0] * d.off, d.b[1] + v[1] * d.off];
        doc.line(ox + a[0], oy + a[1], ox + b[0], oy + b[1]);
        const vert = d.side === 'left' || d.side === 'right', mx = ox + (a[0] + b[0]) / 2, my = oy + (a[1] + b[1]) / 2;
        doc.text(d.label, vert ? mx + v[0] * 1.5 : mx, vert ? my : my + (v[1] >= 0 ? 3 : -1), { align: 'center', angle: vert ? 90 : 0 });
      }
    }
    if (opts.labels !== false) { doc.setTextColor(150); doc.setFontSize(9); geo.panels.forEach(q => doc.text(q.name.toUpperCase(), ox + q.x + q.w / 2, oy + q.y + q.h / 2, { align: 'center', baseline: 'middle' })); }
  }
  function legend(doc, x, y) {
    const C = PackArt.COLORS; doc.setFontSize(8); doc.setTextColor(40);
    [['Cut', C.cut, []], ['Fold / crease', C.fold, [3, 1.6]], ['Glue', C.glue, []], ['Bleed (3 mm)', C.bleed, []]].forEach(([n, c, dash], i) => {
      doc.setDrawColor(...hexRGB(c)); doc.setLineWidth(0.4); doc.setLineDashPattern(dash, 0); doc.line(x + i * 34, y, x + i * 34 + 8, y); doc.setLineDashPattern([], 0); doc.text(n, x + i * 34 + 10, y + 1);
    });
  }
  async function dielinePDF(geo, out, proj) {
    const jsPDF = await pdfLib(), M = 20, W = geo.size.w + 2 * M, H = geo.size.h + 2 * M + 16;
    const doc = new jsPDF({ unit: 'mm', format: [Math.max(W, 120), Math.max(H, 80)], orientation: W > H ? 'l' : 'p' });
    drawDieline(doc, geo, out, M, M);
    legend(doc, M, H - 10);
    doc.setFontSize(8); doc.setTextColor(60);
    doc.text(`${proj.name} — ${geo.format.name} — inside ${geo.inner.L} × ${geo.inner.W} × ${geo.inner.D} mm — caliper ${geo.params.t} mm — scale 1:1 (print at 100 %)`, M, H - 4);
    return doc.output('blob');
  }

  // ---------- print artwork PDF: raster 300 dpi with bleed + crop marks, then the dieline on its own page ----------
  async function artworkPDF(geo, out, art, res, proj) {
    const jsPDF = await pdfLib(), B = PackArt.BLEED, MK = 12;
    // area = sheet + bleed
    const aw = geo.size.w + 2 * B, ah = geo.size.h + 2 * B;
    let dpi = 300; while ((aw / 25.4 * dpi) * (ah / 25.4 * dpi) > 36e6 && dpi > 150) dpi -= 25;   // keep the canvas below ~36 MP
    const svg = PackArt.sheetSVG(geo, { art, res, out, margin: B, white: true, layers: { art: true, cut: false, fold: false, glue: false, bleed: false, dims: false, labels: false } });
    const cv = await PackArt.raster(svg, Math.round(aw / 25.4 * dpi), Math.round(ah / 25.4 * dpi));
    const W = aw + 2 * MK, H = ah + 2 * MK;
    const doc = new jsPDF({ unit: 'mm', format: [W, H], orientation: W > H ? 'l' : 'p' });
    doc.addImage(cv.toDataURL('image/jpeg', 0.92), 'JPEG', MK, MK, aw, ah);
    // crop marks at the trim box (sheet bounds) corners
    doc.setDrawColor(0); doc.setLineWidth(0.15);
    const x0 = MK + B, y0 = MK + B, x1 = x0 + geo.size.w, y1 = y0 + geo.size.h;
    for (const [x, sx] of [[x0, -1], [x1, 1]]) for (const [y, sy] of [[y0, -1], [y1, 1]]) { doc.line(x + sx * 2, y, x + sx * 9, y); doc.line(x, y + sy * 2, x, y + sy * 9); }
    doc.setFontSize(6); doc.text(`${proj.name} — print artwork — ${dpi} dpi, 3 mm bleed — page 2: dieline (do not print)`, MK, H - 3);
    doc.addPage([W, H], W > H ? 'l' : 'p');
    drawDieline(doc, geo, out, MK + B, MK + B, { labels: true });
    doc.setFontSize(6); doc.setTextColor(0); doc.text('DIELINE — separate layer for the die maker, aligned with page 1 (do not print)', MK, H - 3);
    return { blob: doc.output('blob'), dpi };
  }

  // ---------- specification ----------
  function spec(proj, geo) {
    const pk = proj.pack || {}, mat = PackFormats.material(pk.material), rec = proj.analysis || {};
    return {
      product: proj.product.name, brand: proj.product.brandName || (proj.brand && proj.brand.name) || '', created: new Date().toISOString(),
      format: { id: geo.format.id, name: geo.format.name },
      dimensions_mm: { inside: geo.inner, outside: geo.outer, flat_sheet: { w: r2(geo.size.w), h: r2(geo.size.h) }, product: { L: +proj.product.L, W: +proj.product.W, H: +proj.product.H }, clearance: pk.clearance },
      material: { id: mat.id, name: mat.name, caliper_mm: geo.params.t }, print: pk.print || rec.print || 'CMYK offset', finish: pk.finish || rec.finish || '',
      colours: [...new Set([proj.art && proj.art.base, ...Object.values((proj.art && proj.art.panels) || {}).map(p => p.bg)].filter(Boolean))],
      insert: rec.insert || pk.insert || null, arrangement: rec.arrangement || '', product_weight_g: +proj.product.weight || null,
      markets: proj.product.markets || [], notes: geo.notes || [],
    };
  }
  async function specPDF(proj, geo) {
    const jsPDF = await pdfLib(), s = spec(proj, geo), doc = new jsPDF({ unit: 'mm', format: 'a4' });
    doc.setFontSize(18); doc.text('Packaging specification', 15, 20); doc.setFontSize(11); doc.setTextColor(90); doc.text(`${s.product}${s.brand ? ' — ' + s.brand : ''}`, 15, 27); doc.setTextColor(0);
    const rows = [['Format', s.format.name], ['Inside (L × W × H)', `${s.dimensions_mm.inside.L} × ${s.dimensions_mm.inside.W} × ${s.dimensions_mm.inside.D} mm`],
      ['Outside (approx.)', `${r2(s.dimensions_mm.outside.L)} × ${r2(s.dimensions_mm.outside.W)} × ${r2(s.dimensions_mm.outside.D)} mm`], ['Flat sheet', `${s.dimensions_mm.flat_sheet.w} × ${s.dimensions_mm.flat_sheet.h} mm`],
      ['Product', `${s.dimensions_mm.product.L} × ${s.dimensions_mm.product.W} × ${s.dimensions_mm.product.H} mm, ${s.product_weight_g || '?'} g`], ['Clearance', `${s.dimensions_mm.clearance ?? '?'} mm each side`],
      ['Material', `${s.material.name}, caliper ${s.material.caliper_mm} mm`], ['Printing', s.print], ['Finish', s.finish || '—'], ['Colours', s.colours.join(', ')],
      ['Insert', s.insert ? `${s.insert.type || ''} ${s.insert.material || ''} — ${s.insert.description || ''}` : '—'], ['Arrangement', s.arrangement || '—'], ['Markets', s.markets.join(', ') || '—']];
    doc.autoTable({ startY: 34, body: rows, theme: 'grid', styles: { fontSize: 9, cellPadding: 2 }, columnStyles: { 0: { fontStyle: 'bold', cellWidth: 45 } } });
    let y = doc.lastAutoTable.finalY + 8;
    doc.setFontSize(11); doc.text('Notes', 15, y); doc.setFontSize(9); y += 5;
    for (const n of [...s.notes, 'All dimensions in millimetres. Check a physical sample (white mock-up) before the production run.', 'Compliance marks and texts: verify with a professional / regulator for every target market.']) { const L = doc.splitTextToSize('• ' + n, 180); doc.text(L, 15, y); y += L.length * 4.2; }
    return doc.output('blob');
  }
  function instructions(proj, geo, dpi) {
    const s = spec(proj, geo);
    return `PRINTING AND CONVERTING INSTRUCTIONS — ${s.product}
${'='.repeat(60)}
Format:        ${s.format.name}
Inside size:   ${s.dimensions_mm.inside.L} x ${s.dimensions_mm.inside.W} x ${s.dimensions_mm.inside.D} mm (L x W x H)
Flat sheet:    ${s.dimensions_mm.flat_sheet.w} x ${s.dimensions_mm.flat_sheet.h} mm (+ 3 mm bleed)
Material:      ${s.material.name} (caliper ${s.material.caliper_mm} mm)
Printing:      ${s.print}
Finish:        ${s.finish || '-'}

FILES
- dieline.pdf / dieline.svg / dieline.dxf : die-cutting drawing, scale 1:1, units mm
    red solid = CUT, blue dashed = FOLD/CREASE, orange hatched = GLUE, cyan = BLEED line (3 mm)
- artwork-print.pdf : page 1 print artwork (${dpi || 300} dpi, 3 mm bleed, crop marks at the sheet bounds), page 2 dieline aligned with page 1 (do not print)
- artwork.svg : editable vector artwork with the dieline as separate layers
- user-manual.pdf : the product manual
- specification.pdf / specification.json : dimensions, material, finish, insert

CHECK BEFORE PRODUCTION
1. Ask the printer to confirm the dieline against their die standards (score allowances for this board).
2. Order a white sample / digital proof and test-fit the product (with insert).
3. Colours were defined in RGB/hex: have the printer convert to CMYK or Pantone and approve a proof.
4. Barcode: print a test and verify with a barcode verifier (grade C or better); keep the quiet zones clear.
5. Regulatory marks and texts are AI/user suggestions: verify with a professional / regulator for each market.
`;
  }

  // an image as a smaller JPEG (or PNG, to keep a logo's transparency) for embedding in a PDF
  function shrink(u, maxPx, png) {
    if (!u) return Promise.resolve('');
    return new Promise(res => {
      const i = new Image();
      i.onload = () => { const k = Math.min(1, maxPx / Math.max(i.naturalWidth, i.naturalHeight)), c = document.createElement('canvas'); c.width = Math.max(1, Math.round(i.naturalWidth * k)); c.height = Math.max(1, Math.round(i.naturalHeight * k)); const g = c.getContext('2d'); if (!png) { g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); } g.drawImage(i, 0, 0, c.width, c.height); res(png ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.86)); };
      i.onerror = () => res(''); i.src = u;
    });
  }
  // ---------- user manual PDF ----------
  async function manualPDF(man, proj, brand, res) {
    const jsPDF = await pdfLib(), fmt = proj.manualFormat || 'a5', doc = new jsPDF({ unit: 'mm', format: fmt });
    const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = fmt === 'a4' ? 18 : 13, acc = hexRGB((brand && brand.primary) || proj.product.color1 || '#1f3a8a');
    // cover
    doc.setFillColor(...acc); doc.rect(0, 0, W, H * 0.42, 'F');
    doc.setTextColor(255); doc.setFontSize(fmt === 'a4' ? 30 : 22); doc.text(doc.splitTextToSize(proj.product.name || 'Product', W - 2 * M), M, H * 0.2);
    doc.setFontSize(13); doc.text('User manual', M, H * 0.34);
    const logo = brand && brand.logo ? await shrink(brand.logo, 800, true) : '', photo = await shrink(res.img((proj.product.photos || [])[0]), 1400);
    const addImg = (u, x, y, w, h) => { try { const t = /^data:image\/(png|jpe?g)/i.exec(u); if (!t) return; const ip = doc.getImageProperties(u), k = Math.min(w / ip.width, h / ip.height); doc.addImage(u, t[1].toUpperCase().replace('JPG', 'JPEG'), x + (w - ip.width * k) / 2, y + (h - ip.height * k) / 2, ip.width * k, ip.height * k, undefined, 'FAST'); } catch (e) { } };
    if (photo) addImg(photo, M, H * 0.46, W - 2 * M, H * 0.36);
    if (logo) addImg(logo, M, H - M - 14, 40, 12);
    doc.setTextColor(80); doc.setFontSize(9); doc.text([(brand && brand.name) || proj.product.brandName || '', (brand && brand.website) || ''].filter(Boolean).join(' · '), W - M, H - M, { align: 'right' });
    // contents page (filled in after the sections are placed)
    doc.addPage(); const tocPage = 2;
    const pages = [];
    doc.addPage(); let y = M;
    const need = h => { if (y + h > H - M - 6) { doc.addPage(); y = M; } };
    for (const s of man.sections) {
      if (!String(s.body || '').trim()) continue;
      need(20); pages.push([s.title, doc.internal.getNumberOfPages()]);
      doc.setFillColor(...acc); doc.rect(M, y, 2, 7, 'F'); doc.setTextColor(20); doc.setFontSize(fmt === 'a4' ? 15 : 13); doc.setFont(undefined, 'bold'); doc.text(s.title, M + 4.5, y + 5.5); doc.setFont(undefined, 'normal'); y += 11;
      const lines = String(s.body).replace(/\r/g, '').split('\n');
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        if (/^\s*\|/.test(l)) {   // table block
          const rows = []; while (i < lines.length && /^\s*\|/.test(lines[i])) { const r = lines[i].trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim()); if (!r.every(c => /^:?-{2,}:?$/.test(c))) rows.push(r); i++; } i--;
          need(14);
          doc.autoTable({ startY: y, head: [rows[0]], body: rows.slice(1), margin: { left: M, right: M }, styles: { fontSize: fmt === 'a4' ? 9 : 8, cellPadding: 1.5 }, headStyles: { fillColor: acc }, theme: 'grid' });
          y = doc.lastAutoTable.finalY + 4; continue;
        }
        if (!l.trim()) { y += 2.5; continue; }
        const sz = fmt === 'a4' ? 10 : 9, bullet = /^\s*[-•*]\s+/.test(l), num = /^\s*\d+[.)]\s+/.exec(l), sub = /^#{1,3}\s+/.test(l);
        doc.setFontSize(sub ? sz + 1.5 : sz); if (sub) doc.setFont(undefined, 'bold');
        const indent = bullet || num ? 5 : 0, txt = l.replace(/^\s*[-•*]\s+/, '').replace(/^#{1,3}\s+/, '').replace(/^\s*\d+[.)]\s+/, '');
        const wrapped = doc.splitTextToSize(txt, W - 2 * M - indent);
        need(wrapped.length * sz * 0.42 + 1);
        doc.setTextColor(30);
        if (bullet) doc.text('•', M + 1, y + sz * 0.35); if (num) doc.text(num[0].trim(), M, y + sz * 0.35);
        doc.text(wrapped, M + indent, y + sz * 0.35); y += wrapped.length * sz * 0.42 + 1.2;
        doc.setFont(undefined, 'normal');
      }
      y += 4;
    }
    doc.setPage(tocPage); doc.setTextColor(20); doc.setFontSize(16); doc.text('Contents', M, M + 6); doc.setFontSize(10);
    pages.forEach(([t, p], i) => { const yy = M + 18 + i * 7; doc.text(t, M, yy); doc.text(String(p), W - M, yy, { align: 'right' }); doc.setDrawColor(200); doc.setLineDashPattern([0.5, 1], 0); doc.line(M + doc.getTextWidth(t) + 2, yy, W - M - 8, yy); doc.setLineDashPattern([], 0); });
    const n = doc.internal.getNumberOfPages();
    for (let p = 2; p <= n; p++) { doc.setPage(p); doc.setFontSize(8); doc.setTextColor(130); doc.text(`${proj.product.name || ''} — user manual`, M, H - 6); doc.text(`${p} / ${n}`, W - M, H - 6, { align: 'right' }); }
    return doc.output('blob');
  }

  async function zip(files) {
    const Z = await zipLib(), z = new Z();
    for (const [name, data] of Object.entries(files)) z.file(name, data);
    return z.generateAsync({ type: 'blob', compression: 'DEFLATE' });
  }
  function download(name, data, type) {
    const b = data instanceof Blob ? data : new Blob([data], { type: type || 'application/octet-stream' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  return { dxf, dielinePDF, artworkPDF, spec, specPDF, instructions, manualPDF, zip, download, pdfLib, zipLib, load };
})();
