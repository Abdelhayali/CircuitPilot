# Prompt templates

The templates are the files in `fp/prompts/`; the code loads them from there, so this page and the running tool cannot drift apart. Text in `{braces}` is filled in by `fp/pipeline.py`.

| Step | File | Effort | Input | Output |
|---|---|---|---|---|
| all | `system.md` | | the project layout rules | |
| identify parts | `identify.md` | medium | parts the knowledge base does not have, with the net on every pin | JSON: what each is, its bus, whether it needs a driver, pin roles, confidence |
| plan | `plan.md` | medium | the goal and `plan.json` | JSON: stream rates, which parts are in the app, transport, notes |
| generate code | `codegen.md` | high | goal, plan, knowledge base entries, the template project, parts that need a driver | changed or new files |
| fix build errors | `fix.md` | high | compiler errors, the files they point at and their headers, attempt number | changed files |

Model: `claude-opus-5-5` (set `FIRMWAREPILOT_MODEL` to change it). Requests stream, use adaptive thinking, and cache the system prompt. A refusal or a cut-off answer stops the step with a message; the pipeline then keeps the template code.

## How the prompts are built

- The model is told what the tool is and how the project is laid out, and why: `PIN_` names only, because the pin map comes from the netlist and a wrong number damages nothing in a compile but everything on a board.
- It gets facts, not guesses: the plan JSON, the register summary of every part on the board, the real files.
- It is told what to do when it does not know: mark the line `// UNVERIFIED: check against the datasheet`.
- Files come back in a plain block format (`=== FILE: path ===` ... `=== END ===`), which survives C code better than JSON strings do. Paths that leave the project are dropped, and `include/design_pins.h` from the model is always thrown away.

## system.md

```
You are the firmware engineer inside FirmwarePilot. FirmwarePilot turns a finished PCB design (netlist and BOM
from CircuitPilot) into starter firmware that builds with PlatformIO and the Arduino framework.

How the generated projects are laid out, which you must keep:
- include/design_pins.h holds one PIN_<NET> macro per connected MCU pin. It is made from the netlist. Never edit
  it and never write a pin number anywhere else; use the PIN_ names.
- include/design_config.h maps each driver to its pins, I2C address and rate.
- include/hal.h hides the differences between the MCU families ... Drivers use these, never Wire or SPI directly.
- include/transport.h sends bytes over BLE (Nordic UART Service) or USB serial.
- include/drivers/<name>.h is one header-only driver per part ... begin(), end(), update(), selftest(), read().
- src/main.cpp is the streaming app; src/selftest.cpp prints PASS / FAIL / SKIP for every rail, bus and sensor.

The hardware is fixed ... say so in a comment and in notes instead of pretending it works.
Register addresses ... mark the line with // UNVERIFIED: check against the datasheet.
When you return files, use exactly this form ... === FILE: relative/path === ... === END ===
```

## identify.md

```
These parts of the design are not in the local knowledge base. For each one, say what it is and whether
firmware has to talk to it.

MCU family: {family}
Parts (reference, value, LCSC number, and the net on every pin):
{parts}

Answer with one JSON object and nothing else:
{"parts": [{"ref", "what", "class", "bus", "needs_driver", "signals": {"<pin>": "<role>"}, "confidence", "why"}]}
```

## plan.md

```
Here is the generation plan FirmwarePilot worked out from the netlist, and the user's goal. Check it against
the goal and return the changes it needs.

Goal: {goal}
Plan (JSON): {plan}

What you decide: which streams the goal needs and at what rate; which parts must be in the app when two buses
share a pin; whether the transport fits; anything in the goal the board cannot do.

Answer: {"streams": [{"ref", "rate_hz", "in_app"}], "transport": "ble | serial", "notes": [...]}
```

## codegen.md

```
Write the firmware for this board.

Goal: {goal}
Plan (JSON): {plan}
Knowledge base entries for the parts on the board: {knowledge}
The project as the template generator made it ...: {files}

1. Make src/main.cpp do what the goal asks ...
2. Write a driver in include/drivers/ for each part in needs_driver ...
3. Make src/selftest.cpp check each of those parts too.

Parts that still need a driver: {needs_driver}
Return only the files you changed or added.
```

## fix.md

```
The project does not build. Fix it.

Board: {board}
Build environment that failed: {env}
Attempt {attempt} of {max_attempts}.
Compiler errors: {errors}
The files the errors point at, and the headers they include: {files}

Fix the cause of each error. Keep the layout rules ... include/hal.h is the place for anything that differs
between cores. Return only the files you changed.
```

The loop ends when both programs (`app` and `selftest`) build, when the model returns no change, or after 4 rounds; the build report says which.
