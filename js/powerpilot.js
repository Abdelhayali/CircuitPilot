'use strict';
// PowerPilot: battery life and where the power goes.
//
// What it does
//   1. Lists every part of the open design that draws current (consumers): ICs from a built-in table of typical
//      figures, LEDs from their series resistor, resistor chains from a supply rail to ground from their value.
//   2. The device is in one of three states: Sleep, Active (sampling) or Radio (transmitting). Every part has one
//      current per state; the user sets the share of time of each state.
//   3. Supply path: battery → regulator → parts. Per rail the regulator is an LDO or a switching regulator.
//   4. Measure tab: live current from a USB current meter (Web Serial), which can replace the table estimate.
//
// How the estimate is computed (all in PowerPilot.estimate, no DOM)
//   battery current of a part in a state:
//     direct or LDO rail:   I                           (an LDO passes the load current through)
//     switching rail:       I × Vout / (efficiency × Vbattery)
//   plus the quiescent current of every regulator, in every state.
//   I(state)  = sum over parts;   I(average) = Σ share(state) × I(state)
//   life [h]  = capacity [mAh] × usable share / (I(average) [mA] + self-discharge [mA])
//               self-discharge [mA] = capacity × percent per year / 100 / 8760 h
//   energy per day [mWh] = I(average) [mA] × 24 h × Vbattery
// Regulators are taken as fed straight from the battery (no chains of regulators). Pull-ups to a signal are not
// counted. All table figures are typical values: the user checks them against the datasheet and edits them.
const PowerPilot = (() => {
  const u = 1e-6, m = 1e-3, n = 1e-9;
  const STATES = [['sleep', 'Sleep'], ['active', 'Active (sampling)'], ['radio', 'Radio (transmitting)']];

  // ---------- built-in typical currents (amps). Always shown as "typical, check the datasheet" ----------
  // re, what, role, sleep, active, radio, extra { off: shutdown current, module: has its own regulator, note }
  // Sensors that stay on until the firmware shuts them down have sleep = active and "off" = their shutdown current.
  const PARTS = [
    [/xiao.{0,16}(nrf52840|ble)|nrf52840.{0,16}xiao/i, 'XIAO nRF52840 module', 'mcu', 5 * u, 4 * m, 8 * m, { module: true, note: 'Whole module with its regulator. Sleep is deep sleep.' }],
    [/nrf528(40|33|32)/i, 'nRF52 MCU + radio', 'mcu', 3 * u, 4 * m, 8 * m, { note: 'Sleep with the RTC running. Radio is transmit at 0 dBm with the DC/DC converter.' }],
    [/esp32-?c3/i, 'ESP32-C3 MCU + radio', 'mcu', 5 * u, 20 * m, 300 * m, { note: 'Sleep is deep sleep of the chip alone. Radio is Wi-Fi transmit. Receive is about 90 mA. A dev board draws much more in sleep.' }],
    [/esp32-?s3/i, 'ESP32-S3 MCU + radio', 'mcu', 8 * u, 40 * m, 300 * m, { note: 'Sleep is deep sleep of the chip alone. Radio is Wi-Fi transmit. Receive is about 90 mA. A dev board draws much more in sleep.' }],
    [/esp32|esp-?wroom/i, 'ESP32 MCU + radio', 'mcu', 10 * u, 40 * m, 200 * m, { note: 'Sleep is deep sleep of the chip alone. Radio is Wi-Fi transmit. Receive is about 100 mA. A dev board draws much more in sleep.' }],
    [/rp2040/i, 'RP2040 MCU', 'mcu', 180 * u, 25 * m, 25 * m, { note: 'Sleep is dormant mode. No radio.' }],
    [/\bpico\b/i, 'Raspberry Pi Pico board', 'mcu', 0.8 * m, 25 * m, 25 * m, { module: true, note: 'Whole board. Sleep is dormant mode. A Pico W draws more with the radio on.' }],
    [/atmega328/i, 'ATmega328P MCU', 'mcu', 4 * u, 5 * m, 5 * m, { note: 'Power-down with the watchdog on. Active at 8 MHz. An Arduino board draws more (regulator, LED).' }],
    [/stm32f1\d\d/i, 'STM32F1 MCU', 'mcu', 20 * u, 30 * m, 30 * m, { note: 'Sleep is Stop mode. Active at 72 MHz.' }],
    [/stm32l0/i, 'STM32L0 MCU', 'mcu', 1 * u, 5 * m, 5 * m, { note: 'Sleep is Stop mode with the RTC. Active at 32 MHz.' }],
    [/stm32g0/i, 'STM32G0 MCU', 'mcu', 5 * u, 6 * m, 6 * m, { note: 'Sleep is Stop mode. Active at 64 MHz.' }],
    [/max3010[12]/i, 'MAX30102 pulse sensor', 'sensor', 1.2 * m, 1.2 * m, 1.2 * m, { off: 0.7 * u, note: 'Depends a lot on the LED current setting.' }],
    [/ad8232/i, 'AD8232 ECG front end', 'sensor', 170 * u, 170 * u, 170 * u, { off: 0.04 * u }],
    [/ads129[12]/i, 'ADS1292 ECG front end', 'sensor', 250 * u, 250 * u, 250 * u, { off: 1 * u }],
    [/bmd101/i, 'BMD101 ECG chip', 'sensor', 1 * m, 1 * m, 1 * m, {}],
    [/mpu-?60[05]0/i, 'MPU6050 motion sensor', 'sensor', 3.8 * m, 3.8 * m, 3.8 * m, { off: 5 * u }],
    [/bm[ep]280/i, 'BME280 sensor', 'sensor', 0.1 * u, 0.5 * m, 0.5 * m, { lowSleep: true, note: 'Sleeps by itself between forced measurements.' }],
    [/lis3dh/i, 'LIS3DH accelerometer', 'sensor', 0.5 * u, 11 * u, 11 * u, { lowSleep: true, note: 'Sleep is power-down. Active is 50 Hz. If it must wake the device, it stays at about 2 to 11 µA.' }],
    [/ina219/i, 'INA219 current sensor', 'sensor', 0.7 * m, 0.7 * m, 0.7 * m, { off: 6 * u }],
    [/ltc6905/i, 'LTC6905 oscillator', 'osc', 7 * m, 7 * m, 7 * m, { note: 'Depends on the frequency and the load: about 5 to 15 mA.' }],
    [/ltc6906/i, 'LTC6906 oscillator', 'osc', 20 * u, 20 * u, 20 * u, { note: 'Depends on the frequency: about 12 µA at 100 kHz.' }],
    [/tp4056/i, 'TP4056 charger', 'charger', 2 * u, 2 * u, 2 * u, { note: 'Current taken from the battery when USB is not connected.' }],
    [/mcp7383[12]/i, 'MCP73831 charger', 'charger', 0.2 * u, 0.2 * u, 0.2 * u, { note: 'Current taken from the battery when USB is not connected.' }],
    [/lmv?358/i, 'LM358 op-amp (2 amplifiers)', 'opamp', 0.5 * m, 0.5 * m, 0.5 * m, {}],
    [/lm324/i, 'LM324 op-amp (4 amplifiers)', 'opamp', 0.7 * m, 0.7 * m, 0.7 * m, {}],
    [/tl07[12]|tl08[12]/i, 'TL07x op-amp', 'opamp', 1.4 * m, 1.4 * m, 1.4 * m, { note: 'Per amplifier.' }],
    [/ne5532/i, 'NE5532 op-amp', 'opamp', 8 * m, 8 * m, 8 * m, {}],
    [/mcp600[124]/i, 'MCP600x op-amp', 'opamp', 100 * u, 100 * u, 100 * u, { note: 'Per amplifier.' }],
    [/lmv321/i, 'LMV321 op-amp', 'opamp', 130 * u, 130 * u, 130 * u, {}],
    [/opa333|opa2333/i, 'OPA333 op-amp', 'opamp', 17 * u, 17 * u, 17 * u, { note: 'Per amplifier.' }],
    [/ina333/i, 'INA333 instrumentation amplifier', 'opamp', 50 * u, 50 * u, 50 * u, {}],
  ];
  const OPAMP_DEFAULT = 1 * m;   // op-amps go from 1 µA to 10 mA: this is only a placeholder
  // regulators: re, what, quiescent current, type
  const REGS = [
    [/ams1117|lm1117|ld1117/i, '1117 LDO regulator', 5 * m, 'ldo'],
    [/ap2112/i, 'AP2112 LDO regulator', 55 * u, 'ldo'],
    [/mcp170[0-3]/i, 'MCP1700 LDO regulator', 1.6 * u, 'ldo'],
    [/xc6206/i, 'XC6206 LDO regulator', 1 * u, 'ldo'],
    [/rt9013/i, 'RT9013 LDO regulator', 25 * u, 'ldo'],
    [/me6211/i, 'ME6211 LDO regulator', 40 * u, 'ldo'],
    [/tps7a02/i, 'TPS7A02 LDO regulator', 25 * n, 'ldo'],
    [/ht73\d\d/i, 'HT73xx LDO regulator', 4 * u, 'ldo'],
    [/\b(lm|l|mc|ua)?78[lm]?(05|33|06|08|09|12|15)\b/i, '78xx regulator', 5 * m, 'ldo'],
  ];
  const SWITCHER = /buck|boost|step[- ]?(up|down)|dc[-\/ ]?dc|switching|tps6[0-3]\d|tlv62|mt3608|mp1584|lm2596|sx1308/i;
  const REG_TEXT = /\b(ldo|regulator|low[- ]dropout)\b/i;
  const PASSIVE_TYPES = new Set(['resistor', 'capacitor', 'capacitor_polarized', 'inductor', 'potentiometer', 'fuse', 'crystal', 'diode', 'schottky', 'zener', 'npn', 'pnp', 'nmos', 'pmos', 'connector', 'switch', 'battery']);
  const PASSIVE_TEXT = /\b(connector|header|socket|receptacle|jst|switch|button|crystal|resonator|antenna|holder|mosfet|transistor|diode|tvs|esd|ferrite|bead|capacitor|resistor|inductor|fuse|test ?point|mounting|electrode)\b/i;
  const PASSIVE_REF = /^(J|P|CN|SW|S|Y|X|Q|D|C|R|L|F|FB|TP|BT|H|MH|ANT|E)\d/i;

  const BATTERIES = [
    { id: 'cr2032', name: 'CR2032 coin cell', capacity: 225, volts: 3.0, sd: 1, coin: true },
    { id: 'cr2450', name: 'CR2450 coin cell', capacity: 600, volts: 3.0, sd: 1, coin: true },
    { id: 'lipo40', name: 'LiPo 40 mAh', capacity: 40, volts: 3.7, sd: 25 },
    { id: 'lipo100', name: 'LiPo 100 mAh', capacity: 100, volts: 3.7, sd: 25 },
    { id: 'lipo150', name: 'LiPo 150 mAh', capacity: 150, volts: 3.7, sd: 25 },
    { id: 'lipo250', name: 'LiPo 250 mAh', capacity: 250, volts: 3.7, sd: 25 },
    { id: 'lipo500', name: 'LiPo 500 mAh', capacity: 500, volts: 3.7, sd: 25 },
    { id: 'lipo1000', name: 'LiPo 1000 mAh', capacity: 1000, volts: 3.7, sd: 25 },
    { id: 'aaa2', name: '2 × AAA alkaline', capacity: 1000, volts: 3.0, sd: 3 },
    { id: 'aa2', name: '2 × AA alkaline', capacity: 2500, volts: 3.0, sd: 3 },
    { id: '18650', name: '18650 Li-ion', capacity: 2600, volts: 3.7, sd: 25 },
  ];

  // ---------- numbers ----------
  const MULT = { f: 1e-15, p: 1e-12, n: 1e-9, u: 1e-6, 'µ': 1e-6, 'μ': 1e-6, m: 1e-3, R: 1, r: 1, k: 1e3, K: 1e3, M: 1e6, G: 1e9 };
  function parseVal(v) {                                   // '4.7k' → 4700, '2k2' → 2200 (same rules as Pilots.parseValue)
    const s = String(v == null ? '' : v).trim().replace(/,/g, '.').replace(/\s+/g, '').replace(/(ohms?|Ω|F|H|V|A|Hz|W)$/i, '');
    let x = /^([\d.]+)([fpnuµμmRrkKMG])(\d+)$/.exec(s);
    if (x) return parseFloat(x[1] + '.' + x[3]) * MULT[x[2]];
    x = /^([-+]?[\d.]+(?:e[-+]?\d+)?)([fpnuµμmRrkKMG]?)$/.exec(s);
    return x ? parseFloat(x[1]) * (x[2] ? MULT[x[2]] : 1) : NaN;
  }
  const sig = (x, d = 3) => String(+x.toPrecision(d));
  // amps → '6.3 mA' ('' when there is no value)
  function fmtI(a) {
    if (a == null || !isFinite(a)) return '';
    const x = Math.abs(a);
    if (x === 0) return '0';
    return x < 0.9995e-6 ? sig(a / 1e-9) + ' nA' : x < 0.9995e-3 ? sig(a / 1e-6) + ' µA' : x < 0.9995 ? sig(a / 1e-3) + ' mA' : sig(a) + ' A';
  }
  // '6.3 mA', '5u', '20 nA', '0.5' (a number without a unit is mA) → amps; '' → null; not a number → NaN
  function parseI(t) {
    const s = String(t == null ? '' : t).trim().replace(/,/g, '.');
    if (!s || s === '–' || s === '-') return null;
    const x = /^([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)\s*(n|u|µ|μ|m)?\s*(a?)$/i.exec(s);
    if (!x) return NaN;
    const v = Math.abs(parseFloat(x[1])), p = (x[2] || '').toLowerCase();
    return v * (p === 'n' ? 1e-9 : p === 'm' ? 1e-3 : p ? 1e-6 : x[3] ? 1 : 1e-3);
  }
  const fmtR = r => !isFinite(r) ? '?' : r >= 1e6 ? sig(r / 1e6) + ' MΩ' : r >= 1e3 ? sig(r / 1e3) + ' kΩ' : sig(r) + ' Ω';
  const isGnd = x => /^(GND|AGND|DGND|PGND|GNDA|GNDD|VSS|0V)$/i.test(x || '');
  const isPwr = x => !!x && (isGnd(x) || /^[+-]?\d+(\.\d+)?V\d*$/i.test(x) || /^\+/.test(x) || /^(VCC|VDD|VEE|VBAT|VBUS|VIN|VSYS|VMOT|AVCC|AVDD|DVDD|V\+|V-|3V3|5V)$/i.test(x));     // a reference (VREF) is not a supply: a divider that makes it is counted as a chain to ground
  function railVolts(name) {                               // '+3V3' → 3.3, '5V' → 5, 'VBAT' → null
    const s = String(name || '').toUpperCase().replace(/^\+/, '');
    let x = /^(\d+)V(\d+)$/.exec(s); if (x) return parseFloat(x[1] + '.' + x[2]);
    x = /^(-?\d+(?:\.\d+)?)V$/.exec(s); if (x) return parseFloat(x[1]);
    return null;
  }
  function voltsFromName(t) {                              // 'AMS1117-3.3' → 3.3, 'LM7805' → 5, 'HT7333' → 3.3
    let x = /[-_ ](\d)\.(\d)\s*V?\b/i.exec(t); if (x) return parseFloat(x[1] + '.' + x[2]);
    x = /\b(\d)V(\d)\b/i.exec(t); if (x) return parseFloat(x[1] + '.' + x[2]);
    x = /-(\d)(\d)\b/.exec(t); if (x) return parseFloat(x[1] + '.' + x[2]);
    x = /78[LM]?(\d\d)\b/i.exec(t); if (x) return +x[1];
    x = /HT73(\d)(\d)/i.exec(t); if (x) return parseFloat(x[1] + '.' + x[2]);
    return null;
  }

  // ---------- the parts that draw current ----------
  // design: { components, nets, lib }; pins(c) → [{ num, name }]; partText(c) → text to recognise the part by.
  // Returns rows { ref, kind: 'ic' | 'led' | 'divider' | 'charger' | 'regulator', what, rail, sleep, active, radio, note, source }
  // (currents in amps, null = not known). A regulator row has { rail: its output net, regType, iq, eff, vout } instead.
  function consumers(design, pins, partText, opts = {}) {
    const comps = (design && design.components) || [], nets = (design && design.nets) || {}, lib = (design && design.lib) || {};
    const vbat = opts.vbat > 0 ? opts.vbat : 3.7;
    const idx = {}; for (const [net, keys] of Object.entries(nets)) for (const k of keys || []) idx[k] = net;
    const byRef = {}; for (const c of comps) if (c && c.ref) byRef[c.ref] = c;
    const refOf = k => k.slice(0, k.lastIndexOf('.'));
    const pinsOf = c => { try { return (pins(c) || []).map(p => ({ num: String(p.num), name: String(p.name == null ? p.num : p.name), net: idx[c.ref + '.' + p.num] })); } catch (e) { return []; } };
    const text = c => { try { return String(partText(c) || ''); } catch (e) { return String(c.value || ''); } };
    const isRes = c => !!c && (c.type === 'resistor' || (c.type === 'part' && /^R\d/i.test(c.ref || '') && pinsOf(c).length === 2));
    const resVal = c => { let v = parseVal(c.value); if (!isFinite(v) && c.type === 'part' && lib[c.lcsc]) v = parseVal(lib[c.lcsc].value); return v; };
    const out = [], regs = [], used = new Set();

    // pass 1: regulators (their output voltage is needed for the LEDs and dividers)
    const kindOf = {};
    for (const c of comps) {
      if (!c || !c.ref || c.type === 'led' || PASSIVE_TYPES.has(c.type)) continue;   // passives are never matched by text
      const t = text(c), reg = REGS.find(r => r[0].test(t)), tab = reg ? null : PARTS.find(p => p[0].test(t));
      if (reg || (!tab && (c.type === 'regulator' || (c.type === 'part' && !PASSIVE_REF.test(c.ref) && (REG_TEXT.test(t) || SWITCHER.test(t)))))) {
        const ps = pinsOf(c), inn = ps.find(p => p.net && /^(V?_?IN\d?|VI|INPUT|VCC|VDD|VBAT)$/i.test(p.name));
        const o = ps.find(p => p.net && /^(V?_?OUT\d?|VO|OUTPUT)$/i.test(p.name)) || ps.find(p => p.net && isPwr(p.net) && !isGnd(p.net) && (!inn || p.net !== inn.net));
        const rail = o ? o.net : '', sw = !reg && SWITCHER.test(t), rv = railVolts(rail), nv = voltsFromName(c.value || t);
        regs.push({
          ref: c.ref, kind: 'regulator', what: reg ? reg[1] : sw ? 'Switching regulator' : 'Regulator', rail, vin: inn ? inn.net : '',
          regType: reg ? reg[3] : sw ? 'switching' : 'ldo', iq: reg ? reg[2] : null, eff: 0.88, vout: rv != null ? rv : nv != null ? nv : 3.3,
          source: reg ? 'table' : 'none', note: reg ? 'Typical quiescent current. Check the datasheet.' : 'Enter the quiescent current from the datasheet.'
        });
        kindOf[c.ref] = 'reg';
      } else if (tab) kindOf[c.ref] = tab;
    }
    const vdef = regs.length ? regs[0].vout : 3.3;
    const volts = net => { const v = railVolts(net); if (v != null) return v; const g = regs.find(r => r.rail === net); return g ? g.vout : /BAT/i.test(net || '') ? vbat : vdef; };
    const railOf = (c, module) => {
      const ps = pinsOf(c).filter(p => p.net && isPwr(p.net) && !isGnd(p.net));
      if (!ps.length) return '';
      const pref = module ? /BAT|VIN|5V|VBUS|VSYS|RAW/i : /^(VDD|VCC|VIN|3V3|V\+|VS|AVDD|DVDD|VDDA|VBAT|VM)/i;
      return (ps.find(p => pref.test(p.name) || (module && pref.test(p.net))) || ps[0]).net;
    };
    // follow series resistors from a net until a rail (power / ground) or something else (a pin of a part).
    // strict: only go on when the resistor is the single other pin on the net (LED chains);
    // otherwise a net may also have other pins (the tap of a divider goes to an input).
    const walk = (net, from, strict, refs = [], r = 0) => {
      for (let hop = 0; hop < 8; hop++) {
        if (!net) return { end: 'open', r, refs };
        if (isGnd(net)) return { end: 'ground', net, r, refs };
        if (isPwr(net)) return { end: 'power', net, r, refs };
        const others = (nets[net] || []).filter(k => refOf(k) !== from);
        const rs = others.filter(k => isRes(byRef[refOf(k)]) && !refs.includes(refOf(k)));
        if (rs.length !== 1 || (strict && others.length !== 1)) return { end: 'pin', net, r, refs, others };
        const rc = byRef[refOf(rs[0])], far = pinsOf(rc).find(p => rc.ref + '.' + p.num !== rs[0]);
        r += resVal(rc); refs = refs.concat(rc.ref); from = rc.ref; net = far ? far.net : null;
      }
      return { end: 'open', r, refs };
    };

    // pass 2: ICs and LEDs
    for (const c of comps) {
      if (!c || !c.ref || kindOf[c.ref] === 'reg') continue;
      const t = text(c), tab = kindOf[c.ref];
      if (tab) {
        const x = tab[6] || {}, charger = tab[2] === 'charger';
        const row = { ref: c.ref, kind: charger ? 'charger' : 'ic', role: tab[2], what: tab[1], rail: charger ? '' : railOf(c, x.module), sleep: tab[3], active: tab[4], radio: tab[5], source: 'table', note: 'Typical. Check the datasheet.' + (x.note ? ' ' + x.note : '') };
        if (!charger && tab[2] !== 'mcu' && !x.lowSleep) { row.off = x.off != null ? x.off : null; row.note += x.off != null ? ' Sleep assumes it stays on. In shutdown it takes about ' + fmtI(x.off) + '.' : ' Sleep assumes it stays on.'; }
        out.push(row); continue;
      }
      const ps = pinsOf(c);
      if (c.type === 'led' || (c.type === 'part' && ps.length === 2 && /\bLED\b/i.test(t))) {
        const colour = /blue/i.test(t) ? 'blue' : /white/i.test(t) ? 'white' : /green/i.test(t) ? 'green' : /yellow|amber|orange/i.test(t) ? 'yellow' : /\bIR\b|infra/i.test(t) ? 'infrared' : 'red';
        const vf = { blue: 3.0, white: 3.0, green: 2.2, yellow: 2.0, infrared: 1.3, red: 2.0 }[colour];
        const a = ps.find(p => /^(A|ANODE|\+)$/i.test(p.name)) || ps[1] || {}, k = ps.find(p => /^(K|C|CATHODE|-)$/i.test(p.name) && p !== a) || ps.find(p => p !== a) || {};
        const wa = walk(a.net, c.ref, true), wk = walk(k.net, c.ref, true), R = wa.r + wk.r;
        const row = { ref: c.ref, kind: 'led', role: 'led', what: 'LED (' + colour + ')', rail: '', sleep: null, active: null, radio: null, source: 'none', vf, r: R };
        let V = null, always = false;
        if (wa.end === 'power' && wk.end === 'ground') { V = volts(wa.net); row.rail = wa.net; always = true; }
        else if (wa.end === 'power' && wk.end === 'pin') { V = volts(wa.net); row.rail = wa.net; }
        else if (wa.end === 'pin' && wk.end === 'ground') {
          const drv = (wa.others || []).map(x => byRef[refOf(x)]).find(x => x && !isRes(x));
          row.rail = drv ? railOf(drv, false) : ''; V = row.rail ? volts(row.rail) : vdef;
        }
        if (V == null) row.note = 'Could not follow its circuit. Enter the current.';
        else if (!(R > 0)) row.note = 'No series resistor found. Enter the current.';
        else {
          const I = Math.max(0, (V - vf) / R);
          row.source = 'schematic'; row.alwaysOn = always; row.volts = V;
          row.sleep = always ? I : 0; row.active = I; row.radio = I;
          row.what += ', ' + fmtR(R);
          row.note = `From the schematic: (${sig(V)} V − ${vf} V) / ${fmtR(R)} = ${fmtI(I)}. ` + (always ? 'It is on all the time.' : 'A pin drives it: counted as on while the device is awake. Edit it if it only blinks.');
          wa.refs.concat(wk.refs).forEach(x => used.add(x));
        }
        out.push(row); continue;
      }
      if (c.type === 'potentiometer') {                    // the track of a potentiometer between a rail and ground
        const e = ps.filter(p => !/^W/i.test(p.name)), R = parseVal(c.value);
        const hi = e.find(p => p.net && isPwr(p.net) && !isGnd(p.net)), lo = e.find(p => isGnd(p.net));
        if (hi && lo && R > 0) { const V = volts(hi.net), I = V / R; out.push({ ref: c.ref, kind: 'divider', role: 'divider', what: 'Potentiometer, ' + fmtR(R), rail: hi.net, sleep: I, active: I, radio: I, source: 'schematic', r: R, volts: V, note: `From the schematic: ${sig(V)} V / ${fmtR(R)} = ${fmtI(I)}, all the time.` }); }
        continue;
      }
      if (PASSIVE_TYPES.has(c.type)) continue;
      if (c.type === 'part' && (PASSIVE_REF.test(c.ref) || PASSIVE_TEXT.test(t) || ps.length < 3)) continue;
      const opamp = c.type === 'opamp' || /op-?amp|operational amplifier/i.test(t);
      const label = (c.value || (lib[c.lcsc] || {}).name || c.type || 'Part').toString().slice(0, 40);
      if (opamp) out.push({ ref: c.ref, kind: 'ic', role: 'opamp', what: 'Op-amp ' + label, rail: railOf(c, false), sleep: OPAMP_DEFAULT, active: OPAMP_DEFAULT, radio: OPAMP_DEFAULT, off: null, source: 'table', note: 'Placeholder for an unknown op-amp: they take from 1 µA to 10 mA. Enter the figure from the datasheet.' });
      else out.push({ ref: c.ref, kind: 'ic', role: 'other', what: label, rail: railOf(c, false), sleep: null, active: null, radio: null, source: 'none', note: 'Not in the built-in table: enter from the datasheet.' });
    }

    // pass 3: resistor chains from a supply rail straight to ground
    const seen = new Set();
    for (const c of comps) {
      if (!isRes(c) || used.has(c.ref)) continue;
      const ps = pinsOf(c); if (ps.length !== 2) continue;
      for (const [hi, lo] of [[ps[0], ps[1]], [ps[1], ps[0]]]) {
        if (!hi.net || !isPwr(hi.net) || isGnd(hi.net) || hi.net === lo.net) continue;
        const w = walk(lo.net, c.ref, false, [c.ref], resVal(c));
        if (w.end !== 'ground' || !(w.r > 0) || w.refs.some(x => used.has(x))) continue;
        const key = w.refs.slice().sort().join('+'); if (seen.has(key)) continue; seen.add(key);
        const V = volts(hi.net), I = V / w.r;
        out.push({ ref: w.refs.join('+'), kind: 'divider', role: 'divider', what: (w.refs.length > 1 ? 'Divider, ' : 'Resistor to ground, ') + fmtR(w.r), rail: hi.net, sleep: I, active: I, radio: I, source: 'schematic', r: w.r, volts: V, note: `From the schematic: ${sig(V)} V / ${fmtR(w.r)} = ${fmtI(I)}, all the time.` });
      }
    }
    // What the search above cannot trace (a divider whose middle also feeds other parts, feedback networks): the power
    // SimPilot's operating point finds in the resistors and LEDs, minus what the rows above already count.
    if (opts.simPower > 0) {
      const found = out.filter(r => r.kind === 'led' || r.kind === 'divider').reduce((a, r) => a + (r.sleep || 0) * (r.volts || volts(r.rail)), 0), rest = opts.simPower - found;
      if (rest > Math.max(50e-6, 0.1 * opts.simPower)) {
        const count = {}; for (const r of out) if (r.rail && r.rail !== '*') count[r.rail] = (count[r.rail] || 0) + 1;
        const rail = Object.keys(count).sort((a, b) => count[b] - count[a])[0] || (regs[0] && regs[0].rail) || '', V = volts(rail) || 3.3, I = rest / V;
        out.push({ ref: 'R…', kind: 'divider', role: 'divider', what: 'Other resistor paths (from SimPilot)', rail, sleep: I, active: I, radio: I, source: 'simulation', volts: V, note: `SimPilot's operating point finds ${fmtI(opts.simPower / V)} in the resistors and LEDs of the design. The rows above explain ${fmtI(found / V)}; this row is the rest (dividers that also feed other parts, feedback networks). Open SimPilot to see which resistors.` });
      }
    }
    return regs.concat(out);
  }

  // the power in the resistors and LEDs at the operating point, from SimPilot (set while the screen is open)
  let simHook = null;

  // ---------- the model: consumers + the user's settings ----------
  function battery(b) {
    b = b || {};
    const p = BATTERIES.find(x => x.id === b.preset) || (b.preset === 'custom' ? null : BATTERIES.find(x => x.id === 'lipo150'));
    const pos = (v, d) => (typeof v === 'number' && isFinite(v) && v >= 0 ? v : d);
    return {
      preset: p ? p.id : 'custom', coin: !!(p && p.coin),
      capacity: pos(b.capacity, p ? p.capacity : 150) || 0, volts: pos(b.volts, p ? p.volts : 3.7) || 3.7,
      usable: Math.min(100, pos(b.usable, 85)), selfDischarge: pos(b.selfDischarge, p ? p.sd : 5)
    };
  }
  // percent of time: { active, radio } → fractions { sleep, active, radio } (Sleep takes the rest)
  function shares(s) {
    s = s || {};
    const cl = v => Math.min(100, Math.max(0, +v || 0));
    const a = cl(s.active), r = Math.min(cl(s.radio), 100 - a);
    return { sleep: (100 - a - r) / 100, active: a / 100, radio: r / 100 };
  }
  // the helper "from the firmware": sample rate, time awake per sample, radio interval, radio time per event → percent
  function duty(h) {
    h = h || {};
    let r = h.interval > 0 ? Math.min(1, Math.max(0, (+h.radioMs || 0) / h.interval)) : 0;
    let a = Math.min(1, Math.max(0, (+h.rate || 0) * (+h.awakeMs || 0) / 1000));
    if (a + r > 1) a = 1 - r;
    return { active: +(a * 100).toFixed(3), radio: +(r * 100).toFixed(3) };
  }
  // a sample rate in the generated firmware files (plan.json style text, or #define …RATE / …_HZ constants)
  function firmwareRate(files) {
    let best = null;
    const take = v => { v = parseFloat(v); if (isFinite(v) && v >= 0.01 && v <= 10000 && (best == null || v > best)) best = v; };
    for (const text of Object.values(files || {})) {
      if (typeof text !== 'string') continue;
      let x; const j = /"(?:rate|rate_hz|sample_rate|sample_rate_hz|hz|fs)"\s*:\s*"?([\d.]+)/gi;
      while ((x = j.exec(text))) take(x[1]);
      const d = /(?:#define\s+|\bconst\s+[\w\s]*?)(\w*(?:RATE|_HZ|_FS)\w*)\s*=?\s*\(?\s*([\d.]+)/gi;
      while ((x = d.exec(text))) if (!/BAUD|BIT|CLOCK|CLK|I2C|SPI|UART/i.test(x[1])) take(x[2]);
    }
    return best;
  }
  function model(design, pins, partText, st) {
    st = st || {};
    const bat = battery(st.battery), all = consumers(design, pins, partText, { vbat: bat.volts, simPower: simHook ? simHook(design) : 0 }), ov = st.parts || {}, rv = st.regs || {};
    const pick = (o, keys) => { const r = {}; for (const k of keys) if (o && k in o) r[k] = o[k]; return r; };
    let regs = all.filter(c => c.kind === 'regulator').map(g => Object.assign(g, pick(rv[g.ref], ['regType', 'iq', 'eff', 'vout']), { edited: !!rv[g.ref] }));
    if (!regs.length) regs = [Object.assign({ ref: '', manual: true, kind: 'regulator', what: 'Regulator (not in the design)', rail: '*', regType: 'none', iq: 0, eff: 0.88, vout: 3.3 }, pick(rv['*'], ['regType', 'iq', 'eff', 'vout']))];
    const cons = all.filter(c => c.kind !== 'regulator').map(c => Object.assign(c, pick(ov[c.ref], ['sleep', 'active', 'radio', 'rail']), { edited: !!ov[c.ref] }));
    return { consumers: cons, regulators: regs, shares: { active: (st.shares || {}).active, radio: (st.shares || {}).radio }, battery: bat, measured: st.useMeasured && st.measured > 0 ? st.measured : null };
  }

  // ---------- the estimate ----------
  // model: { consumers, regulators, shares: { active, radio } (percent), battery, measured (amps or null) }
  function estimate(M) {
    M = M || {};
    const bat = battery(M.battery), sh = shares(M.shares), regs = M.regulators || [], vb = bat.volts;
    const regFor = c => { if (c.kind === 'charger') return null; const g = regs.find(x => x.rail && x.rail !== '*' && x.rail === c.rail) || regs.find(x => x.rail === '*'); return g && g.regType !== 'none' ? g : null; };
    const toBattery = (c, i) => { const g = regFor(c); return g && g.regType === 'switching' ? i * (g.vout || 3.3) / ((g.eff > 0 ? g.eff : 0.88) * vb) : i; };
    const rows = [];
    for (const c of M.consumers || []) rows.push({ ref: c.ref, what: c.what, kind: c.kind, st: Object.fromEntries(STATES.map(([s]) => [s, toBattery(c, Math.max(0, +c[s] || 0))])) });
    for (const g of regs) if (g.regType !== 'none' && g.iq > 0) rows.push({ ref: g.ref || 'Regulator', what: 'regulator, own current', kind: 'regulator', st: { sleep: g.iq, active: g.iq, radio: g.iq } });
    const stateCurrent = {}; for (const [s] of STATES) stateCurrent[s] = rows.reduce((a, r) => a + r.st[s], 0);
    const avgTable = STATES.reduce((a, [s]) => a + sh[s] * stateCurrent[s], 0);
    for (const r of rows) { r.avg = STATES.reduce((a, [s]) => a + sh[s] * r.st[s], 0); r.share = avgTable > 0 ? r.avg / avgTable : 0; }
    rows.sort((a, b) => b.avg - a.avg);
    const measured = M.measured > 0, avg = measured ? M.measured : avgTable;
    const selfDischarge = bat.capacity * bat.selfDischarge / 100 / 8760 * 1e-3;            // amps
    const usable = bat.capacity * bat.usable / 100, drain = (avg + selfDischarge) * 1e3;  // mAh, mA
    const lifeHours = drain > 0 ? usable / drain : Infinity;
    return {
      avg, avgTable, measured, stateCurrent, shares: sh, selfDischarge, usable_mAh: usable,
      lifeHours, lifeDays: lifeHours / 24, lifeYears: lifeHours / 8760, energyDay_mWh: avg * 1e3 * 24 * vb,
      perPart: rows.map(r => ({ ref: r.ref, what: r.what, kind: r.kind, avg: r.avg, share: r.share, states: r.st })),
      perState: STATES.map(([s, name]) => ({ state: s, name, time: sh[s], current: stateCurrent[s], avg: sh[s] * stateCurrent[s], share: avgTable > 0 ? sh[s] * stateCurrent[s] / avgTable : 0 })),
      top: rows.slice(0, 3).filter(r => r.avg > 0).map(r => ({ ref: r.ref, what: r.what, share: r.share }))
    };
  }

  // ---------- suggestions: each one is tried on a copy of the model and keeps the days it wins ----------
  function suggest(M) {
    M = Object.assign({}, M, { measured: null });
    const base = estimate(M), out = [];
    if (!isFinite(base.lifeDays) || !(base.avgTable > 0)) return out;
    const attempt = (id, text, change) => {
      const C = JSON.parse(JSON.stringify(M)); change(C);
      const e = estimate(C), gain = e.lifeDays - base.lifeDays;
      if (gain > base.lifeDays * 0.005) out.push({ id, text, extraDays: gain, lifeDays: e.lifeDays, avg: e.avg });
    };
    const part = (C, ref) => C.consumers.find(c => c.ref === ref), reg = (C, ref) => C.regulators.find(g => g.ref === ref);
    const pct = x => Math.round(x * 100);
    for (const c of M.consumers || []) {
      if (c.kind === 'led' && c.sleep > 0)
        attempt('led:' + c.ref, `${c.ref} (LED) is on all the time, also in sleep. It takes ${fmtI(c.sleep)}. Leave it off, or drive it from a pin and only flash it.`, C => { const x = part(C, c.ref); x.sleep = x.active = x.radio = 0; });
      if (c.kind === 'divider' && c.sleep > 0)
        attempt('div:' + c.ref, `${c.ref} (${fmtR(c.r)}) draws ${fmtI(c.sleep)} all the time. Resistors 10 times larger draw 10 times less. Check that the input they feed still reads correctly.`, C => { const x = part(C, c.ref); for (const [s] of STATES) x[s] = (x[s] || 0) / 10; });
      if (c.kind === 'ic' && (c.role === 'sensor' || c.role === 'osc' || c.role === 'opamp') && c.sleep > 0 && (c.off || 0) < c.sleep * 0.5)
        attempt('off:' + c.ref, c.off != null
          ? `${c.ref} (${c.what}) stays on in sleep and takes ${fmtI(c.sleep)}. Put it in shutdown in sleep (about ${fmtI(c.off)}).`
          : `${c.ref} (${c.what}) stays on in sleep and takes ${fmtI(c.sleep)}. Switch its supply off in sleep (a load switch or a spare pin).`, C => { part(C, c.ref).sleep = c.off || 0; });
    }
    for (const g of M.regulators || []) {
      if (g.regType !== 'ldo') continue;
      if (g.iq > 3 * u && g.iq >= 0.3 * base.stateCurrent.sleep)
        attempt('iq:' + g.ref, `${g.ref || 'The regulator'} takes ${fmtI(g.iq)} for itself. That is ${pct(g.iq / base.stateCurrent.sleep)}% of the sleep current. A regulator with about 1 µA of its own current (for example MCP1700 or XC6206) would help. Check that it can give enough current.`, C => { reg(C, g.ref).iq = 1 * u; });
      const vb = battery(M.battery).volts;
      if (vb > (g.vout || 3.3) * 1.2)
        attempt('sw:' + g.ref, `The battery (${sig(vb)} V) is well above the ${sig(g.vout || 3.3)} V rail. A switching regulator (about 88% efficient, same own current) wastes less than ${g.ref || 'the LDO'}.`, C => { const x = reg(C, g.ref); x.regType = 'switching'; x.eff = 0.88; });
    }
    const awake = base.shares.active + base.shares.radio;
    if (awake > 0.001 && base.stateCurrent.sleep < 0.2 * Math.max(base.stateCurrent.active, base.stateCurrent.radio))
      attempt('awake', `The device is awake ${sig(awake * 100, 2)}% of the time. Half the awake time (shorter sampling, a longer radio interval) would help.`, C => { const s = shares(C.shares); C.shares = { active: s.active * 50, radio: s.radio * 50 }; });
    return out.sort((a, b) => b.extraDays - a.extraDays);
  }

  // ---------- the meter: one reading per line → amps (null = not a reading) ----------
  // 'I,<mA>'   'S,<id>,<seq>,<µA>'   or a bare number in mA
  function parseLine(line) {
    const s = String(line || '').trim(); if (!s || s[0] === '#') return null;
    const f = s.split(',').map(x => x.trim());
    let v = NaN;
    if (/^I$/i.test(f[0]) && f.length >= 2) v = parseFloat(f[1]) * 1e-3;
    else if (/^S$/i.test(f[0]) && f.length >= 4) v = parseFloat(f[3]) * 1e-6;
    else if (f.length === 1 && /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s)) v = parseFloat(s) * 1e-3;
    return isFinite(v) ? v : null;
  }
  const SKETCH = `// Current meter for PowerPilot: an INA219 breakout on I2C.
// Prints one line per reading, 100 times per second:  I,<milliamps>
// Library: "Adafruit INA219" (Arduino Library Manager). Serial: 115200 baud.
//
// Wiring
//   INA219 VCC, GND, SDA, SCL  ->  the Arduino (3.3 V or 5 V, GND, SDA, SCL)
//   Battery +                  ->  INA219 VIN+
//   INA219 VIN-                ->  the + input of your device
//   Battery -                  ->  device GND and Arduino GND (all grounds together)
// The meter sits in series with the battery positive lead.
// With the usual 0.1 ohm shunt one step is about 0.1 mA: good for awake current
// and timing, too coarse for sleep currents of a few microamps.
#include <Wire.h>
#include <Adafruit_INA219.h>

Adafruit_INA219 ina219;
unsigned long nextUs;

void setup() {
  Serial.begin(115200);
  while (!Serial && millis() < 3000) { }
  while (!ina219.begin()) {
    Serial.println("# INA219 not found, check the wiring");
    delay(1000);
  }
  ina219.setCalibration_16V_400mA();   // finest range, up to 400 mA. For more: setCalibration_32V_2A()
  nextUs = micros();
}

void loop() {
  if ((long)(micros() - nextUs) >= 0) {
    nextUs += 10000;                     // 100 Hz
    Serial.print("I,");
    Serial.println(ina219.getCurrent_mA(), 3);
  }
}
`;

  function fmtLife(e) {
    if (!isFinite(e.lifeHours)) return { big: '–', small: 'battery life' };
    const d = e.lifeDays;
    if (d >= 730) return { big: sig(e.lifeYears) + ' years', small: `battery life (${Math.round(d)} days)` };
    if (d >= 2) return { big: sig(d) + ' days', small: `battery life (${Math.round(e.lifeHours)} hours)` };
    return { big: sig(e.lifeHours) + ' hours', small: `battery life (${sig(d, 2)} days)` };
  }
  const fmtGain = d => d >= 730 ? '+' + sig(d / 365, 2) + ' years' : d >= 1 ? '+' + (d >= 100 ? Math.round(d) : sig(d, 2)) + ' days' : '+' + sig(d * 24, 2) + ' hours';

  // ================= the workspace (the only part that touches the DOM) =================
  function open(root, P) {
    const esc = P.esc, D = P.design() || {}, hasParts = !!(D.components && D.components.length);
    const st = Object.assign({ parts: {}, regs: {}, shares: null, helper: null, battery: null, threshold: 1 }, P.settings('power') || {});
    st.parts = st.parts || {}; st.regs = st.regs || {};
    // SimPilot's operating point of the same design, worked out once per screen
    let simP = null;
    simHook = () => {
      if (simP != null) return simP;
      simP = 0;
      try {
        if (typeof SimPilot === 'undefined' || typeof SimCore === 'undefined') return 0;
        const b = SimPilot.build(D, { pins: P.pins, partText: P.partText, parseValue: P.parseValue, railVolts: P.railVolts, isGround: P.isGround, isPower: P.isPower }, P.settings('sim') || {}, 'op'), o = SimCore.op(b.ckt);
        if (o.ok) for (const e of b.ckt.els) { if (e.t === 'R' && !/^RSIG$/.test(e.n)) simP += o.i[e.n] * o.i[e.n] * e.r; else if (e.t === 'D') simP += Math.max(0, o.i[e.n]) * Math.max(0, (o.v[e.a] || 0) - (e.k === '0' ? 0 : o.v[e.k] || 0)); }
      } catch (e) { simP = 0; }
      return simP;
    };
    const fwRate = firmwareRate(D.firmware && D.firmware.files);
    st.helper = Object.assign({ rate: fwRate || 10, awakeMs: 1, interval: 100, radioMs: 2 }, st.helper || {});
    if (!st.shares) st.shares = duty(st.helper);
    st.battery = battery(st.battery);
    let M, E, tab = 'estimate', saveT = null, closed = false;
    const build = () => { M = model(D, P.pins, P.partText, st); E = estimate(M); };
    const save = () => { clearTimeout(saveT); saveT = setTimeout(() => { saveT = null; P.saveSettings('power', st); }, 600); };
    build();

    root.innerHTML = '<div class="pilot-side" id="ppSide"></div><div class="pilot-main"><div class="tabs2"><button data-tab="estimate" class="on">Estimate</button><button data-tab="measure">Measure</button></div><div id="ppMain"></div></div>';
    const side = root.querySelector('#ppSide'), main = root.querySelector('#ppMain'), q = s => root.querySelector(s);
    const pctTxt = x => sig(x * 100, 3) + '%';

    // ---------- left column ----------
    function drawSide() {
      const b = st.battery, sh = shares(st.shares), h = st.helper;
      const rails = [...new Set(M.consumers.map(c => c.rail).concat(M.regulators.map(g => g.rail)).filter(r => r && r !== '*'))];
      const railSel = c => c.kind === 'charger' ? '<span class="muted small">on the battery</span>' : `<select data-k="rail" data-ref="${esc(c.ref)}" title="Supply rail" style="width:auto;max-width:110px;padding:1px 3px;font-size:11px"><option value="">battery</option>${rails.concat(c.rail && !rails.includes(c.rail) ? [c.rail] : []).map(r => `<option${r === c.rail ? ' selected' : ''}>${esc(r)}</option>`).join('')}</select>`;
      const cur = (c, f) => `<td class="num"><input class="n" style="width:64px" data-k="cur" data-ref="${esc(c.ref)}" data-f="${f}" value="${esc(fmtI(c[f]))}" placeholder="–"></td>`;
      side.innerHTML = `
<div class="card"><h3>Battery</h3>
  <div class="field"><label>Battery</label><select data-k="preset">${BATTERIES.map(x => `<option value="${x.id}"${x.id === b.preset ? ' selected' : ''}>${esc(x.name)} · ${x.capacity} mAh · ${x.volts} V</option>`).join('')}<option value="custom"${b.preset === 'custom' ? ' selected' : ''}>Custom</option></select></div>
  <div class="field"><label>Capacity (mAh)</label><input type="number" min="0" step="any" data-k="bat" data-f="capacity" value="${b.capacity}"></div>
  <div class="field"><label>Voltage (V)</label><input type="number" min="0" step="any" data-k="bat" data-f="volts" value="${b.volts}"></div>
  <div class="field"><label>Usable share (%)</label><input type="number" min="0" max="100" step="any" data-k="bat" data-f="usable" value="${b.usable}"></div>
  <div class="field"><label>Self-discharge (% per year)</label><input type="number" min="0" step="any" data-k="bat" data-f="selfDischarge" value="${b.selfDischarge}"></div>
  <div class="note">Coin cells give less capacity when the device draws short, high pulses (radio). This is not in the estimate. Use a lower usable share for them.</div>
</div>
<div class="card"><h3>Time in each state</h3>
  <table class="pt"><tr><th>State</th><th class="num">Share of time (%)</th></tr>
    <tr><td>Sleep</td><td class="num" id="ppSleep">${esc(sig(sh.sleep * 100, 5))}</td></tr>
    <tr><td>Active (sampling)</td><td class="num"><input class="n" type="number" min="0" max="100" step="any" data-k="share" data-f="active" value="${+(sh.active * 100).toFixed(4)}"></td></tr>
    <tr><td>Radio (transmitting)</td><td class="num"><input class="n" type="number" min="0" max="100" step="any" data-k="share" data-f="radio" value="${+(sh.radio * 100).toFixed(4)}"></td></tr>
  </table>
  <div class="note">The three shares total 100%. Sleep takes the rest.</div>
  <details${st.helperOpen ? ' open' : ''} id="ppHelper"><summary class="small">From the firmware</summary>
    <div class="field"><label>Sample rate (Hz)</label><input type="number" min="0" step="any" data-k="helper" data-f="rate" value="${h.rate}"></div>
    <div class="field"><label>Time awake per sample (ms)</label><input type="number" min="0" step="any" data-k="helper" data-f="awakeMs" value="${h.awakeMs}"></div>
    <div class="field"><label>BLE connection or advertising interval (ms)</label><input type="number" min="0" step="any" data-k="helper" data-f="interval" value="${h.interval}"></div>
    <div class="field"><label>Radio time per event (ms)</label><input type="number" min="0" step="any" data-k="helper" data-f="radioMs" value="${h.radioMs}"></div>
    <button id="ppFill">Fill the shares</button>
    <div class="note">${fwRate ? `The firmware of this design samples at ${esc(sig(fwRate))} Hz.` : 'No sample rate found in the firmware of this design. Enter your own.'} Active = rate × time awake. Radio = radio time / interval.</div>
  </details>
</div>
<div class="card"><h3>Supply path</h3>
  <div class="note">Battery → regulator → parts. An LDO passes the current through and adds its own. A switching regulator converts power with the given efficiency.</div>
  <table class="pt"><tr><th>Regulator</th><th>Type</th><th class="num">Own current</th><th class="num">Eff. %</th><th class="num">V out</th></tr>
  ${M.regulators.map(g => { const key = esc(g.manual ? '*' : g.ref); return `<tr title="${esc(g.note || '')}"><td><b>${esc(g.ref || 'All')}</b><br><span class="muted small">${esc(g.manual ? 'no regulator found' : (g.rail || 'rail not found'))}</span></td>
    <td><select data-k="reg" data-ref="${key}" data-f="regType" style="min-width:86px">${g.manual ? `<option value="none"${g.regType === 'none' ? ' selected' : ''}>None</option>` : ''}<option value="ldo"${g.regType === 'ldo' ? ' selected' : ''}>LDO</option><option value="switching"${g.regType === 'switching' ? ' selected' : ''}>Switching</option></select></td>
    <td class="num"><input class="n" style="width:60px" data-k="reg" data-ref="${key}" data-f="iq" value="${esc(fmtI(g.iq))}" placeholder="–"></td>
    <td class="num"><input class="n" style="width:44px" type="number" min="1" max="100" step="any" data-k="reg" data-ref="${key}" data-f="eff" value="${+((g.eff || 0.88) * 100).toFixed(1)}"></td>
    <td class="num"><input class="n" style="width:44px" type="number" min="0" step="any" data-k="reg" data-ref="${key}" data-f="vout" value="${g.vout}"></td></tr>`; }).join('')}
  </table>
  <div class="note">Efficiency is only used for a switching regulator. Own current is the quiescent current (typical, check the datasheet).</div>
</div>
<div class="card"><h3>Parts that draw current</h3>
  ${!hasParts ? '<div class="note">Add parts to the design first.</div>' : !M.consumers.length ? '<div class="note">No part that draws current was found in this design.</div>' : `
  <table class="pt"><tr><th>Part</th><th class="num">Sleep</th><th class="num">Active</th><th class="num">Radio</th></tr>
  ${M.consumers.map(c => `<tr title="${esc(c.note || '')}"><td><b>${esc(c.ref)}</b> <button data-reset="${esc(c.ref)}" title="Back to the starting numbers" style="padding:0 4px;${c.edited ? '' : 'display:none'}">↺</button><br><span class="muted small">${esc(c.what)}</span><br>${railSel(c)}</td>${cur(c, 'sleep')}${cur(c, 'active')}${cur(c, 'radio')}</tr>`).join('')}
  </table>
  <div class="note">A number without a unit is mA. You can also write 5 uA or 20 nA. The starting numbers are typical values: check the datasheet. Hold the mouse over a row to see where its numbers come from.</div>
  <div class="note">Pull-up resistors to a signal are not counted. Only resistors that go from a supply rail straight to ground are.</div>`}
</div>`;
    }

    // ---------- Estimate tab ----------
    function drawEstimate() {
      if (!hasParts) { main.innerHTML = '<div class="card">Add parts to the design first.</div>'; return; }
      const life = fmtLife(E), noNum = M.consumers.filter(c => c.sleep == null && c.active == null && c.radio == null).map(c => c.ref);
      const noIq = M.regulators.filter(g => !g.manual && g.iq == null).map(g => g.ref);
      const parts = E.perPart.filter(p => p.avg > 0), shown = parts.slice(0, 12), rest = parts.slice(12);
      const items = shown.map(p => ({ label: p.ref + ' · ' + p.what, value: p.avg, note: pctTxt(p.share) }));
      if (rest.length) items.push({ label: 'Other parts (' + rest.length + ')', value: rest.reduce((a, p) => a + p.avg, 0), note: pctTxt(rest.reduce((a, p) => a + p.share, 0)) });
      const sug = suggest(M);
      const label = p => p.kind === 'led' ? 'LED' : p.kind === 'regulator' ? 'regulator' : p.what;
      main.innerHTML = `
<div class="kpis">
  <div class="kpi"><b>${esc(fmtI(E.avg) || '0')}</b><span>average current${E.measured ? ' (measured)' : ''}</span></div>
  <div class="kpi"><b>${esc(life.big)}</b><span>${esc(life.small)}</span></div>
  <div class="kpi"><b>${esc(sig(E.energyDay_mWh))} mWh</b><span>energy per day</span></div>
  <div class="kpi"><b>${esc(sig(E.usable_mAh))} mAh</b><span>usable capacity</span></div>
</div>
${E.measured ? `<div class="warnbox">The result uses the measured average (${esc(fmtI(E.avg))}), not the table (${esc(fmtI(E.avgTable) || '0')}). The bars and suggestions below still come from the table. <button id="ppUseTable">Use the table again</button></div>` : ''}
<div class="note">This is an estimate from typical figures. Real parts, firmware and batteries differ. Check the datasheets, or measure the current in the Measure tab.</div>
${noNum.length || noIq.length ? `<div class="warnbox">No current yet for: ${esc(noNum.concat(noIq).join(', '))}. Enter it from the datasheet. Until then it counts as zero.</div>` : ''}
${E.lifeYears > 5 ? '<div class="note">A result of many years is limited by the battery itself (self-discharge, age), not by the circuit.</div>' : ''}
${!(E.avgTable > 0) ? '<div class="card">No current to show yet. Enter the currents of the parts on the left.</div>' : `
<div class="card"><h3>Where the charge goes: parts</h3>${P.bars(items, v => fmtI(v))}
  <div class="note">Average current of each part, seen from the battery.</div></div>
<div class="card"><h3>Where the charge goes: states</h3>${P.bars(E.perState.map(s => ({ label: s.name, value: s.avg, note: pctTxt(s.share) + ' of the charge' })), v => fmtI(v) || '0')}
  <table class="pt" style="margin-top:8px"><tr><th>State</th><th class="num">Share of time</th><th class="num">Current in this state</th></tr>
  ${E.perState.map(s => `<tr><td>${esc(s.name)}</td><td class="num">${esc(pctTxt(s.time))}</td><td class="num">${esc(fmtI(s.current) || '0')}</td></tr>`).join('')}</table></div>
<div class="card"><h3>Biggest consumers</h3>${E.top.map(p => `<div>${esc(p.ref)} (${esc(label(p))}) takes ${esc(pctTxt(p.share))} of the charge.</div>`).join('')}</div>
<div class="card"><h3>What would help</h3>${sug.length ? `<table class="pt">${sug.slice(0, 8).map(s => `<tr><td style="white-space:nowrap"><b class="good">${esc(fmtGain(s.extraDays))}</b></td><td>${esc(s.text)}</td></tr>`).join('')}</table>
  <div class="note">Each line is computed alone: the estimate is run again with only that change. The gains do not simply add up.</div>` : '<div class="note">No simple change found that gives more than a few hours.</div>'}</div>`}`;
      const bt = q('#ppUseTable'); if (bt) bt.onclick = () => { st.useMeasured = false; save(); build(); drawMain(); };
    }

    // ---------- Measure tab ----------
    const hasSerial = typeof navigator !== 'undefined' && !!navigator.serial;
    const meas = { on: false, port: null, reader: null, t: [], i: [], buf: '', n: 0, sum: 0, min: Infinity, max: -Infinity, above: 0, first: 0, last: 0, lines: 0, dirty: false, sketch: false };
    const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000;
    const thrA = () => Math.max(0, +st.threshold || 0) * 1e-3;
    function resetMeas() { Object.assign(meas, { t: [], i: [], buf: '', n: 0, sum: 0, min: Infinity, max: -Infinity, above: 0, first: 0, last: 0, lines: 0, dirty: true }); }
    function feed(text) {
      meas.buf += text;
      const lines = meas.buf.split(/\r?\n/); meas.buf = lines.pop(); if (meas.buf.length > 4096) meas.buf = '';
      const vals = []; for (const l of lines) { meas.lines++; const v = parseLine(l); if (v != null) vals.push(v); }
      if (!vals.length) return;
      // readings arrive in bursts: spread the time stamps of one burst evenly since the last burst
      const tn = now(); if (!meas.n) { meas.first = tn; meas.last = tn; }
      const t0 = meas.last, th = thrA();
      vals.forEach((v, j) => {
        meas.t.push(t0 + (tn - t0) * (j + 1) / vals.length - meas.first); meas.i.push(v);
        meas.n++; meas.sum += v; if (v < meas.min) meas.min = v; if (v > meas.max) meas.max = v; if (v > th) meas.above++;
      });
      meas.last = tn; meas.dirty = true;
      if (meas.t.length > 2e6) { meas.t = meas.t.slice(1e6); meas.i = meas.i.slice(1e6); }   // keep memory bounded: the CSV then holds the latest part
    }
    async function connect() {
      if (!hasSerial || meas.on) return;
      let port;
      try { port = await navigator.serial.requestPort(); await port.open({ baudRate: +st.baud || 115200 }); }
      catch (e) { if (e && e.name !== 'NotFoundError') P.toast('Could not open the port: ' + (e.message || e), 6000); return; }
      meas.port = port; meas.on = true; drawMeasButtons();
      const dec = new TextDecoder();
      try {
        while (meas.on && port.readable) {
          const reader = port.readable.getReader(); meas.reader = reader;
          try { for (;;) { const { value, done } = await reader.read(); if (done) break; if (value) feed(dec.decode(value, { stream: true })); } }
          finally { meas.reader = null; try { reader.releaseLock(); } catch (e) { } }
        }
      } catch (e) { if (meas.on && !closed) P.toast('The meter stopped: ' + (e.message || e), 6000); }
      meas.on = false; meas.port = null;
      try { await port.close(); } catch (e) { }
      if (!closed) drawMeasButtons();
    }
    function disconnect() { meas.on = false; const r = meas.reader; if (r) { try { r.cancel().catch(() => { }); } catch (e) { } } }
    function drawMeasButtons() {
      const set = (id, dis) => { const b = q(id); if (b) b.disabled = dis; };
      set('#ppConnect', !hasSerial || meas.on); set('#ppDisconnect', !meas.on);
      const s = q('#ppConn'); if (s) s.textContent = meas.on ? 'Connected' : 'Not connected';
    }
    function drawMeasStats() {
      const el = q('#ppStats'); if (!el) return;
      const avg = meas.n ? meas.sum / meas.n : NaN, secs = meas.n > 1 ? meas.last - meas.first : 0;
      const k = (v, l) => `<div class="kpi"><b>${esc(v)}</b><span>${esc(l)}</span></div>`;
      el.innerHTML = k(meas.n ? fmtI(meas.i[meas.i.length - 1]) || '0' : '–', 'now') + k(meas.n ? fmtI(avg) || '0' : '–', 'average') + k(meas.n ? fmtI(meas.min) || '0' : '–', 'minimum') + k(meas.n ? fmtI(meas.max) || '0' : '–', 'maximum')
        + k(meas.n ? sig(avg * 1e3 * secs / 3600) + ' mAh' : '–', 'charge used in ' + (secs >= 120 ? sig(secs / 60) + ' min' : Math.round(secs) + ' s')) + k(meas.n ? pctTxt(meas.above / meas.n) : '–', 'of the time above ' + sig(+st.threshold || 0) + ' mA (awake)');
      const info = q('#ppInfo'); if (info) info.textContent = meas.n ? meas.n + ' readings' + (secs > 1 ? ', about ' + Math.round(meas.n / secs) + ' per second' : '') : meas.lines ? 'Lines arrive, but none is a reading. Check the format and the baud rate.' : '';
      const cv = q('#ppPlot'); if (!cv) return;
      const end = meas.t.length ? meas.t[meas.t.length - 1] : 0; let a = meas.t.length; while (a > 0 && meas.t[a - 1] >= end - 30) a--;
      let x = meas.t.slice(a).map(t => t - end), y = meas.i.slice(a);
      if (x.length > 3000) {                               // too many points for the width: keep the peak of each bucket
        const step = Math.ceil(x.length / 1500), nx = [], ny = [];
        for (let j = 0; j < x.length; j += step) { let mx = -Infinity, mn = Infinity; for (let z = j; z < Math.min(x.length, j + step); z++) { if (y[z] > mx) mx = y[z]; if (y[z] < mn) mn = y[z]; } nx.push(x[j], x[j]); ny.push(mn, mx); }
        x = nx; y = ny;
      }
      const series = [{ name: 'Current', x, y }];
      if (x.length) series.push({ name: 'Threshold', color: P.COLORS[2], x: [x[0], 0], y: [thrA(), thrA()] });
      P.plot(cv, series, { xlabel: 'seconds (0 = now)', ylabel: 'current', yfmt: v => P.eng(v, 'A'), xfmt: v => String(+v.toFixed(1)), ymin: 0, empty: 'No readings yet' });
    }
    function drawMeasure() {
      main.innerHTML = `
${hasSerial ? '' : '<div class="warnbox">Measuring needs Chrome or Edge on a PC (it uses the USB serial port). The estimate works without it.</div>'}
<div class="card"><h3>USB current meter</h3>
  <div class="row" style="gap:6px;flex-wrap:wrap;align-items:center">
    <button class="primary" id="ppConnect">Connect</button><button id="ppDisconnect">Disconnect</button><button id="ppReset">Reset</button>
    <select id="ppBaud" title="Baud rate" style="width:auto">${[9600, 57600, 115200, 230400, 460800, 921600].map(b => `<option${b === (+st.baud || 115200) ? ' selected' : ''}>${b}</option>`).join('')}</select>
    <span class="muted small" id="ppConn"></span><span class="muted small" id="ppInfo"></span>
  </div>
  <div class="note">Put the meter in series with the battery positive lead. It sends one reading per line: <code>I,&lt;milliamps&gt;</code> or <code>S,&lt;id&gt;,&lt;seq&gt;,&lt;microamps&gt;</code> or only a number in mA.</div>
</div>
<div class="kpis" id="ppStats"></div>
<div class="card"><h3>Last 30 seconds</h3><canvas class="pl-plot" id="ppPlot"></canvas>
  <div class="field" style="max-width:420px"><label>Awake above (mA)</label><input type="number" min="0" step="any" id="ppThr" value="${+st.threshold || 0}"></div>
  <div class="note">The share of time above this current is the measured awake share. Compare it with Active + Radio on the left.</div>
  <div class="row" style="gap:6px;flex-wrap:wrap"><button id="ppUse">Use the measured average in the estimate</button><button id="ppCsv">Save CSV</button><button id="ppSketchBtn">Meter sketch</button></div>
</div>
<div class="card" id="ppSketch" style="${meas.sketch ? '' : 'display:none'}"><h3>Meter sketch (Arduino, INA219)</h3>
  <div class="note">Wiring: the INA219 breakout goes in series with the battery positive lead. Battery + to VIN+, VIN− to the + input of your device, all grounds together. VCC, GND, SDA and SCL of the breakout go to the Arduino. Install the library "Adafruit INA219", upload, then press Connect here.</div>
  <div class="note">An INA219 breakout resolves about 0.1 mA. It shows awake current and timing well, but it cannot see a sleep current of a few µA.</div>
  <button id="ppSketchDl">Download power_meter.ino</button>
  <pre class="small" style="overflow:auto;max-height:340px;margin:8px 0 0">${esc(SKETCH)}</pre>
</div>`;
      q('#ppConnect').onclick = connect; q('#ppDisconnect').onclick = disconnect;
      q('#ppReset').onclick = () => { resetMeas(); drawMeasStats(); };
      q('#ppBaud').onchange = e => { st.baud = +e.target.value; save(); };
      q('#ppThr').onchange = e => { st.threshold = Math.max(0, +e.target.value || 0); const th = thrA(); meas.above = meas.i.reduce((a, v) => a + (v > th ? 1 : 0), 0); if (meas.n > meas.i.length && meas.i.length) meas.above = Math.round(meas.above / meas.i.length * meas.n); save(); drawMeasStats(); };
      q('#ppUse').onclick = () => {
        if (!meas.n) { P.toast('No readings yet. Connect the meter first.', 4000); return; }
        st.measured = meas.sum / meas.n; st.useMeasured = true; save(); build(); setTab('estimate');
        P.toast('The estimate now uses the measured average: ' + fmtI(st.measured), 4000);
      };
      q('#ppCsv').onclick = () => {
        if (!meas.t.length) { P.toast('No readings to save yet.', 3000); return; }
        const rows = ['time_s,current_mA']; for (let j = 0; j < meas.t.length; j++) rows.push(meas.t[j].toFixed(4) + ',' + (meas.i[j] * 1e3).toFixed(5));
        P.download('power_measurement.csv', rows.join('\n') + '\n', 'text/csv');
      };
      q('#ppSketchBtn').onclick = () => { meas.sketch = !meas.sketch; q('#ppSketch').style.display = meas.sketch ? '' : 'none'; };
      q('#ppSketchDl').onclick = () => P.download('power_meter.ino', SKETCH, 'text/plain');
      drawMeasButtons(); drawMeasStats();
    }

    function drawMain() { if (tab === 'measure') drawMeasure(); else drawEstimate(); }
    function setTab(t) { tab = t; root.querySelectorAll('.tabs2 button').forEach(b => b.classList.toggle('on', b.dataset.tab === t)); drawMain(); }
    root.querySelector('.tabs2').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) setTab(b.dataset.tab); });

    // ---------- edits in the left column. The column is not redrawn while typing (the focus would be lost) ----------
    const changed = () => { save(); build(); if (tab === 'estimate') drawEstimate(); };
    side.addEventListener('change', e => {
      const el = e.target, k = el.dataset.k, f = el.dataset.f, ref = el.dataset.ref; if (!k) return;
      const numv = () => { const v = parseFloat(el.value); return isFinite(v) && v >= 0 ? v : null; };
      if (k === 'preset') {
        const p = BATTERIES.find(x => x.id === el.value);
        st.battery = battery(p ? { preset: p.id, usable: st.battery.usable } : Object.assign({}, st.battery, { preset: 'custom' }));
        for (const x of ['capacity', 'volts', 'selfDischarge']) { const inp = side.querySelector(`[data-k="bat"][data-f="${x}"]`); if (inp) inp.value = st.battery[x]; }
      } else if (k === 'bat') {
        const v = numv(); if (v == null) { el.value = st.battery[f]; return; }
        st.battery[f] = f === 'usable' ? Math.min(100, v) : v;
        if (f === 'capacity' || f === 'volts') { st.battery.preset = 'custom'; const s = side.querySelector('[data-k="preset"]'); if (s) s.value = 'custom'; }
        st.battery = battery(st.battery);
      } else if (k === 'share') {
        st.shares = Object.assign({}, st.shares, { [f]: numv() || 0 });
        const sh = shares(st.shares); st.shares = { active: +(sh.active * 100).toFixed(4), radio: +(sh.radio * 100).toFixed(4) };
        side.querySelector('[data-k="share"][data-f="active"]').value = st.shares.active; side.querySelector('[data-k="share"][data-f="radio"]').value = st.shares.radio;
        q('#ppSleep').textContent = sig(sh.sleep * 100, 5);
      } else if (k === 'helper') { const v = numv(); if (v == null) { el.value = st.helper[f]; return; } st.helper[f] = v; save(); return; }
      else if (k === 'cur') {
        const v = parseI(el.value);
        if (v !== null && !isFinite(v)) { P.toast('Not a current. Write for example 4.7 mA, 12 uA or 0.5 (mA).', 4000); const c = M.consumers.find(x => x.ref === ref); el.value = c ? fmtI(c[f]) : ''; return; }
        (st.parts[ref] = st.parts[ref] || {})[f] = v; el.value = fmtI(v);
        const rb = [...side.querySelectorAll('[data-reset]')].find(b => b.dataset.reset === ref); if (rb) rb.style.display = '';
      } else if (k === 'rail') { (st.parts[ref] = st.parts[ref] || {}).rail = el.value; }
      else if (k === 'reg') {
        const o = st.regs[ref] = st.regs[ref] || {};
        if (f === 'regType') o.regType = el.value;
        else if (f === 'iq') { const v = parseI(el.value); if (v !== null && !isFinite(v)) { P.toast('Not a current. Write for example 55 uA.', 4000); el.value = ''; return; } o.iq = v; el.value = fmtI(v); }
        else if (f === 'eff') { const v = numv(); o.eff = Math.min(1, Math.max(0.01, (v || 88) / 100)); el.value = +(o.eff * 100).toFixed(1); }
        else if (f === 'vout') { const v = numv(); if (!v) { el.value = 3.3; o.vout = 3.3; } else o.vout = v; }
      }
      changed();
    });
    side.addEventListener('click', e => {
      const r = e.target.closest('[data-reset]');
      if (r) { delete st.parts[r.dataset.reset]; save(); build(); drawSide(); if (tab === 'estimate') drawEstimate(); return; }
      if (e.target.id === 'ppFill') { st.shares = duty(st.helper); st.helperOpen = true; save(); build(); drawSide(); if (tab === 'estimate') drawEstimate(); P.toast('Shares filled from the firmware numbers.', 2500); }
    });
    side.addEventListener('toggle', e => { if (e.target.id === 'ppHelper') st.helperOpen = e.target.open; }, true);

    drawSide(); drawMain();
    const timer = setInterval(() => { if (tab === 'measure' && meas.dirty) { meas.dirty = false; drawMeasStats(); } }, 250);
    return () => {
      simHook = null;
      closed = true; clearInterval(timer); disconnect();
      if (saveT) { clearTimeout(saveT); saveT = null; P.saveSettings('power', st); }
    };
  }

  return { consumers, estimate, suggest, model, battery, shares, duty, firmwareRate, parseLine, parseI, fmtI, open, BATTERIES, PARTS, REGS, SKETCH };
})();
if (typeof Pilots !== 'undefined') Pilots.register({
  id: 'power', name: 'PowerPilot', icon: '🔋', blurb: 'Battery life and where the power goes',
  long: 'Works out battery life from the parts and the firmware\'s duty cycle. With a cheap current sensor on USB it also measures the real current and shows where the power goes.',
  open: (root, P) => PowerPilot.open(root, P)
});
if (typeof module !== 'undefined') module.exports = PowerPilot;
