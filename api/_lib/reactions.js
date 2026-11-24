"use strict";

const store = require("./store");
const { findById } = require("./problems");

const HAVE = "reactions:haveThisToo";
const PAY = "reactions:wouldPay";
const RANK = "reactions:rank";
const PAGE_SIZE = 20;

const RECORD = `
local counted = redis.call("SADD", KEYS[1], ARGV[1] .. ":" .. ARGV[2])
if counted == 1 then
  local key = ARGV[1] == "haveThisToo" and KEYS[2] or KEYS[3]
  redis.call("HINCRBY", key, ARGV[3], 1)
  redis.call("ZINCRBY", KEYS[4], 1, ARGV[3])
end
return {counted, redis.call("HGET", KEYS[2], ARGV[3]) or 0, redis.call("HGET", KEYS[3], ARGV[3]) or 0}
`;

function counts(have, pay) {
  return { haveThisToo: Number(have || 0), wouldPay: Number(pay || 0) };
}

async function record(id, reaction, browserId) {
  const [counted, have, pay] = await store.redis("EVAL", RECORD, 4,
    `reactions:voters:${id}`, HAVE, PAY, RANK, reaction, browserId, id);
  return { counted: counted === 1, counts: counts(have, pay) };
}

async function read(ids) {
  const [have, pay] = await Promise.all([
    store.redis("HMGET", HAVE, ...ids),
    store.redis("HMGET", PAY, ...ids)
  ]);
  return Object.fromEntries(ids.map((id, i) => [id, counts(have[i], pay[i])]));
}

async function top() {
  for (let start = 0; ; start += PAGE_SIZE) {
    const ids = await store.redis("ZREVRANGE", RANK, start, start + PAGE_SIZE - 1);
    for (const id of ids) {
      const problem = await findById(id);
      if (problem) return { problem, counts: (await read([id]))[id] };
    }
    if (ids.length < PAGE_SIZE) return { problem: null, counts: counts() };
  }
}

module.exports = { record, read, top };
