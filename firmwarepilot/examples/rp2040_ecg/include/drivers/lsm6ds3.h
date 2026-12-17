// LSM6DS3 / LSM6DS3TR-C 6-axis IMU on I2C. 104 Hz, 2 g, 250 dps.
#pragma once
#include <Arduino.h>
#include "hal.h"
#include "design_config.h"
namespace lsm6ds3 {
static uint8_t who = 0;
inline bool wr(uint8_t reg, uint8_t v) {
  HAL_WIRE.beginTransmission(LSM6DS3_ADDR); HAL_WIRE.write(reg); HAL_WIRE.write(v);
  return HAL_WIRE.endTransmission() == 0;
}
inline bool rd(uint8_t reg, uint8_t *buf, uint8_t n) {
  HAL_WIRE.beginTransmission(LSM6DS3_ADDR); HAL_WIRE.write(reg);
  if (HAL_WIRE.endTransmission(false) != 0) return false;
  if (HAL_WIRE.requestFrom((uint8_t)LSM6DS3_ADDR, n) != n) return false;
  for (uint8_t i = 0; i < n; i++) buf[i] = HAL_WIRE.read();
  return true;
}
inline bool begin() {
  if (!rd(0x0F, &who, 1)) return false;
  wr(0x12, 0x01); delay(20);                           // CTRL3_C: software reset
  wr(0x12, 0x44);                                      // block data update, register auto-increment
  wr(0x10, 0x40);                                      // CTRL1_XL: 104 Hz, 2 g
  wr(0x11, 0x40);                                      // CTRL2_G: 104 Hz, 250 dps
  return who == 0x69 || who == 0x6A;
}
inline void end() {}
inline void update() {}
// gx gy gz (8.75 mdps per LSB), ax ay az (0.061 mg per LSB)
inline int read(int16_t *out) {
  uint8_t b[12];
  if (!rd(0x22, b, 12)) return 0;
  for (uint8_t i = 0; i < 6; i++) out[i] = (int16_t)(b[2 * i] | (b[2 * i + 1] << 8));
  return 6;
}
inline bool selftest(char *msg, size_t n) {
  int16_t v[6] = {0};
  delay(50);
  bool ok = (who == 0x69 || who == 0x6A) && read(v) == 6;
  long g2 = (long)v[3] * v[3] + (long)v[4] * v[4] + (long)v[5] * v[5];   // 1 g = 16393 LSB
  bool grav = g2 > 12000L * 12000L && g2 < 21000L * 21000L;
  snprintf(msg, n, "WHO_AM_I 0x%02X, accel %d %d %d (%s)", who, v[3], v[4], v[5], grav ? "about 1 g" : "not 1 g: is the board still?");
  return ok && grav;
}
}  // namespace lsm6ds3
