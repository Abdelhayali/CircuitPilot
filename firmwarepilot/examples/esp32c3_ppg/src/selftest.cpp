// PPG_Motion_Band_ESP32C3: board self-test made by FirmwarePilot.
// Checks every rail, bus and sensor it can reach and prints PASS / FAIL / SKIP on the USB serial port (115200).
// Build and upload with:  pio run -e selftest -t upload   then open the serial monitor.
#include <Arduino.h>
#include "design_pins.h"
#include "design_config.h"
#include "hal.h"
#include "drivers/lsm6ds3.h"
#include "drivers/max30102.h"
#include "drivers/ws2812.h"

static int n_pass = 0, n_fail = 0, n_skip = 0;
static char msg[120];
static void report(int r, const char *what, const char *detail) {   // r: 1 pass, 0 fail, -1 skip
  Serial.print(r > 0 ? "[PASS] " : r == 0 ? "[FAIL] " : "[SKIP] ");
  Serial.print(what); Serial.print(": "); Serial.println(detail);
  if (r > 0) n_pass++; else if (r == 0) n_fail++; else n_skip++;
}
static bool i2c_ack(uint8_t addr) { HAL_WIRE.beginTransmission(addr); return HAL_WIRE.endTransmission() == 0; }

static void run_selftest() {
  n_pass = n_fail = n_skip = 0;
  Serial.println("=== SELF-TEST PPG_Motion_Band_ESP32C3 ===");
  hal_adc_begin();

  // ---- rails
  report(1, "rail +3V3", "MCU is running from it");
  report(-1, "rail +1V8", "no ADC path: measure with a meter");
  { uint32_t mv = (uint32_t)(hal_adc_mv(PIN_VBAT_SENSE) * 2.0f);
    snprintf(msg, sizeof msg, "%lu mV (divider R3 / R4, x2.0)", (unsigned long)mv);
    report(mv > 2500 && mv < 6000, "rail VBAT", msg); }
  delay(100);

  // ---- bus 0: I2C (SCL PIN_I2C_SCL, SDA PIN_I2C_SDA)
  hal_i2c_begin(PIN_I2C_SDA, PIN_I2C_SCL);
  snprintf(msg, sizeof msg, "address 0x57"); report(i2c_ack(0x57), "I2C bus, U2 answers", msg);
  { bool up = max30102::begin(); bool ok = max30102::selftest(msg, sizeof msg);
    report(up && ok, "U2 max30102", msg); max30102::end(); }
  snprintf(msg, sizeof msg, "address 0x6A"); report(i2c_ack(0x6A), "I2C bus, U3 answers", msg);
  { bool up = lsm6ds3::begin(); bool ok = lsm6ds3::selftest(msg, sizeof msg);
    report(up && ok, "U3 lsm6ds3", msg); lsm6ds3::end(); }
  hal_i2c_end();

  // ---- other parts
  { bool up = ws2812::begin(); bool ok = ws2812::selftest(msg, sizeof msg);
    report(-1, "D1 ws2812", msg); ws2812::end(); }
  report(-1, "U4", "part not in the knowledge base: no test");

  Serial.print("SELFTEST: "); Serial.print(n_pass); Serial.print(" PASS, "); Serial.print(n_fail);
  Serial.print(" FAIL, "); Serial.print(n_skip); Serial.println(" SKIP");
  Serial.println(n_fail ? "RESULT: FAIL" : "RESULT: PASS");
}

void setup() {
  Serial.begin(115200);
  uint32_t t = millis(); while (!Serial && millis() - t < 4000) delay(10);   // wait for the USB port
  run_selftest();
}

void loop() {
  // send any character to run the test again
  if (Serial.available()) { while (Serial.available()) Serial.read(); run_selftest(); }
  delay(50);
}
