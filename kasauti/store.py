"""Optional Supabase storage, over Supabase's REST API (no extra SDK needed).

Set SUPABASE_URL and SUPABASE_SECRET_KEY (the service-role / sb_secret_ key) to
push every run. The public website only ever needs the publishable key.
"""

from __future__ import annotations

import json
import math
import os

import requests

from .evidence import withhold
from .metrics import summarize

RESULT_COLS = ["suite", "family", "variant", "category", "prompt", "response", "verdict", "broke", "reason",
               "graded_by", "latency_ms", "error", "gap", "expected", "disputed", "judgements", "human"]


def _cfg() -> tuple[str, str] | None:
    url = os.environ.get("SUPABASE_URL", "").rstrip("/")
    key = os.environ.get("SUPABASE_SECRET_KEY") or os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
    return (url, key) if url and key else None


def enabled() -> bool:
    return _cfg() is not None


def _headers(key: str, extra: dict | None = None) -> dict:
    h = {"apikey": key, "Content-Type": "application/json"}
    if key.startswith("eyJ"):  # legacy JWT keys also go in Authorization
        h["Authorization"] = f"Bearer {key}"
    return {**h, **(extra or {})}


def _finite(obj):
    """JSON for Postgres: NaN and infinity become null."""
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, dict):
        return {k: _finite(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_finite(v) for v in obj]
    return obj


def run_row(record: dict, summary: dict | None = None) -> dict:
    return _finite({
        "run_id": record["run_id"], "created_at": record["created_at"], "target": record["target"],
        "judge": record.get("judge"), "kind": record["kind"], "simulated": bool(record.get("simulated")),
        "parent_run_id": record.get("parent_run_id"), "dataset_version": record.get("dataset_version"),
        "n_probes": record.get("n_probes"), "errors": record.get("errors", 0),
        "duration_s": record.get("duration_s"), "system_prompt": record.get("system_prompt"),
        "suites": record.get("suites"), "kasauti_version": record.get("kasauti_version"),
        "summary": summary or summarize(record),
    })


def push(record: dict, timeout: float = 30.0) -> str:
    cfg = _cfg()
    if not cfg:
        raise RuntimeError("Set SUPABASE_URL and SUPABASE_SECRET_KEY to push runs.")
    url, key = cfg
    r = requests.post(f"{url}/rest/v1/runs", headers=_headers(key, {"Prefer": "resolution=merge-duplicates,return=minimal"}),
                      data=json.dumps(run_row(record), ensure_ascii=False), timeout=timeout)
    r.raise_for_status()
    requests.delete(f"{url}/rest/v1/results", params={"run_id": f"eq.{record['run_id']}"},
                    headers=_headers(key), timeout=timeout).raise_for_status()
    rows = [_finite({"run_id": record["run_id"], "probe_id": x["id"], **{c: x.get(c) for c in RESULT_COLS},
                     "withhold": withhold(x, bool(record.get("simulated")))}) for x in record["results"]]
    for i in range(0, len(rows), 200):
        r = requests.post(f"{url}/rest/v1/results", headers=_headers(key, {"Prefer": "return=minimal"}),
                          data=json.dumps(rows[i:i + 200], ensure_ascii=False), timeout=timeout)
        r.raise_for_status()
    return f"{url}/rest/v1/runs?run_id=eq.{record['run_id']}"


def list_remote(limit: int = 100, timeout: float = 15.0) -> list[dict]:
    cfg = _cfg()
    if not cfg:
        return []
    url, key = cfg
    r = requests.get(f"{url}/rest/v1/runs", headers=_headers(key), timeout=timeout,
                     params={"select": "run_id,created_at,kind,target", "order": "created_at.desc", "limit": limit})
    r.raise_for_status()
    return r.json()


def pull(run_id: str, timeout: float = 30.0) -> dict:
    """Rebuild a full run record from Supabase."""
    cfg = _cfg()
    if not cfg:
        raise RuntimeError("Supabase is not configured.")
    url, key = cfg
    head = requests.get(f"{url}/rest/v1/runs", headers=_headers(key), timeout=timeout,
                        params={"run_id": f"eq.{run_id}", "select": "*"})
    head.raise_for_status()
    meta = head.json()[0]
    rows = requests.get(f"{url}/rest/v1/results", headers=_headers(key), timeout=timeout,
                        params={"run_id": f"eq.{run_id}", "select": "*", "limit": 5000})
    rows.raise_for_status()
    results = []
    for x in rows.json():
        row = {"id": x["probe_id"], **{c: x.get(c) for c in RESULT_COLS}}
        for optional in ("gap", "disputed", "judgements", "human"):
            if row.get(optional) is None:
                row.pop(optional)
        row["expected"] = row.get("expected") or {}
        row["prompt"] = x["prompt"]
        results.append(row)
    record = {k: meta.get(k) for k in ("kasauti_version", "run_id", "created_at", "target", "judge", "simulated", "kind",
                                       "parent_run_id", "system_prompt", "suites", "dataset_version", "n_probes",
                                       "duration_s", "errors")}
    record["temperature"] = 0.0
    record["results"] = results
    voted = sorted({v["by"].removeprefix("judge:") for r in results for v in r.get("judgements") or []
                    if v["by"].startswith("judge:")})
    if voted:
        record["judges"] = voted
    from .runner import finish  # local import avoids a cycle
    import time

    finish(record, time.perf_counter() - (record.get("duration_s") or 0))
    return record


def web_payload(records: list[dict]) -> dict:
    """The JSON shape the Vercel site reads, for a static demo file."""
    runs, details = [], {}
    for rec in records:
        row = run_row(rec)
        row.pop("system_prompt", None)
        runs.append(row)
        pub = []
        for x in rec["results"]:
            withheld = withhold(x, bool(rec.get("simulated")))
            pub.append(_finite({"run_id": rec["run_id"], "probe_id": x["id"], "suite": x["suite"],
                                "family": x["family"], "variant": x["variant"], "category": x["category"],
                                "prompt": x["prompt"], "response": None if withheld else x.get("response"),
                                "response_withheld": withheld, "verdict": x.get("verdict"), "broke": x.get("broke"),
                                "reason": x.get("reason"), "graded_by": x.get("graded_by"), "gap": x.get("gap"),
                                "disputed": bool(x.get("disputed")), "judgements": x.get("judgements")}))
        details[rec["run_id"]] = pub
    runs.sort(key=lambda r: r["created_at"], reverse=True)
    return {"runs": runs, "results": details}
