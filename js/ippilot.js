'use strict';
// IP manager: your finished chip blocks as a private library on this PC. Every block is kept with its versions: layout (GDS),
// outline and pins (LEF), netlists, timing file, picture, check results and your notes. A version can be put into the chip
// that is open, saved as one zip, or deleted. Nothing is uploaded: the files live in the CircuitPilot data folder
// (chip/ip/<name>/<version>/) and are read by chiptools.py (ip_list, ip_save, ip_use, ip_note, ip_remove, ip_export).
// The pure functions (rows, stubOf, useInChip) are tested by tools/test_ippilot.mjs; open() is the screen.
const IpPilot = (() => {
  const PROC = { sky130A: 'SkyWater 130 nm', gf180mcuD: 'GlobalFoundries 180 nm', 'ihp-sg13g2': 'IHP 130 nm' };
  // one line per block for the table: the newest version first, with what a reader wants to see at a glance
  function rows(items, filter = '') {
    const q = String(filter || '').trim().toLowerCase();
    return (items || []).map(it => { const v = it.versions[0] || {}; return { name: it.name, kind: v.kind || '', process: v.process || '', processName: PROC[v.process] || v.process || 'not known', size: v.width && v.height ? `${+(+v.width).toFixed(1)} × ${+(+v.height).toFixed(1)} µm` : '', area: v.width && v.height ? v.width * v.height : 0, clean: !!v.clean, versions: it.versions.map(x => x.version), newest: v, tags: v.tags || [] }; })
      .filter(r => !q || [r.name, r.kind, r.processName, r.newest.notes || '', ...r.tags].join(' ').toLowerCase().includes(q));
  }
  // the empty module that stands for a block in Verilog. From the source of a digital block (its header as written), or from the pins.
  function stubOf(name, o = {}) {
    const m = o.modules && o.modules.find(x => x.name === name);
    if (m && m.header != null) return `(* blackbox *)\nmodule ${name} (${String(m.header).replace(/\s+/g, ' ').trim()});\nendmodule\n`;
    return `(* blackbox *)\nmodule ${name} (${(o.pins || []).map(p => ((o.digital || {})[p] || 'inout') + ' wire ' + p).join(', ')});\nendmodule\n`;
  }
  // puts a library version into the settings of a chip (cfg = Model.S.pilots.chip). m: what ip_use returned.
  // -> { cfg, file, note } or { error }. The chip is not changed when the process does not fit.
  function useInChip(cfg, m) {
    const c = JSON.parse(JSON.stringify(cfg || {})); c.files = c.files || {}; c.blocks = c.blocks || [];
    if (!m || !m.block || !m.block.gds) return { error: 'This version has no layout files.' };
    const pdk = c.pdk === 'own' ? '' : c.pdk || '';
    if (c.pdkSet && pdk && m.process && m.process !== pdk) return { error: `${m.name} was made for ${PROC[m.process] || m.process}, and this chip is on ${PROC[pdk] || pdk}. A layout cannot move to another process.` };
    const file = m.name + '_block.v', stub = m.stub && /\bmodule\b/.test(m.stub) ? (/\(\*\s*blackbox\s*\*\)/.test(m.stub) ? m.stub : '(* blackbox *)\n' + m.stub) : stubOf(m.name, { pins: m.pins, digital: m.digital });
    const old = c.blocks.find(b => b && b.name === m.name) || {};
    c.blocks = c.blocks.filter(b => b && b.name !== m.name).concat([{ name: m.name, gds: m.block.gds, lef: m.block.lef, spice: m.block.spice || '', lib: m.block.lib || '', inst: old.inst || 'u_' + m.name, x: old.x != null ? old.x : 405, y: old.y != null ? old.y : 405, rot: old.rot || 'N', bw: m.width, bh: m.height, process: m.process || '', ip: m.version }]);
    c.files[file] = `// ${m.name} ${m.version}: a block from your IP library. Its layout comes from the block's GDS and LEF.\n// Use it in your top module:  ${m.name} u_${m.name} (...);\n` + stub;
    if (!c.pdkSet && m.process && PROC[m.process]) { c.pdk = m.process; c.pdkSet = true; }
    return { cfg: c, file, note: `${m.name} ${m.version} is in the chip as an own block. Use it in your top module as ${m.name} u_${m.name} (...).` };
  }
  const resultText = r => Object.entries(r || {}).slice(0, 8).map(([k, v]) => `${k} ${typeof v === 'number' ? +v.toPrecision(4) : v}`).join(' · ');

  function open(root, P) {
    const esc = P.esc, api = P.chipApi; let items = [], blocks = [], builds = [], filter = '', closed = false;
    root.innerHTML = `<div class="pilot-side"><div class="card"><h3>Add to the library</h3><div id="ipAdd" class="small muted">Looking on this PC…</div></div>
      <div class="card"><h3>About</h3><p class="note">Your finished chip blocks, kept with every version on this PC. Nothing is uploaded. A block is added here after its layout is made in ChipPilot (analog), or after a core block is built (digital).</p><p class="note" id="ipFolder"></p></div></div>
      <div class="pilot-main"><div class="card"><div class="row" style="gap:8px"><input id="ipFind" placeholder="Search by name, process, tag or note" style="flex:1"><span class="muted small" id="ipCount"></span></div></div><div id="ipList"></div></div>`;
    const $ = s => root.querySelector(s), chip = () => P.settings('chip');
    const b64 = s => { const bin = atob(s), a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); return a; };
    function drawAdd() {
      const have = new Set(items.flatMap(it => it.versions.map(v => v.kind === 'digital' ? 'j' + v.build : ''))), rowsA = blocks.map(b => `<div class="row" style="gap:6px;margin:4px 0"><span style="flex:1"><b>${esc(b.name)}</b> <span class="muted">analog · ${b.width} × ${b.height} µm${b.clean ? '' : ' · not clean'}</span></span><button data-save-block="${esc(b.name)}">Save</button></div>`).join('');
      const rowsD = builds.filter(j => !have.has('j' + j.id)).slice(0, 6).map(j => `<div class="row" style="gap:6px;margin:4px 0"><span style="flex:1"><b>${esc(j.top)}</b> <span class="muted">core block · ${esc(PROC[j.pdk] || j.pdk || '')}</span></span><button data-save-build="${esc(j.id)}">Save</button></div>`).join('');
      $('#ipAdd').innerHTML = (rowsA || rowsD) ? `<div class="small" style="color:var(--text)">${rowsA}${rowsD}</div><p class="note">Save keeps the layout as it is now as a new version.</p>` : 'No finished block on this PC yet. Make a layout in ChipPilot (Analog), or build a core block.';
    }
    function draw() {
      const R = rows(items, filter); $('#ipCount').textContent = items.length ? `${R.length} of ${items.length} blocks` : '';
      $('#ipList').innerHTML = R.length ? R.map(r => { const v = r.newest; return `<div class="card" data-ip="${esc(r.name)}"><div class="row" style="gap:10px;flex-wrap:wrap;align-items:baseline"><h3 style="margin:0;text-transform:none;letter-spacing:0;font-size:15px;color:var(--text)">${esc(r.name)}</h3>
          <span class="muted small">${esc(r.kind)} · ${esc(r.processName)}${r.size ? ' · ' + esc(r.size) : ''}</span><b class="small" style="color:var(${r.clean ? '--good' : '--bad'})">${r.clean ? '✓ clean' : '✗ not clean'}</b><span style="flex:1"></span>
          <select data-ver title="Version">${r.versions.map(x => `<option>${esc(x)}</option>`).join('')}</select></div>
          <div class="small muted" data-info style="margin:6px 0">${info(v)}</div>
          <div class="field"><label>Notes</label><input data-notes value="${esc(v.notes || '')}" placeholder="What it is for, what was measured, what to watch out for"></div>
          <div class="field"><label>Tags</label><input data-tags value="${esc((v.tags || []).join(', '))}" placeholder="for example: ecg, low noise, taped out"></div>
          <div class="row" style="gap:6px;flex-wrap:wrap;margin-top:8px"><button class="primary" data-act="use">Use in this chip</button><button data-act="zip">All files (.zip)</button><button data-act="del">Delete this version</button></div><div class="note" data-msg></div></div>`; }).join('')
        : `<div class="card"><p class="muted" style="margin:0">${items.length ? 'Nothing matches the search.' : 'The library is empty. Save a finished block on the left.'}</p></div>`;
    }
    const info = v => [`saved ${esc(v.saved || '')}`, v.pins && v.pins.length ? `${v.pins.length} pins: ${esc(v.pins.slice(0, 10).join(', '))}${v.pins.length > 10 ? ' …' : ''}` : '', v.cells ? `${v.cells} cells` : '', v.devices ? `${v.devices} devices` : '', v.scan ? 'with scan chain' : '', resultText(v.results) ? esc(resultText(v.results)) : '', `files: ${esc((v.files || []).map(f => f.replace(/^.*?(\.[\w.]+)$/, '$1')).join(' '))}`].filter(Boolean).join('<br>');
    async function load() {
      try { const r = await api('ip_list'); if (closed) return; items = r.items || []; $('#ipFolder').textContent = 'Folder: ' + r.folder; draw(); }
      catch (e) { $('#ipList').innerHTML = `<div class="card bad">${esc(e.message)}</div>`; $('#ipAdd').textContent = ''; return; }
      try { blocks = (await api('blocks')).blocks || []; } catch (e) { blocks = []; }
      try { builds = ((await api('runs')).runs || []).filter(j => j.state === 'done' && !j.full && !j.to); } catch (e) { builds = []; }
      if (!closed) drawAdd();
    }
    const onSide = async e => {
      const t = e.target, blk = t.dataset.saveBlock, jid = t.dataset.saveBuild; if (!blk && !jid) return;
      t.disabled = true;
      try {
        const c = chip(), a = c.analog || {}, body = blk ? { block: blk, process: a.process || '' } : { id: jid };
        if (blk && a.last && a.lay && a.lay.name === blk) body.results = Object.fromEntries((a.last.rows || []).filter(x => x.pass != null).map(x => [x.label || x.key, +(+x.value).toPrecision(4)]));
        if (jid && typeof ChipPilot !== 'undefined') { const j = builds.find(x => x.id === jid), src = ChipPilot.designOnly(c.files || {}); if (j && c.top === j.top) body.stub = stubOf(j.top, { modules: ChipPilot.modules(src) }); }
        const m = await api('ip_save', body); P.toast(`${m.name} ${m.version} is in the library`, 4000); await load();
      } catch (er) { P.toast(er.message, 7000); t.disabled = false; }
    };
    const verOf = card => ({ name: card.dataset.ip, version: card.querySelector('[data-ver]').value }), metaOf = q => (items.find(i => i.name === q.name) || { versions: [] }).versions.find(v => v.version === q.version) || {};
    const onMain = async e => {
      const t = e.target, card = t.closest('[data-ip]'); if (!card) return; const q = verOf(card), msg = card.querySelector('[data-msg]');
      if (t.dataset.act === 'use') {
        try { const m = await api('ip_use', q), r = useInChip(chip(), m); if (r.error) { msg.textContent = r.error; return; } if (!P.saveSettings('chip', r.cfg)) { msg.textContent = 'The design is locked.'; return; } msg.textContent = r.note + ' Open ChipPilot to place it.'; }
        catch (er) { if (/would be lost/.test(er.message) && confirm(er.message + '\n\nReplace the layout on this PC with ' + q.name + ' ' + q.version + ' anyway?')) { try { const m = await api('ip_use', Object.assign({ replace: true }, q)), r = useInChip(chip(), m); if (r.error) msg.textContent = r.error; else { P.saveSettings('chip', r.cfg); msg.textContent = r.note; } } catch (e2) { msg.textContent = e2.message; } } else msg.textContent = er.message; }
      } else if (t.dataset.act === 'zip') { try { const f = await api('ip_export', q); if (window.PCBgoAndroid && PCBgoAndroid.save) PCBgoAndroid.save(f.name, 'application/zip', f.b64); else P.download(f.name, b64(f.b64), 'application/zip'); } catch (er) { msg.textContent = er.message; } }
      else if (t.dataset.act === 'del') { if (!confirm(`Delete ${q.name} ${q.version} from the library? Its files are removed from this PC.`)) return; try { await api('ip_remove', q); await load(); } catch (er) { msg.textContent = er.message; } }
    };
    const onChange = async e => {
      const t = e.target, card = t.closest('[data-ip]'); if (t.id === 'ipFind') return;
      if (!card) return; const q = verOf(card);
      if (t.dataset.ver != null) { const v = metaOf(q); card.querySelector('[data-info]').innerHTML = info(v); card.querySelector('[data-notes]').value = v.notes || ''; card.querySelector('[data-tags]').value = (v.tags || []).join(', '); return; }
      if (t.dataset.notes != null || t.dataset.tags != null) { try { const m = await api('ip_note', Object.assign({ notes: card.querySelector('[data-notes]').value, tags: card.querySelector('[data-tags]').value.split(',').map(s => s.trim()).filter(Boolean) }, q)); Object.assign(metaOf(q), m); } catch (er) { P.toast(er.message, 6000); } }
    };
    root.querySelector('.pilot-side').addEventListener('click', onSide); root.querySelector('.pilot-main').addEventListener('click', onMain); root.querySelector('.pilot-main').addEventListener('change', onChange);
    $('#ipFind').addEventListener('input', e => { filter = e.target.value; draw(); const f = $('#ipFind'); f.focus(); });
    load();
    return () => { closed = true; };
  }
  return { rows, stubOf, useInChip, resultText, open, PROC };
})();
if (typeof Pilots !== 'undefined') Pilots.register({ id: 'ip', name: 'IP manager', icon: '🗄', blurb: 'Your finished chip blocks, with versions',
  long: 'A private library of your finished chip blocks on this PC: every version with its layout, pins, netlists, timing file and check results. Put a block into the next chip with one click.', open: IpPilot.open });
if (typeof module !== 'undefined') module.exports = IpPilot;
