// ThermalPilot: the heat solver against hand values, the power of the parts, the flags and the advice, without a page.
//   node tools/test_thermalpilot.mjs
import { createRequire } from 'node:module';
const R = createRequire(import.meta.url); globalThis.Pilots = R('../js/pilots.js'); globalThis.PowerPilot = R('../js/powerpilot.js');
const Th = R('../js/thermalpilot.js'), PP = globalThis.PowerPilot;
let passed = 0, failed = 0; const ok = (c, w) => { if (c) passed++; else { failed++; console.log('  FAIL ' + w); } }, near = (a, b, t, w) => ok(Math.abs(a - b) <= t, `${w}: got ${a}, want ${b} ± ${t}`);
const rect = (w, h) => ({ poly: [[0, 0], [w, 0], [w, h], [0, h]], thickness: 1.6 }), maxOf = F => Th.stats(F).max;
const pours = [{ oz: 1, pours: [{ whole: true }] }, { oz: 1, pours: [{ whole: true }] }];      // a solid pour on both sides

// ----- the grid -----
{ let G = Th.grid(rect(20, 10)); ok(G.nx === 40 && G.ny === 20 && G.n === 800 && G.gx === 0.5 && G.scale === 1, 'a small board gets cells of 0.5 mm: ' + G.nx + ' × ' + G.ny); near(G.area, 200, 1e-9, 'its area');
  G = Th.grid(rect(100, 100)); ok(G.gx >= 0.5 && G.gx <= 1 && G.n <= 20001, '100 × 100 mm: cells of ' + G.gx.toFixed(3) + ' mm, ' + G.n + ' cells');
  G = Th.grid(rect(33.3, 10.1)); near(G.nx * G.gx, 33.3, 1e-9, 'the cells divide an odd size evenly'); near(G.area, 33.3 * 10.1, 1e-6, 'so a rectangle keeps its exact area');
  G = Th.grid(Object.assign(rect(20, 10), { holes: [{ x: 5, y: 5, d: 3 }] })); ok(G.n < 800 && G.n > 760, 'a mounting hole takes cells out: ' + G.n); near(G.area, 200 - Math.PI * 2.25, 1e-6, 'and its area'); }

// ----- the solver against hand values -----
{ // the same power everywhere, cooled from both faces only: ΔT = P / (2 · h · A)
  let F = Th.solve(rect(20, 10), [], [{ box: [0, 0, 20, 10], w: 0.1 }], { h: 10 }), st = Th.stats(F);
  near(st.max, 0.1 / (2 * 10 * 200e-6), 1e-4, 'even power, face cooling only: 25 K'); near(st.min, 25, 1e-4, 'the same in every cell'); near(F.heatOut, 0.1, 1e-7, 'heat out = heat in');
  near(maxOf(Th.solve(rect(20, 10), [], [{ box: [0, 0, 20, 10], w: 0.1 }], { h: Th.AIR.closed.h })), 50, 1e-3, 'in a closed enclosure (5 W/m²·K): twice as warm');
  near(maxOf(Th.solve(rect(20, 10), [], [{ box: [0, 0, 20, 10], w: 0.1 }], { h: Th.AIR.flow.h })), 10, 1e-3, 'light airflow (25 W/m²·K): 10 K');
  near(maxOf(Th.solve(rect(20, 10), pours, [{ box: [0, 0, 20, 10], w: 0.1 }], { h: 10 })), 25, 1e-4, 'copper changes nothing when the power is even');
  ok(Th.AIR.still.h === 10 && Th.DEF.ambient === 25 && Th.DEF.limitBoard === 85 && Th.DEF.limitJunction === 125 && Th.DEF.limitCap === 60 && Th.DEF.limitBattery === 45 && Th.DEF.skinLimit === 43, 'the defaults');
  // a small source in the middle: bare FR-4 against copper on both sides
  const src = [{ box: [14.5, 14.5, 15.5, 15.5], w: 0.2 }], bare = Th.solve(rect(30, 30), [{ oz: 1 }, { oz: 1 }], src, { h: 10 }), cu = Th.solve(rect(30, 30), pours, src, { h: 10 }), sb = Th.stats(bare), sc = Th.stats(cu);
  ok(sc.max < sb.max / 3 && sc.max > sc.mean, `a point source is much cooler on copper: ${sb.max.toFixed(1)} K bare, ${sc.max.toFixed(1)} K with pours`);
  near(sb.mean, 0.2 / (2 * 10 * 900e-6), 0.01, 'the average rise is P / (2 · h · A) whatever the copper: bare'); near(sc.mean, 0.2 / (2 * 10 * 900e-6), 0.01, 'and with pours');
  ok(Math.abs(bare.heatOut - bare.heatIn) < 0.02 * bare.heatIn && Math.abs(cu.heatOut - cu.heatIn) < 0.02 * cu.heatIn, `energy balance within 2 %: ${cu.heatIn} W in, ${cu.heatOut.toFixed(6)} W out`); near(cu.heatOut, 0.2, 1e-5, 'in fact far closer');
  ok(cu.residual <= 1e-7 && cu.iterations > 5 && cu.iterations < 3000, 'the solver converged: ' + cu.iterations + ' steps');
  near(sb.at[0], 15, 0.5, 'the hottest spot is at the source, x'); near(sb.at[1], 15, 0.5, 'and y');
  // symmetry: left-right, up-down and across the diagonal
  let worst = 0; const n = cu.nx; for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const v = cu.rise[j * n + i]; worst = Math.max(worst, Math.abs(v - cu.rise[j * n + n - 1 - i]), Math.abs(v - cu.rise[(n - 1 - j) * n + i]), Math.abs(v - cu.rise[i * n + j])); }
  ok(worst < 1e-5, 'a source in the middle of a square gives a symmetric map: worst difference ' + worst.toExponential(1));
  ok(Th.at(cu, 15, 15) > Th.at(cu, 5, 15) && Th.at(cu, 5, 15) > Th.at(cu, 0.2, 0.2) && Th.at(cu, 40, 5) === null, 'it falls towards the corners; off the board there is no value');
  const two = Th.solve(rect(30, 30), pours, [{ box: [14.5, 14.5, 15.5, 15.5], w: 0.4 }], { h: 10 }); near(maxOf(two), 2 * sc.max, 1e-4, 'twice the power, twice the rise');
  const half = Th.solve(rect(30, 30), [{ oz: 1, pours: [{ whole: true }] }], src, { h: 10 }), oz2 = Th.solve(rect(30, 30), [{ oz: 2, pours: [{ whole: true }] }, { oz: 2, pours: [{ whole: true }] }], src, { h: 10 });
  ok(maxOf(half) > sc.max && maxOf(oz2) < sc.max, `more copper, cooler: one side ${maxOf(half).toFixed(1)} K, both ${sc.max.toFixed(1)} K, both at 2 oz ${maxOf(oz2).toFixed(1)} K`);
  // a copper strip heated at one end is a cooling fin: T0 = P / (w · S · m · tanh(m · L)), m = √(2h / S), S = 385 × 35 µm + 0.3 × 1.6 mm
  const S = 385 * 35e-6 + 0.3 * 1.6e-3, m = Math.sqrt(20 / S), T0 = 0.05 / (0.004 * S * m * Math.tanh(m * 0.1)), fin = Th.solve(rect(100, 4), [{ oz: 1, full: true }], [{ box: [0, 0, 0.5, 4], w: 0.05 }], { h: 10 });
  near(Th.at(fin, 0.25, 2), T0 * Math.cosh(m * (0.1 - 0.25e-3)) / Math.cosh(m * 0.1), 0.03 * T0, 'a strip heated at one end, against the fin formula (' + T0.toFixed(2) + ' K at the end)');
  near(Th.at(fin, 50.25, 2), T0 * Math.cosh(m * (0.1 - 50.25e-3)) / Math.cosh(m * 0.1), 0.03 * T0, 'and half way along it');
  // no power: nothing to solve
  F = Th.solve(rect(10, 10), pours, [{ box: [1, 1, 2, 2], w: 0 }], {}); ok(maxOf(F) === 0 && F.iterations === 0 && F.heatIn === 0, 'no power: the board stays at the air temperature');
  F = Th.solve(rect(10, 10), [], [{ box: [50, 50, 51, 51], w: 0.01 }], {}); near(F.heatOut, 0.01, 1e-7, 'a part beyond the edge heats the nearest cell of the board'); }

// ----- a round board, and one with a hole -----
{ const poly = Array.from({ length: 96 }, (_, k) => [10 + 10 * Math.cos(k / 48 * Math.PI), 10 + 10 * Math.sin(k / 48 * Math.PI)]), A = 96 * 0.5 * 100 * Math.sin(2 * Math.PI / 96), b = { poly, thickness: 1.6 };
  let F = Th.solve(b, [], [{ box: [0, 0, 20, 20], w: 0.05 }], { h: 10 }), st = Th.stats(F);
  near(F.area, A, 1e-6, 'a round board of 20 mm: the cooled area is that of the outline (' + A.toFixed(2) + ' mm²)'); ok(Math.abs(A - Math.PI * 100) < 0.3 && F.n < F.nx * F.ny * 0.8 && F.n > F.nx * F.ny * 0.77, 'about π/4 of the square is board: ' + F.n + ' of ' + F.nx * F.ny);
  near(st.max, 0.05 / (2 * 10 * A * 1e-6), 1e-3, 'even power on it: ΔT = P / (2 · h · A)'); near(st.min, st.max, 1e-3, 'everywhere');
  ok(Th.at(F, 0.3, 0.3) === null && Th.at(F, 10, 10) > 0 && Th.at(F, 19.9, 19.9) === null, 'the corners of its square are not board');
  F = Th.solve(b, pours, [{ box: [9.5, 9.5, 10.5, 10.5], w: 0.05 }], { h: 10 }); near(F.heatOut, 0.05, 1e-6, 'a source in its middle: heat out = heat in'); near(Th.at(F, 4.25, 10.25), Th.at(F, 15.75, 10.25), 1e-5, 'and the map is the same left and right'); near(Th.at(F, 10.25, 4.25), Th.at(F, 15.75, 10.25), 1e-5, 'and up');
  const holed = Object.assign(rect(20, 10), { holes: [{ x: 10, y: 5, d: 4 }] }); F = Th.solve(holed, pours, [{ box: [2, 4, 3, 6], w: 0.1 }], { h: 10 });
  ok(Th.at(F, 10, 5) === null && Th.at(F, 17, 5) > 0 && Th.at(F, 17, 5) < Th.at(F, 2.5, 5), 'heat goes around a hole'); near(F.heatOut, 0.1, 1e-6, 'and none is lost in it'); }

// ----- the copper that is really there -----
{ const G = Th.grid(rect(20, 10)), sum = C => C.t.reduce((a, v) => a + v, 0) * G.gx * G.gy;
  let C = Th.copperMap(G, [{ oz: 1, tracks: [{ w: 0.5, pts: [[2, 5.1], [12, 5.1]] }] }]); near(sum(C), 10 * 0.5 * 35e-6, 1e-9, 'a track of 10 × 0.5 mm: its copper is all there'); near(C.full, 35e-6, 1e-12, 'one layer of 1 oz is 35 µm');
  C = Th.copperMap(G, [{ oz: 1, pads: [{ x: 5.2, y: 5.3, w: 1.3, h: 0.9 }] }, { oz: 2 }]); near(sum(C), 1.3 * 0.9 * 35e-6, 1e-10, 'a pad of 1.3 × 0.9 mm'); near(C.full, 105e-6, 1e-12, '1 oz + 2 oz');
  C = Th.copperMap(G, [{ oz: 1, pours: [{ pts: [[0, 0], [10, 0], [10, 10], [0, 10]] }] }]); near(sum(C), 100 * 35e-6, 1e-7, 'a pour over half the board'); ok(C.t[0] > 34e-6 && C.t[G.nx - 1] === 0, 'copper on the left, none on the right');
  C = Th.copperMap(G, [{ oz: 1, pours: [{ at: (x, y) => x < 5 }, { whole: true, hatch: true }] }]); near(sum(C), (50 + 150 * 0.5) * 35e-6, 1e-7, 'a pour given as a test function, and a hatched one at half');
  C = Th.copperMap(G, [{ oz: 1, pours: [{ whole: true }], tracks: [{ w: 1, pts: [[0, 5], [20, 5]] }] }, { oz: 0.5, full: true }]); near(Math.max(...C.t), 52.5e-6, 1e-9, 'a layer is never thicker than its copper; an inner plane of 0.5 oz adds 17.5 µm');
  const t0 = Date.now(), big = Th.solve(rect(100, 100), [{ oz: 1, pours: [{ whole: true }], tracks: [{ w: 0.25, pts: [[5, 5], [95, 5], [95, 95]] }] }, { oz: 1, pours: [{ pts: [[0, 0], [60, 0], [60, 100], [0, 100]] }] }],
    [{ box: [20, 20, 26, 26], w: 1 }, { box: [70, 60, 72, 61], w: 0.3 }, { box: [80, 10, 85, 20], w: 0.5 }], { h: 10 }), ms = Date.now() - t0;
  ok(ms < 2000 && big.residual <= 1e-7, `100 × 100 mm with pours and three parts: ${ms} ms, ${big.iterations} steps, ${big.n} cells`); near(big.heatOut, 1.8, 1e-4, 'its heat balance'); }

// ----- the power of the parts -----
{ near(Th.regulatorPower({ type: 'ldo', vin: 5, vout: 3.3, iout: 0.5 }), 0.85, 1e-12, 'LDO: (5 V − 3.3 V) × 0.5 A = 0.85 W'); near(Th.regulatorPower({ type: 'ldo', vin: 5, vout: 3.3, iout: 0.1, iq: 0.005 }), 0.17 + 0.025, 1e-12, 'with its own current');
  near(Th.regulatorPower({ type: 'switching', vin: 5, vout: 3.3, iout: 0.5, eff: 0.9 }), 3.3 * 0.5 * (1 / 0.9 - 1), 1e-12, 'switching regulator: only its loss'); ok(Th.regulatorPower({ type: 'ldo', vin: 3, vout: 3.3, iout: 0.5 }) === 0 && Th.regulatorPower({ type: 'none', vin: 5, vout: 3.3, iout: 1 }) === 0, 'never negative');
  // +5V → U2 (AMS1117-3.3) → +3V3. On +3V3: U1 (NE5532, 8 mA), R1 220 Ω to ground, D1 red LED with R2 150 Ω, U3 (not in the table)
  const BUILTIN = { resistor: [['1', '1'], ['2', '2']], led: [['1', 'K'], ['2', 'A']], regulator: [['1', 'IN'], ['2', 'GND'], ['3', 'OUT']] };
  const D = { components: [{ ref: 'U2', type: 'regulator', value: 'AMS1117-3.3' }, { ref: 'U1', type: 'part', lcsc: 'amp' }, { ref: 'U3', type: 'part', lcsc: 'x' }, { ref: 'R1', type: 'resistor', value: '220' }, { ref: 'D1', type: 'led', value: 'Red' }, { ref: 'R2', type: 'resistor', value: '150' }],
    lib: { amp: { name: 'NE5532', description: 'dual op-amp', pins: [{ num: 8, name: 'VCC' }, { num: 4, name: 'GND' }, { num: 1, name: 'OUT' }] }, x: { name: 'XYZ1', description: 'some chip', pins: [{ num: 1, name: 'VCC' }, { num: 2, name: 'GND' }, { num: 3, name: 'A' }] } },
    nets: { '+5V': ['U2.1'], GND: ['U2.2', 'U1.4', 'U3.2', 'R1.2', 'D1.1'], '+3V3': ['U2.3', 'U1.8', 'U3.1', 'R1.1', 'R2.1'], N1: ['R2.2', 'D1.2'] } };
  const pins = c => c.type === 'part' ? D.lib[c.lcsc].pins.map(p => ({ num: String(p.num), name: p.name })) : (BUILTIN[c.type] || []).map(([num, name]) => ({ num, name })), text = c => [c.value, (D.lib[c.lcsc] || {}).name, (D.lib[c.lcsc] || {}).description, c.type === 'part' ? '' : c.type].filter(Boolean).join(' ');
  const M = PP.model(D, pins, text, {}), W = Th.partPowers(M, D, { state: 'worst' }), iLed = (3.3 - 2) / 150, iR = 3.3 / 220, iAll = 8e-3 + iLed + iR;
  near(W.U1.w, 3.3 * 8e-3, 1e-9, 'an IC: rail voltage × the current of PowerPilot'); near(W.R1.w, iR * iR * 220, 1e-9, 'a resistor to ground: I² × R'); near(W.D1.w, 2 * iLed, 1e-9, 'an LED: its forward voltage × I'); near(W.R2.w, 1.3 * iLed, 1e-9, 'its series resistor takes the rest');
  near(W.U2.w, (5 - 3.3) * iAll + 5 * 5e-3, 1e-9, 'the regulator: (Vin − Vout) × the current of its rail + Vin × its own current'); ok(W.U2.reg === 'ldo' && /5 V − 3\.3 V/.test(W.U2.how) && !W.U3, 'it says how; a part PowerPilot has no figure for gets none: ' + W.U2.how);
  const total = Object.values(W).reduce((a, x) => a + x.w, 0); near(total, 5 * (iAll + 5e-3), 1e-9, 'all of it together is what the 5 V supply gives');
  const M2 = PP.model(D, pins, text, { parts: { U3: { sleep: 1e-6, active: 0.02, radio: 0.05 } }, shares: { active: 10, radio: 0 } });
  near(Th.partPowers(M2, D, { state: 'worst' }).U3.w, 3.3 * 0.05, 1e-9, 'a current typed in PowerPilot is used: the worst state'); near(Th.partPowers(M2, D, { state: 'active' }).U3.w, 3.3 * 0.02, 1e-9, 'one state'); near(Th.partPowers(M2, D, { state: 'avg' }).U3.w, 3.3 * (0.9 * 1e-6 + 0.1 * 0.02), 1e-9, 'and the average over time, with the shares of PowerPilot');
  const M3 = PP.model(D, pins, text, { regs: { U2: { regType: 'switching', eff: 0.9, iq: 0 } } }); near(Th.partPowers(M3, D, {}).U2.w, 3.3 * iAll * (1 / 0.9 - 1), 1e-9, 'the same regulator as a switching one'); }

// ----- packages and kinds of parts -----
{ const pk = (footprint, text, ep) => Th.pkgOf({ footprint, text, ep });
  ok(pk('0402', '10k').rjb === 90 && pk('0603').rjb === 63 && pk('0603').rcb === 32 && pk('', '100n 0805').name === '0805', '0402 and 0603 resistors');
  ok(pk('SOT-23-5').name === 'SOT-23' && pk('SOT-23').rjb === 100 && pk('SOT-223').name === 'SOT-223' && pk('SOT-223').rjb === 15 && pk('SOIC-8').name === 'SOIC' && pk('TSSOP-20').name === 'TSSOP' && pk('TO-252').rjb === 3 && pk('DPAK').name === 'TO-252', 'SOT-23, SOT-223, SOIC, TSSOP, TO-252');
  ok(pk('QFN-32', '', { x: 0, y: 0, w: 3, h: 3 }).rjb === 8 && pk('QFN-32', '', { x: 0, y: 0, w: 3, h: 3 }).name === 'QFN with exposed pad' && pk('QFN-32').rjb === 40 && pk('XIAO-NRF52840').name === 'module' && pk('', 'ESP32-WROOM-32').name === 'module' && pk('weird').name === 'other', 'QFN with and without an exposed pad, modules, and the rest');
  ok(Th.kindOf({ ref: 'BT1', type: 'battery' }) === 'battery' && Th.kindOf({ ref: 'U9', text: 'LiPo 150 mAh' }) === 'battery' && Th.kindOf({ ref: 'C4', type: 'capacitor_polarized', text: '100u' }) === 'elcap' && Th.kindOf({ ref: 'C5', type: 'capacitor_polarized', text: '10u tantalum' }) === 'part' && Th.kindOf({ ref: 'C1', type: 'capacitor', text: '100n' }) === 'part', 'batteries and electrolytic capacitors');
  ok(Th.kindOf({ ref: 'U5', text: 'TMP117 temperature sensor' }) === 'sensor' && Th.kindOf({ ref: 'RT1', text: 'NTC 10k' }) === 'sensor' && Th.kindOf({ ref: 'U1', text: 'NE5532' }) === 'part', 'temperature sensors'); }

// ----- the flags and what to do -----
{ const b = rect(30, 20), bareCu = [{ oz: 1 }, { oz: 1 }], has = (F, lv, re) => F.some(x => x.level === lv && re.test(x.text));
  // a regulator of 0.5 W on bare board, with a thin track
  let parts = [{ ref: 'U1', footprint: 'SOT-223', text: 'AMS1117-3.3', box: [12, 8, 18.5, 11.5], power: 0.5, reg: 'ldo' }, { ref: 'R1', footprint: '0402', text: '10k', box: [2, 2, 3, 2.5] }, { ref: 'U7', footprint: 'SOIC-8', text: 'XYZ', box: [24, 14, 29, 19], from: 'none', power: 0 }];
  let F = Th.solve(b, bareCu, parts.map(p => ({ box: p.box, w: p.power })), { h: 10 }), ctx = { tracks: [{ w: 0.15, pts: [[13, 9], [3, 2.2]] }, { w: 0.5, pts: [[25, 3], [26, 4]] }] }, rows = Th.assess(parts, F, {}, ctx), Fd = Th.findings(rows, F, {});
  ok(rows[0].ref === 'U1' && rows[0].level === 'bad' && rows[0].board > 85 && rows[0].pkg === 'SOT-223' && rows[0].cu === 0 && rows[0].tracks === 1 && rows[0].thin === 0.15, 'the hottest part comes first: ' + rows[0].ref + ' at ' + rows[0].board.toFixed(0) + ' °C on bare board');
  near(rows[0].junction - rows[0].board, 0.5 * 15, 1e-9, 'inside: + power × 15 °C per watt for a SOT-223'); near(rows[0].case - rows[0].board, 0.5 * 8, 1e-9, 'case: + power × 8'); near(rows[0].board, 25 + Th.under(F, parts[0].box).max, 1e-9, 'board: the air + the hottest cell under it');
  ok(has(Fd, 'bad', /U1 \(SOT-223, 500 mW\): the board under it reaches .* °C; the limit is 85 °C/) && has(Fd, 'bad', /Only 0 % of the board under it is copper: add a copper pour/) && has(Fd, 'bad', /1 track ends at it, the thinnest 0\.15 mm wide: widen/) && has(Fd, 'bad', /lower its power: feed the regulator from a lower voltage/), 'over the limit: more copper, wider tracks, less power');
  ok(has(Fd, 'note', /No power set: U7\. They count as 0 mW/) && !Fd.some(x => /R1/.test(x.text)) && rows.find(r => r.ref === 'U7').set === false && rows.find(r => r.ref === 'U1').set === true, 'parts without a figure are named (not the passives)');
  { const hot = parts.concat([{ ref: 'C3', footprint: '0603', text: '100n', box: [19, 9, 20.6, 9.8] }]), f2 = Th.solve(b, bareCu, hot.map(p => ({ box: p.box, w: p.power || 0 })), { h: 10 }), fd = Th.findings(Th.assess(hot, f2, {}), f2, {});
    ok(has(fd, 'bad', /C3 \(0603\): the board under it reaches .* The heat comes from U1 \(500 mW, .* mm away\): cool that part, or move this one away/), 'a part heated by its neighbour is told where the heat comes from'); }
  // the same on copper: fine
  F = Th.solve(b, pours, parts.map(p => ({ box: p.box, w: p.power })), { h: 10 }); rows = Th.assess(parts, F, {}, ctx); Fd = Th.findings(rows, F, {});
  ok(rows[0].board < 85 && rows[0].cu > 0.999 && !Fd.some(x => x.level === 'bad') , 'with pours on both sides it stays under the limit: ' + rows[0].board.toFixed(1) + ' °C');
  ok(Th.assess(parts, F, { ambient: 60 }, ctx)[0].board - rows[0].board === 35 && Th.assess(parts, F, { ambient: 60 }, ctx)[0].level === 'bad' && Th.assess(parts, F, { limitBoard: 50 }, ctx)[0].level === 'bad', 'warmer air or a lower limit flags it');
  // a small package: the board is fine, the inside is not
  parts = [{ ref: 'Q1', footprint: 'SOT-23', text: 'MOSFET', box: [14, 9, 17, 11.5], power: 0.6 }]; F = Th.solve(b, pours, parts.map(p => ({ box: p.box, w: p.power })), { h: 10 }); rows = Th.assess(parts, F, {}); Fd = Th.findings(rows, F, {});
  ok(rows[0].board < 85 && rows[0].junction > 125 && rows[0].level === 'bad' && has(Fd, 'bad', /Q1 .*inside, it reaches about .* °C; the limit is 125 °C.*the package adds 60 °C \(100 °C per watt\).*The package is the limit/), 'junction above 125 °C in a SOT-23: ' + rows[0].junction.toFixed(0) + ' °C');
  ok(Th.assess(parts, F, { limitJunction: 150 })[0].level !== 'bad', 'the junction limit can be changed');
  // an exposed pad and its thermal vias
  parts = [{ ref: 'U2', footprint: 'QFN-24', text: 'driver', box: [13, 8, 17, 12], ep: { x: 15, y: 10, w: 2.6, h: 2.6 }, power: 0.9 }]; F = Th.solve(b, bareCu, parts.map(p => ({ box: p.box, w: p.power })), { h: 10 });
  rows = Th.assess(parts, F, {}, { vias: [{ x: 3, y: 3 }] }); ok(rows[0].ep && rows[0].vias === 0 && rows[0].pkg === 'QFN with exposed pad' && has(Th.findings(rows, F, {}), 'bad', /Its exposed pad has no thermal vias: add a grid of vias/), 'an exposed pad without thermal vias');
  rows = Th.assess(parts, F, {}, { vias: [{ x: 14.5, y: 9.5 }, { x: 15.5, y: 10.5 }, { x: 3, y: 3 }] }); ok(rows[0].vias === 2 && has(Th.findings(rows, F, {}), 'bad', /Its exposed pad has 2 thermal vias: add more/), 'two thermal vias are counted');
  rows = Th.assess(parts, F, {}, { vias: [[14.5, 9.5], [15.5, 9.5], [14.5, 10.5], [15.5, 10.5], [15, 10]].map(q => ({ x: q[0], y: q[1] })) }); ok(rows[0].vias === 5 && has(Th.findings(rows, F, {}), 'bad', /5 thermal vias: that is enough/), 'five are enough');
  // a battery, an electrolytic capacitor and a temperature sensor near a warm part, on copper
  parts = [{ ref: 'U1', footprint: 'SOT-223', text: 'regulator', box: [3, 7, 9.5, 10.5], power: 0.4 }, { ref: 'BT1', type: 'battery', text: 'LiPo 150 mAh', box: [16, 3, 29, 17] }, { ref: 'C9', type: 'capacitor_polarized', text: '220u', box: [10.5, 12, 14.5, 16] }, { ref: 'U4', footprint: 'SOT-23', text: 'TMP117 temperature sensor', box: [11, 2, 13, 4] }];
  F = Th.solve(b, pours, parts.map(p => ({ box: p.box, w: p.power || 0 })), { h: 10 }); rows = Th.assess(parts, F, {}); Fd = Th.findings(rows, F, {}); const bt = rows.find(r => r.ref === 'BT1'), c9 = rows.find(r => r.ref === 'C9');
  ok(bt.kind === 'battery' && bt.limit === 45 && bt.limitJ === null && bt.board > 45 && bt.level === 'bad' && has(Fd, 'bad', /BT1: the board under this battery reaches .* °C; the limit is 45 °C\..*Move it away from U1 \(400 mW, \d+(\.\d)? mm away\)/), 'a battery above 45 °C: ' + bt.board.toFixed(1) + ' °C');
  ok(c9.kind === 'elcap' && c9.limit === 60 && c9.board < 60 && c9.level === 'warn' && has(Fd, 'warn', /C9: the board under this electrolytic capacitor reaches .* close to its limit of 60 °C/), 'an electrolytic capacitor close to 60 °C: ' + c9.board.toFixed(1) + ' °C');
  ok(Th.assess(parts, F, { ambient: 40 }).find(r => r.ref === 'C9').level === 'bad' && has(Th.findings(Th.assess(parts, F, { ambient: 40 }), F, { ambient: 40 }), 'bad', /C9: the board under this electrolytic capacitor.*the limit is 60 °C\. Its life halves/), 'and above it in warmer air');
  ok(has(Fd, 'warn', /U4 measures temperature, but the board under it is .* °C warmer than the air\. It reads too high\. Move it away from U1/), 'a temperature sensor on a warm board');
  ok(Th.assess(parts, F, { limitBattery: 70 }).find(r => r.ref === 'BT1').level !== 'bad', 'the battery limit can be changed');
  // worn on the skin
  ok(has(Th.findings(rows, F, { skin: true }), 'bad', /Worn on the skin: the hottest spot is .* °C at \(.*\) mm, at U1\. Above 43 °C/) && !Th.findings(rows, F, {}).some(x => /skin/.test(x.text)), 'skin contact: any spot above 43 °C, only when asked for');
  parts = [{ ref: 'U1', footprint: 'SOT-223', text: 'regulator', box: [3, 7, 9.5, 10.5], power: 0.05 }]; F = Th.solve(b, pours, parts.map(p => ({ box: p.box, w: p.power })), { h: 10 }); rows = Th.assess(parts, F, {}); Fd = Th.findings(rows, F, { skin: true });
  ok(has(Fd, 'good', /no spot is above 43 °C/) && has(Fd, 'good', /Nothing is above its limit\. The hottest part is U1 at/) && !Fd.some(x => x.level === 'bad' || x.level === 'warn'), 'a cool board says so');
  // nothing set, nothing placed
  parts = [{ ref: 'U1', footprint: 'SOIC-8', text: 'chip', box: [3, 7, 8, 11], from: 'none', power: 0 }]; F = Th.solve(b, pours, [], {}); Fd = Th.findings(Th.assess(parts, F, {}), F, {});
  ok(has(Fd, 'note', /No part has a power yet/) && has(Fd, 'note', /No power set: U1/) && !Fd.some(x => x.level === 'good') && Th.findings([], F, {})[0].level === 'note', 'a design without powers asks for them');
  // little copper on a warm board
  parts = [{ ref: 'U1', footprint: 'SOT-223', text: 'regulator', box: [3, 7, 9.5, 10.5], power: 0.2 }]; F = Th.solve(b, bareCu, parts.map(p => ({ box: p.box, w: p.power })), { h: 10 }); ok(has(Th.findings(Th.assess(parts, F, {}), F, {}), 'note', /Only 0 % of the board is copper\. A ground pour on both sides/), 'a board without copper is told to get a pour'); }

// ----- the open design as board, copper and parts -----
{ const D = { board: { w: 20, h: 20, shape: { type: 'ellipse' } }, lib: { C1: { name: 'LDO', package: 'SOT-223-3' }, C77: { footprint: { name: 'R0402' } } }, rules: { layers: 4, copperOz: 2 }, components: [{ ref: 'U1', type: 'part', value: 'LDO', lcsc: 'C1', footprint: 'LCSC:C1', pcb: { x: 10, y: 10 } }, { ref: 'R1', type: 'resistor', value: '10k', footprint: 'LCSC:C77', pcb: { x: 5, y: 10, side: 'B' } }, { ref: 'R9', type: 'resistor', value: '1k' }],
    pcb: { traces: [{ layer: 'F', w: 0.3, net: 'A', pts: [[5, 10], [10, 10]] }, { layer: 'B', w: 0.2, net: 'B', pts: [[5, 10], [5, 12]] }, { layer: 'F', pts: [[1, 1]] }], vias: [{ x: 10, y: 10, d: 0.6, thermal: true }], holes: [{ x: 10, y: 3, d: 2 }], pours: [{ net: 'GND', layer: 'F', whole: true }, { net: 'GND', layer: 'B', pts: [[0, 0], [10, 0], [10, 20], [0, 20]], hatch: true }, { layer: 'F', pts: [[0, 0], [1, 0], [1, 1]] }] } };
  let Mo = Th.fromDesign(D, { planes: { In1: 'GND', In2: null }, pads: c => c.ref === 'U1' ? [{ x: 10, y: 10, w: 3, h: 2, ep: true, layer: 'F' }, { x: 8, y: 12, w: 1, h: 1, drill: 0.8 }] : [{ x: 4.5, y: 10, w: 0.5, h: 0.5 }, { x: 5.5, y: 10, w: 0.5, h: 0.5 }] });
  ok(Mo.board.poly.length === 96 && Mo.board.thickness === 1.6 && Mo.board.holes.length === 1 && Mo.layers === 4 && Mo.copper.map(L => L.name + ':' + L.oz + ':' + (L.full ? 1 : 0)).join() === 'F:2:0,B:2:0,In1:0.5:1,In2:0.5:0', 'a round 4-layer board: outline, hole, outer copper 2 oz, one inner plane');
  ok(Mo.copper[0].tracks.length === 1 && Mo.copper[1].tracks.length === 1 && Mo.copper[0].pours.length === 1 && Mo.copper[0].pours[0].whole && Mo.copper[1].pours[0].hatch && Mo.copper[1].pours[0].pts.length === 4, 'tracks and pours by layer; a pour without a net is left out');
  ok(Mo.copper[0].pads.length === 2 && Mo.copper[1].pads.length === 3 && Mo.copper[2].pads.length === 1, 'pads on their side; a drilled pad on every layer');
  ok(Mo.parts.length === 2 && Mo.parts[0].ep.w === 3 && Mo.parts[0].box.join() === '7.5,9,11.5,12.5' && Mo.parts[1].side === 'B' && Mo.parts[1].ep === null && Mo.vias[0].thermal, 'placed parts with their outline and exposed pad; unplaced parts are left out');
  const src = Mo.parts.map(p => ({ box: p.box, w: p.ref === 'U1' ? 0.3 : 0 })), F = Th.solve(Mo.board, Mo.copper, src, { h: 10 }), rows = Th.assess(Mo.parts.map(p => Object.assign({}, p, { power: p.ref === 'U1' ? 0.3 : 0 })), F, {}, Mo);
  near(F.heatOut, 0.3, 1e-6, 'and it solves'); ok(rows[0].ref === 'U1' && rows[0].vias === 1 && rows[0].tracks === 1 && rows[0].cu > 0.5 && rows[0].pkg === 'SOT-223' && /R0402/.test(Mo.parts[1].footprint), 'its via and track are found under the part; the package comes from the library part');
  Mo = Th.fromDesign({ board: { w: 30, h: 10 }, components: [{ ref: 'U1', value: 'x', pcb: { x: 3, y: 3 } }], pcb: { flex: { on: true, thickness: 0.12 } } }); ok(Mo.board.poly.length === 4 && Mo.board.thickness === 0.12 && Mo.layers === 2 && Mo.oz === 1 && Mo.parts[0].box.join() === '2,2,4,4' && Mo.copper.length === 2, 'a plain design without the PCB code: rectangle, 2 layers of 1 oz, a small box per part'); }

// ----- the colours of the map -----
{ ok(Th.colour(0).join() === '43,75,214' && Th.colour(1).join() === '224,53,43' && Th.colour(-3).join() === Th.colour(0).join() && Th.colour(9).join() === Th.colour(1).join() && Th.colour(0.5).every(v => v >= 0 && v <= 255), 'blue is cold, red is hot');
  const F = Th.solve(rect(20, 10), [], [{ box: [0, 0, 20, 10], w: 0.1 }], { h: 10 }); ok(Th.range(F, 25).join() === '25,50' && Th.range(Th.solve(rect(20, 10), [], [], {}), 25).join() === '25,26', 'the scale runs from the air temperature to the hottest spot'); }

console.log(`${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0);
