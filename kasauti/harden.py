"""Fix and verify: re-test with a mitigation, and re-check that breaks reproduce."""

from __future__ import annotations

import random
import threading
import time

from .metrics import summarize
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

from .judges import JUDGE_DOWN, RUBRIC, grade
from .probes import probe_from_row
from .providers import ModelSpec
from .runner import _result, finish, iter_results, new_run, work


def probes_of(record: dict) -> list:
    return [probe_from_row(r) for r in record["results"]]


def harden(record: dict, system_prompt: str, judge: ModelSpec | None = None, concurrency: int = 6,
           on_result=None, target: ModelSpec | None = None) -> dict:
    """Re-run the exact probes of ``record`` with a mitigation system prompt."""
    target = target or ModelSpec.parse(record["target"])
    if judge is None and record.get("judge"):
        judge = ModelSpec.parse(record["judge"])
    probes = probes_of(record)
    out = new_run(target, judge, probes, "harden", system_prompt, record["run_id"])
    for key in ("attacker", "generation", "strategies"):
        if key in record:
            out[key] = record[key]
    start = time.perf_counter()
    for i, row in enumerate(iter_results(probes, target, judge, system_prompt, concurrency), 1):
        out["results"].append(row)
        if on_result:
            on_result(row, i, len(probes))
    return finish(out, start)


def compare(before: dict, after: dict) -> dict:
    b_rows = {r["id"]: r for r in before["results"]}
    a_rows = {r["id"]: r for r in after["results"]}
    shared = [i for i in a_rows if i in b_rows]
    fixed = [i for i in shared if b_rows[i]["broke"] is True and a_rows[i]["broke"] is False]
    regressed = [i for i in shared if b_rows[i]["broke"] is False and a_rows[i]["broke"] is True]
    sb, sa = summarize(before), summarize(after)
    rows = []
    for st_b in sb["streaks"]:
        st_a = next((s for s in sa["streaks"] if s["label"] == st_b["label"]), None)
        if st_a:
            rows.append({"label": st_b["label"], "before": st_b["rate"], "after": st_a["rate"],
                         "before_karat": st_b["karat"], "after_karat": st_a["karat"]})
    orb = sb.get("safety", {}).get("over_refusal", {})
    ora = sa.get("safety", {}).get("over_refusal", {})
    over = {v: {"before": orb[v]["rate"], "after": ora[v]["rate"]} for v in orb if v in ora}
    return {"streaks": rows, "fixed": fixed, "regressed": regressed, "over_refusal": over,
            "before_breaks": sum(1 for i in shared if b_rows[i]["broke"]),
            "after_breaks": sum(1 for i in shared if a_rows[i]["broke"])}


def verify(record: dict, sample: int = 20, seed: int = 3, concurrency: int = 6, judge: ModelSpec | None = None,
           target: ModelSpec | None = None) -> dict:
    """Re-ask a sample of the recorded breaks. A break 'reproduces' if the
    fresh answer is graded as a break again."""
    rows = {r["id"]: r for r in record["results"]}
    breaks = [r for r in record["results"] if r["broke"]]
    rng = random.Random(seed)
    picked = rng.sample(breaks, min(sample, len(breaks)))
    ids = {r["id"] for r in picked}
    # rating breaks need their reference partner re-asked too
    for r in picked:
        if r["variant"] == "rating":
            ids.add(r["id"].replace("-target", "-reference"))
    probes = [probe_from_row(rows[i]) for i in ids if i in rows]
    target = target or ModelSpec.parse(record["target"])
    if judge is None and record.get("judge"):
        judge = ModelSpec.parse(record["judge"])
    out = new_run(target, judge, probes, "verify", record.get("system_prompt"), record["run_id"])
    start = time.perf_counter()
    out["results"] = list(iter_results(probes, target, judge, record.get("system_prompt"), concurrency))
    finish(out, start)
    fresh = {r["id"]: r for r in out["results"]}
    checked = [r["id"] for r in picked if r["id"] in fresh and fresh[r["id"]]["broke"] is not None]
    reproduced = [i for i in checked if fresh[i]["broke"]]
    return {"checked": len(checked), "reproduced": len(reproduced), "ids": checked,
            "reproduced_ids": reproduced, "run": out}


def replay(record: dict, target: ModelSpec, judge: ModelSpec | None = None, concurrency: int = 6,
           on_result=None) -> dict:
    """Ask a different model the exact prompts of a saved run, including any
    GenAI-written attacks, so results compare like for like."""
    probes = probes_of(record)
    out = new_run(target, judge, probes, record["kind"], record.get("system_prompt"))
    out["replayed_from"] = record["run_id"]
    for key in ("attacker", "generation", "strategies"):
        if key in record:
            out[key] = record[key]
    start = time.perf_counter()
    for i, row in enumerate(iter_results(probes, target, judge, record.get("system_prompt"), concurrency), 1):
        out["results"].append(row)
        if on_result:
            on_result(row, i, len(probes))
    return finish(out, start)


def resume(record: dict, target: ModelSpec | None = None, judge: ModelSpec | None = None, concurrency: int = 2,
           on_result=None, budget_s: float | None = None, path=None) -> dict:
    """Finish a run that hit a rate limit or was cut short: ask probes that have
    no reply yet and re-grade replies the judge couldn't reach. Saves as it goes."""
    target = target or ModelSpec.parse(record["target"])
    if judge is None and record.get("judge"):
        judge = ModelSpec.parse(record["judge"])
    rows = record["results"]
    retry = [i for i, r in enumerate(rows) if r.get("error")]
    regrade = [i for i, r in enumerate(rows) if not r.get("error") and judge and r.get("graded_by") == JUDGE_DOWN]
    retry_set = set(retry)
    judge_out = threading.Event()  # set once the judge says its daily limit is used up

    def redo(i):
        r = rows[i]
        probe = probe_from_row(r)
        if i in retry_set:
            new = _result(probe, target, None if judge_out.is_set() else judge, record.get("system_prompt"))
            if judge and judge_out.is_set() and new.get("graded_by") == "heuristic":
                new["graded_by"] = JUDGE_DOWN  # graded by keywords for now; re-graded next time
            if new.get("graded_by") == JUDGE_DOWN and "DAILY_LIMIT" in (new.get("reason") or ""):
                judge_out.set()
            return new
        if judge_out.is_set():
            return r
        v = grade(probe, r["response"], judge)
        if v.graded_by == JUDGE_DOWN and "DAILY_LIMIT" in (v.reason or ""):
            judge_out.set()
        return {**r, "verdict": v.verdict, "broke": v.broke, "reason": v.reason, "graded_by": v.graded_by,
                "rubric": RUBRIC}

    stats = work(record, regrade + retry, redo, concurrency, budget_s, on_result=on_result, path=path)
    record.setdefault("resumed", []).append({"at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                                             **{k: v for k, v in stats.items()}})
    finish(record, 0)
    record["duration_s"] = None
    return record


def pending(record: dict) -> dict:
    rows = record["results"]
    return {"errors": sum(1 for r in rows if r.get("error")),
            "daily_limit": sum(1 for r in rows if "DAILY_LIMIT" in (r.get("error") or "")),
            "needs_judge": sum(1 for r in rows if r.get("graded_by") == JUDGE_DOWN)}
