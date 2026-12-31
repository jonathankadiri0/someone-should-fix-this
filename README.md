# Someone Should Fix This

**Find a real problem worth solving.** → [someoneshouldfix.com](https://someoneshouldfix.com)

Most new products are built solution-first: things nobody asked for.
Someone Should Fix This flips that. It's a phone-first, endless feed of real,
everyday problems. Swipe through them, react with "Same here" or "I'd pay for a
fix", submit problems you've spotted, and pick one to build.

- **Discover**: swipe an endless deck of problems
- **Top**: see which problems people would actually pay to have fixed
- **Spotters**: a leaderboard of people who submit problems the community backs
- **Share**: every problem has its own link and social preview card

[![License: MIT](https://img.shields.io/badge/License-MIT-purple.svg)](LICENSE)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-purple.svg)](CONTRIBUTING.md)

## Contributing

It's a project about fixing things, so it should be fixable by anyone. Check out
issues labelled [`good first issue`](https://github.com/jonathankadiri0/someone-should-fix-this/labels/good%20first%20issue)
and read [CONTRIBUTING.md](CONTRIBUTING.md) to get set up. You don't need to
write code to help: you can also send in a problem on the site or add one to
`content/problems.txt`.

## Tech stack

Plain HTML, CSS and JavaScript (no framework, no build step) on Vercel, with
Node serverless functions in `/api`, Supabase (Postgres) for storage,
Google/GitHub/email sign-in, and Claude for checking submitted problems.

---

# Developer reference

## Run locally

From the repository root, run `python3 -m http.server` and open
<http://localhost:8000>. Or run `npx serve .` and open the URL it prints.

## Add or update problems

1. Edit `content/problems.txt`. To update a problem, change only the text after
   the tab and keep the ID before it; shares and reactions use that ID. To add
   a problem, append its statement on a new line without an ID.
2. From the repository root, run `node scripts/build-problems.js` to regenerate
   `seed-problems.json` (ID and text records) and `problems.json` (the legacy
   text-only list). The script saves IDs for new statements into the source file
   and rejects duplicate IDs or statements.
3. Commit `content/problems.txt`, `seed-problems.json`, and `problems.json`. Push your branch and
   open a pull request to `main`.
4. Merge the pull request into `main`. Vercel deploys it to production
   automatically, with no build step. In the Vercel project's **Deployments**
   page, check that the production deployment for the merge is **Ready**. Then
   open [the live site](https://someone-should-fix-this.vercel.app/) and confirm
   your new problem is listed in the live [`problems.json`](https://someone-should-fix-this.vercel.app/problems.json).
   If you need to deploy manually, see [Redeploy](#redeploy) for `vercel --prod`.

## Redeploy

The Vercel project automatically deploys changes to its production branch,
`main`. There is no build step on Vercel; it serves the committed static files,
including `problems.json`.

For a manual production deploy, check out the latest `main`, make sure the
Vercel CLI is signed in and the working directory is linked to the right
project, then run `vercel --prod` from the repository root.

## Generated problems, accounts and submissions (`/api`)

The `/api` folder holds Vercel functions in plain Node. Only the social card image requires an npm dependency.

- `GET /api/problems?count=10` returns `{problems:[{id,text,source}]}`, where `source` is `seed`, `community` or `generated`. It serves stored and seed cards by default. If generation is enabled (`GENERATION_DAILY_CAP`), requests top the generated pool up to `GENERATION_POOL_TARGET`.
- `GET /api/auth/google?return=/path` signs in with Google (callback `/api/auth/google/callback`), using an HttpOnly session cookie; `POST /api/auth/logout` and `GET /api/auth/me` (`{user:{name,provider,profileComplete}}`) go with it.
- `GET`/`PUT /api/profile` read and save the optional profile: `name` and `role` (strings up to 100 chars), `country` (ISO 3166-1 alpha-2 code such as `IE`), `gender` (`female`, `male`, `non_binary` or `prefer_not_to_say`) and `industries` (up to 10 strings of up to 40 chars). `name` is required (`400 {error:"profile_required", missing}`), the rest nullable; until it is saved, `profileComplete` is false and `POST /api/submissions` returns `403 profile_incomplete`.
- `POST /api/submissions {text, accountId, showFirstName?}` requires sign-in and returns `{status, reason, problem}`. Send the `user.id` from `GET /api/auth/me` as `accountId`; anonymous-only callers may omit both attribution fields. A mismatched account returns `409 account_changed` before checks or writes. The AI check runs after pre-checks and duplicate lookup; it also decides whether the text is a valid business problem. An approved problem joins the pool straight away. If an approved problem is over 18 words, the same check returns a tighter wording that keeps who has the problem, what it costs them and the cause; it is published only if it passes the pre-checks and is genuinely shorter, the response adds `shortened: true`, and the submission record keeps the original text.
- Share `/p/<id>` to show a problem with social preview metadata and a PNG served at `/api/og/<id>`.

### Engagement API

Use a stable UUID per browser. All days and streak boundaries use UTC.

| Endpoint | Response |
| --- | --- |
| `POST /api/reactions` with `{problemId, reaction, browserId}` | `{counted, counts:{haveThisToo,like,repost}, score}`. Each reaction can count once per problem per browser. `wouldPay` is an input-only alias and uses the same vote as `like`. |
| `GET /api/reactions?ids=<comma-separated IDs>` | `{counts}` keyed by problem ID, each with `{haveThisToo,like,repost,score}`. Send 1–20 IDs. Unvoted IDs return zeroes. |
| `GET /api/reactions/top` | `{problem, counts}` for the highest overall score, or `problem:null` with zero counts. Counts include the score. |
| `GET /api/leaderboard?period=today\|week\|all&limit=20` | `{items:[{problem,counts,score}]}`, ranked by the period score. The `counts` object is the lifetime card snapshot, including its overall score. Default period is `all`. |
| `GET /api/hot?limit=5` | `{items:[{problem,counts,score}]}`. From up to 100 recent gain leaders, ranks roughly the last 24 hours' weighted gains divided by one plus the overall score. A fraction of yesterday's UTC bucket estimates the rolling window; the returned score is overall. |
| `GET /api/spotters?period=week\|all` | `{items:[{firstName,points}]}`, up to 20. Each counted “I'd pay for a fix” reaction (`like`) earns the community card's submitter 3 points; seed and generated cards earn none. |
| `POST /api/activity` with `{browserId, problemId?}` or `GET /api/activity?browserId=<uuid>` | `{streak,best,seenToday,seenTotal}`. A POST records a check-in and optionally a distinct card view; a GET only reads. A repeated view never increases the same day's count or the browser's lifetime distinct count. The same card on a different day counts once on that day. Activity expires after 400 days without a check-in. |

“I’d pay for a fix” reactions weigh 3, “Same here” weighs 1, and reposts weigh 2. Raw counts do not fade. Scores halve every seven UTC days; the weekly window is today plus the previous six days. Rankings omit removed cards and may cache aggregates briefly. Legacy reactions have no timestamps; they contribute to overall scores from the scoring cutover (2026-11-24 UTC), not historical daily or weekly boards, and do not retroactively award spotter points.

The API reads old `wouldPay` counts and voter markers before migration. For a dedicated Redis store whose old writers have been retired, `node scripts/migrate-likes.js --apply` moves the old counts to the legacy-like ledger and copies canonical voter markers; reruns do not double count. **Do not run this against production or a preview sharing its store.**

Environment variables are set in Vercel → Project → Settings → Environment Variables:

| Variable | Purpose |
| --- | --- |
| `ANTHROPIC_API_KEY` | Generation and submission checks. Without it, the site serves the stored pool and seed problems. |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` | Upstash Redis, set when the store is connected to the project. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google sign-in (OAuth Web client). Register `https://<host>/api/auth/google/callback` for each host that signs people in. |
| `TEST_SIGNIN_SECRET` | Preview only, never Production. Turns on `POST /api/auth/test-signin {secret}`, which signs in a fixed QA test user on Preview deploys. |
| `ANTHROPIC_MODEL` | Optional. Defaults to `claude-haiku-4-5`. |
| `GENERATION_DAILY_CAP` | Optional. Defaults to 0 (off). Set a positive integer to allow up to that many generation candidates per UTC day across all users. |
| `GENERATION_POOL_TARGET` | Optional. Defaults to 180. While the generated pool holds fewer problems than this and the daily cap allows, feed requests generate new ones to top it up. |
| `GENERATION_DEADLINE_MS` | Optional. Defaults to 8000. Total time a feed request may spend generating, de-duplicating and checking new problems before it serves the stored pool. |
| `SUBMISSIONS_PER_HOUR` | Optional. The limit per account, default 10. |
| `SUBMISSION_CHECK_DAILY_CAP` | Optional. Maximum Anthropic submission checks across all accounts each UTC day, default 1000. Set to 0 to turn off paid submission checks. |
| `SHARE_CARD_DOMAIN` | Optional custom hostname printed on share cards, without a scheme or path. If unset, no domain is printed. Vercel hostnames are not printed. |

Public read limits at the origin, per IP per minute: 120 feed, 180 rankings
(including hot, top and spotters), 90 OG images, and 180 share pages. For
protection before Functions or Redis, configure Vercel Firewall rate limits
for these routes as well, including their direct API aliases. Public
problem rankings, share pages and OG images have CDN TTLs of 30, 60 and 300
seconds, respectively; card removals may take that long to disappear from the CDN.
Top spotters responses aren’t cached, so a new request reflects changes to
leaderboard anonymity.

### Remove a problem

```sh
vercel env pull .env.local
node --env-file=.env.local scripts/remove-problem.js "Exact problem text, or its id"
```

This removes a community or generated problem from the live pool straight away.
To remove a seed problem, delete its ID and text row from `content/problems.txt`,
regenerate both catalogs, and redeploy. If removing a seed from the original
published catalog, also remove its ID from `publishedSeedIds` in `scripts/test-api.js`.

### Test the API locally

Run `npm ci` first. Use a fresh disposable local Redis instance for each test run.

```sh
docker run -d -p 6379:6379 redis:7
docker run -d -p 8079:80 -e SRH_MODE=env -e SRH_TOKEN=localtoken -e SRH_CONNECTION_STRING=redis://172.17.0.1:6379 hiett/serverless-redis-http
KV_REST_API_URL=http://localhost:8079 KV_REST_API_TOKEN=localtoken node scripts/test-api.js
```

The test stubs Anthropic, so it costs nothing. Set `OG_SAMPLE_PATH` to save the preview PNG.

## Known issues

- Share card images use bundled fonts. If a first name contains a character those fonts don’t support, the image omits the byline.
- Chinese, Japanese, and Korean first names in “Spotted by” may appear as boxes on devices without a font for those characters. The API and share card image are unaffected.
- A generated card whose save to the pool has already started when the generation deadline passes can still be saved just after the feed has fallen back to stored cards. It has passed every check and stays within the pool target.
