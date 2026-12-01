'use strict';
// Design Audit tab: finds questionable design choices — decoupling, trace width, pull-ups, connectors, power path,
// grounding, part stock / lifecycle, BOM cost, DFM — as Problem → explanation → recommended correction, with an
// optional one-click fix (a list of CircuitPilot tool calls run through Engine.exec, so every fix can be undone).
// Audit.check() is DOM-free (also used by the copilot tool audit_design); Audit.show()/hide() draw the tab.
const Audit = (() => {
  const isDom = typeof document !== 'undefined';
  const SEV = { error: 0, warn: 1, info: 2 };
  const CATS = ['Decoupling', 'Trace width', 'Pull-ups', 'Connectors', 'Power path', 'Grounding', 'Parts & lifecycle', 'BOM cost', 'DFM', 'Connections', 'AI review'];
  const nat = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true });
  const refOf = k => k.slice(0, k.lastIndexOf('.'));

  // ---------- helpers ----------
  // "100n", "100nF", "4.7uF", "4u7", "1µF", "10k", "4k7", "0R", "2.2M" → number (F / Ω)
  function val(s) {
    s = String(s || '').trim().replace(/µ|μ/g, 'u').replace(/\s+/g, '').replace(/(F|Ω|ohm|R)$/i, m => /^r$/i.test(m) ? 'R' : '');
    const m = /^(\d*\.?\d+)([pnumkKMR]?)(\d*)$/.exec(s); if (!m) return NaN;
    const mult = { p: 1e-12, n: 1e-9, u: 1e-6, m: 1e-3, k: 1e3, K: 1e3, M: 1e6, R: 1, '': 1 }[m[2]];
    return parseFloat(m[1] + (m[3] ? '.' + m[3] : '')) * mult;
  }
  const fmtF = f => f >= 1e-6 ? +(f * 1e6).toPrecision(3) + ' µF' : f >= 1e-9 ? +(f * 1e9).toPrecision(3) + ' nF' : +(f * 1e12).toPrecision(3) + ' pF';
  const libOf = c => (c.lcsc && Model.S.lib && Model.S.lib[c.lcsc]) || null;
  const descOf = c => { const l = libOf(c); return [c.value, l && l.name, l && l.mfr_part, l && l.package, c.footprint].filter(Boolean).join(' '); };
  const isCap = c => /^capacitor/.test(c.type) || (/^C\d+$/.test(c.ref) && /\d\s*[pnuµ]F?\b/i.test(c.value || ''));
  const isRes = c => c.type === 'resistor' || (/^R\d+$/.test(c.ref) && !isNaN(val(c.value)));
  const isConn = c => c.type === 'connector' || /^(J|CN|USB|P|X)\d+$/i.test(c.ref);
  const isModule = c => /module|xiao|wroom|wrover|esp32-c3-mini|esp32-s3-mini|pico|nano|feather|comm-smd|qt ?py|devkit/i.test(descOf(c));
  const isIC = c => !isConn(c) && (['ic', 'part', 'regulator', 'opamp'].includes(c.type) || (!!libOf(c) && Model.pinsWorld(c).length >= 5)) && !isCap(c) && !isRes(c);
  const SUPPLY_PIN = /^(VCC|VDD|AVDD|DVDD|VDDA|VDDIO|IOVDD|VDDQ|PVDD|VCCIO|VCCA|VCCB|VIN|VBAT|VS|V\+|3V3|5V|VBUS|VDD\d|VCC\d|VDDIO\d|VDD_\w+|VCC_\w+)$/i;
  const GND_PIN = /^(GND|VSS|AGND|DGND|PGND|GNDA|GNDD|VSSA|EP|EPAD|PAD|THERMAL|GND\d*|VSS\d*)$/i;
  const pinNet = (idx, p) => idx[p.key];
  const R = () => (typeof Pcb !== 'undefined' && Pcb.rules) ? Pcb.rules() : { traceWidth: 0.25, powerTraceWidth: 0.5, copperOz: 1, layers: 2 };
  const placedBoard = () => typeof Pcb !== 'undefined' && Model.S.board.w > 0 && Pcb.placed().length > 0;
  function partsOnNet(net) { return [...new Set((Model.S.nets[net] || []).map(refOf))].map(r => Model.comp(r)).filter(Boolean); }
  // the other net of a 2-pin part
  function otherNet(c, net, idx) { const ns = Model.pinsWorld(c).map(p => idx[p.key]); return ns.length === 2 ? (ns[0] === net ? ns[1] : ns[1] === net ? ns[0] : null) : null; }
  function bridges(net, test, idx, kind) { return partsOnNet(net).filter(c => kind(c) && test(otherNet(c, net, idx))); }
  const mostCommonFp = pred => { const n = {}; for (const c of Model.S.components) if (pred(c) && c.footprint) n[c.footprint] = (n[c.footprint] || 0) + 1; return Object.entries(n).sort((a, b) => b[1] - a[1])[0]?.[0] || '0603'; };
  const groundNets = () => Object.keys(Model.S.nets).filter(Model.isGround);
  const mainGnd = () => Model.S.nets.GND ? 'GND' : groundNets()[0] || 'GND';
  // the supply of an IC: the non-ground power net on its supply pins (else on any pin)
  function supplyOf(c, idx) {
    const ps = Model.pinsWorld(c), ns = ps.filter(p => SUPPLY_PIN.test(p.name)).map(p => idx[p.key]).filter(n => n && !Model.isGround(n));
    return ns[0] || ps.map(p => idx[p.key]).find(n => n && Model.isPower(n) && !Model.isGround(n)) || null;
  }
  function pickSupply(refs, idx) {
    const n = {}; for (const c of refs) { const s = supplyOf(c, idx); if (s) n[s] = (n[s] || 0) + 1; }
    return Object.entries(n).sort((a, b) => b[1] - a[1])[0]?.[0] || Object.keys(Model.S.nets).find(x => /3V3|3\.3V/i.test(x)) || Object.keys(Model.S.nets).find(x => Model.isPower(x) && !Model.isGround(x)) || '+3V3';
  }
  const near = c => ({ x: Math.round(((c.x || 0) + 60) / 10) * 10, y: Math.round(((c.y || 0) + 60) / 10) * 10, ...(c.sheet ? { sheet: c.sheet } : {}) });
  // a new part: its ref is chosen when the fix runs (so two fixes never pick the same one)
  const newPart = (prefix, spec, conns, at) => () => {
    const ref = Model.nextRef(prefix);
    const ops = [{ tool: 'add_components', input: { components: [Object.assign({ ref }, spec, at || {})] } },
      { tool: 'connect', input: { connections: conns(ref) } }];
    if (placedBoard()) ops.push({ tool: 'update_pcb_from_schematic', input: {} });
    return ops;
  };
  // IPC-2221 outer layer: current for a width (mm) and copper weight, 10 °C rise; and the width for a current
  const ipcAmps = (wmm, oz, dT = 10) => 0.048 * Math.pow(dT, 0.44) * Math.pow((wmm / 0.0254) * 1.378 * oz, 0.725);
  const ipcWidth = (A, oz, dT = 10) => Math.pow(A / (0.048 * Math.pow(dT, 0.44)), 1 / 0.725) / (1.378 * oz) * 0.0254;
  // expected current of a power net (A): the user's value, else a guess from the name
  function netCurrent(net) {
    const set = (Model.S.audit && Model.S.audit.currents) || {};
    if (set[net] != null && set[net] !== '') return +set[net];
    if (Model.isGround(net)) return null;
    if (/MOT|VM\b|12V|24V|48V/i.test(net)) return 1;
    if (/PWR|VBAT|VIN|VBUS|VSYS|5V/i.test(net)) return 0.5;
    if (Model.isPower(net)) return 0.3;
    return null;
  }

  const guessed = n => { const set = (Model.S.audit && Model.S.audit.currents) || {}; return set[n] == null || set[n] === ''; };
  // ---------- rule checks (fast, offline) ----------
  function check() {
    const S = Model.S, idx = Model.pinIndex(), out = [], comps = S.components, Rr = R(), placed = placedBoard();
    const add = f => out.push(Object.assign({ severity: 'warn', refs: [] }, f));
    if (!comps.length) return out;
    const caps = comps.filter(isCap), ics = comps.filter(isIC), gnd = mainGnd();
    const capFp = mostCommonFp(isCap), resFp = mostCommonFp(isRes);

    // --- decoupling ---
    for (const c of ics) {
      const pins = Model.pinsWorld(c), rails = new Map();
      for (const p of pins) { const n = idx[p.key]; if (n && !Model.isGround(n) && (SUPPLY_PIN.test(p.name) || Model.isPower(n)) && !/^(EN|CE|OUT|VOUT|SW|FB|BOOT)/i.test(p.name)) (rails.get(n) || rails.set(n, []).get(n)).push(p); }
      if (c.type === 'regulator' || /LDO|regulator|AMS1117|LM1117|XC6206|ME6211|AP2112|MCP1700|LP5907|TLV7/i.test(descOf(c))) continue;   // checked under power path
      const mod = isModule(c);
      for (const [n, ps] of rails) {
        const dc = caps.filter(k => { const o = otherNet(k, n, idx); return o && Model.isGround(o); });
        const pinsTxt = ps.map(p => p.name).join(', ');
        if (!dc.length) {
          add({ id: `decap:${c.ref}:${n}`, cat: 'Decoupling', severity: mod ? 'info' : 'warn', refs: [c.ref],
            title: `${c.ref} has no decoupling capacitor on ${n}`,
            why: `${c.ref} (${c.value || c.type}) takes power from ${n} on pin${ps.length > 1 ? 's' : ''} ${pinsTxt}, but no capacitor connects ${n} to ground. Fast current pulses then travel the whole supply path, causing noise, resets and EMI.${mod ? ' (It is a module — it usually has capacitors inside; a bulk capacitor at its supply pin still helps.)' : ''}`,
            fix: `Add a ${mod ? '10 µF' : '100 nF'} ceramic capacitor from ${n} to ${gnd}, placed right at ${c.ref} pin ${ps[0].name} (within ~2 mm, short via to ground).`,
            ops: newPart('C', { type: 'capacitor', value: mod ? '10u' : '100n', footprint: mod ? (capFp === '0402' ? '0603' : '0805') : capFp }, r => [{ net: n, pins: [r + '.1'] }, { net: gnd, pins: [r + '.2'] }], near(c)) });
          continue;
        }
        if (!mod && ps.length > dc.length + 1) add({ id: `decapn:${c.ref}:${n}`, cat: 'Decoupling', severity: 'info', refs: [c.ref, ...dc.map(k => k.ref)],
          title: `${c.ref}: ${ps.length} supply pins on ${n}, only ${dc.length} decoupling capacitor${dc.length > 1 ? 's' : ''}`,
          why: `Each supply pin of a digital IC wants its own small capacitor next to it; one capacitor for ${ps.length} pins leaves the far pins poorly decoupled.`,
          fix: `Add one 100 nF capacitor per supply pin (${pinsTxt}), each at its pin.`,
          ops: newPart('C', { type: 'capacitor', value: '100n', footprint: capFp }, r => [{ net: n, pins: [r + '.1'] }, { net: gnd, pins: [r + '.2'] }], near(c)) });
        // distance on the PCB
        if (placed && c.pcb && !mod) {
          const ipads = Pcb.padsOf(c, idx).filter(p => p.net === n);
          let best = Infinity, bestC = null;
          for (const k of dc) if (k.pcb) for (const q of Pcb.padsOf(k, idx).filter(p => p.net === n)) for (const p of ipads) { const d = Math.hypot(p.x - q.x, p.y - q.y); if (d < best) { best = d; bestC = k; } }
          if (bestC && best > 4) add({ id: `decapd:${c.ref}:${n}`, cat: 'Decoupling', refs: [c.ref, bestC.ref], severity: best > 8 ? 'warn' : 'info',
            title: `Decoupling capacitor ${bestC.ref} is ${best.toFixed(1)} mm from ${c.ref} (${n})`,
            why: `A decoupling capacitor only works when the loop pin → capacitor → ground is short. At ${best.toFixed(1)} mm the track inductance (~1 nH/mm) cancels much of its effect at high frequency.`,
            fix: `Move ${bestC.ref} next to ${c.ref} pin ${ps[0].name} (under 2–3 mm), then re-route ${n}.` });
        }
      }
    }

    // --- trace width (IPC-2221, outer layer, 10 °C rise) ---
    if (placed) {
      const oz = +Rr.copperOz || 1, byNet = {};
      for (const t of S.pcb.traces) if (t.net && (!byNet[t.net] || t.w < byNet[t.net])) byNet[t.net] = t.w;
      for (const [n, w] of Object.entries(byNet)) {
        const I = netCurrent(n); if (I == null) continue;
        const cap = ipcAmps(w, oz);
        if (cap < I) {
          const need = Math.ceil(ipcWidth(I, oz) / 0.05) * 0.05;
          add({ id: `tw:${n}`, cat: 'Trace width', severity: cap < I * 0.6 ? 'error' : 'warn', refs: [],
            title: `${n}: ${w} mm tracks carry ~${cap.toFixed(2)} A, the net needs ${I} A${guessed(n) ? ' (guessed — set it above)' : ''}`,
            why: `IPC-2221 (outer layer, ${oz} oz copper, 10 °C rise): a ${w} mm track carries about ${cap.toFixed(2)} A. ${n} is expected to carry ${I} A (set the expected currents at the top of this tab), so the track heats up and drops voltage.`,
            fix: `Use ${need.toFixed(2)} mm (or wider) for ${n} and re-route it, or pour copper for it.`,
            ops: [{ tool: 'set_design_rules', input: { net_widths: { [n]: +need.toFixed(2) } } }, { tool: 'route_pcb', input: { nets: [n] } }] });
        }
      }
    }

    // --- pull-ups: I2C, reset / enable, open-drain interrupts ---
    const resTo = (n, pred) => bridges(n, o => o && pred(o), idx, isRes);
    for (const n of Object.keys(S.nets)) {
      const keys = S.nets[n], pins = keys.map(k => ({ k, c: Model.comp(refOf(k)) })).filter(x => x.c).map(x => ({ c: x.c, p: Model.pinsWorld(x.c).find(p => p.key === x.k) })).filter(x => x.p);
      const i2c = /\b(I2C_)?(SDA|SCL)\d*\b/i.test(n) || pins.some(x => /^(I2C\d?_)?(SDA|SCL)\d*$/i.test(x.p.name));
      if (i2c && pins.length >= 2 && !resTo(n, o => Model.isPower(o) && !Model.isGround(o)).length) {
        const sup = pickSupply(pins.map(x => x.c), idx), mods = pins.some(x => isModule(x.c));
        add({ id: `pu:${n}`, cat: 'Pull-ups', severity: mods ? 'info' : 'warn', refs: pins.map(x => x.c.ref),
          title: `I²C line ${n} has no pull-up resistor`,
          why: `I²C outputs are open-drain: they only pull the line low. Without a pull-up to ${sup} the line never goes high and the bus does not work (unless a module or breakout on the bus already has pull-ups${mods ? ' — check its schematic' : ''}).`,
          fix: `Add 4.7 kΩ from ${n} to ${sup} (2.2 kΩ for 400 kHz with long wires; 10 kΩ for low power).`,
          ops: newPart('R', { type: 'resistor', value: '4.7k', footprint: resFp }, r => [{ net: n, pins: [r + '.1'] }, { net: sup, pins: [r + '.2'] }], near(pins[0].c)) });
      }
      const od = pins.filter(x => /^(INT|IRQ|ALERT|ALRT|DRDY|nINT|INT\d|OD)$/i.test(x.p.name) && isIC(x.c));
      if (od.length && !resTo(n, o => Model.isPower(o) && !Model.isGround(o)).length && pins.length >= 2) add({ id: `pui:${n}`, cat: 'Pull-ups', severity: 'info', refs: od.map(x => x.c.ref),
        title: `${od[0].c.ref}.${od[0].p.name} (${n}) may need a pull-up`,
        why: `Interrupt / alert outputs are often open-drain. If ${od[0].c.ref}'s datasheet says so, the line floats without a pull-up (or the MCU's internal pull-up must be enabled in firmware).`,
        fix: `Check the datasheet; if open-drain, add 10 kΩ to the supply or enable the MCU's internal pull-up.` });
    }
    for (const c of ics) for (const p of Model.pinsWorld(c)) {
      if (!/^(N?RST|N?RESET|RESET_?N|MCLR|EN|CHIP_EN|CE|nRESET|XRES)$/i.test(p.name) || isModule(c)) continue;
      if (!idx[p.key]) {
        const sup = supplyOf(c, idx) || pickSupply([c], idx), isEn = /EN|CE/i.test(p.name);
        add({ id: `rst:${p.key}`, cat: 'Pull-ups', severity: 'warn', refs: [c.ref],
          title: `${c.ref} pin ${p.name} is floating`,
          why: `${p.name} decides whether ${c.ref} runs. Left open it can pick up noise and ${isEn ? 'turn the chip on and off at random' : 'reset the chip at random'} (some chips have an internal pull-up — check the datasheet).`,
          fix: `Tie ${p.name} to ${sup} with a 10 kΩ pull-up${/RST|RESET|MCLR|XRES/i.test(p.name) ? ' and add 100 nF to ground for a clean power-on reset' : ''}.`,
          ops: newPart('R', { type: 'resistor', value: '10k', footprint: resFp }, r => [{ net: sup, pins: [r + '.1'] }, { net: `${c.ref}_${p.name.toUpperCase()}`, pins: [r + '.2', p.key] }], near(c)) });
      }
    }

    // --- connectors ---
    for (const c of comps.filter(isConn)) {
      const pins = Model.pinsWorld(c), open = pins.filter(p => !idx[p.key] && !/^(NC|N\.C\.|DNC|SHIELD|MH\d*|MP\d*)$/i.test(p.name));
      if (open.length && open.length < pins.length) add({ id: `cn:${c.ref}`, cat: 'Connectors', severity: 'warn', refs: [c.ref],
        title: `${c.ref}: ${open.length} pin${open.length > 1 ? 's' : ''} not connected (${open.slice(0, 6).map(p => p.name || p.num).join(', ')}${open.length > 6 ? ' …' : ''})`,
        why: `Connector pins that are drawn but connected to nothing are usually a forgotten wire. If they are really unused, mark them so (name NC) so the next reviewer knows.`,
        fix: `Connect them, or rename them NC if unused.` });
      const names = pins.map(p => p.name.toUpperCase());
      if (names.some(n => /^CC1$|^CC2$/.test(n))) for (const p of pins.filter(p => /^CC[12]$/i.test(p.name))) {
        const n = idx[p.key], rd = n && bridges(n, o => o && Model.isGround(o), idx, isRes).filter(r => Math.abs(val(r.value) - 5100) < 300);
        if (!n || !rd.length) add({ id: `cc:${p.key}`, cat: 'Connectors', severity: 'error', refs: [c.ref],
          title: `USB-C ${c.ref}.${p.name} has no 5.1 kΩ pull-down`,
          why: `A USB-C device (sink) must pull CC1 and CC2 to ground with separate 5.1 kΩ resistors. Without them a USB-C charger or a C-to-C cable gives no 5 V at all (only old A-to-C cables work).`,
          fix: `Add 5.1 kΩ from ${p.name} to ${gnd} — one resistor per CC pin, never shared.`,
          ops: newPart('R', { type: 'resistor', value: '5.1k', footprint: resFp }, r => [{ net: n || `${c.ref}_${p.name}`, pins: n ? [r + '.1'] : [r + '.1', p.key] }, { net: gnd, pins: [r + '.2'] }], near(c)) });
      }
      const vbus = pins.map(p => idx[p.key]).find(n => n && /VBUS/i.test(n));
      if (vbus && /USB/i.test(descOf(c) + c.ref) && !partsOnNet(vbus).some(k => /TVS|ESD|SMAJ|SMBJ|PESD|USBLC|SRV05|TPD/i.test(descOf(k)) || ['zener'].includes(k.type)))
        add({ id: `esd:${c.ref}`, cat: 'Connectors', severity: 'info', refs: [c.ref], title: `${c.ref}: no ESD / surge protection on ${vbus}`,
          why: 'USB connectors are touched and hot-plugged; ESD and cable surges reach the board here first.',
          fix: `Add a TVS diode on ${vbus} (e.g. SMAJ5.0A) and an ESD array on D+/D− (e.g. USBLC6-2SC6) next to the connector.` });
      if (placed && c.pcb) {
        const b = Pcb.fpBox(c), d = Math.min(b[0], b[1], S.board.w - b[2], S.board.h - b[3]);
        if (d > 3 && /USB|JACK|DC|SD|RJ|TERMINAL|SCREW|XT\d|JST|PH|XH/i.test(descOf(c))) add({ id: `ce:${c.ref}`, cat: 'Connectors', severity: 'warn', refs: [c.ref],
          title: `${c.ref} sits ${d.toFixed(1)} mm inside the board edge`,
          why: 'A plug-in connector away from the edge is hard to reach and the enclosure opening gets awkward; USB / jack sockets must be flush with the edge.',
          fix: `Move ${c.ref} to the nearest board edge (place_footprint with edge), then re-route.`,
          ops: [{ tool: 'place_footprint', input: { ref: c.ref, edge: [['left', b[0]], ['top', b[1]], ['right', S.board.w - b[2]], ['bottom', S.board.h - b[3]]].sort((a, q) => a[1] - q[1])[0][0] } }, { tool: 'route_pcb', input: {} }] });
      }
      // power input without protection
      const pwr = pins.map(p => idx[p.key]).filter(n => n && Model.isPower(n) && !Model.isGround(n) && /VIN|VBAT|BAT|VBUS|12V|24V|VCC|5V|PWR/i.test(n));
      for (const n of [...new Set(pwr)]) if (!partsOnNet(n).some(k => ['diode', 'schottky', 'fuse', 'pmos'].includes(k.type) || /fuse|ptc|polyfuse|MOSFET|ideal diode|LM66|SS\d4|1N58|B5819/i.test(descOf(k))))
        add({ id: `rp:${c.ref}:${n}`, cat: 'Power path', severity: 'info', refs: [c.ref], title: `Power input ${n} at ${c.ref} has no reverse-polarity or over-current protection`,
          why: 'A reversed or shorted supply at the connector reaches every part directly. A series Schottky / P-MOSFET and a PTC fuse at the input cost cents and save the board.',
          fix: `Add a P-MOSFET (or Schottky) reverse-polarity stage and a resettable fuse right after ${c.ref} on ${n}.` });
    }

    // --- power path: regulators, LEDs, rails without a source ---
    for (const c of comps.filter(c => c.type === 'regulator' || /LDO|regulator|AMS1117|LM1117|XC6206|ME6211|AP2112|MCP1700|LP5907|TLV7|buck|boost|MP1584|TPS6/i.test(descOf(c)))) {
      const ps = Model.pinsWorld(c);
      for (const [re, what, min] of [[/^(VIN|IN|VI|INPUT)$/i, 'input', 1e-6], [/^(VOUT|OUT|VO|OUTPUT)$/i, 'output', 1e-6]]) {
        const p = ps.find(q => re.test(q.name)); const n = p && idx[p.key]; if (!n) continue;
        const tot = caps.filter(k => { const o = otherNet(k, n, idx); return o && Model.isGround(o); }).reduce((s, k) => s + (val(k.value) || 0), 0);
        if (tot < min) add({ id: `reg:${c.ref}:${what}`, cat: 'Power path', severity: 'warn', refs: [c.ref],
          title: `${c.ref} ${what} (${n}) has ${tot ? 'only ' + fmtF(tot) : 'no capacitor'}`,
          why: `Linear and switching regulators need capacitors at the ${what} to be stable (most LDOs ≥ 1 µF; AMS1117 needs 10 µF on the output). Without them the output can oscillate or sag on load steps.`,
          fix: `Add ${what === 'output' ? '10 µF' : '1–10 µF'} ceramic from ${n} to ${gnd}, close to the ${what} pin.`,
          ops: newPart('C', { type: 'capacitor', value: '10u', footprint: capFp === '0402' ? '0603' : capFp === '0603' ? '0805' : capFp }, r => [{ net: n, pins: [r + '.1'] }, { net: gnd, pins: [r + '.2'] }], near(c)) });
      }
      const en = ps.find(q => /^(EN|CE|ON|SHDN|nSHDN|EN\/UVLO)$/i.test(q.name));
      if (en && !idx[en.key]) {
        const vin = ps.find(q => /^(VIN|IN|VI)$/i.test(q.name)), vn = vin && idx[vin.key];
        add({ id: `en:${en.key}`, cat: 'Power path', severity: 'error', refs: [c.ref], title: `${c.ref} enable pin ${en.name} is not connected`,
          why: `A floating enable pin leaves the regulator off or switching on and off at random.`,
          fix: vn ? `Tie ${en.name} to ${vn} (always on) or to an MCU pin with a pull-up.` : `Connect ${en.name} to the input supply.`,
          ops: vn ? [{ tool: 'connect', input: { connections: [{ net: vn, pins: [en.key] }] } }] : undefined });
      }
    }
    for (const c of comps.filter(c => c.type === 'led')) {
      const ps = Model.pinsWorld(c), ns = ps.map(p => idx[p.key]);
      if (ns.some(n => !n)) continue;
      const hasR = ns.some(n => partsOnNet(n).some(k => k !== c && (isRes(k) || /driver|WS28|SK68|APA102|TLC59/i.test(descOf(k)))));
      if (!hasR) {
        const a = ps.find(p => /^A|\+|ANODE/i.test(p.name)) || ps[0], an = idx[a.key];
        add({ id: `led:${c.ref}`, cat: 'Power path', severity: 'error', refs: [c.ref], title: `LED ${c.ref} has no current-limiting resistor`,
          why: `An LED is a diode: straight across a supply or a GPIO its current is limited only by the source, so it burns out (or overloads the pin).`,
          fix: `Put a resistor in series (e.g. 1 kΩ at 3.3 V ≈ 1–2 mA, 330 Ω for brighter) between ${an} and the anode.`,
          ops: () => { const r = Model.nextRef('R'); return [{ tool: 'disconnect', input: { pins: [a.key] } }, { tool: 'add_components', input: { components: [Object.assign({ ref: r, type: 'resistor', value: '1k', footprint: resFp }, near(c))] } }, { tool: 'connect', input: { connections: [{ net: an, pins: [r + '.1'] }, { net: `${c.ref}_A`, pins: [r + '.2', a.key] }] } }].concat(placedBoard() ? [{ tool: 'update_pcb_from_schematic', input: {} }] : []); } });
      }
    }
    for (const n of Object.keys(S.nets).filter(n => Model.isPower(n) && !Model.isGround(n))) {
      const ps = S.nets[n].map(k => ({ c: Model.comp(refOf(k)), name: (Model.comp(refOf(k)) && (Model.pinsWorld(Model.comp(refOf(k))).find(p => p.key === k) || {}).name) || '' })).filter(x => x.c);
      const source = ps.some(x => isConn(x.c) || x.c.type === 'regulator' || /battery|bat|cell|holder|regulator|LDO|buck|boost|charger|TP4056|MCP738|BQ2/i.test(descOf(x.c)) || /^(VOUT|OUT|VO|3V3|3V3_OUT|5V|VBUS|VSYS|BAT|VBAT|SW)$/i.test(x.name) && isModule(x.c) || /^(VOUT|OUT|VO)$/i.test(x.name));
      if (!source && ps.length) add({ id: `src:${n}`, cat: 'Power path', severity: 'warn', refs: ps.slice(0, 6).map(x => x.c.ref),
        title: `Nothing seems to supply ${n}`,
        why: `${n} has ${ps.length} pin${ps.length > 1 ? 's' : ''} but no connector, battery, regulator output or module supply pin on it. If it is fed from another board through a connector, ignore this.`,
        fix: `Connect ${n} to its source (regulator output, battery, connector).` });
    }

    // --- grounding ---
    const gn = groundNets();
    if (gn.length > 1) for (const g of gn.filter(x => x !== gnd)) {
      const tie = partsOnNet(g).some(k => otherNet(k, g, idx) === gnd);
      if (!tie) add({ id: `gt:${g}`, cat: 'Grounding', severity: 'warn', refs: [], title: `${g} and ${gnd} are separate nets with nothing joining them`,
        why: `Split grounds must still meet at exactly one point (usually under the ADC or at the supply). Unjoined, ${g} floats and analog readings are wrong.`,
        fix: `Join ${g} to ${gnd} at one point with a 0 Ω resistor or a ferrite bead (or rename it to ${gnd}).`,
        ops: newPart('R', { type: 'resistor', value: '0R', footprint: resFp }, r => [{ net: g, pins: [r + '.1'] }, { net: gnd, pins: [r + '.2'] }]) });
    }
    for (const c of ics) for (const p of Model.pinsWorld(c)) if (GND_PIN.test(p.name) && !idx[p.key] && !(isModule(c) && /^(EP|EPAD|PAD|THERMAL)$/i.test(p.name)))
      add({ id: `gp:${p.key}`, cat: 'Grounding', severity: /^(EP|EPAD|PAD|THERMAL)$/i.test(p.name) ? 'warn' : 'error', refs: [c.ref], title: `${c.ref} ground pin ${p.name} is not connected`,
        why: /^(EP|EPAD|PAD|THERMAL)$/i.test(p.name) ? `The exposed pad is usually ground and the main heat path; most datasheets require it soldered to ground.` : `A ground pin left open means the chip has no (or a poor) return path.`,
        fix: `Connect ${p.key} to ${gnd}.`, ops: [{ tool: 'connect', input: { connections: [{ net: gnd, pins: [p.key] }] } }] });
    if (placed && S.nets[gnd]) {
      const pours = (S.pcb.pours || []).filter(p => p.net === gnd);
      if (!pours.length) add({ id: 'gpour', cat: 'Grounding', severity: 'info', refs: [], title: `No ${gnd} copper pour`,
        why: 'A ground pour (ideally a solid plane on one layer) gives every part a short return path, lowers noise and EMI, and saves routing.',
        fix: `Add a ${gnd} pour on ${+Rr.layers >= 2 ? 'both layers' : 'the board'} and stitch it with vias.`,
        ops: [{ tool: 'add_copper_pour', input: { net: gnd, layer: +Rr.layers >= 2 ? 'both' : 'bottom' } }] });
      try { const st = Pcb.status(); if (st.unrouted.includes(gnd) && pours.length) add({ id: 'gisl', cat: 'Grounding', severity: 'error', refs: [], title: `${gnd} is not fully connected`,
        why: 'Some ground pads are cut off from the pour (islands): those parts have no ground at all.',
        fix: 'Join every cut-off ground pad to the other layer’s pour with a via.', ops: [{ tool: 'connect_pads_to_pour', input: { net: gnd } }] }); } catch (e) { }
    }

    // --- parts (offline) ---
    const noL = comps.filter(c => !Model.lcscOf(c) && !isConn(c) && Lib.footprint && Lib.footprint(c.footprint));
    if (noL.length) add({ id: 'nolcsc', cat: 'Parts & lifecycle', severity: 'info', refs: noL.map(c => c.ref).slice(0, 30),
      title: `${noL.length} part${noL.length > 1 ? 's have' : ' has'} no LCSC / manufacturer part number`,
      why: 'Without an orderable part number the assembler cannot buy the part and the BOM cannot be priced or checked for stock.',
      fix: 'Give every built-in part a real JLCPCB part (same footprint and pinout).', ops: [{ tool: 'use_database_parts', input: {} }] });
    const pv = {}; for (const c of comps.filter(isRes)) { const v = val(c.value); if (v > 0) (pv[v] = pv[v] || []).push(c.ref); }
    const vs = Object.keys(pv).map(Number).sort((a, b) => a - b), close = [];
    for (let i = 1; i < vs.length; i++) if (vs[i] / vs[i - 1] < 1.1) close.push([vs[i - 1], vs[i]]);
    if (close.length) add({ id: 'cons', cat: 'BOM cost', severity: 'info', refs: close.flatMap(([a, b]) => [...pv[a], ...pv[b]]),
      title: `Resistor values that could be merged: ${close.map(([a, b]) => `${a >= 1000 ? a / 1000 + 'k' : a} / ${b >= 1000 ? b / 1000 + 'k' : b}`).join(', ')}`,
      why: 'Every distinct part is a separate BOM line (and at JLCPCB an extra reel / feeder). Values within 10 % of each other are often interchangeable (pull-ups, LED resistors).',
      fix: 'Where the exact value does not matter, use one value for both.' });

    // --- DFM ---
    if (typeof Pcb !== 'undefined' && S.board.w > 0) {
      let d = null; try { d = Pcb.drc(); } catch (e) { }
      const groups = {};
      for (const v of (d && d.violations) || []) (groups[v.type] = groups[v.type] || []).push(v);
      for (const [t, vs] of Object.entries(groups)) {
        const err = vs.some(v => v.severity === 'error');
        const opsFor = t === 'unrouted' ? [{ tool: 'route_pcb', input: {} }] : t === 'unplaced' ? [{ tool: 'update_pcb_from_schematic', input: {} }] : undefined;
        add({ id: `drc:${t}`, cat: 'DFM', severity: err ? 'error' : 'warn', refs: [],
          title: `Design-rule check: ${vs.length} × ${t}`,
          why: vs.slice(0, 4).map(v => v.msg).join(' · ') + (vs.length > 4 ? ` · … and ${vs.length - 4} more` : ''),
          fix: t === 'unrouted' ? 'Run the router again (or move the parts around the failed nets).' : t === 'unplaced' ? 'Update the PCB from the schematic.' : 'Open the PCB tab → DRC to see each one and fix it.', ops: opsFor });
      }
      if (placed) {
        const bot = Pcb.placed().filter(c => Pcb.isBottom(c));
        if (bot.length && bot.length < 4) add({ id: 'bot', cat: 'DFM', severity: 'info', refs: bot.map(c => c.ref), title: `Only ${bot.length} part${bot.length > 1 ? 's' : ''} on the bottom side`,
          why: 'Assembly on both sides costs a second setup (at JLCPCB about double the assembly fee). Moving a few parts to the top often removes it.',
          fix: `Move ${bot.map(c => c.ref).join(', ')} to the top if there is room.` });
        if (!(S.pcb.holes || []).length && S.board.w * S.board.h > 1500) add({ id: 'holes', cat: 'DFM', severity: 'info', refs: [], title: 'No mounting holes',
          why: 'A board this size usually needs screws to hold it in its enclosure.', fix: 'Add 4 × M3 mounting holes at the corners (then re-route).', ops: [{ tool: 'add_mounting_holes', input: {} }, { tool: 'route_pcb', input: {} }] });
      }
    }

    // --- connections (ERC) ---
    const erc = Model.erc().filter(i => i.level === 'error');
    if (erc.length) add({ id: 'erc', cat: 'Connections', severity: 'error', refs: [], title: `${erc.length} electrical-rule error${erc.length > 1 ? 's' : ''}`,
      why: erc.slice(0, 5).map(i => i.msg).join(' · ') + (erc.length > 5 ? ' · …' : ''), fix: 'Open the Schematic tab → ERC and fix each one (a net with one pin is usually a missing wire).' });

    const ign = new Set((S.audit && S.audit.ignored) || []);
    for (const f of out) f.ignored = ign.has(f.id);
    return out.sort((a, b) => (a.ignored - b.ignored) || SEV[a.severity] - SEV[b.severity] || CATS.indexOf(a.cat) - CATS.indexOf(b.cat));
  }

  // ---------- online: stock, Basic / Extended, price ----------
  async function online() {
    const codes = [...new Set(Model.S.components.map(c => Model.lcscOf(c)).filter(Boolean))];
    if (!codes.length) return [];
    const rows = await Engine.exec('jlcpcb_parts', { codes: codes.slice(0, 50) });
    const out = [], byCode = {}; for (const c of Model.S.components) { const k = Model.lcscOf(c); if (k) (byCode[k] = byCode[k] || []).push(c.ref); }
    const ext = [];
    let total = 0;
    for (const r of rows || []) {
      const refs = byCode[r.code] || [], qty = refs.length, stock = +r.stock;
      if (r.library === 'Extended') ext.push(r);
      const p1 = /\$([\d.]+)/.exec((r.price || [])[0] || ''); if (p1) total += +p1[1] * qty;
      if (!isNaN(stock) && stock <= 0) out.push({ id: `stock:${r.code}`, cat: 'Parts & lifecycle', severity: 'error', refs, title: `${r.part || r.code} (${r.code}) is out of stock`,
        why: `JLCPCB / LCSC has none of ${r.code} in stock now, so assembly cannot start (or the part may be discontinued).`, fix: `Choose a replacement with the same footprint (search_parts "${r.part || r.code}").` });
      else if (!isNaN(stock) && stock < 100 * qty) out.push({ id: `lowstock:${r.code}`, cat: 'Parts & lifecycle', severity: 'warn', refs, title: `${r.part || r.code} (${r.code}): only ${stock} in stock`,
        why: `Low stock often means the part is being phased out or will be gone before you order a batch.`, fix: 'Pick a second source now, or order soon.' });
    }
    if (ext.length) out.push({ id: 'ext', cat: 'BOM cost', severity: 'info', refs: ext.flatMap(r => byCode[r.code] || []),
      title: `${ext.length} Extended part${ext.length > 1 ? 's' : ''} at JLCPCB assembly (~$${(ext.length * 3).toFixed(0)} setup fees per order)`,
      why: `Extended parts cost a feeder-loading fee (about $3 each per order): ${ext.map(r => `${r.part || r.code} (${r.code})`).join(', ')}. Basic parts have no fee.`,
      fix: 'For passives and common chips, pick a Basic part with the same footprint (⇄ JLCPCB parts).', ops: [{ tool: 'match_jlcpcb_parts', input: {} }] });
    if (total > 0) out.push({ id: 'cost', cat: 'BOM cost', severity: 'info', refs: [], title: `Parts cost ≈ $${total.toFixed(2)} per board (single-unit prices)`,
      why: `Top parts: ${(rows || []).map(r => { const p = /\$([\d.]+)/.exec((r.price || [])[0] || ''); return [r, p ? +p[1] * (byCode[r.code] || []).length : 0]; }).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([r, v]) => `${r.part || r.code} $${v.toFixed(2)}`).join(', ')}.`,
      fix: 'Volume prices are lower; check the most expensive lines for cheaper equivalents.' });
    return out;
  }

  // ---------- AI review ----------
  const AI_TOOLS = ['add_components', 'connect', 'disconnect', 'update_component', 'remove_components', 'rename_net', 'set_design_rules', 'add_copper_pour', 'add_mounting_holes', 'place_footprint', 'route_pcb', 'update_pcb_from_schematic'];
  function designBrief() {
    const S = Model.S, idx = Model.pinIndex();
    const comps = S.components.map(c => { const l = libOf(c); return `${c.ref} ${c.type} "${c.value || ''}"${l ? ` [${[l.manufacturer, l.mfr_part || l.name, l.package].filter(x => x && x !== 'None').join(' ')}]` : ''} ${c.footprint || ''}${c.pcb ? ` pcb(${(+c.pcb.x).toFixed(1)},${(+c.pcb.y).toFixed(1)}${Pcb.isBottom(c) ? ',bottom' : ''})` : ''} pins: ${Model.pinsWorld(c).map(p => `${p.num}:${p.name}${idx[p.key] ? '=' + idx[p.key] : ''}`).join(' ')}`; });
    let pcb = 'no PCB yet';
    if (S.board.w > 0) { const r = R(); let st = {}; try { st = Pcb.status(); } catch (e) { } pcb = `board ${S.board.w}×${S.board.h} mm, ${r.layers} layers, ${r.copperOz || 1} oz, track ${r.traceWidth} mm, power ${r.powerTraceWidth} mm, clearance ${r.clearance} mm; routed ${st.routed}/${st.nets} nets, ${st.vias} vias; pours: ${(S.pcb.pours || []).map(p => p.net + '/' + p.layer).join(', ') || 'none'}; narrowest track per net: ${Object.entries(S.pcb.traces.reduce((m, t) => (t.net && (!m[t.net] || t.w < m[t.net]) && (m[t.net] = t.w), m), {})).map(([n, w]) => n + ' ' + w).join(', ')}`; }
    return `PROJECT: ${S.name}\nCOMPONENTS:\n${comps.join('\n')}\nPCB: ${pcb}`;
  }
  async function ai(found, signal) {
    if (typeof AI === 'undefined' || !AI.modelReady()) throw new Error('Connect an AI model first (🔑 Connect AI above the chat).');
    const schemas = Engine.TOOLS.filter(t => AI_TOOLS.includes(t.name)).map(t => `${t.name}: ${JSON.stringify(t.input_schema.properties)}`).join('\n').slice(0, 9000);
    const sys = 'You are a senior hardware design reviewer (schematic + PCB). You find real, specific problems and give concrete corrections. Answer with JSON only.';
    const txt = `Review this electronics design like an experienced engineer doing a design review before manufacturing.
Look for: decoupling and bulk capacitance, trace widths vs current, missing pull-ups/pull-downs, wrong or risky connector pinouts, power path (input protection, regulator choice, dropout, thermal dissipation P=(Vin-Vout)·I, battery charging, inrush), grounding, wrong pin usage (e.g. strapping/boot pins, input-only pins, ADC2 with Wi-Fi on ESP32), missing ESD, crystals load caps, voltage level mismatches between parts, component lifecycle (obsolete/NRND parts you know of), BOM cost, DFM.
Do NOT repeat these problems, they are already reported: ${found.map(f => f.title).join(' | ') || 'none'}.
${designBrief().slice(0, 60000)}

Reply with JSON: {"findings":[{"severity":"error|warn|info","category":"one of ${CATS.slice(0, -1).join(', ')}","title":"short problem","explanation":"why it is a problem, with numbers","fix":"the recommended correction","refs":["U1"],"ops":[{"tool":"<tool>","input":{…}}]}]}
Max 12 findings, only real ones (none is fine). "ops" is optional: CircuitPilot tool calls that apply the fix exactly (new refs must not clash with existing ones; pins are "REF.PIN"). Allowed tools and their inputs:
${schemas}${typeof AI !== 'undefined' && /qwen|qwq|deepseek-r/i.test(AI.settings.model) ? '\n/no_think' : ''}`;
    const r = await AI.complete(sys, txt, { json: true, maxTokens: 8000, signal, timeoutMs: 300000 });
    const m = String(r || '').replace(/<think>[\s\S]*?<\/think>/g, '').match(/\{[\s\S]*\}/);
    let j; try { j = JSON.parse(m[0]); } catch (e) { throw new Error('The AI answer was not valid JSON — try again or use a larger model.'); }
    const refs = new Set(Model.S.components.map(c => c.ref));
    return (j.findings || []).slice(0, 15).filter(f => f && f.title).map((f, i) => ({
      id: 'ai:' + String(f.title).toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 60), cat: 'AI review', aiCat: CATS.includes(f.category) ? f.category : '',
      severity: SEV[f.severity] != null ? f.severity : 'info', title: String(f.title), why: String(f.explanation || ''), fix: String(f.fix || ''),
      refs: (Array.isArray(f.refs) ? f.refs : []).map(String).filter(r => refs.has(r)),
      ops: Array.isArray(f.ops) && f.ops.length && f.ops.every(o => o && AI_TOOLS.includes(o.tool) && o.input && typeof o.input === 'object') ? f.ops.map(o => ({ tool: o.tool, input: o.input })) : undefined, ai: true,
    }));
  }

  // ---------- apply a fix ----------
  async function apply(f) {
    let ops = typeof f.ops === 'function' ? f.ops() : f.ops;
    if (!ops || !ops.length) throw new Error('This finding has no automatic fix');
    // AI fixes name their new parts (R16, C28 …): a name already in the design gets the next free one, everywhere in the fix
    if (f.ai) {
      ops = JSON.parse(JSON.stringify(ops));
      const map = {}, taken = new Set(Model.S.components.map(c => c.ref));
      for (const o of ops) if (o.tool === 'add_components') for (const c of (o.input.components || [])) if (c.ref && taken.has(c.ref)) {
        const pre = (/^[A-Z]+/i.exec(c.ref) || ['X'])[0]; let n = 1; while (taken.has(pre + n)) n++;
        map[c.ref] = pre + n; c.ref = pre + n; taken.add(c.ref);
      } else if (c.ref) taken.add(c.ref);
      const re = s => typeof s === 'string' ? s.replace(/^([A-Za-z]+\d+)(?=\.|$)/, m => map[m] || m) : s;
      if (Object.keys(map).length) for (const o of ops) if (o.tool !== 'add_components') o.input = JSON.parse(JSON.stringify(o.input), (k, v) => typeof v === 'string' ? re(v) : v);
    }
    const log = [], mark = Model.undoMark ? Model.undoMark() : null;
    try {
      for (const o of ops) {
        const r = await Engine.exec(o.tool, o.input, 'agent');
        log.push(`${o.tool}: ${typeof r === 'string' ? r : JSON.stringify(r).slice(0, 160)}`);
      }
    } finally { if (mark != null) Model.squashUndo(mark); }   // the whole fix is one Ctrl+Z
    return log;
  }
  const opsText = f => { try { const o = typeof f.ops === 'function' ? f.ops() : f.ops; return (o || []).map(x => `${x.tool} ${JSON.stringify(x.input)}`).join('\n'); } catch (e) { return ''; } };

  // ---------- the tab ----------
  let el = null, active = false, found = [], extra = [], aiFound = [], filter = 'all', busy = '', ctl = null, stale = true;
  const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const toast = (m, ms) => { try { App.toast(m, ms); } catch (e) { } };
  function css() {
    if (!isDom || document.getElementById('auditCss')) return;
    const s = document.createElement('style'); s.id = 'auditCss';
    s.textContent = `#auditView{position:absolute;inset:0;overflow:auto;background:var(--bg);color:var(--text);padding:16px}
#auditView .au-wrap{max-width:980px;margin:0 auto;display:flex;flex-direction:column;gap:12px}
#auditView .au-head{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
#auditView .au-head h2{margin:0 8px 0 0;font-size:18px}
#auditView .chip{display:inline-flex;gap:4px;align-items:center;padding:2px 9px;border-radius:999px;border:1px solid var(--line);background:var(--panel2);font-size:12px;cursor:pointer;color:var(--text)}
#auditView .chip.on{border-color:var(--accent);background:var(--on-bg,var(--panel))}
#auditView .sev-error{color:var(--bad)}#auditView .sev-warn{color:var(--warn)}#auditView .sev-info{color:var(--accent)}
#auditView .au-card{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:12px 14px;display:flex;flex-direction:column;gap:6px}
#auditView .au-card.ign{opacity:.5}
#auditView .au-card .t{font-weight:600;display:flex;gap:8px;align-items:baseline}
#auditView .au-card .lbl{font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);margin-right:6px}
#auditView .au-card .row{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
#auditView .au-card pre{margin:0;white-space:pre-wrap;font-size:11px;background:var(--panel2);border:1px solid var(--line);border-radius:6px;padding:6px 8px;max-height:140px;overflow:auto}
#auditView .au-cat{font-size:11px;padding:1px 7px;border-radius:6px;background:var(--panel2);border:1px solid var(--line);color:var(--muted);font-weight:400}
#auditView .au-cur{display:flex;flex-wrap:wrap;gap:6px 14px;font-size:12px}#auditView .au-cur input{width:64px}
#auditView .au-empty{padding:30px;text-align:center;color:var(--muted)}
#auditView .ref{cursor:pointer;color:var(--ref,var(--accent));text-decoration:underline dotted}`;
    document.head.appendChild(s);
  }
  function run() { try { found = check(); } catch (e) { found = []; toast('Audit failed: ' + e.message, 6000); console.error(e); } stale = false; }
  const all = () => { const ids = new Set(); return [...found, ...extra, ...aiFound].filter(f => !ids.has(f.id) && ids.add(f.id)); };
  function render() {
    if (!el || !active) return;
    if (stale) run();
    const S = Model.S, list = all(), ign = new Set((S.audit && S.audit.ignored) || []);
    list.forEach(f => f.ignored = ign.has(f.id));
    const shown = list.filter(f => filter === 'all' ? !f.ignored : filter === 'ignored' ? f.ignored : (f.cat === filter || f.aiCat === filter) && !f.ignored).sort((a, b) => SEV[a.severity] - SEV[b.severity]);
    const n = s => list.filter(f => f.severity === s && !f.ignored).length;
    const cats = [...new Set(list.map(f => f.cat))];
    const powerNets = Object.keys(S.nets).filter(x => Model.isPower(x) && !Model.isGround(x)).sort(nat);
    const cur = (S.audit && S.audit.currents) || {};
    el.innerHTML = `<div class="au-wrap">
      <div class="au-head"><h2>🔎 Design audit</h2>
        <span class="sev-error">● ${n('error')} problems</span><span class="sev-warn">● ${n('warn')} warnings</span><span class="sev-info">● ${n('info')} suggestions</span>
        <span style="flex:1"></span>
        <button data-a="run" title="Run every rule check again (offline, instant)">↻ Check again</button>
        <button data-a="online" ${busy ? 'disabled' : ''} title="Live JLCPCB / LCSC data: stock, Basic / Extended, price">${busy === 'online' ? '⏳ Checking parts…' : '📦 Check parts online'}</button>
        <button data-a="ai" class="primary" ${busy && busy !== 'ai' ? 'disabled' : ''} title="The AI model reviews the whole design (schematic + PCB) like an engineer and suggests fixes">${busy === 'ai' ? '■ Stop AI review' : '✨ AI review'}</button>
        <button data-a="fixall" title="Apply every automatic fix of the problems and warnings shown (each can be undone with Ctrl+Z)">⚡ Apply all fixes</button>
      </div>
      ${powerNets.length ? `<details class="au-card"><summary class="small"><b>Expected currents</b> <span class="muted">(used for the trace-width check; empty = a guess from the net name)</span></summary><div class="au-cur">${powerNets.map(p => `<label>${esc(p)} <input type="number" step="0.1" min="0" data-cur="${esc(p)}" value="${cur[p] != null ? esc(cur[p]) : ''}" placeholder="${netCurrent(p) ?? ''}"> A</label>`).join('')}</div></details>` : ''}
      <div class="au-head"><span class="chip ${filter === 'all' ? 'on' : ''}" data-f="all">All</span>${cats.map(c => `<span class="chip ${filter === c ? 'on' : ''}" data-f="${esc(c)}">${esc(c)} ${list.filter(f => f.cat === c && !f.ignored).length}</span>`).join('')}${list.some(f => f.ignored) ? `<span class="chip ${filter === 'ignored' ? 'on' : ''}" data-f="ignored">Ignored ${list.filter(f => f.ignored).length}</span>` : ''}</div>
      ${!S.components.length ? '<div class="au-empty">No design yet — add parts or ask the copilot to design a circuit, then audit it here.</div>'
        : !shown.length ? `<div class="au-empty">${filter === 'all' ? '✓ No problems found by the rule checks. Try ✨ AI review for a deeper look, and 📦 Check parts online for stock and cost.' : 'Nothing here.'}</div>`
        : shown.map(f => card(f, list.indexOf(f))).join('')}
      <div class="small muted">The rule checks are heuristics and the AI review can be wrong: read each finding before applying its fix. Every fix is a normal edit (Ctrl+Z undoes it).</div>
    </div>`;
  }
  const refLinks = refs => refs.map(r => `<span class="ref" data-ref="${esc(r)}">${esc(r)}</span>`).join(' ');
  function card(f, i) {
    const has = f.ops && (typeof f.ops === 'function' || f.ops.length);
    return `<div class="au-card ${f.ignored ? 'ign' : ''}">
      <div class="t"><span class="sev-${f.severity}">${f.severity === 'error' ? '⛔' : f.severity === 'warn' ? '⚠' : 'ℹ'}</span><span>${esc(f.title)}</span><span class="au-cat">${esc(f.ai ? 'AI' + (f.aiCat ? ' · ' + f.aiCat : '') : f.cat)}</span></div>
      ${f.why ? `<div><span class="lbl">Why</span>${esc(f.why)}</div>` : ''}
      ${f.fix ? `<div><span class="lbl">Fix</span>${esc(f.fix)}</div>` : ''}
      ${f.refs && f.refs.length ? `<div class="small"><span class="lbl">Parts</span>${refLinks(f.refs)}</div>` : ''}
      <div class="row">${has ? `<button data-i="${i}" data-a="apply" class="primary small">⚡ Apply fix</button><button data-i="${i}" data-a="peek" class="small">What it does</button>` : ''}
        <button data-i="${i}" data-a="ign" class="small">${f.ignored ? 'Un-ignore' : 'Ignore'}</button><button data-i="${i}" data-a="ask" class="small" title="Ask the copilot about this finding">💬 Ask the copilot</button></div>
      <pre class="hidden" data-peek="${i}"></pre>
    </div>`;
  }
  async function onClick(e) {
    const t = e.target.closest('[data-a],[data-f],[data-ref]'); if (!t) return;
    if (t.dataset.f) { filter = t.dataset.f; render(); return; }
    if (t.dataset.ref) { const refs = [t.dataset.ref], c = Model.comp(refs[0]); if (!c) return; if (c.pcb && Model.S.board.w > 0) { PcbView.setSelection(refs); App.showView('pcb'); } else { Sch.ui.sel = refs[0]; Sch.ui.multi = new Set(refs); App.showView('sch'); } return; }
    const a = t.dataset.a, list = all(), f = list[+t.dataset.i];
    if (a === 'run') { extra = []; stale = true; render(); toast('Audit updated'); return; }
    if (a === 'online') { busy = 'online'; render(); try { extra = await online(); toast(extra.length ? `${extra.length} parts finding${extra.length > 1 ? 's' : ''}` : '✓ Every part is in stock'); } catch (err) { toast('Online parts check: ' + err.message, 7000); } busy = ''; render(); return; }
    if (a === 'ai') {
      if (busy === 'ai') { ctl && ctl.abort(); return; }
      busy = 'ai'; ctl = new AbortController(); render();
      try { aiFound = await ai([...found, ...extra], ctl.signal); toast(aiFound.length ? `✨ The AI found ${aiFound.length} more point${aiFound.length > 1 ? 's' : ''}` : '✨ The AI found nothing more'); filter = 'all'; }
      catch (err) { if (err.name !== 'AbortError') toast('AI review: ' + err.message, 8000); }
      busy = ''; ctl = null; render(); return;
    }
    if (a === 'fixall') {
      const todo = list.filter(x => !x.ignored && x.severity !== 'info' && x.ops && !x.ai && !/^(drc:|tw:)/.test(x.id));
      if (!todo.length) { toast('No automatic fixes for the problems shown'); return; }
      let ok = 0; for (const x of todo) { try { await apply(x); ok++; } catch (err) { toast(`${x.title}: ${err.message}`, 6000); } }
      stale = true; render(); toast(`⚡ Applied ${ok} fix${ok === 1 ? '' : 'es'} — re-checked`); return;
    }
    if (!f) return;
    if (a === 'peek') { const p = el.querySelector(`[data-peek="${t.dataset.i}"]`); p.textContent = 'Runs these CircuitPilot tools:\n' + opsText(f); p.classList.toggle('hidden'); return; }
    if (a === 'ign') { Model.mutate(() => { const au = Model.S.audit = Model.S.audit || {}; const s = new Set(au.ignored || []); s.has(f.id) ? s.delete(f.id) : s.add(f.id); au.ignored = [...s]; }, 'audit'); render(); return; }
    if (a === 'ask') { const p = document.getElementById('prompt'); if (p) { p.value = `Design audit finding — ${f.title}\nWhy: ${f.why}\nSuggested fix: ${f.fix}\nIs this right for my design? If yes, fix it.`; p.focus(); } return; }
    if (a === 'apply') {
      t.disabled = true; t.textContent = '⏳ Applying…';
      try { const log = await apply(f); aiFound = aiFound.filter(x => x !== f); stale = true; render(); toast('⚡ Fixed: ' + f.title + (log.length ? ` (${log.length} step${log.length > 1 ? 's' : ''})` : ''), 5000); }
      catch (err) { t.disabled = false; t.textContent = '⚡ Apply fix'; toast('Fix failed: ' + err.message, 8000); }
    }
  }
  function onInput(e) {
    const i = e.target.closest('[data-cur]'); if (!i) return;
    Model.mutate(() => { const au = Model.S.audit = Model.S.audit || {}; au.currents = Object.assign({}, au.currents); if (i.value === '') delete au.currents[i.dataset.cur]; else au.currents[i.dataset.cur] = +i.value; }, 'audit');
    stale = true; clearTimeout(onInput.t); onInput.t = setTimeout(render, 400);
  }
  function show() {
    css(); active = true;
    if (!el) { el = document.getElementById('auditView'); el.addEventListener('click', onClick); el.addEventListener('change', onInput); }
    stale = true; render();
  }
  function hide() { active = false; }
  if (isDom && typeof Model !== 'undefined') Model.subscribe(k => { stale = true; if (active && k !== 'move' && k !== 'audit') { clearTimeout(show.t); show.t = setTimeout(render, 300); } });

  // for the copilot tool: findings as plain data
  function report(o = {}) {
    const fs = check().filter(f => !f.ignored && (!o.category || f.cat === o.category));
    return { summary: `${fs.filter(f => f.severity === 'error').length} problems, ${fs.filter(f => f.severity === 'warn').length} warnings, ${fs.filter(f => f.severity === 'info').length} suggestions`,
      findings: fs.map(f => ({ id: f.id, severity: f.severity, category: f.cat, problem: f.title, why: f.why, fix: f.fix, refs: f.refs, auto_fix: !!f.ops })) };
  }
  async function fixById(id) { const f = check().find(x => x.id === id); if (!f) throw new Error('No finding with id ' + id + ' (run audit_design again)'); return apply(f); }

  return { check, online, ai, apply, report, fixById, show, hide, val, ipcAmps, ipcWidth };
})();
