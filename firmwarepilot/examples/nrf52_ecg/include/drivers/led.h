// Indicator LED on a GPIO.
#pragma once
#include <Arduino.h>
#include "design_config.h"
namespace led {
inline void set(bool on) { digitalWrite(LED_PIN, (on ^ LED_ACTIVE_LOW) ? HIGH : LOW); }
inline bool begin() { pinMode(LED_PIN, OUTPUT); set(false); return true; }
inline void end() { set(false); }
inline void update() {}
inline bool selftest(char *msg, size_t n) {
  for (uint8_t i = 0; i < 3; i++) { set(true); delay(150); set(false); delay(150); }
  snprintf(msg, n, "blinked 3 times: check by eye");
  return true;
}
}  // namespace led
