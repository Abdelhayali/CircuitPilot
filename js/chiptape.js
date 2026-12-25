'use strict';
// ChipPilot, from the finished layout to a tested chip:
//   bonding(cfg, o)       the wires between the bond pads and the package pins, with checks; bondSvg, bondCsv, bondSheet
//   tapeout(cfg, job, o)  is this chip ready for the foundry? one list of checks, and what only people can confirm
//   testPlan(cfg, o)      the measurements on the real chip, step by step, with the simulated value of each
//   vectors(waves, pin)   the testbench as a table of inputs and expected outputs, one line per clock
//   firmware(plan, o)     an Arduino sketch that clocks and checks the chip on its test board
const ChipTape = (() => {
  const CP = () => typeof ChipPilot !== 'undefined' ? ChipPilot : require('./chippilot.js');
  const CB = () => typeof ChipBoard !== 'undefined' ? ChipBoard : require('./chipboard.js');
  const AN = () => typeof ChipAnalog !== 'undefined' ? ChipAnalog : typeof require !== 'undefined' ? require('./chipanalog.js') : null;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const f = (v, d = 2) => +(+v).toFixed(d);
  // a mark of the Verilog a build or a simulation was made from
  const filesKey = files => { let h = 5381; for (const ch of JSON.stringify(files)) h = (h * 33 ^ ch.charCodeAt(0)) >>> 0; return h; };
  const today = o => (o && o.date) || new Date().toISOString().slice(0, 10);

  // ---------- bonding ----------
  const PITCH = 0.5, LEAD = 0.4;             // QFN: distance between the pins and length of a pin on the package, mm
  const PAD = 70;                            // the bond pad of the IHP pad ring, µm square
  // o: { pads: [{ inst, x, y }] centres in µm from the lower left corner of the die (from the finished build), die: [w, h] }
  function bonding(cfg, o = {}) {
    const pin = CB().pinout(cfg); if (pin.error) return { error: pin.error };
    const C = CP(), mod = C.modules(C.designOnly(cfg.files)).find(m => m.name === cfg.top);
    const ch = C.makeChip(mod, { pdk: cfg.pdk, clock: cfg.clock || '', drive: cfg.drive, minDie: C.blockDie(cfg.blocks) });
    const die = o.die || ch.die, W = die[0], H = die[1], k = pin.count / 4, body = pin.body, real = {}, at = {};
    for (const p of o.pads || []) real[p.inst] = p;
    const exact = !!(o.pads && o.pads.length);
    for (const side of ['south', 'east', 'north', 'west']) {        // without a build: spread evenly between the corners
      const l = ch.pads[side], E = ch.bondAt || 105, len = side === 'south' || side === 'north' ? W : H, C0 = 320, step = (len - 2 * C0) / l.length;
      l.forEach((inst, i) => {
        const q = C0 + step * (i + 0.5), g = side === 'south' ? { x: q, y: E } : side === 'north' ? { x: q, y: H - E } : side === 'west' ? { x: E, y: q } : { x: W - E, y: q };
        at[inst] = Object.assign({}, real[inst] || g, { side });
      });
    }
    const wires = [], missing = [];
    for (const p of pin.pins) {
      if (!p.inst) continue;
      const a = at[p.inst]; if (!a || (exact && !real[p.inst])) { missing.push(p.name); continue; }
      const i = +p.num - 1, s = Math.floor(i / k), j = i % k, q = ((k - 1) / 2 - j) * PITCH, r = body / 2 - LEAD + 0.1;         // the wire lands 0.1 mm inside the pin
      const to = s === 0 ? [-r, q] : s === 1 ? [-q, -r] : s === 2 ? [r, -q] : [q, r], from = [(a.x - W / 2) / 1000, (a.y - H / 2) / 1000];
      wires.push({ n: wires.length + 1, pad: p.inst.replace(/^pad_/, ''), inst: p.inst, side: a.side, pin: p.num, name: p.name, kind: p.kind, from, to, len: Math.hypot(to[0] - from[0], to[1] - from[1]), x: f(a.x - W / 2, 1), y: f(a.y - H / 2, 1) });
    }
    const ep = (k - 1) * PITCH - 0.4, problems = [], nums = l => l.map(w => w.n).join(', ');
    const turn = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    const cross = (a, b, c, d) => turn(a, b, c) * turn(a, b, d) < 0 && turn(c, d, a) * turn(c, d, b) < 0;
    const X = []; for (let i = 0; i < wires.length; i++) for (let j = i + 1; j < wires.length; j++) if (cross(wires[i].from, wires[i].to, wires[j].from, wires[j].to)) X.push([wires[i].n, wires[j].n]);
    if (X.length) problems.push(`Wires cross: ${X.slice(0, 6).map(x => x.join(' and ')).join(', ')}.`);
    if (missing.length) problems.push(`No bond pad was found for: ${missing.join(', ')}.`);
    const long = wires.filter(w => w.len > 4), short = wires.filter(w => w.len < 0.5);
    const steep = wires.filter(w => { const dx = Math.abs(w.to[0] - w.from[0]), dy = Math.abs(w.to[1] - w.from[1]); return w.side === 'west' || w.side === 'east' ? dy > dx : dx > dy; });
    if (long.length) problems.push(`Longer than 4 mm: wire ${nums(long)}. Ask the packaging company, or use a smaller package.`);
    if (short.length) problems.push(`Shorter than 0.5 mm: wire ${nums(short)}.`);
    if (steep.length) problems.push(`More than 45° from straight out of the die: wire ${nums(steep)}.`);
    let gap = Infinity;
    for (const s of ['south', 'east', 'north', 'west']) {
      const l = ch.pads[s].map(i => at[i]).map(a => s === 'south' || s === 'north' ? a.x : a.y).sort((a, b) => a - b);
      for (let i = 1; i < l.length; i++) gap = Math.min(gap, l[i] - l[i - 1]);
    }
    if (gap < 80) problems.push(`Bond pads are ${f(gap, 0)} µm apart, closer than 80 µm.`);
    if (Math.max(W, H) / 1000 > ep - 0.1) problems.push(`The die (${f(W / 1000)} × ${f(H / 1000)} mm) does not fit on the exposed pad (${f(ep)} mm).`);
    return { pin, wires, padSize: ch.padSize || PAD, die: [W, H], ep, body, k, exact, problems, pitch: isFinite(gap) ? f(gap, 1) : null, longest: Math.max(...wires.map(w => w.len)), shortest: Math.min(...wires.map(w => w.len)) };
  }
  const COL = { power: '#b91c1c', ground: '#374151', in: '#1d4ed8', out: '#047857', analog: '#b45309', nc: '#9ca3af' };
  function bondSvg(b) {
    const ink = '#1f2937', Z = 620 / b.body, M = 96, S = b.body * Z + 2 * M, X = x => f(M + (x + b.body / 2) * Z), Y = y => f(M + (b.body / 2 - y) * Z), out = [], k = b.k, half = b.body / 2;
    const rect = (x, y, w, h, fill, stroke, sw = 1) => out.push(`<rect x="${X(x)}" y="${Y(y)}" width="${f(w * Z)}" height="${f(h * Z)}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`);
    rect(-half, half, b.body, b.body, '#f8fafc', ink, 1.5); rect(-b.ep / 2, b.ep / 2, b.ep, b.ep, '#e5e7eb', '#9ca3af');
    out.push(`<text x="${X(-b.ep / 2) + 6}" y="${Y(-b.ep / 2) - 6}" font-size="11" fill="#6b7280">exposed pad (ground)</text>`);
    const w = b.die[0] / 1000, h = b.die[1] / 1000; rect(-w / 2, h / 2, w, h, '#dbeafe', '#1d4ed8', 1.2);
    b.pin.pins.slice(0, b.pin.count).forEach((p, i) => {
      const s = Math.floor(i / k), j = i % k, q = ((k - 1) / 2 - j) * PITCH, hw = 0.125, t = esc(`${p.num} ${p.name}`), c = COL[p.kind], fill = p.kind === 'nc' ? '#e5e7eb' : '#fcd34d';
      if (s === 0) rect(-half, q + hw, LEAD, 0.25, fill, '#92400e', 0.7); else if (s === 1) rect(-q - hw, -half + LEAD, 0.25, LEAD, fill, '#92400e', 0.7); else if (s === 2) rect(half - LEAD, -q + hw, LEAD, 0.25, fill, '#92400e', 0.7); else rect(q - hw, half, 0.25, LEAD, fill, '#92400e', 0.7);
      if (s === 0 || s === 2) out.push(`<text x="${s ? X(half) + 6 : X(-half) - 6}" y="${Y(s ? -q : q) + 4}" text-anchor="${s ? 'start' : 'end'}" font-size="12" fill="${c}">${t}</text>`);
      else out.push(`<text transform="translate(${X(s === 1 ? -q : q) + 4},${s === 1 ? Y(-half) + 6 : Y(half) - 6}) rotate(-90)" text-anchor="${s === 1 ? 'end' : 'start'}" font-size="12" fill="${c}">${t}</text>`);
    });
    const pz = Math.max(4, (b.padSize || PAD) / 1000 * Z);
    for (const q of b.wires) out.push(`<rect x="${f(X(q.from[0]) - pz / 2)}" y="${f(Y(q.from[1]) - pz / 2)}" width="${f(pz)}" height="${f(pz)}" fill="#fff" stroke="${COL[q.kind]}"/>`,
      `<path d="M${X(q.from[0])} ${Y(q.from[1])}L${X(q.to[0])} ${Y(q.to[1])}" stroke="${COL[q.kind]}" stroke-width="1.6" fill="none"><title>wire ${q.n}: ${esc(q.pad)} to pin ${q.pin}, ${f(q.len)} mm</title></path>`);
    out.push(`<circle cx="${X(-half) + 14}" cy="${Y(half) + 14}" r="5" fill="${ink}"/>`, `<text x="${X(0)}" y="${Y(0) - 2}" text-anchor="middle" font-size="15" font-weight="600" fill="#1e3a8a">${esc(b.pin.name)}</text>`, `<text x="${X(0)}" y="${Y(0) + 14}" text-anchor="middle" font-size="11" fill="#1e3a8a">${f(w, 3)} × ${f(h, 3)} mm</text>`);
    const by = S - 14; out.push(`<path d="M${M} ${by}h${f(Z)}M${M} ${by - 4}v8M${f(M + Z)} ${by - 4}v8" stroke="${ink}" fill="none"/><text x="${f(M + Z + 8)}" y="${by + 4}" font-size="11" fill="${ink}">1 mm</text>`);
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${f(S)} ${f(S)}" width="${f(S)}" style="max-width:100%;height:auto" font-family="system-ui,Segoe UI,sans-serif">${out.join('')}</svg>`;
  }
  const bondCsv = b => 'wire,bond pad,pad x um (from die centre),pad y um (from die centre),package pin,pin name,length mm\n' + b.wires.map(w => [w.n, w.pad, w.x, w.y, w.pin, w.name, f(w.len, 3)].join(',')).join('\n') + '\n';
  const PAGE = '@page{size:A4;margin:14mm}*{box-sizing:border-box}body{font:13px/1.5 "Segoe UI",system-ui,sans-serif;color:#1f2937;background:#fff;max-width:860px;margin:0 auto;padding:24px}h1{font-size:24px;margin:0 0 2px}h2{font-size:16px;margin:22px 0 8px;color:#1d4ed8;break-after:avoid}table{border-collapse:collapse;width:100%;font-size:12px}th{text-align:left;background:#eef2ff}th,td{border:1px solid #d1d5db;padding:4px 7px;vertical-align:top}tr{break-inside:avoid}.muted{color:#6b7280}figure{margin:12px 0;text-align:center;break-inside:avoid}.note{background:#fffbeb;border:1px solid #fde68a;border-radius:6px;padding:8px 10px;margin:10px 0}.bad{background:#fef2f2;border-color:#fecaca}.print{position:fixed;right:18px;top:14px;font:13px system-ui;padding:7px 14px;border:0;border-radius:6px;background:#1d4ed8;color:#fff;cursor:pointer}@media print{.print{display:none}body{padding:0;max-width:none}}';
  const page = (title, sub, body) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)}</title><style>${PAGE}</style></head><body><button class="print" onclick="print()">Print or save as PDF</button><h1>${esc(title)}</h1><div class="muted">${sub}</div>${body}</body></html>`;
  function bondSheet(b, o = {}) {
    const t = (a, c) => `<tr><td style="width:34%">${a}</td><td>${c}</td></tr>`, nc = b.pin.pins.filter(p => p.kind === 'nc').map(p => p.num).join(', ');
    return page(`${b.pin.name}: bonding diagram`, `${esc(b.pin.package)} · ${esc(today(o))} · seen from above, pin 1 at the top left`, `
<div class="note">${b.exact ? 'The pad positions come from the finished layout.' : 'The chip has not been built yet: the pad positions are an estimate. Build the chip and make this page again before sending it.'} The package drawing is a generic ${esc(b.pin.package)}. Have the packaging company check it against its own lead frame and bonding rules.</div>
${b.problems.map(p => `<div class="note bad">${esc(p)}</div>`).join('')}
<figure>${bondSvg(b)}</figure>
<h2>Instructions</h2><table>${t('Package', `${esc(b.pin.package)}, ${b.body} × ${b.body} mm, 0.5 mm pitch, exposed pad about ${f(b.ep)} × ${f(b.ep)} mm`)}${t('Die', `${f(b.die[0] / 1000, 3)} × ${f(b.die[1] / 1000, 3)} mm, face up, centred on the exposed pad`)}${t('Die attach', 'Conductive: the back of the die and the exposed pad are ground')}${t('Bond pads', `${PAD} × ${PAD} µm${b.pitch ? `, closest distance ${b.pitch} µm centre to centre` : ''}`)}${t('Wires', `${b.wires.length} wires, ${f(b.shortest)} to ${f(b.longest)} mm (seen from above). Material and diameter: as the packaging company advises for this pad size`)}${t('Pins without a wire', esc(nc || 'none'))}</table>
<h2>Wires</h2><table><tr><th>Wire</th><th>Bond pad</th><th>X µm</th><th>Y µm</th><th>Package pin</th><th>Name</th><th>Length mm</th></tr>${b.wires.map(w => `<tr><td>${w.n}</td><td>${esc(w.pad)}</td><td>${w.x}</td><td>${w.y}</td><td>${w.pin}</td><td>${esc(w.name)}</td><td>${f(w.len)}</td></tr>`).join('')}</table><p class="muted">X and Y are the centre of the bond pad, measured from the centre of the die.</p>`);
  }

  // ---------- tape-out ----------
  const HUMAN = [['foundry', 'The foundry\'s own checks ran on this GDS', 'The open rule decks are not the foundry\'s final sign-off.'], ['slot', 'Shuttle date, die size and price are agreed with the foundry', 'Shuttles have fixed or minimum die sizes.'],
    ['package', 'The packaging company accepts the bonding diagram', ''], ['review', 'A second person reviewed the schematic, the pins and the supply', 'Pin order, supply names and reset are the usual expensive mistakes.'], ['rights', 'The licences of all blocks and the export rules are clear', '']];
  // o: { same: the build was made from the files that are open, sim: the testbench passed, blocks: finished analog blocks, pads, die, analog }
  // -> { ready, bad, open, items: [{ group, what, state: ok | bad | open, text, key }] }
  function tapeout(cfg, job, o = {}) {
    const C = CP(), items = [], add = (group, what, state, text = '', key) => items.push({ group, what, state, text, key });
    const done = !!job && job.state !== 'running' && (job.files || []).includes('gds') && !job.to, s = done ? C.summary(job.metrics, job) : {}, steps = ((job && job.steps) || []).join(' ');
    add('Design', 'Full chip with pads, bond pads and seal ring', cfg.kind === 'chip' ? 'ok' : 'bad', cfg.kind === 'chip' ? '' : 'Set Build to "Full chip" first.');
    add('Design', 'The testbench passes', o.sim ? 'ok' : 'bad', o.sim ? '' : 'Run the simulation with the files as they are now.');
    const cd = cfg.cdc && cfg.cdc.key === filesKey(cfg.files) ? cfg.cdc : null;
    add('Design', 'Signals between clocks pass a synchronizer', cd ? cd.problems ? 'bad' : 'ok' : 'open', cd ? cd.problems ? `${cd.problems} crossing${cd.problems > 1 ? 's are' : ' is'} not safe. Press Check the clocks.` : cd.clocks > 1 ? `${cd.clocks} clocks, ${cd.safe} safe crossing${cd.safe === 1 ? '' : 's'}${cd.warnings ? ', ' + cd.warnings + ' to look at' : ''}` : 'One clock' : 'Press Check the clocks (under the clock settings).');
    add('Design', 'The chip is built', done ? 'ok' : 'bad', done ? `Build ${job.id || ''}` : job && job.to ? 'Only a check ran. Press Build.' : 'Build the chip.');
    if (done) {
      add('Design', 'The build is made from the files that are open now', o.same === false ? 'bad' : o.same ? 'ok' : 'open', o.same === false ? 'The Verilog has changed since the build. Build again.' : '');
      const chk = (what, v) => add('Layout checks', what, v == null ? 'open' : v ? 'bad' : 'ok', v == null ? 'This check did not run in the build.' : v ? `${v} errors` : '');
      if (s.foundryDrc) add('Layout checks', 'Layout rules (DRC)', 'open', `${s.kdrc} flags, all inside the foundry's own pad cell (${s.foundryDrc.join(', ')}). Ask the foundry for a waiver.`); else chk('Layout rules (DRC)', s.kdrc != null ? s.kdrc : s.drc);
      chk('The layout matches the netlist (LVS)', s.lvs); chk('Antenna rules', s.antenna != null || s.kantenna != null ? (s.antenna || 0) + (s.kantenna || 0) : null); chk('Metal density', s.density); chk('Unconnected pins', s.disconnected);
      if (s.xor != null) chk('Two layout writers give the same chip (XOR)', s.xor);
      if (s.clocked) { chk('Setup timing, all corners', s.setupViol); chk('Hold timing, all corners', s.holdViol); }
      if (s.slew != null) add('Layout checks', 'Slow edges (slew limit)', s.slew ? 'open' : 'ok', s.slew ? `${s.slew} pins are over the limit.` : '');
      const eq = cfg.equiv && cfg.equiv.id === job.id ? cfg.equiv : null, pw = cfg.power && cfg.power.id === job.id ? cfg.power : null;
      add('Layout checks', 'The gates do the same as the Verilog (proof)', eq ? eq.proven ? 'ok' : 'bad' : 'open', eq ? eq.proven ? '' : 'Not proven. Look at the signals it names.' : 'Press Prove gates = Verilog.');
      add('Layout checks', 'Power measured with the testbench', pw ? 'ok' : 'open', pw ? `${pw.total >= 1e-3 ? (pw.total * 1e3).toPrecision(3) + ' mW' : (pw.total * 1e6).toPrecision(3) + ' µW'}${pw.blocks && pw.blocks[0] ? ', most in ' + pw.blocks[0].name : ''}. Check that the supply pads and the package can carry it.` : 'Press Power by block.');
      if (s.irdrop != null) add('Layout checks', 'Voltage drop in the supply grid', s.irdrop > 0.05 * (s.vdd || 1.2) ? 'bad' : 'ok', `worst ${(s.irdrop * 1000).toPrecision(3)} mV`);
      const ring = /seal-?ring/i.test(steps), fill = /klayout-filler/i.test(steps) && !((job && job.skipped) || []).includes('Filler');
      add('Layout checks', 'Seal ring', ring ? 'ok' : 'bad', ring ? '' : 'The build has no seal ring step.'); add('Layout checks', 'Metal fill', fill ? 'ok' : 'open', fill ? '' : 'The build has no fill step.');
    }
    const names = CB().analogParts(cfg, {}).map(x => x.name), have = Object.fromEntries((o.blocks || []).map(b => [b.name, b])), a = o.analog || cfg.analog || {}, open = AN() ? (AN().check(a.netlist || '', true) || {}).top : '', G = 'Analog blocks';
    for (const n of names) {
      const b = have[n]; add(G, `${n}: layout clean (DRC and LVS)`, b ? b.clean ? 'ok' : 'bad' : 'open', b ? b.clean ? `${b.width} × ${b.height} µm` : 'Make its layout again in Analog.' : 'Its layout is not on this PC.');
      // the checks of a block are kept with its layout, so every block of the chip counts, not only the open one
      const w = n === open ? { wired: a.wired, spread: a.spread } : (b && b.checks) || {}, q = w.spread || {};
      if (n !== open && !w.wired && !q.corners && !q.mc) { add(G, `${n}: wiring, corners and yield`, 'open', 'Open this block in Analog and run them.'); continue; }
      add(G, `${n}: works with the wiring of its layout`, w.wired ? w.wired.all_pass ? 'ok' : 'bad' : 'open', w.wired ? '' : 'Press Simulate with the wiring.');
      add(G, `${n}: works at every corner`, q.corners ? q.corners.all_pass ? 'ok' : 'bad' : 'open', q.corners ? `${q.corners.good} of ${q.corners.runs} runs pass` : 'Press Corners.');
      add(G, `${n}: yield`, q.mc ? q.mc.yield.low >= 80 ? 'ok' : 'bad' : 'open', q.mc ? `${q.mc.yield.pct} % of ${q.mc.runs} chips (between ${q.mc.yield.low} and ${q.mc.yield.high} %)` : 'Press Monte Carlo.');
    }
    if (cfg.kind === 'chip') {
      const b = bonding(cfg, o);
      if (b.error) add('Package', 'Package and bonding', 'bad', b.error);
      else add('Package', `Bonding in ${b.pin.package}`, b.problems.length ? 'bad' : b.exact ? 'ok' : 'open', b.problems.join(' ') || (b.exact ? `${b.wires.length} wires, longest ${f(b.longest)} mm, no crossings` : 'Checked with estimated pad positions. Build the chip first.'));
    }
    const hand = cfg.tapeConfirmed || {}, stamp = done ? job.id : '';
    for (const [key, what, text] of HUMAN) add('Only people can confirm', what, hand[key] && hand[key] === stamp ? 'ok' : 'open', text, key);      // a new build has to be confirmed again
    const bad = items.filter(x => x.state === 'bad').length, left = items.filter(x => x.state === 'open').length;
    return { ready: !bad && !left, bad, open: left, items };
  }
  const MARK = { ok: ['✓', '#047857'], bad: ['✗', '#b91c1c'], open: ['○', '#b45309'] };
  function tapeSheet(cfg, r, o = {}) {
    const groups = [...new Set(r.items.map(x => x.group))];
    return page(`${cfg.top}: tape-out check`, esc(today(o)), `<div class="note">${r.ready ? 'Ready for tape-out.' : `Not ready: ${r.bad} failed, ${r.open} open.`} This list covers what the tools can see. The foundry decides.</div>${groups.map(g => `<h2>${esc(g)}</h2><table>${r.items.filter(x => x.group === g).map(x => `<tr><td style="width:26px;color:${MARK[x.state][1]};font-weight:700;text-align:center">${MARK[x.state][0]}</td><td style="width:46%">${esc(x.what)}</td><td class="muted">${esc(x.text)}</td></tr>`).join('')}</table>`).join('')}`);
  }

  // ---------- the test of the real chip ----------
  const isReset = n => /^(n?rst|n?reset|rst_?n|reset_?n|resetn|por_n)$/i.test(n);
  // the testbench as a table: the inputs before every rising clock edge and the outputs just before the next one
  function vectors(waves, pin, max = 600) {
    if (!waves || !pin || pin.error || !pin.clock) return null;
    const sigs = {}; for (const s of waves.signals || []) { const p = s.name.split('.'), n = p[p.length - 1]; if (!sigs[n] || p.length > sigs[n].depth) sigs[n] = Object.assign({ depth: p.length }, s); }
    const clk = sigs[pin.clock]; if (!clk) return null;
    const ins = [], outs = [];
    for (const p of pin.pins) {
      if (!p.port || (p.kind !== 'in' && p.kind !== 'out') || p.port === pin.clock) continue;
      if (!sigs[p.port]) return null;
      const m = /^_(\d+)$/.exec(p.inst.slice(4 + p.port.length)); (p.kind === 'in' ? ins : outs).push({ pin: p, sig: sigs[p.port], bit: m ? +m[1] : 0 });
    }
    const at = (s, t) => { let v = 'x'; for (const [u, x] of s.changes) { if (u > t) break; v = x; } return v; };
    const bit = (q, t) => { const v = at(q.sig, t), w = q.sig.width || 1, full = v.length < w ? (/[xz]/.test(v[0]) ? v[0] : '0').repeat(w - v.length) + v : v; return full[full.length - 1 - q.bit] || 'x'; };
    const edges = []; let was = 'x'; for (const [t, v] of clk.changes) { if (v === '1' && was === '0') edges.push(t); was = v; }
    const cut = Math.min(Infinity, ...(waves.signals || []).filter(s => s.changes.length >= 4000).map(s => s.changes[s.changes.length - 1][0])), rows = [];     // a signal with very many changes is recorded only up to a point
    for (let i = 0; i < edges.length && rows.length < max; i++) { const t = edges[i], next = i + 1 < edges.length ? edges[i + 1] : waves.end; if (next > cut) break; rows.push({ i: ins.map(q => bit(q, t - 1)).join(''), o: outs.map(q => bit(q, next - 1)).join('') }); }
    return rows.length && outs.length ? { inputs: ins.map(q => q.pin.name), outputs: outs.map(q => q.pin.name), rows, total: edges.length } : null;
  }
  const HOW = { idd_ua: 'Microammeter in the analog supply', power_uw: 'Supply current times supply voltage', gain_db: 'A 1 mV sine at the inputs in the middle of the band; divide the output by it', f_hp: 'Lower the frequency until the output is 3 dB down', f_lp: 'Raise the frequency until the output is 3 dB down',
    noise_uv: 'Both inputs to the reference. Output noise in the band, divided by the gain', cmrr_db: 'The same sine on both inputs at the mains frequency, compared with the gain', psrr_db: 'A small sine on the supply, compared with the gain', nef: 'Worked out from noise, current and bandwidth', ecg_gain_db: 'ECG simulator at the inputs', ecg_out_mvpp: 'ECG simulator at the inputs' };
  // o: { job, analog, vectors } -> { pin, steps: [{ key, group, what, how, sim, min, max, unit }], vectors }
  function testPlan(cfg, o = {}) {
    const pin = CB().pinout(cfg); if (pin.error) return { error: pin.error };
    const steps = [], add = (key, group, what, how, sim, min, max, unit) => steps.push({ key, group, what, how, sim: sim ?? null, min: min ?? null, max: max ?? null, unit: unit || '' });
    const s = o.job && o.job.metrics ? CP().summary(o.job.metrics, o.job) : {}, A = AN(), a = o.analog || cfg.analog || {}, v = o.vectors, p = s.power != null ? s.power * 1e3 : null;
    add('short_core', 'Before power', 'Resistance VDD to GND', 'Multimeter, board without supply. A few ohms means a short: stop.', null, 100, null, 'Ω');
    const V = pin.vcore || 1.2, two = V !== 3.3;
    if (two) add('short_io', 'Before power', 'Resistance IOVDD to GND', 'Multimeter, board without supply', null, 100, null, 'Ω');
    add('v_core', 'First power', 'Core supply VDD', 'Bench supply at 3.3 V with a limit of 20 mA. Measure at the capacitor of the VDD pin.', V, f(V * 0.9, 2), f(V * 1.1, 2), 'V');
    if (two) add('v_io', 'First power', 'Supply of the pins IOVDD', 'Measure at the capacitor of the IOVDD pin', 3.3, 3.0, 3.6, 'V');
    add('i_reset', 'First power', 'Current without a clock', 'In the supply line, the chip held in reset', null, null, p != null ? f(Math.max(2, p * 3), 1) : 5, 'mA');
    if (v) add('logic', 'Logic', `The testbench on the real chip, ${v.rows.length} clocks`, 'Load the sketch and send t. It plays the inputs of the testbench, compares every output and prints the number of differences.', 0, null, 0, 'errors');
    else if (pin.pins.some(q => q.kind === 'out')) add('logic', 'Logic', 'Outputs after reset', 'Load the sketch and compare the outputs with the simulation', null, null, null, '');
    if (cfg.clock) add('fmax', 'Logic', 'Fastest clock that still works', 'Signal generator at the clock pin. Raise it until an output goes wrong.', s.fmax ? f(s.fmax, 1) : null, +cfg.period > 0 ? f(1000 / cfg.period, 3) : null, null, 'MHz');
    if (p != null) add('p_run', 'Logic', 'Power of the logic at the design clock', `Current of the core supply times ${V} V`, f(p, 3), null, f(p * 2, 3), 'mW');
    const names = CB().analogParts(cfg, {}).map(x => x.name), top = A ? (A.check(a.netlist || '', true) || {}).top : '';
    for (const n of names) {
      if (n === top && a.last) for (const r of a.last.rows || []) { if (r.pass != null) add('a_' + r.key, 'Analog: ' + top, r.label, HOW[r.key] || 'As in the test of the same name in ChipPilot', r.value, r.min, r.max, r.unit); }
      else add('b_' + n, 'Analog: ' + n, 'Works as intended', 'Open this block in Analog and run its tests: then its measures are listed here.', null, null, null, '');
    }
    return { pin, steps, vectors: v || null };
  }
  // the measured values of one step, one per chip -> { n, mean, min, max, ok, pass }
  function measured(step, list) {
    const v = (list || []).map(x => x === '' || x == null ? NaN : +x).filter(isFinite); if (!v.length) return null;
    const ok = v.filter(x => (step.min == null || x >= step.min) && (step.max == null || x <= step.max)).length;
    return { n: v.length, mean: v.reduce((a, b) => a + b, 0) / v.length, min: Math.min(...v), max: Math.max(...v), ok, pass: step.min == null && step.max == null ? null : ok === v.length };
  }
  // the pins of common boards a sketch may use, in the order they are handed out (boards with 3.3 V logic only)
  const BOARDS = {
    pico: { name: 'Raspberry Pi Pico', pins: Array.from({ length: 23 }, (_, i) => i).concat([26, 27, 28]) },
    esp32: { name: 'ESP32 DevKit', pins: [4, 13, 14, 16, 17, 18, 19, 21, 22, 23, 25, 26, 27, 32, 33, 34, 35], inOnly: [34, 35] },
    xiao: { name: 'Seeed XIAO (3.3 V types)', pins: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10] } };
  function firmware(plan, o = {}) {
    if (plan.error) return { error: plan.error };
    const B = BOARDS[o.board] || BOARDS.pico, dig = plan.pin.pins.filter(p => (p.kind === 'in' || p.kind === 'out') && p.port), free = B.pins.slice(), map = {}, only = new Set(B.inOnly || []);
    if (!dig.length) return { error: 'This chip has no digital pins to test.' };
    for (const p of dig.filter(p => p.kind === 'in')) { const i = free.findIndex(x => !only.has(x)); if (i < 0) break; map[p.name] = free.splice(i, 1)[0]; }     // an input of the chip needs a pin that can drive
    for (const p of dig.filter(p => p.kind === 'out')) { if (!free.length) break; map[p.name] = free.pop(); }
    const left = dig.filter(p => !(p.name in map)).map(p => p.name); if (left.length) return { error: `${B.name} has too few pins for this chip (${dig.length} digital pins). Missing: ${left.slice(0, 8).join(', ')}.` };
    const clk = plan.pin.clock, rst = dig.find(p => p.kind === 'in' && isReset(p.name)), low = rst && /n$|^n/i.test(rst.name), v = plan.vectors, id = n => 'P_' + n.replace(/\W/g, '_').toUpperCase();
    const ins = v ? v.inputs : dig.filter(p => p.kind === 'in' && p.name !== clk).map(p => p.name), outs = v ? v.outputs : dig.filter(p => p.kind === 'out').map(p => p.name), list = (l, g) => l.map(g).join(', ');
    const L = [`// Test of the chip "${plan.pin.name}" on its board, made by ChipPilot. Board: ${B.name}. Its pins must be 3.3 V, never 5 V.`,
      '// Wire every pin below to the pin of the same name on the header of the chip\'s board, and GND to GND.',
      `// Serial Monitor at 115200 baud. Send ${v ? 't = play the testbench, ' : ''}r = reset, c = one clock, s = show the outputs.`, '',
      ...dig.map(p => `const int ${id(p.name)} = ${map[p.name]};   // ${p.kind === 'in' ? 'to' : 'from'} the chip${p.note ? ': ' + String(p.note).replace(/\s+/g, ' ').replace(/\\/g, '/').slice(0, 60) : ''}`), '',
      `const int N_IN = ${ins.length}, N_OUT = ${outs.length};`, `const int IN_PINS[] = { ${list(ins, id) || '-1'} };`, `const int OUT_PINS[] = { ${list(outs, id) || '-1'} };`, `const char *OUT_NAMES[] = { ${list(outs, n => `"${n}"`) || '""'} };`,
      `const int HALF_US = ${Math.max(5, Math.round(+o.halfUs || 50))};   // half a clock period, microseconds`];
    if (v) L.push('', '// The testbench, one line per clock: the inputs before the rising edge, the outputs before the next one (x = not checked).', 'const char *const VEC[][2] = {', v.rows.map(r => `  {"${r.i}", "${r.o.replace(/z/g, 'x')}"}`).join(',\n'), '};', `const int N_VEC = ${v.rows.length};`);
    L.push('', 'void clockOnce() {', ...(clk ? [`  digitalWrite(${id(clk)}, HIGH); delayMicroseconds(HALF_US);`, `  digitalWrite(${id(clk)}, LOW); delayMicroseconds(HALF_US);`] : ['  delayMicroseconds(2 * HALF_US);   // this chip has no clock']), '}',
      'void resetChip() {', ...(rst ? [`  digitalWrite(${id(rst.name)}, ${low ? 'LOW' : 'HIGH'});`, '  for (int i = 0; i < 4; i++) clockOnce();', `  digitalWrite(${id(rst.name)}, ${low ? 'HIGH' : 'LOW'});`] : ['  // this chip has no reset pin']), '}',
      'void showOutputs() {', '  for (int i = 0; i < N_OUT; i++) { Serial.print(OUT_NAMES[i]); Serial.print(\'=\'); Serial.print(digitalRead(OUT_PINS[i])); Serial.print(\' \'); }', '  Serial.println();', '}');
    if (v) L.push('void playTestbench() {', '  long wrong = 0;', '  for (int n = 0; n < N_VEC; n++) {', '    for (int i = 0; i < N_IN; i++) digitalWrite(IN_PINS[i], VEC[n][0][i] == \'1\' ? HIGH : LOW);', '    delayMicroseconds(HALF_US);', '    clockOnce();',
      '    for (int i = 0; i < N_OUT; i++) {', '      char want = VEC[n][1][i];', '      if (want == \'x\') continue;', '      int got = digitalRead(OUT_PINS[i]);', '      if (got != want - \'0\' && ++wrong <= 10) {',
      '        Serial.print("clock "); Serial.print(n); Serial.print(": "); Serial.print(OUT_NAMES[i]);', '        Serial.print(" is "); Serial.print(got); Serial.print(", expected "); Serial.println(want);', '      }', '    }', '  }', '  Serial.print("logic,"); Serial.print(wrong); Serial.println(wrong ? ",FAIL" : ",PASS");', '}');
    L.push('void setup() {', '  Serial.begin(115200);', '  for (int i = 0; i < N_OUT; i++) pinMode(OUT_PINS[i], INPUT);', '  for (int i = 0; i < N_IN; i++) { pinMode(IN_PINS[i], OUTPUT); digitalWrite(IN_PINS[i], LOW); }',
      ...(clk ? [`  pinMode(${id(clk)}, OUTPUT); digitalWrite(${id(clk)}, LOW);`] : []), '  delay(1500);', `  Serial.println("Test of ${plan.pin.name}: ${v ? 't = testbench, ' : ''}r = reset, c = clock, s = outputs");`, '  resetChip();', '  showOutputs();', '}',
      'void loop() {', '  if (!Serial.available()) return;', '  char c = Serial.read();', '  if (c == \'r\') { resetChip(); showOutputs(); }', '  if (c == \'c\') { clockOnce(); showOutputs(); }', '  if (c == \'s\') showOutputs();', ...(v ? ['  if (c == \'t\') playTestbench();'] : []), '}', '');
    return { name: plan.pin.name + '_test.ino', text: L.join('\n'), map, board: B.name };
  }
  function planSheet(cfg, plan, o = {}) {
    const data = cfg.measured || {}, n = Math.max(3, ...Object.values(data).map(l => (l || []).length)), groups = [...new Set(plan.steps.map(s => s.group))], num = x => x == null ? '' : f(x, 4), cols = Array.from({ length: n }, (_, i) => i);
    return page(`${plan.pin.name}: test plan`, `${esc(plan.pin.package)} · ${esc(today(o))}`, `<div class="note">Go from top to bottom. When a step before power or at first power fails, stop and find the reason before the next one.</div>${groups.map(g => `<h2>${esc(g)}</h2><table><tr><th style="width:22%">Measure</th><th>How</th><th>Simulated</th><th>Min</th><th>Max</th><th>Unit</th>${cols.map(i => `<th>Chip ${i + 1}</th>`).join('')}</tr>${plan.steps.filter(s => s.group === g).map(s => `<tr><td>${esc(s.what)}</td><td class="muted">${esc(s.how)}</td><td>${num(s.sim)}</td><td>${num(s.min)}</td><td>${num(s.max)}</td><td>${esc(s.unit)}</td>${cols.map(i => `<td style="min-width:44px">${esc((data[s.key] || [])[i] ?? '')}</td>`).join('')}</tr>`).join('')}</table>`).join('')}`);
  }
  // ---------- the cards on the ChipPilot page ----------
  // the table for the datasheet: what was measured on real chips; '' when nothing was
  function measuredHtml(cfg, plan) {
    const rows = !plan || plan.error ? [] : plan.steps.map(s => [s, measured(s, (cfg.measured || {})[s.key])]).filter(x => x[1]);
    if (!rows.length) return '';
    return `<h2>Measured on silicon</h2><table><tr><th>Parameter</th><th>Min</th><th>Mean</th><th>Max</th><th>Unit</th><th>Simulated</th><th>Chips</th><th>In the limits</th></tr>${rows.map(([s, m]) => `<tr><td>${esc(s.what)}</td><td>${f(m.min, 4)}</td><td>${f(m.mean, 4)}</td><td>${f(m.max, 4)}</td><td>${esc(s.unit)}</td><td>${s.sim == null ? '' : f(s.sim, 4)}</td><td>${m.n}</td><td>${m.pass == null ? '' : `${m.ok} of ${m.n}`}</td></tr>`).join('')}</table>`;
  }
  // x: { box, cfg, job(), save, api, P, state(): { sim, same } }
  function panel(x) {
    const { box, cfg, P } = x; let open = box.dataset.open || '', blocks = [];
    const opts = () => { const j = x.job(), b = j && j.bond, st = x.state(); return Object.assign({ blocks, analog: cfg.analog, job: j, sim: st.sim, same: st.same, vectors: cfg.vectors && cfg.vectors.key === st.key ? cfg.vectors.v : null }, b && b.pads && st.same !== false ? { pads: b.pads, die: b.die } : {}); };
    const tone = s => s === 'ok' ? '--ok, #3ecf8e' : s === 'bad' ? '--bad' : '--warn, #f0b429';
    function draw() {
      box.dataset.open = open; const b = bonding(cfg, opts()); if (b.error) { box.innerHTML = ''; return; }
      const btn = (id, text) => `<button data-tape="${id}"${open === id ? ' class="primary"' : ''}>${text}</button>`;
      box.innerHTML = `<h3>To the foundry and back</h3><div style="display:flex;gap:6px;flex-wrap:wrap;margin:8px 0">${btn('bond', 'Bonding diagram')}${btn('tape', 'Ready for tape-out?')}${btn('test', 'Test plan')}</div><div id="ctOut"></div>`;
      const out = box.querySelector('#ctOut');
      if (open === 'bond') out.innerHTML = `<div class="note">${b.exact ? 'Pad positions from the finished layout.' : 'Estimated pad positions: build the chip for the real ones.'} ${b.wires.length} wires, ${f(b.shortest)} to ${f(b.longest)} mm.</div>${b.problems.map(p => `<div class="warnbox">${esc(p)}</div>`).join('') || '<div class="note">No crossings, no wire too long or too slanted.</div>'}
        <div style="max-width:560px;margin:8px 0;background:#fff;border-radius:8px">${bondSvg(b)}</div><div style="display:flex;gap:6px;flex-wrap:wrap"><button data-do="bondSheet">Open the page for the packaging company</button><button data-do="bondCsv">Download the wire table (.csv)</button></div>`;
      else if (open === 'tape') {
        const r = tapeout(cfg, x.job(), opts()), groups = [...new Set(r.items.map(i => i.group))];
        out.innerHTML = `<div style="margin:6px 0"><b style="color:var(${tone(r.ready ? 'ok' : r.bad ? 'bad' : 'open')})">${r.ready ? 'Ready for tape-out' : `Not ready: ${r.bad} failed, ${r.open} open`}</b></div>${groups.map(g => `<div style="margin-top:8px"><b>${esc(g)}</b></div><table class="pt" style="max-width:720px">${r.items.filter(i => i.group === g).map(i => `<tr><td style="width:24px;color:var(${tone(i.state)})">${i.key ? `<input type="checkbox" data-hand="${i.key}"${i.state === 'ok' ? ' checked' : ''} aria-label="${esc(i.what)}">` : MARK[i.state][0]}</td><td>${esc(i.what)}</td><td class="muted">${esc(i.text)}</td></tr>`).join('')}</table>`).join('')}
        <div style="margin-top:8px"><button data-do="tapeSheet">Open as a page to print</button></div><div class="note">The points only people can confirm belong to one build. After a new build, tick them again.</div>`;
      } else if (open === 'test') {
        const p = testPlan(cfg, opts()), n = Math.max(3, +cfg.testChips || 0), cols = Array.from({ length: n }, (_, i) => i), M = cfg.measured || {};
        out.innerHTML = `<div class="note">Measure from top to bottom and type the values in: they go into the datasheet. ${p.vectors ? `The sketch plays ${p.vectors.rows.length} clocks of your testbench on the real chip.` : 'Run the simulation of the testbench once: then the sketch can play it on the real chip.'}</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin:8px 0;align-items:center"><label class="small">Test with <select id="ctBoard">${Object.entries(BOARDS).map(([k, v]) => `<option value="${k}"${k === (cfg.testBoard || 'pico') ? ' selected' : ''}>${esc(v.name)}</option>`).join('')}</select></label><button data-do="sketch">Download the test sketch (.ino)</button><button data-do="planSheet">Open the plan as a page to print</button><button data-do="chip">Add a chip</button></div>
        <div style="overflow-x:auto"><table class="pt"><tr><th>Measure</th><th class="num">Simulated</th><th class="num">Min</th><th class="num">Max</th><th>Unit</th>${cols.map(i => `<th>Chip ${i + 1}</th>`).join('')}<th></th></tr>${p.steps.map((s, i) => { const m = measured(s, M[s.key]), num = v => v == null ? '' : f(v, 4); return `${!i || p.steps[i - 1].group !== s.group ? `<tr><td colspan="${6 + n}"><b>${esc(s.group)}</b></td></tr>` : ''}<tr><td title="${esc(s.how)}">${esc(s.what)}<div class="small muted" style="max-width:300px">${esc(s.how)}</div></td><td class="num">${num(s.sim)}</td><td class="num">${num(s.min)}</td><td class="num">${num(s.max)}</td><td>${esc(s.unit)}</td>${cols.map(c => `<td><input data-m="${esc(s.key)}" data-c="${c}" inputmode="decimal" aria-label="${esc(s.what)}, chip ${c + 1}" value="${esc((M[s.key] || [])[c] ?? '')}" style="width:64px"></td>`).join('')}<td data-v="${esc(s.key)}">${verdict(m)}</td></tr>`; }).join('')}</table></div>`;
      }
    }
    const verdict = m => !m || m.pass == null ? '' : `<span style="color:var(${tone(m.pass ? 'ok' : 'bad')})">${m.pass ? '✓' : `${m.ok} of ${m.n}`}</span>`;
    box.onclick = async e => {
      const t = e.target, n = cfg.top || 'chip';
      if (t.dataset.tape) {
        open = open === t.dataset.tape ? '' : t.dataset.tape;
        if (open === 'tape') try { blocks = (await x.api('blocks', {})).blocks; } catch (er) { blocks = []; }
        return draw();
      }
      if (!t.dataset.do) return;
      try {
        const o = opts();
        if (t.dataset.do === 'bondSheet') await P.openPage(n + '-bonding.html', async () => bondSheet(bonding(cfg, o)));
        if (t.dataset.do === 'bondCsv') P.download(n + '-bonding.csv', bondCsv(bonding(cfg, o)), 'text/csv');
        if (t.dataset.do === 'tapeSheet') await P.openPage(n + '-tapeout.html', async () => tapeSheet(cfg, tapeout(cfg, x.job(), o)));
        if (t.dataset.do === 'planSheet') await P.openPage(n + '-test-plan.html', async () => planSheet(cfg, testPlan(cfg, o)));
        if (t.dataset.do === 'sketch') { const w = firmware(testPlan(cfg, o), { board: cfg.testBoard || 'pico' }); if (w.error) throw new Error(w.error); P.download(w.name, w.text, 'text/plain'); }
        if (t.dataset.do === 'chip') { cfg.testChips = Math.min(20, Math.max(3, +cfg.testChips || 0) + 1); x.save(); draw(); }
      } catch (er) { P.toast(er.message, 8000); }
    };
    box.onchange = e => {
      const t = e.target;
      if (t.dataset.hand) { const j = x.job(); if (!j || j.state === 'running' || !(j.files || []).includes('gds')) { t.checked = false; return P.toast('Build the chip first: these points belong to one build.'); } cfg.tapeConfirmed = cfg.tapeConfirmed || {}; if (t.checked) cfg.tapeConfirmed[t.dataset.hand] = j.id; else delete cfg.tapeConfirmed[t.dataset.hand]; x.save(); draw(); }
      if (t.id === 'ctBoard') { cfg.testBoard = t.value; x.save(); }
      if (t.dataset.m) {
        const v = t.value.trim().replace(',', '.'); if (v && !isFinite(+v)) { t.value = ''; return P.toast('Type a number.'); }
        cfg.measured = cfg.measured || {}; const l = cfg.measured[t.dataset.m] = (cfg.measured[t.dataset.m] || []).slice(); while (l.length <= +t.dataset.c) l.push(''); l[+t.dataset.c] = v; if (l.every(q => q === '')) delete cfg.measured[t.dataset.m]; x.save();
        const s = testPlan(cfg, opts()).steps.find(q => q.key === t.dataset.m), c = [...box.querySelectorAll('[data-v]')].find(q => q.dataset.v === t.dataset.m); if (s && c) c.innerHTML = verdict(measured(s, l));
      }
    };
    draw();
  }
  return { filesKey, measuredHtml, panel, bonding, bondSvg, bondCsv, bondSheet, tapeout, tapeSheet, HUMAN, MARK, vectors, testPlan, measured, firmware, BOARDS, planSheet };
})();
if (typeof module !== 'undefined') module.exports = ChipTape;
