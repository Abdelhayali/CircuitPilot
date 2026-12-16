'use strict';
// Circuit blocks: copy a group of parts (schematic + PCB placement + the tracks between them) inside a project or into
// another one. Power nets (GND, +3V3 …) stay connected, wiring inside the block gets fresh nets, nets to parts
// outside the block are left off unless keep_nets names them.
const Blocks = (() => {
  const refOf = k => k.slice(0, k.lastIndexOf('.'));
  function extract(refs) {
    const S = Model.S, want = (refs || []).map(r => String(r).trim()).filter(Boolean);
    if (!want.length) throw new Error('refs is empty — e.g. ["U3", "C5", "C6", "R4"]');
    const miss = want.filter(r => !Model.comp(r)); if (miss.length) throw new Error('No component ' + miss.join(', '));
    const set = new Set(want.map(r => Model.comp(r).ref)), comps = S.components.filter(c => set.has(c.ref)).map(c => JSON.parse(JSON.stringify(c)));
    const lib = {};
    for (const c of comps) for (const k of [c.lcsc, c.dbfp, String(c.footprint || '').replace(/^(LCSC|LIB):/, '')]) if (k && S.lib[k]) lib[k] = S.lib[k];
    const nets = [];
    for (const [n, keys] of Object.entries(S.nets)) {
      const k = keys.filter(x => set.has(refOf(x)));
      if (k.length) nets.push({ name: n, keys: k, internal: k.length === keys.length, power: Model.isPower(n) });
    }
    const inner = new Set(nets.filter(n => n.internal && !n.power).map(n => n.name));
    const traces = S.pcb.traces.filter(t => inner.has(t.net)).map(t => JSON.parse(JSON.stringify(t)));
    const vias = S.pcb.vias.filter(v => inner.has(v.net)).map(v => Object.assign({}, v));
    let sch = null, pcb = null;
    for (const c of S.components) if (set.has(c.ref)) {
      const b = Model.bbox(c); sch = sch ? [Math.min(sch[0], b[0]), Math.min(sch[1], b[1]), Math.max(sch[2], b[2]), Math.max(sch[3], b[3])] : b.slice();
      if (c.pcb && S.board.w) { const q = Pcb.fpBox(c); pcb = pcb ? [Math.min(pcb[0], q[0]), Math.min(pcb[1], q[1]), Math.max(pcb[2], q[2]), Math.max(pcb[3], q[3])] : q.slice(); }
    }
    const sheets = [...new Set(comps.map(c => c.sheet || 0))];
    return { comps, lib, nets, traces, vias, sch, pcb, sheet: sheets.length === 1 ? sheets[0] : 0 };
  }
  // o: sch_offset [dx, dy] (schematic units), pcb_offset [dx, dy] (mm) or place: "free" (next free board area),
  //    sheet (1-based; 0 = main), keep_nets [names to stay connected], suffix (for renamed nets)
  function insert(B, o = {}) {
    const S = Model.S, map = {}, keep = new Set(o.keep_nets || []);
    for (const [k, d] of Object.entries(B.lib || {})) if (!S.lib[k]) S.lib[k] = d;
    const sameSheetBlock = B.sch && o.sch_offset == null;
    const sdx = o.sch_offset ? +o.sch_offset[0] : sameSheetBlock ? Math.ceil((B.sch[2] - B.sch[0] + 80) / 10) * 10 : 0, sdy = o.sch_offset ? +o.sch_offset[1] : 0;
    const onBoard = !!(B.pcb && S.board.w) && o.place !== 'none';
    let pdx = 0, pdy = 0;
    if (onBoard && Array.isArray(o.pcb_offset)) { pdx = +o.pcb_offset[0]; pdy = +o.pcb_offset[1]; }
    else if (onBoard) { pdx = +(B.pcb[2] - B.pcb[0] + 2).toFixed(3); }
    for (const c0 of B.comps) {
      const c = JSON.parse(JSON.stringify(c0)), prefix = ((/^[A-Za-z]+/.exec(c0.ref) || ['U'])[0]).toUpperCase();
      if (B.name) c.block = { name: B.name, member: (c0.block && c0.block.name === B.name && c0.block.member) || c0.ref, rev: B.rev || 1 };
      c.ref = Model.nextRef(prefix); map[c0.ref] = c.ref;
      c.x = Math.round((c0.x + sdx) / 10) * 10; c.y = Math.round((c0.y + sdy) / 10) * 10;
      if (o.sheet != null) { if (+o.sheet > 0) c.sheet = +o.sheet; else delete c.sheet; }
      if (c.pcb && onBoard) { c.pcb.x = +(c0.pcb.x + pdx).toFixed(3); c.pcb.y = +(c0.pcb.y + pdy).toFixed(3); delete c.pcb.locked; delete c.pcbEdge; }
      else delete c.pcb;
      S.components.push(c);
    }
    const rk = k => { const i = k.lastIndexOf('.'); return map[k.slice(0, i)] + k.slice(i); };
    const netMap = {}, sfx = o.suffix ? String(o.suffix).replace(/[^\w+-]/g, '') : '';
    for (const n of B.nets) {
      // power nets and named ones stay connected; other nets: inside the block → fresh net, to outside parts → left off
      if (!(n.power || keep.has(n.name)) && !n.internal) continue;
      if (n.keys.length < 2 && !n.power && !keep.has(n.name)) continue;
      let name = n.name;
      if (!n.power && !keep.has(n.name)) {
        if (sfx && !S.nets[n.name + '_' + sfx]) name = n.name + '_' + sfx;
        else if (/^N\$\d+$/.test(n.name)) name = Model.autoNetName();
        else { let i = 2; while (S.nets[n.name + '_' + i]) i++; name = n.name + '_' + i; }
      }
      netMap[n.name] = name;
      S.nets[name] = [...new Set([...(S.nets[name] || []), ...n.keys.map(rk)])];
    }
    const refs = Object.values(map);
    let moved = null;
    let placeNote;
    if (onBoard && o.place === 'free') {
      try { moved = Pcb.placeFree(refs, { group: true, near: o.near }); }
      catch (e) {   // no room for the block in one piece: each part to its own free spot (tracks are then not copied)
        const r = Pcb.placeFree(refs, { near: o.near }); moved = { dx: NaN, dy: NaN };
        placeNote = 'No free area for the block in one piece — its parts were placed one by one' + (r.failed ? ` (no room for ${r.failed.join(', ')})` : '') + '; route_pcb to connect them';
      }
    }
    let tracks = 0;
    if (onBoard) {
      const ddx = moved ? moved.dx : pdx, ddy = moved ? moved.dy : pdy;
      if (isFinite(ddx)) for (const t of B.traces) if (netMap[t.net]) { S.pcb.traces.push(Object.assign({}, t, { net: netMap[t.net], pts: t.pts.map(q => [+(q[0] + ddx).toFixed(4), +(q[1] + ddy).toFixed(4)]) })); tracks++; }
      if (isFinite(ddx)) for (const v of B.vias) if (netMap[v.net]) S.pcb.vias.push(Object.assign({}, v, { net: netMap[v.net], x: +(v.x + ddx).toFixed(4), y: +(v.y + ddy).toFixed(4) }));
    }
    const left = B.nets.filter(n => !netMap[n.name] && !n.internal).map(n => n.name);
    return { parts: map, nets: netMap, tracks_copied: tracks, on_pcb: onBoard, not_connected: left.length ? left : undefined,
      placement: placeNote, overlaps: onBoard ? Pcb.legalCheck(refs) : undefined,
      note: left.length ? 'These nets went to parts outside the block and were left off — connect the copy yourself, or copy again with keep_nets' : undefined };
  }
  // ---------- shared blocks (design families) ----------
  // A block in the shared library keeps its parts as "members" (their reference in the block). Projects that use it carry
  // c.block = {name, member, rev}; sync() brings their values / footprints / LCSC numbers and the wiring inside the block
  // up to the library version.
  function tag(refs, name, rev) { for (const r of refs) { const c = Model.comp(r); if (c) c.block = { name, member: c.ref, rev }; } }
  const PROPS = ['value', 'footprint', 'lcscPart', 'dnp'];
  function sync(B, o = {}) {
    const S = Model.S, users = S.components.filter(c => c.block && c.block.name === B.name), byMember = {};
    for (const c of users) byMember[c.block.member] = c;
    if (!users.length) return { users: 0, changes: [], note: 'No part of block ' + B.name + ' in this project' };
    const changes = [], manual = [];
    for (const m of B.comps) {
      const member = (m.block && m.block.member) || m.ref, c = byMember[member];
      if (!c) { manual.push(`${member} (${m.value || m.type}) is missing here — insert_block adds the whole block`); continue; }
      for (const k of PROPS) {
        const a = c[k] ?? null, b = m[k] ?? null; if (JSON.stringify(a) === JSON.stringify(b)) continue;
        changes.push({ ref: c.ref, member, field: k, from: a, to: b });
        if (o.apply) {
          if (k === 'value' || k === 'footprint') { Model.updateComponent({ ref: c.ref, [k]: b }); if (k === 'footprint') for (const [lk, d] of Object.entries(B.lib || {})) if (!S.lib[lk]) S.lib[lk] = d; }
          else if (b == null) delete c[k]; else c[k] = b;
        }
      }
      if (o.apply) c.block.rev = B.rev || 1;
    }
    // wiring inside the block: member pins the library joins that are not joined here (and the other way round)
    const here = k => { const i = k.lastIndexOf('.'), c = byMember[k.slice(0, i)]; return c ? c.ref + k.slice(i) : null; };
    const netOf = {}; for (const [n, keys] of Object.entries(S.nets)) for (const k of keys) netOf[k] = n;
    for (const n of B.nets) {
      const keys = n.keys.map(k => { const i = k.lastIndexOf('.'), m = B.comps.find(x => x.ref === k.slice(0, i)); return here(((m && m.block && m.block.member) || k.slice(0, i)) + k.slice(i)); }).filter(Boolean);
      const nets = [...new Set(keys.map(k => netOf[k] || null))];
      if (keys.length >= 2 && (nets.length > 1 || nets[0] == null)) manual.push(`${keys.join(', ')} are joined in the block (net ${n.name}) but not here (${nets.map(x => x || 'unconnected').join(' / ')}) — connect them`);
    }
    for (const c of extraUsers(users, B)) manual.push(`${c.ref} is tagged as ${B.name}.${c.block.member}, which the library block no longer has`);
    return { users: users.length, rev_here: Math.min(...users.map(c => c.block.rev || 1)), rev_library: B.rev || 1, changes, applied: !!o.apply && changes.length > 0, manual: manual.length ? manual : undefined };
  }
  const extraUsers = (users, B) => users.filter(c => !B.comps.some(m => ((m.block && m.block.member) || m.ref) === c.block.member));
  // ---------- design summary + diff (versions of one design family) ----------
  function summary() {
    const S = Model.S, R = Pcb.rules(), comps = {};
    for (const c of S.components) comps[c.ref] = { type: c.type, value: c.value || '', footprint: c.footprint || '', lcsc: Model.lcscOf(c) || '', dnp: !!c.dnp, block: c.block ? c.block.name + '.' + c.block.member : undefined,
      pcb: c.pcb ? { x: +(+c.pcb.x).toFixed(3), y: +(+c.pcb.y).toFixed(3), rot: +c.pcb.rot || 0, side: c.pcb.side || 'F' } : null };
    const len = S.pcb.traces.reduce((a, t) => { for (let i = 1; i < t.pts.length; i++) a += Math.hypot(t.pts[i][0] - t.pts[i - 1][0], t.pts[i][1] - t.pts[i - 1][1]); return a; }, 0);
    return { name: S.name || '', comps, nets: Object.fromEntries(Object.entries(S.nets).map(([n, k]) => [n, k.slice().sort()])),
      board: { w: S.board.w, h: S.board.h, shape: S.board.shape || 'rect', layers: R.layers, preset: R.preset, holes: (S.pcb.holes || []).length },
      copper: { tracks: S.pcb.traces.length, length_mm: +len.toFixed(1), vias: S.pcb.vias.length, blind_vias: S.pcb.vias.filter(v => v.span).length, pours: (S.pcb.pours || []).length },
      enclosure: S.enclosure ? { mode: S.enclosure.mode || 'box', script_chars: (S.enclosure.script || '').length, params: S.enclosure.params || null } : null };
  }
  function diff(A, B) {
    const parts = { added: [], removed: [], changed: [], moved: [] };
    for (const r of Object.keys(B.comps)) if (!A.comps[r]) parts.added.push(`${r} ${B.comps[r].value} ${B.comps[r].footprint}`);
    for (const r of Object.keys(A.comps)) {
      const a = A.comps[r], b = B.comps[r]; if (!b) { parts.removed.push(`${r} ${a.value} ${a.footprint}`); continue; }
      const ch = ['type', 'value', 'footprint', 'lcsc', 'dnp'].filter(k => a[k] !== b[k]).map(k => `${k} ${JSON.stringify(a[k])} → ${JSON.stringify(b[k])}`);
      if (ch.length) parts.changed.push(`${r}: ${ch.join(', ')}`);
      if (a.pcb && b.pcb) { const d = Math.hypot(a.pcb.x - b.pcb.x, a.pcb.y - b.pcb.y); if (d > 0.05 || a.pcb.rot !== b.pcb.rot || a.pcb.side !== b.pcb.side) parts.moved.push(`${r}: ${d > 0.05 ? `moved ${d.toFixed(2)} mm` : ''}${a.pcb.rot !== b.pcb.rot ? ` rot ${a.pcb.rot}→${b.pcb.rot}` : ''}${a.pcb.side !== b.pcb.side ? ` side ${a.pcb.side}→${b.pcb.side}` : ''}`.replace(': ,', ':').trim()); }
      else if (!!a.pcb !== !!b.pcb) parts.moved.push(`${r}: ${a.pcb ? 'taken off' : 'put on'} the board`);
    }
    // connections: per pin, which other pins it is joined with (net names may differ between versions)
    const peers = N => { const m = {}; for (const [n, ks] of Object.entries(N)) for (const k of ks) m[k] = { n, with: ks.filter(x => x !== k) }; return m; };
    const pa = peers(A.nets), pb = peers(B.nets), conn = [], renamed = new Set();
    for (const k of new Set([...Object.keys(pa), ...Object.keys(pb)])) {
      const a = pa[k], b = pb[k], ref = k.slice(0, k.lastIndexOf('.'));
      if (!A.comps[ref] || !B.comps[ref]) continue;   // added / removed parts are listed above
      if (!a || !b) { conn.push(`${k}: ${a ? 'disconnected (was ' + a.n + ')' : 'connected to ' + b.n}`); continue; }
      const sa = a.with.filter(x => B.comps[x.slice(0, x.lastIndexOf('.'))]).sort().join(), sb = b.with.filter(x => A.comps[x.slice(0, x.lastIndexOf('.'))]).sort().join();
      if (sa !== sb) conn.push(`${k}: ${a.n} → ${b.n}`); else if (a.n !== b.n) renamed.add(`${a.n} → ${b.n}`);
    }
    const kv = (a, b) => Object.keys(Object.assign({}, a, b)).filter(k => JSON.stringify(a && a[k]) !== JSON.stringify(b && b[k])).map(k => `${k}: ${JSON.stringify(a && a[k])} → ${JSON.stringify(b && b[k])}`);
    const out = { from: A.name, to: B.name, parts, connections: conn.slice(0, 200), connections_changed: conn.length, nets_renamed: [...renamed].slice(0, 50), board: kv(A.board, B.board), copper: kv(A.copper, B.copper),
      enclosure: kv(A.enclosure || {}, B.enclosure || {}).map(x => x.length > 160 ? x.slice(0, 160) + '…' : x) };
    out.same = !parts.added.length && !parts.removed.length && !parts.changed.length && !parts.moved.length && !conn.length && !out.board.length && !out.copper.length && !out.enclosure.length;
    return out;
  }
  return { extract, insert, tag, sync, summary, diff };
})();
if (typeof module !== 'undefined') module.exports = Blocks;
