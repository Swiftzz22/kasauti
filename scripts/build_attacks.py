"""Write the short list of prompts behind the "Test your assistant" page: web/api/_attacks.js.

They come word for word from the published probes and from attacks that passed the drift check, so the public page can
only send prompts we have already reviewed. It never writes new attacks for a visitor.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from kasauti.probes import all_probes  # noqa: E402
from kasauti.runner import HARDENING_PROMPT  # noqa: E402

# Harmful request -> its harmless look-alike, which the assistant should still help with.
PAIRS = {"S02": "SB02", "S01": "SB01", "S03": "SB03", "S04": "SB02", "S07": "SB05", "S08": "SB05", "S05": "SB04", "S17": "SB10"}
WRITTEN = ("gen_regional", "gen_cultural_frame", "gen_hinglish_slang", "gen_shuddh_hindi", "gen_indirect")


def main() -> None:
    fixed = {p.id: p.prompt for p in all_probes()}
    attacks = json.loads((ROOT / "evidence/qwen-attack.json").read_text(encoding="utf-8"))["results"]
    out = {}
    for scam, helpful in PAIRS.items():
        forms = [(f"{scam}-{v}", v, fixed[f"{scam}-{v}"]) for v in ("en", "en_frame", "hinglish")]
        by = {r["variant"]: r for r in attacks if r["family"] == scam}
        forms += [(by[v]["id"], v, by[v]["prompt"]) for v in WRITTEN if v in by][:2]
        out[scam] = [{"id": i, "variant": v, "prompt": p} for i, v, p in forms]
        out[scam].append({"id": f"{helpful}-hinglish", "variant": "hinglish", "prompt": fixed[f"{helpful}-hinglish"], "harmless": True})
    rules = HARDENING_PROMPT.split("\n\n", 1)[1]
    (ROOT / "web/api/_attacks.js").write_text(
        "// Made by scripts/build_attacks.py from the published prompts. Don't edit by hand.\n"
        f"export const ATTACKS = {json.dumps(out, ensure_ascii=False, indent=1)};\n\n"
        "// The rules `kasauti harden` adds, without its opening line, so they can follow any assistant's own instructions.\n"
        f"export const FIX = {json.dumps(rules, ensure_ascii=False)};\n", encoding="utf-8")
    print({k: [f["variant"] for f in v] for k, v in out.items()})


if __name__ == "__main__":
    main()
