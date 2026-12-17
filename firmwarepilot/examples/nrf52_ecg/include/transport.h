// transport.h: data stream over BLE, Nordic UART Service (Bluefruit). Made by FirmwarePilot.
#pragma once
#include <Arduino.h>
#include <bluefruit.h>
#define TRANSPORT_TEXT 0
static BLEUart transport_uart;
inline void transport_begin(const char *name) {
  Bluefruit.configPrphBandwidth(BANDWIDTH_MAX);
  Bluefruit.begin();
  Bluefruit.setTxPower(4);
  Bluefruit.setName(name);
  Bluefruit.Periph.setConnInterval(6, 12);          // 7.5 - 15 ms
  transport_uart.begin();
  Bluefruit.Advertising.addFlags(BLE_GAP_ADV_FLAGS_LE_ONLY_GENERAL_DISC_MODE);
  Bluefruit.Advertising.addTxPower();
  Bluefruit.Advertising.addService(transport_uart);
  Bluefruit.ScanResponse.addName();
  Bluefruit.Advertising.restartOnDisconnect(true);
  Bluefruit.Advertising.setInterval(32, 244);
  Bluefruit.Advertising.start(0);
}
inline bool transport_connected() { return Bluefruit.connected(); }
inline void transport_write(const uint8_t *d, size_t n) { if (Bluefruit.connected()) transport_uart.write(d, n); }
inline void transport_poll() {}
