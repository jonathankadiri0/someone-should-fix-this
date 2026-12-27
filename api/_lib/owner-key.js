"use strict";

const crypto = require("node:crypto");

// Guards the owner-only pages with the STATS_KEY env var. Returns null when the key is right.
function ownerKeyError(req) {
  const expected = process.env.STATS_KEY;
  if (!expected) return { status: 503, error: "stats_not_configured" };
  const given = new URL(req.url, "http://x").searchParams.get("key") || "";
  const hash = (value) => crypto.createHash("sha256").update(value).digest();
  return crypto.timingSafeEqual(hash(given), hash(expected)) ? null : { status: 401, error: "bad_key" };
}

module.exports = { ownerKeyError };
