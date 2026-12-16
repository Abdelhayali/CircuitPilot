# CircuitPilot MCP tools – problems met while building the HBC boards, and suggested fixes

Written 2026-10-23 after building about 20 boards (TX/TXRX options A/B/C, ESP32-C3, RP2040, LIR2032 rectangular and round).
Ordered by how much time each problem cost.

## 1. Must fix (they cost the most time)

### 1.1 The current project gets lost after a timeout
**What happens:** any call over about 45 s times out. After that, the next tool call can work on a different project. I had to call `open_project` after every timeout, and once a project was overwritten with a 7-part stub (round TX B).
**Cause:** `mcp/circuitpilot-mcp.mjs` keeps `currentId` in the MCP process memory. When the client restarts that process after a timeout, `ensureProject()` falls back to `resolveProject(process.env.CP_PROJECT)`, which with no ref returns `ps[0]`, the most recently updated project.
**Fix:**
- Add an optional `project` (id) argument to every tool, so each call says which project it acts on.
- Save the current project id where it survives a restart, for example in a small file next to projects.db or in the server (`/api/session/current`), and restore it in `ensureProject()`.
- Never create or pick `ps[0]` silently. If no current project is known, return an error that says "call open_project".

### 1.2 Tools silently switch to the other database
**What happens:** when the CircuitPilot.exe window is closed, the tools start `python server.py`, which uses `D:\PCB_Copilot\projects.db` instead of `%LOCALAPPDATA%\CircuitPilot\projects.db`. Projects then appear to be missing, or new work lands in the wrong database.
**Cause:** `ensureApp()` starts the exe only when `CP_APP_EXE` is set. `.mcp.json` sets only `CP_URL`.
**Fix:**
- Add `"CP_APP_EXE": "D:\\PCB_Copilot\\dist\\CircuitPilot\\CircuitPilot.exe"` to `.mcp.json`, or set `CP_DATA_DIR` for server.py to the AppData folder, so both servers use one database.
- Have `/api/version` return the database path, and show it in `start_here` and `list_projects`. Then a switch can be seen at once.
- Make `CP_DATA_DIR` the default in both, so there is only one projects.db.

### 1.3 Long operations time out (generate_pcb, route_pcb with pours, export_project with images/pdf)
**What happens:**
- `generate_pcb` with 54 parts on a polygon outline always timed out. Workaround: set a rectangle outline, generate, place the parts, then set the polygon again.
- Routing with copper pours present is many times slower than without them.
- `export_project` with pdf or images needs small `include` batches.
**Fix (pick one):**
- Run them as jobs: the tool returns a `job_id` at once, and `job_status(job_id)` returns progress or the result. This is the cleanest fix.
- Or make the tool return before 40 s with "still running" and let the work finish in the background.
- Quick help on the client side: Claude Code reads the `MCP_TOOL_TIMEOUT` environment variable (in ms). Set it to 300000 in the environment that starts Claude Code, or in the `env` block of the settings file.
**Speed-ups:**
- `generate_pcb`: when parts already have x/y (or are passed in), skip auto-placement. Test the polygon outline with a bounding box first.
- `route_pcb`: ignore pours while routing, then refill them once at the end (`pours: "refill_after"`).

## 2. Routing and DRC features that would remove most hand work

### 2.1 Keep-out zones (biggest single gain)
I needed these on every board and drew around them by hand.
- XIAO antenna end: no copper or parts.
- Under the coin cell: no signal tracks on the bottom layer, because the cell's negative face lies on the bottom and the tracks are insulated only by solder mask.
- Under the LIR holder on the top layer.

Proposed tool: `add_keepout {shape: rect|circle|polygon, layers: [top, bottom], forbid: [tracks, vias, pour, parts], nets_allowed: ["GND"]}`. The router and placer should respect it, and DRC should report what is inside it. Also add a built-in "antenna keep-out" to the XIAO / ESP32 module footprints, so it applies automatically.

### 2.2 No vias in pads
The router put vias inside XIAO castellation pads, electrode pads and 0603 pads (for example C10.2), and I replaced them by hand.
Proposed fix: add a design rule `viaInPad: forbid | allow_tented | allow` (default forbid), followed by the router and checked by DRC.

### 2.3 Copper pour connectivity
The tool only treats a pour island as connected when its own check sees the join. Isolated GND pads (E2 under the coin) needed hand tracks and vias, and my independent checker (review_pcb.py) sometimes disagreed with the tool.
- Compute pour connectivity with a real flood fill: pour island ∩ pads/vias (with thermals) → union-find. Report each island with the pads it touches.
- Add `stitch_pour {net, max_spacing}`: put vias that join the top and bottom islands of a net.
- Add `remove_islands {min_area}`: delete floating pour pieces. Every round board had 5–10 slivers.

### 2.4 Outline check uses the part's bounding box, not its copper or courtyard
Electrode E6 (a round 2.5 mm pad) was reported as outside the round outline because the check used the 3.1 mm box. I had to make a smaller 2.0 mm part.
Fix: use the real pad shapes for copper-to-edge, and the courtyard polygon (a circle for round parts) for the body.

### 2.5 `set_board_shape` polygon moves the origin
The minimum x/y of the polygon is shifted to 0, which moves everything relative to the parts already placed.
Fix: add an option `keep_origin: true` (default), or return the offset that was applied. Better still, offer shapes directly: `{shape: "circle", d, flat: {side: "left", at_x}}` and `{shape: "rounded_rect", r}`.

### 2.6 Router corner and length control
- When a few nets fail, `route_pcb` should say why: blocked by which part or keep-out, or out of room on a layer.
- Add `route_pcb {nets: [...]}` to route only some nets, and `lock_tracks` so good hand-drawn tracks are never moved.

## 3. Placement helpers (I wrote my own Python planner for this)

- `place_in_region {refs, region (polygon), side, spacing}`: pack small parts into a free area, such as the crescent around a round coin or the area past the antenna, with courtyard checks. This is what a_fit.py / a_rx5.py did outside the tool.
- `check_placement`: a fast check (no routing) for courtyard overlaps, parts outside the outline, parts in keep-outs, and top/bottom conflicts. It should return a list in under a second.
- `copy_layout {from_project, refs | block}`: reuse the placement and tracks of a block (for example the AD8310 receiver or the option A transmitter) from another project. I rebuilt the same blocks about 10 times.
- `duplicate_project {name}`: copy a project (schematic + PCB + enclosure), then change it. Most variants started as a copy of another one.

## 4. Review and DRC

Add the checks from `review_pcb.py` (now in `V1\22-10-2025\review`) to `run_drc`, or as a `review_pcb` tool, so the two never disagree:
- shorts between different nets (copper polygon overlap)
- unconnected nets, including through pours
- floating copper
- vias in pads
- copper in the antenna keep-out
- signal tracks under batteries or metal parts on the opposite side

## 5. Enclosure

- The pod fit check falsely reports parts as "not enclosed" (Q2, C17, C20, R14, C21, C18 and the PCB on the option A round pod; C8/C9/C10/L1 on the TXRX round pods). The STL is fine.
  - Probable cause: the check ignores the board standoff or the bottom-side parts below the board, or it uses the bounding box against a curved (concave) floor.
  - Make the check use the real solids (the same CSG as the export), and report the clearance in mm.
- `envelope()` helper: an option to include only the parts on one side, plus the battery holder's real height.

## 6. Smaller things

- **Silkscreen:** an auto-arrange option for reference labels (move them off pads and other parts, or hide them when there is no room). I hid many labels by hand.
- **Library:** "My Library" is per database, so the electrode pad parts had to be created again in the AppData database. Use one shared library file, or `export_part` / `import_part`.
- **view_design needs a browser tab** open on the project. Draw the screenshots on the server instead (headless), so exports and checks also work with the window closed.
- **Batch edits:** `update_component` for many refs at once, for example to set the side or rotation of 20 parts.
- **pcb_status:** list unrouted nets with their pad positions, plus the reason the router gave up.
- **Port conflict:** the exe and the dev server both use port 5173. Give the dev server another default port (for example 5174), so the two can never be mixed up.

## Suggested order

1. 1.1 and 1.2. These are small code changes and give the most safety: no lost or overwritten work.
2. Set `MCP_TOOL_TIMEOUT`, then do 1.3 as job-style tools.
3. 2.1 keep-outs, 2.2 no via in pad, 2.3 pour connectivity and island removal.
4. 3 placement helpers and `duplicate_project` / `copy_layout`.
5. The rest.

---

## 7. Via changes: exact edits (line numbers as of 2026-10-23 17:16)

Someone is already editing `js/pcb.js`: it has `noViaInPad`, `pourMinArea`, keep-outs, `place_in_free_area` and `copy_block`. The edits below build on that version. Search for the quoted code if the line numbers have moved.

### 7.1 The bug: vias inside the XIAO pads pass both the router and DRC
- The XIAO footprint (C37327670) pads are SMD, 2.75 x 2.0 mm, with no drill.
- The "thermal via inside a large exposed pad" exception only checks size: `min(w, h) >= 2 * viaDiameter + 0.4`. With 0.6 mm vias that is 1.6 mm, and 2.0 ≥ 1.6, so every XIAO pad counts as an "exposed pad".
- Result on TXRX_ECG_OptionA_LIR2032_Round: vias at the centres of U1.5, U1.10, U1.12 and U1.13. Neither the router nor DRC complains, and `noViaInPad` does not help, because that exception applies before it.

### Edit 1: mark real exposed pads once per footprint (`pcb.js`, before `function padsOf`, about line 9)
```js
  // Exposed / thermal pad (QFN / DFN paddle, the tab under a power IC): a large SMD pad near the middle of the footprint
  // with pins on both sides of it. Edge pins of modules (XIAO castellations), connectors and big chip pads are never one.
  const epCache = new WeakMap();
  function exposedPads(fp) {
    let set = epCache.get(fp); if (set) return set;
    set = new Set(); const smd = fp.pads.filter(p => !p.drill), b = fp.box;   // box: [x0, y0, x1, y1]
    const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2, hw = (b[2] - b[0]) / 2, hh = (b[3] - b[1]) / 2;
    for (const p of smd) {
      if (p.ep) { set.add(p.num); continue; }                          // footprint data can say so explicitly
      if (Math.min(p.w, p.h) < 1.5 || smd.length < 3) continue;
      if (Math.abs(p.x - cx) > 0.3 * hw || Math.abs(p.y - cy) > 0.3 * hh) continue;   // not near the middle
      const o = smd.filter(q => q !== p);
      const lr = o.some(q => q.x < p.x - p.w / 2) && o.some(q => q.x > p.x + p.w / 2);
      const ud = o.some(q => q.y < p.y - p.h / 2) && o.some(q => q.y > p.y + p.h / 2);
      if (lr || ud) set.add(p.num);                                    // pins on both sides: a centre paddle
    }
    epCache.set(fp, set); return set;
  }
```
In `padsOf`, add the flag to every pad:
```js
    const ep = exposedPads(fp);
    return fp.pads.map((p, i) => {
      ...
      return { ...p, ep: ep.has(p.num), x: c.pcb.x + x, y: c.pcb.y + y, /* rest unchanged */ };
```
Check: for the XIAO, pad 1 is at x = −8.08 and the box half-width is about 8.8 mm, so it is far from the middle and not exposed. A QFN paddle at (0, 0) with pins on four sides is exposed.

### Edit 2: router uses the flag (`pcb.js`, about line 971)
```diff
-            const big = Math.min(p.w, p.h) >= 2 * R.viaDiameter + 0.4, nr = p.near, last = vip.has(id);
+            const big = p.ep && Math.min(p.w, p.h) >= 2 * R.viaDiameter + 0.4, nr = p.near, last = vip.has(id);
```

### Edit 3: DRC uses the flag (`pcb.js`, about line 1394)
```diff
-        const big = Math.min(p.w, p.h) >= 2 * v.d + 0.4, depth = ...
+        const big = p.ep && Math.min(p.w, p.h) >= 2 * v.d + 0.4, depth = ...
```
Also make the `via-in-pad` entry an **error** (not a warning) when `R.noViaInPad` is on. `export_gerbers` (`mcp/circuitpilot-mcp.mjs:166`) then refuses to export without `force`.

### Edit 4: make "never" the default, and remove the dead option
- In `rules()` (about line 650), change the default `noViaInPad: false` to `noViaInPad: true`. Then the router never uses its "last resort" via-in-pad unless you ask for it.
- `opt.strictVias` (about lines 1278 and 1296) is never set anywhere, so delete it from both conditions:
```diff
-          if (!R.viaInPad && !opt.strictVias && !R.noViaInPad && !vip.has(F.id)) vip.add(F.id); else hard.add(F.net);
+          if (!R.viaInPad && !R.noViaInPad && !vip.has(F.id)) vip.add(F.id); else hard.add(F.net);
```
- When a net fails because of this, add the reason to the `route_pcb` result, for example `failed_reason: {"+3V3": "needs a via next to U1.12, no room"}`. Then it is clear what to move.
- Optional cleanup: replace the two booleans with one setting, `viaInPad: "never" | "last_resort" | "allow"`. In `setRules`, map the old values: `noViaInPad: true` → never, `viaInPad: true` → allow, otherwise last_resort.

### Edit 5: check hand-placed vias right away (`addVia`, about line 1614)
`addTrack` already returns `new_drc_problems`, and after edits 1–3 it will list vias in pads. `addVia` checks nothing. Add:
```js
  function addVia(o = {}) {
    const S = Model.S, R = rules();
    ...
    const v = { net: o.net || null, x: +x.toFixed(4), y: +y.toFixed(4), d: +(o.diameter || R.viaDiameter), drill: +(o.drill || R.viaDrill), manual: true };
    const idx = Model.pinIndex(), onPads = [];
    for (const c of placed()) for (const p of padsOf(c, idx))
      if (!p.drill && !p.ep && padDist(p, v.x, v.y) < v.d / 2 + R.clearance) onPads.push(p.key);
    if (onPads.length && !R.viaInPad) throw new Error(`Via at (${v.x}, ${v.y}) touches SMD pad ${onPads.join(', ')} — move it at least ${(v.d / 2 + R.clearance).toFixed(2)} mm from the pad edge`);
    S.pcb.vias.push(v);
    return { index: S.pcb.vias.length - 1, ...(costsExtra(v) ? { note: costNote(v) } : {}) };
  }
```
(`costsExtra` and `costNote` are defined in edit 7.) Apply the same test in `addTrack` to each layer-change via (about line 1601) before it is pushed.

### Edit 6: pad rotation in `padDist` (about line 704) — check only
`padsOf` swaps `w`/`h` for 90° and 270°, so rect pads are correct at those angles. Parts at 45° or other angles would be wrong. If you allow any angle, rotate (x, y) into the pad frame before measuring.

### Edit 7: JLCPCB limits, and "free" versus "costs extra" (about line 643)
JLCPCB capabilities page, checked 2026-10-23, 1–2 layers, 1 oz copper:

| | JLCPCB | Tool now |
|---|---|---|
| Track / space | 0.10 / 0.10 mm | 0.127 / 0.127 |
| Smallest via they can make | 0.15 mm hole / 0.25 mm diameter (extra cost) | 0.3 / 0.5 |
| Smallest via at **no extra cost** | **0.20 mm hole / 0.45 mm diameter** | not known |
| Via diameter − hole | ≥ 0.10 mm (0.15 preferred) | ring 0.13, so 0.26 |
| Plated through-hole pad ring | ≥ 0.18 mm (0.25 recommended) | uses the via ring 0.13 |
| Copper to routed edge | ≥ 0.20 mm | 0.30 |

Replace `JLC_MIN` and add a preset:
```js
  const JLC_MIN = { minTraceWidth: 0.1, minClearance: 0.1, minViaDrill: 0.15, minViaDiameter: 0.25, minAnnularRing: 0.05,
                    minPthRing: 0.18, minHoleToHole: 0.5, minEdgeClearance: 0.2, minHoleSize: 0.15 };
  // JLCPCB charges extra for a via hole < 0.2 mm, or a hole < 0.3 mm with a diameter < 0.45 mm
  const costsExtra = v => v.drill < 0.2 - 1e-9 || (v.drill < 0.3 - 1e-9 && v.d < 0.45 - 1e-9);
  const costNote = v => `Via ${v.d}/${v.drill} mm costs extra at JLCPCB (free: hole ≥ 0.2 mm with diameter ≥ 0.45 mm) — pick the matching via option when ordering`;
  const RULE_PRESETS = {
    jlcpcb: { /* unchanged */ },
    jlcpcb_free_min: { label: 'JLCPCB 2-layer — smallest at no extra cost', values: { traceWidth: 0.1, powerTraceWidth: 0.3, clearance: 0.1, viaDiameter: 0.45, viaDrill: 0.2, edgeClearance: 0.2, layers: 2, neckDown: true, ...JLC_MIN } },
    jlcpcb_min: { /* ... */ },
```
- Rename `jlcpcb_min`'s label to "5/5 mil", or remove it; `jlcpcb_free_min` replaces it.
- Keep the `jlcpcb` preset values (0.6 / 0.3 vias): it stays the safe default. Only the minimums change.

In `ruleWarnings` (about line 657):
```js
    if (costsExtra({ d: R.viaDiameter, drill: R.viaDrill })) w.push(costNote({ d: R.viaDiameter, drill: R.viaDrill }));
    if (R.viaDiameter - R.viaDrill < 0.1 - 1e-9) w.push('Via diameter must be at least 0.1 mm larger than the hole (JLCPCB)');
```
In the DRC via loop (about line 1389), add one **warning** per via size that costs extra, not per via. Add a `minPthRing` check for through-hole pads:
```js
    for (const c of cs) for (const p of padsOf(c, idx)) if (p.drill && (Math.min(p.w, p.h) - p.drill) / 2 < R.minPthRing - 1e-6)
      add('pad', `Pad ${p.key} ring ${((Math.min(p.w, p.h) - p.drill) / 2).toFixed(2)} < ${R.minPthRing} mm`, p.x, p.y, 'warning');
```
Add `'minPthRing'` to `NUM_KEYS`.

### Edit 8: tool descriptions (`js/engine.js:106`, `set_design_rules`)
- In the `preset` description, add `jlcpcb_free_min (0.1 mm tracks, 0.2/0.45 vias: smallest at no extra cost)`.
- In the `noViaInPad` description, add "(default true)".
- Mention that `viaDrill < 0.2` or `viaDiameter < 0.45` costs extra.

### Edit 9: export notes
- `export_gerbers` / `export_project`: add a line to the result and to the README in the zip, for example `"Vias: 0.45 / 0.2 mm (JLCPCB standard, no extra cost)"`, or the cost note. Then you know which via option to pick when ordering.
- `js/docview.js:35` (datasheet rules table): show the same text.

### 7.2 How to test after the edits
1. Open TXRX_ECG_OptionA_LIR2032_Round and run `run_drc`. It should now report 4 `via-in-pad` errors (U1.5, U1.10, U1.12, U1.13). Before the edits it reported 0.
2. Run `route_pcb` again. Those nets should now get their vias beside the pads, or be reported as failed with a reason.
3. Run `set_design_rules {preset: "jlcpcb_free_min"}`, then `route_pcb`. There should be no rule warnings, and the router should have more room on the round boards.
4. Run `add_via` on a XIAO pad. It should return an error with the pad name.
5. On a board with a QFN exposed pad, GND thermal vias inside the pad must still be allowed.

## 8. Enclosure and electrode tools – found while building the XIAO_Size_RX_ECG wristband (2026-10-27)

The job: a thin curved wristband pod (board + LiPo tail, spring-bar lugs, strap GND wire), 5 skin/finger electrodes,
ordered from JLC3DP (MJF PA12) and JLCCNC (laser-cut 0.5 mm stainless). Everything below cost a rebuild or a
workaround outside CircuitPilot (Python + CadQuery + trimesh in a scratch venv).

### 8.1 Bugs

| # | Bug | What happened | Fix |
|---|---|---|---|
| B1 | `part(ref)` clashes with `part(name, shape)` | Help says `part("E1") → that part`, but calling it throws "part(): expected a 3D shape" | Rename the lookup to `pcbPart(ref)` (keep `pad()`), or make `part()` with one string argument return the PCB part |
| B2 | Wire pads treated as edge connectors | `connectorCuts(e)` opened wall holes for J1 "Battery BAT+/BAT-" and J2 "ECG+/ECG-" (solder pads, `edge: left/right`) | Only cut for parts with `plug: true` (USB, JST, headers); never for pads / test points / wire pads |
| B3 | XIAO USB-C not detected | `e.plugs` was empty, so there was no USB opening; I placed it by hand and first got the height wrong (cut into the lid) | Give module footprints connector metadata (side, centre z, width, height). XIAO USB-C: centre about 1.65 mm below the module top, 9 × 3.2 mm |
| B4 | Part heights wrong | 0603 C1 / R1 estimated 1.6 mm (real 0.8 / 0.5), 5032 XO 1.6 (1.2), wire pads 1.6; the floor got 1 mm thicker | Height from the package (0402 / 0603 / 0805 / SOT / QFN / 5032 table) instead of from the value |
| B5 | Module box = carrier footprint | U1 box = 19.5 × 23.1 × 3.5 mm (whole board), real XIAO body 17.5 × 21. `splitLid` then had no room for a lip and **silently** made a flat 1.3 mm lid with nothing to locate it | Use the module body box; `splitLid` must warn "lip skipped (no room beside U1)" |
| B6 | Fit check misses wall breaches | A 5 mm outer corner radius around a square pocket cut through the wall at 4 corners; `not_enclosed` and `collisions` were empty | Add a leak check: smallest distance from every cavity to the outside, listed with position (I did it with `gap(outside, cavity)` in the script) |
| B7 | No thin-wall check | JLC's heatmap found real knife edges I could not see: 0.08 mm wedge between two pockets, 0.15 mm sliver over the USB cut, lid edge tapering to 0, a 12° tail tip, 0.1 mm between a wire channel and a pocket | See 8.2 F1 |
| B8 | Preview image stale | The first `set_enclosure_script` returned a picture of a plain box (the previous model) | Wait for the new build before the screenshot, or put a build id in the picture |
| B9 | Coplanar pieces count as 2 | A solid that only touches the base face to face (added with `union`) gave "base is 2 separate pieces"; it would print loose | Good that it warns. Say *where* the loose piece is (bbox), and suggest a 0.2 mm overlap |
| B10 | Metal parts reported as broken prints | The `electrode_plates` part (metal, not printed) warns "5 separate pieces" and is exported as an STL nobody should upload | A part flag `{ print: false, kind: 'metal' \| 'reference' }`: no print checks, not in the print STLs, exported as flat files (8.2 F3) |
| B11 | `export_project` skips the enclosure when the script uses `gap()` | "enclosure: gap() needs the fast 3D kernel (script line 72)" — `export_enclosure` worked with the same script | Use the same kernel in both exports (or skip `log`-only checks during export) |

### 8.2 Missing features (in order of value)

**F1. DFM / thin-wall check per process** (biggest gain; would have saved 4 rebuilds)
- `check_enclosure {process: 'mjf' | 'sla' | 'fdm' | 'sls'}` → min wall, min hole, min gap, fit clearance, from a process table:
  MJF wall 1.0, hole 1.0, tolerance ±0.3; SLA wall 0.8, ±0.2; FDM wall 1.2, ±0.3.
- Ray-cast per triangle along the inside normal (like JLC's heatmap). Skip hits within ~0.3 mm of an edge with
  an angle ≥ 70°, because they are not thin walls (recess rims, corners); I got 26 mm² of false hits without that.
- Return a list (thickness, position, part) and a heatmap view in `view_design`.
- Also flag acute edges (two faces meeting below 30°), the source of most of the real failures here.

**F2. STEP export** — JLCCNC needs a STEP file next to the DXF, and JLC3DP accepts STEP. Today only STL + .scad
come out, so I installed CadQuery in a venv. Use OCCT/replicad in the app, or at least export STEP for extruded
flat parts.

**F3. Flat metal parts: electrodes, plates, shims**
- `electrode({shape, at, curve, recess, plateT, hole, tab})`: makes the recess (following the wrist curve), the wire
  hole and the matching flat plate in one call.
- Export each flat part as DXF (cut lines only: no text, no bend lines, because shops cut every line they see) +
  STEP with the **same name**, plus a **panel**: all plates in one frame with 0.6 mm break-off bridges (JLCCNC
  quotes one part per file and the upload takes one file → zip of the STEP + DXF).
- A lanced wire tab (U-slot) option, rooted over the wire hole, because stainless cannot be soldered normally.
- Check: smallest gap between skin electrodes (the user saw them almost touching at 2.6 mm; sweat bridges below
  about 5 mm).

**F4. Batteries**
- Custom size `{t, w, l}`. Common cells are missing from `list_batteries`: 302020, 501520, 602025 (the user had
  these three), 402020, 502020.
- `batteryPlace`: also `-x`, `+y`, `-y`, a rotation, and `tilt` / `follow: 'curve'` (the cell in its own tilted
  tail pocket, as in this design). Today `beside` is +X only and flat.
- Add the charge rate to the result: the XIAO charges at 50 mA, which is 1.1C for a 45 mAh cell.

**F5. Wearable shaping helpers**
- `bandSegments({R, sections: [board, battery]})`: flat sections, each tangent to the wrist curve, so a flat board
  and flat cell wrap a wrist without the ends getting thick (`wristCurve` only cuts a concave underside, so the
  ends grow by the sag).
- Radial end cut (end face square to the wrist) to avoid the knife-edge tail tip.
- `springBarLugs({strap, bar: 1.5, contact: 'tube'})` with the GND contact tube and a wire channel kept inside solid
  wall (the strap-as-GND feature).
- `splitLid` with a region limit (end the lid where it is still full thickness; the rest stays on the base) and a
  stepped joint (`joint: 'rabbet'`, skirt / groove widths from the process table).

**F6. Script editing cost**
- `set_enclosure_script {patch: [{find, replace}]}` or `{vars: {fit: 0.3, tw: 2.3}}`. Every small change meant
  resending the whole 9 KB script (about 15 resends in this job).
- `get_enclosure {script: false}` to skip the script in the result.
- `view_design {section: 'x', at: 12.5}`: a section at a chosen position, not only the board centre.

**F7. Order helpers**
- `export_enclosure {for: 'jlc3dp' | 'jlccnc'}`: the files each service accepts (one part per file, matching
  names, zip) plus a README with the order settings: MJF → PA12-HP / PA11-HP, Black, Dyeing; lid paint
  "Exterior only"; sheet metal → stainless 304/316, 0.5 mm, Brushing, no powder coat (insulates electrodes),
  no threads; remark text about keeping bridges and tabs.
- Warn about choices that break the product: aluminium or powder coat on electrodes, metallic paint over the BLE
  antenna, resin for parts worn on skin.

### 8.4 Status (2026-10-28): all of 8.1 and 8.2 is in the tools

| Item | Now |
|---|---|
| B1 | `part("U1")` with one argument returns the PCB part; `pcbPart(ref)` too |
| B2 | `edge` is set only for parts that open to the outside (plugs, a module's USB port); other edge parts get `atEdge` — wire pads never get a wall hole |
| B3 | Module table (XIAO, Pico, Pro Micro, Nano, SuperMini, Zero): real body box + `port` {kind, side, x, y, z, w, h}; `connectorCuts` and the box cut-outs open it at the right height |
| B4 | Heights by package and type (0603 R 0.5 / C 0.8, SOT, QFN, MSOP, crystal sizes, EasyEDA `-H…`), pads 0.1 mm |
| B5 | Module body box instead of the footprint; `splitLid` warns when the lip is skipped or cut away |
| B6 / B7 / F1 | Manufacturability check after every build (process mjf / sls / sla / fdm): thin walls (ray per sample along the inward normal, rims and corners skipped within 0.3 mm of a ≥ 70° edge), knife edges, slits, lid fit, openings no connector explains (declare intended ones with `opening()`), sealed hollows; `check_enclosure` for the fine version; Thickness heatmap in the viewer |
| B8 | The picture is drawn from exactly the design that was saved (the app waits for it, else draws that version) |
| B9 | Loose pieces reported with their position and size, and the 0.2 mm overlap hint |
| B10 | `part(name, shape, {kind: 'metal' \| 'reference'})` (or `print: false`): no print checks, not in the print STLs, metal → DXF + STEP |
| F2 | STEP for every Custom 3D part (faceted solids, checked with OpenCascade: valid closed solids, same volume); the parametric box gets STEP only when its (older, BSP) mesh closes into a solid |
| F3 | `electrode({…})`, DXF (cut lines only), panel with 0.6 mm bridges and lanced U-tabs, electrode spacing check (5 mm) |
| F4 | Any LiPo code or `{t, w, l, mAh}`; 302020 / 501520 / 602025 / 402020 / 502020 added; `batterySide`, `batteryRotate`, `batteryTilt`; `charge_mA` → charge C and a flag |
| F5 | `radialEnds`, `wireChannel`, `strapLugs {barHole, contact}`, `splitLid {joint: 'rabbet', region}`; templates split where the walls are still straight and run USB openings through the split instead of leaving a sliver |
| F6 | `set_enclosure_script {patch \| vars}`, `get_enclosure {script: false}`, `view_design {section, at}` |
| F7 | `export_enclosure {for: jlc3dp \| jlccnc}` and the app's All (.zip): files per service + README with the order settings and warnings |

### 8.3 Suggested order
1. B2, B3, B4, B5: wrong geometry from the board data (each needs a manual workaround today).
2. F1 + B6 + B7: DFM / thin-wall and leak check (JLC rejects or flags the part otherwise).
3. F2 + F3 + B10: STEP export and flat metal parts (needed to order electrodes at all).
4. F6: patch editing (token cost).
5. F4, F5, F7.

### 8.4 More from the chest pod and the JLC orders (2026-10-28)

| # | Type | Problem | Fix |
|---|---|---|---|
| B12 | bug | 2D booleans missing: `union(rect, rect)` throws "got a 2D shape"; I had to use `hull2d` (changes the shape) or extrude every stroke | `union2d / difference2d / intersection2d` and `.offset()` on the result (needed for L-shaped cavities, text, logos, engraving) |
| B13 | bug | Preview stale again: the first build after adding the sloped sides showed the old box; `view_design` right after showed the new one | Same as B8: render after the build finishes |
| B14 | bug | Size labels in the preview are wrong ("wall 2.2" when it was 2.4, "wall 3.6" on a sloped wall) | Measure the real minimum wall (or label it "approx."); show floor / lid / wall from the actual mesh |
| F8 | check | JLC MJF minimum part size 2 x 2 x 10 mm: a flat 1.4 mm lid was refused for every nylon material | Add the process minimum box to the fit report: "lid 38.5 x 25.7 x 1.4 is below MJF 2 x 2 x 10" |
| F9 | check | JLC heatmap colours a whole big face by its thinnest point, so a lid that is 1.4 mm everywhere but 1.0 under an engraving shows all yellow | The thin-wall check (F1) should report per feature (engraving, recess, rib, pad) and give the setting that clears it |
| F10 | helper | Engraving / embossing with sharp corners leaves sub-0.5 mm ridges (JLC red) | `engrave(path, {width, depth, minRidge})`: closes ridges narrower than `minRidge` (fill the inside of sharp corners); same for `text()` |
| F11 | helper | Lid styles needed by hand: inset flat lid on a ledge, stepped skirt, lid that ends on a slope, pad that holds the battery | `lid({style: 'inset' \| 'skirt' \| 'lip', ledge, fit, pads: [...]})` with the process walls applied |
| F12 | helper | Sloped / drafted side walls ("pebble on the skin") done with a hull of two soft solids | `draftWalls(outlineTop, outlineBottom)` or `softSolid({flare})` |
| F13 | export | JLCCNC gave a **manual quote** for the chest electrodes: outlines exported as hundreds of tiny segments (3.1 MB STEP); the same sheet with true arcs (247 kB) is the normal format | Flat exports (DXF and STEP) must keep arcs and circles; never polygonise |
| F14 | export | Adhesive ring for skin tape (3M 2476P) made outside: underside outline minus 0.8 mm, electrode windows +1 mm, 1:1 A4 PDF with a 50 mm check line | `export_flat {adhesive: true}` → DXF + printable PDF |
| F15 | quote | `jlcpcb_quote` only prices PCBs; MJF / SLA prints and JLCCNC sheet metal were checked by hand on the website, which is how the problems above were found | `jlc3dp_quote` / `jlccnc_quote` (upload, material, finish) returning price, min-size / thin-wall messages, manual-quote flag |
| F16 | workflow | Saving a design as a new project in a dated folder = copy_project + export_project + export_enclosure + copy the flat files + README by hand; `export_project` skipped the enclosure (B11) | `export_project {include: [..., 'flat', 'order_readme']}` writes PCB + enclosure + flat parts + README in one folder |
| F17 | parts | Enclosure scripts read only footprint boxes; the XIAO body, USB-C position and pad heights had to be guessed (B3–B5) | Store body height / connector side and centre in the part library (`get_part` → `body: {w, l, h}`, `connectors: [{type: 'usb-c', side, z}]`) |
| F18 | memory | Each new pod repeated the same rules (MJF 1.2 mm walls, 0.25–0.3 fit, 2 mm minimum, no knife edges, arcs in DXF) | Project or knowledge-folder "manufacturing rules" that the enclosure tools read and enforce by default |

### 8.5 Status (2026-10-28 night): all of 8.4 is in the tools

| Item | Now |
|---|---|
| B11 | The tool server and its export worker wait for the fast 3D kernel before any tool runs (`ctx.kernelReady`), so `export_project` uses the same kernel as `export_enclosure` |
| B12 | `union2d / difference2d / intersection2d` → a region with `.offset()`, `.extrude()` … (Manifold CrossSection) |
| B13 | The picture is drawn only from a build of exactly the current script (the build's code is checked) |
| B14 | Wall / floor / lid labels come from the check's samples (typical value + the thinnest); estimates are marked ≈ |
| F8 | Process minimum part box (MJF / SLS 2 × 2 × 10 mm) in the fit report and in `jlc3dp_quote` |
| F9 | Thin spots name the feature (engraving, recess, ledge, lid skirt … or any `feature()`) and the setting that clears them |
| F10 | `text2d` / `engrave {minRidge}` close ridges thinner than the minimum (default from the rules) |
| F11 | `makeLid {style: 'lip' \| 'rabbet' \| 'skirt' \| 'inset', ledge, lidT, fit, pads}` (named makeLid: scripts call their part "lid") |
| F12 | `draftWalls`, `softSolid {flare}`, `hollow {flare}` |
| F13 | Flat parts are exact profiles: DXF with LINE / ARC / CIRCLE, STEP as an advanced B-rep (plane + cylinder faces, circle edges); the panel too (cut paths with bridge gaps, kerf slots). Checked in OpenCascade: valid solids; a round plate is 3 faces / 2.7 kB |
| F14 | `adhesive({outline, inset, windows, windowGrow})` → DXF + a 1:1 A4 PDF with a 50 mm check line |
| F15 | `jlc3dp_quote` / `jlccnc_quote`: what the sites will refuse / flag and the order settings (the JLC API access covers PCBs only, so the price is on the site) |
| F16 | `export_project {dated: true, include: [..., 'flat', 'order_readme']}` → PCB + enclosure + flat parts + ORDER-README.md in one dated folder |
| F17 | `create_part` / `update_part {mech: {body: {w, l, h}, connectors: [{type, side, w, h, z, out}]}}`, `set_enclosure {partBodies}` |
| F18 | `set_enclosure {rules: {minWall, fit, minRidge, minPart}}`: kit defaults + enforced by the checks (never looser than the process) |
| UI | ✓ Check button (findings list, click to fly there, heatmap on); Sheet metal ⤓ always in the toolbar |

### 8.5 After the tool update (2026-10-28 re-check of both pods)
The new check_enclosure / jlc3dp_quote / jlccnc_quote / electrode / makeLid / engrave / adhesive tools found and fixed
real problems (lid lip + skirt slits, 0.05 mm lid seat, fused rail slits, wire-hole slivers, thin lug). Left over:
| # | Bug | Fix |
|---|---|---|
| B15 | Electrode spacing check compares plates in plan only: a lid plate (top face) is reported "0.0 mm" from the skin plates under it; `minGap` cannot switch it off (it takes the larger of the two limits) | Compare only plates on the same face (skin side vs top), or use 3D distance; `minGap: 0` on a plate should skip it |
| B16 | `export_enclosure` writes into jlc3dp/ jlccnc/ adhesive/ but does not create them: ENOENT on a new folder | mkdir -p each sub-folder before writing |
| B17 | The MCP schema of `set_enclosure_script` has no `patch` / `vars` although the build result says "patch / vars change a few lines" | Add them to the tool schema (or drop the hint) |
| B18 | `electrode()` wire hole starts at a flat z at the plate centre; on a curved recess its rim leaves a 10° knife-edge sliver | Start the hole 0.5 mm below the recess ceiling (as the script now does by hand) |
| B19 | `electrode()` only works for skin-side plates (pocket goes 5 mm down): a top / finger plate needs `face: 'top'` | `face: 'top' | 'bottom'` for the pocket and the hole |
| B20 | `engrave('ECG', …)` text still left a 0.02 mm slit between letters | Apply minRidge to text gaps as well, or warn on letter spacing |

### 8.6 JLCCNC rejected the electrode panel (order SMS2610283000745, 2026-10-28)

JLC engineer: "frame/line width is less than 5 mm, which may result in deformation or burn-through"; and brushing needs >= 1.0 mm sheet. `jlccnc_quote` said "automatic quote expected" for the same files, and the chest panel went to a manual quote.

| # | Problem | Fix |
|---|---|---|
| B21 | `export_enclosure {for: "jlccnc"}` panel uses 2 mm frame strips and 0.6 mm snap-off bridges; JLCCNC needs webs >= 5 mm | Drop the snap-off panel for JLCCNC (or make it opt-in with a warning); default to one plain part per plate |
| B22 | Lanced wire tab (1.0 mm strip, 0.4 mm U slot) is also under the 5 mm rule | No tab by default; note "join the wire on the back over the pod hole" in the README |
| B23 | Pill outlines with w = 2r write zero-length LINE entities in the DXF (and 0.02 mm edges in the STEP); panel width not rounded (38.9932) | Skip straights of length < 0.01; round panel size; check closed contours |
| B24 | Order text says "Brushing" for 0.5 mm sheet; JLC brushes only >= 1.0 mm | Finish "none" below 1 mm (suggest hand Scotch-Brite) |
| B25 | `jlccnc_quote` does not check the panel at all, nor web width, bridge width, slot width vs 5 mm / thickness | Add a min-web check (>= 5 mm for frames and bridges, slots >= thickness) and run it on the panel too; mark "manual review likely" instead of "automatic" |
| B26 | JLCCNC prices separate tiny plates inconsistently (identical 8 x 18 plates: one $2.14, one "Manual Quote"; 9 mm disc manual) and defaults the material to Aluminium 5052 | Default export: one part with all plates joined by 5 mm bars (gaps >= 5 mm), plus a snip guide image; README must say "change material to stainless 304" |

### 8.7 Status (2026-10-28): the JLCCNC / JLC3DP list (items 1–19)

| # | Now |
|---|---|
| 1 B15 | Electrode spacing only between plates on the same face (and within 6 mm in z); `minGap: 0` turns a plate's check off |
| 2 B16 | `export_enclosure` / `export_gerbers` create every subfolder before writing |
| 3 B17 | The schema had `patch` / `vars` (the client ran an older server process). Tool results now say when CircuitPilot was updated after the server started (reconnect) |
| 4 B18 | The wire hole starts 0.5 mm inside the recess (no sliver under a curved ceiling) |
| 5 B19 | `electrode({face: 'top'})`, flat or curved |
| 6 B20 | Text: minRidge by default (rules) and hairline slits under 0.12 mm removed |
| 7 B21 | No snap-off panel: all plates as ONE part joined by ≥ 5 mm bars + a snip-guide PDF |
| 8 B22 | No tab by default (it never was); a tab now warns; README: join the wire on the back over the hole |
| 9 B23 | Pills snap to half circles; segments < 0.01 mm dropped; contours must close; exact bounds (sizes like 66.00) |
| 10 B24 | Finish "none" under 1.0 mm |
| 11 B25 | `sheetCheck`: webs ≥ 5 mm, slots ≥ thickness, tiny segments, open contours — per part and on the joined part; "manual review likely" with reasons |
| 12 B26 | README / quote: order the joined part; "the site starts on Aluminium 5052: change it to stainless 304" |
| 13 | Thin samples next to a sharp edge: isolated strips are reported as "edge lips" (≥ 2 mm²); next to a thin wall they belong to it. `check_enclosure` ok needs no lips. Box templates: lid lip notch runs out through the wall (no 0.4 mm strip at the USB connector) |
| 14 | `jlc3dp_quote {material}`: pa12, pa11, sls-nylon, resin-9600, ledo-6060, black-resin, tpu, pla — warn / refuse limits and JLC's wording |
| 15 | `jlcpcb_quote {gerber_zip}` (MCP): size from the outline layer, layer count from the copper files |
| 16 | `export_electrodes {as: 'pcb'}` + Gold PCB ⤓ button: ENIG Gerbers (gold top, back pad over the hole, tented vias, mouse bites, arcs), drills, README, guide |
| 17 | `export_electrodes {projects: [...]}` merges plates of several projects (PCB or sheet) |
| 18 | README-JLC3DP: resin vs nylon, LEDO 6060 / Black resin, heatmap yellow is a caution |
| 19 | Assembly guide SVG: snip lines, back view with the wire spot, old outline dashed when a plate changed since the last export |
| open | Wrist templates: the strap lug meets the radially trimmed end in a thin strip (reported now; the template geometry is still to fix) |

## Two boards on one PCB (break-off tab): the enclosure does not know about them (2026-11-16)

**Seen on:** XIAO_Band_v8_FINAL_AB_Wires_Temp (d8a138ad1747). Boards A and B are on one PCB joined by one 3 mm tab. In the case, board B sits in its own section, tilted 29° (`TB()` in the script).
- **Preview:** the Enclosure view draws the whole flat panel, so board B pokes out of the case.
- **Fit check:** it reports collisions (`PCB`, H1–H4, battery) and `not_enclosed` (PCB, H3, H4, J2) that are not real.
- **Kit helpers:** `pcbOutline()`, `board()`, `envelope()` and `boardPosts()` all use the whole panel. The script had to work around this with `clipA`, `envelope({exclude})` and `intersection(boardPosts(e), …)`.

**Feature: board regions + where each one sits in the case**
1. **Model:** add `board.regions = [{ name: 'A', outline }, { name: 'B', outline }]` and `board.tabs = [{ x0, y0, x1, y1 }]`.
   - Detect them automatically by splitting the outline at narrow necks (≤ 4 mm), or set them with a new MCP tool `set_board_regions`.
   - Each part belongs to the region its centre is in.
   - Tabs belong to no region: they are cut off after delivery.
2. **Script API** (shape3d.js ~1689):
   - Add `pcb.boards` (`{ name, outline, parts, holes, cx, cy }`).
   - Add a `{ board: 'A' }` option to `pcbOutline`, `board()`, `envelope()`, `partBoxes()` and `boardPosts()`.
   - Add a new `placeBoard('B', shape => TB(shape))` or a 4×4 matrix: it tells the kit where that board sits in the case.
3. **Preview** (Enclosure 3D view): draw each region and its components moved by its `placeBoard` transform, and hide the tabs. With no `placeBoard`, draw it flat as now, plus a warning that board B is not placed in the case.
4. **Fit check** (shape3d.js ~2159–2186, both kernels):
   - Build the `PCB` target per region from the region outline, not `pcb.outline`.
   - Move each region's slab, part boxes and pads with its transform.
   - Apply the same to `outside` / `not_enclosed` and `near_wall`.
5. **DRC:** a track or pour of a net crossing a tab is a warning, unless the net is allowed (default `GND`).
6. **Exports:**
   - Gerbers stay one panel.
   - The README notes "panel by customer, N designs".
   - Optionally, an assembled STEP with each board at its `placeBoard` position.

**Test:** in d8a138ad1747 replace the workarounds with `pcbOutline(g, { board: 'A' })`, `envelope({ board: 'A' })` and `placeBoard('B', TB)`. Then the preview shows board B inside section B, and the fit check reports only the 2 intended pogo/finger-plate overlaps.

## Hardware library in the 3D enclosure (screws, nuts, standoffs, foam, wires …) (2026-11-16)

**Today:** the script has to draw every piece of hardware by hand as a `kind: 'reference'` part, for example cylinders for an M2×3 wafer screw in d8a138ad1747. Screws, nuts, inserts, foam and wires never appear by themselves. The fit check does not know what they are, and they are not in any BOM.

**Feature: `hardware()`, a library of real parts for the 3D script**
1. **Script API:** `hardware(kind, { size, length, head, at: [x, y, z], dir, board, name })` returns a reference part with real dimensions.
   - **Kinds:**
     - `screw`: M1.6–M4, heads pan / wafer / flat (countersunk) / socket.
     - `nut`, `washer`.
     - `standoff`: M-F, F-F, and the Würth SMD standoff 9774030243R.
     - `insert`: heat-set.
     - `pogo`: any height.
     - `magnet`: disc.
     - `spring_bar`.
     - `foam` / `tape` (w × l × t).
     - `gap_pad`.
     - `wire`: a path of points with an outer diameter, 30/28/26 AWG.
     - `battery`: already exists.
   - **Data:** a JSON table of sizes, such as M2 wafer head Ø4.6 × 0.8 or pan head Ø3.8 × 1.3, with an LCSC / AliExpress search key for each item.
2. **Automatic placement:**
   - `screwsAt(pcbHoles | refs, { length, head, from: 'top' | 'bottom' })` puts a screw in every PCB hole or screw boss, with the shank checked against the standoff or insert depth.
   - `screwBoss()` and `boardPosts()` can return their screws too, with `{ withScrews: true }`.
3. **Preview:** hardware in its own colour (steel grey, brass, pink foam). In the exploded view, screws move out along `dir`. A toggle shows or hides hardware.
4. **Fit check:**
   - **Collisions:** hardware is checked against printed parts, the PCB, components and the battery, for example a screw head under the battery or a shank longer than the standoff.
   - **Thread engagement:** reported per screw (mm in the thread). A warning appears below 1.5 × the pitch, or when the shank hits the bottom of a blind hole.
5. **BOM / order:**
   - Hardware goes into the "Hardware" section of the export README and the shopping-list BOM, with quantity, size and search links.
   - An assembly drawing (PNG/PDF) shows the parts in order: plates → board → screws → foam → battery → lid.
6. **MCP:** `set_enclosure_script` reports a `hardware` list with name, kind, size, qty, collisions and engagement. The new `get_hardware` returns the BOM.

**Test:** d8a138ad1747. Replace the hand-made `*_screw_M2x3` and `foam_2mm` parts with `hardware('screw', { size: 'M2', length: 3, head: 'wafer', … })` (×4, via TB) and `hardware('foam', { w: 20, l: 25, t: 2 })`. Then check:
- The screws show in the case preview.
- The thread engagement reads about 2.2 mm in the standoff.
- No screw collides with the battery.
- The README hardware list has 4 × M2×3 wafer screws and one 2 mm foam piece.

## Assembly-step drawings from the enclosure (like band_v8_assembly_section_B.png) (2026-11-16)

**Today:** the step-by-step assembly picture for v8 (4 panels, a to-scale side cut through section B, arrows, notes) was drawn by hand as SVG, outside CircuitPilot. The tool already knows every part, height and position, so it can generate this drawing itself.

**Feature: `assemblySteps()` in the enclosure script + an "Assembly" export**
1. **Script API:** `assemblySteps([{ title, show: [part names / 'hardware:*' / 'pcb:A'], add: [names], dir: [x,y,z], note: ['…'] }, …], { cut: { axis: 'x' | 'y', at, region }, view: 'section' | 'iso' | 'exploded' })`.
   - Each step shows what is already assembled in grey and what this step adds in colour.
   - An arrow along `dir` shows the insert direction: from the top, or from the skin side.
2. **Rendering:** 2×2 or N×1 panels, drawn to scale, with a scale bar and a title for each step.
   - **Section view:** a cut plane through the case, the same way the "Cut in half" preview cuts it, drawn as flat colours like the hand-made SVG:
     - case dark grey;
     - PCB green;
     - gold plates;
     - steel screws and standoffs;
     - orange battery;
     - pink foam;
     - white lids.
   - **Iso / exploded view:** uses the existing 3D preview renderer.
   - **Notes:** bullet text from `note` sits beside each panel. A footer line takes the warnings, for example "screws go in BEFORE the battery".
3. **Defaults with no `assemblySteps()` call**, guessed from the parts:
   1. Electrodes / plates.
   2. PCB and screws (from `hardware()`).
   3. Foam and battery.
   4. Lid(s) and strap.
4. **Exports:**
   - `diagrams/assembly_steps.png` and `.pdf` (A4 landscape).
   - The steps also go into the export README under "Assembly", and into the Documentation PDF.
5. **MCP:** `export_project` with `include: ['assembly']`. `view_design { view: 'assembly', step: n }` lets the AI check each panel.

**Depends on:** the hardware library (screws / foam / wires) and board regions (`placeBoard`, so board B is drawn in its real tilted place).

**Test:** d8a138ad1747. Write 4 steps that match the hand-made `band_v8_assembly_section_B.png`:
1. Bench: wires and battery.
2. Wrist plates in from the skin side.
3. Board B in from the top, then 4 × M2×3 screws.
4. Foam and battery, board A, then the lids.

Then compare the generated PNG with the hand-made one.

### Follow-up after board regions landed (2026-11-16)
- **Gap in the containment check:** `report.outside` (`not_enclosed`, shape3d.js ~2446–2463) still tests the flat panel.
  - `boardPts` uses `pcb.outline`, and the part points use board coordinates, with no `placeBoard` transform.
  - So d8a138ad1747 still reports `not_enclosed: PCB, H3, H4, J2` although board B is inside section B.
  - **Fix:** test each region at its placement, the way the collision check does at ~2355–2363, and report `PCB A` / `PCB B` separately.
- **detectBoards:** board A's region includes the small concave fillets at the tab base. The neck starts about 0.4 mm past the board edge, because the fillets widen the cross-section above 4 mm. The v8 script clips them away with `clipA`. Better: cut each region at the tab's own edge (where the cross-section first drops to the tab width), not at the 4 mm threshold.
- **Gap in the 3D viewer (the main one the user sees):** the Enclosure 3D view and the exported `images/enclosure.png` still draw the whole flat PCB, with its component models, from the layout. The `placeBoard` transforms never reach the viewer.
  - Only the script-side `PCB_A` / `PCB_B` parts (kind `board`) are placed. So in d8a138ad1747 a green strip of the flat board B still sticks up through lid B.
  - **Fix:** return the placements (board name → 4×4 matrix: evaluate the transform on unit axes) in the build result. The viewer then:
    - draws each region's slab and component models with that matrix;
    - hides the tabs;
    - stops drawing the flat panel when every board is placed.
  - The `kind: 'board'` parts are then only a fallback outline.

---

## 2026-12-16: problems from chest v9/v10, wrist band v17 and the JLC panel

Found while designing chest v9/v10, wrist band v17 and the merged JLC panel. Each item: problem, root cause (from the code; line numbers as of 2026-12-16), fix, files, priority.
**P1** blocks a correct order, **P2** wastes time, **P3** nice to have. "Dup" means an earlier item covers the same area.

### Summary

| # | Item | Prio | Overlaps |
|---|---|---|---|
| 7 | LCSC number does not match the value (L1 100 nH has the 150 nH part) | **P1** | new |
| 8 | No stock check at export (BMD101 at 0 stock, U2/U21 left off) | **P1** | `audit_design` has it, export does not |
| 6 | Footprint change keeps the old LCSC number | **P1** | new |
| 4 | Auto-started server.py opens the wrong projects.db | **P1** | Dup 1.2 (the fix there picked the AppData DB, which is the wrong one here) |
| 3 | 4-layer router uses only top and bottom; aQFN-73 cannot escape | **P1** | related to 2.2 (via in pad) |
| 10 | Same function, different LCSC across boards of one panel | **P1** | new |
| 9 | Suffixed refs ("R1-Fixed") on the silkscreen; `merge_pcb` regex bug makes them worse | P2 | related to 6 (silkscreen) |
| 1 | `place_footprints` moves parts with refine: false | P2 | related to 3 (placement) |
| 2 | `route_pcb` ignores `time_limit_s` on the first passes | P2 | Dup 1.3 / 2.6 (time, failure reasons) |
| 5 | `add_keepout` layer "all" reported as "top" | P2 | related to 2.1 |
| 12 | `check_enclosure` passes; JLC3DP flags walls < 0.8 mm | P2 | Dup B7 / F1 / F9 (marked done in 8.4; still misses small features) |
| 11 | No report of hidden bottom pads and their paste | P2 | new |
| 14 | Strap lug gap fixed in code, no fit allowance | P2 | related to F5 and the "open" row in 8.7 |
| 16 | EasyEDA 4-layer export: remaining gaps | P3 | new |
| 15 | No bare-PCB STL for fit tests | P3 | new |
| 13 | No metal SLM process (316L, Ti, Al) | P3 | related to F7 warnings |

---

### 7. LCSC number does not match the value (P1)
- **Problem:** L1 was "100 nH LQW18ANR10G00D" but carried C113131, which is LQW18ANR15G00D (150 nH). Nothing warned. JLC would have fitted the wrong inductor.
- **Root cause:** nothing compares the value with the LCSC part.
  - `Model.lcscOf(c)` (`js/model.js:362`) returns `c.lcscPart`, else the library part's number. It never looks at `c.value`.
  - `Exports.bomJlc()` (`js/exports.js:8`) writes Comment = `c.value` and LCSC = `lcscOf(c)` side by side, unchecked.
  - `update_component {lcsc_part}` (`js/engine.js:564`) checks only the format `C\d+`.
  - `jlcpcb_parts` (`js/engine.js:833`) already returns `part` (MPN), `package` and the description for a code. That is all the data needed.
- **Fix:**
  - New check `bom_check` (also run by `export_project` / `export_gerbers` with assembly files, and by `audit_design`). Fetch every LCSC code once with `jlcpcb_parts`. For each ref compare:
    - the value (parse R / C / L with units: 100n = 100 nH = 0.1 µH; tolerance and voltage when the description has them);
    - the MPN in the part's own name or value (here "LQW18ANR10G00D" vs MPN "LQW18ANR15G00D");
    - the package against the footprint (0402 / 0603 / SOT-23 …).
  - A mismatch is an **error** in the export result and in ORDER-README. The export needs `force: true` to go on.
  - `update_component {lcsc_part}` runs the same check at once and returns `warning: "C113131 is LQW18ANR15G00D 150 nH, value says 100 nH"`.
- **Files:** `js/model.js` (`lcscOf`), `js/exports.js` (`bomJlc`), `js/engine.js` (`update_component`, `match_jlcpcb_parts` ~1117, `export_project`), `js/audit.js` (online checks ~316), `mcp/circuitpilot-mcp.mjs` (`get_bom` 742).

### 8. BOM export does not warn about stock 0 (P1)
- **Problem:** BMD101 C2844765 had 0 stock. JLC dropped U2 / U21 from the assembly without saying so. Found only after the order.
- **Root cause:** the live stock check exists only in the Audit tab's "Check parts online" (`js/audit.js:316–331`, error `stock:<code>`). `export_project`, `export_gerbers`, `get_bom` and `Exports.bomJlc` never call it.
  - Side bug: the MCP `get_bom` (`mcp/circuitpilot-mcp.mjs:744`) groups by `c.lcsc`, not `Model.lcscOf(c)`. Its LCSC column is empty or wrong for parts whose number was set by `match_jlcpcb_parts` or `update_component {lcsc_part}`. `Exports.bom()` does it right.
- **Fix:**
  - Run the same stock query in the assembly exports (`check_stock`, default true; `boards: N` for the quantity).
  - Stock 0 → **error** "U2, U21: C2844765 BMD101 has 0 in stock, JLC will not place it". Stock < qty × boards → warning. Write both into ORDER-README with a ready `search_parts` suggestion.
  - Offline: say "stock NOT checked" in the result and in the README. Never stay silent.
  - Fix `get_bom` to call `Exports.bom()` (one code path).
- **Files:** `js/audit.js` (move the online stock part into a shared helper), `js/engine.js` (`export_project`, `jlcpcb_parts`), `mcp/circuitpilot-mcp.mjs` (`get_bom`, `export_gerbers`).

### 6. Footprint change keeps the old LCSC number (P1)
- **Problem:** `update_component {footprint}` 0603 → 0402 kept the 0603 LCSC number. The part was not re-picked or checked. The BOM would order a 0603 for a 0402 land.
- **Root cause:** `Model.updateComponent` (`js/model.js:317–324`) deletes `c.lcscPart` only when `c.type !== 'part'` (generic R / C / L). For a database part (`type: 'part'`, for example the Murata inductor), `lcscPart` stays. `lcscOf()` also falls back to the library part's own LCSC (`S.lib[c.lcsc].lcsc`), which is the old package. For generic parts the number is deleted but nothing picks a new one ("re-matched" in the comment only happens if someone runs `match_jlcpcb_parts` later).
- **Fix:**
  - On any footprint change, clear `lcscPart` for every type. Then re-match at once, the same way as `matchJlcpcb` for that one ref: same value, new package, in stock, Basic first. Return `{lcsc_old, lcsc_new, part, stock}`, or `lcsc: null` with "no match, pick one".
  - If the library part's package does not match the new footprint, say so ("U7 library part is MSOP-8, footprint now SOT-23-6").
  - Item 7's check catches what is left.
- **Files:** `js/model.js` (`updateComponent`, `lcscOf`), `js/engine.js` (`update_component` 561, `matchJlcpcb` ~1117).

### 4. Auto-started server.py opens the wrong projects.db (P1, dup 1.2)
- **Problem:** when nothing answers on :5173, the MCP starts `server.py` with `CP_DATA_DIR = %LOCALAPPDATA%\CircuitPilot` (old DB, 220 projects). The correct DB for this owner is `D:\PCB_Copilot\projects.db` (125 projects). Tools then fail with "No project df18a39b350e".
- **Root cause:**
  - `mcp/circuitpilot-mcp.mjs:52`: `DATA_DIR = CP_DATA_DIR || %LOCALAPPDATA%\CircuitPilot`. Line 112 passes it to the spawned `server.py`.
  - `store.py:10` defaults to the repo folder when `CP_DATA_DIR` is unset. A `python server.py` started by hand therefore uses `D:\PCB_Copilot`, and an auto-started one uses AppData. Two defaults, two databases.
  - `.mcp.json` sets only `CP_URL`.
  - The 1.2 fix made AppData the MCP default. For this owner that is the stale DB. The `projects_folder` note (line 665) is shown only in `start_here`, not when a project id is not found.
- **Fix:**
  - One source of truth: a small config file (for example `%LOCALAPPDATA%\CircuitPilot\data_dir.txt`, written by the app and by `server.py` on start). Both the MCP and `store.py` read it before falling back to a default.
  - Set `"CP_DATA_DIR": "D:\\PCB_Copilot"` in `.mcp.json` now (local change; ask the owner).
  - "No project X" error: add the DB path in use. Also check the other known DB and say "X is in <other path>: the server is on the wrong database".
  - Never auto-start a server on a different DB from the last one used without saying so in the result.
- **Files:** `mcp/circuitpilot-mcp.mjs` (`DATA_DIR`, `ensureApp`, `resolveProject`), `store.py` (`DB_PATH`), `server.py`, `.mcp.json`.

### 3. 4-layer router uses only top and bottom; aQFN-73 cannot escape (P1)
- **Problem:** on the 4-layer chest board, 11 nRF52840 (aQFN-73) nets failed with "no path even with other nets ignored". The inner layers are planes only, so the inner ball rows have no way out.
- **Root cause:**
  - `js/pcb.js:1953–1966`: on 4 layers, In1 / In2 are always solid planes (`planeMap`: In1 = GND, In2 = the largest power net). `R.planes` can rename them but not make them signal layers.
  - The router grid has 1 or 2 layers only: `const L = R.layers === 1 ? 1 : 2` (`js/pcb.js:2141`, also 2859). In1 / In2 never get tracks.
  - Via in pad is off by default (`noViaInPad`, see 7 Edit 4). The router's "last resort" via-in-pad applies only to large exposed pads (`p.ep`). A 0.25–0.3 mm aQFN land cannot take a 0.45 / 0.2 via anyway.
  - `failed_reason` (`reasonFor`, ~2693) says "blocked" but does not say "inner pins of a BGA/aQFN need via-in-pad or inner-layer routing".
- **Fix (in order of effort):**
  1. **Escape option:** `route_pcb {escape: {ref: "U1", mode: "via_in_pad"}}` (or `set_design_rules {viaInPad: "per_ref", viaInPadRefs: ["U1"]}`). Allow filled and capped via-in-pad only on that part's inner-row pads, with a small via (for example 0.25 / 0.15 mm, or whatever the fab allows for filled vias). Write a fab note: "via-in-pad, epoxy filled and capped (JLC option: check the price for 4 layers)". DRC stays strict for every other part.
  2. **Dog-bone fan-out** first, where the pitch allows it. The diagonal between staggered aQFN rows may fit a 0.2 mm via with 0.1 mm tracks under `jlcpcb_free_min`. Run it before the main route as a pre-pass, like `planeFanout`.
  3. **Inner signal layers:** `set_design_rules {layers: 4, stack: ["sig", "gnd", "sig+pwr", "sig"]}`. The grid becomes 3 or 4 layers. In2 becomes a mixed layer (power pour plus signal tracks), or In1 stays GND and In2 carries signals. Gerber / EasyEDA / DRC already know In1 / In2 as copper layers (`cuL`, line 262), so most of the work is in the grid router.
  4. **Plane split:** In2 split into regions per power net (+3V3 / VBAT / AVDD). Lower value for this problem, useful later.
  - `failed_reason` for pads inside a part's pad array: "inner pad of U1 (aQFN): needs escape {mode: 'via_in_pad'} or an inner signal layer".
- **Files:** `js/pcb.js` (`planeMap`, router grid ~2141–2790, `planeFanout` 2074, `reasonFor`, DRC via-in-pad, `rules()`), `js/engine.js` (`route_pcb`, `set_design_rules` schemas), `js/easyeda.js`, Gerber writer (~3834–3860).

### 10. Same function, different LCSC across boards of one panel (P1)
- **Problem:** in the merged panel, U7 (LTC6905) was C52140431 on one board and C7832 on the other. That means two Extended parts (two fees), and possibly the wrong part on one board.
- **Root cause:** `Pcb.mergeBoard` (`js/pcb.js:982`) copies board B's components with their own `lcscPart` / library part. Nothing compares them with board A's parts. No panel-level BOM check exists.
- **Fix:**
  - After `merge_pcb` / `make_panel`, and in the item 7 `bom_check`: group parts by (value, footprint), and by MPN when known. Report any group with more than one LCSC number: "U7 (board A) C52140431 vs U7_2 (board B) C7832, both LTC6905 SOT-23-5: use one".
  - Option `merge_pcb {unify_lcsc: true}`: take board A's number (or the in-stock / Basic one) for the matching parts of B.
  - In the export, also list the Extended-part fee per unique code, so a duplicate shows up as cost.
- **Files:** `js/pcb.js` (`mergeBoard`, `boardForMerge` 970), `mcp/circuitpilot-mcp.mjs` (`merge_pcb` 650), `js/exports.js`, `js/audit.js` ("BOM consolidation" already groups values: add LCSC).

### 9. Suffixed reference designators on the silkscreen (P2)
- **Problem:** refs such as "R1-Fixed", "U7-LTC6905" and "R16-Fixe1" were printed on the silkscreen.
- **Root cause:**
  - `update_component {new_ref}` (`js/model.js:325`) accepts any string. Refs like "R1-Fixed" got in through earlier edits (the AI used them as notes).
  - `mergeBoard` (`js/pcb.js:1016`) has a **regex bug**: `c0.ref.replace(/d+$/, '')` is missing the backslash. It strips trailing letter **d**, not digits. "R16-Fixed" → prefix "R16-Fixe" → `nextRef` → "R16-Fixe1". "R16" → prefix "R16" → "R161". The merge therefore makes odd refs out of normal ones too.
  - Silk labels print `c.ref` unless `c.pcb.silk.text` is set (`silkLabelsRaw`, ~3620).
- **Fix:**
  - Fix the regex: `/\d+$/`. On a clash, renumber to the next free number of the same letter prefix (`/^[A-Z]+/`).
  - `update_component {new_ref}` and `add_components`: refuse refs that do not match `^[A-Z]{1,3}\d+$` unless `allow_odd_ref: true`. Point to `set_silk_label` / a part note for descriptive text.
  - `audit_design` / `run_drc` warning "non-standard refs: R1-Fixed, U7-LTC6905 (printed on the silkscreen)". New tool `renumber_refs {refs | all, scheme: "by_position"}` cleans them up, nets kept.
- **Files:** `js/pcb.js` (`mergeBoard` 1016), `js/model.js` (`updateComponent`, `nextRef` 82), `js/engine.js`, `js/audit.js`.

### 1. `place_footprints` moves parts with refine: false (P2)
- **Problem:** parts given exact x / y in a batch `place_footprints {refine: false}` still moved. Workaround: `batch` of `place_footprint {lock: true}`.
- **Root cause:** `js/engine.js:763–787`.
  - `Pcb.legalisePlacement()` always runs, refine or not. Only the parts that are *not* listed are locked (`held`). The listed parts are free.
  - `legalisePlacement` (`js/pcb.js:4015`):
    - pushes overlapping parts apart with `separate()` at `max(0.4, partGap)` mm;
    - snaps connector-like parts (`edgeInfo`) to the nearest board edge;
    - clamps parts inside the outline (`edgeClearance + 0.3`);
    - runs a second `separate()`;
    - rounds every position to a 0.05 mm grid.
  - Tight intended spacing (0402 caps on a module pin, parts under a module) is "fixed" this way.
  - Also the schema contradicts itself: the description says "refine, default true", the property says "default false" (`js/engine.js:105`).
- **Fix:**
  - `refine: false` → the listed x / y / rot are kept exactly. Run only `checkPlacement` and report overlaps and edge problems; do not fix them.
  - New flag `legalise: "off" | "report" | "fix"` (default "report" when x / y are given, "fix" when only `edge` is given). `lock: true` per placement, as `place_footprint` has.
  - Grid snapping only with `snap: 0.05`.
  - Fix the description.
- **Files:** `js/engine.js` (`place_footprints` 105 / 763), `js/pcb.js` (`legalisePlacement` 4015, `separate`).

### 2. `route_pcb` ignores `time_limit_s` (P2, dup 1.3 / 2.6)
- **Problem:** `route_pcb` on all nets ran for more than 14 minutes, stuck on GND / +3V3. Workaround: route subsets of nets.
- **Root cause:** in `routeOnce` (`js/pcb.js:2643–2690`) the budget is checked only in the rip-up loop and before pass 2.
  - `commit()` checks the deadline only when `opt.deadline != null` (set by place-route, not by `route_pcb`). So **pass 1 and pass 2 route every net to the end**, whatever the budget.
  - `routeNet` has no time or expansion limit. A big multi-pin power net on a fine grid (0.05 mm for 0.1 mm rules) with pour cells (`job.pourCells`, "100k+ cells") can take minutes per net.
  - After `routeOnce`, `route()` (`js/pcb.js:2086`) adds more passes:
    - `planeFanout` twice on 4 layers;
    - up to 2 repair passes of 8–40 s each;
    - a clearance repair of 15 s;
    - full `connectivity()` / `drc()` runs between them.
  - None of these share one deadline.
- **Fix:**
  - One overall deadline in `route()`: `deadline = t0 + time_limit_s`. Pass it as `opt.deadline` to every `routeOnce`, `planeFanout` and repair. `commit()` always checks it.
  - Inside `routeNet`: check the deadline every N expansions and return "timed out" for that net. Also cap expansions per connection, so one power net cannot take everything.
  - Route power nets with planes / pours as "connect to pour or plane with a via" (fan-out), not as one Steiner tree over the whole board. On 4 layers GND / +3V3 should not be routed as tracks at all.
  - Report progress (`job_status` already gets `onProgress`): "routing GND 12/40 pins, 310 s".
- **Files:** `js/pcb.js` (`route` 2086, `routeOnce` ~2643, `routeNet` 2504, `planeFanout` 2074), `js/engine.js` (`route_pcb` 1016), `mcp/job-worker.mjs`.

### 5. `add_keepout` layer "all" reported as "top" (P2)
- **Problem:** `add_keepout {layer: "all"}` came back as layer "top", so it looked as if the inner planes were not cleared under the chip antenna.
- **Root cause:** reporting only. `addKeepout` (`js/pcb.js:336`) stores `layer: 'all'`. `koOn` (296) applies it to every layer, the Gerber planes (~3855) and the EasyEDA planes (`js/easyeda.js:318`) cut it out. But `get_pcb_layout` (`js/engine.js:758`) maps the layer as `both → both, B → bottom, anything else → top`, so `all`, `inner`, `In1` and `In2` all show as "top". The `addKeepout` result returns the raw object; the layout listing is where it is wrong.
- **Fix:**
  - Report the real layer names: `top | bottom | both | In1 | In2 | inner | all`.
  - Add `layers_cleared: ["F", "In1", "In2", "B"]` to the `add_keepout` result and to the layout listing.
  - Test: add a keep-out with "all", export the Gerbers, and check that In1 / In2 have the cut-out.
- **Files:** `js/engine.js` (`get_pcb_layout` 758), `js/pcb.js` (`addKeepout` 336).

### 12. Enclosure thin-wall check misses small features (P2, dup B7 / F1 / F9)
- **Problem:** `check_enclosure` (MJF, 1.0 mm minimum) passed, but JLC3DP's file check flagged "< 0.8 mm wall thickness". Probably the small ledge tabs or the edge fillets.
- **Root cause:** `dfmCheck` (`js/shape3d.js` ~571–600):
  - The sample spacing is `max(spacing, sqrt(area / cap))`. With `cap` 8000 (build) or 40000 (`check_enclosure`, `js/engine.js:684`) and spacing 0.4–0.6 mm, a 1 × 2 mm tab or a fillet band gets 0–2 samples.
  - Rays within 0.3 mm of an edge of 70° or more are skipped (to avoid rim and corner false hits). A small tab is almost all edge zone, so it is never measured.
  - Isolated thin strips count only as "edge lips" from 2 mm² up.
  - JLC measures per triangle (and colours whole faces by their thinnest point, see F9).
- **Fix:**
  - Adaptive sampling: at least k samples per connected face patch, plus samples on every small feature (`feature()` names, faces < 4 mm²).
  - For the skipped edge zones, measure the local solid thickness with a sphere / medial test instead of skipping it. A tab 0.7 mm thick is thin whatever the edge angle.
  - Second threshold: anything under the *service's* flag level (JLC3DP 0.8 mm) is an error, even when the process wall rule is 1.0.
  - Self-test: a 0.7 mm × 1.5 × 3 mm tab on a box must be reported.
  - Optional: run the same check on the exported STL triangles (what JLC sees), not only on the CSG mesh.
- **Files:** `js/shape3d.js` (`dfmCheck` ~571, `PROCESSES` 480), `js/engine.js` (`check_enclosure` ~684, `jlc3dp_quote` 620).

### 11. Report of hidden bottom pads and their paste (P2)
- **Problem:** JLC asked about the XIAO's bottom pads (BAT+ / BAT− / SWD under the module): are they soldered, and do they have paste? We answered by parsing the paste Gerber by hand.
- **Root cause:** no such report exists. The paste layer (`js/pcb.js:3823`) puts paste on **every** SMD pad of a side, with no per-pad paste flag and no "under the body" marker. The module body box is known (module table, `mech.body`, F17), but nothing compares the pad positions with it.
- **Fix:**
  - New tool `assembly_report {refs?}` (also a section of ORDER-README). For each part, list the pads that lie inside the body outline and not on its edge (bottom-terminated / hidden). Give each pad's net, size, and whether it has paste or a via near it. Also say if the pad is used at all (no net = could be left without paste).
  - Per-pad option `paste: false` (footprint or per ref: `update_component {no_paste: ["U1.BAT+"]}`), honoured by the paste Gerber and the EasyEDA export.
  - Ready answer text for JLC: "U1 has 6 bottom pads; BAT+ / BAT− connected and pasted; SWDIO / SWCLK / RST / GND unused, no paste".
- **Files:** `js/pcb.js` (`gerbers` paste ~3823, `padsOf`), part data (`mech.body`), `js/engine.js`, `js/exports.js` (README).

### 14. Strap lug gap fixed in code (P2, related to F5 / 8.7 "open")
- **Problem:** the v17 strap lugs printed loose at 21.0 mm and had to be patched in the script to 19.8 mm.
- **Root cause:** `K2.strapLugs` (`js/shape3d.js:2214`), style "pins": the lugs sit at `±(strap/2 + 1.6)` with a fixed 3.2 mm width, so the gap between them is exactly `strap`, with no fit allowance for the process. There is no separate lug-gap value. Lug width (3.2), spring-bar offset (5 mm) and slot clearance (`strap + 1`) are fixed numbers. The templates expose only `strap` (`js/shape3d.js:1488`).
- **Fix:**
  - `strapLugs({strap, lugGap?, lugW, barOffset, fit})`. Default `lugGap = strap − fitFor(process)`, so the gap is a little under the strap width and the spring bar is held. MJF shrink and tolerance in `PROCESSES` (fit 0.3); a per-process fit value for lugs (for example MJF −0.2, SLA −0.1).
  - Template vars: `strap`, `lugGap`, `lugW`, `barHole`, `barOffset`, so `set_enclosure_script {vars: {lugGap: 19.8}}` works.
  - Write the measured lug gap into the fit report: "lug gap 19.8 mm for a 20 mm strap".
- **Files:** `js/shape3d.js` (`strapLugs` 2214, templates ~1487–1505, `PROCESSES` 480).

### 16. EasyEDA 4-layer export: remaining gaps (P3)
- **Done** (7104d2e, 9e52291, fe85b1f): Inner1 / Inner2 layers, one plane area per board of a panel, filled to match the Gerber anti-pads, inner keep-outs cut out, valid hole-free fill pieces.
- **Still open:**
  - The export notes say "do not press Shift+B". A refill in EasyEDA uses EasyEDA's own rules and can differ from the Gerbers. Write the rules JSON so a refill gives the same result, or lock the areas.
  - On a panel, EasyEDA shows GND / power as disconnected between the boards (each board has its own plane). It is noted, but DRC in EasyEDA then shows errors. Mark the tab as a net tie, or say exactly which errors to ignore.
  - Import (`js/easyedapro.js:8, 408–412`) still drops inner-layer copper ("CircuitPilot boards are 2-layer"). A 4-layer round trip loses In1 / In2.
  - No inner signal tracks yet (see item 3). When the router can use In1 / In2, the export must map signal tracks there too; the layer mapping is ready.
  - No automated check: a test that compares the EasyEDA inner fill with the Gerber In1 / In2 (area within 1 %).
- **Files:** `js/easyeda.js`, `js/easyedapro.js`, `js/pcb.js` (`pourFillPieces`).

### 15. Bare-PCB STL for fit tests (P3)
- **Problem:** to test the fit of the case before the boards arrive, we needed an STL of the bare PCB (outline × thickness, holes, no parts). A Python script had to make it.
- **Root cause:** none of the exports write it. The 3D kit already builds the board slab (`board()` / `pcbOutline()` in the enclosure script, `boardThickness()` in `js/pcb.js`), but only as a preview or reference part.
- **Fix:** `export_enclosure {include: ["pcb_stl"]}` or a new `export_pcb_3d {format: "stl" | "step", parts: false | "boxes", board: "A"}`. Write the outline with holes and the slots / tabs × board thickness. Options: part boxes (for a fit test with the real heights), one file per region of a panel, and a 0.1–0.2 mm shrink option for a printed dummy.
- **Files:** `js/shape3d.js` (kit `board()`, `exportPack`), `js/pcb.js` (`boardPoly`, `boardRegions`, `boardThickness`), `mcp/circuitpilot-mcp.mjs` (`export_enclosure`).

### 13. Metal SLM process (P3)
- **Problem:** no way to design or check a metal-printed case (JLC3DP SLM 316L, TC4 titanium, Al 6061 / AlSi10Mg).
- **Root cause:** `PROCESSES` (`js/shape3d.js:480`) has only mjf, sls, sla and fdm. `jlc3dp_quote`'s material table (`js/engine.js:620`) has no metals. The export warnings (`exportPack`, ~1261) know about radios and skin, but only for paint and resin.
- **Fix:**
  - Add `slm-316l`, `slm-ti`, `slm-al` with wall, hole, gap, fit and min box from JLC3DP's limits (look them up before coding), plus density for the weight.
  - **Warnings:**
    - antenna inside a metal frame (any radio module + a metal process): the case is a Faraday cage. Needs a non-metal window over the antenna end, or the antenna outside.
    - metal case touching skin electrodes: it shorts the ECG / HBC electrodes together and to the body. Needs insulation or a gap; the electrode check should treat the case as a conductor.
    - metal touching the PCB or the battery: shorts. Needs a liner or standoffs.
    - weight per material.
- **Files:** `js/shape3d.js` (`PROCESSES`, `DENSITY` 1702, `exportPack`), `js/engine.js` (`jlc3dp_quote`).

### Suggested order (2026-12-16 items)
1. **The BOM checks: 7, 8, 6, 10.** They share one online lookup and one `bom_check`, and stop wrong or missing parts at JLC.
2. **4** (database). A small change; it stops "missing" projects and work saved to the wrong DB.
3. **2** (one deadline) and **1** (placement kept). Both are small, local changes.
4. **3** (aQFN escape). Start with via-in-pad per ref and the dog-bone fan-out; inner signal layers after that.
5. **5, 9** (the regex fix first), **12, 11, 14**.
6. **16, 15, 13**.

### Status (2026-12-16, same day): what is in the tools now

Stock problems are **warnings only** (the owner's rule), never a blocked export. Every online lookup has a hard time limit (BOM check 10 s in `export_project`, 6 s in the app's export, 6 s after `update_component {lcsc_part}`); offline, the result says "NOT checked" instead of waiting.

| # | Now | Tested on |
|---|---|---|
| 7 | `bom_check` tool: value (R / C / L in SI units), part number in the value and package against the LCSC catalogue entry. 6 lookups at a time from one queue, so a slow answer holds up only itself | Band v17 with a stubbed catalogue: "L1: value 100 nH LQW18ANR10G00D but C98088 is LQW18ANR15G00D 150 nH" |
| 8 | Stock 0 and low stock (`boards`, default 5) as warnings in `bom_check`, `jlcpcb/BOM-CHECK.txt`, ORDER-README and the `export_project` result (`bom_warnings`). `get_bom` now uses `Exports.bom()` (LCSC from `lcscOf`) | "U2: C2844765 BMD101 has 0 in stock — JLCPCB will leave it off the assembly" |
| 6 | Footprint change clears the old LCSC number for every part type (`lcscCleared`). Generic R / C / L get a new in-stock part for the new package straight away (10 s max); database parts get a note to pick one | R6 0603 → 0402 on band v17: old number removed, note returned in 56 ms |
| 4 | MCP default database = `projects.db` next to `server.py` when it exists (same as `store.py`), else AppData. `mcp-state.json` stays in AppData. "No project X" names the database in use and the other one | code only (no server restart here) |
| 3 | Rule `viaInPadRefs: ["U1"]`: vias allowed in that part's pads (router + DRC), one DRC warning "order filled + capped vias". `failed_reason` suggests it for inner pads of dense chips (24+ pads) | Chest v10: the hint appears for 15 nets. **But** on v10 the bottom skin electrode E2 (HBC_TX) lies under U1, so a through-via in any U1 pad shorts to it. That board needs blind vias / inner-layer signals (still open) or a smaller E2 |
| 10 | `bom_check` and `merge_pcb` warn when the same value + package has different LCSC numbers | Panel: "R6 C23164 vs R7 … C23182" |
| 9 | `merge_pcb` renumbers clashes by letter prefix (regex fixed); `update_component {new_ref}` refuses refs with extra text (unless `allow_odd_ref`); `renumber_refs` tool; `bom_check` lists odd refs | Panel: 16 odd refs found, `renumber_refs` → R222… |
| 1 | `place_footprints`: parts with x / y stay exactly there (`legalise: "report"`, the default then); `legalise: "fix"` or `refine: true` moves them; per-placement `lock` | Band v17: a part moved by 0.37 mm stays at 22.77 |
| 2 | One deadline for the whole `route` call (fan-out at most 30 % of it, every pass and repair stops at it); nets not tried get "time limit reached … route it on its own"; `stages_s` in the result | Chest v10, `time_limit_s: 20`: 22.5 s (was 38 s; full runs went past 14 min). `route_pcb` adds ~5 s for its final DRC on 4-layer boards with pours |
| 5 | Keep-outs report `top / bottom / both / In1 / In2 / inner / all` and `layers_cleared` | Panel: "all" → F, B, In1, In2 |
| 11 | `assembly_report` (pads under a part, net, paste, ready answer text), `set_pad_paste` (paste Gerber follows it), `jlcpcb/HIDDEN-PADS.txt` in exports | Band v17: "U1 has 4 pads under the part: U1.18 (GND), U1.19 (VBAT), U1.20 (GND) pasted; U1.17 unused, pasted" |
| 15 | `export_pcb_3d {out_dir, shrink, board}`: bare PCB STL (outline × thickness, mounting holes) | Band v17: 35.8 × 35.8 × 1 mm |
| 12 | Process `flag` level (MJF / SLS 0.8 mm): small features near edges (tabs, fillets, 0.2–2 mm²) under it are now reported as thin; a check stopped by its time limit is a warning, not a silent pass | Round-watch template: a 0.63 mm spot reported |
| 13 | Processes `slm-316l`, `slm-ti`, `slm-al` (walls, density, build volume; `jlc3dp_quote` materials `316l`, `ti`, `al`). Warnings: Faraday cage over the radio, metal shorting skin electrodes, metal touching PCB / battery. The limits are typical values, to be checked against JLC3DP's table | Round-watch template in 316L: the three warnings appear |
| 14 | `strapLugs {lugGap, lugW, barOffset, fit}`; templates write `lugGap = strap − 0.2` (process `lugFit`) as a var | Template: `const lugGap = strap - 0.2` |
| 16 | Unchanged (gaps listed above) | — |

**Still open:** inner-layer signal routing / blind vias (item 3 option 3, needed for chest v10); EasyEDA import of inner copper (16); `route_pcb`'s final DRC time on big 4-layer boards.

## 2026-12-17: five big features

| Feature | Tools / rules | Tested on |
|---|---|---|
| **Inner-layer routing, blind vias, fan-out** | `set_design_rules {innerSignals: ["In1"] \| true, blindVias: true}` (4 layers). The router uses up to 4 layers; a plane layer with tracks is cleared around them in its Gerber. Blind vias top↔In1 and In2↔bottom (one drill file per layer pair, `board-F_Cu-In1_Cu-1-2.drl`); plane fan-out uses them too. `fanout_part {ref}` puts a via in every inner pad of a dense chip (blind where possible, never on an antenna feed) and adds the part to `viaInPadRefs`; vias in such pads may overhang the pad | Chest v10: 26 blind vias top→In1, no short to the skin electrode E2 under U1, DRC adds no new errors; 47 → 53 of 70 nets routed. The rest of v10 is limited by placement (C36/C42 0.1 mm apart, crowded GND pads), not layers |
| **Out-of-stock replacements** | `find_replacements {refs?, boards, apply}`: same package + same value (R / C / L) or same part family, enough stock for the boards; `apply` sets the LCSC number. Offline: nothing changes | Stubbed catalogue: 150 nH 0603 out of stock → in-stock 150 nH 0603 picked; 100 nH and 0402 parts rejected |
| **Ready to order** | `order_check` (engine, app + MCP): ERC, DRC, unrouted (blockers); BOM, stock + replacements, hidden pads, blind / via-in-pad notes, enclosure, live price (warnings). `ready_to_order` (MCP): the check, then `export_project` with `ORDER-CHECKLIST.md`, skipped when there are blockers unless `force` | Band v17: network that never answers → verdict in 8 s with a "NOT checked" list; offline 1.6 s |
| **Design families** | Shared block library in `%LOCALAPPDATA%\CircuitPilot\blocks`: `save_block` (tags member parts, revision per save), `list_blocks`, `insert_block`, `sync_block {name, apply}` (value, footprint, LCSC, DNP; wiring differences listed), `compare_designs {a, b}` (parts, moves, pin connections, renames, board, copper, enclosure) | Band v17 LTC6905 block: rev 2 value + LCSC applied, a broken connection inside the block reported; inserted copy into chest v10 keeps the tags |
| **Panel builder** | `build_panel {name, boards: [project \| {project, pcb, copies}], side, gap, tab, coupon, align_parts}` → a NEW project (sources untouched), break-off tabs, optional test coupon (track widths + via chain), one LCSC number per value + package, combined BOM | 2 × band v17 + coupon: 128 × 36 mm, R24/R36/R52 aligned to one number, DRC adds nothing |

Not done: EasyEDA export keeps blind vias as through vias (noted in `EASYEDA-DRC-NOTE.txt`); buried In1↔In2 vias; electrode / body checks (dropped from this round).
