// transport.h: data stream over BLE, Nordic UART Service (arduino-esp32 BLE library). Made by FirmwarePilot.
#pragma once
#include <Arduino.h>
#define TRANSPORT_TEXT 0
// BLEStream of the arduino-esp32 BLE library is the Nordic UART Service (needs the core that has <BLE.h>)
#include <BLE.h>
static BLEStream transport_ble;
static volatile bool transport_up = false;
inline void transport_begin(const char *name) {
  transport_ble.onConnect([](const BLEConnInfo &) { transport_up = true; });
  transport_ble.onDisconnect([](const BLEConnInfo &, uint8_t) { transport_up = false; });
  if (!transport_ble.begin(name)) Serial.println("BLE: could not start");
}
inline bool transport_connected() { return transport_up; }
inline void transport_write(const uint8_t *d, size_t n) { if (transport_up) transport_ble.write(d, n); }
inline void transport_poll() {}
