// Tests of js/chiplink.js: chip jobs from the phone, over a stand-in for GitHub.   node tools/test_chiplink.mjs [--qr file]
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
const L = createRequire(import.meta.url)('../js/chiplink.js');
if (process.argv[2] === '--qr') { fs.writeFileSync(process.argv[3], JSON.stringify([10, 40, 80, 122, 140, 170, 200].map(n => 'https://pcbgo.site/#chiplink='.padEnd(n, 'aB3-_x9.').slice(0, n)).map(t => ({ t, m: L.qr(t) })))); process.exit(0); }
let failed = 0, passed = 0; const ok = (c, what) => { if (c) passed++; else { failed++; console.log('  FAIL ' + what); } }, sleep = ms => new Promise(r => setTimeout(r, ms));

// GitHub's git data API, as far as it is used
const refs = new Map(), objs = new Map(), log = []; let down = false;
const put = o => { const h = createHash('sha1').update(JSON.stringify(o) + objs.size).digest('hex'); objs.set(h, o); return { sha: h }; };
const gh = async (method, path, body) => {
  log.push(method + ' ' + path); if (down) throw Object.assign(new Error('GitHub 502'), { status: 502 }); const p = path.replace('/repos/me/designs', ''); if (p === path) throw new Error('GitHub 404');
  if (method === 'POST' && p === '/git/blobs') return put({ text: body.content }); if (method === 'POST' && p === '/git/trees') return put({ text: body.tree[0].content ?? objs.get(body.tree[0].sha).text });
  if (method === 'POST' && p === '/git/commits') { if (body.parents.length) throw new Error('has a parent'); return put({ tree: body.tree }); }
  if (method === 'POST' && p === '/git/refs') { if (refs.has(body.ref)) throw new Error('exists'); refs.set(body.ref, body.sha); return {}; }
  if (method === 'DELETE') { refs.delete(p.replace('/git/', '')); return null; }
  const m = /^\/git\/matching-refs\/(.*)$/.exec(p); if (m) return [...refs].filter(([r]) => r.startsWith('refs/' + m[1])).map(([ref, sha]) => ({ ref, object: { sha } })); throw new Error('unknown ' + path);
};
const raw = async path => new TextEncoder().encode(objs.get(objs.get(path.split('ref=')[1]).tree).text);
const store = () => { const m = new Map(); return { getItem: k => m.has(k) ? m.get(k) : null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), m }; };
let clock = 0; const now = () => Date.now() + clock, calls = []; let steps = 0;
const local = async (op, body) => { calls.push([op, body]); if (op === 'status') return { ready: true }; if (op === 'job') { steps++; return { id: body.id, state: steps > 4 ? 'done' : 'running', steps: Array(steps) }; } if (op === 'sim') { if (body.bad) throw new Error('syntax error in top.v'); return { ok: true, big: 'x'.repeat(body.n || 1) + Math.random() }; } return { op }; };
const base = { gh, raw, now, sleep: ms => sleep(Math.min(ms, 60)), idle: 20, fast: 10, hold: 5000 }, pcS = store(), phS = store();
const pc = L.make({ ...base, repo: () => 'me/designs', store: pcS, local }), phone = L.make({ ...base, repo: () => '', store: phS });
let stop = false; const run = pc.serve(() => stop);
const throws = async f => { try { await f(); return ''; } catch (e) { return e.message; } };

const { code, device } = pc.pair('My phone'); ok(pc.devices().length === 1 && !pc.devices()[0].used, 'a new phone waits for its first message');
ok(await throws(() => phone.call('status')) === 'No PC is paired.', 'not paired'); ok(/not a pairing code/.test(await throws(() => phone.accept('hello'))), 'a wrong code'); ok(phone.accept('https://pcbgo.site/#chiplink=' + code) === 'me/designs', 'the scanned link is accepted');
ok((await phone.call('status')).ready, 'the PC answers'); ok(pc.devices()[0].used > 0, 'the phone is paired now');
const r = await phone.call('sim', { files: { 'a.v': 'module é' }, n: 3 }); ok(r.ok && calls.at(-1)[1].files['a.v'] === 'module é', 'a simulation runs on the PC');
ok((await throws(() => phone.call('sim', { bad: 1 }))) === 'syntax error in top.v', 'an error of the tools comes back');
steps = 0; const [j1, j2] = await Promise.all([phone.call('job', { id: 'x' }), phone.call('job', { id: 'x' })]); ok(j1.state === 'done' && j1 === j2, 'the answer about a running build waits for news, and is asked once');
await sleep(100); ok(![...refs.keys()].length, 'nothing stays in the repository: ' + [...refs.keys()]);
const text = [...objs.values()].map(o => o.text || '').join(' '); ok(!/module|syntax/.test(text) && !/module|syntax/.test(text.split(' ').map(t => Buffer.from(t, 'base64').toString('latin1')).join(' ')), 'GitHub sees only encrypted text');
ok(!JSON.stringify([...objs.values()]).includes(device.key) && !log.some(l => l.includes(device.key)), 'the key never goes to GitHub');

// what is refused, on the PC too (a changed phone page could leave its own check out)
const n0 = calls.length, forge = async (key, dev, op, body, at = now()) => { const n = at + '-' + Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0'); const z = await L.seal(key, `req|${dev}|${n}`, { op, body }); const t = await gh('POST', '/repos/me/designs/git/trees', { tree: [{ content: Buffer.from(z).toString('base64') }] }), c = await gh('POST', '/repos/me/designs/git/commits', { tree: t.sha, parents: [] }); await gh('POST', '/repos/me/designs/git/refs', { ref: `refs/heads/cp-jobs/${dev}-req-${n}`, sha: c.sha }); return { n, sha: c.sha }; };
const result = async n => { for (let i = 0; i < 100; i++) { await sleep(20); const s = refs.get(`refs/heads/cp-jobs/${device.id}-res-${n}`); if (s) return L.unseal(device.key, `res|${device.id}|${n}`, Uint8Array.from(Buffer.from(objs.get(objs.get(s).tree).text, 'base64'))); } return null; };
for (const [op, body] of [['setup', {}], ['remove', { id: 'x' }], ['file', { path_only: true }], ['build', { folder: 'C:/x' }], ['build', { own: { root: '/' } }], ['build', { extra: { EXTRA_LEFS: ['/user/x'] } }], ['build', { extra: { MACROS: { a: '/blocks/../../x' } } }], ['analog_setup', {}], ['enable_wsl', {}], ['process_template', {}]]) { const f = await forge(device.key, device.id, op, body), a = await result(f.n); ok(a && a.ok === false && /on the PC/.test(a.error), 'refused: ' + op + ' ' + JSON.stringify(body)); }
ok(calls.length === n0, 'none of them reached the tools'); ok(L.refuse('build', { extra: { MACROS: { a: { gds: ['/blocks/a/a.gds'] } } } }) === '', 'own analog blocks are allowed');
await forge(L.make({ ...base, repo: () => 'me/x', store: store() }).pair('x').device.key, device.id, 'sim', {}); await sleep(200); ok(calls.length === n0, 'a message with another key is thrown away');
await forge(device.key, device.id, 'sim', {}, now() - 20 * 60e3); await sleep(200); ok(calls.length === n0, 'an old message is thrown away');
const f = await forge(device.key, device.id, 'sim', { n: 1 }); await result(f.n); const n1 = calls.length; ok(n1 === n0 + 1, 'a good one runs'); await sleep(150); await gh('POST', '/repos/me/designs/git/refs', { ref: `refs/heads/cp-jobs/${device.id}-req-${f.n}`, sha: f.sha }); await sleep(200); ok(calls.length === n1, 'the same message a second time does nothing');
const big = await phone.call('sim', { n: 10, files: { a: Array.from({ length: 60000 }, () => Math.random().toString(36)).join('') } }); ok(big.ok, 'a large request');
down = true; await sleep(80); down = false; ok((await phone.call('runs')).op === 'runs', 'goes on after GitHub was away');
pc.remove(device.id); const n2 = calls.length; const p = phone.call('blocks').catch(e => e); await sleep(300); ok(calls.length === n2, 'a removed phone gets nothing'); clock += 26 * 60e3; ok(/does not answer/.test((await p).message), 'and says that the PC does not answer');
const p2 = pc.pair('late'); clock += 16 * 60e3; ok(!pc.devices().length && p2, 'an unused code ends after 15 minutes'); phone.forget(); ok(!phone.paired(), 'the phone can forget the PC');
stop = true; await run; console.log(`${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0);
