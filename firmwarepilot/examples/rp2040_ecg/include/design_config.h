// design_config.h: what each driver is wired to. Made by FirmwarePilot.
#pragma once
#include "design_pins.h"

#define DEVICE_NAME "ECG_Logger_Pico"

// U2: TI ADS1292 / ADS1292R 2-channel ECG ADC
#define ADS1292_SCK_PIN      PIN_ADS_SCK
#define ADS1292_MOSI_PIN     PIN_ADS_MOSI
#define ADS1292_MISO_PIN     PIN_ADS_MISO
#define ADS1292_CS_PIN       PIN_ADS_CS
#define ADS1292_DRDY_PIN     PIN_ADS_DRDY
#define ADS1292_START_PIN    PIN_ADS_START
#define ADS1292_RESET_PIN    PIN_ADS_RESET
#define ADS1292_RATE_HZ      500

// U3: ST LSM6DS3 / LSM6DS3TR-C 6-axis IMU
#define LSM6DS3_SDA_PIN      PIN_IMU_SDA
#define LSM6DS3_SCL_PIN      PIN_IMU_SCL
#define LSM6DS3_INT_PIN      (-1)
#define LSM6DS3_ADDR         0x6A
#define LSM6DS3_RATE_HZ      50

// D1: Indicator LED
#define LED_PIN          PIN_LED_STATUS
#define LED_ACTIVE_LOW   0
