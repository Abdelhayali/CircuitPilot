'use strict';
// SensorPilot: from a sensor and the signal you need to a complete front end. You pick the sensor and say how small and how
// large the signal is, the frequency band and the converter (ADC); it works out the gain, the stages, the filter corners, the
// noise against your smallest signal, the part values and an amplifier that fits. The result can go to the AI copilot (to draw
// it on the schematic) or to ChipPilot as targets of an analog block.
// What is computed, in the input's own terms:
//   gain        so that the largest signal fills 80 % of the ADC range. With a DC offset (electrodes), the first stage is kept
//               small enough not to hit a rail, the offset is taken out by a high-pass, and a second stage has the rest.
//   noise       thermal noise of the source (4kTR), voltage and current noise of the amplifier, added over the band.
//               Flicker (1/f) noise is not in it: below about 10 Hz take a zero-drift or low-1/f amplifier.
//   resolution  one ADC step seen at the sensor, against the smallest signal.
// Sensors with a current output (photodiode) get a transimpedance stage; resistive sensors (thermistor, bridge) their own sums.
// Pure functions (design, e24, pick, chipTargets, prompt) are tested by tools/test_sensorpilot.mjs; open() is the screen.
const SensorPilot = (() => {
  const KT4 = 1.656e-20;      // 4 k T at 300 K
  // en V/√Hz, in A/√Hz, gbw Hz, iq A per amplifier, vmin: lowest supply
  const AMPS = [
    { name: 'OPA333', en: 55e-9, inn: 100e-15, gbw: 350e3, iq: 17e-6, zero: true, vmin: 1.8 }, { name: 'MCP6V51', en: 10.2e-9, inn: 7e-15, gbw: 2e6, iq: 470e-6, zero: true, vmin: 4.5 },
    { name: 'TLV9061', en: 10e-9, inn: 23e-15, gbw: 10e6, iq: 538e-6, vmin: 1.8 }, { name: 'MCP6001', en: 28e-9, inn: 0.6e-15, gbw: 1e6, iq: 100e-6, vmin: 1.8 }, { name: 'TLV9001', en: 27e-9, inn: 23e-15, gbw: 1e6, iq: 60e-6, vmin: 1.8 },
    { name: 'OPA2314', en: 14e-9, inn: 5e-15, gbw: 3e6, iq: 150e-6, vmin: 1.8 }, { name: 'ADA4528', en: 5.6e-9, inn: 0.7e-12, gbw: 4e6, iq: 1.4e-3, zero: true, vmin: 2.2 }, { name: 'OPA376', en: 7.5e-9, inn: 2e-15, gbw: 5.5e6, iq: 760e-6, vmin: 2.2 },
    { name: 'LPV821', en: 215e-9, inn: 100e-15, gbw: 8e3, iq: 0.65e-6, zero: true, vmin: 1.7 }, { name: 'MCP6441', en: 190e-9, inn: 0.6e-15, gbw: 9e3, iq: 0.45e-6, vmin: 1.4 }, { name: 'OPA1612', en: 1.1e-9, inn: 1.7e-12, gbw: 40e6, iq: 3.6e-3, vmin: 4.5 },
    { name: 'MCP6021', en: 8.7e-9, inn: 3e-15, gbw: 10e6, iq: 1e-3, vmin: 2.5 }, { name: 'LMV321', en: 39e-9, inn: 0.2e-12, gbw: 1e6, iq: 130e-6, vmin: 2.7 }, { name: 'TSV911', en: 21e-9, inn: 1e-15, gbw: 8e6, iq: 800e-6, vmin: 2.5 },
    { name: 'AD8605', en: 8e-9, inn: 10e-15, gbw: 10e6, iq: 1e-3, vmin: 2.7 }, { name: 'AD8628', en: 22e-9, inn: 5e-15, gbw: 2.5e6, iq: 850e-6, zero: true, vmin: 2.7 }, { name: 'TLV9052', en: 15e-9, inn: 2e-15, gbw: 5e6, iq: 330e-6, vmin: 1.8 },
    { name: 'TLV2371', en: 39e-9, inn: 0.6e-15, gbw: 3e6, iq: 550e-6, vmin: 2.7 }, { name: 'OPA391', en: 55e-9, inn: 20e-15, gbw: 1e6, iq: 22e-6, vmin: 1.7 }, { name: 'MCP6V11', en: 102e-9, inn: 5e-15, gbw: 80e3, iq: 7.5e-6, zero: true, vmin: 1.6 },
    { name: 'LMP7721', en: 6.5e-9, inn: 0.01e-15, gbw: 17e6, iq: 1.3e-3, vmin: 1.8 }, { name: 'TLV9162', en: 6.8e-9, inn: 2e-15, gbw: 11e6, iq: 600e-6, vmin: 2.7 }, { name: 'MAX4466', en: 80e-9, inn: 1e-15, gbw: 600e3, iq: 24e-6, vmin: 2.4 },
    { name: 'TLV8811', en: 450e-9, inn: 100e-15, gbw: 6e3, iq: 0.425e-6, vmin: 1.7 }, { name: 'OPA2188', en: 8.8e-9, inn: 7e-15, gbw: 2e6, iq: 425e-6, zero: true, vmin: 4 },
  ];
  // kind: v = voltage source, i = current source, ntc, bridge. Numbers are typical starting points, all can be changed.
  const SENSORS = {
    ecg: { name: 'ECG electrodes (heart)', kind: 'v', vmin: 20e-6, vmax: 5e-3, offset: 0.3, f1: 0.5, f2: 150, rs: 100e3, diff: true, note: 'Dry electrodes can reach 1 MΩ: raise the source resistance then. A third (driven or bias) electrode sets the body voltage.' },
    emg: { name: 'EMG electrodes (muscle)', kind: 'v', vmin: 20e-6, vmax: 10e-3, offset: 0.3, f1: 20, f2: 450, rs: 100e3, diff: true },
    eeg: { name: 'EEG electrodes (brain)', kind: 'v', vmin: 1e-6, vmax: 200e-6, offset: 0.3, f1: 0.5, f2: 70, rs: 20e3, diff: true },
    mic: { name: 'Electret microphone', kind: 'v', vmin: 50e-6, vmax: 20e-3, offset: 0, f1: 20, f2: 20e3, rs: 2.2e3, note: 'The capsule needs a bias resistor (2.2 kΩ to the supply) and a capacitor to the amplifier.' },
    piezo: { name: 'Piezo (vibration, knock)', kind: 'v', vmin: 1e-3, vmax: 1, offset: 0, f1: 1, f2: 5e3, rs: 1e6, note: 'A piezo is a capacitor: it needs an amplifier with a very high input resistance and protection diodes against large knocks.' },
    volt: { name: 'Other voltage sensor', kind: 'v', vmin: 1e-3, vmax: 0.1, offset: 0, f1: 0, f2: 1e3, rs: 1e3 },
    photo: { name: 'Photodiode (light, pulse oximeter)', kind: 'i', imin: 1e-9, imax: 2e-6, f1: 0, f2: 1e3, cin: 20e-12, note: 'Used without bias voltage (photovoltaic) for low noise, or with reverse bias for speed.' },
    ntc: { name: 'Thermistor (NTC, temperature)', kind: 'ntc', r25: 10e3, beta: 3950, tmin: 0, tmax: 60 },
    bridge: { name: 'Bridge (strain gauge, load cell, pressure)', kind: 'bridge', rb: 350, sens: 2e-3, vex: 3.3, fraction: 1e-3, f1: 0, f2: 10 },
  };
  const E24 = [1, 1.1, 1.2, 1.3, 1.5, 1.6, 1.8, 2, 2.2, 2.4, 2.7, 3, 3.3, 3.6, 3.9, 4.3, 4.7, 5.1, 5.6, 6.2, 6.8, 7.5, 8.2, 9.1], E6 = [1, 1.5, 2.2, 3.3, 4.7, 6.8];
  // the nearest standard value (E24 for resistors, E6 for capacitors)
  function e24(v, series = E24) { if (!(v > 0)) return 0; const d = Math.floor(Math.log10(v)), m = v / Math.pow(10, d); let best = series[0], k = d; for (const s of [...series, 10]) if (Math.abs(Math.log(s / m)) < Math.abs(Math.log(best / m))) best = s; if (best === 10) { best = 1; k = d + 1; } return +(best * Math.pow(10, k)).toPrecision(3); }
  const e6 = v => e24(v, E6);
  // the nearest 1 % value (E96), for the resistors that set a gain: E24 would leave the gain up to 5 % off per stage
  const e96 = v => v > 0 ? +(Math.pow(10, Math.round(96 * Math.log10(v)) / 96)).toPrecision(3) : 0;
  const eng = (v, u) => { if (!isFinite(v) || v === 0) return '0 ' + u; const a = Math.abs(v), t = [[1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p'], [1e-15, 'f']].find(x => a >= x[0] * 0.9995) || [1e-15, 'f']; return +(v / t[0]).toPrecision(3) + ' ' + t[1] + u; };
  const num = (v, d) => { const n = +v; return isFinite(n) ? n : d; };
  // the amplifier with the lowest supply current that is fast and quiet enough. need: { gbw, en (largest allowed), supply, lowF }
  function pick(need) {
    const runs = AMPS.filter(a => a.vmin <= need.supply + 1e-9), ok = runs.filter(a => a.gbw >= need.gbw); let quiet = ok.filter(a => a.en <= need.en);
    if (need.lowF && quiet.some(a => a.zero)) quiet = quiet.filter(a => a.zero);          // below 20 Hz a zero-drift amplifier, when one fits
    const list = quiet.length ? quiet : ok.slice().sort((a, b) => a.en - b.en).slice(0, 1);
    const best = list.slice().sort((a, b) => a.iq - b.iq)[0] || (runs.length ? runs : AMPS).slice().sort((a, b) => b.gbw - a.gbw)[0];
    return Object.assign({ fits: quiet.includes(best) }, best);
  }
  // s: the sensor numbers (see SENSORS) + { bits, vref, supply }. -> { ok, kind, gain, stages, parts, noise, adc, findings, amp }
  function design(s) {
    const bits = Math.max(6, Math.min(24, Math.round(num(s.bits, 12)))), vref = num(s.vref, 3.3), supply = num(s.supply, 3.3), lsb = vref / Math.pow(2, bits), F = [], add = (level, text) => F.push({ level, text }), parts = [], stages = [];
    const part = (ref, value, role) => parts.push({ ref, value, role });
    if (!(vref > 0) || !(supply > 0)) return { ok: false, findings: [{ level: 'bad', text: 'Give the supply and the reference voltage of the ADC.' }] };
    if (vref > supply + 1e-9) add('warn', `The ADC reference (${vref} V) is above the supply (${supply} V): the amplifier cannot reach the top of the range.`);
    if (s.kind === 'ntc') {
      const r25 = num(s.r25, 10e3), beta = num(s.beta, 3950), T = t => t + 273.15, R = t => r25 * Math.exp(beta * (1 / T(t) - 1 / T(25))), tm = (num(s.tmin, 0) + num(s.tmax, 60)) / 2, rf = e24(R(tm));
      const v = t => vref * R(t) / (R(t) + rf), step = t => Math.abs(1 / ((v(t + 0.5) - v(t - 0.5)) / lsb)), worst = Math.max(step(num(s.tmin, 0)), step(num(s.tmax, 60)));
      part('R1', eng(rf, 'Ω') + ' 1 %', `from the ADC reference to the thermistor: the thermistor's own value in the middle of the range (${tm} °C)`); part('C1', '100 nF', 'across the thermistor: smooths the reading');
      stages.push(`Divider: reference → R1 → ADC input → thermistor → ground. No amplifier is needed. Feed the divider from the ADC reference, then the reading does not change with the supply.`);
      add(worst <= 0.1 ? 'good' : worst <= 0.5 ? 'note' : 'warn', `One ADC step is ${+step(tm).toPrecision(2)} °C in the middle and ${+worst.toPrecision(2)} °C at the worst end of the range (${bits} bits).`);
      add('note', `Self-heating: about ${eng(vref * vref / (4 * rf), 'W')} in the thermistor. Switch the divider on only to measure if that matters.`);
      return { ok: true, kind: 'ntc', gain: 1, stages, parts, findings: F, adc: { bits, lsb, rate: 10 }, numbers: { rf, stepMid: step(tm), stepWorst: worst } };
    }
    if (s.kind === 'i') {
      const imax = num(s.imax, 2e-6), imin = num(s.imin, 1e-9), f2 = Math.max(1, num(s.f2, 1e3)), cin = num(s.cin, 20e-12), rfIdeal = 0.8 * vref / imax, rf = e24(rfIdeal);
      const amp = pick({ gbw: Math.max(1e5, 4 * Math.PI * f2 * f2 * rf * cin * 4), en: 60e-9, supply }), cfStable = Math.sqrt(cin / (2 * Math.PI * rf * amp.gbw)), cfBand = 1 / (2 * Math.PI * rf * f2), cf = e6(Math.max(cfStable, Math.min(cfBand, 1e-6), 0.5e-12)), bw = 1 / (2 * Math.PI * rf * cf);
      const inRf = Math.sqrt(KT4 / rf), inAmp = Math.hypot(amp.inn, amp.en * 2 * Math.PI * bw * cin / Math.sqrt(3)), itot = Math.hypot(inRf, inAmp) * Math.sqrt(1.57 * bw);
      part('U1', amp.name, 'transimpedance amplifier: the photodiode from its inverting input to ground, its + input lifted by 0.1 V with a divider'); part('R1', eng(rf, 'Ω') + ' 1 %', 'feedback resistor: sets volts per amp'); part('C1', eng(cf, 'F') + ' C0G', 'across R1: keeps the amplifier stable and sets the bandwidth');
      stages.push(`Transimpedance stage: ${eng(rf, 'V/A')}. The largest current (${eng(imax, 'A')}) gives ${+(imax * rf).toPrecision(3)} V; bandwidth ${eng(bw, 'Hz')}.`);
      add(bw >= f2 * 0.9 ? 'good' : 'warn', bw >= f2 * 0.9 ? `Bandwidth ${eng(bw, 'Hz')} covers the ${eng(f2, 'Hz')} you need.` : `Bandwidth is ${eng(bw, 'Hz')}, below the ${eng(f2, 'Hz')} you need: the capacitor that keeps it stable limits it. Use a faster amplifier or a smaller feedback resistor with a second gain stage.`);
      add(itot <= imin / 3 ? 'good' : itot <= imin ? 'note' : 'warn', `Noise is ${eng(itot, 'A')} rms at the input; your smallest signal is ${eng(imin, 'A')}${itot > imin ? ': it would be buried. Narrow the band, or use a larger feedback resistor' : ''}.`);
      add(lsb / rf <= imin ? 'good' : 'warn', `One ADC step is ${eng(lsb / rf, 'A')} (${bits} bits)${lsb / rf > imin ? ', coarser than your smallest signal: use more bits or add gain after the first stage' : ''}.`);
      return { ok: true, kind: 'i', gain: rf, stages, parts, findings: F, amp, adc: { bits, lsb, rate: Math.ceil(5 * f2) }, noise: { total: itot, unit: 'A' }, numbers: { rf, cf, bw } };
    }
    // voltage sensors and bridges
    let vmax = num(s.vmax, 0.1), vmin = num(s.vmin, 1e-3), offset = Math.abs(num(s.offset, 0)), rs = num(s.rs, 1e3), f1 = Math.max(0, num(s.f1, 0)), f2 = Math.max(1e-3, num(s.f2, 1e3)), diff = !!s.diff;
    if (s.kind === 'bridge') { const vex = num(s.vex, 3.3), full = num(s.sens, 2e-3) * vex; vmax = full; vmin = full * num(s.fraction, 1e-3); rs = num(s.rb, 350); offset = 0; diff = true; f1 = 0; stages.push(`Bridge: ${eng(rs, 'Ω')}, fed with ${vex} V, gives ${eng(full, 'V')} at full load. It draws ${eng(vex / rs, 'A')}: switch it off between readings on a battery.`); }
    if (!(vmax > 0) || !(vmin > 0) || vmin > vmax) return { ok: false, findings: [{ level: 'bad', text: 'Give the smallest and the largest signal (the smallest must be below the largest).' }] };
    if (f1 >= f2) return { ok: false, findings: [{ level: 'bad', text: 'The lower corner of the band must be below the upper one.' }] };
    const bipolar = s.kind !== 'bridge' && (f1 > 0 || diff), swing = bipolar ? 0.4 * vref : 0.8 * vref, gain = swing / vmax;
    // with an offset, the first stage must keep offset + signal inside the supply
    const g1max = offset > 0 ? Math.max(1, 0.4 * supply / (offset + vmax)) : Infinity, two = gain > g1max * 1.001 || gain > 200, g1 = two ? Math.min(g1max, Math.max(1, Math.sqrt(gain)), 100) : gain, g2 = two ? gain / g1 : 1;
    const enNeed = vmin / 5 / Math.sqrt(Math.max(1, f2 - f1)), amp = pick({ gbw: Math.max(g1, g2) * f2 * 10, en: Math.max(1e-9, Math.sqrt(Math.max(1e-18, enNeed * enNeed - KT4 * rs * (diff ? 2 : 1)))), supply, lowF: f2 < 20 });
    const rsAll = rs * (diff ? 2 : 1), dens = Math.sqrt(amp.en * amp.en * (diff ? 2 : 1) + KT4 * rsAll + Math.pow(amp.inn * rs, 2) * (diff ? 2 : 1)), vn = dens * Math.sqrt(f2 - f1), n = 1;
    // parts
    const rin = Math.max(1e6, e24(rs * 100)), rg = 10e3;
    if (diff) { part('U1', (amp.name === 'OPA1612' ? 'INA' : 'INA333 or 3 × ' + amp.name), `instrumentation amplifier, gain ${+g1.toPrecision(3)}: both inputs high resistance, rejects what is common to both wires`); if (g1 > 1) part('RG', eng(e96(100e3 / Math.max(1e-9, g1 - 1)), 'Ω') + ' 1 %', 'gain resistor (for an INA333: 100 kΩ / (gain − 1))'); }
    else { part('U1', amp.name, `non-inverting amplifier, gain ${+g1.toPrecision(3)}`); if (g1 > 1) { part('R1', eng(e96(rg * (g1 - 1)), 'Ω') + ' 1 %', 'from the output to the inverting input'); part('R2', eng(rg, 'Ω') + ' 1 %', 'from the inverting input to the reference (ground or mid-supply)'); } }
    stages.push(`Stage 1: gain ${+g1.toPrecision(3)}${offset > 0 ? ` (kept low so that the ${eng(offset, 'V')} offset does not reach a supply rail)` : ''}.`);
    if (f1 > 0) { const chp = e6(1 / (2 * Math.PI * f1 * rin)), fhp = 1 / (2 * Math.PI * chp * rin); part('C1', eng(chp, 'F'), `high-pass ${two ? 'between the stages' : 'at the input'}: removes the DC offset below ${eng(fhp, 'Hz')}`); part('R3', eng(rin, 'Ω'), 'from C1 to mid-supply: sets the corner and the working point'); stages.push(`High-pass at ${eng(fhp, 'Hz')} (C1 with R3). It settles in about ${eng(5 * rin * chp, 's')} after switch-on${diff && s.kind !== 'bridge' ? ' or after an electrode moves' : ' or a jump at the input'}.`); }
    if (two) { part('U2', amp.name, `second stage, gain ${+g2.toPrecision(3)}`); part('R4', eng(e96(rg * Math.max(0, g2 - 1)), 'Ω') + ' 1 %', 'from the output of U2 to its inverting input'); part('R5', eng(rg, 'Ω') + ' 1 %', 'from that input to mid-supply'); stages.push(`Stage 2: gain ${+g2.toPrecision(3)}. Total gain ${+gain.toPrecision(3)} (${(20 * Math.log10(gain)).toFixed(1)} dB).`); }
    else stages.push(`Total gain ${+gain.toPrecision(3)} (${(20 * Math.log10(gain)).toFixed(1)} dB).`);
    const rlp = 1e3, clp = e6(1 / (2 * Math.PI * f2 * rlp)), flp = 1 / (2 * Math.PI * rlp * clp), rate = Math.ceil(flp * 5 / 10) * 10;
    part('R6', eng(rlp, 'Ω'), 'between the last amplifier and the ADC input'); part('C2', eng(clp, 'F'), `from the ADC input to ground: low-pass at ${eng(flp, 'Hz')}, and it feeds the sampling capacitor of the ADC`);
    stages.push(`Low-pass at ${eng(flp, 'Hz')} (R6 with C2) in front of the ADC. Sample at ${eng(rate, 'Hz')} or faster.`);
    if (bipolar) { part('R7, R8', '100 kΩ + 100 kΩ', 'divider from the supply to ground, with 100 nF: half the supply'); part('U3', amp.name, 'buffer behind the divider: the mid-supply level that the signal swings around and the stages refer to'); stages.push(`The signal swings around ${+(vref / 2).toPrecision(3)} V (half the ADC reference), ${eng(vmax * gain, 'V')} each way at the largest input.`); }
    // findings
    add(vn <= vmin / 5 ? 'good' : vn <= vmin ? 'note' : 'warn', `Noise at the input is ${eng(vn, 'V')} rms over the band (amplifier ${eng(amp.en, 'V')}/√Hz, source resistance ${eng(Math.sqrt(KT4 * rsAll), 'V')}/√Hz). Your smallest signal is ${eng(vmin, 'V')}${vn > vmin ? ': it would be buried in noise. Narrow the band, lower the source resistance, or take a quieter amplifier' : vn > vmin / 5 ? ': visible, but with little margin' : ''}.`);
    if (KT4 * rsAll > amp.en * amp.en * (diff ? 2 : 1) * 4) add('note', `Most of the noise comes from the source resistance (${eng(rsAll, 'Ω')}), not from the amplifier. A quieter amplifier would not help.`);
    if (f1 < 10) add('note', amp.zero ? `${amp.name} is a zero-drift amplifier: it has almost no flicker noise, which matters below 10 Hz.` : 'Below about 10 Hz, flicker (1/f) noise adds to this figure. It is not in the sum: take a zero-drift amplifier if the result is too noisy.');
    const inLsb = lsb / gain; add(inLsb <= vmin / 2 ? 'good' : inLsb <= vmin ? 'note' : 'warn', `One ADC step is ${eng(inLsb, 'V')} at the sensor (${bits} bits, ${eng(lsb, 'V')} at the ADC)${inLsb > vmin ? ', coarser than your smallest signal: use more bits or more gain' : ''}.`);
    if (!amp.fits) add('warn', `No amplifier in the list is quiet and fast enough for this at ${supply} V. ${amp.name} comes closest; check its datasheet against the noise figure above.`);
    if (amp.gbw < Math.max(g1, g2) * f2 * 10) add('warn', `${amp.name} is slow for a gain of ${+Math.max(g1, g2).toPrecision(3)} at ${eng(f2, 'Hz')}: the gain drops near the top of the band.`);
    if (offset > 0 && f1 === 0) add('bad', `There is a DC offset of ${eng(offset, 'V')} but the band starts at 0 Hz, so the offset is amplified too. Set a lower corner above 0 to remove it, or measure and subtract it in software with less gain.`);
    if (diff && s.kind !== 'bridge') add('note', 'Two-wire sensors on the body pick up mains hum on both wires. The instrumentation amplifier removes it only when both inputs see the same resistance: use equal parts on both sides, and a third electrode.');
    if (rs >= 1e6) add('note', 'With a source of 1 MΩ or more, every picoamp of input current and every bit of dirt on the board shows. Use a guard ring around the input and a CMOS-input amplifier.');
    const iq = amp.iq * (diff ? 3 : 1) * (two ? (diff ? 4 / 3 : 2) : 1); add('note', `Supply current of the amplifiers: about ${eng(iq, 'A')}.`);
    return { ok: true, kind: s.kind === 'bridge' ? 'bridge' : 'v', gain, g1, g2, two, diff, stages, parts, findings: F, amp, adc: { bits, lsb, rate, inLsb }, noise: { total: vn, density: dens, unit: 'V' }, numbers: { f1, f2, fhp: f1 > 0 ? 1 / (2 * Math.PI * e6(1 / (2 * Math.PI * f1 * rin)) * rin) : 0, flp, vmax, vmin, iq, swing: vmax * gain } };
  }
  // The front end as parts and nets for the schematic, so that it can be placed without drawing it by hand.
  // o.refs: the references the design already uses. -> { components: [{ ref, type, value, footprint, role }], connections: [{ net, pins }], inputs, output }
  // A sensor with two wires gets an instrumentation amplifier built from three op-amps. Op-amp pins: 3 = +, 2 = −, 6 = output, 7 and 4 = supply.
  function plan(r, s, o = {}) {
    if (!r || !r.ok) return null;
    const used = new Set(o.refs || []), next = {}, comps = [], nets = {}, supply = num(s.supply, 3.3), SUP = Math.abs(supply - 3.3) < 0.05 ? '+3V3' : Math.abs(supply - 5) < 0.05 ? '+5V' : 'VCC';
    const ref = pre => { let i = next[pre] || 1; while (used.has(pre + i)) i++; next[pre] = i + 1; used.add(pre + i); return pre + i; }, net = (n, ...pins) => { (nets[n] = nets[n] || []).push(...pins); };
    const v = x => eng(x, '').replace(/\s+/g, '').replace('µ', 'u'), two = (type, pre, fp) => (value, a, b, role) => { const x = ref(pre); comps.push({ ref: x, type, value, footprint: fp, role }); net(a, x + '.1'); net(b, x + '.2'); return x; };
    const R = two('resistor', 'R', '0603'), C = two('capacitor', 'C', '0603');
    const U = (inp, inn, out, role) => { const x = ref('U'); comps.push({ ref: x, type: 'opamp', value: (r.amp && r.amp.name) || 'op-amp', footprint: 'SOIC-8', role }); net(inp, x + '.3'); net(inn, x + '.2'); net(out, x + '.6'); net(SUP, x + '.7'); net('GND', x + '.4'); C('100n', SUP, 'GND', 'at the supply pin of ' + x); return x; };
    // one non-inverting stage: gain g, from net a to net out, around the reference net
    const stage = (g, a, out, refNet, what) => { if (g > 1.001) { const fb = 'FB_' + out; U(a, fb, out, `${what}, gain ${+g.toPrecision(3)}`); R(v(e96(10e3 * (g - 1))), out, fb, 'from the output to the − input, 1 %'); R('10k', fb, refNet, 'from the − input to ' + refNet); } else U(a, out, out, what + ', follower'); };
    const tail = from => { R('1k', from, 'ADC_IN', 'in front of the ADC'); C(v(e6(1 / (2 * Math.PI * (r.numbers.flp || r.numbers.bw || 1e3) * 1e3))), 'ADC_IN', 'GND', 'low-pass at the ADC input'); };
    let inputs = ['SENSE_P'];
    if (r.kind === 'ntc') { R(v(r.numbers.rf), SUP, 'ADC_IN', 'from the supply (the ADC reference) to the thermistor'); R(v(num(s.r25, 10e3)) + ' NTC', 'ADC_IN', 'GND', 'the thermistor itself'); C('100n', 'ADC_IN', 'GND', 'smooths the reading'); inputs = []; }
    else if (r.kind === 'i') { U('VBIAS', 'SENSE_P', 'TIA_OUT', 'transimpedance amplifier: the photodiode with its cathode on SENSE_P and its anode on ground'); R('100k', SUP, 'VBIAS', 'divider: lifts the + input by 0.1 V, so the output is not stuck at the ground rail'); R('3.3k', 'VBIAS', 'GND', 'divider for the + input'); C('100n', 'VBIAS', 'GND', 'keeps that level quiet'); R(v(r.numbers.rf), 'SENSE_P', 'TIA_OUT', 'feedback: sets volts per amp'); C(v(r.numbers.cf), 'SENSE_P', 'TIA_OUT', 'across the feedback resistor: keeps it stable'); R('1k', 'TIA_OUT', 'ADC_IN', 'in front of the ADC'); C(v(e6(1 / (2 * Math.PI * Math.max(1, num(s.f2, 1e3)) * 5 * 1e3))), 'ADC_IN', 'GND', 'feeds the sampling capacitor of the ADC'); }
    else {
      const bip = r.kind !== 'bridge' && (r.numbers.f1 > 0 || r.diff), REF = bip ? 'VMID' : 'GND', f1 = r.numbers.f1, hp = (a, b) => { const rin = Math.max(1e6, e24(num(s.rs, 1e3) * 100)); C(v(e6(1 / (2 * Math.PI * f1 * rin))), a, b, 'high-pass: removes the DC offset'); R(v(rin), b, 'VMID', 'sets the corner and the working point'); };
      let node = 'SENSE_P';
      if (r.diff) {
        inputs = ['SENSE_P', 'SENSE_N'];
        if (r.kind !== 'bridge') { R('10M', 'SENSE_P', 'VMID', 'gives the input its working point'); R('10M', 'SENSE_N', 'VMID', 'the same for the other input'); }
        U('SENSE_P', 'INA_A', 'INA_OA', 'instrumentation amplifier, input buffer +'); U('SENSE_N', 'INA_B', 'INA_OB', 'instrumentation amplifier, input buffer −');
        R('10k', 'INA_OA', 'INA_A', 'feedback of the + buffer'); R('10k', 'INA_OB', 'INA_B', 'feedback of the − buffer'); if (r.g1 > 1.001) R(v(e96(20e3 / (r.g1 - 1))), 'INA_A', 'INA_B', `gain resistor: gain ${+r.g1.toPrecision(3)} = 1 + 20 kΩ / this`);
        U('INA_P', 'INA_N', 'OUT1', 'difference amplifier: takes away what both wires share'); R('10k', 'INA_OB', 'INA_N', 'difference amplifier'); R('10k', 'INA_N', 'OUT1', 'difference amplifier'); R('10k', 'INA_OA', 'INA_P', 'difference amplifier'); R('10k', 'INA_P', REF, 'difference amplifier: to ' + REF);
        node = 'OUT1';
        if (r.two) { let a = node; if (f1 > 0) { hp(node, 'HP'); a = 'HP'; } stage(r.g2, a, 'OUT2', REF, 'second stage'); node = 'OUT2'; } else if (f1 > 0) { hp(node, 'HP'); stage(1, 'HP', 'OUT2', REF, 'buffer after the high-pass'); node = 'OUT2'; }
      } else if (r.two) { stage(r.g1, 'SENSE_P', 'OUT1', REF, 'first stage'); let a = 'OUT1'; if (f1 > 0) { hp('OUT1', 'HP'); a = 'HP'; } stage(r.g2, a, 'OUT2', REF, 'second stage'); node = 'OUT2'; }
      else { let a = 'SENSE_P'; if (f1 > 0) { hp('SENSE_P', 'HP'); a = 'HP'; } stage(r.g1, a, 'OUT1', REF, 'amplifier'); node = 'OUT1'; }
      tail(node);
      if (bip) { R('100k', SUP, 'VHALF', 'divider: half the supply'); R('100k', 'VHALF', 'GND', 'divider: half the supply'); C('100n', 'VHALF', 'GND', 'keeps that level quiet'); U('VHALF', 'VMID', 'VMID', 'buffer: makes the mid-supply level strong enough to be the reference of the other stages'); }
    }
    return { components: comps, connections: Object.entries(nets).map(([n, pins]) => ({ net: n, pins })), inputs, output: 'ADC_IN', supply: SUP };
  }

  // the same requirement as targets of an analog block in ChipPilot (js/chipanalog.js): { gain_db, f_hp, f_lp, noise_uv, idd_ua }
  function chipTargets(r) {
    if (!r || !r.ok || (r.kind !== 'v' && r.kind !== 'bridge')) return null;
    const g = 20 * Math.log10(r.gain), t = { gain_db: { min: +(g - 1).toFixed(1), max: +(g + 1).toFixed(1) }, f_lp: { min: +(r.numbers.f2).toPrecision(3), max: +(r.numbers.f2 * 2).toPrecision(3) }, noise_uv: { max: +(r.numbers.vmin / 5 * 1e6).toPrecision(3) } };
    if (r.numbers.f1 > 0) t.f_hp = { max: +r.numbers.f1.toPrecision(3) };
    return t;
  }
  // what to ask the AI copilot so that it draws this front end on the schematic
  function prompt(name, r) {
    if (!r || !r.ok) return '';
    return `Add an analog front end for ${name} to the schematic, with real parts from the library, wired and with net names. Use these values, which SensorPilot worked out:\n` + r.parts.map(p => `- ${p.ref}: ${p.value} (${p.role})`).join('\n') + '\nHow it works:\n' + r.stages.map(x => '- ' + x).join('\n') + `\nPut a 100 nF capacitor at every supply pin. Name the sensor inputs SENSE_P${r.diff ? ' and SENSE_N' : ''} and the output to the ADC ADC_IN.`;
  }

  function open(root, P) {
    const esc = P.esc, st = Object.assign({ sensor: 'ecg', bits: 12, vref: 3.3, supply: 3.3, v: {} }, P.settings('sensor')); let timer = 0;
    const save = () => { clearTimeout(timer); timer = setTimeout(() => P.saveSettings('sensor', st), 600); };
    const FIELDS = { v: [['vmin', 'Smallest signal to see', 'V'], ['vmax', 'Largest signal', 'V'], ['offset', 'DC offset on it', 'V'], ['f1', 'Band from', 'Hz'], ['f2', 'Band to', 'Hz'], ['rs', 'Source resistance', 'Ω']], i: [['imin', 'Smallest current to see', 'A'], ['imax', 'Largest current', 'A'], ['f2', 'Bandwidth', 'Hz'], ['cin', 'Capacitance of the diode', 'F']],
      ntc: [['r25', 'Resistance at 25 °C', 'Ω'], ['beta', 'Beta value', ''], ['tmin', 'Coldest', '°C'], ['tmax', 'Warmest', '°C']], bridge: [['rb', 'Bridge resistance', 'Ω'], ['sens', 'Output at full load', 'V/V'], ['vex', 'Bridge supply', 'V'], ['fraction', 'Smallest step to see (part of full load)', ''], ['f2', 'Bandwidth', 'Hz']] };
    const cur = () => Object.assign({}, SENSORS[st.sensor] || SENSORS.ecg, st.v[st.sensor] || {}, { bits: st.bits, vref: st.vref, supply: st.supply });
    root.innerHTML = `<div class="pilot-side"><div class="card"><h3>Sensor</h3><div class="field"><label>Kind</label><select id="spKind">${Object.entries(SENSORS).map(([k, x]) => `<option value="${k}">${esc(x.name)}</option>`).join('')}</select></div><div id="spFields"></div><p class="note" id="spNote"></p></div>
      <div class="card"><h3>Converter and supply</h3><div class="field"><label>ADC bits</label><input id="spBits" class="n" inputmode="numeric"></div><div class="field"><label>ADC reference</label><span><input id="spVref" class="n" style="width:70px"> V</span></div><div class="field"><label>Supply</label><span><input id="spSup" class="n" style="width:70px"> V</span></div>
        <p class="note">For example 12 bits and 3.3 V for the ADC of a microcontroller, 24 bits for a separate delta-sigma ADC.</p></div></div>
      <div class="pilot-main"><div id="spOut"></div></div>`;
    const $ = q => root.querySelector(q);
    function fields() {
      const s = cur(), F = FIELDS[s.kind] || FIELDS.v; $('#spKind').value = st.sensor; $('#spBits').value = st.bits; $('#spVref').value = st.vref; $('#spSup').value = st.supply; $('#spNote').textContent = s.note || '';
      $('#spFields').innerHTML = F.map(([k, l, u]) => `<div class="field"><label>${esc(l)}</label><span><input data-f="${k}" class="n" value="${esc(u && u !== '°C' && u !== 'V/V' ? eng(s[k], '').trim() : String(s[k]))}" style="width:86px"> ${esc(u)}</span></div>`).join('') + (s.kind === 'v' ? `<label class="small" style="display:block;margin-top:4px"><input type="checkbox" data-f="diff"${s.diff ? ' checked' : ''}> Two signal wires (differential)</label>` : '');
    }
    function draw() {
      const s = cur(), r = design(s), cls = { bad: 'bad', warn: 'warn', good: 'good', note: 'muted' }, chip = chipTargets(r);
      $('#spOut').innerHTML = (r.ok ? `<div class="kpis"><div class="kpi"><b>${r.kind === 'i' ? esc(eng(r.gain, 'V/A')) : r.kind === 'ntc' ? 'none' : (+r.gain.toPrecision(3)) + '×'}</b><span>${r.kind === 'ntc' ? 'amplifier needed' : 'gain' + (r.kind === 'i' ? '' : ` (${(20 * Math.log10(r.gain)).toFixed(1)} dB)`)}</span></div>${r.amp ? `<div class="kpi"><b>${esc(r.amp.name)}</b><span>amplifier that fits</span></div>` : ''}${r.noise ? `<div class="kpi"><b>${esc(eng(r.noise.total, r.noise.unit))}</b><span>noise at the input (rms)</span></div>` : ''}<div class="kpi"><b>${esc(eng(r.adc.rate, 'Hz'))}</b><span>sample at this rate or faster</span></div></div>
        <div class="card"><h3>How it is built</h3>${r.stages.map(x => `<p style="margin:5px 0">${esc(x)}</p>`).join('')}</div>` : '') +
        `<div class="card"><h3>Does it meet what you need?</h3>${r.findings.map(x => `<p class="${cls[x.level]}" style="margin:4px 0">${x.level === 'bad' || x.level === 'warn' ? '⚠ ' : x.level === 'good' ? '✓ ' : ''}${esc(x.text)}</p>`).join('')}</div>` +
        (r.ok ? `<div class="card"><h3>Parts</h3><table class="pt"><tr><th>Part</th><th>Value</th><th>What it does</th></tr>${r.parts.map(p => `<tr><td><b>${esc(p.ref)}</b></td><td>${esc(p.value)}</td><td>${esc(p.role)}</td></tr>`).join('')}</table>
          <div class="row" style="gap:6px;flex-wrap:wrap;margin-top:10px"><button class="primary" data-act="add">Add it to the schematic</button><button data-act="ask">Ask the copilot to draw it</button>${chip ? '<button data-act="chip">Use as targets in ChipPilot</button>' : ''}<button data-act="txt">Save as text</button></div><div class="note" id="spMsg">Add it to the schematic places and wires the parts with general symbols; pick the real part numbers afterwards. The values are a starting point from typical figures: check the result in SimPilot.</div></div>` : '');
    }
    const onChange = e => {
      const t = e.target;
      if (t.id === 'spKind') st.sensor = t.value; else if (t.id === 'spBits') st.bits = Math.round(+t.value) || 12; else if (t.id === 'spVref') st.vref = P.parseValue(t.value) || 3.3; else if (t.id === 'spSup') st.supply = P.parseValue(t.value) || 3.3;
      else if (t.dataset.f) { const v = st.v[st.sensor] = st.v[st.sensor] || {}; if (t.type === 'checkbox') v[t.dataset.f] = t.checked; else { const n = P.parseValue(t.value); if (isFinite(n)) v[t.dataset.f] = n; } }
      else return;
      save(); fields(); draw();
    };
    const onClick = e => {
      const a = e.target.dataset.act; if (!a) return; const s = cur(), r = design(s), name = (SENSORS[st.sensor] || {}).name || 'the sensor';
      if (a === 'add') {
        const pl = plan(r, s, { refs: (P.design().components || []).map(c => c.ref) }), msg = $('#spMsg'); if (!pl || typeof Engine === 'undefined') { msg.textContent = 'The schematic cannot be changed here.'; return; }
        e.target.disabled = true;
        Promise.resolve().then(() => Engine.exec('add_components', { components: pl.components.map(c => ({ ref: c.ref, type: c.type, value: c.value, footprint: c.footprint })) }, 'agent')).then(x => { if (x && x.error) throw new Error(x.error); return Engine.exec('connect', { connections: pl.connections }, 'agent'); })
          .then(x => { if (x && x.error) throw new Error(x.error); P.close(); P.toast(`${pl.components.length} parts are on the schematic, wired. ${pl.inputs.length ? 'Connect the sensor to ' + pl.inputs.join(' and ') + ', the' : 'The'} output is ADC_IN. Press Organize to tidy the drawing, then try it in SimPilot.`, 12000); })
          .catch(er => { msg.textContent = 'Could not add the parts: ' + er.message; e.target.disabled = false; });
      }
      else if (a === 'ask') { const box = document.querySelector('#prompt'); if (!box) { $('#spMsg').textContent = 'The copilot is not on this page.'; return; } box.value = prompt(name, r); box.dispatchEvent(new Event('input', { bubbles: true })); P.close(); P.toast('The request is in the copilot box. Check it and press Send.', 6000); }
      else if (a === 'txt') P.download('sensor-front-end.txt', [`Front end for ${name}, worked out by SensorPilot (CircuitPilot)`, '', ...r.stages, '', 'Parts:', ...r.parts.map(p => `  ${p.ref}  ${p.value}  ${p.role}`), '', 'Checks:', ...r.findings.map(x => `  ${x.level === 'good' ? 'ok' : x.level}: ${x.text}`), ''].join('\n'), 'text/plain');
      else if (a === 'chip') { const c = P.settings('chip'), an = c.analog = c.analog || {}; an.targets = Object.assign({}, an.targets, chipTargets(r)); $('#spMsg').textContent = P.saveSettings('chip', c) ? 'Gain, band and noise are now the targets of the analog block in ChipPilot. Open ChipPilot → Analog, pick an amplifier from the library and press Auto-size.' : 'The design is locked.'; }
    };
    root.addEventListener('change', onChange); root.addEventListener('click', onClick);
    fields(); draw();
    return () => { const pending = !!timer; clearTimeout(timer); if (pending) P.saveSettings('sensor', st); root.removeEventListener('change', onChange); root.removeEventListener('click', onClick); };
  }
  return { design, plan, e24, e6, e96, eng, pick, chipTargets, prompt, open, SENSORS, AMPS };
})();
if (typeof Pilots !== 'undefined') Pilots.register({ id: 'sensor', name: 'SensorPilot', icon: '🩺', blurb: 'From a sensor to its amplifier, filter and ADC',
  long: 'Pick the sensor (ECG electrodes, photodiode, microphone, thermistor, bridge …) and the signal you need. It works out the gain, the filters, the noise, the part values and an amplifier that fits.', open: SensorPilot.open });
if (typeof module !== 'undefined') module.exports = SensorPilot;
