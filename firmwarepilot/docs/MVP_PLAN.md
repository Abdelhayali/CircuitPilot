# MVP plan, 4 weeks

Where it stands: the skeleton for all four weeks is in this folder and runs. The plan below is what turns it from "builds" into "trusted on a real board".

## Week 1: inputs and the pin map

Goal: any CircuitPilot export gives a correct plan.

- Parser: `.net`, BOM CSV, `.circuit.json`, EasyEDA netlist JSON. *(done)*
- Part identifier and planner: pins, rails, buses, addresses, dividers, conflicts. *(done)*
- Add to CircuitPilot's export: pin names in the netlist, so bare MCUs and unknown parts need no pin table.
- A "Firmware" button in CircuitPilot that sends the open design to FirmwarePilot (and an MCP tool, `generate_firmware`).
- Tests: 10 real designs from the project database, plan checked by hand once and then frozen as expected output.

Done when: the pin map of the 10 designs matches the schematic with no manual edits.

## Week 2: knowledge base and drivers

Goal: the common wearable and sensor parts have a tested driver.

- Knowledge base to about 40 parts: the ones most used in the CircuitPilot database first (count them from the BOMs).
- MCU boards: add ESP32-C3-MINI-1 and SuperMini, XIAO RP2040, Pico W (BLE), bare nRF52840 and RP2040 chips.
- Several instances of one driver (two IMUs).
- Datasheet retrieval: a script that turns a datasheet PDF into a knowledge base entry draft (register table, addresses) for review; entries stay small and curated.
- Hardware check: self-test and app run on one real board per MCU family.

Done when: the three example projects pass their self-test on real hardware.

## Week 3: the LLM steps and the fix loop

Goal: parts without a template get a working driver, and builds repair themselves.

- Run the four prompts on the 10 test designs with Claude; measure: builds on first try, builds after the loop, rounds needed, tokens per design.
- An eval set: for each design, a goal and checks on the result (builds, uses only `PIN_` names, expected drivers present, self-test covers every part).
- Prompt caching across the steps of one job; a token and cost line in the build report.
- Container sandbox for the build (see DESIGN.md section 5), for the hosted version.

Done when: 9 of 10 designs build after the loop, and the eval runs in CI.

## Week 4: the IDE and release

Goal: a user never needs another tool between the PCB and a running board.

- IDE: editor, compile, upload, serial monitor, boards, libraries. *(done)*
- Editor upgrade (syntax colours, find), a serial plotter for the stream frames, a self-test panel that shows PASS / FAIL rows from the monitor.
- Upload from a hosted page with Web Serial (ESP32 first), so the website works without the local server.
- Bundle with the CircuitPilot Windows app; first-run download of toolchains with a progress bar.
- Docs, a 2-minute demo video, release.

Done when: a new user goes from a CircuitPilot design to a passing self-test on their board in under 15 minutes.

## Risks

| Risk | What limits it |
|---|---|
| A wrong pin map damages trust at once | The pin map never comes from the model; warnings when a net name and a pin function disagree. |
| A model-written driver has wrong registers | `UNVERIFIED` marks, the self-test reads the ID register of every part, curated entries for common parts. |
| Toolchain downloads are slow and large | Cache per family, install on first use, show progress. |
| Boards with pins shared between buses | Detected in the plan; the app uses one bus, the self-test checks each in turn. |
