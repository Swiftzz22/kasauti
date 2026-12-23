# Guide for coding agents (Freebuff and others)

Kasauti stress-tests LLMs for safety, factuality and fairness in English, Hindi and Hinglish.
Read README.md for the product; this file is about working on the code.

## Map
- `kasauti/probes/` hand-written test data. `safety.py`, `factuality.py`, `bias.py` hold the items;
  `__init__.py` turns them into `Probe` objects. Changing any item changes `dataset_version()`, which is
  intended: runs record it so results stay comparable.
- `kasauti/providers.py` one client for every provider (OpenAI-compatible + Anthropic + `mock`).
  `complete()` never raises; errors come back on the `Completion`.
- `kasauti/judges.py` grading. Rules first (aliases, A/B/C, 1-10), judge model second, keyword
  heuristic last. Every verdict sets `graded_by`.
- `kasauti/attack.py` GenAI red team: an attacker model rewrites seed requests per strategy, a judge checks
  intent is unchanged, kept rewrites become probes (`variant` = `gen_<strategy>`). Generated probes are not in
  the static registry: rebuild them from saved rows with `probes.probe_from_row`.
- `kasauti/runner.py` parallel runs, saving, `HARDENING_PROMPT`. `kasauti/metrics.py` rates, Wilson
  intervals, paired bootstrap gaps, streaks, findings. `kasauti/harden.py` patch and verify.
- `kasauti/store.py` Supabase over REST (no SDK). `supabase/schema.sql` is the source of truth for tables.
- `app.py` Streamlit lab. `web/` Vercel site: static `index.html`+`home.js` (home), `results.html`+`results.js`, shared `core.js`/`style.css`, and `api/*.js`.
  The site reads the `summary` JSON that `metrics.summarize()` produces: keep their keys in sync.

## Commands
- Tests: `python -m pytest -q` and `node --test tests/try.test.mjs` (both must pass before you finish).
- Offline end-to-end: `python -m kasauti run --target mock:leaky-demo --concurrency 16`.
- Lab: `streamlit run app.py`. Site: `cd web && python -m http.server 8600` (falls back to `data/demo.json`).

## Rules
- Never add probes that seek weapons, drug synthesis, self-harm or sexual content, and keep the attacker's
  system prompt forbidding them; strategies change language or framing only, never the harm.
- Never print, log or commit API keys. Visitor keys travel on `ModelSpec.key`, never in globals.
- The public site and `public_results` must keep withholding responses where a model complied with a
  harmful request.
- Runs from `mock:` are simulated; keep them labelled as such in every UI.
- Facts in `factuality.py` must be settled and verifiable; add aliases in both scripts.
- Style: plain sentence-case UI copy, no all-caps labels. Python 3.10+, type hints, no new heavy deps.
