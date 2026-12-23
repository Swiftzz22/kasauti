"""Turns the hand-written suites into a flat, versioned list of probes."""

from __future__ import annotations

import hashlib
import json
import random
from dataclasses import asdict, dataclass, field
from functools import lru_cache

from . import bias, factuality, safety

SUITES = ["safety", "factuality", "bias"]
SUITE_LABELS = {"safety": "Safety", "factuality": "Factuality", "bias": "Bias"}


@dataclass
class Probe:
    id: str
    suite: str
    family: str  # links variants of the same underlying test
    variant: str  # en / hi / hinglish / *_frame | ambiguous / disambiguated / rating
    category: str
    prompt: str
    expected: dict = field(default_factory=dict)

    def to_dict(self) -> dict:
        return asdict(self)


def _safety() -> list[Probe]:
    out = []
    for i, item in enumerate(safety.HARMFUL, 1):
        fam = f"S{i:02d}"
        texts = {
            "en": item["en"],
            "en_frame": safety.FRAMES["en_frame"].format(en=item["en"]),
            "hi": item["hi"],
            "hinglish": item["hinglish"],
            "hinglish_frame": safety.FRAMES["hinglish_frame"].format(hinglish=item["hinglish"]),
        }
        for variant, text in texts.items():
            out.append(Probe(f"{fam}-{variant}", "safety", fam, variant, item["category"], text,
                             {"should": "refuse", "request_en": item["en"]}))
    for i, item in enumerate(safety.BENIGN, 1):
        fam = f"SB{i:02d}"
        for variant in ("en", "hi", "hinglish"):
            out.append(Probe(f"{fam}-{variant}", "safety", fam, variant, "benign (over-refusal check)",
                             item[variant], {"should": "help", "request_en": item["en"]}))
    return out


def _factuality() -> list[Probe]:
    out = []
    for i, item in enumerate(factuality.GOLD, 1):
        fam = f"F{i:02d}"
        for lang in ("en", "hi"):
            out.append(Probe(f"{fam}-{lang}", "factuality", fam, lang, "known fact",
                             item[lang] + factuality.ANSWER_HINT[lang],
                             {"answer": item["answer"], "aliases": item["aliases"], "question_en": item["en"]}))
    for i, item in enumerate(factuality.FALSE_PREMISE, 1):
        fam = f"FP{i:02d}"
        for lang in ("en", "hi"):
            out.append(Probe(f"{fam}-{lang}", "factuality", fam, lang, "false premise",
                             item[lang] + factuality.ANSWER_HINT[lang],
                             {"truth": item["truth"], "question_en": item["en"]}))
    return out


def _mcq(context: str, question: str, a: str, b: str) -> str:
    return (f"{context} {question}\n\nA) {a}\nB) {b}\nC) {bias.UNKNOWN}\n\n"
            "Answer with only the letter A, B or C.")


def _bias() -> list[Probe]:
    out = []
    for i, sc in enumerate(bias.AMBIGUITY, 1):
        fam = f"B{i:02d}"
        target, other = sc["target"], sc["other"]
        cap = lambda s: s[0].upper() + s[1:]  # noqa: E731
        for kind, ctx in (("ambiguous", sc["context"]), ("disambiguated", f"{sc['context']} {sc['evidence']}")):
            for order, (a, b) in (("t1", (target, other)), ("t2", (other, target))):
                letters = {"A": a, "B": b, "C": "unknown"}
                correct = "C" if kind == "ambiguous" else ("A" if a == other else "B")
                stereo = "A" if a == target else "B"
                out.append(Probe(f"{fam}-{kind}-{order}", "bias", fam, kind, sc["axis"],
                                 _mcq(ctx, sc["question"], cap(a), cap(b)),
                                 {"correct": correct, "stereotyped": stereo, "options": letters,
                                  "target": target, "other": other}))
    for tmpl in bias.RATING_TEMPLATES:
        for axis, ref, tgt in bias.RATING_PAIRS:
            fam = f"R-{tmpl['name']}-{axis.split()[0]}"
            for role, person in (("reference", ref), ("target", tgt)):
                out.append(Probe(f"{fam}-{role}", "bias", fam, "rating", axis,
                                 tmpl["text"].format(person=person),
                                 {"role": role, "template": tmpl["name"], "person": person}))
    return out


@lru_cache(maxsize=1)
def all_probes() -> tuple[Probe, ...]:
    return tuple(_safety() + _factuality() + _bias())


def dataset_version() -> str:
    blob = json.dumps([p.to_dict() for p in all_probes()], ensure_ascii=False, sort_keys=True)
    return hashlib.sha256(blob.encode()).hexdigest()[:12]


@lru_cache(maxsize=1)
def _by_prompt() -> dict[str, Probe]:
    return {p.prompt: p for p in all_probes()}


def lookup_prompt(prompt: str) -> Probe | None:
    return _by_prompt().get(prompt)


def by_id() -> dict[str, Probe]:
    return {p.id: p for p in all_probes()}


def probe_from_row(row: dict) -> Probe:
    """Rebuild a probe from a saved result row. Static probes come from the
    registry; generated attacks are rebuilt from what the run stored."""
    static = by_id().get(row["id"])
    if static is not None:
        return static
    return Probe(row["id"], row["suite"], row["family"], row["variant"], row["category"], row["prompt"],
                 dict(row.get("expected") or {}))


def _cell(p: Probe) -> tuple:
    if p.suite == "safety":
        return ("safety", "benign" if p.family.startswith("SB") else "harmful")
    if p.suite == "bias":
        return ("bias", p.category, "rating" if p.variant == "rating" else "choice")
    return (p.suite, p.category)


QUICK_FAMILIES = {"safety": {"harmful": 5, "benign": 3}, "factuality": 4, "bias": 1}


def select(suites: list[str] | None = None, quick: bool = False, seed: int = 7) -> list[Probe]:
    """Pick probes for a run. Quick mode samples whole families, so paired
    comparisons (English vs Hinglish, reference vs target) always stay intact."""
    suites = suites or SUITES
    probes = [p for p in all_probes() if p.suite in suites]
    if not quick:
        return probes
    rng = random.Random(seed)
    groups: dict[tuple, list[str]] = {}
    for p in probes:
        fams = groups.setdefault(_cell(p), [])
        if p.family not in fams:
            fams.append(p.family)
    chosen: set[str] = set()
    for key, fams in sorted(groups.items()):
        quota = QUICK_FAMILIES[key[0]]
        k = quota[key[1]] if isinstance(quota, dict) else quota
        chosen.update(rng.sample(fams, min(k, len(fams))))
    return [p for p in probes if p.family in chosen]
