// ADS1292 / ADS1292R 2-channel 24-bit ECG ADC on SPI (mode 1). Data ready on DRDY (low).
#pragma once
#include <Arduino.h>
#include "hal.h"
#include "design_config.h"
namespace ads1292 {
static const SPISettings cfg(500000, MSBFIRST, SPI_MODE1);
static uint8_t chip_id = 0;
static int16_t last[2] = {0, 0};
static uint32_t n_frames = 0;
inline void cmd(uint8_t c) {
  HAL_SPI.beginTransaction(cfg); digitalWrite(ADS1292_CS_PIN, LOW);
  HAL_SPI.transfer(c); delayMicroseconds(10);
  digitalWrite(ADS1292_CS_PIN, HIGH); HAL_SPI.endTransaction(); delayMicroseconds(10);
}
inline void wreg(uint8_t a, uint8_t v) {
  HAL_SPI.beginTransaction(cfg); digitalWrite(ADS1292_CS_PIN, LOW);
  HAL_SPI.transfer(0x40 | a); HAL_SPI.transfer(0); HAL_SPI.transfer(v); delayMicroseconds(10);
  digitalWrite(ADS1292_CS_PIN, HIGH); HAL_SPI.endTransaction(); delayMicroseconds(10);
}
inline uint8_t rreg(uint8_t a) {
  HAL_SPI.beginTransaction(cfg); digitalWrite(ADS1292_CS_PIN, LOW);
  HAL_SPI.transfer(0x20 | a); HAL_SPI.transfer(0); uint8_t v = HAL_SPI.transfer(0); delayMicroseconds(10);
  digitalWrite(ADS1292_CS_PIN, HIGH); HAL_SPI.endTransaction();
  return v;
}
inline bool begin() {
  pinMode(ADS1292_CS_PIN, OUTPUT); digitalWrite(ADS1292_CS_PIN, HIGH);
  pinMode(ADS1292_DRDY_PIN, INPUT);
  if (ADS1292_START_PIN >= 0) { pinMode(ADS1292_START_PIN, OUTPUT); digitalWrite(ADS1292_START_PIN, LOW); }
  if (ADS1292_RESET_PIN >= 0) {
    pinMode(ADS1292_RESET_PIN, OUTPUT);
    digitalWrite(ADS1292_RESET_PIN, HIGH); delay(100);
    digitalWrite(ADS1292_RESET_PIN, LOW); delay(2);
    digitalWrite(ADS1292_RESET_PIN, HIGH); delay(100);
  } else { cmd(0x06); delay(100); }
  cmd(0x11);                                           // SDATAC: registers can be read
  chip_id = rreg(0x00);
  wreg(0x02, 0xA0);                                    // CONFIG2: internal reference on
  delay(150);
  wreg(0x01, ADS1292_RATE_HZ >= 500 ? 0x02 : ADS1292_RATE_HZ >= 250 ? 0x01 : 0x00);   // CONFIG1: data rate
  wreg(0x04, 0x00); wreg(0x05, 0x00);                  // CH1SET, CH2SET: gain 6, normal input
  if (ADS1292_START_PIN >= 0) digitalWrite(ADS1292_START_PIN, HIGH); else cmd(0x08);
  cmd(0x10);                                           // RDATAC
  return chip_id == 0x53 || chip_id == 0x73;
}
inline void end() {}
inline void update() {
  if (digitalRead(ADS1292_DRDY_PIN) != LOW) return;
  uint8_t b[9];
  HAL_SPI.beginTransaction(cfg); digitalWrite(ADS1292_CS_PIN, LOW);
  for (uint8_t i = 0; i < 9; i++) b[i] = HAL_SPI.transfer(0);
  digitalWrite(ADS1292_CS_PIN, HIGH); HAL_SPI.endTransaction();
  last[0] = (int16_t)((b[3] << 8) | b[4]);             // top 16 of 24 bits
  last[1] = (int16_t)((b[6] << 8) | b[7]);
  n_frames++;
}
inline int read(int16_t *out) { update(); out[0] = last[0]; out[1] = last[1]; return 2; }
inline bool selftest(char *msg, size_t n) {
  uint32_t t = millis(), f0 = n_frames;
  while (millis() - t < 1000) update();
  snprintf(msg, n, "ID 0x%02X (0x53 = ADS1292, 0x73 = ADS1292R), %lu frames in 1 s", chip_id, (unsigned long)(n_frames - f0));
  return (chip_id == 0x53 || chip_id == 0x73) && (n_frames - f0) > 50;
}
}  // namespace ads1292
