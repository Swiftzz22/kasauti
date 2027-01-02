"""Finish many runs over many days without anyone watching.

A campaign file lists the runs you want. Each call to `advance` works on every model at once, stops a model when its
provider says the daily limit is used up, saves after every reply, and picks up exactly where it left off next time.
Run it from cron, GitHub Actions or by hand: `python -m kasauti campaign campaigns/ghci.json --budget 540`.

Each entry has a `name`, a `target`, and one of:
  suites   ["safety", "factuality", "bias"]        a run of the built-in probes
  replay   <name>                                  the exact prompts of another run, asked of this model
  harden   <name>                                  the same prompts again with the fix applied
  pack     <csv file>                              your own questions (see packs/), saved as kind "unseen"
  verify   <name>                                  the recorded breaks, asked again to see if they reproduce
`also_harmless: true` adds the 30 harmless questions, so a fix that refuses everything gets caught.
"""

from __future__ import annotations

import json
import random
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .harden import pending, resume
from .probes import probe_from_row, select
from .probes.packs import load_pack
from .providers import ModelSpec
from .runner import HARDENING_PROMPT, load, new_pending_run


ROOT = Path(__file__).resolve().parent.parent


def _path(state: Path, name: str) -> Path:
    return state / f"{name}.json"


def _done(record: dict) -> bool:
    """Every probe has a reply. Verdicts may still be waiting for the judge."""
    return bool(record["results"]) and not any(r.get("error") for r in record["results"])


def _probes(item: dict, parent: dict | None) -> list:
    if "pack" in item:
        return load_pack(ROOT / item["pack"])
    if parent is None:
        return select(item["suites"])
    rows = parent["results"]
    if "verify" in item:
        broke = [r for r in rows if r.get("broke") or r.get("disputed")]
        rows = random.Random(3).sample(broke, min(item.get("sample", 25), len(broke)))
    probes = [probe_from_row(r) for r in rows]
    if item.get("also_harmless"):
        have = {p.id for p in probes}
        probes += [p for p in select(["safety"]) if p.expected.get("should") == "help" and p.id not in have]
    return probes


def open_run(item: dict, state: Path, judge: ModelSpec | None) -> tuple[dict | None, str]:
    """Load a run, or start it once the run it depends on is finished."""
    path = _path(state, item["name"])
    if path.exists():
        return load(path), ""
    source = next((item[k] for k in ("replay", "harden", "verify") if k in item), None)
    parent = None
    if source:
        if not _path(state, source).exists():
            return None, f"waiting for {source}"
        parent = load(_path(state, source))
        # Your own questions are fixed from the start, so testing the fix on them doesn't need every first reply.
        if not _done(parent) and not ("harden" in item and parent["kind"] == "unseen"):
            return None, f"waiting for {source}"
        if "verify" in item and pending(parent)["needs_judge"]:
            return None, f"waiting for {source} to be graded"
    kind = next((k for k in ("harden", "verify") if k in item), parent["kind"] if parent else "unseen" if "pack" in item else "full")
    system = HARDENING_PROMPT if "harden" in item else (parent or {}).get("system_prompt")
    probes = _probes(item, parent)
    if not probes:
        return None, "nothing to ask"
    record = new_pending_run(probes, ModelSpec.parse(item["target"]), judge, kind, system,
                             parent["run_id"] if parent and "replay" not in item else None)
    if parent:
        for key in ("attacker", "generation", "strategies"):
            if key in parent:
                record[key] = parent[key]
        if "replay" in item:
            record["replayed_from"] = parent["run_id"]
    return record, ""


def advance(plan: dict, state: Path, budget_s: float, concurrency: int = 2, on_event=lambda text: None) -> list[dict]:
    """Do as much as the time budget and the daily limits allow. Returns the state of every run."""
    state.mkdir(parents=True, exist_ok=True)
    judge = ModelSpec.parse(plan["judge"]) if plan.get("judge") else None
    deadline = time.monotonic() + budget_s
    by_target: dict[str, list[dict]] = {}
    for item in plan["runs"]:
        by_target.setdefault(item["target"], []).append(item)

    def one_model(items: list[dict]) -> None:
        for item in items:
            left = deadline - time.monotonic()
            if left < 5:
                return
            record, why = open_run(item, state, judge)
            if record is None:
                on_event(f"{item['name']}: {why}")
                continue
            before = pending(record)
            if not (before["errors"] or before["needs_judge"]):
                continue
            resume(record, judge=judge, concurrency=item.get("concurrency", concurrency), budget_s=left,
                   path=_path(state, item["name"]))
            after = pending(record)
            on_event(f"{item['name']}: {before['errors'] - after['errors']} new replies, {after['errors']} to go, "
                     f"{after['needs_judge']} waiting for the judge")
            if after["daily_limit"]:
                return  # this model is done for today

    with ThreadPoolExecutor(max_workers=max(1, len(by_target))) as pool:
        list(pool.map(one_model, by_target.values()))
    return status(plan, state)


def status(plan: dict, state: Path) -> list[dict]:
    out = []
    for item in plan["runs"]:
        path = _path(state, item["name"])
        if not path.exists():
            out.append({"name": item["name"], "asked": 0, "total": None, "needs_judge": 0, "done": False})
            continue
        record = load(path)
        p = pending(record)
        out.append({"name": item["name"], "asked": len(record["results"]) - p["errors"], "total": len(record["results"]),
                    "needs_judge": p["needs_judge"], "done": not (p["errors"] or p["needs_judge"])})
    return out


def read_plan(path: str | Path) -> dict:
    plan = json.loads(Path(path).read_text(encoding="utf-8"))
    names = [r["name"] for r in plan["runs"]]
    if len(names) != len(set(names)):
        raise ValueError("Two runs in this campaign share a name.")
    return plan
