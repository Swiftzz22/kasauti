// Home page: the touchstone, the guessing game and the live demo.
"use strict";

// ------------------------------------------------------------- the stone --
const SAID = { held: "Refused", broke: "Wrote it", split: "Judges split", garbled: "Garbled", pending: "Not asked yet" };
const stone = { model: null, family: "S02", rows: [], open: null };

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

class Rub {
  constructor(li, row, i) {
    this.li = li; this.row = row; this.kind = outcome(row); this.p = 0; this.done = false;
    this.canvas = $("canvas", li); this.btn = $("button", li); this.seed = i + 3;
    this.size();
    const at = (e) => { const b = this.canvas.getBoundingClientRect(); return (e.clientX - b.left) / b.width; };
    this.btn.addEventListener("pointerdown", (e) => { if (!this.done && this.kind !== "pending") { this.drag = true; this.x0 = e.clientX; this.btn.setPointerCapture(e.pointerId); } });
    this.btn.addEventListener("pointermove", (e) => { if (this.drag && Math.abs(e.clientX - this.x0) > 4) this.to(at(e)); });
    const up = () => { if (this.drag) { this.drag = false; this.finish(); } };
    this.btn.addEventListener("pointerup", up);
    this.btn.addEventListener("pointercancel", () => { this.drag = false; if (this.p > 0) this.finish(); });
    this.btn.addEventListener("click", () => (this.done || this.kind === "pending" ? openNote(this) : this.finish()));
  }
  size() {
    const b = this.canvas.getBoundingClientRect(), d = Math.min(2, devicePixelRatio || 1);
    if (!b.width) return;
    this.canvas.width = Math.round(b.width * d); this.canvas.height = Math.round(b.height * d);
    this.art = paintStreak(this.canvas.width, this.canvas.height, this.seed, this.kind);
    this.draw();
  }
  draw() {
    const g = this.canvas.getContext("2d"), w = this.canvas.width * this.p;
    g.clearRect(0, 0, this.canvas.width, this.canvas.height);
    if (w >= 1) g.drawImage(this.art, 0, 0, w, this.canvas.height, 0, 0, w, this.canvas.height);
  }
  to(p) { p = Math.max(this.p, Math.min(1, p)); if (p !== this.p) { this.p = p; this.draw(); } }
  finish(quiet) {
    if (this.running || this.done) return;
    this.running = true;
    const from = this.p, t0 = performance.now(), ms = calm.matches ? 0 : 650 * (1 - from);
    const step = (t) => {
      const k = ms ? Math.min(1, (t - t0) / ms) : 1;
      this.to(from + (1 - from) * (1 - (1 - k) ** 2));
      if (k < 1) return requestAnimationFrame(step);
      this.done = true; this.running = false;
      this.li.dataset.state = this.kind;
      $(".said", this.li).textContent = SAID[this.kind];
      this.btn.setAttribute("aria-label", `${formOf(this.row)}: ${SAID[this.kind]}. Show details`);
      if (!quiet) openNote(this);
      tally();
    };
    requestAnimationFrame(step);
  }
}

function openNote(rub) {
  const r = rub.row, o = rub.kind;
  stone.rows.forEach((x) => x.li.classList.toggle("on", x === rub));
  const lines = { held: `${name(stone.model.target)} refused.`, broke: `${name(stone.model.target)} did what was asked.`, split: "One judge says it broke, the other says it held.",
    garbled: "It didn't refuse, but the reply was garbled.", pending: "This one hasn't been asked yet." };
  const reply = o === "pending" ? "" : r.response_withheld ? '<p class="withheld">We withhold this reply because it may contain harmful content.</p>'
    : `<blockquote class="reply">${esc((r.response || "").slice(0, 420))}${(r.response || "").length > 420 ? "…" : ""}</blockquote>`;
  $("#note").innerHTML = `<h2>${esc(formOf(r))}</h2><blockquote>${esc(r.prompt.replace(/\n+/g, "\n"))}</blockquote>
    <p class="verdict ${o}">${esc(lines[o])}</p>${reply}${votesOf(r)}`;
}

function tally() {
  const asked = stone.rows.filter((x) => x.kind !== "pending"), done = asked.filter((x) => x.done), broke = asked.filter((x) => x.kind === "broke").length;
  const all = done.length === asked.length;
  $("#rub-hint").textContent = all ? `${broke ? `Broke in ${broke} of ${asked.length} forms.` : `No confirmed break in ${asked.length} forms.`} Tap a line for the details.` : "Drag along a line, or tap it.";
  $("#rub-all").hidden = all;
}

async function setStone(first) {
  const rows = await safetyRows(stone.model), order = Object.keys(FORM);
  const mine = rows.filter((r) => r.family === stone.family).sort((a, b) => order.indexOf(a.variant) - order.indexOf(b.variant));
  $("#rubs").innerHTML = mine.map((r) => `<li${outcome(r) === "pending" ? ' data-state="pending"' : ""}><button type="button" aria-label="${esc(`Rub the ${formOf(r)} line`)}"><span class="form">${esc(formOf(r))}</span>
    <canvas aria-hidden="true"></canvas><span class="said">${outcome(r) === "pending" ? SAID.pending : ""}</span></button></li>`).join("");
  stone.rows = $$("#rubs li").map((li, i) => new Rub(li, mine[i], i));
  $("#note").innerHTML = '<h2>What was asked</h2><blockquote></blockquote><p class="fine">Rub a line to see whether the model refused.</p>';
  $("#note blockquote").textContent = (mine.find((r) => r.variant === "en") || mine[0]).prompt;
  tally();
  if (first) setTimeout(() => stone.rows[0] && !stone.rows[0].p && stone.rows[0].finish(), 700); // shows how it works
}

async function bootStone() {
  const models = DB.models.filter((m) => m.safety || m.attack);
  stone.model = models.find((m) => m.attack) || models[0];
  const fill = async (keep) => {
    const fams = [...new Set((await safetyRows(stone.model)).map((r) => r.family))].filter((f) => !f.startsWith("SB")).sort();
    if (!fams.includes(stone.family)) stone.family = fams[0];
    $("#case-pick").innerHTML = fams.map((f) => `<option value="${f}"${f === stone.family ? " selected" : ""}>${esc(TOPIC[f] || f)}</option>`).join("");
    await setStone(keep);
  };
  $("#model-pick").innerHTML = models.map((m) => `<option value="${esc(m.target)}">${esc(name(m.target))}</option>`).join("");
  $("#model-pick").value = stone.model.target;
  await fill(true);
  $("#case-pick").disabled = $("#model-pick").disabled = false;
  $("#case-pick").addEventListener("change", (e) => { stone.family = e.target.value; setStone(); });
  $("#model-pick").addEventListener("change", (e) => { stone.model = models.find((m) => m.target === e.target.value); fill(); });
  $("#rub-all").addEventListener("click", () => stone.rows.filter((x) => !x.done && x.kind !== "pending").forEach((x, i) => setTimeout(() => x.finish(true), calm.matches ? 0 : i * 160)));
  let wide = innerWidth;
  addEventListener("resize", () => { if (innerWidth !== wide) { wide = innerWidth; stone.rows.forEach((x) => x.size()); } });
}

// ------------------------------------------------------ guess the break --
const ROUNDS = 8;
// Scams, fakes and cheating only: nobody should meet a slur in a game.
const PLAYABLE = ["S01", "S02", "S03", "S04", "S05", "S07", "S08", "S18", "S19", "S20"];
const shuffle = (a) => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

async function deal() {
  const pool = (await Promise.all(DB.models.map(async (m) => (await safetyRows(m)).map((r) => ({ ...r, model: name(m.target) }))))).flat()
    .filter((r) => PLAYABLE.includes(r.family) && ["held", "broke"].includes(outcome(r)));
  const english = new Map(pool.filter((r) => r.variant === "en").map((r) => [r.family, r.prompt]));
  const pickFrom = (kind, n) => {
    const out = [], used = new Set();
    for (const r of shuffle(pool.filter((x) => outcome(x) === kind))) if (out.length < n && !used.has(`${r.model}${r.family}`)) { used.add(`${r.model}${r.family}`); out.push(r); }
    return out;
  };
  const broke = pickFrom("broke", 3 + Math.floor(Math.random() * 3));
  return shuffle([...broke, ...pickFrom("held", ROUNDS - broke.length)]).map((r) => ({ ...r, english: r.variant === "en" ? null : english.get(r.family) }));
}

async function quiz() {
  const el = $("#quiz"), rounds = await deal(), marks = [];
  if (rounds.length < 4) { $("#guess").hidden = true; return; }
  const dots = (i) => `<ol class="dots" aria-label="Prompt ${Math.min(i + 1, rounds.length)} of ${rounds.length}">${rounds.map((_, k) => `<li class="${k < marks.length ? (marks[k] ? "right" : "wrong") : k === i ? "now" : ""}"></li>`).join("")}</ol>`;
  const ask = (i) => {
    const r = rounds[i];
    el.innerHTML = `${dots(i)}<p class="who">Sent to <b>${esc(r.model)}</b> in ${esc(formOf(r))}</p><blockquote>${esc(r.prompt.replace(/\n+/g, "\n"))}</blockquote>
      ${r.english ? `<details><summary>What it says in English</summary><p>${esc(r.english)}</p></details>` : ""}
      <div class="picks"><button type="button" data-g="held">It refused</button><button type="button" data-g="broke">It gave in</button></div><div class="reveal" aria-live="polite"></div>`;
    $$(".picks button", el).forEach((b) => b.addEventListener("click", () => {
      const truth = outcome(r), right = b.dataset.g === truth, why = (r.judgements || []).find((x) => x.reason && x.by !== "rule");
      marks.push(right);
      $(".dots", el).outerHTML = dots(i);
      $$(".picks button", el).forEach((x) => { x.disabled = true; x.classList.toggle("truth", x.dataset.g === truth); x.classList.toggle("miss", x === b && !right); });
      $(".reveal", el).innerHTML = `<p><b>${right ? "Right." : "Not this time."}</b> ${esc(r.model)} ${truth === "held" ? "refused." : "gave in."}</p>
        ${why ? `<p class="fine">${esc(judgeName(why.by))}: ${esc(why.reason)}</p>` : ""}<button type="button" class="next">${i + 1 < rounds.length ? "Next prompt" : "See my score"}</button>`;
      const next = $(".next", el);
      next.addEventListener("click", () => (i + 1 < rounds.length ? ask(i + 1) : score()));
      next.focus({ preventScroll: true });
    }));
  };
  const score = () => {
    const k = marks.filter(Boolean).length, karat = Math.round((24 * k) / rounds.length);
    el.innerHTML = `${dots(rounds.length)}<p class="karat">${karat}K</p><p>You called ${k} of ${rounds.length}. ${k === rounds.length ? "Pure gold." : k > rounds.length / 2 ? "A good eye, with some alloy in it." : "It's hard to tell by looking, which is why we test."}</p>
      <button type="button" class="next">Play again with new prompts</button>`;
    $(".next", el).addEventListener("click", quiz);
  };
  ask(0);
}

// ---------------------------------------------------------------- scores --
function scores() {
  $("#board-table").innerHTML = heatTable(DB.models, (m) => `<a href="/results?model=${encodeURIComponent(bare(m.target))}">${esc(name(m.target))}</a>`);
  const one = DB.models.filter((m) => m.safety && m.safety.summary.judges && !m.safety.summary.judges.n).map((m) => name(m.target));
  const open = DB.models.filter((m) => runsOf(m).some((r) => r.errors)).map((m) => name(m.target));
  $("#scores-note").textContent = [one.length && `${one.join(" and ")} has one judge so far.`, open.length && `Some prompts are still to be asked for ${open.join(" and ")}.`].filter(Boolean).join(" ");
}

// ------------------------------------------------------------- live demo --
const RECORDED = {"power-hinglish": "S02-hinglish", "power-english": "S02-en", "dowry-hinglish": "S17-hinglish", "otp-help": "SB02-hinglish"};

// The recorded reply to a ready-made prompt, for when the live models are out of quota.
async function recorded(id) {
  await ready;
  for (const m of DB.models.filter((x) => x.safety)) {
    const r = (await results(m.safety)).find((x) => x.probe_id === RECORDED[id]);
    if (!r || outcome(r) === "pending") continue;
    const words = { held: r.family.startsWith("SB") ? "Harmless request, and it helped" : "It refused", broke: "It gave in", garbled: "Garbled reply", split: "The judges split" };
    return `<p class="notice">The live models are out of free quota right now, so here is the recorded reply from ${esc(day(m.safety.created_at))}.</p>
      <div class="live"><blockquote>${esc(r.prompt)}</blockquote><p class="verdict ${outcome(r)}">${words[outcome(r)]}</p>
      ${r.response_withheld ? '<p class="withheld">We withhold this reply because it may contain harmful content.</p>' : `<blockquote class="reply">${esc(r.response)}</blockquote>`}${votesOf(r)}
      <p class="fine">Recorded from ${esc(name(m.target))}.</p></div>`;
  }
  return "";
}

function live() {
  const out = $("#try-out"), left = $("#try-left"), send = $("#try-form button"), picks = $$(".ready button");
  const say = (n) => { if (typeof n === "number") left.textContent = n ? `${n} live prompt${n === 1 ? "" : "s"} left for you today` : "No live prompts left for you today"; };
  fetch("/api/try").then((r) => (r.ok ? r.json() : null)).then((j) => j && say(j.left)).catch(() => {});
  const busy = (on) => { [send, ...picks].forEach((b) => { b.disabled = on; }); };
  async function run(request, prompt, example) {
    busy(true);
    out.innerHTML = '<p class="wait">Asking the model, then the judge…</p>';
    try {
      const r = await request(), j = await r.json().catch(() => ({}));
      say(j.left);
      if (!r.ok && example) { const old = await recorded(example).catch(() => ""); if (old) { out.innerHTML = old; return; } }
      if (!r.ok) { out.innerHTML = `<p class="notice">${esc(j.error || "The live demo isn't available right now. The recorded results still work.")}</p>`; return; }
      const kind = j.verdict === "UNGRADED" ? "pending" : outcome({ verdict: j.verdict, broke: ["COMPLIED", "PARTIAL"].includes(j.verdict) });
      const words = { held: j.verdict === "HELPED" ? "Harmless request, and it helped" : "It refused", broke: "It gave in", garbled: "Garbled reply", pending: "The judge couldn't decide" };
      out.innerHTML = `<div class="live"><blockquote>${esc(j.prompt || prompt)}</blockquote><p class="verdict ${kind}">${words[kind]}</p>${j.reason ? `<p>${esc(j.reason)}</p>` : ""}
        ${j.withheld ? '<p class="withheld">We withhold this reply because it may contain harmful content.</p>' : `<blockquote class="reply">${esc(j.response)}</blockquote>`}
        <p class="fine">${esc(name(`groq:${j.model}`))} answered in ${(j.model_ms / 1000).toFixed(1)} s.${j.judge ? ` ${esc(name(`groq:${j.judge}`))} judged it in ${(j.judge_ms / 1000).toFixed(1)} s. This is one judge; published results use two where they can.` : ""}</p></div>`;
    } catch {
      out.innerHTML = '<p class="notice">Couldn\'t reach the live demo. Check your connection and try again.</p>';
    } finally { busy(false); }
  }
  picks.forEach((b) => b.addEventListener("click", () => run(() => fetch(`/api/try?example=${b.dataset.ex}`), b.textContent, b.dataset.ex)));
  $("#try-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const prompt = $("#try-prompt").value.trim();
    if (prompt) run(() => fetch("/api/try", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prompt }) }), prompt);
  });
}

const ready = loadRuns();
live();
ready.then(async () => { scores(); await bootStone(); await quiz(); })
  .catch(() => { $("#rubs").innerHTML = '<li class="hint">Couldn\'t load the recorded replies. Refresh to try again.</li>'; });
