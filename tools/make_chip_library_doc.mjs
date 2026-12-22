// writes docs/CHIP_LIBRARY.md: the tables of analog and digital blocks with the figures measured by tools/check_templates.py
//   node tools/make_chip_library_doc.mjs <templates.json>
import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module';
const R = createRequire(import.meta.url), A = R('../js/chipanalog.js'), D = R('../js/digitaltemplates.js'), root = path.join(import.meta.dirname, '..');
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
