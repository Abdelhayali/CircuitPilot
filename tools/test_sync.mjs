// Tests of the sync engine (js/sync.js) against a simulated GitHub repository and several simulated PCs.
//   node tools/test_sync.mjs
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { webcrypto } from 'node:crypto';
if (!globalThis.crypto) globalThis.crypto = webcrypto;
const require = createRequire(import.meta.url), root = new URL('..', import.meta.url);
const Sync = require('../js/sync.js');
globalThis.localStorage = { getItem: () => null, setItem() { }, removeItem() { } };
globalThis.window = {}; globalThis.location = { hostname: 'x', origin: 'http://x' };
const GitHub = new Function(fs.readFileSync(new URL('js/github.js', root), 'utf8') + '; return GitHub;')();

const stable = v => JSON.stringify(v, (_, x) => x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map(k => [k, x[k]])) : x);
const io = {
  INDEX: GitHub.INDEX, indexParse: GitHub.indexParse, indexCsv: GitHub.indexCsv, gitSha: GitHub.gitSha, slug: GitHub.slug,
  fileSlug: n => GitHub.slug(n, 'design'),
  nameKey: n => { const k = String(n || '').trim().toLowerCase(); return !k || /^untitled/.test(k) ? '' : k; },
  hash: d => { const c = { ...d }; for (const k of ['id', 'updated', 'created', 'edited']) delete c[k]; return GitHub.gitSha(stable(c)); },
};
let clock = 1000;
const tick = () => ++clock;

class Repo {
  constructor() { this.files = new Map(); this.blobs = new Map(); this.head = 0; this.commits = []; this.raceOnce = null; }
  async snapshot() { return { head: this.head, files: new Map([...this.files]) }; }
  async read(sha) { if (!this.blobs.has(sha)) throw new Error('no blob ' + sha); return this.blobs.get(sha); }
  async put(path, text) { const sha = await GitHub.gitSha(text); this.blobs.set(sha, text); this.files.set(path, sha); }
  async commit({ snap, files, remove, message }) {
    if (this.raceOnce) { const f = this.raceOnce; this.raceOnce = null; await f(); }
    if (snap.head !== this.head) { const e = new Error('not a fast forward'); e.status = 422; throw e; }
    for (const [p, t] of Object.entries(files)) await this.put(p, t);
    for (const p of remove || []) this.files.delete(p);
    this.head++; this.commits.push({ message, files: Object.keys(files), remove: [...(remove || [])], tree: new Map(this.files) });
  }
  designs() { return [...this.files.keys()].filter(p => /\.circuit\.json$/.test(p)); }
  async ids() { const out = []; for (const p of this.designs()) out.push(JSON.parse(await this.read(this.files.get(p))).id); return out; }
}
class PC {
  constructor(name, repo) { this.name = name; this.repo = repo; this.projects = new Map(); this.gone = new Map(); this.versions = []; this.st = null; this.n = 0; }
  env() {
    const pc = this;
    return {
      repo: 'me/designs', io: { ...io, now: () => tick(), newId: () => pc.name + '-new' + (++pc.n) }, remote: this.repo,
      local: {
        list: async () => [...pc.projects.values()].map(p => ({ id: p.id, name: p.data.name, updated: p.updated, created: p.created, edited: p.data.edited || p.updated, parts: (p.data.components || []).length, pcb: false, locked: !!p.data.locked })),
        deleted: async () => [...pc.gone].map(([id, g]) => ({ id, deleted: g.at })),
        lastDeleted: async id => pc.gone.get(id).data,
        get: async id => JSON.parse(JSON.stringify(pc.projects.get(id).data)),
        put: async (id, data) => pc.store(id, data, 'sync'),
        remove: async id => pc.del(id),
        addVersion: async (id, data, reason) => { pc.versions.push({ id, data, reason }); },
      },
      state: { load: async () => pc.st && JSON.parse(JSON.stringify(pc.st)), save: async s => { pc.st = JSON.parse(JSON.stringify(s)); } },
    };
  }
  store(id, data, reason = 'save') {
    const old = this.projects.get(id), now = tick();
    if (old) this.versions.push({ id, data: old.data, reason });
    this.gone.delete(id);
    this.projects.set(id, { id, data: { ...data, id }, created: old ? old.created : now, updated: now });
    return { id, updated: now };
  }
  create(name, parts = 1) { const id = this.name + (++this.n); this.store(id, { name, components: Array.from({ length: parts }, (_, i) => ({ ref: 'R' + i })), edited: tick() }); return id; }
  edit(id, mark) { const d = { ...this.projects.get(id).data }; d.components = [...d.components, { ref: mark || 'E' + tick() }]; d.edited = tick(); this.store(id, d); }
  rename(id, name) { const d = { ...this.projects.get(id).data, name, edited: tick() }; this.store(id, d); }
  del(id) { const p = this.projects.get(id); if (!p) return; this.gone.set(id, { data: p.data, at: tick() }); this.versions.push({ id, data: p.data, reason: 'deleted' }); this.projects.delete(id); }
  sync(opts = {}) { return Sync.run(this.env(), opts); }
  names() { return [...this.projects.values()].map(p => p.data.name).sort(); }
  // what this PC holds: every design by name and content (the id of a design made separately on two PCs may differ)
  async sig() { const out = []; for (const p of this.projects.values()) out.push(await io.hash(p.data) + ':' + p.data.name); return out.sort().join('|'); }
}
let failed = 0, passed = 0;
const ok = (c, what) => { if (c) passed++; else { failed++; console.log('  FAIL: ' + what); } };
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), what + ' — got ' + JSON.stringify(a) + ', want ' + JSON.stringify(b));
async function test(name, fn) { const before = failed; try { await fn(); } catch (e) { failed++; console.log('  ERROR: ' + (e.stack || e)); } console.log((failed === before ? 'ok   ' : 'FAIL ') + name); }

await test('a new project goes up once and comes down with the same id', async () => {
  const repo = new Repo(), a = new PC('a', repo), b = new PC('b', repo);
  const id = a.create('Band v8', 3);
  let r = await a.sync(); eq(r.up, ['Band v8'], 'uploaded');
  eq(repo.designs(), ['band-v8/band-v8.circuit.json'], 'one folder');
  r = await b.sync(); eq(r.down, ['Band v8'], 'downloaded'); ok(b.projects.has(id), 'same id on the second PC');
  const head = repo.head; await a.sync(); await b.sync(); await a.sync(); eq(repo.head, head, 'further syncs commit nothing');
  eq(await a.sig(), await b.sig(), 'both PCs the same');
});
await test('an edit on one PC reaches the other; the replaced state stays in its history', async () => {
  const repo = new Repo(), a = new PC('a', repo), b = new PC('b', repo), id = a.create('Chest', 2);
  await a.sync(); await b.sync(); a.edit(id, 'NEW');
  let r = await a.sync(); eq(r.up, ['Chest'], 'up'); r = await b.sync(); eq(r.down, ['Chest'], 'down');
  ok(b.projects.get(id).data.components.some(c => c.ref === 'NEW'), 'B has the edit');
  ok(b.versions.some(v => v.id === id && v.data.components.length === 2), 'B kept its earlier state');
  eq(repo.designs().length, 1, 'still one folder');
});
await test('both sides changed: nothing is overwritten, the user decides', async () => {
  for (const pick of ['mine', 'theirs', 'both']) {
    const repo = new Repo(), a = new PC('a', repo), b = new PC('b', repo), id = a.create('Node', 2);
    await a.sync(); await b.sync(); a.edit(id, 'A1'); b.edit(id, 'B1'); await a.sync();
    const before = JSON.stringify(b.projects.get(id).data), head = repo.head;
    let r = await b.sync(); eq(r.conflicts, ['Node'], 'conflict reported'); eq(JSON.stringify(b.projects.get(id).data), before, 'local untouched'); eq(repo.head, head, 'GitHub untouched');
    ok(b.versions.some(v => v.reason === 'GitHub version' && v.data.components.some(c => c.ref === 'A1')), 'GitHub copy put in the history');
    r = await b.sync(); eq(r.conflicts, ['Node'], 'still a conflict on the next sync'); eq(b.versions.filter(v => v.reason === 'GitHub version').length, 1, 'history copy made once');
    r = await b.sync({ resolve: { [id]: pick } });
    eq(r.conflicts, [], 'resolved (' + pick + ')'); eq(Object.keys(b.st.conflicts), [], 'no conflict left');
    await a.sync(); await b.sync(); await a.sync();
    eq(await a.sig(), await b.sig(), 'both PCs the same after ' + pick);
    const refs = [...a.projects.values()].flatMap(p => p.data.components.map(c => c.ref));
    if (pick === 'mine') ok(refs.includes('B1') && !refs.includes('A1') && a.projects.size === 1, 'mine won');
    if (pick === 'theirs') ok(refs.includes('A1') && !refs.includes('B1') && a.projects.size === 1, 'theirs won');
    if (pick === 'both') { ok(refs.includes('A1') && refs.includes('B1') && a.projects.size === 2, 'both kept as two projects'); eq(new Set(await repo.ids()).size, 2, 'two ids on GitHub'); ok(a.projects.get(id).data.components.some(c => c.ref === 'A1') && b.projects.get(id).data.components.some(c => c.ref === 'A1'), 'the project itself has GitHub’s version on both PCs'); }
  }
});
await test('a rename keeps the folder', async () => {
  const repo = new Repo(), a = new PC('a', repo), b = new PC('b', repo), id = a.create('Old name', 2);
  await a.sync(); await b.sync(); a.rename(id, 'New name'); await a.sync(); await b.sync();
  eq(repo.designs().length, 1, 'one design file'); eq(b.names(), ['New name'], 'B has the new name'); eq(b.projects.size, 1, 'no second project');
});
await test('a delete travels and nothing comes back', async () => {
  const repo = new Repo(), a = new PC('a', repo), b = new PC('b', repo), id = a.create('Trash me', 2), keep = a.create('Keep me', 2);
  await repo.put('trash-me/notes.txt', 'my own notes'); await a.sync(); await b.sync();
  await repo.put('trash-me/.circuitpilot-files', '# made\ntrash-me.circuit.json\nREADME.md\n'); await repo.put('trash-me/README.md', 'x'); repo.head++;
  a.del(id); let r = await a.sync(); eq(r.removedThere, ['Trash me'], 'removed from GitHub');
  ok(!repo.files.has('trash-me/trash-me.circuit.json') && !repo.files.has('trash-me/README.md'), 'its files are gone'); ok(repo.files.has('trash-me/notes.txt'), 'the user’s own file stays');
  r = await a.sync(); eq(r.down, [], 'it does not come back'); ok(!a.projects.has(id), 'still deleted on A');
  r = await b.sync(); eq(r.removedHere, ['Trash me'], 'moved to Deleted projects on B'); ok(b.gone.has(id), 'recoverable on B'); ok(b.projects.has(keep), 'the other project stays');
  const head = repo.head; await a.sync(); await b.sync(); eq(repo.head, head, 'stable afterwards');
});
await test('an edit made after a delete wins over the delete', async () => {
  const repo = new Repo(), a = new PC('a', repo), b = new PC('b', repo), id = a.create('Edited later', 2);
  await a.sync(); await b.sync(); a.del(id); await a.sync(); b.edit(id, 'B-EDIT');
  let r = await b.sync(); eq(r.removedHere, [], 'not removed on B'); eq(r.up, ['Edited later'], 'uploaded again');
  r = await a.sync(); ok(a.projects.has(id) && a.projects.get(id).data.components.some(c => c.ref === 'B-EDIT'), 'A has it again with the edit');
  ok(/Edited later,edited-later,[^,]+,edited-later-2/.test(await repo.read(repo.files.get('CircuitPilot-deleted.csv'))), 'the list says where it came back');
  await a.sync(); await b.sync(); ok(a.projects.has(id) && b.projects.has(id), 'it stays on both PCs');
});
await test('deleted here but changed on another PC before the sync: it is restored, not removed', async () => {
  const repo = new Repo(), a = new PC('a', repo), b = new PC('b', repo), id = a.create('Race', 2);
  await a.sync(); await b.sync(); b.edit(id, 'B2'); await b.sync(); a.del(id);
  const r = await a.sync(); eq(r.restored, ['Race'], 'restored'); eq(r.removedThere, [], 'not removed from GitHub'); ok(a.projects.get(id).data.components.some(c => c.ref === 'B2'), 'A has the newer state');
});
await test('the links are lost: no duplicate, no overwrite', async () => {
  const repo = new Repo(), a = new PC('a', repo), b = new PC('b', repo), id = a.create('Lost links', 2), id2 = a.create('Second', 2);
  await a.sync(); await b.sync(); b.st = null; a.edit(id, 'A9'); await a.sync();
  let r = await b.sync(); eq(repo.designs().length, 2, 'no extra folder'); eq(b.projects.size, 2, 'no extra project');
  ok(b.projects.get(id).data.components.some(c => c.ref === 'A9'), 'the newer copy arrived'); eq(r.conflicts, [], 'no conflict needed');
  b.st = null; b.edit(id2, 'B9'); r = await b.sync(); eq(r.up, ['Second'], 'the newer local copy went up'); eq(repo.designs().length, 2, 'still two');
});
await test('someone else commits during the sync: everything is decided again', async () => {
  const repo = new Repo(), a = new PC('a', repo), b = new PC('b', repo), id = a.create('Busy', 2);
  await a.sync(); await b.sync(); a.edit(id, 'A-FIRST'); b.edit(id, 'B-SECOND');
  repo.raceOnce = async () => { await a.sync(); };     // A's commit lands between B's read and B's commit
  const r = await b.sync(); eq(r.conflicts, ['Busy'], 'B sees the conflict instead of overwriting A');
  ok(JSON.parse(await repo.read(repo.files.get('busy/busy.circuit.json'))).components.some(c => c.ref === 'A-FIRST'), 'A’s commit is intact');
});
await test('same design made separately on two PCs (different ids)', async () => {
  const repo = new Repo(), a = new PC('a', repo), b = new PC('b', repo);
  a.create('Shared', 2); b.create('Shared', 2); await a.sync();
  let r = await b.sync(); eq(b.projects.size, 1, 'identical: linked, not doubled'); eq(repo.designs().length, 1, 'one folder'); eq(r.same, 1, 'same');
  const repo2 = new Repo(), c = new PC('c', repo2), d = new PC('d', repo2);
  c.create('Twin', 2); const did = d.create('Twin', 5); await c.sync();
  r = await d.sync(); eq(r.conflicts, ['Twin'], 'different content: asked, not merged'); eq(d.projects.size, 1, 'nothing changed yet');
  r = await d.sync({ resolve: { [did]: 'both' } }); eq(d.projects.size, 2, 'both kept'); await c.sync(); await d.sync(); await c.sync();
  eq(await c.sig(), await d.sig(), 'same on both PCs'); eq(repo2.designs().length, 2, 'two folders');
});
await test('a design linked by content (different ids) is still deleted everywhere', async () => {
  const repo = new Repo(), a = new PC('a', repo), b = new PC('b', repo), ia = a.create('Twice', 2), ib = b.create('Twice', 2);
  await a.sync(); await b.sync(); eq(repo.designs().length, 1, 'one folder'); a.del(ia); await a.sync();
  const r = await b.sync(); eq(r.removedHere, ['Twice'], 'removed on B'); eq(r.up, [], 'not uploaded again'); await a.sync(); eq(a.projects.size, 0, 'stays deleted on A');
  const n = a.create('Twice', 4); await a.sync(); ok(!repo.files.has('twice/twice.circuit.json') && repo.files.has('twice-2/twice.circuit.json'), 'a new design does not reuse the deleted folder');
});
await test('a duplicated project (same content, two ids) is two designs, each uploaded once', async () => {
  const repo = new Repo(), a = new PC('a', repo), b = new PC('b', repo), one = a.create('Copy', 2), two = a.create('Copy', 2);
  await a.sync(); eq(repo.designs().length, 2, 'two folders'); const head = repo.head;
  await a.sync(); await a.sync(); eq(repo.head, head, 'no further uploads'); await b.sync(); eq(b.projects.size, 2, 'two projects on B'); await a.sync(); eq(repo.designs().length, 2, 'still two');
});
await test('two folders with the same design on GitHub: one project here', async () => {
  const repo = new Repo(), a = new PC('a', repo), b = new PC('b', repo), id = a.create('Doubled', 2);
  await a.sync(); await repo.put('doubled-2/doubled.circuit.json', await repo.read(repo.files.get('doubled/doubled.circuit.json'))); repo.head++;
  const r = await b.sync(); eq(b.projects.size, 1, 'one project'); eq(r.aliases, 1, 'the second folder is reported');
  await a.sync(); await b.sync(); eq(a.projects.size, 1, 'A unchanged'); ok(repo.files.has('doubled-2/doubled.circuit.json'), 'the extra folder is left alone');
});
await test('a delete from before the last sync (an older version, or never synced) does not travel', async () => {
  const repo = new Repo(), a = new PC('a', repo), b = new PC('b', repo), id = a.create('Old delete', 2), id2 = a.create('Archive', 2);
  await a.sync(); await b.sync();
  for (const l of Object.values(b.st.links)) delete l.t;            // links as an older version left them
  b.del(id); const head = repo.head; let r = await b.sync();
  eq(r.removedThere, [], 'not removed from GitHub'); eq(r.down, [], 'and it does not come back'); eq(r.asleep, ['Old delete'], 'reported as left alone'); eq(repo.head, head, 'GitHub untouched');
  r = await b.sync(); eq(repo.head, head, 'still untouched on the next sync'); ok(a.projects.has(id), 'PC A keeps it');
  // "Clear local projects": forgotten, so the next sync loads them again
  b.del(id2); b.st.forget = { [id2]: true, [id]: true }; delete b.st.links[id2]; r = await b.sync();
  eq(r.down.sort(), ['Archive', 'Old delete'], 'cleared projects load again'); eq(repo.designs().length, 2, 'both still on GitHub'); eq(Object.keys(b.st.forget), [], 'and are no longer marked');
  b.del(id2); r = await b.sync(); eq(r.removedThere, ['Archive'], 'a delete made after that does travel');
});
await test('many deletes are held back', async () => {
  const repo = new Repo(), a = new PC('a', repo), ids = [1, 2, 3, 4, 5].map(i => a.create('P' + i, 2));
  await a.sync(); ids.forEach(id => a.del(id));
  let r = await a.sync(); eq(r.removedThere.length, 2, 'two removed'); eq(r.held.length, 3, 'three held');
  r = await a.sync({ maxRemovals: 100 }); eq(r.removedThere.length, 3, 'the rest after the user agreed'); eq(repo.designs().length, 0, 'all gone');
});
await test('download only never uploads; locked projects are not replaced', async () => {
  const repo = new Repo(), a = new PC('a', repo), b = new PC('b', repo), id = a.create('Locked one', 2);
  await a.sync(); await b.sync(); b.create('Local only', 2); const head = repo.head;
  let r = await b.sync({ downloadOnly: true }); eq(repo.head, head, 'nothing uploaded'); eq(r.up, [], 'no uploads');
  b.projects.get(id).data.locked = true; b.projects.get(id).updated = tick(); await b.sync(); await a.sync();
  a.edit(id, 'A7'); await a.sync();
  r = await b.sync(); ok(r.held.length === 1 || r.conflicts.length === 1, 'held'); ok(!b.projects.get(id).data.components.some(c => c.ref === 'A7'), 'locked copy untouched');
});
await test('one project only (the check before an auto-save)', async () => {
  const repo = new Repo(), a = new PC('a', repo), b = new PC('b', repo), id = a.create('One', 2), other = a.create('Other', 2);
  await a.sync(); await b.sync(); a.edit(id, 'A1'); a.edit(other, 'A2'); await a.sync();
  const r = await b.sync({ only: id }); eq(r.down, ['One'], 'only that project'); ok(!b.projects.get(other).data.components.some(c => c.ref === 'A2'), 'the other one waits');
});
await test('random work on three PCs ends the same everywhere, with nothing doubled', async () => {
  let seed = +(process.env.SEED || 7); const rnd = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  for (let round = 0; round < +(process.env.ROUNDS || 400); round++) {
    const repo = new Repo(), pcs = ['a', 'b', 'c'].map(n => new PC(n, repo));
    for (let step = 0; step < 60; step++) {
      const pc = pcs[rnd(3)], ids = [...pc.projects.keys()], id = ids[rnd(ids.length || 1)], op = rnd(10);
      if (op < 2 || !id) pc.create('Design ' + rnd(6), 1 + rnd(3));
      else if (op < 5) pc.edit(id);
      else if (op < 6) pc.rename(id, 'Design ' + rnd(6));
      else if (op < 7) pc.del(id);
      else {
        const r = await pc.sync(); let r2 = null, pick = null;
        if (r.conflicts.length) { pick = Object.fromEntries(Object.keys(pc.st.conflicts).map(k => [k, ['mine', 'theirs', 'both'][rnd(3)]])); r2 = await pc.sync({ resolve: pick }); }
        if (process.env.TRACE && round === +process.env.TRACE) {
          const ids = await repo.ids(); console.log(step, pc.name, 'sync', JSON.stringify({ up: r.up, down: r.down, c: r.conflicts, rh: r.removedHere, rt: r.removedThere, held: r.held }), pick ? 'resolve ' + JSON.stringify(pick) + ' ' + JSON.stringify({ up: r2.up, down: r2.down }) : '');
          console.log('     ', repo.designs().map((p, i) => p.split('/')[0] + '=' + ids[i]).join(' '), '| links', Object.entries(pc.st.links).map(([k, v]) => k + '>' + v.folder).join(' '));
        }
      }
      if (process.env.TRACE && round === +process.env.TRACE && op < 7) console.log(step, pc.name, op < 2 || !id ? 'create' : op < 5 ? 'edit ' + id : op < 6 ? 'rename ' + id : 'delete ' + id);
    }
    for (let i = 0; i < 4; i++) for (const pc of pcs) { await pc.sync({ maxRemovals: 100 }); if (Object.keys(pc.st.conflicts).length) await pc.sync({ maxRemovals: 100, resolve: Object.fromEntries(Object.keys(pc.st.conflicts).map(k => [k, 'mine'])) }); }
    const head = repo.head; for (const pc of pcs) await pc.sync();
    const sigs = await Promise.all(pcs.map(p => p.sig())), ids = await repo.ids();
    if (process.env.DEBUG && (sigs[0] !== sigs[1] || sigs[1] !== sigs[2])) {
      for (const pc of pcs) { console.log('PC', pc.name); for (const p of pc.projects.values()) console.log('  ', p.id, p.data.name, (await io.hash(p.data)).slice(0, 6), JSON.stringify(pc.st.links[p.id] || null), pc.projects.get(p.id).data.locked ? 'locked' : ''); console.log('   gone', [...pc.gone.keys()].join(','), 'conflicts', JSON.stringify(pc.st.conflicts)); console.log('   last', JSON.stringify(await pc.sync())); }
      for (const [path, sha] of repo.files) console.log(' R', path, sha.slice(0, 6), /json$/.test(path) ? JSON.parse(await repo.read(sha)).id : ''); console.log(await repo.read(repo.files.get('CircuitPilot-deleted.csv') || [...repo.files.values()][0]));
    }
    if (sigs[0] !== sigs[1] || sigs[1] !== sigs[2]) { ok(false, 'round ' + round + ': the PCs differ\n   ' + sigs.join('\n   ')); break; }
    if (new Set(ids).size !== ids.length) { ok(false, 'round ' + round + ': an id is in two folders'); break; }
    if (repo.head !== head) { ok(false, 'round ' + round + ': a sync with nothing to do committed'); break; }
    if (ids.length !== pcs[0].projects.size) { ok(false, 'round ' + round + ': ' + ids.length + ' on GitHub, ' + pcs[0].projects.size + ' here'); break; }
    ok(true, 'round');
  }
});
console.log(failed ? '\n' + failed + ' FAILED, ' + passed + ' passed' : '\nAll ' + passed + ' checks passed');
process.exit(failed ? 1 : 0);
