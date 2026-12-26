'use strict';
// First visit: a welcome with a live 3D demo (the chest ECG node enclosure turning and coming apart, board inside), what's new
// in each version, a guided tour of the app (skippable), and a feedback form that reaches the developer.
const Welcome = (() => {
  const $ = s => document.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const store = { get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) { } } };

  // ---------- what changed, newest first ----------
  const CHANGELOG = [
    { v: '2026.12.26', date: '2026-12-26', items: [
      '〰 Flex boards get their own design rules, taken from JLCPCB\'s flex capabilities: four rule sets (1 or 2 layers and 4 layers, regular and fine) with 0.3 mm from copper to the outline, the regular flex via of 0.55 / 0.3 mm, smaller vias marked as extra cost, and tracks down to 0.076 mm. FlexPilot offers "Use the JLCPCB flex rules", and its thickness list now follows the layer count (up to 0.45 mm with four layers). Set the copper weight (0.33, 0.5 or 1 oz): the smallest track follows it. The JLCPCB quote now works for flex boards, with the copper weight and coverlay JLCPCB asks for.',
      '▦ Rule check, hole spacing as JLCPCB publishes it: 0.2 mm between two via holes and 0.45 mm when a pad hole is involved. Before, every pair of holes needed 0.5 mm, so boards with fine vias close together were flagged although the fab makes them. Both figures can be changed in the design rules.',
    ] },
    { v: '2026.12.25.1', date: '2026-12-25', items: [
      '≋ SignalPilot (new): checks the tracks of the routed board. The impedance of every track against what its net needs (USB pairs 90 Ω, antenna 50 Ω, CAN, Ethernet, LVDS, or your own targets) with the width that would fit, pairs and buses of equal length, fast tracks without ground copper under them or changing layer without a ground via nearby, tracks too close side by side, the voltage lost in supply tracks, and a capacitor at every supply pin. Click a finding to see it on the board. Estimates from formulas, not a field solver. How to use: Tools → SignalPilot.',
      '🌡 ThermalPilot (new): a temperature map of the board. It takes the power of every part (from PowerPilot, or type it), spreads the heat through the copper that is really there and cools it by the air. You see the hottest spot, each part with its board and inside temperature against its limit, and what to do: more copper, thermal vias, move a part away from the battery. Change the air temperature or put it in a closed case and see the map change. An estimate in 2D. How to use: Tools → ThermalPilot.',
      '▣ ChipPilot, power by block: after a build, press Power by block. Your testbench runs on the finished gates, every signal is recorded, and the power is worked out from what really switches: the total, the clock tree, the pads, the hungriest cells. Tick "Keep the Verilog blocks apart" before the build to see each of your modules.',
      '▣ ChipPilot, several clocks and clock gating: name more clocks under the clock setting (clk_b 50). "Check the clocks" shows which clock each flip-flop runs on and every signal that goes from one clock to another: safe through a synchronizer, or what is wrong. "Clock gating" stops the clock of registers that keep their value, which saves power (SkyWater and IHP).',
      '▣ ChipPilot, test board and package: "Make the test board" puts the chip into a schematic with two rows for a Raspberry Pi Pico wired as the test sketch expects, a jumper in every supply to measure its current, and a header with all pins. Pins at another voltage than 3.3 V get level shifters. You can now pick a larger QFN package; the bonding diagram follows.',
      '▣ ChipPilot, timing file of an analog block with delays: after the layout, "Measure the delays for the timing file" simulates the block with its wiring and writes the delay from each logic input to each logic output into its .lib, for three input edges and three loads. The tape-out list now also asks for the clock check, the proof and the measured power.',
    ] },
    { v: '2026.12.25', date: '2026-12-25', items: [
      '▣ ChipPilot, add a process from the files of a foundry kit (for example a 65 nm one): point at the timing libraries, the technology LEF, the cell LEF and GDS, the layer map and the model library. ChipPilot reads them on your PC and works out the rest (placement site, supply pins, tie cells, buffers, fillers, taps, routing layers, power grid, corners), then builds core blocks on that process and simulates analog blocks with its models. The kit is not copied or uploaded, and the AI assistant gets numbers only. With the IO library, the bond pad cell and a ready seal ring GDS it also builds the full chip with its pad ring. DRC and LVS stay with your sign-off decks. Tested by giving it the cell files of two open processes as if they were a foundry kit: both layouts pass the real design rules. How to use: ChipPilot → Process: My own process → Add a process from foundry files.',
    ] },
    { v: '2026.12.24.2', date: '2026-12-24', items: [
      '∿ SimPilot, draw a circuit and simulate it, as in LTspice: place resistors, capacitors, diodes, transistors, op-amps and sources on a sheet, join them with wires, and press Run. Operating point (voltages written on the sheet), time, frequency and DC sweep. Parts can have a model by name (2N3904, TL072, 1N4148 and more), moved parts keep their wires, and the sheet zooms. Four ready examples to start from. Your sketch stays apart from the board. How to use: Tools → SimPilot → Draw a circuit and simulate it.',
      '∿ SimPilot works more like LTspice: three new tabs. DC sweep runs the input or a supply from one voltage to another. Step a part shows the response for several values of one resistor or capacitor side by side. Noise gives the noise at the output and at the input, and which part causes it: resistors, op-amps (with flicker and current noise), diodes and transistors. Move the mouse over any curve to read it; click to set a mark and read the difference.',
      '🩺 SensorPilot (new tool): pick a sensor (ECG electrodes, photodiode, microphone, thermistor, bridge) and the signal you need. It works out the gain, the filters, the noise, the part values and an amplifier that fits. It can add the whole circuit to the schematic, wired, or hand it to ChipPilot as targets. How to use: Tools → SensorPilot.',
      '▥ PanelPilot (new tool): how many copies of your board fit on one panel, with V-cuts or break-off tabs and edge rails, the price per board, and the settings for the fab. It can also make a row of boards as a panel project of its own. How to use: Tools → PanelPilot.',
      '〰 FlexPilot (new tool): makes the board a flex board, puts stiffeners under connectors and checks every bend: radius, vias, parts and tracks in the bent area. A side view and a 3D view show the folded shape. How to use: Tools → FlexPilot.',
      '🗄 IP manager (new tool): your finished chip blocks as a private library on your PC, with versions, files, check results and notes. Use a block in the next chip with one click. How to use: Tools → IP manager.',
    ]},
    { v: '2026.12.24', date: '2026-12-24', items: [
      '▣ ChipPilot has a tour: 22 short stops show everything it can do, first the logic, then the analog side. How to use: Tools → ChipPilot → ▶ Tour.',
      '▣ ChipPilot, check the finished gates: Run on the gates repeats your testbench on the gates of the last build. Prove gates = Verilog is a proof, without a testbench, that the gates do the same as your Verilog. Both work on all three open processes.',
      '▣ ChipPilot, voltage drop map: where the supply sags inside the chip, in colours, with the worst and average drop. How to use: press Voltage drop map under a finished build.',
      '▣ ChipPilot, scan chain: tick Add a scan chain before you build a core block. Every flip-flop becomes a scan flip-flop, so finished chips can be tested.',
      '▣ ChipPilot, simulate with the wiring of the layout now also on SkyWater 130 nm and GlobalFoundries 180 nm. How to use: Analog → Make the layout → Simulate with the wiring.',
      '▣ ChipPilot, specification table: one page with every target against simulation, layout wiring, corners and Monte Carlo. How to use: Analog → Run the tests → Specification table.',
      '▣ ChipPilot, more exports: Synopsys Design Compiler and IC Compiler II, a Tiny Tapeout project (a low-cost place on a shared chip), and Spectre and Calibre files in the Virtuoso export. These scripts were tested against imitations of the tools, not in the tools themselves.',
      '▣ ChipPilot, check a layout from another tool: open a GDS file, for example from Innovus, and run the layout rules of the chosen process on it.',
      '▣ ChipPilot, also new: a 10-bit SAR ADC in the library, and analog blocks now come with a timing file (.lib) for the chip build.',
    ]},
    { v: '2026.12.23.5', date: '2026-12-23', items: [
      '▣ ChipPilot, all files of a design in one zip: GDS, LEF, DEF, netlists, SPICE, Verilog, timing files, picture and reports. How to use: press All files (.zip) under a finished build, or under a finished analog layout.',
      '▣ ChipPilot, export for Cadence Genus and Innovus: your logic, or the full chip with its pads, as ready scripts for synthesis and for place and route. The open processes are filled in; for your own PDK you type the paths once and they stay in your browser. How to use: Tools → ChipPilot, card Cadence Genus and Innovus. You need these tools and a licence; the scripts were not yet run in the real tools.',
    ]},
    { v: '2026.12.23.4', date: '2026-12-23', items: [
      '▣ ChipPilot, choose the process first: SkyWater 130 nm, GlobalFoundries 180 nm or IHP 130 nm. The library, the simulation, the analog layout, the logic, the pads and the seal ring then all follow it. How to use: Tools → ChipPilot, pick a process on the first card; Change moves the circuit to another one.',
      '▣ ChipPilot, two more processes: SkyWater 130 nm and GlobalFoundries 180 nm (both open) can now simulate, draw and check analog blocks. A block moved to another process needs Auto-size, because its transistors behave differently there.',
      '▣ ChipPilot, export to Cadence Virtuoso for any PDK: type the cell and parameter names of your kit once; they stay in your browser.',
      '▣ ChipPilot tells you when a check did not run, instead of showing the build as clean.',
    ]},
    { v: '2026.12.23.3', date: '2026-12-23', items: [
      '▣ ChipPilot, floor plan editor: every device of an analog block at its real size. Drag devices between rows, click a net to see it in the layout, the netlist and the schematic, and watch area and wire length. How to use: Analog → Floor plan → Open the floor plan.',
      '▣ ChipPilot, matching: input pairs and mirrors are found by themselves. Interleave them (A B B A), add unused devices at the ends, or let Auto floor plan do it.',
      '▣ ChipPilot, export to Cadence Virtuoso: the layout as GDS, the LVS netlist, and scripts that build the schematic and the floor plan with the devices of your own PDK. How to use: Analog → Export to Cadence Virtuoso. The scripts have not been tried inside Virtuoso yet.',
      '▣ ChipPilot, second opinion: your AI model reviews the circuit and its floor plan in a separate request. Write your own layout rules for it.',
    ]},
    { v: '2026.12.23.2', date: '2026-12-23', items: [
      '▣ ChipPilot, simulate after layout: the wires of the layout are measured and the tests run again with them. How to use: Analog → Make the layout → Simulate with the wiring.',
      '▣ ChipPilot, corners and yield: Corners runs your tests at slow and fast devices, hot and cold, low and high supply. Monte Carlo varies every device at random and gives the yield.',
      '▣ ChipPilot, to the foundry and back: a bonding diagram for the package, a list of what is still missing before tape-out, and a test plan with a test program for a Raspberry Pi Pico or ESP32. Type in what you measure and it goes into the datasheet. How to use: Build → Full chip, then the card “To the foundry and back”.',
      '▣ ChipPilot, supplies and drivers of analog blocks: write “direct” in the comment behind an inout port and the full chip gets a wide wire from that bond pad to the block. The result lists its width, length and resistance. Chips with analog blocks now also route much faster.',
      '📱 ChipPilot from your phone: simulate and build on your own PC. How to use: on the PC, ChipPilot → Use from my phone → Pair a phone, then scan the code. The messages go encrypted through your own GitHub repository; the PC must be on with CircuitPilot open.',
      '▦ BreadPilot, test the real board: Check → Download the test program tries the LEDs, buttons, I2C chips and voltages with your microcontroller and prints PASS or FAIL.',
      '▦ BreadPilot, check with the camera: take a photo of your breadboard and the AI model you use compares it with the drawing, step by step. It can miss mistakes, so measure before you switch on.',
    ]},
    { v: '2026.12.23', date: '2026-12-23', items: [
      '📱 PCBgo for Android has all of this too: BreadPilot, the ChipPilot library, chip to circuit board, and the datasheet with a Print or PDF button. Simulation, layout, chip building and the schematics of the logic need the Windows app: save the project with ⌥ GitHub and open it there.',
      '▣ ChipPilot, a library of ready blocks: 50 analog circuits (op-amps, comparators, ADCs and DACs, references, oscillators, on-off keying transmitter and receiver) and 40 digital blocks (RISC-V microcontroller, UART, SPI, I2C, memories, neural network accelerators, AES, frequency-locked loop). How to use: 🧭 Tools → ChipPilot → Start from. In Digital, “Add a block to this design” puts one next to your Verilog.',
      '▣ ChipPilot, Auto-size: change an analog circuit or a target, press Auto-size, and the tool finds new transistor sizes until every target passes. Then Make the layout draws it.',
      '▣ ChipPilot, analog and digital together: a test in Analog mode can use your Verilog, so the logic runs with the real transistors. Try it: Start from → SAR ADC, 6 bits → Run the tests.',
      '▣ ChipPilot, from chip to circuit board: “Put it on a circuit board” adds the finished chip to the schematic in a QFN package, with its capacitors, regulator, bias resistors and a pin header. “Open the datasheet” writes the datasheet of your chip, with the schematics of everything: application circuit, transistors of the analog blocks, registers and operators of the logic.',
      '▦ BreadPilot, a new tool: your schematic on a breadboard, in 3D. It places the parts, adds the wires and checks the result against the schematic. How to use: 🧭 Tools → BreadPilot, press Start, put in the part or wire that is shown, press Done, next. The holes light up in green with their names (for example c15), and it remembers the step where you stopped.',
      '▦ BreadPilot, before you build: Parts to buy lists what you need, with the through-hole part or adapter board for small chips. Check lists the holes that must beep on a multimeter. Save the build guide makes one page to print, with a picture for every step.',
    ]},
    { v: '2026.12.18.6', date: '2026-12-18', items: [
      '▣ ChipPilot, a new film and a complete example: an ECG-to-UART chip. An ECG amplifier and a ramp converter (analog) feed a counter and a UART transmitter (Verilog); the full chip is 1.76 mm with 15 pads and seal ring, with LVS, antenna, density and timing clean. Open it in Digital → Start from → ECG to UART; its two analog blocks are in Analog → Start from.',
      '▣ ChipPilot, Schematic view for analog designs: the netlist is drawn as a schematic, one titled box per part of the circuit (the comment lines of the netlist name the boxes), with wires inside each box and names on the signals between them.',
      '▣ ChipPilot, Block diagram for the chip: the ▦ Block diagram button next to the Verilog files draws the top module as blocks, analog blocks and logic, with their connections and the pins of the chip.',
      '▣ ChipPilot, Ramp ADC front end as a new analog starting point: a ramp, a reset switch and a comparator; a counter in the logic measures the time (8 bits). An analog block can now have logic pins: a comment line such as "* digital: rst in, cmp out" names them.',
      '▣ ChipPilot, smaller things: a block without a layout is named before a build; a testbench may hold simple models of the analog blocks; the assistant can choose which built-in tests run for a new block.',
    ]},
    { v: '2026.12.18.5', date: '2026-12-18', items: [
      '▣ ChipPilot, Analog mode (experimental): switch from Digital to Analog at the top of ChipPilot to design analog blocks on the IHP 130 nm process. You write (or ask for) a SPICE netlist; the tool adds the foundry’s own transistor, resistor and capacitor models and simulates with ngspice on your PC. Results are shown against your targets with pass or fail, with curves and a report. One click (Add the analog tools, about 550 MB) installs what is needed; nothing of your design leaves the PC.',
      '▣ ChipPilot, analog layout: Make the layout draws the block from its netlist (every device from the foundry’s generators, placed in rows and wired) and checks it with the foundry’s DRC and LVS rules, in about two minutes. You get the GDS and the LEF of the block, a picture, and every violation with the device next to it. You can set the floor plan (which devices sit in which row) and draw again.',
      '▣ ChipPilot, analog blocks in a chip: Use in the digital design hands a finished block to the Verilog side as a ready-made block; your top module connects to its pins, and a full-chip build places it, wires it and gives its pins analog pads, inside the pad ring and seal ring. Tested with an ECG amplifier and a small counter on a 1.53 mm chip: LVS, antenna, density and timing clean; the only rule flags are inside the foundry’s own analog pad cell.',
      '▣ ChipPilot, AI assistant for analog: ask it to meet the targets and it changes transistor and capacitor sizes, simulates again and explains the trade-offs, round after round. It can write its own tests for any kind of circuit (not only amplifiers), draw the layout, read the DRC and LVS errors and change the floor plan. AI clients do the same through the MCP server: chip_analog_get, chip_analog_set, chip_analog_sim, chip_analog_layout.',
      '▣ ChipPilot, starting points for analog blocks, each simulated with the foundry models and drawn clean (DRC 0, LVS match): an ECG amplifier (40 dB, 0.02 to 150 Hz, 1.1 µVrms, 8 µA), a receiver amplifier (48 dB at 21 MHz), an envelope detector and a comparator with hysteresis. An ADC is not included yet.',
      '👋 The welcome page starts with a choice: CircuitPilot to design a circuit board, or ChipPilot to design a chip. Choosing ChipPilot shows its film and opens the tool.',
    ]},
    { v: '2026.12.18.4', date: '2026-12-18', items: [
      '▣ ChipPilot (experimental), chip design: write Verilog, simulate it and get a GDS layout. Run testbench simulates the design with Icarus Verilog and shows PASS or FAIL with the waveforms; Add a testbench writes a first one for your module. Build GDS runs the free LibreLane flow (Yosys, OpenROAD, Magic, KLayout) on an open process (SkyWater 130 nm, GF 180 nm or IHP 130 nm) and shows the cell count, die size, fastest clock, power, the rule checks and the layout, which you can pan, zoom and switch layer by layer. Check only stops after synthesis. It all runs on your PC. One click on Set up installs everything: the Windows app downloads the chip tools itself (1.5 GB, 5.5 GB on disk, plus 1 to 2 GB per process); no Docker and no other program is needed (on Mac and Linux, python server.py uses Docker). The layout viewer also opens any GDS file, on the website and the phone too. How to use: 🧭 Tools → ChipPilot → pick an example or paste your Verilog → Run testbench → Build GDS',
      '▣ ChipPilot, AI assistant: describe the chip in the chat box and the assistant writes the Verilog and a testbench, runs the simulation, reads the errors, fixes them and builds the layout; it asks before a long full-chip build. It uses the AI model you connected with 🔑 AI keys. Claude and other AI programs can do the same through the MCP server: chip_set_design, chip_simulate, chip_build, chip_job',
      '▣ ChipPilot, full chip: choose Build → Full chip and the tool puts a pad ring around your design on the IHP 130 nm process: one IO pad per pin (an inout port becomes an analog pad), core and IO supply pads, corner cells, a 70 µm bond pad on every pad, the core power ring, metal fill and the seal ring. The sign-off checks run and are listed: layout rules with the foundry’s KLayout deck, LVS, antenna, metal density (Magic’s rule check is optional, it is slow on pads). A full chip takes much longer than a core block',
      '▣ ChipPilot, your own files: My own process (folder) builds with a process (PDK) of yours, with your standard cell and IO libraries. My files folder brings your own cells, IO cells, seal ring script and analog blocks into the build; an own block (GDS and LEF, for example an analog block drawn in KLayout or Magic) is placed in the chip at the position you give. Extra LibreLane settings takes any flow variable as JSON',
    ]},
    { v: '2026.12.18', date: '2026-12-18', items: [
      '💾 A new saving system. Your projects on this PC and in your GitHub repository are now kept the same by one set of rules. If only one side changed, that side is copied. If both changed, nothing is overwritten: the project shows ⚠ two versions in ▤ Projects and you choose Keep mine, Use GitHub’s or Keep both. A rename no longer makes a second folder, and a deleted project no longer comes back. How to use: ⌥ GitHub → tick “Keep in sync automatically” (on by default); it syncs at start, when you come back to the window and every ten minutes',
      '🗑 A delete now travels: delete a project on one PC and the next sync removes it from GitHub and moves it to Deleted projects on your other PCs. It stays in Deleted projects and in the GitHub history, and an edit made after the delete wins over the delete. More than two deletes in one sync ask you first',
      '🕘 A long design history. Earlier versions now reach back months instead of the last 200 edits: every one of the last 40, then one per 10 minutes, one per day and one per week. New in History: ＋ Name this version (for example “ordered 18 Dec”), Open as a copy, and ⌥ GitHub history, which lists every save in your repository and restores any of them. How to use: History in the top bar, or ⟲ next to a project',
      '🛟 A daily backup of all projects on this PC, with one-click restore of a single project. The Windows app writes a small file each day (14 days, then one a week for three months). How to use: ▤ Projects → Storage and backups → Open a day → Restore. The same screen shows where the projects are stored and whether the store is healthy',
      '🪟 Two windows, Claude and the app on one project no longer overwrite each other silently: the state that was replaced is kept in History as “changed elsewhere”, and edits that were not saved go to History instead of a “(browser copy)” project',
      '🧭 Tools: four new tools that work on the open design, each in its own full-screen workspace. How to use: press 🧭 Tools next to Bench tools',
      '∿ SimPilot, circuit simulation. It turns the schematic into a circuit and solves it: the voltage of every net, the current of every supply rail, gain and phase from an input to an output with the −3 dB corners, and waveforms for a sine, a step or the supplies switching on. It warns about a saturated amplifier, an overloaded resistor or LED and a regulator without enough input voltage. Op-amps and regulators use simple models with typical figures you can edit; other ICs are left out. It also saves a SPICE netlist for ngspice or LTspice',
      '🔋 PowerPilot, battery life. It lists every part that draws current (typical figures you can edit, LEDs and dividers worked out from the schematic), takes the share of time asleep, sampling and transmitting, and gives the average current and the battery life, with what would help most and how many days each change gives. The Measure tab reads a USB current meter (an INA219 on any Arduino board; the sketch is included) and shows the real current',
      '💲 CostPilot, cost per unit at 10, 100 and 1000 pieces: parts (live JLCPCB price breaks when the Windows app has API keys, else an estimate marked ≈), board, assembly, case, battery, shipping and duty, and which lines drive the cost. Board and assembly figures are estimates you can replace with your quote',
      '📱 AppPilot, a phone or web app for your device under your own name: live plots, recording to CSV and firmware update over BLE, with your colours, icon and stream names. It shows a live preview and downloads the app as a folder you can host on any HTTPS site and add to a phone’s home screen. The app’s settings are its own (plot window, units, colours); it does not change settings on the device yet',
    ]},
    { v: '2026.12.17', date: '2026-12-17', items: [
      '🧩 FirmwarePilot: starter firmware from your board. It reads the netlist and BOM, makes the pin map, a driver for each sensor it knows, BLE or USB data streaming and a self-test that prints PASS / FAIL for every rail, bus and sensor. How to use: </> Firmware → Compile & upload; pick the MCU type (ESP32-C3, RP2040, nRF52), type a goal such as “stream ECG over BLE at 250 Hz”, then Generate firmware',
      '🛠 An Arduino-style IDE inside FirmwarePilot: edit the code, ✓ Compile, → Upload over a serial port, serial monitor, and install boards and libraries. How to use: open the IDE tab, pick the serial port of your board, press Upload. The first compile for an MCU family downloads its compiler (several minutes, once)',
      '🌐 On pcbgo.site, Compile & upload uses the CircuitPilot Windows app on the same PC for compiling and the serial port. How to use: start the Windows app, then press Compile & upload on the website; the first time it asks to install the firmware tools (about 60 MB)',
      '📈 Live data: connect to your board over BLE or USB serial, see every data stream as a plot (ECG, PPG, motion, temperature) and record it to a CSV file. It works in Chrome and Edge, and in the PCBgo Android app with the phone\'s own Bluetooth. How to use: Firmware → Live data → Connect BLE and pick the board; press ● Record, then Stop and save. Demo shows it without a board',
      '📲 Firmware update over BLE: send a new program to a closed, battery-powered board. ESP32 boards take it in the running firmware; nRF52 boards (XIAO nRF52840) restart into their bootloader. How to use: Live data → Update firmware → pick firmware.bin (ESP32) or firmware.zip (nRF52), or open Live data from the FirmwarePilot IDE to send the last build. The board needs firmware generated by this version first',
      '⇪ Upload from the browser in the FirmwarePilot IDE: ESP32 over Web Serial, RP2040 and nRF52 as a UF2 file saved to the board\'s drive. How to use: IDE → ⇪ Browser upload, pick the serial port (ESP32), or follow the two steps shown (UF2)',
      '🪜 Inner-layer routing with blind vias on 4-layer boards, and fan-out for fine-pitch chips. How to use: ask the AI “route signals on the inner layers with blind vias” (set_design_rules innerSignals + blindVias), and “fan out U1” (fanout_part) before routing a QFN or BGA. Blind vias cost more at the factory: the order check tells you',
      '🔁 Replacements for out-of-stock parts. How to use: ask “find replacements for the parts that are out of stock” (find_replacements); it proposes parts with the same value and package that are in stock, and can apply them',
      '✅ Ready-to-order check: ERC, DRC, unrouted nets, BOM, stock, hidden pads, via notes, enclosure and live price in one list. Stock problems are warnings, never blockers. How to use: ask “is this board ready to order?” (order_check), or “make the order folder” (ready_to_order) to also export everything with ORDER-CHECKLIST.md',
      '👪 Design families: keep one circuit block the same across several boards. How to use: “save the ECG front end as a block” (save_block), “insert the block” in another project (insert_block), “sync the block” after a change (sync_block), and “compare design A with design B” (compare_designs) for a part and net diff',
      '🧱 Panel builder: several boards, or copies of one, on a single panel with break-off tabs, an optional test coupon and one combined BOM. How to use: “build a panel with 2× Band v17 and a coupon” (build_panel); it makes a new project and leaves the originals as they are',
      '🧾 BOM check: missing LCSC numbers, one value with different part numbers, DNP parts and stock, as warnings. How to use: ask “check the BOM” (bom_check); exports run it too and work offline',
    ] },
    { v: '2026.12.07', date: '2026-12-07', items: [
      'Mirror view flips the 2D PCB left to right so you can compare the bottom layer with the physical board',
    ] },
    { v: '2026.12.02', date: '2026-12-02', items: [
      '📱 PCBgo for Android (beta): the whole app on your phone or tablet — download PCBgo-Android.apk from the latest release (Android 8+); exports save to Downloads › PCBgo',
      '⚡ CircuitPilot Trainer (Windows / Linux): fine-tune any local or Hugging Face model on CircuitPilot’s tools with progress bars, a live loss chart and benchmarks — CircuitPilot-Trainer.zip in the release',
    ] },
    { v: '2026.12.01', date: '2026-12-01', items: [
      '🔎 Audit tab: a design review of schematic + PCB — decoupling, trace width vs current, pull-ups, connector mistakes (USB-C CC resistors…), power path, grounding, parts and stock, BOM cost, DFM. Each finding: problem → why → fix, with ⚡ Apply fix (one Ctrl+Z undoes it); ✨ AI review adds an engineer-style review; the copilot can run it too (audit_design)',
      '📑 Datasheets tab: the datasheet of every IC in the design, shown next to the list; 🔎 finds missing ones on the web, ✨ Key facts checks your pin connections against the datasheet, ⬇ all as a ZIP',
      '🔌 Harness tab: describe a machine (battery, motors, controller, switches, E-stop) and the AI draws the wiring; CircuitPilot sizes wires (ampacity + voltage drop), fuses and connectors, makes the BOM and exports PDF / DXF / CSV; “move the battery 3 m away” updates everything',
      '📦 Packaging: a new page that makes retail packaging — box dieline, artwork, 3D preview, user manual and a factory package',
      'Enclosure: CAD (STEP) ⤓ button — real closed solids that open in Fusion 360, SolidWorks, FreeCAD and Onshape, flat walls as single faces',
    ] },
    { v: '2026.11.30', date: '2026-11-30', items: [
      'Place & Route tries moving and rotating parts, then keeps the best route found inside the current PCB outline',
      'Schematic Wires mode draws local connections even when a signal continues on another sheet',
      'The copilot can list and delete empty schematic sheets while preserving the rest of the design',
    ] },
    { v: '2026.11.28', date: '2026-11-28', items: [
      'PCB Blanks uses two-sided CNC rules and lets the cutter preview check tight gaps within a footprint',
      'PCB Blanks automatically adds drill patterns for the whole circuit when preparing a new factory blank',
      'PCB moves recognize marker numbers and include the drawing automatically when you send the move',
      'Draw for AI resolves numbered PCB moves, lets you pick a part by reference and adds clickable enclosure surface marks',
      'PCB Blanks supports more plated headers and can insert through-hole footprint drills in custom templates',
      'The copilot recovers ordinary passive components when a local model sends an unrelated multi-pad package label',
      'Projects checks contents before offering to remove identical local copies with shared names',
      'Design History saves each completed edit and lets you restore an earlier state from the toolbar',
      'GitHub Sync compares design contents so downloaded projects stay in their original folders; Projects can clear local copies',
      'GitHub sign-in opens the account picker so you can switch accounts after signing out',
      'PCB Blanks adds IC workspace templates, saved custom patterns and automatic mapping for a compatible pin header',
      'Schematic sheet colors carry over to the PCB, where Quick place groups parts from the same sheet',
      'PCB Blanks exports factory-drilled templates and checks both sides before generating a matching CNC isolation job',
      'Draw for AI lets you mark PCB placement changes and enclosure surfaces, then attach your drawing to a copilot request',
    ] },
    { v: '2026.11.27', date: '2026-11-27', items: [
      'PCB 3D view adds X-ray, exploded layers, and an adjustable cross-section with individual layer visibility',
      'Advanced Route shows progress and completed connections, and tries the built-in router on nets it could not finish',
      'The Windows app includes Advanced Route, runs it in one click, and checks track and via sizes against the selected board rules before adding copper',
      'Advanced Route passes the no-via-in-pad rule to the router and lets you apply a flagged preview for manual repair',
      'Advanced Route on Windows previews routes from a local KiCadRoutingTools installation, including a differential-pair mode',
      'Bring-up checklists highlight probe locations, log voltages by board revision, and compare results side by side. Bench Voice can read steps and log dictated readings.',
      'Bench tools adds a phone assembly guide with a camera overlay, PCB photo import with connection review, and spoken answers from the open project',
    ] },
    { v: '2026.11.26', date: '2026-11-26', items: [
      'pcbgo.site connects to the running local model through the Windows app',
      'Local AI shows the running context size and offers a restart after context changes',
      'Quick place keeps routing space on the roomier side when a module needs tight corner placement on the other side',
      'Quick place budgets routing space separately for each side, so parts can spread underneath a large module',
      'Quick place leaves wider channels between footprints when the board has room for routing',
      'Quick place prefers open space between pads on the opposite side of the board, including under modules',
    ] },
    { v: '2026.11.25', date: '2026-11-25', items: [
      'Add Components accepts an exact My Library key when the AI puts it in the footprint field',
      'Quick place tries tighter two-sided layouts before making the smallest board increase it finds',
      'Select an overlapping part by its active copper side, or Alt-click to pick the other side',
      'Drag a board outline edge to resize it with a snapped preview',
      'The AI can place, route and check a new PCB in one call, and skips repeating identical design snapshots',
      'New PCBs use the EasyEDA Pro preset for routing and design rule checks',
      'The AI starts new PCB layouts with Quick place before adjusting individual footprints',
      'PCB text, board names and board codes can rotate with buttons in their properties',
      'Quick place can overlap surface-mount parts on opposite sides. It enlarges a board that is too small and keeps the prior layout if placement fails',
      'Component adding repairs stray package labels when the exact library part is known and fixes one-pin generic battery headers',
      'Part lookup and component errors give the AI ready-to-copy JSON for adding parts',
      'Local AI reuses exact parts it already looked up, reports all component errors together, and skips identical failed retries',
      'Chat shows the model’s generation speed in tokens per second as it responds',
      'Quick place keeps footprints from stacking in the board view and lists parts that need more room',
      'Update from schematic automatically places new parts inside the PCB outline, using the bottom side for suitable parts when the top is full. Optimize is paused for now',
      'Connect to Codex from Settings to use CircuitPilot’s design tools in a Codex chat',
      'Local AI can add standard pin headers with named pins and saved library parts from their footprint IDs',
      '💭 Reasoning menu next to the model for local models (Local AI, Ollama, LM Studio, Colab): Auto, Off, Low, Medium or High thinking before each answer',
      '⬆ Update button in the top bar (Windows app): checks for a new version; it lights up when one is out',
      'Quick place keeps parts apart: free board area first (nothing on either side), bottom parts go under top parts only when the board is full, and a part that does not fit goes where it overlaps the least; about 3× faster on full boards',
      '✨ Optimize: clicking the button runs it (the menu has the variants); says so when every net already routes',
      'The AI updates an existing PCB from the schematic (update_pcb_from_schematic, also for local / compact models) instead of making a new board; generate_pcb only starts over with start_over',
      'pcbgo.site: Run a model on this PC — the website uses CircuitPilot’s engine on your PC (start CircuitPilot.exe once): download models, choose their folder, graphics cards and llama.cpp settings from the website, and the copilot there runs on your own computer',
      'Changing the board width / height keeps your tracks and vias (and the outline shape); what no longer fits is listed instead of deleted',
      'Closing the CircuitPilot window ends the app: nothing stays in the background, and the local model server it started stops too (even if the app is killed)',
      'App updates (Windows app): when a new version is released, CircuitPilot asks you — Download update → Install and restart (checked with SHA-256; your projects and settings stay). What’s new → ⬆ Check for updates',
      'Local AI: every NVIDIA card is found — cards in compute-only (TCC) mode such as a Tesla V100 are listed with the reason, and “Get the NVIDIA CUDA engine” (750 MB, once) runs the model on all of them (GPU split works across both)',
      'Quick place keeps every part inside the board outline: when the top side is full, SMD parts go to the bottom (through-hole parts and connectors stay on top); a board too small for all parts gets overlaps inside the outline (listed), never parts outside it. A new quick place on a bigger board brings them back to the top',
      'When the AI stops (it repeated a call 4 times, 40 steps, an error or Stop): ▶ Continue button — or type "continue"',
      'Follow-up questions: the start of the prompt stays the same for the whole chat, so llama.cpp / Maya re-read only the new question (measured with Inkling-2-Mini on Maya: 2 s instead of 48 s)',
      'Chat: copy any text — select it and right-click → Copy (or Ctrl+C), or use the ⧉ Copy buttons on answers and on tool calls (input and full result)',
    ] },
    { v: '2026.11.24', date: '2026-11-24', items: [
      'Windows app → Connect AI → Run a model on this PC: pcbgo-v1, Qwen3.6-35B-A3B, Qwen3.8-27B, Gemma-4-31B, Inkling-2-Mini (Maya engine), any GGUF from Hugging Face (search in the app) or a .gguf on your PC (Browse); processor or graphics card(s) with GPU split, context, KV cache type, flash attention, threads, batch and any llama-server option; your own llama-server.exe (e.g. CUDA) or an external engine command',
      'Use your own API: a model server on any local port (e.g. http://127.0.0.1:8899) works in the Windows app without --allow-ports',
      'Windows app: Connect AI → Run pcbgo-v1 on this PC — download our design AI once (2.8 GB) and it runs offline on your graphics card (NVIDIA, AMD, Intel) or processor',
      'Small models: a part number you ask about is looked up in the parts database first (no answers from memory), and a tool call that fails the same way 4 times stops the run instead of looping',
      'add_components: a value code or reference in lcsc (C104, C1) no longer blocks a resistor / capacitor — the built-in part is added and the model is told why',
      'CircuitPilot PCB Bench: AI models design and repair boards with CircuitPilot’s tools; schematic, placement, routing, DRC and behaviour are scored (see the README leaderboard)',
      'Compact tools for small local models (Settings): 30 core tools and a short prompt, so 2–8B models on Ollama or Colab can design boards',
      'CircuitPilot-4B: a small model being fine-tuned to use the tools (training data from the real engine, free Colab notebook)',
      'pcbgo-v1: our own small AI, free on your Google Colab — Connect AI → Run pcbgo-v1 on Colab, press Run all, and Colab sends you back connected',
      'DRC checks JLCPCB solder-mask limits (mask web between pads, mask opening to tracks; black / white mask), new rules: solder-mask opening, mask colour, copper weight'] },
    { v: '2026.11.23', date: '2026-11-23', items: [
      'Board code + revision printed on every PCB (e.g. CP-K7Q2M R2): search it in Projects to find the schematic a board was made from',
      'Welcome tour, this What\'s new list and 💬 Feedback straight to the developer',
      'Enclosure: Closed ↔ Apart slider (lid lifts, then the board comes out) and Spin (on by default)',
      'Export → All projects (.zip of .json) backs up every design at once; Projects → Import takes that zip back (you tick which ones)',
      'Design rules per PCB (a 2-layer electrode PCB next to a 4-layer main board); DRC "As EasyEDA Pro checks"',
      'Merge the PCB of another project next to this one with a break-off tab: one board to order',
      'Safer data: GitHub save keeps files you add to a design folder; several projects deleted within seconds are blocked; Projects says when projects vanished',
      'Tracks keep stable ids; pour-split warnings; free-area placement avoids tracks; dangling vias removed after a reroute',
      'Lock a project (▤ Projects → 🔒): no edits, renaming or delete until you unlock it',
      '3D view: real-looking parts without a library model — chip R / C with tinned ends, ICs with leads, QFN, USB-C, XIAO module, headers'] },
    { v: '2026.11.19', date: '2026-11-19', items: [
      'Import KiCad projects (KiCad 6–9): parts with real footprints, nets, tracks, zones, up to 4 copper layers',
      '4-layer boards: inner GND / power planes or signal layers, JLCPCB 4-layer rules',
      'EasyEDA Pro: design-rules file in the export (JLCPCB minimums), only the open PCB with its sheets'] },
    { v: '2026.11.18', date: '2026-11-18', items: [
      'Free line tool (D) on any layer: copper, silkscreen, mask',
      'Projects list sorted by name, created or last modified; no repeated designs after syncs',
      'GitHub and Google Drive keep a project list (name, created, modified): Sync uploads / downloads only what changed'] },
    { v: '2026.11.17', date: '2026-11-17', items: [
      'Several PCBs in one project, like schematic sheets: each sheet chooses its PCB',
      'Enclosures for boards joined by break-off tabs: each board placed on its own; hardware library (screws, inserts) and assembly-step drawings'] },
    { v: '2026.11.16', date: '2026-11-16', items: [
      'Free CircuitPilot AI: sign in with GitHub, no API key needed (daily limit per person)',
      'Firmware pin header (design_pins.h) made from the schematic'] },
    { v: '2026.11.14', date: '2026-11-14', items: ['Save designs to your own GitHub repository (one folder per design, EasyEDA import zip included)', 'Windows app and install guide'] },
    { v: '2026.10.30', date: '2026-10-30', items: ['Tutorial and user guide (📖 Guide)', 'Desktop CNC milling (CNC 3018 / GRBL): isolation G-code, drill files, milled-board 3D'] },
    { v: '2026.10.28', date: '2026-10-28', items: ['Sign in with Google: projects and My Library in your Google Drive, on any PC', 'Enclosures ready for JLC3DP / JLCCNC, gold PCB electrodes'] },
    { v: '2026.10.27', date: '2026-10-27', items: ['Upload to JLCPCB with a live price, like EasyEDA', 'Net names on tracks and pads; enclosure dimensions and 📏 measure'] },
    { v: '2026.10.24', date: '2026-10-24', items: ['EasyEDA export that opens clean in EasyEDA (pours, footprints, rules)', 'JLCPCB clearance and hole rules, AI-placed tracks and vias'] },
    { v: '2026.10.22', date: '2026-10-22', items: ['1.6 million LCSC / JLCPCB parts plus KiCad, SparkFun and Digi-Key libraries in one search', 'Claude Desktop (MCP) in one command'] },
    { v: '2026.10.12', date: '2026-10-12', items: ['Any AI provider: your own URL and key (Gemini, Claude, OpenAI, Ollama, OpenRouter …)'] },
    { v: '2026.10.10', date: '2026-10-10', items: ['Web version at pcbgo.site', 'One-click order at JLCPCB and JLC3DP', '35 enclosure templates (wrist, chest, body-worn, boxes)', 'Autorouter with rip-up and reroute'] },
    { v: '2026.10.09', date: '2026-10-09', items: ['First release: AI copilot for schematic and PCB, component database, PCB editor with copper pours, 3D view, light and dark themes'] },
  ];
  const VERSION = CHANGELOG[0].v;

  // ---------- the welcome dialog ----------
  let el = null, afterClose = [], demo = null;
  function build() {
    el = document.createElement('div'); el.id = 'welModal'; el.className = 'modal hidden';
    el.innerHTML = `<div class="dlg wel-dlg">
      <div class="wel-3d"><div class="wel-stage" id="welStage"><div class="wel-load muted small">Loading the 3D model…</div></div>
        <div class="wel-ctl"><small>Closed</small><input type="range" id="welT" min="0" max="100" value="0" title="Drag to take the ECG node apart"><small>Apart</small></div>
        <div class="wel-film hidden" id="welFilm"></div>
        <div class="wel-cap muted small" id="welCap">A chest ECG node made in CircuitPilot (XIAO nRF52840, ECG front end, gold skin electrodes): schematic → PCB → enclosure, all in one project. Drag to turn it.</div>
        <div class="seg wel-media" id="welMedia"><button data-m="pcb" class="on" title="The 3D model of a board made in CircuitPilot">PCB design</button><button data-m="chip" title="A short film: a chip from one sentence, with ChipPilot">▶ Chip design</button></div></div>
      <div class="wel-side">
        <div class="wel-prod" id="welProd"><button data-p="board" class="on"><b>▦ CircuitPilot</b><span>Design a circuit board</span></button><button data-p="chip"><b>▣ ChipPilot</b><span>Design a chip</span></button></div>
        <div class="row-h"><h2 id="welTitle">Welcome to CircuitPilot</h2><button id="welClose" title="Close">✕</button></div>
        <div id="welChip" class="hidden">
          <p class="small" style="margin:4px 0 8px">Describe a chip and the assistant writes it, simulates it and builds the layout on this PC with free chip tools. Experimental.</p>
          <div class="wel-body small"><ul style="margin:0 0 8px;padding-left:18px;line-height:1.6">
            <li><b>Digital:</b> Verilog to a GDS layout, with simulation, timing, power and the layout checks (DRC, LVS).</li>
            <li><b>Analog:</b> a SPICE netlist simulated with the foundry models of the process you choose (SkyWater 130 nm, GlobalFoundries 180 nm, IHP 130 nm or your own), sized by the assistant until your targets pass, then drawn as a block (GDS and LEF) and checked.</li>
            <li><b>Ready starting points:</b> ECG amplifier, receiver amplifier, envelope detector, comparator.</li>
            <li><b>Full chip:</b> your logic with the analog blocks inside, IO pads, bond pads and seal ring.</li>
          </ul><div class="muted">The film on the left shows a complete chip, an ECG amplifier, a converter and a serial transmitter, made from three requests. ChipPilot needs the CircuitPilot app on a Windows PC for simulating and building; one click installs the tools.</div></div>
          <div class="row wel-act"><button id="welChipOpen" class="primary">▣ Open ChipPilot</button><button id="welChipSkip">Close</button></div>
        </div>
        <div id="welBoard">
        <p class="small" style="margin:4px 0 8px">Describe a circuit and the AI copilot picks real parts, draws the schematic, lays out and routes the PCB, designs the enclosure and orders it from JLCPCB — you can edit everything by hand.</p>
        <div class="seg wel-tabs"><button data-t="start" class="on">Get started</button><button data-t="why">Why CircuitPilot</button><button data-t="new">What's new <span class="badge basic">v${VERSION}</span></button></div>
        <div id="welBody" class="wel-body"></div>
        <div class="row wel-act"><button id="welTour" class="primary">▶ Take the tour (1 min)</button><button id="welSkip">Skip</button><button id="welFb" title="Ideas, bugs, questions">💬 Feedback</button><a class="wel-gh" href="https://github.com/Abdelhayali/CircuitPilot" target="_blank" rel="noopener" title="Source code, releases, Windows app and issues on GitHub"><svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg> GitHub</a></div>
      </div></div></div>`;
    document.body.appendChild(el);
    el.querySelector('.wel-tabs').onclick = e => { const b = e.target.closest('button[data-t]'); if (b) tab(b.dataset.t); };
    $('#welClose').onclick = $('#welSkip').onclick = () => close();
    $('#welTour').onclick = () => { close(true); tour(); };
    $('#welFb').onclick = () => { feedback(); };
    $('#welMedia').onclick = e => { const b = e.target.closest('button[data-m]'); if (b) media(b.dataset.m); };
    $('#welProd').onclick = e => { const b = e.target.closest('button[data-p]'); if (b) product(b.dataset.p); };
    $('#welChipSkip').onclick = () => close();
    $('#welChipOpen').onclick = () => { close(); if (typeof Pilots !== 'undefined') { try { Pilots.open('chip'); } catch (e) { } } };
    $('#welT').oninput = e => { if (demo) { demo.manual = performance.now(); demo.t = +e.target.value / 100; } };
  }
  // the announcement of the newest tool: a short film, loaded from the website only when Play is pressed
  const VIDEO = { src: 'https://pcbgo.site/docs/media/chippilot-ecg-uart.mp4', poster: 'https://pcbgo.site/docs/media/chippilot-ecg-uart.jpg',
    title: 'ChipPilot film: an ECG-to-UART chip from three requests', text: 'An ECG amplifier and a ramp converter are asked for, simulated with the foundry models, sized and laid out (DRC, LVS); then the whole chip: Verilog for a counter and a UART, the block diagram, the testbench, and the finished 1.76 mm chip with pads and seal ring. In this film the assistant’s answers were prepared and waiting is shown faster; the simulations, layouts, checks and the chip build are real. 🧭 Tools → ChipPilot.' };
  function videoHtml() {
    return `<div class="wel-ver cur" style="margin-bottom:10px"><b>${esc(VIDEO.title)}</b> <button class="small" onclick="Welcome.media && Welcome.media('chip')">▶ Watch the film</button><div class="small muted" style="margin-top:4px">${esc(VIDEO.text)}</div></div>`;
  }
  // the left side: the 3D model of a board (default) or the film of a chip being made
  const CAP_PCB = 'A chest ECG node made in CircuitPilot (XIAO nRF52840, ECG front end, gold skin electrodes): schematic → PCB → enclosure, all in one project. Drag to turn it.';
  // the two products: the board designer (default) or the chip designer, which shows its film
  function product(p) {
    if (!el) return;
    const chip = p === 'chip';
    el.querySelectorAll('#welProd button').forEach(b => b.classList.toggle('on', b.dataset.p === p));
    $('#welChip').classList.toggle('hidden', !chip); $('#welBoard').classList.toggle('hidden', chip);
    $('#welTitle').textContent = chip ? 'ChipPilot: from a sentence to a chip' : 'Welcome to CircuitPilot';
    media(chip ? 'chip' : 'pcb');
  }
  function media(m) {
    if (!el) return;
    const chip = m === 'chip', film = $('#welFilm');
    el.querySelectorAll('#welMedia button').forEach(b => b.classList.toggle('on', b.dataset.m === m));
    $('#welStage').classList.toggle('hidden', chip); el.querySelector('.wel-ctl').classList.toggle('hidden', chip); film.classList.toggle('hidden', !chip);
    if (chip) {
      if (!film.firstChild) film.innerHTML = `<video controls playsinline preload="metadata" poster="${esc(VIDEO.poster)}" src="${esc(VIDEO.src)}"></video>`;
      const v = film.querySelector('video'); try { const p = v.play(); if (p && p.catch) p.catch(() => { }); } catch (e) { }
      $('#welCap').textContent = 'ChipPilot: a chip that reads a heart signal and sends it over a serial line. Two analog blocks and the logic are asked for in plain words, simulated, laid out and built into a full chip with pads and seal ring. Waiting is shown faster. 🧭 Tools → ChipPilot.';
    } else {
      const v = film.querySelector('video'); if (v) v.pause();
      $('#welCap').textContent = CAP_PCB;
    }
  }
  function tab(t) {
    el.querySelectorAll('.wel-tabs button').forEach(b => b.classList.toggle('on', b.dataset.t === t));
    const seen = store.get('cp.seenVersion');
    $('#welBody').innerHTML = t === 'why' ? whyHtml() : t === 'new'
      ? '<div style="text-align:right;margin-bottom:6px"><button class="small" onclick="window.CPUpdate && CPUpdate.check()">⬆ Check for updates</button></div>' + videoHtml() + CHANGELOG.map((c, i) => `<div class="wel-ver${i === 0 ? ' cur' : ''}"><b>v${esc(c.v)}</b> <span class="muted small">${esc(c.date)}</span>${i === 0 ? ' <span class="badge basic">latest</span>' : seen && c.v > seen ? ' <span class="badge basic">new for you</span>' : ''}<ul>${c.items.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>`).join('')
      : `<ol class="wel-steps">
          <li><b>Connect an AI</b> — CircuitPilot's free AI (sign in with GitHub, no key) or your own key: Gemini, Claude, OpenAI, Ollama …</li>
          <li><b>New project</b>, then tell the copilot what to build, e.g. <i>“ESP32-C3 with USB-C, LiPo charger and a status LED”</i></li>
          <li><b>PCB</b>: Generate PCB places and routes the board; check it with DRC (JLCPCB rules built in)</li>
          <li><b>Enclosure</b>: a 3D case around the board, from a template or the AI</li>
          <li><b>Order</b> the board at JLCPCB and the case at JLC3DP — or export Gerbers, EasyEDA, KiCad-style files</li>
          <li><b>Save</b>: projects stay in this browser; save them to your GitHub (⌥ GitHub) to have them on every PC</li></ol>
         <p class="muted small">You can open this again any time with 🎬 What's new, and the full guide with 📖 Guide.</p>`;
  }
  // "Why not just ChatGPT / Claude / Gemini?" — token estimate for one PCB. The per-read numbers are measured
  // (docs/paper/bench/tokstats.json: largest design 29.5k tokens as raw JSON, 1.9k through get_pcb_layout; the tool list
  // 17.4k once). The totals are an estimate for a ~30-part 2-layer board with 10 look-and-fix rounds:
  //   with CircuitPilot: 17.4k tool list + 10 x 1.9k board reads + ~20k part lookups and edits     = ~57k
  //   chat AI alone:     10 x 29.5k full design re-reads + ~30k writing coordinates / tracks
  //                      + ~50k writing Gerber, drill and BOM files as text                        = ~375k
  function whyHtml() {
    const bars = (rows, max) => rows.map(([label, v, c, note]) => `<div style="display:flex;align-items:center;gap:8px;margin:5px 0">
        <div style="width:150px;flex:none" class="small">${label}</div>
        <div style="flex:1;background:var(--panel2);border-radius:4px;height:20px;position:relative">
          <div style="width:${Math.max(2, v / max * 100).toFixed(1)}%;height:100%;border-radius:4px;background:${c}"></div></div>
        <div style="width:64px;flex:none;text-align:right" class="small"><b>${note}</b></div></div>`).join('');
    return `<h3 style="margin:2px 0 4px">Why not just ChatGPT, Claude or Gemini?</h3>
      <p class="small" style="margin:0 0 6px">A chat AI on its own can only write text: it has to keep the whole board in its head, compute every
        coordinate and track itself, and cannot check its work. CircuitPilot gives the same AI real PCB tools, so it spends far fewer tokens and gets a board that is checked.</p>
      <div class="small" style="margin:8px 0 2px"><b>Tokens for one PCB</b> <span class="muted">(estimate, ~30 parts, 2 layers)</span></div>
      ${bars([['AI + CircuitPilot', 57, 'var(--good)', '≈ 60k'], ['AI alone (chat only)', 375, 'var(--bad)', '≈ 380k']], 375)}
      <div class="small" style="margin:10px 0 2px"><b>Tokens to read the board once</b> <span class="muted">(measured, largest test design)</span></div>
      ${bars([['get_pcb_layout', 1.9, 'var(--good)', '1.9k'], ['Whole design as text', 29.5, 'var(--bad)', '29.5k']], 29.5)}
      <p class="muted small" style="margin:4px 0 8px">About 6× fewer tokens per board, 15× fewer each time the AI looks at it. The estimate assumes 10 look-and-fix rounds; real numbers depend on the board and the AI.</p>
      <ul class="wel-steps" style="padding-left:18px">
        <li><b>Fast PCB engine</b>: placement, autorouter, copper pours, DRC and ERC run in the app, not in the AI's reasoning</li>
        <li><b>Real parts</b>: JLCPCB / LCSC footprints, pinouts, live stock and price — no invented part numbers</li>
        <li><b>Checked results</b>: every change is checked against JLCPCB rules, and the AI sees the problems with a ready fix</li>
        <li><b>Files you can order</b>: Gerbers, drill, BOM, pick-and-place, EasyEDA, KiCad-style files and the 3D-printed enclosure</li>
        <li><b>Any AI</b>: the same tools work with Claude, Gemini, OpenAI or a local model</li></ul>`;
  }
  function open(t = 'start', title) {
    if (!el) build();
    $('#welTitle').textContent = title || (t === 'new' ? 'What\'s new in CircuitPilot' : 'Welcome to CircuitPilot');
    product('board'); $('#welTitle').textContent = title || (t === 'new' ? 'What\'s new in CircuitPilot' : 'Welcome to CircuitPilot');
    tab(t); el.classList.remove('hidden'); startDemo();
  }
  function close(toTour) {
    try { const v = el && el.querySelector('#welFilm video'); if (v) v.pause(); } catch (e) { }
    if (!el || el.classList.contains('hidden')) return;
    el.classList.add('hidden'); stopDemo();
    store.set('cp.welcome', '1'); store.set('cp.seenVersion', VERSION);
    if (!toTour) runAfter();
  }
  const runAfter = () => { const f = afterClose; afterClose = []; for (const fn of f) try { fn(); } catch (e) { } };
  const busy = () => !!(el && !el.classList.contains('hidden')) || !!tourEl;
  // the web version (pcbgo.site) opens the welcome on every visit; the desktop app on the first visit. A newer version than
  // this browser has seen opens on What's new. Then `after` (the AI chooser)
  const web = () => document.body.classList.contains('static-web') || /(^|\.)pcbgo\.site$/i.test(location.hostname);
  // the website's first question: two big buttons, a circuit board or a chip
  function pick() {
    if (document.querySelector('#welPick')) return;
    const d = document.createElement('div'); d.id = 'welPick'; d.className = 'modal';
    d.innerHTML = `<div class="dlg wel-pick"><h2>What would you like to design?</h2>
      <div class="wel-pick-row">
        <button data-p="board"><span class="wel-pick-ic">▦</span><b>CircuitPilot</b><span>Circuit boards: schematic, PCB, enclosure, ordering</span></button>
        <button data-p="chip"><span class="wel-pick-ic">▣</span><b>ChipPilot <em>beta</em></b><span>Chips: analog blocks, Verilog, full chip layout</span></button>
      </div></div>`;
    document.body.appendChild(d);
    d.onclick = e => {
      const b = e.target.closest('button[data-p]'); if (!b) return;
      d.remove();
      const chip = b.dataset.p === 'chip', fresh = store.get('cp.seenVersion') !== VERSION;
      open(!chip && fresh && store.get('cp.welcome') ? 'new' : 'start');
      if (chip) product('chip');
    };
  }
  function start(after) {
    if (after) afterClose.push(after);
    if (busy()) return;
    const fresh = store.get('cp.seenVersion') !== VERSION;
    if (web()) pick();
    else if (!store.get('cp.welcome')) open('start');
    else if (store.get('cp.seenVersion') !== VERSION) open('new');
    else runAfter();
  }

  // ---------- 3D demo: the chest ECG node turning, coming apart and closing again ----------
  async function startDemo() {
    if (demo) { demo.run = true; demo.loop(); return; }
    const stage = $('#welStage');
    try {
      const T = await loadThree(), data = await (await fetch('data/demo-ecg.json?v=' + VERSION)).json();
      if (!el || el.classList.contains('hidden')) return;
      stage.innerHTML = '';
      const r = new T.WebGLRenderer({ antialias: true, alpha: true }); r.setPixelRatio(Math.min(2, window.devicePixelRatio || 1)); stage.appendChild(r.domElement);
      const scene = new T.Scene(), cam = new T.PerspectiveCamera(30, 1, 1, 2000); cam.up.set(0, 0, 1);
      scene.add(new T.HemisphereLight(0xffffff, 0x334455, 0.8));
      const d1 = new T.DirectionalLight(0xffffff, 0.8); d1.position.set(80, -120, 200); scene.add(d1);
      const d2 = new T.DirectionalLight(0xffffff, 0.35); d2.position.set(-150, 100, 80); scene.add(d2);
      const root = new T.Group(); scene.add(root);
      const lids = [], boards = [], all = [];
      for (const p of data.parts) {
        const raw = Uint8Array.from(atob(p.pos), c => c.charCodeAt(0)), q = new Int16Array(raw.buffer), f = new Float32Array(q.length); for (let i = 0; i < q.length; i++) f[i] = q[i] * data.q;
        const g = new T.BufferGeometry(); g.setAttribute('position', new T.BufferAttribute(f, 3)); g.computeVertexNormals();
        let col; try { col = new T.Color(p.color || (p.kind === 'print' ? '#5b6370' : '#888')); } catch (e) { col = new T.Color('#888'); }
        const m = new T.Mesh(g, new T.MeshStandardMaterial({ color: col, roughness: p.color === 'gold' || p.color === 'silver' ? 0.35 : 0.65, metalness: p.color === 'gold' || p.color === 'silver' ? 0.6 : 0.05, side: T.DoubleSide }));
        m.userData = p; root.add(m); all.push(m);
        if (p.explode) lids.push(m); else if (/^board|battery|header/i.test(p.name) || p.kind === 'board') boards.push(m);   // rides out with the board
      }
      // the PCB: board slab with its holes and a box per part (as the Enclosure view draws it)
      const P = data.pcb, pg = new T.Group();
      const sh = new T.Shape(P.outline.map(q => new T.Vector2(q[0], q[1]))); for (const h of P.holes) { const pa = new T.Path(); pa.absarc(h[0], h[1], h[2] / 2, 0, Math.PI * 2, true); sh.holes.push(pa); }
      const slab = new T.Mesh(new T.ExtrudeGeometry(sh, { depth: P.t, bevelEnabled: false }), new T.MeshStandardMaterial({ color: 0x1f7a3a, roughness: 0.8 })); slab.position.z = P.z; pg.add(slab);
      const COL = { ic: 0x2b2b2b, connector: 0xc9c9c9, resistor: 0x2a6cc0, capacitor: 0xb08850, led: 0x37d67a, battery: 0x222222 };
      for (const [x0, y0, x1, y1, h, bot, type, plug] of P.parts) {
        const b = new T.Mesh(new T.BoxGeometry(Math.max(0.6, x1 - x0) * 0.92, Math.max(0.6, y1 - y0) * 0.92, h), new T.MeshStandardMaterial({ color: plug ? 0xd8d8d8 : COL[type] ?? 0x3a3a3a, roughness: 0.5, metalness: plug ? 0.6 : 0.1 }));
        b.position.set((x0 + x1) / 2, (y0 + y1) / 2, bot ? P.z - h / 2 : P.z + P.t + h / 2); pg.add(b);
      }
      pg.position.set(-P.origin[0], -P.origin[1], -P.origin[2]); root.add(pg); boards.push(pg);
      for (const m of boards) m.userData.z0 = m.position.z;
      // camera on the model's bounding box
      const box = new T.Box3().setFromObject(root), c = box.getCenter(new T.Vector3()), size = box.getSize(new T.Vector3()).length();
      const o = { th: -0.9, ph: 1.05, r: size * 1.55 };
      const fit = () => { const w = Math.round(stage.clientWidth) || 400, h = Math.round(stage.clientHeight) || 300; r.setSize(w, h, false);   // false: the canvas never sizes the stage (no grow loop)
        cam.aspect = w / h; cam.updateProjectionMatrix(); o.r = size * 2.4 / Math.min(1, cam.aspect); };
      fit(); new ResizeObserver(fit).observe(stage);
      // drag to turn
      let drag = null; r.domElement.addEventListener('pointerdown', e => { drag = { x: e.clientX, y: e.clientY }; demo.manual = performance.now(); r.domElement.setPointerCapture(e.pointerId); });
      r.domElement.addEventListener('pointermove', e => { if (!drag) return; o.th -= (e.clientX - drag.x) * 0.01; o.ph = Math.max(0.15, Math.min(Math.PI - 0.15, o.ph - (e.clientY - drag.y) * 0.01)); drag = { x: e.clientX, y: e.clientY }; demo.manual = performance.now(); });
      r.domElement.addEventListener('pointerup', () => { drag = null; });
      const ease = x => { x = Math.max(0, Math.min(1, x)); return x * x * (3 - 2 * x); };
      let last = 0, clock = 0;
      demo = { run: true, t: 0, manual: 0, loop: null };
      demo.loop = now => {
        if (!demo.run) return;
        requestAnimationFrame(demo.loop);
        if (!now || document.hidden) { last = 0; return; }
        const dt = last ? Math.min(0.05, (now - last) / 1000) : 0; last = now;
        const idle = now - demo.manual > 6000;
        if (!drag) o.th += dt * 0.35;
        // on its own: closed 2 s → opens over 2.5 s → apart 2 s → closes over 2.5 s
        if (idle) { clock = (clock + dt) % 9; const k = clock < 2 ? 0 : clock < 4.5 ? (clock - 2) / 2.5 : clock < 6.5 ? 1 : 1 - (clock - 6.5) / 2.5; demo.t = k; const s = $('#welT'); if (s) s.value = Math.round(k * 100); }
        const tl = ease(demo.t / 0.6), tb = ease((demo.t - 0.35) / 0.65);
        for (const m of boards) m.position.z = m.userData.z0 + 10 * tb;
        for (const m of lids) { const e = m.userData.explode, up = e[2] > 0; m.position.set(e[0] * tl, e[1] * tl, e[2] * tl + (up ? 10 * tb + 4 * tl : 0)); }   // lids up over the board, skin-side parts (adhesive) down
        cam.position.set(c.x + o.r * Math.sin(o.ph) * Math.cos(o.th), c.y + o.r * Math.sin(o.ph) * Math.sin(o.th), c.z + 8 + o.r * Math.cos(o.ph));
        cam.lookAt(c.x, c.y, c.z + 9); r.render(scene, cam);
      };
      demo.loop();
    } catch (e) { stage.innerHTML = `<div class="wel-load muted small">The 3D demo needs an internet connection (${esc(e.message)})</div>`; }
  }
  function stopDemo() { if (demo) demo.run = false; }
  let three = null;
  function loadThree() {
    if (window.THREE) return Promise.resolve(window.THREE);
    return three || (three = new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js'; s.onload = () => res(window.THREE); s.onerror = () => rej(new Error('three.js did not load')); document.head.appendChild(s); }));
  }

  // ---------- guided tour: a spotlight on each part of the app, Next / Back / Skip ----------
  const STEPS = [
    { sel: '#btnNew', title: 'Start a project', text: 'Create a new design here. ▤ Projects opens your designs and imports KiCad, EasyEDA and CircuitPilot files.' },
    { sel: ['#modelSel', '#btnConnect'], title: 'Connect the AI', text: 'Choose the model the copilot uses: CircuitPilot\'s free AI (sign in with GitHub, no key) or your own key — Gemini, Claude, OpenAI, Ollama and more.' },
    { sel: '#prompt', title: 'Ask the copilot', text: 'Describe what to build, e.g. “nRF52840 wearable with a LiPo charger, IMU and ECG front end”. It picks real parts, draws the schematic and the PCB. Attach photos or datasheets with 📎.' },
    { sel: '#partSearch', title: 'Add parts yourself', text: 'Search 1.6 million LCSC / JLCPCB parts plus the KiCad, SparkFun and Digi-Key libraries, then drop them on the schematic and wire pin to pin.' },
    { sel: '.tab[data-view="sch"]', title: 'One project, four views', text: 'Schematic → PCB → Enclosure → Documentation. Every view works on the same design, so a change in one shows in the others.' },
    { sel: '#btnGen', view: 'pcb', title: 'Make the PCB', text: 'Generate PCB places and routes the board. Route, Optimize, DRC and Rules (JLCPCB presets, 2 or 4 layers) are beside it.' },
    { sel: '#btnOrderPcb', view: 'pcb', title: 'Order it', text: 'DRC check, Gerbers with the board code printed on the PCB, and a live JLCPCB price. Export ▾ has Gerbers, EasyEDA, BOM, CPL and more.' },
    { sel: '.tab[data-view="enc"]', title: 'A case around it', text: 'The Enclosure view builds a 3D-printable case around the board — templates or the AI — with an explode slider and STL / STEP files for JLC3DP.' },
    { sel: '#btnSave', view: 'sch', title: 'Saving', text: 'Projects are saved as you work (Ctrl+S to save now). They live in this browser unless you sign in.' },
    { sel: '#ghBtn', title: 'Your projects on every PC', text: 'Use ⌥ GitHub to keep each design in your own repository: Load all designs and Sync bring them to any PC.' },
    { sel: '#btnFeedback', title: 'Tell us what to improve', text: 'Ideas, bugs or questions go straight to the developer. 🎬 What\'s new opens the welcome, this tour and every update again.' },
  ];
  let tourEl = null, tourI = 0, tourView = null, S = STEPS, tourDone = null;        // S: the steps of the tour that runs (a tool may bring its own)
  const visibleEl = sel => { for (const s of [].concat(sel)) { const e = $(s); if (e && e.getClientRects().length && e.offsetParent !== null) return e; } return null; };
  // steps: [{ sel, title, text, before() }] for the tour of a tool (default: the tour of the app); done() runs when it ends
  function tour(steps, done) {
    if (tourEl) return;
    S = Array.isArray(steps) && steps.length ? steps : STEPS; tourDone = S === STEPS ? null : done || null;
    tourView = document.querySelector('.tab.active') ? document.querySelector('.tab.active').dataset.view : null;
    tourEl = document.createElement('div'); tourEl.className = 'tour';
    tourEl.innerHTML = '<div class="tour-hole"></div><div class="tour-card"><div class="tour-n muted small"></div><b class="tour-t"></b><p class="tour-x small"></p><div class="row"><button class="tour-back">Back</button><button class="tour-next primary">Next</button><span style="flex:1"></span><button class="tour-skip">Skip tour</button></div></div>';
    document.body.appendChild(tourEl);
    tourEl.querySelector('.tour-next').onclick = () => go(tourI + 1, 1);
    tourEl.querySelector('.tour-back').onclick = () => go(tourI - 1, -1);
    tourEl.querySelector('.tour-skip').onclick = endTour;
    window.addEventListener('resize', place); document.addEventListener('keydown', tourKey);
    go(0, 1);
  }
  function tourKey(e) { if (!tourEl) return; if (e.key === 'Escape') endTour(); else if (e.key === 'ArrowRight') go(tourI + 1, 1); else if (e.key === 'ArrowLeft') go(tourI - 1, -1); }
  function go(i, dir) {
    if (i >= S.length) return endTour();
    if (i < 0) i = 0;
    const s = S[i]; if (s.view && typeof App !== 'undefined' && App.showView) App.showView(s.view);
    if (s.before) { try { s.before(); } catch (e) { } }
    tourI = i;
    setTimeout(() => {
      if (!tourEl) return;
      const el = visibleEl(s.sel); if (!el) { if (i + dir >= 0 && i + dir <= S.length) return go(i + dir, dir); }
      if (el && S !== STEPS && el.scrollIntoView) el.scrollIntoView({ block: 'center' });
      tourEl.querySelector('.tour-n').textContent = (i + 1) + ' / ' + S.length;
      tourEl.querySelector('.tour-t').textContent = s.title; tourEl.querySelector('.tour-x').textContent = s.text;
      tourEl.querySelector('.tour-back').disabled = i === 0;
      tourEl.querySelector('.tour-next').textContent = i === S.length - 1 ? 'Done' : 'Next';
      place();
    }, s.view || s.before ? 250 : 0);
  }
  function place() {
    if (!tourEl) return;
    const t = visibleEl(S[tourI].sel), hole = tourEl.querySelector('.tour-hole'), card = tourEl.querySelector('.tour-card');
    const R = t ? t.getBoundingClientRect() : { left: innerWidth / 2 - 60, top: innerHeight / 2 - 20, width: 120, height: 40 }, pad = 6;
    Object.assign(hole.style, { left: R.left - pad + 'px', top: R.top - pad + 'px', width: R.width + 2 * pad + 'px', height: R.height + 2 * pad + 'px' });
    const cw = Math.min(340, innerWidth - 24), below = R.top + R.height + 14 + 170 < innerHeight;
    card.style.width = cw + 'px';
    card.style.left = Math.max(12, Math.min(innerWidth - cw - 12, R.left + R.width / 2 - cw / 2)) + 'px';
    card.style.top = (below ? R.top + R.height + 14 : Math.max(12, R.top - 14 - card.offsetHeight)) + 'px';
  }
  function endTour() {
    if (!tourEl) return;
    tourEl.remove(); tourEl = null; window.removeEventListener('resize', place); document.removeEventListener('keydown', tourKey);
    if (S !== STEPS) { const d = tourDone; S = STEPS; tourDone = null; if (d) { try { d(); } catch (e) { } } return; }
    store.set('cp.tourDone', '1');
    if (tourView && typeof App !== 'undefined' && App.showView) App.showView(tourView);
    runAfter();
  }

  // ---------- feedback to the developer (kept privately on the CircuitPilot relay; GitHub issue as a fallback) ----------
  let fbEl = null;
  function feedback() {
    if (!fbEl) {
      fbEl = document.createElement('div'); fbEl.id = 'fbModal'; fbEl.className = 'modal hidden';
      fbEl.innerHTML = `<div class="dlg fb-dlg"><div class="row-h"><h2>Send feedback</h2><button id="fbClose" title="Close">✕</button></div>
        <p class="muted small" style="margin:4px 0 8px">Ideas, bugs, questions — they go straight to the developer and help decide what comes next. Thank you!</p>
        <div class="seg" id="fbKind"><button data-k="idea" class="on">💡 Idea</button><button data-k="bug">🐞 Bug</button><button data-k="question">❓ Question</button><button data-k="praise">👍 Praise</button></div>
        <textarea id="fbText" rows="6" placeholder="What would make CircuitPilot better for you? For a bug: what you did, what happened, what you expected." style="width:100%;margin-top:8px"></textarea>
        <label class="small">Your e-mail (optional, only if you want an answer)<input id="fbMail" type="email" placeholder="you@example.com" style="width:100%"></label>
        <label class="chk small"><input type="checkbox" id="fbCtx" checked> Include the project name, the open view and the app version (not the design itself)</label>
        <div class="row" style="margin-top:8px"><button id="fbSend" class="primary">Send</button><span id="fbMsg" class="small"></span></div></div>`;
      document.body.appendChild(fbEl);
      fbEl.querySelector('#fbKind').onclick = e => { const b = e.target.closest('button[data-k]'); if (b) fbEl.querySelectorAll('#fbKind button').forEach(x => x.classList.toggle('on', x === b)); };
      fbEl.querySelector('#fbClose').onclick = () => fbEl.classList.add('hidden');
      fbEl.querySelector('#fbSend').onclick = sendFeedback;
    }
    fbEl.querySelector('#fbMsg').textContent = '';
    fbEl.classList.remove('hidden'); setTimeout(() => fbEl.querySelector('#fbText').focus(), 50);
  }
  async function sendFeedback() {
    const msg = fbEl.querySelector('#fbMsg'), text = fbEl.querySelector('#fbText').value.trim();
    if (!text) { msg.className = 'small bad'; msg.textContent = 'Write something first'; return; }
    const kind = (fbEl.querySelector('#fbKind button.on') || {}).dataset.k || 'idea', ctx = fbEl.querySelector('#fbCtx').checked;
    const S = typeof Model !== 'undefined' && Model.S, view = document.querySelector('.tab.active');
    const body = { kind, text, email: fbEl.querySelector('#fbMail').value.trim(), version: VERSION + (document.body.classList.contains('static-web') ? ' web' : ' desktop'), page: location.host, project: ctx && S ? S.name : '', view: ctx && view ? view.dataset.view : '' };
    msg.className = 'small muted'; msg.textContent = 'Sending…'; fbEl.querySelector('#fbSend').disabled = true;
    try {
      const h = { 'content-type': 'application/json' }, tok = typeof GitHub !== 'undefined' && GitHub.getIdToken && GitHub.getIdToken(); if (tok) h.authorization = 'Bearer ' + tok;
      const r = await fetch(((window.CP_CONFIG && CP_CONFIG.relay) || '') + '/pool/feedback', { method: 'POST', headers: h, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
      msg.className = 'small good'; msg.textContent = 'Sent — thank you!';
      fbEl.querySelector('#fbText').value = '';
      setTimeout(() => fbEl.classList.add('hidden'), 1600);
    } catch (e) {
      // offline / blocked: the same text as a public GitHub issue the user can post
      const url = 'https://github.com/Abdelhayali/CircuitPilot/issues/new?' + new URLSearchParams({ title: '[' + kind + '] ' + text.split('\n')[0].slice(0, 80), body: text + '\n\n— CircuitPilot ' + body.version + (body.view ? ', ' + body.view + ' view' : '') });
      msg.className = 'small bad'; msg.innerHTML = `Could not send (${esc(e.message)}). <a href="${esc(url)}" target="_blank" rel="noopener">Post it on GitHub instead</a> (public).`;
    } finally { fbEl.querySelector('#fbSend').disabled = false; }
  }

  function init() {
    const fb = $('#btnFeedback'); if (fb) fb.onclick = feedback;
    const nw = $('#btnNews'); if (nw) nw.onclick = () => open('start');
  }
  return { init, start, open, close, media, product, pick, tour, feedback, busy, after: fn => { afterClose.push(fn); }, VERSION, CHANGELOG };
})();
if (typeof window !== 'undefined') window.Welcome = Welcome;
