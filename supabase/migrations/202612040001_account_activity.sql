begin;

create table if not exists public.account_activity (
  user_id text not null references public.users(id) on delete cascade,
  source_id uuid not null,
  revision integer not null check (revision > 0),
  snapshot jsonb not null,
  primary key (user_id, source_id)
);

alter table public.account_activity enable row level security;
revoke all on public.account_activity from public, anon, authenticated;
grant select, insert, update on public.account_activity to service_role;

-- The app uses its own provider-prefixed IDs and HttpOnly Redis sessions.
-- PostgREST clients cannot access these rows; the API scopes every operation to the session owner.
create or replace function public.save_account_activity(owner_id text, contribution_id uuid,
  contribution_revision integer, contribution jsonb)
returns void language sql set search_path = '' as $$
  insert into public.account_activity as current_activity (user_id, source_id, revision, snapshot)
  values (owner_id, contribution_id, contribution_revision, contribution)
  on conflict (user_id, source_id) do update
    set revision = excluded.revision, snapshot = excluded.snapshot
    where current_activity.revision < excluded.revision;
$$;

revoke all on function public.save_account_activity(text, uuid, integer, jsonb) from public, anon, authenticated;
grant execute on function public.save_account_activity(text, uuid, integer, jsonb) to service_role;

commit;
