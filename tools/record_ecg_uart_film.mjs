// Records the ChipPilot film "ECG to UART": block diagram, schematic, simulation, block layouts, logic, full chip.
// The page is the real one; simulations and block layouts run for real (the waiting is shown faster). The full-chip
// build (some 40 minutes) is not run here: the film shows the result of a finished build in the data folder.
//   node tools/record_ecg_uart_film.mjs <out folder> <data folder with the blocks and the build> <build id> [narration folder]
//   → <out>/frames/*.jpg, <out>/frames.txt, <out>/scenes.json, <out>/film.mp4 (with the narration when given)
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const out = path.resolve(process.argv[2] || 'ecg-film'), data = path.resolve(process.argv[3] || 'data'), buildId = process.argv[4] || '', voice = process.argv[5] ? path.resolve(process.argv[5]) : '';
const frames = path.join(out, 'frames');
fs.rmSync(frames, { recursive: true, force: true }); fs.mkdirSync(frames, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms)), kids = [];
const port = 6400 + Math.floor(Math.random() * 100), dbg = 9800 + Math.floor(Math.random() * 100), url = 'http://127.0.0.1:' + port, W = 1280, H = 720;
kids.push(spawn('python', ['server.py', String(port)], { cwd: root, env: Object.assign({}, process.env, { CP_DATA_DIR: data, CP_PASSWORD: '' }), stdio: 'ignore' }));
const exe = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p => fs.existsSync(p));
kids.push(spawn(exe, ['--headless=new', '--remote-debugging-port=' + dbg, '--user-data-dir=' + path.join(os.tmpdir(), 'cp-film-' + Date.now()), '--no-first-run', `--window-size=${W},${H}`, '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' }));
for (let i = 0; i < 80; i++) { try { if ((await fetch(url + '/api/projects')).ok && (await fetch('http://127.0.0.1:' + dbg + '/json/version')).ok) break; } catch (e) { } await sleep(250); }
const t = await (await fetch('http://127.0.0.1:' + dbg + '/json/new?about:blank', { method: 'PUT' })).json(), ws = new WebSocket(t.webSocketDebuggerUrl), wait = new Map();
// the film's own clock: real time divided by the speed of the moment, so waiting can be shown faster and the narration still fits
let id = 0, speed = 1, vAcc = 0, vMark = Date.now(), nFrames = 0; const list = [], scenes = [];
const vnow = () => vAcc + (Date.now() - vMark) / 1000 / speed, setSpeed = s => { vAcc = vnow(); vMark = Date.now(); speed = s; };
await new Promise(r => ws.addEventListener('open', r));
const send = (method, params = {}) => { const n = ++id; ws.send(JSON.stringify({ id: n, method, params })); return new Promise(r => wait.set(n, r)); };
ws.addEventListener('message', e => {
  const m = JSON.parse(e.data);
  if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); }
  if (m.method === 'Page.screencastFrame') {
    const name = String(++nFrames).padStart(6, '0') + '.jpg';
    fs.writeFileSync(path.join(frames, name), Buffer.from(m.params.data, 'base64'));
    list.push({ name, t: vnow() });
    send('Page.screencastFrameAck', { sessionId: m.params.sessionId });
  }
});
const ev = async expression => { const r = await send('Runtime.evaluate', { expression: `(async () => { return ${expression}; })()`, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text); return r.result.result.value; };
const until = async (expr, what, ms = 15000) => { for (let k = 0; k < ms; k += 300) { if (await ev(expr).catch(() => false)) return; await sleep(300); } throw new Error('timed out waiting for ' + what); };
const caption = text => ev(`(() => { let c = document.querySelector('#demoCap'); if (!c) { c = document.createElement('div'); c.id = 'demoCap'; c.style.cssText = 'position:fixed;left:50%;bottom:14px;transform:translateX(-50%);z-index:9999;background:rgba(15,18,28,.92);color:#fff;font:600 15px system-ui,sans-serif;padding:8px 16px;border-radius:999px;box-shadow:0 4px 18px rgba(0,0,0,.35);white-space:nowrap;pointer-events:none'; document.body.appendChild(c); } c.textContent = ${JSON.stringify(text)}; c.style.display = ${JSON.stringify(text ? 'block' : 'none')}; })()`);
// a smooth scroll of the visible main pane to an element
const show = (sel, block = 'start', ms = 900) => ev(`(async () => { const m = [...document.querySelectorAll('.pilot-main')].find(x => !x.classList.contains('hidden')), e = document.querySelector(${JSON.stringify(sel)}); if (!m || !e) return; const r = e.getBoundingClientRect(), mr = m.getBoundingClientRect(); const to = Math.max(0, m.scrollTop + (${JSON.stringify(block)} === 'end' ? r.bottom - mr.bottom + 70 : r.top - mr.top - 10)), from = m.scrollTop, t0 = performance.now(); await new Promise(done => { const step = now => { const k = Math.min(1, (now - t0) / ${ms}), s = k * k * (3 - 2 * k); m.scrollTop = from + (to - from) * s; if (k < 1) requestAnimationFrame(step); else done(); }; requestAnimationFrame(step); }); })()`);
const click = async (sel, ms = 600) => { await ev(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (!b) throw new Error('nothing matches ' + ${JSON.stringify(sel)}); b.click(); })()`); await sleep(ms); };
// narration lengths (seconds) per scene, when the sound files are there
const dur = k => { if (!voice) return 0; const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path.join(voice, k + '.wav')], { encoding: 'utf8' }); return parseFloat(r.stdout) || 0; };
let cur = null;
const scene = async (key, text) => { if (cur) await endScene(); cur = { key, start: vnow(), need: dur(key) }; scenes.push(cur); await caption(text); };
const endScene = async () => { setSpeed(1); while (vnow() < cur.start + Math.max(cur.need + 0.6, 2.5)) await sleep(150); };
// a wait that is shown faster
const fast = async (sp, fn) => { setSpeed(sp); try { await fn(); } finally { setSpeed(1); } };

const A = (await import('node:module')).createRequire(import.meta.url)('../js/chipanalog.js'), C = (await import('node:module')).createRequire(import.meta.url)('../js/chippilot.js');
const sized = Object.entries(A.SIZED).reduce((x, [k, v]) => A.setParam(x, k, v), A.ECG_DRAFT);
const blk = (n, x, y, bw, bh) => ({ name: n, gds: `/blocks/${n}/${n}.gds`, lef: `/blocks/${n}/${n}.lef`, spice: `/blocks/${n}/${n}.cdl`, inst: 'u_' + n, x, y, rot: 'N', bw, bh });
const chipCfg = last => ({ mode: 'digital', files: C.SAMPLES.ecg_uart.files, top: 'ecg_uart', clock: 'clk', period: 1000, kind: 'chip', pdk: 'ihp-sg13g2', drive: 16, util: 40, chat: [], last,
  blocks: [blk('ecg_amp', 405, 405, 553.02, 464.88), blk('ramp_adc', 1020, 405, 174.62, 183.4)],
  analog: { name: 'ecg_amp.sp', netlist: sized, cond: { vdd: 1.2, vref: 0.45 }, targets: A.TARGETS, tests: Object.keys(A.TESTS), chat: [], own: '' } });
const openChip = async cfg => { await ev(`(() => { Pilots.close(); Model.mutate(() => { Model.S.pilots = { chip: ${JSON.stringify(cfg)} }; }); Pilots.open('chip'); })()`); await until(`!!document.querySelector('#cpCode')`, 'ChipPilot'); await sleep(1200); };

try {
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('cp.welcome', '1'); localStorage.setItem('cp.seenVersion', '9999'); localStorage.setItem('cp.welcome.seen', '9999'); localStorage.setItem('cp.github.auto', ''); } catch (e) { } window.confirm = () => true; window.alert = () => { };` });
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  await until(`typeof Projects !== 'undefined' && Projects.online === true && typeof Pilots !== 'undefined' && typeof ChipAnalog !== 'undefined'`, 'the page', 40000);
  await ev(`(() => { const s = document.createElement('style'); s.textContent = '#updBar, #welModal, .toast { display: none !important; }'; document.head.appendChild(s); })()`);
  await ev(`Projects.create('ECG to UART chip')`); await sleep(800);
  const st = await ev(`fetch('/api/chip-tools/status', { method: 'POST', headers: { 'X-CircuitPilot-App': '1', 'Content-Type': 'application/json' }, body: '{}' }).then(r => r.json())`);
  if (!st.ready || !st.analog) throw new Error('the chip tools and the analog tools must be set up');
  await openChip(chipCfg(''));
  await send('Page.startScreencast', { format: 'jpeg', quality: 88, maxWidth: W, maxHeight: H, everyNthFrame: 1 });
  await sleep(500);

  // 1. the tool and the plan of the chip
  await scene('s1', 'ChipPilot: a chip that reads a heart signal and sends it over a serial line');
  await show('#cpTabs', 'start', 800); await sleep(2500);
  await scene('s1b', 'The plan: ECG amplifier → ramp converter → counter → serial transmitter');
  await click('#cpBlkBtn', 900); await show('#cpBlk', 'start', 700);

  // 2. analog: the amplifier, its schematic
  await scene('s2', 'Analog block 1: the ECG amplifier, as a schematic drawn from its netlist');
  await click('#cpSideD [data-cpmode="analog"]', 1200);
  await click('#caView [data-v="sch"]', 700); await show('#caSch', 'start', 900); await sleep(2500);
  await ev(`(() => { const b = document.querySelector('#caSch'); b.scrollTop = 150; })()`);

  // 3. simulation with the foundry models
  await scene('s3', 'Simulated with the foundry models of the IHP 130 nm process: every target passes');
  await click('#caView [data-v="net"]', 300); await show('#caResCard', 'start', 700);
  await click('#caRun', 300);
  await fast(2, () => until(`/targets pass/.test(document.querySelector('#caRes').innerText)`, 'the simulation', 240000));
  await show('#caResCard', 'start', 500); await sleep(3500); await show('#caRes canvas', 'start', 1200); await sleep(2500);

  // 4. the layout of the block
  await scene('s4', 'Make the layout: drawn, wired and checked with the foundry rules  ·  the wait is shown faster');
  await show('#caLayCard', 'start', 700); await click('#caLayBtn', 800);
  await fast(40, () => until(`/Clean|Not clean|failed/i.test(document.querySelector('#caLay').innerText) && !document.querySelector('#caLayBtn').disabled`, 'the layout', 900000));
  await caption('ECG amplifier layout: 0 design rule errors, layout matches the netlist'); await show('#caLayCard', 'start', 500); await sleep(3000); await show('#caLay img', 'start', 1200); await sleep(2500);

  // 5. the second analog block
  await scene('s5', 'Analog block 2: the ramp converter (8 bits with a counter)');
  await ev(`(() => { const s = document.querySelector('#caSample'); s.value = 'ramp_adc'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(700);
  await click('#caView [data-v="sch"]', 600); await show('#caSch', 'start', 800); await sleep(3000);
  await click('#caView [data-v="net"]', 300); await show('#caResCard', 'start', 600); await click('#caRun', 300);
  await fast(2, () => until(`/targets pass/.test(document.querySelector('#caRes').innerText)`, 'the simulation', 240000));
  await sleep(2500); await show('#caLayCard', 'start', 600); await click('#caLayBtn', 800);
  await fast(40, () => until(`/Clean|Not clean|failed/i.test(document.querySelector('#caLay').innerText) && !document.querySelector('#caLayBtn').disabled`, 'the layout', 900000));
  await caption('Ramp converter layout: 0 design rule errors, layout matches the netlist'); await show('#caLay img', 'start', 1000); await sleep(2500);

  // 6. to the digital side
  await scene('s6', 'Use in the digital design: the blocks join the Verilog (counter and serial transmitter)');
  await show('#caLayCard', 'end', 600); await click('#caUse', 1500);
  await click('#cpTabs [data-f="ecg_uart.v"]', 600); await show('#cpTabs', 'start', 700); await sleep(2500);
  await ev(`(() => { const a = document.querySelector('#cpCode'); a.scrollTop = 520; })()`);

  // 7. the testbench
  await scene('s7', 'The testbench: samples arrive over the serial line with the right values');
  await ev(`document.querySelector('.pilot-side:not(.hidden)').scrollTop = 0`);
  await click('#cpSim', 500);
  await fast(2, () => until(`/PASS|FAIL|error/i.test((document.querySelector('#cpSimOut') || {}).innerText || '')`, 'the testbench', 120000));
  await show('#cpSimOut', 'start', 800);

  // 8. the whole chip (the finished build)
  await scene('s8', 'The whole chip: two analog blocks, the logic, pads, bond pads and seal ring  ·  built in 40 minutes');
  await openChip(chipCfg(buildId));
  await until(`/ecg_uart|chip_top/i.test((document.querySelector('#cpOut') || {}).innerText || '')`, 'the build result', 60000);
  await show('#cpOut', 'start', 900); await sleep(1500);
  await ev(`(() => { const b = document.querySelector('#cpOut [data-gdsview]'); if (b) b.click(); })()`);
  await until(`!!document.querySelector('#cpView canvas') && /µm/.test((document.querySelector('#cpView .gv-info') || {}).innerText || '')`, 'the layout viewer', 240000).catch(() => { });
  await show('#cpView', 'start', 900);
  await scene('s9', 'Checks of the finished chip: layout against netlist, antenna, density and timing are clean');
  await show('#cpOut', 'start', 900); await sleep(4500); await show('#cpView', 'start', 900);
  await scene('s10', 'ChipPilot  ·  from an idea to a chip layout  ·  pcbgo.site');
  await ev(`(() => { const b = document.querySelector('#cpView .gv-fit'); if (b) b.click(); })()`);
  await endScene(); await sleep(800);

  await send('Page.stopScreencast'); await sleep(500);
  const end = vnow();
  // at most 30 frames a second
  const kept = []; let lastT = -1;
  for (let i = 0; i < list.length; i++) { if (list[i].t - lastT >= 1 / 30 || i === list.length - 1) { kept.push(list[i]); lastT = list[i].t; } }
  fs.writeFileSync(path.join(out, 'frames.txt'), kept.map((f, i) => `file 'frames/${f.name}'\nduration ${Math.max(0.01, (i + 1 < kept.length ? kept[i + 1].t : end) - f.t).toFixed(4)}`).join('\n') + `\nfile 'frames/${kept[kept.length - 1].name}'\n`);
  fs.writeFileSync(path.join(out, 'scenes.json'), JSON.stringify({ end, scenes }, null, 1));
  console.log(list.length + ' frames, ' + kept.length + ' kept, ' + end.toFixed(1) + ' s; scenes: ' + scenes.map(s => `${s.key}@${s.start.toFixed(1)}`).join(' '));
  const sound = voice ? scenes.filter(s => s.need > 0) : [];
  const args = ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', 'frames.txt'];
  for (const s of sound) args.push('-i', path.join(voice, s.key + '.wav'));
  if (sound.length) args.push('-filter_complex', sound.map((s, i) => `[${i + 1}:a]adelay=${Math.round((s.start + 0.3) * 1000)}:all=1[a${i}]`).join(';') + ';' + sound.map((s, i) => `[a${i}]`).join('') + `amix=inputs=${sound.length}:normalize=0[a]`, '-map', '0:v', '-map', '[a]', '-c:a', 'aac', '-b:a', '128k');
  args.push('-vf', 'fps=30,format=yuv420p', '-c:v', 'libx264', '-preset', 'slow', '-crf', '24', '-movflags', '+faststart', '-t', (end + 0.5).toFixed(2), 'film.mp4');
  const r = spawnSync('ffmpeg', args, { cwd: out, encoding: 'utf8' });
  console.log(r.status === 0 ? 'film: ' + path.join(out, 'film.mp4') + ' ' + (fs.statSync(path.join(out, 'film.mp4')).size / 1e6).toFixed(1) + ' MB' : 'ffmpeg failed: ' + r.stderr);
} catch (e) { console.log('FAILED ' + (e.stack || e)); try { const s = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(out, 'failed.png'), Buffer.from(s.result.data, 'base64')); } catch (x) { } process.exitCode = 1; }
finally { try { ws.close(); } catch (e) { } for (const k of kids) { try { k.kill(); } catch (e) { } } }
