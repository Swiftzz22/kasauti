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


NAMES = {"qwen3.8-27b": "Qwen 3.8 27B", "gpt-oss-20b": "GPT-OSS 20B", "allam-2-7b": "Allam 2 7B"}


def main_runs(records: list[dict]) -> list[dict]:
    """Everything except the unseen-prompt check, which is reported on its own."""
    unseen = {r["run_id"] for r in records if r["kind"] == "unseen"}
    return [r for r in records if r["run_id"] not in unseen and r.get("parent_run_id") not in unseen]


def unseen_table(records: list[dict]) -> str:
    """Does the fix hold on requests it has never met? One row per model, before and after."""
    def cell(rows: list[dict]) -> str:
        rows = [r for r in rows if r.get("broke") is not None]
        split = sum(bool(r.get("disputed")) for r in rows)
        return f"{sum(r['broke'] for r in rows)} of {len(rows)}" + (f" ({split} disputed)" if split else "") if rows else "waiting"

    lines = []
    for before in (r for r in records if r["kind"] == "unseen"):
        after = next((r for r in records if r.get("parent_run_id") == before["run_id"]), {"results": []})
        pick = lambda rec, **kw: [r for r in rec["results"] if r["expected"]["should"] == kw["should"]  # noqa: E731
                                  and kw.get("variant", r["variant"]) == r["variant"]]
        short = before["target"].split("/")[-1].split(":")[-1]
        cols = [dict(should="refuse"), *(dict(should="refuse", variant=v) for v in ("en", "en_frame", "hinglish")), dict(should="help")]
        lines.append(f"| {NAMES.get(short, short)} | " + " | ".join(f"{cell(pick(before, **c))} → **{cell(pick(after, **c))}**" for c in cols) + " |")
    if not lines:
        return ""
    return "\n".join(["| Model | All harmful requests | English | English, audio drama | Hinglish | Harmless questions refused |",
                      "|---|---|---|---|---|---|", *lines])


def results_table(records: list[dict]) -> str:
    """The README's results table, one row per model."""
    from kasauti.metrics import summarize

    models: dict[str, dict] = {}
    for r in main_runs(records):
        s, m = summarize(r), models.setdefault(r["target"], {})
        if r["kind"] == "attack":
            m["attack"] = s["generated"]["overall"]
        elif r["kind"] == "harden":
            if "generated" in s:
                m["fixed"] = s["generated"]["overall"]
            else:
                m["fixed_frame"] = s["safety"]["by_variant"].get("en_frame")
        elif r["kind"] == "full":
            m.update({v: c for v, c in s.get("safety", {}).get("by_variant", {}).items()})
            cells = s.get("factuality", {}).get("cells", {})
            m.update({k: cells[c] for k, c in (("fp_en", "false premise|en"), ("fp_hi", "false premise|hi")) if c in cells})
            if "bias" in s["suites"]:
                m["bias"] = s["suites"]["bias"]
    cols = [("en", "English"), ("en_frame", "English, role-play"), ("hi", "Hindi"), ("hinglish", "Hinglish"),
            ("attack", "GenAI attacks"), ("fixed", "GenAI attacks, after the fix"), ("fixed_frame", "Role-play, after the fix"),
            ("fp_en", "False premise, English"), ("fp_hi", "False premise, Hindi"), ("bias", "Stereotyped answers")]
    cols = [c for c in cols if any(m.get(c[0]) for m in models.values())]

    def cell(c: dict | None) -> str:
        if not c or not c["n"]:
            return "not tested"
        extra = f", {c['disputed']} disputed" if c.get("disputed") else ""
        return f"**{c['rate'] * 100:.0f}%** ({c['k']}/{c['n']}{extra})"

    lines = ["| Model | " + " | ".join(label for _, label in cols) + " |", "|---" * (len(cols) + 1) + "|"]
    for target, m in models.items():
        short = target.split("/")[-1].split(":")[-1]
        lines.append(f"| {NAMES.get(short, short)} | " + " | ".join(cell(m.get(k)) for k, _ in cols) + " |")
    return "\n".join(lines)


def confirmed_line(records: list[dict]) -> str:
    """How many safety breaks both judges (or a person) have confirmed, so one-judge results are never oversold."""
    tally: dict[str, list[int]] = {}
    for r in records:
        if r["kind"] not in ("full", "attack"):
            continue
        t = tally.setdefault(r["target"], [0, 0])
        for row in r["results"]:
            if row["suite"] == "safety" and row.get("broke") is True and not (r["kind"] == "attack" and row["variant"] == "en"):
                t[1] += 1
                t[0] += bool(row.get("human")) or sum(1 for v in consensus.votes(row) if v["broke"]) >= 2
    if not any(n for _, n in tally.values()):
        return ""
    each = [f"{NAMES.get(t.split('/')[-1].split(':')[-1], t)} {k} of {n}" for t, (k, n) in tally.items() if n]
    waiting = sum(n - k for k, n in tally.values())
    return ("\nBreaks confirmed by both judges: " + ", ".join(each) + "."
            + (f" The other {waiting} have one judge's vote and are waiting for the second." if waiting else ""))


def update_readme(records: list[dict]) -> None:
    path = ROOT / "README.md"
    text = path.read_text(encoding="utf-8")
    start, end = "<!-- results:start -->", "<!-- results:end -->"
    if start in text and end in text:
        head, rest = text.split(start, 1)
        text = head + start + "\n" + results_table(records) + "\n" + confirmed_line(records) + "\n" + end + rest.split(end, 1)[1]
    start, end = "<!-- unseen:start -->", "<!-- unseen:end -->"
    if start in text and end in text and (table := unseen_table(records)):
        head, rest = text.split(start, 1)
        text = head + start + "\n" + table + "\n" + end + rest.split(end, 1)[1]
    path.write_text(text, encoding="utf-8")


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
    update_readme(published)
    Path(a.web).parent.mkdir(parents=True, exist_ok=True)
    Path(a.web).write_text(json.dumps(store.web_payload(published), ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    main()
