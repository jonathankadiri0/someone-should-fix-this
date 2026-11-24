"use strict";

const { clientIp, fail } = require("./http");
const store = require("./store");

const WINDOW_SECONDS = 60;
const LIMITS = { feed: 120, rankings: 180, og: 90, share: 180 };
const RANKINGS_CACHE = "public, max-age=0, s-maxage=30";

async function allowPublicRead(req, res, group) {
  if (!store.configured()) return true;
  // Preserve seed content when storage is unavailable.
  if (await store.underLimit(`read:${group}:${clientIp(req)}`, LIMITS[group], WINDOW_SECONDS).catch(() => true)) return true;
  res.setHeader("Retry-After", WINDOW_SECONDS);
  fail(res, 429, "rate_limited");
  return false;
}

module.exports = { allowPublicRead, RANKINGS_CACHE };
