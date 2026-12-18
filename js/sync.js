'use strict';
// The sync engine: keeps the projects of this store and the design folders of one GitHub repository the same,
// without losing or doubling anything. It only decides and calls what it is given (remote, local, state, io), so it
// runs the same in the app, the website, the phone app and the tests (tools/test_sync.mjs).
//
// The rules:
//  1. A project is known by its id, never by its name. The folder of a project is remembered with the projects
//     (state.links) and in the repository's project list, so a rename never makes a second folder.
//  2. Every decision compares three things: this store now, GitHub now, and what both were at the last sync.
//     Only one side changed: that side wins. Nothing changed: nothing happens.
//  3. Both sides changed: nothing is overwritten. The project is listed as a conflict, the GitHub copy is put in its
//     history, and the user chooses: mine, GitHub's, or both as two projects.
//  4. A delete travels like an edit. Deleted here: removed from GitHub and written to CircuitPilot-deleted.csv, so the
//     other PCs move their copy to Deleted projects. An edit made after the delete wins over the delete.
//     Only a delete made after the project was last synced by these rules travels. A project that was deleted here
//     earlier, or under an older version, is left alone on both sides (it neither comes back nor is removed from
//     GitHub); "Clear local projects" forgets its projects, so they load again from GitHub.
//  5. Whatever is replaced stays reachable: here in the design history, on GitHub in the commit history.
//  6. All uploads and removals of one sync are one commit on top of the commit that was read. If someone else
//     committed in between, everything is read and decided again.
const Sync = (() => {
  const DELETED = 'CircuitPilot-deleted.csv', MANIFEST = '.circuitpilot-files';
  const validId = s => typeof s === 'string' && /^[A-Za-z0-9_.-]{1,80}$/.test(s);
  const iso = t => t > 0 ? new Date(t * 1000).toISOString().replace('T', ' ').slice(0, 19) : '';
  const unIso = s => { const d = Date.parse(String(s || '').trim().replace(' ', 'T') + 'Z'); return isNaN(d) ? 0 : d / 1000; };
  const cell = v => { const s = String(v == null ? '' : v); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  function csvRows(t) {
    const rows = []; let row = [], f = '', q = false;
    t = String(t || '').replace(/^\ufeff/, '');
    for (let i = 0; i < t.length; i++) {
      const c = t[i];
      if (q) { if (c === '"') { if (t[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
      else if (c === '"') q = true;
      else if (c === ',') { row.push(f); f = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
      else f += c;
    }
    if (f || row.length) { row.push(f); rows.push(row); }
    return rows;
  }
  // CircuitPilot-deleted.csv: the designs removed from the repository by a sync (their files stay in the commit
  // history). A design that came back after an edit keeps its row with the folder it is in now ("Restored in"): the old
  // folder name is never used for another design, so a PC that still points at it cannot write into the wrong design.
  const parseDeleted = t => csvRows(t).slice(1).filter(r => r[0]).map(r => ({ id: r[0].trim(), name: r[1] || '', folder: r[2] || '', at: unIso(r[3]), moved: (r[4] || '').trim() }));
  const deletedCsv = list => '\ufeff' + [['Project ID', 'Name', 'Folder', 'Deleted (UTC)', 'Restored in']].concat(list.map(r => [r.id, r.name, r.folder, iso(r.at), r.moved || ''])).map(r => r.map(cell).join(',')).join('\r\n') + '\r\n';

  // every design folder of the repository: { folder, path, sha, id, name, edited, created, parts }
  async function readIndex(env, snap, say) {
    const { remote, io } = env;
    const saved = snap.files.has(io.INDEX) ? io.indexParse(await remote.read(snap.files.get(io.INDEX))) : [];
    const listed = new Map(saved.map(r => [r.folder, r])), folders = new Map(), index = [];
    for (const [path, sha] of snap.files) {
      const m = /^([^/]+)\/[^/]+\.circuit\.json$/.exec(path);
      if (!m) continue;
      if (!folders.has(m[1])) folders.set(m[1], []);
      folders.get(m[1]).push({ path, sha });
    }
    for (const [folder, choices] of folders) {
      const row = Object.assign({ folder, created: 0 }, listed.get(folder) || {});
      choices.sort((a, b) => a.path.localeCompare(b.path));
      const file = choices.find(f => f.sha === row.sha) || choices.find(f => f.path === folder + '/' + io.fileSlug(row.name) + '.circuit.json') || choices[0];
      row.path = file.path;
      if (row.sha !== file.sha || !row.id || !row.edited) {
        say('Reading ' + folder + '…');
        try { row.data = JSON.parse(await remote.read(file.sha)); }
        catch (e) { row.broken = true; row.sha = file.sha; index.push(row); continue; }   // not a design file: left alone
        Object.assign(row, { name: row.data.name || row.name || folder, id: validId(row.data.id) ? row.data.id : row.id || '', edited: +row.data.edited || row.edited || 0, parts: (row.data.components || []).length });
      }
      row.sha = file.sha;
      index.push(row);
    }
    return index;
  }

  async function run(env, opts = {}) {
    for (let attempt = 1; ; attempt++) {
      try { return await once(env, opts); }
      catch (e) { if (e.status !== 422 || attempt >= 4) throw e; }   // someone else committed in between: read again
    }
  }

  async function once(env, opts) {
    const { remote, local, state, io } = env;
    const { downloadOnly = false, only = null, resolve = {}, maxRemovals = 2, open = null } = opts, say = opts.say || (() => { });
    const now = io.now ? io.now() : Date.now() / 1000;
    say('Reading the project list on GitHub…');
    const snap = await remote.snapshot(), index = await readIndex(env, snap, say);
    let tomb = snap.files.has(DELETED) ? parseDeleted(await remote.read(snap.files.get(DELETED))) : [];
    const st = Object.assign({ links: {}, conflicts: {}, forget: {}, sent: {} }, await state.load() || {});
    // deleted here: id → when. Projects that "Clear local projects" removed are forgotten, not deleted.
    const here = await local.list(), gone = new Map((await local.deleted()).filter(p => !(st.forget || {})[p.id]).map(p => [p.id, +p.deleted || 0]));
    const links = st.links, conflicts = st.conflicts, byId = new Map(here.map(p => [p.id, p]));
    const rep = { up: [], down: [], same: 0, conflicts: [], removedHere: [], removedThere: [], restored: [], skipped: [], held: [], asleep: [], aliases: 0, total: 0, reopen: false, times: {} };

    // ---- one row per design: several folders with the same id or the same file are one design (the others: aliases)
    const linkedFolder = new Set(here.map(p => links[p.id] && links[p.id].folder).filter(Boolean));
    const good = index.filter(r => !r.broken).sort((a, b) => Number(linkedFolder.has(b.folder)) - Number(linkedFolder.has(a.folder)) || (+b.edited || 0) - (+a.edited || 0) || a.folder.localeCompare(b.folder));
    const seenId = new Set(), seenSha = new Set(), rows = [], aliasIds = new Set(), aliasFolders = new Set();
    for (const r of good) {
      // the same id twice, or the same file twice without an id: a copied folder. Two ids are two designs, even when
      // their content is the same (a duplicated project).
      if (r.id ? seenId.has(r.id) : seenSha.has(r.sha)) { rep.aliases++; if (r.id) aliasIds.add(r.id); aliasFolders.add(r.folder); continue; }
      if (r.id) seenId.add(r.id); else seenSha.add(r.sha); rows.push(r);
    }
    const byFolder = new Map(rows.map(r => [r.folder, r]));
    const readRemote = async r => r.data || (r.data = JSON.parse(await remote.read(r.sha)));
    const rHash = async r => r.hash || (r.hash = await io.hash(await readRemote(r)));
    const localData = new Map(), lGet = async p => { if (!localData.has(p.id)) { const d = await local.get(p.id); localData.set(p.id, { d, hash: await io.hash(d) }); } return localData.get(p.id); };

    // ---- which project belongs to which folder: the remembered link, then the id, then (never synced before) the name
    const paired = new Map(), how = new Map(), claimed = new Set();
    const pair = (r, p, by) => { paired.set(r, p); how.set(r, by); claimed.add(p.id); };
    for (const p of here) {
      const r = links[p.id] && byFolder.get(links[p.id].folder);
      // a folder whose design carries the id of another project here is that project's, whatever an old link says
      if (r && !paired.has(r) && !(r.id && r.id !== p.id && byId.has(r.id))) pair(r, p, 'link');
    }
    for (const r of rows) if (!paired.has(r) && r.id && byId.has(r.id) && !claimed.has(r.id)) pair(r, byId.get(r.id), 'id');
    // Matching by name is only for a design this store has never seen (its id is not here, not in Deleted projects,
    // not in the links) and a project that was never synced: the first sync of a PC that already had a copy.
    const free = () => here.filter(p => !claimed.has(p.id) && !links[p.id]);
    const stranger = r => !paired.has(r) && !(r.id && (byId.has(r.id) || gone.has(r.id) || links[r.id])) && !Object.values(links).some(l => l.folder === r.folder);
    for (const r of rows) {      // identical designs with the same name are the same design
      const k = stranger(r) && io.nameKey(r.name); if (!k) continue;
      for (const p of free()) if (io.nameKey(p.name) === k && (await lGet(p)).hash === await rHash(r)) { pair(r, p, 'content'); break; }
    }
    for (const r of rows) {      // one project and one folder share a name: most likely the same design, to be confirmed
      const k = stranger(r) && io.nameKey(r.name); if (!k) continue;
      const ls = free().filter(p => io.nameKey(p.name) === k), rs = rows.filter(x => stranger(x) && io.nameKey(x.name) === k);
      if (ls.length === 1 && rs.length === 1) pair(r, ls[0], 'name');
    }

    // ---- what one sync changes
    const files = {}, remove = [], after = [], folders = new Set(index.map(r => r.folder).concat(tomb.map(t => t.folder)));   // a deleted design's folder name is never used again
    let indexChanged = false, tombChanged = false, removals = 0;
    const setLink = (pid, r, hash, updated) => { links[pid] = { folder: r.folder, sha: r.sha, hash, u: updated || 0, t: now }; delete conflicts[pid]; if (st.forget) delete st.forget[pid]; rep.times[pid] = { created: r.created || 0, edited: r.edited || 0 }; };
    const freeFolder = name => { const base = io.slug(name, 'design'); let f = base, i = 2; while (folders.has(f)) f = base + '-' + i++; folders.add(f); return f; };
    const untomb = (pid, folder) => { for (const t of tomb) if (t.id === pid && !t.moved) { t.moved = folder; tombChanged = true; } };
    async function download(r, pid) {
      say('Downloading ' + r.folder + '…');
      const d = await readRemote(r), out = await local.put(pid, Object.assign({}, d, { id: pid }));
      setLink(pid, r, await rHash(r), out && out.updated);
      rep.down.push(d.name || r.folder); if (pid === open) rep.reopen = true;
    }
    async function upload(p, r, d, hash) {
      const text = JSON.stringify(d, null, 1);
      if (!r) {
        const folder = freeFolder(p.name);
        r = { folder, created: +p.created || 0, path: folder + '/' + io.fileSlug(p.name) + '.circuit.json' }; index.push(r);
      }
      files[r.path] = text;
      Object.assign(r, { name: d.name || r.folder, id: p.id, edited: +d.edited || +p.edited || 0, parts: (d.components || []).length, sha: await io.gitSha(text), data: d, hash });
      indexChanged = true; untomb(p.id, r.folder);
      after.push(() => setLink(p.id, r, hash, p.updated)); rep.up.push(r.name);
      return r;
    }
    async function removeRemote(r, pid) {
      const prefix = r.folder + '/', mf = snap.files.get(prefix + MANIFEST);
      const made = mf ? new Set((await remote.read(mf)).split(/\r?\n/).map(x => x.trim()).filter(x => x && x[0] !== '#')) : new Set();
      for (const path of snap.files.keys()) if (path.startsWith(prefix)) { const rel = path.slice(prefix.length); if (made.has(rel) || rel === MANIFEST || (!rel.includes('/') && /\.circuit\.json$/.test(rel))) remove.push(path); }
      index.splice(index.indexOf(r), 1); indexChanged = true;
      tomb.push({ id: pid, name: r.name || r.folder, folder: r.folder, at: now, moved: '' }); tombChanged = true;
      const was = links[pid] && links[pid].hash;
      after.push(() => { st.sent[pid] = { at: now, hash: was || '' }; delete links[pid]; delete conflicts[pid]; }); rep.removedThere.push(r.name || r.folder);
    }

    // ---- projects that are here and on GitHub
    for (const [r, p] of [...paired]) {
      if (only && p.id !== only) continue;
      // what was synced last: also when the design has moved to another folder since (it was deleted and came back)
      const lk = links[p.id], inPlace = !!lk && lk.folder === r.folder, l = lk && lk.hash && (inPlace || !byFolder.has(lk.folder)) ? lk : null;
      if (inPlace && l.sha === r.sha && l.u && p.updated === l.u && !resolve[p.id]) { rep.same++; rep.times[p.id] = { created: r.created || 0, edited: r.edited || 0 }; continue; }   // neither side touched
      const { d, hash: cur } = await lGet(p), rh = await rHash(r);
      if (rh === cur) { setLink(p.id, r, cur, p.updated); rep.same++; continue; }
      const localChanged = !l || l.hash !== cur, remoteChanged = !l || ((!inPlace || l.sha !== r.sha) && rh !== l.hash);
      let act = resolve[p.id] === 'mine' ? 'up' : resolve[p.id] === 'theirs' ? 'down' : resolve[p.id] === 'both' ? 'both' : null;
      if (!act) {
        if (l) act = localChanged && remoteChanged ? 'conflict' : localChanged ? 'up' : 'down';
        else if (how.get(r) === 'id' || how.get(r) === 'link') { const a = +d.edited || 0, b = +r.data.edited || 0; act = a && b && a !== b ? (a > b ? 'up' : 'down') : 'conflict'; }
        else act = 'conflict';
      }
      if (act === 'down' && p.locked) { rep.held.push((p.name || 'Untitled') + ' (locked here, newer on GitHub)'); continue; }
      if ((act === 'up' || act === 'both') && downloadOnly) { rep.held.push((p.name || 'Untitled') + ' (changed here, not uploaded)'); continue; }
      if (act === 'down') await download(r, p.id);
      else if (act === 'up') await upload(p, r, d, cur);
      else if (act === 'both') {
        if (how.get(r) === 'name' || how.get(r) === 'content') {
          // two different designs that share a name: each stays what it is, GitHub's comes here, this one goes up
          const nid = validId(r.id) && !byId.has(r.id) ? r.id : 'gh-' + (await io.gitSha((env.repo || '').toLowerCase() + '/' + r.folder)).slice(0, 24);
          await download(r, nid); byId.set(nid, { id: nid }); claimed.add(nid); delete conflicts[p.id];
          await upload(p, null, d, cur);
        } else {
          // one design, two versions: this project takes GitHub's version (as every other PC has it) and the version
          // made here becomes a new project with its own folder
          const nid = 'c' + (await io.gitSha(p.id + '/' + cur)).slice(0, 11), mine = Object.assign({}, d, { id: nid, name: (d.name || 'Untitled') + ' (my version)' });
          const out = await local.put(nid, mine); claimed.add(nid);
          await upload({ id: nid, name: mine.name, created: now, edited: +d.edited || 0, updated: out && out.updated }, null, mine, await io.hash(mine));
          await download(r, p.id);
        }
      } else {
        const c = conflicts[p.id];
        if (!c || c.sha !== r.sha) { try { await local.addVersion(p.id, Object.assign({}, r.data, { id: p.id }), 'GitHub version', 'The copy on GitHub when both sides had changed'); } catch (e) { } }
        conflicts[p.id] = { folder: r.folder, sha: r.sha, name: p.name || 'Untitled', remoteName: r.name || r.folder, localEdited: +d.edited || +p.edited || 0, remoteEdited: +r.data.edited || r.edited || 0,
          localParts: (d.components || []).length, remoteParts: (r.data.components || []).length, kind: l ? 'changed on both sides' : how.get(r) === 'name' ? 'same name, not linked before' : 'not synced before', at: (c && c.at) || now };
        rep.conflicts.push(p.name || 'Untitled');
      }
    }

    // ---- designs on GitHub that are not here
    for (const r of rows) {
      if (paired.has(r)) continue;
      const was = Object.keys(links).find(pid => links[pid].folder === r.folder && !byId.has(pid)) || (validId(r.id) && !byId.has(r.id) ? r.id : '');
      if (only && was !== only) continue;
      if (was && gone.has(was) && resolve[was] !== 'theirs') {      // deleted here
        const l = links[was], sent = st.sent[was];
        if (sent) {
          // this PC already carried the delete over and the design is on GitHub again: changed since → the edit wins and
          // it comes back; the same as it was (an older version of the app put it back) → left alone
          // (still listed as deleted and unchanged: an older version of the app put it back)
          if (await rHash(r) !== sent.hash || !tomb.some(t => t.id === was && !t.moved)) { await download(r, was); byId.set(was, { id: was }); delete st.sent[was]; rep.restored.push(r.name || r.folder); } else rep.asleep.push(r.name || r.folder);
          continue;
        }
        // a delete from before these rules synced the project (or from an older version) does not travel: left alone
        if (!(l && l.t && gone.get(was) > l.t)) { rep.asleep.push(r.name || r.folder); continue; }
        const same = l.sha === r.sha || await rHash(r) === l.hash;
        if (same) {
          if (downloadOnly) continue;
          if (removals >= maxRemovals) { rep.held.push((r.name || r.folder) + ' (deleted here: not yet removed from GitHub)'); continue; }
          removals++; await removeRemote(r, was); continue;
        }
        await download(r, was); rep.restored.push(r.name || r.folder);   // changed on another PC after the delete here: the edit wins
        continue;
      }
      const pid = was || 'gh-' + (await io.gitSha((env.repo || '').toLowerCase() + '/' + r.folder)).slice(0, 24);
      if (byId.has(pid)) { rep.held.push((r.name || r.folder) + ' (its id is used by another project here)'); continue; }
      await download(r, pid); byId.set(pid, { id: pid });
    }

    // ---- projects here that are not on GitHub
    const dead = new Map(tomb.filter(t => !t.moved).map(t => [t.id, t]));
    for (const p of here) {
      if (claimed.has(p.id) || (only && p.id !== only)) continue;
      const l = links[p.id];
      const wasDeleted = dead.has(p.id) || (l && tomb.some(t => !t.moved && t.folder === l.folder));
      if (wasDeleted && resolve[p.id] !== 'mine') {                // deleted on another PC
        const { hash: cur } = await lGet(p);
        if (l && l.hash === cur && !p.locked) {
          if (removals >= maxRemovals) { rep.held.push((p.name || 'Untitled') + ' (deleted on another PC: still here)'); continue; }
          try { await local.remove(p.id); } catch (e) { rep.held.push((p.name || 'Untitled') + ' (deleted on another PC: ' + e.message + ')'); continue; }
          removals++; st.sent[p.id] = { at: now, hash: cur }; gone.set(p.id, now); byId.delete(p.id); delete links[p.id]; delete conflicts[p.id]; rep.removedHere.push(p.name || 'Untitled'); if (p.id === open) rep.reopen = true;
          continue;
        }
      }
      if (downloadOnly) continue;
      if (!p.parts && !p.pcb) { rep.skipped.push(p.name || 'Untitled'); continue; }
      // already on GitHub in a second folder of the same design: never upload it yet again
      if (aliasIds.has(p.id) || (l && aliasFolders.has(l.folder))) { rep.held.push((p.name || 'Untitled') + ' (GitHub has two folders for this design: remove one there)'); continue; }
      const { d, hash: cur } = await lGet(p);
      await upload(p, null, d, cur);
    }

    // links of projects that exist neither here nor in Deleted projects any more are of no use
    if (!only) for (const pid of Object.keys(links)) if (!byId.has(pid) && (!gone.has(pid) || !byFolder.has(links[pid].folder))) {
      // deleted here after its last sync, and already gone from GitHub (another PC carried the same delete over):
      // remembered like a delete this PC sent, so that an edit made elsewhere still brings the design back
      const l = links[pid]; if (gone.has(pid) && l.t && gone.get(pid) > l.t && !st.sent[pid]) st.sent[pid] = { at: now, hash: l.hash || '' };
      delete links[pid];
    }
    for (const pid of Object.keys(conflicts)) if (!byId.has(pid)) delete conflicts[pid];
    for (const pid of Object.keys(st.sent)) if (byId.has(pid) || !gone.has(pid)) delete st.sent[pid];

    // ---- one commit
    if (!downloadOnly && !only && !indexChanged) { const cur = snap.files.get(io.INDEX); if (index.some(r => !r.broken) && cur !== await io.gitSha(io.indexCsv(index.filter(r => !r.broken)))) indexChanged = true; }
    if (indexChanged) files[io.INDEX] = io.indexCsv(index.filter(r => !r.broken));
    if (tombChanged) files[DELETED] = deletedCsv(tomb);
    await state.save(st);       // downloads and conflicts are remembered even if the upload below fails
    if (Object.keys(files).length || remove.length) {
      say('Saving to GitHub…');
      const n = rep.up.length, m = rep.removedThere.length;
      await remote.commit({ snap, files, remove, message: 'Sync: ' + n + ' updated' + (m ? ', ' + m + ' removed' : '') + (rep.up.length ? ' (' + rep.up.slice(0, 3).join(', ') + (rep.up.length > 3 ? ' …' : '') + ')' : '') });
      for (const f of after) await f();
      await state.save(st);
    }
    rep.total = index.filter(r => !r.broken).length - rep.aliases;
    rep.open = Object.keys(conflicts).length;
    return rep;
  }

  // How each project stands, from what the last sync remembered (no network): for the Projects list.
  //   'conflict' | 'changed' (edited here since the last sync) | 'synced' | 'local' (never sent to GitHub)
  function status(st, projects) {
    const out = {}, links = (st && st.links) || {}, conflicts = (st && st.conflicts) || {};
    for (const p of projects) out[p.id] = conflicts[p.id] ? 'conflict' : !links[p.id] ? 'local' : links[p.id].u && p.updated > links[p.id].u + 0.001 ? 'changed' : 'synced';
    return out;
  }

  return { run, status, readIndex, parseDeleted, deletedCsv, DELETED };
})();
if (typeof module !== 'undefined') module.exports = Sync;
