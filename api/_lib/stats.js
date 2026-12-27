"use strict";

const crypto = require("crypto");
const { send, fail, allowMethods } = require("./http");
const store = require("./store");
const data = require("./supabase-data");
const signupCard = require("./signup-card");
const emailStore = require("./email-store");
const funnel = require("./funnel");
const { STATS_BROWSERS, STATS_ACTIVE, STATS_LIVE, STATS_COUNTRIES, STATS_COUNTRIES_DAY, LIVE_MS } = require("./activity");
const { day } = require("./engagement");

const PREFIX = "engagement:activity:";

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

// One-off backfill from existing per-browser activity keys; after that the counter is kept by activity.js.
async function backfillBrowsers() {
  let cursor = "0";
  let total = 0;
  do {
    const [next, keys] = await store.redis("SCAN", cursor, "MATCH", `${PREFIX}*`, "COUNT", 1000);
    cursor = next;
    total += keys.filter((key) => !key.slice(PREFIX.length).includes(":")).length;
  } while (cursor !== "0");
  await store.redis("SET", STATS_BROWSERS, total, "NX");
  return Number(await store.redis("GET", STATS_BROWSERS));
}

async function countVisitors() {
  const [browsers, today] = await store.redis("MGET", STATS_BROWSERS, `${STATS_ACTIVE}${day()}`);
  return { visitors: browsers === null ? await backfillBrowsers() : Number(browsers), today: Number(today || 0) };
}

function sortedCounts(rows) {
  const list = [];
  for (let i = 0; i < (rows || []).length; i += 2) list.push({ country: rows[i], count: Number(rows[i + 1]) });
  return list.sort((a, b) => b.count - a.count || a.country.localeCompare(b.country));
}

async function liveAndCountries() {
  const [live, countries, countriesToday] = await Promise.all([
    store.redis("ZCOUNT", STATS_LIVE, Date.now() - LIVE_MS, "+inf"),
    store.redis("HGETALL", STATS_COUNTRIES),
    store.redis("HGETALL", `${STATS_COUNTRIES_DAY}${day()}`)
  ]);
  return { live: Number(live || 0), countries: sortedCounts(countries), countriesToday: sortedCounts(countriesToday) };
}

module.exports = async (req, res) => {
  if (!allowMethods(req, res, ["GET"])) return;
  if (!process.env.STATS_KEY) return fail(res, 503, "stats_not_configured");
  const key = new URL(req.url, "http://x").searchParams.get("key");
  if (!keyMatches(key)) return fail(res, 401, "bad_key");
  if (!store.configured()) return fail(res, 503, "storage_unavailable");
  const [users, visitors, now, signup, email, steps] = await Promise.all([
    countUsers(), countVisitors(), liveAndCountries(), signupCard.totals(), emailStore.getEmailStats(), funnel.totals()
  ]);
  send(res, 200, { signedUp: users, ...visitors, ...now, signupCard: signup, email, funnel: steps });
};
