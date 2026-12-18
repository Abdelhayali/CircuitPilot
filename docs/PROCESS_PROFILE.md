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

## What works with a private profile today

| Step | State |
|---|---|
| Simulation with your models (ngspice), tests, targets, sizing by the assistant | works |
| Schematic view, own tests, templates you write | works |
| LVS netlist written in your process' device format | works |
| DRC and LVS with Calibre on a layout file (`check_layout`) | written from Calibre's documented report formats; **not yet run against a real Calibre** |
| Drawing the layout of a block from rules in the profile | not yet (the built-in IHP process uses IHP's own device generators) |
| Full chip (standard cells, pad ring) on a private process | use the digital side's *My own process (folder)* |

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
 "layout": { "generator": "" },        // empty: no layout from ChipPilot for this process yet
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
