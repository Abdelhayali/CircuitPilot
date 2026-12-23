// writes docs/CHIP_LIBRARY.md: the tables of analog and digital blocks with the figures measured by tools/check_templates.py
//   node tools/make_chip_library_doc.mjs <templates.json>
//   node tools/make_chip_library_doc.mjs --checks <checks.json>      only the table with the wiring, the corners and the random samples
import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module';
const R = createRequire(import.meta.url), A = R('../js/chipanalog.js'), D = R('../js/digitaltemplates.js'), root = path.join(import.meta.dirname, '..');
if (process.argv[2] === '--checks') {
  const C = JSON.parse(fs.readFileSync(process.argv[3], 'utf8')), file = path.join(root, 'docs', 'CHIP_LIBRARY.md'), rows = [], n = { all: 0, wired: 0, corners: 0 };
  const top = o => Math.max(0, ...Object.values((o && o.miss) || {})), most = l => (l.length > 3 ? l.slice(0, 3).join(', ') + ' and ' + (l.length - 3) + ' more' : l.join(', '));
  for (const [k, t] of Object.entries(A.TEMPLATES)) {
    const c = C[k]; if (!c) continue; n.all++;
    const w = c.wired || {}, cut = (w.warn || []).some(x => /stopped after/.test(x)), run = o => !o || o.err || o.good == null ? 'not run' : top(o) >= o.runs / 2 ? 'not finished' : `${o.good} of ${o.runs}`;
    if (w.pass) n.wired++; if (c.corners && c.corners.good === c.corners.runs) n.corners++;
    rows.push(`| \`${k}\` | ${w.pass ? 'pass' : cut ? 'not finished' : 'misses ' + most((w.bad || []).map(x => x.replace(/_(mhz_v|mvdb|mvpp|vus|db|mhz|khz|ua|uw|mw|nw|mv|uv|ns|us|ps|lsb|deg|pct|kohm|ppm|na|fj|v)$/, '').replace(/_/g, ' ')))} | ${run(c.corners)} | ${run(c.mc)} |`);
  }
  const part = `<!-- checks -->
## With the wiring, at the corners, with random differences

The tables above are for the typical corner without the wires. This one shows how much margin the start circuits have:

- **With the wiring:** all targets again, with the resistance and capacitance of the wires in the layout.
- **Corners:** the circuit without wires at 21 combinations of process corner, -20 to 85 °C and supply ±10 %. The number says how
  many of them meet every target.
- **Random samples:** 40 circuits with random differences between the transistors. The number is how many meet every target.
- A run without a value counts as a miss. "Not finished" means that the simulation reached its time limit: nothing is known then.

${n.wired} of ${n.all} blocks meet all targets with their wiring, and ${n.corners} meet them at all 21 corners. **The blocks are start circuits, not
finished ones.** Run **Auto-size** and these checks for your own targets before you use a block in a chip.

| Id | With the wiring | Corners | Random samples |
|---|---|---|---|
${rows.join('\n')}

<!-- /checks -->
`;
  let md = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').replace(/<!-- checks -->[\s\S]*<!-- \/checks -->\n\n?/, '');
  md = md.replace('\n## Digital blocks\n', () => '\n' + part + '\n## Digital blocks\n').replace('before layout; run the other corners for your design.', 'before layout; a table further down shows the wiring, the corners and random samples.');
  fs.writeFileSync(file, md); console.log(n); process.exit(0);
}
const res = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const UNIT = [[/_db$/, 'dB'], [/_mhz$/, 'MHz'], [/_khz$/, 'kHz'], [/_ua$/, 'µA'], [/_uw$/, 'µW'], [/_mw$/, 'mW'], [/_nw$/, 'nW'], [/_mv$/, 'mV'], [/_uv$/, 'µV'], [/_ns$/, 'ns'], [/_us$/, 'µs'], [/_ps$/, 'ps'], [/_lsb$/, 'LSB'], [/_deg$/, '°'], [/_pct$/, '%'], [/_kohm$/, 'kΩ'], [/_ppm$/, 'ppm/°C'], [/_na$/, 'nA'], [/_fj$/, 'fJ'], [/_v$/, 'V']];
const fig = (k, v) => { const u = UNIT.find(([re]) => re.test(k)); return `${k.replace(u ? u[0] : /$^/, '').replace(/_/g, ' ')} ${Math.abs(v) < 1e-3 ? 0 : +v.toPrecision(3)}${u ? ' ' + u[1] : ''}`; };
let n = 0, clean = 0; const out = [];
for (const f of A.FAMILIES) {
  out.push(`\n### ${f}\n`, '| Id | Block | Simulated (typical corner) | Layout |', '|---|---|---|---|');
  for (const [k, t] of Object.entries(A.TEMPLATES).filter(([, t]) => t.family === f)) {
    const r = res[k] || {}, old = ['comp', 'env_det', 'rx_amp', 'ramp_adc'].includes(k), v = r.values || {}; n++;
    const figs = Object.keys(t.targets).filter(x => v[x] != null).slice(0, 5).map(x => fig(x, v[x])).join(', '), l = r.layout, ok = old || (l && l.clean); if (ok) clean++;
    out.push(`| \`${k}\` | ${t.label}${t.arch ? ` (${t.arch})` : ''} | ${figs || (old ? 'targets pass' : '')}${r.sim === false ? ' (not all targets pass)' : ''} | ${ok ? 'clean' + (l && l.width ? `, ${Math.round(l.width)} × ${Math.round(l.height)} µm` : '') : l ? 'not clean yet' : 'not tried yet'} |`);
  }
}
const dig = []; for (const f of D.FAMILIES) { dig.push(`\n### ${f}\n`, '| Id | Block | Cells | Flip-flops |', '|---|---|---|---|'); for (const b of D.BLOCKS.filter(b => b.family === f)) dig.push(`| \`${b.id}\` | ${b.label}. ${b.about} | ${b.cells} | ${b.flops} |`); }
fs.writeFileSync(path.join(root, 'docs', 'CHIP_LIBRARY.md'), `# ChipPilot library

${n} analog blocks and ${D.BLOCKS.length} digital blocks to start from. Pick one in ChipPilot under **Start from**, or ask the assistant for it.

- **Analog blocks** are transistor-level netlists for IHP SG13G2 (130 nm) with tests, targets and sizing ranges. After you change
  the circuit, the process or a target, **Auto-size** finds new sizes and **Make the layout** draws the block again.
- **Digital blocks** are Verilog with a testbench. Each testbench passes, and each block is synthesizable. The cell counts are
  generic gates before mapping to a process.
- ARM processors are not included: they need a licence from Arm. The RISC-V processor does the same job, and the APB and AHB
  blocks connect your logic to an Arm core you have licensed.
- Not checked yet: silicon. The analog figures are for the typical corner before layout; run the other corners for your design.

## Analog blocks

${clean} of ${n} have a clean layout (DRC 0, LVS match). "Not tried yet" means only the simulation was run.
${out.join('\n')}

## Digital blocks
${dig.join('\n')}

This page is made by \`tools/make_chip_library_doc.mjs\` from the results of \`tools/check_templates.py\` and \`tools/check_chiplib.py\`.
`);
console.log(n, 'analog,', clean, 'clean layouts,', D.BLOCKS.length, 'digital');
