// design_config.h: what each driver is wired to. Made by FirmwarePilot.
#pragma once
#include "design_pins.h"

#define DEVICE_NAME "ECG_Patch_nRF52"

// U2: NeuroSky BMD101 ECG front end
#define BMD101_RX_PIN       PIN_ECG_TX
#define BMD101_TX_PIN       (-1)
#define BMD101_RATE_HZ      250

// U3: Maxim MAX30205 body temperature sensor
#define MAX30205_SDA_PIN      PIN_I2C_SDA
#define MAX30205_SCL_PIN      PIN_I2C_SCL
#define MAX30205_ADDR         0x48
#define MAX30205_RATE_HZ      1

// U4: ST LSM6DS3 / LSM6DS3TR-C 6-axis IMU
#define LSM6DS3_SDA_PIN      PIN_I2C_SDA
#define LSM6DS3_SCL_PIN      PIN_I2C_SCL
#define LSM6DS3_INT_PIN      PIN_IMU_INT1
#define LSM6DS3_ADDR         0x6A
#define LSM6DS3_RATE_HZ      50

// U5: Winbond W25Q SPI NOR flash
#define W25Q_SCK_PIN      PIN_FLASH_SCK
#define W25Q_MOSI_PIN     PIN_FLASH_MOSI
#define W25Q_MISO_PIN     PIN_FLASH_MISO
#define W25Q_CS_PIN       PIN_FLASH_CS

// D1: Indicator LED
#define LED_PIN          PIN_LED_STATUS
#define LED_ACTIVE_LOW   0
