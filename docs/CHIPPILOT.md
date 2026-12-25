# ChipPilot (beta)

ChipPilot is the chip-design side of CircuitPilot. You design analog blocks and digital logic, check them, and get a
full chip layout (GDS) with pad ring, bond pads, seal ring and sign-off checks, ready to send to a foundry. An AI
assistant can do each step from a prompt: it writes the Verilog or the SPICE netlist, simulates, sizes the circuit,
makes the layout and fixes what the checks report.

ChipPilot is in beta. Read [What is checked and what is not](#what-is-checked-and-what-is-not) before you send a chip
to a foundry.

[![ChipPilot: an ECG-to-UART chip from prompts to a full chip layout](media/chippilot-ecg-uart.jpg)](media/chippilot-ecg-uart.mp4)

*An ECG-to-UART chip, from the prompts for each block to the full chip layout.* [Watch the film](media/chippilot-ecg-uart.mp4)

## Contents

- [How a chip is made in ChipPilot](#how-a-chip-is-made-in-chippilot)
- [Set up](#set-up)
- [Digital mode](#digital-mode)
- [All files of a design](#all-files-of-a-design)
- [Checks on the finished gates](#checks-on-the-finished-gates)
- [Scan chain](#scan-chain)
- [Genus and Innovus](#export-to-cadence-genus-and-innovus)
- [Synopsys and Tiny Tapeout](#synopsys-and-tiny-tapeout)
- [Layouts from other tools](#layouts-from-other-tools)
- [Analog mode](#analog-mode)
- [The library](#the-library)
- [Analog and digital together](#analog-and-digital-together)
- [From analog block to full chip](#from-analog-block-to-full-chip)
- [From the chip to a circuit board](#from-the-chip-to-a-circuit-board)
- [The datasheet](#the-datasheet)
- [Bonding, tape-out list and test plan](#bonding-tape-out-list-and-test-plan)
- [From the phone](#from-the-phone)
- [The AI assistant](#the-ai-assistant)
- [MCP tools](#mcp-tools)
- [Processes](#processes)
- [Examples](#examples)
- [What is checked and what is not](#what-is-checked-and-what-is-not)
- [Tools and licences](#tools-and-licences)

## How a chip is made in ChipPilot

ChipPilot works **digital on top**. The analog blocks are designed first and become macros. The Verilog design then
uses each block like any other module, and the build places them inside the chip.

1. **Analog blocks.** Write or pick a SPICE netlist (amplifier, ADC, comparator …), run the tests and size the
   devices until every target passes.
2. **Block layout.** *Make the layout* draws the block from its netlist and runs DRC and LVS. You get the block's
   GDS (the layout) and LEF (its outline and pins).
3. **Digital design.** Write the Verilog that uses the blocks, and a testbench. Simulate it.
4. **Full chip.** The build synthesises the logic, places the analog blocks and the standard cells, routes them, adds
   the IO pads, bond pads, power ring, metal fill and seal ring, and runs the sign-off checks.

Example: an ECG chip. In Analog mode you design the ECG amplifier and an ADC. In Digital mode you write the logic that
reads the ADC and sends the samples over a UART. The full chip holds both inside one pad ring.

## Set up

Open CircuitPilot, press **Tools → ChipPilot**, then **Set up**. It is one click.

| System | What Set up does |
|---|---|
| Windows | Downloads the tools into a private WSL instance (`CircuitPilot-Chip`). No Docker needed. About 1.5 GB download, 5.5 GB on disk. |
| Mac, Linux | Uses Docker with the LibreLane image. |

Analog mode needs one more step, **Set up analog tools** (about 6 minutes): it adds ngspice and compiles the
foundry's device models with OpenVAF-reloaded.

Everything runs on your PC. On the website the pages work, but simulation and builds need the Windows app or a
CircuitPilot server on your PC.

## First: choose the process

A new chip starts with the choice of the factory process. Everything after it follows: the library, the simulation, the analog
layout, the logic, the pads and the seal ring.

| | SkyWater 130 nm | GlobalFoundries 180 nm | IHP 130 nm |
|---|---|---|---|
| Supply of the logic | 1.8 V | 3.3 V | 1.2 V |
| Supply of the pads | 3.3 V | 3.3 V | 3.3 V |
| Shortest channel | 0.15 µm | 0.28 µm | 0.13 µm |
| Analog devices | 1.8 V and 5 V transistors, MIM capacitor, poly resistor | 3.3 V and 6 V transistors, MIM capacitor, poly resistor | 1.2 V and 3.3 V transistors, MIM capacitor, three resistors |
| Checks of a block | DRC with Magic and KLayout, LVS with Netgen | DRC with Magic and KLayout, LVS with Netgen | DRC and LVS with KLayout |
| Wiring in the simulation | not yet | not yet | yes |
| Full chip | pads, seal ring, fill | pads, seal ring, fill | pads, seal ring, fill |

The files of SkyWater and GlobalFoundries are downloaded once, when you choose the process: 2 to 3 minutes here, about 1.6 GB on
disk each. You can keep working meanwhile.

The analog library was designed on IHP. On another process a block comes with the devices of that process: the same types, no
size below the smallest allowed, capacitors and resistors with the same value, supply and test voltages adapted. The
transistors behave differently there, so the targets may not pass at once: press **Auto-size**.

**Change** next to the process moves the circuit of the project to another one. Blocks drawn for the old process are taken out
of the chip and have to be drawn again.

A process of your own is under **Another process…**: a [profile file](PROCESS_PROFILE.md) for the analog side, a PDK folder for the logic.

## Digital mode

- **Verilog editor** with several files, a top module and a clock.
- **Simulation** with Icarus Verilog: the testbench output and a waveform view.
- **Build** with LibreLane (Yosys, OpenROAD, Magic, KLayout): cell count, fastest clock, power, layout checks and a
  layer-by-layer layout viewer.
- **Full chip** on all three open processes: pad ring, bond pads, power ring, metal fill and seal ring, then DRC with the
  foundry's KLayout deck, LVS, antenna and density checks (Magic DRC optional).
- **Block diagram** of the chip: the analog blocks, the logic and the pads.
- **Your own process:** **Add a process** reads the files of a foundry kit (timing libraries, LEF, GDS, layer map, device
  models) on your PC and sets the process up for core blocks, full chips with a pad ring, and analog simulation: see
  [Process profiles](PROCESS_PROFILE.md#add-a-process-from-the-files-of-a-foundry-kit). Or give a process folder that is
  already laid out for the open tools, with your own standard cells, IO cells and seal-ring script.

New here? Press **▶ Tour** at the top left of ChipPilot: 22 short stops show every feature, first the logic, then the analog side.

### Checks on the finished gates

After a build, three more checks look at what was really built:

- **Run on the gates** (card Simulate) runs your testbench again, on the gates of the last build instead of the Verilog. It finds
  reset mistakes and places where the gates behave differently from the Verilog. On IHP the cell delays of the layout are used.
  On SkyWater and GlobalFoundries every gate has one unit of delay, because Icarus Verilog cannot use their delay files. Setup
  and hold are not checked here: the timing report of the build does that.
- **Prove gates = Verilog** is a proof with Yosys that the gates do the same as the Verilog, at every output and every register.
  It needs no testbench. On a full chip the pads are left out and the logic between them is compared; own analog blocks are
  taken as given. "Not proven" names the signals that may differ; a register without a reset can cause it without a real fault.
- **Voltage drop map** shows where the supply voltage sags inside the chip, in colours, with the worst and the average drop of
  each supply net. The figures come from the analysis in the build. It is not available for a full SkyWater chip, and the current
  through each wire is not checked.

### Power by block

**Power by block** (after a build) runs your testbench on the finished gates, records every signal and lets the timing tool
turn the switching into power, at the typical corner with the wire capacitances of the layout. You get the total, split into
charging wires, inside the cells and leakage; the share of registers, logic, clock tree, pads and analog blocks; and the
hungriest cells.

A normal build merges your Verilog modules, so the gates cannot be sorted by module. Tick **Keep the Verilog blocks apart**
and build again: the table then has a row for each module, one for the top level, one for the clock tree and one for the
buffers the layout added. The chip gets a little larger, because the tools cannot simplify across the borders.

The figure belongs to the testbench: one that does little gives a low power. On SkyWater and GlobalFoundries the gates
switch with a unit delay, so short glitches are not counted there.

### Several clocks and clock gating

- **More clocks**: inputs that are clocks beside the first, each with its period: `clk_b 50, clk_c 100` (ns; MHz and kHz
  also work). They count as not related to each other. The build gives each its own clock tree and does not time the paths
  between them.
- **Check the clocks** needs no build. It shows which clock every flip-flop runs on (also clocks made by a flip-flop, which
  count as related to their source, and clocks made by gates, which can glitch) and every signal that goes from one clock to
  another: ✓ through two flip-flops in a row on the new clock, or what is wrong: no synchronizer, gates between the clocks,
  a bus through separate synchronizers, an asynchronous reset from the other clock. It reads the structure of the Verilog;
  it does not prove that a handshake or a two-clock FIFO is correct.
- **Clock gating**: registers with an enable (four or more together) get a gated clock, so their clock stands still while
  they keep their value. Available on SkyWater and IHP.

### Scan chain

Tick **Add a scan chain for testing** before you build a **core block**. Every flip-flop becomes a scan flip-flop, and they are
joined into a chain. The block gets two more inputs, `scan_enable_0` and `scan_in_0`; the chain ends at the output of its last
flip-flop, which the report of the scan step names. With scan enable low the block works as before, and both checks above switch
the chain off by themselves. A full chip that ChipPilot wraps in pads cannot have a scan chain yet, because the new pins would
have no pads.

### All files of a design

**All files (.zip)** under a finished build, or under a finished analog layout, saves everything there is about that design:

| Folder | Digital build | Analog block |
|---|---|---|
| `gds`, `def` | layout, placement and wires | layout |
| `lef` | outline and pins (not for a full chip with pads) | outline and pins |
| `netlist` | gates with and without supply pins, SPICE from the layout | simulated circuit (`.sp`), LVS netlist (`.cdl`), extracted netlist |
| `verilog`, `testbench` | your files | an empty module with the pins |
| `timing` | `.lib`, `.sdc`, `.sdf`, `.spef` | none |
| `database` | OpenROAD `.odb`, Magic `.mag` | none |
| `reports`, `picture` | DRC, LVS, antenna, density, timing, figures, log | check results |
| `blocks` | your own blocks inside the design | |

A folder is missing when the build did not make those files, for example after **Check only**.

### Export to Cadence Genus and Innovus

The card **Cadence Genus and Innovus** gives a zip with the design as Tcl scripts: Genus makes the gates, Innovus the layout. It
works for a core block, and on the open processes also for a full chip with its pads. You need a machine with both tools and a licence.

1. Press **Export for Genus and Innovus** and copy the folder to that machine.
2. Check the paths in `setup.tcl`. For an open process, `export PDK_ROOT=/folder/of/the/pdk` is enough.
3. Run `sh run.sh`, then read `reports/genus` and `reports/innovus`. The layout is `out/<top>.gds`.

For **your own PDK** (for example TSMC), tick the box and type the paths and the names of cells and layers once. They stay in your
browser and are not saved with the project. With your own PDK you get the core block without pads.

What to know:

- The scripts were tested in a Tcl shell against an imitation of Genus and Innovus, and every cell, site and layer they name was
  looked up in the files of the three open processes. They were **not run in the real tools**; options can differ between versions.
- The open processes have no QRC tech file, so Innovus takes the wire figures of the LEF. That is not good enough for sign-off.
- Seal ring and metal fill are not in the scripts, nor are the bond pads of IHP. Add them with the rules of the foundry.
- An own block with supply pins has to be connected by hand in Innovus.

### Synopsys and Tiny Tapeout

The same card (**Export: Cadence, Synopsys, Tiny Tapeout**) has two more choices under **Export for**:

- **Synopsys Design Compiler and IC Compiler II** gives `dc.tcl` and `icc2.tcl` with the same `setup.tcl` and constraints. It is
  the core block only: the pad ring is not in these scripts. A `.lib` file is compiled to `.db` first, which needs Library
  Compiler. For your own PDK you can also give the technology file (`.tf`) and the TLU+ files.
- **Tiny Tapeout** gives a project for [Tiny Tapeout](https://tinytapeout.com), a low-cost place on a shared chip. Your design is
  put into their frame `tt_um_<name>` with 8 inputs, 8 outputs, 8 pins that can be either, a clock and a reset, with `info.yaml`
  and `docs/info.md`. You make a GitHub repository from their template and copy the files in; Tiny Tapeout builds the layout. It
  does not take designs with analog pins or more than 24 signal pins. Check `info.yaml` against the template of the run you join.

The Synopsys scripts were tested like the Cadence ones: against an imitation of the tools, not in the tools themselves.

### Layouts from other tools

**Layout viewer → Open a GDS file** shows any layout, for example the result of Innovus or IC Compiler II. **Check with the rules
of** the chosen process then runs the foundry's layout rules (DRC) on it, on this PC. It is DRC only: no LVS, density or antenna
check, and no seal ring or metal fill is added to a layout from another tool.

## Analog mode

- **Netlist editor** for a SPICE subcircuit, with the process' device names.
- **Schematic view**, drawn as titled blocks with wires so it is easy to read.
- **Sizes and conditions:** every `.param` is a field; supply, reference, bias current, temperature and corner can be
  changed without editing the netlist.
- **Ready-made tests:** operating point and supply current, gain and bandwidth (AC), input noise, CMRR (worse of the
  two mismatch directions), PSRR, and a transient ECG signal with mains hum and electrode offset.
- **Your own tests:** any ngspice analysis you write, with the measures it prints.
- **Auto-size:** press the button and the tool tries variants of the sizes, a dozen at a time, until every target passes.
  Use it after you change the circuit, the process or a target.
- **Targets** with pass or fail for every measure, curves, and a report you can save.
- **Corners:** typical, slow, fast, and temperature.
- **Floor plan:** which devices go in which row of the layout.

### First templates

| Template | What it is |
|---|---|
| ECG amplifier | Capacitively coupled low-noise amplifier, 40 dB, 0.02 Hz to 150 Hz, about 1.1 µVrms noise, 8 µA |
| Receiver amplifier | Wide-band amplifier, about 48 dB at 21 MHz |
| Envelope detector | Turns a modulated carrier into its envelope |
| Comparator | With hysteresis, about 11 ns |
| Ramp ADC | Ramp and comparator; the logic counts the ramp time |

Each of these passes its targets and lays out with DRC 0 and LVS match on IHP SG13G2.

## The library

Under **Start from** in each mode. The full list with figures is in [CHIP_LIBRARY.md](CHIP_LIBRARY.md).

- **Analog:** op-amps, amplifiers, comparators, detectors, ADCs and DACs, references, oscillators, filters, and an on-off
  keying transmitter and receiver, with several architectures of each. Every one has tests, targets and sizing ranges.
- **Digital:** a RISC-V processor and microcontroller, UART, SPI, I2C, memories, neural network accelerators, signal
  processing, encryption, buses and the logic for the analog blocks. **Add a block to this design** puts one next to the
  Verilog you have.

## Analog and digital together

A test in Analog mode can use Verilog. Write the module as an X element, with its ports in order and each bus from the
highest bit down:

```
XD clk rst_n start q smp cck b5 b4 b3 b2 b1 b0 d5 d4 d3 d2 d1 d0 done sar6_logic
X1 vin vref smp cck b5 b4 b3 b2 b1 b0 q vdd 0 sar6
```

The tool turns the Verilog into gates (Yosys) and ngspice simulates them, event by event, with the transistors. The Verilog
can come from the Digital page or from the template. A top module that contains analog blocks also works: those keep their
transistors. A register without a reset starts as unknown.

Try it with `sar6` (a complete ADC), `flash3`, `sdm1`, or `dco_ring`, where the frequency-locked loop `fll` brings a ring
oscillator to 140 MHz.

Only synthesizable Verilog can be used, and the gate delays are a fixed typical value.

## From analog block to full chip

- **Make the layout** draws the block. Devices are placed in rows; every terminal gets a short Metal3 stub to a
  channel with one Metal4 track per net; pins are on Metal3 at the bottom edge.
- On IHP the devices come from the foundry's own device generators. On another process they are drawn from the rule
  values and shape recipes in its profile (see [Processes](#processes)).
- DRC and LVS run on the block. Errors are listed with their place on the layout, and the assistant can change the
  floor plan or sizes and try again.
- **Use in the digital design** stores the block's GDS and LEF and adds a Verilog stub. Lines such as
  `* digital: rst in, cmp out` in the netlist mark the pins that talk to the logic.
- The chip build sizes the die from the blocks, places them as macros and runs the full-chip checks.

Two comment lines in the netlist steer the layout:

```
* wide: vdd=4u vss=4u out=4u
* rows: XC1 XM1 XM2 | XC2 XM3 XM4 | XC3 XM5 XM6
```

- `wide` gives a net wider wires with several vias. A normal wire is 0.3 µm wide, about 100 Ω along a block: too much for a
  supply that carries more than about 1 mA, or for the output of a driver.
- `rows` gives the devices of each row, bottom row first. Use one row per stage in an amplifier with much gain, so that the
  output does not couple back into the input, and short rows for the nodes of a fast oscillator.

### The floor plan editor

**Analog → Floor plan → Open the floor plan** shows every device at its real size, with the wires as they will be drawn. It
takes a few seconds and needs no layout. The size, area and length of the signal wires follow while you work.

- **Drag** a device to another place in its row, into another row, or between two rows for a new row. **Undo** takes it back.
- **Click** a device or a wire: its net lights up, the netlist jumps to its line, and the schematic marks it.
- **Matching.** Input pairs, cross-coupled pairs, current mirrors and equal resistors or capacitors are found from the netlist.
  Each group says whether its devices have a common centre, or what is wrong. **Interleave** orders the units A B B A. A pair
  with an even number of fingers is split into two units for this; the circuit stays the same. **Add dummies** puts an unused
  device at each end, so that the last real device has the same neighbour as the others.
- **Auto floor plan** interleaves the groups, puts unused devices around input pairs, and looks for short wires and a small area.
- **Second opinion** sends the netlist, the floor plan and the results to your AI model in a new request, with the task to review
  the work of somebody else. **Layout rules** are your own rules for the assistant and the reviewer.
- **Draw this floor plan** makes the GDS and runs DRC and LVS. DRC violations are marked in the floor plan.

The same as text: a row `%xm1 xm1.1 xm2.1 xm2.2 xm1.2 %xm1` names single units (`xm1.2`) and unused copies (`%xm1`), and the
comment line `* split: XM1=2 XM2=2` in the netlist splits devices.

The editor cannot rotate or mirror a device or place it freely: the generator draws rows with a wiring channel above each.
The idea of this workbench comes from [Virtuoso Floorplan](https://github.com/BlackieOnly/virtuoso-floorplan) (Sining Pan Group,
Tsinghua University, MIT licence); the code is our own.

### Export to Cadence Virtuoso

**Analog → Export to Cadence Virtuoso** gives a zip file for a block. Type the name of your library and of the device library of
your PDK, as the Library Manager shows them.

| File | What it is for |
|---|---|
| `<block>_schematic.il` | builds the schematic with the symbols of your PDK, a net name on every terminal |
| `<block>.gds`, `.lef` | the finished layout with all wires (after **Make the layout**), for File → Import → Stream |
| `spectre/<block>.scs`, `_tb.scs` | the circuit in Spectre's own language with the cells of your PDK, and a first test (operating point) |
| `calibre/drc.svrf`, `lvs.svrf`, `run.sh` | Calibre DRC and LVS of the GDS against the netlist, with the rule files of your PDK |
| `<block>_floorplan.il` | places the PCells of your PDK like the floor plan, with nets, pins and outline, to wire in Layout XL |
| `<block>.cdl` | the netlist for LVS |
| `README.txt` | what to type, step by step |

For another PDK, open **Another PDK: names of the devices there** and give the cell and parameter names of your kit. They are kept
in your browser only. The scripts make new cellviews only and stop when one exists already. Names of cells and parameters stand at the top of each
script. The scripts were tested against an imitation of the Virtuoso database, **not inside Virtuoso**.

An `inout` port of the chip becomes an analog pad with about 0.5 kΩ of protection resistance in series. Write the word
`direct` in the comment behind the port for supplies, grounds and strong drivers of analog blocks:
`inout wire avdd, // direct: supply of the amplifier, 1.2 V`.

A direct pin gets its own wide wire from the bond pad to the block. The build draws it on Metal3 and Metal4 right after the
power grid: twice as wide as the pin of the block (2 to 10 µm), around the other blocks and the via stacks of the grid. Where
the wide wire has no room, a narrower one is drawn. The result lists every direct pin with the width, length and resistance
of its wire. For less resistance, make the pin of the block wider with `* wide:` and put the block near its pad. A direct pin
can go to analog blocks only, not to logic. If the build says that a via stack of the power grid is in the way at a pin, move
the block by 10 µm.

A block of a full chip starts on a cell row: the build moves it by up to 2 µm for this.

In a chip with analog blocks, the logic is spread over the space that the blocks leave free. (LibreLane alone counts the
blocks as cells and packs the logic so tightly that routing takes hours.)

### With the wiring of the layout

After **Make the layout**, press **Simulate with the wiring**. ChipPilot measures the resistance and capacitance of every wire
in the layout, adds them to the netlist and runs the same tests again, next to the values from before the layout. This works on
all three open processes; the wire values come from the technology file that each open PDK ships.

**Measure the delays for the timing file** is offered for a block with logic pins (the line `* digital: clk in, q out` in
the netlist). It pulses each logic input, with the other logic inputs low and then high, and measures when each logic output
answers, for three input edges (0.05, 0.5, 2 ns) and three loads (5, 50, 200 fF), with the wiring of the layout. The delays
go into the block's `.lib`, so the timing check of a chip counts the block instead of taking it as instant. An output that
answers to one edge of an input only gets a clock-edge delay. Set the levels of the analog pins for these runs in the
netlist: `* timing: inp=0.65 inn=0.55 ibias=1uA`. Setup and hold times are not measured.

**Specification table** (under the results) opens one page to print: every target against the simulation, the simulation with
the wiring, the corners and Monte Carlo, with pass, FAIL or "open" where a check was not run yet.

### Corners and Monte Carlo

- **Corners** runs the tests at slow, typical and fast devices, three temperatures and three supply voltages (21 runs).
- **Monte Carlo** varies every device at random, as the foundry's models describe it, and gives the yield with its range.
  With 40 runs the range is wide: 40 of 40 good runs mean a yield of at least about 91 %.
- Tick **with the wiring** to use the finished layout for both.

A block that passes at the typical corner often fails at another one. That is normal for a first version: change the sizes,
the bias or the target.

## From the chip to a circuit board

After a full chip, press **Put it on a circuit board**. ChipPilot adds the chip to the schematic of the project:

- a QFN package that can hold the die, with its symbol and footprint. The pins follow the pads, so the bond wires do not cross,
- a capacitor at every supply pin and a 1.2 V regulator for the core,
- a bias resistor or a reference divider for the analog pins that need one, with the values from the comments behind the
  ports in the Verilog, for example `inout wire ib_amp, // bias current (0.5 uA to ground)`,
- a reset circuit and a pin header with every signal.

Then place and route the board in CircuitPilot. After you change the chip, press the button again and the part gets the
new pins.

**Package**: the smallest QFN that holds the die and the pads is taken. Pick a larger one when you need room; the bonding
diagram then shows the longer wires.

**Make the test board** makes the board for the first chips instead:

- two rows for a Raspberry Pi Pico. Every digital pin of the chip goes through 100 Ω to the Pico pin that the test sketch
  (under Test plan) uses, so the sketch runs without rewiring. The Pico also gives the 3.3 V.
- a jumper in every supply of the chip: take it off and put an ammeter across to measure the current,
- the capacitors, the core regulator, the bias parts of the analog pins, a power light and a header with every signal.
- **Pins of the chip at** another voltage than 3.3 V: level shifters (TXS0108E) stand between the chip and the Pico, and
  the pin supply comes in on its own header.

Use an empty project for it. A chip with more digital pins than the Pico has keeps the rest on the header.

The package is a plan: a packaging house has to confirm the bonding diagram.

## The datasheet

**Open the datasheet** writes a page with the description, block diagram, pin-out, pin table, operating conditions,
simulated figures, typical application, package, die picture and the results of the checks. Print it to PDF.

It ends with the schematics of everything:

- the application circuit, with every part around the chip,
- each analog block with its transistors,
- each Verilog module with its registers, multiplexers and operators. These need the chip tools on your PC.

A large design gives many pages: the RISC-V microcontroller has about 300 small drawings.

On Android the datasheet opens in the app, with **Print or PDF** and **Save**. The phone has no chip tools, so there the schematics
of the Verilog modules are missing. Make the final datasheet on a PC.

The texts come from your comments: the lines above the top module and the comment behind each port. The datasheet is marked
preliminary until the chip has been measured.

## Bonding, tape-out list and test plan

The card **To the foundry and back** appears for a full chip.

- **Bonding diagram** draws the die in its package with a wire from every bond pad to its pin, and checks that no wires cross,
  that none is too long and that the die fits. After a build it uses the real pad positions. Print it, or save the table (CSV).
  The packaging company has to accept it.
- **Ready for tape-out?** lists what has to be true before you send the GDS: testbench, build from the files that are open now,
  the clock check, DRC, LVS, antenna, density, timing, the proof that the gates match the Verilog, the measured power, the
  voltage drop, seal ring, metal fill, bonding, and for each analog block its layout, wiring, corners and
  yield. A check that did not run counts as open, not as passed. Five points only people can confirm; they belong to one build.
- **Test plan** says what to measure when the chip comes back, in order: shorts, supplies, current, logic, highest clock, and
  the figures of the analog blocks with their limits. The test sketch for a Raspberry Pi Pico or an ESP32 plays your testbench on the real chip and prints
  PASS or FAIL. Type the measured values in: they go into the datasheet.

## From the phone

Simulate and build on your own PC from the PCBgo app or pcbgo.site on the phone.

1. On the PC and on the phone, sign in under **⌥ GitHub** with the same account. On the PC choose your designs repository; it should be private.
2. On the PC: **ChipPilot → Use from my phone → Pair a phone**.
3. Scan the code with the phone, or paste it in ChipPilot on the phone.

The PC must be on, with CircuitPilot open. An answer takes about 10 to 20 seconds longer than on the PC.

How it is protected: every request and answer is one encrypted message (AES-256-GCM) on a short-lived branch `cp-jobs/…` in
your repository, removed after reading. The key is made on the PC and goes to the phone in the code, never to GitHub. A phone can
simulate, lay out, build and read results. It cannot install anything, delete builds, or use folders and processes of your own. **Remove**
on the PC ends the pairing at once. Whoever has the pairing code and access to your repository can use the PC like the phone, so treat the code like a password.

## The AI assistant

ChipPilot has a chat in each mode. Describe the block or the chip; the assistant:

- writes the netlist or the Verilog and the testbench,
- runs the simulation, reads the results and changes sizes until the targets pass,
- writes its own tests when the built-in ones are not enough,
- makes the layout, reads the DRC and LVS errors and fixes them,
- builds the full chip.

It works with any model set up in CircuitPilot (🔑 AI keys), cloud or local. **With a process under NDA use a local
model**: the assistant sees your netlists and results.

## MCP tools

AI clients that speak MCP (Claude, Codex and others) can drive ChipPilot through CircuitPilot's MCP server.

| Tool | What it does |
|---|---|
| `chip_library`, `chip_add_block` | List the ready blocks, or put a digital one into the design |
| `chip_status` | Engine, set-up state, processes and analog defaults |
| `chip_setup` | Install the chip tools |
| `chip_get_design`, `chip_set_design` | Read or write the Verilog files, top module and clock |
| `chip_simulate` | Run the Verilog testbench |
| `chip_build` | Build the layout or the full chip |
| `chip_process` | Choose the process first, or list what each one offers |
| `chip_job`, `chip_cancel` | Follow or stop a running build |
| `chip_analog_setup` | Install ngspice and the device models |
| `chip_analog_get`, `chip_analog_set` | Read or write the netlist, sizes, conditions, targets, tests, process and template |
| `chip_analog_sim` | Simulate the block and return measures with pass or fail |
| `chip_analog_tune` | Size the block automatically until its targets pass |
| `chip_analog_floorplan` | Size, wire length and matching of a floor plan without drawing it; `auto: true` finds one |
| `chip_analog_layout` | Make the block layout with DRC and LVS |
| `chip_analog_virtuoso` | Write the files for Cadence Virtuoso into a folder |
| `chip_export_files` | Save all files of a build or a block as a zip |
| `chip_export_cadence` | Write the scripts for Cadence Genus and Innovus, or Synopsys Design Compiler and IC Compiler II |
| `chip_export_tinytapeout` | Write the design as a Tiny Tapeout project |
| `chip_simulate` with `gates: true` | Run the testbench on the finished gates |
| `chip_equivalence` | Prove that the gates do the same as the Verilog |
| `chip_voltage_drop` | Worst and average voltage drop of the supply grid |
| `chip_power` | Power from the activity of the testbench on the finished gates, per block |
| `chip_clock_check` | Clock domains and every crossing between them |
| `chip_analog_timing` | Measure the delays of an analog block into its timing file |
| `chip_test_board` | The board to test the first chips, with a Raspberry Pi Pico |
| `chip_check_gds` | Run the layout rules on a GDS file from another tool |
| `chip_analog_spec` | The specification table of the analog block |
| `chip_to_board` | Put the finished chip into the schematic with the parts around it |
| `chip_datasheet` | Write the datasheet of the chip |
| `chip_analog_spread` | Corners or Monte Carlo of the analog block, with the yield |
| `chip_finish` | Bonding diagram, tape-out list, test plan with test sketch, measured values |

## Processes

| Process | State |
|---|---|
| IHP SG13G2, 130 nm (open PDK) | Built in. Simulation, block layout, full chip and sign-off checks all work. |
| SkyWater SKY130, 130 nm (open PDK) | Built in. Simulation, block layout, full chip. |
| GlobalFoundries GF180MCU, 180 nm (open PDK) | Built in. Simulation, block layout, full chip. |
| Your own process (for example under NDA) | A private **process profile** on your PC: models, corners, device names, netlist format, layout rules and how DRC and LVS are run (KLayout decks or Calibre). See [Process profiles](PROCESS_PROFILE.md). |

A private profile stays in `%LOCALAPPDATA%\CircuitPilot\chip\processes\`. It is not part of CircuitPilot, of its
repository or of any project, and nothing in it is uploaded. Only device names, pin names and parameter names are
shown to the page and the assistant.

## Examples

| Example | Files |
|---|---|
| ECG to UART chip: ECG amplifier and ramp ADC (analog) with logic that sends the samples over a UART | [ecg_uart.v](chip-demo/ecg_uart.v), [ecg_uart_tb.v](chip-demo/ecg_uart_tb.v), [film](media/chippilot-ecg-uart.mp4) |
| ECG amplifier: netlist, report, GDS and LEF | [ecg_amp.sp](chip-demo/ecg_amp.sp), [report](chip-demo/ecg_amp_report.md), [ecg_amp.gds](chip-demo/ecg_amp.gds), [ecg_amp.lef](chip-demo/ecg_amp.lef), [picture](chip-demo/ecg_amp.png) |
| Ramp ADC: netlist, GDS and LEF | [ramp_adc.sp](chip-demo/ramp_adc.sp), [ramp_adc.gds](chip-demo/ramp_adc.gds), [ramp_adc.lef](chip-demo/ramp_adc.lef) |
| Ring oscillator (digital only) | [ring_osc.v](chip-demo/ring_osc.v), [ring_osc_tb.v](chip-demo/ring_osc_tb.v), [film](media/chippilot-demo.mp4) |

The ECG-to-UART chip is 1.76 mm square with 15 pads. Its LVS, antenna, density and timing checks are clean. The only
DRC flags are inside the foundry's own pad-clamp cell, and ChipPilot reports them as such.

![Analog mode](media/chippilot-analog.png)
![A chip with logic and analog blocks](media/chippilot-mixed-chip.png)

## What is checked and what is not

Checked:

- Analog blocks: simulation with the foundry's models at all corners; block DRC and LVS clean.
- Full chip on IHP SG13G2: LVS, antenna, density and timing; DRC with the foundry's deck (pad-cell flags named).
- Full chip with direct pins: the ECG-to-UART example with two direct supply pins and its two analog blocks. Routing, LVS,
  antenna, density and timing are clean, and the two GDS writers agree. The DRC flags are the 12 inside the foundry's pad
  cell, none on the wide wires.
- SkyWater 130 nm and GlobalFoundries 180 nm: every device type in one test layout passes DRC (Magic and KLayout) and LVS, and
  planted mistakes are found. The library amplifier moved to each of them passes DRC and LVS.
- Full chip on GlobalFoundries 180 nm (the counter, 16 pads): LVS, antenna, density and timing are clean. All DRC flags are of one
  rule (CUP.3, slots in the metal under a bond pad) and all lie on the foundry's own bond pads; ChipPilot reports them as such.
- Full chip on SkyWater 130 nm (the counter, 19 pads): DRC 0, LVS and antenna clean. The supply pads join their bond metal
  and their rail inside the cell; the comparison takes these joins from the foundry's own netlist of the pads.
- Full chip with an analog block on both (the counter and the library amplifier in one chip): LVS, antenna, density, timing and
  routing are clean. SkyWater has DRC 0. GlobalFoundries has 522 flags, all of the same rule CUP.3 on the foundry's 18 bond pads.
- Every built-in device of SkyWater and GlobalFoundries was simulated at five corners.
- Verilog testbenches pass on the chips above.

Not yet:

- Nothing made with ChipPilot on any of the three processes has been manufactured yet.
- The DRC of a full chip with its metal fill takes 20 to 40 minutes on SkyWater and GlobalFoundries.
- The timing file (.lib) of an analog block has delays only after you measure them, at one corner, and no setup or hold times.
- Power by block was run on IHP 130 nm. The clock check was compared with hand-made examples, not with a commercial tool.
- Clock gating and a build with two clocks were run on one small IHP design; a full chip with two clock pads was not built.
- The test board was not manufactured.
- The scripts for Synopsys, the Spectre netlist and the Calibre run files were not run in those tools.
- The Tiny Tapeout frame follows their template as it was known when this was written.
- The voltage drop of the supply grid is not calculated on SkyWater, because the rails join inside the pad cells.
- The scripts for Cadence Virtuoso, Genus and Innovus have been tested against imitations of these tools, not in the tools themselves.
- The wiring model counts the capacitance to neighbours and ground and the resistance of each wire. It has been compared with hand
  calculation, not with a foundry extraction tool or with silicon.
- The wires between the blocks and the pads of a full chip are not in the analog simulation.
- Analog blocks are black boxes in the chip-level LVS.
- Analog and Verilog simulated together use typical gate delays, not the delays of the finished layout.
- Analog blocks take their supply through signal wires from analog pads, or through the wide wire of a direct pin; a
  proper analog supply network is still to come.
- Direct pins were built on one example with two pins and 2 µm wires. Wider wires (10 µm) and more pins were drawn on
  the power grid of a larger chip, but that chip was not built to the end.
- Routing a full chip with more than ten thousand cells can take more than an hour.
- Gates that connect only to capacitors can raise antenna flags inside some blocks; protection diodes are not yet
  added for you.
- The matching check looks at order, common centre and end devices. It does not calculate the offset that is left.
- The Calibre runner has not yet been run against a real Calibre, and rule-drawn layouts have so far been proven only
  on IHP.

Have a designer review the chip before you order it.

## Tools and licences

ChipPilot runs these tools on your PC; each keeps its own licence: LibreLane, Yosys, OpenROAD, Magic, KLayout,
Netgen, Icarus Verilog, ngspice, OpenVAF-reloaded, and the IHP SG13G2 PDK (Apache 2.0). See
[third-party licences](https://pcbgo.site/third-party-licenses.html).

ChipPilot is part of CircuitPilot and is under the same [PolyForm Strict License 1.0.0](../LICENSE).
