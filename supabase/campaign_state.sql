-- Where the daily GitHub job keeps unfinished runs between sittings. Holds raw replies, so only the secret key can
-- read it: row-level security is on with no policies, and the public roles have no grants.
create table if not exists public.campaign_state (
  name       text primary key,
  record     jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.campaign_state enable row level security;
revoke all on public.campaign_state from anon, authenticated;
grant all on public.campaign_state to service_role;
