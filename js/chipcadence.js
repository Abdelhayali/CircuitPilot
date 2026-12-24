'use strict';
// ChipPilot to Cadence Genus (synthesis) and Innovus (place and route): the design as a folder of Tcl scripts, for a machine that has
// these tools and a licence. Everything that belongs to a process sits in one file, setup.tcl: filled in for the open processes,
// from the user's own entries for any other kit. Genus runs in its common user interface, Innovus with its usual ("legacy") commands.
// tools/test_chipcadence.mjs runs the scripts in a real Tcl shell against an imitation of both tools; that is not Genus or Innovus.
const ChipCadence = (() => {
  const S = '$PDK_ROOT/sky130A/libs.ref/', G = '$PDK_ROOT/gf180mcuD/libs.ref/', I = '$PDK_ROOT/ihp-sg13g2/libs.ref/';
  const SC = S + 'sky130_fd_sc_hd/', GC = G + 'gf180mcu_fd_sc_mcu7t5v0/', GN = 'gf180mcu_fd_sc_mcu7t5v0__', IC = I + 'sg13g2_stdcell/';
  // lists are written with spaces between the entries, as the user types them for an own kit
  const KITS = {
    sky130A: {
      node: 130, libSlow: SC + 'lib/sky130_fd_sc_hd__ss_100C_1v60.lib', libFast: SC + 'lib/sky130_fd_sc_hd__ff_n40C_1v95.lib',
      lefs: `${SC}techlef/sky130_fd_sc_hd__nom.tlef ${SC}lef/sky130_fd_sc_hd.lef ${SC}lef/sky130_ef_sc_hd.lef`, gds: SC + 'gds/sky130_fd_sc_hd.gds', map: '$PDK_ROOT/sky130A/libs.tech/klayout/tech/sky130A.map',
      site: 'unithd', pwrPins: 'VPWR VPB', gndPins: 'VGND VNB', tap: 'sky130_fd_sc_hd__tapvpwrvgnd_1', tapStep: 26, endcap: 'sky130_fd_sc_hd__decap_3',
      fill: 'sky130_fd_sc_hd__fill_8 sky130_fd_sc_hd__fill_4 sky130_fd_sc_hd__fill_2 sky130_fd_sc_hd__fill_1', tie: 'sky130_fd_sc_hd__conb_1', diode: 'sky130_fd_sc_hd__diode_2',
      dontUse: 'sky130_fd_sc_hd__lpflow_* sky130_fd_sc_hd__probe*', bottom: 'met1', top: 'met5', vLayer: 'met4', hLayer: 'met5', pgWidth: 1.6, pgSpace: 1.7, pgPitch: 153.6,
      io: { edge: 8, libSlow: S + 'sky130_fd_io/lib/sky130_ef_io__gpiov2_pad_wrapped_ss_ss_100C_1v60_3v00.lib', libFast: S + 'sky130_fd_io/lib/sky130_ef_io__gpiov2_pad_wrapped_ff_ff_n40C_1v95_5v50.lib', lefs: S + 'sky130_fd_io/lef/sky130_ef_io.lef',
        gds: ['sky130_fd_io', 'sky130_ef_io', 'sky130_ef_io__gpiov2_pad_wrapped', 'sky130_ef_io__analog', 'sky130_ef_io__connect_vcchib_vccd_and_vswitch_vddio_slice_20um'].map(n => `${S}sky130_fd_io/gds/${n}.gds`).join(' '),
        corner: 'sky130_ef_io__corner_pad', fill: [20, 10, 5, 1].map(n => `sky130_ef_io__com_bus_slice_${n}um`).join(' '), sites: { sky130_io_site: [1, 200], sky130_corner_site: [200, 204] } } },
    gf180mcuD: {
      node: 180, libSlow: `${GC}lib/${GN}ss_125C_3v00.lib`, libFast: `${GC}lib/${GN}ff_n40C_3v60.lib`, lefs: `${GC}techlef/${GN}nom.tlef ${GC}lef/gf180mcu_fd_sc_mcu7t5v0.lef`, gds: GC + 'gds/gf180mcu_fd_sc_mcu7t5v0.gds',
      map: '$PDK_ROOT/gf180mcuD/libs.tech/klayout/tech/gf180mcu.map', site: 'GF018hv5v_mcu_sc7', pwrPins: 'VDD VNW', gndPins: 'VSS VPW', tap: GN + 'filltie', tapStep: 40, endcap: GN + 'endcap',
      fill: [64, 32, 16, 8, 4, 2, 1].map(n => GN + 'fill_' + n).join(' '), tie: `${GN}tieh ${GN}tiel`, diode: GN + 'antenna', dontUse: '', bottom: 'Metal1', top: 'Metal5', vLayer: 'Metal4', hLayer: 'Metal5', pgWidth: 1.6, pgSpace: 1.7, pgPitch: 153.6,
      io: { edge: 26, libSlow: G + 'gf180mcu_fd_io/lib/gf180mcu_fd_io__ss_125C_2v97.lib', libFast: G + 'gf180mcu_fd_io/lib/gf180mcu_fd_io__ff_n40C_3v63.lib', lefs: ['in_c', 'bi_24t', 'asig_5p0', 'dvdd', 'dvss', 'cor', 'fill10', 'fill5', 'fill1', 'fillnc'].map(n => `${G}gf180mcu_fd_io/lef/gf180mcu_fd_io__${n}.lef`).join(' '),
        gds: G + 'gf180mcu_fd_io/gds/gf180mcu_fd_io.gds', corner: 'gf180mcu_fd_io__cor', fill: ['fill10', 'fill5', 'fill1', 'fillnc'].map(n => 'gf180mcu_fd_io__' + n).join(' '), sites: { GF_IO_Site: [0.1, 350], GF_COR_Site: [355, 355] } } },
    'ihp-sg13g2': {
      node: 130, libSlow: IC + 'lib/sg13g2_stdcell_slow_1p08V_125C.lib', libFast: IC + 'lib/sg13g2_stdcell_fast_1p32V_m40C.lib', lefs: `${IC}lef/sg13g2_tech.lef ${IC}lef/sg13g2_stdcell.lef`, gds: IC + 'gds/sg13g2_stdcell.gds',
      map: '$PDK_ROOT/ihp-sg13g2/libs.tech/klayout/tech/sg13g2.map', site: 'CoreSite', pwrPins: 'VDD', gndPins: 'VSS', tap: '', tapStep: '', endcap: '', fill: 'sg13g2_fill_8 sg13g2_fill_4 sg13g2_fill_2 sg13g2_fill_1', tie: 'sg13g2_tiehi sg13g2_tielo',
      diode: 'sg13g2_antennanp', dontUse: '', bottom: 'Metal1', top: 'TopMetal2', vLayer: 'TopMetal1', hLayer: 'TopMetal2', pgWidth: 2.2, pgSpace: 4, pgPitch: 75.6,
      io: { edge: 140, libSlow: I + 'sg13g2_io/lib/sg13g2_io_slow_1p08V_3p0V_125C.lib', libFast: I + 'sg13g2_io/lib/sg13g2_io_fast_1p32V_3p6V_m40C.lib', lefs: I + 'sg13g2_io/lef/sg13g2_io.lef', gds: I + 'sg13g2_io/gds/sg13g2_io.gds', corner: 'sg13g2_Corner',
        fill: [10000, 4000, 2000, 1000, 400, 200].map(n => 'sg13g2_Filler' + n).join(' '), sites: {} } },
  };
  // what an own kit needs: [key, label, example, must]
  const FIELDS = [['libSlow', 'Timing library, slow corner (.lib)', '/pdk/lib/cells_ss.lib', 1], ['libFast', 'Timing library, fast corner (.lib)', '/pdk/lib/cells_ff.lib', 1], ['lefs', 'LEF files, the technology first', '/pdk/lef/tech.lef /pdk/lef/cells.lef', 1],
    ['gds', 'GDS of the cells', '/pdk/gds/cells.gds', 0], ['map', 'GDS layer map for Innovus', '/pdk/innovus/gds.map', 1], ['qrcMax', 'QRC tech file, slow', '/pdk/qrc/rcworst/qrcTechFile', 0], ['qrcMin', 'QRC tech file, fast', '/pdk/qrc/rcbest/qrcTechFile', 0],
    ['node', 'Process in nm', '65', 1], ['site', 'Row site of the cells', 'core', 1], ['pwrPins', 'Supply pins of the cells', 'VDD', 1], ['gndPins', 'Ground pins of the cells', 'VSS', 1], ['fill', 'Filler cells, widest first', 'FILL8 FILL4 FILL1', 1],
    ['tie', 'Tie cells, high and low', 'TIEH TIEL', 0], ['tap', 'Well tap cell', 'TAPCELL', 0], ['tapStep', 'Distance of the well taps, µm', '30', 0], ['endcap', 'End cap cell', 'ENDCAP', 0], ['diode', 'Antenna diode cell', 'ANTENNA', 0], ['dontUse', 'Cells not to use', '*D0* *CK*', 0],
    ['tf', 'Synopsys technology file (.tf)', '/pdk/synopsys/tech.tf', 0, 'synopsys'], ['tluMax', 'TLU+ file, slow', '/pdk/tluplus/max.tluplus', 0, 'synopsys'], ['tluMin', 'TLU+ file, fast', '/pdk/tluplus/min.tluplus', 0, 'synopsys'], ['tluMap', 'TLU+ layer map', '/pdk/tluplus/tech.map', 0, 'synopsys'],
    ['bottom', 'Lowest routing layer', 'M2', 1], ['top', 'Highest routing layer', 'M7', 1], ['vLayer', 'Supply layer, vertical', 'M6', 1], ['hLayer', 'Supply layer, horizontal', 'M7', 1], ['pgWidth', 'Width of the supply wires, µm', '2', 1], ['pgSpace', 'Space between them, µm', '2', 1], ['pgPitch', 'Repeat distance, µm', '60', 1]];
  const words = v => String(v == null ? '' : v).trim().split(/\s+/).filter(Boolean);
  // text that goes into Tcl: no brackets, quotes or semicolons, so an entry cannot run a command; only PDK_ROOT may be a variable
  function safe(v, what) { for (const w of words(v)) if (!/^[\w.\/:~+*?\-\\$]+$/.test(w) || /\$/.test(w.replace(/^\$PDK_ROOT\//, ''))) throw new Error(`${what}: "${w}" has a character that cannot be used here`); return words(v).map(w => w.replace(/\\/g, '/')); }
  const tcl = (key, v, note) => { const w = safe(v, note), line = w.length < 2 ? `[list ${w.join('')}]` : `[list \\\n    ${w.join(' \\\n    ')}]`; return `# ${note}\nset cp(${key}) ${line}\n`; };
  function kitProblems(k) {
    const out = FIELDS.filter(f => f[3] && !words(k[f[0]]).length).map(f => f[1] + ' is missing');
    for (const n of ['node', 'pgWidth', 'pgSpace', 'pgPitch', 'tapStep']) if (words(k[n]).length && !(+k[n] > 0)) out.push(FIELDS.find(f => f[0] === n)[1] + ' must be a number');
    if (words(k.lefs).length === 1) out.push('LEF files: give the technology LEF and the LEF of the cells');
    for (const f of FIELDS) try { safe(k[f[0]], f[1]); } catch (e) { out.push(e.message); }
    return out;
  }

  // o: { top, files {name: verilog}, clock, period, util, die [w, h], pdk, kit (own kit), inputs, outputs (port names without the clock), hasClock,
  //      chip (makeChip), blocks [{ name, inst, x, y, rot, lef, gds, lib }] with names of files inside blocks/ }
  // returns { files: [{ name, text }], notes: [...] }
  function files(o) {
    const own = !KITS[o.pdk], k = own ? o.kit || {} : KITS[o.pdk], syn = o.flow === 'synopsys', chip = syn ? null : o.chip || null, notes = [], bad = kitProblems(k);
    if (bad.length) throw new Error('The kit is not complete: ' + bad.join('; ') + '.');
    if (chip && own) throw new Error('The pads of a full chip are known for the open processes only. Export the core block, and put your own pads around it.');
    if (!/^[A-Za-z_]\w*$/.test(o.top || '')) throw new Error('Name the top module.');
    const io = chip ? k.io : null, top = chip ? 'chip_top' : o.top, period = Math.max(0.05, +o.period || 20), n = v => +(+v).toFixed(3), blocks = o.blocks || [];
    const rtl = Object.entries(o.files || {}).map(([name, text]) => ({ name: name.replace(/[^\w.-]/g, '_'), text })); if (chip) rtl.unshift({ name: 'chip_top.v', text: chip.verilog });
    if (new Set(rtl.map(f => f.name)).size !== rtl.length) throw new Error('Two Verilog files have the same name.');
    const src = rtl.filter(f => !/\.s?vh$/i.test(f.name)), nets = chip ? chip.rails.nets : ['VDD', 'VSS'], gnd = nets.filter(x => /VSS/.test(x)), pwr = nets.filter(x => !/VSS/.test(x));
    const pgPins = [...words(k.pwrPins).map(p => [p, 'VDD']), ...words(k.gndPins).map(p => [p, 'VSS'])];
    const ringW = chip ? 15 : +k.pgWidth, ringS = chip ? 5 : +k.pgSpace, margin = n(2 * (ringW + ringS) + (chip ? 10 : 4)), edge = io ? io.edge : 0, coreOff = chip ? n(chip.core[0] - edge) : margin;
    const floor = chip ? `floorPlan -site [lindex $cp(site) 0] -coreMarginsBy die -d ${n(chip.die[0] - 2 * edge)} ${n(chip.die[1] - 2 * edge)} ${coreOff} ${coreOff} ${coreOff} ${coreOff}`
      : o.die ? `floorPlan -site [lindex $cp(site) 0] -coreMarginsBy die -d ${n(o.die[0])} ${n(o.die[1])} ${margin} ${margin} ${margin} ${margin}` : `floorPlan -site [lindex $cp(site) 0] -r 1.0 ${n(Math.max(5, Math.min(90, +o.util || 40)) / 100)} ${margin} ${margin} ${margin} ${margin}`;
    if (!chip && o.die && (o.die[0] <= 2 * margin || o.die[1] <= 2 * margin)) throw new Error(`The die is too small: ${margin} µm on each side go to the supply rings.`);

    const setup = `# setup.tcl: everything that belongs to the process and to your machine. Made by ChipPilot (CircuitPilot) for ${top}.
# Both Genus and Innovus read this file. Check it before the first run.
${own ? '' : `\n# the folder that holds ${o.pdk} (the open PDK); set it here or in the environment
if {[info exists ::env(PDK_ROOT)]} { set PDK_ROOT $::env(PDK_ROOT) } else { set PDK_ROOT /path/to/pdk }\n`}
set cp(top) ${top}
set cp(cpus) 8
set cp(node) ${+k.node}

${tcl('rtl', src.map(f => 'rtl/' + f.name).join(' '), 'Verilog, in reading order')}
${tcl('lib_slow', `${k.libSlow} ${io ? io.libSlow : ''} ${blocks.filter(b => b.lib).map(b => 'blocks/' + b.lib).join(' ')}`, 'timing at the slow corner: synthesis and setup')}
${tcl('lib_fast', `${k.libFast} ${io ? io.libFast : ''} ${blocks.filter(b => b.lib).map(b => 'blocks/' + b.lib).join(' ')}`, 'timing at the fast corner: hold')}
${tcl('lef', `${words(k.lefs)[0]} ${io && Object.keys(io.sites).length ? 'pads/io_sites.lef' : ''} ${words(k.lefs).slice(1).join(' ')} ${io ? io.lefs : ''} ${[...new Set(blocks.map(b => 'blocks/' + b.lef))].join(' ')}`, 'LEF files, the technology first')}
${tcl('gds', `${k.gds || ''} ${io ? io.gds : ''} ${[...new Set(blocks.map(b => 'blocks/' + b.gds))].join(' ')}`, 'layouts merged into the GDS')}
${tcl('map', k.map, 'layer map of the GDS')}
${tcl('qrc_max', k.qrcMax, 'wire resistance and capacitance (QRC tech file), slow; empty: Innovus takes the figures of the LEF')}
${tcl('qrc_min', k.qrcMin, 'the same, fast')}
${[['site', 'site', 'row site of the cells'], ['tap', 'tap', 'well tap cell; empty: none'], ['tap_step', 'tapStep', 'distance of the well taps in um'], ['endcap', 'endcap', 'cell at both ends of a row; empty: none'], ['fill', 'fill', 'filler cells, widest first'], ['tie', 'tie', 'cells for constant 1 and 0'], ['diode', 'diode', 'antenna diode'], ['dont_use', 'dontUse', 'cells that must not be used'], ['bottom', 'bottom', 'lowest routing layer'], ['top_layer', 'top', 'highest routing layer'], ['v_layer', 'vLayer', 'supply wires, vertical'], ['h_layer', 'hLayer', 'supply wires, horizontal']].map(([a, b, c]) => tcl(a, k[b], c)).join('')}
${syn ? [['tf', 'tf', 'Synopsys technology file; empty: the technology comes from the first LEF'], ['tlu_max', 'tluMax', 'TLU+ file for wire resistance and capacitance, slow; empty: none'], ['tlu_min', 'tluMin', 'the same, fast'], ['tlu_map', 'tluMap', 'layer map of the TLU+ files']].map(([a, b, c]) => tcl(a, k[b], c)).join('') : ''}# ----- from here on nothing has to be changed -----
proc cp_need {args} {
  global cp
  set gone {}
  foreach key $args { foreach f $cp($key) { if {![file exists $f]} { lappend gone $f } } }
  if {[llength $gone]} { error "ChipPilot: these files are missing (check setup.tcl):\\n  [join $gone "\\n  "]" }
}
proc cp_dir {d} { if {![file isdirectory $d]} { file mkdir $d } }
`;
    const pin = q => `{${q}}`, list = a => a.map(pin).join(' '), clockSrc = chip ? (chip.clockNet ? `[get_pins {${chip.clockNet}}]` : '') : o.clock ? `[get_ports {${o.clock}}]` : '', ins = chip ? chip.io.inputs : o.inputs || [], outs = chip ? chip.io.outputs : o.outputs || [];
    if (!clockSrc) notes.push('there is no clock input, so the timing is checked against an imaginary clock');
    const sdc = `# Timing of ${top}, made by ChipPilot: one clock, 20 % of its period for the world outside
set_units -time 1ns -capacitance 1pF
create_clock -name clk -period ${period}${clockSrc ? ' ' + clockSrc : ''}
set_clock_uncertainty ${n(Math.min(0.25, period * 0.05))} [get_clocks clk]
set_clock_transition ${n(Math.min(0.15, period * 0.05))} [get_clocks clk]
${ins.length ? `set_input_delay -max ${n(period * 0.2)} -clock clk [get_ports [list ${list(ins)}]]\nset_input_delay -min 0 -clock clk [get_ports [list ${list(ins)}]]\n` : ''}${outs.length ? `set_output_delay -max ${n(period * 0.2)} -clock clk [get_ports [list ${list(outs)}]]\nset_output_delay -min 0 -clock clk [get_ports [list ${list(outs)}]]\nset_load ${chip ? 5 : 0.035} [get_ports [list ${list(outs)}]]\n` : ''}set_max_fanout 16 [current_design]
`;
    const genus = `# Synthesis with Cadence Genus.  Run:  genus -files genus.tcl -log logs/genus
if {[catch {
source setup.tcl
cp_need rtl lib_slow lef
foreach d {logs out reports/genus} { cp_dir $d }
set_db max_cpus_per_server $cp(cpus)
set_db auto_ungroup none
set_db library $cp(lib_slow)
set_db lef_library $cp(lef)
if {[llength $cp(qrc_max)]} { cp_need qrc_max; set_db qrc_tech_file [lindex $cp(qrc_max) 0] }
foreach p $cp(dont_use) { set c [get_db lib_cells */$p]; if {[llength $c]} { set_db $c .dont_use true } }
set_db init_hdl_search_path {. rtl}
read_hdl -sv $cp(rtl)
elaborate $cp(top)
check_design -unresolved > reports/genus/unresolved.rpt
read_sdc constraints.sdc
${chip ? '# the supply pads have no signal, so synthesis would take them away\nset_dont_touch [get_cells pad_*]\n' : ''}${blocks.length ? `# the finished blocks stay as they are\n${[...new Set(blocks.map(b => b.inst))].map(i => `set_dont_touch [get_cells {${(chip ? 'i_core/' : '') + i}}]`).join('\n')}\n` : ''}check_timing_intent > reports/genus/timing_intent.rpt
syn_generic
syn_map
syn_opt
report_timing > reports/genus/timing.rpt
report_area > reports/genus/area.rpt
report_power > reports/genus/power.rpt
report_gates > reports/genus/gates.rpt
report_messages > reports/genus/messages.rpt
write_hdl > out/$cp(top)_netlist.v
write_sdc > out/$cp(top)_genus.sdc
puts "ChipPilot: synthesis is done. Read reports/genus, then run Innovus."
} msg]} { puts "ChipPilot: STOPPED: $msg"; exit 1 }
exit 0
`;
    const mmmc = `# Corners for Innovus: slow for setup, fast for hold
source setup.tcl
create_library_set -name slow_libs -timing $cp(lib_slow)
create_library_set -name fast_libs -timing $cp(lib_fast)
if {[llength $cp(qrc_max)]} { create_rc_corner -name rc_max -qx_tech_file [lindex $cp(qrc_max) 0] } else { create_rc_corner -name rc_max }
if {[llength $cp(qrc_min)]} { create_rc_corner -name rc_min -qx_tech_file [lindex $cp(qrc_min) 0] } else { create_rc_corner -name rc_min }
create_delay_corner -name slow -library_set slow_libs -rc_corner rc_max
create_delay_corner -name fast -library_set fast_libs -rc_corner rc_min
create_constraint_mode -name func -sdc_file constraints.sdc
create_analysis_view -name setup_view -delay_corner slow -constraint_mode func
create_analysis_view -name hold_view -delay_corner fast -constraint_mode func
set_analysis_view -setup {setup_view} -hold {hold_view}
`;
    const ORI = { N: 'R0', S: 'R180', W: 'R90', E: 'R270', FN: 'MY', FS: 'MX', FW: 'MX90', FE: 'MY90' }, corners = [['bl', 'bottomleft'], ['br', 'bottomright'], ['tl', 'topleft'], ['tr', 'topright']];
    const grid = `[list ${nets.includes('VDD') ? 'VDD VSS' : pwr[0] + ' ' + gnd[0]}]`;
    const innovus = `# Place and route with Cadence Innovus.  Run after Genus:  innovus -files innovus.tcl -log logs/innovus -no_gui
proc cp_stage {name} { global cp; puts "ChipPilot: ==== $name ===="; saveDesign save/$cp(top)_$name.enc }
if {[catch {
source setup.tcl
cp_need lib_slow lib_fast lef gds map
foreach d {logs out save reports/innovus} { cp_dir $d }
setMultiCpuUsage -localCpu $cp(cpus)

# ----- read the design -----
set init_verilog out/$cp(top)_netlist.v
set init_top_cell $cp(top)
set init_lef_file $cp(lef)
set init_mmmc_file mmmc.tcl
set init_pwr_net {${pwr.join(' ')}}
set init_gnd_net {${gnd.join(' ')}}
if {![file exists $init_verilog]} { error "ChipPilot: run Genus first, $init_verilog is not there" }
init_design
setDesignMode -process $cp(node)
setAnalysisMode -analysisType onChipVariation -cppr both
foreach p $cp(dont_use) { setDontUse $p true }

# ----- supply pins to supply nets -----
clearGlobalNets
${pgPins.map(([p, q]) => `globalNetConnect ${q} -type pgpin -pin ${p} -inst * -override`).join('\n')}
${chip ? chip.rails.pins.filter(([p]) => !pgPins.some(q => q[0] === p)).map(([p, q]) => `globalNetConnect ${q} -type pgpin -pin ${p} -inst * -override`).join('\n') + '\n' : ''}globalNetConnect VDD -type tiehi -inst * -override
globalNetConnect VSS -type tielo -inst * -override

# ----- floor plan -----
${floor}
${chip ? `# pads: the order is in pads/pads.io. The die here ends at the pads; seal ring${io.edge > 100 ? ' and bond pads' : ''} (${io.edge} um on each side) come around it later
${corners.map(([a]) => `addInst -cell ${io.corner} -inst corner_${a}`).join('\n')}
loadIoFile pads/pads.io
addIoFiller -cell {${io.fill}} -prefix IOFILL
` : ''}${blocks.map(b => `placeInstance {${(chip ? 'i_core/' : '') + b.inst}} ${n((+b.x || 0) - edge)} ${n((+b.y || 0) - edge)} ${ORI[b.rot] || 'R0'} -fixed\naddHaloToBlock 10 10 10 10 {${(chip ? 'i_core/' : '') + b.inst}}`).join('\n')}${blocks.length ? '\n' : ''}if {[llength $cp(endcap)]} { addEndCap -preCap [lindex $cp(endcap) 0] -postCap [lindex $cp(endcap) 0] -prefix ENDCAP }
if {[llength $cp(tap)]} { addWellTap -cell [lindex $cp(tap) 0] -cellInterval [lindex $cp(tap_step) 0] -prefix WELLTAP }

# ----- supply grid: a ring, stripes, and the rails of the rows -----
set grid ${grid}
addRing -nets $grid -type core_rings -follow core -layer [list top $cp(h_layer) bottom $cp(h_layer) left $cp(v_layer) right $cp(v_layer)] -width ${ringW} -spacing ${ringS} -offset 2
addStripe -nets $grid -layer $cp(v_layer) -direction vertical -width ${+k.pgWidth} -spacing ${+k.pgSpace} -set_to_set_distance ${+k.pgPitch} -start_from left -start_offset 10
addStripe -nets $grid -layer $cp(h_layer) -direction horizontal -width ${+k.pgWidth} -spacing ${+k.pgSpace} -set_to_set_distance ${+k.pgPitch} -start_from bottom -start_offset 10
sroute -nets $grid -connect {corePin${chip ? ' padPin' : ''}} -allowJogging true -allowLayerChange true
cp_stage floorplan

# ----- placement -----
setDesignMode -bottomRoutingLayer $cp(bottom) -topRoutingLayer $cp(top_layer)
${chip ? '' : 'setPlaceMode -place_global_place_io_pins true\n'}place_opt_design -out_dir reports/innovus -prefix place
if {[llength $cp(tie)]} { setTieHiLoMode -cell $cp(tie) -maxFanout 8; addTieHiLo }
cp_stage place

# ----- clock tree -----
${clockSrc ? `create_ccopt_clock_tree_spec
ccopt_design -outDir reports/innovus -prefix cts
set_interactive_constraint_modes [all_constraint_modes -active]
set_propagated_clock [all_clocks]
set_interactive_constraint_modes {}
` : '# (this design has no clock)\n'}optDesign -postCTS -hold -outDir reports/innovus -prefix cts_hold
cp_stage cts

# ----- routing -----
setNanoRouteMode -routeWithTimingDriven true
setNanoRouteMode -routeWithSiDriven true
setNanoRouteMode -drouteFixAntenna true
if {[llength $cp(diode)]} { setNanoRouteMode -routeInsertAntennaDiode true -routeAntennaCellName $cp(diode) }
routeDesign
optDesign -postRoute -setup -hold -outDir reports/innovus -prefix route
setFillerMode -core $cp(fill) -corePrefix FILL
addFiller
ecoRoute -fix_drc
cp_stage route

# ----- checks -----
verify_drc -limit 10000 -report reports/innovus/drc.rpt
verifyConnectivity -type all -error 10000 -report reports/innovus/connectivity.rpt
verifyProcessAntenna -report reports/innovus/antenna.rpt
timeDesign -postRoute -outDir reports/innovus -prefix final
timeDesign -postRoute -hold -outDir reports/innovus -prefix final
report_power -outfile reports/innovus/power.rpt
summaryReport -noHtml -outfile reports/innovus/summary.rpt

# ----- results -----
saveNetlist out/$cp(top).v
saveNetlist out/$cp(top)_lvs.v -includePowerGround -includePhysicalInst
defOut -floorplan -netlist -routing out/$cp(top).def
${chip ? '' : 'lefOut out/$cp(top).lef -stripePin\n'}rcOut -spef out/$cp(top).spef
write_sdf out/$cp(top).sdf
streamOut out/$cp(top).gds -mapFile [lindex $cp(map) 0] -merge $cp(gds) -units 1000 -mode ALL
cp_stage final
puts "ChipPilot: the layout is out/$cp(top).gds. Read reports/innovus/drc.rpt, connectivity.rpt, antenna.rpt and the timing (final*) before you use it."
} msg]} { puts "ChipPilot: STOPPED: $msg"; exit 1 }
exit 0
`;
    if (syn) {
      const dc = `# Synthesis with Synopsys Design Compiler.  Run:  dc_shell -f dc.tcl | tee logs/dc.log
if {[catch {
source setup.tcl
cp_need rtl lib_slow lib_fast
foreach d {logs out libs work reports/dc} { cp_dir $d }
set_host_options -max_cores $cp(cpus)
# Design Compiler reads .db libraries. A .lib is compiled here first; that needs Library Compiler.
proc cp_db {f} {
  if {[string match *.db $f]} { return $f }
  set out libs/[file rootname [file tail $f]].db
  if {![file exists $out]} {
    set h [open $f]; set head [read $h 200000]; close $h
    if {![regexp {library\\s*\\(\\s*"?([^"\\s)]+)"?\\s*\\)} $head - name]} { error "ChipPilot: no library name in $f" }
    read_lib $f
    write_lib $name -format db -output $out
  }
  return $out
}
set dbs {}
foreach f $cp(lib_slow) { lappend dbs [cp_db $f] }
foreach f $cp(lib_fast) { cp_db $f }      ;# the fast corner, for IC Compiler II
set_app_var target_library $dbs
set_app_var link_library [concat * $dbs]
set_app_var search_path [concat . rtl $search_path]
define_design_lib WORK -path work
analyze -format sverilog $cp(rtl)
elaborate $cp(top)
current_design $cp(top)
link
check_design > reports/dc/check_design.rpt
read_sdc constraints.sdc
foreach p $cp(dont_use) { set c [get_lib_cells -quiet */$p]; if {[sizeof_collection $c]} { set_dont_use $c } }
${blocks.length ? [...new Set(blocks.map(b => b.inst))].map(i => `set_dont_touch [get_cells {${i}}]`).join('\n') + '\n' : ''}check_timing > reports/dc/check_timing.rpt
compile_ultra -no_autoungroup
change_names -rules verilog -hierarchy
report_timing > reports/dc/timing.rpt
report_area > reports/dc/area.rpt
report_power > reports/dc/power.rpt
report_qor > reports/dc/qor.rpt
report_constraint -all_violators > reports/dc/violators.rpt
write -format verilog -hierarchy -output out/$cp(top)_netlist.v
write -format ddc -hierarchy -output out/$cp(top).ddc
write_sdc out/$cp(top)_dc.sdc
puts "ChipPilot: synthesis is done. Read reports/dc, then run IC Compiler II."
} msg]} { puts "ChipPilot: STOPPED: $msg"; exit 1 }
exit 0
`;
      const grid2 = '{VDD VSS}', dieBox = o.die ? `initialize_floorplan -boundary {{0 0} {${n(o.die[0])} ${n(o.die[1])}}} -core_offset {${margin}}` : `initialize_floorplan -core_utilization ${n(Math.max(5, Math.min(90, +o.util || 40)) / 100)} -core_offset {${margin}}`;
      const icc2 = `# Place and route with Synopsys IC Compiler II.  Run after Design Compiler:  icc2_shell -f icc2.tcl | tee logs/icc2.log
proc cp_stage {name} { puts "ChipPilot: ==== $name ===="; save_block -as $name }
if {[catch {
source setup.tcl
cp_need lib_slow lib_fast lef gds map
foreach d {logs out libs reports/icc2} { cp_dir $d }
set_host_options -max_cores $cp(cpus)
if {![file exists out/$cp(top)_netlist.v]} { error "ChipPilot: run Design Compiler first, out/$cp(top)_netlist.v is not there" }

# ----- the design library: cells from the LEF files, timing from the .db files that Design Compiler made -----
set dbs {}
foreach f [concat $cp(lib_slow) $cp(lib_fast)] { set d [expr {[string match *.db $f] ? $f : "libs/[file rootname [file tail $f]].db"}]; if {![file exists $d]} { error "ChipPilot: $d is missing: run Design Compiler first, or give .db files in setup.tcl" }; lappend dbs $d }
set_app_var link_library [concat * $dbs]
if {[llength $cp(tf)]} { cp_need tf; create_lib out/$cp(top).dlib -technology [lindex $cp(tf) 0] -ref_libs [lrange $cp(lef) 1 end] } else { create_lib out/$cp(top).dlib -ref_libs [lrange $cp(lef) 1 end]; read_tech_lef [lindex $cp(lef) 0] }
read_verilog -top $cp(top) out/$cp(top)_netlist.v
link_block
read_sdc constraints.sdc
if {[llength $cp(tlu_max)]} {
  cp_need tlu_max tlu_min tlu_map
  read_parasitic_tech -name rc_max -tlup [lindex $cp(tlu_max) 0] -layermap [lindex $cp(tlu_map) 0]
  read_parasitic_tech -name rc_min -tlup [lindex $cp(tlu_min) 0] -layermap [lindex $cp(tlu_map) 0]
  set_parasitic_parameters -late_spec rc_max -early_spec rc_min
}
foreach p $cp(dont_use) { set c [get_lib_cells -quiet */$p]; if {[sizeof_collection $c]} { set_lib_cell_purpose -include none $c } }
set_ignored_layers -min_routing_layer $cp(bottom) -max_routing_layer $cp(top_layer)

# ----- floor plan -----
${dieBox}
place_pins -self
${blocks.map(b => `set_cell_location -coordinates {${n(b.x)} ${n(b.y)}} -orientation ${ORI[b.rot] || 'R0'} -fixed [get_cells {${b.inst}}]\ncreate_keepout_margin -type hard -outer {10 10 10 10} [get_cells {${b.inst}}]`).join('\n')}${blocks.length ? '\n' : ''}if {[llength $cp(endcap)]} { create_boundary_cells -left_boundary_cell [get_lib_cells */[lindex $cp(endcap) 0]] -right_boundary_cell [get_lib_cells */[lindex $cp(endcap) 0]] }
if {[llength $cp(tap)]} { create_tap_cells -lib_cell [get_lib_cells */[lindex $cp(tap) 0]] -distance [expr {2 * [lindex $cp(tap_step) 0]}] -pattern stagger }

# ----- supply: nets, a ring, stripes, and the rails of the rows -----
create_net -power VDD
create_net -ground VSS
${pgPins.map(([p, q]) => `connect_pg_net -net ${q} [get_pins -quiet -physical_context */${p}]`).join('\n')}
create_pg_ring_pattern cp_ring -horizontal_layer [lindex $cp(h_layer) 0] -horizontal_width ${ringW} -horizontal_spacing ${ringS} -vertical_layer [lindex $cp(v_layer) 0] -vertical_width ${ringW} -vertical_spacing ${ringS}
set_pg_strategy cp_ring_s -core -pattern {{name: cp_ring} {nets: ${grid2}} {offset: {2 2}}}
create_pg_mesh_pattern cp_mesh -layers [list [list [list vertical_layer: [lindex $cp(v_layer) 0]] {width: ${+k.pgWidth}} {spacing: ${+k.pgSpace}} {pitch: ${+k.pgPitch}} {offset: 10}] [list [list horizontal_layer: [lindex $cp(h_layer) 0]] {width: ${+k.pgWidth}} {spacing: ${+k.pgSpace}} {pitch: ${+k.pgPitch}} {offset: 10}]]
set_pg_strategy cp_mesh_s -core -pattern {{name: cp_mesh} {nets: ${grid2}}} -extension {{stop: outermost_ring}}
create_pg_std_cell_conn_pattern cp_rail -layers [lindex $cp(bottom) 0]
set_pg_strategy cp_rail_s -core -pattern {{name: cp_rail} {nets: ${grid2}}}
compile_pg -strategies {cp_ring_s cp_mesh_s cp_rail_s}
cp_stage floorplan

# ----- placement, clock tree, routing -----
place_opt
cp_stage place
${clockSrc ? 'clock_opt\n' : '# (this design has no clock)\n'}cp_stage cts
route_auto
route_opt
create_stdcell_fillers -lib_cells [get_lib_cells [lmap c $cp(fill) { format "*/%s" $c }]]
connect_pg_net -automatic
remove_stdcell_fillers_with_violation
cp_stage route

# ----- checks -----
check_routes > reports/icc2/routes.rpt
check_lvs -max_errors 1000 > reports/icc2/lvs.rpt
check_pg_drc > reports/icc2/supply.rpt
report_timing > reports/icc2/timing_setup.rpt
report_timing -delay_type min > reports/icc2/timing_hold.rpt
report_qor > reports/icc2/qor.rpt
report_power > reports/icc2/power.rpt

# ----- results -----
write_verilog out/$cp(top).v
write_verilog -include {pg_netlist physical_only_cells} out/$cp(top)_lvs.v
write_def out/$cp(top).def
write_parasitics -format spef -output out/$cp(top)
write_gds -hierarchy all -layer_map [lindex $cp(map) 0] -merge_files $cp(gds) out/$cp(top).gds
cp_stage final
save_lib
puts "ChipPilot: the layout is out/$cp(top).gds. Read reports/icc2 before you use it."
} msg]} { puts "ChipPilot: STOPPED: $msg"; exit 1 }
exit 0
`;
      if (o.chipAsked) notes.push('this is the core block without pads: the pad ring is not in the Synopsys scripts');
      notes.push('the rails of the rows are taken on the lowest routing layer in setup.tcl: change cp_rail in icc2.tcl when your rails lie lower', 'the metal fill is not in these scripts: add it with the rules of the foundry');
      if (!words(k.tluMax).length) notes.push('there are no TLU+ files, so IC Compiler II has no good wire figures: fine for a first look, not for sign-off');
      if (!words(k.tf).length) notes.push('there is no Synopsys technology file, so the technology is read from the first LEF');
      if (!own) notes.push('the layer map comes with the open PDK and was written for KLayout: IC Compiler II wants its own format, so write_gds may need another map');
      if (blocks.length) notes.push('your own blocks take their supply only through signal wires: a block with supply pins has to be connected in IC Compiler II');
      for (const b of o.missing || []) notes.push(`put ${b} into the folder blocks`);
      notes.push('the scripts were tested against an imitation of Design Compiler and IC Compiler II, not with the real tools: options can differ between versions');
      return { top, notes, files: [{ name: 'README.txt', text: `${top}: synthesis with Synopsys Design Compiler, place and route with Synopsys IC Compiler II. Made by ChipPilot (CircuitPilot).

You need both tools with a licence, and Library Compiler when your libraries are .lib files.

1. Copy this folder to that machine.
2. Open setup.tcl and check the paths${own ? '' : ` (or: export PDK_ROOT=/folder/that/holds/${o.pdk})`}.
3. sh run.sh        (or run dc.tcl and icc2.tcl one after the other)
4. Read reports/dc and reports/icc2.

setup.tcl         process files and cell names
constraints.sdc   clock ${period} ns and pin timing
dc.tcl            Verilog to gates: out/${top}_netlist.v
icc2.tcl          floor plan, supply, placement, clock tree, routing, checks: out/${top}.gds

Good to know:
${notes.map(x => '- ' + x[0].toUpperCase() + x.slice(1) + '.').join('\n')}
- DRC and LVS with the foundry's own rules (IC Validator or Calibre) are still needed before you order a chip.
` }, { name: 'run.sh', text: '#!/bin/sh\n# Design Compiler, then IC Compiler II. Stops at the first error.\nset -e\ncd "$(dirname "$0")"\nmkdir -p logs\ndc_shell -f dc.tcl | tee logs/dc.log\nicc2_shell -f icc2.tcl | tee logs/icc2.log\n' },
        { name: 'setup.tcl', text: setup }, { name: 'constraints.sdc', text: sdc }, { name: 'dc.tcl', text: dc }, { name: 'icc2.tcl', text: icc2 }, ...rtl.map(f => ({ name: 'rtl/' + f.name, text: f.text }))] };
    }
    const out = [{ name: 'README.txt', text: '' }, { name: 'run.sh', text: `#!/bin/sh
# Genus, then Innovus. Stops at the first error.
set -e
cd "$(dirname "$0")"
mkdir -p logs
genus -files genus.tcl -log logs/genus
innovus -files innovus.tcl -log logs/innovus -no_gui
` }, { name: 'setup.tcl', text: setup }, { name: 'constraints.sdc', text: sdc }, { name: 'genus.tcl', text: genus }, { name: 'mmmc.tcl', text: mmmc }, { name: 'innovus.tcl', text: innovus }, ...rtl.map(f => ({ name: 'rtl/' + f.name, text: f.text }))];
    if (chip) {
      const side = (name, a) => `  (${name}\n${a.map(i => `    (inst name="${i}")`).join('\n')}\n  )`;
      out.push({ name: 'pads/pads.io', text: `(globals\n  version = 3\n  io_order = default\n)\n(iopad\n${corners.map(([a, b]) => side(b, ['corner_' + a])).join('\n')}\n${side('left', chip.pads.west)}\n${side('top', chip.pads.north)}\n${side('right', chip.pads.east)}\n${side('bottom', chip.pads.south)}\n)\n` });
      if (Object.keys(io.sites).length) out.push({ name: 'pads/io_sites.lef', text: `# the pad cells name these sites, but the PDK does not define them\nVERSION 5.8 ;\n${Object.entries(io.sites).map(([s, [w, h]]) => `SITE ${s}\n  CLASS PAD ;\n  SIZE ${w} BY ${h} ;\nEND ${s}\n`).join('')}END LIBRARY\n` });
      notes.push(`the seal ring${io.edge > 100 ? ', the bond pads' : ''} and the metal fill are not in these scripts: add them with the rules of the foundry`);
      if (chip.direct) notes.push('the wires of direct pins get the normal width here: give them a wider routing rule in Innovus');
    } else notes.push('the metal fill is not in these scripts: add it with the rules of the foundry');
    if (!words(k.qrcMax).length) notes.push('there is no QRC tech file, so Innovus takes the wire figures of the LEF: good for a first look, not for sign-off');
    if (!own) notes.push('the layer map comes with the open PDK and was written for KLayout: if streamOut rejects a line with LABEL in it, write PIN there or remove the line');
    if (blocks.length) { notes.push('your own blocks take their supply only through signal wires: a block with supply pins has to be connected in Innovus'); if (blocks.some(b => !b.lib)) notes.push('a block without a timing library is not in the timing check'); }
    for (const b of o.missing || []) notes.push(`put ${b} into the folder blocks`);
    notes.push('the scripts were tested against an imitation of Genus and Innovus, not with the real tools: options can differ between versions');
    out[0].text = `${top}: synthesis with Cadence Genus, place and route with Cadence Innovus. Made by ChipPilot (CircuitPilot).

You need both tools with a licence, on Linux.

1. Copy this folder to that machine.
2. Open setup.tcl and check the paths${own ? '' : ` (or: export PDK_ROOT=/folder/that/holds/${o.pdk})`}.
3. sh run.sh        (or run genus.tcl and innovus.tcl one after the other)
4. Read reports/genus and reports/innovus: drc.rpt, connectivity.rpt, antenna.rpt, final*.

setup.tcl         process files and cell names
constraints.sdc   clock ${period} ns and pin timing
genus.tcl         Verilog to gates: out/${top}_netlist.v
mmmc.tcl          slow and fast corner
innovus.tcl       floor plan, supply, placement, clock tree, routing, checks: out/${top}.gds
save/             the design after each stage; open it with: innovus, then restoreDesign save/${top}_route.enc.dat ${top}

You can look at the GDS in ChipPilot too: Layout viewer, Open a GDS file.

Good to know:
${notes.map(x => '- ' + x[0].toUpperCase() + x.slice(1) + '.').join('\n')}
- DRC and LVS with the foundry's own rules (Calibre or Pegasus) are still needed before you order a chip.
`;
    return { files: out, notes, top };
  }
  // the design of ChipPilot (its settings, and js/chippilot.js) as input for files(). get(name, 'lef' | 'gds') reads a block that ChipPilot drew.
  async function design(cfg, C, o = {}) {
    const src = C.designOnly(cfg.files), mod = C.modules(src).find(m => m.name === cfg.top); if (!mod) throw new Error('Choose the top module first.');
    const err = C.check(cfg).filter(i => i.level === 'error' && !(cfg.pdk === 'own' && /folder and the name of your own process/.test(i.text))); if (err.length) throw new Error(err.map(i => i.text).join(' '));
    if (cfg.kind === 'mine') throw new Error('A top level with your own pads needs its pad order from you: set Build to Core block, or let ChipPilot make the pads.');
    const kit = o.kit || null, pdk = kit ? 'own' : cfg.pdk, chip = cfg.kind === 'chip' && !kit && o.flow !== 'synopsys' ? C.makeChip(mod, { pdk, clock: cfg.clock || '', drive: cfg.drive, minDie: C.blockDie(cfg.blocks) }) : null; if (chip && chip.errors.length) throw new Error(chip.errors.join(' '));
    const names = d => mod.ports.filter(p => p.dir === d && p.name !== cfg.clock).map(p => p.name + (p.width ? '[*]' : '')), die = /^\s*([\d.]+)\s*[x×,* ]\s*([\d.]+)\s*$/i.exec(cfg.die || ''), blocks = [], missing = [], extra = [], base = p => String(p).replace(/\\/g, '/').split('/').pop();
    for (const b of cfg.blocks || []) {
      if (!b || !(b.name || b.gds || b.lef)) continue;
      const m = C.macros([b], false); if (m.errors.length) throw new Error(m.errors.join(' '));
      blocks.push({ name: b.name, inst: b.inst.replace(/\./g, '/'), x: b.x, y: b.y, rot: b.rot, lef: base(b.lef), gds: base(b.gds), lib: b.lib ? base(b.lib) : '' });
      for (const kind of ['lef', 'gds', 'lib']) { const f = b[kind]; if (!f || extra.some(x => x.name === 'blocks/' + base(f)) || missing.includes(base(f))) continue; let data = null; if (/^\/blocks\//.test(f) && o.get) try { data = await o.get(b.name, kind); } catch (e) { } if (data) extra.push({ name: 'blocks/' + base(f), bytes: data }); else missing.push(base(f)); }
    }
    const r = files({ top: cfg.top, files: src, clock: cfg.clock || '', period: cfg.period, util: cfg.util, die: die ? [+die[1], +die[2]] : null, pdk, kit, inputs: names('input'), outputs: names('output'), chip, blocks, missing, flow: o.flow, chipAsked: cfg.kind === 'chip' && o.flow === 'synopsys' && !kit });
    if (cfg.kind === 'chip' && kit) r.notes.unshift('this is the core block without pads: the pads of your own process are not known here');
    return { files: [...r.files, ...extra], notes: r.notes, missing, top: r.top };
  }
  return { files, design, KITS, FIELDS, kitProblems };
})();
if (typeof module !== 'undefined') module.exports = ChipCadence;
