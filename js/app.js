'use strict';
// UI glue: panels, toolbar, properties, copilot chat, settings, files & exports.
const App = (() => {
  const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
  let view = 'sch', mode = 'agent', running = false, lastError = null;
  const mobile = () => matchMedia('(max-width: 800px)').matches;
  function setPanel(panel) {
    document.body.dataset.mpanel = panel;
    $$('#mobNav [data-mp]').forEach(b => b.classList.toggle('on', b.dataset.mp === panel));
    window.dispatchEvent(new Event('resize'));
  }

  function toast(msg, ms = 3200) {
    // ✕ (or a click on the message) closes it; the pointer over it keeps it open
    const t = $('#toast'), hide = () => { clearTimeout(toast._t); t.classList.remove('on'); };
    t.innerHTML = '<span></span><button class="tclose" title="Close">✕</button>'; t.firstChild.textContent = msg; t.classList.add('on');
    t.onclick = hide; t.onmouseenter = () => clearTimeout(toast._t); t.onmouseleave = () => { clearTimeout(toast._t); toast._t = setTimeout(hide, 2500); };
    clearTimeout(toast._t); toast._t = setTimeout(hide, ms);
  }
  function download(name, data, type = 'text/plain') {
    const blob = data instanceof Blob ? data : new Blob([data], { type });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  const fname = ext => (Model.S.name || 'design').replace(/[^\w.-]+/g, '_') + ext;

  // ---------- views ----------
  function showView(v) {
    DesignSketch.viewChanged(v);
    view = v;
    $$('.tab').forEach(b => b.classList.toggle('active', b.dataset.view === v));
    $('#schSvg').classList.toggle('hidden', v !== 'sch'); $('#pcbSvg').classList.toggle('hidden', v !== 'pcb'); $('#encView').classList.toggle('hidden', v !== 'enc'); $('#docView').classList.toggle('hidden', v !== 'doc');
    for (const [id, k] of [['#auditView', 'audit'], ['#dsView', 'ds'], ['#harnessView', 'harness']]) $(id).classList.toggle('hidden', v !== k);
    $('#schTools').classList.toggle('hidden', v !== 'sch'); $('#pcbTools').classList.toggle('hidden', v !== 'pcb'); $('#encTools').classList.toggle('hidden', v !== 'enc'); $('#docTools').classList.toggle('hidden', v !== 'doc');
    PcbView.setVisible(v === 'pcb' && !Pcb3D.ui.on);
    $('#pcb3dView').classList.toggle('hidden', !(v === 'pcb' && Pcb3D.ui.on));
    if (v === 'enc') EncView.show(); else EncView.hide();
    if (v === 'doc') DocView.show(); else DocView.hide();
    if (v === 'audit') Audit.show(); else Audit.hide();
    if (v === 'ds') Datasheets.show(); else Datasheets.hide();
    if (typeof Harness !== 'undefined') { if (v === 'harness') Harness.show($('#harnessView')); else Harness.hide(); }
    const sb = document.getElementById('sheetBar'); if (sb) sb.classList.toggle('hidden', v !== 'sch');
    const pb = document.getElementById('pcbBar'); if (pb) pb.classList.toggle('hidden', v !== 'pcb');
    renderAll();
    if (v === 'pcb') { Pcb.vp.apply(); if (!showView._pcbFit) { Pcb.fit(); showView._pcbFit = true; } } else if (v === 'sch') Sch.vp.apply();
    revealSelection(v);
  }
  function renderAll() {
    $('#connStyle').value = Model.S.connStyle || 'auto';
    if (view === 'sch') Sch.render(); else if (view === 'pcb') Pcb.render();
    renderStatus(); renderProps();
    $('#btnUndo').disabled = !Model.canUndo(); $('#btnRedo').disabled = !Model.canRedo();
    if (document.activeElement !== $('#projName')) $('#projName').value = Model.S.name || 'Untitled';
    $('#boardW').value = Model.S.board.w || ''; $('#boardH').value = Model.S.board.h || '';
  }
  function renderStatus() {
    const S = Model.S, erc = Model.erc(), e = erc.filter(i => i.level === 'error').length, w = erc.filter(i => i.level === 'warn').length;
    let s = `${S.components.length} parts · ${Object.keys(S.nets).length} nets · <span class="${e ? 'bad' : w ? 'warn' : 'good'}" id="ercLink" title="Click for ERC details">ERC: ${e} errors, ${w} warnings</span>`;
    const st = Pcb.status();
    if (st.placed && S.board.w) s += ` · PCB ${S.board.w}×${S.board.h} mm · <span class="${st.unrouted.length ? 'warn' : 'good'}">${st.routed}/${st.nets} routed</span> · ${st.vias} vias · ${st.trace_length_mm} mm copper`;
    if (Pcb.ui.drc) s += ` · <span class="${Pcb.ui.drc.errors ? 'bad' : Pcb.ui.drc.warnings ? 'warn' : 'good'}" id="drcLink" title="Click: DRC list, zoom to the first problem">DRC: ${esc(Pcb.ui.drc.summary)}</span>`;
    $('#status').innerHTML = s;
    if ($('#drcLink')) $('#drcLink').onclick = () => { const d = showDrc(true); if (d.violations.length) gotoDrc(0); };
    $('#ercLink').onclick = () => {
      $('#props').innerHTML = '<div class="ph">ERC report</div>' + (erc.length ? '<ul class="erc">' + erc.map(i => `<li class="${i.level}">${esc(i.msg)}</li>`).join('') + '</ul>' : '<div class="muted">No issues 🎉</div>');
    };
  }

  // ---------- parts palette ----------
  const db = { q: '', loading: false, results: [], error: null, source: '' };
  let dbTimer = null, dbSeq = 0;
  function searchDb(q) {
    clearTimeout(dbTimer);
    if (q.trim().length < 2) { db.q = ''; db.results = []; db.error = null; renderParts(); return; }
    dbTimer = setTimeout(async () => {
      const seq = ++dbSeq; db.q = q; db.loading = true; db.error = null; renderParts();
      const open = OpenLib.search(q, 12).catch(() => []);
      try { const j = await AI.partsApi('search?q=' + encodeURIComponent(q) + '&limit=25'); if (seq !== dbSeq) return; db.results = j.results; db.source = j.source; db.error = j.source === 'local' && j.error ? 'Offline — showing cached parts' : null; }
      catch (e) { if (seq !== dbSeq) return; db.results = []; db.error = e.message; }
      db.open = await open; if (seq !== dbSeq) return;
      db.loading = false; renderParts();
    }, 350);
  }
  // where a new part goes: the drop point (snapped to the 10-unit grid) or the middle of the view
  function placePoint(at) {
    if (at) return { x: Math.round(at.x / 10) * 10, y: Math.round(at.y / 10) * 10 };
    const vb = Sch.vp.vb || [0, 0, 0, 0]; return { x: vb[0] + vb[2] / 2, y: vb[1] + vb[3] / 2 };
  }
  async function placeDbPart(code, at) {
    toast('Loading ' + code + '…', 8000);
    try {
      const m = await AI.loadPart(code);
      if (view !== 'sch') showView('sch');
      const key = m.key || m.lcsc, pt = placePoint(at);
      const c = Model.mutate(() => { if (!Model.S.lib[key]) Model.setLibPart(key, m); return Model.addComponent({ part: key, x: pt.x, y: pt.y, sheet: Sch.ui.sheet }); });
      Sch.select(c.ref); toast(`Added ${c.ref} · ${m.name} (${m.pins.length} pins, ${m.footprint ? m.footprint.pads.length + ' pads' : 'no footprint'})`);
    } catch (e) { toast('Could not load ' + code + ': ' + e.message, 6000); }
  }
  // palette parts come with the real JLCPCB part behind the symbol (falls back to a generated footprint offline)
  async function placeBuiltin(type, at) {
    const d = Lib.dbDefault(type, null);
    let part = null;
    if (d) { try { part = await AI.loadPart(d.lcsc); } catch (e) { toast('Parts database unavailable — using a generated footprint', 4000); } }
    if (view !== 'sch') showView('sch');
    const pt = placePoint(at);
    const c = Model.mutate(() => Model.addComponent({ type, x: pt.x, y: pt.y, dbPart: part, sheet: Sch.ui.sheet }));
    Sch.select(c.ref);
    if (c.pinMap) toast(`${c.ref}: ${part.name} · ${c.lcscPart} · ${part.footprint.name}`, 4000);
  }
  function placeLibPart(key, at) {
    const m = Projects.myLib.find(p => p.key === key) || Model.S.lib[key];
    if (!m) { toast('Part not found: ' + key); return; }
    if (view !== 'sch') showView('sch');
    const pt = placePoint(at);
    try {
      const c = Model.mutate(() => { if (!Model.S.lib[key]) Model.setLibPart(key, m); return Model.addComponent({ part: key, x: pt.x, y: pt.y, sheet: Sch.ui.sheet }); });
      Sch.select(c.ref); toast(`Added ${c.ref} · ${m.name}`);
    } catch (e) { toast(e.message); }
  }
  function renderMyLib(q) {
    const ps = Projects.myLib.filter(p => !q || `${p.name} ${p.value} ${p.key} ${p.mfr_part || ''}`.toLowerCase().includes(q));
    if (!ps.length) return q ? '' : '<div class="pcat">My Library</div><div class="muted small">No custom parts yet. Click “＋ New part”, or edit any placed part and save it.</div>';
    return '<div class="pcat">My Library</div>' + ps.map(p => `<div class="libpart"><button class="dbpart mylib" draggable="true" data-key="${esc(p.key)}" title="Place ${esc(p.name)} (or drag it onto the schematic)">
      <div class="dbt"><b>${esc(p.name)}</b><span class="badge">${p.custom ? 'custom' : 'edited'}</span></div>
      <div class="dbs">${(p.pins || []).length} pins · ${esc((p.footprint && p.footprint.name) || 'no footprint')}</div></button>
      <button class="mini-btn" data-edit="${esc(p.key)}" title="Edit">✎</button><button class="mini-btn danger" data-del="${esc(p.key)}" title="Remove from My Library">✕</button></div>`).join('');
  }
  function renderDb() {
    if (!db.q && !db.loading) return '';
    let h = `<div class="pcat">Database · JLCPCB + EasyEDA library + community${db.loading ? ' <span class="spin"></span>' : ''}</div>`;
    if (db.error) h += `<div class="dberr">${esc(db.error)}</div>`;
    if (!db.loading && !db.results.length && !db.error) h += '<div class="muted small">No parts with a footprint found</div>';
    const arc = r => !!r.sources && r.sources.some(s => /^archive/.test(s));   // from a local parts archive (snapshot stock / price)
    const lib = r => r.sources && !r.sources.includes('jlcpcb') && !arc(r);   // found only in the EasyEDA library (no JLCPCB stock data)
    h += db.results.map(r => `<button class="dbpart" draggable="true" data-lcsc="${esc(r.lcsc)}" title="${esc([r.description, r.footprint && 'Footprint: ' + r.footprint, r.note].filter(Boolean).join('\n'))}">
      <div class="dbt"><b>${esc(r.mfr_part || r.lcsc)}</b>${r.basic ? '<span class="badge basic">Basic</span>' : ''}${arc(r) ? '<span class="badge" title="From your local parts archive (snapshot stock and price)">Archive</span>' : ''}${lib(r) ? `<span class="badge">${r.sources.includes('community') ? 'community' : 'EasyEDA lib'}</span>` : ''}</div>
      <div class="dbs">${esc(r.package || '')}${r.brand ? ' · ' + esc(r.brand) : ''}</div>
      <div class="dbs">${r.sources && r.sources.includes('community') ? 'EasyEDA user part' : esc(r.lcsc)} · ${lib(r) ? `<span class="muted">${r.sources.includes('community') ? 'by ' + esc(r.author || 'a user') + (r.supplier_part ? ' · ' + esc(r.supplier_part) : '') : /^C99/.test(r.lcsc) ? 'not sold by LCSC' : 'stock: check LCSC'}</span>` : `<span class="${r.stock > 0 ? 'good' : 'bad'}">${(r.stock || 0).toLocaleString()} in stock</span>`}${r.price != null ? ' · $' + (+r.price).toFixed(r.price < 0.1 ? 4 : 2) : ''}</div></button>`).join('');
    if (db.open && db.open.length) h += `<div class="pcat">Open libraries · KiCad, SparkFun, Digi-Key</div>` + db.open.map(r => `<button class="dbpart" draggable="true" data-lcsc="${esc(r.key)}" title="${esc([r.description, 'Footprint: ' + r.footprint, r.sourceName + ': custom part, no LCSC number — check the footprint'].filter(Boolean).join('\n'))}">
      <div class="dbt"><b>${esc(r.name)}</b><span class="badge">${esc(r.source === 'kicad' ? 'KiCad' : r.source === 'sparkfun' ? 'SparkFun' : 'Digi-Key')}</span></div>
      <div class="dbs">${esc(r.footprint.split(':').pop())}</div><div class="dbs muted">${esc((r.description || r.library).slice(0, 60))}</div></button>`).join('');
    return h;
  }
  function renderParts() {
    const q = $('#partSearch').value.toLowerCase(), cats = {};
    for (const t of Lib.types()) {
      const d = Lib.type(t); if (q && !(d.name + ' ' + t).toLowerCase().includes(q)) continue;
      (cats[d.cat] = cats[d.cat] || []).push(t);
    }
    $('#partList').innerHTML = Object.entries(cats).map(([c, ts]) => `<div class="pcat">${c}</div>` + ts.map(t => {
      const d = Lib.type(t), b = d.box({ type: t }), pad = 6;
      const db = Lib.dbDefault(t, null);
      return `<button class="part" draggable="true" data-type="${t}" title="Add ${esc(d.name)}${db ? ` — JLCPCB ${db.lcsc} (${esc(db.value)}, ${esc(db.pkg)})` : ' — standard footprint'}"><svg viewBox="${b[0] - pad} ${b[1] - pad} ${b[2] - b[0] + 2 * pad} ${b[3] - b[1] + 2 * pad}"><g class="comp mini">${d.draw({ type: t })}</g></svg><span>${esc(d.name)}</span>${db ? `<i class="jlc">${db.lcsc}</i>` : ''}</button>`;
    }).join('')).join('') + renderMyLib(q) + renderDb();
  }

  // ---------- properties ----------
  // "LCSC:C25804" → "0603 · JLCPCB C25804" (the package of the database part behind the footprint)
  function fpLabel(f) {
    const m = /^(LCSC|LIB):(.+)$/.exec(f); if (!m) return f;
    // size from the footprint itself (it may have been edited), then from the part's package
    const l = Model.S.lib[m[2]], sz = t => (String(t || '').match(/(?:^|\D)(0201|0402|0603|0805|1206|1210|2512)(?!\d)/) || [])[1];
    const fs = l && l.footprint && sz(l.footprint.name), ps = l && sz(l.package), pkg = fs || ps || (l && (l.package || (l.footprint && l.footprint.name)));
    const num = l && /^C\d+$/.test(l.lcsc || '') ? 'JLCPCB ' + l.lcsc + (l.lcsc !== m[2] ? ', own copy' : '') : m[1] === 'LCSC' ? 'JLCPCB ' + m[2] : m[2];
    return pkg ? `${pkg} · ${num}${fs && ps && fs !== ps ? ` (part is ${ps})` : ''}` : f;
  }
  function renderProps() {
    const el = $('#props');
    if (el.contains(document.activeElement) && document.activeElement.tagName !== 'BUTTON') return;
    const many = view === 'sch' ? Sch.selected() : view === 'pcb' ? PcbView.selected() : [];
    if (many.length > 1) {
      el.innerHTML = `<div class="ph">${many.length} parts selected</div><div class="muted small" style="margin-bottom:6px">${esc(many.join(', '))}</div>
        <div class="row"><button data-a="rot">⟳ Rotate</button><button data-a="dup">⧉ Duplicate</button>${view === 'pcb' ? '<button data-a="flip">⇅ Flip side</button>' : ''}</div>
        <div class="row"><button data-a="copy">Copy</button><button data-a="cut">Cut</button><button data-a="del" class="danger">Delete</button></div>
        <p class="muted small">Drag any selected part to move the group · Shift+click adds or removes a part · drag a box on empty space to select · right-click for more</p>`;
      el.querySelectorAll('[data-a]').forEach(b => b.onclick = () => act(b.dataset.a));
      return;
    }
    if (view === 'pcb' && PcbView.props(el)) return;
    if (view === 'enc' && EncView.props(el)) return;
    if (view === 'doc' && DocView.props(el)) return;
    const ref = view === 'sch' ? Sch.ui.sel : Pcb.ui.sel, net = view === 'sch' ? Sch.ui.selNet : null;
    const c = ref && Model.comp(ref);
    if (c) {
      const d = Lib.type(c.type), idx = Model.pinIndex();
      const fps = [...new Set([...Lib.fpsFor(c), c.footprint])];
      el.innerHTML = `<div class="ph">${esc(c.ref)} <span class="muted">${esc(d.name)}</span></div>
        <label>Reference<input id="pRef" value="${esc(c.ref)}"></label>
        <label>Value<input id="pVal" value="${esc(c.value)}"></label>
        ${c.lcsc && Model.S.lib[c.lcsc] ? `<div class="lcscinfo"><b>${esc(Model.S.lib[c.lcsc].name)}</b><br>${Model.S.lib[c.lcsc].custom ? '<span class="muted">Custom part · ' + esc(c.lcsc) + '</span>' : `${esc(Model.S.lib[c.lcsc].manufacturer || '')} · <span class="muted">${esc(Model.lcscOf(c) || c.lcsc)}</span>`}${Model.S.lib[c.lcsc].datasheet ? ` · <a href="${esc(Model.S.lib[c.lcsc].datasheet)}" target="_blank" rel="noopener">datasheet</a>` : ''}</div>` : ''}
        <label>Footprint<select id="pFp">${fps.map(f => `<option value="${esc(f)}" ${f === c.footprint ? 'selected' : ''}>${esc(fpLabel(f))}</option>`).join('')}</select></label>
        ${Sch.sheets().length > 1 ? `<label>Sheet<select id="pSheet">${Sch.sheets().map((s, i) => `<option value="${i}" ${Model.sheetOf(c) === i ? 'selected' : ''}>${i + 1}: ${esc(s.name || '')}</option>`).join('')}</select></label>` : ''}
        ${d.generic ? `<label>Pins (comma separated, pin 1 first)<textarea id="pPins" rows="3">${esc((c.pins || Lib.type(c.type).pins(c).map(p => p.name)).join(', '))}</textarea></label>` : ''}
        <div class="row"><button id="pRot">⟳ Rotate (R)</button><button id="pDel" class="danger">Delete</button></div>
        ${view === 'pcb' && c.pcb ? `<div class="ph small">Board side</div><div class="row edgebtns"><button data-side="top" class="${Pcb.isBottom(c) ? '' : 'on'}">▲ Top</button><button data-side="bottom" class="${Pcb.isBottom(c) ? 'on' : ''}">▼ Bottom</button></div>` : ''}
        ${view === 'pcb' && c.pcb ? `<div class="ph small">Place on board edge${c.pcbEdge ? ' · <span class="muted">' + c.pcbEdge + '</span>' : ''}</div><div class="row edgebtns"><button data-edge="left" title="Left edge">⇤ Left</button><button data-edge="top" title="Top edge">⤒ Top</button><button data-edge="bottom" title="Bottom edge">⤓ Bottom</button><button data-edge="right" title="Right edge">Right ⇥</button></div>` : ''}
        ${view === 'pcb' && c.pcb ? (() => { const L = c.pcb.silk || {}, li = Pcb.silkInfo().find(x => x.kind === 'part' && x.ref === c.ref); return `<div class="ph small">Silkscreen label${li && li.covers_pads ? ' · <span class="bad">covers pads</span>' : ''}</div>
        <label>Text<input id="pSlT" value="${esc(L.text || '')}" placeholder="${esc(c.ref)}"></label>
        <div class="row"><label style="flex:1">Size (mm)<input id="pSlH" type="number" step="0.1" min="0.6" value="${L.h || ''}" placeholder="1.0"></label><label style="flex:1">Rotation (°)<input id="pSlR" type="number" step="15" value="${L.rot || 0}"></label></div>
        <label class="chk"><input type="checkbox" id="pSlHide" ${L.hide ? 'checked' : ''}> Hide</label>
        <div class="row"><button id="pSlAuto" ${L.dx == null ? 'disabled' : ''} title="Put the label back where it covers no pad, part or label">Automatic position</button></div>
        <div class="muted small">Drag the label on the board to move it (it then moves with the part); click the label, then R rotates it and + / − change its size.</div>`; })() : ''}
        <div class="row"><button id="pEdit" style="flex:1">✎ ${c.type === 'part' ? 'Edit symbol &amp; footprint' : 'Make editable part'}</button></div>
        <div class="ph small">Pins</div><table class="pins">${Lib.type(c.type).pins(c).map(p => `<tr><td>${esc(p.num)}</td><td>${esc(p.name)}</td><td class="${idx[c.ref + '.' + p.num] ? '' : 'muted'}">${esc(idx[c.ref + '.' + p.num] || '—')}</td></tr>`).join('')}</table>`;
      const apply = (u) => { try { Model.mutate(() => Model.updateComponent(Object.assign({ ref: c.ref }, u))); if (u.new_ref) { Sch.ui.sel = u.new_ref; Pcb.ui.sel = u.new_ref; } } catch (e) { toast(e.message); } };
      $('#pRef').onchange = e => apply({ new_ref: e.target.value.trim() });
      $('#pVal').onchange = e => apply({ value: e.target.value });
      $('#pFp').onchange = e => apply({ footprint: e.target.value });
      if ($('#pSheet')) $('#pSheet').onchange = e => { const i = +e.target.value; Model.mutate(() => { const cc = Model.comp(c.ref); if (i) cc.sheet = i; else delete cc.sheet; Model.spaceOut(); }); Sch.setSheet(i); Sch.select(c.ref); };
      if ($('#pPins')) $('#pPins').onchange = e => apply({ pins: e.target.value.split(',').map(s => s.trim()).filter(Boolean) });
      $('#pRot').onclick = () => (view === 'sch' ? Sch : Pcb).key({ key: 'r' });
      $('#pDel').onclick = () => { Sch.select(null); Pcb.ui.sel = null; Model.mutate(() => Model.removeComponent(c.ref)); };
      if ($('#pSlT')) {
        const sl = o => Model.mutate(() => Pcb.setSilkLabel(c.ref, o));
        $('#pSlT').onchange = e => sl({ text: e.target.value }); $('#pSlH').onchange = e => sl({ size: +e.target.value || 1.0 });
        $('#pSlHide').onchange = e => sl({ hidden: e.target.checked }); $('#pSlAuto').onclick = () => sl({ auto: true }); $('#pSlR').onchange = e => sl({ rotation: +e.target.value || 0 });
      }
      $('#pEdit').onclick = () => editComponent(c.ref);
      el.querySelectorAll('[data-side]').forEach(b => b.onclick = () => { try { Model.mutate(() => Pcb.placeFootprint(c.ref, { side: b.dataset.side })); toast(`${c.ref} on the ${b.dataset.side} side — press Route to reconnect`); } catch (e) { toast(e.message); } });
      el.querySelectorAll('[data-edge]').forEach(b => b.onclick = () => { try { const r = Model.mutate(() => Pcb.placeFootprint(c.ref, { edge: b.dataset.edge })); toast(`${c.ref} on the ${b.dataset.edge} edge${r.outside_board ? ' — outside the board, enlarge it or move it' : ''} · press Route to reconnect`); } catch (e) { toast(e.message); } });
    } else if (net && Model.S.nets[net]) {
      el.innerHTML = `<div class="ph">Net</div><label>Name<input id="pNet" value="${esc(net)}"></label>
        <div class="ph small">Pins (${Model.S.nets[net].length})</div><div class="netpins">${Model.S.nets[net].map(esc).join(', ')}</div>
        <div class="row">${Sch.ui.selPin ? `<button id="pNetPin">Disconnect ${esc(Sch.ui.selPin)}</button>` : ''}<button id="pNetDel" class="danger">Delete whole net</button></div>`;
      $('#pNet').onchange = e => { try { const to = e.target.value.trim(); Model.mutate(() => Model.renameNet(net, to)); Sch.select(null, to); } catch (err) { toast(err.message); } };
      $('#pNetDel').onclick = () => { Sch.select(null); Model.mutate(() => Model.removeNet(net)); };
      if ($('#pNetPin')) $('#pNetPin').onclick = () => Sch.disconnectSel();
    } else {
      el.innerHTML = `<div class="muted help">${view === 'sch'
        ? '<b>Click</b> a part to select · <b>drag</b> to move · <b>R</b> rotate · <b>Del</b> delete<br><b>Click a pin, then another pin</b> to wire them<br><b>Drag a box</b> on empty space to select several · <b>Shift+click</b> adds · <b>right-click</b> for Copy / Cut / Paste / Rotate…<br><b>Right- or middle-drag</b> to pan · <b>wheel</b> to zoom'
        : '<b>Drag</b> footprints to move · <b>R</b> rotate<br><b>Drag a box</b> on empty space to select several · <b>Shift+click</b> adds · <b>right-click</b> for Copy / Paste / Flip / Lock…<br><b>Right- or middle-drag</b> to pan<br>Red = top copper · Blue = bottom · Yellow = ratsnest'}</div>`;
    }
  }

  // Edit a placed part (or convert a built-in one into an editable custom part).
  function editComponent(ref) {
    const c = Model.comp(ref); if (!c) return;
    if (c.type === 'part' && Model.S.lib[c.lcsc]) {
      // other components using the same part: the editor offers "only this one" (its own copy) or all of them
      const users = Model.S.components.filter(o => o.type === 'part' && o.lcsc === c.lcsc).map(o => o.ref);
      PartEditor.open(Model.S.lib[c.lcsc], { key: c.lcsc, saveLib: users.length < 2, ref: c.ref, users, onDone: () => Sch.select(c.ref) });
      return;
    }
    const d = PartEditor.fromBuiltin(c), key = PartEditor.newKey(d.name);
    PartEditor.open(d, {
      key, isNew: true, saveLib: true, onDone: k => {
        Model.mutate(() => { const cc = Model.comp(ref); if (!cc) return; cc.type = 'part'; cc.lcsc = k; delete cc.pins; cc.footprint = Model.fpNameFor(k); Model.invalidate(Model.netsOfComp(ref)); });
        Sch.select(ref);
      }
    });
  }

  // EasyEDA schematic: each part with an LCSC number is linked to its EasyEDA library symbol + footprint (uuid / puuid)
  // mode: 'sch' (schematic .json), 'pcb' (PCB .json) or 'project' (both in one .zip, for EasyEDA Pro / Standard import)
  // pads the exported pour copper does not join (EasyEDA would report them unconnected)
  const pourWarn = () => { const w = EasyEDA.exportPcb.warnings || []; return w.length ? ' · ⚠ ' + w.join(' · ') : ''; };
  // the design's parts linked to their EasyEDA library entries (so EasyEDA shows the same footprints on import)
  async function linkEasyEDA() {
    const S = Model.S, codes = [...new Set(S.components.map(c => Model.lcscOf(c)).filter(Boolean))], ids = {}, failed = [];
    toast(`Linking ${codes.length} parts to the EasyEDA library…`, 20000);
    await Promise.all(codes.map(async code => {
      try { const p = await Engine.partsApi('get/' + encodeURIComponent(code)); if (p && p.puuid) ids[code] = { uuid: p.uuid, puuid: p.puuid, package: p.package || (p.footprint && p.footprint.name) }; else failed.push(code); }
      catch (e) { failed.push(code); }
    }));
    return { ids, failed };
  }
  async function easyedaExport(mode = 'sch') {
    // filling the pours for EasyEDA takes a while on big boards: say so before the page is busy
    const filling = () => (Model.S.pcb.pours || []).length ? (toast('Filling the copper pours for EasyEDA…', 60000), new Promise(r => setTimeout(r, 60))) : null;
    if (mode === 'pcb') {
      await filling();
      download(fname('-pcb.easyeda.json'), EasyEDA.exportPcb(), 'application/json');
      setTimeout(() => download(fname('-RULES_EasyEDA-Pro.json'), EasyEDA.proRulesText(), 'application/json'), 700);   // the board's rules for EasyEDA Pro (Design → Design Rule → Import)
      { const rn = Pcb.easyedaRuleNote ? Pcb.easyedaRuleNote() : ''; if (rn) setTimeout(() => toast('⚠ ' + rn, 30000), 9000); }
      toast('EasyEDA PCB saved: footprints, tracks, vias, copper pours and the board outline. EasyEDA Pro: File → Import → EasyEDA (Standard) · Standard: File → Open → EasyEDA Source · the copper pours arrive filled and connected as in CircuitPilot (no rebuild needed; after edits use Rebuild Copper Region, Shift+B) · EasyEDA Pro checks with its own rules: set the clearance to ' + Pcb.rules().clearance + ' mm (Design → Design Rule) or it reports gaps under 0.1524 mm as errors' + pourWarn(), 20000);
      return;
    }
    const { ids, failed } = await linkEasyEDA(), S = Model.S;
    // several PCBs: the open one and its sheets (EasyEDA keeps one PCB per project)
    const multi = Pcb.pcbList && Pcb.pcbList().length > 1, open = multi ? Pcb.pcbList()[Pcb.activePcb()] : null, comps = S.components.filter(c => EasyEDA.onOpenPcb(c));
    const pcbTag = open ? ' (PCB ' + (open.index + 1) + ' ' + open.name + ', sheet ' + open.sheets.join(', ') + ')' : '';
    const sch = EasyEDA.exportSchematic(ids);
    let pcb = null;
    if (mode === 'project') { await filling(); try { pcb = EasyEDA.exportPcb(ids); } catch (e) { pcb = null; } }
    if (mode === 'project') {
      const base = ((S.name || 'Project') + (open ? '_' + open.name : '')).replace(/[\\/:*?"<>|]+/g, '_');
      const files = { [`SCH_${base}.json`]: sch }; if (pcb) { files[`PCB_${base}.json`] = pcb; files[`RULES_${base}_EasyEDA-Pro.json`] = EasyEDA.proRulesText(); }
      download(fname((open ? '-' + open.name.replace(/[^\w.-]+/g, '_') : '') + '-easyeda.zip'), makeZip(files));
    } else download(fname('-schematic.easyeda.json'), sch, 'application/json');
    const sz = t => (String(t || '').match(/(?:^|\D)(0201|0402|0603|0805|1206|1210|2512)(?!\d)/) || [])[1];
    const noCode = comps.filter(c => !Model.lcscOf(c)).map(c => c.ref);
    const edited = comps.filter(c => { const k = Model.lcscOf(c), l = c.type === 'part' ? S.lib[c.lcsc] : null, a = sz(l && l.footprint && l.footprint.name), b = sz(ids[k] && ids[k].package); return a && b && a !== b; }).map(c => c.ref);
    const notes = [noCode.length && `no LCSC part (choose the footprint in EasyEDA): ${noCode.join(', ')}`,
      failed.length && `not found in the EasyEDA library: ${failed.join(', ')}`,
      edited.length && `footprint edited here, EasyEDA uses the part's own footprint: ${edited.join(', ')}`].filter(Boolean);
    if (mode === 'project' && !pcb) notes.unshift('no PCB yet, so only the schematic is in the zip');
    if (pcb && Pcb.easyedaRuleNote) { const rn = Pcb.easyedaRuleNote(); if (rn) notes.push('⚠ ' + rn); }
    if (pcb && Pcb.rules().layers === 4) { const pm = Pcb.planeMap(); notes.push('4 layers: the inner planes (Inner1 ' + (pm.In1 || '-') + ', Inner2 ' + (pm.In2 || '-') + ') are filled copper areas in the EasyEDA file, one per board — import the RULES json (Design → Design Rule) and do not press Shift+B' + (Pcb.boardRegions().length > 1 ? '; a panel shows GND / ' + (pm.In2 || 'power') + ' disconnected between its boards (expected)' : '')); }
    toast(`EasyEDA ${mode === 'project' ? 'project (schematic' + (pcb ? ' + PCB)' : ')') : 'schematic'} saved${pcbTag} — ${comps.length - noCode.length - failed.filter(r => comps.some(c => c.ref === r)).length}/${comps.length} parts linked to EasyEDA footprints${notes.length ? ' · ' + notes.join(' · ') : ''}. EasyEDA Pro: File → Import → EasyEDA (Standard) and choose the file · Standard: File → Open → EasyEDA Source${pcb && (Model.S.pcb.pours || []).length ? ' · The copper pours arrive filled and connected as in CircuitPilot (no rebuild needed; after edits use Rebuild Copper Region, Shift+B)' : ''}${pcb ? ` · EasyEDA Pro checks with its own rules: set the clearance to ${Pcb.rules().clearance} mm (Design → Design Rule) or it reports gaps under 0.1524 mm as errors` : ''}${pcb ? pourWarn() : ''}`, 20000);
  }

  // ---------- screenshots for the AI (view_design): schematic, 2D PCB, 3D board, enclosure ----------
  // Longest side at most 1400 px (enough for a model to read labels, without wasting context); 3D views as JPEG.
  async function toAIImage(r, jpeg, max = 1400) {
    const img = new Image(); await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('could not draw the image')); img.src = r.url; });
    const s = Math.min(1, max / Math.max(r.w, r.h)), c = document.createElement('canvas');
    c.width = Math.round(r.w * s); c.height = Math.round(r.h * s);
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
    const url = jpeg ? c.toDataURL('image/jpeg', 0.85) : c.toDataURL('image/png');
    return { mime: jpeg ? 'image/jpeg' : 'image/png', data: url.slice(url.indexOf(',') + 1), w: c.width, h: c.height };
  }
  const blob64 = async b => { const u = new Uint8Array(await b.arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
  // the enclosure the request was made for (a.enc): the tool server saves the design and asks for its picture at once, so
  // this window may not have the new version yet — wait for it, else draw that version (B8: no picture of the old model)
  async function withEnclosure(a, draw) {
    if (!a.enc) return draw();
    const want = JSON.stringify(a.enc), same = () => JSON.stringify(Model.S.enclosure || {}) === want;
    for (let i = 0; i < 32 && !same(); i++) await new Promise(r => setTimeout(r, 250));
    if (same()) return draw();
    const keep = Model.S.enclosure;
    Model.S.enclosure = JSON.parse(want);
    try { return await draw(true); } finally { Model.S.enclosure = keep; EncView.invalidate(); }
  }
  async function renderForAI(a = {}) {
    if (a.view === 'enclosure' && a.enc) { const { enc, ...rest } = a; return withEnclosure(a, fresh => renderForAI(Object.assign(rest, fresh ? { fresh: true } : {}))); }
    const v = a.view, big = a.full ? 3000 : 1400;   // full: export-quality images (PNG, up to 3000 px)
    if (v === 'pdf_pcb') { const r = await PcbPdf.export({ blob: true }); return { mime: 'application/pdf', data: await blob64(r.blob), pages: r.pages }; }
    if (v === 'pdf_doc') { const b = await DocView.pdf({ blob: true }); if (!b) throw new Error('The datasheet PDF is already being built — try again'); return { mime: 'application/pdf', data: await blob64(b) }; }
    if (a.full) {
      if (v === 'schematic') { const i = Math.max(0, Math.min(Sch.sheets().length - 1, (+a.sheet || 1) - 1)); return toAIImage(await DocView.svgToPng(Sch.exportSVG(i), 3000, '#ffffff', 20), false, big); }
      if (v === 'pcb') { Pcb.render(); return toAIImage(await DocView.svgToPng(Pcb.exportSVG(), 3000, '#000', 20), false, big); }
      if (v === 'pcb_3d') { const r = await Pcb3D.snapshot(a.side || 'iso', 2400, 1600); if (!r) throw new Error('The 3D view is not available'); return toAIImage(r, false, big); }
      if (v === 'enclosure') { const r = await EncView.snapshot({ w: 2400, h: 1600, explode: !!a.exploded, angle: a.angle, section: a.section, at: a.at, thickness: !!a.thickness, fresh: !!a.fresh, overview: !!a.overview }); if (!r) throw new Error('No enclosure yet'); return toAIImage(r, false, big); }
    }
    // size: small (640 px JPEG, a quick look for few tokens) · normal (1400 px) · large (2000 px)
    const lim = a.size === 'small' ? (a.overview ? 900 : 640) : a.size === 'large' ? 2000 : 1400, small = a.size === 'small';
    if (v === 'schematic') { const i = Math.max(0, Math.min(Sch.sheets().length - 1, (+a.sheet || 1) - 1)); return toAIImage(await DocView.svgToPng(Sch.exportSVG(i), Math.max(lim, 1000)), small, lim); }
    if (v === 'pcb') { Pcb.render(); return toAIImage(await DocView.svgToPng(Pcb.exportSVG(), Math.max(lim, 1000), '#000'), small, lim); }
    if (v === 'pcb_3d') { const r = await Pcb3D.snapshot(a.side || 'iso', small ? 900 : 1400, small ? 600 : 940); if (!r) throw new Error('The 3D view is not available'); return toAIImage(r, true, lim); }
    if (v === 'enclosure') { const r = await EncView.snapshot({ w: a.overview ? (small ? 1100 : 1800) : small ? 900 : 1400, h: a.overview ? (small ? 760 : 1240) : small ? 600 : 940, explode: !!a.exploded, angle: a.angle, section: a.section, at: a.at, thickness: !!a.thickness, fresh: !!a.fresh, overview: !!a.overview }); if (!r) throw new Error('No enclosure yet: set one up first (set_enclosure or set_enclosure_script)'); return toAIImage(r, true, lim); }
    throw new Error('Unknown view ' + v);
  }

  // ---------- cross-probing: what is selected in the schematic is selected on the PCB, and the other way round ----------
  function syncFromSch() {
    const P = PcbView.ui, refs = Sch.selected().filter(r => { const c = Model.comp(r); return c && c.pcb; });
    P.item = null; P.sel = refs[0] || null; P.multi = new Set(refs); P.hlNet = Sch.ui.selNet || null;
  }
  function syncFromPcb() {
    const P = PcbView.ui, refs = PcbView.selected();
    Sch.ui.sel = refs[0] || null; Sch.ui.multi = new Set(refs); Sch.ui.selNet = refs.length > 1 ? null : (P.hlNet || null);
  }
  const unionBox = bs => bs.length ? [Math.min(...bs.map(b => b[0])), Math.min(...bs.map(b => b[1])), Math.max(...bs.map(b => b[2])), Math.max(...bs.map(b => b[3]))] : null;
  const netParts = net => [...new Set((Model.S.nets[net] || []).map(k => k.slice(0, k.lastIndexOf('.'))))].map(r => Model.comp(r)).filter(Boolean);
  // after switching tabs, scroll the view to the selection (and open its schematic sheet)
  function revealSelection(v) {
    if (v === 'sch') {
      let cs = Sch.selected().map(r => Model.comp(r)).filter(Boolean);
      if (!cs.length && Sch.ui.selNet) cs = netParts(Sch.ui.selNet);
      if (!cs.length) return;
      if (!cs.some(c => Model.sheetOf(c) === Sch.ui.sheet)) { Sch.ui.sheet = Model.sheetOf(cs[0]); Sch.render(); }
      Sch.vp.reveal(unionBox(cs.filter(c => Model.sheetOf(c) === Sch.ui.sheet).map(c => Model.bbox(c))), 60);
    } else if (v === 'pcb') {
      let cs = PcbView.selected().map(r => Model.comp(r)).filter(c => c && c.pcb);
      if (!cs.length && PcbView.ui.hlNet && !PcbView.ui.item) cs = netParts(PcbView.ui.hlNet).filter(c => c.pcb);
      if (!cs.length) return;
      Pcb.vp.reveal(unionBox(cs.map(c => Pcb.fpBox(c))), 2);
    }
  }

  // ---------- selection actions (schematic + PCB): copy / cut / paste / duplicate, right-click menu ----------
  let clip = null;
  const SV = () => view === 'sch' ? Sch : PcbView;
  const nParts = n => `${n} part${n > 1 ? 's' : ''}`;
  function copySel(cut) {
    const refs = SV().selected(); if (!refs.length) { toast('Select parts first — click, Shift+click, or drag a box on empty space'); return; }
    clip = Model.copyParts(refs);
    if (cut) SV().del();
    toast(`${cut ? 'Cut' : 'Copied'} ${nParts(refs.length)} — Ctrl+V pastes at the mouse`);
  }
  // o.at: world point (schematic units / board mm) for the group's centre; o.offset: shift from the originals instead
  function pasteClip(c, o = {}) {
    if (!c || !c.comps.length) { toast('Nothing to paste — copy parts first (Ctrl+C)'); return; }
    const cs = c.comps, avg = (a, f) => a.reduce((s, x) => s + f(x), 0) / a.length;
    let p;
    if (view === 'pcb') {
      const placed = cs.filter(x => x.pcb), cx = placed.length ? avg(placed, x => x.pcb.x) : 0, cy = placed.length ? avg(placed, x => x.pcb.y) : 0;
      const at = o.offset ? { x: cx + o.offset, y: cy + o.offset } : o.at || PcbView.ui.cursor || PcbView.ui.mouse || { x: Model.S.board.w / 2, y: Model.S.board.h / 2 };
      const ys = cs.map(x => x.y);
      p = { pdx: at.x - cx, pdy: at.y - cy, dx: 0, dy: Math.max(...ys) - Math.min(...ys) + 80 };   // schematic copies go below the originals
    } else {
      const cx = avg(cs, x => x.x), cy = avg(cs, x => x.y), at = o.offset ? { x: cx + o.offset * 20, y: cy + o.offset * 20 } : o.at || Sch.ui.mouse;
      p = { dx: at.x - cx, dy: at.y - cy, sheet: Sch.ui.sheet };   // not placed on the board: ⟳ Update from schematic brings them there
    }
    const refs = Model.mutate(() => Model.pasteParts(c, p));
    SV().setSelection(refs);
    toast(`Pasted ${nParts(refs.length)}: ${refs.join(', ')}${view === 'sch' && cs.some(x => x.pcb) ? ' — on the PCB tab, ⟳ Update from schematic loads them onto the board' : ''}`, 6000);
  }
  function act(a, at) {
    const V = SV(), refs = V.selected();
    if (a === 'copy') copySel(false);
    else if (a === 'cut') copySel(true);
    else if (a === 'paste') pasteClip(clip, { at });
    else if (a === 'dup') { if (refs.length) pasteClip(Model.copyParts(refs), { offset: 2 }); else toast('Select parts to duplicate'); }
    else if (a === 'del') { if (refs.length) V.del(); else if (view === 'sch' && Sch.ui.selNet) Sch.disconnectSel(); }
    else if (a === 'delnet') { if (view === 'sch' && Sch.ui.selNet) { const n = Sch.ui.selNet; Sch.select(null); Model.mutate(() => Model.removeNet(n)); } }
    else if (a === 'rot') { if (refs.length) V.rotate(); }
    else if (a === 'flip') { if (refs.length) { try { PcbView.flip(); } catch (e) { toast(e.message); } } }
    else if (a === 'lock') { const lock = !refs.every(r => Model.comp(r).pcb.locked); Model.mutate(() => { for (const r of refs) Pcb.placeFootprint(r, { lock }); }); toast(`${nParts(refs.length)} ${lock ? 'locked (Optimize and Auto-place keep them in place)' : 'unlocked'}`); }
    else if (a === 'edit') { if (refs[0]) editComponent(refs[0]); }
    else if (a === 'props') { const el = $('#props'); renderProps(); el.scrollIntoView({ block: 'start', behavior: 'smooth' }); el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); }
    else if (a === 'all') V.selectAll();
    else if (a === 'fit') view === 'sch' ? Sch.fit() : Pcb.fit();
  }
  function showCtx(e) {
    let m = document.getElementById('ctxMenu');
    if (!m) { m = document.createElement('div'); m.id = 'ctxMenu'; m.className = 'ctxmenu hidden'; document.body.appendChild(m); }
    const refs = SV().selected(), one = refs.length === 1 && Model.comp(refs[0]), at = view === 'sch' ? Object.assign({}, Sch.ui.mouse) : Object.assign({}, PcbView.ui.mouse);
    const it = (a, label, keyHint, dis) => `<button data-a="${a}"${dis ? ' disabled' : ''}><span>${label}</span><kbd>${keyHint || ''}</kbd></button>`;
    const items = [];
    if (refs.length) {
      items.push(`<div class="cm-h">${refs.length > 1 ? nParts(refs.length) : esc(refs[0] + ' · ' + (one.value || ''))}</div>`);
      items.push(it('cut', 'Cut', 'Ctrl+X'), it('copy', 'Copy', 'Ctrl+C'), it('paste', 'Paste', 'Ctrl+V', !clip), it('dup', 'Duplicate', 'Ctrl+D'), '<hr>');
      items.push(it('rot', 'Rotate 90°', 'R'));
      if (view === 'pcb') items.push(it('flip', 'Flip to other side', ''), it('lock', refs.every(r => Model.comp(r).pcb.locked) ? 'Unlock position' : 'Lock position', ''));
      items.push(it('del', 'Delete', 'Del'), '<hr>');
      if (one) items.push(it('props', 'Properties', ''), it('edit', one.type === 'part' ? 'Edit symbol & footprint…' : 'Make editable part…', ''));
    } else {
      if (view === 'sch' && Sch.ui.selNet) items.push(`<div class="cm-h">Net ${esc(Sch.ui.selNet)}</div>`, ...(Sch.ui.selPin ? [it('del', `Disconnect ${esc(Sch.ui.selPin)}`, 'Del')] : []), it('delnet', 'Delete whole net', Sch.ui.selPin ? '' : 'Del'), '<hr>');
      items.push(it('paste', 'Paste', 'Ctrl+V', !clip), it('all', 'Select all', 'Ctrl+A'), it('fit', 'Fit view', 'F'));
    }
    while (items[items.length - 1] === '<hr>') items.pop();
    m.innerHTML = items.join('');
    m.classList.remove('hidden');
    const w = m.offsetWidth, h = m.offsetHeight;
    m.style.left = Math.min(e.x, innerWidth - w - 6) + 'px'; m.style.top = Math.min(e.y, innerHeight - h - 6) + 'px';
    m.querySelectorAll('[data-a]').forEach(b => b.onclick = () => { hideCtx(); act(b.dataset.a, at); });
  }
  function hideCtx() { const m = document.getElementById('ctxMenu'); if (m) m.classList.add('hidden'); }

  // ---------- light / dark / system theme ----------
  const THEMES = { system: ['🖥', 'Theme: follows the system — click for Light'], light: ['☀', 'Theme: Light — click for Dark'], dark: ['🌙', 'Theme: Dark — click to follow the system'] };
  function applyTheme(mode) {
    const sys = window.matchMedia && matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    const d = mode === 'system' ? sys : mode, root = document.documentElement;
    root.setAttribute('data-theme', d); root.setAttribute('data-theme-mode', mode);
    try { localStorage.setItem('cp.theme', mode); } catch (e) { }
    $('#btnTheme').textContent = THEMES[mode][0]; $('#btnTheme').title = THEMES[mode][1];
    window.dispatchEvent(new Event('themechange'));
  }
  function initTheme() {
    let mode = 'light'; try { mode = localStorage.getItem('cp.theme') || 'light'; } catch (e) { }
    applyTheme(THEMES[mode] ? mode : 'system');
    $('#btnTheme').onclick = () => { const order = ['system', 'light', 'dark'], cur = document.documentElement.getAttribute('data-theme-mode') || 'system'; applyTheme(order[(order.indexOf(cur) + 1) % 3]); toast(THEMES[document.documentElement.getAttribute('data-theme-mode')][1].split(' — ')[0]); };
    if (window.matchMedia) matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => { if ((document.documentElement.getAttribute('data-theme-mode') || 'system') === 'system') applyTheme('system'); });
  }

  // ---------- autorouter in a Web Worker ----------
  let worker = null, stopRouter = null;
  function runRouter({ place = null, opt = {}, state, apply = true, progress, search = false } = {}) {
    if (worker) return Promise.reject(new Error('Another routing job is running.'));
    const snapshot = Model.snapshot();
    return new Promise((resolve, reject) => {
      let best = null;
      worker = new Worker('js/route-worker.js?v=202612011500');
      if (apply && !search) { $('#routeBusy').classList.remove('hidden'); $('#routeMsg').textContent = place ? 'Placing…' : 'Routing…'; }
      const end = () => {
        worker.terminate(); worker = null; stopRouter = null;
        if (apply && !search) $('#routeBusy').classList.add('hidden');
      };
      const commit = m => Model.mutate(() => {
        const S = Model.S;
        for (const [ref, pcb] of m.positions || []) {
          const c = Model.comp(ref);
          if (c) { if (pcb) c.pcb = pcb; else delete c.pcb; }
        }
        if (m.board) S.board = m.board;
        S.pcb = m.pcb;
      });
      const finish = (m, stopped = false) => {
        end();
        try {
          if (search) {
            if (!m) { resolve({ stopped }); return; }
            if (Model.snapshot() !== snapshot) throw new Error('The design changed during Place & Route. Run it again on the updated PCB.');
            if (m.search.improved) commit(m);
            resolve({ ...m.search, stopped });
          } else if (stopped) {
            if (!m) throw new Error('Routing cancelled');
            if (apply) commit(m);
            resolve({ routing: { stopped: true, unrouted: m.unrouted } });
          } else {
            if (apply && !m.placement?.restored) commit(m);
            resolve(apply ? { placement: m.placement, routing: m.routing } : m.pcb);
          }
        } catch (e) { reject(e); }
      };
      stopRouter = () => finish(best, true);
      worker.onmessage = e => {
        const m = e.data;
        if (m.type === 'best') { best = m; return; }
        if (m.type === 'progress') {
          if (search || !apply) { progress?.(m); return; }
          const time = m.budget ? ` · ${Math.round(m.elapsed)}/${Math.round(m.budget)} s` : '';
          $('#routeMsg').textContent = m.phase === 'ripup'
            ? `Rip-up & reroute · ${m.unrouted} unrouted · try ${m.iteration}${m.attempt > 1 ? ' · pass ' + m.attempt : ''}${time}`
            : `Routing ${m.net} (${(m.done ?? 0) + 1}/${m.total ?? '?'})${m.attempt > 1 ? ' · pass ' + m.attempt : ''}${time}`;
          return;
        }
        if (m.type === 'error') { end(); reject(new Error(m.message)); return; }
        finish(m);
      };
      worker.onerror = e => { end(); reject(new Error(e.message || 'Router crashed')); };
      worker.postMessage({ state: state || JSON.parse(snapshot), place, opt, search });
    });
  }

  async function placeAndRoute() {
    if (worker || aiPlacing) { toast('Wait for the current placement or routing job to finish.'); return; }
    if (!Model.S.board.w || !Pcb.placed().length || Pcb.pendingFootprints().length) {
      toast('Update from schematic and place the parts before using Place & Route.'); return;
    }
    const dialog = $('#placeRouteProgress'), stage = $('#placeRouteStage'), meter = $('#placeRouteMeter');
    const summary = $('#placeRouteBest'), started = Date.now();
    const elapsed = () => { $('#placeRouteElapsed').textContent = Math.floor((Date.now() - started) / 1000) + ' s'; };
    stage.textContent = 'Checking the current PCB…'; summary.textContent = ''; meter.removeAttribute('value');
    dialog.showModal();
    elapsed();
    const timer = setInterval(elapsed, 1000);
    try {
      const r = await runRouter({ search: true, progress: p => {
        meter.max = p.maxTrials; meter.value = p.trial;
        stage.textContent = p.stage === 'placing' ? 'Finding another legal placement…'
          : `Trial ${p.trial} of up to ${p.maxTrials} · ${p.ref ? 'routing with ' + p.ref + ' moved or rotated' : 'routing the current placement'}`;
        summary.textContent = `Best so far · ${p.best.routed}/${p.best.total} nets routed · ${p.best.errors} other DRC errors`;
      } });
      if (!r.stopped && !r.before.total) { toast('No routable nets on this PCB.'); return; }
      if (!r.improved) { toast(r.stopped ? 'Stopped. The original PCB was kept.' : `No better routing found in ${r.trials} trials. The original PCB was kept.`, 8000); return; }
      const { before, after } = r;
      toast(`${r.stopped ? 'Stopped · best result kept' : 'Place & Route complete'} · ${before.routed}/${before.total} → ${after.routed}/${after.total} nets routed · ${r.moved.length} parts moved or rotated · ${after.errors} other DRC errors · ${before.length} → ${after.length} mm of tracks · ${before.vias} → ${after.vias} vias`, 10000);
      if (view === 'pcb') showDrc();
    } catch (e) { toast(e.message, 8000); }
    finally { clearInterval(timer); dialog.close(); }
  }

  async function jlcBom() {
    toast('Matching JLCPCB parts for every value…', 20000);
    const r = await Engine.matchJlcpcb(false);
    download(fname('-BOM-JLCPCB.csv'), bomCsv(), 'text/csv');
    toast(`JLCPCB BOM: ${r.matched}/${r.total} parts have LCSC numbers${r.matched < r.total ? ' — the rest need a part chosen (connectors / custom ICs)' : ''}`, 7000);
  }
  const bomCsv = () => Exports.bomJlc(), cplCsv = () => Exports.cpl();

  // pick-and-place file in JLCPCB's CPL format: Gerber coordinates (origin bottom-left, mm), part centre = centre of its pads

  // ---------- one-click order at JLCPCB: DRC → Gerbers + BOM + CPL → quote page ----------
  // The tab is opened inside the click (popup blockers) and sent to JLCPCB once the files are saved.
  let orderAfter = false, orderTab = null;
  const JLC_QUOTE = 'https://cart.jlcpcb.com/quote';
  function closeOrderTab() { orderAfter = false; try { if (orderTab && !orderTab.closed) orderTab.close(); } catch (e) { } orderTab = null; }
  // Order: with JLCPCB API keys the board is uploaded and priced in CircuitPilot and ordered from there (JlcOrder);
  // otherwise (or "Website + assembly files") the files are saved and the JLCPCB quote page opens
  async function orderPcb() {
    if (!Model.S.board.w || !Pcb.placed().length) { toast('No PCB yet — Generate PCB first'); return; }
    if (typeof JlcOrder !== 'undefined' && await JlcOrder.available()) {
      const d = showDrc();
      if (d.errors && !confirm(`DRC: ${d.summary}. JLCPCB may reject a board with errors. Order anyway?`)) return;
      return JlcOrder.open();
    }
    return orderWebsite();
  }
  // Upload to JLCPCB without ordering: the Gerbers are uploaded and the JLCPCB quote page opens with the board loaded,
  // to order on the website (needs JLCPCB API keys — desktop; otherwise the files are saved and the quote page opens)
  async function uploadPcb() {
    if (!Model.S.board.w || !Pcb.placed().length) { toast('No PCB yet — Generate PCB first'); return; }
    const d = showDrc();
    if (d.errors && !confirm(`DRC: ${d.summary}. JLCPCB may reject a board with errors. Upload anyway?`)) return;
    const tab = window.open('', '_blank');   // inside the click, before any await (popup blockers)
    try { tab.opener = null; tab.document.title = 'Uploading to JLCPCB…'; tab.document.body.innerHTML = '<p style="font:16px system-ui;padding:2em">Uploading your Gerbers to JLCPCB… the quote page opens here in a moment.</p>'; } catch (e) { }
    if (typeof JlcOrder === 'undefined' || !await JlcOrder.available()) { try { tab.close(); } catch (e) { } toast('Uploading straight to JLCPCB needs JLCPCB API keys (desktop version) — saving the files and opening the quote page instead', 8000); return orderWebsite(); }
    toast('Uploading the Gerbers to JLCPCB…', 15000);
    return JlcOrder.uploadToSite(tab);
  }
  async function orderWebsite() {
    if (!Model.S.board.w || !Pcb.placed().length) { toast('No PCB yet — Generate PCB first'); return; }
    closeOrderTab();
    orderTab = window.open('', '_blank');
    try { orderTab.opener = null; orderTab.document.title = 'Preparing JLCPCB order…'; orderTab.document.body.innerHTML = '<p style="font:16px system-ui;padding:2em">Preparing your Gerber, BOM and pick-and-place files in CircuitPilot… this tab opens the JLCPCB quote page when they are saved.</p>'; } catch (e) { }
    orderAfter = true;
    toast('Matching JLCPCB parts for the assembly BOM…', 20000);
    try { await Engine.matchJlcpcb(false); } catch (e) { }
    if (!orderAfter) return;
    gerberCheck();
    if (orderAfter && !$('#gerberModal').classList.contains('hidden')) toast('Fix or accept the DRC items, then Download — the JLCPCB page opens after the files are saved', 8000);
  }
  function orderFinish() {
    orderAfter = false;
    const asm = Model.S.components.some(c => c.lcsc || c.lcscPart);
    if (asm) { download(fname('-BOM-JLCPCB.csv'), bomCsv(), 'text/csv'); download(fname('-CPL-JLCPCB.csv'), cplCsv(), 'text/csv'); }
    if (orderTab && !orderTab.closed) orderTab.location.href = JLC_QUOTE; else window.open(JLC_QUOTE, '_blank', 'noopener');
    orderTab = null;
    const b = Model.S.board;
    toast(`Files saved to Downloads. On JLCPCB click “Add gerber file” and choose ${fname('-gerbers.zip')} (board ${b.w}×${b.h} mm, layers detected automatically).${asm ? ' For assembly turn on “PCB Assembly” and upload the BOM and CPL .csv files — check part rotations in the preview.' : ''}`, 20000);
  }

  const placementMessage = (placement, success) => {
    if (placement?.fits === false) return placement.hint || 'Some components need more room.';
    if (placement?.restored) return placement.hint || success;
    if (!placement?.grown_from) return success;
    const { w, h } = placement.board;
    return `Board enlarged from ${placement.grown_from.join(' × ')} to ${w} × ${h} mm · ${success}`;
  };
  // AI placement: the copilot plans the floor plan with place_footprints, then routes and fixes what is left
  // AI place: ONE model request (compact parts + nets list → JSON floor plan), then legalise + short polish + route.
  // Much faster than a tool-calling conversation, and works with small / local models.
  let aiPlacing = false, aiPlaceCtl = null;
  // pull {"placements":[…]} out of a model reply (reasoning text, code fences or braces before it are ignored)
  function parsePlan(text) {
    const t = String(text || '').replace(/<think>[\s\S]*?<\/think>/g, '');
    for (let i = t.lastIndexOf('"placements"'); i >= 0; i = t.lastIndexOf('"placements"', i - 1)) {
      const s = t.lastIndexOf('{', i); if (s < 0) break;
      let depth = 0, end = -1, str = false;
      for (let k = s; k < t.length; k++) { const ch = t[k]; if (ch === '"' && t[k - 1] !== '\\') str = !str; if (str) continue; if (ch === '{') depth++; else if (ch === '}' && !--depth) { end = k; break; } }
      if (end > s) { try { return JSON.parse(t.slice(s, end + 1)); } catch (e) { } }
      if (i === 0) break;
    }
    const a = t.match(/\[\s*\{[\s\S]*?\}\s*\]/g);
    if (a) for (const x of a.reverse()) { try { const v = JSON.parse(x); if (Array.isArray(v) && v.length && v[0].ref) return { placements: v }; } catch (e) { } }
    return null;
  }
  async function aiPlace() {
    const S = Model.S;
    if (!S.components.length) { toast('Add parts first'); return; }
    if (aiPlacing) { toast('AI place is already running — see the progress bar (Stop to cancel)'); return; }
    const report = msg => { AI.note(msg, '✦ AI place'); renderChat(); };
    const quick = why => {
      report(`**AI place → quick place instead.** ${why}`);
      const place = S.board.w > 0 ? { w: S.board.w, h: S.board.h } : { fit: true };
      return runRouter({ place: { ...place, grow_to_fit: true }, opt: { noRoute: true } }).then(({ placement }) => {
        Pcb.fit();
        toast(placementMessage(placement, 'Placed with quick place — press Route'), placement.fits === false ? 12000 : 6000);
      });
    };
    if (!AI.modelReady()) return quick('No AI model is set up in this browser (⚙ Settings → API key / model). Settings are stored per browser, so a phone or another browser needs its own.');
    aiPlacing = true; showView('pcb');
    const ctl = new AbortController(), t0 = Date.now(), model = AI.currentModel().label;
    aiPlaceCtl = ctl;
    const busy = $('#routeBusy'), msgEl = $('#routeMsg');
    busy.classList.remove('hidden');
    const tick = setInterval(() => { msgEl.textContent = `✦ AI is planning the layout · ${model} · ${Math.round((Date.now() - t0) / 1000)} s`; }, 500);
    let text = '';
    try {
      if (!(S.board.w > 0) || !Pcb.placed().length) { clearInterval(tick); await runRouter({ place: { fit: true }, opt: { noRoute: true } }); busy.classList.remove('hidden'); }
      const lay = await Engine.exec('get_pcb_layout', { pins: false, fields: ['value', 'type', 'size', 'edge'] });
      const idx = Model.pinIndex(), nets = {};
      for (const [n, keys] of Object.entries(Model.S.nets)) { const refs = [...new Set(keys.map(k => k.split('.')[0]))]; if (refs.length >= 2) nets[n] = refs; }
      const parts = lay.footprints.map(f => `${f.ref} | ${f.value} | ${f.type} | ${f.size[0]}x${f.size[1]} mm | ${Pcb.padsOf(Model.comp(f.ref), idx).length} pins${f.edge ? ' | CONNECTOR: must sit on a board edge' : ''}`).join('\n');
      const prompt = `Board: ${lay.board.w} x ${lay.board.h} mm, origin top-left, x right, y down. Keep every part fully inside, 1 mm from the edges, 0.5 mm apart.\n\nParts (ref | value | type | size | pins):\n${parts}\n\nNets (which parts connect):\n${Object.entries(nets).map(([n, r]) => `${n}: ${r.join(' ')}`).join('\n')}\n\n` +
        `Plan the placement like an experienced PCB layout engineer so routing is short and easy:\n- connectors on a board edge (give "edge": left|right|top|bottom), USB / power input together with the regulator\n- the biggest IC / module near the centre\n- each decoupling capacitor right next to the IC it serves (within ~2 mm)\n- crystals next to the MCU clock pins, LEDs with their resistors, buttons with their pull-ups\n- parts that share nets close together, grouped by function along the signal flow\n` +
        `Reply with JSON only, no explanation: {"placements":[{"ref":"U1","x":20,"y":15,"rot":0},{"ref":"J1","x":2,"y":15,"rot":90,"edge":"left"}]} — x, y = part centre in mm, rot 0|90|180|270. Include every part.`;
      const noThink = /qwen|deepseek-r|qwq/i.test(AI.settings.model) ? '\n/no_think' : '';
      text = await AI.complete('You are an expert PCB layout engineer. You answer with JSON only.', prompt + noThink, { json: true, maxTokens: 8192, signal: ctl.signal });
      window.__lastAiPlace = text;
      const plan = parsePlan(text);
      const list = plan && Array.isArray(plan.placements) ? plan.placements.filter(p => p && Model.comp(p.ref) && isFinite(+p.x) && isFinite(+p.y)) : [];
      if (list.length < Math.max(1, lay.footprints.length * 0.6)) throw Object.assign(new Error(`The model's reply had no usable placement (${list.length} of ${lay.footprints.length} parts).`), { unusable: true });
      for (const p of list) { p.x = +p.x; p.y = +p.y; p.rot = [0, 90, 180, 270].includes(+p.rot) ? +p.rot : 0; if (!['left', 'right', 'top', 'bottom'].includes(p.edge)) delete p.edge; }
      const r = await Engine.exec('place_footprints', { placements: list, refine: true, move_others: true });
      const secs = Math.round((Date.now() - t0) / 1000);
      clearInterval(tick);
      const rr = await runRouter({ opt: {} }); Pcb.fit();
      const ro = rr && rr.routing;
      report(`**AI place** with ${model} (${secs} s): placed ${r.placed} parts${list.length < lay.footprints.length ? ` (${lay.footprints.length - list.length} missing from the reply were kept)` : ''}${r.problems && r.problems.length ? `, ${r.problems.length} placement problems left` : ''}, polished, then routed${ro ? `: **${ro.routed}/${ro.total} nets**${ro.failed && ro.failed.length ? ` — unrouted: ${ro.failed.join(', ')}` : ''}` : ''}.`);
      toast(ro ? `✦ AI place + route: ${ro.routed}/${ro.total} nets` : 'AI place done', 8000);
      showDrc();
    } catch (e) {
      const why = ctl.signal.aborted ? 'Stopped.' : e.unusable ? e.message + (text ? ` Reply started with: \`${text.replace(/\s+/g, ' ').slice(0, 160)}…\`` : '') : 'The model request failed: ' + e.message;
      clearInterval(tick); busy.classList.add('hidden');
      if (ctl.signal.aborted) report('**AI place** stopped.'); else await quick(why).catch(() => { });
    } finally { clearInterval(tick); aiPlacing = false; aiPlaceCtl = null; if (!worker) busy.classList.add('hidden'); }
  }

  // Apply schematic changes and place new footprints in free board space.
  function updateFromSchematic() {
    if (worker) { toast('Wait for routing to finish'); return; }
    showView('pcb');
    let r;
    try { r = Model.mutate(() => Pcb.syncFromSchematic()); }
    catch (e) { toast(e.message); return; }
    Pcb.ui.drc = null;
    if (r.added.length || r.moved.length) Pcb.fit();
    const what = [r.added.length && 'placed ' + r.added.join(', '),
      r.placed_on_bottom.length && 'bottom side: ' + r.placed_on_bottom.join(', '),
      r.moved.length && 'moved ' + r.moved.join(', '),
      r.removed_copper && 'removed outdated copper'].filter(Boolean);
    const warn = [r.no_room.length && 'no free space for ' + r.no_room.join(', '),
      r.no_footprint.length && 'missing footprints: ' + r.no_footprint.join(', ')].filter(Boolean);
    const st = Pcb.status();
    toast(['Updated from schematic', ...what, ...warn, st.routed + '/' + st.nets + ' nets routed'].join(' · '),
      warn.length || r.added.length ? 12000 : 6000);
    return r;
  }

  // ---------- Gerber export: DRC first, then download or fix ----------
  function gerberDownload() {
    // the revision these Gerbers carry (printed on the board with the board code; a new one when the design changed)
    let fr = null; try { Model.mutate(() => { fr = Pcb.fabRelease({ via: 'Gerber export' }); }); } catch (e) { }
    download(fname((fr ? '-' + fr.label.replace(/\s+/g, '_') : '') + '-gerbers.zip'), makeZip(Pcb.gerbers()));
    $('#gerberModal').classList.add('hidden');
    toast('Gerbers, drill, paste & silkscreen exported — upload the zip to your PCB fab. ' + (fr ? `Printed on the board: ${fr.label}${fr.new ? (fr.previous ? ' (new revision — the design changed since R' + fr.previous + ')' : ' (first revision)') : ' (same design as before)'}. ` : '') + Pcb.viaSummary(), 14000);
    if (orderAfter) orderFinish();
  }
  function gerberCheck() {
    const S = Model.S;
    if (!S.board.w || !Pcb.placed().length) { closeOrderTab(); toast('No PCB yet — Generate PCB first'); return; }
    const d = showDrc(), v = d.violations;
    if (!v.length) { const o = orderAfter; gerberDownload(); if (!o) toast('✓ DRC passed — Gerbers exported'); return; }
    $('#gbSummary').innerHTML = `<p><b class="${d.errors ? 'bad' : 'warn'}">${esc(d.summary)}</b> — ${d.errors ? 'the board has errors that a fab may reject or that would make it not work.' : 'only warnings; the board can be manufactured.'}</p><p class="muted small">Click an item to see it on the board.</p>`;
    $('#gbList').innerHTML = v.map((x, i) => `<li class="${x.severity === 'error' ? 'error' : 'warn'}" data-v="${i}">${esc(x.msg)}</li>`).join('');
    $('#gbList').querySelectorAll('[data-v]').forEach(li => li.onclick = () => { const x = v[+li.dataset.v]; $('#gerberModal').classList.add('hidden'); showView('pcb'); showDrc(); if (x.x != null) Pcb.vp.fit([x.x - 3, x.y - 3, x.x + 3, x.y + 3], 1); });
    $('#gbDownload').textContent = d.errors ? 'Download anyway' : 'Download';
    $('#gerberModal').classList.remove('hidden');
  }
  function initGerberCheck() {
    $('#gbClose').onclick = () => { closeOrderTab(); $('#gerberModal').classList.add('hidden'); };
    $('#gbDownload').onclick = gerberDownload;
    $('#gbFix').onclick = () => { closeOrderTab(); $('#gerberModal').classList.add('hidden'); showView('pcb'); showDrc(true); };
    $('#gbRoute').onclick = async () => { $('#gerberModal').classList.add('hidden'); try { await runRouter({ opt: {} }); } catch (e) { toast(e.message); } gerberCheck(); };
  }

  // ---------- design rules + DRC ----------
  let rDraft = null;
  function openRules() {
    rDraft = JSON.parse(JSON.stringify(Pcb.rules()));
    { const pm = Pcb.planeMap(Object.assign({}, rDraft, { layers: 4 })); rDraft.planeIn1 = pm.In1 || ''; rDraft.planeIn2 = pm.In2 || ''; }
    $('#rPreset').innerHTML = Object.entries(Pcb.RULE_PRESETS).filter(([k])=>k!=='pcb_blank_cnc' || Model.S.board.stock)
      .map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('');
    const L = Pcb.pcbList(); $('#rPcbName').textContent = L.length > 1 ? '— ' + L[Pcb.activePcb()].name + ' (each PCB has its own)' : '';
    $('#rAllWrap').classList.toggle('hidden', L.length < 2); $('#rAllPcbs').checked = false;
    fillRules(); $('#rulesModal').classList.remove('hidden');
  }
  function fillRules() {
    $('#rPreset').value = rDraft.preset;
    $$('#rulesModal [data-r]').forEach(el => { const v = rDraft[el.dataset.r]; if (el.type === 'checkbox') el.checked = !!v; else el.value = v == null ? '' : v; });
    $('#rNets').innerHTML = Object.entries(rDraft.netWidths).map(([n, w]) => `<div class="nr"><b>${esc(n)}</b><span>${w} mm</span><button data-rm="${esc(n)}" class="danger">✕</button></div>`).join('') || (rDraft.powerWider ? '<div class="muted small">No per-net widths — power/GND nets use the power width.</div>' : '<div class="muted small">No per-net widths — every net uses the trace width.</div>');
    $('#rNetSel').innerHTML = Object.keys(Model.S.nets).sort().map(n => `<option>${esc(n)}</option>`).join('');
    const w = Pcb.ruleWarnings(rDraft); $('#rWarn').innerHTML = w.map(x => '⚠ ' + esc(x)).join('<br>');
  }
  function readRules() {
    $$('#rulesModal [data-r]').forEach(el => { const k = el.dataset.r; if (el.type === 'checkbox') rDraft[k] = el.checked; else if (el.dataset.kind === 'text') rDraft[k] = el.value.trim(); else if (el.value !== '') rDraft[k] = el.tagName === 'SELECT' && isNaN(+el.value) ? el.value : +el.value; });
  }
  async function saveRules(route) {
    readRules();
    const u = Object.assign({}, rDraft), cur = Pcb.rules();
    const removed = Object.keys(cur.netWidths).filter(n => !(n in rDraft.netWidths));
    u.netWidths = Object.assign({}, rDraft.netWidths); removed.forEach(n => u.netWidths[n] = 0);
    try {
      const all = $('#rAllPcbs').checked && Pcb.pcbList().length > 1;
      const r = Model.mutate(() => { Model.S.rules = { preset: rDraft.preset, netWidths: Model.S.rules && Model.S.rules.netWidths || {} }; const x = Pcb.setRules(u); if (all) Pcb.setRulesAll(u); return x; });
      $('#rulesModal').classList.add('hidden');
      toast(r.warnings.length ? '⚠ ' + r.warnings[0] : all ? 'Design rules saved on every PCB' : 'Design rules saved' + (r.pcb ? ' for ' + r.pcb : ''));
      if (route) { showView('pcb'); $('#btnRoute').click(); }
    } catch (e) { $('#rWarn').textContent = e.message; }
  }
  function initRules() {
    $('#rulesClose').onclick = $('#rulesCancel').onclick = () => $('#rulesModal').classList.add('hidden');
    // a preset sets the sizes; the other settings (track corners, via-in-pad, warnings …) stay as they are
    $('#rPreset').onchange = e => { readRules(); rDraft = Object.assign({}, rDraft, Pcb.RULE_PRESETS[e.target.value].values, { preset: e.target.value }); fillRules(); };
    $('#rulesModal').addEventListener('change', e => {
      const k = e.target.dataset && e.target.dataset.r;
      if (k === 'viaInPad' && e.target.checked) $('#rulesModal [data-r="noViaInPad"]').checked = false;
      if (k === 'noViaInPad' && e.target.checked) $('#rulesModal [data-r="viaInPad"]').checked = false;
    });
    $('#rulesModal').addEventListener('input', e => { if (e.target.dataset.r) { readRules(); $('#rWarn').innerHTML = Pcb.ruleWarnings(rDraft).map(x => '⚠ ' + esc(x)).join('<br>'); } });
    $('#rNets').onclick = e => { const b = e.target.closest('[data-rm]'); if (b) { readRules(); delete rDraft.netWidths[b.dataset.rm]; fillRules(); } };
    $('#rNetAdd').onclick = () => { readRules(); const n = $('#rNetSel').value, w = +$('#rNetW').value; if (n && w > 0) { rDraft.netWidths[n] = w; $('#rNetW').value = ''; fillRules(); } };
    $('#rulesSave').onclick = () => saveRules(false); $('#rulesRoute').onclick = () => saveRules(true);
  }
  function showDrc(goto) {
    const d = Pcb.drc({ as: Pcb.ui.drcAs }); Pcb.ui.drc = d; Pcb.ui.drcFocus = null;
    if (goto && view !== 'pcb') showView('pcb'); else Pcb.render();
    renderStatus();
    const items = d.violations;
    $('#props').innerHTML = `<div class="ph">Design rule check · <span class="${d.errors ? 'bad' : d.warnings ? 'warn' : 'good'}">${esc(d.summary || '')}</span></div>
      <div class="muted small">Rules: ${esc(Pcb.RULE_PRESETS[Pcb.rules().preset] ? Pcb.RULE_PRESETS[Pcb.rules().preset].label : 'custom')}</div>
      <div class="seg small" style="margin:4px 0" title="Compare with the EasyEDA Pro preset’s supported spacing, width and via limits"><button data-drcas="" class="${Pcb.ui.drcAs ? '' : 'on'}">This board's rules</button><button data-drcas="easyeda" class="${Pcb.ui.drcAs ? 'on' : ''}">As EasyEDA Pro checks</button></div>` +
      (items.length ? '<ul class="erc drc">' + items.map((v, i) => `<li class="${v.severity === 'error' ? 'error' : 'warn'}" data-v="${i}">${esc(v.msg)}</li>`).join('') + '</ul>' : '<div class="good">✓ No violations</div>');
    $('#props').querySelectorAll('[data-v]').forEach(li => li.onclick = () => gotoDrc(+li.dataset.v));
    $('#props').querySelectorAll('[data-drcas]').forEach(b => b.onclick = () => { Pcb.ui.drcAs = b.dataset.drcas || undefined; showDrc(); });
    return d;
  }
  // zoom to a DRC problem and mark it (ring on the board, row in the list); a net that is not routed: its pads
  function gotoDrc(i) {
    const d = Pcb.ui.drc, v = d && d.violations[i]; if (!v) return;
    if (view !== 'pcb') showView('pcb');
    $$('#props [data-v]').forEach(li => li.classList.toggle('on', +li.dataset.v === i));
    const li = $(`#props [data-v="${i}"]`); if (li) li.scrollIntoView({ block: 'nearest' });
    Pcb.ui.drcFocus = i; Pcb.ui.hlNet = null;
    if (v.x != null) { Pcb.vp.fit([v.x - 2, v.y - 2, v.x + 2, v.y + 2], 1); Pcb.render(); return; }
    const net = v.type === 'unrouted' && (v.msg.match(/^Net (\S+) is not routed/) || [])[1];
    const ps = net ? Pcb.placed().flatMap(c => Pcb.padsOf(c, Model.pinIndex())).filter(p => p.net === net) : [];
    if (ps.length) {
      Pcb.ui.hlNet = net; Pcb.render();
      Pcb.vp.fit([Math.min(...ps.map(p => p.x)) - 1, Math.min(...ps.map(p => p.y)) - 1, Math.max(...ps.map(p => p.x)) + 1, Math.max(...ps.map(p => p.y)) + 1], 1);
      toast(`${net} highlighted: its pads and the missing connections (ratsnest lines)`, 5000);
    } else { Pcb.render(); toast('This problem has no place on the board', 4000); }
  }

  // ---------- project knowledge folder ----------
  function knowState() {
    const k = Model.S.knowledge; $('#btnKnow').classList.toggle('on', !!(k && k.path));
    $('#btnKnow').title = k && k.path ? 'Knowledge folder: ' + k.path : 'Project knowledge folder: docs & guides the AI follows';
  }
  async function showKnowFiles() {
    const k = Model.S.knowledge; $('#knowPath').value = (k && k.path) || '';
    if (!k || !k.path) { $('#knowInfo').textContent = 'No folder set for this project.'; $('#knowFiles').innerHTML = ''; return; }
    $('#knowInfo').textContent = 'Reading folder…';
    try {
      const j = await Engine.api('/api/knowledge/list?' + new URLSearchParams({ path: k.path }));
      const d = await Engine.knowledgeDigest(true);
      $('#knowInfo').innerHTML = `${j.files.length} documents in <b>${esc(j.folder)}</b> · ${(d.included_chars || 0).toLocaleString()} chars go straight into the AI context, the rest is searchable.`;
      $('#knowFiles').innerHTML = j.files.map(f => `<div class="kf"><span>${esc(f.file)}</span><span class="muted">${f.chars.toLocaleString()} chars</span></div>`).join('') || '<div class="muted">No readable documents found.</div>';
    } catch (e) { $('#knowInfo').innerHTML = `<span class="bad">${esc(e.message)}</span>`; $('#knowFiles').innerHTML = ''; }
  }
  function initKnowledge() {
    $('#btnKnow').onclick = () => { $('#knowModal').classList.remove('hidden'); showKnowFiles(); };
    $('#knowClose').onclick = () => $('#knowModal').classList.add('hidden');
    $('#knowSet').onclick = async () => {
      try { await Engine.exec('set_knowledge_folder', { path: $('#knowPath').value }); knowState(); showKnowFiles(); }
      catch (e) { $('#knowInfo').innerHTML = `<span class="bad">${esc(e.message)}</span>`; }
    };
    $('#knowClear').onclick = async () => { await Engine.exec('set_knowledge_folder', { path: '' }); knowState(); showKnowFiles(); };
    Model.subscribe(knowState); knowState();
  }

  // ---------- chat ----------
  function md(src) {
    const lines = String(src || '').split('\n'), out = [];
    const inline = s => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[^*\w])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>');
    const cells = l => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
    let i = 0;
    while (i < lines.length) {
      const l = lines[i]; let m;
      if (/^```/.test(l)) { const buf = []; i++; while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]); i++; out.push('<pre><code>' + esc(buf.join('\n')) + '</code></pre>'); continue; }
      if (/^\s*\|.*\|\s*$/.test(l) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
        const head = cells(l); i += 2; const rows = [];
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
        out.push('<div class="tw"><table><tr>' + head.map(h => '<th>' + inline(h) + '</th>').join('') + '</tr>' + rows.map(r => '<tr>' + r.map(c => '<td>' + inline(c) + '</td>').join('') + '</tr>').join('') + '</table></div>');
        continue;
      }
      if ((m = /^(#{1,4})\s+(.*)/.exec(l))) { out.push(`<h${Math.min(6, m[1].length + 2)}>${inline(m[2])}</h${Math.min(6, m[1].length + 2)}>`); i++; continue; }
      if (/^\s*([-*]|\d+\.)\s+/.test(l)) {
        const ord = /^\s*\d+\./.test(l), items = [];
        while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*([-*]|\d+\.)\s+/, ''));
        out.push(`<${ord ? 'ol' : 'ul'}>` + items.map(x => '<li>' + inline(x) + '</li>').join('') + `</${ord ? 'ol' : 'ul'}>`); continue;
      }
      if (!l.trim()) { i++; continue; }
      const para = [];
      while (i < lines.length && lines[i].trim() && !/^(```|#{1,4}\s|\s*([-*]|\d+\.)\s+|\s*\|)/.test(lines[i])) para.push(lines[i++]);
      if (!para.length) para.push(lines[i++]);
      out.push('<p>' + para.map(inline).join('<br>') + '</p>');
    }
    return out.join('');
  }
  const SUGGEST = [
    'Design a 555 astable LED blinker at ~1 Hz powered from a 9V battery, then make the PCB',
    'Build a 5V regulated supply from a 12V input with an LM7805, input/output caps and a power LED',
    'Create a non-inverting op-amp amplifier with gain 10 using a TL071 on ±12V',
    'NPN transistor switch driving a 12V relay coil from a 3.3V GPIO, with flyback diode',
  ];
  // clipboard: the async API needs a secure context (https / localhost); a LAN http page falls back to execCommand
  function copyText(t) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(t);
    return new Promise((ok, no) => { const a = document.createElement('textarea'); a.value = t; a.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(a); a.select(); const r = document.execCommand('copy'); a.remove(); r ? ok() : no(); });
  }
  // text the user has selected outside the drawing views (chat, panels, logs) — the browser's copy / right-click menu handle it
  function textSelected(target) {
    const s = window.getSelection && window.getSelection();
    if (!s || s.isCollapsed || !s.toString().trim()) return false;
    const n = s.anchorNode && (s.anchorNode.nodeType === 1 ? s.anchorNode : s.anchorNode.parentElement);
    return !(n && n.closest('#views, svg, canvas')) && !(target && target.closest && target.closest('#views, svg, canvas'));
  }
  function renderChat() {
    const H = AI.history, out = [];
    if (!H.length) {
      out.push(`<div class="welcome"><div class="wt">What should we build?</div><div class="muted">The copilot places parts, wires the schematic, checks ERC and routes the PCB. ${AI.modelReady() ? 'Choose a mode and describe your circuit.' : 'First connect an AI model. A free Google Gemini or Ollama Cloud key takes about a minute.'}</div>` +
        (AI.modelReady() ? '' : '<button class="primary connect-cta" data-connect>🔑 Connect an AI model</button>') +
        SUGGEST.map(s => `<button class="sugg">${esc(s)}</button>`).join('') + '</div>');
    }
    const results = {};
    for (const m of H) if (m.role === 'tool') for (const r of m.results) results[r.id] = r;
    H.forEach((m, i) => {
      if (m.summary) { out.push(`<div class="msg summary"><details><summary>🗜 Earlier conversation compressed${m.compressed ? ` (${m.compressed} message${m.compressed > 1 ? 's' : ''})` : ''}${m.saved ? ` — about ${fmtTok(m.saved)} tokens freed` : ''}. Show summary</summary><div class="md">${md(m.text)}</div></details></div>`); return; }
      if (m.summaryAck) return;
      const atts = (m.files || []).map(f => f.kind === 'image' && f.data ? `<img src="data:${f.mime};base64,${f.data}" alt="${esc(f.name)}" title="${esc(f.name)} (click to enlarge)" class="thumb">` : `<span class="att">${fileIcon(f)} <span class="an">${esc(f.name)}</span></span>`).join('');
      if (m.role === 'user') out.push(`<div class="msg user">${m.text ? `<div class="bub">${esc(m.text).replace(/\n/g, '<br>')}</div>` : ''}${atts ? `<div class="atts">${atts}</div>` : ''}<div class="meta">${m.during ? '<span class="muted small">sent while it was working · </span>' : ''}${m.mode ? `<span class="mtag ${m.mode}">${m.mode}</span>` : ''}${m.checkpoint ? `<button class="restore" data-i="${i}" title="Restore the design to how it was before this message">↺ restore checkpoint</button>` : ''}</div></div>`);
      else if (m.role === 'assistant') {
        let h = '';
        if (m.reasoning) h += `<details class="think"><summary>💭 Thinking <span class="muted">(${m.reasoning.split(/\s+/).length} words)</span></summary><div class="think-body">${esc(m.reasoning)}</div></details>`;
        if (m.text) h += `<div class="md">${md(m.text)}</div>`;
        for (const t of m.toolCalls || []) {
          const r = results[t.id];
          h += `<details class="tool ${r ? (r.error ? 'err' : 'ok') : 'run'}"><summary><span class="dot"></span>${esc(t.name)} <span class="muted">${esc(toolHint(t))}</span></summary><pre>${esc(JSON.stringify(t.input, null, 1))}</pre>${r ? `<pre class="res">${esc(r.content.slice(0, 4000))}</pre>` : ''}<div class="copy-row"><button class="copy" data-copy="in" data-i="${i}" data-id="${esc(t.id)}" title="Copy what the AI sent to the tool">⧉ Copy input</button>${r ? `<button class="copy" data-copy="out" data-i="${i}" data-id="${esc(t.id)}" title="Copy the full tool result">⧉ Copy result</button>` : ''}</div></details>` + (r && r.image ? `<img class="shot" alt="Screenshot the AI looked at" src="data:${r.image.mime};base64,${r.image.data}">` : '');
        }
        const next = H[i + 1];
        if (m.mode === 'plan' && !(m.toolCalls || []).length && (!next || next.role === 'user') && !running) h += '<button class="exec">▶ Execute plan</button>';
        if (m.canContinue && !next && !running) h += `<button class="cont" data-why="${esc(m.canContinue)}" title="Let the AI go on from here">▶ Continue</button>`;
        out.push(`<div class="msg ai">${h}<div class="meta">${esc(m.model || '')}${m.text ? ` <button class="copy" data-copy="msg" data-i="${i}" title="Copy this answer">⧉ Copy</button>` : ''}</div></div>`);
      }
    });
    if (infoMsg) out.push(`<div class="msg info"><span class="spin"></span> ${esc(infoMsg)}</div>`);
    else if (running) out.push(`<div class="msg ai live" id="liveMsg">${liveHtml()}</div>`);
    for (const q of (running && AI.queued) || []) out.push(`<div class="msg user queued"><div class="bub">${esc(q).replace(/\n/g, '<br>')}</div><div class="meta"><span class="muted small">⏳ waiting — the AI reads this before its next step</span></div></div>`);
    if (lastError) out.push(`<div class="msg err">${esc(lastError)}${H.length && !running ? ' <button class="cont" data-why="error" title="Send it again from where it stopped">▶ Continue</button>' : ''}</div>`);
    const chat = $('#chat'); chat.innerHTML = out.join(''); chat.scrollTop = chat.scrollHeight;
    updateCtx();
  }
  // what the AI is doing right now: reading the conversation, thinking, writing, or running a tool (with a timer)
  function liveHtml() {
    const L = AI.live;
    if (!L) return '<div class="typing"><span></span><span></span><span></span></div>';
    const s = Math.max(0, Math.round((Date.now() - L.since) / 1000));
    if (L.phase === 'tool') return `<div class="live-status"><span class="spin"></span> Running <b>${esc(L.name)}</b> <span class="muted">${esc(toolHint({ name: L.name, input: L.input || {} }))}</span> · ${s} s${L.name === 'get_part' || L.name === 'search_parts' ? ' <span class="muted">(parts library on the internet)</span>' : /generate_pcb|route_pcb|reroute/.test(L.name) ? ' <span class="muted">(placing / routing)</span>' : ''}</div>`;
    let h = '';
    if (L.reasoning) h += `<details class="think" open><summary>💭 Thinking…</summary><div class="think-body">${esc(L.reasoning.slice(-4000))}</div></details>`;
    if (L.text) h += `<div class="md">${md(L.text)}</div>`;
    for (const t of L.tools || []) if (t.name) h += `<div class="tool run live-tool"><span class="dot"></span>${esc(t.name)} <span class="muted">${esc(String(t.args || '').slice(-200))}</span></div>`;
    const what = (L.tools || []).some(t => t.name) ? 'writing a tool call' : L.text ? 'writing' : L.reasoning ? 'thinking' : `reading the conversation (${fmtTok(L.tokens || 0)} tokens)`;
    const speed = L.tokensPerSecond > 0 && Date.now() - L.lastOutput < 2500
      ? ` · <span title="${L.speedEstimated ? 'Estimated from streamed output' : 'Generation speed reported by the model server'}">${L.speedEstimated ? '≈' : ''}${L.tokensPerSecond.toFixed(1)} tok/s</span>` : '';
    return h + `<div class="live-status"><span class="spin"></span> ${esc(L.model || 'The model')} is ${what} · ${s} s${speed}</div>`;
  }
  let liveRaf = 0;
  function updateLive() {
    if (liveRaf) return;
    liveRaf = setTimeout(() => {   // a timer, not requestAnimationFrame: it keeps counting when the window is in the background
      liveRaf = 0;
      const el = $('#liveMsg'); if (!el) return;
      const chat = $('#chat'), atEnd = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 80;
      el.innerHTML = liveHtml();
      const tb = el.querySelector('.think-body'); if (tb) tb.scrollTop = tb.scrollHeight;
      if (atEnd) chat.scrollTop = chat.scrollHeight;
    }, 60);
  }
  setInterval(() => { if (running) updateLive(); }, 1000);   // the seconds counter

  // ---------- chat extras: attachments, web toggle, folder, context meter ----------
  let pendingFiles = [], infoMsg = null;
  const fmtTok = n => n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + 'M' : n >= 1000 ? Math.round(n / 1000) + 'k' : String(n);
  const fileIcon = f => f.kind === 'image' ? '🖼' : f.kind === 'pdf' ? '📄' : '📝';
  function updateCtx() {
    const c = AI.contextInfo(), fill = $('#ctxFill'); if (!fill) return;
    fill.style.width = c.pct + '%'; fill.className = 'ctx-fill' + (c.pct >= 80 ? ' high' : c.pct >= 60 ? ' mid' : '');
    $('#ctxText').textContent = `${fmtTok(c.used)} / ${fmtTok(c.window)} · ${100 - c.pct}% left`;
    $('#autoCompress').checked = c.auto;
    $('#btnCompress').disabled = running || AI.history.filter(m => m.role === 'user' && !m.summary).length < 1 || AI.history.length < 2;
    $('#btnWeb').classList.toggle('on', AI.settings.webAccess !== false);
    $('#btnWeb').title = AI.settings.webAccess !== false ? 'Web search is ON — the AI can search the internet and read pages (click to turn off)' : 'Web search is OFF (click to turn on)';
    const k = Model.S.knowledge, on = !!(k && k.path);
    $('#btnFolder').classList.toggle('on', on);
    $('#btnFolder').textContent = on ? '📁 ' + k.path.split(/[\\/]/).filter(Boolean).pop() : '📁 Folder';
    $('#btnFolder').title = on ? 'AI folder: ' + k.path + ' (click to change)' : 'Point the AI to a folder of docs, guides and datasheets';
  }
  function renderAttach() {
    $('#attachList').innerHTML = pendingFiles.map((f, i) => `<span class="att${f.error ? ' err' : ''}" title="${esc(f.error || f.warn || f.name)}">${f.busy ? '<span class="spin"></span>' : f.kind === 'image' && f.data ? `<img src="data:${f.mime};base64,${f.data}">` : fileIcon(f)}<span class="an">${esc(f.name)}</span>${f.pages ? `<span class="muted">${f.pages}p</span>` : ''}${f.error ? ' ⚠' : f.warn ? ' <span class="muted">⚠</span>' : ''}<button class="x" data-i="${i}" title="Remove">✕</button></span>`).join('');
  }
  const toB64 = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
  async function readImage(f) {
    const ok = /^image\/(png|jpeg|webp|gif)$/.test(f.type);
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('unsupported image format')); i.src = URL.createObjectURL(f); });
    const max = 1568, s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    if (ok && s === 1 && f.size < 1.5e6) return { kind: 'image', mime: f.type, data: await toB64(f) };
    const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
    URL.revokeObjectURL(img.src);
    return { kind: 'image', mime: 'image/jpeg', data: c.toDataURL('image/jpeg', 0.85).split(',')[1] };
  }
  async function addFiles(list) {
    for (const f of [...list]) {
      if (f.size > 40e6) { toast(`${f.name} is too large (max 40 MB)`); continue; }
      const item = { name: f.name || 'pasted-image.png', size: f.size, busy: true };
      pendingFiles.push(item); renderAttach();
      try {
        if (/^image\//.test(f.type)) Object.assign(item, await readImage(f));
        else {
          const pdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
          let r;
          if (Projects.online) {
            const res = await fetch('/api/extract?name=' + encodeURIComponent(f.name), { method: 'POST', body: f });
            r = await res.json(); if (!res.ok) throw new Error(r.error || res.statusText);
          } else r = pdf ? { text: '', error: 'PDF text needs the app server' } : { text: await f.text() };
          if (r.binary) throw new Error('binary file — no readable text (attach a PDF, image, text or Word file)');
          Object.assign(item, { kind: pdf ? 'pdf' : 'text', text: r.text || '', pages: r.pages || undefined });
          // Claude reads PDFs natively (text + figures); other models get the extracted text
          if (pdf && f.size < 20e6 && (r.pages || 0) <= 100) item.data = await toB64(f);
          if (r.error) item.warn = r.error; else if (r.truncated) item.warn = 'long file: only the first part of the text is included';
          else if (pdf && !(r.text || '').trim()) item.warn = 'no text layer (scanned PDF?) — only Claude models can read it';
        }
      } catch (e) { item.error = e.message; }
      item.busy = false; renderAttach();
    }
  }
  function toolHint(t) {
    const i = t.input || {};
    if (t.name === 'add_components') return (i.components || []).map(c => c.ref || c.type).join(', ');
    if (t.name === 'connect') return (i.connections || []).map(c => c.net).join(', ');
    if (t.name === 'update_component') return i.ref || '';
    if (t.name === 'remove_components') return (i.refs || []).join(', ');
    return '';
  }
  async function send(text) {
    const typed = text === undefined;
    text = (text ?? $('#prompt').value).trim();
    const markedMove=typed && mode==='agent' && DesignSketch.moveRequest(text);
    if (running) {   // the AI is working: the message waits and goes in before its next step
      if (markedMove || (typed && pendingFiles.some(f=>f.sketchView))) { toast('Send the drawing after the current task finishes.'); return; }
      if (typed && text) { AI.queueMessage(text); $('#prompt').value = ''; setRunning(true); renderChat(); }
      return;
    }
    if (typed && pendingFiles.some(f => f.busy)) { toast('Still reading the attached files…'); return; }
    if (markedMove && DesignSketch.attachPendingPcb()===false) { toast('The view changed. Redraw the PCB markers before sending.'); return; }
    if (typed && pendingFiles.some(f=>f.sketchGuard && !f.sketchGuard())) {
      pendingFiles = pendingFiles.filter(f=>!f.sketchGuard || f.sketchGuard());
      renderAttach();
      toast('The marked design changed. Draw the marks again before sending.');
      return;
    }
    if (typed && !text && pendingFiles.some(f=>f.sketchView)) { toast('Type what you want the copilot to change.'); return; }
    const files = typed ? pendingFiles.filter(f => !f.error).map(({ busy, size, warn, error, sketchGuard, ...f }) => f) : [];
    if (!text && !files.length) return;
    if (markedMove) {
      try {
        const move=DesignSketch.resolveMove(markedMove,files);
        const checkpoint=Model.snapshot(), placed=DesignSketch.applyMove(move);
        AI.recordSketchMove(text,files,checkpoint,placed);
        pendingFiles=[]; renderAttach(); $('#prompt').value=''; lastError=null;
        showView('pcb'); renderChat();
        return;
      } catch (e) { toast(e.message,9000); return; }
    }
    if (!AI.modelReady()) { openSetup(); return; }   // keeps the typed text in the box
    if (!text) text = 'Please look at the attached file' + (files.length > 1 ? 's.' : '.');
    if (typed) { pendingFiles = []; renderAttach(); }
    $('#prompt').value = ''; lastError = null; running = true; setRunning(true);
    const checkpoint = mode === 'agent' ? Model.snapshot() : null;
    renderChat();
    await AI.run(text, mode, {
      checkpoint, files,
      onAssistant: () => renderChat(),
      onLive: () => updateLive(),
      onTool: () => renderChat(),
      onInfo: msg => { infoMsg = msg; renderChat(); },
      onError: msg => { lastError = msg; }
    });
    infoMsg = null;
    running = false; setRunning(false); renderChat();
    // messages sent while it was writing its last answer: the next question
    const left = AI.takeQueue();
    if (left.length && !lastError) send(left.join('\n\n'));
  }
  // while the AI works: Send with text in the box sends it to the running task, Stop with an empty box
  function setRunning(on) { const t = on && $('#prompt').value.trim(); $('#btnSend').textContent = !on ? 'Send' : t ? 'Send ➜' : '■ Stop'; $('#btnSend').classList.toggle('stop', !!on && !t); $('#btnSend').title = on ? (t ? 'Send this to the running task: the AI reads it before its next step' : 'Stop the AI') : ''; }
  function setMode(m) {
    mode = m; $$('#modeSeg button').forEach(b => b.classList.toggle('on', b.dataset.mode === m));
    $('#modeHint').textContent = { agent: 'Agent: edits your design (checkpointed)', ask: 'Ask: read-only questions & review', plan: 'Plan: proposes a plan before building' }[m];
  }
  function renderModels() {
    const ms = AI.allModels();
    // a signed-in user without a key of their own uses the shared AI by default
    if (!AI.modelReady() && ms.some(m => m.pid === 'shared')) AI.saveSettings({ model: 'shared::circuitpilot' });
    const cur = AI.settings.model;
    const sharedGrp = ms.some(m => m.pid === 'shared') ? '<optgroup label="CircuitPilot shared (no key)">' + ms.filter(m => m.pid === 'shared').map(m => `<option value="${esc(m.id)}" ${m.id === cur ? 'selected' : ''}>${esc(m.label)}</option>`).join('') + '</optgroup>' : '';
    const grp = (p, label) => { const xs = ms.filter(m => m.provider === p); return xs.length ? `<optgroup label="${label}">` + xs.map(m => `<option value="${esc(m.id)}" ${m.id === cur ? 'selected' : ''}>${esc(m.label)}</option>`).join('') + '</optgroup>' : ''; };
    // one group per saved provider, so models from several providers can be picked from one menu
    const byProv = AI.settings.providers.map(p => { const xs = ms.filter(m => m.pid === p.id); return xs.length ? `<optgroup label="${esc(p.name)}">` + xs.map(m => `<option value="${esc(m.id)}" ${m.id === cur ? 'selected' : ''}>${esc(m.label)}</option>`).join('') + '</optgroup>' : ''; }).join('');
    // the menu is always here: the shared AI (signed in or not) and "add your own key" are listed even with no model yet
    const sharedAlways = sharedGrp || '<optgroup label="CircuitPilot shared"><option value="__shared">Sign in with GitHub to use it</option></optgroup>';
    const html = grp('anthropic', 'Anthropic') + sharedAlways + byProv + '<optgroup label="Your own key"><option value="__setup">＋ Add a provider and key…</option></optgroup>';
    $('#modelSel').innerHTML = html;
    if (!AI.modelReady()) $('#modelSel').insertAdjacentHTML('afterbegin', '<option value="" selected>Choose a model…</option>');
    const ready = AI.modelReady();
    $('#btnConnect').classList.remove('hidden');
    $('#btnConnect').textContent = ready ? '🔑 AI keys' : '🔑 Connect AI';
    $('#modelSel').classList.remove('hidden');
    showThink();
  }
  // 💭 reasoning effort: only for models on this PC / network (llama.cpp, Ollama, LM Studio, Colab tunnel)
  function showThink() {
    const t = $('#thinkSel'); if (!t) return;
    t.classList.toggle('hidden', !AI.isLocal(AI.currentModel()));
    t.value = AI.settings.reasoning || 'auto';
  }

  // default model per provider (used when connecting and whenever the model list is refreshed)
  function preferredModel(base, ids) {
    base = String(base || '');
    if (/generativelanguage\.googleapis\.com/.test(base)) return ids.find(id => id === 'gemini-flash-lite-latest') || ids.find(id => /flash-lite/.test(id) && !/preview|exp/.test(id)) || ids.find(id => /flash/.test(id)) || ids[0];
    if (/(^|\/\/|\.)ollama\.com/.test(base)) return ids.find(id => id === 'gpt-oss:120b') || ids.find(id => /gpt-oss/.test(id)) || ids[0];
    // other providers: skip models that cannot chat (embeddings, rerankers, safety / reward models, speech)
    const chat = ids.filter(id => !/embed|rerank|retriev|safety|guard|reward|tts|whisper|parakeet|canary|ocr|deplot|clip|kosmos/i.test(id)), pool = chat.length ? chat : ids;
    if (/integrate\.api\.nvidia\.com/.test(base)) return ['nvidia/nemotron-3-super-120b-a12b', 'moonshotai/kimi-k3', 'deepseek-ai/deepseek-v4.1-flash', 'openai/gpt-oss-120b', 'openai/gpt-oss-20b'].find(id => pool.includes(id)) || pool[0];
    return pool[0];
  }

  // ---------- first run: connect an AI model (free Gemini / Ollama Cloud guides) ----------
  const SETUP = {
    shared: {
      steps: ['Sign in with GitHub (button below). Only your public username is read, to count your daily requests: no access to your files or repositories.',
        'Use the copilot as usual. The shared AI is free within a daily limit; the limit resets at midnight UTC.',
        'For more requests, connect your own key (Google Gemini, Ollama Cloud, Claude ...). It stays only in this browser tab unless you tick "Remember".'],
      note: 'The shared AI runs on accounts provided by the CircuitPilot owner. When one account runs out of quota, the next one answers by itself.',
    },
    gemini: {
      base: 'https://generativelanguage.googleapis.com/v1beta/openai',
      steps: ['Open <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">aistudio.google.com/apikey</a> and sign in with your Google account.',
        'Click <b>Create API key</b> (pick or create a project if Google asks).',
        'Copy the key. It starts with <code>AIza</code>. Paste it below.'],
      note: '<b>gemini-flash-lite-latest</b> is selected for you: fast, and it has the most generous free limits. Free, no credit card. The free plan has daily limits, and Google may use free-plan prompts to improve its products, so turning on billing in AI Studio is better for confidential designs.',
      pick: ids => {
        const chat = ids.filter(id => /gemini/i.test(id) && !/embed|image|tts|audio|live|vision|aqa|imagen|veo|learnlm|gemma/i.test(id));
        const list = chat.length ? chat : ids;
        return { list, model: preferredModel(SETUP.gemini.base, list) };
      },
    },
    ollama: {
      base: 'https://ollama.com/v1',
      steps: ['Create a free account at <a href="https://ollama.com/signup" target="_blank" rel="noopener">ollama.com/signup</a>.',
        'Open <a href="https://ollama.com/settings/keys" target="_blank" rel="noopener">ollama.com/settings/keys</a> and click <b>Add API key</b>.',
        'Give it a name, copy the key and paste it below.'],
      note: 'The free plan includes a usage allowance. <b>gpt-oss:120b</b> is selected for you: it handles the copilot\'s tool calls well (it designed the wearable in the demo video). Ollama does not accept requests from web pages, so Ollama Cloud works only in the <b>desktop version</b> — on the web, CircuitPilot never sends your key through a server.',
      pick: ids => ({ list: ids, model: preferredModel(SETUP.ollama.base, ids) }),
    },
    claude: {
      steps: ['Open <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener">console.anthropic.com/settings/keys</a> and sign in.',
        'Add credit under <b>Billing</b> (pay as you go), then click <b>Create Key</b>.',
        'Copy the key. It starts with <code>sk-ant-</code>. Paste it below.'],
      note: 'Paid per use. Claude gives the most reliable results on large designs.',
    },
    custom: {
      steps: ['Any service with an <b>OpenAI-compatible</b> API works: OpenAI, OpenRouter, Groq, Together, DeepSeek, Mistral, xAI, or your own server (vLLM, LM Studio, llama.cpp, Ollama).',
        'Enter its base URL (usually ending in <code>/v1</code>) and your key, then Connect. The models are loaded automatically.'],
      note: 'You can save several providers and switch between their models in the menu above the chat; manage them in ⚙ Settings. Some providers (NVIDIA, for example) do not accept requests straight from web pages: on the web your key only ever goes straight to the provider, so those work only in the desktop version.',
    },
  };
  let setupTab = 'shared';
  function setupRender() {
    const g = SETUP[setupTab], shared = setupTab === 'shared';
    $$('#chooseModal .as-tabs button').forEach(b => b.classList.toggle('on', b.dataset.p === setupTab));
    $('#asKey').closest('label').classList.toggle('hidden', shared);
    $('#asRemember').closest('label').classList.toggle('hidden', shared);
    $('#asConnect').textContent = shared ? (GitHub.getIdToken() ? 'Use the shared AI' : 'Sign in with GitHub') : 'Connect';
    $('#asGuide').innerHTML = `<ol>${g.steps.map(s => `<li>${s}</li>`).join('')}</ol>${g.note ? `<p class="muted small">${g.note}</p>` : ''}`;
    $('#asCustom').classList.toggle('hidden', setupTab !== 'custom');
    $('#asStatus').textContent = ''; $('#asStatus').className = 'muted';
    if ($('#asOpenSettings')) $('#asOpenSettings').onclick = () => { $('#chooseModal').classList.add('hidden'); openSettings(); };
  }
  function openSetup(tab) { if (!tab && window.CPChoose) return window.CPChoose(); if (tab) setupTab = tab; $('#asKey').value = ''; setupRender(); (window.CPOwnPanel && window.CPOwnPanel()); setTimeout(() => $('#asKey').focus(), 50); }
  // the shared AI: needs a GitHub sign-in (or a GitHub token pasted under the GitHub button); the relay counts the daily requests
  async function sharedConnect() {
    const st = $('#asStatus');
    if (!GitHub.getIdToken()) {
      st.className = 'muted'; st.textContent = 'Opening GitHub sign-in...';
      try { GitHub.signIn('id'); } catch (e) { st.className = 'bad'; st.textContent = 'Sign in with GitHub first (GitHub button at the top; a GitHub token works too). ' + e.message; }
      return;
    }
    st.className = 'muted'; st.textContent = 'Checking the shared AI...'; $('#asConnect').disabled = true;
    try {
      const r = await fetch(CP_CONFIG.relay + '/pool/status', { headers: { authorization: 'Bearer ' + GitHub.getIdToken() } });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'The shared AI is not reachable');
      if (!j.ready) throw new Error('The shared AI has no account ready right now. Try again later, or connect your own key.');
      AI.saveSettings({ model: 'shared::circuitpilot' });
      renderModels(); renderChat(); AI.probeContext().then(updateCtx);
      st.className = 'good'; st.textContent = '✓ Using the shared AI: ' + Math.max(0, j.limit - j.used) + ' of ' + j.limit + ' requests left today.';
      setTimeout(() => $('#chooseModal').classList.add('hidden'), 1800);
    } catch (e) {
      st.className = 'bad'; st.textContent = '✗ ' + e.message;
    } finally { $('#asConnect').disabled = false; }
  }
  async function setupConnect() {
    if (setupTab === 'shared') return sharedConnect();
    AI.saveSettings({ rememberKeys: $('#asRemember').checked });   // before the key is saved: kept beyond this tab only when ticked
    const key = $('#asKey').value.trim(), st = $('#asStatus'), g = SETUP[setupTab];
    if (!key && setupTab !== 'custom') { st.className = 'bad'; st.textContent = 'Paste your API key first'; return; }   // custom servers may need no key
    st.className = 'muted'; st.textContent = 'Checking the key…'; $('#asConnect').disabled = true;
    try {
      let model;
      if (setupTab === 'claude') {
        const r = await fetch('https://api.anthropic.com/v1/models?limit=1', { headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' } });
        if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(AI.friendlyError(r.status, j.error && j.error.message)); }
        model = AI.MODELS.find(m => /sonnet/.test(m.id)) || AI.MODELS[0];
        AI.saveSettings({ anthropicKey: key, model: model.id }); model = model.label;
      } else if (setupTab === 'custom') {
        const base = $('#asBase').value.trim().replace(/\/+$/, ''), name = $('#asName').value.trim();
        if (!/^https?:\/\/\S+/.test(base)) throw new Error('Enter the base URL, e.g. https://api.example.com/v1');
        const ids = await AI.fetchModels(base, key), pid = AI.saveProvider({ name, base, key, models: ids });
        model = preferredModel(base, ids); AI.saveSettings({ model: pid + '::' + model });
      } else {
        const ids = await AI.fetchModels(g.base, key), p = g.pick(ids);
        if (setupTab === 'ollama') {   // Ollama lists models without a key, so check the key with a one-token request
          const base = location.origin + '/llm-cloud/ollama/v1';   // server.py's proxy (desktop version only)
          const r = await fetch(base + '/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key }, body: JSON.stringify({ model: p.model, messages: [{ role: 'user', content: 'hi' }], max_tokens: 1 }), signal: AbortSignal.timeout(30000) });
          if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(AI.friendlyError(r.status, j.error && (j.error.message || j.error))); }
        }
        const pid = AI.saveProvider({ base: g.base, key, models: p.list });
        AI.saveSettings({ model: pid + '::' + p.model }); model = p.model;
      }
      renderModels(); renderChat(); AI.probeContext().then(updateCtx);
      st.className = 'good'; st.textContent = `✓ Connected · using ${model}. You can switch models in the menu above the chat.`;
      setTimeout(() => $('#chooseModal').classList.add('hidden'), 1800);
    } catch (e) {
      st.className = 'bad'; st.textContent = '✗ ' + (e.name === 'TimeoutError' ? 'The provider did not answer in time. Check your internet connection and try again.' : e.message);
    } finally { $('#asConnect').disabled = false; }
  }

  // ---------- settings ----------
  // ---------- saved providers (⚙ Settings) ----------
  let provEditing = null;
  function provRender() {
    const ps = AI.settings.providers;
    $('#provList').innerHTML = ps.length ? ps.map(p => { const n = String(p.models || '').split(',').filter(x => x.trim()).length;
      const rt = AI.routeOf(p.base), rl = { direct: '<span class="tag good" title="Your browser talks to the provider; the key goes nowhere else">direct</span>', desktop: '<span class="tag warn" title="This provider does not accept requests from web pages: on the web version CircuitPilot never sends your key through a server, so it works only in the desktop version">desktop only</span>', pc: '<span class="tag" title="Through server.py on this PC — nothing passes through CircuitPilot servers">via this PC</span>', local: '<span class="tag" title="A model server on this PC">local</span>' }[rt];
      return `<div class="prov${p.id === provEditing ? ' editing' : ''}"><div class="pinfo"><b>${esc(p.name)} ${rl}</b><span class="muted small">${esc(p.base)} · ${n} model${n === 1 ? '' : 's'}${p.key ? ' · key saved' : ''}</span></div><button data-pedit="${esc(p.id)}">Edit</button><button data-pdel="${esc(p.id)}" class="danger" title="Remove this provider">✕</button></div>`; }).join('')
      : '<div class="muted small">No providers saved yet. Pick a preset below or enter any OpenAI-compatible URL.</div>';
    $('#provFormTitle').textContent = provEditing ? 'Edit provider' : 'Add a provider';
  }
  function provFill(p) {
    provEditing = p ? p.id : null;
    $('#sPName').value = p ? p.name : ''; $('#sBase').value = p ? p.base : ''; $('#sOKey').value = p ? p.key : ''; $('#sOModels').value = p ? p.models : '';
    $('#sFetchStatus').textContent = ''; provRender();
  }
  function provSaveForm(quiet) {
    const base = $('#sBase').value.trim(); if (!base) { if (!quiet) toast('Enter the base URL of the provider'); return null; }
    const models = $('#sOModels').value.split(',').map(x => x.trim()).filter(Boolean);
    const pid = AI.saveProvider({ id: provEditing, name: $('#sPName').value, base, key: $('#sOKey').value, models });
    if (models.length && !AI.modelReady()) AI.saveSettings({ model: pid + '::' + preferredModel(base, models) });
    provFill(null); renderModels(); if (!quiet) toast('Provider saved');
    return pid;
  }
  function openSettings() {
    const s = AI.settings;
    $('#sAnth').value = s.anthropicKey; provFill(null);
    try { $('#sGoogleId').value = localStorage.getItem('cp.googleClientId') || ''; } catch (e) { }
    $('#sMax').value = s.maxTokens; $('#sCtxWin').value = +s.contextWindow > 0 ? s.contextWindow : ''; $('#sCtx').checked = !!s.includeContext; $('#sCompact').value = s.compactTools === true ? 'on' : s.compactTools === false ? 'off' : 'auto'; $('#sWeb').checked = s.webAccess !== false; $('#sBrave').value = s.braveKey || ''; $('#sRelay').value = s.relayUrl || '';
    $('#presets').innerHTML = Object.entries(AI.PRESETS).map(([n, u]) => `<button data-u="${esc(u)}">${esc(n)}</button>`).join('');
    $('#modal').classList.remove('hidden');
    archiveUi(); claudeUi(); codexUi();
  }
  // Settings → Claude Desktop (desktop version only: writes Claude Desktop's MCP settings on this PC)
  async function claudeUi() {
    const box = $('#sClaude'); if (!box) return;
    if (document.body.classList.contains('static-web')) { box.innerHTML = '<div class="muted small">Only in the desktop version (CircuitPilot.exe or server.py on your PC).</div>'; return; }
    let st; try { st = await AI.partsApi('claude-desktop'); } catch (e) { box.innerHTML = `<div class="dberr">${esc(e.message)}</div>`; return; }
    const state = st.connected ? (st.points_here ? '<span class="good">✓ connected to this CircuitPilot</span>' : '<span class="warn">connected to another CircuitPilot copy — Connect again to use this one</span>') : st.claude_installed ? '<span class="muted">not connected</span>' : '<span class="muted">Claude Desktop does not seem to be installed (claude.ai/download)</span>';
    box.innerHTML = `<div class="row archrow"><div style="flex:1"><div class="small">${state}</div><div class="muted small">${st.node ? '' : 'Node.js not found — install it from nodejs.org (the Windows app includes it)'}</div></div><button id="sClaudeGo" ${st.node ? '' : 'disabled'}>${st.connected ? 'Connect again' : 'Connect'}</button></div>`;
    $('#sClaudeGo').onclick = async () => {
      try { const r = await AI.partsApi('claude-desktop/connect', { method: 'POST' }); toast('CircuitPilot added to Claude Desktop. ' + r.next, 12000); }
      catch (e) { toast('Could not connect Claude Desktop: ' + e.message, 9000); }
      claudeUi();
    };
  }
  async function codexUi() {
    const box = $('#sCodex');
    if (document.body.classList.contains('static-web')) {
      box.innerHTML = '<div class="muted small">Open the CircuitPilot Windows app to connect Codex.</div>'; return;
    }
    let st;
    try { st = await AI.partsApi('codex'); }
    catch (e) { box.innerHTML = `<div class="dberr">${esc(e.message)}</div>`; return; }
    let state = 'Ready to connect';
    if (!st.codex_installed) state = 'Install the Codex app on this PC to connect';
    else if (!st.node) state = 'Node.js is required. The CircuitPilot Windows app includes it';
    else if (st.points_here) state = '✓ Connected to this CircuitPilot';
    else if (st.connected) state = 'Connect again to use this CircuitPilot';
    box.innerHTML = `<div class="row archrow"><div class="small ${st.points_here ? 'good' : 'muted'}" style="flex:1">${state}</div><button type="button" ${st.codex_installed && st.node ? '' : 'disabled'}>${st.connected && !st.points_here ? 'Reconnect to Codex' : 'Connect to Codex'}</button></div>`;
    const button = box.querySelector('button');
    button.onclick = async () => {
      button.disabled = true;
      try {
        const r = await AI.partsApi('codex/connect', { method: 'POST', headers: { 'X-CircuitPilot-App': '1' } });
        toast('CircuitPilot connected to Codex. ' + r.next, 12000);
      } catch (e) { toast('Could not connect to Codex: ' + e.message, 9000); }
      codexUi();
    };
  }
  // Settings → Parts archives: status, download / update, progress
  let archTimer = null;
  async function archiveUi() {
    clearTimeout(archTimer);
    const box = $('#sArch'); if (!box || $('#modal').classList.contains('hidden')) return;
    let st; try { st = await AI.partsApi('archive'); } catch (e) { box.innerHTML = `<div class="dberr">${esc(e.message)}</div>`; return; }
    let busy = false;
    box.innerHTML = ['basic', 'full'].map(k => {
      const a = st[k] || {}, j = a.job; if (j && j.state !== 'error') busy = true;
      const state = j ? (j.state === 'error' ? `<span class="bad">failed: ${esc(j.error || '')}</span>` : j.state === 'indexing' ? 'building the search index…' : `downloading ${j.total ? Math.round(100 * j.done / j.total) + '%' : (j.done / 1e6).toFixed(0) + ' MB'}…`)
        : a.present ? `<span class="good">✓ ${a.updated || ''}</span>${a.parts ? ` · ${a.parts.toLocaleString()} parts` : ''}${k === 'full' && a.indexed === false ? ' · <span class="warn">not indexed</span>' : ''}` : '<span class="muted">not downloaded</span>';
      const off = a.desktop_only ? ' disabled title="Desktop version only (server.py)"' : j && j.state !== 'error' ? ' disabled' : '';
      return `<div class="row archrow"><div style="flex:1"><b>${esc(a.name || k)}</b> <span class="muted small">${esc(a.size_about || '')}${k === 'basic' ? ' · Basic + Preferred parts only' : ' · every JLCPCB part in stock'}</span><div class="small">${state}</div></div><button data-arch="${k}"${off}>${a.present ? 'Update' : 'Download'}</button></div>`;
    }).join('');
    box.querySelectorAll('[data-arch]').forEach(b => b.onclick = async () => {
      b.disabled = true; b.textContent = 'Starting…';
      try { const r = await AI.partsApi('archive/download?kind=' + b.dataset.arch, { method: 'POST' }); if (r && r.done) toast(`Basic Parts Archive saved: ${(r.parts || 0).toLocaleString()} parts`); }
      catch (e) { toast('Archive download failed: ' + e.message, 8000); }
      archiveUi();
    });
    if (busy) archTimer = setTimeout(archiveUi, 1500);
  }
  let fetchSeq = 0;
  async function fetchModelsUI() {
    const base = $('#sBase').value.trim(), st = $('#sFetchStatus'), seq = ++fetchSeq;
    if (!base) { st.textContent = ''; return; }
    st.className = 'muted'; st.textContent = 'Fetching models…';
    try {
      const ids = await AI.fetchModels(base, $('#sOKey').value.trim());
      if (seq !== fetchSeq) return;
      $('#sOModels').value = ids.join(', ');
      st.className = 'good'; st.textContent = `✓ ${ids.length} model${ids.length > 1 ? 's' : ''} found`;
    } catch (e) {
      if (seq !== fetchSeq) return;
      st.className = 'bad'; st.textContent = '✗ ' + (e.name === 'TimeoutError' ? 'Timed out' : e.message);
    }
  }
  async function autoFetchModels() { // on startup, refresh each saved provider's model list (quietly)
    for (const p of AI.settings.providers.slice()) {
      try {
        const ids = await AI.fetchModels(p.base, p.key);
        AI.saveProvider(Object.assign({}, p, { models: ids }));
        if (String(AI.settings.model).startsWith(p.id + '::') && !ids.includes(AI.settings.model.slice(p.id.length + 2))) AI.saveSettings({ model: p.id + '::' + preferredModel(p.base, ids) });
      } catch (e) { }
    }
    if (!AI.modelReady()) { const m = AI.allModels()[0]; if (m) AI.saveSettings({ model: m.id }); }
    renderModels();
  }
  function saveSettings() {
    if ($('#sBase').value.trim()) provSaveForm(true);   // a provider typed in the form but not saved yet
    try { const g = $('#sGoogleId').value.trim(); if (g) localStorage.setItem('cp.googleClientId', g); else localStorage.removeItem('cp.googleClientId'); } catch (e) { }
    AI.saveSettings({ anthropicKey: $('#sAnth').value.trim(), maxTokens: +$('#sMax').value || 8192, contextWindow: +$('#sCtxWin').value || 0, includeContext: $('#sCtx').checked, compactTools: $('#sCompact').value === 'on' ? true : $('#sCompact').value === 'off' ? false : null, webAccess: $('#sWeb').checked, braveKey: $('#sBrave').value.trim(), relayUrl: $('#sRelay').value.trim() });
    $('#modal').classList.add('hidden'); renderModels(); AI.probeContext().then(updateCtx); toast('Settings saved (stored only in this browser)');
  }

  // ---------- exports ----------
  // a project file's content → a new project (import, or a file opened from a PC folder)
  async function openProjectData(d, name) {
    delete d.id; if (!d.name) d.name = name;
    Model.load(d); Projects.markLoaded(); await Projects.saveNow(); Projects.close(); Sch.fit();
  }
  // ---------- everything at once: one zip with every file of the project, sorted in folders ----------
  // every file of the project (the Everything zip and the GitHub upload): { base, files: { 'base/name': data }, skipped }
  async function buildAll(opts = {}) {
    const S = Model.S, base = Exports.slug(S.name), files = {}, skipped = [], hasPcb = !!(S.board.w && Pcb.placed().length);
    const add = (n, d) => { files[base + '/' + n] = d; };
    const b64bytes = d => Uint8Array.from(atob(d), ch => ch.charCodeAt(0));
    add(base + '.circuit.json', Exports.project()); add(base + '-bom.csv', Exports.bom()); add(base + '.net', Exports.netlist());
    if (S.components.length) add(base + '-schematic.svg', Sch.exportSVG());
    if (hasPcb) {
      for (const [n, t] of Object.entries(Pcb.gerbers())) add('gerbers/' + n, t);
      add('jlcpcb/' + base + '-BOM-JLCPCB.csv', Exports.bomJlc()); add('jlcpcb/' + base + '-CPL-JLCPCB.csv', Exports.cpl());
      // BOM check (value / package / stock): warnings only, 6 s at most; offline → offline checks only
      if (!opts.light) try { const bc = await Engine.bomCheck({ timeout_s: 6, online: navigator.onLine !== false }); add('jlcpcb/BOM-CHECK.txt', Engine.bomCheckText(bc)); if (bc.warnings.length) toast(`BOM check: ${bc.warnings.length} warning${bc.warnings.length > 1 ? 's' : ''} — see jlcpcb/BOM-CHECK.txt`, 8000); } catch (e) { }
      add(base + '-pcb.svg', Pcb.exportSVG());
      if (!opts.light) try { const e = await EncView.exportFiles(); for (const [n, d] of Object.entries(e)) add('enclosure/' + n, d); } catch (e) { skipped.push('enclosure: ' + e.message); }
    } else skipped.push('PCB files (no PCB yet)');
    // EasyEDA import: one zip with the schematic and the PCB (parts linked to the EasyEDA library, as the EasyEDA menu export)
    if (S.components.length) try {
      const { ids } = await linkEasyEDA(), eb = (S.name || 'Project').replace(/[\/:*?"<>|]+/g, '_'), ez = { ['SCH_' + eb + '.json']: EasyEDA.exportSchematic(ids) };
      if (hasPcb) ez['PCB_' + eb + '.json'] = EasyEDA.exportPcb(ids);
      add('easyeda/' + base + '-EasyEDA-import.zip', new Uint8Array(await makeZip(ez).arrayBuffer()));
      if (!hasPcb) skipped.push('EasyEDA PCB (no PCB yet)');
    } catch (e) { skipped.push('EasyEDA: ' + e.message); }
    // the MCU's code: design_pins.h (pin names from the schematic) and the code files, in firmware/<design>/ (Arduino sketch folder)
    try { for (const [n, d] of Object.entries(Firmware.files())) add('firmware/' + base + '/' + n, d); } catch (e) { skipped.push('firmware: ' + e.message); }
    const shots = [['schematic', 'schematic.png', { sheet: 1 }]].concat(Sch.sheets().slice(1).map((_, i) => ['schematic', `schematic-sheet${i + 2}.png`, { sheet: i + 2 }]))
      .concat(hasPcb ? [['pcb', 'pcb-2d.png', {}], ['pcb_3d', 'pcb-3d.png', { side: 'iso' }], ['pcb_3d', 'pcb-3d-top.png', { side: 'top' }], ['pcb_3d', 'pcb-3d-bottom.png', { side: 'bottom' }], ['enclosure', 'enclosure.png', {}]] : []);
    if (opts.images !== false && !opts.light) for (const [view, name, a] of shots) { try { const r = await renderForAI(Object.assign({ view, full: true }, a)); add('images/' + name, b64bytes(r.data)); } catch (e) { skipped.push(name + ': ' + e.message); } }
    if (opts.pdf !== false && !opts.light) {
      if (hasPcb) try { const r = await PcbPdf.export({ blob: true }); add(base + '-pcb-drawing.pdf', new Uint8Array(await r.blob.arrayBuffer())); } catch (e) { skipped.push('PCB drawing PDF: ' + e.message); }
      try { const b = await DocView.pdf({ blob: true }); if (b) add(base + '-datasheet.pdf', new Uint8Array(await b.arrayBuffer())); } catch (e) { skipped.push('datasheet PDF: ' + e.message); }
    }
    return { base, files, skipped };
  }
  async function exportAll(opts = {}) {
    toast('Exporting everything…', 30000);
    const { base, files, skipped } = await buildAll(opts);
    download(base + '-all.zip', makeZip(files));
    toast(`Exported ${Object.keys(files).length} files in ${base}-all.zip${skipped.length ? ' · skipped: ' + skipped.join('; ') : ''}`, 12000);
    return { zip: base + '-all.zip', files: Object.keys(files).map(n => n.slice(base.length + 1)), skipped };
  }

  // ---------- save designs to GitHub (js/github.js): one folder per design in the repository the user chooses ----------
  const ghStorageKey = (key,repo) => key+':'+repo.toLowerCase();
  // what older versions remembered in this browser (taken over once by ghState)
  function ghStorage(key,repo) {
    try {
      const scoped=localStorage.getItem(ghStorageKey(key,repo));
      if (scoped) return JSON.parse(scoped);
      const legacyRepo=localStorage.getItem('cp.github.legacyRepo');
      if (legacyRepo && legacyRepo!==repo.toLowerCase()) return {};
      return JSON.parse(localStorage.getItem(key)||'{}');
    } catch (e) { return {}; }
  }
  // ---------- the sync links: which folder is which project and what both sides were at the last sync ----------
  // They are stored with the projects (not in one browser), so the app window, a browser tab and Claude all see the
  // same links, and they are lost only together with the projects themselves.
  const ghStateKey = repo => 'github--' + repo.toLowerCase().replace('/', '--');
  let ghCache = { repo: '', st: null };
  async function ghState(repo) {
    let st = null;
    const r = await fetch('/api/projects/_state/' + ghStateKey(repo));
    if (r.ok) st = await r.json(); else if (r.status !== 404) throw new Error('Could not read the sync links (' + r.status + ')');
    if (!st || !st.links) {
      st = { links: {}, conflicts: {} };
      const map = ghStorage('cp.github.folders', repo), synced = ghStorage('cp.github.synced', repo);
      for (const [folder, v] of Object.entries(synced)) if (v && v.pid && v.local) st.links[v.pid] = { folder, sha: v.sha || '', hash: v.local, u: 0 };
      for (const [pid, folder] of Object.entries(map)) if (!st.links[pid] && typeof folder === 'string') st.links[pid] = { folder, sha: '', hash: '', u: 0 };
    }
    ghCache = { repo, st };
    return st;
  }
  async function ghSetState(repo, st) {
    const r = await fetch('/api/projects/_state/' + ghStateKey(repo), { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(st) });
    if (!r.ok) throw new Error('Could not store the sync links (' + r.status + ')');
    ghCache = { repo, st };
  }
  // the folder of the open design (a guess until its first save)
  function ghFolder() {
    const l = ghCache.repo === GitHub.getRepo() && ghCache.st && ghCache.st.links[Model.S.id];
    return (l && l.folder) || GitHub.slug(Model.S.name,'design');
  }
  // one GitHub operation at a time (save, autosave, sync): two of them at once would fight over the branch
  let ghChain = Promise.resolve();
  const ghQueued = fn => { const p = ghChain.then(fn); ghChain = p.catch(() => { }); return p; };
  // Compare design data with stable keys so download timestamps and local IDs do not look like edits.
  const ghDesignHash = project => GitHub.gitSha(Projects.designContent(project, true));
  // what the sync engine (js/sync.js) works with: this store, the repository, the links
  function ghEnv(repo) {
    const call = async (method, path, body, headers) => {
      const r = await fetch(path, { method, headers: Object.assign(body ? { 'content-type': 'application/json' } : {}, headers || {}), body: body ? JSON.stringify(body) : undefined });
      const out = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(out.error || 'The project store answered ' + r.status);
      return out;
    };
    const at = id => '/api/projects/' + encodeURIComponent(id);
    return {
      repo,
      io: { INDEX: GitHub.INDEX, indexParse: GitHub.indexParse, indexCsv: GitHub.indexCsv, gitSha: GitHub.gitSha, slug: GitHub.slug, fileSlug: n => Exports.slug(n), nameKey: Projects.nameKey, hash: ghDesignHash },
      remote: { snapshot: () => GitHub.snapshot(repo), read: sha => GitHub.readBlob(repo, sha), commit: o => GitHub.commitOn(Object.assign({ repo }, o)) },
      local: {
        list: () => call('GET', '/api/projects'), deleted: () => call('GET', '/api/projects/_deleted'),
        lastDeleted: async id => { const vs = await call('GET', at(id) + '/versions'); return vs.length ? call('GET', at(id) + '/versions/' + vs[0].version) : null; },
        get: id => call('GET', at(id)), put: (id, d) => call('PUT', at(id), d),
        remove: id => call('DELETE', at(id), undefined, { 'X-CircuitPilot-User': '1' }),
        addVersion: (id, data, reason, note) => call('POST', at(id) + '/versions', { data, reason, note }),
      },
      state: { load: () => ghState(repo), save: st => ghSetState(repo, st) },
    };
  }
  // after a sync: show the result the open design may have got, and say when a choice is waiting
  async function ghAfterSync(rep, open) {
    Projects.setIndexTimes('on GitHub ('+GitHub.getRepo()+')',rep.times);
    if (rep.reopen && Model.S.id===open) { try { await Projects.openId(open); } catch (e) { Projects.closeGone(); } }
    if (rep.conflicts.length) toast('⚠ ' + rep.conflicts.length + ' design' + (rep.conflicts.length === 1 ? ' was' : 's were') + ' changed here and on GitHub: ' + rep.conflicts.slice(0, 3).join(', ') + '. Nothing was overwritten — open ▤ Projects to choose.', 12000);
    ghPaintIdle();
  }
  // one save: every file of the open design, or without images, PDFs and enclosure files when light (autosave)
  async function ghSaveRaw({ light = false, onStep = () => { } } = {}) {
    const repo = GitHub.getRepo(); if (!repo) throw new Error('Choose a repository first');
    if (Projects.online && !await Projects.saveNow()) throw new Error('Save this design locally before sending it to GitHub.');
    const pid=Model.S.id, name=Model.S.name || 'Untitled', env=ghEnv(repo);
    if (!pid) throw new Error('Save this design locally before sending it to GitHub.');
    // first: does GitHub hold a version this PC has not seen (another PC saved)? Then it is loaded, or — when this
    // design was changed here too — both are kept and the user chooses. It is never written over.
    const chk = await Sync.run(env, { only: pid, open: pid, downloadOnly: true, say: onStep });
    if (chk.conflicts.length) { await ghAfterSync(chk, pid); const e = new Error('Not saved: “' + name + '” was also changed on GitHub (from another PC). Open ▤ Projects to choose which version to keep.'); e.conflict = true; throw e; }
    if (chk.down.length || chk.reopen) { await ghAfterSync(chk, pid); return { changed: 0, loaded: true, repo, folder: ghFolder(), url: `https://github.com/${repo}`, skipped: [] }; }
    const st = await ghState(repo);
    let folder = st.links[pid] && st.links[pid].folder;
    if (!folder) {
      const snap = await GitHub.snapshot(repo), rows = await Sync.readIndex(env, snap, onStep);
      const taken = new Set(rows.map(r => r.folder));
      if (snap.files.has(Sync.DELETED)) for (const t of Sync.parseDeleted(await GitHub.readBlob(repo, snap.files.get(Sync.DELETED)))) taken.add(t.folder);
      folder = (rows.find(r => r.id === pid) || {}).folder;
      if (!folder) { const base = GitHub.slug(name,'design'); let i = 2; folder = base; while (taken.has(folder)) folder = base + '-' + i++; }
    }
    const { base, files, skipped } = await buildAll({ light });
    const out = {}; for (const [n, d] of Object.entries(files)) out[n.slice(base.length + 1)] = d;
    const meta = (await (await fetch('/api/projects')).json().catch(() => [])).find(p => p.id === pid) || {};
    const expect = st.links[pid] && st.links[pid].folder === folder && st.links[pid].sha ? st.links[pid].sha : undefined;
    const r = await GitHub.saveDesign({ repo, folder, name, files: out, onStep, expect, index: { name, id: pid, created: +meta.created || 0, edited: +Model.S.edited || +meta.edited || Date.now() / 1000, parts: Model.S.components.length } });
    const dk = Object.keys(out).find(k => /\.circuit\.json$/.test(k));
    if (dk) {
      const now = await ghState(repo), cur = await fetch('/api/projects/' + encodeURIComponent(pid));
      if (cur.ok) { now.links[pid] = { folder, sha: await GitHub.gitSha(out[dk]), hash: await ghDesignHash(await cur.json()), u: +meta.updated || 0 }; delete now.conflicts[pid]; await ghSetState(repo, now); }
    }
    return Object.assign(r, { skipped, repo });
  }
  const ghSave = opts => ghQueued(() => ghSaveRaw(opts));
  // the whole store against the whole repository (js/sync.js has the rules)
  async function ghSyncRaw(say,downloadOnly=false,extra={}) {
    const repo=GitHub.getRepo();
    if (!repo) throw new Error('Choose a repository first');
    if (!Projects.online || !await Projects.saveNow()) throw new Error('Save your local edits before syncing.');
    const open=Model.S.id, rep=await Sync.run(ghEnv(repo),Object.assign({say,downloadOnly,open},extra));
    await ghAfterSync(rep,open);
    return rep;
  }
  const ghLoadAll = say => ghQueued(()=>ghSyncRaw(say,true));
  const ghSync = (say,extra) => ghQueued(()=>ghSyncRaw(say,false,extra));
  // for the Projects list: how each project stands, and the three answers to a conflict
  window.GitHubSync = {
    ready: () => !!(GitHub.getToken() && GitHub.getRepo()),
    state: async () => GitHub.getRepo() ? ghState(GitHub.getRepo()) : null,
    status: (st, projects) => Sync.status(st, projects),
    resolve: (pid, pick) => ghSync(() => { }, { only: pid, resolve: { [pid]: pick } }),
    sync: () => ghSync(() => { }),
    // "Clear local projects": those projects are forgotten here, not deleted (the next sync loads them again)
    forget: async ids => { const repo = GitHub.getRepo(); if (!repo) return; const st = await ghState(repo); st.forget = st.forget || {}; for (const id of ids) { st.forget[id] = true; delete st.links[id]; delete st.conflicts[id]; } await ghSetState(repo, st); },
    history: async pid => { const repo = GitHub.getRepo(), st = await ghState(repo), l = st.links[pid]; return l ? { folder: l.folder, commits: await GitHub.history(repo, l.folder) } : null; },
    readAt: (folder, commit) => GitHub.readAt(GitHub.getRepo(), commit, folder),
  };

  function ghBusy(on) { for (const id of ['#ghLoadAll', '#ghSync', '#ghSaveAll', '#ghGo']) { const b = $(id); if (b) b.disabled = on; } if (on) $('#ghLink').innerHTML = ''; }
  async function ghLoadAllNow() {
    const st = $('#ghStatus'), say = t => { st.textContent = t; }; ghBusy(true);
    try {
      const r = await ghLoadAll(say);
      const parts = [`${r.total} design${r.total === 1 ? '' : 's'} on GitHub`, `${r.down.length} loaded`, `${r.same} already the same here`];
      if (r.conflicts.length) parts.push(`changed on both sides (choose in Projects): ${r.conflicts.join(', ')}`);
      if (r.held.length) parts.push(`left as they are: ${r.held.join('; ')}`);
      if (r.aliases) parts.push(`${r.aliases} duplicate GitHub folder${r.aliases===1?'':'s'} skipped`);
      st.textContent = parts.join(' · ') + '. Open Projects to see every design.';
      ghPaintIdle();
    } catch (e) { st.textContent = e.message; }
    finally { ghBusy(false); }
  }
  function ghReport(r) {
    const few = a => a.slice(0, 8).join(', ') + (a.length > 8 ? ' …' : ''), parts = [r.total + ' designs on GitHub'];
    parts.push(r.down.length ? 'downloaded ' + r.down.length + ': ' + few(r.down) : 'nothing to download');
    parts.push(r.up.length ? 'uploaded ' + r.up.length + ': ' + few(r.up) : 'nothing to upload');
    if (r.same) parts.push(r.same + ' already the same');
    if (r.removedThere.length) parts.push('removed from GitHub (deleted here): ' + few(r.removedThere));
    if (r.removedHere.length) parts.push('moved to Deleted projects (deleted on another PC): ' + few(r.removedHere));
    if (r.restored.length) parts.push('brought back (changed on another PC after the delete): ' + few(r.restored));
    if (r.conflicts.length) parts.push('changed on both sides — choose in ▤ Projects: ' + few(r.conflicts));
    if (r.held.length) parts.push('left as they are: ' + r.held.slice(0, 6).join('; '));
    if (r.asleep.length) parts.push(r.asleep.length + ' on GitHub are in Deleted projects on this PC and were left alone (restore them in ▤ Projects → Deleted projects, or delete their folder on GitHub): ' + few(r.asleep));
    if (r.aliases) parts.push(`${r.aliases} duplicate GitHub folder${r.aliases===1?'':'s'} skipped`);
    if (r.skipped.length) parts.push('empty, not uploaded: ' + r.skipped.length);
    return parts.join(' · ') + '.';
  }
  async function ghSyncNow() {
    const st = $('#ghStatus'), say = t => { st.textContent = t; }; ghBusy(true);
    try {
      let r = await ghSync(say);
      // more than two deletes in one sync are held back until the user says so
      const waiting = r.held.filter(h => /deleted here: not yet|deleted on another PC: still/.test(h));
      if (waiting.length && confirm(waiting.length + ' more delete' + (waiting.length === 1 ? '' : 's') + ' wait' + (waiting.length === 1 ? 's' : '') + ' to be carried over:\n\n' + waiting.join('\n') + '\n\nCarry them over now? (Deleted designs stay in Deleted projects and in the GitHub history.)')) {
        const r2 = await ghSync(say, { maxRemovals: 1000 });
        r2.removedThere = r.removedThere.concat(r2.removedThere); r2.removedHere = r.removedHere.concat(r2.removedHere); r2.up = r.up.concat(r2.up); r2.down = r.down.concat(r2.down); r = r2;
      }
      st.textContent = ghReport(r);
      if (Projects.show && !$('#projModal').classList.contains('hidden')) Projects.show();
    } catch (e) { st.textContent = e.message; }
    finally { ghBusy(false); }
  }
  // on unless it was switched off (older versions: off until switched on)
  const ghAutoOn = () => { try { const v = localStorage.getItem('cp.github.auto'); return v === null || v === '1'; } catch (e) { return false; } };
  let ghAutoT = null, ghAutoBusy = false, ghAutoAgain = false;
  function ghPaint(text, cls) { const b = $('#ghBtn'); if (b) { b.textContent = text; b.className = 'cloudbtn ghbtn ' + (cls || ''); } }
  function ghPaintIdle() { ghPaint(GitHub.getToken() ? '⌥ ' + (GitHub.account() || 'GitHub') : '⌥ GitHub', GitHub.getToken() && GitHub.getRepo() ? 'ok' : ''); }
  // after every project autosave: a few seconds later the design goes to GitHub (only when auto-save is on)
  function ghAutoSaved() {
    if (!ghAutoOn() || !GitHub.getToken() || !GitHub.getRepo()) return;
    clearTimeout(ghAutoT); ghAutoT = setTimeout(ghAutoRun, 15000);
  }
  async function ghAutoRun() {
    if (ghAutoBusy) { ghAutoAgain = true; return; }
    ghAutoBusy = true; ghPaint('⌥ saving…', 'busy');
    try { const r = await ghSave({ light: true }); ghPaint('⌥ ' + (GitHub.account() || 'GitHub') + ' ✓', 'ok'); if (r.loaded) toast('GitHub had a newer version of this design (saved from another PC): it is open now.', 9000); else if (r.changed) toast(`Saved to GitHub: ${r.folder} (${r.changed} changed files)`, 4000); }
    catch (e) { ghPaint(e.conflict ? '⌥ GitHub ⚠' : '⌥ GitHub !', 'error'); if (!e.conflict) toast('GitHub auto-save: ' + e.message, 9000); }
    finally { ghAutoBusy = false; if (ghAutoAgain) { ghAutoAgain = false; ghAutoRun(); } }
  }
  // keep this PC and GitHub the same without being asked: at start, when the window gets the focus again and every
  // ten minutes. Designs made on another PC arrive before they are edited here; conflicts are shown, never decided.
  let ghAutoSyncAt = 0, ghAutoSyncing = false;
  async function ghAutoSync(force) {
    if (!ghAutoOn() || !GitHub.getToken() || !GitHub.getRepo() || !Projects.online || ghAutoSyncing || document.hidden) return;
    if (!force && Date.now() - ghAutoSyncAt < 180000) return;
    ghAutoSyncAt = Date.now(); ghAutoSyncing = true; ghPaint('⌥ syncing…', 'busy');
    try {
      const r = await ghSync(() => { });
      const did = [];
      if (r.down.length) did.push(r.down.length + ' loaded from GitHub (' + r.down.slice(0, 3).join(', ') + (r.down.length > 3 ? ' …' : '') + ')');
      if (r.up.length) did.push(r.up.length + ' sent to GitHub');
      if (r.removedHere.length) did.push(r.removedHere.length + ' moved to Deleted projects (deleted on another PC)');
      if (r.removedThere.length) did.push(r.removedThere.length + ' removed from GitHub (deleted here)');
      if (did.length) toast('GitHub sync: ' + did.join(' · '), 8000);
      ghPaint('⌥ ' + (GitHub.account() || 'GitHub') + (r.open ? ' ⚠' : ' ✓'), r.open ? 'error' : 'ok');
    } catch (e) { ghPaint('⌥ GitHub !', 'error'); console.warn('GitHub sync:', e); }
    finally { ghAutoSyncing = false; }
  }
  setTimeout(() => ghAutoSync(true), 6000);
  setInterval(() => ghAutoSync(false), 600000);
  window.addEventListener('focus', () => setTimeout(() => ghAutoSync(false), 1500));
  window.GitHubAuto = { saved: ghAutoSaved };

  // the dialog: sign in (or paste a token) → choose or create a repository → save the design
  function ghRepoChanged() {
    const v = $('#ghRepo').value, isNew = v === '__new';
    $('#ghNewBox').style.display = isNew ? '' : 'none';
    $('#ghUse').textContent = isNew ? 'Create private repository' : 'Use this repository';
    $('#ghUse').disabled = !v;
    $('#ghRepoHint').textContent = isNew ? 'It is created as a private repository in your account.' : '';
  }
  async function ghLoadRepos() {
    const sel = $('#ghRepo'), cur = GitHub.getRepo();
    sel.innerHTML = '<option value="">Loading your repositories…</option>';
    try {
      const list = await GitHub.listRepos();
      sel.innerHTML = '<option value="">— choose a repository —</option>' + list.map(r => `<option value="${esc(r.full)}">${esc(r.full)}${r.private ? ' (private)' : ''}</option>`).join('') + '<option value="__new">+ New repository…</option>';
      sel.value = cur && list.some(r => r.full === cur) ? cur : '';
    } catch (e) { sel.innerHTML = '<option value="">Could not load repositories</option><option value="__new">+ New repository…</option>'; $('#ghStatus').textContent = e.message; }
    ghRepoChanged(); ghShowSave();
  }
  function ghShowSave() {
    const repo = GitHub.getRepo(), box = $('#ghSaveBox');
    box.style.display = repo ? '' : 'none';
    if (repo) $('#ghWhere').textContent = `Saved in ${repo}, in the folder “${ghFolder()}” (each design has its own folder).`;
    $('#ghAuto').checked = ghAutoOn();
  }
  function ghRefresh() {
    const signedIn = !!GitHub.getToken();
    const hasAccount = signedIn || !!GitHub.getIdToken();
    $('#ghOut').style.display = signedIn ? 'none' : '';
    $('#ghIn').style.display = signedIn ? '' : 'none';
    $('#ghAccount').style.display = hasAccount ? '' : 'none';
    $('#ghOauth').style.display = GitHub.oauthAvailable() ? '' : 'none';
    $('#ghWho').textContent = hasAccount ? 'Signed in as ' + (GitHub.account() || 'GitHub account') : '';
    if (signedIn) ghLoadRepos(); else $('#ghSaveBox').style.display = 'none';
    ghPaintIdle();
  }
  function openGithub() {
    const m = $('#ghModal'); if (!m) return;
    $('#ghStatus').textContent = ''; $('#ghLink').innerHTML = ''; $('#ghToken').value = '';
    ghRefresh();
    m.classList.remove('hidden');
  }
  async function ghUseRepo() {
    const v = $('#ghRepo').value, st = $('#ghStatus'), btn = $('#ghUse'); btn.disabled = true;
    try {
      if (v === '__new') {
        st.textContent = 'Creating the repository…';
        const full = await GitHub.createRepo($('#ghNewName').value);
        GitHub.setRepo(full); st.textContent = `Created ${full}. Press Save design now.`;
      } else { GitHub.setRepo(v); st.textContent = `Designs will be saved in ${v}.`; }
      await ghLoadRepos(); ghPaintIdle();
    } catch (e) { st.textContent = e.message; }
    finally { btn.disabled = false; }
  }
  async function ghSaveNow() {
    const st = $('#ghStatus'), go = $('#ghGo'); go.disabled = true; $('#ghLink').innerHTML = '';
    try {
      const r = await ghSave({ light: false, onStep: t => st.textContent = t });
      st.textContent = r.changed ? `Saved ${r.changed} changed files to ${r.repo}/${r.folder}.${r.skipped.length ? ' Not included: ' + r.skipped.join('; ') : ''}` : `No changes since the last save (${r.repo}/${r.folder}).`;
      $('#ghLink').innerHTML = `<a href="${r.url}" target="_blank" rel="noopener">Open the folder on GitHub ↗</a>`;
      ghPaintIdle();
    } catch (e) { st.textContent = e.message; }
    finally { go.disabled = false; }
  }
  // every design stored on this PC, each in its own folder: a design that is not open is opened in turn (its unsaved
  // edits are stored first, as always), then the design that was open is opened again
  async function ghSaveAllRaw(st, light = false) {
    const repo = GitHub.getRepo(); if (!repo) throw new Error('Choose a repository first');
    if (!Projects.online) throw new Error('Saving all designs needs the app to run with server.py (the designs are read from this PC)');
    const list = await (await fetch('/api/projects')).json();
    const first = Model.S.id || '', res = { saved: 0, same: 0, empty: [], failed: [] };
    for (let i = 0; i < list.length; i++) {
      const p = list[i], label = p.name || 'Untitled';
      st.textContent = `Design ${i + 1} of ${list.length}: ${label}…`;
      try {
        if (Model.S.id !== p.id) await Projects.openId(p.id);
        if (!Model.S.components.length) { res.empty.push(label); continue; }
        const r = await ghSaveRaw({ light, onStep: t => st.textContent = `${i + 1}/${list.length} ${label}: ${t}` });
        if (r.changed) res.saved++; else res.same++;
      } catch (e) { res.failed.push(label + ' (' + e.message + ')'); }
    }
    if (first && Model.S.id !== first) { try { await Projects.openId(first); } catch (e) { } }
    return res;
  }
  const ghSaveAll = (st, light) => ghQueued(() => ghSaveAllRaw(st, light));
  async function ghSaveAllNow() {
    const st = $('#ghStatus'), btn = $('#ghSaveAll'), go = $('#ghGo'); btn.disabled = go.disabled = true; $('#ghLink').innerHTML = '';
    try {
      const r = await ghSaveAll(st);
      const parts = [`${r.saved} saved`, `${r.same} unchanged`];
      if (r.empty.length) parts.push('empty, not saved: ' + r.empty.join(', '));
      if (r.failed.length) parts.push('failed: ' + r.failed.join('; '));
      st.textContent = parts.join(' · ') + '.';
      ghPaintIdle();
    } catch (e) { st.textContent = e.message; }
    finally { btn.disabled = go.disabled = false; }
  }
  // Claude (MCP save_to_github): the open design, or every design on this PC (all); answers for the server to pass on
  async function ghFromClaude(args) {
    if (!GitHub.getToken() || !GitHub.getRepo()) return { error: 'GitHub is not set up in the app: sign in and choose a repository in the ⌥ GitHub dialog first' };
    try {
      if (args.all) { const r = await ghSaveAll({ textContent: '' }, !args.full); return { ok: true, mode: 'all', repo: GitHub.getRepo(), saved: r.saved, unchanged: r.same, empty: r.empty, failed: r.failed }; }
      const r = await ghSave({ light: !args.full, onStep: () => { } });   // light: no images, PDFs or enclosure files (they change on every export)
      ghPaintIdle();
      return { ok: true, mode: 'design', repo: r.repo, folder: r.folder, changed: r.changed, url: r.url, skipped: r.skipped };
    } catch (e) { return { error: e.message }; }
  }
  window.CPGitHubFromClaude = ghFromClaude;
  // ---------- Components: every part of the design in one searchable list ----------
  let compHits = [];
  function compRows() {
    const S = Model.S, sheets = Sch.sheets(), netsOf = {};
    for (const [n, pins] of Object.entries(S.nets || {})) for (const p of pins) {
      const i = p.lastIndexOf('.'), ref = p.slice(0, i); (netsOf[ref] = netsOf[ref] || []).push({ net: n, pin: p.slice(i + 1) });
    }
    return S.components.map(c => {
      const nets = netsOf[c.ref] || [], sheet = (sheets[Model.sheetOf(c)] || {}).name || 'Main', lcsc = Model.lcscOf(c) || '';
      const text = [c.ref, c.type, c.value, c.footprint, c.name, lcsc, sheet, ...nets.flatMap(x => [x.net, x.pin, c.ref + '.' + x.pin])].join(' ').toLowerCase();
      return { c, nets, sheet, lcsc, text };
    });
  }
  function compShow() {
    const q = $('#compSearch').value.trim().toLowerCase().split(/\s+/).filter(Boolean), all = compRows();
    compHits = all.filter(r => q.every(t => r.text.includes(t)));
    $('#compCount').textContent = all.length ? `${compHits.length} of ${all.length} parts` : 'No parts in this design yet';
    $('#compList').innerHTML = all.length ? `<div class="comp-row comp-head"><span>Ref</span><span>Value</span><span>Part</span><span>Footprint</span><span>LCSC</span><span>Sheet</span></div>` +
      compHits.map((r, i) => `<button class="comp-row" data-i="${i}"><span><b>${esc(r.c.ref)}</b></span><span>${esc(r.c.value || '')}</span><span>${esc(r.c.type || '')}</span><span>${esc(r.c.footprint || '')}</span><span>${esc(r.lcsc)}</span><span>${esc(r.sheet)}</span>` +
        `<span class="cnets">${r.nets.length ? esc([...new Set(r.nets.map(x => x.net))].join(', ')) : 'no nets'}</span></button>`).join('') : '';
    $('#compList').querySelectorAll('.comp-row[data-i]').forEach(b => b.onclick = () => compGo(compHits[+b.dataset.i]));
  }
  // go to a part in the schematic: switch view and sheet, select it, zoom to it
  function compGo(r) {
    if (!r) return;
    $('#compModal').classList.add('hidden');
    if (view !== 'sch') showView('sch');
    const sh = Model.sheetOf(r.c);
    if (Sch.ui.sheet !== sh) Sch.setSheet(sh);
    Sch.select(r.c.ref);
    if (r.c.x != null) Sch.vp.fit([r.c.x - 25, r.c.y - 25, r.c.x + 25, r.c.y + 25], 60);
  }
  function compOpen() { $('#compModal').classList.remove('hidden'); const s = $('#compSearch'); s.value = ''; compShow(); s.focus(); }
  async function ghPasteToken() {
    const t = $('#ghToken').value.trim(), st = $('#ghStatus'); if (!t) { st.textContent = 'Paste a token first.'; return; }
    GitHub.setToken(t);
    try { await GitHub.check(); st.textContent = 'Signed in.'; ghRefresh(); }
    catch (e) { GitHub.setToken(''); st.textContent = e.message; }
  }

  // every project in one zip: <name>.circuit.json each (import it again with Projects → Import)
  async function exportAllProjects() {
    try { await Projects.saveNow(); } catch (e) { }
    let ps; try { const r = await fetch('/api/projects'); if (!r.ok) throw new Error(r.statusText); ps = await r.json(); } catch (e) { ps = null; }
    if (!Array.isArray(ps)) { exportAs('json'); toast('No project store here — downloaded the open project only'); return; }
    if (!ps.length) { toast('No projects to export'); return; }
    toast(`Collecting ${ps.length} project${ps.length > 1 ? 's' : ''}…`, 20000);
    const files = {}, used = new Set(), errs = [];
    for (const p of ps) {
      try {
        const r = await fetch('/api/projects/' + p.id); if (!r.ok) throw new Error(r.statusText); const d = await r.json();
        const b = String(d.name || p.name || 'Untitled').replace(/[\\/:*?"<>|]+/g, '_').trim().slice(0, 80) || 'Untitled';
        let n = b, k = 2; while (used.has(n.toLowerCase())) n = b + ' (' + k++ + ')'; used.add(n.toLowerCase());
        files[n + '.circuit.json'] = JSON.stringify(d, null, 1);
      } catch (e) { errs.push((p.name || p.id) + ': ' + e.message); }
    }
    const day = new Date().toISOString().slice(0, 10), n = Object.keys(files).length;
    download('CircuitPilot-all-projects-' + day + '.zip', makeZip(files), 'application/zip');
    toast(`Downloaded ${n} project${n > 1 ? 's' : ''} (one .circuit.json each) in one zip — import it on any PC with Projects → Import${errs.length ? ' · failed: ' + errs.join('; ') : ''}`, 10000);
  }
  function exportAs(kind) {
    const S = Model.S;
    try {
      if (kind === 'json') download(fname('.circuit.json'), JSON.stringify(S, null, 1), 'application/json');
      if (kind === 'alljson') { exportAllProjects().catch(e => toast('Export failed: ' + e.message, 8000)); return; }
      if (kind === 'gerber') { gerberCheck(); return; }
      if (kind === 'svg') download(fname('-schematic.svg'), Sch.exportSVG(), 'image/svg+xml');
      if (kind === 'easyedarules') {
        download(fname('-RULES_EasyEDA-Pro.json'), EasyEDA.proRulesText(), 'application/json');
        toast('EasyEDA Pro design rules saved (this board’s own rules). In EasyEDA Pro: Design → Design Rule → Import, choose the file, then run DRC.', 9000);
        return;
      }
      if (kind === 'easyeda' || kind === 'easyedaproj' || kind === 'easyedapcb') {
        if (!S.components.length) throw new Error('The schematic is empty');
        easyedaExport(kind === 'easyedaproj' ? 'project' : kind === 'easyedapcb' ? 'pcb' : 'sch');
        return;
      }
      if (kind === 'all') { exportAll().catch(e => toast('Export failed: ' + e.message, 8000)); return; }
      if (kind === 'github') { openGithub(); return; }
      if (kind === 'pcbpdf') { toast('Making the PCB drawing…', 8000); PcbPdf.export().then(r => toast(`PCB drawing saved: ${r.pages} pages, ${r.scale === 1 ? 'true scale 1:1 — print at 100% (actual size)' : 'scaled to fit the page'}`, 9000)).catch(e => toast('PDF failed: ' + e.message, 8000)); return; }
      if (kind === 'pcbsvg') { if (!S.board.w) throw new Error('No PCB yet'); if (view !== 'pcb') Pcb.render(); download(fname('-pcb.svg'), Pcb.exportSVG(), 'image/svg+xml'); }
      if (kind === 'bomjlc') { jlcBom(); return; }
      if (kind === 'cpl') { download(fname('-CPL-JLCPCB.csv'), cplCsv(), 'text/csv'); toast('CPL saved: on JLCPCB click “Add CPL File” next to the BOM, then check the part rotations in the preview', 8000); return; }
      if (kind === 'bom') {
        const g = {};
        for (const c of S.components) { const k = [c.type, c.value, c.footprint].join('|'); (g[k] = g[k] || []).push(c.ref); }
        const csv = 'Qty,References,Type,Value,Footprint\n' + Object.entries(g).map(([k, refs]) => { const [t, v, f] = k.split('|'); return `${refs.length},"${refs.join(' ')}",${t},"${v.replace(/"/g, '""')}",${f}`; }).join('\n');
        download(fname('-bom.csv'), csv, 'text/csv');
      }
      if (kind === 'net') {
        let s = '(export (version "E")\n  (design (source "CircuitPilot"))\n  (components\n';
        for (const c of S.components) s += `    (comp (ref "${c.ref}") (value "${c.value}") (footprint "${c.footprint}"))\n`;
        s += '  )\n  (nets\n';
        Object.entries(S.nets).forEach(([n, keys], i) => { s += `    (net (code "${i + 1}") (name "${n}")\n` + keys.map(k => { const [r, p] = [k.slice(0, k.indexOf('.')), k.slice(k.indexOf('.') + 1)]; return `      (node (ref "${r}") (pin "${p}"))`; }).join('\n') + ')\n'; });
        download(fname('.net'), s + '  )\n)\n');
      }
    } catch (e) { toast(e.message); }
  }

  // ---------- init ----------
  function init() {
    Sch.init($('#schSvg')); Pcb.init($('#pcbSvg')); PcbView.bindBar();
    Sch.ui.onSelect = () => { syncFromSch(); renderProps(); }; Pcb.ui.onSelect = () => { syncFromPcb(); renderProps(); };
    Sch.ui.onContext = showCtx; PcbView.ui.onContext = showCtx;
    document.addEventListener('mousedown', e => { if (!e.target.closest('#ctxMenu')) hideCtx(); }, true);
    window.addEventListener('blur', hideCtx); window.addEventListener('resize', hideCtx);
    let saved = null; try { saved = localStorage.getItem('cp.design'); } catch (e) { }
    if (saved) try { Model.load(saved); } catch (e) { }
    // drags fire 'move' on every mouse event: redraw at most once per frame so big boards stay smooth
    let moveFrame = 0;
    Model.subscribe(kind => {
      if (kind !== 'move') { Pcb.ui.drc = null; if (moveFrame) { cancelAnimationFrame(moveFrame); moveFrame = 0; } renderAll(); return; }
      if (!moveFrame) moveFrame = requestAnimationFrame(() => { moveFrame = 0; if (view === 'sch') Sch.render(); else if (view === 'pcb') Pcb.render(); });
    });
    initTheme();
    PartEditor.init();
    // tell open tabs (phone, other PCs) when the app has been updated
    (async () => {
      const ver = async () => { try { return (await (await fetch('/api/version')).json()).version; } catch (e) { return null; } };
      const mine = await ver(); if (!mine) return;
      setInterval(async () => {
        const v = await ver(); if (!v || v === mine || $('#updBar')) return;
        const b = document.createElement('div'); b.id = 'updBar';
        b.innerHTML = 'CircuitPilot was updated. <button>Reload now</button>'; b.querySelector('button').onclick = () => location.reload();
        document.body.appendChild(b);
      }, 30000);
    })();
    Engine.env.myLib = () => Projects.myLib;
    Engine.env.savePart = def => Projects.savePart(def).then(() => renderParts());
    Engine.env.route = runRouter;
    Engine.env.shape = (code, opts) => EncView.runScript(code, opts);
    Engine.env.searchKey = () => AI.settings.braveKey;
    // web version (no server.py): mark the page, and redraw the provider routes once that is known
    AI.onWeb().then(w => { document.body.classList.toggle('web', w); try { provRender(); } catch (e) { } });
    Engine.env.render = renderForAI;
    Engine.env.exportAll = exportAll;
    Engine.env.saveFiles = (files, name) => download(name, makeZip(files));
    Engine.env.ui = what => { if (what === 'fit-sch') Sch.fit(); if (what === 'show-pcb') { showView('pcb'); Pcb.fit(); } if (what === 'show-enc') { showView('enc'); EncView.rebuild(); } if (what === 'show-doc') showView('doc'); };
    EncView.init(); Pcb3D.init(); DocView.init();
    $('#btn3d').onclick = () => { DesignSketch.close(); const on = !Pcb3D.ui.on; PcbView.setVisible(!on); Pcb3D.setOn(on); };
    initKnowledge();
    Projects.init().then(() => { renderParts(); if (typeof Cloud !== 'undefined') Cloud.init(); });
    if (typeof Pilots !== 'undefined') Pilots.init();
    Folder.init();

    renderParts(); renderModels(); setMode('agent'); renderChat(); renderAll(); AI.probeContext().then(updateCtx).catch(() => { });
    requestAnimationFrame(() => Sch.fit());

    $('#partSearch').oninput = () => { renderParts(); searchDb($('#partSearch').value); };
    $('#partSearch').onkeydown = e => { if (e.key === 'Enter') { clearTimeout(dbTimer); searchDb($('#partSearch').value); } };
    $('#btnLibrary').onclick = () => LibPanel.open($('#partSearch').value.trim());
    $('#partList').addEventListener('dragstart', e => {
      const ml = e.target.closest('.mylib'), d = e.target.closest('.dbpart'), b = e.target.closest('.part');
      if (ml) LibPanel.dragData(e, 'lib', ml.dataset.key); else if (d) LibPanel.dragData(e, 'db', d.dataset.lcsc); else if (b) LibPanel.dragData(e, 'type', b.dataset.type);
    });
    LibPanel.initDrop($('#schSvg'), (x, y) => Sch.vp.toWorld(x, y));
    $('#partList').onclick = e => {
      const ed = e.target.closest('[data-edit]'); if (ed) { const m = Projects.myLib.find(p => p.key === ed.dataset.edit); if (m) PartEditor.open(m, { key: m.key, saveLib: true, allowPlace: true }); return; }
      const dl = e.target.closest('[data-del]'); if (dl) { if (confirm('Remove this part from My Library? (Designs that use it keep their copy.)')) Projects.deletePart(dl.dataset.del).then(renderParts).catch(err => toast(err.message)); return; }
      const ml = e.target.closest('.mylib'); if (ml) { placeLibPart(ml.dataset.key); return; }
      const d = e.target.closest('.dbpart'); if (d) { placeDbPart(d.dataset.lcsc); return; }
      const b = e.target.closest('.part'); if (b) { if (view !== 'sch') showView('sch'); placeBuiltin(b.dataset.type); }
    };
    $$('.tab[data-view]').forEach(b => b.onclick = () => showView(b.dataset.view));
    // phones: one panel at a time (Parts / Design / AI Copilot), switched from the bar at the bottom
    document.body.dataset.mpanel = 'editor';
    $$('#mobNav [data-mp]').forEach(b => b.onclick = () => setPanel(b.dataset.mp));
    // picking a part on a phone goes straight to the drawing to place it
    $('#partList').addEventListener('click', e => { if (mobile() && e.target.closest('.part, .dbpart')) setTimeout(() => setPanel('editor'), 50); });
    $('#btnLayout').onclick = () => { Model.mutate(() => Model.autoLayout()); Sch.fit(); };
    $('#btnOrganize').onclick = () => { Model.mutate(() => Model.organize()); Sch.fit(); toast('Schematic organized — Undo (Ctrl+Z) brings the old layout back'); };
    $('#btnDbParts').onclick = async () => { toast('Loading JLCPCB parts…', 15000); const r = await Engine.useDatabaseParts(); toast(r.converted.length ? `${r.converted.length} parts now use real JLCPCB footprints${r.failed.length ? ' · ' + r.failed.length + ' failed' : ''}` : 'Every part already uses a database footprint', 6000); };
    $('#btnFitS').onclick = () => Sch.fit(); $('#btnFitP').onclick = () => Pcb.fit();
    $('#connStyle').onchange = e => Model.mutate(() => { Model.S.connStyle = e.target.value; });
    $('#btnErc').onclick = () => { renderStatus(); $('#ercLink').click(); };
    $('#btnComps').onclick = compOpen;
    $('#btnFirmware').onclick = () => Firmware.open(); Firmware.mount();
    $('#compClose').onclick = () => $('#compModal').classList.add('hidden');
    $('#compSearch').oninput = compShow;
    $('#compSearch').onkeydown = e => { if (e.key === 'Enter') compGo(compHits[0]); if (e.key === 'Escape') $('#compModal').classList.add('hidden'); };
    const routeMsg = r => r && r.routing && r.routing.stopped ? `Stopped — kept the best routing found (${r.routing.unrouted ? r.routing.unrouted + ' nets unrouted' : 'all nets routed'})` : r && r.routing ? `Routed ${r.routing.routed}/${r.routing.total} nets${r.routing.failed.length ? ' — unrouted: ' + r.routing.failed.join(', ') : ''}${r.routing.necked_down && r.routing.necked_down.length ? ' · necked down: ' + r.routing.necked_down.join(', ') : ''}${r.routing.seconds ? ` · ${r.routing.seconds}s` : ''}` : 'Placed — press Route';
    const runPcb = async (place, noRoute) => { try { const r = await runRouter({ place, opt: { noRoute } }); Pcb.fit(); const pl = r && r.placement, bad = pl && pl.fits === false; toast(placementMessage(pl, routeMsg(r)), bad ? 12000 : 6000); if (!noRoute) showDrc(); } catch (e) { toast(e.message); } };
    // empty Board W×H boxes = size the board to the parts; otherwise the outline is kept and the parts are fitted inside
    const boardWH = () => { const w = +$('#boardW').value || 0, h = +$('#boardH').value || 0; return w > 0 && h > 0 ? { w, h } : { fit: true }; };
    $('#btnGen').onclick = () => runPcb(boardWH(), false);
    $('#btnPlace').onclick = () => {};   // menu: AI place / quick place
    $$('[data-place]').forEach(b => b.onclick = () => { document.activeElement && document.activeElement.blur(); if (b.dataset.place === 'ai') aiPlace(); else runPcb({ ...boardWH(), grow_to_fit: true }, true); });
    $('#btnRoute').onclick = () => {
      if (Pcb.pendingFootprints().length) {
        const r = updateFromSchematic();
        if (!r || r.no_room.length || r.no_footprint.length) return;
      }
      runPcb(null, false);
    };
    $('#btnPlaceRoute').onclick = placeAndRoute;
    $('#placeRouteStop').onclick = () => stopRouter?.();
    $('#placeRouteProgress').addEventListener('cancel', e => { e.preventDefault(); stopRouter?.(); });
    $('#btnSync').onclick = updateFromSchematic;
    $('#btnRules').onclick = openRules; $('#btnDrc').onclick = () => showDrc(true);
    // a DRC marker clicked on the board: that problem in the DRC list
    Pcb.ui.onDrc = i => { const m = (Pcb.ui.drc.violations[i] || {}).msg; if (!$('#props [data-v]')) { const d = showDrc(); i = d.violations.findIndex(v => v.msg === m); } gotoDrc(i); };
    $('#btnPourGnd').onclick = () => {
      const S = Model.S, net = S.nets.GND ? 'GND' : prompt('Net for the copper pour', Object.keys(S.nets)[0] || 'GND');
      if (!net) return;
      try { Model.mutate(() => Pcb.addPour({ net, layer: 'both' })); showView('pcb'); toast(`${net} poured on both layers`); } catch (e) { toast(e.message); }
    };
    $('#btnPanel').onclick = () => {
      const P = Model.S.board.panel, cur = P && P.boards ? P.boards.map(b => b.name + '=' + b.w + 'x' + b.h).join(', ') : 'A=30x25, B=25x25';
      const a = prompt('Several boards on one PCB, joined by break-off tabs (cut off after delivery).\nBoards in order, name=width x height in mm:', cur); if (a == null) return;
      try {
        const boards = a.split(/[,;]+/).map(t => t.trim()).filter(Boolean).map((t, i) => { const m = /^(?:([^=]+)=)?\s*([\d.]+)\s*[x×*]\s*([\d.]+)$/i.exec(t); if (!m) throw new Error('Could not read "' + t + '" (use name=WxH, e.g. A=30x25)'); return { name: (m[1] || String.fromCharCode(65 + i)).trim(), w: +m[2], h: +m[3] }; });
        const r = Model.mutate(() => Pcb.setPanel({ boards }));
        App.toast('Panel ' + r.w + ' × ' + r.h + ' mm: boards ' + r.boards.map(b => b.name).join(', ') + '. In the schematic, choose each sheet\'s PCB in the sheet bar, then place the parts.', 8000);
      } catch (e) { App.toast(e.message, 7000); }
    };
    $('#btnShape').onclick = () => { const b = Model.S.board, sh = b.shape || { type: 'rect' }; $('#shType').value = sh.type; $('#shW').value = b.w || ''; $('#shH').value = b.h || ''; $('#shR').value = sh.r || (sh.type === 'rounded' ? 3 : 0); $('#shapeModal').classList.remove('hidden'); };
    $('#shapeClose').onclick = () => $('#shapeModal').classList.add('hidden');
    $('#shApply').onclick = () => {
      const type = $('#shType').value;
      if (type === 'polygon' && !(Model.S.board.shape && Model.S.board.shape.pts)) { $('#shDraw').click(); return; }
      try {
        const r = Model.mutate(() => Pcb.setBoardShape({ shape: type, width: +$('#shW').value, height: +$('#shH').value, corner_radius: +$('#shR').value, points: Model.S.board.shape && Model.S.board.shape.pts }));
        $('#shapeModal').classList.add('hidden'); showView('pcb'); Pcb.fit();
        toast(r.outside.length ? `⚠ Outside the outline: ${r.outside.join(', ')} — Generate PCB or move them` : 'Board outline updated');
      } catch (e) { toast(e.message); }
    };
    $('#shDraw').onclick = () => { $('#shapeModal').classList.add('hidden'); showView('pcb'); PcbView.drawOutline(+$('#shR').value); };
    initGerberCheck();
    $('#routeCancel').onclick = () => {
      if (aiPlaceCtl && !worker) { aiPlaceCtl.abort(); return; }   // stop an AI place request
      stopRouter?.();
    };
    initRules();
    $('#btnUnroute').onclick = () => Model.mutate(() => { Model.S.pcb = Object.assign({}, Model.S.pcb, { traces: [], vias: [], routed: {} }); });
    // new board size: tracks, vias, pours and the outline's shape stay (a custom outline is scaled to the new size);
    // anything the smaller board no longer holds is reported, not deleted
    const setBoard = () => {
      const w = +$('#boardW').value, h = +$('#boardH').value;
      if (!(w > 0 && h > 0)) return;
      Model.mutate(() => {
        const b = Model.S.board, sh = b.shape;
        if (sh && sh.type === 'polygon' && sh.pts && b.w > 0 && b.h > 0) {
          const kx = w / b.w, ky = h / b.h;
          Model.S.board = Object.assign({}, b, { w, h, shape: Object.assign({}, sh, { pts: sh.pts.map(q => [+(q[0] * kx).toFixed(3), +(q[1] * ky).toFixed(3)]) }) });
        } else Model.S.board = Object.assign({}, b, { w, h });
      });
      const out = p => p[0] < -0.01 || p[1] < -0.01 || p[0] > w + 0.01 || p[1] > h + 0.01;
      const P = Model.S.pcb, tOut = (P.traces || []).filter(t => (t.pts || []).some(q => out(Array.isArray(q) ? q : [q.x, q.y]))).length;
      const vOut = (P.vias || []).filter(v => out([v.x, v.y])).length;
      const cOut = Model.S.components.filter(c => c.pcb && c.pcb.placed !== false && c.pcb.x != null && out([c.pcb.x, c.pcb.y])).map(c => c.ref);
      if (tOut || vOut || cOut.length) toast(`Board ${w} × ${h} mm — outside the new outline: ${[cOut.length ? cOut.length + ' part' + (cOut.length > 1 ? 's' : '') + ' (' + cOut.slice(0, 8).join(', ') + (cOut.length > 8 ? '…' : '') + ')' : '', tOut ? tOut + ' track' + (tOut > 1 ? 's' : '') : '', vOut ? vOut + ' via' + (vOut > 1 ? 's' : '') : ''].filter(Boolean).join(', ')}. Your routing is kept: move them in (Quick place keeps parts inside) and re-route what DRC reports.`, 9000);
    };
    $('#boardW').onchange = setBoard; $('#boardH').onchange = setBoard;
    $$('[data-layer]').forEach(cb => cb.onchange = () => { Pcb.ui.show[cb.dataset.layer] = cb.checked; Pcb.render(); });
    $('#btnGerber').onclick = () => exportAs('gerber');
    // ---------- CNC milling (GRBL G-code): settings, preview, download ----------
    const CNC_F = { vbit_angle: 'cncVAngle', vbit_tip: 'cncVTip', iso_depth: 'cncIsoDepth', iso_passes: 'cncIsoPasses', iso_feed: 'cncIsoFeed', drill_feed: 'cncDrillFeed', cut_dia: 'cncCutDia', cut_step: 'cncCutStep', cut_feed: 'cncCutFeed', board_thick: 'cncThick', tabs: 'cncTabs', mirror: 'cncMirror', origin: 'cncOrigin', spindle: 'cncSpindle', drill_bits: 'cncBits', pad_relief: 'cncRelief' };
    const cncOpts = () => { const o = {}; for (const [k, id] of Object.entries(CNC_F)) { const el = $('#' + id); o[k] = el.tagName === 'SELECT' || el.type === 'text' ? el.value : +el.value; } return o; };
    let cncLast = null, cncView = 'paths';
    // toolpaths (preview.svg), the finished board flat (result-2d.svg) or in 3D (result-3d.html in a frame)
    const cncShow = () => {
      $$('[data-cv]').forEach(b => b.classList.toggle('on', b.dataset.cv === cncView));
      const el = $('#cncPreview'); if (!cncLast) { el.innerHTML = ''; return; }
      const f = cncLast.files;
      if (cncView === 'bottom' && f['bottom-preview.svg']) { el.innerHTML = f['bottom-preview.svg']; return; }
      if (cncView === 'r3d') { el.innerHTML = '<iframe class="cnc-3d" title="Milled board 3D"></iframe>'; el.firstChild.srcdoc = f['result-3d.html']; }
      else el.innerHTML = f[cncView === 'r2d' ? 'result-2d.svg' : 'preview.svg'];
    };
    $$('[data-cv]').forEach(b => b.onclick = () => { cncView = b.dataset.cv; cncShow(); });
    const cncRun = () => {
      $('#cncInfo').textContent = 'Working…'; cncLast = null;
      setTimeout(() => {
        try {
          const o = cncOpts(); try { localStorage.setItem('cp.cnc', JSON.stringify(o)); } catch (e) { }
          const r = Cnc.job(o), i = r.info; cncLast = r;
          $('[data-cv=bottom]').hidden = !i.stock;
          cncShow();
          if (i.stock) {
            $('#cncInfo').innerHTML = '<b>PCB Blank · both sides</b> · ' + i.board_mm.join(' × ') +
              ' mm · ' + i.isolation.v_bit_mm + ' mm groove · two-sided electrical check passed' +
              '<div class="muted">The download contains top and mirrored bottom isolation jobs and a registration guide.</div>';
            return;
          }
          $('#cncInfo').innerHTML = `<b>parts on the ${i.mirrored ? 'bare side — milled mirrored' : 'copper side — not mirrored'}</b> · groove ${i.isolation.v_bit_mm} mm at ${i.isolation.depth_mm} mm · board ${i.board_mm.join(' × ')} mm · job ${i.job_mm.join(' × ')} mm · ${i.isolation.rings} isolation rings · ` +
            `${i.drills.map(d => `${d.holes}× ${d.bit_mm.toFixed(2)} mm`).join(', ') || 'no drilled holes'}${i.milled_holes ? ` · ${i.milled_holes} milled holes` : ''} · ${i.cutout.passes} cutout passes, ${i.cutout.tabs} tabs · ~${i.est_minutes} min` +
            (i.warnings.length ? '<ul class="warn" style="margin:4px 0 0 16px;padding:0">' + i.warnings.map(w => `<li>${esc(w)}</li>`).join('') + '</ul>' : '') +
            `<div class="muted" style="margin-top:3px">Toolpaths: blue = isolation, red = cutout, yellow = tabs, green = X0 Y0. Result: the copper side as milled${i.mirrored ? ' (mirrored — the parts go in from the other side)' : ''}${i.smd_pad_relief ? ', SMD pads on the pour outlined with spokes' : ''}.</div>`;
        } catch (e) { $('#cncInfo').innerHTML = `<span class="bad">${esc(e.message)}</span>`; $('#cncPreview').innerHTML = ''; }
      }, 30);
    };
    $('#btnCnc').onclick = () => {
      if (!Model.S.board.w || !Pcb.placed().length) { toast('No PCB yet'); return; }
      let saved = {}; try { saved = JSON.parse(localStorage.getItem('cp.cnc') || '{}'); } catch (e) { }
      if (!saved.drill_bits) delete saved.origin;   // saved before the PCB corner became the default
      if (!saved.vbit_angle) delete saved.iso_depth;   // saved before the 0.2 mm default (0.08 left areas uncut)
      for (const [k, id] of Object.entries(CNC_F)) if (saved[k] !== undefined && k !== 'board_thick') $('#' + id).value = saved[k];
      $('#cncThick').value = Pcb.boardThickness();
      $('#cncModal').classList.remove('hidden'); cncRun();
    };
    $('#cncClose').onclick = () => $('#cncModal').classList.add('hidden');
    $('#ghClose').onclick = () => $('#ghModal').classList.add('hidden');
    $('#ghBtn').onclick = openGithub;
    $('#ghGo').onclick = ghSaveNow;
    $('#ghSaveAll').onclick = ghSaveAllNow;
    $('#ghSync').onclick = ghSyncNow;
    $('#ghLoadAll').onclick = ghLoadAllNow;
    $('#ghUse').onclick = ghUseRepo;
    $('#ghRepo').onchange = ghRepoChanged;
    $('#ghSignOut').onclick = () => {
      GitHub.signOut();
      $('#ghStatus').textContent = 'Signed out of CircuitPilot. Sign in with GitHub to choose another account.';
      $('#ghLink').textContent = ''; $('#ghToken').value = '';
      ghRefresh();
    };
    $('#ghSaveToken').onclick = ghPasteToken;
    $('#ghOauth').onclick = () => { try { GitHub.signIn(); } catch (e) { $('#ghStatus').textContent = e.message; } };
    $('#ghAuto').onchange = e => {
      try { localStorage.setItem('cp.github.auto', e.target.checked ? '1' : ''); } catch (err) { }
      if (e.target.checked && !GitHub.getRepo()) $('#ghStatus').textContent = 'Choose a repository to turn auto-save on.';
      else if (e.target.checked) { ghAutoSaved(); ghAutoSync(true); }
    };
    // back from github.com with a code: finish the sign-in, then open the dialog
    GitHub.finishSignIn().then(login => { if (login) { toast(`Signed in to GitHub as ${login}`, 6000); openGithub(); } }).catch(e => toast(e.message, 9000));
    ghPaintIdle();
    $('#cncUpdate').onclick = cncRun;
    for (const id of Object.values(CNC_F)) $('#' + id).onchange = cncRun;
    $('#cncDownload').onclick = () => {
      if (!cncLast) { cncRun(); return; }
      download(fname('-cnc.zip'), makeZip(cncLast.files));
      if (cncLast.info.stock) { toast('Both isolation jobs saved. Open README-cnc.txt for the flip and registration instructions.'); return; }
      toast('G-code saved: run 1_isolation (V-bit), then each 2_drill file (change the bit, set only Z0 again), then 3_cutout — see README-cnc.txt', 12000);
    };
    $('#btnOrderPcb').onclick = orderPcb;
    $('#btnUploadJlc').onclick = uploadPcb;

    $('#btnUndo').onclick = () => Model.undo(); $('#btnRedo').onclick = () => Model.redo();
    $('#btnProjects').onclick = () => Projects.show();
    $('#btnNew').onclick = () => {
      if (!Projects.online) { if (confirm('Start a new empty design? (You can undo.)')) { Model.mutate(() => Model.clear()); Sch.select(null); } return; }
      const n = prompt('New project name', 'New project'); if (n !== null) Projects.create(n.trim() || 'Untitled');
    };
    $('#btnSave').onclick = async () => {
      const toFolder = Folder.onSave();   // also the PC folder this project is linked to (asks for permission again if needed)
      if (!Projects.online) { if (!(await toFolder)) exportAs('json'); else toast('Saved to ' + Folder.linked); return; }
      const ok = await Projects.saveNow(), fd = await toFolder;
      toast(ok ? 'Project saved' + (fd ? ' · also in ' + Folder.linked : '') : 'Save failed — see the status next to the name');
    };
    $('#btnDownloadJson').onclick = () => { exportAs('json'); toast('Project file downloaded (.json) — open it on any PC with Projects → Import'); };
    // Save as (Ctrl+Shift+S): a copy under a new name, continuing in it
    const saveAsCopy = async () => {
      if (!Projects.online) { exportAs('json'); return; }
      const n = prompt('Save project as', (Model.S.name || 'Untitled') + ' (copy)'); if (n === null) return;
      try { await Projects.saveAs(n.trim() || 'Untitled'); } catch (e) { toast('Save as failed: ' + e.message); }
    };
    $('#btnNewPart').onclick = () => PartEditor.open(PartEditor.blankDef(), { isNew: true, saveLib: true, allowPlace: true });
    $('#fileIn').onchange = async e => {
      const f = e.target.files[0]; if (!f) return;
      try {
        // KiCad: a zipped project, or the .kicad_pcb (with its .kicad_sch sheets) picked together
        const all = [...e.target.files];
        let kc = null;
        if (all.some(x => /\.kicad_(pcb|sch|pro)$/i.test(x.name))) { kc = {}; for (const x of all) if (/\.kicad_(pcb|sch|pro)$/i.test(x.name)) kc[x.name] = await x.text(); }
        else if (/\.zip$/i.test(f.name)) {
          const buf = await f.arrayBuffer(), z = await KiCadImport.filesFromZip(buf);
          if (Object.keys(z).some(n => /\.kicad_pcb$/i.test(n))) kc = z;
          else {   // a zip of CircuitPilot projects (Export → All projects) or EasyEDA .json files; otherwise an EasyEDA Pro project (below)
            const names = (await EasyEDAPro._internal.unzip(buf)).names;
            if (names.some(n => /\.json$/i.test(n)) && !names.some(n => /\.(epru|esch|epcb|esym|efoo)$|(^|\/)project\.json$/i.test(n))) { e.target.value = ''; Projects.close(); await Folder.importZip(buf, f.name); return; }
          }
        }
        if (kc) {
          toast('Reading the KiCad project…', 20000);
          const nd = Model.blank(); nd.name = (Object.keys(kc).find(n => /\.kicad_pcb$/i.test(n)) || f.name).split('/').pop().replace(/\.(kicad_pcb|zip)$/i, ''); Model.load(nd);
          const r = Model.mutate(() => KiCadImport.importProject(kc));
          Projects.markLoaded(); await Projects.saveNow(); Projects.close(); showView('pcb'); Pcb.fit();
          toast(`Imported KiCad project: ${r.components} parts (${r.footprints} footprints), ${r.nets} nets, ${r.sheets} sheet${r.sheets > 1 ? 's' : ''}, ${r.layers}-layer PCB ${r.board_mm[0]} × ${r.board_mm[1]} mm with ${r.tracks} tracks, ${r.vias} vias, ${r.pours} pours${r.notes.length ? ' — ' + r.notes.join('; ') : ''}`, 15000);
          e.target.value = ''; return;
        }
        if (EasyEDAPro.isPro(f.name)) {   // EasyEDA Pro project → new project with schematic sheets, parts, nets and the PCB
          toast('Reading the EasyEDA Pro project…', 20000);
          const P = await EasyEDAPro.read(await f.arrayBuffer());
          let i = 0;
          if (P.boards.length > 1) {
            const list = P.boards.map((b, k) => `${k + 1}: ${b.name}${b.schematic ? ' — schematic ' + b.schematic : ''}${b.pcbName ? ' — PCB ' + b.pcbName : ''}`).join('\n');
            const a = prompt('This project has several boards. Which one to import?\n' + list, '1'); if (a === null) { toast('Import cancelled'); e.target.value = ''; return; }
            i = Math.min(P.boards.length, Math.max(1, parseInt(a, 10) || 1)) - 1;
          }
          const nd = Model.blank(); nd.name = P.boards[i].name || f.name.replace(/\.(epro2?|zip)$/i, ''); Model.load(nd);
          const r = await EasyEDAPro.importBoard(P, i);
          Projects.markLoaded(); await Projects.saveNow(); Projects.close();
          if (r.tracks || r.board_mm) { showView('pcb'); Pcb.fit(); } else Sch.fit();
          toast(`Imported ${r.format}: ${r.components} parts, ${r.nets} nets${r.sheets ? ', ' + r.sheets + ' sheet' + (r.sheets > 1 ? 's' : '') : ''}${r.board_mm ? `, PCB ${r.board_mm[0]} × ${r.board_mm[1]} mm with ${r.tracks} tracks, ${r.vias} vias` : ''}${r.notes.length ? ' — ' + r.notes.join('; ') : ''}`, 12000);
          e.target.value = ''; return;
        }
        const d = JSON.parse(await f.text()), name = f.name.replace(/\.circuit\.json$|\.json$/i, '');
        const ee = EasyEDA.isEasyEDA(d);
        if (ee === 'schematic') throw new Error('this is an EasyEDA schematic — export the PCB document from EasyEDA (File → Export → EasyEDA Source) and import that');
        if (ee) {   // EasyEDA PCB → new project with parts, footprints, nets, tracks and a generated schematic
          const nd = Model.blank(); nd.name = name; Model.load(nd);
          const r = Model.mutate(() => EasyEDA.importPcb(d));
          Projects.markLoaded(); await Projects.saveNow(); Projects.close(); showView('pcb'); Pcb.fit();
          toast(`Imported EasyEDA PCB: ${r.components} parts, ${r.nets} nets, ${r.tracks} tracks, ${r.vias} vias${r.notes.length ? ' — ' + r.notes.join('; ') : ''}`, 9000);
          e.target.value = ''; return;
        }
        await openProjectData(d, name); toast('Imported ' + f.name + ' as a new project');
      } catch (err) { toast('Could not open: ' + err.message); }
      e.target.value = '';
    };
    $('#projName').onchange = e => Model.mutate(() => { Model.S.name = e.target.value.trim() || 'Untitled'; });
    $$('[data-exp]').forEach(b => b.onclick = () => exportAs(b.dataset.exp));

    // copilot
    $$('#modeSeg button').forEach(b => b.onclick = () => setMode(b.dataset.mode));
    $('#modelSel').onchange = e => {
      const v = e.target.value;
      if (v === '__shared') { window.CPChoose(); renderModels(); return; }
      if (v === '__setup') { openSetup('gemini'); renderModels(); return; }   // not a model: open the setup dialog
      AI.saveSettings({ model: v });
    };
    $('#modelSel').addEventListener('change', showThink);
    $('#thinkSel').onchange = e => {
      AI.saveSettings({ reasoning: e.target.value });
      toast({ auto: 'Reasoning: automatic (off for compact pcbgo models, the model’s own default otherwise)', off: 'Reasoning off: answers right away', low: 'Reasoning: low', medium: 'Reasoning: medium', high: 'Reasoning: high (slower, more careful)' }[e.target.value]);
    };
    $('#btnSend').onclick = () => running && !$('#prompt').value.trim() ? AI.stop() : send();
    $('#prompt').addEventListener('input', () => { if (running) setRunning(true); });
    $('#prompt').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } };
    $('#btnNewChat').onclick = () => { if (running) return; AI.reset(); lastError = null; renderChat(); };
    // attachments: 📎 button, paste, drag & drop
    $('#btnAttach').onclick = () => $('#chatFiles').click();
    $('#chatFiles').onchange = e => { addFiles(e.target.files); e.target.value = ''; };
    $('#attachList').onclick = e => { const x = e.target.closest('.x'); if (x) { pendingFiles.splice(+x.dataset.i, 1); renderAttach(); } };
    $('#prompt').addEventListener('paste', e => { const fs = [...(e.clipboardData?.files || [])]; if (fs.length) { e.preventDefault(); addFiles(fs); } });
    const ci = $('.cp-input');
    ci.addEventListener('dragover', e => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); ci.classList.add('drop'); } });
    ci.addEventListener('dragleave', () => ci.classList.remove('drop'));
    ci.addEventListener('drop', e => { ci.classList.remove('drop'); if (e.dataTransfer.files.length) { e.preventDefault(); addFiles(e.dataTransfer.files); } });
    $('#btnWeb').onclick = () => { AI.saveSettings({ webAccess: AI.settings.webAccess === false }); updateCtx(); toast(AI.settings.webAccess ? '🌐 Web search on' : 'Web search off'); };
    $('#btnFolder').onclick = () => $('#btnKnow').click();
    $('#autoCompress').onchange = e => { AI.saveSettings({ autoCompress: e.target.checked }); updateCtx(); };
    $('#btnCompress').onclick = async () => {
      if (running) return;
      running = true; setRunning(true); infoMsg = 'Compressing the conversation…'; lastError = null; renderChat();
      try { toast((await AI.compress()) ? 'Conversation compressed' : 'Nothing to compress yet'); }
      catch (e) { lastError = 'Compress failed: ' + (e.name === 'AbortError' ? 'stopped' : e.message); }
      running = false; infoMsg = null; setRunning(false); renderChat();
    };
    $('#modelSel').addEventListener('change', () => AI.probeContext().then(updateCtx));
    Model.subscribe(k => { if (k !== 'move') updateCtx(); });
    $('#chat').onclick = e => {
      const cp = e.target.closest('button.copy');
      if (cp) {
        const H = AI.history, m = H[+cp.dataset.i]; let txt = '';
        if (cp.dataset.copy === 'msg') txt = (m && m.text) || '';
        else if (cp.dataset.copy === 'in') { const t = ((m && m.toolCalls) || []).find(c => c.id === cp.dataset.id); txt = t ? JSON.stringify(t.input, null, 2) : ''; }
        else for (const x of H) if (x.role === 'tool') for (const r of x.results) if (r.id === cp.dataset.id) txt = r.content || '';
        copyText(txt).then(() => { const o = cp.textContent; cp.textContent = '✓ Copied'; setTimeout(() => { cp.textContent = o; }, 1200); }, () => toast('Copy failed — select the text and press Ctrl+C'));
        return;
      }
      const s = e.target.closest('.sugg'); if (s) { send(s.textContent); return; }
      const im = e.target.closest('img.thumb'); if (im) { im.classList.toggle('big'); return; }
      if (e.target.closest('.exec')) { setMode('agent'); send('Execute the plan above step by step.'); return; }
      const ct = e.target.closest('.cont');
      if (ct) { send(ct.dataset.why === 'stuck' ? 'Continue the task. Do not repeat the call that kept failing: try a different approach (other arguments, another tool), or tell me what is missing.' : 'Continue.'); return; }
      const r = e.target.closest('.restore');
      if (r) { const m = AI.history[+r.dataset.i]; if (m && m.checkpoint && confirm('Restore the design to the checkpoint taken before this message? (Undo is available.)')) { Model.load(m.checkpoint, true); Sch.fit(); toast('Checkpoint restored'); } }
    };

    // settings
    $('#btnSettings').onclick = openSettings;
    $('#sCancel').onclick = () => $('#modal').classList.add('hidden');
    $('#sSave').onclick = saveSettings;
    $('#presets').onclick = e => { const b = e.target.closest('button'); if (b) { const p = AI.settings.providers.find(x => x.base === b.dataset.u); if (p) provFill(p); else { provEditing = null; $('#sPName').value = b.textContent.trim(); $('#sBase').value = b.dataset.u; $('#sOKey').value = ''; $('#sOModels').value = ''; provRender(); } fetchModelsUI(); } };
    $('#provSave').onclick = () => provSaveForm(false);
    $('#provNew').onclick = () => provFill(null);
    $('#provList').onclick = e => {
      const ed = e.target.closest('[data-pedit]'), del = e.target.closest('[data-pdel]');
      if (ed) provFill(AI.settings.providers.find(p => p.id === ed.dataset.pedit));
      if (del) { const p = AI.settings.providers.find(x => x.id === del.dataset.pdel); if (p && confirm(`Remove ${p.name}? Its key is deleted from this browser.`)) { AI.removeProvider(p.id); if (provEditing === p.id) provFill(null); provRender(); renderModels(); } }
    };
    $('#sFetch').onclick = fetchModelsUI;
    let ft; $('#sBase').oninput = $('#sOKey').oninput = () => { clearTimeout(ft); ft = setTimeout(fetchModelsUI, 600); };
    autoFetchModels();
    // first run (or no model set up in this browser): open the connect dialog
    $('#btnConnect').onclick = () => chooseOpen();
    // the two-box chooser: CircuitPilot's free AI (GitHub sign-in) or the user's own API key
    // the own-key form lives in this same dialog (the "Use your own API" panel)
    function showOwnPanel() { $('#chPicks').classList.add('hidden'); $('#chOwnPanel').classList.remove('hidden'); $('#chooseModal').classList.remove('hidden'); }
    function chooseOpen(title, sub) {
      $('#chPicks').classList.remove('hidden'); $('#chOwnPanel').classList.add('hidden'); $('#chColabPanel').classList.add('hidden'); $('#chLocalPanel').classList.add('hidden');
      if (title) $('#chTitle').textContent = title;
      if (sub) $('#chSub').textContent = sub;
      $('#chooseModal').classList.remove('hidden');
      if (GitHub.getIdToken()) {
        fetch(CP_CONFIG.relay + '/pool/status', { headers: { authorization: 'Bearer ' + GitHub.getIdToken() } })
          .then(r => r.ok ? r.json() : null).then(j => { if (j && j.limit) $('#chLimit').textContent = j.limit + ' requests a day'; }).catch(() => { });
      }
    }
    window.CPChoose = chooseOpen;
    window.CPOwnPanel = showOwnPanel;
    $('#chClose').onclick = () => $('#chooseModal').classList.add('hidden');
    async function chooseShared() {
      const st = $('#chStatus');
      if (!GitHub.getIdToken()) {
        st.className = 'muted'; st.textContent = 'Opening GitHub sign-in...';
        try { GitHub.signIn('id'); } catch (e) { st.className = 'bad'; st.textContent = 'Sign in with GitHub first (GitHub button at the top; a GitHub token works too). ' + e.message; }
        return;
      }
      st.className = 'muted'; st.textContent = 'Checking the shared AI...';
      try {
        const r = await fetch(CP_CONFIG.relay + '/pool/status', { headers: { authorization: 'Bearer ' + GitHub.getIdToken() } });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || 'The shared AI is not reachable');
        if (!j.ready) throw new Error('The shared AI has no account ready right now. Try again later, or use your own API.');
        AI.saveSettings({ model: 'shared::circuitpilot' });
        renderModels(); renderChat(); AI.probeContext().then(updateCtx);
        st.className = 'good'; st.textContent = '\u2713 Using the shared AI: ' + Math.max(0, j.limit - j.used) + ' of ' + j.limit + ' requests left today.';
        setTimeout(() => $('#chooseModal').classList.add('hidden'), 1800);
      } catch (e) { st.className = 'bad'; st.textContent = '\u2717 ' + e.message; }
    }
    $('#chShared').onclick = chooseShared;
    $('#chOwn').onclick = () => openSetup('gemini');
    // ---- pcbgo-v1 on the user's own Google Colab: the notebook serves it through a Cloudflare tunnel and links back here
    const COLAB_NB = 'https://colab.research.google.com/github/Abdelhayali/CircuitPilot/blob/main/finetune/CircuitPilot_4B_Colab.ipynb';
    function showColabPanel() { $('#chPicks').classList.add('hidden'); $('#chOwnPanel').classList.add('hidden'); $('#chColabPanel').classList.remove('hidden'); $('#chooseModal').classList.remove('hidden'); $('#ccOpen').href = COLAB_NB; }
    async function connectColab(raw, asked) {
      const st = $('#ccStatus');
      let u; try { u = new URL(String(raw || '').trim()); } catch (e) { st.className = 'bad'; st.textContent = 'That is not a web address — paste the https://….trycloudflare.com address from Colab.'; return false; }
      const tunnel = u.protocol === 'https:' && /(^|\.)trycloudflare\.com$/.test(u.hostname), local = /^(localhost|127\.0\.0\.1)$/.test(u.hostname);
      if (!tunnel && !local) { st.className = 'bad'; st.textContent = 'Only the address the CircuitPilot Colab notebook prints (https://….trycloudflare.com) can be connected here. For other servers use "Use your own API".'; return false; }
      const base = u.origin + '/v1';
      if (!asked && !confirm('Connect the AI copilot to pcbgo-v1 running in your Google Colab?\n\n' + u.origin + '\n\nYour chats and design go to that Colab session.')) return false;
      st.className = 'muted'; st.textContent = 'Checking your Colab…';
      try {
        const r = await fetch(base + '/models', { headers: { authorization: 'Bearer ollama' }, signal: AbortSignal.timeout(20000) });
        const j = await r.json().catch(() => ({}));
        const ids = (j.data || []).map(m => m.id);
        if (!r.ok || !ids.some(id => /^pcbgo/.test(id))) throw new Error(r.ok ? 'the Colab answers, but pcbgo-v1 is not loaded yet — wait for the notebook to finish' : 'no answer (HTTP ' + r.status + ')');
        // one Colab entry: the address changes every run, so the old one goes
        for (const p of (AI.settings.providers || []).filter(p => /^pcbgo-v1 on Colab/.test(p.name || ''))) AI.removeProvider(p.id);
        const model = ids.find(id => /^pcbgo/.test(id)), pid = AI.saveProvider({ name: 'pcbgo-v1 on Colab', base, key: 'ollama', models: [model] });
        AI.saveSettings({ model: pid + '::' + model });
        renderModels(); renderChat(); AI.probeContext().then(updateCtx);
        st.className = 'good'; st.textContent = '✓ Connected: the copilot now uses pcbgo-v1 on your Colab (compact tools, thinking off).';
        toast('🧪 AI: pcbgo-v1 on your Google Colab', 6000);
        setTimeout(() => $('#chooseModal').classList.add('hidden'), 2200);
        return true;
      } catch (e) { st.className = 'bad'; st.textContent = '✗ Could not reach the model: ' + e.message + '. Is the Colab notebook still running?'; return false; }
    }
    $('#chColab').onclick = showColabPanel;
    $('#ccBack').onclick = () => { $('#chColabPanel').classList.add('hidden'); $('#chPicks').classList.remove('hidden'); };
    // ---- local AI (Windows app / server.py): a GGUF model run by llama.cpp (or an external engine) on 127.0.0.1 — offline
    const LOCAL_NAME = 'Local AI (this PC)', OLD_LOCAL = /^(pcbgo-v1 on this PC|Local AI \(this PC\))$/, GB = b => (b / 1e9).toFixed(b >= 1e10 ? 1 : 2) + ' GB';
    const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    let localPoll = null, laState = null, restartRequested = false;
    // on the website (pcbgo.site) the panel drives the CircuitPilot engine on this PC (CircuitPilot.exe, port 5173)
    const LA_BASE = AI.websiteLocalOrigin, LA_SITE = !!LA_BASE;
    const LA_GET = 'https://github.com/Abdelhayali/CircuitPilot/releases/latest';
    async function localApi(op, body) {
      let r;
      try { r = await fetch(LA_BASE + '/api/localai/' + op, op === 'status' ? { cache: 'no-store' } : { method: 'POST', headers: { 'content-type': 'application/json', 'X-CircuitPilot-App': '1' }, body: JSON.stringify(body || {}) }); }
      catch (e) { throw Object.assign(new Error(LA_SITE ? 'Keep CircuitPilot open and allow this site to access the local network if prompted.' : e.message), { noEngine: LA_SITE }); }
      const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status); return j;
    }
    const laMsg = (t, cls) => { const st = $('#laStatus'); st.className = (cls || '') + ' small'; st.textContent = t; };
    function connectLocal(sv, url, model = sv.alias) {
      AI.setLocalContext(model, sv.context_size);
      updateCtx();
      const cur = (AI.settings.providers || []).find(p => OLD_LOCAL.test(p.name || ''));
      if (cur && cur.base === url && AI.settings.model === cur.id + '::' + model) return;
      const pid = AI.saveProvider({ id: cur?.id, name: LOCAL_NAME, base: url, key: LA_SITE ? '' : 'local', models: [model] });
      AI.saveSettings({ model: pid + '::' + model });
      renderModels(); renderChat(); AI.probeContext().then(updateCtx);
      toast('🖥 AI: ' + model + ' on this PC (offline)', 6000);
    }
    function renderModels_(s) {
      const d = s.download, sv = s.server;
      $('#laModels').innerHTML = s.models.map(m => {
        const dl = d.active && d.id === m.id, run = sv.running && sv.id === m.id;
        const state = m.present ? (run ? (sv.ready ? '● running' : '◌ starting') : '✓ on this PC') : dl ? 'downloading…' : m.partial ? 'paused at ' + GB(m.partial) : m.path ? '✗ file missing' : 'not downloaded';
        const btns = [
          !m.present && !m.path && !dl ? `<button data-la="download" data-id="${esc(m.id)}" class="small">${m.partial ? 'Resume' : 'Download'}</button>` : '',
          dl ? '<button data-la="cancel" class="small">Pause</button>' : '',
          m.repo ? `<button data-la="sizes" data-repo="${esc(m.repo)}" class="small" title="Other files (sizes / quantisations) of ${esc(m.repo)}">Other sizes</button>` : '',
          m.present && !m.path && !run ? `<button data-la="delete" data-id="${esc(m.id)}" class="small" title="Delete the downloaded file">Delete</button>` : '',
          m.source ? `<button data-la="remove" data-id="${esc(m.id)}" class="small" title="Take it off this list (the file stays)">Remove</button>` : '',
        ].join('');
        return `<div class="la-row${s.active === m.id ? ' on' : ''}"><label><input type="radio" name="laM" value="${esc(m.id)}"${s.active === m.id ? ' checked' : ''}><span><b>${esc(m.name)}</b>${m.engine === 'external' ? ' <span class="la-tag">own engine</span>' : ''}<br><span class="small muted">${esc(m.note || '')}</span></span></label><span class="small la-state">${esc(state)}</span><span class="la-btns">${btns}</span></div>`;
      }).join('');
    }
    function fillSettings(s) {
      const g = s.settings, set = (id, v) => { const e = $(id); if (e.type === 'checkbox') e.checked = !!v; else e.value = v == null ? '' : v; };
      set('#laDevice', g.device); set('#laNgl', g.ngl); set('#laSplit', g.split); set('#laSplitMode', g.split_mode); set('#laCtx', String(g.ctx)); set('#laKv', g.kv); set('#laFlash', g.flash);
      set('#laThreads', g.threads || ''); set('#laBatch', g.batch || ''); set('#laUbatch', g.ubatch || ''); set('#laThinking', g.thinking); set('#laMlock', g.mlock); set('#laNoMmap', g.no_mmap);
      set('#laExtra', g.extra); set('#laDir', g.models_dir); set('#laEngine', g.engine); set('#laExe', g.server_exe); set('#laExtCmd', g.external_cmd); set('#laExtCwd', g.external_cwd);
      if (![...$('#laCtx').options].some(o => o.value === String(g.ctx))) { const o = document.createElement('option'); o.value = o.textContent = String(g.ctx); $('#laCtx').appendChild(o); $('#laCtx').value = String(g.ctx); }
      renderGpus(s.devices, g.gpus);
    }
    function renderGpus(devs, sel) {
      if (!devs) { $('#laGpus').textContent = 'click Detect'; return; }
      if (!devs.length) { $('#laGpus').textContent = 'none found (the model runs on the processor)'; return; }
      const st = laState || {}, dl = st.download && st.download.active && st.download.id === 'cuda-engine';
      $('#laGpus').innerHTML = devs.map(d => d.missing
        ? `<span class="la-check" style="display:inline-flex;margin-right:10px;opacity:.75" title="${esc(d.why)}">✗ ${esc(d.name)} (${(d.mib / 1024).toFixed(0)} GB): ${esc(d.why)}</span>`
        : `<label class="la-check" style="display:inline-flex;margin-right:10px"><input type="checkbox" class="laGpu" value="${esc(d.id)}"${!sel.length || sel.includes(d.id) ? ' checked' : ''}> ${esc(d.id)}: ${esc(d.name)} (${(d.mib / 1024).toFixed(0)} GB)</label>`).join('')
        + (devs.some(d => d.missing) && !st.cuda && !dl ? ' <button id="laGetCuda" class="small" title="llama.cpp ' + esc(st.llama_build || '') + ' for NVIDIA CUDA 12.4 (about 750 MB from the llama.cpp release on GitHub, checked with SHA-256). It uses every NVIDIA card, including compute-only (TCC) ones like the Tesla V100.">Get the NVIDIA CUDA engine (750 MB)</button>' : '')
        + (devs.some(d => d.missing) && st.cuda && st.settings && st.settings.engine !== 'cuda' ? ' <span class="small">→ choose “NVIDIA CUDA” under llama.cpp below and Save</span>' : '');
    }
    async function refreshLocal(first) {
      clearTimeout(localPoll);
      let s; try { s = await localApi('status'); $('#laNoEngine').classList.add('hidden'); $('#laMain').classList.remove('hidden'); }
      catch (e) { if (e.noEngine) { $('#laNoEngine').classList.remove('hidden'); $('#laMain').classList.add('hidden'); if (!$('#chooseModal').classList.contains('hidden')) localPoll = setTimeout(() => refreshLocal(true), 4000); return; } laMsg('✗ ' + e.message, 'bad'); return; }
      const wasCuda = laState && laState.download && laState.download.active && laState.download.id === 'cuda-engine';
      laState = s; renderModels_(s);
      if (first) fillSettings(s);
      if (wasCuda && !s.download.active) {   // the CUDA engine just arrived (the server switched to it): show every card
        fillSettings(s); $('#laDetect').click();
        if (s.cuda) toast('✓ NVIDIA CUDA engine installed — every NVIDIA card is usable. Start the model again to use it.', 8000);
      }
      const d = s.download, sv = s.server, m = s.models.find(x => x.id === s.active) || {};
      const contextPending = sv.running && sv.launch_context > 0 && sv.launch_context !== s.settings.ctx;
      const restart = sv.running && sv.id === s.active && (contextPending || restartRequested);
      $('#laStart').classList.toggle('hidden', !m.present || (sv.running && sv.id === s.active && !restart));
      $('#laStop').classList.toggle('hidden', !sv.running);
      $('#laStart').textContent = restart ? 'Restart model to apply settings' : sv.running ? 'Switch to this model' : 'Start and connect';
      if (contextPending) $('#laSaved').textContent = `Saved ${s.settings.ctx.toLocaleString()} tokens. Restart the model to apply.`;
      $('#laBar').classList.toggle('hidden', !d.active); if (d.active) $('#laBar').value = d.total ? d.bytes / d.total : 0;
      if (d.active) laMsg(d.phase === 'checking' ? 'Checking the downloaded file (SHA-256)…' : d.phase === 'unpacking' ? 'Unpacking the NVIDIA CUDA engine…' : `Downloading ${d.id === 'cuda-engine' ? 'the NVIDIA CUDA engine' : (s.models.find(x => x.id === d.id) || {}).name || ''}… ${GB(d.bytes)} of ${d.total ? GB(d.total) : '?'}${d.speed ? ' · ' + (d.speed / 1e6).toFixed(1) + ' MB/s' : ''}`);
      else if (d.error) laMsg('✗ ' + d.error, 'bad');
      else if (sv.ready) {
        let url = sv.url, model = sv.alias;
        if (LA_SITE) {
          if (LA_BASE + sv.inference_path !== AI.websiteLocalBase) { laMsg('Update the CircuitPilot Windows app to use Local AI on pcbgo.site.', 'bad'); return; }
          url = AI.websiteLocalBase;
          try {
            const models = await AI.fetchModels(url);
            if (!models.includes(model)) model = models[0];
          } catch (e) { laMsg(e.message, 'bad'); return; }
        }
        const tokens = sv.context_size ? ` · ${sv.context_size.toLocaleString()} context tokens` : '';
        laMsg(`✓ ${model} is ready on this PC${tokens}`, 'good');
        connectLocal(sv, url, model);
      }
      else if (sv.running) laMsg(`Starting ${sv.alias} (loading it into the graphics card or memory: up to a few minutes for big models) … ${sv.seconds} s`);
      else if (sv.error) laMsg('✗ ' + sv.error, 'bad');
      else if (m.engine === 'external' && !s.settings.external_cmd) laMsg('This model runs on its own engine: set its start command under Hardware and llama.cpp settings → External engine command.');
      else if (!s.runtime && m.engine !== 'external') laMsg('This copy of CircuitPilot has no llama.cpp server: use the Windows app (pcbgo.site), or choose a llama-server.exe in the settings.', 'bad');
      else if (m.present) laMsg('Ready: click Start and connect.');
      else laMsg('Download the selected model first (once), or choose one you have.');
      if (d.active || (sv.running && !sv.ready)) localPoll = setTimeout(() => refreshLocal(), 1200);
    }
    function showLocalPanel() { for (const id of ['#chPicks', '#chOwnPanel', '#chColabPanel']) $(id).classList.add('hidden'); $('#chLocalPanel').classList.remove('hidden'); $('#chooseModal').classList.remove('hidden'); refreshLocal(true); }
    const localDo = (op, body) => localApi(op, body).then(() => refreshLocal()).catch(e => laMsg('✗ ' + e.message, 'bad'));
    $('#chLocal').onclick = showLocalPanel;
    $('#clBack').onclick = () => { clearTimeout(localPoll); $('#chLocalPanel').classList.add('hidden'); $('#chPicks').classList.remove('hidden'); };
    $('#laModels').addEventListener('change', e => { if (e.target.name === 'laM') localDo('settings', { active: e.target.value }); });
    $('#laModels').addEventListener('click', e => {
      const b = e.target.closest('[data-la]'); if (!b) return;
      const op = b.dataset.la, id = b.dataset.id;
      if (op === 'sizes') { $('#laHf').classList.remove('hidden'); hfFiles(b.dataset.repo); return; }
      if (op === 'delete' && !confirm('Delete the downloaded model file from this PC? You can download it again later.')) return;
      localDo(op, { id });
    });
    $('#laStart').onclick = async () => {
      if (AI.busy()) { laMsg('Wait for the current response to finish or stop it before restarting.', 'bad'); return; }
      const button = $('#laStart'); button.disabled = true;
      try {
        await localApi('start', {});
        restartRequested = false;
        $('#laSaved').textContent = '';
        await refreshLocal();
      } catch (e) { laMsg(e.message, 'bad'); }
      finally { button.disabled = false; }
    };
    $('#laStop').onclick = () => localDo('stop');
    $('#laLogBtn').onclick = async () => { const box = $('#laLog'); if (!box.classList.toggle('hidden')) box.textContent = (await localApi('log').catch(e => ({ log: e.message }))).log || '(empty)'; };
    $('#laBrowse').onclick = async () => { try { const r = await localApi('browse', { kind: 'gguf' }); if (r.path) await localDo('add_local', { path: r.path }); } catch (e) { laMsg('✗ ' + e.message, 'bad'); } };
    $('#laDirBrowse').onclick = async () => { const r = await localApi('browse', { kind: 'folder' }).catch(e => (laMsg('✗ ' + e.message, 'bad'), {})); if (r.path) $('#laDir').value = r.path; };
    $('#laExeBrowse').onclick = async () => { const r = await localApi('browse', { kind: 'exe' }).catch(e => (laMsg('✗ ' + e.message, 'bad'), {})); if (r.path) { $('#laExe').value = r.path; $('#laEngine').value = 'custom'; } };
    $('#laGpus').addEventListener('click', e => { if (e.target.id === 'laGetCuda') { e.target.disabled = true; localDo('get_cuda'); } });
    $('#laDetect').onclick = async () => { $('#laGpus').textContent = 'detecting…'; const r = await localApi('devices').catch(e => ({ devices: [] })); renderGpus(r.devices, (laState && laState.settings.gpus) || []); };
    $('#laSave').onclick = async () => {
      const num = id => +$(id).value || 0, gpus = [...document.querySelectorAll('.laGpu')], sel = gpus.filter(x => x.checked).map(x => x.value);
      const body = { device: $('#laDevice').value, ngl: num('#laNgl'), split: $('#laSplit').value.trim(), split_mode: $('#laSplitMode').value, ctx: num('#laCtx'), kv: $('#laKv').value, flash: $('#laFlash').value,
        threads: num('#laThreads'), batch: num('#laBatch'), ubatch: num('#laUbatch'), thinking: $('#laThinking').checked, mlock: $('#laMlock').checked, no_mmap: $('#laNoMmap').checked,
        extra: $('#laExtra').value, models_dir: $('#laDir').value.trim(), engine: $('#laEngine').value, server_exe: $('#laExe').value.trim(), external_cmd: $('#laExtCmd').value.trim(), external_cwd: $('#laExtCwd').value.trim(),
        gpus: gpus.length && sel.length < gpus.length ? sel : [] };
      try { const s = await localApi('settings', body); restartRequested = s.server.running; $('#laSaved').textContent = restartRequested ? 'Saved. Restart the model to apply.' : 'Saved.'; await refreshLocal(); }
      catch (e) { $('#laSaved').textContent = '✗ ' + e.message; }
    };
    // Hugging Face: search GGUF repos, list a repo's files, add + download one
    $('#laHfOpen').onclick = () => { $('#laHf').classList.toggle('hidden'); $('#laHfQ').focus(); };
    async function hfSearch() {
      const q = $('#laHfQ').value.trim(); if (!q) return;
      $('#laHfList').innerHTML = '<p class="small muted">Searching…</p>';
      try {
        const r = await localApi('hf_search', { q });
        $('#laHfList').innerHTML = r.results.length ? r.results.map(m => `<div class="la-row"><span><b>${esc(m.repo)}</b><br><span class="small muted">${m.downloads.toLocaleString()} downloads · ${esc(m.updated)}</span></span><span class="la-btns"><button class="small" data-repo="${esc(m.repo)}">Files…</button></span></div>`).join('') : '<p class="small muted">No GGUF models found.</p>';
      } catch (e) { $('#laHfList').innerHTML = `<p class="bad small">✗ ${esc(e.message)}</p>`; }
    }
    async function hfFiles(repo) {
      $('#laHfList').innerHTML = `<p class="small muted">Files of ${esc(repo)}…</p>`;
      try {
        const r = await localApi('hf_files', { repo });
        $('#laHfList').innerHTML = `<p class="small"><b>${esc(repo)}</b> — pick a file (Q4_K_M is a good start; bigger = better quality, more memory):</p>` + r.files.map(f => `<div class="la-row"><span>${esc(f.file)}${f.parts ? ` <span class="small muted">(${f.parts.length} parts)</span>` : ''}${f.mmproj ? ' <span class="la-tag">vision projector</span>' : ''}</span><span class="small la-state">${GB(f.size)}</span><span class="la-btns">${f.mmproj ? '' : `<button class="small primary" data-add="${esc(f.file)}" data-repo="${esc(repo)}">Add + download</button>`}</span></div>`).join('');
      } catch (e) { $('#laHfList').innerHTML = `<p class="bad small">✗ ${esc(e.message)}</p>`; }
    }
    $('#laHfGo').onclick = hfSearch;
    $('#laHfQ').onkeydown = e => { if (e.key === 'Enter') hfSearch(); };
    $('#laHfList').addEventListener('click', async e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.add) { try { const s = await localApi('add_hf', { repo: b.dataset.repo, file: b.dataset.add }); await localDo('download', { id: s.active }); $('#laHf').classList.add('hidden'); } catch (err) { laMsg('✗ ' + err.message, 'bad'); } }
      else if (b.dataset.repo) hfFiles(b.dataset.repo);
    });
    // only where CircuitPilot's own server runs (not pcbgo.site); start the model by itself when it is the selected AI
    if (LA_SITE) $('#chLocal').classList.remove('hidden');   // the website: the panel says how to get the engine when it is not running
    $('#laRetry').onclick = () => refreshLocal(true);
    // pcbgo.site: asking 127.0.0.1 makes Chrome show its "access other apps and services on this device" (local network)
    // prompt — so the website asks only when the local model is the selected AI, never on a phone or tablet (no desktop
    // app there). Opening the Local AI panel (Retry) still asks on demand.
    const siteNeedsLocal = () => (AI.settings.providers || []).some(p => OLD_LOCAL.test(p.name || '') && String(AI.settings.model || '').startsWith(p.id + '::'))
      && !/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
    if (!LA_SITE || siteNeedsLocal()) localApi('status').then(s => {
      $('#chLocal').classList.remove('hidden');
      const p = (AI.settings.providers || []).find(p => OLD_LOCAL.test(p.name || '')), m = s.models.find(x => x.id === s.active);
      if (p && String(AI.settings.model || '').startsWith(p.id + '::') && m && m.present && !s.server.running) localApi('start', {}).then(() => refreshLocal()).catch(() => { });
      else if (s.server.running) refreshLocal();
    }).catch(() => { });
    $('#ccConnect').onclick = () => connectColab($('#ccUrl').value, true);
    $('#ccUrl').onkeydown = e => { if (e.key === 'Enter') connectColab($('#ccUrl').value, true); };
    // the link from the notebook: https://pcbgo.site/#colab=<tunnel address>
    const colabLink = (() => { const m = /[#&]colab=([^&]+)/.exec(location.hash); return m ? decodeURIComponent(m[1]) : null; })();
    if (colabLink) { try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { } }
    // once per GitHub account: a welcome that offers both choices
    // every visitor sees it once per browser (a guest), and once more after each GitHub sign-in
    function maybeAnnounce() {
      if (window.Welcome && Welcome.busy()) { Welcome.after(maybeAnnounce); return; }   // after the welcome / tour
      const signed = !!GitHub.getIdToken(), who = signed ? (GitHub.account() || 'github') : 'guest';
      try { if (localStorage.getItem('cp.announced') === who) return; localStorage.setItem('cp.announced', who); } catch (e) { }
      $('#ghModal').classList.add('hidden');
      if (signed) chooseOpen('Welcome! You are signed in with GitHub', 'You can now use CircuitPilot\'s free AI with a limit per person, or your own API key. Choose one; you can change it any time with 🔑 AI keys.');
      else chooseOpen('Welcome to CircuitPilot', 'Use CircuitPilot\'s free AI with a limit per person (sign in with GitHub, no key needed), or your own API key. You can change it any time with 🔑 AI keys.');
    }
    // first visit: the welcome (3D demo, what's new, tour), then the AI chooser — skipped when Colab sent the user here
    if (colabLink) { if (window.Welcome) Welcome.init(); try { localStorage.setItem('cp.announced', GitHub.getIdToken() ? (GitHub.account() || 'github') : 'guest'); } catch (e) { } setTimeout(() => { showColabPanel(); $('#ccUrl').value = colabLink; connectColab(colabLink, false); }, 900); }
    else { if (window.Welcome) { Welcome.init(); setTimeout(() => Welcome.start(maybeAnnounce), 1200); } else setTimeout(maybeAnnounce, 1500); setTimeout(maybeAnnounce, 4000); }
    // record the signed-in user for the shared AI admin page (one quiet check per page load)
    if (GitHub.getIdToken()) fetch(CP_CONFIG.relay + '/pool/status', { headers: { authorization: 'Bearer ' + GitHub.getIdToken() } }).catch(() => { });
    $('#asClose').onclick = () => $('#chooseModal').classList.add('hidden');
    $('#asBack').onclick = () => { $('#chOwnPanel').classList.add('hidden'); $('#chPicks').classList.remove('hidden'); $('#chooseModal .dlg').scrollTop = 0; };   // back to the two-box chooser
    $('#chooseModal .as-tabs').onclick = e => { const b = e.target.closest('button[data-p]'); if (b) { setupTab = b.dataset.p; setupRender(); } };
    $('#asConnect').onclick = setupConnect;
    $('#asKey').onkeydown = e => { if (e.key === 'Enter') setupConnect(); };
    // the key-privacy note is about the web version (no server of ours between you and the provider): not shown in the desktop app
    AI.onWeb().then(w => $$('.as-safe').forEach(el => el.hidden = !w));
    $('#chat').addEventListener('click', e => { if (e.target.closest('[data-connect]')) openSetup(); });
    $('#chat').addEventListener('click', e => { const i = e.target.closest('img.shot'); if (i) i.classList.toggle('big'); });
    // no model yet: the AI chooser — after the welcome / tour on a first visit
    if (!AI.modelReady()) setTimeout(() => { const go = () => { if (!AI.modelReady() && $('#chooseModal').classList.contains('hidden')) openSetup(); }; if (window.Welcome && Welcome.busy()) Welcome.after(go); else go(); }, 1500);

    document.addEventListener('keydown', e => {
      if (!$('#edModal').classList.contains('hidden')) { if (PartEditor.key(e)) e.preventDefault(); return; }
      if (!$('#projModal').classList.contains('hidden')) { if (e.key === 'Escape') Projects.close(); return; }
      if (!$('#knowModal').classList.contains('hidden')) { if (e.key === 'Escape') $('#knowModal').classList.add('hidden'); return; }
      for (const id of ['#gerberModal', '#shapeModal', '#rulesModal', '#chooseModal']) if (!$(id).classList.contains('hidden')) { if (e.key === 'Escape') $(id).classList.add('hidden'); return; }
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? Model.redo() : Model.undo(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); Model.redo(); return; }
      if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'f') { e.preventDefault(); LibPanel.open(); return; }   // Shift+F: library, as in EasyEDA
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 's') { e.preventDefault(); saveAsCopy(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); $('#btnSave').click(); return; }
      if (view === 'enc') return;
      if (e.key === 'Escape') hideCtx();
      if ((view === 'sch' || view === 'pcb') && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
        const k = e.key.toLowerCase(), a = { c: 'copy', x: 'cut', v: 'paste', d: 'dup', a: 'all' }[k];
        if (a === 'copy' && textSelected()) return;   // copying selected chat / panel text, not parts
        if (a) { e.preventDefault(); act(a); return; }
      }
      if (e.key === 'f' || e.key === 'F') { view === 'sch' ? Sch.fit() : Pcb.fit(); return; }
      // arrow keys move the view (Shift: a bigger step)
      const arrow = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
      if (arrow && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); const st = e.shiftKey ? 300 : 80; (view === 'sch' ? Sch : Pcb).vp.panBy(arrow[0] * st, arrow[1] * st); return; }
      if ((view === 'sch' ? Sch : Pcb).key(e)) e.preventDefault();
    });
    // right-click belongs to CircuitPilot (pan, context menu, finish a track): the browser menu only appears in
    // text fields. On Windows the event fires on mouse-up, often over our own menu that just opened.
    // Text outside the drawing views (chat, tool results, logs) keeps the browser menu, so Copy works there.
    document.addEventListener('contextmenu', e => {
      if (e.target.closest('input, textarea, [contenteditable="true"], .allow-ctx, #chat, pre, .la-log')) return;
      if (textSelected(e.target)) return;
      e.preventDefault();
    });
  }
  function attachSketch(file, prompt = '') {
    pendingFiles = [...pendingFiles.filter(f=>f.sketchView !== file.sketchView),file];
    renderAttach();
    if (mobile()) setPanel('ai');
    if (prompt && !$('#prompt').value.trim()) $('#prompt').value=prompt;
    $('#prompt').focus();
  }

  return { orderWebsite, init, toast, showView, renderAll, placeLibPart, placeDbPart, placeBuiltin, refreshParts: () => renderParts(), download, openProjectData, attachSketch, routeCandidate: (state,opt,progress) => runRouter({state,opt,progress,apply:false}), exportProject: () => exportAs('json') };
})();
window.addEventListener('DOMContentLoaded', App.init);
