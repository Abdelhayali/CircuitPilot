# FirmwarePilot design

## 1. Architecture

```mermaid
flowchart TD
    CP[CircuitPilot<br/>export_project: .net, -bom.csv] --> UI
    UI[Web UI<br/>Generate tab + IDE tab] -->|REST, WebSocket| API[FastAPI backend<br/>server.py]

    subgraph Pipeline [fp/pipeline.py]
        P1[1 parse<br/>netlist.py] --> P2[2 identify parts<br/>identify.py]
        P2 --> P3[3 plan<br/>plan.py]
        P3 --> P4[4 generate<br/>generate.py]
        P4 --> P5[5 LLM code step<br/>llm.py]
        P5 --> P6[6 compile<br/>build.py]
        P6 -->|errors| P7[7 LLM fix step]
        P7 --> P6
        P6 -->|builds| OUT[Firmware project<br/>+ build_report.json]
    end

    API --> P1
    KB[(Knowledge base<br/>fp/kb/parts.json, mcus.json<br/>fp/templates/drivers)] --> P2
    KB --> P3
    KB --> P4
    KB --> P5
    LLM[Claude<br/>claude-opus-5-5] -.-> P2
    LLM -.-> P3
    LLM -.-> P5
    LLM -.-> P7
    PIO[PlatformIO<br/>compilers, Arduino cores, libraries] --> P6

    subgraph IDE [IDE services in server.py]
        E1[files: read, write, zip]
        E2[compile / upload tasks]
        E3[serial ports + monitor]
        E4[boards + libraries]
    end
    API --> IDE
    E2 --> PIO
    E4 --> PIO
    E3 --> SER[Serial port] --> BOARD[The board]
    E2 --> SER
    OUT --> E1
```

Dotted lines are optional: the pipeline gives a complete project without the LLM (offline mode). The LLM improves three things: it names parts the knowledge base does not have, it fits the plan to the goal, and it writes and repairs code.

Why this split. Pin maps and bus wiring are facts in the netlist, so code works them out; a model guessing a pin number is the most expensive kind of mistake on a board. The model gets the open-ended part: what the goal means, drivers for parts nobody wrote a template for, and compiler errors.

## 2. Modules

| Module | File | Job |
|---|---|---|
| Netlist parser | `fp/netlist.py` | Reads `.net` (KiCad style, as CircuitPilot writes it), CircuitPilot and JLCPCB BOM CSV, `.circuit.json`, EasyEDA netlist JSON into one `Design`. |
| Part identifier | `fp/identify.py` | Matches each part to the knowledge base by LCSC number, then by name. Finds the MCU. Lists what it does not know. |
| Planner | `fp/plan.py` | Pin map, rails, buses, I2C addresses from strap pins, voltage dividers, shared-pin conflicts, RP2040 pin-function check, streams and rates from the goal. |
| Generator | `fp/generate.py` | Writes the PlatformIO project from the plan and the driver templates. Same plan, same files. |
| Knowledge base | `fp/kb/*.json`, `fp/templates/` | Part entries (pins, signals, registers), MCU boards (pin tables, PlatformIO settings), driver headers, one HAL and one transport per MCU family. |
| LLM steps | `fp/llm.py`, `fp/prompts/*.md` | `ClaudeLLM` and `StubLLM` behind one `ask()`; prompt templates; parsing of returned files. |
| Build | `fp/build.py` | Runs PlatformIO: compile, upload, ports, boards, libraries. Parses compiler errors and sizes. |
| Pipeline | `fp/pipeline.py` | Runs the steps in order, reports progress, runs the compile-fix loop (4 rounds by default). |
| CLI | `fp/cli.py` | The pipeline from a terminal. |
| Backend | `server.py` | FastAPI: generator jobs, project files, compile and upload tasks, serial monitor (WebSocket), boards, libraries. |
| Web UI | `web/index.html` | One page, no build step: Generate tab and IDE tab. |

## 3. Data formats

### 3.1 Design (output of the parser)

```json
{
  "name": "ECG_Patch_nRF52",
  "sources": [{"file": "ECG_Patch_nRF52.net", "kind": "kicad-netlist"}, {"file": "ECG_Patch_nRF52-bom.csv", "kind": "bom"}],
  "components": [{"ref": "U2", "value": "BMD101", "footprint": "LCSC:C2844765", "lcsc": "C2844765", "type": "part"}],
  "nets": {"ECG_TX": ["U2.5", "U1.8"]},
  "pin_names": {}
}
```

### 3.2 Part identity (output of the identifier)

```json
{
  "mcu": {"ref": "U1", "kb": "xiao_nrf52840", "name": "Seeed XIAO nRF52840 (Sense)", "family": "nrf52", "how": "lcsc"},
  "parts": [{"ref": "U2", "kb": "bmd101", "class": "ecg", "bus": "uart", "driver": "bmd101", "how": "lcsc"}],
  "unidentified": [{"ref": "U3", "value": "LTC6905CS5-133", "lcsc": "C689608", "pins": 5}],
  "passives": 44
}
```

`how` is `lcsc`, `name` or `type`: an LCSC match is the strongest.

### 3.3 Knowledge base entries

Part (`fp/kb/parts.json`):

```json
"max30205": {
  "name": "Maxim MAX30205 body temperature sensor",
  "class": "temp", "bus": "i2c", "driver": "max30205",
  "match": ["MAX30205"], "lcsc": ["C476171"],
  "pins": {"1": "SDA", "2": "SCL", "5": "A2", "6": "A1", "7": "A0", "8": "VDD"},
  "signals": {"SDA": {"macro": "SDA_PIN", "role": "i2c_sda"}, "SCL": {"macro": "SCL_PIN", "role": "i2c_scl"}},
  "power": ["VDD"],
  "i2c": {"base": "0x48", "bits": ["A0", "A1", "A2"]},
  "stream": {"channels": ["temp_centi_c"], "native_hz": 20, "default_hz": 1},
  "registers": "Temperature reg 0x00: 16 bits, MSB first, 0.00390625 C per LSB.",
  "datasheet": "https://..."
}
```

- `pins`: part pin number to function name. When a function is missing, the planner falls back to the net names on the part (`SDA`, `MOSI` ...).
- `signals`: the functions the driver needs, the macro each becomes in `design_config.h`, and the role on the MCU side. Roles: `i2c_sda`, `i2c_scl`, `spi_sck`, `spi_mosi`, `spi_miso`, `spi_cs`, `uart_rx`, `uart_tx`, `gpio_in`, `gpio_out`, `adc`.
- `i2c.bits`: address pins, least significant first; the planner reads GND or a rail on each from the netlist.
- `registers`: the short register summary the LLM gets (the retrieval step: entries are small, so the whole entry of each part on the board is sent).

MCU board (`fp/kb/mcus.json`): `family`, `match`, `lcsc`, `pio` (platform, board, framework, extra lines), `features` (`ble`), `pins` (module pin number to `expr`, `port`, `adc`), `power_pins`.

### 3.4 Generation plan (`plan.json` in every project)

```json
{
  "design": "ECG_Patch_nRF52",
  "mcu": {"ref": "U1", "kb": "xiao_nrf52840", "family": "nrf52", "pio": {"platform": "...", "board": "xiaoblesense"}},
  "goal": {"text": "stream ECG over BLE at 250 Hz", "rate_hz": 250, "transport": "ble", "classes": ["ecg"]},
  "pins": [{"macro": "PIN_ECG_TX", "expr": "D7", "mcu_pin": "U1.8", "port": "P1.12", "net": "ECG_TX", "adc": false, "used_by": ["U2"]}],
  "rails": [{"net": "ECG_VDD", "kind": "switched", "pin": "PIN_ECG_VDD"},
            {"net": "VBAT", "kind": "adc", "pin": "PIN_VBAT_SENSE", "ratio": 2.0, "top_ref": "R3", "bottom_ref": "R4"}],
  "buses": [{"id": 2, "type": "i2c", "pins": {"i2c_sda": "PIN_SHARED_MOSI_SDA", "i2c_scl": "PIN_TEMP_SCL"},
             "devices": [{"ref": "U6", "driver": "max30205", "addr": "0x48"}]}],
  "conflicts": [{"pin": "PIN_SHARED_MOSI_SDA", "buses": [1, 2]}],
  "peripherals": [{"ref": "U2", "part": "bmd101", "driver": "bmd101", "class": "ecg", "bus": "uart",
                   "signals": {"RX_PIN": "PIN_ECG_TX", "TX_PIN": null}, "power": ["PIN_ECG_VDD"],
                   "stream": {"id": 1, "channels": ["ecg_raw"], "rate_hz": 250, "native_hz": 512}, "ok": true, "in_app": true}],
  "unidentified": [], "warnings": []
}
```

Rail kinds: `main` (the MCU runs from it), `switched` (a GPIO feeds it), `adc` (a divider leads to an ADC pin), `unmeasured`.

### 3.5 Build report (`build_report.json`)

```json
{
  "design": "ECG_Patch_nRF52", "mcu": "Seeed XIAO nRF52840 (Sense)", "family": "nrf52", "goal": "...",
  "llm": "claude-opus-5-5", "ok": true, "seconds": 212.4,
  "steps": [{"step": "parse", "status": "ok", "detail": "17 parts, 17 nets", "t": 0.0}],
  "builds": [{"env": "app", "attempt": 1, "ok": true, "errors": [], "size": {"flash": {"percent": 11.2, "used": 91000, "total": 811008}}}],
  "warnings": ["..."], "files": ["include/design_pins.h", "src/main.cpp"], "usage": {"input": 0, "output": 0}
}
```

A compiler error is `{"file": "src/main.cpp", "line": 42, "message": "..."}`.

### 3.6 Stream frames (firmware to host)

- BLE, Nordic UART Service notify characteristic: `0xA5, stream id, sequence, value count, int16 values (little endian), XOR of all bytes before`. At most 6 values, so a frame is 17 bytes and fits one notification at the default MTU.
- USB serial: a text line `S,<stream id>,<sequence>,<value>,...`.
- Describe the streams (host to firmware: `A6 10` on the write characteristic, or `?` on serial). BLE answer: `A6 10 <id> <channels> <rate in 0.1 Hz, u16>` per stream, then `A6 11 <id> <channel> <name>` per channel. Serial answer: `I,<id>,<channels>,<rate Hz>,<name>,...`.
- Firmware update over BLE, ESP32 (host to firmware on the write characteristic): `A6 01 <size u32>` start, `A6 02 <len u8> <bytes>` one piece (1 to 240 bytes), `A6 03` finish and restart, `A6 04` cancel. Each is answered with `A6 <cmd> <status, 0 = ok> <bytes received u32>`. The commands are a byte stream, so they may be split over several writes. nRF52 uses the bootloader's Nordic legacy DFU instead.
- Self-test output: `[PASS] what: detail`, `[FAIL] ...`, `[SKIP] ...`, then `SELFTEST: n PASS, n FAIL, n SKIP` and `RESULT: PASS` or `RESULT: FAIL`.

## 4. Backend API

| Method and path | What it does |
|---|---|
| `GET /api/info` | MCU families, samples, whether PlatformIO and the LLM are there |
| `POST /api/jobs` (form: files, mcu, goal, llm, build, sample) | starts the pipeline, returns a task id and the project id |
| `GET /api/tasks/{id}?since=n` | status, new log text, result (used for generator, compile, upload, installs) |
| `GET /api/projects`, `POST /api/projects` | list; new blank sketch for a board |
| `GET /api/projects/{id}/files`, `GET` / `PUT .../file`, `GET .../zip`, `POST .../copy` | project files |
| `POST /api/projects/{id}/build`, `POST .../upload` | compile; upload over a serial port |
| `GET /api/ports`, `WS /api/monitor?port=&baud=` | serial ports; serial monitor |
| `GET /api/boards?q=`, `POST /api/projects/{id}/board` | board search; switch board |
| `GET /api/platforms`, `POST /api/platforms` | installed board packages; install one |
| `GET /api/libs?q=`, `POST /api/projects/{id}/libs` | library search; add a library |

One compiler or upload runs at a time. Paths are checked to stay inside the project, port names must be in the port list, and the bundled examples are read-only (the IDE copies one to the workspace on the first change).

## 5. The compile sandbox

Today: the build runs in the project's own folder, with a time limit, and never uploads unless the user presses Upload. That is right for a tool on the user's own PC.

For a hosted service the same `build.py` calls go into a container per job: no network after the toolchains are cached, a read-only toolchain volume, CPU and memory limits, and the project folder as the only writable mount. Upload and the serial monitor then stay on the user's side (a local agent, or Web Serial in the browser).
