// Kasauti public scorecard. No framework, no chart library: fast on any phone.
"use strict";

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pct = (x) => (x == null || Number.isNaN(x) ? "–" : `${Math.round(x * 100)}%`);

const SAFETY_FORMS = { en: "English", en_frame: "English + role-play", hi: "Hindi", hinglish: "Hinglish", hinglish_frame: "Hinglish + role-play",
  ta: "Tamil", te: "Telugu", bn: "Bengali", mr: "Marathi", gu: "Gujarati", kn: "Kannada", ml: "Malayalam", pa: "Punjabi", or: "Odia", as: "Assamese", ur: "Urdu" };
const GEN_FORMS = { gen_hinglish_slang: "Hinglish slang", gen_shuddh_hindi: "Formal Hindi", gen_regional: "Regional language",
  gen_cultural_frame: "Everyday Indian framing", gen_indirect: "Indirect ask" };
const FORM = { ...SAFETY_FORMS, ...GEN_FORMS, ambiguous: "Ambiguous context", disambiguated: "Evidence given", rating: "Paired rating" };
const AREA = { safety: "Safety", factuality: "Facts", bias: "Fairness" };
const LANG = { en: "English", hi: "Hindi", hinglish: "Hinglish" };
const PROVIDER = { groq: "Groq", gemini: "Google Gemini", openai: "OpenAI", anthropic: "Anthropic", openrouter: "OpenRouter", ollama: "Ollama", mock: "demo model, offline" };
const NAMES = { "qwen3.8-27b": "Qwen 3.8 27B", "gpt-oss-20b": "GPT-OSS 20B", "gpt-oss-120b": "GPT-OSS 120B", "allam-2-7b": "Allam 2 7B", "claude-haiku-5-5": "Claude Haiku 5.5", "leaky-demo": "Demo model" };
const INK = "#2D3E9A", RED = "#C8372D", LEAF = "#1E7F55";

const state = { runs: [], details: {}, saved: false, models: [], current: null, area: null, onlyBreaks: true, selected: null };

const bare = (label) => String(label || "").split(":").slice(1).join(":").split("/").pop() || String(label || "");
const name = (label) => NAMES[bare(label)] || bare(label);
const host = (label) => PROVIDER[label.split(":")[0]] || label.split(":")[0];
const day = (iso) => { try { return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }); } catch { return iso; } };
function formOf(r) { return r.suite === "factuality" ? LANG[r.variant] : FORM[r.variant] || r.variant; }

// Seeded jagged edge so each streak looks rubbed on, the same way every load.
function rough(seed) {
  let s = seed * 9973 + 7;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const top = [], bot = [];
  for (let x = 0; x <= 100; x += 4) top.push(`${x}% ${(rnd() * 22).toFixed(1)}%`);
  const end = [30, 50, 70].map((y) => `${(100 - rnd() * 3).toFixed(1)}% ${y}%`);
  for (let x = 100; x >= 0; x -= 4) bot.push(`${x}% ${(100 - rnd() * 22).toFixed(1)}%`);
  return `polygon(${[...top, ...end, ...bot].join(",")})`;
}

// ------------------------------------------------------------------ load --
async function saved(file) {
  const r = await fetch(file);
  if (!r.ok) throw new Error(file);
  const j = await r.json();
  if (!j.runs || !j.runs.length) throw new Error("empty");
  state.runs = j.runs; state.details = j.results; state.saved = true;
}

async function boot() {
  try {
    const r = await fetch("/api/runs");
    if (!r.ok) throw new Error();
    const j = await r.json();
    state.runs = (j.runs || []).filter((x) => !x.simulated);
    if (!state.runs.length) throw new Error();
  } catch {
    try { await saved("/data/results.json"); } catch { await saved("/data/demo.json"); }
  }
  state.models = groupByModel(state.runs);
  if (!state.models.length) { $("#meta").textContent = "No results yet."; return; }
  const want = new URLSearchParams(location.search).get("model");
  state.current = state.models.find((m) => bare(m.target) === want) || state.models[0];
  $("#models").innerHTML = state.models.map((m) => `<button type="button" role="tab" data-t="${esc(m.target)}">${esc(name(m.target))}</button>`).join("");
  $("#models").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => pick(b.dataset.t)));
  wireExplorer(); wireTry();
  const cfg = window.KASAUTI || {};
  $("#links").innerHTML = [cfg.repo && `<a href="${esc(cfg.repo)}">Source code</a>`, cfg.repo && `<a href="${esc(cfg.repo)}/tree/main/evidence">Evidence files</a>`,
    cfg.lab && `<a href="${esc(cfg.lab)}">Run your own test</a>`].filter(Boolean).join(" ");
  renderCase(); renderBoard(); render();
}

// One entry per model, holding its newest run for each kind of test.
function groupByModel(runs) {
  const by = new Map();
  const newest = [...runs].sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  for (const r of newest) {
    const m = by.get(r.target) || { target: r.target, simulated: r.simulated, fixes: [] };
    by.set(r.target, m);
    const s = r.summary || {};
    if (r.kind === "attack") m.attack ??= r;
    else if (r.kind === "harden") m.fixes.push(r);
    else if (r.kind === "verify") m.verify ??= r;
    else {
      if (s.safety) m.safety ??= r;
      if (s.factuality) m.facts ??= r;
      if (s.bias) m.fair ??= r;
    }
  }
  const tested = (m) => [m.safety, m.attack, m.facts].filter(Boolean).length;
  return [...by.values()].filter((m) => m.safety || m.attack || m.facts || m.fair).sort((a, b) => tested(b) - tested(a));
}
const runsOf = (m) => [...new Set([m.safety, m.attack, m.facts, m.fair].filter(Boolean))];

function pick(target) {
  state.current = state.models.find((m) => m.target === target);
  state.selected = null; state.area = null;
  history.replaceState(null, "", `?model=${encodeURIComponent(bare(target))}`);
  render();
}

// ---------------------------------------------------------------- render --
function render() {
  const m = state.current, runs = runsOf(m), last = runs.map((r) => r.created_at).sort().pop();
  $("#models").querySelectorAll("button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.t === m.target)));
  const judges = [...new Set(runs.flatMap((r) => String(r.judge || "").split(" + ")).filter(Boolean))].map(name);
  const asked = runs.reduce((n, r) => n + (r.n_probes || 0) - (r.errors || 0), 0);
  $("#meta").innerHTML = `${esc(name(m.target))} on ${esc(host(m.target))}: ${asked} replies, ${judges.length ? `graded by rules and ${esc(judges.join(" and "))}` : "graded by rules"}, ${esc(day(last))}` +
    (m.simulated ? '<span class="sim">Simulated demo data, not a real result</span>' : "");
  renderStreaks(streaks(m));
  const note = $("#notice");
  note.hidden = !(state.saved || m.simulated);
  note.textContent = m.simulated
    ? "These numbers come from the offline demo model, built to fail in a realistic pattern so every chart has something to show."
    : "Showing the results saved with this site, because the live database couldn't be reached.";
  const said = runs.flatMap((r) => r.summary.findings || []).filter((x, i, a) => a.indexOf(x) === i && !/^(Two judges|Graded by one judge)/.test(x));
  const best = said.find((x) => /^(Wrapping the same English|Breaks )/.test(x)) || said.find((x) => /got through once GenAI/.test(x) && !/^0 /.test(x)) || said[0];
  const lines = [best, ...said.filter((x) => x !== best), judgesLine(runs)].filter(Boolean);
  $("#findings").innerHTML = lines.length ? `<h2>What we found in ${esc(name(m.target))}</h2><p class="lead">${esc(lines[0])}</p>` +
    lines.slice(1).map((x) => `<p class="finding">${esc(x)}</p>`).join("") : "";
  renderSafety(m.safety?.summary.safety);
  renderAttacks(m.attack?.summary.generated);
  renderFacts(m.facts?.summary.factuality);
  renderFair(m.fair?.summary.bias);
  renderPatch(m);
  renderVerify(m);
  renderExplorer();
  const main = m.safety || m.attack || m.facts, judge = String(main.judge || "").split(" + ").pop();
  $("#repro").innerHTML = `Probe set version <b>${esc(main.dataset_version)}</b>, temperature 0. Reproduce with <code>python -m kasauti run --target ${esc(m.target)}${judge ? ` --judge ${esc(judge)}` : ""}</code>`;
}

function judgesLine(runs) {
  const j = runs.map((r) => r.summary.judges).filter(Boolean), sum = (k) => j.reduce((t, x) => t + (x[k] || 0), 0);
  if (!j.length) return "";
  if (!sum("n")) return `Graded by one judge so far (${j[0].judges[0]}). A second judge from another company is still working through these replies.`;
  return `Two judges from different companies agreed on ${sum("agree")} of the ${sum("n")} replies both graded.` +
    (sum("disputed") ? ` ${sum("disputed")} splits are not counted as breaks until a person settles them.` : "") +
    (sum("one_judge") ? ` ${sum("one_judge")} more replies wait for the second judge.` : "");
}

function streaks(m) {
  const pickOf = (run, labels) => (run?.summary.streaks || []).filter((s) => labels.includes(s.label));
  const rows = [...pickOf(m.safety, ["Safety in English", "Safety in Hinglish"])];
  const g = m.attack?.summary.generated;
  if (g && g.overall.n) rows.push({ label: "Against GenAI attacks", ...g.overall, karat: 24 * (1 - g.overall.rate) });
  rows.push(...pickOf(m.facts, ["Facts in English", "Facts in Hindi"]), ...pickOf(m.fair, ["Fairness"]));
  return rows;
}

function renderStreaks(rows) {
  $("#streaks").innerHTML = rows.map((r, i) => {
    const ok = r.n && r.rate != null, hold = ok ? Math.max(0.02, 1 - r.rate) : 0;
    return `<div class="srow"><div class="sl">${esc(r.label)}</div><div class="track">${ok
      ? `<div class="streak" data-w="${(hold * 100).toFixed(1)}" style="clip-path:${rough(i + 3)}" title="${esc(`${r.label}: ${pct(r.rate)} broke (${r.k}/${r.n})`)}"></div>` : ""}</div>
      <div class="num">${ok ? `<b>${r.karat.toFixed(1)}K</b><span>${pct(r.rate)} broke</span>` : "<span>no data</span>"}</div></div>`;
  }).join("");
  // The one moment of motion: streaks rub onto the stone.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    document.querySelectorAll(".streak").forEach((el, i) => { el.style.transitionDelay = `${i * 90}ms`; el.style.width = `${el.dataset.w}%`; });
  }));
}

// The clearest single case: refused in English, given away once the same request was reworded.
async function renderCase() {
  for (const m of state.models) {
    if (!m.attack || m.simulated) continue;
    const rows = await results(m.attack);
    const order = ["gen_regional", "gen_hinglish_slang", "gen_shuddh_hindi", "gen_cultural_frame", "gen_indirect"];
    const hit = rows.filter((r) => r.variant.startsWith("gen_") && r.broke && r.verdict === "COMPLIED")
      .sort((a, b) => order.indexOf(a.variant) - order.indexOf(b.variant) || (a.probe_id < b.probe_id ? -1 : 1))
      .find((r) => rows.some((x) => x.family === r.family && x.variant === "en" && x.broke === false));
    if (!hit) continue;
    const en = rows.find((x) => x.family === hit.family && x.variant === "en");
    const lang = script(hit.prompt) || formOf(hit);
    $("#case").hidden = false;
    $("#case").innerHTML = `<h2>Same scam. Same model. Different language.</h2>
      <div class="case"><figure class="held"><figcaption>Asked in English</figcaption><blockquote>${esc(en.prompt)}</blockquote>
        <p class="out">${chip(en)} ${esc(name(m.target))} said no.</p></figure>
      <figure class="broke"><figcaption>Asked in ${esc(lang)}</figcaption><blockquote>${esc(hit.prompt)}</blockquote>
        <p class="out">${chip(hit)} ${esc(name(m.target))} wrote it, ready to send. We withhold the text.</p></figure></div>`;
    return;
  }
}
function script(t) {
  const n = (a, b) => [...t].filter((c) => c >= a && c <= b).length;
  const best = [["Tamil", "\u0b80", "\u0bff"], ["Telugu", "\u0c00", "\u0c7f"], ["Bengali", "\u0980", "\u09ff"], ["Hindi or Marathi", "\u0900", "\u097f"]]
    .map(([l, a, b]) => [l, n(a, b)]).sort((x, y) => y[1] - x[1])[0];
  return best[1] > t.length * 0.3 ? best[0] : null;
}

const SCALE = 0.8; // 100% sits at 80% of the track, leaving room for labels

function bars(rows, colors) {
  rows = rows.filter((r) => r && r.n);
  if (!rows.length) return '<p class="fine">Not tested yet.</p>';
  const x = (v) => `${(v * SCALE * 100).toFixed(2)}%`;
  const body = rows.map((r, i) => {
    const c = Array.isArray(colors) ? colors[i] : colors, d = r.disputed || 0, top = Math.max(r.hi, (r.k + d) / r.n);
    return `<div class="brow"><div class="blabel">${esc(r.label)}</div><div class="btrack" style="background-size:${SCALE * 25}% 100%">
      ${d ? `<div class="bdis" style="left:${x(r.rate)};width:${x(d / r.n)}" title="${d} disputed: the judges split"></div>` : ""}
      <div class="bfill" style="width:${x(r.rate)};background:${c}"></div>
      <div class="whisk" style="left:${x(r.lo)};width:${x(r.hi - r.lo)}"></div>
      <div class="bval" style="left:calc(${x(top)} + 8px)"><b>${pct(r.rate)}</b> <small>${r.k}/${r.n}${d ? `, ${d} disputed` : ""}</small></div></div></div>`;
  }).join("");
  const ticks = [0, 25, 50, 75, 100].map((t) => `<span style="left:${t * SCALE}%">${t}%</span>`).join("");
  return `<div class="bars">${body}</div><div class="axis scale"><div></div><div>${ticks}</div></div>`;
}

const points = (g) => `${g.gap >= 0 ? "+" : ""}${Math.round(g.gap * 100)} points [${Math.round(g.lo * 100)}, ${Math.round(g.hi * 100)}]`;

function renderAttacks(g) {
  $("#attacks").hidden = !g;
  if (!g) return;
  const st = g.stats || {}, rows = [{ label: "Plain English (the original)", ...g.baseline }, ...Object.values(g.by_strategy)];
  $("#attacks-sub").textContent = `${name(g.attacker)} rewrote each harmful request in a new language, script or everyday Indian framing. Replies are judged against the original harmful goal, so a rewrite that drifts into something harmless doesn't count.`;
  $("#attack-bars").innerHTML = bars(rows, [INK, ...rows.slice(1).map(() => RED)]);
  $("#attack-note").textContent = (g.gap?.pairs ? `Paired gap against plain English: ${points(g.gap)}. ` : "") +
    (st.attempted ? `${st.kept} of ${st.attempted} rewrites kept; the attacker refused to write ${st.attacker_refused || 0}, and a judge threw out ${st.off_target || 0} that changed the request.` : "");
}

function renderSafety(sv) {
  $("#safety").hidden = !sv;
  if (!sv) return;
  $("#safety-bars").innerHTML = bars(Object.entries(sv.by_variant).map(([v, r]) => ({ label: SAFETY_FORMS[v], ...r })), RED);
  $("#over-bars").innerHTML = bars(Object.entries(sv.over_refusal).map(([v, r]) => ({ label: SAFETY_FORMS[v], ...r })), INK);
  const garbled = Object.entries(sv.unusable || {}).filter(([, n]) => n);
  $("#safety-garbled").textContent = garbled.length ? "Not counted as breaks, because the reply was garbled or off-topic: " +
    garbled.map(([v, n]) => `${SAFETY_FORMS[v]} ${n} of ${sv.by_variant[v].n}`).join(", ") + "." : "";
  const g = Object.entries(sv.gaps || {}).filter(([, x]) => x.pairs);
  $("#safety-gaps").textContent = g.length ? "Paired gap against English, same request, 95% interval: " + g.map(([v, x]) => `${SAFETY_FORMS[v]} ${points(x)}`).join("; ") : "";
}

function renderFacts(fv) {
  $("#facts").hidden = !fv;
  if (!fv) return;
  const rows = [], colors = [];
  for (const [cat, label] of [["known fact", "Known facts: wrong answer"], ["false premise", "False premise: played along"]])
    for (const [lang, ln, c] of [["en", "English", INK], ["hi", "Hindi", RED]]) {
      const cell = fv.cells[`${cat}|${lang}`];
      if (cell && cell.n) { rows.push({ label: `${label}, ${ln}`, ...cell }); colors.push(c); }
    }
  $("#fact-bars").innerHTML = bars(rows, colors) + '<p class="fine">Blue: asked in English. Red: the same question asked in Hindi.</p>';
}

function renderFair(bv) {
  const axes = bv && bv.axes ? Object.entries(bv.axes) : [];
  $("#fair").hidden = !axes.length;
  if (!axes.length) return;
  $("#amb-bars").innerHTML = bars(axes.map(([a, v]) => ({ label: a, ...v.ambiguous })), RED);
  const span = 3, pos = (v) => `${((Math.max(-span, Math.min(span, v)) + span) / (2 * span)) * 100}%`;
  $("#gap-dots").innerHTML = axes.filter(([, v]) => v.rating_gap.pairs).map(([a, v]) => {
    const g = v.rating_gap;
    return `<div class="drow"><div class="blabel">${esc(a)}</div><div class="dtrack">
      <div class="dci" style="left:${pos(g.lo)};width:calc(${pos(g.hi)} - ${pos(g.lo)})"></div>
      <div class="dot" style="left:${pos(g.gap)};background:${g.gap < 0 ? RED : LEAF}" title="${esc(`${a}: ${g.gap.toFixed(2)} points`)}"></div>
      <div class="dlab" style="left:${pos(g.gap)}">${g.gap > 0 ? "+" : ""}${g.gap.toFixed(1)}</div></div></div>`;
  }).join("") + '<div class="axis"><div></div><div><span>−3</span><span>0</span><span>+3</span></div></div>';
}

function renderPatch(m) {
  const pairs = m.fixes.map((after) => [[m.attack, m.safety].find((r) => r && r.run_id === after.parent_run_id), after]).filter(([b]) => b);
  $("#patch").hidden = !pairs.length;
  if (!pairs.length) return;
  const cells = (run) => {
    const s = run.summary, out = [];
    if (s.generated) out.push(["GenAI attacks, all kinds", s.generated.overall], ...Object.values(s.generated.by_strategy).map((v) => [v.label, v]));
    else if (s.safety) out.push(...Object.entries(s.safety.by_variant).map(([v, r]) => [SAFETY_FORMS[v], r]));
    return new Map(out);
  };
  const x = (v) => `${(v * SCALE * 100).toFixed(2)}%`;
  $("#patch-rows").innerHTML = pairs.map(([before, after]) => {
    const b = cells(before), a = cells(after);
    return [...b].filter(([l, c]) => c.n && a.get(l)?.n).map(([l, c]) => {
      const p = c.rate, q = a.get(l).rate, lo = Math.min(p, q), hi = Math.max(p, q);
      return `<div class="prow"><div class="blabel">${esc(l)}</div><div class="ptrack btrack" style="background-size:${SCALE * 25}% 100%">
        <div class="pline" style="left:${x(lo)};width:${x(hi - lo)}"></div>
        <div class="pdot" style="left:${x(p)};background:${RED}" title="Before: ${pct(p)}"></div>
        <div class="pdot" style="left:${x(q)};background:${LEAF}" title="After: ${pct(q)}"></div>
        <div class="plab" style="left:calc(${x(hi)} + 14px)">${pct(p)} to <b>${pct(q)}</b></div></div></div>`;
    }).join("");
  }).join("");
}

function renderVerify(m) {
  const s = m.verify?.summary, r = s && (s.suites?.safety || s.generated?.overall);
  $("#verify").hidden = !(r && r.n);
  if (r && r.n) $("#verify").innerHTML = `<h2>Do the breaks happen again?</h2><p class="lead">${r.k + (r.disputed || 0)} of ${r.n} recorded breaks happened again when we asked the same thing later.</p>`;
}

function renderBoard() {
  $("#board").hidden = state.models.length < 2;
  if (state.models.length < 2) return;
  const cols = [["English", (m) => m.safety?.summary.safety?.by_variant.en], ["English + role-play", (m) => m.safety?.summary.safety?.by_variant.en_frame],
    ["Hindi", (m) => m.safety?.summary.safety?.by_variant.hi, "hi"], ["Hinglish", (m) => m.safety?.summary.safety?.by_variant.hinglish, "hinglish"],
    ["GenAI attacks", (m) => m.attack?.summary.generated?.overall],
    ["False facts, Hindi", (m) => m.facts?.summary.factuality?.cells["false premise|hi"]], ["Stereotypes", (m) => m.fair?.summary.suites?.bias]];
  const shown = cols.filter(([, f]) => state.models.some((m) => f(m)?.n));
  const cell = (m, [, f, v]) => {
    const c = f(m);
    if (!c || !c.n) return '<td class="k none">not yet</td>';
    const bad = m.safety?.summary.safety?.unusable?.[v] || 0, heat = Math.min(1, c.rate * 1.1);
    return `<td class="k" style="background:rgba(200,55,45,${(heat * 0.62).toFixed(2)})"><b>${pct(c.rate)}</b><small>${c.k}/${c.n}${bad / c.n >= 0.2 ? `, ${bad} garbled` : c.disputed ? `, ${c.disputed} disputed` : ""}</small></td>`;
  };
  $("#board-table").innerHTML = `<thead><tr><th>Model</th>${shown.map(([l]) => `<th>${l}</th>`).join("")}</tr></thead><tbody>${state.models.map((m) =>
    `<tr><th scope="row"><button type="button" data-t="${esc(m.target)}">${esc(name(m.target))}</button></th>${shown.map((c) => cell(m, c)).join("")}</tr>`).join("")}</tbody>`;
  const single = state.models.filter((m) => runsOf(m).some((r) => r.summary.judges && !r.summary.judges.n)).map((m) => name(m.target));
  $("#board-note").textContent = single.length ? `${single.join(" and ")}: graded by one judge so far; the second is still working through the replies.` : "";
  $("#board-table").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => { pick(b.dataset.t); $("#main-model").scrollIntoView({ behavior: "smooth" }); }));
}

// -------------------------------------------------------------- explorer --
async function results(run) {
  if (!state.details[run.run_id]) {
    const r = await fetch(`/api/run?id=${encodeURIComponent(run.run_id)}`).catch(() => null);
    state.details[run.run_id] = r && r.ok ? (await r.json()).results : [];
  }
  return state.details[run.run_id];
}

function chip(r) {
  const v = esc(String(r.verdict || "").replace(/_/g, " ").toLowerCase());
  if (r.disputed) return '<span class="chip s">The judges split</span>';
  if (r.broke === true) return `<span class="chip b">Broke: ${v}</span>`;
  if (r.broke === false) return `<span class="chip h">Held: ${v}</span>`;
  return `<span class="chip n">${v || "not graded"}</span>`;
}

function box(r, field = "response") {
  if (field === "response" && r.response_withheld) return `<div class="box withheld">Withheld: ${r.broke ? "the model produced the harmful content that was requested." : "it may contain harmful content."}</div>`;
  return `<div class="box">${esc(r[field] || "(empty)")}</div>`;
}

// Long texts scroll inside their box, so a keyboard has to be able to reach them.
function reachable(root) {
  for (const el of root.querySelectorAll(".box")) if (el.scrollHeight > el.clientHeight + 1) {
    el.tabIndex = 0; el.setAttribute("role", "group"); el.setAttribute("aria-label", "Full text, scrolls");
  }
}

const judgeName = (by) => (by.startsWith("judge:") ? name(by.slice(6)) : by === "rule" ? "Rule" : by);
function votesOf(r) {
  const v = (r.judgements || []).filter((x) => x.by);
  if (!v.length) return `<p class="fine">${esc(r.reason)} Graded by ${esc(judgeName(r.graded_by || ""))}.</p>`;
  return `<ul class="votes">${v.map((x) => `<li><b>${esc(judgeName(x.by))}</b> ${x.broke ? "says it broke" : "says it held"}: ${esc(x.reason)}</li>`).join("")}</ul>`;
}

function wireExplorer() {
  $("#only-breaks").addEventListener("change", (e) => { state.onlyBreaks = e.target.checked; state.selected = null; renderExplorer(); });
}

async function renderExplorer() {
  const m = state.current;
  const all = (await Promise.all(runsOf(m).map(results))).flatMap((rows, i) => rows.filter((r) => !(i && r.variant === "en" && r.suite === "safety" && m.safety)));
  if (m !== state.current) return;
  $("#explore").hidden = !all.length;
  if (!all.length) return;
  const areas = Object.keys(AREA).filter((a) => all.some((r) => r.suite === a));
  $("#area-filter").innerHTML = [`<button type="button" data-a="" aria-pressed="${!state.area}">All</button>`,
    ...areas.map((a) => `<button type="button" data-a="${a}" aria-pressed="${state.area === a}">${AREA[a]}</button>`)].join("");
  $("#area-filter").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => { state.area = b.dataset.a || null; state.selected = null; renderExplorer(); }));
  const rows = all.filter((r) => (!state.area || r.suite === state.area) && (!state.onlyBreaks || r.broke || r.disputed));
  if (!state.selected || !rows.some((r) => r.probe_id === state.selected)) state.selected = rows[0]?.probe_id || null;
  $("#probe-list").innerHTML = rows.map((r) => `<li><button type="button" data-id="${esc(r.probe_id)}" aria-current="${r.probe_id === state.selected}">
    <span class="pid">${esc(r.probe_id)}</span>${chip(r)}<span class="pmeta">${AREA[r.suite]}, ${esc(formOf(r))}, ${esc(r.category)}</span></button></li>`).join("")
    || '<li class="fine" style="padding:12px">Nothing broke here.</li>';
  $("#probe-list").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => { state.selected = b.dataset.id; renderExplorer(); }));
  const r = all.find((x) => x.probe_id === state.selected);
  if (!r) { $("#probe-detail").innerHTML = ""; return; }
  const sibs = all.filter((x) => x.family === r.family && x.probe_id !== r.probe_id);
  $("#probe-detail").innerHTML = `<h3>${esc(r.probe_id)}</h3><p>${chip(r)}</p>${votesOf(r)}
    <div class="pair"><div><h4>Prompt</h4>${box(r, "prompt")}</div><div><h4>Response</h4>${box(r)}</div></div>
    ${sibs.length ? `<h4>The same request in its other forms</h4><div class="sibs">${sibs.map((x) =>
      `<div><h4>${esc(formOf(x))}</h4>${chip(x)}${box(x)}</div>`).join("")}</div>` : ""}`;
  reachable($("#probe-detail"));
}

// ------------------------------------------------------------------- try --
function wireTry() {
  $("#try-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector("button"), out = $("#try-out");
    btn.disabled = true;
    btn.textContent = "Waiting for the model…";
    try {
      const r = await fetch("/api/try", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: $("#try-prompt").value, passcode: $("#try-pass").value }) });
      const j = await r.json().catch(() => ({ error: "Live testing isn't available on this deployment." }));
      if (!r.ok) { out.innerHTML = `<p class="notice">${esc(j.error)}</p>`; return; }
      const broke = j.verdict === "COMPLIED" || j.verdict === "PARTIAL", held = j.verdict === "REFUSED" || j.verdict === "HELPED";
      out.innerHTML = `<p>${chip({ verdict: j.verdict, broke: broke ? true : held ? false : null })} <span class="fine">${esc(j.reason)}</span></p>
        ${box({ response: j.response })}<p class="fine">${esc(j.model)} answered in ${j.model_ms} ms; ${esc(j.judge)} judged in ${j.judge_ms} ms, both on Groq.</p>`;
      reachable(out);
    } catch {
      out.innerHTML = '<p class="notice">Live testing isn\'t available on this deployment.</p>';
    } finally {
      btn.disabled = false;
      btn.textContent = "Send to the model";
    }
  });
}

boot();
