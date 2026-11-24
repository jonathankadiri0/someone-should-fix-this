"use strict";

const DAY_MS = 86400000;
const DAY_TTL = 8 * 86400;
const WEIGHTS = Object.freeze({ haveThisToo: 1, like: 3, repost: 2 });
const BROWSER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EPOCH = Math.floor(Date.UTC(2026, 10, 24) / DAY_MS);

function day(now = Date.now()) {
  return Math.floor(now / DAY_MS);
}

function decay(days) {
  return 2 ** (-days / 7);
}

function parseOptions(req, periods, defaultPeriod, max) {
  const params = new URL(req.url, "http://x").searchParams;
  const period = params.get("period") ?? defaultPeriod;
  const raw = params.get("limit");
  const limit = raw === null ? max : Number(raw);
  if (periods && !periods.includes(period)) return { error: "invalid_period" };
  if ((raw !== null && !/^[1-9]\d?$/.test(raw)) || limit > max) return { error: "invalid_limit" };
  return { period, limit };
}

module.exports = { DAY_MS, DAY_TTL, WEIGHTS, BROWSER_ID, EPOCH, day, decay, parseOptions };
