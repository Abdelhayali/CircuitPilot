# CircuitPilot

CircuitPilot is an AI-assisted schematic and PCB editor. Describe a circuit in plain language or design it by hand, choose real components, check the schematic, lay out and route the board, and export files for fabrication. The same project can include a fitted 3D-printable enclosure and a product datasheet.

**New: [ChipPilot (beta)](#chippilot-beta)**: design chips too. Analog blocks and Verilog logic from a prompt, simulated, laid out and checked, up to a full chip GDS with pad ring and seal ring. [ChipPilot guide](docs/CHIPPILOT.md) · [Watch the film](docs/media/chippilot-ecg-uart.mp4)

[![Animated CircuitPilot demo showing an ESP32 design from prompt through schematic, PCB routing, and a 3D enclosure](docs/media/demo-esp32-board.gif)](docs/media/demo-esp32-board.mp4)

*An ESP32 board from a prompt to a routed PCB and fitted enclosure.* [Watch the full video](docs/media/demo-esp32-board.mp4) · [See a wearable sensor board and its datasheet](docs/media/demo-esp32-imu-ecg.mp4)

## Quick features

| Tool | What you can do |
| --- | --- |
| AI Copilot | Use **Agent** to edit, **Ask** to review, or **Plan** to draft a design before applying it. Connect a cloud provider, a local model, or an external AI client through MCP. |
| Schematic editor | Organize multi-sheet schematics, wire named nets, run electrical rule checks (ERC), and cross-probe parts and nets on the PCB. |
| Parts and footprints | Search JLCPCB/LCSC, EasyEDA, KiCad-format libraries, and My Library. Preview symbols and footprints or create your own. |
| PCB layout | Use two-sided Quick place, rule-driven autorouting, manual tracks and vias, copper pours, and design rule checks (DRC). Choose a 1-, 2-, or 4-layer rule profile. |
| 3D and manufacturing | Preview the board, design and check enclosures, and export Gerber/drill files, BOM and pick-and-place data, CNC toolpaths, and product documentation. |
| Projects and interchange | Save portable project files, import EasyEDA or KiCad projects, and export schematic and PCB files for EasyEDA. |
| Bench tools | Follow a phone assembly guide, review a schematic draft from PCB photos, or ask the open project about pins, voltages, and bring-up steps. |

## Tools

Six tools work on the design that is open (press **Tools** in the app). Each keeps its settings in the design.

- **SimPilot**: circuit simulation, used like LTspice. Draw a circuit of your own on a sheet (parts, sources, wires) and run it, or simulate the schematic of the project. The voltage of every net, the current of every supply rail, gain and filter corners, time response, a DC sweep, one part stepped through several values, and noise with the parts that cause it. Cursors read any curve. Op-amps and regulators use simple models; a SPICE netlist can be saved for ngspice or LTspice.
- **SensorPilot**: from a sensor to its front end. Pick ECG electrodes, a photodiode, a microphone, a thermistor or a bridge and say what signal you need: it works out the gain, the filters, the noise, the part values and an amplifier that fits.
- **PanelPilot**: many copies of the board on one production panel, with V-cuts or break-off tabs and edge rails, the price per board, and the settings to give the fab.
- **SignalPilot**: signal and power integrity of the routed board, from formulas: track impedance against what each net needs, pairs and buses of equal length, ground copper under fast tracks, tracks too close side by side, voltage lost in supply tracks, a capacitor at every supply pin.
- **ThermalPilot**: a temperature map of the board from the power of its parts and the copper that is really there, with each part against its limit and what to do about the hot ones.
- **FlexPilot**: flexible boards. Stiffeners under connectors, and a check of every bend: radius, vias, parts and tracks in the bent area, with the folded shape from the side.
- **IP manager**: your finished chip blocks as a private library on your PC, with versions, files and check results, ready for the next chip.
- **PowerPilot**: battery life from the parts and the share of time asleep, sampling and transmitting, with the changes that would help most. It can also read a USB current meter.
- **CostPilot**: cost per unit at 10, 100 and 1000 pieces across parts, board, assembly, case and battery, and which lines drive the cost. Board and assembly figures are estimates.
- **AppPilot**: a phone or web app for your device under your own name, with live plots, recording and firmware update over BLE.
- **BreadPilot**: your schematic on a 3D breadboard, built one step at a time. It places the parts, adds the wires and shows which leg goes in which hole. With a shopping list, a multimeter check, a test program for the microcontroller, a photo check by AI and a printable guide. See [the guide](docs/BREADPILOT.md).
- **ChipPilot** (beta): chip design, analog and digital. See [ChipPilot](#chippilot-beta) below and the [ChipPilot guide](docs/CHIPPILOT.md).

## ChipPilot (beta)

ChipPilot designs chips: analog blocks and digital logic, up to a full chip layout (GDS) ready for a foundry, on three open processes (SkyWater 130 nm, GlobalFoundries 180 nm, IHP 130 nm) or a process of your own. Choose the process first; everything after it follows. Open it with **Tools → ChipPilot**, or choose **ChipPilot (beta)** in the first dialog on [pcbgo.site](https://pcbgo.site/).

[![ChipPilot: an ECG-to-UART chip from prompts to a full chip layout](docs/media/chippilot-ecg-uart.jpg)](docs/media/chippilot-ecg-uart.mp4)

*An ECG-to-UART chip: an ECG amplifier and an ADC designed in Analog mode, the logic that sends the samples over a UART in Verilog, and the full chip.* [Watch the film](docs/media/chippilot-ecg-uart.mp4)

| Step | What ChipPilot does |
| --- | --- |
| Analog blocks | Simulates and sizes a SPICE netlist with ngspice and the foundry's device models: gain, bandwidth, noise, CMRR, PSRR, an ECG signal with hum and offset, supply current, all corners. Targets with pass or fail, a readable schematic, your own tests. Auto-size changes the sizes until every target passes. |
| Library | 51 analog blocks (op-amps, comparators, ADCs, references, oscillators, on-off keying radio …) and 40 digital blocks (RISC-V microcontroller, UART, SPI, I2C, memories, neural network accelerators …): [the list](docs/CHIP_LIBRARY.md). |
| Analog and digital together | A test can run your Verilog together with the transistors, for example a complete SAR ADC. |
| Block layout | Draws the block from its netlist and runs DRC and LVS, then gives you its GDS and LEF to use in the Verilog design. |
| After layout, corners, yield | Runs the tests again with the resistance and capacitance of the wires, at slow and fast devices, temperatures and supplies, and with random device variation (Monte Carlo) for the yield. A specification table puts every target against all of these on one page. |
| Digital logic | Verilog editor, testbench simulation with waveforms (Icarus Verilog), synthesis, placement and routing with LibreLane (Yosys, OpenROAD, Magic, KLayout). |
| Full chip | Analog blocks and logic inside one pad ring with bond pads, power ring, metal fill and seal ring; DRC, LVS, antenna, density and timing checks. |
| Checks on the finished gates | Runs your testbench again on the gates of the build, proves that the gates do the same as your Verilog, and shows the voltage drop of the supply grid as a map. A scan chain for production test can be added to a core block. |
| Other tools | Ready scripts for Cadence Genus and Innovus or Synopsys Design Compiler and IC Compiler II, an export to Cadence Virtuoso with Spectre and Calibre files, a Tiny Tapeout project, and a rule check for layouts that come back from those tools. |
| Circuit board and datasheet | Puts the finished chip into a CircuitPilot schematic as a packaged part with the parts it needs around it, and writes its datasheet with the schematics of everything. |
| To the foundry and back | Bonding diagram for the package, a list of what is missing before tape-out, and a test plan with a test program for a Pico or ESP32; measured values go into the datasheet. |
| From the phone | Simulate and build on your own PC from the phone, encrypted, through your own GitHub repository. |
| AI assistant | Writes the netlist, Verilog and tests from a prompt, sizes the circuit until the targets pass, and fixes layout errors. Drive it from the chat or from MCP clients with the `chip_*` tools. Use a local model for a process under NDA. |
| Your own process | **Add a process** from the files of a foundry kit (timing libraries, LEF, GDS, layer map, device models): core blocks, full chips with IO pads, bond pads and a seal ring, and analog simulation on your PC, nothing uploaded. Plus private process profiles (layout rules, KLayout or Calibre checks): [Process profiles](docs/PROCESS_PROFILE.md). |

Set up is one click: on Windows the app installs the tools into a private WSL instance (no Docker needed); on Mac and Linux it uses Docker. Everything runs on your PC. ChipPilot is in beta: see what is and is not checked yet in the [ChipPilot guide](docs/CHIPPILOT.md#what-is-checked-and-what-is-not).

## Saving and sync

Projects are stored on your PC (the Windows app) or in the browser (the website and the Android app). Connect your own GitHub repository to keep them the same on every device:

- One side changed: that side is copied. Both changed: nothing is overwritten and you choose which version to keep, or keep both.
- A rename keeps the folder. A delete is carried to the other devices; the project stays in Deleted projects and in the GitHub history.
- Every project keeps a long history of earlier versions, with named versions and restore from any save on GitHub.
- The Windows app writes a daily backup of all projects and can restore a single project from any day.

The rules are in `js/sync.js`. They are tested against a simulated GitHub with several PCs (`node tools/test_sync.mjs`) and in a real browser (`node tools/e2e_saving.mjs`).

## Get started

### Online

Open **[pcbgo.site](https://pcbgo.site)**, then choose **Connect AI** to use a supported provider or the shared AI where available. You can also use the editors manually. The website stores projects and My Library in the current browser by default. Use **Export → CircuitPilot project file** to save a portable copy.

To use a managed local model from the website, open the current CircuitPilot Windows app on the **same PC**, keep it running, and open **Connect AI → Local AI** on pcbgo.site. Allow local network access if your browser asks.

### Windows app

1. Download **[CircuitPilot-Windows.zip](https://github.com/Abdelhayali/CircuitPilot/releases/latest/download/CircuitPilot-Windows.zip)** and extract the whole archive.
2. Run **CircuitPilot.exe** on 64-bit Windows 10 or 11. The package includes the app, Node.js for MCP, and a llama.cpp runtime.
3. Choose **Connect AI** for a cloud provider or **Local AI** for a GGUF model. To work from another AI app, use **Settings → Codex → Connect to Codex** or **Settings → Claude Desktop → Connect**, then restart that client.

Projects and model downloads are stored under `%LOCALAPPDATA%\CircuitPilot`. See the [latest Windows release notes](https://github.com/Abdelhayali/CircuitPilot/releases/latest) for updates.

### Android (beta)

Download **[PCBgo-Android.apk](https://github.com/Abdelhayali/CircuitPilot/releases/latest/download/PCBgo-Android.apk)** on an Android 8+ phone or tablet, open it and allow **Install unknown apps** once for your browser or file manager. It is the full pcbgo.site app: projects stay on the device and exports are saved to **Downloads › PCBgo**. It needs an internet connection. Please report problems with **💬 Feedback**.

### Fine-tuning your own model (Windows / Linux)

**CircuitPilot Trainer** fine-tunes any local or Hugging Face model, with progress bars, a live loss chart and benchmarks, and exports GGUF for Local AI. Download **CircuitPilot-Trainer.zip** from the [latest release](https://github.com/Abdelhayali/CircuitPilot/releases/latest) and run `trainer\run.bat` (Windows) or `./trainer/run.sh` (Linux). See [trainer/README.md](trainer/README.md).

### Run from source

Install Python 3. Clone the repository, or use **Code → Download ZIP** on GitHub and extract it. The core editor runs without a build step or package installation.

```sh
git clone https://github.com/Abdelhayali/CircuitPilot.git
cd CircuitPilot
python server.py 5173
```

Use `python3` if that is your system’s Python command. Open [localhost:5173](http://localhost:5173) and stop the server with **Ctrl+C**. Node.js is needed for MCP when running from source. See the [local setup and automation guide](docs/USER_GUIDE.md#local-setup-and-automation) for configuration and REST examples.

## Your first board

1. Create a project and open **Schematic**. Place parts yourself or ask **Agent** to create a circuit with your supply voltage, connectors, and board dimensions.
2. Review component values, pinouts, and connections. Run **ERC**.
3. Open **PCB**, set the outline, then use **Auto-place → Quick place** and **Route**. Use **Update from schematic** when adding or removing parts from a board you’ve already routed.
4. Inspect unrouted nets, connector access, and both layers. Run **DRC** against your fabrication rules before exporting Gerbers and drill files.

New PCBs use the **EasyEDA Pro** preset with **0.1524 mm** copper clearance and **0.254 mm** routing width. Each PCB has its own rules, so choose a suitable preset or edit its limits in **Rules**.

## CircuitPilot-4B local model

**CircuitPilot-4B**, available as **pcbgo-v1**, is a local model fine-tuned from Qwen3.5-4B to use CircuitPilot’s compact design tools. It can look up parts, edit schematics, place and route PCBs, and work through design repairs. The Windows app offers the 2.8 GB Q4_K_M GGUF under **Connect AI → Local AI**. [Model card and download](https://huggingface.co/abdelhayali91/pcbgo-v1) · [Training notes and Colab notebook](finetune/README.md)

### PCB Bench results

PCB Bench scores the design left by the model on 14 tasks: eight new designs and six repairs. The table compares three runs per model with llama.cpp, compact tools, and thinking disabled on 24 November 2026. Routing and DRC counts cover the 33 runs involving a PCB.

| Model | Mean score / 100 | Fully routed | DRC-clean |
| --- | ---: | ---: | ---: |
| **CircuitPilot-4B v2** | **80.4** | **32/33** | **25/33** |
| Qwen3.5-4B base | 65.1 | 21/33 | 17/33 |

[Benchmark methodology](bench/README.md) · [Full leaderboard](bench/results/LEADERBOARD.md)

## Documentation and support

| Resource | What it covers |
| --- | --- |
| [User guide](docs/USER_GUIDE.md) | AI setup, parts, editing, manufacturing, file formats, project storage, and automation |
| [ChipPilot guide](docs/CHIPPILOT.md) · [Process profiles](docs/PROCESS_PROFILE.md) | Chip design: analog blocks, Verilog, full chip layout, AI assistant, MCP tools, your own process |
| [Illustrated tutorial (PDF)](docs/CircuitPilot-Tutorial.pdf) | Screenshot walkthroughs of the editors and common workflows |
| [CNC milling guide](docs/CNC_MILLING.md) | Single-sided design rules, isolation routing, preview, and G-code |
| [PCB editor and 3D board preview](docs/media/pcb-3d.png) | Board inspection and component models |
| [Technical paper](docs/paper/CircuitPilot-Paper-v2.pdf) · [Citation](CITATION.cff) | Architecture, routing, CNC milling, and research citation |
| [GitHub Issues](https://github.com/Abdelhayali/CircuitPilot/issues) | Bug reports and feature requests |

## License

CircuitPilot is source-available under the [PolyForm Strict License 1.0.0](LICENSE). See the license for permitted uses and restrictions. For commercial licensing, contact [Abdelhay Ali](mailto:abdelhay@eng.aun.edu.eg). Copyright © 2026 Abdelhay Ali. Third-party components and tools keep their own licences: see [third-party licences](https://pcbgo.site/third-party-licenses.html).

## Data sources & licenses

Third-party components and data retain their own terms. See [NOTICE](NOTICE), [three.js](js/vendor/three-LICENSE.txt), and [Manifold](js/vendor/manifold-LICENSE.txt).

- **Component data** comes from JLCPCB/LCSC and the JLCEDA/EasyEDA official library. Community entries are identified in the parts browser. [EasyEDA](https://easyeda.com) · [JLCEDA](https://lceda.cn)
- **KiCad-format libraries** include KiCad and DigiKey data under CC BY-SA 4.0 with a design exception, and SparkFun data under CC BY 4.0. [KiCad library terms](https://www.kicad.org/libraries/license/) · [DigiKey library terms](https://github.com/Digi-Key/digikey-kicad-library#license) · [SparkFun library terms](https://github.com/sparkfun/SparkFun-KiCad-Libraries#license)
- **Offline catalogue snapshots** are sourced from CDFER’s JLCPCB parts database and its upstream tools. [CDFER catalogue](https://github.com/CDFER/jlcpcb-parts-database) · [jlcparts](https://github.com/yaqwsx/jlcparts)
- **Web search** uses DuckDuckGo by default, with an optional Brave Search API key in the local server.
- **CSG fallback** follows Evan Wallace’s MIT-licensed solid geometry implementation. [csg.js](https://github.com/evanw/csg.js)
