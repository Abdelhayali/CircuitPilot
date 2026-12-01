'use strict';
// The AI for the Packaging Generator: uses the model the user connected in CircuitPilot (same browser: settings in
// localStorage "cp.settings", keys in sessionStorage "cp.keys"). Keys go only to the provider, as in the main app.
// Supports Anthropic, any OpenAI-compatible API (OpenAI, Gemini, OpenRouter, Ollama, LM Studio, llama.cpp, Local AI),
// and the CircuitPilot shared AI (GitHub sign-in). Answers are asked for as JSON.
const PackLLM = (() => {
  const ANTH = [
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' }, { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
    { id: 'claude-haiku-4-5-20251001', label: 'Claude Haiku 4.5' },
  ];
  const read = (store, k) => { try { return JSON.parse(store.getItem(k) || 'null'); } catch (e) { return null; } };
  function settings() {
    const s = Object.assign({ providers: [], model: '' }, read(localStorage, 'cp.settings') || {});
    const k = read(sessionStorage, 'cp.keys') || {}, kp = k.providers || {};
    s.anthropicKey = k.anthropicKey || s.anthropicKey || '';
    (s.providers || []).forEach(p => { p.key = kp[p.id] || p.key || ''; });
    return s;
  }
  const relay = () => ((window.CP_CONFIG && CP_CONFIG.relay) || '').replace(/\/+$/, '');
  const idToken = () => { try { return localStorage.getItem('cp-github-id-token') || ''; } catch (e) { return ''; } };
  function models() {
    const s = settings(), out = [];
    if (s.anthropicKey) ANTH.forEach(m => out.push({ id: m.id, label: m.label, provider: 'anthropic', key: s.anthropicKey }));
    if (idToken() && relay()) out.push({ id: 'shared::circuitpilot', model: 'circuitpilot', label: 'CircuitPilot shared AI', provider: 'openai', base: relay() + '/pool/v1', key: idToken(), pname: 'CircuitPilot shared' });
    for (const p of s.providers || []) String(p.models || '').split(',').map(x => x.trim()).filter(Boolean)
      .forEach(id => out.push({ id: p.id + '::' + id, model: id, label: id, provider: 'openai', base: p.base, key: p.key, pname: p.name }));
    return out;
  }
  const PICK = 'cp.pack.model';
  function current() {
    const ms = models(); let want = ''; try { want = localStorage.getItem(PICK) || ''; } catch (e) { }
    return ms.find(m => m.id === want) || ms.find(m => m.id === settings().model) || ms[0] || null;
  }
  const choose = id => { try { localStorage.setItem(PICK, id); } catch (e) { } };
  const ready = () => !!current();

  // local servers: through server.py's proxy when this page is served by CircuitPilot (desktop / start.bat)
  let proxy = null;
  async function hasProxy() { if (proxy !== null) return proxy; try { const r = await fetch('/llm-proxy/_ping'); proxy = r.ok && (await r.json()).ok === true; } catch (e) { proxy = false; } return proxy; }
  async function route(base, path, opts) {
    base = String(base || '').replace(/\/+$/, '');
    if (/\/api\/localai\/inference\/v1$/.test(base) && /^http:\/\/127\.0\.0\.1:5173/.test(base) && location.port !== '5173') {
      const h = new Headers(opts.headers); h.delete('authorization'); h.set('X-CircuitPilot-App', '1');
      return fetch(base + path, Object.assign({}, opts, { headers: h, credentials: 'omit' }));
    }
    let u; try { u = new URL(base); } catch (e) { throw new Error('Invalid model address: ' + base); }
    const local = ['localhost', '127.0.0.1', '0.0.0.0', '[::1]', location.hostname].includes(u.hostname) && u.protocol === 'http:';
    if (local && await hasProxy()) {
      const h = Object.assign({}, opts.headers, { 'X-CircuitPilot-App': '1' });
      return fetch(`${location.origin}/llm-proxy/${u.port || 80}${u.pathname.replace(/\/+$/, '')}${path}`, Object.assign({}, opts, { headers: h }));
    }
    if (/^\/?$/.test(u.pathname)) { const r = await fetch(base + path, opts).catch(() => null); if (r && r.status !== 404) return r; return fetch(base + '/v1' + path, opts); }
    return fetch(base + path, opts);
  }

  // pull the first JSON object out of a reply (thinking blocks and code fences are skipped)
  function parseJSON(t) {
    t = String(t || '').replace(/<think>[\s\S]*?(<\/think>|$)/g, '').replace(/```(?:json)?/g, '');
    const i = t.indexOf('{'); if (i < 0) throw new Error('The AI did not answer with JSON');
    let depth = 0, str = false, esc = false;
    for (let k = i; k < t.length; k++) {
      const c = t[k];
      if (str) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') str = false; continue; }
      if (c === '"') str = true; else if (c === '{') depth++; else if (c === '}' && --depth === 0) return JSON.parse(t.slice(i, k + 1));
    }
    throw new Error('The AI answer was cut off (incomplete JSON) — try again or pick a bigger model');
  }

  // images: [{url:dataURL}] — sent to vision models; a model that refuses images gets the text only
  async function ask(system, user, { images = [], maxTokens = 6000, signal } = {}) {
    const m = current();
    if (!m) throw new Error('No AI model is connected. Connect one in CircuitPilot (🔑 Connect AI), then come back — or fill in the forms by hand.');
    if (m.provider === 'anthropic') {
      const content = [...images.slice(0, 6).map(i => { const mm = /^data:([^;]+);base64,(.*)$/.exec(i.url) || []; return { type: 'image', source: { type: 'base64', media_type: mm[1], data: mm[2] } }; }).filter(x => x.source.data), { type: 'text', text: user }];
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST', signal, headers: { 'content-type': 'application/json', 'x-api-key': m.key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
        body: JSON.stringify({ model: m.id, max_tokens: maxTokens, system, messages: [{ role: 'user', content }] }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error('Anthropic: ' + (j.error && j.error.message || r.status));
      return parseJSON((j.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n'));
    }
    const headers = { 'content-type': 'application/json' }; if (m.key) headers.authorization = 'Bearer ' + m.key;
    const local = /^https?:\/\/(localhost|127\.|192\.168\.|10\.)/.test(m.base || '');
    const send = async (imgs, json) => {
      const content = imgs.length ? [{ type: 'text', text: user }, ...imgs.slice(0, 6).map(i => ({ type: 'image_url', image_url: { url: i.url } }))] : user;
      const body = Object.assign({ model: m.model, max_tokens: maxTokens, messages: [{ role: 'system', content: system }, { role: 'user', content }] },
        json ? { response_format: { type: 'json_object' } } : {}, local ? { chat_template_kwargs: { enable_thinking: false }, reasoning_effort: 'none' } : {});
      return route(m.base, '/chat/completions', { method: 'POST', signal, headers, body: JSON.stringify(body) });
    };
    let r = await send(images, true);
    if (!r.ok && r.status >= 400 && r.status < 500 && r.status !== 401 && r.status !== 429) r = await send(images, false);
    if (!r.ok && images.length && r.status >= 400 && r.status < 500 && r.status !== 401 && r.status !== 429) r = await send([], false);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error((m.pname || 'AI') + ': ' + ((Array.isArray(j) ? j[0] : j).error?.message || r.status + ' ' + r.statusText));
    const msg = (j.choices && j.choices[0] && j.choices[0].message) || {};
    return parseJSON(msg.content || msg.reasoning_content || '');
  }
  return { models, current, choose, ready, ask, parseJSON, signedIn: () => { try { return localStorage.getItem('cp.github.login') || ''; } catch (e) { return ''; } } };
})();
