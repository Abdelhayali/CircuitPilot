/* ChipPilot, analog mode: a SPICE netlist with the process' own device models (IHP SG13G2, ngspice on this PC),
   ready-made tests (gain, bandwidth, noise, CMRR, PSRR, an ECG signal with hum and electrode offset, power),
   targets with pass / fail, plots, and an assistant that sizes the circuit until the targets pass.
   Pure helpers first (tested with node), then the page. */
const ChipAnalog = (() => {
  const ECG_DRAFT = `* ECG readout front-end for IHP SG13G2 (130 nm): capacitively coupled amplifier
* gain = Cin / Cfb, high-pass from the pseudo-resistors, low-pass from Rlp and Clp
* supply 1.5 V; vref (0.6 V) and the bias current (0.5 uA into ibias) come from outside
.param w_in=600u l_in=1.5u
.param w_ld=10u l_ld=20u
.param w_t=60u l_t=4u m_tail=12 m_out=3
.param w_o=5u l_o=20u
.param m_cin=30 l_cfb=9u
.param w_cc=36u l_rz=30u
.param b_lp=60 m_clp=39
.param mismatch=0

.subckt ecg_amp inp inn out vdd vss vref ibias
* input capacitors (30 um x 30 um MIM units, 1.36 pF each) and feedback capacitors
* mismatch: the tests set it to see the common-mode rejection of a real, slightly unequal pair
XCin1 inp gp cap_cmim w=30u l=30u m={m_cin*(1+mismatch)}
XCin2 inn gn cap_cmim w=30u l=30u m={m_cin}
XCfb1 o2 gn cap_cmim w=30u l={l_cfb}
XCfb2 vref gp cap_cmim w=30u l={l_cfb}
* pseudo-resistors (thick-oxide PMOS) give the DC point
XP1 gn m1 m1 m1 sg13_hv_pmos w=1u l=4u ng=1 m=1
XP2 o2 m1 m1 m1 sg13_hv_pmos w=1u l=4u ng=1 m=1
XP3 gp m2 m2 m2 sg13_hv_pmos w=1u l=4u ng=1 m=1
XP4 vref m2 m2 m2 sg13_hv_pmos w=1u l=4u ng=1 m=1
* bias mirror
XMB ibias ibias vdd vdd sg13_hv_pmos w={w_t} l={l_t} ng=4 m=1
XM5 tail ibias vdd vdd sg13_hv_pmos w={w_t} l={l_t} ng=4 m={m_tail}
* first stage: thick-oxide PMOS pair (no gate leakage), NMOS mirror load
XM1 n1 gn tail tail sg13_hv_pmos w={w_in} l={l_in} ng=120 m=1
XM2 o1 gp tail tail sg13_hv_pmos w={w_in} l={l_in} ng=120 m=1
XM3 n1 n1 vss vss sg13_lv_nmos w={w_ld} l={l_ld} ng=1 m=1
XM4 o1 n1 vss vss sg13_lv_nmos w={w_ld} l={l_ld} ng=1 m=1
* second stage
XM6 o2 o1 vss vss sg13_lv_nmos w={w_o} l={l_o} ng=1 m=1
XM7 o2 ibias vdd vdd sg13_hv_pmos w={w_t} l={l_t} ng=4 m={m_out}
* compensation: MIM capacitor (2 pF) and poly resistor (about 90 kohm)
XCc o2 cz cap_cmim w={w_cc} l={w_cc}
XRz o1 cz vss rhigh w=0.5u l={l_rz} b=0 m=1
* low-pass: high-resistance poly resistor and MIM capacitor
XRlp o2 out vss rhigh w=0.5u l=100u b={b_lp} m=1
XClp out vss cap_cmim w=30u l=30u m={m_clp}
.ends

* starting voltages for the DC solution (x1 is the amplifier in every test)
.nodeset v(x1.gn)=0.6 v(x1.gp)=0.6 v(x1.o2)=0.6 v(x1.m1)=0.6 v(x1.m2)=0.6 v(x1.o1)=0.6 v(x1.n1)=0.6 v(x1.tail)=1.2
`;
  const SIZED = { w_in: '2400u', l_in: '3u', w_ld: '20u', l_ld: '100u', l_o: '100u' };
  const COND = { vdd: 1.5, vref: 0.6, ibias_ua: 0.5, corner: 'tt', temp: 27, f1: 0.5, f2: 150, fmid: 10, fmains: 50, offset_mv: 300, hum_mv: 100, ecg_mv: 1, mismatch_pct: 0.03 };
  const TARGETS = { gain_db: { min: 38, max: 42 }, f_hp: { max: 0.5 }, f_lp: { min: 100, max: 250 }, noise_uv: { max: 1.5 }, cmrr_db: { min: 80 }, psrr_db: { min: 70 }, idd_ua: { max: 10 }, ecg_gain_db: { min: 38, max: 42 } };
  const TESTS = { op: 'Supply current and power', ac: 'Gain and bandwidth', noise: 'Input noise', cmrr: 'Common-mode rejection', psrr: 'Supply rejection', tran: 'ECG signal with hum and offset' };
  const LABELS = { idd_ua: ['Supply current', 'µA'], power_uw: ['Power', 'µW'], vout_dc: ['Output DC level', 'V'], gain_db: ['Gain (mid-band)', 'dB'], f_hp: ['High-pass corner', 'Hz'], f_lp: ['Low-pass corner', 'Hz'],
    noise_uv: ['Input noise in the band', 'µVrms'], nef: ['Noise efficiency factor', ''], cmrr_db: ['CMRR at the mains frequency', 'dB'], psrr_db: ['PSRR at the mains frequency', 'dB'],
    ecg_gain_db: ['Gain on the ECG signal, with offset', 'dB'], ecg_out_mvpp: ['Output swing on the ECG signal', 'mVpp'], ecg_out_avg: ['Output average during the ECG signal', 'V'] };
  const COND_FIELDS = [['vdd', 'Supply (V)'], ['vref', 'Reference, input level (V)'], ['ibias_ua', 'Bias current (µA)'], ['temp', 'Temperature (°C)'], ['f1', 'Band from (Hz)'], ['f2', 'Band to (Hz)'],
    ['fmains', 'Mains frequency (Hz)'], ['hum_mv', 'Mains hum on both inputs (mV)'], ['offset_mv', 'Electrode offset (mV)'], ['ecg_mv', 'ECG R wave (mV)'], ['mismatch_pct', 'Capacitor mismatch (%)']];

  // ---------- netlist helpers ----------
  const lines = text => { const out = []; for (const raw of String(text || '').replace(/\r/g, '').split('\n')) { const l = raw.split('$ ')[0].split(';')[0].replace(/\s+$/, ''); if (!l.trim() || /^\s*\*/.test(l)) continue; if (/^\s*\+/.test(l) && out.length) out[out.length - 1] += ' ' + l.trim().slice(1).trim(); else out.push(l.trim()); } return out.map(l => l.toLowerCase()); };
  function subckts(text) { const r = {}; for (const l of lines(text)) if (l.startsWith('.subckt')) { const w = l.split(/\s+/); if (w[1]) r[w[1]] = w.slice(2).filter(x => !x.includes('=') && x !== 'params:'); } return r; }
  // top-level .param values, in file order
  function params(text) {
    const r = {}; let depth = 0;
    for (const l of lines(text)) {
      if (l.startsWith('.subckt')) depth++; else if (l.startsWith('.ends')) depth = Math.max(0, depth - 1);
      else if (l.startsWith('.param') && !depth) for (const m of l.slice(6).matchAll(/([a-z_]\w*)\s*=\s*('[^']*'|\{[^}]*\}|\S+)/g)) r[m[1]] = m[2];
    }
    return r;
  }
  // the netlist with one .param value replaced (first definition); unchanged when the name is not a parameter
  function setParam(text, name, value) {
    let done = false;
    const key = String(name).replace(/[^\w]/g, '');
    return String(text).replace(/^[ \t]*\.param\b.*(?:\n[ \t]*\+.*)*/gim, block => done ? block : block.replace(new RegExp('(\\b' + key + '\\s*=\\s*)(\'[^\']*\'|\\{[^}]*\\}|[^\\s]+)', 'i'), (m, a) => { done = true; return a + value; }));
  }
  const PORTS = { inp: 1, 'in+': 1, vinp: 1, vip: 1, inn: 1, 'in-': 1, vinn: 1, vin: 1, in: 1, out: 1, vout: 1, outp: 1, voutp: 1, outn: 1, voutn: 1, vdd: 1, avdd: 1, vss: 1, avss: 1, gnd: 1, vref: 1, vcm: 1, ibias: 1 };
  // what stops a run, as the server will say it: [text]
  function check(text) {
    const p = [], ls = lines(text), subs = subckts(text), names = Object.keys(subs);
    for (const l of ls) { const w = l.split(/\s+/)[0]; if (w === '.control') p.push('Leave out .control blocks: the tests bring their own.'); if (['.include', '.inc', '.lib'].includes(w)) p.push('Leave out .include and .lib lines: the process models are added by the tests.'); if (['.tran', '.ac', '.dc', '.noise', '.op', '.end'].includes(w)) p.push(`Leave out the ${w} line: the tests add the analyses.`); }
    if (!names.length) return { top: '', ports: [], problems: p.concat(['The netlist needs a .subckt: the amplifier with its pins (inp inn out vdd vss …).']) };
    const top = names[names.length - 1], ports = subs[top];
    for (const x of ports) if (!PORTS[x]) p.push(`Pin '${x}' of ${top} is not known to the tests. Use: inp inn (or in), out (or outp outn), vdd, vss, vref, ibias.`);
    const has = (...n) => n.some(x => ports.includes(x));
    if (!has('vdd', 'avdd')) p.push('The amplifier needs a vdd pin.');
    if (!((has('inp', 'in+', 'vinp', 'vip') && has('inn', 'in-', 'vinn', 'vin')) || has('in'))) p.push('The amplifier needs the inputs inp and inn (or a single input in).');
    if (!(has('out', 'vout') || (has('outp', 'voutp') && has('outn', 'voutn')))) p.push('The amplifier needs an output: out (or outp and outn).');
    return { top, ports, problems: [...new Set(p)] };
  }
  const fmtVal = (v, d) => v == null || !isFinite(v) ? '–' : Math.abs(v) >= 1e5 || (v !== 0 && Math.abs(v) < 1e-3) ? (+v).toExponential(2) : (+v).toFixed(d == null ? 2 : d);
  const targetText = r => r.min != null && r.max != null ? `${r.min} to ${r.max}` : r.min != null ? `at least ${r.min}` : r.max != null ? `at most ${r.max}` : '';

  // ---------- the assistant ----------
  const AI_SYSTEM = `You are the analog design assistant inside ChipPilot. You write and size analog circuits as SPICE netlists for the IHP SG13G2 130 nm process; the tool simulates them with ngspice and the process' own device models and gives you measured results against the user's targets. You change sizes and re-simulate until every target passes, and you explain the trade-offs in plain words.

The netlist (one file):
- One .subckt for the amplifier. Its pins must be from: inp inn (or a single input in), out (or outp outn), vdd, vss, vref (a quiet reference voltage from outside), ibias (the tool pulls the bias current out of this pin to ground).
- Every size that may change is a top-level .param, used as {name} in the devices. Keep the parameter names stable.
- No .control, .include, .lib, .tran, .ac, .op or .end lines: the tool adds models and analyses. The tool's instance is named x1; a top-level ".nodeset v(x1.node)=0.6 …" line helps the DC solution and is needed for nodes held only by pseudo-resistors.
- Devices (all sub-circuits, so the line starts with X):
  sg13_lv_nmos / sg13_lv_pmos d g s b  w= l= ng= m=   (thin oxide, 1.2 V; huge gates leak, so do not use them for inputs biased through pseudo-resistors)
  sg13_hv_nmos / sg13_hv_pmos d g s b  w= l= ng= m=   (thick oxide, 3.3 V, l >= 0.45u; no gate leakage)
  cap_cmim plus minus  w= l= m=     (MIM capacitor, 1.5 fF/um2; connect PLUS to the driven node and MINUS to the high-impedance node)
  rhigh a b bulk  w=0.5u l= b=<bends> m=    (about 1360 ohm per square; total length = (b+1)*l)
  rppd, rsil a b bulk  w= l= b=   (260 and 7 ohm per square)
  Plain R, C and controlled sources simulate, but they cannot be drawn: for a block that will get a layout use only the devices above, with whole numbers for m and ng.
- A parameter named mismatch (default 0) that makes the two input halves unequal, for example m={m_cin*(1+mismatch)} on one input capacitor, lets the tool measure a realistic CMRR.

What usually matters for a low-frequency biomedical amplifier: flicker (1/f) noise dominates, so the input pair and above all the mirror load need a large gate area and the load a long channel; input capacitors must be larger than the gate capacitance of the input pair; the bias current sets the thermal floor; the pseudo-resistors and the feedback capacitor set the high-pass corner.

How you answer, every time:
1. A short plain-language message (what you changed and why, or what you need to know). No Markdown headings, no tables.
2. Changes, in one of two forms:
   - a size change, one per line:  PARAM: name = value        (SPICE numbers such as 2400u, 3u, 40p)
   - or the whole netlist when the circuit itself changes:
=== FILE: name.sp ===
(the whole netlist)
=== END ===
3. Optional test conditions, one per line: "SET: vdd = 1.5" (also vref, ibias_ua, temp, f1, f2, fmains, hum_mv, offset_mv, ecg_mv, mismatch_pct) and "CORNER: tt" (tt, ss, ff, sf, fs).
4. The last line, exactly one of:
NEXT: simulate   (run the tests and show you the results)
NEXT: ask        (you need an answer from the user, or the work is done)

Change a few parameters per round, by a factor you can justify, and read the results before the next change. Never claim a target is met unless the tool's result says so. When all targets pass, give the user the main figures and the cost (current, capacitor and transistor area) in three or four sentences and end with NEXT: ask. If a target cannot be met, say what it would cost and ask.`;
  function parseReply(text) {
    const out = { say: '', netlist: null, name: '', params: {}, set: {}, next: 'ask' };
    let t = String(text || '').replace(/\r/g, '');
    t = t.replace(/^[ \t]*=== FILE: *([^\n=]+?) *===[ \t]*\n([\s\S]*?)\n?[ \t]*=== END ===[ \t]*$/gm, (m, name, body) => { out.netlist = body.replace(/^```\w*\n/, '').replace(/\n```\s*$/, '').replace(/\s+$/, '') + '\n'; out.name = name.trim().replace(/[^\w.-]/g, '_'); return ''; });
    if (out.netlist == null) t = t.replace(/```(?:spice|sp|cir|ngspice)?[ \t]*\n([\s\S]*?\.subckt[\s\S]*?)\n```/i, (m, body) => { out.netlist = body.replace(/\s+$/, '') + '\n'; return ''; });
    t = t.replace(/^[ \t]*PARAM:[ \t]*([A-Za-z_]\w*)[ \t]*=[ \t]*([^\s`*]+)[ \t`*]*$/gm, (m, k, v) => { out.params[k.toLowerCase()] = v.replace(/[.,;]+$/, ''); return ''; });
    t = t.replace(/^[ \t]*SET:[ \t]*([a-z_0-9]+)[ \t]*=[ \t]*(-?[\d.]+(?:e-?\d+)?)[ \t`*]*$/gim, (m, k, v) => { k = k.toLowerCase(); if (k in COND && k !== 'corner' && isFinite(+v)) { out.set[k] = +v; return ''; } return m; });
    t = t.replace(/^[ \t]*CORNER:[ \t]*(tt|ss|ff|sf|fs)\b[^\n]*$/gim, (m, v) => { out.set.corner = v.toLowerCase(); return ''; });
    t = t.replace(/^[ \t]*NEXT:[ \t]*([^\n]*)$/gm, (m, v) => { const w = (/^[`*]*(simulate|ask)/i.exec(v.trim()) || [])[1]; if (w) { out.next = w.toLowerCase(); return ''; } return m; });
    out.say = t.replace(/\n{3,}/g, '\n\n').trim();
    return out;
  }
  // the results as text, for the assistant and for the report
  function resultText(r) {
    if (!r) return 'No results yet.';
    const rows = (r.rows || []).map(x => `- ${x.label}: ${fmtVal(x.value, x.digits)} ${x.unit}`.trimEnd() + (x.pass == null ? '' : `   target ${targetText(x)}: ${x.pass ? 'PASS' : 'FAIL'}`));
    const miss = (r.missing || []).map(k => `- ${(LABELS[k] || [k])[0]}: NOT MEASURED (counts as failed)`);
    const failedLogs = (r.failed || []).map(t => `--- ${t} log ---\n${String((r.logs || {})[t] || '').slice(-1200)}`);
    return `SIMULATION RESULT (${r.seconds} s, corner ${(r.conditions || {}).corner || 'tt'}, ${(r.conditions || {}).temp ?? 27} °C, supply ${(r.conditions || {}).vdd} V): ${r.all_pass ? 'ALL TARGETS PASS' : 'NOT ALL TARGETS PASS'}\n${rows.concat(miss).join('\n')}${(r.warnings || []).length ? '\nWarnings:\n' + r.warnings.map(w => '- ' + w).join('\n') : ''}${failedLogs.length ? '\n' + failedLogs.join('\n') : ''}`;
  }
  function chatContext(a, extra = {}) {
    const c = check(a.netlist), parts = [];
    parts.push('CURRENT NETLIST' + ((a.netlist || '').trim() ? `\n--- ${a.name || 'design.sp'} ---\n${String(a.netlist).slice(0, 60000)}` : ': none yet'));
    parts.push('TEST CONDITIONS: ' + Object.entries(Object.assign({}, COND, a.cond)).map(([k, v]) => `${k}=${v}`).join(', '));
    parts.push('TARGETS:\n' + Object.entries(a.targets || TARGETS).filter(([, t]) => t && (t.min != null || t.max != null)).map(([k, t]) => `- ${(LABELS[k] || [k])[0]} (${(LABELS[k] || ['', ''])[1] || '-'}): ${targetText(t)}`).join('\n'));
    if (c.problems.length) parts.push('THE TOOL\'S FINDINGS BEFORE ANY RUN:\n' + c.problems.map(x => '- ' + x).join('\n'));
    parts.push('TOOLS: ' + (extra.ready ? 'the simulator is available' : 'the analog tools are NOT set up on this PC yet: you can write the netlist, but it cannot be simulated until the user presses the set-up button. Say so and end with NEXT: ask.'));
    return parts.join('\n\n');
  }
  const transcript = (chat, max = 14) => (chat || []).slice(-max).map(m => (m.role === 'user' ? 'USER' : m.role === 'tool' ? 'TOOL RESULT' : 'ASSISTANT') + ':\n' + String(m.text).slice(0, m.role === 'tool' ? 5000 : 3000)).join('\n\n');
  // a short report (Markdown) of the last run
  function report(a, r) {
    const c = Object.assign({}, COND, a.cond), p = params(a.netlist);
    const L = [`# ${a.name || 'Analog design'}: simulation report`, '', `Process IHP SG13G2 (130 nm), ngspice with the process' own device models (PSP 103.6). Corner ${c.corner}, ${c.temp} °C, supply ${c.vdd} V, reference ${c.vref} V, bias current ${c.ibias_ua} µA.`, '',
      r ? (r.all_pass ? '**All targets pass.**' : '**Not all targets pass.**') : 'Not simulated yet.', ''];
    if (r) {
      L.push('| Measure | Value | Target | |', '|---|---|---|---|');
      for (const x of r.rows || []) L.push(`| ${x.label} | ${fmtVal(x.value, x.digits)} ${x.unit} | ${targetText(x)} | ${x.pass == null ? '' : x.pass ? 'pass' : 'FAIL'} |`);
      L.push('', `Noise is integrated from ${c.f1} to ${c.f2} Hz. CMRR is measured at ${c.fmains} Hz with the input capacitors ${c.mismatch_pct} % unequal${r.mismatch_used ? ' (the worse of the two directions)' : ' (the netlist has no mismatch parameter, so the number is that of a perfectly equal pair)'}. The ECG test applies a ${c.ecg_mv} mV R wave on a ${c.offset_mv} mV electrode offset with ${c.hum_mv} mV of ${c.fmains} Hz on both inputs.`);
      if ((r.warnings || []).length) L.push('', 'Warnings:', ...r.warnings.map(w => '- ' + w));
    }
    L.push('', '## Sizes', '', Object.entries(p).map(([k, v]) => `${k} = ${v}`).join(', '), '', '## Netlist', '', '```spice', String(a.netlist || '').trim(), '```', '');
    return L.join('\n');
  }

  // ---------- one line chart on a canvas (one series, one axis), with a hover read-out ----------
  const nice = (lo, hi, n) => { const span = hi - lo || 1, step0 = Math.pow(10, Math.floor(Math.log10(span / n))), step = [1, 2, 5, 10].map(k => k * step0).find(s => span / s <= n) || step0 * 10; const t = []; for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) t.push(+v.toPrecision(12)); return t; };
  const eng = v => { const a = Math.abs(v); return a === 0 ? '0' : a >= 1e6 ? (v / 1e6) + 'M' : a >= 1e3 ? (v / 1e3) + 'k' : a >= 1 ? String(+v.toPrecision(4)) : a >= 1e-3 ? (+(v * 1e3).toPrecision(3)) + 'm' : (+(v * 1e6).toPrecision(3)) + 'µ'; };
  function drawPlot(cv, p, hover) {
    const dpr = (typeof devicePixelRatio !== 'undefined' && devicePixelRatio) || 1, W = cv.clientWidth || 560, H = cv.clientHeight || 220;
    cv.width = W * dpr; cv.height = H * dpr;
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    const css = typeof getComputedStyle !== 'undefined' ? getComputedStyle(cv) : null, col = n => (css && css.getPropertyValue(n).trim()) || '';
    const ink = col('--muted') || '#888', line = col('--line') || '#8884', accent = col('--accent') || '#3b82f6', strong = col('--strong') || col('--text') || '#222';
    const xs = p.x || [], ys = p.y || [], pts = [];
    for (let i = 0; i < xs.length; i++) if ((!p.logx || xs[i] > 0) && (!p.logy || ys[i] > 0)) pts.push([p.logx ? Math.log10(xs[i]) : xs[i], p.logy ? Math.log10(ys[i]) : ys[i], xs[i], ys[i]]);
    const m = { l: 54, r: 12, t: 22, b: 34 };
    g.font = '11px system-ui, sans-serif'; g.fillStyle = strong; g.textBaseline = 'top'; g.textAlign = 'left'; g.fillText(p.title || '', m.l, 4);
    if (pts.length < 2) { g.fillStyle = ink; g.fillText('No data', m.l, 40); return null; }
    let x0 = Math.min(...pts.map(q => q[0])), x1 = Math.max(...pts.map(q => q[0])), y0 = Math.min(...pts.map(q => q[1])), y1 = Math.max(...pts.map(q => q[1]));
    const pad = (y1 - y0 || Math.abs(y1) || 1) * 0.08; y0 -= pad; y1 += pad;
    const X = v => m.l + (v - x0) / (x1 - x0 || 1) * (W - m.l - m.r), Y = v => H - m.b - (v - y0) / (y1 - y0 || 1) * (H - m.t - m.b);
    g.strokeStyle = line; g.lineWidth = 1; g.fillStyle = ink;
    const xt = p.logx ? Array.from({ length: Math.floor(x1) - Math.ceil(x0) + 1 }, (_, i) => Math.ceil(x0) + i) : nice(x0, x1, 7);
    const yt = p.logy ? Array.from({ length: Math.floor(y1) - Math.ceil(y0) + 1 }, (_, i) => Math.ceil(y0) + i) : nice(y0, y1, 5);
    g.textAlign = 'center'; g.textBaseline = 'top';
    for (const v of xt) { const x = X(v); g.beginPath(); g.moveTo(x, m.t); g.lineTo(x, H - m.b); g.stroke(); g.fillText(p.logx ? eng(Math.pow(10, v)) : String(+v.toPrecision(6)), x, H - m.b + 4); }
    g.textAlign = 'right'; g.textBaseline = 'middle';
    for (const v of yt) { const y = Y(v); g.beginPath(); g.moveTo(m.l, y); g.lineTo(W - m.r, y); g.stroke(); g.fillText(p.logy ? eng(Math.pow(10, v)) : String(+v.toPrecision(6)), m.l - 6, y); }
    g.textAlign = 'center'; g.textBaseline = 'bottom'; g.fillText(p.xlabel || '', (m.l + W - m.r) / 2, H - 2);
    g.save(); g.translate(11, (m.t + H - m.b) / 2); g.rotate(-Math.PI / 2); g.textBaseline = 'middle'; g.fillText(p.ylabel || '', 0, 0); g.restore();
    for (const b of p.bands || []) { const v = p.logx ? Math.log10(b) : b; if (v > x0 && v < x1) { g.setLineDash([4, 4]); g.strokeStyle = ink; g.beginPath(); g.moveTo(X(v), m.t); g.lineTo(X(v), H - m.b); g.stroke(); g.setLineDash([]); } }
    g.strokeStyle = accent; g.lineWidth = 2; g.lineJoin = 'round'; g.beginPath();
    pts.forEach((q, i) => i ? g.lineTo(X(q[0]), Y(q[1])) : g.moveTo(X(q[0]), Y(q[1]))); g.stroke();
    if (hover != null) {
      let best = pts[0]; for (const q of pts) if (Math.abs(X(q[0]) - hover) < Math.abs(X(best[0]) - hover)) best = q;
      const x = X(best[0]), y = Y(best[1]);
      g.strokeStyle = ink; g.lineWidth = 1; g.beginPath(); g.moveTo(x, m.t); g.lineTo(x, H - m.b); g.stroke();
      g.fillStyle = accent; g.beginPath(); g.arc(x, y, 4, 0, 7); g.fill();
      const label = `${p.logx ? eng(+best[2].toPrecision(4)) : +best[2].toPrecision(4)}  →  ${+best[3].toPrecision(4)}`;
      g.font = '12px system-ui, sans-serif'; const tw = g.measureText(label).width + 12, tx = Math.min(W - m.r - tw, Math.max(m.l, x + 8)), ty = Math.max(m.t, y - 26);
      g.fillStyle = col('--panel2') || '#fff'; g.strokeStyle = line; g.beginPath(); g.rect(tx, ty, tw, 20); g.fill(); g.stroke();
      g.fillStyle = strong; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(label, tx + 6, ty + 10);
    }
    return { points: pts.length };
  }

  // ---------- the page ----------
  // host: { side, main, P, api(op, body), status() -> last chip-tools status, refresh() -> asks it again, modeHtml, a (saved analog state), save() }
  function mount(host) {
    const { side, main, P, api } = host, esc = P.esc, a = host.a;
    Object.assign(a, Object.assign({ name: 'ecg_amp.sp', netlist: ECG_DRAFT, cond: {}, targets: JSON.parse(JSON.stringify(TARGETS)), tests: Object.keys(TESTS), chat: [], chatAuto: true, last: null }, JSON.parse(JSON.stringify(a))));
    let res = a.last || null, busy = false, chatBusy = null, chatNote = '', typing = 0, closed = false, poll = 0;
    const $ = s => side.querySelector(s) || main.querySelector(s);
    const save = () => host.save();
    const cond = () => Object.assign({}, COND, a.cond);
    const aiReady = () => typeof AI !== 'undefined' && AI.modelReady && AI.modelReady();

    side.innerHTML = `${host.modeHtml}
      <div class="card"><h3>Analog design</h3>
        <div class="field"><label>Start from</label><select id="caSample"><option value="">an example…</option><option value="draft">ECG amplifier, first draft (too noisy)</option><option value="sized">ECG amplifier, sized</option><option value="empty">Empty netlist</option></select></div>
        <div class="note" id="caPins"></div>
        <div class="note">Process: IHP 130 nm (SG13G2). Simulated on this PC with ngspice and the foundry's own transistor, resistor and capacitor models.</div>
      </div>
      <div class="card"><h3>Sizes</h3><div id="caParams"></div><div class="note">Every <code>.param</code> of the netlist. Change one and run the tests again.</div></div>
      <div class="card"><h3>Test conditions</h3>
        <div class="field"><label>Process corner</label><select id="caCorner">${[['tt', 'Typical'], ['ss', 'Slow'], ['ff', 'Fast'], ['sf', 'Slow N, fast P'], ['fs', 'Fast N, slow P']].map(([k, n]) => `<option value="${k}">${n} (${k})</option>`).join('')}</select></div>
        ${COND_FIELDS.map(([k, n]) => `<div class="field"><label>${n}</label><input data-cond="${k}" type="number" step="any"></div>`).join('')}
      </div>
      <div class="card"><h3>Targets</h3><div id="caTargets"></div><div class="note">Leave a box empty for no limit.</div></div>
      <div class="card"><h3>Run</h3>
        <div id="caTests" class="small"></div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px"><button id="caRun" class="primary">Run the tests</button></div>
        <div class="note" id="caRunNote">All six tests take about 20 seconds.</div>
      </div>`;
    main.innerHTML = `<div id="caSetup"></div>
      <div class="card"><h3>AI assistant <span class="muted" style="text-transform:none;letter-spacing:0;font-weight:400" id="caChatModel"></span></h3>
        <div id="caChat" class="small" style="max-height:260px;overflow:auto"></div>
        <div style="display:flex;gap:6px;margin-top:6px;align-items:flex-end"><textarea id="caAsk" rows="2" placeholder="For example: size this amplifier so that the input noise is below 1.5 µVrms and the current stays under 10 µA. Or: why is the noise high?" style="flex:1;min-width:0;resize:vertical;font:13px system-ui,sans-serif"></textarea><button id="caSend" class="primary">Send</button><button id="caStop" class="hidden">Stop</button></div>
        <label class="small muted" style="display:block;margin-top:4px"><input type="checkbox" id="caAuto"${a.chatAuto === false ? '' : ' checked'}> Let it simulate and change sizes by itself until the targets pass</label>
      </div>
      <div class="card" id="caResCard"><h3>Results</h3><div id="caRes"></div></div>
      <div class="card" style="padding-bottom:6px"><h3 id="caFileName"></h3>
        <textarea id="caCode" spellcheck="false" autocapitalize="off" autocomplete="off" style="width:100%;height:340px;box-sizing:border-box;font:12px/1.45 ui-monospace,Consolas,monospace;white-space:pre;tab-size:4;resize:vertical"></textarea>
        <div class="note" id="caIssues"></div></div>`;

    function drawSetup() {
      const st = host.status(), box = $('#caSetup');
      if (!st) { box.innerHTML = ''; return; }
      if (st.offline) { box.innerHTML = `<div class="card bad"><h3>Runs on your PC</h3><div>${esc(st.message)}</div><div class="note">You can write the netlist here; simulation needs the CircuitPilot app on a Windows PC (or python server.py with Docker on Mac and Linux).</div></div>`; return; }
      if (st.ready && st.analog && !st.setting_up) { box.innerHTML = ''; return; }
      const last = (st.log || '').trim().split('\n').filter(Boolean).slice(-3).join('\n');
      const what = !st.ready ? 'The chip tools come first: switch to Digital and press Set up there (one click, 1.5 GB). Then come back and add the analog tools.'
        : 'One click adds the analog tools to the chip tools on this PC: the ngspice simulator and the IHP device models (about 550 MB, some six minutes).';
      box.innerHTML = `<div class="card"><h3>Add the analog tools (once)</h3><div>${esc(st.setting_up ? 'Setting up. You can keep working; it continues by itself.' : what)}</div>${st.error && !st.setting_up ? `<div class="warnbox" style="border-color:var(--bad)">${esc(st.error)}</div>` : ''}
        <div style="margin:8px 0"><button id="caSetupBtn" class="primary"${st.setting_up || !st.ready ? ' disabled' : ''}>Add the analog tools</button> <button id="caRecheck">Check again</button></div>
        ${last ? `<pre class="small" style="max-height:110px;overflow:auto;white-space:pre-wrap;margin:0">${esc(last)}</pre>` : ''}
        <div class="note">It installs ngspice and the OpenVAF-reloaded model compiler, and compiles the transistor models of the IHP open process once. Simulations run on this PC; nothing of your design is sent anywhere. The tools keep their own licences: <a href="https://pcbgo.site/third-party-licenses.html" target="_blank" rel="noopener">third-party licences</a>.</div></div>`;
      if (st.setting_up && !poll) poll = setInterval(async () => { if (closed) return; await host.refresh(); drawSetup(); const s = host.status(); if (!s || !s.setting_up) { clearInterval(poll); poll = 0; } }, 2000);
    }
    function drawDesign() {
      const c = check(a.netlist), p = params(a.netlist);
      $('#caFileName').textContent = a.name || 'design.sp';
      $('#caPins').textContent = c.top ? `Amplifier: ${c.top} (${c.ports.join(', ')})` : '';
      $('#caIssues').innerHTML = c.problems.map(x => `<div class="warnbox" style="margin:4px 0">${esc(x)}</div>`).join('') || 'The tests add the process models, the supplies and the analyses around this netlist. Its amplifier is called x1 there.';
      const keys = Object.keys(p);
      $('#caParams').innerHTML = keys.length ? `<div style="display:grid;grid-template-columns:1fr 1fr;gap:4px 8px">${keys.map(k => `<label class="small" style="display:flex;align-items:center;gap:6px;justify-content:space-between"><code>${esc(k)}</code><input data-param="${esc(k)}" value="${esc(p[k])}" spellcheck="false" style="width:86px"></label>`).join('')}</div>` : '<div class="note">No .param lines yet.</div>';
      $('#caRun').disabled = busy || !!c.problems.length;
    }
    function drawCond() {
      const c = cond(); $('#caCorner').value = c.corner;
      side.querySelectorAll('[data-cond]').forEach(i => { i.value = c[i.dataset.cond]; });
      $('#caTargets').innerHTML = `<div style="display:grid;grid-template-columns:1fr 62px 62px;gap:4px 6px;align-items:center" class="small"><span></span><span class="muted">at least</span><span class="muted">at most</span>${Object.keys(LABELS).filter(k => k !== 'vout_dc' && k !== 'ecg_out_avg').map(k => { const t = (a.targets || {})[k] || {}; return `<span>${esc(LABELS[k][0])}${LABELS[k][1] ? ` <span class="muted">${esc(LABELS[k][1])}</span>` : ''}</span><input data-tmin="${k}" type="number" step="any" value="${t.min ?? ''}"><input data-tmax="${k}" type="number" step="any" value="${t.max ?? ''}">`; }).join('')}</div>`;
      $('#caTests').innerHTML = Object.entries(TESTS).map(([k, n]) => `<label style="display:block"><input type="checkbox" data-test="${k}"${(a.tests || []).includes(k) ? ' checked' : ''}> ${esc(n)}</label>`).join('');
    }
    let plots = [];
    function drawRes() {
      const box = $('#caRes');
      if (busy) { box.innerHTML = '<div class="muted">Simulating…</div>'; return; }
      if (!res) { box.innerHTML = '<div class="muted">Not simulated yet. Press Run the tests, or ask the assistant.</div>'; return; }
      const rows = (res.rows || []).map(r => `<tr style="border-top:1px solid var(--line)"><td style="padding:3px 0">${esc(r.label)}</td><td style="text-align:right;padding:3px 14px;white-space:nowrap"><b>${fmtVal(r.value, r.digits)}</b> <span class="muted">${esc(r.unit)}</span></td><td class="muted" style="padding:3px 14px;white-space:nowrap">${esc(targetText(r))}</td><td style="white-space:nowrap">${r.pass == null ? '' : r.pass ? '<span style="color:var(--good)">✓ pass</span>' : '<span style="color:var(--bad)">✗ fail</span>'}</td></tr>`).join('')
        + (res.missing || []).map(k => `<tr><td>${esc((LABELS[k] || [k])[0])}</td><td style="text-align:right" class="muted">not measured</td><td class="muted">${esc(targetText((a.targets || {})[k] || {}))}</td><td><span style="color:var(--bad)">✗ fail</span></td></tr>`).join('');
      const ps = res.plots || {}, order = ['ac', 'noise', 'tranin', 'tran'].filter(k => ps[k] && (ps[k].x || []).length > 1);
      box.innerHTML = `<div style="margin-bottom:8px"><b style="color:var(${res.all_pass ? '--good' : '--bad'})">${res.all_pass ? '✓ All targets pass' : '✗ Not all targets pass'}</b> <span class="muted">· ${esc(res.when || '')}${res.seconds ? ' · ' + res.seconds + ' s' : ''} · corner ${esc((res.conditions || {}).corner || 'tt')}, ${esc((res.conditions || {}).temp ?? 27)} °C, ${esc((res.conditions || {}).vdd ?? '')} V</span></div>
        ${(res.warnings || []).map(w => `<div class="warnbox" style="margin:4px 0">${esc(w)}</div>`).join('')}
        <table class="small" style="width:100%;max-width:640px;border-collapse:collapse" id="caTable"><tbody>${rows}</tbody></table>
        ${order.length ? `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:10px;margin-top:12px">${order.map(k => `<canvas data-plot="${k}" style="width:100%;height:230px;display:block"></canvas>`).join('')}</div>` : (res.plots ? '' : '<div class="note">The curves are shown after a run in this session.</div>')}
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px"><button id="caReport">Download the report</button><button id="caNetDl">Download the netlist</button></div>
        ${res.logs ? `<details style="margin-top:8px"><summary class="muted small">Simulator output</summary><pre class="small" style="white-space:pre-wrap;max-height:260px;overflow:auto">${esc(Object.entries(res.logs).map(([t, l]) => `=== ${TESTS[t] || t} ===\n${l}`).join('\n\n'))}</pre></details>` : ''}`;
      const c = res.conditions || cond();
      plots = order.map(k => { const cv = box.querySelector(`[data-plot="${k}"]`), p = Object.assign({}, ps[k], k === 'ac' || k === 'noise' ? { bands: [c.f1, c.f2] } : {}); drawPlot(cv, p); cv.onmousemove = e => drawPlot(cv, p, e.offsetX); cv.onmouseleave = () => drawPlot(cv, p); return [cv, p]; });
    }
    const download = (name, text, type) => { const u = URL.createObjectURL(new Blob([text], { type: type || 'text/plain' })), l = document.createElement('a'); l.href = u; l.download = name; l.click(); setTimeout(() => URL.revokeObjectURL(u), 2000); };
    async function run() {
      if (busy) return null;
      a.netlist = $('#caCode').value; save();
      const c = check(a.netlist); if (c.problems.length) { P.toast(c.problems[0], 6000); return null; }
      busy = true; drawRes(); drawDesign(); $('#caRunNote').textContent = 'Simulating…';
      try {
        const r = await api('analog', { netlist: a.netlist, conditions: cond(), targets: a.targets, tests: a.tests });
        r.when = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        res = r; a.last = { rows: r.rows, missing: r.missing, warnings: r.warnings, all_pass: r.all_pass, seconds: r.seconds, when: r.when, conditions: r.conditions, failed: r.failed, mismatch_used: r.mismatch_used }; save();
        $('#caRunNote').textContent = `Done in ${r.seconds} s.`;
        return r;
      } catch (e) { $('#caRunNote').textContent = e.message; P.toast(e.message, 7000); if (e.offline) await host.refresh(); drawSetup(); throw e; }
      finally { busy = false; drawRes(); drawDesign(); }
    }

    function drawChat() {
      const box = $('#caChat'); if (!box) return;
      $('#caChatModel').textContent = aiReady() ? '· ' + ((AI.currentModel() || {}).label || '') : '';
      const rows = (a.chat || []).map(m => m.role === 'tool'
        ? `<details style="margin:4px 0"><summary class="muted">${esc(String(m.text).split('\n')[0].slice(0, 110))}</summary><pre style="white-space:pre-wrap;margin:4px 0;max-height:160px;overflow:auto">${esc(m.text)}</pre></details>`
        : `<div style="margin:6px 0;${m.role === 'user' ? 'text-align:right' : ''}"><span style="display:inline-block;text-align:left;max-width:92%;padding:6px 9px;border-radius:8px;white-space:pre-wrap;background:var(${m.role === 'user' ? '--accent' : '--panel2'});color:${m.role === 'user' ? '#fff' : 'inherit'}">${esc(m.text)}${m.note ? `<br><span style="opacity:.75">${esc(m.note)}</span>` : ''}</span></div>`).join('');
      box.innerHTML = (rows || `<div class="muted">${aiReady() ? 'Tell the assistant what the circuit should do, or ask it to meet the targets. It writes the netlist, changes transistor and capacitor sizes, runs the tests and explains the trade-offs.' : 'Connect an AI model first: 🔑 AI keys in the top bar of the app (your own key, or a model on this PC). Then describe the circuit here.'}</div>`)
        + (chatBusy ? `<div class="muted" style="margin:6px 0">${esc(chatNote || 'Thinking…')}</div>` : '');
      box.scrollTop = box.scrollHeight;
      $('#caSend').disabled = !!chatBusy; $('#caStop').classList.toggle('hidden', !chatBusy);
    }
    const say = (role, text, note) => { a.chat = (a.chat || []).concat([{ role, text: String(text).slice(0, 9000), note }]).slice(-40); save(); drawChat(); };
    async function chatSend(text) {
      if (chatBusy || !String(text || '').trim()) return;
      if (!aiReady()) { P.toast('Connect an AI model first: 🔑 AI keys in the top bar.', 6000); return; }
      a.netlist = $('#caCode').value;
      const ctl = chatBusy = new AbortController(); chatNote = 'Thinking…';
      say('user', text.trim());
      try {
        for (let round = 0; round < 10; round++) {
          if (ctl.signal.aborted) break;
          chatNote = 'Thinking…'; drawChat();
          const st = host.status(), ready = !!(st && st.ready && st.analog);
          const prompt = chatContext(a, { ready }) + (res ? '\n\nLAST ' + resultText(res) : '') + '\n\nCONVERSATION SO FAR:\n' + transcript(a.chat) + '\n\nAnswer now in the required form.';
          const r = parseReply(await AI.complete(AI_SYSTEM, prompt, { maxTokens: 12000, signal: ctl.signal, timeoutMs: 300000 }));
          const notes = [];
          if (r.netlist != null) { a.netlist = r.netlist; if (r.name) a.name = /\.\w+$/.test(r.name) ? r.name : r.name + '.sp'; notes.push('wrote ' + a.name); }
          const known = params(a.netlist), changed = [], unknown = [];
          for (const [k, v] of Object.entries(r.params)) { if (k in known) { if (known[k] !== String(v).toLowerCase()) changed.push(`${k} ${known[k]} → ${v}`); a.netlist = setParam(a.netlist, k, v); } else unknown.push(k); }
          if (changed.length) notes.push(changed.join(', '));
          if (Object.keys(r.set).length) { a.cond = Object.assign({}, a.cond, r.set); notes.push('conditions: ' + Object.entries(r.set).map(([k, v]) => `${k}=${v}`).join(', ')); }
          $('#caCode').value = a.netlist; save(); drawDesign(); drawCond();
          say('assistant', r.say || (notes.length ? 'Done.' : '(no answer)'), notes.join(' · '));
          if (unknown.length) { say('tool', 'THE TOOL DID NOT CHANGE: ' + unknown.join(', ') + ' (no such .param in the netlist). Parameters: ' + Object.keys(known).join(', ')); }
          if (r.next === 'ask' || !$('#caAuto').checked) break;
          if (!ready) { say('tool', 'The analog tools are not set up on this PC yet. Press the set-up button above; then say "go on".'); break; }
          const c = check(a.netlist); if (c.problems.length) { say('tool', 'THE TOOL REFUSED TO RUN: ' + c.problems.join(' ')); continue; }
          chatNote = 'Simulating…'; drawChat();
          let out; try { out = await run(); } catch (e) { say('tool', 'THE SIMULATION DID NOT RUN: ' + e.message); continue; }
          if (out) say('tool', resultText(out));
        }
      } catch (e) { if (!ctl.signal.aborted) say('tool', 'Stopped: ' + (typeof AI !== 'undefined' && AI.friendlyError ? AI.friendlyError(e) || e.message : e.message)); else say('tool', 'Stopped.'); }
      chatBusy = null; chatNote = ''; drawChat();
    }

    // ---------- events ----------
    $('#caCode').value = a.netlist;
    $('#caCode').addEventListener('input', () => { a.netlist = $('#caCode').value; clearTimeout(typing); typing = setTimeout(() => { save(); drawDesign(); }, 600); });
    $('#caCode').addEventListener('keydown', e => { if (e.key === 'Tab') { e.preventDefault(); const t = e.target, s = t.selectionStart; t.setRangeText('  ', s, t.selectionEnd, 'end'); t.dispatchEvent(new Event('input')); } });
    $('#caSample').addEventListener('change', e => {
      const v = e.target.value; e.target.value = ''; if (!v) return;
      if ((a.netlist || '').trim() && a.netlist !== ECG_DRAFT && !confirm('Replace the netlist that is here now?')) return;
      a.netlist = v === 'empty' ? '* my amplifier\n.param w_in=10u l_in=1u\n\n.subckt amp inp inn out vdd vss vref ibias\n\n.ends\n' : v === 'sized' ? Object.entries(SIZED).reduce((t, [k, x]) => setParam(t, k, x), ECG_DRAFT) : ECG_DRAFT;
      a.name = v === 'empty' ? 'amp.sp' : 'ecg_amp.sp'; res = null; a.last = null; $('#caCode').value = a.netlist; save(); drawDesign(); drawRes();
    });
    side.addEventListener('change', e => {
      const t = e.target;
      if (t.dataset.param) { a.netlist = setParam($('#caCode').value, t.dataset.param, t.value.trim() || '0'); $('#caCode').value = a.netlist; save(); drawDesign(); }
      else if (t.dataset.cond) { if (t.value === '' || !isFinite(+t.value)) { delete a.cond[t.dataset.cond]; t.value = COND[t.dataset.cond]; } else a.cond[t.dataset.cond] = +t.value; save(); }
      else if (t.id === 'caCorner') { a.cond.corner = t.value; save(); }
      else if (t.dataset.tmin || t.dataset.tmax) { const k = t.dataset.tmin || t.dataset.tmax, w = t.dataset.tmin ? 'min' : 'max'; a.targets = a.targets || {}; a.targets[k] = a.targets[k] || {}; if (t.value === '' || !isFinite(+t.value)) delete a.targets[k][w]; else a.targets[k][w] = +t.value; save(); }
      else if (t.dataset.test) { a.tests = [...side.querySelectorAll('[data-test]')].filter(i => i.checked).map(i => i.dataset.test); save(); }
    });
    $('#caRun').addEventListener('click', () => run().catch(() => { }));
    main.addEventListener('click', async e => {
      const id = e.target.id;
      if (id === 'caSetupBtn') { try { await api('analog_setup'); } catch (er) { P.toast(er.message, 7000); } await host.refresh(); drawSetup(); }
      else if (id === 'caRecheck') { await host.refresh(); drawSetup(); }
      else if (id === 'caReport') download((a.name || 'design').replace(/\.\w+$/, '') + '-report.md', report(a, res), 'text/markdown');
      else if (id === 'caNetDl') download(a.name || 'design.sp', $('#caCode').value);
      else if (id === 'caSend') { const t = $('#caAsk').value; $('#caAsk').value = ''; chatSend(t); }
      else if (id === 'caStop' && chatBusy) chatBusy.abort();
    });
    $('#caAsk').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#caSend').click(); } });
    $('#caAuto').addEventListener('change', e => { a.chatAuto = e.target.checked; save(); });
    const onResize = () => plots.forEach(([cv, p]) => drawPlot(cv, p));
    if (typeof window !== 'undefined') window.addEventListener('resize', onResize);

    drawSetup(); drawDesign(); drawCond(); drawRes(); drawChat();
    return { status: drawSetup, redraw: onResize, close() { closed = true; clearInterval(poll); clearTimeout(typing); if (chatBusy) chatBusy.abort(); if (typeof window !== 'undefined') window.removeEventListener('resize', onResize); a.netlist = $('#caCode') ? $('#caCode').value : a.netlist; save(); } };
  }

  return { mount, lines, subckts, params, setParam, check, parseReply, chatContext, resultText, transcript, report, drawPlot, fmtVal, targetText, AI_SYSTEM, ECG_DRAFT, SIZED, COND, TARGETS, TESTS, LABELS };
})();
if (typeof module !== 'undefined') module.exports = ChipAnalog;
