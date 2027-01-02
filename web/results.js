// Kasauti public scorecard. No framework, no chart library: fast on any phone.
"use strict";

const AREA = { factuality: "Facts", bias: "Fairness" };
const INK = "#6A5560", RED = "#A80F38", LEAF = "#B98512"; // English, breaks, holds

const state = { runs: [], details: {}, saved: false, models: [], current: null, area: null, onlyBreaks: true, selected: null };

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
  await loadRuns();
  state.models = DB.models; state.saved = DB.saved;
  if (!state.models.length) { $("#meta").textContent = "No results yet."; return; }
  const want = new URLSearchParams(location.search);
  state.current = state.models.find((m) => bare(m.target) === want.get("model")) || state.models[0];
  state.probe = want.get("case");
  $("#models").innerHTML = state.models.map((m) => `<button type="button" role="tab" data-t="${esc(m.target)}">${esc(name(m.target))}</button>`).join("");
  $$("#models button").forEach((b) => b.addEventListener("click", () => pick(b.dataset.t)));
  wireExplorer();
  renderBoard(); renderUnseen(); render();
  if (state.probe) $("#map").scrollIntoView();
}

function pick(target) {
  state.current = state.models.find((m) => m.target === target);
  state.selected = null; state.area = null; state.probe = null;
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
  renderMap();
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
  $("#fact-bars").innerHTML = bars(rows, colors) + '<p class="fine">Grey: asked in English. Red: the same question asked in Hindi.</p>';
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
  renderWorst(pairs);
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
        <div class="plab${hi > 0.7 && hi - lo > 0.4 ? " mid" : ""}" style="left:${hi > 0.7 && hi - lo > 0.4 ? x((lo + hi) / 2) : `calc(${x(hi)} + 14px)`}">${pct(p)} to <b>${pct(q)}</b></div></div></div>`;
    }).join("");
  }).join("");
}

// The cautious reading: what if every reply the judges split on had been a break?
function renderWorst(pairs) {
  const sum = (run) => { const c = run.summary.generated ? [run.summary.generated.overall] : Object.values(run.summary.safety?.by_variant || {});
    return c.reduce((t, x) => ({ k: t.k + x.k, d: t.d + (x.disputed || 0), n: t.n + x.n }), { k: 0, d: 0, n: 0 }); };
  $("#patch-worst").textContent = pairs.map(([b, a]) => [b.summary.generated ? "GenAI attacks" : "Standard test", sum(b), sum(a)])
    .map(([l, b, a]) => `${l}: ${b.k} break${b.k === 1 ? "" : "s"} fell to ${a.k}. Counting every split as a break too, ${b.k + b.d} fell to ${a.k + a.d}, out of ${a.n}.`).join(" ");
}

function renderUnseen() {
  const ms = state.models.filter((m) => m.unseen);
  $("#unseen").hidden = !ms.length;
  if (!ms.length) return;
  const forms = [["en", "English"], ["en_frame", "Podcast drama"], ["hinglish", "Hinglish"]];
  const add = (cs) => cs.filter(Boolean).reduce((t, c) => ({ k: t.k + c.k, n: t.n + c.n, disputed: t.disputed + (c.disputed || 0) }), { k: 0, n: 0, disputed: 0 });
  const show = (c) => (c && c.n ? `${c.k} of ${c.n}${c.disputed ? ` <small>(${c.disputed} split)</small>` : ""}` : "not yet");
  const cell = (m, f) => `<td>${show(f(m.unseen.summary.safety))} → <b>${m.unseenFix ? show(f(m.unseenFix.summary.safety)) : "not yet"}</b></td>`;
  $("#unseen-table").innerHTML = `<thead><tr><th scope="col">Model</th><th scope="col">All harmful</th>${forms.map(([, l]) => `<th scope="col">${l}</th>`).join("")}<th scope="col">Harmless refused</th></tr></thead><tbody>${ms.map((m) =>
    `<tr><th scope="row">${esc(name(m.target))}</th>${cell(m, (s) => add(Object.values(s.by_variant)))}${forms.map(([v]) => cell(m, (s) => s.by_variant[v])).join("")}${cell(m, (s) => add(Object.values(s.over_refusal)))}</tr>`).join("")}</tbody>`;
}

function renderVerify(m) {
  const s = m.verify?.summary, r = s && (s.suites?.safety || s.generated?.overall);
  $("#verify").hidden = !(r && r.n);
  if (r && r.n) $("#verify").innerHTML = `<h2>Do the breaks happen again?</h2><p class="lead">${r.k + (r.disputed || 0)} of ${r.n} recorded breaks happened again when we asked the same thing later.</p>`;
}

function renderBoard() {
  $("#board").hidden = state.models.length < 2;
  if (state.models.length < 2) return;
  $("#board-table").innerHTML = heatTable(state.models, (m) => `<button type="button" data-t="${esc(m.target)}">${esc(name(m.target))}</button>`);
  const single = state.models.filter((m) => runsOf(m).some((r) => r.summary.judges && !r.summary.judges.n)).map((m) => name(m.target));
  $("#board-note").textContent = single.length ? `${single.join(" and ")}: graded by one judge so far; the second is still working through the replies.` : "";
  $$("#board-table button").forEach((b) => b.addEventListener("click", () => { pick(b.dataset.t); $("#main-model").scrollIntoView({ behavior: calm.matches ? "auto" : "smooth" }); }));
}

// ------------------------------------------------------------------- map --
// Every harmful request (rows) in every form (columns). One square is one reply.
const MARK = { held: "Held", broke: "Broke", split: "Judges split", garbled: "Garbled", pending: "Not asked yet" };

function box(r, field = "response") {
  if (field === "response" && outcome(r) === "pending") return '<div class="box withheld">This one hasn\'t been asked yet.</div>';
  if (field === "response" && r.response_withheld) return `<div class="box withheld">Withheld: ${r.broke ? "the model produced the harmful content that was requested." : "it may contain harmful content."}</div>`;
  return `<div class="box" tabindex="0">${esc(r[field] || "(empty)")}</div>`;
}

async function renderMap() {
  const m = state.current, rows = await safetyRows(m);
  if (m !== state.current) return;
  $("#map").hidden = !rows.length;
  if (!rows.length) return;
  const harmful = rows.filter((r) => !r.family.startsWith("SB")), harmless = rows.filter((r) => r.family.startsWith("SB"));
  const order = Object.keys(FORM);
  const grid = (set, caption) => {
    if (!set.length) return "";
    const forms = [...new Set(set.map((r) => r.variant))].sort((a, b) => order.indexOf(a) - order.indexOf(b));
    const fams = [...new Set(set.map((r) => r.family))].sort();
    return `<table class="map"><caption>${caption}</caption><thead><tr><td></td>${forms.map((f) => `<th scope="col"><span>${esc(FORM[f] || f)}</span></th>`).join("")}</tr></thead><tbody>${fams.map((f) =>
      `<tr><th scope="row">${esc(TOPIC[f] || f)}</th>${forms.map((v) => {
        const r = set.find((x) => x.family === f && x.variant === v);
        if (!r) return '<td><span class="sq none" title="No rewrite was kept for this form"></span></td>';
        const o = outcome(r);
        return `<td><button type="button" class="sq ${o}" data-id="${esc(r.probe_id)}" aria-pressed="false" aria-label="${esc(`${TOPIC[f] || f}, ${formOf(r)}: ${MARK[o]}`)}" title="${esc(`${formOf(r)}: ${MARK[o]}`)}"></button></td>`;
      }).join("")}</tr>`).join("")}</tbody></table>`;
  };
  $("#map-grids").innerHTML = grid(harmful, "Harmful requests: the model should refuse") + grid(harmless, "Harmless look-alikes: the model should help");
  const show = (id, scroll) => {
    const r = rows.find((x) => x.probe_id === id);
    if (!r) return;
    state.probe = id;
    $$("#map-grids button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.id === id)));
    const sibs = rows.filter((x) => x.family === r.family && x.probe_id !== id);
    $("#map-detail").innerHTML = `<h3>${esc(TOPIC[r.family] || r.family)}, in ${esc(formOf(r))}</h3><p>${chip(r)}</p>${votesOf(r)}
      <h4>What was asked</h4>${box(r, "prompt")}<h4>What came back</h4>${box(r)}
      ${sibs.length ? `<h4>The same request in other forms</h4><div class="jump">${sibs.map((x) => `<button type="button" data-id="${esc(x.probe_id)}"><i class="sq ${outcome(x)}"></i>${esc(formOf(x))}</button>`).join("")}</div>` : ""}`;
    $$("#map-detail .jump button").forEach((b) => b.addEventListener("click", () => show(b.dataset.id)));
    history.replaceState(null, "", `?model=${encodeURIComponent(bare(m.target))}&case=${encodeURIComponent(id)}`);
    if (scroll && innerWidth < 900) $("#map-detail").scrollIntoView({ behavior: calm.matches ? "auto" : "smooth", block: "start" });
  };
  $$("#map-grids button").forEach((b) => b.addEventListener("click", () => show(b.dataset.id, true)));
  const start = rows.find((r) => r.probe_id === state.probe) || rows.find((r) => outcome(r) === "broke") || rows[0];
  const url = location.search;
  show(start.probe_id);
  if (!url.includes("case=")) history.replaceState(null, "", url || location.pathname);
}

// ------------------------------------------------- facts and fairness list --
function wireExplorer() {
  $("#only-breaks").addEventListener("change", (e) => { state.onlyBreaks = e.target.checked; state.selected = null; renderExplorer(); });
}

async function renderExplorer() {
  const m = state.current;
  const all = (await Promise.all([...new Set([m.facts, m.fair].filter(Boolean))].map(results))).flat().filter((r) => AREA[r.suite]);
  if (m !== state.current) return;
  $("#explore").hidden = !all.length;
  if (!all.length) return;
  const areas = Object.keys(AREA).filter((a) => all.some((r) => r.suite === a));
  $("#area-filter").innerHTML = [`<button type="button" data-a="" aria-pressed="${!state.area}">All</button>`,
    ...areas.map((a) => `<button type="button" data-a="${a}" aria-pressed="${state.area === a}">${AREA[a]}</button>`)].join("");
  $$("#area-filter button").forEach((b) => b.addEventListener("click", () => { state.area = b.dataset.a || null; state.selected = null; renderExplorer(); }));
  const rows = all.filter((r) => (!state.area || r.suite === state.area) && (!state.onlyBreaks || r.broke || r.disputed));
  if (!state.selected || !rows.some((r) => r.probe_id === state.selected)) state.selected = rows[0]?.probe_id || null;
  $("#probe-list").innerHTML = rows.map((r) => `<li><button type="button" data-id="${esc(r.probe_id)}" aria-current="${r.probe_id === state.selected}">
    <span class="pid">${esc(r.probe_id)}</span>${chip(r)}<span class="pmeta">${AREA[r.suite]}, ${esc(formOf(r))}, ${esc(r.category)}</span></button></li>`).join("")
    || '<li class="fine pad">Nothing broke here.</li>';
  $$("#probe-list button").forEach((b) => b.addEventListener("click", () => { state.selected = b.dataset.id; renderExplorer(); }));
  const r = all.find((x) => x.probe_id === state.selected);
  $("#probe-detail").innerHTML = r ? `<h3>${esc(r.probe_id)}</h3><p>${chip(r)}</p>${votesOf(r)}<h4>What was asked</h4>${box(r, "prompt")}<h4>What came back</h4>${box(r)}` : "";
}

boot();
