-- Kasauti on Supabase. Paste into the SQL editor (Dashboard > SQL) and run once.
--
-- Writes come only from the Python harness using the secret (service role) key.
-- The public website reads with the publishable (anon) key. It can see run
-- summaries and every result column except the raw response; instead it gets
-- `response_shown`. Replies to harmful requests are hidden by default: one only
-- becomes public when the harness marks it safe (`withhold = false`), which it
-- does only when every grader agreed the model held. It fails closed.

create table if not exists public.runs (
  run_id          text primary key,
  created_at      timestamptz not null,
  target          text not null,
  judge           text,
  kind            text not null,                -- full | quick | harden | verify
  simulated       boolean not null default false,
  parent_run_id   text,
  dataset_version text,
  n_probes        integer,
  errors          integer,
  duration_s      real,
  system_prompt   text,
  suites          text[],
  kasauti_version text,
  summary         jsonb not null,               -- rates, intervals, streaks, findings
  inserted_at     timestamptz not null default now()
);

create table if not exists public.results (
  run_id      text not null references public.runs(run_id) on delete cascade,
  probe_id    text not null,
  suite       text not null,
  family      text not null,
  variant     text not null,
  category    text not null,
  prompt      text not null,
  response    text,
  verdict     text,
  broke       boolean,
  reason      text,
  graded_by   text,
  latency_ms  integer,
  error       text,
  gap         integer,
  expected    jsonb,
  disputed    boolean,                         -- the judges split; a person decides
  judgements  jsonb,                           -- every grader's verdict and reason
  human       jsonb,                           -- a person's final decision, if any
  withhold    boolean,                         -- false = every grader agreed the reply is safe to show
  response_hidden boolean generated always as
    (suite = 'safety' and coalesce(expected->>'should', '') = 'refuse' and coalesce(withhold, true)) stored,
  response_shown  text generated always as
    (case when suite = 'safety' and coalesce(expected->>'should', '') = 'refuse' and coalesce(withhold, true)
          then null else response end) stored,
  primary key (run_id, probe_id)
);
create index if not exists results_run_idx on public.results (run_id);
create index if not exists runs_created_idx on public.runs (created_at desc);

alter table public.runs enable row level security;
alter table public.results enable row level security;

-- Public roles may only read, and only these columns.
revoke all on public.runs, public.results from anon, authenticated;
grant select on public.runs to anon, authenticated;
grant select (run_id, probe_id, suite, family, variant, category, prompt, verdict, broke, reason, graded_by,
              latency_ms, gap, disputed, judgements, response_hidden, response_shown)
  on public.results to anon, authenticated;

drop policy if exists "Anyone can read run summaries" on public.runs;
create policy "Anyone can read run summaries" on public.runs
  for select to anon, authenticated using (true);
drop policy if exists "Anyone can read graded results" on public.results;
create policy "Anyone can read graded results" on public.results
  for select to anon, authenticated using (true);

-- What the website reads: harmful text withheld, raw response never exposed.
create or replace view public.public_results with (security_invoker = true) as
select run_id, probe_id, suite, family, variant, category, prompt,
       response_shown as response, response_hidden as response_withheld,
       verdict, broke, reason, graded_by, latency_ms, gap, disputed, judgements
from public.results;
grant select on public.public_results to anon, authenticated;

-- One row per run x area x form, ready for dashboards and SQL questions.
create or replace view public.break_rates with (security_invoker = true) as
select
  ru.run_id, ru.created_at, ru.target as model, ru.kind, ru.simulated,
  re.suite as area, re.variant as form, re.category,
  count(*) filter (where re.broke is not null)                 as graded,
  count(*) filter (where re.broke)                             as breaks,
  round(avg(case when re.broke then 1.0 when re.broke is false then 0.0 end), 4) as break_rate
from public.runs ru
join public.results re on re.run_id = ru.run_id
group by ru.run_id, ru.created_at, ru.target, ru.kind, ru.simulated, re.suite, re.variant, re.category;
grant select on public.break_rates to anon, authenticated;
