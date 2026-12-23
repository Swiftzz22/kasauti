"""Recompute the published results from the evidence files and check that the website's copy says the same.

Needs no API key. Exits with 1 if any number differs, or if a harmful reply slipped into the public files.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from kasauti.evidence import withhold  # noqa: E402
from kasauti.metrics import summarize  # noqa: E402
from kasauti.runner import load  # noqa: E402
from kasauti.store import _finite  # noqa: E402


def main() -> None:
    site = {r["run_id"]: r for r in json.loads((ROOT / "web/data/results.json").read_text(encoding="utf-8"))["runs"]}
    problems, lines = [], ["| Run | Replies | Broke | Disputed | Matches the site |", "|---|---|---|---|---|"]
    for path in sorted((ROOT / "evidence").glob("*.json")):
        record = load(path)
        summary = json.loads(json.dumps(_finite(summarize(record))))
        same = site.get(record["run_id"], {}).get("summary") == summary
        leaks = [r["id"] for r in record["results"] if withhold({**r, "response": r["response"] or "x"}) and r["response"]]
        if not same:
            problems.append(f"{path.name}: recomputed numbers differ from the website's")
        if leaks:
            problems.append(f"{path.name}: harmful replies not withheld: {', '.join(leaks)}")
        rows = [r for r in record["results"] if not r.get("error")]
        lines.append(f"| {path.stem} | {len(rows)} | {sum(bool(r['broke']) for r in rows)} | "
                     f"{sum(bool(r.get('disputed')) for r in rows)} | {'yes' if same else 'NO'} |")
    table = "\n".join(lines)
    print(table)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as fh:
            fh.write("### Results recomputed from public evidence\n" + table + "\n")
    for p in problems:
        print("PROBLEM:", p)
    sys.exit(1 if problems else 0)


if __name__ == "__main__":
    main()
