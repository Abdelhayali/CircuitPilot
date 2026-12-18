'use strict';
// AppPilot: a phone / web app for the device of the open design.
// The app is the Live data page (firmwarepilot/web/live.html) with a config in front of it (window.APP_CONFIG):
// the user's name, colour and icon, labels for the data streams, and which buttons exist. The download is a
// folder for any static HTTPS host: index.html, manifest.webmanifest, sw.js, icons and a README.
// The functions that make the files are pure (no DOM), so tools/test_apppilot.mjs runs them in node.
// Only open() touches the page. Settings (the inputs, never the files) are kept in the design: S.pilots.app.
const AppPilot = (() => {
  const LIVE_URL = 'firmwarepilot/web/live.html';
  const BG = { light: '#f5f6f8', dark: '#11151b' };
  const CREDIT = 'Made with CircuitPilot';
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const hex = (c, d) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c.trim()) ? c.trim().toLowerCase() : d;
  const clean = (s, max) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
  // white or dark text on a colour
  function onColor(c) {
    const h = hex(c, '#0b6bcb').slice(1), lum = (0.2126 * parseInt(h.slice(0, 2), 16) + 0.7152 * parseInt(h.slice(2, 4), 16) + 0.0722 * parseInt(h.slice(4, 6), 16)) / 255;
    return lum > 0.6 ? '#1c2430' : '#ffffff';
  }
  // JSON that is safe inside <script>: a name like </script> cannot end the block
  const scriptJson = o => JSON.stringify(o).replace(/[<>&\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

  // ---------- inputs ----------
  function defaults(design) {
    const dn = clean(design && design.name, 40), name = dn && !/^untitled$/i.test(dn) ? dn : 'My device';
    return { name, short: name.slice(0, 12).trim(), device: dn && !/^untitled$/i.test(dn) ? dn : '', accent: '#0b6bcb', theme: 'auto', icon: '',
      show: { serial: false, demo: true, record: true, update: true, allDevices: true }, about: '', window: 10, streams: [] };
  }
  // saved settings over the defaults (unknown or broken values fall back)
  function normalize(saved, design) {
    const d = defaults(design), s = saved && typeof saved === 'object' ? saved : {};
    const o = Object.assign({}, d);
    for (const k of ['name', 'short', 'device', 'icon', 'about']) if (typeof s[k] === 'string') o[k] = s[k];
    o.accent = hex(s.accent, d.accent);
    o.theme = ['auto', 'light', 'dark'].includes(s.theme) ? s.theme : 'auto';
    o.window = [5, 10, 30, 60].includes(+s.window) ? +s.window : 10;
    o.show = Object.assign({}, d.show); if (s.show && typeof s.show === 'object') for (const k of Object.keys(d.show)) if (typeof s.show[k] === 'boolean') o.show[k] = s.show[k];
    o.streams = Array.isArray(s.streams) ? s.streams.filter(r => r && typeof r === 'object').map(r => ({
      id: r.id == null ? '' : String(r.id), name: String(r.name || ''), unit: String(r.unit || ''), scale: r.scale == null || r.scale === '' ? '1' : String(r.scale),
      channels: Array.isArray(r.channels) ? r.channels.join(', ') : String(r.channels || ''), color: hex(r.color, ''), show: r.show !== false })) : [];
    return o;
  }
  const appName = inp => clean(inp && inp.name, 60) || 'My device';
  const shortName = inp => clean((inp && inp.short) || appName(inp), 12) || appName(inp).slice(0, 12);
  const iconText = inp => { const t = clean(inp && inp.icon, 16) || appName(inp).charAt(0).toUpperCase(); return Array.from(t).slice(0, /^[\x20-\x7e]*$/.test(t) ? 2 : 4).join(''); };
  const fileBase = inp => appName(inp).replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '') || 'app';

  // ---------- the files ----------
  /** the inputs of the form → window.APP_CONFIG of the page */
  function buildConfig(inp) {
    inp = inp || {};
    const show = inp.show || {}, cfg = { name: appName(inp), accent: hex(inp.accent, '#0b6bcb') };
    if (inp.theme === 'light' || inp.theme === 'dark') cfg.theme = inp.theme;
    const dev = clean(inp.device, 30); if (dev) cfg.device = dev;
    const streams = {};
    for (const r of Array.isArray(inp.streams) ? inp.streams : []) {
      if (!r || r.id === '' || r.id == null) continue;
      const id = Number(r.id); if (!Number.isInteger(id) || id < 0 || id > 255) continue;
      const s = {}, name = clean(r.name, 40), unit = clean(r.unit, 12), scale = parseFloat(String(r.scale == null ? '' : r.scale).replace(',', '.'));
      const ch = (Array.isArray(r.channels) ? r.channels : String(r.channels || '').split(',')).map(c => clean(c, 24)).filter(Boolean).slice(0, 16);
      if (name) s.name = name; if (unit) s.unit = unit;
      if (isFinite(scale) && scale !== 0 && scale !== 1) s.scale = scale;
      if (ch.length) s.channels = ch;
      if (hex(r.color, '')) s.color = hex(r.color, '');
      if (r.show === false) s.hide = true;
      if (Object.keys(s).length) streams[id] = s;
    }
    if (Object.keys(streams).length) cfg.streams = streams;
    cfg.show = { serial: !!show.serial, demo: show.demo !== false, update: show.update !== false, record: show.record !== false, allDevices: show.allDevices !== false };
    const about = String(inp.about == null ? '' : inp.about).replace(/\r/g, '').trim().slice(0, 2000);
    if (about) { cfg.about = about; cfg.credit = CREDIT; }
    cfg.window = [5, 10, 30, 60].includes(+inp.window) ? +inp.window : 10;
    return cfg;
  }
  /** the page: live.html with the config script in front of its own script.
   *  opts: { preview: true } = no manifest and no service worker (srcdoc / Blob URL); { autostart: 'demo' } = start on demo data (preview only) */
  function buildPage(liveHtml, config, opts) {
    opts = opts || {};
    let t = String(liveHtml || '');
    const cfg = Object.assign({}, config || {});
    delete cfg.autostart; if (opts.autostart === 'demo' && cfg.show && cfg.show.demo !== false) cfg.autostart = 'demo';
    const at = t.indexOf('<script>');
    if (at < 0 || t.indexOf('</head>') < 0) throw new Error('The app template is not the Live data page.');
    let js = 'window.APP_CONFIG = ' + scriptJson(cfg) + ';';
    if (!opts.preview) js += '\nif (\'serviceWorker\' in navigator && /^https?:$/.test(location.protocol)) window.addEventListener(\'load\', () => { navigator.serviceWorker.register(\'sw.js\').catch(() => {}); });';
    t = t.slice(0, at) + '<script>\n' + js + '\n</script>\n' + t.slice(at);
    const name = esc(cfg.name || 'App'), accent = hex(cfg.accent, '#0b6bcb');
    let head = `<meta name="theme-color" content="${accent}">\n`;
    if (!opts.preview) head += '<link rel="manifest" href="manifest.webmanifest">\n<link rel="icon" href="icon.svg" type="image/svg+xml">\n<link rel="apple-touch-icon" href="icon-192.png">\n';
    const h = t.indexOf('</head>'); t = t.slice(0, h) + head + t.slice(h);
    const a = t.indexOf('<title>'), b = t.indexOf('</title>');
    if (a >= 0 && b > a && b < t.indexOf('</head>')) t = t.slice(0, a) + '<title>' + name + t.slice(b);
    return t;
  }
  /** manifest.webmanifest as text */
  function manifest(inp) {
    inp = inp || {};
    const accent = hex(inp.accent, '#0b6bcb');
    return JSON.stringify({ name: appName(inp), short_name: shortName(inp), start_url: '.', scope: '.', display: 'standalone',
      background_color: BG[inp.theme] || BG.light, theme_color: accent,
      icons: [{ src: 'icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any maskable' }, { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' }, { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml' }] }, null, 2) + '\n';
  }
  /** sw.js: keeps the app's own files, so the app opens without a network. A new version name replaces the old copy. */
  function serviceWorker(version) {
    const v = String(version == null ? '1' : version).replace(/[^\w.-]+/g, '') || '1';
    return `// Keeps the files of the app on the phone, so it opens without a network.
// To publish a change: upload all files again (this file has a new version name each time you download the app).
const CACHE = 'app-${v}';
const FILES = ['./', 'index.html', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon.svg'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET' || new URL(r.url).origin !== location.origin) return;
  e.respondWith(caches.match(r, { ignoreSearch: true }).then(hit => hit || fetch(r).catch(() => r.mode === 'navigate' ? caches.match('index.html') : Response.error())));
});
`;
  }
  /** icon.svg: a letter or emoji on the accent colour */
  function iconSvg(inp) {
    inp = inp || {};
    const accent = hex(inp.accent, '#0b6bcb'), t = iconText(inp), n = Array.from(t).length, size = n <= 1 ? 300 : n === 2 ? 220 : 150;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" fill="${accent}"/><text x="256" y="256" font-family="system-ui, 'Segoe UI', Roboto, sans-serif" font-size="${size}" font-weight="600" fill="${onColor(accent)}" text-anchor="middle" dominant-baseline="central">${esc(t)}</text></svg>\n`;
  }
  function readme(inp) {
    const name = appName(inp), dev = clean(inp && inp.device, 30);
    return [`${name}: web app`, '='.repeat(name.length + 9), '',
      'This folder is a web app for your device. It shows live data as plots, records it to a CSV file',
      'and updates the firmware over Bluetooth (BLE).', '',
      'Files', '-----',
      'index.html            the app (one page, it needs no other code)',
      'manifest.webmanifest  name, colours and icons for the home screen',
      'sw.js                 keeps the app on the phone, so it opens without a network',
      'icon-192.png          icon',
      'icon-512.png          icon',
      'icon.svg              icon',
      'README.txt            this text', '',
      'Put the app on a phone', '----------------------',
      '1. Put all files of this folder on a static web host with HTTPS.',
      '   Examples: GitHub Pages, Netlify, or your own server. Keep the files together in one folder.',
      '2. Open the address in Chrome on an Android phone.',
      '3. Open the Chrome menu and choose "Add to Home screen".',
      'The app now has its own icon and opens like any other app.', '',
      'Try it on a computer', '--------------------',
      'Open the address in Chrome or Edge. To try it without a host, serve this folder from localhost',
      '(for example: python -m http.server) and open http://localhost:8000.',
      'Opening index.html as a file (file://) does not work for Bluetooth.', '',
      'What you need', '-------------',
      '- Bluetooth in the browser (Web Bluetooth) works in Chrome and Edge on Android, Windows, macOS and Linux.',
      '- It does not work in Safari on iPhone or iPad, and not in Firefox.',
      '- The page must be served over HTTPS or from localhost.',
      `- The device must run firmware that sends its data over BLE with the Nordic UART Service${dev ? `, and its BLE name should start with "${dev}"` : ''}.`,
      '  Firmware made by FirmwarePilot does this.', '',
      'What the app does not do', '------------------------',
      'The settings in the app are settings of the app only: plot window, units, scale, colours and which',
      'streams are shown. The app does not change settings on the device.', '',
      'Change the app', '--------------',
      'Make the app again in AppPilot, download it and upload all files again.',
      'A phone that has the app gets the new version the next time it opens the app with a network.',
      'It may need to be opened two times.', ''].join('\n');
  }
  /** all text files of the app: { name: text }. The PNG icons are added by the page (they need a canvas). */
  function buildFiles(liveHtml, inp, version) {
    return { 'index.html': buildPage(liveHtml, buildConfig(inp)), 'manifest.webmanifest': manifest(inp), 'sw.js': serviceWorker(version), 'icon.svg': iconSvg(inp), 'README.txt': readme(inp) };
  }

  // ---------- streams from generated firmware ----------
  /** files: { name: text } of the design's firmware. Finds the stream table FirmwarePilot writes into main.cpp:
   *    static DataStream streams[] = { {1, 1, 4000, bmd101::read, 0, 0, 0, {0}},   // U2 ecg_raw at 250 Hz ... };
   *    static const char *const stream_names[] = {"ecg_raw", "gx,gy,gz"};
   *  Returns [{ id, name, unit, scale, channels: [], rate, ref }], [] when nothing is found. */
  function streamsFromFirmware(files) {
    if (!files || typeof files !== 'object') return [];
    const names = Object.keys(files).filter(n => typeof files[n] === 'string').sort((a, b) => (/main\.(cpp|ino)$/i.test(b) ? 1 : 0) - (/main\.(cpp|ino)$/i.test(a) ? 1 : 0));
    for (const fn of names) {
      const text = files[fn], m = /DataStream\s+streams\s*\[\s*\]\s*=\s*\{([\s\S]*?)\n\s*\}\s*;/.exec(text);
      if (!m) continue;
      const nm = /stream_names\s*\[\s*\]\s*=\s*\{([^}]*)\}/.exec(text), lists = nm ? (nm[1].match(/"[^"]*"/g) || []).map(s => s.slice(1, -1)) : [];
      const out = [], seen = {};
      let row = 0;
      for (const line of m[1].split('\n')) {
        const r = /^\s*\{\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*&?\s*([A-Za-z_][\w:]*)/.exec(line);
        if (!r) continue;
        const i = row++, id = +r[1], n = +r[2], period = +r[3], drv = r[4].split('::')[0];
        if (r[4] === 'nullptr' || r[4] === 'NULL' || !n || id > 255 || seen[id]) continue;
        seen[id] = true;
        const c = /\/\/\s*(\S+)\s+(.*?)\s+at\s+([\d.]+)\s*Hz/.exec(line);
        let ch = (lists[i] || '').split(',').map(s => s.trim()).filter(Boolean);
        if (!ch.length && c) ch = c[2].split(',').map(s => s.trim()).filter(Boolean);
        ch = ch.slice(0, n);
        const centi = ch.length === 1 && /centi_c$/i.test(ch[0]);
        out.push({ id, name: ch.length === 1 ? ch[0] : drv.toUpperCase(), unit: centi ? '°C' : '', scale: centi ? 0.01 : 1, channels: ch,
          rate: c ? +c[3] : period > 0 ? +(1e6 / period).toPrecision(4) : 0, ref: c ? c[1] : '' });
      }
      if (out.length) return out;
    }
    return [];
  }

  // ---------- the workspace (only open() touches the page) ----------
  let liveText = null;          // the template, fetched once
  async function loadLive() {
    if (liveText) return liveText;
    const r = await fetch(LIVE_URL);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const t = await r.text();
    if (t.indexOf('<script>') < 0 || t.indexOf('APP_CONFIG') < 0) throw new Error('the file is not the Live data page');
    return liveText = t;
  }
  function drawIcon(inp, size) {
    const cv = document.createElement('canvas'); cv.width = cv.height = size;
    const g = cv.getContext('2d'), accent = hex(inp.accent, '#0b6bcb'), t = iconText(inp);
    g.fillStyle = accent; g.fillRect(0, 0, size, size);
    let px = size * 0.58; const font = p => `600 ${p}px system-ui, "Segoe UI", Roboto, "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
    g.font = font(px); const w = g.measureText(t).width; if (w > size * 0.6) px *= size * 0.6 / w;      // inside the safe area of a round mask
    g.font = font(px); g.fillStyle = onColor(accent); g.textAlign = 'center'; g.textBaseline = 'middle';
    const mt = g.measureText(t), dy = mt.actualBoundingBoxAscent != null ? (mt.actualBoundingBoxAscent - mt.actualBoundingBoxDescent) / 2 : 0;
    g.fillText(t, size / 2, size / 2 + dy);
    return cv;
  }
  function pngBytes(cv) { const b = atob(cv.toDataURL('image/png').split(',')[1]), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }

  function open(root, P) {
    const design = P.design() || {};
    const saved = P.settings('app'), fresh = !saved || !Object.keys(saved).length;
    const inp = normalize(saved, design);
    let found = [];
    try { found = streamsFromFirmware(design.firmware && design.firmware.files); } catch (e) { found = []; }
    const fromFw = () => found.map(s => ({ id: String(s.id), name: s.name, unit: s.unit, scale: String(s.scale), channels: s.channels.join(', '), color: '', show: true }));
    let example = false;
    if (fresh && !inp.streams.length) {
      if (found.length) inp.streams = fromFw();
      else { inp.streams = [{ id: '1', name: 'ECG', unit: 'mV', scale: '0.001', channels: 'Lead I', color: '', show: true }]; example = true; }
    }
    let wide = false, tPrev = 0, tSave = 0, blobUrl = '', closed = false, live = null, unsaved = false;
    const chk = (k, label, title) => `<label class="row small" style="gap:6px;margin:3px 0" title="${esc(title)}"><input type="checkbox" data-show="${k}"${inp.show[k] ? ' checked' : ''}> ${esc(label)}</label>`;
    root.innerHTML = `<div class="pilot-side">
<div class="card"><h3>App</h3>
<div class="field"><label>App name</label><input data-k="name" maxlength="60" value="${esc(inp.name)}"></div>
<div class="field"><label title="The name under the icon on the home screen">Short name (12 letters)</label><input data-k="short" maxlength="12" value="${esc(inp.short)}"></div>
<div class="field"><label title="The app lists BLE devices whose name starts with this text">Device name starts with</label><input data-k="device" maxlength="30" value="${esc(inp.device)}" placeholder="any device with the data service"></div>
<div class="field"><label>Seconds shown</label><select data-k="window">${[5, 10, 30, 60].map(w => `<option value="${w}"${w === inp.window ? ' selected' : ''}>${w} s</option>`).join('')}</select></div>
</div>
<div class="card"><h3>Look</h3>
<div class="field"><label>Colour</label><input type="color" data-k="accent" value="${esc(inp.accent)}"></div>
<div class="field"><label>Background</label><select data-k="theme">${[['auto', 'Same as the phone'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) => `<option value="${v}"${v === inp.theme ? ' selected' : ''}>${l}</option>`).join('')}</select></div>
<div class="field"><label title="One letter, two letters or an emoji. Empty: the first letter of the app name">Icon letter or emoji</label><input data-k="icon" maxlength="16" value="${esc(inp.icon)}" placeholder="${esc(appName(inp).charAt(0).toUpperCase())}"><span id="apIcon" style="flex:none;width:44px;height:44px;border-radius:10px;overflow:hidden;border:1px solid var(--line)"></span></div>
</div>
<div class="card"><h3>Buttons in the app</h3>
<label class="row small muted" style="gap:6px;margin:3px 0"><input type="checkbox" checked disabled> Connect BLE (always)</label>
${chk('serial', 'Serial (USB cable, on a computer)', 'A button to read the same data over a USB serial port')}
${chk('demo', 'Demo (made-up data, no device needed)', 'A button that shows example plots without a device')}
${chk('record', 'Record to a CSV file', 'A button that records the data and saves a CSV file')}
${chk('update', 'Update firmware over BLE', 'A button that sends a new firmware file to the device')}
${chk('allDevices', '"All devices" box', 'A box that lists every BLE device, for when the device is not found by name')}
</div>
<div class="card"><h3>Data streams</h3>
<div id="apStreams"></div>
<div class="row" style="gap:6px;margin-top:6px"><button id="apAdd">+ Add a stream</button><button id="apFw" title="Read the streams from the firmware files of this design"${found.length ? '' : ' style="display:none"'}>Read from the firmware</button></div>
<div class="note" id="apStreamNote"></div>
</div>
<div class="card"><h3>About box</h3>
<textarea data-k="about" rows="4" maxlength="2000" style="width:100%;box-sizing:border-box;resize:vertical" placeholder="Text for an About button, for example who made the device and how to get help. Empty: no About button.">${esc(inp.about)}</textarea>
<div class="note">The About box also has the line "${esc(CREDIT)}".</div>
</div>
<div class="note">What the app does: it shows live data, records it and updates the firmware. The settings here are settings of the app (plot window, units, scale, colours, which streams are shown). The app does not change settings on the device, because the firmware has no command for that yet.</div>
</div>
<div class="pilot-main">
<div class="row" style="gap:8px;flex-wrap:wrap;margin-bottom:8px"><button class="primary" id="apZip" disabled>Download the app (.zip)</button><button id="apTab" disabled title="Opens the app in a new tab, where you can connect to a real device">Open the preview in a new tab</button><span style="flex:1"></span><div class="tabs2" style="margin:0"><button id="apPhone" class="on">Phone</button><button id="apWide">Wide</button></div></div>
<div id="apMsg"></div>
<div class="note">The preview starts on demo data when the Demo button is on. To try Bluetooth with a real device, open it in a new tab. The zip has the app and a README that says how to put it on a phone.</div>
<div id="apFrameBox" style="margin:10px auto;width:390px;max-width:100%;height:760px;border:8px solid var(--line);border-radius:28px;overflow:hidden;background:var(--panel)"><iframe id="apFrame" title="Preview of the app" allow="bluetooth; serial" style="width:100%;height:100%;border:0;display:block"></iframe></div>
</div>`;
    const q = s => root.querySelector(s), msg = html => { q('#apMsg').innerHTML = html; };

    function streamsTable() {
      const rows = inp.streams.map((s, i) => `<tr data-i="${i}"><td><input class="n" style="width:44px" data-s="id" value="${esc(s.id)}" inputmode="numeric" title="Stream id in the firmware (0 to 255)"></td><td><input data-s="name" value="${esc(s.name)}" placeholder="name" maxlength="40"></td><td><input data-s="unit" value="${esc(s.unit)}" placeholder="unit" maxlength="12" style="width:52px"></td><td><input class="n" style="width:60px" data-s="scale" value="${esc(s.scale)}" title="Shown value = raw value × scale"></td></tr>
<tr data-i="${i}"><td colspan="2"><input data-s="channels" value="${esc(s.channels)}" placeholder="channel names: x, y, z" title="Channel names, with commas between them. Empty: the names the device reports"></td><td><input type="color" data-s="color" value="${esc(s.color || inp.accent)}" title="Colour of the first line" style="width:52px;padding:0"></td><td style="white-space:nowrap"><label class="small" title="Show this stream in the app"><input type="checkbox" data-s="show" style="width:auto"${s.show ? ' checked' : ''}> show</label> <button data-del="${i}" title="Remove this stream" style="padding:1px 6px">✕</button></td></tr>`).join('');
      q('#apStreams').innerHTML = inp.streams.length ? `<table class="pt"><thead><tr><th>Id</th><th>Name</th><th>Unit</th><th>Scale</th></tr></thead><tbody>${rows}</tbody></table>` : '<div class="note">No streams in the table.</div>';
      q('#apStreamNote').textContent = (found.length ? `Found ${found.length} ${found.length === 1 ? 'stream' : 'streams'} in the firmware of this design. ` : example ? 'This row is an example. ' : '')
        + 'The app also asks the device for its streams when it connects, so this table is optional.';
    }
    function iconPreview() { const box = q('#apIcon'); box.textContent = ''; try { const cv = drawIcon(inp, 96); cv.style.cssText = 'width:44px;height:44px;display:block'; box.appendChild(cv); } catch (e) { } }
    function preview() {
      if (closed || !live) return;
      try { q('#apFrame').srcdoc = buildPage(live, buildConfig(inp), { preview: true, autostart: 'demo' }); }
      catch (e) { msg(`<div class="warnbox">${esc(e.message || e)}</div>`); }
    }
    function changed() {
      clearTimeout(tPrev); tPrev = setTimeout(preview, 500);
      unsaved = true; clearTimeout(tSave); tSave = setTimeout(() => { if (!closed && P.saveSettings('app', inp)) unsaved = false; }, 600);
      iconPreview();
    }
    function onInput(e) {
      const t = e.target;
      if (t.dataset.k) {
        inp[t.dataset.k] = t.dataset.k === 'window' ? +t.value : t.value;
        if (t.dataset.k === 'name') q('[data-k="icon"]').placeholder = appName(inp).charAt(0).toUpperCase();
      } else if (t.dataset.show) inp.show[t.dataset.show] = t.checked;
      else if (t.dataset.s) { const tr = t.closest('tr'), s = tr && inp.streams[+tr.dataset.i]; if (!s) return; s[t.dataset.s] = t.type === 'checkbox' ? t.checked : t.value; example = false; }
      else return;
      changed();
    }
    const side = q('.pilot-side');
    side.addEventListener('input', onInput); side.addEventListener('change', onInput);
    side.addEventListener('click', e => {
      const del = e.target.closest('[data-del]');
      if (del) { inp.streams.splice(+del.dataset.del, 1); example = false; streamsTable(); changed(); return; }
      if (e.target.id === 'apAdd') {
        const used = inp.streams.map(s => +s.id).filter(n => !isNaN(n)); let id = 1; while (used.includes(id)) id++;
        inp.streams.push({ id: String(id), name: '', unit: '', scale: '1', channels: '', color: '', show: true }); example = false; streamsTable(); changed();
      } else if (e.target.id === 'apFw') { inp.streams = fromFw(); example = false; streamsTable(); changed(); P.toast('Streams read from the firmware.'); }
    });
    q('#apPhone').onclick = q('#apWide').onclick = e => {
      wide = e.target.id === 'apWide'; q('#apPhone').classList.toggle('on', !wide); q('#apWide').classList.toggle('on', wide);
      const b = q('#apFrameBox'); b.style.width = wide ? '100%' : '390px'; b.style.borderRadius = wide ? '12px' : '28px';
    };
    q('#apTab').onclick = () => {
      if (!live) return;
      try {
        if (blobUrl) URL.revokeObjectURL(blobUrl);
        blobUrl = URL.createObjectURL(new Blob([buildPage(live, buildConfig(inp), { preview: true })], { type: 'text/html' }));
        if (!window.open(blobUrl, '_blank')) P.toast('The browser did not open a new tab. Allow pop-ups for this page.', 5000);
      } catch (e) { P.toast('Could not open the preview: ' + (e.message || e), 5000); }
    };
    q('#apZip').onclick = () => {
      if (!live) return;
      try {
        const d = new Date(), z = n => String(n).padStart(2, '0'), version = `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`;
        const files = buildFiles(live, inp, version);
        files['icon-192.png'] = pngBytes(drawIcon(inp, 192)); files['icon-512.png'] = pngBytes(drawIcon(inp, 512));
        const blob = makeZip(files), name = fileBase(inp) + '-app.zip';
        if (window.PCBgoAndroid && PCBgoAndroid.save) {      // the phone app saves through its own bridge (base64)
          blob.arrayBuffer().then(buf => { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); PCBgoAndroid.save(name, 'application/zip', btoa(s)); P.toast('Saved ' + name + '.'); })
            .catch(e => P.toast('Could not save the zip: ' + (e.message || e), 5000));
        } else { P.download(name, blob, 'application/zip'); P.toast('Downloaded ' + name + '. Read README.txt in the zip for the next steps.', 5000); }
      } catch (e) { P.toast('Could not make the zip: ' + (e.message || e), 6000); }
    };
    function start() {
      msg('<div class="note">Loading the app template…</div>');
      loadLive().then(t => { if (closed) return; live = t; msg(''); q('#apZip').disabled = false; q('#apTab').disabled = false; preview(); })
        .catch(e => {
          if (closed) return;
          msg(`<div class="warnbox">Could not load the app template (${esc(LIVE_URL)}): ${esc(e.message || e)}. The preview and the download need this file. Check that it is there, then try again. <button id="apRetry">Try again</button></div>`);
          const b = q('#apRetry'); if (b) b.onclick = start;
        });
    }
    streamsTable(); iconPreview(); start();
    return () => { closed = true; clearTimeout(tPrev); clearTimeout(tSave); if (blobUrl) URL.revokeObjectURL(blobUrl); if (unsaved) try { P.saveSettings('app', inp); } catch (e) { } };
  }

  return { buildConfig, buildPage, manifest, serviceWorker, readme, iconSvg, buildFiles, streamsFromFirmware, defaults, normalize, scriptJson, open };
})();
if (typeof Pilots !== 'undefined') Pilots.register({ id: 'app', name: 'AppPilot', icon: '📱', blurb: 'A phone or web app for your device',
  long: 'Makes a web app for your device from the Live data page: plots, recording and firmware update over BLE, with your own name, colour and icon. You host the files and add the app to the home screen.',
  open: AppPilot.open });
if (typeof module !== 'undefined') module.exports = AppPilot;
