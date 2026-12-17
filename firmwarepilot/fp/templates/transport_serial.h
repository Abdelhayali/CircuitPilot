// transport.h: data stream over USB serial, as text lines "S,<stream>,<seq>,<v1>,<v2>...". Made by FirmwarePilot.
#pragma once
#include <Arduino.h>
#define TRANSPORT_TEXT 1
inline void transport_begin(const char *name) { (void)name; }
inline bool transport_connected() { return (bool)Serial; }
inline void transport_write(const uint8_t *d, size_t n) { Serial.write(d, n); }
inline void transport_poll() {}
