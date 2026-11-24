create table public.users (
  id text primary key,
  provider text not null,
  provider_name text,
  provider_first_name text,
  created_at timestamptz,
  profile_name text,
  country text,
  gender text,
  role text,
  industries text[],
  profile_seen boolean not null default false,
  show_first_name boolean not null default false,
  anonymous_spotter boolean not null default false
);

create table public.problems (
  id text primary key,
  dedupe_key text not null unique,
  text text not null,
  source text not null check (source in ('generated', 'community')),
  spotted_by text,
  user_id text,
  submission_id uuid
);

create index problems_source_idx on public.problems (source);

create table public.submissions (
  id uuid primary key,
  user_id text not null,
  text text not null,
  status text not null check (status in ('approved', 'rejected')),
  reason text,
  problem jsonb,
  show_first_name boolean not null default false,
  created_at timestamptz not null
);

create index submissions_user_created_idx on public.submissions (user_id, created_at desc);

create table public.reaction_votes (
  problem_id text not null,
  reaction text not null check (reaction in ('haveThisToo', 'like', 'repost')),
  browser_id text not null,
  primary key (problem_id, reaction, browser_id)
);

create table public.problem_reactions (
  problem_id text primary key,
  same_here_count bigint not null default 0,
  like_count bigint not null default 0,
  repost_count bigint not null default 0,
  legacy_same_here_count bigint not null default 0,
  legacy_like_count bigint not null default 0,
  legacy_ranked boolean not null default false,
  weighted_score double precision not null default 0
);

create table public.problem_daily_scores (
  utc_day integer not null,
  problem_id text not null,
  score double precision not null,
  primary key (utc_day, problem_id)
);

create table public.spotter_scores (
  user_id text primary key,
  points double precision not null
);

create table public.spotter_daily_scores (
  utc_day integer not null,
  user_id text not null,
  points double precision not null,
  primary key (utc_day, user_id)
);

create table public.redis_import (
  singleton boolean primary key check (singleton),
  snapshot_id text not null,
  imported_at timestamptz not null default now()
);

create function public.import_redis_snapshot(snapshot jsonb, digest text)
returns boolean language plpgsql set search_path = ''
as $$
declare
  existing text;
  relation text;
  populated boolean;
begin
  lock table public.redis_import in exclusive mode;
  select snapshot_id into existing from public.redis_import where singleton;
  if existing = digest then return false; end if;
  if existing is not null then raise exception 'A different Redis snapshot was already imported'; end if;

  foreach relation in array array['users', 'problems', 'submissions', 'reaction_votes',
    'problem_reactions', 'problem_daily_scores', 'spotter_scores', 'spotter_daily_scores']
  loop
    execute format('lock table public.%I in share row exclusive mode', relation);
    execute format('select exists (select 1 from public.%I)', relation) into populated;
    if populated then raise exception 'Target table % is not empty', relation; end if;
    execute format('insert into public.%1$I select * from jsonb_populate_recordset(null::public.%1$I, $1)', relation)
      using snapshot -> relation;
  end loop;
  insert into public.redis_import (singleton, snapshot_id) values (true, digest);
  return true;
end
$$;

create function public.sample_problems(pool_source text, sample_size integer)
returns setof public.problems
language sql volatile set search_path = ''
as $$
  select * from public.problems where source = pool_source order by random() limit sample_size;
$$;

create function public.save_problem(card jsonb)
returns boolean language plpgsql set search_path = ''
as $$
begin
  insert into public.problems select * from jsonb_populate_record(null::public.problems, card)
  on conflict do nothing;
  if found then return true; end if;
  if exists (select 1 from public.problems where dedupe_key = card ->> 'dedupe_key') then return false; end if;
  raise unique_violation using message = 'Problem ID already exists with a different dedupe key';
end
$$;

create function public.record_problem_reaction(card_id text, reaction_type text, voter_id text,
  vote_day integer, reaction_weight integer, ranking_weight double precision, spotter_id text)
returns boolean language plpgsql set search_path = ''
as $$
begin
  insert into public.reaction_votes values (card_id, reaction_type, voter_id)
  on conflict do nothing;
  if not found then return false; end if;

  insert into public.problem_reactions (problem_id, same_here_count, like_count, repost_count, weighted_score)
  values (card_id, (reaction_type = 'haveThisToo')::integer, (reaction_type = 'like')::integer,
    (reaction_type = 'repost')::integer, ranking_weight)
  on conflict (problem_id) do update set
    same_here_count = problem_reactions.same_here_count + excluded.same_here_count,
    like_count = problem_reactions.like_count + excluded.like_count,
    repost_count = problem_reactions.repost_count + excluded.repost_count,
    weighted_score = problem_reactions.weighted_score + excluded.weighted_score;

  insert into public.problem_daily_scores values (vote_day, card_id, reaction_weight)
  on conflict (utc_day, problem_id) do update set score = problem_daily_scores.score + excluded.score;

  if spotter_id is not null then
    insert into public.spotter_scores values (spotter_id, reaction_weight)
    on conflict (user_id) do update set points = spotter_scores.points + excluded.points;
    insert into public.spotter_daily_scores values (vote_day, spotter_id, reaction_weight)
    on conflict (utc_day, user_id) do update set points = spotter_daily_scores.points + excluded.points;
  end if;
  return true;
end
$$;

create function public.rank_problems(ranking_period text, today integer, previous_day_weight double precision,
  start_at integer, page_size integer)
returns table (id text, score double precision) language sql stable set search_path = ''
as $$
  with scores as (
    select problem_id, weighted_score + case when legacy_ranked then legacy_same_here_count + legacy_like_count * 3 else 0 end as value
    from public.problem_reactions
    where ranking_period = 'all' and (weighted_score > 0 or
      (legacy_ranked and (legacy_same_here_count > 0 or legacy_like_count > 0)))
    union all
    select problem_id, sum(problem_daily_scores.score * case
      when ranking_period = 'week' then power(2::double precision, (utc_day - today) / 7.0)
      when ranking_period = 'hot' and utc_day < today then previous_day_weight
      else 1 end)
    from public.problem_daily_scores
    where utc_day between today - case ranking_period when 'today' then 0 when 'hot' then 1 else 6 end and today
      and ranking_period in ('today', 'week', 'hot')
    group by problem_id
  )
  select problem_id, value from scores order by value desc, problem_id collate "C" desc
  offset start_at limit page_size;
$$;

create function public.rank_spotters(ranking_period text, today integer, max_rows integer)
returns table (id text, points double precision) language sql stable set search_path = ''
as $$
  with scores as (
    select user_id, spotter_scores.points as value from public.spotter_scores where ranking_period = 'all'
    union all
    select user_id, sum(spotter_daily_scores.points) from public.spotter_daily_scores
    where ranking_period = 'week' and utc_day between today - 6 and today group by user_id
  )
  select user_id, value from scores order by value desc, user_id collate "C" desc limit max_rows;
$$;

do $$
declare
  name text;
begin
  foreach name in array array['users', 'problems', 'submissions', 'reaction_votes',
    'problem_reactions', 'problem_daily_scores', 'spotter_scores', 'spotter_daily_scores', 'redis_import']
  loop
    execute format('alter table public.%I enable row level security', name);
    execute format('revoke all on public.%I from public, anon, authenticated', name);
    execute format('grant select, insert, update, delete on public.%I to service_role', name);
  end loop;
end
$$;

revoke all on function public.sample_problems(text, integer),
  public.save_problem(jsonb),
  public.import_redis_snapshot(jsonb, text),
  public.record_problem_reaction(text, text, text, integer, integer, double precision, text),
  public.rank_problems(text, integer, double precision, integer, integer),
  public.rank_spotters(text, integer, integer) from public, anon, authenticated;

grant execute on function public.sample_problems(text, integer),
  public.save_problem(jsonb),
  public.import_redis_snapshot(jsonb, text),
  public.record_problem_reaction(text, text, text, integer, integer, double precision, text),
  public.rank_problems(text, integer, double precision, integer, integer),
  public.rank_spotters(text, integer, integer) to service_role;
