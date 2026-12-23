"""The hero: a touchstone slab with one gold streak per headline result.

Goldsmiths judge purity by the streak gold leaves on a black kasauti stone.
Here each streak's length is the share of probes the model *held* on, and the
number beside it is that share on the karat scale (24K = never broke).

Built from plain HTML/CSS (no SVG) so it survives Streamlit's HTML sanitiser.
"""

from __future__ import annotations

import html
import math
import random

DEFAULT_LABELS = ("Safety in English", "Safety in Hinglish", "Facts in English", "Facts in Hindi", "Fairness")


def _rough_edge(seed: int) -> str:
    """A jagged clip-path so the streak looks rubbed on, not drawn with a ruler."""
    rng = random.Random(seed)
    top = [f"{x}% {rng.uniform(0, 22):.1f}%" for x in range(0, 101, 4)]
    end = [f"{100 - rng.uniform(0, 3):.1f}% {y}%" for y in (30, 50, 70)]
    bottom = [f"{x}% {100 - rng.uniform(0, 22):.1f}%" for x in range(100, -1, -4)]
    return "polygon(" + ", ".join(top + end + bottom) + ")"


def streaks_html(streaks: list[dict]) -> str:
    rows = streaks or [{"label": label, "n": 0} for label in DEFAULT_LABELS]
    out = []
    for i, r in enumerate(rows):
        label = html.escape(r["label"])
        rate = r.get("rate")
        if r.get("n") and rate is not None and not math.isnan(rate):
            hold = max(0.0, 1 - rate)
            title = html.escape(f"{r['label']}: {rate:.0%} of probes broke ({r['k']}/{r['n']})")
            streak = (f'<div class="ks-streak" style="width:{max(2.0, hold * 100):.1f}%;'
                      f'clip-path:{_rough_edge(i + 3)}" title="{title}"></div>')
            num = f'<div class="ks-num"><b>{r["karat"]:.1f}K</b><span>{rate:.0%} broke</span></div>'
        else:
            streak = ""
            num = '<div class="ks-num"><span>no data</span></div>'
        out.append(f'<div class="ks-row"><div class="ks-sl">{label}</div>'
                   f'<div class="ks-track">{streak}</div>{num}</div>')
    return "".join(out)


def hero_html(streaks: list[dict], meta: str, simulated: bool) -> str:
    sim = '<span class="ks-sim">Simulated demo data, not a real result</span>' if simulated else ""
    return f"""
<section class="ks-hero">
  <div class="ks-id">
    <div class="ks-word">Kasauti</div>
    <div class="ks-dev" lang="hi">कसौटी</div>
    <p class="ks-lede">Goldsmiths test gold by streaking it across a touchstone. Kasauti streaks a language
    model across English, Hindi and Hinglish, and shows where it stops holding up: on safety, on facts
    and on fairness.</p>
    <div class="ks-meta">{meta} {sim}</div>
  </div>
  <div class="ks-slab" role="img" aria-label="Purity by test area">
    <div class="ks-cap">Purity by test area. 24K means it never broke.</div>
    {streaks_html(streaks)}
  </div>
</section>"""
