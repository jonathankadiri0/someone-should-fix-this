#!/usr/bin/env node
"use strict";

const store = require("../api/_lib/store");
const { OLD_PAY, MIGRATED_LIKES } = require("../api/_lib/reactions");

const MOVE = `
local count = redis.call("HGET", KEYS[1], ARGV[1])
if not count then return 0 end
redis.call("HINCRBY", KEYS[2], ARGV[1], count)
redis.call("HDEL", KEYS[1], ARGV[1])
return 1
`;

async function migrateLikes() {
  let cursor = "0";
  const ids = new Set();
  do {
    const [next, fields] = await store.redis("HSCAN", OLD_PAY, cursor, "COUNT", 100);
    for (let i = 0; i < fields.length; i += 2) ids.add(fields[i]);
    cursor = String(next);
  } while (cursor !== "0");
  for (const id of ids) {
    cursor = "0";
    do {
      const [next, markers] = await store.redis("SSCAN", `reactions:voters:${id}`, cursor, "MATCH", "wouldPay:*", "COUNT", 100);
      if (markers.length) {
        await store.redis("SADD", `engagement:voters:${id}`, ...markers.map((marker) => "like:" + marker.slice(9)));
      }
      cursor = String(next);
    } while (cursor !== "0");
    await store.redis("EVAL", MOVE, 2, OLD_PAY, MIGRATED_LIKES, id);
  }
  return ids.size;
}

if (require.main === module) {
  if (process.argv[2] !== "--apply" || !store.configured()) {
    console.error("Usage: configure the target Redis, then run node scripts/migrate-likes.js --apply");
    process.exitCode = 1;
  } else {
    migrateLikes().then((size) => console.log(`Migrated likes for ${size} problems.`))
      .catch((error) => { console.error(error.message); process.exitCode = 1; });
  }
}

module.exports = { migrateLikes };
