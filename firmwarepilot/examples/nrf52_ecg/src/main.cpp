// ECG_Patch_nRF52: starter firmware made by FirmwarePilot.
// Goal: stream ECG over BLE at 250 Hz
// Streams over BLE (Nordic UART Service); see README.md for the frame format.
#include <Arduino.h>
#include "design_pins.h"
#include "design_config.h"
#include "hal.h"
#include "transport.h"
#include "drivers/bmd101.h"
#include "drivers/led.h"
#include "drivers/lsm6ds3.h"
#include "drivers/max30205.h"
#include "drivers/w25q.h"

#define FRAME_VALUES 6
struct DataStream {
  uint8_t id, channels;
  uint32_t period_us;
  int (*read)(int16_t *);
  uint32_t next_us; uint8_t seq, n; int16_t buf[FRAME_VALUES];
};
static DataStream streams[] = {
  {1, 1, 4000, bmd101::read, 0, 0, 0, {0}},   // U2 ecg_raw at 250 Hz
  {2, 1, 1000000, max30205::read, 0, 0, 0, {0}},   // U3 temp_centi_c at 1 Hz
  {3, 6, 20000, lsm6ds3::read, 0, 0, 0, {0}},   // U4 gx, gy, gz, ax, ay, az at 50 Hz
};

// frame: 0xA5, stream id, sequence, value count, int16 values (little endian), XOR of all bytes before
static void send_frame(DataStream &s) {
#if TRANSPORT_TEXT
  Serial.print("S,"); Serial.print(s.id); Serial.print(","); Serial.print(s.seq);
  for (uint8_t i = 0; i < s.n; i++) { Serial.print(","); Serial.print(s.buf[i]); }
  Serial.println();
#else
  uint8_t f[5 + 2 * FRAME_VALUES], k = 0, x = 0;
  f[k++] = 0xA5; f[k++] = s.id; f[k++] = s.seq; f[k++] = s.n;
  for (uint8_t i = 0; i < s.n; i++) { f[k++] = (uint8_t)(s.buf[i] & 0xFF); f[k++] = (uint8_t)((uint16_t)s.buf[i] >> 8); }
  for (uint8_t i = 0; i < k; i++) x ^= f[i];
  f[k++] = x;
  transport_write(f, k);
#endif
  s.seq++; s.n = 0;
}

void setup() {
  Serial.begin(115200);
  pinMode(PIN_ECG_VDD, OUTPUT); digitalWrite(PIN_ECG_VDD, HIGH);   // switched supply on
  delay(50);
  hal_adc_begin();
  hal_i2c_begin(PIN_I2C_SDA, PIN_I2C_SCL);
  hal_spi_begin(PIN_FLASH_SCK, PIN_FLASH_MISO, PIN_FLASH_MOSI);
  if (!bmd101::begin()) Serial.println("U2 bmd101: begin failed");
  if (!max30205::begin()) Serial.println("U3 max30205: begin failed");
  if (!lsm6ds3::begin()) Serial.println("U4 lsm6ds3: begin failed");
  if (!w25q::begin()) Serial.println("U5 w25q: begin failed");
  if (!led::begin()) Serial.println("D1 led: begin failed");
  transport_begin(DEVICE_NAME);
  uint32_t now = micros();
  for (DataStream &s : streams) s.next_us = now + s.period_us;
}

void loop() {
  bmd101::update();
  max30205::update();
  lsm6ds3::update();
  w25q::update();
  led::update();
  uint32_t now = micros();
  for (DataStream &s : streams) {
    if (!s.read || (int32_t)(now - s.next_us) < 0) continue;
    s.next_us += s.period_us;
    int16_t v[FRAME_VALUES];
    int n = s.read(v);
    for (int i = 0; i < n && s.n < FRAME_VALUES; i++) s.buf[s.n++] = v[i];
    // slow streams go out at once; fast ones are packed, FRAME_VALUES values per frame
    if (s.n && (s.period_us >= 100000UL || s.n + s.channels > FRAME_VALUES)) send_frame(s);
  }
  transport_poll();
}
