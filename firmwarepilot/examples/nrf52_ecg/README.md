# ECG_Patch_nRF52: starter firmware

Made by FirmwarePilot from the CircuitPilot netlist and BOM. MCU: Seeed XIAO nRF52840 (Sense) (U1).

Goal: stream ECG over BLE at 250 Hz

## Build

```
pio run -e app -t upload        # streaming firmware
pio run -e selftest -t upload   # board self-test, then open the serial monitor at 115200
```

## Pins

| Name | MCU pin | Net | Used by |
|---|---|---|---|
| `PIN_VBAT_SENSE` | U1.1 P0.02 (`D0`) | VBAT_SENSE | rail VBAT |
| `PIN_IMU_INT1` | U1.2 P0.03 (`D1`) | IMU_INT1 | U4 |
| `PIN_ECG_VDD` | U1.3 P0.28 (`D2`) | ECG_VDD | U2, rail ECG_VDD |
| `PIN_LED_STATUS` | U1.4 P0.29 (`D3`) | LED_STATUS | D1 |
| `PIN_I2C_SDA` | U1.5 P0.04 (`D4`) | I2C_SDA | U3, U4 |
| `PIN_I2C_SCL` | U1.6 P0.05 (`D5`) | I2C_SCL | U3, U4 |
| `PIN_FLASH_CS` | U1.7 P1.11 (`D6`) | FLASH_CS | U5 |
| `PIN_ECG_TX` | U1.8 P1.12 (`D7`) | ECG_TX | U2 |
| `PIN_FLASH_SCK` | U1.9 P1.13 (`D8`) | FLASH_SCK | U5 |
| `PIN_FLASH_MISO` | U1.10 P1.14 (`D9`) | FLASH_MISO | U5 |
| `PIN_FLASH_MOSI` | U1.11 P1.15 (`D10`) | FLASH_MOSI | U5 |

## Parts

| Ref | Part | Driver | Bus | In the app |
|---|---|---|---|---|
| U2 | NeuroSky BMD101 ECG front end | `bmd101` | uart | yes |
| U3 | Maxim MAX30205 body temperature sensor | `max30205` | i2c 0x48 | yes |
| U4 | ST LSM6DS3 / LSM6DS3TR-C 6-axis IMU | `lsm6ds3` | i2c 0x6A | yes |
| U5 | Winbond W25Q SPI NOR flash | `w25q` | spi | yes |
| D1 | Indicator LED | `led` | gpio | yes |

## Data streams

- stream 1: U2 ecg_raw at 250 Hz
- stream 2: U3 temp_centi_c at 1 Hz
- stream 3: U4 gx, gy, gz, ax, ay, az at 50 Hz

Over BLE (Nordic UART Service, notify characteristic) each frame is:
`0xA5, stream id, sequence, value count, int16 values (little endian), XOR checksum`.
Over USB serial each frame is a text line: `S,<stream id>,<sequence>,<value>,<value>...`.

The Live data page (in FirmwarePilot, on pcbgo.site and in the PCBgo phone app) connects, plots these streams and records them to CSV.
It asks the board to describe its streams (`A6 10` over BLE, `?` over serial) and labels the plots with the answer.

## Firmware update over BLE

The app carries the DFU service: the Live data page restarts the board into its bootloader and sends `firmware.zip` (the DFU package PlatformIO builds). The board needs a bootloader with BLE DFU (the XIAO nRF52840 and Adafruit boards have one).
Use **Update firmware** in the Live data page.

This is starter code. It was compiled, not run on your board: run the self-test first.
