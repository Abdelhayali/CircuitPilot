// hal.h for ESP32-C3 (arduino-esp32 core). Made by FirmwarePilot.
#pragma once
#include <Arduino.h>
#include <Wire.h>
#include <SPI.h>
#define HAL_FAMILY "esp32c3"
#define HAL_WIRE Wire
#define HAL_SPI SPI
#define HAL_UART Serial1
inline void hal_i2c_begin(int sda, int scl) { Wire.begin(sda, scl, 400000); }
inline void hal_i2c_end() { Wire.end(); }
inline void hal_spi_begin(int sck, int miso, int mosi) { SPI.begin(sck, miso, mosi, -1); }
inline void hal_spi_end() { SPI.end(); }
inline void hal_uart_begin(long baud, int rx, int tx) { Serial1.begin(baud, SERIAL_8N1, rx, tx); }
inline void hal_uart_end() { Serial1.end(); }
inline void hal_adc_begin() { analogReadResolution(12); }
inline uint32_t hal_adc_mv(int pin) { return analogReadMilliVolts(pin); }
