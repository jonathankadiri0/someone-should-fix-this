"use strict";

const { randomUUID } = require("node:crypto");
const store = require("./store");
const data = require("./supabase-data");
const { findByIds, findExisting } = require("./problems");
const { DAY_MS, DAY_TTL, WEIGHTS, EPOCH, day, decay } = require("./engagement");

const TYPES = Object.keys(WEIGHTS);
const HASHES = TYPES.map((type) => `engagement:reactions:${type}`);
const OLD_HAVE = "reactions:haveThisToo";
const OLD_PAY = "reactions:wouldPay";
const OLD_RANK = "reactions:rank";
const MIGRATED_LIKES = "engagement:legacy:like";
const ALL = "engagement:score:all";
const ALL_CACHE_READY = "engagement:cache:all:ready";
const DAILY = "engagement:score:day:";
const SPOTTERS = "engagement:spotters:";
const PAGE_SIZE = 40;
const CACHE_SECONDS = 30;

const RECORD = `
local counted = 0
local marker = ARGV[1] .. ":" .. ARGV[2]
local legacy = ARGV[1] == "like" and "wouldPay:" .. ARGV[2] or marker
if redis.call("SISMEMBER", KEYS[2], legacy) == 0 then
  counted = redis.call("SADD", KEYS[1], marker)
end
if counted == 1 then
  redis.call("HINCRBY", KEYS[3], ARGV[3], 1)
  redis.call("ZINCRBY", KEYS[4], ARGV[5], ARGV[3])
  redis.call("ZINCRBY", KEYS[5], ARGV[4], ARGV[3])
  redis.call("EXPIRE", KEYS[5], ARGV[6])
  redis.call("DEL", KEYS[8])
  if ARGV[7] ~= "" then
    redis.call("ZINCRBY", KEYS[6], ARGV[4], ARGV[7])
    redis.call("ZINCRBY", KEYS[7], ARGV[4], ARGV[7])
    redis.call("EXPIRE", KEYS[7], ARGV[6])
  end
end
return counted
`;

const READ = `
local rows = {}
for i, id in ipairs(ARGV) do
  local have = tonumber(redis.call("HGET", KEYS[1], id) or 0)
  local pay = tonumber(redis.call("HGET", KEYS[2], id) or 0)
  local migrated = tonumber(redis.call("HGET", KEYS[3], id) or 0)
  rows[i] = {have, pay + migrated, redis.call("HGET", KEYS[4], id) or 0,
    redis.call("HGET", KEYS[5], id) or 0, redis.call("HGET", KEYS[6], id) or 0,
    redis.call("ZSCORE", KEYS[7], id) or 0}
end
return rows
`;

function legacyWeight(have, like) {
  return have * WEIGHTS.haveThisToo + like * WEIGHTS.like;
}

async function read(ids, today = day()) {
  if (!ids.length) return {};
  const rows = data.enabled ? await data.readReactionRows(ids) :
    await store.redis("EVAL", READ, 7, OLD_HAVE, OLD_PAY, MIGRATED_LIKES, ...HASHES, ALL, ...ids);
  const factor = decay(today - EPOCH);
  return Object.fromEntries(ids.map((id, i) => {
    const [oldHave, oldLike, have, like, repost, all] = rows[i].map(Number);
    return [id, { haveThisToo: oldHave + have, like: oldLike + like, repost,
      score: Number(((legacyWeight(oldHave, oldLike) + all) * factor).toFixed(6)) }];
  }));
}

async function record(problem, reaction, browserId) {
  const { id, source, text } = problem;
  const today = day();
  const weight = WEIGHTS[reaction];
  let spotter = "";
  if (reaction === "like" && source === "community") {
    const row = await findExisting(text);
    if (row?.id === id && row.source === source) spotter = row.userId || "";
  }
  const rankingWeight = weight / decay(today - EPOCH);
  const counted = data.enabled ? await data.recordReaction(id, reaction, browserId, today, weight, rankingWeight, spotter) :
    await store.redis("EVAL", RECORD, 8, `engagement:voters:${id}`, `reactions:voters:${id}`,
    HASHES[TYPES.indexOf(reaction)], ALL, DAILY + today, SPOTTERS + "all", SPOTTERS + today, ALL_CACHE_READY,
    reaction, browserId, id, weight, rankingWeight, DAY_TTL, spotter);
  const { score, ...counts } = (await read([id], today))[id];
  return { counted: counted === 1 || counted === true, counts, score };
}

const BUILD_LEGACY_PAGE = `
local rows = {}
for _, id in ipairs(ARGV) do
  local have = tonumber(redis.call("HGET", KEYS[1], id) or 0)
  local pay = tonumber(redis.call("HGET", KEYS[2], id) or 0)
  local migrated = tonumber(redis.call("HGET", KEYS[3], id) or 0)
  rows[#rows + 1] = have
  rows[#rows + 1] = pay + migrated
end
return rows
`;
const BUILD_CACHE = `
if redis.call("EXISTS", KEYS[1]) == 0 then
  local n = redis.call("ZUNIONSTORE", KEYS[2], ARGV[2], unpack(ARGV, 3))
  if n > 0 then redis.call("EXPIRE", KEYS[2], ARGV[1]) end
  redis.call("SET", KEYS[1], "1", "EX", ARGV[1])
end
return KEYS[2]
`;

async function legacyKey() {
  const key = "engagement:cache:legacy";
  const ready = key + ":ready";
  if (await store.redis("EXISTS", ready)) return key;
  const temp = key + ":" + randomUUID();
  for (let start = 0; ; start += PAGE_SIZE) {
    const ids = await store.redis("ZREVRANGE", OLD_RANK, start, start + PAGE_SIZE - 1);
    if (!ids.length) break;
    const counts = await store.redis("EVAL", BUILD_LEGACY_PAGE, 3, OLD_HAVE, OLD_PAY, MIGRATED_LIKES, ...ids);
    const values = ids.flatMap((id, i) => {
      const score = legacyWeight(counts[i * 2], counts[i * 2 + 1]);
      return score > 0 ? [score, id] : [];
    });
    if (values.length) {
      await store.redis("EVAL", 'redis.call("ZADD", KEYS[1], unpack(ARGV, 2)); return redis.call("EXPIRE", KEYS[1], ARGV[1])',
        1, temp, CACHE_SECONDS, ...values);
    }
    if (ids.length < PAGE_SIZE) break;
  }
  return union("legacy", [temp], [1]);
}

async function union(name, keys, weights) {
  const key = `engagement:cache:${name}`;
  const ready = key + ":ready";
  return store.redis("EVAL", BUILD_CACHE, 2, ready, key, CACHE_SECONDS, keys.length, ...keys, "WEIGHTS", ...weights);
}

async function board(period, limit, today = day()) {
  let key = DAILY + today;
  if (!data.enabled && period === "week") {
    const ages = Array.from({ length: 7 }, (_, i) => i);
    key = await union(`week:${today}`, ages.map((age) => DAILY + (today - age)), ages.map(decay));
  }
  if (!data.enabled && period === "all") key = await union("all", [ALL, await legacyKey()], [1, 1]);
  const items = [];
  for (let start = 0; items.length < limit; start += PAGE_SIZE) {
    const ranked = data.enabled ? await data.rankedProblems(period, today, 0, start, PAGE_SIZE) :
      await store.redis("ZREVRANGE", key, start, start + PAGE_SIZE - 1, "WITHSCORES");
    const ids = ranked.filter((_, i) => i % 2 === 0);
    const problems = await findByIds(ids);
    const active = problems.filter(Boolean);
    const counts = await read(active.map(({ id }) => id), today);
    for (const [i, problem] of problems.entries()) {
      if (!problem) continue;
      const score = period === "all" ? counts[problem.id].score : Number(ranked[i * 2 + 1]);
      items.push({ problem, counts: counts[problem.id], score });
      if (items.length === limit) break;
    }
    if (ids.length < PAGE_SIZE) break;
  }
  return items;
}

async function hot(limit, now = Date.now()) {
  const today = day(now);
  const yesterdayShare = 1 - (now % DAY_MS) / DAY_MS;
  let ranked;
  if (data.enabled) ranked = await data.rankedProblems("hot", today, yesterdayShare, 0, 100);
  else {
    const bucket = Math.floor(now / (CACHE_SECONDS * 1000));
    const key = await union(`hot:${bucket}`, [DAILY + today, DAILY + (today - 1)], [1, yesterdayShare]);
    ranked = await store.redis("ZREVRANGE", key, 0, 99, "WITHSCORES");
  }
  const ids = ranked.filter((_, i) => i % 2 === 0);
  const problems = await findByIds(ids);
  const counts = await read(problems.filter(Boolean).map(({ id }) => id), today);
  return problems.flatMap((problem, i) => {
    if (!problem) return [];
    const score = counts[problem.id].score;
    return [{ problem, counts: counts[problem.id], score, velocity: Number(ranked[i * 2 + 1]) / (1 + score) }];
  }).sort((a, b) => b.velocity - a.velocity || b.score - a.score)
    .slice(0, limit).map(({ velocity, ...item }) => item);
}

async function top() {
  const [item] = await board("all", 1);
  return item ? { problem: item.problem, counts: item.counts } :
    { problem: null, counts: { haveThisToo: 0, like: 0, repost: 0, score: 0 } };
}

module.exports = { record, read, top, board, hot, union, SPOTTERS, OLD_PAY, MIGRATED_LIKES };
