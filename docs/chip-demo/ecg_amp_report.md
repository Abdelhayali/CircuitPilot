# ecg_amp.sp: simulation report

Process IHP SG13G2 (130 nm), ngspice with the process' own device models (PSP 103.6). Corner tt, 27 °C, supply 1.5 V, reference 0.6 V, bias current 0.5 µA.

**All targets pass.**

| Measure | Value | Target | |
|---|---|---|---|
| Supply current | 7.99 µA | at most 10 | pass |
| Power | 11.99 µW |  |  |
| Output DC level | 0.600 V |  |  |
| Gain (mid-band) | 39.81 dB | 38 to 42 | pass |
| High-pass corner | 0.018 Hz | at most 0.5 | pass |
| Low-pass corner | 149.5 Hz | 100 to 250 | pass |
| Input noise in the band | 1.11 µVrms | at most 1.5 | pass |
| Noise efficiency factor | 9.87  |  |  |
| CMRR at the mains frequency | 84.1 dB | at least 80 | pass |
| PSRR at the mains frequency | 99.9 dB | at least 70 | pass |
| Gain on the ECG signal, with offset | 39.51 dB | 38 to 42 | pass |
| Output swing on the ECG signal | 118.1 mVpp |  |  |
| Output average during the ECG signal | 0.608 V |  |  |

Noise is integrated from 0.5 to 150 Hz. CMRR is measured at 50 Hz with the input capacitors 0.03 % unequal (the worse of the two directions). The ECG test applies a 1 mV R wave on a 300 mV electrode offset with 100 mV of 50 Hz on both inputs.

## Sizes

w_in = 2400u, l_in = 3u, w_ld = 20u, l_ld = 100u, w_t = 60u, l_t = 4u, m_tail = 12, m_out = 3, w_o = 5u, l_o = 100u, m_cin = 30, l_cfb = 9u, c_c = 2p, r_z = 80k, b_lp = 60, m_clp = 39, mismatch = 0

## Netlist

```spice
* ECG readout front-end for IHP SG13G2 (130 nm): capacitively coupled amplifier
* gain = Cin / Cfb, high-pass from the pseudo-resistors, low-pass from Rlp and Clp
* supply 1.5 V; vref (0.6 V) and the bias current (0.5 uA into ibias) come from outside
.param w_in=2400u l_in=3u
.param w_ld=20u l_ld=100u
.param w_t=60u l_t=4u m_tail=12 m_out=3
.param w_o=5u l_o=100u
.param m_cin=30 l_cfb=9u
.param c_c=2p r_z=80k
.param b_lp=60 m_clp=39
.param mismatch=0

.subckt ecg_amp inp inn out vdd vss vref ibias
* input capacitors (30 um x 30 um MIM units, 1.36 pF each) and feedback capacitors
* mismatch: the tests set it to see the common-mode rejection of a real, slightly unequal pair
XCin1 inp gp cap_cmim w=30u l=30u m={m_cin*(1+mismatch)}
XCin2 inn gn cap_cmim w=30u l=30u m={m_cin}
XCfb1 o2 gn cap_cmim w=30u l={l_cfb}
XCfb2 vref gp cap_cmim w=30u l={l_cfb}
* pseudo-resistors (thick-oxide PMOS) give the DC point
XP1 gn m1 m1 m1 sg13_hv_pmos w=1u l=4u ng=1 m=1
XP2 o2 m1 m1 m1 sg13_hv_pmos w=1u l=4u ng=1 m=1
XP3 gp m2 m2 m2 sg13_hv_pmos w=1u l=4u ng=1 m=1
XP4 vref m2 m2 m2 sg13_hv_pmos w=1u l=4u ng=1 m=1
* bias mirror
XMB ibias ibias vdd vdd sg13_hv_pmos w={w_t} l={l_t} ng=4 m=1
XM5 tail ibias vdd vdd sg13_hv_pmos w={w_t} l={l_t} ng=4 m={m_tail}
* first stage: thick-oxide PMOS pair (no gate leakage), NMOS mirror load
XM1 n1 gn tail tail sg13_hv_pmos w={w_in} l={l_in} ng=120 m=1
XM2 o1 gp tail tail sg13_hv_pmos w={w_in} l={l_in} ng=120 m=1
XM3 n1 n1 vss vss sg13_lv_nmos w={w_ld} l={l_ld} ng=1 m=1
XM4 o1 n1 vss vss sg13_lv_nmos w={w_ld} l={l_ld} ng=1 m=1
* second stage
XM6 o2 o1 vss vss sg13_lv_nmos w={w_o} l={l_o} ng=1 m=1
XM7 o2 ibias vdd vdd sg13_hv_pmos w={w_t} l={l_t} ng=4 m={m_out}
Cc o1 cz {c_c}
Rz cz o2 {r_z}
* low-pass: high-resistance poly resistor and MIM capacitor
XRlp o2 out vss rhigh w=0.5u l=100u b={b_lp} m=1
XClp out vss cap_cmim w=30u l=30u m={m_clp}
.ends

* starting voltages for the DC solution (x1 is the amplifier in every test)
.nodeset v(x1.gn)=0.6 v(x1.gp)=0.6 v(x1.o2)=0.6 v(x1.m1)=0.6 v(x1.m2)=0.6 v(x1.o1)=0.6 v(x1.n1)=0.6 v(x1.tail)=1.2
```
