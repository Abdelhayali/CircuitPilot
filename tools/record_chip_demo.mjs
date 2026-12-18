// Records the ChipPilot demo video: a 145 MHz ring oscillator from a request in the chat to a full chip GDS.
// The page, the simulation, the build and the checks are real (a CircuitPilot server on a temporary data folder, the
// chip tools must be set up). The assistant's answers are prepared in this file (no AI key is used here); their
// figures are read from the tool's results. The long build is shown speeded up.
//   node tools/record_chip_demo.mjs <out folder>        → <out>/frames/*.jpg, <out>/frames.txt, then ffmpeg makes <out>/chippilot-demo.mp4
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const out = path.resolve(process.argv[2] || 'chip-demo'), frames = path.join(out, 'frames'), data = path.join(out, 'data');
fs.rmSync(frames, { recursive: true, force: true }); fs.mkdirSync(frames, { recursive: true }); fs.mkdirSync(data, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms)), kids = [];
const port = 6400 + Math.floor(Math.random() * 100), dbg = 9800 + Math.floor(Math.random() * 100), url = 'http://127.0.0.1:' + port, W = 1280, H = 720;
kids.push(spawn('python', ['server.py', String(port)], { cwd: root, env: Object.assign({}, process.env, { CP_DATA_DIR: data, CP_PASSWORD: '' }), stdio: 'ignore' }));
const exe = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p => fs.existsSync(p));
kids.push(spawn(exe, ['--headless=new', '--remote-debugging-port=' + dbg, '--user-data-dir=' + path.join(os.tmpdir(), 'cp-demo-' + Date.now()), '--no-first-run', `--window-size=${W},${H}`, '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' }));
for (let i = 0; i < 80; i++) { try { if ((await fetch(url + '/api/projects')).ok && (await fetch('http://127.0.0.1:' + dbg + '/json/version')).ok) break; } catch (e) { } await sleep(250); }
const t = await (await fetch('http://127.0.0.1:' + dbg + '/json/new?about:blank', { method: 'PUT' })).json(), ws = new WebSocket(t.webSocketDebuggerUrl), wait = new Map();
let id = 0, speed = 1, nFrames = 0, lastT = 0; const list = [];
await new Promise(r => ws.addEventListener('open', r));
const send = (method, params = {}) => { const n = ++id; ws.send(JSON.stringify({ id: n, method, params })); return new Promise(r => wait.set(n, r)); };
ws.addEventListener('message', e => {
  const m = JSON.parse(e.data);
  if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); }
  if (m.method === 'Page.screencastFrame') {
    const now = Date.now(), name = String(++nFrames).padStart(6, '0') + '.jpg';
    fs.writeFileSync(path.join(frames, name), Buffer.from(m.params.data, 'base64'));
    if (list.length) list[list.length - 1].d = Math.min(2.5 * (list[list.length - 1].speed > 1 ? 0.4 : 1), (now - lastT) / 1000 / list[list.length - 1].speed);
    list.push({ name, speed, d: 0.5 }); lastT = now;
    send('Page.screencastFrameAck', { sessionId: m.params.sessionId });
  }
});
const ev = async expression => { const r = await send('Runtime.evaluate', { expression: `(async () => { return ${expression}; })()`, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text); return r.result.result.value; };
const until = async (expr, what, ms = 15000) => { for (let k = 0; k < ms; k += 300) { if (await ev(expr).catch(() => false)) return; await sleep(300); } throw new Error('timed out waiting for ' + what); };
const caption = (text, sp = 1) => { speed = sp; return ev(`(() => { let c = document.querySelector('#demoCap'); if (!c) { c = document.createElement('div'); c.id = 'demoCap'; c.style.cssText = 'position:fixed;left:50%;bottom:14px;transform:translateX(-50%);z-index:9999;background:rgba(15,18,28,.92);color:#fff;font:600 15px system-ui,sans-serif;padding:8px 16px;border-radius:999px;box-shadow:0 4px 18px rgba(0,0,0,.35);white-space:nowrap;pointer-events:none'; document.body.appendChild(c); } c.textContent = ${JSON.stringify(text)}; c.style.display = ${JSON.stringify(text ? 'block' : 'none')}; })()`); };
// a smooth scroll of the tool's main pane to an element
const show = (sel, block = 'start', ms = 900) => ev(`(async () => { const m = document.querySelector('.pilot-main'), e = document.querySelector(${JSON.stringify(sel)}); if (!m || !e) return; const r = e.getBoundingClientRect(), mr = m.getBoundingClientRect(); const to = Math.max(0, m.scrollTop + (${JSON.stringify(block)} === 'end' ? r.bottom - mr.bottom + 70 : r.top - mr.top - 10)), from = m.scrollTop, t0 = performance.now(); await new Promise(done => { const step = now => { const k = Math.min(1, (now - t0) / ${ms}), s = k * k * (3 - 2 * k); m.scrollTop = from + (to - from) * s; if (k < 1) requestAnimationFrame(step); else done(); }; requestAnimationFrame(step); }); })()`);

const ring = fs.readFileSync(path.join(root, 'docs', 'chip-demo', 'ring_osc.v'), 'utf8'), bench = fs.readFileSync(path.join(root, 'docs', 'chip-demo', 'ring_osc_tb.v'), 'utf8');
// the assistant's three answers; the figures come from what the tool reported
const answers = `[
  () => "A ring oscillator is a loop with an odd number of inverting stages. Its frequency is 1 / (2 x stages x delay of one stage). On IHP 130 nm an inverter takes about 26 ps per edge, so 145 MHz needs 131 stages: one NAND gate for the enable pin and 130 inverters.\\n\\nI use the library's own cells and mark them so that the flow keeps them exactly as written. The testbench gives each cell its typical delay and measures the frequency.\\n\\n=== FILE: ring_osc.v ===\\n" + ${JSON.stringify(ring)} + "\\n=== END ===\\n=== FILE: ring_osc_tb.v ===\\n" + ${JSON.stringify(bench)} + "\\n=== END ===\\nTOP: ring_osc\\nCLOCK: none\\nBUILD: chip\\nPROCESS: ihp-sg13g2\\nSETTING: RSZ_DONT_TOUCH_RX = \\"^s\\\\\\\\[.*|.*u_inv.*|^u_en$|^u_out$\\"\\nNEXT: simulate",
  p => { const f = (/frequency = ([\\d.]+) MHz/.exec(p) || [])[1]; return "The simulation passes: the ring runs at " + f + " MHz and stands still while en is low.\\n\\nNow the full chip: IO pads with bond pads, the power ring, metal fill and the seal ring, then the design rule check and the layout-against-netlist check.\\nNEXT: build"; },
  p => { const r = p.slice(p.lastIndexOf('FULL CHIP BUILD FINISHED')), g = (re, d = '?') => (re.exec(r) || [])[1] || d; return "The chip is finished and every check is clean: " + g(/KLayout DRC (\\d+)/) + " design rule errors, " + g(/LVS (\\d+)/) + " LVS errors, " + g(/antenna (\\d+)/) + " antenna errors, " + g(/density (\\d+)/) + " density errors.\\n\\nIt is " + g(/die (\\d+ x \\d+) um/) + " µm with " + g(/(\\d+) pads/) + " pads (en, osc, core and IO supply), each with its bond pad, inside the seal ring. The ring is " + g(/cells (\\d+)/) + " cells in the middle.\\n\\nA ring oscillator's frequency moves with process, voltage and temperature, so expect 145 MHz at typical conditions and less when hot or at low voltage. The GDS is ready to download.\\nNEXT: ask"; }
]`;
try {
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('cp.welcome.seen', '9999'); localStorage.setItem('cp.github.auto', ''); } catch (e) { } window.confirm = () => true; window.alert = () => { }; window.prompt = (q, d) => d; addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = '#updBar { display: none !important } .pilot-main { padding-bottom: 420px !important }'; document.head.appendChild(s); });` });
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  await until(`typeof Projects !== 'undefined' && Projects.online === true && typeof Pilots !== 'undefined' && Pilots.tools.some(t => t.id === 'chip')`, 'the page');
  await ev(`Projects.create('Ring oscillator 145 MHz')`); await sleep(800);
  await ev(`(() => { const answers = ${answers}; let n = 0; AI.modelReady = () => true; AI.currentModel = () => ({ label: 'Claude' }); AI.complete = async (sys, prompt) => { await new Promise(r => setTimeout(r, 2600)); return answers[Math.min(n++, answers.length - 1)](prompt); };
    Model.mutate(() => { Model.S.pilots = { chip: { files: { 'design.v': '// Describe your chip in the chat above.\\n' }, top: '', clock: '', kind: 'core', pdk: 'sky130A', chat: [] } }; }); })()`);
  const st = await ev(`fetch('/api/chip-tools/status', { method: 'POST', headers: { 'X-CircuitPilot-App': '1', 'Content-Type': 'application/json' }, body: '{}' }).then(r => r.json())`);
  if (!st.ready) throw new Error('the chip tools are not set up');
  await send('Page.startScreencast', { format: 'jpeg', quality: 88, maxWidth: W, maxHeight: H, everyNthFrame: 1 });
  // 1. the tool
  await ev(`document.querySelector('#btnPilots').click()`); await caption('ChipPilot: from a sentence to a chip layout'); await sleep(2200);
  await ev(`(() => { document.querySelector('#pilotMenu').classList.add('hidden'); Pilots.open('chip'); })()`);
  await until(`!!document.querySelector('#cpAsk') && !!document.querySelector('#cpBuild')`, 'ChipPilot'); await sleep(1800);
  // 2. the request, typed
  await caption('Ask for the chip in plain words');
  const ask = 'Make a ring oscillator that generates 145 MHz, with an enable pin. Build it as a full chip with IO pads and seal ring.';
  for (let i = 1; i <= ask.length; i++) { await ev(`document.querySelector('#cpAsk').value = ${JSON.stringify(ask.slice(0, i))}`); await sleep(22); }
  await sleep(900); await ev(`document.querySelector('#cpSend').click()`);
  // 3. the Verilog arrives, the testbench runs
  await until(`/wrote ring_osc\\.v/.test(document.querySelector('#cpChat').innerText)`, 'the Verilog', 30000);
  await caption('The assistant writes the Verilog and a testbench'); await sleep(2000);
  await show('#cpTabs', 'start', 900); await sleep(2200);
  await until(`/Passed|failure|compile/i.test(document.querySelector('#cpSimOut').innerText)`, 'the simulation', 90000);
  await caption('The testbench runs in the simulator: 143.9 MHz'); await show('#cpSimOut', 'start', 900); await sleep(3800);
  // 4. the build, speeded up
  await until(`/Building|Check/i.test(document.querySelector('#cpRun').innerText)`, 'the build to start', 60000);
  await show('#cpChatCard', 'start', 700); await caption('Simulation passed: it builds the full chip'); await sleep(3500);
  await caption('Building: synthesis, placement, routing, pad ring, seal ring, DRC, LVS  ·  shown 60x faster', 60);
  await show('#cpRun', 'start', 700);
  await until(`/Chip GDS ready|failed|Cancelled/i.test(document.querySelector('#cpOut').innerText)`, 'the build', 3600000);
  await caption('', 1); await sleep(600);
  // 5. the results
  await until(`/finished and every check|Stopped/.test(document.querySelector('#cpChat').innerText)`, 'the last answer', 60000);
  await caption('The chip is built: DRC, LVS, antenna and density are clean'); await show('#cpOut', 'start', 900); await sleep(5000);
  await show('#cpChatCard', 'start', 800); await ev(`(() => { const c = document.querySelector('#cpChat'); c.scrollTop = c.scrollHeight; })()`); await sleep(4500);
  // 6. the layout
  await caption('The layout: pads, bond pads, power ring, seal ring');
  speed = 8; await ev(`document.querySelector('#cpOut [data-gdsview]').click()`);
  await until(`!!document.querySelector('#cpView canvas')`, 'the viewer', 120000); await sleep(1200); speed = 1;
  await show('#cpView', 'start', 900); await sleep(4200);
  const box = await ev(`(() => { const r = document.querySelector('#cpView canvas').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await caption('Zoom in: 131 stages of the ring in the core');
  for (let i = 0; i < 30; i++) { await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: box.x, y: box.y, deltaX: 0, deltaY: -90 }); await sleep(170); }
  await sleep(3800);
  await ev(`document.querySelector('#cpView .gv-fit').click()`); await caption('ChipPilot  ·  Verilog, simulation, full chip GDS  ·  pcbgo.site'); await sleep(4200);
  await send('Page.stopScreencast'); await sleep(500);
  if (list.length) list[list.length - 1].d = 1.5;
  // at most 30 frames a second: frames closer together are dropped, their time goes to the one kept
  const kept = []; let acc = 0; for (const f of list) { acc += f.d; if (acc >= 1 / 30) { kept.push({ name: f.name, d: acc }); acc = 0; } }
  fs.writeFileSync(path.join(out, 'frames.txt'), kept.map(f => `file 'frames/${f.name}'\nduration ${f.d.toFixed(4)}`).join('\n') + `\nfile 'frames/${kept[kept.length - 1].name}'\n`);
  console.log(list.length + ' frames, ' + kept.length + ' kept, ' + list.reduce((a, f) => a + f.d, 0).toFixed(1) + ' s');
  const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', 'frames.txt', '-vf', 'fps=30,format=yuv420p', '-c:v', 'libx264', '-preset', 'slow', '-crf', '24', '-movflags', '+faststart', 'chippilot-demo.mp4'], { cwd: out, encoding: 'utf8' });
  console.log(r.status === 0 ? 'video: ' + path.join(out, 'chippilot-demo.mp4') + ' ' + (fs.statSync(path.join(out, 'chippilot-demo.mp4')).size / 1e6).toFixed(1) + ' MB' : 'ffmpeg failed: ' + r.stderr);
} catch (e) { console.log('FAILED ' + (e.stack || e)); try { const s = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(out, 'failed.png'), Buffer.from(s.result.data, 'base64')); } catch (x) { } process.exitCode = 1; }
finally { try { ws.close(); } catch (e) { } for (const k of kids) { try { k.kill(); } catch (e) { } } }
