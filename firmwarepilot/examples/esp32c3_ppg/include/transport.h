// transport.h: data stream over BLE, Nordic UART Service (arduino-esp32 BLE library). Made by FirmwarePilot.
// Also: firmware update over BLE, and "describe the streams" for the Live data page.
#pragma once
#include <Arduino.h>
#define TRANSPORT_TEXT 0
// BLEStream of the arduino-esp32 BLE library is the Nordic UART Service (needs the core that has <BLE.h>)
#include <BLE.h>
#include <Update.h>
static BLEStream transport_ble(1024);
static volatile bool transport_up = false;
static bool transport_info = false;

// Commands arrive on the write characteristic:
//   A6 10                describe the streams (main.cpp answers)
//   A6 01 <size u32>     start a firmware update       A6 02 <len u8> <bytes>   one piece (len 1..240)
//   A6 03                finish and restart            A6 04                    cancel
// Update commands are answered with: A6 <cmd> <status, 0 = ok> <bytes received u32>
static struct {
  bool on; uint32_t size, got, last_ms;
  uint8_t st, cmd, need, n, buf[244];
} transport_ota;

inline void transport_ota_reply(uint8_t cmd, uint8_t status) {
  uint32_t g = transport_ota.got;
  uint8_t f[7] = {0xA6, cmd, status, (uint8_t)g, (uint8_t)(g >> 8), (uint8_t)(g >> 16), (uint8_t)(g >> 24)};
  transport_ble.write(f, 7);
}
inline uint8_t transport_ota_error() { uint8_t e = Update.getError(); return e ? e : 0xFE; }

inline void transport_ota_run() {
  auto &o = transport_ota;
  switch (o.cmd) {
    case 0x10: transport_info = true; break;
    case 0x01: {
      if (o.on) Update.abort();
      o.size = (uint32_t)o.buf[0] | ((uint32_t)o.buf[1] << 8) | ((uint32_t)o.buf[2] << 16) | ((uint32_t)o.buf[3] << 24);
      o.got = 0;
      o.on = o.size > 0 && Update.begin(o.size);
      transport_ota_reply(0x01, o.on ? 0 : transport_ota_error());
      break;
    }
    case 0x02:
      if (!o.on) { transport_ota_reply(0x02, 0xFF); break; }
      if (Update.write(o.buf, o.n) != o.n) { uint8_t e = transport_ota_error(); Update.abort(); o.on = false; transport_ota_reply(0x02, e); break; }
      o.got += o.n;
      transport_ota_reply(0x02, 0);
      break;
    case 0x03: {
      bool ok = o.on && o.got == o.size && Update.end();     // end() checks the image before it is made the boot program
      uint8_t e = ok ? 0 : transport_ota_error();
      if (!ok && o.on) Update.abort();
      o.on = false;
      transport_ota_reply(0x03, e);
      if (ok) { delay(600); ESP.restart(); }
      break;
    }
    case 0x04:
      if (o.on) Update.abort();
      o.on = false;
      transport_ota_reply(0x04, 0);
      break;
  }
}

inline void transport_begin(const char *name) {
  transport_ble.onConnect([](const BLEConnInfo &) { transport_up = true; });
  transport_ble.onDisconnect([](const BLEConnInfo &, uint8_t) { transport_up = false; });
  if (!transport_ble.begin(name)) Serial.println("BLE: could not start");
}
inline bool transport_connected() { return transport_up; }
inline bool transport_updating() { return transport_ota.on; }
// data frames wait while an update is running
inline void transport_write(const uint8_t *d, size_t n) { if (transport_up && !transport_ota.on) transport_ble.write(d, n); }
inline bool transport_info_wanted() { bool w = transport_info; transport_info = false; return w; }

inline void transport_poll() {
  auto &o = transport_ota;
  while (transport_ble.available()) {
    uint8_t c = (uint8_t)transport_ble.read();
    o.last_ms = millis();
    switch (o.st) {
      case 0: if (c == 0xA6) o.st = 1; break;
      case 1:
        o.cmd = c; o.n = 0;
        o.need = c == 0x01 ? 4 : c == 0x02 ? 1 : 0;
        if (c != 0x10 && c != 0x01 && c != 0x02 && c != 0x03 && c != 0x04) { o.st = 0; break; }
        if (o.need) o.st = 2; else { o.st = 0; transport_ota_run(); }
        break;
      case 2:                                   // arguments (for a piece: its length)
        if (o.cmd == 0x02) {
          if (c == 0 || c > 240) { o.st = 0; transport_ota_reply(0x02, 0xFD); break; }
          o.need = c; o.n = 0; o.st = 3; break;
        }
        o.buf[o.n++] = c;
        if (o.n == o.need) { o.st = 0; transport_ota_run(); }
        break;
      case 3:                                   // the bytes of a piece
        o.buf[o.n++] = c;
        if (o.n == o.need) { o.st = 0; transport_ota_run(); }
        break;
    }
  }
  if (o.st && millis() - o.last_ms > 1500) o.st = 0;      // half a command, then silence: forget it
  // an update that stopped half way (phone walked off): give up after 20 s, the old firmware keeps running
  if (o.on && millis() - o.last_ms > 20000) { Update.abort(); o.on = false; o.st = 0; }
}
