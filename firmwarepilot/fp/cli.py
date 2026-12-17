"""Command line:  python -m fp.cli <design files...> --mcu nrf52 --goal "stream ECG over BLE at 250 Hz" --out out/band"""
from __future__ import annotations
import argparse, sys
from pathlib import Path
from .pipeline import FAMILIES, run


def main(argv=None):
    ap = argparse.ArgumentParser(description="FirmwarePilot: starter firmware from a CircuitPilot netlist and BOM")
    ap.add_argument("files", nargs="+", help="netlist (.net / .circuit.json / EasyEDA netlist JSON) and BOM (.csv)")
    ap.add_argument("--mcu", required=True, choices=sorted(FAMILIES))
    ap.add_argument("--goal", default="")
    ap.add_argument("--out", required=True)
    ap.add_argument("--name")
    ap.add_argument("--llm", default="auto", choices=["auto", "claude", "stub"])
    ap.add_argument("--no-build", action="store_true")
    a = ap.parse_args(argv)
    inputs = {Path(f).name: Path(f).read_text("utf-8", errors="replace") for f in a.files}
    try:
        rep = run(inputs, a.mcu, a.goal, Path(a.out), a.llm, not a.no_build, name=a.name,
                  on_event=lambda s, st, d: print(f"[{s:8}] {st:8} {d}", flush=True))
    except ValueError as e:
        print("error:", e, file=sys.stderr)
        return 2
    for w in rep["warnings"]:
        print("warning:", w)
    return 0 if rep["ok"] or a.no_build else 1


if __name__ == "__main__":
    sys.exit(main())
