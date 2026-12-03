"use strict";

const { send, fail, allowMethods, checkMutation, readJsonOrFail, clientIp } = require("./http");
const store = require("./store");
const { ID_PATTERN, findByIds } = require("./problems");
const { day, BROWSER_ID } = require("./engagement");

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
local history = redis.call("HMGET", KEYS[1], "day", "streak", "best")
local last = tonumber(history[1] or -2)
local streak = tonumber(history[2] or 0)
local best = tonumber(history[3] or 0)
local now = tonumber(ARGV[5])
redis.call("ZADD", KEYS[6], now, ARGV[7])
redis.call("ZREMRANGEBYSCORE", KEYS[6], "-inf", now - tonumber(ARGV[8]))
redis.call("EXPIRE", KEYS[6], 3600)
if today > last then
  if not history[1] then redis.call("HINCRBY", KEYS[7], ARGV[6], 1) end
  redis.call("HINCRBY", KEYS[8], ARGV[6], 1)
  redis.call("EXPIRE", KEYS[8], ARGV[4])
  if redis.call("EXISTS", KEYS[4]) == 1 and not history[1] then redis.call("INCR", KEYS[4]) end
  redis.call("INCR", KEYS[5])
  redis.call("EXPIRE", KEYS[5], ARGV[4])
  streak = (today == last + 1) and streak + 1 or 1
  best = math.max(best, streak)
  redis.call("HSET", KEYS[1], "day", today, "streak", streak, "best", best)
end
redis.call("EXPIRE", KEYS[1], ARGV[3])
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

async function handle(req, res) {
  if (!allowMethods(req, res, ["GET", "POST"])) return;
  const post = req.method === "POST";
  if (post && !checkMutation(req, res)) return;
  const body = post ? await readJsonOrFail(req, res) : null;
  if (post && !body) return;
  const browserId = post ? body.browserId : new URL(req.url, "http://x").searchParams.get("browserId");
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
    return send(res, 200, activity([last !== null && Number(last) >= today - 1 ? Number(streak) : 0,
      Number(best || 0), seenToday, seenTotal]));
  }
  const { problemId, problemIds } = body;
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
  const requested = [...new Set([...(problemIds || []), ...(problemId ? [problemId] : [])])];
  const ids = requested.length ? (await findByIds(requested)).filter(Boolean).map((card) => card.id) : [];
  if (problemId && !problemIds && !ids.length) return fail(res, 404, "problem_not_found");
  const result = await store.redis("EVAL", CHECK_IN, 8, key, daily, total, STATS_BROWSERS, `${STATS_ACTIVE}${today}`,
    STATS_LIVE, STATS_COUNTRIES, `${STATS_COUNTRIES_DAY}${today}`,
    today, "", RETENTION, DAILY_RETENTION, Date.now(), country(req), browserId.toLowerCase(), LIVE_MS, ...ids);
  send(res, 200, activity(result));
};

module.exports = Object.assign(handle, { STATS_BROWSERS, STATS_ACTIVE, STATS_LIVE, STATS_COUNTRIES, STATS_COUNTRIES_DAY, LIVE_MS });
