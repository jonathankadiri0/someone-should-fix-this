#!/usr/bin/env node
"use strict";

const store = require("../api/_lib/store");
const { INDEX, POOLS, dedupeKey, problemId, seedProblems } = require("../api/_lib/problems");
const { WEIGHTS } = require("../api/_lib/engagement");
const { OLD_PAY, MIGRATED_LIKES } = require("../api/_lib/reactions");

const FLAGGED = {
  "3b7c4364569f9a83": "Property managers overspend handling tenant disputes that could be resolved faster with a central communication platform.",
  "64afbe02ad228ba3": "Dental hygienists spend time each day recording patient notes by hand instead of voice recording, reducing efficiency.",
  "62825d26f8a70f8a": "Landlords lose rent money when tenants stop paying because they lack an easy system to send reminders before the due date.",
  "c40e8d54b12ba27d": "Local governments struggle to allocate budget resources fairly because they lack comprehensive data on community needs across different neighborhoods."
};
const COUNTS = ["reactions:haveThisToo", OLD_PAY, MIGRATED_LIKES,
  ...Object.keys(WEIGHTS).map((type) => `engagement:reactions:${type}`)];
const SCORES = ["reactions:rank", "engagement:score:all", "engagement:cache:all", "engagement:cache:legacy"];

const REMOVE = `
local n = tonumber(ARGV[1])
local countEnd = 3 + tonumber(ARGV[2])
local scoreEnd = countEnd + tonumber(ARGV[3])
local ids, fields = {}, {}
for i = 1, n do
  local offset = 4 + (i - 1) * 4
  local id, field = ARGV[offset], ARGV[offset + 1]
  if (redis.call("HGET", KEYS[1], id) or "") ~= ARGV[offset + 2]
    or (redis.call("HGET", KEYS[2], field) or "") ~= ARGV[offset + 3]
    or redis.call("HEXISTS", KEYS[3], id) ~= 0 then
    return redis.error_reply("Problem changed during review: " .. id)
  end
  ids[i], fields[i] = id, field
end
for i = 4, scoreEnd do
  local expected = i <= countEnd and "hash" or "zset"
  local actual = redis.call("TYPE", KEYS[i]).ok
  if actual ~= "none" and actual ~= expected then
    return redis.error_reply("Unexpected Redis type for " .. KEYS[i])
  end
end
redis.call("HDEL", KEYS[1], unpack(ids))
redis.call("HDEL", KEYS[2], unpack(fields))
for i = 4, countEnd do redis.call("HDEL", KEYS[i], unpack(ids)) end
for i = countEnd + 1, scoreEnd do redis.call("ZREM", KEYS[i], unpack(ids)) end
for i = scoreEnd + 1, #KEYS do redis.call("DEL", KEYS[i]) end
return n
`;

async function scanScores() {
  const keys = new Set(SCORES);
  for (const pattern of ["engagement:score:day:*", "engagement:cache:*"]) {
    let cursor = "0";
    do {
      const [next, page] = await store.redis("SCAN", cursor, "MATCH", pattern, "COUNT", 100);
      for (const key of page) {
        if (/^engagement:(?:score:day:\d+|cache:(?:(?:week|hot):\d+|legacy:[0-9a-f-]{36}))$/.test(key)) keys.add(key);
      }
      cursor = String(next);
    } while (cursor !== "0");
  }
  return [...keys];
}

// cards: [[id, text], ...] of generated problems; removes them with their index rows and engagement data.
async function removeCards(cards, apply) {
  if (!store.configured()) throw new Error("Configure the target Redis REST URL and token first.");
  const ids = cards.map(([id]) => id);
  const fields = cards.map(([, text]) => dedupeKey(text));
  const [pool, index, community] = await Promise.all([
    store.redis("HMGET", POOLS.generated, ...ids),
    store.redis("HMGET", INDEX, ...fields),
    store.redis("HMGET", POOLS.community, ...ids)
  ]);
  const rows = cards.flatMap(([id, text], i) => {
    const row = index[i] === null ? null : JSON.parse(index[i]);
    if (id !== problemId(text) || seedProblems.some((seed) => seed.id === id) || community[i] !== null ||
        (pool[i] !== null && pool[i] !== text) ||
        (index[i] !== null && (row?.id !== id || row.source !== "generated" || row.text !== text))) {
      throw new Error(`Unexpected problem data for ${id}; nothing removed.`);
    }
    console.log(`${id} ${pool[i] !== null || index[i] !== null ? "remove" : "not in pool or index; clean up any remaining engagement"}: ${text}`);
    return [id, fields[i], pool[i] ?? "", index[i] ?? ""];
  });
  if (!apply) {
    console.log("Dry run only. Pass --apply to remove the cards and their engagement data.");
    return;
  }
  const scores = await scanScores();
  const voters = ids.flatMap((id) => [`reactions:voters:${id}`, `engagement:voters:${id}`]);
  const keys = [POOLS.generated, INDEX, POOLS.community, ...COUNTS, ...scores, ...voters];
  const size = await store.redis("EVAL", REMOVE, keys.length, ...keys, ids.length, COUNTS.length, scores.length, ...rows);
  console.log(`Removal complete for ${size} flagged IDs.`);
}

async function main(args) {
  const apply = args.length === 1 && args[0] === "--apply";
  if (args.length && !apply) throw new Error("Usage: node scripts/remove-flagged-problems.js [--apply]");
  await removeCards(Object.entries(FLAGGED), apply);
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { removeCards };
