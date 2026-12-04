begin;

alter table public.users add column if not exists timezone text;

create table if not exists public.subscribers (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  user_id text references public.users(id) on delete set null,
  subscribed_weekly boolean not null default false,
  subscribed_streak boolean not null default false,
  confirmed boolean not null default false,
  confirm_token text unique,
  confirm_expires_at timestamptz,
  unsubscribe_token text not null unique,
  timezone text,
  last_streak_email_date date,
  consent_given_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists subscribers_email_lower_idx on public.subscribers (lower(email));
create unique index if not exists subscribers_user_id_idx on public.subscribers (user_id) where user_id is not null;
create index if not exists subscribers_weekly_idx on public.subscribers (confirmed, subscribed_weekly) where confirmed and subscribed_weekly;
create index if not exists subscribers_streak_idx on public.subscribers (confirmed, subscribed_streak) where confirmed and subscribed_streak;

create table if not exists public.email_events (
  id uuid primary key default gen_random_uuid(),
  resend_id text,
  email_type text not null check (email_type in ('weekly', 'streak', 'confirm')),
  subscriber_id uuid references public.subscribers(id) on delete set null,
  campaign_key text,
  event_type text not null check (event_type in ('sent', 'delivered', 'opened', 'clicked', 'bounced', 'complained', 'visit')),
  metadata jsonb,
  created_at timestamptz not null default now()
);

create index if not exists email_events_resend_id_idx on public.email_events (resend_id) where resend_id is not null;
create index if not exists email_events_type_created_idx on public.email_events (event_type, created_at desc);

create table if not exists public.weekly_digest_config (
  week_key text primary key,
  featured_problem_id text,
  sent_at timestamptz,
  sent_count integer not null default 0,
  updated_at timestamptz not null default now()
);

do $$
declare
  name text;
begin
  foreach name in array array['subscribers', 'email_events', 'weekly_digest_config']
  loop
    execute format('alter table public.%I enable row level security', name);
    execute format('revoke all on public.%I from public, anon, authenticated', name);
    execute format('grant select, insert, update, delete on public.%I to service_role', name);
  end loop;
end
$$;

commit;
