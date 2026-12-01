'use strict';
// Datasheets tab: every IC / module / semiconductor of the design with its datasheet — list on the left, the PDF on the
// right (desktop app: shown through the local server, so any site works; website: the PDF link itself). Finds missing
// datasheets on the web, lets the user paste a link, pulls the key facts out with the AI, downloads them all as a ZIP.
// Per-part data (a found / pasted link, AI notes) is stored in the project: Model.S.datasheets[key].
const Datasheets = (() => {
  const $ = s => document.querySelector(s);
  const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const nat = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true });
  const toast = (m, ms) => { try { App.toast(m, ms); } catch (e) { } };
  let el = null, active = false, sel = null, passives = false, web = null, busy = {};
  const SEMI = ['ic', 'part', 'regulator', 'opamp', 'npn', 'pnp', 'nmos', 'pmos', 'diode', 'schottky', 'zener', 'led', 'crystal', 'buzzer'];
  const libOf = c => (c.lcsc && Model.S.lib && Model.S.lib[c.lcsc]) || null;
  const store = () => Model.S.datasheets || {};
  const save = (key, u) => Model.mutate(() => { const d = Model.S.datasheets = Object.assign({}, Model.S.datasheets); d[key] = Object.assign({}, d[key], u); }, 'datasheets');

  // the parts: grouped by part (same LCSC / part number → one entry with every ref)
  function parts() {
    const g = new Map();
    for (const c of Model.S.components) {
      const l = libOf(c), passive = ['resistor', 'capacitor', 'capacitor_polarized', 'inductor', 'potentiometer', 'fuse'].includes(c.type) || /^(R|C|L|FB)\d+$/.test(c.ref);
      const conn = c.type === 'connector' || /^(J|CN|P|X)\d+$/.test(c.ref);
      if (!passives && (passive || (conn && !l)) ) continue;
      if (!passives && !SEMI.includes(c.type) && !l) continue;
      const key = (l && (l.lcsc || l.key)) || c.lcsc || `${c.type}:${c.value || ''}`;
      if (!g.has(key)) {
        const mfr = l && l.manufacturer && l.manufacturer !== 'None' ? l.manufacturer : '';
        g.set(key, { key, refs: [], name: (l && (l.mfr_part || l.name)) || c.value || c.type, mfr, pkg: (l && l.package) || c.footprint || '', lcsc: Model.lcscOf(c) || '', type: c.type, passive,
          url: (store()[key] && store()[key].url) || (l && l.datasheet) || c.datasheet || '' });
      }
      g.get(key).refs.push(c.ref);
    }
    const rank = p => p.passive ? 3 : ['ic', 'part', 'regulator', 'opamp'].includes(p.type) || (p.refs[0] && /^U/.test(p.refs[0])) ? 0 : ['npn', 'pnp', 'nmos', 'pmos', 'diode', 'schottky', 'zener'].includes(p.type) ? 1 : 2;
    return [...g.values()].map(p => (p.refs.sort(nat), p)).sort((a, b) => rank(a) - rank(b) || nat(a.refs[0], b.refs[0]));
  }
  const viewUrl = u => web ? u : '/api/web/pdf?url=' + encodeURIComponent(u);

  function css() {
    if (document.getElementById('dsCss')) return;
    const s = document.createElement('style'); s.id = 'dsCss';
    s.textContent = `#dsView{position:absolute;inset:0;display:flex;background:var(--bg);color:var(--text)}
#dsView .ds-list{width:min(360px,42%);border-right:1px solid var(--line);overflow:auto;display:flex;flex-direction:column}
#dsView .ds-top{padding:10px 12px;border-bottom:1px solid var(--line);display:flex;flex-direction:column;gap:6px;position:sticky;top:0;background:var(--panel);z-index:1}
#dsView .ds-item{padding:9px 12px;border-bottom:1px solid var(--line);cursor:pointer;display:flex;flex-direction:column;gap:2px}
#dsView .ds-item:hover{background:var(--panel2)}#dsView .ds-item.on{background:var(--on-bg,var(--panel2));border-left:3px solid var(--accent)}
#dsView .ds-item .n{font-weight:600}#dsView .ds-miss{color:var(--warn)}
#dsView .ds-main{flex:1;display:flex;flex-direction:column;min-width:0}
#dsView .ds-bar{padding:8px 12px;border-bottom:1px solid var(--line);display:flex;gap:6px;flex-wrap:wrap;align-items:center;background:var(--panel)}
#dsView iframe{flex:1;border:0;width:100%;background:#fff}
#dsView .ds-notes{max-height:38%;overflow:auto;padding:10px 14px;border-top:1px solid var(--line);background:var(--panel);font-size:13px;white-space:pre-wrap}
#dsView .ds-empty{margin:auto;color:var(--muted);text-align:center;padding:24px;max-width:460px}
#dsView .ds-cands a{display:block;margin:3px 0;word-break:break-all}
@media (max-width:700px){#dsView{flex-direction:column}#dsView .ds-list{width:100%;max-height:40%;border-right:0;border-bottom:1px solid var(--line)}}`;
    document.head.appendChild(s);
  }

  function render() {
    if (!el || !active) return;
    const ps = parts(), cur = ps.find(p => p.key === sel) || ps[0];
    sel = cur ? cur.key : null;
    const missing = ps.filter(p => !p.url).length, notes = cur && store()[cur.key] && store()[cur.key].notes, cands = cur && store()[cur.key] && store()[cur.key].candidates;
    el.innerHTML = `<div class="ds-list"><div class="ds-top">
        <b>📑 Datasheets <span class="muted small">${ps.length} part${ps.length === 1 ? '' : 's'}${missing ? ` · <span class="ds-miss">${missing} missing</span>` : ''}</span></b>
        <div class="row" style="gap:6px;flex-wrap:wrap"><button data-a="findall" class="small" ${missing && !busy.all ? '' : 'disabled'}>${busy.all ? '⏳ Searching…' : '🔎 Find missing'}</button><button data-a="zip" class="small" ${ps.some(p => p.url) && !web && !busy.zip ? '' : 'disabled'} title="${web ? 'In the Windows app' : 'Every datasheet PDF in one ZIP'}">${busy.zip ? '⏳ Downloading…' : '⬇ All as ZIP'}</button>
        <label class="small"><input type="checkbox" data-a="passives" ${passives ? 'checked' : ''}> passives and connectors too</label></div></div>
      ${ps.map(p => `<div class="ds-item ${p.key === sel ? 'on' : ''}" data-k="${esc(p.key)}"><span class="n">${esc(p.name)}</span><span class="small muted">${esc([p.mfr, p.pkg, p.lcsc].filter(Boolean).join(' · '))}</span><span class="small">${esc(p.refs.join(', '))} ${p.url ? '' : '<span class="ds-miss">· no datasheet</span>'}</span></div>`).join('') || '<div class="ds-empty">No ICs in the design yet.</div>'}
      </div>
      <div class="ds-main">${!cur ? '<div class="ds-empty">Add parts to the design: their datasheets appear here.</div>' : `
        <div class="ds-bar"><b>${esc(cur.name)}</b><span class="muted small">${esc(cur.refs.join(', '))}</span><span style="flex:1"></span>
          ${cur.url ? `<a href="${esc(cur.url)}" target="_blank" rel="noopener"><button class="small">↗ Open</button></a><button data-a="facts" class="small primary" ${busy.facts ? 'disabled' : ''} title="The AI reads the datasheet and lists the key facts for this design">${busy.facts ? '⏳ Reading…' : '✨ Key facts'}</button>` : ''}
          <button data-a="find" class="small" ${busy.find ? 'disabled' : ''}>${busy.find ? '⏳ Searching…' : '🔎 Find on the web'}</button><button data-a="paste" class="small">🔗 Set link…</button></div>
        ${cands && cands.length && !cur.url ? `<div class="ds-notes ds-cands"><b>Found — click one to use it:</b>${cands.map(u => `<a href="#" data-use="${esc(u)}">${esc(u)}</a>`).join('')}</div>` : ''}
        ${cur.url ? `<iframe src="${esc(viewUrl(cur.url))}" title="Datasheet of ${esc(cur.name)}"></iframe>${web ? '<div class="small muted" style="padding:4px 12px">If the PDF does not show here, the site blocks embedding: use ↗ Open.</div>' : ''}`
          : '<div class="ds-empty">No datasheet link for this part yet.<br><br>🔎 Find on the web searches for it; 🔗 Set link lets you paste one.</div>'}
        ${notes ? `<div class="ds-notes"><b>✨ Key facts (AI — check against the datasheet)</b>\n${esc(notes)}</div>` : ''}`}
      </div>`;
  }

  async function find(p, quiet) {
    // the part number itself: "AD8310_on_SOP8_DIP8_adapter" → "AD8310", "XIAO_nRF52840_PinHeaders" → "XIAO nRF52840"
    const core = String(p.name).replace(/[_]+/g, ' ').split(/\s+/).filter(t => t && !/^(on|with|and|the|adapter|pin ?headers?|pinheaders?|headers?|breakout|board|smd|tht|dip\d*|sop\d*|soic\d*|ssop\d*|qfn\d*|module|footprint|custom|copy|v\d+)$/i.test(t)).slice(0, 3).join(' ') || p.name;
    const q = `${p.mfr ? p.mfr + ' ' : ''}${core} datasheet pdf`;
    const r = await Engine.exec('web_search', { query: q, max_results: 8 });
    const urls = ((r && r.results) || []).map(x => x.url).filter(u => /^https?:/.test(u));
    const score = u => (/\.pdf(\?|$)/i.test(u) ? 4 : 0) + (/datasheet/i.test(u) ? 2 : 0) + (/lcsc|ti\.com|st\.com|analog\.com|microchip|nxp|onsemi|infineon|diodes\.com|espressif|nordicsemi|renesas|rohm|vishay|toshiba|silabs|wch|seeed|mouser|digikey/i.test(u) ? 2 : 0) + (new RegExp(String(p.name).replace(/[^\w]+/g, '.?').slice(0, 30), 'i').test(u) ? 2 : 0);
    const best = urls.sort((a, b) => score(b) - score(a));
    if (!best.length) { if (!quiet) toast('No datasheet found for ' + p.name, 5000); return false; }
    if (score(best[0]) >= 6) { save(p.key, { url: best[0], candidates: best.slice(0, 5) }); return true; }
    save(p.key, { candidates: best.slice(0, 6) }); return false;
  }
  async function facts(p) {
    if (typeof AI === 'undefined' || !AI.modelReady()) throw new Error('Connect an AI model first (🔑 Connect AI)');
    const r = await Engine.exec('web_fetch', { url: p.url, max_chars: 40000 });
    const text = (r && (r.text || r.content)) || ''; if (text.length < 200) throw new Error('Could not read text from this datasheet');
    const idx = Model.pinIndex(), use = p.refs.map(ref => { const c = Model.comp(ref); return c ? `${ref}: ${Model.pinsWorld(c).map(x => `${x.name}${idx[x.key] ? '=' + idx[x.key] : ''}`).join(' ')}` : ''; }).join('\n');
    const out = await AI.complete('You extract the facts a hardware engineer needs from a component datasheet. Be exact, quote numbers with units, say "not stated" when the text does not say it. Plain text, no markdown tables.',
      `Datasheet of ${p.mfr} ${p.name} (${p.pkg}). How it is used in my design (pin=net):\n${use}\n\nDatasheet text:\n${text.slice(0, 36000)}\n\nWrite short sections: SUMMARY (one line) · SUPPLY (operating voltage range, typical/max current) · ABSOLUTE MAXIMUM · KEY SPECS · REQUIRED EXTERNAL PARTS (decoupling, pull-ups, crystal, etc. — from the typical application circuit) · LAYOUT NOTES · CHECK MY CONNECTIONS (compare my pin=net list with the datasheet pin functions; flag anything wrong or missing).${/qwen|qwq|deepseek-r/i.test(AI.settings.model) ? '\n/no_think' : ''}`, { maxTokens: 4000 });
    save(p.key, { notes: String(out || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim() });
  }

  async function onClick(e) {
    const it = e.target.closest('[data-k]'); if (it) { sel = it.dataset.k; render(); return; }
    const use = e.target.closest('[data-use]'); if (use) { e.preventDefault(); save(sel, { url: use.dataset.use }); render(); return; }
    const b = e.target.closest('[data-a]'); if (!b) return;
    const a = b.dataset.a, p = parts().find(x => x.key === sel);
    if (a === 'passives') { passives = b.checked; render(); return; }
    if (a === 'paste' && p) { const u = prompt(`Datasheet link (PDF) for ${p.name}:`, p.url || ''); if (u != null) { save(p.key, { url: u.trim() }); render(); } return; }
    if (a === 'find' && p) { busy.find = true; render(); try { toast((await find(p)) ? '✓ Datasheet found' : 'Pick the right link from the list', 4000); } catch (err) { toast('Search failed: ' + err.message, 6000); } busy.find = false; render(); return; }
    if (a === 'facts' && p) { busy.facts = true; render(); try { await facts(p); } catch (err) { toast('Key facts: ' + err.message, 7000); } busy.facts = false; render(); return; }
    if (a === 'findall') {
      busy.all = true; render(); let n = 0;
      for (const q of parts().filter(x => !x.url)) { try { if (await find(q, true)) n++; } catch (err) { } }
      busy.all = false; render(); toast(`🔎 Found ${n} datasheet${n === 1 ? '' : 's'}${parts().some(x => !x.url) ? ' — open the others to pick from the results' : ''}`, 5000); return;
    }
    if (a === 'zip') {
      busy.zip = true; render(); const files = {}, failed = [];
      for (const q of parts().filter(x => x.url)) {
        try { const r = await fetch(viewUrl(q.url)); if (!r.ok) throw new Error(r.status); files[`${q.refs[0]}_${String(q.name).replace(/[^\w.-]+/g, '_')}.pdf`] = new Uint8Array(await r.arrayBuffer()); }
        catch (err) { failed.push(q.name); }
      }
      busy.zip = false; render();
      if (!Object.keys(files).length) { toast('Could not download the datasheets', 5000); return; }
      App.download((Model.S.name || 'design').replace(/[^\w.-]+/g, '_') + '-datasheets.zip', makeZip(files));
      toast(`⬇ ${Object.keys(files).length} datasheets${failed.length ? ` (failed: ${failed.join(', ')})` : ''}`, 6000);
    }
  }
  async function show() {
    css(); active = true;
    if (!el) { el = $('#dsView'); el.addEventListener('click', onClick); }
    if (web === null) { try { web = await AI.onWeb(); } catch (e) { web = false; } }
    render();
  }
  function hide() { active = false; }
  Model.subscribe(k => { if (active && k !== 'move' && k !== 'datasheets') { clearTimeout(show.t); show.t = setTimeout(render, 300); } else if (active && k === 'datasheets') render(); });
  return { show, hide, parts };
})();
