# CircuitPilot user guide

[Back to the README](../README.md) · [Illustrated tutorial (PDF)](CircuitPilot-Tutorial.pdf) · [Latest release notes](https://github.com/Abdelhayali/CircuitPilot/releases/latest)

- [Connect AI](#connect-ai)
- [Schematic and component library](#schematic-and-component-library)
- [PCB placement, routing, and checks](#pcb-placement-routing-and-checks)
- [Draw for AI](#draw-for-ai)
- [Bench tools](#bench-tools)
- [Advanced Route on Windows](#advanced-route-on-windows)
- [3D, fabrication, and documentation](#3d-fabrication-and-documentation)
- [PCB Blanks](#pcb-blanks)
- [Projects, backups, and file formats](#projects-backups-and-file-formats)
- [Local setup and automation](#local-setup-and-automation)
- [Privacy and data flow](#privacy-and-data-flow)
- [Troubleshooting](#troubleshooting)

## Connect AI

Use the model menu above the chat to switch providers. **Agent** can edit the current design, **Ask** can inspect it, and **Plan** proposes a design you can apply with **Execute plan**. Checkpoints let you restore the design from before an Agent message. The chat includes a context meter, optional conversation compression, and attachment support. Image inspection requires a vision-capable model. File support depends on the app and provider.

| Setup | What to select |
| --- | --- |
| Cloud provider | **Connect AI**, or add Claude credentials or an OpenAI-compatible base URL under **Settings**. The hosted website requires a provider that accepts browser requests. Use the local app for providers such as Ollama Cloud that need the desktop proxy. |
| GGUF model managed by CircuitPilot | In the Windows app, open **Connect AI → Local AI**, download or browse for a model, then choose **Start and connect**. The app can use its bundled llama.cpp or a configured external engine. |
| Managed local model from pcbgo.site | Run the current Windows app on the same computer as the browser and keep it open. Reload pcbgo.site and open **Local AI**. The site reaches the running model through the Windows app. Allow local network access if prompted. |
| Existing model server | In the local app, add an OpenAI-compatible endpoint in **Settings**, for example `http://localhost:8080/v1`. Choose **Fetch models**, save the provider, and select a model. Agent mode requires tool calling. |

For a managed local model, change the **Context** field in **Hardware and llama.cpp settings**, then click **Save settings → Restart model to apply settings**. The chat displays the context reported by the running model when it is available. The general chat context estimate in Settings is useful for unmanaged providers whose context cannot be detected. **Compact tools for small models** uses a shorter tool set and prompt. For a downloadable model tuned for CircuitPilot, see the [CircuitPilot-4B notes and Colab notebook](../finetune/README.md).

In a local server session, **Knowledge** lets you attach a folder of requirements, design notes, and datasheets to a project. The copilot can search and read the folder as it works. See the [example knowledge folder](../examples/knowledge).

## Schematic and component library

- **Library** searches JLCPCB/LCSC, EasyEDA’s official and community libraries, supported KiCad-format libraries, built-in parts, and My Library. Preview the symbol, pinout, and PCB footprint before placing a part. Review community footprints, fallback packages, and generated pin assignments against the datasheet.
- **My Library** stores custom symbols and footprints with editable pins and pads. Use the footprint generators for standard packages or draw a custom footprint. The copilot can create a reusable definition with `create_part`, then place an instance with `add_components` using the returned library key.
- **Parts archives** in Settings downloads offline JLCPCB catalogue snapshots. Some symbols, footprints, and 3D models are fetched on first use. The design file includes its saved part definitions.
- **Schematic sheets** support named nets across pages, drawing frames, power symbols, and cross-probing with the PCB. Click two pins to connect them. Select **Connections → Wires** to draw signal wires between pins on the current sheet. A net label shows where the signal continues on another sheet. Use **Organize** to arrange a crowded sheet. To remove an empty tab, select it and click **✕**, or ask the copilot in **Agent** mode to delete the empty sheet by number. Run **ERC** and review warnings, supply pins, and intentional unconnected pins before going to layout.

## PCB placement, routing, and checks

1. **Outline and rules.** Set the board dimensions and shape. On a single-board outline, use Select mode and drag an edge or handle to resize it with a grid-snapped preview. Set rules for each PCB, including copper layers, trace/via dimensions, clearances, pours, and per-net widths. The EasyEDA Pro preset is the default for new boards. JLCPCB, home-etching, and desktop-CNC profiles are also available.
2. **Quick place.** Use **Auto-place → Quick place** for a new layout. It uses both sides, leaves routing channels where space permits, and prefers to leave opposite-side pads clear. It tries tighter layouts before enlarging an undersized board. Lock parts that must stay put. Use **Update from schematic** after edits to an existing layout to preserve usable placement and routing and place new footprints inside the outline where possible.
3. **Inspect and route.** Use **Route** for the current placement. Review incomplete nets and adjust their local placement or use the Track and Via tools for critical connections. The autorouter preserves hand-routed tracks. The Layers panel controls visibility and the active copper side. Click the desired side to select overlapping footprints, or **Alt-click** to pick the other visible side.
4. **Review before export.** Run **DRC**, inspect both sides and connector access, and resolve the remaining routing or design-rule problems. The EasyEDA Pro comparison uses the supported preset limits. If you export to EasyEDA Pro, import the board’s rule file there when it uses a different profile, then run EasyEDA’s DRC. Verify the final fabrication limits with the manufacturer.

The PCB editor also supports copper pours and stitching vias, keep-outs, mounting holes, rotating silkscreen text, net highlighting, panel outlines with break-off tabs, and separate PCB layouts and rules within one project.

Use **PCB → Place & Route** to try different positions and rotations for unlocked footprints. It routes each candidate with the current rules and compares DRC errors, open connections, warnings, trace length, and vias. The board outline, copper sides, connectors, locked parts, and footprints attached to hand-routed or locked copper stay in place. Set the search time in **Rules → Autorouter effort**. **Stop** keeps the best improvement found so far, and **Undo** restores both the previous placement and routing.

Each schematic tab has a sheet color. On a multi-sheet PCB, the same colors mark footprints and the **Sheet groups** legend shows the name and part count on the current board. Turn off **Show colors** to hide the overlay. Quick place prefers keeping parts from the same sheet close together while leaving space to route.

Use the **Track** tool for interactive routing. Start from a pad, use right-click or **V** to change layers with a via, and use **Space** to change the routing angle. In Select mode, **R** rotates the selected footprint or silkscreen label. The selected side and the available actions appear in the PCB tool panel.

To inspect a board from underneath, select **Layers → Bot**, then turn on **Mirror view** in the PCB toolbar. Bottom silkscreen reads as it does on the physical board. The toggle affects the view and PCB SVG snapshots. Gerber and drill coordinates stay the same.

## Draw for AI

Select **PCB → Draw for AI** or **Enclosure → Draw on enclosure**. Use **Point**, **Circle**, **Arrow**, **Box**, or **Pen**, then click **Attach marks**. Type what to change and send it in **Agent** mode.

- In **PCB**, choose a reference under **Move part** and click its destination. You can also mark the source and destination, then say “Work on PCB only, move the IC from marker 1 to marker 2.” Sending a numbered move automatically attaches the open PCB drawing. CircuitPilot resolves an unambiguous move directly. If marks touch several parts, use the reference, such as “Move U1 to marker 2.” The move preserves the component’s side and rotation. Run **Route** if the move leaves nets unrouted.
- In **Enclosure**, orient the model until the surface is visible, then click it with **Point** or use **Box** to mark an area. Ask for an edit such as “Add a 3 mm hole at mark 1.” For a Custom 3D hole, give the cut depth. You can also point at an editable shape and ask to remove it.
- The attachment includes the marked coordinates, part references, and surface details. Text-only models can use it. The drawing itself is a draft until you send an instruction. The normal Agent checkpoint can restore the project if you need to undo the edits.

## Advanced Route on Windows

In the Windows app, click **PCB → Advanced Route** after placing the parts. The progress dialog shows what the router is doing and how many connections it finished. If the bundled engine leaves nets open, CircuitPilot tries its built-in router with the same board rules and keeps the result that closes more connections. Click **Show DRC** in the results dialog to inspect any remaining issues. The router uses your selected via diameter and drill, track widths, copper and hole clearances, and **No via in pad**. With **Neck down when the full width does not fit** enabled, traces may narrow to the selected minimum. Undo restores the previous routing.

The bundled engine handles two-layer boards with 45° tracks. The **Advanced Route** button uses CircuitPilot's built-in router for other layer counts or 90° tracks. To route a coupled differential pair, click **Route pair…**, select two nets with two pads each, and enter the pair spacing and allowed difference in planar trace length. Hand-routed and locked copper is preserved.

## Bench tools

Open **Bench tools** beside the editor tabs.

- **Assembly guide.** Use the current PCB, then export an assembly file to open on your phone at pcbgo.site. Use the 2D map or print the selected side’s alignment sheet in colour at 100%. Check the 10 mm scale line and secure the board inside the printed outline. Start the rear camera and keep all four marks in view. The highlight shows the next footprint and orientation pads. Use **Placed**, **Skip**, and **Back** to navigate. Choose the other side and its printed sheet when flipping the board. Camera frames are processed on the phone.
- **Photo → schematic.** Add clear top and bottom photographs with the same board edge at the top. If needed, align each photo by tapping its four corners. **Analyze with vision** sends the photos to the selected vision model. Review or edit the proposed parts and nets, display suggested copper paths, and mark traces yourself where useful. Confirm connections individually before creating the new project. Unconfirmed nets are kept as review notes. Check component identities, pin assignments, and hidden connections before relying on the schematic.
- **Bring-up.** Open **Edit checklist for new runs**. Add instructions and, for voltage checks, enter the test point, a ground net or reference pin, and the minimum and maximum voltage. Save the checklist, then start a run with the board revision and board ID. Probe locations are highlighted on the PCB side views when a layout is available. Log readings in V or mV. Readings outside the configured range stay outstanding. Repeated readings are kept in the step history. Use **Compare with** to compare the latest results from two runs. Each run keeps the checklist and PCB probe map it started with.
- **Bench voice.** Start listening on a supported browser, or type a question such as “What’s on pin 3 of U5?” **Bench notes** stores expected voltages and simple instructions. With a bring-up run selected, say “next step” to hear the first outstanding check, “mark step complete” for an instruction, or “log 3.28 volts” followed by “confirm reading” to save a measurement. The browser may use a remote speech recognition service for microphone audio.

## 3D, fabrication, and documentation

| Task | Where to start |
| --- | --- |
| Inspect the assembled board | Use the PCB editor’s **3D** view for both sides, edge connections, and component models where available. |
| Inspect the layer stack | In **PCB → 3D**, use **X-ray** to see through the substrate, **Exploded** to separate copper, solder mask, silkscreen and paste, or **Cross-section** to move an X or Y cut through the board. Use **Board layers** to isolate individual layers, including the two inner copper layers on four-layer boards. |
| Design an enclosure | Open **Enclosure** for a board-fitted case with lid, posts, cutouts, and battery space. **Custom 3D** offers templates for wearables, patches, mounts, and other shapes, plus a script editor and manual geometry tools. |
| Check mechanical fit | Use the enclosure’s measurement, section, and fit views. Check wall thickness, clearances, openings, and the selected process before exporting. Exports include STL and OpenSCAD, with STEP or DXF where supported by the export type. |
| Fabricate and assemble | **Export** includes Gerber and drill files, a BOM, JLCPCB BOM and CPL, netlists, PCB drawings, and a complete project pack. The order controls prepare files and open the quote workflow where supported. |
| Mill a board on a desktop CNC | Use the CNC rules preset, inspect the isolation, drill, and cutout paths, and export G-code. [CNC milling guide](CNC_MILLING.md) |
| Produce product documentation | Use **Documentation** to draft and review a datasheet with schematic pages, board views, dimensions, connector pinouts, BOM, and revisions. Export a PDF. |

For mechanical fabrication, the enclosure tools also support sheet-metal plates and electrodes, fabrication checks, and separate printed-part or sheet-part export packs. Firmware pin mapping and project exports help carry the design into handoff and review.

## PCB Blanks

Use copies of the same factory-made two-layer blank to mill different circuits. Open **PCB → PCB Blanks**. The regular templates range from 30 × 24 to 70 × 45 mm. **IC workspace** is an 80 × 55 mm blank with a 40 × 26 mm via-free center. **Wide workspace** is a 95 × 45 mm blank with a 32 × 20 mm via-free center. The presets have fixed 0.40 mm and 0.65 mm plated via holes and two 3 mm non-plated registration holes.

1. Choose **Download factory files**. The ZIP includes the copper and outline Gerbers, separate plated and non-plated drills, and instructions to order both copper faces exposed.
2. For a new blank, leave **Add plated holes for this design** enabled. CircuitPilot fits the through-hole parts, including ICs and headers, and adds their actual drills to the factory preview and ZIP. Choose **Map PCB to blank** with the same configuration. Mapping replaces the PCB outline, rules and routing. For a blank you already own, turn this option off and choose its exact template. Quick placement fits the remaining parts in the factory outline.
3. Choose **Route**. The router uses factory via sites to change layers. Resolve any unrouted nets and run DRC before milling.
4. Choose **CNC** and inspect both toolpath previews. The ZIP contains top isolation, mirrored bottom isolation, and flip instructions. Use the registration holes to align the two faces. Dry-run the job and check continuity before assembly.

PCB Blanks uses its own two-sided CNC rules. Routing clearance applies between separate parts and to tracks. Pads in the same SMD footprint can sit closer together. CNC preview simulates the selected cutter on both faces and refuses export if milling would leave a bridge, open a connection, or damage a plated hole.

Use **Add custom template** for your own rectangular blank. Enter dimensions, the symmetric registration holes, and the plated holes. Each row is `X, Y, pad diameter, drill diameter` in millimeters, measured from the top-left corner with Y increasing down. For a new blank with a DIP, module, or unusual header, use **Insert footprint drills** before adding the surrounding via grid. Download factory files for that template. A blank you already own needs matching holes to accept the part. Saved templates are available in that browser, and a mapped project carries its blank geometry.

![PCB Blanks tutorial showing template selection, placement, routing, and CNC preview](media/pcb-blanks-tutorial.gif)

## Projects, backups, and file formats

- **Storage.** The hosted editor saves in this browser. The Windows app and local Python server use a local SQLite database. Use **Projects** to open, duplicate, rename, import, or recover designs.
- **Design history.** Use **History** next to the save indicator to see up to 200 earlier versions. Each completed edit saves the previous state, including edits made close together. Restoring also saves the version you leave behind.
- **Shared project names.** Projects can share a name and contain different designs. Use **Check for identical copies** to compare their contents. You can move confirmed copies to **Deleted projects** after reviewing them.
- **Start fresh from GitHub.** Choose **Projects → Clear local projects** and confirm. This clears unlocked local projects and keeps them recoverable under **Deleted projects**. Then choose **GitHub → Load all designs** to download a fresh copy. **Sync** compares the designs themselves so a fresh download keeps its existing GitHub folder. If both copies have changed since the last sync, CircuitPilot keeps both for review.
- **Backups and sync.** **Export → CircuitPilot project file** creates a portable `.circuit.json` with the design and its library definitions. **All projects** exports a collection. The **Folder** menu can keep a project linked to a local file on supported browsers. Optional Google sign-in syncs projects and My Library through your Google Drive app-data folder.
- **EasyEDA.** **Projects → Import** accepts supported EasyEDA Pro `.epro` / `.epro2` projects and EasyEDA Standard PCB JSON. To continue in EasyEDA, export the schematic and PCB bundle. In EasyEDA Pro, open it via **File → Import → EasyEDA (Standard)**. Import CircuitPilot’s exported design rules separately when needed.
- **KiCad.** **Projects → Import** accepts a supported KiCad project archive or a PCB file selected with its schematic sheets. Review the import report and validate layers, footprints, nets, and unsupported items before re-routing or manufacturing.

## Local setup and automation

### Windows and the Python server

The [README](../README.md#get-started) has the three setup paths. The packaged Windows app opens its own editor window. It accepts `--port`, `--server-only`, and `--lan --password YOUR_PASSWORD` when you need access from another device. A managed local model on pcbgo.site connects to the Windows app on its default port.

For a local source session, run `python server.py 5173` and open [localhost:5173](http://localhost:5173). The source server can also serve other devices on your local network. Use `--password` or `--password-file` when sharing access. The Windows `start.bat` launcher expects an `access-password.txt` file. Keep project databases, model files, and credentials out of the repository.

For an owner-operated remote session with Cloudflare Tunnel, start CircuitPilot with a password before pointing the tunnel at the local server. A tunnel exposes the editor and its local services to anyone who has access, including the project files and configured AI tools.

To build the Windows package from source, install PyInstaller and Pillow, then run `python desktop/build_windows.py` on Windows. The resulting ZIP is written to `dist/CircuitPilot-Windows.zip`.

### Codex, Claude, and other MCP clients

- **Codex.** In the Windows app, choose **Settings → Codex → Connect to Codex**. Restart Codex and open a new chat.
- **Claude Desktop.** Choose **Settings → Claude Desktop → Connect**. Quit Claude Desktop completely and reopen it. From a source checkout with Node.js installed, you can use `node mcp/install-claude-desktop.mjs`.
- **Claude Code.** Open the repository in Claude Code with the local server running, then approve the server configured in [`.mcp.json`](../.mcp.json).
- **Other MCP clients.** Run `node mcp/circuitpilot-mcp.mjs` from a source checkout. Use `CP_URL` for a different local server URL and `CP_PASSWORD` if the local server requires it.

The MCP tools share CircuitPilot’s design engine. Start with `start_here` and select the intended project before editing. Long operations may return a job ID. Use `job_status` to retrieve the result. See the [MCP server](../mcp/circuitpilot-mcp.mjs) for tool definitions.

### REST, project files, and development

```sh
node mcp/circuitpilot-mcp.mjs --http 5174
```

The REST server listens on loopback by default. Retrieve **`GET /tools`** for the tool list, **`GET /openapi.json`** for the schema, and use **`POST /tools/<name>`** with JSON for a call. For authenticated setups, supply the configured API password as a bearer token. If you specify the project in a call, use its ID or exact name.

| Path | Purpose |
| --- | --- |
| [`js/engine.js`](../js/engine.js) | Tool schemas and actions shared by the chat and automation clients |
| [`js/model.js`](../js/model.js) · [`js/pcb.js`](../js/pcb.js) | Design state, schematic connectivity, placement, routing, and DRC |
| [`server.py`](../server.py) · [`store.py`](../store.py) | Local server and SQLite project storage |
| [`desktop/build_windows.py`](../desktop/build_windows.py) | Builds the Windows app and ZIP package |
| [Relay notes](../relay/README.md) | Hosted parts, web-search, and shared services |
| [PCB Bench](../bench/README.md) · [Leaderboard](../bench/results/LEADERBOARD.md) | Design and repair evaluation, run configuration, and results |

## Privacy and data flow

- **AI requests.** Chat content and tool context are sent to the model you choose. User-supplied provider keys are kept in the browser or browser session according to its settings. The local app can proxy requests from that browser to the selected provider. The hosted managed Local AI route sends inference requests to the Windows app on your PC.
- **Optional network features.** Part lookup, web search, model downloads, cloud sync, and fabrication quotes contact their respective services when used. Turn off web access in Settings if you want the copilot to work from the project and its supplied references.
- **Account features.** Save to GitHub uses the account and repository you choose. The shared AI uses GitHub sign-in and a relay that tracks usage limits. Google Drive sync uses the project data stored by CircuitPilot in the signed-in account. See the [hosted relay notes](../relay/README.md).
- **Switch GitHub accounts.** Open **GitHub → Sign out**, then choose **Sign in with GitHub**. Select the other account in GitHub’s account picker or add it there. After signing in, select the repository you want to use for saves.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| pcbgo.site sees the local app but chat fails | Update the Windows app, keep it open on the same computer, then reload pcbgo.site. Open **Local AI**, verify the model is ready, and allow local network access if asked. |
| The local context meter shows the previous size | Save the context under **Local AI → Hardware and llama.cpp settings** and use **Restart model to apply settings**. Check the reported size after the model is ready. |
| A net is still unrouted | Inspect its pads and track clearances, adjust parts or use hand routing, then run DRC again. |
| A part search has no result | Check My Library and the catalogue archives, then review supported public libraries or create a part from verified pins and pads. |

For a reproducible issue, include the app version, platform, steps, and the error message. [GitHub Issues](https://github.com/Abdelhayali/CircuitPilot/issues)

## More tools (Tools menu)

### SimPilot, like LTspice

SimPilot works in two ways.

**Draw a circuit and simulate it.** Press **Draw a circuit and simulate it** (a design without parts opens there by itself).

1. Pick a part on the left and click on the sheet to place it: resistor, capacitor, inductor, diode, Zener, LED, NPN and PNP
   transistor, N and P MOSFET, op-amp, voltage source, current source. **R** turns a part, **Esc** goes back to Select.
2. Place a **ground**: every voltage is measured against it.
3. Pick **Wire**, click where it starts and where it ends. A wire that ends on a pin or on another wire is connected; a dot
   shows a junction. Red circles mark pins that are not connected yet. A **net name** gives a net a name, and the same name in
   two places joins them without a wire.
4. Click a part to change its value, or pick a **model** by name (2N3904, BC547B, 2N7000, TL072, LM358, 1N4148, LED colours
   and more). A voltage source can be steady, a sine or a pulse. Drag a part to move it: its wires follow.
5. Choose **Operating point**, **Time**, **Frequency**, **DC sweep**, **Step a part** or **Noise** and press **Run**. The
   operating point writes the voltages on the sheet. Tick the nets to show, or click a wire.
6. **−**, **+** and **Fit** under the sheet change the zoom (also Ctrl and the mouse wheel). The sheet grows with the circuit.

**Start from** has four ready circuits: an RC filter, an inverting amplifier, a rectifier and a transistor amplifier. The sketch
is saved with the design but stays apart from the board. **SPICE netlist (.cir)** saves it for ngspice or LTspice. The models
are simple ones: an op-amp has gain, one pole and rail limits; a transistor has its gain or threshold. A named model sets
these figures to typical values from the datasheet. It is not the maker's own SPICE model.

**Simulate the project schematic.** This is the other way: SimPilot reads the schematic that is open. Besides the operating
point, the frequency response and the time response it has:

- **DC sweep:** the DC level of the input, or a supply, from one voltage to another. The curve shows where an amplifier reaches a
  rail or a diode starts to conduct.
- **Step a part:** type up to eight values for one resistor, capacitor or inductor. The gain curves are drawn side by side, with
  the largest gain and both corners for each value. The design itself is not changed.
- **Noise:** the noise at the net you look at and the same seen at the input, as a curve and as one number over the band, and a
  table of the parts that cause it. Counted: the thermal noise of resistors; the voltage noise of op-amps with its 1/f part,
  and their current noise; the shot noise of diodes and bipolar transistors; the channel noise of MOSFETs. The op-amp figures
  are typical ones per type, which you can change under Parts and models.
- **Cursors:** move the mouse over any curve to read every trace at that point. Click to set a mark; the line under the plot
  then shows the difference to the mark. Click again to remove it.

The models stay simple. For distortion and stability margins, save the SPICE netlist and use the makers' models.

### SensorPilot

Pick the sensor and say how small and how large the signal is, the band, the source resistance, and the ADC (bits, reference).
SensorPilot gives the gain and how it is split into stages, the high-pass and low-pass corners, the noise against your smallest
signal, one ADC step seen at the sensor, the part values (standard values; 1 % values where they set a gain) and an amplifier
that fits from a list of 25. **Add it to the schematic** places and wires the whole circuit with general symbols: a two-wire
sensor gets an instrumentation amplifier from three op-amps and a buffered mid-supply reference. **Ask the copilot to draw it**
puts the request into the copilot box instead. **Use as targets in ChipPilot** sets gain, band and noise as the
targets of an analog block. The figures are typical ones: check the result in SimPilot once the parts are on the schematic.

### PanelPilot

For the board that is open: choose the largest panel, the number of boards you need, the cut (**V-cut** for rectangular boards,
or **slots with break-off tabs**) and the edge rails. You get the number of boards per panel, the panel size, the price per board
against single boards, a drawing, what to check, and the settings to type into the fab's order form. **Make a panel project**
makes one row or one column of the boards as a new project, joined by break-off tabs, with every part and track; export its
Gerbers as for any board. For a grid of boards or a V-cut panel, the fab makes the panel from the settings. Prices are estimates.

### FlexPilot

**Make it a flex board** sets the thickness; **Add a stiffener** puts a stiff plate under a connector. **Add a bend** marks a
fold: where it is, its radius, its angle and whether it is bent once or keeps moving. Every bend is checked: the radius against
the thickness (6 times the thickness for one copper layer and 12 times for two when bent once, 100 and 150 times when it keeps
moving), vias, parts and stiffeners in the bent strip, tracks that cross it at a slant, and copper on both sides. A side view
and a 3D view that you can turn show the folded shape. The 3D view shows the board alone, not inside the enclosure.

### SignalPilot

Open it on a routed board. It reads the tracks, the copper areas and the board material (set the thickness, the copper weight
and εr on the left; for four layers also the distance to the inner plane) and lists what to look at:

- **Impedance** of every track over the ground copper next to it. Nets that need a value are found by name: USB data pairs
  90 Ω, antenna and RF 50 Ω, CAN 120 Ω, Ethernet and LVDS 100 Ω. Add your own under **Targets**. A track that is off by more
  than the limit is listed with the width that would fit.
- **Pairs** (names ending in _P and _N, + and −, DP and DM): the length of each side and the difference, in mm and ps.
- **Groups of equal length**: buses found by name, and the groups you name.
- **Ground under the track**: fast tracks that run where the neighbouring layer has no ground copper, and signal vias with
  no ground via nearby.
- **Side by side**: tracks of different nets that run close together for a long stretch.
- **Supplies**: the resistance of the supply tracks from the source to each chip, the voltage lost at the current of the
  chip (from PowerPilot, or typed), tracks and vias that carry too much current, and supply pins without a capacitor nearby.

Click a line to see the place on the board. The figures come from formulas (IPC-2141, IPC-2221) and are typically within
10 %. It is not a field solver: copper beside a track on the same layer is not counted, and a board without any ground copper
has no defined impedance, which the tool says.

### ThermalPilot

A temperature map of the board. The power of each part comes from PowerPilot (regulators: input minus output voltage times
the current; resistors, LEDs and chips from their currents), and you can type any value in the table. The heat spreads
through the copper that is really on the board (tracks, copper areas, pads, inner planes) and leaves from both faces to the
air. Choose still air, a closed case or light airflow, and the air temperature.

You get the hottest spot, the average, and every part with the temperature of the board under it, of its case and inside it,
against a limit (85 °C board, 125 °C inside; 60 °C for electrolytic capacitors, 45 °C for batteries; 43 °C anywhere for a
board worn on the skin). **What to do** names the fix: copper under the part, thermal vias under an exposed pad, distance
to the battery. The **What if** row tries another air temperature or case without saving.

It is an estimate in 2D, good to about 20 %: the board hangs alone in the air, the walls of an enclosure and neighbouring
boards are not in it, and the inside temperature of a part uses a typical figure for its package.

**Rules for a flex board.** A flex board has its own rule sets, taken from JLCPCB's flex capabilities: *JLCPCB flex, 1 or 2
layers* and *JLCPCB flex, 4 layers*, each as regular and as fine. They differ from the rigid ones: copper stays 0.3 mm from
the outline, the regular via is 0.55 / 0.3 mm, the via pad is at least 0.2 mm larger than its hole, tracks stay 0.15 mm from
pads and 0.1 mm from vias. A via hole under 0.15 mm on two layers, or under 0.2 mm on four, costs $16.29 extra per prototype
order; the rule check says so. Set the copper weight (0.33, 0.5 or 1 oz) in the design rules: the smallest track and gap
follow it (0.076, 0.089 and 0.102 mm), and so do the JLCPCB quote and the coverlay it asks for. Tracks or gaps between 2 and
3 mil cost 20 % more. FlexPilot offers
**Use the JLCPCB flex rules** when the board still has rigid rules, and the rule check says so too. The thickness list follows
the layer count: 0.07 to 0.12 mm with one layer, 0.11 to 0.2 mm with two, 0.2 to 0.45 mm with four. JLCPCB removes coverlay
strips narrower than 0.5 mm between pads by itself, so those pads share one opening; the rule check counts these places as a
note, not as warnings. Not checked: JLCPCB's rules for BGA pads on flex (0.25 mm pads, 0.2 mm to tracks), the fee for boards
under 30 × 30 mm, more than 4,000 holes, and four or more stiffeners.

**Hole spacing.** The rule check uses the two figures JLCPCB publishes: 0.2 mm between two via holes and 0.45 mm when a pad
hole is involved, edge to edge. Both can be changed in the design rules. JLCPCB's flex page gives no figure of its own and
says holes follow the rigid rules.

### IP manager

Your finished chip blocks, kept on your PC with every version. **Save** adds the layout of an analog block, or a finished core
block, as a new version with its GDS, LEF, netlists, timing file and check results. Each block shows its process, size, clean
state, pins and your notes and tags. **Use in this chip** puts a version into the chip that is open: its entry under own blocks
and its empty Verilog module. A block cannot move to a chip on another process. **All files (.zip)** saves one version; nothing
is ever uploaded. It needs the CircuitPilot app on the PC.
