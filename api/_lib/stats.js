"use strict";

const crypto = require("crypto");
const { send, fail, allowMethods } = require("./http");
const store = require("./store");
const data = require("./supabase-data");

// Private owner view: total signed-up accounts. Guarded by the STATS_KEY env var.
function keyMatches(given) {
  const expected = process.env.STATS_KEY;
  if (!expected || typeof given !== "string") return false;
  const a = crypto.createHash("sha256").update(given).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

async function countUsers() {
  if (data.enabled) {
    const { count, error } = await data.table("users").select("id", { count: "exact", head: true });
    if (error) throw new Error("Supabase user count failed", { cause: error.code });
    return count || 0;
  }
  let cursor = "0";
  let total = 0;
  do {
    const [next, keys] = await store.redis("SCAN", cursor, "MATCH", "user:*", "COUNT", 1000);
    cursor = next;
    total += keys.length;
  } while (cursor !== "0");
  return total;
}

module.exports = async (req, res) => {
  if (!allowMethods(req, res, ["GET"])) return;
  if (!process.env.STATS_KEY) return fail(res, 503, "stats_not_configured");
  const key = new URL(req.url, "http://x").searchParams.get("key");
  if (!keyMatches(key)) return fail(res, 401, "bad_key");
  if (!store.configured()) return fail(res, 503, "storage_unavailable");
  send(res, 200, { users: await countUsers() });
};
