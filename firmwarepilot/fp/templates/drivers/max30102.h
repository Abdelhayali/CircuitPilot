// MAX30102 pulse oximeter on I2C (0x57). SpO2 mode: red + IR, 100 samples per second, 18 bits.
#pragma once
#include <Arduino.h>
#include "hal.h"
#include "design_config.h"
namespace max30102 {
static uint8_t part_id = 0;
static int16_t last[2] = {0, 0};
inline bool wr(uint8_t reg, uint8_t v) {
  HAL_WIRE.beginTransmission(MAX30102_ADDR); HAL_WIRE.write(reg); HAL_WIRE.write(v);
  return HAL_WIRE.endTransmission() == 0;
}
inline bool rd(uint8_t reg, uint8_t *buf, uint8_t n) {
  HAL_WIRE.beginTransmission(MAX30102_ADDR); HAL_WIRE.write(reg);
  if (HAL_WIRE.endTransmission(false) != 0) return false;
  if (HAL_WIRE.requestFrom((uint8_t)MAX30102_ADDR, n) != n) return false;
  for (uint8_t i = 0; i < n; i++) buf[i] = HAL_WIRE.read();
  return true;
}
inline bool begin() {
  if (!rd(0xFF, &part_id, 1)) return false;
  wr(0x09, 0x40); delay(50);                           // reset
  wr(0x04, 0); wr(0x05, 0); wr(0x06, 0);               // FIFO pointers
  wr(0x08, 0x10);                                      // no averaging, FIFO rolls over
  wr(0x09, 0x03);                                      // SpO2 mode
  wr(0x0A, 0x27);                                      // 4096 nA range, 100 sps, 411 us
  wr(0x0C, 0x24); wr(0x0D, 0x24);                      // LED currents, about 7 mA
  return part_id == 0x15;
}
inline void end() { wr(0x09, 0x80); }                  // shutdown
inline void update() {
  uint8_t w = 0, r = 0, b[6];
  if (!rd(0x04, &w, 1) || !rd(0x06, &r, 1)) return;
  uint8_t avail = (w - r) & 0x1F;
  while (avail--) {
    if (!rd(0x07, b, 6)) return;
    uint32_t red = (((uint32_t)b[0] << 16) | ((uint32_t)b[1] << 8) | b[2]) & 0x3FFFF;
    uint32_t ir = (((uint32_t)b[3] << 16) | ((uint32_t)b[4] << 8) | b[5]) & 0x3FFFF;
    last[0] = (int16_t)(red >> 3); last[1] = (int16_t)(ir >> 3);      // 18 bits -> 15 bits
  }
}
inline int read(int16_t *out) { update(); out[0] = last[0]; out[1] = last[1]; return 2; }
inline bool selftest(char *msg, size_t n) {
  delay(100); update();
  snprintf(msg, n, "part ID 0x%02X (0x15 expected), red %d, IR %d", part_id, last[0], last[1]);
  return part_id == 0x15;
}
}  // namespace max30102
