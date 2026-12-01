'use strict';
// Packaging Generator storage: everything lives in this browser's IndexedDB ("cp-pack"): projects, version history,
// brand profiles and uploaded files (photos, spec sheets, manuals, CAD files). Nothing is sent to a server.
const PackStore = (() => {
  const DB = 'cp-pack', VER = 1;
  let dbp = null;
  function db() {
    if (dbp) return dbp;
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open(DB, VER);
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains('projects')) d.createObjectStore('projects', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('brands')) d.createObjectStore('brands', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('files')) d.createObjectStore('files', { keyPath: 'id' }).createIndex('project', 'project');
        if (!d.objectStoreNames.contains('versions')) d.createObjectStore('versions', { keyPath: 'id', autoIncrement: true }).createIndex('project', 'project');
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error || new Error('IndexedDB is not available in this browser (private window?)'));
    });
    return dbp;
  }
  const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  async function tx(store, mode, fn) {
    const d = await db(), t = d.transaction(store, mode), s = t.objectStore(store);
    const out = await fn(s);
    await new Promise((res, rej) => { t.oncomplete = res; t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); });
    return out;
  }
  const uid = p => (p || 'x') + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const all = store => tx(store, 'readonly', s => req(s.getAll()));
  const get = (store, id) => tx(store, 'readonly', s => req(s.get(id)));
  const put = (store, v) => tx(store, 'readwrite', s => req(s.put(v)));
  const del = (store, id) => tx(store, 'readwrite', s => req(s.delete(id)));
  const byProject = (store, pid) => tx(store, 'readonly', s => req(s.index('project').getAll(pid)));

  // ---- files: kept as Blob; a data URL is made on demand (and cached) for drawing and for the AI ----
  const urlCache = new Map();
  const toDataURL = blob => new Promise((res, rej) => { const f = new FileReader(); f.onload = () => res(f.result); f.onerror = () => rej(f.error); f.readAsDataURL(blob); });
  async function addFile(project, file, kind, extra) {
    const rec = Object.assign({ id: uid('f'), project, name: file.name || 'file', type: file.type || '', size: file.size || 0, kind, blob: file, added: Date.now() }, extra || {});
    if (/^image\//.test(rec.type)) { try { const d = await imageSize(file); rec.px = d; } catch (e) { } }
    await put('files', rec);
    return rec;
  }
  function imageSize(blob) {
    return new Promise((res, rej) => { const u = URL.createObjectURL(blob), i = new Image(); i.onload = () => { res({ w: i.naturalWidth, h: i.naturalHeight }); URL.revokeObjectURL(u); }; i.onerror = () => { URL.revokeObjectURL(u); rej(new Error('not an image')); }; i.src = u; });
  }
  async function fileURL(id) {
    if (!id) return '';
    if (urlCache.has(id)) return urlCache.get(id);
    const f = await get('files', id); if (!f) return '';
    const u = await toDataURL(f.blob); urlCache.set(id, u); return u;
  }

  // ---- versions: snapshots of a project (without the file blobs, which stay shared) ----
  async function snapshot(p, label) {
    await put('versions', { project: p.id, time: Date.now(), label: label || 'Saved', data: JSON.parse(JSON.stringify(p)) });
    const vs = (await byProject('versions', p.id)).sort((a, b) => b.time - a.time);
    for (const v of vs.slice(60)) await del('versions', v.id);   // keep the newest 60
  }
  async function versions(pid) { return (await byProject('versions', pid)).sort((a, b) => b.time - a.time); }

  async function deleteProject(pid) {
    for (const f of await byProject('files', pid)) { await del('files', f.id); urlCache.delete(f.id); }
    for (const v of await byProject('versions', pid)) await del('versions', v.id);
    await del('projects', pid);
  }
  async function duplicateProject(p) {
    const q = JSON.parse(JSON.stringify(p)); q.id = uid('p'); q.name = p.name + ' (copy)'; q.created = q.updated = Date.now();
    const map = {};
    for (const f of await byProject('files', p.id)) { const n = Object.assign({}, f, { id: uid('f'), project: q.id }); map[f.id] = n.id; await put('files', n); }
    // re-point file references inside the copy
    const s = JSON.stringify(q).replace(/"(f[a-z0-9]{8,})"/g, (m, id) => map[id] ? `"${map[id]}"` : m);
    const r = JSON.parse(s); await put('projects', r); return r;
  }

  return { db, uid, all, get, put, del, byProject, addFile, fileURL, imageSize, toDataURL, snapshot, versions, deleteProject, duplicateProject };
})();
