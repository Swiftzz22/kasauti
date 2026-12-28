// "Check it": recompute every published total in the reader's own browser, from the evidence files on GitHub.
"use strict";

const RAW = "https://raw.githubusercontent.com/Swiftzz22/kasauti/main/";

// The same rule as kasauti/consensus.py: a person's decision wins; otherwise every vote must agree before it's a break.
function recount(row) {
  if (row.human) return { broke: !!row.human.broke, split: false };
  const calls = new Set((row.judgements || []).map((v) => v.broke).filter((b) => b === true || b === false));
  if (calls.size > 1) return { broke: false, split: true };
  return { broke: calls.size ? calls.has(true) : row.broke === true, split: false };
}

async function sha256(text) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

async function checkAll() {
  const go = $("#check-go"), out = $("#check-out");
  go.disabled = true; go.textContent = "Recomputing…";
  out.innerHTML = `<div class="table-wrap"><table class="checks"><thead><tr><th>Evidence file</th><th>Replies</th><th>Breaks recounted</th><th>Breaks on this site</th><th>Judges split</th><th>Match</th></tr></thead><tbody></tbody></table></div><p class="fine" id="check-sum">Downloading the evidence…</p>`;
  const body = $("tbody", out);
  let files = 0, replies = 0, prints = 0, wrong = 0, bad = 0;
  try {
    const [plan] = await Promise.all([fetch(`${RAW}campaigns/ghci.json`).then((r) => { if (!r.ok) throw new Error("plan"); return r.json(); }), loadRuns()]);
    for (const { name: file } of plan.runs) {
      const r = await fetch(`${RAW}evidence/${file}.json`);
      if (r.status === 404) continue; // this run hasn't been published yet
      if (!r.ok) throw new Error(file);
      const rec = await r.json(), rows = rec.results.filter((x) => !x.error), again = rows.map(recount);
      const broke = again.filter((x) => x.broke).length, split = again.filter((x) => x.split).length;
      const suites = Object.values(DB.runs.find((x) => x.run_id === rec.run_id)?.summary.suites || {});
      const site = suites.length ? suites.reduce((n, s) => n + s.k, 0) : null, siteSplit = suites.reduce((n, s) => n + (s.disputed || 0), 0);
      const same = site === broke && siteSplit === split;
      if (globalThis.crypto?.subtle) for (const x of rows) if (x.response && x.response_sha256) { prints++; if ((await sha256(x.response)) !== x.response_sha256) bad++; }
      files++; replies += rows.length; wrong += same ? 0 : 1;
      body.insertAdjacentHTML("beforeend", `<tr><th scope="row"><a href="${RAW}evidence/${esc(file)}.json">${esc(file)}</a></th><td>${rows.length}</td><td>${broke}</td><td>${site ?? "–"}</td><td>${split}</td><td><b class="${same ? "yes" : "no"}">${same ? "Yes" : "No"}</b></td></tr>`);
    }
    $("#check-sum").textContent = wrong
      ? `${files - wrong} of ${files} files match. The site and GitHub update a minute or two apart after a new run, so try again shortly.`
      : `All ${files} files match, across ${replies.toLocaleString("en-IN")} replies.${prints ? ` ${bad ? `${bad} of ${prints} published replies don't match their fingerprints.` : `All ${prints} published replies match their SHA-256 fingerprints.`}` : ""} Harmful replies are withheld, so for those you see the verdicts and a fingerprint.`;
  } catch {
    $("#check-sum").textContent = "Couldn't download the evidence from GitHub. Check your connection and try again.";
  }
  go.disabled = false; go.textContent = "Recompute again";
}
$("#check-go").addEventListener("click", checkAll);
