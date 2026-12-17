// design_config.h: what each driver is wired to. Made by FirmwarePilot.
#pragma once
#include "design_pins.h"

#define DEVICE_NAME "PPG_Motion_Band_ESP3"

// U2: Maxim MAX30102 pulse oximeter
#define MAX30102_SDA_PIN      PIN_I2C_SDA
#define MAX30102_SCL_PIN      PIN_I2C_SCL
#define MAX30102_INT_PIN      PIN_PPG_INT
#define MAX30102_ADDR         0x57
#define MAX30102_RATE_HZ      100

// U3: ST LSM6DS3 / LSM6DS3TR-C 6-axis IMU
#define LSM6DS3_SDA_PIN      PIN_I2C_SDA
#define LSM6DS3_SCL_PIN      PIN_I2C_SCL
#define LSM6DS3_INT_PIN      PIN_IMU_INT1
#define LSM6DS3_ADDR         0x6A
#define LSM6DS3_RATE_HZ      100

// D1: WS2812 / SK6812 addressable RGB LED
#define WS2812_PIN          PIN_LED_DIN
#define WS2812_COUNT     1
