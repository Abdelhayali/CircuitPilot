* Ramp (single-slope) ADC front end for IHP SG13G2 (130 nm), 1.2 V
* rst high empties the ramp capacitor; when rst goes low a small current charges it, and cmp goes high
* when the ramp passes vin. A counter in the digital part measures that time: 1 count = 1 clock period.
* With 50 nA into 16 pF the ramp climbs 0.8 V in 256 us (8 bits at a 1 MHz clock).
* The bias current (1 uA) is pulled out of ibias.
* digital: rst in, cmp out
.param w_cr=73u m_cr=2
.param w_r=0.5u l_r=5u
.param w_in=8u l_in=0.5u
.param w_d=2u w_x=2.2u l_ld=1u
.param w_b=4u l_b=2u m_tail=4
.subckt ramp_adc vin rst cmp vdd vss ibias
* bias and ramp current (1/20 of the bias)
XMB ibias ibias vdd vdd sg13_lv_pmos w={w_b} l={l_b} ng=1 m=1
XMR ramp ibias vdd vdd sg13_lv_pmos w={w_r} l={l_r} ng=1 m=1
XCr vss ramp cap_cmim w={w_cr} l={w_cr} m={m_cr}
XMsw ramp rst vss vss sg13_lv_nmos w=1u l=0.5u ng=1 m=1
* comparator: cmp high when the ramp is above vin
XM5 tail ibias vdd vdd sg13_lv_pmos w={w_b} l={l_b} ng=1 m={m_tail}
XM1 a ramp tail tail sg13_lv_pmos w={w_in} l={l_in} ng=2 m=1
XM2 b vin tail tail sg13_lv_pmos w={w_in} l={l_in} ng=2 m=1
XM3 a a vss vss sg13_lv_nmos w={w_d} l={l_ld} ng=1 m=1
XM4 b b vss vss sg13_lv_nmos w={w_d} l={l_ld} ng=1 m=1
XM3x a b vss vss sg13_lv_nmos w={w_x} l={l_ld} ng=1 m=1
XM4x b a vss vss sg13_lv_nmos w={w_x} l={l_ld} ng=1 m=1
XM6 o1 b vss vss sg13_lv_nmos w={w_d} l={l_ld} ng=1 m=1
XM8 m a vss vss sg13_lv_nmos w={w_d} l={l_ld} ng=1 m=1
XM9 m m vdd vdd sg13_lv_pmos w=4u l=1u ng=1 m=1
XM10 o1 m vdd vdd sg13_lv_pmos w=4u l=1u ng=1 m=1
XM11 cmp o1 vss vss sg13_lv_nmos w=1u l=0.13u ng=1 m=1
XM12 cmp o1 vdd vdd sg13_lv_pmos w=2u l=0.13u ng=1 m=1
.ends
