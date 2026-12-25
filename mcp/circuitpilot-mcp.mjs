#!/usr/bin/env node
// CircuitPilot MCP server + REST API.
//
// Exposes every CircuitPilot design tool (parts database, schematic editing, ERC, custom parts,
// project knowledge, PCB generation, Gerber export) to Claude Code and other MCP clients over stdio,
// or to any tool over HTTP with --http.
//
//   claude mcp add circuitpilot -- node /path/to/mcp/circuitpilot-mcp.mjs
//   node mcp/circuitpilot-mcp.mjs --http 5174          (REST: GET /tools, POST /tools/<name>)
//
// Environment: CP_URL (default http://localhost:5173), CP_PASSWORD (else read from access-password.txt),
//              CP_PROJECT (project id or name to open at start), CP_APP_EXE (the Windows app, started when nothing
//              answers at CP_URL), CP_DATA_DIR (projects folder for a server.py started from here; default: the
//              Windows app's %LOCALAPPDATA%\CircuitPilot).
// Every tool takes `project` (id or exact name); the current project is remembered in DATA_DIR/mcp-state.json.
// Long tools (routing, placement, export) run as background jobs: they answer within ~40 s, else job_status.
// It talks to the running server.py, so projects changed here appear live in the browser.
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import http from 'node:http';
import { Worker } from 'node:worker_threads';
import { loadEngine } from './engine-vm.mjs';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = (process.env.CP_URL || 'http://localhost:5173').replace(/\/+$/, '');
let PASSWORD = process.env.CP_PASSWORD || '';
if (!PASSWORD) { try { PASSWORD = fs.readFileSync(path.join(ROOT, 'access-password.txt'), 'utf8').trim(); } catch { } }
// log to stderr and to a file (the MCP client may not keep stderr): %LOCALAPPDATA%/CircuitPilot/mcp.log or ~/.circuitpilot/mcp.log
const LOG_FILE = path.join(process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'CircuitPilot') : path.join(os.homedir(), '.circuitpilot'), 'mcp.log');
const log = (...a) => {
  console.error('[circuitpilot]', ...a);
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    if ((fs.statSync(LOG_FILE, { throwIfNoEntry: false }) || { size: 0 }).size > 4e6) fs.renameSync(LOG_FILE, LOG_FILE + '.1');
    fs.appendFileSync(LOG_FILE, new Date().toISOString() + ' [' + process.pid + '] ' + a.map(x => x instanceof Error ? x.stack : typeof x === 'string' ? x : JSON.stringify(x)).join(' ') + '\n');
  } catch { }
};
// a stray error in one job must not take the server (and every other running job) down
process.on('uncaughtException', e => log('uncaught exception (server keeps running):', e));
process.on('unhandledRejection', e => log('unhandled rejection (server keeps running):', e instanceof Error ? e : String(e)));

// ---------- load the shared engine (same code as the browser app) ----------
// (let: reloaded in place when the app's js/ files change — see reloadEngine)
let ctx = loadEngine(ROOT, log);
let { Engine, Model, Pcb, Cnc } = ctx;
// where the app keeps its projects: the Windows app's data folder (also used when this server starts server.py itself),
// and where this MCP server remembers the current project between restarts
// Same default as store.py: a projects.db next to server.py (a source checkout) wins, so a server started from here and one
// started by hand (python server.py) always open the SAME database; else the Windows app's folder.
const blockFile = n => path.join(BLOCK_DIR, n.replace(/[^\w.+-]+/g, '_') + '.json');
const readBlock = n => { try { return JSON.parse(fs.readFileSync(blockFile(String(n || '').trim()), 'utf8')); } catch { return null; } };
const APP_DATA_DIR = process.platform === 'win32' && process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'CircuitPilot') : path.join(os.homedir(), '.circuitpilot');
const BLOCK_DIR = path.join(APP_DATA_DIR, "blocks");
const DATA_DIR = process.env.CP_DATA_DIR || (fs.existsSync(path.join(ROOT, 'projects.db')) && fs.existsSync(path.join(ROOT, 'server.py')) ? ROOT : APP_DATA_DIR);
const STATE_FILE = path.join(APP_DATA_DIR, 'mcp-state.json');   // never inside the source folder
// X-CircuitPilot-Job: this server's saves pass the project lock it takes while a job runs (the app's are refused then)
const headers = Object.assign({ 'X-CircuitPilot-Job': '1' }, PASSWORD ? { authorization: 'Bearer ' + PASSWORD } : {});
let myLib = [];
const ENV = {
  base: BASE, headers, fetch,
  myLib: () => myLib,
  savePart: async def => { await api('PUT', '/api/library/' + encodeURIComponent(def.key), def); },
  ui: () => { },
  // screenshots (view_design): drawn by the CircuitPilot tab open in the browser, relayed by server.py
  render: args => renderSerial(currentId, args),   // view_design
  readGerberZip: async f => readGerberZip(f),
};
Object.assign(Engine.env, ENV);
// the files of a zip (stored or deflated), from its central directory
function unzip(buf) {
  const out = {}; let e = buf.length - 22; while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('not a zip file');
  let q = buf.readUInt32LE(e + 16); const n = buf.readUInt16LE(e + 10);
  for (let i = 0; i < n; i++) {
    const method = buf.readUInt16LE(q + 10), csize = buf.readUInt32LE(q + 20), nl = buf.readUInt16LE(q + 28), xl = buf.readUInt16LE(q + 30), cl = buf.readUInt16LE(q + 32), off = buf.readUInt32LE(q + 42), name = buf.toString('utf8', q + 46, q + 46 + nl);
    const lnl = buf.readUInt16LE(off + 26), lxl = buf.readUInt16LE(off + 28), data = buf.subarray(off + 30 + lnl + lxl, off + 30 + lnl + lxl + csize);
    if (!name.endsWith('/')) out[name] = method === 8 ? zlib.inflateRawSync(data) : Buffer.from(data);
    q += 46 + nl + xl + cl;
  }
  return out;
}
function readGerberZip(f) {
  const buf = fs.readFileSync(path.resolve(f)), files = unzip(buf), names = Object.keys(files);
  // the outline: .GKO / .GM1 / Edge_Cuts / outline; its coordinates in the file's own format (FS, MO)
  const ol = names.find(n => /\.(gko|gm1|gml)$|edge[_.-]?cuts|outline|board.?outline/i.test(n));
  let size = [0, 0];
  if (ol) {
    const t = files[ol].toString('latin1'), fs_ = t.match(/%FS[LT]?A?X(\d)(\d)Y(\d)(\d)\*%/), inch = /%MOIN\*%/.test(t), dec = fs_ ? +fs_[2] : 6, k = (inch ? 25.4 : 1) / 10 ** dec;
    const xs = [], ys = []; let x = 0, y = 0;
    for (const m of t.matchAll(/(?:X(-?\d+))?(?:Y(-?\d+))?(?:I-?\d+)?(?:J-?\d+)?D0?[123]\*/g)) { if (m[1] != null) x = +m[1] * k; if (m[2] != null) y = +m[2] * k; xs.push(x); ys.push(y); }
    if (xs.length) size = [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
  }
  const layers = Math.max(1, names.filter(n => /\.(gtl|gbl|g\d+l?|gl\d)$|[-_.](f|b|in\d+)[_.]cu\b/i.test(n)).length);
  return { data: new Uint8Array(buf), size: size.map(v => +v.toFixed(2)), layers: layers > 2 ? layers : 2, files: names };
}

// ---------- make sure the CircuitPilot app is running (Claude Desktop / Claude Code only start this MCP server) ----------
async function ping() {
  try { const r = await fetch(BASE + '/api/version', { headers, signal: AbortSignal.timeout(2500) }); return r.ok; } catch { return false; }
}
let appReady = null;
function ensureApp() {
  if (!appReady) appReady = (async () => {
    if (await ping()) return true;
    if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE)) return false;   // a remote app cannot be started from here
    const port = new URL(BASE).port || '5173';
    try {
      if (process.env.CP_APP_EXE) {   // the Windows app: CircuitPilot.exe serves the app (and opens its window when the user wants it)
        spawn(process.env.CP_APP_EXE, ['--server-only', '--port', port], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); log('started CircuitPilot.exe');
      } else {
        const args = ['server.py', port, '--allow-ports', '8080'];
        if (fs.existsSync(path.join(ROOT, 'access-password.txt'))) args.push('--password-file', 'access-password.txt');
        fs.mkdirSync(DATA_DIR, { recursive: true });
        spawn(process.env.CP_PYTHON || 'python', args, { cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true, env: Object.assign({}, process.env, { CP_DATA_DIR: DATA_DIR }) }).unref(); log('started server.py, projects in ' + DATA_DIR);
      }
    } catch (e) { log('could not start CircuitPilot:', e.message); return false; }
    for (let i = 0; i < 40; i++) { await new Promise(r => setTimeout(r, 500)); if (await ping()) return true; }
    return false;
  })().then(ok => { if (!ok) appReady = null; return ok; });
  return appReady;
}
// Show the user the project being worked on: open the app in the browser once if no tab is connected,
// and ask open tabs to switch to this project (they follow Claude).
let browserOpened = false;
function openBrowser(url) {
  browserOpened = true;
  const [cmd, args] = process.env.CP_APP_EXE ? [process.env.CP_APP_EXE, ['--open', url]]   // the Windows app's own window
    : process.platform === 'win32' ? ['explorer.exe', [url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref(); } catch { }
}
async function showProject(id) {
  if (!id) return;
  try { await api('POST', '/api/render/focus', { project: id }); } catch { }
  try { const t = await api('GET', '/api/render/tabs'); if (!t.tabs && !browserOpened) openBrowser(BASE + '/?project=' + encodeURIComponent(id)); } catch { }
}

// like api(), without Node's response timeout (a GitHub save of every design can take minutes)
function apiLong(method, p, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(BASE + p), data = body ? JSON.stringify(body) : null;
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method,
      headers: Object.assign({}, headers, data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}) }, res => {
      let s = ''; res.setEncoding('utf8'); res.on('data', c => s += c);
      res.on('end', () => {
        let j; try { j = JSON.parse(s); } catch { j = { error: res.statusCode === 401 ? 'Unauthorized — set CP_PASSWORD to the app password' : s.slice(0, 200) }; }
        if (res.statusCode >= 400) reject(new Error(j.error || res.statusMessage)); else resolve(j);
      });
    });
    req.on('error', reject); req.setTimeout(0); if (data) req.write(data); req.end();
  });
}
// the GitHub save runs in the app window (its sign-in and export code); the window is opened when it is not open
async function saveToGithub(input) {
  const pid = currentId;
  if (!pid) throw new Error('No current project: open or create one first');
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  if (!(await tabProjects()).projects.includes(pid)) {
    const t = await tabProjects();
    if (t.n) await showProject(pid); else openBrowser(BASE + '/?project=' + encodeURIComponent(pid));
    for (let i = 0; i < 30 && !(await tabProjects()).projects.includes(pid); i++) await sleep(1000);
  }
  return apiLong('POST', '/api/render/request', { project: pid, args: { kind: 'github', all: !!input.all, full: !!input.full } });
}
// one drawing at a time through the app window: concurrent requests (two exports, an export and a view_design) queue up
let renderChain = Promise.resolve();
function renderSerial(pid, args) {
  const run = async () => { await ensureRenderTab(pid); const r = await api('POST', '/api/render/request', { project: pid, args }); touchHeadless(); return r; };
  const p = renderChain.then(run, run); renderChain = p.catch(() => { }); return p;
}
// ---------- drawing without a window: a headless Edge / Chrome tab renders screenshots and PDFs ----------
// Used only when no CircuitPilot tab shows the project; closed again after 10 idle minutes.
let headless = null, headlessTimer = null;
function browserPath() {
  const env = process.env, c = [];
  if (process.platform === 'win32') for (const base of [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean)) c.push(path.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'));
  else c.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
  return process.env.CP_BROWSER || c.find(p => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || null;
}
function touchHeadless() {
  if (!headless) return;
  clearTimeout(headlessTimer); headlessTimer = setTimeout(stopHeadless, 10 * 60e3); headlessTimer.unref && headlessTimer.unref();
}
function stopHeadless() { if (headless) { try { headless.kill(); } catch { } headless = null; log('headless browser closed'); } }
process.on('exit', stopHeadless);
async function tabProjects() { try { const t = await api('GET', '/api/render/tabs'); return { n: t.tabs || 0, projects: t.projects || [] }; } catch { return { n: 0, projects: [] }; } }
async function ensureRenderTab(id, waitS = 25) {
  if (!id) return false;
  let t = await tabProjects();
  if (t.projects.includes(id)) return true;
  if (t.n) await showProject(id);   // an open window switches to the project
  else if (!headless) {
    const exe = browserPath();
    let url = BASE + '/?project=' + encodeURIComponent(id);
    if (PASSWORD) {   // the app wants a login: a one-time link sets the cookie in the headless browser
      const tk = await api('POST', '/api/login-ticket').catch(() => ({}));
      if (tk.ticket) url = BASE + '/login-ticket?t=' + encodeURIComponent(tk.ticket) + '&next=' + encodeURIComponent('/?project=' + id);
    }
    if (exe) {
      const prof = path.join(DATA_DIR, 'headless-browser'); fs.mkdirSync(prof, { recursive: true });
      headless = spawn(exe, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-sync', '--remote-debugging-port=0', '--disable-extensions', '--mute-audio', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
        '--window-size=1600,1000', '--user-data-dir=' + prof, url], { stdio: 'ignore', windowsHide: true });
      headless.on('exit', () => { headless = null; });
      log('headless browser started for drawing: ' + exe);
      touchHeadless();
    }
  } else if (headless) await showProject(id);
  for (let i = 0; i < waitS * 2; i++) { await new Promise(r => setTimeout(r, 500)); t = await tabProjects(); if (t.projects.includes(id)) return true; if (i === 10 && t.n) await showProject(id); }
  return false;
}

async function api(method, p, body) {
  const r = await fetch(BASE + p, { method, headers: Object.assign({}, headers, body ? { 'content-type': 'application/json' } : {}), body: body ? JSON.stringify(body) : undefined });
  const txt = await r.text(); let j;
  try { j = JSON.parse(txt); } catch { j = { error: r.status === 401 ? 'Unauthorized — set CP_PASSWORD to the app password' : txt.slice(0, 200) }; }
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}

// ---------- project session ----------
// The current project is remembered on disk (per app address), so a restart of this server (e.g. after a timeout)
// keeps working on the same project. There is no silent fallback: without a current project the tools ask for one.
let currentId = null;
const stateKey = () => BASE;
function loadState() { try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) || {}; } catch { return {}; } }
function setCurrent(id) {
  currentId = id;
  try { const st = loadState(); st[stateKey()] = { project: id, at: new Date().toISOString() }; fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(STATE_FILE, JSON.stringify(st, null, 1)); } catch (e) { log('could not save the current project:', e.message); }
}
// id, exact name, or a unique part of a name — never a guess
async function resolveProject(ref) {
  const ps = await api('GET', '/api/projects'), r = String(ref == null ? '' : ref).trim(), lo = r.toLowerCase();
  if (!r) return null;
  const byId = ps.find(p => p.id === r); if (byId) return byId;
  const exact = ps.filter(p => (p.name || '').toLowerCase() === lo);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) throw new Error(`${exact.length} projects are called "${r}" — use the id: ${exact.map(p => `${p.id} (${p.parts} parts, ${new Date(p.updated * 1000).toISOString().slice(0, 16)})`).join(', ')}`);
  const part = ps.filter(p => (p.name || '').toLowerCase().includes(lo));
  if (part.length === 1) return part[0];
  if (part.length > 1) throw new Error(`"${r}" matches ${part.length} projects — use the id or the full name: ${part.map(p => `${p.name} (${p.id})`).join(', ')}`);
  return null;
}
const projectExists = async id => { try { await api('GET', '/api/projects/' + id + '/meta'); return true; } catch { return false; } };
async function ensureProject() {
  if (currentId && await projectExists(currentId)) return currentId;
  const saved = (loadState()[stateKey()] || {}).project;
  if (saved && saved !== currentId && await projectExists(saved)) { currentId = saved; log('continuing with project ' + saved); return currentId; }
  currentId = null;
  if (process.env.CP_PROJECT) { const p = await resolveProject(process.env.CP_PROJECT); if (p) { setCurrent(p.id); await showProject(p.id); return p.id; } }
  const ps = await api('GET', '/api/projects');
  if (!ps.length) { const d = Model.blank(); d.name = 'Untitled'; const id = (await api('PUT', '/api/projects/', d)).id; setCurrent(id); await showProject(id); return id; }
  throw new Error('No project is open. Pass project (id or exact name) to this tool, or call open_project / create_project first. Recent projects: ' +
    ps.slice(0, 8).map(p => `${p.name} (${p.id}, ${p.parts} parts)`).join('; '));
}
// tools that change a project wait for a running job on it (its result would overwrite theirs)
function assertIdle(id, name) {
  const j = [...jobs.values()].find(q => q.project === id && q.status === 'running');
  if (j) throw new Error(`Project is busy: job ${j.id} (${j.tool}) is running for ${Math.round((Date.now() - j.started) / 1000)} s. Call job_status {job_id: "${j.id}"} and wait for it before ${name}.`);
}
async function withProject(fn, write = true, name = '') {
  const id = await ensureProject();
  if (write) assertIdle(id, name || 'changing the project');
  Model.load(await api('GET', '/api/projects/' + id));
  try { myLib = await api('GET', '/api/library'); } catch { }
  const before = Model.snapshot();
  const out = await fn();
  if (write && Model.snapshot() !== before) await api('PUT', '/api/projects/' + id, JSON.parse(Model.snapshot()));
  return out;
}

// ---------- background jobs: long tools run in a worker thread on a copy of the project ----------
// (also the tools that can take more than a few seconds on a big board: on the main thread they stall every other call)
const LONG = new Set(['quick_place_pcb', 'generate_pcb', 'route_pcb', 'auto_layout', 'place_footprints', 'update_pcb_from_schematic', 'export_project', 'reroute',
  'place_in_free_area', 'stitch_pour', 'connect_pads_to_pour', 'apply_pour_template', 'arrange_silk_labels']);
const isLong = (name, input) => LONG.has(name) || (name === 'batch' && Array.isArray(input.calls) && input.calls.some(c => c && LONG.has(c.tool || c.name)));
const JOB_WAIT = +(process.env.CP_JOB_WAIT || 40000);   // answer directly when done within this time, else hand out a job id
const jobs = new Map(); let jobSeq = 0;
// At most CP_MAX_JOBS workers at once (default 2); more jobs wait their turn instead of competing for memory. Each
// worker has its own heap limit, so a job that runs out of memory fails alone. The handle's terminate() also takes a
// job out of the queue.
const MAX_WORKERS = Math.max(1, +(process.env.CP_MAX_JOBS || 2)), WORKER_MB = Math.max(512, +(process.env.CP_JOB_HEAP_MB || 3072));
let activeWorkers = 0; const waiting = [];
function workerRun(msg, label = msg.name || msg.kind) {
  const h = { w: null, cancelled: false, queued: true, terminate() { h.cancelled = true; const i = waiting.indexOf(go); if (i >= 0) waiting.splice(i, 1); if (h.w) return h.w.terminate(); } };
  let go;
  h.p = new Promise((res, rej) => {
    go = () => {
      if (h.cancelled) return rej(new Error('cancelled'));
      activeWorkers++; h.queued = false;
      let done = false;
      const end = (ok, v) => { if (done) return; done = true; activeWorkers--; const n = waiting.shift(); if (n) n(); ok ? res(v) : rej(v); };
      let w;
      try { w = h.w = new Worker(new URL('./job-worker.mjs', import.meta.url), { workerData: { root: ROOT }, resourceLimits: { maxOldGenerationSizeMb: WORKER_MB } }); }
      catch (e) { return end(false, e); }
      w.on('error', e => { log(`job ${label}: worker error`, e); end(false, e.code === 'ERR_WORKER_OUT_OF_MEMORY' ? new Error('the job ran out of memory (try again when fewer jobs run, or raise CP_JOB_HEAP_MB)') : e); });
      w.once('message', m => { w.terminate().catch(() => { }); m.ok ? end(true, m) : end(false, new Error(m.error)); });
      w.once('exit', c => end(false, new Error(h.cancelled ? 'cancelled' : c ? 'worker stopped (' + c + ')' : 'worker stopped')));
      w.postMessage(msg);
    };
    if (activeWorkers < MAX_WORKERS) go(); else { waiting.push(go); log(`job ${label} queued (${activeWorkers} running)`); }
  });
  h.p.catch(() => { });
  return { w: h, p: h.p };
}
async function startJob(tool, input) {
  const id = await ensureProject(); assertIdle(id, tool);
  const project = await api('GET', '/api/projects/' + id), meta = await api('GET', '/api/projects/' + id + '/meta');
  try { myLib = await api('GET', '/api/library'); } catch { }
  const job = { id: 'job' + (++jobSeq) + '-' + Date.now().toString(36).slice(-4), tool, project: id, name: project.name, started: Date.now(), status: 'running' };
  if (tool === 'export_project') job.promise = exportJob(job, project, input);
  else {
    const r = workerRun({ kind: 'tool', name: tool, input, project, myLib, base: BASE, headers });
    job.worker = r.w;
    // the project lock: the app pauses editing this project until the job is done (renewed every minute; a crashed
    // server's lock runs out after 3 minutes)
    const lock = () => api('POST', '/api/projects/' + id + '/lock', { tool, seconds: 180 }).catch(() => { });
    lock(); const beat = setInterval(lock, 60000);
    const unlock = () => { clearInterval(beat); return api('DELETE', '/api/projects/' + id + '/lock').catch(() => { }); };
    r.p.then(unlock, unlock);
    job.promise = r.p.then(async m => {
      const now = await api('GET', '/api/projects/' + id + '/meta').catch(() => null);
      const changed = now && now.updated > meta.updated + 0.001;   // edited meanwhile (in the app)
      if (m.project !== JSON.stringify(project)) await api('PUT', '/api/projects/' + id, JSON.parse(m.project));
      return changed && m.result && typeof m.result === 'object' ? Object.assign({ warning: 'The project was edited while this job ran; those edits were replaced by the job result' }, m.result) : m.result;
    });
  }
  job.promise.then(r => { job.status = 'done'; job.result = r; job.ended = Date.now(); }, e => { if (job.status === 'running') { job.status = 'failed'; job.error = e.message; job.ended = Date.now(); log(`job ${job.id} ${tool} failed:`, e.message); } });
  jobs.set(job.id, job);
  for (const [k, j] of jobs) if (j.status !== 'running' && Date.now() - (j.ended || j.started) > 3600e3) jobs.delete(k);   // forget old jobs after an hour
  return job;
}
const jobView = j => ({ job_id: j.id, tool: j.tool, project: j.project, project_name: j.name, status: j.status === 'running' && j.worker && j.worker.queued ? 'queued' : j.status, seconds: Math.round(((j.ended || Date.now()) - j.started) / 1000) });
async function awaitJob(j, ms) {
  await Promise.race([j.promise.catch(() => { }), new Promise(r => setTimeout(r, ms))]);
  if (j.status === 'done') return j.result;
  if (j.status === 'failed') throw new Error(`${j.tool} failed: ${j.error}`);
  if (j.status === 'cancelled') return Object.assign(jobView(j), { note: 'cancelled — nothing was saved' });
  return Object.assign(jobView(j), { note: `${j.worker && j.worker.queued ? 'Waiting for another job to finish, then it starts by itself.' : 'Still working.'} Call job_status {job_id: "${j.id}"} — it waits up to 55 s for the result. Other projects can be edited meanwhile; this one is locked until the job ends.` });
}
// export: files from the worker, PDFs + images from the app window, all into one folder per project
async function exportJob(job, project, input) {
  const all = ['project', 'gerbers', 'jlcpcb', 'bom', 'netlist', 'enclosure', 'easyeda', 'pdf', 'images', 'order_readme', 'firmware'];
  let inc = Array.isArray(input.include) && input.include.length ? input.include.slice() : all;
  if (inc.includes('flat') && !inc.includes('enclosure')) inc.push('enclosure');   // the flat parts come with the enclosure files
  const { p, w } = workerRun({ kind: 'export', include: inc, project, myLib, base: BASE, headers }); job.worker = w;
  const { result: X } = await p, written = [], skipped = X.skipped.slice();
  // dated: a snapshot folder <project>-<YYYY-MM-DD> (several exports a day: -2, -3 …)
  const root = path.resolve(String(input.out_dir || path.join(os.homedir(), 'Documents', 'CircuitPilot exports')));
  let dir = path.join(root, X.base);
  if (input.dated) { const d0 = path.join(root, `${X.base}-${new Date().toISOString().slice(0, 10)}`); dir = d0; for (let k = 2; fs.existsSync(dir); k++) dir = `${d0}-${k}`; }
  if (inc.includes('flat') && !inc.includes('enclosure_all')) for (const k of Object.keys(X.files)) if (/^enclosure\/(jlc3dp\/|[^/]+\.(scad|js)$)/.test(k) && !input.include.includes('enclosure')) delete X.files[k];
  const put = (rel, data) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data instanceof Uint8Array ? Buffer.from(data) : data); written.push(rel.replace(/\\/g, '/')); };
  fs.mkdirSync(dir, { recursive: true });
  for (const [rel, d] of Object.entries(X.files)) put(rel, d);
  const shots = [];
  if (inc.includes('pdf')) { if (X.hasPcb) shots.push([{ view: 'pdf_pcb' }, X.base + '-pcb-drawing.pdf']); shots.push([{ view: 'pdf_doc' }, X.base + '-datasheet.pdf']); }
  if (inc.includes('images') && X.parts) {
    for (let i = 1; i <= X.sheets; i++) shots.push([{ view: 'schematic', sheet: i, full: true }, 'images/' + (X.sheets > 1 ? `schematic-sheet${i}.png` : 'schematic.png')]);
    if (X.hasPcb) for (const [a, n] of [[{ view: 'pcb' }, 'pcb-2d.png'], [{ view: 'pcb_3d', side: 'iso' }, 'pcb-3d.png'], [{ view: 'pcb_3d', side: 'top' }, 'pcb-3d-top.png'], [{ view: 'pcb_3d', side: 'bottom' }, 'pcb-3d-bottom.png'], [{ view: 'enclosure' }, 'enclosure.png']])
      shots.push([Object.assign({ full: true }, a), 'images/' + n]);
  }
  if (shots.length) {
    const tab = await ensureRenderTab(job.project, 30);
    if (!tab) skipped.push('PDFs and images: no CircuitPilot window could show this project (open ' + BASE + ' and run export_project again)');
    else for (const [args, rel] of shots) {
      if (job.status !== 'running') break;
      // a busy browser (routing, another export) answers late: wait and try again instead of skipping the file
      let last = null;
      for (let k = 0; k < 5 && job.status === 'running'; k++) {
        try { const r = await renderSerial(job.project, args); if (!r || !r.data) throw new Error('nothing drawn'); put(rel, new Uint8Array(Buffer.from(r.data, 'base64'))); last = null; break; }
        catch (e) { last = e; if (!/did not answer|in time|504|timed? ?out|busy/i.test(e.message)) break; log(`export ${X.base}: ${rel} — browser busy, retry ${k + 1}`); await new Promise(r => setTimeout(r, 10000 * (k + 1))); }
      }
      if (last) skipped.push(rel + ': ' + last.message);
    }
  }
  // one page that says what goes where (F16)
  if (inc.includes('order_readme')) {
    const has = re => written.filter(f => re.test(f)), lines = [`# ${X.name} — what to order`, '', `Exported by CircuitPilot ${new Date().toISOString().slice(0, 16).replace('T', ' ')}.`, ''];
    if (has(/gerbers\.zip$/).length) lines.push('## PCB — JLCPCB (jlcpcb.com)', `- Upload \`${has(/gerbers\.zip$/)[0]}\`.`, ...(has(/^jlcpcb\//).length ? [`- Assembly: BOM and pick-and-place: ${has(/^jlcpcb\//).map(f => '`' + f + '`').join(', ')}.`] : []), X.drc ? `- DRC: ${typeof X.drc === 'string' ? X.drc : JSON.stringify(X.drc)}` : '', '');
    if (has(/jlc3dp\//).length) lines.push('## Printed enclosure parts — JLC3DP (jlc3dp.com)', ...has(/jlc3dp\/.*\.stl$/).map(f => `- \`${f}\` (STEP next to it)`), '- Settings: `enclosure/jlc3dp/README-JLC3DP.txt`.', '');
    if (has(/jlccnc\//).length) lines.push('## Sheet-metal parts — JLCCNC (jlccnc.com)', ...has(/jlccnc\/.*\.step$/).map(f => `- \`${f}\` + the DXF with the same name`), '- Settings: `enclosure/jlccnc/README-JLCCNC.txt`.', '');
    if (has(/adhesive\//).length) lines.push('## Skin adhesive', ...has(/adhesive\/.*\.(pdf|dxf)$/).map(f => `- \`${f}\``), '- Print the PDF at 100 % and check the 50 mm line.', '');
    const bc = X.bom_check;
    if (bc && (bc.warnings.length || bc.note)) lines.push('## BOM check (warnings)', ...bc.warnings.map(w => '- ' + w.msg), ...(bc.note ? ['- ' + bc.note] : []), '');
    if (skipped.length) lines.push('## Not exported', ...skipped.map(s => '- ' + s), '');
    fs.writeFileSync(path.join(dir, 'ORDER-README.md'), lines.filter(l => l !== null).join('\n')); written.push('ORDER-README.md');
  }
  fs.writeFileSync(path.join(dir, 'README.txt'), `${X.name} — exported by CircuitPilot ${new Date().toISOString().slice(0, 16).replace('T', ' ')}\n\n` +
    written.map(f => '  ' + f).join('\n') + (skipped.length ? '\n\nNot exported:\n' + skipped.map(f => '  ' + f).join('\n') : '') +
    '\n\nJLCPCB order: upload ' + X.base + '-gerbers.zip, then for assembly the BOM and CPL files in jlcpcb/.\n' + (X.vias ? X.vias + '\n' : ''));
  return { folder: dir, files: written, skipped, drc: X.drc, vias: X.vias, bom_warnings: X.bom_check && X.bom_check.warnings.length ? X.bom_check.warnings.map(w => w.msg) : undefined, bom_note: X.bom_check ? X.bom_check.note : undefined };
}

// ---------- extra tools (projects & exports) ----------
const EXTRA = [
  { name: 'start_here', description: 'CALL THIS FIRST whenever the user asks for anything about electronics: designing a circuit, schematic, PCB or board, choosing parts, routing, Gerbers, an enclosure / case, or a datasheet. It starts the CircuitPilot app if needed, opens it in the browser, and returns the step-by-step workflow and the current project.', input_schema: { type: 'object', properties: {} } },
  { name: 'save_to_github', description: 'Save the current design to the GitHub repository chosen in the CircuitPilot app (one folder per design, one commit, only changed files are uploaded). By default the design files, Gerbers, BOM, CPL, EasyEDA files, netlist and README (no images, PDFs or enclosure files, which change on every export; full: true includes them). all: true saves every design stored on this PC instead (can take several minutes). The app must be signed in to GitHub with a repository chosen (⌥ GitHub button); the app window is opened if it is not open.', input_schema: { type: 'object', properties: { all: { type: 'boolean', description: 'every design instead of the current one' }, full: { type: 'boolean', description: 'also images, PDFs and enclosure files' } } } },
  { name: 'list_projects', description: 'List all CircuitPilot projects (id, name, parts, nets, whether a PCB exists, last update). The current project is marked.', input_schema: { type: 'object', properties: {} } },
  { name: 'open_project', description: 'Make a project current (by id or name). All design tools act on the current project; the browser app shows changes live.', input_schema: { type: 'object', required: ['project'], properties: { project: { type: 'string', description: 'Project id or name' } } } },
  { name: 'create_project', description: 'Create a new empty project and make it current.', input_schema: { type: 'object', required: ['name'], properties: { name: { type: 'string' }, knowledge_folder: { type: 'string', description: 'Optional knowledge folder path' } } } },
  { name: 'rename_project', description: 'Rename the current project.', input_schema: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } } },
  { name: 'export_gerbers', description: 'Run DRC, then write Gerber (copper, mask, paste, silkscreen, outline) + Excellon drill files and a .zip for the fab into a folder on this machine. Refuses when DRC has errors unless force is true.', input_schema: { type: 'object', required: ['out_dir'], properties: { out_dir: { type: 'string', description: 'Absolute folder path (created if missing)' }, force: { type: 'boolean', description: 'export even with DRC errors' } } } },
  { name: 'export_enclosure', description: 'Write the enclosure files for ordering into a folder on this machine (+ a .zip). Box mode → base + lid STL and STEP, OpenSCAD .scad, notes. Custom 3D mode → printed parts as STL + STEP (folder jlc3dp/), sheet-metal parts such as electrode plates as DXF (cut lines only) + STEP with the same name plus one panel of all plates with break-off bridges (folder jlccnc/), a README per service with the order settings and warnings, the OpenSCAD source and the 3D script. for: jlc3dp | jlccnc writes only the files of that service.', input_schema: { type: 'object', required: ['out_dir'], properties: { out_dir: { type: 'string', description: 'Absolute folder path (created if missing)' }, for: { type: 'string', enum: ['all', 'jlc3dp', 'jlccnc'], description: 'default all' } } } },
  { name: 'save_block', description: 'Design families: save a circuit block (parts, their wiring, PCB placement and tracks inside the block) to the shared block library on this PC, so several versions / boards use one master. The parts get tagged as members of the block. Saving again with the same name makes a new revision; then sync_block brings every project that uses it up to date.', input_schema: { type: 'object', required: ['name', 'refs'], properties: { project: { type: 'string' }, name: { type: 'string' }, refs: { type: 'array', items: { type: 'string' } }, description: { type: 'string' } } } },
  { name: 'list_blocks', description: 'The shared block library: name, revision, parts, description, which project it was saved from.', input_schema: { type: 'object', properties: {} } },
  { name: 'insert_block', description: 'Insert a block from the shared library into the current project (new references, wiring inside the block, PCB placement in a free area; power nets stay connected). Its parts stay tagged, so sync_block can update them later.', input_schema: { type: 'object', required: ['name'], properties: { project: { type: 'string' }, name: { type: 'string' }, place: { type: 'string', enum: ['free', 'none'] }, keep_nets: { type: 'array', items: { type: 'string' } }, sheet: { type: 'number' } } } },
  { name: 'sync_block', description: 'Bring projects that use a library block up to its latest revision: value, footprint, LCSC number and DNP of each member part, and lists wiring inside the block that differs (connect it) or members that are missing. Without apply it only reports. projects: ids / names; match: part of the names; default every project that uses the block.', input_schema: { type: 'object', required: ['name'], properties: { name: { type: 'string' }, projects: { type: 'array', items: { type: 'string' } }, match: { type: 'string' }, apply: { type: 'boolean' } } } },
  { name: 'compare_designs', description: 'What changed between two designs (e.g. chest v9 and v10, or band v16 and v17): parts added / removed / changed (value, footprint, LCSC), parts moved on the board, pin connections that changed (net renames listed apart), board size / layers / rules, copper totals and the enclosure. a and b: project ids or names (b default: the current project).', input_schema: { type: 'object', required: ['a'], properties: { a: { type: 'string' }, b: { type: 'string' } } } },
  { name: 'build_panel', description: 'Panel builder: several projects (or copies of one) on ONE board to order at JLCPCB, as a NEW project — the source projects stay as they are. Boards in a row (side: right) or a column (below), joined by break-off tabs; each board keeps its own nets (suffix) and its tracks. Optional test coupon (track widths + via chain). align_parts (default true): one LCSC number per value + package across all boards. Returns the combined BOM (one line per LCSC number, with quantity) and DRC.', input_schema: { type: 'object', required: ['name', 'boards'], properties: { name: { type: 'string', description: 'name of the new panel project' }, boards: { type: 'array', description: 'in panel order: project ids / names, or {project, pcb, copies}', items: {} }, side: { type: 'string', enum: ['right', 'below'] }, gap: { type: 'number' }, tab: { type: 'number' }, coupon: { type: 'boolean' }, align_parts: { type: 'boolean' }, open: { type: 'boolean', description: 'make the panel the current project (default true)' } } } },
  { name: 'ready_to_order', description: 'One step before an order: order_check (ERC, DRC, unrouted nets, BOM + stock with drop-in replacements, hidden pads, via notes, enclosure, live price), then — unless there are blockers (force: true exports anyway) — export_project into one order folder with ORDER-CHECKLIST.md (go / no-go, what to fix, answers for JLCPCB\'s assembly questions). Stock problems are warnings only. Online steps have time limits; offline it says what was not checked.', input_schema: { type: 'object', properties: { project: { type: 'string' }, out_dir: { type: 'string' }, boards: { type: 'number' }, quote: { type: 'boolean' }, force: { type: 'boolean' }, dated: { type: 'boolean' } } } },
  { name: 'export_pcb_3d', description: 'Write the bare PCB as an STL (board outline x board thickness, mounting holes, no parts) for a printed fit test of the enclosure before the boards arrive. shrink: mm smaller per side (e.g. 0.1 for a printed dummy); board: one board of a panel (A, B …).', input_schema: { type: 'object', required: ['out_dir'], properties: { out_dir: { type: 'string' }, shrink: { type: 'number' }, board: { type: 'string' } } } },
  { name: 'get_bom', description: 'Bill of materials of the current project as CSV text (qty, refs, type, value, footprint, LCSC part).', input_schema: { type: 'object', properties: {} } },
  { name: 'add_to_report', description: 'Add the current project to a report file: kind "design" writes a summary entry (name, board, layers, parts, nets, routing, vias, DRC, datasheet title / description, project notes) — updated in place when the project is already there; kind "finding" adds a note (title, text, severity). JSON file {designs: [], findings: []} (default Documents/CircuitPilot exports/report.json), or Markdown when the path ends with .md.', input_schema: { type: 'object', properties: { path: { type: 'string' }, kind: { type: 'string', enum: ['design', 'finding'] }, title: { type: 'string' }, text: { type: 'string' }, severity: { type: 'string', enum: ['info', 'warning', 'error'] }, extra: { type: 'object', description: 'more fields for the entry' } } } },
  { name: 'import_folder', description: 'Add every project found in a folder and all its subfolders: CircuitPilot project files (.json / .circuit.json) and EasyEDA PCB files (.json, imported with tracks). Each becomes a new project; files that match a project already in CircuitPilot (same name and part count) are skipped unless skip_existing: false. dry_run: true only lists what would be imported. The first imported project becomes current.', input_schema: { type: 'object', required: ['path'], properties: { path: { type: 'string', description: 'folder on this PC' }, recursive: { type: 'boolean', description: 'default true' }, dry_run: { type: 'boolean' }, skip_existing: { type: 'boolean', description: 'default true' } } } },
  { name: 'find_board_code', description: 'Find the design a manufactured board was made from: code = the board code printed on its silkscreen (e.g. "CP-K7Q2M R3", "CP-K7Q2M-2 R1", or just "K7Q2M"). Returns the project, the PCB and every revision made (date, how it was sent). open: true opens that revision: the project itself when it has not changed since, else a separate copy of the design as it was made.', input_schema: { type: 'object', required: ['code'], properties: { code: { type: 'string' }, open: { type: 'boolean' } } } },
  { name: 'import_kicad', description: 'Import a KiCad project (KiCad 6–9) as a new CircuitPilot project and make it current: path = its .zip, its folder, or the .kicad_pcb (the .kicad_sch sheets next to it are read too). Brings every part with its real footprint (pads, holes, pin names from the schematic symbols), the nets of the board, the board outline, tracks, vias, copper zones (with their priority) and keep-outs on up to 4 copper layers (In1 / In2 as signal layers), mounting holes, silkscreen texts and the schematic sheets. Parts and copper are locked in place. Returns counts and notes on what was approximated (custom-shaped pads as their bounding rectangle, slots as round holes, more than 4 copper layers).', input_schema: { type: 'object', required: ['path'], properties: { path: { type: 'string', description: '.zip, folder or .kicad_pcb on this PC' }, name: { type: 'string', description: 'project name (default: the board file name)' } } } },
  { name: 'export_parts', description: 'Write parts of My Library (default: all) to a JSON file, to use them in another CircuitPilot database or on another PC (import_parts).', input_schema: { type: 'object', properties: { keys: { type: 'array', items: { type: 'string' } }, path: { type: 'string', description: 'file path (default Documents/CircuitPilot exports/my-library.json)' } } } },
  { name: 'import_parts', description: 'Add the parts of a JSON file from export_parts (or one part object) to My Library. Existing parts with the same key are kept unless overwrite: true.', input_schema: { type: 'object', required: ['path'], properties: { path: { type: 'string' }, overwrite: { type: 'boolean' } } } },
  { name: 'job_status', description: 'Result of a background job (long tools — quick_place_pcb, generate_pcb, route_pcb, reroute, place_footprints, place_in_free_area, update_pcb_from_schematic, auto_layout, stitch_pour, connect_pads_to_pour, arrange_silk_labels, export_project — hand out a job_id when they take longer than ~40 s). Waits up to wait_s (default 50, max 55) for it to finish. Without job_id: lists the jobs.', input_schema: { type: 'object', properties: { job_id: { type: 'string' }, wait_s: { type: 'number' } } } },
  { name: 'cancel_job', description: 'Stop a running background job; nothing of it is saved.', input_schema: { type: 'object', required: ['job_id'], properties: { job_id: { type: 'string' } } } },
  { name: 'copy_project', description: 'Copy a project (default: the current one) to a new project, e.g. before trying a big change or to start a variant. The copy becomes current unless open: false.', input_schema: { type: 'object', properties: { name: { type: 'string', description: 'name of the copy (default "<name> (copy)")' }, open: { type: 'boolean' } } } },
  { name: 'list_project_versions', description: 'Earlier saved states of a project (default: the current one). Kept automatically: about every 10 minutes while it is edited, whenever many parts disappear in one save, before a restore and when it is deleted. Without a project: also lists deleted projects that can be restored.', input_schema: { type: 'object', properties: {} } },
  { name: 'restore_project_version', description: 'Make an earlier state of a project current again (version from list_project_versions). The state it replaces is kept as a version too. Also brings back a deleted project (project = its id).', input_schema: { type: 'object', required: ['version'], properties: { version: { type: 'number' } } } },
  { name: 'export_cnc_gcode', description: 'G-code to mill this PCB on a desktop CNC with GRBL (CNC 3018 Pro and similar): 1_isolation.nc (V-bit rings around the copper; pours, clearances and keep-outs as in the Gerbers), 2_drill_<size>.nc (one file per bit), 3_cutout.nc (holes bigger than the end mill, then the outline in steps with holding tabs), preview.svg (toolpaths), result-2d.svg and result-3d.html (the finished board as milled, flat and in 3D) and a README with the bit order and set-up. One copper side only (route with set_design_rules {preset: "cnc3018"}); X0 Y0 = lower-left corner of the PCB, Z0 = copper surface. Checks its own toolpaths: no shorts with a narrower groove (shallow spots), no net cut in two with a wider one (worn bit); warns about vias (they need wire links). Writes the files into out_dir.', input_schema: { type: 'object', required: ['out_dir'], properties: { out_dir: { type: 'string', description: 'Absolute folder path (created if missing)' }, iso_dia: { type: 'number', description: 'groove width at the cut depth, mm (default: from the V-bit, tip + 2 x depth x tan(angle / 2) = 0.207 for 30 deg / 0.1 mm at 0.2 mm)' }, iso_depth: { type: 'number', description: 'isolation depth, mm (default 0.2: cuts through the copper even where the board is ~0.15 mm low)' }, vbit_angle: { type: 'number', description: 'V-bit angle, deg (default 30)' }, vbit_tip: { type: 'number', description: 'V-bit tip width, mm (default 0.1)' }, iso_passes: { type: 'number', description: 'rings around the copper (default 2)' }, iso_overlap: { type: 'number', description: 'overlap between rings, 0-0.9 (default 0.3)' }, iso_feed: { type: 'number', description: 'mm/min (default 120)' }, plunge_feed: { type: 'number', description: 'mm/min (default 60)' }, drill_feed: { type: 'number', description: 'mm/min (default 40)' }, cut_dia: { type: 'number', description: 'end mill for the outline, mm (default 2); holes of this size + 0.1 and bigger are milled with it instead of drilled' }, cut_step: { type: 'number', description: 'depth per outline pass, mm (default 0.3)' }, cut_feed: { type: 'number', description: 'mm/min (default 100)' }, tabs: { type: 'number', description: 'holding tabs on the outline (default 4, 0 = none)' }, tab_width: { type: 'number', description: 'mm (default 2)' }, tab_height: { type: 'number', description: 'mm (default 0.5)' }, spindle: { type: 'number', description: 'S value (default 1000 = full speed with GRBL $30=1000)' }, board_thick: { type: 'number', description: 'copper board thickness, mm (default the design thickness, 1.6)' }, parts_side: { type: 'string', enum: ['auto', 'bare', 'copper'], description: 'Where the parts go — ask the user if it is not known. bare: through-hole parts go in from the side without copper and are soldered on the copper (the usual way; the board is milled MIRRORED so the pins match), 2-pad SMD parts are soldered on the copper side. copper: all parts sit on the copper side (SMD boards; not mirrored). auto (default): picked from the parts — bare when there are through-hole parts and the SMD parts are 2-pad, copper when an SMD IC is on the copper' }, mirror: { type: 'string', enum: ['auto', 'on', 'off'], description: 'the same choice as parts_side (on = bare, off = copper); parts_side wins' }, origin: { type: 'string', enum: ['board', 'job'], description: 'board (default): X0 Y0 = lower-left corner of the PCB (the cutout reaches cut_dia mm left of / below it); job: X0 Y0 = lower-left corner of the whole job, every move at X, Y >= 0' }, drill_bits: { type: 'array', items: { type: 'number' }, description: 'drill bits the user has, mm (default [0.8, 1.0]); each hole gets the smallest bit that fits, holes bigger than every bit are drilled and widened in a small circle' }, pad_relief: { type: 'string', enum: ['auto', 'on', 'off'], description: 'SMD pads on the GND pour: on = a milled gap all round with 4 spokes, so each pad is its own solder spot; off = plain pour; auto (default) = the design rule smdPadRelief (on in the cnc3018 preset)' }, layer: { type: 'string', enum: ['F', 'B'], description: 'copper side to mill (default: the side with the tracks)' } } } },
  { name: 'export_electrodes', description: 'The electrode() plates as gold (ENIG) PCB electrodes for JLCPCB (as: "pcb", default): one 0.6 mm board with all plates joined by mouse-bite tabs — gold over the whole skin side (mask open, vias tented), a solder pad on the back over each pod wire hole, true-arc outline — Gerbers + drill files + a zip for upload + an order README (ENIG 2U", Remove Mark, Single PCB) + an assembly guide picture. as: "sheet": the stainless sheet-metal set (all plates as one part on 5 mm bars + snip guide). projects: more projects whose plates go into the same board / part (e.g. the wrist and the chest designs in one order). Then jlcpcb_quote {gerber_zip} prices the gold board.', input_schema: { type: 'object', properties: { as: { type: 'string', enum: ['pcb', 'sheet'] }, projects: { type: 'array', items: { type: 'string' }, description: 'more project ids / names to merge' }, thickness: { type: 'number' }, out_dir: { type: 'string', description: 'folder (default Documents/CircuitPilot exports/<project>-electrodes)' } } } },
  { name: 'merge_pcb', description: 'Put the PCB of another project next to this project\'s open PCB, joined by a break-off tab, so both are ONE board to order at JLCPCB (e.g. the main board + its electrode plates). Copies the parts (new references where they clash, on a new schematic sheet), every track, via, pour, hole, keep-out and text; nets get a suffix (net_suffix) so the two circuits stay separate. The outline becomes the union of both boards and the tab. This project\'s design rules apply to both (rule_differences lists what the other board was made with). Then run_drc and export_gerbers.', input_schema: { type: 'object', required: ['from_project'], properties: { from_project: { type: 'string', description: 'project id or exact name to take the board from' }, from_pcb: { type: 'string', description: 'its PCB number or name (default: its open PCB)' }, side: { type: 'string', enum: ['right', 'below'], description: 'default right' }, gap: { type: 'number', description: 'cut between the boards, mm (default 2)' }, tab: { type: 'number', description: 'tab width, mm (default 3)' }, suffix: { type: 'string', description: 'added to the merged board\'s net names (default: initials of its project name)' }, keep_net_names: { type: 'boolean', description: 'keep the net names (the boards then share nets: DRC reports them as not joined)' } } } },
  { name: 'compare_firmware_pins', description: 'Check that one firmware runs on several boards: compares the firmware pin map (design_pins.h: PIN_ name → MCU pin) of every project listed (or every project whose name contains match) with the first one. Lists the pins that differ, pins only some boards have, and boards with another MCU.', input_schema: { type: 'object', properties: { projects: { type: 'array', items: { type: 'string' }, description: 'project ids or exact names; the first is the reference' }, match: { type: 'string', description: 'instead of projects: every project whose name contains this text (e.g. "Band_v")' } } } },
  { name: 'copy_block', description: 'Copy a circuit block (group of parts: schematic, PCB layout, tracks inside the block) within the current project or into another one (to_project). Power nets and keep_nets stay connected, wiring inside the block gets fresh nets, nets to outside parts are left off.', input_schema: { type: 'object', required: ['refs'], properties: { refs: { type: 'array', items: { type: 'string' } }, to_project: { type: 'string', description: 'target project id or exact name (default: the same project)' }, keep_nets: { type: 'array', items: { type: 'string' } }, suffix: { type: 'string' }, sch_offset: { type: 'array', items: { type: 'number' } }, pcb_offset: { type: 'array', items: { type: 'number' } }, place: { type: 'string', enum: ['next', 'free', 'none'] }, sheet: { type: 'number' }, near: {} } } },
  // ChipPilot (experimental): Verilog to a chip layout. The Verilog is kept with the project; simulation and builds run in the app on this PC.
  { name: 'chip_status', description: 'ChipPilot (chip design, experimental): whether the chip tools are set up on this PC (ready, how: wsl or docker), whether a build is running, and the earlier builds. Workflow: chip_set_design (Verilog files + a testbench named <top>_tb.v) → chip_simulate until it passes → chip_build {check_only: true} → chip_build → chip_job until done. If not ready: chip_setup once (downloads about 1.5 GB), then chip_status until ready.', input_schema: { type: 'object', properties: {} } },
  { name: 'chip_setup', description: 'Install the chip tools on this PC (once): downloads LibreLane (Yosys, OpenROAD, Magic, KLayout, Icarus Verilog; 1.5 GB, 5.5 GB on disk) into the app\'s own folder. Returns at once; call chip_status to follow the progress.', input_schema: { type: 'object', properties: {} } },
  { name: 'chip_get_design', description: 'The chip design kept with the project: the Verilog files (name → text; a file named like counter_tb.v is the testbench), top module, clock, clock period (ns), process, build kind, and what the tool finds wrong before any run. For a full chip also the pad list and die size.', input_schema: { type: 'object', properties: {} } },
  { name: 'chip_process', description: 'Choose the process of the chip. Do this FIRST: the library, the simulation, the analog layout, the logic, the pads and the seal ring all follow it. Without an argument: the processes on this PC with supply, devices and what is possible on each (full chip with pads or core block only). Choosing another one later moves the analog circuit to it (devices by type, sizes not below the smallest) and takes out blocks drawn for the old one; then size it again with chip_analog_tune.', input_schema: { type: 'object', properties: { process: { type: 'string', description: 'sky130A, gf180mcuD, ihp-sg13g2, or the id of a private profile' } } } },
  { name: 'chip_set_design', description: 'Write the chip design of the project. files: { "name.v": "text" } replaces or adds files (null removes one); the other files stay. Rules: synthesizable Verilog for the design (a reset for every register, no delays, no initial, fixed port widths); an inout port is an analog pad with about 0.5 kohm in series, unless the comment behind it contains the word direct (supplies and drivers of analog blocks); the testbench in <top>_tb.v prints PASS / FAIL with $display, writes $dumpfile("waves.vcd"), ends with $finish. An inout port becomes an analog pad in a full chip. Never name a module chip_top. Returns the tool\'s findings.', input_schema: { type: 'object', properties: { files: { type: 'object', description: '{ "counter.v": "module ...", "counter_tb.v": "...", "old.v": null }' }, top: { type: 'string', description: 'top module of the design' }, clock: { type: 'string', description: 'clock input port ("" = none)' }, period_ns: { type: 'number' }, process: { type: 'string', enum: ['sky130A', 'gf180mcuD', 'ihp-sg13g2'] }, build: { type: 'string', enum: ['core', 'chip'], description: 'core: the block without pads. chip: full chip with IO pads, bond pads, power ring, metal fill and seal ring, on the chosen process (chip_process). Its checks can take 20 to 40 minutes on SkyWater and GlobalFoundries' }, pad_drive_mA: { type: 'number', enum: [4, 16, 30] }, replace_all: { type: 'boolean', description: 'remove the files not given' } } } },
  { name: 'chip_simulate', description: 'Run the testbench of the chip design (Icarus Verilog): returns passed / failed, what the testbench printed and the names of the recorded signals. Fix the Verilog with chip_set_design and run again until it passes.', input_schema: { type: 'object', properties: { seconds: { type: 'number', description: 'run time limit (default 30, max 120)' }, gates: { type: 'boolean', description: 'run the same testbench on the finished gates of the last build instead of the Verilog (with the cell delays of the layout on IHP; a unit delay per gate on SkyWater and GlobalFoundries)' } } } },
  { name: 'chip_voltage_drop', description: 'The voltage drop in the supply grid of a finished build (default: the last one), from the OpenROAD analysis in the build: worst and average drop per supply net in mV, percent of the supply, and where the worst place is (x, y in µm). Not available on a full SkyWater chip. The current through each wire is not checked.', input_schema: { type: 'object', properties: { id: { type: 'string' } } } },
  { name: 'chip_analog_spec', description: 'The specification table of the analog design: every target against the last simulation, the simulation with layout wiring, the corners and the Monte Carlo run, with pass, FAIL (and in which check) or open (which checks were not run yet). folder: also writes it as an HTML page to print.', input_schema: { type: 'object', properties: { folder: { type: 'string' } } } },
  { name: 'chip_export_tinytapeout', description: 'Write the digital design as a Tiny Tapeout project (a low-cost shared chip): the design inside their fixed frame tt_um_<name> (8 inputs, 8 outputs, 8 pins that can be either, clk, rst_n), with info.yaml, docs/info.md and a README. The user makes a GitHub repository from the Tiny Tapeout template and copies these files in; Tiny Tapeout builds the layout. Not for designs with analog pins or more than 24 signal pins. The frame follows the template as known here: tell the user to check it against the current template.', input_schema: { type: 'object', properties: { folder: { type: 'string' }, title: { type: 'string' }, author: { type: 'string' }, description: { type: 'string' }, tiles: { type: 'string', description: 'for example 1x1 (default) or 1x2' } }, required: ['folder'] } },
  { name: 'chip_check_gds', description: 'Run the layout rules (DRC) of the chosen open process on a GDS file of this PC that another tool made (Cadence Innovus, Synopsys IC Compiler II, Virtuoso ...). Returns clean, the count, and each violated rule with places. A full chip can take half an hour. DRC only: no LVS, density or antenna check, and no seal ring or metal fill is added.', input_schema: { type: 'object', properties: { gds: { type: 'string', description: 'path of the GDS file on this PC' }, top: { type: 'string', description: 'top cell (default: the largest one)' }, process: { type: 'string', description: 'default: the process of the chip' } }, required: ['gds'] } },
  { name: 'chip_ip', description: 'The private IP library of finished chip blocks on this PC (nothing is uploaded). action "list": every block with its versions, process, size, clean state, notes. "save": keep a finished block as a new version: block (an analog block with a layout) or id (a finished core-block build). "use": bring name + version back as the working block and put it into the chip of this project (its entry under own blocks and its empty Verilog module); refused when the chip is on another process. "note": set notes and tags. "remove": delete one version (ask the user first).', input_schema: { type: 'object', required: ['action'], properties: { action: { type: 'string', enum: ['list', 'save', 'use', 'note', 'remove'] }, block: { type: 'string' }, id: { type: 'string' }, name: { type: 'string' }, version: { type: 'string', description: 'v1, v2 ...' }, notes: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } }, replace: { type: 'boolean', description: 'use: write over a working layout that is in no version' } } } },
  { name: 'sensor_front_end', description: 'Work out the analog front end for a sensor: gain, stages, filter corners, noise against the smallest signal, ADC resolution, part values (E24) and an amplifier that fits, with findings. sensor: ecg, emg, eeg, mic, piezo, volt (any voltage sensor), photo (photodiode), ntc (thermistor), bridge (strain gauge, load cell). Every number of the sensor can be given (SI units): vmin, vmax, offset, f1, f2, rs, diff; photo: imin, imax, f2, cin; ntc: r25, beta, tmin, tmax; bridge: rb, sens (V/V), vex, fraction. Then add the parts with add_components and connect. Typical figures, flicker noise not counted: check the result with a simulation.', input_schema: { type: 'object', required: ['sensor'], properties: { sensor: { type: 'string' }, bits: { type: 'number' }, vref: { type: 'number' }, supply: { type: 'number' } }, additionalProperties: true } },
  { name: 'panel_plan', description: 'Production panel for the board of this project: how many copies fit on a panel of at most max_w x max_h mm, with V-cut (rectangular boards, no gap) or routed slots with break-off tabs, and edge rails; the panel size, the price per board against single boards (an estimate, not a quote), what to check, and the settings for the fab order form ("panel by the fab"). It writes no panel Gerbers. compare: true also lists the standard panel sizes.', input_schema: { type: 'object', properties: { max_w: { type: 'number' }, max_h: { type: 'number' }, qty: { type: 'number', description: 'boards needed' }, method: { type: 'string', enum: ['tabs', 'vcut'] }, gap: { type: 'number' }, rails: { type: 'string', enum: ['lr', 'tb', 'all', 'none'] }, rail: { type: 'number' }, rotate: { type: 'string', enum: ['auto', 'no', 'yes'] }, compare: { type: 'boolean' } } } },
  { name: 'signal_check', description: 'Signal and power integrity of the routed board, from formulas (not a field solver): impedance of every track against the target of its net (USB 90 ohm pairs, 50 ohm antenna, CAN, Ethernet, LVDS, or targets: {net: ohm}), length mismatch of pairs and buses, fast tracks without ground copper under them or changing layer without a ground via nearby, tracks too close side by side, voltage drop and current of supply tracks (loads: {ref: amps}, default 0.1 A), supply pins without a capacitor within 3 mm. Returns the findings with what to do, and a table per net. er, thickness (mm) and prepreg (mm) describe the board material.', input_schema: { type: 'object', properties: { targets: { type: 'object' }, loads: { type: 'object' }, er: { type: 'number' }, thickness: { type: 'number' }, prepreg: { type: 'number' }, save: { type: 'boolean' } } } },
  { name: 'thermal_map', description: 'How warm the board and its parts get: a 2D estimate from the power of each part, the copper that is really there and the air around the board. powers: {ref: milliwatts} for the parts that make heat (a regulator: (Vin - Vout) x current). ambient in degrees C (25), air: "still" | "closed" (inside a closed case) | "flow" (light airflow). Returns the hottest spot, each part with its board, case and junction temperature, and findings with what to do. save keeps the powers with the project. An estimate (about 20 %), not an airflow simulation.', input_schema: { type: 'object', properties: { powers: { type: 'object' }, ambient: { type: 'number' }, air: { type: 'string', enum: ['still', 'closed', 'flow'] }, save: { type: 'boolean' } } } },
  { name: 'chip_power', description: 'Power of a finished chip build from what its testbench really does: the testbench runs on the finished gates, every signal is recorded, and the timing tool turns the switching into watts. Returns the total (switching, internal, leakage), the split by kind (registers, logic, clock tree, pads, analog blocks) and the hungriest cells. Per Verilog block when the build was made with chip_build {keep_blocks: true}. Takes a few minutes on a large design.', input_schema: { type: 'object', properties: { id: { type: 'string' }, seconds: { type: 'number' } } } },
  { name: 'chip_clock_check', description: 'Clock domains of the Verilog of this project and every signal that goes from one clock to another: safe (two flip-flops in a row on the new clock), no synchronizer, gates between the clocks, a bus through separate synchronizers, or an asynchronous reset from another clock. Also names clocks made by gates. Needs no build. Run it for every design with more than one clock: the timing check of a build does not look at paths between unrelated clocks. More clocks are given to chip_build as clocks: [{port, period}].', input_schema: { type: 'object', properties: {} } },
  { name: 'chip_analog_timing', description: 'Measure the delays of a finished analog block (after chip_analog_layout) from each logic input to each logic output, for three input edges and three loads, by simulation with the wiring of the layout, and write them into the block\'s timing library (.lib), so the timing check of a chip counts the block. The logic pins come from the "* digital: clk in, q out" line of the netlist; set the levels of analog pins with a line like "* timing: inp=0.65 inn=0.55 ibias=1uA". Setup and hold times are not measured.', input_schema: { type: 'object', properties: { block: { type: 'string' }, corner: { type: 'string' } }, required: ['block'] } },
  { name: 'chip_test_board', description: 'The board to test the first chips on: puts the full chip of this project into the schematic with two rows for a Raspberry Pi Pico (every digital pin of the chip goes to the Pico pin that the test sketch of chip_finish uses, through 100 ohm), a jumper in every supply to measure its current, capacitors, the core regulator, a power light and a pin header with every signal. pin_voltage: the voltage of the chip\'s pins (3.3); at another voltage TXS0108E level shifters stand between chip and Pico. package_pins: a larger QFN than the smallest that fits. check_only shows the plan. Use an empty project. Then run_erc, generate_pcb, run_drc.', input_schema: { type: 'object', properties: { pin_voltage: { type: 'number' }, package_pins: { type: 'number' }, check_only: { type: 'boolean' } } } },
  { name: 'flex_check', description: 'Check the bends of a flex board (first set_flex). bends: [{name, axis: "x" (fold line runs top to bottom at x = pos) | "y", pos (mm), radius (mm), angle (degrees), kind: "static" (bent once) | "dynamic" (keeps moving)}]. For every bend: is the radius enough for the thickness and copper layers (6 x / 12 x thickness static, 100 x / 150 x dynamic), vias, parts and stiffeners in the bent strip, tracks that cross it at a slant, copper on both sides; and connectors without a stiffener. save: true keeps the bends with the design (FlexPilot shows them).', input_schema: { type: 'object', properties: { bends: { type: 'array', items: { type: 'object' } }, save: { type: 'boolean' } } } },
  { name: 'chip_equivalence', description: 'Prove that the finished gates of a build (default: the last one) do the same as the Verilog, with Yosys: no testbench needed. Returns proven, the number of compared signals (outputs and registers) and the signals that may differ. On a full chip the pads are left out and the logic between them is compared; own analog blocks are taken as given.', input_schema: { type: 'object', properties: { id: { type: 'string' }, seconds: { type: 'number' } } } },
  { name: 'chip_build', description: 'Build the chip design. check_only: true stops after synthesis (under a minute: finds Verilog errors, counts cells). Otherwise the full flow to GDS: a core block takes minutes; a full chip (build: "chip") 15 to 30 minutes with KLayout DRC, LVS, antenna and density checks. Waits up to 40 s, then returns the build id: call chip_job to follow it. One build at a time.', input_schema: { type: 'object', properties: { check_only: { type: 'boolean' }, magic_drc: { type: 'boolean', description: 'full chip: also Magic\'s rule check (over an hour on pad cells)' }, scan: { type: 'boolean', description: 'core block only: turn every flip-flop into a scan flip-flop and join them into a chain for production test (new pins scan_enable_0, scan_in_0; the chain ends at the output of its last flip-flop, see the report of the scan step)' }, keep_blocks: { type: 'boolean', description: 'keep the Verilog modules apart in the gates, so that chip_power can give the power of each block (the chip gets a little larger)' }, clock_gate: { type: 'boolean', description: 'registers with an enable get a gated clock: saves power when many registers change seldom (SkyWater and IHP)' }, clocks: { type: 'array', description: 'more clocks beside the first, not related to it: [{port, period (ns)}]. Run chip_clock_check for the crossings.', items: { type: 'object' } } } } },
  { name: 'chip_job', description: 'A chip build (default: the last one of this project): state (running / done / failed), the step it is at, and when finished the figures (cells, die, fastest clock, slack, power), the error count of every check (DRC, LVS, antenna, density), the problems in plain words, the errors of a failed build, and the paths of the GDS, netlist and picture on this PC. wait_seconds waits for it to finish.', input_schema: { type: 'object', properties: { id: { type: 'string' }, wait_seconds: { type: 'number', description: 'wait up to this long for the build to finish (max 50)' } } } },
  { name: 'chip_cancel', description: 'Stop the running chip build.', input_schema: { type: 'object', properties: { id: { type: 'string' } } } },
  { name: 'chip_to_board', description: 'From the chip to a circuit board: puts the full chip (build: "chip") of this project into the schematic as a part in a QFN package (symbol and footprint made from its pad ring, bond wires that do not cross), with a capacitor at every supply pin, a 1.2 V regulator, bias resistors and reference dividers for the analog pins (values from the comments behind the ports in the Verilog), a reset circuit and a pin header. Call it again after the chip changed: the part gets the new pins. Then run_erc, generate_pcb, run_drc.', input_schema: { type: 'object', properties: { check_only: { type: 'boolean', description: 'only show the package, the pins and the parts; change nothing' } } } },
  { name: 'chip_export_cadence', description: 'Write the digital design (or the full chip with its pads) as a folder of Tcl scripts for Cadence Genus (synthesis) and Innovus (place and route), with constraints and corners. They run on a machine with these tools and a licence, not here; they were not tried in the real tools. The process of the chip is filled in for the open processes; for any other PDK give kit (core block only). Never put files or values of a confidential PDK into a cloud model: let the user type the kit in the app.', input_schema: { type: 'object', properties: { folder: { type: 'string', description: 'where to write it; a folder <top>-cadence (or -synopsys) is made inside' }, tools: { type: 'string', enum: ['cadence', 'synopsys'], description: 'cadence (default): Genus and Innovus. synopsys: Design Compiler and IC Compiler II (dc.tcl, icc2.tcl; the core block only, no pad ring; the kit may also give tf, tluMax, tluMin, tluMap)' }, kit: { type: 'object', description: 'own PDK, paths as they are on that machine, lists with spaces: libSlow (Timing library, slow corner (.lib)); libFast (Timing library, fast corner (.lib)); lefs (LEF files, the technology first); gds (GDS of the cells, optional); map (GDS layer map for Innovus); qrcMax (QRC tech file, slow, optional); qrcMin (QRC tech file, fast, optional); node (Process in nm); site (Row site of the cells); pwrPins (Supply pins of the cells); gndPins (Ground pins of the cells); fill (Filler cells, widest first); tie (Tie cells, high and low, optional); tap (Well tap cell, optional); tapStep (Distance of the well taps, µm, optional); endcap (End cap cell, optional); diode (Antenna diode cell, optional); dontUse (Cells not to use, optional); bottom (Lowest routing layer); top (Highest routing layer); vLayer (Supply layer, vertical); hLayer (Supply layer, horizontal); pgWidth (Width of the supply wires, µm); pgSpace (Space between them, µm); pgPitch (Repeat distance, µm)' } }, required: ['folder'] } },
  { name: 'chip_export_files', description: 'Save every file of one finished design as a zip on this PC: GDS, LEF, DEF, gate netlists, SPICE and LVS netlists, Verilog, timing files (lib, sdc, sdf, spef), OpenROAD and Magic databases, picture, and all reports. Default: the last build of this project; id names another build, block a finished analog block.', input_schema: { type: 'object', properties: { folder: { type: 'string', description: 'where to save the zip' }, id: { type: 'string', description: 'a build' }, block: { type: 'string', description: 'name of an analog block with a layout' } }, required: ['folder'] } },
  { name: 'chip_datasheet', description: 'Write the datasheet of the chip as one HTML page (open it and print it to PDF): description, features, block diagram, pin-out, pin description, operating conditions, electrical characteristics from the last analog results and the build, typical application circuit, schematics of everything (transistors of the analog blocks, registers and operators of each Verilog module), package, die picture and checks. Texts come from the comments in the Verilog: the lines above the top module, and the comment behind each port.', input_schema: { type: 'object', properties: { file: { type: 'string', description: 'where to write it on this PC (default: the folder of the build, or the temporary folder)' }, about: { type: 'string', description: 'description text (default: the comment above the top module)' }, title: { type: 'string' }, subtitle: { type: 'string' } } } },
  { name: 'chip_finish', description: 'After a full chip build (build: "chip"). what "bonding": the bonding diagram for the packaging company (page and wire table; pad positions from the finished layout; checks wire length, angle and crossings). "tapeout": one list of what is ready and what is not before the chip goes to a foundry. "test": the test plan of the real chip (every measurement with its simulated value and limits) and an Arduino sketch that plays the testbench on the chip. measured { key: [value of chip 1, value of chip 2] } stores real measurements, which then appear in chip_datasheet: only numbers the user measured, never made-up ones.', input_schema: { type: 'object', properties: { what: { type: 'string', enum: ['bonding', 'tapeout', 'test'] }, board: { type: 'string', enum: ['pico', 'esp32', 'xiao'] }, folder: { type: 'string', description: 'where to write the files (default: the temporary folder)' }, measured: { type: 'object' } }, required: ['what'] } },
  { name: 'chip_analog_setup', description: 'Add the analog tools to the chip tools on this PC (once, after chip_setup): ngspice, the OpenVAF-reloaded model compiler and the compiled device models of the IHP SG13G2 130 nm process (about 550 MB, some six minutes). Returns at once; call chip_status until analog is true.', input_schema: { type: 'object', properties: {} } },
  { name: 'chip_analog_get', description: 'The analog design kept with the project (ChipPilot, Analog mode): the SPICE netlist, its sizes (every top-level .param), the test conditions, the targets, what the tool finds wrong before a run, and the last results. Workflow: chip_analog_set (netlist) → chip_analog_sim → change sizes with chip_analog_sim {params} until all_pass. Netlist rules: one .subckt for the amplifier with pins from inp inn (or in), out (or outp outn), vdd, vss, vref, ibias (the tests pull the bias current out of it); sizes as top-level .param used as {name}; no .control, .include, .lib or analysis lines; the tests call the amplifier x1, so ".nodeset v(x1.node)=0.6" lines help the DC solution. Use the devices of the chosen process (chip_process lists them). IHP devices (sub-circuits): sg13_lv_nmos / sg13_lv_pmos / sg13_hv_nmos / sg13_hv_pmos d g s b w= l= ng= m=; cap_cmim plus minus w= l= m= (1.5 fF/um2, PLUS on the driven node); rhigh / rppd / rsil a b bulk w= l= b=. A .param mismatch used on one input half lets the CMRR test use a slightly unequal pair.', input_schema: { type: 'object', properties: {} } },
  { name: 'chip_analog_set', description: 'Write the analog design of the project: netlist (whole SPICE text), params { name: "value" } to change sizes (.param values such as "2400u"), conditions { vdd, vref, ibias_ua, corner (tt ss ff sf fs), temp, f1, f2, fmains, hum_mv, offset_mv, ecg_mv, mismatch_pct }, targets { measure: { min, max } } for the measures idd_ua, power_uw, gain_db, f_hp, f_lp, noise_uv, nef, cmrr_db, psrr_db, ecg_gain_db, ecg_out_mvpp. Returns the findings.', input_schema: { type: 'object', properties: { netlist: { type: 'string' }, name: { type: 'string', description: 'file name, for example ecg_amp.sp' }, process: { type: 'string', description: 'the chip process: ihp-sg13g2 (built in) or the id of a private process profile on this PC (chip_status lists them)' }, template: { type: 'string', description: 'start from a ready, simulated design of the library, by its id (netlist, tests and targets are set): see chip_library; for example ecg_amp, comp_strongarm, opamp_miller, sar6, dco_ring, ook_tx140' }, tests: { type: 'array', items: { type: 'string', enum: ['op', 'ac', 'noise', 'cmrr', 'psrr', 'tran'] }, description: 'the built-in amplifier tests to run ([] = only own tests; the pins may then have any names)' }, own_tests: { type: 'string', description: 'own tests for circuits the amplifier tests do not fit, as ngspice text in blocks: "=== TEST: name ===" lines "=== END ===". A test has supplies, sources, the block as X1, an analysis (op, dc, ac, tran, noise), meas / let / print for numbers (every printed name = value becomes a measure a target can check) and plot for curves. The tool adds models, netlist and temperature. No < > | characters.' }, params: { type: 'object', description: '{ "w_in": "2400u", "l_ld": "100u" }' }, conditions: { type: 'object' }, targets: { type: 'object', description: '{ "noise_uv": { "max": 1.5 }, "gain_db": { "min": 38, "max": 42 } } (null removes a target)' } } } },
  { name: 'chip_library', description: 'The library of ready blocks for chips. analog: op-amps, amplifiers, comparators, detectors, ADC / DAC, references, oscillators, filters, on-off keying transmitter and receiver (transistor level, several architectures each; load one with chip_analog_set { template: id }). digital: RISC-V processor and microcontroller, UART, SPI, I2C, RAM, FIFO, cache, neural network accelerators, filters, FFT, AES, buses, frequency-locked loop … (Verilog with testbench; add one with chip_add_block). Give an id to get everything about one block.', input_schema: { type: 'object', properties: { kind: { type: 'string', enum: ['analog', 'digital'] }, id: { type: 'string' } } } },
  { name: 'chip_add_block', description: 'Put a digital block of the library (chip_library) into the chip design. Default: adds its Verilog to the files that are there; then instantiate it in your top module. as_design: true makes it the design itself, with its testbench, top, clock and period (replaces all files).', input_schema: { type: 'object', properties: { id: { type: 'string' }, as_design: { type: 'boolean' } }, required: ['id'] } },
  { name: 'chip_analog_tune', description: 'Automatic sizing of the analog design: tries a few hundred variants of the sizes with the simulator until every target passes (one to five minutes) and keeps the best sizes in the project. Use it after the circuit, the process or a target changed. ranges { name: ["1u", "20u"] } says which sizes may change and how far (default: the ranges of the template, else a quarter to four times the present size). Waits up to 45 s; if it is still running call it again with wait: true. stop: true ends it after the round.', input_schema: { type: 'object', properties: { ranges: { type: 'object' }, rounds: { type: 'number', description: 'default 12, max 40' }, wait: { type: 'boolean', description: 'only wait for the running one' }, stop: { type: 'boolean' } } } },
  { name: 'chip_analog_spread', description: 'Does the analog design still work on a real chip? kind "corners": every process corner, cold and hot, with a low and a high supply (21 runs). kind "monte_carlo": random chips with the foundry\'s statistical models (process variation and mismatch), giving the yield. Every target gets its lowest, typical and highest value, how many runs pass and where the worst one is. with_wiring: true uses the resistance and capacitance of the layout (chip_analog_layout first). Waits up to 45 s; if it is still running call it again with wait: true.', input_schema: { type: 'object', properties: { kind: { type: 'string', enum: ['corners', 'monte_carlo'] }, runs: { type: 'number', description: 'chips for monte_carlo: default 50, max 1000' }, temps: { type: 'array', items: { type: 'number' }, description: 'temperatures for the corners, default [-20, 85]' }, supply_pct: { type: 'number', description: 'supply tolerance for the corners in percent, default 10' }, with_wiring: { type: 'boolean' }, wait: { type: 'boolean' }, stop: { type: 'boolean' } } } },
  { name: 'chip_analog_floorplan', description: 'The floor plan of the analog design without drawing the layout (a few seconds): every device at its real size, the area, the length of the signal wires, and which devices have to match (input pairs, mirrors, cross-coupled pairs, equal resistors and capacitors) with what is wrong with them. auto: true finds a floor plan: matched devices interleaved around a common centre, unused devices at both ends of an input pair, short wires, small area (devices with an even number of fingers are split into two units for this). rows sets it by hand, bottom row first: "xm1" = all units, "xm1.2" = the second unit, "%xm1" = an unused copy, for example [["%xm1","xm1.1","xm2.1","xm2.2","xm1.2","%xm1"],["xm3","xm4"]]. split { "xm1": 2 } draws a transistor as equal units. The result is kept with the project; chip_analog_layout then draws it.', input_schema: { type: 'object', properties: { auto: { type: 'boolean' }, dummies: { type: 'string', enum: ['pairs', 'all', 'none'], description: 'for auto: unused devices at both ends of input pairs (default), of all matched transistors, or none' }, rows: { type: 'array', items: { type: 'array', items: { type: 'string' } } }, split: { type: 'object', additionalProperties: { type: 'number' } } } } },
  { name: 'chip_analog_virtuoso', description: 'Export the analog design to Cadence Virtuoso: a folder with the finished layout (GDS and LEF, when chip_analog_layout drew this circuit), the LVS netlist (CDL), two SKILL scripts that build the schematic and the floor plan with the PCells of the user\'s own PDK, a Spectre netlist with a first test (spectre/), Calibre run files for DRC and LVS (calibre/), and a README with the steps. The scripts only make new cellviews. They were tested against an imitation of the database, not inside Virtuoso; the Spectre and Calibre files were not run in those tools: say so.', input_schema: { type: 'object', required: ['library', 'device_library'], properties: { library: { type: 'string', description: 'the Virtuoso library that gets the cell' }, device_library: { type: 'string', description: 'the device library of the PDK as the Library Manager shows it, for example SG13_dev' }, map: { type: 'object', description: 'names in another PDK, by the device name in the netlist: { "sg13_lv_nmos": { "cell": "nch", "w": "w", "l": "l", "fingers": "nf", "mult": "m" } }; "" = the cell has no such parameter. Only names the user gives', additionalProperties: { type: 'object' } }, spectre_models: { type: 'string', description: 'path of the Spectre model file of the PDK on the machine with Spectre' }, model_section: { type: 'string', description: 'its section, default tt' }, calibre_drc_rules: { type: 'string', description: 'path of the Calibre DRC rule file there' }, calibre_lvs_rules: { type: 'string' }, folder: { type: 'string', description: 'where to write the files (default: the temp folder)' } } } },
  { name: 'chip_analog_layout', description: 'Draw the layout of the analog design and check it (about two minutes): every device is drawn for the chosen process, they are placed in rows and wired, then its DRC and LVS run. Returns clean (DRC 0 and LVS match), the size, the DRC violations (rule, text, places with the device next to them), the LVS result, the floor plan used, and the paths of the GDS, LEF and picture on this PC. rows sets the floor plan: [["xm1", "xm2"], ["xm3", "xm4"]] = rows bottom to top, devices left to right by instance name (others are placed automatically). The netlist may only use devices of the process (no plain R or C), with whole numbers for m. use_in_chip: true also adds the block to the digital design of the project (a blackbox module and the block entry), so a chip build places it and gives its pins analog pads. Fix violations by changing sizes (chip_analog_set) or the floor plan and call again.', input_schema: { type: 'object', properties: { rows: { type: 'array', items: { type: 'array', items: { type: 'string' } } }, use_in_chip: { type: 'boolean' } } } },
  { name: 'chip_analog_sim', description: 'Simulate the analog design (own tests may use a Verilog module of the project as an X element, e.g. "XD clk rst_n cmp d3 d2 d1 d0 my_logic": ports in order, buses from the highest bit down; its gates then run together with the transistors) with ngspice and the device models of the chosen process (about 20 s for all tests): supply current and power (op), gain and bandwidth (ac), input noise over the band (noise), CMRR and PSRR at the mains frequency (cmrr, psrr), and an ECG signal with mains hum and electrode offset (tran). params { name: "value" } changes sizes first (kept with the project). Returns every measure with its target and pass / fail, all_pass, and warnings (for example a DC point that did not converge). Size the circuit by calling it again with other params until all_pass is true.', input_schema: { type: 'object', properties: { params: { type: 'object', description: 'sizes to change before the run: { "w_in": "2400u" }' }, tests: { type: 'array', items: { type: 'string', enum: ['op', 'ac', 'noise', 'cmrr', 'psrr', 'tran'] }, description: 'default: all' }, with_wiring: { type: 'boolean', description: 'simulate with the resistance and capacitance of the wiring of the layout (needs chip_analog_layout of this very netlist first)' }, curves: { type: 'boolean', description: 'also return the curves (gain, noise spectrum, transient) as about 60 points each' } } } },
];
// every tool takes `project`: the call works on that project (it becomes the current one) — no guessing after a restart
const PROJECT_ARG = { type: 'string', description: 'Project id (or exact name) this call works on; it becomes the current project. Pass it in every call.' };
const NO_PROJECT_ARG = new Set(['compare_firmware_pins', 'list_projects', 'open_project', 'create_project', 'job_status', 'cancel_job', 'export_parts', 'import_parts', 'import_folder', 'import_kicad', 'find_board_code']);
const makeTools = () => [...EXTRA, ...Engine.TOOLS.filter(t => !EXTRA.some(x => x.name === t.name)).map(t => ({ name: t.name, description: t.description, input_schema: t.input_schema }))]
  .map(t => NO_PROJECT_ARG.has(t.name) ? t : Object.assign({}, t, { input_schema: Object.assign({}, t.input_schema, { properties: Object.assign({ project: PROJECT_ARG }, t.input_schema.properties || {}) }) }));
// tools that need no project at all
let TOOLS = makeTools();
const NO_PROJECT = new Set(['chip_status', 'chip_setup', 'chip_analog_setup', 'chip_cancel', 'compare_firmware_pins', 'search_parts', 'web_search', 'web_fetch', 'list_my_parts', 'enclosure_script_help', 'list_batteries']);
let RO = new Set(Engine.TOOLS.filter(t => t.ro).map(t => t.name));

// the code this server runs vs. the files on disk: an update while it runs is not in its tool list — say so
const CODE_FILES = ['js/engine.js', 'js/firmware.js', 'js/shape3d.js', 'mcp/circuitpilot-mcp.mjs'].map(f => path.join(ROOT, f)), mtime = f => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };
const CODE_AT_START = CODE_FILES.map(mtime);
// the app's engine files (js/): when they change, the engine is loaded again in place (new tools and options at once;
// running jobs keep their own worker). Only a change of this file itself still needs a restart.
const ENGINE_FILES = fs.readdirSync(path.join(ROOT, 'js')).filter(f => f.endsWith('.js')).map(f => path.join(ROOT, 'js', f));
let engineAt = Math.max(...ENGINE_FILES.map(mtime)), engineChecked = 0;
function reloadEngine() {
  if (Date.now() - engineChecked < 3000) return false; engineChecked = Date.now();
  const now = Math.max(...ENGINE_FILES.map(mtime)); if (now <= engineAt + 500) return false;
  try {
    const c = loadEngine(ROOT, log); ctx = c; ({ Engine, Model, Pcb, Cnc } = c);
    Object.assign(Engine.env, ENV); TOOLS = makeTools(); RO = new Set(Engine.TOOLS.filter(t => t.ro).map(t => t.name));
    engineAt = now; CODE_FILES.forEach((f, i) => { if (!/circuitpilot-mcp\.mjs$/.test(f)) CODE_AT_START[i] = mtime(f); });
    log('engine reloaded (app code changed): ' + TOOLS.length + ' tools'); return true;
  } catch (e) { log('engine reload failed, keeping the loaded one:', e); engineAt = now; return false; }
}
const outdated = () => CODE_FILES.some((f, i) => mtime(f) > CODE_AT_START[i] + 1000);
// which projects.db the running server uses, and the other one a project may be in (two databases on this PC)
async function dbInUse() { try { const v = await api('GET', '/api/version'); return v.data_dir ? path.join(v.data_dir, 'projects.db') : 'the server\'s database'; } catch { return 'the server\'s database'; } }
async function otherDbHint() {
  try {
    const v = await api('GET', '/api/version'), cur = path.resolve(v.data_dir || '').toLowerCase();
    const other = [ROOT, APP_DATA_DIR].find(d => path.resolve(d).toLowerCase() !== cur && fs.existsSync(path.join(d, 'projects.db')));
    return other ? ` There is another database at ${path.join(other, 'projects.db')}: if the project is there, the server is on the wrong one — restart it with CP_DATA_DIR=${other}.` : '';
  } catch { return ''; }
}
// ---------- ChipPilot: the chip design of the project, simulation and builds (they run in the app: /api/chip-tools) ----------
const ChipPilot = createRequire(import.meta.url)('../js/chippilot.js');
const ChipAnalog = createRequire(import.meta.url)('../js/chipanalog.js');
const ChipBoard = createRequire(import.meta.url)('../js/chipboard.js');
const ChipTape = createRequire(import.meta.url)('../js/chiptape.js');
const ChipFloor = createRequire(import.meta.url)('../js/chipfloor.js'), ChipVirtuoso = createRequire(import.meta.url)('../js/chipvirtuoso.js'), ChipCadence = createRequire(import.meta.url)('../js/chipcadence.js');
const PanelPilot = createRequire(import.meta.url)('../js/panelpilot.js'), FlexPilot = createRequire(import.meta.url)('../js/flexpilot.js'), SensorPilot = createRequire(import.meta.url)('../js/sensorpilot.js'), IpPilot = createRequire(import.meta.url)('../js/ippilot.js'), SignalPilot = createRequire(import.meta.url)('../js/signalpilot.js'), ThermalPilot = createRequire(import.meta.url)('../js/thermalpilot.js');
async function chipApi(op, body) {
  const r = await fetch(BASE + '/api/chip-tools/' + op, { method: 'POST', headers: Object.assign({ 'content-type': 'application/json', 'X-CircuitPilot-App': '1' }, headers), body: JSON.stringify(body || {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || (r.status === 404 ? 'This CircuitPilot server has no chip tools (update the app)' : 'chip tools: ' + r.statusText));
  return j;
}
// the chip settings of the loaded project (as the ChipPilot window keeps them in the design)
function chipCfg() {
  const c = Object.assign({ files: {}, top: '', clock: '', period: 20, pdk: 'sky130A', util: 40, die: '', last: '', kind: 'core', drive: 16, blocks: [], extra: '' }, JSON.parse(JSON.stringify((Model.S.pilots && Model.S.pilots.chip) || {})));
  if (!c.files || typeof c.files !== 'object') c.files = {};
  return c;
}
// the analog design of the loaded project, as ChipPilot's Analog mode keeps it
function analogCfg() {
  const c = chipCfg(), a = Object.assign({ name: 'ecg_amp.sp', netlist: ChipAnalog.ECG_DRAFT, cond: {}, targets: JSON.parse(JSON.stringify(ChipAnalog.TARGETS)), tests: Object.keys(ChipAnalog.TESTS), chat: [], last: null }, c.analog || {});
  c.analog = a; return { c, a };
}
function analogView(a) {
  const chk = ChipAnalog.check(a.netlist, !(a.tests || []).length);
  return { name: a.name, process: a.process || 'ihp-sg13g2', tests: a.tests, own_tests: a.own || undefined, amplifier: chk.top || null, pins: chk.ports, params: ChipAnalog.params(a.netlist), conditions: Object.assign({}, ChipAnalog.COND, a.cond), targets: a.targets, findings: chk.problems };
}
const analogSave = c => Model.mutate(() => { if (!Model.S.pilots) Model.S.pilots = {}; Model.S.pilots.chip = c; });
// one process for the whole chip: the analog circuit moves with it, blocks drawn for another process are taken out
function chooseProcess(c, id, list) {
  const to = list.find(p => p.id === id && !(p.broken || []).length), pdk = ['sky130A', 'gf180mcuD', 'ihp-sg13g2'].includes(id); if (!to && !pdk) throw new Error('No process ' + id + '. Processes: ' + list.map(p => p.id).join(', '));
  const a = c.analog || (c.analog = {}), was = a.process || 'ihp-sg13g2', from = list.find(p => p.id === was), notes = [];
  if (pdk) c.pdk = id; if (c.kind === 'chip' && pdk && !ChipPilot.PADS[id]) { c.kind = 'core'; notes.push(id + ' has no pad ring here yet: the build is a core block'); }
  if (was !== id) {
    const old = (c.blocks || []).filter(b => (b.process || 'ihp-sg13g2') !== id); if (old.length) { c.blocks = c.blocks.filter(b => !old.includes(b)); notes.push('taken out, because drawn for another process: ' + old.map(b => b.name).join(', ')); }
    if (a.netlist && from && to) { const names = new Set(from.devices.map(d => d.name)); if (ChipAnalog.usedWords(a.netlist).some(w => names.has(w))) notes.push(ChipAnalog.moveDesign(a, from, to)); }
    Object.assign(a, { process: id, last: null, lay: null, wired: null, spread: null, rows: null, split: null, floor: null, floorKey: null });
  }
  c.pdkSet = true; return notes;
}
const processList = async () => (await chipApi('processes', {})).processes || [];
function analogApply(a, input) {
  if (input.template) {
    a.rows = a.split = a.floor = a.floorKey = null;
    const t = input.template === 'ecg_amp' ? { name: 'ecg_amp.sp', netlist: ChipAnalog.ECG_DRAFT, tests: Object.keys(ChipAnalog.TESTS), own: '', cond: {}, targets: ChipAnalog.TARGETS } : ChipAnalog.TEMPLATES[input.template];
    a.template = input.template === 'ecg_amp' ? null : input.template; a.tune = JSON.parse(JSON.stringify((t && t.tune) || {}));
    if (!t) throw new Error('Unknown template. Templates: ecg_amp, ' + Object.keys(ChipAnalog.TEMPLATES).join(', '));
    a.moved = ''; Object.assign(a, { name: t.name, netlist: t.netlist, tests: t.tests.slice(), own: t.own, cond: Object.assign({}, t.cond), targets: JSON.parse(JSON.stringify(t.targets)), rows: null });
  }
  if (Array.isArray(input.tests)) a.tests = input.tests.filter(t => ChipAnalog.TESTS[t]);
  if (typeof input.own_tests === 'string') a.own = input.own_tests;
  if (typeof input.netlist === 'string') { a.netlist = input.netlist; if (input.name) a.name = String(input.name).replace(/[^\w.-]/g, '_').slice(0, 60); }
  const known = ChipAnalog.params(a.netlist), unknown = [];
  for (const [k, v] of Object.entries(input.params || {})) { if (k.toLowerCase() in known) a.netlist = ChipAnalog.setParam(a.netlist, k.toLowerCase(), String(v).trim()); else unknown.push(k); }
  if (unknown.length) throw new Error(`No such .param in the netlist: ${unknown.join(', ')}. Parameters: ${Object.keys(known).join(', ')}`);
  for (const [k, v] of Object.entries(input.conditions || {})) { if (!(k in ChipAnalog.COND)) throw new Error(`Unknown condition ${k}. Conditions: ${Object.keys(ChipAnalog.COND).join(', ')}`); a.cond = Object.assign({}, a.cond, { [k]: k === 'corner' ? String(v) : +v }); }
  for (const [k, t] of Object.entries(input.targets || {})) { if (!/^[a-z_]\w*$/i.test(k)) throw new Error(`A measure name is a plain word, not ${k}`); a.targets = Object.assign({}, a.targets); if (t == null) delete a.targets[k]; else a.targets[k] = Object.fromEntries(['min', 'max'].filter(w => t[w] != null && isFinite(+t[w])).map(w => [w, +t[w]])); }
}
function chipView(c) {
  const mods = ChipPilot.modules(ChipPilot.designOnly(c.files)), top = mods.find(m => m.name === c.top), tb = ChipPilot.benchOf(c.files, c.top);
  const out = { top: c.top || null, clock: c.clock || null, period_ns: +c.period, process: c.pdk, build: c.kind, modules: mods.map(m => m.name), testbench: tb ? tb.file : null,
    ports: top ? top.ports.map(p => `${p.dir} ${p.width ? p.width + ' ' : ''}${p.name}`) : [], findings: Object.keys(c.files).length ? ChipPilot.check(c).map(i => `${i.level}: ${i.text}`) : ['no Verilog yet: chip_set_design'] };
  if (c.kind === 'chip' && top) { const ch = ChipPilot.makeChip(top, { pdk: c.pdk, clock: c.clock || '', drive: c.drive }); if (ch.errors.length) out.findings.push(...ch.errors.map(e => 'error: ' + e)); else out.chip = { pads: ch.signals + ch.supplies, signal_pads: ch.signals, analog_pads: ch.analog, supply_pads: ch.supplies, die_um: ch.die, pad_ring: ch.pads }; }
  if (!tb && Object.keys(c.files).length) out.findings.push(`note: no testbench (${c.top || 'design'}_tb.v), so chip_simulate cannot run`);
  return out;
}
async function chipJob(id, waitS = 0) {
  let j = await chipApi('job', { id, metrics: 1, tail: 3000 });
  for (const end = Date.now() + waitS * 1000; j.state === 'running' && Date.now() < end;) { await new Promise(r => setTimeout(r, 2500)); j = await chipApi('job', { id, metrics: 1, tail: 3000 }); }
  const p = ChipPilot.progress(j), out = { id, state: j.state, kind: j.to ? 'check (synthesis only)' : j.full ? 'full chip' : 'core block', top: j.top, process: j.pdk, seconds: j.seconds };
  if (j.state === 'running') return Object.assign(out, { step: p.label, percent: Math.round(p.done * 100), next: 'chip_job {wait_seconds: 50} until state is done or failed' });
  const s = ChipPilot.summary(j.metrics, j);
  if (j.state === 'done') {
    Object.assign(out, { cells: s.cells, cell_area_um2: s.cellArea, die_um: s.w ? [+s.w.toFixed(2), +s.h.toFixed(2)] : null, pads: j.pads || undefined, fastest_clock_MHz: s.fmax ? +s.fmax.toFixed(1) : null, setup_slack_ns: s.setup, hold_slack_ns: s.hold, power_W: s.power, wire_length_um: s.wire,
      checks: Object.fromEntries([['magic_drc', s.drc], ['klayout_drc', s.kdrc], ['routing', s.routeDrc], ['lvs', s.lvs], ['antenna', s.antenna], ['klayout_antenna', s.kantenna], ['density', s.density], ['xor', s.xor], ['setup_paths', s.setupViol], ['hold_paths', s.holdViol]].filter(c => c[1] != null)),
      clean: j.to ? undefined : s.clean, problems: s.problems, cells_used: j.cells, warnings: (j.warnings || []).slice(0, 8), direct_pins: j.direct || undefined });
    out.files = {};
    for (const k of j.files || []) { try { out.files[k] = (await chipApi('file', { id, kind: k, path_only: true })).path; } catch { } }
  } else Object.assign(out, { step: j.step, error: String(j.error || '').slice(-3000), log: String(j.log || '').slice(-1500) });
  return out;
}

async function callTool(name, input = {}) {
  if (input.project != null && input.project !== '' && !NO_PROJECT_ARG.has(name)) {
    const ref = input.project; input = Object.assign({}, input); delete input.project;
    const p = await resolveProject(ref);
    if (p) { if (p.id !== currentId) { setCurrent(p.id); await showProject(p.id); } }
    else if (name === 'restore_project_version' && /^[\w.-]{4,80}$/.test(String(ref))) setCurrent(String(ref));   // a deleted project
    else throw new Error(`No project "${ref}" in ${await dbInUse()} — list_projects shows the projects (ids and names).${await otherDbHint()}`);
  }
  if (isLong(name, input)) { const j = await startJob(name, input); return awaitJob(j, JOB_WAIT); }
  switch (name) {
    case 'save_to_github': return saveToGithub(input);
    case 'add_to_report': return withProject(async () => {
      const S = Model.S, file = path.resolve(String(input.path || path.join(os.homedir(), 'Documents', 'CircuitPilot exports', 'report.json'))), kind = input.kind || 'design';
      const st = S.board.w ? Pcb.status() : null, d = S.board.w ? Pcb.drc() : null, doc = S.doc || {}, notes = S.notes || {};
      const design = Object.assign({ project: S.name || 'Untitled', id: S.id, updated: new Date().toISOString().slice(0, 16),
        board: S.board.w ? `${S.board.w} x ${S.board.h} mm, ${(S.board.shape && S.board.shape.type) || 'rect'}, ${Pcb.rules().layers} layers` : null,
        parts: S.components.length, nets: Object.keys(S.nets).length, routed: st ? `${st.routed}/${st.nets}` : null, vias: st ? st.vias : null, track_mm: st ? st.trace_length_mm : null,
        drc: d ? d.summary : null, via_sizes: S.board.w ? Pcb.viaSummary() : null, title: doc.title || null, tagline: doc.subtitle || doc.tagline || null, description: doc.description || null, notes: notes.values && Object.keys(notes.values).length ? notes.values : undefined }, input.extra || {});
      const finding = Object.assign({ project: S.name || 'Untitled', id: S.id, date: new Date().toISOString().slice(0, 16), title: input.title || '', text: input.text || '', severity: input.severity || 'info' }, input.extra || {});
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (/\.md$/i.test(file)) {
        const md = kind === 'design'
          ? `\n## ${design.project}\n\n${Object.entries(design).filter(([k, v]) => v != null && k !== 'project').map(([k, v]) => `- **${k}**: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join('\n')}\n`
          : `\n### ${finding.severity.toUpperCase()}: ${finding.title || finding.project}\n\n${finding.project} · ${finding.date}\n\n${finding.text}\n`;
        fs.appendFileSync(file, md); return { file, added: kind };
      }
      let R = { designs: [], findings: [] }; try { R = Object.assign(R, JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { }
      if (kind === 'design') { const i = R.designs.findIndex(x => x.id === S.id); if (i >= 0) R.designs[i] = design; else R.designs.push(design); }
      else R.findings.push(finding);
      fs.writeFileSync(file, JSON.stringify(R, null, 1));
      return { file, kind, designs: R.designs.length, findings: R.findings.length, entry: kind === 'design' ? design : finding };
    }, false, 'add_to_report');
    case 'import_folder': {
      const root = path.resolve(String(input.path || '')); if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error('No folder ' + root);
      const SKIP = /^(node_modules|\.git|__pycache__|dist|build)$/i, files = [];
      const walk = (dir, depth) => {
        let ents = []; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const e of ents) {
          const p = path.join(dir, e.name);
          if (e.isDirectory()) { if (input.recursive !== false && depth < 12 && !SKIP.test(e.name)) walk(p, depth + 1); }
          else if (/\.json$/i.test(e.name) && files.length < 5000) files.push(p);
        }
      };
      walk(root, 0);
      const existing = await api('GET', '/api/projects'), found = [], skipped = [];
      for (const f of files) {
        const rel = path.relative(root, f).replace(/\\/g, '/');
        let d; try { if (fs.statSync(f).size > 30e6) throw new Error('too big'); d = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { skipped.push(rel + ' (' + (e.message === 'too big' ? 'too big' : 'not valid JSON') + ')'); continue; }
        let kind = null, name = null, parts = null;
        if (d && Array.isArray(d.components) && d.nets && typeof d.nets === 'object') { kind = 'circuitpilot'; name = d.name; parts = d.components.length; }
        else { const ee = ctx.EasyEDA.isEasyEDA(d); if (ee === 'schematic') { skipped.push(rel + ' (EasyEDA schematic: import its PCB file)'); continue; } if (ee) { kind = 'easyeda'; name = (d.head && d.head.title) || d.title || null; } }
        if (!kind) { skipped.push(rel + ' (not a project)'); continue; }
        name = name || path.basename(f).replace(/\.circuit\.json$|\.json$/i, '');
        const dup = existing.some(p => (p.name || '') === name && (kind !== 'circuitpilot' || p.parts === parts));   // EasyEDA: same name
        found.push({ file: rel, kind, name, parts, already_in_circuitpilot: dup || undefined, d });
      }
      const todo = found.filter(x => !(x.already_in_circuitpilot && input.skip_existing !== false));
      const list = x => ({ file: x.file, kind: x.kind === 'circuitpilot' ? 'CircuitPilot project' : 'EasyEDA PCB', name: x.name, parts: x.parts == null ? undefined : x.parts, already_in_circuitpilot: x.already_in_circuitpilot });
      if (input.dry_run) return { folder: root, json_files: files.length, would_import: todo.map(list), already_there: found.filter(x => !todo.includes(x)).map(list), skipped: skipped.slice(0, 50) };
      const imported = [], failed = [];
      for (const x of todo) {
        try {
          let data;
          if (x.kind === 'circuitpilot') { data = JSON.parse(JSON.stringify(x.d)); delete data.id; data.name = x.name; }
          else { const nd = Model.blank(); nd.name = x.name; Model.load(nd); ctx.EasyEDA.importPcb(x.d); data = JSON.parse(Model.snapshot()); delete data.id; }
          const r = await api('PUT', '/api/projects/', data); imported.push({ id: r.id, name: x.name, file: x.file, parts: data.components.length });
        } catch (e) { failed.push(x.file + ': ' + e.message); }
      }
      if (imported.length) { setCurrent(imported[0].id); await showProject(imported[0].id); }
      return { folder: root, json_files: files.length, imported, already_there: found.filter(x => !todo.includes(x)).map(x => x.file), failed: failed.length ? failed : undefined, skipped: skipped.slice(0, 50), current: imported.length ? imported[0].id : undefined };
    }
    case 'find_board_code': {
      const fc = Pcb.parseFabCode(input.code); if (!fc) throw new Error('not a board code — it looks like CP-K7Q2M R3 (CP-, 5 letters / digits, optional -PCB number, optional R + revision)');
      const ps = (await api('GET', '/api/projects')).filter(p => p.code === fc.id && !p.asmade);   // the original, not its as-made copies
      if (!ps.length) return { code: fc.id, found: false, hint: 'No project on this PC has this code (it may be in another CircuitPilot database, GitHub or Google Drive: load / sync them first)' };
      const p = ps[0], d = await api('GET', '/api/projects/' + p.id), revs = (d.fab && d.fab.revs) || [], no = fc.pcb || 1;
      const multi = revs.some(r => (r.pcb || 1) > 1) || (d.pcbs || []).length > 1, codeOf = n => fc.id + (multi || n > 1 ? '-' + n : '');
      const mine = revs.filter(r => (r.pcb || 1) === no), want = fc.rev ? mine.find(r => r.rev === fc.rev) : mine[mine.length - 1];
      const out = { code: codeOf(no), found: true, project: p.id, name: p.name, pcb: no, pcb_name: ((d.pcbs || [])[no - 1] || {}).name, revisions: mine.map(r => ({ rev: r.rev, made: new Date(r.at * 1000).toISOString(), via: r.via, parts: r.parts })), other_pcbs: [...new Set(revs.map(r => r.pcb || 1))].filter(n => n !== no).map(codeOf) };
      if (fc.rev && !want) out.note = 'This PCB has no R' + fc.rev;
      if (!input.open || !want) return out;
      if (want === mine[mine.length - 1]) {
        setCurrent(p.id); await showProject(p.id); Model.load(d);
        if (no > 1 || multi) { try { Pcb.selectPcb(no); } catch { } }
        if (Pcb.fabRevisions().some(r => r.pcb === no && r.rev === want.rev && r.current)) return Object.assign(out, { opened: p.id, as_made: 'the project as it is now is this revision' });
      }
      const snap = JSON.parse(want.snap); delete snap.id; snap.fab = { id: d.fab.id, asMade: { pcb: no, rev: want.rev, hash: want.hash }, revs: [] }; snap.name = (p.name || 'Untitled') + ' — ' + codeOf(no) + ' R' + want.rev + ' (as made)';
      const made = await api('PUT', '/api/projects/', snap); setCurrent(made.id); await showProject(made.id);
      return Object.assign(out, { opened: made.id, as_made: 'a separate copy of the design as R' + want.rev + ' was made (the project changed since)' });
    }
    case 'import_kicad': {
      const p = path.resolve(String(input.path || '')); if (!fs.existsSync(p)) throw new Error('No file or folder ' + p);
      const files = {}, want = n => /\.kicad_(pcb|sch|pro)$/i.test(n);
      if (fs.statSync(p).isDirectory()) {
        const walk = (dir, depth) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const q = path.join(dir, e.name); if (e.isDirectory()) { if (depth < 4 && !/^(\.git|node_modules|.*-backups)$/i.test(e.name)) walk(q, depth + 1); } else if (want(e.name)) files[path.relative(p, q).replace(/\\/g, '/')] = fs.readFileSync(q, 'utf8'); } };
        walk(p, 0);
      } else if (/\.zip$/i.test(p)) {
        // zip: central directory → stored / deflated entries
        const zlib = await import('node:zlib'), b = fs.readFileSync(p); let e = -1;
        for (let i = b.length - 22; i >= Math.max(0, b.length - 66000); i--) if (b.readUInt32LE(i) === 0x06054b50) { e = i; break; }
        if (e < 0) throw new Error('not a zip file');
        let q = b.readUInt32LE(e + 16); const n = b.readUInt16LE(e + 10);
        for (let k = 0; k < n && b.readUInt32LE(q) === 0x02014b50; k++) {
          const method = b.readUInt16LE(q + 10), cs = b.readUInt32LE(q + 20), nl = b.readUInt16LE(q + 28), xl = b.readUInt16LE(q + 30), cl = b.readUInt16LE(q + 32), off = b.readUInt32LE(q + 42);
          const name = b.toString('utf8', q + 46, q + 46 + nl); q += 46 + nl + xl + cl;
          if (!want(name) || /-backups\//i.test(name)) continue;
          const st = off + 30 + b.readUInt16LE(off + 26) + b.readUInt16LE(off + 28), raw = b.subarray(st, st + cs);
          files[name] = (method === 8 ? zlib.inflateRawSync(raw) : raw).toString('utf8');
        }
      } else if (/\.kicad_pcb$/i.test(p)) {
        const dir = path.dirname(p); files[path.basename(p)] = fs.readFileSync(p, 'utf8');
        for (const f of fs.readdirSync(dir)) if (/\.kicad_(sch|pro)$/i.test(f)) files[f] = fs.readFileSync(path.join(dir, f), 'utf8');
      } else throw new Error('give the KiCad project .zip, its folder or its .kicad_pcb');
      const pcbs = Object.keys(files).filter(n => /\.kicad_pcb$/i.test(n));
      if (!pcbs.length) throw new Error('no .kicad_pcb found in ' + p);
      if (pcbs.length > 1) for (const n of pcbs.slice(1)) delete files[n];   // the first board (the others are listed in the result)
      const nd = Model.blank(); nd.name = input.name || pcbs[0].split('/').pop().replace(/\.kicad_pcb$/i, ''); Model.load(nd);
      const r = ctx.KiCadImport.importProject(files); if (input.name) Model.S.name = input.name;
      const data = JSON.parse(Model.snapshot()); delete data.id;
      const saved = await api('PUT', '/api/projects/', data); setCurrent(saved.id); await showProject(saved.id);
      return Object.assign({ project: saved.id }, r, pcbs.length > 1 ? { other_boards_not_imported: pcbs.slice(1) } : {}, { next: 'run_drc to see what the fab rules flag; view_design {view: "pcb"} to look at it' });
    }
    case 'export_parts': {
      const lib = await api('GET', '/api/library'), want = Array.isArray(input.keys) && input.keys.length ? new Set(input.keys) : null;
      const parts = lib.filter(p => !want || want.has(p.key)), file = path.resolve(String(input.path || path.join(os.homedir(), 'Documents', 'CircuitPilot exports', 'my-library.json')));
      if (want) { const miss = [...want].filter(k => !parts.some(p => p.key === k)); if (miss.length) throw new Error('Not in My Library: ' + miss.join(', ')); }
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ format: 'circuitpilot-parts', version: 1, exported: new Date().toISOString(), parts }, null, 1));
      return { file, parts: parts.map(p => p.key) };
    }
    case 'import_parts': {
      const d = JSON.parse(fs.readFileSync(path.resolve(String(input.path)), 'utf8')), list = Array.isArray(d) ? d : Array.isArray(d.parts) ? d.parts : [d];
      const have = new Set((await api('GET', '/api/library')).map(p => p.key)), added = [], kept = [], bad = [];
      for (const p of list) {
        if (!p || !p.key || !Array.isArray(p.pins)) { bad.push(p && (p.key || p.name) || '?'); continue; }
        if (have.has(p.key) && !input.overwrite) { kept.push(p.key); continue; }
        await api('PUT', '/api/library/' + encodeURIComponent(p.key), p); added.push(p.key);
      }
      return { added, kept_existing: kept.length ? kept : undefined, invalid: bad.length ? bad : undefined };
    }
    case 'job_status': {
      if (!input.job_id) return [...jobs.values()].map(jobView);
      const j = jobs.get(String(input.job_id)); if (!j) throw new Error(`No job ${input.job_id} (jobs are forgotten an hour after they end, or when the MCP server restarts)`);
      return awaitJob(j, Math.min(55, Math.max(0, input.wait_s == null ? 50 : +input.wait_s)) * 1000);
    }
    case 'cancel_job': {
      const j = jobs.get(String(input.job_id)); if (!j) throw new Error(`No job ${input.job_id}`);
      if (j.status === 'running') { j.status = 'cancelled'; j.ended = Date.now(); try { j.worker && j.worker.terminate(); } catch { } }
      return jobView(j);
    }
    case 'copy_project': {
      const id = await ensureProject(), d = await api('GET', '/api/projects/' + id);
      delete d.id; delete d.fab; d.name = input.name || (d.name || 'Untitled') + ' (copy)';   // a copy is a new board: its own code
      const r = await api('PUT', '/api/projects/', d);
      if (input.open !== false) { setCurrent(r.id); await showProject(r.id); }
      return { copied: d.name, id: r.id, from: id, current: input.open !== false ? r.id : id };
    }
    case 'list_project_versions': {
      const id = await ensureProject().catch(() => null), meta = id ? await api('GET', '/api/projects/' + id + '/meta').catch(() => null) : null;
      const vs = id ? await api('GET', '/api/projects/' + id + '/versions').catch(() => []) : [];
      return { project: id, name: meta ? meta.name : undefined, versions: vs.map(v => ({ version: v.version, saved: new Date(v.saved * 1000).toISOString().slice(0, 19), parts: v.parts, name: v.name, reason: v.reason })), deleted_projects: (await api('GET', '/api/projects/_deleted').catch(() => [])).map(p => ({ id: p.id, name: p.name, parts: p.parts, deleted: new Date(p.deleted * 1000).toISOString().slice(0, 19) })) };
    }
    case 'restore_project_version': {
      const id = currentId || await ensureProject(); assertIdle(id, 'restoring');
      const r = await api('POST', '/api/projects/' + id + '/restore', { version: input.version });
      setCurrent(id); await showProject(id); return r;
    }
    case 'copy_block': {
      if (!input.to_project) return withProject(() => Engine.exec('copy_block', input, 'agent'), true, 'copy_block');
      const src = await ensureProject(), tgt = await resolveProject(input.to_project);
      if (!tgt) throw new Error(`No project "${input.to_project}"`);
      assertIdle(tgt.id, 'copy_block');
      Model.load(await api('GET', '/api/projects/' + src));
      const block = ctx.Blocks.extract(input.refs);
      Model.load(await api('GET', '/api/projects/' + tgt.id));
      const o = Object.assign({}, input); delete o.to_project; if (o.sch_offset == null) o.sch_offset = [0, 0]; if (!o.place) o.place = 'free';   // another board: the nearest free area
      const r = Model.mutate(() => ctx.Blocks.insert(block, o));
      await api('PUT', '/api/projects/' + tgt.id, JSON.parse(Model.snapshot()));
      return Object.assign({ from: src, to: tgt.id, to_name: tgt.name, note_current: 'The current project is still ' + src }, r);
    }
    case 'chip_status': { const st = await chipApi('status'); let runs = []; try { runs = (await chipApi('runs')).runs.slice(0, 8); } catch { } return { ready: st.ready, analog: !!st.analog, processes: (st.processes || []).map(p => ({ id: p.id, name: p.name, private: p.private, corners: p.corners, layout: p.layout, devices: p.devices.map(d => d.name), problems: (p.broken || []).length ? p.broken : undefined })), how: st.how || null, setting_up: st.setting_up, progress_percent: st.setting_up ? st.progress : undefined, need: st.need === 'wsl' ? 'Windows has WSL switched off: the user must press "Turn on WSL" in ChipPilot (administrator rights) and restart the PC' : undefined, error: st.error || undefined, log: st.setting_up || st.error ? String(st.log || '').split('\n').slice(-4).join('\n') : undefined, building: st.busy ? st.job : null, builds: runs, next: st.ready ? 'chip_set_design, chip_simulate, chip_build' : st.setting_up ? 'chip_status again in a minute' : 'chip_setup' }; }
    case 'chip_setup': { const st = await chipApi('setup'); return { setting_up: st.setting_up, ready: st.ready, error: st.error || undefined, next: 'chip_status until ready is true (the download is 1.5 GB)' }; }
    case 'chip_cancel': await chipApi('cancel', input.id ? { id: String(input.id) } : {}); return { cancelled: true };
    case 'chip_analog_setup': { const st = await chipApi('analog_setup'); return { setting_up: st.setting_up, ready: st.ready, analog: !!st.analog, error: st.error || undefined, next: 'chip_status until analog is true (about six minutes)' }; }
    case 'chip_analog_get': return withProject(() => { const { a } = analogCfg(); return Object.assign(analogView(a), { netlist: a.netlist, last_result: a.last ? { all_pass: a.last.all_pass, when: a.last.when, rows: (a.last.rows || []).map(r => ({ measure: r.key, label: r.label, value: r.value, unit: r.unit, min: r.min, max: r.max, pass: r.pass })), warnings: a.last.warnings } : null }); }, false);
    case 'chip_analog_set': { const plist = await processList().catch(() => []); return withProject(() => {
      const { c, a } = analogCfg(), ihp = plist.find(p => p.id === 'ihp-sg13g2');
      if (input.process && input.process !== (a.process || 'ihp-sg13g2')) chooseProcess(c, input.process, plist);
      if (input.template) { analogApply(a, { template: input.template }); const to = plist.find(p => p.id === a.process); if (to && ihp && to.id !== ihp.id) ChipAnalog.moveDesign(a, ihp, to); analogApply(a, Object.assign({}, input, { template: undefined })); } else analogApply(a, input);
      const moved = a.moved && (input.template || input.process) ? { moved: a.moved } : {}; a.last = null; analogSave(c); return Object.assign({ saved: a.name }, analogView(a), moved); }); }
    case 'chip_to_board': return withProject(async () => {
      const c = chipCfg();
      if (input.check_only) { const p = ChipBoard.pinout(c); if (p.error) throw new Error(p.error); const k = ChipBoard.circuit(p); return { package: p.package, body_mm: p.body, pins: p.pins.map(x => `${x.num} ${x.name}${x.note ? ': ' + x.note : ''}`), parts: k.parts.map(x => `${x.value}: ${x.why}`), header: k.header, notes: k.notes }; }
      const r = await ChipBoard.place(c, (n, i) => Engine.exec(n, i, 'agent'), (ref, key) => { const x = Model.comp(ref); return !!x && x.dbfp === key; });
      Model.mutate(() => { if (!Model.S.pilots) Model.S.pilots = {}; Model.S.pilots.chip = c; });
      return Object.assign(r, { next: 'run_erc, then generate_pcb (or place the parts yourself) and run_drc' });
    }, !input.check_only, 'chip_to_board');
    case 'chip_export_cadence': {
      const c = await withProject(() => chipCfg(), false); if (!String(input.folder || '').trim()) throw new Error('Name the folder to write to');
      const r = await ChipCadence.design(c, ChipPilot, { kit: input.kit || null, flow: input.tools === 'synopsys' ? 'synopsys' : 'cadence', get: async (name, kind) => Buffer.from((await chipApi('layout_file', { name, kind })).data, 'base64') }), dir = path.join(path.resolve(String(input.folder)), r.top + (input.tools === 'synopsys' ? '-synopsys' : '-cadence'));
      if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw new Error(`${dir} exists already and is not empty: name another folder`);
      for (const f of r.files) { const p = path.join(dir, f.name); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, f.bytes || f.text); }
      return { folder: dir, files: r.files.map(f => f.name), good_to_know: r.notes, next: 'Copy the folder to the machine with the tools, check setup.tcl, then: sh run.sh' };
    }
    case 'chip_voltage_drop': {
      const c = await withProject(() => chipCfg(), false), id = String(input.id || c.last || ((await chipApi('runs')).runs[0] || {}).id || ''); if (!id) throw new Error('No build yet');
      const r = await chipApi('irdrop', { id, cells: 24 });
      return { in_words: ChipPilot.dropText(r), power_mw: r.power_w != null ? r.power_w * 1000 : null, corner: r.corner, nets: r.nets.map(n => { const k = n.grid.indexOf(Math.max(...n.grid.filter(v => v != null))); return { net: n.net, supply_v: n.supply, worst_mv: n.worst_mv, average_mv: n.average_mv, percent: n.percent, worst_at_um: [+(n.box[0] + (k % n.nx + 0.5) * (n.box[2] - n.box[0]) / n.nx).toFixed(1), +(n.box[1] + (Math.floor(k / n.nx) + 0.5) * (n.box[3] - n.box[1]) / n.ny).toFixed(1)] }; }) };
    }
    case 'chip_analog_spec': {
      const a = await withProject(() => analogCfg().a, false), t = ChipAnalog.specTable(a, a.last), out = { result: t.all, checks_run: t.stages, rows: t.rows.map(x => ({ measure: x.label, unit: x.unit, min: x.min, max: x.max, simulation: x.typical, with_wiring: x.wired, corners: x.corners, monte_carlo: x.mc && { low: x.mc[0], high: x.mc[1], mean: x.mc[2], sigma: x.mc[3], passed: x.mc[4], runs: x.mc[5] }, state: x.state, fails_in: x.fails, not_run: x.open })) };
      if (input.folder) { const dir = path.resolve(String(input.folder)); fs.mkdirSync(dir, { recursive: true }); out.file = path.join(dir, String(a.name || 'design').replace(/\.\w+$/, '').replace(/[^\w.-]/g, '_') + '-specification.html'); fs.writeFileSync(out.file, ChipAnalog.specHtml(a, a.last, { date: new Date().toISOString().slice(0, 10) })); }
      return out;
    }
    case 'chip_export_tinytapeout': {
      const c = await withProject(() => chipCfg(), false), bad = ChipPilot.check(c).filter(i => i.level === 'error'); if (bad.length) throw new Error(bad.map(i => i.text).join(' '));
      const r = ChipPilot.tinyTapeout(c, { title: input.title, author: input.author, description: input.description, tiles: input.tiles }); if (r.error) throw new Error(r.error);
      const dir = path.join(path.resolve(String(input.folder || '')), r.top); if (!String(input.folder || '').trim()) throw new Error('Name the folder to write to'); if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw new Error(`${dir} exists already and is not empty: name another folder`);
      for (const [n, t] of Object.entries(r.files)) { const p = path.join(dir, n); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t); }
      return { folder: dir, top_module: r.top, files: Object.keys(r.files), pins: r.pins, good_to_know: r.notes };
    }
    case 'chip_check_gds': {
      const c = await withProject(() => chipCfg(), false), r = await chipApi('check_gds', { process: input.process || c.pdk, gds: path.resolve(String(input.gds || '')), top: input.top });
      return Object.assign({ in_words: ChipPilot.gdsCheckText(r) }, r);
    }
    case 'chip_ip': {
      const a = String(input.action || '');
      if (a === 'list') return { blocks: IpPilot.rows((await chipApi('ip_list')).items).map(r => ({ name: r.name, kind: r.kind, process: r.process, size: r.size, clean: r.clean, versions: r.versions, saved: r.newest.saved, notes: r.newest.notes, tags: r.tags, results: r.newest.results })) };
      if (a === 'save') { const c = await withProject(() => chipCfg(), false), body = input.block ? { block: String(input.block), process: (c.analog || {}).process || '' } : { id: String(input.id || c.last || '') }; if (input.notes) body.notes = input.notes; if (input.tags) body.tags = input.tags;
        if (!input.block && c.top) body.stub = IpPilot.stubOf(c.top, { modules: ChipPilot.modules(ChipPilot.designOnly(c.files || {})) }); return chipApi('ip_save', body); }
      if (a === 'note') return chipApi('ip_note', { name: input.name, version: input.version, notes: input.notes, tags: input.tags });
      if (a === 'remove') return chipApi('ip_remove', { name: input.name, version: input.version });
      if (a === 'use') { const m = await chipApi('ip_use', { name: input.name, version: input.version, replace: !!input.replace }); return withProject(() => { const r = IpPilot.useInChip(chipCfg(), m); if (r.error) throw new Error(r.error); Model.mutate(() => { if (!Model.S.pilots) Model.S.pilots = {}; Model.S.pilots.chip = r.cfg; }); return { used: m.name + ' ' + m.version, file: r.file, note: r.note, pins: m.pins }; }); }
      throw new Error('action: list, save, use, note or remove');
    }
    case 'sensor_front_end': {
      const base = SensorPilot.SENSORS[String(input.sensor || '')]; if (!base) throw new Error('sensor: one of ' + Object.keys(SensorPilot.SENSORS).join(', '));
      const s = Object.assign({}, base, input, { bits: input.bits || 12, vref: input.vref || 3.3, supply: input.supply || 3.3 }), r = SensorPilot.design(s);
      return r.ok ? { sensor: base.name, gain: r.gain, stages: r.stages, parts: r.parts, amplifier: r.amp && r.amp.name, noise_rms: r.noise && r.noise.total, noise_unit: r.noise && r.noise.unit, adc: r.adc, findings: r.findings, chip_targets: SensorPilot.chipTargets(r) || undefined } : { ok: false, findings: r.findings };
    }
    case 'panel_plan': return withProject(() => {
      const B = Model.S.board || {}; if (!(B.w > 0 && B.h > 0)) throw new Error('This project has no board yet: generate_pcb first');
      const fx = Model.S.pcb && Model.S.pcb.flex && Model.S.pcb.flex.on, board = { w: B.w, h: B.h, shape: (B.shape || {}).type || 'rect', flex: !!fx }, o = { maxW: input.max_w || 200, maxH: input.max_h || 150, qty: input.qty || 100, method: input.method || 'tabs', gap: input.gap != null ? input.gap : 2, rails: input.rails || 'lr', rail: input.rail != null ? input.rail : 5, rotate: input.rotate || 'auto', layers: +(Model.S.rules || {}).layers || 2 };
      const L = PanelPilot.layout(board, o), c = PanelPilot.cost(board, L, o.qty, o.layers, o);
      return { board_mm: [B.w, B.h], boards_per_panel: L.count, columns: L.nx, rows: L.ny, turned: !!L.rot, panel_mm: [L.w, L.h], used_percent: L.used, tabs: (L.tabs || []).length, cost: c, findings: PanelPilot.findings(board, L), order_settings: PanelPilot.notes(board, L, { name: Model.S.name, qty: o.qty }), other_sizes: input.compare ? PanelPilot.compare(board, o) : undefined };
    }, false);
    case 'signal_check': return withProject(() => {
      const B = Model.S.board || {}; if (!(B.w > 0 && B.h > 0)) throw new Error('This project has no board yet: generate_pcb and route_pcb first');
      const saved = (Model.S.pilots || {}).signal || {}, s = Object.assign({}, saved, ...['er', 'thickness', 'prepreg'].filter(k => input[k] > 0).map(k => ({ [k]: +input[k] })), { targets: Object.assign({}, saved.targets, input.targets), loads: Object.assign({}, saved.loads, input.loads) });
      if (input.save) Model.mutate(() => { if (!Model.S.pilots) Model.S.pilots = {}; Model.S.pilots.signal = s; });
      const h = {}; try { const idx = Model.pinIndex(), rast = new Map(); Object.assign(h, { rules: Pcb.rules(), thickness: Pcb.boardThickness(), planes: Pcb.planeMap(), boardPoly: Pcb.boardPoly(), keepouts: Pcb.keepouts(),
        pads: Pcb.placed().flatMap(c => Pcb.padsOf(c, idx)).filter(q => q.net).map(q => ({ key: q.key, ref: q.ref, net: q.net, x: q.x, y: q.y, w: q.w, h: q.h, layer: q.layer, drill: q.drill || 0 })),
        filled: (pr, x, y) => { let r = rast.get(pr); if (r === undefined) { try { r = Pcb.pourRaster(pr); } catch (e) { r = null; } rast.set(pr, r); } return r ? r.at(x, y) > 0 : null; } }); } catch (e) { }
      const r = SignalPilot.analyse(Model.S, s, h), n1 = v => v == null ? null : +(+v).toFixed(2);
      return { summary: r.summary, problems: r.bad, warnings: r.warn, method: r.method, findings: r.findings.slice(0, 60).map(f => ({ level: f.level, about: f.sec, net: f.net, text: f.text, do: f.fix })),
        nets: (r.nets || []).filter(n => n.target || n.z0).slice(0, 40).map(n => ({ net: n.net, kind: n.cls, layer: n.layer, width_mm: n1(n.w), ohm: n1(n.z0), target_ohm: n.target || null, width_for_target_mm: n1(n.wFor), length_mm: n1(n.len) })),
        pairs: (r.pairs || []).slice(0, 20).map(q => ({ pair: [q.p, q.n], length_mm: [n1(q.lenP), n1(q.lenN)], mismatch_mm: n1(q.diff), ohm: n1(q.zdiff) })),
        supplies: (r.supply || []).slice(0, 20).map(q => ({ net: q.net, worst_drop_mv: q.worst != null ? n1(q.worst * 1000) : null, note: q.note })) };
    }, !!input.save);
    case 'thermal_map': return withProject(() => {
      const B = Model.S.board || {}; if (!(B.w > 0 && B.h > 0)) throw new Error('This project has no board yet: generate_pcb first');
      const T = ThermalPilot, saved = (Model.S.pilots || {}).thermal || {}, s = Object.assign({}, T.DEF, saved, { power: Object.assign({}, saved.power, input.powers) }); if (input.ambient != null && isFinite(+input.ambient)) s.ambient = +input.ambient; if (T.AIR[input.air]) s.air = input.air; if (!T.AIR[s.air]) s.air = 'still';
      if (input.save) Model.mutate(() => { if (!Model.S.pilots) Model.S.pilots = {}; Model.S.pilots.thermal = Object.assign({}, saved, { power: s.power, ambient: s.ambient, air: s.air }); });
      const idx = Model.pinIndex(), tryIt = (f, d) => { try { const v = f(); return v == null ? d : v; } catch (e) { return d; } };
      const Mo = T.fromDesign(Model.S, { poly: tryIt(() => Pcb.boardPoly(), null), placed: tryIt(() => Pcb.placed(), null), box: c => Pcb.fpBox(c, 0), pads: c => Pcb.padsOf(c, idx), rules: tryIt(() => Pcb.rules(), null), planes: tryIt(() => Pcb.planeMap(), null), thickness: tryIt(() => Pcb.boardThickness(), 1.6), pour: pr => { const r = Pcb.pourRaster(pr); return r && r.at ? { at: (x, y) => r.at(x, y) > 0 } : null; } });
      const parts = Mo.parts.map(q => Object.assign({}, q, { power: Math.max(0, +s.power[q.ref] || 0) / 1000, from: s.power[q.ref] != null ? 'you' : 'none', how: '' })), total = parts.reduce((a, q) => a + q.power, 0);
      if (!(total > 0)) return { error: 'No part has a power yet. Give powers: {ref: milliwatts} for the parts that make heat.', parts: parts.map(q => q.ref) };
      const F = T.solve(Mo.board, Mo.copper, parts.map(q => ({ box: q.box, w: q.power })), { h: T.AIR[s.air].h }), rows = T.assess(parts, F, s, { vias: Mo.vias, tracks: Mo.tracks }), st = T.stats(F), n1 = v => v == null || !isFinite(v) ? null : +(+v).toFixed(1);
      return { ambient_c: s.ambient, air: T.AIR[s.air].name, total_power_mw: +(total * 1000).toFixed(1), board: { hottest_c: n1(s.ambient + st.max), average_c: n1(s.ambient + st.mean), hottest_rise_above_air_c: n1(st.max) },
        parts: rows.filter(q => q.power > 0 || q.flag).slice(0, 40).map(q => Object.fromEntries(Object.entries(q).filter(([k, v]) => ['ref', 'what', 'flag', 'limit'].includes(k) || typeof v === 'number').map(([k, v]) => [k, typeof v === 'number' ? +(+v).toFixed(k === 'power' ? 4 : 1) : v]))),
        findings: T.findings(rows, F, s, { vias: Mo.vias, tracks: Mo.tracks }).map(f => ({ level: f.level, text: f.text, do: f.fix })), note: 'A 2D estimate, good to about 20 %: no enclosure walls or neighbouring boards.' };
    }, !!input.save);
    case 'chip_power': {
      const c = await withProject(() => chipCfg(), false), id = String(input.id || c.last || ((await chipApi('runs')).runs[0] || {}).id || ''); if (!id) throw new Error('No build yet: chip_build makes the gates');
      const req = ChipPilot.gateSim(c, await chipApi('job', { id })); if (req.error) throw new Error(req.error);
      const r = await chipApi('power', Object.assign(req, { seconds: input.seconds, own: c.pdk === 'own' && c.ownImp ? { imported: c.ownImp } : null })), mw = v => +(v * 1000).toPrecision(4);
      return { in_words: ChipPilot.powerText(r), total_mw: mw(r.total.total), switching_mw: mw(r.total.switching), internal_mw: mw(r.total.internal), leakage_mw: mw(r.total.leakage), per_block: !!r.kept, blocks: r.blocks.map(b => ({ name: b.name, cells: b.cells, mw: mw(b.total), percent: b.percent })),
        kinds: r.kinds.filter(k => k.total > 0).map(k => ({ kind: k.name, mw: mw(k.total) })), hungriest_cells: r.top.slice(0, 8).map(x => ({ name: x.name, cell: x.cell, mw: mw(x.total) })), testbench_passed: r.sim_ok, corner: r.corner, notes: r.notes.concat(r.kept ? [] : ['build with keep_blocks: true to see each Verilog block']) };
    }
    case 'chip_clock_check': {
      const c = await withProject(() => chipCfg(), false), r = await chipApi('cdc', { files: ChipPilot.designOnly(c.files), top: c.top });
      return Object.assign({ in_words: ChipPilot.cdcText(r) }, r);
    }
    case 'chip_analog_timing': {
      const r = await chipApi('analog_timing', { block: String(input.block || ''), corner: input.corner || undefined });
      return Object.assign({ in_words: ChipAnalog.timingText({ file: r.file, corner: r.corner, wires: r.with_wires, arcs: r.arcs, notes: r.notes }) }, r);
    }
    case 'chip_test_board': return withProject(async () => {
      const c = chipCfg(); if (input.package_pins) c.pkg = +input.package_pins;
      const pin = ChipBoard.pinout(c); if (pin.error) throw new Error(pin.error); if (pin.wrong) throw new Error(pin.wrong);
      const fw = ChipTape.firmware(ChipTape.testPlan(c, {}), { board: 'pico' }), vio = +input.pin_voltage || 3.3, plan = ChipBoard.testCircuit(pin, fw.error ? {} : fw.map, { vio }); if (plan.error) throw new Error(plan.error);
      if (input.check_only) return { package: pin.package, parts: plan.parts.map(q => `${q.value}: ${q.why}`), pico_pins: fw.error ? fw.error : fw.map, jumpers: plan.jumpers.map(j => j.rail), level_shifters: plan.shifters.length, header: plan.header, notes: plan.notes };
      const r = await ChipBoard.placeTest(c, (n, i) => Engine.exec(n, i, 'agent'), fw.error ? null : fw, { vio });
      return Object.assign(r, { next: 'run_erc, then generate_pcb and run_drc. The test sketch comes from chip_finish.' });
    }, !input.check_only, 'chip_test_board');
    case 'flex_check': return withProject(() => {
      const s = { bends: Array.isArray(input.bends) ? input.bends : ((Model.S.pilots || {}).flex || {}).bends || [] };
      if (input.save && Array.isArray(input.bends)) Model.mutate(() => { if (!Model.S.pilots) Model.S.pilots = {}; Model.S.pilots.flex = Object.assign({}, Model.S.pilots.flex, { bends: input.bends }); });
      const th = ((Model.S.pcb || {}).flex || {}).thickness || 0.12, n = FlexPilot.copperLayers(Model.S);
      return { flex: !!((Model.S.pcb || {}).flex || {}).on, thickness_mm: th, copper_layers: n, min_radius_mm: { bent_once: FlexPilot.minRadius(th, n, 'static'), keeps_moving: FlexPilot.minRadius(th, n, 'dynamic') }, findings: FlexPilot.check(Model.S, s, { box: c => { try { return Pcb.fpBox(c, 0); } catch (e) { return null; } } }).map(x => ({ level: x.level, text: x.text })) };
    }, !!input.save);
    case 'chip_equivalence': {
      const c = await withProject(() => chipCfg(), false), id = String(input.id || c.last || ((await chipApi('runs')).runs[0] || {}).id || ''); if (!id) throw new Error('No build yet: chip_build makes the gates');
      const r = await chipApi('equiv', { id, seconds: input.seconds }); return Object.assign({ in_words: ChipPilot.equivText(r) }, r);
    }
    case 'chip_export_files': {
      const c = await withProject(() => chipCfg(), false), src = ChipPilot.designOnly(c.files), body = input.block ? { block: String(input.block) } : { id: String(input.id || c.last || '') }; if (!String(input.folder || '').trim()) throw new Error('Name the folder to save to');
      if (!input.block && !body.id) throw new Error('No build yet: chip_build starts one'); if (!input.block && (!input.id || input.id === c.last)) body.extra = Object.fromEntries(Object.entries(c.files).filter(([n]) => !(n in src)).map(([n, t]) => ['testbench/' + n, t]));
      const r = await ChipPilot.allFiles(chipApi, body), dir = path.resolve(String(input.folder)); fs.mkdirSync(dir, { recursive: true });
      let f = path.join(dir, r.name); for (let i = 2; fs.existsSync(f); i++) f = path.join(dir, r.name.replace(/\.zip$/, '-' + i + '.zip'));
      fs.writeFileSync(f, Buffer.from(r.b64, 'base64')); return { file: f, size: r.size, files: r.files, notes: r.notes };
    }
    case 'chip_datasheet': {
      const c = await withProject(() => chipCfg(), false); let job = null, png = null, dir = os.tmpdir();
      try { const id = c.last || ((await chipApi('runs')).runs[0] || {}).id; if (id) { job = await chipApi('job', { id, metrics: 1, tail: 100 }); if (!(job.full || job.top === c.top)) job = null; } if (job && (job.files || []).includes('png')) { png = 'data:image/png;base64,' + (await chipApi('file', { id: job.id, kind: 'png' })).b64; dir = path.dirname((await chipApi('file', { id: job.id, kind: 'png', path_only: true })).path); } } catch { }
      const netlists = {}; let rtl = null, rtlError = '';
      try { for (const b of (await chipApi('blocks', { netlists: ChipBoard.analogParts(c, { analog: c.analog }).map(x => x.name) })).blocks) if (b.netlist) netlists[b.name] = b.netlist; } catch { }
      try { rtl = await chipApi('rtl', { files: createRequire(import.meta.url)('../js/chippilot.js').designOnly(c.files), top: c.top }); } catch (e) { rtlError = e.message; }
      const html = ChipBoard.datasheet(c, job, { png, analog: c.analog, netlists, rtl, rtlError, measured: ChipTape.measuredHtml(c, ChipTape.testPlan(c, { job, analog: c.analog, vectors: c.vectors && c.vectors.v })), about: input.about, title: input.title, subtitle: input.subtitle }), f = path.resolve(input.file || path.join(dir, (c.top || 'chip').replace(/[^\w.-]/g, '_') + '-datasheet.html'));
      fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, html);
      return { file: f, with_build: !!job, with_picture: !!png, schematics: { logic: rtl ? 'drawn' : 'missing: ' + rtlError, analog_without_netlist: ChipBoard.analogParts(c, { analog: c.analog, netlists }).filter(x => !x.netlist).map(x => x.name) }, note: 'Open it in a browser and print it to PDF.' + (Object.keys(c.measured || {}).length ? '' : ' It is marked preliminary: nothing was measured on silicon.') };
    }
    case 'chip_finish': {
      if (input.measured) await withProject(() => {
        const cc = chipCfg(), p = ChipTape.testPlan(cc, { analog: cc.analog }); if (p.error) throw new Error(p.error); cc.measured = cc.measured || {};
        for (const [k, l] of Object.entries(input.measured)) { if (!Array.isArray(l) || l.some(v => v !== '' && v !== null && !isFinite(+v))) throw new Error(`measured.${k} must be a list of numbers, one per chip`); if (l.length) cc.measured[k] = l.slice(0, 20).map(v => v == null ? '' : String(v)); else delete cc.measured[k]; }
        Model.mutate(() => { if (!Model.S.pilots) Model.S.pilots = {}; Model.S.pilots.chip = cc; });
      });
      const c = await withProject(() => chipCfg(), false), key = ChipTape.filesKey(c.files), dir = path.resolve(input.folder || os.tmpdir()), base = (c.top || 'chip').replace(/[^\w.-]/g, '_'), files = [];
      let job = null, blocks = []; try { if (c.last) { job = await chipApi('job', { id: c.last, metrics: 1, tail: 100 }); if (!(job.full || job.top === c.top)) job = null; } } catch { } try { blocks = (await chipApi('blocks', {})).blocks; } catch { }
      const same = c.built && job && c.built.id === job.id ? c.built.key === key : undefined, bond = job && job.bond && job.bond.pads && same !== false ? job.bond : {};
      const o = { job, blocks, analog: c.analog, sim: c.simPass === key, same, vectors: c.vectors && c.vectors.key === key ? c.vectors.v : null, pads: bond.pads, die: bond.die }, put = (n, t) => { fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, n); fs.writeFileSync(f, t); files.push(f); };
      if (input.what === 'bonding') { const b = ChipTape.bonding(c, o); if (b.error) throw new Error(b.error); put(base + '-bonding.html', ChipTape.bondSheet(b)); put(base + '-bonding.csv', ChipTape.bondCsv(b)); return { files, package: b.pin.package, positions: b.exact ? 'from the finished layout' : 'estimated: build the chip for the real ones', wires: b.wires.length, longest_mm: +b.longest.toFixed(2), problems: b.problems }; }
      if (input.what === 'tapeout') { const r = ChipTape.tapeout(c, job, o); put(base + '-tapeout.html', ChipTape.tapeSheet(c, r)); return { files, ready: r.ready, failed: r.items.filter(i => i.state === 'bad').map(i => `${i.what}: ${i.text}`), open: r.items.filter(i => i.state === 'open').map(i => `${i.what}: ${i.text}`), passed: r.items.filter(i => i.state === 'ok').map(i => i.what), note: 'The points only people can confirm are ticked by the user in ChipPilot, never by you.' }; }
      if (input.what === 'test') { const p = ChipTape.testPlan(c, o); if (p.error) throw new Error(p.error); put(base + '-test-plan.html', ChipTape.planSheet(c, p)); const w = ChipTape.firmware(p, { board: input.board }); if (!w.error) put(w.name, w.text); return { files, sketch: w.error || `for ${w.board}`, testbench_clocks: p.vectors ? p.vectors.rows.length : 'none: run chip_simulate until it passes', steps: p.steps.map(s => Object.assign({ key: s.key, what: s.what, how: s.how, simulated: s.sim, min: s.min, max: s.max, unit: s.unit }, (c.measured || {})[s.key] ? { measured: ChipTape.measured(s, c.measured[s.key]) } : {})) }; }
      throw new Error('what must be bonding, tapeout or test');
    }
    case 'chip_library': {
      const A = ChipAnalog.TEMPLATES, D = ChipPilot.DLIB;
      if (input.id) {
        const t = A[input.id], b = ChipPilot.libBlock(input.id);
        if (t) return { id: input.id, family: t.family, label: t.label, architecture: t.arch, about: t.about, netlist: t.netlist, targets: t.targets, sizes_that_may_change: t.tune, logic: t.logic || undefined, next: 'chip_analog_set { template: "' + input.id + '" }' };
        if (b) return { id: b.id, family: b.family, label: b.label, about: b.about, cells: b.cells, flip_flops: b.flops, files: b.files, next: 'chip_add_block { id: "' + b.id + '" }' };
        throw new Error('No block with the id ' + input.id + ': call chip_library without an id for the list');
      }
      const out = {};
      if (input.kind !== 'digital') out.analog = Object.fromEntries(ChipAnalog.FAMILIES.map(f => [f, Object.entries(A).filter(([, t]) => t.family === f).map(([k, t]) => k + ': ' + t.label + (t.arch ? ' (' + t.arch + ')' : ''))]));
      if (input.kind !== 'analog') out.digital = Object.fromEntries(D.FAMILIES.map(f => [f, D.BLOCKS.filter(b => b.family === f).map(b => `${b.id}: ${b.label}, ${b.cells} cells`)]));
      return out;
    }
    case 'chip_add_block': return withProject(() => {
      const b = ChipPilot.libBlock(String(input.id || '')); if (!b) throw new Error('No digital block with the id ' + input.id + ' (chip_library { kind: "digital" })');
      const c = chipCfg();
      if (input.as_design) Object.assign(c, { files: b.files, top: b.top, clock: b.clock, period: b.period });
      else for (const [n, x] of Object.entries(b.files)) if (!ChipPilot.isTb(n)) c.files[n] = x;
      if (!c.top) c.top = b.top;
      Model.mutate(() => { if (!Model.S.pilots) Model.S.pilots = {}; Model.S.pilots.chip = c; });
      const m = ChipPilot.modules(b.files).find(x => x.name === b.top);
      return Object.assign({ added: b.id, about: b.about, ports: m.ports.map(p => `${p.dir} ${p.width ? p.width + ' ' : ''}${p.name}`) }, input.as_design ? { design: chipView(c) } : {});
    });
    case 'chip_analog_tune': {
      if (input.stop) return chipApi('analog_tune', { action: 'stop' });
      const a = await withProject(() => analogCfg().a, false);
      if (!input.wait) await chipApi('analog_tune', { action: 'start', netlist: a.netlist, own: a.own || '', tests: a.tests, targets: a.targets, conditions: Object.assign({}, ChipAnalog.COND, a.cond), process: a.process || undefined, rounds: input.rounds, digital: ChipAnalog.digitalOf(a, await withProject(() => chipCfg().files, false)), tune: input.ranges && Object.keys(input.ranges).length ? input.ranges : ChipAnalog.tuneRanges(a.netlist, a.tune || {}) });
      let s = await chipApi('analog_tune', { action: 'state' });
      for (const end = Date.now() + 45000; s.state === 'running' && Date.now() < end;) { await new Promise(r => setTimeout(r, 1500)); s = await chipApi('analog_tune', { action: 'state' }); }
      if (s.state === 'idle') throw new Error('no sizing is running');
      if (s.state === 'failed') throw new Error(s.error || 'the sizing stopped');
      const out = { state: s.state, round: s.round, of_rounds: s.rounds, variants: s.runs, distance_to_targets: s.score, params: s.params, values: s.values };
      if (s.state === 'running') return Object.assign(out, { next: 'chip_analog_tune { wait: true }' });
      await withProject(() => { const { c, a: cur } = analogCfg(); if (JSON.stringify(Object.keys(ChipAnalog.params(cur.netlist))) !== JSON.stringify(Object.keys(ChipAnalog.params(s.netlist)))) throw new Error('the netlist changed meanwhile: the sizes were not put in'); cur.netlist = s.netlist; cur.last = null; cur.lay = null; analogSave(c); });
      return Object.assign(out, { all_targets_pass: s.ok, next: s.ok ? 'chip_analog_sim for the full results, then chip_analog_layout' : 'not every target could be met: change a target, the ranges or the circuit' });
    }
    case 'chip_analog_spread': {
      if (input.stop) return chipApi('analog_spread', { action: 'stop' });
      const a = await withProject(() => analogCfg().a, false);
      if (!input.wait) await chipApi('analog_spread', { action: 'start', kind: input.kind === 'monte_carlo' ? 'mc' : 'corners', runs: input.runs, temps: input.temps, supply_pct: input.supply_pct, wires: !!input.with_wiring, netlist: a.netlist, own: a.own || '', tests: a.tests, targets: a.targets, conditions: Object.assign({}, ChipAnalog.COND, a.cond), process: a.process || undefined, digital: ChipAnalog.digitalOf(a, await withProject(() => chipCfg().files, false)) });
      let s = await chipApi('analog_spread', { action: 'state' });
      for (const end = Date.now() + 45000; s.state === 'running' && Date.now() < end;) { await new Promise(r => setTimeout(r, 1200)); s = await chipApi('analog_spread', { action: 'state' }); }
      if (s.state === 'idle') throw new Error('nothing is running: give kind');
      if (s.state === 'failed') throw new Error(s.error || 'the runs stopped');
      if (s.state === 'running') return { state: 'running', done: s.done, of: s.total, next: 'chip_analog_spread { wait: true }' };
      const q = s.result, n = x => x == null ? undefined : +(+x).toPrecision(4);
      await withProject(() => { const { c, a: cur } = analogCfg(); cur.spread = Object.assign({}, cur.spread, { [q.kind]: Object.assign({}, q, { wires: s.wires, left_out: s.left_out, when: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }) }); analogSave(c); });
      return { kind: q.kind === 'mc' ? 'monte_carlo' : 'corners', all_pass: q.all_pass, runs: q.runs, pass: q.good, yield_percent: q.yield, with_wiring: s.wires || undefined, measures: q.rows.map(x => ({ measure: x.key, target: ChipAnalog.targetText(x), lowest: n(x.low), typical: n(q.kind === 'mc' ? x.mean : x.typical), highest: n(x.high), sigma: q.kind === 'mc' ? n(x.sigma) : undefined, passed: x.passed, not_measured: x.missing || undefined, worst: x.worst && x.passed < x.runs ? x.worst : undefined })), tests_left_out: (s.left_out || []).length ? s.left_out : undefined, seconds: s.seconds,
        next: q.all_pass ? 'every target holds' : 'give the failing targets more room (chip_analog_tune with stricter targets, or other sizes) and run it again' };
    }
    case 'chip_process': {
      const list = await processList(), view = p => ({ id: p.id, name: p.name, supply_V: p.supply, private: p.private || undefined, analog_layout: p.layout, full_chip_with_pads: !!ChipPilot.PADS[p.id], devices: p.devices.map(d => d.name) });
      if (!input.process) return { chosen: await withProject(() => chipCfg().pdkSet ? chipCfg().pdk : null, false), processes: list.filter(p => !(p.broken || []).length).map(view) };
      const notes = await withProject(() => { const { c } = analogCfg(), n = chooseProcess(c, input.process, list); analogSave(c); return n; }); return { chosen: view(list.find(p => p.id === input.process)), notes, next: 'chip_library, then chip_analog_set { template } or chip_set_design' };
    }
    case 'chip_analog_floorplan': {
      let a = await withProject(() => { const { c, a } = analogCfg(); if (input.split) a.split = Object.fromEntries(Object.entries(input.split).map(([k, v]) => [k.toLowerCase(), Math.round(+v) || 1])); if (Array.isArray(input.rows)) a.rows = input.rows.length ? input.rows.map(r => r.map(n => String(n).toLowerCase())) : null; analogSave(c); return a; }, !!(input.split || input.rows));
      const get = async () => (await chipApi('floor', { netlist: a.netlist, rows: a.rows || undefined, split: a.split || undefined, process: a.process || undefined })).floor;
      let f = await get(), m = ChipFloor.model(f), rows = ChipFloor.complete(m, a.rows || f.rows), before = null;
      if (input.auto) {
        const want = ChipFloor.splits(m, ChipFloor.groups(m)); before = ChipFloor.review(m, rows);
        if (Object.keys(want).some(k => !(a.split || {})[k])) { a = Object.assign({}, a, { split: Object.assign({}, a.split, want), rows: null }); f = await get(); m = ChipFloor.model(f); }
        rows = ChipFloor.auto(m, { dummies: input.dummies === 'all' ? 'all' : input.dummies !== 'none' });
        await withProject(() => { const { c, a: cur } = analogCfg(); cur.rows = ChipFloor.compact(m, rows); cur.split = a.split || null; cur.floor = cur.floorKey = null; analogSave(c); });
      }
      const r = ChipFloor.review(m, rows);
      return { floor_plan: ChipFloor.compact(m, rows), split: a.split || undefined, size_um: [r.w, r.h], area_um2: r.area, filled_pct: r.fill, signal_wire_um: r.wire, before: before ? { size_um: [before.w, before.h], signal_wire_um: before.wire } : undefined, longest_nets_um: Object.fromEntries(r.longest),
        matching: r.groups.map(g => ({ kind: g.kind, devices: g.names, common_centre: !!g.ok, centres_apart_um: g.offset, unused_devices_at_ends: g.dummies, problems: g.bad, hints: g.tips })), notes: r.notes, next: r.bad ? 'change rows, or auto: true, then chip_analog_layout' : 'chip_analog_layout draws it and runs DRC and LVS' };
    }
    case 'chip_analog_virtuoso': {
      const a = await withProject(() => analogCfg().a, false), q = { netlist: a.netlist, rows: a.rows || undefined, split: a.split || undefined, process: a.process || undefined }, notes = []; let place = null, gds = null, lef = null;
      try { const f = (await chipApi('floor', q)).floor, m = ChipFloor.model(f), rows = ChipFloor.complete(m, a.rows || f.rows); q.rows = ChipFloor.compact(m, rows); place = ChipFloor.place(m, rows, false); } catch (e) { notes.push('no floor plan script: ' + e.message); }
      const x = await chipApi('virtuoso', q), lay = a.lay;
      if (lay && lay.ok && lay.name === x.top && lay.cdl === x.cdl) { const get = async kind => Buffer.from((await chipApi('layout_file', { name: lay.name, kind })).data, 'base64'); gds = await get('gds'); lef = await get('lef'); x.clean = lay.clean; } else notes.push('no GDS: chip_analog_layout has not drawn this circuit and floor plan yet');
      const files = ChipVirtuoso.files(x, { lib: input.library, pdk: input.device_library, map: input.map, models: input.spectre_models, section: input.model_section, drcRules: input.calibre_drc_rules, lvsRules: input.calibre_lvs_rules, vdd: (a.cond || {}).vdd }, { place, gds, lef }), dir = path.resolve(input.folder || path.join(os.tmpdir(), x.top + '-virtuoso')); fs.mkdirSync(dir, { recursive: true });
      return { folder: dir, files: files.map(f => { fs.mkdirSync(path.dirname(path.join(dir, f.name)), { recursive: true }); fs.writeFileSync(path.join(dir, f.name), f.data); return f.name; }), notes, next: 'the user copies the folder to the machine with Virtuoso and follows README.txt' };
    }
    case 'chip_analog_layout': {
      const a = await withProject(() => { const { c, a } = analogCfg(); if (Array.isArray(input.rows)) { a.rows = input.rows.length ? input.rows.map(r => r.map(n => String(n).toLowerCase())) : null; analogSave(c); } return a; }, Array.isArray(input.rows));
      const r = await chipApi('layout', { netlist: a.netlist, rows: a.rows || undefined, split: a.split || undefined, picture: false, process: a.process || undefined });
      if (!r.ok) return { clean: false, error: r.error };
      const when = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      await withProject(() => {
        const { c, a: cur } = analogCfg(); cur.lay = Object.assign({}, r, { when, floor: undefined }); cur.wired = null;
        if (input.use_in_chip) {
          c.blocks = (c.blocks || []).filter(b => b.name !== r.block.name).concat([{ name: r.block.name, gds: r.block.gds, lef: r.block.lef, spice: r.block.spice, lib: r.block.lib || '', inst: 'u_' + r.block.name, x: 405, y: 405, rot: 'N', bw: r.width, bh: r.height, process: a.process || 'ihp-sg13g2' }]);
          c.files[r.block.name + '_block.v'] = `(* blackbox *)\nmodule ${r.block.name} (${r.pins.map(p => ((r.digital || {})[p] || 'inout') + ' wire ' + p).join(', ')});\nendmodule\n`;
        }
        analogSave(c);
      });
      return { clean: r.clean, block: r.name, size_um: [r.width, r.height], devices: r.devices, drc: r.drc ? { ran: r.drc.ran, violations: r.drc.count, rules: r.drc.rules } : undefined, wiring: r.wires && r.wires.ok ? { most_capacitance_fF: Object.fromEntries(r.wires.nets.slice(0, 6).map(x => [x.net, x.c])) } : undefined, lvs: r.lvs.match ? 'matches' : { match: false, log: r.lvs.log, extracted: String(r.lvs.extracted || '').slice(0, 4000) },
        floor_plan: r.rows, files: r.files, seconds: r.seconds, in_chip: input.use_in_chip ? `block ${r.name} added to the digital design: instantiate it as "${r.name} u_${r.name} (...)" in the top module and connect its pins to inout ports (each becomes an analog pad)` : undefined,
        next: r.clean ? 'chip_analog_sim { with_wiring: true } checks it with its wiring; then the block is ready: chip_analog_layout { use_in_chip: true }, then chip_set_design and chip_build' : 'fix the violations (sizes or floor plan) and call chip_analog_layout again' };
    }
    case 'chip_analog_sim': {
      const a = await withProject(() => { const { c, a } = analogCfg(); if (input.params && Object.keys(input.params).length) { analogApply(a, { params: input.params }); analogSave(c); } return a; }, !!(input.params && Object.keys(input.params).length));
      const chk = ChipAnalog.check(a.netlist, !(a.tests || []).length); if (chk.problems.length) throw new Error(chk.problems.join(' '));
      const r = await chipApi('analog', { netlist: a.netlist, conditions: Object.assign({}, ChipAnalog.COND, a.cond), targets: a.targets, tests: Array.isArray(input.tests) && input.tests.length ? input.tests : a.tests, own: a.own || '', process: a.process || undefined, digital: ChipAnalog.digitalOf(a, await withProject(() => chipCfg().files, false)), wires: !!input.with_wiring });
      const when = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      if (input.with_wiring) await withProject(() => { const { c, a: cur } = analogCfg(); cur.wired = { rows: ChipAnalog.wiredRows(cur.last && cur.last.rows, r.rows), all_pass: r.all_pass, missing: r.missing, warnings: r.warnings, when }; analogSave(c); });
      else await withProject(() => { const { c, a: cur } = analogCfg(); cur.last = { rows: r.rows, missing: r.missing, warnings: r.warnings, all_pass: r.all_pass, seconds: r.seconds, when, conditions: r.conditions, failed: r.failed, mismatch_used: r.mismatch_used }; analogSave(c); });
      const thin = p => { const n = (p.x || []).length, k = Math.max(1, Math.ceil(n / 60)); return { x_label: p.xlabel, y_label: p.ylabel, points: p.x.filter((_, i) => i % k === 0).map((x, i) => [+x.toPrecision(5), +p.y[i * k].toPrecision(5)]) }; };
      return { all_pass: r.all_pass, seconds: r.seconds, amplifier: r.top, params: ChipAnalog.params(a.netlist), results: r.rows.map(x => ({ measure: x.key, label: x.label, value: +(+x.value).toPrecision(5), unit: x.unit, target: ChipAnalog.targetText(x) || undefined, pass: x.pass == null ? undefined : x.pass })), not_measured: r.missing.length ? r.missing : undefined, warnings: r.warnings.length ? r.warnings : undefined,
        failed_tests: r.failed.length ? Object.fromEntries(r.failed.map(t => [t, String(r.logs[t] || '').slice(-1500)])) : undefined, curves: input.curves ? Object.fromEntries(Object.entries(r.plots).map(([k, p]) => [k, thin(p)])) : undefined,
        next: r.all_pass ? 'all targets pass' : 'change sizes with chip_analog_sim { params } and compare' };
    }
    case 'chip_get_design': return withProject(() => { const c = chipCfg(); return Object.assign(chipView(c), { files: c.files }); }, false);
    case 'chip_set_design': { const plist = input.process ? await processList() : []; return withProject(() => {
      const c = analogCfg().c, files = input.replace_all ? {} : Object.assign({}, c.files);
      for (const [n, t] of Object.entries(input.files || {})) { const name = String(n).replace(/[^\w.-]/g, '_'); if (t == null) delete files[name]; else files[/\.(v|sv|vh|svh)$/i.test(name) ? name : name + '.v'] = String(t); }
      if (!Object.keys(files).length) throw new Error('give at least one Verilog file in files');
      c.files = files;
      if (input.top != null) c.top = String(input.top);
      if (input.clock != null) c.clock = String(input.clock) || null;
      if (input.period_ns > 0) c.period = +input.period_ns;
      if (input.process) { if (!['sky130A', 'gf180mcuD', 'ihp-sg13g2'].includes(input.process)) throw new Error('process: sky130A, gf180mcuD or ihp-sg13g2'); chooseProcess(c, input.process, plist); }
      if (input.build) { c.kind = input.build === 'chip' ? 'chip' : 'core'; if (c.kind === 'chip' && !ChipPilot.PADS[c.pdk]) throw new Error(`${c.pdk} has no pad ring here yet: build: "core", or chip_process with one of ${Object.keys(ChipPilot.PADS).join(', ')}`); }
      if (input.pad_drive_mA) c.drive = +input.pad_drive_mA;
      const mods = ChipPilot.modules(ChipPilot.designOnly(c.files));
      if (!mods.some(m => m.name === c.top)) { c.top = (mods.find(m => m.top) || mods[0] || { name: '' }).name; if (input.clock == null) c.clock = ''; }
      const top = mods.find(m => m.name === c.top);
      if (top && !c.clock && c.clock !== null && input.clock == null) c.clock = ChipPilot.guessClock(top.ports);
      Model.mutate(() => { if (!Model.S.pilots) Model.S.pilots = {}; Model.S.pilots.chip = c; });
      return Object.assign({ saved: Object.keys(c.files) }, chipView(c));
    }); }
    case 'chip_simulate': {
      const c = await withProject(() => chipCfg(), false), tb = ChipPilot.benchOf(c.files, c.top);
      if (!tb) throw new Error(`The design has no testbench: add a file named ${c.top || 'design'}_tb.v with chip_set_design`);
      if (input.gates) {
        const id = c.last || ((await chipApi('runs')).runs[0] || {}).id; if (!id) throw new Error('No build yet: chip_build makes the gates');
        const req = ChipPilot.gateSim(c, await chipApi('job', { id })); if (req.error) throw new Error(req.error);
        const r = await chipApi('sim', Object.assign(req, { seconds: input.seconds })), v = ChipPilot.verdict(r);
        return { on_gates: true, passed: !!v.pass, failed: !!v.bad, verdict: v.text, notes: r.notes, seconds: r.seconds, output: String(r.output || '').slice(-8000) };
      }
      const r = await chipApi('sim', { files: c.files, top: tb.top, seconds: input.seconds });
      const v = ChipPilot.verdict(r);
      if (v.pass) await withProject(() => { const cc = chipCfg(), key = ChipTape.filesKey(c.files); if (ChipTape.filesKey(cc.files) !== key) return; const w = ChipTape.vectors(r.waves, ChipBoard.pinout(cc)); cc.simPass = key; cc.vectors = w ? { key, v: w } : null; Model.mutate(() => { if (!Model.S.pilots) Model.S.pilots = {}; Model.S.pilots.chip = cc; }); });
      return { passed: !!v.pass, failed: !!v.bad, verdict: v.text, testbench: tb.file, seconds: r.seconds, output: String(r.output || '').slice(-8000), signals: r.waves ? r.waves.signals.map(s => s.name + (s.width > 1 ? `[${s.width}]` : '')) : [] };
    }
    case 'chip_build': {
      const pid = await ensureProject(), c = await withProject(() => chipCfg(), false), files = ChipPilot.designOnly(c.files);
      const bad = ChipPilot.check(c).filter(i => i.level === 'error'); if (bad.length) throw new Error('The design cannot be built yet: ' + bad.map(i => i.text).join(' '));
      const mod = ChipPilot.modules(files).find(m => m.name === c.top), full = c.kind === 'chip' && !input.check_only;
      const chip = full ? ChipPilot.makeChip(mod, { pdk: c.pdk, clock: c.clock || '', drive: c.drive, minDie: ChipPilot.blockDie(c.blocks) }) : null;
      if (chip && chip.errors.length) throw new Error(chip.errors.join(' '));
      let extra = {}; try { extra = String(c.extra || '').trim() ? JSON.parse(c.extra) : {}; } catch { }
      const mac = ChipPilot.macros(c.blocks, !!chip); if (Object.keys(mac.macros).length) extra = Object.assign({ MACROS: mac.macros }, extra);
      const die = /^\s*([\d.]+)\s*[x×,* ]\s*([\d.]+)\s*$/i.exec(c.die || '');
      const mcl = Array.isArray(input.clocks) ? { clocks: input.clocks.map(q => ({ port: String(q.port || ''), period: +q.period || 20 })), errors: [] } : ChipPilot.moreClocks(c.clocks, mod, c.clock || ''); if (mcl.errors.length) throw new Error(mcl.errors[0]);
      const r = await chipApi('build', { keep_blocks: input.keep_blocks != null ? !!input.keep_blocks : !!c.keepBlocks, clock_gate: (input.clock_gate != null ? input.clock_gate : c.clockGate) ? 4 : 0, clocks: mcl.clocks.map(q => chip ? Object.assign({ pin: `pad_${q.port}/${chip.toCore}` }, q) : q), files, top: c.top, clock: c.clock || '', period: +c.period || 20, pdk: c.pdk === 'own' ? c.ownPdk : c.pdk, util: +c.util || 40, die: die && c.kind === 'core' ? [+die[1], +die[2]] : null, to: input.check_only ? 'synth' : '', name: c.top,
        chip: chip ? { verilog: chip.verilog, sdc: chip.sdc, pads: chip.pads, die: chip.die, core: chip.core, clockPort: chip.clockPort, clockNet: chip.clockNet } : null, flow: c.kind === 'mine' && !input.check_only ? 'Chip' : '', magic_drc: !!(input.magic_drc || c.magicDrc), scan: !!(input.scan || c.scan) && c.kind === 'core' && !input.check_only,
        own: c.pdk === 'own' ? { root: c.ownRoot, pdk: c.ownPdk, scl: c.ownScl, pad: c.ownPad } : null, folder: c.folder || '', extra });
      await withProject(() => { const cc = chipCfg(); cc.last = r.id; cc.built = { id: r.id, key: ChipTape.filesKey(c.files) }; Model.mutate(() => { if (!Model.S.pilots) Model.S.pilots = {}; Model.S.pilots.chip = cc; }); });
      void pid;
      return chipJob(r.id, 40);
    }
    case 'chip_job': { const id = input.id ? String(input.id) : (await withProject(() => chipCfg().last, false)); if (!id) throw new Error('No build yet: chip_build starts one'); return chipJob(id, Math.max(0, Math.min(50, +input.wait_seconds || 0))); }
    case 'compare_firmware_pins': {
      let list = [];
      if (input.match) { const q = String(input.match).toLowerCase(); list = (await api('GET', '/api/projects')).filter(p => (p.name || '').toLowerCase().includes(q)); }
      else for (const r of input.projects || []) { const p = await resolveProject(r); if (!p) throw new Error(`No project "${r}"`); list.push(p); }
      if (list.length < 2) throw new Error('Give at least 2 projects (projects: [...], or match: "part of the names")');
      const boards = [];
      for (const p of list.slice(0, 40)) {
        Model.load(await api('GET', '/api/projects/' + p.id));
        const f = ctx.Firmware.info(), map = {};
        for (const x of f.pins || []) map[x.id] = x.mcu_pin != null ? String(x.mcu_pin) : x.todo ? '?' : '';
        boards.push({ id: p.id, name: p.name, mcu: f.mcu ? f.mcu.name : null, map });
      }
      // boards without an MCU (electrode plates, flex leads) run no firmware: listed, not compared
      const noMcu = boards.filter(b => !b.mcu).map(b => b.name); for (let i = boards.length - 1; i >= 0; i--) if (!boards[i].mcu) boards.splice(i, 1);
      if (boards.length < 2) return { same: true, boards: boards.map(b => b.name), no_mcu_skipped: noMcu, note: 'Fewer than 2 of these boards have an MCU' };
      const ref = boards[0], ids = [...new Set(boards.flatMap(b => Object.keys(b.map)))].sort(), differ = [], partial = [];
      for (const id of ids) {
        const vals = boards.map(b => b.map[id]);
        if (vals.some(v => v == null)) partial.push({ pin: id, on: boards.filter(b => b.map[id] != null).map(b => b.name), missing_on: boards.filter(b => b.map[id] == null).map(b => b.name) });
        else if (new Set(vals).size > 1) differ.push({ pin: id, [ref.name]: ref.map[id], others: boards.slice(1).filter(b => b.map[id] !== ref.map[id]).map(b => ({ board: b.name, mcu_pin: b.map[id] })) });
      }
      const mcus = [...new Set(boards.map(b => b.mcu || 'none'))];
      return { same: !differ.length && !partial.length && mcus.length === 1, reference: ref.name, no_mcu_skipped: noMcu.length ? noMcu : undefined, boards: boards.map(b => ({ name: b.name, mcu: b.mcu, pins: Object.keys(b.map).length })), mcus: mcus.length > 1 ? mcus : undefined, different_pins: differ.length ? differ : undefined, not_on_every_board: partial.length ? partial : undefined,
        note: differ.length || partial.length ? 'One program runs on every board only when each PIN_ name has the same MCU pin everywhere (and the firmware checks for a missing feature)' : 'Every board uses the same pin map' };
    }
    case 'merge_pcb': {
      const tgt = await ensureProject(), src = await resolveProject(input.from_project);
      if (!src) throw new Error(`No project "${input.from_project}"`);
      if (src.id === tgt) throw new Error('Choose another project: from_project is the current one (to put two PCBs of one project together, copy one into a new project first)');
      Model.load(await api('GET', '/api/projects/' + src.id));
      if (input.from_pcb != null) Pcb.selectPcb(input.from_pcb);
      const B = Pcb.boardForMerge();
      return withProject(async () => {
        const r = Object.assign(Model.mutate(() => Pcb.mergeBoard(B, input)), { drc: Pcb.drc().summary });
        // one LCSC number per part across the boards (offline check: instant)
        const bc = await Engine.bomCheck({ online: false }), lw = bc.warnings.filter(w => w.type === 'lcsc_mismatch' || w.type === 'odd_ref').map(w => w.msg);
        if (lw.length) r.bom_warnings = lw;
        return r;
      }, true, 'merge_pcb');
    }
    case 'start_here': {
      const ps = await api('GET', '/api/projects'), id = await ensureProject().catch(() => null), cur = ps.find(p => p.id === id);
      const v = await api('GET', '/api/version').catch(() => ({})), dataDir = v.data_dir || '?';
      const sameDir = !v.data_dir || path.resolve(v.data_dir).toLowerCase() === path.resolve(DATA_DIR).toLowerCase();
      return {
        app: BASE + ' (running; the user sees every change live in the browser)',
        projects_folder: dataDir + (sameDir ? '' : ` — NOTE: not the CircuitPilot app's folder (${DATA_DIR}); a server.py started by hand uses its own projects.db. Tell the user if projects seem to be missing.`),
        current_project: cur ? Object.assign({ id, name: cur.name, parts: cur.parts, nets: cur.nets, pcb: cur.pcb }, await (async () => { const d = await api('GET', '/api/projects/' + id).catch(() => ({})); return d.notes ? { notes: d.notes } : {}; })()) : null,
        projects: ps.slice(0, 12).map(p => ({ id: p.id, name: p.name, parts: p.parts, updated: new Date(p.updated * 1000).toISOString().slice(0, 16) })),
        rule: 'Pass project (the id) in every tool call. Long tools may return a job_id — then call job_status until it is done.',
        workflow: WORKFLOW,
      };
    }
    case 'list_projects': {
      const ps = await api('GET', '/api/projects');
      if (!currentId) { const saved = (loadState()[stateKey()] || {}).project; if (saved && ps.some(p => p.id === saved)) currentId = saved; }
      return ps.map(p => ({ ...p, current: p.id === currentId, busy: [...jobs.values()].some(j => j.project === p.id && j.status === 'running') || undefined, updated: new Date(p.updated * 1000).toISOString() }));
    }
    case 'open_project': {
      const p = await resolveProject(input.project); if (!p) throw new Error(`No project matching "${input.project}"`);
      setCurrent(p.id); await showProject(currentId);
      const d = await api('GET', '/api/projects/' + p.id).catch(() => ({}));
      return Object.assign({ opened: p.name, id: p.id, parts: p.parts, nets: p.nets }, d.notes && (d.notes.text || Object.keys(d.notes.values || {}).length) ? { notes: d.notes } : {});
    }
    case 'create_project': {
      const d = Model.blank(); d.name = input.name || 'Untitled';
      setCurrent((await api('PUT', '/api/projects/', d)).id); await showProject(currentId);
      let k = null;
      if (input.knowledge_folder) k = await withProject(() => Engine.exec('set_knowledge_folder', { path: input.knowledge_folder }));
      return { created: d.name, id: currentId, knowledge: k };
    }
    case 'rename_project': return withProject(() => { Model.mutate(() => { Model.S.name = input.name; }); return { ok: true, name: input.name }; });
    case 'export_gerbers': return withProject(async () => {
      const d = Pcb.drc();
      if (d.errors && !input.force) return { exported: false, drc: d.summary, errors: d.violations.filter(v => v.severity === 'error').slice(0, 20).map(v => v.msg), hint: 'Fix these (route_pcb, place_footprint) or call again with force: true' };
      let fr = null; Model.mutate(() => { fr = Pcb.fabRelease({ via: 'export_gerbers' }); });
      const files = Pcb.gerbers(), dir = path.resolve(String(input.out_dir || ''));
      fs.mkdirSync(dir, { recursive: true });
      for (const [n, txt] of Object.entries(files)) { const f = path.join(dir, n); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, txt); }
      const vias = Pcb.viaSummary();
      fs.writeFileSync(path.join(dir, 'ORDER-NOTES.txt'), `${Model.S.name || 'Board'}: ${Model.S.board.w} x ${Model.S.board.h} mm, ${Pcb.rules().layers} layers\n${vias}\nDRC: ${d.summary}\n`);
      const zipPath = path.join(dir, (Model.S.name || 'board').replace(/[^\w.-]+/g, '_') + '-gerbers.zip');
      fs.writeFileSync(zipPath, Buffer.from(await ctx.makeZip(files).arrayBuffer()));
      return { exported: true, board_code: fr.label, new_revision: fr.new, drc: d.summary, vias, warnings: d.violations.filter(v => v.severity !== 'error').slice(0, 10).map(v => v.msg), folder: dir, files: Object.keys(files), zip: zipPath };
    });
    case 'export_cnc_gcode': return withProject(async () => {
      const d = Pcb.drc(), { files, info } = Cnc.job(input), dir = path.resolve(String(input.out_dir || ''));
      fs.mkdirSync(dir, { recursive: true });
      for (const [n, txt] of Object.entries(files)) fs.writeFileSync(path.join(dir, n), txt);
      return Object.assign({ folder: dir, drc: d.summary, drc_errors: d.errors ? d.violations.filter(v => v.severity === 'error').slice(0, 10).map(v => v.msg) : undefined }, info, { files: Object.keys(files) });
    });
    case 'export_electrodes': return withProject(async () => {
      const list = Engine.plates(), from = [Model.S.name || currentId];
      // the other projects' plates (their own 3D scripts), merged into the same board / part
      const keep = Model.snapshot();
      try {
        for (const ref of input.projects || []) {
          const pj = await resolveProject(ref); if (!pj) throw new Error(`No project "${ref}"`);
          Model.load(await api('GET', '/api/projects/' + pj.id));
          const more = Engine.plates(); if (!more.length) throw new Error(`Project "${pj.name}" has no electrode plates`);
          list.push(...more.map(q => Object.assign(q, { name: (pj.name || pj.id).replace(/[^\w.-]+/g, '_').slice(0, 20) + '_' + q.name }))); from.push(pj.name || pj.id);
        }
      } finally { Model.load(JSON.parse(keep)); }
      if (!list.length) throw new Error('No electrode plates — electrode({…}) in the 3D script makes them');
      const { files, info } = Engine.electrodeFiles(list, { as: input.as, thickness: input.thickness, name: from.length > 1 ? from.join('+') : from[0] });
      const base = (from.length > 1 ? from.join('+') : from[0]).replace(/[^\w.+-]+/g, '_');
      const dir = path.resolve(String(input.out_dir || path.join(os.homedir(), 'Documents', 'CircuitPilot exports', base + '-electrodes')));
      fs.mkdirSync(dir, { recursive: true });
      for (const [n, d] of Object.entries(files)) { const f = path.join(dir, n); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, d instanceof Uint8Array ? Buffer.from(d) : d); }
      let zip = null;
      if ((input.as || 'pcb') === 'pcb') { const g = Object.fromEntries(Object.entries(files).filter(([n]) => /\.(G\w\w|DRL)$/i.test(n))); zip = path.join(dir, base + '-gold-electrodes-gerbers.zip'); fs.writeFileSync(zip, Buffer.from(await ctx.makeZip(g).arrayBuffer())); }
      return Object.assign({ folder: dir, files: Object.keys(files), gerber_zip: zip || undefined, projects: from, next: zip ? `jlcpcb_quote {gerber_zip: "${zip.replace(/\\/g, '/')}", finish: 2, thickness: ${input.thickness || 0.6}} prices it` : undefined }, info);
    }, false);
    case 'export_enclosure': return withProject(async () => {
      const dir = path.resolve(String(input.out_dir || ''));
      // custom: print parts (STL + STEP), sheet parts (DXF + STEP + panel), README per service; box: STL + STEP + .scad
      const { files, info } = ctx.Engine.enclosureFiles({ service: input.for || 'all' });
      fs.mkdirSync(dir, { recursive: true });
      for (const [n, data] of Object.entries(files)) { const f = path.join(dir, n); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data instanceof Uint8Array ? Buffer.from(data) : data); }
      const zipPath = path.join(dir, (Model.S.name || 'board').replace(/[^\w.-]+/g, '_') + '-enclosure.zip');
      fs.writeFileSync(zipPath, Buffer.from(await ctx.makeZip(files).arrayBuffer()));
      return { folder: dir, files: Object.keys(files), zip: zipPath, mode: info.mode || 'box', outer_mm: info.outer_mm, parts: info.parts, collisions: info.collisions, cutouts: (info.cutouts || []).length, warnings: info.warnings, note: 'Order: the README-*.txt next to the files has the settings for each service (JLC3DP prints, JLCCNC sheet parts).' };
    });
    case 'save_block': {
      const name = String(input.name || '').trim(); if (!/^[\w .+-]{1,60}$/.test(name)) throw new Error('name: letters, digits, space . + - _ (up to 60)');
      const old = readBlock(name);
      return withProject(() => {
        const refs = input.refs.map(r => { const c = Model.comp(r); if (!c) throw new Error('No part ' + r); return c.ref; }), rev = old ? (old.rev || 1) + 1 : 1;
        Model.mutate(() => ctx.Blocks.tag(refs, name, rev));
        const B = Object.assign(ctx.Blocks.extract(refs), { name, rev, description: input.description || (old && old.description) || '', from: Model.S.name || '', saved: new Date().toISOString().slice(0, 19) });
        fs.mkdirSync(BLOCK_DIR, { recursive: true }); fs.writeFileSync(blockFile(name), JSON.stringify(B));
        return { name, rev, parts: refs, nets: B.nets.length, tracks: B.traces.length, file: blockFile(name), next: rev > 1 ? `sync_block {name: "${name}"} shows which projects are behind` : 'insert_block puts it into another project' };
      }, true, 'save_block');
    }
    case 'list_blocks': {
      if (!fs.existsSync(BLOCK_DIR)) return { blocks: [], note: 'No blocks yet — save_block' };
      return { blocks: fs.readdirSync(BLOCK_DIR).filter(f => f.endsWith('.json')).map(f => { try { const B = JSON.parse(fs.readFileSync(path.join(BLOCK_DIR, f), 'utf8')); return { name: B.name, rev: B.rev, parts: B.comps.map(c => `${c.ref} ${c.value || c.type}`), description: B.description, from: B.from, saved: B.saved }; } catch { return { file: f, error: 'unreadable' }; } }), folder: BLOCK_DIR };
    }
    case 'insert_block': {
      const B = readBlock(input.name); if (!B) throw new Error(`No block "${input.name}" (list_blocks)`);
      return withProject(() => Object.assign({ block: B.name, rev: B.rev }, Model.mutate(() => ctx.Blocks.insert(B, { place: input.place || 'free', keep_nets: input.keep_nets, sheet: input.sheet, sch_offset: [0, 0] }))), true, 'insert_block');
    }
    case 'sync_block': {
      const B = readBlock(input.name); if (!B) throw new Error(`No block "${input.name}" (list_blocks)`);
      let list = [];
      if (input.projects && input.projects.length) for (const r of input.projects) { const p = await resolveProject(r); if (!p) throw new Error(`No project "${r}"`); list.push(p); }
      else { const all = await api('GET', '/api/projects'); const q = input.match ? String(input.match).toLowerCase() : null; list = all.filter(p => !q || (p.name || '').toLowerCase().includes(q)); }
      const out = [], cur = currentId;
      for (const p of list.slice(0, 80)) {
        if (input.apply) assertIdle(p.id, 'sync_block');
        Model.load(await api('GET', '/api/projects/' + p.id));
        if (!Model.S.components.some(c => c.block && c.block.name === B.name)) continue;
        const r = input.apply ? Model.mutate(() => ctx.Blocks.sync(B, { apply: true })) : ctx.Blocks.sync(B, {});
        if (input.apply && r.applied) await api('PUT', '/api/projects/' + p.id, JSON.parse(Model.snapshot()));
        out.push(Object.assign({ project: p.id, name: p.name }, r));
      }
      if (input.apply && cur && out.some(o => o.project === cur && o.applied)) await showProject(cur).catch(() => { });
      return { block: B.name, rev: B.rev, projects: out, note: out.length ? (input.apply ? 'Updated (value / footprint / LCSC / DNP); wiring differences are listed under manual' : 'Report only — apply: true updates them') : 'No project uses this block' };
    }
    case 'compare_designs': {
      const a = await resolveProject(input.a); if (!a) throw new Error(`No project "${input.a}"`);
      const b = input.b ? await resolveProject(input.b) : { id: currentId || await ensureProject() }; if (!b || !b.id) throw new Error(`No project "${input.b}"`);
      Model.load(await api('GET', '/api/projects/' + a.id)); const A = ctx.Blocks.summary();
      Model.load(await api('GET', '/api/projects/' + b.id)); const Bs = ctx.Blocks.summary();
      return ctx.Blocks.diff(A, Bs);
    }
    case 'build_panel': {
      const list = [];
      for (const b of input.boards || []) { const o = typeof b === 'string' ? { project: b } : b || {}, p = await resolveProject(o.project); if (!p) throw new Error(`No project "${o.project}"`); for (let k = 0; k < Math.max(1, Math.min(20, +o.copies || 1)); k++) list.push({ p, pcb: o.pcb }); }
      if (list.length + (input.coupon ? 1 : 0) < 2) throw new Error('A panel needs at least 2 boards (or 1 board + coupon: true) — boards: ["chest v10", "band v17"] or [{project, copies: 4}]');
      const opt = { side: input.side, gap: input.gap, tab: input.tab }, steps = [];
      // the first board is the base of the new project (its schematic, rules, enclosure); the rest are merged beside it
      const first = await api('GET', '/api/projects/' + list[0].p.id);
      Model.load(first); if (list[0].pcb != null) Pcb.selectPcb(list[0].pcb);
      if (!Model.S.board.w || !Pcb.placed().length) throw new Error(`${list[0].p.name} has no PCB with parts`);
      let panel = Model.snapshot();
      for (const [i, it] of list.slice(1).entries()) {
        Model.load(await api('GET', '/api/projects/' + it.p.id)); if (it.pcb != null) Pcb.selectPcb(it.pcb);
        const B = Pcb.boardForMerge(); if (list.filter(x => x.p.id === it.p.id).length > 1) B.name = B.name + ' ' + (i + 2);
        Model.load(JSON.parse(panel)); const r = Model.mutate(() => Pcb.mergeBoard(B, opt)); panel = Model.snapshot();
        steps.push({ board: it.p.name, parts: r.parts, offset_mm: r.offset_mm, rule_differences: r.rule_differences });
      }
      Model.load(JSON.parse(panel));
      if (input.coupon) { const r = Model.mutate(() => Pcb.mergeBoard(Pcb.couponBoard(), Object.assign({}, opt, { tab: Math.min(+(input.tab || 3), 3) }))); steps.push({ board: 'test coupon', offset_mm: r.offset_mm }); }
      const align = Model.mutate(() => Engine.alignLcsc({ apply: input.align_parts !== false }));
      Model.mutate(() => { Model.S.name = String(input.name); delete Model.S.fab; });
      const bc = await Engine.bomCheck({ online: false }), drc = Pcb.drc().summary;
      const bom = {}; for (const c of Model.S.components) { if (c.dnp || !ctx.Lib.footprint(c.footprint)) continue; const k = Model.lcscOf(c) || `(no LCSC) ${c.value} ${c.footprint}`; (bom[k] = bom[k] || { lcsc: Model.lcscOf(c) || null, value: c.value, refs: [] }).refs.push(c.ref); }
      const d = JSON.parse(Model.snapshot()); delete d.id;
      const r = await api('PUT', '/api/projects/', d);
      if (input.open !== false) { setCurrent(r.id); await showProject(r.id).catch(() => { }); }
      return { panel: input.name, id: r.id, boards: [list[0].p.name, ...steps.map(s => s.board)], steps, board_mm: [Model.S.board.w, Model.S.board.h], parts: Model.S.components.length,
        aligned_lcsc: align.changes.length ? align.changes.map(c => `${c.refs.join(', ')}: ${c.from} → ${c.to}`) : undefined,
        bom: Object.values(bom).map(b => ({ lcsc: b.lcsc, value: b.value, qty: b.refs.length, refs: b.refs.join(' ') })).sort((a, b) => b.qty - a.qty), bom_lines: Object.keys(bom).length,
        bom_warnings: bc.warnings.length ? bc.warnings.map(w => w.msg) : undefined, drc,
        next: 'ready_to_order checks it (stock, price) and writes the order folder' };
    }
    case 'ready_to_order': {
      const chk = await withProject(async () => { await ctx.kernelReady; return Engine.exec('order_check', Object.assign({}, input, { full: true }), 'agent'); }, false, 'order_check');
      const head = { verdict: chk.verdict, blockers: chk.blockers, warnings: chk.warnings, not_checked: chk.not_checked, replacements: chk.replacements, quote: chk.quote };
      if (chk.verdict === 'not_ready' && !input.force) return Object.assign(head, { folder: null, checklist: chk.checklist, note: 'Not exported: fix the blockers first (or ready_to_order {force: true})' });
      const j = await startJob('export_project', { out_dir: input.out_dir, dated: input.dated });
      // the checklist goes into the export folder when the export is done
      j.promise.then(r => { try { if (r && r.folder) { fs.writeFileSync(path.join(r.folder, 'ORDER-CHECKLIST.md'), chk.checklist); r.files.push('ORDER-CHECKLIST.md'); } } catch (e) { log('ORDER-CHECKLIST.md:', e.message); } }, () => { });
      const r = await awaitJob(j, JOB_WAIT);
      return Object.assign(head, r, { checklist_file: r && r.folder ? path.join(r.folder, 'ORDER-CHECKLIST.md') : 'written into the export folder when job ' + j.id + ' is done' });
    }
    case 'export_pcb_3d': return withProject(async () => {
      await ctx.kernelReady;
      const dir = path.resolve(String(input.out_dir || '')), r = ctx.Engine.pcbStl(input);
      const f = path.join(dir, (Model.S.name || 'board').replace(/[^\w.-]+/g, '_') + (input.board != null ? '-' + input.board : '') + '-bare-pcb.stl');
      fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(f, r.stl instanceof Uint8Array ? Buffer.from(r.stl) : r.stl);
      return { file: f, size_mm: r.size_mm, thickness_mm: r.thickness_mm, shrink_mm: r.shrink_mm, note: 'Board outline x thickness with the mounting holes, no parts: print it to test the case fit before the boards arrive' };
    }, false);
    case 'get_bom': return withProject(() => ctx.Exports.bom());   // same rows as the exported BOM (LCSC from lcscOf: matched / set numbers too)
  }
  if (!Engine.TOOLS.some(t => t.name === name)) throw new Error('Unknown tool ' + name);
  await ctx.kernelReady;   // the fast 3D kernel (enclosure scripts) is loaded before any tool runs
  if (NO_PROJECT.has(name)) { Model.load(Model.blank()); try { myLib = await api('GET', '/api/library'); } catch { } return Engine.exec(name, input, 'agent'); }
  return withProject(() => Engine.exec(name, input, 'agent'), !RO.has(name), name);
}

// Serialize calls: every tool loads, edits and saves the shared project.
let queue = Promise.resolve();
async function callChecked(name, input) {
  if (!(await ensureApp())) throw new Error(`The CircuitPilot app is not running at ${BASE} and could not be started. Ask the user to run "python server.py" in ${ROOT}.`);
  return callTool(name, input);
}
const run = (name, input) => (queue = queue.then(() => callChecked(name, input), () => callChecked(name, input)));

const WORKFLOW = `1. New design: create_project {name}. To continue an existing one: list_projects → open_project. Pass project (the id) in every call after that.
2. Parts: search_parts for real ICs, modules, regulators, connectors (JLCPCB catalogue) → get_part for the exact pinout. Passives (resistor, capacitor, LED, diode…) can be added by type.
3. Schematic: add_components (give x/y positions, ~150 units apart, related parts together) → connect pins with named nets (GND, +3V3, +5V are power nets) → run_erc and fix errors. Use sheets (add_sheet) for big designs.
4. Look at it: view_design {view:"schematic"} and fix crowded or confusing areas.
5. PCB: For a new layout call quick_place_pcb {route:true} to place, route and check DRC together. Omit route when placement needs review before routing. Move individual footprints when refinement is needed. After schematic edits use update_pcb_from_schematic to auto-place new parts inside the existing outline, using either usable side, then check DRC. Read the placement and routing results and fix any problems. Check with view_design {view:"pcb"} and {view:"pcb_3d"}.
6. Optional: enclosure — set_enclosure (parametric box) or, for wearables and custom cases, set_enclosure_script {template, params} (35 templates, no code, returns a 4-view picture + fit and manufacturability report); small edits: set_enclosure_script {vars} / {patch} (no resend); battery: list_batteries (charge_mA gives the charge rate), then params {battery, batteryPlace}; check_enclosure {process} for the full manufacturability check (thin walls, knife edges, slits, fit, leaks); electrode() in scripts for skin plates; export_enclosure {for: jlc3dp | jlccnc} writes STL / STEP / DXF + order README; view_design {view:"enclosure", overview / section + at / angle / thickness}. Datasheet text (set_documentation), Gerbers (export_gerbers {out_dir}).
Tell the user what you built and what to check (footprints against datasheets, antenna keep-out, power ratings).`;

const INSTRUCTIONS = `CircuitPilot is an AI schematic + PCB designer. These tools edit the CURRENT project (see list_projects / open_project / create_project); the user sees every change live in the CircuitPilot browser app.
Workflow: search_parts → get_part for real ICs/modules (exact pinout + footprint) → add_components → connect (named nets; GND / +3V3 / +5V are power nets) → run_erc → generate_pcb → export_gerbers.
Pins are "REF.PIN" using the pin number or name. Use create_part for parts missing from the database. If the project has a knowledge folder, read it (knowledge_list / knowledge_search / knowledge_read) and follow its rules.
Always pass project (the project id) in every tool call. Long tools (generate_pcb, route_pcb, update_pcb_from_schematic, export_project …) may return a job_id: call job_status {job_id} until it reports the result.
Save tokens: get_pcb_layout is compact (filter with refs / region / fields, add with include), run_drc lists 5 violations (full: true for all), view_design {size: "small"} for quick looks, get_tracks {near / region / vias_only}. One call for a full re-route: reroute (pours off → power nets first → rest → pours back → stitching → labels → DRC); batch runs many edits (routing too). Project notes (set_project_notes) come back with open_project.
Keep-outs: add_keepout (antenna end, under a coin cell …), strict rule set_design_rules {noViaInPad: true}; place_in_free_area moves parts to free board space; copy_block / copy_project copy a circuit block or a whole project; list_project_versions / restore_project_version undo an overwrite.
JLCPCB: jlcpcb_parts gives live stock / price for LCSC parts; jlcpcb_quote uploads the Gerbers and returns the live board price, build times and shipping. Orders are placed by the user with the Order at JLCPCB button in the app.
Draw single tracks yourself with add_track (pads "U1.3" + [x, y] corners, {x, y, via: true} to change layer; route_pcb keeps them), list them with get_tracks, delete with remove_tracks.
Vias: add_via {near: "U2.9"} (a pad) or {near: [x, y], net} finds the closest legal spot itself (all clearances, hole to hole, edge, keep-outs, no via in pad) and, from a pad, adds the short track to it — prefer it over guessing x, y. When run_drc says "Net GND is not routed" on a board with GND pours (pads the pour cannot reach with the full clearance), or the EasyEDA export warns about pads reached only through thin pour copper: connect_pads_to_pour {net: "GND"} joins every cut-off pad group with a via to the other layer's pour; then run_drc.
GitHub: save_to_github saves the open design (all: true: every design on this PC) to the user's GitHub repository, set up in the app's ⌥ GitHub dialog. After a full chip: chip_to_board puts it into the schematic as a packaged part with the parts it needs, chip_datasheet writes its datasheet. Look at your work: view_design returns a screenshot (schematic, pcb, pcb_3d, enclosure) drawn by the CircuitPilot tab open in the browser. Check the result after changes and fix what looks wrong.
Chip design (experimental): chip_process FIRST (SkyWater 130 nm, GlobalFoundries 180 nm, IHP 130 nm or a private one); everything after it follows that process. chip_library lists ready blocks (analog and digital) to start from: chip_analog_set { template } and chip_add_block. chip_status → chip_set_design (Verilog files and a testbench <top>_tb.v, kept with the project) → chip_simulate until it passes → chip_build {check_only: true} → chip_build → chip_job. build: "chip" makes a full chip with IO pads, bond pads and seal ring on the chosen process. The user sees the same design in 🧭 Tools → ChipPilot. Analog (ngspice): chip_analog_setup once → chip_analog_set (SPICE netlist) → chip_analog_sim, then chip_analog_tune (automatic sizing) or chip_analog_sim {params} until all_pass → chip_analog_layout (GDS and LEF with DRC and LVS; use_in_chip: true hands the block to the digital design).
Datasheet: get_documentation / set_documentation write the product text of the Documentation tab (the user exports the PDF there). For a readable schematic run organize_schematic (parts next to the pins they connect to, GND down, supplies up, wires routed); auto_layout sparingly.`;

// ---------- MCP over stdio (JSON-RPC 2.0, newline delimited) ----------
function startStdio() {
  const send = m => process.stdout.write(JSON.stringify(m) + '\n');
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => {
    buf += chunk; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (line) handle(line).catch(e => log('handler error', e));
    }
  });
  process.stdin.on('end', () => process.exit(0));
  async function handle(line) {
    let msg; try { msg = JSON.parse(line); } catch { return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
    const { id, method, params = {} } = msg;
    const reply = result => id !== undefined && send({ jsonrpc: '2.0', id, result });
    const fail = (code, message) => id !== undefined && send({ jsonrpc: '2.0', id, error: { code, message } });
    switch (method) {
      case 'initialize':
        return reply({ protocolVersion: params.protocolVersion || '2025-06-18', capabilities: { tools: { listChanged: true }, prompts: { listChanged: false } }, serverInfo: { name: 'circuitpilot', version: '1.0.0' }, instructions: INSTRUCTIONS });
      // ready-made prompt in the client's prompt menu (Claude Desktop: + → CircuitPilot)
      case 'prompts/list': return reply({ prompts: [{ name: 'design_board', title: 'Design a board with CircuitPilot', description: 'Describe a circuit; Claude designs the schematic, PCB and (optionally) the enclosure in CircuitPilot', arguments: [{ name: 'description', description: 'What should the board do? e.g. "ESP32-C3 with a BME280 sensor and USB-C, 30 × 30 mm"', required: true }] }] });
      case 'prompts/get': {
        if (params.name !== 'design_board') return fail(-32602, 'Unknown prompt ' + params.name);
        const desc = (params.arguments && params.arguments.description) || '';
        return reply({ description: 'Design a board with CircuitPilot', messages: [{ role: 'user', content: { type: 'text', text: `Use CircuitPilot (call start_here first) to design this board: ${desc}\n\nCreate a new project, pick real JLCPCB parts, build and check the schematic, make and route the PCB, look at the result with view_design, then tell me what you built and what I should check.` } }] });
      }
      case 'notifications/initialized': case 'notifications/cancelled': return;
      case 'ping': return reply({});
      case 'tools/list': reloadEngine(); return reply({ tools: TOOLS.map(t => ({ name: t.name, description: t.description, inputSchema: t.input_schema })) });
      case 'tools/call': {
        try {
          if (reloadEngine()) send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
          const out = await run(params.name, params.arguments || {});
          if (out && typeof out === 'object' && out.__image) {   // view_design: hand the screenshot to the model as an image
            const { __image, ...rest } = out;
            return reply({ content: [{ type: 'image', data: __image.data, mimeType: __image.mime }, { type: 'text', text: JSON.stringify(rest, null, 1) }] });
          }
          const stale = outdated() ? [{ type: 'text', text: 'Note: CircuitPilot was updated after this tool server started — its tool list (and code) is the old one. Reconnect / restart the CircuitPilot MCP server to get the new tools and options.' }] : [];
          return reply({ content: [{ type: 'text', text: typeof out === 'string' ? out : JSON.stringify(out, null, 1) }, ...stale] });
        } catch (e) { return reply({ content: [{ type: 'text', text: 'Error: ' + e.message }], isError: true }); }
      }
      default: return fail(-32601, 'Method not found: ' + method);
    }
  }
  log(`MCP server ready (stdio) → ${BASE}`);
}

// ---------- REST API (--http PORT) ----------
function startHttp(port, host) {
  const openapi = () => ({
    openapi: '3.1.0', info: { title: 'CircuitPilot tools', version: '1.0.0', description: INSTRUCTIONS }, servers: [{ url: `http://${host}:${port}` }],
    paths: Object.fromEntries(TOOLS.map(t => [`/tools/${t.name}`, { post: { operationId: t.name, summary: t.description, requestBody: { content: { 'application/json': { schema: t.input_schema } } }, responses: { 200: { description: 'Tool result' } } } }])),
  });
  http.createServer(async (req, res) => {
    const out = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj, null, 1)); };
    if (PASSWORD) {
      const a = req.headers.authorization || '';
      if (a.slice(7).trim().toLowerCase() !== PASSWORD.toLowerCase()) return out(401, { error: 'Send Authorization: Bearer <app password>' });
    }
    const url = new URL(req.url, 'http://x');
    if (req.method === 'GET' && (url.pathname === '/tools' || url.pathname === '/')) return out(200, TOOLS);
    if (req.method === 'GET' && url.pathname === '/openapi.json') return out(200, openapi());
    const m = /^\/tools\/([\w-]+)$/.exec(url.pathname);
    if (req.method === 'POST' && m) {
      let body = ''; for await (const c of req) body += c;
      let input = {}; try { input = body ? JSON.parse(body) : {}; } catch { return out(400, { error: 'Body must be JSON' }); }
      try {
        return out(200, { result: await run(m[1], input) });
      } catch (e) { return out(400, { error: e.message }); }
    }
    out(404, { error: 'Use GET /tools, GET /openapi.json or POST /tools/<name>' });
  }).listen(port, host, () => log(`REST API on http://${host}:${port}  (GET /tools, POST /tools/<name>, GET /openapi.json) → ${BASE}`));
}

const argv = process.argv.slice(2), hi = argv.indexOf('--http');
if (hi >= 0) startHttp(+argv[hi + 1] || 5174, argv.includes('--public') ? '0.0.0.0' : '127.0.0.1');
else startStdio();
