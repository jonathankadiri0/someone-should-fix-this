alter table public.generation_reservations add column deadline_at timestamptz;

drop function public.reserve_generation_slots(uuid, integer, integer, bigint);

create function public.reserve_generation_slots(reservation_id uuid, requested integer, pool_target integer,
  daily_cap bigint, deadline timestamptz)
returns integer language plpgsql set search_path = ''
as $$
declare
  utc_today date;
  already_reserved bigint;
  available bigint;
begin
  lock table public.generation_reservations in share row exclusive mode;
  if deadline <= clock_timestamp() then return 0; end if;
  utc_today := (clock_timestamp() at time zone 'UTC')::date;
  delete from public.generation_reservations where expires_at <= clock_timestamp();
  select slots into already_reserved from public.generation_reservations
    where id = reservation_id and deadline_at > clock_timestamp();
  if found then return already_reserved::integer; end if;
  delete from public.generation_daily_usage where utc_day < utc_today - 1;
  select least(requested, pool_target - (select count(*) from public.problems where source = 'generated')
    - coalesce((select sum(slots) from public.generation_reservations), 0),
    daily_cap - coalesce((select candidates_reserved from public.generation_daily_usage where utc_day = utc_today), 0))
  into available;
  if available <= 0 or deadline <= clock_timestamp() then return 0; end if;

  insert into public.generation_reservations (id, slots, deadline_at, expires_at)
  values (reservation_id, available, deadline, deadline + interval '30 seconds');
  insert into public.generation_daily_usage values (utc_today, available)
  on conflict (utc_day) do update set
    candidates_reserved = generation_daily_usage.candidates_reserved + excluded.candidates_reserved;
  return available::integer;
end
$$;

create function public.save_reserved_problem(reservation_id uuid, card jsonb)
returns boolean language plpgsql set search_path = ''
as $$
begin
  lock table public.generation_reservations in share row exclusive mode;
  lock table public.problems in share row exclusive mode;
  with saved as (
    insert into public.problems
    select candidate.*
    from jsonb_populate_record(null::public.problems, card) candidate
    join public.generation_reservations lease on lease.id = reservation_id
    where candidate.source = 'generated' and lease.slots > 0
      and lease.expires_at > clock_timestamp() and lease.deadline_at > clock_timestamp()
    on conflict do nothing
    returning 1
  )
  update public.generation_reservations
  set slots = slots - 1
  where id = reservation_id and exists (select 1 from saved);
  return found;
end
$$;

revoke all on function public.reserve_generation_slots(uuid, integer, integer, bigint, timestamptz),
  public.save_reserved_problem(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.reserve_generation_slots(uuid, integer, integer, bigint, timestamptz),
  public.save_reserved_problem(uuid, jsonb) to service_role;
