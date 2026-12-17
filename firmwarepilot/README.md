# FirmwarePilot

Starter firmware from a PCB design. FirmwarePilot is a companion to CircuitPilot: it reads the netlist and BOM that CircuitPilot exports, works out which MCU pin goes where, and writes a PlatformIO / Arduino project that builds. It also has a small IDE in the browser to edit, compile and upload the code over a serial port.

## What goes in, what comes out

In:
- the netlist and BOM from CircuitPilot (`.net` and `-bom.csv` from `export_project`, or the `.circuit.json`, or an EasyEDA netlist JSON);
- the MCU type: ESP32-C3, RP2040 or nRF52;
- a short goal, for example "stream ECG over BLE at 250 Hz".

Out, as a PlatformIO project:
- `include/design_pins.h`: one `PIN_<NET>` name per connected MCU pin, taken from the netlist;
- `include/drivers/`: a driver for each part it knows (ECG front ends, IMU, PPG, temperature, flash, LEDs, analog inputs);
- `src/main.cpp`: streams the data over BLE (Nordic UART Service) or USB serial;
- `src/selftest.cpp`: checks every rail, bus and sensor and prints PASS / FAIL / SKIP;
- `README.md` with the pin table and the things to check, `plan.json`, `build_report.json`.

## Run it

```
pip install -r requirements.txt
python server.py
```

Then open http://127.0.0.1:8765. The first compile for an MCU family downloads its compiler and Arduino core (several minutes, about 1 GB per family).

Command line, without the web page:

```
python -m fp.cli samples/nrf52_ecg/* --mcu nrf52 --goal "stream ECG over BLE at 250 Hz" --out out/band
```

`--llm stub` runs offline with the templates only. With Claude (`ant auth login`, or `ANTHROPIC_API_KEY`), the model refines the plan, writes drivers for parts that have no template, and fixes compiler errors until the project builds.

## The IDE

The IDE tab does what the Arduino IDE does, on the generated project or on a blank sketch:
- edit the files (Ctrl+S saves);
- Compile, with errors as links to the file and line;
- Upload over a serial port (pick the port, or leave it on automatic);
- serial monitor, with a send box and a baud rate;
- Boards: search every board PlatformIO has with an Arduino core and switch the project to it; the board support package installs on the first compile;
- Libraries: search the PlatformIO registry (it holds the Arduino libraries) and add one to the project.

The server listens on 127.0.0.1 only, because it runs compilers and opens serial ports of the PC it runs on. Compile and upload need that local server; a page hosted on a website cannot reach a serial port through it.

## Upload from the browser

**Browser upload** in the IDE sends the last build from the browser itself (Chrome or Edge):
- ESP32: over Web Serial with esptool-js (bootloader, partition table and program);
- RP2040 and nRF52: as a UF2 file. The dialog restarts the board into its bootloader (1200 baud signal) and saves the file to the drive that appears.

## Live data and update over BLE

`web/live.html` (the **Live data** button in the IDE, in CircuitPilot's Firmware window, on pcbgo.site and in the PCBgo Android app):
- connects to a board over BLE (Nordic UART Service) or USB serial, asks it to describe its streams, and plots each stream;
- records to a CSV file;
- updates the firmware over BLE. ESP32: the running firmware takes `firmware.bin` over the data link and checks it before it restarts. nRF52: the firmware's DFU service restarts the board into its bootloader, which takes the DFU package (`firmware.zip`).

In a browser it uses Web Bluetooth and Web Serial. The PCBgo app has no Web Bluetooth in its WebView, so it offers the phone's own Bluetooth to the page (`android/.../BleBridge.java`). Demo shows the page without a board.

Not tried on hardware yet: the plots, CSV, both update paths and the UF2 writer were tested against simulated boards.

## Examples

`examples/` holds three generated projects, one per MCU family, made from the designs in `samples/`:

| Example | Board | Parts | Goal |
|---|---|---|---|
| `nrf52_ecg` | XIAO nRF52840 (sample netlist) | BMD101, MAX30205, LSM6DS3TR-C, W25Q128, LED | stream ECG over BLE at 250 Hz |
| `esp32c3_ppg` | XIAO ESP32-C3 (sample netlist) | MAX30102, LSM6DS3TR-C, WS2812 | stream PPG and motion over BLE at 100 Hz |
| `rp2040_ecg` | Raspberry Pi Pico (sample netlist) | ADS1292R, LSM6DS3TR-C, LED | stream 2-channel ECG over USB serial at 500 Hz |

## Add a part or a board

The knowledge base is two JSON files in `fp/kb/`: `parts.json` and `mcus.json`. A part entry gives the names to match, the pin table, the signals the driver needs, the I2C address rule and a short register summary. Its driver is one header in `fp/templates/drivers/`. Your own entries can also go in `fp/kb/user/`, one JSON file each.

## Limits of this version

- One instance per driver type (two IMUs of the same kind: the first one gets the driver).
- MCU modules only (XIAO nRF52840, XIAO ESP32-C3, Raspberry Pi Pico). A bare chip needs its pin table added to `mcus.json`.
- The code is compiled, not run on hardware. Run the self-test on the real board first.

Design documents: [docs/DESIGN.md](docs/DESIGN.md), [docs/PROMPTS.md](docs/PROMPTS.md), [docs/MVP_PLAN.md](docs/MVP_PLAN.md).
