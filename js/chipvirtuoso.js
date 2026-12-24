'use strict';
// ChipPilot to Cadence Virtuoso: an analog block as files that Virtuoso reads. The finished layout goes as GDS and the netlist as CDL
// (both read by Virtuoso itself); two SKILL scripts build the schematic and the floor plan with the devices of the user's own PDK.
// The scripts are written in the plain list form of SKILL, so that tools/test_chipvirtuoso.mjs can run them against a small
// imitation of the database. They never write over a cellview that exists.
const ChipVirtuoso = (() => {
  const str = s => '"' + String(s).replace(/[\\"]/g, '').replace(/[\r\n]+/g, ' ') + '"', num = v => { const t = (+v).toFixed(4).replace(/\.?0+$/, ''); return t === '-0' || t === '' ? '0' : t; };
  const isMos = d => d.type === 'nmos' || d.type === 'pmos';
  const vals = (d, m) => [um(d.w), um(d.l), isMos(d) ? d.ng || 1 : d.b || 0, m].map(str).join(' ');
  const um = v => +(v * 1e6).toFixed(4) + 'u';
  const plain = (s, what) => { const t = String(s || '').trim(); if (!/^[A-Za-z_][\w.-]{0,60}$/.test(t)) throw new Error(`${what}: use letters, digits and _ (it is "${t}")`); return t; };
  // the names a pin may have on the symbol of a PDK, best first; "B" of a resistor is its substrate in most kits
  const PIN = { mos: { d: ['D'], g: ['G'], s: ['S'], b: ['B', 'BULK', 'SUB'] }, cap: { plus: ['PLUS', 'P', 'TOP', 'A'], minus: ['MINUS', 'N', 'BOT', 'BOTTOM', 'B'] }, res: { a: ['PLUS', 'P', 'A', '1'], b: ['MINUS', 'N', '2'], bn: ['B', 'BN', 'BULK', 'SUB', '3'] } };
  const names = (d, pin) => [...new Set([...(d.type === 'res' && pin === 'b' ? [] : [pin.toUpperCase()]), ...((PIN[isMos(d) ? 'mos' : d.type] || {})[pin] || [])])];
  const wire = d => '(list ' + Object.entries(d.nets).map(([p, n]) => `(list (list ${names(d, p).map(str).join(' ')}) ${str(n)})`).join(' ') + ')';

  // a size that the cell of the other kit has no parameter for must not get lost in silence
  const lost = (list, mult) => list.flatMap(d => { const q = d.param || {}, n = isMos(d) ? d.ng || 1 : d.b || 0, f = isMos(d) ? q.fingers : q.bends, one = isMos(d) ? 1 : 0; return [...(!f && n > one ? [`(cpWarn ${str(d.name)} ${str(`${n} ${isMos(d) ? 'fingers' : 'bends'} are not set: the cell has no parameter for them`)})`] : []), ...(mult && !q.mult && (d.m || 1) > 1 ? [`(cpWarn ${str(d.name)} ${str(`${d.m} in parallel are not set: the cell has no multiplier, place it ${d.m} times`)})`] : [])]; }).map(l => l + '\n').join('');
  // the settings at the top of both scripts: what differs between kits
  function head(x, o, what) {
    const kinds = [...new Map(x.devices.map(d => [d.kind, d])).values()];
    return `; ${what} of ${x.top}, made by ChipPilot (CircuitPilot).
; In the CIW (the Virtuoso main window) type:  load("${x.top}_${what === 'Schematic' ? 'schematic' : 'floorplan'}.il")
; It stops when the view is there already: it never writes over your work.

; ----- settings: check these against your PDK -----
(setq cpLib ${str(o.lib)})          ; the library that gets the cell; it must exist
(setq cpPdk ${str(o.pdk)})          ; the library of your PDK with the devices
(setq cpCell ${str(x.top)})
; model in the netlist, cell in the PDK library, names of width, length, fingers (a resistor: bends), multiplier in the CDF ("" = the cell has none)
(setq cpMap (list
${kinds.map(d => { const q = d.param || {}; return `  (list ${[d.kind, d.cell || d.kind, q.w == null ? 'w' : q.w, q.l == null ? 'l' : q.l, isMos(d) ? q.fingers || '' : q.bends || '', q.mult || ''].map(str).join(' ')})`; }).join('\n')}))

; ----- from here on nothing has to be changed -----
(setq cpBad 0)
(defun cpWarn (inst text) (setq cpBad (plus cpBad 1)) (printf "ChipPilot: %s: %s\\n" inst text))
(defun cpKind (model) (let (m) (setq m (assoc model cpMap)) (unless m (error "ChipPilot: %s is not in cpMap\\n" model)) m))
; the parameters of a device as (name value) pairs: values = width, length, fingers, multiplier
(defun cpParams (kind values) (let (out k) (setq k (cddr kind)) (foreach v values (unless (equal (car k) "") (setq out (cons (list (car k) v) out))) (setq k (cdr k))) (reverse out)))
; the net of a terminal: the first entry that lists its name
(defun cpNet (conns term) (let (net) (foreach c conns (when (and (null net) (member (upperCase term) (car c))) (setq net (cadr c)))) net))
`;
  }

  // the schematic: every device with a short wire and the name of its net at each terminal
  function schematic(x, o) {
    const D = x.devices, cols = Math.max(3, Math.ceil(Math.sqrt(D.length * 1.4))), row = d => d.type === 'pmos' ? 0 : isMos(d) ? 1 : 2;
    const L = D.slice().sort((a, b) => row(a) - row(b)).map((d, i) => `  (list ${str(d.name)} ${str(d.kind)} (list ${vals(d, d.m || 1)}) ${wire(d)} ${num((i % cols) * 3)} ${num(-Math.floor(i / cols) * 2.5)})`);
    const pins = x.pins.map((p, i) => `(list ${str(p)} ${str({ input: 'input', output: 'output' }[(x.digital || {})[p]] || 'inputOutput')} ${num(-3)} ${num(-i * 0.5)})`);
    return head(x, o, 'Schematic') + `
; name, model, (width length fingers multiplier), connections, x, y
(setq cpDevices (list
${L.join('\n')}))
(setq cpPins (list ${pins.join(' ')}))

(defun cpSchematic ()
  (let (cv master inst kind box mid pt end done net w)
    (unless (ddGetObj cpLib) (error "ChipPilot: there is no library %s\\n" cpLib))
    (when (ddGetObj cpLib cpCell "schematic") (error "ChipPilot: %s/%s/schematic is there already: rename it or change cpCell\\n" cpLib cpCell))
    (foreach d cpDevices (unless (ddGetObj cpPdk (cadr (cpKind (cadr d))) "symbol") (error "ChipPilot: no symbol %s in %s: correct cpPdk or cpMap\\n" (cadr (cpKind (cadr d))) cpPdk)))
    (setq cv (dbOpenCellViewByType cpLib cpCell "schematic" "schematic" "w"))
    (foreach d cpDevices
      (setq kind (cpKind (cadr d)))
      (setq master (dbOpenCellViewByType cpPdk (cadr kind) "symbol"))
      (setq inst (dbCreateInst cv master (car d) (list (nth 4 d) (nth 5 d)) "R0"))
      (foreach p (cpParams kind (nth 2 d)) (dbReplaceProp inst (car p) "string" (cadr p)))
      (setq box (dbGetq inst bBox))
      (setq mid (quotient (plus (car (car box)) (car (cadr box))) 2.0))
      (setq done nil)
      (foreach term (dbGetq master terminals)
        (setq net (cpNet (nth 3 d) (dbGetq term name)))
        (if net
          (progn
            (setq box (dbTransformBBox (dbGetq (dbGetq (car (dbGetq term pins)) fig) bBox) (dbGetq inst transform)))
            (setq pt (list (quotient (plus (car (car box)) (car (cadr box))) 2.0) (quotient (plus (cadr (car box)) (cadr (cadr box))) 2.0)))
            (setq end (list (plus (car pt) (if (lessp (car pt) mid) -0.375 0.375)) (cadr pt)))
            (setq w (schCreateWire cv "draw" "full" (list pt end) 0.0625 0.0625 0.0))
            (schCreateWireLabel cv (car w) end net "lowerCenter" "R0" "stick" 0.0625 nil)
            (setq done (cons net done)))
          (cpWarn (car d) (strcat "terminal " (dbGetq term name) " has no net: add its name to the connections"))))
      (foreach c (nth 3 d) (unless (member (cadr c) done) (cpWarn (car d) (strcat "net " (cadr c) " found no terminal")))))
    (foreach p cpPins
      (setq master (dbOpenCellViewByType "basic" (cond ((equal (cadr p) "input") "ipin") ((equal (cadr p) "output") "opin") (t "iopin")) (if (equal (cadr p) "inputOutput") "symbolr" "symbol")))
      (setq pt (list (nth 2 p) (nth 3 p)))
      (schCreatePin cv master (car p) (cadr p) nil pt "R0")
      (setq end (list (plus (car pt) 0.375) (cadr pt)))
      (setq w (schCreateWire cv "draw" "full" (list pt end) 0.0625 0.0625 0.0))
      (schCreateWireLabel cv (car w) end (car p) "lowerCenter" "R0" "stick" 0.0625 nil))
    (schCheck cv)
    (dbSave cv)
    (printf "ChipPilot: %s/%s/schematic made with %d devices, %d warnings. Check the parameters of one device in the property form.\\n" cpLib cpCell (length cpDevices) cpBad)
    cv))
${lost(D, true)}(cpSchematic)
`;
  }

  // the floor plan: the layout cells of the PDK where the floor plan has the devices, with their nets, and the outline and pins
  function floorplan(x, o, place) {
    const by = new Map(x.devices.filter(d => !d.dummy).map(d => [d.name, d])), used = {};
    const L = place.boxes.map(b => {
      const d = by.get(b.base), n = b.dummy ? `XDUM${used['%'] = (used['%'] || 0) + 1}` : b.unit && place.boxes.filter(q => q.base === b.base && !q.dummy).length > 1 ? `${d.name}_${b.unit}` : d.name;
      const nets = b.dummy ? Object.fromEntries(Object.keys(d.nets).map(p => [p, d.nets.b])) : d.nets, m = isMos(d) ? 1 : d.m || 1;      // the units of a transistor are cells of their own
      return `  (list ${str(n)} ${str(d.kind)} (list ${vals(d, m)}) ${wire(Object.assign({}, d, { nets }))} ${num(b.x + b.w / 2 - place.ox)} ${num(b.y + b.h / 2 - place.oy)})`;
    });
    return head(x, o, 'Floor plan') + `(setq cpView "floorplan")               ; not "layout": the finished layout from the GDS file goes there
(setq cpPinLayer (list ${str(o.pinLayer || 'Metal3')} "pin"))   ; layer and purpose for the pins
(setq cpEdge (list "prBoundary" "drawing"))  ; layer and purpose for the outline

; name, model, (width length fingers multiplier), connections, middle of the device in um
(setq cpUnits (list
${L.join('\n')}))
(setq cpPins (list ${place.pins.map(p => `(list ${str(p.net)} ${str({ input: 'input', output: 'output' }[(x.digital || {})[p.net]] || 'inputOutput')} (list ${num(p.x0 - place.ox)} ${num(p.y0 - place.oy)}) (list ${num(p.x1 - place.ox)} ${num(p.y1 - place.oy)}))`).join(' ')}))
(setq cpBox (list (list 0 0) (list ${num(place.w)} ${num(place.h)})))

(defun cpFloorplan ()
  (let (cv inst kind box net fig)
    (unless (ddGetObj cpLib) (error "ChipPilot: there is no library %s\\n" cpLib))
    (when (ddGetObj cpLib cpCell cpView) (error "ChipPilot: %s/%s/%s is there already: rename it or change cpView\\n" cpLib cpCell cpView))
    (foreach d cpUnits (unless (ddGetObj cpPdk (cadr (cpKind (cadr d))) "layout") (error "ChipPilot: no layout %s in %s: correct cpPdk or cpMap\\n" (cadr (cpKind (cadr d))) cpPdk)))
    (setq cv (dbOpenCellViewByType cpLib cpCell cpView "maskLayout" "w"))
    (foreach d cpUnits
      (setq kind (cpKind (cadr d)))
      (setq inst (dbCreateParamInstByMasterName cv cpPdk (cadr kind) "layout" (car d) (list 0 0) "R0" 1 (mapcar (lambda (p) (list (car p) "string" (cadr p))) (cpParams kind (nth 2 d)))))
      (if inst
        (progn
          (setq box (dbGetq inst bBox))
          (dbMoveFig inst nil (list (list (difference (nth 4 d) (quotient (plus (car (car box)) (car (cadr box))) 2.0)) (difference (nth 5 d) (quotient (plus (cadr (car box)) (cadr (cadr box))) 2.0))) "R0"))
          (foreach term (dbGetq (dbGetq inst master) terminals)
            (setq net (cpNet (nth 3 d) (dbGetq term name)))
            (if net (dbCreateConnByName (dbMakeNet cv net) inst (dbGetq term name)) (cpWarn (car d) (strcat "terminal " (dbGetq term name) " has no net")))))
        (cpWarn (car d) "the device could not be placed")))
    (foreach p cpPins
      (setq net (dbMakeNet cv (car p)))
      (unless (dbGetq net term) (dbCreateTerm net (car p) (cadr p)))
      (setq fig (dbCreateRect cv cpPinLayer (list (nth 2 p) (nth 3 p))))
      (if fig (dbCreatePin net fig) (cpWarn (car p) "no pin drawn: correct cpPinLayer")))
    (unless (dbCreateRect cv cpEdge cpBox) (cpWarn cpCell "no outline drawn: correct cpEdge"))
    (dbSave cv)
    (printf "ChipPilot: %s/%s/%s made with %d devices, %d warnings\\n" cpLib cpCell cpView (length cpUnits) cpBad)
    cv))
${lost(x.devices, false)}(cpFloorplan)
`;
  }

  function readme(x, o, f) {
    const n = x.top, has = k => f.some(q => q.name === n + k), L = [`${n}: from ChipPilot to Cadence Virtuoso`, '='.repeat(60), ''];
    L.push(`Process of this block: ${x.process || 'unknown'}. Use the PDK of the same process in Virtuoso.`, `Your library: ${o.lib}     Device library of the PDK: ${o.pdk}`, 'Copy this folder to the machine where Virtuoso runs and start Virtuoso there, or give the full path of a file.', '');
    let k = 1; const step = (t, ...l) => L.push(`${k++}. ${t}`, ...l.map(q => '   ' + q), '');
    step(`Library. In the Library Manager: File > New > Library, name ${o.lib}, attached to the technology library of your PDK.`);
    step('Schematic, drawn with the symbols of your PDK. In the CIW:', `load("${n}_schematic.il")`, 'It prints a warning for every terminal it could not connect. Names of cells and parameters stand at the top of the file.', 'Parameters are set without the callbacks of the PDK: open the property form of one device of each kind and check it.', 'Then Check and Save, and Create > Cellview > From Cellview for the symbol.');
    if (has('.gds')) step('Finished layout (exact, with all wires). CIW: File > Import > Stream, or in a terminal:', `strmin -library ${o.lib} -strmFile ${n}.gds -topCell ${n} -view layout -attachTechFileOfLib ${o.pdk} -layerMap <layer map of your PDK>`, 'The layer map comes with the PDK. The devices arrive as plain shapes, not as PCells.');
    else L.push('(There is no finished layout in this folder: press Make the layout in ChipPilot first, then export again.)', '');
    if (has('_floorplan.il')) step('Floor plan with the PCells of your PDK, to wire it yourself in Layout XL. In the CIW:', `load("${n}_floorplan.il")`, `It makes ${o.lib}/${n}/floorplan: every device in its place, with its nets, the outline and the pins. No wires.`, 'The PCells of your PDK can be larger than the devices in ChipPilot (own guard rings): look for overlaps before you wire.');
    step('Check with the rule decks of your PDK: DRC, then LVS of the layout against the schematic, or against the netlist', `${n}.cdl (File > Import > CDL also makes a schematic from it).`);
    L.push('Checked so far: ' + (x.clean ? 'the layout passed DRC and LVS with the open decks in ChipPilot.' : 'the layout is not proven clean in ChipPilot.'), 'The two scripts were tested against an imitation of the Virtuoso database, not inside Virtuoso. If one stops with an error,', 'send the text of the CIW; both only make new views and do not change existing ones.', '');
    return L.join('\r\n');
  }

  // ----- Spectre: the block as a netlist in Spectre's own language, with the cells and parameter names of the kit -----
  const path = (s, what) => { const t = String(s || '').trim(); if (t && !/^[\w.\/:~+\-\\$]+$/.test(t)) throw new Error(`${what}: this path has a character that cannot be used ("${t}")`); return t.replace(/\\/g, '/'); };
  function spectre(x, o) {
    const order = d => isMos(d) ? ['d', 'g', 's', 'b'] : d.type === 'cap' ? ['plus', 'minus'] : d.type === 'res' ? ['a', 'b', 'bn'] : [];
    const line = d => {
      const q = d.param || {}, n = isMos(d) ? d.ng || 1 : d.b || 0, f = isMos(d) ? q.fingers : q.bends, k = order(d), pins = [...k.filter(p => d.nets[p] != null), ...Object.keys(d.nets).filter(p => !k.includes(p))], P = [];
      if (q.w !== '' && d.w) P.push(`${q.w || 'w'}=${um(d.w)}`); if (q.l !== '' && d.l) P.push(`${q.l || 'l'}=${um(d.l)}`); if (f && n) P.push(`${f}=${n}`); if (q.mult !== '') P.push(`${q.mult || 'm'}=${d.m || 1}`);
      return `    ${d.name} (${pins.map(p => d.nets[p]).join(' ')}) ${d.cell || d.kind} ${P.join(' ')}`;
    };
    const sup = x.pins.filter(p => /^(a?vdd\w*|vcc\w*)$/i.test(p)), gnd = x.pins.filter(p => /^(a?vss\w*|gnd\w*)$/i.test(p)), models = path(o.models, 'Spectre model file'), sec = plain(o.section || 'tt', 'Model section');
    const net = `// ${x.top}: netlist for Cadence Spectre, made by ChipPilot (CircuitPilot) from the same circuit as the layout.
// Cells and parameter names are those of ${o.pdk}. Check one device of each kind against its CDF before you trust a result.
simulator lang=spectre

subckt ${x.top} (${x.pins.join(' ')})
${x.devices.map(line).join('\n')}
ends ${x.top}
`;
    const tb = `// A first test for ${x.top} in Spectre:  spectre ${x.top}_tb.scs
// It finds the operating point. Add your sources and analyses below; the tests of ChipPilot are not translated.
simulator lang=spectre
global 0
// the models of your PDK${models ? '' : ': put the path of its Spectre model file here'}
include "${models || '/path/to/the/models/of/your/pdk.scs'}" section=${sec}
include "${x.top}.scs"

parameters vdd=${+o.vdd || 1.2}
${sup.map(p => `V_${p} (${p} 0) vsource dc=vdd`).join('\n')}
${gnd.map(p => `V_${p} (${p} 0) vsource dc=0`).join('\n')}
DUT (${x.pins.join(' ')}) ${x.top}

op dc
save DUT:all
`;
    return [{ name: 'spectre/' + x.top + '.scs', data: net }, { name: 'spectre/' + x.top + '_tb.scs', data: tb }];
  }
  // ----- Calibre: the two small control files that point it at this layout and netlist, then include the foundry's rule file -----
  function calibre(x, o) {
    const n = x.top, drc = path(o.drcRules, 'Calibre DRC rule file'), lvs = path(o.lvsRules, 'Calibre LVS rule file'), lay = [`LAYOUT PATH "../${n}.gds"`, `LAYOUT PRIMARY "${n}"`, 'LAYOUT SYSTEM GDSII'];
    return [{ name: 'calibre/drc.svrf', data: [...lay, 'DRC RESULTS DATABASE "drc.results" ASCII', 'DRC SUMMARY REPORT "drc.summary" REPLACE HIER', 'DRC MAXIMUM RESULTS 1000', `INCLUDE "${drc || '/path/to/the/DRC/rule/file/of/your/pdk'}"`, ''].join('\n') },
      { name: 'calibre/lvs.svrf', data: [...lay, `SOURCE PATH "../${n}.cdl"`, `SOURCE PRIMARY "${n}"`, 'SOURCE SYSTEM SPICE', 'LVS REPORT "lvs.report"', 'LVS REPORT MAXIMUM 50', `INCLUDE "${lvs || '/path/to/the/LVS/rule/file/of/your/pdk'}"`, ''].join('\n') },
      { name: 'calibre/run.sh', data: `#!/bin/sh\n# DRC, then LVS, with Calibre. Results: drc.summary, drc.results, lvs.report\ncd "$(dirname "$0")"\ncalibre -drc -hier drc.svrf > drc.log 2>&1; grep -i "TOTAL DRC Results Generated" drc.summary\ncalibre -lvs -hier lvs.svrf > lvs.log 2>&1; grep -i -m1 "CORRECT\\|INCORRECT" lvs.report\n` }];
  }

  // x = {top, pins, devices, digital, cdl, process, clean}; o = {lib, pdk, pinLayer}; place = ChipFloor.place(...) or null; gds, lef = bytes or null
  function files(x, o, { place = null, gds = null, lef = null } = {}) {
    o = Object.assign({}, o, { lib: plain(o.lib, 'Your library'), pdk: plain(o.pdk, 'Device library') });
    if (!x.devices.length) throw new Error('The block has no devices.');
    // the names of another kit: o.map = { model: { cell, w, l, fingers, mult } }; an empty name = the cell has no such parameter
    if (o.map) x = Object.assign({}, x, { devices: x.devices.map(d => { const q = o.map[d.kind]; if (!q) return d; const pick = k => q[k] == null ? (d.param || {})[k] : String(q[k]).trim(); return Object.assign({}, d, { cell: q.cell ? plain(q.cell, 'Cell for ' + d.kind) : d.cell, param: { w: pick('w'), l: pick('l'), fingers: pick('fingers'), bends: isMos(d) ? '' : q.fingers == null ? (d.param || {}).bends : q.fingers, mult: pick('mult') } }); }) });
    const n = x.top, f = [{ name: n + '_schematic.il', data: schematic(x, o) }, { name: n + '.cdl', data: x.cdl }];
    if (gds) f.push({ name: n + '.gds', data: gds }); if (lef) f.push({ name: n + '.lef', data: lef });
    if (place) f.push({ name: n + '_floorplan.il', data: floorplan(x, o, place) });
    const more = [...spectre(x, o), ...(gds ? calibre(x, o) : [])], miss = [o.models ? '' : 'the path of the Spectre model file in spectre/' + n + '_tb.scs', gds && !o.drcRules ? 'the DRC rule file in calibre/drc.svrf' : '', gds && !o.lvsRules ? 'the LVS rule file in calibre/lvs.svrf' : ''].filter(Boolean);
    const text = ['', 'Spectre', `  spectre/${n}.scs is the circuit in Spectre's own language, spectre/${n}_tb.scs a first test (operating point):  cd spectre; spectre ${n}_tb.scs`, '  The tests and targets of ChipPilot are not translated: add your sources and analyses.',
      ...(gds ? ['', 'Calibre', '  cd calibre; sh run.sh   runs DRC and LVS of the GDS against the CDL netlist with the rule files of your PDK.', '  A foundry rule file that sets LAYOUT PATH or the result files itself must have those lines commented out.'] : []),
      ...(miss.length ? ['', 'Still to fill in: ' + miss.join('; ') + '.'] : []), 'The Spectre and Calibre files were not run in these tools.', ''].join('\r\n');
    return [{ name: 'README.txt', data: readme(x, o, f) + text }, ...f, ...more];
  }
  return { files, schematic, floorplan, spectre, calibre };
})();
if (typeof module !== 'undefined') module.exports = ChipVirtuoso;
