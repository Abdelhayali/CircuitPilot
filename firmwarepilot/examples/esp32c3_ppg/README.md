# PPG_Motion_Band_ESP32C3: starter firmware

Made by FirmwarePilot from the CircuitPilot netlist and BOM. MCU: Seeed XIAO ESP32-C3 (U1).

Goal: stream PPG and motion over BLE at 100 Hz

## Build

```
pio run -e app -t upload        # streaming firmware
pio run -e selftest -t upload   # board self-test, then open the serial monitor at 115200
```

## Pins

| Name | MCU pin | Net | Used by |
|---|---|---|---|
| `PIN_VBAT_SENSE` | U1.1 GPIO2 (`2`) | VBAT_SENSE | rail VBAT |
| `PIN_PPG_INT` | U1.2 GPIO3 (`3`) | PPG_INT | U2 |
| `PIN_IMU_INT1` | U1.3 GPIO4 (`4`) | IMU_INT1 | U3 |
| `PIN_I2C_SDA` | U1.5 GPIO6 (`6`) | I2C_SDA | U2, U3 |
| `PIN_I2C_SCL` | U1.6 GPIO7 (`7`) | I2C_SCL | U2, U3 |
| `PIN_LED_DIN` | U1.11 GPIO10 (`10`) | LED_DIN | D1 |

## Parts

| Ref | Part | Driver | Bus | In the app |
|---|---|---|---|---|
| U2 | Maxim MAX30102 pulse oximeter | `max30102` | i2c 0x57 | yes |
| U3 | ST LSM6DS3 / LSM6DS3TR-C 6-axis IMU | `lsm6ds3` | i2c 0x6A | yes |
| D1 | WS2812 / SK6812 addressable RGB LED | `ws2812` | gpio | yes |

## Data streams

- stream 1: U2 red, ir at 100 Hz
- stream 2: U3 gx, gy, gz, ax, ay, az at 100 Hz

Over BLE (Nordic UART Service, notify characteristic) each frame is:
`0xA5, stream id, sequence, value count, int16 values (little endian), XOR checksum`.
Over USB serial each frame is a text line: `S,<stream id>,<sequence>,<value>,<value>...`.

The Live data page (in FirmwarePilot, on pcbgo.site and in the PCBgo phone app) connects, plots these streams and records them to CSV.
It asks the board to describe its streams (`A6 10` over BLE, `?` over serial) and labels the plots with the answer.

## Firmware update over BLE

The app takes a new `firmware.bin` over the same BLE link (commands `A6 01/02/03`, see `include/transport.h`), checks it and restarts into it. If the transfer stops half way the old firmware keeps running.
Use **Update firmware** in the Live data page.

## Parts without a driver

- U4: ME6211C18 1.8V LDO

This is starter code. It was compiled, not run on your board: run the self-test first.
