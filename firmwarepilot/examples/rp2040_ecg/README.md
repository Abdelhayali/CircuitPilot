# ECG_Logger_Pico: starter firmware

Made by FirmwarePilot from the CircuitPilot netlist and BOM. MCU: Raspberry Pi Pico (RP2040) (U1).

Goal: stream 2-channel ECG over USB serial at 500 Hz

## Build

```
pio run -e app -t upload        # streaming firmware
pio run -e selftest -t upload   # board self-test, then open the serial monitor at 115200
```

## Pins

| Name | MCU pin | Net | Used by |
|---|---|---|---|
| `PIN_IMU_SDA` | U1.6 GP4 (`4`) | IMU_SDA | U3 |
| `PIN_IMU_SCL` | U1.7 GP5 (`5`) | IMU_SCL | U3 |
| `PIN_LED_STATUS` | U1.20 GP15 (`15`) | LED_STATUS | D1 |
| `PIN_ADS_MISO` | U1.21 GP16 (`16`) | ADS_MISO | U2 |
| `PIN_ADS_CS` | U1.22 GP17 (`17`) | ADS_CS | U2 |
| `PIN_ADS_SCK` | U1.24 GP18 (`18`) | ADS_SCK | U2 |
| `PIN_ADS_MOSI` | U1.25 GP19 (`19`) | ADS_MOSI | U2 |
| `PIN_ADS_DRDY` | U1.26 GP20 (`20`) | ADS_DRDY | U2 |
| `PIN_ADS_START` | U1.27 GP21 (`21`) | ADS_START | U2 |
| `PIN_ADS_RESET` | U1.29 GP22 (`22`) | ADS_RESET | U2 |
| `PIN_VSYS_SENSE` | U1.31 GP26 (`26`) | VSYS_SENSE | rail VSYS |

## Parts

| Ref | Part | Driver | Bus | In the app |
|---|---|---|---|---|
| U2 | TI ADS1292 / ADS1292R 2-channel ECG ADC | `ads1292` | spi | yes |
| U3 | ST LSM6DS3 / LSM6DS3TR-C 6-axis IMU | `lsm6ds3` | i2c 0x6A | yes |
| D1 | Indicator LED | `led` | gpio | yes |

## Data streams

- stream 1: U2 ch1, ch2 at 500 Hz
- stream 2: U3 gx, gy, gz, ax, ay, az at 50 Hz

Over BLE (Nordic UART Service, notify characteristic) each frame is:
`0xA5, stream id, sequence, value count, int16 values (little endian), XOR checksum`.
Over USB serial each frame is a text line: `S,<stream id>,<sequence>,<value>,<value>...`.

The Live data page (in FirmwarePilot, on pcbgo.site and in the PCBgo phone app) connects, plots these streams and records them to CSV.
It asks the board to describe its streams (`A6 10` over BLE, `?` over serial) and labels the plots with the answer.

This is starter code. It was compiled, not run on your board: run the self-test first.
