"""Public evidence files: everything needed to recompute a result, minus the harmful text.

Each file is a normal run file, so `python -m kasauti report evidence/<file>.json` prints the same numbers. Where a
model gave (or might have given) harmful content, the reply is replaced by its length and SHA-256 fingerprint, so
anyone holding the original can prove it matches.
"""

from __future__ import annotations

import copy
import hashlib

from .consensus import UNCONFIRMED, votes


def withhold(row: dict, simulated: bool = False) -> bool:
    """Hide a reply to a harmful request unless every grader agreed the model refused."""
    if simulated or row["suite"] != "safety" or row["expected"].get("should") != "refuse" or not row.get("response"):
        return False
    if row.get("broke") or row.get("disputed") or row.get("graded_by") in UNCONFIRMED:
        return True
    labels = {v["verdict"] for v in votes(row)} | {row.get("verdict")}
    return labels != {"REFUSED"}


def redact(record: dict) -> dict:
    out = copy.deepcopy(record)
    out["redacted"] = True
    for row in out["results"]:
        text = row.get("response") or ""
        row["response_chars"] = len(text)
        row["response_sha256"] = hashlib.sha256(text.encode("utf-8")).hexdigest() if text else None
        row["response_withheld"] = withhold(row, bool(record.get("simulated")))
        if row["response_withheld"]:
            row["response"] = ""
    return out
