// More variety for make_dataset.mjs (data_v3): extra circuits, multi-turn conversations, multi-step edits, error
// recovery, the design audit flow and users who write in Arabic, French or Spanish. Every tool result still comes
// from running the real engine. make_dataset.mjs calls install(h) with its helpers and gets the new recipes / episodes.
export function install(h) {
  const { Engine, Model, Pcb, Ep, Skip, isErr, recipes, pick, int, chance, typo, nearE, nextE, fmtR, fmtC, ohm, farad, vname, sx, ercStep, pcbFlow, prebuilt, closers, pickRecipe, E12 } = h;

  // ---------------------------------------------------------------- languages
  // the user writes in another language: the request and the final answer are in that language (tool calls stay the same)
  const LANGS = ['fr', 'es', 'ar'];
  const T = {
    done: { en: s => `Done: ${s}. ERC is clean.`, fr: s => `C'est fait : ${s}. L'ERC ne signale aucune erreur.`, es: s => `Listo: ${s}. El ERC no muestra errores.`, ar: s => `تم: ${s}. فحص ERC بدون أخطاء.` },
    pcb: { en: (w, h, n) => `PCB done: ${w} × ${h} mm, all ${n} nets routed.`, fr: (w, h, n) => `PCB terminé : ${w} × ${h} mm, les ${n} réseaux sont routés.`, es: (w, h, n) => `PCB lista: ${w} × ${h} mm, las ${n} redes están ruteadas.`, ar: (w, h, n) => `اللوحة جاهزة: ${w} × ${h} مم، وتم توصيل جميع المسارات (${n}).` },
  };
  const ASK = {
    led: { fr: (c, V) => `Ajoute une LED ${c} avec sa résistance, alimentée en ${V} V`, es: (c, V) => `Agrega un LED ${c} con su resistencia a ${V} V`, ar: (c, V) => `أضف ليد ${c} مع مقاومة على جهد ${V} فولت` },
    divider: { fr: (a, b) => `Fais un pont diviseur de ${a} V vers ${b} V`, es: (a, b) => `Haz un divisor de voltaje de ${a} V a ${b} V`, ar: (a, b) => `اعمل مقسم جهد من ${a} فولت إلى ${b} فولت` },
    rc: { fr: f => `Filtre passe-bas RC avec une coupure à ${f} Hz`, es: f => `Filtro paso bajo RC con corte en ${f} Hz`, ar: f => `فلتر تمرير منخفض RC بتردد قطع ${f} هرتز` },
    buzzer: { fr: V => `Ajoute un buzzer piloté par un transistor depuis un GPIO, alimentation ${V} V`, es: V => `Agrega un zumbador con transistor desde un GPIO, ${V} V`, ar: V => `أضف بازر يعمل بترانزستور من منفذ GPIO على ${V} فولت` },
    zener: { fr: v => `Référence de tension avec une zener de ${v} V`, es: v => `Referencia de voltaje con un zener de ${v} V`, ar: v => `مرجع جهد باستخدام زينر ${v} فولت` },
    pot: { fr: () => `Potentiomètre vers une entrée ADC avec un filtre`, es: () => `Potenciómetro a una entrada ADC con filtro`, ar: () => `بوتنشيوميتر متصل بمدخل ADC مع فلتر` },
  };
  const colorWord = { fr: { red: 'rouge', green: 'verte', blue: 'bleue', yellow: 'jaune', white: 'blanche', orange: 'orange' }, es: { red: 'rojo', green: 'verde', blue: 'azul', yellow: 'amarillo', white: 'blanco', orange: 'naranja' }, ar: { red: 'أحمر', green: 'أخضر', blue: 'أزرق', yellow: 'أصفر', white: 'أبيض', orange: 'برتقالي' } };
  // non-native English: dropped articles, "for me", wrong verb forms — how many users really type
  const nonNative = (R, s) => !chance(R, 0.25) ? s : pick(R, [
    t => 'please ' + t.replace(/^(Add|Make|I need|I want)\s+/i, '').replace(/^a\s+/i, '') + ' for me',
    t => 'i want make ' + t.replace(/^(Add|Make|I need|I want)\s+(a\s+)?/i, ''),
    t => t.replace(/\ba\s+/gi, '').replace(/\bthe\s+/gi, '') + ' pls',
    t => 'can you do ' + t.replace(/^(Add|Make|I need|I want)\s+/i, '').toLowerCase() + '?',
  ])(s);
  const ask = (ep, R, en, key, ...a) => {
    if (ep.lang && ep.lang !== 'en' && ASK[key] && ASK[key][ep.lang]) { ep.translated = true; return ep.user(ASK[key][ep.lang](...a)); }
    ep.user(typo(R, nonNative(R, pick(R, en))));
  };

  // ---------------------------------------------------------------- extra circuits (built-in parts only: offline)
  Object.assign(recipes, {
    async revPolarity(ep, R) {
      const Vin = pick(R, [9, 12, 12, 7.5]), reg = pick(R, ['AMS1117-3.3', 'LM7805', 'AMS1117-5.0', 'LM317']), Vo = /3\.3/.test(reg) ? 3.3 : 5, d = pick(R, ['SS34', 'SS14', 'SS54']);
      ask(ep, R, [`${Vin} V input with reverse polarity protection and a ${Vo} V regulator (${reg})`, `protect my ${Vin}V input against reversed battery, then regulate to ${Vo}V`, `add polarity protection diode + ${reg} with caps`], 'none');
      const add = await ep.one('add_components', { components: [{ type: 'connector', value: 'DC_IN', pins: ['VIN', 'GND'], x: sx(0), y: 120 }, { type: 'schottky', value: d, footprint: 'SOD123', x: sx(1), y: 120 }, { type: 'capacitor_polarized', value: '47u', x: sx(2), y: 220 }, { type: 'regulator', value: reg, x: sx(3), y: 120 }, { type: 'capacitor', value: '10u', footprint: '0805', x: sx(4), y: 220 }, { type: 'capacitor', value: '100n', footprint: '0603', x: sx(5), y: 220 }] },
        `Series ${d} Schottky: a reversed supply is blocked; drop ≈ 0.4 V, so the ${reg} sees ≈ ${(Vin - 0.4).toFixed(1)} V. P(reg) = (${(Vin - 0.4).toFixed(1)} − ${Vo}) × I — check it at your load current. 47 µF bulk in, 10 µF + 100 nF out.`);
      if (isErr(add)) throw new Skip();
      const [J, D, Cb, U, Co, Cf] = add.map(a => a.ref), out = vname(Vo);
      const c = await ep.one('connect', { connections: [{ net: 'VIN_RAW', pins: [J + '.VIN', D + '.A'] }, { net: 'VIN', pins: [D + '.K', Cb + '.+', U + '.IN'] }, { net: out, pins: [U + '.OUT', Co + '.1', Cf + '.1'] }, { net: 'GND', pins: [J + '.GND', Cb + '.-', U + '.GND', Co + '.2', Cf + '.2'] }] });
      if (isErr(c)) throw new Skip();
      return { summary: `${D} ${d} reverse-polarity diode, ${U} ${reg} → ${out}, ${Cb} 47 µF / ${Co} 10 µF / ${Cf} 100 nF`, bom: [[D, d], [U, reg]], net: out };
    },
    async buzzer(ep, R) {
      const V = pick(R, [5, 12, 3.3]), Vio = pick(R, [3.3, 5]), Rb = nearE((Vio - 0.7) / 0.002, E12);
      ask(ep, R, [`Add a buzzer driven by an NPN transistor from a ${Vio} V GPIO, buzzer supply ${V} V`, `buzzer circuit with transistor and diode`, `beeper on gpio pin, ${V}v`], 'buzzer', V);
      const add = await ep.one('add_components', { components: [{ type: 'connector', value: 'CTRL', pins: ['GPIO', 'GND'], x: sx(0), y: 200 }, { type: 'resistor', value: fmtR(Rb), x: sx(1), y: 200 }, { type: 'npn', value: 'MMBT3904', footprint: 'SOT23', x: sx(2), y: 200 }, { type: 'buzzer', value: 'BUZZER', x: sx(3), y: 80 }, { type: 'diode', value: '1N4148W', footprint: 'SOD123', x: sx(4), y: 80, rot: 90 }, { type: 'connector', value: 'PWR', pins: [vname(V), 'GND'], x: sx(5), y: 80 }] },
        `Ib ≈ 2 mA saturates the MMBT3904 for a ~30 mA buzzer: Rb = (${Vio} − 0.7) / 0.002 ≈ ${Math.round((Vio - 0.7) / 0.002)} Ω → ${ohm(Rb)}. 1N4148W across the buzzer for its coil.`);
      if (isErr(add)) throw new Skip();
      const [J, Rr, Q, B, D, P] = add.map(a => a.ref);
      const c = await ep.one('connect', { connections: [{ net: 'GPIO', pins: [J + '.GPIO', Rr + '.1'] }, { net: 'Q_B', pins: [Rr + '.2', Q + '.B'] }, { net: vname(V), pins: [P + '.' + vname(V), B + '.+', D + '.K'] }, { net: 'BUZ_N', pins: [B + '.-', D + '.A', Q + '.C'] }, { net: 'GND', pins: [Q + '.E', J + '.GND', P + '.GND'] }] });
      if (isErr(c)) throw new Skip();
      return { summary: `${Q} MMBT3904 drives buzzer ${B} from ${vname(V)}, ${Rr} = ${ohm(Rb)}, flyback ${D}`, bom: [[B, 'buzzer'], [Q, 'MMBT3904']] };
    },
    async relayDriver(ep, R) {
      const V = pick(R, [5, 12, 24]), led = chance(R, 0.5);
      ask(ep, R, [`Relay driver for a ${V} V relay coil from a microcontroller pin, with flyback diode${led ? ' and a status LED' : ''}`, `drive ${V}v relay with mosfet${led ? ' + indicator led' : ''}`, `relay output stage (${V} V coil)`], 'none');
      const rl = nextE((V - 2) / 0.005);
      const comps = [{ type: 'connector', value: 'CTRL', pins: ['GPIO', 'GND'], x: sx(0), y: 220 }, { type: 'resistor', value: '100', x: sx(1), y: 220 }, { type: 'resistor', value: '100k', x: sx(1), y: 320 }, { type: 'nmos', value: 'AO3400A', footprint: 'SOT23', x: sx(2), y: 220 }, { type: 'connector', value: 'RELAY', pins: ['COIL+', 'COIL-'], x: sx(3), y: 80 }, { type: 'diode', value: '1N4007', footprint: 'SOD123', x: sx(4), y: 80, rot: 90 }];
      if (led) comps.push({ type: 'resistor', value: fmtR(rl), x: sx(4), y: 200 }, { type: 'led', value: 'GREEN', x: sx(5), y: 200 });
      const add = await ep.one('add_components', { components: comps }, `AO3400A low-side switch (logic level), 100 Ω gate, 100 kΩ pull-down keeps the relay off at reset; 1N4007 across the coil clamps the turn-off spike.${led ? ` LED in parallel with the coil: (${V} − 2) / 5 mA → ${ohm(rl)}.` : ''}`);
      if (isErr(add)) throw new Skip();
      const [J, Rg, Rp, Q, K, D, Rl, L] = add.map(a => a.ref), pv = vname(V);
      const nets = [{ net: 'GPIO', pins: [J + '.GPIO', Rg + '.1'] }, { net: 'GATE', pins: [Rg + '.2', Rp + '.1', Q + '.G'] }, { net: 'GND', pins: [Rp + '.2', Q + '.S', J + '.GND'] }, { net: pv, pins: [K + '.COIL+', D + '.K'].concat(led ? [Rl + '.1'] : []) }, { net: 'COIL_N', pins: [K + '.COIL-', D + '.A', Q + '.D'].concat(led ? [L + '.K'] : []) }];
      if (led) nets.push({ net: 'LED_A', pins: [Rl + '.2', L + '.A'] });
      const c = await ep.one('connect', { connections: nets }); if (isErr(c)) throw new Skip();
      return { summary: `${Q} AO3400A drives relay ${K} (${V} V) with flyback ${D}${led ? ', status LED ' + L : ''}`, bom: [[Q, 'AO3400A'], [D, '1N4007']] };
    },
    async hbridge(ep, R) {
      const V = pick(R, [6, 9, 12]);
      ask(ep, R, [`Discrete H-bridge for a small ${V} V DC motor (2 P-MOSFETs high side, 2 N-MOSFETs low side)`, `h bridge with mosfets for dc motor ${V}V`, `motor driver forward/reverse with 4 mosfets`], 'none');
      const add = await ep.one('add_components', { components: [{ type: 'pmos', value: 'AO3401A', footprint: 'SOT23', x: sx(1), y: 60 }, { type: 'pmos', value: 'AO3401A', footprint: 'SOT23', x: sx(3), y: 60 }, { type: 'nmos', value: 'AO3400A', footprint: 'SOT23', x: sx(1), y: 260 }, { type: 'nmos', value: 'AO3400A', footprint: 'SOT23', x: sx(3), y: 260 }, { type: 'connector', value: 'MOTOR', pins: ['M+', 'M-'], x: sx(2), y: 160 }, { type: 'connector', value: 'CTRL', pins: ['HA', 'HB', 'LA', 'LB', 'GND'], x: sx(0), y: 160 }, { type: 'connector', value: 'PWR', pins: [vname(V), 'GND'], x: sx(4), y: 160 }, { type: 'capacitor_polarized', value: '100u', x: sx(4), y: 260 }] },
        `Q1/Q2 high side (P-MOS, on when the gate is pulled low), Q3/Q4 low side. Never turn on the high and low switch of one side together (shoot-through). Note: at ${V} V the P-MOS gates need a level shifter if the MCU runs at 3.3 V; 100 µF bulk across the supply.`);
      if (isErr(add)) throw new Skip();
      const [Q1, Q2, Q3, Q4, M, J, P, C] = add.map(a => a.ref), pv = vname(V);
      const c = await ep.one('connect', { connections: [{ net: pv, pins: [Q1 + '.S', Q2 + '.S', P + '.' + pv, C + '.+'] }, { net: 'GND', pins: [Q3 + '.S', Q4 + '.S', P + '.GND', C + '.-', J + '.GND'] }, { net: 'MOT_A', pins: [Q1 + '.D', Q3 + '.D', M + '.M+'] }, { net: 'MOT_B', pins: [Q2 + '.D', Q4 + '.D', M + '.M-'] }, { net: 'HA', pins: [J + '.HA', Q1 + '.G'] }, { net: 'HB', pins: [J + '.HB', Q2 + '.G'] }, { net: 'LA', pins: [J + '.LA', Q3 + '.G'] }, { net: 'LB', pins: [J + '.LB', Q4 + '.G'] }] });
      if (isErr(c)) throw new Skip();
      return { summary: `H-bridge ${Q1}/${Q2} AO3401A high side, ${Q3}/${Q4} AO3400A low side, motor on ${M}, ${C} 100 µF`, bom: [[Q1, 'AO3401A'], [Q3, 'AO3400A']] };
    },
    async usbcPower(ep, R) {
      const fuse = pick(R, ['500mA', '750mA', '1A']), tvs = chance(R, 0.6);
      ask(ep, R, ['USB-C power input (5 V sink) with the CC resistors' + (tvs ? ', a TVS diode' : '') + ' and a polyfuse', 'usb c 5v input, cc pulldowns, fuse', 'Add USB-C power: VBUS, GND, CC1/CC2 5.1k to ground'], 'none');
      const comps = [{ type: 'connector', value: 'USB_C', pins: ['VBUS', 'CC1', 'CC2', 'GND'], x: sx(0), y: 150 }, { type: 'resistor', value: '5.1k', x: sx(1), y: 260 }, { type: 'resistor', value: '5.1k', x: sx(1) + 60, y: 260 }, { type: 'fuse', value: fuse, x: sx(2), y: 100 }, { type: 'capacitor', value: '10u', footprint: '0805', x: sx(3), y: 220 }];
      if (tvs) comps.push({ type: 'zener', value: 'SMAJ5.0A', footprint: 'SOD123', x: sx(3), y: 120, rot: 90 });
      const add = await ep.one('add_components', { components: comps }, `A USB-C sink needs its own 5.1 kΩ from CC1 and from CC2 to GND, or C-to-C chargers give no 5 V. ${fuse} resettable fuse after VBUS, 10 µF bulk${tvs ? ', SMAJ5.0A TVS against surges' : ''}.`);
      if (isErr(add)) throw new Skip();
      const [J, R1, R2, F, C, Z] = add.map(a => a.ref);
      const c = await ep.one('connect', { connections: [{ net: 'VBUS', pins: [J + '.VBUS', F + '.1'] }, { net: '+5V', pins: [F + '.2', C + '.1'].concat(Z ? [Z + '.K'] : []) }, { net: 'CC1', pins: [J + '.CC1', R1 + '.1'] }, { net: 'CC2', pins: [J + '.CC2', R2 + '.1'] }, { net: 'GND', pins: [J + '.GND', R1 + '.2', R2 + '.2', C + '.2'].concat(Z ? [Z + '.A'] : []) }] });
      if (isErr(c)) throw new Skip();
      return { summary: `USB-C ${J} with ${R1}/${R2} 5.1 kΩ on CC1/CC2, ${F} ${fuse} polyfuse → +5V, ${C} 10 µF${Z ? ', TVS ' + Z : ''}`, bom: [[F, fuse + ' PTC']], net: '+5V' };
    },
    async rgbLed(ep, R) {
      const V = pick(R, [3.3, 5]), mA = pick(R, [5, 10]), vf = { RED: 2.0, GREEN: 2.1, BLUE: 3.0 };
      ask(ep, R, [`RGB indicator: red, green and blue LEDs each on its own GPIO with resistors (${V} V logic, ${mA} mA)`, `3 leds red green blue from mcu pins`, `rgb status led with resistors`], 'none');
      const rs = Object.fromEntries(Object.entries(vf).map(([k, f]) => [k, nextE(Math.max(10, (V - f) / (mA / 1000)))]));
      if (V - vf.BLUE < 0.25) throw new Skip();
      const add = await ep.one('add_components', { components: [{ type: 'connector', value: 'MCU', pins: ['R', 'G', 'B', 'GND'], x: sx(0), y: 150 }].concat(['RED', 'GREEN', 'BLUE'].flatMap((k, i) => [{ type: 'resistor', value: fmtR(rs[k]), x: sx(1), y: 60 + i * 100 }, { type: 'led', value: k, x: sx(2), y: 60 + i * 100 }])) },
        `Per colour R = (${V} − Vf) / ${mA} mA: red ${ohm(rs.RED)}, green ${ohm(rs.GREEN)}, blue ${ohm(rs.BLUE)} (blue has the highest Vf ≈ 3 V${V === 3.3 ? ', so it is dimmer at 3.3 V' : ''}).`);
      if (isErr(add)) throw new Skip();
      const [J, Ra, La, Rg, Lg, Rb, Lb] = add.map(a => a.ref);
      const c = await ep.one('connect', { connections: [{ net: 'LED_R', pins: [J + '.R', Ra + '.1'] }, { net: 'LED_G', pins: [J + '.G', Rg + '.1'] }, { net: 'LED_B', pins: [J + '.B', Rb + '.1'] }, { net: 'R_A', pins: [Ra + '.2', La + '.A'] }, { net: 'G_A', pins: [Rg + '.2', Lg + '.A'] }, { net: 'B_A', pins: [Rb + '.2', Lb + '.A'] }, { net: 'GND', pins: [La + '.K', Lg + '.K', Lb + '.K', J + '.GND'] }] });
      if (isErr(c)) throw new Skip();
      return { summary: `RGB: ${La}/${Lg}/${Lb} with ${Ra} ${ohm(rs.RED)}, ${Rg} ${ohm(rs.GREEN)}, ${Rb} ${ohm(rs.BLUE)}`, bom: [[La, 'red LED'], [Lg, 'green LED'], [Lb, 'blue LED']] };
    },
    async pot(ep, R) {
      const val = pick(R, ['10k', '10k', '5k', '50k']), V = pick(R, [3.3, 5]);
      ask(ep, R, [`Potentiometer (${val}) to an ADC input with a small RC filter, ${V} V`, `knob to analog pin, ${val} pot`, `add a pot for reading position on ADC`], 'pot');
      const add = await ep.one('add_components', { components: [{ type: 'potentiometer', value: val, x: sx(1), y: 150 }, { type: 'resistor', value: '1k', x: sx(2), y: 150 }, { type: 'capacitor', value: '100n', x: sx(3), y: 230 }, { type: 'connector', value: 'ADC', pins: ['VCC', 'AIN', 'GND'], x: sx(0), y: 150 }] },
        `Pot ends across ${V} V and GND, wiper → 1 kΩ + 100 nF to the ADC (fc ≈ ${(1 / (2 * Math.PI * 1e3 * 100e-9)).toFixed(0)} Hz) to remove noise and give the ADC sample cap a charge reservoir.`);
      if (isErr(add)) throw new Skip();
      const [P, Rr, C, J] = add.map(a => a.ref);
      const c = await ep.one('connect', { connections: [{ net: vname(V), pins: [J + '.VCC', P + '.1'] }, { net: 'POT_W', pins: [P + '.W', Rr + '.1'] }, { net: 'AIN', pins: [Rr + '.2', C + '.1', J + '.AIN'] }, { net: 'GND', pins: [P + '.3', C + '.2', J + '.GND'] }] });
      if (isErr(c)) throw new Skip();
      return { summary: `${P} ${val} pot, wiper filtered by ${Rr} 1 kΩ / ${C} 100 nF into AIN`, bom: [[P, val + ' pot']] };
    },
    async crystal(ep, R) {
      const f = pick(R, ['8MHz', '16MHz', '12MHz', '32.768kHz', '25MHz']), CL = pick(R, [8, 10, 12, 18, 20]), Cs = pick(R, [3, 4, 5]);
      const Cl = Math.round(2 * (CL - Cs)), cv = [6, 8, 10, 12, 15, 18, 20, 22, 27, 33].reduce((a, b) => Math.abs(b - Cl) < Math.abs(a - Cl) ? b : a);
      ask(ep, R, [`Add a ${f} crystal with load capacitors for my MCU (CL = ${CL} pF)`, `crystal ${f} cl ${CL}pF, what caps? add it`, `oscillator crystal ${f} on XIN/XOUT`], 'none');
      const add = await ep.one('add_components', { components: [{ type: 'connector', value: 'MCU', pins: ['XIN', 'XOUT', 'GND'], x: sx(0), y: 150 }, { type: 'crystal', value: f, x: sx(1), y: 150 }, { type: 'capacitor', value: cv + 'p', x: sx(1) - 40, y: 250 }, { type: 'capacitor', value: cv + 'p', x: sx(1) + 40, y: 250 }] },
        `C1 = C2 = 2 · (CL − Cstray) = 2 · (${CL} − ${Cs}) = ${Cl} pF → ${cv} pF. Keep the crystal and caps right at the MCU pins with a ground guard.`);
      if (isErr(add)) throw new Skip();
      const [J, X, C1, C2] = add.map(a => a.ref);
      const c = await ep.one('connect', { connections: [{ net: 'XIN', pins: [J + '.XIN', X + '.1', C1 + '.1'] }, { net: 'XOUT', pins: [J + '.XOUT', X + '.2', C2 + '.1'] }, { net: 'GND', pins: [C1 + '.2', C2 + '.2', J + '.GND'] }] });
      if (isErr(c)) throw new Skip();
      return { summary: `${X} ${f} with ${C1}/${C2} = ${cv} pF load caps`, bom: [[X, f + ' crystal']] };
    },
    async comparator(ep, R) {
      const V = pick(R, [5, 3.3, 12]), Vth = +(V * pick(R, [0.3, 0.5, 0.4, 0.6])).toFixed(2), R2 = 10e3, R1 = nearE(R2 * (V / Vth - 1));
      ask(ep, R, [`Comparator with an op-amp: output high when the input goes above ${Vth} V (${V} V supply), with hysteresis`, `threshold detector at ${Vth}v using lm358`, `compare a sensor voltage to ${Vth} V`], 'none');
      const add = await ep.one('add_components', { components: [{ type: 'opamp', value: 'LM393', x: sx(2), y: 150 }, { type: 'resistor', value: fmtR(R1), x: sx(1), y: 60 }, { type: 'resistor', value: fmtR(R2), x: sx(1), y: 260 }, { type: 'resistor', value: '1M', x: sx(2), y: 40 }, { type: 'resistor', value: '10k', x: sx(3), y: 60 }, { type: 'capacitor', value: '100n', x: sx(3), y: 260 }, { type: 'connector', value: 'IO', pins: ['VCC', 'IN', 'OUT', 'GND'], x: sx(0), y: 150 }] },
        `Reference divider: Vref = ${V} · ${fmtR(R2)} / (${fmtR(R1)} + ${fmtR(R2)}) ≈ ${(V * R2 / (R1 + R2)).toFixed(2)} V on IN−; 1 MΩ from OUT to IN− adds a little hysteresis; 10 kΩ pull-up (open-collector output).`);
      if (isErr(add)) throw new Skip();
      const [U, Ra, Rb, Rh, Rp, C, J] = add.map(a => a.ref), pv = vname(V);
      const c = await ep.one('connect', { connections: [{ net: pv, pins: [J + '.VCC', Ra + '.1', Rp + '.1', U + '.7', C + '.1'] }, { net: 'VREF', pins: [Ra + '.2', Rb + '.1', U + '.2', Rh + '.1'] }, { net: 'CMP_IN', pins: [J + '.IN', U + '.3'] }, { net: 'CMP_OUT', pins: [U + '.6', Rh + '.2', Rp + '.2', J + '.OUT'] }, { net: 'GND', pins: [Rb + '.2', U + '.4', C + '.2', J + '.GND'] }] });
      if (isErr(c)) throw new Skip();
      return { summary: `${U} comparator, threshold ≈ ${(V * R2 / (R1 + R2)).toFixed(2)} V (${Ra}/${Rb}), hysteresis ${Rh} 1 MΩ, pull-up ${Rp}`, bom: [[U, 'LM393']] };
    },
    async invAmp(ep, R) {
      const G = pick(R, [2, 4.7, 10, 22]), Rin = pick(R, [10e3, 4.7e3]), Rf = nearE(Rin * G);
      ask(ep, R, [`Inverting amplifier with gain −${G} (dual ±12 V supply)`, `inverting opamp x${G}`, `op amp inverting stage, gain ${G}`], 'none');
      const add = await ep.one('add_components', { components: [{ type: 'opamp', value: 'TL071', x: sx(2), y: 150 }, { type: 'resistor', value: fmtR(Rin), x: sx(1), y: 120 }, { type: 'resistor', value: fmtR(Rf), x: sx(2), y: 40 }, { type: 'capacitor', value: '100n', x: sx(3), y: 60 }, { type: 'capacitor', value: '100n', x: sx(3), y: 260 }, { type: 'connector', value: 'IO', pins: ['IN', 'OUT', '+12V', '-12V', 'GND'], x: sx(0), y: 150 }] },
        `Gain = −Rf / Rin = −${fmtR(Rf)} / ${fmtR(Rin)} = −${(Rf / Rin).toFixed(2)}; IN+ to GND; 100 nF on each rail.`);
      if (isErr(add)) throw new Skip();
      const [U, Ri, Rf_, C1, C2, J] = add.map(a => a.ref);
      const c = await ep.one('connect', { connections: [{ net: 'AMP_IN', pins: [J + '.IN', Ri + '.1'] }, { net: 'SUM', pins: [Ri + '.2', Rf_ + '.1', U + '.2'] }, { net: 'AMP_OUT', pins: [U + '.6', Rf_ + '.2', J + '.OUT'] }, { net: '+12V', pins: [J + '.+12V', U + '.7', C1 + '.1'] }, { net: '-12V', pins: [J + '.-12V', U + '.4', C2 + '.2'] }, { net: 'GND', pins: [U + '.3', C1 + '.2', C2 + '.1', J + '.GND'] }] });
      if (isErr(c)) throw new Skip();
      return { summary: `${U} TL071 inverting, ${Ri} = ${ohm(Rin)}, ${Rf_} = ${ohm(Rf)} (gain −${(Rf / Rin).toFixed(2)})`, bom: [[U, 'TL071']] };
    },
    async zenerRef(ep, R) {
      const Vz = pick(R, [3.3, 5.1, 2.7, 4.7]), Vin = pick(R, [9, 12, 5].filter(v => v > Vz + 1.5)), Iz = pick(R, [5, 10]), Rv = nearE((Vin - Vz) / (Iz / 1000));
      ask(ep, R, [`Simple ${Vz} V zener reference from ${Vin} V (${Iz} mA)`, `zener regulator ${Vz}v from ${Vin}v`, `make ${Vz} V reference with a zener diode`], 'zener', Vz);
      const add = await ep.one('add_components', { components: [{ type: 'connector', value: 'IN', pins: ['VIN', 'GND'], x: sx(0), y: 120 }, { type: 'resistor', value: fmtR(Rv), x: sx(1), y: 120 }, { type: 'zener', value: Vz + 'V', footprint: 'SOD123', x: sx(2), y: 200, rot: 90 }, { type: 'capacitor', value: '100n', x: sx(3), y: 200 }, { type: 'connector', value: 'REF', pins: ['VREF', 'GND'], x: sx(4), y: 120 }] },
        `R = (${Vin} − ${Vz}) / ${Iz} mA = ${Math.round((Vin - Vz) / (Iz / 1000))} Ω → ${ohm(Rv)}; P(R) = ${((Vin - Vz) * Iz / 1000).toFixed(3)} W, P(Z) = ${(Vz * Iz / 1000).toFixed(3)} W.`);
      if (isErr(add)) throw new Skip();
      const [J, Rr, Z, C, K] = add.map(a => a.ref);
      const c = await ep.one('connect', { connections: [{ net: 'VIN', pins: [J + '.VIN', Rr + '.1'] }, { net: 'VREF', pins: [Rr + '.2', Z + '.K', C + '.1', K + '.VREF'] }, { net: 'GND', pins: [J + '.GND', Z + '.A', C + '.2', K + '.GND'] }] });
      if (isErr(c)) throw new Skip();
      return { summary: `${Z} ${Vz} V zener with ${Rr} = ${ohm(Rv)} from ${Vin} V, ${C} 100 nF`, bom: [[Z, Vz + ' V zener']] };
    },
    async buck(ep, R) {
      const Vin = pick(R, [12, 24, 9]), Vo = pick(R, [5, 3.3]), L = pick(R, ['10u', '22u', '15u']);
      ask(ep, R, [`Input filter and output stage for a ${Vin} V → ${Vo} V buck module: input bulk cap, inductor, output caps (module as a 4-pin header)`, `buck converter section ${Vin}v to ${Vo}v with LC output filter`, `power stage: buck module header + caps`], 'none');
      const add = await ep.one('add_components', { components: [{ type: 'connector', value: 'BUCK', pins: ['VIN', 'GND', 'VOUT', 'GND2'], x: sx(1), y: 150 }, { type: 'capacitor_polarized', value: '100u', x: sx(0), y: 250 }, { type: 'inductor', value: L, x: sx(2), y: 120 }, { type: 'capacitor', value: '22u', footprint: '1206', x: sx(3), y: 250 }, { type: 'capacitor', value: '100n', x: sx(3) + 60, y: 250 }, { type: 'connector', value: 'PWR_IN', pins: ['VIN', 'GND'], x: sx(0), y: 120 }] },
        `100 µF bulk at the input, ${L}H + 22 µF + 100 nF second-stage LC filter on the output to cut switching ripple (f0 = 1 / (2π√(LC)) ≈ ${(1 / (2 * Math.PI * Math.sqrt(parseFloat(L) * 1e-6 * 22e-6)) / 1000).toFixed(1)} kHz).`);
      if (isErr(add)) throw new Skip();
      const [U, Ci, Lf, Co, Cf, J] = add.map(a => a.ref), out = vname(Vo);
      const c = await ep.one('connect', { connections: [{ net: 'VIN', pins: [J + '.VIN', U + '.VIN', Ci + '.+'] }, { net: 'BUCK_OUT', pins: [U + '.VOUT', Lf + '.1'] }, { net: out, pins: [Lf + '.2', Co + '.1', Cf + '.1'] }, { net: 'GND', pins: [J + '.GND', U + '.GND', U + '.GND2', Ci + '.-', Co + '.2', Cf + '.2'] }] });
      if (isErr(c)) throw new Skip();
      return { summary: `buck module ${U} (${Vin} → ${Vo} V), ${Ci} 100 µF in, ${Lf} ${L}H + ${Co} 22 µF / ${Cf} 100 nF output filter → ${out}`, bom: [[Lf, L + 'H inductor']], net: out };
    },
  });
  h.RECIPE_W.push(['revPolarity', 2], ['buzzer', 2], ['relayDriver', 2], ['hbridge', 1], ['usbcPower', 2], ['rgbLed', 2], ['pot', 2], ['crystal', 2], ['comparator', 1], ['invAmp', 1], ['zenerRef', 2], ['buck', 1]);
  // recipes whose request has a translation (other languages only use these)
  const LANG_RECIPES = ['led', 'divider', 'rc', 'buzzer', 'zenerRef', 'pot'];
  // led / divider / rc ask in English inside make_dataset.mjs: translate their first user message afterwards
  const retarget = (ep, R, k) => {
    if (!ep.lang || ep.lang === 'en' || !['led', 'divider', 'rc'].includes(k)) return;
    const u = ep.msgs[0], t = u.content, L = ep.lang;
    try { retarget1(k, u, t, L); } finally { if (u.content !== t) ep.translated = true; }
  };
  const retarget1 = (k, u, t, L) => {
    if (k === 'led') { const c = (/(red|green|yellow|blue|white|orange)/i.exec(t) || [, 'red'])[1].toLowerCase(), V = (/(\d+(?:\.\d+)?)\s*v/i.exec(t) || [, '5'])[1]; u.content = ASK.led[L](colorWord[L][c] || c, V); }
    if (k === 'divider') { const n = [...t.matchAll(/(\d+(?:\.\d+)?)\s*v/gi)].map(m => m[1]); if (n.length >= 2) u.content = ASK.divider[L](n[0], n[1]); }
    if (k === 'rc') { const f = (/(\d+(?:\.\d+)?)\s*(k?)hz/i.exec(t)); if (f) u.content = ASK.rc[L](f[2] ? +f[1] * 1000 : f[1]); }
  };

  // ---------------------------------------------------------------- follow-up turns (multi-turn conversations)
  // each one: a user message about the CURRENT design and the calls that do it; returns a short answer or throws Skip
  const FOLLOW = {
    async value(ep, R) {
      const rs = Model.S.components.filter(c => c.type === 'resistor'); if (!rs.length) throw new Skip();
      const c = pick(R, rs), v = fmtR(nearE(pick(R, [220, 330, 470, 1e3, 2.2e3, 4.7e3, 10e3, 22e3, 47e3].filter(x => fmtR(x) !== c.value))));
      ep.user(typo(R, pick(R, [`change ${c.ref} to ${v}`, `${c.ref} should be ${v}`, `now make ${c.ref} ${v}Ω`, `can you set ${c.ref} = ${v}?`])));
      const u = await ep.one('update_component', { ref: c.ref, value: v }); if (isErr(u)) throw new Skip();
      return `${c.ref} is now ${v} Ω.`;
    },
    async multiValue(ep, R) {
      const cs = Model.S.components.filter(c => ['resistor', 'capacitor'].includes(c.type)); if (cs.length < 2) throw new Skip();
      const sel = cs.slice(0, int(R, 2, Math.min(4, cs.length))), nv = sel.map(c => c.type === 'resistor' ? fmtR(nearE(pick(R, [470, 1e3, 2.2e3, 4.7e3, 10e3, 100e3]))) : pick(R, ['100n', '1u', '10n', '4.7u']));
      ep.user(typo(R, `change ${sel.map((c, i) => `${c.ref} to ${nv[i]}`).join(', ')}`));
      const out = await ep.call(sel.map((c, i) => ['update_component', { ref: c.ref, value: nv[i] }])); if (out.some(isErr)) throw new Skip();
      return `Updated: ${sel.map((c, i) => `${c.ref} = ${nv[i]}`).join(', ')}.`;
    },
    async footprint(ep, R) {
      const fp = pick(R, ['0402', '0805', '1206']), cs = Model.S.components.filter(c => ['resistor', 'capacitor'].includes(c.type) && c.footprint !== fp); if (!cs.length) throw new Skip();
      ep.user(typo(R, pick(R, [`use ${fp} for the passives`, `all resistors and caps in ${fp} please`, `switch R and C footprints to ${fp}`])));
      const out = await ep.call(cs.map(c => ['update_component', { ref: c.ref, footprint: fp }])); if (out.some(isErr)) throw new Skip();
      return `${cs.map(c => c.ref).join(', ')} now use ${fp}.`;
    },
    async rename(ep, R) {
      const ns = Object.keys(Model.S.nets).filter(n => !Model.isPower(n)); if (!ns.length) throw new Skip();
      const n = pick(R, ns), to = pick(R, ['SIG', 'SENSE', 'CTRL', 'DATA', 'ADC_IN', 'PWM', 'EN', 'STATUS']) + (chance(R, 0.5) ? '_' + int(R, 1, 3) : '');
      if (Model.S.nets[to]) throw new Skip();
      ep.user(typo(R, pick(R, [`rename ${n} to ${to}`, `call net ${n} "${to}" instead`, `${n} → ${to}`])));
      const u = await ep.one('rename_net', { from: n, to }); if (isErr(u)) throw new Skip();
      return `Net ${n} is now ${to}.`;
    },
    async decap(ep, R) {
      const pn = Object.keys(Model.S.nets).find(n => Model.isPower(n) && !Model.isGround(n)); if (!pn || !Model.S.nets.GND) throw new Skip();
      ep.user(typo(R, pick(R, [`add a 100n decoupling cap on ${pn}`, `also add decoupling to ${pn}`, `put 10uF + 100nF on ${pn}`])));
      const two = /10uF/i.test(ep.msgs[ep.msgs.length - 1].content);
      const a = await ep.one('add_components', { components: [{ type: 'capacitor', value: '100n', footprint: '0603', x: 100, y: 420 }].concat(two ? [{ type: 'capacitor', value: '10u', footprint: '0805', x: 160, y: 420 }] : []) }); if (isErr(a)) throw new Skip();
      const refs = a.map(x => x.ref), c = await ep.one('connect', { connections: [{ net: pn, pins: refs.map(r => r + '.1') }, { net: 'GND', pins: refs.map(r => r + '.2') }] }); if (isErr(c)) throw new Skip();
      await ercStep(ep);
      return `${refs.join(' + ')} added between ${pn} and GND; ERC clean.`;
    },
    // a part between two pins: disconnect, add, connect both sides
    async insert(ep, R) {
      const S = Model.S, idx = Model.pinIndex(), led = S.components.find(c => c.type === 'led');
      if (!led) throw new Skip();
      const a = Model.pinsWorld(led).find(p => p.name === 'A'), n = idx[a.key]; if (!n) throw new Skip();
      ep.user(typo(R, pick(R, [`put a 0R jumper in series with ${led.ref}'s anode so I can cut it`, `add a resistor of 0 ohm between ${n} and ${led.ref}`, `insert a jumper between ${led.ref} and its resistor`])));
      await ep.one('disconnect', { pins: [a.key] }, `Taking ${a.key} off ${n}, then the jumper goes between them:`);
      const r = await ep.one('add_components', { components: [{ type: 'resistor', value: '0', footprint: '0603', x: (led.x || 300) - 40, y: (led.y || 100) - 60 }] }); if (isErr(r)) throw new Skip();
      const ref = r[0].ref, c = await ep.one('connect', { connections: [{ net: n, pins: [ref + '.1'] }, { net: led.ref + '_A', pins: [ref + '.2', a.key] }] }); if (isErr(c)) throw new Skip();
      await ercStep(ep);
      return `${ref} (0 Ω) now sits between ${n} and ${led.ref}.A; cut or remove it to disconnect the LED. ERC clean.`;
    },
    async sheet(ep, R) {
      const S = Model.S; if (S.components.length < 3) throw new Skip();
      const name = pick(R, ['Power', 'Output', 'Indicators', 'IO', 'Sensors']), refs = S.components.filter(c => c.type !== 'connector').slice(0, int(R, 1, 3)).map(c => c.ref);
      ep.user(typo(R, pick(R, [`move ${refs.join(', ')} to a new sheet called ${name}`, `put ${refs.join(' and ')} on their own page "${name}"`])));
      const s = await ep.one('add_sheet', { name }); if (isErr(s)) throw new Skip();
      const no = s.sheet || s.number || s.index || (typeof s === 'object' && Object.values(s).find(v => typeof v === 'number')); if (!no) throw new Skip();
      const m = await ep.one('move_to_sheet', { refs, sheet: no }); if (isErr(m)) throw new Skip();
      return `Sheet ${no} "${name}" now holds ${refs.join(', ')}; nets still connect by name across sheets.`;
    },
    async pcb(ep, R) {
      ep.user(typo(R, pick(R, ['now make the pcb', 'ok, pcb please', 'route it on a board', 'generate the board now', 'make pcb'])));
      const g = await ep.one('quick_place_pcb', { route: true }); if (isErr(g)) throw new Skip();
      const ro = g.routing || {}; if (!ro.total || (ro.failed || []).length) throw new Skip();
      const d = await ep.one('run_drc', {}); if (isErr(d) || d.errors) throw new Skip();
      const b = (g.placement && g.placement.board) || {};
      return ep.lang && ep.lang !== 'en' ? T.pcb[ep.lang](b.w, b.h, ro.total) : `PCB: ${b.w} × ${b.h} mm, ${ro.routed}/${ro.total} nets routed${ro.vias ? ', ' + ro.vias + ' vias' : ''}, DRC ${d.summary}.`;
    },
    async pour(ep, R) {
      if (!Model.S.board.w) throw new Skip();
      ep.user(typo(R, pick(R, ['add a gnd pour', 'ground plane on both sides please', 'pour GND'])));
      const p = await ep.one('add_copper_pour', { net: 'GND', layer: 'both' }); if (isErr(p)) throw new Skip();
      const d = await ep.one('run_drc', {}); if (isErr(d) || d.errors) throw new Skip();
      return `GND pour on both layers; DRC ${d.summary}.`;
    },
    async updatePcb(ep, R) {
      if (!Model.S.board.w) throw new Skip();
      const pn = Object.keys(Model.S.nets).find(n => Model.isPower(n) && !Model.isGround(n)); if (!pn) throw new Skip();
      ep.user(typo(R, pick(R, [`add a 10uF bulk cap on ${pn} and update the board`, `one more cap 10u on ${pn}, then update the pcb`])));
      const a = await ep.one('add_components', { components: [{ type: 'capacitor', value: '10u', footprint: '0805', x: 100, y: 460 }] }); if (isErr(a)) throw new Skip();
      const ref = a[0].ref, c = await ep.one('connect', { connections: [{ net: pn, pins: [ref + '.1'] }, { net: 'GND', pins: [ref + '.2'] }] }); if (isErr(c)) throw new Skip();
      const u = await ep.one('update_pcb_from_schematic', {}, 'The board already exists, so I update it from the schematic (placement and tracks stay):'); if (isErr(u)) throw new Skip();
      const st = await ep.one('pcb_status', {}); if (isErr(st) || st.unrouted.length) throw new Skip();
      return `${ref} 10 µF added on ${pn} and placed on the board; all ${st.nets} nets routed.`;
    },
    async question(ep, R) {
      const S = Model.S, c = pick(R, S.components);
      ep.user(typo(R, pick(R, [`what does ${c.ref} do?`, `why is ${c.ref} there?`, `what is ${c.ref} connected to?`])));
      const d = await ep.one('get_design', {}), x = d.components.find(k => k.ref === c.ref); if (!x) throw new Skip();
      const nets = [...new Set(String(x.pins).split(/\s+/).map(q => q.split('=')[1]).filter(Boolean))];
      const art = /^[aeiou]/i.test(x.type) ? 'an' : 'a', what = x.type.replace(/_/g, ' ');
      return nets.length === 2 ? `${x.ref} is ${art} ${what} (${x.value}) between ${nets[0]} and ${nets[1]}.` : `${x.ref} is ${art} ${what} (${x.value}) connected to ${nets.join(', ') || 'nothing yet'} (pins: ${x.pins}).`;
    },
  };
  const FOLLOW_W = [['value', 3], ['multiValue', 2], ['footprint', 1], ['rename', 2], ['decap', 2], ['insert', 2], ['sheet', 1], ['pcb', 4], ['pour', 1], ['updatePcb', 2], ['question', 2]];
  const pickW = (R, W) => { let t = W.reduce((a, x) => a + x[1], 0) * R(); for (const [k, w] of W) { t -= w; if (t <= 0) return k; } return W[0][0]; };

  // ---------------------------------------------------------------- episodes
  // build, then 1–3 more user turns on the same design
  async function multiEp(R) {
    const ep = new Ep(R, 'agent', 'multi'); Model.load(Model.blank());
    const k = pickRecipe(R), r = await recipes[k](ep, R); await ercStep(ep);
    ep.say(pick(R, closers)(r, ''));
    const n = int(R, 1, 3), used = new Set(); let pcbDone = false;
    for (let i = 0; i < n; i++) {
      let f; do { f = pickW(R, FOLLOW_W); } while (used.has(f) || (['pour', 'updatePcb'].includes(f) && !pcbDone) || (f === 'pcb' && pcbDone));
      used.add(f);
      const ans = await FOLLOW[f](ep, R); if (f === 'pcb') pcbDone = true;
      ep.say(ans);
    }
    ep.kind = 'multi:' + k + ':' + [...used].join('+');
    return ep;
  }
  // another language: request and final answer in French / Spanish / Arabic
  async function langEp(R) {
    const lang = pick(R, LANGS), ep = new Ep(R, 'agent', 'lang'); ep.lang = lang; Model.load(Model.blank());
    const k = pick(R, LANG_RECIPES), r = await recipes[k](ep, R); retarget(ep, R, k);
    if (!ep.translated) throw new Skip();   // the request could not be put in the other language (an ASCII check also dropped Spanish)
    await ercStep(ep);
    ep.say(T.done[lang](r.summary));
    if (chance(R, 0.4)) { const a = await FOLLOW.pcb(ep, R); ep.msgs.splice(ep.msgs.findLastIndex(m => m.role === 'user'), 1, { role: 'user', content: { fr: 'Maintenant, fais le PCB', es: 'Ahora haz la PCB', ar: 'الآن اعمل اللوحة PCB' }[lang] }); ep.say(a); }
    ep.kind = 'lang:' + lang + ':' + k;
    return ep;
  }
  // the design review: audit_design, explain, fix what has an automatic fix, audit again
  async function auditEp(R) {
    const ep0 = new Ep(R, 'agent', ''); ep0.record = false; Model.load(Model.blank());
    // a design with something to find: sometimes a part is left out on purpose
    const k = pick(R, ['led', 'sensor', 'ldo', 'button', 'opamp', 'usbcPower', 'revPolarity', 'mosfet', 'rgbLed', 'crystal']); const r = await recipes[k](ep0, R);
    const S = Model.S;
    if (chance(R, 0.5)) { const victim = S.components.find(c => c.type === 'capacitor' && /100n|10u/.test(c.value)) || S.components.find(c => c.type === 'resistor' && /4\.7k|5\.1k/.test(c.value)); if (victim) await Engine.exec('remove_components', { refs: [victim.ref] }, 'agent'); }
    if (chance(R, 0.4)) { const g = await Engine.exec('generate_pcb', { time_limit_s: 6 }, 'agent').catch(() => null); if (!g || !g.routing || (g.routing.failed || []).length) throw new Skip(); }
    const ep = new Ep(R, chance(R, 0.25) ? 'ask' : 'agent', 'audit');
    ep.user(typo(R, nonNative(R, pick(R, ['check my design for problems', 'audit the design', 'Can you review this circuit before I order it?', 'any mistakes in my schematic?', 'do a design review', 'is this design ok? check decoupling, pull-ups and so on', 'review and fix the problems you find']))));
    const a = await ep.one('audit_design', {}); if (isErr(a)) throw new Skip();
    const fs = (a.findings || []), real = fs.filter(f => f.severity !== 'info'), fixable = real.filter(f => f.auto_fix && !/^(drc:|tw:)/.test(f.id));
    const list = fs.slice(0, 6).map(f => `- **${f.severity === 'error' ? 'Problem' : f.severity === 'warn' ? 'Warning' : 'Suggestion'} — ${f.problem}.** ${f.fix}`).join('\n');
    if (!fs.length) { ep.say('The audit found nothing: decoupling, pull-ups, connectors, power path and grounding all look right. (It is a rule check — for an engineer-style review open the 🔎 Audit tab → ✨ AI review.)'); ep.kind = 'audit:clean'; return ep; }
    if (ep.mode === 'ask' || !fixable.length) {
      ep.say(`${a.summary}:\n${list}${fixable.length && ep.mode === 'ask' ? '\n\nSwitch to Agent mode and I can apply the automatic fixes.' : fs.length > 6 ? `\n- … and ${fs.length - 6} more.` : ''}`);
      ep.kind = 'audit:report'; return ep;
    }
    const wantFix = /fix/i.test(ep.msgs[0].content) || chance(R, 0.5);
    if (!wantFix) {
      ep.say(`${a.summary}:\n${list}\n\nShall I apply the automatic fix${fixable.length > 1 ? 'es' : ''} (${fixable.map(f => f.problem.split(' ').slice(0, 6).join(' ')).join('; ')})?`);
      ep.user(typo(R, pick(R, ['yes fix them', 'ok do it', 'yes please', 'fix it'])));
    }
    const fixed = [];
    for (const f of fixable.slice(0, 3)) { const x = await ep.one('fix_audit_finding', { id: f.id }, fixed.length ? '' : (wantFix ? `${a.summary}. Fixing what has an automatic fix:` : '')); if (isErr(x)) throw new Skip(); fixed.push(f.problem); }
    const b = await ep.one('audit_design', {}); if (isErr(b)) throw new Skip();
    const left = (b.findings || []).filter(f => f.severity !== 'info');
    ep.say(`Fixed:\n${fixed.map(p => '- ' + p).join('\n')}\n\nAudit now: ${b.summary}.${left.length ? ` Still open: ${left.slice(0, 3).map(f => f.problem).join('; ')} — these need a decision from you.` : ''}`);
    ep.kind = 'audit:fix:' + k; return ep;
  }
  // a tool call that fails and the model recovers: unknown ref, unknown pin, a part with the wrong prefix
  async function recoverEp(R) {
    await prebuilt(R, false); const ep = new Ep(R, 'agent', 'recover'); const S = Model.S;
    const kind = pick(R, ['ref', 'pin', 'net']); ep.kind = 'recover:' + kind;
    if (kind === 'ref') {
      const rs = S.components.filter(c => c.type === 'resistor'); if (!rs.length) throw new Skip();
      const c = pick(R, rs), wrong = 'R' + (S.components.length + int(R, 3, 9)), v = fmtR(nearE(pick(R, [1e3, 2.2e3, 4.7e3, 10e3, 470])));
      if (Model.comp(wrong) || v === c.value) throw new Skip();
      ep.user(typo(R, `change the resistor (the ${c.value} one) to ${v}`));
      const bad = await ep.one('update_component', { ref: wrong, value: v }); if (!isErr(bad) && !/error|not found|no component/i.test(JSON.stringify(bad))) throw new Skip();
      await ep.one('get_design', {}, `${wrong} does not exist — looking up the resistor's real reference:`);
      const ok = await ep.one('update_component', { ref: c.ref, value: v }); if (isErr(ok)) throw new Skip();
      ep.say(`It is ${c.ref}: now ${v} Ω (was ${c.value}).`); return ep;
    }
    if (kind === 'pin') {
      const c = S.components.find(x => x.type === 'led') || S.components.find(x => ['npn', 'nmos'].includes(x.type)); if (!c) throw new Skip();
      const pn = Object.keys(S.nets).find(n => Model.isPower(n) && !Model.isGround(n)); if (!pn) throw new Skip();
      ep.user(typo(R, `add a test point resistor 10k from ${pn} to ${c.ref}`));
      const a = await ep.one('add_components', { components: [{ type: 'resistor', value: '10k', footprint: '0603', x: 100, y: 420 }] }); if (isErr(a)) throw new Skip();
      const ref = a[0].ref, badPin = c.type === 'led' ? c.ref + '.ANODE' : c.ref + '.GATE';
      const bad = await ep.one('connect', { connections: [{ net: pn, pins: [ref + '.1'] }, { net: 'TP', pins: [ref + '.2', badPin] }] }); if (!isErr(bad)) throw new Skip();
      const good = c.type === 'led' ? c.ref + '.A' : c.ref + '.' + (c.type === 'npn' ? 'B' : 'G');
      const ok = await ep.one('connect', { connections: [{ net: pn, pins: [ref + '.1'] }, { net: 'TP_' + c.ref, pins: [ref + '.2', good] }] }, `The pin is called ${good.split('.')[1]}, not ${badPin.split('.')[1]}:`); if (isErr(ok)) throw new Skip();
      ep.say(`${ref} 10 kΩ now goes from ${pn} to ${good}.`); return ep;
    }
    // a net that does not exist yet: rename asked with a typo in the old name
    const ns = Object.keys(S.nets).filter(n => !Model.isPower(n) && n.length > 3); if (!ns.length) throw new Skip();
    const n = pick(R, ns), wrong = n.slice(0, -1) + (n.endsWith('X') ? 'Y' : 'X'), to = pick(R, ['SIG_MAIN', 'CTRL_IN', 'DRIVE', 'SENSE_OUT']);
    if (S.nets[wrong] || S.nets[to]) throw new Skip();
    ep.user(`rename ${wrong} to ${to}`);
    const bad = await ep.one('rename_net', { from: wrong, to }); if (!isErr(bad) && !/no net|not found|unknown/i.test(JSON.stringify(bad))) throw new Skip();
    const ok = await ep.one('rename_net', { from: n, to }, `There is no net ${wrong}; the closest is ${n}.`); if (isErr(ok)) throw new Skip();
    ep.say(`Renamed ${n} → ${to} (there was no ${wrong}; tell me if you meant another net).`); return ep;
  }
  // answers without tools: more engineering questions
  async function talk2Ep(R) {
    const ep = new Ep(R, pick(R, ['agent', 'ask']), 'talk2'); Model.load(Model.blank());
    const t = int(R, 0, 9);
    if (t === 0) { const P = pick(R, [0.1, 0.25, 0.5]), V = pick(R, [5, 12, 24]); ep.user(typo(R, `max current through a ${P} W resistor of 100 ohm?`)); ep.say(`I = √(P / R) = √(${P} / 100) = ${(Math.sqrt(P / 100) * 1000).toFixed(0)} mA. Derate to ~60 % for long life: about ${(Math.sqrt(P / 100) * 600).toFixed(0)} mA.`); }
    else if (t === 1) { const I = pick(R, [0.5, 1, 2, 3]); ep.user(typo(R, `trace width for ${I} A on 1 oz copper?`)); const w = Math.pow(I / (0.048 * Math.pow(10, 0.44)), 1 / 0.725) / 1.378 * 0.0254; ep.say(`IPC-2221, outer layer, 10 °C rise: about ${w.toFixed(2)} mm (${(w / 0.0254).toFixed(0)} mil). Use ${(Math.ceil(w * 20) / 20).toFixed(2)} mm or more; inner layers need about twice that.`); }
    else if (t === 2) { const C = pick(R, [100, 220, 470, 1000]), I = pick(R, [0.05, 0.1, 0.2]); ep.user(typo(R, `how long does ${C}uF hold up ${I * 1000}mA if voltage can drop 1V?`)); ep.say(`t = C · ΔV / I = ${C}e-6 · 1 / ${I} = ${(C * 1e-6 / I * 1000).toFixed(1)} ms.`); }
    else if (t === 3) { ep.user(typo(R, pick(R, ['difference between LDO and buck converter?', 'should I use an ldo or a buck?']))); ep.say('An LDO burns the extra voltage as heat (P = (Vin − Vout) · I), is quiet and cheap, and is best when the drop or the current is small. A buck switches and stores energy in an inductor: 85–95 % efficient at any drop, but it makes ripple and needs careful layout. Rule of thumb: if (Vin − Vout) · I is over ~0.5 W, use a buck.'); }
    else if (t === 4) { ep.user(typo(R, pick(R, ['why pull-up resistors on I2C?', 'do i2c lines need pullups?']))); ep.say('Yes: I2C devices only pull the lines low (open-drain), so a resistor must pull them high. 4.7 kΩ at 100 kHz, 2.2 kΩ at 400 kHz, one pair per bus (not per device). Many breakout boards already have them — too many in parallel make the lines hard to pull low.'); }
    else if (t === 5) { const n = pick(R, [3, 4]); ep.user(typo(R, `how many vias for ${n} A?`)); ep.say(`A standard 0.3 mm drill via (≈ 25 µm plating) carries about 1 A for a 10 °C rise. Use at least ${n * 2} vias for ${n} A (2× margin), placed close together at the transition.`); }
    else if (t === 6) { ep.user(typo(R, pick(R, ['what is a flyback diode for?', 'why diode across relay coil?']))); ep.say('When the transistor turns off, the coil current cannot stop instantly: the coil makes a large negative voltage spike that destroys the transistor. A diode across the coil (cathode to +) gives the current a path to decay safely. A Zener or TVS in series with it makes the relay release faster.'); }
    else if (t === 7) { const f = pick(R, [8, 16]), CL = pick(R, [12, 18, 20]); ep.user(typo(R, `load caps for a ${f}MHz crystal with CL ${CL}pF?`)); ep.say(`C1 = C2 = 2 · (CL − Cstray) ≈ 2 · (${CL} − 4) = ${2 * (CL - 4)} pF → use ${[12, 15, 18, 22, 27, 33].reduce((a, b) => Math.abs(b - 2 * (CL - 4)) < Math.abs(a - 2 * (CL - 4)) ? b : a)} pF C0G caps right at the pins.`); }
    else if (t === 8) { ep.user(typo(R, pick(R, ['what is ERC?', 'what does DRC check?']))); ep.say('ERC (electrical rule check) looks at the schematic: unconnected pins, nets with one pin, missing ground. DRC (design rule check) looks at the PCB: clearances, track widths, drill sizes, unrouted nets, copper to the edge — against your fab\'s limits (JLCPCB rules are built in).'); }
    else { const lang = pick(R, LANGS); const q = { fr: ['Bonjour, que peux-tu faire ?', "Bonjour ! Je conçois des circuits et des PCB : dites-moi quoi construire (par ex. « LED avec résistance sur 5 V ») et j'ajoute les composants, je les relie, je vérifie le schéma et je fais la carte."], es: ['Hola, ¿qué puedes hacer?', '¡Hola! Diseño circuitos y PCB: dime qué construir (por ejemplo «LED con resistencia a 5 V») y agrego las piezas, las conecto, reviso el esquema y hago la placa.'], ar: ['مرحبا، ماذا يمكنك أن تفعل؟', 'مرحبًا! أصمم الدوائر واللوحات المطبوعة: أخبرني ماذا تريد (مثل «ليد مع مقاومة على 5 فولت») وسأضيف القطع وأوصلها وأفحص المخطط ثم أعمل اللوحة.'] }[lang]; ep.user(q[0]); ep.say(q[1]); ep.kind = 'talk2:' + lang; return ep; }
    ep.kind = 'talk2:' + t; return ep;
  }

  return { episodes: [[multiEp, 16], [auditEp, 7], [recoverEp, 5], [langEp, 5], [talk2Ep, 4]] };
}
