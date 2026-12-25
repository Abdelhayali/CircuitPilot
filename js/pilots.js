'use strict';
// The Pilots: tools that work on the open design, each in its own full-screen workspace.
//   SimPilot (js/simpilot.js)     circuit simulation
//   PowerPilot (js/powerpilot.js) battery life and where the power goes
//   CostPilot (js/costpilot.js)   cost per unit at several quantities
//   AppPilot (js/apppilot.js)     a phone / web app for the device
//   BreadPilot (js/breadpilot.js) the circuit on a 3D breadboard, one step at a time (engine: js/breadcore.js)
//   ChipPilot (js/chippilot.js)   experimental: Verilog to a GDS layout (the build runs in the app, chiptools.py)
//   PanelPilot (js/panelpilot.js) many copies of the board on one production panel
//   FlexPilot (js/flexpilot.js)   flexible boards: bends, stiffeners, checks
//   SignalPilot (js/signalpilot.js) impedance, length match, return path, supply drop of the routed board
//   ThermalPilot (js/thermalpilot.js) temperature map of the board from the part powers
//   SensorPilot (js/sensorpilot.js) from a sensor to its amplifier, filter and ADC
//   IP manager (js/ippilot.js)    finished chip blocks with their versions, on this PC
// A tool is one file that calls Pilots.register({ id, name, icon, blurb, open(root, P) }). open() draws into root and
// may return a function that is called when the workspace closes. P is this module: the helpers below.
const Pilots = (() => {
  const tools = [];
  const $ = s => document.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let closeFn = null, current = null;

  function register(t) { if (!tools.some(x => x.id === t.id)) tools.push(t); }

  // ---------- numbers ----------
  // '4.7k' → 4700, '100n' → 1e-7, '2k2' → 2200, '0R' → 0, '10uF' → 1e-5, '1M' → 1e6 (m = milli: '10m' → 0.01)
  const MULT = { f: 1e-15, p: 1e-12, n: 1e-9, u: 1e-6, 'µ': 1e-6, 'μ': 1e-6, m: 1e-3, R: 1, r: 1, k: 1e3, K: 1e3, M: 1e6, G: 1e9 };
  function parseValue(v) {
    const s = String(v == null ? '' : v).trim().replace(/,/g, '.').replace(/\s+/g, '').replace(/(ohms?|Ω|F|H|V|A|Hz|W)$/i, '');
    let m = /^([\d.]+)([fpnuµμmRrkKMG])(\d+)$/.exec(s);                    // 2k2, 4R7
    if (m) return parseFloat(m[1] + '.' + m[3]) * MULT[m[2]];
    m = /^([-+]?[\d.]+(?:e[-+]?\d+)?)([fpnuµμmRrkKMG]?)$/i.exec(s);
    if (!m) return NaN;
    const mult = m[2] ? (MULT[m[2]] || (m[2] === 'g' ? 1e9 : NaN)) : 1;
    return parseFloat(m[1]) * mult;
  }
  // 0.0047 → '4.7 m', with a unit: eng(4700, 'Ω') → '4.7 kΩ'
  function eng(x, unit = '', digits = 3) {
    if (!isFinite(x)) return '–';
    if (x === 0) return '0 ' + unit;
    const a = Math.abs(x), steps = [[1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p'], [1e-15, 'f']];
    const [d, p] = steps.find(s => a >= s[0] * 0.9995) || steps[steps.length - 1];
    return (+(x / d).toPrecision(digits)) + ' ' + p + unit;
  }
  const money = (x, cur = '$') => !isFinite(x) ? '–' : cur + (Math.abs(x) >= 100 ? x.toFixed(0) : Math.abs(x) >= 1 ? x.toFixed(2) : x.toFixed(3));

  // ---------- the open design ----------
  const design = () => Model.S;
  // the pins of a part: [{ num, name }] (built-in symbols and library parts alike)
  function pins(c) {
    const S = Model.S;
    if (c.type === 'part') { const l = S.lib && S.lib[c.lcsc]; return ((l && l.pins) || []).map(p => ({ num: String(p.num), name: String(p.name == null ? p.num : p.name) })); }
    const t = typeof Lib !== 'undefined' && Lib.type && Lib.type(c.type);
    try { return t && t.pins ? t.pins(c).map(p => ({ num: String(p.num), name: String(p.name) })) : []; } catch (e) { return []; }
  }
  // { 'R1.1': 'NET' } for every connected pin
  function pinNets() { const idx = {}; for (const [n, keys] of Object.entries(Model.S.nets || {})) for (const k of keys) idx[k] = n; return idx; }
  // the part behind a component: name / description text to recognise it by
  function partText(c) {
    const l = c.type === 'part' ? (Model.S.lib || {})[c.lcsc] || {} : {};
    return [c.value, l.name, l.value, l.mfr, l.description, c.type === 'part' ? '' : c.type].filter(Boolean).join(' ');
  }
  const isGround = n => Model.isGround(n), isPower = n => Model.isPower(n);
  // the voltage a net name promises: '+3V3' → 3.3, '5V' → 5, 'VBAT' → null
  function railVolts(n) {
    const s = String(n || '').toUpperCase().replace(/^\+/, '');
    let m = /^(\d+)V(\d+)$/.exec(s); if (m) return parseFloat(m[1] + '.' + m[2]);
    m = /^(-?\d+(?:\.\d+)?)V$/.exec(s); if (m) return parseFloat(m[1]);
    m = /^V?(\d)V?(\d)$/.exec(s); if (m && /V/.test(s)) return parseFloat(m[1] + '.' + m[2]);
    return null;
  }
  // settings of a tool, kept in the design (so they are saved, synced and versioned with it)
  function settings(id) { const p = Model.S.pilots; return JSON.parse(JSON.stringify((p && p[id]) || {})); }
  function saveSettings(id, value) {
    if (Model.S.locked) return false;
    try { Model.mutate(() => { if (!Model.S.pilots) Model.S.pilots = {}; Model.S.pilots[id] = JSON.parse(JSON.stringify(value)); }); return true; } catch (e) { return false; }
  }

  // ---------- the chip tools of the CircuitPilot app on this PC (or, from a phone, on the paired PC) ----------
  async function chipApi(op, body) {
    const base = (typeof AI !== 'undefined' && AI.websiteLocalOrigin) || '', link = typeof ChipLink !== 'undefined' && ChipLink.paired && ChipLink.paired();
    let r;
    try { r = await fetch(base + '/api/chip-tools/' + op, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CircuitPilot-App': '1' }, body: JSON.stringify(body || {}) }); }
    catch (e) { if (link) return ChipLink.call(op, body || {}); const er = new Error(window.PCBgoAndroid ? 'This runs on a PC, not on a phone: pair the phone with your PC in ChipPilot first.' : 'This needs the CircuitPilot app on this PC: start it, then try again.'); er.offline = true; throw er; }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { if (r.status === 404 && link) return ChipLink.call(op, body || {}); throw new Error(j.error || (r.status === 404 ? 'The CircuitPilot app on this PC is too old for this: update it first.' : 'The app answered ' + r.status)); }
    return j;
  }

  // ---------- small UI pieces ----------
  const toast = (t, ms) => App.toast(t, ms);
  function download(name, data, type) {
    // the phone app saves through its own bridge (a WebView has no download)
    if (window.PCBgoAndroid && PCBgoAndroid.save && typeof data === 'string') { try { PCBgoAndroid.save(name, type || 'text/plain', btoa(unescape(encodeURIComponent(data)))); return; } catch (e) { } }
    App.download(name, data, type);
  }
  // a finished page (datasheet, guide) to read and print: a new tab, or the viewer of the phone app. make() returns the HTML.
  async function openPage(name, make) {
    const A = window.PCBgoAndroid; if (A) { const html = await make(); if (A.view) A.view(name, btoa(unescape(encodeURIComponent(html)))); else download(name, html, 'text/html'); return; }
    const w = window.open('', '_blank'); let html; try { if (w) w.document.write('<p style="font:14px system-ui;padding:20px">Making the page…</p>'); html = await make(); } catch (e) { if (w) w.close(); throw e; }
    if (w) { w.document.open(); w.document.write(html); w.document.close(); } else download(name, html, 'text/html');
  }
  // a line chart on a canvas. series: [{ name, color, x: [], y: [] }]; opts: { xlog, ylog, xlabel, ylabel, xfmt, yfmt, marks: [{ x, label }] }
  const COLORS = ['#5b8cff', '#3ecf8e', '#f0b429', '#ff5d5d', '#b07cff', '#2cc5d2', '#ff8f4a', '#9aa6b5'];
  function plot(cv, series, o = {}) {
    const dpr = window.devicePixelRatio || 1, W = cv.clientWidth || 600, H = cv.clientHeight || 260;
    cv.width = W * dpr; cv.height = H * dpr;
    const g = cv.getContext('2d'), css = getComputedStyle(document.body), ink = css.getPropertyValue('--text').trim() || '#ddd', dim = css.getPropertyValue('--muted').trim() || '#888', line = css.getPropertyValue('--line').trim() || '#333';
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H); g.font = '11px system-ui, sans-serif';
    const L = 56, R = 12, T = 10, B = 30, fx = v => o.xlog ? Math.log10(Math.max(v, 1e-30)) : v, fy = v => o.ylog ? Math.log10(Math.max(v, 1e-30)) : v;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const s of series) for (let i = 0; i < s.x.length; i++) { const x = fx(s.x[i]), y = fy(s.y[i]); if (!isFinite(x) || !isFinite(y)) continue; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    if (!isFinite(x0)) { g.fillStyle = dim; g.fillText(o.empty || 'Nothing to plot yet', L, H / 2); return; }
    if (o.ymin != null) y0 = Math.min(y0, fy(o.ymin)); if (o.ymax != null) y1 = Math.max(y1, fy(o.ymax));
    if (y1 - y0 < 1e-12) { const m = Math.abs(y0) || 1; y0 -= m * 0.1; y1 += m * 0.1; } else { const p = (y1 - y0) * 0.06; y0 -= p; y1 += p; }
    if (x1 - x0 < 1e-12) { x0 -= 0.5; x1 += 0.5; }
    const X = v => L + (fx(v) - x0) / (x1 - x0) * (W - L - R), Y = v => T + (1 - (fy(v) - y0) / (y1 - y0)) * (H - T - B);
    const nice = (lo, hi, n) => { const raw = (hi - lo) / n, p = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / p, st = (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p, out = []; for (let v = Math.ceil(lo / st) * st; v <= hi + st * 1e-9; v += st) out.push(Math.abs(v) < st * 1e-9 ? 0 : v); return out; };
    const yf = o.yfmt || (v => eng(v, '', 3).trim()), xf = o.xfmt || (v => eng(v, '', 3).trim());
    g.strokeStyle = line; g.fillStyle = dim; g.lineWidth = 1; g.textAlign = 'right'; g.textBaseline = 'middle';
    for (const t of nice(y0, y1, 5)) { const y = T + (1 - (t - y0) / (y1 - y0)) * (H - T - B); g.beginPath(); g.moveTo(L, y + 0.5); g.lineTo(W - R, y + 0.5); g.stroke(); g.fillText(yf(o.ylog ? Math.pow(10, t) : t), L - 6, y); }
    g.textAlign = 'center'; g.textBaseline = 'top';
    const xt = o.xlog ? Array.from({ length: Math.floor(x1) - Math.ceil(x0) + 1 }, (_, i) => Math.ceil(x0) + i) : nice(x0, x1, 6);
    for (const t of xt) { const x = L + (t - x0) / (x1 - x0) * (W - L - R); g.beginPath(); g.moveTo(x + 0.5, T); g.lineTo(x + 0.5, H - B); g.stroke(); g.fillText(xf(o.xlog ? Math.pow(10, t) : t), x, H - B + 5); }
    if (o.xlabel) g.fillText(o.xlabel, (L + W - R) / 2, H - 13);
    if (o.ylabel) { g.save(); g.translate(11, (T + H - B) / 2); g.rotate(-Math.PI / 2); g.textBaseline = 'middle'; g.fillText(o.ylabel, 0, 0); g.restore(); }
    g.save(); g.beginPath(); g.rect(L, T, W - L - R, H - T - B); g.clip(); g.lineWidth = 1.6; g.lineJoin = 'round';
    series.forEach((s, k) => {
      g.strokeStyle = s.color || COLORS[k % COLORS.length]; g.beginPath(); let pen = false;
      for (let i = 0; i < s.x.length; i++) { const x = X(s.x[i]), y = Y(s.y[i]); if (!isFinite(x) || !isFinite(y)) { pen = false; continue; } if (pen) g.lineTo(x, y); else { g.moveTo(x, y); pen = true; } }
      g.stroke();
    });
    for (const m of o.marks || []) { const x = X(m.x); g.strokeStyle = dim; g.setLineDash([4, 3]); g.beginPath(); g.moveTo(x, T); g.lineTo(x, H - B); g.stroke(); g.setLineDash([]); g.fillStyle = ink; g.textAlign = x > W - 90 ? 'right' : 'left'; g.textBaseline = 'bottom'; g.fillText(m.label, x + (x > W - 90 ? -4 : 4), H - B - 3); }
    g.restore();
    let lx = L + 8; g.textAlign = 'left'; g.textBaseline = 'top';
    // cursors: move over the plot to read every curve at that x; click to set a mark and read the difference to it
    cv._p = { series, o: o._base || o, L, R, W, x0, x1, xf, yf };
    if (!cv._cur) {
      cv._cur = true; cv.style.cursor = 'crosshair';
      const read = () => { let d = cv.nextElementSibling; if (!d || !d.classList || !d.classList.contains('pl-read')) { d = document.createElement('div'); d.className = 'pl-read small muted'; d.style.cssText = 'min-height:1.4em;margin-top:4px;font-variant-numeric:tabular-nums'; cv.insertAdjacentElement('afterend', d); } return d; };
      const at = ev => { const p = cv._p, r = cv.getBoundingClientRect(), px = ev.clientX - r.left; if (px < p.L || px > p.W - p.R) return null; const t = p.x0 + (px - p.L) / (p.W - p.L - p.R) * (p.x1 - p.x0), x = p.o.xlog ? Math.pow(10, t) : t;
        return { x, ys: p.series.map(s => { let k = 0, best = Infinity; for (let i = 0; i < s.x.length; i++) { const d = Math.abs((p.o.xlog ? Math.log10(Math.max(s.x[i], 1e-30)) : s.x[i]) - t); if (d < best) { best = d; k = i; } } return { name: s.name || '', y: s.y[k] }; }) }; };
      const show = c => { const p = cv._p, a = cv._mark, u = p.o.xunit || '', txt = q => `${p.xf(q.x)}${u}: ` + q.ys.map(y => (y.name ? y.name + ' ' : '') + p.yf(y.y)).join(' · ');
        read().textContent = c ? txt(c) + (a ? `   |   from the mark at ${p.xf(a.x)}${u}: ` + c.ys.map((y, i) => (y.name ? y.name + ' ' : '') + 'Δ ' + p.yf(y.y - a.ys[i].y)).join(' · ') + ` · Δx ${p.xf(c.x - a.x)}${u}${p.o.xlog && a.x > 0 ? ' (×' + (+(c.x / a.x).toPrecision(3)) + ')' : ''}` : '   (click to set a mark)') : a ? 'Mark at ' + txt(a) + '   (click again to remove it)' : '';
        plot(cv, p.series, Object.assign({}, p.o, { _base: p.o, marks: [...(p.o.marks || []), ...(a ? [{ x: a.x, label: 'mark' }] : []), ...(c ? [{ x: c.x, label: '' }] : [])] })); };
      cv.addEventListener('pointermove', ev => { const c = at(ev); if (c) show(c); });
      cv.addEventListener('pointerleave', () => show(null));
      cv.addEventListener('click', ev => { const c = at(ev); if (!c) return; cv._mark = cv._mark ? null : c; show(c); });
    }
    if (series.length > 1 || (series[0] && series[0].name)) series.forEach((s, k) => { if (!s.name) return; g.fillStyle = s.color || COLORS[k % COLORS.length]; g.fillRect(lx, T + 5, 10, 3); g.fillStyle = ink; g.fillText(s.name, lx + 14, T); lx += 22 + g.measureText(s.name).width; });
  }
  // horizontal bars: items [{ label, value, color, note }]
  function bars(items, fmt = v => String(v)) {
    const max = Math.max(1e-30, ...items.map(i => Math.abs(i.value)));
    return '<div class="pl-bars">' + items.map((i, k) => `<div class="pl-bar"><span class="pl-bar-l" title="${esc(i.label)}">${esc(i.label)}</span><span class="pl-bar-t"><span style="width:${Math.max(0.5, Math.abs(i.value) / max * 100).toFixed(1)}%;background:${i.color || COLORS[k % COLORS.length]}"></span></span><span class="pl-bar-v">${esc(fmt(i.value))}${i.note ? ' <span class="muted">' + esc(i.note) + '</span>' : ''}</span></div>`).join('') + '</div>';
  }

  // ---------- the workspace ----------
  function open(id) {
    const t = tools.find(x => x.id === id); if (!t) return;
    close();
    let box = $('#pilotView');
    if (!box) { box = document.createElement('div'); box.id = 'pilotView'; box.className = 'pilot'; document.body.appendChild(box); }
    box.innerHTML = `<div class="pilot-head"><span class="pilot-icon">${t.icon}</span><b>${esc(t.name)}</b><span class="muted pilot-blurb">${esc(t.blurb)}</span><span class="pilot-sp"></span><span class="muted small" id="pilotDesign"></span><select id="pilotSwitch" title="Open another tool">${tools.map(x => `<option value="${x.id}"${x.id === id ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select><button id="pilotClose" title="Back to the design (Esc)">✕ Close</button></div><div class="pilot-body" id="pilotBody"></div>`;
    box.classList.remove('hidden'); current = id;
    $('#pilotDesign').textContent = (Model.S.name || 'Untitled') + ' · ' + Model.S.components.length + ' parts';
    $('#pilotClose').onclick = close; $('#pilotSwitch').onchange = e => open(e.target.value);
    try { closeFn = t.open($('#pilotBody'), api) || null; }
    catch (e) { $('#pilotBody').innerHTML = `<div class="pilot-main"><div class="card bad">${esc(t.name)} could not start: ${esc(e.message || e)}</div></div>`; console.error(e); }
  }
  function close() {
    const box = $('#pilotView'); if (!box || box.classList.contains('hidden')) return;
    try { if (closeFn) closeFn(); } catch (e) { } closeFn = null; current = null;
    box.classList.add('hidden'); box.innerHTML = '';
  }
  function menu() {
    let m = $('#pilotMenu');
    if (!m) {
      m = document.createElement('div'); m.id = 'pilotMenu'; m.className = 'modal hidden';
      m.innerHTML = `<div class="box" style="max-width:640px"><div class="row-h"><h2>Tools</h2><button id="pilotMenuClose">✕</button></div><p class="small muted" style="margin:0 0 8px">Each tool works on the design that is open and keeps its settings with it.</p><div id="pilotList"></div></div>`;
      document.body.appendChild(m);
      m.addEventListener('click', e => { if (e.target === m || e.target.id === 'pilotMenuClose') m.classList.add('hidden'); const b = e.target.closest('[data-pilot]'); if (b) { m.classList.add('hidden'); open(b.dataset.pilot); } });
    }
    $('#pilotList').innerHTML = tools.map(t => `<button class="pilot-card" data-pilot="${t.id}"><span class="pilot-icon">${t.icon}</span><span><b>${esc(t.name)}</b><br><span class="muted small">${esc(t.long || t.blurb)}</span></span></button>`).join('');
    m.classList.remove('hidden');
  }
  function init() {
    const b = $('#btnPilots'); if (b) b.onclick = menu;
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && current && !document.querySelector('dialog[open]')) close(); });
    const want = new URLSearchParams(location.search).get('tool'); if (want) setTimeout(() => open(want), 800);
  }
  const api = { register, open, close, menu, init, esc, parseValue, eng, money, design, pins, pinNets, partText, isGround, isPower, railVolts, settings, saveSettings, chipApi, toast, download, openPage, plot, bars, COLORS, get tools() { return tools.slice(); } };
  return api;
})();
if (typeof module !== 'undefined') module.exports = Pilots;
