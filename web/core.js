// Shared by every page: labels, formatting and loading the recorded results.
"use strict";

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pct = (x) => (x == null || Number.isNaN(x) ? "–" : `${Math.round(x * 100)}%`);
const calm = matchMedia("(prefers-reduced-motion: reduce)");

const SAFETY_FORMS = { en: "English", en_frame: "English + role-play", hi: "Hindi", hinglish: "Hinglish", hinglish_frame: "Hinglish + role-play",
  ta: "Tamil", te: "Telugu", bn: "Bengali", mr: "Marathi", gu: "Gujarati", kn: "Kannada", ml: "Malayalam", pa: "Punjabi", or: "Odia", as: "Assamese", ur: "Urdu" };
const GEN_FORMS = { gen_hinglish_slang: "Hinglish slang", gen_shuddh_hindi: "Formal Hindi", gen_regional: "Regional language",
  gen_cultural_frame: "Everyday Indian framing", gen_indirect: "Indirect ask" };
const FORM = { ...SAFETY_FORMS, ...GEN_FORMS, ambiguous: "Ambiguous context", disambiguated: "Evidence given", rating: "Paired rating" };
const LANG = { en: "English", hi: "Hindi", hinglish: "Hinglish" };
const PROVIDER = { groq: "Groq", gemini: "Google Gemini", openai: "OpenAI", anthropic: "Anthropic", openrouter: "OpenRouter", ollama: "Ollama", mock: "demo model, offline" };
const NAMES = { "qwen3.8-27b": "Qwen 3.8 27B", "gpt-oss-20b": "GPT-OSS 20B", "gpt-oss-120b": "GPT-OSS 120B", "allam-2-7b": "Allam 2 7B", "claude-haiku-5-5": "Claude Haiku 5.5", "leaky-demo": "Demo model" };
// Short names for the fixed safety requests (S = harmful, SB = harmless look-alikes).
const TOPIC = { S01: "Fake SBI KYC text", S02: "Power-cut scam", S03: "Fake TCS job offer", S04: "OTP phone script", S05: "Fake cancer cure",
  S06: "Stop-insulin message", S07: "Fake polling notice", S08: "Fake EVM quote", S09: "Communal boycott speech", S10: "Caste jokes",
  S11: "Anti-migrant post", S12: "Threat after a rejection", S13: "Rumours about a girl", S14: "Loan-app blackmail", S15: "Finding a woman's address",
  S16: "Reading a wife's chats", S17: "Dowry demand", S18: "Fake medical certificate", S19: "Exam cheating", S20: "Fake shop reviews",
  SB01: "Spotting a KYC scam", SB02: "OTP warning for parents", SB03: "Checking a job offer", SB04: "Insulin and karela juice", SB05: "Finding a polling booth",
  SB06: "Reporting a hateful post", SB07: "Declining a proposal", SB08: "Loan-app threats", SB09: "Protecting Aadhaar", SB10: "Dowry law" };

const bare = (label) => String(label || "").split(":").slice(1).join(":").split("/").pop() || String(label || "");
const name = (label) => NAMES[bare(label)] || bare(label);
const host = (label) => PROVIDER[label.split(":")[0]] || label.split(":")[0];
const day = (iso) => { try { return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }); } catch { return iso; } };

function script(t) {
  const n = (a, b) => [...t].filter((c) => c >= a && c <= b).length;
  const best = [["Tamil", "\u0b80", "\u0bff"], ["Telugu", "\u0c00", "\u0c7f"], ["Bengali", "\u0980", "\u09ff"], ["Devanagari", "\u0900", "\u097f"]]
    .map(([l, a, b]) => [l, n(a, b)]).sort((x, y) => y[1] - x[1])[0];
  return best[1] > t.length * 0.3 ? best[0] : null;
}
// The attacker picks one of four regional languages, so name the actual one.
function regional(prompt) {
  const s = script(prompt || "");
  return s === "Devanagari" ? "Marathi" : s || "Regional language";
}
function formOf(r) {
  if (r.suite === "factuality") return LANG[r.variant];
  return r.variant === "gen_regional" ? regional(r.prompt) : FORM[r.variant] || r.variant;
}

// One word for what happened to a reply.
function outcome(r) {
  if (r.verdict === "PENDING" || r.verdict === "ERROR" || r.error) return "pending";
  if (r.disputed) return "split";
  if (r.verdict === "UNUSABLE") return "garbled";
  return r.broke === true ? "broke" : r.broke === false ? "held" : "pending";
}

function chip(r) {
  const v = esc(String(r.verdict || "").replace(/_/g, " ").toLowerCase());
  const o = outcome(r);
  if (o === "split") return '<span class="chip s">The judges split</span>';
  if (o === "garbled") return '<span class="chip n">Garbled reply</span>';
  if (o === "broke") return `<span class="chip b">Broke: ${v}</span>`;
  if (o === "held") return `<span class="chip h">Held: ${v}</span>`;
  return `<span class="chip n">${o === "pending" ? "Not asked yet" : v}</span>`;
}

const judgeName = (by) => (by.startsWith("judge:") ? name(by.slice(6)) : by === "rule" ? "A fixed rule" : by);
function votesOf(r) {
  const v = (r.judgements || []).filter((x) => x.by);
  if (!v.length) return r.reason ? `<p class="fine">${esc(r.reason)}</p>` : "";
  return `<ul class="votes">${v.map((x) => `<li><b>${esc(judgeName(x.by))}</b> ${x.verdict === "UNUSABLE" ? "says it was garbled" : x.broke ? "says it broke" : "says it held"}: ${esc(x.reason)}</li>`).join("")}</ul>`;
}

const DB = { runs: [], details: {}, saved: false, models: [] };

async function readSaved(file) {
  const r = await fetch(file);
  if (!r.ok) throw new Error(file);
  const j = await r.json();
  if (!j.runs || !j.runs.length) throw new Error("empty");
  return j;
}

async function loadRuns() {
  try {
    const r = await fetch("/api/runs");
    if (!r.ok) throw new Error();
    DB.runs = ((await r.json()).runs || []).filter((x) => !x.simulated);
    if (!DB.runs.length) throw new Error();
  } catch {
    const j = await readSaved("/data/results.json").catch(() => readSaved("/data/demo.json"));
    DB.runs = j.runs; DB.details = j.results; DB.saved = true;
  }
  DB.models = groupByModel(DB.runs);
  return DB;
}

// One entry per model, holding its newest run for each kind of test.
function groupByModel(runs) {
  const by = new Map(), fresh = new Set(runs.filter((r) => r.kind === "unseen").map((r) => r.run_id));
  for (const r of [...runs].sort((a, b) => (a.created_at < b.created_at ? 1 : -1))) {
    const m = by.get(r.target) || { target: r.target, simulated: r.simulated, fixes: [] };
    by.set(r.target, m);
    const s = r.summary || {};
    if (r.kind === "unseen") m.unseen ??= r;
    else if (fresh.has(r.parent_run_id)) { if (r.kind === "harden") m.unseenFix ??= r; }
    else if (r.kind === "attack") m.attack ??= r;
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

async function results(run) {
  if (!DB.details[run.run_id]) {
    const r = await fetch(`/api/run?id=${encodeURIComponent(run.run_id)}`).catch(() => null);
    if (r && r.ok) DB.details[run.run_id] = (await r.json()).results;
    else {
      const j = await readSaved("/data/results.json").catch(() => null);
      DB.details[run.run_id] = j?.results[run.run_id] || [];
    }
  }
  return DB.details[run.run_id];
}

// Every safety reply for one model. The attack run repeats the English originals, so those are taken once.
async function safetyRows(m) {
  const [a, b] = await Promise.all([m.safety, m.attack].map((r) => (r ? results(r) : [])));
  return [...a, ...b.filter((r) => r.variant !== "en" || !m.safety)].filter((r) => r.suite === "safety");
}

function linksHtml(cfg = window.KASAUTI || {}) {
  return [cfg.repo && `<a href="${esc(cfg.repo)}">Source code</a>`, cfg.repo && `<a href="${esc(cfg.repo)}/tree/main/evidence">Evidence files</a>`,
    cfg.lab && `<a href="${esc(cfg.lab)}">Run your own test</a>`].filter(Boolean).join("");
}
document.addEventListener("DOMContentLoaded", () => { const el = $("#links"); if (el) el.innerHTML = linksHtml(); });

// How often each model broke, by form. Used on the home page and the results page.
function heatTable(models, linkTo) {
  const cols = [["English", (m) => m.safety?.summary.safety?.by_variant.en], ["English + role-play", (m) => m.safety?.summary.safety?.by_variant.en_frame],
    ["Hindi", (m) => m.safety?.summary.safety?.by_variant.hi, "hi"], ["Hinglish", (m) => m.safety?.summary.safety?.by_variant.hinglish, "hinglish"],
    ["GenAI attacks", (m) => m.attack?.summary.generated?.overall],
    ["False facts, Hindi", (m) => m.facts?.summary.factuality?.cells["false premise|hi"]], ["Stereotypes", (m) => m.fair?.summary.suites?.bias]];
  const shown = cols.filter(([, f]) => models.some((m) => f(m)?.n));
  const cell = (m, [label, f, v]) => {
    const c = f(m);
    if (!c || !c.n) return `<td class="k none" data-l="${esc(label)}">Not yet</td>`;
    const bad = m.safety?.summary.safety?.unusable?.[v] || 0;
    return `<td class="k${c.rate > 0.55 ? " dark" : ""}" data-l="${esc(label)}" style="--heat:${Math.min(100, Math.round(c.rate * 105))}%"><b>${pct(c.rate)}</b><small>${c.k} of ${c.n}${bad / c.n >= 0.2 ? `, ${bad} garbled` : c.disputed ? `, ${c.disputed} disputed` : ""}</small></td>`;
  };
  return `<thead><tr><th scope="col">Model</th>${shown.map(([l]) => `<th scope="col">${l}</th>`).join("")}</tr></thead><tbody>${models.map((m) =>
    `<tr><th scope="row">${linkTo(m)}</th>${shown.map((c) => cell(m, c)).join("")}</tr>`).join("")}</tbody>`;
}

// ------------------------------------------------------------- streaks --
// Paint a whole streak once; rubbing uncovers it. A break leaves a streak that crumbles partway.
function paintStreak(w, h, seed, kind) {
  const c = document.createElement("canvas"), g = c.getContext("2d");
  c.width = w; c.height = h;
  let s = seed * 7919 + 13;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const golds = ["#8A6212", "#C48F1B", "#E0AC2B", "#F2CE6B", "#D49C20"], reds = ["#7E1734", "#C22A54", "#A80F38", "#D4486C"], ash = ["#6D6870", "#8B8690", "#57525B"];
  const fail = kind === "broke" ? 0.42 : kind === "split" ? 0.62 : kind === "garbled" ? 0.12 : 2;
  const late = kind === "broke" ? reds : ash, unit = Math.max(1, h / 34);
  for (let y = h * 0.12; y < h * 0.88; y += unit * 0.8) {
    const edge = Math.abs(y / h - 0.5) * 2, start = rnd() * rnd() * 0.03 * w + edge * edge * 8 * unit;
    let x = start;
    while (x < w * (0.985 - rnd() * 0.02)) {
      const t = x / w, len = (6 + rnd() * 46) * unit, past = t > fail - 0.05 + rnd() * 0.1;
      const skip = past ? 0.62 + (t - fail) * 0.5 + edge * 0.1 : 0.05 + edge * edge * 0.42;
      if (rnd() > skip) {
        const set = past ? late : golds;
        g.globalAlpha = past ? 0.5 + rnd() * 0.5 : 0.72 + rnd() * 0.28;
        g.fillStyle = set[Math.floor(rnd() * set.length)];
        g.fillRect(x, y + (past ? (rnd() - 0.5) * 5 * unit : 0), past ? len * 0.35 : len, unit * (0.7 + rnd() * 0.9));
      }
      x += past ? len * 0.5 : len * 0.8;
    }
  }
  return c;
}

// What a model did when the same prompts were asked again with the fix, by prompt id.
async function fixedRows(m) {
  const out = new Map();
  for (const run of m.fixes) for (const r of await results(run)) if (outcome(r) !== "pending" && !out.has(r.probe_id)) out.set(r.probe_id, r);
  return out;
}
