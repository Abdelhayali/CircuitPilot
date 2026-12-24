# Process profiles: using ChipPilot's analog side with your own process

ChipPilot's Analog mode is not tied to one chip process. Everything that belongs to a process is described in one
file, a **profile**: which model files to load, what the devices are called, how a device is written in a netlist,
and how DRC and LVS are run. The open IHP SG13G2 process is built in. A process you have under NDA gets a profile of
its own, on your PC.

## Confidentiality

- A private profile is a JSON file in `%LOCALAPPDATA%\CircuitPilot\chip\processes\` (ChipPilot → Analog →
  *Use another process…* shows the folder and puts an example there).
- That folder is not part of CircuitPilot, of its repository or of any project. Nothing in a profile is uploaded.
- The page and the AI assistant are told only the device names, their pins, the names of their size parameters and
  your one-line note on each. Paths, model files and rule values stay in the server on your PC.
- **The AI model sees your netlists and results.** With a process under NDA use a model that runs on your PC
  (🔑 AI keys → a local model), not a cloud model, and do not paste PDK text into the chat.

## Add a process from the files of a foundry kit

A foundry kit (for example a 65 nm one) does not come in the folder layout of the open tools. It comes as files: timing
libraries, a technology LEF, the LEF and GDS of the standard cells, a layer map, model libraries. **Add a process** reads
those files where they are and sets the process up. You do not write a settings file by hand.

1. ChipPilot → Digital → **Process: My own process** → **Add a process from foundry files…**
2. Give it a short name, for example `my65`.
3. **Standard cells.** Paste the folders (or single files), one per line, that hold:
   - the timing libraries (`.lib`): at least a typical one; a slow and a fast one are used if they are there;
   - the technology LEF of your metal stack, and the LEF of the cells;
   - the GDS of the cells and the stream-out layer map (the file that says which GDS layer each LEF layer is). Without
     these two the build still routes the design, but writes no layout file.
4. Press **Read the files**. You see what was found and what was worked out: the number of cells, the metal layers, the
   corners, the supply, the row height. Choose the technology LEF if there are several, and set the distance between well
   taps your design rules ask for. Then **Add this process**.
5. **IO pads, bond pad, seal ring** (optional, for a full chip). Give the folders of the IO library (LEF, GDS, timing
   libraries), the folder of the bond pad cell if it is a cell of its own, and the ready seal ring GDS. Press **Read the
   files** again. ChipPilot sorts the IO cells into their jobs (input, output, analog, core supply and ground, IO supply
   and ground) and fills in the pins. **Check every choice against your IO library's documents**, above all:
   - the control pins of the pads (enable, pull, drive strength). They are tied to 0 until you set them, as `OEN=0 PE=0`;
   - the bond pad offset, if your library does not put the bond pad in the middle, just outside the IO cell;
   - the distance from the die edge to the IO cells: it must leave room for the bond pad and the seal ring.
   The seal ring GDS is placed as it is, so the chip is made exactly its size (a square one).
6. **Device models** (optional, for the analog side). Give the model library in HSPICE format, the file with the corner
   sections. Press **Read the models**, choose the section of each corner, tick the devices to use, and give the Calibre
   rule files if you have them. **Save the analog setup** makes the process show in the Analog tab under the same name.

What it works out by itself, from the LEF classes and the logic functions in the timing library: the placement site, the
supply pins, tie-high and tie-low cells, buffers and clock buffers, filler, decap, tap and end-cap cells, the antenna
diode, the latches synthesis may use, the routing layers and tracks, and a power grid on the two top layers. Cells marked
not to use, cells without a layout, scan and clock-gating cells are left out.

| | |
|---|---|
| Synthesis, placement, clock tree, routing, timing in three corners | works |
| Layout file (GDS) | written when the kit has the cell GDS and a layer map |
| DRC and LVS | **not run here**: the foundry's sign-off decks are not in the open tools' formats. Run Calibre on the result (ChipPilot writes the Calibre and Cadence files). |
| Wire delays | from the resistance and capacitance in the technology LEF, if it has them. There is no sign-off extraction: check timing with yours. |
| Full chip with IO pads, bond pads and seal ring | works when the IO library is given (step 5). No metal fill, no density or antenna deck: these are the foundry's. |

Proof that the method is right: the cell files of two open processes (IHP 130 nm and SkyWater 130 nm) were given to it as
if they were a foundry kit. Without any of their ready-made settings it built a design on each, and both layouts pass the
real design rules of their process with no error. The IO cells of IHP, a bond pad cell and a ready seal ring were given the
same way, and a full chip with 12 pads was built. It has **not** been run on a commercial kit: that needs your files.

**What stays on your PC.** The kit is not copied: its folders are mounted read-only into the tool container during a
build. The settings folder (`<data folder>/chip/pdks/<name>/`) holds cell and layer names and a few sizes. The process list
and the AI assistant get numbers only (supply, row height, counts), no cell name, rule value or path. These operations
are not offered over the phone link or to the MCP server. **Remove this process** deletes the settings folder only.

## What works with a private profile today

| Step | State |
|---|---|
| Simulation with your models (ngspice), tests, targets, sizing by the assistant | works |
| Schematic view, own tests, templates you write | works |
| LVS netlist written in your process' device format | works |
| DRC and LVS with Calibre on a layout file (`check_layout`) | written from Calibre's documented report formats; **not yet run against a real Calibre** |
| Drawing the layout of a block from rules and recipes in the profile | works; proven on the open IHP process, where transistors, a poly resistor and a MIM capacitor drawn only from profile data pass IHP's DRC and LVS (`tools/fixtures/ihp-rules.json`). **Not yet tried on another process** |
| Standard cells (core block) on a private process | **Add a process** (above), or a ready folder for the open tools |
| Full chip with a pad ring on a private process | a ready folder for the open tools: *My own process* with its IO library |

## The file

```json
{
 "id": "tsmc65",                       // short name, no spaces
 "name": "TSMC 65 nm (private)",       // shown in the Process list
 "supply": 1.2,
 "sim": {
  "models_dir": "D:\\pdk\\models",     // a folder on this PC; the simulator sees it as /models
  "lib": [ ".lib /models/your_file.l {mos}" ],          // .lib / .include lines; {words} are replaced per corner
  "corners": { "tt": { "mos": "TT" }, "ss": { "mos": "SS" }, "ff": { "mos": "FF" } },
  "init": [ "set ngbehavior=hs" ],     // ngspice start-up lines (only: set, unset, osdi, option)
  "options": ".options gmin=1e-15 reltol=1e-4"
 },
 "devices": {
  "nch": {                             // the name as written in a netlist, lower case
   "type": "nmos",                     // nmos, pmos, cap, res, diode, other
   "prefix": "M",                      // first letter of its netlist line: M for a model, X for a sub-circuit
   "pins": ["d", "g", "s", "b"],       // in netlist order (a transistor needs d g s b)
   "params": { "w": "w", "l": "l", "fingers": "nf", "mult": "m" },   // what this process calls each size
   "lvs": "M{name} {d} {g} {s} {b} {model} w={w}u l={l}u nf={fingers} m={mult}",   // its line in the LVS netlist
   "thick": false,                     // a thick-oxide (IO) device: drawn with a thick channel in the schematic
   "use": "core NMOS, 1.2 V"           // one line for the assistant: when to use it, limits
  }
 },
 "layout": { "generator": "rules", "layers": { ... }, "rules": { ... } },   // see "Drawing the layout" below; "" = no layout
 "checks": {
  "run": { "how": "wsl", "distro": "Ubuntu" },          // where Calibre runs: wsl | local | ssh (with host and dir)
  "drc": { "tool": "calibre", "rules": "/pdk/calibre/drc.rul", "command": "calibre -drc -hier {header}" },
  "lvs": { "tool": "calibre", "rules": "/pdk/calibre/lvs.rul", "command": "calibre -lvs -hier {header}" }
 }
}
```

(The comments are for this page only: a real profile is plain JSON without comments.)

### Notes on the fields

- **`sim.lib`**: the same lines you would put at the top of a testbench. A model library written for HSPICE usually
  loads in ngspice with `set ngbehavior=hs`; one written for Spectre must be converted first.
- **`sim.corners`**: each corner gives values for the `{words}` used in `sim.lib`. The page offers these corners.
- **`devices.*.params`**: ChipPilot's names are `w`, `l`, `fingers`, `mult` and, for resistors, `bends`. Give the
  name your models use for each (for example `nf` for fingers); leave out what a device does not have.
- **`devices.*.lvs`**: the line this device gets in the netlist that LVS compares the layout with. `{w}` and `{l}`
  are in micrometres. Pins are written with their names from `pins`.
- **`checks`**: ChipPilot writes a small control file per run (layout, top cell, source netlist, report names) that
  ends with `INCLUDE "<rules>"`, and starts your `command` with `{header}` replaced by that file. A foundry rule
  file that sets `LAYOUT PATH` or the report names itself needs those lines commented out. `rules` is the path as
  the machine that runs Calibre sees it. With `"how": "ssh"` the files are copied to `host:dir` with `scp` and the
  reports fetched back; key-based login must already work.

## Checking a layout with Calibre

`POST /api/chip-tools/check_layout` with `{ "process": "tsmc65", "gds": "D:\\work\\amp.gds", "top": "amp",
"netlist": "<the LVS netlist>" }` runs DRC and, with a netlist, LVS, and returns the rule checks with their
counts, texts and first places, and the LVS verdict.

## Drawing the layout

With `"layout": { "generator": "rules" }` ChipPilot draws a block itself: it places the devices in rows, gives every
terminal a vertical wire to a channel above its row where every net has its own track, and wires nets that span rows
at the left edge. What a device looks like comes from the profile.

### Layers

`layout.layers` maps ChipPilot's layer names to your layer numbers `[layer, datatype]`. The names it uses:

| Name | Meaning |
|---|---|
| `Activ`, `GatPoly`, `Cont` | diffusion (OD), poly, contact |
| `Metal1` … `Metal5`, `Via1` … `Via4` | the first five metals and the cuts between them (wiring uses Metal1 to Metal4) |
| `NWell`, `pSD`, `nSD`, `ThickGateOx` | N-well, P+ implant, N+ implant, thick-oxide marker |
| `Metal3.pin`, `Metal3.text`, `prBoundary` | pin shape and pin label of the block's pins (on Metal3), the block outline |

Add any other layer a recipe needs under a name of your choice (for example `"RPO": [29, 0]`).

### Rules

`layout.rules` holds the values the drawing and wiring use, in micrometres. Values larger than the minimum are fine.

| Key | Meaning | IHP value |
|---|---|---|
| `contact`, `contact_space` | contact size and spacing | 0.16, 0.18 |
| `active_over_contact` | diffusion past a contact | 0.07 |
| `gate_to_contact` | gate edge to contact | 0.11 |
| `gate_over_active` | poly past the diffusion (end cap) | 0.18 |
| `implant_over_active` | implant past the diffusion, `[across, along the fingers]` | [0.18, 0.3] |
| `thick_over_active` | thick-oxide marker past the diffusion | 0.62 |
| `m1_width` | Metal1 strip on a source or drain | 0.16 |
| `via`, `pad` | cut size; the metal pad `[w, h]` around a cut (large enough for the minimum metal area) | 0.19, [0.38, 0.42] |
| `pads` | larger metal pads per metal, `{"Metal4": [w, h]}`, for metals with a larger minimum area | as `pad` |
| `thick_covers_well`, `thick_over_poly` | the thick-oxide marker covers the whole N-well; how far it goes past the poly | off, 0 |
| `wire`, `pitch`, `stub_space` | wire width, track pitch, and the smallest distance between two vertical wires | 0.3, 0.84, 0.62 |

If the metals have other names in the technology LEF of the process, give them in `layout.lef`:
`{ "Metal1": "li1", "Metal2": "met1", … }`. The outline file of a block uses these names, and only these metals.

### Transistors

```json
"nch": { "type": "nmos", ..., "draw": { "kind": "mos", "implant": "nSD" } }
"pch": { "type": "pmos", ..., "draw": { "kind": "mos", "implant": "pSD", "implant_over_active": [0.13, 0.3] } }
```

A transistor is drawn as one diffusion with its gate fingers, a column of contacts and a Metal1 strip on every
source and drain, and the `implant` layer around it (leave `implant` out where the process needs none). A PMOS gets
an N-well, a `"thick": true` device the thick-oxide marker, and every transistor a body contact bar below it (and
above it when the fingers are tall).

### Any two-terminal device: a shape recipe

Resistors, capacitors and diodes are described by their rectangles. Coordinates are numbers or small formulas in
`w` and `l` (the device's width and length in micrometres):

```json
"rpoly": { "type": "res", "pins": ["a", "b", "bn"], "params": { "w": "w", "l": "l", "bends": "b" }, "bends": "series",
  "draw": { "kind": "shapes", "gap": 0.7,
    "shapes": [
      { "layer": "GatPoly", "x": [0, "w"], "y": [-0.43, "l+0.43"] },
      { "layer": "RPO",     "x": [-0.2, "w+0.2"], "y": [0, "l"] },
      { "layer": "Cont",    "x": [0.07, "w-0.07"], "y": [-0.36, -0.2] },
      { "layer": "Cont",    "x": [0.07, "w-0.07"], "y": ["l+0.2", "l+0.36"] },
      { "layer": "Metal1",  "x": [0.02, "w-0.02"], "y": [-0.41, -0.15] },
      { "layer": "Metal1",  "x": [0.02, "w-0.02"], "y": ["l+0.15", "l+0.41"] }
    ],
    "pins": { "a": { "layer": "Metal1", "x": [0.02, "w-0.02"], "y": [-0.41, -0.15] },
              "b": { "layer": "Metal1", "x": [0.02, "w-0.02"], "y": ["l+0.15", "l+0.41"] } } } }
```

- `"array": { "size": 0.42, "pitch": 1.26 }` on a shape fills its rectangle with cuts of that size.
- A pin is a rectangle on a metal layer (`Metal1` … `Metal5`) where the wiring may land.
- A resistor with bends (`"bends": "series"`) is drawn as that many straight strips joined at the pins, and written
  the same way in the LVS netlist. A multiplier draws the device that many times, each wired on its own.
- `gap` is the distance kept between two copies.

The file `tools/fixtures/ihp-rules.json` is a complete, working example for the open IHP process.

### The wiring: resistance and capacitance

**Simulate with the wiring** needs a few numbers of your process under `layout.wires`:

```json
"wires": {
 "sheet": { "Metal2": 0.09, "Metal3": 0.09, "Metal4": 0.09 },   // ohm per square
 "via": 5.0, "contact": 15.0,                                    // ohm for one via, one contact
 "coeff": {
  "area": { "Metal4>Metal3": 60, "Metal3>sub": 9 },              // aF/um2, plate above plate; "sub" is the substrate
  "edge": { "Metal3>sub": 40 },                                  // aF/um, from the edge of a wire to what lies below
  "side": { "Metal3": [85, 0.1] }                                // aF/um for two wires side by side, divided by (distance + second value) in um
 }
}
```

The numbers above only show the form: take the real ones from your process documents. Without `coeff` the wiring step is left out. For Monte Carlo, `sim.monte_carlo` is a list
of `.lib` lines that load your statistical models; they are used in place of `sim.lib`.

### What the generator does not do

- It does not know rules it is not told: dummy poly, well-proximity, density, minimum implant areas and similar
  rules of small processes show up as DRC results and have to be met by larger values or extra shapes in a recipe.
- No matching-aware placement (no interdigitated pairs, no common-centroid capacitors) and no protection diodes on
  gates that connect only to capacitors (antenna).
- Wiring is one track per net: correct by construction, not compact.
