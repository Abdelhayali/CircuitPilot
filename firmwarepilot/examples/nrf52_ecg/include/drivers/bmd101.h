// BMD101 ECG front end, ThinkGear stream on a UART (57600 8N1, 512 raw samples per second).
// Packet: AA AA LEN PAYLOAD CHK. Row 0x80 = raw ECG (int16, big endian), 0x02 = signal quality, 0x03 = heart rate.
#pragma once
#include <Arduino.h>
#include "hal.h"
#include "design_config.h"
namespace bmd101 {
static int16_t last_raw = 0;
static uint8_t heart_rate = 0, signal_quality = 0;
static uint32_t n_raw = 0, n_bad = 0;
static uint8_t st = 0, plen = 0, pidx = 0, pbuf[170];

static void parse_payload() {
  for (uint8_t i = 0; i < plen;) {
    uint8_t code = pbuf[i++];
    if (code == 0x55) continue;                       // extended code prefix
    if (code & 0x80) {                                // multi-byte row
      if (i >= plen) return;
      uint8_t len = pbuf[i++];
      if (code == 0x80 && len == 2 && i + 1 < plen) { last_raw = (int16_t)((pbuf[i] << 8) | pbuf[i + 1]); n_raw++; }
      i += len;
    } else {                                          // single-byte row
      if (i >= plen) return;
      uint8_t v = pbuf[i++];
      if (code == 0x02) signal_quality = v;
      if (code == 0x03) heart_rate = v;
    }
  }
}
inline void update() {
  while (HAL_UART.available()) {
    uint8_t c = (uint8_t)HAL_UART.read();
    switch (st) {
      case 0: st = (c == 0xAA) ? 1 : 0; break;
      case 1: st = (c == 0xAA) ? 2 : 0; break;
      case 2: if (c == 0xAA) break; if (c > 169) { st = 0; break; } plen = c; pidx = 0; st = plen ? 3 : 4; break;
      case 3: pbuf[pidx++] = c; if (pidx >= plen) st = 4; break;
      case 4: {
        uint8_t sum = 0;
        for (uint8_t i = 0; i < plen; i++) sum += pbuf[i];
        if ((uint8_t)~sum == c) parse_payload(); else n_bad++;
        st = 0;
      } break;
    }
  }
}
inline bool begin() { hal_uart_begin(57600, BMD101_RX_PIN, BMD101_TX_PIN); return true; }
inline void end() { hal_uart_end(); }
// newest raw sample (the part free-runs at 512 Hz; the app picks samples at its own rate)
inline int read(int16_t *out) { update(); out[0] = last_raw; return 1; }
inline bool selftest(char *msg, size_t n) {
  uint32_t t = millis(), c0 = n_raw, b0 = n_bad;
  while (millis() - t < 1500) update();
  snprintf(msg, n, "%lu raw samples in 1.5 s (512/s expected), %lu bad checksums, signal quality %u",
           (unsigned long)(n_raw - c0), (unsigned long)(n_bad - b0), signal_quality);
  return (n_raw - c0) > 500;
}
}  // namespace bmd101
