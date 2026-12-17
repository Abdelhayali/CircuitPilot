// hal.h for RP2040 (arduino-pico core by Earle Philhower). Made by FirmwarePilot.
// The RP2040 has fixed pin functions: I2C0 on GP0/1, 4/5, 8/9 ...; I2C1 on GP2/3, 6/7 ...;
// SPI0 on GP0-7 and 16-23; SPI1 on GP8-15 and 24-29. The right instance is picked from the pin number.
#pragma once
#include <Arduino.h>
#include <Wire.h>
#include <SPI.h>
#define HAL_FAMILY "rp2040"
static TwoWire *hal_wire = &Wire;
static SPIClassRP2040 *hal_spi = &SPI;
#define HAL_WIRE (*hal_wire)
#define HAL_SPI (*hal_spi)
#define HAL_UART Serial1
inline void hal_i2c_begin(int sda, int scl) {
  hal_wire = ((sda / 2) % 2) ? &Wire1 : &Wire;
  hal_wire->setSDA(sda); hal_wire->setSCL(scl); hal_wire->begin(); hal_wire->setClock(400000);
}
inline void hal_i2c_end() { hal_wire->end(); }
inline void hal_spi_begin(int sck, int miso, int mosi) {
  hal_spi = ((sck / 8) % 2) ? &SPI1 : &SPI;
  hal_spi->setSCK(sck); hal_spi->setRX(miso); hal_spi->setTX(mosi); hal_spi->begin();
}
inline void hal_spi_end() { hal_spi->end(); }
inline void hal_uart_begin(long baud, int rx, int tx) {
  if (rx >= 0) Serial1.setRX(rx);
  if (tx >= 0) Serial1.setTX(tx);
  Serial1.begin(baud);
}
inline void hal_uart_end() { Serial1.end(); }
inline void hal_adc_begin() { analogReadResolution(12); }
inline uint32_t hal_adc_mv(int pin) { return (uint32_t)analogRead(pin) * 3300UL / 4095UL; }
