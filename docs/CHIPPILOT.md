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
- [Analog mode](#analog-mode)
- [The library](#the-library)
- [Analog and digital together](#analog-and-digital-together)
- [From analog block to full chip](#from-analog-block-to-full-chip)
- [From the chip to a circuit board](#from-the-chip-to-a-circuit-board)
- [The datasheet](#the-datasheet)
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

## Digital mode

- **Verilog editor** with several files, a top module and a clock.
- **Simulation** with Icarus Verilog: the testbench output and a waveform view.
- **Build** with LibreLane (Yosys, OpenROAD, Magic, KLayout): cell count, fastest clock, power, layout checks and a
  layer-by-layer layout viewer.
- **Full chip** on IHP SG13G2 (130 nm): pad ring, bond pads, power ring, metal fill and seal ring, then DRC with the
  foundry's KLayout deck, LVS, antenna and density checks (Magic DRC optional).
- **Block diagram** of the chip: the analog blocks, the logic and the pads.
- **Your own process:** a process folder with your own standard cells, IO cells and seal-ring script.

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

## From the chip to a circuit board

After a full chip, press **Put it on a circuit board**. ChipPilot adds the chip to the schematic of the project:

- a QFN package that can hold the die, with its symbol and footprint. The pins follow the pads, so the bond wires do not cross,
- a capacitor at every supply pin and a 1.2 V regulator for the core,
- a bias resistor or a reference divider for the analog pins that need one, with the values from the comments behind the
  ports in the Verilog, for example `inout wire ib_amp, // bias current (0.5 uA to ground)`,
- a reset circuit and a pin header with every signal.

Then place and route the board in CircuitPilot. After you change the chip, press the button again and the part gets the
new pins.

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
| `chip_job`, `chip_cancel` | Follow or stop a running build |
| `chip_analog_setup` | Install ngspice and the device models |
| `chip_analog_get`, `chip_analog_set` | Read or write the netlist, sizes, conditions, targets, tests, process and template |
| `chip_analog_sim` | Simulate the block and return measures with pass or fail |
| `chip_analog_tune` | Size the block automatically until its targets pass |
| `chip_analog_layout` | Make the block layout with DRC and LVS |
| `chip_to_board` | Put the finished chip into the schematic with the parts around it |
| `chip_datasheet` | Write the datasheet of the chip |

## Processes

| Process | State |
|---|---|
| IHP SG13G2, 130 nm (open PDK) | Built in. Simulation, block layout, full chip and sign-off checks all work. |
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
- Verilog testbenches pass on the chips above.

Not yet:

- No simulation after layout (no parasitic extraction).
- Analog blocks are black boxes in the chip-level LVS.
- Analog and Verilog simulated together use typical gate delays, not the delays of the finished layout.
- Analog blocks take their supply through signal wires from analog pads; a proper analog supply network is still to
  come.
- Gates that connect only to capacitors can raise antenna flags inside some blocks; protection diodes are not yet
  added for you.
- Placement does not yet take device matching into account.
- The Calibre runner has not yet been run against a real Calibre, and rule-drawn layouts have so far been proven only
  on IHP.

Have a designer review the chip before you order it.

## Tools and licences

ChipPilot runs these tools on your PC; each keeps its own licence: LibreLane, Yosys, OpenROAD, Magic, KLayout,
Netgen, Icarus Verilog, ngspice, OpenVAF-reloaded, and the IHP SG13G2 PDK (Apache 2.0). See
[third-party licences](https://pcbgo.site/third-party-licenses.html).

ChipPilot is part of CircuitPilot and is under the same [PolyForm Strict License 1.0.0](../LICENSE).
