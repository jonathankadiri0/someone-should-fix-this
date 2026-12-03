create table if not exists public.comments (
  id uuid primary key default gen_random_uuid(),
  problem_id text not null,
  user_id text not null,
  body text not null check (char_length(body) between 1 and 500),
  created_at timestamptz not null default now(),
  deleted boolean not null default false,
  report_count integer not null default 0
);

create index if not exists comments_problem_created_idx on public.comments (problem_id, created_at desc);

create table if not exists public.comment_reports (
  comment_id uuid not null references public.comments (id) on delete cascade,
  reporter text not null,
  primary key (comment_id, reporter)
);

-- Visible comments per card, for the count badge.
create or replace function public.count_comments(problem_ids text[])
returns table (problem_id text, total bigint)
language sql stable set search_path = ''
as $$
  select c.problem_id, count(*) from public.comments c
  where c.problem_id = any(problem_ids) and not c.deleted and c.report_count < 3
  group by c.problem_id;
$$;

-- One report per reporter: null when the comment is missing or deleted, false when already reported.
create or replace function public.report_comment(target_id uuid, reporter_id text)
returns boolean language plpgsql set search_path = ''
as $$
begin
  perform 1 from public.comments where id = target_id and not deleted for update;
  if not found then return null; end if;
  insert into public.comment_reports (comment_id, reporter) values (target_id, reporter_id)
    on conflict do nothing;
  if not found then return false; end if;
  update public.comments set report_count = report_count + 1 where id = target_id;
  return true;
end
$$;

alter table public.comments enable row level security;
alter table public.comment_reports enable row level security;
revoke all on public.comments, public.comment_reports from public, anon, authenticated;
grant select, insert, update, delete on public.comments, public.comment_reports to service_role;

revoke all on function public.count_comments(text[]), public.report_comment(uuid, text)
  from public, anon, authenticated;
grant execute on function public.count_comments(text[]), public.report_comment(uuid, text) to service_role;
