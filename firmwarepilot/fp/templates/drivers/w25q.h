// Winbond W25Q SPI NOR flash: JEDEC ID check. Add a file system (LittleFS / SdFat) on top for logging.
#pragma once
#include <Arduino.h>
#include "hal.h"
#include "design_config.h"
namespace w25q {
static uint8_t id[3] = {0, 0, 0};
inline bool begin() {
  pinMode(W25Q_CS_PIN, OUTPUT); digitalWrite(W25Q_CS_PIN, HIGH);
  HAL_SPI.beginTransaction(SPISettings(1000000, MSBFIRST, SPI_MODE0));
  digitalWrite(W25Q_CS_PIN, LOW);
  HAL_SPI.transfer(0x9F);
  for (uint8_t i = 0; i < 3; i++) id[i] = HAL_SPI.transfer(0);
  digitalWrite(W25Q_CS_PIN, HIGH);
  HAL_SPI.endTransaction();
  return id[0] == 0xEF;
}
inline void end() {}
inline void update() {}
inline bool selftest(char *msg, size_t n) {
  snprintf(msg, n, "JEDEC ID %02X %02X %02X (EF 40 xx = Winbond), %lu Mbit", id[0], id[1], id[2],
           (unsigned long)(id[2] >= 0x10 && id[2] <= 0x22 ? (1UL << (id[2] - 0x11 + 1)) : 0));
  return id[0] == 0xEF;
}
}  // namespace w25q
