// hal.h for nRF52 (Adafruit / Seeed nRF52 Arduino core). Made by FirmwarePilot.
#pragma once
#include <Arduino.h>
#include <Wire.h>
#include <SPI.h>
#define HAL_FAMILY "nrf52"
#define HAL_WIRE Wire
#define HAL_SPI SPI
#define HAL_UART Serial1
inline void hal_i2c_begin(int sda, int scl) { Wire.setPins(sda, scl); Wire.begin(); Wire.setClock(400000); }
inline void hal_i2c_end() { Wire.end(); }
inline void hal_spi_begin(int sck, int miso, int mosi) { SPI.setPins(miso, sck, mosi); SPI.begin(); }
inline void hal_spi_end() { SPI.end(); }
inline void hal_uart_begin(long baud, int rx, int tx) {
  Serial1.setPins(rx, tx < 0 ? rx : tx);
  Serial1.begin(baud);
  if (tx < 0) {                       // receive only: free the TX pin again
    NRF_UARTE0->ENABLE = 0;
    NRF_UARTE0->PSEL.TXD = 0xFFFFFFFFUL;
    NRF_UARTE0->ENABLE = 8;
    NRF_UARTE0->TASKS_STARTRX = 1;
  }
}
inline void hal_uart_end() { Serial1.end(); }
inline void hal_adc_begin() { analogReadResolution(12); }
// default reference of this core: 0.6 V internal, gain 1/6 = 3.6 V full scale
inline uint32_t hal_adc_mv(int pin) { return (uint32_t)analogRead(pin) * 3600UL / 4095UL; }
