// transport.h: data stream over BLE, Nordic UART Service (Bluefruit). Made by FirmwarePilot.
// Also: firmware update over BLE (the bootloader's DFU, started by the DFU service), and "describe the streams".
#pragma once
#include <Arduino.h>
#include <bluefruit.h>
#define TRANSPORT_TEXT 0
static BLEDfu transport_dfu;       // lets a phone restart the board into the bootloader's update mode
static BLEUart transport_uart;
static bool transport_info = false;
inline void transport_begin(const char *name) {
  Bluefruit.configPrphBandwidth(BANDWIDTH_MAX);
  Bluefruit.begin();
  Bluefruit.setTxPower(4);
  Bluefruit.setName(name);
  Bluefruit.Periph.setConnInterval(6, 12);          // 7.5 - 15 ms
  transport_dfu.begin();                             // first, as the Bluefruit examples do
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
inline bool transport_updating() { return false; }   // the update runs in the bootloader, not in this program
inline void transport_write(const uint8_t *d, size_t n) { if (Bluefruit.connected()) transport_uart.write(d, n); }
inline bool transport_info_wanted() { bool w = transport_info; transport_info = false; return w; }
// command on the write characteristic: A6 10 = describe the streams (main.cpp answers)
inline void transport_poll() {
  static uint8_t prev = 0;
  while (transport_uart.available()) {
    uint8_t c = (uint8_t)transport_uart.read();
    if (prev == 0xA6 && c == 0x10) transport_info = true;
    prev = c;
  }
}
