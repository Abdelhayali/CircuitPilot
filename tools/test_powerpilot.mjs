// Tests of the pure functions of PowerPilot (js/powerpilot.js) on a small hand-made design.
//   node tools/test_powerpilot.mjs
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const PP = require('../js/powerpilot.js');

let failed = 0;
const ok = (cond, name, extra = '') => { if (cond) console.log('  ok   ' + name); else { failed++; console.log('  FAIL ' + name + (extra ? '  → ' + extra : '')); } };
const near = (a, b, name, tol = 1e-6) => ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), name, `got ${a}, want ${b}`);

// the helpers the app gives (Pilots.pins / Pilots.partText), reduced to what the test design needs
const BUILTIN = { resistor: [['1', '1'], ['2', '2']], led: [['1', 'K'], ['2', 'A']], regulator: [['1', 'IN'], ['2', 'GND'], ['3', 'OUT']], capacitor: [['1', '1'], ['2', '2']] };
const makeHelpers = design => ({
  pins: c => c.type === 'part' ? ((design.lib[c.lcsc] || {}).pins || []).map(p => ({ num: String(p.num), name: String(p.name) })) : (BUILTIN[c.type] || []).map(([num, name]) => ({ num, name })),
  partText: c => { const l = c.type === 'part' ? design.lib[c.lcsc] || {} : {}; return [c.value, l.name, l.value, l.description, c.type === 'part' ? '' : c.type].filter(Boolean).join(' '); }
});

// VBAT → U2 (AP2112 LDO) → +3V3. On +3V3: U1 (nRF52840), U3 (MAX30102), U4 (unknown IC),
// D1 red LED with R1 150 Ω always on, D2 blue LED with R4 driven by a pin of U1,
// R2 + R3 divider 10k + 20k with its tap on a pin of U1, R5 pull-up to a signal (must not be counted).
const design = {
  name: 'test',
  components: [
    { ref: 'U1', type: 'part', lcsc: 'mcu' }, { ref: 'U2', type: 'regulator', value: 'AP2112K-3.3' },
    { ref: 'U3', type: 'part', lcsc: 'ppg' }, { ref: 'U4', type: 'part', lcsc: 'mystery' },
    { ref: 'D1', type: 'led', value: 'Red' }, { ref: 'R1', type: 'resistor', value: '150' },
    { ref: 'D2', type: 'led', value: 'Blue' }, { ref: 'R4', type: 'resistor', value: '100R' },
    { ref: 'R2', type: 'resistor', value: '10k' }, { ref: 'R3', type: 'resistor', value: '20k' },
    { ref: 'R5', type: 'resistor', value: '4k7' }, { ref: 'C1', type: 'capacitor', value: '100n' },
  ],
  lib: {
    mcu: { name: 'nRF52840-QIAA', description: 'Bluetooth SoC', pins: [{ num: 1, name: 'VDD' }, { num: 2, name: 'GND' }, { num: 3, name: 'P0.02' }, { num: 4, name: 'P0.03' }, { num: 5, name: 'SDA' }] },
    ppg: { name: 'MAX30102EFD+T', description: 'pulse oximeter sensor', pins: [{ num: 1, name: 'VDD' }, { num: 2, name: 'GND' }, { num: 3, name: 'SDA' }] },
    mystery: { name: 'XYZ1234', description: 'some chip', pins: [{ num: 1, name: 'VCC' }, { num: 2, name: 'GND' }, { num: 3, name: 'OUT' }, { num: 4, name: 'IN' }] },
  },
  nets: {
    VBAT: ['U2.1'], GND: ['U2.2', 'U1.2', 'U3.2', 'U4.2', 'D1.1', 'D2.1', 'R3.2', 'C1.2'],
    '+3V3': ['U2.3', 'U1.1', 'U3.1', 'U4.1', 'R1.1', 'R2.1', 'R5.1', 'C1.1'],
    N1: ['R1.2', 'D1.2'], LED2: ['U1.4', 'R4.1'], N2: ['R4.2', 'D2.2'],
    VSENSE: ['R2.2', 'R3.1', 'U1.3'], SDA: ['R5.2', 'U1.5', 'U3.3'],
  },
  firmware: { files: { 'plan.json': '{"streams":[{"name":"ppg","rate_hz":100}]}', 'main.ino': '#define BAUD_RATE 115200\n#define STREAM_PPG_RATE_HZ 100\n' } },
};
const H = makeHelpers(design);

console.log('consumers');
const rows = PP.consumers(design, H.pins, H.partText, { vbat: 3.7 });
const by = Object.fromEntries(rows.map(r => [r.ref, r]));
near(by.D1.sleep, (3.3 - 2.0) / 150, 'LED D1: (3.3 − 2.0) / 150 Ω = 8.67 mA, on all the time');
ok(by.D1.alwaysOn === true && by.D1.rail === '+3V3', 'LED D1 is always on, on +3V3');
near(by.D2.active, (3.3 - 3.0) / 100, 'LED D2 (blue, by a pin): (3.3 − 3.0) / 100 Ω = 3 mA when awake');
ok(by.D2.sleep === 0, 'LED D2 is off in sleep');
ok(by['R2+R3'] && by['R2+R3'].kind === 'divider', 'divider R2+R3 found (tap on a pin)', Object.keys(by).join(' '));
near(by['R2+R3'].sleep, 3.3 / 30000, 'divider current: 3.3 V / 30 kΩ = 110 µA');
ok(!rows.some(r => /R5/.test(r.ref)), 'pull-up R5 to a signal is not counted');
ok(!rows.some(r => /R1|R4|C1/.test(r.ref)), 'LED resistors and capacitors get no row of their own');
ok(by.U1.role === 'mcu' && by.U1.sleep > 0 && by.U1.sleep < 20e-6 && by.U1.radio > 1e-3, 'U1 nRF52840 from the table');
ok(by.U3.source === 'table' && by.U3.off < 5e-6, 'U3 MAX30102 from the table, with a shutdown current');
ok(by.U4.source === 'none' && by.U4.sleep === null && /datasheet/.test(by.U4.note), 'unknown IC U4: empty currents, note "enter from the datasheet"');
ok(by.U2.kind === 'regulator' && by.U2.regType === 'ldo' && by.U2.rail === '+3V3' && by.U2.vout === 3.3, 'U2 AP2112: LDO on +3V3');
near(by.U2.iq, 55e-6, 'U2 quiescent current 55 µA');

console.log('duty cycle average');
// Hand check: one part, 2 µA in sleep and 10 mA active, 10% active, no regulator:
//   I(avg) = 0.9 × 0.002 mA + 0.1 × 10 mA = 1.0018 mA
const simple = { consumers: [{ ref: 'U1', kind: 'ic', what: 'x', rail: '+3V3', sleep: 2e-6, active: 10e-3, radio: 20e-3 }], regulators: [], shares: { active: 10, radio: 0 }, battery: { preset: 'custom', capacity: 150, volts: 3.7, usable: 85, selfDischarge: 0 } };
let e = PP.estimate(simple);
near(e.avg, 0.9 * 2e-6 + 0.1 * 10e-3, 'average = 0.9 × 2 µA + 0.1 × 10 mA = 1.0018 mA');
near(e.perState.reduce((a, s) => a + s.share, 0), 1, 'state shares of the charge total 100%');
near(e.perPart.reduce((a, p) => a + p.share, 0), 1, 'part shares of the charge total 100%');
e = PP.estimate({ ...simple, shares: { active: 10, radio: 5 } });
near(e.avg, 0.85 * 2e-6 + 0.1 * 10e-3 + 0.05 * 20e-3, 'with 5% radio: 0.85 × 2 µA + 0.1 × 10 mA + 0.05 × 20 mA');
const d = PP.duty({ rate: 100, awakeMs: 1, interval: 100, radioMs: 2 });
ok(Math.abs(d.active - 10) < 1e-9 && Math.abs(d.radio - 2) < 1e-9, 'helper: 100 Hz × 1 ms = 10% active, 2 ms / 100 ms = 2% radio');
ok(PP.firmwareRate(design.firmware.files) === 100, 'sample rate found in the firmware files (100 Hz, not the baud rate)', String(PP.firmwareRate(design.firmware.files)));

console.log('battery life');
// Hand check: 150 mAh LiPo, 85% usable = 127.5 mAh. Constant 1 mA, no self-discharge:
//   127.5 mAh / 1 mA = 127.5 h = 5.3125 days.  Energy per day = 1 mA × 24 h × 3.7 V = 88.8 mWh.
const flat = { consumers: [{ ref: 'X', kind: 'ic', what: 'x', rail: '', sleep: 1e-3, active: 1e-3, radio: 1e-3 }], regulators: [], shares: { active: 0, radio: 0 }, battery: { preset: 'custom', capacity: 150, volts: 3.7, usable: 85, selfDischarge: 0 } };
e = PP.estimate(flat);
near(e.lifeHours, 127.5, 'life = 150 mAh × 85% / 1 mA = 127.5 hours');
near(e.lifeDays, 5.3125, 'life = 5.3125 days');
near(e.energyDay_mWh, 88.8, 'energy per day = 88.8 mWh');
// self-discharge 20% per year of 150 mAh = 30 mAh / 8760 h = 3.4247 µA on top of the 1 mA
e = PP.estimate({ ...flat, battery: { ...flat.battery, selfDischarge: 20 } });
near(e.lifeHours, 127.5 / (1 + 30 / 8760), 'self-discharge 20% per year shortens the life a little');
ok(PP.battery({ preset: 'cr2032' }).capacity === 225 && PP.battery({ preset: 'cr2032' }).volts === 3.0, 'preset CR2032: 225 mAh, 3.0 V');

console.log('LDO and switching regulator');
// Load 10 mA on a 3.3 V rail, battery 3.7 V, regulator own current 50 µA.
//   LDO:        10 mA + 0.05 mA = 10.05 mA
//   switching:  10 mA × 3.3 V / (0.88 × 3.7 V) + 0.05 mA = 10.1351 + 0.05 = 10.1851 mA
const load = { ref: 'U1', kind: 'ic', what: 'x', rail: '+3V3', sleep: 10e-3, active: 10e-3, radio: 10e-3 };
const regM = type => ({ consumers: [load], regulators: [{ ref: 'U2', rail: '+3V3', regType: type, iq: 50e-6, eff: 0.88, vout: 3.3 }], shares: { active: 0, radio: 0 }, battery: { preset: 'custom', capacity: 150, volts: 3.7, usable: 85, selfDischarge: 0 } });
near(PP.estimate(regM('ldo')).avg, 10.05e-3, 'LDO: input = load + quiescent = 10.05 mA');
near(PP.estimate(regM('switching')).avg, 10e-3 * 3.3 / (0.88 * 3.7) + 50e-6, 'switching: input = load power / efficiency / battery voltage + quiescent = 10.185 mA');
// from a 9 V battery the switching regulator wins clearly: 10 × 3.3 / (0.88 × 9) = 4.1667 mA
const nine = regM('switching'); nine.battery.volts = 9;
near(PP.estimate(nine).avg, 10e-3 * 3.3 / (0.88 * 9) + 50e-6, 'switching from 9 V: 4.217 mA');

console.log('the whole model and the suggestions');
const M = PP.model(design, H.pins, H.partText, { shares: { active: 5, radio: 1 }, battery: { preset: 'lipo150' }, parts: { U4: { sleep: 1e-6, active: 2e-3, radio: 2e-3 } } });
ok(M.consumers.find(c => c.ref === 'U4').active === 2e-3, 'a saved edit (keyed by reference) replaces the starting number');
ok(M.regulators.length === 1 && M.regulators[0].ref === 'U2', 'the regulator is in the supply path, not in the consumers');
const base = PP.estimate(M);
ok(base.avg > 0 && isFinite(base.lifeDays), 'estimate of the whole design', JSON.stringify({ avg: base.avg, days: base.lifeDays }));
ok(base.top[0].ref === 'D1', 'the always-on LED is the biggest consumer', base.top.map(t => t.ref).join(','));
const sug = PP.suggest(M);
ok(sug.length >= 3, 'suggestions found: ' + sug.map(s => s.id).join(', '));
ok(sug.every(s => s.extraDays > 0 && s.lifeDays > base.lifeDays), 'every suggestion really increases the life');
ok(sug.some(s => s.id === 'led:D1') && sug.some(s => s.id === 'div:R2+R3') && sug.some(s => s.id === 'off:U3'), 'LED, divider and sensor suggestions are there');
// re-run one by hand: D1 off
const M2 = JSON.parse(JSON.stringify(M)); Object.assign(M2.consumers.find(c => c.ref === 'D1'), { sleep: 0, active: 0, radio: 0 });
near(sug.find(s => s.id === 'led:D1').extraDays, PP.estimate(M2).lifeDays - base.lifeDays, 'the days of the LED suggestion = estimate with the LED off − estimate now');
// the LDO's own current dominates sleep once the big consumers are gone
const M3 = JSON.parse(JSON.stringify(M2)); for (const c of M3.consumers) if (c.ref !== 'U1') c.sleep = c.active = c.radio = 0;
ok(PP.suggest(M3).some(s => s.id === 'iq:U2'), 'LDO quiescent current suggestion when it dominates sleep');
// the measured average replaces the table
const em = PP.estimate({ ...M, measured: 2e-3 });
ok(em.measured && em.avg === 2e-3 && Math.abs(em.avgTable - base.avg) < 1e-12, 'a measured average replaces the table average');

console.log('meter lines');
near(PP.parseLine('I,12.5'), 12.5e-3, 'I,12.5 → 12.5 mA');
near(PP.parseLine('S,3,1042,850'), 850e-6, 'S,3,1042,850 → 850 µA');
near(PP.parseLine(' 0.75\r'), 0.75e-3, 'bare number → mA');
ok(PP.parseLine('# INA219 not found') === null && PP.parseLine('hello') === null && PP.parseLine('') === null, 'other lines are ignored');
near(PP.parseI('12 uA'), 12e-6, "parseI('12 uA')"); near(PP.parseI('4.7'), 4.7e-3, "parseI('4.7') is mA"); ok(PP.parseI('') === null && Number.isNaN(PP.parseI('abc')), 'parseI: empty and wrong text');

console.log('empty design');
let threw = null;
try {
  for (const dz of [{}, { components: [], nets: {} }, null, { components: [{ ref: 'R1', type: 'resistor', value: '10k' }], nets: {} }]) {
    const hz = makeHelpers(dz || { lib: {} });
    PP.consumers(dz, hz.pins, hz.partText);
    const mz = PP.model(dz, hz.pins, hz.partText, {}); const ez = PP.estimate(mz); PP.suggest(mz);
    if (ez.avg !== 0 || ez.perPart.length) throw new Error('an empty design should draw nothing');
  }
  PP.estimate(); PP.estimate({}); PP.suggest({});
} catch (x) { threw = x; }
ok(!threw, 'an empty design gives no error', threw && threw.stack);

console.log(failed ? `\n${failed} test(s) FAILED` : '\nAll PowerPilot tests passed');
process.exit(failed ? 1 : 0);
