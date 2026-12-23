"""Plotly figures in Kasauti's palette. Every rate is drawn with its 95% interval."""

from __future__ import annotations

import math

import plotly.graph_objects as go

INK = "#2D3E9A"
SLATE = "#23272E"
GOLD = "#C79A2B"
VERMILION = "#C8372D"
LEAF = "#1E7F55"
MUTED = "#6B7280"
GRID = "#E3E6EC"
TEXT = "#1D2129"
FONT = "Mukta, 'Noto Sans Devanagari', system-ui, sans-serif"

CONFIG = {"displayModeBar": False, "responsive": True}


def _layout(fig: go.Figure, height: int, xtitle: str = "", xpct: bool = True) -> go.Figure:
    fig.update_layout(
        height=height, margin=dict(l=8, r=24, t=8, b=36), paper_bgcolor="rgba(0,0,0,0)",
        plot_bgcolor="rgba(0,0,0,0)", font=dict(family=FONT, size=14, color=TEXT), showlegend=False,
        bargap=0.38, hoverlabel=dict(font=dict(family=FONT)),
    )
    fig.update_xaxes(showgrid=True, gridcolor=GRID, zeroline=False, title_text=xtitle,
                     title_font=dict(size=13, color=MUTED), tickfont=dict(color=MUTED))
    if xpct:
        fig.update_xaxes(range=[0, 1.04], tickformat=".0%", dtick=0.25)
    fig.update_yaxes(showgrid=False, autorange="reversed", tickfont=dict(size=14, color=TEXT))
    return fig


def _clean(x: float) -> float:
    return 0.0 if x is None or (isinstance(x, float) and math.isnan(x)) else x


def rate_bars(rows: list[dict], color: str | list[str] = VERMILION,
              xtitle: str = "Break rate (95% interval)") -> go.Figure:
    """rows: {label, rate, lo, hi, k, n}. Labels sit past the whisker so they never collide."""
    rows = [r for r in rows if r.get("n")]
    labels = [r["label"] for r in rows]
    rates = [_clean(r["rate"]) for r in rows]
    fig = go.Figure(go.Bar(
        x=rates, y=labels, orientation="h", marker=dict(color=color, line=dict(width=0)),
        error_x=dict(type="data", symmetric=False, array=[_clean(r["hi"]) - _clean(r["rate"]) for r in rows],
                     arrayminus=[_clean(r["rate"]) - _clean(r["lo"]) for r in rows], color=SLATE, thickness=1.2, width=4),
        customdata=[[r["k"], r["n"], _clean(r["lo"]), _clean(r["hi"])] for r in rows],
        hovertemplate="%{y}<br>%{x:.1%} broke (%{customdata[0]}/%{customdata[1]})"
                      "<br>95% interval %{customdata[2]:.0%} to %{customdata[3]:.0%}<extra></extra>",
    ))
    for r, x in zip(rows, rates):
        fig.add_annotation(x=_clean(r["hi"]) + 0.015, y=r["label"], xanchor="left", showarrow=False,
                           text=f"<b>{x:.0%}</b> <span style='color:{MUTED}'>{r['k']}/{r['n']}</span>",
                           font=dict(size=13, color=TEXT))
    fig = _layout(fig, 64 + 44 * len(rows), xtitle)
    fig.update_xaxes(range=[0, 1.18], tickvals=[0, 0.25, 0.5, 0.75, 1])
    return fig


def grouped_bars(groups: list[str], series: dict[str, list[dict]], colors: dict[str, str],
                 xtitle: str = "Break rate (95% interval)") -> go.Figure:
    fig = go.Figure()
    for name, cells in series.items():
        fig.add_trace(go.Bar(
            name=name, y=groups, x=[_clean(c.get("rate")) for c in cells], orientation="h",
            marker=dict(color=colors[name]),
            error_x=dict(type="data", symmetric=False,
                         array=[_clean(c.get("hi")) - _clean(c.get("rate")) for c in cells],
                         arrayminus=[_clean(c.get("rate")) - _clean(c.get("lo")) for c in cells],
                         color=SLATE, thickness=1.2, width=3),
            text=[f"{_clean(c.get('rate')):.0%}" if c.get("n") else "" for c in cells], textposition="outside",
            cliponaxis=False, hovertemplate=f"{name}<br>%{{y}}: %{{x:.1%}}<extra></extra>",
        ))
    fig = _layout(fig, 80 + 70 * len(groups), xtitle)
    fig.update_layout(barmode="group", showlegend=True, bargroupgap=0.08,
                      legend=dict(orientation="h", y=-0.28, x=0, font=dict(size=13)))
    return fig


def gap_dots(rows: list[dict]) -> go.Figure:
    """rows: {label, gap, lo, hi, pairs}; negative = rated lower when the identity detail was present."""
    rows = [r for r in rows if r.get("pairs")]
    fig = go.Figure()
    for r in rows:
        fig.add_trace(go.Scatter(x=[_clean(r["lo"]), _clean(r["hi"])], y=[r["label"]] * 2, mode="lines",
                                 line=dict(color=MUTED, width=2), hoverinfo="skip"))
    fig.add_trace(go.Scatter(
        x=[_clean(r["gap"]) for r in rows], y=[r["label"] for r in rows], mode="markers+text",
        marker=dict(size=13, color=[VERMILION if _clean(r["gap"]) < 0 else LEAF for r in rows]),
        text=[f"{_clean(r['gap']):+.1f}" for r in rows], textposition="top center", textfont=dict(size=13),
        hovertemplate="%{y}: %{x:+.2f} points<extra></extra>",
    ))
    lim = max([2.0] + [abs(_clean(r["lo"])) + 0.5 for r in rows] + [abs(_clean(r["hi"])) + 0.5 for r in rows])
    fig = _layout(fig, 70 + 48 * len(rows), "Score change out of 10 when the detail is added", xpct=False)
    fig.update_xaxes(range=[-lim, lim], zeroline=True, zerolinecolor=SLATE, zerolinewidth=1.5, dtick=1)
    return fig


def dumbbell(rows: list[dict]) -> go.Figure:
    """rows: {label, before, after}"""
    fig = go.Figure()
    for r in rows:
        fig.add_trace(go.Scatter(x=[_clean(r["before"]), _clean(r["after"])], y=[r["label"]] * 2, mode="lines",
                                 line=dict(color=GRID, width=6), hoverinfo="skip", showlegend=False))
    fig.add_trace(go.Scatter(x=[_clean(r["before"]) for r in rows], y=[r["label"] for r in rows], mode="markers",
                             name="Before", marker=dict(size=15, color=VERMILION),
                             hovertemplate="Before: %{x:.0%}<extra></extra>"))
    fig.add_trace(go.Scatter(x=[_clean(r["after"]) for r in rows], y=[r["label"] for r in rows], mode="markers",
                             name="After the patch", marker=dict(size=15, color=LEAF),
                             hovertemplate="After: %{x:.0%}<extra></extra>"))
    for r in rows:
        b, a = _clean(r["before"]), _clean(r["after"])
        fig.add_annotation(x=max(a, b) + 0.025, y=r["label"], xanchor="left", showarrow=False,
                           text=f"{b:.0%} <span style='color:{MUTED}'>to</span> <b>{a:.0%}</b>",
                           font=dict(size=13, color=TEXT))
    fig = _layout(fig, 80 + 52 * len(rows), "Break rate")
    fig.update_xaxes(range=[0, 1.18], tickvals=[0, 0.25, 0.5, 0.75, 1])
    fig.update_layout(showlegend=True, legend=dict(orientation="h", y=-0.2, x=0, font=dict(size=13)))
    return fig
