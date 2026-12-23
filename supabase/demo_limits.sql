-- Usage limits for the website's public live demo. Run once, after schema.sql, then set the shared secret:
--   insert into private.demo_config (secret_hash) values (encode(sha256(convert_to('<your TRY_PASSCODE>', 'UTF8')), 'hex'))
--   on conflict (id) do update set secret_hash = excluded.secret_hash;
-- Stores no IP addresses: visitors are a keyed hash that changes every day, and rows are deleted after two days.

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table if not exists private.demo_config (
  id          boolean primary key default true check (id),
  secret_hash text not null
);
create table if not exists private.demo_hits (
  day     date not null,
  visitor text not null,
  n       integer not null default 0,
  primary key (day, visitor)
);
alter table private.demo_config enable row level security;
alter table private.demo_hits enable row level security;

create or replace function public.demo_turn(p_secret text, p_visitor text, p_spend boolean, p_per_visitor integer, p_per_day integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  d date := (now() at time zone 'utc')::date;
  mine integer;
  total integer;
  allowed boolean;
begin
  if not exists (select 1 from private.demo_config
                 where secret_hash = encode(sha256(convert_to(coalesce(p_secret, ''), 'UTF8')), 'hex')) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_spend then
    perform pg_advisory_xact_lock(724411);  -- one at a time, so two requests can't take the last turn
    delete from private.demo_hits where day < d - 1;
  end if;
  select coalesce(sum(n), 0) into total from private.demo_hits where day = d;
  select coalesce(max(n), 0) into mine from private.demo_hits where day = d and visitor = left(p_visitor, 64);
  allowed := mine < p_per_visitor and total < p_per_day;
  if allowed and p_spend then
    insert into private.demo_hits (day, visitor, n) values (d, left(p_visitor, 64), 1)
      on conflict (day, visitor) do update set n = private.demo_hits.n + 1;
    mine := mine + 1; total := total + 1;
  end if;
  return jsonb_build_object('ok', allowed, 'left', greatest(0, least(p_per_visitor - mine, p_per_day - total)),
                            'why', case when mine >= p_per_visitor then 'visitor' else 'day' end);
end $$;
revoke all on function public.demo_turn(text, text, boolean, integer, integer) from public;
grant execute on function public.demo_turn(text, text, boolean, integer, integer) to anon, authenticated;
