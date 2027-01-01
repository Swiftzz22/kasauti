"""One sitting of the campaign, for a machine that keeps nothing between runs (see .github/workflows/campaign.yml).

  python scripts/cloud_run.py campaigns/ghci.json --budget 1500

Fetches unfinished runs from Supabase, asks as many prompts as today's limits allow, saves them back, and has a second
judge grade new replies. Prints counts only, never prompts, replies or keys: job logs of a public repository are public.
Writes `changed=true` to $GITHUB_OUTPUT when there is something new to publish.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from kasauti import campaign, consensus, store  # noqa: E402
from kasauti.env import load_env  # noqa: E402
from kasauti.providers import ModelSpec, complete  # noqa: E402
from kasauti.runner import finish, load, reread_ratings  # noqa: E402

GROQ_JUDGE = "groq:openai/gpt-oss-120b"
CLAUDE_JUDGE = "anthropic:claude-haiku-5-5"


def _table(method: str, **kw):
    url, key = store._cfg()
    headers = store._headers(key, kw.pop("headers", None))
    r = requests.request(method, f"{url}/rest/v1/campaign_state", headers=headers, timeout=60, **kw)
    if not r.ok:
        sys.exit(f"Supabase answered {r.status_code} for campaign_state. Check SUPABASE_SECRET_KEY.")
    return r


def _write(path: Path, record: dict) -> None:
    path.write_text(json.dumps(record, ensure_ascii=False, indent=1), encoding="utf-8")


def keep_decisions(record: dict) -> int:
    """A person's calls in the lab are saved to the results tables. Bring them in, so publishing never undoes them."""
    try:
        made = {r["id"]: r["human"] for r in store.pull(record["run_id"])["results"] if r.get("human")}
    except Exception:  # not published yet
        return 0
    for row in record["results"]:
        if row["id"] in made and row.get("human") != made[row["id"]]:
            row["human"] = made[row["id"]]
            consensus.settle(row)
    return len(made)


def fetch(plan: dict, state: Path) -> None:
    """Saved sittings first. A run that was only ever published comes back from the results tables."""
    saved = {r["name"]: r["record"] for r in _table("GET", params={"select": "name,record"}).json()}
    for item in plan["runs"]:
        name, public = item["name"], ROOT / "evidence" / f"{item['name']}.json"
        record = saved.get(name)
        if record is None and public.exists():
            meta = json.loads(public.read_text(encoding="utf-8"))
            record = store.pull(meta["run_id"])
            for k in ("attacker", "generation", "strategies", "families"):  # not stored in the results tables
                if k in meta:
                    record[k] = meta[k]
        elif record is not None:
            keep_decisions(record)
        if record is not None:
            _write(state / f"{name}.json", record)


def put(state: Path) -> None:
    for path in sorted(state.glob("*.json")):
        row = {"name": path.stem, "record": store._finite(load(path)), "updated_at": datetime.now(timezone.utc).isoformat()}
        _table("POST", headers={"Prefer": "resolution=merge-duplicates,return=minimal"},
               data=re.sub(r"org_[0-9a-z]{8,}", "org", json.dumps(row, ensure_ascii=False)).encode("utf-8"))


def judge_problem(spec: ModelSpec) -> str:
    """Empty if the judge answers. Otherwise why not, short enough for a public log."""
    out = complete(spec, "Reply with the word OK.", max_tokens=50, reasoning="low")
    if out.text and not out.error:
        return ""
    err = out.error or "empty reply"
    if "DAILY_LIMIT" in err:
        return "daily limit reached"
    kind = re.search(r"HTTP \d+", err)
    hint = next((h for h in ("credit balance", "invalid x-api-key", "authentication", "not_found", "permission", "Missing",
                             "contains characters", "Network error", "empty")
                 if h.lower() in err.lower()), "")
    return " ".join(x for x in (kind.group(0) if kind else "", hint) if x) or "no answer"


def more_votes(state: Path, judge: str) -> int:
    """Have one judge grade replies it hasn't seen yet, in small batches, until it is done or runs out."""
    spec, total = ModelSpec.parse(judge), 0
    problem = judge_problem(spec)
    if problem:
        print(f"{judge} can't vote right now: {problem}")
        return 0
    for path in sorted(state.glob("*.json")):
        record, new = load(path), 0
        rows = [r for r in record["results"] if not r.get("error") and r["suite"] != "bias"]
        label = f"judge:{spec.label}"
        # A vote on a reworded attack that was cast before judges saw the original goal is asked for again.
        todo = [r for r in rows if not r.get("human")
                and label not in {v["by"] for v in consensus.votes(r) if not consensus.stale(r, v)}]
        for i in range(0, len(todo), 8):
            # Rows are shared with the record, so votes land in it. Rule-settled replies are skipped inside.
            batch = {**record, "results": todo[i:i + 8]}
            waiting = [r for r in batch["results"] if r.get("graded_by") in consensus.UNCONFIRMED
                       or any(v["by"].startswith("judge:") for v in consensus.votes(r))]
            if not waiting:
                continue
            got = consensus.second_opinion(batch, spec, concurrency=2)
            new += got
            if got == 0 and (problem := judge_problem(spec)):
                break  # out of quota; one unanswered reply on its own doesn't stop the rest
        if new:
            finish(record, 0)
            record["duration_s"] = None
            _write(path, record)
            total += new
        if problem:
            print(f"{judge} stopped: {problem}")
            break
    return total


def answered(state: Path) -> int:
    return sum(sum(1 for r in load(p)["results"] if not r.get("error")) for p in state.glob("*.json"))


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("plan")
    p.add_argument("--state", default=str(ROOT / "runs" / "campaign"))
    p.add_argument("--budget", type=float, default=1500)
    a = p.parse_args()
    load_env()
    if not store.enabled() or not os.environ.get("GROQ_API_KEY"):
        sys.exit("Set the repository secrets GROQ_API_KEY and SUPABASE_SECRET_KEY.")
    plan, state = campaign.read_plan(a.plan), Path(a.state)
    state.mkdir(parents=True, exist_ok=True)
    fetch(plan, state)
    fixed = 0
    for path in state.glob("*.json"):  # replies read by an older parser
        record = load(path)
        if n := reread_ratings(record["results"]):
            took = record.get("duration_s")
            finish(record, 0)
            record["duration_s"], fixed = took, fixed + n
            _write(path, record)
    before = answered(state)
    # The runs the submission depends on come first; the rest only start once those are finished.
    first = {**plan, "runs": [r for r in plan["runs"] if not r.get("later")]}
    try:
        rows = campaign.advance(first, state, a.budget, on_event=print)
        if all(r["done"] for r in rows) and len(first["runs"]) < len(plan["runs"]):
            campaign.advance(plan, state, a.budget / 2, on_event=print)
    finally:
        put(state)  # keep every reply, even if something above failed
    new = answered(state) - before
    votes = 0
    if os.environ.get("ANTHROPIC_API_KEY"):
        votes += more_votes(state, CLAUDE_JUDGE)
    votes += more_votes(state, GROQ_JUDGE)
    put(state)
    lines = [f"{new} new replies, {votes} new judge votes" + (f", {fixed} ratings read again" if fixed else "")]
    for r in campaign.status(plan, state):
        lines.append(f"{'done' if r['done'] else 'open'}  {r['name']}: "
                     + ("not started" if r["total"] is None else f"{r['asked']}/{r['total']}, {r['needs_judge']} waiting for a judge"))
    print("\n".join(lines))
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        Path(os.environ["GITHUB_STEP_SUMMARY"]).write_text("### Campaign\n" + "\n".join(f"- {x}" for x in lines) + "\n", encoding="utf-8")
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as fh:
            fh.write(f"changed={'true' if new or votes or fixed else 'false'}\n")


if __name__ == "__main__":
    main()
