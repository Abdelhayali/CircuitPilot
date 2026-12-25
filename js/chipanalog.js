/* ChipPilot, analog mode: a SPICE netlist with the process' own device models (IHP SG13G2, ngspice on this PC),
   ready-made tests (gain, bandwidth, noise, CMRR, PSRR, an ECG signal with hum and electrode offset, power),
   targets with pass / fail, plots, and an assistant that sizes the circuit until the targets pass.
   Pure helpers first (tested with node), then the page. */
const ChipAnalog = (() => {
  const ECG_DRAFT = `* ECG readout front-end for IHP SG13G2 (130 nm): capacitively coupled amplifier
* gain = Cin / Cfb, high-pass from the pseudo-resistors, low-pass from Rlp and Clp
* supply 1.5 V; vref (0.6 V) and the bias current (0.5 uA into ibias) come from outside
.param w_in=600u l_in=1.5u
.param w_ld=10u l_ld=20u
.param w_t=60u l_t=4u m_tail=12 m_out=3
.param w_o=5u l_o=20u
.param m_cin=30 l_cfb=9u
.param w_cc=36u l_rz=30u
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
* compensation: MIM capacitor (2 pF) and poly resistor (about 90 kohm)
XCc o2 cz cap_cmim w={w_cc} l={w_cc}
XRz o1 cz vss rhigh w=0.5u l={l_rz} b=0 m=1
* low-pass: high-resistance poly resistor and MIM capacitor
XRlp o2 out vss rhigh w=0.5u l=100u b={b_lp} m=1
XClp out vss cap_cmim w=30u l=30u m={m_clp}
.ends

* starting voltages for the DC solution (x1 is the amplifier in every test)
.nodeset v(x1.gn)=0.6 v(x1.gp)=0.6 v(x1.o2)=0.6 v(x1.m1)=0.6 v(x1.m2)=0.6 v(x1.o1)=0.6 v(x1.n1)=0.6 v(x1.tail)=1.2
`;
  // more starting points: each with its netlist, tests, targets and conditions (all simulated and drawn clean with the IHP rules)
  const TEMPLATES = {
   "comp": {
    "label": "Comparator with hysteresis",
    "name": "comp.sp",
    "netlist": "* Comparator with hysteresis for IHP SG13G2 (130 nm), 1.2 V\n* out goes high when inp is above inn. The cross-coupled loads set the hysteresis (w_x against w_d).\n* The bias current (1 uA) is pulled out of ibias.\n* digital: out out\n.param w_in=8u l_in=0.5u\n.param w_d=2u w_x=2.6u l_ld=1u\n.param w_b=4u l_b=2u m_tail=4\n.subckt comp inp inn out vdd vss ibias\nXMB ibias ibias vdd vdd sg13_lv_pmos w={w_b} l={l_b} ng=1 m=1\nXM5 tail ibias vdd vdd sg13_lv_pmos w={w_b} l={l_b} ng=1 m={m_tail}\nXM1 a inp tail tail sg13_lv_pmos w={w_in} l={l_in} ng=2 m=1\nXM2 b inn tail tail sg13_lv_pmos w={w_in} l={l_in} ng=2 m=1\nXM3 a a vss vss sg13_lv_nmos w={w_d} l={l_ld} ng=1 m=1\nXM4 b b vss vss sg13_lv_nmos w={w_d} l={l_ld} ng=1 m=1\nXM3x a b vss vss sg13_lv_nmos w={w_x} l={l_ld} ng=1 m=1\nXM4x b a vss vss sg13_lv_nmos w={w_x} l={l_ld} ng=1 m=1\n* second stage: b pulls o1 down, a (mirrored) pulls it up\nXM6 o1 b vss vss sg13_lv_nmos w={w_d} l={l_ld} ng=1 m=1\nXM8 m a vss vss sg13_lv_nmos w={w_d} l={l_ld} ng=1 m=1\nXM9 m m vdd vdd sg13_lv_pmos w=4u l=1u ng=1 m=1\nXM10 o1 m vdd vdd sg13_lv_pmos w=4u l=1u ng=1 m=1\n* output inverter\nXM11 out o1 vss vss sg13_lv_nmos w=1u l=0.13u ng=1 m=1\nXM12 out o1 vdd vdd sg13_lv_pmos w=2u l=0.13u ng=1 m=1\n.ends\n",
    "tests": [],
    "own": "=== TEST: trip points ===\nVdd vdd 0 1.2\nIb ibias 0 1u\nVn inn 0 0.6\nVp inp 0 pwl(0 0.55 2m 0.65 4m 0.55)\nX1 inp inn out vdd 0 ibias comp\nCl out 0 20f\ntran 2u 4m\nmeas tran vth_up find v(inp) when v(out)=0.6 rise=1\nmeas tran vth_dn find v(inp) when v(out)=0.6 fall=1\nlet hyst_mv = (vth_up - vth_dn) * 1e3\nlet offset_mv = ((vth_up + vth_dn) / 2 - 0.6) * 1e3\nprint hyst_mv offset_mv\nplot v(out)\n=== END ===\n\n=== TEST: delay ===\nVdd vdd 0 1.2\nIb ibias 0 1u\nVn inn 0 0.6\nVp inp 0 pulse(0.55 0.65 2u 1n 1n 10u 20u)\nX1 inp inn out vdd 0 ibias comp\nCl out 0 20f\ntran 5n 22u\nmeas tran t_in when v(inp)=0.6 rise=1\nmeas tran t_out when v(out)=0.6 rise=1\nlet delay_ns = (t_out - t_in) * 1e9\nmeas tran i_avg avg i(Vdd) from=0 to=20u\nlet idd_ua = -i_avg * 1e6\nprint delay_ns idd_ua\nplot v(out)\n=== END ===\n",
    "cond": {
     "vdd": 1.2
    },
    "targets": {
     "hyst_mv": {
      "min": 5,
      "max": 30
     },
     "offset_mv": {
      "min": -5,
      "max": 5
     },
     "delay_ns": {
      "max": 50
     },
     "idd_ua": {
      "max": 10
     }
    }
   },
   "env_det": {
    "label": "Envelope detector (21 MHz carrier)",
    "name": "env_det.sp",
    "netlist": "* Envelope detector for IHP SG13G2 (130 nm), 1.2 V: a source follower that follows the peaks of the carrier\n* out carries the envelope, base is the same stage without a signal: the baseline (compare out with base).\n* The bias current (1 uA) is pulled out of ibias.\n.param w_f=4u l_f=0.5u\n.param w_c=26u w_h=26u\n.param l_r=85u b_r=3\n.param w_b=4u l_b=2u w_s=2u l_s=4u\n.subckt env_det in out base vdd vss ibias\n* bias: 1 uA mirrored into two 0.5 uA sinks\nXMB ibias ibias vdd vdd sg13_lv_pmos w={w_b} l={l_b} ng=1 m=2\nXMP nb ibias vdd vdd sg13_lv_pmos w={w_b} l={l_b} ng=1 m=2\nXMN0 nb nb vss vss sg13_lv_nmos w={w_s} l={l_s} ng=1 m=2\nXMN1 out nb vss vss sg13_lv_nmos w={w_s} l={l_s} ng=1 m=1\nXMN2 base nb vss vss sg13_lv_nmos w={w_s} l={l_s} ng=1 m=1\n* followers: gates held at vdd through 1 Mohm, the carrier comes in through 1 pF\nXM1 vdd g1 out vss sg13_lv_nmos w={w_f} l={l_f} ng=1 m=1\nXM2 vdd g2 base vss sg13_lv_nmos w={w_f} l={l_f} ng=1 m=1\nXR1 vdd g1 vss rhigh w=0.5u l={l_r} b={b_r} m=1\nXR2 vdd g2 vss rhigh w=0.5u l={l_r} b={b_r} m=1\nXCin in g1 cap_cmim w={w_c} l={w_c}\nXCd vss g2 cap_cmim w={w_c} l={w_c}\n* hold capacitors\nXCh1 vss out cap_cmim w={w_h} l={w_h}\nXCh2 vss base cap_cmim w={w_h} l={w_h}\n.ends\n",
    "tests": [],
    "own": "=== TEST: on-off keyed carrier ===\n* 21 MHz carrier, 100 mV amplitude, on for 10 us and off for 10 us\nVdd vdd 0 1.2\nIb ibias 0 1u\nVc c 0 sin(0 0.1 21meg)\nVg gate 0 pulse(0 1 10u 50n 50n 10u 20u)\nBin in 0 v = v(c) * v(gate)\nX1 in out base vdd 0 ibias env_det\ntran 4n 40u\nlet env = v(out) - v(base)\nmeas tran env_on avg env from=15u to=19.5u\nmeas tran env_off avg env from=25u to=29.5u\nmeas tran rip pp env from=15u to=19.5u\nmeas tran i_avg avg i(Vdd) from=0 to=40u\nlet env_mv = (env_on - env_off) * 1e3\nlet ripple_mv = rip * 1e3\nlet idd_ua = -i_avg * 1e6\nmeas tran t_rise when env=env_mv*0.5e-3+env_off rise=1\nlet rise_us = (t_rise - 10u) * 1e6\nprint env_mv ripple_mv idd_ua rise_us\nplot env\n=== END ===\n",
    "cond": {
     "vdd": 1.2
    },
    "targets": {
     "env_mv": {
      "min": 25
     },
     "ripple_mv": {
      "max": 25
     },
     "rise_us": {
      "max": 1
     },
     "idd_ua": {
      "max": 6
     }
    }
   },
   "rx_amp": {
    "label": "Receiver amplifier (21 MHz)",
    "name": "rx_amp.sp",
    "netlist": "* Receiver amplifier for a 21 MHz body-channel carrier, IHP SG13G2 (130 nm), 1.2 V\n* two self-biased inverter stages, coupled with capacitors; each stage sets its own DC point through a resistor\n.param w_n=2u w_p=4u l_g=0.35u\n.param w_c=26u\n.param l_r=60u b_r=3\n.subckt rx_amp in out vdd vss\nXCin in g1 cap_cmim w={w_c} l={w_c}\nXMN1 o1 g1 vss vss sg13_lv_nmos w={w_n} l={l_g} ng=1 m=1\nXMP1 o1 g1 vdd vdd sg13_lv_pmos w={w_p} l={l_g} ng=1 m=1\nXR1 o1 g1 vss rhigh w=0.5u l={l_r} b={b_r} m=1\nXC2 o1 g2 cap_cmim w={w_c} l={w_c}\nXMN2 out g2 vss vss sg13_lv_nmos w={w_n} l={l_g} ng=1 m=1\nXMP2 out g2 vdd vdd sg13_lv_pmos w={w_p} l={l_g} ng=1 m=1\nXR2 out g2 vss rhigh w=0.5u l={l_r} b={b_r} m=1\n.ends\n",
    "tests": [
     "op",
     "ac",
     "noise"
    ],
    "own": "",
    "cond": {
     "vdd": 1.2,
     "vref": 0.6,
     "f1": 1000000,
     "f2": 40000000,
     "fmid": 21000000
    },
    "targets": {
     "gain_db": {
      "min": 40
     },
     "f_hp": {
      "max": 5000000
     },
     "f_lp": {
      "min": 40000000
     },
     "noise_uv": {
      "max": 80
     },
     "idd_ua": {
      "max": 150
     }
    }
   },
   "ramp_adc": {
    "label": "Ramp ADC front end (8 bits with a counter)",
    "name": "ramp_adc.sp",
    "netlist": "* Ramp (single-slope) ADC front end for IHP SG13G2 (130 nm), 1.2 V\n* rst high empties the ramp capacitor; when rst goes low a small current charges it, and cmp goes high\n* when the ramp passes vin. A counter in the digital part measures that time: 1 count = 1 clock period.\n* With 50 nA into 16 pF the ramp climbs 0.8 V in 256 us (8 bits at a 1 MHz clock).\n* The bias current (1 uA) is pulled out of ibias.\n* digital: rst in, cmp out\n.param w_cr=73u m_cr=2\n.param w_r=0.5u l_r=5u\n.param w_in=8u l_in=0.5u\n.param w_d=2u w_x=2.2u l_ld=1u\n.param w_b=4u l_b=2u m_tail=4\n.subckt ramp_adc vin rst cmp vdd vss ibias\n* bias and ramp current (1/20 of the bias)\nXMB ibias ibias vdd vdd sg13_lv_pmos w={w_b} l={l_b} ng=1 m=1\nXMR ramp ibias vdd vdd sg13_lv_pmos w={w_r} l={l_r} ng=1 m=1\nXCr vss ramp cap_cmim w={w_cr} l={w_cr} m={m_cr}\nXMsw ramp rst vss vss sg13_lv_nmos w=1u l=0.5u ng=1 m=1\n* comparator: cmp high when the ramp is above vin\nXM5 tail ibias vdd vdd sg13_lv_pmos w={w_b} l={l_b} ng=1 m={m_tail}\nXM1 a ramp tail tail sg13_lv_pmos w={w_in} l={l_in} ng=2 m=1\nXM2 b vin tail tail sg13_lv_pmos w={w_in} l={l_in} ng=2 m=1\nXM3 a a vss vss sg13_lv_nmos w={w_d} l={l_ld} ng=1 m=1\nXM4 b b vss vss sg13_lv_nmos w={w_d} l={l_ld} ng=1 m=1\nXM3x a b vss vss sg13_lv_nmos w={w_x} l={l_ld} ng=1 m=1\nXM4x b a vss vss sg13_lv_nmos w={w_x} l={l_ld} ng=1 m=1\nXM6 o1 b vss vss sg13_lv_nmos w={w_d} l={l_ld} ng=1 m=1\nXM8 m a vss vss sg13_lv_nmos w={w_d} l={l_ld} ng=1 m=1\nXM9 m m vdd vdd sg13_lv_pmos w=4u l=1u ng=1 m=1\nXM10 o1 m vdd vdd sg13_lv_pmos w=4u l=1u ng=1 m=1\nXM11 cmp o1 vss vss sg13_lv_nmos w=1u l=0.13u ng=1 m=1\nXM12 cmp o1 vdd vdd sg13_lv_pmos w=2u l=0.13u ng=1 m=1\n.ends\n",
    "tests": [],
    "own": "=== TEST: conversion ===\n* three copies with 0.2, 0.4 and 0.6 V at the input, one reset pulse, then the ramp\nVdd vdd 0 1.2\nVrst rst 0 pulse(1.2 0 16u 10n 10n 1 2)\nIb1 ib1 0 1u\nIb2 ib2 0 1u\nIb3 ib3 0 1u\nV1 in1 0 0.2\nV2 in2 0 0.4\nV3 in3 0 0.6\nX1 in1 rst c1 vdd 0 ib1 ramp_adc\nX2 in2 rst c2 vdd 0 ib2 ramp_adc\nX3 in3 rst c3 vdd 0 ib3 ramp_adc\ntran 50n 300u\nmeas tran t1 when v(c1)=0.6 rise=1\nmeas tran t2 when v(c2)=0.6 rise=1\nmeas tran t3 when v(c3)=0.6 rise=1\nlet code_02 = (t1 - 16u) * 1e6\nlet code_04 = (t2 - 16u) * 1e6\nlet code_06 = (t3 - 16u) * 1e6\nlet counts_per_volt = (code_06 - code_02) / 0.4\nlet lin_err_pct = ((code_06 - code_04) - (code_04 - code_02)) / (code_06 - code_02) * 100\nmeas tran i_avg avg i(Vdd) from=20u to=300u\nlet idd_ua = -i_avg * 1e6 / 3\nprint code_02 code_04 code_06 counts_per_volt lin_err_pct idd_ua\nplot v(x2.ramp)\nplot v(c2)\n=== END ===\n",
    "cond": {
     "vdd": 1.2
    },
    "targets": {
     "counts_per_volt": {
      "min": 220,
      "max": 280
     },
     "lin_err_pct": {
      "min": -1,
      "max": 1
     },
     "idd_ua": {
      "max": 10
     }
    }
   }
  };
  const SIZED = { w_in: '2400u', l_in: '3u', w_ld: '20u', l_ld: '100u', l_o: '100u' };
  const COND = { vdd: 1.5, vref: 0.6, ibias_ua: 0.5, corner: 'tt', temp: 27, f1: 0.5, f2: 150, fmid: 10, fmains: 50, offset_mv: 300, hum_mv: 100, ecg_mv: 1, mismatch_pct: 0.03 };
  const TARGETS = { gain_db: { min: 38, max: 42 }, f_hp: { max: 0.5 }, f_lp: { min: 100, max: 250 }, noise_uv: { max: 1.5 }, cmrr_db: { min: 80 }, psrr_db: { min: 70 }, idd_ua: { max: 10 }, ecg_gain_db: { min: 38, max: 42 } };
  const TESTS = { op: 'Supply current and power', ac: 'Gain and bandwidth', noise: 'Input noise', cmrr: 'Common-mode rejection', psrr: 'Supply rejection', tran: 'ECG signal with hum and offset' };
  const LABELS = { idd_ua: ['Supply current', 'µA'], power_uw: ['Power', 'µW'], vout_dc: ['Output DC level', 'V'], gain_db: ['Gain (mid-band)', 'dB'], f_hp: ['High-pass corner', 'Hz'], f_lp: ['Low-pass corner', 'Hz'],
    noise_uv: ['Input noise in the band', 'µVrms'], nef: ['Noise efficiency factor', ''], cmrr_db: ['CMRR at the mains frequency', 'dB'], psrr_db: ['PSRR at the mains frequency', 'dB'],
    ecg_gain_db: ['Gain on the ECG signal, with offset', 'dB'], ecg_out_mvpp: ['Output swing on the ECG signal', 'mVpp'], ecg_out_avg: ['Output average during the ECG signal', 'V'] };
  const COND_FIELDS = [['vdd', 'Supply (V)'], ['vref', 'Reference, input level (V)'], ['ibias_ua', 'Bias current (µA)'], ['temp', 'Temperature (°C)'], ['f1', 'Band from (Hz)'], ['f2', 'Band to (Hz)'],
    ['fmains', 'Mains frequency (Hz)'], ['hum_mv', 'Mains hum on both inputs (mV)'], ['offset_mv', 'Electrode offset (mV)'], ['ecg_mv', 'ECG R wave (mV)'], ['mismatch_pct', 'Capacitor mismatch (%)']];

  // the built-in process, as the server describes it (so the page can draw and explain without the server)
  const PROC_IHP = {"id": "ihp-sg13g2", "name": "IHP SG13G2, 130 nm (open)", "note": "The open IHP process: models, device generators and rule decks come with the chip tools.", "private": false, "broken": [], "supply": 1.2, "corners": ["tt", "ss", "ff", "sf", "fs"], "layout": true, "drc": "klayout-ihp", "lvs": "klayout-ihp", "devices": [{"name": "sg13_lv_nmos", "type": "nmos", "thick": false, "prefix": "X", "pins": ["d", "g", "s", "b"], "params": {"w": "w", "l": "l", "fingers": "ng", "mult": "m"}, "use": "thin oxide, 1.2 V", "drawn": true}, {"name": "sg13_lv_pmos", "type": "pmos", "thick": false, "prefix": "X", "pins": ["d", "g", "s", "b"], "params": {"w": "w", "l": "l", "fingers": "ng", "mult": "m"}, "use": "thin oxide, 1.2 V; huge gates leak, so do not use them for inputs biased through pseudo-resistors", "drawn": true}, {"name": "sg13_hv_nmos", "type": "nmos", "thick": true, "prefix": "X", "pins": ["d", "g", "s", "b"], "params": {"w": "w", "l": "l", "fingers": "ng", "mult": "m"}, "use": "thick oxide, 3.3 V, l >= 0.45u; no gate leakage", "drawn": true}, {"name": "sg13_hv_pmos", "type": "pmos", "thick": true, "prefix": "X", "pins": ["d", "g", "s", "b"], "params": {"w": "w", "l": "l", "fingers": "ng", "mult": "m"}, "use": "thick oxide, 3.3 V, l >= 0.45u; no gate leakage", "drawn": true}, {"name": "cap_cmim", "type": "cap", "thick": false, "prefix": "X", "pins": ["plus", "minus"], "params": {"w": "w", "l": "l", "mult": "m"}, "use": "MIM capacitor, 1.5 fF/um2; connect PLUS to the driven node and MINUS to the high-impedance node", "drawn": true}, {"name": "rhigh", "type": "res", "thick": false, "prefix": "X", "pins": ["a", "b", "bn"], "params": {"w": "w", "l": "l", "bends": "b"}, "use": "about 1360 ohm per square, w=0.5u; total length = (b+1)*l; the third pin is the substrate (vss)", "drawn": true}, {"name": "rppd", "type": "res", "thick": false, "prefix": "X", "pins": ["a", "b", "bn"], "params": {"w": "w", "l": "l", "bends": "b"}, "use": "260 ohm per square", "drawn": true}, {"name": "rsil", "type": "res", "thick": false, "prefix": "X", "pins": ["a", "b", "bn"], "params": {"w": "w", "l": "l", "bends": "b"}, "use": "7 ohm per square", "drawn": true}]};

  // ---------- netlist helpers ----------
  const lines = text => { const out = []; for (const raw of String(text || '').replace(/\r/g, '').split('\n')) { const l = raw.split('$ ')[0].split(';')[0].replace(/\s+$/, ''); if (!l.trim() || /^\s*\*/.test(l)) continue; if (/^\s*\+/.test(l) && out.length) out[out.length - 1] += ' ' + l.trim().slice(1).trim(); else out.push(l.trim()); } return out.map(l => l.toLowerCase()); };
  function subckts(text) { const r = {}; for (const l of lines(text)) if (l.startsWith('.subckt')) { const w = l.split(/\s+/); if (w[1]) r[w[1]] = w.slice(2).filter(x => !x.includes('=') && x !== 'params:'); } return r; }
  // top-level .param values, in file order
  function params(text) {
    const r = {}; let depth = 0;
    for (const l of lines(text)) {
      if (l.startsWith('.subckt')) depth++; else if (l.startsWith('.ends')) depth = Math.max(0, depth - 1);
      else if (l.startsWith('.param') && !depth) for (const m of l.slice(6).matchAll(/([a-z_]\w*)\s*=\s*('[^']*'|\{[^}]*\}|\S+)/g)) r[m[1]] = m[2];
    }
    return r;
  }
  // the netlist with one .param value replaced (first definition); unchanged when the name is not a parameter
  function setParam(text, name, value) {
    let done = false;
    const key = String(name).replace(/[^\w]/g, '');
    return String(text).replace(/^[ \t]*\.param\b.*(?:\n[ \t]*\+.*)*/gim, block => done ? block : block.replace(new RegExp('(\\b' + key + '\\s*=\\s*)(\'[^\']*\'|\\{[^}]*\\}|[^\\s]+)', 'i'), (m, a) => { done = true; return a + value; }));
  }
  const PORTS = { inp: 1, 'in+': 1, vinp: 1, vip: 1, inn: 1, 'in-': 1, vinn: 1, vin: 1, in: 1, out: 1, vout: 1, outp: 1, voutp: 1, outn: 1, voutn: 1, vdd: 1, avdd: 1, vss: 1, avss: 1, gnd: 1, vref: 1, vcm: 1, ibias: 1 };
  // what stops a run, as the server will say it: [text]
  function check(text, free) {
    const p = [], ls = lines(text), subs = subckts(text), names = Object.keys(subs);
    for (const l of ls) { const w = l.split(/\s+/)[0]; if (w === '.control') p.push('Leave out .control blocks: the tests bring their own.'); if (['.include', '.inc', '.lib'].includes(w)) p.push('Leave out .include and .lib lines: the process models are added by the tests.'); if (['.tran', '.ac', '.dc', '.noise', '.op', '.end'].includes(w)) p.push(`Leave out the ${w} line: the tests add the analyses.`); }
    if (!names.length) return { top: '', ports: [], problems: p.concat(['The netlist needs a .subckt: the amplifier with its pins (inp inn out vdd vss …).']) };
    const top = names[names.length - 1], ports = subs[top];
    if (free) return { top, ports, problems: [...new Set(p)] };
    for (const x of ports) if (!PORTS[x]) p.push(`Pin '${x}' of ${top} is not known to the tests. Use: inp inn (or in), out (or outp outn), vdd, vss, vref, ibias.`);
    const has = (...n) => n.some(x => ports.includes(x));
    if (!has('vdd', 'avdd')) p.push('The amplifier needs a vdd pin.');
    if (!((has('inp', 'in+', 'vinp', 'vip') && has('inn', 'in-', 'vinn', 'vin')) || has('in'))) p.push('The amplifier needs the inputs inp and inn (or a single input in).');
    if (!(has('out', 'vout') || (has('outp', 'voutp') && has('outn', 'voutn')))) p.push('The amplifier needs an output: out (or outp and outn).');
    return { top, ports, problems: [...new Set(p)] };
  }
  // the own tests of a design: '=== TEST: name ===' ... '=== END ===' blocks -> [{ name, text }]
  function ownTests(text) { const out = []; String(text || '').replace(/\r/g, '').replace(/^[ \t]*=== TEST: *([^\n=]+?) *===[ \t]*\n([\s\S]*?)\n?[ \t]*=== END ===[ \t]*$/gm, (m, n, b) => { out.push({ name: n.trim(), text: b }); return ''; }); return out; }
  const ownText = list => list.map(t => `=== TEST: ${t.name} ===\n${String(t.text).replace(/\s+$/, '')}\n=== END ===`).join('\n\n');
  const MEASURE_TEST = { idd_ua: 'op', power_uw: 'op', vout_dc: 'op', gain_db: 'ac', f_hp: 'ac', f_lp: 'ac', noise_uv: 'noise', nef: 'noise', cmrr_db: 'cmrr', psrr_db: 'psrr', ecg_gain_db: 'tran', ecg_out_mvpp: 'tran', ecg_out_avg: 'tran' };
  const fmtVal = (v, d) => v == null || !isFinite(v) ? '–' : Math.abs(v) >= 1e5 || (v !== 0 && Math.abs(v) < 1e-3) ? (+v).toExponential(2) : (+v).toFixed(d == null ? 2 : d);
  const targetText = r => r.min != null && r.max != null ? `${r.min} to ${r.max}` : r.min != null ? `at least ${r.min}` : r.max != null ? `at most ${r.max}` : '';

  // ---------- the assistant ----------
  // the library of analog blocks (js/analogtemplates.js) joins the examples above
  const LIB = typeof AnalogTemplates !== 'undefined' ? AnalogTemplates : typeof require === 'function' ? require('./analogtemplates.js') : null;
  for (const [k, f, tune] of [['comp', 'Comparators', { w_in: ['1u', '40u'] }], ['env_det', 'Detectors', {}], ['rx_amp', 'Amplifiers', {}], ['ramp_adc', 'ADC and DAC', {}]]) if (TEMPLATES[k]) Object.assign(TEMPLATES[k], { family: f, tune: TEMPLATES[k].tune || tune });
  if (LIB) for (const [k, t] of Object.entries(LIB.TEMPLATES)) if (!TEMPLATES[k]) TEMPLATES[k] = t;
  const FAMILIES = LIB ? LIB.FAMILIES : [...new Set(Object.values(TEMPLATES).map(t => t.family))];
  const templateOptions = esc => FAMILIES.map(f => `<optgroup label="${esc(f)}">${f === 'Amplifiers' ? '<option value="draft">ECG amplifier, first draft (too noisy)</option><option value="sized">ECG amplifier, sized</option>' : ''}${Object.entries(TEMPLATES).filter(([, t]) => t.family === f).map(([k, t]) => `<option value="${k}">${esc(t.label)}</option>`).join('')}</optgroup>`).join('');
  // a template as a design: { name, netlist, tests, own, cond, targets, tune, template }
  const fromTemplate = k => { const t = TEMPLATES[k]; return t && JSON.parse(JSON.stringify({ name: t.name, netlist: t.netlist, tests: t.tests || [], own: t.own || '', cond: t.cond || {}, targets: t.targets || {}, tune: t.tune || {}, template: k })); };
  // the Verilog an own test may use as a block (co-simulation): the logic that comes with the template, and the files of the Digital page
  function digitalOf(a, files) {
    const out = Object.assign({}, files), l = (TEMPLATES[a.template] || {}).logic, name = t => (/\bmodule\s+(\w+)/.exec(t || '') || [])[1];
    if (l && !Object.values(out).some(t => new RegExp('\\bmodule\\s+' + name(l.text) + '\\b').test(t))) out[l.name] = l.text;
    return Object.keys(out).length ? { files: out } : undefined;
  }
  // which sizes Auto-size may change, and how far: the template's own ranges where it has them, else a quarter to four times the present size
  const num = v => { const m = /^([\d.]+)([a-z]*)$/i.exec(String(v || '').trim()); return m ? +m[1] * ({ '': 1, u: 1e-6, n: 1e-9, m: 1e-3, p: 1e-12, f: 1e-15, k: 1e3, meg: 1e6 }[m[2].toLowerCase()] ?? NaN) : NaN; };
  function tuneRanges(netlist, own = {}) {
    const p = params(netlist), out = {};
    for (const [k, r] of Object.entries(own)) if (k in p) out[k] = r;
    if (Object.keys(out).length) return out;
    for (const [k, v] of Object.entries(p)) {
      const x = num(v); if (!(x > 0) || k === 'mismatch') continue;
      if (x >= 0.5) out[k] = [1, Math.max(4, Math.round(x * 4))];
      else out[k] = [Math.max(/^l/.test(k) ? 0.13 : 0.3, +(x * 1e6 / 4).toPrecision(3)) + 'u', +(x * 1e6 * 4).toPrecision(3) + 'u'];
    }
    return out;
  }

  const AI_TEXT = `You are the analog design assistant inside ChipPilot. You write and size analog circuits as SPICE netlists for the %%PROCESS%% process; the tool simulates them with ngspice and the process' own device models and gives you measured results against the user's targets. You change sizes and re-simulate until every target passes, and you explain the trade-offs in plain words.

The netlist (one file):
- One .subckt for the amplifier. Its pins must be from: inp inn (or a single input in), out (or outp outn), vdd, vss, vref (a quiet reference voltage from outside), ibias (the tool pulls the bias current out of this pin to ground).
- Every size that may change is a top-level .param, used as {name} in the devices. Keep the parameter names stable.
- No .control, .include, .lib, .tran, .ac, .op or .end lines: the tool adds models and analyses. The tool's instance is named x1; a top-level ".nodeset v(x1.node)=0.6 …" line helps the DC solution and is needed for nodes held only by pseudo-resistors.
%%DEVICES%%
- A pin that carries a logic signal to or from the digital part of the chip is named in a comment line: "* digital: rst in, cmp out" (in = driven by the logic, out = drives the logic).
- Two more comment lines steer the layout. "* wide: vdd=4u vss=4u out=4u" gives nets that carry more than about 1 mA wide wires with several vias (a normal wire is 0.3 um: about 100 ohm along a block). "* rows: XC1 XM1 XM2 | XC2 XM3" gives the devices of each row, bottom row first: use it when a circuit works before layout and fails with its wiring, for example one row per stage of a high-gain amplifier so that the output does not couple back into the input, or short rows for the nodes of a fast oscillator.
- A parameter named mismatch (default 0) that makes the two input halves unequal, for example m={m_cin*(1+mismatch)} on one input capacitor, lets the tool measure a realistic CMRR.

What usually matters for a low-frequency biomedical amplifier: flicker (1/f) noise dominates, so the input pair and above all the mirror load need a large gate area and the load a long channel; input capacitors must be larger than the gate capacitance of the input pair; the bias current sets the thermal floor; the pseudo-resistors and the feedback capacitor set the high-pass corner.

How you answer, every time:
1. A short plain-language message (what you changed and why, or what you need to know). No Markdown headings, no tables.
2. Changes, in one of two forms:
   - a size change, one per line:  PARAM: name = value        (SPICE numbers such as 2400u, 3u, 40p)
   - or the whole netlist when the circuit itself changes:
=== FILE: name.sp ===
(the whole netlist)
=== END ===
3. Optional test conditions, one per line: "SET: vdd = 1.5" (also vref, ibias_ua, temp, f1, f2, fmains, hum_mv, offset_mv, ecg_mv, mismatch_pct) and "CORNER: tt" (tt, ss, ff, sf, fs).
   A target: "TARGET: noise_uv max 1.5", "TARGET: gain_db min 38 max 42", "TARGET: delay_ns none" (removes it). Built-in measures: idd_ua, power_uw, gain_db, f_hp, f_lp, noise_uv, cmrr_db, psrr_db, ecg_gain_db.
   Which built-in amplifier tests run: "TESTS: op, ac, noise" (from op, ac, noise, cmrr, psrr, tran) or "TESTS: none" for a circuit that is not an amplifier; the targets of tests that no longer run are dropped.
   For a circuit the built-in amplifier tests do not fit (a comparator, an envelope detector, an oscillator, a reference…) write own tests. The sub-circuit's pins may then have any names. A test is plain ngspice text; the tool adds the process models, your netlist and the temperature, and you add everything else: supplies, sources, loads, the block itself as X1, one or more analyses, and measurements:
=== TEST: delay ===
Vdd vdd 0 1.2
Vin inp 0 pulse(0.59 0.61 1u 1n 1n 5u 10u)
Vref inn 0 0.6
X1 inp inn out vdd 0 comp
tran 5n 12u
meas tran t_in when v(inp)=0.6 rise=1
meas tran t_out when v(out)=0.6 rise=1
let delay_ns = (t_out - t_in) * 1e9
print delay_ns
plot v(out)
=== END ===
   Allowed analysis lines: op, dc, ac, tran, noise, meas, let, print, alter, plot (plot adds a curve to the results). Every number printed by meas or print (name = value) becomes a measure with that name, which a TARGET can check. Analog and digital together (co-simulation): a test may use a Verilog module of the project, or the logic that comes with a template, as an X element: the ports in the order of the module, a bus as one pin per bit from the highest bit down, then the module name, for example "XD clk rst_n cmp d3 d2 d1 d0 my_logic". The tool synthesizes it to gates and simulates them with the transistors; a register without a reset starts as unknown (half the supply). A top module that contains analog blocks as blackboxes works too: those become the real sub-circuits.
   The characters < > | are not allowed. "=== DELETE TEST: name ===" removes a test.
   To start from a ready, simulated block of the library, instead of writing one: "TEMPLATE: id" loads its netlist, tests and targets (PARAM, TARGET and FILE lines of the same answer are applied after it). Prefer this whenever a block fits. The library: %%LIBRARY%%.
4. The last line, exactly one of:
NEXT: simulate   (run the tests and show you the results)
NEXT: tune       (automatic sizing: the tool tries a few hundred variants of the sizes against the targets, one to five minutes; good after the circuit or a target changed)
NEXT: layout     (draw the layout, GDS and LEF, and run DRC and LVS; only after the targets pass or when the user asks for it)
NEXT: ask        (you need an answer from the user, or the work is done)

The layout: the tool draws every device with the foundry's generators, places them in rows and wires them, then checks with the foundry's DRC and LVS decks. You can set the floor plan with one line per row, bottom row first, devices left to right by their instance names: "ROW: xm1 xm2" (devices you leave out are placed automatically; a transistor with m copies moves as one name; xm1.2 is its second unit, so a pair with m=2 is interleaved with "ROW: %xm1 xm1.1 xm2.1 xm2.2 xm1.2 %xm1", where %xm1 is an unused copy at the end of the row. The comment line "* split: XM1=2 XM2=2" in the netlist draws a device with an even number of fingers as two units). Keep matched devices in the same row next to each other. If the result lists DRC violations near a device, change that device (size, ng, m) or the floor plan and draw again; if LVS does not match, compare the extracted netlist with yours. Never say the layout is clean unless the tool's result says CLEAN.

Three more checks before a block is finished. "NEXT: corners" runs every process corner, cold and hot, with a low and a high supply, and says which targets fail where. "NEXT: montecarlo" runs 50 chips with the foundry's random variation and gives the yield. "NEXT: wires" (after a layout of this very netlist) repeats the tests with the resistance and capacitance of the drawn wiring. Give a target some room at the typical corner so that it also holds at the others.
Change a few parameters per round, by a factor you can justify, and read the results before the next change. Never claim a target is met unless the tool's result says so. When all targets pass, give the user the main figures and the cost (current, capacitor and transistor area) in three or four sentences and end with NEXT: ask. If a target cannot be met, say what it would cost and ask.`;
  // the instructions for one process: its name and its devices, as the profile describes them
  function aiSystem(proc) {
    const p = proc || PROC_IHP, x = p.devices.some(d => d.prefix === 'X'), m = p.devices.some(d => d.prefix !== 'X');
    const line = d => `  ${d.prefix === 'X' ? 'X…' : d.prefix + '…'} ${d.pins.join(' ')} ${d.name}  ${Object.values(d.params || {}).map(k => k + '=').join(' ')}${d.use ? '   (' + d.use + ')' : ''}${d.drawn || !p.layout ? '' : '   [simulated only: no layout yet]'}`;
    const devs = `- Devices of this process, each on a line of its own (name the line with the letter shown; ${x ? 'X lines are sub-circuits' : 'M lines are transistor models'}${x && m ? ', the others are models' : ''}):\n` + p.devices.map(line).join('\n')
      + '\n  Plain R, C and controlled sources simulate, but they cannot be drawn: for a block that will get a layout use only the devices above, with whole numbers for the multiplier and the fingers.\n';
    return AI_TEXT.replace('%%LIBRARY%%', () => FAMILIES.map(f => f + ': ' + Object.entries(TEMPLATES).filter(([, t]) => t.family === f).map(([k, t]) => `${k} (${t.label})`).join(', ')).join('; ')).replace('%%PROCESS%%', p.name).replace('%%DEVICES%%\n', devs);
  }
  const AI_SYSTEM = aiSystem(PROC_IHP);
  function parseReply(text) {
    const out = { say: '', netlist: null, name: '', params: {}, set: {}, rows: null, tests: [], dropTests: [], targets: {}, builtin: null, template: null, next: 'ask' };
    let t = String(text || '').replace(/\r/g, '');
    t = t.replace(/^[ \t]*=== TEST: *([^\n=]+?) *===[ \t]*\n([\s\S]*?)\n?[ \t]*=== END ===[ \t]*$/gm, (m, name, body) => { out.tests.push({ name: name.trim(), text: body.replace(/^```\w*\n/, '').replace(/\n```\s*$/, '') }); return ''; });
    t = t.replace(/^[ \t]*=== DELETE TEST: *([^\n=]+?) *===[ \t]*$/gm, (m, name) => { out.dropTests.push(name.trim()); return ''; });
    t = t.replace(/^[ \t]*TESTS:[ \t]*([a-z, \t]+?)[ \t`*.]*$/gim, (m, v) => { const w = v.toLowerCase().split(/[\s,]+/).filter(Boolean); if (w.join() === 'none') { out.builtin = []; return ''; } if (w.length && w.every(x => TESTS[x])) { out.builtin = w; return ''; } return m; });
    t = t.replace(/^[ \t]*TARGET:[ \t]*([A-Za-z_]\w*)((?:[ \t]+(?:min|max)[ \t]+-?[\d.]+(?:e-?\d+)?)+|[ \t]+none)[ \t`*]*$/gim, (m, k, rest) => { const g = {}; for (const x of rest.matchAll(/(min|max)[ \t]+(-?[\d.]+(?:e-?\d+)?)/gi)) g[x[1].toLowerCase()] = +x[2]; out.targets[k.toLowerCase()] = /none/i.test(rest) ? null : g; return ''; });
    t = t.replace(/^[ \t]*=== FILE: *([^\n=]+?) *===[ \t]*\n([\s\S]*?)\n?[ \t]*=== END ===[ \t]*$/gm, (m, name, body) => { out.netlist = body.replace(/^```\w*\n/, '').replace(/\n```\s*$/, '').replace(/\s+$/, '') + '\n'; out.name = name.trim().replace(/[^\w.-]/g, '_'); return ''; });
    if (out.netlist == null) t = t.replace(/```(?:spice|sp|cir|ngspice)?[ \t]*\n([\s\S]*?\.subckt[\s\S]*?)\n```/i, (m, body) => { out.netlist = body.replace(/\s+$/, '') + '\n'; return ''; });
    t = t.replace(/^[ \t]*PARAM:[ \t]*([A-Za-z_]\w*)[ \t]*=[ \t]*([^\s`*]+)[ \t`*]*$/gm, (m, k, v) => { out.params[k.toLowerCase()] = v.replace(/[.,;]+$/, ''); return ''; });
    t = t.replace(/^[ \t]*SET:[ \t]*([a-z_0-9]+)[ \t]*=[ \t]*(-?[\d.]+(?:e-?\d+)?)[ \t`*]*$/gim, (m, k, v) => { k = k.toLowerCase(); if (k in COND && k !== 'corner' && isFinite(+v)) { out.set[k] = +v; return ''; } return m; });
    t = t.replace(/^[ \t]*CORNER:[ \t]*(tt|ss|ff|sf|fs)\b[^\n]*$/gim, (m, v) => { out.set.corner = v.toLowerCase(); return ''; });
    t = t.replace(/^[ \t]*ROW:[ \t]*([A-Za-z_%][\w.% \t]*)$/gm, (m, v) => { (out.rows = out.rows || []).push(v.trim().toLowerCase().split(/\s+/)); return ''; });
    t = t.replace(/^[ \t]*TEMPLATE:[ \t]*[`*]*([a-z_]\w*)[ \t`*.]*$/gim, (m, v) => { out.template = v.toLowerCase(); return ''; });
    t = t.replace(/^[ \t]*NEXT:[ \t]*([^\n]*)$/gm, (m, v) => { const w = (/^[`*]*(simulate|tune|layout|corners|montecarlo|wires|ask)/i.exec(v.trim()) || [])[1]; if (w) { out.next = w.toLowerCase(); return ''; } return m; });
    out.say = t.replace(/\n{3,}/g, '\n\n').trim();
    return out;
  }
  // the results as text, for the assistant and for the report
  function resultText(r) {
    if (!r) return 'No results yet.';
    const rows = (r.rows || []).map(x => `- ${x.label}: ${fmtVal(x.value, x.digits)} ${x.unit}`.trimEnd() + (x.pass == null ? '' : `   target ${targetText(x)}: ${x.pass ? 'PASS' : 'FAIL'}`));
    const miss = (r.missing || []).map(k => `- ${(LABELS[k] || [k])[0]}: NOT MEASURED (counts as failed)`);
    const failedLogs = (r.failed || []).map(t => `--- ${t} log ---\n${String((r.logs || {})[t] || '').slice(-1200)}`);
    return `SIMULATION RESULT (${r.seconds} s, corner ${(r.conditions || {}).corner || 'tt'}, ${(r.conditions || {}).temp ?? 27} °C, supply ${(r.conditions || {}).vdd} V): ${r.all_pass ? 'ALL TARGETS PASS' : 'NOT ALL TARGETS PASS'}\n${rows.concat(miss).join('\n')}${(r.warnings || []).length ? '\nWarnings:\n' + r.warnings.map(w => '- ' + w).join('\n') : ''}${failedLogs.length ? '\n' + failedLogs.join('\n') : ''}`;
  }
  function chatContext(a, extra = {}) {
    const c = check(a.netlist, !(a.tests || Object.keys(TESTS)).length), parts = [];
    parts.push('CURRENT NETLIST' + ((a.netlist || '').trim() ? `\n--- ${a.name || 'design.sp'} ---\n${String(a.netlist).slice(0, 60000)}` : ': none yet'));
    if ((a.own || '').trim()) parts.push('OWN TESTS:\n' + String(a.own).slice(0, 20000));
    if (extra.verilog && Object.keys(extra.verilog).length) parts.push('VERILOG MODULES THE TESTS CAN USE:\n' + [...Object.values(extra.verilog).join('\n').matchAll(/\bmodule\s+\w+[\s\S]*?;/g)].map(m => m[0].replace(/\/\/[^\n]*/g, '').replace(/\s+/g, ' ')).join('\n').slice(0, 5000));
    if (extra.proc) parts.push('PROCESS: ' + extra.proc.name + (extra.proc.layout ? '' : ' (simulation only: no layout generator in its profile yet)'));
    parts.push('BUILT-IN TESTS SELECTED: ' + ((a.tests || []).join(', ') || 'none'));
    parts.push('TEST CONDITIONS: ' + Object.entries(Object.assign({}, COND, a.cond)).map(([k, v]) => `${k}=${v}`).join(', '));
    parts.push('TARGETS:\n' + Object.entries(a.targets || TARGETS).filter(([, t]) => t && (t.min != null || t.max != null)).map(([k, t]) => `- ${k}${LABELS[k] ? ' = ' + LABELS[k][0] + (LABELS[k][1] ? ' (' + LABELS[k][1] + ')' : '') : ''}: ${targetText(t)}`).join('\n'));
    if (c.problems.length) parts.push('THE TOOL\'S FINDINGS BEFORE ANY RUN:\n' + c.problems.map(x => '- ' + x).join('\n'));
    parts.push('TOOLS: ' + (extra.ready ? 'the simulator is available' : 'the analog tools are NOT set up on this PC yet: you can write the netlist, but it cannot be simulated until the user presses the set-up button. Say so and end with NEXT: ask.'));
    return parts.join('\n\n');
  }
  // the same circuit with the devices of another process: by type and oxide, no size below the smallest of the new process, capacitors
  // and resistors with the same value. It is a start: the thresholds and the supply differ, so the sizes have to be found again.
  function retarget(text, from, to, own) {
    const notes = [], F = Object.fromEntries((from.devices || []).map(d => [d.name, d])), num = v => { const m = /^(-?[\d.]+(?:e-?\d+)?)\s*(meg|[fpnumkg])?/i.exec(String(v).trim()); return m ? +m[1] * ({ f: 1e-15, p: 1e-12, n: 1e-9, u: 1e-6, m: 1e-3, k: 1e3, meg: 1e6, g: 1e9 }[(m[2] || '').toLowerCase()] || 1) : NaN; };
    const um = v => +(Math.round(v * 2e8) / 200).toFixed(3) + 'u', P = params(text), want = {}, lim = d => d.limits || {}, joined = String(text).replace(/\r/g, '').replace(/\n[ \t]*\+/g, ' ');
    const partner = d => to.devices.find(q => q.type === d.type && !!q.thick === !!d.thick && q.drawn) || to.devices.find(q => q.type === d.type && !!q.thick === !!d.thick) || to.devices.find(q => q.type === d.type);
    let out = joined.split('\n').map(l => {
      const w = l.trim().split(/\s+/); if (!w[0] || /^[*.]/.test(w[0])) return l; const at = w.findIndex((x, i) => i && F[x.toLowerCase()]); if (at < 0) return l;
      const d = F[w[at].toLowerCase()], q = partner(d); if (!q) { notes.push(`${w[0]}: ${to.name} has no ${d.type} here`); return l; }
      const get = k => { const n = (d.params || {})[k], m = n && new RegExp('(?<![\\w])' + n + "\\s*=\\s*('[^']*'|\\{[^}]*\\}|\\S+)", 'i').exec(l); return m ? m[1] : null; }, val = v => v == null ? NaN : /^[{']\s*\w+\s*[}']$/.test(v) && P[v.replace(/[{}' ]/g, '').toLowerCase()] != null ? num(P[v.replace(/[{}' ]/g, '').toLowerCase()]) : num(v);
      const raw = { w: get('w'), l: get('l') }, size = { w: raw.w, l: raw.l }, a = lim(d), b = lim(q), put = (k, v) => { const n = /^[{']\s*(\w+)\s*[}']$/.exec(raw[k] || ''); if (n && P[n[1].toLowerCase()] != null) { const key = n[1].toLowerCase(); (want[key] = want[key] || []).push(v); } else if (raw[k] != null) size[k] = um(v); };
      const W = val(raw.w), L = val(raw.l), fingers = Math.max(1, val(get('fingers')) || 1);
      if (d.type === 'cap' && W && L) { const k = Math.sqrt((a.density || 1) / (b.density || 1)); put('w', Math.max(W * k, (b.wmin || 0) * 1e-6)); put('l', Math.max(L * k, (b.wmin || 0) * 1e-6)); }
      else if (d.type === 'res' && W && L) { const bends = (val(get('bends')) || 0) + 1, w2 = Math.max(W, (b.wmin || 0) * 1e-6), ws = b.widths ? b.widths.map(x => x * 1e-6).reduce((p, x) => Math.abs(x - w2) < Math.abs(p - w2) ? x : p) : w2; put('w', ws); put('l', L * bends * ((a.ohm || 1) / (b.ohm || 1)) * ws / W); if (bends > 1) notes.push(`${w[0]}: one long strip instead of ${bends} short ones`); }
      else { if (L && b.lmin) put('l', Math.max(L, b.lmin * 1e-6)); if (W && b.wmin) put('w', Math.max(W, b.wmin * 1e-6 * fingers)); }
      const keys = Object.entries(q.params || {}), rest = { w: size.w, l: size.l, fingers: get('fingers'), mult: get('mult') };
      return [w[0].replace(/^./, c => /[xm]/i.test(c) ? q.prefix : c), ...w.slice(1, at), q.name, ...keys.filter(([k]) => rest[k] != null).map(([k, n]) => `${n}=${rest[k]}`)].join(' ');
    }).join('\n');
    for (const [k, l] of Object.entries(want)) { const v = Math.max(...l), old = num(P[k]); if (Math.abs(v - old) > 1e-10) { out = setParam(out, k, um(v)); notes.push(`${k} ${P[k]} → ${um(v)}`); } }
    // the supply and half the supply where the tests write them as numbers
    const s0 = +from.supply, s1 = +to.supply, fix = t => String(t || '').split('\n').map(l => /^\s*(v|\.?meas|b)/i.test(l) || /=\s*[\d.]+/.test(l) ? l.replace(/(?<![\w.])(\d*\.\d+|\d+)(?![\w.])/g, n => +n === s0 ? String(s1) : Math.abs(+n - s0 / 2) < 1e-9 ? String(+(s1 / 2).toFixed(3)) : n) : l).join('\n');
    out = out.replace(/IHP SG13G2(?: \(130 nm\))?(, 1\.2 V)?/g, (m, v) => to.name.replace(/ \(open\)$/, '') + (v ? `, ${s1} V` : ''));
    return { netlist: out, own: s0 && s1 && s0 !== s1 ? fix(own) : own || '', supply: s1, notes };
  }
  const usedWords = t => (String(t).toLowerCase().match(/[a-z_][\w.]*/g) || []);
  // the analog part of a project moves to another process: netlist, tests, supply and the ranges of Auto-size
  function moveDesign(a, from, to) {
    const r = retarget(a.netlist, from, to, a.own), k = (+to.supply || 1) / (+from.supply || 1), lim = Math.min(...to.devices.filter(d => /mos/.test(d.type) && !d.thick).map(d => (d.limits || {}).lmin || 0)), c = Object.assign({}, COND, a.cond); a.netlist = r.netlist; a.own = r.own;
    a.cond = Object.assign({}, a.cond, { vdd: +to.supply || c.vdd, vref: +(c.vref * k).toFixed(3), vcm: +(c.vcm * k).toFixed(3) });
    for (const [n, q] of Object.entries(a.tune || {})) if (/^l/.test(n) && lim && Array.isArray(q)) { const v = num(q[0]); if (v < lim * 1e-6) q[0] = lim + 'u'; }
    return a.moved = `This circuit was moved from ${from.name} to ${to.name}: the same devices by type, sizes not below the smallest allowed.${r.notes.length ? ' Changed: ' + r.notes.slice(0, 8).join('; ') + '.' : ''} The transistors behave differently there, so the targets may not pass yet: check the voltages in the tests, then press Auto-size.`;
  }
  // a layout result as text, for the assistant
  function layoutText(r) {
    if (!r) return 'No layout yet.';
    if (!r.ok) return 'LAYOUT FAILED: ' + (r.error || 'unknown reason');
    const drc = r.drc ? (r.drc.ran ? (r.drc.count ? `${r.drc.count} DRC violations` : 'DRC clean') : 'DRC did not run') : 'DRC not run';
    const L = [`LAYOUT RESULT (${r.seconds} s): ${r.clean ? 'CLEAN' : 'NOT CLEAN'} · ${r.width} x ${r.height} um · ${r.devices} devices · ${drc} · LVS ${r.lvs.match ? 'matches' : 'DOES NOT MATCH'}`];
    if (r.rows) L.push('Floor plan (bottom row first):', ...r.rows.map(x => 'ROW: ' + x.join(' ')));
    for (const x of (r.drc && r.drc.rules) || []) L.push(`- ${x.rule} (${x.count}x): ${x.text}. At ${x.where.slice(0, 4).map(w => `(${w.x}, ${w.y}) near ${w.near}`).join('; ')}`);
    if (!r.lvs.match) L.push('LVS: ' + (r.lvs.log || 'the extracted netlist differs'), '--- extracted from the layout ---', String(r.lvs.extracted || '').slice(0, 2500));
    return L.join('\n');
  }
  // the result of the corners or the Monte Carlo run, as text
  const pointText = p => p ? `${p.corner}, ${p.temp} °C${p.supply && p.supply !== 1 ? ', supply ' + Math.round(p.supply * 100) + ' %' : ''}${p.seed ? ', chip ' + p.seed : ''}` : '';
  function spreadText(q) {
    if (!q || !q.rows) return 'No spread yet.';
    const L = [q.kind === 'mc' ? `MONTE CARLO RESULT (${q.runs} chips): ${q.good} pass every target, yield ${q.yield.pct} % (95 % sure it is ${q.yield.low} to ${q.yield.high} %)` : `CORNERS RESULT (${q.runs} runs): ${q.good} pass every target`];
    for (const x of q.rows) L.push(`- ${(LABELS[x.key] || [x.key])[0]}: ` + (x.low == null ? 'never measured' : `${fmtVal(x.low, 4)} to ${fmtVal(x.high, 4)}${q.kind === 'mc' ? `, mean ${fmtVal(x.mean, 4)}, sigma ${fmtVal(x.sigma, 3)}` : `, typical ${fmtVal(x.typical, 4)}`}`) + `   target ${targetText(x)}: ${x.passed} of ${x.runs} pass${x.missing ? `, ${x.missing} not measured` : ''}${x.worst ? `; worst at ${pointText(x.worst)}` : ''}`);
    return L.join('\n');
  }
  // how the values of one measure are spread over the chips: a bar chart with the limits
  function histogramSvg(x, W = 230, H = 64) {
    const v = (x.values || []).filter(y => y != null); if (v.length < 5 || !(x.high > x.low)) return '';
    const lims = [x.min, x.max].filter(y => y != null && y > x.low - (x.high - x.low) && y < x.high + (x.high - x.low)), a = Math.min(x.low, ...lims), b = Math.max(x.high, ...lims), n = 16, bins = Array(n).fill(0), px = y => 4 + (y - a) / (b - a) * (W - 8);
    for (const y of v) bins[Math.min(n - 1, Math.floor((y - a) / (b - a) * n))]++;
    const top = Math.max(...bins), bw = (W - 8) / n;
    return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="spread of ${x.key}">` + bins.map((c, i) => c ? `<rect x="${(4 + i * bw + 1).toFixed(1)}" y="${(H - 4 - c / top * (H - 14)).toFixed(1)}" width="${(bw - 2).toFixed(1)}" height="${(c / top * (H - 14)).toFixed(1)}" rx="1.5" fill="var(--accent)"><title>${c} chips</title></rect>` : '').join('')
      + `<line x1="4" x2="${W - 4}" y1="${H - 4}" y2="${H - 4}" stroke="var(--line)"/>` + lims.map(y => `<line x1="${px(y).toFixed(1)}" x2="${px(y).toFixed(1)}" y1="4" y2="${H - 4}" stroke="var(--bad)" stroke-width="1.5" stroke-dasharray="4 3"><title>limit ${fmtVal(y, 4)}</title></line>`).join('') + '</svg>';
  }
  // before and after layout, measure by measure
  function wiredRows(before, after) {
    const m = Object.fromEntries((before || []).map(x => [x.key, x.value]));
    return (after || []).filter(x => x.pass != null || (LABELS[x.key] && m[x.key] != null)).map(x => ({ key: x.key, label: x.label, unit: x.unit, digits: x.digits, before: m[x.key], after: x.value, pass: x.pass, min: x.min, max: x.max, change: m[x.key] ? (x.value - m[x.key]) / Math.abs(m[x.key]) * 100 : null }));
  }
  const transcript = (chat, max = 14) => (chat || []).slice(-max).map(m => (m.role === 'user' ? 'USER' : m.role === 'tool' ? 'TOOL RESULT' : 'ASSISTANT') + ':\n' + String(m.text).slice(0, m.role === 'tool' ? 5000 : 3000)).join('\n\n');
  // The specification table: every target against each check that was run. r: the last simulation ({ rows }).
  // -> { rows: [{ key, label, unit, min, max, typical, wired, corners: [low, high], mc: [low, high, mean, sigma, passed, runs], state }], stages, all }
  function specTable(a, r) {
    const sp = a.spread || {}, by = (q, k) => q && (q.rows || []).find(x => x.key === k), keys = Object.keys(a.targets || {}).filter(k => { const t = a.targets[k] || {}; return (t.min != null && t.min !== '') || (t.max != null && t.max !== ''); });
    const ok = (v, t) => v == null ? null : (t.min == null || v >= t.min) && (t.max == null || v <= t.max), num = v => v == null || v === '' ? null : +v;
    const rows = keys.map(k => {
      const t = { min: num(a.targets[k].min), max: num(a.targets[k].max) }, s = by(r, k), w = by(a.wired, k), c = by(sp.corners, k), m = by(sp.mc, k), lab = LABELS[k] || [k, ''];
      const row = { key: k, label: (s && s.label) || lab[0], unit: (s && s.unit) || lab[1] || '', digits: s && s.digits, min: t.min, max: t.max, typical: s ? s.value : null, wired: w ? w.after : null, corners: c && c.low != null ? [c.low, c.high] : null, mc: m && m.low != null ? [m.low, m.high, m.mean, m.sigma, m.passed, m.runs] : null };
      const checks = [['simulation', ok(row.typical, t)], ['layout', ok(row.wired, t)], ['corners', row.corners ? ok(row.corners[0], t) && ok(row.corners[1], t) : null], ['Monte Carlo', row.mc ? row.mc[4] === row.mc[5] : null]];
      row.fails = checks.filter(x => x[1] === false).map(x => x[0]); row.open = checks.filter(x => x[1] == null).map(x => x[0]); row.state = row.fails.length ? 'fail' : row.open.length ? 'open' : 'pass'; return row;
    });
    const stages = { simulation: !!r, layout: !!a.wired, corners: !!sp.corners, 'Monte Carlo': !!sp.mc, yield: sp.mc && sp.mc.yield ? sp.mc.yield.pct : null };
    return { rows, stages, all: rows.length ? (rows.some(x => x.state === 'fail') ? 'fail' : rows.some(x => x.state === 'open') ? 'open' : 'pass') : 'none' };
  }
  // the same as a page to read and print
  function specHtml(a, r, o = {}) {
    const t = specTable(a, r), e = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])), f = (v, d) => v == null ? '<span class="na">not run</span>' : fmtVal(v, d), c = Object.assign({}, COND, a.cond);
    const cell = (v, row) => { const bad = v != null && ((row.min != null && v < row.min) || (row.max != null && v > row.max)); return `<span${bad ? ' class="bad"' : ''}>${f(v, row.digits)}</span>`; };
    const head = { pass: ['Meets every target in every check that was run', 'ok'], fail: ['Does not meet every target', 'bad'], open: ['No target fails, but not every check was run', 'warn'], none: ['No targets are set', 'warn'] }[t.all];
    return `<!doctype html><html><head><meta charset="utf-8"><title>${e(a.name || 'Analog block')}: specification</title><style>body{font:14px/1.45 system-ui,Segoe UI,Arial,sans-serif;margin:28px;color:#1a1d24}h1{font-size:20px;margin:0 0 4px}table{border-collapse:collapse;width:100%;margin:14px 0}th,td{border:1px solid #cfd4dc;padding:6px 9px;text-align:right;white-space:nowrap}th{background:#f1f3f6;text-align:center}td:first-child,th:first-child{text-align:left}.bad{color:#c0262d;font-weight:600}.ok{color:#1a7f4b;font-weight:600}.warn{color:#a15c00;font-weight:600}.na{color:#8a909b;font-weight:400}.note{color:#555b66;font-size:12.5px}@media print{body{margin:10mm}}</style></head><body>
<h1>${e(String(a.name || 'Analog block').replace(/\.\w+$/, ''))}: specification</h1><div class="note">${e(o.process || 'Process: ' + (a.process || 'ihp-sg13g2'))} · supply ${e(c.vdd)} V · ${e(c.temp)} °C · corner ${e(c.corner)} · made by ChipPilot${o.date ? ' · ' + e(o.date) : ''}</div>
<p class="${head[1]}">${head[0]}.</p>
<table><tr><th>Measure</th><th>Target</th><th>Simulation</th><th>With layout wiring</th><th>Corners (low to high)</th><th>Monte Carlo (low to high)</th><th>Result</th></tr>
${t.rows.map(x => `<tr><td>${e(x.label)}${x.unit ? ' (' + e(x.unit) + ')' : ''}</td><td>${e(targetText(x))}</td><td>${cell(x.typical, x)}</td><td>${cell(x.wired, x)}</td><td>${x.corners ? cell(x.corners[0], x) + ' to ' + cell(x.corners[1], x) : f(null)}</td><td>${x.mc ? cell(x.mc[0], x) + ' to ' + cell(x.mc[1], x) + `<br><span class="note">mean ${fmtVal(x.mc[2], x.digits)}, sigma ${fmtVal(x.mc[3], 3)}, ${x.mc[4]} of ${x.mc[5]} pass</span>` : f(null)}</td><td class="${x.state === 'pass' ? 'ok' : x.state === 'fail' ? 'bad' : 'warn'}">${x.state === 'pass' ? 'pass' : x.state === 'fail' ? 'FAIL: ' + e(x.fails.join(', ')) : 'open: ' + e(x.open.join(', '))}</td></tr>`).join('\n')}
</table>
<div class="note">Checks run: ${Object.entries(t.stages).filter(x => x[0] !== 'yield').map(([k, v]) => e(k) + (v ? ' yes' : ' no')).join(' · ')}${t.stages.yield != null ? ' · yield ' + t.stages.yield + ' %' : ''}. "Open" names the checks not run yet for that line. Values come from simulation with the foundry's models; nothing here was measured on silicon.</div></body></html>`;
  }
  // a short report (Markdown) of the last run
  function report(a, r) {
    const c = Object.assign({}, COND, a.cond), p = params(a.netlist);
    const L = [`# ${a.name || 'Analog design'}: simulation report`, '', `Process IHP SG13G2 (130 nm), ngspice with the process' own device models (PSP 103.6). Corner ${c.corner}, ${c.temp} °C, supply ${c.vdd} V, reference ${c.vref} V, bias current ${c.ibias_ua} µA.`, '',
      r ? (r.all_pass ? '**All targets pass.**' : '**Not all targets pass.**') : 'Not simulated yet.', ''];
    if (r) {
      L.push('| Measure | Value | Target | |', '|---|---|---|---|');
      for (const x of r.rows || []) L.push(`| ${x.label} | ${fmtVal(x.value, x.digits)} ${x.unit} | ${targetText(x)} | ${x.pass == null ? '' : x.pass ? 'pass' : 'FAIL'} |`);
      L.push('', `Noise is integrated from ${c.f1} to ${c.f2} Hz. CMRR is measured at ${c.fmains} Hz with the input capacitors ${c.mismatch_pct} % unequal${r.mismatch_used ? ' (the worse of the two directions)' : ' (the netlist has no mismatch parameter, so the number is that of a perfectly equal pair)'}. The ECG test applies a ${c.ecg_mv} mV R wave on a ${c.offset_mv} mV electrode offset with ${c.hum_mv} mV of ${c.fmains} Hz on both inputs.`);
      if ((r.warnings || []).length) L.push('', 'Warnings:', ...r.warnings.map(w => '- ' + w));
    }
    if (a.spread && a.spread.corners) L.push('', '## Corners', '', spreadText(a.spread.corners));
    if (a.spread && a.spread.mc) L.push('', '## Monte Carlo', '', spreadText(a.spread.mc));
    if (a.wired) L.push('', '## With the wiring of the layout', '', '| Measure | Before layout | With the wiring | |', '|---|---|---|---|', ...a.wired.rows.map(x => `| ${x.label} | ${fmtVal(x.before, x.digits)} | ${fmtVal(x.after, x.digits)} ${x.unit} | ${x.pass == null ? '' : x.pass ? 'pass' : 'FAIL'} |`));
    L.push('', '## Sizes', '', Object.entries(p).map(([k, v]) => `${k} = ${v}`).join(', '), '', '## Netlist', '', '```spice', String(a.netlist || '').trim(), '```', '');
    return L.join('\n');
  }

  // ---------- the schematic, drawn from the netlist ----------
  // the devices of the block: [{ name, kind, type: pmos | nmos | cap | res | other, nets: { d, g, s, b } | { a, b }, size }]
  function devices(text, proc) {
    const c = check(text, true), p = params(text), out = [], known = Object.fromEntries(((proc || PROC_IHP).devices || []).map(d => [d.name, d]));
    let inside = false;
    const val = v => { const k = String(v || '').replace(/^[{']|[}']$/g, ''); return k in p ? p[k] : k; };
    for (const l of lines(text)) {
      const w = l.split(/\s+/);
      if (w[0] === '.subckt') { inside = w[1] === c.top; continue; }
      if (w[0] === '.ends') { inside = false; continue; }
      if (!inside || w[0].startsWith('.')) continue;
      const kv = {}; for (const m of l.matchAll(/([a-z_]\w*)\s*=\s*('[^']*'|\{[^}]*\}|\S+)/g)) kv[m[1]] = m[2];
      const args = w.slice(1).filter(x => !x.includes('=')), first = w[0][0], kind = args[args.length - 1], dev = known[kind];
      let d = null;
      if (dev && args.length - 1 === dev.pins.length) {
        const n = Object.fromEntries(dev.pins.map((pin, i) => [pin, args[i]])), pm = dev.params || {}, g = k => (pm[k] && kv[pm[k]] != null ? val(kv[pm[k]]) : null);
        const mult = g('mult') && g('mult') !== '1' ? ` ×${g('mult')}` : '';
        if (dev.type === 'nmos' || dev.type === 'pmos') d = { kind, type: dev.type, hv: !!dev.thick, nets: { d: n.d, g: n.g, s: n.s, b: n.b }, size: `${g('w')}/${g('l')}` + mult };
        else if (dev.type === 'cap') d = { kind, type: 'cap', nets: { a: args[0], b: args[1] }, size: `${g('w')}×${g('l')}` + mult };
        else if (dev.type === 'res') d = { kind, type: 'res', nets: { a: args[0], b: args[1] }, size: `${kind} ${g('l')}` + (g('bends') && g('bends') !== '0' ? ` ×${(+g('bends') + 1) || g('bends')}` : '') };
        else d = { kind, type: 'other', nets: Object.fromEntries(dev.pins.map((pin, i) => ['p' + (i + 1), args[i]])), size: kind };
      } else if (first === 'x' || first === 'm' || first === 'd' || first === 'q') d = { kind, type: 'other', nets: Object.fromEntries(args.slice(0, -1).map((x, i) => ['p' + (i + 1), x])), size: kind };
      else if (first === 'r' || first === 'c') d = { kind: first === 'r' ? 'R' : 'C', type: first === 'r' ? 'res' : 'cap', nets: { a: args[0], b: args[1] }, size: val(args[2]) };
      else if ('viegf'.includes(first)) d = { kind: first.toUpperCase(), type: 'other', nets: Object.fromEntries(args.slice(0, first === 'v' || first === 'i' ? 2 : 4).map((x, i) => ['p' + (i + 1), x])), size: args.slice(first === 'v' || first === 'i' ? 2 : 4).join(' ') };
      if (d) { d.name = w[0]; out.push(d); }
    }
    return { top: c.top, ports: c.ports, devices: out };
  }
  // the schematic as blocks: the netlist's comment lines name groups of devices ("* first stage"); every group is drawn as a
  // small circuit of its own (PMOS above, NMOS below, pairs that share a gate facing each other) with wires inside it,
  // and the signals that leave a group are named. Returns { top, ports, devices, groups, width, height }.
  function schematic(text, proc) {
    const f = devices(text, proc), isVdd = n => /^(a?vdd\w*|vcc)$/.test(n), isVss = n => /^(a?vss\w*|gnd|0)$/.test(n);
    // group titles: the last comment line before a device, inside the block
    const c = check(text, true), title = {}; let inside = false, last = '', fresh = false;
    for (const raw of String(text || '').replace(/\r/g, '').split('\n')) {
      const l = raw.trim(), w = l.toLowerCase().split(/\s+/);
      if (w[0] === '.subckt') { inside = w[1] === c.top; last = ''; continue; }
      if (w[0] === '.ends') { inside = false; continue; }
      if (!inside || !l) continue;
      if (l.startsWith('*')) { const t = l.replace(/^\*+\s*/, ''); if (t && !/^digital\s*:/i.test(t)) { last = fresh ? last + ' ' + t : t; fresh = true; } continue; }
      if (l.startsWith('+') || l.startsWith('.')) continue;
      fresh = false; title[w[0]] = last;
    }
    const groups = [];
    for (const d of f.devices) { const t = title[d.name] || ''; let g = groups[groups.length - 1]; if (!g || g.title !== t) groups.push(g = { title: t, devices: [] }); g.devices.push(d); d.group = groups.length - 1; }
    const band = d => d.type === 'pmos' ? (isVdd(d.nets.s) ? 0 : 1) : d.type === 'nmos' ? (isVss(d.nets.s) ? 4 : 3) : 2;
    const use = {}; for (const d of f.devices) for (const [k, n] of Object.entries(d.nets)) if (k !== 'b') (use[n] = use[n] || new Set()).add(d.group);
    const CW = 132, RH = 132, PAD = 30, MAXW = 1180;
    let gx = 16, gy = 16, rowH = 0, width = 0;
    for (const g of groups) {
      const rows = [0, 1, 2, 3, 4].map(b => g.devices.filter(d => (d.band = band(d)) === b)).filter(r => r.length);
      const cols = Math.max(...rows.map(r => r.length));
      g.w = PAD * 2 + cols * CW; g.h = 40 + rows.length * RH + 16;
      if (gx > 16 && gx + g.w > MAXW) { gx = 16; gy += rowH + 18; rowH = 0; }
      g.x = gx; g.y = gy; g.rows = rows;
      rows.forEach((r, ri) => {
        // two neighbours that share a gate face each other
        for (let i = 0; i + 1 < r.length; i++) { const a = r[i], b = r[i + 1]; if (a.term0 === undefined && (a.type === 'pmos' || a.type === 'nmos') && a.type === b.type && a.nets.g === b.nets.g && !a.flip && !a.paired) { a.flip = true; a.paired = b.paired = true; i++; } }
        r.forEach((d, i) => {
          d.row = ri; d.cx = g.x + PAD + (i + (cols - r.length) / 2) * CW + CW / 2; d.cy = g.y + 40 + ri * RH + RH / 2;
          const t = d.term = {}, sx = d.flip ? -1 : 1;
          if (d.type === 'pmos' || d.type === 'nmos') { const up = d.type === 'pmos' ? 's' : 'd', dn = d.type === 'pmos' ? 'd' : 's'; t.g = [d.cx - 26 * sx, d.cy]; t[up] = [d.cx + 20 * sx, d.cy - 34]; t[dn] = [d.cx + 20 * sx, d.cy + 34]; }
          else if (d.type === 'cap' || d.type === 'res') { t.a = [d.cx, d.cy - 34]; t.b = [d.cx, d.cy + 34]; }
          else Object.keys(d.nets).forEach((k, q) => { t[k] = [d.cx - 26 + (q % 2) * 52, d.cy - 14 + Math.floor(q / 2) * 28]; });
        });
      });
      gx += g.w + 18; rowH = Math.max(rowH, g.h); width = Math.max(width, g.x + g.w);
    }
    return { top: f.top, ports: f.ports, devices: f.devices, groups, width: width + 16, height: gy + rowH + 16, isVdd, isVss, outside: n => f.ports.includes(n) || (use[n] && use[n].size > 1) };
  }
  function schematicSvg(text, o = {}) {
    const m = schematic(text, o.proc), e = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    if (!m.devices.length) return '';
    const ink = o.ink || 'currentColor', P = [], T = [], B = [], D = [];
    const line = (...pts) => P.push(`<polyline points="${pts.map(q => q.map(v => +v.toFixed(1)).join(',')).join(' ')}"/>`);
    const dot = (x, y) => D.push(`<circle cx="${x}" cy="${y}" r="2.4"/>`);
    const label = (x, y, n, anchor) => T.push(`<text x="${x}" y="${y}" class="${m.ports.includes(n) ? 'p' : 'n'}" text-anchor="${anchor || 'start'}">${e(n)}</text>`);
    for (const g of m.groups) {
      B.push(`<rect x="${g.x}" y="${g.y}" width="${g.w}" height="${g.h}" rx="8"/>`);
      T.push(`<text x="${g.x + 10}" y="${g.y + 17}" class="t">${e((g.title || 'Devices').replace(/\s*\(.*$/, '').replace(/:.*$/, '').slice(0, Math.max(14, Math.floor(g.w / 6.3))))}</text>`);
      const done = new Set(), key = (d, k) => d.name + '.' + k, sig = n => !m.isVdd(n) && !m.isVss(n);
      // 1. pairs that face each other: one line between the gates; a transistor with gate and drain joined
      for (const r of g.rows) for (let i = 0; i + 1 < r.length; i++) { const a = r[i], b = r[i + 1]; if (a.flip && a.nets.g === b.nets.g && b.term.g) { line(a.term.g, b.term.g); done.add(key(a, 'g')); done.add(key(b, 'g')); const mx = (a.term.g[0] + b.term.g[0]) / 2; a.gmid = b.gmid = [mx, a.cy]; } }
      for (const d of g.devices) if ((d.type === 'pmos' || d.type === 'nmos') && (d.nets.g === d.nets.d || d.nets.g === d.nets.s) && sig(d.nets.g)) {
        const [gx0, gy0] = d.term.g, [dx0, dy0] = d.term[d.nets.g === d.nets.d ? 'd' : 's'], yy = dy0 < d.cy ? d.cy - 26 : d.cy + 26;
        if (d.gmid) { line([d.gmid[0], gy0], [d.gmid[0], yy], [dx0, yy]); dot(d.gmid[0], gy0); } else line([gx0, gy0], [gx0, yy], [dx0, yy]);
        dot(dx0, yy); done.add(key(d, 'g'));
      }
      // 2. in every gap between two rows (and above the first, below the last): one rail per net that has two or more ends there
      for (let ch = 0; ch <= g.rows.length; ch++) {
        const ends = {};
        for (const d of g.rows[ch - 1] || []) for (const [k, q] of Object.entries(d.term)) if (q[1] > d.cy + 20 && sig(d.nets[k])) (ends[d.nets[k]] = ends[d.nets[k]] || []).push([d, k, q]);
        for (const d of g.rows[ch] || []) for (const [k, q] of Object.entries(d.term)) if (q[1] < d.cy - 20 && sig(d.nets[k])) (ends[d.nets[k]] = ends[d.nets[k]] || []).push([d, k, q]);
        const nets = Object.keys(ends).filter(n => ends[n].length > 1), y0 = g.y + 40 + ch * 132 + (ch === 0 ? 10 : 0);
        nets.forEach((n, i) => {
          const y = y0 + (i - (nets.length - 1) / 2) * 9, xs = ends[n].map(t => t[2][0]);
          line([Math.min(...xs), y], [Math.max(...xs), y]);
          for (const [d, k, q] of ends[n]) { line(q, [q[0], y]); if (ends[n].length > 2 || true) dot(q[0], y); done.add(key(d, k)); }
          if (m.outside(n) || nets.length > 1) label(Math.max(...xs) + 5, y + 3.5, n);
        });
      }
      // 3. the devices themselves, supplies, and a name on every end that is not wired
      for (const d of g.devices) {
        const { cx, cy } = d, isP = d.type === 'pmos', sx = d.flip ? -1 : 1, X = v => cx + v * sx;
        if (d.type === 'pmos' || d.type === 'nmos') {
          line([X(-26), cy], [X(isP ? -8 : -1), cy]); line([X(-1), cy - 13], [X(-1), cy + 13]);
          P.push(`<line x1="${X(5)}" y1="${cy - 16}" x2="${X(5)}" y2="${cy + 16}" stroke-width="${d.hv ? 3.6 : 2}"/>`);
          line([X(5), cy - 10], [X(20), cy - 10], [X(20), cy - 34]); line([X(5), cy + 10], [X(20), cy + 10], [X(20), cy + 34]);
          if (isP) P.push(`<circle cx="${X(-5)}" cy="${cy}" r="3" fill="none"/>`);
          const ay = isP ? cy - 10 : cy + 10, tip = isP ? 8 : 15, tail = isP ? 15 : 8;       // the arrow marks the source
          P.push(`<path d="M${X(tail)} ${ay - 4} L${X(tip)} ${ay} L${X(tail)} ${ay + 4} Z" fill="${ink}" stroke="none"/>`);
          if (d.nets.b !== d.nets.s && !m.isVdd(d.nets.b) && !m.isVss(d.nets.b)) T.push(`<text x="${X(27)}" y="${cy + 25}" class="s" text-anchor="${d.flip ? 'end' : 'start'}">body: ${e(d.nets.b)}</text>`);
        } else if (d.type === 'cap') { line([cx, cy - 34], [cx, cy - 4]); line([cx - 12, cy - 4], [cx + 12, cy - 4]); line([cx - 12, cy + 4], [cx + 12, cy + 4]); line([cx, cy + 4], [cx, cy + 34]); }
        else if (d.type === 'res') { line([cx, cy - 34], [cx, cy - 16]); P.push(`<rect x="${cx - 6}" y="${cy - 16}" width="12" height="32" fill="none"/>`); line([cx, cy + 16], [cx, cy + 34]); }
        else P.push(`<rect x="${cx - 18}" y="${cy - 24}" width="36" height="48" fill="none" stroke-dasharray="3 3"/>`);
        const pas = d.type === 'cap' || d.type === 'res', size = String(d.size).length > 16 ? String(d.size).replace(/ ×.*$/, ' ×…').slice(0, 16) : d.size;
        const lx = pas ? cx + 17 : X(27), anc = pas ? 'start' : d.flip ? 'end' : 'start', ly = pas ? cy - 1 : cy + 1;
        T.push(`<text x="${lx}" y="${ly}" class="d" text-anchor="${anc}">${e(d.name.replace(/^x(?=.)/, '').toUpperCase())}</text><text x="${lx}" y="${ly + 12}" class="s" text-anchor="${anc}">${e(size)}</text>`);
        for (const [k, [x, y]] of Object.entries(d.term)) {
          const n = d.nets[k], up = y < cy - 20, down = y > cy + 20;
          if (m.isVdd(n) && up) { line([x, y], [x, y - 8]); line([x - 9, y - 8], [x + 9, y - 8]); T.push(`<text x="${x}" y="${y - 12}" class="s" text-anchor="middle">${e(n)}</text>`); }
          else if (m.isVss(n) && down) { line([x, y], [x, y + 6]); P.push(`<path d="M${x - 9} ${y + 6} H${x + 9} M${x - 6} ${y + 10} H${x + 6} M${x - 3} ${y + 14} H${x + 3}"/>`); }
          else if (!done.has(key(d, k))) {
            P.push(`<circle cx="${x}" cy="${y}" r="2" fill="${ink}" stroke="none"/>`);
            if (k === 'g' || (!up && !down)) label(x + (d.flip ? 5 : -5), y - 5, n, d.flip ? 'start' : 'end');
            else label(x + 5, up ? y + 4 : y + 3, n);
          }
        }
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${m.width} ${m.height}" width="${m.width}" height="${m.height}" font-family="system-ui, sans-serif"><style>.t{font-size:12px;font-weight:700;fill:${ink}}.d{font-size:11px;font-weight:600;fill:${ink}}.s{font-size:9.5px;fill:${o.muted || '#888'}}.n{font-size:10.5px;fill:${o.muted || '#777'}}.p{font-size:11px;font-weight:700;fill:${o.accent || '#2563eb'}}</style><g fill="none" stroke="${o.muted || '#999'}" stroke-width="1" stroke-dasharray="5 4" opacity=".7">${B.join('')}</g><g fill="none" stroke="${ink}" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${P.join('')}</g><g fill="${ink}" stroke="none">${D.join('')}</g>${T.join('')}</svg>`;
  }

  // ---------- one line chart on a canvas (one series, one axis), with a hover read-out ----------
  const nice = (lo, hi, n) => { const span = hi - lo || 1, step0 = Math.pow(10, Math.floor(Math.log10(span / n))), step = [1, 2, 5, 10].map(k => k * step0).find(s => span / s <= n) || step0 * 10; const t = []; for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) t.push(+v.toPrecision(12)); return t; };
  const eng = v => { const a = Math.abs(v); return a === 0 ? '0' : a >= 1e6 ? (v / 1e6) + 'M' : a >= 1e3 ? (v / 1e3) + 'k' : a >= 1 ? String(+v.toPrecision(4)) : a >= 1e-3 ? (+(v * 1e3).toPrecision(3)) + 'm' : (+(v * 1e6).toPrecision(3)) + 'µ'; };
  function drawPlot(cv, p, hover) {
    const dpr = (typeof devicePixelRatio !== 'undefined' && devicePixelRatio) || 1, W = cv.clientWidth || 560, H = cv.clientHeight || 220;
    cv.width = W * dpr; cv.height = H * dpr;
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    const css = typeof getComputedStyle !== 'undefined' ? getComputedStyle(cv) : null, col = n => (css && css.getPropertyValue(n).trim()) || '';
    const ink = col('--muted') || '#888', line = col('--line') || '#8884', accent = col('--accent') || '#3b82f6', strong = col('--strong') || col('--text') || '#222';
    const xs = p.x || [], ys = p.y || [], pts = [];
    for (let i = 0; i < xs.length; i++) if ((!p.logx || xs[i] > 0) && (!p.logy || ys[i] > 0)) pts.push([p.logx ? Math.log10(xs[i]) : xs[i], p.logy ? Math.log10(ys[i]) : ys[i], xs[i], ys[i]]);
    const m = { l: 54, r: 12, t: 22, b: 34 };
    g.font = '11px system-ui, sans-serif'; g.fillStyle = strong; g.textBaseline = 'top'; g.textAlign = 'left'; g.fillText(p.title || '', m.l, 4);
    if (pts.length < 2) { g.fillStyle = ink; g.fillText('No data', m.l, 40); return null; }
    let x0 = Math.min(...pts.map(q => q[0])), x1 = Math.max(...pts.map(q => q[0])), y0 = Math.min(...pts.map(q => q[1])), y1 = Math.max(...pts.map(q => q[1]));
    const pad = (y1 - y0 || Math.abs(y1) || 1) * 0.08; y0 -= pad; y1 += pad;
    const X = v => m.l + (v - x0) / (x1 - x0 || 1) * (W - m.l - m.r), Y = v => H - m.b - (v - y0) / (y1 - y0 || 1) * (H - m.t - m.b);
    g.strokeStyle = line; g.lineWidth = 1; g.fillStyle = ink;
    const xt = p.logx ? Array.from({ length: Math.floor(x1) - Math.ceil(x0) + 1 }, (_, i) => Math.ceil(x0) + i) : nice(x0, x1, 7);
    const yt = p.logy ? Array.from({ length: Math.floor(y1) - Math.ceil(y0) + 1 }, (_, i) => Math.ceil(y0) + i) : nice(y0, y1, 5);
    g.textAlign = 'center'; g.textBaseline = 'top';
    for (const v of xt) { const x = X(v); g.beginPath(); g.moveTo(x, m.t); g.lineTo(x, H - m.b); g.stroke(); g.fillText(p.logx ? eng(Math.pow(10, v)) : String(+v.toPrecision(6)), x, H - m.b + 4); }
    g.textAlign = 'right'; g.textBaseline = 'middle';
    for (const v of yt) { const y = Y(v); g.beginPath(); g.moveTo(m.l, y); g.lineTo(W - m.r, y); g.stroke(); g.fillText(p.logy ? eng(Math.pow(10, v)) : String(+v.toPrecision(6)), m.l - 6, y); }
    g.textAlign = 'center'; g.textBaseline = 'bottom'; g.fillText(p.xlabel || '', (m.l + W - m.r) / 2, H - 2);
    g.save(); g.translate(11, (m.t + H - m.b) / 2); g.rotate(-Math.PI / 2); g.textBaseline = 'middle'; g.fillText(p.ylabel || '', 0, 0); g.restore();
    for (const b of p.bands || []) { const v = p.logx ? Math.log10(b) : b; if (v > x0 && v < x1) { g.setLineDash([4, 4]); g.strokeStyle = ink; g.beginPath(); g.moveTo(X(v), m.t); g.lineTo(X(v), H - m.b); g.stroke(); g.setLineDash([]); } }
    g.strokeStyle = accent; g.lineWidth = 2; g.lineJoin = 'round'; g.beginPath();
    pts.forEach((q, i) => i ? g.lineTo(X(q[0]), Y(q[1])) : g.moveTo(X(q[0]), Y(q[1]))); g.stroke();
    if (hover != null) {
      let best = pts[0]; for (const q of pts) if (Math.abs(X(q[0]) - hover) < Math.abs(X(best[0]) - hover)) best = q;
      const x = X(best[0]), y = Y(best[1]);
      g.strokeStyle = ink; g.lineWidth = 1; g.beginPath(); g.moveTo(x, m.t); g.lineTo(x, H - m.b); g.stroke();
      g.fillStyle = accent; g.beginPath(); g.arc(x, y, 4, 0, 7); g.fill();
      const label = `${p.logx ? eng(+best[2].toPrecision(4)) : +best[2].toPrecision(4)}  →  ${+best[3].toPrecision(4)}`;
      g.font = '12px system-ui, sans-serif'; const tw = g.measureText(label).width + 12, tx = Math.min(W - m.r - tw, Math.max(m.l, x + 8)), ty = Math.max(m.t, y - 26);
      g.fillStyle = col('--panel2') || '#fff'; g.strokeStyle = line; g.beginPath(); g.rect(tx, ty, tw, 20); g.fill(); g.stroke();
      g.fillStyle = strong; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(label, tx + 6, ty + 10);
    }
    return { points: pts.length };
  }

  // ---------- the page ----------
  // host: { side, main, P, api(op, body), status() -> last chip-tools status, refresh() -> asks it again, modeHtml, a (saved analog state), save() }
  function mount(host) {
    const { side, main, P, api } = host, esc = P.esc, a = host.a;
    Object.assign(a, Object.assign({ name: 'ecg_amp.sp', netlist: ECG_DRAFT, cond: {}, targets: JSON.parse(JSON.stringify(TARGETS)), tests: Object.keys(TESTS), chat: [], chatAuto: true, last: null }, JSON.parse(JSON.stringify(a))));
    let res = a.last || null, lay = a.lay || null, layBusy = false, busy = false, chatBusy = null, chatNote = '', typing = 0, closed = false, poll = 0, fp = null, picked = { dev: '', net: '' };
    const $ = s => side.querySelector(s) || main.querySelector(s);
    const save = () => host.save();
    const cond = () => Object.assign({}, COND, a.cond);
    const procs = () => { const st = host.status(); return (st && st.processes && st.processes.length ? st.processes : [PROC_IHP]); };
    const proc = () => procs().find(p => p.id === a.process && !(p.broken || []).length) || procs()[0] || PROC_IHP;
    const aiReady = () => typeof AI !== 'undefined' && AI.modelReady && AI.modelReady();

    side.innerHTML = `${host.modeHtml}
      <div class="card"><h3>Analog design</h3>
        <div class="field"><label>Start from</label><select id="caSample"><option value="">an example…</option>${templateOptions(esc)}<option value="empty">Empty netlist</option></select></div>
        <div class="note" id="caAbout"></div>
        <div class="field"><label>Process</label><select id="caProc"></select></div>
        <div class="note" id="caPins"></div>
        <div class="note" id="caProcNote"></div>
        <div class="note"><a href="#" id="caProcHelp">Use another process…</a></div>
      </div>
      <div class="card"><h3>Sizes</h3><div id="caParams"></div><div class="note">Every <code>.param</code> of the netlist. Change one and run the tests again.</div></div>
      <div class="card"><h3>Test conditions</h3>
        <div class="field"><label>Process corner</label><select id="caCorner">${[['tt', 'Typical'], ['ss', 'Slow'], ['ff', 'Fast'], ['sf', 'Slow N, fast P'], ['fs', 'Fast N, slow P']].map(([k, n]) => `<option value="${k}">${n} (${k})</option>`).join('')}</select></div>
        ${COND_FIELDS.map(([k, n]) => `<div class="field"><label>${n}</label><input data-cond="${k}" type="number" step="any"></div>`).join('')}
      </div>
      <div class="card"><h3>Targets</h3><div id="caTargets"></div><div class="note">Leave a box empty for no limit.</div></div>
      <div class="card"><h3>Run</h3>
        <div id="caTests" class="small"></div>
        <details class="small" style="margin-top:6px"${(a.own || '').trim() ? ' open' : ''}><summary>Own tests</summary>
          <textarea id="caOwn" spellcheck="false" placeholder="=== TEST: delay ===&#10;Vdd vdd 0 1.2&#10;X1 inp inn out vdd 0 comp&#10;tran 5n 12u&#10;meas tran t_out when v(out)=0.6 rise=1&#10;plot v(out)&#10;=== END ===" style="width:100%;height:150px;box-sizing:border-box;font:11px ui-monospace,Consolas,monospace;white-space:pre"></textarea>
          <div class="note">For circuits the built-in amplifier tests do not fit. A test is ngspice text: supplies, sources, the block as <code>X1</code>, an analysis (op, dc, ac, tran, noise), <code>meas</code> / <code>print</code> for numbers and <code>plot</code> for curves. Every printed <code>name = value</code> becomes a measure you can give a target. The assistant writes these for you.<br><b>Analog and digital together:</b> a test can use a Verilog module of the Digital page like any other block, for example <code>XD clk rst_n cmp d3 d2 d1 d0 my_logic</code> (the ports in order, a bus from its highest bit down). The tool turns the Verilog into gates and simulates them together with the transistors.</div></details>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px"><button id="caRun" class="primary">Run the tests</button><button id="caTune" title="Changes the sizes by itself, a dozen variants per round, until every target passes">Auto-size</button><button id="caCorners" title="Every process corner, cold and hot, low and high supply: does each target still hold?">Corners</button><button id="caMc" title="50 chips with the random variation of the process: how many work?">Monte Carlo</button><button id="caLayBtn" title="Draws the block with the foundry's device generators and checks it with the foundry's DRC and LVS rules">Make the layout (GDS + LEF)</button></div>
        <label class="small muted" id="caWiresBox" style="display:block;margin-top:6px"><input type="checkbox" id="caWires"> Corners and Monte Carlo with the wiring of the layout</label>
        <div class="note" id="caRunNote">All six tests take about 20 seconds.</div>
      </div>`;
    main.innerHTML = `<div class="cp-choose"></div><div id="caSetup"></div>
      <div class="card"><h3>AI assistant <span class="muted" style="text-transform:none;letter-spacing:0;font-weight:400" id="caChatModel"></span></h3>
        <div id="caChat" class="small" style="max-height:260px;overflow:auto"></div>
        <div style="display:flex;gap:6px;margin-top:6px;align-items:flex-end"><textarea id="caAsk" rows="2" placeholder="For example: size this amplifier so that the input noise is below 1.5 µVrms and the current stays under 10 µA. Or: why is the noise high?" style="flex:1;min-width:0;resize:vertical;font:13px system-ui,sans-serif"></textarea><button id="caSend" class="primary">Send</button><button id="caStop" class="hidden">Stop</button></div>
        <label class="small muted" style="display:block;margin-top:4px"><input type="checkbox" id="caAuto"${a.chatAuto === false ? '' : ' checked'}> Let it simulate and change sizes by itself until the targets pass</label>
      </div>
      <div class="card" id="caResCard"><h3>Results</h3><div id="caRes"></div></div>
      <div class="card hidden" id="caSprCard"><h3>Corners and yield</h3><div id="caSpr"></div></div>
      <div class="card" id="caFloorCard"><h3>Floor plan</h3><div id="caFloor"></div></div>
      <div class="card" id="caLayCard"><h3>Layout</h3><div id="caLay"></div></div>
      <div class="card" id="caVirtCard"><h3>Export to Cadence Virtuoso</h3>
        <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end"><label class="small">Your library<br><input id="caVLib" spellcheck="false" style="width:150px"></label><label class="small">Device library of the PDK<br><input id="caVPdk" spellcheck="false" placeholder="for example SG13_dev" style="width:170px"></label><button id="caVirt" class="primary">Export (.zip)</button></div>
        <details class="small" id="caVMapBox" style="margin-top:8px"><summary class="muted">Another PDK: names of the devices there</summary><div class="note">For any PDK in Virtuoso. Give the cell name and the names of its parameters as the property form (CDF) shows them. An empty box keeps the name shown in grey; write none when the cell has no such parameter. Kept in this browser for each device library; nothing is uploaded.</div><div id="caVMap" style="overflow-x:auto"></div></details>
        <details class="small" id="caVPaths" style="margin-top:6px"><summary class="muted">Spectre and Calibre: files of your PDK</summary><div class="note">The export also holds a Spectre netlist with a first test, and Calibre run files for DRC and LVS. Give the paths as they are on the machine with these tools; they stay in this browser. Empty: you fill them in later in the files.</div>
          ${[['models', 'Spectre model file', '/pdk/models/spectre/design.scs'], ['section', 'Model section (corner)', 'tt'], ['drcRules', 'Calibre DRC rule file', '/pdk/calibre/drc/rules.drc'], ['lvsRules', 'Calibre LVS rule file', '/pdk/calibre/lvs/rules.lvs']].map(([k, l, ex]) => `<div class="field"><label>${l}</label><input data-vpath="${k}" placeholder="${ex}" spellcheck="false"></div>`).join('')}</details>
        <div class="note" id="caVNote">Finished layout (GDS), LVS netlist (CDL), a Spectre netlist, Calibre run files, and two SKILL scripts that build the schematic and the floor plan with the devices of your own PDK. The README in the file says what to type in Virtuoso.</div></div>
      <div class="card" style="padding-bottom:6px"><div style="display:flex;align-items:center;gap:10px;margin-bottom:6px"><h3 id="caFileName" style="margin:0"></h3><div class="seg" id="caView"><button data-v="net" class="on">Netlist</button><button data-v="sch">Schematic</button></div><button id="caSchDl" class="small hidden">Download SVG</button></div>
        <div id="caSch" class="hidden" style="overflow:auto;max-height:560px;border:1px solid var(--line);border-radius:6px;padding:8px;background:var(--panel2)"></div>
        <textarea id="caCode" spellcheck="false" autocapitalize="off" autocomplete="off" style="width:100%;height:340px;box-sizing:border-box;font:12px/1.45 ui-monospace,Consolas,monospace;white-space:pre;tab-size:4;resize:vertical"></textarea>
        <div class="note" id="caIssues"></div></div>`;

    function drawSetup() {
      const st = host.status(), box = $('#caSetup');
      if (!st) { box.innerHTML = ''; return; }
      if (st.offline) { box.innerHTML = `<div class="card bad"><h3>Runs on your PC</h3><div>${esc(st.message)}</div><div class="note">You can use the library and write the netlist here; simulation needs the CircuitPilot app on a Windows PC (or python server.py with Docker on Mac and Linux).</div></div>`; return; }
      if (st.ready && st.analog && !st.setting_up) { box.innerHTML = ''; return; }
      const last = (st.log || '').trim().split('\n').filter(Boolean).slice(-3).join('\n');
      const what = !st.ready ? 'The chip tools come first: switch to Digital and press Set up there (one click, 1.5 GB). Then come back and add the analog tools.'
        : 'One click adds the analog tools to the chip tools on this PC: the ngspice simulator and the IHP device models (about 550 MB, some six minutes).';
      box.innerHTML = `<div class="card"><h3>Add the analog tools (once)</h3><div>${esc(st.setting_up ? 'Setting up. You can keep working; it continues by itself.' : what)}</div>${st.error && !st.setting_up ? `<div class="warnbox" style="border-color:var(--bad)">${esc(st.error)}</div>` : ''}
        <div style="margin:8px 0"><button id="caSetupBtn" class="primary"${st.setting_up || !st.ready ? ' disabled' : ''}>Add the analog tools</button> <button id="caRecheck">Check again</button></div>
        ${last ? `<pre class="small" style="max-height:110px;overflow:auto;white-space:pre-wrap;margin:0">${esc(last)}</pre>` : ''}
        <div class="note">It installs ngspice and the OpenVAF-reloaded model compiler, and compiles the transistor models of the IHP process once; the files of SkyWater and GlobalFoundries are downloaded when you choose them. Simulations run on this PC; nothing of your design is sent anywhere. The tools keep their own licences: <a href="https://pcbgo.site/third-party-licenses.html" target="_blank" rel="noopener">third-party licences</a>.</div></div>`;
      if (st.setting_up && !poll) poll = setInterval(async () => { if (closed) return; await host.refresh(); drawSetup(); const s = host.status(); if (!s || !s.setting_up) { clearInterval(poll); poll = 0; } }, 2000);
    }
    function drawProc() {
      const all = procs(), p = proc();
      $('#caProc').innerHTML = all.map(x => `<option value="${esc(x.id)}"${x.id === p.id ? ' selected' : ''}${(x.broken || []).length ? ' disabled' : ''}>${esc(x.name)}${x.private ? ' · private' : ''}${(x.broken || []).length ? ' · file has errors' : ''}</option>`).join('');
      const bad = all.filter(x => (x.broken || []).length);
      $('#caProcNote').innerHTML = esc(p.private ? `Private process profile on this PC. Simulated with ngspice and the models named in the profile${p.layout ? '' : '; no layout generator in the profile yet'}${p.drc === 'calibre' ? '; DRC and LVS by Calibre' : ''}.` : 'Simulated on this PC with ngspice and the foundry\'s own transistor, resistor and capacitor models.')
        + bad.map(x => `<div class="warnbox" style="margin-top:4px">${esc(x.name)}: ${esc(x.broken.slice(0, 3).join('; '))}</div>`).join('');
      const cs = $('#caCorner'), names = { tt: 'Typical', ss: 'Slow', ff: 'Fast', sf: 'Slow N, fast P', fs: 'Fast N, slow P' };
      cs.innerHTML = (p.corners && p.corners.length ? p.corners : ['tt']).map(k => `<option value="${esc(k)}">${esc(names[k] ? names[k] + ' (' + k + ')' : k)}</option>`).join('');
      if (!(p.corners || []).includes(cond().corner)) { a.cond = Object.assign({}, a.cond, { corner: (p.corners || ['tt'])[0] }); }
      cs.value = cond().corner;
      $('#caLayBtn').title = p.layout ? 'Draws the block with the process\' device generators and checks it with its DRC and LVS rules' : 'This process has no layout generator in its profile yet';
    }
    function drawDesign() {
      const c = check(a.netlist, !(a.tests || []).length), p = params(a.netlist);
      $('#caFileName').textContent = a.name || 'design.sp';
      $('#caPins').textContent = c.top ? `${(a.tests || []).length ? "Amplifier" : "Block"}: ${c.top} (${c.ports.join(', ')})` : '';
      $('#caIssues').innerHTML = (a.moved ? `<div class="warnbox" style="margin:4px 0" id="caMoved">${esc(a.moved)}</div>` : '') + c.problems.map(x => `<div class="warnbox" style="margin:4px 0">${esc(x)}</div>`).join('') || 'The tests add the process models, the supplies and the analyses around this netlist. Its amplifier is called x1 there.';
      const tp = TEMPLATES[a.template]; $('#caAbout').innerHTML = tp && tp.about && a.name === tp.name ? esc(tp.about) + (tp.logic ? ` <a href="#" id="caLogic">Put its logic (${esc(tp.logic.name)}) in the digital design</a>` : '') : '';
      const keys = Object.keys(p);
      $('#caParams').innerHTML = keys.length ? `<div style="display:grid;grid-template-columns:1fr 1fr;gap:4px 8px">${keys.map(k => `<label class="small" style="display:flex;align-items:center;gap:6px;justify-content:space-between"><code>${esc(k)}</code><input data-param="${esc(k)}" value="${esc(p[k])}" spellcheck="false" style="width:86px"></label>`).join('')}</div>` : '<div class="note">No .param lines yet.</div>';
      $('#caRun').disabled = busy || !!c.problems.length; drawSch();
    }
    let view = 'net';
    function drawSch() {
      const box = $('#caSch'); if (view !== 'sch') return;
      const css = getComputedStyle(box), svg = schematicSvg($('#caCode').value, { proc: proc(), ink: css.getPropertyValue('--strong').trim() || css.color, muted: css.getPropertyValue('--muted').trim() || '#888', accent: css.getPropertyValue('--accent').trim() || '#2563eb' });
      box.innerHTML = svg || '<div class="muted small">Nothing to draw yet: the netlist needs a .subckt with devices.</div>';
      if (svg) markSch();
      if (svg) box.insertAdjacentHTML('beforeend', '<div class="note">Drawn from the netlist. Each box is one part of the circuit, named by the comment line above its devices in the netlist. Inside a box the wires are drawn; signals that go to another box carry a name, and equal names are connected. Names in colour are the pins of the block. A thick channel is a thick-oxide (3.3 V) transistor.</div>');
    }
    function setView(v) { view = v; main.querySelectorAll('#caView button').forEach(b => b.classList.toggle('on', b.dataset.v === v)); $('#caSch').classList.toggle('hidden', v !== 'sch'); $('#caCode').classList.toggle('hidden', v === 'sch'); $('#caSchDl').classList.toggle('hidden', v !== 'sch'); drawSch(); }
    function drawCond() {
      drawProc(); const c = cond(); $('#caCorner').value = c.corner;
      side.querySelectorAll('[data-cond]').forEach(i => { i.value = c[i.dataset.cond]; });
      $('#caTargets').innerHTML = `<div style="display:grid;grid-template-columns:1fr 62px 62px;gap:4px 6px;align-items:center" class="small"><span></span><span class="muted">at least</span><span class="muted">at most</span>${[...new Set(Object.keys(LABELS).filter(k => k !== 'vout_dc' && k !== 'ecg_out_avg' && ((a.tests || []).length || (a.targets || {})[k])).concat(Object.keys(a.targets || {}), ((res && res.rows) || []).map(r => r.key)))].map(k => { const t = (a.targets || {})[k] || {}, lb = LABELS[k] || [k, '']; return `<span>${esc(lb[0])}${lb[1] ? ` <span class="muted">${esc(lb[1])}</span>` : ''}</span><input data-tmin="${k}" type="number" step="any" value="${t.min ?? ''}"><input data-tmax="${k}" type="number" step="any" value="${t.max ?? ''}">`; }).join('')}</div>`;
      $('#caTests').innerHTML = Object.entries(TESTS).map(([k, n]) => `<label style="display:block"><input type="checkbox" data-test="${k}"${(a.tests || []).includes(k) ? ' checked' : ''}> ${esc(n)}</label>`).join('');
    }
    let plots = [];
    function drawRes() {
      const box = $('#caRes');
      if (busy) { box.innerHTML = '<div class="muted">Simulating…</div>'; return; }
      if (!res) { box.innerHTML = '<div class="muted">Not simulated yet. Press Run the tests, or ask the assistant.</div>'; return; }
      const rows = (res.rows || []).map(r => `<tr style="border-top:1px solid var(--line)"><td style="padding:3px 0">${esc(r.label)}</td><td style="text-align:right;padding:3px 14px;white-space:nowrap"><b>${fmtVal(r.value, r.digits)}</b> <span class="muted">${esc(r.unit)}</span></td><td class="muted" style="padding:3px 14px;white-space:nowrap">${esc(targetText(r))}</td><td style="white-space:nowrap">${r.pass == null ? '' : r.pass ? '<span style="color:var(--good)">✓ pass</span>' : '<span style="color:var(--bad)">✗ fail</span>'}</td></tr>`).join('')
        + (res.missing || []).map(k => `<tr><td>${esc((LABELS[k] || [k])[0])}</td><td style="text-align:right" class="muted">not measured</td><td class="muted">${esc(targetText((a.targets || {})[k] || {}))}</td><td><span style="color:var(--bad)">✗ fail</span></td></tr>`).join('');
      const ps = res.plots || {}, order = ['ac', 'noise', 'tranin', 'tran'].concat(Object.keys(ps).filter(k => k.startsWith('own_'))).filter(k => ps[k] && (ps[k].x || []).length > 1);
      box.innerHTML = `<div style="margin-bottom:8px"><b style="color:var(${res.all_pass ? '--good' : '--bad'})">${res.all_pass ? '✓ All targets pass' : '✗ Not all targets pass'}</b> <span class="muted">· ${esc(res.when || '')}${res.seconds ? ' · ' + res.seconds + ' s' : ''} · corner ${esc((res.conditions || {}).corner || 'tt')}, ${esc((res.conditions || {}).temp ?? 27)} °C, ${esc((res.conditions || {}).vdd ?? '')} V</span></div>
        ${(res.warnings || []).map(w => `<div class="warnbox" style="margin:4px 0">${esc(w)}</div>`).join('')}
        <table class="small" style="width:100%;max-width:640px;border-collapse:collapse" id="caTable"><tbody>${rows}</tbody></table>
        ${order.length ? `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:10px;margin-top:12px">${order.map(k => `<canvas data-plot="${k}" style="width:100%;height:230px;display:block"></canvas>`).join('')}</div>` : (res.plots ? '' : '<div class="note">The curves are shown after a run in this session.</div>')}
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px"><button id="caSpec" title="One page: every target against simulation, layout wiring, corners and Monte Carlo">Specification table</button><button id="caReport">Download the report</button><button id="caNetDl">Download the netlist</button></div>
        ${res.logs ? `<details style="margin-top:8px"><summary class="muted small">Simulator output</summary><pre class="small" style="white-space:pre-wrap;max-height:260px;overflow:auto">${esc(Object.entries(res.logs).map(([t, l]) => `=== ${TESTS[t] || t} ===\n${l}`).join('\n\n'))}</pre></details>` : ''}`;
      const c = res.conditions || cond();
      plots = order.map(k => { const cv = box.querySelector(`[data-plot="${k}"]`), p = Object.assign({}, ps[k], k === 'ac' || k === 'noise' ? { bands: [c.f1, c.f2] } : {}); drawPlot(cv, p); cv.onmousemove = e => drawPlot(cv, p, e.offsetX); cv.onmouseleave = () => drawPlot(cv, p); return [cv, p]; });
    }
    function wiresHtml() {
      const w = lay.wires; if (!w) return '';
      if (!w.ok) return `<div class="note">Wiring: ${esc(w.why || 'not measured')}.</div>`;
      const q = a.wired, tb = 'style="border-collapse:collapse;margin-top:6px"', td = 'style="padding:3px 14px 3px 0;text-align:right;white-space:nowrap"';
      return `<div style="margin:10px 0"><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><button id="caWired"${busy ? ' disabled' : ''}>Simulate with the wiring</button><span class="small muted">Repeats the tests with the resistance and capacitance of the drawn wires.</span></div>
        ${Object.values(lay.digital || {}).includes('input') && Object.values(lay.digital || {}).includes('output') ? `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px"><button id="caTiming"${busy ? ' disabled' : ''}>Measure the delays for the timing file</button><span class="small muted">From each logic input to each logic output, for three input edges and three loads. They go into the block's .lib, so the timing check of the chip counts them.</span></div>${a.timing && a.timing.block === lay.name ? `<div class="small" style="margin-top:6px">${esc(timingText(a.timing))}</div>` : ''}` : ''}
        ${q ? `<div class="small" style="margin-top:8px"><b style="color:var(${q.all_pass ? '--good' : '--bad'})">${q.all_pass ? '✓ All targets still pass with the wiring' : '✗ With the wiring not all targets pass'}</b> <span class="muted">· ${esc(q.when || '')}</span></div>
        <div style="overflow-x:auto"><table class="small" ${tb} id="caWiredTable"><tr class="muted"><td></td><td ${td}>before layout</td><td ${td}>with the wiring</td><td ${td}>change</td><td></td></tr>${q.rows.map(x => `<tr style="border-top:1px solid var(--line)"><td style="padding:3px 14px 3px 0">${esc(x.label)}</td><td ${td}>${x.before == null ? '–' : fmtVal(x.before, x.digits)}</td><td ${td}><b>${fmtVal(x.after, x.digits)}</b> <span class="muted">${esc(x.unit)}</span></td><td ${td}>${x.change == null ? '' : (x.change > 0 ? '+' : '') + x.change.toFixed(1) + ' %'}</td><td>${x.pass == null ? '' : x.pass ? '<span style="color:var(--good)">✓</span>' : '<span style="color:var(--bad)">✗ ' + esc(targetText(x)) + '</span>'}</td></tr>`).join('')}</table></div>` : ''}
        <details class="small" style="margin-top:6px"><summary class="muted">Capacitance and resistance of the ${w.nets.length} nets</summary><table ${tb}><tr class="muted"><td>net</td><td ${td}>fF</td><td ${td}>Ω, longest way</td></tr>${w.nets.map(n => `<tr style="border-top:1px solid var(--line)"><td style="padding:2px 14px 2px 0"><code>${esc(n.net)}</code></td><td ${td}>${n.c}</td><td ${td}>${n.r}</td></tr>`).join('')}</table><div class="note">From the drawn shapes and the foundry's typical values. Not included: the wells, and the resistance of long gates.</div></details></div>`;
    }
    function drawSpread() {
      const box = $('#caSpr'), all = a.spread || {}; $('#caSprCard').classList.toggle('hidden', !spreading && !all.corners && !all.mc);
      const td = 'style="padding:3px 14px 3px 0;text-align:right;white-space:nowrap"', one = q => {
        if (!q || !q.rows) return '';
        const mc = q.kind === 'mc', ok = q.all_pass;
        return `<div style="margin-bottom:14px"><div><b style="color:var(${ok ? '--good' : '--bad'})">${mc ? `${ok ? '✓' : '✗'} Yield ${q.yield.pct} %` : ok ? '✓ All targets hold at every corner' : `✗ ${q.runs - q.good} of ${q.runs} corner runs miss a target`}</b> <span class="muted">· ${mc ? `${q.good} of ${q.runs} chips; with this many chips the true yield is between ${q.yield.low} and ${q.yield.high} %` : `${q.runs} runs: every corner, cold and hot, low and high supply`}${q.wires ? ' · with the wiring' : ''} · ${esc(q.when || '')}</span></div>
          <div style="overflow-x:auto"><table class="small" style="border-collapse:collapse;margin-top:6px"><tr class="muted"><td></td><td ${td}>lowest</td><td ${td}>${mc ? 'mean' : 'typical'}</td><td ${td}>highest</td><td ${td}>target</td><td ${td}>pass</td><td>${mc ? 'spread' : 'worst at'}</td></tr>${q.rows.map(x => `<tr style="border-top:1px solid var(--line)"><td style="padding:3px 14px 3px 0">${esc((LABELS[x.key] || [x.key])[0])}</td><td ${td}>${fmtVal(x.low, 4)}</td><td ${td}>${fmtVal(mc ? x.mean : x.typical, 4)}</td><td ${td}>${fmtVal(x.high, 4)}</td><td ${td} class="muted">${esc(targetText(x))}</td><td ${td}><span style="color:var(${x.passed === x.runs ? '--good' : '--bad'})">${x.passed} / ${x.runs}</span></td><td class="muted" style="white-space:nowrap">${mc ? histogramSvg(x) : x.worst && x.passed < x.runs ? esc(pointText(x.worst)) : ''}</td></tr>`).join('')}</table></div>
          ${(q.left_out || []).length ? `<div class="note">Left out because they take minutes each: ${esc(q.left_out.join(', '))}.</div>` : ''}</div>`;
      };
      box.innerHTML = (spreading ? `<div class="muted" id="caSprNote" style="margin-bottom:8px">${esc(spreading)}</div>` : '') + one(all.corners) + one(all.mc) + (all.mc ? '<div class="note">Monte Carlo uses the foundry\'s statistical models: one draw for the whole chip and one for every device. The dashed lines are your targets.</div>' : '');
    }
    let spreading = '';
    async function spread(kind) {
      if (busy || spreading) return null;
      a.netlist = $('#caCode').value; save();
      const c = check(a.netlist, !(a.tests || []).length); if (c.problems.length) { P.toast(c.problems[0], 6000); return null; }
      const btn = $(kind === 'mc' ? '#caMc' : '#caCorners'), label = btn.textContent, wires = $('#caWires').checked;
      busy = true; spreading = 'Starting…'; btn.textContent = 'Stop'; drawDesign(); drawSpread();
      try {
        await api('analog_spread', { action: 'start', kind, wires, netlist: a.netlist, own: a.own || '', tests: a.tests, targets: a.targets, conditions: cond(), process: proc().id, digital: digitalOf(a, host.verilog && host.verilog()) });
        let s; for (;;) { await new Promise(r => setTimeout(r, 1200)); if (closed) return null; s = await api('analog_spread', { action: 'state' }); if (s.state !== 'running') break; spreading = `${kind === 'mc' ? 'Monte Carlo' : 'Corners'}: ${s.done} of ${s.total} runs…`; const n = $('#caSprNote'); if (n) n.textContent = spreading; if (chatBusy) { chatNote = spreading; drawChat(); } }
        if (s.state === 'failed') throw new Error(s.error || 'The runs stopped.');
        const q = Object.assign({}, s.result, { wires, left_out: s.left_out, when: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) });
        a.spread = Object.assign({}, a.spread, { [kind]: q }); save(); return q;
      } catch (e) { P.toast(e.message, 7000); if (e.offline) await host.refresh(); throw e; }
      finally { busy = false; spreading = ''; btn.textContent = label; drawSpread(); drawDesign(); }
    }
    async function runWired() {
      if (busy) return null;
      if (!res || !(res.rows || []).length) { if (!await run()) return null; }
      a.netlist = $('#caCode').value; busy = true; drawLay(); const b = $('#caWired'); if (b) b.textContent = 'Simulating with the wiring…';
      try {
        const r = await api('analog', { netlist: a.netlist, wires: true, conditions: cond(), targets: a.targets, tests: a.tests, own: a.own || '', process: proc().id, digital: digitalOf(a, host.verilog && host.verilog()) });
        a.wired = { rows: wiredRows(res.rows, r.rows), all_pass: r.all_pass, missing: r.missing, warnings: r.warnings, when: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }; save(); return a.wired;
      } catch (e) { P.toast(e.message, 7000); throw e; }
      finally { busy = false; drawLay(); drawDesign(); }
    }
    function drawLay() {
      const box = $('#caLay'); $('#caLayBtn').disabled = layBusy;
      if (layBusy) { box.innerHTML = '<div class="muted">Drawing the layout and checking it with the foundry rules (about two minutes)…</div>'; return; }
      if (!lay) { box.innerHTML = '<div class="muted">No layout yet. Make the layout draws every device of the netlist, places and wires them, and checks the result with the DRC and LVS rules of the process you chose. You get the GDS and the LEF of the block, ready for a chip.</div>'; return; }
      if (!lay.ok) { box.innerHTML = `<div class="warnbox" style="border-color:var(--bad)">${esc(lay.error || 'The layout failed.')}</div>`; return; }
      const drc = lay.drc || {}, good = t => `<span style="color:var(--good)">✓ ${t}</span>`, bad = t => `<span style="color:var(--bad)">✗ ${t}</span>`;
      box.innerHTML = `<div style="margin-bottom:8px"><b style="color:var(${lay.clean ? '--good' : '--bad'})">${lay.clean ? '✓ Clean' : '✗ Not clean yet'}</b> <span class="muted">· ${esc(lay.name)} · ${lay.width} × ${lay.height} µm · ${lay.devices} devices · ${esc(lay.when || '')}${lay.seconds ? ' · ' + lay.seconds + ' s' : ''}</span></div>
        <div class="small">${drc.ran ? (drc.count ? bad(drc.count + ' DRC violations') : good('DRC: 0 violations')) : bad('DRC did not run')} &nbsp; ${lay.lvs && lay.lvs.match ? good('LVS: layout matches the netlist') : bad('LVS: layout does not match the netlist')} <span class="muted">&nbsp; (density is checked with the whole chip)</span></div>
        ${(drc.rules || []).map(r => `<div class="warnbox" style="margin:4px 0"><b>${esc(r.rule)}</b> × ${r.count}: ${esc(r.text)}<br><span class="muted">${esc(r.where.slice(0, 4).map(w => `(${w.x}, ${w.y}) near ${w.near}`).join(' · '))}</span></div>`).join('')}
        ${wiresHtml()}
        ${lay.lvs && !lay.lvs.match ? `<details class="small" style="margin:4px 0"><summary>What the LVS extracted from the layout</summary><pre style="white-space:pre-wrap;max-height:220px;overflow:auto">${esc((lay.lvs.log || '') + '\n' + (lay.lvs.extracted || ''))}</pre></details>` : ''}
        ${lay.picture ? `<img src="${lay.picture}" alt="layout" style="max-width:100%;border:1px solid var(--line);border-radius:6px;margin-top:8px;background:#fff">` : '<div class="note">The picture is shown after a layout made in this session.</div>'}
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px"><button data-layfile="gds">Download GDS</button><button data-layfile="lef">Download LEF</button><button data-layfile="netlist">Download LVS netlist</button><button data-layfile="all" title="One zip: GDS, LEF, netlists, SPICE, Verilog pins, picture, reports">All files (.zip)</button><button id="caUse" class="${lay.clean ? 'primary' : ''}">Use in the digital design</button></div>
        <details class="small" style="margin-top:8px"><summary class="muted">Floor plan as text</summary><div class="note">One row per line, bottom row first, devices left to right; <code>xm1.2</code> is the second unit of xm1, <code>%xm1</code> an unused copy. Change it and draw again.</div>
          <textarea id="caRows" spellcheck="false" style="width:100%;height:110px;box-sizing:border-box;font:12px ui-monospace,Consolas,monospace">${esc((a.rows || lay.rows || []).map(r => r.join(' ')).join('\n'))}</textarea>
          <div style="display:flex;gap:6px;margin-top:4px"><button id="caRowsGo">Draw again with this floor plan</button><button id="caRowsAuto">Automatic floor plan</button></div></details>`;
    }
    async function makeLayout() {
      if (layBusy) return null;
      a.netlist = $('#caCode').value; save();
      layBusy = true; drawLay();
      try {
        const r = await api('layout', { netlist: a.netlist, rows: a.rows || undefined, split: a.split || undefined, process: proc().id });
        r.when = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        lay = r; a.wired = null; a.lay = Object.assign({}, r, { picture: undefined, floor: undefined }); if (r.ok && r.floor && fp) { if (!a.rows) a.rows = r.rows; fp.take(r.floor); } save();
        P.toast(r.ok ? (r.clean ? 'Layout ready: DRC clean, LVS matches' : 'Layout drawn, but not clean yet') : 'The layout failed', 6000);
        return r;
      } catch (e) { P.toast(e.message, 8000); if (e.offline) await host.refresh(); drawSetup(); throw e; }
      finally { layBusy = false; drawLay(); }
    }
    const download = (name, text, type) => { const u = URL.createObjectURL(new Blob([text], { type: type || 'text/plain' })), l = document.createElement('a'); l.href = u; l.download = name; l.click(); setTimeout(() => URL.revokeObjectURL(u), 2000); };
    async function run() {
      if (busy) return null;
      a.netlist = $('#caCode').value; save();
      const c = check(a.netlist, !(a.tests || []).length); if (c.problems.length) { P.toast(c.problems[0], 6000); return null; }
      busy = true; drawRes(); drawDesign(); $('#caRunNote').textContent = 'Simulating…';
      try {
        const r = await api('analog', { netlist: a.netlist, conditions: cond(), targets: a.targets, tests: a.tests, own: a.own || '', process: proc().id, digital: digitalOf(a, host.verilog && host.verilog()) });
        r.when = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        res = r; drawCond(); a.last = { rows: r.rows, missing: r.missing, warnings: r.warnings, all_pass: r.all_pass, seconds: r.seconds, when: r.when, conditions: r.conditions, failed: r.failed, mismatch_used: r.mismatch_used }; save();
        $('#caRunNote').textContent = `Done in ${r.seconds} s.`;
        return r;
      } catch (e) { $('#caRunNote').textContent = e.message; P.toast(e.message, 7000); if (e.offline) await host.refresh(); drawSetup(); throw e; }
      finally { busy = false; drawRes(); drawDesign(); }
    }

    // ---------- automatic sizing: the tool on this PC tries variants of the sizes until every target passes ----------
    let tuning = false;
    async function autosize() {
      if (busy || tuning) return null;
      a.netlist = $('#caCode').value; save();
      const c = check(a.netlist, !(a.tests || []).length); if (c.problems.length) { P.toast(c.problems[0], 6000); return null; }
      const note = t => { $('#caRunNote').textContent = t; if (chatBusy) { chatNote = t; drawChat(); } };
      tuning = true; busy = true; $('#caTune').textContent = 'Stop sizing'; drawDesign(); note('Automatic sizing…');
      try {
        await api('analog_tune', { action: 'start', netlist: a.netlist, own: a.own || '', tests: a.tests, targets: a.targets, conditions: cond(), process: proc().id, digital: digitalOf(a, host.verilog && host.verilog()), tune: tuneRanges(a.netlist, a.tune || {}) });
        let s; for (;;) { await new Promise(r => setTimeout(r, 1500)); if (closed) return null; s = await api('analog_tune', { action: 'state' }); if (s.state !== 'running') break; note(`Automatic sizing: round ${s.round} of ${s.rounds}, ${s.runs} variants${s.score != null ? s.score === 0 ? ', all targets pass' : `, distance to the targets ${s.score}` : ''}…`); }
        if (s.state === 'failed') throw new Error(s.error || 'The sizing stopped.');
        const before = params(a.netlist); a.netlist = s.netlist; $('#caCode').value = a.netlist; lay = null; a.lay = null; a.wired = null; a.spread = null; save(); drawLay();
        const after = params(a.netlist), changed = Object.keys(after).filter(k => before[k] !== after[k]).map(k => `${k} ${before[k]} → ${after[k]}`);
        busy = false; const r = await run();
        note(`${s.ok ? 'All targets pass' : 'Not every target passes; these are the best sizes found'} after ${s.runs} variants (${Math.round(s.seconds)} s). ${changed.length ? 'Changed: ' + changed.join(', ') + '.' : 'No size had to change.'}`);
        return { r, changed, state: s };
      } catch (e) { note(e.message); P.toast(e.message, 7000); throw e; }
      finally { tuning = false; busy = false; $('#caTune').textContent = 'Auto-size'; drawRes(); drawDesign(); }
    }

    function drawChat() {
      const box = $('#caChat'); if (!box) return;
      $('#caChatModel').textContent = aiReady() ? '· ' + ((AI.currentModel() || {}).label || '') : '';
      const rows = (a.chat || []).map(m => m.role === 'tool'
        ? `<details style="margin:4px 0"><summary class="muted">${esc(String(m.text).split('\n')[0].slice(0, 110))}</summary><pre style="white-space:pre-wrap;margin:4px 0;max-height:160px;overflow:auto">${esc(m.text)}</pre></details>`
        : `<div style="margin:6px 0;${m.role === 'user' ? 'text-align:right' : ''}"><span style="display:inline-block;text-align:left;max-width:92%;padding:6px 9px;border-radius:8px;white-space:pre-wrap;background:var(${m.role === 'user' ? '--accent' : '--panel2'});color:${m.role === 'user' ? '#fff' : 'inherit'}">${esc(m.text)}${m.note ? `<br><span style="opacity:.75">${esc(m.note)}</span>` : ''}</span></div>`).join('');
      box.innerHTML = (rows || `<div class="muted">${aiReady() ? 'Tell the assistant what the circuit should do, or ask it to meet the targets. It writes the netlist, changes transistor and capacitor sizes, runs the tests and explains the trade-offs.' : 'Connect an AI model first: 🔑 AI keys in the top bar of the app (your own key, or a model on this PC). Then describe the circuit here.'}</div>`)
        + (chatBusy ? `<div class="muted" style="margin:6px 0">${esc(chatNote || 'Thinking…')}</div>` : '');
      box.scrollTop = box.scrollHeight;
      $('#caSend').disabled = !!chatBusy; $('#caStop').classList.toggle('hidden', !chatBusy);
    }
    const say = (role, text, note) => { a.chat = (a.chat || []).concat([{ role, text: String(text).slice(0, 9000), note }]).slice(-40); save(); drawChat(); };
    async function chatSend(text) {
      if (chatBusy || !String(text || '').trim()) return;
      if (!aiReady()) { P.toast('Connect an AI model first: 🔑 AI keys in the top bar.', 6000); return; }
      a.netlist = $('#caCode').value;
      const ctl = chatBusy = new AbortController(); chatNote = 'Thinking…';
      say('user', text.trim());
      try {
        for (let round = 0; round < 10; round++) {
          if (ctl.signal.aborted) break;
          chatNote = 'Thinking…'; drawChat();
          const st = host.status(), ready = !!(st && st.ready && st.analog);
          const prompt = chatContext(a, { ready, proc: proc(), verilog: (digitalOf(a, host.verilog && host.verilog()) || {}).files }) + (res ? '\n\nLAST ' + resultText(res) : '') + (fp && fp.text() ? '\n\n' + fp.text() : '') + '\n\nCONVERSATION SO FAR:\n' + transcript(a.chat) + '\n\nAnswer now in the required form.';
          const r = parseReply(await AI.complete(aiSystem(proc()) + (typeof ChipFloor !== 'undefined' ? ChipFloor.rulesText() : ''), prompt, { maxTokens: 12000, signal: ctl.signal, timeoutMs: 300000 }));
          const notes = [];
          if (r.netlist != null && check(r.netlist, true).top !== check(a.netlist, true).top) { res = null; a.last = null; lay = null; a.lay = null; a.wired = null; a.spread = null; a.rows = null; fpReset(); a.own = ''; for (const k of Object.keys(a.targets || {})) if (!MEASURE_TEST[k]) delete a.targets[k]; drawRes(); drawLay(); }      // another block: results, layout, own tests and their targets start empty
          if (r.template) { const t = fromTemplate(r.template); if (t) { Object.assign(a, t); a.moved = ''; if (proc().id !== PROC_IHP.id) moveTo(procs().find(p => p.id === PROC_IHP.id) || PROC_IHP, proc()); $('#caOwn').value = a.own; res = null; a.last = null; lay = null; a.lay = null; a.wired = null; a.spread = null; a.rows = null; fpReset(); drawLay(); notes.push('template: ' + TEMPLATES[r.template].label); } else notes.push('no template called ' + r.template); }
          if (r.builtin) { a.tests = r.builtin; for (const k of Object.keys(a.targets || {})) if (MEASURE_TEST[k] && !r.builtin.includes(MEASURE_TEST[k])) delete a.targets[k]; notes.push('built-in tests: ' + (r.builtin.join(', ') || 'none')); }
          if (r.netlist != null) { a.netlist = r.netlist; if (r.name) a.name = /\.\w+$/.test(r.name) ? r.name : r.name + '.sp'; notes.push('wrote ' + a.name); }
          const known = params(a.netlist), changed = [], unknown = [];
          for (const [k, v] of Object.entries(r.params)) { if (k in known) { if (known[k] !== String(v).toLowerCase()) changed.push(`${k} ${known[k]} → ${v}`); a.netlist = setParam(a.netlist, k, v); } else unknown.push(k); }
          if (changed.length) notes.push(changed.join(', '));
          if (r.tests.length || r.dropTests.length) { const cur = ownTests(a.own).filter(t => !r.dropTests.includes(t.name) && !r.tests.some(n => n.name === t.name)).concat(r.tests); a.own = ownText(cur); $('#caOwn').value = a.own; notes.push('own tests: ' + (cur.map(t => t.name).join(', ') || 'none')); }
          for (const [k, g] of Object.entries(r.targets)) { a.targets = a.targets || {}; if (g) a.targets[k] = g; else delete a.targets[k]; }
          if (Object.keys(r.targets).length) notes.push('targets: ' + Object.keys(r.targets).join(', '));
          if (r.rows) { a.rows = r.rows; notes.push('floor plan: ' + r.rows.length + ' rows'); if (fp) fp.refresh(); }
          if (Object.keys(r.set).length) { a.cond = Object.assign({}, a.cond, r.set); notes.push('conditions: ' + Object.entries(r.set).map(([k, v]) => `${k}=${v}`).join(', ')); }
          $('#caCode').value = a.netlist; save(); drawDesign(); drawCond();
          say('assistant', r.say || (notes.length ? 'Done.' : '(no answer)'), notes.join(' · '));
          if (unknown.length) { say('tool', 'THE TOOL DID NOT CHANGE: ' + unknown.join(', ') + ' (no such .param in the netlist). Parameters: ' + Object.keys(known).join(', ')); }
          if (r.next === 'ask' || !$('#caAuto').checked) break;
          if (!ready) { say('tool', 'The analog tools are not set up on this PC yet. Press the set-up button above; then say "go on".'); break; }
          if (r.next === 'tune') {
            let z; try { z = await autosize(); } catch (e) { say('tool', 'THE AUTOMATIC SIZING DID NOT RUN: ' + e.message); continue; }
            if (z) say('tool', `AUTOMATIC SIZING: ${z.state.runs} variants, ${z.state.ok ? 'all targets pass' : 'not every target could be met'}. Changed: ${z.changed.join(', ') || 'nothing'}\n` + (z.r ? resultText(z.r) : ''));
            continue;
          }
          const c = check(a.netlist, !(a.tests || []).length); if (c.problems.length) { say('tool', 'THE TOOL REFUSED TO RUN: ' + c.problems.join(' ')); continue; }
          if (r.next === 'corners' || r.next === 'montecarlo') {
            let q; try { q = await spread(r.next === 'corners' ? 'corners' : 'mc'); } catch (e) { say('tool', 'THE RUNS DID NOT START: ' + e.message); continue; }
            if (q) say('tool', spreadText(q)); continue;
          }
          if (r.next === 'wires') {
            chatNote = 'Simulating with the wiring…'; drawChat();
            let q; try { q = await runWired(); } catch (e) { say('tool', 'THE SIMULATION WITH THE WIRING DID NOT RUN: ' + e.message); continue; }
            if (q) say('tool', `WITH THE WIRING OF THE LAYOUT: ${q.all_pass ? 'ALL TARGETS PASS' : 'NOT ALL TARGETS PASS'}\n` + q.rows.map(x => `- ${x.label}: ${fmtVal(x.before, x.digits)} → ${fmtVal(x.after, x.digits)} ${x.unit}${x.pass == null ? '' : `   target ${targetText(x)}: ${x.pass ? 'PASS' : 'FAIL'}`}`).join('\n')); continue;
          }
          if (r.next === 'layout') {
            chatNote = 'Drawing the layout and running DRC and LVS…'; drawChat();
            let lr; try { lr = await makeLayout(); } catch (e) { say('tool', 'THE LAYOUT DID NOT RUN: ' + e.message); continue; }
            if (lr) say('tool', layoutText(lr));
            continue;
          }
          chatNote = 'Simulating…'; drawChat();
          let out; try { out = await run(); } catch (e) { say('tool', 'THE SIMULATION DID NOT RUN: ' + e.message); continue; }
          if (out) say('tool', resultText(out));
        }
      } catch (e) { if (!ctl.signal.aborted) say('tool', 'Stopped: ' + (typeof AI !== 'undefined' && AI.friendlyError ? AI.friendlyError(e) || e.message : e.message)); else say('tool', 'Stopped.'); }
      chatBusy = null; chatNote = ''; drawChat();
    }

    // ---------- another process: the circuit moves with it ----------
    function setProcess(id, was) {
      const from = procs().find(p => p.id === (was || a.process || 'ihp-sg13g2')) || PROC_IHP, to = procs().find(p => p.id === id); if (!to) { a.process = id; save(); return; }
      a.process = id; a.netlist = $('#caCode').value; const names = d => new Set(d.devices.map(q => q.name)), mine = names(from), used = subWords(a.netlist).some(w => mine.has(w));
      if (from.id !== id && used) moveTo(from, to);
      res = null; a.last = null; lay = null; a.lay = null; a.wired = null; a.spread = null; a.rows = null; fpReset(); if ($('#caVPdk')) $('#caVPdk').value = to.library || '';
      $('#caCode').value = a.netlist; $('#caOwn').value = a.own || ''; save(); drawCond(); drawDesign(); drawRes(); drawLay();
    }
    const subWords = usedWords, moveTo = (from, to) => moveDesign(a, from, to);

    // ---------- the floor plan editor (chipfloor.js) ----------
    function fpReset() { a.split = null; if (fp) fp.reset(); else { a.floor = null; a.review = null; } }
    function pick(dev, net) {           // a device or net picked in the floor plan: its line in the netlist, and marked in the schematic
      const box = $('#caCode'), t = box.value;
      if (dev) { const m = new RegExp('^[ \\t]*' + dev.replace(/[^\w]/g, '\\$&') + '\\b.*$', 'im').exec(t); if (m) { box.setSelectionRange(m.index, m.index + m[0].length); box.scrollTop = Math.max(0, t.slice(0, m.index).split('\n').length - 6) * 17.4; } }
      picked = { dev, net }; markSch();
    }
    function markSch() { for (const e of $('#caSch').querySelectorAll('text')) { const w = e.textContent.trim().toLowerCase(), on = (picked.dev && w === picked.dev) || (picked.net && w === picked.net); e.style.fill = on ? 'var(--bad)' : ''; e.style.fontWeight = on ? '700' : ''; } }
    if (typeof ChipFloor !== 'undefined') fp = ChipFloor.mount($('#caFloor'), {
      api, state: a, save, pick, toast: P.toast, netlist: () => $('#caCode').value, process: () => proc().id, busy: () => layBusy, make: () => makeLayout().catch(() => { }),
      drawnRows: () => lay && lay.rows ? lay.rows.map(r => r.join(' ')).join('\n') : '', drc: () => ((lay && lay.drc && lay.drc.rules) || []).flatMap(r => r.where.map(w => Object.assign({ rule: r.rule }, w))),
      results: () => [res ? resultText(res) : 'No simulation yet.', lay ? layoutText(lay) : 'No layout drawn yet.'].join('\n\n'),
      complete: (sys, text) => { if (!aiReady()) throw new Error('Connect an AI model first: 🔑 AI keys in the top bar.'); return AI.complete(sys, text, { maxTokens: 3000, timeoutMs: 240000 }); } });

    // ---------- export to Cadence Virtuoso (chipvirtuoso.js) ----------
    $('#caVLib').value = (a.virt || {}).lib || 'CHIPPILOT'; $('#caVPdk').value = (a.virt || {}).pdk || (proc().library || (proc().id === 'ihp-sg13g2' ? 'SG13_dev' : ''));
    const vStore = 'cp.chip.virtuoso', vAll = () => { try { return JSON.parse(localStorage.getItem(vStore)) || {}; } catch (e) { return {}; } }, vKey = () => proc().id + '|' + $('#caVPdk').value.trim();
    function drawVMap() {
      const used = new Set(usedWords($('#caCode').value)), m = vAll()[vKey()] || {}, F = [['cell', 'Cell'], ['w', 'Width'], ['l', 'Length'], ['fingers', 'Fingers'], ['mult', 'Multiplier']];
      $('#caVMap').innerHTML = `<table class="small" style="border-spacing:4px 2px"><tr class="muted"><td>Here</td>${F.map(f => `<td>${f[1]}</td>`).join('')}</tr>${proc().devices.filter(d => used.has(d.name)).map(d => { const q = m[d.name] || {}, p = d.params || {}, def = { cell: d.name, w: p.w || '', l: p.l || '', fingers: p.fingers || p.bends || '', mult: p.mult || '' }; return `<tr><td><code>${esc(d.name)}</code></td>${F.map(([k]) => `<td><input data-vmap="${esc(d.name)}" data-k="${k}" value="${esc(q[k] == null ? '' : q[k])}" placeholder="${esc(def[k] || (k === 'cell' ? '' : 'none'))}" spellcheck="false" style="width:${k === 'cell' ? 130 : 62}px"></td>`).join('')}</tr>`; }).join('')}</table>`;
    }
    const vPaths = () => (vAll()['@paths'] || {})[vKey()] || {}, drawVPaths = () => { const p = vPaths(); for (const i of root.querySelectorAll('[data-vpath]')) i.value = p[i.dataset.vpath] || ''; };
    $('#caVPaths').addEventListener('toggle', drawVPaths); $('#caVPdk').addEventListener('change', drawVPaths);
    $('#caVPaths').addEventListener('change', e => { const t = e.target; if (!t.dataset.vpath) return; const all = vAll(), P_ = all['@paths'] = all['@paths'] || {}, q = P_[vKey()] = P_[vKey()] || {}; if (t.value.trim()) q[t.dataset.vpath] = t.value.trim(); else delete q[t.dataset.vpath]; try { localStorage.setItem(vStore, JSON.stringify(all)); } catch (x) { } });
    $('#caVMapBox').addEventListener('toggle', drawVMap); $('#caVPdk').addEventListener('change', drawVMap);
    $('#caVMap').addEventListener('change', e => { const t = e.target; if (!t.dataset.vmap) return; const all = vAll(), m = all[vKey()] = all[vKey()] || {}, q = m[t.dataset.vmap] = m[t.dataset.vmap] || {}; if (t.value.trim()) q[t.dataset.k] = t.value.trim() === 'none' ? '' : t.value.trim(); else delete q[t.dataset.k]; try { localStorage.setItem(vStore, JSON.stringify(all)); } catch (x) { } });
    async function toVirtuoso() {
      const btn = $('#caVirt'), note = $('#caVNote'), o = { lib: $('#caVLib').value.trim(), pdk: $('#caVPdk').value.trim() }; if (!o.pdk) { P.toast('Type the name of the device library of your PDK, as the Library Manager shows it.', 6000); return; }
      a.netlist = $('#caCode').value; a.virt = o; save(); btn.disabled = true;
      try {
        const warn = []; let place = null;
        if (proc().layout && fp) { note.textContent = 'Measuring the floor plan…'; await fp.measure(); place = fp.place(); if (!place) warn.push('the floor plan could not be measured, so its script is not in the file'); }
        const rows = (fp && fp.rows()) || a.rows || undefined, x = await api('virtuoso', { netlist: a.netlist, rows, split: a.split || undefined, process: proc().id }), bytes = async kind => Uint8Array.from(atob((await api('layout_file', { name: lay.name, kind })).data), c => c.charCodeAt(0));
        // the layout goes along only when it is the drawing of this very circuit and floor plan
        const same = lay && lay.ok && lay.name === x.top && lay.cdl === x.cdl; let gds = null, lef = null;
        if (same) { gds = await bytes('gds'); lef = await bytes('lef'); x.clean = lay.clean; if (!lay.clean) warn.push('the layout is not clean yet'); } else warn.push(lay && lay.ok ? 'the layout belongs to an older circuit or floor plan and was left out: draw it again, then export' : 'there is no layout yet, so no GDS');
        const f = ChipVirtuoso.files(x, Object.assign({ map: vAll()[vKey()], vdd: cond().vdd }, vPaths(), o), { place, gds, lef }); download(x.top + '-virtuoso.zip', makeZip(f), 'application/zip');
        note.textContent = 'Exported: ' + f.map(q => q.name).join(', ') + '.' + (warn.length ? ' Note: ' + warn.join('; ') + '.' : '');
      } catch (e) { note.textContent = e.message; P.toast(e.message, 7000); } finally { btn.disabled = false; }
    }
    $('#caVirt').addEventListener('click', toVirtuoso);

    // ---------- events ----------
    $('#caCode').value = a.netlist; $('#caOwn').value = a.own || '';
    $('#caOwn').addEventListener('input', () => { a.own = $('#caOwn').value; clearTimeout(typing); typing = setTimeout(save, 600); });
    $('#caCode').addEventListener('input', () => { a.netlist = $('#caCode').value; clearTimeout(typing); typing = setTimeout(() => { save(); drawDesign(); if (fp) fp.draw(); }, 600); });
    $('#caCode').addEventListener('keydown', e => { if (e.key === 'Tab') { e.preventDefault(); const t = e.target, s = t.selectionStart; t.setRangeText('  ', s, t.selectionEnd, 'end'); t.dispatchEvent(new Event('input')); } });
    $('#caSample').addEventListener('change', e => {
      const v = e.target.value; e.target.value = ''; if (!v) return;
      if ((a.netlist || '').trim() && a.netlist !== ECG_DRAFT && !confirm('Replace the netlist that is here now?')) return;
      const t = TEMPLATES[v]; a.template = t ? v : null; a.tune = t ? JSON.parse(JSON.stringify(t.tune || {})) : {};
      a.netlist = t ? t.netlist : v === 'empty' ? '* my amplifier\n.param w_in=10u l_in=1u\n\n.subckt amp inp inn out vdd vss vref ibias\n\n.ends\n' : v === 'sized' ? Object.entries(SIZED).reduce((x, [k, y]) => setParam(x, k, y), ECG_DRAFT) : ECG_DRAFT;
      a.name = t ? t.name : v === 'empty' ? 'amp.sp' : 'ecg_amp.sp';
      a.tests = t ? t.tests.slice() : Object.keys(TESTS); a.own = t ? t.own : ''; a.cond = t ? Object.assign({}, t.cond) : {}; a.targets = JSON.parse(JSON.stringify(t ? t.targets : TARGETS));
      res = null; a.last = null; lay = null; a.lay = null; a.wired = null; a.spread = null; a.rows = null; fpReset(); $('#caOwn').value = a.own; $('#caOwn').closest('details').open = !!a.own; drawLay(); drawCond();
      $('#caCode').value = a.netlist; if (t && proc().id !== PROC_IHP.id) { const ihp = procs().find(p => p.id === PROC_IHP.id) || PROC_IHP; moveTo(ihp, proc()); $('#caCode').value = a.netlist; $('#caOwn').value = a.own; drawCond(); } else a.moved = ''; save(); drawDesign(); drawRes();
    });
    side.addEventListener('change', e => {
      const t = e.target;
      if (t.dataset.param) { a.netlist = setParam($('#caCode').value, t.dataset.param, t.value.trim() || '0'); $('#caCode').value = a.netlist; save(); drawDesign(); }
      else if (t.dataset.cond) { if (t.value === '' || !isFinite(+t.value)) { delete a.cond[t.dataset.cond]; t.value = COND[t.dataset.cond]; } else a.cond[t.dataset.cond] = +t.value; save(); }
      else if (t.id === 'caCorner') { a.cond.corner = t.value; save(); }
      else if (t.id === 'caProc') { if (host.choose) host.choose(t.value); else setProcess(t.value); }
      else if (t.dataset.tmin || t.dataset.tmax) { const k = t.dataset.tmin || t.dataset.tmax, w = t.dataset.tmin ? 'min' : 'max'; a.targets = a.targets || {}; a.targets[k] = a.targets[k] || {}; if (t.value === '' || !isFinite(+t.value)) delete a.targets[k][w]; else a.targets[k][w] = +t.value; save(); }
      else if (t.dataset.test) { a.tests = [...side.querySelectorAll('[data-test]')].filter(i => i.checked).map(i => i.dataset.test); save(); drawDesign(); drawCond(); }
    });
    $('#caProcHelp').addEventListener('click', async e => {
      e.preventDefault();
      try { const r = await api('process_template'); await host.refresh(); drawProc();
        alert('A process is described by one file (a profile) in this folder on your PC:\n\n' + r.folder + '\n\nAn example was put there: my-process.template.json. Copy it to a new name ending in .json (not .template.json), fill in the model files, the device names and how the checks are run, then choose Check again. The file stays on this PC: it is not uploaded and not part of any project.\n\nEvery field is explained in docs/PROCESS_PROFILE.md of CircuitPilot.'); }
      catch (er) { P.toast(er.message, 7000); }
    });
    $('#caRun').addEventListener('click', () => run().catch(() => { }));
    $('#caTune').addEventListener('click', () => { if (tuning) { api('analog_tune', { action: 'stop' }).catch(() => { }); $('#caRunNote').textContent = 'Stopping after this round…'; } else autosize().catch(() => { }); });
    const stopSpread = kind => { if (!spreading) return spread(kind).catch(() => { }); api('analog_spread', { action: 'stop' }).catch(() => { }); spreading = 'Stopping after this group of runs…'; drawSpread(); };
    $('#caCorners').addEventListener('click', () => stopSpread('corners')); $('#caMc').addEventListener('click', () => stopSpread('mc'));
    side.addEventListener('click', e => { if (e.target.id !== 'caLogic') return; e.preventDefault(); const l = (TEMPLATES[a.template] || {}).logic; if (l && host.addVerilog) { host.addVerilog(l.name, l.text); P.toast(`${l.name} is now among the Verilog files of the Digital page.`, 5000); } });
    $('#caLayBtn').addEventListener('click', () => makeLayout().catch(() => { }));
    main.addEventListener('click', async e => {
      const id = e.target.id;
      if (id === 'caSetupBtn') { try { await api('analog_setup'); } catch (er) { P.toast(er.message, 7000); } await host.refresh(); drawSetup(); }
      else if (id === 'caRecheck') { await host.refresh(); drawSetup(); }
      else if (id === 'caSpec') { const n = (a.name || 'design').replace(/\.\w+$/, '') + '-specification.html', html = specHtml(a, res, { process: proc().name, date: new Date().toISOString().slice(0, 10) }); if (P.openPage) P.openPage(n, async () => html); else download(n, html, 'text/html'); }
      else if (id === 'caReport') download((a.name || 'design').replace(/\.\w+$/, '') + '-report.md', report(a, res), 'text/markdown');
      else if (id === 'caNetDl') download(a.name || 'design.sp', $('#caCode').value);
      else if (e.target.dataset.layfile && lay && lay.name) {
        try { const all = e.target.dataset.layfile === 'all', f = all ? await ChipPilot.allFiles(api, { block: lay.name }) : await api('layout_file', { name: lay.name, kind: e.target.dataset.layfile }), b64 = f.data || f.b64;
          if (window.PCBgoAndroid && PCBgoAndroid.save) { PCBgoAndroid.save(f.name, 'application/octet-stream', b64); return; }
          const bin = atob(b64), u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
          const u = URL.createObjectURL(new Blob([u8])), l = document.createElement('a'); l.href = u; l.download = f.name; l.click(); setTimeout(() => URL.revokeObjectURL(u), 2000); } catch (er) { P.toast(er.message, 6000); }
      }
      else if (id === 'caUse' && lay && lay.block) { if (lay.clean || confirm('This layout is not clean yet (DRC or LVS). Use it anyway?')) host.useBlock(Object.assign({ process: proc().id, width: lay.width, height: lay.height, digital: lay.digital || {} }, lay.block), lay.pins || []); }
      else if (id === 'caWired') runWired().catch(() => { });
      else if (id === 'caTiming') { if (busy) return; busy = true; drawLay(); const b = $('#caTiming'); if (b) b.textContent = 'Measuring the delays…'; api('analog_timing', { block: lay.name, process: proc().id }).then(r => { a.timing = { block: r.block, file: r.file, corner: r.corner, arcs: r.arcs, notes: r.notes, wires: r.with_wires }; save(); }, er => P.toast(er.message, 9000)).finally(() => { busy = false; drawLay(); }); }
      else if (id === 'caRowsGo') { const rows = $('#caRows').value.split('\n').map(l => l.trim().toLowerCase().split(/\s+/).filter(Boolean)).filter(r => r.length); a.rows = rows.length ? rows : null; save(); makeLayout().catch(() => { }); }
      else if (id === 'caRowsAuto') { a.rows = null; a.split = null; save(); makeLayout().catch(() => { }); }
      else if (e.target.closest('#caView button')) setView(e.target.closest('#caView button').dataset.v);
      else if (id === 'caSchDl') download((a.name || 'design').replace(/\.\w+$/, '') + '-schematic.svg', schematicSvg($('#caCode').value, { proc: proc(), ink: '#111', muted: '#666', accent: '#1d4ed8' }), 'image/svg+xml');
      else if (id === 'caSend') { const t = $('#caAsk').value; $('#caAsk').value = ''; chatSend(t); }
      else if (id === 'caStop' && chatBusy) chatBusy.abort();
    });
    $('#caAsk').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#caSend').click(); } });
    $('#caAuto').addEventListener('change', e => { a.chatAuto = e.target.checked; save(); });
    const onResize = () => plots.forEach(([cv, p]) => drawPlot(cv, p));
    if (typeof window !== 'undefined') window.addEventListener('resize', onResize);

    drawSetup(); drawDesign(); drawCond(); drawRes(); drawLay(); drawSpread(); drawChat();
    if (a.from) { const f = a.from; delete a.from; if (f !== proc().id) setProcess(proc().id, f); }
    return { setProcess, status: () => { drawSetup(); drawProc(); }, redraw: onResize, close() { closed = true; if (fp) fp.close(); clearInterval(poll); clearTimeout(typing); if (chatBusy) chatBusy.abort(); if (typeof window !== 'undefined') window.removeEventListener('resize', onResize); a.netlist = $('#caCode') ? $('#caCode').value : a.netlist; save(); } };
  }

  // the measured delays of a block in one paragraph
  function timingText(r) {
    return `${r.file}: ${r.arcs.map(x => `${x.from} → ${x.to} ${x.delay_ns} ns (${x.fastest_ns} to ${x.slowest_ns} ns over the table${/edge/.test(x.kind) ? ', after the ' + x.kind.replace('_edge', '') + ' edge' : ''})`).join('; ')}. ${r.corner}${r.wires ? ', with the wiring of the layout' : ''}. ${(r.notes || []).map(n => n[0].toUpperCase() + n.slice(1)).join('. ')}.`;
  }
  return { timingText, mount, retarget, moveDesign, usedWords, aiSystem, PROC_IHP, specTable, specHtml, devices, schematic, schematicSvg, lines, subckts, params, setParam, check, ownTests, ownText, parseReply, chatContext, resultText, layoutText, spreadText, histogramSvg, wiredRows, transcript, report, drawPlot, fmtVal, targetText, AI_SYSTEM, ECG_DRAFT, SIZED, COND, TARGETS, TESTS, LABELS, TEMPLATES, FAMILIES, fromTemplate, digitalOf, tuneRanges };
})();
if (typeof module !== 'undefined') module.exports = ChipAnalog;
