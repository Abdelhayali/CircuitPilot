// ECG_Logger_Pico: board self-test made by FirmwarePilot.
// Checks every rail, bus and sensor it can reach and prints PASS / FAIL / SKIP on the USB serial port (115200).
// Build and upload with:  pio run -e selftest -t upload   then open the serial monitor.
#include <Arduino.h>
#include "design_pins.h"
#include "design_config.h"
#include "hal.h"
#include "drivers/ads1292.h"
#include "drivers/led.h"
#include "drivers/lsm6ds3.h"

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
  Serial.println("=== SELF-TEST ECG_Logger_Pico ===");
  hal_adc_begin();

  // ---- rails
  report(1, "rail +3V3", "MCU is running from it");
  { uint32_t mv = (uint32_t)(hal_adc_mv(PIN_VSYS_SENSE) * 3.0f);
    snprintf(msg, sizeof msg, "%lu mV (divider R4 / R5, x3.0)", (unsigned long)mv);
    report(mv > 2500 && mv < 6000, "rail VSYS", msg); }
  delay(100);

  // ---- bus 0: SPI (MISO PIN_ADS_MISO, MOSI PIN_ADS_MOSI, SCK PIN_ADS_SCK)
  hal_spi_begin(PIN_ADS_SCK, PIN_ADS_MISO, PIN_ADS_MOSI);
  { bool up = ads1292::begin(); bool ok = ads1292::selftest(msg, sizeof msg);
    report(up && ok, "U2 ads1292", msg); ads1292::end(); }
  hal_spi_end();

  // ---- bus 1: I2C (SCL PIN_IMU_SCL, SDA PIN_IMU_SDA)
  hal_i2c_begin(PIN_IMU_SDA, PIN_IMU_SCL);
  snprintf(msg, sizeof msg, "address 0x6A"); report(i2c_ack(0x6A), "I2C bus, U3 answers", msg);
  { bool up = lsm6ds3::begin(); bool ok = lsm6ds3::selftest(msg, sizeof msg);
    report(up && ok, "U3 lsm6ds3", msg); lsm6ds3::end(); }
  hal_i2c_end();

  // ---- other parts
  { bool up = led::begin(); bool ok = led::selftest(msg, sizeof msg);
    report(-1, "D1 led", msg); led::end(); }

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
