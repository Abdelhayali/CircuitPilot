'use strict';
// What goes on the box and in the manual: AI prompts (JSON answers), rule-based fallbacks when no AI is connected,
// and the automatic layout that turns the content into editable artwork elements on every panel.
const PackContent = (() => {
  const uid = () => 'e' + Math.random().toString(36).slice(2, 9);
  const list = v => Array.isArray(v) ? v.filter(Boolean).map(String) : String(v || '').split(/\n|;/).map(s => s.replace(/^\s*[-•*]\s*/, '').trim()).filter(Boolean);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  function productText(prod, files) {
    const f = files || [];
    const docs = f.filter(x => x.text).map(x => `--- ${x.name} ---\n${String(x.text).slice(0, 6000)}`).join('\n');
    return `PRODUCT
Name: ${prod.name || ''}
Category: ${prod.category || ''}
Size (L × W × H): ${prod.L || '?'} × ${prod.W || '?'} × ${prod.H || '?'} mm, weight ${prod.weight || '?'} g
Brand: ${prod.brandName || ''}
Target market(s): ${(prod.markets || []).join(', ')}
Sales channel: ${prod.channel || 'retail'}
Features:\n${list(prod.features).map(x => '- ' + x).join('\n')}
In the box / accessories:\n${list(prod.accessories).map(x => '- ' + x).join('\n')}
Packaging preferences: ${prod.prefs || ''}
Fragility: ${prod.fragile ? 'fragile' : 'normal'}${prod.battery ? ', contains a battery' : ''}${prod.wireless ? ', wireless' : ''}${prod.mains ? ', mains powered' : ''}${prod.children ? ', for children' : ''}
Notes: ${prod.notes || ''}
Uploaded files: ${f.map(x => `${x.name} (${x.kind})`).join(', ') || 'none'}
${docs ? '\nTEXT FROM UPLOADED DOCUMENTS\n' + docs : ''}`;
  }

  // ---------- 1. analysis + packaging recommendation ----------
  const ANALYZE_SYS = `You are a senior packaging engineer. Recommend retail/shipping packaging for the product.
Answer ONLY with JSON:
{"summary":"2-3 sentences about the product and what the packaging must do",
 "fragility":"low|medium|high",
 "format":"rte|ste|crash|rsc|mailer|sleeve",
 "material":"sbs300|sbs350|sbs400|gc2|kraft350|fflute|eflute|bflute|cflute|bcflute",
 "clearance_mm":number (space around the product inside the box, each side),
 "insert":{"type":"none|card|pulp|foam","material":"…","description":"how the product is held"},
 "arrangement":"how the product and accessories sit inside",
 "finish":"e.g. matte lamination + spot UV on logo",
 "print":"e.g. CMYK offset, 1 side",
 "reasons":["why this format","why this material","…"],
 "warnings":["risks to check"]}
Formats: rte = reverse tuck end carton, ste = straight tuck end, crash = crash-lock bottom carton (heavier retail),
rsc = FEFCO 0201 shipping box, mailer = FEFCO 0427 mailer (e-commerce), sleeve = printed sleeve over a tray/box.`;
  function recommend(prod) {
    const kg = (+prod.weight || 200) / 1000, ecom = /e-?commerce|online|subscription|mail/i.test(prod.channel || '') , vol = (+prod.L || 80) * (+prod.W || 50) * (+prod.H || 20) / 1e6;
    let format = 'rte', material = 'sbs350';
    if (kg > 3 || vol > 8) { format = 'rsc'; material = kg > 12 ? 'cflute' : 'bflute'; }
    else if (ecom) { format = 'mailer'; material = 'eflute'; }
    else if (kg > 0.6) { format = 'crash'; material = 'sbs400'; }
    else if (kg > 0.35) material = 'sbs400';
    const fragile = prod.fragile || /glass|ceramic|electronic|sensor|pcb|lens/i.test((prod.category || '') + ' ' + (prod.name || ''));
    return {
      summary: `${prod.name || 'The product'} (${prod.L}×${prod.W}×${prod.H} mm, ${prod.weight || '?'} g) needs ${format === 'rsc' ? 'a strong shipping box' : format === 'mailer' ? 'a protective mailer box for shipping' : 'a printed retail carton'}${fragile ? ' with an insert that keeps it away from the walls' : ''}.`,
      fragility: fragile ? 'medium' : 'low', format, material, clearance_mm: fragile ? 3 : 2,
      insert: fragile ? { type: 'card', material: '350 gsm SBS', description: 'Die-cut card cradle that centres the product and keeps it off the box walls.' } : { type: 'none', material: '', description: 'Product fits snugly; no insert.' },
      arrangement: 'Product in the centre, manual and accessories under or beside it.',
      finish: format === 'rsc' ? 'Unprinted kraft or 1-colour flexo' : 'Matte lamination, spot UV on logo (optional)',
      print: format === 'rsc' ? 'Flexo, 1–2 colours' : 'CMYK offset, outside only',
      reasons: [`${kg.toFixed(2)} kg ${kg > 3 ? 'is too heavy for folding board' : 'suits this format'}`, 'Rule-based recommendation (no AI connected) — check with your supplier.'],
      warnings: [], source: 'rules',
    };
  }
  async function analyze(prod, files, images) {
    const j = await PackLLM.ask(ANALYZE_SYS, productText(prod, files), { images, maxTokens: 3000 });
    const base = recommend(prod);
    const out = Object.assign({}, base, j, { source: 'ai' });
    if (!PackFormats.REGISTRY.some(f => f.id === out.format && !f.soon)) out.format = base.format;
    if (!PackFormats.MATERIALS.some(m => m.id === out.material)) out.material = base.material;
    out.clearance_mm = clamp(+out.clearance_mm || base.clearance_mm, 0, 40);
    out.reasons = list(out.reasons); out.warnings = list(out.warnings);
    return out;
  }

  // ---------- 2. packaging copy ----------
  const COPY_SYS = `You are a packaging copywriter and compliance-aware designer. Write the text for a retail box.
Keep it truthful: use only facts from the product information; never invent certifications, test results or ratings.
Answer ONLY with JSON:
{"headline":"product name or short hero line (max 5 words)","tagline":"max 9 words","front_bullets":["3 short benefits, max 5 words each"],
 "description":"2-3 sentences for the back","features":["4-6 features, max 8 words each"],"specs":[["Name","Value"],…max 8],
 "contents":["what is in the box"],"warnings":["short safety warnings that fit the product"],
 "icons":["ids from: recycle, fragile, up, dry, ce, weee, ukca, fcc, rohs, battery, age3, usb, bluetooth, wifi, eco, check — only ones that apply; marks like ce/fcc only if the product information says the product is certified"],
 "side_left":"short text for the left side","side_right":"short text for the right side","top":"short text for the top",
 "made_in":"Made in … (only if known, else empty)","support":"website / e-mail line if known","qr_url":"URL for the QR code if known, else empty"}`;
  function copyFallback(prod) {
    const feats = list(prod.features), acc = list(prod.accessories);
    return {
      headline: prod.name || 'Product name', tagline: feats[0] || 'Short tagline', front_bullets: feats.slice(0, 3),
      description: `${prod.name || 'This product'} ${feats.length ? '— ' + feats.slice(0, 2).join(', ').toLowerCase() + '.' : '.'}`,
      features: feats.slice(0, 6), specs: [['Size', `${prod.L} × ${prod.W} × ${prod.H} mm`], ['Weight', `${prod.weight || '?'} g`]],
      contents: [prod.name || 'Product', ...acc, 'User manual'], warnings: prod.battery ? ['Contains a battery. Do not short-circuit, heat or dispose of in fire.'] : ['Keep away from water and heat.'],
      icons: ['recycle', ...(prod.fragile ? ['fragile', 'up'] : [])], side_left: prod.brandName || '', side_right: feats.slice(0, 3).join(' · '), top: prod.name || '',
      made_in: prod.origin ? 'Made in ' + prod.origin : '', support: prod.support || '', qr_url: prod.website || '', source: 'rules',
    };
  }
  async function copy(prod, files, images, pack) {
    const j = await PackLLM.ask(COPY_SYS, productText(prod, files) + `\nPACKAGING: ${pack.formatName}, outside ${pack.outer}`, { images, maxTokens: 3500 });
    const f = copyFallback(prod), out = Object.assign({}, f, j, { source: 'ai' });
    for (const k of ['front_bullets', 'features', 'contents', 'warnings', 'icons']) out[k] = list(out[k]);
    out.specs = Array.isArray(out.specs) ? out.specs.filter(r => Array.isArray(r) && r.length >= 2).map(r => [String(r[0]), String(r[1])]) : f.specs;
    out.icons = out.icons.map(i => i === 'eco' ? 'leaf' : i).filter(i => PackArt.ICONS[i]);
    if (!out.made_in && prod.origin) out.made_in = 'Made in ' + prod.origin;
    if (!out.qr_url && prod.website) out.qr_url = prod.website;
    return out;
  }

  // ---------- 3. automatic artwork layout ----------
  const lum = hex => { const m = /^#?([0-9a-f]{6})$/i.exec(hex || ''); if (!m) return 1; const n = parseInt(m[1], 16); return (0.299 * (n >> 16) + 0.587 * (n >> 8 & 255) + 0.114 * (n & 255)) / 255; };
  const on = bg => lum(bg) < 0.55 ? '#ffffff' : '#111111';
  // stacks text/elements top-down inside the safety area of a w × h panel
  function stacker(w, h, m) {
    let y = m; const els = [];
    return {
      els, get y() { return y; }, set y(v) { y = v; }, room: () => h - m - y,
      text(text, size, o = {}) {
        if (!text) return;
        const e = Object.assign({ id: uid(), type: 'text', text, size: Math.max(6, Math.round(size * 10) / 10), x: m, y, w: w - 2 * m, h: 10, color: '#111', align: 'left', font: 'sans', weight: 400 }, o);
        e.size = Math.max(6, Math.round(e.size * 10) / 10);
        let L = PackArt.textLayout(Object.assign({}, e, { h: 1e4 }));
        while (L.lines.length * L.lh > this.room() && e.size > 6) { e.size = Math.max(6, Math.round(e.size * 8.8) / 10); L = PackArt.textLayout(Object.assign({}, e, { h: 1e4 })); }
        if (L.lines.length * L.lh > this.room() + 0.5) return;   // never below 6 pt: text that does not fit is left out
        e.h = Math.min(this.room(), L.lines.length * L.lh + 0.4);
        els.push(e); y += e.h + (o.gap != null ? o.gap : 1.6);
        return e;
      },
      add(e, hgt, gap = 2) { if (hgt > this.room()) return; els.push(Object.assign({ id: uid() }, e, { y })); y += hgt + gap; },
    };
  }
  function layout(geo, c, prod, brand, photos) {
    c = Object.assign({}, c, { made_in: c.made_in || (prod.origin ? 'Made in ' + prod.origin : ''), qr_url: c.qr_url || prod.website || '' });
    const B = brand || {}, prim = B.primary || prod.color1 || '#1f3a8a', acc = B.accent || prod.color2 || '#f59e0b', font = B.font || 'sans';
    const art = { base: prim, panels: {} };
    const P = Object.fromEntries(geo.panels.map(q => [q.name, q]));
    const photo = photos && photos[0], logo = B.logo ? 'brand:logo' : null;
    const icons = (c.icons || []).filter(i => PackArt.ICONS[i]);
    const pts = (w, h, k) => clamp(Math.min(w, h * 1.6) * k, 6, 60);
    // EAN-13 needs ≥ 31 × 21 mm plus margins: on the bottom panel when the back is too small
    const fitsBC = q => q && q.aw >= 31 + 2 * 4 + 20 && q.ah >= 21 + 2 * 4 + 6;
    const barcodeOnBottom = !fitsBC(P.back) && fitsBC(P.bottom);
    // front
    if (P.front) {
      const { aw: w, ah: h } = P.front, m = clamp(Math.min(w, h) * 0.07, 3.5, 12), s = stacker(w, h, m), fg = on(prim);
      if (logo) s.add({ type: 'image', src: logo, x: m, w: Math.min(w * 0.35, 40), h: Math.min(h * 0.12, 14), fit: 'contain', label: 'logo' }, Math.min(h * 0.12, 14), m * 0.4);
      else if (B.name || prod.brandName) s.text((B.name || prod.brandName).toUpperCase(), pts(w, h, 0.09), { color: fg, weight: 700, font, gap: 1 });
      s.text(c.headline || prod.name, pts(w, h, 0.22), { color: fg, weight: 700, font, gap: 1 });
      s.text(c.tagline, pts(w, h, 0.1), { color: acc, font, gap: 2 });
      const bul = (c.front_bullets || []).slice(0, 3);
      const bulH = bul.length ? Math.min(h * 0.28, bul.length * pts(w, h, 0.085) * 0.3528 * 1.4 + 2) : 0;
      if (photo && s.room() - bulH > h * 0.18) s.add({ type: 'image', src: photo, x: m, w: w - 2 * m, h: s.room() - bulH - 2, fit: 'contain', label: 'product photo' }, s.room() - bulH - 2, 2);
      if (bul.length) { s.y = Math.max(s.y, h - m - bulH); s.text(bul.map(b => '• ' + b).join('\n'), pts(w, h, 0.085), { color: fg, font }); }
      art.panels.front = { bg: prim, els: s.els };
      const marks = icons.filter(i => ['ce', 'ukca', 'fcc', 'weee'].includes(i)); void marks;
    }
    // back
    if (P.back) {
      const { aw: w, ah: h } = P.back, m = clamp(Math.min(w, h) * 0.06, 3.5, 10), s = stacker(w, h, m), base = pts(w, h, 0.045), els = [];
      els.push({ id: uid(), type: 'rect', x: 0, y: 0, w, h: Math.min(h * 0.07, 8), fill: prim });
      s.y = Math.min(h * 0.07, 8) + m * 0.7;
      s.text(c.headline || prod.name, base * 1.8, { weight: 700, font, color: prim });
      s.text(c.description, base * 1.15, { font });
      if ((c.features || []).length) s.text(c.features.map(f => '• ' + f).join('\n'), base, { font });
      if ((c.specs || []).length) s.text(c.specs.map(r => `${r[0]}: ${r[1]}`).join('\n'), base * 0.92, { font, color: '#333' });
      if ((c.contents || []).length) s.text('In the box: ' + c.contents.join(', '), base * 0.92, { font, color: '#333' });
      // bottom band: barcode (right), QR (left), support + origin text between
      const bcHere = !barcodeOnBottom, bandH = bcHere ? clamp(h * 0.3, 21, 30) : clamp(h * 0.22, 15, 24), bw = bcHere ? clamp(bandH * 1.45, 31, 42) : 0, by = h - m - bandH;
      if (bcHere) els.push({ id: uid(), type: 'barcode', digits: prod.ean || '', x: w - m - bw, y: by, w: bw, h: bandH, color: '#000' });
      if (c.qr_url) els.push({ id: uid(), type: 'qr', data: c.qr_url, x: m, y: by, w: bandH, h: bandH, color: '#000' });
      const tx = c.qr_url ? m + bandH + 2 : m, info = [c.support, c.made_in, B.company, B.address].filter(Boolean).join('\n');
      if (info && w - bw - tx - m - 2 > 18) els.push({ id: uid(), type: 'text', text: info, size: Math.max(6, base * 0.8), x: tx, y: by, w: w - bw - tx - m - 2, h: bandH, color: '#333', font, align: 'left', weight: 400 });
      art.panels.back = { bg: '#ffffff', els: els.concat(s.els.filter(e => e.y + e.h <= by - 1)) };
    }
    // sides: brand + product name on the left, specs/warnings + marks on the right
    for (const side of ['left', 'right']) {
      if (!P[side]) continue;
      const { aw: w, ah: h } = P[side], m = clamp(Math.min(w, h) * 0.08, 3.5, 8), s = stacker(w, h, m), base = pts(w, h, side === 'left' ? 0.12 : 0.07), fg = on(side === 'left' ? prim : '#ffffff');
      if (side === 'left') {
        s.text(B.name || prod.brandName || '', base * 0.8, { color: acc, weight: 700, font, align: 'center' });
        s.text(prod.name || c.headline, base, { color: fg, weight: 700, font, align: 'center' });
        s.text(c.side_left, base * 0.6, { color: fg, font, align: 'center' });
        art.panels.left = { bg: prim, els: s.els };
      } else {
        s.text(c.side_right, base, { font, color: fg });
        if ((c.warnings || []).length) s.text('⚠ ' + c.warnings.join(' '), base * 0.85, { font, color: fg });
        const row = icons.slice(0, 6), ih = clamp(Math.min(s.room(), (w - 2 * m) / Math.max(3, row.length)), 0, 12);
        if (row.length && ih >= 5) row.forEach((ic, i) => s.els.push({ id: uid(), type: 'icon', icon: ic, x: m + i * (ih + 1.5), y: h - m - ih, w: ih, h: ih, color: '#111' }));
        art.panels.right = { bg: '#ffffff', els: s.els };
      }
    }
    if (P.top) {
      const { aw: w, ah: h } = P.top, m = clamp(Math.min(w, h) * 0.08, 3.5, 10), s = stacker(w, h, m), fg = on(prim);
      s.y = h * 0.25;
      s.text(B.name || prod.brandName || '', pts(w, h, 0.08), { color: acc, weight: 700, font, align: 'center' });
      s.text(c.top || prod.name, pts(w, h, 0.14), { color: fg, weight: 700, font, align: 'center' });
      art.panels.top = { bg: prim, els: s.els };
    }
    if (P.bottom) {
      const { aw: w, ah: h } = P.bottom, m = clamp(Math.min(w, h) * 0.08, 3.5, 10), s = stacker(w, h, m), base = pts(w, h, 0.05);
      if ((c.warnings || []).length) s.text('Safety: ' + c.warnings.join(' '), base, { font });
      s.text([c.made_in, B.company, B.address].filter(Boolean).join(' · '), base * 0.9, { font, color: '#333' });
      if (barcodeOnBottom) s.els.push({ id: uid(), type: 'barcode', digits: prod.ean || '', x: w - m - 34, y: h - m - 23.5, w: 34, h: 23.5, color: '#000' });
      const row = icons.slice(0, 7), ih = clamp(Math.min(s.room(), 12), 0, 12), rw = barcodeOnBottom ? w - 2 * m - 36 : w - 2 * m;
      if (row.length && ih >= 5) row.slice(0, Math.max(0, Math.floor((rw + 1.5) / (ih + 1.5)))).forEach((ic, i) => s.els.push({ id: uid(), type: 'icon', icon: ic, x: m + i * (ih + 1.5), y: h - m - ih, w: ih, h: ih, color: '#111' }));
      art.panels.bottom = { bg: '#ffffff', els: s.els };
    }
    return art;
  }

  // ---------- 4. user manual ----------
  const SECTIONS = [
    ['overview', 'Product overview'], ['contents', 'Package contents'], ['components', 'Component identification'], ['setup', 'Installation and setup'],
    ['operation', 'Operating instructions'], ['maintenance', 'Care and maintenance'], ['troubleshooting', 'Troubleshooting'], ['specs', 'Technical specifications'],
    ['safety', 'Safety information'], ['compliance', 'Compliance and disposal'], ['warranty', 'Warranty'], ['support', 'Customer support'],
  ];
  const MANUAL_SYS = `You write clear consumer user manuals. Use only facts from the product information; where a fact is unknown, write a short placeholder in [square brackets] for the user to fill in (e.g. [warranty period]). Never invent certifications.
Format each section body as plain text: paragraphs separated by blank lines, bullet lines start with "- ", numbered steps start with "1. ", tables are lines like "| Problem | Cause | Solution |" (first line = header).
Answer ONLY with JSON: {"sections":{"overview":"…","contents":"…","components":"…","setup":"…","operation":"…","maintenance":"…","troubleshooting":"| Problem | Possible cause | Solution |\\n| … | … | … |","specs":"| Item | Value |\\n…","safety":"…","compliance":"…","warranty":"…","support":"…"}}`;
  function manualFallback(prod, brand) {
    const B = brand || {}, feats = list(prod.features), acc = list(prod.accessories);
    const s = {
      overview: `${prod.name || '[Product name]'} by ${B.name || prod.brandName || '[brand]'}.\n\n${feats.map(f => '- ' + f).join('\n')}`,
      contents: [prod.name || 'Product', ...acc, 'This user manual'].map(x => '- 1 × ' + x).join('\n'),
      components: '| No. | Part | Function |\n| 1 | [part] | [what it does] |',
      setup: '1. Unpack the product and check the contents.\n2. [Connect / charge / install].\n3. [Switch on].',
      operation: '1. [How to use the main function].\n2. [Other functions].',
      maintenance: '- Clean with a dry, soft cloth.\n- Store in a dry place away from heat and direct sunlight.',
      troubleshooting: '| Problem | Possible cause | Solution |\n| Does not switch on | Battery empty / not connected | Charge or check the connection |\n| [problem] | [cause] | [solution] |',
      specs: `| Item | Value |\n| Dimensions | ${prod.L} × ${prod.W} × ${prod.H} mm |\n| Weight | ${prod.weight || '?'} g |`,
      safety: '- Read this manual before use and keep it for future reference.\n- Keep away from water, fire and extreme temperatures.' + (prod.battery ? '\n- Contains a battery: do not puncture, short-circuit or dispose of in fire.' : '') + (prod.children ? '\n- Not suitable for children under 3 years: small parts.' : ''),
      compliance: (prod.electronic !== false ? 'Do not dispose of electrical products with household waste. Take them to a collection point for recycling.\n\n' : '') + '[Declarations of conformity / regulatory statements for your markets]',
      warranty: `${B.name || prod.brandName || '[Brand]'} warrants this product against defects in materials and workmanship for [warranty period] from the date of purchase.`,
      support: [B.company, B.address, B.website || prod.website, B.email, B.phone].filter(Boolean).join('\n') || '[website] · [e-mail] · [phone]',
    };
    return { title: (prod.name || 'Product') + ' — User manual', sections: SECTIONS.map(([id, title]) => ({ id, title, body: s[id] || '' })), source: 'rules' };
  }
  async function manual(prod, brand, files, images) {
    const j = await PackLLM.ask(MANUAL_SYS, productText(prod, files) + `\nBrand / support: ${JSON.stringify({ name: brand && brand.name, company: brand && brand.company, address: brand && brand.address, website: brand && brand.website, email: brand && brand.email, phone: brand && brand.phone })}`, { images, maxTokens: 7000 });
    const f = manualFallback(prod, brand), got = (j && j.sections) || {};
    return { title: f.title, sections: SECTIONS.map(([id, title]) => ({ id, title, body: String((Array.isArray(got) ? (got.find(s => s.id === id) || {}).body : got[id]) || (f.sections.find(s => s.id === id) || {}).body || '') })), source: 'ai' };
  }

  // ---------- 5. market suggestions (AI, labelled as suggestions) ----------
  async function marketSuggestions(prod, codes) {
    const j = await PackLLM.ask(`You are an assistant for product-compliance research. List packaging, labelling and user-documentation items the manufacturer should CHECK with a compliance professional for the target markets. These are suggestions, not legal advice; say when something depends on details you do not know. Answer ONLY with JSON: {"suggestions":[{"market":"EU","item":"…","why":"…"}]} (max 12).`,
      productText(prod, []) + '\nMarkets: ' + codes.join(', '), { maxTokens: 3000 });
    return (j.suggestions || []).filter(s => s && s.item).map(s => ({ market: String(s.market || ''), item: String(s.item), why: String(s.why || '') }));
  }
  return { productText, analyze, recommend, copy, copyFallback, layout, manual, manualFallback, marketSuggestions, SECTIONS, list, uid };
})();
