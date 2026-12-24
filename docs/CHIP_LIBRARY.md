# ChipPilot library

51 analog blocks and 40 digital blocks to start from. Pick one in ChipPilot under **Start from**, or ask the assistant for it.

- **Analog blocks** are transistor-level netlists for IHP SG13G2 (130 nm) with tests, targets and sizing ranges. After you change
  the circuit, the process or a target, **Auto-size** finds new sizes and **Make the layout** draws the block again.
- **Digital blocks** are Verilog with a testbench. Each testbench passes, and each block is synthesizable. The cell counts are
  generic gates before mapping to a process.
- ARM processors are not included: they need a licence from Arm. The RISC-V processor does the same job, and the APB and AHB
  blocks connect your logic to an Arm core you have licensed.
- Not checked yet: silicon. The analog figures are for the typical corner before layout; a table further down shows the wiring, the corners and random samples.

## Analog blocks

50 of 50 have a clean layout (DRC 0, LVS match). "Not tried yet" means only the simulation was run.

### Amplifiers

| Id | Block | Simulated (typical corner) | Layout |
|---|---|---|---|
| `rx_amp` | Receiver amplifier (21 MHz) | targets pass | clean |
| `preamp_140` | Preamplifier, 140 MHz (Three inverter stages) | gain 55.7 dB, f hp 37700000, f lp 317000000, noise 55.4 µV, idd 680 µA | clean, 89 × 72 µm |
| `lna_inv` | Low-noise amplifier, 50 ohm (Resistive feedback, 50 ohm input) | gain140 21.4 dB, s11 -9.71 dB, bw 2870 MHz, nf 4.31 dB, idd 1140 µA | clean, 45 × 19 µm |
| `tia` | Transimpedance amplifier (Shunt feedback) | gain 52 kΩ, bw 120 MHz, in 12.4 nA, idd 707 µA | clean, 51 × 36 µm |
| `pga` | Programmable-gain amplifier (1, 2, 4, 8) (Op-amp with switched resistors) | err2 0.0391 %, err4 -0.0622 %, err8 -1.43 %, bw8 2.42 MHz, idd 36.3 µA | clean, 147 × 92 µm |
| `lim_amp` | Limiting amplifier, differential (Three differential pairs with resistor loads) | gain140 37.2 dB, bw 354 MHz, idd 268 µA | clean, 263 × 117 µm |
| `buf_sf` | Output buffer, unity gain (Super source follower) | gain 0.945 V, rout ohm 75.4, bw 129 MHz, idd 82.7 µA | clean, 179 × 74 µm |

### Op-amps

| Id | Block | Simulated (typical corner) | Layout |
|---|---|---|---|
| `ota_5t` | OTA, five transistors (Five transistors, one stage) | dc gain 29.5 dB, gbw 11.9 MHz, pm 80.6 °, slew vus 5.36, idd 12.4 µA | clean, 83 × 46 µm |
| `ota_mirror` | OTA, current mirror (Current mirrors, one stage) | dc gain 33.9 dB, gbw 22.2 MHz, pm 68.7 °, slew vus 10.4, idd 36.8 µA | clean, 93 × 54 µm |
| `ota_tele` | OTA, telescopic cascode (Telescopic cascode) | dc gain 46.2 dB, gbw 13.7 MHz, pm 64.8 °, slew vus 3.55, idd 12.3 µA | clean, 103 × 66 µm |
| `ota_folded` | OTA, folded cascode (Folded cascode) | dc gain 52.9 dB, gbw 19 MHz, pm 80.9 °, slew vus 6.57, idd 20 µA | clean, 124 × 70 µm |
| `opamp_miller` | Op-amp, two-stage Miller (Two stages, Miller capacitor) | dc gain 52.1 dB, gbw 9.03 MHz, pm 66.4 °, slew vus 4.5, idd 35.4 µA | clean, 132 × 85 µm |
| `opamp_ab` | Op-amp, class AB output (Two stages, class AB output) | dc gain 43.1 dB, gbw 8.41 MHz, pm 64.6 °, slew vus 3.4, idd 24.6 µA | clean, 188 × 121 µm |
| `ota_fd` | OTA, fully differential (Fully differential, with common-mode loop) | dc gain 26.1 dB, gbw 15.4 MHz, cm err -0.653 mV, idd 13.1 µA | clean, 133 × 132 µm |

### Comparators

| Id | Block | Simulated (typical corner) | Layout |
|---|---|---|---|
| `comp` | Comparator with hysteresis | targets pass | clean |
| `comp_strongarm` | Comparator, StrongARM latch (StrongARM latch (clocked)) | offset 0.0558 mV, delay 393 ps, energy 112 fJ | clean, 86 × 53 µm |
| `comp_dtail` | Comparator, double tail (Double-tail latch (clocked)) | offset 0.154 mV, delay 293 ps, energy 227 fJ | clean, 88 × 58 µm |
| `comp_2stage` | Comparator, two-stage (Open-loop amplifier (no clock)) | hyst 0.0026 mV, offset 1.4 mV, delay 7.45 ns, idd 17.1 µA | clean, 101 × 51 µm |
| `comp_az` | Comparator, auto-zero (Auto-zero, inverter based (clocked)) | offset -0.295 mV, idd 76.7 µA | clean, 95 × 65 µm |
| `schmitt` | Schmitt trigger (Schmitt trigger) | hyst 341 mV, v up 0.781, v dn 0.44 | clean, 52 × 34 µm |

### Detectors

| Id | Block | Simulated (typical corner) | Layout |
|---|---|---|---|
| `env_det` | Envelope detector (21 MHz carrier) | targets pass | clean |
| `env_sf140` | Envelope detector, source follower (140 MHz) (Source follower) | env 34.8 mV, ripple 7.63 mV, rise 23.3 ns, fall 42.3 ns, idd 7.79 µA | clean, 123 × 94 µm |
| `env_fw` | Envelope detector, full wave (Full wave, differential pair of followers) | env 37.9 mV, ripple 6.02 mV, rise 16.3 ns, fall 31.9 ns, idd 7.85 µA | clean, 113 × 95 µm |
| `env_sq` | Envelope detector, square law with gain (Square-law, common source) | env 248 mV, ripple 9.98 mV, rise 32.3 ns, fall 47.7 ns, idd 5.32 µA | clean, 107 × 94 µm |
| `peak_det` | Peak detector with reset (Op-amp with follower and reset) | err 14.3 mV, droop 8.99 mV, idd 8.83 µA | clean, 153 × 153 µm |
| `rssi` | Signal strength (RSSI), logarithmic (Successive detection, logarithmic) | slope mvdb 9.69, range 356 mV, idd 209 µA | clean, 270 × 151 µm |
| `ook_rx` | On-off keying receiver (carrier to data) (Detector, offset and comparator in one block) | v on 1.2, v off 0, on delay 34.7 ns, off delay 17.9 ns, idd 13.9 µA | clean, 125 × 92 µm |

### ADC and DAC

| Id | Block | Simulated (typical corner) | Layout |
|---|---|---|---|
| `ramp_adc` | Ramp ADC front end (8 bits with a counter) | targets pass | clean |
| `sar6` | SAR ADC, 6 bits (SAR, 6 bits, capacitor DAC) | cerr1 -0.5 LSB, cerr2 -0.3 LSB, cerr3 -0.5 LSB, err1 0.601 LSB, err2 0.601 LSB | clean, 195 × 160 µm |
| `sar8` | SAR ADC, 8 bits (SAR, 8 bits, capacitor DAC) | cerr1 -1.5 LSB, cerr2 -0.7 LSB, cerr3 -1.5 LSB, err1 0.951 LSB, err2 1.2 LSB | clean, 264 × 236 µm |
| `sar10` | SAR ADC, 10 bits (SAR, 10 bits, capacitor DAC) | cerr1 -1.5 LSB, cerr2 -1.3 LSB, cerr3 -0.5 LSB, err1 1.4 LSB, err2 1.9 LSB | clean, 376 × 304 µm |
| `flash3` | Flash ADC, 3 bits (Flash, 3 bits) | code1 1, code2 6, err1 -0.0118 LSB, err4 -0.0182 LSB, err7 -0.0185 LSB | clean, 281 × 255 µm |
| `sdm1` | Sigma-delta modulator, first order (Sigma-delta, first order) | code 99, err1 -0.965 %, err2 -0.119 %, err3 -0.743 %, idd 13 µA | clean, 163 × 156 µm |
| `dac_r2r` | DAC, R-2R ladder, 6 bits (R-2R ladder, 6 bits) | dnl mid -0.0639 LSB, inl q1 -0.00659 LSB, inl q3 -0.0371 LSB, span 1180 mV | clean, 129 × 91 µm |
| `dac_isteer` | DAC, current steering, 5 bits (Current steering, 5 bits) | dnl mid -0.073 LSB, inl q1 -0.206 LSB, inl q3 0.159 LSB, span 1290 mV, idd 81.6 µA | clean, 170 × 87 µm |

### References and supply

| Id | Block | Simulated (typical corner) | Layout |
|---|---|---|---|
| `ref_iptat` | Bias current source (1 uA) (Beta multiplier, constant gm) | iout 1.08 µA, line pct 2.82 V, ratio 1.88, i 100us 1.08, idd 5.67 µA | clean, 107 × 78 µm |
| `vref_sum` | Voltage reference, PTAT and threshold (PTAT current plus a threshold voltage) | vref 0.464 V, tc 192 ppm/°C, line mv 3.23 V, idd 6.74 µA | clean, 135 × 93 µm |
| `vref_2t` | Voltage reference, two transistors (Two transistors, picowatt) | vref 370 mV, tc 951 ppm/°C, line mv 15.4 V, power 0.0387 nW | clean, 55 × 32 µm |
| `ldo` | Voltage regulator (LDO), 1.2 V from 1.5 to 3.3 V (PMOS pass transistor, thick oxide) | vout 1.2 V, load 15.5 mV, line mv 0.736 V, psrr1k 61.8 dB, step mvpp 22.6 | clean, 145 × 120 µm |
| `por` | Power-on reset (RC delay and Schmitt trigger) | delay 6.97 µs, vend 1.2, v early 0.029, idd 0.894 nA | clean, 116 × 110 µm |
| `vcm_buf` | Mid-supply buffer (vref for the other blocks) (Divider and buffer) | vcm 0.599 V, load 3.39 mV, dip 14.8 mV, ring 0 mV, idd 36.8 µA | clean, 193 × 169 µm |

### Oscillators

| Id | Block | Simulated (typical corner) | Layout |
|---|---|---|---|
| `vco_ring` | Voltage-controlled oscillator, 140 MHz (Current-starved ring, five stages) | f2 137 MHz, kvco mhz 296 V, idd 71.1 µA | clean, 120 × 86 µm |
| `dco_ring` | Digitally controlled ring oscillator (Ring with a 6-bit current DAC) | flock 139 MHz, lock 2.86 µs, f1 108 MHz, f3 287 MHz, step 3.73 MHz | clean, 206 × 130 µm |
| `osc_relax` | Low-power clock, 1 MHz (Relaxation, current and Schmitt trigger) | f 0.952 MHz, duty 43.3 %, idd 10.2 µA | clean, 104 × 80 µm |
| `osc_xtal` | Crystal oscillator, 16 MHz (Pierce, for an external crystal) | rneg ohm -2680, f 16.1 MHz, idd 323 µA | clean, 76 × 116 µm |

### Filters, mixers, switches

| Id | Block | Simulated (typical corner) | Layout |
|---|---|---|---|
| `lpf_gmc` | Low-pass filter, 10 kHz, second order (gm-C, second order) | fc 12.1 kHz, peaking 0 dB, att100k 36.3 dB, idd 2.11 µA | clean, 175 × 154 µm |
| `mixer_gilbert` | Mixer, double balanced (Double-balanced Gilbert cell) | conv 11.5 dB, idd 44.5 µA | clean, 150 × 80 µm |
| `sample_hold` | Sample and hold (Switch, capacitor and buffer) | err hi -1.88 mV, err lo -1.03 mV, idd 107 µA | clean, 187 × 109 µm |
| `lvl_up` | Level shifter, 1.2 V to 3.3 V (Cross-coupled, thick oxide) | v hi 3.3, v lo 0, rise 0.406 ns, fall 0.754 ns | clean, 58 × 37 µm |
| `tx_driver` | Electrode driver, 140 MHz (Tapered inverters with enable) | swing 1.22 V, rise 136 ps, v offpp 0, power 2.42 mW | clean, 108 × 60 µm |
| `ook_tx140` | On-off keying transmitter, 140 MHz (Oscillator, switch and driver in one block) | swing 1.21 V, f 137 MHz, v offpp 0, power 1.19 mW | clean, 148 × 104 µm |

<!-- checks -->
## With the wiring, at the corners, with random differences

The tables above are for the typical corner without the wires. This one shows how much margin the start circuits have:

- **With the wiring:** all targets again, with the resistance and capacitance of the wires in the layout.
- **Corners:** the circuit without wires at 21 combinations of process corner, -20 to 85 °C and supply ±10 %. The number says how
  many of them meet every target.
- **Random samples:** 40 circuits with random differences between the transistors. The number is how many meet every target.
- A run without a value counts as a miss. "Not finished" means that the simulation reached its time limit: nothing is known then.

32 of 50 blocks meet all targets with their wiring, and 10 meet them at all 21 corners. **The blocks are start circuits, not
finished ones.** Run **Auto-size** and these checks for your own targets before you use a block in a chip.

| Id | With the wiring | Corners | Random samples |
|---|---|---|---|
| `comp` | pass | 19 of 21 | 32 of 40 |
| `env_det` | pass | 21 of 21 | 40 of 40 |
| `rx_amp` | misses f lp | 19 of 21 | 40 of 40 |
| `ramp_adc` | pass | 11 of 21 | 2 of 40 |
| `ota_5t` | pass | 15 of 21 | 40 of 40 |
| `ota_mirror` | pass | 18 of 21 | 37 of 40 |
| `ota_tele` | pass | 11 of 21 | 19 of 40 |
| `ota_folded` | pass | 19 of 21 | 32 of 40 |
| `opamp_miller` | pass | 16 of 21 | 39 of 40 |
| `opamp_ab` | misses slew | 12 of 21 | 19 of 40 |
| `ota_fd` | pass | 11 of 21 | 39 of 40 |
| `preamp_140` | misses f lp, noise | 10 of 21 | 37 of 40 |
| `lna_inv` | misses s11, nf | 13 of 21 | 38 of 40 |
| `tia` | pass | 19 of 21 | 40 of 40 |
| `pga` | pass | 21 of 21 | 32 of 40 |
| `lim_amp` | misses bw | 19 of 21 | 38 of 40 |
| `buf_sf` | pass | 21 of 21 | 40 of 40 |
| `comp_strongarm` | misses delay, energy, offset | 19 of 21 | not finished |
| `comp_dtail` | misses offset, delay, energy | 12 of 21 | not finished |
| `comp_2stage` | pass | 21 of 21 | 22 of 40 |
| `comp_az` | misses offset | 11 of 21 | 32 of 40 |
| `schmitt` | pass | 21 of 21 | 40 of 40 |
| `env_sf140` | misses env | 21 of 21 | 40 of 40 |
| `env_fw` | pass | 21 of 21 | 40 of 40 |
| `env_sq` | pass | 20 of 21 | 39 of 40 |
| `peak_det` | pass | 10 of 21 | 29 of 40 |
| `rssi` | misses slope, range | 21 of 21 | not finished |
| `ook_rx` | pass | 11 of 21 | 32 of 40 |
| `ref_iptat` | pass | 1 of 21 | 16 of 40 |
| `vref_sum` | pass | 1 of 21 | 7 of 40 |
| `vref_2t` | pass | 7 of 21 | 16 of 40 |
| `ldo` | misses load, step | 19 of 21 | 40 of 40 |
| `por` | pass | 21 of 21 | 40 of 40 |
| `vcm_buf` | pass | 1 of 21 | 40 of 40 |
| `vco_ring` | misses f2, kvco | 6 of 21 | 20 of 40 |
| `dco_ring` | not finished | 8 of 21 | not finished |
| `osc_relax` | pass | 15 of 21 | 36 of 40 |
| `osc_xtal` | pass | 19 of 21 | not finished |
| `sar6` | not finished | not finished | not finished |
| `sar8` | misses cerr1, cerr2, cerr3 and 4 more | 20 of 21 | not finished |
| `flash3` | not finished | not finished | not finished |
| `sdm1` | misses code | 0 of 21 | not finished |
| `dac_r2r` | pass | 11 of 21 | 21 of 40 |
| `dac_isteer` | pass | 13 of 21 | 33 of 40 |
| `lpf_gmc` | pass | 11 of 21 | 33 of 40 |
| `mixer_gilbert` | pass | 21 of 21 | 40 of 40 |
| `sample_hold` | pass | 7 of 21 | 26 of 40 |
| `lvl_up` | pass | 11 of 21 | 40 of 40 |
| `tx_driver` | pass | 11 of 21 | 40 of 40 |
| `ook_tx140` | misses swing, f, power | 3 of 21 | not finished |

<!-- /checks -->

## Digital blocks

### Processors

| Id | Block | Cells | Flip-flops |
|---|---|---|---|
| `rv_mcu` | RISC-V microcontroller. RV32I core with program ROM, RAM, UART, 8 GPIO pins and a timer interrupt. Runs a demo program; replace rv_rom.v with your own. | 13004 | 2408 |
| `rv32i` | RISC-V core (RV32I). 32-bit processor core with one memory bus and an interrupt. 3 to 5 clocks per instruction, small. | 8430 | 1158 |

### Interfaces

| Id | Block | Cells | Flip-flops |
|---|---|---|---|
| `uart` | UART. Transmitter and receiver, 8N1, any baud rate. | 364 | 71 |
| `spi_master` | SPI master. 8 bits per transfer, all four modes, programmable speed. | 137 | 34 |
| `spi_slave` | SPI slave with 16 registers. Lets a microcontroller set up and read your chip over SPI. | 532 | 159 |
| `i2c_master` | I2C master. Start, write, read, stop; repeated start and clock stretching. | 184 | 44 |
| `i2c_slave` | I2C slave with 16 registers. Lets a microcontroller set up and read your chip over I2C. | 666 | 154 |
| `gpio` | GPIO, 8 pins. Direction, output, input and edge interrupts. | 249 | 64 |
| `pwm4` | PWM, 4 channels. 12 bits, one shared period, no glitches when the duty changes. | 376 | 64 |
| `timer32` | Timer, 32 bits. Prescaler, compare interrupt and input capture. | 348 | 77 |
| `watchdog` | Watchdog. Resets the chip when the software hangs. | 234 | 32 |
| `debounce` | Button debouncer. One clean pulse per press and release. | 162 | 25 |

### Wireless links

| Id | Block | Cells | Flip-flops |
|---|---|---|---|
| `ook_tx` | OOK transmitter, packets. Preamble, sync word, length, data and CRC, Manchester coded. Drives the carrier switch of the analog transmitter. | 776 | 170 |
| `ook_rx` | OOK receiver, packets. Finds the bit timing, the sync word and the packet, and checks the CRC. Sits behind the analog receiver. | 364 | 69 |
| `manchester` | Manchester encoder and decoder. Single bytes over one wire, without a shared clock. | 167 | 59 |

### Memory

| Id | Block | Cells | Flip-flops |
|---|---|---|---|
| `ram_sp` | RAM, 64 x 32 bits. One port, write mask per byte. Built from flip-flops. | 4446 | 2080 |
| `ram_dp` | RAM with two ports, 64 x 8 bits. Writes and reads at the same time, each with its own clock. | 1178 | 520 |
| `rom_sine` | ROM, 64 x 8 bits. Holds a sine table; put your own data in. | 121 | 8 |
| `fifo` | FIFO, 16 bytes. Buffer between two blocks with one clock. | 341 | 138 |
| `fifo_async` | FIFO between two clocks, 16 bytes. Carries data safely from one clock to another. | 392 | 168 |
| `cache` | Cache, 16 lines. Between a processor and a slow memory. Fits the bus of the RISC-V core. | 1775 | 774 |

### AI accelerators

| Id | Block | Cells | Flip-flops |
|---|---|---|---|
| `nn_accel` | Neural network accelerator. Runs small fully connected networks (8-bit numbers, ReLU), layer by layer, 4 products per clock. Gives the winning class. | 11280 | 2622 |
| `systolic4` | Systolic array, 4 x 4. Multiplies two 4 x 4 matrices with 16 multipliers in 10 clocks. | 12392 | 614 |
| `mac4` | Multiply-accumulate unit, 4 lanes. The basic part of every neural network. | 2422 | 44 |
| `conv3x3` | Image filter, 3 x 3. Convolution of a camera picture, one pixel per clock. | 5577 | 601 |

### Signal processing

| Id | Block | Cells | Flip-flops |
|---|---|---|---|
| `fir8` | FIR filter, 8 coefficients. Programmable, one shared multiplier. | 2063 | 236 |
| `biquad` | IIR filter (biquad). Low-pass, high-pass or notch, for example 50 Hz out of an ECG. | 3901 | 140 |
| `cic` | Decimator for sigma-delta (CIC). Turns the bits of the analog block sdm1 into numbers. No multipliers. | 901 | 140 |
| `cordic` | Sine and cosine (CORDIC). 16 bits, no multipliers. | 1320 | 95 |
| `fft16` | FFT, 16 points. Complex, 16 bits, 32 clocks. | 10863 | 519 |
| `qrs_detect` | Heart beat detector. Finds the R waves of an ECG and measures the time between beats. | 3375 | 394 |

### Security and checks

| Id | Block | Cells | Flip-flops |
|---|---|---|---|
| `aes128` | AES-128 encryption. One block of 16 bytes in 11 clocks. | 10949 | 397 |
| `sha256` | SHA-256. Fingerprint of a message, 65 clocks per 64 bytes. | 6830 | 1033 |
| `crc32` | CRC-32. One byte per clock, as in Ethernet. | 215 | 32 |
| `prng` | Pseudo-random numbers. 32-bit shift register. Not for secret keys. | 131 | 32 |

### Buses and glue

| Id | Block | Cells | Flip-flops |
|---|---|---|---|
| `apb_regs` | APB registers. Attaches your block to an Arm or RISC-V system. | 691 | 160 |
| `ahb_apb` | AHB-Lite to APB bridge. From the bus of an Arm Cortex-M to simple peripherals. | 232 | 90 |
| `arbiter4` | Arbiter, 4 users. Shares one resource in turn. | 56 | 6 |

### Logic for the analog blocks

| Id | Block | Cells | Flip-flops |
|---|---|---|---|
| `vco_adc` | Counter for a VCO-based ADC. With the analog block vco_ring it makes a complete ADC. | 343 | 88 |
| `fll` | Frequency-locked loop for a ring oscillator. Holds the analog block dco_ring at an exact frequency from a slow reference clock, and follows temperature and supply. | 997 | 103 |

This page is made by `tools/make_chip_library_doc.mjs` from the results of `tools/check_templates.py` and `tools/check_chiplib.py`.
