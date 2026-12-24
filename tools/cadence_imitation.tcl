# An imitation of Cadence Genus and Innovus for tools/test_chipcadence.mjs: it knows the commands and options that the scripts of
# ChipPilot use, stops at any other, checks the order of the steps and the names in the LEF files, and writes empty results.
# It says nothing about the real tools beyond that.   tclsh cadence_imitation.tcl genus|innovus <script> <record>
set tool [lindex $argv 0]; set script [lindex $argv 1]; set rec [open [lindex $argv 2] w]
set done {}; array set macro {}; array set layer {}; array set site {}; set insts {}
proc fail {t} { error "imitation: $t" }
proc record {name a} { global rec done; puts $rec [list $name {*}$a]; lappend done $name }
proc after_step {name} { global done; if {$name ni $done} { fail "$name has to come first" } }
# options: {-flag 0} takes nothing, {-opt 1} takes one value; pos = how many plain words
proc opts {name spec pos a} {
  array set S $spec; set n 0
  for {set i 0} {$i < [llength $a]} {incr i} {
    set w [lindex $a $i]
    if {[regexp {^-[A-Za-z]} $w]} {
      if {![info exists S($w)]} { fail "$name has no option $w" }
      for {set k 0} {$k < $S($w)} {incr k} { incr i; if {$i >= [llength $a]} { fail "$name $w needs a value" }; set v [lindex $a $i]; if {$v eq "" || [regexp {^-[A-Za-z]} $v]} { fail "$name $w needs a value" } }
    } else { incr n }
  }
  if {$pos ne "*" && $n != $pos} { fail "$name takes $pos plain words, got $n: $a" }
}
proc def {name spec pos {body {}}} { proc $name {args} "opts [list $name] [list $spec] [list $pos] \$args; record [list $name] \$args; $body" }
proc read_lef {files} {
  global macro layer site
  foreach f $files { set h [open $f]; set in 0
    while {[gets $h l] >= 0} { if {[regexp {^\s*MACRO\s+(\S+)\s*$} $l - m]} { set macro($m) 1; set in 1 } elseif {[regexp {^\s*END\s+(\S+)} $l - m]} { if {[info exists macro($m)]} { set in 0 } } elseif {!$in && [regexp {^\s*LAYER\s+([^\s;]+)\s*$} $l - m]} { set layer($m) 1 } elseif {!$in && [regexp {^\s*SITE\s+([^\s;]+)\s*$} $l - m]} { set site($m) 1 } }
    close $h }
}
proc is {what names} { if {$what eq "layer" && [info exists ::tech_tf]} { return }; upvar #0 $what A; foreach n $names { if {![info exists A($n)]} { fail "there is no $what $n in the LEF files" } } }
proc value {a o} { set i [lsearch -exact $a $o]; if {$i < 0} { return "" }; return [lindex $a $i+1] }
proc exists_all {l} { foreach f $l { if {![file exists $f]} { fail "no file $f" } } }
# timing constraints: the same in both
def set_units {-time 1 -capacitance 1} 0
def create_clock {-name 1 -period 1} *
foreach c {set_clock_uncertainty set_clock_transition set_load set_max_fanout} { def $c {} 2 }
foreach c {set_input_delay set_output_delay} { def $c {-max 1 -min 1 -clock 1} * }
def set_dont_touch {} 1
def set_propagated_clock {} 1
foreach c {get_ports get_pins get_cells get_clocks} { proc $c {n} { if {![llength $n]} { fail "empty list" }; return $n } }
proc all_clocks {} { return clk }
proc current_design {} { return top }
# "command > file" of the Cadence shells
rename unknown tcl_unknown
proc unknown {args} { fail "unknown command [lindex $args 0]" }
proc redirect {a} { set i [lsearch -exact $a >]; if {$i < 0} { return $a }; if {$i != [llength $a]-2} { fail "one file after >" }; set h [open [lindex $a end] w]; puts $h "imitation"; close $h; return [lrange $a 0 $i-1] }
# the two Synopsys tools: the same kind of imitation
proc allow {name spec {pos *} {body {}}} { proc $name {args} "set a \[redirect \$args\]; opts [list $name] [list $spec] [list $pos] \$a; record [list $name] \$args; $body" }
if {$tool eq "dc" || $tool eq "icc2"} {
  set search_path {}
  proc set_app_var {k v} { record set_app_var [list $k $v]; if {$k ni {target_library link_library search_path}} { fail "set_app_var $k" }; uplevel #0 [list set $k $v] }
  allow set_host_options {-max_cores 1} 0
  proc get_lib_cells {args} { opts get_lib_cells {-quiet 0} 1 $args; return [lindex $args end] }
  proc sizeof_collection {c} { return [llength $c] }
  proc get_cells {args} { return [lindex $args end] }
  proc get_pins {args} { opts get_pins {-quiet 0 -physical_context 0} 1 $args; return [lindex $args end] }
  allow read_sdc {} 1 { uplevel #0 [list source [lindex $args 0]] }
  foreach c {report_area report_power report_qor} { allow $c {} 0 }
  allow report_timing {-delay_type 1} 0
}
if {$tool eq "dc"} {
  allow read_lib {} 1 { exists_all [lindex $args 0] }
  allow write_lib {-format 1 -output 1} 1 { set h [open [value $args -output] w]; puts $h db; close $h }
  allow define_design_lib {-path 1} 1
  allow analyze {-format 1} 1 { exists_all [lindex $args end] }
  allow elaborate {} 1 { after_step analyze }
  allow current_design {} * { return top }
  allow link {} 0 { after_step elaborate; exists_all [lrange $::link_library 1 end] }
  allow check_design {} 0
  allow check_timing {} 0
  allow set_dont_use {} 1
  allow compile_ultra {-no_autoungroup 0} 0 { after_step read_sdc }
  allow change_names {-rules 1 -hierarchy 0} 0
  allow report_constraint {-all_violators 0} 0
  allow write {-format 1 -hierarchy 0 -output 1} 0 { after_step compile_ultra; set h [open [value $args -output] w]; puts $h "imitation"; close $h }
  allow write_sdc {} 1
}
if {$tool eq "icc2"} {
  allow save_block {-as 1} 0
  allow save_lib {} 0
  allow create_lib {-technology 1 -ref_libs 1} 1 { exists_all [value $args -ref_libs]; read_lef [value $args -ref_libs]; if {[value $args -technology] ne ""} { exists_all [value $args -technology]; set ::has_tech 1; set ::tech_tf 1 } }
  allow read_tech_lef {} 1 { after_step create_lib; read_lef [lindex $args 0]; set ::has_tech 1 }
  allow read_verilog {-top 1} 1 { if {![info exists ::has_tech]} { fail "no technology" }; exists_all [lindex $args end]; exists_all [lrange $::link_library 1 end] }
  allow link_block {} 0 { after_step read_verilog }
  allow read_parasitic_tech {-name 1 -tlup 1 -layermap 1} 0 { exists_all [value $args -tlup] }
  allow set_parasitic_parameters {-late_spec 1 -early_spec 1} 0
  allow set_lib_cell_purpose {-include 1} 1
  allow set_ignored_layers {-min_routing_layer 1 -max_routing_layer 1} 0 { is layer [value $args -min_routing_layer]; is layer [value $args -max_routing_layer] }
  allow initialize_floorplan {-boundary 1 -core_offset 1 -core_utilization 1} 0 { after_step link_block }
  allow place_pins {-self 0} 0
  allow set_cell_location {-coordinates 1 -orientation 1 -fixed 0} 1
  allow create_keepout_margin {-type 1 -outer 1} 1
  allow create_boundary_cells {-left_boundary_cell 1 -right_boundary_cell 1} 0 { is macro [string range [value $args -left_boundary_cell] 2 end] }
  allow create_tap_cells {-lib_cell 1 -distance 1 -pattern 1} 0 { is macro [string range [value $args -lib_cell] 2 end] }
  allow create_net {-power 0 -ground 0} 1
  allow connect_pg_net {-net 1 -automatic 0} *
  allow create_pg_ring_pattern {-horizontal_layer 1 -horizontal_width 1 -horizontal_spacing 1 -vertical_layer 1 -vertical_width 1 -vertical_spacing 1} 1 { is layer [value $args -horizontal_layer]; is layer [value $args -vertical_layer] }
  allow create_pg_mesh_pattern {-layers 1} 1 { foreach l [value $args -layers] { is layer [lindex $l 0 1] } }
  allow create_pg_std_cell_conn_pattern {-layers 1} 1 { is layer [value $args -layers] }
  allow set_pg_strategy {-core 0 -pattern 1 -extension 1} 1
  allow compile_pg {-strategies 1} 0 { after_step set_pg_strategy }
  allow place_opt {} 0 { after_step compile_pg }
  allow clock_opt {} 0 { after_step place_opt }
  allow route_auto {} 0 { after_step place_opt }
  allow route_opt {} 0 { after_step route_auto }
  allow create_stdcell_fillers {-lib_cells 1} 0 { foreach c [value $args -lib_cells] { is macro [string range $c 2 end] } }
  allow remove_stdcell_fillers_with_violation {} 0
  allow check_routes {} 0 { after_step route_auto }
  allow check_lvs {-max_errors 1} 0
  allow check_pg_drc {} 0
  allow write_verilog {-include 1} 1
  allow write_def {} 1
  allow write_parasitics {-format 1 -output 1} 0
  allow write_gds {-hierarchy 1 -layer_map 1 -merge_files 1} 1 { after_step route_opt; exists_all [value $args -layer_map]; exists_all [value $args -merge_files] }
}
if {$tool eq "genus"} {
  proc set_db {args} {
    record set_db $args
    if {[llength $args] == 2} { lassign $args k v
      if {$k ni {max_cpus_per_server auto_ungroup library lef_library qrc_tech_file init_hdl_search_path}} { fail "set_db $k" }
      if {$k in {library lef_library qrc_tech_file}} { exists_all $v }
      if {$k eq "lef_library"} { after_step set_db; read_lef $v } } elseif {[lindex $args 1] ne ".dont_use"} { fail "set_db $args" }
  }
  proc get_db {k p} { if {$k ne "lib_cells"} { fail "get_db $k" }; return $p }
  def read_hdl {-sv 0} * { exists_all [lindex $args end] }
  def elaborate {} 1 { after_step read_hdl }
  def read_sdc {} 1 { after_step elaborate; uplevel #0 [list source [lindex $args 0]] }
  def syn_generic {} 0 { after_step read_sdc }
  def syn_map {} 0 { after_step syn_generic }
  def syn_opt {} 0 { after_step syn_map }
  foreach {c o} {check_design {-unresolved 0} check_timing_intent {} report_timing {} report_area {} report_power {} report_gates {} report_messages {} write_hdl {} write_sdc {}} { proc $c {args} "set a \[redirect \$args\]; opts $c {$o} 0 \$a; record $c \$args" }
} elseif {$tool eq "innovus"} {
  def setMultiCpuUsage {-localCpu 1} 0
  def init_design {} 0 {
    foreach v {init_verilog init_top_cell init_lef_file init_mmmc_file init_pwr_net init_gnd_net} { if {![info exists ::$v]} { fail "$v is not set" } }
    exists_all $::init_verilog; exists_all $::init_lef_file; read_lef $::init_lef_file; uplevel #0 [list source $::init_mmmc_file]; after_step set_analysis_view }
  def create_library_set {-name 1 -timing 1} 0 { exists_all [value $args -timing] }
  def create_rc_corner {-name 1 -qx_tech_file 1} 0
  def create_delay_corner {-name 1 -library_set 1 -rc_corner 1} 0
  def create_constraint_mode {-name 1 -sdc_file 1} 0 { uplevel #0 [list source [value $args -sdc_file]] }
  def create_analysis_view {-name 1 -delay_corner 1 -constraint_mode 1} 0
  def set_analysis_view {-setup 1 -hold 1} 0
  def setDesignMode {-process 1 -bottomRoutingLayer 1 -topRoutingLayer 1} 0 { foreach o {-bottomRoutingLayer -topRoutingLayer} { if {[value $args $o] ne ""} { is layer [value $args $o] } } }
  def setAnalysisMode {-analysisType 1 -cppr 1} 0
  def setDontUse {} 2
  def clearGlobalNets {} 0
  def globalNetConnect {-type 1 -pin 1 -inst 1 -override 0} 1 { if {[lindex $args 0] ni "$::init_pwr_net $::init_gnd_net"} { fail "[lindex $args 0] is not a supply net" } }
  proc floorPlan {args} { record floorPlan $args; after_step init_design; is site [value $args -site]; foreach {o n} {-d 6 -r 6} { set i [lsearch -exact $args $o]; if {$i >= 0} { if {$i+$n != [llength $args]-1} { fail "floorPlan $o takes $n numbers" }; foreach v [lrange $args $i+1 end] { if {![string is double -strict $v] || $v <= 0} { fail "floorPlan: $v" } } } } }
  def addInst {-cell 1 -inst 1} 0 { is macro [value $args -cell]; lappend ::insts [value $args -inst] }
  def loadIoFile {} 1 { after_step floorPlan; set h [open [lindex $args 0]]; set t [read $h]; close $h; if {[regexp -all {\(} $t] != [regexp -all {\)} $t]} { fail "brackets in the IO file" }; set h [open rtl/chip_top.v]; set v [read $h]; close $h
    foreach {- n} [regexp -all -inline {inst name="([^"]+)"} $t] { if {$n ni $::insts && ![regexp "\\m$n \\(" $v]} { fail "pad $n is not in the netlist" }; lappend got $n }
    foreach {- c n} [regexp -all -inline {(\w+) (pad_\w+) \(} $v] { is macro $c; if {$n ni $got} { fail "pad $n is not in the IO file" } } }
  def addIoFiller {-cell 1 -prefix 1} 0 { after_step loadIoFile; is macro [value $args -cell] }
  def placeInstance {-fixed 0} 4
  def addHaloToBlock {} 5
  def addEndCap {-preCap 1 -postCap 1 -prefix 1} 0 { is macro [value $args -preCap] }
  def addWellTap {-cell 1 -cellInterval 1 -prefix 1} 0 { is macro [value $args -cell] }
  def addRing {-nets 1 -type 1 -follow 1 -layer 1 -width 1 -spacing 1 -offset 1} 0 { foreach {s l} [value $args -layer] { is layer $l } }
  def addStripe {-nets 1 -layer 1 -direction 1 -width 1 -spacing 1 -set_to_set_distance 1 -start_from 1 -start_offset 1} 0 { is layer [value $args -layer] }
  def sroute {-nets 1 -connect 1 -allowJogging 1 -allowLayerChange 1} 0 { after_step addRing }
  def setPlaceMode {-place_global_place_io_pins 1} 0
  def place_opt_design {-out_dir 1 -prefix 1} 0 { after_step sroute }
  def setTieHiLoMode {-cell 1 -maxFanout 1} 0 { is macro [value $args -cell] }
  def addTieHiLo {} 0 { after_step place_opt_design }
  def create_ccopt_clock_tree_spec {} 0
  def ccopt_design {-outDir 1 -prefix 1} 0 { after_step place_opt_design }
  proc set_interactive_constraint_modes {m} { record set_interactive_constraint_modes [list $m] }
  proc all_constraint_modes {a} { return func }
  def optDesign {-postCTS 0 -postRoute 0 -setup 0 -hold 0 -outDir 1 -prefix 1} 0
  def setNanoRouteMode {-routeWithTimingDriven 1 -routeWithSiDriven 1 -drouteFixAntenna 1 -routeInsertAntennaDiode 1 -routeAntennaCellName 1} 0 { if {[value $args -routeAntennaCellName] ne ""} { is macro [value $args -routeAntennaCellName] } }
  def routeDesign {} 0 { after_step place_opt_design }
  def setFillerMode {-core 1 -corePrefix 1} 0 { is macro [value $args -core] }
  def addFiller {} 0 { after_step setFillerMode }
  def ecoRoute {-fix_drc 0} 0 { after_step routeDesign }
  def verify_drc {-limit 1 -report 1} 0
  def verifyConnectivity {-type 1 -error 1 -report 1} 0
  def verifyProcessAntenna {-report 1} 0
  def timeDesign {-postRoute 0 -hold 0 -outDir 1 -prefix 1} 0 { after_step routeDesign }
  def report_power {-outfile 1} 0
  def summaryReport {-noHtml 0 -outfile 1} 0
  def saveNetlist {-includePowerGround 0 -includePhysicalInst 0} 1
  def defOut {-floorplan 0 -netlist 0 -routing 0} 1
  def lefOut {-stripePin 0} 1
  def rcOut {-spef 1} 0
  def write_sdf {} 1
  def saveDesign {} 1
  def streamOut {-mapFile 1 -merge 1 -units 1 -mode 1} 1 { exists_all [value $args -mapFile]; exists_all [value $args -merge] }
}
source $script
