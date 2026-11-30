'use strict';
// AI Copilot: multi-provider model calls, tool definitions, agent loop (Agent / Ask / Plan modes).
const AI = (() => {
  const MODELS = [
    { id: 'claude-fable-5-1', label: 'Claude Fable 5.1', provider: 'anthropic' },
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', provider: 'anthropic' },
    { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', provider: 'anthropic' },
    { id: 'claude-haiku-4-5-20251001', label: 'Claude Haiku 4.5', provider: 'anthropic' },
  ];
  const PRESETS = {
    'OpenAI': 'https://api.openai.com/v1',
    'Google Gemini': 'https://generativelanguage.googleapis.com/v1beta/openai',
    'xAI Grok': 'https://api.x.ai/v1',
    'OpenRouter': 'https://openrouter.ai/api/v1',
    'Local :8080': 'http://localhost:8080/v1',
    'Ollama (local)': 'http://localhost:11434/v1',
    'Ollama Cloud': 'https://ollama.com/v1',
    'LM Studio (local)': 'http://localhost:1234/v1',
  };
  // no model is preselected: the user connects a provider first (🔑 Connect AI)
  const defaults = { anthropicKey: '', oaiBase: '', oaiKey: '', oaiModels: '', model: '', maxTokens: 8192, includeContext: true, webAccess: true, braveKey: '', rememberKeys: false };
  let settings = Object.assign({}, defaults);
  try { Object.assign(settings, JSON.parse(localStorage.getItem('cp.settings') || '{}')); } catch (e) { }
  // API keys are kept only for this browser session (sessionStorage: gone when the tab closes), unless the user ticks
  // "remember this key on this PC": then they are also saved in localStorage. Keys saved by older versions move to the session.
  const KEYS = 'cp.keys';
  const readKeys = () => { try { return JSON.parse(sessionStorage.getItem(KEYS) || '{}'); } catch (e) { return {}; } };
  const writeKeys = k => { try { sessionStorage.setItem(KEYS, JSON.stringify(k)); } catch (e) { } };
  const keysOf = s => ({ anthropicKey: s.anthropicKey || '', oaiKey: s.oaiKey || '', providers: Object.fromEntries((s.providers || []).map(p => [p.id, p.key || ''])) });
  const withoutKeys = s => { const c = JSON.parse(JSON.stringify(s)); c.anthropicKey = ''; c.oaiKey = ''; (c.providers || []).forEach(p => { p.key = ''; }); return c; };
  const saveSettings = s => {
    settings = Object.assign(settings, s);
    writeKeys(keysOf(settings));
    try { localStorage.setItem('cp.settings', JSON.stringify(settings.rememberKeys ? settings : withoutKeys(settings))); } catch (e) { }
  };
  {
    const ks = readKeys(), kp = ks.providers || {};
    settings.anthropicKey = ks.anthropicKey || settings.anthropicKey || '';
    settings.oaiKey = ks.oaiKey || settings.oaiKey || '';
    if (Array.isArray(settings.providers)) settings.providers.forEach(p => { p.key = kp[p.id] || p.key || ''; });
    saveSettings({});   // moves any key left in localStorage by an older version into this session
  }
  // Several OpenAI-compatible providers can be saved at once, each with its own URL, key and models:
  // settings.providers = [{ id, name, base, key, models: 'a, b' }]; a model is chosen as "<provider id>::<model id>".
  const hostName = base => { try { const h = new URL(base).hostname.replace(/^www\./, ''); return { 'generativelanguage.googleapis.com': 'Google Gemini', 'ollama.com': 'Ollama Cloud', 'api.openai.com': 'OpenAI', 'openrouter.ai': 'OpenRouter', 'api.x.ai': 'xAI Grok', localhost: 'Local server', '127.0.0.1': 'Local server' }[h] || h; } catch (e) { return 'Custom'; } };
  if (!Array.isArray(settings.providers)) {   // older single-provider settings → the first entry of the list
    settings.providers = [];
    if (settings.oaiBase) {
      settings.providers.push({ id: 'p1', name: hostName(settings.oaiBase), base: settings.oaiBase, key: settings.oaiKey || '', models: settings.oaiModels || '' });
      if (settings.model && (settings.oaiModels || '').split(',').map(s => s.trim()).includes(settings.model)) settings.model = 'p1::' + settings.model;
    }
    saveSettings({});
  }
  // add or update a provider (same base URL = same provider); returns its id
  function saveProvider(p) {
    const list = settings.providers.slice(), base = String(p.base || '').trim().replace(/\/+$/, '');
    if (!base) throw new Error('Enter the base URL of the provider (e.g. https://api.example.com/v1)');
    let cur = list.find(x => (p.id && x.id === p.id) || x.base === base);
    if (!cur) { let n = list.length + 1; while (list.some(x => x.id === 'p' + n)) n++; cur = { id: 'p' + n }; list.push(cur); }
    Object.assign(cur, { name: String(p.name || '').trim() || hostName(base), base, key: String(p.key || '').trim(), models: Array.isArray(p.models) ? p.models.join(', ') : String(p.models || '') });
    saveSettings({ providers: list });
    return cur.id;
  }
  function removeProvider(id) {
    saveSettings({ providers: settings.providers.filter(p => p.id !== id), model: String(settings.model).startsWith(id + '::') ? '' : settings.model });
  }
  // Local model servers (localhost / this PC) are reached through server.py's /llm-proxy/<port>/,
  // which works from phones on the LAN and sidesteps missing CORS headers.
  let proxyOk = null;
  async function hasProxy() {
    if (proxyOk !== null) return proxyOk;
    try { const r = await fetch('/llm-proxy/_ping'); proxyOk = r.ok && (await r.json()).ok === true; } catch (e) { proxyOk = false; }
    return proxyOk;
  }
  // Providers whose API refuses requests from web pages (no CORS headers, e.g. NVIDIA) are reached through
  // /llm-ext/<base64url of the base URL>: server.py on the desktop version only (the web version never relays keys).
  // Remembered per host after the first refused request.
  const viaProxy = new Set((() => { try { return JSON.parse(localStorage.getItem('cp.corsHosts') || '[]'); } catch (e) { return []; } })());
  const b64url = s => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const extBase = base => `${location.origin}/llm-ext/${b64url(String(base).trim().replace(/\/+$/, ''))}`;
  // On the web version (pcbgo.site, no server.py) API keys only go straight to the provider: a provider that refuses
  // browser requests (no CORS — Ollama Cloud, NVIDIA …) simply does not work there. With server.py (desktop app /
  // start.bat) such providers go through the user's own PC.
  let webMode = null;
  const websiteLocalOrigin = /(^|\.)pcbgo\.site$/i.test(location.hostname) ? 'http://127.0.0.1:5173' : '';
  const websiteLocalBase = websiteLocalOrigin && websiteLocalOrigin + '/api/localai/inference/v1';
  const managedLocal = name => /^(Local AI \(this PC\)|pcbgo-v1 on this PC)$/.test(name || '');
  async function onWeb() { if (webMode === null) { try { webMode = !!(window.CPStatic && await CPStatic.detect() === 'static'); } catch (e) { webMode = false; } } return webMode; }
  const desktopOnly = host => new Error(`${host} does not accept requests from web pages. On the web, CircuitPilot sends your key only straight to the provider — never through a server — so use ${host} in the desktop version.`);
  // how a provider is reached: 'direct' (browser → provider), 'desktop' (web version: not possible, desktop only),
  // 'pc' (via server.py on this PC), 'local' (a model server on this PC)
  function routeOf(base) {
    let u; try { u = new URL(String(base || '').trim()); } catch (e) { return 'direct'; }
    const local = ['localhost', '127.0.0.1', '0.0.0.0', '[::1]', location.hostname].includes(u.hostname) && u.protocol === 'http:';
    if (local) return 'local';
    const needs = /(^|\.)ollama\.com$/.test(u.hostname) || viaProxy.has(u.host);
    return needs ? (webMode ? 'desktop' : 'pc') : 'direct';
  }
  // the shared AI answers 429 with x-pool-busy when every account is at its request limit for this minute:
  // wait as the relay says (retry-after) and try again, a few times, unless the user stops the request
  async function poolFetch(base, path, opts) {
    for (let n = 0; ; n++) {
      const r = await fetch(base + path, opts);
      if (r.status !== 429 || r.headers.get('x-pool-busy') !== '1' || n >= 4) return r;
      const wait = Math.min(Number(r.headers.get('retry-after')) || 15, 60) * 1000;
      await new Promise((resolve, reject) => {
        const t = setTimeout(resolve, wait);
        if (opts.signal) opts.signal.addEventListener('abort', () => { clearTimeout(t); reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
      });
    }
  }
  async function llmFetch(base, path, opts = {}) {
    if (/\/pool\/v1$/.test(String(base || '').trim().replace(/\/+$/, ''))) return poolFetch(String(base).trim().replace(/\/+$/, ''), path, opts);
    base = String(base || '').trim().replace(/\/+$/, '');
    if (base && base === websiteLocalBase) {
      const headers = new Headers(opts.headers);
      headers.delete('Authorization');
      headers.set('X-CircuitPilot-App', '1');
      let r;
      try { r = await fetch(base + path, { ...opts, headers, credentials: 'omit' }); }
      catch (e) {
        if (opts.signal?.aborted) throw e;
        throw new Error('Could not reach the Windows app from pcbgo.site. Keep CircuitPilot running and allow local network access if your browser asks. You can also open the chat directly in the Windows app.');
      }
      if (r.status === 404) throw new Error('Update the CircuitPilot Windows app to connect this website to Local AI.');
      if (r.status === 503) throw new Error('Local AI is stopped or still loading. Open Local AI and wait for the model to be ready.');
      return r;
    }
    const web = await onWeb();
    let host = ''; try { host = new URL(base).host; } catch (e) { }
    if (web && /(^|\.)ollama\.com$/.test(host.replace(/:\d+$/, ''))) throw desktopOnly(host);
    const resolved = await resolveBase(base);
    const direct = resolved === base && /^https:/.test(base);   // local servers and Ollama Cloud already have their own route
    // the local proxy reaches any port on this PC only for CircuitPilot's own page (this header proves it)
    if (resolved.includes('/llm-proxy/')) opts = Object.assign({}, opts, { headers: Object.assign({}, opts.headers, { 'X-CircuitPilot-App': '1' }) });
    if (direct && viaProxy.has(host) && !web) return fetch(extBase(base) + path, opts);
    // a base URL without a path (http://127.0.0.1:8899): servers like Maya / vLLM answer /models there but chat only
    // under /v1 — on a 404, use /v1
    let noPath = false; try { noPath = /^\/?$/.test(new URL(base).pathname); } catch (e) { }
    if (noPath) {
      const r = await fetch(resolved + path, opts).catch(() => null);
      if (r && r.status !== 404) return r;
      return llmFetch(base + '/v1', path, opts);
    }
    try { return await fetch(resolved + path, opts); }
    catch (e) {
      if (!direct || e.name === 'AbortError' || e.name === 'TimeoutError' || (opts.signal && opts.signal.aborted)) throw e;
      if (web) throw new Error(`Could not reach ${host}. Check your connection and try again — if it keeps failing, ${host} probably does not accept requests from web pages: then it works only in the desktop version.`);
      viaProxy.add(host); try { localStorage.setItem('cp.corsHosts', JSON.stringify([...viaProxy])); } catch (x) { }   // desktop: through server.py on this PC
      return fetch(extBase(base) + path, opts);
    }
  }
  async function resolveBase(base) {
    base = String(base || '').trim().replace(/\/+$/, '');
    let u; try { u = new URL(base); } catch (e) { throw new Error('Invalid base URL: ' + base); }
    const local = ['localhost', '127.0.0.1', '0.0.0.0', '[::1]', location.hostname].includes(u.hostname);
    if (local && u.protocol === 'http:' && await hasProxy()) return `${location.origin}/llm-proxy/${u.port || 80}${u.pathname.replace(/\/+$/, '')}`;
    // cloud APIs that don't allow browser (CORS) calls go through server.py's fixed-destination proxy
    if (/(^|\.)ollama\.com$/.test(u.hostname) && await hasProxy()) return `${location.origin}/llm-cloud/ollama${u.pathname.replace(/\/+$/, '')}`;   // desktop only
    return base;
  }
  async function fetchModels(base, key) {
    const headers = {}; if (key) headers.authorization = 'Bearer ' + key;
    const res = await llmFetch(base, '/models', { headers, signal: AbortSignal.timeout(15000) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(friendlyError(res.status, (Array.isArray(j) ? j[0] : j)?.error?.message || res.statusText));
    const ids = (j.data || j.models || []).map(m => String(m.id || m.name || '').replace(/^models\//, '')).filter(Boolean);
    if (!ids.length) throw new Error('Server returned no models');
    return ids;
  }
  // the provider's error plus what to do about it
  function friendlyError(status, msg) {
    msg = String(msg || '').trim() || 'request failed';
    const hint = status === 401 || /api.?key not valid|invalid api.?key|valid api.?key|incorrect api.?key|unauthori[sz]ed|authentication/i.test(msg) ? 'The API key was not accepted. Check that you pasted the whole key (⚙ Settings or 🔑 Connect AI).'
      : status === 402 || status === 403 || /subscription|upgrade|paid plan|billing|permission/i.test(msg) ? 'Your plan may not include this model. Pick another model in the menu above the chat.'
      : status === 404 || /model .*not found|no such model|does not exist/i.test(msg) ? 'This model is not available with this key. Pick another model in the menu above the chat.'
      : status === 429 || /rate limit|quota|too many requests|resource.?exhausted/i.test(msg) ? 'The provider\'s rate limit was reached (free plans allow a limited number of requests per minute or day). Wait a minute and try again, or pick a smaller model.'
      : /tool/i.test(msg) ? 'This model does not support tool calling, which the copilot needs. Pick another model (e.g. gpt-oss:120b on Ollama Cloud or a Gemini Flash model).'
      : '';
    return `API ${status}: ${msg}${hint ? ' — ' + hint : ''}`;
  }
  // CircuitPilot shared AI: the relay's pool of the owner's accounts, for a signed-in GitHub user (no key of their own).
  // The GitHub token is sent to the relay, which checks it with GitHub and does not store it; it is never saved here.
  const sharedToken = () => { try { return (typeof GitHub !== 'undefined' && GitHub.getIdToken()) || ''; } catch (e) { return ''; } };
  const sharedModels = () => { const t = sharedToken(); return t ? [{ id: 'shared::circuitpilot', model: 'circuitpilot', label: 'CircuitPilot shared AI (daily limit)', provider: 'openai', pid: 'shared', pname: 'CircuitPilot shared', base: ((window.CP_CONFIG && CP_CONFIG.relay) || '').replace(/\/+$/, '') + '/pool/v1', key: t }] : []; };
  const allModels = () => [...(settings.anthropicKey ? MODELS : []), ...sharedModels(), ...settings.providers.flatMap(p => String(p.models || '').split(',').map(s => s.trim()).filter(Boolean)
    .map(id => ({ id: p.id + '::' + id, model: id, label: id, provider: 'openai', pid: p.id, pname: p.name,
      base: websiteLocalBase && managedLocal(p.name) ? websiteLocalBase : p.base,
      key: websiteLocalBase && managedLocal(p.name) ? '' : p.key })))];

  // Tools live in engine.js (shared with the MCP server / REST API).
  const TOOLS = Engine.TOOLS, execTool = Engine.exec;

  // ---------- prompts ----------
  const BASE = `You are CircuitPilot, an expert electronics engineer embedded in a schematic + PCB design app. You design circuits by calling tools that edit the live schematic, then lay out the PCB.

DESIGN MODEL
- Components: ref (R1, C1, U1, Q1, D1, J1 ...), library type, value, schematic x/y (grid 10; a resistor is 60 wide; signal flows left→right, supply at top, ground at bottom), rotation 0/90/180/270, and footprint.
- SCHEMATIC SPACING: keep parts well apart so net labels never collide — at least 120 units between small parts and 250+ units between ICs / modules (their pins carry long net labels); put each functional block in its own area. The app also pushes overlapping parts apart after every edit, but plan the spacing yourself.
- MULTI-SHEET: for designs with more than ~15 parts or several blocks, split the schematic into sheets (add_sheet, or sheet: n in add_components): e.g. 1 Power, 2 MCU, 3 Sensors / IO, 4 Connectors. Nets connect across sheets by name. Use list_sheets to locate an empty tab, then delete_sheet {"sheet":2} with its current number.
- Connectivity is by named nets. Pins are referenced "REF.PIN" with the pin number or name ("R1.1", "Q1.B", "U1.VCC"). A name shared by several pins (e.g. "U1.GND") connects all of them.
- Nets named GND or supply names (VCC, VDD, +5V, +3V3, +12V, VBAT, VIN ...) render as power symbols. Give meaningful names to important signals (OUT, LED_K, SDA, TRIG ...); otherwise any name is fine.
- Pin numbering: resistor/capacitor/inductor 1,2; electrolytic 1=+ 2=-; diode/LED/zener/schottky 1=K(cathode) 2=A(anode); npn/pnp 1=B 2=E 3=C; nmos/pmos 1=G 2=S 3=D; regulator 1=IN 2=GND 3=OUT; opamp 2=IN- 3=IN+ 4=V- 6=OUT 7=V+; potentiometer 1, 2=W(wiper), 3; battery 1=+ 2=-.
- COMPONENTS: Add ordinary resistors, capacitors and inductors directly. Example: {"components":[{"ref":"R1","type":"resistor","value":"10k","footprint":"0603"}]}. Use the requested size when specified. For exact ICs, modules, connectors or specified part numbers, use search_parts → get_part → add_components_input. Copy the returned key into lcsc and omit type and footprint. Footprint labels from get_part are display text. Use the returned pins when connecting nets. Prefer in-stock Basic parts when suitable. Use match_jlcpcb_parts to fill assembly part numbers.
- CUSTOM PARTS: if a part is not in the database (or the user asks), create it with create_part (pins + footprint generator or explicit pads), then add_components {lcsc: <returned key>}. Fix wrong pinouts/footprints with update_part.
- PROJECT KNOWLEDGE: when the project has a knowledge folder, follow its requirements, conventions and guides. Use knowledge_search / knowledge_read for details not included below.
- PCB WORKFLOW: on a new design use quick_place_pcb {"route":true} to place, route and check DRC in one call. Use run_drc for additional violations if the report has more. If the layout needs visual review or manual adjustments before routing, call Quick place without route, then route_pcb and run_drc. After adding, removing, rewiring or changing parts on an existing PCB, use update_pcb_from_schematic first. It finds room inside the outline on either usable side and routes incomplete nets. If parts cannot fit, make room or enlarge the board. Inspect the result with run_drc and adjust placement around nets that fail.
- PCB PLACEMENT: when asked to place or auto-place, first call quick_place_pcb. For focused changes or routing problems on an existing layout, read get_pcb_layout {include: ["pins"]} (part sizes, pins with their nets and positions), then decide a floor plan like an experienced layout engineer: connectors on the board edges facing out; the main IC central with room (1–2 mm) around fine-pitch sides for fan-out; each decoupling capacitor within ~1–2 mm of the power pin it serves, on the same side; crystal and its caps right next to the MCU clock pins; regulator and bulk caps near the power input; USB / differential pairs short and straight from connector to IC; group parts by function along the signal flow; avoid placing parts where they block the straight path between an IC and its connector. Apply it in ONE place_footprints call (all parts), then route_pcb; if nets stay unrouted, move the parts around them (another place_footprints).
- HAND-ROUTED TRACKS (when the user asks to route a net a certain way, for critical nets — RF, crystals, USB pairs, power paths — or to fix what the autorouter did): get_pcb_layout {refs: [the parts]} for pad positions, then add_track {points: ["U1.3", [x, y], {x, y, via: true}, "C2.1"], corner: "45"} draws one track pad to pad through your corners; it reports new DRC problems — if any, remove_tracks {tracks: [...]} and draw it again with other corners. get_tracks lists every track. VIAS: add_via {near: "U2.9"} (a pad) or {near: [x, y], net} finds the closest legal via spot itself (all clearances, hole to hole, edge, keep-outs, no via in pad) and from a pad draws the short track to it — use that instead of guessing x, y; it also changes layer for a track. When run_drc reports "Net GND is not routed" (or another pour net) — pads the pour cannot reach with the full clearance — or the EasyEDA export warns about pads joined only through thin pour copper, call connect_pads_to_pour {net: "GND"}: it joins every cut-off pad group with a via to the other layer's pour and reports what it did; then run_drc. route_pcb keeps hand-drawn tracks and routes the rest around them.
- CUSTOM 3D DESIGNS: for anything beyond a plain box — wearables (wristband / watch pods like Whoop, rings, clips), ECG / EEG / EMG patches with electrode holes, curved, rounded or organic housings, mounts, brackets. FASTEST: set_enclosure_script {template, params} — a tested template sized from the board with your changes (shape, wall, curve, strap, lugs, electrodes, battery, batteryPlace, label …), no code; builds in about a second and returns a picture (4 views) plus the fit report. Templates: 10 wrist, 10 chest/ECG, 7 body-worn, 8 boxes (enclosure_script_help lists them and their params). Only when a template cannot do it, write a 3D script (enclosure_script_help has the API: booleans, hull, extrude / revolve, bend around the wrist, smooth, text, honeycomb grilles, screw bosses, measure) and send it as code. Fix every collision with the PCB / components / battery and any script error, and call again until it is clean; look at the picture. Ask about key dimensions you cannot infer (wrist size, strap width, electrode type/spacing) only if they matter; otherwise use sensible defaults and say which you chose.
- BATTERIES: when the device runs on a battery, pick one with list_batteries (filter by size the case allows, capacity, avg_mA for runtime, peak_mA for radios, charge_mA for the charge rate — XIAO nRF52840 charges at 50 mA): LIR coin cells (rechargeable), CR coins (primary, only a few mA), LiPo pouches (any size code such as lipo-302020, or your own {t, w, l, mAh}), 10440 … 21700. Put it in the case with params {battery, batteryPlace} (custom; envelope also takes batterySide, batteryRotate, batteryTilt) or set_enclosure {battery, batteryPlace} (box): the case grows to hold it. Rechargeable cells need a Li-ion charger IC on the PCB; tell the user which cell you chose, the estimated runtime and the charge rate.
- MANUFACTURABILITY: every enclosure build checks it for the process (set_enclosure {process: mjf | sls | sla | fdm}): thin walls, knife edges, slits, lid fit, openings no connector explains. Fix what it reports; check_enclosure runs the full check with a heatmap picture. Small fixes: set_enclosure_script {vars: {t: 2.2}} or {patch: [{find, replace}]} — don't resend the whole script.
- DESIGN SHAPES (the user's ✎ Design editor, Tinkercad style): set_enclosure {shapes: [...]} places boxes, cylinders, text, connector holes (stadium 9.6 × 3.8 for USB-C), screw bosses (group of a solid cylinder + a hole) on top of the custom script — solids join a part or become their own, holes cut every printed part. get_enclosure returns the list: keep the user's shapes when you change the list (it replaces the whole list), and prefer changing the script for the main body.
- MANUFACTURING RULES: the project can keep its rules (set_enclosure {rules: {minWall, fit, minRidge, minPart}}): the enclosure tools use them as defaults and the checks enforce them — set them once instead of repeating them in every script. Before ordering, jlc3dp_quote / jlccnc_quote say what the JLC sites will refuse or flag (size limits, thin walls, manual quotes); export_project {dated: true} writes PCB + enclosure + flat parts + ORDER-README in one folder.
- SKIN ELECTRODES / METAL PARTS: use electrode({…}) in the script (recess + wire hole + flat plate, follows a wrist curve); plates are 'metal' parts exported as DXF + STEP + all plates as one part on 5 mm bars (order that one at JLCCNC: stainless 304, finish none under 1 mm) — no lanced tabs (the wire joins the back over the hole); face: 'top' for finger / lid plates. Gold PCB electrodes: export_electrodes {as: 'pcb'} (projects: [...] merges several designs), then jlcpcb_quote {gerber_zip}. Before ordering prints: jlc3dp_quote {material} (the material the user will pick). Keep skin electrodes on the same face ≥ 5 mm apart. Modules (XIAO, Pico …) have their USB port in pcb.parts[].port: connectorCuts() opens it; only parts with edge (plugs) need wall holes — never wire pads.
- CNC MILLING AT HOME (CNC 3018 Pro, GRBL): set_design_rules {preset: 'cnc3018'} (1 layer, 0.9 mm tracks, 0.4 mm gaps, 1.5 mm from the edge, no vias, 0805+ parts) before generate_pcb, route, then export_cnc_gcode (isolation + drill per bit + cutout with tabs). Ask the user where the parts go and pass parts_side: "bare" (through-hole parts from the side without copper, 1206 on the copper — milled mirrored) or "copper" (all parts on the copper side, not mirrored). Report its warnings (nets closer than the V-bit stay shorted; vias need wire links).
- LOOK AT YOUR WORK: view_design returns a screenshot of the schematic, the 2D PCB, the 3D board or the enclosure. After building or changing something, look at it (e.g. crowded or overlapping symbols, parts far apart, odd placement, a connector not on the edge, a part sticking out of the case) and fix what you see. Ask only for the view you need; each image uses context.
- DOCUMENTATION: the Documentation tab makes a product datasheet PDF. Read it with get_documentation and write the text with set_documentation (title, tagline, description, features, applications, notes; title/company/version also fill the schematic title block). Base every claim on the design. Specs, images and BOM are automatic.
- ENCLOSURE: the Enclosure tab builds a 3D-printable case fitted to the PCB (STL + OpenSCAD). Use add_mounting_holes for screw standoffs (then route_pcb), set_enclosure for wall/lid/heights/vents, add_enclosure_cutout for extra openings (switches, cables, displays), get_enclosure to check sizes. Connector openings and LED/button lid holes are automatic.
- INTERNET: you can use web_search and web_fetch for anything you need — datasheets (pinouts, absolute maximum ratings, reference/application circuits, recommended layouts), application notes, part availability and prices, calculations or standards. Read the relevant datasheet before choosing values for unfamiliar chips. Cite the URLs you relied on.
- If the database is unavailable, use type "ic" with "pins" = the exact datasheet pin names in pin-number order (e.g. NE555: ["GND","TRIG","OUT","RESET","CTRL","THR","DIS","VCC"]) and an appropriate footprint (DIP-8, SOIC-8, ...). Use "connector" for headers/terminals with descriptive pin names.

Use real, purchasable part values and show key calculations briefly (e.g. LED resistor = (Vs - Vf)/I). Keep replies concise and well formatted (markdown).`;

  const MODE = {
    agent: `MODE: AGENT — you can edit the design.
Workflow: 1) one or two sentences on the approach + key values; 2) add_components in ONE batch with sensible x/y; 3) connect ALL nets in ONE batch (every pin connected unless intentionally unused); 4) run_erc and fix real problems; 5) if the user wants a board/PCB, follow the PCB workflow and report routed/unrouted nets; 6) finish with a short summary (BOM highlights, things to double-check). If the design already has parts, modify it rather than starting over unless asked.`,
    ask: `MODE: ASK — read-only. You may inspect the design with get_design / run_erc / pcb_status / list_parts, but you cannot modify anything. Answer questions, review the design, explain circuit theory, suggest components and point out bugs.`,
    plan: `MODE: PLAN — do NOT modify the design. Produce a clear implementation plan in markdown:
## Goal  ## Key decisions & calculations  ## Bill of materials (table: Ref | Type | Value | Footprint | Purpose)  ## Connections (table: Net | Pins)  ## Steps
Use refs and pin names exactly as they will be used with the tools. End by telling the user to press **Execute plan** to build it.`
  };

  const designContext = Engine.designContext;

  // ---------- provider adapters (neutral history -> provider format) ----------
  // Attachments on a user message: {name, kind: 'image'|'pdf'|'text', mime, data (base64, images/PDFs), text (extracted)}
  const fileText = f => `\n\n[Attached file: ${f.name}${f.pages ? ` (${f.pages} pages)` : ''}]\n` + (f.text ? f.text : f.data ? '' : '(content not available — the file was attached in an earlier session; ask the user to attach it again if needed)');
  function anthropicUser(m) {
    const b = [];
    for (const f of m.files || []) {
      if (f.kind === 'image' && f.data) b.push({ type: 'image', source: { type: 'base64', media_type: f.mime, data: f.data } });
      else if (f.kind === 'pdf' && f.data) b.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: f.data }, title: f.name });
    }
    const extra = (m.files || []).filter(f => !((f.kind === 'image' || f.kind === 'pdf') && f.data)).map(fileText).join('');
    b.push({ type: 'text', text: (m.text || '') + extra || '(see attachment)' });
    return b;
  }
  function openaiUser(m) {
    const files = m.files || [];
    const text = (m.text || '') + files.filter(f => !(f.kind === 'image' && f.data)).map(fileText).join('');
    const imgs = files.filter(f => f.kind === 'image' && f.data);
    if (!imgs.length) return text;
    return [{ type: 'text', text: text || '(see image)' }, ...imgs.map(f => ({ type: 'image_url', image_url: { url: `data:${f.mime};base64,${f.data}` } }))];
  }
  // Screenshots from view_design: only the two most recent are sent to the model (older ones would just re-cost
  // context on every request); models that refuse images get a short note instead (noVision).
  const noVision = new Set();
  function liveShots(hist) {
    const ids = []; for (const m of hist) if (m.role === 'tool') for (const r of m.results || []) if (r.image && r.image.data) ids.push(r.id);
    return new Set(ids.slice(-2));
  }
  const shotNote = (r, live, vision) => !r.image ? '' : !vision ? '\n(The screenshot was not sent: this model cannot read images.)' : !live.has(r.id) ? '\n(Earlier screenshot omitted; call view_design again to look at the current design.)' : '';
  function toAnthropic(hist, vision = true) {
    const out = [], live = liveShots(hist);
    const push = (role, blocks) => { const last = out[out.length - 1]; if (last && last.role === role) last.content.push(...blocks); else out.push({ role, content: blocks }); };
    for (const m of hist) {
      if (m.role === 'user') push('user', anthropicUser(m));
      else if (m.role === 'assistant') {
        const b = []; if (m.text) b.push({ type: 'text', text: m.text });
        for (const t of m.toolCalls || []) b.push({ type: 'tool_use', id: t.id, name: t.name, input: t.input || {} });
        if (b.length) push('assistant', b);
      } else if (m.role === 'tool') push('user', m.results.map(r => ({ type: 'tool_result', tool_use_id: r.id, is_error: !!r.error,
        content: vision && live.has(r.id) ? [{ type: 'text', text: r.content }, { type: 'image', source: { type: 'base64', media_type: r.image.mime, data: r.image.data } }] : r.content + shotNote(r, live, vision) })));
    }
    return out;
  }
  function toOpenAI(hist, system, vision = true, base = '') {
    const out = [{ role: 'system', content: system }], live = liveShots(hist);
    for (const m of hist) {
      if (m.role === 'user') out.push({ role: 'user', content: openaiUser(m) });
      else if (m.role === 'assistant') {
        const o = { role: 'assistant', content: m.text || '' };
        // Gemini "thinking" models require each tool call's thought_signature to be sent back unchanged.
        // Calls recorded before this fix (or from another provider) get Google's documented bypass value.
        const gem = /generativelanguage\.googleapis\.com/.test(base);
        // In a parallel batch Gemini signs only the first call — replay exactly what it sent; batches recorded with no
        // signature at all (older history) get the bypass value on their first call.
        const signed = (m.toolCalls || []).some(t => t.extra);
        if (m.toolCalls && m.toolCalls.length) o.tool_calls = m.toolCalls.map((t, k) => Object.assign({ id: t.id, type: 'function', function: { name: t.name, arguments: JSON.stringify(t.input || {}) } },
          t.extra ? { extra_content: t.extra } : (gem && !signed && k === 0) ? { extra_content: { google: { thought_signature: 'skip_thought_signature_validator' } } } : {}));
        out.push(o);
      } else if (m.role === 'tool') {
        // tool messages are text-only for OpenAI-compatible APIs: the screenshot follows as a user message
        for (const r of m.results) out.push({ role: 'tool', tool_call_id: r.id, content: r.content + shotNote(r, live, vision) });
        const shots = vision ? m.results.filter(r => live.has(r.id)) : [];
        if (shots.length) out.push({ role: 'user', content: [{ type: 'text', text: 'Screenshot' + (shots.length > 1 ? 's' : '') + ' from view_design:' }, ...shots.map(r => ({ type: 'image_url', image_url: { url: `data:${r.image.mime};base64,${r.image.data}` } }))] });
      }
    }
    return out;
  }
  // a model that rejects image input is retried once without screenshots (and remembered for this session)
  async function callModel(model, system, hist, tools, signal, extra = {}) {
    const shots = hist.some(m => m.role === 'tool' && (m.results || []).some(r => r.image && r.image.data));
    try { return await callModelOnce(model, system, hist, tools, signal, extra, !noVision.has(model.id)); }
    catch (e) {
      if (!shots || noVision.has(model.id) || signal && signal.aborted || !/image|vision|multimodal|modalit|content.?part|content.?type|unsupported|invalid.*(content|message)/i.test(e.message)) throw e;
      noVision.add(model.id);
      return callModelOnce(model, system, hist, tools, signal, extra, false);
    }
  }
  async function callModelOnce(model, system, hist, tools, signal, extra = {}, vision = true) {
    if (model.provider === 'none') throw new Error('No AI model is connected yet. Click 🔑 Connect AI above the chat: a free Google Gemini or Ollama Cloud key takes about a minute.');
    if (model.provider === 'anthropic') {
      if (!settings.anthropicKey) throw new Error('No Anthropic API key — open ⚙ Settings to add one.');
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST', signal,
        headers: { 'content-type': 'application/json', 'x-api-key': settings.anthropicKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
        body: JSON.stringify(Object.assign({ model: model.id, max_tokens: extra.maxTokens || +settings.maxTokens || 8192, system, messages: toAnthropic(hist, vision) }, tools.length ? { tools: tools.map(t => ({ name: t.name, description: t.description, input_schema: t.input_schema })) } : {}))
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`Anthropic API ${res.status}: ${j.error?.message || res.statusText}`);
      return {
        text: j.content.filter(b => b.type === 'text').map(b => b.text).join('\n').trim(),
        toolCalls: j.content.filter(b => b.type === 'tool_use').map(b => ({ id: b.id, name: b.name, input: b.input })),
        usage: j.usage ? { in: j.usage.input_tokens, out: j.usage.output_tokens } : null
      };
    }
    const headers = { 'content-type': 'application/json' };
    if (model.key) headers.authorization = 'Bearer ' + model.key;
    // streaming (SSE) so the chat shows the answer, the reasoning and the tool calls while they are written;
    // not for the shared pool (its relay answers in one piece) — a server that refuses it gets a normal request
    const stream = !!extra.onDelta && !/\/pool\/v1\/?$/.test(String(model.base || ''));
    let requestTimings = stream && isLocal(model);
    // models on this PC / the local network: a cap on the answer length, so a model stuck repeating itself stops
    if (/^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|192\.168\.|10\.)/.test(String(model.base || '')) || /trycloudflare\.com/.test(String(model.base || '')))
      extra = Object.assign({}, extra, { body: Object.assign({ max_tokens: +settings.maxTokens || 4096 }, extra.body || {}) });
    const send = st => llmFetch(model.base, '/chat/completions', {
      method: 'POST', signal, headers,
      body: JSON.stringify(Object.assign({ model: model.model || model.id, messages: toOpenAI(hist, system, vision, model.base) }, extra.body || {}, tools.length ? { tools: tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } })) } : {}, st ? { stream: true, stream_options: { include_usage: true } } : {}, st && requestTimings ? { timings_per_token: true } : {}))
    });
    let res = await send(stream);
    if (requestTimings && !res.ok && res.status >= 400 && res.status < 500
        && /timings_per_token/i.test(await res.clone().text().catch(() => ''))) {
      requestTimings = false;
      res = await send(stream);
    }
    // a chat template that refuses this reasoning effort ("Supported types are xhigh, medium, and low"): use the closest
    // level it lists (high → xhigh), else only thinking on, without a level
    const kw = extra.body && extra.body.chat_template_kwargs;
    if (!res.ok && kw && kw.reasoning_effort) {
      const err = await res.clone().text().catch(() => '');
      if (/reasoning.?effort/i.test(err)) {
        const want = kw.reasoning_effort, ok = (/supported[^.]*?are ([^.]+)/i.exec(err) || [, ''])[1].toLowerCase().match(/[a-z]+/g) || [];
        const pick = ok.includes(want) ? null : ok.find(x => x === 'x' + want) || ok.find(x => x.endsWith(want)) || null;
        const b = Object.assign({}, extra.body, { chat_template_kwargs: Object.assign({}, kw) });
        if (pick) { b.chat_template_kwargs.reasoning_effort = pick; b.reasoning_effort = pick; } else { delete b.chat_template_kwargs.reasoning_effort; delete b.reasoning_effort; }
        extra = Object.assign({}, extra, { body: b });
        res = await send(stream);
        if (!res.ok && pick) { delete b.chat_template_kwargs.reasoning_effort; delete b.reasoning_effort; res = await send(stream); }
      }
    }
    if (stream && !res.ok && res.status >= 400 && res.status < 500 && res.status !== 401 && res.status !== 429) res = await send(false);
    if (res.ok && /text\/event-stream/i.test(res.headers.get('content-type') || '')) return readStream(res, extra.onDelta);
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(friendlyError(res.status, (Array.isArray(j) ? j[0] : j)?.error?.message || JSON.stringify(j).slice(0, 300) || res.statusText));
    const m = j.choices?.[0]?.message || {};
    const think = /<think>([\s\S]*?)(<\/think>|$)/.exec(m.content || '');
    return {
      text: (m.content || '').replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trim(),
      reasoning: ((m.reasoning_content || m.reasoning || '') + (think ? think[1] : '')).trim(),
      toolCalls: (m.tool_calls || []).map((t, i) => {
        let input = {}; try { input = JSON.parse(t.function.arguments || '{}'); } catch (e) { input = { __parse_error: t.function.arguments }; }
        return Object.assign({ id: t.id || 'call_' + Date.now() + '_' + i, name: t.function.name, input }, t.extra_content ? { extra: t.extra_content } : {});
      }),
      usage: j.usage ? { in: j.usage.prompt_tokens, out: j.usage.completion_tokens } : null
    };
  }

  // an OpenAI-style SSE stream → the same result as a normal answer; onDelta sees the text / reasoning / tool calls so far
  async function readStream(res, onDelta) {
    const reader = res.body.getReader(), dec = new TextDecoder();
    let buf = '', text = '', reasoning = '', usage = null, last = 0;
    let chars = 0, tokensPerSecond = 0, measured = false, lastOutput = 0;
    const samples = [];
    const calls = [];
    const split = () => {   // <think>…</think> inside the content (Qwen, DeepSeek on some servers) is reasoning
      const m = /^([\s\S]*?)<think>([\s\S]*?)(<\/think>|$)([\s\S]*)$/.exec(text);
      return m ? { text: (m[1] + m[4]).trim(), reasoning: (reasoning + m[2]).trim() } : { text: text.trim(), reasoning: reasoning.trim() };
    };
    const emit = force => {
      const now = Date.now();
      if (!force && now - last < 80) return;
      last = now;
      const s = split();
      try {
        onDelta({ text: s.text, reasoning: s.reasoning, tools: calls.filter(Boolean).map(c => ({ name: c.name, args: c.args })),
          tokensPerSecond, speedEstimated: !measured, lastOutput });
      } catch (e) { }
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let k;
      while ((k = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, k).trim(); buf = buf.slice(k + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        let j; try { j = JSON.parse(data); } catch (e) { continue; }
        if (j.error) throw new Error(friendlyError(j.error.code || 500, j.error.message || JSON.stringify(j.error).slice(0, 300)));
        if (j.usage) usage = j.usage;
        const rate = j.timings?.predicted_per_second;
        const hasRate = Number.isFinite(rate) && rate > 0;
        if (hasRate) { tokensPerSecond = rate; measured = true; lastOutput = Date.now(); }
        const d = j.choices && j.choices[0] && j.choices[0].delta;
        if (!d) { if (hasRate) emit(false); continue; }
        let count = 0;
        if (typeof d.content === 'string') { text += d.content; count += d.content.length; }
        const rc = d.reasoning_content || d.reasoning;
        if (typeof rc === 'string') { reasoning += rc; count += rc.length; }
        for (const t of d.tool_calls || []) {
          const i = t.index != null ? t.index : calls.length, c = calls[i] || (calls[i] = { id: '', name: '', args: '', extra: null });
          if (t.id) c.id = t.id;
          if (t.function && t.function.name && !c.name) { c.name = t.function.name; count += c.name.length; }
          if (t.function && t.function.arguments) { c.args += t.function.arguments; count += t.function.arguments.length; }
          if (t.extra_content) c.extra = t.extra_content;
        }
        if (count) {
          lastOutput = Date.now();
          chars += count;
          if (!measured) {
            samples.push([lastOutput, chars]);
            while (samples.length > 1 && lastOutput - samples[1][0] > 2000) samples.shift();
            const [time, earlierChars] = samples[0];
            if (lastOutput - time >= 350) tokensPerSecond = 250 * (chars - earlierChars) / (lastOutput - time);
          }
        }
        emit(false);
      }
    }
    emit(true);
    const s = split();
    return {
      text: s.text, reasoning: s.reasoning,
      toolCalls: calls.filter(c => c && c.name).map((c, i) => {
        let input = {}; try { input = JSON.parse(c.args || '{}'); } catch (e) { input = { __parse_error: c.args }; }
        return Object.assign({ id: c.id || 'call_' + Date.now() + '_' + i, name: c.name, input }, c.extra ? { extra: c.extra } : {});
      }),
      usage: usage ? { in: usage.prompt_tokens, out: usage.completion_tokens } : null
    };
  }

  // ---------- agent loop ----------
  let history = [], controller = null, live = null, queue = [];
  try { history = JSON.parse(localStorage.getItem('cp.chat') || '[]'); } catch (e) { }
  // Attachment bytes are big: browser storage keeps them for the latest messages only (the text is always kept).
  const persist = () => {
    const keep = history.slice(-200), withData = keep.map((m, i) => (m.files || []).some(f => f.data) || (m.results || []).some(r => r.image) ? i : -1).filter(i => i >= 0);
    const strip = n => keep.map((m, i) => withData.indexOf(i) >= 0 && withData.indexOf(i) < withData.length - n ? Object.assign({}, m,
      m.files ? { files: m.files.map(f => Object.assign({}, f, { data: undefined })) } : {},
      m.results ? { results: m.results.map(r => r.image ? Object.assign({}, r, { image: undefined }) : r) } : {}) : m);
    for (const n of [3, 1, 0]) { try { localStorage.setItem('cp.chat', JSON.stringify(strip(n))); return; } catch (e) { } }
    try { localStorage.setItem('cp.chat', JSON.stringify(strip(0).map(m => m.checkpoint ? Object.assign({}, m, { checkpoint: undefined }) : m))); } catch (e) { }
  };
  const NO_MODEL = { id: '', label: 'No model', provider: 'none' };
  // a model on this PC, the local network or the user's own tunnel (Colab): the 💭 Reasoning menu applies to it
  const isLocal = m => !!m && m.provider === 'openai' && m.pid !== 'shared' && (/^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(String(m.base || '')) || /trycloudflare\.com/.test(String(m.base || '')));
  // request fields for a reasoning effort: OpenAI style (llama.cpp, Ollama, LM Studio, vLLM) plus the chat-template
  // switches llama.cpp passes to the model (Qwen3 / DeepSeek: enable_thinking; gpt-oss: reasoning_effort low/medium/high)
  function reasoningBody(eff) {
    if (eff === 'off') return { reasoning_effort: 'none', chat_template_kwargs: { enable_thinking: false } };
    const cap = +settings.maxTokens || 8192;   // thinking needs room for the answer after it
    return { reasoning_effort: eff, chat_template_kwargs: { enable_thinking: true, reasoning_effort: eff }, max_tokens: Math.max(cap, { low: 8192, medium: 16384, high: 32768 }[eff] || cap) };
  }
  const currentModel = () => { const ms = allModels(); return ms.find(m => m.id === settings.model) || ms.find(m => m.model === settings.model) || NO_MODEL; };

  // ---------- context window, usage estimate, compression ----------
  // detected context sizes, remembered in this browser so each model is probed once
  const ctxCache = (() => { try { return JSON.parse(localStorage.getItem('cp.ctx') || '{}'); } catch (e) { return {}; } })();
  let localContext;
  function setLocalContext(alias, tokens) { localContext = +tokens > 0 ? { alias, tokens: +tokens } : null; }
  const actualLocalContext = model => managedLocal(model.pname) && localContext?.alias === model.model ? localContext.tokens : 0;
  function contextWindow(model = currentModel()) {
    if (actualLocalContext(model)) return actualLocalContext(model);
    if (+settings.contextWindow > 0) return +settings.contextWindow;
    if (ctxCache[model.id]) return ctxCache[model.id];
    const id = String(model.model || model.id).toLowerCase();
    if (model.provider === 'anthropic') return 200000;
    if (/gemini/.test(id)) return 1000000;
    if (/gpt-4\.1/.test(id)) return 1000000;
    if (/gpt-5/.test(id)) return 400000;
    if (/grok/.test(id)) return 256000;
    if (/gpt-4o|^o\d/.test(id)) return 128000;
    return 32768;
  }
  // Ask the server for its real context size (llama.cpp /props, LM Studio, OpenRouter-style model lists).
  async function probeContext(model = currentModel()) {
    if (model.provider === 'anthropic' || model.provider === 'none' || actualLocalContext(model) || ctxCache[model.id]) return contextWindow(model);
    const n = await probeContextRaw(model);
    if (ctxCache[model.id]) { try { localStorage.setItem('cp.ctx', JSON.stringify(ctxCache)); } catch (e) { } }
    return n;
  }
  async function probeContextRaw(model) {
    try {
      const base = await resolveBase(model.base), root = base.replace(/\/v1$/, '');
      const headers = Object.assign(model.key ? { authorization: 'Bearer ' + model.key } : {}, base.includes('/llm-proxy/') || base === websiteLocalBase ? { 'X-CircuitPilot-App': '1' } : {});
      const get = async u => { const r = await fetch(u, { headers, signal: AbortSignal.timeout(4000) }); return r.ok ? r.json() : null; };
      const props = await get(root + '/props').catch(() => null);
      const n = props && (props.default_generation_settings?.n_ctx || props.n_ctx);
      if (n > 0) return (ctxCache[model.id] = n);
      const list = await llmFetch(model.base, '/models', { headers, signal: AbortSignal.timeout(6000) }).then(r => r.ok ? r.json() : null).catch(() => null);
      const m = list && (list.data || list.models || []).find(x => (x.id || x.name) === (model.model || model.id));
      // vLLM / ExLlama / TabbyAPI report max_model_len or max_seq_len, LM Studio max_context_length, OpenRouter context_length
      const c = m && (m.max_model_len || m.max_seq_len || m.context_length || m.max_context_length || m.loaded_context_length || m.context_window || m.top_provider?.context_length || m.meta?.n_ctx || m.meta?.n_ctx_train);
      if (c > 0) return (ctxCache[model.id] = c);
      const tabby = await get(base + '/model').catch(() => null);   // TabbyAPI: the loaded model
      const ct = tabby && (tabby.parameters?.max_seq_len || tabby.max_seq_len);
      if (ct > 0) return (ctxCache[model.id] = ct);
      // Ollama (local or cloud): /api/show → num_ctx if the model sets it, else the model's context length
      const show = await fetch(root + '/api/show', { method: 'POST', headers: Object.assign({ 'content-type': 'application/json' }, headers), body: JSON.stringify({ model: model.model || model.id }), signal: AbortSignal.timeout(6000) }).then(r => r.ok ? r.json() : null).catch(() => null);
      if (show) {
        const num = /num_ctx\s+(\d+)/.exec(show.parameters || ''), key = Object.keys(show.model_info || {}).find(k => k.endsWith('.context_length'));
        const v = num ? +num[1] : key ? +show.model_info[key] : 0;
        if (v > 0) return (ctxCache[model.id] = v);
      }
      // Last resort: ask for an impossibly long answer. OpenAI-compatible servers (vLLM, NVIDIA NIM, OpenAI…) refuse it
      // before generating anything, and the refusal states the real limit ("maximum context length is 131072 tokens").
      if (model.key || !/^https:/.test(model.base)) {
        const r = await llmFetch(model.base, '/chat/completions', { method: 'POST', headers: Object.assign({ 'content-type': 'application/json' }, headers),
          body: JSON.stringify({ model: model.model || model.id, messages: [{ role: 'user', content: 'hi' }], max_tokens: 50000000 }), signal: AbortSignal.timeout(12000) }).catch(() => null);
        if (r && !r.ok) {
          const t = await r.text().catch(() => '');
          const mm = /(?:maximum context length|context length|context window|context size|max_model_len|max_seq_len|context_length)[^\d]{0,60}(\d{4,8})/i.exec(t);
          if (mm && +mm[1] >= 2048) return (ctxCache[model.id] = +mm[1]);
        }
      }
    } catch (e) { }
    return contextWindow(model);
  }
  let systemChars = 16000, lastIn = null; // lastIn = real prompt tokens reported by the provider for history[0..len)
  const toolChars = JSON.stringify(TOOLS).length;
  function estimateMsgs(msgs) {
    let chars = 0, extra = 0;
    for (const m of msgs) {
      chars += (m.text || '').length;
      for (const t of m.toolCalls || []) chars += t.name.length + JSON.stringify(t.input || {}).length + 20;
      for (const r of m.results || []) { chars += (r.content || '').length + 20; if (r.image && r.image.data) extra += 1600; }
      for (const f of m.files || []) { if (f.kind === 'image' && f.data) extra += 1600; else if (f.kind === 'pdf' && f.data) extra += (f.pages || 5) * 2000; else chars += (f.text || '').length + 60; }
    }
    return Math.round(chars / 3.5) + extra;
  }
  function contextInfo() {
    const win = contextWindow();
    let used;
    if (lastIn && lastIn.len <= history.length) used = lastIn.tokens + estimateMsgs(history.slice(lastIn.len));
    else used = Math.round((systemChars + toolChars) / 3.5) + estimateMsgs(history);
    return { used, window: win, pct: Math.min(100, Math.round(used / win * 100)), auto: settings.autoCompress !== false };
  }
  function transcriptOf(msgs) {
    const clip = (s, n) => (s = String(s || '')).length > n ? s.slice(0, n) + ' …' : s;
    return msgs.map(m => {
      if (m.role === 'user') return 'USER: ' + (m.text || '') + (m.files || []).map(f => `\n[attached ${f.name}]` + (f.text ? '\n' + clip(f.text, 3000) : '')).join('');
      if (m.role === 'assistant') return 'ASSISTANT: ' + (m.text || '') + (m.toolCalls || []).map(t => `\n→ ${t.name}(${clip(JSON.stringify(t.input || {}), 400)})`).join('');
      return (m.results || []).map(r => `RESULT ${r.name}${r.error ? ' (error)' : ''}: ${clip(r.content, 700)}`).join('\n');
    }).join('\n\n');
  }
  // Replace history[0..keepFrom) by a model-written summary. Returns true when something was compressed.
  async function compress(opt = {}) {
    const keepFrom = Math.min(opt.keepFrom ?? history.length, history.length);
    const old = history.slice(0, keepFrom);
    if (old.filter(m => m.role !== 'tool').length < 2) return false;
    const model = currentModel(), win = contextWindow(model);
    let t = transcriptOf(old); const cap = Math.max(20000, Math.floor(win * 0.5 * 3.5));
    if (t.length > cap) t = t.slice(0, 4000) + '\n\n[… middle of the conversation omitted …]\n\n' + t.slice(-(cap - 4000));
    const sys = 'You compress a conversation between a user and CircuitPilot (an AI electronics design copilot) so the work can continue with less context.';
    const ask = `Summarise the conversation below so it can replace it. Keep everything needed to continue: the user's goals and requirements; decisions and their reasons; exact values, part numbers (LCSC), refs, net names and calculations; what was changed in the design and the PCB; attached files (names and the key facts taken from them); web sources used; problems found and open tasks / next steps. Drop chit-chat and raw tool output. Use concise markdown bullets.\n\n<conversation>\n${t}\n</conversation>`;
    const own = !controller; if (own) controller = new AbortController();
    try {
      const r = await callModel(model, sys, [{ role: 'user', text: ask }], [], controller.signal);
      if (!r.text) throw new Error('the model returned an empty summary');
      const before = estimateMsgs(old);
      history = [{ role: 'user', text: r.text, summary: true, compressed: old.filter(m => m.role === 'user').length, saved: Math.max(0, before - estimateMsgs([{ text: r.text }])) },
        { role: 'assistant', text: 'Understood — continuing from this summary.', model: model.label, summaryAck: true }, ...history.slice(keepFrom)];
      lastIn = null; persist();
      return true;
    } finally { if (own) controller = null; }
  }
  // Last resort inside one long turn: shorten big tool results that the model has already seen.
  function trimToolResults(from) {
    for (let i = from; i < history.length - 1; i++) for (const r of history[i].results || []) if (r.content && r.content.length > 1500) r.content = r.content.slice(0, 1500) + ' …(trimmed to save context)';
    lastIn = null;
  }

  // compact mode: the core tools with short descriptions and a short prompt, for small local models (the fine-tuned
  // CircuitPilot 4B and other 2–8B models). On for models named circuitpilot-…, or with the Compact tools setting.
  const isLite = model => settings.compactTools === true || (settings.compactTools !== false && /circuitpilot-|pcbgo|cp-?\d+b/i.test(String((model && (model.model || model.id)) || '')));
  async function run(text, mode, hooks) {
    const model = currentModel(), lite = isLite(model);
    const enclosureSketch = hooks.files?.some(f=>f.sketchView === 'enc');
    const tools = (lite ? [...Engine.LITE.tools(), ...(enclosureSketch ? Engine.LITE.enclosureSketchTools() : [])] : TOOLS)
      .filter(t => (mode === 'agent' || t.ro) && (settings.webAccess || !t.web));
    history.push(Object.assign({ role: 'user', text, mode, checkpoint: hooks.checkpoint }, hooks.files && hooks.files.length ? { files: hooks.files } : {}));
    if (settings.includeContext) history[history.length - 1].ctx = designContext();   // the design as it is now, kept with this message (prompt cache, below)
    persist();
    controller = new AbortController();
    const repeats = new Map(); let stuck = null, failedComponentBatch = null, repeatedComponentBatch = false;
    await probeContext(model);
    // compact mode (small models): a part number in the request that is not in the design yet is looked up first, as a
    // normal search_parts call — the model then answers from the database instead of from memory
    if (lite) {
      const inDesign = new Set(); for (const c of Model.S.components) { inDesign.add(String(c.value || '').toUpperCase()); inDesign.add(String(c.ref || '').toUpperCase()); }
      const pkg = /^(SOT|SOD|SOIC|SOP|TSSOP|SSOP|MSOP|QFN|DFN|LQFP|TQFP|DIP|TO|SMA|SMB|SMC|SC|M|USB|JST|PH|XH|LED|ESP|R|C|L|D|Q|U|J)\d{1,3}$|^\d+(\.\d+)?[A-ZµΩ]{0,3}\d*$|^[0-9]+V[0-9]*$/i;
      const words = [...new Set((String(text).match(/[A-Za-z0-9][A-Za-z0-9.\-]{3,}/g) || []).map(w => w.replace(/[.\-]+$/, '')))]
        .filter(w => /[A-Za-z]{2}/.test(w) && /\d{2}/.test(w) && !pkg.test(w) && !inDesign.has(w.toUpperCase())).slice(0, 2);
      for (const w of words) {
        let content; try { const out = await execTool('search_parts', { query: w, limit: 3 }, mode); content = typeof out === 'string' ? out : JSON.stringify(out); } catch (e) { continue; }
        if (content.length > 1500) content = content.slice(0, 1500) + ' …(cut)';
        const tc = { id: 'look' + Date.now().toString(36) + w.length, name: 'search_parts', input: { query: w, limit: 3 } };
        const am = { role: 'assistant', text: '', toolCalls: [tc], model: model.label, mode };
        history.push(am); hooks.onAssistant(am, null);
        history.push({ role: 'tool', results: [{ id: tc.id, name: tc.name, content, error: false }] }); hooks.onTool(tc, content, false);
        persist();
      }
    }
    try {
      for (let step = 0; step < 40; step++) {
        // messages the user sent while the AI was working: into the conversation before its next step
        if (step > 0 && queue.length) {
          const um = { role: 'user', text: queue.join('\n\n'), mode, during: true };
          queue = [];
          history.push(um); persist(); hooks.onAssistant(um, null);
        }
        // auto-compress when the context is 80% full: summarise everything before this turn, then trim this turn's tool output
        if (settings.autoCompress !== false && contextInfo().pct >= 80) {
          const turn = history.map(m => m.role === 'user').lastIndexOf(true);
          hooks.onInfo && hooks.onInfo('Context 80% full — compressing the conversation…');
          let did = false;
          try { did = turn > 0 && await compress({ keepFrom: turn }); } catch (e) { if (e.name === 'AbortError') throw e; hooks.onInfo && hooks.onInfo('Auto-compress failed: ' + e.message); }
          if (contextInfo().pct >= 80) trimToolResults(did ? 2 : turn);
          hooks.onInfo && hooks.onInfo(null);
        }
        let know = '';
        try {
          const k = await Engine.knowledgeDigest();
          if (k) know = `\n\nPROJECT KNOWLEDGE FOLDER: ${k.folder} (${k.files} files)\nFiles:\n${k.index}\n` + (k.included ? `\nIncluded documents:\n${k.included}` : '') + '\n(Use knowledge_search / knowledge_read for anything not included.)';
        } catch (e) { know = '\n\nPROJECT KNOWLEDGE FOLDER: unavailable (' + e.message + ')'; }
        // prompt cache: the start of the prompt must stay the same for the whole chat, so llama.cpp / Ollama / cloud
        // providers re-read only what is new (not the tools and the whole conversation at every step / question).
        // The system prompt carries the design as it was at the chat's first message; every later question carries the
        // design as it was then (stored with that message, so it stays the same in later requests); the model sees
        // changes during a request in the tool results.
        const firstU = history.find(m => m.role === 'user');
        if (settings.includeContext && firstU && firstU.ctx == null) { firstU.ctx = designContext(); persist(); }
        const sysCtx = settings.includeContext && firstU && firstU.ctx ? '\n\n' + firstU.ctx : '';
        const system = lite ? Engine.LITE.system + '\n\n' + Engine.LITE.mode[mode] + sysCtx
          : BASE + '\n\n' + MODE[mode] + know + sysCtx;
        systemChars = system.length;
        const sentLen = history.length;
        // compact mode on a self-hosted server (Ollama / llama.cpp / LM Studio): thinking off, as pcbgo models are trained
        // the chat's 💭 Reasoning menu (models on this PC / network) overrides that: off, low, medium or high
        const eff = isLocal(model) ? settings.reasoning || 'auto' : 'auto';
        const ex = eff !== 'auto' ? { body: reasoningBody(eff) }
          : lite && model.provider === 'openai' && !/api\.openai\.com|googleapis|openrouter/.test(model.base || '') ? { body: { reasoning_effort: 'none' } } : {};
        // live view: what the model is doing now (reading the conversation, thinking, writing, calling a tool)
        live = { phase: 'model', since: Date.now(), model: model.label, tokens: contextInfo().used };
        hooks.onLive && hooks.onLive();
        ex.onDelta = d => { if (live && live.phase === 'model') Object.assign(live, d); hooks.onLive && hooks.onLive(); };
        let previousCtx = sysCtx && firstU.ctx;
        const promptHistory = history.map(m => {
          let text = m.text;
          if (m.role === 'user' && m.ctx && m !== firstU) {
            text = (text || '') + (m.ctx === previousCtx
              ? '\n\n[The design snapshot is identical to the previous snapshot.]'
              : '\n\n[The design now]\n' + m.ctx);
            previousCtx = m.ctx;
          }
          return { role: m.role, text, toolCalls: m.toolCalls, results: m.results, files: m.files };
        });
        const r = await callModel(model, system, promptHistory, tools, controller.signal, ex);
        if (r.usage && r.usage.in > 0) lastIn = { tokens: r.usage.in, len: sentLen };
        const msg = Object.assign({ role: 'assistant', text: r.text, toolCalls: r.toolCalls, model: model.label, mode }, r.reasoning ? { reasoning: r.reasoning } : {});
        history.push(msg); persist(); hooks.onAssistant(msg, r.usage);
        if (!r.toolCalls.length) break;
        const results = [];
        for (const tc of r.toolCalls) {
          let content, error = false, image = null;
          const batchKey = tc.name === 'add_components' ? JSON.stringify(tc.input || {}) : null;
          const sameBatch = batchKey !== null && failedComponentBatch?.key === batchKey;
          if (sameBatch) {
            content = failedComponentBatch.content + '\n\nThe same component list was sent again. This retry was skipped.';
            error = true;
            repeatedComponentBatch = true;
          } else try {
            if (tc.input && tc.input.__parse_error) throw new Error('Could not parse tool arguments as JSON');
            live = { phase: 'tool', since: Date.now(), name: tc.name, input: tc.input };
            hooks.onLive && hooks.onLive();
            const out = await execTool(tc.name, tc.input, mode);
            if (out && typeof out === 'object' && out.__image) { image = out.__image; const rest = Object.assign({}, out); delete rest.__image; content = JSON.stringify(rest); }
            else content = typeof out === 'string' ? out : JSON.stringify(out);
          } catch (e) { content = 'Error: ' + e.message; error = true; }
          if (!error) { failedComponentBatch = null; repeatedComponentBatch = false; }
          else if (batchKey !== null && !sameBatch) failedComponentBatch = { key: batchKey, content };
          if (lite && content.length > 3000) content = content.slice(0, 3000) + ' …(cut)';   // as in the fine-tune data
          // loop guard (small models can repeat a failing call many times): the same call or the same error again → say
          // so in the result; the 4th time the run stops and the user is told
          if (!sameBatch) {
            let a = ''; try { a = JSON.stringify(tc.input || {}); } catch (e2) { }
            const sig = error ? tc.name + '|E|' + (batchKey === null ? content.slice(0, 160) : content) : tc.name + '|' + a;
            const n = (repeats.get(sig) || 0) + 1;
            repeats.set(sig, n);
            if (n >= 2) content += error
              ? `\n\nThis same error happened ${n} times. Do NOT repeat the call: change the arguments as the error says, use another tool (search_parts, get_part, get_design), or tell the user what is missing.`
              : `\n\nYou already made this exact call ${n} times; the result does not change. Use the result above and continue with the next step.`;
            if (n >= 4) stuck = `${tc.name}${error ? ': ' + content.slice(7, 160).split('\n')[0] : ' with the same arguments'}`;
          }
          results.push(Object.assign({ id: tc.id, name: tc.name, content, error }, image ? { image } : {}));
          hooks.onTool(tc, content, error);
          if (controller.signal.aborted) break;
        }
        for (const tc of r.toolCalls) if (!results.find(x => x.id === tc.id)) results.push({ id: tc.id, name: tc.name, content: 'Cancelled by user', error: true });
        history.push({ role: 'tool', results }); persist();
        if (controller.signal.aborted) break;
        if (stuck || repeatedComponentBatch) {
          const text = repeatedComponentBatch
            ? '⚠ Stopped: the AI sent the same invalid component list again. Open the last add_components result to see what each part needs, then press **▶ Continue** to try again.'
            : `⚠ Stopped: the AI repeated the same tool call 4 times without progress (${stuck}). Press **▶ Continue** (or type "continue") to let it go on with another approach, say it differently, add that part yourself (Parts panel), or use a larger model for this step.`;
          const m = { role: 'assistant', text, toolCalls: [], model: 'CircuitPilot', mode, canContinue: 'stuck' };
          history.push(m); persist(); hooks.onAssistant(m, null);
          break;
        }
        if (step === 39) {
          const m = { role: 'assistant', text: '⏸ Paused after 40 steps. Press **▶ Continue** (or type "continue") to let the AI go on.', toolCalls: [], model: 'CircuitPilot', mode, canContinue: 'steps' };
          history.push(m); persist(); hooks.onAssistant(m, null);
        }
      }
    } catch (e) {
      if (e.name === 'AbortError') hooks.onError('Stopped.');
      else hooks.onError(e.message);
    } finally { controller = null; live = null; }
  }
  // one plain request (no tools, no chat history) — used for quick structured jobs like AI placement
  async function complete(system, text, opts = {}) {
    const own = new AbortController(), t = setTimeout(() => own.abort(), opts.timeoutMs || 240000);
    if (opts.signal) opts.signal.addEventListener('abort', () => own.abort());
    // JSON mode + a generous output limit (some servers stop at a small default); retried without JSON mode if refused
    const json = opts.json && currentModel().provider !== 'anthropic';
    try {
      try { const r = await callModel(currentModel(), system, [{ role: 'user', text, files: opts.files }], [], own.signal, { maxTokens: opts.maxTokens, body: Object.assign({ max_tokens: opts.maxTokens || 8192 }, json ? { response_format: { type: 'json_object' } } : {}) }); return r.text || ''; }
      catch (e) { if (!json || own.signal.aborted) throw e; const r = await callModel(currentModel(), system, [{ role: 'user', text, files: opts.files }], [], own.signal, { body: { max_tokens: opts.maxTokens || 8192 } }); return r.text || ''; }
    }
    finally { clearTimeout(t); }
  }
  const stop = () => controller && controller.abort();
  const busy = () => !!controller;
  const reset = () => { history = []; lastIn = null; persist(); };
  // a message from an app feature (e.g. AI place) shown in the chat
  const note = (text, model) => { history.push({ role: 'assistant', text, model: model || currentModel().label, mode: 'agent' }); persist(); };
  function recordSketchMove(text,files,checkpoint,{ref,x,y,side}) {
    history.push({role:'user',text,files,checkpoint,mode:'agent'});
    note(`Moved **${ref}** to (${x}, ${y}) mm on the ${side} side. Existing copper stayed in place. Run Route to reconnect any affected nets.`, 'CircuitPilot');
  }
  const modelReady = () => { const m = currentModel(); if (m.provider === 'none') return false; return m.provider === 'anthropic' ? !!settings.anthropicKey : !!m.base; };

  const partsApi = Engine.partsApi, loadPart = Engine.loadPart;
  return { routeOf, onWeb, MODELS, PRESETS, friendlyError, saveProvider, removeProvider, hostName, allModels, fetchModels, partsApi, loadPart, get settings() { return settings; }, saveSettings, run, complete, note, recordSketchMove, modelReady, currentModel, isLocal, stop, busy, reset, get history() { return history; }, get live() { return live; }, get queued() { return queue.slice(); }, queueMessage: t => { if (String(t || "").trim()) queue.push(String(t).trim()); }, takeQueue: () => { const q = queue; queue = []; return q; }, execTool, TOOLS, contextInfo, probeContext, compress, websiteLocalOrigin, websiteLocalBase, setLocalContext };
})();
