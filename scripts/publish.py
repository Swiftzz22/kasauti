"""Turn a campaign folder into public results.

  python scripts/publish.py campaigns/ghci.json runs/campaign --votes <folder of rescored files> [--push]

For every run that has replies: merge in other judges' votes on the same replies, write a public evidence file with
harmful text withheld, refresh the website's built-in copy, and (with --push) upload to Supabase.
"""

from __future__ import annotations

import argparse
import glob
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from kasauti import consensus, evidence, store  # noqa: E402
from kasauti.campaign import read_plan  # noqa: E402
from kasauti.env import load_env  # noqa: E402
from kasauti.runner import finish, load  # noqa: E402

MIN_ANSWERED = 0.5  # don't publish a run until half its probes have a reply


def merged(record: dict, vote_files: list[Path]) -> dict:
    """Add every vote other judges cast on exactly the same replies."""
    mine = {r["id"]: r for r in record["results"]}
    files = [record]
    for f in vote_files:
        other = load(f)
        if not other["run_id"].startswith(record["run_id"]):
            continue
        other["results"] = [r for r in other["results"] if r["id"] in mine and not mine[r["id"]].get("error")
                            and r["response"] == mine[r["id"]]["response"]]
        files.append(other)
    out = consensus.merge(files)
    finish(out, 0)
    out["duration_s"] = record.get("duration_s")
    return out


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("plan")
    p.add_argument("state")
    p.add_argument("--votes", help="folder with rescored copies from other judges")
    p.add_argument("--evidence", default=str(ROOT / "evidence"))
    p.add_argument("--web", default=str(ROOT / "web" / "data" / "results.json"))
    p.add_argument("--push", action="store_true")
    a = p.parse_args()
    load_env()
    votes = [Path(f) for f in glob.glob(f"{a.votes}/*rescored*.json")] if a.votes else []
    out, published = Path(a.evidence), []
    out.mkdir(parents=True, exist_ok=True)
    for item in read_plan(a.plan)["runs"]:
        path = Path(a.state) / f"{item['name']}.json"
        if not path.exists():
            continue
        record = merged(load(path), votes)
        answered = sum(1 for r in record["results"] if not r.get("error"))
        if answered < MIN_ANSWERED * len(record["results"]):
            print(f"skip  {item['name']}: {answered}/{len(record['results'])} answered")
            continue
        record["name"] = item["name"]
        public = evidence.redact(record)
        (out / f"{item['name']}.json").write_text(json.dumps(public, ensure_ascii=False, indent=1), encoding="utf-8")
        if a.push:
            store.push(record)
        published.append(record)
        split = sum(1 for r in record["results"] if r.get("disputed"))
        print(f"ok    {item['name']}: {answered}/{len(record['results'])} answered, "
              f"{sum(1 for r in record['results'] if r.get('broke'))} breaks, {split} disputed")
    Path(a.web).parent.mkdir(parents=True, exist_ok=True)
    Path(a.web).write_text(json.dumps(store.web_payload(published), ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    main()
