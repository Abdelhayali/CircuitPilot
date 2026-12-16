'use strict';
// Design state, connectivity, undo/redo, ERC and schematic auto-layout.
const Model = (() => {
  const DEFAULT_PCB_PRESET = 'easyeda_pro';
  const blank = () => ({ name: 'Untitled', components: [], nets: {}, board: { w: 0, h: 0 }, pcb: { traces: [], vias: [], routed: {} }, rules: { preset: DEFAULT_PCB_PRESET }, connStyle: 'auto', lib: {} });
  let S = blank();
  const undoStack = [], redoStack = [], subs = [];
  let netCounter = 1;

  const isGround = n => /^(GND|AGND|DGND|PGND|GNDA|GNDD|VSS|0V)$/i.test(n);
  const isPower = n => isGround(n) || /^[+-]?\d+(\.\d+)?V\d*$/i.test(n) || /^\+/.test(n) ||
    /^(VCC|VDD|VEE|VBAT|VBUS|VIN|VSYS|VMOT|VREF|AVCC|AVDD|DVDD|V\+|V-|3V3|5V)$/i.test(n);

  function emit(kind) {
    if (kind === 'change') markEdited();
    try { localStorage.setItem('cp.design', JSON.stringify(S)); } catch (e) { }
    subs.forEach(f => f(kind));
  }
  function markEdited(previous = S.edited) { S.edited = Math.max(Date.now()/1000, (+previous||0)+.001); }
  function snapshot() { return JSON.stringify(S); }
  function begin() {
    undoStack.push(snapshot()); if (undoStack.length > 200) undoStack.shift(); redoStack.length = 0;
  }
  // locked: a Claude job is working on this project (the server refuses saves): edits wait until it is done
  let lockedBy = null, onLocked = null;
  function mutate(fn, kind = 'change') {
    if (S.locked) { if (onLocked) onLocked(null); throw new Error('This project is locked — unlock it in ▤ Projects (🔓) to edit it'); }
    if (lockedBy) { if (onLocked) onLocked(lockedBy); throw new Error('Claude is running ' + lockedBy + ' on this project — edit again when it is done'); }
    const before = snapshot();
    try { const r = fn(); if (snapshot() !== before) { undoStack.push(before); if (undoStack.length > 200) undoStack.shift(); redoStack.length = 0; if (kind !== 'change') markEdited(); emit(kind); } return r; }
    catch (e) { S = JSON.parse(before); throw e; }
  }
  function normalize(obj) {
    const data = typeof obj === 'string' ? JSON.parse(obj) : JSON.parse(JSON.stringify(obj));
    const normalized = Object.assign(blank(), data);
    // Older boards could rely on the old implicit preset. Preserve those rules on load.
    const legacy = (r, board) => !r?.preset && (board?.w > 0 || Object.keys(r || {}).length)
      ? { ...r, preset: 'jlcpcb_free_min' } : r;
    normalized.rules = legacy(data.rules, normalized.board) || { preset: DEFAULT_PCB_PRESET };
    for (const p of normalized.pcbs || []) if (p.board?.w > 0 || p.rules) p.rules = legacy(p.rules, p.board);
    // custom parts placed by older versions lost their library key (drawn as an empty box): it is still in the footprint name
    for (const c of normalized.components || []) if (c.type === 'part' && !(normalized.lib || {})[c.lcsc]) { const m = /^(?:LCSC|LIB):(.+)$/.exec(c.footprint || ''); if (m && normalized.lib?.[m[1]]) c.lcsc = m[1]; }
    // stitching vias are automatic (older versions saved them as hand-placed, so rip-up and reroute kept stale ones)
    for (const v of normalized.pcb?.vias || []) if (v.stitch && v.manual && !v.locked) delete v.manual;
    return normalized;
  }
  function load(obj, keepHistory) {
    if (keepHistory) begin(); else { undoStack.length = 0; redoStack.length = 0; }
    const id = S.id;
    S = normalize(obj);
    if (keepHistory && id && !S.id) S.id = id;
    emit('load');
  }
  function undo() { if (!undoStack.length || S.locked || lockedBy) return; restoreEdit(undoStack,redoStack); }
  function redo() { if (!redoStack.length || S.locked || lockedBy) return; restoreEdit(redoStack,undoStack); }
  function restoreEdit(from,to) {
    const {id,edited}=S;
    to.push(snapshot()); S=JSON.parse(from.pop());
    if (id) S.id=id;
    markEdited(edited); emit('load');
  }

  // ---------- components & pins ----------
  const comp = ref => S.components.find(c => c.ref === ref) || S.components.find(c => c.ref.toLowerCase() === String(ref).toLowerCase());
  function pinsWorld(c) {
    const d = Lib.type(c.type); if (!d) return [];
    return d.pins(c).map(p => {
      const [rx, ry] = Lib.rot(p.x, p.y, c.rot || 0), [dx, dy] = Lib.rot(p.dx, p.dy, c.rot || 0);
      return { key: c.ref + '.' + p.num, ref: c.ref, num: p.num, name: p.name, x: c.x + rx, y: c.y + ry, dx: Math.round(dx), dy: Math.round(dy), len: p.len, show: p.show, ax: c.x + rx - dx * p.len, ay: c.y + ry - dy * p.len };
    });
  }
  function bbox(c, pad = 0) {
    const b = Lib.rotBox(Lib.type(c.type).box(c), c.rot || 0);
    return [c.x + b[0] - pad, c.y + b[1] - pad, c.x + b[2] + pad, c.y + b[3] + pad];
  }
  function pinIndex() {
    const idx = {};
    for (const [n, keys] of Object.entries(S.nets)) for (const k of keys) idx[k] = n;
    return idx;
  }
  const netOf = key => pinIndex()[key];
  function nextRef(prefix) {
    let max = 0; const re = new RegExp('^' + prefix + '(\\d+)$');
    for (const c of S.components) { const m = re.exec(c.ref); if (m) max = Math.max(max, +m[1]); }
    return prefix + (max + 1);
  }
  // ---------- clipboard: copy / paste groups of parts ----------
  // Power nets (GND, +3V3…) stay connected; wiring between the copied parts is kept on fresh nets; wires to parts
  // outside the copy are left off (the pasted group is a separate circuit block).
  function copyParts(refs) {
    const set = new Set(refs), comps = S.components.filter(c => set.has(c.ref)).map(c => JSON.parse(JSON.stringify(c)));
    const nets = {};
    for (const [n, keys] of Object.entries(S.nets)) { const k = keys.filter(x => set.has(x.slice(0, x.lastIndexOf('.')))); if (k.length && (isPower(n) || k.length >= 2)) nets[n] = k; }
    const lib = {}; for (const c of comps) if (c.lcsc && S.lib[c.lcsc]) lib[c.lcsc] = S.lib[c.lcsc]; else if (c.dbfp && S.lib[c.dbfp]) lib[c.dbfp] = S.lib[c.dbfp];
    return { comps, nets, lib };
  }
  // o: { dx, dy } schematic offset, { pdx, pdy } PCB offset (only for copies of placed parts), sheet: target sheet
  function pasteParts(clip, o = {}) {
    for (const [k, d] of Object.entries(clip.lib || {})) if (!S.lib[k]) S.lib[k] = d;
    const map = {};
    for (const c0 of clip.comps) {
      const c = JSON.parse(JSON.stringify(c0)), prefix = c0.ref.replace(/\d+$/, '') || 'U';
      c.ref = nextRef(prefix); map[c0.ref] = c.ref;
      c.x = Math.round((c0.x + (o.dx || 0)) / 10) * 10; c.y = Math.round((c0.y + (o.dy || 0)) / 10) * 10;
      if (o.sheet != null) { if (o.sheet > 0) c.sheet = o.sheet; else delete c.sheet; }
      if (c.pcb && o.pdx != null) { c.pcb.x = +(c0.pcb.x + o.pdx).toFixed(3); c.pcb.y = +(c0.pcb.y + o.pdy).toFixed(3); delete c.pcb.locked; delete c.pcbEdge; }
      else delete c.pcb;
      S.components.push(c);
    }
    const rk = k => { const i = k.lastIndexOf('.'); return map[k.slice(0, i)] + k.slice(i); };
    for (const [n, keys] of Object.entries(clip.nets || {})) {
      let name = n;
      if (!isPower(n)) { if (/^N\$\d+$/.test(n)) name = autoNetName(); else { let i = 2; while (S.nets[n + '_' + i]) i++; name = n + '_' + i; } }
      S.nets[name] = [...new Set([...(S.nets[name] || []), ...keys.map(rk)])];
    }
    return Object.values(map);
  }
  function resolvePins(str) {
    const s = String(str).trim(), i = s.indexOf('.');
    if (i < 0) throw new Error(`Bad pin reference "${s}" — use REF.PIN, e.g. R1.1 or U1.VCC`);
    const c = comp(s.slice(0, i)); if (!c) throw new Error(`No component "${s.slice(0, i)}"`);
    const want = s.slice(i + 1), pins = Lib.type(c.type).pins(c);
    let hit = pins.filter(p => p.num === want);
    if (!hit.length) hit = pins.filter(p => p.name === want);
    if (!hit.length) hit = pins.filter(p => p.name.toLowerCase() === want.toLowerCase().replace(/^[~/]/, ''));
    if (!hit.length) throw new Error(`${c.ref} has no pin "${want}". Pins: ${pins.map(p => p.num + ':' + p.name).join(', ')}`);
    return hit.map(p => c.ref + '.' + p.num);
  }
  const sheetOf = c => c.sheet || 0;
  const sheets = () => S.sheets?.length ? S.sheets : [{ name: 'Main' }];
  function listSheets() {
    const counts = new Map();
    for (const c of S.components) {
      const index = sheetOf(c);
      counts.set(index, (counts.get(index) || 0) + 1);
    }
    return sheets().map((sh, i) => ({ sheet: i + 1, name: sh.name || 'Sheet ' + (i + 1), components: counts.get(i) || 0 }));
  }
  function deleteSheet(number) {
    const sh = sheets(), index = number - 1;
    if (!Number.isInteger(number) || index < 0 || index >= sh.length) throw new Error('Choose an existing sheet number from list_sheets.');
    if (sh.length === 1) throw new Error('The design must keep at least one schematic sheet.');
    if (S.components.some(c => sheetOf(c) === index)) throw new Error(`Sheet ${number} contains components. Move them to another sheet before deleting it.`);
    const removed = sh[index];
    S.sheets = sh.filter((_, i) => i !== index);
    for (const c of S.components) {
      const previous = sheetOf(c);
      if (previous <= index) continue;
      if (previous === 1) delete c.sheet;
      else c.sheet = previous - 1;
    }
    return { deleted_sheet: number, name: removed.name || 'Sheet ' + number, sheets: listSheets() };
  }
  const sheetColor = index => `hsl(${((194 + index * 137.508) % 360).toFixed(3)} 78% 69%)`;
  function overlaps(c, others) {
    const b = bbox(c, 10);
    return others.some(o => { if (o === c || sheetOf(o) !== sheetOf(c)) return false; const a = bbox(o, 10); return !(b[2] < a[0] || b[0] > a[2] || b[3] < a[1] || b[1] > a[3]); });
  }
  // the space a part really takes on the sheet: symbol + the net labels / power symbols on its pins + ref / value text
  function labelBox(c, idx = pinIndex()) {
    const b = bbox(c), out = [b[0], b[1] - 14, b[2], b[3] + 16];
    // a standing 2-pin part has its ref / value written on its right
    if ((c.rot === 90 || c.rot === 270) && b[3] - b[1] > b[2] - b[0] && !(Lib.type(c.type) || {}).generic) out[2] = Math.max(out[2], b[2] + 6 + Math.max(String(c.ref).length, String(c.value || '').length) * 4.4);
    for (const p of pinsWorld(c)) {
      const net = idx[p.key]; if (!net) continue;
      const len = isGround(net) ? 18 : isPower(net) ? 18 + net.length * 5.2 : 14 + net.length * 5.2;
      if (p.dx < 0) out[0] = Math.min(out[0], p.x - len); else if (p.dx > 0) out[2] = Math.max(out[2], p.x + len);
      else if (p.dy < 0) out[1] = Math.min(out[1], p.y - 24); else if (p.dy > 0) out[3] = Math.max(out[3], p.y + 24);
    }
    return out;
  }
  // push parts apart (per sheet) until their label boxes keep a gap — the schematic stays readable whoever placed it
  function spaceOut(gap = 24) {
    const idx = pinIndex();
    const sheets = [...new Set(S.components.map(sheetOf))];
    let moved = 0;
    for (const sh of sheets) {
      const cs = S.components.filter(c => sheetOf(c) === sh); if (cs.length < 2) continue;
      for (let it = 0; it < 300; it++) {
        let any = false;
        const B = cs.map(c => labelBox(c, idx));
        for (let i = 0; i < cs.length; i++) for (let j = i + 1; j < cs.length; j++) {
          const a = B[i], b = B[j], ox = Math.min(a[2], b[2]) - Math.max(a[0], b[0]) + gap, oy = Math.min(a[3], b[3]) - Math.max(a[1], b[1]) + gap;
          if (ox <= 0 || oy <= 0) continue;
          any = true;
          const ca = [(a[0] + a[2]) / 2, (a[1] + a[3]) / 2], cb = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
          if (ox < oy) { const s = (cb[0] >= ca[0] ? 1 : -1) * Math.ceil(ox / 2 / 10) * 10; cs[i].x -= s; cs[j].x += s; B[i][0] -= s; B[i][2] -= s; B[j][0] += s; B[j][2] += s; }
          else { const s = (cb[1] >= ca[1] ? 1 : -1) * Math.ceil(oy / 2 / 10) * 10; cs[i].y -= s; cs[j].y += s; B[i][1] -= s; B[i][3] -= s; B[j][1] += s; B[j][3] += s; }
          moved++;
        }
        if (!any) break;
      }
    }
    return moved;
  }
  function nudgeFree(c) {
    if (!overlaps(c, S.components)) return;
    const x0 = c.x, y0 = c.y;
    for (let r = 1; r < 60; r++) for (let k = 0; k < 8 * r; k++) {
      const a = (k / (8 * r)) * Math.PI * 2;
      c.x = x0 + Math.round(Math.cos(a) * r * 2) * 10; c.y = y0 + Math.round(Math.sin(a) * r * 2) * 10;
      if (!overlaps(c, S.components)) return;
    }
    c.x = x0; c.y = y0;
  }
  function addComponent(spec) {
    let lp = null;
    if (spec.lcsc || spec.part) {
      const raw = String(spec.part || spec.lcsc).trim(), code = S.lib[raw] ? raw : raw.toUpperCase();
      lp = S.lib[code];
      if (!lp) throw new Error(`Part ${code} is not loaded — call get_part (database) or create_part first`);
      spec = Object.assign({}, spec, { type: 'part', lcsc: code, footprint: fpNameFor(code) });
    }
    // A standard pin-header footprint and ordered pin names identify a generic connector.
    if (!spec.type && !lp && Array.isArray(spec.pins) && spec.pins.length) {
      const header = /^PinHeader_1x([1-9]\d*)$/i.exec(spec.footprint || '');
      if (header) {
        if (+header[1] !== spec.pins.length) {
          throw new Error(`${spec.ref || 'Connector'}: ${spec.footprint} needs ${header[1]} pin names in pin-number order; got ${spec.pins.length}.`);
        }
        spec = Object.assign({}, spec, { type: 'connector', footprint: 'PinHeader_1x' + header[1] });
      }
    }
    // no type given (AI models often send only {value: "4.7k"}): infer the simple ones from the value / reference
    if (!spec.type && !lp) {
      const v = String(spec.value || '').trim(), r = String(spec.ref || '').toUpperCase();
      const t = /LED/i.test(v) || /^LED/.test(r) ? 'led'
        : /^[\d.]+\s*[kKmM]?\s*(Ω|ohm|R)?$/i.test(v) && !/^[\d.]+\s*m$/.test(v) || /^\d+R\d*$/i.test(v) || /^R\d/.test(r) ? 'resistor'
        : /^[\d.]+\s*[pnuµ]\s*F?$/i.test(v) || /^C\d/.test(r) ? 'capacitor'
        : /^[\d.]+\s*[nuµm]\s*H$/i.test(v) || /^L\d/.test(r) ? 'inductor' : null;
      if (t) spec = Object.assign({}, spec, { type: t });
    }
    const d = Lib.type(spec.type);
    if (!d) throw new Error(spec.type ? `Unknown type "${spec.type}". Types: ${Lib.types().join(', ')}` : `${spec.ref || spec.value || 'Component'}: give a built-in "type" (for example "connector" for a header or "resistor" for a resistor), or "lcsc" for a database part. Types: ${Lib.types().join(', ')}`);
    const prefix = lp ? (lp.prefix || 'U').replace(/[^A-Z]/gi, '') || 'U' : d.prefix;
    let ref = spec.ref || nextRef(prefix);
    if (comp(ref)) { if (spec.ref) throw new Error(`Ref ${ref} already exists`); ref = nextRef(prefix); }
    const c = { ref, type: spec.type, value: spec.value != null ? String(spec.value) : (lp ? lp.value || lp.name : d.value), x: 0, y: 0, rot: [0, 90, 180, 270].includes(+spec.rot) ? +spec.rot : 0 };
    if (+spec.sheet > 0) c.sheet = +spec.sheet;
    if (lp) c.lcsc = spec.lcsc;   // the library key (custom parts have no LCSC number of their own; lcscOf() finds the real one)
    if (d.generic && Array.isArray(spec.pins) && spec.pins.length) c.pins = spec.pins.map(String);
    if (d.generic && !c.pins && typeof spec.pins === 'number') c.pins = Array.from({ length: spec.pins }, (_, i) => String(i + 1));
    const fps = Lib.fpsFor(c);
    c.footprint = spec.footprint && Lib.footprint(spec.footprint) ? spec.footprint : fps[0];
    if (spec.dbPart && !d.generic && !spec.footprint && attachDb(c, spec.dbPart) && spec.value == null) {
      const dd = Lib.DB_DEFAULTS[c.type]; if (dd && !dd.byValue) c.value = dd.value;   // e.g. regulator → AMS1117-3.3 (the part actually used)
    }
    if (spec.x != null && spec.y != null) { c.x = Math.round(+spec.x / 10) * 10; c.y = Math.round(+spec.y / 10) * 10; }
    else {
      const same = S.components.filter(o => sheetOf(o) === sheetOf(c));
      let maxX = -Infinity; for (const o of same) maxX = Math.max(maxX, bbox(o)[2]);
      c.x = same.length ? Math.ceil((maxX + 70) / 10) * 10 : 0; c.y = 0;
    }
    S.components.push(c); nudgeFree(c);
    return c;
  }
  // Remove only the copper touching some pads of a placed part (the rest of those nets stays routed).
  // Returns false when that cannot be worked out (no PCB code loaded) — callers then fall back to invalidate().
  function pruneCopper(ref, nums) {
    const c = comp(ref);
    if (!c || !c.pcb) return true;
    if (typeof Pcb === 'undefined' || !Pcb.padsOf) return false;
    const pads = Pcb.padsOf(c, null).filter(p => !nums || nums.includes(String(p.num)));
    if (!pads.length) return true;
    const near = (x, y, e, l) => pads.some(p => (!l || !p.layer || p.layer === l) && Math.abs(x - p.x) <= p.w / 2 + e && Math.abs(y - p.y) <= p.h / 2 + e);
    const hits = t => {
      for (let i = 0; i < t.pts.length; i++) {
        if (near(t.pts[i][0], t.pts[i][1], t.w / 2, t.layer || 'F')) return true;
        if (i) { const [ax, ay] = t.pts[i - 1], [bx, by] = t.pts[i], n = Math.ceil(Math.hypot(bx - ax, by - ay) / 0.1); for (let k = 1; k < n; k++) if (near(ax + (bx - ax) * k / n, ay + (by - ay) * k / n, t.w / 2, t.layer || 'F')) return true; }
      }
      return false;
    };
    const gone = new Set();
    S.pcb.traces = S.pcb.traces.filter(t => { if (hits(t)) { gone.add(t.net); return false; } return true; });
    S.pcb.vias = S.pcb.vias.filter(v => { if (near(v.x, v.y, v.d / 2)) { gone.add(v.net); return false; } return true; });
    for (const n of gone) if (S.pcb.routed) delete S.pcb.routed[n];
    return true;
  }
  // a net was merged into / renamed to another: its copper now belongs to the new net
  function renameCopper(from, to) {
    for (const t of S.pcb.traces) if (t.net === from) t.net = to;
    for (const v of S.pcb.vias) if (v.net === from) v.net = to;
    for (const p of S.pcb.pours || []) if (p.net === from) p.net = to;
    if (S.pcb.routed) { delete S.pcb.routed[from]; delete S.pcb.routed[to]; }
  }
  function invalidate(nets) {
    const set = new Set(nets);
    for (const n of set) delete S.pcb.routed[n];
    S.pcb.traces = S.pcb.traces.filter(t => !set.has(t.net));
    S.pcb.vias = S.pcb.vias.filter(v => !set.has(v.net));
  }
  function removeComponent(ref) {
    const c = comp(ref); if (!c) throw new Error(`No component "${ref}"`);
    const touched = [];
    for (const [n, keys] of Object.entries(S.nets)) {
      const k2 = keys.filter(k => !k.startsWith(c.ref + '.'));
      if (k2.length !== keys.length) { touched.push(n); if (k2.length) S.nets[n] = k2; else delete S.nets[n]; }
    }
    if (!pruneCopper(c.ref)) invalidate(touched);
    S.components = S.components.filter(o => o !== c);
  }
  function updateComponent(u) {
    const c = comp(u.ref); if (!c) throw new Error(`No component "${u.ref}"`);
    const d = Lib.type(c.type);
    if (u.value != null) c.value = String(u.value);
    if (u.x != null) c.x = Math.round(+u.x / 10) * 10;
    if (u.y != null) c.y = Math.round(+u.y / 10) * 10;
    if (u.rot != null) c.rot = ((Math.round(+u.rot / 90) * 90) % 360 + 360) % 360;
    if (d.generic && Array.isArray(u.pins)) {
      c.pins = u.pins.map(String); const n = c.pins.length;
      for (const [nn, keys] of Object.entries(S.nets)) {
        S.nets[nn] = keys.filter(k => !(k.startsWith(c.ref + '.') && +k.slice(c.ref.length + 1) > n));
        if (!S.nets[nn].length) delete S.nets[nn];
      }
      if (!Lib.fpsFor(c).includes(c.footprint)) c.footprint = Lib.fpsFor(c)[0];
    }
    if (u.footprint != null) {
      if (!Lib.footprint(u.footprint)) throw new Error(`Unknown footprint "${u.footprint}". Known: ${Lib.FOOTPRINT_PATTERNS.join(', ')}`);
      const pruned = u.footprint === c.footprint || pruneCopper(c.ref);   // only the tracks on this part's old pads
      if (c.type !== 'part' && c.pinMap && !/^(LCSC|LIB):/.test(u.footprint)) detachDb(c, u.footprint);
      else if (c.type !== 'part' && c.dbfp && u.footprint === 'LCSC:' + c.dbfp && !c.pinMap && S.lib[c.dbfp]) attachDb(c, S.lib[c.dbfp]);
      else {
        const changed = u.footprint !== c.footprint; c.footprint = u.footprint;
        // a new package needs a new part number (re-matched by update_component); a database part's own LCSC number is
        // for its old package too, so it is no longer used either (lcscOf)
        if (changed && c.lcscPart && u.footprint !== 'LCSC:' + c.lcscPart) delete c.lcscPart;
        if (changed && c.type === 'part' && u.footprint !== 'LCSC:' + c.lcsc) c.lcscCleared = true;
      }
      if (!pruned) invalidate(netsOfComp(c.ref));
    }
    if (u.new_ref && u.new_ref !== c.ref) {
      if (comp(u.new_ref)) throw new Error(`Ref ${u.new_ref} already exists`);
      const old = c.ref + '.';
      for (const n in S.nets) S.nets[n] = S.nets[n].map(k => k.startsWith(old) ? u.new_ref + '.' + k.slice(old.length) : k);
      c.ref = u.new_ref;
    }
    return c;
  }
  // Use a real database part's footprint for a built-in symbol (pins matched by name). Returns false if it does not fit.
  function attachDb(c, part) {
    const key = part.key || part.lcsc, d0 = Lib.DB_DEFAULTS[c.type] || {};
    const m = Lib.matchPins(c.type, part.pins || [], d0.lcsc === key || (d0.byValue && Object.values(d0.byValue).includes(key)) ? d0.map : null);
    if (!m || !part.footprint) return false;
    const pruned = pruneCopper(c.ref);
    const old = c.pinMap || null;
    if (!S.lib[key]) S.lib[key] = Object.assign({}, part, { key });
    Lib.clearCache && Lib.clearCache('LCSC:' + key);
    renumber(c, old, m.map);
    c.pinMap = m.map; if (Object.keys(m.alias).length) c.pinAlias = m.alias; else delete c.pinAlias;
    c.dbfp = key; c.footprint = 'LCSC:' + key; c.lcscPart = key;
    if (!pruned) invalidate(netsOfComp(c.ref));
    return true;
  }
  function detachDb(c, footprint) {
    const old = c.pinMap || null; renumber(c, old, null);
    delete c.pinMap; delete c.pinAlias; delete c.lcscPart; c.footprint = footprint;
  }
  // move net entries from one pin numbering to another (symbol pin → old pad number → new pad number)
  function renumber(c, oldMap, newMap) {
    const sym = Lib.type(c.type).pins(Object.assign({}, c, { pinMap: null })).map(p => p.num);
    const from = n => (oldMap && oldMap[n]) || n, to = n => (newMap && newMap[n]) || n, ren = {};
    for (const n of sym) if (from(n) !== to(n)) ren[c.ref + '.' + from(n)] = c.ref + '.' + to(n);
    if (!Object.keys(ren).length) return;
    for (const net in S.nets) S.nets[net] = S.nets[net].map(k => ren[k] || k);
  }
  const fpNameFor = key => (/^C\d+$/.test(key) ? 'LCSC:' : 'LIB:') + key;
  // JLCPCB/LCSC number of a component (a per-component copy "C15850-C1" keeps the number of the part it came from)
  function lcscOf(c) {
    if (c.type !== 'part') return c.lcscPart || '';
    if (/^C\d+$/.test(c.lcscPart || '')) return c.lcscPart;   // set for this part (match_jlcpcb_parts, or by hand)
    if (c.lcscCleared && c.footprint !== 'LCSC:' + c.lcsc) return '';   // footprint changed: the library number is for the old package
    const l = S.lib[c.lcsc], n = l && l.lcsc;
    return /^C\d+$/.test(n || '') ? n : /^C\d+$/.test(c.lcsc || '') ? c.lcsc : '';
  }
  // point one component at another library part (e.g. its own edited copy); only the copper on its old pads goes
  function assignPart(ref, key) {
    const c = comp(ref), def = S.lib[key]; if (!c || !def) throw new Error('No part ' + key);
    if (!pruneCopper(c.ref)) invalidate(netsOfComp(c.ref));
    const nums = new Set((def.pins || []).map(p => String(p.num)));
    for (const [n, keys] of Object.entries(S.nets)) { const k2 = keys.filter(k => !(k.startsWith(c.ref + '.') && !nums.has(k.slice(c.ref.length + 1)))); if (k2.length) S.nets[n] = k2; else delete S.nets[n]; }
    c.type = 'part'; c.lcsc = key; delete c.pins; c.footprint = fpNameFor(key);
    return c;
  }
  // Add or replace a library part definition; every placed instance follows the new definition.
  function setLibPart(key, def) {
    S.lib[key] = Object.assign({}, def, { key });
    Lib.clearCache(fpNameFor(key));
    const users = S.components.filter(c => c.type === 'part' && c.lcsc === key), touched = [];
    for (const c of users) {
      const nums = new Set((def.pins || []).map(p => String(p.num)));
      for (const [n, keys] of Object.entries(S.nets)) {
        const k2 = keys.filter(k => !(k.startsWith(c.ref + '.') && !nums.has(k.slice(c.ref.length + 1))));
        if (k2.length !== keys.length || keys.some(k => k.startsWith(c.ref + '.'))) touched.push(n);
        if (k2.length) S.nets[n] = k2; else delete S.nets[n];
      }
      c.footprint = fpNameFor(key);
    }
    invalidate(touched);
    return users.length;
  }
  const netsOfComp = ref => Object.keys(S.nets).filter(n => S.nets[n].some(k => k.startsWith(ref + '.')));
  function autoNetName() { while (S.nets['N$' + netCounter]) netCounter++; return 'N$' + netCounter++; }

  function connect(net, pinRefs) {
    const keys = [...new Set(pinRefs.flatMap(resolvePins))];
    const idx = pinIndex();
    if (!net) net = keys.map(k => idx[k]).find(Boolean) || autoNetName();
    net = String(net).trim();
    if (!S.nets[net]) S.nets[net] = [];
    // adding pins keeps the net's copper (the new pins just show as ratsnest); a merged net's copper joins this net
    for (const k of keys) {
      const cur = idx[k];
      if (cur && cur !== net) { // merge whole net
        if (!S.nets[cur]) continue;
        S.nets[net].push(...S.nets[cur]); delete S.nets[cur]; renameCopper(cur, net);
      } else if (!cur) S.nets[net].push(k);
    }
    S.nets[net] = [...new Set(S.nets[net])];
    if (S.pcb.routed) delete S.pcb.routed[net];
    return net;
  }
  function disconnect(pinRefs) {
    const keys = new Set(pinRefs.flatMap(resolvePins)), touched = [];
    for (const [n, ks] of Object.entries(S.nets)) {
      const k2 = ks.filter(k => !keys.has(k));
      if (k2.length !== ks.length) { touched.push(n); if (k2.length) S.nets[n] = k2; else delete S.nets[n]; }
    }
    // only the tracks on the disconnected pads go
    const byRef = {}; for (const k of keys) { const i = k.lastIndexOf('.'); (byRef[k.slice(0, i)] = byRef[k.slice(0, i)] || []).push(k.slice(i + 1)); }
    if (!Object.entries(byRef).every(([r, nums]) => pruneCopper(r, nums))) invalidate(touched);
  }
  function renameNet(from, to) {
    if (!S.nets[from]) throw new Error(`No net "${from}"`);
    to = String(to).trim(); if (!to || to === from) return;
    S.nets[to] = [...new Set([...(S.nets[to] || []), ...S.nets[from]])]; delete S.nets[from];
    renameCopper(from, to);
  }
  function removeNet(n) { delete S.nets[n]; invalidate([n]); }
  function clear() { const name = S.name, id = S.id; S = blank(); S.name = name; if (id) S.id = id; }

  // ---------- ERC ----------
  function erc() {
    const issues = [], idx = pinIndex();
    for (const c of S.components) {
      if (!c.value) issues.push({ level: 'warn', msg: `${c.ref} has no value` });
      for (const p of pinsWorld(c)) if (!idx[p.key] && !/^(NC|N\.C\.|DNC)$/i.test(p.name))
        issues.push({ level: 'warn', msg: `${p.key} (${p.name}) is unconnected` });
    }
    for (const [n, keys] of Object.entries(S.nets)) if (keys.length < 2 && !isPower(n)) issues.push({ level: 'error', msg: `Net ${n} has only one pin (${keys[0]})` });
    if (S.components.length && !Object.keys(S.nets).some(isGround)) issues.push({ level: 'warn', msg: 'No ground net (GND) in the design' });
    for (let i = 0; i < S.components.length; i++) for (let j = i + 1; j < S.components.length; j++) {
      if ((S.components[i].sheet || 0) !== (S.components[j].sheet || 0)) continue; // symbols on different sheets never overlap
      const a = bbox(S.components[i], -2), b = bbox(S.components[j], -2);
      if (!(a[2] < b[0] || a[0] > b[2] || a[3] < b[1] || a[1] > b[3])) issues.push({ level: 'info', msg: `${S.components[i].ref} overlaps ${S.components[j].ref} on the schematic` });
    }
    return issues;
  }

  // ---------- schematic auto layout (force-directed + legalize) ----------
  function autoLayout(sheet) {
    if (sheet == null) { for (const sh of [...new Set(S.components.map(sheetOf))]) autoLayout(sh); spaceOut(); return; }
    const cs = S.components.filter(c => sheetOf(c) === sheet), n = cs.length; if (!n) return;
    const id = new Map(cs.map((c, i) => [c.ref, i]));
    const edges = [];
    for (const [net, keys] of Object.entries(S.nets)) {
      if (isPower(net)) continue;
      const refs = [...new Set(keys.map(k => k.split('.')[0]))].map(r => id.get(r)).filter(v => v != null);
      const w = 1 / Math.max(1, refs.length - 1);
      for (let a = 0; a < refs.length; a++) for (let b = a + 1; b < refs.length; b++) edges.push([refs[a], refs[b], w]);
    }
    // Power nets (GND, +3V3…) are left out above, so parts that only touch power (decoupling caps, pull-ups) had
    // nothing holding them and drifted thousands of units away. Tie them weakly to the biggest part on that net.
    const pinCount = c => { try { return Lib.type(c.type).pins(c).length; } catch (e) { return 2; } };
    for (const [net, keys] of Object.entries(S.nets)) {
      if (!isPower(net)) continue;
      const refs = [...new Set(keys.map(k => k.split('.')[0]))].map(r => id.get(r)).filter(v => v != null);
      if (refs.length < 2) continue;
      const hub = refs.reduce((a, b) => pinCount(cs[b]) > pinCount(cs[a]) ? b : a);
      for (const r of refs) if (r !== hub) edges.push([hub, r, 0.25]);
    }
    const cols = Math.ceil(Math.sqrt(n));
    const P = cs.map((c, i) => ({ x: (i % cols - (cols - 1) / 2) * 160, y: (Math.floor(i / cols) - (Math.ceil(n / cols) - 1) / 2) * 160, vx: 0, vy: 0 }));
    const K = 150;
    for (let it = 0; it < 500; it++) {
      const t = 30 * (1 - it / 500) + 1;
      for (const p of P) { p.vx = 0; p.vy = 0; }
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
        let dx = P[i].x - P[j].x, dy = P[i].y - P[j].y, d = Math.hypot(dx, dy) || 0.1;
        if (d > 4 * K) continue;   // only nearby parts push each other apart
        const f = K * K / d / d; P[i].vx += dx * f; P[i].vy += dy * f; P[j].vx -= dx * f; P[j].vy -= dy * f;
      }
      for (const [a, b, w] of edges) {
        const dx = P[a].x - P[b].x, dy = P[a].y - P[b].y, d = Math.hypot(dx, dy) || 0.1, f = d / K * w;
        P[a].vx -= dx * f; P[a].vy -= dy * f; P[b].vx += dx * f; P[b].vy += dy * f;
      }
      for (const p of P) { p.vx -= p.x * 0.05; p.vy -= p.y * 0.05; }   // gentle pull to the centre: nothing can drift away
      for (const p of P) { const v = Math.hypot(p.vx, p.vy) || 1, s = Math.min(v, t) / v; p.x += p.vx * s; p.y += p.vy * s; }
    }
    // left-to-right order hint: connectors/batteries first
    const order = cs.map((c, i) => i).sort((a, b) => P[a].x - P[b].x);
    const placed = [];
    for (const i of order) {
      const c = cs[i]; c.x = Math.round(P[i].x / 10) * 10; c.y = Math.round(P[i].y / 10) * 10;
      const x0 = c.x, y0 = c.y; let ok = !overlaps(c, placed);
      for (let r = 1; !ok && r < 80; r++) for (let k = 0; k < 8 * r && !ok; k++) {
        const a = (k / (8 * r)) * Math.PI * 2;
        c.x = x0 + Math.round(Math.cos(a) * r * 2) * 10; c.y = y0 + Math.round(Math.sin(a) * r * 2) * 10;
        ok = !overlaps(c, placed);
      }
      placed.push(c);
    }
    let mx = 0, my = 0; for (const c of cs) { mx += c.x; my += c.y; }
    mx = Math.round(mx / n / 10) * 10; my = Math.round(my / n / 10) * 10;
    for (const c of cs) { c.x -= mx; c.y -= my; }
  }

  // ---------- organize: a readable schematic ----------
  // ICs / modules (4+ pins) in a row, connector-like parts first; every small part (2–3 pins) next to the pin it is
  // wired to, chains (R → C → GND) continuing outward. Parts on GND stand vertical with GND at the bottom, parts on a
  // supply (3V3, VDD …) vertical with the supply on top, series parts horizontal along the pin. Wires are then drawn
  // by the schematic's router around the symbols.
  function organize(sheet) {
    if (sheet == null) { for (const sh of [...new Set(S.components.map(sheetOf))]) organize(sh); return { parts: S.components.length }; }
    const cs = S.components.filter(c => sheetOf(c) === sheet); if (!cs.length) return;
    const idx = pinIndex(), byRef = new Map(cs.map(c => [c.ref, c]));
    const pinsOf = c => { try { return Lib.type(c.type).pins(c); } catch (e) { return []; } };
    const nPins = c => pinsOf(c).length;
    const role = n => !n ? '' : isGround(n) ? 'G' : isPower(n) ? 'P' : 'S';
    const netsOf = c => pinsOf(c).map(p => idx[c.ref + '.' + p.num]);
    let main = cs.filter(c => nPins(c) >= 4);
    if (!main.length) main = [cs.reduce((a, b) => nPins(b) > nPins(a) ? b : a)];
    const isMain = new Set(main.map(c => c.ref));
    // which parts share signal nets (power nets join everything, so they do not count)
    const sigNbrs = c => { const out = new Set(); for (const n of netsOf(c)) if (role(n) === 'S') for (const k of S.nets[n]) { const r = k.slice(0, k.lastIndexOf('.')); if (r !== c.ref && byRef.has(r)) out.add(r); } return out; };
    // main parts: a chain, each next one the most connected to the last (connectors J / P / CN at an end)
    const w = (a, b) => { let s = 0; for (const n of netsOf(a)) if (role(n) === 'S' && S.nets[n].some(k => k.startsWith(b.ref + '.'))) s++; return s; };
    const rest = main.slice(), order = [];
    let cur = rest.find(c => /^(J|P|CN|X)\d/i.test(c.ref)) || rest.reduce((a, b) => nPins(b) > nPins(a) ? b : a);
    while (cur) { order.push(cur); rest.splice(rest.indexOf(cur), 1); if (!rest.length) break; cur = rest.reduce((a, b) => w(cur, b) > w(cur, a) ? b : a); }
    // small parts → the main part they hang on (nearest through signal nets); supply-only parts → a main part on that supply
    const owner = new Map(), q = order.map(c => c.ref); for (const r of q) owner.set(r, r);
    while (q.length) { const r = q.shift(); for (const o of sigNbrs(byRef.get(r))) if (!owner.has(o) && !isMain.has(o)) { owner.set(o, owner.get(r)); q.push(o); } }
    for (const c of cs) if (!owner.has(c.ref)) {
      const sup = netsOf(c).find(n => role(n) === 'P'), m = sup && order.find(o => netsOf(o).includes(sup));
      if (m) owner.set(c.ref, m.ref);
    }
    // rotation of a small part: pin directions after rotating
    const dirs = (c, rot) => { const o = c.rot; c.rot = rot; const p = pinsWorld(c); c.rot = o; return p; };
    const orient = (c, anchor) => {
      if (nPins(c) > 3) return;
      const ns = netsOf(c), rs = ns.map(role), score = rot => {
        const P = dirs(c, rot); let s = 0;
        P.forEach((p, i) => { if (rs[i] === 'G') s += p.dy > 0 ? 10 : p.dy < 0 ? -10 : -3; else if (rs[i] === 'P') s += p.dy < 0 ? 10 : p.dy > 0 ? -10 : -3; });
        if (anchor) P.forEach((p, i) => { if (ns[i] && ns[i] === anchor.net && role(anchor.net) === 'S') { if (p.dx === -anchor.dx && p.dy === -anchor.dy) s += 6; else if (p.dx === anchor.dx && p.dy === anchor.dy) s -= 4; } });
        if (!rs.some(r => r === 'G' || r === 'P') && anchor && nPins(c) === 2) { const along = anchor.dx ? P.every(p => p.dy === 0) : P.every(p => p.dx === 0); if (along) s += 3; }
        return s;
      };
      let best = c.rot || 0, bs = -1e9; for (const rot of [0, 90, 180, 270]) { const s = score(rot); if (s > bs + 1e-9) { bs = s; best = rot; } }
      c.rot = best;
    };
    const gap = 8, hit = (b, placed) => placed.some(a => !(b[2] + gap <= a[0] || b[0] >= a[2] + gap || b[3] + gap <= a[1] || b[1] >= a[3] + gap));
    // put c so that its pin `pk` lands near the anchor pin's tip, then step outward / sideways until it is free
    const put = (c, pk, A, placed) => {
      const pw = () => pinsWorld(c).find(p => p.key === pk) || pinsWorld(c)[0];
      const p0 = pw(), dx = A.dx || 0, dy = A.dy || 0, out = dx || dy ? 1 : 0;
      const tx = A.x + dx * 30, ty = A.y + dy * 30;
      const bx = c.x + (tx - p0.x), by = c.y + (ty - p0.y), cand = [];
      for (let o = 0; o <= 24; o++) for (let l = -12; l <= 12; l++) cand.push([o, l, o + Math.abs(l) * 1.6]);
      cand.sort((a, b) => a[2] - b[2]);
      for (const [o, l] of cand) {
        const ox = out ? dx * o * 20 : 0, oy = out ? dy * o * 20 : 0, lx = dy ? l * 20 : 0, ly = dx ? l * 20 : (out ? 0 : l * 20);
        c.x = Math.round((bx + ox + lx) / 10) * 10; c.y = Math.round((by + oy + ly) / 10) * 10;
        if (!hit(labelBox(c, idx), placed)) return true;
      }
      return false;
    };
    const besides = (c, ka, kb, A, B, placed) => {
      const side = A.dx !== 0;   // host pins on the left / right: the part stands vertical
      let best = c.rot || 0;
      for (const rot of [0, 90, 180, 270]) {
        const P = dirs(c, rot), pa = P.find(q => q.key === ka), pb = P.find(q => q.key === kb);
        if (side ? pa.dx === 0 && Math.sign(pb.y - pa.y) === Math.sign(B.y - A.y) : pa.dy === 0 && Math.sign(pb.x - pa.x) === Math.sign(B.x - A.x)) { best = rot; break; }
      }
      c.rot = best;
      const P = pinsWorld(c), pa = P.find(q => q.key === ka), pb = P.find(q => q.key === kb);
      const mx = (pa.x + pb.x) / 2, my = (pa.y + pb.y) / 2, tx = side ? A.x + A.dx * 40 : (A.x + B.x) / 2, ty = side ? (A.y + B.y) / 2 : A.y + A.dy * 40;
      const bx = c.x + tx - mx, by = c.y + ty - my;
      for (let o = 0; o <= 30; o++) for (const l of [0, 2, -2, 4, -4]) {
        c.x = Math.round((bx + (A.dx || 0) * o * 20 + (side ? 0 : l * 10)) / 10) * 10; c.y = Math.round((by + (A.dy || 0) * o * 20 + (side ? l * 10 : 0)) / 10) * 10;
        if (!hit(labelBox(c, idx), placed)) return;
      }
    };
    // clusters: one per main part, built around it at (0, 0), then laid out left to right (rows when it gets wide)
    const clusters = [];
    for (const m of order) {
      m.rot = m.rot || 0; m.x = 0; m.y = 0;
      const placed = [labelBox(m, idx)], members = [m], done = new Set([m.ref]);
      const queue = [m];
      while (queue.length) {
        const host = queue.shift();
        // parts wired to two pins of this host first: they need the space right beside those pins
        const two = r => { const c = byRef.get(r); if (!c || pinsOf(c).length !== 2) return 0; const ns = netsOf(c); return ns.every(n => n && role(n) === 'S' && S.nets[n].some(q => q.startsWith(host.ref + '.'))) ? 1 : 0; };
        const hp = pinsWorld(host), firstOf = A => { const n = idx[A.key]; return n && S.nets[n].some(q => two(q.slice(0, q.lastIndexOf('.')))) ? 0 : 1; };
        for (const A of hp.slice().sort((a, b) => firstOf(a) - firstOf(b))) {
          const net = idx[A.key]; if (!net) continue;
          const isSup = role(net) !== 'S';
          for (const k of S.nets[net]) {
            const r = k.slice(0, k.lastIndexOf('.')), c = byRef.get(r);
            if (!c || done.has(r) || isMain.has(r) || owner.get(r) !== m.ref) continue;
            // supply pins only take parts with no signal neighbour (decoupling caps, pull-ups to a supply-only node)
            if (isSup && (role(net) === 'G' || sigNbrs(c).size)) continue;
            // a decoupling cap (this net + GND) goes to the host's supply pin (VDD, VCC …) on this net, when it has one
            const supName = /^(A|D|IO)?V(DD|CC|IN|BAT|SYS)\w*$|^3V3$|^VCC/i;
            if (!supName.test(A.name || '') && netsOf(c).some(n => role(n) === 'G') && pinsWorld(host).some(q => q !== A && idx[q.key] === net && supName.test(q.name || ''))) continue;
            done.add(r);
            // a 2-pin part wired to two pins on the same side of the host (electrodes, a crystal, a sensor): it
            // stands beside them, each pin facing its own host pin, so the two wires do not cross
            const other = pinsOf(c).length === 2 && pinsWorld(c).find(q => q.key !== k), onet = other && idx[other.key];
            const B = onet && onet !== net && role(onet) === 'S' && pinsWorld(host).find(q => idx[q.key] === onet && q.dx === A.dx && q.dy === A.dy);
            if (B) besides(c, k, other.key, A, B, placed);
            else { orient(c, { net, dx: A.dx, dy: A.dy }); put(c, k, A, placed); }
            placed.push(labelBox(c, idx)); members.push(c); queue.push(c);
          }
        }
      }
      clusters.push({ members, placed });
    }
    // parts that belong to no cluster (only GND, or not connected): a column of their own
    const loose = cs.filter(c => !clusters.some(k => k.members.includes(c)));
    if (loose.length) {
      const placed = [], members = [];
      let y = 0; for (const c of loose) { orient(c, null); c.x = 0; c.y = y; const b = labelBox(c, idx); c.y += y - b[1]; y = labelBox(c, idx)[3] + 20; placed.push(labelBox(c, idx)); members.push(c); }
      clusters.push({ members, placed });
    }
    const bbOf = k => k.members.map(c => labelBox(c, idx)).reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);
    let cx = 0, rowTop = 0, rowBottom = 0;
    for (const k of clusters) {
      const b = bbOf(k), wdt = b[2] - b[0];
      if (cx > 0 && cx + wdt > 1600) { cx = 0; rowTop = rowBottom + 60; }
      const sx = Math.round((cx - b[0]) / 10) * 10, sy = Math.round((rowTop - b[1]) / 10) * 10;
      for (const c of k.members) { c.x += sx; c.y += sy; }
      cx += wdt + 60; rowBottom = Math.max(rowBottom, rowTop + (b[3] - b[1]));
    }
    let mx = 0, my = 0; for (const c of cs) { mx += c.x; my += c.y; }
    mx = Math.round(mx / cs.length / 10) * 10; my = Math.round(my / cs.length / 10) * 10;
    for (const c of cs) { c.x -= mx; c.y -= my; }
    if (S.connStyle === 'labels') S.connStyle = 'auto';   // wires between parts that are now close
  }

  function summary() {
    const idx = pinIndex();
    return {
      components: S.components.map(c => ({
        ref: c.ref, type: c.type, ...(c.lcsc ? { lcsc: c.lcsc } : {}), value: c.value, x: c.x, y: c.y, rot: c.rot || 0, footprint: c.footprint,
        pins: Lib.type(c.type).pins(c).map(p => `${p.num}:${p.name}${idx[c.ref + '.' + p.num] ? '=' + idx[c.ref + '.' + p.num] : ''}`).join(' ')
      })),
      nets: S.nets
    };
  }

  return {
    get S() { return S; }, DEFAULT_PCB_PRESET, blank, normalize, subscribe: f => subs.push(f), emit, begin, mutate, load, undo, redo, snapshot,
    // several edits as one undo step: mark = undoMark() before, squashUndo(mark) after
    undoMark: () => undoStack.length, squashUndo: m => { if (undoStack.length > m + 1) { const first = undoStack[m]; undoStack.length = m; undoStack.push(first); } },
    setLock: (tool, cb) => { lockedBy = tool || null; if (cb) onLocked = cb; }, get lockedBy() { return lockedBy; },
    canUndo: () => undoStack.length > 0, canRedo: () => redoStack.length > 0,
    comp, pinsWorld, bbox, pinIndex, netOf, resolvePins, addComponent, removeComponent, updateComponent, connect, disconnect,
    renameNet, removeNet, clear, setLibPart, fpNameFor, lcscOf, assignPart, copyParts, pasteParts, attachDb, erc, autoLayout, organize, spaceOut, labelBox, sheets, sheetOf, listSheets, deleteSheet, sheetColor, summary, isPower, isGround, invalidate, netsOfComp, nextRef, autoNetName
  };
})();
