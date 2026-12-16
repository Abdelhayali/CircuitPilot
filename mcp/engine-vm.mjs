// The shared CircuitPilot engine (same code as the browser app) in a Node vm, for the MCP server and its job worker.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const FILES = [['lib.js', 'Lib'], ['model.js', 'Model'], ['strokefont.js', 'StrokeFont'], ['pcb.js', 'Pcb'], ['cnc.js', 'Cnc'], ['enclosure.js', 'Enclosure'], ['shape3d.js', 'Shape3D'], ['kicad.js', 'KiCad'], ['kicadimport.js', 'KiCadImport'],
  ['openlib.js', 'OpenLib'], ['easyeda.js', 'EasyEDA'], ['exports.js', 'Exports'], ['blocks.js', 'Blocks'], ['firmware.js', 'Firmware'], ['audit.js', 'Audit'], ['engine.js', 'Engine']];

export function loadEngine(root, log = () => { }) {
  const ctx = vm.createContext({
    console: { log, info: log, warn: log, error: log }, fetch, TextEncoder, TextDecoder, Blob, URL, URLSearchParams,
    setTimeout, clearTimeout, AbortController, AbortSignal,
  });
  for (const [file, name] of FILES)
    vm.runInContext(fs.readFileSync(path.join(root, 'js', file), 'utf8') + `\n;globalThis.${name} = ${name};`, ctx, { filename: file });
  // fast 3D kernel (Manifold, WASM) for the enclosure scripts; ready within ms, until then the BSP kernel is used
  // ctx.kernelReady: await it before running enclosure scripts (a fresh export worker must not fall back to the slow
  // kernel, where gap() and the 2D booleans do not exist)
  ctx.kernelReady = Promise.resolve(false);
  try {
    vm.runInContext(fs.readFileSync(path.join(root, 'js', 'vendor', 'manifold.js'), 'utf8'), ctx, { filename: 'manifold.js' });
    ctx.kernelReady = ctx.ManifoldModule({ wasmBinary: fs.readFileSync(path.join(root, 'js', 'vendor', 'manifold.wasm')) }).then(m => ctx.Shape3D.useManifold(m), e => { log('3D kernel not loaded: ' + e.message); return false; });
  } catch (e) { log('3D kernel not loaded: ' + e.message); }
  // open-library part lists straight from the app folder
  ctx.OpenLib.readIndex = async () => fs.readFileSync(path.join(root, 'data', 'open-parts.txt'), 'utf8');
  ctx.KiCad.readIndex = async () => fs.readFileSync(path.join(root, 'data', 'kicad-footprints.txt'), 'utf8');
  return ctx;
}

// Every file of the loaded project that the engine can make on its own (no browser): project, BOM, netlist,
// Gerbers, JLCPCB BOM + CPL, enclosure, EasyEDA. PDFs and images are drawn by the app window (render bridge).
export async function projectFiles(ctx, inc) {
  const { Model, Pcb, Exports: X } = ctx, S = Model.S, base = X.slug(S.name), hasPcb = !!(S.board.w && Pcb.placed().length);
  const files = {}, skipped = [], zip = async f => new Uint8Array(await ctx.makeZip(f).arrayBuffer());
  let drc = null, bomCheck = null;
  if (inc.has('project')) files[base + '.circuit.json'] = X.project();
  if (inc.has('bom')) files[base + '-bom.csv'] = X.bom();
  if (inc.has('firmware')) for (const [n, d] of Object.entries(ctx.Firmware.files())) files[`firmware/${base}/${n}`] = d;
  if (inc.has('netlist')) files[base + '.net'] = X.netlist();
  if (hasPcb) {
    if (inc.has('gerbers')) {
      drc = Pcb.drc().summary;
      const g = Pcb.gerbers(); for (const [n, t] of Object.entries(g)) files['gerbers/' + n] = t;
      files[base + '-gerbers.zip'] = await zip(g);
    }
    if (inc.has('jlcpcb')) {
      files[`jlcpcb/${base}-BOM-JLCPCB.csv`] = X.bomJlc(); files[`jlcpcb/${base}-CPL-JLCPCB.csv`] = X.cpl();
      // value / package / stock / one-number-per-part check: warnings only, at most ~10 s online (offline: "not checked")
      try { bomCheck = await ctx.Engine.bomCheck({ timeout_s: 10 }); files['jlcpcb/BOM-CHECK.txt'] = ctx.Engine.bomCheckText(bomCheck); }
      catch (e) { bomCheck = { warnings: [], note: 'BOM check skipped: ' + e.message }; }
      try { const ar = Pcb.assemblyReport(); if (ar.length) files['jlcpcb/HIDDEN-PADS.txt'] = 'Pads under parts (for JLCPCB\'s assembly questions)\n\n' + ar.map(r => '- ' + r.answer).join('\n') + '\n'; } catch (e) { }
    }
    if (inc.has('enclosure')) {
      try {
        const { files: e } = ctx.Engine.enclosureFiles({ service: 'all' }); for (const [n, d] of Object.entries(e)) files['enclosure/' + n] = d;
      } catch (e) { skipped.push('enclosure: ' + e.message); }
    }
    if (inc.has('easyeda')) {
      try {
        const sch = ctx.EasyEDA.exportSchematic({}), pcb = ctx.EasyEDA.exportPcb();
        const rules = ctx.EasyEDA.proRulesText();   // the board's rules for EasyEDA Pro (Design → Design Rule → Import)
        // several PCBs: the open one and its sheets (EasyEDA keeps one PCB per project)
        const L = Pcb.pcbList ? Pcb.pcbList() : [], open = L.length > 1 ? L[Pcb.activePcb()] : null;
        if (open) files['easyeda/WHICH-PCB.txt'] = 'This EasyEDA project is PCB ' + (open.index + 1) + ' "' + open.name + '" with schematic sheet ' + open.sheets.join(', ') + '. The design has ' + L.length + ' PCBs: open another one (select_pcb) and export again for it.\n';
        files[`easyeda/SCH_${base}.json`] = sch; files[`easyeda/PCB_${base}.json`] = pcb; files[`easyeda/RULES_${base}_EasyEDA-Pro.json`] = rules;
        files[`easyeda/${base}-easyeda.zip`] = await zip({ [`SCH_${base}.json`]: sch, [`PCB_${base}.json`]: pcb, [`RULES_${base}_EasyEDA-Pro.json`]: rules });
        // 4 layers: the inner planes are filled copper areas (EasyEDA refills them on Rebuild Copper Region)
        const pm = Pcb.rules().layers === 4 ? Pcb.planeMap() : null;
        const planeNote = pm ? '4 layers: the inner planes (Inner1 ' + (pm.In1 || '-') + ', Inner2 ' + (pm.In2 || '-') + ') are filled copper areas, one per board. Import in EasyEDA Pro with File → Import → EasyEDA (Standard), then import the RULES_…_EasyEDA-Pro.json under Design → Design Rule and run DRC. Do not press Shift+B (Rebuild Copper Region): the planes are already filled to match the Gerbers, and a rebuild refills them with EasyEDA\'s own rules.' + (Pcb.boardRegions && Pcb.boardRegions().length > 1 ? ' This is a panel of ' + Pcb.boardRegions().length + ' boards: DRC then reports GND / ' + (pm.In2 || 'power') + ' as disconnected between the boards — expected, the boards are joined only by the break-off tab.' : '') : '';
        if (open && planeNote) files['easyeda/WHICH-PCB.txt'] += planeNote + '\n';
        const bl = S.pcb.vias.filter(v => v.span).length, rn = [Pcb.easyedaRuleNote ? Pcb.easyedaRuleNote() : '', bl ? `${bl} blind via(s) arrive in EasyEDA as through vias (EasyEDA Standard has no blind vias): order from the CircuitPilot Gerbers, which have one drill file per layer pair` : ''].filter(Boolean).join('\n'); if (rn || planeNote) files['easyeda/EASYEDA-DRC-NOTE.txt'] = [rn, planeNote].filter(Boolean).join('\n') + '\n';
      } catch (e) { skipped.push('EasyEDA: ' + e.message); }
    }
  } else for (const k of ['gerbers', 'jlcpcb', 'enclosure', 'easyeda']) if (inc.has(k)) skipped.push(k + ': no PCB yet (generate_pcb)');
  return { files, skipped, drc, bom_check: bomCheck, vias: hasPcb ? Pcb.viaSummary() : null, base, name: S.name || 'Untitled', hasPcb, sheets: Math.max(1, (S.sheets || []).length), parts: S.components.length };
}
