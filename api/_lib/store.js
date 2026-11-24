"use strict";

const data = require("./supabase-data");
const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

function configured() {
  return Boolean(url && token) && (!data.enabled || data.configured());
}

async function redis(...command) {
  if (!url || !token) throw new Error("Redis is not configured");
  const response = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(command.map(String)),
    signal: AbortSignal.timeout(5000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) throw new Error(`Redis ${command[0]} failed: ${data.error || response.status}`);
  return data.result;
}

// Returns true while `key` has been hit at most `limit` times in the current window.
async function underLimit(key, limit, windowSeconds) {
  const bucket = Math.floor(Date.now() / 1000 / windowSeconds);
  const fullKey = `rl:${key}:${bucket}`;
  const count = await redis("EVAL", `
    local count = redis.call("INCR", KEYS[1])
    if count == 1 then redis.call("EXPIRE", KEYS[1], ARGV[1]) end
    return count
  `, 1, fullKey, windowSeconds);
  return count <= limit;
}

module.exports = { redis, configured, underLimit };
