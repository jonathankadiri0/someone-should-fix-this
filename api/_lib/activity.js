"use strict";

const { send, fail, allowMethods, checkMutation, readJsonOrFail, clientIp } = require("./http");
const store = require("./store");
const { ID_PATTERN, findByIds } = require("./problems");
const { day, BROWSER_ID } = require("./engagement");
const auth = require("./auth");
const data = require("./supabase-data");
const signupCard = require("./signup-card");
const funnel = require("./funnel");
const { summarizeProgress } = require("../../activity-progress");

const WINDOW_SECONDS = 600;
const PER_WINDOW = 180;
const RETENTION = 400 * 86400;
const DAILY_RETENTION = 2 * 86400;
const STATS_BROWSERS = "stats:browsers";
const STATS_ACTIVE = "stats:active:";
// Owner stats: who is on the site right now, and visitor countries (country code only, from Vercel's edge).
const STATS_LIVE = "stats:live";
const STATS_COUNTRIES = "stats:countries";
const STATS_COUNTRIES_DAY = "stats:countries:";
const LIVE_MS = 5 * 60 * 1000;
// The site batches the cards a visitor has seen into one check-in, to save calls.
const MAX_BATCH = 50;

const CHECK_IN = `
local today = tonumber(ARGV[1])
local history = redis.call("HMGET", KEYS[1], "day", "streak", "best", "visitsDay")
local last = tonumber(history[1] or -2)
local visit = tonumber(history[4] or history[1] or -2)
local streak = tonumber(history[2] or 0)
local best = tonumber(history[3] or 0)
local now = tonumber(ARGV[5])
redis.call("ZADD", KEYS[6], now, ARGV[7])
redis.call("ZREMRANGEBYSCORE", KEYS[6], "-inf", now - tonumber(ARGV[8]))
redis.call("EXPIRE", KEYS[6], 3600)
if today > visit then
  if visit == -2 then redis.call("HINCRBY", KEYS[7], ARGV[6], 1) end
  redis.call("HINCRBY", KEYS[8], ARGV[6], 1)
  redis.call("EXPIRE", KEYS[8], ARGV[4])
  if redis.call("EXISTS", KEYS[4]) == 1 and visit == -2 then redis.call("INCR", KEYS[4]) end
  redis.call("INCR", KEYS[5])
  redis.call("EXPIRE", KEYS[5], ARGV[4])
  redis.call("HSET", KEYS[1], "visitsDay", today)
end
redis.call("EXPIRE", KEYS[1], ARGV[3])
if ARGV[2] == "visit" then return {} end
if today > last then
  streak = (today == last + 1) and streak + 1 or 1
  best = math.max(best, streak)
  redis.call("HSET", KEYS[1], "day", today, "streak", streak, "best", best)
end
if #ARGV >= 9 then
  for i = 9, #ARGV do
    redis.call("SADD", KEYS[2], ARGV[i])
    redis.call("SADD", KEYS[3], ARGV[i])
  end
  redis.call("EXPIRE", KEYS[2], ARGV[4])
end
redis.call("EXPIRE", KEYS[3], ARGV[3])
return {streak, best, redis.call("SCARD", KEYS[2]), redis.call("SCARD", KEYS[3])}
`;

function country(req) {
  const code = String(req.headers?.["x-vercel-ip-country"] || "").toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : "??";
}

function activity([streak, best, seenToday, seenTotal]) {
  return { streak, best, seenToday, seenTotal };
}

function validSnapshot(snapshot, today) {
  if (typeof snapshot?.id !== "string" || !BROWSER_ID.test(snapshot.id)) return false;
  const { revision, total, days, reactions, legacy } = snapshot;
  if (!Number.isInteger(revision) || revision < 1 || revision > 2147483647
    || !Number.isSafeInteger(total) || total < 0 || !days || typeof days !== "object" || Array.isArray(days)
    || !Array.isArray(reactions) || reactions.some((vote) => typeof vote !== "string"
      || !/^[a-f0-9]{16}:(haveThisToo|like|repost)$/.test(vote))) return false;
  if (legacy !== undefined && (!Number.isSafeInteger(legacy?.last) || legacy.last < 0 || legacy.last > today + 1
    || !Number.isSafeInteger(legacy.streak) || legacy.streak < 1 || legacy.streak > legacy.last + 1
    || !Number.isSafeInteger(legacy.best) || legacy.best < legacy.streak || legacy.best > legacy.last + 1
    || ((legacy.otherLast !== undefined || legacy.importedOn !== undefined)
      && (!Number.isSafeInteger(legacy.otherLast) || Math.abs(legacy.otherLast - legacy.last) > 1
        || !Number.isSafeInteger(legacy.importedOn) || legacy.importedOn < 0 || legacy.importedOn > today + 1)))) return false;
  const dates = Object.entries(days);
  return dates.every(([date, count]) => /^\d{5}$/.test(date) && Number(date) <= today + 1
    && Number.isSafeInteger(count) && count > 0)
    && dates.reduce((sum, [, count]) => sum + count, 0) === total;
}

async function accountProgress(req, res, body, query) {
  const user = await auth.currentUser(req);
  if (!user) return fail(res, 401, "sign_in_required");
  const today = Number(body ? body.localDay : query.get("localDay"));
  if (!Number.isInteger(today) || Math.abs(today - day()) > 1) return fail(res, 400, "invalid_local_day");
  const key = `engagement:account-activity:${user.id}`;
  if (body) {
    const { snapshot, owner } = body;
    if (owner !== auth.publicUser(user).id) return fail(res, 403, "wrong_account");
    if (!validSnapshot(snapshot, today)) return fail(res, 400, "invalid_progress");
    if (!(await store.underLimit(`account-activity:${user.id}`, PER_WINDOW, WINDOW_SECONDS))) {
      return fail(res, 429, "rate_limited");
    }
    const { revision, total, days, reactions, legacy } = snapshot;
    const id = snapshot.id.toLowerCase();
    const contribution = { revision, total, days, reactions, legacy };
    if (data.enabled) {
      await data.rpc("save_account_activity", { owner_id: user.id, contribution_id: id,
        contribution_revision: revision, contribution });
    } else {
      await store.redis("EVAL", `
        local current = redis.call("HGET", KEYS[1], ARGV[1])
        if not current or cjson.decode(current).revision < tonumber(ARGV[2]) then
          redis.call("HSET", KEYS[1], ARGV[1], ARGV[3])
        end
      `, 1, key, id, revision, JSON.stringify(contribution));
    }
  }
  let sources;
  if (data.enabled) {
    sources = [];
    for (let offset = 0; ; offset += 1000) {
      const rows = await data.result(data.table("account_activity").select("snapshot")
        .eq("user_id", user.id).order("source_id").range(offset, offset + 999));
      sources.push(...rows.map((row) => row.snapshot));
      if (rows.length < 1000) break;
    }
  } else {
    sources = (await store.redis("HVALS", key) || []).map((value) => JSON.parse(value));
  }
  send(res, 200, summarizeProgress(sources, today));
}

async function handle(req, res) {
  if (!allowMethods(req, res, ["GET", "POST"])) return;
  const post = req.method === "POST";
  if (post && !checkMutation(req, res)) return;
  const body = post ? await readJsonOrFail(req, res) : null;
  if (post && !body) return;
  const query = new URL(req.url, "http://x").searchParams;
  const mode = query.get("mode");
  if (mode === "progress" || mode === "signup-card") {
    if (!store.configured()) return fail(res, 503, "storage_unavailable");
    if (mode === "progress") return accountProgress(req, res, body, query);
    if (!allowMethods(req, res, ["POST"])) return;
    if (!signupCard.validPrompt(body.prompt) || !signupCard.EVENTS.slice(0, 2).includes(body.event)) {
      return fail(res, 400, "invalid_event");
    }
    if (!(await store.underLimit(`signup-card:${clientIp(req)}`, PER_WINDOW, WINDOW_SECONDS))) {
      return fail(res, 429, "rate_limited");
    }
    await signupCard.log(body.prompt, body.event);
    return send(res, 204);
  }
  const browserId = post ? body.browserId : query.get("browserId");
  if (typeof browserId !== "string" || !BROWSER_ID.test(browserId)) return fail(res, 400, "invalid_browser_id");
  if (!store.configured()) return fail(res, 503, "storage_unavailable");
  const today = day();
  const key = `engagement:activity:${browserId.toLowerCase()}`;
  const daily = `${key}:seen:${today}`;
  const total = `${key}:seen:all`;
  if (!post) {
    const [[last, streak, best], seenToday, seenTotal] = await Promise.all([
      store.redis("HMGET", key, "day", "streak", "best"),
      store.redis("SCARD", daily),
      store.redis("SCARD", total)
    ]);
    const summary = activity([last !== null && Number(last) >= today - 1 ? Number(streak) : 0,
      Number(best || 0), seenToday, seenTotal]);
    if (query.get("legacy") === "1" && last !== null) {
      summary.legacy = { last: Number(last), streak: Number(streak), best: Number(best) };
    }
    return send(res, 200, summary);
  }
  if (mode === "ask") {
    if (!(await store.underLimit(`activity:${clientIp(req)}`, PER_WINDOW, WINDOW_SECONDS))) return fail(res, 429, "rate_limited");
    await funnel.track(["ask"], browserId.toLowerCase());
    return send(res, 204);
  }
  const { problemId, problemIds, visitOnly, seen } = body;
  if (problemId !== undefined && (typeof problemId !== "string" || !ID_PATTERN.test(problemId))) {
    return fail(res, 400, "invalid_problem_id");
  }
  if (problemIds !== undefined && (!Array.isArray(problemIds) || problemIds.length > MAX_BATCH
    || problemIds.some((id) => typeof id !== "string" || !ID_PATTERN.test(id)))) {
    return fail(res, 400, "invalid_problem_id");
  }
  if (!(await store.underLimit(`activity:${clientIp(req)}`, PER_WINDOW, WINDOW_SECONDS))) {
    return fail(res, 429, "rate_limited");
  }
  const requested = visitOnly === true ? [] : [...new Set([...(problemIds || []), ...(problemId ? [problemId] : [])])];
  const ids = requested.length ? (await findByIds(requested)).filter(Boolean).map((card) => card.id) : [];
  if (visitOnly !== true && problemId && !problemIds && !ids.length) return fail(res, 404, "problem_not_found");
  const result = await store.redis("EVAL", CHECK_IN, 8, key, daily, total, STATS_BROWSERS, `${STATS_ACTIVE}${today}`,
    STATS_LIVE, STATS_COUNTRIES, `${STATS_COUNTRIES_DAY}${today}`,
    today, visitOnly === true ? "visit" : "", RETENTION, DAILY_RETENTION, Date.now(), country(req), browserId.toLowerCase(), LIVE_MS, ...ids);
  // The site keeps progress locally, so a check-in says how many cards this visit has shown.
  const depth = visitOnly === true ? (Number.isInteger(seen) && seen > 0 ? seen : 0) : result[2];
  await funnel.track(funnel.depthSteps(depth), browserId.toLowerCase());
  if (visitOnly === true) return send(res, 204);
  send(res, 200, activity(result));
};

module.exports = Object.assign(handle, { STATS_BROWSERS, STATS_ACTIVE, STATS_LIVE, STATS_COUNTRIES, STATS_COUNTRIES_DAY, LIVE_MS });
