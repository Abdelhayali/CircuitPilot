// MAX30205 body temperature sensor on I2C. 0.00390625 C per LSB.
#pragma once
#include <Arduino.h>
#include "hal.h"
#include "design_config.h"
namespace max30205 {
inline bool raw(int16_t *v) {
  HAL_WIRE.beginTransmission(MAX30205_ADDR); HAL_WIRE.write((uint8_t)0x00);
  if (HAL_WIRE.endTransmission(false) != 0) return false;
  if (HAL_WIRE.requestFrom((uint8_t)MAX30205_ADDR, (uint8_t)2) != 2) return false;
  uint8_t hi = HAL_WIRE.read(), lo = HAL_WIRE.read();
  *v = (int16_t)((hi << 8) | lo);
  return true;
}
inline bool begin() { int16_t v; return raw(&v); }
inline void end() {}
inline void update() {}
// temperature in 0.01 C
inline int read(int16_t *out) {
  int16_t v;
  if (!raw(&v)) return 0;
  out[0] = (int16_t)(((long)v * 100) / 256);
  return 1;
}
inline bool selftest(char *msg, size_t n) {
  int16_t c = 0;
  delay(60);
  bool ok = read(&c) == 1;
  snprintf(msg, n, ok ? "%d.%02d C" : "no answer at 0x%02X", ok ? c / 100 : MAX30205_ADDR, abs(c % 100));
  return ok && c > 0 && c < 6000;
}
}  // namespace max30205
