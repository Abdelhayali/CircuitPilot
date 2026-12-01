# CircuitPilot Trainer

A desktop app (Windows and Linux) to **fine-tune any language model** — one on your PC or any model on Hugging Face —
with progress bars, live loss charts and benchmarks. It is made for training CircuitPilot's local AI on CircuitPilot's
tools, and works for any chat / tool-calling dataset.

## Start

| | |
|---|---|
| Windows | double-click `run.bat` (needs Python 3.10+ from python.org) |
| Linux | `./run.sh` (needs `python3`, `python3-venv`, `python3-tk`) |

The app opens in its own window (Edge / Chrome / Chromium app mode, else your browser) at http://127.0.0.1:5181.
It needs only Python's standard library to start; the training packages are installed from the app.
Jobs keep running when the window is closed; open it again to see them. With nothing running and no window open, the
app ends itself after two minutes.

## The six pages

1. **Setup** — the training Python environment: use an existing one (PyTorch + Transformers + PEFT) or let the app make
   its own (PyTorch with CUDA 12.6 for NVIDIA — also Volta / Tesla V100 — or the CPU build, Transformers, PEFT,
   Accelerate, Datasets, bitsandbytes for 4-bit QLoRA). Settings: workspace folder, Hugging Face token (gated models),
   GPU memory cap, llama.cpp folders, Node.js.
2. **Models** — download from Hugging Face by repo id (safetensors + config + tokenizer, with a progress bar and speed),
   add a model folder on this PC, or add GGUF files (for benchmarks with llama-server).
3. **Dataset** — every `.jsonl` in the workspace and in `finetune/`, with statistics (examples, format, tokens, tool
   calls, kinds) and a preview. Formats: chat `{"messages": [...], "tools": [...]}` with tool calls, ShareGPT
   `{"conversations": ...}`, `{"prompt", "completion"}`, `{"instruction", "input", "output"}` and `{"text"}`.
   **Build the CircuitPilot dataset** runs `finetune/make_dataset.mjs` (the real CircuitPilot engine) for any size.
4. **Train** — LoRA or QLoRA (4-bit) on one GPU, all GPUs (the model split over them) or the processor: epochs,
   learning rate, rank / alpha / dropout, target layers, batch × accumulation, max length, warm-up, evaluation and save
   intervals, a smoke-test limit. Only the assistant's own tokens (its text and tool calls) are trained, rendered with
   the model's own chat template; models whose template has no tool support get the tools and calls as
   `<tool_call>` text (Hermes style). Live: progress bar, step, loss, validation loss, tokens/s, time left, GPU memory
   and the loss chart. **Stop** saves the LoRA first; **Resume** continues from the last checkpoint.
5. **Benchmark**
   - *Quick* (Transformers): validation loss and perplexity on the assistant turns, and next-turn tool calls on a
     held-out set — tool-name accuracy, valid arguments, exact arguments, key recall, and "no call when none is
     needed". **Base vs fine-tuned** runs both one after the other.
   - *CircuitPilot agent benchmark*: 31 hand-written design tasks (`finetune/eval.mjs`) run through the same agent loop
     as CircuitPilot's compact mode; the model's tool calls run on the real engine and each task is scored on the
     design it builds. Serves a GGUF with llama-server itself, or uses any OpenAI-compatible server (Ollama,
     LM Studio, CircuitPilot Local AI, vLLM).
   - All results in one table and chart.
6. **Runs & export** — every run with its settings, losses and files; its saved loss chart; merge the LoRA into the
   model (Hugging Face safetensors), then GGUF (f16 or Q4_K_M / Q5_K_M / Q6_K / Q8_0) with llama.cpp for llama.cpp,
   Ollama and CircuitPilot Local AI.

## Where files go

`%LOCALAPPDATA%\CircuitPilot\trainer\` (Windows) or `~/.local/share/CircuitPilot/trainer/` (Linux):
`settings.json`, `venv/` (when the app makes the environment) and `workspace/` with `models/`, `datasets/`,
`runs/<name>/` (config, history, `lora/`, `checkpoint-last/`, `merged/`, `export/*.gguf`) and `bench/`.
The workspace can be moved in Setup.

## Command line

The worker also runs on its own (e.g. on a server without a screen):

```bash
python trainer/worker.py train '{"model": "path/to/model", "train": "finetune/data_v3/train.jsonl", "val": "finetune/data_v3/val.jsonl", "out": "runs/a", "method": "qlora", "epochs": 1}'
python trainer/worker.py bench '{"model": "path/to/model", "adapter": "runs/a/lora", "val": "finetune/data_v3/val.jsonl", "out": "bench/a.json"}'
python trainer/server.py --no-window      # the app without opening a window (open http://127.0.0.1:5181 yourself)
```
