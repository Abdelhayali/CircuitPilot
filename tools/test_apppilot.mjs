// Tests for AppPilot (js/apppilot.js) and the APP_CONFIG support of the Live data page.
// Run: node tools/test_apppilot.mjs   (exit code 1 on failure)
import { createRequire } from 'module';
import { readFileSync, existsSync } from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const AppPilot = require(path.join(root, 'js', 'apppilot.js'));
const live = readFileSync(path.join(root, 'firmwarepilot', 'web', 'live.html'), 'utf8');

let failed = 0, passed = 0;
function ok(cond, what) { if (cond) passed++; else { failed++; console.error('FAIL: ' + what); } }
function eq(a, b, what) { ok(JSON.stringify(a) === JSON.stringify(b), `${what}\n   got      ${JSON.stringify(a)}\n   expected ${JSON.stringify(b)}`); }
const count = (t, s) => t.split(s).length - 1;
const scripts = html => [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]);

// ---- live.html itself ----
{
  const sc = scripts(live);
  eq(sc.length, 1, 'live.html has one inline script');
  for (const s of sc) { try { new Function(s); passed++; } catch (e) { failed++; console.error('FAIL: live.html script does not compile: ' + e.message); } }
  ok(live.includes('window.APP_CONFIG'), 'live.html reads window.APP_CONFIG');
  ok(/const CFG = window\.APP_CONFIG && typeof window\.APP_CONFIG === 'object' \? window\.APP_CONFIG : null;/.test(live), 'CFG is null when APP_CONFIG is absent');
  ok(!/https?:\/\/(?!localhost)/.test(live.replace(/xmlns="[^"]*"/g, '')), 'live.html has no external URL');
  // every use of the config is guarded: outside the "if (CFG) {...}" block, CFG only appears as "CFG &&" or in its own definition
  const body = sc[0], a = body.indexOf('\nif (CFG) {'), b = body.indexOf('\n}\n', a);
  ok(a > 0 && b > a, 'the config block exists');
  const rest = body.slice(0, a) + body.slice(b);
  const loose = rest.split('\n').filter(l => /\bCFG\b/.test(l) && !/^\s*\/\//.test(l) && !/^const CFG = /.test(l) && !/\bCFG && /.test(l));
  ok(!loose.length, 'every line that uses CFG outside the block tests it first: ' + loose.join(' | '));
}

// ---- buildConfig ----
const inputs = { name: 'PulseBand', short: 'PulseBand', device: 'PulseBand', accent: '#E2574C', theme: 'dark', icon: 'P',
  show: { serial: false, demo: true, record: true, update: true, allDevices: false }, about: 'Made by me.', window: 30,
  streams: [{ id: '1', name: 'ECG', unit: 'mV', scale: '0.001', channels: 'Lead I', color: '#e2574c', show: true },
    { id: '3', name: 'Motion', unit: '', scale: '1', channels: 'gx, gy, gz', color: '', show: false },
    { id: '', name: 'no id', unit: '', scale: '1', channels: '', color: '', show: true }, { id: '999', name: 'bad id' }, { id: '4' }] };
const cfg = AppPilot.buildConfig(inputs);
eq(cfg.name, 'PulseBand', 'config name');
eq(cfg.accent, '#e2574c', 'config accent');
eq(cfg.device, 'PulseBand', 'config device');
eq(cfg.theme, 'dark', 'config theme');
eq(cfg.window, 30, 'config window');
eq(cfg.show, { serial: false, demo: true, update: true, record: true, allDevices: false }, 'config show');
eq(cfg.streams, { 1: { name: 'ECG', unit: 'mV', scale: 0.001, channels: ['Lead I'], color: '#e2574c' }, 3: { name: 'Motion', channels: ['gx', 'gy', 'gz'], hide: true } }, 'config streams');
eq(cfg.about, 'Made by me.', 'config about');
ok(!('autostart' in cfg), 'buildConfig never sets autostart');
{
  const e = AppPilot.buildConfig({});
  ok(e.name && e.accent && e.show && e.window === 10 && !e.streams && !e.about && !e.device, 'buildConfig({}) gives a usable config');
  ok(AppPilot.buildConfig(undefined).name, 'buildConfig(undefined) works');
  eq(AppPilot.buildConfig({ accent: 'red;}</style>' }).accent, '#0b6bcb', 'a bad colour falls back');
  const d = AppPilot.normalize({}, { name: '' });
  ok(d.name === 'My device' && d.device === '' && Array.isArray(d.streams), 'defaults for an empty design');
  eq(AppPilot.normalize({}, { name: 'HBC Band' }).device, 'HBC Band', 'device prefix defaults to the design name');
}

// ---- buildPage ----
const base = count(live, '<script');
const readCfg = html => { const m = /window\.APP_CONFIG = (.*);\n/.exec(html); return m ? JSON.parse(m[1]) : null; };
{
  const page = AppPilot.buildPage(live, cfg);
  eq(readCfg(page), cfg, 'the page has the config');
  eq(scripts(page).length, 2, 'the page has the config script and the page script');
  eq(scripts(page)[1], scripts(live)[0], 'the page script is unchanged');
  ok(page.indexOf('window.APP_CONFIG =') < page.indexOf("const $ = id => document.getElementById(id);"), 'the config comes before the page script');
  ok(page.includes('<link rel="manifest" href="manifest.webmanifest">'), 'manifest link');
  ok(page.includes('<meta name="theme-color" content="#e2574c">'), 'theme-color');
  ok(page.includes("navigator.serviceWorker.register('sw.js')"), 'service worker registration');
  ok(page.includes('<title>PulseBand</title>') && !page.includes('<title>Live data</title>'), 'title');
  ok(page.indexOf('<link rel="manifest"') < page.indexOf('</head>'), 'the links are in the head');
  for (const s of scripts(page)) { try { new Function(s); passed++; } catch (e) { failed++; console.error('FAIL: a script of the page does not compile: ' + e.message); } }
  ok(!page.includes('"autostart"'), 'the exported app does not start the demo by itself');

  const prev = AppPilot.buildPage(live, cfg, { preview: true, autostart: 'demo' });
  eq(readCfg(prev).autostart, 'demo', 'the preview starts the demo');
  ok(!prev.includes('rel="manifest"') && !prev.includes('serviceWorker'), 'the preview has no manifest and no service worker');
  const noDemo = AppPilot.buildPage(live, AppPilot.buildConfig({ show: { demo: false } }), { preview: true, autostart: 'demo' });
  ok(!('autostart' in readCfg(noDemo)), 'no demo start when the Demo button is off');
  ok(!('autostart' in readCfg(AppPilot.buildPage(live, Object.assign({ autostart: 'demo' }, cfg)))), 'autostart in the config is dropped in the exported app');
  let threw = false; try { AppPilot.buildPage('<p>nothing</p>', cfg); } catch (e) { threw = true; }
  ok(threw, 'buildPage refuses a text that is not the page');
}
// a hostile name cannot leave the script block or the title
{
  const evil = { name: '</script><script>alert("x")</script><!-- \' " & \u2028 \u2029 $& $1', short: '</title>', device: '"></script>', accent: '#112233',
    about: '</script><img src=x onerror=alert(1)>\n$`', streams: [{ id: 2, name: '</script>', unit: '<b>', scale: 2, channels: ['</script>', '"a"'], color: '"><script>' }] };
  const c = AppPilot.buildConfig(evil), page = AppPilot.buildPage(live, c);
  eq(count(page, '<script'), base + 1, 'exactly one more <script than live.html');
  eq(count(page, '</script>'), count(live, '</script>') + 1, 'exactly one more </script> than live.html');
  eq(scripts(page).length, 2, 'two script blocks with a hostile name');
  eq(readCfg(page), c, 'the hostile config parses back to the same object');
  ok(c.name.includes('</script>') && c.about.includes('</script>'), 'the text itself is kept');
  const first = scripts(page)[0];
  ok(!/[<>&\u2028\u2029]/.test(first.split('\n').find(l => l.startsWith('window.APP_CONFIG'))), 'no <, >, &, U+2028, U+2029 in the config line');
  try { new Function(first); passed++; } catch (e) { failed++; console.error('FAIL: the config script does not compile: ' + e.message); }
  eq(scripts(page)[1], scripts(live)[0], 'the page script is unchanged with a hostile name');
  const title = /<title>([\s\S]*?)<\/title>/.exec(page)[1];
  ok(!/[<>"]/.test(title) && title.includes('&lt;/script&gt;'), 'the title is escaped');
  eq(count(page, '<title>'), 1, 'one title');
  ok(!c.streams[2].color, 'a bad stream colour is dropped');
  const man = JSON.parse(AppPilot.manifest(evil));
  ok(man.name === c.name && man.short_name.length <= 12, 'manifest with a hostile name is valid JSON');
  const svg = AppPilot.iconSvg({ icon: '<&"', accent: '"/><script>' });
  ok(count(svg, '<') === 5 && svg.includes('&lt;&amp;') && svg.includes('fill="#0b6bcb"'), 'the icon SVG is escaped');
}

// ---- manifest, service worker, README ----
{
  const m = JSON.parse(AppPilot.manifest(inputs));
  eq([m.name, m.short_name, m.start_url, m.display, m.theme_color, m.background_color], ['PulseBand', 'PulseBand', '.', 'standalone', '#e2574c', '#11151b'], 'manifest fields');
  eq(m.icons.map(i => i.src), ['icon-192.png', 'icon-512.png', 'icon.svg'], 'manifest icons');
  eq(m.icons.map(i => i.sizes), ['192x192', '512x512', 'any'], 'manifest icon sizes');
  ok(JSON.parse(AppPilot.manifest({ name: 'A very long application name', short: '' })).short_name.length <= 12, 'short name is at most 12 characters');
  eq(JSON.parse(AppPilot.manifest({})).background_color, '#f5f6f8', 'light background by default');

  const sw = AppPilot.serviceWorker('20261218-1');
  try { new Function('self', 'caches', 'location', sw); passed++; } catch (e) { failed++; console.error('FAIL: sw.js does not compile: ' + e.message); }
  for (const f of ['index.html', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon.svg']) ok(sw.includes(`'${f}'`), 'sw.js keeps ' + f);
  ok(sw.includes("'app-20261218-1'"), 'sw.js cache name has the version');
  ok(AppPilot.serviceWorker("x'); evil('").includes("'app-xevil'"), 'the version is cleaned');
  ok(AppPilot.serviceWorker().includes("'app-1'"), 'sw.js without a version');

  const r = AppPilot.readme(inputs);
  for (const f of ['index.html', 'manifest.webmanifest', 'sw.js', 'icon-192.png', 'icon-512.png', 'icon.svg', 'README.txt']) ok(r.includes(f), 'README names ' + f);
  for (const w of ['HTTPS', 'GitHub Pages', 'Netlify', 'Add to Home screen', 'Chrome', 'Edge', 'Safari', 'iPhone', 'localhost', 'PulseBand']) ok(r.includes(w), 'README mentions ' + w);
  ok(!/open[ -]source/i.test(r), 'README does not say open source');
  ok(AppPilot.readme({}).length > 200, 'README for empty inputs');

  const files = AppPilot.buildFiles(live, inputs, 'v1');
  eq(Object.keys(files).sort(), ['README.txt', 'icon.svg', 'index.html', 'manifest.webmanifest', 'sw.js'], 'text files of the app');
  ok(Object.values(files).every(t => typeof t === 'string' && t.length > 50), 'every file has text');
  ok(files['icon.svg'].startsWith('<svg') && files['icon.svg'].includes('>P</text>'), 'icon.svg has the letter');
  ok(!/CircuitPilot/.test(files['index.html'].replace('"credit":"Made with CircuitPilot"', '')), 'the app carries no CircuitPilot name except the About line');
}

// ---- streams from generated firmware ----
{
  eq(AppPilot.streamsFromFirmware(), [], 'no files');
  eq(AppPilot.streamsFromFirmware({}), [], 'empty files');
  eq(AppPilot.streamsFromFirmware(null), [], 'null');
  eq(AppPilot.streamsFromFirmware({ 'a.ino': 'void setup() {}', 'b.h': 42, 'c.txt': '' }), [], 'firmware without streams');
  eq(AppPilot.streamsFromFirmware({ 'main.cpp': 'static DataStream streams[] = {\n  {0, 0, 1000000, nullptr, 0, 0, 0, {0}},   // no data source found in the design\n};\nstatic const char *const stream_names[] = {""};' }), [], 'the "no data source" table');
  const ex = path.join(root, 'firmwarepilot', 'examples', 'nrf52_ecg', 'src', 'main.cpp');
  if (existsSync(ex)) {
    const st = AppPilot.streamsFromFirmware({ 'README.md': 'text', 'src/selftest.cpp': 'int x;', 'src/main.cpp': readFileSync(ex, 'utf8') });
    eq(st.map(s => [s.id, s.channels.join('|'), s.rate, s.ref]), [[1, 'ecg_raw', 250, 'U2'], [2, 'temp_centi_c', 1, 'U3'], [3, 'gx|gy|gz|ax|ay|az', 50, 'U4']], 'streams of examples/nrf52_ecg');
    eq(st.map(s => [s.name, s.unit, s.scale]), [['ecg_raw', '', 1], ['temp_centi_c', '°C', 0.01], ['LSM6DS3', '', 1]], 'names and units of examples/nrf52_ecg');
    const c = AppPilot.buildConfig({ streams: st });
    eq(Object.keys(c.streams), ['1', '2', '3'], 'firmware streams go into the config');
    eq(AppPilot.streamsFromFirmware({ 'main.cpp': readFileSync(ex, 'utf8').replace(/\n/g, '\r\n') }).length, 3, 'CRLF firmware text');
  } else console.log('note: firmwarepilot/examples/nrf52_ecg/src/main.cpp not found, sample test skipped');
  for (const d of ['esp32c3_ppg', 'rp2040_ecg']) {
    const f = path.join(root, 'firmwarepilot', 'examples', d, 'src', 'main.cpp');
    if (existsSync(f)) { const st = AppPilot.streamsFromFirmware({ 'main.cpp': readFileSync(f, 'utf8') }); ok(st.length === 2 && st.every(s => s.channels.length >= 2 && s.rate > 0), 'streams of examples/' + d); }
  }
  // no comment, no names table: still the ids and rates
  eq(AppPilot.streamsFromFirmware({ 'x.cpp': 'DataStream streams[] = {\n  {7, 2, 10000, adc::read, 0, 0, 0, {0}},\n};' }).map(s => [s.id, s.rate, s.channels.length, s.name]), [[7, 100, 0, 'ADC']], 'table without comments');
}

// ---- the page with a config: run its script against a small fake DOM ----
// (no browser here: this checks that the script runs to the end with and without APP_CONFIG and applies the config)
function runPage(html, appConfig) {
  const els = {}, made = [];
  const el = (tag, id) => {
    const e = { tag, id: id || '', style: { setProperty(k, v) { this[k] = v; } }, dataset: {}, classList: { add() {}, remove() {}, toggle() {} }, children: [], options: [], files: [], textContent: '', innerHTML: '', value: '', title: '',
      appendChild(c) { this.children.push(c); c.parentNode = this; return c; }, insertBefore(c) { this.children.push(c); c.parentNode = this; return c; }, before(c) { this.prev = c; }, add(o) { this.options.push(o); },
      addEventListener() {}, remove() {}, click() {}, showModal() { this.open = true; }, close() { this.open = false; },
      querySelector(s) { return this.q[s] || (this.q[s] = el('q:' + s)); }, querySelectorAll() { return []; }, getContext() { return null; }, q: {} };
    made.push(e); return e;
  };
  const $ = id => els[id] || (els[id] = el('byId', id));
  for (const [v, t] of [['5', '5 s'], ['10', '10 s'], ['30', '30 s'], ['60', '60 s']]) $('win').options.push({ value: v, text: t });
  $('win').value = '10'; $('all').parentNode = el('label');
  const head = el('head'), bodyEl = el('body'), html_ = el('html'), h1 = el('h1');
  const document = { title: 'Live data', documentElement: html_, head, body: bodyEl, getElementById: $, createElement: t => el(t), querySelector: s => s === 'header h1' ? h1 : el('q'), querySelectorAll: () => [] };
  const window = { APP_CONFIG: appConfig, addEventListener() {} };
  const navigator = {}, location = { search: '', hostname: 'example.org', protocol: 'https:' };
  const timers = [];
  const env = { window, document, navigator, location, performance: { now: () => 0 }, requestAnimationFrame() {}, setInterval(f) { timers.push(f); return timers.length; }, clearInterval() {}, setTimeout() { return 0; }, clearTimeout() {},
    getComputedStyle: () => ({ getPropertyValue: () => '' }), URLSearchParams, TextEncoder, TextDecoder, Option: function (t, v) { this.text = t; this.value = v; }, atob, btoa, devicePixelRatio: 1, confirm: () => true, fetch: () => Promise.reject(new Error('no network in the test')) };
  const src = scripts(html)[scripts(html).length - 1];
  new Function(...Object.keys(env), src + '\n;return { streams, frame, csv, rec, legend };').call(undefined, ...Object.values(env));
  return { document, els, h1, head, bodyEl, html_, made, $, run: new Function(...Object.keys(env), src + '\n;return { streams, frame, csv, rec, onBytes, get source() { return source; } };') , env };
}
{
  // without a config: runs, changes nothing
  const a = runPage(live, undefined);
  eq(a.document.title, 'Live data', 'no config: the title stays');
  eq(a.h1.textContent, '', 'no config: the heading is not touched');
  eq(a.head.children.length, 0, 'no config: no style added');
  eq(a.bodyEl.children.length, 0, 'no config: no About box');
  eq(Object.keys(a.html_.style).filter(k => k.startsWith('--')), [], 'no config: no colours set');
  eq(a.$('win').value, '10', 'no config: 10 seconds');
  ok(a.$('bdemo').onclick && !a.$('babout').onclick, 'no config: the buttons are wired, no About button');
  // data through the page without a config: raw values
  const pa = a.run.call(undefined, ...Object.values(a.env));
  pa.rec.on = true; pa.frame(1, 0, [1000, -2000]);
  eq(pa.rec.rows.map(r => r[2]), [[1000], [-2000]], 'no config: raw values are recorded');
  ok(/^# Live data recording, /.test(pa.csv()) && pa.csv().includes('# stream 1: ch1\n'), 'no config: CSV header as before');

  // with a config
  const b = runPage(AppPilot.buildPage(live, cfg, { preview: true }), cfg);
  eq(b.document.title, 'PulseBand', 'config: title');
  eq(b.h1.textContent, 'PulseBand', 'config: heading');
  eq(b.html_.style['--accent'], '#e2574c', 'config: accent colour');
  eq(b.html_.style['--bg'], '#11151b', 'config: dark background');
  ok(b.html_.style['--on'] === '#fff', 'config: white text on the accent');
  eq(b.head.children.map(c => c.textContent), ['#bser,label.c{display:none!important}'], 'config: hidden buttons');
  eq(b.$('win').value, '30', 'config: 30 seconds');
  eq(b.bodyEl.children.length, 1, 'config: About box');
  eq(b.bodyEl.children[0].q['p'].textContent, 'Made by me.', 'config: About text');
  eq(b.bodyEl.children[0].q['p.muted'].textContent, 'Made with CircuitPilot', 'config: credit line');
  ok(b.$('status').prev && b.$('status').prev.textContent === 'About', 'config: About button');
  ok(b.$('empty').textContent.includes('PulseBand'), 'config: empty text names the device');
  const pb = b.run.call(undefined, ...Object.values(b.env));
  eq(pb.source, '', 'config without autostart: not connected');
  pb.rec.on = true; pb.frame(1, 0, [1000, -2000]); pb.frame(3, 0, [1, 2, 3]); pb.frame(9, 0, [5]);
  eq(pb.rec.rows.map(r => [r[1], r[2]]), [[1, [1]], [1, [-2]], [3, [1, 2, 3]], [9, [5]]], 'config: scale and channel count');
  const text = pb.csv();
  ok(/^# PulseBand recording, /.test(text), 'config: CSV names the app');
  ok(text.includes('# stream 1: ECG: Lead I in mV\n') && text.includes('# stream 3: Motion: gx, gy, gz\n') && text.includes('# stream 9: ch1\n'), 'config: CSV stream lines\n' + text);
  eq(pb.streams[3].card.style.display, 'none', 'config: a hidden stream has no card');
  ok(pb.streams[1].card.style.display !== 'none', 'config: a shown stream has a card');

  // autostart (preview only)
  const pv = Object.assign({}, cfg, { autostart: 'demo' });
  const c = runPage(AppPilot.buildPage(live, cfg, { preview: true, autostart: 'demo' }), pv);
  const pc = c.run.call(undefined, ...Object.values(c.env));
  eq(pc.source, 'demo', 'autostart: the demo runs');
  eq(Object.keys(pc.streams), ['1', '2', '3'], 'autostart: the demo streams exist');
}

console.log(`${passed} checks passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
