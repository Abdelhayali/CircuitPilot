'use strict';
// Packaging Generator UI: projects + brand profiles (home), and the workflow
// Product → AI analysis → Packaging → Dieline → Artwork → Manual → Preview → Market & validate → Export.
// Autosaves to IndexedDB (PackStore); version snapshots; works without AI (rule-based defaults), better with it.
const PackApp = (() => {
  const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = PackArt.esc, r1 = v => Math.round(v * 10) / 10, uid = PackContent.uid;
  const main = $('#pkMain');
  let proj = null, brands = [], files = [], step = 'product', saveT = 0, lastSnap = 0;
  const imgs = new Map();
  const brand = () => (proj && brands.find(b => b.id === proj.brandId)) || null;
  const res = { img: id => id === 'brand:logo' ? ((brand() && brand().logo) || imgs.get(proj && proj.product.logo) || '') : (imgs.get(id) || '') };
  const STEPS = [['product', 'Product'], ['analyze', 'AI analysis'], ['pack', 'Packaging'], ['dieline', 'Dieline'], ['art', 'Artwork'], ['manual', 'User manual'], ['preview', 'Preview'], ['validate', 'Market & validate'], ['export', 'Export']];

  // ---------- small UI helpers ----------
  let toastT = 0;
  function toast(msg, ms = 3200) { const t = $('#pkToast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.add('hidden'), ms); }
  function modal(html) { $('#pkModalBody').innerHTML = html; $('#pkModal').classList.remove('hidden'); return $('#pkModalBody'); }
  const closeModal = () => $('#pkModal').classList.add('hidden');
  $('#pkModal').addEventListener('click', e => { if (e.target.id === 'pkModal' || e.target.closest('[data-close]')) closeModal(); });
  async function busy(btn, label, fn) {
    const old = btn ? btn.innerHTML : ''; if (btn) { btn.disabled = true; btn.innerHTML = `<span class="spin"></span> ${esc(label)}`; }
    try { return await fn(); } catch (e) { console.error(e); toast('✗ ' + (e.name === 'AbortError' ? 'stopped' : e.message), 7000); }
    finally { if (btn && btn.isConnected) { btn.disabled = false; btn.innerHTML = old; } }
  }
  const getP = (o, path) => path.split('.').reduce((a, k) => a == null ? a : a[k], o);
  const setP = (o, path, v) => { const ks = path.split('.'), last = ks.pop(); const t = ks.reduce((a, k) => a[k] == null ? (a[k] = {}) : a[k], o); t[last] = v; };

  // ---------- save / versions ----------
  function save(now) {
    if (!proj) return;
    clearTimeout(saveT); $('#pkSaved').textContent = 'Saving…';
    saveT = setTimeout(async () => {
      proj.updated = Date.now();
      try {
        await PackStore.put('projects', proj); $('#pkSaved').textContent = 'Saved';
        if (Date.now() - lastSnap > 10 * 60 * 1000) { lastSnap = Date.now(); await PackStore.snapshot(proj, 'Autosave'); }
      } catch (e) { $('#pkSaved').textContent = '✗ not saved: ' + e.message; }
    }, now ? 0 : 700);
  }
  async function snap(label) { if (!proj) return; await PackStore.put('projects', proj); await PackStore.snapshot(proj, label); lastSnap = Date.now(); }
  async function versions() {
    const vs = await PackStore.versions(proj.id);
    const b = modal(`<h3>Version history</h3><p class="small muted">A version is saved after every AI generation, when you click “Save version”, and every 10 minutes while you edit.</p>
      <div class="row" style="margin-bottom:8px"><input id="vLabel" placeholder="Name this version (optional)" style="flex:1"><button id="vSave" class="primary">Save version</button></div>
      <table class="t"><tr><th>When</th><th>Version</th><th></th></tr>${vs.map(v => `<tr><td>${new Date(v.time).toLocaleString()}</td><td>${esc(v.label)}</td><td><button class="small" data-restore="${v.id}">Restore</button></td></tr>`).join('') || '<tr><td colspan="3" class="muted">No versions yet</td></tr>'}</table>
      <div class="row" style="margin-top:12px;justify-content:flex-end"><button data-close>Close</button></div>`);
    $('#vSave', b).onclick = async () => { await snap($('#vLabel', b).value.trim() || 'Saved by you'); toast('Version saved'); versions(); };
    b.onclick = async e => {
      const r = e.target.closest('[data-restore]'); if (!r) return;
      const v = vs.find(x => x.id === +r.dataset.restore); if (!v) return;
      await snap('Before restore'); proj = Object.assign(v.data, { id: proj.id, updated: Date.now() }); await PackStore.put('projects', proj);
      closeModal(); toast('Restored the version of ' + new Date(v.time).toLocaleString()); G.key = ''; renderProject();
    };
  }

  // ---------- header ----------
  function header() {
    const ms = PackLLM.models(), cur = PackLLM.current();
    $('#pkModel').innerHTML = ms.length ? ms.map(m => `<option value="${esc(m.id)}" ${cur && cur.id === m.id ? 'selected' : ''}>${esc(m.label)}${m.pname ? ' — ' + esc(m.pname) : ''}</option>`).join('') : '<option value="">No AI connected</option>';
    $('#pkModel').title = ms.length ? 'The AI model used here (connect more in CircuitPilot → 🔑 Connect AI)' : 'Connect an AI in CircuitPilot (🔑 Connect AI): the same browser shares it with this page';
    const u = PackLLM.signedIn();
    $('#pkUser').innerHTML = u ? `Signed in as <b>${esc(u)}</b>` : `<a href="index.html" title="Sign in with GitHub in CircuitPilot">Sign in</a> · projects stay in this browser`;
    $('#pkName').classList.toggle('hidden', !proj); $('#pkVersions').classList.toggle('hidden', !proj);
    if (proj) $('#pkName').value = proj.name;
  }
  $('#pkModel').onchange = e => { PackLLM.choose(e.target.value); toast('AI: ' + e.target.selectedOptions[0].textContent); };
  $('#pkName').oninput = e => { if (proj) { proj.name = e.target.value; save(); } };
  $('#pkHome').onclick = () => { save(true); home(); };
  $('#pkVersions').onclick = () => versions();
  $('#pkTheme').onclick = () => { const d = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark'; document.documentElement.setAttribute('data-theme', d); try { localStorage.setItem('cp.theme', d); } catch (e) { } };

  // ---------- home: projects + brands ----------
  function defaultProject(name, brandId) {
    const b = brands.find(x => x.id === brandId);
    return {
      id: PackStore.uid('p'), name: name || 'New product', created: Date.now(), updated: Date.now(), brandId: brandId || '', step: 'product',
      product: { name: name || '', category: 'Electronics', L: 80, W: 50, H: 20, weight: 120, features: '', accessories: '', markets: ['EU'], channel: 'retail', prefs: '', brandName: b ? b.name : '', color1: (b && b.primary) || '#1f3a8a', color2: (b && b.accent) || '#f59e0b', fragile: true, electronic: true, battery: false, wireless: false, mains: false, children: false, origin: '', website: (b && b.website) || '', support: '', ean: '', notes: '', photos: [], logo: '' },
      pack: { format: 'rte', material: 'sbs350', t: 0.45, clearance: 2, L: 84, W: 54, D: 24, insert: false, print: 'CMYK offset, outside', finish: 'Matte lamination' },
      analysis: null, copy: null, art: null, manual: null, manualFormat: 'a5', checks: {}, marketAI: [], visited: {},
    };
  }
  async function home() {
    proj = null; header(); $('#pkSaved').textContent = '';
    const ps = (await PackStore.all('projects')).sort((a, b) => b.updated - a.updated); brands = await PackStore.all('brands');
    main.innerHTML = `<div class="pk-home">
      <div class="pk-hero"><div><h1>AI Product Packaging Generator</h1><div class="muted">Retail boxes, shipping cartons and user manuals — dimensionally accurate dielines and print files you can hand to a packaging printer.</div></div></div>
      <div class="pk-flow">${['Create product', 'Product info', 'AI analysis', 'Packaging', 'Dieline', 'Artwork', 'User manual', 'Preview', 'Validate', 'Factory package'].map((s, i) => `<span>${i + 1}. ${s}</span>`).join('')}</div>
      <div class="pk-sec">Projects <span class="spacer"></span><button id="hImport" class="small">Import project (.json)</button></div>
      <div class="pk-grid"><div class="pk-card new" id="hNew">＋ New packaging project</div>
      ${ps.map(p => `<div class="pk-card" data-id="${p.id}"><div class="thumb" data-open="${p.id}">${thumb(p)}</div><h3>${esc(p.name)}</h3>
        <div class="small muted">${esc(PackFormats.find(p.pack.format).name)} · ${p.pack.L}×${p.pack.W}×${p.pack.D} mm<br>Edited ${new Date(p.updated).toLocaleString()}</div>
        <div class="row"><button class="small primary" data-open="${p.id}">Open</button><button class="small" data-dup="${p.id}">Duplicate</button><button class="small" data-exp="${p.id}" title="Download the project as a file (backup / move to another PC)">⤓</button><span class="spacer"></span><button class="small danger" data-del="${p.id}">Delete</button></div></div>`).join('')}</div>
      <div class="pk-sec">Brand profiles <span class="spacer"></span><button id="hBrand" class="small">＋ New brand</button></div>
      <div class="pk-grid">${brands.map(b => `<div class="pk-card"><div class="row">${b.logo ? `<img src="${b.logo}" style="height:28px;max-width:90px;object-fit:contain">` : ''}<h3>${esc(b.name)}</h3></div>
        <div class="row small">${['primary', 'secondary', 'accent'].map(k => `<span class="swatch" style="background:${esc(b[k] || '#fff')}"></span>`).join('')} <span class="muted">${esc(b.company || '')}</span></div>
        <div class="row"><button class="small" data-bedit="${b.id}">Edit</button><span class="spacer"></span><button class="small danger" data-bdel="${b.id}">Delete</button></div></div>`).join('') || '<div class="muted small">Save your logo, colours, fonts and company / support details once and reuse them on every box and manual.</div>'}</div>
      <p class="small muted" style="margin-top:28px">Projects, files and brand profiles are stored in this browser (IndexedDB) — use ⤓ to back a project up. AI uses the model connected in <a href="index.html">CircuitPilot</a>. Compliance items are a checklist to verify with a professional, not legal advice.</p></div>`;
    $('#hNew').onclick = () => newProject();
    $('#hBrand').onclick = () => editBrand();
    $('#hImport').onclick = () => importProject();
    main.onclick = async e => {
      const t = e.target.closest('[data-open],[data-dup],[data-del],[data-exp],[data-bedit],[data-bdel]'); if (!t) return;
      if (t.dataset.open) return open(t.dataset.open);
      if (t.dataset.dup) { const p = await PackStore.get('projects', t.dataset.dup); await PackStore.duplicateProject(p); return home(); }
      if (t.dataset.exp) return exportProjectFile(await PackStore.get('projects', t.dataset.exp));
      if (t.dataset.del) { const p = ps.find(x => x.id === t.dataset.del); if (confirm(`Delete “${p.name}” with its files and versions? This cannot be undone.`)) { await PackStore.deleteProject(p.id); home(); } return; }
      if (t.dataset.bedit) return editBrand(brands.find(b => b.id === t.dataset.bedit));
      if (t.dataset.bdel) { if (confirm('Delete this brand profile?')) { await PackStore.del('brands', t.dataset.bdel); home(); } }
    };
  }
  function thumb(p) {
    try { const g = PackFormats.make(p.pack.format, packParams(p)); return PackArt.sheetSVG(g, { art: p.art || { base: p.product.color1 }, res: { img: () => '' }, margin: 4, layers: { dims: false, labels: false, bleed: false } }); }
    catch (e) { return '📦'; }
  }
  function newProject() {
    const b = modal(`<h3>New packaging project</h3><div class="form" style="grid-template-columns:1fr">
      <label>Product name<input id="nName" placeholder="e.g. XIAO BLE sensor board kit"></label>
      <label>Brand profile<select id="nBrand"><option value="">— none (enter brand details in the project) —</option>${brands.map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select></label></div>
      <div class="row" style="justify-content:flex-end;margin-top:12px"><button data-close>Cancel</button><button id="nGo" class="primary">Create</button></div>`);
    $('#nName', b).focus();
    $('#nGo', b).onclick = async () => { const p = defaultProject($('#nName', b).value.trim() || 'New product', $('#nBrand', b).value); await PackStore.put('projects', p); closeModal(); open(p.id); };
  }
  function editBrand(br) {
    const B = Object.assign({ id: PackStore.uid('b'), name: '', logo: '', primary: '#1f3a8a', secondary: '#e5e7eb', accent: '#f59e0b', font: 'sans', company: '', address: '', website: '', email: '', phone: '', support: '' }, br || {});
    const b = modal(`<h3>${br ? 'Edit' : 'New'} brand profile</h3><div class="form">
      <label>Brand name<input data-b="name" value="${esc(B.name)}"></label>
      <label>Font<select data-b="font">${Object.keys(PackArt.FONTS).map(f => `<option ${B.font === f ? 'selected' : ''}>${f}</option>`).join('')}</select></label>
      <label>Primary colour<input type="color" data-b="primary" value="${esc(B.primary)}"></label><label>Secondary colour<input type="color" data-b="secondary" value="${esc(B.secondary)}"></label><label>Accent colour<input type="color" data-b="accent" value="${esc(B.accent)}"></label>
      <label class="wide">Logo (PNG/SVG/JPG)<span class="row"><input type="file" id="bLogo" accept="image/*"><img id="bLogoImg" src="${B.logo || ''}" style="height:34px;max-width:140px;object-fit:contain;${B.logo ? '' : 'display:none'}"></span></label>
      <label class="wide">Company (manufacturer / importer)<input data-b="company" value="${esc(B.company)}"></label>
      <label class="wide">Postal address<textarea data-b="address" rows="2">${esc(B.address)}</textarea></label>
      <label>Website<input data-b="website" value="${esc(B.website)}"></label><label>Support e-mail<input data-b="email" value="${esc(B.email)}"></label><label>Phone<input data-b="phone" value="${esc(B.phone)}"></label></div>
      <div class="row" style="justify-content:flex-end;margin-top:12px"><button data-close>Cancel</button><button id="bSave" class="primary">Save brand</button></div>`);
    $('#bLogo', b).onchange = async e => { const f = e.target.files[0]; if (!f) return; B.logo = await PackStore.toDataURL(f); $('#bLogoImg', b).src = B.logo; $('#bLogoImg', b).style.display = ''; };
    $('#bSave', b).onclick = async () => {
      $$('[data-b]', b).forEach(i => B[i.dataset.b] = i.value);
      if (!B.name.trim()) return toast('Enter the brand name');
      await PackStore.put('brands', B); brands = await PackStore.all('brands'); closeModal(); toast('Brand saved');
      if (proj) { renderStep(); } else home();
    };
  }
  function exportProjectFile(p) { PackExport.download((p.name || 'packaging').replace(/[^\w.-]+/g, '_') + '.packaging.json', JSON.stringify({ kind: 'circuitpilot-packaging', version: 1, project: p }, null, 1), 'application/json'); }
  function importProject() {
    const i = document.createElement('input'); i.type = 'file'; i.accept = '.json,application/json';
    i.onchange = async () => { try { const j = JSON.parse(await i.files[0].text()); const p = j.project || j; if (!p.pack || !p.product) throw new Error('not a packaging project'); p.id = PackStore.uid('p'); p.updated = Date.now(); await PackStore.put('projects', p); home(); toast('Imported (uploaded files are not inside the .json)'); } catch (e) { toast('✗ ' + e.message); } };
    i.click();
  }

  // ---------- project ----------
  async function open(id) {
    proj = await PackStore.get('projects', id); if (!proj) return home();
    brands = await PackStore.all('brands'); files = await PackStore.byProject('files', id);
    imgs.clear(); for (const f of files) if (/^image\//.test(f.type)) imgs.set(f.id, await PackStore.fileURL(f.id));
    step = proj.step || 'product'; G.key = ''; lastSnap = Date.now(); header(); renderProject();
    try { history.replaceState(null, '', '#' + id); } catch (e) { }
  }
  function renderProject() {
    header();
    main.innerHTML = `<div class="pk-proj"><nav class="pk-steps" id="pkSteps"></nav><section class="pk-body" id="pkBody"></section></div>`;
    $('#pkSteps').onclick = e => { const b = e.target.closest('[data-step]'); if (b) go(b.dataset.step); };
    renderStep();
  }
  const done = s => ({ product: !!proj.product.name, analyze: !!proj.analysis, pack: !!(proj.visited || {}).pack, dieline: !!(proj.visited || {}).dieline, art: !!proj.art, manual: !!proj.manual, preview: !!(proj.visited || {}).preview, validate: !!(proj.visited || {}).validate, export: !!proj.exported })[s];
  function go(s) { step = s; proj.step = s; proj.visited = proj.visited || {}; proj.visited[s] = true; save(); renderStep(); $('#pkBody') && ($('#pkBody').scrollTop = 0); }
  function navButtons() {
    const i = STEPS.findIndex(s => s[0] === step);
    return `<div class="pk-nav">${i > 0 ? `<button data-go="${STEPS[i - 1][0]}">← ${STEPS[i - 1][1]}</button>` : ''}<span class="spacer"></span>${i < STEPS.length - 1 ? `<button class="primary" data-go="${STEPS[i + 1][0]}">${STEPS[i + 1][1]} →</button>` : ''}</div>`;
  }
  function renderStep() {
    $('#pkSteps').innerHTML = STEPS.map(([id, l], i) => `<button data-step="${id}" class="${id === step ? 'on' : ''} ${done(id) ? 'done' : ''}"><span class="n">${done(id) && id !== step ? '✓' : i + 1}</span><span class="lbl2">${l}</span></button>`).join('');
    // a fresh element per step, so listeners of the previous step don't pile up
    const old = $('#pkBody'), body = old.cloneNode(false); old.replaceWith(body);
    document.onkeydown = null; window.onresize = null;
    const R = { product: stepProduct, analyze: stepAnalyze, pack: stepPack, dieline: stepDieline, art: stepArt, manual: stepManual, preview: stepPreview, validate: stepValidate, export: stepExport }[step];
    R(body);
    body.addEventListener('click', e => { const g = e.target.closest('[data-go]'); if (g) go(g.dataset.go); });
  }
  // generic two-way binding: <input data-k="product.name"> (data-num for numbers, checkbox → boolean)
  function bind(root, after) {
    root.addEventListener('input', e => {
      const t = e.target; if (!t.dataset || !t.dataset.k) return;
      let v = t.type === 'checkbox' ? t.checked : t.value;
      if (t.dataset.num != null && t.type !== 'checkbox') v = v === '' ? '' : +v;
      setP(proj, t.dataset.k, v); save(); after && after(t);
    });
  }
  const inp = (k, label, o = {}) => { const v = getP(proj, k); return `<label class="${o.wide ? 'wide' : ''}">${label}<input data-k="${k}" ${o.num ? `data-num type="number" step="${o.step || 'any'}" min="0"` : ''} value="${esc(v == null ? '' : v)}" placeholder="${esc(o.ph || '')}"></label>`; };
  const area = (k, label, o = {}) => `<label class="wide">${label}<textarea data-k="${k}" rows="${o.rows || 3}" placeholder="${esc(o.ph || '')}">${esc(getP(proj, k) || '')}</textarea></label>`;
  const chk = (k, label) => `<label class="chk"><input type="checkbox" data-k="${k}" ${getP(proj, k) ? 'checked' : ''}> ${label}</label>`;

  // ---------- 1. product ----------
  const kindOf = f => /^image\//.test(f.type) ? 'photo' : /\.(stl|obj|3mf|step|stp|iges|igs|f3d|fcstd|sldprt|dxf|dwg)$/i.test(f.name) ? 'cad' : 'doc';
  function stepProduct(body) {
    const P = proj.product, markets = PackMarkets.codes;
    body.innerHTML = `<h2>Product information</h2><p class="lead">Describe the product. Photos, spec sheets, existing manuals and CAD files help the AI — everything stays in this browser.</p>
      <div class="form">
        ${inp('product.name', 'Product name', { ph: 'XIAO BLE sensor board kit' })}
        <label>Category<select data-k="product.category">${['Electronics', 'Electronics kit', 'Toy', 'Tool', 'Cosmetics', 'Food supplement', 'Home & kitchen', 'Sports', 'Apparel accessory', 'Other'].map(c => `<option ${P.category === c ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
        <label>Brand profile<select id="pBrand"><option value="">— none —</option>${brands.map(b => `<option value="${b.id}" ${proj.brandId === b.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select><span class="small"><a href="#" id="pNewBrand">＋ new brand</a></span></label>
        ${inp('product.brandName', 'Brand name (if no profile)')}
        ${inp('product.L', 'Product length (mm)', { num: 1 })}${inp('product.W', 'Product width (mm)', { num: 1 })}${inp('product.H', 'Product height (mm)', { num: 1 })}${inp('product.weight', 'Weight (g)', { num: 1 })}
        ${area('product.features', 'Key features (one per line)', { ph: 'Bluetooth 5 Low Energy\nUSB-C charging\n6-axis motion sensor' })}
        ${area('product.accessories', 'In the box / accessories (one per line)', { ph: 'USB-C cable\nPin headers' })}
        <label>Sales channel<select data-k="product.channel">${['retail', 'e-commerce', 'retail + e-commerce', 'B2B / industrial', 'subscription box'].map(c => `<option ${P.channel === c ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
        ${inp('product.origin', 'Made in (country)')}${inp('product.website', 'Website / QR link')}${inp('product.ean', 'EAN-13 / UPC barcode digits', { ph: '12 or 13 digits' })}
        <label>Main colour<input type="color" data-k="product.color1" value="${esc(P.color1)}"></label><label>Accent colour<input type="color" data-k="product.color2" value="${esc(P.color2)}"></label>
        ${area('product.prefs', 'Packaging preferences', { rows: 2, ph: 'e.g. premium unboxing, plastic-free, hang tab, window, kraft look' })}
        <div class="wide"><div class="small muted" style="margin-bottom:4px">Target markets</div><div class="row">${markets.map(c => `<label class="chk small"><input type="checkbox" data-mk="${c}" ${(P.markets || []).includes(c) ? 'checked' : ''}> ${esc(PackMarkets.M[c].name)}</label>`).join('')}</div></div>
        <div class="wide row">${chk('product.fragile', 'Fragile')}${chk('product.electronic', 'Electrical / electronic')}${chk('product.battery', 'Contains a battery')}${chk('product.wireless', 'Wireless (BLE, Wi-Fi…)')}${chk('product.mains', 'Mains powered')}${chk('product.children', 'For children')}</div>
        ${area('product.notes', 'Other notes for the AI', { rows: 2 })}
      </div>
      <div class="box"><h3>Logo</h3><div class="row"><input type="file" id="pLogo" accept="image/*"> ${res.img('brand:logo') ? `<img src="${res.img('brand:logo')}" style="height:34px;max-width:160px;object-fit:contain">` : '<span class="small muted">The brand profile’s logo is used when there is one.</span>'}</div></div>
      <div class="box"><h3>Photos, documents and CAD files</h3>
        <div class="drop" id="pDrop">Drop files here or click — photos (JPG/PNG), spec sheets / manuals (PDF, TXT), CAD (STL, OBJ, STEP…)</div><input type="file" id="pFiles" multiple class="hidden">
        <div class="files" id="pList"></div><div id="pCad" class="small" style="margin-top:6px"></div></div>
      ${navButtons()}`;
    bind(body);
    $('#pBrand').onchange = e => { proj.brandId = e.target.value; const b = brand(); if (b) { proj.product.brandName = b.name; proj.product.color1 = b.primary || proj.product.color1; proj.product.color2 = b.accent || proj.product.color2; if (b.website && !proj.product.website) proj.product.website = b.website; } save(); renderStep(); };
    $('#pNewBrand').onclick = e => { e.preventDefault(); editBrand(); };
    body.addEventListener('change', e => { const m = e.target.dataset.mk; if (!m) return; const s = new Set(proj.product.markets || []); e.target.checked ? s.add(m) : s.delete(m); proj.product.markets = [...s]; save(); });
    $('#pLogo').onchange = async e => { const f = e.target.files[0]; if (!f) return; const r = await PackStore.addFile(proj.id, f, 'logo'); files.push(r); imgs.set(r.id, await PackStore.fileURL(r.id)); proj.product.logo = r.id; save(); renderStep(); };
    const drop = $('#pDrop'), pick = $('#pFiles');
    drop.onclick = () => pick.click(); pick.onchange = () => addFiles(pick.files);
    drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); }; drop.ondragleave = () => drop.classList.remove('over');
    drop.ondrop = e => { e.preventDefault(); drop.classList.remove('over'); addFiles(e.dataTransfer.files); };
    renderFiles();
  }
  function renderFiles() {
    const L = $('#pList'); if (!L) return;
    L.innerHTML = files.filter(f => f.kind !== 'logo').map(f => `<div class="file" title="${esc(f.name)}">${f.kind === 'photo' ? `<img src="${imgs.get(f.id) || ''}">` : `<div class="ic">${f.kind === 'cad' ? '🧊' : '📄'}</div>`}<div class="nm">${esc(f.name)}</div><div class="muted">${f.kind}${f.px ? ` · ${f.px.w}×${f.px.h}` : ''}${f.text ? ' · text ✓' : ''}${f.bbox ? ' · ' + f.bbox.map(r1).join('×') : ''}</div><button class="x small" data-rm="${f.id}" title="Remove">✕</button></div>`).join('');
    L.onclick = async e => { const b = e.target.closest('[data-rm]'); if (!b) return; await PackStore.del('files', b.dataset.rm); files = files.filter(f => f.id !== b.dataset.rm); proj.product.photos = (proj.product.photos || []).filter(id => id !== b.dataset.rm); save(); renderFiles(); };
    const cad = files.filter(f => f.bbox)[0];
    const c = $('#pCad'); if (c) c.innerHTML = cad ? `CAD size of <b>${esc(cad.name)}</b>: ${cad.bbox.map(r1).join(' × ')} mm <button class="small" id="pUseCad">Use as product size</button>` : '';
    if (cad && $('#pUseCad')) $('#pUseCad').onclick = () => { const [a, b, c2] = [...cad.bbox].sort((x, y) => y - x); Object.assign(proj.product, { L: r1(a), W: r1(b), H: r1(c2) }); save(); renderStep(); toast('Product size set from the CAD model'); };
  }
  async function addFiles(list) {
    for (const f of list) {
      const kind = kindOf(f), extra = {};
      try {
        if (kind === 'doc' && /pdf$/i.test(f.type || f.name)) extra.text = await pdfText(f);
        else if (kind === 'doc' && (/^text\//.test(f.type) || /\.(txt|md|csv|json)$/i.test(f.name))) extra.text = (await f.text()).slice(0, 40000);
        else if (kind === 'cad' && /\.(stl|obj)$/i.test(f.name)) extra.bbox = await cadBox(f);
      } catch (e) { console.warn(e); }
      const r = await PackStore.addFile(proj.id, f, kind, extra); files.push(r);
      if (kind === 'photo') { imgs.set(r.id, await PackStore.fileURL(r.id)); proj.product.photos = [...(proj.product.photos || []), r.id]; }
    }
    save(); renderFiles(); toast(`${list.length} file(s) added`);
  }
  async function pdfText(file) {
    await PackExport.load('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js');
    const L = window.pdfjsLib; L.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    const doc = await L.getDocument({ data: await file.arrayBuffer() }).promise; let out = '';
    for (let i = 1; i <= Math.min(doc.numPages, 25); i++) { const c = await (await doc.getPage(i)).getTextContent(); out += c.items.map(x => x.str).join(' ') + '\n'; if (out.length > 40000) break; }
    return out.slice(0, 40000);
  }
  async function cadBox(file) {
    const buf = await file.arrayBuffer(), mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    const add = (x, y, z) => { [x, y, z].forEach((v, i) => { if (v < mn[i]) mn[i] = v; if (v > mx[i]) mx[i] = v; }); };
    const dv = new DataView(buf);
    if (/\.stl$/i.test(file.name) && buf.byteLength >= 84 && 84 + dv.getUint32(80, true) * 50 === buf.byteLength) {
      const n = dv.getUint32(80, true); for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) { const o = 84 + i * 50 + 12 + k * 12; add(dv.getFloat32(o, true), dv.getFloat32(o + 4, true), dv.getFloat32(o + 8, true)); }
    } else {
      const t = new TextDecoder().decode(buf), re = /\.obj$/i.test(file.name) ? /^v\s+(\S+)\s+(\S+)\s+(\S+)/gm : /vertex\s+(\S+)\s+(\S+)\s+(\S+)/g; let m;
      while ((m = re.exec(t))) add(+m[1], +m[2], +m[3]);
    }
    return mn[0] === Infinity ? null : mx.map((v, i) => v - mn[i]);
  }
  const aiImages = () => files.filter(f => f.kind === 'photo').slice(0, 4).map(f => ({ url: imgs.get(f.id) })).filter(i => i.url);

  // ---------- 2. analysis ----------
  function stepAnalyze(body) {
    const A = proj.analysis, fm = A && PackFormats.find(A.format), mat = A && PackFormats.material(A.material);
    body.innerHTML = `<h2>AI analysis</h2><p class="lead">The AI reads the product information, photos and documents and recommends the packaging type, material, box size and insert. Without an AI, the rule-based recommendation gives a sensible start.</p>
      <div class="row"><button id="aAI" class="primary" ${PackLLM.ready() ? '' : 'disabled title="Connect an AI in CircuitPilot first"'}>✨ Analyze with AI</button><button id="aRules">Rule-based recommendation</button>${PackLLM.ready() ? '' : '<span class="small muted">No AI connected — <a href="index.html">connect one in CircuitPilot</a> (🔑 Connect AI)</span>'}</div>
      ${A ? `<div class="box"><h3>Recommendation ${A.source === 'ai' ? '<span class="tagai">AI suggestion</span>' : '<span class="tagai">rule-based</span>'}</h3>
        <p>${esc(A.summary)}</p>
        <div class="kv"><span>Packaging</span><b>${esc(fm.name)}</b><span>Material</span><span>${esc(mat.name)} (${mat.t} mm)</span><span>Clearance</span><span>${A.clearance_mm} mm each side</span>
        <span>Fragility</span><span>${esc(A.fragility || '')}</span><span>Insert</span><span>${esc(A.insert ? `${A.insert.type || ''} — ${A.insert.material || ''} ${A.insert.description || ''}` : '—')}</span>
        <span>Arrangement</span><span>${esc(A.arrangement || '')}</span><span>Printing</span><span>${esc(A.print || '')}</span><span>Finish</span><span>${esc(A.finish || '')}</span></div>
        ${(A.reasons || []).length ? `<h3 style="margin-top:12px">Why</h3><ul>${A.reasons.map(r => `<li>${esc(r)}</li>`).join('')}</ul>` : ''}
        ${(A.warnings || []).length ? `<h3>Watch out</h3><ul class="warn">${A.warnings.map(r => `<li>${esc(r)}</li>`).join('')}</ul>` : ''}
        <div class="row" style="margin-top:10px"><button id="aApply" class="primary">Use this recommendation</button><span class="small muted">Sets the format, material and inside size (product + clearance${A.insert && A.insert.type === 'card' ? ' + card insert' : ''}).</span></div></div>` : ''}
      ${navButtons()}`;
    $('#aAI').onclick = e => busy(e.target, 'Analyzing…', async () => { proj.analysis = await PackContent.analyze(proj.product, files, aiImages()); save(); await snap('AI analysis'); renderStep(); });
    $('#aRules').onclick = () => { proj.analysis = PackContent.recommend(proj.product); save(); renderStep(); };
    if ($('#aApply')) $('#aApply').onclick = () => { applyRec(); toast('Recommendation applied'); go('pack'); };
  }
  function applyRec() {
    const A = proj.analysis, P = proj.product, mat = PackFormats.material(A.material), c = +A.clearance_mm || 2, ins = A.insert && A.insert.type === 'card';
    Object.assign(proj.pack, { format: A.format, material: mat.id, t: mat.t, clearance: c, L: r1(+P.L + 2 * c), W: r1(+P.W + 2 * c), D: r1(+P.H + 2 * c + (ins ? 10 : 0)), insert: ins, print: A.print || proj.pack.print, finish: A.finish || proj.pack.finish });
    G.key = ''; save();
  }

  // ---------- geometry (cached) ----------
  const G = { key: '', geo: null, out: null, ins: null, insOut: null };
  function packParams(p) {
    const k = p.pack, f = PackFormats.find(k.format), o = { L: +k.L, W: +k.W, D: +k.D, t: +k.t };
    (f.params || []).forEach(q => { if (!(q.k in o) && k[q.k] !== undefined && k[q.k] !== '' && k[q.k] != null) o[q.k] = +k[q.k]; });
    return o;
  }
  async function geometry() {
    const key = JSON.stringify([proj.pack.format, packParams(proj), proj.pack.insert, proj.product.L, proj.product.W]);
    if (key === G.key && G.geo) return G;
    G.geo = PackFormats.make(proj.pack.format, packParams(proj)); G.out = await PackArt.outline(G.geo);
    if (proj.pack.insert && PackFormats.find(proj.pack.format).kind === 'box') {
      G.ins = PackFormats.make('insert-card', { L: +proj.pack.L, W: +proj.pack.W, t: +proj.pack.t, leg: Math.max(5, +proj.pack.D - +proj.product.H - 1), pl: +proj.product.L + 1, pw: +proj.product.W + 1 });
      G.insOut = await PackArt.outline(G.ins);
    } else { G.ins = null; G.insOut = null; }
    G.key = key; return G;
  }

  // ---------- 3. packaging ----------
  function stepPack(body) {
    const k = proj.pack, f = PackFormats.find(k.format), A = proj.analysis, P = proj.product;
    const groups = [...new Set(PackFormats.REGISTRY.filter(x => x.kind !== 'insert').map(x => x.group))];
    const kg = (+P.weight || 0) / 1000, mat = PackFormats.material(k.material);
    const fits = +k.L >= +P.L && +k.W >= +P.W && +k.D >= +P.H;
    body.innerHTML = `<h2>Packaging type and size</h2><p class="lead">Choose the format and material. Inside dimensions are the space for the product (L = front width, W = depth, H = height).</p>
      ${groups.map(g => `<div class="small muted" style="margin:10px 0 6px;font-weight:700">${esc(g)}</div><div class="fmts">${PackFormats.REGISTRY.filter(x => x.group === g && x.kind !== 'insert').map(x => `<button class="fmt ${x.id === k.format ? 'on' : ''}" data-fmt="${x.id}" ${x.soon ? 'disabled' : ''}><span class="g">${esc(x.group)}</span><b>${esc(x.name)}</b><span class="small muted">${esc(x.best || 'Planned')}</span>${A && A.format === x.id ? '<span class="rec">★ recommended</span>' : ''}</button>`).join('')}</div>`).join('')}
      <div class="box"><h3>${esc(f.name)}</h3><div class="form" id="kForm">
        <label>Material<select id="kMat">${PackFormats.MATERIALS.map(m => `<option value="${m.id}" ${m.id === k.material ? 'selected' : ''}>${esc(m.name)} — ${m.t} mm</option>`).join('')}</select></label>
        ${inp('pack.clearance', 'Clearance around the product (mm)', { num: 1 })}
        <label>&nbsp;<button id="kAuto">Size from product + clearance</button></label>
        ${f.params.map(q => inp('pack.' + q.k, `${q.label} (${q.unit})`, { num: 1 })).join('')}
        ${f.kind === 'box' ? `<label class="chk wide"><input type="checkbox" data-k="pack.insert" ${k.insert ? 'checked' : ''}> Add a die-cut card insert that holds the product (adds its own dieline)</label>` : ''}
        ${inp('pack.print', 'Printing')}${inp('pack.finish', 'Finish')}
      </div><div id="kInfo" class="small" style="margin-top:10px"></div></div>
      ${navButtons()}`;
    bind(body, t => { G.key = ''; if (t.dataset.k === 'pack.insert') return; info(); });
    $('#kMat').onchange = e => { const m = PackFormats.material(e.target.value); k.material = m.id; k.t = m.t; G.key = ''; save(); renderStep(); };
    $('#kAuto').onclick = () => { const c = +k.clearance || 0; Object.assign(k, { L: r1(+P.L + 2 * c), W: r1(+P.W + 2 * c), D: r1(+P.H + 2 * c + (k.insert ? 10 : 0)) }); G.key = ''; save(); renderStep(); };
    body.addEventListener('click', e => {
      const b = e.target.closest('[data-fmt]'); if (!b) return;
      const nf = PackFormats.find(b.dataset.fmt); k.format = nf.id;
      const curKind = PackFormats.material(k.material).kind, want = PackFormats.material(nf.material);
      if ((nf.group === 'Corrugated') !== (curKind === 'corrugated')) { k.material = want.id; k.t = want.t; }
      for (const [kk, v] of Object.entries(nf.defaults || {})) if (k[kk] == null || k[kk] === '') k[kk] = v;
      if (nf.id === 'rsc' && (+k.glue || 0) < 25) k.glue = 35; if (nf.id !== 'rsc' && +k.glue > 25) k.glue = 15;
      G.key = ''; save(); renderStep();
    });
    function info() {
      const fits2 = +k.L >= +P.L && +k.W >= +P.W && +k.D >= +P.H;
      let g = null; try { g = PackFormats.make(k.format, packParams(proj)); } catch (e) { }
      const w = []; if (!fits2) w.push('<span class="bad">✗ The product does not fit: inside size is smaller than the product.</span>');
      if (kg > mat.maxKg) w.push(`<span class="warn">⚠ ${kg.toFixed(2)} kg is heavy for ${esc(mat.name)} (up to ~${mat.maxKg} kg). Choose a stronger board.</span>`);
      $('#kInfo').innerHTML = (g ? `Outside ≈ <b>${r1(g.outer.L)} × ${r1(g.outer.W)} × ${r1(g.outer.D)} mm</b> · flat sheet <b>${r1(g.size.w)} × ${r1(g.size.h)} mm</b> (${r1(g.size.w * g.size.h / 1e4)} dm²)` : '') + (w.length ? '<br>' + w.join('<br>') : '') + (g && g.notes.length ? '<br><span class="muted">' + g.notes.map(esc).join('<br>') + '</span>' : '');
    }
    info(); void fits;
  }

  // ---------- 4. dieline ----------
  const LAY = { art: false, cut: true, fold: true, glue: true, bleed: true, safety: true, dims: true, labels: true };
  let zoom = 0;
  async function stepDieline(body) {
    body.innerHTML = `<h2>Dieline</h2><p class="lead">The die-cutting drawing at 1:1: <span style="color:${PackArt.COLORS.cut}">cut</span>, <span style="color:${PackArt.COLORS.fold}">fold</span>, <span style="color:${PackArt.COLORS.glue}">glue</span>, <span style="color:${PackArt.COLORS.bleed}">3 mm bleed</span> and <span style="color:${PackArt.COLORS.safety}">3 mm safety</span> lines, dimensions in mm.</p>
      <div class="layers">${Object.keys(LAY).map(k => `<label><input type="checkbox" data-lay="${k}" ${LAY[k] ? 'checked' : ''}> ${k === 'art' ? 'artwork' : k}</label>`).join('')}<span class="spacer"></span><button class="small" data-z="-1">−</button><button class="small" data-z="0">Fit</button><button class="small" data-z="1">+</button></div>
      <div class="stage" id="dStage" style="height:62vh"><div class="muted" style="padding:20px">Drawing…</div></div><div id="dInfo" class="small muted" style="margin-top:6px"></div>
      <div id="dIns"></div>${navButtons()}`;
    const g = await geometry();
    const draw = () => {
      const st = $('#dStage'); if (!st) return;
      st.innerHTML = PackArt.sheetSVG(g.geo, { art: proj.art, res, out: g.out, layers: LAY });
      const svg = st.querySelector('svg'), fit = Math.min((st.clientWidth - 20) / (g.geo.size.w + 48), (st.clientHeight - 20) / (g.geo.size.h + 48));
      const s = zoom ? fit * Math.pow(1.4, zoom) : fit; svg.style.width = (g.geo.size.w + 48) * s + 'px'; svg.style.height = (g.geo.size.h + 48) * s + 'px';
      if (g.ins) { $('#dIns').innerHTML = `<div class="box"><h3>Card insert dieline</h3><div class="stage" style="height:280px">${PackArt.sheetSVG(g.ins, { out: g.insOut, layers: Object.assign({}, LAY, { art: false }) })}</div><div class="small muted">${esc(g.ins.notes.join(' '))}</div></div>`; const s2 = $('#dIns svg'); s2.style.height = '260px'; s2.style.width = 'auto'; }
    };
    $('#dInfo').innerHTML = `${esc(g.geo.format.name)} · inside ${g.geo.inner.L} × ${g.geo.inner.W} × ${g.geo.inner.D} mm · outside ≈ ${r1(g.geo.outer.L)} × ${r1(g.geo.outer.W)} × ${r1(g.geo.outer.D)} mm · flat ${r1(g.geo.size.w)} × ${r1(g.geo.size.h)} mm · caliper ${g.geo.params.t} mm${g.out.exact ? '' : ' · (outline approximate: Manifold did not load)'}${g.geo.notes.length ? '<br>' + g.geo.notes.map(esc).join('<br>') : ''}`;
    draw();
    body.addEventListener('change', e => { const l = e.target.dataset.lay; if (l) { LAY[l] = e.target.checked; draw(); } });
    body.addEventListener('click', e => { const z = e.target.closest('[data-z]'); if (z) { zoom = +z.dataset.z === 0 ? 0 : zoom + +z.dataset.z; draw(); } });
  }

  // ---------- 5. artwork ----------
  const sel = { panel: 'front', el: null };
  async function ensureArt(force) {
    const g = await geometry();
    if (!proj.copy) proj.copy = PackContent.copyFallback(proj.product);
    if (!proj.art || force) proj.art = PackContent.layout(g.geo, proj.copy, proj.product, brandForLayout(), proj.product.photos || []);
    // panels that a new format added get an empty face
    for (const q of g.geo.panels) if (!proj.art.panels[q.name]) proj.art.panels[q.name] = { bg: '#ffffff', els: [] };
    return g;
  }
  const brandForLayout = () => { const b = brand(); return Object.assign({ name: proj.product.brandName, primary: proj.product.color1, accent: proj.product.color2 }, b ? { name: b.name, primary: b.primary, accent: b.accent, font: b.font, company: b.company, address: b.address, logo: b.logo } : {}, (b && b.logo) || proj.product.logo ? { logo: 'yes' } : {}); };
  async function stepArt(body) {
    const g = await ensureArt(); save();
    const C = proj.copy;
    body.innerHTML = `<h2>Artwork</h2><p class="lead">Design each face of the box. Drag elements to move them, drag the corner square to resize. The dashed line is the 3 mm safety margin — keep text inside it.</p>
      <div class="row" style="margin-bottom:8px"><button id="wAI" class="primary" ${PackLLM.ready() ? '' : 'disabled title="Connect an AI in CircuitPilot first"'}>✨ Write the text and lay out with AI</button><button id="wRelayout" title="Lay out every face again from the packaging text below (replaces your changes)">↻ Lay out again from the text</button><span class="small muted">${C.source === 'ai' ? '<span class="tagai">AI suggestion</span> text — check every claim' : 'Text from the product information'}</span></div>
      <details class="box" id="wCopy"><summary><b>Packaging text</b> <span class="small muted">(headline, features, specs, warnings… used by “Lay out again”)</span></summary><div class="form" style="margin-top:10px">
        ${['headline', 'tagline', 'made_in', 'support', 'qr_url', 'side_left', 'side_right', 'top'].map(k => `<label>${k.replace('_', ' ')}<input data-c="${k}" value="${esc(C[k] || '')}"></label>`).join('')}
        <label class="wide">Description<textarea data-c="description" rows="2">${esc(C.description || '')}</textarea></label>
        ${['front_bullets', 'features', 'contents', 'warnings'].map(k => `<label>${k.replace('_', ' ')} (one per line)<textarea data-c="${k}" rows="4">${esc((C[k] || []).join('\n'))}</textarea></label>`).join('')}
        <label>Specs (Name: Value per line)<textarea data-c="specs" rows="4">${esc((C.specs || []).map(r => r.join(': ')).join('\n'))}</textarea></label>
        <label>Icons (ids, one per line)<textarea data-c="icons" rows="4">${esc((C.icons || []).join('\n'))}</textarea></label>
      </div></details>
      <div class="ed"><div class="ed-main"><div class="ptabs" id="wTabs"></div><div class="stage ed-stage" id="wStage"></div></div><div class="ed-side" id="wSide"></div></div>
      ${navButtons()}`;
    $('#wAI').onclick = e => busy(e.target, 'Writing…', async () => {
      proj.copy = await PackContent.copy(proj.product, files, aiImages(), { formatName: g.geo.format.name, outer: `${r1(g.geo.outer.L)}×${r1(g.geo.outer.W)}×${r1(g.geo.outer.D)} mm` });
      await ensureArt(true); save(); await snap('AI artwork'); stepArt(body);
    });
    $('#wRelayout').onclick = async () => { if (!confirm('Lay out every face again from the packaging text? Your manual changes to the artwork are replaced (a version is saved first).')) return; await snap('Before re-layout'); await ensureArt(true); save(); stepArt(body); };
    $('#wCopy').addEventListener('input', e => {
      const k = e.target.dataset.c; if (!k) return; const v = e.target.value;
      proj.copy[k] = ['front_bullets', 'features', 'contents', 'warnings', 'icons'].includes(k) ? PackContent.list(v) : k === 'specs' ? v.split('\n').map(l => l.split(/:\s*/)).filter(r => r[0] && r.length > 1).map(r => [r[0], r.slice(1).join(': ')]) : v;
      save();
    });
    if (!g.geo.panels.length) { $('#wStage').innerHTML = '<div class="muted">This format has no printable panels.</div>'; return; }
    if (!g.geo.panels.some(q => q.name === sel.panel)) sel.panel = g.geo.panels[0].name;
    editor(g);
  }
  function editor(g) {
    const tabs = $('#wTabs'), stage = $('#wStage'), side = $('#wSide');
    const Q = () => g.geo.panels.find(q => q.name === sel.panel), PA = () => proj.art.panels[sel.panel] || (proj.art.panels[sel.panel] = { bg: '#fff', els: [] });
    const elOf = id => PA().els.find(e => e.id === id);
    const drawTabs = () => tabs.innerHTML = g.geo.panels.map(q => `<button class="small ${q.name === sel.panel ? 'on' : ''}" data-pn="${q.name}">${q.name} <span class="muted">${r1(q.aw)}×${r1(q.ah)}</span></button>`).join('');
    function drawSvg() {
      const q = Q(), pa = PA(), m = 6;
      let s = `<svg id="wSvg" xmlns="http://www.w3.org/2000/svg" viewBox="${-m} ${-m} ${q.aw + 2 * m} ${q.ah + 2 * m}">${PackArt.panelSVG(pa, q.aw, q.ah, res)}`;
      s += `<rect x="${PackArt.SAFE}" y="${PackArt.SAFE}" width="${q.aw - 2 * PackArt.SAFE}" height="${q.ah - 2 * PackArt.SAFE}" fill="none" stroke="${PackArt.COLORS.safety}" stroke-width="0.25" stroke-dasharray="1 1" pointer-events="none"/>`;
      s += `<rect x="0" y="0" width="${q.aw}" height="${q.ah}" fill="none" stroke="#888" stroke-width="0.3" pointer-events="none"/>`;
      const e = elOf(sel.el);
      if (e) { const hs = Math.max(1.6, Math.min(q.aw, q.ah) / 40); s += `<rect x="${e.x}" y="${e.y}" width="${e.w}" height="${e.h}" fill="none" stroke="#2563eb" stroke-width="${hs / 5}" stroke-dasharray="${hs / 2} ${hs / 3}" pointer-events="none"/><rect data-h="r" x="${e.x + e.w - hs / 2}" y="${e.y + e.h - hs / 2}" width="${hs}" height="${hs}" fill="#2563eb" style="cursor:nwse-resize"/>`; }
      stage.innerHTML = s + '</svg>';
      const svg = stage.firstChild, sc = Math.min((stage.clientWidth - 40) / (q.aw + 2 * m), (Math.max(380, stage.clientHeight) - 40) / (q.ah + 2 * m));
      svg.style.width = (q.aw + 2 * m) * sc + 'px'; svg.style.height = (q.ah + 2 * m) * sc + 'px';
    }
    const fld = (k, label, v, type = 'number', o = '') => `<label>${label}<input data-ek="${k}" type="${type}" ${type === 'number' ? 'step="0.5"' : ''} value="${esc(v == null ? '' : v)}" ${o}></label>`;
    const imgOpts = cur => [['brand:logo', 'Logo'], ...files.filter(f => f.kind === 'photo').map(f => [f.id, f.name])].map(([id, n]) => `<option value="${esc(id)}" ${cur === id ? 'selected' : ''}>${esc(n)}</option>`).join('');
    function drawSide() {
      const pa = PA(), e = elOf(sel.el), q = Q();
      let h = `<h4>Face: ${esc(sel.panel)} (${r1(q.aw)} × ${r1(q.ah)} mm)</h4><div class="form"><label>Background<input type="color" data-pk="bg" value="${esc(pa.bg || '#ffffff')}"></label><label>Background image<select data-pk="bgImage"><option value="">none</option>${imgOpts(pa.bgImage)}</select></label></div>
        <h4>Add</h4><div class="row">${[['text', 'T Text'], ['image', '🖼 Image'], ['logo', '◆ Logo'], ['icon', '★ Icon'], ['qr', '▦ QR'], ['barcode', '║ Barcode'], ['rect', '■ Shape']].map(([t, l]) => `<button class="small" data-add="${t}">${l}</button>`).join('')}</div>
        <h4>Elements</h4><div class="ellist">${pa.els.map(x => `<button class="${x.id === sel.el ? 'on' : ''}" data-sel="${x.id}">${{ text: 'T', image: '🖼', icon: '★', qr: '▦', barcode: '║', rect: '■' }[x.type] || '?'} ${esc(x.type === 'text' ? String(x.text).slice(0, 34) : x.type === 'icon' ? (PackArt.ICONS[x.icon] || {}).name || x.icon : x.type === 'image' ? x.label || 'image' : x.type)}</button>`).join('') || '<span class="small muted">Empty face</span>'}</div>`;
      if (e) {
        h += `<h4>Selected ${esc(e.type)}</h4><div class="form">${fld('x', 'X (mm)', r1(e.x))}${fld('y', 'Y (mm)', r1(e.y))}${fld('w', 'Width', r1(e.w))}${fld('h', 'Height', r1(e.h))}`;
        if (e.type === 'text') h += `<label class="wide">Text<textarea data-ek="text" rows="4">${esc(e.text)}</textarea></label>${fld('size', 'Size (pt)', e.size)}<label>Colour<input type="color" data-ek="color" value="${esc(e.color || '#111111')}"></label>
          <label>Font<select data-ek="font">${Object.keys(PackArt.FONTS).map(f => `<option ${e.font === f ? 'selected' : ''}>${f}</option>`).join('')}</select></label><label>Weight<select data-ek="weight">${[400, 700, 900].map(w => `<option ${+e.weight === w ? 'selected' : ''}>${w}</option>`).join('')}</select></label>
          <label>Align<select data-ek="align">${['left', 'center', 'right'].map(a => `<option ${e.align === a ? 'selected' : ''}>${a}</option>`).join('')}</select></label><label class="chk"><input type="checkbox" data-ek="italic" ${e.italic ? 'checked' : ''}> italic</label>`;
        if (e.type === 'image') h += `<label class="wide">Image<select data-ek="src">${imgOpts(e.src)}</select></label><label>Fit<select data-ek="fit">${['contain', 'cover'].map(a => `<option ${e.fit === a ? 'selected' : ''}>${a}</option>`).join('')}</select></label>`;
        if (e.type === 'icon') h += `<label>Colour<input type="color" data-ek="color" value="${esc(e.color || '#111111')}"></label><div class="wide icongrid">${Object.entries(PackArt.ICONS).map(([id, I]) => `<button class="${e.icon === id ? 'primary' : ''}" data-icon="${id}" title="${esc(I.name)}"><svg viewBox="0 0 24 24">${I.svg('currentColor')}</svg></button>`).join('')}</div>`;
        if (e.type === 'qr') h += `<label class="wide">QR content (URL / text)<input data-ek="data" type="text" value="${esc(e.data || '')}"></label>`;
        if (e.type === 'barcode') { const ok = PackArt.eanFix(e.digits); h += `<label class="wide">EAN-13 / UPC digits<input data-ek="digits" type="text" value="${esc(e.digits || '')}"><span class="small ${ok ? 'good' : 'warn'}">${ok ? '✓ valid: ' + ok : 'Enter 12 digits (check digit added) or 13 valid digits — until then a placeholder is drawn. Get numbers from GS1.'}</span></label>`; }
        if (e.type === 'rect') h += `<label>Fill<input type="color" data-ek="fill" value="${esc(e.fill || '#cccccc')}"></label>${fld('radius', 'Corner radius', e.radius || 0)}`;
        h += `</div><div class="row" style="margin-top:8px"><button class="small" data-act="dup">Duplicate</button><button class="small" data-act="up">Bring forward</button><button class="small" data-act="down">Send back</button><button class="small danger" data-act="del">Delete</button></div>`;
      }
      side.innerHTML = h;
    }
    const redraw = () => { drawSvg(); };
    const all = () => { drawTabs(); drawSvg(); drawSide(); };
    tabs.onclick = e => { const b = e.target.closest('[data-pn]'); if (b) { sel.panel = b.dataset.pn; sel.el = null; all(); } };
    side.oninput = side.onchange = e => {
      const t = e.target, el = elOf(sel.el);
      if (t.dataset.pk) { PA()[t.dataset.pk] = t.value; save(); redraw(); return; }
      if (!t.dataset.ek || !el) return;
      let v = t.type === 'checkbox' ? t.checked : t.value; if (t.type === 'number') v = +v;
      el[t.dataset.ek] = v; save(); redraw();
      if (e.type === 'change' && ['digits', 'src'].includes(t.dataset.ek)) drawSide();
    };
    side.onclick = e => {
      const pa = PA(), q = Q(), b = e.target.closest('[data-add],[data-sel],[data-act],[data-icon]'); if (!b) return;
      if (b.dataset.sel) { sel.el = b.dataset.sel; drawSvg(); drawSide(); return; }
      if (b.dataset.icon) { const el = elOf(sel.el); if (el) { el.icon = b.dataset.icon; save(); redraw(); drawSide(); } return; }
      if (b.dataset.add) {
        const t = b.dataset.add, w = Math.min(q.aw * 0.5, 40), base = { id: uid(), x: q.aw / 2 - w / 2, y: q.ah / 2 - 8 };
        const ph = files.find(f => f.kind === 'photo');
        const n = t === 'text' ? Object.assign(base, { type: 'text', text: 'Text', size: 12, w, h: 10, color: '#111111', font: 'sans', weight: 400, align: 'left' })
          : t === 'image' ? Object.assign(base, { type: 'image', src: ph ? ph.id : 'brand:logo', w, h: w * 0.75, fit: 'contain', label: 'image' })
          : t === 'logo' ? Object.assign(base, { type: 'image', src: 'brand:logo', w: Math.min(30, w), h: 10, fit: 'contain', label: 'logo' })
          : t === 'icon' ? Object.assign(base, { type: 'icon', icon: 'recycle', w: 10, h: 10, color: '#111111' })
          : t === 'qr' ? Object.assign(base, { type: 'qr', data: proj.product.website || 'https://example.com', w: 16, h: 16, color: '#000000' })
          : t === 'barcode' ? Object.assign(base, { type: 'barcode', digits: proj.product.ean || '', w: 37.3, h: 25.9, color: '#000000' })
          : Object.assign(base, { type: 'rect', fill: proj.product.color2 || '#f59e0b', w, h: 8, radius: 1 });
        n.x = Math.max(0, Math.min(n.x, q.aw - n.w)); n.y = Math.max(0, Math.min(n.y, q.ah - n.h));
        pa.els.push(n); sel.el = n.id; save(); all(); return;
      }
      const i = pa.els.findIndex(x => x.id === sel.el); if (i < 0) return;
      const a = b.dataset.act;
      if (a === 'del') { pa.els.splice(i, 1); sel.el = null; }
      if (a === 'dup') { const c = Object.assign({}, pa.els[i], { id: uid(), x: pa.els[i].x + 3, y: pa.els[i].y + 3 }); pa.els.push(c); sel.el = c.id; }
      if (a === 'up' && i < pa.els.length - 1) [pa.els[i], pa.els[i + 1]] = [pa.els[i + 1], pa.els[i]];
      if (a === 'down' && i > 0) [pa.els[i], pa.els[i - 1]] = [pa.els[i - 1], pa.els[i]];
      save(); all();
    };
    // drag / resize in mm
    let drag = null;
    const mm = (svg, ev) => { const p = svg.createSVGPoint(); p.x = ev.clientX; p.y = ev.clientY; const r = p.matrixTransform(svg.getScreenCTM().inverse()); return [r.x, r.y]; };
    stage.onpointerdown = ev => {
      const svg = $('#wSvg'); if (!svg) return;
      const h = ev.target.closest('[data-h]'), g2 = ev.target.closest('[data-el]');
      const [x, y] = mm(svg, ev);
      if (h && elOf(sel.el)) { const e = elOf(sel.el); drag = { mode: 'r', e, x, y, w0: e.w, h0: e.h }; }
      else if (g2) { sel.el = g2.dataset.el; const e = elOf(sel.el); drag = { mode: 'm', e, x, y, x0: e.x, y0: e.y }; drawSide(); }
      else { sel.el = null; drawSvg(); drawSide(); return; }
      stage.setPointerCapture(ev.pointerId); drawSvg(); ev.preventDefault();
    };
    stage.onpointermove = ev => {
      if (!drag) return; const svg = $('#wSvg'); const [x, y] = mm(svg, ev), sn = v => Math.round(v * 2) / 2;
      if (drag.mode === 'm') { drag.e.x = sn(drag.x0 + x - drag.x); drag.e.y = sn(drag.y0 + y - drag.y); }
      else { drag.e.w = Math.max(2, sn(drag.w0 + x - drag.x)); drag.e.h = Math.max(2, sn(drag.h0 + y - drag.y)); if (drag.e.type === 'qr') drag.e.h = drag.e.w; }
      drawSvg(); drag.moved = true;
    };
    stage.onpointerup = () => { if (drag && drag.moved) { save(); drawSide(); } drag = null; };
    document.onkeydown = ev => {
      if (step !== 'art' || !sel.el || /input|textarea|select/i.test(document.activeElement.tagName)) return;
      const pa = PA(), e = elOf(sel.el); if (!e) return;
      if (ev.key === 'Delete' || ev.key === 'Backspace') { pa.els = pa.els.filter(x => x !== e); proj.art.panels[sel.panel] = pa; sel.el = null; save(); all(); ev.preventDefault(); return; }
      const d = ev.shiftKey ? 5 : 0.5, mv = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] }[ev.key];
      if (mv) { e.x += mv[0]; e.y += mv[1]; save(); drawSvg(); ev.preventDefault(); }
    };
    all();
    window.onresize = () => { if (step === 'art') drawSvg(); };
  }

  // ---------- 6. manual ----------
  function stepManual(body) {
    const M = proj.manual;
    body.innerHTML = `<h2>User manual</h2><p class="lead">Generated from the same product information. Edit every section; bullet lines start with “- ”, steps with “1. ”, tables are lines like “| A | B |”. Text in [brackets] is for you to fill in.</p>
      <div class="row"><button id="mAI" class="primary" ${PackLLM.ready() ? '' : 'disabled title="Connect an AI in CircuitPilot first"'}>✨ Write the manual with AI</button><button id="mTpl">${M ? 'Reset to template' : 'Start from a template'}</button>
        <label class="small">Page size <select data-k="manualFormat"><option value="a5" ${proj.manualFormat === 'a5' ? 'selected' : ''}>A5</option><option value="a4" ${proj.manualFormat === 'a4' ? 'selected' : ''}>A4</option></select></label>
        ${M ? '<button id="mPdf">⤓ PDF</button><button id="mView">Preview PDF</button>' : ''}${M && M.source === 'ai' ? '<span class="tagai">AI suggestion — check every statement</span>' : ''}</div>
      <div id="mSecs" style="margin-top:12px;max-width:980px">${M ? M.sections.map((s, i) => `<div class="manual-sec"><input data-ms="${i}" data-f="title" value="${esc(s.title)}"><textarea data-ms="${i}" data-f="body" rows="${Math.min(14, Math.max(4, String(s.body).split('\n').length + 1))}">${esc(s.body)}</textarea></div>`).join('') : ''}</div>
      <div id="mFrame"></div>${navButtons()}`;
    bind(body);
    $('#mAI').onclick = e => busy(e.target, 'Writing the manual…', async () => { proj.manual = await PackContent.manual(proj.product, brandForManual(), files, aiImages()); save(); await snap('AI manual'); renderStep(); });
    $('#mTpl').onclick = () => { if (M && !confirm('Replace the manual with the template?')) return; proj.manual = PackContent.manualFallback(proj.product, brandForManual()); save(); renderStep(); };
    $('#mSecs').oninput = e => { const i = e.target.dataset.ms; if (i == null) return; proj.manual.sections[+i][e.target.dataset.f] = e.target.value; save(); };
    if ($('#mPdf')) $('#mPdf').onclick = e => busy(e.target, 'Making PDF…', async () => PackExport.download(fileBase() + '-user-manual.pdf', await PackExport.manualPDF(proj.manual, proj, brandForManual(), res)));
    if ($('#mView')) $('#mView').onclick = e => busy(e.target, 'Making PDF…', async () => { const b = await PackExport.manualPDF(proj.manual, proj, brandForManual(), res); $('#mFrame').innerHTML = `<iframe src="${URL.createObjectURL(b)}" style="width:100%;max-width:980px;height:75vh;border:1px solid var(--line);border-radius:8px;margin-top:12px"></iframe>`; });
  }
  const brandForManual = () => { const b = brand() || {}; return Object.assign({ name: proj.product.brandName, primary: proj.product.color1, website: proj.product.website }, b); };
  const fileBase = () => (proj.name || 'packaging').replace(/[^\w.-]+/g, '_');

  // ---------- 7. preview ----------
  let showLines = true;
  async function stepPreview(body) {
    const g = await ensureArt(); save();
    body.innerHTML = `<h2>Preview</h2><p class="lead">How the printed box will look — flat and folded. Changes to the artwork or the size update both. Drag the 3D box to turn it.</p>
      <div class="row" style="margin-bottom:8px"><label class="small"><input type="checkbox" id="vLines" ${showLines ? 'checked' : ''}> show cut / fold lines</label><span class="spacer"></span><button class="small" id="v3dPng">⤓ 3D image (PNG)</button><button class="small" data-go="art">✎ Edit artwork</button></div>
      <div class="pv"><div class="stage" id="vFlat"></div><div class="stage" id="pk3d"><div class="muted" style="padding:20px">Loading 3D…</div></div></div>
      <p class="small muted">Screen colours are approximate: ask the printer for a colour proof (CMYK / Pantone).</p>${navButtons()}`;
    const flat = () => { const st = $('#vFlat'); st.innerHTML = PackArt.sheetSVG(g.geo, { art: proj.art, res, out: g.out, layers: { art: true, cut: showLines, fold: showLines, glue: false, bleed: false, dims: false, labels: false }, margin: 6 }); const s = st.firstChild; s.style.width = '100%'; s.style.height = '100%'; };
    flat();
    $('#vLines').onchange = e => { showLines = e.target.checked; flat(); };
    $('#v3dPng').onclick = () => { const u = Pack3D.snapshot(); if (u) fetch(u).then(r => r.blob()).then(b => PackExport.download(fileBase() + '-3d.png', b)); };
    try { $('#pk3d').innerHTML = ''; await Pack3D.mount($('#pk3d')); await Pack3D.show(g.geo, proj.art, res); }
    catch (e) { $('#pk3d').innerHTML = `<div class="bad" style="padding:20px">3D preview unavailable: ${esc(e.message)}</div>`; }
  }

  // ---------- 8. markets + validation ----------
  async function checks() {
    const g = await ensureArt(), out = [], P = proj.product, k = proj.pack, S = PackArt.SAFE;
    const add = (lvl, msg, panel, el) => out.push({ lvl, msg, panel, el });
    if (+k.L < +P.L || +k.W < +P.W || +k.D < +P.H) add('error', `Inside size ${k.L}×${k.W}×${k.D} mm is smaller than the product ${P.L}×${P.W}×${P.H} mm.`);
    else if (+k.L - +P.L < 1 || +k.W - +P.W < 1) add('warn', 'Less than 0.5 mm clearance per side: the product may not go in. 1–3 mm is usual.');
    const mat = PackFormats.material(k.material), kg = (+P.weight || 0) / 1000;
    if (kg > mat.maxKg) add('error', `${kg.toFixed(2)} kg is too heavy for ${mat.name} (~${mat.maxKg} kg max).`);
    if (g.geo.format.group === 'Folding carton' && Math.max(g.geo.size.w, g.geo.size.h) > 1000) add('warn', `Flat sheet ${r1(g.geo.size.w)} × ${r1(g.geo.size.h)} mm is larger than most offset sheets (B1 ≈ 1000 × 700 mm).`);
    const anyText = [], marks = new Set();
    for (const q of g.geo.panels) {
      const pa = proj.art.panels[q.name] || { els: [] };
      for (const e of pa.els) {
        const nm = e.type === 'text' ? `“${String(e.text).slice(0, 30)}”` : e.type;
        if (e.type === 'icon') marks.add(e.icon); if (e.type === 'barcode') marks.add('barcode');
        if (e.type === 'text') anyText.push(e.text);
        const inPanel = e.x >= -0.01 && e.y >= -0.01 && e.x + e.w <= q.aw + 0.01 && e.y + e.h <= q.ah + 0.01;
        const inSafe = e.x >= S - 0.01 && e.y >= S - 0.01 && e.x + e.w <= q.aw - S + 0.01 && e.y + e.h <= q.ah - S + 0.01;
        if (e.type !== 'rect' && !inPanel) add('error', `${nm} on the ${q.name} crosses a fold or cut edge.`, q.name, e.id);
        else if (e.type !== 'rect' && !inSafe) add('warn', `${nm} on the ${q.name} is inside the 3 mm safety margin (may be cut or folded).`, q.name, e.id);
        if (e.type === 'text') { if (e.size < 6) add('warn', `${nm} on the ${q.name} is ${r1(e.size)} pt — below 6 pt is hard to read (and below many legal minimums).`, q.name, e.id); if (PackArt.textLayout(e).overflow) add('warn', `${nm} on the ${q.name} does not fit its box: some lines are hidden.`, q.name, e.id); }
        if (e.type === 'image') { const f = files.find(x => x.id === e.src), px = f && f.px; if (px) { const dpi = Math.min(px.w / (e.w / 25.4), px.h / (e.h / 25.4)); if (dpi < 150) add('error', `Image ${f.name} on the ${q.name} is only ${Math.round(dpi)} dpi at print size (300 dpi needed).`, q.name, e.id); else if (dpi < 300) add('warn', `Image ${f.name} on the ${q.name} is ${Math.round(dpi)} dpi at print size (300 dpi recommended).`, q.name, e.id); } }
        if (e.type === 'barcode') {
          if (!PackArt.eanFix(e.digits)) add('error', `The barcode on the ${q.name} has no valid EAN-13/UPC number yet.`, q.name, e.id);
          if (e.w < 37.29 * 0.8 - 0.01) add('error', `Barcode on the ${q.name} is ${r1(e.w)} mm wide — EAN-13 needs at least 29.8 mm (80 % magnification) including quiet zones.`, q.name, e.id);
          const qz = e.w / 113 * 7, ov = pa.els.some(o => o !== e && o.type !== 'rect' && o.x < e.x + e.w + qz && o.x + o.w > e.x - qz && o.y < e.y + e.h && o.y + o.h > e.y);
          if (ov) add('warn', `Something overlaps the barcode quiet zone on the ${q.name}.`, q.name, e.id);
        }
        if (e.type === 'qr' && Math.min(e.w, e.h) < 15) add('warn', `QR code on the ${q.name} is ${r1(Math.min(e.w, e.h))} mm — 15 mm or more scans reliably.`, q.name, e.id);
      }
    }
    if (!marks.has('barcode') && P.channel !== 'B2B / industrial') add('warn', 'No barcode on the pack: retailers need an EAN-13 / UPC.');
    if (!anyText.some(t => /made in|origin/i.test(t))) add('warn', 'No country of origin (“Made in …”) found on the pack.');
    for (const c of P.markets || []) for (const it of PackMarkets.items(c, P)) if (it.mark && it.mark !== 'barcode' && !marks.has(it.mark) && !(proj.checks || {})[c + ':' + it.item]) add('warn', `${c}: “${it.item}” — the ${(PackArt.ICONS[it.mark] || {}).name || it.mark} symbol is not on the pack (only if it applies — verify).`);
    if (!proj.manual) add('warn', 'No user manual yet.');
    else {
      for (const s of proj.manual.sections) if (!String(s.body || '').trim()) add('warn', `Manual section “${s.title}” is empty.`);
      const todo = proj.manual.sections.reduce((n, s) => n + (String(s.body).match(/\[[^\]]{2,60}\]/g) || []).length, 0);
      if (todo) add('warn', `The manual still has ${todo} [placeholder] text(s) to fill in.`);
    }
    if (!out.length) add('ok', 'No problems found.');
    return out;
  }
  async function stepValidate(body) {
    const P = proj.product, codes = P.markets || [];
    body.innerHTML = `<h2>Market requirements and validation</h2><p class="lead">A checklist for each target market, then automatic checks of the dieline, artwork and manual.</p>
      <div class="box" style="border-color:var(--warn)"><b>Important:</b> this is not legal advice. The requirements list is a starting checklist and the AI suggestions are only suggestions — <b>verify everything with a compliance professional or the regulator</b> before production. Use official artwork for certification marks.</div>
      ${codes.length ? codes.map(c => { const M = PackMarkets.M[c]; return `<div class="box"><h3>${esc(M.name)} <span class="small muted">· language: ${esc(M.lang)}</span></h3><table class="t"><tr><th style="width:26px">✓</th><th>Item</th><th>Details</th><th></th></tr>${PackMarkets.items(c, P).map(it => `<tr><td><input type="checkbox" data-ck="${esc(c + ':' + it.item)}" ${(proj.checks || {})[c + ':' + it.item] ? 'checked' : ''}></td><td><b>${esc(it.item)}</b></td><td>${esc(it.detail)}</td><td><span class="tagreq">Requirement — verify with a professional / regulator</span></td></tr>`).join('')}</table></div>`; }).join('') : '<div class="box">No target market selected — choose them in the Product step.</div>'}
      <div class="box"><h3>AI suggestions <span class="tagai">AI suggestion — not verified</span></h3><div class="row"><button id="vAI" ${PackLLM.ready() && codes.length ? '' : 'disabled'}>✨ Ask the AI what else to check</button></div>
        ${(proj.marketAI || []).length ? `<table class="t" style="margin-top:8px"><tr><th>Market</th><th>Item</th><th>Why</th></tr>${proj.marketAI.map(s => `<tr><td>${esc(s.market)}</td><td>${esc(s.item)} <span class="tagai">AI</span></td><td>${esc(s.why)}</td></tr>`).join('')}</table>` : ''}</div>
      <div class="box"><h3>Automatic checks</h3><ul class="checks" id="vChecks"><li class="muted">Checking…</li></ul></div>${navButtons()}`;
    body.addEventListener('change', e => { const k = e.target.dataset.ck; if (k) { proj.checks = proj.checks || {}; proj.checks[k] = e.target.checked; save(); run(); } });
    $('#vAI').onclick = e => busy(e.target, 'Asking…', async () => { proj.marketAI = await PackContent.marketSuggestions(P, codes); save(); renderStep(); });
    async function run() {
      const cs = await checks(), L = $('#vChecks'); if (!L) return;
      L.innerHTML = cs.map((c, i) => `<li><span class="lvl ${c.lvl === 'error' ? 'bad' : c.lvl === 'warn' ? 'warn' : 'good'}">${c.lvl === 'error' ? '✗ Error' : c.lvl === 'warn' ? '⚠ Check' : '✓'}</span>${esc(c.msg)} ${c.panel ? `<button class="small" data-fix="${i}">Show</button>` : ''}</li>`).join('');
      L.onclick = e => { const b = e.target.closest('[data-fix]'); if (!b) return; const c = cs[+b.dataset.fix]; sel.panel = c.panel; sel.el = c.el; go('art'); };
      proj.validated = { at: Date.now(), errors: cs.filter(c => c.lvl === 'error').length, warnings: cs.filter(c => c.lvl === 'warn').length }; save();
    }
    run();
  }

  // ---------- 9. export ----------
  async function buildFiles(only) {
    const g = await ensureArt(), b = fileBase(), F = {};
    const want = k => !only || only === k;
    if (want('dieline-svg')) F[`${b}-dieline.svg`] = PackArt.sheetSVG(g.geo, { out: g.out, layers: { art: false, safety: false }, white: true });
    if (want('dieline-dxf')) F[`${b}-dieline.dxf`] = PackExport.dxf(g.geo, g.out);
    if (want('dieline-pdf')) F[`${b}-dieline.pdf`] = await PackExport.dielinePDF(g.geo, g.out, proj);
    let dpi = 300;
    if (want('art-pdf')) { const a = await PackExport.artworkPDF(g.geo, g.out, proj.art, res, proj); F[`${b}-artwork-print.pdf`] = a.blob; dpi = a.dpi; }
    if (want('art-svg')) F[`${b}-artwork.svg`] = PackArt.sheetSVG(g.geo, { art: proj.art, res, out: g.out, layers: { safety: true } });
    if (want('manual')) F[`${b}-user-manual.pdf`] = await PackExport.manualPDF(proj.manual || PackContent.manualFallback(proj.product, brandForManual()), proj, brandForManual(), res);
    if (want('spec')) { F[`${b}-specification.pdf`] = await PackExport.specPDF(proj, g.geo); F[`${b}-specification.json`] = JSON.stringify(PackExport.spec(proj, g.geo), null, 2); }
    if (want('instructions')) F[`${b}-printing-instructions.txt`] = PackExport.instructions(proj, g.geo, dpi);
    if (g.ins && (want('insert'))) { F[`${b}-insert-dieline.svg`] = PackArt.sheetSVG(g.ins, { out: g.insOut, layers: { art: false }, white: true }); F[`${b}-insert-dieline.dxf`] = PackExport.dxf(g.ins, g.insOut); F[`${b}-insert-dieline.pdf`] = await PackExport.dielinePDF(g.ins, g.insOut, proj); }
    if (!only) {
      const flat = PackArt.sheetSVG(g.geo, { art: proj.art, res, out: g.out, layers: { art: true, cut: true, fold: true, glue: false, bleed: false, dims: false, labels: false }, margin: 6, white: true });
      const cv = await PackArt.raster(flat, 1600, Math.round(1600 * (g.geo.size.h + 12) / (g.geo.size.w + 12)));
      F[`${b}-preview-flat.png`] = await new Promise(r => cv.toBlob(r, 'image/png'));
      const s3 = Pack3D.snapshot(); if (s3) F[`${b}-preview-3d.png`] = await (await fetch(s3)).blob();
      F[`${b}-project.json`] = JSON.stringify({ kind: 'circuitpilot-packaging', version: 1, project: proj }, null, 1);
    }
    return F;
  }
  function stepExport(body) {
    const items = [['zip', '📦 Factory package (ZIP)', 'Everything below in one ZIP, plus previews and the project file'], ['dieline-pdf', 'Dieline PDF', '1:1 vector, cut / fold / glue / bleed, dimensions'], ['dieline-svg', 'Dieline SVG', 'Layers: cut, fold, glue, bleed, dims, labels'], ['dieline-dxf', 'Dieline DXF', 'Layers CUT, FOLD, GLUE, BLEED, DIMENSIONS (mm)'],
      ['art-pdf', 'Print artwork PDF', '300 dpi, 3 mm bleed, crop marks + dieline page'], ['art-svg', 'Artwork SVG', 'Editable vector artwork with dieline layers'], ['manual', 'User manual PDF', proj.manual ? 'Cover, contents, page numbers' : 'Template (write it in the Manual step)'], ['spec', 'Specification PDF + JSON', 'Dimensions, material, print, finish, insert'],
      ['instructions', 'Printing instructions (TXT)', 'What each file is and what to check'], ...(proj.pack.insert ? [['insert', 'Insert dieline (SVG/DXF/PDF)', 'The card insert']] : [])];
    const v = proj.validated;
    body.innerHTML = `<h2>Export factory package</h2><p class="lead">Files for the packaging designer, printer or manufacturer. All drawings are in millimetres at 1:1.</p>
      ${v ? `<div class="box ${v.errors ? 'bad' : ''}">${v.errors ? `✗ The last validation found ${v.errors} error(s) and ${v.warnings} item(s) to check.` : `✓ Last validation: no errors, ${v.warnings} item(s) to check.`} <button class="small" data-go="validate">Validate again</button></div>` : '<div class="box">⚠ Not validated yet. <button class="small" data-go="validate">Validate</button></div>'}
      <div class="exports">${items.map(([id, t, d]) => `<button data-ex="${id}" class="${id === 'zip' ? 'primary' : ''}"><b style="${id === 'zip' ? 'color:#fff' : ''}">${t}</b><span class="small" style="opacity:.8">${d}</span></button>`).join('')}</div>
      <p class="small muted">Colours are RGB/hex: the printer converts them to CMYK or Pantone — approve a proof. Certification marks are placeholders: use official artwork. Verify regulatory content with a professional.</p>${navButtons()}`;
    body.addEventListener('click', e => {
      const b = e.target.closest('[data-ex]'); if (!b) return;
      busy(b, 'Preparing…', async () => {
        const id = b.dataset.ex;
        if (id === 'zip') { const F = await buildFiles(); PackExport.download(fileBase() + '-factory-package.zip', await PackExport.zip(F)); proj.exported = Date.now(); save(); await snap('Exported factory package'); toast(`ZIP with ${Object.keys(F).length} files downloaded`); return; }
        const F = await buildFiles(id); for (const [n, d] of Object.entries(F)) PackExport.download(n, d, /\.svg$/.test(n) ? 'image/svg+xml' : /\.json$/.test(n) ? 'application/json' : 'text/plain');
      });
    });
  }

  // ---------- start ----------
  window.addEventListener('beforeunload', () => { if (proj) { clearTimeout(saveT); PackStore.put('projects', Object.assign(proj, { updated: Date.now() })); } });
  window.addEventListener('storage', e => { if (/^cp\./.test(e.key || '')) header(); });
  (async () => {
    try { await PackStore.db(); } catch (e) { main.innerHTML = `<div class="pk-home"><h2>Storage unavailable</h2><p>${esc(e.message)}</p></div>`; return; }
    PackArt.manifold();   // start loading the outline kernel
    PackExport.load('https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js').catch(() => { });
    const id = location.hash.slice(1);
    if (id && await PackStore.get('projects', id)) open(id); else home();
  })();
  return { open, home, get project() { return proj; }, checks, buildFiles, geometry };
})();
