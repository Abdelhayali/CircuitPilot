// Analog signal on an ADC pin (for example the RSSI output of a log amplifier), with an optional enable pin.
#pragma once
#include <Arduino.h>
#include "hal.h"
#include "design_config.h"
namespace analog_in {
inline bool begin() {
  if (ANALOG_IN_EN_PIN >= 0) { pinMode(ANALOG_IN_EN_PIN, OUTPUT); digitalWrite(ANALOG_IN_EN_PIN, HIGH); }
  hal_adc_begin();
  return true;
}
inline void end() { if (ANALOG_IN_EN_PIN >= 0) digitalWrite(ANALOG_IN_EN_PIN, LOW); }
inline void update() {}
// millivolts at the pin
inline int read(int16_t *out) { out[0] = (int16_t)hal_adc_mv(ANALOG_IN_PIN); return 1; }
inline bool selftest(char *msg, size_t n) {
  delay(20);
  uint32_t mv = hal_adc_mv(ANALOG_IN_PIN);
  snprintf(msg, n, "%lu mV at the pin", (unsigned long)mv);
  return mv > 20 && mv < 3250;                         // not stuck at a rail
}
}  // namespace analog_in
