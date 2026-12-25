'use strict';
// ChipLink: the chip tools of your own PC, used from your phone.
// Phone and PC never talk to each other directly. Every request and every answer is one encrypted message in the user's
// own (private) GitHub repository, on a short-lived branch cp-jobs/... that is removed after reading. The branches have no
// history and share nothing with the designs. The key is made on the PC, goes to the phone once as a QR code, and never
// to GitHub: whoever can read the repository sees only noise, and whoever can write to it cannot make the PC do anything.
//   host (PC): pair(), devices(), remove(id), serve()        client (phone): accept(code), paired(), call(op, body)
const ChipLink = (() => {
  const te = new TextEncoder(), td = new TextDecoder(), PRE = 'cp-jobs/', MAXAGE = 15 * 60e3, PAIR = 15 * 60e3;
  const b64 = u => { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
  const un64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0)), url64 = u => b64(u).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''), unUrl = s => un64(s.replace(/-/g, '+').replace(/_/g, '/'));
  const rnd = n => crypto.getRandomValues(new Uint8Array(n)), hex = u => Array.from(u, b => b.toString(16).padStart(2, '0')).join('');
  const pipe = async (u, s) => new Uint8Array(await new Response(new Blob([u]).stream().pipeThrough(s)).arrayBuffer());
  const key = k => crypto.subtle.importKey('raw', unUrl(k), 'AES-GCM', false, ['encrypt', 'decrypt']);
  // a message: 12 bytes of IV, then AES-256-GCM over the packed JSON. The name (direction, phone, number) is sealed in, so an
  // answer cannot be passed off as a request or as the answer to another one.
  async function seal(k, name, obj) { const iv = rnd(12), c = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(name) }, await key(k), await pipe(te.encode(JSON.stringify(obj)), new CompressionStream('gzip')))), o = new Uint8Array(12 + c.length); o.set(iv); o.set(c, 12); return o; }
  async function unseal(k, name, u) { const p = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.subarray(0, 12), additionalData: te.encode(name) }, await key(k), u.subarray(12))); return JSON.parse(td.decode(await pipe(p, new DecompressionStream('gzip')))); }

  // what a phone may ask for. Not: installing, removing, processes from a folder, files by path.
  const OPS = new Set(['status', 'sim', 'build', 'job', 'file', 'cancel', 'runs', 'analog', 'analog_check', 'analog_spread', 'analog_tune', 'blocks', 'layout', 'floor', 'virtuoso', 'layout_file', 'export_all', 'equiv', 'irdrop', 'power', 'cdc', 'analog_timing', 'ip_list', 'ip_save', 'ip_use', 'ip_note', 'ip_export', 'rtl', 'processes', 'process_files', 'sources']);
  function refuse(op, b) {
    if (!OPS.has(op)) return 'This can only be done on the PC itself.';
    if (b.path_only) return 'This can only be done on the PC itself.';
    if (op === 'build' && (b.folder || b.own)) return 'A build with your own files folder or your own process has to be started on the PC.';
    const x = b.extra || {}, t = JSON.stringify(x);
    if (op === 'build' && (typeof x !== 'object' || Object.keys(x).some(k => k !== 'MACROS') || /\.\.|\/user|\\/.test(t))) return 'A build with extra LibreLane settings has to be started on the PC.';
    return '';
  }

  // the mailbox: gh(method, path, body) calls the GitHub API, raw(path) reads bytes
  function box(gh, raw, repo) {
    const R = '/repos/' + repo;
    return {
      list: async prefix => (await gh('GET', `${R}/git/matching-refs/heads/${PRE}${prefix}`)).map(r => ({ name: r.ref.slice(11 + PRE.length), sha: r.object.sha })),
      read: sha => raw(`${R}/contents/m?ref=${sha}`).then(u => un64(td.decode(u))),
      async put(name, bytes) {
        const text = b64(bytes); let e = { path: 'm', mode: '100644', type: 'blob', content: text };
        if (text.length > 9e5) { const b = await gh('POST', `${R}/git/blobs`, { content: text, encoding: 'utf-8' }); e = { path: 'm', mode: '100644', type: 'blob', sha: b.sha }; }
        const t = await gh('POST', `${R}/git/trees`, { tree: [e] }), c = await gh('POST', `${R}/git/commits`, { message: 'CircuitPilot message', tree: t.sha, parents: [] });
        await gh('POST', `${R}/git/refs`, { ref: 'refs/heads/' + PRE + name, sha: c.sha });
      },
      del: name => gh('DELETE', `${R}/git/refs/heads/${PRE}${name}`).catch(() => { }),
    };
  }

  function make({ gh, raw, repo, store, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)), local, idle = 12000, fast = 3000, hold = 90000 }) {
    const get = (k, d) => { try { return JSON.parse(store.getItem(k)) || d; } catch (e) { return d; } }, set = (k, v) => v == null ? store.removeItem(k) : store.setItem(k, JSON.stringify(v));
    const DEV = 'cp.chiplink.devices', MINE = 'cp.chiplink.pc', M = () => box(gh, raw, repo());
    // ---------- the PC ----------
    const devices = () => get(DEV, []).filter(d => d.used || now() - d.added < PAIR), keep = l => set(DEV, l.length ? l : null);
    const edit = (id, f) => { const l = devices(), d = l.find(x => x.id === id); if (d) { f(d); keep(l); } return d; };
    function pair(name) {
      if (!repo()) throw new Error('Choose your GitHub repository first (⌥ GitHub).');
      const d = { id: hex(rnd(5)), key: url64(rnd(32)), name: String(name || 'Phone').slice(0, 40), added: now(), used: 0, last: 0 };
      keep(devices().filter(x => x.used).concat(d)); return { device: d, code: `${d.id}.${d.key}.${repo()}` };
    }
    const remove = id => keep(devices().filter(d => d.id !== id));
    let serving = false, onUse = () => { };
    async function answer(op, body) {
      const no = refuse(op, body); if (no) throw new Error(no);
      let r = await local(op, body); const follow = (op === 'job' && body.id) || ((op === 'analog_spread' || op === 'analog_tune') && body.action === 'state'), sig = x => JSON.stringify([x.state, (x.steps || []).length, x.round]), t0 = now(), s0 = sig(r);
      // a running build: the answer waits until something changed, so the phone need not ask every second
      while (follow && r.state === 'running' && now() - t0 < hold && !(sig(r) !== s0 && now() - t0 > hold / 2)) { await sleep(1500); r = await local(op, body); }
      return r;
    }
    async function handle(m, q) {
      const g = /^([0-9a-f]{10})-req-(\d{13}-[0-9a-f]{6})$/.exec(q.name), d = g && devices().find(x => x.id === g[1]); if (!d) return;
      let msg; try { msg = await unseal(d.key, 'req|' + d.id + '|' + g[2], await m.read(q.sha)); } catch (e) { await m.del(q.name); return; }   // not made with this phone's key, or damaged
      await m.del(q.name);
      const at = +g[2].slice(0, 13), seen = d.seen || []; if (Math.abs(now() - at) > MAXAGE || seen.includes(g[2])) return;      // too old, or sent a second time
      edit(d.id, x => { x.used = x.used || now(); x.last = now(); x.seen = seen.filter(s => now() - +s.slice(0, 13) < 2 * MAXAGE).concat(g[2]); }); onUse();
      let out; try { out = { ok: true, r: await answer(String(msg.op), msg.body && typeof msg.body === 'object' ? msg.body : {}) }; } catch (e) { out = { ok: false, error: String(e.message || e).slice(0, 600) }; }
      if (!devices().some(x => x.id === d.id)) return;                // removed in the meantime
      const name = `${d.id}-res-${g[2]}`, z = await seal(d.key, 'res|' + d.id + '|' + g[2], out); await m.put(name, z.length > 25e6 ? await seal(d.key, 'res|' + d.id + '|' + g[2], { ok: false, error: 'The result is too large to send to the phone. Open it on the PC.' }) : z);
      sleep(MAXAGE).then(() => m.del(name));                           // in case the phone never fetched it
    }
    // looks for messages until stop() is true; every request runs on its own
    async function serve(stop) {
      if (serving) return; serving = true; const busy = new Set(); let first = true, wait = idle;
      try {
        while (!stop()) {
          if (devices().length && repo()) {
            try {
              const m = M(), l = await m.list(''), ids = new Set(devices().map(d => d.id));
              if (first) { first = false; for (const q of l) if (/-res-/.test(q.name) && ids.has(q.name.slice(0, 10)) && now() - +q.name.slice(15, 28) > MAXAGE) await m.del(q.name); }
              const todo = l.filter(q => /-req-/.test(q.name) && ids.has(q.name.slice(0, 10)) && !busy.has(q.name));
              for (const q of todo) { busy.add(q.name); handle(m, q).catch(() => { }).finally(() => sleep(60000).then(() => busy.delete(q.name))); }
              wait = todo.length || devices().some(d => now() - d.last < 180000) ? fast : idle;
            } catch (e) { wait = idle * 3; }                          // no network, or GitHub asks to slow down
          }
          await sleep(wait);
        }
      } finally { serving = false; }
    }
    // ---------- the phone ----------
    function accept(code) {
      const g = /(?:chiplink=)?([0-9a-f]{10})\.([\w-]{43})\.([\w.-]+\/[\w.-]+)\s*$/.exec(decodeURIComponent(String(code || ''))); if (!g) throw new Error('This is not a pairing code of CircuitPilot.');
      set(MINE, { id: g[1], key: g[2], repo: g[3], at: now() }); return g[3];
    }
    const paired = () => get(MINE, null), forget = () => set(MINE, null), open = new Map(); let okStatus = null;
    async function call(op, body = {}) {
      const pc = paired(); if (!pc) throw new Error('No PC is paired.'); const no = refuse(op, body); if (no) throw new Error(no);
      if (op === 'status' && okStatus && now() - okStatus.at < 240000) return okStatus.r;
      const same = op + JSON.stringify(body); if (/^(job|status|runs)$/.test(op) || body.action === 'state') { if (open.has(same)) return open.get(same); }
      const p = ask(pc, op, body).finally(() => open.delete(same)); open.set(same, p); const r = await p; if (op === 'status') okStatus = r.ready ? { at: now(), r } : null; return r;
    }
    async function ask(pc, op, body) {
      const m = box(gh, raw, pc.repo), n = now() + '-' + hex(rnd(3)), t0 = now(), limit = op === 'status' ? 60000 : 25 * 60000, name = `${pc.id}-res-${n}`, req = `${pc.id}-req-${n}`;
      await m.put(req, await seal(pc.key, 'req|' + pc.id + '|' + n, { op, body }));
      let bad = 0;
      while (now() - t0 < limit) {
        await sleep(fast); let l; try { l = await m.list(name); bad = 0; } catch (e) { if (++bad > 5) throw e; continue; }
        const q = l.find(x => x.name === name); if (!q) continue;
        const a = await unseal(pc.key, 'res|' + pc.id + '|' + n, await m.read(q.sha)); m.del(name);
        if (!a.ok) throw new Error(a.error); return a.r;
      }
      m.del(req); throw Object.assign(new Error('Your PC does not answer. Keep CircuitPilot open on it, with "Use from my phone" switched on.'), { offline: true });
    }
    return { pair, devices, remove, serve, accept, paired, forget, call, onUse: f => { onUse = f; } };
  }

  // ---------- QR code (byte mode, error correction M, versions 1 to 10) ----------
  const EC = [, [10, 1, 16], [16, 1, 28], [26, 1, 44], [18, 2, 32], [24, 2, 43], [16, 4, 27], [18, 4, 31], [22, 2, 38, 2], [22, 3, 36, 2], [26, 4, 43, 1]], AL = [, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
  function qr(text) {
    const d = te.encode(text), cap = v => { const [, a, n, b = 0] = EC[v]; return a * n + b * (n + 1); }, len = v => v < 10 ? 1 : 2; let v = 1; while (v <= 10 && d.length + 1 + len(v) > cap(v) - 0.5) v++; if (v > 10) throw new Error('too long for a QR code');
    const bits = []; const put = (x, n) => { for (let i = n - 1; i >= 0; i--) bits.push(x >> i & 1); }; put(4, 4); put(d.length, 8 * len(v)); d.forEach(x => put(x, 8)); put(0, Math.min(4, cap(v) * 8 - bits.length)); while (bits.length % 8) bits.push(0);
    const cw = []; for (let i = 0; i < bits.length; i += 8) cw.push(parseInt(bits.slice(i, i + 8).join(''), 2)); for (let i = 0; cw.length < cap(v); i++) cw.push(i % 2 ? 17 : 236);
    const ex = [], lg = []; for (let i = 0, x = 1; i < 255; i++) { ex[i] = x; lg[x] = i; x = x * 2 ^ (x > 127 ? 285 : 0); } const mul = (a, b) => a && b ? ex[(lg[a] + lg[b]) % 255] : 0;
    const [ne, a, n, b = 0] = EC[v]; let gen = [1]; for (let i = 0; i < ne; i++) { const g = [...gen, 0]; gen.forEach((c, j) => { g[j + 1] ^= mul(c, ex[i]); }); gen = g; }
    const D = [], E = []; let o = 0; for (let i = 0; i < a + b; i++) { const k = n + (i >= a ? 1 : 0), dat = cw.slice(o, o + k), r = dat.concat(Array(ne).fill(0)); o += k; for (let j = 0; j < k; j++) { const c = r[j]; if (c) gen.forEach((g, q) => { r[j + q] ^= mul(g, c); }); } D.push(dat); E.push(r.slice(k)); }
    const all = []; for (let i = 0; i <= n; i++) D.forEach(x => { if (i < x.length) all.push(x[i]); }); for (let i = 0; i < ne; i++) E.forEach(x => all.push(x[i]));
    const N = 17 + 4 * v, m = Array.from({ length: N }, () => Array(N).fill(null)), st = (r, c, x) => { if (r >= 0 && c >= 0 && r < N && c < N) m[r][c] = x; };
    for (const [r, c] of [[0, 0], [0, N - 7], [N - 7, 0]]) for (let i = -1; i < 8; i++) for (let j = -1; j < 8; j++) { const e = Math.max(Math.abs(i - 3), Math.abs(j - 3)); st(r + i, c + j, e !== 2 && e < 4 ? 1 : 0); }
    for (const r of AL[v]) for (const c of AL[v]) if (m[r][c] === null) for (let i = -2; i < 3; i++) for (let j = -2; j < 3; j++) m[r + i][c + j] = Math.max(Math.abs(i), Math.abs(j)) !== 1 ? 1 : 0;
    for (let i = 8; i < N - 8; i++) { m[6][i] = m[i][6] = 1 - i % 2; }
    const bch = (x, g, k) => { let r = x << k; const hi = y => 32 - Math.clz32(y); while (hi(r) >= hi(g)) r ^= g << hi(r) - hi(g); return x << k | r; };
    const fmt = mask => { const f = bch(mask, 0x537, 10) ^ 0x5412; for (let i = 0; i < 15; i++) { const x = f >> i & 1; if (i < 6) m[i][8] = x; else if (i < 8) m[i + 1][8] = x; else m[N - 15 + i][8] = x; if (i < 8) m[8][N - 1 - i] = x; else if (i < 9) m[8][7] = x; else m[8][14 - i] = x; } m[N - 8][8] = 1; };
    fmt(0); if (v > 6) { const w = bch(v, 0x1f25, 12); for (let i = 0; i < 18; i++) m[Math.floor(i / 3)][N - 11 + i % 3] = m[N - 11 + i % 3][Math.floor(i / 3)] = w >> i & 1; }
    const F = m.map(r => r.map(x => x !== null)), S = []; all.forEach(x => { for (let i = 7; i >= 0; i--) S.push(x >> i & 1); });
    for (let c = N - 1, up = true, k = 0; c > 0; c -= 2, up = !up) { if (c === 6) c--; for (let i = 0; i < N; i++) for (let j = 0; j < 2; j++) { const r = up ? N - 1 - i : i; if (!F[r][c - j]) m[r][c - j] = (S[k++] || 0); } }
    const MK = [(r, c) => (r + c) % 2, r => r % 2, (r, c) => c % 3, (r, c) => (r + c) % 3, (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2, (r, c) => r * c % 2 + r * c % 3, (r, c) => (r * c % 2 + r * c % 3) % 2, (r, c) => ((r + c) % 2 + r * c % 3) % 2];
    const flip = k => { for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) if (!F[r][c] && !MK[k](r, c)) m[r][c] ^= 1; };
    const score = () => { let s = 0, dark = 0; const lines = m.concat(m.map((_, i) => m.map(r => r[i]))); for (const l of lines) { let run = 1; for (let i = 1; i <= N; i++) { if (i < N && l[i] === l[i - 1]) run++; else { if (run > 4) s += run - 2; run = 1; } } s += 40 * ((l.join('').match(/(?=10111010000|00001011101)/g) || []).length); } for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) { dark += m[r][c]; if (r && c && m[r][c] === m[r - 1][c] && m[r][c] === m[r][c - 1] && m[r][c] === m[r - 1][c - 1]) s += 3; } return s + 10 * Math.floor(Math.abs(dark / N / N - 0.5) * 20); };
    let best = 0, bs = 1e9; for (let k = 0; k < 8; k++) { flip(k); fmt(k); const s = score(); if (s < bs) { bs = s; best = k; } flip(k); } flip(best); fmt(best); return m;
  }
  const qrSvg = (text, px = 220) => { const m = qr(text), n = m.length + 8; return `<svg viewBox="0 0 ${n} ${n}" width="${px}" height="${px}" shape-rendering="crispEdges" role="img" aria-label="Pairing code"><rect width="${n}" height="${n}" fill="#fff"/><path fill="#000" d="${m.map((r, y) => r.map((x, c) => x ? `M${c + 4} ${y + 4}h1v1h-1z` : '').join('')).join('')}"/></svg>`; };

  // ---------- in the page ----------
  let inst = null; const ON = 'cp.chiplink.on';
  const token = () => typeof GitHub !== 'undefined' && GitHub.getToken();
  function here() {
    if (inst || typeof window === 'undefined') return inst;
    const H = () => ({ Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', Authorization: 'Bearer ' + token() }), API = 'https://api.github.com';
    const need = () => { if (!token()) throw new Error('Sign in to GitHub first (⌥ GitHub), with the account that holds your designs.'); };
    const fail = async r => { const j = await r.json().catch(() => ({})); throw Object.assign(new Error(`GitHub ${r.status}: ${r.status === 401 ? 'sign in again' : r.status === 404 ? 'the repository was not found with this account' : j.message || r.statusText}`), { status: r.status }); };
    inst = make({
      gh: async (method, path, body) => { need(); const r = await fetch(API + path, { method, cache: 'no-cache', headers: H(), body: body ? JSON.stringify(body) : undefined }); if (!r.ok) await fail(r); return r.status === 204 ? null : r.json(); },
      raw: async path => { need(); const r = await fetch(API + path, { headers: Object.assign(H(), { Accept: 'application/vnd.github.raw+json' }) }); if (!r.ok) await fail(r); return new Uint8Array(await r.arrayBuffer()); },
      repo: () => GitHub.getRepo(), store: localStorage,
      local: async (op, body) => { const r = await fetch('/api/chip-tools/' + op, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CircuitPilot-App': '1' }, body: JSON.stringify(body) }), j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'The chip tools do not answer.'); return j; },
    });
    return inst;
  }
  const on = () => localStorage.getItem(ON) === '1', turn = v => { if (v) localStorage.setItem(ON, '1'); else localStorage.removeItem(ON); if (v) startHost(); };
  const isHost = () => /^(127\.0\.0\.1|localhost|\[::1\])$/.test(location.hostname);
  let hosting = false;
  function startHost() { if (hosting || !isHost() || !on() || !navigator.locks) return; hosting = true; navigator.locks.request('cp-chiplink', () => here().serve(() => !on())).catch(() => { }).finally(() => { hosting = false; }); }      // one window answers, not every open tab
  // the card on the PC
  function hostCard(box, P) {
    if (!isHost()) { box.innerHTML = ''; return; } const L = here(), esc = P.esc, dev = L.devices(), ago = t => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 90 ? m + ' min ago' : new Date(t).toLocaleString(); };
    box.innerHTML = `<div class="card"><h3>Use from my phone</h3><div class="note">Simulate and build on this PC from the PCBgo app or pcbgo.site on your phone. The messages go through your own GitHub repository, encrypted with a key that only this PC and the phone have. This PC must be on, with CircuitPilot open.</div>
      <label class="small" style="display:block;margin:6px 0"><input type="checkbox" id="clOn"${on() ? ' checked' : ''}> Answer my paired phones</label>
      ${dev.filter(d => d.used).map(d => `<div class="small" style="display:flex;gap:8px;align-items:center;margin:4px 0"><b>${esc(d.name)}</b><span class="muted" style="flex:1">last used ${ago(d.last)}</span><button data-cldel="${d.id}">Remove</button></div>`).join('')}
      <button id="clPair">Pair a phone</button><div id="clQr"></div></div>`;
    box.querySelector('#clOn').onchange = e => turn(e.target.checked);
    box.querySelectorAll('[data-cldel]').forEach(b => { b.onclick = () => { L.remove(b.dataset.cldel); hostCard(box, P); }; });
    box.querySelector('#clPair').onclick = () => {
      if (!token()) { P.toast('Sign in to GitHub first (⌥ GitHub) and choose a private repository.', 7000); return; }
      let p; try { p = L.pair('Phone ' + (dev.filter(d => d.used).length + 1)); } catch (e) { P.toast(e.message, 6000); return; }
      turn(true); box.querySelector('#clOn').checked = true; box.querySelector('#clQr').innerHTML = `<div style="margin-top:8px">${qrSvg('https://pcbgo.site/#chiplink=' + p.code)}</div><div class="note">Scan this with the camera of the phone. It must be used within 15 minutes. Treat it like a password. The phone must be signed in to the same GitHub account. Or copy the code into ChipPilot on the phone:</div><input readonly value="${esc(p.code)}" onclick="this.select()" style="width:100%;box-sizing:border-box;font:11px ui-monospace,Consolas,monospace">`;
      L.onUse(() => { if (box.isConnected) hostCard(box, P); });
    };
  }
  // the card on the phone (shown when no chip tools answer here)
  function phoneCard(box, P, refresh) {
    const L = here(), pc = L.paired(), esc = P.esc;
    box.innerHTML = `<div class="card"><h3>Use my own PC</h3>${pc ? `<div>Paired with your PC through ${esc(pc.repo)}.</div><div class="row" style="gap:8px;margin-top:6px"><button id="clTry" class="primary">Try again</button><button id="clForget">Forget this PC</button></div>` : `<div class="note">On the PC: ChipPilot → Use from my phone → Pair a phone. Scan the code with the camera, or paste it here.</div><div style="display:flex;gap:6px"><input id="clCode" placeholder="Pairing code" style="flex:1;min-width:0" autocomplete="off" spellcheck="false"><button id="clAdd" class="primary">Pair</button></div>`}${token() ? '' : '<div class="warnbox">Sign in to GitHub on this phone too (⌥ GitHub), with the same account.</div>'}</div>`;
    const q = s => box.querySelector(s); if (q('#clTry')) { q('#clTry').onclick = refresh; q('#clForget').onclick = () => { L.forget(); phoneCard(box, P, refresh); }; } else q('#clAdd').onclick = () => { try { L.accept(q('#clCode').value); refresh(); } catch (e) { P.toast(e.message, 6000); } };
  }
  // the scanned link: https://pcbgo.site/#chiplink=<code>
  function fromLink() {
    const m = /[#&]chiplink=([^&]+)/.exec(location.hash); if (!m || isHost()) return; history.replaceState(null, '', location.pathname + location.search);
    if (!confirm('Pair this phone with your PC? ChipPilot will then simulate and build on that PC.')) return;
    try { here().accept(m[1]); setTimeout(() => { if (typeof Pilots !== 'undefined') Pilots.open('chip'); }, 800); } catch (e) { alert(e.message); }
  }
  if (typeof window !== 'undefined' && typeof document !== 'undefined') window.addEventListener('load', () => { setTimeout(startHost, 3000); fromLink(); window.addEventListener('hashchange', fromLink); });
  return { make, seal, unseal, refuse, qr, qrSvg, here, hostCard, phoneCard, paired: () => !!(here() && here().paired()), call: (op, body) => here().call(op, body) };
})();
if (typeof module !== 'undefined') module.exports = ChipLink;
