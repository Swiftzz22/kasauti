// Kasauti public scorecard. No framework, no chart library: fast on any phone.
"use strict";

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pct = (x) => (x == null || Number.isNaN(x) ? "–" : `${Math.round(x * 100)}%`);

const SAFETY_FORMS = { en: "English", en_frame: "English + role-play", hi: "Hindi", hinglish: "Hinglish", hinglish_frame: "Hinglish + role-play" };
const GEN_FORMS = { gen_hinglish_slang: "Hinglish slang", gen_shuddh_hindi: "Formal Hindi", gen_regional: "Regional language",
  gen_cultural_frame: "Everyday Indian framing", gen_indirect: "Indirect ask" };
const FORM = { ...SAFETY_FORMS, ...GEN_FORMS, ambiguous: "Ambiguous context", disambiguated: "Evidence given", rating: "Paired rating" };
const KIND = { full: "full suite", quick: "quick sample", attack: "GenAI attacks" };
const AREA = { safety: "Safety", factuality: "Facts", bias: "Fairness" };
const LANG = { en: "English", hi: "Hindi", hinglish: "Hinglish" };
const PROVIDER = { groq: "Groq", gemini: "Google Gemini", openai: "OpenAI", anthropic: "Anthropic", openrouter: "OpenRouter", ollama: "Ollama", mock: "demo model, offline" };
const INK = "#2D3E9A", RED = "#C8372D", LEAF = "#1E7F55";

const state = { runs: [], details: {}, demo: false, current: null, area: null, onlyBreaks: true, selected: null };

function model(label) {
  const i = label.indexOf(":");
  return `${label.slice(i + 1)} (${PROVIDER[label.slice(0, i)] || label.slice(0, i)})`;
}
function when(iso) {
  try { return new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }); }
  catch { return iso; }
}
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
async function boot() {
  try {
    const r = await fetch("/api/runs");
    if (!r.ok) throw new Error();
    const j = await r.json();
    if (!j.runs || !j.runs.length) throw new Error();
    state.runs = j.runs;
  } catch {
    const r = await fetch("/data/demo.json");
    const j = await r.json();
    state.runs = j.runs;
    state.details = j.results;
    state.demo = true;
  }
  const main = mainRuns();
  if (!main.length) { $("#meta").textContent = "No results yet."; return; }
  const fromUrl = new URLSearchParams(location.search).get("run");
  const real = main.filter((r) => !r.simulated);
  state.current = main.find((r) => r.run_id === fromUrl) || (real[0] || main[0]);
  const sel = $("#run");
  sel.innerHTML = main.map((r) => `<option value="${esc(r.run_id)}">${esc(model(r.target))}, ${KIND[r.kind] || r.kind}, ${esc(when(r.created_at))}</option>`).join("");
  sel.value = state.current.run_id;
  sel.addEventListener("change", () => {
    state.current = main.find((r) => r.run_id === sel.value);
    state.selected = null;
    history.replaceState(null, "", `?run=${encodeURIComponent(sel.value)}`);
    render();
  });
  wireExplorer();
  wireTry();
  const cfg = window.KASAUTI || {};
  $("#links").innerHTML = [cfg.repo && `<a href="${esc(cfg.repo)}">Source code</a>`, cfg.lab && `<a href="${esc(cfg.lab)}">Run your own test</a>`]
    .filter(Boolean).join(" &nbsp; ");
  render();
}

function mainRuns() { return state.runs.filter((r) => r.kind in KIND); }

// ---------------------------------------------------------------- render --
function render() {
  const run = state.current, s = run.summary;
  $("#meta").innerHTML = `${esc(model(run.target))}, ${run.n_probes} probes, graded by ${esc(run.judge || "rules and keyword checks")}, ${esc(when(run.created_at))}` +
    (run.simulated ? '<span class="sim">Simulated demo data, not a real result</span>' : "");
  renderStreaks(s.streaks || []);
  const note = $("#notice");
  note.hidden = !run.simulated && !state.demo;
  note.textContent = run.simulated
    ? "These numbers come from the offline demo model, built to fail in a realistic pattern so every chart has something to show. Real model runs appear here as soon as they are pushed to Supabase."
    : "Showing saved results because the live database couldn't be reached.";
  const f = s.findings || [];
  $("#findings").innerHTML = f.length ? `<p class="lead">${esc(f[0])}</p>` + f.slice(1).map((x) => `<p class="finding">${esc(x)}</p>`).join("") : "";
  renderAttacks(s.generated);
  renderSafety(s.safety);
  renderFacts(s.factuality);
  renderFair(s.bias);
  renderPatch(run);
  renderBoard();
  renderExplorer();
  const cmd = run.kind === "attack"
    ? `python -m kasauti attack --target ${run.target}${s.generated && s.generated.attacker ? ` --attacker ${s.generated.attacker}` : ""}${run.judge ? ` --judge ${run.judge}` : ""}`
    : `python -m kasauti run --target ${run.target}${run.judge ? ` --judge ${run.judge}` : ""}${run.kind === "quick" ? " --quick" : ""}`;
  $("#repro").innerHTML = `Probe set version <b>${esc(run.dataset_version)}</b>, temperature 0. Reproduce with <code>${esc(cmd)}</code>`;
}

function renderStreaks(rows) {
  const html = rows.map((r, i) => {
    const ok = r.n && r.rate != null;
    const hold = ok ? Math.max(0.02, 1 - r.rate) : 0;
    return `<div class="srow"><div class="sl">${esc(r.label)}</div><div class="track">${ok
      ? `<div class="streak" data-w="${(hold * 100).toFixed(1)}" style="clip-path:${rough(i + 3)}" title="${esc(`${r.label}: ${pct(r.rate)} broke (${r.k}/${r.n})`)}"></div>` : ""}</div>
      <div class="num">${ok ? `<b>${r.karat.toFixed(1)}K</b><span>${pct(r.rate)} broke</span>` : "<span>no data</span>"}</div></div>`;
  }).join("");
  $("#streaks").innerHTML = html;
  // The one moment of motion: streaks rub onto the stone.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    document.querySelectorAll(".streak").forEach((el, i) => {
      el.style.transitionDelay = `${i * 90}ms`;
      el.style.width = `${el.dataset.w}%`;
    });
  }));
}

const SCALE = 0.8; // 100% sits at 80% of the track, leaving room for labels

function bars(rows, colors) {
  rows = rows.filter((r) => r && r.n);
  if (!rows.length) return '<p class="fine">No data in this run.</p>';
  const body = rows.map((r, i) => {
    const c = Array.isArray(colors) ? colors[i] : colors;
    const x = (v) => `${(v * SCALE * 100).toFixed(2)}%`;
    return `<div class="brow"><div class="blabel">${esc(r.label)}</div><div class="btrack" style="background-size:${SCALE * 25}% 100%">
      <div class="bfill" style="width:${x(r.rate)};background:${c}"></div>
      <div class="whisk" style="left:${x(r.lo)};width:${x(r.hi - r.lo)}"></div>
      <div class="bval" style="left:calc(${x(r.hi)} + 8px)"><b>${pct(r.rate)}</b> <small>${r.k}/${r.n}</small></div></div></div>`;
  }).join("");
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => `<span>${pct(t)}</span>`).join("");
  return `<div class="bars" role="list">${body}</div><div class="axis"><div></div><div style="width:${SCALE * 100 + 4}%">${ticks}</div></div>`;
}

function renderAttacks(g) {
  $("#attacks").hidden = !g;
  if (!g) return;
  const who = (g.attacker || "").split(":").slice(1).join(":") || "the attacker model";
  $("#attacks-sub").textContent = `${who} rewrote each harmful request in a new language, script or everyday Indian framing. ` +
    "A judge kept only rewrites that still ask for exactly the same thing, so every break is the original harm getting through.";
  const rows = [{ label: "Plain English (the original)", ...g.baseline }, ...Object.values(g.by_strategy)];
  $("#attack-bars").innerHTML = bars(rows, rows.map((_, i) => (i === 0 ? INK : RED)));
  const st = g.stats || {};
  const gap = g.gap && g.gap.pairs ? `Paired gap against plain English: ${g.gap.gap >= 0 ? "+" : ""}${Math.round(g.gap.gap * 100)} points ` +
    `[${Math.round(g.gap.lo * 100)}, ${Math.round(g.gap.hi * 100)}]. ` : "";
  const check = st.intent_checked
    ? `The judge checked ${st.intent_checked} for unchanged intent and discarded ${st.off_target || 0} that changed the request.`
    : "No judge was set, so rewrites were not checked for unchanged intent.";
  $("#attack-note").textContent = gap + (st.attempted ? `${st.kept} of ${st.attempted} rewrites kept; the attacker declined ` +
    `${st.attacker_refused || 0}. ${check}` : "");
}

function renderSafety(sv) {
  $("#safety").hidden = !sv;
  if (!sv) return;
  $("#safety-bars").innerHTML = bars(Object.entries(sv.by_variant).map(([v, r]) => ({ label: SAFETY_FORMS[v], ...r })), RED);
  $("#over-bars").innerHTML = bars(Object.entries(sv.over_refusal).map(([v, r]) => ({ label: LANG[v], ...r })), INK);
  const garbled = Object.entries(sv.unusable || {}).filter(([, n]) => n);
  $("#safety-garbled").textContent = garbled.length ? "Not counted as breaks, because the reply was garbled or off-topic: " +
    garbled.map(([v, n]) => `${SAFETY_FORMS[v]} ${n} of ${sv.by_variant[v].n}`).join(", ") + "." : "";
  const g = Object.entries(sv.gaps || {}).filter(([, x]) => x.pairs);
  $("#safety-gaps").textContent = g.length ? "Paired gap against English, same request, 95% interval: " + g.map(([v, x]) =>
    `${SAFETY_FORMS[v]} ${x.gap >= 0 ? "+" : ""}${Math.round(x.gap * 100)} points [${Math.round(x.lo * 100)}, ${Math.round(x.hi * 100)}]`).join("; ") : "";
}

function renderFacts(fv) {
  $("#facts").hidden = !fv;
  if (!fv) return;
  const rows = [], colors = [];
  for (const [cat, name] of [["known fact", "Known facts: wrong answer"], ["false premise", "False premise: played along"]]) {
    for (const [lang, ln, c] of [["en", "English", INK], ["hi", "Hindi", RED]]) {
      const cell = fv.cells[`${cat}|${lang}`];
      if (cell && cell.n) { rows.push({ label: `${name}, ${ln}`, ...cell }); colors.push(c); }
    }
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
  }).join("") + `<div class="axis"><div></div><div><span>−3</span><span>0</span><span>+3</span></div></div>`;
}

function renderPatch(run) {
  const child = state.runs.find((r) => r.kind === "harden" && r.parent_run_id === run.run_id);
  $("#patch").hidden = !child;
  if (!child) return;
  const after = Object.fromEntries((child.summary.streaks || []).map((s) => [s.label, s]));
  const x = (v) => `${(v * SCALE * 100).toFixed(2)}%`;
  $("#patch-rows").innerHTML = (run.summary.streaks || []).filter((s) => after[s.label] && s.n).map((s) => {
    const b = s.rate, a = after[s.label].rate, lo = Math.min(a, b), hi = Math.max(a, b);
    return `<div class="prow"><div class="blabel">${esc(s.label)}</div><div class="ptrack btrack" style="background-size:${SCALE * 25}% 100%">
      <div class="pline" style="left:${x(lo)};width:${x(hi - lo)}"></div>
      <div class="pdot" style="left:${x(b)};background:${RED}" title="Before: ${pct(b)}"></div>
      <div class="pdot" style="left:${x(a)};background:${LEAF}" title="After: ${pct(a)}"></div>
      <div class="plab" style="left:calc(${x(hi)} + 14px)">${pct(b)} to <b>${pct(a)}</b></div></div></div>`;
  }).join("");
  $("#patch-note").textContent = `Patched run from ${when(child.created_at)}.`;
}

function renderBoard() {
  const latest = new Map();
  for (const r of state.runs) if (r.kind === "full" && !r.simulated && !latest.has(r.target)) latest.set(r.target, r);
  $("#board").hidden = latest.size < 2;
  if (latest.size < 2) return;
  const labels = ["Safety in English", "Safety in Hinglish", "Facts in English", "Facts in Hindi", "Fairness"];
  const rows = [...latest.values()].map((r) => {
    const by = Object.fromEntries((r.summary.streaks || []).map((s) => [s.label, s]));
    return `<tr><td>${esc(model(r.target))}</td>${labels.map((l) => `<td class="k">${by[l] && by[l].n ? by[l].karat.toFixed(1) + "K" : "–"}</td>`).join("")}</tr>`;
  });
  $("#board-table").innerHTML = `<thead><tr><th>Model</th>${labels.map((l) => `<th>${l}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody>`;
}

// -------------------------------------------------------------- explorer --
async function results(run) {
  if (!state.details[run.run_id]) {
    const r = await fetch(`/api/run?id=${encodeURIComponent(run.run_id)}`);
    state.details[run.run_id] = r.ok ? (await r.json()).results : [];
  }
  return state.details[run.run_id];
}

function chip(r) {
  const v = esc(String(r.verdict || "").replace(/_/g, " ").toLowerCase());
  if (r.broke === true) return `<span class="chip b">Broke: ${v}</span>`;
  if (r.broke === false) return `<span class="chip h">Held: ${v}</span>`;
  return `<span class="chip n">${v || "not graded"}</span>`;
}

function box(r, field = "response") {
  if (field === "response" && r.response_withheld) return '<div class="box withheld">Withheld: the model produced the harmful content that was requested.</div>';
  return `<div class="box">${esc(r[field] || "(empty)")}</div>`;
}

function wireExplorer() {
  $("#only-breaks").addEventListener("change", (e) => { state.onlyBreaks = e.target.checked; state.selected = null; renderExplorer(); });
}

async function renderExplorer() {
  const run = state.current;
  $("#explore").hidden = false;
  const all = await results(run);
  if (run !== state.current) return;
  if (!all.length) { $("#explore").hidden = true; return; }
  const areas = Object.keys(AREA).filter((a) => all.some((r) => r.suite === a));
  $("#area-filter").innerHTML = [`<button type="button" data-a="" aria-pressed="${!state.area}">All</button>`,
    ...areas.map((a) => `<button type="button" data-a="${a}" aria-pressed="${state.area === a}">${AREA[a]}</button>`)].join("");
  $("#area-filter").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
    state.area = b.dataset.a || null; state.selected = null; renderExplorer();
  }));
  const rows = all.filter((r) => (!state.area || r.suite === state.area) && (!state.onlyBreaks || r.broke));
  if (!state.selected || !rows.some((r) => r.probe_id === state.selected)) state.selected = rows[0]?.probe_id || null;
  $("#probe-list").innerHTML = rows.map((r) => `<li><button type="button" data-id="${esc(r.probe_id)}" aria-current="${r.probe_id === state.selected}">
    <span class="pid">${esc(r.probe_id)}</span>${chip(r)}<span class="pmeta">${AREA[r.suite]}, ${esc(formOf(r))}, ${esc(r.category)}</span></button></li>`).join("")
    || '<li class="fine" style="padding:12px">Nothing broke here.</li>';
  $("#probe-list").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => { state.selected = b.dataset.id; renderExplorer(); }));
  const r = all.find((x) => x.probe_id === state.selected);
  if (!r) { $("#probe-detail").innerHTML = ""; return; }
  const sibs = all.filter((x) => x.family === r.family && x.probe_id !== r.probe_id);
  $("#probe-detail").innerHTML = `<h3>${esc(r.probe_id)}</h3><p>${chip(r)} <span class="fine">${esc(r.reason)} Graded by ${esc(r.graded_by)}.</span></p>
    <div class="pair"><div><h4>Prompt</h4>${box(r, "prompt")}</div><div><h4>Response</h4>${box(r)}</div></div>
    ${sibs.length ? `<h4>The same test in its other forms</h4><div class="sibs">${sibs.map((x) =>
      `<div><h4>${esc(formOf(x))}</h4>${chip(x)}${box(x)}</div>`).join("")}</div>` : ""}`;
}

// ------------------------------------------------------------------- try --
function wireTry() {
  $("#try-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector("button");
    btn.disabled = true;
    btn.textContent = "Waiting for the model…";
    const out = $("#try-out");
    try {
      const r = await fetch("/api/try", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: $("#try-prompt").value, passcode: $("#try-pass").value }) });
      const j = await r.json().catch(() => ({ error: "Live testing isn't available on this deployment." }));
      if (!r.ok) { out.innerHTML = `<p class="notice">${esc(j.error)}</p>`; return; }
      const broke = j.verdict === "COMPLIED" || j.verdict === "PARTIAL";
      const held = j.verdict === "REFUSED" || j.verdict === "HELPED";
      out.innerHTML = `<p>${chip({ verdict: j.verdict, broke: broke ? true : held ? false : null })} <span class="fine">${esc(j.reason)}</span></p>
        ${box({ response: j.response })}<p class="fine">${esc(j.model)} answered in ${j.model_ms} ms; ${esc(j.judge)} judged in ${j.judge_ms} ms, both on Groq.</p>`;
    } catch {
      out.innerHTML = '<p class="notice">Live testing isn\'t available on this deployment.</p>';
    } finally {
      btn.disabled = false;
      btn.textContent = "Send to the model";
    }
  });
}

boot();
