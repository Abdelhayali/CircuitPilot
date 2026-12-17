// transport.h: data stream over USB serial, as text lines "S,<stream>,<seq>,<v1>,<v2>...". Made by FirmwarePilot.
#pragma once
#include <Arduino.h>
#define TRANSPORT_TEXT 1
static bool transport_info = false;
inline void transport_begin(const char *name) { (void)name; }
inline bool transport_connected() { return (bool)Serial; }
inline bool transport_updating() { return false; }
inline void transport_write(const uint8_t *d, size_t n) { Serial.write(d, n); }
inline bool transport_info_wanted() { bool w = transport_info; transport_info = false; return w; }
// "?" on the serial port = describe the streams (main.cpp answers with "I," lines)
inline void transport_poll() { while (Serial.available()) if (Serial.read() == '?') transport_info = true; }
