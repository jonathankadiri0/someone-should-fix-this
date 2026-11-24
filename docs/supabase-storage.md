# Supabase storage

The dashboard will show problem cards in `problems`, accounts and private profile details in `users`, and approved and rejected contributions in `submissions`. The app does not request or save Google email addresses or passwords. Its account rows can contain a provider name, first name, and details the user enters in their profile. These are private tables, not public API resources. Public first-name attribution still depends on the existing card and leaderboard settings.

## Data inventory

| Redis data | Current use | Destination |
| --- | --- | --- |
| `problems:generated`, `problems:community` | Hashes of stable problem ID to text, read by ID or randomly sampled for the feed. | `problems`, with a source column. Bundled seed cards remain in the repo. |
| `problems:index` | Hash of dedupe key to card metadata, including optional attribution, account and submission IDs. | Unique dedupe key and metadata on `problems`. |
| `user:*` | Profile and provider identity hashes updated by sign-in and profile APIs. | `users`. |
| `submission:*`, `submissions:user:*` | All recorded moderation outcomes as JSON; list of the latest 100 IDs by user. | `submissions`, with a per-user timestamp index replacing the list. |
| `reactions:voters:*`, `engagement:voters:*` | Unique browser and reaction markers per card, including legacy would-pay markers. | `reaction_votes`; translate would-pay markers to like and deduplicate. |
| `reactions:haveThisToo`, `reactions:wouldPay`, `reactions:rank`, `engagement:legacy:like`, `engagement:reactions:*`, `engagement:score:all` | Legacy and live counters and cumulative weighted scores. Legacy history cannot be inferred reliably from the votes alone. | `problem_reactions`, preserving both old and new counters and cumulative scores. |
| `engagement:spotters:all`, `engagement:spotters:<day>`, `engagement:score:day:<day>` | All-time spotter points and short-lived daily buckets for recent rankings. | `spotter_scores`, `spotter_daily_scores`, and `problem_daily_scores`; copy surviving daily buckets so recent rankings carry over. |
| `engagement:cache:*` | Derived short-lived ranking caches. | No copy; rankings can be rebuilt from scores. |
| `gen:day:*`, `gen:leases` | UTC generation quota and short-lived pool reservations. | `generation_daily_usage` and `generation_reservations`; cut over with generation disabled, without copying leases or quota counters. |
| `session:*`, `rl:*`, `engagement:activity:*` | Expiring sessions, rate limits, and browser activity (daily seen set: 2 days; streak and total seen: 400 days). | Redis; no copy. |

Generation uses the same 180-card target and 8-second deadline by default. In Supabase mode, each request leases its own slots against the available pool room and the UTC cap. The database checks both the lease and the deadline at insert time and consumes a slot in the same statement. Generation stays off unless `GENERATION_DAILY_CAP` is set.

Switching back to Redis restores Redis-backed reads, not the writes accepted while Supabase was active. Keep the Redis copy, but plan a write freeze during the snapshot/cutover and a reconciliation procedure for any rollback after accepting writes.

## Rehearsal and cutover

- Leave `DATA_BACKEND` unset or set it to `redis` to keep the current app unchanged. In Supabase mode, Redis credentials are still required for sessions and limits.
- Apply the SQL migration to the authorized Supabase project. Set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` server-side only. The tables and RPCs are not available to anonymous or authenticated browser clients.
- Read the Redis snapshot with a read-only token assigned to `KV_REST_API_TOKEN`: `node scripts/migrate-redis-to-supabase.js`. This reports counts and a digest without contacting Supabase.
- After freezing writes, run `node scripts/migrate-redis-to-supabase.js --apply --target https://<project-ref>.supabase.co`. The script verifies the target against `SUPABASE_URL`. Import is atomic into empty tables, and retrying the exact snapshot is a no-op. A different snapshot cannot overwrite an imported database.
- Verify counts and rehearse the app with `DATA_BACKEND=supabase` before approving a production switch. High-traffic sites may need a batched snapshot approach; the current script sends this app's full dataset in one request.
- The existing manual Redis clean-up scripts are not Supabase maintenance tools. Use the feed's on-demand generator rather than the Redis-only `scripts/top-up-generated.js` after cutover.
- For local integration testing, apply the SQL migration to disposable Postgres with the `anon`, `authenticated`, and `service_role` roles, expose it through local PostgREST, and run `TEST_POSTGREST_URL=http://localhost:<rest-port> KV_REST_API_URL=http://localhost:<redis-rest-port> KV_REST_API_TOKEN=<local-token> node --test scripts/test-supabase.js`. The test seeds disposable Redis and writes to the disposable Postgres instance.

### Refresh after QA

Preview votes, sign-ins, and submissions are test data. Do not cut over to the QA snapshot. After cutover is approved, stop QA writes, pause production writes to the Redis-backed data being moved, and keep generation off. Take a fresh read-only Redis dry run and save its counts and digest. Export the QA data if it needs to be retained.

In the Table Editor's project, confirm the project ref is the approved destination, verify the import marker is the QA snapshot's digest, and run the following in its SQL Editor **only before any production Supabase writes**:

```sql
begin;
truncate table public.problems, public.users, public.submissions,
  public.reaction_votes, public.problem_reactions, public.problem_daily_scores,
  public.spotter_scores, public.spotter_daily_scores, public.redis_import,
  public.generation_daily_usage, public.generation_reservations;
commit;
```

This removes the preview data and the previous import marker, not the tables or the Redis source. With writes still paused, rerun the explicit-target `--apply` command and compare every imported count and the digest with the fresh dry run. Keep the live site on Redis if the verification fails.
