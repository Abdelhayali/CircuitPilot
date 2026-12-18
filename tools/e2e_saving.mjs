// End-to-end test of the saving system in a real browser: two CircuitPilot servers (two "PCs", each with its own
// empty project store in a temporary folder), one simulated GitHub, the real page in headless Edge or Chrome.
//   node tools/e2e_saving.mjs            the Windows app / server.py store (projects.db)
//   node tools/e2e_saving.mjs --web      the website / phone app store (the browser's own storage)
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-e2e-')), sleep = ms => new Promise(r => setTimeout(r, ms));
const kids = [];
let failed = 0, passed = 0;
const ok = (c, what) => { if (c) { passed++; console.log('  ok   ' + what); } else { failed++; console.log('  FAIL ' + what); } };

// ---------------- a simulated GitHub (the REST calls js/github.js makes) ----------------
const sha1 = b => crypto.createHash('sha1').update(b).digest('hex');
const gh = { blobs: new Map(), trees: new Map(), commits: new Map(), head: null, n: 0 };
const putTree = m => { const id = sha1(JSON.stringify([...m].sort())); gh.trees.set(id, m); return id; };
const putCommit = (tree, parents, message) => { const id = sha1(tree + parents.join() + message + (++gh.n)); gh.commits.set(id, { tree, parents, message, date: new Date(Date.now() + gh.n * 1000).toISOString() }); return id; };
gh.head = putCommit(putTree(new Map([['README.md', (() => { const b = Buffer.from('# designs\n'); const id = sha1(Buffer.concat([Buffer.from('blob ' + b.length + '\0'), b])); gh.blobs.set(id, b); return id; })()]])), [], 'Initial commit');
const ghFiles = () => gh.trees.get(gh.commits.get(gh.head).tree);
const ghText = p => ghFiles().has(p) ? gh.blobs.get(ghFiles().get(p)).toString('utf8') : null;
const fake = http.createServer((req, res) => {
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET,POST,PATCH,PUT,DELETE,OPTIONS' };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
  let body = ''; req.on('data', d => body += d); req.on('end', () => {
    const u = new URL(req.url, 'http://x'), p = u.pathname, b = body ? JSON.parse(body) : {};
    const send = (code, obj) => { res.writeHead(code, Object.assign({ 'content-type': 'application/json' }, cors)); res.end(JSON.stringify(obj)); };
    let m;
    if (p === '/user') return send(200, { login: 'me' });
    if (p === '/user/repos') return send(200, [{ full_name: 'me/designs', private: true }]);
    if (p === '/repos/me/designs/git/ref/heads/main') return send(200, { object: { sha: gh.head } });
    if ((m = /^\/repos\/me\/designs\/git\/commits\/(\w+)$/.exec(p))) return send(200, { tree: { sha: gh.commits.get(m[1]).tree } });
    if ((m = /^\/repos\/me\/designs\/git\/trees\/(\w+)$/.exec(p))) return send(200, { tree: [...gh.trees.get(m[1])].map(([path, sha]) => ({ path, type: 'blob', sha })) });
    if ((m = /^\/repos\/me\/designs\/git\/blobs\/(\w+)$/.exec(p))) return gh.blobs.has(m[1]) ? send(200, { content: gh.blobs.get(m[1]).toString('base64') }) : send(404, { message: 'Not Found' });
    if (p === '/repos/me/designs/git/blobs') { const buf = Buffer.from(b.content, 'base64'), id = sha1(Buffer.concat([Buffer.from('blob ' + buf.length + '\0'), buf])); gh.blobs.set(id, buf); return send(201, { sha: id }); }
    if (p === '/repos/me/designs/git/trees') { const t = new Map(gh.trees.get(b.base_tree)); for (const e of b.tree) { if (e.sha === null) t.delete(e.path); else t.set(e.path, e.sha); } return send(201, { sha: putTree(t) }); }
    if (p === '/repos/me/designs/git/commits') return send(201, { sha: putCommit(b.tree, b.parents, b.message) });
    if (p === '/repos/me/designs/git/refs/heads/main') { if (gh.commits.get(b.sha).parents[0] !== gh.head) return send(422, { message: 'Update is not a fast forward' }); gh.head = b.sha; return send(200, {}); }
    if (p === '/repos/me/designs/commits') {
      const folder = u.searchParams.get('path') + '/', out = [];
      for (let c = gh.head; c; c = gh.commits.get(c).parents[0]) {
        const me = gh.commits.get(c), mine = [...gh.trees.get(me.tree)].filter(([k]) => k.startsWith(folder)), par = me.parents[0] ? [...gh.trees.get(gh.commits.get(me.parents[0]).tree)].filter(([k]) => k.startsWith(folder)) : [];
        if (JSON.stringify(mine) !== JSON.stringify(par)) out.push({ sha: c, commit: { message: me.message, committer: { date: me.date, name: 'me' } } });
      }
      return send(200, out);
    }
    if ((m = /^\/repos\/me\/designs\/contents\/(.+)$/.exec(p))) {
      const t = gh.trees.get(gh.commits.get(u.searchParams.get('ref')).tree), folder = decodeURIComponent(m[1]) + '/';
      const list = [...t].filter(([k]) => k.startsWith(folder) && !k.slice(folder.length).includes('/')).map(([k, sha]) => ({ type: 'file', name: k.slice(folder.length), sha }));
      return list.length ? send(200, list) : send(404, { message: 'Not Found' });
    }
    send(404, { message: 'fake GitHub: no ' + req.method + ' ' + p });
  });
});
await new Promise(r => fake.listen(0, '127.0.0.1', r));
const FAKE = 'http://127.0.0.1:' + fake.address().port;

// ---------------- two CircuitPilot servers, one browser ----------------
const WEB = process.argv.includes('--web');
async function server(name, port) {
  const dir = path.join(tmp, name); fs.mkdirSync(dir);
  const k = spawn('python', WEB ? ['-m', 'http.server', String(port), '--bind', '127.0.0.1'] : ['server.py', String(port)], { cwd: root, env: Object.assign({}, process.env, { CP_DATA_DIR: dir, CP_PASSWORD: '' }), stdio: 'ignore' }); kids.push(k);
  for (let i = 0; i < 80; i++) { try { const r = await fetch('http://127.0.0.1:' + port + (WEB ? '/index.html' : '/api/projects')); if (r.ok) return 'http://127.0.0.1:' + port; } catch (e) { } await sleep(250); }
  throw new Error('server ' + name + ' did not start');
}
const exe = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p => fs.existsSync(p));
if (!exe) { console.log('No Edge or Chrome found: test skipped'); process.exit(0); }
const dbg = 9300 + Math.floor(Math.random() * 500);
kids.push(spawn(exe, ['--headless=new', '--remote-debugging-port=' + dbg, '--user-data-dir=' + path.join(tmp, 'browser'), '--no-first-run', '--disable-gpu', '--window-size=1400,900', 'about:blank'], { stdio: 'ignore' }));
for (let i = 0; i < 60; i++) { try { if ((await fetch('http://127.0.0.1:' + dbg + '/json/version')).ok) break; } catch (e) { } await sleep(250); }

class Page {
  static async open(url) {
    const t = await (await fetch('http://127.0.0.1:' + dbg + '/json/new?about:blank', { method: 'PUT' })).json(), pg = new Page();
    pg.ws = new WebSocket(t.webSocketDebuggerUrl); pg.id = 0; pg.wait = new Map(); pg.errors = [];
    await new Promise(r => pg.ws.addEventListener('open', r));
    pg.ws.addEventListener('message', e => {
      const m = JSON.parse(e.data);
      if (m.id && pg.wait.has(m.id)) { pg.wait.get(m.id)(m); pg.wait.delete(m.id); }
      if (m.method === 'Runtime.exceptionThrown') pg.errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') pg.errors.push(m.params.args.map(a => a.value || a.description).join(' '));
    });
    await pg.send('Runtime.enable'); await pg.send('Page.enable');
    await pg.send('Page.addScriptToEvaluateOnNewDocument', { source: `
      try { localStorage.setItem('cp-github-token', 't'); localStorage.setItem('cp.github.repo', 'me/designs'); localStorage.setItem('cp.github.login', 'me'); if (localStorage.getItem('cp.github.auto') === null) localStorage.setItem('cp.github.auto', ''); localStorage.setItem('cp.welcome.seen', '9999'); } catch (e) { }
      const realFetch = window.fetch.bind(window);
      window.fetch = (u, o) => realFetch(typeof u === 'string' && u.startsWith('https://api.github.com') ? '${FAKE}' + u.slice(22) : u, o);
      window.confirm = () => true; window.alert = () => { };` });
    await pg.send('Page.navigate', { url });
    for (let i = 0; i < 120; i++) { await sleep(250); if (await pg.ev(`typeof Projects !== 'undefined' && Projects.online === true && typeof GitHubSync !== 'undefined'`).catch(() => false)) return pg; }
    throw new Error('page did not load: ' + url + '\n' + pg.errors.join('\n'));
  }
  send(method, params = {}) { const id = ++this.id; this.ws.send(JSON.stringify({ id, method, params })); return new Promise(r => this.wait.set(id, r)); }
  async ev(expression) {
    const r = await this.send('Runtime.evaluate', { expression: `(async () => { return ${expression}; })()`, awaitPromise: true, returnByValue: true });
    if (r.result.exceptionDetails) throw new Error('page: ' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text) + '\n  in: ' + expression.slice(0, 200));
    return r.result.result.value;
  }
  // helpers that run in the page
  add(n = 1) { return this.ev(`(() => { for (let i = 0; i < ${n}; i++) Model.addComponent({ type: 'resistor', value: '10k' }); })(), await Projects.saveNow(), Model.S.components.length`); }
  parts() { return this.ev(`Model.S.components.length`); }
  list() { return this.ev(`(await (await fetch('/api/projects')).json()).map(p => ({ id: p.id, name: p.name, parts: p.parts }))`); }
  async click(sel, wait = 400) { await this.ev(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (!b) throw new Error('no button ' + ${JSON.stringify(sel)}); b.click(); })()`); await sleep(wait); }
  html(sel = '#projList') { return this.ev(`document.querySelector(${JSON.stringify(sel)}).innerText`); }
  async until(expr, what, ms = 15000) { for (let t = 0; t < ms; t += 250) { if (await this.ev(expr).catch(() => false)) return true; await sleep(250); } throw new Error('timed out waiting for ' + what); }
}

try {
  const [urlA, urlB] = [await server('pcA', 5601 + Math.floor(Math.random() * 300)), await server('pcB', 5901 + Math.floor(Math.random() * 300))];
  const A = await Page.open(urlA), B = await Page.open(urlB);
  const designs = () => [...ghFiles().keys()].filter(p => /\.circuit\.json$/.test(p));

  console.log('1. a new design goes up once and arrives on the second PC');
  await A.ev(`Projects.create('E2E board')`); await A.add(2);
  const idA = await A.ev(`Model.S.id`);
  let r = await A.ev(`GitHubSync.sync()`);
  ok(r.up.includes('E2E board') && designs().length === 1, 'PC A uploaded one folder: ' + designs().join(', '));
  ok((ghText('CircuitPilot-projects.csv') || '').includes(idA), 'the project list on GitHub has its id');
  r = await B.ev(`GitHubSync.sync()`);
  ok(r.down.includes('E2E board') && (await B.list()).some(p => p.id === idA && p.parts === 2), 'PC B has it, same id, 2 parts');
  const head1 = gh.head; await A.ev(`GitHubSync.sync()`); await B.ev(`GitHubSync.sync()`);
  ok(gh.head === head1, 'two more syncs commit nothing');
  await B.ev(`Projects.show()`); await sleep(800);
  ok(/E2E board/.test(await B.html()) && /⌥ ✓/.test(await B.html()), 'the Projects list on B shows it as in sync');

  console.log('2. an edit travels; the old state stays in the history');
  await A.add(1); await A.ev(`GitHubSync.sync()`); await B.ev(`Projects.openId(${JSON.stringify(idA)})`); r = await B.ev(`GitHubSync.sync()`);
  ok(r.down.length === 1 && await B.parts() === 3, 'B (with the design open) now shows 3 parts');
  const vsB = await B.ev(`(await (await fetch('/api/projects/${idA}/versions')).json())`);
  ok(vsB.some(v => v.parts === 2), 'B kept its 2-part state as a version');

  console.log('3. both PCs change the design: nothing is overwritten, the user chooses');
  await A.add(1); await B.add(2); await A.ev(`GitHubSync.sync()`);
  const before = gh.head; r = await B.ev(`GitHubSync.sync()`);
  ok(r.conflicts.length === 1 && gh.head === before && await B.parts() === 5, 'conflict reported, B still has its 5 parts, GitHub untouched');
  await B.ev(`Projects.show()`); await sleep(900);
  ok(/two versions/.test(await B.html()) && /Keep mine/.test(await B.html()) && /Keep both/.test(await B.html()), 'the Projects list offers the three choices');
  await B.click('#projList button[data-pick="both"]', 300); await B.until(`!/two versions/.test(document.querySelector('#projList').innerText)`, 'the conflict to be resolved');
  const lb = await B.list();
  ok(lb.some(p => p.id === idA && p.parts === 4) && lb.some(p => /my version/.test(p.name) && p.parts === 5), 'keep both: the project has GitHub’s 4 parts, “(my version)” has B’s 5');
  ok(designs().length === 2, 'GitHub has two folders now: ' + designs().join(', '));
  await A.ev(`GitHubSync.sync()`); ok((await A.list()).length === (await B.list()).length, 'A has both designs too');

  console.log('4. history: named version, open as a copy, GitHub history');
  await B.ev(`Projects.openId(${JSON.stringify(idA)})`); await B.ev(`Projects.show()`); await sleep(700);
  await B.ev(`window.prompt = () => 'before the test'`);
  await B.click(`#projList .proj[data-id="${idA}"] button[data-a="hist"]`, 700);
  ok(/Design history/.test(await B.html()) && /copy on GitHub when both sides had changed/.test(await B.html()), 'the history lists the GitHub copy that the conflict kept');
  await B.click('#projList button[data-a="vname"]', 900);
  ok(/★ before the test/.test(await B.html()), 'a named version is listed');
  await B.click('#projList button[data-a="ghist"]', 300); await B.until(`/History on GitHub/.test(document.querySelector('#projList').innerText) && document.querySelectorAll('#projList button[data-a="ghrestore"]').length > 0`, 'the GitHub history');
  const commits = await B.ev(`document.querySelectorAll('#projList button[data-a="ghrestore"]').length`);
  ok(commits >= 3, 'GitHub history lists ' + commits + ' saves of this design');
  await B.ev(`document.querySelectorAll('#projList button[data-a="ghrestore"]')[${commits - 1}].click()`); await B.until(`Model.S.components.length === 2`, 'the first GitHub save to be restored');
  ok(await B.parts() === 2, 'restored the first save from GitHub (2 parts)');
  r = await B.ev(`GitHubSync.sync()`); ok(r.up.length === 1 && r.conflicts.length === 0, 'the restore is an edit like any other: it goes up');
  await A.ev(`GitHubSync.sync()`);

  console.log('5. a delete travels and does not come back');
  await A.ev(`Projects.show()`); await sleep(700);
  await A.click(`#projList .proj[data-id="${idA}"] button[data-a="del"]`, 900);
  r = await A.ev(`GitHubSync.sync()`);
  ok(r.removedThere.length === 1 && designs().length === 1 && /E2E board/.test(ghText('CircuitPilot-deleted.csv') || ''), 'removed from GitHub and listed in CircuitPilot-deleted.csv');
  r = await A.ev(`GitHubSync.sync()`); ok(r.down.length === 0 && !(await A.list()).some(p => p.id === idA), 'it does not come back on A');
  r = await B.ev(`GitHubSync.sync()`);
  ok(r.removedHere.length === 1 && !(await B.list()).some(p => p.id === idA), 'B moved it to Deleted projects');
  ok((await B.ev(`(await (await fetch('/api/projects/_deleted')).json()).map(p => p.id)`)).includes(idA), 'and it can be restored there');

  console.log('6. “Save design now” (all files) refuses to write over a newer save from another PC');
  await A.ev(`Projects.create('Full save')`); await A.add(2); const idF = await A.ev(`Model.S.id`);
  await A.click('#ghBtn', 800); await A.click('#ghGo', 300);
  await A.until(`/Saved \\d+ changed files|No changes since/.test(document.querySelector('#ghStatus').textContent)`, 'the full save', 60000);
  const folderF = designs().find(p => p.startsWith('full-save/'));
  ok(!!folderF && ghFiles().has('full-save/README.md') && ghFiles().has('full-save/.circuitpilot-files'), 'full save wrote the folder: ' + [...ghFiles().keys()].filter(p => p.startsWith('full-save/')).length + ' files');
  await B.ev(`GitHubSync.sync()`); await B.ev(`Projects.openId(${JSON.stringify(idF)})`); await B.add(3); await B.ev(`GitHubSync.sync()`);
  await A.add(1); const jsonBefore = ghText(folderF);
  await A.click('#ghGo', 300); await A.until(`/Not saved|changed on GitHub|another version/.test(document.querySelector('#ghStatus').textContent)`, 'the refusal', 60000);
  ok(ghText(folderF) === jsonBefore, 'A’s save was refused; B’s version on GitHub is intact — “' + (await A.html('#ghStatus')).slice(0, 90) + '”');
  ok(await A.parts() === 3, 'A still has its own 3 parts');
  await A.click('#ghClose', 200); await A.ev(`Projects.show()`); await sleep(900);
  ok(/two versions/.test(await A.html()), 'and A’s Projects list asks which version to keep');
  await A.click(`#projList .proj[data-id="${idF}"] button[data-pick="theirs"]`, 300); await A.until(`Model.S.components.length === 5`, 'GitHub’s version to load');
  ok(await A.parts() === 5, 'use GitHub’s: A now shows B’s 5 parts');
  ok((await A.ev(`(await (await fetch('/api/projects/${idF}/versions')).json())`)).some(v => v.parts === 3), 'A’s own 3-part state is in its history');

  console.log('7. two windows on one store: the second save is flagged, the first is kept');
  const u0 = (await A.ev(`(await (await fetch('/api/projects/${idF}/meta')).json()).updated`));
  await A.ev(`fetch('/api/projects/${idF}', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.assign(JSON.parse(Model.snapshot()), { notes: { text: 'from another window', values: {} } })) })`);
  await A.add(1);
  const vs = await A.ev(`(await (await fetch('/api/projects/${idF}/versions')).json())`);
  ok(vs.some(v => v.reason === 'changed elsewhere'), 'the state from the other window is kept as “changed elsewhere”');

  console.log('8. storage and backups');
  await A.ev(`Projects.show()`); await sleep(700); await A.click('#projList button[data-a="storage"]', 900);
  ok(/Storage and backups/.test(await A.html()) && /passed its check/.test(await A.html()), 'storage view shows the store and its health');
  if (WEB) ok(/this browser/.test(await A.html()) && /GitHub/.test(await A.html()), 'the web version says the projects are in this browser and points to GitHub');
  else {
    await A.click('#projList button[data-a="bnow"]', 1500); await A.click('#projList button[data-a="bopen"]', 1200);
    ok(/Full save/.test(await A.html()), 'the backup of today lists the projects');
    ok(fs.readdirSync(path.join(tmp, 'pcA', 'backups')).some(n => /^projects-\d{8}\.db$/.test(n)), 'the backup file exists on disk');
  }

  console.log('9. automatic sync');
  for (const pg of [A, B]) await pg.ev(`(localStorage.setItem('cp.github.auto', '1'), Object.defineProperty(document, 'hidden', { get: () => false }), 1)`);
  const headAuto = gh.head; await A.add(1); const want = await A.parts();
  await A.until(`document.querySelector('#ghBtn').textContent.includes('✓')`, 'A to send its edit by itself', 60000).then(() => ok(gh.head !== headAuto, 'A sent its edit to GitHub by itself after the save')).catch(e => ok(false, e.message));
  await B.ev(`window.dispatchEvent(new Event('focus'))`);
  await B.until(`(await (await fetch('/api/projects')).json()).some(p => p.name === 'Full save' && p.parts === ${want})`, 'B to pick up A’s edit by itself', 30000).then(() => ok(true, 'B loaded the newer design when its window got the focus')).catch(e => ok(false, e.message));

  for (const [n, pg] of [['A', A], ['B', B]]) { const errs = pg.errors.filter(e => !/favicon|ERR_|Failed to load resource|local AI|net::/i.test(e)); ok(!errs.length, 'no script errors on PC ' + n + (errs.length ? ':\n     ' + errs.slice(0, 6).join('\n     ') : '')); }
} catch (e) { failed++; console.log('  ERROR ' + (e.stack || e)); }
finally {
  for (const k of kids) { try { k.kill(); } catch (e) { } }
  fake.close(); await sleep(600);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { }
}
console.log(failed ? '\n' + failed + ' FAILED, ' + passed + ' passed' : '\nAll ' + passed + ' checks passed');
process.exit(failed ? 1 : 0);
