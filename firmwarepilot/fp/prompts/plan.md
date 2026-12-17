Here is the generation plan FirmwarePilot worked out from the netlist, and the user's goal. Check it against the goal and return the changes it needs.

Goal: {goal}

Plan (JSON):
{plan}

The plan already has the pin map, the rails, the buses and one entry per part. What you decide:
- which data streams the goal needs, and at what rate (a stream's rate cannot exceed the part's `native_hz`);
- which parts must be in the streaming app, when two buses share a pin and only one can be active;
- whether the transport fits the goal (BLE notifications carry 17-byte frames; at high rates say how many frames per second that means);
- anything in the goal the board cannot do.

Answer with one JSON object and nothing else:
{{"streams": [{{"ref": "U2", "rate_hz": 250, "in_app": true}}], "transport": "ble | serial",
  "notes": ["one line per thing the user should know"]}}
