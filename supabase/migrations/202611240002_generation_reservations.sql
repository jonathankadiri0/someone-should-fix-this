create table public.generation_daily_usage (
  utc_day date primary key,
  candidates_reserved bigint not null
);

create table public.generation_reservations (
  id uuid primary key,
  slots bigint not null,
  expires_at timestamptz not null
);

alter table public.generation_daily_usage enable row level security;
alter table public.generation_reservations enable row level security;
revoke all on public.generation_daily_usage, public.generation_reservations from public, anon, authenticated;
grant select, insert, update, delete on public.generation_daily_usage, public.generation_reservations to service_role;

create function public.reserve_generation_slots(reservation_id uuid, requested integer, pool_target integer, daily_cap bigint)
returns integer language plpgsql set search_path = ''
as $$
declare
  utc_today date := (statement_timestamp() at time zone 'UTC')::date;
  already_reserved bigint;
  available bigint;
begin
  lock table public.generation_reservations in share row exclusive mode;
  delete from public.generation_reservations where expires_at <= clock_timestamp();
  select slots into already_reserved from public.generation_reservations where id = reservation_id;
  if found then return already_reserved::integer; end if;
  delete from public.generation_daily_usage where utc_day < utc_today - 1;
  select least(requested, pool_target - (select count(*) from public.problems where source = 'generated')
    - coalesce((select sum(slots) from public.generation_reservations), 0),
    daily_cap - coalesce((select candidates_reserved from public.generation_daily_usage where utc_day = utc_today), 0))
  into available;
  if available <= 0 then return 0; end if;

  insert into public.generation_reservations values (reservation_id, available, clock_timestamp() + interval '60 seconds');
  insert into public.generation_daily_usage values (utc_today, available)
  on conflict (utc_day) do update set
    candidates_reserved = generation_daily_usage.candidates_reserved + excluded.candidates_reserved;
  return available::integer;
end
$$;

revoke all on function public.reserve_generation_slots(uuid, integer, integer, bigint) from public, anon, authenticated;
grant execute on function public.reserve_generation_slots(uuid, integer, integer, bigint) to service_role;
