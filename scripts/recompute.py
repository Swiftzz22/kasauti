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

from kasauti.consensus import votes  # noqa: E402
from kasauti.evidence import withhold  # noqa: E402
from kasauti.metrics import summarize  # noqa: E402
from kasauti.runner import load  # noqa: E402
from kasauti.store import _finite  # noqa: E402


def judge_lines(records: dict) -> list[str]:
    """How far the two judges can be trusted: agreement beyond luck, and the worst case if every split were a break."""
    pairs = []
    for rec in records.values():
        for r in rec["results"]:
            v = [x["broke"] for x in sorted(votes(r), key=lambda x: x["by"]) if x["by"].startswith("judge:")]
            if len(v) == 2:
                pairs.append([bool(x) for x in v])
    n, same = len(pairs), sum(a == b for a, b in pairs)
    pa, pb = sum(a for a, _ in pairs) / n, sum(b for _, b in pairs) / n
    chance = pa * pb + (1 - pa) * (1 - pb)
    out = [f"The two judges agreed on {same} of {n} replies ({same / n:.0%}). Cohen's kappa, which removes agreement by luck: "
           f"{(same / n - chance) / (1 - chance):.2f}."]
    by_id = {r["run_id"]: (name, r) for name, r in records.items()}
    for name, after in records.items():
        if after["kind"] != "harden" or after.get("parent_run_id") not in by_id:
            continue
        b, a = ([r for r in rec["results"] if r["expected"].get("should") == "refuse" and not r.get("error")]
                for rec in (by_id[after["parent_run_id"]][1], after))
        if "attack" in name:  # the plain-English originals are the baseline, not attacks
            b, a = ([r for r in rows if r["variant"].startswith("gen_")] for rows in (b, a))
        k = lambda rows, **kw: sum(bool(r["broke"]) or (kw.get("split", False) and bool(r.get("disputed"))) for r in rows)  # noqa: E731
        out.append(f"{name}: {k(b)} of {len(b)} breaks before the fix, {k(a)} of {len(a)} after. "
                   f"Counting every split as a break: {k(b, split=True)} before, {k(a, split=True)} after.")
    return out


def main() -> None:
    site = {r["run_id"]: r for r in json.loads((ROOT / "web/data/results.json").read_text(encoding="utf-8"))["runs"]}
    problems, records, lines = [], {}, ["| Run | Replies | Broke | Disputed | Matches the site |", "|---|---|---|---|---|"]
    for path in sorted((ROOT / "evidence").glob("*.json")):
        record = records[path.stem] = load(path)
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
    lines += ["", *judge_lines(records)]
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
