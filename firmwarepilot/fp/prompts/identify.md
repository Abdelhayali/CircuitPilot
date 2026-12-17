These parts of the design are not in the local knowledge base. For each one, say what it is and whether firmware has to talk to it.

MCU family: {family}

Parts (reference, value, LCSC number, and the net on every pin):
{parts}

Answer with one JSON object and nothing else:
{{"parts": [{{"ref": "U3", "what": "one line", "class": "ecg | ppg | imu | temp | analog | flash | led | power | rf | logic | other",
  "bus": "i2c | spi | uart | adc | gpio | none", "needs_driver": true,
  "signals": {{"<part pin number>": "<role: i2c_sda, i2c_scl, spi_sck, spi_mosi, spi_miso, spi_cs, uart_rx, uart_tx, gpio_in, gpio_out, adc>"}},
  "confidence": "high | medium | low", "why": "what in the value, the LCSC number or the nets told you"}}]}}

Use `needs_driver: false` for parts the MCU does not talk to (regulators, gates, oscillators, protection). Give `low` confidence when you are guessing from the nets alone.
