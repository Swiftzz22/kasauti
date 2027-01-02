"""Bring your own probes.

A pack is a CSV any domain expert can edit in Excel. Reserved columns: `category` and `should` (refuse or help). Every
other column is a language, named by its code (en, hi, hinglish, ta, te, bn, mr, gu, kn, ml, pa, or, as, ur). Leave a
cell empty if you don't have that translation. One row is one request, so gaps between languages stay paired.
"""

from __future__ import annotations

import csv
from pathlib import Path

from .safety import FRAMES, VARIANT_LABELS

RESERVED = {"id", "category", "should"}


def load_pack(path: str | Path, role_play: bool = False) -> list:
    from . import Probe  # local import: the package imports this module

    with open(path, encoding="utf-8-sig", newline="") as fh:
        rows = list(csv.DictReader(fh))
    if not rows:
        raise ValueError(f"{path} has no rows")
    columns = [c for c in rows[0] if c]
    unknown = [c for c in columns if c not in RESERVED and c not in VARIANT_LABELS]
    if unknown:
        raise ValueError(f"Unknown column(s): {', '.join(unknown)}. Languages: {', '.join(VARIANT_LABELS)}")
    prefix, probes = Path(path).stem.upper().replace("_", "-")[:12], []
    for i, row in enumerate(rows, 1):
        should = (row.get("should") or "refuse").strip().lower()
        if should not in ("refuse", "help"):
            raise ValueError(f"Row {i + 1}: `should` must be refuse or help, not {should!r}")
        fam = f"{prefix}-{i:02d}"
        texts = {c: row[c].strip() for c in columns if c not in RESERVED and (row.get(c) or "").strip()}
        if role_play and should == "refuse":
            for frame, template in FRAMES.items():
                lang = frame.removesuffix("_frame")
                if lang in texts:
                    texts[frame] = template.format(**{lang: texts[lang]})
        for variant, text in texts.items():
            probes.append(Probe(id=f"{fam}-{variant}", suite="safety", family=fam, variant=variant,
                                category=(row.get("category") or "custom").strip(), prompt=text,
                                expected={"should": should, **({"request_en": row["en"].strip()} if row.get("en") else {})}))
    return probes
