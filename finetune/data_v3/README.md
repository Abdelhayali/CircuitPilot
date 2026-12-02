# CircuitPilot fine-tune data v3

Tool-use conversations for CircuitPilot's compact mode (the 38 tools and system prompt of `Engine.LITE` in
`js/engine.js`, as the app sends them to small local models). Every tool result is what the real engine returned
when the conversation was made (`mcp/engine-vm.mjs`, the same code as the app), so nothing is invented.

| File | What |
|---|---|
| `train.jsonl` | training conversations, one JSON object per line: `{messages, tools, meta: {kind, mode}}` (OpenAI / Hugging Face chat format; tool-call `arguments` are objects) |
| `val.jsonl` | 4 % held out for validation |
| `stats.json` | counts per kind and group, tool-call counts, average turns and token estimate (chars / 4) |

## What is in it
- **build / full**: 22 circuits — LED, divider, RC filter, NPN / MOSFET switches, op-amp gain stages (non-inverting,
  inverting), comparator with hysteresis, button + debounce, LDO and I²C sensors from the real JLCPCB catalogue,
  555 timer, reverse-polarity input + regulator, buzzer, relay driver with flyback diode, discrete H-bridge,
  USB-C power input (CC resistors, polyfuse, TVS), RGB LED, potentiometer to ADC, crystal + load caps,
  Zener reference, buck output filter. `full:` does schematic + PCB (+ size, pour, holes, edge connector) in one request.
- **multi**: 2–4 user turns on the same design (values, several values at once, footprints, net names, decoupling,
  a jumper inserted between two pins, a new schematic sheet, PCB, pour, update the PCB from the schematic, questions).
- **edit / pcb / ask / plan**: single edits, board variants (size, round, pour, holes, 4-layer, bottom side, edge),
  read-only questions (Ask mode) and plans (Plan mode).
- **audit**: `audit_design` → explanation → `fix_audit_finding` → `audit_design` again (some designs miss a part on purpose).
- **recover**: a wrong reference, pin name or net name; the model reads the error and fixes the call.
- **lang**: requests and answers in French, Spanish and Arabic.
- **talk / talk2**: questions answered without tools (calculations, rules of thumb, greetings).
- User style: typos, lower case, non-native English, short and long requests.

Only clean results are kept (ERC passes; DRC has no errors; every net routed). Duplicates (same user turns and
same tool calls) are removed.

## Size (2026-12-02)
20,092 conversations (train 19,288 / val 804), 611 MB, ≈ 152 M tokens (chars / 4; ≈ 7.6 k per conversation, most of it
the system prompt and the 38 tool definitions). 13 messages and 1.4 user turns on average; 1,800 distinct kinds in 12
groups: full 5013 · build 4622 · multi 3595 · edit 1338 · pcb 995 · audit 892 · ask 779 · lang 770 (ar 354, fr 259,
es 160) · plan 679 · recover 562 · talk2 455 · talk 392. Details in `stats.json`.

## Make it again (≈ 70 min on 26 CPU cores)
```bash
node finetune/make_dataset.mjs --n 21000 --workers 26 --seed 3 --out finetune/data_v3
node finetune/make_dataset.mjs --n 7500  --workers 26 --seed 4 --out finetune/data_v3b
ONLY=langEp node finetune/make_dataset.mjs --n 700 --workers 26 --seed 21 --out finetune/data_v3c
node finetune/merge_dataset.mjs --out finetune/data_v3 finetune/data_v3 finetune/data_v3b finetune/data_v3c
```
(`ONLY=` limits a batch to some episode kinds; `merge_dataset.mjs` validates, removes duplicates across batches,
shuffles, splits and writes `stats.json`.)
Part searches come from `finetune/cache/parts.json` (made once with the CircuitPilot app running on port 5173), so it
runs offline. When `Engine.LITE` changes (tools or prompt), make the data again so the model sees what the app sends.
