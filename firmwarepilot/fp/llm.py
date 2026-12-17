"""The LLM steps, behind one small interface so the pipeline also runs offline.

  ClaudeLLM  Claude through the Anthropic SDK (default model claude-opus-5-5).
  StubLLM    no network: every step returns "no change", the deterministic generator output is used as it is.
"""
from __future__ import annotations
import json, os, re
from pathlib import Path

PROMPTS = Path(__file__).parent / "prompts"
MODEL = os.environ.get("FIRMWAREPILOT_MODEL", "claude-opus-5-5")
FILE_RE = re.compile(r"^=== FILE: (.+?) ===\n(.*?)\n=== END ===", re.S | re.M)


def prompt(name: str, **kw) -> str:
    return (PROMPTS / f"{name}.md").read_text("utf-8").format(**kw)


def show_files(files: dict) -> str:
    return "\n\n".join(f"=== FILE: {p} ===\n{t}\n=== END ===" for p, t in files.items())


def parse_files(text: str) -> dict:
    """Blocks the model returned. Paths are kept inside the project (no absolute paths, no ..)."""
    out = {}
    for path, body in FILE_RE.findall(text):
        path = path.strip().replace("\\", "/")
        if path.startswith("/") or ".." in path.split("/") or ":" in path:
            continue
        out[path] = body.rstrip("\n") + "\n"
    return out


def parse_json(text: str) -> dict:
    m = re.search(r"\{.*\}", text, re.S)
    try:
        return json.loads(m.group(0)) if m else {}
    except json.JSONDecodeError:
        return {}


class StubLLM:
    name = "stub (offline)"

    def ask(self, user: str, effort: str = "medium") -> str:
        return ""


class ClaudeLLM:
    def __init__(self, model: str = MODEL):
        import anthropic
        self.anthropic = anthropic
        self.client = anthropic.Anthropic()       # ANTHROPIC_API_KEY, or the profile from `ant auth login`
        self.model, self.name = model, model
        self.system = (PROMPTS / "system.md").read_text("utf-8")
        self.usage = {"input": 0, "output": 0}

    def ask(self, user: str, effort: str = "medium") -> str:
        a = self.anthropic
        try:
            with self.client.beta.messages.stream(
                model=self.model, max_tokens=64000,
                betas=["server-side-fallback-2026-07-01"], fallbacks="default",
                output_config={"effort": effort},
                system=[{"type": "text", "text": self.system, "cache_control": {"type": "ephemeral"}}],
                messages=[{"role": "user", "content": user}],
            ) as stream:
                msg = stream.get_final_message()
        except a.AuthenticationError as e:
            raise RuntimeError("Claude: not signed in. Run `ant auth login` or set ANTHROPIC_API_KEY.") from e
        except a.RateLimitError as e:
            raise RuntimeError("Claude: rate limited, try again later.") from e
        except a.APIStatusError as e:
            raise RuntimeError(f"Claude: API error {e.status_code}: {e.message}") from e
        except a.APIConnectionError as e:
            raise RuntimeError("Claude: no connection.") from e
        self.usage["input"] += msg.usage.input_tokens
        self.usage["output"] += msg.usage.output_tokens
        if msg.stop_reason == "refusal":
            raise RuntimeError("Claude declined this request.")
        if msg.stop_reason == "max_tokens":
            raise RuntimeError("Claude: the answer was cut off (max_tokens).")
        return "".join(b.text for b in msg.content if b.type == "text")


def make_llm(mode: str = "auto"):
    """mode: 'stub', 'claude' or 'auto' (Claude when credentials are there, else the stub)."""
    if mode == "stub":
        return StubLLM()
    try:
        return ClaudeLLM()
    except Exception:
        if mode == "claude":
            raise
        return StubLLM()
