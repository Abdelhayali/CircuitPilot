// WS2812 / SK6812 RGB LED (Adafruit NeoPixel library).
#pragma once
#include <Arduino.h>
#include <Adafruit_NeoPixel.h>
#include "design_config.h"
namespace ws2812 {
static Adafruit_NeoPixel px(WS2812_COUNT, WS2812_PIN, NEO_GRB + NEO_KHZ800);
inline void set(uint8_t r, uint8_t g, uint8_t b) { for (uint16_t i = 0; i < WS2812_COUNT; i++) px.setPixelColor(i, px.Color(r, g, b)); px.show(); }
inline bool begin() { px.begin(); px.setBrightness(40); set(0, 0, 0); return true; }
inline void end() { set(0, 0, 0); }
inline void update() {}
inline bool selftest(char *msg, size_t n) {
  set(255, 0, 0); delay(300); set(0, 255, 0); delay(300); set(0, 0, 255); delay(300); set(0, 0, 0);
  snprintf(msg, n, "showed red, green, blue: check by eye");
  return true;
}
}  // namespace ws2812
