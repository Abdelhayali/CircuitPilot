// Records the film of the HBC ECG chip: the three receiver blocks (request, simulation, layout), the logic, the full chip.
// The page is the real one; simulations and block layouts run for real (the waiting is shown faster). The full-chip
// build (some 40 minutes) is not run here: the film shows the result of a finished build in the data folder.
//   node tools/record_hbc_film.mjs <out folder> <data folder with the blocks and the build> <build id> [narration folder] [--part=a|b]
//   → <out>/frames/*.jpg, <out>/frames.txt, <out>/scenes.json, <out>/film.mp4 (with the narration when given)
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const out = path.resolve(process.argv[2] || 'ecg-film'), data = path.resolve(process.argv[3] || 'data'), buildId = process.argv[4] || '', voice = process.argv[5] ? path.resolve(process.argv[5]) : '';
const frames = path.join(out, 'frames'), PART = (process.argv.find(a => a.startsWith('--part=')) || '').slice(7);     // a: up to the testbench, b: the finished chip, nothing: all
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
const HB = JSON.parse(fs.readFileSync(process.env.HBC_DESIGN, 'utf8'));
const stub = (n, ports) => `(* blackbox *)\nmodule ${n} (${ports});\nendmodule\n`;
const tx = [blk('ecg_amp', 405, 405, 553.02, 464.88), blk('ramp_adc', 1020, 405, 174.62, 183.4)];
// at the start the two transmitter blocks of the ECG-to-UART chip are there; the receiver blocks are designed in the film
const emptyCfg = () => ({ mode: 'analog', files: { 'design.v': '// Describe your chip in the chat above.\n', 'ecg_amp_block.v': stub('ecg_amp', 'inout wire inp, inout wire inn, inout wire out, inout wire vdd, inout wire vss, inout wire vref, inout wire ibias'), 'ramp_adc_block.v': stub('ramp_adc', 'inout wire vin, input wire rst, output wire cmp, inout wire vdd, inout wire vss, inout wire ibias') },
  top: '', clock: '', period: 1000, kind: 'core', pdk: 'ihp-sg13g2', drive: 16, util: 40, chat: [], last: '', blocks: tx,
  analog: { name: 'design.sp', netlist: '* Describe the circuit in the chat above.\n', cond: { vdd: 1.2 }, targets: A.TARGETS, tests: Object.keys(A.TESTS), chat: [], own: '' } });
const chipCfg = last => ({ mode: 'digital', files: HB.files, top: 'hbc_ecg', clock: 'clk', period: 1000, kind: 'chip', pdk: 'ihp-sg13g2', drive: 16, util: 40, chat: [], last, blocks: HB.blocks, extra: JSON.stringify({ RSZ_DONT_TOUCH_RX: '.*u_osc\\.s\\[.*|.*u_osc\\.stage.*|.*u_osc\\.u_out.*' }),
  analog: { name: 'comp.sp', netlist: A.TEMPLATES.comp.netlist, cond: { vdd: 1.2 }, targets: A.TEMPLATES.comp.targets, tests: [], chat: [], own: A.TEMPLATES.comp.own } });
const openChip = async cfg => { await ev(`(() => { Pilots.close(); Model.mutate(() => { Model.S.pilots = { chip: ${JSON.stringify(cfg)} }; }); Pilots.open('chip'); })()`); await until(`!!document.querySelector('#cpCode')`, 'ChipPilot'); await sleep(1200); };

try {
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('cp.welcome', '1'); localStorage.setItem('cp.seenVersion', '9999'); localStorage.setItem('cp.welcome.seen', '9999'); localStorage.setItem('cp.github.auto', ''); } catch (e) { } window.confirm = () => true; window.alert = () => { };` });
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  await until(`typeof Projects !== 'undefined' && Projects.online === true && typeof Pilots !== 'undefined' && typeof ChipAnalog !== 'undefined'`, 'the page', 40000);
  await ev(`(() => { const s = document.createElement('style'); s.textContent = '#updBar, #welModal, .toast { display: none !important; }'; document.head.appendChild(s); })()`);
  await ev(`Projects.create('HBC ECG chip')`); await sleep(800);
  const st = await ev(`fetch('/api/chip-tools/status', { method: 'POST', headers: { 'X-CircuitPilot-App': '1', 'Content-Type': 'application/json' }, body: '{}' }).then(r => r.json())`);
  if (!st.ready || !st.analog) throw new Error('the chip tools and the analog tools must be set up');
  await openChip(PART === 'b' ? chipCfg('') : emptyCfg());
  await send('Page.startScreencast', { format: 'jpeg', quality: 88, maxWidth: W, maxHeight: H, everyNthFrame: 1 });
  await sleep(500);

  if (PART !== 'b') {
  // The assistant's answers were prepared for this film (the recording browser has no AI key); everything the tool
  // does with them is real: the simulations, the layouts with DRC and LVS, the Verilog simulation.
  const script = (replies, gated) => ev(`(() => { window.__ai = 0; window.__go = []; window.__open = ${gated ? 0 : 99}; const replies = ${JSON.stringify(replies)}; AI.modelReady = () => true; AI.currentModel = () => ({ label: 'assistant' }); AI.complete = async () => { const n = window.__ai++; await new Promise(r => { window.__go[n] = r; if (window.__open > n) r(); }); await new Promise(r => setTimeout(r, 1300)); return replies[Math.min(n, replies.length - 1)]; }; window.__release = k => { window.__open = k; for (let i = 0; i < k; i++) if (window.__go[i]) window.__go[i](); }; })()`);
  const type = async (sel, text) => { for (let k = 5; k <= text.length; k += 5) { await ev(`document.querySelector(${JSON.stringify(sel)}).value = ${JSON.stringify(text.slice(0, k))}`); await sleep(40); } await ev(`document.querySelector(${JSON.stringify(sel)}).value = ${JSON.stringify(text)}`); await sleep(600); };
  const layoutDone = `/Clean|Not clean|failed/i.test(document.querySelector('#caLay').innerText) && !document.querySelector('#caLayBtn').disabled`;
  const chatEnd = q => ev(`(() => { const c = document.querySelector(${JSON.stringify(q)}); c.scrollTop = c.scrollHeight; })()`);

  // 0. what this chip is: a title card over the page
  await ev(`(() => { const d = document.createElement('div'); d.id = 'filmIntro'; d.style.cssText = 'position:fixed;inset:0;z-index:9998;background:linear-gradient(135deg,#0f1424,#1c2550);color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;font-family:system-ui,sans-serif;text-align:center';
    d.innerHTML = '<div style="font-size:54px;font-weight:800;letter-spacing:-1px">HBC ECG chip</div><div style="font-size:22px;opacity:.85;margin-top:10px">A heart signal sent through the body: transmitter and receiver on one chip</div>'
      + '<div style="display:flex;gap:14px;margin-top:40px">' + ['ECG amplifier', 'Ramp ADC', 'Receiver amplifier', 'Envelope detector', 'Comparator'].map(t => '<div style="background:rgba(255,140,60,.16);border:1px solid rgba(255,160,90,.5);border-radius:12px;padding:12px 16px;font-size:16px;font-weight:700">' + t + '<br><span style="font-size:12px;font-weight:400;opacity:.8">analog</span></div>').join('')
      + '<div style="background:rgba(90,140,255,.18);border:1px solid rgba(120,160,255,.55);border-radius:12px;padding:12px 16px;font-size:16px;font-weight:700">Framing · carrier · UART<br><span style="font-size:12px;font-weight:400;opacity:.8">logic</span></div></div>'
      + '<div style="font-size:15px;opacity:.7;margin-top:36px">Made with ChipPilot · IHP 130 nm · on one PC</div>';
    document.body.appendChild(d); })()`);
  await scene('h0', '');
  await endScene();
  await ev(`(() => { const d = document.querySelector('#filmIntro'); if (d) d.remove(); })()`);

  const T = A.TEMPLATES;
  // one analog block: the request, the answer with netlist and tests, simulation, layout, hand-over to the chip
  const block = async (key, title, ask, first, passText, word) => {
    await scene(key, title + '  (the assistant\'s answers were prepared for this film)');
    await ev(`[...document.querySelectorAll('.pilot-main')].find(x => !x.classList.contains('hidden')).scrollTop = 0`);
    await script([first, passText + '\nNEXT: layout', 'The layout is clean: no design rule errors, and it matches the netlist.\nNEXT: ask'], false);
    await type('#caAsk', ask); await click('#caSend', 400);
    await until(`${word}.test(document.querySelector('#caChat').innerText)`, 'the answer', 20000); await chatEnd('#caChat'); await sleep(1200);
    await click('#caView [data-v="sch"]', 600); await show('#caSch', 'start', 800); await sleep(2800);
    await click('#caView [data-v="net"]', 300); await show('#caResCard', 'start', 600);
    await fast(2, () => until(`/All targets pass/.test(document.querySelector('#caRes').innerText)`, 'the simulation', 240000));
    await sleep(3000); await show('#caLayCard', 'start', 600);
    await fast(40, async () => { await until(`/Drawing the layout/.test(document.querySelector('#caLay').innerText)`, 'the layout to start', 60000); await until(layoutDone, 'the layout', 900000); });
    await caption(title.replace(/:.*$/, '') + ': simulated, layout drawn, 0 design rule errors, layout matches the netlist'); await show('#caLay img', 'start', 1000); await sleep(2800);
    await until(`document.querySelector('#caStop').classList.contains('hidden')`, 'the assistant to finish', 60000);
    await show('#caLayCard', 'end', 600); await click('#caUse', 1500);
    await click('#cpSideD [data-cpmode="analog"]', 1000);
  };
  await block('h1', 'Receiver block 1 · the amplifier for the 21 MHz carrier', 'Design a receiver amplifier for a 21 MHz body-channel carrier: at least 40 dB, 1.2 V, under 150 µA.',
    'Two self-biased inverter stages, coupled with capacitors. Each stage sets its own DC point through a resistor, so no bias circuit is needed.\n=== FILE: rx_amp.sp ===\n' + T.rx_amp.netlist + '=== END ===\nTESTS: op, ac, noise\nSET: vdd = 1.2\nSET: f1 = 1e6\nSET: f2 = 4e7\nSET: fmid = 21e6\nTARGET: gain_db min 40\nTARGET: f_hp max 5e6\nTARGET: f_lp min 4e7\nTARGET: noise_uv max 80\nTARGET: idd_ua max 150\nNEXT: simulate',
    'It passes: 48 dB at 21 MHz, a band from 3 to 73 MHz, 83 µA. I draw the layout.', '/self-biased inverter/');
  await block('h2', 'Receiver block 2 · the envelope detector', 'Now an envelope detector for the keyed 21 MHz carrier, with a baseline output for the comparator, a few µA.',
    'A source follower that follows the peaks of the carrier, and a second one without a signal as the baseline. Its own test keys a 100 mV carrier on and off.\n=== FILE: env_det.sp ===\n' + T.env_det.netlist + '=== END ===\nTESTS: none\n' + T.env_det.own + '\nTARGET: env_mv min 25\nTARGET: ripple_mv max 25\nTARGET: rise_us max 1\nTARGET: idd_ua max 6\nNEXT: simulate',
    'It passes: 40 mV of envelope for a 100 mV carrier, a rise time of 0.06 µs, 3.3 µA. I draw the layout.', '/source follower/');
  await block('h3', 'Receiver block 3 · the comparator', 'And a comparator with about 15 mV of hysteresis that turns the envelope into logic levels, under 10 µA.',
    'A PMOS input pair with cross-coupled loads for the hysteresis, a second stage and an output inverter. Two tests: the trip points on a slow ramp, and the delay on a step.\n=== FILE: comp.sp ===\n' + T.comp.netlist + '=== END ===\nTESTS: none\n' + T.comp.own + '\nTARGET: hyst_mv min 5 max 30\nTARGET: offset_mv min -5 max 5\nTARGET: delay_ns max 50\nTARGET: idd_ua max 10\nNEXT: simulate',
    'It passes: 15 mV of hysteresis, no offset, 11 ns of delay, 6.7 µA. I draw the layout.', '/cross-coupled/');

  // the whole chip: one request on the digital side
  await scene('h5', 'The whole chip: one request; the assistant writes the Verilog and a loop-back testbench');
  await click('#cpSideA [data-cpmode="digital"]', 1000);
  const V = HB.files;
  await script(['The chip. Sending: the ECG amplifier feeds the ramp converter; a counter makes 8-bit samples; each sample is framed (preamble, sync word, byte) and keys a 21 MHz carrier from a ring oscillator onto the electrode. Receiving: amplifier, envelope detector and comparator give the bits; the logic finds the frames and passes the bytes to a UART. A second UART line sets the sample rate and the bit rate. In the testbench the chip receives what it sends.\n=== FILE: hbc_ecg.v ===\n' + V['hbc_ecg.v'] + '=== END ===\n=== FILE: hbc_ecg_tb.v ===\n' + V['hbc_ecg_tb.v'] + '=== END ===\n=== DELETE: design.v ===\nTOP: hbc_ecg\nCLOCK: clk\nPERIOD: 1000\nBUILD: chip\nSETTING: RSZ_DONT_TOUCH_RX = ".*u_osc\\\\.s\\\\[.*|.*u_osc\\\\.stage.*|.*u_osc\\\\.u_out.*"\nNEXT: simulate',
    'The testbench passes: three ECG samples went out through the transmitter and came back through the receiver with the right values, and the settings were taken over UART. The full chip takes about an hour to build: press Build GDS.\nNEXT: ask'], false);
  await ev(`[...document.querySelectorAll('.pilot-main')].find(x => !x.classList.contains('hidden')).scrollTop = 0`);
  await type('#cpAsk', 'Make the HBC ECG chip: send ECG samples as frames on a 21 MHz ring-oscillator carrier, receive frames to UART, set the rates by UART.');
  await click('#cpSend', 400);
  await until(`/keys a 21 MHz carrier/.test(document.querySelector('#cpChat').innerText)`, 'the answer', 20000); await chatEnd('#cpChat'); await sleep(1500);
  await click('#cpTabs [data-f="hbc_ecg.v"]', 500); await show('#cpTabs', 'start', 700); await sleep(2000);
  await scene('h5b', 'The plan of the chip, drawn from the Verilog: five analog blocks and the logic');
  await click('#cpBlkBtn', 900); await show('#cpBlk', 'start', 700); await sleep(2500);
  await ev(`(async () => { const b = document.querySelector('#cpBlk'), to = b.scrollWidth - b.clientWidth, t0 = performance.now(); await new Promise(done => { const step = now => { const k = Math.min(1, (now - t0) / 4500); b.scrollLeft = to * k; if (k < 1) requestAnimationFrame(step); else done(); }; requestAnimationFrame(step); }); })()`);
  await scene('h6', 'The testbench: the chip receives what it sends, with the right values');
  await fast(4, () => until(`/PASS|FAIL|error/i.test((document.querySelector('#cpSimOut') || {}).innerText || '')`, 'the testbench', 200000));
  await show('#cpSimOut', 'start', 800); await sleep(2500);
  await until(`document.querySelector('#cpStop').classList.contains('hidden')`, 'the assistant to finish', 60000); await show('#cpChatCard', 'start', 700); await chatEnd('#cpChat');
  }
  if (PART !== 'a') {
  // 8. the whole chip (the finished build)
  await scene('h7', 'The whole chip: five analog blocks, the logic, pads, bond pads and seal ring');
  await openChip(chipCfg(buildId));
  await until(`/hbc_ecg|chip_top/i.test((document.querySelector('#cpOut') || {}).innerText || '')`, 'the build result', 60000);
  await show('#cpOut', 'start', 900); await sleep(1500);
  await ev(`(() => { const b = document.querySelector('#cpOut [data-gdsview]'); if (b) b.click(); })()`);
  await until(`!!document.querySelector('#cpView canvas') && /µm/.test((document.querySelector('#cpView .gv-info') || {}).innerText || '')`, 'the layout viewer', 240000).catch(() => { });
  await show('#cpView', 'start', 900);
  await scene('h8', 'Checks: layout against netlist, density, timing clean  ·  still open: 18 antenna flags in two analog blocks, 12 flags in the foundry’s pad cell');
  await show('#cpOut', 'start', 900); await sleep(4500); await show('#cpView', 'start', 900);
  await scene('h9', 'HBC ECG chip  ·  made with ChipPilot');
  await ev(`(() => { const b = document.querySelector('#cpView .gv-fit'); if (b) b.click(); })()`);
  }
  await endScene(); await sleep(800);

  await send('Page.stopScreencast'); await sleep(500);
  // the film starts at its first picture
  const t0 = list.length ? list[0].t : 0, end = vnow() - t0;
  for (const f of list) f.t -= t0;
  for (const sc of scenes) sc.start -= t0;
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
